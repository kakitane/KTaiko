/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

#include "detector.h"

#include <math.h>
#include <string.h>

#define BASE_SHIFT 10            // baseline IIR while quiet: tau = 1024 frames = 65 ms
#define BASE_SHIFT_SLOW 15       // while above threshold: tau = 2 s (recovers from a DC step)
#define WARM_FRAMES 255          // no detection for 16 ms after init (baseline settles)
#define RING_TRACK_PCT 125       // at the end of refractory: threshold >= 125 % of the channel's ringing
#define RING_DECAY_Q16 64495u    // floor(exp(-DET_FRAME_US / 4000 us) * 65536): ~4 ms ringing peak envelope
#define CLIP_HOLD_FRAMES 47      // 3 ms: refractory lasts at least this long after the input was last clipped

static uint32_t ms_to_frames(uint32_t ms) { return (ms * 1000u + DET_FRAME_US - 1) / DET_FRAME_US; }

void det_apply_settings(detector_t *d, const kt_settings_t *s) {
    const int32_t *v = s->v;
    d->scan_frames = (uint32_t)(v[P_SCAN_US] + DET_FRAME_US - 1) / DET_FRAME_US;
    if (d->scan_frames < 1) d->scan_frames = 1;
    d->refractory_frames = ms_to_frames((uint32_t)v[P_REFRACTORY_MS]);
    double decay = exp(-(double)DET_FRAME_US / (1000.0 * (double)v[P_DYN_TAU_MS]));
    d->dyn_decay_q16 = (uint32_t)(decay * 65536.0);
    d->ring_decay_q16 = RING_DECAY_Q16;
    d->dyn_start_pct = (uint16_t)v[P_DYN_START_PCT];
    d->xt_l2r_pct = (uint16_t)v[P_XT_L2R];
    d->xt_r2l_pct = (uint16_t)v[P_XT_R2L];
    d->face_to_rim_pct[0] = (uint16_t)v[P_FACE_TO_RIM_L];
    d->rim_to_face_pct[0] = (uint16_t)v[P_RIM_TO_FACE_L];
    d->face_to_rim_pct[1] = (uint16_t)v[P_FACE_TO_RIM_R];
    d->rim_to_face_pct[1] = (uint16_t)v[P_RIM_TO_FACE_R];
    d->cross_mask_pct = (uint16_t)v[P_CROSS_MASK_PCT];
    d->early = (uint8_t)v[P_EARLY];
    d->lock_frames = ms_to_frames((uint32_t)v[P_FACE_RIM_LOCK_MS]);
    d->same_lock_frames[0] = ms_to_frames((uint32_t)v[P_FACE_LOCK_MS]);
    d->same_lock_frames[1] = ms_to_frames((uint32_t)v[P_RIM_LOCK_MS]);
    for (int c = 0; c < KT_NCH; c++) {
        d->threshold[c] = (uint16_t)v[P_CH_THRESHOLD + c];
        d->gain_pct[c] = (uint16_t)v[P_CH_GAIN + c];
        d->role[c] = (uint8_t)v[P_CH_ROLE + c];
    }
}

void det_init(detector_t *d, const kt_settings_t *s, uint16_t initial_level) {
    memset(d, 0, sizeof(*d));
    det_apply_settings(d, s);
    for (int c = 0; c < KT_NCH; c++) d->base_q8[c] = (uint32_t)initial_level << 8;
}

void det_seed_baseline(detector_t *d, const uint16_t x[KT_NCH]) {
    for (int c = 0; c < KT_NCH; c++) d->base_q8[c] = (uint32_t)x[c] << 8;
}

void det_settle(detector_t *d, uint32_t frames) { d->settle = frames; }

static uint32_t eff_threshold_q8(const detector_t *d, int c) {
    uint32_t t = (uint32_t)d->threshold[c] << 8;
    return d->dyn_q8[c] > t ? d->dyn_q8[c] : t;
}

// Refractory time at frame f: refractory_ms after the hit, and also while the input is still clipped (plus
// CLIP_HOLD_FRAMES): a clipped signal does not show its decay, so the ringing could not be told apart from
// a new hit (and a new hit could not be seen in it either). Once it has ended (lifted) it stays over until
// the next accepted hit: clipping after that is a new hit, which must be able to open a window even when
// its first frame above the (ringing-lifted) threshold is already at the rail.
static int refractory_over_at(const detector_t *d, int c, uint32_t f) {
    if (!d->has_hit[c] || d->lifted[c]) return 1;
    if (f - d->last_hit_frame[c] < d->refractory_frames) return 0;
    return !d->clip_seen[c] || f - d->last_clip_frame[c] >= CLIP_HOLD_FRAMES;
}

static int refractory_over(const detector_t *d, int c) { return refractory_over_at(d, c, d->frame); }

static int kind_of(const detector_t *d, int c) { return role_is_face(d->role[c]) ? 0 : 1; }   // 0 face, 1 rim

// face <-> rim and same-kind time locks: check whether another accepted hit currently blocks channel c
static int locked(const detector_t *d, int c) {
    int k = kind_of(d, c), other = !k;
    if (d->kind_locks[other] && d->frame - d->kind_frame[other] < d->lock_frames) return 1;
    if (d->same_locks[k] && c != d->same_ch[k] && d->frame - d->kind_frame[k] < d->same_lock_frames[k]) return 1;
    return 0;
}

// Same-kind lock winner in one window: the earliest candidate of kind k (tie: stronger peak), or -1 if disabled.
static int lock_winner_ch(const detector_t *d, int k, int keep_kind) {
    if (!d->same_lock_frames[k] || (keep_kind >= 0 && k != keep_kind)) return -1;
    int best = -1;
    for (int c = 0; c < KT_NCH; c++) {
        if (!d->candidate[c] || kind_of(d, c) != k) continue;
        if (best < 0) {
            best = c;
        } else {
            int32_t dt = (int32_t)(d->cand_frame[c] - d->cand_frame[best]);
            if (dt < 0 || (dt == 0 && d->peak[c] > d->peak[best])) best = c;
        }
    }
    return best;
}

// Both kinds are candidates in one window (a face hit near the rim, its rim answering as strongly or more):
// the kind whose first candidate crossed its threshold first wins (in the same frame: the stronger).
// Returns 0 (face), 1 (rim), or -1 when only one kind has candidates.
static int lock_winner_kind(const detector_t *d) {
    int first[2] = {-1, -1};
    for (int c = 0; c < KT_NCH; c++) {
        if (!d->candidate[c]) continue;
        int k = kind_of(d, c), f = first[k];
        if (f < 0) {
            first[k] = c;
        } else {
            int32_t dt = (int32_t)(d->cand_frame[c] - d->cand_frame[f]);
            if (dt < 0 || (dt == 0 && d->peak[c] > d->peak[f])) first[k] = c;
        }
    }
    if (first[0] < 0 || first[1] < 0) return -1;
    int32_t dt = (int32_t)(d->cand_frame[first[0]] - d->cand_frame[first[1]]);
    return dt != 0 ? (dt > 0) : (d->peak[first[1]] > d->peak[first[0]]);   // 0 face, 1 rim
}

static uint32_t pct_q8(uint32_t value, uint32_t pct) { return ((value << 8) * pct) / 100u; }

// rejection ratio for c against j: the one for crosstalk from j's zone into c's (same side: that side's own)
static uint32_t ratio(const detector_t *d, int c, int j) {
    int from_left = role_is_left(d->role[j]);
    if (from_left == role_is_left(d->role[c])) {
        int side = from_left ? 0 : 1;
        return role_is_face(d->role[j]) ? d->face_to_rim_pct[side] : d->rim_to_face_pct[side];
    }
    return from_left ? d->xt_l2r_pct : d->xt_r2l_pct;
}

// A non-candidate channel currently in its refractory time or locked out only carries ringing from a previous
// hit; it must not reject a fresh hit on another channel.
static int can_reject(const detector_t *d, int j, int keep_kind, const int keep_ch[2]) {
    int kj = kind_of(d, j);
    if (keep_kind >= 0 && kj != keep_kind) return 0;
    if (keep_ch[kj] >= 0 && j != keep_ch[kj]) return 0;
    return d->candidate[j] || (refractory_over(d, j) && !locked(d, j));
}

// The accepted hit on channel j has reached env e (at its decision, or later while it is still rising): its own
// ringing stays below dyn_start_pct % of e, and its crosstalk into channel c below the ratio for that direction
// (at least cross_mask_pct) % of e. Measured on a drum, the crosstalk peaks 1-9 ms after the hit, often after
// the decision, so the thresholds hold it off instead of the comparison in decide().
static void hold_for_hit(detector_t *d, int j, uint32_t e) {
    for (int c = 0; c < KT_NCH; c++) {
        uint32_t pct = c == j ? d->dyn_start_pct : ratio(d, c, j);
        if (c != j && pct < d->cross_mask_pct) pct = d->cross_mask_pct;
        uint32_t m = pct_q8(e, pct);
        if (d->dyn_q8[c] < m) d->dyn_q8[c] = m;
    }
}

// Early decision: the strongest eligible candidate is past its peak (2 frames falling) and every other
// competing channel is below the ratio at which decide() would reject it -> the outcome is already known.
static int early_winner(const detector_t *d) {
    if (!d->early || d->frame - d->win_start < 2) return -1;
    int keep_kind = d->lock_frames ? lock_winner_kind(d) : -1;
    int keep_ch[2] = {lock_winner_ch(d, 0, keep_kind), lock_winner_ch(d, 1, keep_kind)};
    int lead = -1;
    for (int c = 0; c < KT_NCH; c++) {
        if (!can_reject(d, c, keep_kind, keep_ch)) continue;
        if (lead < 0 || d->peak[c] > d->peak[lead]) lead = c;
    }
    if (lead < 0 || !d->candidate[lead] || d->fall[lead] < 2) return -1;
    // with the face <-> rim lock, the other kind loses the window when the lead's kind crossed its threshold first
    int kind = kind_of(d, lead), first = lead, lead_first = 1;
    if (d->same_lock_frames[kind]) {
        for (int c = 0; c < KT_NCH; c++)
            if (c != lead && d->candidate[c] && kind_of(d, c) == kind && d->cand_frame[c] == d->cand_frame[lead])
                return -1;   // same-frame tie: wait for the window end to decide by peak
    }
    for (int c = 0; c < KT_NCH; c++)
        if (d->candidate[c] && kind_of(d, c) == kind && (int32_t)(d->cand_frame[c] - d->cand_frame[first]) < 0) first = c;
    for (int c = 0; c < KT_NCH; c++)
        if (d->candidate[c] && kind_of(d, c) != kind && (int32_t)(d->cand_frame[c] - d->cand_frame[first]) <= 0)
            lead_first = 0;
    for (int c = 0; c < KT_NCH; c++) {
        if (c == lead || !can_reject(d, c, keep_kind, keep_ch) || (d->lock_frames && lead_first && kind_of(d, c) != kind))
            continue;
        if ((uint32_t)d->peak[c] * 100u >= (uint32_t)d->peak[lead] * ratio(d, c, lead)) return -1;
    }
    return lead;
}

static int decide(detector_t *d, det_event_t out[KT_NCH]) {
    int n = 0;
    uint16_t pmax = 0;
    d->rej_mask = 0;
    int keep_kind = d->lock_frames ? lock_winner_kind(d) : -1;
    int keep_ch[2] = {lock_winner_ch(d, 0, keep_kind), lock_winner_ch(d, 1, keep_kind)};
    for (int c = 0; c < KT_NCH; c++)
        if (d->peak[c] > pmax) pmax = d->peak[c];

    for (int c = 0; c < KT_NCH; c++) {
        if (!d->candidate[c]) continue;
        int kc = kind_of(d, c);
        uint8_t flags = DET_ACCEPTED;
        if ((keep_kind >= 0 && kc != keep_kind) || (keep_ch[kc] >= 0 && c != keep_ch[kc])) {
            flags = DET_REJ_LOCK;
        } else {
            for (int j = 0; j < KT_NCH; j++) {
                if (j == c || !can_reject(d, j, keep_kind, keep_ch)) continue;
                if ((uint32_t)d->peak[c] * 100u < (uint32_t)d->peak[j] * ratio(d, c, j)) {
                    flags = DET_REJ_XTALK;
                    break;
                }
            }
        }
        out[n].t_us = d->win_start * DET_FRAME_US;
        out[n].delay_us = (uint16_t)((d->frame + 1 - d->win_start) * DET_FRAME_US);
        out[n].peak = d->peak[c];
        out[n].ch = (uint8_t)c;
        out[n].role = d->role[c];
        out[n].flags = flags;
        n++;
    }
    for (int i = 0; i < n; i++) {
        int c = out[i].ch;
        uint32_t dyn;
        if (out[i].flags & DET_ACCEPTED) {
            d->has_hit[c] = 1;
            d->lifted[c] = 0;
            d->last_hit_frame[c] = d->win_start;
            // only clipping from this hit on extends its refractory time (wrap-safe: the frame counter
            // wraps after 76 h, and an old clip must not then look recent)
            if ((int32_t)(d->last_clip_frame[c] - d->win_start) < 0) d->clip_seen[c] = 0;
            d->hit_peak[c] = d->peak[c];
            dyn = pct_q8(d->peak[c], d->dyn_start_pct);
        } else {
            dyn = (uint32_t)d->peak[c] << 8;   // its own ringing must not open the next window
            d->rej_mask |= (uint8_t)(1u << c);
        }
        if (d->dyn_q8[c] < dyn) d->dyn_q8[c] = dyn;
    }
    for (int i = 0; i < n; i++) {
        if (!(out[i].flags & DET_ACCEPTED)) continue;
        hold_for_hit(d, out[i].ch, out[i].peak);
        int k = kind_of(d, out[i].ch);
        d->kind_frame[k] = d->win_start;
        d->kind_locks[k] = d->lock_frames != 0;
        d->same_locks[k] = d->same_lock_frames[k] != 0;
        d->same_ch[k] = (int8_t)out[i].ch;
    }
    // every channel: at least cross_mask_pct % of the strongest peak (ringing of the whole drum)
    uint32_t mask = pct_q8(pmax, d->cross_mask_pct);
    for (int c = 0; c < KT_NCH; c++)
        if (d->dyn_q8[c] < mask) d->dyn_q8[c] = mask;
    return n;
}

int det_process(detector_t *d, const uint16_t x[KT_NCH], det_event_t out[KT_NCH]) {
    int n = 0;
    uint32_t env[KT_NCH];
    if (d->settle) {   // power-up: follow the input, detect nothing
        d->settle--;
        det_seed_baseline(d, x);
        d->frame++;
        return 0;
    }
    for (int c = 0; c < KT_NCH; c++) {
        uint32_t xq = (uint32_t)x[c] << 8;
        uint32_t b = d->base_q8[c];
        uint32_t diff = xq > b ? xq - b : b - xq;
        uint32_t e = ((diff * d->gain_pct[c]) / 100u) >> 8;
        if (e > 0xFFFF) e = 0xFFFF;
        env[c] = e;
        int clipped = x[c] <= DET_SAT_LO || x[c] >= DET_SAT_HI;
        if (clipped) {
            d->sat |= (uint8_t)(1u << c);
            d->last_clip_frame[c] = d->frame;
            d->clip_seen[c] = 1;
        }
        // DC offset: above the static threshold, always on the same side of the baseline
        int8_t sign = xq > b ? 1 : -1;
        int above = e >= d->threshold[c];
        if (above && sign == d->dc_sign[c]) {
            if (d->dc_run[c] < 0xFFFF) d->dc_run[c]++;
        } else {
            d->dc_run[c] = above ? 1 : 0;
            d->dc_sign[c] = sign;
        }
        if (!d->win_open) {
            if (d->dc_run[c] >= DET_DC_FRAMES) {
                d->base_q8[c] = xq;
                d->dyn_q8[c] = 0;
                d->ring_q8[c] = 0;
                d->dc_run[c] = 0;
                d->reseeds++;
            } else if (!clipped) {   // a sample at the ADC rail says nothing about the baseline
                int shift = ((e << 8) < eff_threshold_q8(d, c) || d->warm < WARM_FRAMES) ? BASE_SHIFT : BASE_SHIFT_SLOW;
                uint32_t step = diff >> shift;
                if (!step && diff) step = 1;   // without this an error below 2^shift Q8 units never closes
                d->base_q8[c] = xq > b ? b + step : b - step;
            }
        }
        if (e > d->level[c]) d->level[c] = (uint16_t)e;
    }
    // an accepted hit can still be rising (an early decision can come at the first half cycle, less than half of
    // the peak): during its refractory time the thresholds follow its real peak
    for (int j = 0; j < KT_NCH; j++) {
        if (!d->has_hit[j] || refractory_over(d, j) || env[j] <= d->hit_peak[j]) continue;
        d->hit_peak[j] = (uint16_t)env[j];
        hold_for_hit(d, j, env[j]);
    }
    // If early decision closed the window while a rejected channel was still rising, finish tracking its
    // initial peak until win_end so early on matches early off and does not ghost-trigger after a lock ends.
    if (!d->win_open && d->rej_mask) {
        if ((int32_t)(d->frame - d->win_end) >= 0) {
            d->rej_mask = 0;
        } else {
            for (int c = 0; c < KT_NCH; c++) {
                if (!(d->rej_mask & (1u << c))) continue;
                uint32_t eq = (uint32_t)env[c] << 8;
                if (d->dyn_q8[c] < eq) d->dyn_q8[c] = eq;
            }
        }
    }
    if (d->warm < WARM_FRAMES) {
        d->warm++;
        d->frame++;
        return 0;
    }

    for (int c = 0; c < KT_NCH; c++) {
        int over = (env[c] << 8) >= eff_threshold_q8(d, c) && refractory_over(d, c) && !locked(d, c);
        if (!d->win_open && over) {
            d->win_open = 1;
            d->rej_mask = 0;
            d->win_start = d->frame;
            d->win_end = d->frame + d->scan_frames;
            memset(d->peak, 0, sizeof(d->peak));
            memset(d->fall, 0, sizeof(d->fall));
            memset(d->candidate, 0, sizeof(d->candidate));
        }
        if (d->win_open && over && !d->candidate[c]) { d->candidate[c] = 1; d->cand_frame[c] = d->frame; }
    }
    if (d->win_open) {
        for (int c = 0; c < KT_NCH; c++) {
            // Check eligibility when the sample arrives. A lock or refractory period
            // may end before decide(), but ringing from inside it must stay excluded.
            if (!d->candidate[c] && (!refractory_over(d, c) || locked(d, c))) continue;
            if (env[c] > d->peak[c]) { d->peak[c] = (uint16_t)env[c]; d->fall[c] = 0; }
            else if (d->fall[c] < 255) d->fall[c]++;
        }
        int lead = early_winner(d);
        if (lead >= 0 || (int32_t)(d->frame + 1 - d->win_end) >= 0) {   // wrap-safe (frame wraps after 76 h)
            n = decide(d, out);   // holds the others' crosstalk off (hold_for_hit), early decision or not
            d->win_open = 0;
        }
    }
    for (int c = 0; c < KT_NCH; c++) {
        d->dyn_q8[c] = (uint32_t)((uint64_t)d->dyn_q8[c] * d->dyn_decay_q16 >> 16);
        // ringing level: recent peak of env. When the refractory time ends the threshold is lifted to
        // 125 % of it, so the ringing that is still there cannot trigger; it then decays slower than the
        // ringing (dyn_tau_ms > ringing time constant), while a new hit adds energy and gets through.
        uint32_t eq = env[c] << 8;
        d->ring_q8[c] = (uint32_t)((uint64_t)d->ring_q8[c] * d->ring_decay_q16 >> 16);
        if (d->ring_q8[c] < eq) d->ring_q8[c] = eq;
        if (d->has_hit[c] && !d->lifted[c] && refractory_over_at(d, c, d->frame + 1)) {   // last refractory frame
            uint32_t r = (d->ring_q8[c] * RING_TRACK_PCT) / 100u;
            if (d->dyn_q8[c] < r) d->dyn_q8[c] = r;
            d->lifted[c] = 1;
            d->clip_seen[c] = 0;   // do not let a 76 h frame wrap resurrect an old clip
        }
    }
    // the face <-> rim and same-kind locks end (and do not come back when the frame counter wraps)
    for (int k = 0; k < 2; k++) {
        if (d->kind_locks[k] && d->frame + 1 - d->kind_frame[k] >= d->lock_frames) d->kind_locks[k] = 0;
        if (d->same_locks[k] && d->frame + 1 - d->kind_frame[k] >= d->same_lock_frames[k]) d->same_locks[k] = 0;
    }
    d->frame++;
    return n;
}

void det_take_levels(detector_t *d, uint16_t out[KT_NCH], uint8_t *sat) {
    for (int c = 0; c < KT_NCH; c++) {
        out[c] = d->level[c];
        d->level[c] = 0;
    }
    if (sat) *sat = d->sat;
    d->sat = 0;
}

void det_baseline(const detector_t *d, uint16_t out[KT_NCH]) {
    for (int c = 0; c < KT_NCH; c++) {
        uint32_t b = (d->base_q8[c] + 128u) >> 8;
        out[c] = (uint16_t)(b > 4095u ? 4095u : b);
    }
}

void det_thresholds(const detector_t *d, uint16_t out[KT_NCH]) {
    for (int c = 0; c < KT_NCH; c++) {
        uint32_t t = (eff_threshold_q8(d, c) + 128u) >> 8;
        out[c] = (uint16_t)(t > 0xFFFFu ? 0xFFFFu : t);
    }
}

uint8_t det_refractory_mask(const detector_t *d) {
    uint8_t m = 0;
    for (int c = 0; c < KT_NCH; c++)
        if (!refractory_over(d, c)) m |= (uint8_t)(1u << c);
    return m;
}
