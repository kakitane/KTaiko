/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

// Hit -> key / button press scheduling (portable, unit-tested on the host).
// Both schedulers are ticked once per USB report opportunity and guarantee that every hit becomes
// a separate press edge the host can see: a key that is still down is released for one report and
// pressed again, instead of a hit being merged into the previous press.
#pragma once
#include <stdint.h>
#include "params.h"

// ---- PC keyboard (boot protocol report: modifier, reserved, 6 keycodes) ----
typedef struct {
    uint8_t pressed[ROLE_COUNT];
    uint8_t pending[ROLE_COUNT];        // hits not yet turned into a press
    uint8_t released_ticks[ROLE_COUNT]; // reports sent with the key up since the last release
    uint32_t release_at[ROLE_COUNT];
    uint8_t last[8];                    // previous report
} keyout_t;

void keyout_init(keyout_t *k);
void keyout_hit(keyout_t *k, int role);
// Advance to now_us and build the 8-byte report; returns 1 if it differs from the previous one.
int keyout_tick(keyout_t *k, const kt_settings_t *s, uint32_t now_us, uint8_t report[8]);

// ---- Switch (HORI-compatible 8-byte input report) ----
typedef struct {
    uint32_t release_at[20];            // per button code (0..13 buttons, 16..19 hat)
    uint32_t released_at[20];           // when the button was last released
    uint32_t pressed_mask;              // bit = button code
    uint32_t used_mask;                 // buttons pressed at least once (released_at is valid)
    uint32_t pressed_seq[20];           // press order, for "most recent hat direction"
    uint8_t released_ticks[20];
    uint8_t pending[ROLE_COUNT];
    uint32_t seq;
    uint8_t last[8];
} swout_t;

void swout_init(swout_t *w);
void swout_hit(swout_t *w, int role);
int swout_tick(swout_t *w, const kt_settings_t *s, uint32_t now_us, uint8_t report[8]);

// Report layout helpers (also used by the tests)
#define SW_HAT_NEUTRAL 0x08
