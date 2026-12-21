// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

const assert = require('node:assert/strict');
const { observation, sample, diagnose } = require('../../web/settings/diagnosis');
const proto = require('../../web/settings/proto');
const s = observation();
const measure = () => diagnose(1, [s], observation(), [0,1,2,3], [7,9,13,14], [77,77,77,77], proto);
const l = { level: [1, 52, 0, 0], tMs: 1, sat: 0 };
for (let i = 0; i < 100; i++) sample(s, l, l);
assert.equal(measure().weak, 1);
s.hits.push({role:1,flags:1,output:3}, {role:1,flags:1}, {role:0,flags:1});
s.keys.push(9, 7);
s.sat = 2;
for (const k of ['multi', 'lost', 'other', 'sat']) assert.equal(measure()[k], 1);
s.hits[0].tUs = 1;
s.hits[1].tUs = 500001;
assert.deepEqual(measure().links, []);
s.hits[1].tUs = 10001;
sample(s, {...l, tMs:100}, l);
assert.equal(measure().uncertain, 1);
assert.deepEqual(measure().links, []);
