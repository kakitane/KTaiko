# KTaiko firmware — build guide

Windows 10/11 + PowerShell + Git for Windows (Git Bash). Every tool version is pinned in
[`toolchain.lock`](toolchain.lock) and downloaded into `<repo>/.toolchain/` — nothing is installed system-wide.

| Tool | Version |
|---|---|
| Arm GNU Toolchain (arm-none-eabi-gcc) | 14.2.Rel1 |
| CMake | 3.31.6 |
| Ninja | 1.12.1 |
| Raspberry Pi Pico SDK | 2.1.1 (commit `bddd20f928ce76142793bef434d4f75f4af6e433`), TinyUSB submodule `86ad6e56c1700e85f1c5678607a762cfe3aa2f47` |
| picotool (UF2 conversion, prebuilt) | 2.1.1 (pico-sdk-tools v2.1.1-0) |
| w64devkit (host gcc for unit tests) | 2.6.0 (gcc 15.2.0) |
| Node.js (optional, web protocol test) | any recent; used: 24.4.0 |

## 1. Toolchain (once)
```powershell
powershell -ExecutionPolicy Bypass -File firmware\tools\setup.ps1
```
Each archive is checked against the SHA256 in `toolchain.lock`; a mismatch stops the script. The Pico SDK is
cloned at tag 2.1.1 and its HEAD commit is verified. The build prefers the repository SDK over
`PICO_SDK_PATH` and checks both the SDK and TinyUSB commits against the lock file.

## 2. Build
```sh
sh firmware/build.sh          # -> firmware/build/ktaiko.uf2 (also .elf .bin .hex .map)
```
Options (CMake cache, passed on by `build.sh`): `sh firmware/build.sh -DKTAIKO_USB_PID=0x....` for the PC-mode product
ID (default 0xD0CA, KTaiko's ID at pid.codes).

The build is reproducible: no build date (`PICO_NO_BI_PROGRAM_BUILD_DATE`) and no paths end up in the binary, so
the same sources give a byte-identical `ktaiko.uf2` on Windows and on Linux. CI checks that
`release/ktaiko-<version>.uf2` (version from `CMakeLists.txt`) and its `.sha256` match its own build.
**Any change to the firmware sources therefore needs a version bump and a rebuilt release file:**
```sh
sh firmware/build.sh
cp firmware/build/ktaiko.uf2 firmware/release/ktaiko-X.Y.Z.uf2
(cd firmware/release && sha256sum -b ktaiko-X.Y.Z.uf2 > ktaiko-X.Y.Z.uf2.sha256)
cp firmware/release/ktaiko-X.Y.Z.uf2* web/settings/firmware/
```
A release is published by pushing the tag `vX.Y.Z` (it must match the version in `CMakeLists.txt`).

## 3. Unit tests (host)
```sh
sh firmware/tests/run_tests.sh   # detector, settings store, outputs, protocol, queue; then web/settings/proto.js vs proto.c
```
Without Node.js the web tests are skipped with a note; `REQUIRE_NODE=1` (set in CI) makes that an error. The run
also regenerates `web/settings/demo_params.js` from the rev 1.0 parameter table and tests the browser demo.
CI checks the generated file against the committed copy.
The [USB-A host port tests](tests/test_host_port.c) simulate power and data-line transitions on rev 1.0.
For a supervised J3 test, run `sh firmware/host/build.sh` and follow the
[RAM diagnostic guide](host/README.md). This separate target uses Python 3 and fetches
the pinned Pico-PIO-USB dependency on its first build.

### Analog input and hit detection

On Windows, run the following from the repository root with Python, KiCad 10 and the host toolchain from setup.

```sh
python -I firmware/tests/afe_replay.py
python -I firmware/tests/afe_replay.py --tau-ms 30
```

The replay samples simulated rev 1.0 input voltages at different ADC phases and passes the averaged frames
to the firmware detector. The paired pulses show how soon a weaker second strike is detected.
The model includes the shared bias and supply. It uses independent sensor signals with no mechanical
coupling or noise. The optional decay time applies only to the replay.

## 4. Flash a board
- **End users / no tools:** hold BOOT and press RESET (or plug in with BOOT held, or use "ファームウェア更新モードへ"
  on the settings page). A drive named `RP2350` appears; copy the release file `release/ktaiko-x.y.z.uf2` (or your
  own `build/ktaiko.uf2`) onto it. The board restarts by itself; press 接続 on the settings page again.
- **Production (blank boards):** a new board has an empty flash and starts in the ROM bootloader by itself,
  so the same UF2 copy works. Alternatively use SWD via test pads TP5 (SWCLK), TP6 (SWDIO), TP3 (GND), TP7 (RUN).

## Files
- `CMakeLists.txt`, `pico_sdk_import.cmake` (copied from the SDK), `boards/ktaiko.h` (board definition: RP2354A,
  supporting both rev 0.3 and rev 1.0 via GPIO3 board ID strap; the last firmware for the RP2040 boards rev 0.1/0.2,
  which were never built, is release 0.3.2)
- `src/` firmware sources; `tests/` host tests. The build and test logs of every push are kept by CI
  (GitHub Actions, workflow `ci`, artifact `firmware`).
- `release/` the released UF2 files; `THIRD-PARTY.md` the copyright notices of the SDK / TinyUSB code in them
  (ship it with the firmware).
