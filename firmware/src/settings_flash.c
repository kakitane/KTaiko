/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

#include "settings_flash.h"

#include <string.h>

#include "hardware/flash.h"
#include "hardware/sync.h"
#include "pico/flash.h"

#define SETTINGS_FLASH_OFFSET (PICO_FLASH_SIZE_BYTES - 2u * SETTINGS_SECTOR_SIZE)

static const uint8_t *fl_read(int sector) {
    return (const uint8_t *)(XIP_BASE + SETTINGS_FLASH_OFFSET + (uint32_t)sector * SETTINGS_SECTOR_SIZE);
}

typedef struct {
    uint32_t offset;
    const uint8_t *data;
    size_t len;
} write_job_t;

static uint8_t page_buf[1024];
volatile int g_settings_flash_multicore;

static void do_write(void *p) {   // runs with interrupts off and the other core parked in RAM
    const write_job_t *j = p;
    flash_range_erase(j->offset, SETTINGS_SECTOR_SIZE);
    size_t n = (j->len + FLASH_PAGE_SIZE - 1) / FLASH_PAGE_SIZE * FLASH_PAGE_SIZE;
    flash_range_program(j->offset, page_buf, n);
}

static int fl_write(int sector, const uint8_t *data, size_t len) {
    if (len > sizeof(page_buf)) return -1;
    memset(page_buf, 0xFF, sizeof(page_buf));
    memcpy(page_buf, data, len);
    write_job_t j = {SETTINGS_FLASH_OFFSET + (uint32_t)sector * SETTINGS_SECTOR_SIZE, page_buf, len};
    if (!g_settings_flash_multicore) {
        // core1 not running yet (boot-time "restore defaults"): flash_safe_execute would refuse,
        // and nothing else executes from flash, so interrupts off is enough
        uint32_t irq = save_and_disable_interrupts();
        do_write(&j);
        restore_interrupts(irq);
        return 0;
    }
    return flash_safe_execute(do_write, &j, 100) == PICO_OK ? 0 : -1;
}

const settings_flash_ops_t g_settings_flash_ops = {fl_read, fl_write};
