# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

"""USB hot-plug transient on VBUS (ngspice via KiCad, reusing afe_sim.run).

Plugging a cable into a live port excites the cable inductance with the board's ceramic capacitors; the ringing can
overshoot to almost twice VBUS. Limits: U6 TPS25200 IN absolute maximum 20 V (OVC clamps OUT to 5.4 V typ for
downstream U2 XC6227C331MR-G, operating max 6.0 V, abs max 6.5 V); U4 TPS25200 IN absolute maximum 20 V (TI SLVSCJ0F, 5.1).
Model (assumptions, not measured):
  source 5.25 V step (USB max), 1 us rise; cable 1.5 uH + 0.10 ohm (about 2 m); C1 4.7 uF 25 V X5R 0805
  estimated at 3 uF at 5 V DC bias, ESR 5 mohm, behind R22. C31 220 nF (0.2 uF effective) directly on the host input.
  R31 3.3 ohm + C34 1 uF (0.8 uF effective) in series across that input. Resistive load 175 ohm.
  This simplified test assumes 50 mohm and 25 nH of feed impedance and omits the SRV05-4 clamp.
Cases: no series resistor / + TVS on VBUS (5 V unidirectional, VBR 6.4 V, 1 ohm dynamic resistance) /
       series resistor R22 between VBUS and C1 + LDO (1.0 and 3.3 ohm; 3.3 ohm as built).
Inrush: charge drawn from the port in the first 100 us (screen at 50 uC; not a USB compliance test).
Usage: python -I vbus_hotplug_sim.py [report]
"""
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
from afe_sim import meas, run  # noqa: E402

BASE = """
Vs src 0 PWL(0 0 10u 0 11u 5.25 400u 5.25)
Vm src s2 0
Lc s2 a 1.5u
Rc a vb 0.10
C31 vh c31 0.2u
Rfeed vb hf 0.05
Lfeed hf vh 25n
R31 vh sn 3.3
C34 sn 0 0.8u
R31esr c31 0 5m
"""


def case(name, extra, node):
    lines = ['* VBUS hot plug: ' + name, BASE, extra,
             'C1 %s c1 3u' % node, 'Resr c1 0 5m', 'Rload %s 0 175' % node,
             '.model TVS D(IS=1e-12 N=1 BV=6.4 IBV=1m RS=1)',
             '.tran 10n 300u 0 10n', '.meas tran vldo MAX v(%s)' % node, '.meas tran vin MAX v(vh)',
             '.meas tran q INTEG i(Vm) from=10u to=110u', '.end']
    return meas(run(lines), ['vldo', 'vin', 'q'])


def main():
    rows = [
        ('no series resistor', '', 'vb'),
        ('+ TVS 5V unidirectional on VBUS', 'Dt 0 vb TVS', 'vb'),
        ('+ 1.0 ohm series resistor', 'Rs vb ldo 1.0', 'ldo'),
        ('+ 3.3 ohm series resistor (as built)', 'Rs vb ldo 3.3', 'ldo'),
    ]
    out = ['USB hot-plug: peak voltage at U6 TPS25200 IN (abs max 20 V, OVC 5.4 V -> U2 XC6227) and U4 TPS25200 IN (abs max 20 V)',
           __doc__.split('Usage')[0].strip(), '',
           '%-38s %9s %13s %11s' % ('case', 'LDO in', 'TPS25200 IN', 'inrush')]
    ok = True
    for name, extra, node in rows:
        m = case(name, extra, node)
        v, w, q = m.get('vldo'), m.get('vin'), m.get('q')
        good = v is not None and v < 6.5 and w is not None and w < 20.0 and q is not None and q < 50e-6
        if 'as built' in name:
            ok = good
        vs = '%7.2f V' % v if v is not None else '    FAIL '
        ws = '%11.2f V' % w if w is not None else '        FAIL '
        qs = '%8.1f uC' % (q * 1e6) if q is not None else '     FAIL  '
        out.append('%-38s %s %s %s  %s' % (name, vs, ws, qs, 'OK' if good else 'OVER'))
    out.append('\nDC drop of the series resistor at 30 mA: 1.0 ohm = 0.03 V, 3.3 ohm = 0.10 V '
               '(LDO dropout margin: VBUS min 4.40 V - 3.3 V = 1.1 V)')
    out.append('\nRESULT: %s' % ('PASS' if ok else 'FAIL'))
    text = '\n'.join(out)
    print(text)
    if len(sys.argv) > 1:
        with open(sys.argv[1], 'w', encoding='utf-8', newline='\n') as f:
            f.write(text + '\n')
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
