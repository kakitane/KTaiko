/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

#include "params.h"

#define CH4(name, lo, hi, d0, d1, d2, d3) \
    {name "0", lo, hi, d0}, {name "1", lo, hi, d1}, {name "2", lo, hi, d2}, {name "3", lo, hi, d3}
#define SWB(z, b0, b1, b2, b3) \
    {"sw_" z "_0", 0, 255, b0}, {"sw_" z "_1", 0, 255, b1}, {"sw_" z "_2", 0, 255, b2}, {"sw_" z "_3", 0, 255, b3}

#define AUX(n, pc, sw) \
    [P_AUX_KEY + (n) - 1] = {"aux_key" #n, 0, 0xE7, pc}, [P_AUX_SW + (n) - 1] = {"aux_sw" #n, 0, 255, sw}, \
    [P_AUX_MOD + (n) - 1] = {"aux_mod" #n, 0, 255, 0}, [P_AUX_MASK + (n) - 1] = {"aux_mask" #n, 0, 0xF3FFF, 0}

const param_info_t PARAM_INFO[P_COUNT] = {
    [P_MODE]          = {"mode", 0, 1, 0},
    [P_SCAN_US]       = {"scan_us", 200, 4000, 1000},
    [P_REFRACTORY_MS] = {"refractory_ms", 3, 200, 10},
    [P_DYN_START_PCT] = {"dyn_start_pct", 0, 100, 70},
    [P_DYN_TAU_MS]    = {"dyn_tau_ms", 1, 500, 40},
    [P_RSV5]          = {"reserved5", 0, 0, 0},
    [P_RSV6]          = {"reserved6", 0, 0, 0},
    [P_CROSS_MASK_PCT]= {"cross_mask_pct", 0, 100, 25},
    [P_RSV8]          = {"reserved8", 0, 0, 0},
    [P_RSV9]          = {"reserved9", 0, 0, 0},
    [P_KEY_HOLD_MS]   = {"key_hold_ms", 1, 200, 15},
    [P_SW_HOLD_MS]    = {"sw_hold_ms", 10, 200, 25},
    [P_SW_SPREAD]     = {"sw_spread", 1, 4, 2},
    [P_LED_HIT]       = {"led_hit", 0, 1, 1},
    [P_RSV14]         = {"reserved14", 0, 0, 0},
    [P_RSV15]         = {"reserved15", 0, 0, 0},
    // channel k defaults to zone k (CH0 = L-rim ... CH3 = R-rim, as on HIDtaiko)
    CH4("ch_role", 0, 3, ROLE_L_RIM, ROLE_L_FACE, ROLE_R_FACE, ROLE_R_RIM),
    // Replayed on two drums' recordings (rev 0.3, gain 100): below 150 a hard hit's ringing (100-140 counts after
    // ~100 ms) comes back as a second hit and a near-rim face hit's rim leak crosses first; above 200 a face hit
    // crosses after its rim. The auto-calibration sets each channel from the user's own soft hits.
    CH4("ch_threshold", 5, 4000, 175, 175, 175, 175),
    CH4("ch_gain", 10, 1000, 100, 100, 100, 100),
    // HID usages: D=0x07 F=0x09 J=0x0D K=0x0E
    {"key_l_rim", 0x04, 0xE7, 0x07}, {"key_l_face", 0x04, 0xE7, 0x09},
    {"key_r_face", 0x04, 0xE7, 0x0D}, {"key_r_rim", 0x04, 0xE7, 0x0E},
    // HORIPAD S: first button for normal hits, then roll alternates in priority order.
    SWB("l_rim", SWB_LEFT, SWB_UP, SWB_L, SWB_ZL),
    SWB("l_face", SWB_RIGHT, SWB_DOWN, SWB_NONE, SWB_NONE),
    SWB("r_face", SWB_B, SWB_Y, SWB_NONE, SWB_NONE),
    SWB("r_rim", SWB_A, SWB_X, SWB_R, SWB_ZR),
    [P_EARLY]         = {"early_decide", 0, 1, 0},
    // left -> right: a drum calibrated to 43 (12-06), with some margin; the 12-05 and 12-02 recordings stay clean.
    // Right -> left stays 45: that drum needs 29, and below 45 the 12-02 drum's right-rim hits leak into the left.
    [P_XT_L2R]        = {"xtalk_l2r_pct", 0, 100, 50},
    [P_XT_R2L]        = {"xtalk_r2l_pct", 0, 100, 45},
    [P_RSV51]         = {"reserved51", 0, 0, 0},
    [P_RSV52]         = {"reserved52", 0, 0, 0},
    [P_FACE_TO_RIM_L] = {"face_to_rim_l_pct", 0, 100, 30},
    [P_RIM_TO_FACE_L] = {"rim_to_face_l_pct", 0, 100, 30},
    [P_FACE_TO_RIM_R] = {"face_to_rim_r_pct", 0, 100, 30},
    [P_RIM_TO_FACE_R] = {"rim_to_face_r_pct", 0, 100, 30},
    [P_FACE_RIM_LOCK_MS] = {"face_rim_lock_ms", 0, 50, 15},
    [P_SW_TYPE]       = {"sw_type", 0, 1, SW_TYPE_HORIPAD},
    [P_DROP_HELD]     = {"drop_held", 0, 1, 1},
    // Top row (Page Up, Home, End, Page Down), then each diamond clockwise from the top.
    AUX(1, 0x4B, SWB_L), AUX(2, 0x4A, SWB_MINUS), AUX(3, 0x4D, SWB_PLUS), AUX(4, 0x4E, SWB_R),
    AUX(5, 0x52, SWB_UP), AUX(6, 0x4F, SWB_RIGHT), AUX(7, 0x51, SWB_DOWN), AUX(8, 0x50, SWB_LEFT),
    // Space, Enter, Escape, Backspace
    AUX(9, 0x2C, SWB_X), AUX(10, 0x28, SWB_A), AUX(11, 0x29, SWB_B), AUX(12, 0x2A, SWB_Y),
    [P_FACE_LOCK_MS]  = {"face_lock_ms", 0, 50, 0},
    [P_RIM_LOCK_MS]   = {"rim_lock_ms", 0, 50, 0},
};

static int g_board_rev = KT_BOARD_REV03;

void params_set_board_rev(int rev) { g_board_rev = rev; }

// Rev 1.0's input (100 kOhm bias, 47 nF across each sensor) passes about 0.44x the signal of rev 0.3's (1 MOhm, no
// capacitor) at the sensors' ringing frequencies (hardware/sim/afe_sim.py with the 36 nF measured on rev 0.3's
// sensors), so its thresholds start at 0.44x. Not yet measured on a rev 1.0 board.
#define REV10_THRESHOLD 77   // 0.44 x 175

int32_t param_default(int id) {
    if (id < 0 || id >= P_COUNT) return 0;
    if (g_board_rev >= KT_BOARD_REV10 && id >= P_CH_THRESHOLD && id < P_CH_THRESHOLD + KT_NCH) return REV10_THRESHOLD;
    return PARAM_INFO[id].def;
}

static int swbtn_valid(int32_t v) {
    return (v >= 0 && v <= SWB_CAPTURE) || (v >= SWB_UP && v <= SWB_LEFT) || v == SWB_NONE;
}

void settings_defaults(kt_settings_t *s) {
    for (int i = 0; i < P_COUNT; i++) s->v[i] = param_default(i);
}

int settings_set(kt_settings_t *s, int id, int32_t value) {
    if (id < 0 || id >= P_COUNT) return 0;
    if (value < PARAM_INFO[id].min || value > PARAM_INFO[id].max) return 0;
    if (((id >= P_SWBTN && id < P_SWBTN + 16) || (id >= P_AUX_SW && id < P_AUX_SW + KT_AUX_KEYS)) &&
        !swbtn_valid(value)) return 0;
    if (id >= P_AUX_KEY && id < P_AUX_KEY + KT_AUX_KEYS && value && value < 4) return 0;
    if (id >= P_AUX_MASK && id < P_AUX_MASK + KT_AUX_KEYS && (value & 0xC000)) return 0;
    s->v[id] = value;
    return 1;
}

void settings_sanitize(kt_settings_t *s) {
    for (int i = 0; i < P_COUNT; i++)
        if (!settings_set(s, i, s->v[i])) s->v[i] = param_default(i);
}
