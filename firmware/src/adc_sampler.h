/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

// Continuous 4-channel ADC capture: 500 ksps round-robin AIN0..AIN3 (125 ksps per channel) into a
// 1024-sample ring by a single endless RP2350 DMA channel, so capture never stops.
// Sample i of the ring belongs to channel i % 4.
#pragma once
#include <stdint.h>

#define SAMPLER_RING 1024u

extern volatile uint16_t g_sampler_ring[SAMPLER_RING];

void sampler_start(void);
uint32_t sampler_write_index(void);   // ring index the DMA writes next (0..SAMPLER_RING-1)
