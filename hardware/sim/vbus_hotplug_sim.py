# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

"""USB hot-plug transient on VBUS (ngspice via KiCad, reusing afe_sim.run).

Plugging a cable into a live port excites the cable inductance with the board's ceramic input capacitor;
the ringing can overshoot to almost twice VBUS. XC6206 input: absolute maximum 7.0 V (Torex datasheet,
ABSOLUTE MAXIMUM RATINGS), operating max 6.0 V.
Model (assumptions, not measured):
  source 5.25 V step (USB max), 1 us rise; cable 1.5 uH + 0.10 ohm (about 2 m); C1 10 uF 25 V X5R 0805
  derated to 5 uF at 5 V DC bias, ESR 5 mohm; load 30 mA; USBLC6 VBUS clamp not modelled (worst case).
Cases: as built / + TVS on VBUS (5 V unidirectional, VBR 6.4 V, 1 ohm dynamic resistance) /
       + series resistor between the connector VBUS and C1/LDO (1.0 and 2.2 ohm).
Usage: python -I vbus_hotplug_sim.py [report]
"""
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
from afe_sim import meas, run  # noqa: E402

BASE = """
Vs src 0 PWL(0 0 10u 0 11u 5.25 400u 5.25)
Lc src a 1.5u
Rc a vb 0.10
"""


def case(name, extra, node='vb'):
    lines = ['* VBUS hot plug: ' + name, BASE, extra,
             'C1 %s c1 5u' % node, 'Resr c1 0 5m', 'Iload %s 0 30m' % node,
             '.model TVS D(IS=1e-12 N=1 BV=6.4 IBV=1m RS=1)',
             '.tran 10n 300u 0 10n', '.meas tran vmax MAX v(%s)' % node, '.end']
    return meas(run(lines), ['vmax']).get('vmax')


def main():
    rows = [
        ('as built (no protection)', '', 'vb'),
        ('+ TVS 5V unidirectional on VBUS', 'Dt 0 vb TVS', 'vb'),
        ('+ 1.0 ohm series resistor', 'Rs vb ldo 1.0', 'ldo'),
        ('+ 2.2 ohm series resistor', 'Rs vb ldo 2.2', 'ldo'),
    ]
    out = ['USB hot-plug: peak voltage at the LDO input (XC6206 abs max 7.0 V)', __doc__.split('Usage')[0].strip(), '']
    for name, extra, node in rows:
        v = case(name, extra, node)
        out.append('%-36s %6.2f V  %s' % (name, v, 'OK' if v is not None and v < 7.0 else 'OVER 7.0 V'))
    out.append('\nDC drop of the series resistor at 30 mA: 1.0 ohm = 0.03 V, 2.2 ohm = 0.07 V '
               '(LDO dropout margin: VBUS min 4.40 V - 3.3 V = 1.1 V)')
    text = '\n'.join(out)
    print(text)
    if len(sys.argv) > 1:
        with open(sys.argv[1], 'w', encoding='utf-8', newline='\n') as f:
            f.write(text + '\n')


if __name__ == '__main__':
    main()
