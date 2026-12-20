/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

#pragma once
#include <stdint.h>

// Selected once at boot (before tusb_init) from the saved mode / Switch type:
// g_usb_mode: 0 = PC, 1 = Switch. g_usb_sw_type: SW_TYPE_HORIPAD or SW_TYPE_TATACON.
extern uint8_t g_usb_mode;
extern uint8_t g_usb_sw_type;

enum { ITF_PC_KEYBOARD = 0, ITF_PC_CONFIG = 1, ITF_PC_VENDOR = 2, ITF_PC_TOTAL };
enum { HID_INST_KEYBOARD = 0, HID_INST_CONFIG = 1, HID_INST_SWITCH = 0 };
