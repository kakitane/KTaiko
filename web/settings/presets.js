// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

// KTaiko presets: named sets of every setting but the mode, kept in this browser (pure functions; used by app.js,
// tested by firmware/tests/web_presets_test.js). The storage (localStorage) is passed in; it may be missing or
// throw (private windows, blocked site data), so nothing here throws because of it.
(function (root) {
  'use strict';
  const KEY = 'ktaiko-presets';
  const FORMAT = 'ktaiko-presets';
  const MAX_NAME = 20;   // characters, not UTF-16 units
  const isObj = (o) => o !== null && typeof o === 'object' && !Array.isArray(o);

  function normalizeName(s) {
    if (typeof s !== 'string') return null;
    const t = s.trim();
    const n = [...t].length;
    return n >= 1 && n <= MAX_NAME ? t : null;
  }

  // [{name, saved, params}]; anything unreadable is left out
  function load(storage) {
    let data;
    try { data = JSON.parse(storage.getItem(KEY)); } catch (e) { return []; }
    if (!isObj(data) || data.format !== FORMAT || !Array.isArray(data.presets)) return [];
    return data.presets.filter((p) => isObj(p) && normalizeName(p.name) === p.name && isObj(p.params));
  }

  function save(storage, list) {
    try {
      storage.setItem(KEY, JSON.stringify({ format: FORMAT, version: 1, presets: list }));
      return true;
    } catch (e) { return false; }
  }

  const find = (list, name) => list.find((p) => p.name === name);

  // a new list: a preset of the same name is replaced where it is, a new one goes to the end
  function upsert(list, name, params) {
    const entry = { name, saved: new Date().toISOString(), params: { ...params } };
    const i = list.findIndex((p) => p.name === name);
    return i < 0 ? [...list, entry] : list.map((p, k) => (k === i ? entry : p));
  }

  const remove = (list, name) => list.filter((p) => p.name !== name);

  // every setting but the mode, by name (the same shape as the settings file)
  function paramsFrom(infos, values) {
    const params = {};
    infos.forEach((p) => { if (p.name !== 'mode') params[p.name] = values[p.id]; });
    return params;
  }

  // the board's values are the preset's: compared are the settings both have (not the mode), at least one
  function matches(preset, infos, values) {
    let n = 0;
    for (const p of infos) {
      if (p.name === 'mode' || !Object.hasOwn(preset.params, p.name)) continue;
      if (preset.params[p.name] !== values[p.id]) return false;
      n++;
    }
    return n > 0;
  }

  const api = { KEY, MAX_NAME, normalizeName, load, save, find, upsert, remove, paramsFrom, matches };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KTaikoPresets = api;
})(typeof window !== 'undefined' ? window : globalThis);
