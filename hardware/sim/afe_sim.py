# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

"""Analog front-end simulation for KTaiko (runs KiCad's bundled ngspice.dll via ctypes).

Checks, for the circuit in hardware/ktaiko.kicad_sch (R14-R21, C19-C23, D3-D6, R12/R13; Rs=22k, Caf=470pF):
  1. Protection: ADC pin voltage stays inside the RP2354A absolute max (-0.5 V .. IOVDD+0.5 V; RP2350 datasheet
     14.9.1, the ADC pins are not 5 V tolerant)
     for piezo spikes of +/-60 V and +/-100 V on all 4 channels simultaneously.
  2. +3V3 rail rise caused by clamp current injected into a rail whose LDO cannot sink.
  3. Small-signal transfer (piezo EMF -> ADC pin) magnitude vs frequency.

Model assumptions (stated in the report, not measured):
  - Piezo = EMF source in series with Cp (20 nF, typical 27 mm disc; AT3040-class).
  - Hit waveform = damped sine, f0 = 2 kHz, tau = 1 ms, rise ~100 us.
  - BAT54 model: generic datasheet-fitted parameters (see .model below).
  - +3V3 rail: ideal 3.3 V LDO that can only source (ideal diode), 10 uF (C2) + 5.5 uF local caps
    (C10 4.7 uF CIN + eight 100 nF), RP2354A load modelled as a 10 mA constant current (low end: the
    RP2350 datasheet 14.9.7.3 lists 11.7 mA for one core running CoreMark at 150 MHz; KTaiko also runs
    the second core, USB, ADC and DMA, and one LED; less load is the worst case for rail rise).
  - RP2354A internal pin ESD diodes are omitted (worst case: they would only add clamping).
Usage:  python -I afe_sim.py [report_path]
"""
import ctypes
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


def run(lines):
    OUT.clear()
    lines = [s for l in lines for s in l.split('\n') if s.strip()]
    arr = (ctypes.c_char_p * (len(lines) + 1))(*[l.encode() for l in lines], None)
    ng.ngSpice_Circ(arr)
    ng.ngSpice_Command(b'run')
    res = list(OUT)
    ng.ngSpice_Command(b'remcirc')
    return res


CHANNEL = """
.subckt afe emf vbias v33
Cp emf sen 20n
Rb sen vbias 1Meg
Rs sen ain 22k
Caf ain 0 470p
Dlo 0 ain BAT54
Dhi ain v33 BAT54
.ends
"""
MODEL = ".model BAT54 D(IS=2u RS=0.8 N=1.05 CJO=10p M=0.33 VJ=0.4 BV=30 IBV=10u EG=0.69 XTI=2)"
BIAS = """
R12 v33 vbias 100k
R13 vbias 0 100k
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


def tran(peak):
    # damped sine with ~100 us attack via exp envelope difference; same EMF on all 4 channels
    src = ("Bemf emf 0 V = {pk} * sin(2*pi*2000*time) * (exp(-time/1m) - exp(-time/30u))"
           .format(pk=peak / 0.97))
    lines = ['* KTaiko AFE transient peak=%g V' % peak, MODEL, CHANNEL, BIAS, RAIL, src,
             'X0 emf vbias v33 afe', 'X1 emf vbias v33 afe', 'X2 emf vbias v33 afe', 'X3 emf vbias v33 afe',
             '.tran 0.2u 4m 0 0.2u',
             '.meas tran ain_max MAX v(x0.ain)', '.meas tran ain_min MIN v(x0.ain)',
             '.meas tran rail_max MAX v(v33)', '.meas tran emf_max MAX v(emf)', '.meas tran emf_min MIN v(emf)',
             '.meas tran idhi_max MAX i(Vprobe)' if False else '',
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
    keys = ['ain_max', 'ain_min', 'rail_max', 'emf_max', 'emf_min', 'vbias_min', 'vbias_max']
    report.append('%-8s %9s %9s %9s %9s %10s' % ('EMF pk', 'emf_max', 'AIN max', 'AIN min', 'rail max', 'VBIAS rng'))
    for pk in (0.05, 1.0, 10.0, 60.0, 100.0, -60.0, -100.0):
        out = tran(pk)
        m = meas(out, keys)
        if len(m) < 7:
            report.append('simulation failed for %g V:\n%s' % (pk, ''.join(out[-30:])))
            ok = False
            continue
        vmax_lim = m['rail_max'] + 0.5
        pin_ok = m['ain_max'] <= min(vmax_lim, 3.8) and m['ain_min'] >= -0.5
        rail_ok = m['rail_max'] <= 3.63  # RP2350 IOVDD max 3.63 V
        ok &= pin_ok and rail_ok
        report.append('%+7.2fV %+8.2fV %8.3fV %8.3fV %8.3fV %4.3f-%4.3f  %s' % (
            pk, m['emf_max'] if pk > 0 else m['emf_min'], m['ain_max'], m['ain_min'], m['rail_max'],
            m['vbias_min'], m['vbias_max'], 'PASS' if pin_ok and rail_ok else 'FAIL'))
    report.append('\nLimits: AIN within [-0.5 V, min(rail+0.5, 3.8) V]; +3V3 rail <= 3.63 V '
                  '(RP2350 datasheet abs-max / IOVDD max)')
    out = ac()
    g = meas(out, ['g%d' % f for f in (5, 10, 100, 1000, 2000, 5000, 10000, 16000, 50000)])
    report.append('\nSmall-signal gain EMF -> ADC pin (dB):')
    for f in (5, 10, 100, 1000, 2000, 5000, 10000, 16000, 50000):
        report.append('  %6d Hz : %7.2f dB' % (f, g.get('g%d' % f, float('nan'))))
    report.append('\nRESULT: %s' % ('PASS' if ok else 'FAIL'))
    text = '\n'.join(report)
    print(text)
    if len(sys.argv) > 1:
        with open(sys.argv[1], 'w', encoding='utf-8', newline='\n') as f:
            f.write(text + '\n')


if __name__ == '__main__':
    main()
