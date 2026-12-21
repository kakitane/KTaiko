# SPDX-FileCopyrightText: 2026 kakitane
# SPDX-License-Identifier: Apache-2.0

"""Check KiCad's metric 4.6 top paste flashes against actual Excellon via drills."""
import math
import re
import sys
import zipfile


def via_drills(lines):
    if 'METRIC' not in lines or 'G90' not in lines:
        raise ValueError('Expected metric absolute Excellon')
    tools = {}
    tool = None
    for i, line in enumerate(lines):
        if line.startswith('T') and 'C' in line:
            if lines[i-1].endswith(',ViaDrill'):
                name, diameter = line.split('C')
                tools[name] = float(diameter) / 2
        elif line.startswith('T'):
            tool = line
        elif tool in tools and line.startswith(('X', 'Y')):
            m = re.fullmatch(r'X(-?[\d.]+)Y(-?[\d.]+)', line)
            if not m:
                raise ValueError('Unsupported via drill: ' + line)
            yield float(m[1]), float(m[2]), tools[tool]


def flashes(lines):
    if '%FSLAX46Y46*%' not in lines or '%MOMM*%' not in lines:
        raise ValueError('Expected absolute metric 4.6 Gerber')
    apertures = {}
    tool, ref = None, '?'
    for line in lines:
        if line.startswith('%ADD'):
            m = re.fullmatch(r'%ADD(\d+)(R|RoundRect|O|C),(.+)\*%', line)
            if not m:
                raise ValueError('Unsupported paste aperture: ' + line)
            vals = [float(v) for v in m[3].split('X')]
            if m[2] == 'RoundRect':
                radius = vals[0]
                x, y = abs(vals[1]), abs(vals[2])
                if len(vals) != 10 or vals[-1] or set(zip(vals[1:9:2], vals[2:9:2])) != {
                        (i*x, j*y) for i in (-1, 1) for j in (-1, 1)}:
                    raise ValueError('Non-axial paste aperture: ' + line)
            else:
                radius = min(vals)/2 if m[2] != 'R' else 0.0
                x, y = vals[0]/2 - radius, vals[-1]/2 - radius
            apertures[m[1]] = x, y, radius
        elif line.startswith('G04 #@! TO.C,'):
            ref = line.split(',', 1)[1].rstrip('*')
        elif re.fullmatch(r'D\d+\*', line):
            tool = line[1:-1]
        elif line.startswith(('X', 'Y', 'G36', '%LPC', '%SR', 'G02', 'G03')):
            m = re.fullmatch(r'X(-?\d+)Y(-?\d+)D03\*', line)
            if not m:
                raise ValueError('Unsupported paste operation: ' + line)
            yield int(m[1])/1e6, int(m[2])/1e6, *apertures[tool], ref


def check(path):
    with zipfile.ZipFile(path) as z:
        holes = list(via_drills(z.read('ktaiko-PTH.drl').decode().splitlines()))
        paste = list(flashes(z.read('ktaiko-F_Paste.gtp').decode().splitlines()))
    if not holes or not paste:
        raise ValueError('Missing vias or paste flashes')
    errors = []
    for x, y, r in holes:
        for px, py, w, h, radius, ref in paste:
            gap = math.hypot(max(abs(x-px)-w, 0), max(abs(y-py)-h, 0)) - radius - r
            if gap < -1e-7:
                errors.append(f'{ref}: via at drill X{x:g} Y{y:g} intersects top paste')
    print(f'Checked {len(holes)} vias and {len(paste)} top paste flashes')
    return errors


if __name__ == '__main__':
    issues = check(sys.argv[1])
    if issues:
        sys.exit('\n'.join(issues))
    print('Via / paste check: PASS')
