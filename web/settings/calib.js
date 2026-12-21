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
  const SIDE_JA = ['左', '右'];
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const clippedOn = (s, c) => (((s.sat || 0) >> c) & 1) === 1;
  // crosstalk ratios in display order: per side (firmware 1.1.0 and later) or one face<->rim pair for both sides
  const XT_KEYS = (perSide) => (perSide
    ? ['face_to_rim_l_pct', 'rim_to_face_l_pct', 'face_to_rim_r_pct', 'rim_to_face_r_pct', 'xtalk_l2r_pct', 'xtalk_r2l_pct']
    : ['face_to_rim_pct', 'rim_to_face_pct', 'xtalk_l2r_pct', 'xtalk_r2l_pct']);
  const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0; };
  // the 24 ways to give the four zones one channel each
  const PERMS = [];
  (function perms(p) { if (p.length === 4) PERMS.push(p); else for (let c = 0; c < 4; c++) if (!p.includes(c)) perms([...p, c]); })([]);

  // Largest level of a frame, each channel multiplied by weight[c] (null = 1). The page passes 100 / gain, so
  // a hit counts the same on every channel however different their current gains are.
  const frameMax = (f, weight) => Math.max(...f.map((v, c) => (weight ? v * weight[c] : v)));
  // Include the later hand of a big note, even if the first hit falls at a report boundary.
  const PAIR_FRAMES = 6;

  // Pick hits out of a LEVELS frame sequence: a frame whose (weighted) max channel level reaches `thr` and at least
  // twice the lower of the two frames before it, at least `gapFrames` after the previous hit. The rise keeps out the
  // ringing of a hard (clipped) hit, which can stay above `thr` for longer than the gap; a new hit on top of it still
  // rises well above it (the lower of two frames: a hit that starts at the end of a frame counts in the next one).
  // The sample is the per-channel max over that frame and the next two (30 ms: the hit, its ringing and the crosstalk
  // into the other sensors). A frame may carry the LEVELS saturation bits as `frame.sat`; they are OR-ed into
  // `sample.sat`.
  function detectHits(frames, thr, gapFrames = 15, weight = null, paired = false) {
    const hits = [];
    const level = frames.map((f) => frameMax(f, weight));
    let last = -1e9;
    for (let i = 0; i < frames.length; i++) {
      const before = Math.min(i > 0 ? level[i - 1] : 0, i > 1 ? level[i - 2] : 0);
      if (level[i] >= thr && level[i] >= 2 * before && i - last >= gapFrames) {
        const s = [0, 0, 0, 0];
        s.sat = 0;
        s.peakAt = [0, 0, 0, 0];
        const end = i + (paired ? PAIR_FRAMES : 3);
        for (let k = i; k < Math.min(frames.length, end); k++) {
          if (k > i && ((frames[k].tMs - frames[k - 1].tMs) >>> 0) > 15) s.gap = true;
          frames[k].forEach((v, c) => {
            if (v > s[c]) s.peakAt[c] = k - i;
            s[c] = Math.max(s[c], v);
          });
          s.sat |= frames[k].sat || 0;
        }
        hits.push(s);
        last = i;
      }
    }
    return hits;
  }

  // LEVELS reports retain peaks even when the detector suppressed one face. Use the proposed
  // wiring and gains, never the current key events, to estimate how much masking a pair tolerates.
  function adjustPairs(pairs, singles, chOfZone, lv, threshold, leak, ratio, cur, notes) {
    const [lr, left, right, rr] = chOfZone;
    // The other face may be above its static threshold on a single hit. Require more
    // evidence than the measured face-to-face spill before treating that as two hands.
    const faceSpill = [0, 0];
    const guard = { ...leak };
    const tau = cur.dynTauMs || 40;
    singles.forEach((samples, z) => {
      const src = chOfZone[z], side = ZONE_LEFT[z] ? 0 : 1;
      const key = side ? 'xtalk_r2l_pct' : 'xtalk_l2r_pct';
      for (const s of samples) {
        if (s.gap) { guard[key] = 1; continue; }
        const own = lv(s[src], src);
        if (own < threshold[src]) continue;
        for (const dst of side ? [left, lr] : [right, rr]) {
          const other = lv(s[dst], dst);
          if (other < threshold[dst]) continue;
          // A delayed leak arrives after the mask has started decaying. Allow for
          // the measured peak separation when setting the single-hit safety margin.
          const lag = s.peakAt ? Math.max(0, s.peakAt[dst] - s.peakAt[src]) * 10 : 0;
          guard[key] = Math.max(guard[key], other / own * Math.exp(lag / tau));
          if (ZONE_FACE[z] && (dst === left || dst === right)) faceSpill[side] = Math.max(faceSpill[side], other / own);
        }
      }
    });
    const risks = { xtalk_l2r_pct: [], xtalk_r2l_pct: [] };
    let used = 0;
    for (const s of pairs) {
      if (s.sat || s.gap) continue;
      const l = lv(s[left], left), r = lv(s[right], right);
      if (!(l >= threshold[left] && r >= threshold[right]) || l <= lv(s[lr], lr) || r <= lv(s[rr], rr)) continue;
      if (r <= l * faceSpill[0] || l <= r * faceSpill[1]) continue;
      const delta = s.peakAt ? s.peakAt[right] - s.peakAt[left] : 0;
      if (Math.abs(delta) > 4) continue;
      used++;
      // A stronger peak arriving later cannot mask a face that has already fired.
      if ((l > r && delta < 0) || (r > l && delta > 0)) continue;
      const key = l > r ? 'xtalk_l2r_pct' : 'xtalk_r2l_pct';
      // The peaks can be anywhere within their 10 ms bins. Only credit the minimum
      // elapsed time for decay, and never infer precise timing within the same bin.
      const gap = Math.max(0, Math.abs(delta) - 1) * 10;
      const limit = 100 * Math.min(l, r) / Math.max(l, r) * Math.exp(gap / tau);
      if (limit < ratio[key]) risks[key].push(limit);
    }
    const result = { total: pairs.length, used, clipped: pairs.filter((s) => s.sat).length, changes: [] };
    if (used < 3) {
      notes.push('有効な両面打ちが3組未満のため、単打の測定値を使いました。');
      return result;
    }
    for (const [key, limits] of Object.entries(risks)) {
      if (limits.length < 2) continue;
      const label = key === 'xtalk_l2r_pct' ? '左→右' : '右→左';
      // Ignore a single unusually weak hand. Keep at least one percentage point above
      // observed single-hit leakage, including the rims which share the direction setting.
      const target = Math.floor(limits.sort((a, b) => a - b)[1]) - 1;
      const floor = Math.max(15, cur.crossMaskPct || 0, Math.ceil(100 * guard[key]) + 1);
      const before = ratio[key];
      const after = Math.max(floor, target);
      if (after < before) {
        ratio[key] = after;
        result.changes.push({ key, before, after });
      }
      if (floor > target) notes.push(`${label}は単打の誤反応防止を優先しました。両面打ちで片方が抜ける場合があります。`);
    }
    return result;
  }

  // noise[c]: max level with the drum untouched; weak[z] / normal[z]: hit samples while the user hit zone z as
  // softly as a hit that should still count / with normal strength; cur: {gain[c]} current settings and
  // {defThreshold[c]} the board's default thresholds (used when there are no soft hits); dynTauMs and
  // crossMaskPct describe masking between hits. pairs: optional simultaneous face hits. edge[side]:
  // samples of the left (0) / right (1) face hit near its rim; perSide: the board has per-side face<->rim ratios;
  // lock: the board's face<->rim time lock is on (firmware 1.2.0), which keeps the rim out of a face hit and the
  // other way round, so the same-side ratios stay at most 30 (higher ones only cost fast face<->rim changes).
  // Returns proposal + notes (Japanese).
  function compute(noise, weak, normal, cur, edge = [[], []], perSide = true, lock = false, pairs = []) {
    const notes = [], errors = [];
    if (!cur || !Array.isArray(cur.gain) || cur.gain.length < 4 || cur.gain.some((g) => !(g > 0))) {
      return { ok: false, errors: ['現在の感度設定が不正です'], notes };
    }
    const raw = (v, c) => (v * 100) / cur.gain[c];
    // The channels that may have answered a hit most strongly. A clipped channel's real level is beyond the ADC range,
    // so it outranks every unclipped one; between clipped channels the levels are only the distances from the
    // baseline to the rail the input hit (polarity, not strength), so they all stay in.
    const loudest = (s) => {
      const cl = [0, 1, 2, 3].filter((c) => clippedOn(s, c));
      if (cl.length) return cl;
      const r = s.map(raw);
      return [r.indexOf(Math.max(...r))];
    };
    // 1. which channel answers each zone (normal hits). count[z][c]: hits on zone z that channel c may have answered
    // most strongly. Each zone gets one of its most counted channels, one channel per zone: a tie (hits that clipped
    // two sensors) is settled by the other zones, then by the larger summed level.
    const count = [], total = [];
    normal.forEach((samples, z) => {
      if (samples.length < 3) errors.push(`${ZONE_JA[z]}の通常の打撃が ${samples.length} 回しか検出できませんでした（3 回以上必要）`);
      count[z] = [0, 0, 0, 0]; total[z] = [0, 0, 0, 0];
      samples.forEach((s) => { loudest(s).forEach((c) => { count[z][c]++; total[z][c] += raw(s[c], c); }); });
    });
    if (errors.length) return { ok: false, errors, notes };
    const top = count.map((v) => Math.max(...v));
    let chOfZone = null, best = -1;
    PERMS.forEach((p) => {
      const s = p.reduce((a, c, z) => a + total[z][c], 0);
      if (p.every((c, z) => count[z][c] === top[z]) && s > best) { chOfZone = p; best = s; }
    });
    if (!chOfZone) {
      const first = count.map((v, z) => v.indexOf(top[z]));
      return { ok: false, errors: ['複数の部位で同じセンサーが反応しました（' + first.map((c, z) => `${ZONE_JA[z]}→CH${c}`).join('、') + '）。配線を確認してください'], notes };
    }
    chOfZone.forEach((c, z) => {
      const k = normal[z].length;
      if (count[z][c] < k * 0.75) notes.push(`${ZONE_JA[z]}: 最も強く反応した CH が打撃ごとにばらつきました（CH${c} が ${count[z][c]}/${k} 回）。叩く位置か配線を確認してください`);
    });
    // only the normal hits that the zone's own sensor answered most strongly: a hit on another zone (or its
    // ringing) would otherwise lower the threshold and raise the crosstalk ratios
    const good = normal.map((samples, z) => samples.filter((s) => loudest(s).includes(chOfZone[z]) && raw(s[chOfZone[z]], chOfZone[z]) > 0));
    good.forEach((g, z) => {
      const other = normal[z].length - g.length;
      if (g.length < 3) errors.push(`${ZONE_JA[z]}の通常の打撃のうち、CH${chOfZone[z]} が最も強く反応したのは ${g.length} 回だけでした（3 回以上必要）。叩く位置を確認してください`);
      else if (other) notes.push(`${ZONE_JA[z]}の通常の打撃のうち ${other} 回は、ほかのセンサーのほうが強く反応したため計算から除外しました`);
    });
    if (errors.length) return { ok: false, errors, notes };
    normal = good;
    const role = [0, 0, 0, 0];
    chOfZone.forEach((c, z) => { role[c] = z; });
    // 2. gains: equalise the median own response of the four sensors. A clipped hit ranks as the strongest (its real
    // level is beyond the ADC range). With half or more of them clipped the median is a clipped hit, read at the ADC
    // headroom: that channel gets the lowest gain the measurement can tell (its real sensitivity may be higher still),
    // and its hard hits, which the detector also sees clipped, come out as strong as the other sensors' normal hits.
    const clippedZones = [];
    const own = chOfZone.map((c, z) => {
      const v = normal[z].map((s) => [clippedOn(s, c), raw(s[c], c)]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const [clipped, level] = v[Math.floor((v.length - 1) / 2)];
      if (clipped) clippedZones.push(ZONE_JA[z]);
      return level;
    });
    if (clippedZones.length) notes.push(`${clippedZones.join('・')}: 通常の打撃の過半数で入力が飽和したため、飽和時の値をもとに感度を合わせました`);
    const target = median(own);
    const gain = [0, 0, 0, 0];
    chOfZone.forEach((c, z) => { gain[c] = Math.round(clamp((100 * target) / own[z], 25, 400)); });
    chOfZone.forEach((c, z) => { if (gain[c] === 25 || gain[c] === 400) notes.push(`CH${c} の感度が調整範囲の${gain[c] === 25 ? '下限' : '上限'}（${gain[c]}%）に達しました。センサーの取り付けを確認してください`); });
    const lv = (v, c) => (raw(v, c) * gain[c]) / 100;   // level with the new gains
    // 3. thresholds: half the softest of the soft hits, at least 3x noise; not above 30 % of the weakest normal hit
    const threshold = [0, 0, 0, 0], weakMin = [null, null, null, null], noiseNew = [0, 0, 0, 0];
    chOfZone.forEach((c, z) => {
      const n = lv(noise[c], c);
      noiseNew[c] = Math.round(n);
      const weakestNormal = Math.min(...normal[z].map((s) => lv(s[c], c)));
      const soft = (weak[z] || []).filter((s) => loudest(s).includes(c) && raw(s[c], c) > 0);   // hits on another zone are not used
      const other = (weak[z] || []).length - soft.length;
      if (other) notes.push(`${ZONE_JA[z]}の弱い打撃のうち ${other} 回は、ほかのセンサーのほうが強く反応したため計算から除外しました`);
      let t;
      if (soft.length < 2) {
        // the board's default threshold (cur.defThreshold, set for gain 100) at the new gain; without it 30
        const def = cur.defThreshold ? Math.round((cur.defThreshold[c] * gain[c]) / 100) : 30;
        t = Math.max(def, Math.ceil(3 * n));
        if (t > 0.3 * weakestNormal) t = Math.max(Math.ceil(1.5 * n), Math.round(0.3 * weakestNormal), 10);
        t = clamp(t, 5, 4000);
        notes.push(`CH${c}: 弱く叩いた打撃が足りないため、しきい値は${cur.defThreshold ? '既定値' : 'ノイズ'}から算出しました（${t}）`);
      } else {
        const w = Math.min(...soft.map((s) => lv(s[c], c)));
        weakMin[c] = Math.round(w);
        const rawT = Math.round(0.5 * w);
        if (rawT < Math.max(10, Math.ceil(3 * n))) {
          t = clamp(Math.max(Math.ceil(2 * n), rawT, 10), 5, 4000);
          notes.push(`CH${c}: 弱い打撃（${Math.round(w)}）がノイズ（${Math.round(n)}）に近いため、しきい値を ${t} に設定しました。` +
            'これより弱い打撃は反応しないことがあります。センサーの取り付けを確認してください');
        } else if (rawT > 0.3 * weakestNormal) {
          t = clamp(Math.max(Math.round(0.3 * weakestNormal), Math.ceil(2 * n), 10), 5, 4000);
          notes.push(`CH${c}: 弱く叩いた打撃と通常の打撃の強さにあまり差がありませんでした。しきい値は通常の打撃に合わせて ${t} に設定しました`);
        } else {
          t = clamp(rawT, 5, 4000);
        }
      }
      threshold[c] = t;
    });
    // 4. crosstalk ratios measured with the new gains, one per direction: from the zone hit into the others. Clipped
    // hits count as they are: the detector compares the other sensors with the clipped peak, too, and the strongest
    // hits (clipped) leak the most.
    const sameKey = (z) => (ZONE_FACE[z] ? 'face_to_rim' : 'rim_to_face') + (ZONE_LEFT[z] ? '_l_pct' : '_r_pct');
    const leak = Object.fromEntries(XT_KEYS(true).map((k) => [k, 0]));
    chOfZone.forEach((c, z) => normal[z].forEach((s) => {
      const hit = lv(s[c], c);
      for (let j = 0; j < 4; j++) {
        if (j === c) continue;
        const k = ZONE_LEFT[role[j]] === ZONE_LEFT[z] ? sameKey(z) : (ZONE_LEFT[z] ? 'xtalk_l2r_pct' : 'xtalk_r2l_pct');
        leak[k] = Math.max(leak[k], lv(s[j], j) / hit);
      }
    }));
    // face hits near the rim: the rim sensor can answer nearly as strongly as the face, or more. A hit whose loudest
    // sensor may be on the other side (that side was hit) is not used.
    const edgeLeak = [0, 0];
    [0, 1].forEach((side) => {
      const fc = chOfZone[side ? 2 : 1], rc = chOfZone[side ? 3 : 0], k = side ? 'face_to_rim_r_pct' : 'face_to_rim_l_pct';
      (edge[side] || []).forEach((s) => {
        if (loudest(s).some((j) => ZONE_LEFT[role[j]] !== (side === 0)) || !(raw(s[fc], fc) > 0)) return;
        edgeLeak[side] = Math.max(edgeLeak[side], lv(s[rc], rc) / lv(s[fc], fc));
      });
      leak[k] = Math.max(leak[k], edgeLeak[side]);
    });
    const ratio = {};
    for (const [k, m] of Object.entries(leak)) {
      const across = k.startsWith('xtalk'), cap = across ? 60 : lock ? 30 : 90, pct = Math.round(m * 100);
      ratio[k] = Math.round(clamp(m * 125 + 5, across ? 15 : 20, cap));
      if (m * 125 + 5 <= cap || (lock && !across)) continue;
      if (across) continue;
      const side = k.includes('_l_') ? 0 : 1, S = SIDE_JA[side], face = k.startsWith('face');
      if (face && edgeLeak[side] >= m) notes.push(`${S}面のふち寄りを叩いたときに${S}ふちが強く反応するため（最大 ${pct}%）、比率を上限の 90% に設定しました`);
      else notes.push(`${face ? `${S}面→${S}ふち` : `${S}ふち→${S}面`}の漏れが大きい（最大 ${pct}%）ため、比率を上限の 90% に設定しました`);
    }
    let paired = null;
    if (pairs.length) {
      const singles = normal.map((samples, z) => samples.concat(
        (weak[z] || []).filter((s) => loudest(s).includes(chOfZone[z])),
        ZONE_FACE[z] ? (edge[z - 1] || []).filter((s) => loudest(s).includes(chOfZone[z])) : []));
      paired = adjustPairs(pairs, singles, chOfZone, lv, threshold, leak, ratio, cur, notes);
    }
    for (const k of ['xtalk_l2r_pct', 'xtalk_r2l_pct']) {
      if (ratio[k] === 60 && leak[k] * 125 + 5 > 60) {
        notes.push(`${k === 'xtalk_l2r_pct' ? '左→右' : '右→左'}の漏れが大きい（最大 ${Math.round(leak[k] * 100)}%）ため、比率を上限の 60% に設定しました。左右同時の大音符が片方だけになる場合は、防振材を入れるなどセンサー間の振動の伝わりを抑えてください`);
      }
    }
    // a board without per-side ratios: the larger side for both
    const out = (o) => (perSide ? o : {
      face_to_rim_pct: Math.max(o.face_to_rim_l_pct, o.face_to_rim_r_pct),
      rim_to_face_pct: Math.max(o.rim_to_face_l_pct, o.rim_to_face_r_pct),
      xtalk_l2r_pct: o.xtalk_l2r_pct, xtalk_r2l_pct: o.xtalk_r2l_pct,
    });
    return {
      ok: true, notes, errors,
      measured: { chOfZone, own, noise, noiseNew, weakMin, leak: out(leak), edge: edgeLeak, paired },
      proposal: { role, gain, threshold, ...out(ratio) },
    };
  }

  const api = { detectHits, compute, median, frameMax, XT_KEYS, PAIR_FRAMES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KTaikoCalib = api;
})(typeof window !== 'undefined' ? window : globalThis);
