/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

#include "proto.h"

#include <string.h>

#include "settings_store.h"

_Static_assert(CAP_SIZE <= 0xFFFFu, "capture image size must fit in uint16");

static void put32(uint8_t *p, uint32_t v) { p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); p[2] = (uint8_t)(v >> 16); p[3] = (uint8_t)(v >> 24); }
static void put16(uint8_t *p, uint16_t v) { p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); }
static uint32_t get32(const uint8_t *p) { return p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24; }

int proto_handle(proto_ctx_t *ctx, const uint8_t *in, int len, uint8_t out[PROTO_REPORT_SIZE], int *after) {
    *after = 0;
    if (len < 2) return 0;
    memset(out, 0, PROTO_REPORT_SIZE);
    uint8_t cmd = in[0];
    uint8_t resp_id = (uint8_t)(cmd | 0x80u);
    // Keep error responses out of the 0xC0..0xCF stream-event range so an unknown command cannot spoof EVT_*.
    if (resp_id >= 0xC0u && resp_id <= 0xCFu) resp_id = 0xFFu;
    out[0] = resp_id;
    out[1] = in[1];
    uint8_t *st = &out[2], *pl = &out[3];
    *st = ST_OK;
    switch (cmd) {
    case CMD_INFO:
        pl[0] = 'K'; pl[1] = 'T';
        pl[2] = PROTO_VERSION;
        memcpy(pl + 3, ctx->fw_version, 3);
        put16(pl + 6, SETTINGS_SCHEMA);
        put16(pl + 8, P_COUNT);
        pl[10] = KT_NCH;
        pl[11] = ctx->running_mode;
        pl[12] = ctx->board_rev;
        memcpy(pl + 13, ctx->uid, 8);
        pl[21] = ctx->load_result;
        pl[22] = ctx->reset_by_watchdog;
        pl[23] = ctx->chip_rev + 1;   // zero padding on firmware without this field
        break;
    case CMD_GET: {
        if (len < 4) { *st = ST_BAD_ARG; break; }
        int first = in[2], count = in[3];
        if (count < 1 || count > PROTO_GET_MAX || first + count > P_COUNT) { *st = ST_BAD_ARG; break; }
        pl[0] = (uint8_t)first;
        pl[1] = (uint8_t)count;
        for (int i = 0; i < count; i++) put32(pl + 2 + 4 * i, (uint32_t)ctx->settings->v[first + i]);
        break;
    }
    case CMD_SET: {
        if (len < 7) { *st = ST_BAD_ARG; break; }
        int id = in[2];
        int32_t val = (int32_t)get32(in + 3);
        if (!settings_set(ctx->settings, id, val)) { *st = ST_BAD_ARG; }
        else if (ctx->settings_changed) ctx->settings_changed();
        pl[0] = (uint8_t)id;
        if (id < P_COUNT) put32(pl + 1, (uint32_t)ctx->settings->v[id]);
        break;
    }
    case CMD_SAVE:
        if (!ctx->save || ctx->save()) *st = ST_FLASH;
        break;
    case CMD_DEFAULTS: {
        int32_t mode = ctx->settings->v[P_MODE];     // keep the mode: defaults must not switch the USB personality
        settings_defaults(ctx->settings);
        ctx->settings->v[P_MODE] = mode;
        if (ctx->settings_changed) ctx->settings_changed();
        break;
    }
    case CMD_PARAM_INFO: {
        if (len < 3 || in[2] >= P_COUNT) { *st = ST_BAD_ARG; break; }
        const param_info_t *p = &PARAM_INFO[in[2]];
        pl[0] = in[2];
        put32(pl + 1, (uint32_t)p->min);
        put32(pl + 5, (uint32_t)p->max);
        put32(pl + 9, (uint32_t)param_default(in[2]));
        size_t n = strlen(p->name);
        if (n > PROTO_REPORT_SIZE - 3 - 13 - 1) n = PROTO_REPORT_SIZE - 3 - 13 - 1;
        memcpy(pl + 13, p->name, n);
        break;
    }
    case CMD_MONITOR:
        if (ctx->monitor) ctx->monitor(len > 2 && in[2]);
        break;
    case CMD_CAPTURE: {
        // [2] 0 = status, 1 = arm ([3..4] frames before the trigger, [5] trigger channels, [6] trigger results;
        // results 0 = record at once), 2 = cancel. The response is the status after the operation.
        if (!ctx->cap) { *st = ST_BAD_CMD; break; }
        int op = len > 2 ? in[2] : 0;
        if (op == 1) {
            if (len < 7) { *st = ST_BAD_ARG; break; }
            uint16_t pre = (uint16_t)(in[3] | in[4] << 8);
            uint8_t chm = in[5], flm = in[6];
            if (pre > CAP_PRE_MAX || (chm & ~0x0Fu) || (flm & ~0x0Fu) || (flm && !chm)) { *st = ST_BAD_ARG; break; }
            capture_request(ctx->cap, CAP_OP_ARM, pre, chm, flm);
            ctx->cap_next = ctx->cap_end = 0;   // the old recording is gone
        } else if (op == 2) {
            capture_request(ctx->cap, CAP_OP_CANCEL, 0, 0, 0);
            ctx->cap_next = ctx->cap_end = 0;
        } else if (op != 0) {
            *st = ST_BAD_ARG;
            break;
        }
        capture_status_t cs = capture_status(ctx->cap);
        pl[0] = cs.state;
        pl[1] = cs.flags;
        put16(pl + 2, cs.pre);
        put16(pl + 4, (uint16_t)(cs.count > 0xFFFF ? 0xFFFF : cs.count));
        put16(pl + 6, CAP_SIZE);
        pl[8] = CAP_CHUNK;
        put16(pl + 9, CAP_FRAMES);
        break;
    }
    case CMD_CAPTURE_READ: {
        // [2..3] first chunk, [4..5] count (0 = stop): the chunks are then sent as EVT_CAPTURE_DATA reports,
        // one per free report (chunk i = bytes [i * CAP_CHUNK, +CAP_CHUNK) of the recording image)
        if (!ctx->cap) { *st = ST_BAD_CMD; break; }
        if (len < 6) { *st = ST_BAD_ARG; break; }
        uint32_t first = (uint32_t)(in[2] | in[3] << 8), count = (uint32_t)(in[4] | in[5] << 8);
        const uint32_t nchunks = (CAP_SIZE + CAP_CHUNK - 1) / CAP_CHUNK;
        if (count) {
            if (!capture_ready(ctx->cap) || first >= nchunks) { *st = ST_BAD_ARG; break; }
            if (count > nchunks - first) count = nchunks - first;
        }
        ctx->cap_next = (uint16_t)first;
        ctx->cap_end = (uint16_t)(first + count);
        put16(pl, (uint16_t)first);
        put16(pl + 2, (uint16_t)count);
        pl[4] = CAP_CHUNK;
        break;
    }
    case CMD_BOOTLOADER:
        *after = CMD_BOOTLOADER;
        break;
    case CMD_REBOOT:
        *after = CMD_REBOOT;
        break;
    default:
        *st = ST_BAD_CMD;
    }
    return 1;
}

void proto_levels(uint8_t out[PROTO_REPORT_SIZE], uint32_t t_ms, const uint16_t level[KT_NCH], uint8_t dropped,
                  uint8_t saturated, const uint16_t base[KT_NCH], uint8_t mon_dropped, uint8_t pending, uint16_t keys) {
    memset(out, 0, PROTO_REPORT_SIZE);
    out[0] = EVT_LEVELS;
    put32(out + 2, t_ms);
    for (int c = 0; c < KT_NCH; c++) put16(out + 6 + 2 * c, level[c]);
    out[14] = dropped;
    out[15] = saturated;
    for (int c = 0; c < KT_NCH; c++) put16(out + 16 + 2 * c, base[c]);
    out[24] = mon_dropped;
    out[25] = pending;
    put16(out + 26, keys);
}

void proto_hit(uint8_t out[PROTO_REPORT_SIZE], const monitor_hit_t *h, uint32_t now_us) {
    const det_event_t *e = &h->event;
    memset(out, 0, PROTO_REPORT_SIZE);
    out[0] = EVT_HIT;
    put32(out + 2, e->t_us);
    out[6] = e->ch;
    out[7] = e->role;
    out[8] = e->flags;
    put16(out + 9, e->peak);
    put16(out + 11, e->delay_us);
    // Optional v3 extension in previously zero-filled bytes. Detector flags stay intact
    // for calibration, recording, and older clients. A zero result carries no output info.
    out[13] = h->result;
    out[14] = h->key;
    put32(out + 16, h->wait_us);
    put32(out + 20, now_us - h->decided_us);
}

int proto_capture_data(proto_ctx_t *ctx, uint8_t out[PROTO_REPORT_SIZE]) {
    if (!ctx->cap || ctx->cap_next >= ctx->cap_end) return 0;
    memset(out, 0, PROTO_REPORT_SIZE);
    out[0] = EVT_CAPTURE_DATA;
    put16(out + 2, ctx->cap_next);
    if (!capture_read(ctx->cap, (uint32_t)ctx->cap_next * CAP_CHUNK, out + 4, CAP_CHUNK)) {
        ctx->cap_next = ctx->cap_end = 0;   // no longer readable (re-armed meanwhile)
        return 0;
    }
    ctx->cap_next++;
    return 1;
}
