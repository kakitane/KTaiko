// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

// Unit tests for web/settings/simple.js.
'use strict';
const assert = require('node:assert/strict');
const Simple = require('../../web/settings/simple.js');

function memStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    dump: () => Object.fromEntries(m.entries()),
  };
}

function throwingStorage() {
  return {
    getItem: () => { throw new Error('blocked'); },
    setItem: () => { throw new Error('blocked'); },
  };
}

function makeParams(defs) {
  const byName = {};
  const values = [];
  defs.forEach(([name, min, max, def], id) => {
    byName[name] = { id, name, min, max, def };
    values[id] = def;
  });
  return { param: (name) => byName[name], byName, values };
}

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
}

test('loadUiMode defaults to simple', () => {
  assert.equal(Simple.loadUiMode(memStorage(), ''), 'simple');
  assert.equal(Simple.loadUiMode(memStorage(), '?demo'), 'simple');
  assert.equal(Simple.loadUiMode(null, ''), 'simple');
});

test('loadUiMode respects stored values and rejects invalid ones', () => {
  assert.equal(Simple.loadUiMode(memStorage({ [Simple.STORAGE_KEY]: 'detail' }), ''), 'detail');
  assert.equal(Simple.loadUiMode(memStorage({ [Simple.STORAGE_KEY]: 'simple' }), ''), 'simple');
  assert.equal(Simple.loadUiMode(memStorage({ [Simple.STORAGE_KEY]: 'bogus' }), ''), 'simple');
});

test('loadUiMode opens in detail with ?dev without overwriting storage', () => {
  const st = memStorage({ [Simple.STORAGE_KEY]: 'simple' });
  assert.equal(Simple.loadUiMode(st, '?dev'), 'detail');
  assert.equal(Simple.loadUiMode(st, '?demo&dev=1'), 'detail');
  assert.deepEqual(st.dump(), { [Simple.STORAGE_KEY]: 'simple' });
});

test('loadUiMode and saveUiMode handle throwing storage', () => {
  assert.equal(Simple.loadUiMode(throwingStorage(), ''), 'simple');
  assert.equal(Simple.saveUiMode(throwingStorage(), 'detail'), false);
  assert.equal(Simple.saveUiMode(null, 'detail'), false);
});

test('saveUiMode persists valid modes and rejects invalid modes', () => {
  const st = memStorage();
  assert.equal(Simple.saveUiMode(st, 'detail'), true);
  assert.equal(st.getItem(Simple.STORAGE_KEY), 'detail');
  assert.equal(Simple.saveUiMode(st, 'simple'), true);
  assert.equal(st.getItem(Simple.STORAGE_KEY), 'simple');
  assert.equal(Simple.saveUiMode(st, 'invalid'), false);
  assert.equal(st.getItem(Simple.STORAGE_KEY), 'simple');
});

test('xtalkKeys and xtalkSummary for per-side FW 1.1.0+ (mixed)', () => {
  const env = makeParams([
    ['face_to_rim_l_pct', 0, 100, 30],
    ['rim_to_face_l_pct', 0, 100, 30],
    ['face_to_rim_r_pct', 0, 100, 30],
    ['rim_to_face_r_pct', 0, 100, 30],
    ['xtalk_l2r_pct', 0, 100, 50],
    ['xtalk_r2l_pct', 0, 100, 45],
    ['cross_mask_pct', 0, 100, 25],
  ]);
  assert.equal(Simple.xtalkKeys(env.param).length, 6);
  const s = Simple.xtalkSummary(env.param, env.values);
  assert.deepEqual(s, {
    keys: [
      'face_to_rim_l_pct',
      'rim_to_face_l_pct',
      'face_to_rim_r_pct',
      'rim_to_face_r_pct',
      'xtalk_l2r_pct',
      'xtalk_r2l_pct',
    ],
    lo: 0,
    hi: 100,
    min: 30,
    max: 50,
    value: 50,
    mixed: true,
  });
});

test('xtalkSummary for legacy 4-key FW (uniform)', () => {
  const env = makeParams([
    ['face_to_rim_pct', 0, 100, 40],
    ['rim_to_face_pct', 0, 100, 40],
    ['xtalk_l2r_pct', 0, 100, 40],
    ['xtalk_r2l_pct', 0, 100, 40],
  ]);
  assert.equal(Simple.xtalkKeys(env.param).length, 4);
  const s = Simple.xtalkSummary(env.param, env.values);
  assert.equal(s.mixed, false);
  assert.equal(s.value, 40);
});

test('xtalkSummary returns null when no crosstalk params exist', () => {
  const env = makeParams([['refractory_ms', 3, 200, 10]]);
  assert.equal(Simple.xtalkSummary(env.param, env.values), null);
  assert.equal(Simple.xtalkWrites(30, env.param, env.values), null);
});

test('xtalkWrites lowers cross_mask_pct only when value < cross_mask_pct', () => {
  const env = makeParams([
    ['face_to_rim_l_pct', 0, 100, 30],
    ['rim_to_face_l_pct', 0, 100, 30],
    ['face_to_rim_r_pct', 0, 100, 30],
    ['rim_to_face_r_pct', 0, 100, 30],
    ['xtalk_l2r_pct', 0, 100, 50],
    ['xtalk_r2l_pct', 0, 100, 45],
    ['cross_mask_pct', 0, 100, 25],
  ]);
  assert.deepEqual(Simple.xtalkWrites(15, env.param, env.values), [
    ['face_to_rim_l_pct', 15],
    ['rim_to_face_l_pct', 15],
    ['face_to_rim_r_pct', 15],
    ['rim_to_face_r_pct', 15],
    ['xtalk_l2r_pct', 15],
    ['xtalk_r2l_pct', 15],
    ['cross_mask_pct', 15],
  ]);
  assert.deepEqual(Simple.xtalkWrites(60, env.param, env.values), [
    ['face_to_rim_l_pct', 60],
    ['rim_to_face_l_pct', 60],
    ['face_to_rim_r_pct', 60],
    ['rim_to_face_r_pct', 60],
    ['xtalk_l2r_pct', 60],
    ['xtalk_r2l_pct', 60],
  ]);
  assert.deepEqual(Simple.xtalkWrites(25, env.param, env.values), [
    ['face_to_rim_l_pct', 25],
    ['rim_to_face_l_pct', 25],
    ['face_to_rim_r_pct', 25],
    ['rim_to_face_r_pct', 25],
    ['xtalk_l2r_pct', 25],
    ['xtalk_r2l_pct', 25],
  ]);
});

test('xtalkWrites clamps cross_mask_pct to its own minimum and rejects bad values', () => {
  const env = makeParams([
    ['face_to_rim_pct', 0, 100, 30],
    ['rim_to_face_pct', 0, 100, 30],
    ['xtalk_l2r_pct', 0, 100, 50],
    ['xtalk_r2l_pct', 0, 100, 45],
    ['cross_mask_pct', 10, 100, 25],
  ]);
  assert.deepEqual(Simple.xtalkWrites(5, env.param, env.values), [
    ['face_to_rim_pct', 5],
    ['rim_to_face_pct', 5],
    ['xtalk_l2r_pct', 5],
    ['xtalk_r2l_pct', 5],
    ['cross_mask_pct', 10],
  ]);
  assert.equal(Simple.xtalkWrites(-1, env.param, env.values), null);
  assert.equal(Simple.xtalkWrites(101, env.param, env.values), null);
  assert.equal(Simple.xtalkWrites(20.5, env.param, env.values), null);
  assert.equal(Simple.xtalkWrites(NaN, env.param, env.values), null);
});

console.log(`${passed} / ${passed} passed`);
