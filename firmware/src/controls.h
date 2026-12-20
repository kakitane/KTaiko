/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

// Rev 1.0 physical keys. In both masks bit 0 is K1; 1 means down.
#pragma once
#include <stdint.h>
#include "params.h"

typedef struct {
    uint16_t raw, held;
    uint32_t changed_ms[KT_AUX_KEYS];
} controls_t;

// Start with a zeroed controls_t. Debounce both edges of each key independently.
void controls_sample(controls_t *keys, uint16_t down, uint32_t now_ms);
uint32_t controls_buttons(uint16_t held, const kt_settings_t *s);
