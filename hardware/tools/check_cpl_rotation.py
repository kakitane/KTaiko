# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

"""Check the JLC placement rotation / offset of every SMT part against LCSC's own footprint data.

JLC places parts using the LCSC/EasyEDA footprint of each part number. For every BOM line this script
downloads that footprint (EasyEDA component API, cached in build/easyeda/), matches its pads to the
KiCad footprint pads by pad number (polarised two-pad parts: by pin function, see KICAD_POLARITY), and finds the rotation phi (0/90/180/270, CCW as seen from the top)
and translation t with  p_kicad = R(phi) * p_lcsc + t.  JLC then needs
    rotation = KiCad rotation + phi,   position = KiCad position + R(KiCad rotation) * t.
Writes reports/cpl_rotation_check.txt and reports/cpl_corrections.json (used by make_production.py).
Parts with no usable LCSC footprint data are listed as "CHECK IN PREVIEW" - nothing is guessed.
Usage: python tools/check_cpl_rotation.py
"""
import json
import math
import os
import sys
import time
import urllib.request

sys.path.insert(0, os.path.dirname(__file__))
from sexp import find, find1, parse  # noqa: E402

HW = os.path.normpath(os.path.join(os.path.dirname(__file__), '..'))
CACHE = os.path.join(HW, 'build', 'easyeda')
URL = 'https://easyeda.com/api/products/{}/components?version=6.4.19.5'
EE_UNIT = 0.254          # EasyEDA footprint unit = 10 mil


def easyeda_pads(lcsc):
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, lcsc + '.json')
    if not os.path.exists(path):
        req = urllib.request.Request(URL.format(lcsc), headers={'User-Agent': 'KTaiko-cpl-check'})
        with urllib.request.urlopen(req, timeout=30) as r:
            raw = r.read()
        json.loads(raw.decode('utf-8'))   # validate before caching so a broken response is never saved
        tmp = path + '.tmp'
        with open(tmp, 'wb') as f:
            f.write(raw)
        os.replace(tmp, path)
        time.sleep(0.5)
    with open(path, encoding='utf-8') as f:
        d = json.load(f)
    pk = (d.get('result') or {}).get('packageDetail') or {}
    ds = pk.get('dataStr') or {}
    head = ds.get('head') or {}
    x0, y0 = float(head.get('x', 0)), float(head.get('y', 0))
    pads = {}
    for s in ds.get('shape', []):
        if not s.startswith('PAD~'):
            continue
        f = s.split('~')
        num = f[8]
        pads.setdefault(num, []).append(((float(f[2]) - x0) * EE_UNIT, (float(f[3]) - y0) * EE_UNIT))
    return pk.get('title', '?'), pads


def easyeda_pin_names(lcsc):
    """{pad number: pin name} from the LCSC symbol (P~ records: segment 3 = name, segment 4 = number)."""
    with open(os.path.join(CACHE, lcsc + '.json'), encoding='utf-8') as f:
        ds = (json.load(f).get('result') or {}).get('dataStr') or {}
    names = {}
    for s in ds.get('shape', []):
        if not s.startswith('P~'):
            continue
        segs = s.split('^^')
        if len(segs) < 5:
            continue
        name, num = segs[3].split('~'), segs[4].split('~')
        if len(name) > 4 and len(num) > 4:
            names[num[4]] = name[4]
    return names


# Polarised two-pad parts: the pad numbers of the KiCad and LCSC footprints need not mean the same pin
# (KiCad LED_*: 1 = cathode; LCSC numbers some LEDs 1 = anode). These are matched by pin function, taken
# from the LCSC symbol's pin names; a name that cannot be classified leaves the part for the JLC preview.
KICAD_POLARITY = [('LED_', {'1': 'K', '2': 'A'}), ('D_', {'1': 'K', '2': 'A'}), ('CP_', {'1': 'A', '2': 'K'})]
PIN_FUNCTION = {'K': 'K', 'C': 'K', 'CATHODE': 'K', '-': 'K', 'NEG': 'K',
                'A': 'A', 'ANODE': 'A', '+': 'A', 'POS': 'A'}


def kicad_polarity(fp_name):
    return next((m for prefix, m in KICAD_POLARITY if fp_name.startswith(prefix)), None)


def pads_by_function(kpol, ep, names):
    """Renumber the LCSC pads to the KiCad pad numbers of the same function, or None if not possible."""
    func = {num: PIN_FUNCTION.get(names.get(num, '').strip().upper()) for num in ep}
    if sorted(f for f in func.values() if f) != ['A', 'K'] or len(ep) != 2:
        return None, func
    k_by_func = {f: n for n, f in kpol.items()}
    return {k_by_func[f]: ep[num] for num, f in func.items()}, func


def kicad_pads(fp_name):
    with open(os.path.join(HW, 'lib', 'ktaiko.pretty', fp_name + '.kicad_mod'), encoding='utf-8') as f:
        t = parse(f.read())
    pads = {}
    for p in find(t, 'pad'):
        num = p[1]
        if not num or p[2] == 'np_thru_hole':
            continue
        at = find1(p, 'at')
        pads.setdefault(str(num), []).append((float(at[1]), float(at[2])))
    return pads


def rot(p, deg):      # CCW as seen from the top, in y-down coordinates
    a = math.radians(deg)
    return (p[0] * math.cos(a) + p[1] * math.sin(a), -p[0] * math.sin(a) + p[1] * math.cos(a))


def centroid(pts):
    return (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))


def _fit(k_all, e_all, phi):
    e_r = [rot(e, phi) for e in e_all]
    ck, ce = centroid(k_all), centroid(e_r)
    t = (ck[0] - ce[0], ck[1] - ce[1])
    err = math.sqrt(sum((a[0] - b[0] - t[0]) ** 2 + (a[1] - b[1] - t[1]) ** 2 for a, b in zip(k_all, e_r)) / len(k_all))
    return err, t


def fit(kp, ep):
    """Best phi in 0/90/180/270 mapping LCSC pads onto KiCad pads.
    Pads are matched by number; if the numbering differs (e.g. a 4-pad switch numbered 1,1,2,2 in KiCad and
    1..4 at LCSC) the pad positions alone are matched (nearest pad), which proves geometry but not which
    contact is which - reported as 'geometry only'."""
    common = sorted(set(kp) & set(ep))
    same_mult = all(len(kp[n]) == len(ep[n]) for n in common)
    by_number = same_mult and len(common) >= 2 and (len(common) >= 6 or len(common) >= 0.8 * min(len(kp), len(ep)))
    results = {}
    for phi in (0, 90, 180, 270):
        if by_number:
            k_all = [centroid(kp[n]) for n in common]
            e_all = [centroid(ep[n]) for n in common]
            results[phi] = _fit(k_all, e_all, phi) + (len(common),)
        else:
            k_all = [p for v in kp.values() for p in v]
            e_pts = [p for v in ep.values() for p in v]
            if len(k_all) != len(e_pts) or len(k_all) < 2:
                return None
            e_r = [rot(e, phi) for e in e_pts]
            ck, ce = centroid(k_all), centroid(e_r)
            t = (ck[0] - ce[0], ck[1] - ce[1])
            err = math.sqrt(sum(min((a[0] - b[0] - t[0]) ** 2 + (a[1] - b[1] - t[1]) ** 2 for b in e_r)
                                for a in k_all) / len(k_all))
            results[phi] = (err, t, len(k_all))
    best = min(results, key=lambda p: results[p][0])
    err, t, n = results[best]
    others = [p for p in results if p != best and results[p][0] < err + 0.3]
    return best, err, t, n, others, by_number


TOL = 0.25   # mm: different land-pattern sizes shift pad centres a little; a wrong rotation is >> 0.3 mm

# Parts whose pins are electrically interchangeable (a pin header) and whose pad grid is symmetric: the pad
# numbers do not fix the orientation, the body does. The KiCad and LCSC right-angle 2x4 headers number their
# rows the opposite way (LCSC: body beyond the odd row, KiCad: beyond the even row), so matching by number
# would turn the body inwards. For these the rotation is chosen so that the body outlines coincide.
ORIENT_BY_BODY = {'PinHeader_2x04_P2.54mm_Horizontal'}


def easyeda_body_center(lcsc):
    with open(os.path.join(CACHE, lcsc + '.json'), encoding='utf-8') as f:
        ds = ((json.load(f).get('result') or {}).get('packageDetail') or {}).get('dataStr') or {}
    head = ds.get('head') or {}
    x0, y0 = float(head.get('x', 0)), float(head.get('y', 0))
    xs, ys = [], []
    for s in ds.get('shape', []):
        f = s.split('~')
        if f[0] == 'TRACK' and f[2] == '3':          # top silkscreen polyline
            pts = [float(v) for v in f[4].split()]
            xs += [(v - x0) * EE_UNIT for v in pts[0::2]]
            ys += [(v - y0) * EE_UNIT for v in pts[1::2]]
    return ((min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2) if xs else None


def kicad_body_center(fp_name):
    with open(os.path.join(HW, 'lib', 'ktaiko.pretty', fp_name + '.kicad_mod'), encoding='utf-8') as f:
        t = parse(f.read())
    xs, ys = [], []
    for g in find(t, 'fp_line') + find(t, 'fp_rect'):
        if find1(g, 'layer')[1] == 'F.Fab':                # body outline
            for k in ('start', 'end'):
                e = find1(g, k)
                xs.append(float(e[1]))
                ys.append(float(e[2]))
    return ((min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2) if xs else None


def fit_body(kp, ep, kb, eb):
    """Rotation for ORIENT_BY_BODY parts: among the rotations that fit the pad grid (by position only),
    the one that maps the LCSC body centre onto the KiCad body centre."""
    k_all = [p for v in kp.values() for p in v]
    e_all = [p for v in ep.values() for p in v]
    if len(k_all) != len(e_all) or kb is None or eb is None:
        return None
    cands = []
    for phi in (0, 90, 180, 270):
        e_r = [rot(e, phi) for e in e_all]
        ck, ce = centroid(k_all), centroid(e_r)
        t = (ck[0] - ce[0], ck[1] - ce[1])
        err = math.sqrt(sum(min((a[0] - b[0] - t[0]) ** 2 + (a[1] - b[1] - t[1]) ** 2 for b in e_r)
                            for a in k_all) / len(k_all))
        eb_r = rot(eb, phi)
        body_err = math.hypot(eb_r[0] + t[0] - kb[0], eb_r[1] + t[1] - kb[1])
        if err < TOL:
            cands.append((body_err, phi, err, t))
    if not cands:
        return None
    cands.sort()
    body_err, phi, err, t = cands[0]
    # the outlines are drawn differently (KiCad's includes the bent pins), so the centres never coincide;
    # what matters is that the chosen rotation is clearly better than the opposite one
    margin = cands[1][0] - body_err if len(cands) > 1 else float('inf')
    return phi, err, t, body_err, margin


def main():
    sys.path.insert(0, os.path.dirname(__file__))
    from make_production import PREVIEW_ROT, netlist, natkey   # same BOM source as the production files
    comps = netlist()
    lines = {}
    for ref, c in comps.items():
        if c['asm'] in ('SMT', 'HAND'):   # HAND (J1, J3) too: the "with header" files let JLC fit them
            lines.setdefault((c['lcsc'], c['fp']), []).append(ref)
    out = ['CPL rotation check against LCSC/EasyEDA footprints (fetched %s)' % time.strftime('%Y-%m-%d'),
           'phi = rotation to add to the KiCad rotation; t = LCSC origin offset in KiCad footprint coordinates (mm)', '']
    corr = {}
    issues = 0
    for (lcsc, fp), refs in sorted(lines.items(), key=lambda x: natkey(x[1][0])):
        refs.sort(key=natkey)
        key = fp + '|' + lcsc
        try:
            title, ep = easyeda_pads(lcsc)
        except Exception as e:  # noqa: BLE001
            out.append('%-10s %-40s CHECK IN PREVIEW (download failed: %s)  %s' % (lcsc, fp, e, ','.join(refs)))
            issues += 1
            continue
        kp = kicad_pads(fp)
        if fp in ORIENT_BY_BODY:
            b = fit_body(kp, ep, kicad_body_center(fp), easyeda_body_center(lcsc))
            if b is None:
                out.append('%-10s %-40s CHECK IN PREVIEW (body outline not found)  %s' % (lcsc, fp, ','.join(refs)))
                if key not in PREVIEW_ROT:
                    issues += 1
                continue
            phi, err, t, body_err, margin = b
            ok = margin > 5.0
            out.append('%-10s %-40s LCSC "%s": phi %3d  t (%+.3f, %+.3f)  rms %.3f  %d pads  %s  %s' % (
                lcsc, fp, title, phi, t[0], t[1], err, sum(len(v) for v in kp.values()),
                ('OK, oriented by the body outline (body centres %.2f mm apart, the opposite way %.2f mm; '
                 'pad numbers ignored)' % (body_err, body_err + margin))
                if ok else 'CHECK IN PREVIEW (body orientation unclear, margin %.2f mm)' % margin, ','.join(refs)))
            if ok:
                corr[key] = {'phi': phi, 'tx': round(t[0], 4), 'ty': round(t[1], 4),
                             'symmetric': False, 'by_number': False}
            elif key not in PREVIEW_ROT:
                issues += 1
            continue
        by_function = ''
        # The H5VLD3B has two interchangeable terminals. Keep the geometry
        # fit and pad count checks, including for parts with unnamed EasyEDA pins.
        bidirectional = (key == 'D_SOD-323|C20615805' and
                         all(comps[r]['mpn'] == 'H5VLD3B' for r in refs))
        kpol = None if bidirectional else kicad_polarity(fp)
        if kpol:
            ep_f, func = pads_by_function(kpol, ep, easyeda_pin_names(lcsc))
            if ep_f is None:
                out.append('%-10s %-40s CHECK IN PREVIEW (polarised part, LCSC pin names not recognised: %s)  %s' % (
                    lcsc, fp, func, ','.join(refs)))
                if key not in PREVIEW_ROT:
                    issues += 1
                continue
            ep = ep_f
            by_function = '; pins matched by function (LCSC pad %s = cathode, KiCad pad %s = cathode)' % (
                next(n for n, f in func.items() if f == 'K'), next(n for n, f in kpol.items() if f == 'K'))
        r = fit(kp, ep)
        if r is None:
            out.append('%-10s %-40s CHECK IN PREVIEW (pad numbers do not match: KiCad %s / LCSC %s)  %s' % (
                lcsc, fp, sorted(kp)[:6], sorted(ep)[:6], ','.join(refs)))
            if key not in PREVIEW_ROT:
                issues += 1
            continue
        phi, err, t, n, others, by_number = r
        if err >= TOL:
            status = 'CHECK IN PREVIEW (pad pattern differs, rms %.2f mm)' % err
            if key not in PREVIEW_ROT:
                issues += 1
        elif others:
            status = 'OK, symmetric pattern (also fits %s): orientation free or set by the pattern only' % others
        else:
            status = 'OK'
        if not by_number:
            status += '; geometry only (pad numbering differs)'
        status += by_function
        out.append('%-10s %-40s LCSC "%s": phi %3d  t (%+.3f, %+.3f)  rms %.3f  %d pads  %s  %s' % (
            lcsc, fp, title, phi, t[0], t[1], err, n, status, ','.join(refs)))
        if err < TOL:
            corr[key] = {'phi': phi, 'tx': round(t[0], 4), 'ty': round(t[1], 4),
                         'symmetric': bool(others), 'by_number': by_number}
    with open(os.path.join(HW, 'reports', 'cpl_corrections.json'), 'w', encoding='utf-8', newline='\n') as f:
        json.dump(corr, f, indent=1)
        f.write('\n')
    text = '\n'.join(out)
    print(text)
    with open(os.path.join(HW, 'reports', 'cpl_rotation_check.txt'), 'w', encoding='utf-8', newline='\n') as f:
        f.write(text + '\n')
    return issues


if __name__ == '__main__':
    sys.exit(1 if main() else 0)
