/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

// KTaiko firmware entry point.
//   core1: ADC ring -> 8-sample average (15.625 kHz frames) -> detector -> hit queue (+ waveform recorder)
//   core0: TinyUSB, report scheduling (keyboard or Switch pad), settings protocol (WebUSB / WebHID), MODE button,
//          LEDs
#include <string.h>

#include "adc_sampler.h"
#include "capture.h"
#include "controls.h"
#include "pico.h"   // pulls in boards/ktaiko.h (PICO_BOARD=ktaiko)
#include "detector.h"
#include "hardware/gpio.h"
#include "hardware/sync.h"
#include "hardware/watchdog.h"
#include "hit_queue.h"
#include "outputs.h"
#include "params.h"
#include "pico/bootrom.h"
#include "pico/multicore.h"
#include "pico/stdlib.h"
#include "pico/unique_id.h"
#include "proto.h"
#include "settings_flash.h"
#include "settings_store.h"
#include "tusb.h"
#include "usb_descriptors.h"

// ------------------------------------------------------------------ shared between the cores
static hitq_t g_hitq;
static kt_settings_t g_set;              // core0 working copy
static kt_settings_t g_set_shared;       // handed to core1 under g_lock
static volatile uint32_t g_set_gen;
static spin_lock_t *g_lock;
static volatile uint16_t g_levels[KT_NCH];
static volatile uint16_t g_base[KT_NCH];   // baselines (DC level), same period
static volatile uint8_t g_levels_sat;    // channels that clipped in the same period
static volatile uint32_t g_levels_seq;   // odd while core1 writes (seqlock)
static volatile uint32_t g_overruns;
static volatile uint32_t g_core1_alive;  // incremented by core1's loop (watchdog)
// Set by core0 before a settings save parks core1: the resynchronisation after that stall is expected and
// is not counted as a processing overrun. core0 sets it before the save; core1 clears it when it sees the
// stall, and core0 clears it a few ms after the save if core1 did not (flash_end).
static volatile uint8_t g_expect_stall;
static capture_t g_cap;                  // waveform recorder: core1 records, core0 answers the page

static void publish_settings(void) {
    uint32_t irq = spin_lock_blocking(g_lock);
    g_set_shared = g_set;
    g_set_gen++;
    spin_unlock(g_lock, irq);
}

// ------------------------------------------------------------------ core1: detection
#define FRAMES_PER_LEVEL 156     // ~10 ms

static void core1_main(void) {
    multicore_lockout_victim_init();     // lets flash_safe_execute park this core during a save
    __sync_synchronize();
    g_settings_flash_multicore = 1;
    static detector_t det;
    kt_settings_t local;
    uint32_t gen;
    uint32_t irq = spin_lock_blocking(g_lock);
    local = g_set_shared;
    gen = g_set_gen;
    spin_unlock(g_lock, irq);
    det_init(&det, &local, 2048);
    det_settle(&det, DET_SETTLE_FRAMES);   // bias and piezo capacitances are still charging
    sampler_start();

    uint32_t rd = 0, level_frames = 0;
    absolute_time_t last = get_absolute_time();
    for (;;) {
        g_core1_alive++;
        if (g_set_gen != gen) {
            irq = spin_lock_blocking(g_lock);
            local = g_set_shared;
            gen = g_set_gen;
            spin_unlock(g_lock, irq);
            det_apply_settings(&det, &local);
        }
        uint32_t wr = sampler_write_index();
        absolute_time_t now = get_absolute_time();
        // after a stall longer than the ring (e.g. a settings save) the data is stale: resynchronise
        // ... or if processing ever fell behind by 3/4 of the ring (shown as "dropped" in the monitor).
        // The stall is measured from the start of the previous pass, so a park during its processing counts too.
        int stalled = absolute_time_diff_us(last, now) > 1500;
        last = now;
        if (stalled || ((wr - rd) & (SAMPLER_RING - 1)) > SAMPLER_RING * 3 / 4) {
            // read the write position again: if this core was parked between reading it above and reading the
            // time, that value is from before the stall, and the next pass would then count a false overrun
            wr = sampler_write_index();
            rd = wr & ~31u;
            if (stalled && g_expect_stall) g_expect_stall = 0;   // a settings save, not an overrun
            else g_overruns++;
            capture_gap(&g_cap);
        }
        while (((wr - rd) & (SAMPLER_RING - 1)) >= 32) {
            uint16_t x[KT_NCH];
            const volatile uint16_t *p = &g_sampler_ring[rd];
            for (int c = 0; c < KT_NCH; c++) {
                uint32_t acc = 0;
                for (int k = 0; k < 8; k++) acc += p[4 * k + c];
                x[c] = (uint16_t)(acc >> 3);
            }
            // If core1 was parked (flash save) while reading the ring above, DMA has overwritten the ring:
            // drop this potentially torn frame and resynchronise instead of feeding it to the detector.
            absolute_time_t after_read = get_absolute_time();
            if (absolute_time_diff_us(last, after_read) > 1500) {
                last = after_read;
                wr = sampler_write_index();
                rd = wr & ~31u;
                if (g_expect_stall) g_expect_stall = 0;
                else g_overruns++;
                capture_gap(&g_cap);
                break;
            }
            rd = (rd + 32) & (SAMPLER_RING - 1);
            det_event_t ev[KT_NCH];
            int n = det_process(&det, x, ev);
            for (int i = 0; i < n; i++) hitq_push(&g_hitq, &ev[i], (uint32_t)to_us_since_boot(after_read));
            capture_frame(&g_cap, x, ev, n, &det);
            if (++level_frames >= FRAMES_PER_LEVEL) {
                level_frames = 0;
                uint16_t lv[KT_NCH], base[KT_NCH];
                uint8_t sat;
                det_take_levels(&det, lv, &sat);
                det_baseline(&det, base);
                g_levels_seq++;
                __sync_synchronize();
                for (int c = 0; c < KT_NCH; c++) { g_levels[c] = lv[c]; g_base[c] = base[c]; }
                g_levels_sat = sat;
                __sync_synchronize();
                g_levels_seq++;
            }
        }
    }
}

// ------------------------------------------------------------------ LEDs and MODE button
#define LED_HIT_BLINK_MS 50   // mode LED off per accepted hit (30 ms was hard to see)
static uint32_t led_off_until;
static uint8_t led_off;   // a hit blink is running (the time alone would look "in the future" again after 24.8 days)

static void leds_set(int pc, int sw) {
    gpio_put(KTAIKO_PIN_LED_PC, pc);
    gpio_put(KTAIKO_PIN_LED_SW, sw);
}

static void leds_mode(uint32_t now_ms) {
    if (led_off && (int32_t)(now_ms - led_off_until) >= 0) led_off = 0;
    leds_set(!led_off && g_usb_mode == 0, !led_off && g_usb_mode == 1);
}

static void leds_blink(int pc, int sw, int times) {
    for (int i = 0; i < times; i++) {
        watchdog_update();   // intentional pause: not a hang
        leds_set(pc, sw);
        sleep_ms(120);
        leds_set(0, 0);
        sleep_ms(120);
    }
}

static int button_down(void) { return !gpio_get(KTAIKO_PIN_MODE_BTN); }

// ------------------------------------------------------------------ settings persistence
static settings_store_t g_store;

// The save runs with interrupts off and core1 parked: a 4 KB sector erase is typically ~45 ms but can take
// a few hundred ms, so the watchdog is refreshed right before it (and its timeout leaves room for it).
static void flash_begin(void) {
    watchdog_update();
    if (g_settings_flash_multicore) g_expect_stall = 1;
}

// core1 resumes right after the save and clears g_expect_stall when it sees the gap. If it never sees one (the
// save failed before parking it, or took less than its stall limit), the flag must not stay set, or the next real
// stall would not be counted. Clearing it at once would race core1, so give it a few ms first.
static void flash_end(void) {
    if (g_settings_flash_multicore) {
        uint64_t t_end = time_us_64() + 3000;
        while (g_expect_stall && time_us_64() < t_end) tight_loop_contents();
        g_expect_stall = 0;
    }
    watchdog_update();
}

static int save_settings(void) { return settings_save(&g_store, &g_set); }

// MODE button: the stored record with only the mode changed (values tried on the page stay unsaved)
static int save_mode(int mode) { return settings_save_one(&g_store, P_MODE, mode); }

// ------------------------------------------------------------------ settings protocol glue
// The page reaches the protocol through either PC-mode interface: the vendor bulk one (WebUSB, the page's
// default) or the vendor HID one (WebHID). Both carry the same 64-byte messages. The response and the monitor
// stream go to the interface that sent the last command.
enum { LINK_HID = 0, LINK_USB = 1 };
#define CFG_RESP_TIMEOUT_MS 500u   // drop an unsent response if its host stopped reading (prevents cross-link deadlock)
static proto_ctx_t g_proto;
static uint8_t g_cfg_resp[PROTO_REPORT_SIZE];
static volatile int g_cfg_resp_pending;
static uint32_t g_cfg_resp_ms;
static int g_after;
static int g_monitor;
static uint8_t g_cfg_link;
static monitor_t g_mon;

// room for one whole message on the current interface (the bulk FIFO never gets part of one: a partial message
// would shift every later one)
static int cfg_ready(void) {
    if (tud_suspended()) return 0;
    if (g_cfg_link == LINK_USB) return tud_vendor_mounted() && tud_vendor_write_available() >= PROTO_REPORT_SIZE;
    return tud_hid_n_ready(HID_INST_CONFIG);
}
static void cfg_send(const uint8_t m[PROTO_REPORT_SIZE]) {
    if (g_cfg_link == LINK_USB) tud_vendor_write(m, PROTO_REPORT_SIZE);
    else tud_hid_n_report(HID_INST_CONFIG, 0, m, PROTO_REPORT_SIZE);
}
static int cfg_can_accept(uint8_t link) {
    if (!g_cfg_resp_pending) return 1;
    // Allow switching to the other interface or expiring a stalled host's unread response.
    if (link != g_cfg_link) return 1;
    return (uint32_t)(to_ms_since_boot(get_absolute_time()) - g_cfg_resp_ms) >= CFG_RESP_TIMEOUT_MS;
}
static void cfg_command(const uint8_t *buf, int len, uint8_t link) {
    int after = 0;
    if (proto_handle(&g_proto, buf, len, g_cfg_resp, &after)) {
        g_after = after;
        g_cfg_link = link;
        g_cfg_resp_ms = to_ms_since_boot(get_absolute_time());
        g_cfg_resp_pending = 1;
    }
}

static void proto_settings_changed(void) { publish_settings(); }
static void proto_monitor(int on) {
    if (!on || !g_monitor) memset(&g_mon, 0, sizeof(g_mon));
    g_monitor = on;
}

// The host is gone (unplugged, or the PC reset the bus): a later host starts with the monitor off and no
// stale response. Not on suspend: after the PC wakes up the page still expects the monitor it had.
void tud_umount_cb(void) {
    proto_monitor(0);
    g_cfg_resp_pending = 0;
    g_proto.cap_next = g_proto.cap_end = 0;
}

void tud_hid_set_report_cb(uint8_t instance, uint8_t report_id, hid_report_type_t type, uint8_t const *buf,
                           uint16_t len) {
    (void)report_id;
    if (g_usb_mode != 0 || instance != HID_INST_CONFIG || type == HID_REPORT_TYPE_FEATURE) return;
    if (!cfg_can_accept(LINK_HID)) return;     // host must wait for the previous response
    cfg_command(buf, len, LINK_HID);
}

// last input report of the keyboard / pad (GET_REPORT); idle until the first one is sent
static uint8_t g_last_input[8];
static const uint8_t SW_IDLE[8] = {0, 0, SW_HAT_NEUTRAL, 0x80, 0x80, 0x80, 0x80, 0};

// GET_REPORT(Input) on the keyboard / pad interface (HID 1.11 7.2.1): the current state. Anything else is
// stalled (no feature reports; the settings interface answers through its OUT/IN reports only).
uint16_t tud_hid_get_report_cb(uint8_t instance, uint8_t report_id, hid_report_type_t type, uint8_t *buf,
                               uint16_t reqlen) {
    (void)report_id;
    int input_inst = g_usb_mode ? HID_INST_SWITCH : HID_INST_KEYBOARD;
    if (type != HID_REPORT_TYPE_INPUT || instance != input_inst) return 0;
    uint16_t n = reqlen < sizeof(g_last_input) ? reqlen : (uint16_t)sizeof(g_last_input);
    memcpy(buf, g_last_input, n);
    return n;
}

static int send_input(uint8_t inst, const uint8_t rep[8]) {
    if (!tud_hid_n_report(inst, 0, rep, 8)) return 0;
    memcpy(g_last_input, rep, sizeof(g_last_input));
    return 1;
}

// Leave USB before a reboot, so the host sees the board go and enumerates it again afresh (new mode,
// bootloader). The caller waits a moment after it.
static void usb_leave(void) { tud_disconnect(); }

// ------------------------------------------------------------------ board revision
// Rev 1.0 ties the board ID pin to ground through 10k, rev 0.3 leaves it open: discharge briefly (avoids
// RP2350-E9 latch-high on A2 silicon), read with the internal pull-up, then turn the pull-up and input buffer
// off so rev 1.0 does not draw steady current through the 10k resistor.
static int read_board_rev(void) {
    gpio_init(KTAIKO_PIN_BOARD_ID);
    gpio_put(KTAIKO_PIN_BOARD_ID, 0);
    gpio_set_dir(KTAIKO_PIN_BOARD_ID, GPIO_OUT);
    sleep_us(20);
    gpio_set_dir(KTAIKO_PIN_BOARD_ID, GPIO_IN);
    gpio_pull_up(KTAIKO_PIN_BOARD_ID);
    sleep_us(100);
    int rev = gpio_get(KTAIKO_PIN_BOARD_ID) ? KT_BOARD_REV03 : KT_BOARD_REV10;
    gpio_disable_pulls(KTAIKO_PIN_BOARD_ID);
    gpio_set_input_enabled(KTAIKO_PIN_BOARD_ID, false);
    return rev;
}

// ------------------------------------------------------------------ core0
int main(void) {
    gpio_init(KTAIKO_PIN_LED_PC);
    gpio_set_dir(KTAIKO_PIN_LED_PC, GPIO_OUT);
    gpio_init(KTAIKO_PIN_LED_SW);
    gpio_set_dir(KTAIKO_PIN_LED_SW, GPIO_OUT);
    gpio_init(KTAIKO_PIN_MODE_BTN);
    gpio_set_dir(KTAIKO_PIN_MODE_BTN, GPIO_IN);
    gpio_pull_up(KTAIKO_PIN_MODE_BTN);
    sleep_ms(5);

    // before the settings are loaded: the defaults depend on the board
    int board_rev = read_board_rev();
    params_set_board_rev(board_rev);
    if (board_rev == KT_BOARD_REV10) {
        _Static_assert(KTAIKO_PIN_KEY_LAST - KTAIKO_PIN_KEY_FIRST + 1 == KT_AUX_KEYS, "key GPIO range");
        for (uint pin = KTAIKO_PIN_KEY_FIRST; pin <= KTAIKO_PIN_KEY_LAST; pin++) {
            gpio_init(pin);
            gpio_set_dir(pin, GPIO_IN);
            gpio_pull_up(pin);
        }
        // USB-A port off (the board's pull-down holds it off too); its D-/D+ stay undriven inputs
        gpio_init(KTAIKO_PIN_HOST_EN);
        gpio_put(KTAIKO_PIN_HOST_EN, 0);
        gpio_set_dir(KTAIKO_PIN_HOST_EN, GPIO_OUT);
    }

    g_lock = spin_lock_init((uint)spin_lock_claim_unused(true));
    hitq_init(&g_hitq);
    capture_init(&g_cap);
    g_settings_flash_before_write = flash_begin;
    g_settings_flash_after_write = flash_end;
    load_result_t lr = settings_load(&g_store, &g_settings_flash_ops, &g_set);

    // Factory reset: MODE held while plugging in; after 2 s both LEDs light, and releasing it within the next
    // 5 s restores every setting to its default (PC mode) and saves. A button that is never released (stuck,
    // or pressed by the case) only delays the start by 7 s and changes nothing.
    if (button_down()) {
        uint32_t t0 = to_ms_since_boot(get_absolute_time());
        while (button_down() && to_ms_since_boot(get_absolute_time()) - t0 < 2000) sleep_ms(10);
        if (button_down()) {
            leds_set(1, 1);
            while (button_down() && to_ms_since_boot(get_absolute_time()) - t0 < 7000) sleep_ms(10);
            leds_set(0, 0);
            if (!button_down()) {
                settings_defaults(&g_set);
                int ok = save_settings() == 0;
                if (ok) lr = LOAD_DEFAULTS;
                leds_blink(1, 1, ok ? 5 : 10);
            }
        }
    }
    g_usb_mode = (uint8_t)g_set.v[P_MODE];
    g_usb_sw_type = (uint8_t)g_set.v[P_SW_TYPE];
    if (g_usb_mode) memcpy(g_last_input, SW_IDLE, sizeof(SW_IDLE));

    g_set_shared = g_set;
    g_set_gen = 1;
    multicore_launch_core1(core1_main);
    // Wait until core1 has registered as a flash lockout victim before enabling USB/button saves.
    while (!g_settings_flash_multicore) tight_loop_contents();

    pico_unique_board_id_t uid;
    pico_get_unique_board_id(&uid);
    g_proto = (proto_ctx_t){.settings = &g_set, .settings_changed = proto_settings_changed, .save = save_settings,
                            .monitor = proto_monitor, .cap = &g_cap, .running_mode = g_usb_mode, .board_rev = (uint8_t)board_rev,
                            .chip_rev = rp2350_chip_version(), .load_result = (uint8_t)lr,
                            .reset_by_watchdog = (uint8_t)(watchdog_enable_caused_reboot() ? 1 : 0),
                            .fw_version = {KTAIKO_VERSION_MAJOR, KTAIKO_VERSION_MINOR, KTAIKO_VERSION_PATCH}};
    memcpy(g_proto.uid, uid.id, 8);

    tusb_init();
    // watchdog: refreshed only while both cores make progress; a hang reboots the board in 1.5 s
    // (longer than a worst-case settings save, see save_settings)
    watchdog_enable(1500, true);
    uint32_t wd_core1 = g_core1_alive, wd_last_ms = 0;

    static keyout_t kout;
    static swout_t sout;
    static controls_t keys;
    uint32_t last_sample_ms = UINT32_MAX;
    keyout_init(&kout);
    swout_init(&sout);
    uint64_t last_tick = 0;
    uint32_t last_levels_ms = 0;
    uint32_t btn_since = 0;
    // a button still down from power-up (factory reset, or stuck) is ignored until it has been released
    int btn_state = button_down(), btn_ignore = btn_state;
    uint8_t mon_buf[PROTO_REPORT_SIZE];
    int was_ready = 0, release_first = 0;

    for (;;) {
        tud_task();
        uint64_t now_us = time_us_64();
        uint32_t now_ms = (uint32_t)(now_us / 1000);
        if (now_ms - wd_last_ms >= 100) {
            if (g_core1_alive != wd_core1) watchdog_update();
            wd_core1 = g_core1_alive;
            wd_last_ms = now_ms;
        }

        // hits from core1 (while the host is not listening they are dropped, not queued up for later)
        det_event_t e;
        int host_ready = tud_mounted() && !tud_suspended();
        if (!host_ready && was_ready) {
            // A press waiting for the old host must never play when the host wakes up.
            keyout_init(&kout);
            swout_init(&sout);
            monitor_offline(&g_mon);
            // Send a neutral report before any fresh press (including the very same key).
            release_first = 1;
        }
        was_ready = host_ready;
        if (board_rev == KT_BOARD_REV10 && now_ms != last_sample_ms) {
            last_sample_ms = now_ms;
            controls_sample(&keys, (uint16_t)(~gpio_get_all() >> KTAIKO_PIN_KEY_FIRST), now_ms);
            if (g_usb_mode) sout.aux_buttons = controls_buttons(keys.held, &g_set);
            else kout.aux_keys = keys.held;
        }
        uint32_t decided_us;
        while (hitq_pop(&g_hitq, &e, &decided_us)) {
            key_result_t result = (e.flags & DET_ACCEPTED) ? KEY_OFFLINE : KEY_NO_OUTPUT;
            if ((e.flags & DET_ACCEPTED) && host_ready) {
                if (g_usb_mode) swout_hit(&sout, &g_set, e.role, decided_us);
                else result = keyout_hit(&kout, &g_set, e.role, decided_us);
                if (g_set.v[P_LED_HIT]) { led_off_until = now_ms + LED_HIT_BLINK_MS; led_off = 1; }
            }
            if (g_monitor) monitor_add(&g_mon, &e, decided_us, result, &kout);
        }
        leds_mode(now_ms);

        // input reports: one scheduler tick per report the host has collected, at most every 1 ms.
        // In PC mode, when all keys are idle and released for at least one report, send a fresh hit at once
        // instead of waiting for the next 1 ms boundary.
        int inst = g_usb_mode ? HID_INST_SWITCH : HID_INST_KEYBOARD;
        int kbd_idle_hit = 0;
        if (!g_usb_mode) {
            int any_pending = 0, any_busy = 0;
            for (int r = 0; r < ROLE_COUNT; r++) {
                any_pending |= kout.pending[r] != 0;
                any_busy |= kout.pressed[r] != 0 || kout.released_ticks[r] < 1;
            }
            kbd_idle_hit = any_pending && !any_busy;
        }
        if (host_ready && tud_hid_n_ready((uint8_t)inst) && (now_us - last_tick >= 1000 || kbd_idle_hit)) {
            uint8_t rep[8];
            // Keep the old state on submission failure so the next poll retries the edge.
            if (release_first) {
                memset(rep, 0, sizeof(rep));
                if (send_input((uint8_t)inst, g_usb_mode ? SW_IDLE : rep)) release_first = 0;
            } else if (g_usb_mode) {
                static swout_t next;
                next = sout;
                swout_tick(&next, &g_set, (uint32_t)now_us, rep);
                if (send_input((uint8_t)inst, rep)) sout = next;
            } else {
                keyout_t next = kout;
                int changed = keyout_tick(&next, &g_set, (uint32_t)now_us, rep);
                if (!changed || send_input((uint8_t)inst, rep)) {
                    kout = next;
                    if (g_monitor && changed && kout.started)
                        monitor_submitted(&g_mon, kout.started, &g_set, time_us_32());
                }
            }
            last_tick = now_us;
        }

        if (g_cfg_resp_pending && (uint32_t)(now_ms - g_cfg_resp_ms) >= CFG_RESP_TIMEOUT_MS) g_cfg_resp_pending = 0;

        // WebUSB command: one 64-byte message, taken only when the previous response has gone (the host waits
        // for it anyway; until then the command stays in the FIFO and further ones are held off by USB)
        if (g_usb_mode == 0 && cfg_can_accept(LINK_USB) && tud_vendor_available() >= PROTO_REPORT_SIZE) {
            uint8_t cmd[PROTO_REPORT_SIZE];
            tud_vendor_read(cmd, sizeof(cmd));
            cfg_command(cmd, sizeof(cmd), LINK_USB);
        }

        // config interface (PC mode): response first, then monitor stream, then a recording being read. HID
        // takes one report per ms; the bulk FIFO takes up to 16 messages per pass, so a recording is read at
        // the speed of the bulk endpoint.
        for (int n = 0; g_usb_mode == 0 && host_ready && n < 16 && cfg_ready(); n++) {
            monitor_hit_t hit;
            if (g_cfg_resp_pending) {
                cfg_send(g_cfg_resp);
                g_cfg_resp_pending = 0;
                if (g_after == CMD_BOOTLOADER || g_after == CMD_REBOOT) {
                    uint64_t t_end = time_us_64() + 50000;    // let the response reach the host
                    while (time_us_64() < t_end) tud_task();
                    usb_leave();
                    sleep_ms(300);
                    if (g_after == CMD_BOOTLOADER) reset_usb_boot(0, 0);
                    watchdog_reboot(0, 0, 10);
                    for (;;) tight_loop_contents();
                }
            } else if (g_monitor && now_ms - last_levels_ms >= 10) {   // levels first: hits wait 1 report
                uint16_t lv[KT_NCH], base[KT_NCH];
                uint8_t sat;
                uint32_t s1, s2;
                do {
                    s1 = g_levels_seq;
                    __sync_synchronize();
                    for (int c = 0; c < KT_NCH; c++) { lv[c] = g_levels[c]; base[c] = g_base[c]; }
                    sat = g_levels_sat;
                    __sync_synchronize();
                    s2 = g_levels_seq;
                } while (s1 != s2 || (s1 & 1));
                uint32_t lost = g_hitq.dropped + g_overruns;
                uint8_t pending = 0;
                for (int r = 0; r < ROLE_COUNT; r++) pending += kout.pending[r];
                proto_levels(mon_buf, now_ms, lv, (uint8_t)(lost > 255 ? 255 : lost), sat, base, g_mon.dropped,
                             pending, keys.held);
                cfg_send(mon_buf);
                last_levels_ms = now_ms;
            } else if (g_monitor && monitor_take(&g_mon, &hit)) {
                proto_hit(mon_buf, &hit, time_us_32());
                cfg_send(mon_buf);
            } else if (proto_capture_data(&g_proto, mon_buf)) {   // a recording being read: every free report
                cfg_send(mon_buf);
            } else {
                break;
            }
        }

        // MODE button: a press of 30 ms .. 1.5 s toggles PC <-> Switch, saves the mode and re-enumerates
        int down = button_down();
        if (down != btn_state) {
            if (!down) {
                uint32_t held = now_ms - btn_since;
                if (!btn_ignore && held >= 30 && held < 1500) {
                    int mode = g_usb_mode ? 0 : 1;   // from the running mode, not an unsaved change on the page
                    int ok = save_mode(mode) == 0;
                    usb_leave();   // the blink below (about 0.5 s) is the time off the bus
                    leds_blink(mode == 0, mode == 1, ok ? 2 : 6);
                    watchdog_reboot(0, 0, 10);
                    for (;;) tight_loop_contents();
                }
                btn_ignore = 0;
            }
            btn_state = down;
            btn_since = now_ms;
        }
    }
}
