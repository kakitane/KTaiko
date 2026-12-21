// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

// Tests web/settings/presets.js (named presets kept in the browser). Run: node tests/web_presets_test.js
'use strict';
const path = require('path');
const P = require(path.join(__dirname, '..', '..', 'web', 'settings', 'presets.js'));
let fails = 0, checks = 0;
const check = (c, m) => { checks++; if (!c) { fails++; console.log('  FAIL ' + m); } };

// a stand-in for localStorage
function memStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    raw: m,
  };
}
const infos = [{ id: 0, name: 'mode' }, { id: 1, name: 'scan_us' }, { id: 2, name: 'refractory_ms' }, { id: 3, name: 'ch_gain0' }];
const values = [1, 1000, 15, 120];

// paramsFrom: every setting but the mode and reserved placeholders, by name
const infosWithRsv = [...infos, { id: 4, name: 'reserved5', min: 0, max: 0 }];
const pf = P.paramsFrom(infosWithRsv, [...values, 0]);
check(JSON.stringify(pf) === JSON.stringify({ scan_us: 1000, refractory_ms: 15, ch_gain0: 120 }), 'paramsFrom leaves out mode and reserved: ' + JSON.stringify(pf));

const legacy = P.adaptNames({ aux_key1: 21, aux_sw12: 4, aux_key2: 40, aux_mod2: 4 }, () => true).params;
check(legacy.aux_mod1 === 0 && legacy.aux_mask12 === 0 && legacy.aux_mod2 === 4 && !('aux_mask1' in legacy),
      'legacy settings clear only their own extras');

// normalizeName
check(P.normalizeName('  精度重視 ') === '精度重視', 'normalizeName trims');
check(P.normalizeName('   ') === null, 'normalizeName: only spaces -> null');
check(P.normalizeName('') === null, 'normalizeName: empty -> null');
check(P.normalizeName('あ'.repeat(20)) === 'あ'.repeat(20), 'normalizeName: 20 characters ok');
check(P.normalizeName('あ'.repeat(21)) === null, 'normalizeName: 21 characters -> null');
check(P.normalizeName(null) === null && P.normalizeName(5) === null, 'normalizeName: not a string -> null');

// upsert / remove
let list = [];
list = P.upsert(list, '精度重視', { scan_us: 1500 });
list = P.upsert(list, '連打重視', { scan_us: 600 });
check(list.length === 2 && list[0].name === '精度重視' && list[1].name === '連打重視', 'upsert adds at the end');
check(typeof list[0].saved === 'string' && !Number.isNaN(Date.parse(list[0].saved)), 'upsert stamps the time');
const before = list;
list = P.upsert(list, '精度重視', { scan_us: 2000 });
check(list.length === 2 && list[0].name === '精度重視' && list[0].params.scan_us === 2000, 'upsert replaces in place');
check(before[0].params.scan_us === 1500, 'upsert does not change the old list');
check(P.find(list, '連打重視') === list[1] && P.find(list, 'x') === undefined, 'find by name');
list = P.remove(list, '精度重視');
check(list.length === 1 && list[0].name === '連打重視', 'remove');
check(P.remove(list, 'x').length === 1, 'remove of a missing name changes nothing');

// save / load round trip
const st = memStorage();
check(P.save(st, list) === true, 'save returns true');
const back = P.load(st);
check(back.length === 1 && back[0].name === '連打重視' && back[0].params.scan_us === 600, 'load after save: ' + JSON.stringify(back));
const stored = JSON.parse(st.raw.get(P.KEY));
check(stored.format === 'ktaiko-presets' && stored.version === 1, 'stored with format and version');
check(P.load(memStorage()).length === 0, 'nothing stored -> empty list');
st.setItem(P.KEY, '{not json');
check(P.load(st).length === 0, 'broken JSON -> empty list');
st.setItem(P.KEY, JSON.stringify({ format: 'other', version: 1, presets: [{ name: 'a', params: {} }] }));
check(P.load(st).length === 0, 'other format -> empty list');
st.setItem(P.KEY, JSON.stringify({ format: 'ktaiko-presets', version: 1, presets: [
  { name: 'ok', saved: 'x', params: { scan_us: 1 } }, { name: '', params: {} }, { name: 'arr', params: [] }, null, { params: {} }] }));
const kept = P.load(st);
check(kept.length === 1 && kept[0].name === 'ok', 'load skips broken entries: ' + JSON.stringify(kept));
const throwing = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
check(P.load(throwing).length === 0, 'load: storage throws -> empty list');
check(P.save(throwing, list) === false, 'save: storage throws -> false');
check(P.save(null, list) === false && P.load(null).length === 0, 'no storage at all');

// matches: the board's current values against a preset
check(P.matches({ params: { scan_us: 1000, refractory_ms: 15, ch_gain0: 120 } }, infos, values), 'matches: same values');
check(!P.matches({ params: { scan_us: 1000, refractory_ms: 16, ch_gain0: 120 } }, infos, values), 'matches: one value differs');
check(P.matches({ params: { mode: 0, scan_us: 1000, refractory_ms: 15, ch_gain0: 120 } }, infos, values), 'matches: mode is not compared');
check(P.matches({ params: { scan_us: 1000, refractory_ms: 15, ch_gain0: 120, new_param: 3 } }, infos, values), 'matches: a name the board lacks is ignored');
// a preset from older firmware lacks newer settings: switching to it would leave them as they are
check(P.matches({ params: { scan_us: 1000 } }, infos, values), 'matches: a board setting missing from the preset is ignored');
check(!P.matches({ params: { other: 1 } }, infos, values), 'matches: nothing in common -> no match');
check(!P.matches({ params: { constructor: 1 } }, [{ id: 0, name: 'mode' }], [0]), 'matches: nothing to compare -> no match');

// adaptNames: the face<->rim ratios were one pair up to firmware 1.0.x and are per side from 1.1.0
{
  const PER = ['face_to_rim_l_pct', 'rim_to_face_l_pct', 'face_to_rim_r_pct', 'rim_to_face_r_pct'];
  const newHas = (n) => n === 'scan_us' || PER.includes(n);
  const oldHas = (n) => n === 'scan_us' || n === 'face_to_rim_pct' || n === 'rim_to_face_pct';
  const a = P.adaptNames({ face_to_rim_pct: 80, rim_to_face_pct: 55, scan_us: 900 }, newHas);
  check(JSON.stringify(a.params) === JSON.stringify({ scan_us: 900, face_to_rim_l_pct: 80, face_to_rim_r_pct: 80, rim_to_face_l_pct: 55, rim_to_face_r_pct: 55 }) &&
    a.mapped.join() === 'face_to_rim_pct,rim_to_face_pct', 'adaptNames: old pair -> both sides ' + JSON.stringify(a));
  const b = P.adaptNames({ face_to_rim_l_pct: 60, face_to_rim_r_pct: 80, scan_us: 900 }, oldHas);
  check(JSON.stringify(b.params) === JSON.stringify({ scan_us: 900, face_to_rim_pct: 80 }) && b.mapped.join() === 'face_to_rim_l_pct,face_to_rim_r_pct',
    'adaptNames: per side -> the larger one on an older board ' + JSON.stringify(b));
  const c = P.adaptNames({ face_to_rim_l_pct: 60, face_to_rim_r_pct: 80, rim_to_face_l_pct: 50, rim_to_face_r_pct: 40 }, newHas);
  check(JSON.stringify(c.params) === JSON.stringify({ face_to_rim_l_pct: 60, face_to_rim_r_pct: 80, rim_to_face_l_pct: 50, rim_to_face_r_pct: 40 }) && !c.mapped.length,
    'adaptNames: names the board has pass through');
  const d = P.adaptNames({ face_to_rim_pct: 70, face_to_rim_r_pct: 85 }, newHas);
  check(d.params.face_to_rim_r_pct === 85 && d.params.face_to_rim_l_pct === 70, 'adaptNames: an explicit per-side value wins over the old pair ' + JSON.stringify(d.params));

  // matches across firmware versions (old preset on per-side board, and vice versa)
  const newInfos = [{ id: 0, name: 'scan_us' }, { id: 1, name: 'face_to_rim_l_pct' }, { id: 2, name: 'face_to_rim_r_pct' }];
  check(P.matches({ params: { scan_us: 900, face_to_rim_pct: 80 } }, newInfos, [900, 80, 80]), 'matches: old preset matches per-side board when equal');
  check(!P.matches({ params: { scan_us: 900, face_to_rim_pct: 80 } }, newInfos, [900, 20, 80]), 'matches: old preset does NOT match when one side differs');
  const oldInfos = [{ id: 0, name: 'scan_us' }, { id: 1, name: 'face_to_rim_pct' }];
  check(P.matches({ params: { scan_us: 900, face_to_rim_l_pct: 60, face_to_rim_r_pct: 80 } }, oldInfos, [900, 80]), 'matches: per-side preset matches old board at max');
  check(!P.matches({ params: { scan_us: 900, face_to_rim_l_pct: 60, face_to_rim_r_pct: 80 } }, oldInfos, [900, 30]), 'matches: per-side preset does NOT match old board when different');
}

console.log(`presets: ${checks} checks, ${fails} failed`);
console.log('RESULT: ' + (fails ? 'FAIL' : 'PASS'));
process.exit(fails ? 1 : 0);
