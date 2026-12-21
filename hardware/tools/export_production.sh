#!/bin/sh

# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

# Export all manufacturing data and reports from hardware/ktaiko.kicad_pcb.
# Run after tools/build_schematic.sh and `python.exe tools/gen_layout.py all` (KiCad's python).
set -e
cd "$(dirname "$0")/.."
if [ -z "$KICAD_BIN" ]; then
  if command -v cygpath >/dev/null 2>&1; then
    KICAD_BIN="$(cygpath -u "$LOCALAPPDATA")/Programs/KiCad/10.0/bin"
  elif [ -n "$LOCALAPPDATA" ]; then
    KICAD_BIN="$LOCALAPPDATA/Programs/KiCad/10.0/bin"
  fi
fi
CLI="${KICAD_BIN:+$KICAD_BIN/}kicad-cli"
[ -x "$CLI.exe" ] && CLI="$CLI.exe"
KP="${KICAD_BIN:+$KICAD_BIN/}python"
[ -x "$KP.exe" ] && KP="$KP.exe"
PY="${PY:-python}"
export PYTHONIOENCODING=utf-8:replace
mkdir -p build/gerber build/ktaiko_layout_pdf production reports
rm -f build/gerber/*

# DRC: all severities, schematic parity; non-zero exit on any violation
"$CLI" pcb drc --severity-all --schematic-parity --exit-code-violations -o reports/drc.rpt ktaiko.kicad_pcb
# layout metrics (bottom-layer signal copper, vias, critical net lengths, ground pour coverage)
"$KP" tools/layout_stats.py ktaiko.kicad_pcb --out=reports/layout_stats.txt > /dev/null

# Gerbers + Excellon drill (JLCPCB settings: Protel extensions, no X2, soldermask subtracted from silk,
# drill/place origin = bottom-left board corner, PTH and NPTH in separate files, mm)
"$CLI" pcb export gerbers --no-x2 --subtract-soldermask --use-drill-file-origin --check-zones \
  --layers F.Cu,B.Cu,F.Paste,B.Paste,F.Silkscreen,B.Silkscreen,F.Mask,B.Mask,Edge.Cuts \
  -o build/gerber/ ktaiko.kicad_pcb
"$CLI" pcb export drill --format excellon --drill-origin plot --excellon-units mm --excellon-separate-th \
  --generate-map --map-format pdf -o build/gerber/ ktaiko.kicad_pcb
rm -f production/ktaiko_gerber.zip
(cd build/gerber && "$PY" -c "import zipfile,glob
with zipfile.ZipFile('../../production/ktaiko_gerber.zip','w',zipfile.ZIP_DEFLATED) as z:
    for f in sorted(glob.glob('*')):
        if not f.endswith(('.pdf', '.gbrjob')):
            z.write(f)")

"$PY" -I tools/check_via_paste.py production/ktaiko_gerber.zip

# Placement (top side SMT only; test pads, holes, J1 and J3 are excluded by footprint attributes)
"$CLI" pcb export pos --format csv --units mm --side front --use-drill-file-origin -o build/ktaiko-pos.csv ktaiko.kicad_pcb
"$PY" -I tools/check_cpl_rotation.py > /dev/null   # LCSC footprint comparison (cached in build/easyeda)
"$PY" -I tools/make_production.py > /dev/null

# Review material
"$CLI" pcb export pdf --layers F.Cu,F.Silkscreen,F.Fab,Edge.Cuts --mode-separate -o build/ktaiko_layout_pdf/ ktaiko.kicad_pcb > /dev/null 2>&1 || true
"$CLI" pcb export pdf --layers F.Cu,B.Cu,F.Silkscreen,B.Silkscreen,F.Fab,Edge.Cuts --mode-multipage -o reports/ktaiko_layout.pdf ktaiko.kicad_pcb
"$CLI" pcb export step --subst-models --force -o production/ktaiko.step ktaiko.kicad_pcb > build/step.log 2>&1
"$CLI" pcb render --side top --quality high --width 1600 --height 1600 -o reports/ktaiko_render_top.png ktaiko.kicad_pcb > /dev/null
"$CLI" pcb render --side bottom --quality high --width 1600 --height 1600 -o reports/ktaiko_render_bottom.png ktaiko.kicad_pcb > /dev/null
"$CLI" pcb render --side top --rotate -45,0,30 --perspective --zoom 0.76 --pan 0,0.5,0 --quality high --width 1600 --height 1200 -o reports/ktaiko_render_iso.png ktaiko.kicad_pcb > /dev/null

grep -E "Found" reports/drc.rpt
"$PY" -c "import zipfile
with zipfile.ZipFile('production/ktaiko_gerber.zip') as z:
    for n in z.namelist():
        print('  ' + n)"
tail -1 reports/production_check.txt
