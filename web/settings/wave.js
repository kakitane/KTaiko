// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

// Hit waveform view for the settings page: one recording of the board's waveform recorder (KTaikoProto.parseCapture)
// drawn as four rows sharing one time axis (ms from the trigger hit's first threshold crossing). Each row shows the
// input minus its baseline (ADC counts), the detector's threshold as ± dashed lines, the refractory time as a grey
// band, and the detector's events. Plain canvas, no library.
(function (root) {
  'use strict';
  const FLAG = (root.KTaikoProto && root.KTaikoProto.FLAGS) || { ACCEPTED: 1, REJ_XTALK: 2, REJ_LOCK: 8 };
  const RESULT = (f) => (f & FLAG.ACCEPTED ? 'accepted' : f & FLAG.REJ_LOCK ? 'lock' : 'crosstalk');
  const RESULT_JA = { accepted: '受付', crosstalk: 'クロストークとして除外', lock: '面⇔ふち排他期間で除外' };
  const SAT_LO = 8, SAT_HI = 4087;   // firmware/src/detector.h DET_SAT_*

  const devAt = (cap, c, j) => cap.x[c][j] - cap.base[c][(j / cap.traceDiv) | 0];
  // threshold in ADC counts (the detector compares |x - base| x gain % with it)
  const thrAt = (cap, c, j) => cap.thr[c][(j / cap.traceDiv) | 0] * 100 / cap.gain[c];
  const ms = (cap, j) => (j - cap.trigIndex) * cap.frameUs / 1000;

  // Per channel: the largest swing, when it first crossed its static threshold, how long it stayed above it, and
  // the ringing frequency from the zero crossings of that period. Values are from this one recording.
  function analyze(cap) {
    return [0, 1, 2, 3].map((c) => {
      const thrC = cap.threshold[c] * 100 / cap.gain[c];
      let peak = 0, peakAt = 0, first = -1, last = -1;
      for (let j = 0; j < cap.frames; j++) {
        const a = Math.abs(devAt(cap, c, j));
        if (a > peak) { peak = a; peakAt = j; }
        if (a >= thrC) { if (first < 0) first = j; last = j; }
      }
      let freq = null;
      if (first >= 0) {
        const hyst = Math.max(3, thrC / 4);
        let sign = 0, n = 0, t0 = -1, t1 = -1;
        for (let j = peakAt; j <= last; j++) {
          const d = devAt(cap, c, j), s = d > hyst ? 1 : d < -hyst ? -1 : 0;
          if (!s) continue;
          if (sign && s !== sign) { n++; if (t0 < 0) t0 = j; t1 = j; }
          sign = s;
        }
        if (n >= 3 && t1 > t0) freq = (n - 1) / 2 / ((t1 - t0) * cap.frameUs / 1e6);
      }
      return {
        peak, peakMs: ms(cap, peakAt), firstMs: first >= 0 ? ms(cap, first) : null,
        aboveMs: first >= 0 ? (last - first) * cap.frameUs / 1000 : null, open: last >= cap.frames - cap.traceDiv, freq,
      };
    });
  }

  function create(canvas, tip, opts) {
    const ctx = canvas.getContext('2d');
    const visible = [true, true, true, true];
    let cap = null, range = 'all', fit = false, cursor = null, raf = 0, w = 0, h = 0, lastDpr = 0, theme = null;

    const css = (name) => getComputedStyle(canvas).getPropertyValue(name).trim();
    const getTheme = () => theme || (theme = {
      ink: { muted: css('--muted'), line: css('--line'), fg: css('--fg'), card: css('--card'), bad: css('--bad') },
      col: [0, 1, 2, 3].map((c) => css('--ch' + c)),
    });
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

    const M = { l: 46, r: 12, t: 6, b: 24 }, GAP = 10;
    function view() {
      if (range === 'all') return [0, cap.frames - 1];
      const [a, b] = range.split(',').map(Number), f = 1000 / cap.frameUs;
      return [Math.max(0, Math.round(cap.trigIndex + a * f)), Math.min(cap.frames - 1, Math.round(cap.trigIndex + b * f))];
    }
    function rows() {
      const chs = [0, 1, 2, 3].filter((c) => visible[c]);
      const rh = chs.length ? (h - M.t - M.b - GAP * (chs.length - 1)) / chs.length : 0;
      return chs.map((c, k) => ({ c, top: M.t + k * (rh + GAP), h: rh }));
    }
    const nice = (v) => { const m = 10 ** Math.floor(Math.log10(v)); return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((s) => s * m).find((s) => s >= v); };
    function amplitude(c, i0, i1) {
      let a = 0;
      for (let j = i0; j <= i1; j++) a = Math.max(a, Math.abs(devAt(cap, c, j)), thrAt(cap, c, j));
      return a;
    }

    function draw() {
      if ((window.devicePixelRatio || 1) !== lastDpr) {
        const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
        w = r.width; h = r.height; lastDpr = dpr;
        canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      if (!w || !h) return;
      ctx.clearRect(0, 0, w, h);
      ctx.font = '11px system-ui, sans-serif';
      const { ink, col } = getTheme();
      const pw = w - M.l - M.r;
      if (!cap) {
        ctx.fillStyle = ink.muted; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('「記録待機」を押してから叩くと、その打撃の波形が表示されます', M.l + pw / 2, h / 2);
        return;
      }
      const [i0, i1] = view();
      const X = (j) => M.l + pw * (j - i0) / Math.max(1, i1 - i0);
      const rs = rows();
      let shared = 0;
      if (!fit) for (const r of rs) shared = Math.max(shared, amplitude(r.c, i0, i1));
      // x axis: ms from the trigger, the smallest step that keeps the labels >= 56 px apart
      const spanMs = (i1 - i0) * cap.frameUs / 1000;
      const step = [0.5, 1, 2, 5, 10, 20, 50].find((s) => pw * s / spanMs >= 56) || 50;
      ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.lineWidth = 1;
      const fpm = 1000 / cap.frameUs;
      for (let t = Math.ceil(ms(cap, i0) / step) * step; t <= ms(cap, i1) + 1e-9; t += step) {
        const xx = Math.round(X(cap.trigIndex + t * fpm)) + 0.5;
        ctx.strokeStyle = ink.line; ctx.beginPath(); ctx.moveTo(xx, M.t); ctx.lineTo(xx, h - M.b + 4); ctx.stroke();
        ctx.fillStyle = ink.muted;
        ctx.fillText(Math.abs(t) < 1e-9 ? '0 ms' : `${t > 0 ? '+' : '−'}${+Math.abs(t).toFixed(1)}`, xx, h - M.b + 6);
      }
      for (const r of rs) {
        const c = r.c, A = nice(Math.max(20, (fit ? amplitude(c, i0, i1) : shared) * 1.1));
        const mid = r.top + r.h / 2, Y = (v) => mid - (r.h / 2) * v / A;
        ctx.save();
        ctx.beginPath(); ctx.rect(M.l, r.top, pw, r.h); ctx.clip();
        // refractory time: grey band
        ctx.fillStyle = ink.line; ctx.globalAlpha = 0.7;
        for (let t = (i0 / cap.traceDiv) | 0; t * cap.traceDiv <= i1; t++)
          if (cap.refr[t] >> c & 1) ctx.fillRect(X(t * cap.traceDiv), r.top, X((t + 1) * cap.traceDiv) - X(t * cap.traceDiv) + 0.5, r.h);
        ctx.globalAlpha = 1;
        // zero line
        ctx.strokeStyle = ink.muted; ctx.globalAlpha = 0.5; ctx.beginPath();
        ctx.moveTo(M.l, Math.round(mid) + 0.5); ctx.lineTo(M.l + pw, Math.round(mid) + 0.5); ctx.stroke(); ctx.globalAlpha = 1;
        // threshold: ± dashed, stepping with the trace
        ctx.setLineDash([4, 3]); ctx.strokeStyle = col[c]; ctx.lineWidth = 1;
        const thrStep = Math.max(1, Math.min(cap.traceDiv, Math.floor((i1 - i0) / pw) || 1));
        for (const sgn of [1, -1]) {
          ctx.beginPath();
          let lastJ = i0;
          for (let j = i0; j <= i1; j += thrStep) {
            const yy = Y(sgn * thrAt(cap, c, j));
            if (j === i0) ctx.moveTo(X(j), yy); else ctx.lineTo(X(j), yy);
            lastJ = j;
          }
          if (lastJ < i1) ctx.lineTo(X(i1), Y(sgn * thrAt(cap, c, i1)));
          ctx.stroke();
        }
        ctx.setLineDash([]);
        // waveform: min/max per pixel column when the samples are denser than the pixels
        ctx.strokeStyle = col[c]; ctx.lineWidth = 1.5; ctx.lineJoin = 'round'; ctx.beginPath();
        if ((i1 - i0) / pw > 1.5) {
          let px = null, lo = 0, hi = 0;
          const flush = () => { ctx.lineTo(px + 0.5, Y(lo)); ctx.lineTo(px + 0.5, Y(hi)); };
          ctx.moveTo(X(i0), Y(devAt(cap, c, i0)));
          for (let j = i0; j <= i1; j++) {
            const p = Math.floor(X(j)), v = devAt(cap, c, j);
            if (p !== px) { if (px !== null) flush(); px = p; lo = hi = v; } else { lo = Math.min(lo, v); hi = Math.max(hi, v); }
          }
          flush();
        } else {
          for (let j = i0; j <= i1; j++) { const xx = X(j), yy = Y(devAt(cap, c, j)); if (j === i0) ctx.moveTo(xx, yy); else ctx.lineTo(xx, yy); }
        }
        ctx.stroke();
        // clipped input: ticks along the top of the row
        ctx.fillStyle = ink.bad;
        for (let j = i0; j <= i1; j++) {
          const v = cap.x[c][j];
          if (v <= SAT_LO || v >= SAT_HI) ctx.fillRect(X(j) - 1, r.top, 2, 4);
        }
        ctx.restore();
        // events of this channel: ● accepted, ○ crosstalk (shape = result, colour = channel)
        for (const e of cap.events) {
          if (e.ch !== c || e.index < i0 || e.index > i1) continue;
          const xx = X(e.index), yy = r.top + 7, res = RESULT(e.flags);
          ctx.lineWidth = 2;
          if (res === 'accepted') {
            ctx.fillStyle = col[c]; ctx.strokeStyle = ink.card;
            ctx.beginPath(); ctx.arc(xx, yy, 5, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
          } else {
            ctx.strokeStyle = col[c]; ctx.fillStyle = ink.card;
            ctx.beginPath(); ctx.arc(xx, yy, 4, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
          }
        }
        // y labels (the scale is symmetric: ±A at the top) and the row's name at the top right
        ctx.fillStyle = ink.muted; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
        ctx.fillText('±' + A, M.l - 6, Y(A) + 6); ctx.fillText('0', M.l - 6, mid);
        ctx.textBaseline = 'top';
        const name = opts.label(c), nw = ctx.measureText(name).width, right = M.l + pw - 4;
        ctx.fillStyle = ink.card; ctx.globalAlpha = 0.8;
        ctx.fillRect(right - nw - 22, r.top + 1, nw + 24, 15); ctx.globalAlpha = 1;
        ctx.strokeStyle = col[c]; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(right - nw - 18, r.top + 8.5); ctx.lineTo(right - nw - 6, r.top + 8.5); ctx.stroke();
        ctx.fillStyle = ink.fg; ctx.fillText(name, right, r.top + 3);
      }
      // the trigger (first crossing of the hit that started the recording)
      if (cap.trigIndex >= i0 && cap.trigIndex <= i1) {
        const xx = Math.round(X(cap.trigIndex)) + 0.5;
        ctx.strokeStyle = ink.fg; ctx.globalAlpha = 0.6; ctx.setLineDash([2, 3]); ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(xx, M.t); ctx.lineTo(xx, h - M.b); ctx.stroke();
        ctx.setLineDash([]); ctx.globalAlpha = 1;
      }
      if (cursor != null && cursor >= i0 && cursor <= i1) {
        const xx = Math.round(X(cursor)) + 0.5;
        ctx.strokeStyle = ink.fg; ctx.lineWidth = 1; ctx.globalAlpha = 0.5;
        ctx.beginPath(); ctx.moveTo(xx, M.t); ctx.lineTo(xx, h - M.b); ctx.stroke();
        ctx.globalAlpha = 1;
        showTip(cursor, xx, col);
      }
    }

    function showTip(j, xx, col) {
      tip.replaceChildren();
      const head = document.createElement('div');
      head.className = 'tip-head';
      const t = ms(cap, j);
      head.textContent = `${t >= 0 ? '+' : '−'}${Math.abs(t).toFixed(2)} ms`;
      tip.appendChild(head);
      for (let c = 0; c < 4; c++) {
        if (!visible[c]) continue;
        const row = document.createElement('div'); row.className = 'tip-row';
        const key = document.createElement('span'); key.className = 'tip-key'; key.style.background = col[c];
        const val = document.createElement('b'); val.textContent = String(devAt(cap, c, j)).replace('-', '−');
        const raw = cap.x[c][j], notes = [];
        if (raw <= SAT_LO || raw >= SAT_HI) notes.push('飽和');
        if (cap.refr[(j / cap.traceDiv) | 0] >> c & 1) notes.push('多重防止期間中');
        const name = document.createElement('span');
        name.textContent = ` ${opts.shortLabel(c)}（しきい値 ±${Math.round(thrAt(cap, c, j))}${notes.length ? '・' + notes.join('・') : ''}）`;
        row.append(key, val, name); tip.appendChild(row);
      }
      const near = Math.max(2, Math.round(200 / cap.frameUs));   // events within 0.2 ms
      for (const e of cap.events) {
        if (Math.abs(e.index - j) > near || !visible[e.ch]) continue;
        const row = document.createElement('div'); row.className = 'tip-row';
        row.textContent = `打撃 ${opts.shortLabel(e.ch)} 強さ ${e.peak}・${RESULT_JA[RESULT(e.flags)]}・確定まで ${(e.delayFrames * cap.frameUs / 1000).toFixed(2)} ms`;
        tip.appendChild(row);
      }
      tip.hidden = false;
      const left = xx + 12 + tip.offsetWidth > w ? xx - 12 - tip.offsetWidth : xx + 12;
      tip.style.left = Math.max(0, left) + 'px';
      tip.style.top = M.t + 'px';
    }

    const hide = () => { cursor = null; tip.hidden = true; schedule(); };
    canvas.addEventListener('pointermove', (e) => {
      if (!cap) return;
      const r = canvas.getBoundingClientRect(), [i0, i1] = view();
      const f = Math.min(1, Math.max(0, (e.clientX - r.left - M.l) / (w - M.l - M.r)));
      cursor = Math.round(i0 + f * (i1 - i0));
      schedule();
    });
    canvas.addEventListener('pointerleave', hide);
    canvas.addEventListener('blur', hide);
    canvas.addEventListener('keydown', (e) => {
      if (!cap) return;
      if (e.key === 'Escape') { hide(); return; }
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const [i0, i1] = view();
      const j = (cursor == null ? cap.trigIndex : cursor) + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? cap.traceDiv : 1);
      cursor = Math.min(i1, Math.max(i0, j));
      schedule();
    });

    return {
      show(c) { cap = c; cursor = null; tip.hidden = true; schedule(); },
      setVisible(c, on) { visible[c] = on; schedule(); },
      setRange(r) { range = r; cursor = null; tip.hidden = true; schedule(); },
      setFit(on) { fit = on; schedule(); },
      redraw() { schedule(); },
      get capture() { return cap; },
      // one row per frame (time from the trigger, input, baseline, threshold in counts, refractory bits) and per event
      csv() {
        const rows = ['type,time_ms,raw0,raw1,raw2,raw3,base0,base1,base2,base3,thr0,thr1,thr2,thr3,refractory_mask,hit_ch,hit_role,hit_peak,hit_result'];
        const evs = cap.events.slice().sort((a, b) => a.index - b.index);
        let k = 0;
        const evRow = (e) => `hit,${ms(cap, e.index).toFixed(3)},,,,,,,,,,,,,,${e.ch},${e.role},${e.peak},${RESULT(e.flags)}`;
        for (let j = 0; j < cap.frames; j++) {
          while (k < evs.length && evs[k].index <= j) rows.push(evRow(evs[k++]));
          const t = (j / cap.traceDiv) | 0, q = [0, 1, 2, 3];
          rows.push(`sample,${ms(cap, j).toFixed(3)},${q.map((c) => cap.x[c][j]).join(',')},${q.map((c) => cap.base[c][t]).join(',')},` +
                    `${q.map((c) => Math.round(thrAt(cap, c, j))).join(',')},${cap.refr[t]},,,,`);
        }
        return rows.join('\n') + '\n';
      },
    };
  }

  root.KTaikoWave = { create, analyze };
})(window);
