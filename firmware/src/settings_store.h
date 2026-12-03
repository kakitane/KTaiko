/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

// Non-volatile settings in two flash sectors (A/B), portable part.
// Record: magic "KTS1" | schema u16 | count u16 | seq u32 | int32 value[count] | crc32 (of all before)
// Load picks the valid record with the newest sequence number; save writes the other sector, so a
// power loss during a save leaves the previous record intact.
#pragma once
#include <stddef.h>
#include <stdint.h>
#include "params.h"

#define SETTINGS_SECTOR_SIZE 4096u
#define SETTINGS_MAGIC 0x3153544Bu      // "KTS1" little-endian
#define SETTINGS_SCHEMA 1u

typedef struct {
    const uint8_t *(*read)(int sector);                          // pointer to the sector's bytes
    int (*write)(int sector, const uint8_t *data, size_t len);   // erase sector + program; 0 = ok
} settings_flash_ops_t;

typedef enum { LOAD_DEFAULTS = 0, LOAD_OK = 1, LOAD_MIGRATED = 2 } load_result_t;

uint32_t kt_crc32(const uint8_t *p, size_t n);
size_t settings_pack(const kt_settings_t *s, uint32_t seq, uint8_t *out, size_t cap);
// Returns 1 and fills s/seq if buf holds a valid record (missing newer parameters get defaults).
int settings_unpack(const uint8_t *buf, size_t len, kt_settings_t *s, uint32_t *seq, int *migrated);

typedef struct {
    const settings_flash_ops_t *ops;
    int active;          // sector holding the current record (-1 = none)
    uint32_t seq;
} settings_store_t;

load_result_t settings_load(settings_store_t *st, const settings_flash_ops_t *ops, kt_settings_t *s);
int settings_save(settings_store_t *st, const kt_settings_t *s);   // 0 = ok
// Save the stored record (defaults if there is none) with only parameter `id` changed: values changed in RAM
// but not saved stay unsaved (MODE button). 0 = ok, -3 = invalid id/value.
int settings_save_one(settings_store_t *st, int id, int32_t value);
