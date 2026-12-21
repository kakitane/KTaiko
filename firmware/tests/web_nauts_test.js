// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

'use strict';

const assert = require('node:assert/strict');
const Skin = require('../../web/settings/nauts_skin');
const Motion = require('../../web/settings/nauts_motion');
const Songs = require('../../web/settings/nauts_songs');
const Score = require('../../web/settings/nauts_stage');
const Tja = global.Tja = require('../../web/settings/tja');

// Synthetic files only. No installed skin or music is required by this test.
function local(name, contents = '') {
  const file = new Blob([contents]);
  file.name = name.split('/').at(-1);
  file.webkitRelativePath = name;
  return file;
}
const config = local('Test/SkinConfig.json', '{"skinName":"Demo"}');
const image = local('Test/Image/01.Entry/Background.png');
const dir = Skin.index([config, image, local('Test/Image/01.Entry/10.png'), local('Test/Image/01.Entry/2.PNG'),
  local('Test/Font/Default.ttf'), local('Test/Font/FontAdjustment.json', '{"Texts":{}}'),
  local('Test/Image/99.Common/PuchiChara/0/Chara.png'),
  local('Test/Image/99.Common/NamePlate/Plates/0/Base.png'),
  local('Test/Image/../ignored.png'), local('Other/Image/invisible.png'),
  local('Test/Image/code.js'), local('Test/Sound/BGM/Entry.ogg')]);
assert.equal(dir.map.size, 9);
assert(dir.map.has('font/fontadjustment.json'));
assert(dir.map.has('image/99.common/puchichara/0/chara.png'));
assert(dir.map.has('image/99.common/nameplate/plates/0/base.png'));
assert.deepEqual(dir.list('image/01.entry'), ['2.png','10.png','background.png']);
assert.equal(dir.map.get('image/01.entry/background.png'), image);
assert.equal(Skin.path('FILE\\サウンド'), 'file/サウンド');
assert.throws(() => Skin.index([image]), /SkinConfig/);
assert.throws(() => Skin.index([config, local('B/SkinConfig.json')]), /1つ/);
assert.throws(() => Skin.index([config]), /画像/);
dir.clear();
assert.equal(dir.map.size, 0);
assert.deepEqual(dir.list('Image'), []);

const scene = Motion.parse([
  '[scene.0]', 'video.width=640', 'video.height=360', 'video.rate=60', 'video.scale=2',
  '[0]', 'layer=0', 'frame=0,10', '[0.0]', 'effect.name=グループ制御', '対象レイヤー数=1', 'X=0,100,直線移動,0',
  '[1]', 'layer=1', 'frame=0,10', '[1.0]', 'effect.name=画像ファイル', 'ファイル=X:\\unused\\star.png',
  '[1.1]', 'effect.name=標準描画', 'X=2', 'Y=3', '中心X=1', '透明度=30', 'Z軸回転=90', '合成モード=加算',
  '[1.2]', 'effect.name=反転', '左右反転=1', '[1.3]', 'effect.name=クリッピング', '上=4', '右=2',
  '[2]', 'layer=1', 'frame=11,19', '[2.0]', 'effect.name=画像ファイル', 'ファイル=./two.png',
  '[2.1]', 'effect.name=標準描画', '拡大率=120',
  '[3]', 'layer=2', 'frame=0,99', '[3.0]', 'effect.name=スクリプト制御', 'text=unknown'
].join('\r\n'));
assert.equal(scene.fps, 30);
assert.equal(scene.length, 20);
assert.deepEqual([...scene.images], ['star','two']);
assert.equal(Motion.active(scene.tracks[1], 10.9).image, 'star');
assert.equal(Motion.active(scene.tracks[1], 11).image, 'two');
assert.equal(Motion.active(scene.tracks[1], 20), undefined);
const moves = [], draws = [], scales = [];
const ctx = { save() {}, restore() {}, rotate() {}, beginPath() {}, rect() {}, clip() {}, globalAlpha: 1,
  translate(...p) { moves.push(p); }, scale(...p) { scales.push(p); }, drawImage(...p) { draws.push(p); } };
Motion.draw(scene, ctx, k => ({ name: k, width: 104, height: 60 }), 5);
assert.deepEqual(moves, [[320,180],[50,0],[2,3]]);
assert.deepEqual(scales, [[-1,1]]);
assert.equal(ctx.globalCompositeOperation, 'lighter');
assert.equal(ctx.globalAlpha, .7);
assert.equal(draws[0][0].name, 'star');
assert.deepEqual(draws[0].slice(1), [0,4,102,56,-53,-26,102,56]);
const grouped = Motion.parse([
  '[scene.0]', 'video.width=100', 'video.height=100',
  '[0]', 'layer=0', 'frame=0,10', '[0.0]', 'effect.name=グループ制御', '対象レイヤー数=1',
  'X=8', '拡大率=0,100,直線移動,0', 'Z軸回転=90', '透明度=50',
  '[1]', 'layer=1', 'frame=0,10', '[1.0]', 'effect.name=画像ファイル', 'ファイル=dot.png',
  '[1.1]', 'effect.name=標準描画', 'X=10', '透明度=20'
].join('\n'));
const calls = [];
const transform = { ...ctx, globalAlpha: 1, translate(x,y) { calls.push(['move',x,y]); },
  rotate(r) { calls.push(['rotate',r]); }, scale(x,y) { calls.push(['scale',x,y]); } };
Motion.draw(grouped, transform, () => ({ width: 2, height: 2 }), 5);
assert.deepEqual(calls, [['move',50,50], ['move',8,0], ['rotate',Math.PI / 2],
  ['scale',.5,.5], ['move',10,0], ['scale',1,1]]);
assert.equal(transform.globalAlpha, .4);
assert.equal(Motion.parse('bad data'), undefined);
const curve = Motion.property('0,120,直線移動(時間制御),0|0.33,0,0.33,0');
assert.equal(curve(0), 0);
assert.equal(curve(1), 120);
assert(curve(.25) < 30 && curve(.75) > 90);

async function testLibrary() {
  // Tiny synthetic headers and a decoder stub make cold-cache behavior deterministic.
  const header = Buffer.alloc(24);
  header.writeUInt32BE(0x89504e47);
  header.writeUInt32BE(2, 16);
  header.writeUInt32BE(2, 20);
  const frames = Array.from({ length: 20 }, (_, i) => local('Test/Image/Actor/' + i + '.png', header));
  const closed = [];
  global.createImageBitmap = async file => ({
    name: file.name, width: 2, height: 2, close() { closed.push(file.name); }
  });
  const project = [
    '[scene.0]', 'video.width=64', 'video.height=64', 'video.rate=10', 'video.scale=1',
    '[0]', 'layer=0', 'frame=0,9', '[0.0]', 'effect.name=画像ファイル', 'ファイル=0.png',
    '[0.1]', 'effect.name=標準描画', 'X=0,9,直線移動,0'
  ].join('\n');
  const skin = await Skin.open([config, ...frames, local('Test/Image/Balloon/0.png', header),
    local('Test/Image/Actor/Anime.aup2', project), local('Test/Image/Empty/Anime.aup2', project)]);
  assert.equal(skin.sequence('Actor', 0, 'stage', .1), undefined);
  await skin.preload(['Actor/0', 'Actor/4', 'Actor/8', 'Actor/11', 'Actor/15', 'Actor/19']);
  assert.equal(skin.sequence('Actor', 0, 'stage', .1).name, '0.png');
  assert.equal(skin.sequence('Actor', .5, 'stage', .1).name, '11.png');
  assert.equal(skin.sequence('Actor', 1, 'stage', .1).name, '19.png');
  const motion = await Motion.load(skin, 'ACTOR');
  assert(motion.ready());
  assert.equal(await Motion.load(skin, 'Empty'), undefined);
  motion.loop(ctx, 1.2, 0, 0, 4);
  assert.deepEqual(moves.at(-1), [6, 0]);
  motion.loop(ctx, 1.2, 0, 0, 10);
  assert.deepEqual(moves.at(-1), [9, 0]);
  assert.equal(skin.sequence('Balloon', 0, 'balloon'), undefined);
  await skin.preload(['Balloon/0']);
  assert.equal(skin.sequence('Balloon', 0, 'balloon').name, '0.png');
  skin.close();
  assert.equal(closed.length, 7);
  delete global.createImageBitmap;

  const a = local('songs/a/track.ogg'), b = local('songs/b/track.ogg');
  const charts = [
    local('songs/a/Song.TJA', 'TITLE:Title\nTITLEJA:曲2\nSUBTITLE:--Artist\nWAVE:./TRACK.ogg\nDEMOSTART:12.3\nCOURSE:Easy\nLEVEL:5\n#START\n1,\n#END\nCOURSE:Edit\nLEVEL:10\n#START\n1,\n#END\n'),
    local('songs/b/song.tja', 'TITLE:曲10\nWAVE:track.ogg\nGENRE:アニメ\n'),
    local('songs/a/sub/other.tja', 'TITLE:曲3\nWAVE:..\\track.ogg\n'),
    local('songs/b/missing.tja', 'WAVE:missing.ogg\n')
  ];
  const { songs, errors } = await Songs.scan([...charts,a,b,local('songs/a/box.def', '#TITLE:ポップス\n#EXPLANATION:説明文テスト\n')]);
  assert.equal(songs.length, 3);
  assert.equal(errors.length, 1);
  assert.deepEqual(songs.map(s => s.title), ['曲2','曲3','曲10']);
  assert.deepEqual(songs.map(s => s.id), [1,1,3]);
  assert.deepEqual(songs[0].levels, [5, null, null, null, 10]);
  assert.equal(songs[0].boxDetail, '説明文テスト');
  assert.equal(songs[0].wave, a);
  assert.equal(songs[1].wave, a);
  assert.equal(songs[2].wave, b);
  assert.equal(songs[0].subtitle, 'Artist');
  assert.equal(songs[0].demo, 12.3);
  assert.equal(Songs.genre('その他'), 0);
  assert.equal(Songs.genre('Unknown'), 0);
  assert.equal(Songs.genre('ナムコオリジナル'), 6);
  assert.equal(Songs.genre('クラシック'), 7);
  assert.equal(Songs.genre('バラエティ'), 8);
  const cats = Songs.categories(songs);
  assert.deepEqual(cats.map(row => row.count), [3,2,1]);
  assert.equal(cats[1].detail, '説明文テスト');
  const flat = Songs.flatten(cats, 1);
  assert.equal(flat[1].back, true);
  assert.equal(flat[2].title, '曲2');
  assert.equal(flat[3].title, '曲3');
  assert.equal(flat[4].back, true);
  await assert.rejects(Songs.scan([a]), /TJA/);
  await assert.rejects(Songs.scan([charts[0]]), /音源/);
  const chart = Tja.parse('BPM:120\nLEVEL:9\nSCOREINIT:750\nSCOREDIFF:0\n#START\n1000,\n#BARLINEOFF\n2000,\n5008,\n#END')[0];
  assert.deepEqual(chart.measures, [0,2,4]);
  assert.equal(chart.level, 9);
  assert.equal(chart.scoreInit, 750);
  assert.equal(chart.scoreDiff, 0);
  assert.equal(Songs.practiceChart(chart, 1).notes.length, 1);
  assert.equal(Songs.practiceChart(chart, 1).rolls.length, 1);
  assert.equal(Songs.practiceChart(chart, 2, 2).notes.length, 1);
  assert.equal(chart.notes.length, 2);

  // Nijiiro scoring and soul gauge checks (Edit 1326 notes, SCOREINIT:750, 158 roll hits)
  const editChart = { rank: 4, scoreInit: 750, scoreDiff: 0, notes: new Array(1326).fill({}), rolls: [{ goal: 5 }] };
  const tr = Score.createTracker(editChart);
  assert.equal(tr.params.clearAt, .8);
  assert.equal(tr.params.goodPts, 750);
  assert.equal(tr.params.okPts, 370);
  tr.sync({ good: 400, ok: 0, miss: 0, drumroll: 0 });
  assert(Math.abs(tr.gauge - .4) < .002, '400 combo gauge ~40%: ' + tr.gauge);
  const c800 = tr.sync({ good: 800, ok: 0, miss: 0, drumroll: 0 });
  assert.equal(c800.cleared, true);
  assert(Math.abs(tr.gauge - .8) < .002, '800 combo gauge ~80%: ' + tr.gauge);
  const c1000 = tr.sync({ good: 1000, ok: 0, miss: 0, drumroll: 0 });
  assert.equal(c1000.souled, true);
  assert.equal(tr.gauge, 1);
  tr.sync({ good: 1326, ok: 0, miss: 0, drumroll: 158 });
  assert.equal(tr.score, 1010300);
  assert.equal(tr.rank, 6);
  assert.equal(Score.scoreRank(499999), -1);
  assert.equal(Score.scoreRank(500000), 0);
  assert.equal(Score.scoreRank(950000), 5);
  assert.equal(Score.scoreRank(1000000), 6);
  assert.equal(Score.clearThreshold(0), .6);
  assert.equal(Score.clearThreshold(2), .7);
  assert.equal(Score.clearThreshold(3), .8);
  // Clamping below 0
  const easyTr = Score.createTracker({ rank: 0, scoreInit: 0, scoreDiff: 0, notes: new Array(10).fill({}), rolls: [] });
  easyTr.sync({ good: 0, ok: 0, miss: 5, drumroll: 0 });
  assert.equal(easyTr.gauge, 0);
  assert.equal(easyTr.params.goodPts, 100000);
  const six = Score.createTracker({ rank: 0, notes: Array(10) });
  const step = good => six.sync({ good, ok: 0, miss: 0, drumroll: 0 });
  assert(step(6).souled);
  assert.equal(six.gauge, 1);
  assert(!step(7).souled);
  // A dense hit that skips an earlier note must lose gauge before adding points.
  const combined = Score.createTracker({ rank: 3, notes: Array(12) });
  combined.sync({ good: 1, ok: 0, miss: 1, drumroll: 0 });
  assert.equal(combined.gauge, 1 / 9);
  combined.sync({ good: 9, ok: 0, miss: 1, drumroll: 0 });
  combined.sync({ good: 10, ok: 0, miss: 2, drumroll: 0 });
  assert.equal(combined.gauge, 8 / 9);
}
testLibrary().then(() => console.log('Local skins, animation tracks, song library and scoring PASS'));
