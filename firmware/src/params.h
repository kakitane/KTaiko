/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

// KTaiko settings: one flat table of int32 parameters with stable IDs.
// IDs are never reused; new parameters are appended, so older saved settings load with the new
// parameters at their defaults.
#pragma once
#include <stdint.h>

#define KT_NCH 4
#define KT_AUX_KEYS 12

enum {   // drum zone a channel is assigned to
    ROLE_L_RIM = 0, ROLE_L_FACE = 1, ROLE_R_FACE = 2, ROLE_R_RIM = 3, ROLE_COUNT = 4
};
static inline int role_is_left(int r) { return r == ROLE_L_RIM || r == ROLE_L_FACE; }
static inline int role_is_face(int r) { return r == ROLE_L_FACE || r == ROLE_R_FACE; }

// Switch button codes used by P_SWBTN: 0..13 = bit in the 16-bit button field, 16..19 = hat
// direction (up/right/down/left), 255 = none.
enum {
    SWB_Y = 0, SWB_B, SWB_A, SWB_X, SWB_L, SWB_R, SWB_ZL, SWB_ZR, SWB_MINUS, SWB_PLUS,
    SWB_LS, SWB_RS, SWB_HOME, SWB_CAPTURE,
    SWB_UP = 16, SWB_RIGHT, SWB_DOWN, SWB_LEFT, SWB_NONE = 255
};

enum {   // Switch mode controller type (P_SW_TYPE)
    SW_TYPE_HORIPAD = 0,   // HORI 0F0D:0092 "HORIPAD S" (customisable buttons & roll spread)
    SW_TYPE_TATACON = 1,   // HORI 0F0D:00F0 "Taiko Controller" (fixed ZL / LS / RS / ZR)
};

enum {
    P_MODE = 0,          // 0 = PC (keyboard), 1 = Switch (HORI-compatible pad)
    P_SCAN_US,           // decision window after the first threshold crossing
    P_REFRACTORY_MS,     // minimum time between two hits on the same channel
    P_DYN_START_PCT,     // after a hit, that channel's threshold starts at this % of the hit's peak
    P_DYN_TAU_MS,        // ... and decays back to the static threshold with this time constant
    P_RSV5, P_RSV6,      // were xtalk_pct / same_side_pct (one crosstalk ratio per pair of zones, both ways);
                         // split into four one-way ratios in 0.4.1 (P_XT_L2R, P_XT_R2L and two same-side
                         // ones, per side since 1.1.0)
    P_CROSS_MASK_PCT,    // other channels' thresholds are raised to this % of a hit's peak
    P_RSV8, P_RSV9,      // were body_n / body_pct (body-shock rejection, removed in 0.4.1: with clipped or
                         // big-note peaks it dropped real hits); IDs are never reused
    P_KEY_HOLD_MS,       // PC: key press length
    P_SW_HOLD_MS,        // Switch: button press length
    P_SW_SPREAD,         // Switch: how many of a zone's buttons are used for fast rolls
    P_LED_HIT,           // 1 = mode LED blinks off briefly on every accepted hit
    P_RSV14, P_RSV15,
    P_CH_ROLE = 16,      // [4] zone of each sensor channel (J1 column CH0..CH3)
    P_CH_THRESHOLD = 20, // [4] static threshold, ADC counts above the baseline (12-bit, 0.8 mV/count)
    P_CH_GAIN = 24,      // [4] sensitivity in % (scales the signal before threshold and comparisons)
    P_KEY = 28,          // [4] PC: HID keyboard usage per zone (L-rim, L-face, R-face, R-rim)
    P_SWBTN = 32,        // [4][4] Switch: ordered buttons per zone
    P_EARLY = 48,        // 1 = decide before the window ends once the winner is clear (lower latency)
    // crosstalk, one ratio per direction: a hit is rejected when its peak is below this % of the peak of a hit
    // in the same window on the zone it can leak from
    P_XT_L2R = 49,       // left side -> right side
    P_XT_R2L = 50,       // right side -> left side
    P_RSV51 = 51,        // were face_to_rim_pct / rim_to_face_pct (one value for both sides); split per side in
    P_RSV52 = 52,        // 1.1.0, a stored record of 0.4.1 .. 1.0.x is carried over (settings_unpack)
    // face <-> rim of the same side (they share one drum half), per side: face hits near the rim can shake the
    // rim sensor on one side much more than on the other
    P_FACE_TO_RIM_L = 53, // left face -> left rim
    P_RIM_TO_FACE_L = 54, // left rim -> left face
    P_FACE_TO_RIM_R = 55, // right face -> right rim
    P_RIM_TO_FACE_R = 56, // right rim -> right face
    P_FACE_RIM_LOCK_MS = 57, // after a face hit no rim for this long, and no face after a rim (1.2.0)
    P_SW_TYPE = 58,      // Switch controller type: 0 = HORIPAD S (0F0D:0092), 1 = Taiko Controller (0F0D:00F0)
    P_DROP_HELD = 59,    // 0 = queue repeated hits, 1 = discard when all mapped outputs are held
    P_AUX_KEY = 60,      // [12] rev 1.0 K1..K12 keyboard usages, 0 = none
    P_AUX_SW = 72,       // [12] rev 1.0 K1..K12 Switch buttons, SWB_NONE = none
    P_FACE_LOCK_MS = 84, // after a face hit no other face for this long, 0 = off (1.6.0)
    P_RIM_LOCK_MS = 85,  // after a rim hit no other rim for this long, 0 = off (1.6.0)
    P_AUX_MOD = 86,      // [12] HID modifier byte for each keyboard shortcut
    P_AUX_MASK = 98,     // [12] additional Switch buttons and hat directions
    P_COUNT = 110
};

typedef struct {
    const char *name;
    int32_t min, max, def;
} param_info_t;

extern const param_info_t PARAM_INFO[P_COUNT];

typedef struct {
    int32_t v[P_COUNT];
} kt_settings_t;

// Board revisions (CMD_INFO board_rev): 1 = rev 0.1/0.2 (RP2040, never built), 2 = rev 0.3, 3 = rev 1.0.
enum { KT_BOARD_REV03 = 2, KT_BOARD_REV10 = 3 };
// The board the defaults are for, set once at start-up before the settings are loaded (default: rev 0.3).
void params_set_board_rev(int rev);
// Default of parameter id on that board: PARAM_INFO[id].def, except for the few that differ on rev 1.0.
int32_t param_default(int id);

void settings_defaults(kt_settings_t *s);
// Returns 1 if id is valid and value within range (then stores it), 0 otherwise.
int settings_set(kt_settings_t *s, int id, int32_t value);
// Clamp every value into its range (used after loading).
void settings_sanitize(kt_settings_t *s);
