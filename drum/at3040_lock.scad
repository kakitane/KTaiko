// SPDX-FileCopyrightText: 2026 kakitane
// SPDX-FileCopyrightText: 2023 kasashiki
//
// SPDX-License-Identifier: Apache-2.0

// AT3040 sensor lock (OpenSCAD 2021.01): holds an AT3040 piezo sensor against the drum board.
// Redesigned from the HIDtaiko part drumhead/AT3040sensor_look (https://github.com/kasasiki3/HIDtaiko)
// so that it prints without supports, plate face down:
//   - the mounting ears are solid from the board to the plate top (the original ears were thin flanges
//     at board level, which overhang when the part is printed plate down)
//   - round M3 clearance holes with a counterbore for the head and a 45 degree seat (self-supporting)
// The sensor pocket, the cable openings and the screw positions (57.5 mm apart) are the original ones.
// Model coordinates: z = 0 is the drum board, the sensor sits in the pocket, the plate presses on it.
// Render:  openscad -o stl/at3040_lock.stl at3040_lock.scad      (part = "print": plate on the bed)

part = "print";         // print (plate face down, as exported) | use (as mounted on the board)

// ---- parameters (FDM, 0.4 mm nozzle) ----
pocket_h = 5.3;     // board to the underside of the plate (sensor height)
plate_t  = 1.5;     // plate pressing on the sensor
lip_h    = 2.0;     // wall left above the cable openings
hole_x   = 28.75;   // screw positions +-hole_x on the x axis
hole_d   = 3.4;     // M3 clearance
head_d   = 6.8;     // counterbore for the screw head (pan, cap or countersunk M3; JIS truss head is 6.9 mm)
seat_z   = 1.0;     // bottom of the 45 degree seat (the seat widens from hole_d to head_d above it)
boss_r   = 5.2;     // ear radius around the screw
screw_len = 10;     // M3 x 10, as in the HIDtaiko guide

total_h = pocket_h + plate_t;
cone_h  = (head_d - hole_d) / 2;
$fn = 64;

// outline of the plate (top face of the original part, symmetric in x)
plate_pts = [[-25.863, -5.285], [-13.693, -8.984], [-9.44, -16.35], [9.44, -16.35], [13.693, -8.984],
             [25.863, -5.285], [22.976, 0], [13.44, 16.35], [-13.44, 16.35], [-22.976, 0]];

// sensor pocket: body (hexagon around the 30 mm housing) + slots for the sensor's own ears (to x = +-21.3)
pocket_pts = [[-8.574, -14.85], [8.574, -14.85], [12.673, -7.75], [14.405, -7.75], [20.155, -2],
              [21.309, 0], [20.155, 2], [13.912, 5.604], [8.574, 14.85], [-8.574, 14.85],
              [-13.912, 5.604], [-20.155, 2], [-21.309, 0], [-20.155, -2], [-14.405, -7.75],
              [-12.673, -7.75]];

// cable openings under the lips, on both sides (the sensor can face either way).
// Top: the original one; the side walls stay full height outside the 60 degree lines through (+-16.51, 4.104).
// Bottom: everything below y = -7.75. The original stopped at a 60 degree line there, which leaves a sharp
// sliver of wall at (+-13.7, -9.0) once the board-level flange is gone.
k = tan(30);
open_top = [[-16.51, 4.104], [16.51, 4.104], [16.51 - k * (20 - 4.104), 20], [-16.51 + k * (20 - 4.104), 20]];
open_bot = [[-30, -7.75], [30, -7.75], [30, -20], [-30, -20]];

head_seat_z = seat_z + (5.5 - hole_d) / 2;      // where a 5.5 mm pan head rests on the seat
engagement  = screw_len - head_seat_z;
echo(str("M3 x ", screw_len, " (pan head): ", engagement, " mm into the board"));
assert(part == "print" || part == "use", str("unknown part: ", part));
assert(head_seat_z + 2.4 < total_h, "the screw head would stand above the plate");
assert(boss_r - head_d / 2 >= 1.2, "the wall around the counterbore is too thin");

module ear2d() {
    // the ear joins the plate along its side; the lower point is the plate corner, so the outline stays clean
    hull() {
        translate([hole_x, 0]) circle(r = boss_r);
        polygon([[19, boss_r], [19, -5], [25.863, -5.285]]);
    }
}

module outline2d() {
    union() {
        polygon(plate_pts);
        ear2d();
        mirror([1, 0]) ear2d();
    }
}

// clearance hole, 45 degree seat and counterbore as one solid of revolution: separate cylinders and a cone
// that share circles leave sliver faces, i.e. non-manifold edges in the STL
module screw_hole() {
    rotate_extrude() polygon([[0, -1], [hole_d / 2, -1], [hole_d / 2, seat_z], [head_d / 2, seat_z + cone_h],
                              [head_d / 2, total_h + 1], [0, total_h + 1]]);
}

module lock() {
    difference() {
        linear_extrude(total_h) outline2d();
        translate([0, 0, -1]) linear_extrude(pocket_h + 1) polygon(pocket_pts);
        for (p = [open_top, open_bot])
            translate([0, 0, -1]) linear_extrude(pocket_h - lip_h + 1) polygon(p);
        for (s = [1, -1]) translate([s * hole_x, 0, 0]) screw_hole();
    }
}

if (part == "print")
    translate([0, 0, total_h]) rotate([180, 0, 0]) lock();     // a rotation, not a mirror: the pocket is not symmetric in y
else
    lock();
