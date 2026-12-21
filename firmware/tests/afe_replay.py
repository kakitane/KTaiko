# SPDX-FileCopyrightText: 2026 kakitane
#
# SPDX-License-Identifier: Apache-2.0

"""Rev 1.0 analog model -> ADC -> firmware detector. Run with Python on Windows.

The 8 Mohm equivalent ADC load is an estimate from the rev 0.3 idle level.
Use the same 2 kHz damped sine as afe_sim.tran. Each source is independent;
the shared bias and rail are simulated, mechanical coupling and noise are not.
"""
import argparse
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'hardware/sim'))
import afe_sim as afe  # noqa: E402


def replay(hits, index, tau_ms):
    # Each hit is (channel, start in ms, peak open-circuit EMF in volts).
    channel = afe.CHANNEL.replace('.ends', 'Radc ain 0 8meg\n.ends')
    lines = ['* KTaiko rev 1.0 detector replay', afe.MODEL, channel, afe.BIAS, afe.RAIL]
    for c in range(4):
        terms = []
        for ch, ms, volts in hits:
            if ch == c:
                t = f'max(0,time-{ms}m)'
                terms.append(f'({volts}/0.867)*sin(2*pi*2000*{t})*(exp(-{t}/1m)-exp(-{t}/30u))')
        lines += [f'B{c} emf{c} 0 V = ' + (' + '.join(terms) or '0'), f'X{c} emf{c} vbias v33 afe']
    stop_ms = hits[-1][1] + 30
    lines += [f'.tran 2u {stop_ms}m 0 2u', '.end']
    vectors = ' '.join(f'v(x{c}.ain)' for c in range(4))
    filename = f'trace-{index}.dat'
    out = afe.run(lines, ['set wr_singlescale', f'linearize {vectors}', f'wrdata {filename} {vectors}'])
    if not Path(filename).is_file():
        raise RuntimeError('\n'.join(out[-20:]))
    cmd = [str(Path('replay.exe').resolve())]
    if tau_ms is not None:
        cmd.append(str(tau_ms))
    with open(filename, 'rb') as trace:
        if sum(1 for _ in trace) != stop_ms * 500 + 1:
            raise RuntimeError('Incomplete ngspice trace')
        trace.seek(0)
        result = subprocess.run(cmd, stdin=trace, capture_output=True, check=True)
    events = {}
    for line in result.stdout.decode('ascii').splitlines():
        offset, *pairs = line.split()
        events[int(offset)] = [tuple(map(int, p.split(':'))) for p in pairs]
    if sorted(events) != list(range(0, 64, 2)):
        raise RuntimeError('Missing detector sample phases')
    return events


def matches(actual, wanted):
    # Trigger timestamps identify the start of a 64 us frame.
    return len(actual) == len(wanted) and all(
        c == ch and -64 <= us - ms * 1000 <= 1000
        for (c, us), (ch, ms) in zip(actual, wanted))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tau-ms', type=int, help='Override the dynamic threshold decay time for this run only')
    tau_ms = parser.parse_args().tau_ms
    if tau_ms is not None and not 1 <= tau_ms <= 500:
        parser.error('--tau-ms must be between 1 and 500')
    src = ROOT / 'firmware/src'
    cc = ROOT / '.toolchain/w64devkit/bin/gcc.exe'
    subprocess.run([str(cc), '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-I', str(src),
                    str(src / 'params.c'), str(src / 'detector.c'), str(ROOT / 'firmware/tests/afe_replay.c'),
                    '-lm', '-o', 'replay.exe'], check=True,
                   env={**os.environ, 'PATH': str(cc.parent) + os.pathsep + os.environ['PATH']})
    print('Dynamic threshold decay:', 'firmware default' if tau_ms is None else f'{tau_ms} ms')
    cases = [
        ('below threshold', [(1, 1, 0.12)], []),
        ('soft hit', [(1, 1, 0.20)], [(1, 1)]),
        ('negative polarity', [(2, 1, -0.20)], [(2, 1)]),
        ('clipped hit', [(0, 1, 10)], [(0, 1)]),
        ('paired faces', [(1, 1, 1), (2, 1, 1)], [(1, 1), (2, 1)]),
        ('rim roll', [(3, ms, 1) for ms in (1, 21, 41, 61)], [(3, ms) for ms in (1, 21, 41, 61)]),
    ]
    failed = False
    for i, (label, hits, expected) in enumerate(cases):
        events = replay(hits, i, tau_ms)
        passed = sum(matches(ev, expected) for ev in events.values())
        print(f'{label:24s} {passed:2d}/{len(events)} matched', flush=True)
        if passed != len(events):
            failed = True
            print('  First mismatch:', next((p, ev) for p, ev in events.items() if not matches(ev, expected)))

    # Compare recovery across phases. At stock settings expect full recovery by 60 ms.
    for i, gap in enumerate((20, 30, 40, 50, 60, 80), start=len(cases)):
        events = replay([(1, 1, 1), (1, 1 + gap, 0.20)], i, tau_ms)
        both = sum(matches(ev, [(1, 1), (1, 1 + gap)]) for ev in events.values())
        first = sum(matches(ev, [(1, 1)]) for ev in events.values())
        other = len(events) - both - first
        print(f'1.0 -> 0.2 V, {gap} ms: {both:2d} both, {first:2d} first only, {other} unexpected', flush=True)
        if other or (tau_ms is None and gap >= 60 and first):
            failed = True
    print('RESULT:', 'FAIL' if failed else 'PASS')
    return int(failed)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as tmp:
        previous = Path.cwd()
        try:
            os.chdir(tmp)
            sys.exit(main())
        finally:
            os.chdir(previous)
