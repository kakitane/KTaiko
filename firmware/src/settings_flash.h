/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

#pragma once
#include "settings_store.h"

// The two settings sectors are the last 8 KB of the 2 MB in-package flash (far beyond the firmware image).
extern const settings_flash_ops_t g_settings_flash_ops;

// Set to 1 once core1 has called multicore_lockout_victim_init(); before that, saves are done with
// interrupts disabled instead of flash_safe_execute (which refuses while core1 is not a lockout victim).
extern volatile int g_settings_flash_multicore;

// Optional hooks invoked only when a flash erase/program actually happens (not on no-op saves).
extern void (*g_settings_flash_before_write)(void);
extern void (*g_settings_flash_after_write)(void);
