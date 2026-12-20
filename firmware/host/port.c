/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

#include "port.h"
#include "params.h"

// Bench policy, in addition to positive rail confirmation. Never sleep in the USB task.
enum { RAMP_MIN_MS = 20, RAMP_TIMEOUT_MS = 100 };

static void power_down(host_port_t *p, port_state_t next) {
    // U5 clamps D-/D+ to the switched rail. Disable all transmitters before dropping EN.
    p->io->release_bus();
    p->io->power(false);
    p->state = next;
}

void port_init(host_port_t *p, int board_rev, const port_io_t *io) {
    *p = (host_port_t){.state = PORT_ABSENT, .io = io, .ramp_timeout_ms = RAMP_TIMEOUT_MS};
    if (board_rev == KT_BOARD_REV10) power_down(p, PORT_OFF);
}

static bool allowed(const port_inputs_t *in) {
    return in->upstream_ready && in->qualified && in->board_ma && in->load_ma &&
           (uint32_t)in->board_ma + in->load_ma <= in->granted_ma;
}

bool port_start(host_port_t *p, const port_inputs_t *in, uint32_t now_ms) {
    if (p->state != PORT_OFF || !allowed(in) || in->fault || in->vbus_good) return false;
    p->io->power(true);
    p->enabled_ms = now_ms;
    p->state = PORT_RAMP;
    return true;
}

void port_poll(host_port_t *p, const port_inputs_t *in, uint32_t now_ms) {
    if (p->state != PORT_RAMP && p->state != PORT_ACTIVE) return;
    uint32_t elapsed = now_ms - p->enabled_ms;
    if (in->fault || (p->state == PORT_ACTIVE && !in->vbus_good)) {
        power_down(p, PORT_FAULT);
    } else if (!allowed(in)) {
        power_down(p, PORT_OFF);
    } else if (p->state == PORT_RAMP) {
        if (elapsed >= p->ramp_timeout_ms) {
            power_down(p, PORT_FAULT);
        } else if (elapsed >= RAMP_MIN_MS && in->vbus_good) {
            if (p->io->start_bus()) p->state = PORT_ACTIVE;
            else power_down(p, PORT_FAULT);
        }
    }
}

void port_stop(host_port_t *p) {
    if (p->state == PORT_RAMP || p->state == PORT_ACTIVE) power_down(p, PORT_OFF);
}
