# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

"""Layout metrics of a KTaiko board (run with KiCad's python.exe; reads the board only).

Prints track length per layer, signal copper on the bottom (ground-plane) layer, via counts, the length
and via count of the critical nets, and how much of the board the bottom GND pour covers.
Usage: python.exe tools/layout_stats.py [board.kicad_pcb] [--out reports/layout_stats.txt]
"""
import argparse
import collections
import os
import sys

import pcbnew

HW = os.path.normpath(os.path.join(os.path.dirname(__file__), '..'))

GROUPS = [
    ('USB', ['/UDP', '/UDM', '/USB_DP', '/USB_DM']),
    ('USB CC', ['/CC1', '/CC2']),
    ('USB Host', ['/HOST_DP', '/HOST_DM', '/HOST_DP_C', '/HOST_DM_C',
                  '/HOST_EN', '/HOST_FAULT', '/HOST_ILIM', '/HOST_VBUS']),
    ('BOOT strap', ['/QSPI_SS']),
    ('Board ID', ['/BOARD_ID']),
    ('Core regulator', ['/VREG_LX', '/VREG_AVDD', '/DVDD']),
    ('Crystal', ['/XIN', '/XOUT', '/XTAL_O']),
    ('Sensor in', ['/SEN0', '/SEN1', '/SEN2', '/SEN3']),
    ('ADC in', ['/AIN0', '/AIN1', '/AIN2', '/AIN3']),
    ('Bias', ['/VBIAS']),
    ('SWD / RUN', ['/SWCLK', '/SWDIO', '/RUN']),
    ('Buttons / LEDs', ['/BOOT_SW', '/MODE_BTN', '/LED_PC', '/LED_PC_A', '/LED_SW', '/LED_SW_A']),
    ('Macro keys', ['/KEY%d' % i for i in range(12)]),
    ('Power', ['/VBUS', '/VBUS_F', '/+3V3', '/AVDD']),
]


def mm(v):
    return pcbnew.ToMM(v)


def mm2(a):
    return a / 1e12


def main():
    ap = argparse.ArgumentParser(description='Layout metrics of a KTaiko board')
    ap.add_argument('board', nargs='?', default=os.path.join(HW, 'ktaiko.kicad_pcb'))
    ap.add_argument('--out', help='write report to this file')
    ns = ap.parse_args()
    out = ns.out
    path = ns.board
    b = pcbnew.LoadBoard(path)
    tracks = [t for t in b.GetTracks() if t.GetClass() in ('PCB_TRACK', 'PCB_ARC')]
    vias = [t for t in b.GetTracks() if t.GetClass() == 'PCB_VIA']
    lines = []
    w = lines.append

    def length(ts):
        return sum(mm(t.GetLength()) for t in ts)

    w('Layout metrics of %s' % os.path.basename(path))
    w('')
    for layer, name in ((pcbnew.F_Cu, 'top (F.Cu)'), (pcbnew.B_Cu, 'bottom (B.Cu)')):
        ts = [t for t in tracks if t.GetLayer() == layer]
        w('track length %-14s %7.1f mm' % (name, length(ts)))
    bsig = [t for t in tracks if t.GetLayer() == pcbnew.B_Cu and t.GetNetname() != '/GND']
    w('signal copper on the bottom layer %6.1f mm (everything except GND)' % length(bsig))
    per = collections.defaultdict(float)
    for t in bsig:
        per[t.GetNetname()] += mm(t.GetLength())
    if per:
        w('  ' + ', '.join('%s %.1f' % (n.lstrip('/'), v) for n, v in sorted(per.items(), key=lambda x: -x[1])))
    # right-angle corners: two tracks of one net and layer meeting at an end at 90 degrees (a corner
    # inside a pad, or with a leg shorter than 0.1 mm, is not visible and is not counted)
    ends = collections.defaultdict(list)
    for t in tracks:
        if t.GetClass() != 'PCB_TRACK' or t.GetLength() == 0:
            continue
        for p, q in ((t.GetStart(), t.GetEnd()), (t.GetEnd(), t.GetStart())):
            ends[(t.GetNetname(), t.GetLayer(), p.x, p.y)].append((q.x - p.x, q.y - p.y))
    pads = [pad for fp in b.GetFootprints() for pad in fp.Pads()]
    square = collections.Counter()
    for (net, layer, x, y), dirs in ends.items():
        if any(pad.IsOnLayer(layer) and pad.HitTest(pcbnew.VECTOR2I(x, y)) for pad in pads):
            continue
        if len(dirs) == 2 and min(mm(int((dx * dx + dy * dy) ** 0.5)) for dx, dy in dirs) >= 0.1:
            (ax, ay), (bx, by) = dirs
            if abs(ax * bx + ay * by) < 0.05 * (ax * ax + ay * ay) ** 0.5 * (bx * bx + by * by) ** 0.5:
                square[net.lstrip('/')] += 1
    w('right-angle track corners: %d' % sum(square.values()))
    if square:
        w('  ' + ', '.join('%s %d' % kv for kv in sorted(square.items(), key=lambda x: (-x[1], x[0]))))
    w('')
    gnd = [v for v in vias if v.GetNetname() == '/GND']
    sig = [v for v in vias if v.GetNetname() != '/GND']
    w('vias: %d GND, %d other (%d of them fixed hand-placed, %d from the autorouter)'
      % (len(gnd), len(sig), sum(1 for v in sig if v.IsLocked()), sum(1 for v in sig if not v.IsLocked())))
    if sig:
        c = collections.Counter(v.GetNetname().lstrip('/') for v in sig)
        w('  ' + ', '.join('%s %d' % kv for kv in sorted(c.items(), key=lambda x: (-x[1], x[0]))))
    w('')
    w('%-16s %-11s %8s %8s %5s' % ('group', 'net', 'top mm', 'bot mm', 'vias'))
    for g, nets in GROUPS:
        for n in nets:
            ts = [t for t in tracks if t.GetNetname() == n]
            if not ts and not b.FindNet(n):
                continue
            top = length([t for t in ts if t.GetLayer() == pcbnew.F_Cu])
            bot = length([t for t in ts if t.GetLayer() == pcbnew.B_Cu])
            nv = sum(1 for v in vias if v.GetNetname() == n)
            w('%-16s %-11s %8.1f %8.1f %5d' % (g, n.lstrip('/'), top, bot, nv))
            g = ''
    w('')
    outline = pcbnew.SHAPE_POLY_SET()
    b.GetBoardPolygonOutlines(outline, False)
    board_area = mm2(outline.Area())
    for layer, name in ((pcbnew.B_Cu, 'bottom'), (pcbnew.F_Cu, 'top')):
        zs = [z for z in b.Zones() if z.GetNetname() == '/GND' and z.GetLayer() == layer]
        if not zs:
            continue
        # the main pour (the small core-regulator ground zones are GND too)
        fill = max((z.GetFilledPolysList(layer) for z in zs), key=lambda f: f.Area())
        areas = sorted((mm2(abs(fill.Outline(i).Area())) for i in range(fill.OutlineCount())), reverse=True)
        total = sum(areas) - sum(mm2(abs(fill.Hole(i, h).Area())) for i in range(fill.OutlineCount())
                                 for h in range(fill.HoleCount(i)))
        w('GND pour %-6s %6.1f mm2 = %4.1f %% of the board (%.1f mm2), %d piece(s), largest %.1f mm2'
          % (name, total, 100 * total / board_area, board_area, len(areas), areas[0] if areas else 0))
    text = '\n'.join(lines) + '\n'
    sys.stdout.write(text)
    if out:
        with open(out, 'w', encoding='utf-8', newline='\n') as f:
            f.write(text)


if __name__ == '__main__':
    main()
