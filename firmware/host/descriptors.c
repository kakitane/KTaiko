/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

// CDC-only test personality. Never linked into the keyboard or Switch firmware.
#include "tusb.h"
#include "pico/unique_id.h"
#include "commands.h"

static const tusb_desc_device_t device = {
    .bLength = sizeof(tusb_desc_device_t), .bDescriptorType = TUSB_DESC_DEVICE,
    .bcdUSB = 0x0200, .bDeviceClass = TUSB_CLASS_MISC, .bDeviceSubClass = MISC_SUBCLASS_COMMON,
    .bDeviceProtocol = MISC_PROTOCOL_IAD, .bMaxPacketSize0 = CFG_TUD_ENDPOINT0_SIZE,
    .idVendor = 0x1209, .idProduct = 0xD0CA, .bcdDevice = 0x0001,
    .iManufacturer = 1, .iProduct = 2, .iSerialNumber = 3, .bNumConfigurations = 1,
};
static const uint8_t config[] = {
    TUD_CONFIG_DESCRIPTOR(1, 2, 0, TUD_CONFIG_DESC_LEN + TUD_CDC_DESC_LEN, 0, BENCH_MA),
    TUD_CDC_DESCRIPTOR(0, 0, 0x81, 8, 0x02, 0x82, 64),
};

const uint8_t *tud_descriptor_device_cb(void) { return (const uint8_t *)&device; }
const uint8_t *tud_descriptor_configuration_cb(uint8_t index) { return index == 0 ? config : NULL; }

const uint16_t *tud_descriptor_string_cb(uint8_t index, uint16_t lang) {
    (void)lang;
    static uint16_t buf[32];
    char serial[2 * PICO_UNIQUE_BOARD_ID_SIZE_BYTES + 4] = "J3-";
    const char *s;
    unsigned n = 0;
    switch (index) {
    case 0: buf[1] = 0x0409; n = 1; s = ""; break;
    case 1: s = "KTaiko"; break;
    case 2: s = "KTaiko J3 Bench"; break;
    case 3: pico_get_unique_board_id_string(serial + 3, sizeof(serial) - 3); s = serial; break;
    default: return NULL;
    }
    while (*s && n < 31) buf[++n] = (uint8_t)*s++;
    buf[0] = (TUSB_DESC_STRING << 8) | (2 * n + 2);
    return buf;
}
