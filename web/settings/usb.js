// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

// WebUSB transport for proto.js: the board's vendor bulk interface carries the same 64-byte
// messages as the vendor HID one, without HID's limit of one report per ms. Works in the browser
// (window.KTaikoUsb) and in Node (module.exports) so tests/web_usb_test.js can drive it with a fake USBDevice.
(function (root) {
  'use strict';
  const MSG = 64;          // every message, both ways
  const READ = MSG * 16;   // bytes asked for per IN transfer; one ends early at a short or zero-length packet
  const READS = 4;         // IN transfers kept queued, so the board can send while the page handles a result

  // the vendor interface (class 0xFF) of the current configuration and its two bulk endpoints
  function findInterface(device) {
    for (const itf of (device.configuration && device.configuration.interfaces) || []) {
      const alt = itf.alternate || itf.alternates[0];
      if (!alt || alt.interfaceClass !== 0xFF) continue;
      const ep = (dir) => alt.endpoints.find((e) => e.direction === dir && e.type === 'bulk');
      if (ep('in') && ep('out')) return { number: itf.interfaceNumber, epIn: ep('in').endpointNumber, epOut: ep('out').endpointNumber };
    }
    return null;
  }

  // Open the board and claim the interface. Returns { send, onReport, close } for proto.js's Client.
  // onError(e) is called once if reading stops while the transport is still open (not after close()).
  async function open(device, onError) {
    const closeQuiet = async () => { try { await device.close(); } catch (e) { /* already closed or unplugged */ } };
    if (!device.opened) await device.open();
    try {
      if (device.configuration === null) await device.selectConfiguration(1);
    } catch (e) { await closeQuiet(); throw e; }
    const itf = findInterface(device);
    if (!itf) {
      await closeQuiet();
      throw new Error('この本体のファームウェアは WebUSB に対応していません。ファームウェアを更新してください');
    }
    try {
      await device.claimInterface(itf.number);
    } catch (e) {
      await closeQuiet();
      throw new Error('本体に接続できませんでした。ほかのタブで設定ページを開いている場合は閉じてください。' +
        `Windows では、デバイスマネージャーで設定用の項目が WinUSB になっているかも確認してください（${e.message}）`);
    }
    let listener = null, closed = false;
    const queue = [];
    const read = () => {
      const p = device.transferIn(itf.epIn, READ);
      p.catch(() => {});   // the loop awaits it; this only keeps a rejection after close() from being reported
      queue.push(p);
    };
    for (let i = 0; i < READS; i++) read();
    (async () => {
      while (!closed) {
        let r;
        try { r = await queue.shift(); } catch (e) { if (!closed && onError) onError(e); return; }
        if (closed) return;
        if (r.status === 'stall') {
          // Clear the halt before queuing the replacement transfer so it does not hit a halted pipe.
          try { await device.clearHalt('in', itf.epIn); } catch (e) { if (!closed && onError) onError(e); return; }
          if (closed) return;
          read();
          continue;
        }
        read();   // queue the next one before handling this result
        if (r.status !== 'ok' || !r.data) continue;
        const d = r.data;   // zero or more whole messages (a zero-length packet ends a transfer with none)
        for (let o = 0; o + MSG <= d.byteLength; o += MSG) {
          if (listener) listener(new Uint8Array(d.buffer.slice(d.byteOffset + o, d.byteOffset + o + MSG)));
        }
      }
    })();
    return {
      send: async (b) => {
        let r = await device.transferOut(itf.epOut, b);
        if (r.status === 'stall') {
          await device.clearHalt('out', itf.epOut);
          r = await device.transferOut(itf.epOut, b);
        }
        if (r.status !== 'ok') throw new Error(`USB: ${r.status}`);
      },
      onReport: (cb) => { listener = cb; },
      close: async () => {
        if (closed) return;
        closed = true;
        try { await device.releaseInterface(itf.number); } catch (e) { /* unplugged */ }
        await closeQuiet();
      },
    };
  }

  const api = { open, findInterface, MSG, READ, READS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KTaikoUsb = api;
})(typeof window !== 'undefined' ? window : globalThis);
