// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

// Demo mode: an in-page stand-in for the KTaiko config interface, so the settings screen can be
// viewed without a board. It speaks the same 64-byte protocol as firmware/src/proto.c;
// the parameter table comes from demo_params.js (generated from the firmware). Monitor data is made up.
(function (root) {
  'use strict';
  const put32 = (b, o, v) => { b[o] = v & 255; b[o + 1] = v >> 8 & 255; b[o + 2] = v >> 16 & 255; b[o + 3] = v >> 24 & 255; };
  const put16 = (b, o, v) => { b[o] = v & 255; b[o + 1] = v >> 8 & 255; };
  const i32 = (b, o) => b[o] | b[o + 1] << 8 | b[o + 2] << 16 | b[o + 3] << 24;

  // Switch button codes the firmware accepts (params.c swbtn_valid): buttons 0..13, hat 16..19, 255 = none
  const swbtnValid = (v) => (v >= 0 && v <= 13) || (v >= 16 && v <= 19) || v === 255;

  // chunksPerMs: how fast a recording is sent (WebHID: 1 report per ms; the page passes an estimate for WebUSB)
  function makeDemoTransport(table, chunksPerMs = 1) {
    const P = table.params;
    const values = P.map((p) => p.def);
    let listener = null, monTimer = null, t0 = performance.now();
    const emit = (b) => setTimeout(() => listener && listener(b), 2);

    function handle(req) {
      const r = new Uint8Array(64);
      r[0] = req[0] | 0x80; r[1] = req[1];
      const pl = 3;
      switch (req[0]) {
        case 0x01: // INFO
          r[pl] = 0x4B; r[pl + 1] = 0x54; r[pl + 2] = 3;   // protocol 3 (LEVELS with baselines, waveform recorder)
          table.fw.split('.').forEach((v, i) => { r[pl + 3 + i] = Number(v); });
          put16(r, pl + 6, table.schema); put16(r, pl + 8, P.length);
          r[pl + 10] = 4; r[pl + 11] = 0; r[pl + 12] = 2;   // board rev 0.3
          [0xDE, 0x30, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01].forEach((v, i) => { r[pl + 13 + i] = v; });
          r[pl + 21] = 0;
          break;
        case 0x02: { // GET
          const first = req[2], n = req[3];
          if (n < 1 || n > 14 || first + n > P.length) { r[2] = 2; break; }
          r[pl] = first; r[pl + 1] = n;
          for (let i = 0; i < n; i++) put32(r, pl + 2 + 4 * i, values[first + i]);
          break;
        }
        case 0x03: { // SET
          const id = req[2], v = i32(req, 3);
          if (id >= P.length || v < P[id].min || v > P[id].max || (/^sw_[lr]_(rim|face)_\d$/.test(P[id].name) && !swbtnValid(v))) r[2] = 2;
          else values[id] = v;
          r[pl] = id; if (id < P.length) put32(r, pl + 1, values[id]);
          break;
        }
        case 0x04: break; // SAVE
        case 0x05: { const m = values[0]; P.forEach((p, i) => { values[i] = p.def; }); values[0] = m; break; }
        case 0x06: { // PARAM_INFO
          const p = P[req[2]];
          if (!p) { r[2] = 2; break; }
          r[pl] = req[2]; put32(r, pl + 1, p.min); put32(r, pl + 5, p.max); put32(r, pl + 9, p.def);
          for (let i = 0; i < p.name.length; i++) r[pl + 13 + i] = p.name.charCodeAt(i);
          break;
        }
        case 0x07: // MONITOR: made-up levels and hits
          clearInterval(monTimer);
          if (req[2]) monTimer = setInterval(fakeMonitor, 10);
          break;
        case 0x0A: { // CAPTURE
          const op = req[2];
          if (op === 1) {
            const pre = req[3] | req[4] << 8, chm = req[5], flm = req[6];
            if (pre > CAP.FRAMES - 256 || chm & ~15 || flm & ~15 || (flm && !chm)) { r[2] = 2; break; }
            capArm(pre, chm, flm);
          } else if (op === 2) { clearTimeout(cap.timer); stopStream(); cap.state = 0; cap.t0 = 0; }
          else if (op !== 0) { r[2] = 2; break; }
          r[pl] = cap.state; r[pl + 1] = 0; put16(r, pl + 2, cap.pre);
          put16(r, pl + 4, cap.state ? Math.min(65535, Math.round((performance.now() - cap.t0) * 1000 / 64)) : 0);
          put16(r, pl + 6, CAP.SIZE); r[pl + 8] = CAP.CHUNK; put16(r, pl + 9, CAP.FRAMES);
          break;
        }
        case 0x0B: { // CAPTURE_READ: the chunks follow as 0xC2 reports, one per millisecond like the board
          const first = req[2] | req[3] << 8, n = Math.ceil(CAP.SIZE / CAP.CHUNK);
          let count = req[4] | req[5] << 8;
          if (count && (cap.state !== 4 || first >= n)) { r[2] = 2; break; }
          count = Math.min(count, n - first);
          put16(r, pl, first); put16(r, pl + 2, count); r[pl + 4] = CAP.CHUNK;
          stopStream();
          if (count) startStream(first, first + count);
          break;
        }
        case 0x08: case 0x09: break;
        default: r[2] = 1;
      }
      return r;
    }

    // ---- waveform recorder: a made-up recording, laid out like firmware/src/capture.c
    const CAP = { FRAMES: 2048, DIV: 16, CHUNK: 60 };
    CAP.TRACE = CAP.FRAMES / CAP.DIV;
    CAP.OFF_EV = 64; CAP.OFF_X = CAP.OFF_EV + 32 * 8; CAP.OFF_B = CAP.OFF_X + CAP.FRAMES * 8;
    CAP.OFF_T = CAP.OFF_B + CAP.TRACE * 8; CAP.OFF_R = CAP.OFF_T + CAP.TRACE * 8; CAP.SIZE = CAP.OFF_R + CAP.TRACE;
    const cap = { state: 0, pre: 0, chmask: 0, flagmask: 0, t0: 0, timer: null, img: null, stream: null };
    function stopStream() { clearInterval(cap.stream); cap.stream = null; }
    function startStream(first, end) {
      const t0 = performance.now();
      let next = first;
      cap.stream = setInterval(() => {   // timers are coarser than 1 ms: send what the link would have sent by now
        const upto = Math.min(end, first + Math.floor((performance.now() - t0) * chunksPerMs) + 1);
        for (; next < upto; next++) {
          const b = new Uint8Array(64);
          b[0] = 0xC2; put16(b, 2, next);
          b.set(cap.img.subarray(next * CAP.CHUNK, (next + 1) * CAP.CHUNK), 4);
          emit(b);
        }
        if (next >= end) stopStream();
      }, 4);
    }
    function capArm(pre, chm, flm) {
      clearTimeout(cap.timer);
      stopStream();
      Object.assign(cap, { state: pre ? 1 : 2, pre, chmask: chm, flagmask: flm, t0: performance.now() });
      const chs = [0, 1, 2, 3].filter((c) => chm >> c & 1);
      // "hit" after a while (immediately for a recording that does not wait); rejected-only triggers get a
      // hit on the neighbour so that the trigger channel is the rejected one
      const hit = () => {
        cap.state = 3;
        const ch = chs[Math.floor(Math.random() * chs.length)];
        cap.img = makeRecording(pre, chm, flm, flm ? (flm & 1 ? ch : ch ^ 1) : -1, flm && !(flm & 1) ? ch : -1);
        cap.timer = setTimeout(() => { cap.state = 4; }, 130);
      };
      cap.timer = setTimeout(() => { cap.state = 2; cap.timer = setTimeout(hit, flm ? 600 + Math.random() * 1500 : 0); }, pre * 0.064);
    }
    // a hit on `hitCh` (-1 = quiet input) ringing at ~400 Hz, its crosstalk into the others, and the threshold /
    // refractory trace of a simplified detector; trigger = the hit, or `xtCh`'s rejected event
    function makeRecording(pre, chm, flm, hitCh, xtCh) {
      const b = new Uint8Array(CAP.SIZE), N = CAP.FRAMES, trig = pre + Math.floor(Math.random() * CAP.DIV);
      const thr0 = [0, 1, 2, 3].map((c) => values[20 + c]), gain = [0, 1, 2, 3].map((c) => values[24 + c]);
      const amp = hitCh < 0 ? 0 : 500 + Math.random() * 700, f0 = 360 + Math.random() * 80, tau = 0.008 + Math.random() * 0.008;
      const k = [0, 1, 2, 3].map((c) => (c === hitCh ? 1 : hitCh < 0 ? 0 : (c < 2) === (hitCh < 2) ? 0.3 : 0.12));
      const lag = [0, 1, 2, 3].map((c) => (c === hitCh ? 0 : (c < 2) === (hitCh < 2) ? 3 : 6));   // frames
      const peak = [0, 0, 0, 0], first = [-1, -1, -1, -1];
      for (let j = 0; j < N; j++) for (let c = 0; c < 4; c++) {
        const t = (j - trig + 2 - lag[c]) * 64e-6;
        const sig = t > 0 ? amp * k[c] * SENS[c] * (1 - Math.exp(-t / 1e-4)) * Math.exp(-t / tau) * Math.sin(2 * Math.PI * f0 * t) : 0;
        const v = Math.max(0, Math.min(4095, Math.round(BASE[c] + sig + (Math.random() - 0.5) * 6)));
        put16(b, CAP.OFF_X + 8 * j + 2 * c, v);
        const env = Math.abs(v - BASE[c]) * gain[c] / 100;
        if (j < trig + 16) peak[c] = Math.max(peak[c], env);
        if (first[c] < 0 && j >= trig && env >= thr0[c]) first[c] = j;
      }
      const hitPeak = hitCh < 0 ? 0 : peak[hitCh], refr = values[2] * 1000 / 64, dynTau = values[4] * 1000 / 64;
      for (let t = 0; t < CAP.TRACE; t++) {
        const j = t * CAP.DIV, dt = j - trig - 16;
        let m = 0;
        for (let c = 0; c < 4; c++) {
          put16(b, CAP.OFF_B + 8 * t + 2 * c, BASE[c]);
          let th = thr0[c];
          if (hitCh >= 0 && dt >= 0) {
            const start = c === hitCh ? hitPeak * values[3] / 100 : Math.max(peak[c], hitPeak * values[7] / 100);
            th = Math.max(th, start * Math.exp(-dt / dynTau));
          }
          put16(b, CAP.OFF_T + 8 * t + 2 * c, Math.round(th));
          if (c === hitCh && j >= trig && j < trig + refr) m |= 1 << c;
        }
        b[CAP.OFF_R + t] = m;
      }
      // header
      const rejFlag = (c) => ((flm & 8) && (c < 2) === (hitCh < 2) && values[57] > 0 ? 8 : 2);
      const evs = [];
      if (hitCh >= 0) {
        evs.push({ i: trig, ch: hitCh, f: 1, p: Math.round(hitPeak) });
        for (let c = 0; c < 4; c++) if (c !== hitCh && (first[c] >= 0 || c === xtCh)) evs.push({ i: trig, ch: c, f: rejFlag(c), p: Math.round(peak[c]) });
      }
      const tr = evs.find((e) => (xtCh >= 0 ? e.ch === xtCh && (e.f & flm) : e.f === 1)) || evs.find((e) => e.f & flm);
      b[0] = 1; put16(b, 2, N); put16(b, 4, 64); put16(b, 6, CAP.DIV); put16(b, 8, trig);
      b[10] = tr ? tr.ch : 0xFF; b[11] = tr ? tr.f : 0; put16(b, 12, tr ? tr.p : 0); put16(b, 14, tr ? 384 : 0);
      b[16] = evs.length; b[17] = chm; b[18] = flm;
      for (let c = 0; c < 4; c++) { put16(b, 20 + 2 * c, gain[c]); put16(b, 28 + 2 * c, thr0[c]); b[36 + c] = values[16 + c]; }
      put16(b, 40, pre);
      evs.forEach((e, n) => {
        const o = CAP.OFF_EV + 8 * n;
        put16(b, o, e.i); b[o + 2] = e.ch; b[o + 3] = e.f; put16(b, o + 4, e.p); b[o + 6] = 6; b[o + 7] = values[16 + e.ch];
      });
      return b;
    }

    let nextHit = 0, burst = null, focus = null, focusWeak = false;
    const SENS = [1.0, 0.7, 1.25, 0.85];   // made-up sensor sensitivities, so the demo calibration has work to do
    const BASE = [1812, 1805, 1820, 1814];  // made-up input DC levels (counts; the bias reads about 1812, see app.js DC_WINDOW)
    function fakeMonitor() {
      const now = performance.now() - t0;
      const lv = [0, 1, 2, 3].map(() => Math.round(4 + Math.random() * 6));
      if (focus !== 'quiet' && now >= nextHit) {
        const ch = focus === null || focus === 'quiet' ? Math.floor(Math.random() * 4) : focus;
        // about one hit in ten is hard enough to clip the input (shown as 飽和 on the meter);
        // the calibration's soft hits are much weaker
        const raw = focusWeak ? (100 + Math.random() * 100) * SENS[ch]
          : (400 + Math.random() * 800) * SENS[ch] * (Math.random() < 0.1 ? 2 : 1);
        burst = { ch, peak: Math.round(Math.min(raw, 2047) * values[24 + ch] / 100), t: now, clip: raw >= 2047 };
        nextHit = now + (focus === null ? 250 + Math.random() * 900 : 350 + Math.random() * 150);
        const hit = (c, peak, flags) => {
          const b = new Uint8Array(64);
          b[0] = 0xC1; put32(b, 2, Math.round(now * 1000)); b[6] = c; b[7] = values[16 + c]; b[8] = flags; put16(b, 9, peak); put16(b, 11, flags === 1 ? 384 : 1024);
          emit(b);
        };
        hit(ch, burst.peak, 0x01);
        if (Math.random() < 0.5) {   // crosstalk into the neighbouring zone, rejected
          const other = ch ^ 1;
          hit(other, Math.round(burst.peak * (0.15 + Math.random() * 0.25)), 0x02);
        }
      }
      if (burst) {
        const age = now - burst.t;
        const env = burst.peak * Math.exp(-age / 15);
        lv[burst.ch] = Math.max(lv[burst.ch], Math.round(env));
        for (let c = 0; c < 4; c++) if (c !== burst.ch) {
          const k = (c < 2) === (burst.ch < 2) ? 0.30 : 0.12;   // same side / other side crosstalk
          lv[c] = Math.max(lv[c], Math.round(env * k * (SENS[c] * values[24 + c]) / (SENS[burst.ch] * values[24 + burst.ch])));
        }
        if (age > 120) burst = null;
      }
      const b = new Uint8Array(64);
      b[0] = 0xC0; put32(b, 2, Math.round(now));
      lv.forEach((v, c) => put16(b, 6 + 2 * c, v));
      if (burst && burst.clip && now - burst.t < 30) b[15] = 1 << burst.ch;
      BASE.forEach((v, c) => put16(b, 16 + 2 * c, v + Math.round(Math.random() * 2 - 1)));
      emit(b);
    }

    return {
      send: (b) => { const r = handle(b); emit(r); return Promise.resolve(); },
      onReport: (cb) => { listener = cb; },
      close: () => { clearInterval(monTimer); clearTimeout(cap.timer); stopStream(); cap.state = 0; },
      setFocus: (z, weak) => { focus = z; focusWeak = !!weak && typeof z === 'number'; nextHit = 0; },
    };
  }
  root.KTaikoDemo = { makeDemoTransport };
})(window);
