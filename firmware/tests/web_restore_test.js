// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

const assert = require('node:assert/strict');
const { adaptNames } = require('../../web/settings/presets');
const { restoreSettings, updateTarget, saveUpdateSettings } = require('../../web/settings/restore');
(async () => {
  const snapshot = [0, 5, 6, 7];
  const ram = [1, 5, 3, 7], writes = [];
  const owner = {
    getAll: async () => ram.slice(),
    set: async (id, v) => { writes.push(id); ram[id] = v; }
  };
  assert.deepEqual(await restoreSettings(owner, snapshot), snapshot);
  assert.deepEqual(writes, [0, 2]);
  ram[1] = 1;
  await assert.rejects(restoreSettings({ ...owner, set: async () => {} }, snapshot), /確認/);
  await assert.rejects(restoreSettings({ ...owner, set: async () => { throw new Error('offline'); } }, snapshot), /offline/);
  assert.deepEqual(await restoreSettings(owner, snapshot), snapshot);
  console.log('RAM restore PASS');

  // New fields, mode and unrelated values survive an upgrade. A legacy ratio
  // becomes two per-side settings. Validation must finish before the first SET.
  const fields = ['mode', 'face_to_rim_l_pct', 'face_to_rim_r_pct', 'aux_key1', 'aux_mod1', 'new']
    .map((name, id) => ({ id, name, min: 0, max: 100 }));
  const initial = [0, 20, 30, 5, 2, 17];
  const params = { mode: 1, face_to_rim_pct: 30, aux_key1: 9 };
  const target = updateTarget(initial, fields, params, adaptNames);
  assert.deepEqual(target, [0, 30, 30, 9, 2, 17]);
  assert.throws(() => updateTarget(initial, fields, { ...params, missing: 1 }, adaptNames), /missing/);
  assert.throws(() => updateTarget(initial, fields, { ...params, aux_key1: 101 }, adaptNames), /aux_key1/);
  let state = initial.slice(), saves = 0;
  const board = {
    getAll: async () => state.slice(),
    set: async (id, v) => { writes.push(id); return state[id] = v; },
    save: async () => { saves++; }
  };
  const run = (device, job = {}, active = () => true) =>
    saveUpdateSettings(device, state.slice(), target, job, active);
  writes.length = 0;
  assert.equal(await run(board), true);
  assert.deepEqual(writes, [1, 3]);
  assert.equal(saves, 1);
  assert.equal(await run(board), false);
  assert.deepEqual(writes, [1, 3]);
  assert.equal(saves, 1);

  state = initial.slice();
  saves = 0;
  await assert.rejects(run({ ...board, set: async (id, v) => v }), /一致/);
  await assert.rejects(run({ ...board, set: async () => 0 }), /受け付け/);
  await assert.rejects(run({ ...board, getAll: async () => target }), /変わり/);
  let active = true;
  await assert.rejects(run({ ...board, set: async (id, v) => {
    active = false; return board.set(id, v);
  } }, {}, () => active), /接続/);
  assert.equal(saves, 0);
  assert.equal(state[3], initial[3]);

  // Retrying a failed SAVE persists RAM even if no SET is needed anymore.
  const job = {};
  await assert.rejects(run({ ...board, save: async () => { throw new Error('offline'); } }, job), /offline/);
  assert.deepEqual(state, target);
  writes.length = 0;
  assert.equal(await run(board, job), true);
  assert.deepEqual(writes, []);
  assert.equal(saves, 1);
  console.log('Firmware settings restore PASS');
})().catch(e => { console.error(e); process.exitCode = 1; });
