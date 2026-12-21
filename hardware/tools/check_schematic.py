# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

"""Self-checks on hardware/ktaiko.kicad_sch (reads the file KiCad saved, not the generator).

1. Every symbol placed on the board has a Footprint, and that footprint exists in lib/ktaiko.pretty.
2. Every assembled part (Assembly=SMT/HAND) has an LCSC number; reports Basic/Preferred/Extended
   counts from the local JLCPCB database (stock snapshot).
Writes a text report when given a path.
"""
import os
import sqlite3
import sys

sys.path.insert(0, os.path.dirname(__file__))
from sexp import find, find1, parse  # noqa: E402

HW = os.path.normpath(os.path.join(os.path.dirname(__file__), '..'))
DB = os.environ.get('JLC_DB', os.path.expanduser('~/.kicad-mcp/data/jlcpcb_parts.db'))


def props(sym):
    return {p[1]: p[2] for p in find(sym, 'property')}


def main():
    with open(os.path.join(HW, 'ktaiko.kicad_sch'), encoding='utf-8') as f:
        sch = parse(f.read())
    pretty = os.path.join(HW, 'lib', 'ktaiko.pretty')
    out = []
    errors = 0
    rows = []
    for s in find(sch, 'symbol'):
        if not find1(s, 'lib_id'):
            continue
        pr = props(s)
        ref = pr.get('Reference', '?')
        on_board = find1(s, 'on_board')[1] == 'yes'
        in_bom = find1(s, 'in_bom')[1] == 'yes'
        if not on_board:
            continue
        fp = pr.get('Footprint', '')
        if not fp:
            out.append('ERROR %s: no footprint' % ref)
            errors += 1
            continue
        lib, name = fp.split(':')
        if lib != 'ktaiko' or not os.path.exists(os.path.join(pretty, name + '.kicad_mod')):
            out.append('ERROR %s: footprint %s not found in project library' % (ref, fp))
            errors += 1
        rows.append((ref, pr.get('Value', ''), fp, pr.get('LCSC', ''), pr.get('MPN', ''), pr.get('Assembly', 'NONE'), in_bom))
    out.insert(0, 'Footprint check: %d symbols on board, %d errors' % (len(rows), errors))

    if not os.path.exists(DB):
        raise SystemExit('JLC parts database not found: %s (set JLC_DB to override)' % DB)
    db = sqlite3.connect(DB)
    try:
        groups = {}
        for ref, val, fp, lcsc, mpn, asm, in_bom in rows:
            if asm in ('SMT', 'HAND'):
                if not lcsc:
                    out.append('ERROR %s: assembled part without LCSC number' % ref)
                    errors += 1
                    continue
                groups.setdefault((lcsc, asm), []).append(ref)
        out.append('\nBOM lines (LCSC fixed):')
        out.append('%-10s %-5s %-9s %7s  %-22s %s' % ('LCSC', 'ASM', 'type', 'stock', 'MPN', 'refs'))
        ext = set()
        for (lcsc, asm), refs in sorted(groups.items(), key=lambda x: x[1][0]):
            r = db.execute('select library_type, mfr_part, stock from components where lcsc=?', (lcsc,)).fetchone()
            if not r:
                out.append('ERROR %s: %s not in JLC DB (out of stock?)' % (','.join(refs), lcsc))
                errors += 1
                continue
            if r[0] == 'Extended' and asm == 'SMT':
                ext.add(lcsc)
            out.append('%-10s %-5s %-9s %7d  %-22s %s (x%d)' % (lcsc, asm, r[0], r[2], r[1], ','.join(refs), len(refs)))
    finally:
        db.close()
    out.append('\nExtended (fee-bearing) SMT part types: %d -> %s' % (len(ext), ', '.join(sorted(ext))))
    out.append('Hand-soldered lines: %s' % ', '.join(sorted(l for (l, a) in groups if a == 'HAND')))
    out.append('\nRESULT: %s' % ('PASS' if errors == 0 else 'FAIL (%d errors)' % errors))
    text = '\n'.join(out)
    print(text)
    if len(sys.argv) > 1:
        with open(sys.argv[1], 'w', encoding='utf-8', newline='\n') as f:
            f.write(text + '\n')
    return errors


if __name__ == '__main__':
    sys.exit(1 if main() else 0)
