/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

// Host unit tests for the portable firmware modules (detector, settings store, outputs, protocol).
// Build/run: tests/run_tests.sh   (gcc from the pinned w64devkit)
// Signals are synthetic: a piezo hit at the ADC pin is modelled as a decaying sine on top of the 1.65 V
// bias (2048 counts) plus Gaussian noise. These are models, not recordings of the real drum.
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "capture.h"
#include "controls.h"
#include "detector.h"
#include "hit_queue.h"
#include "outputs.h"
#include "params.h"
#include "proto.h"
#include "settings_store.h"

static int g_fail, g_checks;
#define CHECK(cond, ...) do { g_checks++; if (!(cond)) { g_fail++; printf("  FAIL %s:%d: ", __FILE__, __LINE__); printf(__VA_ARGS__); printf("\n"); } } while (0)

// ------------------------------------------------------------------ signal model
#define MAXHITS 256
typedef struct {
    double t;            // s
    int ch;
    double amp;          // counts
    double freq, tau;    // Hz, s
    double xt[KT_NCH];   // crosstalk factor into each channel (0 = none, 1 = the hit itself)
    // rise time constants (s) of the hit and of its crosstalk, and the crosstalk delay (s); 0 = 0.1 / 0.1 / 0.2 ms
    double attack, xt_attack, xt_delay;
} hit_t;

typedef struct scene {
    hit_t h[MAXHITS];
    int n;
    double noise;        // counts rms
    unsigned seed;
    // input level without hits (counts) at time t; NULL = 2048 (bias settled)
    double (*bias)(const struct scene *sc, int c, double t);
    double t_adc;            // time from power-up to the first ADC sample (power-up scenes)
    double tau_in[KT_NCH];   // input RC of each channel: 1 M x piezo capacitance (s)
    double dc_t, dc[KT_NCH]; // DC step of dc[c] counts from time dc_t on
} scene_t;

static double gauss(unsigned *s) {
    double u1 = ((*s = *s * 1103515245u + 12345u) >> 8 & 0xFFFFFF) / 16777216.0 + 1e-9;
    double u2 = ((*s = *s * 1103515245u + 12345u) >> 8 & 0xFFFFFF) / 16777216.0;
    return sqrt(-2 * log(u1)) * cos(2 * M_PI * u2);
}

static void add_hit(scene_t *sc, double t, int ch, double amp, double xt_same, double xt_other) {
    hit_t *h = &sc->h[sc->n++];
    h->t = t; h->ch = ch; h->amp = amp; h->freq = 900; h->tau = 0.010;
    for (int c = 0; c < KT_NCH; c++) {
        // default roles: 0,1 left / 2,3 right
        int same = (c < 2) == (ch < 2);
        h->xt[c] = c == ch ? 1.0 : (same ? xt_same : xt_other);
    }
}

static double sample(const scene_t *sc, int c, double t, unsigned *seed) {
    double v = (sc->bias ? sc->bias(sc, c, t) : 2048) + sc->noise * gauss(seed);
    for (int i = 0; i < sc->n; i++) {
        const hit_t *h = &sc->h[i];
        int own = c == h->ch;
        double att = h->attack > 0 ? h->attack : 0.0001;
        if (!own && h->xt_attack > 0) att = h->xt_attack;
        double dt = t - h->t - (own ? 0 : h->xt_delay > 0 ? h->xt_delay : 0.0002);   // crosstalk arrives later
        if (dt < 0 || dt > 12 * h->tau || h->xt[c] == 0) continue;
        double env = (1 - exp(-dt / att)) * exp(-dt / h->tau);
        v += h->amp * h->xt[c] * env * sin(2 * M_PI * h->freq * dt);
    }
    if (v < 0) v = 0;
    if (v > 4095) v = 4095;
    return v;
}

typedef struct { det_event_t e[4096]; int n; } evlist_t;

// Run the scene through the detector exactly like the firmware: 8 samples per channel at 125 ksps
// averaged into one frame (64 us).
static uint32_t g_start_frame;   // detector frame counter at the start of run() (wrap-around tests)
static uint32_t g_settle;        // det_settle() frames at the start of run() (power-up tests)
static detector_t g_det;         // detector state after the last run()
static capture_t *g_cap;         // if set, every frame also goes to the waveform recorder
static uint16_t (*g_rec)[KT_NCH];// if set, every frame of the run is stored here (capture tests)
static long g_gap_at = -1;       // frame of the run at which capture_gap() is called (-1 = never)

static void run(const scene_t *sc, const kt_settings_t *s, double duration, evlist_t *out) {
    detector_t d;
    det_init(&d, s, 2048);
    d.frame = g_start_frame;
    det_settle(&d, g_settle);
    unsigned seed = sc->seed ? sc->seed : 1;
    out->n = 0;
    long frames = (long)(duration * 1e6 / DET_FRAME_US);
    for (long f = 0; f < frames; f++) {
        uint16_t x[KT_NCH];
        for (int c = 0; c < KT_NCH; c++) {
            double acc = 0;
            for (int k = 0; k < 8; k++) acc += floor(sample(sc, c, (f * 8 + k) * 8e-6, &seed));
            x[c] = (uint16_t)(acc / 8);
        }
        det_event_t ev[KT_NCH];
        int n = det_process(&d, x, ev);
        for (int i = 0; i < n && out->n < 4096; i++) out->e[out->n++] = ev[i];
        if (g_rec) memcpy(g_rec[f], x, sizeof(x));
        if (g_cap) {
            if (f == g_gap_at) capture_gap(g_cap);
            capture_frame(g_cap, x, ev, n, &d);
        }
    }
    g_det = d;
}

static int count_after(const evlist_t *l, double t, int flags) {
    int n = 0;
    for (int i = 0; i < l->n; i++)
        if (l->e[i].t_us >= t * 1e6 && (l->e[i].flags & flags)) n++;
    return n;
}

static int count(const evlist_t *l, int ch, int flags) {
    int n = 0;
    for (int i = 0; i < l->n; i++)
        if ((ch < 0 || l->e[i].ch == ch) && (l->e[i].flags & flags)) n++;
    return n;
}

static int g_early = 1;   // detector tests run twice: early decision on and off
static kt_settings_t defaults(void) { kt_settings_t s; settings_defaults(&s); s.v[P_EARLY] = g_early; return s; }

static void test_latency(void) {
    kt_settings_t s = defaults();
    scene_t sc = {.noise = 4, .seed = 41};
    add_hit(&sc, 0.100, 1, 900, 0.30, 0.20);
    evlist_t ev;
    run(&sc, &s, 0.3, &ev);
    int got = 0;
    for (int i = 0; i < ev.n; i++)
        if (ev.e[i].flags & DET_ACCEPTED) {
            got++;
            if (g_early)
                CHECK(ev.e[i].delay_us <= 600, "early decision: %u us from threshold to decision (want <= 600)", ev.e[i].delay_us);
            else
                CHECK(ev.e[i].delay_us >= 960 && ev.e[i].delay_us <= 1100, "full window: %u us (want ~1000)", ev.e[i].delay_us);
        }
    CHECK(got == 1, "latency scene: %d accepted (want 1)", got);
}

// ------------------------------------------------------------------ detector tests
static void test_noise_only(void) {
    scene_t sc = {.noise = 6, .seed = 7};
    kt_settings_t s = defaults();
    evlist_t ev;
    run(&sc, &s, 5.0, &ev);
    CHECK(ev.n == 0, "noise only (6 counts rms, threshold 100): %d events", ev.n);
}

static void test_single_hit_and_latency(void) {
    kt_settings_t s = defaults();
    for (int ch = 0; ch < KT_NCH; ch++) {
        scene_t sc = {.noise = 4, .seed = 3};
        add_hit(&sc, 0.100, ch, 800, 0, 0);
        evlist_t ev;
        run(&sc, &s, 0.4, &ev);
        CHECK(count(&ev, ch, DET_ACCEPTED) == 1 && count(&ev, -1, DET_ACCEPTED) == 1,
              "single hit ch%d: %d accepted (%d total events)", ch, count(&ev, -1, DET_ACCEPTED), ev.n);
        if (ev.n) {
            double lag_us = ev.e[0].t_us - 100000.0;
            CHECK(lag_us >= 0 && lag_us < 400, "ch%d threshold crossing %.0f us after the hit start", ch, lag_us);
            CHECK(ev.e[0].role == ch, "default role of ch%d = %d", ch, ev.e[0].role);
        }
    }
}

static void test_ringing_no_double(void) {
    kt_settings_t s = defaults();
    double taus[] = {0.005, 0.010, 0.020, 0.030};
    double amps[] = {300, 1000, 1900};
    for (int i = 0; i < 4; i++)
        for (int j = 0; j < 3; j++) {
            scene_t sc = {.noise = 4, .seed = 11};
            add_hit(&sc, 0.05, 1, amps[j], 0, 0);
            sc.h[0].tau = taus[i];
            evlist_t ev;
            run(&sc, &s, 0.5, &ev);
            if (count(&ev, 1, DET_ACCEPTED) != 1)
                for (int k = 0; k < ev.n; k++) printf("    ev t=%.2f ms ch%d peak %u flags %u delay %u\n", ev.e[k].t_us / 1000.0, ev.e[k].ch, ev.e[k].peak, ev.e[k].flags, ev.e[k].delay_us);
            CHECK(count(&ev, 1, DET_ACCEPTED) == 1, "ringing tau %.0f ms amp %.0f: %d accepted (want 1)",
                  taus[i] * 1e3, amps[j], count(&ev, 1, DET_ACCEPTED));
        }
}

static void test_roll_same_channel(void) {
    kt_settings_t s = defaults();
    double rates[] = {10, 20, 30};
    for (int r = 0; r < 3; r++) {
        scene_t sc = {.noise = 4, .seed = 5};
        int n = (int)(rates[r] * 2);
        for (int i = 0; i < n; i++)    // strength varies 60..100 % like a real roll
            add_hit(&sc, 0.05 + i / rates[r], 2, 1000 * (0.6 + 0.4 * ((i * 37) % 10) / 9.0), 0, 0);
        evlist_t ev;
        run(&sc, &s, 0.1 + n / rates[r], &ev);
        CHECK(count(&ev, 2, DET_ACCEPTED) == n, "roll %.0f Hz on one face: %d of %d hits", rates[r],
              count(&ev, 2, DET_ACCEPTED), n);
        CHECK(count(&ev, -1, DET_ACCEPTED) == n, "roll %.0f Hz: no hits on other channels", rates[r]);
    }
}

static void test_roll_long_ringing(void) {
    kt_settings_t s = defaults();
    scene_t sc = {.noise = 4, .seed = 43};
    int n = 40;                              // 20 Hz roll on a drum that rings with a 20 ms time constant
    for (int i = 0; i < n; i++) { add_hit(&sc, 0.05 + i * 0.05, 1, 1000 * (0.7 + 0.3 * ((i * 7) % 5) / 4.0), 0, 0); sc.h[sc.n - 1].tau = 0.020; }
    evlist_t ev;
    run(&sc, &s, 0.1 + n * 0.05, &ev);
    CHECK(count(&ev, 1, DET_ACCEPTED) == n, "20 Hz roll, 20 ms ringing: %d of %d", count(&ev, 1, DET_ACCEPTED), n);
}

static void test_alternating_roll(void) {
    kt_settings_t s = defaults();
    scene_t sc = {.noise = 4, .seed = 9};
    // left face / right face alternately, 40 hits/s total, with 25 % crosstalk to the other side
    int n = 80;
    for (int i = 0; i < n; i++) add_hit(&sc, 0.05 + i * 0.025, (i & 1) ? 2 : 1, 900, 0.30, 0.25);
    evlist_t ev;
    run(&sc, &s, 0.1 + n * 0.025, &ev);
    CHECK(count(&ev, 1, DET_ACCEPTED) == n / 2 && count(&ev, 2, DET_ACCEPTED) == n / 2,
          "alternating roll 40 hits/s: L-face %d R-face %d (want %d each)", count(&ev, 1, DET_ACCEPTED),
          count(&ev, 2, DET_ACCEPTED), n / 2);
    CHECK(count(&ev, 0, DET_ACCEPTED) == 0 && count(&ev, 3, DET_ACCEPTED) == 0, "alternating roll: no rim hits");
}

static void test_crosstalk(void) {
    kt_settings_t s = defaults();
    // face hit with strong crosstalk into its own rim (50 %) and some into the other side (30 %)
    scene_t sc = {.noise = 4, .seed = 13};
    add_hit(&sc, 0.05, 1, 1200, 0.50, 0.30);
    evlist_t ev;
    run(&sc, &s, 0.3, &ev);
    CHECK(count(&ev, 1, DET_ACCEPTED) == 1 && count(&ev, -1, DET_ACCEPTED) == 1,
          "L-face hit with 50%%/30%% crosstalk: %d accepted total", count(&ev, -1, DET_ACCEPTED));
    CHECK(count(&ev, 0, DET_REJ_XTALK | DET_REJ_LOCK) >= 1, "rim crosstalk reported as rejected (%d)",
          count(&ev, 0, DET_REJ_XTALK | DET_REJ_LOCK));
    // rim hit: face picks up 55 %
    scene_t sc2 = {.noise = 4, .seed = 17};
    add_hit(&sc2, 0.05, 3, 1000, 0.55, 0.20);
    run(&sc2, &s, 0.3, &ev);
    CHECK(count(&ev, 3, DET_ACCEPTED) == 1 && count(&ev, -1, DET_ACCEPTED) == 1,
          "R-rim hit with 55%% into R-face: %d accepted total", count(&ev, -1, DET_ACCEPTED));
}

// The 32-bit frame counter wraps after 2^32 x 64 us = 76 h of continuous power. Start it just before the
// wrap so that the decision window, the refractory time and the end-of-refractory lift all span it.
static void test_frame_wrap(void) {
    kt_settings_t s = defaults();
    scene_t sc = {.noise = 4, .seed = 23};
    add_hit(&sc, 0.050, 1, 1200, 0.50, 0.30);   // face hit with strong crosstalk
    add_hit(&sc, 0.110, 1, 900, 0.50, 0.30);    // second hit on the same face (refractory over)
    uint32_t hit_frame = (uint32_t)(0.050 * 1e6 / DET_FRAME_US);
    // offsets: the window opens 0..20 frames before the wrap (window = 16 frames), and the second hit
    // lands right after it
    static const uint32_t offs[] = {0, 1, 3, 8, 15, 16, 20, 900};
    for (size_t k = 0; k < sizeof(offs) / sizeof(offs[0]); k++) {
        g_start_frame = 0u - hit_frame - offs[k];
        evlist_t ev;
        run(&sc, &s, 0.3, &ev);
        int acc = count(&ev, 1, DET_ACCEPTED), all = count(&ev, -1, DET_ACCEPTED), bad_delay = 0;
        for (int i = 0; i < ev.n; i++)
            if (ev.e[i].flags & DET_ACCEPTED) {
                unsigned dl = ev.e[i].delay_us;
                if (g_early ? dl > 600 : (dl < 960 || dl > 1100)) bad_delay = 1;
            }
        CHECK(acc == 2 && all == 2 && !bad_delay,
              "frame counter wraps %u frames after the hit: %d face / %d total accepted (want 2/2), delay ok %d",
              (unsigned)offs[k], acc, all, !bad_delay);
    }
    g_start_frame = 0;
}

static void test_big_notes(void) {
    kt_settings_t s = defaults();
    // both faces (dai-don) and both rims (dai-ka), up to 1 ms apart, 70..100 % of each other
    int pairs[2][2] = {{1, 2}, {0, 3}};
    for (int p = 0; p < 2; p++) {
        scene_t sc = {.noise = 4, .seed = 19};
        add_hit(&sc, 0.0500, pairs[p][0], 1000, 0.25, 0.20);
        add_hit(&sc, 0.0505, pairs[p][1], 750, 0.25, 0.20);
        evlist_t ev;
        run(&sc, &s, 0.3, &ev);
        CHECK(count(&ev, pairs[p][0], DET_ACCEPTED) == 1 && count(&ev, pairs[p][1], DET_ACCEPTED) == 1 &&
                  count(&ev, -1, DET_ACCEPTED) == 2,
              "big note ch%d+ch%d: accepted %d/%d, total %d", pairs[p][0], pairs[p][1],
              count(&ev, pairs[p][0], DET_ACCEPTED), count(&ev, pairs[p][1], DET_ACCEPTED), count(&ev, -1, DET_ACCEPTED));
    }
}

static void test_similar_peaks(void) {
    // every sensor sees about the same peak (a knock on the drum body, or clipped inputs): nothing drops the
    // whole window any more (the body-shock rejection was removed in 0.4.1), the strongest channel goes through
    kt_settings_t s = defaults();
    scene_t sc = {.noise = 4, .seed = 23};
    add_hit(&sc, 0.05, 0, 900, 0.95, 0.90);
    evlist_t ev;
    run(&sc, &s, 0.3, &ev);
    CHECK(count(&ev, 0, DET_ACCEPTED) == 1, "similar peaks: strongest accepted (%d)", count(&ev, 0, DET_ACCEPTED));
}

static void test_weak_after_strong(void) {
    kt_settings_t s = defaults();
    scene_t sc = {.noise = 4, .seed = 29};
    add_hit(&sc, 0.050, 1, 1900, 0, 0);
    add_hit(&sc, 0.110, 1, 400, 0, 0);     // 60 ms later, 21 % of the first
    evlist_t ev;
    run(&sc, &s, 0.3, &ev);
    CHECK(count(&ev, 1, DET_ACCEPTED) == 2, "weak hit 60 ms after a strong one: %d accepted (want 2)",
          count(&ev, 1, DET_ACCEPTED));
}

static void test_directional_crosstalk(void) {
    // each of the four crosstalk ratios covers one direction only (0.4.1): set them far apart and leak 50 %
    kt_settings_t s = defaults();
    s.v[P_FACE_RIM_LOCK_MS] = 0;   // the ratios alone
    s.v[P_FACE_TO_RIM_L] = s.v[P_FACE_TO_RIM_R] = 30;
    s.v[P_RIM_TO_FACE_L] = s.v[P_RIM_TO_FACE_R] = 80;
    s.v[P_XT_L2R] = 20; s.v[P_XT_R2L] = 70;
    static const struct { int ch; double xt[KT_NCH]; int into, kept; const char *what; } cases[] = {
        {1, {0.50, 1.00, 0.00, 0.00}, 0, 1, "left face -> left rim 50 % (face->rim 30 %): rim kept"},
        {0, {1.00, 0.50, 0.00, 0.00}, 1, 0, "left rim -> left face 50 % (rim->face 80 %): face rejected"},
        {1, {0.00, 1.00, 0.50, 0.00}, 2, 1, "left face -> right face 50 % (left->right 20 %): kept"},
        {2, {0.00, 0.50, 1.00, 0.00}, 1, 0, "right face -> left face 50 % (right->left 70 %): rejected"},
    };
    for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); i++) {
        scene_t sc = {.noise = 4, .seed = 41 + (unsigned)i};
        hit_t *h = &sc.h[sc.n++];
        *h = (hit_t){.t = 0.05, .ch = cases[i].ch, .amp = 1000, .freq = 900, .tau = 0.01};
        memcpy(h->xt, cases[i].xt, sizeof(h->xt));
        evlist_t ev;
        run(&sc, &s, 0.3, &ev);
        CHECK(count(&ev, cases[i].ch, DET_ACCEPTED) == 1, "%s: the hit itself accepted (%d)", cases[i].what,
              count(&ev, cases[i].ch, DET_ACCEPTED));
        CHECK(count(&ev, cases[i].into, DET_ACCEPTED) == cases[i].kept, "%s: %d accepted on CH%d", cases[i].what,
              count(&ev, cases[i].into, DET_ACCEPTED), cases[i].into);
    }
}

static void test_per_side_face_rim(void) {
    // the face <-> rim ratios are set per side (1.1.0): the same 50 % leak is kept on one side, rejected on the other
    static const struct { int ch, into, kept; int f2r_l, f2r_r, r2f_l, r2f_r; const char *what; } cases[] = {
        {1, 0, 1, 30, 80, 60, 60, "left face -> left rim 50 % (left face->rim 30 %): rim kept"},
        {2, 3, 0, 30, 80, 60, 60, "right face -> right rim 50 % (right face->rim 80 %): rim rejected"},
        {0, 1, 0, 60, 60, 80, 30, "left rim -> left face 50 % (left rim->face 80 %): face rejected"},
        {3, 2, 1, 60, 60, 80, 30, "right rim -> right face 50 % (right rim->face 30 %): face kept"},
    };
    for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); i++) {
        kt_settings_t s = defaults();
        s.v[P_FACE_RIM_LOCK_MS] = 0;   // the ratios alone
        s.v[P_FACE_TO_RIM_L] = cases[i].f2r_l; s.v[P_FACE_TO_RIM_R] = cases[i].f2r_r;
        s.v[P_RIM_TO_FACE_L] = cases[i].r2f_l; s.v[P_RIM_TO_FACE_R] = cases[i].r2f_r;
        scene_t sc = {.noise = 4, .seed = 61 + (unsigned)i};
        hit_t *h = &sc.h[sc.n++];
        *h = (hit_t){.t = 0.05, .ch = cases[i].ch, .amp = 1000, .freq = 900, .tau = 0.01};
        h->xt[cases[i].ch] = 1.0;
        h->xt[cases[i].into] = 0.5;
        evlist_t ev;
        run(&sc, &s, 0.3, &ev);
        CHECK(count(&ev, cases[i].ch, DET_ACCEPTED) == 1, "%s: the hit itself accepted (%d)", cases[i].what,
              count(&ev, cases[i].ch, DET_ACCEPTED));
        CHECK(count(&ev, cases[i].into, DET_ACCEPTED) == cases[i].kept, "%s: %d accepted on CH%d", cases[i].what,
              count(&ev, cases[i].into, DET_ACCEPTED), cases[i].into);
    }
}

static void test_late_crosstalk(void) {
    // Measured on a drum (rev 0.3, 2026-12-02): the hit builds up over a few half cycles (the first one is less
    // than half of the peak), and its crosstalk into the other sensors peaks 1-9 ms later, after the decision.
    // That crosstalk must be held off by the ratio for its direction times the hit's real peak.
    kt_settings_t s = defaults();
    static const struct { int ch; double xt[KT_NCH]; double xt_delay, xt_attack; const char *what; } cases[] = {
        {3, {0.33, 0.00, 0.25, 1.00}, 0.002, 0.001, "right rim -> left rim 33 % / right face 25 %, 2 ms later"},
        {1, {0.45, 1.00, 0.20, 0.00}, 0.0015, 0.0008, "left face -> left rim 45 % / right face 20 %, 1.5 ms later"},
    };
    for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); i++) {
        scene_t sc = {.noise = 4, .seed = 51 + (unsigned)i};
        hit_t *h = &sc.h[sc.n++];
        *h = (hit_t){.t = 0.05, .ch = cases[i].ch, .amp = 1000, .freq = 1500, .tau = 0.01, .attack = 0.0003,
                     .xt_attack = cases[i].xt_attack, .xt_delay = cases[i].xt_delay};
        memcpy(h->xt, cases[i].xt, sizeof(h->xt));
        evlist_t ev;
        run(&sc, &s, 0.3, &ev);
        CHECK(count(&ev, cases[i].ch, DET_ACCEPTED) == 1 && count(&ev, -1, DET_ACCEPTED) == 1,
              "%s: %d accepted on the hit, %d in total (want 1 / 1)", cases[i].what,
              count(&ev, cases[i].ch, DET_ACCEPTED), count(&ev, -1, DET_ACCEPTED));
    }
}

static void test_face_rim_lock(void) {
    // face <-> rim time lock (1.2.0): after an accepted face hit no rim (either side) can start a hit for
    // face_rim_lock_ms, and no face after a rim; hits of the same kind are not affected. The second hits die out
    // (tau 2 ms) before the lock ends, so a locked one does not come out at all
    static const struct { int first, second; double dt; int lock, kept; const char *what; } cases[] = {
        {1, 0, 0.008, 15, 0, "left face, left rim 8 ms later: locked"},
        {1, 0, 0.008, 0, 1, "left face, left rim 8 ms later, lock off: kept"},
        {1, 0, 0.020, 15, 1, "left face, left rim 20 ms later: kept"},
        {1, 3, 0.008, 15, 0, "left face, right rim 8 ms later: locked (both sides)"},
        {3, 2, 0.008, 15, 0, "right rim, right face 8 ms later: locked"},
        {3, 2, 0.020, 15, 1, "right rim, right face 20 ms later: kept"},
        {1, 2, 0.008, 15, 1, "left face, right face 8 ms later: same kind, kept"},
        {0, 3, 0.008, 15, 1, "left rim, right rim 8 ms later: same kind, kept"},
    };
    for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); i++) {
        kt_settings_t s = defaults();
        s.v[P_FACE_RIM_LOCK_MS] = cases[i].lock;
        scene_t sc = {.noise = 4, .seed = 71 + (unsigned)i};
        add_hit(&sc, 0.050, cases[i].first, 1000, 0, 0);
        add_hit(&sc, 0.050 + cases[i].dt, cases[i].second, 1000, 0, 0);
        sc.h[1].tau = 0.002;
        evlist_t ev;
        run(&sc, &s, 0.3, &ev);
        CHECK(count(&ev, cases[i].first, DET_ACCEPTED) == 1 && count(&ev, cases[i].second, DET_ACCEPTED) == cases[i].kept &&
                  count(&ev, -1, DET_ACCEPTED) == 1 + cases[i].kept,
              "%s: first %d, second %d, total %d accepted", cases[i].what, count(&ev, cases[i].first, DET_ACCEPTED),
              count(&ev, cases[i].second, DET_ACCEPTED), count(&ev, -1, DET_ACCEPTED));
    }
    // one window: a face hit near the rim, its rim answers 0.3 ms later and stronger. The kind that crossed its
    // threshold first (the face) is kept, the other is rejected; without the lock both came out
    for (int lock = 15; lock >= 0; lock -= 15) {
        kt_settings_t s = defaults();
        s.v[P_FACE_RIM_LOCK_MS] = lock;
        scene_t sc = {.noise = 4, .seed = 83};
        hit_t *h = &sc.h[sc.n++];
        *h = (hit_t){.t = 0.05, .ch = 2, .amp = 600, .freq = 900, .tau = 0.01, .xt_delay = 0.0003};
        h->xt[2] = 1.0;
        h->xt[3] = 1.6;
        evlist_t ev;
        run(&sc, &s, 0.3, &ev);
        if (lock)
            CHECK(count(&ev, 2, DET_ACCEPTED) == 1 && count(&ev, 3, DET_ACCEPTED) == 0 && count(&ev, 3, DET_REJ_LOCK) == 1,
                  "face first, stronger rim in the same window: face %d, rim %d accepted, rim %d rejected by the lock",
                  count(&ev, 2, DET_ACCEPTED), count(&ev, 3, DET_ACCEPTED), count(&ev, 3, DET_REJ_LOCK));
        else
            CHECK(count(&ev, 2, DET_ACCEPTED) == 1 && count(&ev, 3, DET_ACCEPTED) == 1,
                  "same window, lock off: face %d, rim %d accepted (want 1 / 1)", count(&ev, 2, DET_ACCEPTED),
                  count(&ev, 3, DET_ACCEPTED));
    }
    // a strong hit inside the lock that still rings when the lock ends may come out then, late (accepted, see the
    // design notes): never before the lock ends, and only once
    for (int lock = 15; lock >= 10; lock -= 5) {
        kt_settings_t s = defaults();
        s.v[P_FACE_RIM_LOCK_MS] = lock;
        scene_t sc = {.noise = 4, .seed = 79};
        add_hit(&sc, 0.050, 1, 1000, 0, 0);
        add_hit(&sc, 0.058, 0, 1000, 0, 0);   // tau 10 ms: still far above the threshold when the lock ends
        evlist_t ev;
        run(&sc, &s, 0.3, &ev);
        int rims = 0, early = 0;
        for (int i = 0; i < ev.n; i++)
            if (ev.e[i].ch == 0 && (ev.e[i].flags & DET_ACCEPTED)) {
                rims++;
                early += ev.e[i].t_us < 50000u + (uint32_t)lock * 1000u;
            }
        CHECK(count(&ev, 1, DET_ACCEPTED) == 1 && rims <= 1 && early == 0,
              "strong rim 8 ms after the face, lock %d: face %d, rim %d accepted, %d before the lock ends", lock,
              count(&ev, 1, DET_ACCEPTED), rims, early);
    }
    // the lock spans the frame counter's wrap-around (76 h): a rim 8 ms after the face stays locked, 30 ms after is kept
    kt_settings_t s = defaults();
    scene_t sc = {.noise = 4, .seed = 89};
    add_hit(&sc, 0.050, 1, 1000, 0, 0);
    add_hit(&sc, 0.058, 0, 1000, 0, 0);
    sc.h[1].tau = 0.002;   // dies out before the lock ends
    add_hit(&sc, 0.080, 0, 1000, 0, 0);
    uint32_t hit_frame = (uint32_t)(0.050 * 1e6 / DET_FRAME_US);
    static const uint32_t offs[] = {0, 10, 100, 200};
    for (size_t k = 0; k < sizeof(offs) / sizeof(offs[0]); k++) {
        g_start_frame = 0u - hit_frame - offs[k];
        evlist_t ev;
        run(&sc, &s, 0.3, &ev);
        CHECK(count(&ev, 1, DET_ACCEPTED) == 1 && count(&ev, 0, DET_ACCEPTED) == 1 && count(&ev, -1, DET_ACCEPTED) == 2,
              "lock across the frame wrap (%u frames after the face): face %d, rim %d accepted (want 1 / 1)",
              (unsigned)offs[k], count(&ev, 1, DET_ACCEPTED), count(&ev, 0, DET_ACCEPTED));
    }
    g_start_frame = 0;
}

// Records of data/rim_xtalk_hits.txt (see its header) through the detector with the defaults and the record's
// calibrated values; lock = face_rim_lock_ms. Returns the number of other hits accepted in all records; with
// check set, every record must give exactly its listed hits.
static int recorded_rim_xtalk(int lock, int check) {
    FILE *f = fopen("data/rim_xtalk_hits.txt", "r");
    CHECK(f != NULL, "data/rim_xtalk_hits.txt not found (the tests run in firmware/tests)");
    if (!f) return -1;
    char line[512];
    int recs = 0, extras = 0;
    while (fgets(line, sizeof line, f)) {
        if (line[0] != 'R') continue;
        char name[32];
        int n, b[KT_NCH], role[KT_NCH], gain[KT_NCH], thr[KT_NCH], eff[KT_NCH], l2r, r2l, nh, off = 0;
        if (sscanf(line, "R %31s %d %d %d %d %d %d %d %d %d %d %d %d %d %d %d %d %d %d %d %d %d %d %d %d%n", name, &n,
                   &b[0], &b[1], &b[2], &b[3], &role[0], &role[1], &role[2], &role[3], &gain[0], &gain[1], &gain[2],
                   &gain[3], &thr[0], &thr[1], &thr[2], &thr[3], &eff[0], &eff[1], &eff[2], &eff[3], &l2r, &r2l, &nh,
                   &off) != 25 || nh < 1 || nh > KT_NCH) {
            CHECK(0, "data/rim_xtalk_hits.txt: bad record line: %s", line);
            break;
        }
        int hch[KT_NCH], hfr[KT_NCH], got[KT_NCH] = {0}, extra = 0, xch = -1, xfr = 0;
        const char *p = line + off;
        for (int i = 0; i < nh; i++) {
            int k = 0;
            if (sscanf(p, "%d %d%n", &hch[i], &hfr[i], &k) != 2) { hch[i] = -1; hfr[i] = 0; }
            p += k;
        }
        kt_settings_t s = defaults();
        for (int c = 0; c < KT_NCH; c++) {
            s.v[P_CH_ROLE + c] = role[c];
            s.v[P_CH_GAIN + c] = gain[c];
            s.v[P_CH_THRESHOLD + c] = thr[c];
        }
        s.v[P_XT_L2R] = l2r;
        s.v[P_XT_R2L] = r2l;
        s.v[P_FACE_RIM_LOCK_MS] = lock;
        uint16_t base[KT_NCH];
        for (int c = 0; c < KT_NCH; c++) base[c] = (uint16_t)b[c];
        detector_t d;
        det_init(&d, &s, base[0]);
        det_seed_baseline(&d, base);
        d.warm = 255;   // the board had been running: warmed up, thresholds as they were at the record's start
        for (int c = 0; c < KT_NCH; c++)
            if (eff[c] > thr[c]) d.dyn_q8[c] = (uint32_t)eff[c] << 8;
        det_event_t ev[KT_NCH];
        for (int j = 0; j < n; j++) {
            uint16_t x[KT_NCH];
            for (int c = 0; c < KT_NCH; c++) {
                int v = 0;
                if (fscanf(f, "%d", &v) != 1) v = 0;
                x[c] = (uint16_t)(base[c] + v);
            }
            int m = det_process(&d, x, ev);
            for (int e = 0; e < m; e++) {
                if (!(ev[e].flags & DET_ACCEPTED)) continue;
                int fr = (int)(ev[e].t_us / DET_FRAME_US), hit = -1;
                for (int i = 0; i < nh; i++)
                    if (ev[e].ch == hch[i] && abs(fr - hfr[i]) <= 24) hit = i;   // +-1.5 ms
                if (hit >= 0) got[hit]++;
                else if (extra++ == 0) { xch = ev[e].ch; xfr = fr; }
            }
        }
        recs++;
        extras += extra;
        if (!check) continue;
        for (int i = 0; i < nh; i++)
            CHECK(got[i] == 1, "recorded %s: CH%d at %.1f ms accepted %d times (want 1)", name, hch[i],
                  hfr[i] * DET_FRAME_US / 1000.0, got[i]);
        CHECK(extra == 0, "recorded %s: %d other hits accepted (first: CH%d at %.1f ms)", name, extra, xch,
              xfr * DET_FRAME_US / 1000.0);
    }
    fclose(f);
    CHECK(recs > 0, "data/rim_xtalk_hits.txt: no recordings");
    return extras;
}

static void test_recorded_rim_xtalk(void) {
    kt_settings_t s;
    settings_defaults(&s);
    recorded_rim_xtalk((int)s.v[P_FACE_RIM_LOCK_MS], 1);
    int without = recorded_rim_xtalk(0, 0);
    CHECK(without >= 5, "recorded face/rim crosstalk without the lock: %d ghost hits (the records must show them)", without);
}

static void test_recorded_hits(void) {
    // hits recorded on a real drum (data/drum_hits.txt, see its header): each recording must give exactly its
    // accepted hits; most of them gave a ghost hit on another sensor before 0.5.2
    FILE *f = fopen("data/drum_hits.txt", "r");
    CHECK(f != NULL, "data/drum_hits.txt not found (the tests run in firmware/tests)");
    if (!f) return;
    char line[256];
    int recs = 0;
    while (fgets(line, sizeof line, f)) {
        if (line[0] != 'R') continue;
        char name[32];
        int n, b[KT_NCH], nh, off = 0;
        if (sscanf(line, "R %31s %d %d %d %d %d %d%n", name, &n, &b[0], &b[1], &b[2], &b[3], &nh, &off) != 7 ||
            nh < 1 || nh > KT_NCH) {
            CHECK(0, "data/drum_hits.txt: bad record line: %s", line);
            break;
        }
        int hch[KT_NCH], hfr[KT_NCH], got[KT_NCH] = {0}, extra = 0, xch = -1, xfr = 0;
        const char *p = line + off;
        for (int i = 0; i < nh; i++) {
            int k = 0;
            if (sscanf(p, "%d %d%n", &hch[i], &hfr[i], &k) != 2) { hch[i] = -1; hfr[i] = 0; }
            p += k;
        }
        kt_settings_t s = defaults();
        for (int c = 0; c < KT_NCH; c++) s.v[P_CH_ROLE + c] = KT_NCH - 1 - c;   // CH0 right rim .. CH3 left rim
        uint16_t base[KT_NCH];
        for (int c = 0; c < KT_NCH; c++) base[c] = (uint16_t)b[c];
        detector_t d;
        det_init(&d, &s, base[0]);
        det_seed_baseline(&d, base);
        det_event_t ev[KT_NCH];
        const int warm = 400;   // past the detector's warm-up
        for (int k = 0; k < warm; k++) det_process(&d, base, ev);
        for (int j = 0; j < n; j++) {
            uint16_t x[KT_NCH];
            for (int c = 0; c < KT_NCH; c++) {
                int v = 0;
                if (fscanf(f, "%d", &v) != 1) v = 0;
                x[c] = (uint16_t)(base[c] + v);
            }
            int m = det_process(&d, x, ev);
            for (int e = 0; e < m; e++) {
                if (!(ev[e].flags & DET_ACCEPTED)) continue;
                int fr = (int)(ev[e].t_us / DET_FRAME_US) - warm, hit = -1;
                for (int i = 0; i < nh; i++)
                    if (ev[e].ch == hch[i] && abs(fr - hfr[i]) <= 24) hit = i;   // +-1.5 ms
                if (hit >= 0) got[hit]++;
                else if (extra++ == 0) { xch = ev[e].ch; xfr = fr; }
            }
        }
        recs++;
        for (int i = 0; i < nh; i++)
            CHECK(got[i] == 1, "recorded %s: CH%d at %.1f ms accepted %d times (want 1)", name, hch[i],
                  hfr[i] * DET_FRAME_US / 1000.0, got[i]);
        CHECK(extra == 0, "recorded %s: %d other hits accepted (first: CH%d at %.1f ms)", name, extra, xch,
              xfr * DET_FRAME_US / 1000.0);
    }
    fclose(f);
    CHECK(recs > 0, "data/drum_hits.txt: no recordings");
}

static void test_roles_follow_settings(void) {
    // wiring with the two faces swapped: CH1 = right face, CH2 = left face. The ratios alone (no face <-> rim
    // lock, same-side ratios 60 %): which ratio applies follows the roles
    kt_settings_t s = defaults();
    s.v[P_FACE_RIM_LOCK_MS] = 0;
    s.v[P_FACE_TO_RIM_L] = s.v[P_FACE_TO_RIM_R] = 60;
    s.v[P_CH_ROLE + 1] = ROLE_R_FACE;
    s.v[P_CH_ROLE + 2] = ROLE_L_FACE;
    scene_t sc = {.noise = 4, .seed = 31};
    // physical hit on CH2 with 50 % into CH0 and 25 % into CH3
    hit_t *h = &sc.h[sc.n++];
    *h = (hit_t){.t = 0.05, .ch = 2, .amp = 1000, .freq = 900, .tau = 0.01, .xt = {0.50, 0.0, 1.0, 0.25}};
    evlist_t ev;
    run(&sc, &s, 0.3, &ev);
    // CH2 is now the left face, so CH0 (left rim) is the same drum half -> left face_to_rim 60 % -> rejected
    CHECK(count(&ev, 2, DET_ACCEPTED) == 1 && count(&ev, -1, DET_ACCEPTED) == 1,
          "remapped roles: %d accepted total (want only CH2)", count(&ev, -1, DET_ACCEPTED));
    int role2 = -1;
    for (int i = 0; i < ev.n; i++)
        if (ev.e[i].ch == 2 && (ev.e[i].flags & DET_ACCEPTED)) role2 = ev.e[i].role;
    CHECK(role2 == ROLE_L_FACE, "event carries the configured role (%d)", role2);
    CHECK(count(&ev, 0, DET_REJ_XTALK) >= 1, "50 %% into the same-side rim rejected (%d)", count(&ev, 0, DET_REJ_XTALK));
    // default roles: CH2 is the right face, CH0 the other side -> 50 % > xtalk_r2l_pct 45 % -> a real hit
    kt_settings_t d = defaults();
    d.v[P_FACE_RIM_LOCK_MS] = 0;
    run(&sc, &d, 0.3, &ev);
    CHECK(count(&ev, 0, DET_ACCEPTED) == 1, "same signal with default roles: CH0 accepted (%d) - roles matter",
          count(&ev, 0, DET_ACCEPTED));
}

static void test_gain(void) {
    kt_settings_t s = defaults();
    s.v[P_CH_THRESHOLD + 0] = 100;
    scene_t sc = {.noise = 4, .seed = 37};
    add_hit(&sc, 0.05, 0, 70, 0, 0);       // below the threshold of 100
    evlist_t ev;
    run(&sc, &s, 0.2, &ev);
    CHECK(count(&ev, 0, DET_ACCEPTED) == 0, "70-count hit below threshold: %d", count(&ev, 0, DET_ACCEPTED));
    s.v[P_CH_GAIN + 0] = 200;              // sensitivity x2 on that channel only
    run(&sc, &s, 0.2, &ev);
    CHECK(count(&ev, 0, DET_ACCEPTED) == 1, "same hit with gain 200 %%: %d", count(&ev, 0, DET_ACCEPTED));
}

// ------------------------------------------------------------------ settings store
static uint8_t g_flash[2][SETTINGS_SECTOR_SIZE];
static int g_fail_write, g_writes;
static const uint8_t *fl_read(int sec) { return g_flash[sec]; }
static int fl_write(int sec, const uint8_t *d, size_t n) {
    g_writes++;
    if (g_fail_write) return -1;
    memset(g_flash[sec], 0xFF, SETTINGS_SECTOR_SIZE);
    memcpy(g_flash[sec], d, n);
    return 0;
}
static const settings_flash_ops_t OPS = {fl_read, fl_write};

static void test_settings(void) {
    memset(g_flash, 0xFF, sizeof(g_flash));
    settings_store_t st;
    kt_settings_t s, r;
    CHECK(settings_load(&st, &OPS, &s) == LOAD_DEFAULTS, "blank flash -> defaults");
    CHECK(s.v[P_KEY + 0] == 0x07 && s.v[P_KEY + 1] == 0x09 && s.v[P_KEY + 2] == 0x0D && s.v[P_KEY + 3] == 0x0E,
          "default keys D F J K");
    CHECK(s.v[P_MODE] == 0, "default mode PC");
    const int32_t pad_defaults[] = {
        SWB_LEFT, SWB_UP, SWB_L, SWB_ZL, SWB_RIGHT, SWB_DOWN, SWB_NONE, SWB_NONE,
        SWB_B, SWB_Y, SWB_NONE, SWB_NONE, SWB_A, SWB_X, SWB_R, SWB_ZR,
    };
    CHECK(!memcmp(s.v + P_SWBTN, pad_defaults, sizeof(pad_defaults)), "HORIPAD S: four ordered roll slots per zone");
    // defaults converted from a HIDtaiko setting that played stable on the user's drum (1.2.0)
    CHECK(strcmp(PARAM_INFO[P_FACE_RIM_LOCK_MS].name, "face_rim_lock_ms") == 0 &&
              PARAM_INFO[P_FACE_RIM_LOCK_MS].min == 0 && PARAM_INFO[P_FACE_RIM_LOCK_MS].max == 50 && s.v[P_FACE_RIM_LOCK_MS] == 15,
          "face_rim_lock_ms: id 57, 0..50, default 15");
    CHECK(strcmp(PARAM_INFO[P_FACE_LOCK_MS].name, "face_lock_ms") == 0 &&
              PARAM_INFO[P_FACE_LOCK_MS].min == 0 && PARAM_INFO[P_FACE_LOCK_MS].max == 50 && s.v[P_FACE_LOCK_MS] == 0 &&
              strcmp(PARAM_INFO[P_RIM_LOCK_MS].name, "rim_lock_ms") == 0 &&
              PARAM_INFO[P_RIM_LOCK_MS].min == 0 && PARAM_INFO[P_RIM_LOCK_MS].max == 50 && s.v[P_RIM_LOCK_MS] == 0,
          "same-kind lock defaults: id 84/85, 0..50, default 0");
    CHECK(settings_set(&s, P_FACE_LOCK_MS, 15) && !settings_set(&s, P_FACE_LOCK_MS, -1) && !settings_set(&s, P_FACE_LOCK_MS, 51) &&
              settings_set(&s, P_RIM_LOCK_MS, 12) && !settings_set(&s, P_RIM_LOCK_MS, -1) && !settings_set(&s, P_RIM_LOCK_MS, 51),
          "same-kind lock range checks");
    s.v[P_FACE_LOCK_MS] = 0;
    s.v[P_RIM_LOCK_MS] = 0;
    CHECK(strcmp(PARAM_INFO[P_SW_TYPE].name, "sw_type") == 0 && PARAM_INFO[P_SW_TYPE].min == 0 &&
              PARAM_INFO[P_SW_TYPE].max == 1 && s.v[P_SW_TYPE] == SW_TYPE_HORIPAD,
          "sw_type: id 58, 0..1, default 0 (HORIPAD)");
    CHECK(settings_set(&s, P_SW_TYPE, SW_TYPE_TATACON) == 1 && s.v[P_SW_TYPE] == SW_TYPE_TATACON, "set sw_type tatacon");
    CHECK(settings_set(&s, P_SW_TYPE, -1) == 0 && settings_set(&s, P_SW_TYPE, 2) == 0 && s.v[P_SW_TYPE] == SW_TYPE_TATACON,
          "sw_type out of range refused");
    s.v[P_SW_TYPE] = SW_TYPE_HORIPAD;
    CHECK(P_COUNT == 110 && P_DROP_HELD == 59 && s.v[P_DROP_HELD] == 1 && s.v[P_EARLY] == 0,
          "skip held inputs and disable early_decide by default");
    CHECK(settings_set(&s, P_DROP_HELD, 0) && !settings_set(&s, P_DROP_HELD, -1) && !settings_set(&s, P_DROP_HELD, 2),
          "drop_held accepts only 0 and 1");
    CHECK(s.v[P_REFRACTORY_MS] == 10 && s.v[P_KEY_HOLD_MS] == 15 && s.v[P_SW_HOLD_MS] == 25 && s.v[P_SW_SPREAD] == 2,
          "defaults: refractory %d (10), key hold %d (15), Switch hold %d (25), spread %d (2)", (int)s.v[P_REFRACTORY_MS],
          (int)s.v[P_KEY_HOLD_MS], (int)s.v[P_SW_HOLD_MS], (int)s.v[P_SW_SPREAD]);
    CHECK(s.v[P_FACE_TO_RIM_L] == 30 && s.v[P_RIM_TO_FACE_L] == 30 && s.v[P_FACE_TO_RIM_R] == 30 && s.v[P_RIM_TO_FACE_R] == 30,
          "defaults: face<->rim ratios 30 (%d %d %d %d)", (int)s.v[P_FACE_TO_RIM_L], (int)s.v[P_RIM_TO_FACE_L],
          (int)s.v[P_FACE_TO_RIM_R], (int)s.v[P_RIM_TO_FACE_R]);
    CHECK(settings_set(&s, P_CH_THRESHOLD + 2, 333) == 1, "set in range");
    CHECK(settings_set(&s, P_CH_THRESHOLD + 2, 4001) == 0 && s.v[P_CH_THRESHOLD + 2] == 333, "set out of range refused");
    CHECK(settings_set(&s, P_SWBTN + 1, 15) == 0, "invalid Switch button code refused");
    CHECK(settings_set(&s, P_COUNT, 1) == 0, "unknown id refused");
    CHECK(settings_save(&st, &s) == 0 && st.active == 0 && st.seq == 1, "first save -> sector 0 seq 1");
    s.v[P_MODE] = 1;
    CHECK(settings_save(&st, &s) == 0 && st.active == 1 && st.seq == 2, "second save -> sector 1 seq 2");
    CHECK(settings_load(&st, &OPS, &r) == LOAD_OK && r.v[P_MODE] == 1 && r.v[P_CH_THRESHOLD + 2] == 333,
          "reload picks the newest record");
    CHECK(r.v[P_DROP_HELD] == 0, "drop_held persists across mode changes and reload");
    // power lost while writing sector 0 (third save): torn record -> previous one is used
    s.v[P_CH_THRESHOLD + 2] = 444;
    CHECK(settings_save(&st, &s) == 0 && st.active == 0, "third save -> sector 0");
    g_flash[0][40] ^= 0x5A;
    CHECK(settings_load(&st, &OPS, &r) == LOAD_OK && r.v[P_CH_THRESHOLD + 2] == 333 && st.active == 1,
          "corrupted newest record (CRC) -> falls back to the older valid record");
    // record written by an older firmware with fewer parameters
    uint8_t buf[512];
    kt_settings_t old;
    settings_defaults(&old);
    old.v[P_SCAN_US] = 1500;
    size_t len = settings_pack(&old, 7, buf, sizeof(buf));
    buf[6] = 30; buf[7] = 0;                                  // pretend only 30 parameters existed
    size_t newlen = 12 + 4 * 30 + 4;
    uint32_t crc = kt_crc32(buf, newlen - 4);
    buf[newlen - 4] = (uint8_t)crc; buf[newlen - 3] = (uint8_t)(crc >> 8);
    buf[newlen - 2] = (uint8_t)(crc >> 16); buf[newlen - 1] = (uint8_t)(crc >> 24);
    uint32_t seq;
    int mig;
    CHECK(len > newlen && settings_unpack(buf, newlen, &r, &seq, &mig) && mig && r.v[P_SCAN_US] == 1500 &&
              r.v[P_SWBTN] == PARAM_INFO[P_SWBTN].def,
          "older record: known values kept, newer parameters default");
    CHECK(r.v[P_FACE_TO_RIM_L] == PARAM_INFO[P_FACE_TO_RIM_L].def && r.v[P_RIM_TO_FACE_R] == PARAM_INFO[P_RIM_TO_FACE_R].def,
          "30-parameter record: per-side ratios default");
    // record of 0.4.1 .. 1.0.x (53 parameters): its one face->rim / rim->face pair goes to both sides
    settings_defaults(&old);
    len = settings_pack(&old, 9, buf, sizeof(buf));
    for (int k = 0; k < 4; k++) {
        buf[12 + 4 * P_RSV51 + k] = (uint8_t)(80u >> (8 * k));
        buf[12 + 4 * P_RSV52 + k] = (uint8_t)(55u >> (8 * k));
    }
    buf[6] = 53; buf[7] = 0;
    size_t len53 = 12 + 4 * 53 + 4;
    crc = kt_crc32(buf, len53 - 4);
    buf[len53 - 4] = (uint8_t)crc; buf[len53 - 3] = (uint8_t)(crc >> 8);
    buf[len53 - 2] = (uint8_t)(crc >> 16); buf[len53 - 1] = (uint8_t)(crc >> 24);
    CHECK(settings_unpack(buf, len53, &r, &seq, &mig) && mig && r.v[P_FACE_TO_RIM_L] == 80 &&
              r.v[P_FACE_TO_RIM_R] == 80 && r.v[P_RIM_TO_FACE_L] == 55 && r.v[P_RIM_TO_FACE_R] == 55 &&
              r.v[P_RSV51] == 0 && r.v[P_RSV52] == 0,
          "53-parameter record: face->rim 80 / rim->face 55 carried to both sides (%d %d %d %d)",
          (int)r.v[P_FACE_TO_RIM_L], (int)r.v[P_FACE_TO_RIM_R], (int)r.v[P_RIM_TO_FACE_L], (int)r.v[P_RIM_TO_FACE_R]);
    // a current record keeps its own per-side values
    settings_defaults(&old);
    old.v[P_FACE_TO_RIM_L] = 11; old.v[P_RIM_TO_FACE_L] = 22; old.v[P_FACE_TO_RIM_R] = 33; old.v[P_RIM_TO_FACE_R] = 44;
    len = settings_pack(&old, 10, buf, sizeof(buf));
    CHECK(settings_unpack(buf, len, &r, &seq, &mig) && !mig && r.v[P_FACE_TO_RIM_L] == 11 &&
              r.v[P_RIM_TO_FACE_L] == 22 && r.v[P_FACE_TO_RIM_R] == 33 && r.v[P_RIM_TO_FACE_R] == 44,
          "current record: per-side ratios kept");
    // record of 1.1.0 (57 parameters): the face <-> rim lock gets its default, the rest is kept
    settings_defaults(&old);
    old.v[P_SCAN_US] = 1200;
    old.v[P_FACE_TO_RIM_R] = 77;
    len = settings_pack(&old, 11, buf, sizeof(buf));
    buf[6] = 57; buf[7] = 0;
    size_t len57 = 12 + 4 * 57 + 4;
    crc = kt_crc32(buf, len57 - 4);
    buf[len57 - 4] = (uint8_t)crc; buf[len57 - 3] = (uint8_t)(crc >> 8);
    buf[len57 - 2] = (uint8_t)(crc >> 16); buf[len57 - 1] = (uint8_t)(crc >> 24);
    CHECK(settings_unpack(buf, len57, &r, &seq, &mig) && mig && r.v[P_FACE_RIM_LOCK_MS] == 15 && r.v[P_SCAN_US] == 1200 &&
              r.v[P_FACE_TO_RIM_R] == 77,
          "57-parameter record: lock %d (want 15), scan %d, right face->rim %d", (int)r.v[P_FACE_RIM_LOCK_MS],
          (int)r.v[P_SCAN_US], (int)r.v[P_FACE_TO_RIM_R]);
    // record of 1.2.0 / 1.2.1 (58 parameters): sw_type gets its default, the rest is kept
    settings_defaults(&old);
    old.v[P_SCAN_US] = 1100;
    old.v[P_FACE_RIM_LOCK_MS] = 20;
    len = settings_pack(&old, 12, buf, sizeof(buf));
    buf[6] = 58; buf[7] = 0;
    size_t len58 = 12 + 4 * 58 + 4;
    crc = kt_crc32(buf, len58 - 4);
    buf[len58 - 4] = (uint8_t)crc; buf[len58 - 3] = (uint8_t)(crc >> 8);
    buf[len58 - 2] = (uint8_t)(crc >> 16); buf[len58 - 1] = (uint8_t)(crc >> 24);
    CHECK(settings_unpack(buf, len58, &r, &seq, &mig) && mig && r.v[P_SW_TYPE] == SW_TYPE_HORIPAD &&
              r.v[P_FACE_RIM_LOCK_MS] == 20 && r.v[P_SCAN_US] == 1100,
          "58-parameter record: sw_type %d (want 0), lock %d, scan %d", (int)r.v[P_SW_TYPE],
          (int)r.v[P_FACE_RIM_LOCK_MS], (int)r.v[P_SCAN_US]);
    // 1.3.x: the new parameter is absent. Keep the chosen controller and press lengths.
    old.v[P_SW_TYPE] = SW_TYPE_TATACON;
    old.v[P_KEY_HOLD_MS] = 18;
    old.v[P_SW_HOLD_MS] = 32;
    len = settings_pack(&old, 13, buf, sizeof(buf));
    buf[6] = 59;
    size_t len59 = 12 + 4 * 59 + 4;
    crc = kt_crc32(buf, len59 - 4);
    for (int i = 0; i < 4; i++) buf[len59 - 4 + i] = (uint8_t)(crc >> (8 * i));
    CHECK(len > len59 && settings_unpack(buf, len59, &r, &seq, &mig) && mig && r.v[P_DROP_HELD] == 1 &&
              r.v[P_SW_TYPE] == SW_TYPE_TATACON && r.v[P_KEY_HOLD_MS] == 18 && r.v[P_SW_HOLD_MS] == 32,
          "1.3.x record keeps hold settings and skips by default");
    old.v[P_DROP_HELD] = 0;
    old.v[P_SWBTN] = SWB_LS;
    old.v[P_AUX_KEY] = 0;
    old.v[P_AUX_SW + 11] = SWB_NONE;
    len = settings_pack(&old, 14, buf, sizeof(buf));
    buf[6] = 60;
    size_t len60 = 12 + 4 * 60 + 4;
    crc = kt_crc32(buf, len60 - 4);
    for (int i = 0; i < 4; i++) buf[len60 - 4 + i] = (uint8_t)(crc >> (8 * i));
    CHECK(len > len60 && settings_unpack(buf, len60, &r, &seq, &mig) && mig && r.v[P_DROP_HELD] == 0 &&
              r.v[P_SWBTN] == SWB_LS && r.v[P_AUX_KEY] == 0x4B && r.v[P_AUX_SW + 11] == SWB_Y,
          "1.4.x record keeps custom layout and drop policy, fills only missing keys");
    old.v[P_AUX_MOD] = 1;
    old.v[P_AUX_MASK + 11] = 1 << SWB_R;
    len = settings_pack(&old, 15, buf, sizeof(buf));
    buf[6] = 86;
    size_t len86 = 12 + 4 * 86 + 4;
    crc = kt_crc32(buf, len86 - 4);
    for (int i = 0; i < 4; i++) buf[len86 - 4 + i] = (uint8_t)(crc >> (8 * i));
    CHECK(settings_unpack(buf, len86, &r, &seq, &mig) && mig && !r.v[P_AUX_MOD] &&
          !r.v[P_AUX_MASK + 11] && !r.v[P_AUX_KEY] && r.v[P_AUX_SW + 11] == SWB_NONE,
          "1.6.0 record retains physical keys without adding chords");
    len = settings_pack(&old, 15, buf, sizeof(buf));
    CHECK(settings_unpack(buf, len, &r, &seq, &mig) && !mig && !memcmp(&r, &old, sizeof(r)),
          "disabled physical keys survive save and reload");
    // stored out-of-range value is sanitised
    old.v[P_REFRACTORY_MS] = 9999;
    len = settings_pack(&old, 8, buf, sizeof(buf));
    CHECK(settings_unpack(buf, len, &r, &seq, NULL) && r.v[P_REFRACTORY_MS] == PARAM_INFO[P_REFRACTORY_MS].def,
          "out-of-range stored value replaced by its default");
    g_fail_write = 1;
    CHECK(settings_save(&st, &s) != 0, "flash write error reported");
    g_fail_write = 0;
    // saving unchanged settings does not touch the flash ...
    memset(g_flash, 0xFF, sizeof(g_flash));
    settings_load(&st, &OPS, &s);
    settings_save(&st, &s);
    int w0 = g_writes;
    CHECK(settings_save(&st, &s) == 0 && g_writes == w0 && st.seq == 1, "unchanged settings: no flash write (%d)",
          g_writes - w0);
    s.v[P_CH_THRESHOLD] = 222;
    CHECK(settings_save(&st, &s) == 0 && g_writes == w0 + 1 && st.seq == 2, "changed settings are written");
    // ... but a record in an older format is rewritten in the current one
    settings_defaults(&old);
    len = settings_pack(&old, 5, buf, sizeof(buf));
    buf[6] = 30; buf[7] = 0;
    crc = kt_crc32(buf, newlen - 4);
    buf[newlen - 4] = (uint8_t)crc; buf[newlen - 3] = (uint8_t)(crc >> 8);
    buf[newlen - 2] = (uint8_t)(crc >> 16); buf[newlen - 1] = (uint8_t)(crc >> 24);
    memset(g_flash, 0xFF, sizeof(g_flash));
    memcpy(g_flash[0], buf, newlen);
    CHECK(settings_load(&st, &OPS, &s) == LOAD_MIGRATED, "older record loads as migrated");
    w0 = g_writes;
    CHECK(settings_save(&st, &s) == 0 && g_writes == w0 + 1 && settings_load(&st, &OPS, &r) == LOAD_OK,
          "older record is rewritten by a save without changes");
    // MODE button: only the mode is written; values changed in RAM but not saved stay unsaved
    memset(g_flash, 0xFF, sizeof(g_flash));
    settings_load(&st, &OPS, &s);
    s.v[P_CH_THRESHOLD] = 333;
    settings_save(&st, &s);
    s.v[P_CH_THRESHOLD] = 555;                                   // tried on the page, not saved
    CHECK(settings_save_one(&st, P_MODE, 1) == 0, "save the mode alone");
    CHECK(settings_load(&st, &OPS, &r) == LOAD_OK && r.v[P_MODE] == 1 && r.v[P_CH_THRESHOLD] == 333,
          "mode saved, unsaved threshold not saved (mode %d, threshold %d)", (int)r.v[P_MODE],
          (int)r.v[P_CH_THRESHOLD]);
    memset(g_flash, 0xFF, sizeof(g_flash));
    settings_load(&st, &OPS, &s);
    CHECK(settings_save_one(&st, P_MODE, 1) == 0 && settings_load(&st, &OPS, &r) == LOAD_OK && r.v[P_MODE] == 1 &&
              r.v[P_CH_THRESHOLD] == PARAM_INFO[P_CH_THRESHOLD].def,
          "mode alone on blank flash -> defaults + mode");
    CHECK(settings_save_one(&st, P_MODE, 7) != 0, "save_one refuses an out-of-range value");
    CHECK(kt_crc32((const uint8_t *)"123456789", 9) == 0xCBF43926u, "CRC32 check value");
}

// ------------------------------------------------------------------ power-up, DC offsets, clipping
// Power-up: VBIAS = 1.65 V (1 - e^-t/50ms) (100k||100k x 1 uF); each input follows it through 1 M x the
// piezo capacitance. The ADC starts t_adc after power-up (crystal start-up 64 ms + boot).
static double bias_powerup(const scene_t *sc, int c, double t) {
    const double tb = 0.050, full = 2048;
    double ta = t + sc->t_adc, tc = sc->tau_in[c];
    double rest;   // fraction of the final level still missing
    if (fabs(tc - tb) < 1e-6) rest = (1 + ta / tb) * exp(-ta / tb);
    else rest = (tb * exp(-ta / tb) - tc * exp(-ta / tc)) / (tb - tc);
    return full * (1 - rest);
}

static double bias_dc_step(const scene_t *sc, int c, double t) { return 2048 + (t >= sc->dc_t ? sc->dc[c] : 0); }

static void test_powerup(void) {
    static const struct { const char *name; double tau[KT_NCH]; } cases[] = {
        {"4 equal piezos (20 nF)", {0.020, 0.020, 0.020, 0.020}},
        {"no sensors", {0.0005, 0.0005, 0.0005, 0.0005}},
        {"piezos 10/20/20/30 nF", {0.010, 0.020, 0.020, 0.030}},
        {"rim 15 nF, face 22 nF", {0.015, 0.022, 0.022, 0.015}},
        {"only CH1+CH2 connected", {0.0005, 0.020, 0.020, 0.0005}},
    };
    int before_total = 0;
    for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); i++) {
        kt_settings_t s = defaults();
        scene_t sc = {.noise = 3, .seed = 11 + (unsigned)i, .bias = bias_powerup, .t_adc = 0.075};
        memcpy(sc.tau_in, cases[i].tau, sizeof(sc.tau_in));
        add_hit(&sc, 1.000, 1, 300, 0, 0);     // a weak hit once everything has settled
        evlist_t ev;
        g_settle = 0;                          // without the settle time (firmware 0.2.1)
        run(&sc, &s, 0.9, &ev);
        before_total += ev.n;
        g_settle = DET_SETTLE_FRAMES;
        run(&sc, &s, 3.0, &ev);
        g_settle = 0;
        int early = 0;
        for (int k = 0; k < ev.n; k++) early += ev.e[k].t_us < 950000u;
        CHECK(early == 0, "power-up, %s: %d events before the test hit (want 0)", cases[i].name, early);
        CHECK(count(&ev, 1, DET_ACCEPTED) == 1 && count(&ev, -1, DET_ACCEPTED) == 1,
              "power-up, %s: weak hit after settling -> %d accepted (want 1 on CH1)", cases[i].name,
              count(&ev, -1, DET_ACCEPTED));
    }
    // the model reproduces the problem that the settle time fixes
    CHECK(before_total > 0, "power-up model without det_settle: %d events (expected some)", before_total);
}

static void test_dc_offset(void) {
    static const struct { const char *name; double dc[KT_NCH]; } cases[] = {
        {"+110 counts on CH0", {110, 0, 0, 0}},
        {"-120 counts on CH2", {0, 0, -120, 0}},
        {"+300 counts on all channels", {300, 300, 300, 300}},
    };
    for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); i++) {
        kt_settings_t s = defaults();
        scene_t sc = {.noise = 3, .seed = 21 + (unsigned)i, .bias = bias_dc_step, .dc_t = 0.5};
        memcpy(sc.dc, cases[i].dc, sizeof(sc.dc));
        add_hit(&sc, 2.000, 3, 300, 0, 0);
        evlist_t ev;
        run(&sc, &s, 3.0, &ev);
        int late = 0;
        for (int k = 0; k < ev.n; k++) late += ev.e[k].t_us >= 1500000u && ev.e[k].t_us < 1950000u;
        CHECK(late == 0, "DC step %s: %d events 1.0-1.45 s after the step (want 0: baseline recovered)", cases[i].name, late);
        int every = 1;   // the step is on every channel
        for (int c = 0; c < KT_NCH; c++) every &= cases[i].dc[c] != 0;
        if (!every) {
            CHECK(count(&ev, -1, DET_ACCEPTED) <= 5, "DC step %s: %d accepted (want <= 5: the step itself + the test hit)",
                  cases[i].name, count(&ev, -1, DET_ACCEPTED));
        } else {
            // the same step on every channel at once (the bias moving, e.g. a dip of the supply) gives phantom hits
            // until the baseline is re-seeded: accepted since 0.4.1, when the body-shock rejection, which hid them
            // but also dropped real hits, was removed. They must end with the re-seed (DET_DC_FRAMES after the step)
            int after = 0;
            for (int k = 0; k < ev.n; k++)
                after += (ev.e[k].flags & DET_ACCEPTED) && ev.e[k].t_us >= 800000u && ev.e[k].t_us < 1950000u;
            CHECK(after == 0, "DC step %s: %d accepted 0.3-1.45 s after the step (want 0: over once re-seeded)",
                  cases[i].name, after);
        }
        CHECK(count_after(&ev, 1.95, DET_ACCEPTED) == 1 && count(&ev, 3, DET_ACCEPTED) >= 1,
              "DC step %s: weak hit afterwards -> %d accepted (want 1)", cases[i].name, count_after(&ev, 1.95, DET_ACCEPTED));
    }
}

static void test_clipped_ringing(void) {
    // hard hit clipped at both ends of the ADC range, slow ringing: never mistaken for a DC offset
    kt_settings_t s = defaults();
    scene_t sc = {.noise = 3, .seed = 31};
    add_hit(&sc, 0.100, 2, 6000, 0, 0);
    sc.h[0].freq = 300; sc.h[0].tau = 0.030;
    evlist_t ev;
    run(&sc, &s, 0.8, &ev);
    CHECK(g_det.reseeds == 0, "clipped 300 Hz ring (tau 30 ms): %u baseline re-seeds (want 0)", (unsigned)g_det.reseeds);
    CHECK(count(&ev, 2, DET_ACCEPTED) == 1, "clipped 300 Hz ring: %d accepted (want 1)", count(&ev, 2, DET_ACCEPTED));
    // a 2 s roll of clipped hits at 16 Hz on one channel: the input never rests, still no re-seed
    scene_t roll = {.noise = 3, .seed = 32};
    for (int k = 0; k < 32; k++) {
        add_hit(&roll, 0.1 + k / 16.0, 1, 6000, 0, 0);
        roll.h[k].freq = 300; roll.h[k].tau = 0.030;
    }
    run(&roll, &s, 2.3, &ev);
    CHECK(g_det.reseeds == 0, "clipped 16 Hz roll: %u baseline re-seeds (want 0)", (unsigned)g_det.reseeds);
    // a 20 Hz clipped roll: the threshold lifted to the previous hit's (clipped) ringing is so high that a new
    // hit first exceeds it in a frame that is already at the rail. That clip belongs to the new hit and must
    // not extend the old refractory time (firmware 0.3.1 missed about 1 in 5 of these hits)
    scene_t roll20 = {.noise = 3, .seed = 77};
    for (int k = 0; k < 32; k++) {
        add_hit(&roll20, 0.1 + k * 0.050, 1, 6000, 0, 0);
        roll20.h[k].freq = 300; roll20.h[k].tau = 0.030;
    }
    run(&roll20, &s, 1.9, &ev);
    int late = 0;
    for (int i = 0; i < ev.n; i++) {
        if (!(ev.e[i].flags & DET_ACCEPTED)) continue;
        uint32_t k = (ev.e[i].t_us - 100000u + 25000u) / 50000u;   // nearest hit of the roll
        late += ev.e[i].t_us + ev.e[i].delay_us > 100000u + k * 50000u + 2000u;
    }
    CHECK(count(&ev, 1, DET_ACCEPTED) == 32 && late == 0, "clipped 20 Hz roll: %d accepted, %d later than 2 ms (want 32, 0)",
          count(&ev, 1, DET_ACCEPTED), late);
    // the clip flag reaches the monitor and is cleared once read
    detector_t d;
    uint16_t lv[KT_NCH];
    uint8_t sat = 0;
    det_init(&d, &s, 2048);
    uint16_t x[KT_NCH] = {2048, 4095, 2048, 0};
    det_event_t e[KT_NCH];
    det_process(&d, x, e);
    det_take_levels(&d, lv, &sat);
    CHECK(sat == 0x0A, "clipped CH1 (4095) and CH3 (0) -> saturation bits 0x%02X (want 0x0A)", sat);
    det_take_levels(&d, lv, &sat);
    CHECK(sat == 0, "saturation bits cleared after reading (0x%02X)", sat);
}

// ------------------------------------------------------------------ outputs
static void test_controls(void) {
    kt_settings_t s;
    settings_defaults(&s);
    const int32_t pc[] = {0x4B, 0x4A, 0x4D, 0x4E, 0x52, 0x4F, 0x51, 0x50, 0x2C, 0x28, 0x29, 0x2A};
    const int32_t sw[] = {SWB_L, SWB_MINUS, SWB_PLUS, SWB_R, SWB_UP, SWB_RIGHT, SWB_DOWN, SWB_LEFT,
                          SWB_X, SWB_A, SWB_B, SWB_Y};
    CHECK(P_AUX_KEY == 60 && P_AUX_SW == 72 && !memcmp(s.v + P_AUX_KEY, pc, sizeof(pc)) &&
              !memcmp(s.v + P_AUX_SW, sw, sizeof(sw)), "K1..K12 defaults follow the physical layout");
    CHECK(!settings_set(&s, P_AUX_KEY, 1) && !settings_set(&s, P_AUX_KEY + 11, 3) &&
              !settings_set(&s, P_AUX_SW, 15) && !settings_set(&s, P_AUX_SW + 11, 254), "reject reserved codes");
    s.v[P_AUX_KEY] = 2;
    s.v[P_AUX_SW + 11] = 20;
    settings_sanitize(&s);
    CHECK(s.v[P_AUX_KEY] == pc[0] && s.v[P_AUX_SW + 11] == sw[11], "repair invalid physical mappings");
    controls_t k = {0};
    controls_sample(&k, 0xF801, UINT32_MAX - 2);
    controls_sample(&k, 0x0800, UINT32_MAX - 1);
    controls_sample(&k, 0x0801, 0);
    controls_sample(&k, 0x0801, 1);
    CHECK(!k.held && k.raw == 0x801, "noise ignored; GPIOs above K12 masked out");
    controls_sample(&k, 0x0801, 2);
    CHECK(k.held == 0x800, "K12 stable across time wrap while K1 bounces");
    controls_sample(&k, 0x0801, 5);
    CHECK(k.held == 0x801, "K1 also held");
    controls_sample(&k, 0, 6);
    controls_sample(&k, 1, 7);
    controls_sample(&k, 1, 11);
    CHECK(k.held == 1, "debounce on release");
    controls_sample(&k, 0, 12);
    controls_sample(&k, 0, 17);
    CHECK(!k.held, "all released");

    uint8_t rep[8];
    keyout_t p;
    swout_t w;
    for (int i = 0; i < KT_AUX_KEYS; i++) {
        keyout_init(&p);
        p.aux_keys = 1u << i;
        CHECK(keyout_tick(&p, &s, 0, rep) && rep[2] == pc[i] && !rep[3] && !p.started, "K%d PC", i + 1);
        CHECK(!keyout_tick(&p, &s, 999999, rep) && rep[2] == pc[i], "K%d ignores drum duration", i + 1);
        p.aux_keys = 0;
        CHECK(keyout_tick(&p, &s, 1000000, rep) && !rep[2], "K%d PC release", i + 1);
        swout_init(&w);
        w.aux_buttons = controls_buttons(1u << i, &s);
        swout_tick(&w, &s, 0, rep);
        CHECK((rep[0] | rep[1] << 8) == (sw[i] < SWB_UP ? 1 << sw[i] : 0) &&
                  rep[2] == (sw[i] < SWB_UP ? 8 : 2 * (sw[i] - SWB_UP)), "K%d Switch", i + 1);
    }
    swout_init(&w);
    w.aux_buttons = controls_buttons(0x230, &s);
    swout_tick(&w, &s, 1, rep);
    CHECK(rep[0] == (1 << SWB_A) && rep[2] == 1, "up-right + A");
    w.aux_buttons = controls_buttons(0x70, &s);
    swout_tick(&w, &s, 2, rep);
    CHECK(!rep[0] && rep[2] == 2, "up + down cancel without losing right");
    CHECK(!controls_buttons(0xF0, &s), "opposing directions neutral");
    CHECK(settings_set(&s, P_AUX_SW, SWB_NONE) && !controls_buttons(1, &s), "none on Switch");
    keyout_init(&p);
    p.aux_keys = 15;
    s.v[P_AUX_KEY] = 0;
    s.v[P_AUX_KEY + 1] = 0xE1;
    s.v[P_AUX_KEY + 2] = s.v[P_AUX_KEY + 3];
    keyout_tick(&p, &s, 0, rep);
    CHECK(rep[0] == 2 && rep[2] == pc[3] && !rep[3], "shift, disabled and duplicate usages");
    p.aux_keys = 0xFFF;
    for (int i = 0; i < ROLE_COUNT; i++) keyout_hit(&p, &s, i, 1);
    keyout_tick(&p, &s, 1, rep);
    CHECK(rep[0] == 2 && rep[2] == 7 && rep[3] == 9 && rep[4] == 13 && rep[5] == 14 &&
              rep[6] == pc[3] && rep[7] == pc[4], "drums take priority within six ordinary slots");

    settings_defaults(&s);
    CHECK(settings_set(&s, P_AUX_MOD, 1) && settings_set(&s, P_AUX_MOD + 1, 5) &&
          settings_set(&s, P_AUX_MASK, 1 << SWB_R) && !settings_set(&s, P_AUX_MASK, 1 << 14),
          "modifier and Switch masks");
    s.v[P_AUX_KEY] = 0x15; // R
    s.v[P_AUX_KEY + 1] = 0x28; // Enter
    keyout_init(&p);
    p.aux_keys = 3;
    keyout_tick(&p, &s, 0, rep);
    CHECK(rep[0] == 5 && rep[2] == 0x15 && rep[3] == 0x28, "Ctrl+R and Ctrl+Alt+Enter");
    p.aux_keys = 1;
    keyout_tick(&p, &s, 1, rep);
    CHECK(rep[0] == 1 && rep[2] == 0x15 && !rep[3], "shared Ctrl remains");
    p.aux_keys = 0;
    keyout_tick(&p, &s, 2, rep);
    CHECK(!rep[0] && !rep[2], "shortcut released");
    s.v[P_AUX_MOD + 2] = 8;
    p.aux_keys = 7;
    for (int i = 0; i < ROLE_COUNT; i++) keyout_hit(&p, &s, i, 3);
    keyout_tick(&p, &s, 3, rep);
    CHECK(rep[0] == 5 && p.started == 15 && rep[7] == 0x28, "no orphan modifier beyond six keys");
    swout_init(&w);
    w.aux_buttons = controls_buttons(9, &s);
    swout_tick(&w, &s, 0, rep);
    CHECK(rep[0] == 0x30, "L+R and shared R");
    w.aux_buttons = controls_buttons(8, &s);
    swout_tick(&w, &s, 1, rep);
    CHECK(rep[0] == 0x20, "shared R remains");
    w.aux_buttons = controls_buttons(0, &s);
    swout_tick(&w, &s, 2, rep);
    CHECK(!rep[0], "last R released");

    settings_defaults(&s);
    s.v[P_AUX_KEY] = s.v[P_KEY];
    keyout_init(&p);
    p.aux_keys = 1;
    keyout_tick(&p, &s, 0, rep);
    s.v[P_DROP_HELD] = 1;
    CHECK(keyout_hit(&p, &s, 0, 1) == KEY_HELD && !p.pending[0], "manual down blocks drop-mode aliases");
    s.v[P_DROP_HELD] = 0;
    CHECK(keyout_hit(&p, &s, 0, 2) == KEY_QUEUED, "manual down queues same key");
    CHECK(keyout_tick(&p, &s, 1000, rep) && !rep[2] && !p.started, "release manual before drum");
    CHECK(keyout_tick(&p, &s, 2000, rep) && rep[2] == 7 && p.started == 1, "fresh PC edge after manual");
    p.aux_keys = 0;
    keyout_tick(&p, &s, 3000, rep);
    CHECK(rep[2] == 7, "releasing manual does not terminate drum");
    keyout_tick(&p, &s, 17000, rep);
    CHECK(!rep[2], "no stuck PC key");

    swout_init(&w);
    w.aux_buttons = controls_buttons(1u << 10, &s); // K11 = B
    swout_tick(&w, &s, 0, rep);
    s.v[P_DROP_HELD] = 1;
    swout_hit(&w, &s, ROLE_R_FACE, 1);
    swout_hit(&w, &s, ROLE_R_FACE, 2);
    swout_tick(&w, &s, 1000, rep);
    CHECK(rep[0] == 3 && w.pressed_mask == (1u << SWB_Y) && !w.reserved_mask, "B held: use Y once, then drop");
    swout_tick(&w, &s, 26000, rep);
    CHECK(rep[0] == 2, "manual B held beyond Y, no delayed hit");
    s.v[P_DROP_HELD] = 0;
    s.v[P_SW_SPREAD] = 1;
    swout_hit(&w, &s, ROLE_R_FACE, 26001);
    swout_tick(&w, &s, 27000, rep);
    CHECK(!rep[0] && w.pending[ROLE_R_FACE], "queue releases manual B for one report");
    swout_tick(&w, &s, 28000, rep);
    CHECK(rep[0] == 2 && !w.pending[ROLE_R_FACE] && w.pressed_mask == 2, "queue submits a distinct B edge");
    w.aux_buttons = 0;
    swout_tick(&w, &s, 53000, rep);
    CHECK(!rep[0] && !w.aux_sent, "no stuck Switch button");
    swout_init(&w);
    s.v[P_DROP_HELD] = 1;
    w.aux_buttons = controls_buttons(0x30, &s);
    swout_tick(&w, &s, 0, rep);
    swout_hit(&w, &s, ROLE_L_FACE, 1);
    CHECK(!w.reserved_mask, "manual diagonal occupies the whole hat");
    w.aux_buttons = 0;
    swout_hit(&w, &s, ROLE_L_FACE, 2);
    swout_tick(&w, &s, 1000, rep);
    CHECK(rep[2] == 8 && w.reserved_mask, "reserve after manual release, send neutral first");
    swout_tick(&w, &s, 2000, rep);
    CHECK(rep[2] == 2 && !w.reserved_mask, "new direction reaches the next report");
    swout_init(&w);
    s.v[P_SW_TYPE] = SW_TYPE_TATACON;
    w.aux_buttons = controls_buttons(0x210, &s);
    swout_hit(&w, &s, ROLE_L_FACE, 0);
    swout_tick(&w, &s, 1, rep);
    CHECK(rep[0] == 4 && rep[1] == 4 && rep[2] == 0, "tatacon: physical A and up plus fixed LS");
}

static void test_keyout(void) {
    kt_settings_t s = defaults();
    s.v[P_DROP_HELD] = 0;
    keyout_t k;
    keyout_init(&k);
    uint8_t rep[8];
    uint32_t t = 0;
    keyout_hit(&k, &s, ROLE_L_FACE, t);
    int ch = keyout_tick(&k, &s, t, rep);
    CHECK(ch && rep[2] == 0x09, "L-face -> F pressed on the next report");
    int up_at = -1;
    for (int ms = 1; ms < 50; ms++) {
        keyout_tick(&k, &s, t + ms * 1000, rep);
        if (rep[2] == 0 && up_at < 0) up_at = ms;
    }
    CHECK(up_at == (int)s.v[P_KEY_HOLD_MS], "released after key_hold_ms = %d (at %d ms)", (int)s.v[P_KEY_HOLD_MS], up_at);
    // two hits 3 ms apart: two separate press edges
    keyout_init(&k);
    int edges = 0, prev = 0;
    for (int ms = 0; ms < 60; ms++) {
        if (ms == 0 || ms == 3) keyout_hit(&k, &s, ROLE_R_RIM, ms * 1000u);
        keyout_tick(&k, &s, ms * 1000, rep);
        int down = rep[2] == 0x0E;
        if (down && !prev) edges++;
        prev = down;
    }
    CHECK(edges == 2, "two hits 3 ms apart -> %d press edges (want 2)", edges);
    // the key is up for exactly one report between the two presses
    keyout_init(&k);
    int down_at[8] = {0};
    for (int ms = 0; ms < 8; ms++) {
        if (ms == 0 || ms == 3) keyout_hit(&k, &s, ROLE_R_RIM, ms * 1000u);
        keyout_tick(&k, &s, ms * 1000, rep);
        down_at[ms] = rep[2] == 0x0E;
    }
    CHECK(down_at[2] && !down_at[3] && down_at[4], "second hit: key up for one report (ms 2/3/4 = %d%d%d, want 101)",
          down_at[2], down_at[3], down_at[4]);
    // 4 zones at once
    keyout_init(&k);
    for (int r = 0; r < 4; r++) keyout_hit(&k, &s, r, 0);
    keyout_tick(&k, &s, 0, rep);
    int got = 0;
    for (int i = 2; i < 8; i++) got += rep[i] == 0x07 || rep[i] == 0x09 || rep[i] == 0x0D || rep[i] == 0x0E;
    CHECK(got == 4, "4 simultaneous zones -> 4 keys in one report (%d)", got);
    // modifier keys (0xE0..0xE7) go to the modifier byte, not the key array
    kt_settings_t sm = s;
    sm.v[P_KEY + ROLE_L_RIM] = 0xE1;    // left Shift
    sm.v[P_KEY + ROLE_R_RIM] = 0xE4;    // right Ctrl
    keyout_init(&k);
    keyout_hit(&k, &sm, ROLE_L_RIM, 0);
    keyout_hit(&k, &sm, ROLE_R_RIM, 0);
    keyout_hit(&k, &sm, ROLE_L_FACE, 0);
    keyout_tick(&k, &sm, 0, rep);
    CHECK(rep[0] == 0x12 && rep[2] == 0x09 && rep[3] == 0, "Shift + Ctrl as modifier bits 0x%02X, F in the key array (%02X %02X)",
          rep[0], rep[2], rep[3]);
    // two zones set to the same key: every hit is its own press edge (no merged long press)
    kt_settings_t ss = s;
    ss.v[P_KEY + ROLE_R_FACE] = ss.v[P_KEY + ROLE_L_FACE];   // both faces = F
    for (int gap = 0; gap <= 5; gap += 5) {
        keyout_init(&k);
        edges = 0; prev = 0;
        for (int ms = 0; ms < 80; ms++) {
            if (ms == 0) keyout_hit(&k, &ss, ROLE_L_FACE, 0);
            if (ms == gap) keyout_hit(&k, &ss, ROLE_R_FACE, ms * 1000u);
            keyout_tick(&k, &ss, (uint32_t)ms * 1000, rep);
            int down = rep[2] == 0x09;
            if (down && !prev) edges++;
            prev = down;
        }
        CHECK(edges == 2, "both faces on F, hits %d ms apart -> %d press edges (want 2)", gap, edges);
    }
}

static void test_drop_held(void) {
    kt_settings_t s = defaults();
    s.v[P_DROP_HELD] = 1;
    s.v[P_KEY_HOLD_MS] = 15;
    s.v[P_KEY + ROLE_R_FACE] = s.v[P_KEY + ROLE_L_FACE];
    keyout_t k;
    swout_t w;
    uint8_t rep[8];
    const uint32_t t = UINT32_MAX - 8000u;  // both press deadlines wrap

    // Simultaneous aliases and a second hit just before expiry must not leak into a later report.
    keyout_init(&k);
    keyout_hit(&k, &s, ROLE_L_FACE, t);
    keyout_hit(&k, &s, ROLE_R_FACE, t);
    keyout_tick(&k, &s, t, rep);
    CHECK(rep[2] == 0x09 && rep[3] == 0 && !k.pending[ROLE_R_FACE], "duplicate F in one report is discarded");
    keyout_hit(&k, &s, ROLE_R_FACE, t + 11000);
    keyout_hit(&k, &s, ROLE_R_RIM, t + 11000);
    keyout_tick(&k, &s, t + 11000, rep);
    CHECK(rep[2] == 0x09 && rep[3] == 0x0E && !k.pending[ROLE_R_FACE], "F stays down while K is independent");
    keyout_hit(&k, &s, ROLE_L_FACE, t + 14999);
    keyout_tick(&k, &s, t + 16000, rep);
    CHECK(rep[2] == 0x0E && !k.pending[ROLE_L_FACE], "hit before deadline discarded even with a late USB poll");
    keyout_tick(&k, &s, t + 27000, rep);
    CHECK(!rep[2], "no delayed press or extended hold");

    keyout_init(&k);
    keyout_hit(&k, &s, ROLE_L_FACE, t);
    keyout_tick(&k, &s, t, rep);
    keyout_hit(&k, &s, ROLE_R_FACE, t + 15000);
    keyout_tick(&k, &s, t + 15000, rep);
    CHECK(!rep[2], "one release report at the keyboard deadline");
    keyout_tick(&k, &s, t + 16000, rep);
    CHECK(rep[2] == 0x09, "key hit at the deadline is accepted");

    s.v[P_SW_HOLD_MS] = 25;
    s.v[P_SW_SPREAD] = 2;
    const uint32_t b = 1u << SWB_B, y = 1u << SWB_Y;
    swout_init(&w);
    swout_hit(&w, &s, ROLE_R_FACE, t);
    swout_tick(&w, &s, t, rep);
    CHECK(w.pressed_mask == b, "Switch starts on B");
    swout_hit(&w, &s, ROLE_R_FACE, t + 11000);
    swout_tick(&w, &s, t + 11000, rep);
    CHECK(w.pressed_mask == (b | y), "Switch uses the free alternate Y");
    swout_hit(&w, &s, ROLE_R_FACE, t + 22000);
    swout_tick(&w, &s, t + 22000, rep);
    CHECK(w.pressed_mask == (b | y) && !w.pending[ROLE_R_FACE] && !w.reserved_mask,
          "all buttons busy: no early release, no queued hit");
    swout_hit(&w, &s, ROLE_R_FACE, t + 24999);
    swout_tick(&w, &s, t + 26000, rep);
    swout_tick(&w, &s, t + 27000, rep);
    CHECK(w.pressed_mask == y, "a late poll cannot revive a discarded Switch hit");
    swout_hit(&w, &s, ROLE_R_FACE, t + 30000);
    swout_tick(&w, &s, t + 30000, rep);
    CHECK(w.pressed_mask == (b | y), "recently released B can be reused when Y is held");
    swout_tick(&w, &s, t + 36000, rep);
    CHECK(w.pressed_mask == b, "Y release deadline did not change");

    // The D-pad is a single field. Reservations in one report must respect it too.
    s.v[P_SWBTN + 4 * ROLE_L_FACE + 1] = SWB_LS;
    swout_init(&w);
    swout_hit(&w, &s, ROLE_L_RIM, 0);
    swout_hit(&w, &s, ROLE_L_FACE, 0);
    swout_tick(&w, &s, 0, rep);
    CHECK(rep[2] == 6 && rep[1] == (1u << (SWB_LS - 8)), "simultaneous LEFT and RIGHT use LEFT and LS");
    swout_hit(&w, &s, ROLE_L_FACE, 10000);
    swout_tick(&w, &s, 25000, rep);
    swout_tick(&w, &s, 26000, rep);
    CHECK(!w.pressed_mask && !w.reserved_mask, "no delayed direction after hat and LS were busy");

    swout_init(&w);
    s.v[P_SW_SPREAD] = 1;
    swout_hit(&w, &s, ROLE_L_RIM, 0);
    swout_tick(&w, &s, 0, rep);
    swout_hit(&w, &s, ROLE_L_FACE, 25000);
    swout_tick(&w, &s, 24999, rep);
    CHECK(rep[2] == 6 && w.pressed_mask == (1u << SWB_LEFT), "a late hat reservation cannot cancel LEFT");
    swout_tick(&w, &s, 26000, rep);
    CHECK(rep[2] == 2 && w.pressed_mask == (1u << SWB_RIGHT), "RIGHT replaces expired LEFT");

    swout_init(&w);
    s.v[P_SW_SPREAD] = 2;
    s.v[P_SWBTN] = s.v[P_SWBTN + 4] = SWB_A;
    s.v[P_SWBTN + 1] = s.v[P_SWBTN + 5] = SWB_NONE;
    swout_hit(&w, &s, ROLE_L_RIM, 0);
    swout_hit(&w, &s, ROLE_L_FACE, 0);
    swout_tick(&w, &s, 0, rep);
    CHECK(w.pressed_mask == (1u << SWB_A), "two aliases claim A only once");
    swout_tick(&w, &s, 25000, rep);
    swout_tick(&w, &s, 50000, rep);
    CHECK(!w.pressed_mask && !w.pending[ROLE_L_FACE], "no delayed shared press");

    s.v[P_SW_TYPE] = SW_TYPE_TATACON;
    const uint32_t rs = 1u << SWB_RS;
    s.v[P_SW_SPREAD] = 4;
    swout_init(&w);
    swout_hit(&w, &s, ROLE_R_FACE, t);
    swout_tick(&w, &s, t, rep);
    swout_hit(&w, &s, ROLE_R_FACE, t + 12000);
    swout_tick(&w, &s, t + 12000, rep);
    CHECK(w.pressed_mask == rs && !w.reserved_mask && !w.pending[ROLE_R_FACE], "tatacon never uses alternates");
    swout_hit(&w, &s, ROLE_R_FACE, t + 25000);
    swout_tick(&w, &s, t + 25000, rep);
    CHECK(!w.pressed_mask, "tatacon sends a release before reusing RS");
    swout_tick(&w, &s, t + 26000, rep);
    CHECK(w.pressed_mask == rs && !w.reserved_mask, "tatacon accepts a hit at expiry");

    // The USB loop samples the clock before draining the other core's queue. A hit at
    // the deadline can arrive just after that sample. It still needs its own up report.
    swout_hit(&w, &s, ROLE_R_FACE, t + 51000);
    swout_tick(&w, &s, t + 50999, rep);
    CHECK(w.pressed_mask == rs && w.reserved_mask == rs, "slightly older poll timestamp cannot extend the press");
    swout_tick(&w, &s, t + 52000, rep);
    CHECK(!w.pressed_mask, "release after the hit overtakes the poll timestamp");
    swout_tick(&w, &s, t + 53000, rep);
    CHECK(w.pressed_mask == rs && !w.reserved_mask, "retry at the next poll after the release");
}

static void test_swout(void) {
    kt_settings_t s = defaults();
    s.v[P_DROP_HELD] = 0;
    swout_t w;
    uint8_t rep[8];
    // Each zone rotates to the second default after the first has released but is still resting.
    const int first[] = {SWB_LEFT, SWB_RIGHT, SWB_B, SWB_A};
    const int second[] = {SWB_UP, SWB_DOWN, SWB_Y, SWB_X};
    for (int r = 0; r < ROLE_COUNT; r++) {
        swout_init(&w);
        swout_hit(&w, &s, r, 0);
        swout_tick(&w, &s, 0, rep);
        CHECK(w.pressed_mask == (1u << first[r]), "zone %d: first button", r);
        swout_tick(&w, &s, 25000, rep);
        swout_hit(&w, &s, r, 30000);
        swout_tick(&w, &s, 30000, rep);
        CHECK(w.pressed_mask == (1u << second[r]), "zone %d: roll alternate", r);
    }
    // Keep testing saved mappings from 1.3.x and 1.4.x.
    s.v[P_SWBTN + 1] = SWB_ZL;
    s.v[P_SWBTN + 4 * ROLE_L_FACE + 1] = SWB_LS;
    s.v[P_SWBTN + 4 * ROLE_R_FACE + 1] = SWB_RS;
    s.v[P_SWBTN + 4 * ROLE_R_FACE + 2] = SWB_Y;
    s.v[P_SW_SPREAD] = 3;     // three buttons per zone and a 2-frame hold (the defaults are 2 and 25 ms, below)
    s.v[P_SW_HOLD_MS] = 34;
    swout_init(&w);
    swout_hit(&w, &s, ROLE_L_RIM, 0);
    swout_tick(&w, &s, 0, rep);
    CHECK((rep[0] | rep[1] << 8) == 0 && rep[2] == 6 && rep[3] == 0x80,
          "L-rim -> hat LEFT, no buttons, sticks centred");
    swout_hit(&w, &s, ROLE_L_RIM, 5000);
    swout_tick(&w, &s, 5000, rep);
    CHECK((rep[0] | rep[1] << 8) == (1 << SWB_ZL) && rep[2] == 6, "second L-rim hit during hold -> ZL added");
    swout_hit(&w, &s, ROLE_L_RIM, 10000);
    swout_tick(&w, &s, 10000, rep);
    CHECK((rep[0] | rep[1] << 8) == ((1 << SWB_ZL) | (1 << SWB_L)) && rep[2] == 6, "third -> L added (%04X)",
          rep[0] | (rep[1] << 8));
    // roll faster than the spread: count press edges per zone over a 25 Hz x 4 s roll at 1 ms ticks
    swout_init(&w);
    uint32_t prevmask = 0;
    int edges = 0;
    for (int ms = 0; ms < 4000; ms++) {
        if (ms % 40 == 0) swout_hit(&w, &s, ROLE_R_FACE, ms * 1000u);
        swout_tick(&w, &s, (uint32_t)ms * 1000, rep);
        uint32_t m = rep[0] | rep[1] << 8;
        edges += __builtin_popcount(m & ~prevmask);
        prevmask = m;
    }
    CHECK(edges == 100, "R-face roll 25 Hz for 4 s -> %d press edges (want 100)", edges);
    // hat conflict: L-rim's 1st button is LEFT and L-face's 1st button is RIGHT; while LEFT is held, L-face skips
    // RIGHT and falls back to LS
    swout_init(&w);
    swout_hit(&w, &s, ROLE_L_RIM, 0); swout_tick(&w, &s, 0, rep);          // LEFT
    swout_hit(&w, &s, ROLE_L_FACE, 1000); swout_tick(&w, &s, 1000, rep);      // RIGHT blocked -> LS
    CHECK(rep[2] == 6 && ((rep[0] | rep[1] << 8) & (1u << SWB_LS)) != 0,
          "hat stays LEFT and L-face uses LS while LEFT is held (hat %d, mask 0x%04X)", rep[2], rep[0] | (rep[1] << 8));

    // A game reading at 60 fps must see every release as well as every press: a button is used again only
    // after it has been up for sw_hold_ms (34 ms = 2 frames, or the default 25 ms > 1 frame); at normal tempo the
    // zone's first button is used.
    static const struct { int interval_ms; } rolls[] = {{40}, {45}, {50}, {60}, {125}};
    for (size_t k = 0; k < 2 * sizeof(rolls) / sizeof(rolls[0]); k++) {
        if (k == sizeof(rolls) / sizeof(rolls[0])) { s = defaults(); s.v[P_DROP_HELD] = 0; }
        int iv = rolls[k % (sizeof(rolls) / sizeof(rolls[0]))].interval_ms, hits = 0, min_up = 1 << 30, primary = 0;
        int released_at[20];
        for (int b = 0; b < 20; b++) released_at[b] = -1;
        swout_init(&w);
        prevmask = 0;
        edges = 0;
        for (int ms = 0; ms < 3000; ms++) {
            if (ms % iv == 0) { swout_hit(&w, &s, ROLE_R_FACE, ms * 1000u); hits++; }
            swout_tick(&w, &s, (uint32_t)ms * 1000, rep);
            uint32_t m = rep[0] | rep[1] << 8;
            for (int b = 0; b < 16; b++) {
                uint32_t bit = 1u << b;
                if ((m & bit) && !(prevmask & bit)) {
                    edges++;
                    if (b == SWB_B) primary++;
                    if (released_at[b] >= 0 && ms - released_at[b] < min_up) min_up = ms - released_at[b];
                }
                if (!(m & bit) && (prevmask & bit)) released_at[b] = ms;
            }
            prevmask = m;
        }
        int hold = (int)s.v[P_SW_HOLD_MS];
        CHECK(edges == hits, "R-face roll every %d ms -> %d press edges (want %d)", iv, edges, hits);
        CHECK(min_up >= hold, "R-face roll every %d ms: shortest release %d ms (want >= %d)", iv, min_up, hold);
        if (iv >= 2 * hold) CHECK(primary == hits, "roll every %d ms: %d of %d presses on the first button", iv, primary, hits);
    }
    // faster than the zone's buttons can rest: no hit is lost (releases shorter than sw_hold_ms are unavoidable)
    swout_init(&w);
    prevmask = 0;
    edges = 0;
    for (int ms = 0; ms < 2000; ms++) {
        if (ms % 20 == 0) swout_hit(&w, &s, ROLE_R_FACE, ms * 1000u);
        swout_tick(&w, &s, (uint32_t)ms * 1000, rep);
        uint32_t m = rep[0] | rep[1] << 8;
        edges += __builtin_popcount(m & ~prevmask);
        prevmask = m;
    }
    CHECK(edges == 100, "R-face roll 50 Hz for 2 s -> %d press edges (want 100)", edges);

    // 71.6-min uint32_t wrap: a button idle for > hold_us must clear used_mask so it is chosen again after wrap
    swout_init(&w);
    swout_hit(&w, &s, ROLE_L_RIM, 1000u);
    swout_tick(&w, &s, 1000u, rep);
    CHECK((rep[0] | rep[1] << 8) == 0 && rep[2] == 6, "wrap prep: first hit uses LEFT");
    swout_tick(&w, &s, 1000u + 30000u, rep);   // released at 31000 us
    swout_tick(&w, &s, 1000u + 60000u, rep);   // idle > sw_hold_ms -> used_mask cleared
    swout_hit(&w, &s, ROLE_L_RIM, 31000u + 5000u);
    swout_tick(&w, &s, 31000u + 5000u, rep);   // simulates 71.6 min wrap back near released_at
    CHECK((rep[0] | rep[1] << 8) == 0 && rep[2] == 6, "after 71.6 min wrap: idle first button LEFT is still chosen");

    // All slots SWB_NONE: pending must be discarded rather than accumulating forever
    kt_settings_t none_s = s;
    for (int i = 0; i < 4; i++) none_s.v[P_SWBTN + i] = SWB_NONE;
    swout_init(&w);
    swout_hit(&w, &none_s, ROLE_L_RIM, 1000u);
    swout_tick(&w, &none_s, 1000u, rep);
    CHECK(w.pending[ROLE_L_RIM] == 0, "zone with all SWB_NONE slots discards pending hits");

    // Two zones sharing a button must produce two distinct report edges.
    kt_settings_t shared = s;
    shared.v[P_SW_TYPE] = SW_TYPE_HORIPAD;
    shared.v[P_SW_SPREAD] = 1;
    shared.v[P_SW_HOLD_MS] = 20;
    shared.v[P_SWBTN] = shared.v[P_SWBTN + 4] = SWB_A;
    swout_init(&w);
    swout_hit(&w, &shared, ROLE_L_RIM, 0);
    swout_hit(&w, &shared, ROLE_L_FACE, 0);
    int shared_edges = 0, last_down = 0;
    for (int ms = 0; ms <= 80; ms++) {
        swout_tick(&w, &shared, ms * 1000u, rep);
        int down = !!(rep[0] & (1u << SWB_A));
        if (ms == 19 || ms == 20 || ms == 39 || ms == 40)
            CHECK(down == (ms == 19 || ms == 40), "shared button hold and release at %d ms", ms);
        shared_edges += down && !last_down;
        last_down = down;
    }
    CHECK(shared_edges == 2 && !last_down, "shared Switch button: two presses and final release");

    // Tatacon mode (SW_TYPE_TATACON): fixed ZL / LS / RS / ZR regardless of sw_spread or P_SWBTN
    kt_settings_t ts = defaults();
    ts.v[P_DROP_HELD] = 0;
    ts.v[P_SW_TYPE] = SW_TYPE_TATACON;
    ts.v[P_SW_SPREAD] = 4;
    for (int i = 0; i < 16; i++) ts.v[P_SWBTN + i] = SWB_NONE;
    ts.v[P_SWBTN + 0] = SWB_A;   // must be ignored in Tatacon mode
    static const uint8_t tata_btn[ROLE_COUNT] = {SWB_ZL, SWB_LS, SWB_RS, SWB_ZR};
    for (int r = 0; r < ROLE_COUNT; r++) {
        swout_init(&w);
        swout_hit(&w, &ts, r, 1000u);
        swout_tick(&w, &ts, 1000u, rep);
        uint32_t m = rep[0] | (rep[1] << 8);
        CHECK(m == (1u << tata_btn[r]) && rep[2] == SW_HAT_NEUTRAL && rep[3] == 0x80 && rep[4] == 0x80 &&
                  rep[5] == 0x80 && rep[6] == 0x80,
              "tatacon role %d -> fixed button %u (mask 0x%04X)", r, tata_btn[r], (unsigned)m);
        int up_at = -1;
        for (int ms = 1; ms < 50; ms++) {
            swout_tick(&w, &ts, 1000u + (uint32_t)ms * 1000u, rep);
            if ((rep[0] | (rep[1] << 8)) == 0 && up_at < 0) up_at = ms;
        }
        CHECK(up_at == (int)ts.v[P_SW_HOLD_MS], "tatacon role %d released after sw_hold_ms = %d (at %d ms)", r,
              (int)ts.v[P_SW_HOLD_MS], up_at);
    }
    // Tatacon fast rolls: 25 Hz L-rim and 50 Hz R-face never use alternate buttons and keep every press edge
    static const struct { int role, iv, n; uint8_t btn; } tata_rolls[] = {
        {ROLE_L_RIM, 40, 2000, SWB_ZL},
        {ROLE_R_FACE, 20, 2000, SWB_RS},
    };
    for (size_t k = 0; k < sizeof(tata_rolls) / sizeof(tata_rolls[0]); k++) {
        int role = tata_rolls[k].role, iv = tata_rolls[k].iv, dur = tata_rolls[k].n;
        uint32_t want_mask = 1u << tata_rolls[k].btn;
        swout_init(&w);
        prevmask = 0;
        edges = 0;
        int other_btn = 0, bad_hat = 0;
        for (int ms = 0; ms < dur; ms++) {
            if (ms % iv == 0) swout_hit(&w, &ts, role, ms * 1000u);
            swout_tick(&w, &ts, (uint32_t)ms * 1000u, rep);
            uint32_t m = rep[0] | (rep[1] << 8);
            if (m & ~want_mask) other_btn++;
            if (rep[2] != SW_HAT_NEUTRAL) bad_hat++;
            if ((m & want_mask) && !(prevmask & want_mask)) edges++;
            prevmask = m;
        }
        int want_hits = dur / iv;
        CHECK(edges == want_hits && other_btn == 0 && bad_hat == 0,
              "tatacon roll role %d every %d ms -> %d edges (want %d), other %d, hat %d",
              role, iv, edges, want_hits, other_btn, bad_hat);
    }
}

// ------------------------------------------------------------------ protocol
static kt_settings_t g_ps;
static int g_changed, g_saved, g_mon;
static void cb_changed(void) { g_changed++; }
static int cb_save(void) { g_saved++; return 0; }
static void cb_mon(int on) { g_mon = on; }

static void test_proto(void) {
    settings_defaults(&g_ps);
    proto_ctx_t ctx = {.settings = &g_ps, .settings_changed = cb_changed, .save = cb_save, .monitor = cb_mon,
                       .running_mode = 0, .fw_version = {0, 1, 0}};
    uint8_t in[64] = {0}, out[64];
    int after;
    in[0] = CMD_INFO; in[1] = 5;
    CHECK(proto_handle(&ctx, in, 64, out, &after) && out[0] == 0x81 && out[1] == 5 && out[2] == ST_OK &&
              out[3] == 'K' && out[4] == 'T' && (out[11] | out[12] << 8) == P_COUNT,
          "INFO");
    in[0] = CMD_SET; in[2] = P_CH_THRESHOLD + 1; in[3] = 0x2C; in[4] = 0x01; in[5] = 0; in[6] = 0;   // 300
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[2] == ST_OK && g_ps.v[P_CH_THRESHOLD + 1] == 300 && g_changed == 1, "SET in range applied live");
    in[3] = 0xFF; in[4] = 0xFF; in[5] = 0; in[6] = 0;   // 65535: out of range
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[2] == ST_BAD_ARG && g_ps.v[P_CH_THRESHOLD + 1] == 300, "SET out of range refused");
    in[0] = CMD_GET; in[2] = P_CH_THRESHOLD; in[3] = 4;
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[2] == ST_OK && out[3] == P_CH_THRESHOLD && out[4] == 4 && (out[9] | out[10] << 8) == 300, "GET");
    in[0] = CMD_GET; in[2] = P_COUNT - 13; in[3] = 14;   // one past the last parameter
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[2] == ST_BAD_ARG, "GET past the end refused");
    in[0] = CMD_PARAM_INFO; in[2] = P_REFRACTORY_MS;
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[2] == ST_OK && strcmp((char *)out + 16, "refractory_ms") == 0, "PARAM_INFO name");
    g_ps.v[P_MODE] = 1;
    in[0] = CMD_DEFAULTS;
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(g_ps.v[P_CH_THRESHOLD + 1] == PARAM_INFO[P_CH_THRESHOLD + 1].def && g_ps.v[P_MODE] == 1, "DEFAULTS keeps the mode");
    in[0] = CMD_SAVE;
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[2] == ST_OK && g_saved == 1, "SAVE");
    in[0] = CMD_MONITOR; in[2] = 1;
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(g_mon == 1, "MONITOR on");
    in[0] = CMD_BOOTLOADER;
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(after == CMD_BOOTLOADER && out[2] == ST_OK, "BOOTLOADER deferred until the response is sent");
    in[0] = 0x55;
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[2] == ST_BAD_CMD, "unknown command");
    in[0] = 0x40; in[1] = 9;
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[0] == 0xFF && out[1] == 9 && out[2] == ST_BAD_CMD, "unknown command 0x40 does not spoof EVT_LEVELS");
    uint16_t lv[KT_NCH] = {10, 20, 30, 40}, base[KT_NCH] = {2048, 1990, 2105, 4095};
    proto_levels(out, 0x01020304u, lv, 7, 0x09, base, 200, 3, 0x801);
    CHECK(out[25] == 3 && out[26] == 1 && out[27] == 8, "LEVELS pending count, K1 and K12 down");
    CHECK(out[0] == EVT_LEVELS && out[2] == 0x04 && out[5] == 0x01 && (out[8] | out[9] << 8) == 20 && out[14] == 7 &&
              out[15] == 0x09 && (out[16] | out[17] << 8) == 2048 && (out[18] | out[19] << 8) == 1990 &&
              (out[22] | out[23] << 8) == 4095 && out[24] == 200,
          "LEVELS: levels, dropped, saturation, baselines [16..23], monitor drops [24]");
    in[0] = CMD_INFO;
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[5] == 3, "INFO protocol version 3 (%d)", out[5]);
    det_event_t e = {.t_us = 123456, .peak = 789, .ch = 2, .role = 2, .flags = DET_ACCEPTED};
    e.delay_us = 345;
    monitor_hit_t h = {.event = e, .result = KEY_HELD, .decided_us = 100};
    proto_hit(out, &h, 357);
    CHECK(out[13] == KEY_HELD && out[14] == 0 && out[16] == 0 && out[20] == 1 && out[21] == 1,
          "held hit carries the output result and age separately from the original sensor flags");
    CHECK(out[0] == EVT_HIT && out[6] == 2 && out[8] == DET_ACCEPTED && (out[9] | out[10] << 8) == 789 &&
              (out[11] | out[12] << 8) == 345, "HIT event");
}

// ------------------------------------------------------------------ output monitor
static void test_monitor(void) {
    kt_settings_t s = defaults();
    keyout_t k;
    uint8_t report[8];
    const uint32_t t = UINT32_MAX - 500;
    det_event_t e = {.ch = 1, .role = ROLE_L_FACE, .flags = DET_ACCEPTED};
    monitor_hit_t h;
    for (int drop = 0; drop <= 1; drop++) {
        monitor_t m = {0};
        keyout_init(&k);
        s.v[P_DROP_HELD] = drop;
        key_result_t result = keyout_hit(&k, &s, e.role, t);
        monitor_add(&m, &e, t, result, &k);
        CHECK(!monitor_take(&m, &h), "wait for the USB submission");
        keyout_tick(&k, &s, t, report);
        monitor_submitted(&m, k.started, &s, t + 520);
        CHECK(monitor_take(&m, &h) && h.result == KEY_DIRECT && h.key == 9 && h.wait_us == 520,
              "F submitted across timestamp wrap");
        result = keyout_hit(&k, &s, e.role, t + 12000);
        monitor_add(&m, &e, t + 12000, result, &k);
        keyout_tick(&k, &s, t + 12000, report);
        monitor_submitted(&m, k.started, &s, t + 12001);
        if (drop) {
            CHECK(monitor_take(&m, &h) && h.result == KEY_HELD && !h.wait_us && !h.key &&
                  h.event.flags == DET_ACCEPTED, "12 ms: accepted by sensor but discarded during hold");
        } else {
            CHECK(!monitor_take(&m, &h), "12 ms: queued press is not reported on key-up");
            keyout_tick(&k, &s, t + 13000, report);
            monitor_submitted(&m, k.started, &s, t + 13015);
            CHECK(monitor_take(&m, &h) && h.result == KEY_QUEUED && h.wait_us == 1015 && h.key == 9,
                  "queued report has independent output timing");
        }
        CHECK(!m.count && !m.dropped, "no duplicate monitor events");
    }
    monitor_t m = {0};
    keyout_init(&k);
    s.v[P_DROP_HELD] = 0;
    for (int i = 0; i < 8; i++) keyout_hit(&k, &s, e.role, i);
    key_result_t full = keyout_hit(&k, &s, e.role, 9);
    monitor_add(&m, &e, 9, full, &k);
    CHECK(monitor_take(&m, &h) && h.result == KEY_QUEUE_FULL && !m.dropped, "output full is not monitor loss");
    monitor_add(&m, &e, 10, KEY_QUEUED, &k);
    for (int i = 0; i < 7; i++) monitor_submitted(&m, 1u << e.role, &s, 11 + i);
    CHECK(!monitor_take(&m, &h), "unmonitored earlier presses do not steal a later hit");
    monitor_offline(&m);
    CHECK(monitor_take(&m, &h) && h.result == KEY_OFFLINE, "suspend cancels unsubmitted presses");
    e.flags = DET_REJ_XTALK;
    for (int i = 0; i < 300; i++) monitor_add(&m, &e, i, KEY_NO_OUTPUT, &k);
    CHECK(m.count == 16 && m.dropped == 255 && k.pending[1] == 8, "saturated monitor has no effect on play");
    CHECK(monitor_take(&m, &h) && h.result == KEY_NO_OUTPUT && h.event.flags == DET_REJ_XTALK,
          "sensor rejection has no keyboard result");
}

// ------------------------------------------------------------------ defaults per board revision
static void test_board_defaults(void) {
    kt_settings_t s;
    settings_defaults(&s);   // rev 0.3, the default board
    int same = 1;
    for (int i = 0; i < P_COUNT; i++) same &= s.v[i] == PARAM_INFO[i].def;
    CHECK(same, "rev 0.3: every default is PARAM_INFO's");

    params_set_board_rev(KT_BOARD_REV10);
    settings_defaults(&s);
    int thr = 0, others = 1;
    for (int i = 0; i < P_COUNT; i++) {
        if (i >= P_CH_THRESHOLD && i < P_CH_THRESHOLD + KT_NCH) thr += s.v[i] == 77;
        else others &= s.v[i] == PARAM_INFO[i].def;
    }
    CHECK(thr == KT_NCH && others, "rev 1.0: thresholds 77, every other default as on rev 0.3");
    s.v[P_CH_THRESHOLD + 2] = 99999;
    settings_sanitize(&s);
    CHECK(s.v[P_CH_THRESHOLD + 2] == 77, "rev 1.0: an out-of-range threshold falls back to the rev 1.0 default");

    kt_settings_t ps = s;
    ps.v[P_CH_THRESHOLD + 1] = 300;
    ps.v[P_MODE] = 1;
    proto_ctx_t ctx = {.settings = &ps, .board_rev = KT_BOARD_REV10, .chip_rev = 4};
    uint8_t in[64] = {0}, out[64];
    int after;
    in[0] = CMD_INFO;
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[2] == ST_OK && out[15] == KT_BOARD_REV10, "rev 1.0: INFO reports board revision 3");
    CHECK(out[26] == 5, "INFO reports chip revision separately from board revision");
    in[0] = CMD_PARAM_INFO; in[2] = P_CH_THRESHOLD + 1;
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[2] == ST_OK && (out[12] | out[13] << 8) == 77, "rev 1.0: PARAM_INFO gives the default 77");
    in[0] = CMD_DEFAULTS;
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(ps.v[P_CH_THRESHOLD + 1] == 77 && ps.v[P_MODE] == 1, "rev 1.0: DEFAULTS restores 77 (mode kept)");

    params_set_board_rev(KT_BOARD_REV03);
    in[0] = CMD_PARAM_INFO; in[2] = P_CH_THRESHOLD + 1;
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[2] == ST_OK && (out[12] | out[13] << 8) == 175, "rev 0.3: PARAM_INFO gives the default 175");
}

// ------------------------------------------------------------------ baseline for the monitor
static void test_baseline(void) {
    kt_settings_t s = defaults();
    static detector_t d;
    det_init(&d, &s, 2048);
    det_settle(&d, 100);
    uint16_t x[KT_NCH] = {2048, 1900, 2210, 1000}, ev_b[KT_NCH];
    det_event_t ev[KT_NCH];
    for (int i = 0; i < 200; i++) det_process(&d, x, ev);
    det_baseline(&d, ev_b);
    CHECK(ev_b[0] == 2048 && ev_b[1] == 1900 && ev_b[2] == 2210 && ev_b[3] == 1000,
          "baseline follows a steady input (%u %u %u %u)", ev_b[0], ev_b[1], ev_b[2], ev_b[3]);
    d.base_q8[0] = (2000u << 8) + 200;   // 2000.78 counts -> rounded
    det_baseline(&d, ev_b);
    CHECK(ev_b[0] == 2001, "baseline rounded to counts (%u)", ev_b[0]);
}

static void test_hitq(void) {
    static hitq_t q;
    hitq_init(&q);
    det_event_t e = {0}, o;
    for (unsigned i = 0; i < HITQ_SIZE + 5; i++) { e.t_us = i; hitq_push(&q, &e, i * 500u); }
    CHECK(q.dropped == 5, "queue full -> drops counted (%u)", (unsigned)q.dropped);
    unsigned n = 0, ok = 1;
    uint32_t decided_us;
    while (hitq_pop(&q, &o, &decided_us)) { ok &= o.t_us == n && decided_us == n * 500u; n++; }
    CHECK(n == HITQ_SIZE && ok, "FIFO order kept");
}

// ------------------------------------------------------------------ waveform recorder
static capture_t g_capbuf;
static uint16_t g_recbuf[20000][KT_NCH];
static uint8_t g_img[CAP_SIZE];

static unsigned rd16(const uint8_t *p) { return p[0] | p[1] << 8; }

// the whole recording image, read the way the protocol does (CAP_CHUNK bytes at a time)
static int read_image(const capture_t *c) {
    memset(g_img, 0xEE, sizeof(g_img));
    uint32_t off = 0;
    while (off < CAP_SIZE) {
        uint32_t n = capture_read(c, off, g_img + off, CAP_CHUNK);
        if (!n) return 0;
        off += n;
    }
    return off == CAP_SIZE;
}

static void cap_run(const scene_t *sc, double duration) {
    kt_settings_t s = defaults();
    for (int c = 0; c < KT_NCH; c++) s.v[P_CH_THRESHOLD + c] = 100;   // the scenes below are sized for threshold 100
    evlist_t ev;
    g_cap = &g_capbuf;
    g_rec = g_recbuf;
    run(sc, &s, duration, &ev);
    g_cap = NULL;
    g_rec = NULL;
    g_gap_at = -1;
}

static void test_capture(void) {
    capture_t *c = &g_capbuf;
    capture_init(c);
    CHECK(capture_status(c).state == CAP_IDLE && !capture_ready(c), "idle after init");

    // one hit on CH1 with crosstalk; armed with 250 frames (16 ms) before the trigger
    scene_t sc = {.noise = 4, .seed = 41};
    add_hit(&sc, 0.100, 1, 900, 0.30, 0.20);
    capture_request(c, CAP_OP_ARM, 250, 0x0F, DET_ACCEPTED | DET_REJ_XTALK);
    CHECK(capture_status(c).state == CAP_FILLING && !capture_ready(c), "a request not yet picked up shows as armed");
    cap_run(&sc, 0.4);
    capture_status_t st = capture_status(c);
    CHECK(st.state == CAP_DONE && capture_ready(c) && st.flags == 0, "complete after the hit (state %d flags %d)", st.state, st.flags);
    CHECK(read_image(c), "image read in %u-byte chunks", CAP_CHUNK);
    CHECK(capture_read(c, CAP_SIZE, g_img, 10) == 0 && capture_read(c, CAP_SIZE - 3, g_img + CAP_SIZE - 3, 10) == 3,
          "reads stop at the end of the image");
    const uint8_t *h = g_img;
    unsigned trig = rd16(h + 8);
    CHECK(h[0] == CAP_FORMAT && rd16(h + 2) == CAP_FRAMES && rd16(h + 4) == DET_FRAME_US && rd16(h + 6) == CAP_TRACE_DIV &&
              rd16(h + 40) == 250, "header: format, frames, frame time, trace step, pre");
    CHECK(h[10] == 1 && h[11] == DET_ACCEPTED && rd16(h + 12) > 400 && rd16(h + 14) > 0, "trigger = the accepted CH1 hit (ch %d flags %d peak %u)",
          h[10], h[11], rd16(h + 12));
    CHECK(trig >= 250 && trig < 250 + CAP_TRACE_DIV, "trigger index %u: 250 frames before it, window ends on a trace step", trig);
    CHECK(rd16(h + 20 + 2) == 100 && rd16(h + 28 + 2) == 100 && h[36 + 1] == 1, "header: gain, threshold, role of CH1");
    // where the window lies in the run: c->end_count frames recorded since arm, the window is the last CAP_FRAMES
    uint32_t start = c->end_count - CAP_FRAMES;
    CHECK(start % CAP_TRACE_DIV == 0, "window starts on a trace step (%u)", (unsigned)start);
    CHECK((start + trig) * DET_FRAME_US == g_capbuf.trig.t_us, "trigger index = the hit's first threshold crossing (%u vs %u us)",
          (unsigned)((start + trig) * DET_FRAME_US), (unsigned)g_capbuf.trig.t_us);
    int same = 1;
    for (uint32_t j = 0; j < CAP_FRAMES; j++)
        for (int ch = 0; ch < KT_NCH; ch++)
            if (rd16(g_img + CAP_OFF_SAMPLES + 2 * (KT_NCH * j + ch)) != g_recbuf[start + j][ch]) same = 0;
    CHECK(same, "samples = the frames the detector saw, oldest first");
    // events: the trigger hit is in the list at its index
    int nev = h[16], found = 0;
    for (int i = 0; i < nev; i++) {
        const uint8_t *e = g_img + CAP_OFF_EVENTS + CAP_EVT_SIZE * i;
        if (rd16(e) == trig && e[2] == 1 && e[3] == DET_ACCEPTED && e[7] == 1) found = 1;
    }
    CHECK(nev >= 1 && nev <= CAP_EVENTS && found, "event list holds the trigger hit (%d events)", nev);
    // trace: baseline ~2048; CH1's threshold is the static one before the hit, raised after it; refractory after it
    unsigned tb = trig / CAP_TRACE_DIV;
    CHECK(abs((int)rd16(g_img + CAP_OFF_BASE + 2 * (KT_NCH * 2 + 1)) - 2048) <= 3, "trace baseline");
    CHECK(rd16(g_img + CAP_OFF_THR + 2 * (KT_NCH * 2 + 1)) == 100, "threshold before the hit = static (%u)",
          rd16(g_img + CAP_OFF_THR + 2 * (KT_NCH * 2 + 1)));
    unsigned after = rd16(g_img + CAP_OFF_THR + 2 * (KT_NCH * (tb + 3) + 1));
    CHECK(after > 300, "threshold 3 ms after the hit raised (%u)", after);
    CHECK(!(g_img[CAP_OFF_REFR + 2] & 0x02) && (g_img[CAP_OFF_REFR + tb + 3] & 0x02) && !(g_img[CAP_OFF_REFR + tb + 3] & 0x01),
          "refractory mask: CH1 only, only after its hit");
    CHECK(!(g_img[CAP_OFF_REFR + tb + 40] & 0x02), "refractory over 40 ms after the hit (15 ms setting)");

    // frozen until the next request; re-arming invalidates the old recording at once
    uint32_t end = c->end_count;
    cap_run(&sc, 0.05);
    CHECK(c->end_count == end && capture_ready(c), "DONE recording stays frozen");
    capture_request(c, CAP_OP_ARM, 250, 0x0F, DET_ACCEPTED);
    CHECK(!capture_ready(c) && capture_read(c, 0, g_img, 8) == 0, "re-armed: old recording no longer readable");

    // trigger channel filter: a CH1 hit does not trigger a CH2-only recording, a CH2 hit then does
    capture_request(c, CAP_OP_ARM, 250, 1u << 2, DET_ACCEPTED);
    scene_t two = {.noise = 4, .seed = 5};
    add_hit(&two, 0.100, 1, 900, 0, 0);
    add_hit(&two, 0.250, 2, 900, 0, 0);
    cap_run(&two, 0.4);
    CHECK(capture_ready(c) && c->trig.ch == 2 && c->trig.t_us >= 250000 && c->trig.t_us < 250400,
          "CH2-only trigger skips the CH1 hit (ch %d at %u us)", c->trig.ch, (unsigned)c->trig.t_us);
    // result filter: crosstalk only -> an accepted hit with crosstalk triggers on the rejected neighbour
    capture_request(c, CAP_OP_ARM, 250, 0x0F, DET_REJ_XTALK);
    scene_t xt = {.noise = 4, .seed = 9};
    add_hit(&xt, 0.100, 1, 1500, 0.45, 0.10);
    cap_run(&xt, 0.3);
    CHECK(capture_ready(c) && c->trig.flags == DET_REJ_XTALK && c->trig.ch != 1, "crosstalk trigger (ch %d flags %d)", c->trig.ch, c->trig.flags);

    // not before `pre` frames are recorded: a hit at 0.1 s (frame 1562) cannot have 1792 frames before it
    capture_request(c, CAP_OP_ARM, CAP_PRE_MAX, 0x0F, DET_ACCEPTED);
    scene_t late = {.noise = 4, .seed = 6};
    add_hit(&late, 0.100, 0, 900, 0, 0);
    add_hit(&late, 0.250, 3, 900, 0, 0);
    cap_run(&late, 0.45);
    CHECK(capture_ready(c) && c->trig.ch == 3 && c->trig.t_us >= 250000,
          "first hit too early for the pre-trigger time, the second one triggers (ch %d)", c->trig.ch);
    CHECK(read_image(c) && rd16(g_img + 8) >= CAP_PRE_MAX && rd16(g_img + 8) < CAP_PRE_MAX + CAP_TRACE_DIV,
          "trigger index with the longest pre-trigger time (%u)", rd16(g_img + 8));

    // immediate (no trigger result): records as soon as `pre` frames are in
    capture_request(c, CAP_OP_ARM, 100, 0x0F, 0);
    scene_t quiet = {.noise = 4, .seed = 2};
    cap_run(&quiet, 0.2);
    CHECK(capture_ready(c) && read_image(c) && g_img[10] == 0xFF && rd16(g_img + 8) >= 100 && rd16(g_img + 8) < 100 + CAP_TRACE_DIV &&
              g_img[16] == 0, "immediate recording of a quiet input (trigger ch %d index %u)", g_img[10], rd16(g_img + 8));

    // frames skipped while waiting: the pre-trigger frames start again; while recording: marked broken
    capture_request(c, CAP_OP_ARM, 250, 0x0F, DET_ACCEPTED);
    g_gap_at = 1000;
    cap_run(&sc, 0.4);
    CHECK(capture_ready(c) && c->flags == 0, "gap before the trigger: recording still whole");
    capture_request(c, CAP_OP_ARM, 250, 0x0F, DET_ACCEPTED);
    g_gap_at = 1700;   // the hit at 0.1 s = frame 1562
    cap_run(&sc, 0.4);
    CHECK(capture_ready(c) && (capture_status(c).flags & CAP_F_BROKEN), "gap after the trigger: marked broken");

    // cancel
    capture_request(c, CAP_OP_ARM, 250, 0x0F, DET_ACCEPTED);
    capture_request(c, CAP_OP_CANCEL, 0, 0, 0);
    CHECK(capture_status(c).state == CAP_IDLE, "cancel shows at once");
    cap_run(&quiet, 0.01);
    CHECK(capture_status(c).state == CAP_IDLE && !capture_ready(c), "cancelled");
}

static void test_proto_capture(void) {
    static capture_t cap;
    capture_init(&cap);
    settings_defaults(&g_ps);
    proto_ctx_t ctx = {.settings = &g_ps, .cap = &cap};
    uint8_t in[64] = {0}, out[64];
    int after;
    in[0] = CMD_CAPTURE; in[1] = 3; in[2] = 0;   // status
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[0] == (CMD_CAPTURE | 0x80) && out[2] == ST_OK && out[3] == CAP_IDLE && (out[9] | out[10] << 8) == CAP_SIZE &&
              out[11] == CAP_CHUNK && (out[12] | out[13] << 8) == CAP_FRAMES, "CAPTURE status: idle, image size, chunk, frames");
    in[0] = CMD_CAPTURE_READ; in[2] = 0; in[3] = 0; in[4] = 10; in[5] = 0;
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[2] == ST_BAD_ARG && !proto_capture_data(&ctx, out), "CAPTURE_READ without a recording refused, nothing sent");
    in[0] = CMD_CAPTURE; in[2] = 1; in[3] = (CAP_PRE_MAX + 1) & 0xFF; in[4] = (CAP_PRE_MAX + 1) >> 8; in[5] = 0x0F; in[6] = 0x07;
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[2] == ST_BAD_ARG && capture_status(&cap).state == CAP_IDLE, "ARM with too long a pre-trigger time refused");
    in[3] = 100; in[4] = 0; in[5] = 0x10;
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[2] == ST_BAD_ARG, "ARM with an unknown channel refused");
    in[5] = 0; in[6] = DET_ACCEPTED;
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[2] == ST_BAD_ARG, "ARM that can never trigger (no channel) refused");
    in[5] = 0x0F; in[6] = 0;   // immediate
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[2] == ST_OK && out[3] == CAP_FILLING && (out[5] | out[6] << 8) == 100, "ARM: armed, pre echoed");
    kt_settings_t s;
    settings_defaults(&s);
    static detector_t d;
    det_init(&d, &s, 2048);
    uint16_t x[KT_NCH] = {2048, 2049, 2050, 2051};
    for (unsigned f = 0; f < CAP_FRAMES + 200; f++) capture_frame(&cap, x, NULL, 0, &d);
    in[0] = CMD_CAPTURE; in[2] = 0;
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[3] == CAP_DONE && out[4] == 0, "status: done");
    // the whole image: one request, then one 0xC2 report per call until it returns 0
    unsigned nchunks = (CAP_SIZE + CAP_CHUNK - 1) / CAP_CHUNK;
    static uint8_t img[CAP_SIZE], want[CAP_SIZE];
    capture_read(&cap, 0, want, CAP_SIZE);
    in[0] = CMD_CAPTURE_READ; in[2] = 0; in[3] = 0; in[4] = 0xFF; in[5] = 0xFF;   // more than there is: clipped
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[2] == ST_OK && (out[3] | out[4] << 8) == 0 && (unsigned)(out[5] | out[6] << 8) == nchunks && out[7] == CAP_CHUNK,
          "CAPTURE_READ accepted, range clipped to %u chunks", nchunks);
    unsigned sent = 0, order = 1;
    while (proto_capture_data(&ctx, out) && sent <= nchunks) {
        unsigned idx = out[2] | out[3] << 8;
        order &= out[0] == EVT_CAPTURE_DATA && out[1] == 0 && idx == sent;
        uint32_t n = CAP_SIZE - idx * CAP_CHUNK < CAP_CHUNK ? CAP_SIZE - idx * CAP_CHUNK : CAP_CHUNK;
        memcpy(img + idx * CAP_CHUNK, out + 4, n);
        sent++;
    }
    CHECK(sent == nchunks && order && memcmp(img, want, CAP_SIZE) == 0 && img[0] == CAP_FORMAT && img[10] == 0xFF,
          "streamed %u reports in order, joined = the image", sent);
    CHECK(!proto_capture_data(&ctx, out), "nothing more after the last chunk");
    in[2] = 7; in[3] = 0; in[4] = 2; in[5] = 0;   // a missing range again
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[2] == ST_OK && out[3] == 7 && out[5] == 2, "CAPTURE_READ of a part");
    int a1 = proto_capture_data(&ctx, out), i1 = out[2];
    int a2 = proto_capture_data(&ctx, out), i2 = out[2];
    CHECK(a1 && a2 && i1 == 7 && i2 == 8 && !proto_capture_data(&ctx, out), "only that part is sent");
    in[2] = nchunks & 0xFF; in[3] = nchunks >> 8; in[4] = 1;
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[2] == ST_BAD_ARG, "CAPTURE_READ past the end refused");
    in[2] = 0; in[3] = 0; in[4] = 50; in[5] = 0;
    proto_handle(&ctx, in, 64, out, &after);
    proto_capture_data(&ctx, out);
    in[4] = 0;   // count 0 = stop
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[2] == ST_OK && !proto_capture_data(&ctx, out), "count 0 stops the stream");
    in[4] = 50;
    proto_handle(&ctx, in, 64, out, &after);
    in[0] = CMD_CAPTURE; in[2] = 1; in[3] = 100; in[4] = 0; in[5] = 0x0F; in[6] = 0;
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(!proto_capture_data(&ctx, out), "a new ARM stops the stream of the old recording");
    in[0] = CMD_CAPTURE_READ; in[2] = 0; in[3] = 0; in[4] = 5; in[5] = 0;
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[2] == ST_BAD_ARG, "CAPTURE_READ while recording again refused");
    in[0] = CMD_CAPTURE; in[2] = 2;
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[2] == ST_OK && out[3] == CAP_IDLE, "CAPTURE cancel");
    in[0] = CMD_CAPTURE; in[2] = 1; in[3] = 100; in[4] = 0; in[5] = 0x0F; in[6] = DET_REJ_LOCK;
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[2] == ST_OK && out[3] == CAP_FILLING, "ARM with DET_REJ_LOCK (0x08) accepted");
    in[0] = CMD_CAPTURE; in[2] = 2;
    proto_handle(&ctx, in, 64, out, &after);
    in[2] = 9;
    proto_handle(&ctx, in, 64, out, &after);
    CHECK(out[2] == ST_BAD_ARG, "CAPTURE unknown operation");
    proto_ctx_t none = {.settings = &g_ps};
    in[2] = 0;
    proto_handle(&none, in, 64, out, &after);
    CHECK(out[2] == ST_BAD_CMD, "CAPTURE without a recorder = unknown command");
}

// ------------------------------------------------------------------ detector lock & ringing regressions
static void test_detector_lock_regressions(void) {
    // 1. Face crosses threshold first, then within the same window its rim spikes 4x stronger:
    //    lock_winner_kind() must decide face before crosstalk comparison so the face is accepted and rim is DET_REJ_LOCK.
    kt_settings_t s = defaults();
    s.v[P_FACE_RIM_LOCK_MS] = 15;
    detector_t d;
    det_init(&d, &s, 2048);
    uint16_t quiet[KT_NCH] = {2048, 2048, 2048, 2048};
    det_event_t ev[KT_NCH];
    for (int f = 0; f < 300; f++) det_process(&d, quiet, ev);
    int face_acc = 0, rim_lock = 0, rim_acc = 0;
    for (int f = 0; f < 30; f++) {
        uint16_t x[KT_NCH] = {2048, 2048, 2048, 2048};
        if (f >= 0 && f < 10) x[1] = (uint16_t)(2048 + (f < 4 ? 350 : 300));       // L-face crosses at f=0
        if (f >= 2 && f < 10) x[0] = (uint16_t)(2048 + (f < 6 ? 1400 : 1200));     // L-rim crosses at f=2 with 4x peak
        int n = det_process(&d, x, ev);
        for (int i = 0; i < n; i++) {
            if (ev[i].ch == 1 && (ev[i].flags & DET_ACCEPTED)) face_acc++;
            if (ev[i].ch == 0 && ev[i].flags == DET_REJ_LOCK) rim_lock++;
            if (ev[i].ch == 0 && (ev[i].flags & DET_ACCEPTED)) rim_acc++;
        }
    }
    CHECK(face_acc == 1 && rim_lock == 1 && rim_acc == 0,
          "face first + 4x stronger rim in same window -> face accepted (%d), rim DET_REJ_LOCK (%d), rim acc (%d)",
          face_acc, rim_lock, rim_acc);

    // 2. After L-face accepted (peak 600) and L-rim locked out while ringing at 1600, a fresh R-face hit (peak 750)
    //    3 ms later must NOT be rejected by the locked L-rim's ringing (1600 * 50% = 800 > 750).
    det_init(&d, &s, 2048);
    for (int f = 0; f < 300; f++) det_process(&d, quiet, ev);
    int l_acc = 0, r_acc = 0;
    for (int f = 0; f < 120; f++) {
        uint16_t x[KT_NCH] = {2048, 2048, 2048, 2048};
        if (f < 4) x[1] = 2048 + 600;                  // L-face hit
        if (f >= 1 && f < 80) x[0] = 2048 + 1600;      // L-rim locked ringing
        if (f >= 48 && f < 56) x[2] = 2048 + 750;      // R-face hit ~3 ms later
        int n = det_process(&d, x, ev);
        for (int i = 0; i < n; i++) {
            if (ev[i].ch == 1 && (ev[i].flags & DET_ACCEPTED)) l_acc++;
            if (ev[i].ch == 2 && (ev[i].flags & DET_ACCEPTED)) r_acc++;
        }
    }
    CHECK(l_acc == 1 && r_acc == 1,
          "fresh R-face hit during locked L-rim ringing -> L-face (%d), R-face (%d)", l_acc, r_acc);

    // A lock expiring during a decision must not make a previously ineligible peak
    // eligible retroactively. Sweep across both exclusion boundaries.
    for (int rim = 0; rim <= 1; rim++) {
        for (int before = 1; before <= 2; before++) {
            det_init(&d, &s, 2048);
            for (int f = 0; f < 300; f++) det_process(&d, quiet, ev);
            int end = (int)(rim ? d.lock_frames : d.refractory_frames);
            int got = 0, ghosts = 0;
            for (int f = 0; f < end + 60; f++) {
                uint16_t x[KT_NCH] = {2048, 2048, 2048, 2048};
                if (f == 0) x[1] += 800;
                if (f == end - before) {
                    x[rim ? 0 : 1] += rim ? 1700 : 750;
                    x[2] += 350;
                }
                int n = det_process(&d, x, ev);
                for (int i = 0; i < n; i++) {
                    if (!(ev[i].flags & DET_ACCEPTED)) continue;
                    if (ev[i].ch == 2) got++;
                    else if (ev[i].ch != 1 || f > 20) ghosts++;
                }
            }
            CHECK(got == 1 && !ghosts, "R-face %d frames before %s expiry: accepted %d, ghosts %d",
                  before, rim ? "lock" : "refractory", got, ghosts);
        }
    }
}

// ------------------------------------------------------------------ capture wrap-around regression
static void test_capture_wrap(void) {
    static capture_t cap;
    capture_init(&cap);
    kt_settings_t s = defaults();
    detector_t d;
    det_init(&d, &s, 2048);
    capture_request(&cap, CAP_OP_ARM, 100, 0x0F, DET_ACCEPTED);
    uint16_t x[KT_NCH] = {2048, 2048, 2048, 2048};
    // Pick up request and advance near 32-bit count wrap (76.3 h armed wait)
    capture_frame(&cap, x, NULL, 0, &d);
    cap.count = 0xFFFFFFC0u;
    cap.pre_filled = 1;
    cap.state = CAP_WAITING;
    det_event_t trig = {.t_us = 1000, .peak = 500, .ch = 1, .role = ROLE_L_FACE, .flags = DET_ACCEPTED, .delay_us = 128};
    capture_frame(&cap, x, &trig, 1, &d);
    CHECK(cap.state == CAP_POST, "capture wrap: triggered into CAP_POST across uint32 wrap");
    for (unsigned f = 0; f < CAP_FRAMES + 64 && !capture_ready(&cap); f++) capture_frame(&cap, x, NULL, 0, &d);
    CHECK(capture_ready(&cap), "capture wrap: reaches CAP_DONE across uint32 wrap");
    uint8_t hdr[CAP_OFF_SAMPLES];
    uint32_t got = capture_read(&cap, 0, hdr, sizeof(hdr));
    CHECK(got == sizeof(hdr) && hdr[10] == 1 && hdr[16] >= 1,
          "capture wrap: header valid and trigger event preserved (n_ev=%u)", hdr[16]);
}

static void test_same_kind_lock(void) {
    // Same-kind time locks (1.6.0, face_lock_ms / rim_lock_ms): after an accepted face hit the other face cannot
    // start a hit for face_lock_ms (and similarly for rim). Default 0 leaves both sides independent.
    static const struct { int first, second; double dt; int fl, rl, frl, ref, kept; const char *what; } cases[] = {
        {1, 2, 0.008, 15, 0, 15, 10, 0, "left face, right face 8 ms later: locked"},
        {1, 2, 0.008, 0, 0, 15, 10, 1, "left face, right face 8 ms later, lock off: kept"},
        {1, 2, 0.020, 15, 0, 15, 10, 1, "left face, right face 20 ms later: kept"},
        {1, 1, 0.012, 20, 0, 15, 8, 1, "left face, same left face 12 ms later (refractory 8): not self-locked"},
        {1, 0, 0.008, 15, 0, 0, 10, 1, "left face, left rim 8 ms later (face_rim_lock off): kept"},
        {0, 3, 0.008, 0, 15, 15, 10, 0, "left rim, right rim 8 ms later: locked"},
        {0, 3, 0.008, 0, 0, 15, 10, 1, "left rim, right rim 8 ms later, lock off: kept"},
        {0, 3, 0.020, 0, 15, 15, 10, 1, "left rim, right rim 20 ms later: kept"},
    };
    for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); i++) {
        kt_settings_t s = defaults();
        s.v[P_FACE_LOCK_MS] = cases[i].fl;
        s.v[P_RIM_LOCK_MS] = cases[i].rl;
        s.v[P_FACE_RIM_LOCK_MS] = cases[i].frl;
        s.v[P_REFRACTORY_MS] = cases[i].ref;
        scene_t sc = {.noise = 4, .seed = 91 + (unsigned)i};
        add_hit(&sc, 0.050, cases[i].first, 1000, 0, 0);
        add_hit(&sc, 0.050 + cases[i].dt, cases[i].second, 1000, 0, 0);
        sc.h[1].tau = 0.002;
        evlist_t ev;
        run(&sc, &s, 0.3, &ev);
        int acc_total = count(&ev, -1, DET_ACCEPTED);
        if (cases[i].first == cases[i].second) {
            CHECK(acc_total == 1 + cases[i].kept, "%s: total %d accepted", cases[i].what, acc_total);
        } else {
            CHECK(count(&ev, cases[i].first, DET_ACCEPTED) == 1 && count(&ev, cases[i].second, DET_ACCEPTED) == cases[i].kept &&
                      acc_total == 1 + cases[i].kept,
                  "%s: first %d, second %d, total %d accepted", cases[i].what, count(&ev, cases[i].first, DET_ACCEPTED),
                  count(&ev, cases[i].second, DET_ACCEPTED), acc_total);
        }
    }
    // Same window, earlier channel wins even if the other face is stronger.
    {
        kt_settings_t s = defaults();
        s.v[P_FACE_LOCK_MS] = 15;
        scene_t sc = {.noise = 4, .seed = 107};
        hit_t *h = &sc.h[sc.n++];
        *h = (hit_t){.t = 0.05, .ch = 1, .amp = 600, .freq = 900, .tau = 0.01, .xt_delay = 0.0003};
        h->xt[1] = 1.0;
        h->xt[2] = 1.6;
        evlist_t ev;
        run(&sc, &s, 0.3, &ev);
        CHECK(count(&ev, 1, DET_ACCEPTED) == 1 && count(&ev, 2, DET_ACCEPTED) == 0 && count(&ev, 2, DET_REJ_LOCK) == 1,
              "same window, left face first, stronger right face: left %d, right %d accepted, %d rejected by lock",
              count(&ev, 1, DET_ACCEPTED), count(&ev, 2, DET_ACCEPTED), count(&ev, 2, DET_REJ_LOCK));
    }
    // Same-frame tie: two independent hits at the exact same timestamp, stronger peak wins (must wait past early decision).
    {
        kt_settings_t s = defaults();
        s.v[P_FACE_LOCK_MS] = 15;
        scene_t sc = {.noise = 4, .seed = 109};
        add_hit(&sc, 0.050, 1, 600, 0, 0);
        add_hit(&sc, 0.050, 2, 960, 0, 0);
        evlist_t ev;
        run(&sc, &s, 0.3, &ev);
        CHECK(count(&ev, 2, DET_ACCEPTED) == 1 && count(&ev, 1, DET_ACCEPTED) == 0 && count(&ev, 1, DET_REJ_LOCK) == 1,
              "same-frame tie, stronger right face: right %d, left %d accepted, %d rejected by lock",
              count(&ev, 2, DET_ACCEPTED), count(&ev, 1, DET_ACCEPTED), count(&ev, 1, DET_REJ_LOCK));
    }
    // Same-kind lock across uint32 frame counter wrap-around.
    {
        kt_settings_t s = defaults();
        s.v[P_FACE_LOCK_MS] = 15;
        scene_t sc = {.noise = 4, .seed = 113};
        add_hit(&sc, 0.050, 1, 1000, 0, 0);
        add_hit(&sc, 0.058, 2, 1000, 0, 0);
        sc.h[1].tau = 0.002;
        add_hit(&sc, 0.080, 2, 1000, 0, 0);
        uint32_t hit_frame = (uint32_t)(0.050 * 1e6 / DET_FRAME_US);
        g_start_frame = 0u - hit_frame - 10;
        evlist_t ev;
        run(&sc, &s, 0.3, &ev);
        g_start_frame = 0;
        CHECK(count(&ev, 1, DET_ACCEPTED) == 1 && count(&ev, 2, DET_ACCEPTED) == 1,
              "same-kind lock wrap: left %d, right %d accepted (want 1 / 1)",
              count(&ev, 1, DET_ACCEPTED), count(&ev, 2, DET_ACCEPTED));
    }
}

int main(void) {
    struct { const char *name; void (*fn)(void); } tests[] = {
        {"detector: latency", test_latency},
        {"detector: noise only", test_noise_only},
        {"detector: single hit / latency", test_single_hit_and_latency},
        {"detector: ringing -> no double hit", test_ringing_no_double},
        {"detector: roll on one channel", test_roll_same_channel},
        {"detector: roll with long ringing", test_roll_long_ringing},
        {"detector: alternating roll", test_alternating_roll},
        {"detector: crosstalk", test_crosstalk},
        {"detector: frame counter wrap", test_frame_wrap},
        {"detector: big notes", test_big_notes},
        {"detector: similar peaks on every channel", test_similar_peaks},
        {"detector: weak after strong", test_weak_after_strong},
        {"detector: roles from settings", test_roles_follow_settings},
        {"detector: crosstalk ratio per direction", test_directional_crosstalk},
        {"detector: per-side face/rim ratios", test_per_side_face_rim},
        {"detector: late crosstalk", test_late_crosstalk},
        {"detector: face <-> rim lock", test_face_rim_lock},
        {"detector: same-kind lock", test_same_kind_lock},
        {"detector: lock & ringing regressions", test_detector_lock_regressions},
        {"detector: recorded face/rim crosstalk", test_recorded_rim_xtalk},
        {"detector: recorded drum hits", test_recorded_hits},
        {"detector: channel gain", test_gain},
        {"detector: power-up", test_powerup},
        {"detector: DC offset recovery", test_dc_offset},
        {"detector: clipped ringing", test_clipped_ringing},
        {"detector: baseline for the monitor", test_baseline},
        {"settings store", test_settings},
        {"rev 1.0 physical controls", test_controls},
        {"PC key output", test_keyout},
        {"Switch button output", test_swout},
        {"discard hits on held outputs", test_drop_held},
        {"output monitor", test_monitor},
        {"protocol", test_proto},
        {"settings: defaults per board", test_board_defaults},
        {"waveform recorder", test_capture},
        {"waveform recorder: uint32 wrap", test_capture_wrap},
        {"protocol: waveform recorder", test_proto_capture},
        {"hit queue", test_hitq},
    };
    for (size_t i = 0; i < sizeof(tests) / sizeof(tests[0]); i++) {
        int det = strncmp(tests[i].name, "detector", 8) == 0;
        for (g_early = 1; g_early >= (det ? 0 : 1); g_early--) {
            int before = g_fail;
            tests[i].fn();
            printf("%-40s %-10s %s\n", tests[i].name, det ? (g_early ? "early on" : "early off") : "",
                   g_fail == before ? "PASS" : "FAIL");
        }
        g_early = 1;
    }
    printf("\n%d checks, %d failed\nRESULT: %s\n", g_checks, g_fail, g_fail ? "FAIL" : "PASS");
    return g_fail ? 1 : 0;
}
