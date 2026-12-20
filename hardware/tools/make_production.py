# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

"""Build the JLCPCB assembly files from the KiCad outputs (run by tools/export_production.sh).

Inputs : reports/ktaiko.net (netlist: values, LCSC, MPN, Assembly), build/ktaiko-pos.csv (kicad-cli pos),
         ktaiko.kicad_pcb (position of the hand-solder parts, which kicad-cli leaves out of the pos file)
Outputs: production/ktaiko_bom_jlc.csv   - JLC upload BOM (SMT parts only): Comment, Designator, Footprint, LCSC Part #
         production/ktaiko_cpl_jlc.csv   - JLC upload CPL: Designator, Mid X, Mid Y, Layer, Rotation
         production/ktaiko_bom_jlc_header.csv, ktaiko_cpl_jlc_header.csv - the same plus the through-hole connectors
                                           J1 and J3, for an order where JLC also fits them
         production/ktaiko_bom_full.csv  - every part incl. hand-soldered J1 and J3, with type / stock / assembly method
         reports/production_check.txt    - consistency checks
"""
import csv
import json
import math
import os
import re
import sqlite3
import sys

sys.path.insert(0, os.path.dirname(__file__))
from sexp import find, find1, parse  # noqa: E402

HW = os.path.normpath(os.path.join(os.path.dirname(__file__), '..'))
DB = os.environ.get('JLC_DB', os.path.expanduser('~/.kicad-mcp/data/jlcpcb_parts.db'))

# JLC places parts with the LCSC footprint of each part number. tools/check_cpl_rotation.py compares
# those footprints (downloaded from LCSC/EasyEDA) with the KiCad ones and writes reports/cpl_corrections.json:
# rotation phi and origin offset per footprint+LCSC number. Parts without LCSC footprint data fall back
# to the community table below (JLCKicadTools / jlcpcb-tools) and are flagged for the JLC preview.
CORR_FILE = os.path.join(HW, 'reports', 'cpl_corrections.json')
FALLBACK_ROT = [
    (r'^SOT-23', 180),
    (r'^SOIC-', 270),
]


# Rotations fixed by hand after looking at the JLC placement preview, for parts whose polarity the LCSC data cannot
# settle. L1 (AOTA-B201610S3R3, polarity dot): the LCSC footprint puts its polarity mark beside pad 2, while the
# board wants the part's white dot on the pad-1 (DVDD) side, like the Raspberry Pi layout. At 0 deg the JLC preview
# showed the pin-1 marker top right, opposite the silkscreen dot; turned 180 deg (a two-pad part) it sits on the dot.
PREVIEW_ROT = {
    'L_Abracon_AOTA-B201610S3R3|C42411119': 180,   # JLC preview 2026-11-21
    'R_0805_2012Metric|C313912': 0,                # symmetric 0805, no EasyEDA pad data; JLC preview 2026-12-19
}


def correction(fp, lcsc, corr):
    """-> (phi, tx, ty, source); t in KiCad footprint coordinates (mm, y down)."""
    if fp + '|' + lcsc in PREVIEW_ROT:
        return PREVIEW_ROT[fp + '|' + lcsc], 0.0, 0.0, 'JLC preview, set by hand'
    c = corr.get(fp + '|' + lcsc)
    if c:
        return c['phi'], c['tx'], c['ty'], 'LCSC footprint'
    off = next((o for pat, o in FALLBACK_ROT if re.match(pat, fp)), 0)
    return off, 0.0, 0.0, 'fallback table, unverified'


def netlist():
    with open(os.path.join(HW, 'reports', 'ktaiko.net'), encoding='utf-8') as f:
        t = parse(f.read())
    comps = {}
    for c in find(find1(t, 'components'), 'comp'):
        fields = {}
        fl = find1(c, 'fields')
        for fd in find(fl, 'field') if fl else []:
            fields[find1(fd, 'name')[1]] = fd[2] if len(fd) > 2 else ''
        comps[find1(c, 'ref')[1]] = dict(value=find1(c, 'value')[1], fp=find1(c, 'footprint')[1].split(':')[1],
                                         lcsc=fields.get('LCSC', ''), mpn=fields.get('MPN', ''),
                                         asm=fields.get('Assembly', 'NONE'))
    return comps


def hand_positions(refs):
    """Positions of through-hole parts in the kicad-cli pos convention (mm from the aux origin, y up)."""
    with open(os.path.join(HW, 'ktaiko.kicad_pcb'), encoding='utf-8') as f:
        t = parse(f.read())
    ox, oy = (float(v) for v in find1(find1(t, 'setup'), 'aux_axis_origin')[1:3])
    pos = {}
    for fp in find(t, 'footprint'):
        ref = next((p[2] for p in find(fp, 'property') if p[1] == 'Reference'), None)
        if ref in refs:
            at = find1(fp, 'at')
            rot = float(at[3]) % 360 if len(at) > 3 else 0.0
            layer = (find1(fp, 'layer') or [None, 'F.Cu'])[1]
            side = 'bottom' if layer == 'B.Cu' else 'top'
            pos[ref] = dict(PosX=float(at[1]) - ox, PosY=oy - float(at[2]), Rot=rot, Side=side)
    return pos


def natkey(ref):
    m = re.match(r'([A-Z#]+)(\d+)', ref)
    return (m.group(1), int(m.group(2))) if m else (ref, 0)


def main():
    if not os.path.exists(DB):
        raise SystemExit('JLC parts database not found: %s (set JLC_DB to override)' % DB)
    comps = netlist()
    with open(os.path.join(HW, 'build', 'ktaiko-pos.csv'), encoding='utf-8') as f:
        pos = {r['Ref']: r for r in csv.DictReader(f)}
    db = sqlite3.connect(DB)
    try:
        return _run(comps, pos, db)
    finally:
        db.close()


def _run(comps, pos, db):
    out, errors = [], 0
    prod = os.path.join(HW, 'production')
    os.makedirs(prod, exist_ok=True)

    smt = {r: c for r, c in comps.items() if c['asm'] == 'SMT'}
    hand = {r: c for r, c in comps.items() if c['asm'] == 'HAND'}
    # --- consistency
    missing_pos = sorted(set(smt) - set(pos), key=natkey)
    extra_pos = sorted(set(pos) - set(smt), key=natkey)
    for r in missing_pos:
        out.append('ERROR %s: SMT part missing from the position file' % r)
    for r in extra_pos:
        out.append('ERROR %s: in the position file but not an SMT part' % r)
    errors += len(missing_pos) + len(extra_pos)
    for r, p in pos.items():
        if p['Side'] != 'top':
            out.append('ERROR %s: placed on %s (single-sided assembly expected)' % (r, p['Side']))
            errors += 1

    # --- JLC CPL
    corr = {}
    if os.path.exists(CORR_FILE):
        with open(CORR_FILE, encoding='utf-8') as f:
            corr = json.load(f)
    else:
        out.append('WARNING reports/cpl_corrections.json missing: run tools/check_cpl_rotation.py first')
    corrected, unverified = [], []

    def cpl_row(r, p):
        krot = float(p['Rot'])
        phi, tx, ty, src = correction(comps[r]['fp'], comps[r]['lcsc'], corr)
        a = math.radians(krot)
        # offset turns with the part (CCW, y-down footprint frame), then goes to the y-up position frame
        dx = tx * math.cos(a) + ty * math.sin(a)
        dy = -(-tx * math.sin(a) + ty * math.cos(a))
        x, y = float(p['PosX']) + dx, float(p['PosY']) + dy
        jrot = (krot + phi) % 360
        if phi or abs(tx) > 1e-3 or abs(ty) > 1e-3:
            corrected.append((r, comps[r]['fp'], krot, phi, jrot, dx, dy, src))
        if src not in ('LCSC footprint', 'JLC preview, set by hand'):
            unverified.append(r)
        layer = 'Bottom' if p.get('Side') == 'bottom' else 'Top'
        return [r, '%.4fmm' % x, '%.4fmm' % y, layer, '%g' % jrot]

    hand_pos = hand_positions(set(hand))
    for r in sorted(set(hand) - set(hand_pos), key=natkey):
        out.append('ERROR %s: hand-solder part not found on the board' % r)
        errors += 1
    smt_rows = [cpl_row(r, pos[r]) for r in sorted(pos, key=natkey)]
    hand_rows = [cpl_row(r, hand_pos[r]) for r in sorted(hand_pos, key=natkey)]
    for name, cpl in (('ktaiko_cpl_jlc.csv', smt_rows),
                      ('ktaiko_cpl_jlc_header.csv', sorted(smt_rows + hand_rows, key=lambda x: natkey(x[0])))):
        with open(os.path.join(prod, name), 'w', newline='', encoding='utf-8') as f:
            w = csv.writer(f)
            w.writerow(['Designator', 'Mid X', 'Mid Y', 'Layer', 'Rotation'])
            w.writerows(cpl)

    # --- BOMs
    groups = {}
    for r, c in comps.items():
        if c['asm'] in ('SMT', 'HAND'):
            groups.setdefault((c['lcsc'], c['asm'], c['fp']), []).append(r)
    rows = []
    for (lcsc, asm, _fp), refs in groups.items():
        refs.sort(key=natkey)
        c = comps[refs[0]]
        d = db.execute('select library_type, stock from components where lcsc=?', (lcsc,)).fetchone()
        if not d:
            out.append('ERROR %s: %s not in the JLC parts database' % (','.join(refs), lcsc))
            errors += 1
            d = ('?', 0)
        # parts that share an LCSC number but carry different values (the switches are named BOOT / MODE /
        # RESET) are listed under their part number, not under the first one's name
        value = c['value'] if all(comps[r]['value'] == c['value'] for r in refs) else c['mpn']
        rows.append(dict(refs=refs, value=value, fp=c['fp'], lcsc=lcsc, mpn=c['mpn'], asm=asm,
                         type=d[0], stock=d[1], qty=len(refs)))
    rows.sort(key=lambda x: natkey(x['refs'][0]))
    for name, kinds in (('ktaiko_bom_jlc.csv', ('SMT',)), ('ktaiko_bom_jlc_header.csv', ('SMT', 'HAND'))):
        with open(os.path.join(prod, name), 'w', newline='', encoding='utf-8') as f:
            w = csv.writer(f)
            w.writerow(['Comment', 'Designator', 'Footprint', 'LCSC Part #'])
            for x in rows:
                if x['asm'] in kinds:
                    w.writerow([x['value'], ','.join(x['refs']), x['fp'], x['lcsc']])
    with open(os.path.join(prod, 'ktaiko_bom_full.csv'), 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['Item', 'Qty/board', 'Value', 'Designators', 'Footprint', 'LCSC', 'MPN', 'JLC type',
                    'Assembly', 'Stock (DB snapshot)'])
        for i, x in enumerate(rows, 1):
            w.writerow([i, x['qty'], x['value'], ','.join(x['refs']), x['fp'], x['lcsc'], x['mpn'], x['type'],
                        'JLC SMT' if x['asm'] == 'SMT' else 'Hand-solder, or JLC with the _header files', x['stock']])

    ext = sorted({x['lcsc'] for x in rows if x['asm'] == 'SMT' and x['type'] == 'Extended'})

    out.insert(0, 'KTaiko production files check')
    out.append('SMT parts on board: %d placements, %d BOM lines; hand-soldered: %s' % (
        len(smt), sum(1 for x in rows if x['asm'] == 'SMT'), ', '.join(sorted(hand, key=natkey))))
    out.append('Position file vs SMT BOM: %s' % ('match' if not (missing_pos or extra_pos) else 'MISMATCH'))
    out.append('"With header" files (ktaiko_*_jlc_header.csv): SMT parts + %s (through-hole)' %
               ', '.join(sorted(hand_pos, key=natkey)))
    out.append('Extended part types (fee-bearing): %d -> %s' % (len(ext), ', '.join(ext)))
    out.append('\nPlacement corrections (tools/check_cpl_rotation.py, details in reports/cpl_rotation_check.txt):')
    for r, fp, k, off, j, dx, dy, src in corrected:
        out.append('  %-4s %-40s KiCad %5.1f %+4d -> JLC %5.1f  offset (%+.3f, %+.3f) mm  [%s]' % (r, fp, k, off, j, dx, dy, src))
    out.append('Not verified against LCSC footprint data (check in the JLC placement preview): %s' %
               (', '.join(sorted(set(unverified), key=natkey)) or 'none'))
    out.append('\nRESULT: %s' % ('PASS' if errors == 0 else 'FAIL (%d errors)' % errors))
    text = '\n'.join(out)
    print(text)
    with open(os.path.join(HW, 'reports', 'production_check.txt'), 'w', encoding='utf-8', newline='\n') as f:
        f.write(text + '\n')
    return errors


if __name__ == '__main__':
    sys.exit(1 if main() else 0)
