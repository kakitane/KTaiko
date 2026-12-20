// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

// KTaiko settings page simple/detail UI mode helpers (pure functions; used by app.js, tested by
// firmware/tests/web_simple_test.js). Storage may be missing or throw in restricted browser contexts.
(function (root) {
  'use strict';
  const STORAGE_KEY = 'ktaiko-ui-mode';
  const XT_PER_SIDE = [
    'face_to_rim_l_pct',
    'rim_to_face_l_pct',
    'face_to_rim_r_pct',
    'rim_to_face_r_pct',
    'xtalk_l2r_pct',
    'xtalk_r2l_pct',
  ];
  const XT_LEGACY = [
    'face_to_rim_pct',
    'rim_to_face_pct',
    'xtalk_l2r_pct',
    'xtalk_r2l_pct',
  ];

  function loadUiMode(storage, search) {
    if (new URLSearchParams(search || '').has('dev')) return 'detail';
    try {
      return storage && storage.getItem(STORAGE_KEY) === 'detail' ? 'detail' : 'simple';
    } catch (e) {
      return 'simple';
    }
  }

  function saveUiMode(storage, mode) {
    if (mode !== 'simple' && mode !== 'detail') return false;
    if (!storage) return false;
    try {
      storage.setItem(STORAGE_KEY, mode);
      return true;
    } catch (e) {
      return false;
    }
  }

  function xtalkKeys(paramFn) {
    const names = paramFn('face_to_rim_l_pct') ? XT_PER_SIDE : XT_LEGACY;
    return names.filter((name) => !!paramFn(name));
  }

  function xtalkSummary(paramFn, values) {
    const keys = xtalkKeys(paramFn);
    if (!keys.length) return null;
    const ps = keys.map(paramFn);
    const lo = Math.max(...ps.map((p) => p.min));
    const hi = Math.min(...ps.map((p) => p.max));
    const vals = ps.map((p) => values[p.id]);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    return { keys, lo, hi, min, max, value: max, mixed: min !== max };
  }

  function xtalkWrites(value, paramFn, values) {
    const s = xtalkSummary(paramFn, values);
    if (!s || !Number.isInteger(value) || value < s.lo || value > s.hi) return null;
    const writes = s.keys.map((name) => [name, value]);
    const cm = paramFn('cross_mask_pct');
    if (cm && values[cm.id] > value) {
      writes.push(['cross_mask_pct', Math.max(cm.min, value)]);
    }
    return writes;
  }

  const api = { STORAGE_KEY, loadUiMode, saveUiMode, xtalkKeys, xtalkSummary, xtalkWrites };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KTaikoSimple = api;
})(typeof window !== 'undefined' ? window : globalThis);
