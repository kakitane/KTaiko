// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

// Exercise the generated demo and real-wave asset through the same protocol client as the settings page.
'use strict';
const assert = require('node:assert/strict');
const proto = require('../../web/settings/proto.js');
global.window = { KTaikoProto: proto };
require('../../web/settings/demo_params.js');
require('../../web/settings/demo_waves.js');
require('../../web/settings/demo_detector.js');
const calib = require('../../web/settings/calib.js');
require('../../web/settings/demo.js');

function decodeInt16B64(b64) {
  const buf = Buffer.from(b64, 'base64');
  const out = new Int16Array(buf.byteLength >> 1);
  for (let i = 0; i < out.length; i++) out[i] = buf.readInt16LE(i * 2);
  return out;
}

function testDetector(table, waves) {
  const defaults = Object.fromEntries(table.params.map((p) => [p.name, p.def]));
  const { ACCEPTED, REJ_LOCK, REJ_XTALK } = proto.FLAGS;
  function replay(data, settings = {}) {
    const detector = window.KTaikoDemoDetector([2048, 2048, 2048, 2048]);
    detector.configure({ ...defaults, ...settings });
    const events = [];
    for (let i = 0; i < data.length; i += 4) {
      const result = detector.sample(Array.from(data.slice(i, i + 4), (v) => 2048 + v));
      if (result) events.push(...result);
    }
    return events;
  }
  for (const rec of waves.records) {
    const events = replay(decodeInt16B64(rec.b64));
    assert.deepEqual(events.filter((e) => e.flags === ACCEPTED).map((e) => e.ch).sort(),
      rec.hits.map(([c]) => c).sort(), rec.name);
  }

  // Two isolated impulses in one window, then a later hit on the first channel.
  const data = new Int16Array(4 * 320);
  data[4] = 200;
  data[9] = 100;
  data[4 * 250] = 300;
  const flags = (settings) => replay(data, settings).map((e) => e.flags);
  assert.deepEqual(flags({}), [ACCEPTED, REJ_LOCK, ACCEPTED]);
  assert.deepEqual(flags({ refractory_ms: 30 }), [ACCEPTED, REJ_LOCK]);
  assert.deepEqual(flags({ ch_gain1: 50 }), [ACCEPTED, ACCEPTED]);
  assert.deepEqual(flags({ face_rim_lock_ms: 0 }), [ACCEPTED, ACCEPTED, ACCEPTED]);
  assert.deepEqual(flags({ face_rim_lock_ms: 0, rim_to_face_l_pct: 60 }), [ACCEPTED, REJ_XTALK, ACCEPTED]);
  assert.deepEqual(flags({ ch_role1: 3, rim_lock_ms: 20 }), [ACCEPTED, REJ_LOCK, ACCEPTED]);
  assert.deepEqual(flags({ ch_role0: 2, face_lock_ms: 20 }), [ACCEPTED, REJ_LOCK, ACCEPTED]);
  assert.equal(replay(data, { early_decide: 1 })[0].delayFrames, 3);
}

async function testDemo() {
  const waves = window.KTAIKO_DEMO_WAVES;
  assert.ok(waves && waves.noise && waves.records.length === 13);
  const soloZones = new Set(waves.records.filter((r) => r.kind === 'solo').map((r) => r.hits[0][0]));
  assert.deepEqual([...soloZones].sort(), [0, 1, 2, 3]);
  assert.ok(waves.records.some((r) => r.name === 'big_face'));

  const table = window.KTAIKO_DEMO;
  testDetector(table, waves);
  const transport = window.KTaikoDemo.makeDemoTransport(table, 20);
  const client = new proto.Client(transport);
  async function readRecording() {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const st = await client.captureStatus();
      if (st.state === proto.CAP_STATE.DONE) return client.captureRead(st);
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.fail('Demo recording did not finish');
  }
  let timeout;
  try {
    const info = await client.info();
    assert.equal(info.boardRev, 3);
    assert.equal(info.paramCount, table.params.length);
    const initial = await client.getAll(info.paramCount);
    for (let c = 0; c < 4; c++) {
      const { id } = table.params.find((p) => p.name === 'ch_threshold' + c);
      assert.equal((await client.paramInfo(id)).def, 77);
      assert.equal(initial[id], 77);
      await client.set(id, 175);
    }
    await client.defaults();
    assert.deepEqual(await client.getAll(info.paramCount), initial);
    for (let i = 1; i <= 12; i++) {
      for (const prefix of ['aux_key', 'aux_sw', 'aux_mod', 'aux_mask']) {
        const { id } = table.params.find((p) => p.name === prefix + i);
        assert.equal((await client.paramInfo(id)).name, prefix + i);
      }
    }

    // Quiet baseline check
    transport.setFocus('quiet');
    await client.monitor(true);
    const { base } = await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('Demo monitor timeout')), 1500);
      client.onLevels = resolve;
    });
    clearTimeout(timeout);
    assert.ok(base.every((v) => v >= 1820 && v <= 2220));

    // A labelled weak hit remains visible in LEVELS but cannot trigger either consumer.
    const hits = [];
    client.onHit = (h) => hits.push(h);
    await client.set(21, 4000);
    transport.setFocus(1, true);
    await client.captureArm(250, 2, proto.FLAGS.ACCEPTED);
    await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('Missing weak waveform')), 2000);
      client.onLevels = (l) => { if (l.level[1] > 80) resolve(); };
    });
    clearTimeout(timeout);
    assert.equal((await client.captureStatus()).state, proto.CAP_STATE.WAITING);
    assert.deepEqual(hits, []);
    // Lower the threshold without re-arming. The next weak hit must trigger both.
    await client.set(21, 77);
    const resumed = await readRecording();
    assert.equal(resumed.threshold[1], 77);
    assert.equal(resumed.trigger.ch, 1);
    assert.ok(hits.some((h) => h.ch === 1 && h.peak === resumed.trigger.peak && h.flags === proto.FLAGS.ACCEPTED));
    await client.captureCancel();
    assert.equal((await client.captureStatus()).state, proto.CAP_STATE.IDLE);
    await client.defaults();

    // Real-wave monitor LEVELS + HIT check
    let sawPeak = false;
    let sawHit = false;
    transport.setFocus(1, false);
    await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('Demo hit timeout')), 2000);
      client.onLevels = (l) => {
        if (Math.max(...l.level) > 100) sawPeak = true;
        if (sawPeak && sawHit) resolve();
      };
      client.onHit = (h) => {
        if (h.flags & proto.FLAGS.ACCEPTED) sawHit = true;
        if (sawPeak && sawHit) resolve();
      };
    });
    clearTimeout(timeout);
    await client.monitor(false);
    client.onLevels = null;
    client.onHit = null;

    // CH0's recorded rim hit crosses CH1's lowered threshold in the same window.
    // Use its actual lock rejection to test the rejected-only trigger.
    await client.set(21, 20);
    transport.setFocus(0, false);
    for (const [flags, wantTrig] of [[1, true], [10, true], [0, false]]) {
      const chmask = flags === 10 ? 2 : 1;
      hits.length = 0;
      client.onHit = (h) => hits.push(h);
      if (flags === 10) await client.monitor(true);
      if (!flags) transport.setFocus('quiet');
      await client.captureArm(250, chmask, flags);
      const cap = await readRecording();
      assert.equal(cap.frames, 2048);
      if (wantTrig) {
        assert.ok(cap.trigger, `capture flags=${flags} missing trigger`);
        assert.ok((cap.trigger.flags & flags) !== 0, `capture flags=${flags} trigger mismatch ${cap.trigger.flags}`);
        assert.equal(1 << cap.trigger.ch, chmask);
        assert.ok(cap.trigIndex >= 250 && cap.trigIndex < 250 + cap.traceDiv);
        const event = cap.events.find((e) => e.ch === cap.trigger.ch && e.index === cap.trigIndex);
        assert.equal(event.flags, cap.trigger.flags);
        assert.equal(event.delayFrames * cap.frameUs, cap.trigger.delayUs);
        assert.equal(event.peak, cap.trigger.peak);
        assert.ok(cap.refr.some((mask) => mask & 1));
        assert.ok(cap.thr[0].some((v) => v > cap.threshold[0]));
        if (flags === 10) {
          assert.equal(event.flags, proto.FLAGS.REJ_LOCK);
          assert.ok(hits.some((h) => h.ch === event.ch && h.flags === event.flags &&
            h.peak === event.peak && h.delayUs === cap.trigger.delayUs && h.output === proto.OUTPUT.NONE));
          await client.monitor(false);
        }
        let maxDev = 0;
        for (let c = 0; c < 4; c++) {
          for (let j = 0; j < cap.frames; j++) maxDev = Math.max(maxDev, Math.abs(cap.x[c][j] - cap.base[c][0]));
        }
        assert.ok(maxDev > 50, `capture flags=${flags} amplitude too small: ${maxDev}`);
      } else {
        assert.equal(cap.trigger, null);
      }
      await client.captureCancel();
    }

    // Verify auto-calibration compute() passes on the real recorded wave set
    const { detectHits, compute } = calib;
    const nd = decodeInt16B64(waves.noise.b64);
    const noise = [0, 0, 0, 0];
    for (let j = 0; j < waves.noise.n; j++) {
      for (let c = 0; c < 4; c++) noise[c] = Math.max(noise[c], Math.abs(nd[j * 4 + c]));
    }
    const toFrames = (rec, scale) => {
      const d = decodeInt16B64(rec.b64);
      const out = [];
      for (let j = 0; j < rec.n; j += 156) {
        const end = Math.min(rec.n, j + 156);
        const f = [0, 0, 0, 0];
        for (let k = j; k < end; k++) {
          for (let c = 0; c < 4; c++) f[c] = Math.max(f[c], Math.round(Math.abs(d[k * 4 + c]) * scale));
        }
        out.push(f);
      }
      return out;
    };
    const solo = [[], [], [], []];
    let bigFace = null;
    for (const rec of waves.records) {
      if (rec.kind === 'solo') solo[rec.hits[0][0]].push(rec);
      else if (rec.name === 'big_face') bigFace = rec;
    }
    const weak = [0, 1, 2, 3].map((z) => {
      const frames = [];
      for (let i = 0; i < 5; i++) frames.push([0, 0, 0, 0], [0, 0, 0, 0], ...toFrames(solo[z][i % solo[z].length], 0.28), ...Array.from({ length: 16 }, () => [0, 0, 0, 0]));
      return detectHits(frames, 15, 15).slice(0, 5);
    });
    const normal = [0, 1, 2, 3].map((z) => {
      const frames = [];
      for (let i = 0; i < 8; i++) frames.push([0, 0, 0, 0], [0, 0, 0, 0], ...toFrames(solo[z][i % solo[z].length], 1.0), ...Array.from({ length: 16 }, () => [0, 0, 0, 0]));
      return detectHits(frames, 40, 15).slice(0, 8);
    });
    const pairFrames = [];
    for (let i = 0; i < 5; i++) pairFrames.push([0, 0, 0, 0], [0, 0, 0, 0], ...toFrames(bigFace, 1.0), ...Array.from({ length: 16 }, () => [0, 0, 0, 0]));
    const pairs = detectHits(pairFrames, 40, 15, null, true).slice(0, 5);
    const res = compute(noise, weak, normal, { gain: [100, 100, 100, 100], defThreshold: [77, 77, 77, 77], dynTauMs: 40, crossMaskPct: 25 }, [[], []], true, true, pairs);
    assert.equal(res.ok, true, 'calib failed on real waves: ' + (res.errors || []).join('; '));

    console.log('rev 1.0 demo: PASS');
  } finally {
    clearTimeout(timeout);
    transport.close();
  }
}

testDemo().catch((err) => { console.error(err); process.exitCode = 1; });
