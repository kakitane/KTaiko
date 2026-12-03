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
"""
import json
import math
import os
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
FREEROUTING = os.path.expanduser('~/.kicad-mcp/freerouting.jar')

MM = pcbnew.FromMM
OX, OY = 100.0, 100.0          # board top-left corner in KiCad coordinates (mm)
W, H, RC = 41.5, 48.0, 1.0     # board size and corner radius (mm)
REV = '0.3'                    # board revision (silkscreen, title block)
UX = 21.95                     # centre line shared by USB-C (top edge) and J1 (bottom edge)
XL, XR = UX - W / 2, UX + W / 2   # board left / right edge in the placement coordinates
SWX = XL + 5.65                # button column; the case's MODE flexure needs this distance to the edge


def V(x, y):
    return pcbnew.VECTOR2I(MM(OX + x), MM(OY + y))


# ------------------------------------------------------------------ design rules (JLCPCB 2-layer, standard process)
RULES = dict(min_clearance=0.15, min_track_width=0.15, min_via_diameter=0.6, min_through_hole_diameter=0.3,
             min_via_annular_width=0.15, min_copper_edge_clearance=0.3, min_hole_clearance=0.25,
             min_hole_to_hole=0.5, min_silk_clearance=0.0, min_text_height=0.8, min_text_thickness=0.15)
NETCLASSES = {
    #  name     track  clearance via_d via_drill  nets
    'Default': (0.20, 0.15, 0.65, 0.3, []),
    'Power':   (0.25, 0.15, 0.65, 0.3, ['/+3V3', '/DVDD', '/AVDD', '/VBIAS']),
    'VBUS':    (0.40, 0.15, 0.65, 0.3, ['/VBUS', '/VBUS_F']),
    'GND':     (0.25, 0.15, 0.65, 0.3, ['/GND']),
    'USB':     (0.20, 0.15, 0.65, 0.3, ['/UDP', '/UDM', '/USB_DP', '/USB_DM']),
}
# Router vias are 0.65 mm: with the 0.15 mm copper clearance the autorouter then also keeps the
# 0.5 mm hole-to-hole rule, which freerouting does not know about.

# ------------------------------------------------------------------ placement (board-local mm, rotation deg CCW, side)
# Board: USB-C on the top edge, sensor header J1 on the opposite (bottom) edge, so both cables leave
# in a straight line (same orientation as HIDtaiko). The MCU (RP2354A) has its USB pins towards the USB-C,
# the core regulator (L1 / CIN / COUT) at its top right exactly as on the Raspberry Pi RP2350A Minimal
# board, the crystal under XIN/XOUT, and the ADC pins (GPIO26-29, right side) feed one analog column per
# channel below-right of the MCU; the sensor lines run from the column feet straight into J1. Signals stay
# on the top layer, so the bottom layer is an almost unbroken ground plane.
# RP[1] is 0.6 mm lower than the analog section expects (the ADC lines step up 0.6 mm on their way out):
# that leaves room between the USB ESD part U1 and the inductor for U1's ground via and the D- line.
RP = (20.0, 22.4)


def RL(dx, dy):
    """Board point at (dx, dy) from the MCU centre: the coordinates of the Raspberry Pi Minimal board."""
    return (round(RP[0] + dx, 4), round(RP[1] + dy, 4))


PLACE = {
    # USB / power
    'J2': (UX, 3.15, 180, 'F'),          # shell front 0.5 mm past the top edge
    'U1': (UX, 11.44, 90, 'F'),          # USBLC6: UDP column left, UDM column right (flow-through)
    'R3': RL(-1.1, -7.8) + (270, 'F'),   # 27R in D+ (pin 1 top), left of the inductor (Minimal board x)
    'R4': RL(-0.1, -7.8) + (270, 'F'),   # 27R in D-
    'R2': (18.6, 9.6, 180, 'F'),         # CC2 5.1k
    'R1': (25.3, 10.4, 270, 'F'),        # CC1 5.1k
    'R22': (33.6, 5.0, 0, 'F'),          # VBUS hot-plug damping 2.2R
    'C1': (30.2, 5.0, 0, 'F'),           # VBUS 10uF
    'U2': (30.2, 9.0, 0, 'F'),           # LDO
    'C2': (30.2, 12.6, 0, 'F'),          # +3V3 10uF
    'U3': (RP[0], RP[1], 0, 'F'),
    # core regulator, Raspberry Pi Minimal board positions relative to the MCU (L1 dot towards the MCU)
    'L1': RL(2.0, -7.2) + (0, 'F'),
    'C10': RL(2.0, -4.61) + (0, 'F'),    # CIN  (+3V3 left, GND right)
    'C11': RL(2.0, -5.55) + (0, 'F'),    # COUT (DVDD left, GND right)
    'C26': RL(4.2, -5.05) + (270, 'F'),  # VREG_AVDD filter C (VREG_AVDD top)
    'R23': RL(4.2, -6.9) + (270, 'F'),   # VREG_AVDD filter R (+3V3 top)
    # decoupling, one capacitor per supply pin
    'C9': (16.9, 15.15, 90, 'F'),        # USB_OTP_VDD pin 53 (+3V3 bottom)
    'C18': RL(-2.1, -7.25) + (90, 'F'),  # QSPI_IOVDD pin 54 (Minimal board x)
    'C3': (14.9, 18.8, 180, 'F'),        # IOVDD pin 1 (+3V3 right)
    'C12': (14.9, 21.8, 180, 'F'),       # DVDD pin 6 (DVDD right)
    'C4': (14.95, 23.9, 90, 'F'),        # IOVDD pin 11 (+3V3 bottom)
    'C5': (14.95, 25.8, 90, 'F'),        # IOVDD pin 20 (on the line from pin 20 round the corner to pin 11)
    'C25': (20.0, 28.6, 270, 'F'),       # second COUT at DVDD pin 23 (DVDD top)
    'C24': (20.98, 28.6, 270, 'F'),      # DVDD pin 23 100nF
    'C6': (23.7, 27.15, 270, 'F'),       # IOVDD pin 30 (+3V3 top)
    'C7': (25.0, 25.3, 90, 'F'),         # IOVDD pin 38 (+3V3 bottom; GND via shared with C13)
    'C13': (25.0, 22.8, 270, 'F'),       # DVDD pin 39
    'C8': (25.65, 18.7, 0, 'F'),          # IOVDD pin 45 (+3V3 left)
    'R5': (28.6, 18.1, 270, 'F'),        # AVDD filter 10R (+3V3 top, AVDD bottom)
    'C15': (30.5, 18.9, 0, 'F'),         # AVDD 100nF
    'C14': (31.0, 16.9, 0, 'F'),         # AVDD 1uF
    'R6': (23.6, 30.3, 270, 'F'),        # RUN pull-up (+3V3 top, RUN bottom)
    # crystal under XIN/XOUT (pins 21/22): XIN pad top-left, XTAL_O pad bottom-right via R7 on its right
    'Y1': (16.6, 29.15, 270, 'F'),
    'R7': (18.9, 28.6, 270, 'F'),
    'C16': (13.8, 28.05, 180, 'F'),
    'C17': (18.9, 31.2, 270, 'F'),
    # BOOT strap (QSPI_SS): pull-up and the 1k to the BOOT switch
    'R8': (8.3, 10.6, 180, 'F'),
    'R9': (SWX - 3.0, 13.3, 270, 'F'),   # straight above SW1's left pin-1 pad
    # buttons in one column at the left edge (the case has a pin hole / flexure above each)
    'SW1': (SWX, 20.5, 0, 'F'),          # BOOT
    'SW2': (SWX, 27.5, 0, 'F'),          # MODE
    'SW3': (SWX, 34.5, 0, 'F'),          # RESET
    # mode LEDs below the button column: their lines run down under the switch bodies (the switches'
    # duplicate pads are joined inside the part, so no copper has to cross them)
    'R11': (7.3, 39.2, 0, 'F'),
    'D2': (10.4, 40.4, 180, 'F'),
    'R10': (12.2, 42.4, 0, 'F'),
    'D1': (14.4, 40.4, 180, 'F'),
    # sensor connector (odd pins = sensor +, farther from the edge; body at the bottom edge)
    'J1': (UX + 3.81, H - 6.8, 270, 'F'),  # pins point down, centred on UX; pin 7 (CH0) leftmost
    # mounting holes
    'H1': (XL + 4.0, 4.0, 0, 'F'),
    'H2': (XR - 4.0, 4.0, 0, 'F'),
    'H3': (XL + 4.0, H - 4.0, 0, 'F'),
    'H4': (XR - 4.0, H - 4.0, 0, 'F'),
}
# analog front end: one column per channel right of / below the MCU (CH0 nearest, CH3 outermost, the
# order of GPIO26..29 on the MCU and of the J1 columns), signal flowing downwards towards J1.
# Column k is centred on the 22k at AFE_X[k]:
#   470pF (AIN | GND) on top, BAT54S below it to the right (AIN pin on top), 22k (AIN top, SEN bottom),
#   1M to the right of the 22k (VBIAS top, SEN bottom).
# The AIN line comes down at AFE_X[k]. Two buses run under the bodies of the 22k resistors (between
# their pads): +3V3 for the BAT54S and VBIAS for the 1M resistors, so neither needs a via.
AFE_X = [25.8 + 4.1 * k for k in range(4)]
AFE_YB = 28.0                  # bus centre line = 22k centre
for k in range(4):
    x = AFE_X[k]
    PLACE['C%d' % (20 + k)] = (x + 1.6, AFE_YB - 6.6, 0, 'F')
    PLACE['D%d' % (3 + k)] = (x + 2.1, AFE_YB - 3.8, 90, 'F')
    PLACE['R%d' % (18 + k)] = (x, AFE_YB, 90, 'F')
    PLACE['R%d' % (14 + k)] = (x + 2.05, AFE_YB + 1.55, 270, 'F')
# VBIAS divider below the right end of the buses (+3V3 comes down the right edge from the regulator).
# The pads keep 1.2 mm from the board edge (like the other parts there): a part closer to the edge can
# crack when JLC's panel rails are broken off.
PLACE.update({
    'R12': (41.0, 33.4, 270, 'F'),       # +3V3 top, VBIAS bottom
    'R13': (41.0, 36.5, 270, 'F'),       # VBIAS top, GND bottom
    'C19': (39.2, 35.0, 270, 'F'),       # VBIAS top (level with R12's VBIAS pad), GND bottom
})
# test pads on the bottom side (pogo-pin access for programming / measurement)
# TP1 VBUS next to the regulator, TP2 under the +3V3 line to the analog section, TP4 VBIAS next to the
# bias divider, TP7/TP6/TP5 RUN/SWDIO/SWCLK + TP3 GND in one row under the SWD lines (programming jig).
TPY = 35.0
PLACE.update({
    'TP1': (33.6, 5.0, 0, 'B'), 'TP2': (35.0, 15.3, 0, 'B'), 'TP4': (38.8, 34.6, 0, 'B'),
    'TP7': (12.0, TPY, 0, 'B'), 'TP6': (14.5, TPY, 0, 'B'), 'TP5': (17.0, TPY, 0, 'B'), 'TP3': (19.5, TPY, 0, 'B'),
})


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
# MCU exposed pad: 3x3 ground vias to the bottom plane
for i in (-1, 0, 1):
    for j in (-1, 0, 1):
        PREVIAS.append(('/GND', RP[0] + i * 1.0, RP[1] + j * 1.0))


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
_route('/UDP', USBW, P_('U1', '1'), (21.0, 12.4), (19.3, 12.4), (18.9, 12.8), P_('R3', '1'), chamfer=0)
_gnd_via(21.95, 13.5, ('U1', '2'))
_route('/UDM', USBW, P_('U1', '3'), (22.9, 13.79), (22.6, 14.09), P_('R4', '1'), chamfer=0)
_route('/USB_DP', 0.15, P_('R3', '2'), RL(-1.1, -5.5), RL(0.4, -4.0), P_('U3', '52'), chamfer=0)
_route('/USB_DM', 0.15, P_('R4', '2'), RL(-0.1, -4.95), RL(0.775, -4.075), P_('U3', '51'), chamfer=0)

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
_route('/GND', 0.4, P_('C26', '2'), RL(4.2, -4.2), RL(3.85, -3.85), chamfer=0)                 # CFILT's own via
PREVIAS.append(('/GND',) + RL(3.85, -3.85))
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

# --- top side: pins 53/54 (+3V3) up the 45-degree line below D+ to C18 / C9 (as the Minimal board), on to
# the BOOT pull-up R8 above the QSPI_SS line, and by a bottom-layer jumper to C2 and to the left column
_route('/+3V3', 0.15, P_('U3', '53'), RL(0.0, -3.9), RL(-0.4, -4.3), chamfer=0)
_route('/+3V3', 0.15, P_('U3', '54'), RL(-0.4, -4.3), RL(-2.1, -6.0), P_('C18', '1'), chamfer=0)
_route('/+3V3', 0.25, P_('C18', '1'), P_('C9', '1'), (16.2, 15.63))
_route('/GND', 0.25, P_('C18', '2'), P_('C9', '2'))
_gnd_via(17.42, 13.85, ('C18', '2'))
_route('/+3V3', 0.25, (16.2, 15.63), (11.5, 10.93), (9.6, 10.93), P_('R8', '1'), chamfer=0)
# QSPI_SS: 45 degrees up-left from pin 60, then along y = 12.475 to the BOOT resistor R9; R8 pulls it up
_route('/QSPI_SS', 0.2, P_('U3', '60'), RL(-2.8, -4.0), (11.275, 12.475), P_('R9', '1'), chamfer=0)
_route('/QSPI_SS', 0.2, (7.475, 12.475), P_('R8', '2'))
_route('/BOOT_SW', 0.2, P_('R9', '2'), _sw_pad('SW1', 'L', '1'))
# +3V3 jumpers on the bottom layer: C2 -> C9/C18 (under U1) and on down to pin 1 (C3) and the left column
_route('/+3V3', 0.25, (28.5, 12.4), P_('C2', '1'))
_route('/+3V3', 0.3, (28.5, 12.4), (27.8, 11.7), (16.9, 11.7), (16.2, 12.4), (16.2, 15.63), (15.6, 18.05),
       (15.55, 22.75), layer='B', chamfer=0)
PREVIAS += [('/+3V3', 28.5, 12.4), ('/+3V3', 16.2, 15.63), ('/+3V3', 15.6, 18.05), ('/+3V3', 15.55, 22.75)]
# --- left side: pin 1 -> C3, pin 6 (DVDD) -> C12; pin 11 and, round the bottom-left corner, pin 20 share
# one +3V3 line with C4 / C5 beside it; MODE and the two LED lines run left and down under the switch bodies
_route('/+3V3', 0.2, P_('U3', '1'), (15.9, 19.6), P_('C3', '1'), chamfer=0)
_route('/+3V3', 0.2, (15.6, 18.05), (15.38, 18.6), chamfer=0)
_gnd_via(13.65, 18.8, ('C3', '2'))
_route('/DVDD', 0.2, P_('U3', '6'), (16.05, 21.6), (15.85, 21.8), P_('C12', '1'), chamfer=0)
_gnd_via(13.65, 21.8, ('C12', '2'))
_route('/+3V3', 0.2, (15.55, 22.75), (15.85, 23.05), (15.85, 26.25), (16.15, 26.55), (18.6, 26.55),
       (18.8, 26.35), P_('U3', '20'), chamfer=0)
_route('/+3V3', 0.2, P_('U3', '11'), (15.85, 23.6))
_route('/+3V3', 0.2, P_('C4', '1'), (15.85, 24.38))
_route('/+3V3', 0.2, P_('C5', '1'), (15.85, 26.25))
_gnd_via(14.15, 23.42, ('C4', '2'))
_gnd_via(14.15, 25.32, ('C5', '2'))
_route('/MODE_BTN', 0.2, P_('U3', '2'), (SWX - 2.15, RP[1] - 2.4), (SWX - 2.15, _sw_pad('SW2', 'L', '1')[1]),
       _sw_pad('SW2', 'L', '1'))
_route('/LED_PC', 0.2, P_('U3', '3'), (SWX - 1.65, RP[1] - 2.0), (SWX - 1.65, 39.7), (SWX - 0.05, 41.3),
       (10.275, 41.3), P_('R10', '1'))
_route('/LED_SW', 0.2, P_('U3', '4'), (SWX - 0.45, RP[1] - 1.6), (SWX - 0.45, 39.2), P_('R11', '1'))
_route('/LED_SW_A', 0.2, P_('R11', '2'), (8.4, 39.2), P_('D2', '2'))
_route('/LED_PC_A', 0.2, P_('R10', '2'), (13.61, 41.815), P_('D1', '2'))
_gnd_via(11.2, 38.95, ('D2', '1'))
_gnd_via(15.2, 38.95, ('D1', '1'))
for sw in ('SW1', 'SW2', 'SW3'):
    p = _sw_pad(sw, 'R', '2')
    _gnd_via(p[0] + 1.0, p[1])
    _route('/GND', 0.3, p, (p[0] + 1.0, p[1]))
# --- bottom edge: XIN/XOUT to the crystal on the left, DVDD pin 23 straight down to C25 / C24,
# SWCLK/SWDIO/RUN (0.15 mm) 45 degrees to the right, down and back left under the crystal to the test pads /
# RESET; pin 30 (+3V3) right to the pin-38 line
_route('/XIN', 0.2, P_('U3', '21'), (19.2, 26.95), (15.75, 26.95), P_('Y1', '1'), chamfer=[0.3, 0.5])
_route('/XIN', 0.2, P_('Y1', '1'), P_('C16', '1'))
_route('/XOUT', 0.2, P_('U3', '22'), (19.6, 27.4), P_('R7', '1'), chamfer=0)
_route('/XTAL_O', 0.2, P_('R7', '2'), (18.9, 29.75), (18.4, 30.25), P_('Y1', '3'), chamfer=0)
_route('/XTAL_O', 0.2, (18.9, 29.75), P_('C17', '1'))
_route('/GND', 0.2, P_('Y1', '4'), P_('Y1', '2'))                                # through the crystal's centre
_gnd_via(15.75, 31.6, ('Y1', '2'))
_gnd_via(12.5, 28.05, ('C16', '2'))
_gnd_via(17.95, 31.75, ('C17', '2'))
_route('/DVDD', 0.2, P_('U3', '23'), P_('C25', '1'))
_route('/DVDD', 0.2, (20.0, 27.6), (20.5, 28.1), P_('C24', '1'), chamfer=0)
_route('/GND', 0.25, P_('C25', '2'), (20.49, 29.85), P_('C24', '2'), chamfer=0)
PREVIAS.append(('/GND', 20.49, 29.85))
SWD_Y = (32.5, 33.1, 33.7)     # SWCLK, SWDIO, RUN back to the left
_route('/SWCLK', 0.15, P_('U3', '24'), (20.4, 26.6), (21.55, 27.75), (21.55, SWD_Y[0]), (17.0, SWD_Y[0]),
       chamfer=[None, None, 0.5])
_route('/SWDIO', 0.15, P_('U3', '25'), (20.8, 26.45), (21.9, 27.55), (21.9, SWD_Y[1]), (14.5, SWD_Y[1]),
       chamfer=[None, None, 0.5])
_route('/RUN', 0.15, P_('U3', '26'), (21.2, 26.35), (22.25, 27.4), (22.25, SWD_Y[2]), (SWX + 3.6, SWD_Y[2]),
       _sw_pad('SW3', 'R', '1'), chamfer=[None, None, 0.5, None])
_route('/RUN', 0.15, (22.25, PLACE['R6'][1] + 0.825), P_('R6', '2'))
for net, x, y, tp in (('/SWCLK', 17.0, SWD_Y[0], 'TP5'), ('/SWDIO', 14.5, SWD_Y[1], 'TP6'),
                      ('/RUN', 12.0, SWD_Y[2], 'TP7')):
    PREVIAS.append((net, x, y))
    _route(net, 0.25, (x, y), P_(tp, '1'), layer='B')
_gnd_via(20.7, TPY)
_route('/GND', 0.25, (20.7, TPY), P_('TP3', '1'), layer='B')
# --- right side: pin 39 (DVDD) -> C13, pin 38 (+3V3) right and down the line that pins 30 and the analog
# +3V3 bus join, with C7 / C6 / R6 on it; pin 45 -> C8, pin 44 (AVDD) up over the ADC lines to R5
_route('/DVDD', 0.2, P_('U3', '39'), (24.7, 22.0), P_('C13', '1'), chamfer=0)
_gnd_via(25.0, 24.05, ('C13', '2'))
_route('/GND', 0.3, P_('C7', '2'), (25.0, 24.05))
_route('/+3V3', 0.2, P_('U3', '38'), (24.0, 22.4), (24.3, 22.7), (24.3, 27.3), chamfer=0)
_route('/+3V3', 0.2, P_('C7', '1'), (24.3, 25.78))
_route('/+3V3', 0.2, P_('U3', '30'), (22.8, 26.35), (23.0, 26.55), (23.7, 26.55), (24.3, 26.55), chamfer=0)
_gnd_via(23.7, 28.4, ('C6', '2'))
_route('/+3V3', 0.2, (24.575, 27.5725), (24.575, 29.25), (24.35, 29.475), P_('R6', '1'), chamfer=0)
_route('/+3V3', 0.15, P_('U3', '45'), (24.05, 19.6), (24.6, 19.05), P_('C8', '1'), chamfer=0)
_gnd_via(26.9, 18.7, ('C8', '2'))
_route('/AVDD', 0.2, P_('U3', '44'), (24.15, 20.0), (24.8, 19.35), (28.3, 19.35), P_('R5', '2'), chamfer=0)
# --- analog front end (see AFE_X): AINk leaves pin 40+k, steps up 0.6 mm (the upper lines first), runs
# along y = 21.0 - 0.4k and down at AFE_X[k] (AIN0 goes straight); the +3V3 bus (y = AFE_YB - 0.155) and
# the VBIAS bus (y = AFE_YB + 0.155), 0.15 mm wide, pass between the pads of the 22k resistors; the SEN
# lines run as parallel 45-degree lines into J1.
_YP, _YV = AFE_YB - 0.155, AFE_YB + 0.155
_JOG_X = {1: 25.2, 2: 24.85, 3: 24.5}
for k in range(4):
    x, yf = AFE_X[k], 21.0 - 0.4 * k
    ain = '/AIN%d' % k
    if k == 0:
        _route(ain, 0.2, P_('U3', '40'), (x, yf + 0.6), P_('R18', '2'), chamfer=0.6)
        _route(ain, 0.2, (x, yf + 0.6), P_('C20', '1'))
    else:
        yp = yf + 0.6
        _route(ain, 0.2, P_('U3', str(40 + k)), (_JOG_X[k], yp), (_JOG_X[k] + 0.6, yf), (x, yf),
               P_('R%d' % (18 + k), '2'), chamfer=[None, None, 0.6])
        _route(ain, 0.2, (x, PLACE['C%d' % (20 + k)][1]), P_('C%d' % (20 + k), '1'))
    _route(ain, 0.2, (x, AFE_YB - 4.7375), P_('D%d' % (3 + k), '3'))
    _gnd_via(x + 3.4, PLACE['C%d' % (20 + k)][1], ('C%d' % (20 + k), '2'))
    _gnd_via(x + 1.25, AFE_YB - 1.7, ('D%d' % (3 + k), '1'))
    if k < 3:
        _route('/+3V3', 0.15, P_('D%d' % (3 + k), '2'), (x + 3.05, _YP))
    _route('/SEN%d' % k, 0.2, P_('R%d' % (14 + k), '2'), (x, AFE_YB + 2.4625))
    _route('/VBIAS', 0.15, (x + 2.05, _YV), P_('R%d' % (14 + k), '1'))
# the VBIAS bus has a vertex in each 1M pad (KiCad joins a track to a pad only at a track end)
_route('/VBIAS', 0.15, *[(x + 2.05, _YV) for x in AFE_X], (41.1, _YV), (41.1, 31.1), (40.2, 32.0), (40.2, 34.225))
_route('/SEN0', 0.2, P_('R18', '1'), (25.8, 31.5), (18.14, 39.16), P_('J1', '7'))
# (SEN1-3 turn where their 1M joins, at the height of the 1M's SEN pad)
_YS = AFE_YB + 2.4625
_route('/SEN1', 0.2, P_('R19', '1'), (29.9, _YS), (20.68, _YS + 29.9 - 20.68), P_('J1', '5'))
_route('/SEN2', 0.2, P_('R20', '1'), (34.0, _YS), (34.0 - (38.4 - _YS), 38.4), (23.22, 38.4), P_('J1', '3'))
_route('/SEN3', 0.2, P_('R21', '1'), (38.1, _YS), (38.1 - (39.0 - _YS), 39.0), (25.76, 39.0), P_('J1', '1'))
# +3V3 from the regulator: C2 -> R5 (AVDD filter), left along y = 14 to the VREG_AVDD filter R23 and down to
# C8 (pin 45), right along y = 14 / down the right edge to the BAT54S of CH3 (start of the +3V3 bus) and the
# VBIAS divider; the bus ends at the pin-38 line
_route('/+3V3', 0.25, P_('C2', '1'), (29.425, 17.275), P_('R5', '1'))
_route('/+3V3', 0.25, (29.425, 14.0), (25.17, 14.0), (24.45, 14.0), (24.2, 14.25), P_('R23', '1'), chamfer=0)
_route('/+3V3', 0.2, (25.17, 14.0), P_('C8', '1'), chamfer=0)
_route('/+3V3', 0.25, (29.425, 14.0), (42.2, 14.0), (42.2, 25.138), P_('D6', '2'))
_route('/+3V3', 0.25, (42.2, 25.138), (41.9, 25.438), (41.9, 32.575), P_('R12', '1'))   # 0.7 mm from the edge
_route('/VBIAS', 0.25, P_('C19', '1'), (40.2, 34.225), P_('R12', '2'))   # (40.2, 34.225): end of the VBIAS bus
_route('/VBIAS', 0.25, P_('R12', '2'), P_('R13', '1'))
PREVIAS.append(('/VBIAS', 39.2, 33.2))
_route('/VBIAS', 0.25, P_('C19', '1'), (39.2, 33.2))
_route('/VBIAS', 0.25, (39.2, 33.2), P_('TP4', '1'), layer='B')
_gnd_via(41.0, 38.3, ('R13', '2'))
_gnd_via(39.2, 37.15, ('C19', '2'))      # below TP4's label on the bottom side
_gnd_via(31.9, 12.6, ('C2', '2'))
_route('/+3V3', 0.4, P_('U2', '2'), (29.425, 10.4), P_('C2', '1'))
_route('/+3V3', 0.15, P_('D6', '2'), (AFE_X[3] + 3.05, _YP), (24.85, _YP), (24.3, 27.3))
PREVIAS.append(('/+3V3', 35.0, 14.0))                                    # TP2 under the +3V3 line
_route('/+3V3', 0.25, (35.0, 14.0), P_('TP2', '1'), layer='B')
# AVDD: R5 -> C15 -> C14
_route('/AVDD', 0.25, P_('R5', '2'), P_('C15', '1'), P_('C14', '1'))
_gnd_via(31.9, 18.9, ('C15', '2'))
_gnd_via(32.7, 16.9, ('C14', '2'))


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
    tb.SetTitle('KTaiko - piezo taiko drum to USB HID')
    tb.SetRevision(REV)
    tb.SetDate('2026-11-21')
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
        # reference designators live on the fabrication layer (assembly drawing), not on silkscreen:
        # the board is too dense for legible silk references next to 0402 parts.
        fp.Reference().SetVisible(False)
        for pad in fp.Pads():
            num = pad.GetNumber()
            if not num:
                continue
            n = padnet.get((ref, num))
            if n is not None:
                pad.SetNet(netobj[n])
    silkscreen(board)
    preroute(board)
    pcbnew.SaveBoard(PCB, board)
    print('placed %d footprints, %d nets' % (len(comps), len(nets)))
    return board


def silkscreen(board):
    S = pcbnew.F_SilkS
    add_text(board, 'KTaiko', 31.6, 42.6, 1.2, S, thick=0.2)
    add_text(board, 'rev ' + REV, 31.6, 44.2, 0.8, S)
    for ref, name in (('SW1', 'BOOT'), ('SW2', 'MODE'), ('SW3', 'RESET')):
        x, y = PLACE[ref][:2]
        add_text(board, name, x, y - 3.25, 0.8, S)
    # above the LEDs, clear of their cathode vias (a via would cut a hole in the letters)
    add_text(board, 'PC', PLACE['D1'][0], PLACE['D1'][1] - 2.3, 0.8, S)
    add_text(board, 'SW', PLACE['D2'][0], PLACE['D2'][1] - 2.3, 0.8, S)
    # sensor header: channel number above each column; sensor + is the row farther from the edge
    j1x, j1y = PLACE['J1'][0], PLACE['J1'][1]
    for k in range(4):
        add_text(board, str(k), j1x - 7.62 + k * 2.54, j1y - 1.9, 0.8, S)
    add_text(board, 'CH', j1x - 7.62 - 0.55, j1y - 1.9, 0.8, S, just=1)
    add_text(board, '+', j1x - 7.62 - 1.05, j1y, 0.8, S, just=1)
    add_text(board, 'GND', j1x - 7.62 - 1.05, j1y + 2.54, 0.8, S, just=1)
    B = pcbnew.B_SilkS
    for k in range(4):
        add_text(board, 'CH%d' % k, j1x - 7.62 + k * 2.54, j1y - 2.0, 0.8, B, angle=90)
    tp_names = ['VBUS', '3V3', 'GND', 'VBIAS', 'SWCLK', 'SWDIO', 'RUN']
    for i, n in enumerate(tp_names):
        x, y = PLACE['TP%d' % (i + 1)][:2]
        if n == 'VBIAS':
            add_text(board, n, x - 1.0, y + 1.7, 0.8, B)
        else:
            add_text(board, n, x, y - 1.7 if n in ('VBUS', '3V3', 'SWDIO', 'GND') else y + 1.7, 0.8, B)
    add_text(board, 'KTaiko rev ' + REV, 32.2, 38.4, 0.8, B)
    add_text(board, 'SPDX: Apache-2.0', 32.2, 40.0, 0.8, B)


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
    for net, x, y in PREVIAS:
        for layer in ('F', 'B'):
            ends.setdefault((net, layer), []).append((x, y))
    segs = []
    for net, layer, width, xy, size, fine in routes:
        xy = _chamfer(xy, ends[(net, layer)], size, fine)
        segs += [(net, layer, width, a, b) for a, b in zip(xy, xy[1:])]
    for net, layer, width, a, b in segs:
        joints = [p for n, l, _, s, e in segs if n == net and l == layer for p in (s, e)]
        joints += [(x, y) for n, x, y in PREVIAS if n == net]
        for s, e in _split_at(a, b, joints):
            t = pcbnew.PCB_TRACK(board)
            t.SetStart(V(*s))
            t.SetEnd(V(*e))
            t.SetWidth(MM(width))
            t.SetLayer(pcbnew.F_Cu if layer == 'F' else pcbnew.B_Cu)
            t.SetNet(board.FindNet(net))
            t.SetLocked(True)
            board.Add(t)
    for net, x, y in PREVIAS:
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
        o.Append(MM(OX + x), MM(OY + y))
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
            x, y = RL(dx, dy)
            o.Append(MM(OX + x), MM(OY + y))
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
    os.makedirs(WORK, exist_ok=True)
    dsn = os.path.join(WORK, 'ktaiko.dsn')
    ses = os.path.join(WORK, 'ktaiko.ses')
    if os.path.exists(ses):
        os.remove(ses)
    if not pcbnew.ExportSpecctraDSN(board, dsn):
        raise SystemExit('DSN export failed')
    # Offer the router only the 0.65 mm via (the 0.6 mm padstack exists for the fixed hand-placed vias)
    with open(dsn, encoding='utf-8') as f:
        d = f.read()
    d = d.replace('(via "Via[0-1]_650:300_um" "Via[0-1]_600:300_um")', '(via "Via[0-1]_650:300_um")')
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
    cmd = ['java', '-jar', FREEROUTING, '-de', dsn, '-do', ses, '-mp', str(ROUTE_PASSES), '-mt', '1', '-l', 'en']
    print(' '.join(cmd))
    with open(os.path.join(WORK, 'freerouting.log'), 'w', encoding='utf-8') as log:
        subprocess.run(cmd, stdout=log, stderr=subprocess.STDOUT, check=True)
    if not pcbnew.ImportSpecctraSES(board, ses):
        raise SystemExit('SES import failed')
    # freerouting necks traces down when entering some pads; restore the rule minimum there
    nfix = 0
    for t in board.GetTracks():
        if t.GetClass() == 'PCB_TRACK' and t.GetWidth() < MM(RULES['min_track_width']):
            t.SetWidth(MM(RULES['min_track_width']))
            nfix += 1
    print('necked-down segments widened to the minimum: %d' % nfix)
    fill(board)
    pcbnew.SaveBoard(PCB, board)
    print('routed: %d tracks/vias' % len(board.GetTracks()))


ROUTE_PASSES = 30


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
    for d in board.GetDrawings():
        if d.GetClass() == 'PCB_TEXT' and d.GetLayer() in (pcbnew.F_SilkS, pcbnew.B_SilkS):
            bb = d.GetBoundingBox()
            out.append((pcbnew.ToMM(bb.GetLeft()) - OX - grow, pcbnew.ToMM(bb.GetTop()) - OY - grow,
                        pcbnew.ToMM(bb.GetRight()) - OX + grow, pcbnew.ToMM(bb.GetBottom()) - OY + grow))
    return out


def stitch(board, pitch=3.0, margin=1.0):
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
                if all(one.Contains(V(px, py)) for px, py in pts) and                         all(bmain.Contains(V(px, py)) for px, py in pts):
                    add_via(board, '/GND', x, y)
                    added += 1
                    done = True
                x += 0.1
            y += 0.1
    return added


# Pads whose top-pour thermal relief can only get one spoke (DRC starved_thermal) are joined to the
# pour solidly instead; filled in after looking at the DRC report of the chosen seed.
ZONE_SOLID_PADS = []                # none needed at present


def stage_finish():
    pcbnew.KIID.SeedGenerator(SEED + 2000)
    board = pcbnew.LoadBoard(PCB)
    for z in [z for z in board.Zones() if z.GetLayer() == pcbnew.F_Cu]:
        board.Remove(z)
    # top GND pour with a hole over the core regulator (its ground joins the plane only at its own vias)
    o = add_zone(board, '/GND', pcbnew.F_Cu).Outline()
    o.NewHole()
    for x, y in REG_KEEPOUT:
        o.Append(MM(OX + x), MM(OY + y), -1, 0)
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
    # DRC checks that KiCad ignores by default are switched on, so the report covers every check
    pro = PCB[:-10] + '.kicad_pro'
    with open(pro, encoding='utf-8') as f:
        d = json.load(f)
    sev = d['board']['design_settings']['rule_severities']
    for k, v in sev.items():
        if v == 'ignore':
            sev[k] = 'warning'
    with open(pro, 'w', encoding='utf-8', newline=chr(10)) as f:
        json.dump(d, f, indent=2)
        f.write(chr(10))
    print('stitching vias: %d grid + %d island' % (n, n2))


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
    pcbnew.KIID.SeedGenerator(SEED)
    if stage in ('place', 'all'):
        stage_place()
    if stage in ('route', 'all'):
        stage_route()
    if stage in ('finish', 'all'):
        stage_finish()


if __name__ == '__main__':
    main()
