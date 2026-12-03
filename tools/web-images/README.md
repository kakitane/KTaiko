# Home page pictures

`make.sh` makes the three pictures of the home page from the board and the case:

| Picture | From |
|---|---|
| `web/img/board_hero.webp` | `hardware/ktaiko.kicad_pcb`, rendered from the front left |
| `web/img/board_top.webp` | `hardware/ktaiko.kicad_pcb`, rendered from above |
| `web/img/case.webp` | `case/ktaiko_case.scad`: base, board and lid, without the mount |

Run it again after the board or the case changes:

```sh
sh tools/web-images/make.sh
```

It needs KiCad 10 (`kicad-cli`, and KiCad's own `python.exe`, which has Pillow), OpenSCAD 2021.01 in
`.toolchain/` and the 3D models of J2, SW1-SW3 and U3 (see [hardware/README.md](../../hardware/README.md)). Other locations: set `KICAD_BIN`, `PY` or
`OPENSCAD`. Intermediate files go to `tools/web-images/build/`.

What the renders change, for the pictures only (the board and case files are not changed):

- The solder mask is black and the silkscreen white (`black_board.py`).
- The case model is shown in light grey instead of OpenSCAD's yellow, on a transparent ground (`to_webp.py`).

The renders are not byte-for-byte reproducible, so CI does not compare them. `web/img/ktaiko_render_iso.png` (the
link preview image) is a copy of `hardware/reports/ktaiko_render_iso.png` and is checked by CI.
