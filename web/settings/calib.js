// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

// KTaiko auto-calibration (pure functions; used by app.js, tested by firmware/tests/web_calib_test.js).
// Input comes from the monitor's LEVELS stream: per 10 ms the max envelope of each channel (current gain applied).
(function (root) {
  'use strict';
  const ZONE_LEFT = [true, true, false, false];   // zone 0 L-rim, 1 L-face, 2 R-face, 3 R-rim
  const ZONE_FACE = [false, true, true, false];
  const ZONE_JA = ['左ふち', '左面', '右面', '右ふち'];
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0; };

  // Largest level of a frame, each channel multiplied by weight[c] (null = 1). The page passes 100 / gain, so
  // a hit counts the same on every channel however different their current gains are.
  const frameMax = (f, weight) => Math.max(...f.map((v, c) => (weight ? v * weight[c] : v)));

  // Pick hits out of a LEVELS frame sequence: a frame whose (weighted) max channel level reaches `thr`, at
  // least `gapFrames` after the previous hit. The sample is the per-channel max over that frame and the next two
  // (30 ms: the hit, its ringing and the crosstalk into the other sensors). A frame may carry the LEVELS
  // saturation bits as `frame.sat`; they are OR-ed into `sample.sat`.
  function detectHits(frames, thr, gapFrames = 15, weight = null) {
    const hits = [];
    let last = -1e9;
    for (let i = 0; i < frames.length; i++) {
      if (frameMax(frames[i], weight) >= thr && i - last >= gapFrames) {
        const s = [0, 0, 0, 0];
        s.sat = 0;
        for (let k = i; k < Math.min(frames.length, i + 3); k++) {
          frames[k].forEach((v, c) => { s[c] = Math.max(s[c], v); });
          s.sat |= frames[k].sat || 0;
        }
        hits.push(s);
        last = i;
      }
    }
    return hits;
  }

  // noise[c]: max level with the drum untouched; weak[z] / normal[z]: hit samples while the user hit zone z as
  // softly as a hit that should still count / with normal strength; cur: {gain[c]} current settings.
  // Returns proposal + notes (Japanese).
  function compute(noise, weak, normal, cur) {
    const notes = [], errors = [];
    const raw = (v, c) => (v * 100) / cur.gain[c];
    const strongest = (s) => { const r = s.map(raw); return r.indexOf(Math.max(...r)); };
    // 1. which channel answers each zone (normal hits)
    const chOfZone = normal.map((samples, z) => {
      if (samples.length < 3) { errors.push(`${ZONE_JA[z]}を普通に叩いた打撃が ${samples.length} 回しか検出できませんでした（3 回以上必要）`); return -1; }
      const votes = [0, 0, 0, 0];
      samples.forEach((s) => { votes[strongest(s)]++; });
      const c = votes.indexOf(Math.max(...votes));
      if (votes[c] < samples.length * 0.75) notes.push(`${ZONE_JA[z]}: 一番反応した CH が打撃ごとに違いました（CH${c} が ${votes[c]}/${samples.length} 回）。叩く位置か配線を確認してください`);
      return c;
    });
    if (errors.length) return { ok: false, errors, notes };
    if (new Set(chOfZone).size !== 4) {
      return { ok: false, errors: ['2 つの部位が同じセンサーに反応しました（' + chOfZone.map((c, z) => `${ZONE_JA[z]}→CH${c}`).join('、') + '）。配線を確認してください'], notes };
    }
    // only the normal hits that the zone's own sensor answered most strongly: a hit on another zone (or its
    // ringing) would otherwise lower the threshold and raise the crosstalk ratios
    const good = normal.map((samples, z) => samples.filter((s) => strongest(s) === chOfZone[z] && raw(s[chOfZone[z]], chOfZone[z]) > 0));
    good.forEach((g, z) => {
      const other = normal[z].length - g.length;
      if (g.length < 3) errors.push(`${ZONE_JA[z]}を普通に叩いた打撃のうち、CH${chOfZone[z]} が一番強く反応したのは ${g.length} 回だけでした（3 回以上必要）。叩く位置を確認してください`);
      else if (other) notes.push(`${ZONE_JA[z]}を普通に叩いた打撃のうち ${other} 回は、ほかのセンサーの方が強く反応したので使いませんでした`);
    });
    if (errors.length) return { ok: false, errors, notes };
    normal = good;
    // the input clipped: the hit's own level is cut off at the end of the ADC range, so the crosstalk ratios
    // come out too high (the other sensors were not cut off)
    normal.forEach((samples, z) => {
      const c = chOfZone[z], n = samples.filter((s) => (s.sat || 0) >> c & 1).length;
      if (n) notes.push(`${ZONE_JA[z]}: 普通の打撃のうち ${n} 回で入力が飽和しました。クロストークの比率が大きめに出るので、提案の比率が高すぎる場合は少し弱く叩いてやり直してください`);
    });
    const role = [0, 0, 0, 0];
    chOfZone.forEach((c, z) => { role[c] = z; });
    // 2. gains: equalise the median own response of the four sensors
    const own = chOfZone.map((c, z) => median(normal[z].map((s) => raw(s[c], c))));
    const target = median(own);
    const gain = [0, 0, 0, 0];
    chOfZone.forEach((c, z) => { gain[c] = Math.round(clamp((100 * target) / own[z], 25, 400)); });
    chOfZone.forEach((c, z) => { if (gain[c] === 25 || gain[c] === 400) notes.push(`CH${c} の感度が調整範囲の端（${gain[c]}%）になりました。センサーの取り付けを確認してください`); });
    const lv = (v, c) => (raw(v, c) * gain[c]) / 100;   // level with the new gains
    // 3. thresholds: half the softest of the soft hits, at least 3x noise; not above 30 % of the weakest normal hit
    const threshold = [0, 0, 0, 0], weakMin = [null, null, null, null];
    chOfZone.forEach((c, z) => {
      const n = lv(noise[c], c);
      const weakestNormal = Math.min(...normal[z].map((s) => lv(s[c], c)));
      const soft = (weak[z] || []).filter((s) => strongest(s) === c);   // hits on another zone are not used
      const other = (weak[z] || []).length - soft.length;
      if (other) notes.push(`${ZONE_JA[z]}を弱く叩いた打撃のうち ${other} 回は、ほかのセンサーの方が強く反応したので使いませんでした`);
      let t;
      if (soft.length < 2) {
        t = Math.max(30, Math.ceil(3 * n));
        if (t > 0.3 * weakestNormal) t = Math.max(Math.ceil(1.5 * n), Math.round(0.3 * weakestNormal), 10);
        notes.push(`CH${c}: 弱く叩いた打撃が足りないため、しきい値はノイズから決めました（${t}）`);
      } else {
        const w = Math.min(...soft.map((s) => lv(s[c], c)));
        weakMin[c] = Math.round(w);
        t = Math.round(0.5 * w);
        if (t < Math.max(10, Math.ceil(3 * n))) {
          t = Math.max(Math.ceil(2 * n), t, 10);
          notes.push(`CH${c}: 弱い打撃（${Math.round(w)}）がノイズ（${Math.round(n)}）に近いため、しきい値を ${t} にしました。` +
            'これより弱い打撃は入らないことがあります。センサーの取り付けを確認してください');
        }
        if (t > 0.3 * weakestNormal) {
          t = Math.max(Math.round(0.3 * weakestNormal), Math.ceil(2 * n), 10);
          notes.push(`CH${c}: 弱く叩いた打撃が普通の打撃とあまり変わらない強さでした。しきい値は普通の打撃に合わせて ${t} にしました`);
        }
      }
      threshold[c] = clamp(t, 5, 4000);
    });
    // 4. crosstalk ratios measured with the new gains, one per direction: from the zone hit into the others
    const leak = { face_to_rim_pct: 0, rim_to_face_pct: 0, xtalk_l2r_pct: 0, xtalk_r2l_pct: 0 };
    chOfZone.forEach((c, z) => normal[z].forEach((s) => {
      const hit = lv(s[c], c);
      for (let j = 0; j < 4; j++) {
        if (j === c) continue;
        const k = ZONE_LEFT[role[j]] === ZONE_LEFT[z] ? (ZONE_FACE[z] ? 'face_to_rim_pct' : 'rim_to_face_pct')
          : (ZONE_LEFT[z] ? 'xtalk_l2r_pct' : 'xtalk_r2l_pct');
        leak[k] = Math.max(leak[k], lv(s[j], j) / hit);
      }
    }));
    const ratio = {};
    for (const [k, m] of Object.entries(leak)) {
      const across = k.startsWith('xtalk');
      ratio[k] = Math.round(clamp(m * 125 + 5, across ? 15 : 20, across ? 60 : 90));
      if (across && m * 125 + 5 > 60) notes.push(`${k === 'xtalk_l2r_pct' ? '左→右' : '右→左'}の漏れが大きい（最大 ${Math.round(m * 100)}%）ため、比率を上限の 60% にしました。左右同時の大音符が片方だけになる場合は、センサーの間に振動を遮るものを入れてください`);
    }
    return {
      ok: true, notes, errors,
      measured: { chOfZone, own, noise, weakMin, leak },
      proposal: { role, gain, threshold, ...ratio },
    };
  }

  const api = { detectHits, compute, median, frameMax };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KTaikoCalib = api;
})(typeof window !== 'undefined' ? window : globalThis);
