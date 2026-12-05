/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

#include "settings_store.h"

#include <string.h>

uint32_t kt_crc32(const uint8_t *p, size_t n) {      // IEEE 802.3, reflected, init/xorout 0xFFFFFFFF
    uint32_t c = 0xFFFFFFFFu;
    while (n--) {
        c ^= *p++;
        for (int k = 0; k < 8; k++) c = (c >> 1) ^ (0xEDB88320u & (0u - (c & 1u)));
    }
    return ~c;
}

static void put32(uint8_t *p, uint32_t v) { p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); p[2] = (uint8_t)(v >> 16); p[3] = (uint8_t)(v >> 24); }
static void put16(uint8_t *p, uint16_t v) { p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); }
static uint32_t get32(const uint8_t *p) { return p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24; }
static uint16_t get16(const uint8_t *p) { return (uint16_t)(p[0] | p[1] << 8); }

size_t settings_pack(const kt_settings_t *s, uint32_t seq, uint8_t *out, size_t cap) {
    size_t len = 12 + 4u * P_COUNT + 4;
    if (cap < len) return 0;
    put32(out, SETTINGS_MAGIC);
    put16(out + 4, SETTINGS_SCHEMA);
    put16(out + 6, P_COUNT);
    put32(out + 8, seq);
    for (int i = 0; i < P_COUNT; i++) put32(out + 12 + 4 * i, (uint32_t)s->v[i]);
    put32(out + len - 4, kt_crc32(out, len - 4));
    return len;
}

int settings_unpack(const uint8_t *buf, size_t len, kt_settings_t *s, uint32_t *seq, int *migrated) {
    if (len < 16 || get32(buf) != SETTINGS_MAGIC) return 0;
    uint16_t schema = get16(buf + 4), count = get16(buf + 6);
    if (schema != SETTINGS_SCHEMA || count == 0) return 0;
    size_t rec = 12 + 4u * count + 4;
    if (rec > len || rec > SETTINGS_SECTOR_SIZE) return 0;
    if (kt_crc32(buf, rec - 4) != get32(buf + rec - 4)) return 0;
    settings_defaults(s);
    int n = count < P_COUNT ? count : P_COUNT;     // newer firmware: extra params keep defaults
    for (int i = 0; i < n; i++) s->v[i] = (int32_t)get32(buf + 12 + 4 * i);
    if (count > P_RSV52 && count <= P_FACE_TO_RIM_L) {   // 0.4.1 .. 1.0.x: one face<->rim pair for both sides
        int32_t f2r = (int32_t)get32(buf + 12 + 4 * P_RSV51), r2f = (int32_t)get32(buf + 12 + 4 * P_RSV52);
        s->v[P_FACE_TO_RIM_L] = s->v[P_FACE_TO_RIM_R] = f2r;
        s->v[P_RIM_TO_FACE_L] = s->v[P_RIM_TO_FACE_R] = r2f;
    }
    settings_sanitize(s);
    *seq = get32(buf + 8);
    if (migrated) *migrated = count != P_COUNT;
    return 1;
}

load_result_t settings_load(settings_store_t *st, const settings_flash_ops_t *ops, kt_settings_t *s) {
    st->ops = ops;
    st->active = -1;
    st->seq = 0;
    kt_settings_t tmp;
    int got_migrated = 0;
    for (int sec = 0; sec < 2; sec++) {
        uint32_t seq;
        int mig;
        if (!settings_unpack(ops->read(sec), SETTINGS_SECTOR_SIZE, &tmp, &seq, &mig)) continue;
        // newer = larger sequence number, wrap-safe
        if (st->active < 0 || (int32_t)(seq - st->seq) > 0) {
            st->active = sec;
            st->seq = seq;
            *s = tmp;
            got_migrated = mig;
        }
    }
    if (st->active < 0) {
        settings_defaults(s);
        return LOAD_DEFAULTS;
    }
    return got_migrated ? LOAD_MIGRATED : LOAD_OK;
}

int settings_save(settings_store_t *st, const kt_settings_t *s) {
    static uint8_t buf[12 + 4 * P_COUNT + 4];
    // nothing changed: no sector erase (flash wear, and the detection pause of a save). A record written by an
    // older firmware is saved again anyway, so that it is in the current format afterwards.
    if (st->active >= 0) {
        kt_settings_t cur;
        uint32_t cseq;
        int mig = 1;
        if (settings_unpack(st->ops->read(st->active), SETTINGS_SECTOR_SIZE, &cur, &cseq, &mig) && !mig &&
            cseq == st->seq && memcmp(&cur, s, sizeof(cur)) == 0)
            return 0;
    }
    int target = st->active == 0 ? 1 : 0;
    uint32_t seq = st->seq + 1;
    size_t len = settings_pack(s, seq, buf, sizeof(buf));
    if (!len || st->ops->write(target, buf, len)) return -1;
    // verify what was written
    kt_settings_t back;
    uint32_t bseq;
    if (!settings_unpack(st->ops->read(target), SETTINGS_SECTOR_SIZE, &back, &bseq, NULL) || bseq != seq ||
        memcmp(&back, s, sizeof(back)) != 0)
        return -2;
    st->active = target;
    st->seq = seq;
    return 0;
}

int settings_save_one(settings_store_t *st, int id, int32_t value) {
    kt_settings_t s;
    uint32_t seq;
    if (st->active < 0 || !settings_unpack(st->ops->read(st->active), SETTINGS_SECTOR_SIZE, &s, &seq, NULL))
        settings_defaults(&s);
    if (!settings_set(&s, id, value)) return -3;
    return settings_save(st, &s);
}
