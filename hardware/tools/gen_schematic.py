# SPDX-FileCopyrightText: 2026 kakitane
# SPDX-FileCopyrightText: 2026 Raspberry Pi Ltd
#
# SPDX-License-Identifier: Apache-2.0 AND MIT
#
# The core regulator data (the footprints of L1 and CIN/COUT in CUSTOM_FP) follows the Raspberry Pi RP2350A Minimal board (MIT licence,
# LICENSES/MIT.txt); the rest of the file is Apache-2.0.

"""KTaiko schematic generator.

Single source of truth for the circuit: the PARTS table below. Running this script
(re)creates:
  hardware/ktaiko.kicad_sch     (then upgraded to the current KiCad format by kicad-cli)
  hardware/lib/ktaiko.kicad_sym (flattened copies of the KiCad library symbols used, plus the generated TPS25200)
  hardware/lib/ktaiko.pretty/   (copies of the KiCad library footprints used)
  hardware/sym-lib-table, hardware/fp-lib-table

Connectivity is by net labels on short wire stubs at each pin, so the netlist is exactly
what PARTS says. Unused pins get explicit no-connect flags.
"""
import copy
import os
import re
import sys
import uuid

sys.path.insert(0, os.path.dirname(__file__))
from sexp import Sym, dump, find, find1, parse  # noqa: E402

KICAD = os.environ.get('KICAD_DIR') or (
    os.path.dirname(os.environ['KICAD_BIN']) if os.environ.get('KICAD_BIN')
    else os.path.join(os.environ.get('LOCALAPPDATA', ''), 'Programs', 'KiCad', '10.0'))
KSYM = KICAD + '/share/kicad/symbols'
KFP = KICAD + '/share/kicad/footprints'
HW = os.path.normpath(os.path.join(os.path.dirname(__file__), '..'))
PROJECT = 'ktaiko'
LIB = 'ktaiko'
NS = uuid.UUID('6b7a1c2e-2f9d-4a51-9a39-4b7461696b6f')


def uid(*k):
    return str(uuid.uuid5(NS, '/'.join(str(x) for x in k)))


ROOT = uid('root')

# ---------------------------------------------------------------- symbols
SYMSRC = {
    'RP2354A': ('MCU_RaspberryPi', 'RP2354A'),
    'SRV05-4': ('Power_Protection', 'SRV05-4'),
    'USB_A': ('Connector', 'USB_A'),
    'BAT54S': ('Diode', 'BAT54S'),
    'D_TVS': ('Device', 'D_TVS'),
    'Crystal_GND24': ('Device', 'Crystal_GND24'),
    'SW_Push': ('Switch', 'SW_Push'),
    'LED': ('Device', 'LED'),
    'R': ('Device', 'R'),
    'L': ('Device', 'L'),
    'C': ('Device', 'C'),
    'Conn_02x04_Odd_Even': ('Connector_Generic', 'Conn_02x04_Odd_Even'),
    'USB_C_Receptacle_USB2.0_16P': ('Connector', 'USB_C_Receptacle_USB2.0_16P'),
    'TestPoint': ('Connector', 'TestPoint'),
    'MountingHole': ('Mechanical', 'MountingHole'),
    'PWR_FLAG': ('power', 'PWR_FLAG'),
}
_libcache = {}


def _lib(name):
    if name not in _libcache:
        with open(os.path.join(KSYM, name + '.kicad_sym'), encoding='utf-8') as f:
            _libcache[name] = parse(f.read())
    return _libcache[name]


def flat_symbol(lib, name):
    t = _lib(lib)
    s = [e for e in find(t, 'symbol') if e[1] == name][0]
    ext = find1(s, 'extends')
    if not ext:
        return copy.deepcopy(s)
    parent = flat_symbol(lib, ext[1])
    child_props = {p[1]: p for p in find(s, 'property')}
    out = [Sym('symbol'), name]
    last_prop = 1
    for e in parent[2:]:
        if isinstance(e, list) and e[0] == 'property':
            out.append(copy.deepcopy(child_props.pop(e[1], e)))
            last_prop = len(out) - 1
        elif isinstance(e, list) and e[0] == 'symbol':
            sub = copy.deepcopy(e)
            sub[1] = name + sub[1][len(ext[1]):]
            out.append(sub)
        else:
            out.append(copy.deepcopy(e))
    for p in child_props.values():
        last_prop += 1
        out.insert(last_prop, copy.deepcopy(p))
    return out


def sym_pins(s):
    """[(number, name, x, y, angle)] in symbol coordinates (y up)."""
    pins = []

    def walk(n):
        for e in n:
            if isinstance(e, list) and e:
                if e[0] == 'pin':
                    at = find1(e, 'at')
                    pins.append((find1(e, 'number')[1], find1(e, 'name')[1],
                                 float(at[1]), float(at[2]), int(float(at[3]))))
                elif e[0] == 'symbol':
                    walk(e)
    walk(s)
    return pins


SYMBOLS = {k: flat_symbol(*v) for k, v in SYMSRC.items()}


def _pin(typ, x, y, ang, name, num):
    f = '(effects (font (size 1.27 1.27)))'
    return '(pin %s line (at %g %g %d) (length 2.54) (name "%s" %s) (number "%s" %s))' % (typ, x, y, ang, name, f, num, f)


def _sym_tps25200():
    """TPS25200 (TI SLVSCJ0F, DRV WSON-6 + thermal pad 7): not in the KiCad library."""
    f = '(effects (font (size 1.27 1.27)) (hide yes))'
    pins = [_pin('power_in', -10.16, 2.54, 0, 'IN', '6'), _pin('input', -10.16, -2.54, 0, 'EN', '4'),
            _pin('power_out', 10.16, 2.54, 180, 'OUT', '1'), _pin('open_collector', 10.16, 0, 180, '~{FAULT}', '3'),
            _pin('passive', 10.16, -2.54, 180, 'ILIM', '2'), _pin('power_in', 0, -8.89, 90, 'GND', '5'),
            _pin('passive', 2.54, -8.89, 90, 'EP', '7')]
    return parse(
        '(symbol "TPS25200" (pin_names (offset 1.016)) (exclude_from_sim no) (in_bom yes) (on_board yes)'
        ' (property "Reference" "U" (at -7.62 7.62 0) (effects (font (size 1.27 1.27)) (justify left)))'
        ' (property "Value" "TPS25200" (at 0 7.62 0) (effects (font (size 1.27 1.27)) (justify left)))'
        ' (property "Footprint" "Package_SON:WSON-6-1EP_2x2mm_P0.65mm_EP1x1.6mm" (at 0 0 0) %s)'
        ' (property "Datasheet" "https://www.ti.com/lit/ds/symlink/tps25200.pdf" (at 0 0 0) %s)'
        ' (property "Description" "5 V eFuse / USB power switch, adjustable current limit, input tolerant to 20 V,'
        ' WSON-6 2x2 mm" (at 0 0 0) %s)'
        ' (property "ki_fp_filters" "WSON*2x2mm*P0.65mm*" (at 0 0 0) %s)'
        ' (symbol "TPS25200_0_1" (rectangle (start -7.62 5.08) (end 7.62 -6.35) (stroke (width 0.254) (type default))'
        ' (fill (type background))))'
        ' (symbol "TPS25200_1_1" %s))' % (f, f, f, f, ' '.join(pins)))


SYMBOLS['TPS25200'] = _sym_tps25200()

def _sym_xc6227():
    """Torex XC6227C331MR-G, SOT-25, datasheet pin assignment on page 4."""
    pins = [_pin('power_in', -10.16, 2.54, 0, 'VIN', '1'),
            _pin('power_in', 0, -7.62, 90, 'VSS', '2'),
            _pin('input', -10.16, -2.54, 0, 'CE', '3'),
            _pin('passive', 10.16, -2.54, 180, 'NC', '4'),
            _pin('power_out', 10.16, 2.54, 180, 'VOUT', '5')]
    f = '(effects (font (size 1.27 1.27)) (hide yes))'
    return parse(
        '(symbol "XC6227C331MR" (pin_names (offset 1.016)) (exclude_from_sim no) (in_bom yes) (on_board yes)'
        ' (property "Reference" "U" (at 0 10.16 0) (effects (font (size 1.27 1.27))))'
        ' (property "Value" "XC6227C331MR" (at 0 7.62 0) (effects (font (size 1.27 1.27))))'
        ' (property "Footprint" "Package_TO_SOT_SMD:SOT-23-5" (at 0 0 0) %s)'
        ' (property "Datasheet" "https://product.torexsemi.com/system/files/series/xc6227.pdf" (at 0 0 0) %s)'
        ' (property "Description" "3.3 V LDO with reverse current protection, SOT-25" (at 0 0 0) %s)'
        ' (property "ki_fp_filters" "SOT?23?5*" (at 0 0 0) %s)'
        ' (symbol "XC6227C331MR_0_1" (rectangle (start -7.62 5.08) (end 7.62 -5.08)'
        ' (stroke (width 0.254) (type default)) (fill (type background))))'
        ' (symbol "XC6227C331MR_1_1" %s))' % (f, f, f, f, ' '.join(pins)))


SYMBOLS['XC6227C331MR'] = _sym_xc6227()
# Footprints live in the project library "ktaiko", so library-qualified footprint filters
# ("Connector*:*_2x??_*") get an equivalent "ktaiko:" entry (DRC footprint_filters_mismatch).
for _s in SYMBOLS.values():
    for _p in find(_s, 'property'):
        if _p[1] == 'ki_fp_filters' and ':' in _p[2]:
            _f = _p[2].split()
            _p[2] = ' '.join(_f + ['ktaiko:' + x.split(':', 1)[1] for x in _f if ':' in x])

# ---------------------------------------------------------------- footprints
FP = {
    'R0402': 'Resistor_SMD:R_0402_1005Metric',
    'R0603': 'Resistor_SMD:R_0603_1608Metric',
    'R0805': 'Resistor_SMD:R_0805_2012Metric',
    'C0402': 'Capacitor_SMD:C_0402_1005Metric',
    'C0603': 'Capacitor_SMD:C_0603_1608Metric',
    'C0805': 'Capacitor_SMD:C_0805_2012Metric',
    'C1206': 'Capacitor_SMD:C_1206_3216Metric',
    'LED0603': 'LED_SMD:LED_0603_1608Metric',
    'SOT23': 'Package_TO_SOT_SMD:SOT-23',
    'SOD323': 'Diode_SMD:D_SOD-323',
    'SOT23-5': 'Package_TO_SOT_SMD:SOT-23-5',
    'SOT23-6': 'Package_TO_SOT_SMD:SOT-23-6',
    'QFN60': 'Package_DFN_QFN:QFN-60-1EP_7x7mm_P0.4mm_EP3.4x3.4mm',
    'L_AOTA': 'ktaiko_gen:L_Abracon_AOTA-B201610S3R3',   # generated below (CUSTOM_FP), not in the KiCad library
    'C0402W': 'ktaiko_gen:C_0402_1005Metric_RP2350',      # generated below (CUSTOM_FP)
    'XTAL3225': 'Crystal:Crystal_SMD_3225-4Pin_3.2x2.5mm',
    'USBC': 'Connector_USB:USB_C_Receptacle_HRO_TYPE-C-31-M-12',
    'USBA': 'Connector_USB:USB_A_Connfly_DS1095',   # same land pattern as the SHOUHAN AF 90 WJDG drawing
    'WSON6': 'Package_SON:WSON-6-1EP_2x2mm_P0.65mm_EP1x1.6mm',   # TI DRV0006A land pattern
    'TACT': 'Button_Switch_SMD:SW_Push_1P1T_XKB_TS-1187A',
    'HDR2x4': 'Connector_PinHeader_2.54mm:PinHeader_2x04_P2.54mm_Horizontal',
    'TP': 'TestPoint:TestPoint_Pad_D1.0mm',
    'MH': 'MountingHole:MountingHole_3.2mm_M3',
}

# ---------------------------------------------------------------- parts
# Each part: ref, sym, value, fp, lcsc, mpn, asm, (x, y), {pin: net}
# asm: 'SMT' (JLC assembled), 'HAND' (hand-soldered), 'NONE' (not a component: pads/holes)
PARTS = []


def part(ref, sym, value, fp, lcsc, mpn, asm, at, nets, **kw):
    PARTS.append(dict(ref=ref, sym=sym, value=value, fp=FP[fp] if fp else '', lcsc=lcsc,
                      mpn=mpn, asm=asm, at=at, nets=nets, **kw))


def R(ref, value, lcsc, mpn, at, n1, n2, fp='R0603'):
    part(ref, 'R', value, fp, lcsc, mpn, 'SMT', at, {'1': n1, '2': n2})


def C(ref, value, lcsc, mpn, at, n1, n2, fp='C0603'):
    part(ref, 'C', value, fp, lcsc, mpn, 'SMT', at, {'1': n1, '2': n2})


G = 2.54

# --- USB input & power (top-left) ---
part('J2', 'USB_C_Receptacle_USB2.0_16P', 'USB-C (USB2.0)', 'USBC', 'C165948', 'TYPE-C-31-M-12', 'SMT',
     (40.64, 76.2),
     {'A1': 'GND', 'B1': 'GND', 'A12': 'GND', 'B12': 'GND', 'SH': 'GND',
      'A4': 'VBUS', 'A9': 'VBUS', 'B4': 'VBUS', 'B9': 'VBUS',
      'A5': 'CC1', 'B5': 'CC2', 'A6': 'UDP', 'B6': 'UDP', 'A7': 'UDM', 'B7': 'UDM',
      'A8': None, 'B8': None})
R('R1', '5.1k', 'C23186', '0603WAF5101T5E', (76.2, 101.6), 'CC1', 'GND')
R('R2', '5.1k', 'C23186', '0603WAF5101T5E', (86.36, 101.6), 'CC2', 'GND')
# SRV05-4 (rev 0.3: USBLC6-2SC6, same SOT-23-6 pads): its four lines are separate, so D+ uses IO1 + IO4 (pins 1, 6)
# and D- IO2 + IO3 (pins 3, 4) - the same pads as the USBLC6 pairs; pin 5 (REF / TVS) on VBUS
part('U1', 'SRV05-4', 'SRV05-4', 'SOT23-6', 'C85364', 'SRV05-4-P-T7', 'SMT', (93.98, 60.96),
     {'1': 'UDP', '6': 'UDP', '3': 'UDM', '4': 'UDM', '2': 'GND', '5': 'VBUS'},
     ref_at=(87.63, 49.53), val_at=(104.14, 49.53))
# 3.3R damps cable inductance + C1 ringing before U6 (TPS25200 eFuse: 5.4 V OVC clamp, soft-start,
# ~322 mA limit via R33, reverse blocking). U2 (XC6227C331MR-G) provides 3.3 V with reverse blocking.
R('R22', '3.3R', 'C313912', 'CRCW08053R30FKEAHP', (88.9, 30.48), 'VBUS', 'VBUS_F', fp='R0805')
part('#FLG4', 'PWR_FLAG', 'PWR_FLAG', None, '', '', 'NONE', (96.52, 22.86), {'1': 'VBUS_F'})
C('C1', '4.7uF 25V', 'C1779', 'CL21A475KAQNNNE', (101.6, 40.64), 'VBUS_F', 'GND', fp='C0805')
R('R32', '300k', 'C23024', '0603WAF3003T5E', (101.6, 17.78), 'VBUS_F', 'VBUS_EN')
part('U6', 'TPS25200', 'TPS25200', 'WSON6', 'C128401', 'TPS25200DRVR', 'SMT', (116.84, 30.48),
     {'6': 'VBUS_F', '4': 'VBUS_EN', '1': 'VBUS_SW', '3': None, '2': 'VBUS_ILIM', '5': 'GND', '7': 'GND'},
     ref_at=(111.76, 20.32), val_at=(119.38, 20.32))
R('R33', '300k', 'C23024', '0603WAF3003T5E', (127.0, 48.26), 'VBUS_ILIM', 'GND')
C('C33', '1uF', 'C15849', 'CL10A105KB8NNNC', (137.16, 40.64), 'VBUS_SW', 'GND')
part('U2', 'XC6227C331MR', 'XC6227C331MR', 'SOT23-5', 'C216640', 'XC6227C331MR-G', 'SMT', (152.4, 30.48),
     {'1': 'VBUS_SW', '2': 'GND', '3': 'VBUS_SW', '4': None, '5': '+3V3'},
     ref_at=(152.4, 20.32), val_at=(152.4, 22.86))
C('C2', '10uF', 'C19702', 'CL10A106KP8NNNC', (172.72, 40.64), '+3V3', 'GND')
R('R3', '27R', 'C25190', '0603WAF270JT5E', (116.84, 63.5), 'UDP', 'USB_DP', fp='R0603')
R('R4', '27R', 'C25190', '0603WAF270JT5E', (127.0, 63.5), 'UDM', 'USB_DM', fp='R0603')
part('#FLG1', 'PWR_FLAG', 'PWR_FLAG', None, '', '', 'NONE', (60.96, 30.48), {'1': 'VBUS'})
part('#FLG2', 'PWR_FLAG', 'PWR_FLAG', None, '', '', 'NONE', (60.96, 45.72), {'1': 'GND'})

# --- RP2354A (centre): RP2350 die + 2 MB W25Q16JV flash die in one QFN-60 ---
# Supply circuit after Raspberry Pi "Hardware design with RP2350" (Minimal board, MIT licence) and RP2350 datasheet
# 6.3.8: CIN (VREG_VIN) and COUT (DVDD) 4.7 uF 0402, L1 = the polarity-marked AOTA-B201610S3R3-101-T, VREG_AVDD
# RC filter 33R + 4.7 uF, one 100 nF per supply pin, a second 4.7 uF on DVDD at pin 23 (datasheet recommendation).
rp_nets = {
    '1': '+3V3', '11': '+3V3', '20': '+3V3', '30': '+3V3', '38': '+3V3', '45': '+3V3',   # IOVDD
    '53': '+3V3', '54': '+3V3',                     # USB_OTP_VDD, QSPI_IOVDD (also supplies the flash die)
    '44': 'AVDD',                                   # ADC_AVDD (10R + 1uF + 100nF filter, as on rev 0.1/0.2)
    '49': '+3V3', '48': 'VREG_LX', '50': 'DVDD', '47': 'GND', '46': 'VREG_AVDD',   # core regulator
    '6': 'DVDD', '23': 'DVDD', '39': 'DVDD',
    '61': 'GND', '26': 'RUN', '21': 'XIN', '22': 'XOUT',
    '24': 'SWCLK', '25': 'SWDIO', '51': 'USB_DM', '52': 'USB_DP',
    '60': 'QSPI_SS',                                # BOOT strap only; the flash die is inside the package
    '55': None, '56': None, '57': None, '58': None, '59': None,
    '40': 'AIN0', '41': 'AIN1', '42': 'AIN2', '43': 'AIN3',
    # GPIO0, GPIO1, GPIO2 (pins 2-4; rev 0.1/0.2 used GPIO2-4): on the RP2354A DVDD pin 6 sits between GPIO3
    # and GPIO4, and its decoupling capacitor needs the room below it on the left side
    '2': 'MODE_BTN', '3': 'LED_PC', '4': 'LED_SW',
    # rev 1.0: USB-A host port on GPIO19-22 (pins 31-34, the lower right side of the MCU): their lines leave
    # below the pin 38 / 39 capacitors and cross the ADC lines on the bottom layer. PIO-USB needs D+ and D- on
    # neighbouring GPIOs: D+ = GPIO22, D- = GPIO21 (Pico-PIO-USB pinout DMDP, DM = DP - 1). Power switch:
    # GPIO19 = enable, GPIO20 = fault flag (open drain, internal pull-up). Board ID strap on GPIO3 (pin 5,
    # left side; open on rev 0.3).
    '34': 'HOST_DP', '33': 'HOST_DM', '31': 'HOST_EN', '32': 'HOST_FAULT', '5': 'BOARD_ID',
    # rev 1.0: 12 TS-1187A-B-A-B tactile macro keys on GPIO4..GPIO15 (pins 7-10, 12-19), active low (internal pull-up).
    **{str(p): 'KEY%d' % i for i, p in enumerate([7, 8, 9, 10, 12, 13, 14, 15, 16, 17, 18, 19])},
}
for p in [str(n) for n in [27, 28, 29, 35, 36, 37]]:
    rp_nets.setdefault(p, None)
part('U3', 'RP2354A', 'RP2354A', 'QFN60', 'C41378174', 'RP2354A', 'SMT', (215.9, 152.4), rp_nets)

# decoupling row above the MCU (one cap per supply pin, placed next to its pin on the PCB)
for i in range(6):   # IOVDD pins 1, 11, 20, 30, 38, 45
    C('C%d' % (3 + i), '100nF', 'C1525', 'CL05B104KO5NNNC', (152.4 + i * 10.16, 76.2), '+3V3', 'GND', fp='C0402')
C('C9', '100nF', 'C1525', 'CL05B104KO5NNNC', (213.36, 76.2), '+3V3', 'GND', fp='C0402')   # USB_OTP_VDD
C('C10', '4.7uF', 'C23733', 'CL05A475MP5NRNC', (223.52, 76.2), '+3V3', 'GND', fp='C0402W')  # CIN (VREG_VIN)
C('C11', '4.7uF', 'C23733', 'CL05A475MP5NRNC', (233.68, 76.2), 'DVDD', 'GND', fp='C0402W')  # COUT (VREG_FB)
C('C12', '100nF', 'C1525', 'CL05B104KO5NNNC', (243.84, 76.2), 'DVDD', 'GND', fp='C0402')  # DVDD pin 6
C('C13', '100nF', 'C1525', 'CL05B104KO5NNNC', (254.0, 76.2), 'DVDD', 'GND', fp='C0402')   # DVDD pin 39
R('R5', '10R', 'C25077', '0402WGF100JTCE', (264.16, 60.96), '+3V3', 'AVDD', fp='R0402')
C('C14', '1uF', 'C52923', 'CL05A105KA5NQNC', (274.32, 76.2), 'AVDD', 'GND', fp='C0402')
C('C15', '100nF', 'C1525', 'CL05B104KO5NNNC', (284.48, 76.2), 'AVDD', 'GND', fp='C0402')
part('#FLG3', 'PWR_FLAG', 'PWR_FLAG', None, '', '', 'NONE', (284.48, 55.88), {'1': 'AVDD'})

# core regulator parts and the rest of the decoupling (left of the MCU, where the rev 0.2 flash was)
# L1 pin 1 = the polarity dot = DVDD side, pin 2 = VREG_LX (as on the Raspberry Pi Minimal board).
part('L1', 'L', '3.3uH', 'L_AOTA', 'C42411119', 'AOTA-B201610S3R3-101-T', 'SMT', (121.92, 137.16),
     {'1': 'DVDD', '2': 'VREG_LX'})
part('#FLG5', 'PWR_FLAG', 'PWR_FLAG', None, '', '', 'NONE', (172.72, 142.24), {'1': 'DVDD'})
C('C24', '100nF', 'C1525', 'CL05B104KO5NNNC', (134.62, 137.16), 'DVDD', 'GND', fp='C0402')  # DVDD pin 23
C('C25', '4.7uF', 'C23733', 'CL05A475MP5NRNC', (144.78, 137.16), 'DVDD', 'GND', fp='C0402')  # 2nd COUT at pin 23
C('C18', '100nF', 'C1525', 'CL05B104KO5NNNC', (154.94, 137.16), '+3V3', 'GND', fp='C0402')  # QSPI_IOVDD
R('R23', '33R', 'C25105', '0402WGF330JTCE', (129.54, 170.18), '+3V3', 'VREG_AVDD', fp='R0402')
C('C26', '4.7uF', 'C23733', 'CL05A475MP5NRNC', (139.7, 170.18), 'VREG_AVDD', 'GND', fp='C0402')
part('#FLG6', 'PWR_FLAG', 'PWR_FLAG', None, '', '', 'NONE', (152.4, 162.56), {'1': 'VREG_AVDD'})

R('R6', '10k', 'C25804', '0603WAF1002T5E', (172.72, 210.82), '+3V3', 'RUN')
# RESET: pulls RUN low. BOOT held + RESET pressed = ROM UF2 bootloader without re-plugging USB.
part('SW3', 'SW_Push', 'RESET', 'TACT', 'C318884', 'TS-1187A-B-A-B', 'SMT', (162.56, 254.0),
     {'1': 'RUN', '2': 'GND'})

# --- crystal (left of the MCU) ---
# Raspberry Pi's recommended circuit (Hardware design with RP2350, 4; the same as for RP2040): 15 pF load capacitors
# and a 1 k series resistor on XOUT, for their Abracon ABM8-272-T3 (CL 10 pF, ESR <= 50 ohm; out of stock at LCSC).
# Used here: YXC X322512MMB4SI, the same CL 10 pF (so the same load capacitors), ESR <= 80 ohm, pins 1/3 crystal,
# 2/4 case.
part('Y1', 'Crystal_GND24', '12MHz', 'XTAL3225', 'C50430', 'X322512MMB4SI', 'SMT', (142.24, 193.04),
     {'1': 'XIN', '3': 'XTAL_O', '2': 'GND', '4': 'GND'})
R('R7', '1k', 'C11702', '0402WGF1001TCE', (160.02, 185.42), 'XOUT', 'XTAL_O', fp='R0402')
C('C16', '15pF', 'C1548', '0402CG150J500NT', (132.08, 208.28), 'XIN', 'GND', fp='C0402')
C('C17', '15pF', 'C1548', '0402CG150J500NT', (152.4, 208.28), 'XTAL_O', 'GND', fp='C0402')

# --- BOOT (QSPI_SS strap; the RP2354A flash is internal, so the QSPI data/clock pins stay unconnected) ---
R('R8', '10k', 'C25804', '0603WAF1002T5E', (99.06, 129.54), '+3V3', 'QSPI_SS')
R('R9', '1k', 'C21190', '0603WAF1001T5E', (99.06, 162.56), 'QSPI_SS', 'BOOT_SW')
part('SW1', 'SW_Push', 'BOOT', 'TACT', 'C318884', 'TS-1187A-B-A-B', 'SMT', (114.3, 182.88),
     {'1': 'BOOT_SW', '2': 'GND'})

# --- user interface: MODE button and status LEDs ---
part('SW2', 'SW_Push', 'MODE', 'TACT', 'C318884', 'TS-1187A-B-A-B', 'SMT', (271.78, 106.68),
     {'1': 'MODE_BTN', '2': 'GND'})
R('R10', '470R', 'C23179', '0603WAF4700T5E', (264.16, 127.0), 'LED_PC', 'LED_PC_A')
part('D1', 'LED', 'PC (yellow)', 'LED0603', 'C89811', 'NCD0603Y2', 'SMT', (281.94, 134.62),
     {'2': 'LED_PC_A', '1': 'GND'})
R('R11', '470R', 'C23179', '0603WAF4700T5E', (264.16, 160.02), 'LED_SW', 'LED_SW_A')
part('D2', 'LED', 'SWITCH (red)', 'LED0603', 'C2286', 'KT-0603R', 'SMT', (281.94, 167.64),
     {'2': 'LED_SW_A', '1': 'GND'})

# --- 12 tactile macro keys (top 4 + 4x2 diamonds, GPIO4..15, active low with internal pull-up) ---
for k in range(12):
    row, col = divmod(k, 4)
    part('K%d' % (k + 1), 'SW_Push', 'K%d' % (k + 1), 'TACT', 'C318884', 'TS-1187A-B-A-B', 'SMT',
         (20.32 + col * 17.78, 134.62 + row * 20.32), {'1': 'KEY%d' % k, '2': 'GND'})

# --- analog front end, 4 identical channels (right) ---
# R12/R13 also discharge the 3.3 V rail after disconnect. The divider draws 1.65 mA.
# 100k + 100k to an 8 megohm equivalent ADC load drops the bias by ~40 mV. C27-C30
# divide the piezo signal (Cp / (Cp + 47 nF): x0.43 for the ~36 nF sensors measured on a rev 0.3 drum), so normal
# hits stay inside the ADC range; 100k x (Cp + 47 nF) = ~8 ms recovery after a clamped hit (rev 0.3: ~36 ms).
R('R12', '1k', 'C21190', '0603WAF1001T5E', (304.8, 50.8), '+3V3', 'VBIAS')
R('R13', '1k', 'C21190', '0603WAF1001T5E', (304.8, 78.74), 'VBIAS', 'GND')
C('C19', '1uF', 'C15849', 'CL10A105KB8NNNC', (317.5, 78.74), 'VBIAS', 'GND')
for k in range(4):
    y = 104.14 + k * 38.1
    R('R%d' % (14 + k), '100k', 'C149504', '0805W8F1003T5E', (309.88, y), 'VBIAS', 'SEN%d' % k, fp='R0805')
    # Shunt transients at J1 before the 100k resistor. The ADC clamp remains downstream.
    part('D%d' % (7 + k), 'D_TVS', 'H5VLD3B', 'SOD323', 'C20615805', 'H5VLD3B',
         'SMT', (320.04, y - 12.7), {'1': 'SEN%d' % k, '2': 'GND'})
    C('C%d' % (27 + k), '47nF 100V', 'C107126', 'CC0805KKX7R0BB473', (320.04, y + 7.62), 'SEN%d' % k, 'GND', fp='C0805')
    R('R%d' % (18 + k), '100k', 'C149504', '0805W8F1003T5E', (332.74, y + 7.62), 'SEN%d' % k, 'AIN%d' % k, fp='R0805')
    part('D%d' % (3 + k), 'BAT54S', 'BAT54S', 'SOT23', 'C7420333', 'BAT54S', 'SMT', (355.6, y + 15.24),
         {'1': 'GND', '2': '+3V3', '3': 'AIN%d' % k})
    C('C%d' % (20 + k), '100pF', 'C14858', 'CL10C101JB8NNNC', (373.38, y + 7.62), 'AIN%d' % k, 'GND')

# --- sensor connector (far right). Odd pins = upper row = sensor +, even = lower row = GND ---
# Pin numbering of the KiCad right-angle footprint runs right-to-left when the header is viewed from
# outside (component side up), so pin 7 is the leftmost column = ch0, matching HIDtaiko v1.1
# (left-to-right from outside: ch0 L-RIM, ch1 L-FACE, ch2 R-FACE, ch3 R-RIM).
part('J1', 'Conn_02x04_Odd_Even', 'SENSOR 2x4', 'HDR2x4', 'C492432', 'PZ254R-12-8P', 'HAND', (396.24, 226.06),
     {'7': 'SEN0', '5': 'SEN1', '3': 'SEN2', '1': 'SEN3',
      '2': 'GND', '4': 'GND', '6': 'GND', '8': 'GND'})

# --- USB-A host port (rev 1.0; right edge): PIO-USB host ---
# U4 taps the upstream supply. C31 is the local ceramic bypass. R31 and C34 form a series RC shunt
# that damps the input transient without a series drop in the host path. EN is held
# down) until the firmware enables it. Current limit 150k: 590-710 mA (datasheet 5.5, RILIM = 150k), typ 647 mA: a charging
# game controller may draw more than 500 mA.
part('U4', 'TPS25200', 'TPS25200', 'WSON6', 'C128401', 'TPS25200DRVR', 'SMT', (284.48, 233.68),
     {'6': 'VBUS', '4': 'HOST_EN', '1': 'HOST_VBUS', '3': 'HOST_FAULT', '2': 'HOST_ILIM', '5': 'GND', '7': 'GND'})
C('C31', '220nF 25V', 'C21120', 'CL10B224KA8NNNC', (246.38, 256.54), 'VBUS', 'GND')
R('R31', '3.3R', 'C313912', 'CRCW08053R30FKEAHP', (175.26, 256.54), 'VBUS', 'RC_IN', fp='R0805')
C('C34', '1uF', 'C15849', 'CL10A105KB8NNNC', (185.42, 256.54), 'RC_IN', 'GND')
R('R24', '150k', 'C22807', '0603WAF1503T5E', (266.7, 256.54), 'HOST_ILIM', 'GND')
R('R25', '10k', 'C25804', '0603WAF1002T5E', (256.54, 256.54), 'HOST_EN', 'GND')       # off during reset
# C32 22uF 1206 (~10 uF left at 5 V bias; a 10uF 0805 keeps ~5 uF): buffer for the device's pulsed load
C('C32', '22uF 25V', 'C12891', 'CL31A226KAHNNNE', (276.86, 256.54), 'HOST_VBUS', 'GND', fp='C1206')
# USB-A receptacle (through-hole, hand-soldered like J1). 27R series; the host pull-downs 15k on D+/D- (USB 2.0
# host) sit on the MCU side of the 27R (no difference against 15k; the board has no room beside the receptacle).
# Note (RP2350-E9): on A2 silicon a 15 k pull-down exceeds the ~8.2 k input-latch threshold when the pin is
# left Hi-Z; rev 1.0 assumes RP2354A A4 silicon (or a software pull-down workaround on A2).
part('J3', 'USB_A', 'USB-A (host)', 'USBA', 'C456018', 'AF 90 WJDG', 'HAND', (205.74, 223.52),
     {'1': 'HOST_VBUS', '2': 'HOST_DM_C', '3': 'HOST_DP_C', '4': 'GND', 'SH': 'GND'})
R('R26', '27R', 'C25190', '0603WAF270JT5E', (233.68, 226.06), 'HOST_DP_C', 'HOST_DP', fp='R0603')
R('R27', '27R', 'C25190', '0603WAF270JT5E', (243.84, 226.06), 'HOST_DM_C', 'HOST_DM', fp='R0603')
R('R28', '15k', 'C25756', '0402WGF1502TCE', (254.0, 226.06), 'HOST_DP', 'GND', fp='R0402')
R('R29', '15k', 'C25756', '0402WGF1502TCE', (264.16, 226.06), 'HOST_DM', 'GND', fp='R0402')
# ESD for the host port, REF on the port's own supply (the firmware drives D+/D- only while the port is powered)
part('U5', 'SRV05-4', 'SRV05-4', 'SOT23-6', 'C85364', 'SRV05-4-P-T7', 'SMT', (215.9, 256.54),
     {'1': 'HOST_DP_C', '6': 'HOST_DP_C', '3': 'HOST_DM_C', '4': 'HOST_DM_C', '2': 'GND', '5': 'HOST_VBUS'},
     ref_at=(209.55, 245.11), val_at=(226.06, 245.11))

# --- board ID strap (rev 1.0): GPIO3 to GND; read with the internal pull-up (rev 0.3: open = 1, rev 1.0 = 0) ---
# Share the 1% CC resistor. With a 32k pull-up, 3.366 V and +1 uA leakage, ID stays below 0.48 V.
R('R30', '5.1k', 'C23186', '0603WAF5101T5E', (264.16, 190.5), 'BOARD_ID', 'GND')

# --- test points & mounting holes (bottom-left) ---
for i, n in enumerate(['VBUS', '+3V3', 'GND', 'VBIAS', 'SWCLK', 'SWDIO', 'RUN', 'HOST_VBUS']):
    part('TP%d' % (i + 1), 'TestPoint', n, 'TP', '', '', 'NONE', (40.64 + i * 12.7, 248.92), {'1': n})
for i in range(4):   # M3 holes at the four board corners (M3x16 through the case lid and the PCB into the base)
    part('H%d' % (i + 1), 'MountingHole', 'M3', 'MH', '', '', 'NONE', (40.64 + i * 12.7, 271.78), {})

NOTES = [
    ((25.4, 15.24), 'USB-C / ESD / eFuse (U6 TPS25200) / 3.3V LDO (U2 XC6227C331MR-G)', 1.8),
    ((91.44, 53.34), 'R22/C1 -> U6 (R32/R33 300k: ~322mA limit, 5.4V OVC, soft-start) -> C33 -> U2', 1.27),
    ((149.86, 58.42), 'RP2354A supply decoupling (one cap per supply pin, placed at that pin)', 1.5),
    ((93.98, 107.95), 'BOOT: hold while plugging in = ROM UF2 bootloader', 1.5),
    ((104.14, 111.76), '2 MB flash inside the RP2354A; its QSPI data pins stay unused', 1.27),
    ((104.14, 114.94), 'Core regulator (RP2350 SMPS) as in Raspberry Pi', 1.27),
    ((104.14, 118.11), '"Hardware design with RP2350": CIN C10, COUT C11,', 1.27),
    ((104.14, 121.29), 'C25 at DVDD pin 23, VREG_AVDD filter R23 + C26,', 1.27),
    ((104.14, 124.46), 'L1 polarity dot = pin 1 = DVDD side', 1.27),
    ((119.38, 228.6), '12 MHz crystal: 1k series on XOUT (Raspberry Pi reference topology)', 1.27),
    ((251.46, 96.52), 'MODE button / mode LEDs', 1.5),
    ((292.1, 22.86), 'D7-D10: bidirectional shunt at J1, separate from the BAT54S ADC clamps', 1.27),
    ((292.1, 26.67), 'Bias 100k to VBIAS + 47nF across each sensor (C27-C30: signal x0.43 with a 36 nF piezo)', 1.27),
    ((292.1, 30.48), 'Analog front end x4: VBIAS = 1.65 V mid-rail bias (R12/R13/C19)', 1.27),
    ((292.1, 34.29), '100k series (0805) + BAT54S to 3V3/GND + 100pF C0G (nominal RC 10 us)', 1.27),
    ((292.1, 38.1), 'ch0=L-RIM(D) ch1=L-FACE(F) ch2=R-FACE(J) ch3=R-RIM(K); SENk -> AINk = GPIO26+k', 1.27),
    ((342.9, 248.92), 'J1: odd pins (upper row) = sensor +, even (lower row) = GND', 1.27),
    ((342.9, 252.73), 'Seen from outside: ch0 ch1 ch2 ch3 left to right (= J1 pins 7,5,3,1) as HIDtaiko v1.1', 1.27),
    ((342.9, 256.54), 'Channel roles are re-assignable in the firmware settings', 1.27),
    ((25.4, 238.76), 'Test pads (not assembled) / mounting holes', 1.5),
    ((147.32, 246.38), 'RESET: hold BOOT + press RESET = ROM UF2 bootloader', 1.27),
    ((101.6, 274.32), 'USB-A host port (PIO-USB: D+ = GPIO22, D- = GPIO21)', 1.5),
    ((101.6, 278.13), 'Port power off unless the firmware sets HOST_EN (GPIO19); limit 590-710 mA (R24); fault = GPIO20', 1.27),
    ((101.6, 281.94), 'U4 input: local C31 bypass plus R31 / C34 series RC shunt on upstream VBUS', 1.27),
    ((266.7, 203.2), 'Board ID strap (rev 1.0): GPIO3 low', 1.27),
    ((15.24, 121.92), 'Macro keys K1-K12 (tactile switches, GPIO4-15, active low)', 1.5),
]

# ---------------------------------------------------------------- emit


def eff(size=1.27, justify=None):
    e = [Sym('effects'), [Sym('font'), [Sym('size'), size, size]]]
    if justify:
        e.append([Sym('justify')] + [Sym(j) for j in justify.split()])
    return e


def prop(name, value, at, hide=False, justify=None, angle=0):
    p = [Sym('property'), name, value, [Sym('at'), at[0], at[1], angle]]
    if hide:
        p.append([Sym('hide'), Sym('yes')])
    p.append(eff(justify=justify))
    return p


def r2(v):
    return round(v, 4)


def pin_abs(at, px, py):
    return (r2(at[0] + px), r2(at[1] - py))


DIRV = {0: (1, 0), 90: (0, -1), 180: (-1, 0), 270: (0, 1)}
LABEL_J = {0: ('left bottom', 0), 90: ('left bottom', 90), 180: ('right bottom', 180), 270: ('right bottom', 270)}


# Connector footprints that overhang the board edge: their library silkscreen outside the board is
# dropped (it would be cut by the router and DRC flags it). Values are in footprint coordinates.
#   USB-C: board edge is 0.5 mm behind the shell front (footprint y = +3.15) -> keep y <= 2.65
#   2x4 right-angle header: board edge just past the plastic body -> drop the protruding pin outlines
FP_SILK_CLIP = {
    'USB_C_Receptacle_HRO_TYPE-C-31-M-12': ('ymax', 2.65),
    'PinHeader_2x04_P2.54mm_Horizontal': ('xmax', 6.69),
}
# Footprints whose pads with the same number are joined inside the part (a tact switch's two pin-1
# and two pin-2 terminals): marked as jumpers, so the layout does not have to wire them together.
FP_JUMPER_PADS = {'SW_Push_1P1T_XKB_TS-1187A'}
# Exposed-pad paste replaced (rev 1.0):
# - QFN-60 (U3): the library's 3x3 windows (0.91 mm at 1.13 mm pitch) cover every grid point where a ground via can go,
#   so the vias would drain the solder. Four quadrant windows (1.2 mm square at +-1.0 mm, 50 % of the 3.4 mm pad) leave
#   a cross 0.8 mm wide for the five vias of gen_layout.py (centre and +-1.13 mm on the axes; 0.1 mm from via copper).
# - WSON-6 (U4, TPS25200): the library's two 0.81 x 0.64 mm windows at y = +-0.4 mm overlap the 0.6 mm centre thermal
#   via (y = +-0.30 mm). Two 0.84 x 0.44 mm windows at y = +-0.56 mm stay outside the via copper (0.04 mm margin) with
#   ~48 % paste coverage of the soldered EP area.
FP_EP_PASTE = {
    'QFN-60-1EP_7x7mm_P0.4mm_EP3.4x3.4mm': (9, [(sx * 1.0, sy * 1.0, 1.2, 1.2) for sy in (-1, 1) for sx in (-1, 1)]),
    'WSON-6-1EP_2x2mm_P0.65mm_EP1x1.6mm': (2, [(0, -0.56, 0.84, 0.44), (0, 0.56, 0.84, 0.44)]),
}


def ep_paste(text, spec):
    expected, windows = spec
    pat = re.compile(r'\t\(pad "" smd roundrect\n(?:\t\t[^\n]*\n)*?\t\t\(layers "F\.Paste"\)\n(?:\t\t[^\n]*\n)*?\t\)\n')
    old = pat.findall(text)
    assert len(old) == expected, (len(old), expected)
    new = ''.join('\t(pad "" smd roundrect\n\t\t(at %g %g)\n\t\t(size %g %g)\n\t\t(layers "F.Paste")\n'
                  '\t\t(roundrect_rratio 0.15)\n\t)\n' % (x, y, sx, sy) for x, y, sx, sy in windows)
    i = text.index(old[0])
    text = pat.sub('', text)
    return text[:i] + new + text[i:]
# Footprints whose 3D model is missing from the KiCad 10 library: the part's model from JLCPCB / LCSC, imported by
# LCSC number with the JLCImport plugin (KiCad PCM) into hardware/JLCImport.3dshapes/ (.wrl for the renders, .step of
# the same origin for the STEP export). Only the model is used; the pads stay the KiCad footprint's. The models are
# not in the repository (their terms of use are unknown): import them with the plugin, see hardware/README.md.
# Offset / rotate: JLCImport's placement on JLC's own footprint, moved onto the KiCad footprint. The USB-C footprints
# differ by 1.42 mm in Y (fitted on the shell tabs and pegs: all within 0.005 mm of the KiCad holes); the USB-A
# footprints differ by (+3.5, +1.355) mm in 2D (3D Y is inverted relative to 2D Y-down, so 1.6 - 1.355 = 0.245 mm);
# the switch and the QFN-60 have the same centre and pin 1 corner on both.
FP_MODEL_JLC = {
    'USB_C_Receptacle_HRO_TYPE-C-31-M-12': ('TYPE-C-31-M-12', (0, -1.05, 0), (0, 0, 180)),    # C165948
    'USB_A_Connfly_DS1095': ('AF_90_WJDG', (3.5, 0.245, 0.069537), (0, 0, 0)),                 # C456018
    'SW_Push_1P1T_XKB_TS-1187A': ('TS-1187A-B-A-B', (0, 0, 0.05), (0, 0, 0)),                   # C318884
    'QFN-60-1EP_7x7mm_P0.4mm_EP3.4x3.4mm': ('RP2354A', (0, 0, 0), (0, 0, 0)),                   # C41378174
}
JLC_MODEL_LIB = 'JLCImport'   # JLCImport's project library (also kept in the library tables for the plugin)


def set_model(path, model, offset, rotate):
    """Replace the footprint file's one (model ...) block with a JLCImport model."""
    with open(path, encoding='utf-8') as f:
        t = f.read()
    assert t.count('(model ') == 1, path
    start = t.index('(model ')
    depth, end = 0, start
    for end in range(start, len(t)):
        depth += {'(': 1, ')': -1}.get(t[end], 0)
        if depth == 0:
            break
    xyz = lambda v: ' '.join('%g' % a for a in v)   # noqa: E731
    block = ('(model "${KIPRJMOD}/%s.3dshapes/%s.wrl"\n\t\t(offset\n\t\t\t(xyz %s)\n\t\t)\n\t\t(scale\n\t\t\t(xyz 1 1 1)\n'
             '\t\t)\n\t\t(rotate\n\t\t\t(xyz %s)\n\t\t)\n\t)') % (JLC_MODEL_LIB, model, xyz(offset), xyz(rotate))
    with open(path, 'w', encoding='utf-8', newline='\n') as f:
        f.write(t[:start] + block + t[end + 1:])


# Footprints that are not in the KiCad library, generated here (library nickname "ktaiko_gen" in FP).
# AOTA-B201610S3R3-101-T: 2.0 x 1.6 mm molded inductor with a polarity dot. Land pattern 0.7 x 1.7 mm pads at
# +/-0.7 mm, courtyard +/-1.105 x +/-0.905 mm and the dot beside pin 1, as on the Raspberry Pi RP2350A Minimal
# board (MIT licence).
def _fp_aota():
    items = [
        '(property "Reference" "REF**" (at 0 -1.75 0) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))))',
        '(property "Value" "AOTA-B201610S3R3" (at 0 1.75 0) (layer "F.Fab") (effects (font (size 1 1) (thickness 0.15))))',
        '(attr smd)',
        '(duplicate_pad_numbers_are_jumpers no)',
    ]
    for y in (-1.0, 1.0):   # silkscreen between the pads only (pads end at y = +/-0.85)
        items.append('(fp_line (start -0.25 %g) (end 0.25 %g) (stroke (width 0.12) (type solid)) (layer "F.SilkS"))'
                     % (y, y))
    items += [
        # polarity dot beside pin 1, on the chip side as on the part's own marking
        '(fp_circle (center -1.4 0.7) (end -1.245 0.7) (stroke (width 0.05) (type solid)) (fill yes) (layer "F.SilkS"))',
        '(fp_rect (start -1.105 -0.905) (end 1.105 0.905) (stroke (width 0.05) (type solid)) (fill no) (layer "F.CrtYd"))',
        '(fp_rect (start -1 -0.8) (end 1 0.8) (stroke (width 0.1) (type solid)) (fill no) (layer "F.Fab"))',
        '(fp_circle (center -0.7 0.55) (end -0.6 0.55) (stroke (width 0.05) (type solid)) (fill yes) (layer "F.Fab"))',
        '(fp_text user "${REFERENCE}" (at 0 0 0) (layer "F.Fab") (effects (font (size 0.5 0.5) (thickness 0.08))))',
    ]
    for n, x in (('1', -0.7), ('2', 0.7)):
        items.append('(pad "%s" smd roundrect (at %g 0) (size 0.7 1.7) (layers "F.Cu" "F.Mask" "F.Paste") '
                     '(roundrect_rratio 0.15))' % (n, x))
    items += ['(embedded_fonts no)',
              '(model "${KICAD10_3DMODEL_DIR}/Inductor_SMD.3dshapes/L_Murata_DFE201610P.step" '
              '(offset (xyz 0 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 0)))']
    head = ['(footprint "L_Abracon_AOTA-B201610S3R3"', '(version 20260206)', '(generator "ktaiko_gen")',
            '(layer "F.Cu")',
            '(descr "Abracon AOTA-B201610S3R3-101-T 3.3 uH 2.0x1.6x1.0 mm, polarity dot at pin 1 (RP2350 core regulator)")',
            '(tags "inductor polarity RP2350")']
    return '\n\t'.join(head + items) + '\n)\n'


# CIN / COUT of the core regulator: 0402 with narrower pads (0.47 x 0.55 mm at +/-0.515 mm), as the
# Raspberry Pi Minimal board's "capc1005x50_wide": the VREG_LX strip runs between the two pads.
def _fp_c0402_rp2350():
    items = [
        '(property "Reference" "REF**" (at 0 -1.16 0) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))))',
        '(property "Value" "C_0402_RP2350" (at 0 1.16 0) (layer "F.Fab") (effects (font (size 1 1) (thickness 0.15))))',
        '(attr smd)',
        '(duplicate_pad_numbers_are_jumpers no)',
        '(fp_rect (start -0.93 -0.47) (end 0.93 0.47) (stroke (width 0.05) (type solid)) (fill no) (layer "F.CrtYd"))',
        '(fp_rect (start -0.5 -0.25) (end 0.5 0.25) (stroke (width 0.1) (type solid)) (fill no) (layer "F.Fab"))',
        '(fp_text user "${REFERENCE}" (at 0 0 0) (layer "F.Fab") (effects (font (size 0.25 0.25) (thickness 0.04))))',
    ]
    for n, x in (('1', -0.515), ('2', 0.515)):
        items.append('(pad "%s" smd roundrect (at %g 0) (size 0.47 0.55) (layers "F.Cu" "F.Mask" "F.Paste") '
                     '(roundrect_rratio 0.25))' % (n, x))
    items += ['(embedded_fonts no)',
              '(model "${KICAD10_3DMODEL_DIR}/Capacitor_SMD.3dshapes/C_0402_1005Metric.step" '
              '(offset (xyz 0 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 0)))']
    head = ['(footprint "C_0402_1005Metric_RP2350"', '(version 20260206)', '(generator "ktaiko_gen")',
            '(layer "F.Cu")',
            '(descr "0402 capacitor with narrower pads for the RP2350 core regulator CIN/COUT (VREG_LX runs between them)")',
            '(tags "capacitor 0402 RP2350")']
    return '\n\t'.join(head + items) + '\n)\n'


CUSTOM_FP = {
    'L_Abracon_AOTA-B201610S3R3': _fp_aota,
    'C_0402_1005Metric_RP2350': _fp_c0402_rp2350,
}


def clip_silk(t, rule):
    axis, lim = rule
    out = []
    for e in t:
        if isinstance(e, list) and e and e[0] in ('fp_line', 'fp_rect') and \
                find1(e, 'layer') and find1(e, 'layer')[1] == 'F.SilkS':
            s, en = find1(e, 'start'), find1(e, 'end')
            i = 2 if axis == 'ymax' else 1
            a, b = float(s[i]), float(en[i])
            if min(a, b) >= lim - 1e-6 and max(a, b) > lim + 1e-6:
                continue                           # entirely beyond the edge (or starting on it and going out): drop
            if e[0] == 'fp_line' and min(a, b) < lim - 1e-6 and max(a, b) > lim + 1e-6 and s[3 - i] == en[3 - i]:
                (s if a > b else en)[i] = lim          # axis-parallel line crossing the limit: shorten it
        out.append(e)
    return out


def main():
    sch_items = []
    lib_syms = []
    used = []
    for p in PARTS:
        if p['sym'] not in used:
            used.append(p['sym'])
    for name in used:
        s = copy.deepcopy(SYMBOLS[name])
        s[1] = LIB + ':' + name
        lib_syms.append(s)

    netpins = {}
    for p in PARTS:
        s = SYMBOLS[p['sym']]
        pins = sym_pins(s)
        x, y = p['at']
        is_flag = p['ref'].startswith('#')
        inst = [Sym('symbol'), [Sym('lib_id'), LIB + ':' + p['sym']], [Sym('at'), x, y, 0], [Sym('unit'), 1],
                [Sym('exclude_from_sim'), Sym('no')],
                [Sym('in_bom'), Sym('no' if p['asm'] == 'NONE' else 'yes')],
                [Sym('on_board'), Sym('no' if is_flag else 'yes')],
                [Sym('dnp'), Sym('no')], [Sym('uuid'), uid('sym', p['ref'])]]
        two_pin_vertical = p['sym'] in ('R', 'C', 'L')
        if two_pin_vertical:
            rpos, vpos, just = (x + 2.54, y - 1.27), (x + 2.54, y + 1.27), 'left'
        elif p['sym'] in ('LED', 'D_TVS'):
            rpos, vpos, just = (x, y - 3.81), (x, y + 3.81), None
        elif p['sym'] == 'PWR_FLAG':
            rpos, vpos, just = (x, y - 6.35), (x, y - 3.81), None
        elif p['sym'] == 'TestPoint':
            rpos, vpos, just = (x, y - 7.62), (x, y - 5.08), None
        else:
            libref = [q for q in find(s, 'property') if q[1] == 'Reference'][0]
            libval = [q for q in find(s, 'property') if q[1] == 'Value'][0]
            ra, va = find1(libref, 'at'), find1(libval, 'at')
            rpos, vpos, just = (x + float(ra[1]), y - float(ra[2])), (x + float(va[1]), y - float(va[2])), None
            jl = find1(find1(libref, 'effects') or [], 'justify')
            if jl:
                just = ' '.join(str(j) for j in jl[1:])
        rpos = p.get('ref_at', rpos)
        vpos = p.get('val_at', vpos)
        inst.append(prop('Reference', p['ref'], rpos, hide=is_flag, justify=just))
        inst.append(prop('Value', p['value'], vpos, hide=False, justify=just))
        inst.append(prop('Footprint', (LIB + ':' + p['fp'].split(':')[1]) if p['fp'] else '', (x, y), hide=True))
        ds = [q for q in find(s, 'property') if q[1] == 'Datasheet']
        inst.append(prop('Datasheet', ds[0][2] if ds else '', (x, y), hide=True))
        de = [q for q in find(s, 'property') if q[1] == 'Description']
        inst.append(prop('Description', de[0][2] if de else '', (x, y), hide=True))
        if not is_flag and p['asm'] != 'NONE' or p['sym'] == 'TestPoint':
            inst.append(prop('LCSC', p['lcsc'], (x, y), hide=True))
            inst.append(prop('MPN', p['mpn'], (x, y), hide=True))
            inst.append(prop('Assembly', p['asm'], (x, y), hide=True))
        for pn in sorted({q[0] for q in pins}):
            inst.append([Sym('pin'), pn, [Sym('uuid'), uid('pin', p['ref'], pn)]])
        inst.append([Sym('instances'), [Sym('project'), PROJECT,
                                        [Sym('path'), '/' + ROOT, [Sym('reference'), p['ref']], [Sym('unit'), 1]]]])
        sch_items.append(inst)

        # connections
        bypos = {}
        for num, nm, px, py, ang in pins:
            pos = pin_abs((x, y), px, py)
            bypos.setdefault(pos, []).append((num, ang))
        for pos, lst in bypos.items():
            nets = set()
            for num, ang in lst:
                if num not in p['nets']:
                    raise SystemExit('%s pin %s has no assignment' % (p['ref'], num))
                nets.add(p['nets'][num])
            if len(nets) != 1:
                raise SystemExit('%s stacked pins at %s have different nets %s' % (p['ref'], pos, nets))
            net = nets.pop()
            ang = lst[0][1]
            if net is None:
                sch_items.append([Sym('no_connect'), [Sym('at'), pos[0], pos[1]], [Sym('uuid'), uid('nc', p['ref'], pos)]])
                continue
            out = (ang + 180) % 360
            dx, dy = DIRV[out]
            end = (r2(pos[0] + dx * G), r2(pos[1] + dy * G))
            sch_items.append([Sym('wire'), [Sym('pts'), [Sym('xy'), pos[0], pos[1]], [Sym('xy'), end[0], end[1]]],
                              [Sym('stroke'), [Sym('width'), 0], [Sym('type'), Sym('default')]],
                              [Sym('uuid'), uid('w', p['ref'], pos)]])
            j, la = LABEL_J[out]
            sch_items.append([Sym('label'), net, [Sym('at'), end[0], end[1], la], eff(justify=j),
                              [Sym('uuid'), uid('l', p['ref'], pos)]])
            for num, _ in lst:
                netpins.setdefault(net, []).append(p['ref'] + '.' + num)
        for num in p['nets']:
            if num not in {q[0] for q in pins}:
                raise SystemExit('%s: pin %s does not exist on %s' % (p['ref'], num, p['sym']))

    for (pos, text, size) in NOTES:
        sch_items.append([Sym('text'), text, [Sym('exclude_from_sim'), Sym('no')], [Sym('at'), pos[0], pos[1], 0],
                          eff(size=size, justify='left bottom'), [Sym('uuid'), uid('t', text)]])

    sch = [Sym('kicad_sch'), [Sym('version'), 20250610], [Sym('generator'), 'eeschema'],
           [Sym('generator_version'), '9.99'], [Sym('uuid'), ROOT], [Sym('paper'), 'A3'],
           [Sym('title_block'), [Sym('title'), 'KTaiko - piezo taiko drum + 12-key macropad to USB HID'],
            [Sym('date'), '2026-12-13'], [Sym('rev'), '1.0'], [Sym('company'), 'KTaiko project'],
            [Sym('comment'), 1, 'Generated by hardware/tools/gen_schematic.py - edit PARTS there'],
            [Sym('comment'), 2, 'Licence: Apache-2.0']],
           [Sym('lib_symbols')] + lib_syms] + sch_items + [
        [Sym('sheet_instances'), [Sym('path'), '/', [Sym('page'), '1']]],
        [Sym('embedded_fonts'), Sym('no')]]

    with open(os.path.join(HW, PROJECT + '.kicad_sch'), 'w', encoding='utf-8', newline='\n') as f:
        f.write(dump(sch) + '\n')

    # project-local libraries
    libdir = os.path.join(HW, 'lib')
    os.makedirs(libdir, exist_ok=True)
    symlib = [Sym('kicad_symbol_lib'), [Sym('version'), 20251024], [Sym('generator'), 'ktaiko_gen'],
              [Sym('generator_version'), '10.0']] + [copy.deepcopy(SYMBOLS[n]) for n in used]
    with open(os.path.join(libdir, LIB + '.kicad_sym'), 'w', encoding='utf-8', newline='\n') as f:
        f.write(dump(symlib) + '\n')
    pretty = os.path.join(libdir, LIB + '.pretty')
    os.makedirs(pretty, exist_ok=True)
    for fp in sorted({p['fp'] for p in PARTS if p['fp']}):
        lib, name = fp.split(':')
        src = os.path.join(KFP, lib + '.pretty', name + '.kicad_mod')
        dst = os.path.join(pretty, name + '.kicad_mod')
        if lib == 'ktaiko_gen':
            text = CUSTOM_FP[name]()
        else:
            with open(src, encoding='utf-8') as f:
                text = f.read()
        if name in FP_SILK_CLIP:
            text = dump(clip_silk(parse(text), FP_SILK_CLIP[name])) + '\n'
        if name in FP_JUMPER_PADS:
            assert '(duplicate_pad_numbers_are_jumpers no)' in text, name
            text = text.replace('(duplicate_pad_numbers_are_jumpers no)', '(duplicate_pad_numbers_are_jumpers yes)')
        if name in FP_EP_PASTE:
            text = ep_paste(text, FP_EP_PASTE[name])
        with open(dst, 'w', encoding='utf-8', newline='\n') as f:
            f.write(text)
        if name in FP_MODEL_JLC:
            set_model(dst, *FP_MODEL_JLC[name])
    used_fp = {p['fp'].split(':')[1] + '.kicad_mod' for p in PARTS if p['fp']}
    for old in os.listdir(pretty):          # footprints of parts that are no longer in PARTS
        if old.endswith('.kicad_mod') and old not in used_fp:
            os.remove(os.path.join(pretty, old))
    # the JLCImport rows as the plugin writes them, so that regenerating keeps its library
    with open(os.path.join(HW, 'sym-lib-table'), 'w', newline='\n') as f:
        f.write('(sym_lib_table\n  (version 7)\n  (lib (name "%s")(type "KiCad")(uri "${KIPRJMOD}/lib/%s.kicad_sym")'
                '(options "")(descr "KTaiko project symbols"))\n  (lib (name "%s")(type "KiCad")'
                '(uri "${KIPRJMOD}/%s.kicad_sym")(options "")(descr ""))\n)\n'
                % (LIB, LIB, JLC_MODEL_LIB, JLC_MODEL_LIB))
    with open(os.path.join(HW, 'fp-lib-table'), 'w', newline='\n') as f:
        f.write('(fp_lib_table\n  (version 7)\n  (lib (name "%s")(type "KiCad")(uri "${KIPRJMOD}/lib/%s.pretty")'
                '(options "")(descr "KTaiko project footprints"))\n  (lib (name "%s")(type "KiCad")'
                '(uri "${KIPRJMOD}/%s.pretty")(options "")(descr ""))\n)\n'
                % (LIB, LIB, JLC_MODEL_LIB, JLC_MODEL_LIB))

    print('parts:', len(PARTS), 'nets:', len(netpins))
    for n in sorted(netpins):
        print('  %-10s %s' % (n, ' '.join(sorted(netpins[n]))))


if __name__ == '__main__':
    main()
