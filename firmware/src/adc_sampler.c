/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

#include "adc_sampler.h"

#include "pico.h"   // pulls in boards/ktaiko.h (PICO_BOARD=ktaiko)
#include "hardware/adc.h"
#include "hardware/dma.h"

uint16_t g_sampler_ring[SAMPLER_RING] __attribute__((aligned(SAMPLER_RING * 2)));
static int dma_a, dma_b;

static void setup_channel(int ch, int chain_to) {
    dma_channel_config c = dma_channel_get_default_config((uint)ch);
    channel_config_set_transfer_data_size(&c, DMA_SIZE_16);
    channel_config_set_read_increment(&c, false);
    channel_config_set_write_increment(&c, true);
    channel_config_set_ring(&c, true, 11);           // wrap the write address every 2048 bytes
    channel_config_set_dreq(&c, DREQ_ADC);
    channel_config_set_chain_to(&c, (uint)chain_to);
    // TRANS_COUNT is reloaded from this value every time the channel is triggered
    dma_channel_configure((uint)ch, &c, g_sampler_ring, &adc_hw->fifo, SAMPLER_RING, false);
}

void sampler_start(void) {
    adc_init();
    for (int i = 0; i < 4; i++) adc_gpio_init(KTAIKO_ADC_FIRST_GPIO + i);
    adc_select_input(0);
    adc_set_round_robin(0x0F);
    adc_fifo_setup(true, true, 1, false, false);     // DREQ at 1 sample, no error bit, 12-bit samples
    adc_set_clkdiv(0);                               // 96 ADC clocks per conversion -> 500 ksps
    dma_a = dma_claim_unused_channel(true);
    dma_b = dma_claim_unused_channel(true);
    setup_channel(dma_a, dma_b);
    setup_channel(dma_b, dma_a);
    dma_channel_start((uint)dma_a);
    adc_run(true);
}

uint32_t sampler_write_index(void) {
    // the busy channel's write pointer; both point to the same place at a hand-over
    uint32_t wa = dma_channel_is_busy((uint)dma_a) ? dma_hw->ch[dma_a].write_addr : dma_hw->ch[dma_b].write_addr;
    return ((wa - (uint32_t)(uintptr_t)g_sampler_ring) / 2u) & (SAMPLER_RING - 1);
}
