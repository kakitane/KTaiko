#!/bin/sh

# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

# Try layout seeds; prints DRC violation / unconnected counts per seed.  Usage: tools/try_seeds.sh 1 2 3
cd "$(dirname "$0")/.."
KP="${KICAD_BIN:-$(cygpath -u "$LOCALAPPDATA")/Programs/KiCad/10.0/bin}/python.exe"
CLI="${KICAD_BIN:-$(cygpath -u "$LOCALAPPDATA")/Programs/KiCad/10.0/bin}/kicad-cli.exe"
for s in "$@"; do
  "$KP" tools/gen_layout.py all --seed=$s > build/seed_$s.log 2>&1
  "$CLI" pcb drc --severity-all --schematic-parity -o build/drc_seed_$s.rpt ktaiko.kicad_pcb > /dev/null 2>&1
  echo "seed $s: $(grep -E 'Found [0-9]+ (DRC|unconnected)' build/drc_seed_$s.rpt | tr '\n' ' ')"
  cp ktaiko.kicad_pcb build/seed_$s.kicad_pcb
done
