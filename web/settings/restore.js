// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

'use strict';

function sameSettings(a, b) {
  return a.length === b.length && a.every((n, i) => n === b[i]);
}

// A lost SET response can leave RAM ahead of the page. Always compare with the board.
async function restoreSettings(owner, snapshot) {
  const before = await owner.getAll(snapshot.length);
  for (let i = 0; i < snapshot.length; i++) {
    if (before[i] !== snapshot[i]) await owner.set(i, snapshot[i]);
  }
  const after = await owner.getAll(snapshot.length);
  if (!sameSettings(after, snapshot)) throw new Error('設定の復元を確認できませんでした');
  return after;
}

// Translate names first and validate the entire restore before sending any SET.
// Never change the boot mode or replace settings introduced by the new firmware.
function updateTarget(current, fields, params, adaptNames) {
  const names = new Map(fields.map(p => [p.name, p]));
  const adapted = adaptNames(params, name => names.has(name)).params;
  const target = current.slice();
  for (const [name, value] of Object.entries(adapted)) {
    // Preset imports clear missing chord fields. Firmware upgrades keep new fields intact.
    if (name === 'mode' || (/^aux_(mod|mask)\d+$/.test(name) && !Object.hasOwn(params, name))) continue;
    const p = names.get(name);
    if (!p || !Number.isInteger(value) || value < p.min || value > p.max)
      throw new Error(`この設定を復元できません（${name}）`);
    target[p.id] = value;
  }
  return target;
}

// A failed SAVE can leave the desired values in RAM only. An explicit retry
// must still persist them. Firmware verifies the flash record before replying.
async function saveUpdateSettings(owner, current, target, job, active) {
  const check = () => { if (!active()) throw new Error('接続が変わりました'); };
  check();
  if (!job.needsSave && sameSettings(current, target)) return false;
  const before = await owner.getAll(current.length);
  check();
  if (!sameSettings(before, current)) throw new Error('本体の設定が変わりました');
  for (let i = 0; i < target.length; i++) {
    if (target[i] === current[i]) continue;
    job.needsSave = true;
    const accepted = await owner.set(i, target[i]);
    check();
    if (accepted !== target[i]) throw new Error('本体が設定を受け付けませんでした');
  }
  const verified = await owner.getAll(target.length);
  check();
  if (!sameSettings(verified, target)) throw new Error('復元した設定が一致しません');
  await owner.save();
  check();
  return true;
}

if (typeof module !== 'undefined') module.exports = { sameSettings, restoreSettings, updateTarget, saveUpdateSettings };
