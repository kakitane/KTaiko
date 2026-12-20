# KTaiko board rev 0.3

The rev 0.3 board (RP2354A) as manufactured, kept unchanged. These files are not regenerated: the scripts in
`../../tools/` make the current board. Licence: Apache-2.0; the RP2354A core regulator also follows the Raspberry Pi
RP2350A Minimal board (MIT, Copyright (c) 2026 Raspberry Pi Ltd), as described in [`../../README.md`](../../README.md).

| Path | Contents |
|---|---|
| `ktaiko.kicad_pro`, `ktaiko.kicad_sch`, `ktaiko.kicad_pcb` | KiCad 10 project |
| `lib/` | project symbols and footprints used by the board |
| `production/ktaiko_gerber.zip` | Gerber + drill files |
| `production/ktaiko_bom_jlc.csv`, `production/ktaiko_cpl_jlc.csv` | JLC PCBA files (SMT parts only) |
| `production/ktaiko_bom_jlc_header.csv`, `production/ktaiko_cpl_jlc_header.csv` | the same plus the sensor header J1 |
| `production/ktaiko_bom_full.csv` | all parts incl. the hand-soldered J1 |
| `reports/` | ERC / DRC reports, schematic and layout PDFs, renders, checks |

The case for this board is in [`../../../case/archive/rev0.3/`](../../../case/archive/rev0.3/).

The 3D models of J2, SW1-SW3 and U3 are not included (see [`../../README.md`](../../README.md#3d-models-of-j2-j3-sw1-sw3--k1-k12-and-u3)).
