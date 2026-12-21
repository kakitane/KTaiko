// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

// Level chart for the settings page: the monitor's LEVELS stream (per channel, the largest envelope of each
// 10 ms period) over time, with the thresholds, the hits (accepted / rejected) and clipped periods.
// Plain canvas, no library. Times are the board's millisecond clock (LEVELS [2..5]).
(function (root) {
  'use strict';
  const KEEP_MS = 60000;   // history kept for the 60 s view and the CSV
  const GAP_MS = 60;       // a pause in the stream longer than this breaks the lines
  const FLAG = (root.KTaikoProto && root.KTaikoProto.FLAGS) || { ACCEPTED: 1, REJ_XTALK: 2, REJ_LOCK: 8 };
  const RESULT = (f) => (f & FLAG.ACCEPTED ? 'accepted' : f & FLAG.REJ_LOCK ? 'lock' : 'crosstalk');
  const RESULT_JA = { accepted: '受付', crosstalk: 'クロストークとして除外', lock: '排他期間で除外' };
  const OUTPUT = root.KTaikoProto?.OUTPUT || { DIRECT: 1, QUEUED: 2, HELD: 3, FULL: 4, OFFLINE: 5 };
  const OUTPUT_JA = { [OUTPUT.DIRECT]: '出力', [OUTPUT.QUEUED]: '保留後に出力', [OUTPUT.HELD]: '押下中のため破棄',
    [OUTPUT.FULL]: '保留上限で破棄', [OUTPUT.OFFLINE]: 'USB 停止中' };
  const OUTPUT_CSV = ['', 'direct', 'queued', 'held', 'full', 'offline'];

  function create(canvas, tip, opts) {
    const ctx = canvas.getContext('2d');
    const lv = [];      // {t, v:[4], sat}
    const hits = [];    // {t, ch, role, peak, result}
    let snapLv = null, snapHits = null;   // frozen copy while paused so 60 s trim never wipes the view
    const visible = [true, true, true, true];
    let windowMs = 5000, log = false, paused = false, frozenEnd = 0;
    let cursorT = null;      // time under the pointer / keyboard cursor
    let raf = 0, w = 0, h = 0, lastDpr = 0, theme = null;

    const curLv = () => (paused && snapLv ? snapLv : lv);
    const curHits = () => (paused && snapHits ? snapHits : hits);
    const css = (name) => getComputedStyle(canvas).getPropertyValue(name).trim();
    const getTheme = () => theme || (theme = {
      ink: { muted: css('--muted'), line: css('--line'), fg: css('--fg'), card: css('--card'), bad: css('--bad') },
      col: [0, 1, 2, 3].map((c) => css('--ch' + c)),
    });
    const latest = (arr = lv) => (arr.length ? arr[arr.length - 1].t : 0);
    const viewEnd = () => (paused ? frozenEnd : latest(lv));

    function schedule() {
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; draw(); });
    }
    function resize() {
      const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
      w = r.width; h = r.height; lastDpr = dpr;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      schedule();
    }
    new ResizeObserver(resize).observe(canvas);
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { theme = null; schedule(); });

    function trim() {
      const cut = latest(lv) - KEEP_MS;
      let i = 0;
      while (i < lv.length && lv[i].t < cut) i++;
      if (i) lv.splice(0, i);
      let j = 0;
      while (j < hits.length && hits[j].t < cut) j++;
      if (j) hits.splice(0, j);
    }

    // first index with arr[i].t >= t
    function lower(t, arr = curLv()) {
      let a = 0, b = arr.length;
      while (a < b) { const m = (a + b) >> 1; if (arr[m].t < t) a = m + 1; else b = m; }
      return a;
    }

    // ---- scales
    const M = { l: 46, r: 52, t: 10, b: 24 };   // right margin holds the direct labels
    function yScale(t0, t1, arr, hts) {
      let max = 0;
      for (let i = lower(t0, arr); i < arr.length && arr[i].t <= t1; i++)
        for (let c = 0; c < 4; c++) if (visible[c]) max = Math.max(max, arr[i].v[c]);
      for (const ht of hts) if (ht.t >= t0 && ht.t <= t1 && visible[ht.ch]) max = Math.max(max, ht.peak);
      for (let c = 0; c < 4; c++) { const th = opts.threshold(c); if (visible[c] && th != null) max = Math.max(max, th); }
      const ph = h - M.t - M.b;
      if (log) {
        const top = Math.max(2, Math.ceil(Math.log10(Math.max(10, max * 1.2))));
        return { y: (v) => M.t + ph * (1 - Math.log10(Math.max(1, v)) / top), ticks: Array.from({ length: top + 1 }, (_, k) => 10 ** k) };
      }
      const raw = Math.max(50, max * 1.15), mag = 10 ** Math.floor(Math.log10(raw / 4));
      const step = [1, 2, 5, 10].map((s) => s * mag).find((s) => raw / s <= 5);
      const top = Math.ceil(raw / step) * step;
      const ticks = [];
      for (let v = 0; v <= top + 1e-9; v += step) ticks.push(v);
      return { y: (v) => M.t + ph * (1 - v / top), ticks };
    }

    // ---- drawing
    function draw() {
      if ((window.devicePixelRatio || 1) !== lastDpr) {
        const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
        w = r.width; h = r.height; lastDpr = dpr;
        canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      if (!w || !h) return;
      const { ink, col } = getTheme();
      const arr = curLv(), hts = curHits();
      ctx.clearRect(0, 0, w, h);
      ctx.font = '11px system-ui, sans-serif';
      const pw = w - M.l - M.r, ph = h - M.t - M.b;
      if (!arr.length) {
        tip.hidden = true;
        ctx.fillStyle = ink.muted; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('モニターを有効にすると表示されます（右の「モニターを有効にする」）', M.l + pw / 2, M.t + ph / 2);
        return;
      }
      const t1 = viewEnd(), t0 = t1 - windowMs;
      const x = (t) => M.l + pw * (t - t0) / windowMs;
      const s = yScale(t0, t1, arr, hts);
      // grid + y ticks
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; ctx.lineWidth = 1;
      for (const v of s.ticks) {
        const yy = Math.round(s.y(v)) + 0.5;
        ctx.strokeStyle = ink.line; ctx.beginPath(); ctx.moveTo(M.l, yy); ctx.lineTo(M.l + pw, yy); ctx.stroke();
        ctx.fillStyle = ink.muted; ctx.fillText(String(v), M.l - 6, yy);
      }
      // x ticks: seconds before the newest sample
      // the smallest step that keeps the labels at least 56 px apart
      const stepS = [0.5, 1, 2, 5, 10, 20, 30].find((st) => pw * st * 1000 / windowMs >= 56) || 30;
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      for (let k = 0; k * stepS * 1000 <= windowMs + 1; k++) {
        const xx = Math.round(x(t1 - k * stepS * 1000)) + 0.5;
        ctx.strokeStyle = ink.line; ctx.beginPath(); ctx.moveTo(xx, M.t + ph); ctx.lineTo(xx, M.t + ph + 4); ctx.stroke();
        ctx.fillStyle = ink.muted; ctx.fillText(k ? `−${+(k * stepS).toFixed(1)} s` : (paused ? '停止' : '今'), xx, M.t + ph + 6);
      }
      ctx.save();
      ctx.beginPath(); ctx.rect(M.l, M.t - 6, pw, ph + 6); ctx.clip();
      // clipped periods: a band along the top (status colour, explained in the legend and the tooltip)
      const i0 = Math.max(0, lower(t0, arr) - 1);
      const visMask = visible.reduce((m, on, c) => m | (on ? 1 << c : 0), 0);
      ctx.fillStyle = ink.bad;
      for (let i = i0; i < arr.length && arr[i].t <= t1 + 20; i++) {
        if (arr[i].sat & visMask) ctx.fillRect(x(arr[i].t - 10), M.t - 6, Math.max(2, pw * 10 / windowMs), 4);
      }
      // thresholds (dashed)
      ctx.setLineDash([4, 4]); ctx.lineWidth = 1;
      for (let c = 0; c < 4; c++) {
        const th = opts.threshold(c);
        if (!visible[c] || th == null) continue;
        const yy = Math.round(s.y(th)) + 0.5;
        ctx.strokeStyle = col[c]; ctx.beginPath(); ctx.moveTo(M.l, yy); ctx.lineTo(M.l + pw, yy); ctx.stroke();
      }
      ctx.setLineDash([]);
      // level lines
      ctx.lineWidth = 2; ctx.lineJoin = 'round';
      for (let c = 0; c < 4; c++) {
        if (!visible[c]) continue;
        ctx.strokeStyle = col[c]; ctx.beginPath();
        let prev = null;
        for (let i = i0; i < arr.length; i++) {
          const p = arr[i], xx = x(p.t), yy = s.y(p.v[c]);
          if (!prev || p.t - prev.t > GAP_MS) ctx.moveTo(xx, yy); else ctx.lineTo(xx, yy);
          prev = p;
          if (p.t > t1) break;
        }
        ctx.stroke();
      }
      // hits: ● accepted, ○ rejected (shape carries the result, colour the channel)
      for (const ht of hts) {
        if (ht.t < t0 - 20 || ht.t > t1 + 20 || !visible[ht.ch]) continue;
        const xx = x(ht.t), yy = s.y(ht.peak);
        ctx.lineWidth = 2;
        if (ht.output === OUTPUT.HELD || ht.output === OUTPUT.FULL || ht.output === OUTPUT.OFFLINE) {
          ctx.strokeStyle = col[ht.ch];
          ctx.beginPath(); ctx.moveTo(xx - 4, yy - 4); ctx.lineTo(xx + 4, yy + 4);
          ctx.moveTo(xx - 4, yy + 4); ctx.lineTo(xx + 4, yy - 4); ctx.stroke();
        } else if (ht.result === 'accepted') {
          ctx.fillStyle = col[ht.ch]; ctx.strokeStyle = ink.card;
          ctx.beginPath(); ctx.arc(xx, yy, 5, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
        } else {
          ctx.strokeStyle = col[ht.ch]; ctx.fillStyle = ink.card;
          ctx.beginPath(); ctx.arc(xx, yy, 4, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
        }
      }
      ctx.restore();
      // names at the right end of each channel's threshold line (they move only when a threshold changes; at the
      // level lines they swapped places on every hit), in CH order where thresholds are equal, pushed apart
      const labels = [0, 1, 2, 3].filter((c) => visible[c]).map((c) => {
        const th = opts.threshold(c);
        return { c, y: th == null ? M.t + ph : Math.min(M.t + ph, Math.max(M.t, s.y(th))) };
      }).sort((a, b) => a.y - b.y || a.c - b.c);
      for (let k = 1; k < labels.length; k++) labels[k].y = Math.max(labels[k].y, labels[k - 1].y + 13);
      const over = labels.length ? labels[labels.length - 1].y - (M.t + ph) : 0;
      if (over > 0) labels.forEach((l) => { l.y -= over; });
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      for (const l of labels) {
        ctx.strokeStyle = col[l.c]; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(M.l + pw + 4, l.y); ctx.lineTo(M.l + pw + 14, l.y); ctx.stroke();
        ctx.fillStyle = ink.fg; ctx.fillText(opts.shortLabel(l.c), M.l + pw + 18, l.y);
      }
      // crosshair (only while inside the visible [t0, t1] window)
      if (cursorT != null && cursorT >= t0 && cursorT <= t1) {
        const i = nearest(cursorT, arr);
        if (i >= 0 && arr[i].t >= t0 && arr[i].t <= t1) {
          const xx = Math.round(x(arr[i].t)) + 0.5;
          ctx.strokeStyle = ink.fg; ctx.lineWidth = 1; ctx.globalAlpha = 0.5;
          ctx.beginPath(); ctx.moveTo(xx, M.t); ctx.lineTo(xx, M.t + ph); ctx.stroke();
          ctx.globalAlpha = 1;
          showTip(i, xx, col, arr, hts);
        } else {
          tip.hidden = true;
        }
      } else {
        tip.hidden = true;
      }
    }

    function nearest(t, arr = curLv()) {
      if (!arr.length) return -1;
      const i = lower(t, arr);
      if (i <= 0) return 0;
      if (i >= arr.length) return arr.length - 1;
      return t - arr[i - 1].t < arr[i].t - t ? i - 1 : i;
    }

    // tooltip: values lead, the series name follows; hits near that time are listed too
    function showTip(i, xx, col, arr, hts) {
      const p = arr[i], t1 = viewEnd();
      tip.replaceChildren();
      const head = document.createElement('div');
      head.className = 'tip-head';
      head.textContent = `${((p.t - t1) / 1000).toFixed(2).replace('-', '−')} s`;
      tip.appendChild(head);
      for (let c = 0; c < 4; c++) {
        if (!visible[c]) continue;
        const row = document.createElement('div'); row.className = 'tip-row';
        const key = document.createElement('span'); key.className = 'tip-key'; key.style.background = col[c];
        const val = document.createElement('b'); val.textContent = String(p.v[c]);
        const name = document.createElement('span'); name.textContent = ' ' + opts.label(c) + (p.sat >> c & 1 ? '（飽和）' : '');
        row.append(key, val, name); tip.appendChild(row);
      }
      for (const ht of hts) {
        if (Math.abs(ht.t - p.t) > 10 || !visible[ht.ch]) continue;
        const row = document.createElement('div'); row.className = 'tip-row';
        row.textContent = `打撃 ${opts.shortLabel(ht.ch)} 強さ ${ht.peak}・${OUTPUT_JA[ht.output] || RESULT_JA[ht.result]}`;
        tip.appendChild(row);
      }
      tip.hidden = false;
      const left = xx + 12 + tip.offsetWidth > w ? xx - 12 - tip.offsetWidth : xx + 12;
      tip.style.left = Math.max(0, left) + 'px';
      tip.style.top = M.t + 'px';
    }

    // ---- pointer and keyboard
    const plotT = (clientX) => {
      const r = canvas.getBoundingClientRect(), pw = w - M.l - M.r;
      return viewEnd() - windowMs + windowMs * Math.min(1, Math.max(0, (clientX - r.left - M.l) / pw));
    };
    canvas.addEventListener('pointermove', (e) => { if (curLv().length) { cursorT = plotT(e.clientX); schedule(); } });
    canvas.addEventListener('pointerleave', () => { cursorT = null; tip.hidden = true; schedule(); });
    canvas.addEventListener('keydown', (e) => {
      const arr = curLv();
      if (!arr.length) return;
      if (e.key === 'Escape') { cursorT = null; tip.hidden = true; schedule(); return; }
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const t1 = viewEnd(), t0 = t1 - windowMs;
      const lo = lower(t0, arr), hi = Math.max(lo, lower(t1 + 0.001, arr) - 1);
      const cur = cursorT == null ? hi : nearest(cursorT, arr);
      const i = cur + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1);
      cursorT = arr[Math.min(hi, Math.max(lo, i))].t;
      schedule();
    });
    canvas.addEventListener('blur', () => { cursorT = null; tip.hidden = true; schedule(); });

    return {
      addLevels(t, v, sat) {
        if (lv.length && t < latest(lv) - 1000) { lv.length = 0; hits.length = 0; }   // the board restarted
        lv.push({ t, v: v.slice(), sat });
        trim();
        if (!paused) schedule();
      },
      addHit(t, ch, role, peak, flags, output, key, waitUs) {
        let i = hits.length;
        while (i > 0 && hits[i - 1].t > t) i--;
        hits.splice(i, 0, { t, ch, role, peak, result: RESULT(flags), output, key, waitUs });
        if (!paused) schedule();
      },
      clear() { lv.length = 0; hits.length = 0; snapLv = null; snapHits = null; cursorT = null; tip.hidden = true; schedule(); },
      setVisible(c, on) { visible[c] = on; schedule(); },
      setWindow(ms) { windowMs = ms; schedule(); },
      setLog(on) { log = on; schedule(); },
      setPaused(on) {
        paused = on;
        if (on) { frozenEnd = latest(lv); snapLv = lv.slice(); snapHits = hits.slice(); }
        else { snapLv = null; snapHits = null; }
        schedule();
      },
      redraw() { schedule(); },
      // CSV of everything kept (up to 60 s): one row per level sample and per hit, in time order
      csv() {
        const arr = curLv(), hts = curHits();
        const rows = ['type,time_ms,ch0,ch1,ch2,ch3,saturated_mask,hit_ch,hit_role,hit_peak,hit_result,key_result,key_usage,wait_us'];
        let j = 0;
        const hitRow = (ht) => `hit,${ht.t.toFixed(1)},,,,,,${ht.ch},${ht.role},${ht.peak},${ht.result},${OUTPUT_CSV[ht.output] || ''},${ht.key || ''},${ht.key ? ht.waitUs : ''}`;
        for (const p of arr) {
          while (j < hts.length && hts[j].t <= p.t) rows.push(hitRow(hts[j++]));
          rows.push(`level,${p.t},${p.v.join(',')},${p.sat},,,,,,,`);
        }
        while (j < hts.length) rows.push(hitRow(hts[j++]));
        return rows.join('\n') + '\n';
      },
      get count() { return curLv().length; },
    };
  }

  root.KTaikoChart = { create };
})(window);
