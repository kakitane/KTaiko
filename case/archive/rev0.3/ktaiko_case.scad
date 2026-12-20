// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

// KTaiko 3D-printable case (OpenSCAD 2021.01).
// Parts: base (tray with 4 screw bosses)  +  lid (screwed on, buttons built in)  +  mount (optional).
//   - 4x M3x14 pan head go through the lid, its inner posts and the PCB into tapped pilot holes in the base
//     bosses: one set of screws holds lid, PCB and base together; removing them opens the case. The heads sit in
//     counterbores, sunk below the lid top.
//   - MODE: a flexure tongue cut into the lid with a stem underneath (no loose parts).
//   - BOOT / RESET: 2 mm pin holes with guide tubes (press with a paper clip); they are only needed for
//     firmware updates, and cannot be hit by accident while playing.
//   - Mount (optional): a frame screwed into the drum around the bottom of the case, with a flexure arm on the left
//     and right whose hook clicks over the edge of the lid. The case itself has nothing for it; without the mount it
//     is stuck down with double-sided tape.
// Render one part:  openscad -D 'part="base"' -o stl/ktaiko_base.stl ktaiko_case.scad   (base | lid | mount)
// Board positions come from board_dims.scad, generated from the KiCad layout.
include <board_dims.scad>

part = "assembly";      // base | lid | mount | assembly

$fn = 48;
// ---- printing / fit parameters (FDM, 0.4 mm nozzle) ----
gap      = 0.4;     // PCB edge to inner wall
wall     = 2.0;
// The screw ends in the floor: the floor's thickness is what stays under the screw tip (1.9 mm with 3.6). With
// 2.4 (0.7 under the tip, 0.4 under the pilot) the tapping screw pushed a bulge out of the bottom of a printed case.
floor_t  = 3.6;
// PCB bottom height above the floor (bottom side has test pads only). It sets the case height so that the screw,
// with its head sunk in the lid, ends inside the floor: 5.2 for M3x14, 3.2 for M3x12.
standoff = 5.2;
// Each boss fills the corner of the cavity it stands in, from the floor up to the PCB, rounded boss_d across round
// the pilot: a free-standing boss, held to the floor only by the layers at its foot, broke off there and came out on
// the screw. A slicer fills such a block with sparse infill round the pilot, so the base is printed at 100 % infill.
boss_d   = 6.5;
screw_len = 14;     // M3 x 14 pan head, length under the head
screw_clear = 3.4;  // clearance hole in the lid and its posts
// pan head M3 (ISO 7045 / JIS B 1111): head at most 5.6 across and 2.4 high. It sits in a counterbore cb_d across,
// cb_below deeper than the head is high (the head top 2.3 mm below the 4.2 mm lid's top, so that M3x14 ends 1.9 mm
// above the bottom of the case); a lower head sits further down. Where the counterbore reaches below the lid plate,
// the post around it is widened to cb_wall around it (with a 45 deg taper down to post_d).
head_k = 2.4;  cb_d = 6.2;  cb_below = 2.3;  cb_wall = 1.0;
// The lid prints top face down, so the counterbore's floor, a ring round the clearance hole, would hang in the air.
// Instead it is built as two bridge steps (sacrificial bridging), cb_step deep each (at least one layer; 0.36 = three
// 0.12 mm layers or about two 0.2 mm layers): the first bridges across the counterbore and leaves a slot as wide as the
// clearance hole, the second bridges across the slot and leaves a square; the round hole follows. The head rests on
// the first step.
cb_step = 0.36;
pilot_d  = 2.6;     // pilot in the base bosses; the M3 machine screw forms its thread in it (PLA/PETG)
// The pilot goes on this far below the screw tip, so that the tip never reaches its bottom (an M3x14 may be 0.35 mm
// long, and plastic pushed ahead of the screw collects there). A screw standing on the bottom of its pilot pushes
// the floor down and pulls the boss up.
pilot_below = 1.0;
post_d   = 6.2;     // lid posts pressing on the PCB around the mounting holes (keep-out circle 6.4 mm)
clear    = 6.0;     // inside height above the PCB top (header body 5.1 mm + margin)
// lid plate: the labels are engraved label_d deep into it. 4.2 mm so that the channel labels at the front edge stay
// 0.6 mm clear of the housing's key slot, which reaches 2.4 mm up into the lid there.
lid_t    = 4.2;
lip_t    = 1.2;     // lid lip (locating only; the screws hold the lid)
lip_h    = 2.0;
lip_fit  = 0.3;     // clearance lip <-> wall
led_hole = 2.2;
// LED shroud: one block round both LEDs hangs from the lid, each LED window bored through it, so each LED lights only
// its own window (without it the other window lit up too). It ends led_shroud_z above the PCB, over the LEDs (KT-0603R
// 0.6 +-0.1 mm high) and the 0603 resistors beside them; led_shroud_wall round the windows (1.8 mm between them).
led_shroud_z = 1.0;  led_shroud_wall = 1.2;
sw_h     = 1.5;     // TS-1187A-B-A-B height (LCSC C318884)
// mount: frame around the bottom of the case (frame_c clearance to the wall, frame_t thick, frame_h high: below
// the USB-C plug and the sensor header's housing), and on the left and right a flexure arm (arm_w wide, arm_t thick)
// standing from a foot (foot_t) with a flex gap behind it; its hook reaches hook_d over the lid's edge, hook_c above
// the lid. The arm springs out by hook_d while the case is pressed in from above (45 deg lead-in on the hook).
frame_c = 0.3;  frame_t = 2.5;  frame_h = 4.0;
// arm_t 2.25 keeps the force to spring the arm out at about 14 N (it grows with arm_t^3 / length^3)
arm_w = 10.0;  arm_t = 2.25;  foot_t = 1.6;  flex_g = 1.6;  arm_slot = 0.8;
hook_d = 1.0;  hook_c = 0.2;  hook_tip = 1.2;
// screw ears: two on each side of the frame, one before and one after the arm (ear_dy from the arm's centre);
// ear_edge = hole centre from the frame's outer face (room for a 6 mm screw head)
ear_t = 4.0;  ear_w = 10.0;  ear_hole = 3.4;  ear_edge = 3.5;  ear_dy = 11.0;
// MODE flexure
// 2.0 mm thick: 0.8 mm left under the engraved MODE label. The force to press it grows with tongue_t^3 and falls
// with the cube of the length to the hinge, so the hinge is 30.5 mm from the switch (about 2 N at the free end, as
// with 1.4 mm and 21.5 mm). The label ends far before the hinge (a groove across the bending line would start a crack).
tongue_w = 7.0;  tongue_t = 2.0;  tongue_free = 3.0;  tongue_hinge = 30.5;  slot = 0.8;
stem_d = 4.0;  stem_gap = 0.3;   // stem rests 0.3 mm above the switch
// BOOT / RESET pin holes
pin_hole = 2.0;  pin_tube_od = 4.0;  pin_tube_gap = 0.8;
// USB-C plug overmold: at most 12.35 x 6.5 mm (USB Type-C specification), centred on the receptacle about
// 1.6 mm above the PCB top -> 3.25 mm above / below that centre; the notch leaves about 0.4 mm around it
usb_cut_w = 13.2; usb_cut_below = 2.2;
usb_overmold_top = 5.4;                  // above PCB top
hdr_cut_w = 11.6; hdr_cut_below = 0.4;   // 2x4 female housing (Dupont) 10.2 x 5.1 mm
hdr_top   = 5.6;
hdr_h = 5.1;  hdr_zc = 2.54;             // housing height, its centre above the PCB top (between the pin rows)
// polarised housings: a key hdr_key_w wide stands hdr_key_h out of the middle of one face of the housing, from the
// mating end back. The housing goes in key up only (towards the lid): the slot for the key is above the housing,
// through the lid's tab into the lid plate (open at the front of the lid); the base wall has none.
// Play: hdr_key_c to the sides and past the mating end (covers the lid's 0.3 mm play on the screws), hdr_key_cz in
// height.
hdr_key_w = 5.0;  hdr_key_h = 3.0;  hdr_key_c = 0.5;  hdr_key_cz = 0.3;
// sensor header J1 (KiCad PinHeader_2x04_P2.54mm_Horizontal): plastic body 10.16 wide, 2.54 deep, 5.08 high,
// 0.22 mm in from the board edge; pins stick out 5.78 mm beyond the edge. USB-C receptacle J2: 8.94 wide,
// 7.3 deep, 3.25 high, front 0.5 mm beyond the board edge. Used for the assembly preview and the lip cut-out.
j1_body = [10.16, 2.54, 5.08];  j1_edge = 0.22;  j1_pins = 5.78;
// The cavity reaches further past the board's J1 edge, so that the header's pins end pin_recess inside the case's
// outer face: bare pins sticking out of the case are sharp. (The JLC/LCSC model of C492432 has the same 6.0 mm of
// pin past its body as the KiCad header, so its pins also end j1_pins beyond the edge.)
pin_recess = 1.5;
j2_body = [8.94, 7.3, 3.25];    j2_out = 0.5;
// lid labels: letter sizes (mm), engraving depth. The letters are holes in the first layers of the lid: the grooves
// (strokes, about 0.5-0.6 mm) and the plastic walls between the letters (at least 0.65 mm = three 0.22 mm lines, as
// the first layer's elephant-foot compensation eats into them) both have to print. Letters are spaced by label_sp;
// label_grow widens the strokes on each side at the cost of the walls. Channel digits are narrowed to label_dig_sx
// to fit the 2.54 mm pin pitch.
label_btn = 3.5;  label_col = 2.3;  label_small = 3.0;  label_ch = 3.0;  label_dig = 3.2;  label_dig_sx = 0.85;
label_name = 6;
label_d = 1.2;     // engraving depth = 6 layers of 0.2 mm (1.18 mm = a 0.1 mm first layer and nine 0.12 mm layers)
label_grow = 0;  label_sp = 1.15;
label_led_dy = 1.7;   // SW / PC sit this much above their LEDs: SW keeps 0.8 mm of plastic to the lower left counterbore
label_ch_edge = 1.0;  // channel labels: plastic between the digits and the lid's front face

pcb_z  = floor_t + standoff;        // PCB bottom = boss top
top_z  = pcb_z + PCB_T;             // PCB top
wall_z = top_z + clear;             // base wall top = lid bottom
lid_top = wall_z + lid_t;
cb_depth = head_k + cb_below;
cb_flare = cb_depth - lid_t + cb_wall;                  // widened post below the lid plate, then the taper
cb_taper = (cb_d + 2 * cb_wall - post_d) / 2;
screw_tip = lid_top - cb_depth - screw_len;             // head on the counterbore floor
pilot_z = screw_tip - pilot_below;                      // pilot bottom, in the floor
engage = pcb_z - screw_tip;         // thread length in the boss
hdr_key_hi = top_z + hdr_zc + hdr_h / 2 + hdr_key_h + hdr_key_cz;   // top of the key slot in the lid
// the channel labels lie over the key slot
assert(lid_top - label_d - hdr_key_hi >= 0.5 - 1e-6, "less than 0.5 mm of the lid left between the labels and the housing's key slot");
// floor under the screw tip: at least 1.5 mm (0.7 was too thin, see floor_t); the pilot's bottom stays closed
assert(screw_tip >= 1.5 - 1e-6, "screw too long for the floor (raise floor_t or standoff)");
assert(pilot_z >= 0.8 - 1e-6, "pilot too close to the bottom (reduce pilot_below)");
assert(engage >= 4, "screw too short: less than 4 mm in the boss");
assert(gap + HOLES[0][0] - (cb_d / 2 + cb_wall) >= lip_fit, "widened post reaches the base wall");
assert(cb_flare + cb_taper < clear - 2, "widened post too low over the PCB");
assert(cb_depth + 2 * cb_step < lid_t + cb_flare, "counterbore bridge steps reach below the widened post");
assert(tongue_t - label_d >= 0.8, "less than 0.8 mm of the MODE tongue left under the label");
assert(btn("MODE")[0] + tongue_hinge < in_w - lip_fit - lip_t - 1, "MODE hinge reaches the lid's lip");
// the sensor header's pins (0.64 mm) stand up next to the PC LED; 0.3 mm play of the lid on the screws + 0.3 mm
assert(max([for (l = LEDS) P(l[0], l[1])[0]]) + led_hole / 2 + led_shroud_wall + 0.32 + 0.6 <= hdr_col(0),
       "LED shroud too close to the sensor header's pins");
echo(str("M3 x ", screw_len, " pan head: ", engage, " mm in the boss, floor under the tip ", screw_tip,
         " mm, pilot ", pilot_below, " mm deeper (", pilot_z, " mm floor under it), head top ", cb_below,
         " mm below the lid; case ", lid_top, " mm high"));

hdr_ext = max(0, j1_pins + pin_recess - gap - wall);   // extra cavity length at the J1 end
oy = gap + hdr_ext;                                     // board's J1 edge from the cavity's inner wall
in_w = PCB_W + 2 * gap;  in_h = PCB_H + 2 * gap + hdr_ext;
out_w = in_w + 2 * wall; out_h = in_h + 2 * wall;
r_in = PCB_R + gap;  r_out = r_in + wall;

// board (y down, origin top-left) -> case (y up, origin at the inner cavity's bottom-left)
function P(x, y) = [gap + x, oy + (PCB_H - y)];
function btn(name) = [for (b = BUTTONS) if (b[2] == name) P(b[0], b[1])][0];
function hdr_col(k) = gap + J1_X - 1.5 * 2.54 + 2.54 * k;   // x of the sensor header's pin column for CH k

// engraved into the lid top, `label_d` deep, vertically centred on pos; sx narrows the letters, sp spaces them
module label(t, size, pos, ha = "left", sx = 1, sp = label_sp) {
    translate([pos[0], pos[1], lid_top - label_d]) linear_extrude(label_d + 0.5)
        offset(r = label_grow, $fn = 16) scale([sx, 1])
            text(t, size = size, halign = ha, valign = "center", spacing = sp, font = "Liberation Sans:style=Bold");
}

module rrect(w, h, r, z) {
    linear_extrude(z) offset(r = r) offset(delta = -r) square([w, h]);
}

// ---- mount (drawn for the left side; both_sides() mirrors it to the right) ----
xa_in  = -wall - frame_c;                   // arm's inner face (= frame's inner face)
xa_out = xa_in - arm_t;                     // arm's outer face
xf_out = xa_in - frame_t;                   // frame's outer face
ear_x  = xf_out - ear_edge;                 // ear hole centre
arm_yc = in_h / 2;                          // arm centre along the side
hook_z = lid_top + hook_c;                  // underside of the hook
arm_top = hook_z + hook_tip + hook_d + frame_c;   // top of the 45 deg lead-in
arm_len = hook_z - foot_t;                  // free length of the flexure
assert(frame_h < top_z - usb_cut_below, "mount frame reaches the USB-C notch");
assert(flex_g > hook_d + 0.3, "flex gap too small for the hook");
assert(xa_out - flex_g < xf_out, "flex gap must reach past the frame");
assert(ear_dy - ear_w / 2 > arm_w / 2 + arm_slot, "ears overlap the arm");
echo(str("mount: ", out_w + 2 * (-ear_x - wall + ear_w / 2), " x ", out_h + 2 * (frame_c + frame_t), " x ", arm_top,
         " mm, ear holes ", in_w - 2 * ear_x, " x ", 2 * ear_dy, " mm apart; arm strain at the snap ",
         1.5 * arm_t * hook_d / (arm_len * arm_len) * 100, " %, force about ",
         3 * 3500 * arm_w * pow(arm_t, 3) / 12 * hook_d / pow(arm_len, 3), " N per arm (PLA, E 3.5 GPa)"));

module both_sides() { children(); translate([in_w, 0, 0]) mirror([1, 0, 0]) children(); }

module case_outline(grow) {   // outer outline of the case, grown by `grow`
    translate([-wall, -wall]) offset(r = r_out + grow) offset(delta = -r_out) square([out_w, out_h]);
}

module mount() {
    difference() {
        union() {
            linear_extrude(frame_h) difference() { case_outline(frame_c + frame_t); case_outline(frame_c); }
            both_sides() hull() {                      // ear pad on each side, around the arm's foot
                for (s = [-1, 1]) translate([ear_x, arm_yc + s * ear_dy, 0]) cylinder(d = ear_w, h = ear_t);
                translate([ear_x, arm_yc - ear_dy, 0]) cube([xf_out + 0.5 - ear_x, 2 * ear_dy, ear_t]);
            }
        }
        both_sides() {
            // flex gap behind the arm and slots beside it, down to the foot
            translate([xa_out - flex_g, arm_yc - arm_w / 2 - arm_slot, foot_t])
                cube([xa_in - (xa_out - flex_g) + 0.01, arm_w + 2 * arm_slot, ear_t]);
            for (s = [-1, 1]) translate([ear_x, arm_yc + s * ear_dy, -1]) cylinder(d = ear_hole, h = ear_t + 2);
        }
    }
    // arm and hook in one profile: flat underside over the lid (overhang hook_d + frame_c), 45 deg lead-in on top.
    // (the arm's inner face is 0.05 mm behind the frame's: faces in one plane leave bad edges in the STL)
    both_sides() translate([0, arm_yc + arm_w / 2, 0]) rotate([90, 0, 0]) linear_extrude(arm_w) polygon([
        [xa_out, 0], [xa_in - 0.05, 0], [xa_in - 0.05, hook_z], [-wall + hook_d, hook_z],
        [-wall + hook_d, hook_z + hook_tip], [xa_in - 0.05, arm_top], [xa_out, arm_top]]);
}

// the bosses: each corner of the cavity filled from both walls up to the boss and rounded round the pilot.
// Grown 0.5 mm into the walls (faces in one plane leave bad edges in the STL).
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
                translate([-wall, -wall, 0]) rrect(out_w, out_h, r_out, wall_z);
                translate([0, 0, floor_t]) rrect(in_w, in_h, r_in, wall_z);             // cavity
                // connector notches, open to the top; lid tabs close them above the plug / housing
                translate([gap + USB_X - usb_cut_w / 2, in_h - 0.1, top_z - usb_cut_below])
                    cube([usb_cut_w, wall + 0.2, wall_z]);
                translate([gap + J1_X - hdr_cut_w / 2, -wall - 0.1, top_z - hdr_cut_below])
                    cube([hdr_cut_w, wall + 0.2, wall_z]);
            }
            bosses();
        }
        // pilots through the boss and on into the floor (the screw tip is below the floor's top)
        for (h = HOLES) translate([P(h[0], h[1])[0], P(h[0], h[1])[1], pilot_z]) cylinder(d = pilot_d, h = pcb_z);
    }
}

module tongue_region(c, grow) {   // MODE flexure footprint (grow = slot width)
    translate([c[0] - tongue_free - grow, c[1] - tongue_w / 2 - grow]) square([tongue_free + tongue_hinge + grow, tongue_w + 2 * grow]);
}

module lid() {
    m = btn("MODE");
    // MODE stem: added after the tongue is thinned, so the thinning cut does not sever it
    translate([m[0], m[1], top_z + sw_h + stem_gap]) cylinder(d = stem_d, h = wall_z + lid_t - tongue_t - (top_z + sw_h + stem_gap) + 0.01);
    difference() {
        union() {
            translate([-wall, -wall, wall_z]) rrect(out_w, out_h, r_out, lid_t);
            translate([0, 0, wall_z - lip_h]) difference() {                              // locating lip
                translate([lip_fit, lip_fit, 0]) rrect(in_w - 2 * lip_fit, in_h - 2 * lip_fit, r_in - lip_fit, lip_h);
                translate([lip_fit + lip_t, lip_fit + lip_t, -0.1])
                    rrect(in_w - 2 * (lip_fit + lip_t), in_h - 2 * (lip_fit + lip_t), max(0.2, r_in - lip_fit - lip_t), lip_h + 0.2);
            }
            translate([gap + USB_X - usb_cut_w / 2 + lip_fit, in_h - lip_fit - lip_t, top_z + usb_overmold_top])
                cube([usb_cut_w - 2 * lip_fit, wall + lip_t + lip_fit, wall_z - top_z - usb_overmold_top]);
            translate([gap + J1_X - hdr_cut_w / 2 + lip_fit, -wall, top_z + hdr_top])
                cube([hdr_cut_w - 2 * lip_fit, wall + lip_t + lip_fit, wall_z - top_z - hdr_top]);
            for (h = HOLES) translate([P(h[0], h[1])[0], P(h[0], h[1])[1], 0]) {
                translate([0, 0, top_z]) cylinder(d = post_d, h = clear + 0.01);
                // widened round the counterbore; the taper prints without supports (the lid prints upside down)
                translate([0, 0, wall_z - cb_flare]) cylinder(d = cb_d + 2 * cb_wall, h = cb_flare + 0.01);
                translate([0, 0, wall_z - cb_flare - cb_taper]) cylinder(d1 = post_d, d2 = cb_d + 2 * cb_wall, h = cb_taper + 0.01);
            }
            for (n = ["BOOT", "RESET"]) translate([btn(n)[0], btn(n)[1], top_z + sw_h + pin_tube_gap])
                cylinder(d = pin_tube_od, h = wall_z - (top_z + sw_h + pin_tube_gap) + 0.01);
            hull() for (l = LEDS) translate([P(l[0], l[1])[0], P(l[0], l[1])[1], top_z + led_shroud_z])
                cylinder(d = led_hole + 2 * led_shroud_wall, h = clear - led_shroud_z + 0.01);
        }
        // the locating lip hangs 2 mm down, lower than the top of the sensor header's body (5.08 mm), which
        // stands at the board edge: no lip across the header notch (the tab above the housing stays)
        translate([gap + J1_X - hdr_cut_w / 2 + lip_fit, -0.1, wall_z - lip_h - 0.1])
            cube([hdr_cut_w - 2 * lip_fit, lip_fit + lip_t + 0.2, top_z + hdr_top - (wall_z - lip_h - 0.1)]);
        // slot for the housing's key, from the front of the lid to hdr_key_c past the housing's mating end
        translate([gap + J1_X - hdr_key_w / 2 - hdr_key_c, -wall - 0.1, top_z + hdr_top - 0.1])
            cube([hdr_key_w + 2 * hdr_key_c, wall + 0.1 + oy + j1_edge + hdr_key_c, hdr_key_hi - (top_z + hdr_top - 0.1)]);
        // screw holes through lid and posts, counterbore for the head at the top, and under its floor the two bridge
        // steps (see cb_step): a slot across the counterbore, then a square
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
        // pin holes
        for (n = ["BOOT", "RESET"]) translate([btn(n)[0], btn(n)[1], top_z]) cylinder(d = pin_hole, h = clear + lid_t + 1);
        // MODE flexure: U-shaped slot through the lid, tongue thinned from below
        translate([0, 0, wall_z - lip_h - 0.1]) linear_extrude(lid_t + lip_h + 0.2) difference() {
            tongue_region(m, slot);     // grown footprint ends at the hinge line too, so the U is open there
            tongue_region(m, 0);
        }
        translate([0, 0, wall_z - 0.1]) linear_extrude(lid_t - tongue_t + 0.1) tongue_region(m, 0);
        for (l = LEDS) translate([P(l[0], l[1])[0], P(l[0], l[1])[1], top_z]) cylinder(d = led_hole, h = clear + lid_t + 1);
        lid_labels();   // engraved
    }
}

// Lid labels. The lid prints top face down, so the letters are holes in its first layers. No label smaller than
// 2.8 mm, each one on its own, next to its part, and clear of the counterbores.
module lid_labels() {
    //   buttons: one column right of the pin holes; MODE on the tongue itself (press on the label)
    for (n = ["BOOT", "MODE", "RESET"]) label(n, label_btn, [btn(n)[0] + label_col, btn(n)[1]]);
    //   LEDs: each name on the outer side of its LED ("SW  o o  PC"), a little above it (the SW label would
    //   otherwise run under the head of the lower left screw)
    let (lx = [for (l = LEDS) P(l[0], l[1])[0]]) for (l = LEDS) {
        p = P(l[0], l[1]);
        outer = p[0] == min(lx) ? -1 : 1;
        label(l[2], label_small, [p[0] + outer * (led_hole / 2 + 0.8), p[1] + label_led_dy], outer < 0 ? "right" : "left");
    }
    //   sensor header: along the front edge, over the housing, the channel number above each pin column
    //   (CH0 = leftmost column), "CH" before them; the digits end label_ch_edge from the lid's front face
    ch_y = -wall + label_ch_edge + label_dig / 2;
    for (k = [0 : 3]) label(str(k), label_dig, [hdr_col(k), ch_y], "center", label_dig_sx);
    label("CH", label_ch, [hdr_col(0) - 1.9, ch_y], "right");
    //   name in the free upper half
    label("KTaiko", label_name, [gap + in_w / 2, oy + 37], "center", sp = 1.08);
}

module pcb() {
    color("darkgreen") difference() {
        translate([gap, oy, pcb_z]) rrect(PCB_W, PCB_H, PCB_R, PCB_T);
        for (h = HOLES) translate([P(h[0], h[1])[0], P(h[0], h[1])[1], pcb_z - 1]) cylinder(d = 3.2, h = 4);
    }
    for (b = BUTTONS) translate([btn(b[2])[0] - 2.55, btn(b[2])[1] - 2.55, top_z]) color("black") cube([5.1, 5.1, sw_h]);
    // connectors, to check the lid against them in the assembly view
    color("dimgray") translate([gap + J1_X - j1_body[0] / 2, oy + j1_edge, top_z]) cube(j1_body);
    color("gold") for (i = [0 : 3], k = [0, 1])
        translate([gap + J1_X - 3.81 + 2.54 * i - 0.32, oy - j1_pins, top_z + 1.27 + 2.54 * k - 0.32])
            cube([0.64, j1_pins + j1_edge + j1_body[1], 0.64]);
    color("silver") translate([gap + USB_X - j2_body[0] / 2, oy + PCB_H + j2_out - j2_body[1], top_z]) cube(j2_body);
}

if (part == "base") base();
else if (part == "lid") translate([0, 0, lid_top]) rotate([180, 0, 0]) lid();   // printed top face down, no supports
else if (part == "mount") mount();                                            // as drawn, no supports
else if (part == "assembly") {
    base(); pcb();
    color("lightgrey", 0.5) lid();
    color("steelblue") mount();
}
