// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

// KTaiko settings protocol client (firmware/src/proto.h; transport: usb.js for WebUSB, or WebHID in app.js). Works in the browser (window.KTaikoProto) and in
// Node (module.exports) so tests/web_proto_test.js can drive it against the firmware's own proto.c.
(function (root) {
  'use strict';
  const CMD = { INFO: 0x01, GET: 0x02, SET: 0x03, SAVE: 0x04, DEFAULTS: 0x05, PARAM_INFO: 0x06,
                MONITOR: 0x07, BOOTLOADER: 0x08, REBOOT: 0x09, CAPTURE: 0x0A, CAPTURE_READ: 0x0B };
  const EVT = { LEVELS: 0xC0, HIT: 0xC1, CAPTURE_DATA: 0xC2 };
  const STATUS = ['OK', 'unknown command', 'bad argument / out of range', 'flash write failed'];
  const GET_MAX = 14;
  // 0x04 was the body-shock rejection (removed in 0.4.1); REJ_LOCK (1.2.0): the other kind (face / rim) won the window,
  // shown like a crosstalk rejection
  const FLAGS = { ACCEPTED: 0x01, REJ_XTALK: 0x02, REJ_LOCK: 0x08 };
  // Optional v3 output metadata. Existing firmware leaves the reserved bytes zero.
  const OUTPUT = { NONE: 0, DIRECT: 1, QUEUED: 2, HELD: 3, FULL: 4, OFFLINE: 5 };
  const CAP_STATE = { IDLE: 0, FILLING: 1, WAITING: 2, POST: 3, DONE: 4 };

  const u32 = (b, o) => (b[o] | b[o + 1] << 8 | b[o + 2] << 16 | b[o + 3] << 24) >>> 0;
  const i32 = (b, o) => u32(b, o) | 0;
  const u16 = (b, o) => b[o] | b[o + 1] << 8;
  const put32 = (b, o, v) => { b[o] = v & 255; b[o + 1] = v >> 8 & 255; b[o + 2] = v >> 16 & 255; b[o + 3] = v >> 24 & 255; };

  // transport: { send(Uint8Array(64)) -> Promise, onReport(cb(Uint8Array)) }
  class Client {
    constructor(transport, timeoutMs = 1500) {
      this.t = transport;
      this.timeoutMs = timeoutMs;
      this.seq = 1;
      this.waiting = null;
      this.chain = Promise.resolve();
      this.onLevels = null;
      this.onHit = null;
      transport.onReport((d) => this._rx(d));
    }
    _rx(d) {
      if (d[0] === EVT.LEVELS) {
        // base / monDropped: protocol 2 and later (0 from older firmware)
        if (this.onLevels) this.onLevels({ tMs: u32(d, 2), level: [0, 1, 2, 3].map((c) => u16(d, 6 + 2 * c)), dropped: d[14], sat: d[15],
                                           base: [0, 1, 2, 3].map((c) => u16(d, 16 + 2 * c)), monDropped: d[24],
                                           pending: d[25] || 0, keys: u16(d, 26) });
        return;
      }
      if (d[0] === EVT.CAPTURE_DATA) {   // a recording being read (captureRead)
        if (this._capSink) this._capSink(d);
        return;
      }
      if (d[0] === EVT.HIT) {
        if (this.onHit) this.onHit({ tUs: u32(d, 2), ch: d[6], role: d[7], flags: d[8], peak: u16(d, 9), delayUs: u16(d, 11),
          output: d[13] || OUTPUT.NONE, key: d[14] || 0, waitUs: u32(d, 16), ageUs: u32(d, 20) });
        return;
      }
      const w = this.waiting;
      if (w && d[0] === (w.cmd | 0x80) && d[1] === w.seq) {
        this.waiting = null;
        clearTimeout(w.timer);
        if (d[2] !== 0) {
          const err = new Error(`command 0x${w.cmd.toString(16)}: ${STATUS[d[2]] || 'status ' + d[2]}`);
          err.status = d[2];
          w.reject(err);
        } else {
          w.resolve(d);
        }
      }
    }
    // commands are strictly one at a time (the device holds a single response buffer)
    request(cmd, args = []) {
      const run = () => new Promise((resolve, reject) => {
        const seq = this.seq = (this.seq % 255) + 1;
        const b = new Uint8Array(64);
        b[0] = cmd; b[1] = seq;
        args.forEach((v, i) => { b[2 + i] = v; });
        // only this request's own entry is cleared: a late failure must not drop the next request's
        const done = () => { if (this.waiting === w) this.waiting = null; };
        const timer = setTimeout(() => { done(); reject(new Error(`command 0x${cmd.toString(16)}: no response`)); }, this.timeoutMs);
        const w = this.waiting = { cmd, seq, resolve, reject, timer };
        Promise.resolve(this.t.send(b)).catch((e) => { clearTimeout(timer); done(); reject(e); });
      });
      const p = this.chain.then(run, run);
      this.chain = p.catch(() => {});
      return p;
    }
    async info() {
      const d = await this.request(CMD.INFO);
      if (d[3] !== 0x4B || d[4] !== 0x54) throw new Error('not a KTaiko device');
      return {
        protoVersion: d[5], fw: `${d[6]}.${d[7]}.${d[8]}`, schema: u16(d, 9), paramCount: u16(d, 11), channels: d[13],
        mode: d[14], boardRev: d[15], uid: Array.from(d.slice(16, 24), (x) => x.toString(16).padStart(2, '0')).join(''),
        loadResult: d[24], resetByWatchdog: d[25], chipRev: d[26] ? d[26] - 1 : null,
      };
    }
    async paramInfo(id) {
      const d = await this.request(CMD.PARAM_INFO, [id]);
      let name = '';
      for (let i = 16; i < 64 && d[i]; i++) name += String.fromCharCode(d[i]);
      return { id: d[3], min: i32(d, 4), max: i32(d, 8), def: i32(d, 12), name };
    }
    async getAll(count) {
      const out = [];
      for (let first = 0; first < count; first += GET_MAX) {
        const n = Math.min(GET_MAX, count - first);
        const d = await this.request(CMD.GET, [first, n]);
        if (d[3] !== first || d[4] !== n || d.length < 5 + 4 * n) throw new Error('設定の受信データが不正です');
        for (let i = 0; i < n; i++) out.push(i32(d, 5 + 4 * i));
      }
      return out;
    }
    async set(id, value) {
      const b = new Uint8Array(5); b[0] = id; put32(b, 1, value);
      const d = await this.request(CMD.SET, Array.from(b));
      if (d[3] !== id || d.length < 8) throw new Error('設定の応答が不正です');
      return i32(d, 4);
    }
    save() { return this.request(CMD.SAVE); }
    defaults() { return this.request(CMD.DEFAULTS); }
    monitor(on) { return this.request(CMD.MONITOR, [on ? 1 : 0]); }
    // ---- waveform recorder (protocol 3)
    // pre = frames before the trigger, chmask = trigger channels, flagmask = trigger results (0 = record at once)
    async captureArm(pre, chmask, flagmask) { return capStatus(await this.request(CMD.CAPTURE, [1, pre & 255, pre >> 8, chmask, flagmask])); }
    async captureStatus() { return capStatus(await this.request(CMD.CAPTURE, [0])); }
    async captureCancel() { return capStatus(await this.request(CMD.CAPTURE, [2])); }
    // The whole recording image. One CAPTURE_READ makes the board send every chunk as a CAPTURE_DATA report
    // (back to back; one per ms over WebHID); chunks that did not arrive are asked for again (up to 3 times).
    // onProgress(done, total) after each chunk; returning false stops the read (the result is then null).
    // An optional AbortSignal stops the wait immediately without sending an extra CAPTURE_READ(0, 0).
    async captureRead(st, onProgress, signal) {
      const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
      const n = Math.ceil(st.size / st.chunk), img = new Uint8Array(st.size), got = new Uint8Array(n);
      let have = 0, last = 0, stopped = !!(signal && signal.aborted), aborted = stopped, wake = null;
      const wakeNow = () => { const fn = wake; wake = null; if (fn) fn(); };
      const onAbort = () => { stopped = true; aborted = true; wakeNow(); };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      const sink = this._capSink = (d) => {
        if (stopped) return;
        const i = u16(d, 2);
        if (i >= n || got[i]) return;
        got[i] = 1; have++;
        img.set(d.subarray(4, 4 + Math.min(st.chunk, st.size - i * st.chunk)), i * st.chunk);
        last = now();
        if (onProgress && onProgress(have, n) === false) stopped = true;
        if (have === n || stopped) wakeNow();
      };
      const read = (first, count) => this.request(CMD.CAPTURE_READ, [first & 255, first >> 8, count & 255, count >> 8]);
      try {
        for (let attempt = 0; attempt <= 3 && have < n && !stopped; attempt++) {
          const a = got.indexOf(0), b = got.lastIndexOf(0) + 1;   // from the first to the last missing chunk
          await read(a, b - a);
          if (stopped) break;
          last = now();
          // until everything is in, or nothing new came for 300 ms
          while (have < n && !stopped && now() - last < 300) {
            await new Promise((r) => {
              const t = setTimeout(() => { wake = null; r(); }, 50);
              wake = () => { clearTimeout(t); r(); };
            });
          }
        }
        if (stopped) {
          if (!aborted) await read(0, 0);
          return null;
        }
      } finally {
        if (signal) signal.removeEventListener('abort', onAbort);
        if (this._capSink === sink) this._capSink = null;   // a newer read keeps its own
      }
      if (have < n) throw new Error(`recording: ${n - have} of ${n} chunks did not arrive`);
      return parseCapture(img);
    }
    bootloader() { return this.request(CMD.BOOTLOADER); }
    reboot() { return this.request(CMD.REBOOT); }
  }

  function capStatus(d) {
    return { state: d[3], flags: d[4], pre: u16(d, 5), count: u16(d, 7), size: u16(d, 9), chunk: d[11], frames: u16(d, 12) };
  }

  // Recording image (firmware/src/capture.h) -> per-channel arrays.
  //   x[c][j]    frame j of CH c (ADC counts, the detector's 8-sample average)
  //   base[c][t], thr[c][t], refr[t]: every traceDiv frames (baseline in counts, threshold in env units,
  //   refractory bits); events[].index = frame of the first threshold crossing
  function parseCapture(b) {
    if (!b || b.length < 64 || b[0] !== 1) throw new Error('recording: unknown format');
    const frames = u16(b, 2), div = u16(b, 6);
    if (!frames || !div || frames % div !== 0) throw new Error('recording: invalid header');
    const nT = frames / div;
    const OFF_EV = 64, OFF_X = OFF_EV + 32 * 8, OFF_B = OFF_X + frames * 8, OFF_T = OFF_B + nT * 8, OFF_R = OFF_T + nT * 8;
    if (b.length < OFF_R + nT || b[16] > 32) throw new Error('recording: unknown format');
    const ch4 = (f) => [0, 1, 2, 3].map(f);
    const cap = {
      format: b[0], broken: !!(b[1] & 1), frames, frameUs: u16(b, 4), traceDiv: div, trigIndex: u16(b, 8),
      trigger: b[10] === 0xFF ? null : { ch: b[10], flags: b[11], peak: u16(b, 12), delayUs: u16(b, 14) },
      chmask: b[17], flagmask: b[18], gain: ch4((c) => u16(b, 20 + 2 * c)), threshold: ch4((c) => u16(b, 28 + 2 * c)),
      role: ch4((c) => b[36 + c]), pre: u16(b, 40), events: [],
      x: ch4(() => new Uint16Array(frames)), base: ch4(() => new Uint16Array(nT)), thr: ch4(() => new Uint16Array(nT)),
      refr: b.slice(OFF_R, OFF_R + nT),
    };
    for (let i = 0; i < b[16]; i++) {
      const o = OFF_EV + 8 * i;
      cap.events.push({ index: u16(b, o), ch: b[o + 2], flags: b[o + 3], peak: u16(b, o + 4), delayFrames: b[o + 6], role: b[o + 7] });
    }
    for (let j = 0; j < frames; j++) for (let c = 0; c < 4; c++) cap.x[c][j] = u16(b, OFF_X + 8 * j + 2 * c);
    for (let t = 0; t < nT; t++) for (let c = 0; c < 4; c++) {
      cap.base[c][t] = u16(b, OFF_B + 8 * t + 2 * c);
      cap.thr[c][t] = u16(b, OFF_T + 8 * t + 2 * c);
    }
    return cap;
  }

  // Firmware version a ('1.1.0', as INFO gives it) is older than b; false when either is not x.y.z.
  function fwOlder(a, b) {
    const parse = (v) => (/^\d+\.\d+\.\d+$/.test(v || '') ? v.split('.').map(Number) : null);
    const x = parse(a), y = parse(b);
    if (!x || !y) return false;
    for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
    return false;
  }

  const PROTO_VERSION = 3;   // firmware/src/proto.h
  const api = { Client, CMD, EVT, FLAGS, OUTPUT, CAP_STATE, GET_MAX, PROTO_VERSION, parseCapture, fwOlder };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KTaikoProto = api;
})(typeof window !== 'undefined' ? window : globalThis);
