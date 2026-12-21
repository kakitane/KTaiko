/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

// USB descriptors for both personalities. The mode is fixed at enumeration; switching mode reboots.
//  PC     : VID/PID from CMake (pid.codes), boot keyboard + vendor HID (64-byte reports) for WebHID + vendor
//           bulk interface for WebUSB (same 64-byte messages; Windows binds WinUSB to it from the MS OS 2.0
//           descriptors below, the other two interfaces keep their HID drivers)
//  Switch : HORI 0F0D:0092 ("HORIPAD S") or 0F0D:00F0 ("Taiko Controller") gamepad. Device, report descriptor
//           and strings match the HORI pads that the Switch recognises; they are compatibility facts and must stay
//           byte-identical.
#include "usb_descriptors.h"

#include <string.h>

#include "params.h"
#include "pico/unique_id.h"
#include "tusb.h"

uint8_t g_usb_mode;
uint8_t g_usb_sw_type;

// bcdDevice 0xJJMN: major in BCD, minor and patch one digit each
_Static_assert(KTAIKO_VERSION_MAJOR < 100 && KTAIKO_VERSION_MINOR < 10 && KTAIKO_VERSION_PATCH < 10,
               "bcdDevice holds a minor / patch version of one digit only");
#define BCD_FW (((KTAIKO_VERSION_MAJOR / 10) << 12) | ((KTAIKO_VERSION_MAJOR % 10) << 8) | \
                (KTAIKO_VERSION_MINOR << 4) | KTAIKO_VERSION_PATCH)

// ------------------------------------------------------------------ device
static const tusb_desc_device_t desc_device_pc = {
    .bLength = sizeof(tusb_desc_device_t),
    .bDescriptorType = TUSB_DESC_DEVICE,
    .bcdUSB = 0x0210,   // 2.1: the host reads the BOS descriptor (MS OS 2.0 -> WinUSB on the WebUSB interface)
    .bDeviceClass = 0x00,
    .bDeviceSubClass = 0x00,
    .bDeviceProtocol = 0x00,
    .bMaxPacketSize0 = CFG_TUD_ENDPOINT0_SIZE,
    .idVendor = KTAIKO_USB_VID,
    .idProduct = KTAIKO_USB_PID,
    .bcdDevice = BCD_FW,
    .iManufacturer = 0x01,
    .iProduct = 0x02,
    .iSerialNumber = 0x03,
    .bNumConfigurations = 0x01,
};

static const tusb_desc_device_t desc_device_switch = {
    .bLength = sizeof(tusb_desc_device_t),
    .bDescriptorType = TUSB_DESC_DEVICE,
    .bcdUSB = 0x0200,
    .bDeviceClass = 0x00,
    .bDeviceSubClass = 0x00,
    .bDeviceProtocol = 0x00,
    .bMaxPacketSize0 = 64,
    .idVendor = 0x0F0D,
    .idProduct = 0x0092,
    .bcdDevice = 0x0100,
    .iManufacturer = 0x01,
    .iProduct = 0x02,
    .iSerialNumber = 0x00,
    .bNumConfigurations = 0x01,
};

static const tusb_desc_device_t desc_device_tatacon = {
    .bLength = sizeof(tusb_desc_device_t),
    .bDescriptorType = TUSB_DESC_DEVICE,
    .bcdUSB = 0x0200,
    .bDeviceClass = 0x00,
    .bDeviceSubClass = 0x00,
    .bDeviceProtocol = 0x00,
    .bMaxPacketSize0 = 64,
    .idVendor = 0x0F0D,
    .idProduct = 0x00F0,
    .bcdDevice = 0x0100,
    .iManufacturer = 0x01,
    .iProduct = 0x02,
    .iSerialNumber = 0x00,
    .bNumConfigurations = 0x01,
};

uint8_t const *tud_descriptor_device_cb(void) {
    if (!g_usb_mode) return (uint8_t const *)&desc_device_pc;
    return (uint8_t const *)(g_usb_sw_type == SW_TYPE_TATACON ? &desc_device_tatacon : &desc_device_switch);
}

// ------------------------------------------------------------------ HID report descriptors
static const uint8_t desc_report_keyboard[] = {TUD_HID_REPORT_DESC_KEYBOARD()};
static const uint8_t desc_report_config[] = {TUD_HID_REPORT_DESC_GENERIC_INOUT(64)};   // usage page 0xFF00

// HORI gamepad: 16 buttons, 4-bit hat + 4-bit pad, X Y Z Rz (8 bit), 1 vendor byte in; 8 bytes out.
static const uint8_t desc_report_switch[] = {
    0x05, 0x01, 0x09, 0x05, 0xA1, 0x01,
    0x15, 0x00, 0x25, 0x01, 0x35, 0x00, 0x45, 0x01, 0x75, 0x01, 0x95, 0x10,
    0x05, 0x09, 0x19, 0x01, 0x29, 0x10, 0x81, 0x02,
    0x05, 0x01, 0x25, 0x07, 0x46, 0x3B, 0x01, 0x75, 0x04, 0x95, 0x01, 0x65, 0x14,
    0x09, 0x39, 0x81, 0x42, 0x65, 0x00, 0x95, 0x01, 0x81, 0x01,
    0x26, 0xFF, 0x00, 0x46, 0xFF, 0x00, 0x09, 0x30, 0x09, 0x31, 0x09, 0x32, 0x09, 0x35,
    0x75, 0x08, 0x95, 0x04, 0x81, 0x02,
    0x06, 0x00, 0xFF, 0x09, 0x20, 0x95, 0x01, 0x81, 0x02,
    0x0A, 0x21, 0x26, 0x95, 0x08, 0x91, 0x02,
    0xC0,
};

uint8_t const *tud_hid_descriptor_report_cb(uint8_t instance) {
    if (g_usb_mode) return desc_report_switch;
    return instance == HID_INST_CONFIG ? desc_report_config : desc_report_keyboard;
}

// ------------------------------------------------------------------ configuration
#define EP_KBD_IN 0x81
#define EP_CFG_OUT 0x02
#define EP_CFG_IN 0x82
#define EP_USB_OUT 0x03
#define EP_USB_IN 0x83
#define PC_CONFIG_LEN (TUD_CONFIG_DESC_LEN + TUD_HID_DESC_LEN + TUD_HID_INOUT_DESC_LEN + TUD_VENDOR_DESC_LEN)
#define SW_CONFIG_LEN (TUD_CONFIG_DESC_LEN + TUD_HID_INOUT_DESC_LEN)

static const uint8_t desc_config_pc[] = {
    TUD_CONFIG_DESCRIPTOR(1, ITF_PC_TOTAL, 0, PC_CONFIG_LEN, 0x00, 100),
    TUD_HID_DESCRIPTOR(ITF_PC_KEYBOARD, 0, HID_ITF_PROTOCOL_KEYBOARD, sizeof(desc_report_keyboard), EP_KBD_IN, 8, 1),
    TUD_HID_INOUT_DESCRIPTOR(ITF_PC_CONFIG, 4, HID_ITF_PROTOCOL_NONE, sizeof(desc_report_config), EP_CFG_OUT,
                             EP_CFG_IN, 64, 1),
    TUD_VENDOR_DESCRIPTOR(ITF_PC_VENDOR, 5, EP_USB_OUT, EP_USB_IN, 64),
};
_Static_assert(sizeof(desc_config_pc) == PC_CONFIG_LEN, "PC configuration length");

static const uint8_t desc_config_switch[] = {
    TUD_CONFIG_DESCRIPTOR(1, 1, 0, SW_CONFIG_LEN, 0x00, 100),
    TUD_HID_INOUT_DESCRIPTOR(0, 0, HID_ITF_PROTOCOL_NONE, sizeof(desc_report_switch), 0x02, 0x81, 64, 1),
};

uint8_t const *tud_descriptor_configuration_cb(uint8_t index) {
    (void)index;
    return g_usb_mode ? desc_config_switch : desc_config_pc;
}

// ------------------------------------------------------------------ BOS + Microsoft OS 2.0 (PC mode only)
// Windows asks for the descriptor set with this vendor request and binds WinUSB to the WebUSB interface only
// (function subset). A compatible ID outside a function subset would put WinUSB on the whole device and the
// keyboard would stop working. Windows caches the result per VID/PID/bcdDevice; bcdDevice is the firmware
// version, so a new version is read afresh.
#define VENDOR_REQ_MS_OS_20 0x01
#define MS_OS_20_DESC_LEN 0xB2
#define BOS_TOTAL_LEN (TUD_BOS_DESC_LEN + TUD_BOS_MICROSOFT_OS_DESC_LEN)

static const uint8_t desc_bos[] = {
    TUD_BOS_DESCRIPTOR(BOS_TOTAL_LEN, 1),
    TUD_BOS_MS_OS_20_DESCRIPTOR(MS_OS_20_DESC_LEN, VENDOR_REQ_MS_OS_20),
};
_Static_assert(sizeof(desc_bos) == BOS_TOTAL_LEN, "BOS length");

static const uint8_t desc_ms_os_20[] = {
    // set header: length, type, Windows version (8.1), total length
    U16_TO_U8S_LE(0x000A), U16_TO_U8S_LE(MS_OS_20_SET_HEADER_DESCRIPTOR), U32_TO_U8S_LE(0x06030000),
    U16_TO_U8S_LE(MS_OS_20_DESC_LEN),
    // configuration subset: length, type, configuration index, reserved, subset length
    U16_TO_U8S_LE(0x0008), U16_TO_U8S_LE(MS_OS_20_SUBSET_HEADER_CONFIGURATION), 0, 0,
    U16_TO_U8S_LE(MS_OS_20_DESC_LEN - 0x0A),
    // function subset (the WebUSB interface): length, type, first interface, reserved, subset length
    U16_TO_U8S_LE(0x0008), U16_TO_U8S_LE(MS_OS_20_SUBSET_HEADER_FUNCTION), ITF_PC_VENDOR, 0,
    U16_TO_U8S_LE(MS_OS_20_DESC_LEN - 0x0A - 0x08),
    // compatible ID "WINUSB"
    U16_TO_U8S_LE(0x0014), U16_TO_U8S_LE(MS_OS_20_FEATURE_COMPATBLE_ID), 'W', 'I', 'N', 'U', 'S', 'B', 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    // registry property DeviceInterfaceGUIDs (REG_MULTI_SZ) = {0C7384E6-CBC6-458D-B663-46F155D7D2E0}
    U16_TO_U8S_LE(MS_OS_20_DESC_LEN - 0x0A - 0x08 - 0x08 - 0x14), U16_TO_U8S_LE(MS_OS_20_FEATURE_REG_PROPERTY),
    U16_TO_U8S_LE(0x0007), U16_TO_U8S_LE(0x002A),
    'D', 0, 'e', 0, 'v', 0, 'i', 0, 'c', 0, 'e', 0, 'I', 0, 'n', 0, 't', 0, 'e', 0, 'r', 0, 'f', 0, 'a', 0, 'c', 0,
    'e', 0, 'G', 0, 'U', 0, 'I', 0, 'D', 0, 's', 0, 0, 0,
    U16_TO_U8S_LE(0x0050),
    '{', 0, '0', 0, 'C', 0, '7', 0, '3', 0, '8', 0, '4', 0, 'E', 0, '6', 0, '-', 0, 'C', 0, 'B', 0, 'C', 0, '6', 0,
    '-', 0, '4', 0, '5', 0, '8', 0, 'D', 0, '-', 0, 'B', 0, '6', 0, '6', 0, '3', 0, '-', 0, '4', 0, '6', 0, 'F', 0,
    '1', 0, '5', 0, '5', 0, 'D', 0, '7', 0, 'D', 0, '2', 0, 'E', 0, '0', 0, '}', 0, 0, 0, 0, 0,
};
_Static_assert(sizeof(desc_ms_os_20) == MS_OS_20_DESC_LEN, "MS OS 2.0 descriptor set length");

// the Switch personality has no BOS (bcdUSB 2.0): a request for one is stalled
uint8_t const *tud_descriptor_bos_cb(void) { return g_usb_mode ? NULL : desc_bos; }

bool tud_vendor_control_xfer_cb(uint8_t rhport, uint8_t stage, tusb_control_request_t const *request) {
    if (g_usb_mode) return false;
    if (stage != CONTROL_STAGE_SETUP) return true;
    if (request->bmRequestType_bit.type == TUSB_REQ_TYPE_VENDOR &&
        request->bmRequestType_bit.direction == TUSB_DIR_IN &&
        request->bmRequestType_bit.recipient == TUSB_REQ_RCPT_DEVICE &&
        request->bRequest == VENDOR_REQ_MS_OS_20 && request->wValue == 0 && request->wIndex == 7)
        return tud_control_xfer(rhport, request, (void *)(uintptr_t)desc_ms_os_20, MS_OS_20_DESC_LEN);
    return false;
}

// ------------------------------------------------------------------ strings
static const char *const strings_pc[] = {NULL, "KTaiko project", "KTaiko", NULL /* serial */, "KTaiko config",
                                         "KTaiko config (WebUSB)"};
static const char *const strings_switch[] = {NULL, "HORI CO.,LTD.", "HORIPAD S"};
static const char *const strings_tatacon[] = {NULL, "HORI CO.,LTD.", "Taiko Controller"};

static uint16_t desc_str[33];

uint16_t const *tud_descriptor_string_cb(uint8_t index, uint16_t langid) {
    (void)langid;
    char serial[2 * PICO_UNIQUE_BOARD_ID_SIZE_BYTES + 1];
    const char *s;
    uint8_t n;
    if (index == 0) {
        desc_str[1] = 0x0409;
        n = 1;
    } else {
        if (g_usb_mode) {
            const char *const *sw = g_usb_sw_type == SW_TYPE_TATACON ? strings_tatacon : strings_switch;
            size_t count = g_usb_sw_type == SW_TYPE_TATACON ? sizeof(strings_tatacon) / sizeof(strings_tatacon[0])
                                                            : sizeof(strings_switch) / sizeof(strings_switch[0]);
            if (index >= count) return NULL;
            s = sw[index];
        } else {
            if (index >= sizeof(strings_pc) / sizeof(strings_pc[0])) return NULL;
            if (index == 3) {
                pico_get_unique_board_id_string(serial, sizeof(serial));
                s = serial;
            } else {
                s = strings_pc[index];
            }
        }
        n = (uint8_t)strlen(s);
        if (n > 32) n = 32;
        for (uint8_t i = 0; i < n; i++) desc_str[1 + i] = (uint8_t)s[i];
    }
    desc_str[0] = (uint16_t)((TUSB_DESC_STRING << 8) | (2 * n + 2));
    return desc_str;
}
