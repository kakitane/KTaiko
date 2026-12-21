/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

#pragma once
#include <stdint.h>

enum { BENCH_MA = 500, MAX_LOAD_MA = 100, CONFIRM_MS = 30000, RUN_MS = 60000 };
typedef enum { CMD_NONE, CMD_BAD, CMD_STATUS, CMD_ARM, CMD_VBUS, CMD_STOP } bench_op_t;
typedef struct {
    bench_op_t op;
    uint16_t board_ma, load_ma, mv;
} bench_cmd_t;

typedef struct {
    char line[32];
    unsigned used;
} bench_parser_t;

bench_cmd_t bench_feed(bench_parser_t *parser, char ch);
