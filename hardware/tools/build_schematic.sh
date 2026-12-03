#!/bin/sh

# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

# Regenerate the schematic and its reports (ERC, checks, netlist, PDF). Run from anywhere (Git Bash).
set -e
cd "$(dirname "$0")/.."
KICAD_BIN="${KICAD_BIN:-$(cygpath -u "$LOCALAPPDATA")/Programs/KiCad/10.0/bin}"
CLI="$KICAD_BIN/kicad-cli.exe"
PY="${PY:-python}"
export PYTHONIOENCODING=utf-8:replace
"$PY" -I tools/gen_schematic.py > reports/netlist_summary.txt
"$CLI" sch upgrade --force ktaiko.kicad_sch
"$CLI" sch erc --severity-all --exit-code-violations -o reports/erc.rpt ktaiko.kicad_sch
"$PY" -I tools/check_schematic.py reports/schematic_check.txt
"$CLI" sch export netlist --format kicadsexpr -o reports/ktaiko.net ktaiko.kicad_sch
"$CLI" sch export pdf -o reports/ktaiko_schematic.pdf ktaiko.kicad_sch
"$PY" -I sim/afe_sim.py reports/afe_sim.txt > /dev/null
grep -E "ERC messages|Errors" reports/erc.rpt
tail -1 reports/schematic_check.txt
tail -1 reports/afe_sim.txt
