#!/bin/sh
# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

# Standalone diagnostic. Keep its SDK cache, descriptors and outputs out of the release build.
set -eu
cd "$(dirname "$0")/.."
TC="$(cd .. && pwd)/.toolchain"
lock() { grep "^$1|" toolchain.lock | cut -d'|' -f"$2"; }
sdk="$TC/pico-sdk-$(lock pico-sdk 2)"
if [ -d "$sdk" ]; then PICO_SDK_PATH="$sdk"; fi
test "$(git -C "${PICO_SDK_PATH:?run firmware/tools/setup.ps1 first}" rev-parse HEAD)" = "$(lock pico-sdk 4)" || {
    echo "Pico SDK revision differs from toolchain.lock" >&2
    exit 1
}
: "${PICO_TOOLCHAIN_PATH:=$TC/arm-gnu-toolchain-14.2.rel1}"
: "${PICOTOOL_DIR:=$TC/picotool-2.1.1/picotool}"
: "${PICO_PIO_USB_PATH:=$TC/Pico-PIO-USB-$(lock pico-pio-usb 2)}"
if [ ! -d "$PICO_PIO_USB_PATH" ]; then
    git clone --quiet --depth 1 --branch "$(lock pico-pio-usb 2)" "$(lock pico-pio-usb 3)" "$PICO_PIO_USB_PATH"
fi
test "$(git -C "$PICO_PIO_USB_PATH" rev-parse HEAD)" = "$(lock pico-pio-usb 4)" || {
    echo "Pico-PIO-USB revision differs from toolchain.lock" >&2
    exit 1
}
export PICO_SDK_PATH PICO_TOOLCHAIN_PATH
export PATH="$PICO_TOOLCHAIN_PATH/bin:$TC/cmake-3.31.6/cmake-3.31.6-windows-x86_64/bin:$TC/ninja-1.12.1:$TC/w64devkit/bin:$PATH"
out=build-host/j3
# GCC 15 no longer supplies uint8_t transitively to the SDK 2.1.1 host assembler.
cmake -S "$PICO_SDK_PATH/tools/pioasm" -B "$out/assembler" -G Ninja -DCMAKE_BUILD_TYPE=Release \
    -DPIOASM_FLAT_INSTALL=1 -DCMAKE_INSTALL_PREFIX="$PWD/$out/tools" "-DCMAKE_CXX_FLAGS=-include cstdint"
cmake --build "$out/assembler" --target install
cmake -S host -B "$out" -G Ninja -DCMAKE_BUILD_TYPE=Release -Dpicotool_DIR="$PICOTOOL_DIR" \
    -DPICO_SDK_PATH="$PICO_SDK_PATH" -DPICO_PIO_USB_PATH="$PICO_PIO_USB_PATH" -Dpioasm_DIR="$PWD/$out/tools/pioasm"
cmake --build "$out"
"${PY:-python}" -I tests/check_bench_uf2.py "$out/ktaiko-j3-bench.uf2"
arm-none-eabi-size "$out/ktaiko-j3-bench.elf"
cp "$PICO_PIO_USB_PATH/LICENSE" "$out/Pico-PIO-USB-LICENSE.txt"
(cd "$out" && sha256sum ktaiko-j3-bench.uf2 > ktaiko-j3-bench.uf2.sha256)
