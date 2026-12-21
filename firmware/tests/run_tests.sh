#!/bin/sh

# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

# Build and run the host unit tests with the pinned w64devkit gcc (CI: the system gcc).
set -e
cd "$(dirname "$0")"
TC="$(cd ../.. && pwd)/.toolchain"
[ -d "$TC/w64devkit/bin" ] && export PATH="$TC/w64devkit/bin:$PATH"
CC="${CC:-gcc}"
mkdir -p ../build-host
"$CC" --version | head -1
"$CC" -std=c11 -O2 -Wall -Wextra -Werror -D_USE_MATH_DEFINES -D_DEFAULT_SOURCE -I../src \
  ../src/params.c ../src/detector.c ../src/settings_store.c ../src/outputs.c ../src/controls.c ../src/monitor.c ../src/proto.c ../src/capture.c \
  test_all.c -lm -o ../build-host/test_all.exe
../build-host/test_all.exe

# Exercise J3 with simulated power and bus callbacks only.
"$CC" -std=c11 -O2 -Wall -Wextra -Werror -I../src -I../host \
  ../host/port.c ../host/commands.c test_host_port.c -o ../build-host/test_host_port.exe
../build-host/test_host_port.exe

# web/settings/proto.js <-> firmware protocol (needs Node.js; skipped with a note if it is missing)
# the simulator reports the firmware version from CMakeLists.txt, so the version is defined in one place
ver() { sed -n "s/^set(KTAIKO_VERSION_$1 \([0-9]*\))/\1/p" ../CMakeLists.txt; }
FW_VER="$(ver MAJOR).$(ver MINOR).$(ver PATCH)"
if [ -n "$REQUIRE_NODE" ] && ! command -v node >/dev/null 2>&1; then
  echo "node not found (REQUIRE_NODE is set): the web tests cannot run"; exit 1
fi
"$CC" -std=c11 -O2 -Wall -Wextra -Werror -I../src \
  -DKTAIKO_VERSION_MAJOR="$(ver MAJOR)" -DKTAIKO_VERSION_MINOR="$(ver MINOR)" -DKTAIKO_VERSION_PATCH="$(ver PATCH)" \
  ../src/params.c ../src/settings_store.c ../src/proto.c ../src/detector.c ../src/capture.c proto_sim.c -lm \
  -o ../build-host/proto_sim.exe
if command -v node >/dev/null 2>&1; then
  echo; echo "web/settings/proto.js against the firmware protocol (node $(node --version)):"
  node web_proto_test.js ../build-host/proto_sim.exe "$FW_VER"
  echo; echo "web/settings/usb.js (WebUSB transport):"
  node web_usb_test.js ../build-host/proto_sim.exe
else
  echo "node not found: web protocol test skipped"
fi
if command -v node >/dev/null 2>&1; then
  node gen_demo_params.js ../build-host/proto_sim.exe     # keep the demo table in sync with params.c
  node gen_demo_waves.js                                  # keep the real-wave demo asset in sync
  node web_demo_test.js
fi
if command -v node >/dev/null 2>&1; then
  echo; echo "web/settings/calib.js (auto-calibration):"
  node web_calib_test.js
  echo; echo "web/settings/presets.js (presets kept in the browser):"
  node web_presets_test.js
  echo; echo "web/settings/simple.js (simple mode):"
  node web_simple_test.js
  node web_play_test.js
  node web_tja_test.js
  node web_nauts_test.js
  node web_animation_test.js
  node web_diagnosis_test.js
  node web_restore_test.js
  node web_update_test.js "$FW_VER"
fi
