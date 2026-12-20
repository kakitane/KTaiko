/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

// Host-side stand-in for the device's config interface, built from the firmware's own proto.c /
// params.c / settings_store.c. Reads one 64-byte request per line (128 hex chars) on stdin and prints
// the 64-byte response as hex (or "NONE"); "SAVE" writes to a RAM flash. Used by
// tests/web_proto_test.js to check that web/settings/proto.js and the firmware agree on the wire format.
#include <math.h>
#include <stdio.h>
#include <string.h>

#include "proto.h"
#include "settings_store.h"

static uint8_t flash[2][SETTINGS_SECTOR_SIZE];
static const uint8_t *rd(int s) { return flash[s]; }
static int wr(int s, const uint8_t *d, size_t n) { memset(flash[s], 0xFF, sizeof(flash[s])); memcpy(flash[s], d, n); return 0; }
static const settings_flash_ops_t OPS = {rd, wr};
static settings_store_t store;
static kt_settings_t set;
static int monitor_on;
static capture_t cap;

// After an ARM: what core1 would record. A quiet input, then one hit on CH1 (900 counts, 900 Hz, 10 ms decay)
// with 30 % crosstalk into CH0 arriving 0.2 ms later.
static void record(void) {
    static detector_t d;
    det_init(&d, &set, 2048);
    for (uint32_t f = 0; f < 20000 && !capture_ready(&cap); f++) {
        uint16_t x[KT_NCH];
        for (int c = 0; c < KT_NCH; c++) {
            double t = (double)f * DET_FRAME_US * 1e-6 - 0.040 - (c == 0 ? 0.0002 : 0);
            double k = c == 1 ? 1.0 : c == 0 ? 0.3 : 0.0;
            double v = 2048 + (t > 0 ? 900 * k * exp(-t / 0.010) * sin(2 * 3.14159265358979 * 900 * t) : 0);
            x[c] = (uint16_t)(v + 0.5);
        }
        det_event_t ev[KT_NCH];
        int n = det_process(&d, x, ev);
        capture_frame(&cap, x, ev, n, &d);
    }
}

static int save(void) { return settings_save(&store, &set); }
static void mon(int on) { monitor_on = on; }

int main(int argc, char **argv) {
    int rev = KT_BOARD_REV03;
    if (argc == 2 && strcmp(argv[1], "--rev10") == 0) rev = KT_BOARD_REV10;
    else if (argc != 1) return 2;
    params_set_board_rev(rev);
    memset(flash, 0xFF, sizeof(flash));
    settings_load(&store, &OPS, &set);
    capture_init(&cap);
    proto_ctx_t ctx = {.settings = &set, .save = save, .monitor = mon, .cap = &cap, .running_mode = 0, .board_rev = rev, .fw_version = {KTAIKO_VERSION_MAJOR, KTAIKO_VERSION_MINOR, KTAIKO_VERSION_PATCH},
                       .chip_rev = 2, .uid = {1, 2, 3, 4, 5, 6, 7, 8}};
    char line[512];
    setvbuf(stdout, NULL, _IONBF, 0);
    while (fgets(line, sizeof(line), stdin)) {
        uint8_t in[64] = {0}, out[64];
        for (int i = 0; i < 64 && line[2 * i] && line[2 * i] != '\n' && line[2 * i] != '\r'; i++) {
            unsigned v = 0;
            if (sscanf(line + 2 * i, "%2x", &v) != 1) break;
            in[i] = (uint8_t)v;
        }
        int after;
        if (!proto_handle(&ctx, in, 64, out, &after)) { printf("NONE\n"); continue; }
        for (int i = 0; i < 64; i++) printf("%02x", out[i]);
        printf("\n");
        if (in[0] == CMD_CAPTURE && in[2] == 1) record();
        // the stream a CAPTURE_READ starts; chunk 7 is lost the first time (the page must ask for it again)
        static int dropped7;
        while (proto_capture_data(&ctx, out)) {
            if ((out[2] | out[3] << 8) == 7 && !dropped7) { dropped7 = 1; continue; }
            for (int i = 0; i < 64; i++) printf("%02x", out[i]);
            printf("\n");
        }
        if (monitor_on) {   // one sample of each stream report after enabling the monitor
            uint16_t lv[KT_NCH] = {11, 22, 33, 44}, base[KT_NCH] = {2048, 1990, 2105, 4095};
            proto_levels(out, 1234, lv, 0, 0x05, base, 3, 2, 0x801);
            for (int i = 0; i < 64; i++) printf("%02x", out[i]);
            printf("\n");
            det_event_t e = {.t_us = 5678, .peak = 999, .ch = 3, .role = 3, .flags = DET_ACCEPTED};
            monitor_hit_t h = {.event = e, .decided_us = 9000, .wait_us = 1234, .result = KEY_QUEUED, .key = 14};
            proto_hit(out, &h, 10500);
            for (int i = 0; i < 64; i++) printf("%02x", out[i]);
            printf("\n");
            monitor_on = 0;
        }
    }
    return 0;
}
