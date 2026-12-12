<h1><picture><source media="(prefers-color-scheme: dark)" srcset="web/logo/logo-dark.svg"><img src="web/logo/logo.svg" alt="KTaiko" height="64"></picture></h1>

[![ci](https://github.com/kakitane/KTaiko/actions/workflows/ci.yml/badge.svg)](https://github.com/kakitane/KTaiko/actions/workflows/ci.yml)

A high-performance USB converter board that makes a home taiko drum controller work as a keyboard on a PC and as a
gamepad on the Nintendo Switch.

[Home page](https://kakitane.github.io/KTaiko/en/) ・ [日本語](README.md)

<p>
  <img src="hardware/reports/ktaiko_render_iso.png" width="48%" alt="KTaiko board">
  <img src="case/preview_assembly.png" width="48%" alt="KTaiko case">
</p>

## Features
- **PC and Switch**: the MODE button switches between them, and the board remembers the choice.
  - PC: works as a keyboard (yellow LED).
  - Switch: works as a controller (red LED).
- **Browser settings**: sensitivity, thresholds, keys and more are set on the settings page in Chrome / Edge,
  including an automatic calibration that only needs you to hit the drum.
- **Driver-free updates**: the firmware is updated by copying a file onto a USB drive.
- **Works with HIDtaiko drums as they are**: the sensor connector has the same 2×4 pins in the same order as
  [HIDtaiko](https://github.com/kasasiki3/HIDtaiko).

## Getting started
1. Plug the drum's sensors into the connector at the bottom of KTaiko.
2. Connect USB-C to a PC or a Switch. On a PC it works as a keyboard right away; for the Switch, press MODE briefly
   to change to Switch mode.
3. Hit the drum to check it responds. Tune it with "自動調整を始める" (start auto-calibration) on the
   [settings page](https://kakitane.github.io/KTaiko/settings/) (Chrome / Edge, Japanese UI).

## Building one
The board can be ordered from JLCPCB with the parts assembled, sensor connector included. The case is 3D printed.
For the drum, a HIDtaiko drum or a Taiko Force works.

## Documentation
| For | Documents |
|---|---|
| Building | [Case](case/README.md), [sensor lock](drum/README.md) |
| Development | [Firmware build](firmware/BUILD.md), [board generation](hardware/README.md) |

## Repository
| Folder | Content |
|---|---|
| `hardware/` | KiCad project of the board, and the files to order it from JLCPCB (`production/`) |
| `firmware/` | Firmware; the release files are in `release/` |
| `web/` | Home page, and the settings page in `settings/` (HTML/JS, WebUSB); `?demo` runs the settings page without a board, `?dev` shows developer tools |
| `case/` | Case for the board (3D printed) |
| `drum/` | AT3040 sensor lock |

## Licences
[Apache-2.0](LICENSES/Apache-2.0.txt): firmware, board, case, home page and documentation. These parts also keep the
licence of what they are based on:

- The core regulator placement and copper (`REG_ZONES` etc. in `hardware/tools/gen_layout.py`, the board and
  manufacturing files that contain them, and the L1 and CIN/COUT footprints in `hardware/lib/`) follow the Raspberry
  Pi RP2350A Minimal board: in addition [MIT](LICENSES/MIT.txt), Copyright (c) 2026 Raspberry Pi Ltd.
- Symbols and footprints in `hardware/lib/` (copied from the KiCad standard libraries and modified; except the L1 and
  CIN/COUT footprints): [CC BY-SA 4.0](LICENSES/CC-BY-SA-4.0.txt) with the
  [KiCad libraries exception](LICENSES/KiCad-libraries-exception.txt).
- `firmware/pico_sdk_import.cmake`, and the Pico SDK and TinyUSB in the firmware binaries (`firmware/release/*.uf2`):
  [BSD-3-Clause](LICENSES/BSD-3-Clause.txt), [MIT](LICENSES/MIT.txt); copyright notices in
  [`firmware/THIRD-PARTY.md`](firmware/THIRD-PARTY.md).

Every file's licence is given by its SPDX header or by [`REUSE.toml`](REUSE.toml) ([REUSE](https://reuse.software/)
format).

## Acknowledgements
This project owes much of its inspiration to [HIDtaiko](https://github.com/kasasiki3/HIDtaiko). Many thanks to its
developer, [kasasiki3](https://github.com/kasasiki3).
