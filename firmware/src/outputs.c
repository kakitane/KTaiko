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

void keyout_hit(keyout_t *k, int role) {
    if (role >= 0 && role < ROLE_COUNT && k->pending[role] < 8) k->pending[role]++;
}

static uint8_t key_of(const kt_settings_t *s, int r) { return (uint8_t)s->v[P_KEY + r]; }

// A hit is waiting for the key that zone r holds (its own next hit, or another zone set to the same key).
static int key_wanted(const keyout_t *k, const kt_settings_t *s, int r) {
    for (int q = 0; q < ROLE_COUNT; q++)
        if (k->pending[q] && key_of(s, q) == key_of(s, r)) return 1;
    return 0;
}

// Zone r's key is up and has been sent up in at least one report, so pressing it is a new key-down edge
// (zones that share a key take turns instead of merging into one long press).
static int key_free(const keyout_t *k, const kt_settings_t *s, int r) {
    for (int q = 0; q < ROLE_COUNT; q++)
        if (key_of(s, q) == key_of(s, r) && (k->pressed[q] || k->released_ticks[q] < 1)) return 0;
    return 1;
}

int keyout_tick(keyout_t *k, const kt_settings_t *s, uint32_t now_us, uint8_t report[8]) {
    uint32_t hold_us = (uint32_t)s->v[P_KEY_HOLD_MS] * 1000u;
    // 1. releases: when the hold time is over, or early when another hit is waiting for the same key
    for (int r = 0; r < ROLE_COUNT; r++) {
        if (k->pressed[r]) {
            if (time_reached(now_us, k->release_at[r]) || key_wanted(k, s, r)) {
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
            k->release_at[r] = now_us + hold_us;
        }
    }
    // boot keyboard report: [0] modifier bits (usages 0xE0..0xE7: Ctrl, Shift, Alt, GUI), [2..7] other keys
    memset(report, 0, 8);
    int n = 0;
    for (int r = 0; r < ROLE_COUNT; r++)
        if (k->pressed[r]) {
            uint8_t code = key_of(s, r);
            if (code >= 0xE0 && code <= 0xE7) {
                report[0] |= (uint8_t)(1u << (code - 0xE0));
                continue;
            }
            int dup = 0;
            for (int i = 0; i < n; i++) dup |= report[2 + i] == code;
            if (!dup && n < 6) report[2 + n++] = code;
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

void swout_hit(swout_t *w, int role) {
    if (role >= 0 && role < ROLE_COUNT && w->pending[role] < 8) w->pending[role]++;
}

static int is_hat(int code) { return code >= SWB_UP && code <= SWB_LEFT; }

static int usable(const swout_t *w, int code) {
    if (code == SWB_NONE || code > SWB_LEFT || (code > SWB_CAPTURE && code < SWB_UP)) return 0;
    if (w->pressed_mask & (1u << code)) return 0;
    if (w->released_ticks[code] < 1) return 0;
    // the hat shows one direction: do not use a direction while another one is held
    if (is_hat(code) && (w->pressed_mask & (0xFu << SWB_UP))) return 0;
    return 1;
}

static void sw_release(swout_t *w, int b, uint32_t now_us) {
    w->pressed_mask &= ~(1u << b);
    w->released_ticks[b] = 0;
    w->released_at[b] = now_us;
}

int swout_tick(swout_t *w, const kt_settings_t *s, uint32_t now_us, uint8_t report[8]) {
    uint32_t hold_us = (uint32_t)s->v[P_SW_HOLD_MS] * 1000u;
    int spread = (int)s->v[P_SW_SPREAD];
    // 1. releases due
    for (int b = 0; b < 20; b++) {
        if (w->pressed_mask & (1u << b)) {
            if (time_reached(now_us, w->release_at[b])) sw_release(w, b, now_us);
        } else if (w->released_ticks[b] < 255) {
            w->released_ticks[b]++;
        }
    }
    // 2. new presses. The game reads the pad once per frame (60 fps), so a release must last as long as a
    //    press (sw_hold_ms) to be seen: take the first button of the zone's list that has been up that long
    //    (at normal tempo always the first one), else the one that has been up the longest.
    for (int r = 0; r < ROLE_COUNT; r++) {
        if (!w->pending[r]) continue;
        int chosen = -1, fallback = -1, oldest = -1;
        uint32_t oldest_seq = 0, best_up = 0;
        for (int i = 0; i < spread; i++) {
            int code = (int)s->v[P_SWBTN + 4 * r + i];
            if (code == SWB_NONE) continue;
            if (usable(w, code)) {
                uint32_t up = now_us - w->released_at[code];
                if (!(w->used_mask & (1u << code)) || up >= hold_us) { chosen = code; break; }
                if (fallback < 0 || up > best_up) { fallback = code; best_up = up; }
                continue;
            }
            if ((w->pressed_mask & (1u << code)) && (oldest < 0 || (int32_t)(w->pressed_seq[code] - oldest_seq) < 0)) {
                oldest = code;
                oldest_seq = w->pressed_seq[code];
            }
        }
        if (chosen < 0) chosen = fallback;
        if (chosen >= 0) {
            w->pressed_mask |= 1u << chosen;
            w->used_mask |= 1u << chosen;
            w->release_at[chosen] = now_us + hold_us;
            w->pressed_seq[chosen] = ++w->seq;
            w->pending[r]--;
        } else if (oldest >= 0) {
            // every button of the zone is down: release the oldest now, it is pressed again next tick
            sw_release(w, oldest, now_us);
        }
    }
    // 3. report: buttons (LE16), hat, LX LY RX RY centred, vendor byte
    uint16_t buttons = (uint16_t)(w->pressed_mask & 0x3FFFu);
    uint8_t dirs = (uint8_t)((w->pressed_mask >> SWB_UP) & 0xF);
    report[0] = (uint8_t)buttons;
    report[1] = (uint8_t)(buttons >> 8);
    report[2] = HAT_FROM_DIRS[dirs];
    report[3] = report[4] = report[5] = report[6] = 0x80;
    report[7] = 0;
    int changed = memcmp(report, w->last, 8) != 0;
    memcpy(w->last, report, 8);
    return changed;
}
