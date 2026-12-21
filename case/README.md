# KTaiko case (3D print, rev 1.0, PETG)

`ktaiko_case.scad` (OpenSCAD 2021.01) + `board_dims.scad` (generated from the PCB by
`hardware/tools/export_case_dims.py`, so hole / button / LED / key / connector positions follow the layout).
Designed for **PETG** (`E ≈ 2.1 GPa`, `0.4 mm` nozzle, `0.2 mm` layer height). Licence: Apache-2.0.

The case for the rev 0.3 board is in [`archive/rev0.3/`](archive/rev0.3/).

| File | Part | Print |
|---|---|---|
| `stl/ktaiko_base.stl` | tray with 4 screw bosses, 3 internal PCB support pillars (diamond centres + `K2`/`K3` midpoint), local `J1` sensor pin shroud, USB-C (top wall) / USB-A (right wall) notches | as exported, no supports, infill 100 %, PETG |
| `stl/ktaiko_lid.stl` | lid with integrated PETG leaf-spring buttons (`0.8 mm` thick, `3.8 mm` wide straight cantilevers for all 13 buttons, `Ø6.0 mm` caps with `1..12` engraved `0.6 mm` deep above reinforced `Ø5.0 × 1.6 mm` underside pads and `45°` cones, `0.8 mm` slits with semicircular ends): tangential symmetrical arms for both 4×2 diamonds (`K5..K8` CW, `K9..K12` CCW) and `10.5 mm` straight cantilevers for `K1..K4` and `MODE`; `BOOT`/`RESET` `2.0 mm` pinholes & guide tubes; `PC`/`SW` LED windows & light-isolating shroud; 4 counterbored screw holes and posts; engraved labels (`KTaiko`, `MODE`, `BOOT`, `RESET`, `PC`/`SW`, `CH 3 2 1 0`) | as exported (top face down), no supports, PETG |
| `stl/ktaiko_mount.stl` | drum mount notched around the `J1` shroud with PETG snap arms (`arm_t = 2.6 mm`) (optional, see [Mount](#mount)) | as exported, no supports, PETG |

There are no loose parts: all 13 user buttons (`K1..K12` + `MODE`) are integrated PETG leaf-spring actuators in the lid.

Export: `openscad -D 'part="base"' -o stl/ktaiko_base.stl ktaiko_case.scad` (same for `lid` and `mount`; on Windows use `openscad.com` for synchronous CLI output).
OpenSCAD prints the screw engagement, floor thickness, and mount flexure metrics (`ECHO: "M3 x 14 pan head: 4.4 mm in boss, floor under tip 2 mm, pilot 0.8 mm deeper (1.2 mm floor), case 19.6 mm high, flex 0.8 mm"`, `ECHO: "mount: 101.4 x 78.4 x 22.3 mm, ear holes 91.4 x 22 mm apart; arm strain 1.17739 %, force ~15.3061 N per arm (PETG, E 2.1 GPa)"`) and checks all geometric clearances via `assert(...)`.

Preview images:
```sh
openscad --autocenter --viewall --imgsize=1200,900 -D 'part="assembly"' --camera=0,0,0,55,0,35,300 -o preview_assembly.png ktaiko_case.scad
openscad --autocenter --viewall --imgsize=1200,900 -D 'part="base"'     --camera=0,0,0,55,0,35,300 -o preview_base.png ktaiko_case.scad
openscad --autocenter --viewall --imgsize=1200,900 -D 'part="lid"'      --camera=0,0,0,55,0,35,300 -o preview_lid_bottom.png ktaiko_case.scad
openscad --autocenter --viewall --imgsize=1200,900 -D 'part="mount"'    --camera=0,0,0,55,0,35,300 -o preview_mount.png ktaiko_case.scad
```

## Assembly
1. Solder `J1` (2×4 right-angle header) and `J3` (USB-A receptacle) to the `F.Cu` side of the board.
2. Lower the board **`F.Cu`-up** (tactile switches, LEDs, `J1`, `J2`, `J3` facing upward; test pads `TP1..TP8` facing down) into the base tray so the `J1` pins enter the top-wall shroud, `J2` aligns with the USB-C notch, and `J3` sits flush in the right-wall notch.
3. Put the lid on and fix everything with **4× M3×14 pan head** screws through the lid corners: each screw passes through the lid, its inner post, and the PCB, tapping into the `2.6 mm` pilot hole of the base corner boss (`4.4 mm` thread engagement in PETG; the 3 internal base pillars support the PCB underside during switch presses). Do not over-tighten — the thread is cut in plastic.
4. To open the case, remove the 4 screws.

## Mount
Two ways to fix the case on/near the drum:
- **Double-sided tape**: stick the flat bottom of the case down.
- **Mount**: screw `ktaiko_mount.stl` down with 4 M3 screws or 3 mm wood screws (`3.8 mm` thick ears, `3.4 mm` holes, `91.4 mm` apart across × `22 mm` along), then press the case in from above. The top rail is notched around the `J1` shroud, and both `2.6 mm`-thick PETG flexure arms snap over the lid edges (`~15.3 N` per arm, `1.18%` strain) cleanly below the right-wall USB-A plug space.

Mount size: `101.4 × 78.4 mm` with ears; frame height `3.8 mm`, snap arms reach `22.3 mm` (`2.7 mm` above lid top).

## Dimensions and assumptions
- **Board (`F.Cu`-up)**: `74.0 × 68.0 × 1.6 mm`, supported `2.8 mm` above a `3.6 mm` base floor (`pcb_z = 6.4 mm`, `top_z = 8.0 mm`, clearing `B.Cu` test pads and THT pin tips).
- **Case outside**: `78.8 × 72.8 × 19.6 mm` (`wall = 2.0 mm`, `gap = 0.4 mm`, `clear = 8.2 mm` above `F.Cu` clearing the `7.64 mm` `J3` USB-A housing by `0.56 mm`, `lid_t = 3.4 mm`).
- **Integrated PETG leaf-spring buttons**: underside pocketed to `flex_t = 0.8 mm` (`4 × 0.2 mm` layers, `E ≈ 2.1 GPa`) with `Ø6.0 mm` caps (`1..12` engraved `0.6 mm` deep over reinforced `Ø5.0 × 1.6 mm` pads and `45°` cones leaving `1.0 mm` solid beneath), `3.8 mm` wide straight arms, `0.8 mm` slits (`2 × 0.4 mm` nozzle) with semicircular hinge-end reliefs, and `Ø3.6 mm` actuator stems resting `0.3 mm` above the `1.5 mm` tactile switches (`C318884`):
  - **4×2 diamonds (`K5..K8` left, `K9..K12` right, `r = 8.5 mm`)**: `10.2 mm` straight tangential arms (left CW, right CCW mirror).
  - **Top 4 row (`K1..K4`) & `MODE` (`SW2`)**: `10.5 mm` straight cantilevers (`K1..K4` anchored upward, `MODE` anchored toward the lid centre).
- **Screws & bosses**: `M3×14` pan head in `3.6 mm` deep counterbores (`6.2 mm` diameter, `1.2 mm` below lid top, two `0.36 mm` sacrificial bridge steps for support-free printing) give `4.4 mm` thread engagement in the PETG bosses and leave `2.0 mm` solid floor below the screw tip and `1.2 mm` below the pilot (`0.8 mm` extra pilot depth). Print the base at 100 % infill so the corner bosses are solid.
- **Buttons (`MODE` / `BOOT` / `RESET`)**: `MODE` (`SW2`) is a cantilever-actuated tactile switch centred above `K1..K4`; `BOOT` (`SW1`) and `RESET` (`SW3`) sit on `F.Cu` and are accessed from the lid top via `2.0 mm` pin holes, `4.0 mm` guide tubes, and engraved labels (`BOOT` / `RESET`).
- **Ports & LEDs**: USB-C (`J2`) and sensor header (`J1`) exit the top wall (`J1` inside a local shroud keeping its pins `1.5 mm` recessed, with an upward key slot for polarised housings); USB-A (`J3`) exits flush on the right wall. 0603 LEDs `D1` (`PC`) and `D2` (`SW`) shine upward into `2.2 mm` lid windows isolated by an internal shroud (`led_shroud_z = 1.0 mm` above `F.Cu`).
