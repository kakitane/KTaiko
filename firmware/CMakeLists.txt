# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

# KTaiko firmware (RP2354A, Pico SDK 2.1.1 + bundled TinyUSB). Build: see BUILD.md
cmake_minimum_required(VERSION 3.13)

set(PICO_BOARD ktaiko CACHE STRING "Board type")
set(PICO_BOARD_HEADER_DIRS ${CMAKE_CURRENT_LIST_DIR}/boards)
include(pico_sdk_import.cmake)

project(ktaiko C CXX ASM)
set(CMAKE_C_STANDARD 11)
pico_sdk_init()

# Firmware version (reported over USB) and the PC-mode USB IDs (pid.codes 1209:D0CA; firmware 0.5.2 and earlier
# used the pid.codes test ID 1209:0001).
set(KTAIKO_VERSION_MAJOR 1)
set(KTAIKO_VERSION_MINOR 7)
set(KTAIKO_VERSION_PATCH 0)
set(KTAIKO_USB_VID 0x1209 CACHE STRING "PC mode USB vendor ID")
set(KTAIKO_USB_PID 0xD0CA CACHE STRING "PC mode USB product ID")

add_executable(ktaiko
    src/main.c
    src/usb_descriptors.c
    src/adc_sampler.c
    src/settings_flash.c
    src/params.c
    src/detector.c
    src/settings_store.c
    src/outputs.c
    src/controls.c
    src/monitor.c
    src/proto.c
    src/capture.c
)
target_include_directories(ktaiko PRIVATE src)
target_compile_options(ktaiko PRIVATE -Wall -Wextra -Werror -Wno-unused-parameter)
target_compile_definitions(ktaiko PRIVATE
    KTAIKO_VERSION_MAJOR=${KTAIKO_VERSION_MAJOR}
    KTAIKO_VERSION_MINOR=${KTAIKO_VERSION_MINOR}
    KTAIKO_VERSION_PATCH=${KTAIKO_VERSION_PATCH}
    KTAIKO_USB_VID=${KTAIKO_USB_VID}
    KTAIKO_USB_PID=${KTAIKO_USB_PID}
    PICO_STDIO_UART=0
    # no build date in the binary: the same sources give the same UF2 on every host (CI compares it with release/)
    PICO_NO_BI_PROGRAM_BUILD_DATE=1
)
target_link_libraries(ktaiko PRIVATE
    pico_stdlib pico_multicore pico_unique_id pico_flash pico_bootrom
    hardware_adc hardware_dma hardware_flash hardware_watchdog
    tinyusb_device
)
pico_enable_stdio_usb(ktaiko 0)
pico_enable_stdio_uart(ktaiko 0)
pico_add_extra_outputs(ktaiko)      # .uf2 (drag-and-drop update), .bin, .hex, .map
