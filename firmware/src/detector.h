/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

// Piezo hit detector (portable C, no SDK dependency; unit-tested on the host).
//
// Input : one frame of 4 channel samples (12-bit ADC counts, already averaged) every DET_FRAME_US.
// Output: hit events. Method:
//   1. baseline = IIR of each channel (65 ms while quiet, 2 s above the threshold, frozen during a decision
//      window and on clipped samples); env = |x - base| * gain
//   2. the first channel whose env crosses its effective threshold opens a decision window (scan_us)
//      during which the peak env of every channel is tracked
//   3. at the end of the window every candidate is checked against the others: smaller than the ratio for
//      the direction from the other channel's zone to its own (face -> rim and rim -> face on the same side,
//      set per side, left -> right and right -> left across) % of that channel's peak -> crosstalk, rejected
//   4. an accepted hit raises that channel's threshold to dyn_start_pct % of its peak, decaying with
//      dyn_tau_ms (the hit's own ringing cannot re-trigger, a new hit of similar strength can), plus a
//      refractory_ms dead time; the other channels' thresholds are raised to the ratio for the direction from
//      its zone into theirs (at least cross_mask_pct) % of the peak, so crosstalk that arrives after the
//      decision cannot become a hit. During the refractory time the peak keeps being followed: a hit can
//      still be rising when it is decided, and its crosstalk peaks up to ~10 ms later.
//   5. face <-> rim time lock (face_rim_lock_ms): after an accepted face hit no rim sensor (either side) can start a
//      hit for that long from the hit's first threshold crossing, and no face sensor after a rim hit. If one window
//      accepts both kinds, the kind that crossed its threshold first stays. A face hit near the rim can make the
//      rim answer as strongly as the face (or more), which no ratio can tell from a rim hit; time can.
//   6. same-kind time lock (face_lock_ms / rim_lock_ms, default 0 = off): after an accepted face hit the other
//      face channel cannot start a hit for that long (and similarly for rim). In one window the first channel
//      to cross its threshold stays (tie: stronger peak), and the other is rejected with DET_REJ_LOCK.
#pragma once
#include <stdint.h>
#include "params.h"

#define DET_FRAME_US 64u        // 15.625 kHz per channel (500 ksps round-robin, 8-sample average)
// After power-up the 1.65 V bias (rev 0.3: 100k||100k x 1 uF = 50 ms, rev 1.0: 10k||10k x 1 uF = 5 ms) and the
// sensors' capacitances through their bias resistors (rev 0.3: 1M x 36 nF, rev 1.0: 100k x 83 nF) are still
// charging; the detector only follows the input for this long (det_settle) before it starts to detect.
#define DET_SETTLE_FRAMES 7813u // 500 ms
// A channel whose signal stays above its static threshold on the same side of the baseline for this long
// is a DC offset (a ringing hit changes sign every half cycle): the baseline is re-seeded to the input.
#define DET_DC_FRAMES 3907u     // 250 ms
#define DET_SAT_LO 8u           // frame value at or beyond these = input clipped (shown in the monitor)
#define DET_SAT_HI 4087u

enum {   // det_event_t.flags
    DET_ACCEPTED = 0x01,
    DET_REJ_XTALK = 0x02,
    // 0x04 was the body-shock rejection (removed in 0.4.1)
    DET_REJ_LOCK = 0x08,     // rejected by face <-> rim or same-kind time lock in the same window
};

typedef struct {
    uint32_t t_us;       // time of the first threshold crossing (detector clock, wraps after 71.6 min)
    uint16_t peak;       // peak env in the window (gain applied)
    uint8_t ch;          // sensor channel 0..3
    uint8_t role;        // zone at the time of the hit
    uint8_t flags;
    uint16_t delay_us;   // first threshold crossing -> decision
} det_event_t;

typedef struct {
    // derived from settings
    uint32_t scan_frames, refractory_frames;
    uint32_t dyn_decay_q16;              // per-frame multiplier of the dynamic threshold (Q16)
    uint32_t ring_decay_q16;             // per-frame decay of the ringing level
    uint16_t dyn_start_pct, cross_mask_pct;
    uint16_t xt_l2r_pct, xt_r2l_pct;     // crosstalk ratio per direction across the sides ...
    uint16_t face_to_rim_pct[2], rim_to_face_pct[2];   // ... and within a side ([0] left, [1] right)
    uint8_t early;
    uint16_t threshold[KT_NCH], gain_pct[KT_NCH];
    uint8_t role[KT_NCH];
    // state
    uint32_t base_q8[KT_NCH];            // baseline, Q8 ADC counts
    uint32_t dyn_q8[KT_NCH];             // dynamic threshold, Q8
    uint32_t ring_q8[KT_NCH];            // recent peak env (ringing level), Q8
    uint32_t last_hit_frame[KT_NCH];
    uint8_t has_hit[KT_NCH];
    uint8_t candidate[KT_NCH];
    uint16_t peak[KT_NCH];
    uint8_t fall[KT_NCH];                // consecutive frames below the channel's peak
    uint32_t win_start, win_end;         // frame indices
    uint8_t win_open;
    uint32_t frame;
    uint16_t level[KT_NCH];              // max env since det_take_levels() (monitor)
    uint8_t sat;                         // bit c = channel c clipped since det_take_levels()
    uint8_t warm;                        // baseline settling counter
    uint32_t settle;                     // frames left in which the input is only followed (det_settle)
    uint16_t dc_run[KT_NCH];             // consecutive frames above threshold with the same sign
    int8_t dc_sign[KT_NCH];
    uint32_t reseeds;                    // baseline re-seeds after a DC offset (tests)
    uint32_t last_clip_frame[KT_NCH];    // last frame at the ADC rail
    uint8_t clip_seen[KT_NCH];
    uint8_t lifted[KT_NCH];              // threshold already lifted to the ringing level after the last hit
    uint16_t hit_peak[KT_NCH];           // peak env of the last accepted hit, followed during its refractory time
    uint32_t lock_frames;                // face <-> rim time lock (derived from settings)
    uint32_t same_lock_frames[2];        // same-kind time lock: [0] face_lock_ms, [1] rim_lock_ms
    uint32_t kind_frame[2];              // first threshold crossing of the last accepted [0] face / [1] rim hit
    uint8_t kind_locks[2];               // that hit still locks out the other kind
    uint8_t same_locks[2];               // that hit still locks out the other channel of the same kind
    int8_t same_ch[2];                   // channel of the last accepted [0] face / [1] rim hit
    uint8_t rej_mask;                    // rejected channels still tracking peak until win_end after early decide
    uint32_t cand_frame[KT_NCH];         // frame at which the channel became a candidate in the open window
} detector_t;

void det_init(detector_t *d, const kt_settings_t *s, uint16_t initial_level);
void det_apply_settings(detector_t *d, const kt_settings_t *s);   // keeps the running state
void det_seed_baseline(detector_t *d, const uint16_t x[KT_NCH]);  // start the baseline at a real frame
// For the next `frames` frames det_process() only sets the baseline to the input and detects nothing.
void det_settle(detector_t *d, uint32_t frames);
// Process one frame; writes up to KT_NCH events to out[], returns the number written.
int det_process(detector_t *d, const uint16_t x[KT_NCH], det_event_t out[KT_NCH]);
// Max env per channel since the last call, and (if sat != NULL) the channels that clipped meanwhile.
void det_take_levels(detector_t *d, uint16_t out[KT_NCH], uint8_t *sat);
// Current baseline of each channel in ADC counts (the input's DC level; 2048 = 1.65 V), for the monitor.
void det_baseline(const detector_t *d, uint16_t out[KT_NCH]);
// Effective threshold of each channel now (env units: static threshold or the raised one after a hit).
void det_thresholds(const detector_t *d, uint16_t out[KT_NCH]);
// Bit c = channel c is in its refractory time (cannot start a new hit whatever its level).
uint8_t det_refractory_mask(const detector_t *d);
