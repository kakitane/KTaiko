/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

// Hit -> key / button press scheduling (portable, unit-tested on the host).
// Hit admission uses the detection time, even if the USB report is delayed. In queue mode, separate
// presses are separated by an up report. Drop mode never shortens or restarts an active press.
#pragma once
#include <stdint.h>
#include "params.h"

// ---- PC keyboard (boot protocol report: modifier, reserved, 6 keycodes) ----
// The numeric values travel in the optional EVT_HIT output field. A submitted report is
// only confirmed to have reached TinyUSB, not the host or the game.
typedef enum {
    KEY_NO_OUTPUT = 0, KEY_DIRECT = 1, KEY_QUEUED = 2, KEY_HELD = 3, KEY_QUEUE_FULL = 4, KEY_OFFLINE = 5
} key_result_t;

typedef struct {
    uint8_t pressed[ROLE_COUNT];
    uint8_t pending[ROLE_COUNT];        // hits not yet turned into a press
    uint8_t released_ticks[ROLE_COUNT]; // reports sent with the key up since the last release
    uint32_t release_at[ROLE_COUNT];
    uint16_t aux_keys;                 // debounced physical K1..K12, mapped at report time
    uint8_t started;                   // role bits whose press edge is in this report
    uint8_t last[8];                    // previous report
} keyout_t;

void keyout_init(keyout_t *k);
key_result_t keyout_hit(keyout_t *k, const kt_settings_t *s, int role, uint32_t hit_us);
// Advance to now_us and build the 8-byte report; returns 1 if it differs from the previous one.
int keyout_tick(keyout_t *k, const kt_settings_t *s, uint32_t now_us, uint8_t report[8]);

// ---- Switch (HORI-compatible 8-byte input report) ----
typedef struct {
    uint32_t release_at[20];            // per button code (0..13 buttons, 16..19 hat)
    uint32_t released_at[20];           // when the button was last released
    uint32_t pressed_mask;              // bit = button code
    uint32_t aux_buttons;               // mapped physical buttons, independent of drum hold times
    uint32_t aux_sent;                  // physical buttons in the last report, excluding drum presses
    uint32_t reserved_mask;             // drop mode: free buttons claimed for the next report
    uint32_t used_mask;                 // buttons pressed at least once (released_at is valid)
    uint32_t pressed_seq[20];           // press order, for "most recent hat direction"
    uint8_t released_ticks[20];
    uint8_t pending[ROLE_COUNT];
    uint32_t seq;
    uint8_t last[8];
} swout_t;

void swout_init(swout_t *w);
void swout_hit(swout_t *w, const kt_settings_t *s, int role, uint32_t hit_us);
int swout_tick(swout_t *w, const kt_settings_t *s, uint32_t now_us, uint8_t report[8]);

// Report layout helpers (also used by the tests)
#define SW_HAT_NEUTRAL 0x08
