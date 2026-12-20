# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

"""Analog front-end simulation for KTaiko (runs KiCad's bundled ngspice.dll via ctypes).

Checks, for the circuit in hardware/ktaiko.kicad_sch (R14-R21, C19-C23, C27-C30, D3-D10, R12/R13; bias 100k,
sensor capacitor 47nF, Rs=100k, Caf=100pF, VBIAS divider 1k/1k):
  1. Protection: ADC pin voltage stays inside the RP2354A absolute max (-0.5 V .. IOVDD+0.5 V; RP2350 datasheet
     14.9.1, the ADC pins are not 5 V tolerant)
     for piezo spikes of +/-60 V and +/-100 V on all 4 channels simultaneously.
  2. +3V3 rail rise caused by clamp current injected into a rail whose LDO cannot sink.
  3. Small-signal transfer (piezo EMF -> ADC pin) magnitude vs frequency.

Model assumptions (stated in the report, not measured):
  - D7-D10: bidirectional PWL TVS (9 V knee, 1 ohm, 15 pF). See protection_sweep.py for other knees.
  - Piezo = EMF source in series with Cp = 36 nF (piezo + cable, 35-36.5 nF per channel measured on a rev 0.3
    drum from the bias-resistor discharge time constant).
  - Hit waveform = damped sine, f0 = 2 kHz, tau = 1 ms, rise ~100 us.
  - BAT54 model: generic datasheet-fitted parameters (see .model below).
  - The TVS model is symmetric and uses a linear slope above the assumed knee.
    No TVS leakage, temperature or pulse lifetime model. See protection_sweep.py for alternatives.
  - +3V3 rail: ideal 3.3 V LDO that can only source (ideal diode), 10 uF (C2) + 5.5 uF local caps
    (C10 4.7 uF CIN + eight 100 nF), RP2354A load modelled as a 10 mA constant current (low end: the
    RP2350 datasheet 14.9.7.3 lists 11.7 mA for one core running CoreMark at 150 MHz; KTaiko also runs
    the second core, USB, ADC and DMA, and one LED; less load is the worst case for rail rise).
  - RP2354A internal pin ESD diodes are omitted (rail and input current sharing is unmodelled).
Usage:  python -I afe_sim.py [report_path]
"""
import ctypes
import math
import os
import sys

KICAD_BIN = os.environ.get('KICAD_BIN', os.path.join(os.environ.get('LOCALAPPDATA', ''), 'Programs', 'KiCad', '10.0', 'bin'))
os.environ.setdefault('SPICE_LIB_DIR', os.path.join(KICAD_BIN, '..', 'lib', 'ngspice'))
os.add_dll_directory(KICAD_BIN)
ng = ctypes.CDLL(os.path.join(KICAD_BIN, 'ngspice.dll'))

OUT = []
SendChar = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_void_p)
SendStat = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_void_p)
CtrlExit = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.c_int, ctypes.c_bool, ctypes.c_bool, ctypes.c_int, ctypes.c_void_p)


@SendChar
def _sendchar(s, i, p):
    t = s.decode(errors='replace')
    if t.startswith('stdout '):
        t = t[7:]
    elif t.startswith('stderr '):
        t = '[stderr] ' + t[7:]
    OUT.append(t)
    return 0


@SendStat
def _sendstat(s, i, p):
    return 0


@CtrlExit
def _exit(status, unload, quit_, i, p):
    return 0


ng.ngSpice_Init(_sendchar, _sendstat, _exit, None, None, None, None)


def run(lines, after_run=()):
    OUT.clear()
    lines = [s for l in lines for s in l.split('\n') if s.strip()]
    arr = (ctypes.c_char_p * (len(lines) + 1))(*[l.encode() for l in lines], None)
    ng.ngSpice_Circ(arr)
    ng.ngSpice_Command(b'run')
    for cmd in after_run:
        ng.ngSpice_Command(cmd.encode('ascii'))
    res = list(OUT)
    ng.ngSpice_Command(b'remcirc')
    return res


UNPROTECTED = """
.subckt afe emf vbias v33
Cp emf sen 36n
Cs sen 0 47n
Rb sen vbias 100k
Rs sen ain 100k
Caf ain 0 100p
Dlo 0 ain BAT54
Dhi ain v33 BAT54
.ends
"""


def channel(knee=9):
    if not knee:
        return UNPROTECTED
    return UNPROTECTED.replace('.ends', f'''Ctvs sen 0 15p
Btvs sen 0 I=(max(0,v(sen)-{knee})+min(0,v(sen)+{knee}))/1
.ends''')


CHANNEL = channel()
MODEL = ".model BAT54 D(IS=2u RS=0.8 N=1.05 CJO=10p M=0.33 VJ=0.4 BV=30 IBV=10u EG=0.69 XTI=2)"
BIAS = """
R12 v33 vbias 1k
R13 vbias 0 1k
C19 vbias 0 1u
"""
RAIL = """
Vldo ldo 0 3.3
Sideal ldo v33 ldo v33 SW1
.model SW1 SW(VT=0 VH=0 RON=0.05 ROFF=1e9)
C2 v33 0 10u
Cdec v33 0 5.5u
Iload v33 0 10m
"""


def tran(peak, iload='10m'):
    # damped sine with ~100 us attack via exp envelope difference; same EMF on all 4 channels
    # max of sin(2*pi*2000*t)*(exp(-t/1m) - exp(-t/30u)) is ~0.867 at t ~ 120 us
    src = ("Bemf emf 0 V = {pk} * sin(2*pi*2000*time) * (exp(-time/1m) - exp(-time/30u))"
           .format(pk=peak / 0.867))
    rail = RAIL.replace('Iload v33 0 10m', 'Iload v33 0 %s' % iload)
    lines = ['* KTaiko AFE transient peak=%g V iload=%s' % (peak, iload), MODEL, CHANNEL, BIAS, rail, src,
             'X0 emf vbias v33 afe', 'X1 emf vbias v33 afe', 'X2 emf vbias v33 afe', 'X3 emf vbias v33 afe',
             '.tran 0.2u 4m 0 0.2u',
             'Brel relative 0 V=v(x0.ain)-v(v33)', '.meas tran rel_max MAX v(relative)',
             '.meas tran ain_max MAX v(x0.ain)', '.meas tran ain_min MIN v(x0.ain)',
             '.meas tran rail_max MAX v(v33)', '.meas tran emf_max MAX v(emf)', '.meas tran emf_min MIN v(emf)',
             '.meas tran vbias_min MIN v(vbias) from=0.5m to=4m', '.meas tran vbias_max MAX v(vbias) from=0.5m to=4m',
             '.end']
    return run([l for l in lines if l != ''])


def ac():
    lines = ['* KTaiko AFE small-signal', MODEL, CHANNEL, BIAS, 'Vr v33 0 3.3', 'Vemf emf 0 DC 0 AC 1',
             'X0 emf vbias v33 afe', '.ac dec 20 1 100k']
    for f in (5, 10, 100, 1000, 2000, 5000, 10000, 16000, 50000):
        lines.append('.meas ac g%d FIND vdb(x0.ain) AT=%d' % (f, f))
    lines.append('.end')
    return run(lines)


def meas(out, keys):
    r = {}
    for l in out:
        l = l.strip()
        for k in keys:
            if l.startswith(k + ' ') or l.startswith(k + '\t') or l.startswith(k + '='):
                try:
                    r[k] = float(l.split('=')[1].split()[0])
                except (IndexError, ValueError):
                    pass
    return r


def main():
    report = []
    ok = True
    report.append('KTaiko analog front-end simulation (ngspice %s via KiCad)' % 'shared library')
    report.append('Assumptions: see header of hardware/sim/afe_sim.py\n')
    keys = ['rel_max', 'ain_max', 'ain_min', 'rail_max', 'emf_max', 'emf_min', 'vbias_min', 'vbias_max']
    report.append('%-8s %9s %9s %9s %9s %10s' % ('EMF pk', 'emf_max', 'AIN max', 'AIN min', 'rail max', 'VBIAS rng'))
    for pk, iload, tag in [(0.05, '10m', ''), (1.0, '10m', ''), (10.0, '10m', ''),
                           (60.0, '10m', ''), (100.0, '10m', ''), (-60.0, '10m', ''), (-100.0, '10m', ''),
                           (100.0, '1m', ' (1mA load)')]:
        out = tran(pk, iload=iload)
        m = meas(out, keys)
        if set(m) != set(keys) or any('aborted' in line.lower() for line in out):
            report.append('simulation failed for %g V%s:\n%s' % (pk, tag, ''.join(out[-30:])))
            ok = False
            continue
        pin_ok = m['rel_max'] <= 0.5 and m['ain_max'] <= 3.8 and m['ain_min'] >= -0.5
        rail_ok = m['rail_max'] <= 3.63  # RP2350 IOVDD max 3.63 V
        ok &= pin_ok and rail_ok
        report.append('%+7.2fV %+8.2fV %8.3fV %8.3fV %8.3fV %4.3f-%4.3f  %s%s' % (
            pk, m['emf_max'] if pk > 0 else m['emf_min'], m['ain_max'], m['ain_min'], m['rail_max'],
            m['vbias_min'], m['vbias_max'], 'PASS' if pin_ok and rail_ok else 'FAIL', tag))
    report.append('\nLimits: AIN within [-0.5 V, min(rail+0.5, 3.8) V]; +3V3 rail <= 3.63 V '
                  '(RP2350 datasheet abs-max / IOVDD max)')
    ac_freqs = (5, 10, 100, 1000, 2000, 5000, 10000, 16000, 50000)
    out = ac()
    g = meas(out, ['g%d' % f for f in ac_freqs])
    report.append('\nSmall-signal gain EMF -> ADC pin (dB):')
    for f in ac_freqs:
        val = g.get('g%d' % f, float('nan'))
        if not math.isfinite(val):
            ok = False
        report.append('  %6d Hz : %7.2f dB' % (f, val))
    report.append('\nRESULT: %s' % ('PASS' if ok else 'FAIL'))
    text = '\n'.join(report)
    print(text)
    if len(sys.argv) > 1:
        with open(sys.argv[1], 'w', encoding='utf-8', newline='\n') as f:
            f.write(text + '\n')
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
