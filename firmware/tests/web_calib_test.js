// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

// Tests web/settings/calib.js (auto-calibration) with synthetic LEVELS frames. Run: node tests/web_calib_test.js
'use strict';
const path = require('path');
const { detectHits, compute } = require(path.join(__dirname, '..', '..', 'web', 'settings', 'calib.js'));
let fails = 0, checks = 0;
const check = (c, m) => { checks++; if (!c) { fails++; console.log('  FAIL ' + m); } };

// A drum wired "mirrored": zone z is on channel WIRE[z]. Sensors differ in sensitivity, crosstalk 30 % same side,
// 15 % other side. Levels are reported with the current gains (100 %).
const WIRE = [3, 2, 1, 0];
const XT = ['face_to_rim_pct', 'rim_to_face_pct', 'xtalk_l2r_pct', 'xtalk_r2l_pct'];   // proposed crosstalk ratios
const SENS = [1.0, 0.6, 1.3, 0.8];             // per channel
const LEFT = [true, true, false, false];        // per zone
let seed = 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return (seed >>> 8) / 16777216; };
const evenLeak = (from, to) => (LEFT[to] === LEFT[from] ? 0.30 : 0.15);   // crosstalk factor from zone into zone
function frames(zone, nHits, lo = 600, span = 600, leak = evenLeak) {
  const out = [];
  for (let h = 0; h < nHits; h++) {
    const strength = lo + span * rnd();
    for (let f = 0; f < 30; f++) {
      const env = f < 3 ? strength * Math.exp(-f / 2) : 0;
      const lv = [0, 0, 0, 0].map(() => 4 + 4 * rnd());
      if (env) for (let z = 0; z < 4; z++) {
        const c = WIRE[z];
        const k = z === zone ? 1 : leak(zone, z);
        lv[c] = Math.max(lv[c], env * k * SENS[c]);
      }
      out.push(lv.map(Math.round));
    }
  }
  return out;
}
const noise = [10, 9, 11, 8];
const zones = [0, 1, 2, 3].map((z) => detectHits(frames(z, 8), 40));
check(zones.every((s) => s.length === 8), 'detectHits finds 8 hits per zone: ' + zones.map((s) => s.length));
// soft hits: the softest hit that should still count, strength 120..200 before the sensor's sensitivity
const weak = [0, 1, 2, 3].map((z) => detectHits(frames(z, 5, 120, 80), 20));
check(weak.every((s) => s.length === 5), 'detectHits finds 5 soft hits per zone: ' + weak.map((s) => s.length));
const cur = { gain: [100, 100, 100, 100] };
const r = compute(noise, weak, zones, cur);
check(r.ok, 'calibration ok ' + r.errors.join(';'));
if (r.ok) {
  const p = r.proposal;
  check(p.role.join() === '3,2,1,0', 'roles follow the wiring (mirrored): ' + p.role);
  const eq = [0, 1, 2, 3].map((c) => SENS[c] * p.gain[c]);
  check(Math.max(...eq) / Math.min(...eq) < 1.35, 'gains equalise sensor sensitivity: ' + p.gain + ' -> ' + eq.map(Math.round));
  // threshold = half the softest soft hit at the new gain (level reported at gain 100 x new gain / 100)
  [0, 1, 2, 3].forEach((z) => {
    const c = WIRE[z];
    const softest = Math.min(...weak[z].map((s) => s[c])) * p.gain[c] / 100;
    check(Math.abs(p.threshold[c] - Math.round(0.5 * softest)) <= 1 && p.threshold[c] >= 3 * noise[c] * p.gain[c] / 100,
      `CH${c} threshold ${p.threshold[c]} = half the softest soft hit ${Math.round(softest)}, above 3x noise`);
    check(r.measured.weakMin[c] === Math.round(softest), `CH${c} softest soft hit reported: ${r.measured.weakMin[c]}`);
  });
  check(p.face_to_rim_pct > 30 && p.face_to_rim_pct <= 60 && p.rim_to_face_pct > 30 && p.rim_to_face_pct <= 60,
    'same-side ratios above the measured 30 %: ' + p.face_to_rim_pct + ' / ' + p.rim_to_face_pct);
  check(p.xtalk_l2r_pct > 15 && p.xtalk_l2r_pct <= 40 && p.xtalk_r2l_pct > 15 && p.xtalk_r2l_pct <= 40,
    'other-side ratios above the measured 15 %: ' + p.xtalk_l2r_pct + ' / ' + p.xtalk_r2l_pct);
  check(!r.notes.length, 'no notes for a clean run: ' + r.notes.join(' / '));
}
// one-way leaks: the rims shake the faces (50 %) more than the faces the rims (20 %), the left side leaks into the
// right (25 %) more than back (10 %): each direction gets its own ratio
{
  const leak = (from, to) => (LEFT[from] === LEFT[to] ? (from === 0 || from === 3 ? 0.50 : 0.20) : (LEFT[from] ? 0.25 : 0.10));
  const zs = [0, 1, 2, 3].map((z) => detectHits(frames(z, 8, 600, 600, leak), 40));
  const q = compute(noise, weak, zs, cur);
  const p = q.ok ? q.proposal : {};
  check(q.ok && p.rim_to_face_pct >= 60 && p.face_to_rim_pct <= 35 && p.xtalk_l2r_pct >= 33 && p.xtalk_r2l_pct <= 22,
    'one-way leaks give one-way ratios: ' + XT.map((n) => n + ' ' + p[n]).join(', '));
}
// soft hits close to the noise: the threshold stays above 2x noise, with a note
{
  const loud = [60, 60, 60, 60];
  const q = compute(loud, weak, zones, cur);
  check(q.ok && [0, 1, 2, 3].every((c) => q.proposal.threshold[c] >= Math.ceil(2 * loud[c] * q.proposal.gain[c] / 100)),
    'noisy: thresholds at least 2x noise: ' + (q.proposal && q.proposal.threshold));
  check(q.notes.some((n) => /ノイズ（\d+）に近い/.test(n)), 'noisy: note about soft hits close to the noise');
}
// no soft hits (skipped): falls back to the noise rule, with a note
{
  const q = compute(noise, [[], [], [], []], zones, cur);
  check(q.ok && q.proposal.threshold.every((t) => t >= 30), 'no soft hits: noise rule (>= 30): ' + (q.proposal && q.proposal.threshold));
  check(q.notes.filter((n) => /ノイズから決めました/.test(n)).length === 4, 'no soft hits: one note per channel');
}
// a soft hit on another zone is not used for this zone's threshold
{
  const mixed = [weak[0].concat([weak[1][0]]), weak[1], weak[2], weak[3]];
  const q = compute(noise, mixed, zones, cur);
  check(q.ok && q.proposal.threshold[WIRE[0]] === r.proposal.threshold[WIRE[0]], 'soft hit on another zone ignored');
  check(q.notes.some((n) => /ほかのセンサーの方が強く/.test(n)), 'soft hit on another zone: note');
}
// soft hits as strong as the normal ones: capped at 30 % of the weakest normal hit
{
  const q = compute(noise, zones, zones, cur);
  const cap = [0, 1, 2, 3].map((z) => Math.round(0.3 * Math.min(...zones[z].map((s) => s[WIRE[z]])) * q.proposal.gain[WIRE[z]] / 100));
  check(q.ok && [0, 1, 2, 3].every((z) => q.proposal.threshold[WIRE[z]] <= cap[z] + 1), 'strong soft hits: capped at 30 % of normal');
  check(q.notes.some((n) => /あまり変わらない/.test(n)), 'strong soft hits: note');
}
// a normal hit that landed on another zone (or the ringing of the previous zone) is not used
{
  const stray = zones[1][0];                                  // a left-face hit among the left-rim hits
  const q = compute(noise, weak, [zones[0].concat([stray, stray]), zones[1], zones[2], zones[3]], cur);
  check(q.ok && q.proposal.threshold.join() === r.proposal.threshold.join() &&
    XT.every((n) => q.proposal[n] === r.proposal[n]),
    'stray normal hits ignored: ' + (q.proposal && [q.proposal.threshold, ...XT.map((n) => q.proposal[n])].join(' / ')));
  check(q.notes.some((n) => /普通に叩いた打撃のうち 2 回は/.test(n)), 'stray normal hits: note');
  // the zone's own sensor silent in some samples: no NaN / Infinity anywhere
  const silent = zones[0].map((s, i) => (i < 3 ? s.map((v, c) => (c === WIRE[0] ? 0 : v)) : s));
  const q2 = compute(noise, weak, [silent, zones[1], zones[2], zones[3]], cur);
  const nums = q2.ok ? [...q2.proposal.gain, ...q2.proposal.threshold, ...XT.map((n) => q2.proposal[n])] : [];
  check(q2.ok && nums.every(Number.isFinite), 'own sensor silent in 3 of 8 samples: finite proposal ' + nums.join());
  const q3 = compute(noise, weak, [zones[0].map((s) => s.map((v, c) => (c === WIRE[0] ? 0 : v))), zones[1], zones[2], zones[3]], cur);
  check(!q3.ok, 'own sensor never the strongest: error, not NaN');
}
// different gains already set on the board: hits are found and the proposal does not change
{
  const g = [400, 25, 100, 160], scaled = (fr) => fr.map((f) => f.map((v, c) => Math.round(v * g[c] / 100)));
  const w = g.map((x) => 100 / x);
  const wk = [0, 1, 2, 3].map((z) => detectHits(scaled(frames(z, 5, 120, 80)), 20, 15, w));
  const nm = [0, 1, 2, 3].map((z) => detectHits(scaled(frames(z, 8)), 40, 15, w));
  check(wk.every((s) => s.length === 5) && nm.every((s) => s.length === 8),
    'gains 400/25/100/160: every hit found with weights: ' + wk.map((s) => s.length) + ' / ' + nm.map((s) => s.length));
  const q = compute(noise.map((v, c) => v * g[c] / 100), wk, nm, { gain: g });
  check(q.ok && q.proposal.role.join() === '3,2,1,0', 'gains 400/25/100/160: roles ' + (q.proposal && q.proposal.role));
  const eq = [0, 1, 2, 3].map((c) => SENS[c] * q.proposal.gain[c]);
  check(Math.max(...eq) / Math.min(...eq) < 1.35, 'gains 400/25/100/160: new gains equalise the sensors ' + q.proposal.gain);
}
// saturation during the normal hits: a note
{
  const fr = frames(0, 8);
  fr.forEach((f) => { if (Math.max(...f) > 300) f.sat = 1 << WIRE[0]; });
  const q = compute(noise, weak, [detectHits(fr, 40), zones[1], zones[2], zones[3]], cur);
  check(q.ok && q.notes.some((n) => /飽和/.test(n)), 'saturated normal hits: note');
  check(!r.notes.some((n) => /飽和/.test(n)), 'no saturation note without saturation');
}
// error cases
const bad = compute(noise, weak, [zones[0], zones[0], zones[2], zones[3]], cur);
check(!bad.ok && /同じセンサー/.test(bad.errors[0]), 'two zones on one sensor -> error');
const few = compute(noise, weak, [zones[0].slice(0, 2), zones[1], zones[2], zones[3]], cur);
check(!few.ok, 'too few hits -> error');
console.log(`calibration: ${checks} checks, ${fails} failed`);
console.log('RESULT: ' + (fails ? 'FAIL' : 'PASS'));
process.exit(fails ? 1 : 0);
