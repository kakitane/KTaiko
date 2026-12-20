/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

// Rev 1.0 J3 sequencing shared by the standalone bench and simulated I/O.
#pragma once
#include <stdbool.h>
#include <stdint.h>

typedef enum {
    PORT_ABSENT, PORT_OFF, PORT_RAMP, PORT_ACTIVE, PORT_FAULT
} port_state_t;

typedef struct {
    bool upstream_ready;    // configured and awake
    bool qualified;         // verified silicon, power source and load combination
    bool fault;             // asserted /FAULT, already inverted
    bool vbus_good;         // rail confirmation, independent of /FAULT
    uint16_t granted_ma;    // total permitted draw, including the board
    uint16_t board_ma;      // worst-case board draw
    uint16_t load_ma;       // worst-case attached load, including charging
} port_inputs_t;

typedef struct {
    void (*release_bus)(void); // synchronous: stop the engine and leave D-/D+ high impedance
    void (*power)(bool enable);
    bool (*start_bus)(void);   // nonblocking; false may leave a partially configured engine
} port_io_t;

typedef struct {
    port_state_t state;
    uint32_t enabled_ms;
    uint32_t ramp_timeout_ms;
    const port_io_t *io;
} host_port_t;

// Cold boot only. Poll from one owner; start is an explicit request, never an automatic retry.
void port_init(host_port_t *p, int board_rev, const port_io_t *io);
bool port_start(host_port_t *p, const port_inputs_t *in, uint32_t now_ms);
void port_poll(host_port_t *p, const port_inputs_t *in, uint32_t now_ms);
void port_stop(host_port_t *p);
