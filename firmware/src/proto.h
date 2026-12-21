/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

// Settings protocol (PC mode only): the same 64-byte messages over the vendor bulk interface (WebUSB) or the
// vendor HID interface (WebHID, no report ID).
//   host -> device : [0] cmd  [1] seq  [2..] arguments
//   device -> host : [0] cmd | 0x80  [1] seq  [2] status  [3..] payload       (response)
//                    [0] 0xC0 / 0xC1 [1] 0  ...                               (monitor stream)
// Multi-byte values are little-endian.
#pragma once
#include <stdint.h>
#include "capture.h"
#include "detector.h"
#include "monitor.h"
#include "params.h"

#define PROTO_REPORT_SIZE 64
#define PROTO_VERSION 3   // 2: LEVELS carries the baselines and the monitor's own drops; 3: waveform recorder

enum {
    CMD_INFO = 0x01, CMD_GET = 0x02, CMD_SET = 0x03, CMD_SAVE = 0x04, CMD_DEFAULTS = 0x05,
    CMD_PARAM_INFO = 0x06, CMD_MONITOR = 0x07, CMD_BOOTLOADER = 0x08, CMD_REBOOT = 0x09,
    CMD_CAPTURE = 0x0A, CMD_CAPTURE_READ = 0x0B,
    EVT_LEVELS = 0xC0, EVT_HIT = 0xC1, EVT_CAPTURE_DATA = 0xC2,
};
enum { ST_OK = 0, ST_BAD_CMD = 1, ST_BAD_ARG = 2, ST_FLASH = 3 };

#define PROTO_GET_MAX 14

typedef struct {
    kt_settings_t *settings;
    void (*settings_changed)(void);     // apply the RAM settings to the detector now
    int (*save)(void);                  // 0 = ok
    void (*monitor)(int on);
    capture_t *cap;                     // waveform recorder (NULL = none: CAPTURE commands are unknown)
    uint16_t cap_next, cap_end;         // chunks of the recording still to send (EVT_CAPTURE_DATA)
    uint8_t running_mode;               // mode the device enumerated in
    uint8_t board_rev;
    uint8_t chip_rev;                   // SYSINFO CHIP_ID revision
    uint8_t load_result;                // settings_load() result at boot
    uint8_t reset_by_watchdog;          // 1 = the last reset was the watchdog (a hang)
    uint8_t uid[8];
    uint8_t fw_version[3];
} proto_ctx_t;

// Handle one host report. Returns 1 when out[] holds a response to send. *after is set to a deferred
// action (CMD_BOOTLOADER / CMD_REBOOT / 0) that must run once the response has been sent.
int proto_handle(proto_ctx_t *ctx, const uint8_t *in, int len, uint8_t out[PROTO_REPORT_SIZE], int *after);
// dropped    : hits lost for play (hit queue full + ADC resyncs), since boot
// saturated  : bit c = channel c clipped at the ADC range during the period
// base       : baseline (DC level) of each channel, ADC counts
// mon_dropped: hit events not shown because the monitor queue was full (play is not affected), since MONITOR on
// pending    : accepted hits still waiting for a keyboard report
// keys       : debounced K1..K12, bit 0 = K1 (zero on rev 0.3)
void proto_levels(uint8_t out[PROTO_REPORT_SIZE], uint32_t t_ms, const uint16_t level[KT_NCH], uint8_t dropped,
                  uint8_t saturated, const uint16_t base[KT_NCH], uint8_t mon_dropped, uint8_t pending, uint16_t keys);
void proto_hit(uint8_t out[PROTO_REPORT_SIZE], const monitor_hit_t *h, uint32_t now_us);
// Next chunk of the recording the host asked for with CMD_CAPTURE_READ, as an EVT_CAPTURE_DATA report.
// Returns 0 when there is nothing (more) to send; call it whenever the config interface has a free report.
int proto_capture_data(proto_ctx_t *ctx, uint8_t out[PROTO_REPORT_SIZE]);
