/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

// Single-producer single-consumer queue: core1 (detector) -> core0 (USB). Lock-free; the producer only
// writes head, the consumer only writes tail. __sync_synchronize() is a full barrier (DMB on Cortex-M33).
// If the queue is full the event is counted in `dropped` (64 entries = 64 hits within one USB poll gap,
// which does not happen in play; the counter makes it visible in the monitor if it ever does).
#pragma once
#include <stdint.h>
#include "detector.h"

#define HITQ_SIZE 64u   // power of two

typedef struct {
    det_event_t ev[HITQ_SIZE];
    uint32_t decided_us[HITQ_SIZE];  // same hardware clock as USB deadlines, unlike detector frame time
    volatile uint32_t head, tail;
    volatile uint32_t dropped;
} hitq_t;

static inline void hitq_init(hitq_t *q) { q->head = q->tail = q->dropped = 0; }

static inline int hitq_push(hitq_t *q, const det_event_t *e, uint32_t decided_us) {
    uint32_t h = q->head;
    if (h - q->tail >= HITQ_SIZE) { q->dropped++; return 0; }
    __sync_synchronize();
    q->ev[h & (HITQ_SIZE - 1)] = *e;
    q->decided_us[h & (HITQ_SIZE - 1)] = decided_us;
    __sync_synchronize();
    q->head = h + 1;
    return 1;
}

static inline int hitq_pop(hitq_t *q, det_event_t *e, uint32_t *decided_us) {
    uint32_t t = q->tail;
    if (t == q->head) return 0;
    __sync_synchronize();
    *e = q->ev[t & (HITQ_SIZE - 1)];
    *decided_us = q->decided_us[t & (HITQ_SIZE - 1)];
    __sync_synchronize();
    q->tail = t + 1;
    return 1;
}
