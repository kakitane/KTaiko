// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

'use strict';

// One prompted stroke per observation window. Keep sensor, firmware and OS evidence separate.
function observation() {
  return { peak: [0, 0, 0, 0], sat: 0, hits: [], keys: [], frames: 0, gap: false };
}

function sample(s, l, prev) {
  s.frames++;
  s.sat |= l.sat;
  l.level.forEach((n, i) => { s.peak[i] = Math.max(n, s.peak[i]); });
  if (prev && ((l.tMs - prev.tMs >>> 0) > 35 || prev.monDropped !== l.monDropped ||
      prev.dropped !== l.dropped || l.dropped === 255 || l.monDropped === 255)) s.gap = true;
}

function keysAmbiguous(keys, z) {
  return keys.indexOf(keys[z]) !== keys.lastIndexOf(keys[z]);
}

function diagnose(z, strokes, noise, roles, keys, threshold, proto, demo = false) {
  const c = roles.indexOf(z);
  const result = { sensor: 0, accepted: 0, keys: 0, uncertain: 0, other: 0, multi: 0, weak: 0, lost: 0, sat: 0 };
  const links = new Set();
  const suggest = (kind, ...names) => { result[kind]++; names.forEach(n => links.add(n)); };
  for (const s of strokes) {
    const accepted = s.hits.filter(h => h.flags & proto.FLAGS.ACCEPTED);
    const own = accepted.filter(h => h.role === z);
    const actual = s.keys.filter(k => k === keys[z]).length;
    const seen = s.peak.map((n, i) => n > noise.peak[i] * 2 + 3);
    result.sensor += +!!seen[c];
    result.accepted += own.length;
    result.keys += actual;
    if (s.sat) result.sat++;
    // Separate onsets far apart in one prompt may be two intentional strokes.
    const ambiguous = accepted.some(h => Math.abs((h.tUs - accepted[0].tUs) | 0) > 250000);
    if (ambiguous || s.gap || noise.gap || s.frames < 70 || c < 0 || roles.lastIndexOf(z) !== c ||
        keysAmbiguous(keys, z) || !seen[c] || s.peak.some((n, i) => i !== c && n >= s.peak[c])) {
      result.uncertain++;
      continue;
    }
    const drops = own.filter(h => [proto.OUTPUT.HELD, proto.OUTPUT.FULL, proto.OUTPUT.OFFLINE].includes(h.output));
    if (drops.length) suggest('lost', 'key_hold_ms', 'drop_held');
    const other = accepted.find(h => h.role !== z);
    if (other) {
      const face = r => r === 1 || r === 2;
      const cross = (z < 2) !== (other.role < 2);
      const dir = face(z) ? 'face_to_rim' : 'rim_to_face';
      suggest('other', cross ? (z < 2 ? 'xtalk_l2r_pct' : 'xtalk_r2l_pct') : dir + (z < 2 ? '_l_pct' : '_r_pct'),
        face(z) !== face(other.role) ? 'face_rim_lock_ms' : face(z) ? 'face_lock_ms' : 'rim_lock_ms');
    }
    if (own.length > 1) suggest('multi', 'refractory_ms', 'dyn_start_pct');
    if (!accepted.length && !s.hits.length && !s.keys.length && s.peak[c] < threshold[c])
      suggest('weak', 'ch_gain' + c, 'ch_threshold' + c);
    else if (!own.length || (!demo && (actual !== own.length - drops.length || s.keys.length !== accepted.length - drops.length)))
      result.uncertain++;
  }
  return { ...result, links: [...links] };
}
if (typeof module !== 'undefined') module.exports = { observation, sample, diagnose };

let diagnosis = null;
function initDiagnosis() {
  const dlg = $('diagDlg'), message = $('diagStep'), go = $('diagStart'), results = $('diagResults');
  function finish(msg) {
    const run = diagnosis;
    if (!run) return;
    diagnosis = null;
    clearTimeout(run.timer);
    demoFocus(null);
    if (run.restore && run.owner === client) client.monitor(false).catch(e => status(formatError(e), true));
    go.hidden = false;
    message.textContent = msg;
  }
  function show(run) {
    const roles = ROLE_KEYS.map((_, i) => values[byName['ch_role' + i]]);
    const thresholds = ROLE_KEYS.map((_, i) => values[byName['ch_threshold' + i]]);
    results.textContent = '無操作時の最大値　' + run.noise.peak.map((n, i) => 'CH' + i + ' ' + n).join('　');
    run.data.forEach((strokes, z) => {
      const r = diagnose(z, strokes, run.noise, roles, run.keys, thresholds, window.KTaikoProto, run.demo);
      const h = document.createElement('h3');
      h.textContent = ROLES[z];
      const p = document.createElement('p');
      p.textContent = `センサー反応 ${r.sensor}/10　本体受付 ${r.accepted}　キー入力 ${run.demo || keysAmbiguous(run.keys, z) ? '—' : r.keys}`;
      const notes = [['other', '別部位も受付'], ['multi', '複数受付'], ['weak', 'しきい値未満'],
        ['lost', '出力破棄'], ['sat', '飽和（取付・入力条件を確認）'], ['uncertain', '判定保留']]
        .filter(([k]) => r[k]).map(([k, label]) => label + ' ' + r[k] + '回');
      results.append(h, p, notes.join('　') || '調整候補なし');
      const row = document.createElement('div');
      row.className = 'row';
      for (let name of r.links) {
        if (!param(name)) name = name.replace(/_[lr]_pct$/, '_pct');
        if (!param(name)) continue;
        const b = document.createElement('button');
        b.textContent = name.startsWith('ch_gain') ? '感度' : name.startsWith('ch_threshold') ? 'しきい値' : labelOf(name);
        b.onclick = () => {
          dlg.close();
          applyUiMode('detail', false);
          const el = $('p-' + name);
          el.scrollIntoView({ block: 'center' });
          el.focus();
        };
        row.append(b);
      }
      results.append(row);
    });
  }
  $('btnDiag').onclick = () => {
    if (busyOp) return;
    keyCaptureStop();
    results.replaceChildren();
    message.textContent = '最初の2秒間は叩かずにお待ちください';
    dlg.showModal();
  };
  $('diagClose').onclick = () => dlg.close();
  dlg.onclose = () => finish('');
  window.addEventListener('blur', () => finish('フォーカスが外れたため中止しました'));
  window.addEventListener('keydown', e => {
    if (!diagnosis || diagnosis.demo) return;
    const k = HID_KEYS[e.code]?.[0];
    if (!diagnosis.keys.includes(k)) return;
    e.preventDefault();
    if (!e.repeat) diagnosis.current.keys.push(k);
  });
  go.onclick = async () => {
    go.hidden = true;
    results.replaceChildren();
    const run = diagnosis = { owner: client, restore: !$('monOn').checked, demo: !$('demoBanner').hidden,
      keys: ROLE_KEYS.map(k => values[byName['key_' + k]]), data: ROLES.map(() => []), current: observation() };
    demoFocus('quiet');
    message.textContent = 'ノイズ測定中';
    try { if (run.restore) await client.monitor(true); }
    catch (e) { if (diagnosis === run) finish(formatError(e)); return; }
    if (run !== diagnosis) return;
    let i = 0;
    function advance() {
      if (run !== diagnosis) return;
      if (!run.current.frames) return finish('通信が途切れました。もう一度測定してください');
      if (!i) {
        run.noise = run.current;
        if (run.noise.hits.length || run.noise.keys.length || run.noise.gap || run.noise.frames < 130)
          return finish('無操作時に反応または通信欠落がありました。再測定してください');
      }
      if (i === 40) {
        finish(run.demo ? 'デモ測定完了（模擬入力のみ）' : '測定完了 ・ 調整候補を選ぶと設定へ移動します');
        show(run);
        return;
      }
      const z = Math.floor(i / 10);
      run.data[z].push(run.current = observation());
      message.textContent = ROLES[z] + '　' + (i % 10 + 1) + ' / 10　' + (i % 10 < 3 ? '弱く' : '普通に');
      demoFocus(z, i % 10 < 3);
      if (run.demo) setTimeout(() => { if (diagnosis === run) demoFocus('quiet'); }, 300);
      i++;
      run.timer = setTimeout(advance, 1200);
    }
    run.timer = setTimeout(advance, 2000);
  };
}
