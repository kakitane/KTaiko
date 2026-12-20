// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

// Tests web/settings/calib.js (auto-calibration) with synthetic LEVELS frames. Run: node tests/web_calib_test.js
'use strict';
const path = require('path');
const { detectHits, compute, XT_KEYS } = require(path.join(__dirname, '..', '..', 'web', 'settings', 'calib.js'));
let fails = 0, checks = 0;
const check = (c, m) => { checks++; if (!c) { fails++; console.log('  FAIL ' + m); } };

// A drum wired "mirrored": zone z is on channel WIRE[z]. Sensors differ in sensitivity, crosstalk 30 % same side,
// 15 % other side. Levels are reported with the current gains (100 %).
const WIRE = [3, 2, 1, 0];
const XT = ['face_to_rim_l_pct', 'rim_to_face_l_pct', 'face_to_rim_r_pct', 'rim_to_face_r_pct', 'xtalk_l2r_pct', 'xtalk_r2l_pct'];   // proposed ratios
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
  check(XT.slice(0, 4).every((n) => p[n] > 30 && p[n] <= 60),
    'same-side ratios above the measured 30 %: ' + XT.slice(0, 4).map((n) => p[n]).join(' / '));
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
  check(q.ok && p.rim_to_face_l_pct >= 60 && p.rim_to_face_r_pct >= 60 && p.face_to_rim_l_pct <= 35 && p.face_to_rim_r_pct <= 35 &&
    p.xtalk_l2r_pct >= 33 && p.xtalk_r2l_pct <= 22,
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
  check(q.notes.filter((n) => /ノイズから算出しました/.test(n)).length === 4, 'no soft hits: one note per channel');
  // with the board's default thresholds (175 at gain 100): that default at the new gain, not the noise rule
  const qd = compute(noise, [[], [], [], []], zones, { gain: [100, 100, 100, 100], defThreshold: [175, 175, 175, 175] });
  const want = [0, 1, 2, 3].map((z) => {   // 175 at the new gain, not above 30 % of the weakest normal hit
    const c = WIRE[z], g = qd.ok ? qd.proposal.gain[c] / 100 : 1, d = Math.round(175 * g);
    const cap = 0.3 * Math.min(...zones[z].map((s) => s[c])) * g;
    return [c, d <= cap ? d : Math.max(Math.ceil(1.5 * noise[c] * g), Math.round(cap), 10)];
  });
  check(qd.ok && want.every(([c, t]) => qd.proposal.threshold[c] === t) && want.some(([c, t]) => t === Math.round(175 * qd.proposal.gain[c] / 100)),
    'no soft hits, board default 175: 175 x new gain (or the 30 % cap) ' + (qd.ok && qd.proposal.threshold + ' / want ' + want.map((w) => w[1])));
  check(qd.notes.filter((n) => /既定値から算出しました/.test(n)).length === 4, 'no soft hits, board default: one note per channel');
}
// a soft hit on another zone is not used for this zone's threshold
{
  const mixed = [weak[0].concat([weak[1][0]]), weak[1], weak[2], weak[3]];
  const q = compute(noise, mixed, zones, cur);
  check(q.ok && q.proposal.threshold[WIRE[0]] === r.proposal.threshold[WIRE[0]], 'soft hit on another zone ignored');
  check(q.notes.some((n) => /ほかのセンサーのほうが強く/.test(n)), 'soft hit on another zone: note');
}
// soft hits as strong as the normal ones: capped at 30 % of the weakest normal hit
{
  const q = compute(noise, zones, zones, cur);
  const cap = [0, 1, 2, 3].map((z) => Math.round(0.3 * Math.min(...zones[z].map((s) => s[WIRE[z]])) * q.proposal.gain[WIRE[z]] / 100));
  check(q.ok && [0, 1, 2, 3].every((z) => q.proposal.threshold[WIRE[z]] <= cap[z] + 1), 'strong soft hits: capped at 30 % of normal');
  check(q.notes.some((n) => /あまり差がありませんでした/.test(n)), 'strong soft hits: note');
}
// a normal hit that landed on another zone (or the ringing of the previous zone) is not used
{
  const stray = zones[1][0];                                  // a left-face hit among the left-rim hits
  const q = compute(noise, weak, [zones[0].concat([stray, stray]), zones[1], zones[2], zones[3]], cur);
  check(q.ok && q.proposal.threshold.join() === r.proposal.threshold.join() &&
    XT.every((n) => q.proposal[n] === r.proposal[n]),
    'stray normal hits ignored: ' + (q.proposal && [q.proposal.threshold, ...XT.map((n) => q.proposal[n])].join(' / ')));
  check(q.notes.some((n) => /通常の打撃のうち 2 回は/.test(n)), 'stray normal hits: note');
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
// the two sides leak differently (left 20 %, right 45 % between face and rim): each side gets its own ratio;
// for a board without per-side ratios the larger one is proposed
{
  const leak = (from, to) => (LEFT[from] === LEFT[to] ? (LEFT[from] ? 0.20 : 0.45) : 0.15);
  const zs = [0, 1, 2, 3].map((z) => detectHits(frames(z, 8, 600, 600, leak), 40));
  const q = compute(noise, weak, zs, cur);
  const p = q.ok ? q.proposal : {};
  check(q.ok && p.face_to_rim_l_pct >= 25 && p.face_to_rim_l_pct <= 40 && p.face_to_rim_r_pct >= 50 && p.face_to_rim_r_pct <= 75,
    'per-side leaks give per-side ratios: ' + XT.map((n) => n + ' ' + p[n]).join(', '));
  const o = compute(noise, weak, zs, cur, [[], []], false);
  const op = o.ok ? o.proposal : {};
  check(o.ok && op.face_to_rim_pct === p.face_to_rim_r_pct && op.rim_to_face_pct === Math.max(p.rim_to_face_l_pct, p.rim_to_face_r_pct) &&
    op.face_to_rim_l_pct === undefined && XT_KEYS(false).every((n) => Number.isFinite(op[n]) && Number.isFinite(o.measured.leak[n])),
    'no per-side ratios on the board: the larger side proposed ' + JSON.stringify(op));
  check(XT_KEYS(true).join() === XT.join() && XT_KEYS(true).every((n) => Number.isFinite(q.measured.leak[n])), 'XT_KEYS / measured.leak keys');
}
// face hits near the rim (edge step): the rim's share of the face's level sets that side's face->rim ratio
{
  const g = r.proposal.gain;                               // gains do not depend on the edge hits
  const face = [WIRE[1], WIRE[2]], rim = [WIRE[0], WIRE[3]];
  const edgeHit = (side, share, extra = {}) => {
    const s = [6, 6, 6, 6];
    s[face[side]] = Math.round(500 * 100 / g[face[side]]);
    s[rim[side]] = Math.round(500 * share * 100 / g[rim[side]]);
    Object.entries(extra).forEach(([c, v]) => { s[c] = v; });
    s.sat = 0;
    return s;
  };
  const left = [0.5, 0.6, 0.7, 0.55, 0.65].map((k) => edgeHit(0, k)), right = [0.3, 0.4, 0.35, 0.2, 0.25].map((k) => edgeHit(1, k));
  const q = compute(noise, weak, zones, cur, [left, right]);
  const p = q.ok ? q.proposal : {};
  check(q.ok && p.face_to_rim_l_pct === 90 && Math.abs(p.face_to_rim_r_pct - 55) <= 1,
    'edge hits: left 70 % -> 90 (cap), right 40 % -> 55: ' + p.face_to_rim_l_pct + ' / ' + p.face_to_rim_r_pct);
  check(q.notes.filter((n) => /上限/.test(n)).length === 1 && q.notes.some((n) => /左面のふち寄りを叩いたときに/.test(n)), 'edge cap: one note, for the left: ' + q.notes.join(' / '));
  check(p.rim_to_face_l_pct === r.proposal.rim_to_face_l_pct && p.xtalk_l2r_pct === r.proposal.xtalk_l2r_pct, 'edge hits change only face->rim');
  // a hit on the other side is not used
  const other = edgeHit(0, 3.0, { [WIRE[2]]: 4000 });      // right face loudest: the right side was hit
  const q2 = compute(noise, weak, zones, cur, [[other], []]);
  check(q2.ok && q2.proposal.face_to_rim_l_pct === r.proposal.face_to_rim_l_pct,
    'edge hit on the other side ignored: ' + (q2.proposal && q2.proposal.face_to_rim_l_pct));
  // a hit with the face clipped is used: the detector compares the rim with the clipped peak, too
  const clipped = edgeHit(0, 0.6);
  clipped.sat = 1 << face[0];
  const q3 = compute(noise, weak, zones, cur, [[clipped], []]);
  check(q3.ok && q3.proposal.face_to_rim_l_pct === 80, 'edge hit with the face clipped used: 60 % -> 80: ' + (q3.proposal && q3.proposal.face_to_rim_l_pct));
}
// clipped normal hits: the gain comes from the median with the clipped hits ranked strongest; the crosstalk ratios
// use them as they are (the detector compares with the clipped peak, too); half or more clipped -> the clipped level
{
  const c0 = WIRE[0];
  const order = zones[0].map((s, i) => i).sort((a, b) => zones[0][a][c0] - zones[0][b][c0]);
  const mark = (idx, boost) => zones[0].map((s, i) => {
    if (!idx.includes(i)) return s;
    const t = s.map((v, c) => (c === c0 ? v : v * boost));
    t.sat = 1 << c0;
    return t;
  });
  const top3 = compute(noise, weak, [mark(order.slice(5), 1.5), zones[1], zones[2], zones[3]], cur);
  check(top3.ok && top3.proposal.gain.join() === r.proposal.gain.join(), 'strongest 3 of 8 clipped: same gains ' + (top3.proposal && top3.proposal.gain));
  const lk = (q) => q.measured && [q.measured.leak.rim_to_face_l_pct, q.measured.leak.xtalk_l2r_pct].map((v) => v.toFixed(3));
  check(top3.ok && top3.measured.leak.rim_to_face_l_pct > r.measured.leak.rim_to_face_l_pct * 1.3 &&
    top3.measured.leak.xtalk_l2r_pct > r.measured.leak.xtalk_l2r_pct * 1.3,
    'clipped hits (with 1.5x crosstalk) counted in the ratios: ' + lk(top3) + ' vs ' + lk(r));
  const low3 = compute(noise, weak, [mark(order.slice(0, 3), 1), zones[1], zones[2], zones[3]], cur);
  const unclipped = order.slice(3).map((i) => zones[0][i][c0]).sort((a, b) => a - b);
  check(low3.ok && low3.measured.own[0] === unclipped[3], 'weakest 3 clipped: median = 4th of the 5 unclipped ' + (low3.measured && low3.measured.own[0]) + ' / ' + unclipped[3]);
  const half = compute(noise, weak, [mark(order.slice(4), 1), zones[1], zones[2], zones[3]], cur);
  check(half.ok && half.measured.own[0] === zones[0][order[3]][c0] && !half.notes.some((n) => /飽和/.test(n)),
    'strongest 4 of 8 clipped: median = the strongest unclipped, no note ' + (half.ok ? half.measured.own[0] : half.errors.join(' / ')));
  const most = compute(noise, weak, [mark(order.slice(3), 1), zones[1], zones[2], zones[3]], cur);
  check(most.ok && most.measured.own[0] === zones[0][order[3]][c0] && most.notes.filter((n) => /^左ふち: .*飽和時の値/.test(n)).length === 1,
    'strongest 5 of 8 clipped: median = the weakest clipped hit, one note: ' + (most.ok ? most.measured.own[0] : most.errors.join(' / ')));
  check(!r.notes.some((n) => /飽和/.test(n)) && !r.errors.length, 'no clipping: no note');
}
// Clipping as on a rev 0.3 board (levels at gain 100 = ADC counts from the baseline): a level beyond the headroom
// (1823 below the baseline, 2283 above) reads anywhere between the two, whatever the real strength (it depends on
// which rail the input hit), and sets the channel's saturation bit.
const clipped = (fr) => fr.map((f) => {
  const g = f.slice();
  g.sat = 0;
  f.forEach((v, c) => { if (v >= 1823) { g[c] = Math.round(1823 + 460 * rnd()); g.sat |= 1 << c; } });
  return g;
});
{
  // a hard (clipped) hit rings above the hit threshold for longer than the 150 ms gap (as recorded on the right rim:
  // 2271*, 1021, 363, 192, then 60..140 for 200 ms): one hit; a new hit on top of that ringing still counts
  const quiet = () => [6, 7, 5, 6];
  const tail = [2271, 1021, 363, 192, 64, 103, 115, 95, 93, 99, 107, 94, 83, 69, 61, 66, 64, 54, 70, 66, 61];
  const fr = [quiet(), quiet(), ...tail.map((v, k) => { const f = quiet(); f[0] = v; f.sat = k ? 0 : 1; return f; }), quiet(), quiet()];
  const one = detectHits(fr, 58);
  check(one.length === 1 && one[0][0] === 2271 && one[0].sat === 1, 'clipped hit with 200 ms of ringing above the threshold: 1 hit, not ' + one.length);
  const again = fr.map((f) => f.slice());
  again[2 + 17][0] = 900;   // a new hit 170 ms later, on the ringing (64 before it)
  check(detectHits(again, 58).length === 2, 'a new hit on that ringing: 2 hits, not ' + detectHits(again, 58).length);
  const late = [quiet(), quiet(), quiet()];
  late[1][2] = 50; late[2][2] = 90;   // a soft hit starting at the end of a frame (50, below the threshold), 90 the next
  check(detectHits(late.concat([quiet()]), 58).length === 1, 'a hit split over two frames: 1 hit');
}
const allFinite = (q) => q.ok && [...q.proposal.gain, ...q.proposal.threshold, ...XT.map((k) => q.proposal[k])].every(Number.isFinite);
{
  // (a) every normal hit on the right rim clipped (real strength 3000..6000): calibrated from the clipped level
  const rr = detectHits(clipped(frames(3, 8, 3000, 3000)), 40);
  const q = compute(noise, weak, [zones[0], zones[1], zones[2], rr], cur);
  const c = WIRE[3];
  check(rr.length === 8 && rr.every((s) => s.sat === 1 << c), 'right rim: 8 hits, own sensor clipped in all: ' + rr.map((s) => s.sat));
  check(q.ok && q.proposal.role.join() === '3,2,1,0' && allFinite(q), 'right rim all clipped: ok, roles ' + (q.ok ? q.proposal.role : q.errors.join(' / ')));
  check(q.ok && q.measured.own[3] >= 1823 && q.measured.own[3] <= 2283 && q.proposal.gain[c] < r.proposal.gain[c],
    `right rim all clipped: own level = a clipped one (${q.ok && Math.round(q.measured.own[3])}), gain lower than with soft hits (${q.ok && q.proposal.gain[c]} < ${r.proposal.gain[c]})`);
  check(q.ok && q.notes.filter((n) => /飽和時の値/.test(n)).length === 1 && q.notes.some((n) => /^右ふち: /.test(n)), 'right rim all clipped: one note naming it');
}
{
  // (b) every zone hit hard enough to clip its own sensor every time (and, hitting the left rim, often the left face too)
  const hard = [0, 1, 2, 3].map((z) => detectHits(clipped(frames(z, 8, 3500, 2500)), 40));
  const q = compute(noise, weak, hard, cur);
  check(hard[0].some((s) => s.sat === ((1 << WIRE[0]) | (1 << WIRE[1]))), 'hard left rim hits clip the left face too');
  check(q.ok && q.proposal.role.join() === '3,2,1,0' && allFinite(q) && q.proposal.gain.every((g) => g > 25 && g < 400),
    'all zones clipped: ok, roles, gains inside the range ' + (q.ok ? q.proposal.gain : q.errors.join(' / ')));
  check(q.ok && [0, 1, 2, 3].every((z) => {
    const ch = WIRE[z];
    return Math.abs(q.proposal.threshold[ch] - Math.round(0.5 * Math.min(...weak[z].map((s) => s[ch])) * q.proposal.gain[ch] / 100)) <= 1;
  }), 'all zones clipped: thresholds still half the softest soft hit ' + (q.ok && q.proposal.threshold));
  check(q.ok && q.notes.filter((n) => /飽和時の値/.test(n)).length === 1 && q.notes.some((n) => /^左ふち・左面・右面・右ふち: /.test(n)),
    'all zones clipped: one note naming them: ' + (q.ok && q.notes.join(' / ')));
}
{
  // (c) every face hit also clips the same side's rim (the rim's level can read higher: polarity): the hits are still
  // the face's, the rim's own hits settle which sensor is which (left: the face is the lower CH, right: the rim)
  [[1, 0], [2, 3]].forEach(([fz, rz]) => {
    const leak = (from, to) => (from === fz && to === rz ? 1.0 : evenLeak(from, to));
    const fh = detectHits(clipped(frames(fz, 8, 3200, 2000, leak)), 40);
    const both = (1 << WIRE[fz]) | (1 << WIRE[rz]);
    check(fh.length === 8 && fh.every((s) => s.sat === both) && fh.some((s) => s[WIRE[rz]] > s[WIRE[fz]]),
      `zone ${fz}: face and rim clipped in every hit, the rim reading higher in some`);
    const zs = zones.slice();
    zs[fz] = fh;
    const q = compute(noise, weak, zs, cur);
    check(q.ok && q.proposal.role.join() === '3,2,1,0' && allFinite(q), `zone ${fz}, two sensors clipped: roles ` + (q.ok ? q.proposal.role : q.errors.join(' / ')));
    check(q.ok && !q.notes.some((n) => /ほかのセンサー|ばらつきました/.test(n)), `zone ${fz}, two sensors clipped: every hit used: ` + (q.ok && q.notes.join(' / ')));
  });
}
// face <-> rim time lock on the board (firmware 1.2.0): the lock keeps a face hit's rim out (and the other way round),
// so the same-side ratios stay low (at most 30) however strong the leak, without notes; across the sides as before
{
  const leak = (from, to) => (LEFT[from] === LEFT[to] ? 0.45 : (LEFT[from] ? 0.25 : 0.10));
  const zs = [0, 1, 2, 3].map((z) => detectHits(frames(z, 8, 600, 600, leak), 40));
  const g = compute(noise, weak, zs, cur).proposal.gain;
  const face = [WIRE[1], WIRE[2]], rim = [WIRE[0], WIRE[3]];
  const edgeHit = (side, share) => {
    const e = [6, 6, 6, 6];
    e[face[side]] = Math.round(500 * 100 / g[face[side]]);
    e[rim[side]] = Math.round(500 * share * 100 / g[rim[side]]);
    e.sat = 0;
    return e;
  };
  const edge = [[edgeHit(0, 0.8)], [edgeHit(1, 0.8)]];
  const off = compute(noise, weak, zs, cur, edge);
  const on = compute(noise, weak, zs, cur, edge, true, true);
  const same = XT.slice(0, 4);
  check(off.ok && same.every((n) => off.proposal[n] > 30) && off.notes.some((n) => /上限/.test(n)),
    'lock off: same-side ratios from the leak, capped with a note: ' + (off.ok && same.map((n) => off.proposal[n]).join(' / ')));
  check(on.ok && same.every((n) => on.proposal[n] >= 20 && on.proposal[n] <= 30),
    'lock on: same-side ratios 20..30: ' + (on.ok && same.map((n) => on.proposal[n]).join(' / ')));
  check(on.ok && on.proposal.xtalk_l2r_pct === off.proposal.xtalk_l2r_pct && on.proposal.xtalk_r2l_pct === off.proposal.xtalk_r2l_pct,
    'lock on: left/right ratios as without it');
  check(on.ok && !on.notes.length, 'lock on: no notes: ' + (on.ok && on.notes.join(' / ')));
  const quiet = compute(noise, weak, zones, cur, [[], []], true, true);   // 30 % leak: 43 without the lock
  check(quiet.ok && same.every((n) => quiet.proposal[n] === 30), 'lock on, 30 % leak -> 30: ' + (quiet.ok && same.map((n) => quiet.proposal[n]).join(' / ')));
}
// Both faces together. This is based on LEVELS, independent of the key events the
// original settings accepted. Zones are mirrored, with the largest leak on the rims.
{
  const single = (z, across) => {
    const s = [10, 10, 10, 10];
    s[WIRE[z]] = 1000;
    s[WIRE[3 - z]] = across;
    return s;
  };
  const quiet = [4, 4, 4, 4];
  const light = WIRE.map((c) => Array.from({ length: 5 }, () => WIRE.map((_, i) => i === c ? 240 : 8)));
  const norm = WIRE.map((_, z) => Array.from({ length: 8 }, () => single(z, z === 0 || z === 3 ? 440 : 180)));
  const pair = (left, right) => [10, right, left, 10];
  const five = (sample) => Array.from({ length: 5 }, () => sample.slice());
  const run = (pairs, extra = {}, normal = norm, perSide = true) =>
    compute(quiet, light, normal, { ...cur, ...extra }, [[], []], perSide, true, pairs);
  const base = run([]);
  const same = (r) => JSON.stringify(r.proposal) === JSON.stringify(base.proposal);
  check(base.ok && !base.measured.paired && base.proposal.xtalk_r2l_pct === 60, 'skipping the double hit step preserves single-hit results');
  const right = five(pair(460, 1000)), left = five(pair(1000, 460));
  const adjusted = run(right);
  check(adjusted.proposal.xtalk_r2l_pct === 45 && adjusted.proposal.xtalk_l2r_pct === 60 &&
    adjusted.measured.paired.used === 5 && adjusted.measured.paired.changes.length === 1,
    'right-dominant pairs lower only the right-to-left ratio');
  check(!adjusted.notes.some((n) => n.includes('右→左') && n.includes('上限')), 'no obsolete cap note after paired adjustment');
  check(run(left).proposal.xtalk_l2r_pct === 45 && run(left, {}, norm, false).proposal.xtalk_l2r_pct === 45,
    'opposite direction and firmware with shared face/rim parameters');
  const both = run([...right.slice(0, 2), ...left.slice(0, 2), pair(1000, 1000)]);
  check(both.measured.paired.changes.length === 2 && both.proposal.xtalk_l2r_pct === 45 &&
    both.proposal.xtalk_r2l_pct === 45, 'two observations per direction adjust both');
  check(same(run([right[0], ...five(pair(800, 840)).slice(1)])) && same(run(right.slice(0, 2))),
    'one weak hand or fewer than three valid pairs cannot lower ratios');
  check(run(five(pair(260, 1000))).proposal.xtalk_r2l_pct === 45, 'single rim spill sets the floor');
  check(run(right, { crossMaskPct: 52 }).proposal.xtalk_r2l_pct === 52 &&
    same(run(right, { crossMaskPct: 70 })), 'respect the board mask without raising the single-hit estimate');
  const invalid = [pair(180, 1000), pair(110, 1000), [50, 1000, 500, 700], pair(490, 1000), pair(460, 1000)];
  invalid[3].sat = 2;
  invalid[4].gap = true;
  const rejected = run(invalid);
  check(same(rejected) && rejected.measured.paired.used === 0 && rejected.measured.paired.clipped === 1,
    'exclude spill alone, below threshold, rim, clipping and missing reports');
  const delayed = norm.slice();
  delayed[3] = norm[3].map((s) => Object.assign(s.slice(), { peakAt: [0, 0, 0, 1] }));
  check(run(right, { dynTauMs: 40 }, delayed).proposal.xtalk_r2l_pct === 58,
    'delayed rim spill must still be below the decaying mask');
  delayed[3][0].gap = true;
  check(same(run(right, {}, delayed)), 'lost single-hit frame prevents lowering its directional ratio');
  const edgeOnly = compute(quiet, light, norm, cur, [[], [single(2, 550)]], true, false, right);
  check(edgeOnly.proposal.xtalk_r2l_pct === 60, 'near-rim single hit cannot be mistaken for both faces');
  const extraWeak = light.map((samples) => samples.slice());
  extraWeak[3].push([240, 4, 4, 125]);
  const weakLeak = compute(quiet, extraWeak, norm, cur, [[], []], true, true, right);
  check(weakLeak.proposal.xtalk_r2l_pct === 54, 'weak single hits above the proposed threshold protect against leakage');
  const gap = five(pair(460, 1000));
  gap.forEach((s) => { s.peakAt = [0, 0, 3, 0]; });
  check(same(run(gap, { dynTauMs: 40 })) && run(gap, { dynTauMs: 500 }).proposal.xtalk_r2l_pct < 60,
    'threshold decay protects the later hand, using the actual time constant');
  gap.forEach((s) => { s.peakAt = [0, 2, 0, 0]; });
  check(same(run(gap)), 'a strong second hand must not be mistaken for the first hand');
  const scaled = (s) => s.map((n, i) => n * [0.5, 0.5, 2, 2][i]);
  const other = compute(scaled(quiet), light.map((a) => a.map(scaled)), norm.map((a) => a.map(scaled)),
    { gain: [50, 50, 200, 200] }, [[], []], true, true, right.map(scaled));
  check(JSON.stringify(other.proposal) === JSON.stringify(adjusted.proposal), 'undo current gains before comparing mirrored pairs');
  const stream = Array.from({ length: 45 }, (_, i) => Object.assign([2, 2, 2, 2], { tMs: (0xFFFFFFEC + i * 10) >>> 0 }));
  stream[1][1] = 1000; stream[5][2] = 650; stream[6].sat = 4;
  stream[31][2] = 870; stream[32][1] = 920; stream[32].tMs += 30;
  const found = detectHits(stream, 40, 15, null, true);
  check(found.length === 2 && found[0][2] === 650 && found[0].peakAt[2] === 4 && found[0].sat === 4 &&
    !found[0].gap && found[1].gap, 'pair window covers offset hands, saturation, wrap and missing reports');
  check(detectHits(stream, 40)[0][2] === 2, 'original single-hit window unchanged');
  const latePair = five(pair(460, 1000));
  latePair.forEach((s) => { s.peakAt = [0, 0, 5, 0]; });
  check(run(latePair).measured.paired.used === 0, 'widely separated face peaks are not simultaneous hits');
  const stable = [pair(900, 900), ...right.slice(0, 2), pair(5, 1000), Object.assign(pair(460, 1000), { sat: 4 })];
  check(run(stable).measured.paired.used === 3 && run(stable).proposal.xtalk_r2l_pct === 45,
    'three valid pairs suffice even if two attempts were invalid');
}
// error cases & threshold note edge cases
const bad = compute(noise, weak, [zones[0], zones[0], zones[2], zones[3]], cur);
check(!bad.ok && /同じセンサー/.test(bad.errors[0]), 'two zones on one sensor -> error');
const few = compute(noise, weak, [zones[0].slice(0, 2), zones[1], zones[2], zones[3]], cur);
check(!few.ok, 'too few hits -> error');
const zeroGain = compute(noise, weak, zones, { gain: [0, 100, 100, 100] });
check(!zeroGain.ok, 'zero current gain -> error instead of Infinity');
{
  // High noise raising threshold above 30% of weakest normal must NOT emit the contradictory "soft ~= normal" note
  const hit4 = (z, v) => { const s = [5, 5, 5, 5]; s[z] = v; s.sat = 0; return s; };
  const n4 = [100, 10, 10, 10];
  const wk4 = [[hit4(0, 180), hit4(0, 190)], [hit4(1, 180), hit4(1, 190)], [hit4(2, 180), hit4(2, 190)], [hit4(3, 180), hit4(3, 190)]];
  const nm4 = [0, 1, 2, 3].map((z) => [hit4(z, 500), hit4(z, 520), hit4(z, 540), hit4(z, 510)]);
  const q = compute(n4, wk4, nm4, cur);
  check(q.ok && q.proposal.threshold[0] === 200 &&
    q.notes.some((m) => /^CH0: 弱い打撃/.test(m)) &&
    !q.notes.some((m) => /^CH0: .*あまり差がありませんでした/.test(m)),
    'noise-raised threshold does not add contradictory soft~=normal note: ' + (q.ok && q.notes.join(' / ')));
  check(q.ok && Array.isArray(q.measured.noiseNew) && q.measured.noiseNew[0] === 100, 'measured.noiseNew reported at new gain');
  // Clamped > 4000 threshold: note text matches clamped 4000
  const hugeNoise = compute([3000, 10, 10, 10], wk4, nm4, cur);
  check(hugeNoise.ok && hugeNoise.proposal.threshold[0] === 4000 &&
    hugeNoise.notes.some((m) => /^CH0: .*しきい値を 4000 に設定しました/.test(m)),
    'threshold note reflects clamped 4000: ' + (hugeNoise.ok && hugeNoise.notes.join(' / ')));
}
console.log(`calibration: ${checks} checks, ${fails} failed`);
console.log('RESULT: ' + (fails ? 'FAIL' : 'PASS'));
process.exit(fails ? 1 : 0);
