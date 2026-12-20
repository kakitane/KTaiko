/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

// Replay ngspice's uniformly sampled voltages through the rev 1.0 detector.
// Input: time (s), AIN0..3 (V) every 2 us. Output per phase: offset_us [ch:time_us ...].
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include "detector.h"

enum { STEP_US = 2, STEPS = DET_FRAME_US / STEP_US, MAX_ROWS = 100000 };
_Static_assert(STEPS == 8 * KT_NCH, "expected eight round-robin scans per frame");
static uint16_t samples[MAX_ROWS][KT_NCH];

int main(int argc, char **argv) {
    int rows = 0;
    double t, v;
    while (scanf("%lf", &t) == 1) {
        if (rows == MAX_ROWS || !isfinite(t) || fabs(t * 1e6 - rows * STEP_US) > 0.01) return 1;
        for (int c = 0; c < KT_NCH; c++) {
            if (scanf("%lf", &v) != 1 || !isfinite(v)) return 1;
            double adc = v * 4096.0 / 3.3;
            samples[rows][c] = adc < 0 ? 0 : adc > 4095 ? 4095 : (uint16_t)adc;
        }
        rows++;
    }
    if (!feof(stdin) || rows <= STEPS) return 1;

    kt_settings_t settings;
    params_set_board_rev(KT_BOARD_REV10);
    settings_defaults(&settings);
    if (argc == 2 && !settings_set(&settings, P_DYN_TAU_MS, atoi(argv[1]))) return 1;
    for (int offset = 0; offset < STEPS; offset++) {
        detector_t det;
        det_event_t ev[KT_NCH];
        det_init(&det, &settings, samples[0][0]);
        det_seed_baseline(&det, samples[0]);
        for (int f = 0; f < 400; f++) det_process(&det, samples[0], ev);
        uint32_t start = det.frame * DET_FRAME_US;
        printf("%d", offset * STEP_US);
        for (int i = offset; i + STEPS <= rows; i += STEPS) {
            uint16_t x[KT_NCH];
            for (int c = 0; c < KT_NCH; c++) {
                uint32_t sum = 0;
                for (int k = 0; k < 8; k++) sum += samples[i + k * KT_NCH][c];
                x[c] = (uint16_t)(sum >> 3);
            }
            int n = det_process(&det, x, ev);
            for (int j = 0; j < n; j++)
                if (ev[j].flags & DET_ACCEPTED)
                    printf(" %u:%u", (unsigned)ev[j].ch, (unsigned)(ev[j].t_us - start + offset * STEP_US));
        }
        puts("");
    }
    return 0;
}
