/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

#include <assert.h>
#include <stdio.h>
#include <string.h>
#include "params.h"
#include "port.h"
#include "commands.h"

static char trace[32];
static bool powered, driving, fail_start;
static void record(char action) {
    size_t i = strlen(trace);
    assert(i + 1 < sizeof(trace));
    trace[i] = action;
    trace[i + 1] = 0;
}

static void release_bus(void) { driving = false; record('Z'); }
static void power(bool enable) {
    assert(!driving);
    powered = enable;
    record(enable ? '+' : '-');
}
static bool start_bus(void) {
    assert(powered && !driving);
    driving = true;
    record('S');
    return !fail_start;
}
static const port_io_t io = {release_bus, power, start_bus};
// Synthetic boundary case, not a measured allowance for a real device.
static const port_inputs_t ready = {.qualified = true, .upstream_ready = true,
                                     .board_ma = 60, .load_ma = 40, .granted_ma = 100};

static bench_cmd_t line(const char *text) {
    bench_parser_t parser = {0};
    for (; *text; text++) assert(bench_feed(&parser, *text).op == CMD_NONE);
    bench_cmd_t cmd = bench_feed(&parser, '\r');
    assert(bench_feed(&parser, '\n').op == CMD_NONE);
    return cmd;
}

static void test_commands(void) {
    assert(line("").op == CMD_NONE);
    assert(line("status").op == CMD_STATUS);
    assert(line("stop").op == CMD_STOP);
    bench_cmd_t arm = line("arm 400 100");
    assert(arm.op == CMD_ARM && arm.board_ma == 400 && arm.load_ma == 100);
    assert(line("vbus 4750").mv == 4750 && line("vbus 5250").mv == 5250);
    static const char *const invalid[] = {
        "arm", "arm 100", "arm 0 10", "arm 90 0", "arm 401 100", "arm 60 101", "arm 40 65537",
        "arm -10 80", "arm 40 10x", "arm 20 10 30", "vbus 4749", "vbus 5251", "vbus 5.0",
        "vbus 5000x", "vbus 4294972296", "0123456789012345678901234567890123456789arm 40 50"
    };
    for (size_t i = 0; i < sizeof invalid / sizeof *invalid; i++) assert(line(invalid[i]).op == CMD_BAD);
    bench_parser_t parser = {0};
    bench_feed(&parser, '\0');
    assert(bench_feed(&parser, '\n').op == CMD_BAD);
}

int main(void) {
    test_commands();
    host_port_t p;
    for (int rev = 0; rev <= KT_BOARD_REV10 + 1; rev++) {
        if (rev == KT_BOARD_REV10) continue;
        port_init(&p, rev, &io);
        assert(!port_start(&p, &ready, 0));
        port_poll(&p, &ready, 100);
        port_stop(&p);
        assert(p.state == PORT_ABSENT && !trace[0]);
    }

    port_init(&p, KT_BOARD_REV10, &io);
    assert(p.state == PORT_OFF && !strcmp(trace, "Z-"));
    for (int i = 0; i < 8; i++) {
        port_inputs_t in = ready;
        switch (i) {
        case 0: in.qualified = false; break;
        case 1: in.upstream_ready = false; break;
        case 2: in.fault = true; break;
        case 3: in.vbus_good = true; break;
        case 4: in.board_ma = 0; break;
        case 5: in.load_ma = 0; break;
        case 6: in.load_ma++; break;
        case 7: in.load_ma = UINT16_MAX; break;
        }
        assert(!port_start(&p, &in, 0) && !powered && !strcmp(trace, "Z-"));
    }

    for (int active = 0; active <= 1; active++) {
        for (int reason = 0; reason < 5; reason++) {
            trace[0] = 0;
            port_init(&p, KT_BOARD_REV10, &io);
            port_inputs_t in = ready;
            uint32_t t = UINT32_MAX - 10;
            assert(port_start(&p, &in, t));
            assert(!port_start(&p, &in, t));
            in.vbus_good = true;
            port_poll(&p, &in, t + 19);
            assert(p.state == PORT_RAMP && powered && !driving);
            if (active) {
                port_poll(&p, &in, t + 20);
                port_poll(&p, &in, t + 101);
                assert(p.state == PORT_ACTIVE && powered && driving);
            }
            switch (reason) {
            case 0: in.fault = true; break;
            case 1: in.upstream_ready = false; break;
            case 2: in.granted_ma--; break;
            case 3: in.qualified = false; break;
            case 4: port_stop(&p); break;
            }
            port_poll(&p, &in, t + (active ? 102 : 20));
            port_stop(&p);
            port_poll(&p, &ready, t + 200);
            assert(!powered && !driving && !strcmp(trace, active ? "Z-+SZ-" : "Z-+Z-"));
            assert(p.state == (reason == 0 ? PORT_FAULT : PORT_OFF));
            if (!reason) assert(!port_start(&p, &ready, t + 201));
        }
    }

    for (int i = 0; i < 3; i++) {
        trace[0] = 0;
        port_init(&p, KT_BOARD_REV10, &io);
        port_inputs_t in = ready;
        assert(port_start(&p, &in, 0));
        port_poll(&p, &in, 25);
        assert(!driving && p.state == PORT_RAMP);
        fail_start = i == 1;
        in.vbus_good = i != 0;
        port_poll(&p, &in, i == 0 ? 100 : 30);
        if (i == 2) {
            assert(p.state == PORT_ACTIVE);
            in.vbus_good = false;
            port_poll(&p, &in, 31);
        }
        assert(p.state == PORT_FAULT && !powered && !driving);
        assert(!strcmp(trace, i == 0 ? "Z-+Z-" : "Z-+SZ-"));
        assert(!port_start(&p, &ready, 500));
    }
    trace[0] = 0;
    port_init(&p, KT_BOARD_REV10, &io);
    p.ramp_timeout_ms = CONFIRM_MS;
    assert(port_start(&p, &ready, 500));
    port_poll(&p, &ready, 500 + CONFIRM_MS - 1);
    assert(p.state == PORT_RAMP && powered && !driving);
    port_poll(&p, &ready, 500 + CONFIRM_MS);
    assert(p.state == PORT_FAULT && !powered && !driving);
    puts("USB-A host port sequencing and bench commands: PASS");
    return 0;
}
