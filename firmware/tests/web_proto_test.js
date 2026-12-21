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
  check(info.chipRev === 2, 'chip revision from INFO');
  check(info.fw === FW && info.paramCount === 110 && info.channels === 4 && info.boardRev === 2 && info.protoVersion === PROTO_VERSION && PROTO_VERSION === 3 && info.uid === '0102030405060708',
        'INFO decoded ' + JSON.stringify(info));
  const infos = [];
  for (let id = 0; id < info.paramCount; id++) infos.push(await c.paramInfo(id));
  check(infos[2].name === 'refractory_ms' && infos[2].min === 3 && infos[2].max === 200, 'PARAM_INFO refractory_ms');
  check(infos[28].name === 'key_l_rim' && infos[28].def === 0x07, 'PARAM_INFO key_l_rim default D');
  check(infos[58].name === 'sw_type' && infos[58].min === 0 && infos[58].max === 1 && infos[58].def === 0, 'PARAM_INFO sw_type');
  check(infos[48].name === 'early_decide' && infos[48].min === 0 && infos[48].max === 1 && infos[48].def === 0, 'PARAM_INFO early_decide');
  check(infos[59].name === 'drop_held' && infos[59].min === 0 && infos[59].max === 1 && infos[59].def === 1, 'PARAM_INFO drop_held');
  check(infos[84].name === 'face_lock_ms' && infos[84].min === 0 && infos[84].max === 50 && infos[84].def === 0, 'PARAM_INFO face_lock_ms');
  check(infos[85].name === 'rim_lock_ms' && infos[85].min === 0 && infos[85].max === 50 && infos[85].def === 0, 'PARAM_INFO rim_lock_ms');
  check(infos[86].name === 'aux_mod1' && infos[109].name === 'aux_mask12', 'macro IDs appended');
  const vals = await c.getAll(info.paramCount);
  check(vals.length === 110 && vals.every((v, i) => v === infos[i].def), 'GET all = defaults');
  check(infos[60].name === 'aux_key1' && infos[83].name === 'aux_sw12' && vals[60] === 75 && vals[83] === 0,
        'physical keys follow the existing parameters');
  check(await c.set(84, 15) === 15 && await c.set(85, 10) === 10, 'SET same-kind lock durations');
  for (const [id, v] of [[84, -1], [84, 51], [85, 51]]) {
    let badLock = false;
    try { await c.set(id, v); } catch (e) { badLock = e.status === 2; }
    check(badLock, 'SET same-kind lock out of range ' + id + '/' + v);
  }
  check(await c.set(84, 0) === 0 && await c.set(85, 0) === 0, 'reset same-kind lock durations');
  check(await c.set(60, 0) === 0 && await c.set(83, 255) === 255, 'disable first keyboard and last Switch key');
  for (const [id, v] of [[60, 3], [71, 232], [72, 14], [83, 20], [86, 256], [98, 0x4000], [109, 0x100000]]) {
    let bad = false;
    try { await c.set(id, v); } catch (e) { bad = e.status === 2; }
    check(bad, 'invalid mapping rejected ' + id + '/' + v);
  }
  check(await c.set(58, 1) === 1, 'SET sw_type = 1 (tatacon)');
  let badSwType = false;
  try { await c.set(58, 2); } catch (e) { badSwType = /out of range/.test(e.message) && e.status === 2; }
  check(badSwType, 'SET sw_type out of range -> error with status 2');
  check(await c.set(59, 0) === 0, 'SET drop_held = 0');
  let badDrop = false;
  try { await c.set(59, 2); } catch (e) { badDrop = e.status === 2; }
  check(badDrop && (await c.getAll(info.paramCount))[59] === 0, 'drop_held outside 0..1 rejected without changing the value');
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
  check(vals3[59] === 1, 'DEFAULTS restores skip mode');
  let lv = null, hit = null;
  c.onLevels = (l) => { lv = l; };
  c.onHit = (h) => { hit = h; };
  await c.monitor(true);
  await new Promise((r) => setTimeout(r, 200));
  check(lv && lv.tMs === 1234 && lv.level.join() === '11,22,33,44' && lv.sat === 5, 'LEVELS stream decoded ' + JSON.stringify(lv));
  check(lv && lv.base.join() === '2048,1990,2105,4095' && lv.monDropped === 3, 'LEVELS baselines and monitor drops');
  check(hit && hit.ch === 3 && hit.peak === 999 && hit.flags === FLAGS.ACCEPTED && hit.tUs === 5678, 'HIT stream decoded');
  check(lv.pending === 2 && lv.keys === 0x801 && hit.output === 2 && hit.key === 14 && hit.waitUs === 1234 && hit.ageUs === 1500, 'output timing, physical keys and backlog');
  const legacy = new Uint8Array(64);
  legacy[0] = 0xC1; legacy[8] = FLAGS.ACCEPTED;
  c._rx(legacy);
  check(hit.output === 0 && !hit.key && !hit.waitUs && !hit.ageUs, 'legacy HIT has no keyboard result');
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
  // DET_REJ_LOCK (0x08) is accepted in CAPTURE flagmask, and AbortSignal cancels captureRead immediately
  st = await c.captureArm(100, 0x0F, FLAGS.REJ_XTALK | FLAGS.REJ_LOCK);
  check(st.state === CAP_STATE.FILLING && st.pre === 100, 'CAPTURE arm accepts DET_REJ_LOCK (0x08)');
  const ac = new AbortController();
  ac.abort();
  const abCap = await c.captureRead({ size: 600, chunk: 60 }, null, ac.signal);
  check(abCap === null, 'captureRead returns null immediately when already aborted');
  st = await c.captureCancel();
  check(st.state === CAP_STATE.IDLE, 'CAPTURE cancel after lock arm');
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
