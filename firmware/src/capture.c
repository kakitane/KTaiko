/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

#include "capture.h"

#include <string.h>

#define BARRIER() __sync_synchronize()

void capture_init(capture_t *c) { memset(c, 0, sizeof(*c)); }

void capture_request(capture_t *c, uint8_t op, uint16_t pre, uint8_t chmask, uint8_t flagmask) {
    c->req_op = op;
    c->req_pre = pre;
    c->req_chmask = chmask;
    c->req_flagmask = flagmask;
    BARRIER();
    c->req_seq++;
}

capture_status_t capture_status(const capture_t *c) {
    capture_status_t s;
    uint32_t seq = c->req_seq;
    BARRIER();
    if (seq != c->ack_seq) {   // core1 has not picked it up yet: report what it will be
        s.state = c->req_op == CAP_OP_ARM ? CAP_FILLING : CAP_IDLE;
        s.flags = 0;
        s.pre = c->req_op == CAP_OP_ARM ? c->req_pre : 0;
        s.count = 0;
        return s;
    }
    s.state = c->state;
    s.flags = c->flags;
    s.pre = c->pre;
    s.count = c->count;
    return s;
}

int capture_ready(const capture_t *c) {
    uint32_t seq = c->req_seq;
    BARRIER();
    int ok = seq == c->ack_seq && c->state == CAP_DONE;
    BARRIER();
    return ok;
}

// ------------------------------------------------------------------ core1
static void restart(capture_t *c) {
    c->count = 0;
    c->n_ev = 0;
    c->flags = 0;
    c->state = c->pre ? CAP_FILLING : CAP_WAITING;
}

static void trigger(capture_t *c, uint32_t at, const det_event_t *e, const detector_t *d) {
    c->trig_at = at;
    if (e) {
        c->trig = *e;
        c->trig_ch = e->ch;
    } else {
        memset(&c->trig, 0, sizeof(c->trig));
        c->trig_ch = 0xFF;
    }
    for (int ch = 0; ch < KT_NCH; ch++) {
        c->gain[ch] = d->gain_pct[ch];
        c->threshold[ch] = d->threshold[ch];
        c->role[ch] = d->role[ch];
    }
    // `pre` frames (up to CAP_TRACE_DIV - 1 more) before the crossing, the rest after it; the window starts on
    // a trace step so the trace lines up with the frames. at >= pre: every frame of it was recorded after arming.
    c->end_count = (at - c->pre) / CAP_TRACE_DIV * CAP_TRACE_DIV + CAP_FRAMES;
    c->state = CAP_POST;
}

void capture_frame(capture_t *c, const uint16_t x[KT_NCH], const det_event_t *ev, int n, const detector_t *d) {
    uint32_t seq = c->req_seq;
    if (seq != c->ack_seq) {
        BARRIER();
        uint8_t op = c->req_op;
        c->pre = c->req_pre;
        c->chmask = c->req_chmask;
        c->flagmask = c->req_flagmask;
        if (op == CAP_OP_ARM) restart(c);
        else c->state = CAP_IDLE;
        BARRIER();
        c->ack_seq = seq;
    }
    uint8_t st = c->state;
    if (st == CAP_IDLE || st == CAP_DONE) return;

    uint32_t k = c->count;
    uint32_t pos = k % CAP_FRAMES;
    memcpy(c->x[pos], x, sizeof(c->x[pos]));
    if (pos % CAP_TRACE_DIV == 0) {
        uint32_t t = pos / CAP_TRACE_DIV;
        det_baseline(d, c->base[t]);
        det_thresholds(d, c->thr[t]);
        c->refr[t] = det_refractory_mask(d);
    }
    c->count = ++k;

    // the events of one decision share their first crossing; the trigger is the accepted one among those
    // that match, else the strongest
    int best = -1;
    uint32_t best_at = 0;
    for (int i = 0; i < n; i++) {
        // decide() reports the time from the first crossing to this frame, both included
        uint32_t back = ev[i].delay_us / DET_FRAME_US;
        if (back < 1) back = 1;
        if (back > k) back = k;
        cap_event_t *e = &c->ev[c->n_ev % CAP_EVENTS];
        e->at = k - back;
        e->e = ev[i];
        c->n_ev++;
        if ((st == CAP_FILLING || st == CAP_WAITING) && c->flagmask && (c->chmask >> ev[i].ch & 1) &&
            (ev[i].flags & c->flagmask) && e->at >= c->pre &&
            (best < 0 || ((ev[i].flags & DET_ACCEPTED) && !(ev[best].flags & DET_ACCEPTED)) ||
             ((ev[i].flags & DET_ACCEPTED) == (ev[best].flags & DET_ACCEPTED) && ev[i].peak > ev[best].peak))) {
            best = i;
            best_at = e->at;
        }
    }
    if (best >= 0) {
        trigger(c, best_at, &ev[best], d);
        st = CAP_POST;
    }
    if (st == CAP_FILLING && k >= c->pre) c->state = st = CAP_WAITING;
    if (st == CAP_WAITING && !c->flagmask && k > c->pre) {   // immediate: the frame just recorded
        trigger(c, k - 1, NULL, d);
        st = CAP_POST;
    }
    if (st == CAP_POST && k >= c->end_count) {
        BARRIER();   // the frames are in memory before core0 can see DONE
        c->state = CAP_DONE;
    }
}

void capture_gap(capture_t *c) {
    uint8_t st = c->state;
    if (c->req_seq != c->ack_seq) return;   // the next frame starts over anyway
    if (st == CAP_FILLING || st == CAP_WAITING) restart(c);
    else if (st == CAP_POST) c->flags |= CAP_F_BROKEN;
}

// ------------------------------------------------------------------ core0: the recording image
static void put16(uint8_t *p, uint32_t v) { p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); }

// events whose first crossing lies inside the window, oldest first
static int window_events(const capture_t *c, const cap_event_t *out[CAP_EVENTS]) {
    uint32_t start = c->end_count - CAP_FRAMES, n = 0;
    uint32_t first = c->n_ev > CAP_EVENTS ? c->n_ev - CAP_EVENTS : 0;
    for (uint32_t i = first; i < c->n_ev; i++) {
        const cap_event_t *e = &c->ev[i % CAP_EVENTS];
        if (e->at >= start && e->at < c->end_count) out[n++] = e;
    }
    return (int)n;
}

static void header(const capture_t *c, uint8_t h[CAP_HDR_SIZE + CAP_EVENTS * CAP_EVT_SIZE]) {
    memset(h, 0, CAP_HDR_SIZE + CAP_EVENTS * CAP_EVT_SIZE);
    uint32_t start = c->end_count - CAP_FRAMES;
    const cap_event_t *ev[CAP_EVENTS];
    int n = window_events(c, ev);
    h[0] = CAP_FORMAT;
    h[1] = c->flags;
    put16(h + 2, CAP_FRAMES);
    put16(h + 4, DET_FRAME_US);
    put16(h + 6, CAP_TRACE_DIV);
    put16(h + 8, c->trig_at - start);
    h[10] = c->trig_ch;
    h[11] = c->trig.flags;
    put16(h + 12, c->trig.peak);
    put16(h + 14, c->trig.delay_us);
    h[16] = (uint8_t)n;
    h[17] = c->chmask;
    h[18] = c->flagmask;
    for (int ch = 0; ch < KT_NCH; ch++) {
        put16(h + 20 + 2 * ch, c->gain[ch]);
        put16(h + 28 + 2 * ch, c->threshold[ch]);
        h[36 + ch] = c->role[ch];
    }
    put16(h + 40, c->pre);
    for (int i = 0; i < n; i++) {
        uint8_t *p = h + CAP_OFF_EVENTS + CAP_EVT_SIZE * (uint32_t)i;
        put16(p, ev[i]->at - start);
        p[2] = ev[i]->e.ch;
        p[3] = ev[i]->e.flags;
        put16(p + 4, ev[i]->e.peak);
        uint32_t back = ev[i]->e.delay_us / DET_FRAME_US;
        p[6] = (uint8_t)(back > 255 ? 255 : back);
        p[7] = ev[i]->e.role;
    }
}

static uint8_t lo_hi(uint16_t v, uint32_t off) { return (uint8_t)(off & 1 ? v >> 8 : v); }

uint32_t capture_read(const capture_t *c, uint32_t off, uint8_t *dst, uint32_t len) {
    if (!capture_ready(c) || off >= CAP_SIZE) return 0;
    if (len > CAP_SIZE - off) len = CAP_SIZE - off;
    // the oldest frame of the window is where the ring continues (end_count is a multiple of the trace step)
    uint32_t first = c->end_count % CAP_FRAMES, tfirst = first / CAP_TRACE_DIV;
    uint8_t h[CAP_OFF_SAMPLES];
    if (off < CAP_OFF_SAMPLES) header(c, h);
    for (uint32_t i = 0; i < len; i++) {
        uint32_t o = off + i;
        uint8_t b;
        if (o < CAP_OFF_SAMPLES) {
            b = h[o];
        } else if (o < CAP_OFF_BASE) {
            uint32_t r = o - CAP_OFF_SAMPLES, f = r / (2u * KT_NCH), ch = r / 2u % KT_NCH;
            b = lo_hi(c->x[(first + f) % CAP_FRAMES][ch], r);
        } else if (o < CAP_OFF_REFR) {
            int thr = o >= CAP_OFF_THR;
            uint32_t r = o - (thr ? CAP_OFF_THR : CAP_OFF_BASE), t = r / (2u * KT_NCH), ch = r / 2u % KT_NCH;
            uint32_t ti = (tfirst + t) % CAP_TRACE;
            b = lo_hi(thr ? c->thr[ti][ch] : c->base[ti][ch], r);
        } else {
            b = c->refr[(tfirst + o - CAP_OFF_REFR) % CAP_TRACE];
        }
        dst[i] = b;
    }
    return len;
}
