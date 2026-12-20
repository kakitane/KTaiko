/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

#include "sampling.h"
#include "adc_sampler.h"
#include "detector.h"
#include "pico/multicore.h"
#include "pico/stdlib.h"

sampling_stats_t samples;

// Match the normal detector's averaging and resynchronisation limits. No settings
// flash, captures or output queue in this diagnostic.
static void sample_loop(void) {
    static detector_t detector;
    static kt_settings_t settings;
    params_set_board_rev(KT_BOARD_REV10);
    settings_defaults(&settings);
    det_init(&detector, &settings, 2048);
    det_settle(&detector, DET_SETTLE_FRAMES);
    sampler_start();
    enum { STRIDE = KT_NCH * 8, MASK = SAMPLER_RING - 1 };
    uint32_t rd = 0, last = time_us_32();
    unsigned frames = 0, overruns = 0, hits = 0, max_delay = 0;
    for (;;) {
        uint32_t wr = sampler_write_index();
        uint32_t now = time_us_32();
        if (now - last > 1500 || ((wr - rd) & MASK) > SAMPLER_RING * 3 / 4) {
            rd = sampler_write_index() & ~(STRIDE - 1u);
            samples.overruns = ++overruns;
            last = now;
            continue;
        }
        last = now;
        if (((wr - rd) & MASK) < STRIDE) continue;
        uint16_t x[KT_NCH];
        for (int c = 0; c < KT_NCH; ++c) {
            unsigned sum = 0;
            for (int k = 0; k < 8; ++k) sum += g_sampler_ring[rd + k * KT_NCH + c];
            x[c] = sum >> 3;
        }
        if (time_us_32() - last > 1500) continue; // resynchronise on the next pass
        rd = (rd + STRIDE) & MASK;
        det_event_t events[KT_NCH];
        int n = det_process(&detector, x, events);
        for (int i = 0; i < n; ++i) {
            if (!(events[i].flags & DET_ACCEPTED)) continue;
            samples.hits = ++hits;
            if (events[i].delay_us > max_delay) samples.max_delay_us = max_delay = events[i].delay_us;
        }
        atomic_store_explicit(&samples.frames, ++frames, memory_order_relaxed);
    }
}

void sampling_start(void) {
    multicore_launch_core1(sample_loop);
}
