/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

#include "outputs.h"

#include <string.h>

static int time_reached(uint32_t now, uint32_t t) { return (int32_t)(now - t) >= 0; }

// ------------------------------------------------------------------ PC keyboard
void keyout_init(keyout_t *k) {
    memset(k, 0, sizeof(*k));
    for (int r = 0; r < ROLE_COUNT; r++) k->released_ticks[r] = 1;
}

static uint8_t key_of(const kt_settings_t *s, int r) { return (uint8_t)s->v[P_KEY + r]; }

// Boot keyboard: [0] modifier bits, [1] reserved, [2..7] ordinary keys.
static int report_has(const uint8_t report[8], uint8_t code) {
    if (code >= 0xE0) return code <= 0xE7 && (report[0] & (1u << (code - 0xE0)));
    for (int i = 2; i < 8; i++)
        if (report[i] == code) return 1;
    return 0;
}

static void report_add(uint8_t report[8], uint8_t code) {
    if (!code || code > 0xE7 || report_has(report, code)) return;
    if (code >= 0xE0) report[0] |= (uint8_t)(1u << (code - 0xE0));
    else for (int i = 2; i < 8; i++)
        if (!report[i]) { report[i] = code; break; }
}

key_result_t keyout_hit(keyout_t *k, const kt_settings_t *s, int role, uint32_t hit_us) {
    if (role < 0 || role >= ROLE_COUNT) return KEY_NO_OUTPUT;
    int waiting = 0;
    if (k->aux_keys) {
        for (int i = 0; i < KT_AUX_KEYS; i++)
            if ((k->aux_keys & (1u << i)) && s->v[P_AUX_KEY + i] == key_of(s, role)) {
                if (s->v[P_DROP_HELD]) return KEY_HELD;
                waiting = 1;
            }
    }
    for (int q = 0; q < ROLE_COUNT; q++) {
        if (key_of(s, q) != key_of(s, role)) continue;
        // A pending press also claims the key, including aliases in the same USB report.
        if (s->v[P_DROP_HELD] && (k->pending[q] || (k->pressed[q] && !time_reached(hit_us, k->release_at[q]))))
            return KEY_HELD;
        if (k->pending[q] || k->pressed[q]) waiting = 1;
    }
    if (k->pending[role] >= 8) return KEY_QUEUE_FULL;
    k->pending[role]++;
    return waiting ? KEY_QUEUED : KEY_DIRECT;
}

// A hit is waiting for this key (including another zone mapped to it).
static int key_wanted(const keyout_t *k, const kt_settings_t *s, uint8_t code) {
    for (int q = 0; q < ROLE_COUNT; q++)
        if (k->pending[q] && key_of(s, q) == code) return 1;
    return 0;
}

// Zone r's key is up and has been sent up in at least one report, so pressing it is a new key-down edge
// (zones that share a key take turns instead of merging into one long press).
static int key_free(const keyout_t *k, const kt_settings_t *s, int r) {
    if (report_has(k->last, key_of(s, r))) return 0;
    for (int q = 0; q < ROLE_COUNT; q++)
        if (key_of(s, q) == key_of(s, r) && (k->pressed[q] || k->released_ticks[q] < 1)) return 0;
    return 1;
}

int keyout_tick(keyout_t *k, const kt_settings_t *s, uint32_t now_us, uint8_t report[8]) {
    k->started = 0;
    uint32_t hold_us = (uint32_t)s->v[P_KEY_HOLD_MS] * 1000u;
    // 1. releases: when the hold time is over, or early when another hit is waiting for the same key
    for (int r = 0; r < ROLE_COUNT; r++) {
        if (k->pressed[r]) {
            if (time_reached(now_us, k->release_at[r]) || (!s->v[P_DROP_HELD] && key_wanted(k, s, key_of(s, r)))) {
                k->pressed[r] = 0;
                k->released_ticks[r] = 0;
            }
        } else if (k->released_ticks[r] < 255) {
            k->released_ticks[r]++;
        }
    }
    // 2. presses: a key released in this tick stays up for this one report
    for (int r = 0; r < ROLE_COUNT; r++) {
        if (!k->pressed[r] && k->pending[r] && key_free(k, s, r)) {
            k->pressed[r] = 1;
            k->pending[r]--;
            k->started |= (uint8_t)(1u << r);
            k->release_at[r] = now_us + hold_us;
        }
    }
    // Keep all four drum zones even when the six ordinary key slots fill up.
    memset(report, 0, 8);
    for (int r = 0; r < ROLE_COUNT; r++)
        if (k->pressed[r]) report_add(report, key_of(s, r));
    for (int i = 0; i < KT_AUX_KEYS; i++) {
        if (!(k->aux_keys & (1u << i))) continue;
        uint8_t code = (uint8_t)s->v[P_AUX_KEY + i];
        // Leave an up report before a queued hit, even if a physical key shares its usage.
        if (!code || key_wanted(k, s, code)) continue;
        report_add(report, code);
        // Never send an orphan modifier if the six ordinary slots are full.
        if (report_has(report, code)) report[0] |= (uint8_t)s->v[P_AUX_MOD + i];
    }
    int changed = memcmp(report, k->last, 8) != 0;
    memcpy(k->last, report, 8);
    return changed;
}

// ------------------------------------------------------------------ Switch
static const uint8_t HAT_FROM_DIRS[16] = {
    // bit0 up, bit1 right, bit2 down, bit3 left -> HORI hat value (0 = up, clockwise, 8 = neutral)
    8, 0, 2, 1, 4, 8, 3, 8, 6, 7, 8, 8, 5, 8, 8, 8,
};

void swout_init(swout_t *w) {
    memset(w, 0, sizeof(*w));
    for (int b = 0; b < 20; b++) w->released_ticks[b] = 1;
}

static const uint8_t TATACON_BTN[ROLE_COUNT] = {SWB_ZL, SWB_LS, SWB_RS, SWB_ZR};

// Only one direction fits in the hat field, even across simultaneous reservations.
static uint32_t sw_field(int code) { return code >= SWB_UP ? 0xFu << SWB_UP : 1u << code; }
static int sw_busy(uint32_t mask, int code) { return (mask & sw_field(code)) != 0; }

typedef struct {
    int button;  // -1 if all valid buttons are busy
    int oldest;  // a press that queue mode may shorten
    int valid;   // at least one button assigned
    uint32_t lift;  // physical button to release for one report if no alternate is free
} sw_choice_t;

// Prefer the first well-rested button, otherwise the one up longest. Drop mode chooses at
// hit time. Queue mode chooses at report time and may shorten a previous, non-shared press.
static sw_choice_t sw_choose(const swout_t *w, const kt_settings_t *s, int role, uint32_t now_us,
                             uint32_t shared, uint32_t can_shorten) {
    int tatacon = s->v[P_SW_TYPE] == SW_TYPE_TATACON;
    int spread = tatacon ? 1 : (int)s->v[P_SW_SPREAD];
    uint32_t hold_us = (uint32_t)s->v[P_SW_HOLD_MS] * 1000u;
    uint32_t busy = w->pressed_mask;
    int drop = s->v[P_DROP_HELD];
    if (drop) {
        // A deadline can fall between USB polls. Such a button is available again, but
        // must still send its release before the next press.
        for (int b = 0; b < 20; b++)
            if ((busy & (1u << b)) && time_reached(now_us, w->release_at[b])) busy &= ~(1u << b);
        busy |= w->reserved_mask | w->aux_buttons;
    }
    sw_choice_t choice = {.button = -1, .oldest = -1};
    uint32_t best_up = 0;
    int expired = -1;
    for (int i = 0; i < spread; i++) {
        int code = tatacon ? TATACON_BTN[role] : (int)s->v[P_SWBTN + 4 * role + i];
        if (code < 0 || code > SWB_LEFT || (code > SWB_CAPTURE && code < SWB_UP)) continue;
        choice.valid = 1;
        uint32_t bit = 1u << code;
        if (sw_busy(busy, code)) {
            if ((can_shorten & bit) && (choice.oldest < 0 ||
                (int32_t)(w->pressed_seq[code] - w->pressed_seq[choice.oldest]) < 0)) choice.oldest = code;
            continue;
        }
        if (!drop && sw_busy(w->aux_sent, code)) {
            if (!choice.lift) choice.lift = sw_field(code);
            continue;
        }
        if (w->pressed_mask & bit) {
            if (expired < 0) expired = code;
            continue;
        }
        if (!drop && !w->released_ticks[code]) continue;
        uint32_t up = now_us - w->released_at[code];
        if (!(w->used_mask & bit) || up >= hold_us) { choice.button = code; break; }
        if (!(shared & bit) && (choice.button < 0 || up > best_up)) { choice.button = code; best_up = up; }
    }
    if (choice.button < 0) choice.button = expired;
    return choice;
}

void swout_hit(swout_t *w, const kt_settings_t *s, int role, uint32_t hit_us) {
    if (role < 0 || role >= ROLE_COUNT) return;
    if (s->v[P_DROP_HELD]) {
        int button = sw_choose(w, s, role, hit_us, 0, 0).button;
        if (button >= 0) w->reserved_mask |= 1u << button;
    } else if (w->pending[role] < 8) {
        w->pending[role]++;
    }
}

static void sw_press(swout_t *w, int b, uint32_t release_at) {
    w->pressed_mask |= 1u << b;
    w->used_mask |= 1u << b;
    w->release_at[b] = release_at;
    w->pressed_seq[b] = ++w->seq;
}

static void sw_release(swout_t *w, int b, uint32_t now_us) {
    w->pressed_mask &= ~(1u << b);
    w->released_ticks[b] = 0;
    w->released_at[b] = now_us;
}

int swout_tick(swout_t *w, const kt_settings_t *s, uint32_t now_us, uint8_t report[8]) {
    uint32_t hold_us = (uint32_t)s->v[P_SW_HOLD_MS] * 1000u;
    uint32_t manual = w->aux_buttons;
    // 1. releases due. An already-up button may be pressed again this report. A button
    // released in this report must wait until the next one.
    for (int b = 0; b < 20; b++) {
        if (w->pressed_mask & (1u << b)) {
            if (time_reached(now_us, w->release_at[b])) sw_release(w, b, now_us);
        } else {
            if (w->released_ticks[b] < 255) w->released_ticks[b]++;
            // Clear used_mask once the button has been up for hold_us so a 71.6 min uint32_t wrap cannot
            // make an idle button look freshly released.
            if ((w->used_mask & (1u << b)) && (now_us - w->released_at[b]) >= hold_us)
                w->used_mask &= ~(1u << b);
        }
    }
    // 2. new presses
    if (s->v[P_DROP_HELD]) {
        for (int b = 0; b < 20; b++) {
            // The main loop may have sampled now_us before the detector queued this hit.
            if (!(w->reserved_mask & (1u << b))) continue;
            manual &= ~sw_field(b);
            if (sw_busy(w->pressed_mask | w->aux_sent, b) || !w->released_ticks[b]) continue;
            sw_press(w, b, now_us + hold_us);
            w->reserved_mask &= ~(1u << b);
        }
    } else {
        // Shared mappings serialize hits with a full press and release interval so
        // a game sampling more slowly than USB can distinguish the two edges.
        uint32_t shared = 0, mapped = 0;
        if (s->v[P_SW_TYPE] != SW_TYPE_TATACON) {
            for (int r = 0; r < ROLE_COUNT; r++) {
                uint32_t zone = 0;
                for (int i = 0; i < s->v[P_SW_SPREAD]; i++) {
                    unsigned code = (unsigned)s->v[P_SWBTN + 4 * r + i];
                    if (code <= SWB_LEFT) zone |= 1u << code;
                }
                shared |= mapped & zone;
                mapped |= zone;
            }
        }
        // Only pre-existing presses can be shortened. A new press must reach a report first.
        const uint32_t previous = w->pressed_mask & ~shared;
        for (int r = 0; r < ROLE_COUNT; r++) {
            if (!w->pending[r]) continue;
            sw_choice_t c = sw_choose(w, s, r, now_us, shared, previous & w->pressed_mask);
            if (!c.valid) w->pending[r] = 0;
            else if (c.button >= 0) {
                sw_press(w, c.button, now_us + hold_us);
                w->pending[r]--;
            } else if (c.oldest >= 0) {
                sw_release(w, c.oldest, now_us);
            } else {
                manual &= ~c.lift;
            }
        }
    }
    // 3. report: buttons (LE16), hat, LX LY RX RY centred, vendor byte
    if (sw_busy(w->pressed_mask, SWB_UP)) manual &= ~sw_field(SWB_UP);
    w->aux_sent = manual & ~w->pressed_mask;
    uint32_t combined = w->pressed_mask | w->aux_sent;
    uint16_t buttons = (uint16_t)(combined & 0x3FFFu);
    uint8_t dirs = (uint8_t)((combined >> SWB_UP) & 0xF);
    report[0] = (uint8_t)buttons;
    report[1] = (uint8_t)(buttons >> 8);
    report[2] = HAT_FROM_DIRS[dirs];
    report[3] = report[4] = report[5] = report[6] = 0x80;
    report[7] = 0;
    int changed = memcmp(report, w->last, 8) != 0;
    memcpy(w->last, report, 8);
    return changed;
}
