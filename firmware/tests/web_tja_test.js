// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

'use strict';

const assert = require('node:assert/strict');
const { parse, decode, timing, Round } = require('../../web/settings/tja');
const near = (x, y) => assert(Math.abs(x - y) < 1e-8, x + ' != ' + y);

assert.equal(decode(Buffer.from('\ufeff面')), '面');
assert.equal(decode(Uint8Array.of(0x82, 0xa0)), 'あ');

const courses = parse(`TITLE:Test
WAVE:local test.ogg
BPM:120
OFFSET:-0.5
COURSE:Oni
LEVEL:7
#START
10
#BPMCHANGE 240
#GOGOSTART
#SCROLL 1.5
24, // two more slots at double tempo
#GOGOEND
#MEASURE 3/4
#DELAY 0.25
3,
#BARLINEOFF
,
#END
COURSE:0
LEVEL:1
BALLOON:3,2
#START
5008,6008,
7008,9
908,
#END`);
assert.equal(courses.length, 2);
const [easy, oni] = courses;
assert.equal(oni.name, 'おに ★7');
assert.equal(easy.wave, 'local test.ogg');
assert.equal(oni.bars.length, 2);
assert.deepEqual(oni.cues.find(c => c.gogo), { time: 1.5, bpm: 240, beat: 2, gogo: true });
assert.equal(oni.cues.at(-1).gogo, false);
assert.deepEqual(oni.notes.map(n => n.time), [.5, 1.5, 1.75, 2.25]);
assert.deepEqual(oni.notes.map(n => n.speed), [2, 6, 6, 6]);
assert.deepEqual(oni.notes.map(n => n.rim), [false, true, true, false]);
assert.deepEqual(oni.notes.map(n => n.big), [false, false, true, true]);
assert.deepEqual(oni.notes.map(n => n.gogo), [false, true, true, false]);
near(timing(oni, 0).beat, -1);
assert.deepEqual(timing(oni, 1.5), { beat: 2, gogo: true, bpm: 240 });
assert.deepEqual(timing(oni, 2.2), { beat: 4, gogo: false, bpm: 240 });
near(timing(oni, 2.25).beat, 4);
near(timing(oni, 2.5).beat, 5);
near(oni.duration, 3.75);
assert.deepEqual(easy.rolls.map(r => r.goal), [0,0,3,2]);
near(easy.rolls[3].end, 8);

const game = new Round(oni);
game.strike(.2, false);   // too early
game.strike(.5, true);    // wrong zone
assert.equal(game.index, 0);
game.strike(.505, false);
game.strike(1.45, true);
assert.equal(game.combo, 2);
game.advance(1.9);
assert.equal(game.combo, 0);
game.strike(2.25, false);
game.advance(5);
assert.deepEqual([game.good, game.ok, game.miss, game.maxCombo], [2, 1, 1, 2]);
assert.equal(game.score, 2500);
assert.equal(game.gauge, .625);
const dense = new Round({ notes: [{ time: 0, rim: true }, { time: .04, rim: false },
  { time: .08, rim: false }, { time: .12, rim: false }], rolls: [] });
dense.strike(.04, false);
dense.strike(.12, false);
assert.deepEqual([dense.index, dense.miss, dense.good, dense.combo], [4, 2, 2, 1]);
const rolls = new Round(easy);
rolls.strike(.5, true);
rolls.strike(1, false);
rolls.strike(2, false);  // exact end is excluded
rolls.strike(4.5, true); // balloons accept only face hits
assert.equal(rolls.drumroll, 2);
for (let i = 0; i < 5; i++) rolls.strike(4.6 + .1 * i, false);
assert.equal(rolls.balloons, 1);
assert.equal(rolls.drumroll, 5);
rolls.strike(6.6, false);
rolls.strike(6.7, false);
assert.equal(rolls.balloons, 2);
assert.equal(rolls.score, 700);
assert.equal(rolls.gauge, 0);

// An unfinished balloon owns face hits even inside adjacent note windows.
const overlap = new Round({
  notes: [{ time: .96, rim: false }, { time: 1.23, rim: false }],
  rolls: [{ time: 1, end: 1.2, goal: 2 }]
});
overlap.strike(1, false);
assert.deepEqual([overlap.good, overlap.hits], [0, 1]);
overlap.strike(1.1, true);
assert.equal(overlap.hits, 1);
overlap.strike(1.18, false);
assert.equal(overlap.feedback.popped, true);
assert.deepEqual([overlap.balloons, overlap.drumroll, overlap.miss], [1, 2, 1]);
overlap.strike(1.23, false);
assert.equal(overlap.good, 1);
const expired = new Round({ notes: [], rolls: [{ time: 1, end: 2, goal: 2 }] });
expired.strike(.999, false);
expired.strike(1.5, false);
expired.strike(2, false);
assert.deepEqual([expired.balloons, expired.drumroll, expired.hits], [0, 1, 0]);

const chart = body => parse('BPM:180\nOFFSET:0.25\n#START\n' + body + '\n#END')[0];
near(chart('1,').notes[0].time, -.25);
assert.throws(() => chart('1'), /区切り/);
assert.throws(() => chart('#BRANCHSTART\n1,'), /分岐/);
assert.throws(() => chart('#MEASURE 4\/0\n1,'), /MEASURE/);
assert.throws(() => chart('#BPMCHANGE 0\n1,'), /BPM/);
assert.throws(() => chart('A,'), /未対応/);
assert.throws(() => parse('TITLE:bad'), /START/);
console.log('TJA timing, courses, hit windows and rolls PASS');
