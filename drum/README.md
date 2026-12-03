# AT3040 sensor lock (3D print)

<img src="preview_at3040_lock.png" width="480" alt="AT3040 sensor lock, as printed">

Holds an AT3040 piezo sensor against the drum board. It is a redesign of the
[HIDtaiko sensor lock](https://github.com/kasasiki3/HIDtaiko/tree/master/drumhead/AT3040sensor_look)
by kasashiki, changed so that it prints without supports. The pocket for the sensor and the screw positions
(57.5 mm apart) are the same as the original, so holes already drilled in the board still fit.

`at3040_lock.scad` (OpenSCAD 2021.01). Licence: Apache-2.0, like the original.

| File | Print |
|---|---|
| `stl/at3040_lock.stl` | as exported (plate face down), no supports. PLA, 0.2 mm layers |

## Changes from the original
- The mounting ears are solid from the board up to the plate. In the original they are thin flanges at board
  level, which hang in the air when the part is printed plate down (and the plate itself needs supports when
  it is printed the other way up).
- Round M3 clearance holes (3.4 mm) instead of the hexagonal holes, with a 6.8 mm counterbore for the screw
  head. The bottom of the counterbore is a 45° cone, so it needs no support either; pan, cap and countersunk
  heads all seat on it.
- The bottom cable opening runs straight across, which removes a thin, sharp piece of wall at its corners.

## Mounting
Place the sensor in the pocket with its cable through one of the openings, put the lock over it and fix it with
**2x M3x10** (as in the HIDtaiko guide). The head sits below the plate surface; a 10 mm screw goes about 8 mm
into the board.

## Adjusting
Parameters at the top of `at3040_lock.scad`: `hole_d` (screw hole), `head_d` (counterbore), `pocket_h`
(height of the sensor under the plate), `screw_len`. OpenSCAD prints how far the screw goes into the board
(`ECHO: "M3 x 10 (pan head): 7.95 mm into the board"`).

Export: `openscad -o stl/at3040_lock.stl at3040_lock.scad` (`-D 'part="use"'` gives the part as mounted).
Preview image: `openscad --render --imgsize=1200,900 --camera=0,0,3,55,0,25,120 -o preview_at3040_lock.png at3040_lock.scad`.
