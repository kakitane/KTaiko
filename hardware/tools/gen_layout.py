# SPDX-FileCopyrightText: 2026 kakitane
# SPDX-FileCopyrightText: 2026 Raspberry Pi Ltd
#
# SPDX-License-Identifier: Apache-2.0 AND MIT
#
# The core regulator data (placement relative to the MCU, REG_ZONES) follows the Raspberry Pi RP2350A Minimal board (MIT licence,
# LICENSES/MIT.txt); the rest of the file is Apache-2.0.

"""KTaiko PCB generator (run with KiCad's bundled python.exe, which provides the pcbnew module).

Reads the netlist that kicad-cli exports from the schematic (reports/ktaiko.net), so the board is
always in sync with hardware/ktaiko.kicad_sch.

Stages (each one starts from the previous result and is deterministic):
  place  : new board, design rules / net classes, outline, footprints from lib/ktaiko.pretty,
           nets, placement table PLACE, silkscreen  -> ktaiko.kicad_pcb (unrouted)
  route  : hand routes (PREROUTE) + GND planes, Specctra DSN export, freerouting, SES import
  finish : copper zones refill, stitching vias, save
Usage: python.exe gen_layout.py [place|route|finish|all]
Set KTAIKO_ROUTE_SESSION to an existing SES file to replay the unlocked routes for this placement.
"""
import json
import math
import os
import random
import re
import subprocess
import sys

import pcbnew

sys.path.insert(0, os.path.dirname(__file__))
from sexp import find, find1, parse  # noqa: E402

HW = os.path.normpath(os.path.join(os.path.dirname(__file__), '..'))
PCB = os.path.join(HW, 'ktaiko.kicad_pcb')
NETLIST = os.path.join(HW, 'reports', 'ktaiko.net')
LIBDIR = os.path.join(HW, 'lib', 'ktaiko.pretty')
WORK = os.path.join(HW, 'build')
FREEROUTING = os.environ.get('FREEROUTING', os.path.expanduser('~/.kicad-mcp/freerouting.jar'))

MM = pcbnew.FromMM
OX, OY = 100.0, 100.0          # board top-left corner in KiCad coordinates (mm)
J3Y = 20.0                     # USB-A host port: height of its VBUS pin (right edge, below H2)
W, H, RC = 74.0, 68.0, 1.0     # board size and corner radius (mm; < 100 x 100 mm JLCPCB tier)
REV = '1.0'                    # board revision (silkscreen, title block)
UX = 21.95                     # centre line of USB-C (top edge) and the MCU column
XL, XR = UX - 41.5 / 2, UX - 41.5 / 2 + W   # board left / right edge in placement coordinates (1.2 .. 75.2)
CX = (XL + XR) / 2             # horizontal board centre (38.2)
SWX = XL + 5.65                # button column on the left edge
DX_HOST = round(XR - 42.7, 3)  # shift of the USB-A host block from the 41.5 mm board to XR = 75.2
J1_CX = 43.0                   # sensor header J1 centre on the top edge (y = 0)


def V(x, y):
    """KiCad vector of a board point (mm)."""
    return pcbnew.VECTOR2I(MM(OX + x), MM(OY + y))


# ------------------------------------------------------------------ design rules (JLCPCB 2-layer, standard process)
RULES = dict(min_clearance=0.15, min_track_width=0.15, min_via_diameter=0.6, min_through_hole_diameter=0.3,
             min_via_annular_width=0.15, min_copper_edge_clearance=0.3, min_hole_clearance=0.25,
             min_hole_to_hole=0.5, min_silk_clearance=0.0, min_text_height=1.0, min_text_thickness=0.15)
NETCLASSES = {
    #  name     track  clearance via_d via_drill  nets
    'Default': (0.20, 0.15, 0.65, 0.3, []),
    'Power':   (0.25, 0.15, 0.65, 0.3, ['/+3V3', '/DVDD', '/AVDD', '/VBIAS']),
    'VBUS':    (0.50, 0.15, 0.65, 0.3, ['/VBUS', '/VBUS_F', '/VBUS_SW', '/HOST_VBUS']),
    'GND':     (0.25, 0.15, 0.65, 0.3, ['/GND']),
    'USB':     (0.20, 0.15, 0.65, 0.3, ['/UDP', '/UDM', '/USB_DP', '/USB_DM', '/HOST_DP', '/HOST_DM',
                                         '/HOST_DP_C', '/HOST_DM_C']),
}
# Router vias are 0.65 mm: with the 0.15 mm copper clearance the autorouter then also keeps the
# 0.5 mm hole-to-hole rule, which freerouting does not know about.

# ------------------------------------------------------------------ placement (board-local mm, rotation deg CCW, side)
# USB-C and sensor header J1 share the top edge. The MCU's USB pins face USB-C.
# The analog columns run from J1 down to the ADC lines on the right of the MCU.
# RP[1] is 0.6 mm lower than the analog section expects (the ADC lines step up 0.6 mm on their way out):
# that leaves room between the USB ESD part U1 and the inductor for U1's ground via and the D- line.
RP = (20.0, 22.4)


def RL(dx, dy):
    """Point at (dx, dy) from the MCU centre: the coordinates of the Raspberry Pi Minimal board."""
    return (round(RP[0] + dx, 4), round(RP[1] + dy, 4))


U5Y = J3Y - 7.5                # host ESD part U5 (the host lines flow through it down to J3)
PLACE = {
    # USB / power
    'J2': (UX, 3.15, 180, 'F'),          # shell front 0.5 mm past the top edge
    'U1': (UX, 11.30, 90, 'F'),          # SRV05-4: UDP column left, UDM column right (flow-through)
    'R3': RL(-2.1, -7.8) + (270, 'F'),   # 27R (0603) in D+ (pin 1 top), left of the inductor
    'R4': RL(-0.6, -7.8) + (270, 'F'),   # 27R (0603) in D-
    'R2': (18.6, 9.6, 180, 'F'),         # CC2 5.1k
    'R1': (25.525, 9.60, 0, 'F'),        # CC1 stays beside A5 on F.Cu
    # 3.3 V regulator + upstream eFuse in the top-left corner (VBUS from J2's left VBUS pins)
    'R22': (14.92, 7.60, 180, 'F'),      # VBUS hot-plug damping 3.3R (VBUS right, VBUS_F left)
    'C1':  (11.45, 7.60, 180, 'F'),      # VBUS_F 4.7uF (VBUS_F right, GND left)
    'U6':  (13.68, 5.25, 0, 'F'),        # TPS25200 eFuse (IN/EN right, OUT/ILIM left)
    'R32': (15.85, 5.10, 270, 'F'),      # 300k EN pull-up (VBUS_F top, VBUS_EN bottom)
    'C33': (15.05, 2.85, 0, 'F'),        # VBUS_SW 1uF (VBUS_SW left, GND right)
    'R33': (15.05, 0.92, 0, 'F'),        # 300k ILIM to GND (VBUS_ILIM left, GND right)
    'U2':  (11.15, 1.88, 180, 'F'),      # XC6227C331MR-G LDO (VIN/CE right, VOUT bottom-left)
    'C2':  (10.50, 4.75, 0, 'F'),        # +3V3 10uF (+3V3 left, GND right)
    'U3': (RP[0], RP[1], 0, 'F'),
    # core regulator, Raspberry Pi Minimal board positions relative to the MCU (L1 dot towards the MCU)
    'L1': RL(2.0, -7.2) + (0, 'F'),
    'C10': RL(2.0, -4.61) + (0, 'F'),    # CIN  (+3V3 left, GND right)
    'C11': RL(2.0, -5.55) + (0, 'F'),    # COUT (DVDD left, GND right)
    'C26': RL(4.2, -5.05) + (270, 'F'),  # VREG_AVDD filter C (VREG_AVDD top)
    'R23': RL(4.2, -6.9) + (270, 'F'),   # VREG_AVDD filter R (+3V3 top)
    # decoupling, one capacitor per supply pin
    'C9': (15.7, 15.15, 90, 'F'),        # USB_OTP_VDD pin 53 (+3V3 bottom)
    'C18': RL(-3.3, -7.25) + (90, 'F'),  # QSPI_IOVDD pin 54
    'C3': (14.8, 17.8, 180, 'F'),        # IOVDD pin 1 (+3V3 right)
    'C12': (11.6, 21.35, 180, 'F'),      # DVDD pin 6, clear of BOARD_ID (20.6) and KEY0 via (11.7, 22.08)
    'C4': (9.8, 24.3, 180, 'F'),        # IOVDD pin 11 (+3V3 right, GND left)
    'C5': (17.25, 27.83, 180, 'F'),      # IOVDD pin 20
    'C25': (20.0, 30.0, 270, 'F'),       # second COUT at DVDD pin 23 (DVDD top), shifted down with Y1
    'C24': (20.98, 30.0, 270, 'F'),      # DVDD pin 23 100nF
    'C6': (23.7, 27.15, 270, 'F'),       # IOVDD pin 30 (+3V3 top)
    'C13': (25.55, 22.25, 0, 'F'),       # DVDD pin 39 (DVDD left), below the AIN0 line
    'C7': (25.78, 23.3, 0, 'F'),         # IOVDD pin 38 (+3V3 left), above the host lines
    # pin 45 decoupling and the AVDD filter in one row above the AVDD line (y = 20.0)
    'C8': (25.25, 18.6, 90, 'F'),        # IOVDD pin 45 (+3V3 bottom)
    'R5': (26.75, 19.08, 0, 'F'),        # AVDD filter 10R (+3V3 left, AVDD right)
    'C15': (28.3, 18.85, 90, 'F'),       # AVDD 100nF (AVDD bottom)
    'C14': (29.35, 18.85, 90, 'F'),      # AVDD 1uF (AVDD bottom)
    'R6': (23.6, 31.7, 270, 'F'),        # RUN pull-up (+3V3 top, RUN bottom)
    # crystal under XIN/XOUT (pins 21/22): shifted down 1.4 mm so GPIO12-15 have room below U3
    'Y1': (16.6, 30.55, 270, 'F'),
    'R7': (18.9, 30.0, 270, 'F'),
    'C16': (13.8, 29.45, 180, 'F'),
    'C17': (18.9, 32.6, 270, 'F'),
    # BOOT strap (QSPI_SS): pull-up and the 1k to the BOOT switch
    'R8': (12.1, 10.2, 180, 'F'),
    'R9': (11.9, 12.50, 180, 'F'),      # isolate the BOOT switch near the QSPI pull-up
    # board ID strap (GPIO3, pin 5) clear above SW1
    'R30': (12.9, 16.8, 270, 'F'),       # BOARD_ID top, GND bottom
    # BOOT / RESET pinholes on the left. MODE sits beside J1.
    'SW1': (SWX, 19.0, 0, 'F'),          # BOOT
    'SW3': (6.35, 11.4, 0, 'F'),          # RESET
    # 0603 mode LEDs between USB-C and J1 (F.Cu-up, shining through lid windows)
    'D1': (30.0, 10.5, 0, 'F'),          # PC (yellow)
    'D2': (34.6, 10.5, 0, 'F'),          # SW (red)
    'R10': (30.0, 12.8, 0, 'F'),         # 470R PC
    'R11': (34.6, 12.8, 0, 'F'),         # 470R SW
    # sensor connector on the top edge (y = 0), pins pointing up; odd pins = sensor + (farther from edge)
    'J1': (J1_CX - 3.81, 6.8, 90, 'F'),  # CH3..CH0 left-to-right on F.Cu, CH0..CH3 looking into J1
    # USB-A host port on the right edge (front at the case's outer wall face, 2.4 mm past the edge)
    'J3': (XR + 2.4 - 12.99, J3Y, 90, 'F'),
    'U4': (30.0 + DX_HOST, 3.8, 180, 'F'),
    'C31': (28.3 + DX_HOST, 6.7, 270, 'F'),
    'R31': (59.075, 4.05, 90, 'F'),         # RC damping at the VBUS feeder via
    'C34': (59.28, 1.40, 180, 'F'),
    'R24': (33.0 + DX_HOST, 3.8, 0, 'F'),
    'R25': (30.0 + DX_HOST, 1.7, 0, 'F'),
    'C32': (32.9 + DX_HOST, 6.35, 0, 'F'),
    'U5': (28.85 + DX_HOST, U5Y, 270, 'F'),
    'R26': (29.8 + DX_HOST, U5Y - 3.6, 90, 'F'),
    'R27': (25.1 + DX_HOST, U5Y - 1.1375, 180, 'F'),
    'R28': (27.9 + DX_HOST, U5Y - 3.75, 180, 'F'),
    'R29': (25.3 + DX_HOST, U5Y + 1.6, 270, 'F'),
    # mounting holes
    'H1': (XL + 4.0, 4.0, 0, 'F'),
    'H2': (XR - 4.0, 4.0, 0, 'F'),
    'H3': (XL + 4.0, H - 4.0, 0, 'F'),
    'H4': (XR - 4.0, H - 4.0, 0, 'F'),
}
# analog front end: one column per channel below J1, ordered CH3..CH0 left-to-right on F.Cu so AIN3..0 from U3
# turn up in parallel with zero crossings and SEN3..0 enter J1 straight up.
AFE_X = [J1_CX + 7.3 - 4.1 * k for k in range(4)]   # k=0 (50.3) .. k=3 (38.0)
AFE_YB = 16.05
ROW = dict(c47=-4.4, r100=-1.55, r22=0.0, diode=3.8, cap=6.6)
for k in range(4):
    x = AFE_X[k]
    PLACE['C%d' % (20 + k)] = (x + 1.6, AFE_YB + ROW['cap'], 0, 'F')
    PLACE['D%d' % (3 + k)] = (x + 2.1, AFE_YB + ROW['diode'], 270, 'F')
    PLACE['R%d' % (18 + k)] = (x, AFE_YB + ROW['r22'], 270, 'F')
    PLACE['R%d' % (14 + k)] = (x + 2.05, AFE_YB + ROW['r100'], 90, 'F')
    PLACE['C%d' % (27 + k)] = (x, AFE_YB + ROW['c47'], 0, 'F')
    PLACE['D%d' % (7 + k)] = (x + 0.1375, 9.6, 0, 'F')  # TVS input aligned with C27-C30
# VBIAS divider to the right of the AFE. R12 bridges the two buses.
PLACE.update({
    'R12': (55.55, 15.8, 90, 'F'),        # pad 1 (+3V3) bottom (16.625), pad 2 (VBIAS) top (14.975)
    'R13': (55.15, 11.5, 90, 'F'),        # VBIAS bottom, GND top
    'C19': (53.55, 11.05, 90, 'F'),       # VBIAS bottom, GND top
})
# test pads on the bottom side B.Cu (F.Cu-up layout, pogo-pin access)
TPY = 37.0
PLACE.update({
    'TP1': (19.5, 9.5, 0, 'B'), 'TP2': (17.5, 11.7, 0, 'B'), 'TP4': (54.75, 18.2, 0, 'B'),
    'TP8': (30.9 + DX_HOST, 9.8, 0, 'B'),
    'TP7': (12.0, TPY, 0, 'B'), 'TP6': (14.5, TPY, 0, 'B'), 'TP5': (17.0, TPY, 0, 'B'), 'TP3': (19.5, TPY, 0, 'B'),
})
# 12 tactile macro keys (top 4 K1..K4 + left diamond K5..K8 + right diamond K9..K12), plus MODE (SW2).
KEY_CX = CX
KX = [round(KEY_CX + (c - 1.5) * 15.0, 3) for c in range(4)]
TOP4_Y = 37.5
DIA_R = 8.5
DIA_Y = 54.0
DIA_LX, DIA_RX = KEY_CX - 18.0, KEY_CX + 18.0
for _c in range(4):
    PLACE['K%d' % (_c + 1)] = (KX[_c], TOP4_Y, 0, 'F')
for _i, (_dx, _dy) in enumerate(((0.0, -DIA_R), (DIA_R, 0.0), (0.0, DIA_R), (-DIA_R, 0.0))):
    PLACE['K%d' % (5 + _i)] = (round(DIA_LX + _dx, 3), round(DIA_Y + _dy, 3), 0, 'F')
    PLACE['K%d' % (9 + _i)] = (round(DIA_RX + _dx, 3), round(DIA_Y + _dy, 3), 0, 'F')
PLACE['SW2'] = (54.0, 5.7, 0, 'F')         # MODE beside J1, far from the play area


# ------------------------------------------------------------------ hand routes
# Fixed (locked) copper drawn before autorouting, round the MCU where the USB pair, the core regulator and
# the supply pins share the pin rows. Coordinates are board-local mm; ('U3', '47') means "centre of that
# pad". Geometry and clearances are checked by DRC.
def P_(ref, num):
    return ('pad', ref, num)


USBW = 0.2
PREROUTE = [
    # net, layer, width, points
    # D+ : J2 B6 (outer) straight down, J2 A6 (inner) joins it below the A7 pad; through U1 6->1
    ('/UDP', 'F', USBW, [P_('J2', 'B6'), (UX - 0.75, 9.2), (UX - 0.95, 9.4), P_('U1', '6')]),
    ('/UDP', 'F', USBW, [P_('J2', 'A6'), (UX + 0.25, 8.05), (UX - 0.75, 9.05)]),
    ('/UDP', 'F', USBW, [P_('U1', '6'), P_('U1', '1')]),
    # D- : J2 A7 (inner) bridges to B7 on the bottom layer under the connector body
    ('/UDM', 'F', USBW, [P_('J2', 'A7'), (UX - 0.25, 5.75)]),
    ('/UDM', 'B', USBW, [(UX - 0.25, 5.75), (UX + 0.75, 5.75)]),
    ('/UDM', 'F', USBW, [(UX + 0.75, 5.75), P_('J2', 'B7')]),
    ('/UDM', 'F', USBW, [P_('J2', 'B7'), (UX + 0.75, 9.2), (UX + 0.95, 9.4), P_('U1', '4')]),
    ('/UDM', 'F', USBW, [P_('U1', '4'), P_('U1', '3')]),
    # VBUS: both receptacle VBUS pad groups and the ESD reference pin drop to the bottom layer
    ('/VBUS', 'F', 0.3, [P_('U1', '5'), (UX, 9.1)]),
    ('/VBUS', 'F', 0.4, [P_('J2', 'A9'), (UX - 2.45, 8.5)]),
    ('/VBUS', 'F', 0.4, [P_('J2', 'A4'), (UX + 2.45, 8.5)]),
    # CC2 from J2 B5 to R2
    ('/CC2', 'F', 0.2, [P_('J2', 'B5'), (UX - 1.75, 8.6), (19.425, 9.375), P_('R2', '1')]),
]
PREVIAS = [
    ('/UDM', UX - 0.25, 5.75), ('/UDM', UX + 0.75, 5.75),
    ('/VBUS', UX, 9.1), ('/VBUS', UX - 2.45, 8.5), ('/VBUS', UX + 2.45, 8.5),
]
# MCU exposed pad: five ground vias in a cross, in the gaps between the four paste windows (none under the
# paste, where they would draw solder off the pad)
for dx, dy in ((0, 0), (-1.13, 0), (1.13, 0), (0, -1.13), (0, 1.13)):
    PREVIAS.append(('/GND', RP[0] + dx, RP[1] + dy))


def _route(net, width, *pts, layer='F', chamfer=None):
    """Hand route through pads / points; right-angle corners are cut at 45 degrees (see _chamfer)."""
    PREROUTE.append((net, layer, width, list(pts)) + (() if chamfer is None else (chamfer,)))


def _gnd_via(x, y, pad=None, width=0.3):
    """GND via at (x, y), joined to a top-side ground pad if one is given."""
    PREVIAS.append(('/GND', x, y))
    if pad:
        _route('/GND', width, P_(*pad), (x, y))


def _sw_pad(ref, side, num):
    """Centre of one of the four pads of a TS-1187A tact switch (pads 1 top, 2 bottom; side L/R)."""
    x, y = PLACE[ref][:2]
    return (x + (3.0 if side == 'R' else -3.0), y + (-1.875 if num == '1' else 1.875))


# --- USB from the ESD part to the series resistors. D+ leaves U1 to the left above everything; D- runs
# below U1's ground via and above the inductor. Then both come down to pins 52 / 51 on the 45-degree lines
# of the Raspberry Pi Minimal board (D+ y = x - 4.4, D- y = x - 4.85 relative to the MCU centre).
_route('/UDP', USBW, P_('U1', '1'), (21.0, 12.4), (18.4, 12.4), (17.9, 12.9), P_('R3', '1'), chamfer=0)
_gnd_via(21.95, 13.5, ('U1', '2'))
# Keep the ESD return by J2, outside the SMPS loop. Two independent escapes from U1.2.
_gnd_via(UX, 11.30, ('U1', '2'))
_route('/GND', 0.5, (UX, 11.30), (26.70, 11.30), layer='B', chamfer=0)
PREVIAS.append(('/GND', 26.70, 11.30))
_route('/GND', 0.5, (26.70, 11.30), (26.70, 7.3), (26.27, 6.87), chamfer=0)
_route('/GND', 0.3, P_('R1', '2'), (26.70, 9.60), chamfer=0)
_route('/CC1', 0.2, P_('J2', 'A5'), (UX + 1.25, 8.62), (24.18, 9.60), P_('R1', '1'), chamfer=0)
_route('/UDM', USBW, P_('U1', '3'), (22.9, 13.79), (22.6, 14.09), (20.1, 14.09), (19.78, 13.775), P_('R4', '1'), chamfer=0)
_route('/USB_DP', 0.15, P_('R3', '2'), (17.9, 15.9), RL(0.4, -4.0), P_('U3', '52'), chamfer=0)
_route('/USB_DM', 0.15, P_('R4', '2'), (19.4, 16.95), RL(0.775, -4.075), P_('U3', '51'), chamfer=0)

# --- core regulator (RP2350 datasheet 6.3.8; Raspberry Pi Minimal board). The copper is completed by the
# zones REG_ZONES (added in the finish stage); these tracks make the same connections for the router.
_route('/+3V3', 0.2, P_('U3', '49'), (21.55, 18.25), P_('C10', '1'), chamfer=0)                 # VREG_VIN - CIN
_route('/DVDD', 0.15, P_('U3', '50'), RL(1.175, -4.125), RL(0.925, -4.375), RL(0.925, -5.3), P_('C11', '1'),
       chamfer=0)                                                                                 # VREG_FB from COUT
_route('/DVDD', 0.25, P_('L1', '1'), (21.4, 16.45), P_('C11', '1'), chamfer=0)                  # L1 - COUT
_route('/VREG_LX', 0.2, P_('U3', '48'), RL(2.0, -6.05), RL(2.5, -6.55), P_('L1', '2'), chamfer=0)   # between the
_route('/GND', 0.2, P_('U3', '47'), RL(2.4, -4.1), P_('C10', '2'), chamfer=0)                   # capacitor pads
_route('/GND', 0.25, P_('C10', '2'), P_('C11', '2'), chamfer=0)
_gnd_via(*RL(3.1, -4.8), ('C10', '2'))      # the regulator's ground meets the plane only at these two vias
_gnd_via(*RL(3.1, -5.6), ('C11', '2'))   # 0.8 mm apart: JLC hole-to-hole 0.5 mm
_route('/VREG_AVDD', 0.15, P_('U3', '46'), RL(2.8, -3.6), RL(3.64, -4.44), RL(3.64, -4.97), P_('C26', '1'),
       chamfer=0)
_route('/VREG_AVDD', 0.2, P_('C26', '1'), P_('R23', '2'), chamfer=0)
_route('/GND', 0.25, P_('C26', '2'), P_('C8', '2'), chamfer=0)
_route('/GND', 0.4, P_('C26', '2'), RL(4.2, -4.2), RL(3.85, -3.85), chamfer=0)                 # CFILT's own via
PREVIAS.append(('/GND',) + RL(3.85, -3.85))
_route('/GND', 0.3, RL(3.85, -3.85), RL(1.13, 0), layer='B', chamfer=0)
_route('/GND', 0.3, RL(3.1, -4.8), RL(3.85, -3.85), layer='B')
_route('/GND', 0.25, (21.95, 13.5), (21.95, 16.4), RL(3.1, -4.8), layer='B', chamfer=0)
# regulator copper (F.Cu, Raspberry Pi Minimal board shapes relative to the MCU centre): net, priority,
# minimum width, outline. The main top ground pour leaves this area out (REG_KEEPOUT), so the regulator's
# ground (PGND, CIN, COUT) reaches the bottom plane only through its two vias.
REG_ZONES = [
    ('/+3V3', 7, 0.15, [(1.5, -2.7), (1.5, -4.05), (1.25, -4.3), (1.25, -4.85), (1.7, -4.85), (1.7, -2.7)]),
    ('/GND', 4, 0.15, [(2.3, -3.15), (2.3, -4.85), (2.45, -4.85), (2.45, -5.3), (2.3, -5.3), (2.3, -5.8),
                       (3.1, -5.8), (3.4, -5.5), (3.4, -4.75), (2.5, -3.85), (2.5, -3.15)]),
    ('/VREG_LX', 5, 0.15, [(1.9, -3.15), (1.9, -3.95), (1.85, -4.0), (1.85, -6.15), (2.35, -6.65), (2.35, -8.05),
                           (3.05, -8.05), (3.05, -6.35), (2.75, -6.05), (2.3, -6.05), (2.15, -5.9), (2.15, -4.0),
                           (2.1, -3.95), (2.1, -3.15)]),
    ('/DVDD', 6, 0.15, [(1.65, -5.3), (1.65, -8.05), (0.95, -8.05), (0.95, -6.2), (1.25, -5.9), (1.25, -5.75),
                        (1.05, -5.75), (0.7, -6.1), (0.5, -6.1), (0.2, -5.8), (0.2, -5.2), (0.5, -4.9), (1.0, -4.9),
                        (1.0, -5.1), (1.55, -5.1), (1.55, -5.3)]),
]
REG_KEEPOUT = [RL(0.15, -8.15), RL(4.65, -8.15), RL(4.65, -3.05), RL(0.15, -3.05)]

# --- under the MCU: DVDD (1.1 V core) joins pins 50, 6, 23 and 39 in the gap between the pad ring and the
# exposed pad (0.4 mm from both); VREG_VIN (pin 49) takes +3V3 from IOVDD pin 45 along the inside of the
# top pin row, so the regulator input needs no via. The DVDD ring stays open at the top right for it.
_DR = 2.25
_route('/DVDD', 0.25, P_('U3', '50'), RL(1.2, -_DR), RL(-_DR, -_DR), RL(-_DR, _DR), RL(_DR, _DR), RL(_DR, -0.4),
       P_('U3', '39'), chamfer=[0.3, 0.35, 0.35, 0.35, 0.3])
_route('/DVDD', 0.25, P_('U3', '6'), RL(-_DR, -0.8))
_route('/DVDD', 0.25, P_('U3', '23'), RL(0.0, _DR))
_route('/+3V3', 0.15, P_('U3', '49'), RL(1.6, -2.95), RL(1.75, -2.8), P_('U3', '45'), chamfer=0)

# --- top side: pins 53/54 (+3V3) up the 45-degree line below D+ to C18 / C9, on to
# the BOOT pull-up R8 above the QSPI_SS line, and by a bottom-layer jumper to C2 and to the left column
_route('/+3V3', 0.15, P_('U3', '53'), RL(0.0, -3.9), RL(-0.4, -4.3), chamfer=0)
_route('/+3V3', 0.15, P_('U3', '54'), RL(-0.4, -4.3), RL(-2.1, -6.0), (16.7, 16.4), P_('C18', '1'), chamfer=0)
_route('/+3V3', 0.25, P_('C18', '1'), P_('C9', '1'))
_route('/+3V3', 0.25, P_('C18', '1'), (16.7, 16.4))
_route('/GND', 0.25, P_('C18', '2'), P_('C9', '2'))
_gnd_via(16.2, 13.85, ('C18', '2'))
_route('/+3V3', 0.25, P_('C9', '1'), (14.5, 14.43), (14.5, 11.775), P_('R8', '1'), chamfer=0)
# QSPI_SS: keep R8 and the isolated BOOT branch together.
_route('/QSPI_SS', 0.2, P_('U3', '60'), RL(-2.8, -4.0), (12.725, 13.925),
       P_('R9', '1'), chamfer=0)
_route('/QSPI_SS', 0.2, P_('R9', '1'), (12.725, 11.65), (11.275, 11.65), P_('R8', '2'))
_route('/BOOT_SW', 0.2, P_('R9', '2'), (11.075, 15.9), _sw_pad('SW1', 'R', '1'))
# +3V3 from C9/C18 to C3 and C4 on the left, and to the MCU's right side.
_route('/+3V3', 0.3, (24.7, 10.55), (24.5, 10.35), (18.85, 10.35),
       PLACE['TP2'][:2], (17.1, 11.7), (17.0, 11.8), (17.0, 16.1), (16.7, 16.4), (15.6, 17.5), (15.6, 18.65),
       (12.5, 18.65), (12.5, 22.8), (11.7, 23.6), (11.7, 23.80), layer='B')
PREVIAS.append(('/+3V3', 24.7, 10.55))
_route('/+3V3', 0.3, (24.7, 10.55), (24.7, 14.15), (24.75, 14.2), chamfer=0)
PREVIAS += [('/+3V3', 16.7, 16.4), ('/+3V3', 15.6, 18.65), ('/+3V3', 11.7, 23.80),
            ('/+3V3', 18.55, 27.78)]
# --- 3.3 V regulator + upstream eFuse in the top-left corner: VBUS -> R22 -> C1 -> U6 -> C33 -> U2 -> C2 -> R8,
# plus a bottom-layer feeder across y = 2.0 (above J1) to the USB-A host port's C31
_route('/VBUS', 0.5, (UX - 2.45, 8.5), (16.7325, 8.5), P_('R22', '1'), chamfer=0)
_route('/VBUS', 0.4, (UX - 2.45, 8.5), P_('TP1', '1'), layer='B')
_route('/VBUS', 0.4, (UX - 2.45, 8.5), (UX, 9.1), (UX + 2.45, 8.5), layer='B', chamfer=0)
_route('/VBUS', 0.5, (UX + 2.45, 8.5), (28.0, 8.5), (31.0, 5.5), (31.0, 2.0), (58.3, 2.0), (58.3, 6.1),
       layer='B')
PREVIAS.append(('/VBUS', 58.3, 6.1))
_route('/VBUS_F', 0.5, P_('C1', '1'), P_('R22', '2'), chamfer=0)
_gnd_via(9.50, 7.60, ('C1', '2'))
_route('/VBUS_F', 0.4, P_('R22', '2'), (14.0075, 8.65), chamfer=0)
PREVIAS += [('/VBUS_F', 14.0075, 8.65), ('/VBUS_F', 15.15, 3.80)]
_route('/VBUS_F', 0.4, (14.0075, 8.65), (15.15, 7.5075), (15.15, 3.80), layer='B', chamfer=0)
_route('/VBUS_F', 0.35, (15.15, 3.80), P_('U6', '6'), chamfer=0)
_route('/VBUS_F', 0.35, (15.15, 3.80), P_('R32', '1'), chamfer=0)
_route('/VBUS_EN', 0.2, P_('U6', '4'), P_('R32', '2'), chamfer=0)
_route('/GND', 0.25, P_('U6', '5'), P_('U6', '7'), chamfer=0)
PREVIAS.append(('/GND', 13.68, 5.25))
_route('/VBUS_SW', 0.25, P_('U6', '1'), (12.7925, 3.89), (13.50, 3.89), (13.50, 2.83), P_('U2', '1'), chamfer=0.3)
_route('/VBUS_SW', 0.25, (13.50, 2.83), (13.50, 0.93), P_('U2', '3'), chamfer=0.4)
_route('/VBUS_SW', 0.25, (13.50, 2.85), P_('C33', '1'), chamfer=0)
_gnd_via(11.15, 1.88, ('U2', '2'))
_route('/GND', 0.25, P_('C33', '2'), P_('R33', '2'), chamfer=0)
_gnd_via(16.25, 1.90, ('C33', '2'))
_route('/VBUS_ILIM', 0.2, P_('U6', '2'), (12.20, 5.25), (12.00, 5.45), (12.00, 6.25), chamfer=0)
PREVIAS += [('/VBUS_ILIM', 12.00, 6.25), ('/VBUS_ILIM', 14.225, 1.85)]
_route('/VBUS_ILIM', 0.2, (12.00, 6.25), (12.00, 4.075), (14.225, 1.85), layer='B', chamfer=0)
_route('/VBUS_ILIM', 0.2, (14.225, 1.85), P_('R33', '1'), chamfer=0)
_route('/+3V3', 0.4, P_('U2', '5'), (9.725, 3.3575), P_('C2', '1'), (8.8, 5.675), (8.8, 8.7), (12.925, 8.7), P_('R8', '1'), chamfer=0.5)
_gnd_via(11.275, 5.75, ('C2', '2'))
# --- left side: pin 1 -> C3, pin 6 (DVDD, y=21.6) -> C12, pin 11 (+3V3, y=23.6) / C4, pin 20 / C5;
# MODE runs up to SW2; reverse-mount LEDs D1/D2 sit between USB-C and J1
_route('/+3V3', 0.2, P_('U3', '1'), (15.6, 19.2), (15.6, 18.65), (15.6, 17.8), P_('C3', '1'), chamfer=0.16)
_gnd_via(14.32, 16.85, ('C3', '2'))
_route('/DVDD', 0.15, P_('U3', '6'), (12.8, 21.6), (12.55, 21.35), P_('C12', '1'), chamfer=0)
_gnd_via(10.05, 19.93)
_route('/GND', 0.25, P_('C12', '2'), (10.05, 20.48), (10.05, 19.93), chamfer=0)
_route('/+3V3', 0.15, P_('U3', '20'), (18.8, 27.53), (18.55, 27.78), P_('C5', '1'), chamfer=0)
_route('/+3V3', 0.15, P_('U3', '11'), (11.9, 23.6), (11.7, 23.80), chamfer=0)
_route('/+3V3', 0.2, P_('C4', '1'), (11.5, 24.3), (11.7, 24.1), (11.7, 23.80), chamfer=0)
_gnd_via(8.3, 24.3, ('C4', '2'))
_gnd_via(15.97, 27.85, ('C5', '2'))
# Escapes for MODE_BTN (pin 2 -> SW2), LED_PC (pin 3), LED_SW (pin 4), BOARD_ID (pin 5 -> R30),
# KEY4..7 (pins 12..15), and KEY8..11 (pins 16..19)
_route('/MODE_BTN', 0.2, P_('U3', '2'), (15.2, 20.0), (14.8, 19.6), chamfer=0)
_route('/LED_PC', 0.15, P_('U3', '3'), (14.8, 20.4), (14.5, 20.2), chamfer=0)
PREVIAS.append(('/LED_PC', 14.5, 20.2))
_route('/LED_SW', 0.15, P_('U3', '4'), (13.8, 20.8), (13.5, 20.55), chamfer=0)
PREVIAS.append(('/LED_SW', 13.5, 20.55))
_route('/BOARD_ID', 0.15, P_('U3', '5'), (13.2, 21.2), (12.6, 20.6), (11.5, 20.6), (11.1, 20.2), chamfer=0)
PREVIAS += [('/BOARD_ID', 11.1, 20.2), ('/BOARD_ID', 12.05, 15.975)]
_route('/BOARD_ID', 0.2, (11.1, 20.2), (11.1, 16.925), (12.05, 15.975), layer='B', chamfer=0)
_route('/BOARD_ID', 0.2, (12.05, 15.975), P_('R30', '1'))
_route('/GND', 0.25, P_('R30', '2'), P_('C3', '2'))
for _net, _pin, _pts in (
    ('/KEY0', '7',  [(10.5, 22.0), (10.3, 21.7), (8.8, 21.7)]),
    ('/KEY1', '8',  [(10.5, 22.4), (10.3, 22.35), (7.5, 22.35)]),
    ('/KEY2', '9',  [(10.0, 22.8), (9.6, 23.2), (8.8, 23.2)]),
    ('/KEY3', '10', [(11.1, 23.2), (10.7, 23.35)]),
    ('/KEY4', '12', [(13.0, 24.0), (12.6, 24.20)]),
    ('/KEY5', '13', [(14.0, 24.4), (13.5, 24.85)]),
    ('/KEY6', '14', [(15.0, 24.8), (14.5, 25.25)]),
    ('/KEY7', '15', [(16.0, 25.2), (15.6, 25.60)]),
    ('/KEY8', '16', [(17.2, 26.28), (13.6, 26.28)]),
    ('/KEY9', '17', [(17.6, 26.59), (14.5, 26.59), (13.43, 27.48)]),
    ('/KEY10', '18', [(18.0, 26.90), (15.23, 26.90), (14.30, 27.83)]),
    ('/KEY11', '19', [(18.4, 27.22), (15.72, 27.22), (15.14, 27.80)]),
):
    _ch = ([0.20] if len(_pts) == 2 else [0.20, 0]) if _net in ('/KEY8', '/KEY9', '/KEY10', '/KEY11') else 0
    _route(_net, 0.15, P_('U3', _pin), *_pts, chamfer=_ch)
    PREVIAS.append((_net,) + _pts[-1])
_route('/LED_SW_A', 0.2, P_('R11', '2'), P_('D2', '2'))
_route('/LED_PC_A', 0.2, P_('R10', '2'), P_('D1', '2'))
_gnd_via(28.2, 10.5, ('D1', '1'))
_gnd_via(32.8, 10.5, ('D2', '1'))
for sw in ('SW1', 'SW3'):
    p = _sw_pad(sw, 'L', '2')
    _gnd_via(p[0] - 1.0, p[1])
    _route('/GND', 0.3, p, (p[0] - 1.0, p[1]))
# --- bottom edge: XIN/XOUT to the crystal on the left (exact +1.4 mm from original), DVDD pin 23 to C25/C24
_route('/XIN', 0.2, P_('U3', '21'), (19.2, 28.45), (15.75, 28.45), P_('Y1', '1'), chamfer=[0.3, 0.5])
_route('/XIN', 0.2, P_('Y1', '1'), P_('C16', '1'))
_route('/XOUT', 0.2, P_('U3', '22'), (19.6, 28.8), P_('R7', '1'), chamfer=0)
_route('/XTAL_O', 0.2, P_('R7', '2'), (18.9, 31.15), (18.4, 31.65), P_('Y1', '3'), chamfer=0)
_route('/XTAL_O', 0.2, (18.9, 31.15), P_('C17', '1'))
_route('/GND', 0.2, P_('Y1', '4'), P_('Y1', '2'))
_gnd_via(15.75, 33.0, ('Y1', '2'))
_gnd_via(12.5, 29.45, ('C16', '2'))
_gnd_via(17.95, 33.15, ('C17', '2'))
_route('/DVDD', 0.2, P_('U3', '23'), P_('C25', '1'))
_route('/DVDD', 0.2, (20.0, 29.0), (20.5, 29.5), P_('C24', '1'), chamfer=0)
_route('/GND', 0.25, P_('C25', '2'), (20.49, 31.25), P_('C24', '2'), chamfer=0)
PREVIAS.append(('/GND', 20.49, 31.25))
SWD_Y = (33.7, 34.3, 34.9)     # SWCLK, SWDIO, RUN back to the left (B.Cu to TP5/TP6/TP7)
_route('/SWCLK', 0.15, P_('U3', '24'), (20.4, 26.6), (21.55, 27.75), (21.55, SWD_Y[0]), (17.0, SWD_Y[0]),
       chamfer=[None, None, 0.5])
_route('/SWDIO', 0.15, P_('U3', '25'), (20.8, 26.45), (21.9, 27.55), (21.9, SWD_Y[1]), (15.2, SWD_Y[1]),
       chamfer=[None, None, 0.5])
_route('/RUN', 0.15, P_('U3', '26'), (21.2, 26.35), (22.25, 27.4), (22.25, SWD_Y[2]), (12.0, SWD_Y[2]),
       (1.78, 34.9), (1.78, 9.525), _sw_pad('SW3', 'L', '1'), chamfer=[0, 0, 0.5, 0, 0.8, 0.6])
_route('/RUN', 0.15, (22.25, PLACE['R6'][1] + 0.825), P_('R6', '2'))
for net, vx, vy, tp in (('/SWCLK', 17.0, SWD_Y[0], 'TP5'), ('/SWDIO', 15.2, SWD_Y[1], 'TP6'),
                        ('/RUN', 11.4, SWD_Y[2], 'TP7')):
    PREVIAS.append((net, vx, vy))
    _route(net, 0.25, (vx, vy), P_(tp, '1'), layer='B')
_gnd_via(21.1, TPY)
_route('/GND', 0.25, (21.1, TPY), P_('TP3', '1'), layer='B')
# --- right side: DVDD pin 39 -> C13, +3V3 pin 38 -> C7, pin 30 -> C6 / R6, plus B.Cu +3V3 jumper from (24.75, 14.2) to AFE and pin 20
_route('/+3V3', 0.3, (24.4, 19.2), (24.4, 23.2), (24.0, 23.6), (24.0, 26.0), (24.5, 26.5),
       (23.4, 27.60), (18.73, 27.60), (18.55, 27.78), layer='B', chamfer=0)
PREVIAS += [('/+3V3', 24.75, 14.2), ('/+3V3', 24.4, 19.2), ('/+3V3', 24.4, 23.2), ('/+3V3', 24.5, 26.5)]
_route('/+3V3', 0.25, (24.75, 14.2), P_('R23', '1'))
# Route this supply leg on top to open the QFN ground plane to the right.
_route('/+3V3', 0.3, (24.75, 14.2), (25.85, 15.30), (25.85, 16.55), chamfer=0)
PREVIAS.append(('/+3V3', 25.85, 16.55))
_route('/+3V3', 0.3, (25.85, 16.55), (24.65, 17.75), (24.65, 18.95), (24.4, 19.2), layer='B', chamfer=0)
_route('/DVDD', 0.2, P_('U3', '39'), (24.6, 22.0), (24.85, 22.25), P_('C13', '1'), chamfer=0)
_route('/+3V3', 0.2, P_('U3', '38'), (24.1, 22.4), (24.4, 22.7), (24.4, 23.2), P_('C7', '1'), chamfer=0)
PREVIAS.append(('/GND', 27.0, 22.75))
_route('/GND', 0.25, P_('C13', '2'), (26.5, 22.25), (27.0, 22.75), chamfer=0)
_route('/GND', 0.25, P_('C7', '2'), (26.45, 23.3), (27.0, 22.75), chamfer=0)
_route('/+3V3', 0.25, P_('U3', '30'), (22.8, 26.35), (22.95, 26.5), (24.5, 26.5), chamfer=0)
_route('/+3V3', 0.25, (24.5, 26.5), (24.5, 30.65), (24.275, 30.875), P_('R6', '1'), chamfer=0)
_gnd_via(23.7, 28.4, ('C6', '2'))
# pin 45 (+3V3) -> C8 -> R5 (AVDD filter); pin 44 (AVDD) along y = 20.0 to R5, C15, C14 above it
_route('/+3V3', 0.2, P_('U3', '45'), (24.0, 19.6), (24.4, 19.2), chamfer=0)
_route('/+3V3', 0.25, (24.4, 19.2), P_('C8', '1'), P_('R5', '1'), chamfer=0)
_gnd_via(27.2, 18.12, ('C8', '2'))
_route('/AVDD', 0.25, P_('U3', '44'), (27.26, 20.0), (28.3, 20.0), (29.35, 20.0), P_('C14', '1'), chamfer=0.3)
_route('/AVDD', 0.25, (27.26, 20.0), P_('R5', '2'))
_route('/AVDD', 0.25, (28.3, 20.0), P_('C15', '1'))
_route('/GND', 0.25, P_('C15', '2'), P_('C14', '2'), (30.05, 18.37), chamfer=0)
PREVIAS.append(('/GND', 30.05, 18.37))
# --- USB-A host port (shifted right by DX_HOST). Nested non-crossing L-bends on B.Cu:
# Route the data pair below the AIN bus and away from the sensor traces.
# FAULT and EN stay on B.Cu to U4 above the port.
_HV = {'/HOST_EN': (25.05, 25.65), '/HOST_FAULT': (25.8, 25.25), '/HOST_DM': (26.55, 24.85),
       '/HOST_DP': (27.3, 24.45)}
for net, pin in (('/HOST_DP', '34'), ('/HOST_DM', '33'), ('/HOST_FAULT', '32'), ('/HOST_EN', '31')):
    vx, vy = _HV[net]
    yp = RP[1] + (38 - int(pin)) * 0.4
    _route(net, 0.2, P_('U3', pin), (vx - 0.45, yp), (vx, vy), chamfer=0)
    PREVIAS.append((net, vx, vy))
_DPV = (56, 9.95)
_DMV = (56.775, 12.9)
_HFLV = (31.75 + DX_HOST, 2.55)
_HENV = (28.0 + DX_HOST, 3.0)
_route('/HOST_DP', 0.2, _HV['/HOST_DP'], (27.3, 27.3), (56, 27.3), _DPV, layer='B')
_route('/HOST_DM', 0.2, _HV['/HOST_DM'], (26.55, 27.7), (56.775, 27.7), _DMV, layer='B')
_route('/HOST_FAULT', 0.2, _HV['/HOST_FAULT'], (25.8, 28.1), (59.5, 28.1), (59.5, 1.8), (64.25, 1.8),
       _HFLV, layer='B')
_route('/HOST_EN', 0.2, _HV['/HOST_EN'], (25.05, 28.5), (60.1, 28.5), (60.1, 3.4), _HENV, layer='B')
PREVIAS += [('/HOST_EN',) + _HENV, ('/HOST_FAULT',) + _HFLV, ('/HOST_DM',) + _DMV, ('/HOST_DP',) + _DPV]
_route('/HOST_EN', 0.2, _HENV, (28.15 + DX_HOST, 3.15), P_('U4', '4'), chamfer=0)
_route('/HOST_FAULT', 0.2, _HFLV, (31.15 + DX_HOST, 3.15), P_('U4', '3'), chamfer=0)
_route('/HOST_DM', 0.2, _DMV, (56.775, 13.59), P_('R29', '1'), chamfer=0.3)
_route('/HOST_DP', 0.2, _DPV, (28.41 + DX_HOST, 9.95), P_('R28', '1'), chamfer=0.4)
_route('/HOST_DP', 0.2, P_('R26', '2'), (29.1 + DX_HOST, 8.075), (28.41 + DX_HOST, 8.75), P_('R28', '1'), chamfer=0)
_route('/GND', 0.25, P_('R28', '2'), (27.39 + DX_HOST, 7.9), (28.3 + DX_HOST, 7.9), P_('C31', '2'), chamfer=0.2)
_route('/HOST_DM', 0.2, P_('R27', '2'), _DMV)
_route('/HOST_DP_C', USBW, P_('R26', '1'), P_('U5', '1'), P_('U5', '6'), (29.8 + DX_HOST, J3Y - 5.0),
       (30.3 + DX_HOST, J3Y - 4.5), P_('J3', '3'), chamfer=0)
_route('/HOST_DM_C', USBW, P_('R27', '1'), P_('U5', '3'), P_('U5', '4'), (27.9 + DX_HOST, J3Y - 3.0),
       (28.4 + DX_HOST, J3Y - 2.5), P_('J3', '2'), chamfer=0)
_route('/VBUS', 0.3, (58.3, 6.1), P_('C31', '1'), (29.113 + DX_HOST, 5.1), P_('U4', '6'), chamfer=0)
_route('/VBUS', 0.4, (58.3, 6.1), (59.075, 5.325), P_('R31', '1'), chamfer=0)
_route('/RC_IN', 0.35, P_('R31', '2'), (59.075, 2.50), (60.055, 1.52), P_('C34', '1'), chamfer=0)
_gnd_via(57.2, 1.0, ('C34', '2'))
_route('/HOST_VBUS', 0.3, P_('U4', '1'), (30.887 + DX_HOST, 5.2))
_route('/HOST_VBUS', 0.5, (30.887 + DX_HOST, 5.2), P_('C32', '1'), (30.3 + DX_HOST, 6.9), chamfer=0)
PREVIAS.append(('/HOST_VBUS', 30.3 + DX_HOST, 6.9))
_VP = U5Y + 2.45
_route('/HOST_VBUS', 0.5, (30.3 + DX_HOST, 6.9), (30.9 + DX_HOST, 7.5), PLACE['TP8'][:2],
       (30.9 + DX_HOST, _VP), (30.9 + DX_HOST, J3Y), P_('J3', '1'), layer='B', chamfer=0.5)
_route('/HOST_VBUS', 0.4, P_('U5', '5'), (28.85 + DX_HOST, _VP))
PREVIAS.append(('/HOST_VBUS', 28.85 + DX_HOST, _VP))
_route('/HOST_VBUS', 0.4, (28.85 + DX_HOST, _VP), (30.9 + DX_HOST, _VP), layer='B')
_route('/HOST_EN', 0.2, P_('U4', '4'), P_('R25', '1'))
_route('/HOST_ILIM', 0.2, P_('U4', '2'), P_('R24', '1'))
PREVIAS.append(('/GND', 30.0 + DX_HOST, 3.8))
_route('/GND', 0.25, P_('U4', '5'), P_('U4', '7'))
_gnd_via(30.0 + DX_HOST, 2.55, ('U4', '7'))
_gnd_via(34.4 + DX_HOST, 7.6, ('C32', '2'))
_gnd_via(28.85 + DX_HOST, U5Y, ('U5', '2'))
# --- analog front end (CH3..CH0 left-to-right on F.Cu, signal from J1 to the ADC) ---
_YV, _YP = AFE_YB - 0.155, AFE_YB + 0.155
for k in range(4):
    x = AFE_X[k]
    ain = '/AIN%d' % k
    ybus = 23.6 + 0.4 * (3 - k)
    xturn = 28.8 + 0.4 * k          # clear of _HV at 27.3: AIN0 turns at 28.8 to 24.8, AIN3 at 30.0 to 23.6
    ypin = 21.6 - 0.4 * k
    _route(ain, 0.2, P_('U3', str(40 + k)), (xturn, ypin), (xturn, ybus), (x, ybus),
           (x, AFE_YB + ROW['cap']), P_('R%d' % (18 + k), '2'), chamfer=[0.4, 0.4, 0.4, 0.4])
    _route(ain, 0.2, (x, AFE_YB + ROW['cap']), P_('C%d' % (20 + k), '1'))
    _route(ain, 0.2, (x, AFE_YB + ROW['diode'] + 0.9375), P_('D%d' % (3 + k), '3'))
    _gnd_via(x + 3.4, AFE_YB + ROW['cap'], ('C%d' % (20 + k), '2'))
    _gnd_via(x + 2.8, 17.78, ('D%d' % (3 + k), '1'))
    _route('/+3V3', 0.15, P_('D%d' % (3 + k), '2'), (x + 1.02, 18.05), (x + 1.02, _YP), chamfer=0)
    _route('/SEN%d' % k, 0.2, P_('R%d' % (18 + k), '1'), (x, 13.5875), P_('R%d' % (14 + k), '2'), chamfer=0)
    _route('/SEN%d' % k, 0.2, (x, 13.5875), (x - 0.9125, 12.675), P_('C%d' % (27 + k), '1'), chamfer=0)
    if k < 3:
        _route('/VBIAS', 0.15, (x + 2.05, _YV), P_('R%d' % (14 + k), '1'))
    _gnd_via(x + 1.98, 10.30, ('D%d' % (7 + k), '2'))
    _route('/GND', 0.35, P_('D%d' % (7 + k), '2'), P_('C%d' % (27 + k), '2'))
# VBIAS and +3V3 buses across all 4 AFE columns -> divider without crossing
_route('/VBIAS', 0.15, P_('R17', '1'), *[(AFE_X[k] + 2.05, _YV) for k in (3, 2, 1, 0)], (53.25, _YV), (53.75, 15.395),
       P_('C19', '1'), chamfer=0.2)
_route('/+3V3', 0.15, *[(AFE_X[k] + 1.02, _YP) for k in (3, 2, 1, 0)], (55.55, _YP), P_('R12', '1'), chamfer=0.2)
PREVIAS.append(('/+3V3', 36.5, _YP))
_route('/+3V3', 0.25, (24.75, 14.2), (36.5, 14.2), (36.5, _YP), layer='B', chamfer=0.45)
_route('/+3V3', 0.15, (36.5, _YP), (AFE_X[3] + 1.02, _YP))
# Route each J1 signal through its TVS pad before the shunt capacitor.
for k in range(4):
    _route('/SEN%d' % k, 0.25, P_('J1', str(7 - 2*k)), P_('D%d' % (7 + k), '1'),
           P_('C%d' % (27 + k), '1'), chamfer=0)
# VBIAS divider + TP4
_route('/VBIAS', 0.25, P_('C19', '1'), P_('R13', '1'), chamfer=0)
_route('/VBIAS', 0.25, P_('R13', '1'), (55.55, 12.725), P_('R12', '2'), chamfer=0)
PREVIAS.append(('/VBIAS', 53.75, 14.1))
_route('/VBIAS', 0.25, P_('C19', '1'), (53.75, 14.1))
_route('/VBIAS', 0.25, (53.75, 14.1), (54.75, 15.1), P_('TP4', '1'), layer='B', chamfer=0)
_gnd_via(55.15, 9.55, ('R13', '2'))
_gnd_via(53.55, 9.25, ('C19', '2'))
_gnd_via(50.05, 7.575)
_route('/GND', 0.3, _sw_pad('SW2', 'L', '2'), (50.05, 7.575))
for _ref in ['K%d' % i for i in range(1, 13)]:
    _p = _sw_pad(_ref, 'R', '2')
    _gnd_via(_p[0] + 1.0, _p[1])
    _route('/GND', 0.3, _p, (_p[0] + 1.0, _p[1]))


# ------------------------------------------------------------------ netlist
def read_netlist():
    with open(NETLIST, encoding='utf-8') as f:
        t = parse(f.read())
    comps = {}
    for c in find(find1(t, 'components'), 'comp'):
        ref = find1(c, 'ref')[1]
        fields = {}
        fl = find1(c, 'fields')
        for fd in find(fl, 'field') if fl else []:
            fields[find1(fd, 'name')[1]] = fd[2] if len(fd) > 2 else ''
        props = {find1(p, 'name')[1]: (find1(p, 'value') or [0, ''])[1] for p in find(c, 'property')}
        comps[ref] = dict(value=find1(c, 'value')[1], footprint=find1(c, 'footprint')[1], fields=fields,
                          props=props, uuid=find1(c, 'tstamps')[1])
    nets = {}
    for n in find(find1(t, 'nets'), 'net'):
        nets[find1(n, 'name')[1]] = [(find1(nd, 'ref')[1], find1(nd, 'pin')[1]) for nd in find(n, 'node')]
    return comps, nets


# ------------------------------------------------------------------ helpers
def add_seg(board, layer, a, b, width=0.05):
    s = pcbnew.PCB_SHAPE(board)
    s.SetShape(pcbnew.SHAPE_T_SEGMENT)
    s.SetStart(V(*a))
    s.SetEnd(V(*b))
    s.SetLayer(layer)
    s.SetWidth(MM(width))
    board.Add(s)


def add_arc(board, layer, start, mid, end, width=0.05):
    s = pcbnew.PCB_SHAPE(board)
    s.SetShape(pcbnew.SHAPE_T_ARC)
    s.SetArcGeometry(V(*start), V(*mid), V(*end))
    s.SetLayer(layer)
    s.SetWidth(MM(width))
    board.Add(s)


def outline(board):
    L = pcbnew.Edge_Cuts
    r = RC
    c = r * (1 - math.sqrt(0.5))
    a, b = XL, XR
    add_seg(board, L, (a + r, 0), (b - r, 0))
    add_seg(board, L, (b, r), (b, H - r))
    add_seg(board, L, (b - r, H), (a + r, H))
    add_seg(board, L, (a, H - r), (a, r))
    add_arc(board, L, (b - r, 0), (b - c, c), (b, r))
    add_arc(board, L, (b, H - r), (b - c, H - c), (b - r, H))
    add_arc(board, L, (a + r, H), (a + c, H - c), (a, H - r))
    add_arc(board, L, (a, r), (a + c, c), (a + r, 0))


def add_text(board, text, x, y, size=1.0, layer=pcbnew.F_SilkS, angle=0, thick=0.15, just=0):
    t = pcbnew.PCB_TEXT(board)
    t.SetText(text)
    t.SetPosition(V(x, y))
    t.SetLayer(layer)
    t.SetTextSize(pcbnew.VECTOR2I(MM(size), MM(size)))
    t.SetTextThickness(MM(thick))
    t.SetTextAngleDegrees(angle)
    if just:
        t.SetHorizJustify(pcbnew.GR_TEXT_H_ALIGN_LEFT if just < 0 else pcbnew.GR_TEXT_H_ALIGN_RIGHT)
    if layer in (pcbnew.B_SilkS, pcbnew.B_Cu):
        t.SetMirrored(True)
    board.Add(t)
    return t


def setup_rules(board):
    ds = board.GetDesignSettings()
    ds.m_MinClearance = MM(RULES['min_clearance'])
    ds.m_TrackMinWidth = MM(RULES['min_track_width'])
    ds.m_ViasMinSize = MM(RULES['min_via_diameter'])
    ds.m_MinThroughDrill = MM(RULES['min_through_hole_diameter'])
    ds.m_ViasMinAnnularWidth = MM(RULES['min_via_annular_width'])
    ds.m_CopperEdgeClearance = MM(RULES['min_copper_edge_clearance'])
    ds.m_HoleClearance = MM(RULES['min_hole_clearance'])
    ds.m_HoleToHoleMin = MM(RULES['min_hole_to_hole'])
    ds.m_MinSilkTextHeight = MM(RULES['min_text_height'])
    ds.m_MinSilkTextThickness = MM(RULES['min_text_thickness'])
    ns = ds.m_NetSettings
    for name, (tw, cl, vd, vdr, nets) in NETCLASSES.items():
        nc = ns.GetDefaultNetclass() if name == 'Default' else pcbnew.NETCLASS(name)
        nc.SetTrackWidth(MM(tw))
        nc.SetClearance(MM(cl))
        nc.SetViaDiameter(MM(vd))
        nc.SetViaDrill(MM(vdr))
        if name != 'Default':
            ns.SetNetclass(name, nc)
            for n in nets:
                ns.SetNetclassPatternAssignment(n, name)


def stage_place():
    comps, nets = read_netlist()
    missing = sorted(set(comps) - set(PLACE))
    extra = sorted(set(PLACE) - set(comps))
    if missing or extra:
        raise SystemExit('placement table mismatch: missing %s, extra %s' % (missing, extra))
    for f in (PCB, PCB[:-10] + '.kicad_prl'):
        if os.path.exists(f):
            os.remove(f)
    board = pcbnew.NewBoard(PCB)
    setup_rules(board)
    board.SetCopperLayerCount(2)
    tb = board.GetTitleBlock()
    tb.SetTitle('KTaiko - piezo taiko drum + 12-key macropad to USB HID')
    tb.SetRevision(REV)
    tb.SetDate('2026-12-13')
    tb.SetCompany('KTaiko project')
    tb.SetComment(0, 'Generated by hardware/tools/gen_layout.py')
    tb.SetComment(1, 'Licence: Apache-2.0')
    outline(board)

    netobj = {}
    for name in nets:
        ni = pcbnew.NETINFO_ITEM(board, name)
        board.Add(ni)
        netobj[name] = ni
    padnet = {(r, p): n for n, lst in nets.items() for r, p in lst}

    for ref in sorted(comps):
        c = comps[ref]
        lib, name = c['footprint'].split(':')
        fp = pcbnew.FootprintLoad(LIBDIR, name)
        if fp is None:
            raise SystemExit('footprint %s not found' % name)
        fp.SetFPID(pcbnew.LIB_ID(lib, name))
        board.Add(fp)
        fp.SetReference(ref)
        fp.SetValue(c['value'])
        for k, v in c['fields'].items():
            if k in ('Footprint',):
                continue
            fp.SetField(k, v)
            fld = fp.GetField(k)
            if k not in ('Reference', 'Value'):
                fld.SetVisible(False)
                fld.SetLayer(pcbnew.F_Fab)
        fp.SetPath(pcbnew.KIID_PATH('/' + c['uuid']))
        fp.SetSheetname(c['props'].get('Sheetname', ''))
        fp.SetSheetfile(c['props'].get('Sheetfile', ''))
        x, y, rot, side = PLACE[ref]
        fp.SetPosition(V(x, y))
        fp.SetOrientationDegrees(rot)
        if side == 'B':
            fp.Flip(fp.GetPosition(), pcbnew.FLIP_DIRECTION_LEFT_RIGHT)
        asm = c['fields'].get('Assembly', 'NONE')
        attr = fp.GetAttributes()
        if asm == 'NONE':
            attr |= pcbnew.FP_EXCLUDE_FROM_POS_FILES | pcbnew.FP_EXCLUDE_FROM_BOM
        elif asm == 'HAND':
            attr |= pcbnew.FP_EXCLUDE_FROM_POS_FILES
        fp.SetAttributes(attr)
        # references stay hidden until place_refs() puts them on the silkscreen after the preroute
        fp.Reference().SetVisible(False)
        for pad in fp.Pads():
            num = pad.GetNumber()
            if not num:
                continue
            n = padnet.get((ref, num))
            if n is not None:
                pad.SetNet(netobj[n])
    silkscreen(board)
    if not os.environ.get('KT_PLACE_ONLY'):      # floor-plan iterations: parts only
        preroute(board)
        # the references go on before routing, so the router keeps its vias off them (stage_route)
        hidden = place_refs(board)
        if hidden:
            print('references without a silkscreen spot (hidden): ' + ' '.join(hidden))
    pcbnew.SaveBoard(PCB, board)
    print('placed %d footprints, %d nets' % (len(comps), len(nets)))
    return board


def silkscreen(board):
    S = pcbnew.F_SilkS
    add_text(board, 'KTaiko', CX, 47.0, 1.4, S, thick=0.22)
    add_text(board, 'rev ' + REV, CX, 49.0, 1.0, S)
    for ref, name in (('SW1', 'BOOT'), ('SW3', 'RESET'), ('SW2', 'MODE')):
        x, y = PLACE[ref][:2]
        add_text(board, name, x, y - 3.5, 1.0, S)
    add_text(board, 'PC', PLACE['D1'][0], PLACE['D1'][1] - 2.0, 1.0, S)
    add_text(board, 'SW', PLACE['D2'][0], PLACE['D2'][1] - 2.0, 1.0, S)
    # Channel numbers on the back leave room for D7-D10 beside J1.
    j1y = PLACE['J1'][1]
    for k in range(4):
        add_text(board, str(3 - k), J1_CX - 3.81 + k * 2.54, j1y + 2.5, 1.0, pcbnew.B_SilkS)
    add_text(board, 'CH', J1_CX + 3.81 + 2.65, j1y + 2.5, 1.0, pcbnew.B_SilkS, just=0)
    add_text(board, '+', J1_CX - 3.81 - 1.6, j1y, 1.0, S, just=1)
    add_text(board, 'GND', J1_CX - 3.81 - 1.6, j1y - 2.54, 1.0, S, just=1)
    for _k in range(12):
        _kx, _ky = PLACE['K%d' % (_k + 1)][:2]
        add_text(board, 'K%d' % (_k + 1), _kx, _ky - 3.5, 1.0, S)
    B = pcbnew.B_SilkS
    tp_names = ['VBUS', '3V3', 'GND', 'VBIAS', 'SWCLK', 'SWDIO', 'RUN', 'HVBUS']
    for i, n in enumerate(tp_names):
        x, y = PLACE['TP%d' % (i + 1)][:2]
        if n == 'VBUS':
            add_text(board, n, x - 1.1, y, 1.0, B, just=-1)
        elif n == '3V3':
            add_text(board, n, x, y + 1.7, 1.0, B)
        elif n == 'VBIAS':
            add_text(board, n, x, y + 1.7, 1.0, B)
        elif n == 'HVBUS':
            add_text(board, n, x, y - 1.7, 1.0, B)
        else:
            add_text(board, n, x, y - 1.7 if n in ('SWDIO', 'GND') else y + 1.7, 1.0, B)
    add_text(board, 'KTaiko rev ' + REV, CX, 47.0, 1.2, B)
    add_text(board, 'SPDX: Apache-2.0', CX, 49.0, 1.0, B)


def board_pad(board, ref, num):
    fp = board.FindFootprintByReference(ref)
    pad = fp.FindPadByNumber(num)
    if pad is None:
        raise SystemExit('no pad %s.%s' % (ref, num))
    c = pad.GetPosition()
    return (pcbnew.ToMM(c.x) - OX, pcbnew.ToMM(c.y) - OY)


def _split_at(a, b, points):
    """Split segment a-b at the given points that lie on it (strictly between its ends). The split uses
    each point's own coordinates (so a via or a joining track end meets the pieces exactly), once per point."""
    dx, dy = b[0] - a[0], b[1] - a[1]
    n2 = dx * dx + dy * dy
    hits = {}
    for p in points:
        t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / n2
        if 1e-4 < t < 1 - 1e-4 and abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / math.sqrt(n2) < 1e-4:
            hits.setdefault((round(p[0], 6), round(p[1], 6)), (t, p))
    pts = [a] + [p for t, p in sorted(hits.values())] + [b]
    return list(zip(pts, pts[1:]))


CHAMFER = 0.8      # default 45-degree cut at the right-angle corners of hand routes (mm along each leg)


def _near(p, q, tol=1e-6):
    return abs(p[0] - q[0]) <= tol and abs(p[1] - q[1]) <= tol


def _chamfer(xy, joints, size, fine=(False, False)):
    """Replace each right-angle corner of a polyline by a 45-degree cut of up to `size` along both legs
    (`size` may also be a list with one entry per corner; None there means CHAMFER).
    A corner where something else joins the route is kept, and so is the first / last corner when the
    route starts / ends on a fine-pitch pad (fine[0] / fine[1]) less than 1.5 mm away: an escape between
    0.4 mm pads leaves straight. A leg is never cut by more than half its length, and the cut stops
    short of any joint on a leg."""
    out = [xy[0]]
    for i in range(1, len(xy) - 1):
        a, p, b = xy[i - 1], xy[i], xy[i + 1]
        u = (p[0] - a[0], p[1] - a[1])
        w = (b[0] - p[0], b[1] - p[1])
        lu, lw = math.hypot(*u), math.hypot(*w)
        cut = size[i - 1] if isinstance(size, (list, tuple)) else size
        stub = (i == 1 and fine[0] and lu < 1.5) or (i == len(xy) - 2 and fine[1] and lw < 1.5)
        if isinstance(size, (list, tuple)) and size[i - 1] is not None:
            stub = False
        cut = CHAMFER if cut is None else cut
        if cut <= 0 or stub or abs(u[0] * w[0] + u[1] * w[1]) > 0.05 * lu * lw or any(_near(p, j) for j in joints):
            out.append(p)
            continue
        c = min(cut, 0.5 * lu, 0.5 * lw)
        for leg, ln, sign in ((u, lu, -1), (w, lw, 1)):
            for j in joints:      # a joint on this leg within the cut keeps the cut shorter than it
                d = ((j[0] - p[0]) * leg[0] + (j[1] - p[1]) * leg[1]) / ln * sign
                off = abs((j[0] - p[0]) * leg[1] - (j[1] - p[1]) * leg[0]) / ln
                if off < 1e-4 and 1e-6 < d <= c + 0.05:
                    c = min(c, d - 0.05)
        if c < 0.1:
            out.append(p)
            continue
        out.append((p[0] - u[0] / lu * c, p[1] - u[1] / lu * c))
        out.append((p[0] + w[0] / lw * c, p[1] + w[1] / lw * c))
    out.append(xy[-1])
    return out


def preroute(board):
    """Add the fixed hand routes; they are locked so the autorouter keeps them.
    Right-angle corners get a 45-degree cut (_chamfer). A route may start or end on another route of
    the same net (a T junction) or a via may sit on one: KiCad only joins copper at track ends, so such
    a segment is split at that point."""
    routes = []
    for entry in PREROUTE:
        net, layer, width, pts = entry[:4]
        if board.FindNet(net) is None:
            raise SystemExit('unknown net ' + net)
        xy = [board_pad(board, p[1], p[2]) if isinstance(p[0], str) else p for p in pts]
        xy = [p for i, p in enumerate(xy) if i == 0 or abs(p[0] - xy[i - 1][0]) + abs(p[1] - xy[i - 1][1]) > 1e-6]
        fine = tuple(isinstance(q[0], str) and q[1] == 'U3' for q in (pts[0], pts[-1]))
        routes.append((net, layer, width, xy, entry[4] if len(entry) > 4 else CHAMFER, fine))
    ends = {}
    for net, layer, _, xy, _, _ in routes:
        ends.setdefault((net, layer), []).extend([xy[0], xy[-1]])
    vias = PREVIAS
    for net, x, y in vias:
        for layer in ('F', 'B'):
            ends.setdefault((net, layer), []).append((x, y))
    segs = []
    for net, layer, width, xy, size, fine in routes:
        xy = _chamfer(xy, ends[(net, layer)], size, fine)
        segs += [(net, layer, width, a, b) for a, b in zip(xy, xy[1:])]
    for net, layer, width, a, b in segs:
        joints = [p for n, l, _, s, e in segs if n == net and l == layer for p in (s, e)]
        joints += [(x, y) for n, x, y in vias if n == net]
        for s, e in _split_at(a, b, joints):
            t = pcbnew.PCB_TRACK(board)
            t.SetStart(V(*s))
            t.SetEnd(V(*e))
            t.SetWidth(MM(width))
            t.SetLayer(pcbnew.F_Cu if layer == 'F' else pcbnew.B_Cu)
            t.SetNet(board.FindNet(net))
            t.SetLocked(True)
            board.Add(t)
    for net, x, y in vias:
        v = pcbnew.PCB_VIA(board)
        v.SetPosition(V(x, y))
        v.SetWidth(MM(0.6))
        v.SetDrill(MM(0.3))
        v.SetNet(board.FindNet(net))
        v.SetLocked(True)
        board.Add(v)


def add_zone(board, net, layer, priority=0, inset=0.0):
    z = pcbnew.ZONE(board)
    z.SetLayer(layer)
    z.SetNet(board.FindNet(net))
    z.SetAssignedPriority(priority)
    z.SetLocalClearance(MM(0.2))
    z.SetMinThickness(MM(0.2))
    z.SetPadConnection(pcbnew.ZONE_CONNECTION_THERMAL)
    z.SetThermalReliefGap(MM(0.25))
    z.SetThermalReliefSpokeWidth(MM(0.3))
    z.SetIslandRemovalMode(pcbnew.ISLAND_REMOVAL_MODE_ALWAYS)
    o = z.Outline()
    o.NewOutline()
    for (x, y) in ((XL + inset, inset), (XR - inset, inset), (XR - inset, H - inset), (XL + inset, H - inset)):
        o.Append(V(x, y))
    board.Add(z)
    return z


def add_reg_zones(board):
    """The core regulator copper (REG_ZONES), named "REG" so the pour helpers below leave them alone."""
    for net, prio, minw, pts in REG_ZONES:
        z = pcbnew.ZONE(board)
        z.SetLayer(pcbnew.F_Cu)
        z.SetNet(board.FindNet(net))
        z.SetZoneName('REG')
        z.SetAssignedPriority(prio)
        z.SetLocalClearance(MM(0.15))
        z.SetMinThickness(MM(minw))
        z.SetPadConnection(pcbnew.ZONE_CONNECTION_FULL)
        z.SetIslandRemovalMode(pcbnew.ISLAND_REMOVAL_MODE_ALWAYS)
        o = z.Outline()
        o.NewOutline()
        for dx, dy in pts:
            o.Append(V(*RL(dx, dy)))
        board.Add(z)


def main_pour(board, layer):
    """The board-wide GND pour on a layer (not one of the regulator zones)."""
    return [z for z in board.Zones() if z.GetNetname() == '/GND' and z.GetLayer() == layer
            and z.GetZoneName() != 'REG'][0]


def fill(board):
    filler = pcbnew.ZONE_FILLER(board)
    filler.Fill(board.Zones())


def stage_route():
    pcbnew.KIID.SeedGenerator(SEED + 1000)
    board = pcbnew.LoadBoard(PCB)
    for z in list(board.Zones()):
        board.Remove(z)
    for t in list(board.GetTracks()):
        if not t.IsLocked():
            board.Remove(t)
    # Only the bottom plane is given to the router: with a top plane as well, freerouting treats
    # every top-side GND pad as already connected and never fans it out.
    add_zone(board, '/GND', pcbnew.B_Cu)
    label_keepouts = ref_keepouts(board) + [j3_keepout(board)]
    label_keepouts.append(_router_keepout(board, ((18.2, 9.6), (26.4, 9.6),
                                                   (26.4, 14.0), (18.2, 14.0)), (pcbnew.B_Cu,), True))
    # Keep the B.Cu reference under the crystal free of key routes.
    label_keepouts.append(_router_keepout(board, ((12.85, 28.45), (19.7, 28.45),
                                                   (19.7, 32.9), (12.85, 32.9)), (pcbnew.B_Cu,), True))
    # Keep the B.Cu ground return around J2's left shield tabs clear of autorouted tracks.
    label_keepouts.append(_router_keepout(board, ((16.0, 2.0), (19.0, 2.0),
                                                   (19.0, 7.2), (16.0, 7.2)), (pcbnew.B_Cu,), True))
    os.makedirs(WORK, exist_ok=True)
    dsn = os.path.join(WORK, 'ktaiko.dsn')
    ses = os.path.join(WORK, 'ktaiko.ses')
    replay = os.environ.get('KTAIKO_ROUTE_SESSION')
    if replay:
        ses = os.path.abspath(replay)
        if not os.path.isfile(ses):
            raise SystemExit('Saved route session not found: ' + ses)
    elif os.path.exists(ses):
        os.remove(ses)
    if not pcbnew.ExportSpecctraDSN(board, dsn):
        raise SystemExit('DSN export failed')
    # Offer the router only the 0.65 mm via (the 0.6 mm padstack exists for the fixed hand-placed vias)
    with open(dsn, encoding='utf-8') as f:
        d = f.read()
    old_via = '(via "Via[0-1]_650:300_um" "Via[0-1]_600:300_um")'
    assert old_via in d, 'expected DSN via padstack declaration not found'
    d = d.replace(old_via, '(via "Via[0-1]_650:300_um")')
    # The tact switches' duplicate pads are joined inside the part (footprint attribute
    # duplicate_pad_numbers_are_jumpers); freerouting does not know that and would wire them together,
    # so only one pad of each group stays in the net list: the one a fixed route reaches (the first one
    # if none does). The exporter names the copies in pad order: "1", "1@1", ...
    ends = [p for t in board.GetTracks() if t.IsLocked()
            for p in ((t.GetPosition(),) if t.GetClass() == 'PCB_VIA' else (t.GetStart(), t.GetEnd()))]
    drop = []
    for fp in board.GetFootprints():
        if not fp.GetDuplicatePadNumbersAreJumpers():
            continue
        groups = {}
        for pad in fp.Pads():
            groups.setdefault(pad.GetNumber(), []).append(pad)
        for num, pads in groups.items():
            names = [num] + ['%s@%d' % (num, k) for k in range(1, len(pads))]
            hit = [i for i, pad in enumerate(pads) if any(pad.HitTest(p) for p in ends)]
            keep = hit[0] if hit else 0
            drop += ['%s-%s' % (fp.GetReference(), n) for i, n in enumerate(names) if i != keep]
    for pin in drop:
        d = re.sub(r'\s%s(?=[\s)])' % re.escape(pin), '', d)
    with open(dsn, 'w', encoding='utf-8') as f:
        f.write(d)
    if not replay:
        cmd = ['java', '-jar', FREEROUTING, '-de', dsn, '-do', ses,
               '-mp', str(ROUTE_PASSES), '-mt', '1']
        print(' '.join(cmd))
        with open(os.path.join(WORK, 'freerouting.log'), 'w', encoding='utf-8') as log:
            subprocess.run(cmd, cwd=WORK, stdout=log, stderr=subprocess.STDOUT, check=True)
    if not pcbnew.ImportSpecctraSES(board, ses):
        raise SystemExit('SES import failed')
    for z in label_keepouts:
        board.Remove(z)
    # freerouting necks traces down when entering some pads; restore the rule minimum there
    nfix = 0
    for t in board.GetTracks():
        if t.GetClass() == 'PCB_TRACK' and t.GetWidth() < MM(RULES['min_track_width']):
            t.SetWidth(MM(RULES['min_track_width']))
            nfix += 1
    print('necked-down segments widened to the minimum: %d' % nfix)
    # Remove single-layer non-GND vias left unused when freerouting stayed on one layer
    tracks_by_net = {}
    for t in board.GetTracks():
        if t.GetClass() == 'PCB_TRACK':
            tracks_by_net.setdefault(t.GetNetCode(), []).append(t)
    pads_by_net = {}
    for fp in board.GetFootprints():
        for p in fp.Pads():
            pads_by_net.setdefault(p.GetNetCode(), []).append(p)
    nvdrop = 0
    for v in [t for t in board.GetTracks() if t.GetClass() == 'PCB_VIA' and t.GetNetname() != '/GND']:
        pos = v.GetPosition()
        net = v.GetNetCode()
        layers = {t.GetLayer() for t in tracks_by_net.get(net, ()) if t.HitTest(pos)}
        for p in pads_by_net.get(net, ()):
            if p.HitTest(pos):
                for l in (pcbnew.F_Cu, pcbnew.B_Cu):
                    if p.IsOnLayer(l):
                        layers.add(l)
        if len(layers) < 2:
            board.Remove(v)
            nvdrop += 1
    print('dangling signal vias removed: %d' % nvdrop)
    nmiter = _miter_auto_tracks(board)
    print('mitered 90-deg auto corners: %d' % nmiter)
    fill(board)
    pcbnew.SaveBoard(PCB, board)
    print('routed: %d tracks/vias' % len(board.GetTracks()))


def _pt_seg_dist(px, py, ax, ay, bx, by):
    vx, vy = bx - ax, by - ay
    d2 = vx * vx + vy * vy
    if d2 < 1e-18:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * vx + (py - ay) * vy) / d2))
    return math.hypot(px - (ax + t * vx), py - (ay + t * vy))


def _orient(ax, ay, bx, by, cx, cy):
    return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)


def _on_seg(ax, ay, bx, by, cx, cy):
    return (min(ax, bx) - 1e-12 <= cx <= max(ax, bx) + 1e-12 and
            min(ay, by) - 1e-12 <= cy <= max(ay, by) + 1e-12)


def _segs_intersect(ax, ay, bx, by, cx, cy, dx, dy):
    o1 = _orient(ax, ay, bx, by, cx, cy)
    o2 = _orient(ax, ay, bx, by, dx, dy)
    o3 = _orient(cx, cy, dx, dy, ax, ay)
    o4 = _orient(cx, cy, dx, dy, bx, by)
    if (o1 > 0) != (o2 > 0) and (o3 > 0) != (o4 > 0):
        return True
    if abs(o1) < 1e-12 and _on_seg(ax, ay, bx, by, cx, cy):
        return True
    if abs(o2) < 1e-12 and _on_seg(ax, ay, bx, by, dx, dy):
        return True
    if abs(o3) < 1e-12 and _on_seg(cx, cy, dx, dy, ax, ay):
        return True
    if abs(o4) < 1e-12 and _on_seg(cx, cy, dx, dy, bx, by):
        return True
    return False


def _seg_seg_dist(ax, ay, bx, by, cx, cy, dx, dy):
    if _segs_intersect(ax, ay, bx, by, cx, cy, dx, dy):
        return 0.0
    return min(
        _pt_seg_dist(ax, ay, cx, cy, dx, dy),
        _pt_seg_dist(bx, by, cx, cy, dx, dy),
        _pt_seg_dist(cx, cy, ax, ay, bx, by),
        _pt_seg_dist(dx, dy, ax, ay, bx, by),
    )


def _seg_aabb_dist(ax, ay, bx, by, x0, y0, x1, y1):
    if (x0 <= ax <= x1 and y0 <= ay <= y1) or (x0 <= bx <= x1 and y0 <= by <= y1):
        return 0.0
    edges = (
        (x0, y0, x1, y0),
        (x1, y0, x1, y1),
        (x1, y1, x0, y1),
        (x0, y1, x0, y0),
    )
    return min(_seg_seg_dist(ax, ay, bx, by, *e) for e in edges)


def _miter_auto_tracks(board):
    """Replace ~90-degree corners between two unlocked autorouted tracks with 45-degree miters
    when all clearances (edge, other-net tracks, vias, pads/holes) hold with a 0.05 mm margin."""
    tracks = [t for t in board.GetTracks() if t.GetClass() == 'PCB_TRACK']
    vias = [t for t in board.GetTracks() if t.GetClass() == 'PCB_VIA']

    # Board-local mm coordinates
    def to_mm(pt):
        return (pcbnew.ToMM(pt.x) - OX, pcbnew.ToMM(pt.y) - OY)

    pad_centers = []
    pad_boxes = []   # (net_code, layers_set, x0, y0, x1, y1, is_th_or_npth)
    for fp in board.GetFootprints():
        for p in fp.Pads():
            c = to_mm(p.GetPosition())
            nc = p.GetNetCode()
            pad_centers.append((nc, c[0], c[1]))
            bb = p.GetBoundingBox()
            x0, y0, x1, y1 = _bbox_mm(bb, 0.0)
            attr = p.GetAttribute()
            is_th = attr in (pcbnew.PAD_ATTRIB_PTH, pcbnew.PAD_ATTRIB_NPTH)
            ls = set()
            if p.IsOnLayer(pcbnew.F_Cu) or is_th:
                ls.add(pcbnew.F_Cu)
            if p.IsOnLayer(pcbnew.B_Cu) or is_th:
                ls.add(pcbnew.B_Cu)
            pad_boxes.append((nc, ls, x0, y0, x1, y1, is_th))

    via_obs = []   # (net_code, x, y, r_mm)
    for v in vias:
        vx, vy = to_mm(v.GetPosition())
        via_obs.append((v.GetNetCode(), vx, vy, pcbnew.ToMM(v.GetWidth(pcbnew.F_Cu)) * 0.5))

    def at_pad_or_via(x, y):
        for _, px, py in pad_centers:
            if math.hypot(x - px, y - py) < 0.05:
                return True
        for _, vx, vy, _ in via_obs:
            if math.hypot(x - vx, y - vy) < 0.05:
                return True
        return False

    # Mutable track obstacle list per layer: [layer, net_code, w_mm, x1, y1, x2, y2, track_obj]
    obs_by_layer = {pcbnew.F_Cu: [], pcbnew.B_Cu: []}
    obs_idx = {}
    for t in tracks:
        lay = t.GetLayer()
        if lay not in obs_by_layer:
            continue
        x1, y1 = to_mm(t.GetStart())
        x2, y2 = to_mm(t.GetEnd())
        rec = [lay, t.GetNetCode(), pcbnew.ToMM(t.GetWidth()), x1, y1, x2, y2, t]
        obs_by_layer[lay].append(rec)
        obs_idx[id(t)] = rec

    # Build vertex adjacency per (layer, net_code) using integer nm keys
    adj = {}
    for t in tracks:
        if t.IsLocked():
            continue
        s, e = t.GetStart(), t.GetEnd()
        if s.x == e.x and s.y == e.y:
            continue
        lay, nc = t.GetLayer(), t.GetNetCode()
        for pk, other in (((s.x, s.y), (e.x, e.y)), ((e.x, e.y), (s.x, s.y))):
            adj.setdefault((lay, nc, pk), []).append((t, other))

    # Pre-collect same-net anchor points (pads + vias)
    anchors_by_net = {}
    for nc, px, py in pad_centers:
        anchors_by_net.setdefault(nc, []).append((px, py))
    for nc, vx, vy, _ in via_obs:
        anchors_by_net.setdefault(nc, []).append((vx, vy))

    margin = 0.05
    edge_clr = RULES['min_copper_edge_clearance'] + margin
    trk_clr = RULES['min_clearance'] + margin
    hole_clr = RULES['min_hole_clearance'] + margin

    nmiter = 0
    # Snapshot keys; process deterministically
    keys = sorted(adj.keys())
    for key in keys:
        lay, nc, pk = key
        items = adj.get(key)
        if not items or len(items) != 2:
            continue
        (t1, p1k), (t2, p2k) = items
        if t1 is t2:
            continue
        w1 = t1.GetWidth()
        w2 = t2.GetWidth()
        w_miter = min(w1, w2)
        w = pcbnew.ToMM(max(w1, w2))
        px, py = pcbnew.ToMM(pk[0]) - OX, pcbnew.ToMM(pk[1]) - OY
        if at_pad_or_via(px, py):
            continue
        ax, ay = pcbnew.ToMM(p1k[0]) - OX, pcbnew.ToMM(p1k[1]) - OY
        bx, by = pcbnew.ToMM(p2k[0]) - OX, pcbnew.ToMM(p2k[1]) - OY
        # Note: legs point away from P toward A and B
        ux, uy = ax - px, ay - py
        vx, vy = bx - px, by - py
        lu, lv = math.hypot(ux, uy), math.hypot(vx, vy)
        if min(lu, lv) < 0.20:
            continue
        if abs(ux * vx + uy * vy) > 0.05 * lu * lv:
            continue

        # Also check that the tracks still end at pk (an earlier miter on the same leg could have shortened it)
        t1s, t1e = t1.GetStart(), t1.GetEnd()
        t2s, t2e = t2.GetStart(), t2.GetEnd()
        if (t1s.x, t1s.y) == pk:
            ax, ay = to_mm(t1e)
            t1_at_start = True
        elif (t1e.x, t1e.y) == pk:
            ax, ay = to_mm(t1s)
            t1_at_start = False
        else:
            continue
        if (t2s.x, t2s.y) == pk:
            bx, by = to_mm(t2e)
            t2_at_start = True
        elif (t2e.x, t2e.y) == pk:
            bx, by = to_mm(t2s)
            t2_at_start = False
        else:
            continue
        ux, uy = ax - px, ay - py
        vx, vy = bx - px, by - py
        lu, lv = math.hypot(ux, uy), math.hypot(vx, vy)
        if min(lu, lv) < 0.20 or abs(ux * vx + uy * vy) > 0.05 * lu * lv:
            continue

        cap = 0.48 * min(lu, lv)
        chosen = None
        for cand in (0.6, 0.45, 0.3, 0.2, 0.15, 0.10):
            c = min(cand, cap)
            if c < 0.10:
                continue
            q1x, q1y = px + ux / lu * c, py + uy / lu * c
            q2x, q2y = px + vx / lv * c, py + vy / lv * c

            # 1. Same-net anchor on either leg within c + 0.05 mm of P
            bad = False
            for jx, jy in anchors_by_net.get(nc, ()):
                if _pt_seg_dist(jx, jy, px, py, ax, ay) < 1e-3 and math.hypot(jx - px, jy - py) <= c + 0.05:
                    bad = True
                    break
                if _pt_seg_dist(jx, jy, px, py, bx, by) < 1e-3 and math.hypot(jx - px, jy - py) <= c + 0.05:
                    bad = True
                    break
            if bad:
                continue

            # 2. Board edges
            hw = w * 0.5
            if (min(q1x, q2x) - (XL + hw) < edge_clr or
                    (XR - hw) - max(q1x, q2x) < edge_clr or
                    min(q1y, q2y) - hw < edge_clr or
                    (H - hw) - max(q1y, q2y) < edge_clr):
                continue

            # 3. Other-net tracks on the same layer
            for rec in obs_by_layer[lay]:
                if rec[1] == nc:
                    continue
                if _seg_seg_dist(q1x, q1y, q2x, q2y, rec[3], rec[4], rec[5], rec[6]) < trk_clr + hw + rec[2] * 0.5:
                    bad = True
                    break
            if bad:
                continue

            # 4. Other-net vias
            for vnc, vox, voy, vr in via_obs:
                if vnc == nc:
                    continue
                if _pt_seg_dist(vox, voy, q1x, q1y, q2x, q2y) < trk_clr + hw + vr:
                    bad = True
                    break
            if bad:
                continue

            # 5. Other-net pads / TH / NPTH holes
            for pnc, pls, x0, y0, x1, y1, is_th in pad_boxes:
                if not is_th and (pnc == nc or lay not in pls):
                    continue
                if is_th and pnc == nc and lay in pls:
                    continue
                clr = hole_clr if is_th else trk_clr
                if _seg_aabb_dist(q1x, q1y, q2x, q2y, x0, y0, x1, y1) < clr + hw:
                    bad = True
                    break
            if bad:
                continue

            chosen = (q1x, q1y, q2x, q2y)
            break

        if not chosen:
            continue
        q1x, q1y, q2x, q2y = chosen
        q1v, q2v = V(q1x, q1y), V(q2x, q2y)
        if t1_at_start:
            t1.SetStart(q1v)
        else:
            t1.SetEnd(q1v)
        if t2_at_start:
            t2.SetStart(q2v)
        else:
            t2.SetEnd(q2v)
        r1 = obs_idx[id(t1)]
        r1[3], r1[4] = to_mm(t1.GetStart())
        r1[5], r1[6] = to_mm(t1.GetEnd())
        r2 = obs_idx[id(t2)]
        r2[3], r2[4] = to_mm(t2.GetStart())
        r2[5], r2[6] = to_mm(t2.GetEnd())

        nt = pcbnew.PCB_TRACK(board)
        nt.SetStart(q1v)
        nt.SetEnd(q2v)
        nt.SetWidth(w_miter)
        nt.SetLayer(lay)
        nt.SetNet(board.FindNet(t1.GetNetname()))
        board.Add(nt)
        nrec = [lay, nc, pcbnew.ToMM(w_miter), q1x, q1y, q2x, q2y, nt]
        obs_by_layer[lay].append(nrec)
        obs_idx[id(nt)] = nrec
        nmiter += 1
    return nmiter


ROUTE_PASSES = 60


def ref_keepouts(board, grow=0.15):
    """Rule areas without vias over the reference labels on either side (a drill would cut the letters);
    they are given to the router only and removed after routing."""
    out = []
    ls = pcbnew.LSET()
    ls.AddLayer(pcbnew.F_Cu)
    ls.AddLayer(pcbnew.B_Cu)
    for fp in board.GetFootprints():
        t = fp.Reference()
        if not t.IsVisible():
            continue
        x0, y0, x1, y1 = _bbox_mm(t.GetEffectiveTextShape().BBox(), grow)
        z = pcbnew.ZONE(board)
        z.SetIsRuleArea(True)
        z.SetDoNotAllowVias(True)
        z.SetDoNotAllowTracks(False)
        z.SetDoNotAllowPads(False)
        z.SetDoNotAllowZoneFills(False)
        z.SetDoNotAllowFootprints(False)
        z.SetLayerSet(ls)
        o = z.Outline()
        o.NewOutline()
        for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1)):
            o.Append(MM(OX + x), MM(OY + y))
        board.Add(z)
        out.append(z)
    return out


def _router_keepout(board, pts, layers, vias):
    """Rule area for the autorouter only (removed again after the import): no tracks on `layers`, and no
    vias if `vias`."""
    z = pcbnew.ZONE(board)
    z.SetIsRuleArea(True)
    z.SetDoNotAllowVias(vias)
    z.SetDoNotAllowTracks(True)
    z.SetDoNotAllowPads(False)
    z.SetDoNotAllowZoneFills(False)
    z.SetDoNotAllowFootprints(False)
    ls = pcbnew.LSET()
    for layer in layers:
        ls.AddLayer(layer)
    z.SetLayerSet(ls)
    o = z.Outline()
    o.NewOutline()
    for x, y in pts:
        o.Append(V(x, y))
    board.Add(z)
    return z


def j3_keepout(board):
    """Rule area without tracks or vias under the USB-A body right of its pins (router only): a line run
    between the pins and the shell would cut J3's ground pin off the bottom plane."""
    x0 = PLACE['J3'][0] + 0.85
    y0, y1 = J3Y - 10.4, J3Y + 3.8
    return _router_keepout(board, ((x0, y0), (XR, y0), (XR, y1), (x0, y1)), (pcbnew.F_Cu, pcbnew.B_Cu), True)


def ref_conflicts(board):
    """Visible references that a via cuts (0.15 mm), and the references left hidden."""
    vias = [_bbox_mm(t.GetBoundingBox(), 0.15) for t in board.GetTracks() if t.GetClass() == 'PCB_VIA']
    cut, hidden = [], []
    for fp in board.GetFootprints():
        ref = fp.GetReference()
        if ref.startswith(REF_SKIP) or fp.IsFlipped() or ref.rstrip('0123456789') in REF_HIDE:
            continue
        t = fp.Reference()
        if not t.IsVisible():
            hidden.append(ref)
        elif any(_hit(_bbox_mm(t.GetEffectiveTextShape().BBox()), v) for v in vias):
            cut.append(ref)
    return sorted(cut), sorted(hidden)


def _inside_fill(zones, x, y, r):
    pts = [(x, y)] + [(x + r * math.cos(a * math.pi / 4), y + r * math.sin(a * math.pi / 4)) for a in range(8)]
    for z, layer in zones:
        for (px, py) in pts:
            if not z.HitTestFilledArea(layer, V(px, py)):
                return False
    return True


def _silk_text_boxes(board, grow=0.4):
    """Board-local boxes (x0, y0, x1, y1) of the silkscreen texts on either side, grown by `grow`."""
    out = []
    refs = [fp.Reference() for fp in board.GetFootprints() if fp.Reference().IsVisible()]
    for d in list(board.GetDrawings()) + refs:
        if d.GetClass() in ('PCB_TEXT', 'PCB_FIELD') and d.GetLayer() in (pcbnew.F_SilkS, pcbnew.B_SilkS):
            bb = d.GetBoundingBox()
            out.append((pcbnew.ToMM(bb.GetLeft()) - OX - grow, pcbnew.ToMM(bb.GetTop()) - OY - grow,
                        pcbnew.ToMM(bb.GetRight()) - OX + grow, pcbnew.ToMM(bb.GetBottom()) - OY + grow))
    return out


def stitch(board, pitch=5.0, margin=1.0):
    """GND stitching vias on a coarse grid wherever both GND pours are solid around the via
    (0.2 mm beyond the pours' own 0.2 mm clearance), at least 1 mm from any other via, and not through
    a silkscreen text on either side (the drill would cut a hole in the letters)."""
    zones = [(main_pour(board, layer), layer) for layer in (pcbnew.F_Cu, pcbnew.B_Cu)]
    existing = [(pcbnew.ToMM(t.GetPosition().x) - OX, pcbnew.ToMM(t.GetPosition().y) - OY)
                for t in board.GetTracks() if t.GetClass() == 'PCB_VIA']
    texts = _silk_text_boxes(board)
    added = 0
    y = margin
    while y <= H - margin:
        x = XL + margin
        while x <= XR - margin:
            free = all((x - ex) ** 2 + (y - ey) ** 2 >= 1.0 for ex, ey in existing) and \
                not any(x0 <= x <= x1 and y0 <= y <= y1 for x0, y0, x1, y1 in texts)
            if free and _inside_fill(zones, x, y, 0.5):
                add_via(board, '/GND', x, y)
                existing.append((x, y))
                added += 1
            x += pitch
        y += pitch
    return added


def add_via(board, net, x, y):
    """A GND / stitching via at (x, y)."""
    v = pcbnew.PCB_VIA(board)
    v.SetPosition(V(x, y))
    v.SetWidth(MM(0.6))
    v.SetDrill(MM(0.3))
    v.SetNet(board.FindNet(net))
    board.Add(v)
    return v


def rescue_islands(board):
    """Top-pour fragments that contain no GND via or GND through-hole pad get one via (placed where
    the bottom plane is solid too), so DRC finds no isolated GND copper on the top side."""
    ztop, zbot = main_pour(board, pcbnew.F_Cu), main_pour(board, pcbnew.B_Cu)
    bpolys = zbot.GetFilledPolysList(pcbnew.B_Cu)
    main = max(range(bpolys.OutlineCount()), key=lambda i: abs(bpolys.Outline(i).Area()))
    bmain = pcbnew.SHAPE_POLY_SET()
    bmain.AddOutline(bpolys.Outline(main))
    for h in range(bpolys.HoleCount(main)):
        bmain.AddHole(bpolys.Hole(main, h))
    # an anchor only counts if it really reaches the main bottom plane
    anchors = [t.GetPosition() for t in board.GetTracks() if t.GetClass() == 'PCB_VIA' and t.GetNetname() == '/GND']
    anchors = [a for a in anchors if bmain.Contains(a)]
    polys = ztop.GetFilledPolysList(pcbnew.F_Cu)
    texts = _silk_text_boxes(board, grow=0.35)
    existing = [(pcbnew.ToMM(t.GetPosition().x) - OX, pcbnew.ToMM(t.GetPosition().y) - OY)
                for t in board.GetTracks() if t.GetClass() == 'PCB_VIA']
    added = 0
    for i in range(polys.OutlineCount()):
        one = pcbnew.SHAPE_POLY_SET()
        one.AddOutline(polys.Outline(i))
        for h in range(polys.HoleCount(i)):
            one.AddHole(polys.Hole(i, h))
        if any(one.Contains(a) for a in anchors):
            continue
        bb = one.BBox()
        x0, y0 = pcbnew.ToMM(bb.GetLeft()) - OX, pcbnew.ToMM(bb.GetTop()) - OY
        x1, y1 = pcbnew.ToMM(bb.GetRight()) - OX, pcbnew.ToMM(bb.GetBottom()) - OY
        done = False
        y = y0
        while y <= y1 and not done:
            x = x0
            while x <= x1 and not done:
                pts = [(x, y)] + [(x + 0.5 * math.cos(a * math.pi / 4), y + 0.5 * math.sin(a * math.pi / 4)) for a in range(8)]
                if all(one.Contains(V(px, py)) for px, py in pts) and \
                        all(bmain.Contains(V(px, py)) for px, py in pts) and \
                        all((x - ex) ** 2 + (y - ey) ** 2 >= 0.85 ** 2 for ex, ey in existing) and \
                        not any(x0 <= x <= x1 and y0 <= y <= y1 for x0, y0, x1, y1 in texts):
                    add_via(board, '/GND', x, y)
                    existing.append((x, y))
                    added += 1
                    done = True
                x += 0.1
            y += 0.1
    return added


# Pads whose top-pour thermal relief can only get one spoke (DRC starved_thermal) are joined to the
# pour solidly instead; filled in after looking at the DRC report of the chosen seed.
ZONE_SOLID_PADS = [('R28', '2'), ('K1', '2'), ('J2', 'A1'), ('J2', 'B12')]


# ------------------------------------------------------------------ reference designators
REF_SIZE = (0.8, 1.0)               # silkscreen reference text width / height (mm): JLC minimum height 1.0
REF_THICK = 0.16                    # stroke (mm): JLC minimum 0.153
REF_TRIES = 100                     # shuffled placement orders tried (place_refs)
REF_REPAIR = 150                    # spots per label tried when repairing (place_refs)
REF_SKIP = ('H', 'TP')              # mounting holes; test pads are named on the bottom side instead
# resistors and capacitors are not named on the silkscreen: too small and too close together to label without
# growing the board (their references are on the fabrication layer, see reports/ktaiko_layout.pdf)
REF_HIDE = ('R', 'C', 'K')  # K1..K12 already have aligned functional labels.
REF_WORD = 0.6                      # gap to another text in a label's reading direction (the letter gap is ~0.2,
                                    # so two labels in a row closer than this read as one word: "C1R22")
REF_BACK = ()                       # parts named on the back silkscreen, under the part (none at present)


def _bbox_mm(bb, grow=0.0):
    return (pcbnew.ToMM(bb.GetLeft()) - OX - grow, pcbnew.ToMM(bb.GetTop()) - OY - grow,
            pcbnew.ToMM(bb.GetRight()) - OX + grow, pcbnew.ToMM(bb.GetBottom()) - OY + grow)


def _hit(a, b):
    return a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]


def _poly_rects(poly, step=0.1):
    """A polygon (SHAPE_POLY_SET) as board-local rectangles on a `step` grid (rows of equal runs merged)."""
    x0, y0, x1, y1 = _bbox_mm(poly.BBox())
    rows = []
    y = y0 + step / 2
    while y < y1:
        runs, run, x = [], None, x0 + step / 2
        while x < x1:
            inside = poly.Contains(V(x, y))
            if inside and run is None:
                run = x - step / 2
            elif not inside and run is not None:
                runs.append((round(run, 3), round(x - step / 2, 3)))
                run = None
            x += step
        if run is not None:
            runs.append((round(run, 3), round(x1, 3)))
        rows.append((y - step / 2, y + step / 2, tuple(runs)))
        y += step
    out = []
    for ya, yb, runs in rows:
        for a, b in runs:
            for r in out:
                if r[0] == a and r[2] == b and abs(r[3] - ya) < 1e-6:
                    r[3] = yb
                    break
            else:
                out.append([a, ya, b, yb])
    return [tuple(r) for r in out]


def _ref_candidates(board, near, step=0.2):
    """Candidate spots for each assembled top-side part's reference (see place_refs)."""
    pads, silk, body, crt = [], [], {}, {}
    pads_b, silk_b = [], []                        # the same on the back (REF_BACK)
    texts, texts_b = [], []                        # fixed silkscreen texts (box, angle), also in silk / silk_b
    big = []                                       # bodies of large parts: courtyard outline, not its box
    for fp in board.GetFootprints():
        ref = fp.GetReference()
        for pad in fp.Pads():
            if pad.IsOnLayer(pcbnew.F_Cu):
                pads.append(_bbox_mm(pad.GetBoundingBox(), 0.15))
            if pad.IsOnLayer(pcbnew.B_Cu):
                pads_b.append(_bbox_mm(pad.GetBoundingBox(), 0.15))
        c = fp.GetCourtyard(pcbnew.F_CrtYd)
        if c.OutlineCount():
            crt[ref] = _bbox_mm(c.BBox())
            # connectors and switches: their fab drawing spans flanges and pins, so the courtyard stands in
            # for the body; an IC's fab outline is its package and its pads are obstacles already
            if (max(crt[ref][2] - crt[ref][0], crt[ref][3] - crt[ref][1]) > 6.0 and not fp.IsFlipped()
                    and not ref.startswith('U')):
                big.append(ref)
                silk += _poly_rects(c)
        fab = [_bbox_mm(g.GetBoundingBox()) for g in fp.GraphicalItems()
               if g.GetLayer() == pcbnew.F_Fab and g.GetClass() == 'PCB_SHAPE']
        if fab:
            body[ref] = (min(b[0] for b in fab), min(b[1] for b in fab), max(b[2] for b in fab), max(b[3] for b in fab))
        elif ref in crt:
            x0, y0, x1, y1 = crt[ref]
            body[ref] = (x0 + 0.25, y0 + 0.25, x1 - 0.25, y1 - 0.25)
        for g in fp.GraphicalItems():
            if g.GetLayer() in (pcbnew.F_SilkS, pcbnew.B_SilkS) and g.GetClass() == 'PCB_SHAPE':
                (silk if g.GetLayer() == pcbnew.F_SilkS else silk_b).append(_bbox_mm(g.GetBoundingBox(), 0.15))
    # what a reader sees of a part: its body and its pads
    ext = {}
    for fp in board.GetFootprints():
        ref = fp.GetReference()
        if ref not in body:
            continue
        bs = [body[ref]] + [_bbox_mm(p.GetBoundingBox()) for p in fp.Pads() if p.IsOnLayer(pcbnew.F_Cu)]
        ext[ref] = (min(b[0] for b in bs), min(b[1] for b in bs), max(b[2] for b in bs), max(b[3] for b in bs))
    for t in board.GetTracks():
        if t.GetClass() == 'PCB_VIA':
            pads.append(_bbox_mm(t.GetBoundingBox(), 0.15))
            pads_b.append(pads[-1])
    for d in board.GetDrawings():
        if d.GetClass() == 'PCB_TEXT' and d.GetLayer() in (pcbnew.F_SilkS, pcbnew.B_SilkS):
            (silk if d.GetLayer() == pcbnew.F_SilkS else silk_b).append(_bbox_mm(d.GetEffectiveTextShape().BBox(), 0.2))
            (texts if d.GetLayer() == pcbnew.F_SilkS else texts_b).append(
                (_bbox_mm(d.GetEffectiveTextShape().BBox()), int(round(d.GetTextAngleDegrees())) % 180))
    static = pads + silk + [b for r, b in body.items() if r not in big]
    static_b = pads_b + silk_b
    edge = (XL + 0.3, 0.3, XR - 0.3, H - 0.3)

    def gap(a, b):
        return math.hypot(max(a[0] - b[2], b[0] - a[2], 0.0), max(a[1] - b[3], b[1] - a[3], 0.0))

    todo = {}
    for fp in board.GetFootprints():
        ref = fp.GetReference()
        if ref.startswith(REF_SKIP) or fp.IsFlipped() or ref not in crt or ref.rstrip('0123456789') in REF_HIDE:
            continue
        t = fp.Reference()
        back = ref in REF_BACK
        t.SetLayer(pcbnew.B_SilkS if back else pcbnew.F_SilkS)
        t.SetMirrored(back)
        t.SetVisible(True)
        t.SetTextSize(pcbnew.VECTOR2I(MM(REF_SIZE[0]), MM(REF_SIZE[1])))
        t.SetTextThickness(MM(REF_THICK))
        t.SetKeepUpright(True)
        t.SetHorizJustify(pcbnew.GR_TEXT_H_ALIGN_CENTER)
        t.SetVertJustify(pcbnew.GR_TEXT_V_ALIGN_CENTER)
        t.SetPosition(V(0, 0))
        offs = {}
        for ang in (0, 90):                       # outline of the strokes (the text box is 0.6 mm taller)
            t.SetTextAngleDegrees(ang)
            offs[ang] = _bbox_mm(t.GetEffectiveTextShape().BBox())
        w = max(o[2] - o[0] for o in offs.values())
        own = ext.get(ref, crt[ref])
        cx0, cy0, cx1, cy1 = crt[ref]
        win = (cx0 - near - w, cy0 - near - w, cx1 + near + w, cy1 + near + w)
        near_obs = [o for o in (static_b if back else static) if _hit(o, win)]
        near_txt = [(o, a) for o, a in (texts_b if back else texts) if _hit(o, win)]
        # on the assembled board a label can be misread as belonging to a part of the same kind (C12 is a
        # capacitor, R12 a resistor); a spot nearer to a part of another kind is allowed but costs extra
        kind = ref.rstrip('0123456789')
        # the parts named on the back have no label on the top, so any top label may be read as theirs
        others = [b for r, b in ext.items() if r != ref and _hit(b, win) and
                  (r.rstrip('0123456789') == kind or (r in REF_BACK and not back))]
        rest = [b for r, b in ext.items() if r != ref and r.rstrip('0123456789') != kind and r not in big and
                not r.startswith(REF_SKIP) and _hit(b, win)]
        cands = []
        for ang, o in offs.items():
            # a 0.2 mm grid, plus the row and the column that centre the text on the part
            ax = (own[0] + own[2]) / 2 - (o[0] + o[2]) / 2
            ay = (own[1] + own[3]) / 2 - (o[1] + o[3]) / 2
            xs = [win[0] + i * step for i in range(int((win[2] - win[0]) / step) + 1)] + [ax]
            ys = [win[1] + i * step for i in range(int((win[3] - win[1]) / step) + 1)] + [ay]
            for py in ys:
                for px in xs:
                    box = (px + o[0], py + o[1], px + o[2], py + o[3])
                    if gap(box, crt[ref]) <= near and edge[0] <= box[0] and box[2] <= edge[2] and \
                            edge[1] <= box[1] and box[3] <= edge[3] and not any(_hit(box, o) for o in near_obs) \
                            and not any(_ref_close((ang, box), (a, o)) for o, a in near_txt):
                        d = gap(box, own)
                        # a label must be nearer to its own part than to any other (else it reads as theirs)
                        if all(gap(box, b) > d for b in others):
                            cost = d + 0.1 * math.hypot(px - (own[0] + own[2]) / 2, py - (own[1] + own[3]) / 2) + \
                                (0.5 if ang else 0.0) + (1.0 if any(gap(box, b) <= d for b in rest) else 0.0)
                            cands.append((cost, px, py, ang, box, back, gap(box, crt[ref])))
        cands.sort(key=lambda c: c[0])
        todo[ref] = (t, cands)
    return todo


def _ref_close(p, q):
    """Whether two texts (angle, box) are too close: each keeps REF_WORD from the other along its own
    reading direction and 0.2 mm across it."""
    def grown(t):
        b = t[1]
        dx, dy = (REF_WORD, 0.2) if t[0] == 0 else (0.2, REF_WORD)
        return (b[0] - dx, b[1] - dy, b[2] + dx, b[3] + dy)
    return _hit(grown(p), q[1]) or _hit(p[1], grown(q))


def place_refs(board, near=2.0, far=3.0):
    """Show the reference of every assembled part except resistors and capacitors (REF_HIDE) on the
    silkscreen, next to the part (REF_BACK: on the back, under it). Candidate spots on a 0.2 mm grid (plus
    the row and column that centre the text on the part) are kept if the text stays on the board (0.3 mm
    from the edge), off all pads and vias (0.15 mm), off other silkscreen (0.15 mm; REF_WORD from a text
    in its reading direction) and off every part's body, and if it is strictly nearer to its own part
    than to any part of the same kind (same letter) or, on the top, to a REF_BACK part, so it cannot be
    read as theirs. Cost: distance to the part + 0.1 x distance between the centres + 0.5 if turned
    + 1.0 if nearer to a part of another kind. Spots up to `near` mm from the courtyard are used first;
    a part still without one then gets those up to `far` mm.
    Search: greedy over REF_TRIES shuffled orders; a part left over may take the spot of up to two placed
    labels that can move (REF_REPAIR spots each); then a small exact search (branch and bound) over a
    part and its blockers. Labels on the same side keep REF_WORD apart in their reading direction and
    0.2 mm across it. Returns the references that found no spot (left hidden); stage finish refuses a
    board with any."""
    full = _ref_candidates(board, far)
    todo = {r: (t, [c for c in cands if c[6] <= near]) for r, (t, cands) in full.items()}

    def conflicts(placed, c, skip=()):
        return [r for r, p in placed.items() if r not in skip and p[5] == c[5] and
                _ref_close((c[3], c[4]), (p[3], p[4]))]

    def assign(order):
        placed, unplaced = {}, []
        for ref in order:
            pick = next((c for c in todo[ref][1] if not conflicts(placed, c)), None)
            if pick is None:
                unplaced.append(ref)
            else:
                placed[ref] = pick
        return placed, unplaced

    def repair(placed, unplaced):
        """Give a label without a spot one whose blockers (at most two placed labels) can move elsewhere."""
        for ref in list(unplaced):
            for c in todo[ref][1][:REF_REPAIR]:
                block = conflicts(placed, c)
                if not block or len(block) > 2:
                    continue
                saved = {b: placed.pop(b) for b in block}
                placed[ref] = c
                for b in block:
                    alt = next((a for a in todo[b][1][:REF_REPAIR] if a is not saved[b] and
                                not conflicts(placed, a)), None)
                    if alt is None:
                        break
                    placed[b] = alt
                else:
                    unplaced.remove(ref)
                    break
                del placed[ref]
                for b in block:
                    placed.pop(b, None)
                placed.update(saved)
        return placed, unplaced

    def solve(placed, unplaced):
        """Re-place the labels without a spot together with every label in their way: a depth-first
        branch-and-bound over their spots (the other labels stay) that leaves the fewest labels out."""
        hard = [r for r in unplaced if todo[r][1]]
        if not hard:
            return placed, unplaced
        group = set(hard)
        for r in hard:
            for c in todo[r][1][:REF_REPAIR]:
                block = conflicts(placed, c)
                if len(block) <= 3:
                    group.update(block)
        fixed = {r: p for r, p in placed.items() if r not in group}
        # each label's current spot first, so the search starts from the present placement
        cands = {r: ([placed[r]] if r in placed else []) +
                 [c for c in todo[r][1][:REF_REPAIR] if not conflicts(fixed, c) and c is not placed.get(r)]
                 for r in group}
        order = sorted(group, key=lambda r: (len(cands[r]), r))
        cur, best, nodes = {}, [len(hard), None], [0]

        def dfs(i, out):
            nodes[0] += 1
            if out >= best[0] and best[1] is not None or nodes[0] > 300000:
                return
            if i == len(order):
                best[0], best[1] = out, dict(cur)
                return
            for c in cands[order[i]]:
                if not conflicts(cur, c):
                    cur[order[i]] = c
                    dfs(i + 1, out)
                    del cur[order[i]]
                    if best[0] == 0 and best[1] is not None:
                        return
            dfs(i + 1, out + 1)                          # leave this one out

        dfs(0, 0)
        if best[1] is None or best[0] >= len([r for r in unplaced if todo[r][1]]):
            return placed, unplaced
        fixed.update(best[1])
        return fixed, [r for r in unplaced if r not in best[1]] + [r for r in group if r not in best[1] and r not in unplaced]

    def score(res):
        return (len(res[1]), sum(c[0] for c in res[0].values()))

    # fewest spots first, then shuffled orders (fixed seed); the best result is repaired
    best = assign(sorted(todo, key=lambda r: (len(todo[r][1]), r)))
    rnd = random.Random(1)
    for _ in range(REF_TRIES):
        res = assign(sorted(todo, key=lambda r: (len(todo[r][1]) * rnd.uniform(0.5, 2.0), r)))
        if score(res) < score(best):
            best = res
    placed, unplaced = best
    for _ in range(3):
        n = len(unplaced)
        placed, unplaced = repair(placed, unplaced)
        if not unplaced or len(unplaced) == n:
            break
    placed, unplaced = solve(placed, unplaced)
    if unplaced:                                  # the rest may go up to `far` from their part
        for r in unplaced:
            todo[r] = full[r]
        placed, unplaced = solve(placed, unplaced)
    best = (score((placed, unplaced)), placed, unplaced)
    _, placed, unplaced = best
    for ref, (t, _) in todo.items():
        if ref in placed:
            px, py, ang = placed[ref][1:4]
            t.SetTextAngleDegrees(ang)
            t.SetPosition(V(px, py))
        else:
            t.SetVisible(False)
    return sorted(unplaced)


def stage_finish():
    pcbnew.KIID.SeedGenerator(SEED + 2000)
    board = pcbnew.LoadBoard(PCB)
    for z in [z for z in board.Zones() if z.GetLayer() == pcbnew.F_Cu]:
        board.Remove(z)
    # top GND pour with a hole over the core regulator (its ground joins the plane only at its own vias)
    o = add_zone(board, '/GND', pcbnew.F_Cu).Outline()
    o.NewHole()
    for x, y in REG_KEEPOUT:
        p = V(x, y)
        o.Append(p.x, p.y, -1, 0)
    add_reg_zones(board)
    for ref, num in ZONE_SOLID_PADS:
        board.FindFootprintByReference(ref).FindPadByNumber(num).SetLocalZoneConnection(pcbnew.ZONE_CONNECTION_FULL)
    fill(board)
    n = stitch(board)
    fill(board)
    # Top-pour fragments with no via would be removed as islands before rescue_islands() could see
    # them (e.g. the copper between the sensor lines), so they are kept while looking for via spots;
    # fragments too small for a via are removed again by the final fill.
    ztop = main_pour(board, pcbnew.F_Cu)
    ztop.SetIslandRemovalMode(pcbnew.ISLAND_REMOVAL_MODE_NEVER)
    fill(board)
    n2 = 0
    for _ in range(3):
        k = rescue_islands(board)
        n2 += k
        fill(board)
        if not k:
            break
    ztop.SetIslandRemovalMode(pcbnew.ISLAND_REMOVAL_MODE_ALWAYS)
    fill(board)
    # drill/place origin = bottom-left board corner: Gerber, drill and CPL share positive coordinates
    board.GetDesignSettings().SetAuxOrigin(V(XL, H))
    board.GetDesignSettings().SetGridOrigin(V(XL, H))
    pcbnew.SaveBoard(PCB, board)
    # DRC and ERC checks that KiCad ignores by default are switched on, so the reports cover every check
    # (keep simulation_model_issue ignored since KiCad symbols carry no SPICE models)
    pro = PCB[:-10] + '.kicad_pro'
    with open(pro, encoding='utf-8') as f:
        d = json.load(f)
    sev = d['board']['design_settings']['rule_severities']
    for k, v in sev.items():
        if v == 'ignore':
            sev[k] = 'warning'
    erc_sev = d.get('erc', {}).get('rule_severities', {})
    for k in ('footprint_filter', 'four_way_junction', 'single_global_label'):
        if erc_sev.get(k) == 'ignore':
            erc_sev[k] = 'warning'
    with open(pro, 'w', encoding='utf-8', newline=chr(10)) as f:
        json.dump(d, f, indent=2)
        f.write(chr(10))
    print('stitching vias: %d grid + %d island' % (n, n2))
    cut, hidden = ref_conflicts(board)
    if cut or hidden:
        raise SystemExit('reference labels: cut by a via %s, hidden %s' % (cut, hidden))


# KiCad assigns random UUIDs to new items and the Specctra export orders items by them, so the
# autorouter result depends on them. Seeding the UUID generator makes every stage reproducible;
# SEED was chosen by trying several values (tools/try_seeds.sh) and keeping a DRC-clean result.
SEED = 1


def main():
    global SEED
    args = [a for a in sys.argv[1:] if not a.startswith('--seed=')]
    for a in sys.argv[1:]:
        if a.startswith('--seed='):
            SEED = int(a[7:])
    stage = args[0] if args else 'place'
    if stage not in ('place', 'route', 'finish', 'all'):
        raise SystemExit('unknown stage %r (expected place, route, finish, or all)' % (stage,))
    pcbnew.KIID.SeedGenerator(SEED)
    if stage in ('place', 'all'):
        stage_place()
    if stage in ('route', 'all'):
        stage_route()
    if stage in ('finish', 'all'):
        stage_finish()


if __name__ == '__main__':
    main()
