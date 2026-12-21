/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

#include "controls.h"

#define DEBOUNCE_MS 5

void controls_sample(controls_t *keys, uint16_t down, uint32_t now_ms) {
    down &= (1u << KT_AUX_KEYS) - 1;
    if (down == keys->raw && down == keys->held) return;
    for (int i = 0; i < KT_AUX_KEYS; i++) {
        uint16_t bit = (uint16_t)(1u << i);
        if ((down ^ keys->raw) & bit) keys->changed_ms[i] = now_ms;
        else if (((down ^ keys->held) & bit) && now_ms - keys->changed_ms[i] >= DEBOUNCE_MS)
            keys->held ^= bit;
    }
    keys->raw = down;
}

uint32_t controls_buttons(uint16_t held, const kt_settings_t *s) {
    uint32_t buttons = 0;
    for (int i = 0; i < KT_AUX_KEYS; i++) {
        if (!(held & (1u << i))) continue;
        unsigned b = (unsigned)s->v[P_AUX_SW + i];
        if (b <= SWB_LEFT) buttons |= 1u << b;
        buttons |= (uint32_t)s->v[P_AUX_MASK + i];
    }
    // Opposite directions cancel on their own axis. Adjacent directions form a diagonal.
    const uint32_t vertical = (1u << SWB_UP) | (1u << SWB_DOWN);
    const uint32_t horizontal = (1u << SWB_LEFT) | (1u << SWB_RIGHT);
    if ((buttons & vertical) == vertical) buttons &= ~vertical;
    if ((buttons & horizontal) == horizontal) buttons &= ~horizontal;
    return buttons;
}
