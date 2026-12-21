#!/bin/sh

# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

# Configure and build the firmware with the pinned toolchain.
#   Windows: tools/setup.ps1 fills <repo>/.toolchain and this script finds everything there.
#   Other hosts / CI: set PICO_SDK_PATH, PICO_TOOLCHAIN_PATH and PICOTOOL_DIR (cmake + ninja on PATH).
# Output: build/ktaiko.uf2 (+ .elf .bin .hex .map). Arguments go to the CMake configure step,
#   e.g. sh build.sh -DKTAIKO_USB_PID=0x1234
set -e
cd "$(dirname "$0")"
TC="$(cd .. && pwd)/.toolchain"
lock() { grep "^$1|" toolchain.lock | cut -d'|' -f"$2"; }
sdk="$TC/pico-sdk-$(lock pico-sdk 2)"
if [ -d "$sdk" ]; then PICO_SDK_PATH="$sdk"; fi
check_revision() {
    actual=$(git -C "$2" rev-parse HEAD 2>/dev/null || echo missing)
    if [ "$actual" != "$3" ]; then
        echo "$1 at $2: expected $3 (toolchain.lock), got $actual. Run firmware/tools/setup.ps1." >&2
        exit 1
    fi
}
check_revision "Pico SDK" "${PICO_SDK_PATH:?run firmware/tools/setup.ps1 first}" "$(lock pico-sdk 4)"
# The pinned SDK tree records the exact TinyUSB submodule commit.
PICO_TINYUSB_PATH="$PICO_SDK_PATH/lib/tinyusb"
check_revision TinyUSB "$PICO_TINYUSB_PATH" "$(lock tinyusb 4)"
if [ "$(git -C "$PICO_SDK_PATH" rev-parse HEAD:lib/tinyusb)" != "$(lock tinyusb 4)" ]; then
    echo "TinyUSB pin in toolchain.lock differs from the SDK submodule" >&2
    exit 1
fi
: "${PICO_TOOLCHAIN_PATH:=$TC/arm-gnu-toolchain-14.2.rel1}"
: "${PICOTOOL_DIR:=$TC/picotool-2.1.1/picotool}"
export PICO_SDK_PATH PICO_TOOLCHAIN_PATH
export PATH="$PICO_TOOLCHAIN_PATH/bin:$TC/cmake-3.31.6/cmake-3.31.6-windows-x86_64/bin:$TC/ninja-1.12.1:$PATH"
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release -Dpicotool_DIR="$PICOTOOL_DIR" "$@" -DPICO_SDK_PATH="$PICO_SDK_PATH" -DPICO_TINYUSB_PATH="$PICO_TINYUSB_PATH"
cmake --build build
arm-none-eabi-size build/ktaiko.elf
ls -go build/ktaiko.uf2 2>/dev/null || wc -c build/ktaiko.uf2   # no owner/group in the log
