/*
 * SPDX-FileCopyrightText: 2026 kakitane
 *
 * SPDX-License-Identifier: Apache-2.0
 */

#include "commands.h"
#include <string.h>

static unsigned number(const char **p) {
    unsigned n = 0;
    while (**p >= '0' && **p <= '9') {
        n = n * 10 + (unsigned)(*(*p)++ - '0');
        if (n > 9999) return 0;
    }
    return n;
}

static bench_cmd_t parse(const char *line) {
    if (!strcmp(line, "status")) return (bench_cmd_t){.op = CMD_STATUS};
    if (!strcmp(line, "stop")) return (bench_cmd_t){.op = CMD_STOP};
    if (!strncmp(line, "arm ", 4)) {
        const char *p = line + 4;
        unsigned board = number(&p);
        if (board && *p == ' ') {
            p++;
            unsigned load = number(&p);
            if (!*p && load && load <= MAX_LOAD_MA && board + load <= BENCH_MA)
                return (bench_cmd_t){.op = CMD_ARM, .board_ma = board, .load_ma = load};
        }
    } else if (!strncmp(line, "vbus ", 5)) {
        const char *p = line + 5;
        unsigned mv = number(&p);
        if (!*p && mv >= 4750 && mv <= 5250) return (bench_cmd_t){.op = CMD_VBUS, .mv = mv};
    }
    return (bench_cmd_t){.op = CMD_BAD};
}

bench_cmd_t bench_feed(bench_parser_t *p, char ch) {
    if (ch == '\r' || ch == '\n') {
        if (p->used == sizeof(p->line)) {
            p->used = 0;
            return (bench_cmd_t){.op = CMD_BAD};
        }
        p->line[p->used] = 0;
        p->used = 0;
        return p->line[0] ? parse(p->line) : (bench_cmd_t){0};
    }
    // Reject a whole malformed line, including any valid-looking suffix.
    if (ch < ' ' || ch > '~' || p->used >= sizeof(p->line) - 1) p->used = sizeof(p->line);
    else p->line[p->used++] = ch;
    return (bench_cmd_t){0};
}
