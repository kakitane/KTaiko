# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

"""Copy of hardware/ktaiko.kicad_pcb for the home page renders only: a stackup with a black solder mask and white
silkscreen (render with --use-board-stackup-colors). The JLCImport models (J2, J3, SW1-SW3, U3) are referenced from the
project folder (${KIPRJMOD}), so the copy points at them by absolute path. The board file in hardware/ is not changed.

Usage: black_board.py <ktaiko.kicad_pcb> <output .kicad_pcb> <hardware/JLCImport.3dshapes (absolute)>
"""
import sys

MASK = "#101012F2"   # near-black, almost opaque, so the copper under it hardly shows

JLC_MODELS = "${KIPRJMOD}/JLCImport.3dshapes/"

STACKUP = """\t(setup
\t\t(stackup
\t\t\t(layer "F.SilkS" (type "Top Silk Screen") (color "White"))
\t\t\t(layer "F.Paste" (type "Top Solder Paste"))
\t\t\t(layer "F.Mask" (type "Top Solder Mask") (color "{mask}") (thickness 0.01))
\t\t\t(layer "F.Cu" (type "copper") (thickness 0.035))
\t\t\t(layer "dielectric 1" (type "core") (color "FR4 natural") (thickness 1.51) (material "FR4") (epsilon_r 4.5) (loss_tangent 0.02))
\t\t\t(layer "B.Cu" (type "copper") (thickness 0.035))
\t\t\t(layer "B.Mask" (type "Bottom Solder Mask") (color "{mask}") (thickness 0.01))
\t\t\t(layer "B.Paste" (type "Bottom Solder Paste"))
\t\t\t(layer "B.SilkS" (type "Bottom Silk Screen") (color "White"))
\t\t\t(copper_finish "HAL lead-free")
\t\t\t(dielectric_constraints no)
\t\t)
"""


def main(src, dst, models):
    models = models.replace("\\", "/").rstrip("/")
    with open(src, encoding="utf-8") as f:
        s = f.read()
    if f'"{JLC_MODELS}' not in s:
        sys.exit(f"black_board.py: no {JLC_MODELS} model in {src}")
    s = s.replace(f'"{JLC_MODELS}', f'"{models}/')
    if s.count("\t(setup\n") != 1 or "(stackup" in s:
        sys.exit("black_board.py: expected one (setup) section and no stackup in " + src)
    s = s.replace("\t(setup\n", STACKUP.format(mask=MASK), 1)
    with open(dst, "w", encoding="utf-8", newline="\n") as f:
        f.write(s)


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit("Usage: black_board.py <ktaiko.kicad_pcb> <output .kicad_pcb> <hardware/JLCImport.3dshapes>")
    main(*sys.argv[1:4])
