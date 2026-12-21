# KTaiko case for board rev 0.3 (3D print)

The case for the rev 0.3 board ([`hardware/archive/rev0.3/`](../../../hardware/archive/rev0.3/)).
`ktaiko_case.scad` (OpenSCAD 2021.01) + `board_dims.scad` (the rev 0.3 board's hole / button / LED / connector
positions, generated from that board by `hardware/tools/export_case_dims.py` and not regenerated).
Licence: Apache-2.0.

| File | Part | Print |
|---|---|---|
| `stl/ktaiko_base.stl` | tray with 4 screw bosses (pilot holes) filling its corners, USB-C and sensor-header notches | as exported, no supports, infill 100 % |
| `stl/ktaiko_lid.stl` | lid with 4 counterbored screw holes and posts, MODE flexure button, BOOT/RESET pin holes, LED windows, engraved labels | as exported (top face down), no supports |
| `stl/ktaiko_mount.stl` | mount: screwed into the drum, the case clicks into it (optional, see [Mount](#mount)) | as exported, no supports |

There are no loose parts: the MODE button is part of the lid.

Export: `openscad -D 'part="base"' -o stl/ktaiko_base.stl ktaiko_case.scad` (same for `lid` and `mount`).
OpenSCAD prints the screw engagement and the floor left under the screw (`ECHO: "M3 x 14 pan head: 6.9 mm in the boss,
floor under the tip 1.9 mm ..."`) and the mount's size and force, and refuses a screw length that does not fit.

Preview images: `openscad --render --imgsize=1200,900 --camera=24,24,4,55,0,25,200 -o preview_assembly.png ktaiko_case.scad`,
`openscad -D 'part="base"' --render --imgsize=900,600 --camera=24,24,4,55,0,25,165 -o preview_base.png ktaiko_case.scad`,
for the underside of the lid `openscad -D 'part="lid"' --render --imgsize=1200,900 --camera=24,-26,4,55,0,25,105
-o preview_lid_bottom.png ktaiko_case.scad`, and for the mount `openscad -D 'part="mount"' --render --imgsize=900,600
--camera=21,26,4,55,0,25,190 -o preview_mount.png ktaiko_case.scad`. The assembly preview shows the case in the mount.

## Assembly
1. Solder J1 (2x4 right-angle header) to the board.
2. Lower the board into the base (the header pins pass through the open notch in the wall).
3. Put the lid on and fix everything with **4x M3x14 pan head** through the lid corners: each screw passes the
   lid, the lid's inner post, the PCB and taps into the 2.6 mm pilot hole of the base boss (6.9 mm of thread).
   The posts press the PCB onto the bosses, so one set of screws holds lid, board and base.
   Do not over-tighten — the thread is cut in plastic.
   The heads sit in counterbores (6.2 mm across, 4.7 mm deep) and stay below the lid top: a 2.4 mm high head
   (ISO 7045, the highest) 2.3 mm below, a lower head further down. The screw ends in the floor, 1.9 mm above the
   bottom; the pilot goes 1 mm further (0.9 mm above the bottom), so the screw never stands on its bottom (that
   would push the floor out and pull the boss up).
   With M3x12 the case can be 2 mm lower: `screw_len = 12`, `standoff = 3.2` (18.6 mm high).
4. To open the case, remove the 4 screws.

## Mount
Two ways to fix the case in the drum:
- **Double-sided tape**: stick the bottom of the case down. The mount is not needed.
- **Mount**: screw `ktaiko_mount.stl` into the drum with 4 M3 screws or 3 mm wood screws (ears 4 mm thick,
  3.4 mm holes, 58.9 mm apart across and 22 mm along), then press the case in from above.

The case has nothing for the mount, so it looks the same either way. The mount is:
- a frame around the bottom of the case (2.5 mm thick, 4 mm high, 0.3 mm clearance), low enough to pass under the
  USB-C plug and the sensor header's housing; it holds the case sideways. The case stands on the drum inside it.
- on the left and the right, a flexure arm (10 mm wide, 2.25 mm thick) standing from a foot in the ear pad, with a
  1.6 mm gap behind it. Its hook reaches 1 mm over the edge of the lid, 0.2 mm above it, away from the screws and
  the labels.
- To fit the case, press it down into the frame: the 45 deg lead-in on the hooks pushes the arms out, and they
  click back over the lid. The flat underside of the hooks holds the case; a pull on the cables does not open them.
- To take the case out, pull both arms outwards at the top and lift the case. No tool, and the screws stay in the
  drum.
- Estimate for PLA (calculated): about 14 N per arm to spring it out, 0.9 % strain at the snap. PETG is tougher
  and lasts longer here too.

Mount size: 68.9 x 63.28 mm with the ears; the frame is 4 mm high and the arms reach 23.3 mm (2.7 mm above the lid).

## Buttons
- **MODE**: press the "MODE" label; it is engraved on the tongue, in line with BOOT and RESET. The tongue is a
  flexure (U-shaped slot, 2.0 mm thick, so 0.8 mm is left under the letters; hinge 30.5 mm to the right of the
  switch, 12 mm past the end of the label so no groove crosses the bending line); the stem under its left
  end presses the switch. Estimated force, switch included: about 2 N at the left end of the tongue, 3-5 N on the
  left half of the label (more further right); 0.2-0.3 % strain at the hinge; PLA, calculated. PETG flexes
  better and lasts longer than PLA.
- **BOOT / RESET**: 2 mm pin holes with guide tubes; press with a paper clip or SIM pin. They are only needed
  for firmware updates (hold BOOT, press RESET), so they cannot be pressed by accident while playing.

## Dimensions and assumptions
- Outside about 46.3 x 57.68 x 20.6 mm, lid plate 4.2 mm; board 41.5 x 48 mm sits 5.2 mm above a 3.6 mm floor (the height that lets
  an M3x14 pan head sink into the lid and end in the floor). The floor is what stays under the screw tip: with a
  2.4 mm floor (0.7 mm under the tip) the screw pushed the bottom of a printed case out into a bulge.
- Bosses: each fills the corner of the cavity from both walls up to the boss (6.5 mm round the pilot), from the floor
  up to the PCB, so the screw's pull and turn go into the walls (a free-standing boss broke off at its foot and came
  out on the screw). A slicer fills such a block with sparse infill round the pilot, so the base is printed at
  100 % infill.
- Lid posts: 6.2 mm where they press on the PCB (keep-out around the mounting holes), widened to 8.2 mm round the
  counterbore under the lid plate, with a 45 deg taper between (prints without supports, upside down).
- Counterbore floor: the lid prints top face down, so a flat floor round the clearance hole would hang in the air.
  It is built as two bridge steps, 0.36 mm each: the first spans the counterbore and leaves a 3.4 mm slot, the
  second spans the slot and leaves a 3.4 mm square, then the round hole follows. Each bridge is held at both ends,
  so no supports are needed; the head rests on the first step.
- Inside height above the PCB: 6.0 mm (header body 5.1 mm).
- USB-C notch 13.2 mm wide, from 2.2 mm below to 5.4 mm above the PCB top: room for the largest plug overmold the
  USB Type-C specification allows (12.35 x 6.5 mm, centred on the receptacle) with about 0.4 mm around it. The
  receptacle is 3.25 mm high above the PCB (LCSC 3D model of C165948).
- Sensor header notch 11.6 mm wide for a 2x4 Dupont housing (10.2 x 5.1 mm). The lid's locating lip is left out
  above the header: it hangs 2 mm down and would otherwise sit on the header body (5.08 mm high at the board edge).
- Sensor header end: the case reaches 4.88 mm further past the board's edge there than on the other sides, so that
  the header's pins (5.78 mm beyond the edge) end 1.5 mm inside the case's outer face (`pin_recess`) instead of
  sticking out. A plugged-in housing goes 7.5 mm into the case, up to the header's body.
- Polarised housings: a 6.0 mm slot above the housing (into the lid) takes a key up to 5 mm wide and 3 mm high in
  the middle of its face, so a keyed housing goes in key up only (the base wall has no slot). The lid keeps 1.8 mm
  over the slot (0.6 mm under the channel numbers); the slot shows at the front of the lid.
- The assembly preview shows the board's connectors (J1 body and pins, J2), so the lid can be checked against them.
- Lid labels are engraved 1.2 mm deep (six 0.2 mm layers) and 3.0-3.5 mm high (the lid prints top face down,
  so the letters are holes in its first layers). The letters are spaced out so that at least 0.65 mm of plastic
  (three 0.22 mm lines) stays between them; the grooves are about 0.5-0.6 mm wide. Each label is
  next to its part: BOOT / MODE / RESET in one column (MODE on the tongue), SW / PC on the outer side of their
  LEDs, a little above them so that 0.8 mm of plastic stays between SW and the counterbore, the channel numbers along the front edge, above
  the sensor header's pin columns (narrowed to fit the 2.54 mm pitch).
- Tact switch height 1.5 mm (LCSC C318884 data). MODE stem rests 0.3 mm above it; pin guide tubes end 0.8 mm above.
- LED windows (2.2 mm) are bored through a block hanging from the lid to 1.0 mm above the PCB (red KT-0603R
  0.6 ±0.1 mm high), to keep each LED's light out of the other window; 1.8 mm of wall between them.

## Adjusting the fit
- Fit tolerances (gap 0.4 mm board-to-wall, 0.3 mm lid lip) depend on the printer; adjust `gap`, `lip_fit`.
- Pilot hole 2.6 mm (PLA/PETG): 2.5 if the screws hold loosely, 2.7 if they are hard to turn (`pilot_d`).
- Counterbore: if the heads do not go in, raise `cb_d` (6.4). Its depth is `head_k` + `cb_below` (2.4 + 2.3);
  with lower heads the screw goes further in, so set `head_k` to your screws' head height. Each bridge step under the counterbore must be at least
  one layer: with layers thicker than 0.36 mm, raise `cb_step`.
- Housing key: if a bigger key does not go in, set `hdr_key_w` / `hdr_key_h` to its size (`hdr_key_h` 3.1 at most).
- LED block: if the other window still lights up, lower `led_shroud_z` (not below 0.8: the resistors under it are 0.55 high).
- MODE flexure stiffness and stroke: if it is too stiff, raise `tongue_hinge` (33, the most that fits); too soft,
  raise `tongue_t` (2.2); if it does not reach the switch, reduce `stem_gap` (0.1).
- Mount: if the case is tight in the frame, raise `frame_c` (0.4); if the arms are too stiff, reduce `arm_t` (1.8);
  if the case rattles under the hooks, reduce `hook_c` (0.1).
