// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

// Drives web/settings/usb.js (the WebUSB transport) with a fake USBDevice: finding the vendor interface,
// splitting IN transfers into 64-byte messages, zero-length packets, order, stalls, errors and close. Then
// the fake device is put in front of the firmware's protocol code (tests/proto_sim.c) and proto.js's Client
// reads settings and a whole waveform recording through the transport, with several messages per transfer.
// Run: node tests/web_usb_test.js <proto_sim.exe>
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const web = path.join(__dirname, '..', '..', 'web', 'settings');
const Usb = require(path.join(web, 'usb.js'));
const { Client, CAP_STATE, FLAGS } = require(path.join(web, 'proto.js'));

let fails = 0, checks = 0;
function check(cond, msg) { checks++; if (!cond) { fails++; console.log('  FAIL ' + msg); } }
let unhandled = 0;
process.on('unhandledRejection', () => { unhandled++; });
const tick = () => new Promise((r) => setTimeout(r, 0));

// The board in PC mode: keyboard (HID), config (HID), and the vendor bulk interface with EP 3 OUT / 3 IN.
class FakeDevice {
  constructor({ vendor = true, claimFails = false } = {}) {
    this.vendorId = 0x1209; this.productId = 0xD0CA;
    this.opened = false; this.configuration = null; this.claimed = new Set(); this.claimFails = claimFails;
    this.pending = []; this.out = []; this.halts = 0; this.onOut = null;
    const hid = (n, eps) => ({ interfaceNumber: n, alternate: { interfaceClass: 3, endpoints: eps } });
    this.config = { configurationValue: 1, interfaces: [
      hid(0, [{ endpointNumber: 1, direction: 'in', type: 'interrupt' }]),
      hid(1, [{ endpointNumber: 2, direction: 'out', type: 'interrupt' }, { endpointNumber: 2, direction: 'in', type: 'interrupt' }]),
    ] };
    if (vendor) {
      this.config.interfaces.push({ interfaceNumber: 2, alternate: { interfaceClass: 0xFF, endpoints: [
        { endpointNumber: 3, direction: 'out', type: 'bulk' }, { endpointNumber: 3, direction: 'in', type: 'bulk' }] } });
    }
  }
  async open() { this.opened = true; }
  async selectConfiguration(v) { if (v === 1) this.configuration = this.config; }
  async claimInterface(n) { if (this.claimFails) throw new Error('NetworkError: Unable to claim interface.'); this.claimed.add(n); }
  async releaseInterface(n) { this.claimed.delete(n); this.abort('AbortError'); }
  async close() { this.opened = false; this.abort('closed'); }
  async clearHalt(dir, ep) { this.halts++; }
  abort(why) { this.pending.splice(0).forEach((p) => p.reject(new Error(why))); }
  transferIn(ep, len) {
    if (!this.opened) return Promise.reject(new Error('not open'));
    return new Promise((resolve, reject) => { this.pending.push({ ep, len, resolve, reject }); if (this.onIn) this.onIn(); });
  }
  async transferOut(ep, data) {
    const d = Uint8Array.from(data);
    this.out.push({ ep, d });
    if (this.onOut) this.onOut(d);
    return { status: 'ok', bytesWritten: d.length };
  }
  // the board finishes the oldest queued IN transfer
  complete(bytes, status = 'ok') {
    const p = this.pending.shift();
    const b = Uint8Array.from(bytes);
    p.resolve({ status, data: status === 'ok' ? new DataView(b.buffer) : undefined });
  }
}
const msg = (first) => { const b = new Uint8Array(64); b[0] = first; b[63] = first ^ 0xFF; return b; };
const cat = (...ms) => { const b = new Uint8Array(ms.reduce((n, m) => n + m.length, 0)); let o = 0; ms.forEach((m) => { b.set(m, o); o += m.length; }); return b; };

async function unitTests() {
  // a board without the vendor interface (firmware 0.4): a clear message, nothing claimed, device closed
  const old = new FakeDevice({ vendor: false });
  let err = '';
  try { await Usb.open(old); } catch (e) { err = e.message; }
  check(/WebUSB/.test(err) && old.claimed.size === 0 && !old.opened, 'no vendor interface -> error and closed ' + err);
  const busy = new FakeDevice({ claimFails: true });
  err = '';
  try { await Usb.open(busy); } catch (e) { err = e.message; }
  check(/ほかのタブ/.test(err) && /WinUSB/.test(err) && /Unable to claim/.test(err) && !busy.opened, 'interface cannot be claimed -> both causes, reason, and closed ' + err);

  const d = new FakeDevice();
  let errors = 0;
  const t = await Usb.open(d, () => { errors++; });
  check(d.opened && d.configuration === d.config && d.claimed.has(2), 'opened, configuration selected, interface 2 claimed');
  check(d.pending.length === Usb.READS && d.pending.every((p) => p.ep === 3 && p.len === Usb.READ && Usb.READ % 64 === 0),
        `${Usb.READS} IN transfers of ${Usb.READ} bytes queued on EP 3`);
  const got = [];
  t.onReport((m) => got.push(m));
  d.complete(cat(msg(1), msg(2)));      // two messages in one transfer
  d.complete([]);                       // a zero-length packet: no message
  d.complete(msg(3));
  await tick(); await tick(); await tick();
  check(got.map((m) => m[0]).join() === '1,2,3' && got.every((m) => m.length === 64 && m[63] === (m[0] ^ 0xFF)),
        'messages split, in order, zero-length skipped ' + got.map((m) => m[0]));
  check(d.pending.length === Usb.READS, 'every finished transfer is queued again');
  d.complete(cat(msg(4), new Uint8Array(10)));   // a partial message at the end is not delivered
  await tick(); await tick();
  check(got.length === 4 && got[3][0] === 4, 'whole messages only');
  d.complete([], 'stall');
  await tick(); await tick(); await tick();
  d.complete(msg(5));
  await tick(); await tick();
  check(d.halts === 1 && got.length === 5 && got[4][0] === 5, 'a stall clears the halt and reading goes on');
  const b = new Uint8Array(64); b[0] = 0x01; b[1] = 7;
  await t.send(b);
  check(d.out.length === 1 && d.out[0].ep === 3 && d.out[0].d.length === 64 && d.out[0].d[1] === 7, 'send: one 64-byte OUT transfer on EP 3');
  // OUT stall: clears halt on EP OUT and retries once
  const origOut = d.transferOut.bind(d);
  let stallOnce = true;
  d.transferOut = async (ep, data) => {
    if (stallOnce) { stallOnce = false; return { status: 'stall', bytesWritten: 0 }; }
    return origOut(ep, data);
  };
  const haltsBefore = d.halts;
  await t.send(b);
  check(d.halts === haltsBefore + 1 && d.out.length === 2, 'OUT stall clears halt and retries once');
  await t.close();
  await tick(); await tick();
  check(!d.opened && d.claimed.size === 0 && errors === 0, 'close: released and closed, no error reported');
  check(d.pending.length === 0, 'close: no transfer left queued');

  // reading fails while the transport is open (not a close): reported once
  const e = new FakeDevice();
  let reported = 0;
  await Usb.open(e, () => { reported++; });
  e.pending.shift().reject(new Error('NetworkError: A transfer error has occurred.'));
  await tick(); await tick();
  check(reported === 1, 'a failed transfer is reported once');
}

// The fake device in front of the protocol simulator. Messages from the simulator wait in an "IN FIFO"; each
// queued IN transfer takes 1..16 of them (a pseudo-random batch, like a burst on the bulk endpoint), and now and
// then a zero-length packet ends a transfer with no data.
async function simTest(simPath) {
  const sim = spawn(simPath, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  const d = new FakeDevice();
  const fifo = [];
  let seed = 12345;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) >>> 0; return seed % n; };
  let biggest = 0, zlps = 0;
  const pump = () => {
    while (d.pending.length && fifo.length) {
      if (rnd(5) === 0) { d.complete([]); zlps++; continue; }
      const k = Math.min(fifo.length, d.pending[0].len / 64, 1 + rnd(16));
      biggest = Math.max(biggest, k);
      d.complete(cat(...fifo.splice(0, k)));
    }
  };
  d.onIn = () => setTimeout(pump, 0);
  let buf = '';
  sim.stdout.on('data', (chunk) => {
    buf += chunk.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line === 'NONE' || !line) continue;
      fifo.push(Uint8Array.from(line.match(/../g).map((h) => parseInt(h, 16))));
    }
    setTimeout(pump, 0);
  });
  d.onOut = (b) => sim.stdin.write(Buffer.from(b).toString('hex') + '\n');
  const sentReads = () => d.out.filter((o) => o.d[0] === 0x0B).map((o) => [o.d[2] | o.d[3] << 8, o.d[4] | o.d[5] << 8]);

  const t = await Usb.open(d);
  const c = new Client(t);
  const info = await c.info();
  check(info.paramCount === 110 && info.channels === 4 && info.uid === '0102030405060708', 'INFO over WebUSB');
  const vals = await c.getAll(info.paramCount);
  check(vals.length === 110 && vals[59] === 1 && vals[82] === 1, 'GET all over WebUSB');
  check(await c.set(59, 0) === 0 && (await c.getAll(info.paramCount))[59] === 0, 'drop_held over WebUSB');
  check(await c.set(21, 250) === 250, 'SET over WebUSB');
  let lv = null, hit = null;
  c.onLevels = (l) => { lv = l; };
  c.onHit = (h) => { hit = h; };
  await c.monitor(true);
  await new Promise((r) => setTimeout(r, 200));
  check(lv && lv.level.join() === '11,22,33,44' && hit && hit.ch === 3 && hit.flags === FLAGS.ACCEPTED, 'monitor stream over WebUSB');
  check(lv.pending === 2 && lv.keys === 0x801 && hit.output === 2 && hit.waitUs === 1234 && hit.key === 14, 'output monitor over WebUSB');
  await c.captureArm(250, 0x0F, FLAGS.ACCEPTED);
  const st = await c.captureStatus();
  check(st.state === CAP_STATE.DONE, 'recording done');
  const n = Math.ceil(st.size / st.chunk);
  const cap = await c.captureRead(st);
  const reads = sentReads();
  check(reads.length === 2 && reads[0][0] === 0 && reads[0][1] === n && reads[1][0] === 7 && reads[1][1] === 1,
        'recording read: one CAPTURE_READ, then the lost chunk again ' + JSON.stringify(reads));
  check(cap.frames === 2048 && cap.trigger && cap.trigger.ch === 1 && cap.pre === 250 && cap.x[1][0] === 2048, 'recording decoded over WebUSB');
  check(biggest > 1 && zlps > 0, `transfers carried up to ${biggest} messages, ${zlps} zero-length packets`);
  await t.close();
  sim.stdin.end();
}

(async () => {
  await unitTests();
  if (process.argv[2]) await simTest(process.argv[2]);
  else console.log('  (no simulator given: protocol part skipped)');
  await tick();
  check(unhandled === 0, `no unhandled promise rejections (${unhandled})`);
  console.log(`${checks} checks, ${fails} failed`);
  console.log('RESULT: ' + (fails ? 'FAIL' : 'PASS'));
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('ERROR ' + e.stack); process.exit(1); });
