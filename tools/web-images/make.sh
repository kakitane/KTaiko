#!/bin/sh

# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

# Make the home page pictures web/img/board_hero.webp, board_top.webp and case.webp from the board and the case.
# Run again after the board or the case changes: sh tools/web-images/make.sh
# Needs KiCad 10 (kicad-cli, and its python.exe, which has Pillow) and OpenSCAD 2021.01 (.toolchain/, see
# hardware/README.md). Intermediate files go to tools/web-images/build/ (not committed).
set -e
cd "$(dirname "$0")"
ROOT=../..
if [ -z "$KICAD_BIN" ]; then
  if command -v cygpath >/dev/null 2>&1; then
    KICAD_BIN="$(cygpath -u "$LOCALAPPDATA")/Programs/KiCad/10.0/bin"
  elif [ -n "$LOCALAPPDATA" ]; then
    KICAD_BIN="$LOCALAPPDATA/Programs/KiCad/10.0/bin"
  fi
fi
CLI="${KICAD_BIN:+$KICAD_BIN/}kicad-cli"
[ -x "$CLI.exe" ] && CLI="$CLI.exe"
if [ -z "$PY" ]; then
  PY="${KICAD_BIN:+$KICAD_BIN/}python"
  [ -x "$PY.exe" ] && PY="$PY.exe"
fi
if [ -z "$OPENSCAD" ]; then
  for cand in "$ROOT/.toolchain/openscad-2021.01/openscad-2021.01/openscad.com" \
              "$ROOT/.toolchain/openscad-2021.01/openscad-2021.01/openscad.exe" \
              openscad; do
    if [ -x "$cand" ] || command -v "$cand" >/dev/null 2>&1; then
      OPENSCAD="$cand"
      break
    fi
  done
fi
mkdir -p build

# the board: black solder mask, rendered from the front-left and from above
[ -d "$ROOT/hardware/JLCImport.3dshapes" ] || { echo "import the 3D models first (hardware/README.md)" >&2; exit 1; }
MODELS_DIR="$("$PY" -c "import os,sys; print(os.path.abspath(sys.argv[1]).replace('\\\\', '/'))" "$ROOT/hardware/JLCImport.3dshapes")"
"$PY" black_board.py "$ROOT/hardware/ktaiko.kicad_pcb" build/ktaiko.kicad_pcb "$MODELS_DIR"
"$CLI" pcb render --side top --rotate -42,0,-24 --perspective --zoom 0.62 --quality high --use-board-stackup-colors \
    --width 3600 --height 2400 -o build/board_hero.png build/ktaiko.kicad_pcb > /dev/null
"$CLI" pcb render --side top --zoom 0.95 --quality high --use-board-stackup-colors \
    --width 2000 --height 2000 -o build/board_top.png build/ktaiko.kicad_pcb > /dev/null

# the case: base, board and lid without the mount, same camera as case/preview_assembly.png but closer
if ! "$OPENSCAD" --render --imgsize=2400,1800 --autocenter --viewall --camera=0,0,0,55,0,35,300 -o build/case.png case_web.scad 2> build/openscad.log; then
  cat build/openscad.log >&2
  exit 1
fi

"$PY" to_webp.py board build/board_hero.png "$ROOT/web/img/board_hero.webp" 1800
"$PY" to_webp.py board build/board_top.png "$ROOT/web/img/board_top.webp" 1000
"$PY" to_webp.py case build/case.png "$ROOT/web/img/case.webp" 1200
cp "$ROOT/hardware/reports/ktaiko_render_iso.png" "$ROOT/web/img/"
