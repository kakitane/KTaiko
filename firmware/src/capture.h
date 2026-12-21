/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

// Hit waveform recorder (portable C, no SDK dependency; unit-tested on the host).
//
// core1 hands every detector frame (the 4 averaged samples the detector sees, 64 us apart) to
// capture_frame(). While armed they go into a ring of CAP_FRAMES frames; the first detector event that
// matches the trigger (channels / results) fixes the window: `pre` frames before its first threshold
// crossing and the rest after it. Every CAP_TRACE_DIV frames the detector's baseline, effective threshold
// and refractory channels are sampled too, so the page can draw how the threshold rises after a hit and
// decays again. Once the window is full the recording is frozen (DONE) until core0 arms it again.
//
// Cores: core0 only posts requests (capture_request) and reads a DONE recording; core1 owns every other
// field. A request is picked up by core1 at its next frame.
#pragma once
#include <stdint.h>

#include "detector.h"

#define CAP_FRAMES 2048u                       // 131 ms of 64 us frames, 16 KB
#define CAP_TRACE_DIV 16u                      // trace sampled every 16 frames (1.024 ms)
#define CAP_TRACE (CAP_FRAMES / CAP_TRACE_DIV)
#define CAP_PRE_MAX (CAP_FRAMES - 256u)        // keep at least 16 ms after the trigger
#define CAP_EVENTS 32                          // detector events kept with the recording
#define CAP_CHUNK 60u                          // bytes per EVT_CAPTURE_DATA report

// The recording as the host reads it (little-endian), a flat byte image:
#define CAP_HDR_SIZE 64u
#define CAP_EVT_SIZE 8u
#define CAP_OFF_EVENTS CAP_HDR_SIZE
#define CAP_OFF_SAMPLES (CAP_OFF_EVENTS + CAP_EVENTS * CAP_EVT_SIZE)   // u16 [frame][ch]
#define CAP_OFF_BASE (CAP_OFF_SAMPLES + CAP_FRAMES * KT_NCH * 2u)        // u16 [trace][ch], ADC counts
#define CAP_OFF_THR (CAP_OFF_BASE + CAP_TRACE * KT_NCH * 2u)             // u16 [trace][ch], env units
#define CAP_OFF_REFR (CAP_OFF_THR + CAP_TRACE * KT_NCH * 2u)             // u8 [trace], bit c = CH c refractory
#define CAP_SIZE (CAP_OFF_REFR + CAP_TRACE)
#define CAP_FORMAT 1u

enum {   // capture state
    CAP_IDLE = 0,
    CAP_FILLING = 1,   // armed, recording the frames before a trigger
    CAP_WAITING = 2,   // armed, waiting for the trigger
    CAP_POST = 3,      // triggered, recording the rest of the window
    CAP_DONE = 4,      // complete, frozen until the next request
};
enum { CAP_OP_ARM = 1, CAP_OP_CANCEL = 2 };
enum { CAP_F_BROKEN = 0x01 };   // processing was interrupted during the window (settings save / overrun)

typedef struct {
    uint32_t at;         // frames since arm of the first threshold crossing
    det_event_t e;
} cap_event_t;

typedef struct {
    // request (core0 writes, core1 reads)
    volatile uint32_t req_seq;
    volatile uint16_t req_pre;
    volatile uint8_t req_op, req_chmask, req_flagmask;
    // core1 writes
    volatile uint32_t ack_seq;     // request applied
    volatile uint8_t state;
    volatile uint32_t count;       // frames recorded since arm
    volatile uint8_t flags;
    uint8_t chmask, flagmask, pre_filled;
    volatile uint16_t pre;
    uint32_t end_count;            // count at which the window is complete (multiple of CAP_TRACE_DIV)
    uint32_t trig_at;
    uint8_t trig_ch;               // 0xFF = immediate trigger (flagmask 0)
    det_event_t trig;
    uint16_t gain[KT_NCH], threshold[KT_NCH];
    uint8_t role[KT_NCH];
    uint32_t n_ev;                 // events seen since arm (ring of CAP_EVENTS)
    cap_event_t ev[CAP_EVENTS];
    uint16_t x[CAP_FRAMES][KT_NCH];
    uint16_t base[CAP_TRACE][KT_NCH], thr[CAP_TRACE][KT_NCH];
    uint8_t refr[CAP_TRACE];
} capture_t;

typedef struct {
    uint8_t state, flags;
    uint16_t pre;
    uint32_t count;
} capture_status_t;

void capture_init(capture_t *c);
// core0: arm (pre = frames before the trigger, chmask = trigger channels, flagmask = trigger results
// DET_ACCEPTED / DET_REJ_*; flagmask 0 = trigger as soon as `pre` frames are recorded) or cancel.
void capture_request(capture_t *c, uint8_t op, uint16_t pre, uint8_t chmask, uint8_t flagmask);
capture_status_t capture_status(const capture_t *c);   // core0; a request not yet picked up shows as applied
int capture_ready(const capture_t *c);                 // core0: a complete recording of the latest request
// core0, only while capture_ready(): bytes [off, off + len) of the recording image (CAP_OFF_*), returns the count
uint32_t capture_read(const capture_t *c, uint32_t off, uint8_t *dst, uint32_t len);

// core1: one frame after det_process() (x = the frame, ev/n = its events, d = the detector after it)
void capture_frame(capture_t *c, const uint16_t x[KT_NCH], const det_event_t *ev, int n, const detector_t *d);
// core1: frames were skipped (resynchronisation after a stall)
void capture_gap(capture_t *c);
