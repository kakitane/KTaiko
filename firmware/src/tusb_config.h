/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

#pragma once

#define CFG_TUSB_RHPORT0_MODE OPT_MODE_DEVICE
#ifndef CFG_TUSB_OS
#define CFG_TUSB_OS OPT_OS_PICO
#endif
#define CFG_TUD_ENDPOINT0_SIZE 64

// PC mode: HID instance 0 = boot keyboard, instance 1 = vendor config interface (WebHID), plus the vendor bulk
// interface for the same settings protocol (WebUSB). Switch mode: HID instance 0 = HORI-compatible gamepad only.
#define CFG_TUD_HID 2
#define CFG_TUD_HID_EP_BUFSIZE 64
#define CFG_TUD_CDC 0
#define CFG_TUD_MSC 0
#define CFG_TUD_MIDI 0
#define CFG_TUD_VENDOR 1
// Bulk packets of 64 bytes: one OUT transfer is exactly one 64-byte command (a larger EPSIZE would make the
// OUT transfer longer than a command, and it would never complete). The TX FIFO holds 16 messages, so a
// recording being read goes out back to back.
#define CFG_TUD_VENDOR_EPSIZE 64
#define CFG_TUD_VENDOR_RX_BUFSIZE 128
#define CFG_TUD_VENDOR_TX_BUFSIZE 1024
