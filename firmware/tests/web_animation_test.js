// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

'use strict';

// Exercise the real chart, transport and canvas code with a controlled audio clock.
// The synthetic sprite recorder needs neither a browser nor installed skin files.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Tja = require('../../web/settings/tja');
const Score = require('../../web/settings/nauts_stage');
const noop = () => {};
const audio = {
  currentTime: 10,
  getOutputTimestamp() { return { contextTime: this.currentTime - .04, performanceTime: 1000 }; },
  createBufferSource() { return { playbackRate: {}, connect: noop, disconnect: noop, start: noop, stop: noop }; }
};
const still = { matches: false };
const env = vm.createContext({ audio, Tja, performance: { now: () => 1000 }, matchMedia: () => still });
for (const file of ['tja_player', 'nauts_motion', 'nauts_view', 'nauts_songs', 'nauts_stage', 'nauts_result']) {
  const source = fs.readFileSync(require.resolve('../../web/settings/' + file), 'utf8');
  vm.runInContext(source, env, { filename: file + '.js' });
}
const near = (a,b) => assert(Math.abs(a - b) < 1e-8, a + ' != ' + b);
const clock = env.createTjaTransport();
clock.start({ duration: 8 }, {}, 2, .75);
near(clock.time(), 2);
audio.currentTime += .2;
near(clock.time(), 2.075);
near(clock.time(950), 2.0375); // queued input keeps its own time
audio.currentTime -= .01;
near(clock.time(), 2.075);
clock.stop();
clock.start({ duration: 8 }, {}, -1.35);
near(clock.time(), -1.35);
audio.currentTime += .45;
near(clock.time(), -1);
clock.stop();

// A stalled frame can precede the delivery of an on-time key. A genuinely
// late key and a missing key must still count as misses.
for (const rate of [.5, 1, 1.5]) {
  const [chart] = Tja.parse('BPM:120\n#START\n0100,\n#END');
  const rounds = Array.from({ length: 3 }, () => new Tja.Round(chart));
  clock.start({ duration: 2 }, {}, 0, rate);
  audio.currentTime += .1 + .45 / rate;
  clock.frame(2);
  audio.currentTime += .18 / rate;
  const sample = clock.frame(2);
  near(sample.position, .63);
  near(sample.advanceTo, .45);
  rounds.forEach(r => r.advance(sample.advanceTo));
  rounds[0].strike(clock.time(1000 - 130 / rate), false);
  rounds[1].strike(clock.time(1000), false);
  audio.currentTime += .01;
  const next = clock.frame(2);
  rounds.forEach(r => r.advance(next.advanceTo));
  assert.deepEqual(rounds.map(r => [r.good, r.miss]), [[1,0], [0,1], [0,1]]);
  clock.stop();
}

const sprites = [], poses = [], stack = [], warmed = [];
const g = {
  globalAlpha: 1, globalCompositeOperation: 'source-over',
  save() { stack.push([this.globalAlpha, this.globalCompositeOperation]); },
  restore() { [this.globalAlpha, this.globalCompositeOperation] = stack.pop(); },
  getTransform() { return { a: 1, d: 1, e: 0, f: 0 }; },
  drawImage(img, ...args) { sprites.push({ name: img.name, args, blend: this.globalCompositeOperation }); },
  translate: noop, rotate: noop, scale: noop, resetTransform: noop, beginPath: noop, roundRect: noop,
  rect: noop, clip: noop, fillRect: noop, fill: noop, stroke: noop, strokeText: noop, fillText: noop
};
const canvas = {
  getContext: () => g,
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 1920, height: 1080 })
};
const sizes = {
  GoGoSplash: [2800, 1632], PlayerSide: [192, 64], Player_Cursor: [136, 390],
  Score_Number: [700, 85], Hit_Effects: [810, 196], Gauge_Base: [1195, 756],
  Gauge_Light: [126, 66], Gauge_Light_Glow: [120, 83], Rainbow: [1056, 1848],
  GoGoSoul: [3840, 600], Roll_Base: [380, 1200], Combo_Base: [1080, 690]
};
const skin = {
  config: {}, fontConfig: {}, charPath: 'Actor', char: { songSelectSongStartTime: 380 },
  themes: [], pngs: () => [], frames: () => ['0'], folders: () => [], list: () => [],
  json: async () => ({}), file: noop, preload: async names => { warmed.push(...names); }, has: () => true,
  image(name) {
    const [width, height] = sizes[name.split('/').at(-1)] || [100, 100];
    return { name, width, height };
  },
  sequence(dir, phase, channel) { poses.push({ dir, phase, channel }); }
};
const view = env.createNautsView(canvas, skin);
const sound = { cue: noop, preload: noop };
const songs = env.createNautsSelection(skin, view);
const charts = Tja.parse('BPM:120\nCOURSE:Easy\n#START\n1100,\n#END\n' +
  'COURSE:Oni\n#START\n#GOGOSTART\n1\n#BPMCHANGE 240\n111,\n#END');
const state = {
  phase: 'difficulty', rate: 1, players: 2, chosenCharts: [1,0], chosen: [3,0], charts,
  side: 1, song: { id: 0, title: 'Test', best: new Map() }, index: 0, moved: 0,
  difficultyAt: 0, deciding: true, decideAt: 2, decideDuration: .38
};
function frame(render) {
  poses.length = sprites.length = 0;
  view.begin();
  render();
  assert.equal(stack.length, 0);
  assert.equal(g.globalCompositeOperation, 'source-over');
}
const find = suffix => sprites.filter(item => item.name.endsWith(suffix));
for (const progress of [0, .5, 1]) {
  frame(() => songs.difficulty(state, 1, 2 + .38 * progress));
  assert.equal(poses[0].dir, 'Actor/songselect_start');
  near(poses[0].phase, progress);
  assert.deepEqual(find('Player_Cursor')[0].args.slice(0, 4), [0, 130, 136, 130]);
}
frame(() => songs.difficulty({ ...state, deciding: false, waitAt: 1 }, 1, 1.28));
assert.equal(poses[0].dir, 'Actor/songselect_wait_loop');
near(poses[0].phase, .5);
assert.equal(poses[1].dir, 'Actor/songselect_loop');
frame(() => songs.menu('options', ['速度　×1', '決定'], 0, 1, { side: 1 }));
assert.deepEqual(find('PlayerSide')[0].args.slice(0, 4), [128, 0, 64, 64]);
const arrow = view.hit({ clientX: 970, clientY: 365 });
assert.equal(arrow.action, 'adjust');
assert.equal(arrow.value.direction, -1);
assert.equal(view.hit({ clientX: 845, clientY: 365 }).action, 'pick');

// Changing direction mid-scroll must leave the displayed card in place.
const wheel = { index: 0, delta: 0, moved: 0 };
const items = Array.from({ length: 12 }, (_, id) => ({ id, title: String(id) }));
function cardPosition(t) {
  frame(() => view.wheel(wheel, items, 1, t));
  return find('Bar/0')[0].args.slice(4);
}
view.scroll(wheel, 1, items.length, 1);
const midway = cardPosition(1.05);
view.scroll(wheel, -1, items.length, 1.05);
cardPosition(1.05).forEach((v, i) => near(v, midway[i]));
assert.notDeepEqual(cardPosition(1.5), midway);

// Each difficulty has a separate base, tick mask and eight rainbow frames.
const stage = env.createNautsStage(skin, view);
for (const [rank, group, slots] of [[0,2,30],[1,1,35],[2,1,35],[3,0,40],[4,0,40]]) {
  for (const side of [0,1]) {
    frame(() => stage.gauge(slots / 50, 0, side, rank));
    assert.deepEqual(find('Gauge_Base').map(s => s.args[1]), [(side * 3 + group) * 84, (6 + group) * 84]);
    const lights = find('Gauge_Light');
    assert.equal(lights.length, slots);
    assert.equal(lights.at(-2).args[0], side * 21);
    assert.equal(lights.at(-1).args[0], 3 * 21);
    assert.equal(find('Gauge_Light_Glow')[0].args[0], 2 * 30);
    for (const k of [0, 7, 8, 16, 23, 24]) {
      frame(() => stage.gauge(1, (k + .5) / 30, side, rank));
      assert.deepEqual(find('Gauge/Rainbow')[0].args.slice(0, 4), [0, (group * 8 + k % 8) * 77, 1056, 77]);
    }
  }
}

async function testEffects() {
  const song = { title: 'Effects' };
  await stage.prepare(song, [3]);
  function play(data) {
    const [chart] = Tja.parse('BPM:120\nBALLOON:2,2\n#START\n' + data + '\n#END');
    const round = new Tja.Round(chart), tracker = Score.createTracker(chart);
    stage.reset();
    return (t, hit = false) => {
      if (hit) {
        const previous = round.feedback;
        round.strike(t, false);
        stage.strike(round, tracker, 0, t, 1, previous);
      } else stage.advance(round, tracker, 0, t);
      frame(() => stage.draw({ song, start: 0, rate: 1, players: 1, rounds: [round], trackers: [tracker] }, t));
      return tracker.gauge;
    };
  }
  const run = play('#GOGOSTART\n3000,\n#GOGOEND\n5008,7008,7008,');
  run(0, true);
  assert.deepEqual(find('Hit_Effects')[0].args.slice(0, 4), [390, 0, 195, 196]);
  run(1);
  assert.equal(find('GoGoSplash').length, 0);
  assert.deepEqual(find('GoGoSoul')[0].args.slice(0, 4), [0, 0, 480, 600]);
  run(2.2);
  assert.equal(find('GoGoSoul').length, 0);
  assert.equal(find('Roll_Base').length, 0);
  run(3.49, true);
  run(3.51);
  assert.equal(find('Roll_Base')[0].args[1], 0);
  run(3.7);
  assert.equal(find('Roll_Base')[0].args[1], 4 * 240);
  run(4.1, true);
  assert.equal(poses[0].dir, 'Actor/balloon_breaking');
  near(poses[0].phase, .5);
  run(4.2, true);
  assert.equal(poses[0].dir, 'Actor/balloon_broke');
  assert.equal(find('Balloon_Rainbow').length, 1);
  run(5.6);
  assert.equal(find('Balloon_Miss').length, 0);
  run(6);
  assert.equal(poses[0].dir, 'Actor/balloon_breaking');
  run(7.6);
  assert.equal(poses[0].dir, 'Actor/balloon_miss');
  assert.equal(find('Balloon_Miss').length, 1);
  assert.equal(find('Balloon_Rainbow').length, 0);
  run(8.1);
  assert.equal(find('Balloon_Miss').length, 0);

  const crossed = play('1111,1111,');
  for (let i = 0; i < 5; i++) crossed(i / 2, true);
  assert.equal(poses[0].dir, 'Actor/clearin');
  near(crossed(2.6), .5);
  assert.equal(poses[0].dir, 'Actor/clearout');
  crossed(3, true);
  crossed(3.5, true);
  assert.equal(poses[0].dir, 'Actor/clearin');

  const combo = play('1111111111,'.repeat(5));
  for (let i = 0; i < 50; i++) combo(i / 5, true);
  assert.equal(find('Combo_Base')[0].args[1], 0);
  assert.equal(find('Popup/Combo_Number').length, 0);
  combo(9.9);
  assert.equal(find('Combo_Base')[0].args[1], 230);
  assert.equal(find('Popup/Combo_Number').length, 2);
  combo(10.1);
  assert.equal(find('Combo_Base')[0].args[1], 460);
  combo(11);
  assert.equal(find('Combo_Base').length, 0);
}

async function testStage() {
  const game = env.createNautsGame(state, skin, view, sound, noop);
  await game.prepare(state.song);
  game.start({ duration: 3 });
  const base = audio.currentTime + .1 - state.start;
  function simulate(t) {
    audio.currentTime = base + t;
    game.tick();
    frame(() => game.draw());
  }
  simulate(-.1);
  simulate(.001);
  assert.equal(poses[0].dir, 'Actor/gogostart');
  assert.equal(poses[1].dir, 'Actor/normal');
  const fire = find('GoGoSplash');
  assert.equal(fire.length, 5);
  assert.equal(fire[0].blend, 'lighter');
  assert.deepEqual(fire[0].args.slice(0, 4), [0, 0, 280, 544]);
  game.strike(1, 1, 1000);
  game.strike(1, 1, 1000);
  simulate(.1);
  assert.equal(find('Hit_Explosion').length, 1);
  simulate(.55);
  assert.equal(find('FireWorks')[0].blend, 'lighter');
  near(poses[0].phase, (1.2 - .002) / 2); // tempo change halfway through the gesture
  game.pause();
  const paused = poses[0].phase;
  audio.currentTime += 2;
  game.resume();
  game.tick();
  frame(() => game.draw());
  near(poses[0].phase, paused);
  audio.currentTime += 4;
  assert(!game.tick()); // long gap at the end still gets one input turn
  assert(game.tick());
  assert(state.rounds.every(r => r.index === r.chart.notes.length));
  const final = state.rounds.map(r => [r.index, r.miss, r.good]);
  frame(() => game.draw(0));
  const before = poses[0].phase;
  frame(() => game.draw(.1));
  assert.notEqual(poses[0].phase, before);
  assert.deepEqual(state.rounds.map(r => [r.index, r.miss, r.good]), final);
  const result = env.createNautsResult(skin, view, sound, game);
  result.prepare(state);
  warmed.length = 0;
  frame(() => result.ending(state, state.endingDuration - .3));
  for (const image of ['Panel', 'ScoreRank', 'Crown', 'Background_Clear']) {
    assert(warmed.includes('05.Result/' + image), image + ' was not refreshed at the fade');
  }
  assert(result.skip(.3));
  frame(() => result.draw(state, .31));
  const digits = find('05.Result/Score_Number');
  assert.equal(digits[0].args[3], 85);
  const skipped = poses[0].phase;
  sizes.Score_Number[1] = 170;
  frame(() => result.draw(state, .41));
  const layered = find('05.Result/Score_Number');
  assert.equal(layered.length, digits.length * 2);
  assert.equal(layered[1].args[1], 85);
  assert.equal(layered[1].args[3], 85);
  assert.notEqual(poses[0].phase, skipped);
  assert(!result.skip(.41));
  still.matches = true;
  frame(() => result.draw(state, .5));
  assert(poses.every(p => p.phase === 0));
}
testEffects().then(testStage).then(() => console.log('Playback clock, skin transitions and independent lane animations PASS'));
