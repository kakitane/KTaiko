# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

cmake_minimum_required(VERSION 3.13)
set(PICO_BOARD ktaiko)
set(PICO_BOARD_HEADER_DIRS ${CMAKE_CURRENT_LIST_DIR}/../boards)
include(../pico_sdk_import.cmake)
project(ktaiko-j3-bench C CXX ASM)
set(CMAKE_C_STANDARD 11)
pico_sdk_init()
if(NOT TARGET tinyusb_pico_pio_usb)
    message(FATAL_ERROR "Run sh firmware/host/build.sh to configure Pico-PIO-USB")
endif()

add_executable(ktaiko-j3-bench bench.c commands.c descriptors.c port.c sampling.c
    ../src/adc_sampler.c ../src/detector.c ../src/params.c)
pico_set_binary_type(ktaiko-j3-bench no_flash)
target_include_directories(ktaiko-j3-bench PRIVATE . ../src)
target_compile_definitions(ktaiko-j3-bench PRIVATE PICO_NO_BI_PROGRAM_BUILD_DATE=1)
set_source_files_properties(bench.c commands.c descriptors.c port.c sampling.c PROPERTIES
    COMPILE_OPTIONS "-Wall;-Wextra;-Werror")
target_link_libraries(ktaiko-j3-bench PRIVATE pico_stdlib pico_unique_id hardware_watchdog
    pico_multicore hardware_adc tinyusb_device tinyusb_host tinyusb_pico_pio_usb)
pico_add_extra_outputs(ktaiko-j3-bench)
