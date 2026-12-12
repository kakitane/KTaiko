// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

// Drives web/settings/proto.js against the firmware's own protocol code (tests/proto_sim.c) to check that the
// settings page and the firmware agree on the wire format. Run: node tests/web_proto_test.js <proto_sim.exe> <fw version>
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const { Client, FLAGS, CAP_STATE, PROTO_VERSION, parseCapture, fwOlder } = require(path.join(__dirname, '..', '..', 'web', 'settings', 'proto.js'));

// expected firmware version: argv[3] (run_tests.sh passes the one from firmware/CMakeLists.txt)
const FW = process.argv[3];
const sim = spawn(process.argv[2], [], { stdio: ['pipe', 'pipe', 'inherit'] });
let onRep = null;
let buf = '';
sim.stdout.on('data', (chunk) => {
  buf += chunk.toString();
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line === 'NONE' || !line) continue;
    const d = new Uint8Array(64);
    for (let k = 0; k < 64; k++) d[k] = parseInt(line.substr(2 * k, 2), 16);
    if (onRep) onRep(d);
  }
});
const sent = [];   // every request, to see which CAPTURE_READs the client made
const transport = {
  send: (b) => { sent.push(Array.from(b.slice(0, 6))); sim.stdin.write(Buffer.from(b).toString('hex') + '\n'); },
  onReport: (cb) => { onRep = cb; },
};

let fails = 0, checks = 0;
function check(cond, msg) { checks++; if (!cond) { fails++; console.log('  FAIL ' + msg); } }

// fwOlder: the page tells the user when the board's firmware is older than the newest one (demo_params.js fw)
for (const [a, b, want] of [['1.1.0', '1.2.0', true], ['0.5.2', '1.0.0', true], ['1.2.0', '1.2.10', true],
  ['1.2.0', '1.2.0', false], ['1.10.0', '1.9.0', false], ['2.0.0', '1.9.9', false],
  ['', '1.2.0', false], [undefined, '1.2.0', false], ['1.1.0', undefined, false], ['1.1', '1.2.0', false]]) {
  check(typeof fwOlder === 'function' && fwOlder(a, b) === want, `fwOlder(${a}, ${b}) = ${want}`);
}

(async () => {
  const c = new Client(transport);
  const info = await c.info();
  check(info.fw === FW && info.paramCount === 58 && info.channels === 4 && info.boardRev === 1 && info.protoVersion === PROTO_VERSION && PROTO_VERSION === 3 && info.uid === '0102030405060708',
        'INFO decoded ' + JSON.stringify(info));
  const infos = [];
  for (let id = 0; id < info.paramCount; id++) infos.push(await c.paramInfo(id));
  check(infos[2].name === 'refractory_ms' && infos[2].min === 3 && infos[2].max === 200, 'PARAM_INFO refractory_ms');
  check(infos[28].name === 'key_l_rim' && infos[28].def === 0x07, 'PARAM_INFO key_l_rim default D');
  const vals = await c.getAll(info.paramCount);
  check(vals.length === 58 && vals.every((v, i) => v === infos[i].def), 'GET all = defaults');
  check(await c.set(21, 250) === 250, 'SET ch_threshold1 = 250');
  let refused = false;
  try { await c.set(21, 99999); } catch (e) { refused = /out of range/.test(e.message) && e.status === 2; }
  check(refused, 'SET out of range -> error with status 2');
  const negOk = await c.set(32, 255);   // Switch button "none"
  check(negOk === 255, 'SET sw button none');
  const vals2 = await c.getAll(info.paramCount);
  check(vals2[21] === 250 && vals2[32] === 255, 'values read back');
  await c.save();
  await c.defaults();
  const vals3 = await c.getAll(info.paramCount);
  check(vals3[21] === infos[21].def, 'DEFAULTS restored threshold');
  let lv = null, hit = null;
  c.onLevels = (l) => { lv = l; };
  c.onHit = (h) => { hit = h; };
  await c.monitor(true);
  await new Promise((r) => setTimeout(r, 200));
  check(lv && lv.tMs === 1234 && lv.level.join() === '11,22,33,44' && lv.sat === 5, 'LEVELS stream decoded ' + JSON.stringify(lv));
  check(lv && lv.base.join() === '2048,1990,2105,4095' && lv.monDropped === 3, 'LEVELS baselines and monitor drops');
  check(hit && hit.ch === 3 && hit.peak === 999 && hit.flags === FLAGS.ACCEPTED && hit.tUs === 5678, 'HIT stream decoded');
  // waveform recorder: the simulator records a CH1 hit (with crosstalk into CH0) right after the ARM
  let st = await c.captureStatus();
  check(st.state === CAP_STATE.IDLE && st.frames === 2048 && st.chunk === 60 && st.size > 16384, 'CAPTURE status ' + JSON.stringify(st));
  let refusedCap = false;
  try { await c.request(0x0B, [0, 0, 1, 0]); } catch (e) { refusedCap = /bad argument/.test(e.message); }
  check(refusedCap, 'CAPTURE_READ before a recording -> error');
  st = await c.captureArm(250, 0x0F, FLAGS.ACCEPTED);
  check(st.state === CAP_STATE.FILLING && st.pre === 250, 'CAPTURE arm ' + JSON.stringify(st));
  st = await c.captureStatus();
  check(st.state === CAP_STATE.DONE && !st.flags, 'CAPTURE done ' + JSON.stringify(st));
  let prog = 0;
  const cap = await c.captureRead(st, (done, total) => { prog = done === total ? total : prog; });
  check(prog === Math.ceil(st.size / st.chunk), 'CAPTURE_READ progress reaches every chunk');
  // the simulator loses chunk 7 the first time: the client asks again for just that chunk
  const reads = sent.filter((r) => r[0] === 0x0B).slice(1).map((r) => [r[2] | r[3] << 8, r[4] | r[5] << 8]);
  check(reads.length === 2 && reads[0][0] === 0 && reads[0][1] === Math.ceil(st.size / st.chunk) && reads[1][0] === 7 && reads[1][1] === 1,
        'one CAPTURE_READ for everything, then one for the lost chunk ' + JSON.stringify(reads));
  check(cap.frames === 2048 && cap.frameUs === 64 && cap.traceDiv === 16 && cap.pre === 250 && !cap.broken, 'recording header');
  check(cap.trigger && cap.trigger.ch === 1 && cap.trigger.flags === FLAGS.ACCEPTED && cap.trigIndex >= 250 && cap.trigIndex < 266,
        'recording trigger ' + JSON.stringify(cap.trigger) + ' at ' + cap.trigIndex);
  check(cap.gain.join() === '100,100,100,100' && cap.threshold[1] === infos[21].def && cap.role.join() === '0,1,2,3', 'recording settings');
  check(cap.events.some((e) => e.ch === 1 && e.flags === FLAGS.ACCEPTED && e.index === cap.trigIndex), 'recording events ' + JSON.stringify(cap.events));
  const peakAt = (c0) => { let m = 0, at = 0; cap.x[c0].forEach((v, j) => { if (Math.abs(v - 2048) > m) { m = Math.abs(v - 2048); at = j; } }); return [m, at]; };
  const [m1, a1] = peakAt(1), [m0] = peakAt(0), [m2] = peakAt(2);
  check(m1 > 800 && m1 <= 900 && a1 > cap.trigIndex && a1 < cap.trigIndex + 20 && m0 > 200 && m0 < 300 && m2 === 0,
        `recording samples: CH1 peak ${m1} at ${a1}, CH0 ${m0}, CH2 ${m2}`);
  check(cap.x[1][0] === 2048 && cap.base[1][0] === 2048 && cap.thr[1][0] === infos[21].def && cap.thr[1][Math.floor(cap.trigIndex / 16) + 3] > 300 &&
        (cap.refr[Math.floor(cap.trigIndex / 16) + 3] & 2), 'recording trace: baseline, threshold raised, refractory');
  st = await c.captureCancel();
  check(st.state === CAP_STATE.IDLE, 'CAPTURE cancel');
  // AbortSignal cancels captureRead immediately without affecting device state
  const ac = new AbortController();
  ac.abort();
  const abCap = await c.captureRead({ size: 600, chunk: 60 }, null, ac.signal);
  check(abCap === null, 'captureRead returns null immediately when already aborted');
  // parseCapture rejects malformed headers (zero traceDiv)
  let badHdr = false;
  try { const z = new Uint8Array(64); z[0] = 1; z[2] = 16; parseCapture(z); } catch (e) { badHdr = /invalid header/.test(e.message); }
  check(badHdr, 'parseCapture rejects div=0 header');
  let bad = false;
  try { await c.request(0x55); } catch (e) { bad = /unknown command/.test(e.message) && e.status === 1; }
  check(bad, 'unknown command -> error with status 1');
  console.log(`${checks} checks, ${fails} failed`);
  console.log('RESULT: ' + (fails ? 'FAIL' : 'PASS'));
  sim.stdin.end();
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('ERROR ' + e.message); process.exit(1); });
