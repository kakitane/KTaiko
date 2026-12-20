# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

"""Check the rev 1.0 KiCad netlist against the firmware and the physical connectors."""
from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sexp import find, find1, parse  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]


def defines(header):
    text = (ROOT / 'firmware' / header).read_text(encoding='utf-8')
    return {k: int(v) for k, v in re.findall(r'^#define\s+(\w+)\s+(\d+)[ \t]*(?://.*)?$', text, re.M)}


def check(netlist):
    board = defines('boards/ktaiko.h')
    params = defines('src/params.h')
    values = {find1(c, 'ref')[1]: find1(c, 'value')[1] for c in find(find1(netlist, 'components'), 'comp')}
    pins = {}
    for net in find(find1(netlist, 'nets'), 'net'):
        name = find1(net, 'name')[1].removeprefix('/')
        for node in find(net, 'node'):
            ref = find1(node, 'ref')[1]
            pins[f"{ref}.{find1(node, 'pin')[1]}"] = name
            if ref == 'U3':
                # Use the symbol's GPIO name, independent of package pad numbering.
                func = find1(node, 'pinfunction')
                gpio = func and re.match(r'GPIO\d+(?=/|_|$)', func[1])
                if gpio:
                    pins[gpio[0]] = name

    errors = []

    def expect(label, actual, expected):
        if actual != expected:
            errors.append(f'{label}: expected {expected}, found {actual}')

    def signal(pin, name):
        expect(pin, pins.get(pin, 'missing'), name)

    for name in ('MODE_BTN', 'LED_PC', 'LED_SW', 'BOARD_ID', 'HOST_EN', 'HOST_FAULT', 'HOST_DM', 'HOST_DP'):
        signal(f"GPIO{board['KTAIKO_PIN_' + name]}", name)
    signal('SW2.1', 'MODE_BTN')
    signal('SW2.2', 'GND')

    first = board['KTAIKO_PIN_KEY_FIRST']
    expect('key GPIO count', board['KTAIKO_PIN_KEY_LAST'] - first + 1, params['KT_AUX_KEYS'])
    expect('KT_AUX_KEYS', params['KT_AUX_KEYS'], 12)
    for i in range(params['KT_AUX_KEYS']):
        signal(f'GPIO{first + i}', f'KEY{i}')
        signal(f'K{i + 1}.1', f'KEY{i}')
        signal(f'K{i + 1}.2', 'GND')

    for ref, top, bottom in [('R12', '+3V3', 'VBIAS'), ('R13', 'VBIAS', 'GND')]:
        expect(ref, values.get(ref), '1k')
        signal(ref + '.1', top)
        signal(ref + '.2', bottom)

    expect('R22', values.get('R22'), '3.3R')
    signal('R22.1', 'VBUS')
    signal('R22.2', 'VBUS_F')
    expect('C1', values.get('C1'), '4.7uF 25V')
    signal('C1.1', 'VBUS_F')
    signal('C1.2', 'GND')
    expect('U6', values.get('U6'), 'TPS25200')
    for num, net in ((6, 'VBUS_F'), (4, 'VBUS_EN'), (1, 'VBUS_SW'), (2, 'VBUS_ILIM'), (5, 'GND'), (7, 'GND')):
        signal(f'U6.{num}', net)
    if not pins.get('U6.3', '').startswith('unconnected-') and 'U6.3' in pins:
        errors.append('U6.3 must remain unconnected')
    expect('R32', values.get('R32'), '300k')
    signal('R32.1', 'VBUS_F')
    signal('R32.2', 'VBUS_EN')
    expect('R33', values.get('R33'), '300k')
    signal('R33.1', 'VBUS_ILIM')
    signal('R33.2', 'GND')
    expect('C33', values.get('C33'), '1uF')
    signal('C33.1', 'VBUS_SW')
    signal('C33.2', 'GND')
    expect('U2', values.get('U2'), 'XC6227C331MR')
    for num, net in ((1, 'VBUS_SW'), (2, 'GND'), (3, 'VBUS_SW'), (5, '+3V3')):
        signal(f'U2.{num}', net)
    if not pins.get('U2.4', '').startswith('unconnected-') and 'U2.4' in pins:
        errors.append('U2.4 must remain unconnected')

    # Looking into J1 from outside, left to right is CH0..CH3.
    expect('KT_NCH', params['KT_NCH'], 4)
    for i in range(params['KT_NCH']):
        signal(f'J1.{7 - 2*i}', f'SEN{i}')
        signal(f'J1.{8 - 2*i}', 'GND')
        for ref, value, nets in (
            (f'C{27+i}', '47nF 100V', (f'SEN{i}', 'GND')),
            (f'D{7+i}', 'H5VLD3B', (f'SEN{i}', 'GND')),
            (f'R{14+i}', '100k', ('VBIAS', f'SEN{i}')),
            (f'R{18+i}', '100k', (f'SEN{i}', f'AIN{i}')),
            (f'C{20+i}', '100pF', (f'AIN{i}', 'GND')),
            (f'D{3+i}', 'BAT54S', ('GND', '+3V3', f'AIN{i}')),
        ):
            expect(ref, values.get(ref), value)
            for pin, net in enumerate(nets, start=1):
                signal(f'{ref}.{pin}', net)
        signal(f"GPIO{board['KTAIKO_ADC_FIRST_GPIO'] + i}", f'AIN{i}')

    # Board detection and default-off USB-A power depend on these pull-downs.
    for ref, name, value in (('R30', 'BOARD_ID', '5.1k'), ('R25', 'HOST_EN', '10k')):
        expect(ref, values.get(ref), value)
        signal(ref + '.1', name)
        signal(ref + '.2', 'GND')
    # J3 shares the upstream supply through U4. Its ESD clamp and TP8 must follow the switched rail.
    for ref, value in (('U4', 'TPS25200'), ('U5', 'SRV05-4'), ('R24', '150k'),
                       ('C31', '220nF 25V'), ('C34', '1uF'), ('R31', '3.3R'), ('C32', '22uF 25V')):
        expect(ref, values.get(ref), value)
    for net, endpoints in (
        ('VBUS', ('U4.6', 'U1.5', 'R31.1', 'C31.1', 'TP1.1')),
        ('HOST_EN', ('U4.4',)),
        ('HOST_FAULT', ('U4.3',)),
        ('HOST_ILIM', ('U4.2', 'R24.1')),
        ('HOST_VBUS', ('U4.1', 'U5.5', 'C32.1', 'J3.1', 'TP8.1')),
        ('GND', ('U4.5', 'U4.7', 'U5.2', 'R24.2', 'C31.2', 'C34.2', 'C32.2', 'J3.4', 'J3.SH', 'TP3.1')),
    ):
        for endpoint in endpoints:
            signal(endpoint, net)
    for name, series, pull, connector in (
        ('HOST_DM', 'R27', 'R29', ('J3.2', 'U5.3', 'U5.4')),
        ('HOST_DP', 'R26', 'R28', ('J3.3', 'U5.1', 'U5.6')),
    ):
        expect(series, values.get(series), '27R')
        expect(pull, values.get(pull), '15k')
        signal(pull + '.1', name)
        signal(pull + '.2', 'GND')
        signal(series + '.2', name)
        for endpoint in (*connector, series + '.1'):
            signal(endpoint, name + '_C')
    expect('RC_IN', sorted(p for p, n in pins.items() if n == 'RC_IN'), ['C34.1', 'R31.2'])
    return errors


if __name__ == '__main__':
    path = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'hardware/reports/ktaiko.net'
    errors = check(parse(path.read_text(encoding='utf-8')))
    if errors:
        sys.exit('\n'.join(errors))
    print('Rev 1.0 pinout: PASS (firmware GPIOs, keys, sensor channels, board ID, USB-A)')
