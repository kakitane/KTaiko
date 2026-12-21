/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

#include "monitor.h"
#include <string.h>

void monitor_add(monitor_t *m, const det_event_t *e, uint32_t decided_us, key_result_t result, const keyout_t *k) {
    if (m->count == sizeof(m->hits) / sizeof(m->hits[0])) {
        if (m->dropped < 255) m->dropped++;
        return;
    }
    monitor_hit_t *h = &m->hits[m->count++];
    *h = (monitor_hit_t){.event = *e, .decided_us = decided_us, .result = result};
    if (result == KEY_DIRECT || result == KEY_QUEUED) h->remaining = k->pending[e->role];
}

void monitor_submitted(monitor_t *m, uint8_t started, const kt_settings_t *s, uint32_t now_us) {
    for (int i = 0; i < m->count; i++) {
        monitor_hit_t *h = &m->hits[i];
        if (!h->remaining || !(started & (1u << h->event.role))) continue;
        if (--h->remaining == 0) {
            h->key = (uint8_t)s->v[P_KEY + h->event.role];
            h->wait_us = now_us - h->decided_us;
        }
    }
}

void monitor_offline(monitor_t *m) {
    for (int i = 0; i < m->count; i++) {
        if (!m->hits[i].remaining) continue;
        m->hits[i].result = KEY_OFFLINE;
        m->hits[i].remaining = 0;
    }
}

int monitor_take(monitor_t *m, monitor_hit_t *out) {
    for (int i = 0; i < m->count; i++) {
        if (m->hits[i].remaining) continue;
        *out = m->hits[i];
        m->count--;
        memmove(m->hits + i, m->hits + i + 1, (m->count - i) * sizeof(*out));
        return 1;
    }
    return 0;
}
