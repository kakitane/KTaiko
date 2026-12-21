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

  const isReserved = (p) => (p.min === 0 && p.max === 0) || /^reserved\d+$/.test(p.name);

  // every setting but the mode and reserved placeholders, by name (the same shape as the settings file)
  function paramsFrom(infos, values) {
    const params = {};
    infos.forEach((p) => { if (p.name !== 'mode' && !isReserved(p)) params[p.name] = values[p.id]; });
    return params;
  }

  // the board's values are the preset's: compared are the settings both have (not the mode, after version mapping), at least one
  function matches(preset, infos, values) {
    const byName = new Set(infos.map((p) => p.name));
    const adapted = adaptNames(preset.params, (name) => byName.has(name)).params;
    let n = 0;
    for (const p of infos) {
      if (p.name === 'mode' || isReserved(p) || !Object.hasOwn(adapted, p.name)) continue;
      if (adapted[p.name] !== values[p.id]) return false;
      n++;
    }
    return n > 0;
  }

  // Settings named by another firmware version, for a board that has(name) or not: the face<->rim ratios were one
  // pair up to 1.0.x (face_to_rim_pct, rim_to_face_pct) and are per side from 1.1.0. The old pair goes to both
  // sides (a per-side value given as well wins), per-side values to the old pair as the larger of the two.
  // Returns {params, mapped}: mapped = the names that were translated.
  const PAIRS = [['face_to_rim_pct', 'face_to_rim_l_pct', 'face_to_rim_r_pct'], ['rim_to_face_pct', 'rim_to_face_l_pct', 'rim_to_face_r_pct']];
  function adaptNames(params, has) {
    const out = Object.create(null), mapped = [], later = [];
    for (const [name, v] of Object.entries(params)) {
      const pair = PAIRS.find((p) => p.includes(name));
      if (!pair || has(name)) out[name] = v;
      else later.push([pair, name, v]);
    }
    for (const [[old, l, r], name, v] of later) {
      if (name === old && has(l) && has(r)) {
        if (!Object.hasOwn(params, l)) out[l] = v;
        if (!Object.hasOwn(params, r)) out[r] = v;
      } else if (name !== old && has(old)) {
        out[old] = Object.hasOwn(out, old) ? Math.max(out[old], v) : v;
      } else {
        out[name] = v;   // nothing to map to: left for the caller to report as unknown
        continue;
      }
      mapped.push(name);
    }
    // A legacy single-key mapping must not inherit an unrelated chord from RAM.
    for (let i = 1; i <= 12; i++) {
      for (const [base, extra] of [['aux_key', 'aux_mod'], ['aux_sw', 'aux_mask']]) {
        if (Object.hasOwn(out, base + i) && has(extra + i) && !Object.hasOwn(out, extra + i)) out[extra + i] = 0;
      }
    }
    return { params: out, mapped };
  }

  const api = { KEY, MAX_NAME, normalizeName, load, save, find, upsert, remove, paramsFrom, matches, adaptNames };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KTaikoPresets = api;
})(typeof window !== 'undefined' ? window : globalThis);
