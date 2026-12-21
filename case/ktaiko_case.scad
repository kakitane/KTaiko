// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

// KTaiko rev 1.0 3D-printable PETG case (OpenSCAD 2021.01).
// Parts: base (tray with 4 screw bosses, 3 PCB support pillars, J1 shroud, USB-C / USB-A cutouts)
//      + lid (PETG lid-integrated wide straight cantilevers for all 13 buttons + engraved 1..12 labels,
//             BOOT/RESET top pinholes & guide tubes, PC/SW LED windows & shroud, counterbored M3 holes)
//      + mount (optional clip-on drum mount notched for the J1 shroud).
//   - PCB sits F.Cu-up (tactile switches, LEDs, J1, J2, J3 on top; test pads on bottom):
//     K1..K4 read left-to-right across the top row; K5..K8 left diamond; K9..K12 right diamond;
//     MODE sits centred above K1..K4.
//   - 4x M3x14 pan head go through the lid, its corner posts and the PCB into tapped pilot holes in the base
//     bosses: one set of screws holds lid, PCB and base together; removing them opens the case.
//   - BOOT / RESET: 2 mm pin holes with guide tubes in the lid (press with a paper clip).
//   - USB-A host port on the right wall; USB-C and sensor header J1 on the top wall (J1 has a local pin shroud).
// Render one part:  openscad -D 'part="base"' -o stl/ktaiko_base.stl ktaiko_case.scad   (base | lid | mount)
// Board positions come from board_dims.scad, generated from the KiCad layout.
include <board_dims.scad>

part = "assembly";      // base | lid | mount | assembly

$fn = 48;
// ---- printing / fit parameters (FDM, 0.4 mm nozzle, PETG) ----
gap      = 0.4;     // PCB edge to inner wall
wall     = 2.0;
// The screw ends in the floor: floor_t = 3.6 leaves 2.0 mm solid plastic under the M3x14 tip (and 1.2 mm under pilot).
floor_t  = 3.6;
// PCB bottom height above the floor (B.Cu side has test pads + THT pin tips ~1.5 mm). standoff = 2.8 puts pcb_z = 6.4 mm.
standoff = 2.8;
boss_d   = 6.5;
screw_len = 14;     // M3 x 14 pan head, length under the head
screw_clear = 3.4;  // clearance hole in the lid and its posts
// pan head M3 (ISO 7045 / JIS B 1111): head <= 5.6 across, <= 2.4 high. Counterbore 3.6 mm deep puts the head
// top 1.2 mm below the 3.4 mm lid top. Two sacrificial bridge steps print the counterbore floor without supports.
head_k = 2.4;  cb_d = 6.2;  cb_below = 1.2;  cb_wall = 1.0;
cb_step = 0.36;
pilot_d  = 2.6;     // pilot in the base bosses; the M3 screw forms its thread in it (PETG)
pilot_below = 0.8;
post_d   = 6.4;     // lid posts pressing on the PCB around the mounting holes (keep-out circle 6.4 mm)
clear    = 8.2;     // inside height above F.Cu PCB face (clears 7.64 mm USB-A J3 + 0.56 mm margin)
lid_t    = 3.4;     // lid thickness over circuit area
lip_t    = 1.2;     // lid locating lip
lip_h    = 2.0;
lip_fit  = 0.3;     // clearance lip <-> wall
led_hole = 2.2;
// LED shroud hangs from the lid underside down to 1.0 mm above F.Cu over the 0603 LEDs D1/D2,
// preventing cross-talk between the two windows while clearing the LEDs (0.8 mm) and resistors.
led_shroud_z = 1.0;  led_shroud_wall = 1.2;
sw_h     = 1.5;     // TS-1187A-B-A-B height (LCSC C318884)
pillar_d = 4.5;     // 3 internal PCB support pillars (diamond centres + top-4 midpoint, clear of B.Cu test pads)
// Lid-integrated PETG leaf-spring buttons (no separate parts, support-free top-down lid print)
flex_t        = 0.8;    // 4 x 0.2 mm layers in PETG (E ~ 2.1 GPa)
btn_r         = 3.0;    // 6.0 mm button cap diameter (fits 2-digit engraved numbers 10..12)
btn_arm_w     = 3.8;    // wide straight flexure arm width
slot          = 0.8;    // slit width around buttons and arms (2x 0.4 mm nozzle)
stem_d        = 3.6;    // underside actuator stem diameter
cap_pad_d     = 5.0;    // thickened cap underside pad for engraved 1..12 labels
cap_pad_t     = 1.6;    // total thickness under cap pad (1.0 mm solid below 0.6 mm engraving)
stem_fillet_h = 0.7;    // 45-deg root reinforcement cone (Ø5.0 -> Ø3.6 mm) under cap pad
stem_gap      = 0.3;    // stem rests 0.3 mm above the switch
dia_r         = 8.5;    // diamond radius (matches PCB K5..K8 and K9..K12)
dia_arm_len   = 10.2;   // tangential straight arm length for diamonds (K5..K12)
cant_len      = 10.5;   // straight cantilever length from button centre to hinge line (K1..K4 and MODE)
// mount: frame around the bottom of the case (below USB-C, J1 key slot, and USB-A cutouts), notched on the
// top rail for the J1 shroud, with left/right flexure arms snapping over the lid edges.
frame_c = 0.3;  frame_t = 2.5;  frame_h = 3.8;
arm_w = 10.0;  arm_t = 2.6;  foot_t = 1.6;  flex_g = 1.6;  arm_slot = 0.8;
hook_d = 1.0;  hook_c = 0.2;  hook_tip = 1.2;
ear_t = 3.8;  ear_w = 10.0;  ear_hole = 3.4;  ear_edge = 3.5;  ear_dy = 11.0;
// BOOT / RESET pin holes in the lid
pin_hole = 2.0;  pin_tube_od = 4.0;  pin_tube_gap = 0.8;
// USB-C plug overmold (centered on receptacle 1.6 mm above F.Cu top_z): up to 12.35 x 6.5 mm
usb_cut_w = 13.2;  usb_cut_below = 2.2;  // below top_z
usb_overmold_top = 5.4;                  // above top_z
// Sensor header J1 (2x4 PinHeader horizontal on F.Cu): plastic body 10.16 x 2.54 x 5.08 mm,
// pins stick out 5.78 mm past the PCB edge. A local shroud around J1 recesses the pins by pin_recess inside
// the top wall without burying USB-C J2.
hdr_cut_w = 11.6;  hdr_cut_below = 0.4;  // below top_z
hdr_top   = 5.6;                         // above top_z (2x4 Dupont 5.1 mm housing + play)
hdr_h = 5.1;  hdr_zc = 2.54;             // housing height and centre above top_z
hdr_key_w = 5.0;  hdr_key_h = 3.0;  hdr_key_c = 0.5;  hdr_key_cz = 0.3;
j1_body = [10.16, 2.54, 5.08];  j1_edge = 0.22;  j1_pins = 5.78;
pin_recess = 1.5;
j2_body = [8.94, 7.3, 3.25];    j2_out = 0.5;
// USB-A receptacle J3 on the right wall (on F.Cu)
usba_w = 14.5;  usba_h = 7.64;  usba_out = 2.45;  usba_back = 11.55;  usba_c = 0.3;  usba_plug_w = 18;
// lid labels
label_btn = 2.6;  label_key = 2.5;  label_small = 2.8;  label_ch = 2.8;  label_dig = 3.0;  label_dig_sx = 0.85;
label_name = 4.1;
label_d = 1.0;  label_cap_d = 0.6;  label_grow = 0;  label_sp = 1.15;
label_led_dy = 0.0;

pcb_z   = floor_t + standoff;       // B.Cu face = boss/pillar top
top_z   = pcb_z + PCB_T;            // F.Cu component face
wall_z  = top_z + clear;            // base wall top = lid bottom
lid_top = wall_z + lid_t;
cb_depth = head_k + cb_below;
cb_flare = max(cb_depth - lid_t + cb_wall, cb_depth + 2 * cb_step - lid_t + 0.2);
cb_taper = (cb_d + 2 * cb_wall - post_d) / 2;
screw_tip = lid_top - cb_depth - screw_len;
pilot_z = screw_tip - pilot_below;
engage  = pcb_z - screw_tip;

in_w = PCB_W + 2 * gap;   in_h = PCB_H + 2 * gap;
out_w = in_w + 2 * wall;  out_h = in_h + 2 * wall;
r_in = PCB_R + gap;       r_out = r_in + wall;

// board (F.Cu top-down: y down, origin top-left) -> case (F.Cu-up: y up, origin bottom-left of cavity)
function P(x, y) = [gap + x, gap + (PCB_H - y)];
function btn(name) = [for (b = BUTTONS) if (b[2] == name) P(b[0], b[1])][0];
function hdr_col(k) = gap + J1_X + (1.5 - k) * 2.54;   // CH3..CH0 left-to-right on F.Cu / lid

j1_xc = gap + J1_X;
usb_xc = gap + USB_X;
usba_yc = gap + (PCB_H - USBA_Y);
j1_shroud_d = max(0, j1_pins + pin_recess - gap - wall);   // local top-wall extension around J1 pins only
j1_shroud_w = hdr_cut_w + 2 * wall;
hdr_key_hi = top_z + hdr_zc + hdr_h / 2 + hdr_key_h + hdr_key_cz;   // top of J1 key slot in lid

mp = P(MODE_KEY[0], MODE_KEY[1]);
top4 = [for (i = [0 : 3]) P(KEYS[i][0], KEYS[i][1])];
dia_lc = [(P(KEYS[5][0], KEYS[5][1])[0] + P(KEYS[7][0], KEYS[7][1])[0]) / 2,
          (P(KEYS[4][0], KEYS[4][1])[1] + P(KEYS[6][0], KEYS[6][1])[1]) / 2];
dia_rc = [(P(KEYS[9][0], KEYS[9][1])[0] + P(KEYS[11][0], KEYS[11][1])[0]) / 2,
          (P(KEYS[8][0], KEYS[8][1])[1] + P(KEYS[10][0], KEYS[10][1])[1]) / 2];

// The pinwheel stems use a fixed radius. Check each switch, including its position in the key order.
assert(len(KEYS) == 12, "expected K1..K12");
for (p = [mp, btn("BOOT"), btn("RESET")], k = KEYS)
    assert(norm(p - P(k[0], k[1])) >= 20, str("service button too close to ", k[2]));
assert(in_h - mp[1] - (btn_r + slot) >= lip_fit + lip_t + 0.5, "MODE cutout reaches top lip");
for (i = [0 : 11]) {
    assert(KEYS[i][2] == str("K", i + 1), str("unexpected switch order at K", i + 1));
    if (i < 4) {
        if (i > 0) assert(top4[i][0] > top4[i - 1][0] && top4[i][1] == top4[0][1],
                          "K1..K4 must run left to right in one row");
    } else {
        c = i < 8 ? dia_lc : dia_rc;
        angle = 90 - 90 * (i % 4);  // top, right, bottom, left
        stem = c + dia_r * [cos(angle), sin(angle)];
        assert(norm(P(KEYS[i][0], KEYS[i][1]) - stem) < 0.001, str("stem misaligned at ", KEYS[i][2]));
    }
}

// 3 internal PCB support pillars (diamond centres + midpoint between K2/K3, clear of B.Cu test pads)
pillars = [dia_lc, dia_rc, [(top4[1][0] + top4[2][0]) / 2, top4[1][1]]];

assert(screw_tip >= 1.5 - 1e-6, "screw too long for the floor (raise floor_t or standoff)");
assert(pilot_z >= 0.8 - 1e-6, "pilot too close to the bottom (reduce pilot_below)");
assert(engage >= 4, "screw too short: less than 4 mm in the boss");
assert(min([for (h = HOLES) let (c = P(h[0], h[1])) min(c[0], in_w - c[0], c[1], in_h - c[1])]) - (cb_d / 2 + cb_wall) >= 0.15 - 1e-6,
       "widened post reaches the base wall");
assert(cb_flare + cb_taper < clear - 0.1, "widened post too low over the PCB");
assert(cb_depth + 2 * cb_step < lid_t + cb_flare, "counterbore bridge steps reach below the widened post");
assert(clear >= usba_h + 0.4, "lid underside too close to USB-A J3");
assert(wall_z - lip_h > top_z + 0.2, "locating lip touches PCB F.Cu");
assert(top_z - usb_cut_below >= floor_t + 0.3 - 1e-6, "USB-C cutout too close to base floor");
assert(top_z - hdr_cut_below >= floor_t + 0.3 - 1e-6, "J1 cutout too close to base floor");
assert(lid_top - label_d - hdr_key_hi >= 0.5 - 1e-6, "less than 0.5 mm between CH labels and J1 key slot");
assert(j1_xc - j1_shroud_w / 2 > usb_xc + usb_cut_w / 2 + 2.0, "J1 shroud collides with USB-C cutout");
assert(dia_lc[0] != dia_rc[0] && (dia_rc[0] - dia_lc[0]) - 2 * (dia_r + btn_r + slot) >= 4.0, "diamonds too close");
assert(dia_lc[1] - (dia_r + btn_r + slot) >= lip_fit + lip_t + 0.5, "diamond cutout reaches bottom lip");
assert(top4[0][1] - (btn_r + slot) - (dia_lc[1] + dia_r + btn_arm_w / 2 + slot) >= 1.2, "top-4 row too close to diamond arms");
echo(str("M3 x ", screw_len, " pan head: ", engage, " mm in boss, floor under tip ", screw_tip,
         " mm, pilot ", pilot_below, " mm deeper (", pilot_z, " mm floor), case ", lid_top, " mm high, flex ", flex_t, " mm"));

// engraved into the lid top
module label(t, size, pos, ha = "left", sx = 1, sp = label_sp) {
    translate([pos[0], pos[1], lid_top - label_d]) linear_extrude(label_d + 0.5)
        offset(r = label_grow, $fn = 16) scale([sx, 1])
            text(t, size = size, halign = ha, valign = "center", spacing = sp, font = "Liberation Sans:style=Bold");
}

// shallow engraving centred on a reinforced button cap (1.0 mm solid plastic left beneath)
module cap_label(t, pos, size, sx = 0.85, sp = 1.0) {
    translate([pos[0], pos[1], lid_top - label_cap_d]) linear_extrude(label_cap_d + 0.5)
        scale([sx, 1])
            text(t, size = size, halign = "center", valign = "center", spacing = sp, font = "Liberation Sans:style=Bold");
}

module rrect(w, h, r, z) {
    linear_extrude(z) offset(r = r) offset(delta = -r) square([w, h]);
}

// ---- mount ----
xa_in  = -wall - frame_c;
xa_out = xa_in - arm_t;
xf_out = xa_in - frame_t;
ear_x  = xf_out - ear_edge;
arm_yc = min(in_h / 2, usba_yc - usba_plug_w / 2 - arm_w / 2 - arm_slot - 1);
hook_z = lid_top + hook_c;
arm_top = hook_z + hook_tip + hook_d + frame_c;
arm_len = hook_z - foot_t;
assert(frame_h < top_z - usb_cut_below, "mount frame reaches the USB-C notch");
assert(frame_h < top_z - hdr_cut_below, "mount frame reaches the J1 notch");
assert(flex_g > hook_d + 0.3, "flex gap too small for the hook");
assert(xa_out - flex_g < xf_out, "flex gap must reach past the frame");
assert(ear_dy - ear_w / 2 > arm_w / 2 + arm_slot, "ears overlap the arm");
echo(str("mount: ", out_w + 2 * (-ear_x - wall + ear_w / 2), " x ", out_h + 2 * (frame_c + frame_t), " x ", arm_top,
         " mm, ear holes ", in_w - 2 * ear_x, " x ", 2 * ear_dy, " mm apart; arm strain ",
         1.5 * arm_t * hook_d / (arm_len * arm_len) * 100, " %, force ~",
         3 * 2100 * arm_w * pow(arm_t, 3) / 12 * hook_d / pow(arm_len, 3), " N per arm (PETG, E 2.1 GPa)"));

module both_sides() { children(); translate([in_w, 0, 0]) mirror([1, 0, 0]) children(); }

// USB-A receptacle cutout on right wall (x = in_w)
module usba_cut() {
    translate([in_w - usba_back - usba_c, usba_yc - usba_w / 2 - usba_c, top_z - usba_c])
        cube([usba_back + usba_c + wall + 1, usba_w + 2 * usba_c, wall_z - (top_z - usba_c) + 1]);
}

module case_outline(grow) {
    translate([-wall, -wall]) offset(r = r_out + grow) offset(delta = -r_out) square([out_w, out_h]);
}

module mount() {
    difference() {
        union() {
            linear_extrude(frame_h) difference() {
                case_outline(frame_c + frame_t);
                case_outline(frame_c);
                // notch top frame rail around the J1 pin shroud
                translate([j1_xc - j1_shroud_w / 2 - frame_c, in_h + wall - 0.1])
                    square([j1_shroud_w + 2 * frame_c, j1_shroud_d + frame_c + frame_t + 1]);
            }
            both_sides() hull() {
                for (s = [-1, 1]) translate([ear_x, arm_yc + s * ear_dy, 0]) cylinder(d = ear_w, h = ear_t);
                translate([ear_x, arm_yc - ear_dy, 0]) cube([xf_out + 0.5 - ear_x, 2 * ear_dy, ear_t]);
            }
        }
        both_sides() {
            translate([xa_out - flex_g, arm_yc - arm_w / 2 - arm_slot, foot_t])
                cube([xa_in - (xa_out - flex_g) + 0.01, arm_w + 2 * arm_slot, ear_t]);
            for (s = [-1, 1]) translate([ear_x, arm_yc + s * ear_dy, -1]) cylinder(d = ear_hole, h = ear_t + 2);
        }
    }
    both_sides() translate([0, arm_yc + arm_w / 2, 0]) rotate([90, 0, 0]) linear_extrude(arm_w) polygon([
        [xa_out, 0], [xa_in - 0.05, 0], [xa_in - 0.05, hook_z], [-wall + hook_d, hook_z],
        [-wall + hook_d, hook_z + hook_tip], [xa_in - 0.05, arm_top], [xa_out, arm_top]]);
}

module bosses() {
    for (h = HOLES) let (c = P(h[0], h[1]), kx = c[0] < in_w / 2 ? 0 : in_w, ky = c[1] < in_h / 2 ? 0 : in_h)
        translate([0, 0, 1]) linear_extrude(pcb_z - 1) intersection() {
            offset(r = 0.5) offset(r = r_in) offset(delta = -r_in) square([in_w, in_h]);
            offset(r = boss_d / 2) translate([min(c[0], kx), min(c[1], ky)]) square([abs(c[0] - kx), abs(c[1] - ky)]);
        }
}

module base() {
    difference() {
        union() {
            difference() {
                union() {
                    translate([-wall, -wall, 0]) rrect(out_w, out_h, r_out, wall_z);
                    // local shroud around J1 sensor pins on the top outer wall
                    translate([j1_xc - j1_shroud_w / 2, in_h + wall - 0.5, 0])
                        rrect(j1_shroud_w, j1_shroud_d + 0.5, 1.0, wall_z);
                }
                translate([0, 0, floor_t]) rrect(in_w, in_h, r_in, wall_z);             // cavity
                // USB-C cutout on top wall, open to wall_z; lid tab closes down to top_z + usb_overmold_top
                translate([usb_xc - usb_cut_w / 2, in_h - 0.1, top_z - usb_cut_below])
                    cube([usb_cut_w, wall + 0.2, wall_z]);
                // J1 header cutout through top wall + local shroud, open to wall_z; lid tab closes down to top_z + hdr_top
                translate([j1_xc - hdr_cut_w / 2, in_h - 0.1, top_z - hdr_cut_below])
                    cube([hdr_cut_w, wall + j1_shroud_d + 0.2, wall_z]);
            }
            bosses();
            // 3 internal PCB support pillars (diamond centres + top-4 midpoint)
            for (p = pillars) translate([p[0], p[1], floor_t - 0.5]) cylinder(d = pillar_d, h = pcb_z - floor_t + 0.5);
        }
        usba_cut();
        // pilot holes through bosses into floor
        for (h = HOLES) translate([P(h[0], h[1])[0], P(h[0], h[1])[1], pilot_z]) cylinder(d = pilot_d, h = pcb_z);
    }
}

// ---- lid-integrated PETG flexures (2D shapes) ----
module straight_arm_2d(len, grow) {
    // Straight wide cantilever along +X from (0, 0) to hinge at x = len.
    // When grow > 0 (cutting the slit), side slits terminate in smooth r = grow/2 semicircles at x = len.
    circle(r = btn_r + grow);
    if (grow > 0) {
        translate([0, -(btn_arm_w / 2 + grow)])
            square([len - grow / 2, btn_arm_w + 2 * grow]);
        for (s = [-1, 1])
            translate([len - grow / 2, s * (btn_arm_w / 2 + grow / 2)])
                circle(r = grow / 2);
    } else {
        translate([0, -btn_arm_w / 2])
            square([len, btn_arm_w]);
    }
}

// Tangential straight-arm pinwheel (zero L-bends, 4-fold symmetric, mirrored left/right to clear corner screw collars).
// dir = 1 (left diamond CW: K5 +X, K6 -Y, K7 -X, K8 +Y); dir = -1 (right diamond CCW mirror: K9 -X, K10 +Y, K11 +X, K12 -Y).
module diamond_2d(c, dir, grow) {
    dirs = dir > 0
        ? [[0, dia_r, 0], [dia_r, 0, 270], [0, -dia_r, 180], [-dia_r, 0, 90]]
        : [[0, dia_r, 180], [dia_r, 0, 90], [0, -dia_r, 0], [-dia_r, 0, 270]];
    translate(c) for (d = dirs)
        translate([d[0], d[1]]) rotate(d[2]) straight_arm_2d(dia_arm_len, grow);
}

// Top-4 extend +Y; MODE extends -Y toward lid centre, away from the top connector wall.
module button_shape(p, grow) {
    translate(p) rotate(p == mp ? 270 : 90) straight_arm_2d(cant_len, grow);
}

module stem(p) {
    stem_h = lid_top - flex_t - (top_z + sw_h + stem_gap) + 0.05;
    translate([p[0], p[1], top_z + sw_h + stem_gap]) cylinder(d = stem_d, h = stem_h);
    translate([p[0], p[1], lid_top - cap_pad_t]) cylinder(d = cap_pad_d, h = cap_pad_t - flex_t + 0.05);
    translate([p[0], p[1], lid_top - cap_pad_t - stem_fillet_h])
        cylinder(d1 = stem_d, d2 = cap_pad_d, h = stem_fillet_h + 0.05);
}

module lid() {
    // Actuator stems + cap underside reinforcement pads + 45-deg cones for all 13 F.Cu switches (K1..K12 + MODE)
    for (p = concat(top4, [mp])) stem(p);
    for (c = [dia_lc, dia_rc], ang = [0, 90, 180, 270])
        stem([c[0] + dia_r * cos(ang), c[1] + dia_r * sin(ang)]);
    difference() {
        union() {
            translate([-wall, -wall, wall_z]) rrect(out_w, out_h, r_out, lid_t);
            // roof cap for the local J1 shroud on the top outer wall
            translate([j1_xc - j1_shroud_w / 2, in_h + wall - 0.5, wall_z])
                rrect(j1_shroud_w, j1_shroud_d + 0.5, 1.0, lid_t);
            difference() {                                                                   // locating lip
                translate([0, 0, wall_z - lip_h]) difference() {
                    translate([lip_fit, lip_fit, 0]) rrect(in_w - 2 * lip_fit, in_h - 2 * lip_fit, r_in - lip_fit, lip_h);
                    translate([lip_fit + lip_t, lip_fit + lip_t, -0.1])
                        rrect(in_w - 2 * (lip_fit + lip_t), in_h - 2 * (lip_fit + lip_t), max(0.2, r_in - lip_fit - lip_t), lip_h + 0.2);
                }
                usba_cut();
                // cut locating lip at USB-C and J1 notches
                translate([usb_xc - usb_cut_w / 2, in_h - lip_fit - lip_t - 0.1, top_z + usb_overmold_top - 1])
                    cube([usb_cut_w, lip_t + 0.3, clear + 2]);
                translate([j1_xc - hdr_cut_w / 2, in_h - lip_fit - lip_t - 0.1, wall_z - lip_h - 0.1])
                    cube([hdr_cut_w, lip_t + 0.3, lip_h + 0.2]);
            }
            // USB-C closing tab
            translate([usb_xc - usb_cut_w / 2 + lip_fit, in_h - lip_fit - lip_t, top_z + usb_overmold_top])
                cube([usb_cut_w - 2 * lip_fit, wall + lip_t + lip_fit, wall_z - (top_z + usb_overmold_top) + 0.01]);
            // J1 shroud closing tab
            translate([j1_xc - hdr_cut_w / 2 + lip_fit, in_h - lip_fit - lip_t, top_z + hdr_top])
                cube([hdr_cut_w - 2 * lip_fit, wall + lip_t + lip_fit + j1_shroud_d, wall_z - (top_z + hdr_top) + 0.01]);
            // 4 corner posts pressing down on PCB + tapered counterbore collars
            for (h = HOLES) translate([P(h[0], h[1])[0], P(h[0], h[1])[1], 0]) {
                translate([0, 0, top_z]) cylinder(d = post_d, h = clear + 0.01);
                translate([0, 0, wall_z - cb_flare]) cylinder(d = cb_d + 2 * cb_wall, h = cb_flare + 0.01);
                translate([0, 0, wall_z - cb_flare - cb_taper]) cylinder(d1 = post_d, d2 = cb_d + 2 * cb_wall, h = cb_taper + 0.01);
            }
            // BOOT / RESET paperclip guide tubes
            for (n = ["BOOT", "RESET"]) translate([btn(n)[0], btn(n)[1], top_z + sw_h + pin_tube_gap])
                cylinder(d = pin_tube_od, h = wall_z - (top_z + sw_h + pin_tube_gap) + 0.01);
            // LED shroud around D1/D2 down to led_shroud_z above F.Cu
            hull() for (l = LEDS) translate([P(l[0], l[1])[0], P(l[0], l[1])[1], top_z + led_shroud_z])
                cylinder(d = led_hole + 2 * led_shroud_wall, h = clear - led_shroud_z + 0.01);
        }
        // key slot for polarized 2x4 Dupont housing (key faces up into lid tab)
        translate([j1_xc - hdr_key_w / 2 - hdr_key_c, in_h - gap - j1_edge - hdr_key_c, top_z + hdr_top - 0.1])
            cube([hdr_key_w + 2 * hdr_key_c, gap + j1_edge + hdr_key_c + wall + j1_shroud_d + 0.1,
                  hdr_key_hi - (top_z + hdr_top - 0.1)]);
        // screw holes + counterbore + sacrificial bridging steps
        for (h = HOLES) translate([P(h[0], h[1])[0], P(h[0], h[1])[1], 0]) {
            translate([0, 0, top_z - 1]) cylinder(d = screw_clear, h = clear + lid_t + 2);
            translate([0, 0, lid_top - cb_depth]) cylinder(d = cb_d, h = cb_depth + 1);
            translate([0, 0, lid_top - cb_depth - cb_step]) linear_extrude(cb_step + 0.01) intersection() {
                circle(d = cb_d);
                square([cb_d + 1, screw_clear], center = true);
            }
            translate([0, 0, lid_top - cb_depth - 2 * cb_step]) linear_extrude(cb_step + 0.01)
                square(screw_clear, center = true);
        }
        // BOOT / RESET pin holes
        for (n = ["BOOT", "RESET"]) translate([btn(n)[0], btn(n)[1], top_z]) cylinder(d = pin_hole, h = clear + lid_t + 1);
        // LED windows
        for (l = LEDS) translate([P(l[0], l[1])[0], P(l[0], l[1])[1], top_z]) cylinder(d = led_hole, h = clear + lid_t + 1);
        // Through-slits for tangential diamond arms and straight cantilevers (K1..K4, MODE)
        translate([0, 0, wall_z - 0.1]) linear_extrude(lid_t + 0.2) {
            difference() { diamond_2d(dia_lc, 1, slot); diamond_2d(dia_lc, 1, 0); }
            difference() { diamond_2d(dia_rc, -1, slot); diamond_2d(dia_rc, -1, 0); }
            for (p = concat(top4, [mp])) difference() { button_shape(p, slot); button_shape(p, 0); }
        }
        // Underside thinning pocket to flex_t = 0.8 mm over the flexure arms and button caps
        translate([0, 0, wall_z - 0.1]) linear_extrude(lid_t - flex_t + 0.1) {
            diamond_2d(dia_lc, 1, 0);
            diamond_2d(dia_rc, -1, 0);
            for (p = concat(top4, [mp])) button_shape(p, 0);
        }
        lid_labels();
    }
}

module lid_labels() {
    for (n = ["BOOT", "RESET"]) label(n, 2.15, [btn(n)[0] + 2.4, btn(n)[1]], "left");
    label("MODE", label_btn, [mp[0], mp[1] - cant_len - 2.4], "center");
    // Macro key numbers 1..12 engraved directly on the Ø6.0 mm button caps (0.6 mm deep, 1.0 mm solid below)
    for (i = [0 : 11])
        cap_label(str(i + 1), P(KEYS[i][0], KEYS[i][1]), i < 9 ? 2.8 : 2.5, i < 9 ? 0.90 : 0.82, 1.0);
    // LEDs: PC on the left, SW on the right (outer side of each LED)
    let (lx = [for (l = LEDS) P(l[0], l[1])[0]]) for (l = LEDS) {
        p = P(l[0], l[1]);
        outer = p[0] == min(lx) ? -1 : 1;
        label(l[2], label_small, [p[0] + outer * (led_hole / 2 + 1.0), p[1] + label_led_dy], outer < 0 ? "right" : "left");
    }
    // sensor header: CH 3 2 1 0 along the top edge matching F.Cu pin columns
    for (k = [0 : 3]) label(str(k), label_dig, [hdr_col(k), in_h - 3.0], "center", label_dig_sx);
    label("CH", label_ch, [hdr_col(3) - 1.9, in_h - 3.0], "right");
    label("KTaiko", label_name, [in_w / 2 - 4.0, in_h - 19.0], "center", sp = 1.08);
}

module pcb() {
    color("darkgreen") difference() {
        translate([gap, gap, pcb_z]) rrect(PCB_W, PCB_H, PCB_R, PCB_T);
        for (h = HOLES) translate([P(h[0], h[1])[0], P(h[0], h[1])[1], pcb_z - 1]) cylinder(d = 3.2, h = 4);
    }
    // 15 tactile switches on F.Cu
    for (b = BUTTONS) translate([btn(b[2])[0] - 2.55, btn(b[2])[1] - 2.55, top_z]) color("black") cube([5.1, 5.1, sw_h]);
    for (p = concat(top4, [mp])) translate([p[0] - 2.55, p[1] - 2.55, top_z]) color("black") cube([5.1, 5.1, sw_h]);
    for (c = [dia_lc, dia_rc], ang = [0, 90, 180, 270])
        translate([c[0] + dia_r * cos(ang) - 2.55, c[1] + dia_r * sin(ang) - 2.55, top_z]) color("black") cube([5.1, 5.1, sw_h]);
    // J1 sensor header on F.Cu at top wall
    color("dimgray") translate([j1_xc - j1_body[0] / 2, in_h - gap - j1_edge - j1_body[1], top_z]) cube(j1_body);
    color("gold") for (i = [0 : 3], k = [0, 1])
        translate([j1_xc - 3.81 + 2.54 * i - 0.32, in_h - gap - j1_edge - j1_body[1], top_z + 1.27 + 2.54 * k - 0.32])
            cube([0.64, j1_pins + j1_edge + j1_body[1], 0.64]);
    // J2 USB-C on F.Cu at top wall
    color("silver") translate([usb_xc - j2_body[0] / 2, in_h - gap + j2_out - j2_body[1], top_z]) cube(j2_body);
    // J3 USB-A on F.Cu at right wall
    color("silver") translate([in_w - gap - usba_back, usba_yc - usba_w / 2, top_z])
        cube([usba_back + usba_out, usba_w, usba_h]);
}

if (part == "base") base();
else if (part == "lid") translate([0, 0, lid_top]) rotate([180, 0, 0]) lid();   // printed top face down, no supports
else if (part == "mount") mount();                                            // as drawn, no supports
else if (part == "assembly") {
    base(); pcb();
    color("lightgrey", 0.5) lid();
    color("steelblue") mount();
}
