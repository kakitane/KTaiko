/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

// KTaiko board (hardware/ktaiko.kicad_sch rev 0.3, RP2354A) for the Pico SDK.
// Differences from the Raspberry Pi Pico 2: RP2354A with its 2 MB in-package flash (a W25Q16JV die), longer crystal
// start-up allowance (the crystal circuit itself is the same as Pico 2), no SMPS / VBUS / VSYS pins, no default
// UART/LED. Boards rev 0.1/0.2 (RP2040 + W25Q128) were never built; their last firmware is release 0.3.2.
#ifndef _BOARDS_KTAIKO_H
#define _BOARDS_KTAIKO_H

// pico_cmake_set PICO_PLATFORM=rp2350

#define PICO_RP2350A 1

// circuit revision reported over USB (CMD_INFO): 1 = rev 0.1/0.2 (RP2040), 2 = rev 0.3 (RP2354A)
#define KTAIKO_BOARD_REV 2

// GPIO map (see hardware/reports/ktaiko_schematic.pdf)
#define KTAIKO_PIN_MODE_BTN 0      // active low, internal pull-up
#define KTAIKO_PIN_LED_PC 1        // yellow, active high
#define KTAIKO_PIN_LED_SW 2        // red, active high
#define KTAIKO_ADC_FIRST_GPIO 26   // AIN0..3 = GPIO26..29 = J1 CH0..CH3

// --- FLASH --- (in-package W25Q16JV, the same commands as W25Q080)
#define PICO_BOOT_STAGE2_CHOOSE_W25Q080 1
#ifndef PICO_FLASH_SPI_CLKDIV
#define PICO_FLASH_SPI_CLKDIV 2
#endif
// pico_cmake_set_default PICO_FLASH_SIZE_BYTES = (2 * 1024 * 1024)
#ifndef PICO_FLASH_SIZE_BYTES
#define PICO_FLASH_SIZE_BYTES (2 * 1024 * 1024)
#endif

// --- CRYSTAL --- YXC X322512MMB4SI (CL 10 pF like the Raspberry Pi reference ABM8-272-T3) + 15 pF + 1 k;
// 64 ms start-up allowance
// (SDK default 6 ms) kept as extra margin
#ifndef PICO_XOSC_STARTUP_DELAY_MULTIPLIER
#define PICO_XOSC_STARTUP_DELAY_MULTIPLIER 64
#endif

// the RP2354A may be stepping A2 (A4 later): keep the SDK's A2 errata workarounds in
// pico_cmake_set_default PICO_RP2350_A2_SUPPORTED = 1
#ifndef PICO_RP2350_A2_SUPPORTED
#define PICO_RP2350_A2_SUPPORTED 1
#endif

#endif
