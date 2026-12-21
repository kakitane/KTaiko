// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

const assert = require('node:assert/strict');
const Play = require('../../web/settings/play');
const { FLAGS, OUTPUT } = require('../../web/settings/proto');
const p = new Play([7, 9, 13, 14]);
assert.equal(p.key(9, true, 1), undefined);
assert.equal(p.start, null);
for (let i = 0; i < 4000; i++) {
  p.key(p.keys[i % 4], false, 100 + i * 10);
  assert.equal(p.unlocksModes, i + 1 >= 1000);
}
assert.equal(p.start, 100);
assert.equal(p.best, 100);
assert.equal(p.rate(41000), 9);
assert.equal(p.rate(41090), 0);
assert.deepEqual(p.counts, [1000, 1000, 1000, 1000]);
p.hit({ flags: FLAGS.ACCEPTED, output: OUTPUT.HELD }, FLAGS, OUTPUT);
p.hit({ flags: FLAGS.REJ_LOCK }, FLAGS, OUTPUT);
assert.deepEqual([p.accepted, p.discarded, p.rejected, p.total], [1, 1, 1, 4000]);
const dup = new Play([7, 7, 13, 14]);
assert.equal(dup.key(7, false, 10), -1);
assert.equal(dup.total, 1);
assert.equal(dup.counts[0], 0);

// The test-play samples must work offline and keep the same duration and format.
const fs = require('node:fs');
const vm = require('node:vm');
const page = {};
vm.runInNewContext(fs.readFileSync(require.resolve('../../web/settings/hit_sounds.js'), 'utf8'), { window: page });
for (const [key, ms] of [['don', 320], ['ka', 170]]) {
  const wav = Buffer.from(page.KTAIKO_HIT_SOUNDS[key], 'base64');
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(24), 44100);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), 44100 * ms / 1000 * 2);
  assert.equal(wav.length, wav.readUInt32LE(40) + 44);
  assert(wav.subarray(44).some(b => b !== 0));
}
