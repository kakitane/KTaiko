/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

// The detector stream is independent of keyboard scheduling. Match a monitored hit to
// its actual press by its position in the zone's FIFO, including older unmonitored hits.
#pragma once
#include "detector.h"
#include "outputs.h"

typedef struct {
    det_event_t event;
    uint32_t decided_us, wait_us;
    uint8_t result, key, remaining;
} monitor_hit_t;

typedef struct {
    monitor_hit_t hits[16];
    uint8_t count, dropped;
} monitor_t;

void monitor_add(monitor_t *m, const det_event_t *e, uint32_t decided_us, key_result_t result, const keyout_t *k);
void monitor_submitted(monitor_t *m, uint8_t started, const kt_settings_t *s, uint32_t now_us);
void monitor_offline(monitor_t *m);
int monitor_take(monitor_t *m, monitor_hit_t *out);
