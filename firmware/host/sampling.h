/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

#pragma once
#include <stdatomic.h>

// Independent diagnostic counters, written only by core 1.
typedef struct {
    atomic_uint frames, overruns, hits, max_delay_us;
} sampling_stats_t;

extern sampling_stats_t samples;
void sampling_start(void);
