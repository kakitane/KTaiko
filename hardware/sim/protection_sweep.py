# SPDX-FileCopyrightText: 2026 kakitane
# SPDX-License-Identifier: Apache-2.0

"""Compare external sensor clamp options. The piecewise linear TVS is a sensitivity model only."""
import csv
import itertools
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import afe_sim as a

def simulate(knee, cp, cs, hz, drive, active, power, series=100):
    # 15 pF upper bound at zero bias. PWL slope is a study parameter, not a guaranteed TVS V/I curve.
    clamp = ''
    ch = a.channel(knee).replace('36n', f'{cp}n').replace('47n', f'{cs}n').replace('Rs sen ain 100k', f'Rs sen ain {series}k')
    if power:
        rail = a.RAIL.replace('C2 v33 0 10u','C2 v33 0 6u').replace('Cdec v33 0 5.5u','').replace('10m',f'{power}m')
        clamp += 'Radc ain 0 8meg\n'
    else:
        rail = 'Roff v33 0 3300\nCoff v33 0 6u'
    ch = ch.replace('.ends',clamp+'.ends')
    # Peak normalization for each frequency, common phase across the active channels.
    import math
    norm = max(abs(math.sin(2*math.pi*hz*i/1e6)*(math.exp(-i/1000)-math.exp(-i/30))) for i in range(1,2001))
    lines = ['* sensor stress', a.MODEL,ch,a.BIAS,rail,
             f'B0 emf 0 V = {drive/norm}*sin(2*pi*{hz}*time)*(exp(-time/1m)-exp(-time/30u))']
    for i in range(4):
        lines.append(f"X{i} {'emf' if i < active else '0'} vbias v33 afe")
    lines.append('.tran 2u 5m 0 2u')
    for node,name in [('x0.sen','sen'),('x0.ain','ain'),('v33','rail'),('vbias','bias')]:
        for op in ['min','max']:
            lines.append(f'.meas tran {name}_{op} {op} v({node})')
    keys = [s.split()[2] for s in lines if s.startswith('.meas')]
    res = a.meas(a.run(lines+['.end']),keys)
    if set(res)!=set(keys):
        raise RuntimeError((knee, cp, cs, hz, drive, active, power))
    return dict(knee_V=knee,cp_nF=cp,cs_nF=cs,Hz=hz,peak_V=drive,channels=active,load_mA=power,rs_k=series,**res)

def main():
    result=[]
    for knee,(cp,cs),hz,drive,active,power in itertools.product(
        [0,6,9,12],[(36,47),(48,42.3),(72,35)], [250,2000,6000], [-100,100],[1,4],[0,.1,1,10]):
        result.append(simulate(knee,cp,cs,hz,drive,active,power))
    dest=Path(__file__).resolve().parents[1]/'reports/protection.csv'
    with dest.open('w',encoding='utf-8',newline='') as f:
        w=csv.DictWriter(f,fieldnames=result[0].keys(),lineterminator='\n')
        w.writeheader()
        w.writerows(result)
    for knee in (0,6,9,12):
        for power in (0,.1,1,10):
            group=[r for r in result if r['knee_V']==knee and r['load_mA']==power]
            print(knee,power, max(r['rail_max'] for r in group), min(r['ain_min'] for r in group),
                  max(max(r['sen_max'],-r['sen_min']) for r in group))
    print(len(result))

if __name__=='__main__':
    main()
