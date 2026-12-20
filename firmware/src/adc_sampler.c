/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

#include "adc_sampler.h"

#include "pico.h"   // pulls in boards/ktaiko.h (PICO_BOARD=ktaiko)
#include "hardware/adc.h"
#include "hardware/dma.h"
#include "hardware/sync.h"

volatile uint16_t g_sampler_ring[SAMPLER_RING] __attribute__((aligned(SAMPLER_RING * 2)));
static int dma_ch;

void sampler_start(void) {
    adc_init();
    for (int i = 0; i < 4; i++) adc_gpio_init(KTAIKO_ADC_FIRST_GPIO + i);
    adc_select_input(0);
    adc_set_round_robin(0x0F);
    adc_fifo_setup(true, true, 1, false, false);     // DREQ at 1 sample, no error bit, 12-bit samples
    adc_set_clkdiv(0);                               // 96 ADC clocks per conversion -> 500 ksps
    dma_ch = dma_claim_unused_channel(true);
    dma_channel_config c = dma_channel_get_default_config((uint)dma_ch);
    channel_config_set_transfer_data_size(&c, DMA_SIZE_16);
    channel_config_set_read_increment(&c, false);
    channel_config_set_write_increment(&c, true);
    channel_config_set_ring(&c, true, 11);           // wrap the write address every 2048 bytes
    channel_config_set_dreq(&c, DREQ_ADC);
    // RP2350 endless mode: one channel runs continuously with no ping-pong hand-over race
    uint32_t endless = ((uint32_t)DMA_CH0_TRANS_COUNT_MODE_VALUE_ENDLESS << DMA_CH0_TRANS_COUNT_MODE_LSB) | SAMPLER_RING;
    dma_channel_configure((uint)dma_ch, &c, g_sampler_ring, &adc_hw->fifo, endless, true);
    adc_run(true);
}

uint32_t sampler_write_index(void) {
    uint32_t wa = dma_hw->ch[dma_ch].write_addr;
    __dmb();   // order DMA write pointer read before subsequent sample reads from g_sampler_ring
    return ((wa - (uint32_t)(uintptr_t)g_sampler_ring) / 2u) & (SAMPLER_RING - 1);
}
