#!/bin/sh

# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

# Try layout seeds; prints DRC violation / unconnected counts per seed.  Usage: tools/try_seeds.sh 1 2 3
set -e
cd "$(dirname "$0")/.."
if [ -z "$KICAD_BIN" ]; then
  if command -v cygpath >/dev/null 2>&1; then
    KICAD_BIN="$(cygpath -u "$LOCALAPPDATA")/Programs/KiCad/10.0/bin"
  elif [ -n "$LOCALAPPDATA" ]; then
    KICAD_BIN="$LOCALAPPDATA/Programs/KiCad/10.0/bin"
  fi
fi
KP="${KICAD_BIN:+$KICAD_BIN/}python"
[ -x "$KP.exe" ] && KP="$KP.exe"
CLI="${KICAD_BIN:+$KICAD_BIN/}kicad-cli"
[ -x "$CLI.exe" ] && CLI="$CLI.exe"
mkdir -p build
if [ -f ktaiko.kicad_pcb ]; then
  cp ktaiko.kicad_pcb build/ktaiko.kicad_pcb.bak
  trap 'mv -f build/ktaiko.kicad_pcb.bak ktaiko.kicad_pcb' EXIT
fi
for s in "$@"; do
  "$KP" tools/gen_layout.py all --seed=$s > build/seed_$s.log 2>&1
  "$CLI" pcb drc --severity-all --schematic-parity -o build/drc_seed_$s.rpt ktaiko.kicad_pcb > /dev/null 2>&1 || true
  echo "seed $s: $(grep -E 'Found [0-9]+ (DRC|unconnected)' build/drc_seed_$s.rpt | tr '\n' ' ')"
  cp ktaiko.kicad_pcb build/seed_$s.kicad_pcb
done
