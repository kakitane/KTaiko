// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

// Demo mode: an in-page stand-in for the KTaiko config interface, so the settings screen can be
// viewed without a board. It speaks the same 64-byte protocol as firmware/src/proto.c;
// the parameter table comes from demo_params.js (generated from the firmware), and monitor /
// waveform recordings play back real drum hits from demo_waves.js (firmware/tests/data/drum_hits.txt).
(function (root) {
  'use strict';
  const put32 = (b, o, v) => { b[o] = v & 255; b[o + 1] = v >> 8 & 255; b[o + 2] = v >> 16 & 255; b[o + 3] = v >> 24 & 255; };
  const put16 = (b, o, v) => { b[o] = v & 255; b[o + 1] = v >> 8 & 255; };
  const i32 = (b, o) => b[o] | b[o + 1] << 8 | b[o + 2] << 16 | b[o + 3] << 24;

  // Switch button codes the firmware accepts (params.c swbtn_valid): buttons 0..13, hat 16..19, 255 = none
  const swbtnValid = (v) => (v >= 0 && v <= 13) || (v >= 16 && v <= 19) || v === 255;

  function decodeInt16B64(b64) {
    let bytes;
    if (typeof Buffer !== 'undefined') {
      const buf = Buffer.from(b64, 'base64');
      bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    } else {
      const bin = atob(b64);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    }
    const n = bytes.byteLength >> 1;
    const out = new Int16Array(n);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i < n; i++) out[i] = dv.getInt16(i * 2, true);
    return out;
  }

  function loadWaves() {
    const raw = root.KTAIKO_DEMO_WAVES;
    if (!raw || !raw.noise || !Array.isArray(raw.records) || !raw.records.length) {
      const z = new Int16Array(4 * 32);
      const rec = { name: 'empty', n: 32, data: z };
      return { noise: { n: 32, data: z }, solo: [[rec], [rec], [rec], [rec]], bigFace: rec, all: [rec] };
    }
    const noise = { n: raw.noise.n, data: decodeInt16B64(raw.noise.b64) };
    const solo = [[], [], [], []];
    const all = raw.records.map((r) => {
      const rec = { name: r.name, n: r.n, data: decodeInt16B64(r.b64) };
      // Recorded labels only select the calibration stimulus.
      if (r.kind === 'solo') solo[r.hits[0][0]].push(rec);
      return rec;
    });
    const bigFace = all.find((r) => r.name === 'big_face') || all[0];
    return { noise, solo, bigFace, all };
  }

  // chunksPerMs: how fast a recording is sent (WebHID: 1 report per ms; the page passes an estimate for WebUSB)
  function makeDemoTransport(table, chunksPerMs = 1) {
    const P = table.params;
    const values = P.map((p) => p.def);
    const W = loadWaves();
    const FRAMES_PER_LEVEL = 156;   // ~10 ms at 64 us/frame
    const BASE = [2020, 2013, 2028, 2022];  // simulated rev 1.0 idle levels (see app.js DC_WINDOW)
    const { FLAGS, CAP_STATE } = root.KTaikoProto;
    let detector = null;
    const configure = () => {
      if (detector) detector.configure(Object.fromEntries(P.map((p) => [p.name, values[p.id]])));
    };
    const t0 = performance.now();
    let listener = null, monitor = false, timer = null;
    let noiseIdx = 0;
    const emit = (b) => setTimeout(() => listener && listener(b), 2);
    const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

    function handle(req) {
      const r = new Uint8Array(64);
      r[0] = req[0] | 0x80; r[1] = req[1];
      const pl = 3;
      switch (req[0]) {
        case 0x01: // INFO
          r[pl] = 0x4B; r[pl + 1] = 0x54; r[pl + 2] = 3;   // protocol 3 (LEVELS with baselines, waveform recorder)
          table.fw.split('.').forEach((v, i) => { r[pl + 3 + i] = Number(v); });
          put16(r, pl + 6, table.schema); put16(r, pl + 8, P.length);
          r[pl + 10] = 4; r[pl + 11] = 0; r[pl + 12] = table.boardRev;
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
          if (id >= P.length || v < P[id].min || v > P[id].max ||
              (/^(sw_[lr]_(rim|face)_\d|aux_sw\d+)$/.test(P[id].name) && !swbtnValid(v)) ||
              (/^aux_mask\d+$/.test(P[id].name) && (v & 0xC000)) ||
              (/^aux_key\d+$/.test(P[id].name) && v > 0 && v < 4)) r[2] = 2;
          else { values[id] = v; configure(); }
          r[pl] = id; if (id < P.length) put32(r, pl + 1, values[id]);
          break;
        }
        case 0x04: break; // SAVE
        case 0x05: { const m = values[0]; P.forEach((p, i) => { values[i] = p.def; }); values[0] = m; configure(); break; }
        case 0x06: { // PARAM_INFO
          const p = P[req[2]];
          if (!p) { r[2] = 2; break; }
          r[pl] = req[2]; put32(r, pl + 1, p.min); put32(r, pl + 5, p.max); put32(r, pl + 9, p.def);
          for (let i = 0; i < p.name.length; i++) r[pl + 13 + i] = p.name.charCodeAt(i);
          break;
        }
        case 0x07: // MONITOR: real recorded drum hits
          monitor = !!req[2];
          updateClock();
          break;
        case 0x0A: { // CAPTURE
          const op = req[2];
          if (op === 1) {
            const pre = req[3] | req[4] << 8, chm = req[5], flm = req[6];
            if (pre > CAP.FRAMES - 256 || chm & ~15 || flm & ~15 || (flm && !chm)) { r[2] = 2; break; }
            capArm(pre, chm, flm);
          } else if (op === 2) {
            stopStream();
            cap.state = CAP_STATE.IDLE;
            cap.pre = 0;
            cap.img = null;
            updateClock();
          } else if (op !== 0) { r[2] = 2; break; }
          r[pl] = cap.state; r[pl + 1] = 0; put16(r, pl + 2, cap.pre);
          put16(r, pl + 4, cap.state ? Math.min(65535, cap.count) : 0);
          put16(r, pl + 6, CAP.SIZE); r[pl + 8] = CAP.CHUNK; put16(r, pl + 9, CAP.FRAMES);
          break;
        }
        case 0x0B: { // CAPTURE_READ: the chunks follow as 0xC2 reports
          const first = req[2] | req[3] << 8, n = Math.ceil(CAP.SIZE / CAP.CHUNK);
          let count = req[4] | req[5] << 8;
          if (count && (cap.state !== CAP_STATE.DONE || first >= n)) { r[2] = 2; break; }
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

    // ---- waveform recorder: plays real recorded hits laid out like firmware/src/capture.c
    const CAP = { FRAMES: 2048, DIV: 16, CHUNK: 60 };
    CAP.TRACE = CAP.FRAMES / CAP.DIV;
    CAP.OFF_EV = 64; CAP.OFF_X = CAP.OFF_EV + 32 * 8; CAP.OFF_B = CAP.OFF_X + CAP.FRAMES * 8;
    CAP.OFF_T = CAP.OFF_B + CAP.TRACE * 8; CAP.OFF_R = CAP.OFF_T + CAP.TRACE * 8; CAP.SIZE = CAP.OFF_R + CAP.TRACE;
    const cap = { state: CAP_STATE.IDLE, pre: 0, count: 0, img: null, stream: null };
    function stopStream() { clearInterval(cap.stream); cap.stream = null; }
    function startStream(first, end) {
      const t0 = performance.now();
      let next = first;
      cap.stream = setInterval(() => {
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
    function recording() {
      return cap.state !== CAP_STATE.IDLE && cap.state !== CAP_STATE.DONE;
    }

    // One sample clock feeds both consumers, including captures with the monitor off.
    function updateClock() {
      if (monitor || recording()) {
        if (timer === null) {
          // Never resume a half-played hit or a stale lock after both consumers stopped.
          play = null;
          detector = root.KTaikoDemoDetector(BASE);
          configure();
          timer = setInterval(tick, 10);
        }
      } else {
        clearInterval(timer);
        timer = null;
      }
    }

    function capArm(pre, chmask, flagmask) {
      stopStream();
      Object.assign(cap, {
        state: pre ? CAP_STATE.FILLING : CAP_STATE.WAITING, pre, chmask, flagmask,
        count: 0, events: [], img: new Uint8Array(CAP.SIZE),
      });
      updateClock();
    }

    function trigger(at, event) {
      cap.start = at - cap.pre - (at - cap.pre) % CAP.DIV;
      cap.state = CAP_STATE.POST;
      const b = cap.img;
      b[0] = 1; put16(b, 2, CAP.FRAMES); put16(b, 4, 64); put16(b, 6, CAP.DIV);
      put16(b, 8, at - cap.start);
      b[10] = event ? event.ch : 0xFF;
      if (event) {
        b[11] = event.flags;
        put16(b, 12, event.peak);
        put16(b, 14, event.delayFrames * 64);
      }
      b[17] = cap.chmask; b[18] = cap.flagmask;
      detector.state.forEach((s, c) => {
        put16(b, 20 + 2 * c, s.gain);
        put16(b, 28 + 2 * c, s.threshold);
        b[36 + c] = s.role;
      });
      put16(b, 40, cap.pre);
    }

    function finishRecording() {
      const b = cap.img;
      // Rotate the sample and trace rings to put the pre-trigger history first.
      function rotate(offset, size, shift) {
        const data = b.slice(offset, offset + size);
        b.set(data.subarray(shift), offset);
        b.set(data.subarray(0, shift), offset + size - shift);
      }
      const pos = cap.start % CAP.FRAMES;
      rotate(CAP.OFF_X, CAP.FRAMES * 8, pos * 8);
      rotate(CAP.OFF_B, CAP.TRACE * 8, pos / CAP.DIV * 8);
      rotate(CAP.OFF_T, CAP.TRACE * 8, pos / CAP.DIV * 8);
      rotate(CAP.OFF_R, CAP.TRACE, pos / CAP.DIV);
      for (const e of cap.events) {
        if (e.at < cap.start) continue;
        const o = CAP.OFF_EV + 8 * b[16];
        b[16]++;
        put16(b, o, e.at - cap.start); b[o + 2] = e.ch; b[o + 3] = e.flags;
        put16(b, o + 4, e.peak); b[o + 6] = e.delayFrames; b[o + 7] = e.role;
      }
      cap.state = CAP_STATE.DONE;
      updateClock();
    }

    function captureFrame(x, events) {
      const pos = cap.count++ % CAP.FRAMES, b = cap.img;
      for (let c = 0; c < 4; c++) put16(b, CAP.OFF_X + 8 * pos + 2 * c, x[c]);
      if (pos % CAP.DIV === 0) {
        const t = pos / CAP.DIV;
        let mask = 0;
        detector.state.forEach((s, c) => {
          put16(b, CAP.OFF_B + 8 * t + 2 * c, Math.round(s.base / 256));
          put16(b, CAP.OFF_T + 8 * t + 2 * c, Math.max(s.threshold, Math.round(s.dyn / 256)));
          if (s.refractory) mask |= 1 << c;
        });
        b[CAP.OFF_R + t] = mask;
      }
      if (cap.count >= cap.pre && cap.state === CAP_STATE.FILLING) cap.state = CAP_STATE.WAITING;
      if (events) {
        let best = null;
        for (const e of events) {
          const at = cap.count - e.delayFrames;
          if (at < 0) continue;
          cap.events.push({ ...e, at });
          if (cap.events.length > 32) cap.events.shift();
          if (cap.state !== CAP_STATE.WAITING || at < cap.pre ||
              !(cap.chmask & (1 << e.ch)) || !(cap.flagmask & e.flags)) continue;
          // Prefer accepted hits, then the highest peak within the same decision.
          if (!best) best = e;
          else if ((e.flags === FLAGS.ACCEPTED) === (best.flags === FLAGS.ACCEPTED)) {
            if (e.peak > best.peak) best = e;
          } else if (e.flags === FLAGS.ACCEPTED) best = e;
        }
        if (best) trigger(cap.count - best.delayFrames, best);
      }
      if (cap.state === CAP_STATE.WAITING && !cap.flagmask && cap.count > cap.pre) trigger(cap.count - 1, null);
      if (cap.state === CAP_STATE.POST && cap.count >= cap.start + CAP.FRAMES) finishRecording();
    }

    let nextHit = 0, play = null, focus = null, focusWeak = false;
    function startHit(now) {
      let rec, scale;
      if (focus === 'pair') {
        rec = W.bigFace;
        scale = 0.92 + Math.random() * 0.16;
      } else if (typeof focus === 'number') {
        rec = pick(W.solo[focus]);
        scale = focusWeak ? 0.28 * (0.92 + Math.random() * 0.16) : 0.94 + Math.random() * 0.12;
      } else {
        rec = pick(W.all);
        scale = 0.9 + Math.random() * 0.2;
      }
      play = { rec, pos: 0, scale };
      nextHit = now + (focus === null ? 260 + Math.random() * 740 : 350 + Math.random() * 150);
    }

    function sendHit(now, ageUs, e) {
      const b = new Uint8Array(64);
      const us = Math.max(0, Math.round(now * 1000) - ageUs - e.delayFrames * 64);
      b[0] = 0xC1; put32(b, 2, us); b[6] = e.ch; b[7] = e.role; b[8] = e.flags;
      put16(b, 9, e.peak); put16(b, 11, e.delayFrames * 64);
      put32(b, 20, ageUs + 130);
      if (e.flags === FLAGS.ACCEPTED) {
        b[13] = root.KTaikoProto.OUTPUT.DIRECT; b[14] = values[28 + e.role];
        put32(b, 16, 110);
      }
      emit(b);
    }

    function tick() {
      const now = performance.now() - t0;
      const lv = [0, 0, 0, 0], x = [0, 0, 0, 0];
      let sat = 0;
      if (focus !== 'quiet' && !play && now >= nextHit) startHit(now);
      for (let i = 0; i < FRAMES_PER_LEVEL; i++) {
        const offset = play ? play.pos * 4 : (noiseIdx++ % W.noise.n) * 4;
        for (let c = 0; c < 4; c++) {
          const signal = play ? play.rec.data[offset + c] * play.scale : W.noise.data[offset + c];
          x[c] = Math.max(0, Math.min(4095, BASE[c] + Math.round(signal)));
        }
        if (play && ++play.pos === play.rec.n) play = null;
        const events = detector.sample(x);
        if (recording()) captureFrame(x, events);
        if (!monitor) continue;
        if (events) {
          const ageUs = (FRAMES_PER_LEVEL - i - 1) * 64;
          for (const e of events) sendHit(now, ageUs, e);
        }
        for (let c = 0; c < 4; c++) {
          const s = detector.state[c];
          if (s.clipped) sat |= 1 << c;
          lv[c] = Math.max(lv[c], s.env);
        }
      }
      if (!monitor) return;
      const b = new Uint8Array(64);
      b[0] = 0xC0; put32(b, 2, Math.round(now));
      lv.forEach((v, c) => put16(b, 6 + 2 * c, v));
      b[15] = sat;
      detector.state.forEach((s, c) => put16(b, 16 + 2 * c, Math.round(s.base / 256)));
      if (focus === null && now % 1200 < 240) put16(b, 26, 1 << (Math.floor(now / 1200) % 12));
      emit(b);
    }

    return {
      send: (b) => { const r = handle(b); emit(r); return Promise.resolve(); },
      onReport: (cb) => { listener = cb; },
      close: () => { clearInterval(timer); stopStream(); listener = null; cap.state = CAP_STATE.IDLE; },
      setFocus: (z, weak) => {
        focus = z; focusWeak = !!weak && typeof z === 'number'; play = null;
        nextHit = performance.now() - t0 + 100;   // give each step its quiet lead-in
      },
    };
  }
  root.KTaikoDemo = { makeDemoTransport };
})(window);
