/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

// One supervised J3 session per boot. No settings flash, keyboard output or gamepad emulation.
#include <stdio.h>
#include "pico/stdlib.h"
#include "hardware/clocks.h"
#include "hardware/dma.h"
#include "hardware/pio.h"
#include "hardware/structs/pads_bank0.h"
#include "hardware/watchdog.h"
#include "tusb.h"
#include "device/dcd.h"
#include "host/hcd.h"
#include "pio_usb.h"
#include "commands.h"
#include "port.h"
#include "params.h"
#include "sampling.h"

enum { DP = KTAIKO_PIN_HOST_DP, DM = KTAIKO_PIN_HOST_DM, EN = KTAIKO_PIN_HOST_EN,
       FAULT = KTAIKO_PIN_HOST_FAULT, TX_DMA = 1 };
_Static_assert(DP == DM + 1, "J3 requires DMDP pin order");

static host_port_t port;
static port_inputs_t inputs;
static bench_parser_t parser;
static volatile bool tripped, frames, powered, detached;
static const char *volatile reason;
static bool engine, timer_started, used, checked;
static repeating_timer_t timer;
static uint16_t vid, pid, measured_mv;
static unsigned interfaces, reports, errors;
static uint32_t active_ms;
static tusb_desc_configuration_t downstream;
static unsigned declared_ma;

static uint32_t now_ms(void) { return to_ms_since_boot(get_absolute_time()); }

static void isolate(void) {
    // Pad output disable has priority over the USB reset code's output-enable override.
    hw_set_bits(&pads_bank0_hw->io[DP], PADS_BANK0_GPIO0_OD_BITS);
    hw_set_bits(&pads_bank0_hw->io[DM], PADS_BANK0_GPIO0_OD_BITS);
    __dmb();
}

static void remember_stop(const char *why) {
    uint32_t irq = save_and_disable_interrupts();
    if (!reason) reason = why;
    restore_interrupts(irq);
}

static void trip(const char *why) {
    tripped = true;
    frames = false;
    isolate();
    gpio_put(EN, 0);
    powered = false;
    remember_stop(why);
}

static void fault_irq(uint pin, uint32_t events) {
    (void)pin;
    (void)events;
    trip("host_fault");
}

// Host enumeration includes blocking delays. Isolate at event arrival, before the next task poll.
void tud_event_hook_cb(uint8_t rhport, uint32_t event, bool in_isr) {
    (void)in_isr;
    if (rhport != 0 || !powered) return;
    if (event == DCD_EVENT_BUS_RESET) trip("reset");
    if (event == DCD_EVENT_UNPLUGGED) trip("unplug");
    if (event == DCD_EVENT_SUSPEND) trip("suspend");
}

void tuh_event_hook_cb(uint8_t rhport, uint32_t event, bool in_isr) {
    (void)in_isr;
    if (rhport == 1 && event == HCD_EVENT_DEVICE_REMOVE && powered) {
        detached = true;
        trip("detach");
    }
}

static void release_bus(void) {
    frames = false;
    isolate();
    if (timer_started) {
        cancel_repeating_timer(&timer);
        timer_started = false;
    }
    if (engine) {
        pio_set_sm_mask_enabled(pio1, 7u, false);
        dma_channel_abort(TX_DMA);
        engine = false;
    }
    gpio_disable_pulls(DP);
    gpio_disable_pulls(DM);
}

static void power(bool enable) {
    uint32_t irq = save_and_disable_interrupts();
    powered = enable && !tripped && gpio_get(FAULT) && tud_ready() && tud_cdc_connected();
    gpio_put(EN, powered);
    restore_interrupts(irq);
}

static bool frame_tick(repeating_timer_t *t) {
    (void)t;
    if (frames && !tripped) pio_usb_host_frame();
    return true;
}

static bool start_bus(void) {
    pio_usb_configuration_t cfg = PIO_USB_DEFAULT_CONFIG;
    cfg.pin_dp = DP;
    cfg.pinout = PIO_USB_PINOUT_DMDP;
    cfg.pio_tx_num = cfg.pio_rx_num = 1;
    cfg.tx_ch = TX_DMA;
    cfg.skip_alarm_pool = true;
    if (dma_channel_is_claimed(TX_DMA) || !tuh_configure(1, TUH_CFGID_RPI_PIO_USB_CONFIGURATION, &cfg))
        return false;
    // pio_gpio_init clears pad overrides. Serialize this single setup with the fault ISR.
    const tusb_rhport_init_t host = {.role = TUSB_ROLE_HOST, .speed = TUSB_SPEED_FULL};
    uint32_t irq = save_and_disable_interrupts();
    bool ok = powered && !tripped && gpio_get(FAULT) && gpio_get(EN);
    if (ok) {
        engine = true;
        ok = tusb_init(1, &host);
        gpio_disable_pulls(DP); // external 15 kOhm resistors on the board
        gpio_disable_pulls(DM);
    }
    restore_interrupts(irq);
    if (!ok || tripped || !gpio_get(FAULT)) return false;
    frames = true;
    timer_started = add_repeating_timer_us(-1000, frame_tick, NULL, &timer);
    active_ms = now_ms();
    return timer_started && !tripped;
}

static const port_io_t io = {release_bus, power, start_bus};

static void stop_session(const char *why) {
    if (port.state == PORT_RAMP || port.state == PORT_ACTIVE) remember_stop(why);
    port_stop(&port);
}

static void poll_session(uint32_t ms) {
    port_state_t previous = port.state;
    port_poll(&port, &inputs, ms);
    if (previous != PORT_RAMP && previous != PORT_ACTIVE) return;
    if (port.state == PORT_OFF) remember_stop("upstream");
    if (port.state == PORT_FAULT) {
        if (inputs.fault) remember_stop("power");
        else if (ms - port.enabled_ms >= CONFIRM_MS) remember_stop("vbus_timeout");
        else remember_stop("bus_start");
    }
}

static void failure(const char *why) {
    errors++;
    trip(why);
}

static void request_report(uint8_t addr, uint8_t idx) {
    if (!tripped && !detached && !tuh_hid_receive_report(addr, idx)) failure("hid_request");
}

// The bundled TinyUSB enumerates configuration 1 before invoking the mount callback.
// This additional check catches a mismatched device; the pre-power budget is still required.
static void check_config(tuh_xfer_t *xfer) {
    if (xfer->result != XFER_RESULT_SUCCESS || xfer->actual_len != sizeof downstream ||
        downstream.bLength != sizeof downstream || downstream.bDescriptorType != TUSB_DESC_CONFIGURATION) {
        failure("descriptor");
        return;
    }
    declared_ma = 2u * downstream.bMaxPower;
    if (declared_ma > inputs.load_ma) {
        failure("budget");
        return;
    }
    checked = true;
    for (unsigned i = 0; i < CFG_TUH_HID; i++) {
        if (tuh_hid_mounted(xfer->daddr, i)) request_report(xfer->daddr, i);
    }
}

void tuh_mount_cb(uint8_t addr) {
    tuh_vid_pid_get(addr, &vid, &pid);
    if (!interfaces) failure("no_hid");
    else if (!tuh_descriptor_get_configuration(addr, 0, &downstream, sizeof downstream, check_config, 0))
        failure("descriptor");
}

void tuh_umount_cb(uint8_t addr) {
    (void)addr;
    detached = true;
}

void tuh_hid_mount_cb(uint8_t addr, uint8_t idx, const uint8_t *desc, uint16_t len) {
    (void)addr;
    (void)idx;
    (void)desc;
    (void)len;
    interfaces++;
}

void tuh_hid_report_received_cb(uint8_t addr, uint8_t idx, const uint8_t *report, uint16_t len) {
    (void)report;
    if (len) reports++;
    else errors++;
    request_report(addr, idx);
}

static void offline(const char *why) {
    stop_session(why);
    parser = (bench_parser_t){0};
}

void tud_umount_cb(void) { offline("unplug"); }
void tud_suspend_cb(bool remote_wakeup_en) { (void)remote_wakeup_en; offline("suspend"); }
void tud_cdc_line_state_cb(uint8_t itf, bool dtr, bool rts) {
    (void)itf;
    (void)rts;
    if (!dtr) offline("dtr");
}

static void status(void) {
    static const char *const names[] = {"absent", "off", "ramp", "active", "fault"};
    char line[288];
    const char *why = reason;
    snprintf(line, sizeof line, "J3 %s used=%u chip=%u fault=%u reason=%s mv=%u id=%04x:%04x ma=%u checked=%u "
             "hid=%u reports=%u errors=%u detached=%u adc=%u overruns=%u hits=%u max_delay_us=%u\r\n",
             names[port.state], used, rp2350_chip_version(), inputs.fault || tripped || port.state == PORT_FAULT,
             why ? why : "-", measured_mv,
             vid, pid, declared_ma, checked, interfaces, reports, errors, detached,
             samples.frames, samples.overruns, samples.hits, samples.max_delay_us);
    tud_cdc_write_str(line);
}

static void command(bench_cmd_t cmd) {
    if (cmd.op == CMD_NONE) return;
    if (cmd.op == CMD_ARM && !used && port.state == PORT_OFF && !inputs.fault && samples.frames &&
        !gpio_get(KTAIKO_PIN_MODE_BTN)) {
        inputs.board_ma = cmd.board_ma;
        inputs.load_ma = cmd.load_ma;
        inputs.qualified = true;
        used = port_start(&port, &inputs, now_ms());
    } else if (cmd.op == CMD_VBUS && port.state == PORT_RAMP && now_ms() - port.enabled_ms >= 1000) {
        measured_mv = cmd.mv;
        inputs.vbus_good = true;
        poll_session(now_ms());
    } else if (cmd.op == CMD_STOP) {
        stop_session("stop");
    } else if (cmd.op != CMD_STATUS) {
        stop_session("rejected");
        tud_cdc_write_str("rejected\r\n");
    }
    status();
}

static bool board_present(void) {
    const uint pin = KTAIKO_PIN_BOARD_ID;
    gpio_init(pin);
    gpio_put(pin, 0);
    gpio_set_dir(pin, GPIO_OUT);
    sleep_us(20);
    gpio_set_dir(pin, GPIO_IN);
    gpio_pull_up(pin);
    sleep_us(100);
    bool present = !gpio_get(pin);
    gpio_disable_pulls(pin);
    gpio_set_input_enabled(pin, false);
    return present;
}

int main(void) {
    set_sys_clock_khz(120000, true);
    bool present = board_present();
    if (present) {
        gpio_init(FAULT);
        gpio_pull_up(FAULT);
        gpio_init(EN);
        gpio_put(EN, 0);
        gpio_set_dir(EN, GPIO_OUT);
        gpio_init(KTAIKO_PIN_MODE_BTN);
        gpio_pull_up(KTAIKO_PIN_MODE_BTN);
        gpio_set_irq_enabled_with_callback(FAULT, GPIO_IRQ_EDGE_FALL, true, fault_irq);
    }
    port_init(&port, present ? KT_BOARD_REV10 : KT_BOARD_REV03, &io);
    port.ramp_timeout_ms = CONFIRM_MS;
    inputs.granted_ma = BENCH_MA;
    if (present) sampling_start();
    const tusb_rhport_init_t dev = {.role = TUSB_ROLE_DEVICE, .speed = TUSB_SPEED_FULL};
    if (!tusb_init(0, &dev)) return 1;
    watchdog_enable(1500, true);
    uint32_t last_adc_ms = now_ms(), last_frames = 0;
    for (;;) {
        tud_task_ext(0, false);
        uint32_t ms = now_ms();
        if (present && !tripped && ms - last_adc_ms >= 100) {
            unsigned count = samples.frames;
            if (count == last_frames) failure("adc_stall");
            last_frames = count;
            last_adc_ms = ms;
        }
        inputs.upstream_ready = tud_mounted() && !tud_suspended() && tud_cdc_connected();
        inputs.fault = present && (tripped || !gpio_get(FAULT) ||
            ((port.state == PORT_RAMP || port.state == PORT_ACTIVE) && !powered));
        poll_session(ms);
        if (port.state == PORT_ACTIVE) {
            if (!checked && ms - active_ms >= 5000) failure("enum_timeout");
            if (detached) stop_session("detach");
            else if (ms - active_ms >= RUN_MS) stop_session("limit");
        }
        if (inputs.upstream_ready) {
            if (tud_cdc_available()) command(bench_feed(&parser, (char)tud_cdc_read_char()));
            tud_cdc_write_flush();
        }
        if (port.state == PORT_ACTIVE && !tripped) tuh_task_ext(0, false);
        watchdog_update();
    }
}
