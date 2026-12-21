// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

'use strict';

// Nijiiro-style score and soul gauge rules used by skin playback.
// Kept separate from Tja.Round so the standard TJA view remains unchanged.
const NautsScore = (() => {
  const rankThresholds = [500000, 600000, 700000, 800000, 900000, 950000, 1000000];
  function clearThreshold(rank) {
    if (rank === 0) return .6;
    if (rank <= 2) return .7;
    return .8;
  }
  function scoreRank(score) {
    let r = -1;
    for (let i = 0; i < rankThresholds.length; i++) if (score >= rankThresholds[i]) r = i;
    return r;
  }
  function params(chart) {
    const rank = Number.isFinite(chart.rank) ? chart.rank : 3;
    const totalNotes = Math.max(1, chart.notes?.length || 0);
    const totalBalloons = (chart.rolls || []).reduce((sum, r) => sum + (r.goal || 0), 0);
    let goodPts;
    if (chart.scoreInit > 0 && (chart.scoreDiff || 0) === 0) {
      goodPts = chart.scoreInit;
    } else {
      goodPts = Math.floor((1000000 - totalBalloons * 100) / totalNotes / 10) * 10 || 1000;
    }
    const okPts = Math.floor(goodPts / 2 / 10) * 10;
    const fullRatio = rank === 0 ? .6 : rank <= 2 ? .68 : .75415;
    const fullNotes = Math.max(1, Math.round(totalNotes * fullRatio));
    const missPenalty = rank <= 1 ? 1 : 2;
    return { rank, clearAt: clearThreshold(rank), goodPts, okPts, rollPts: 100, fullNotes, missPenalty };
  }
  function createTracker(chart) {
    const p = params(chart);
    // Accumulate half-note units so exact clear / full thresholds fire on the right hit.
    const full = 2 * p.fullNotes;
    let good = 0, ok = 0, miss = 0, roll = 0, score = 0, units = 0, rank = -1;
    return {
      params: p,
      get score() { return score; },
      get gauge() { return units / full; },
      get rank() { return rank; },
      sync(round) {
        let added = 0, rankUp = -1, cleared = false, souled = false;
        const dg = round.good - good, dok = round.ok - ok, dm = round.miss - miss, dr = round.drumroll - roll;
        const prevGauge = units / full;
        // A strike can skip overdue notes before it scores the next note.
        // Apply those misses first so clamping at zero or full is chronological.
        if (dm > 0) {
          units = Math.max(0, units - 2 * dm * p.missPenalty);
        }
        if (dg > 0) {
          added += dg * p.goodPts;
          units = Math.min(full, units + 2 * dg);
        }
        if (dok > 0) {
          added += dok * p.okPts;
          units = Math.min(full, units + dok);
        }
        if (dr > 0) added += dr * p.rollPts;
        score += added;
        good = round.good; ok = round.ok; miss = round.miss; roll = round.drumroll;
        const nextRank = scoreRank(score);
        if (nextRank > rank) { rankUp = nextRank; rank = nextRank; }
        if (prevGauge < p.clearAt && units / full >= p.clearAt) cleared = true;
        if (prevGauge < 1 && units === full) souled = true;
        return { added, rankUp, cleared, souled };
      }
    };
  }
  return { clearThreshold, scoreRank, params, createTracker, rankThresholds };
})();
if (typeof module !== 'undefined') module.exports = NautsScore;

// Animation time is derived from the same chart clock as input judgement.
async function loadNautsScenery(skin, view, song, ranks) {
  const { g, sprite, still, wrap, alpha } = view;
  const base = '04.EnsoGame/';
  const double = ranks.length === 2;
  const clearAt = NautsScore.clearThreshold(ranks[0]);
  const pick = list => list[Math.floor(Math.random() * list.length)];
  async function theme(name, configName = 'Config') {
    const root = base + name;
    const override = skin.themes.find(row => row.key === name);
    const folders = override?.index ? [override.options[override.index]] : skin.folders(root);
    const records = await Promise.all(folders.map(async k => {
      const folder = root + '/' + k;
      return { folder, config: await skin.json(folder + '/' + configName) };
    }));
    const matching = records.filter(r => r.config.songGenreID === song.genreId);
    const shared = records.filter(r => !r.config.songGenreID || r.config.songGenreID === 'default');
    const pool = matching.length ? matching : shared.length ? shared : records;
    return (override?.index ? pool[0] : pick(pool)) || { folder: root, config: {} };
  }
  const [up, low, clear, footer, dancers, mob] = await Promise.all([
    theme('Background/Upper'), theme('Background/Lower/Normal'), theme('Background/Lower/Clear'),
    theme('Footer'), theme('Dancer', 'MainConfig'), theme('Mob')
  ]);
  async function layers(dir) {
    const motions = await Promise.all(skin.folders(dir).filter(s => /^\d+$/.test(s))
      .map(n => NautsMotion.load(skin, dir + '/' + n)));
    return motions.filter(Boolean);
  }
  function upper(section, side = 1) {
    const dir = up.folder + '/' + section, specific = dir + '_' + side + 'P';
    return layers(skin.list(specific).length ? specific : dir);
  }
  const root = dancers.folder;
  const types = skin.folders(root).filter(k => /^\d+$/.test(k));
  async function dancer(k) {
    const name = root + '/' + k;
    const [config, intro, loop, outro] = await Promise.all([
      skin.json(name + '/Config'),
      NautsMotion.load(skin, name + '/In'),
      NautsMotion.load(skin, name + '/Loop'),
      NautsMotion.load(skin, name + '/Out')
    ]);
    const inFrames = skin.frames(name + '/In');
    const loopFrames = skin.frames(name + '/Loop');
    if (inFrames.length <= 16) skin.preload(inFrames);
    if (loopFrames.length <= 16) skin.preload(loopFrames);
    return { name, config, intro, loop, outro };
  }
  const [normalUp, clearUp, normalLow, clearLow, figures, crowd, normal2, clear2] = await Promise.all([
    upper('Normal'), upper('Clear'), double ? [] : layers(low.folder), double ? [] : layers(clear.folder),
    double ? [] : Promise.all(types.map(dancer)), double ? null : NautsMotion.load(skin, mob.folder),
    double ? upper('Normal', 2) : [], double ? upper('Clear', 2) : []
  ]);
  const cast = dancers.config;
  const showCount = Math.min(16, cast.dancerShowCount ?? figures.length);
  const actors = Array.from({ length: showCount }, (_, i) => {
    const lock = cast.dancerTypeLock?.[i];
    const type = lock >= 0 ? Math.max(0, types.indexOf(String(lock))) : Math.floor(Math.random() * Math.max(1, figures.length));
    const figure = figures[type % Math.max(1, figures.length)] || figures[0];
    const threshold = (Number(cast.dancerGaugePercent?.[i] || 0) / 100) * clearAt;
    return {
      figure,
      threshold,
      state: threshold <= 0 ? 'loop' : 'hidden',
      start: null
    };
  });
  const foot = skin.pngs(footer.folder);
  if (foot.length) skin.preload(foot.slice(0, 4));
  function dance(beat, gauge) {
    actors.forEach((actor, i) => {
      if (!actor.figure) return;
      const { config: cfg, name, intro, loop, outro } = actor.figure;
      const beatsIn = Math.max(0, cfg.inMotionMeasureCount * 4 || 0);
      const beatsOut = Math.max(0, cfg.outMotionMeasureCount * 4 || beatsIn);
      if (gauge >= actor.threshold) {
        if (actor.state === 'hidden' || actor.state === 'out') {
          actor.state = 'in';
          actor.start = beat;
        }
      } else if (actor.state === 'in' || actor.state === 'loop') {
        actor.state = beatsOut > 0 ? 'out' : 'hidden';
        actor.start = beat;
      }
      if (actor.state === 'hidden') return;
      const age = actor.start == null ? beat : Math.max(0, beat - actor.start);
      let kind = 'Loop', phase = 0, motion = loop;
      if (actor.state === 'in') {
        if (still.matches || age >= beatsIn) {
          actor.state = 'loop';
        } else {
          kind = 'In'; phase = age / beatsIn; motion = intro;
        }
      } else if (actor.state === 'out') {
        if (still.matches || age >= beatsOut) {
          actor.state = 'hidden'; return;
        }
        kind = 'Out';
        const u = age / beatsOut;
        if (outro) { motion = outro; phase = u; }
        else if (cfg.useSameMotionForInOut !== false && intro) { motion = intro; phase = 1 - u; }
        else { motion = null; phase = u; }
      }
      if (actor.state === 'loop') {
        kind = 'Loop';
        // Entrance timing is per dancer. The repeating choreography shares a downbeat.
        phase = still.matches ? 0 : wrap(beat / (cfg.loopMotionMeasureCount * 4 || 4), 1);
        motion = loop;
      }
      const x = Number(cfg['dancer' + kind + 'X']?.[i] ?? cfg.dancerLoopX?.[i] ?? (660 + (i - 1) * 320));
      const y = Number(cfg['dancer' + kind + 'Y']?.[i] ?? cfg.dancerLoopY?.[i] ?? 480);
      const point = Number(cfg[kind === 'In' ? 'inMotionBasePoint' : kind === 'Out' ? 'outMotionBasePoint' : 'loopMotionBasePoint']) || 0;
      const useSame = kind === 'Out' && cfg.useSameImageForInOut !== false && !skin.list(name + '/Out').length;
      const dir = name + '/' + (useSame ? 'In' : kind);
      let indices = cfg['dancer' + kind + 'MotionIndex'];
      if (kind === 'Out' && cfg.useSameMotionForInOut !== false && !indices?.length) {
        indices = cfg.dancerInMotionIndex?.slice().reverse();
      }
      const img = motion ? null : skin.sequenceIndex(dir, indices, phase, 'dancer' + i + kind);
      const source = motion || img;
      if (!source) return;
      const left = x - (point % 3) * source.width / 2;
      const top = y - Math.floor(point / 3) * source.height / 2;
      if (motion) motion.draw(g, Math.min(motion.length - 1, phase * motion.length), left, top);
      else sprite(img, left, top);
    });
  }
  function layer(scene, y, height, t, start = 0) {
    g.save();
    g.beginPath();
    g.rect(0, y, 1920, height);
    g.clip();
    for (const item of scene) {
      if (still.matches) item.draw(g, Math.min(item.length - 1, Number(start) || 0), 0, y);
      else item.loop(g, t, 0, y, start);
    }
    g.restore();
  }
  const upperScenes = [[normalUp, clearUp], [normal2.length ? normal2 : normalUp, clear2.length ? clear2 : clearUp]];
  const upperState = [];
  function drawUpper(side, t, clearNow) {
    const [normal, cleared] = upperScenes[side];
    const scene = clearNow && cleared.length ? cleared : normal;
    const previous = upperState[side];
    // Long loops may have evicted the other background. Keep the current
    // scene visible while the first frames of the replacement decode.
    if (previous?.scene !== scene) {
      if (previous && scene.some(m => !m.ready())) {
        if (previous.pending !== scene) {
          previous.pending = scene;
          previous.switchAt = t;
          for (const layer of scene) layer.preload();
        }
        if (t - previous.switchAt < .15) {
          layer(previous.scene, side ? 804 : 0, 276, t - previous.at);
          return;
        }
      }
      upperState[side] = { scene, at: t };
    } else previous.pending = null;
    layer(scene, side ? 804 : 0, 276, t - upperState[side].at);
  }
  function warmGauge(side, value, params) {
    const distance = (params.clearAt - value) * params.fullNotes;
    if (distance > 0 && distance <= 3.01) {
      for (const layer of [...upperScenes[side][1], ...clearLow]) layer.preload();
    } else if (distance <= 0 && distance > -params.missPenalty) {
      for (const layer of [...upperScenes[side][0], ...normalLow]) layer.preload();
    }
    if (value < 1 && (1 - value) * params.fullNotes <= 2.01) crowd?.preload();
  }
  let passed, mobState = 'hidden', mobAt = 0;
  function draw(t, beat, value, value2) {
    const clearNow = value >= clearAt;
    if (clearNow) passed ??= t;
    else passed = undefined;
    const elapsed = clearNow ? t - passed : t;
    drawUpper(0, t, clearNow);
    if (double) {
      drawUpper(1, t, value2 >= NautsScore.clearThreshold(ranks[1]));
      return;
    }
    if (!clearNow || !clearLow.length || elapsed < .35) layer(normalLow, 540, 540, t, low.config.bgInEndFrame);
    if (clearNow && clearLow.length) alpha(still.matches ? 1 : elapsed / .35,
      () => layer(clearLow, 540, 540, elapsed, clear.config.bgInEndFrame));
    dance(beat, value);
    if (crowd && !still.matches) {
      const inEnd = Number(mob.config.mobInEndFrame || 0);
      const loopEnd = Number(mob.config.mobLoopEndFrame || crowd.length);
      if (value >= 1) {
        if (mobState !== 'in' && mobState !== 'loop') { mobState = 'in'; mobAt = t; }
      } else if (mobState === 'in' || mobState === 'loop') {
        mobState = 'out'; mobAt = t;
      }
      if (mobState !== 'hidden') {
        const f = (t - mobAt) * crowd.fps;
        if (mobState === 'in' || mobState === 'loop') {
          if (f < inEnd) crowd.draw(g, f);
          else { mobState = 'loop'; crowd.draw(g, inEnd + wrap(f - inEnd, Math.max(1, loopEnd - inEnd))); }
        } else {
          const outF = loopEnd + f;
          if (outF < crowd.length) crowd.draw(g, outF);
          else mobState = 'hidden';
        }
      }
    }
    if ((clearNow ? clear : low).config.useFooter !== false && foot.length) {
      const img = skin.image(foot[still.matches ? 0 : Math.floor(wrap(beat * 2, foot.length))]);
      const cfg = footer.config;
      if (img) sprite(img, Number(cfg.x || 0) - ((cfg.referencePoint || 0) % 3) * img.width / 2,
        Number(cfg.y || 0) ? cfg.y - Math.floor((cfg.referencePoint || 0) / 3) * img.height / 2 : 1080 - img.height);
    }
  }
  function reset() {
    passed = undefined;
    upperState.length = 0;
    mobState = 'hidden';
    mobAt = 0;
    for (const a of actors) { a.state = a.threshold <= 0 ? 'loop' : 'hidden'; a.start = null; }
  }
  return { draw, reset, warmGauge };
}

function createNautsStage(skin, view) {
  const { g, still, clamp, ease, wrap, box, label, sprite, scale, alpha, puchi, plate, character, target } = view;
  const base = '04.EnsoGame/', mini = base + 'MiniTaiko/', lane = base + 'Lane/', gaugeDir = base + 'Gauge/';
  const fx = base + 'Effects/', pop = base + 'Popup/', notes = base + 'Notes/';
  const start = 498, center = 386, judge = 619;
  let scenery, loaded, actors;
  function warm(motion, count = 6) {
    return skin.preload(skin.frames(skin.charPath + '/' + motion).slice(0, count));
  }
  async function prepare(song, ranks) {
    const names = ['Bar','Judge','SENotes','SENotes_Rolling','Lane/Background_1P','Lane/GoGo','Lane/GoGoSoul','Lane/Red','Lane/Blue',
      'Notes/JudgementFrame','MiniTaiko/Background_1P','MiniTaiko/Background_2P','MiniTaiko/Background_Score',
      'MiniTaiko/MiniTaiko','MiniTaiko/CourseSymbol','MiniTaiko/Combo_Number','MiniTaiko/Combo_MiniText',
      'MiniTaiko/Score','Effects/Hit_Explosion','Effects/Hit_Explosion_Big','Effects/Hit_Effects',
      'Effects/GoGoSplash','Effects/Balloon_Rainbow','Effects/Soul_Explosion','Effects/FireWorks',
      'Gauge/Gauge_Base','Gauge/Gauge_Clear_Text','Gauge/Gauge_Light','Gauge/Gauge_Light_Glow',
      'Gauge/Rainbow','Gauge/Soul_Anime','Gauge/Soul_Text','ScoreBoard/Base','ScoreBoard/Number',
      'ScoreRankSymbol','Pause/Panel','Pause/bar','Pause/Select_Bar',
      'Popup/Balloon_Anime','Popup/Balloon_Base','Popup/Balloon_Number','Popup/Balloon_Miss',
      'Popup/Combo_Base','Popup/Combo_Number','Popup/Combo_Text',
      'Popup/Roll_Base','Popup/Roll_Number','Popup/Roll_Text'];
    for (let n = 0; n < 11; n++) names.push('Notes/Normal/0/' + n);
    for (let n = 0; n < 4; n++) names.push('Notes/Flying/' + n, 'Notes/Normal/1/' + n, 'Notes/Normal/2/' + n);
    const ready = Promise.all([skin.preload(names.map(n => base + n)), warm('normal')]);
    const themes = skin.themes.map(row => row.index).join(',');
    const courses = ranks.join(',');
    if (loaded?.song !== song || loaded?.themes !== themes || loaded?.courses !== courses) {
      loaded = { song, themes, courses, promise: loadNautsScenery(skin, view, song, ranks) };
    }
    const current = loaded;
    const scene = await current.promise;
    if (current === loaded) scenery = scene;
    await ready;
  }
  function makeActor() {
    return {
      sparks: [], scorePops: [], drums: Array(4).fill(-Infinity), rim: false,
      lastGood: -Infinity, comboTime: -Infinity, burst: -Infinity, balloonMiss: -Infinity,
      gogoAt: -Infinity, wasGogo: false, lastCombo: 0, rollHold: null, rankPop: null,
      nextBalloon: null, nextGogo: false,
      beats: { combo: -Infinity, burst: -Infinity, miss: -Infinity, gogo: -Infinity,
        clear: -Infinity, clearOut: -Infinity, soul: -Infinity, cut: -Infinity }
    };
  }
  function reset() {
    scenery?.reset();
    actors = [makeActor(), makeActor()];
  }
  function digits(name, n, x, y, w, h, row = 0, rows = 1, align = 'center', cols = 10, prefix = '') {
    const chars = prefix + String(Math.max(0, Math.round(n)));
    if (!skin.image(name)) {
      label(chars, x, y, h * .8, 380, 'white', 'black', 4, 'detail', align);
      return;
    }
    const step = w * .88;
    const left = x - (align === 'right' ? chars.length : chars.length / 2) * step;
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      if (ch >= '0' && ch <= '9') sprite(name, left + i * step, y - h / 2, w, h, Number(ch), row, cols, rows);
      else label(ch, left + i * step + w * .4, y, h * .75, w, 'white', 'black', 3, 'detail');
    }
  }
  function gauge(value, t, side = 0, rank = 3, lower = false) {
    const x = 725, y = 184;
    const clearAt = NautsScore.clearThreshold(rank);
    const passed = value >= clearAt;
    // The base, tick marks and rainbow all use the same 80%, 70%, 60% order.
    const diffGroup = rank === 0 ? 2 : rank <= 2 ? 1 : 0;
    const baseRow = side * 3 + diffGroup;
    const clearSlot = Math.round(clearAt * 50) - 1;
    if (!sprite(gaugeDir + 'Gauge_Base', x, y, 1195, 84, 0, baseRow, 1, 9)) {
      box(x, y + 42, 1170, 44, '#361215', 13, 7);
    }
    const filled = Math.floor(value * 50 + 1e-6);
    const frame = still.matches ? 0 : Math.floor(t * 30) % 8;
    if (value >= 1 && sprite(gaugeDir + 'Rainbow', x + 6, y + 5, 1056, 77, 0, diffGroup * 8 + frame, 1, 24)) {
      g.save();
      if (lower) { g.translate(0, 452); g.scale(1, -1); }
      sprite(gaugeDir + 'Soul_Anime', 1737, 50, 212, 224, still.matches ? 0 : Math.floor(t * 14) % 8, 0, 8, 1);
      g.restore();
    } else {
      const light = skin.image(gaugeDir + 'Gauge_Light');
      for (let i = 0; i < filled; i++) {
        const yellow = i >= clearSlot;
        const px = x + 12 + i * 21;
        if (light) {
          const col = i === clearSlot ? 3 : yellow ? 4 : side;
          sprite(light, px, y + 12, 21, 66, col, 0, 6, 1);
        } else {
          const h = yellow ? 66 : 33;
          box(px, y + 78 - h, 20, h, yellow ? '#ffed00' : side ? '#34ecff' : '#ff4920');
        }
      }
      sprite(gaugeDir + 'Gauge_Base', x, y, 1195, 84, 0, 6 + diffGroup, 1, 9);
      if (filled > 0 && filled < 50 && skin.has(gaugeDir + 'Gauge_Light_Glow') && !still.matches) {
        alpha(.45 + .35 * Math.sin(t * 8), () =>
          sprite(gaugeDir + 'Gauge_Light_Glow', x + 7 + (filled - 1) * 21, y + 5, 30, 83,
            filled - 1 === clearSlot ? 2 : passed ? 3 : side, 0, 4, 1));
      }
    }
    const clearX = x + 12 + clearSlot * 21 - 94;
    sprite(gaugeDir + 'Gauge_Clear_Text', clearX, y + 2, 90, 40, 0, passed ? 1 : 0, 1, 2);
    if (!sprite(gaugeDir + 'Soul_Text', 1800, y + 4, 86, 85, 0, passed ? 1 : 0, 1, 3)) {
      label(Math.floor(value * 100) + '%', 1825, y + 32, 35, 150);
    } else if (value >= 1 && !still.matches) {
      alpha(.35 + .35 * Math.sin(t * 8), () =>
        sprite(gaugeDir + 'Soul_Text', 1800, y + 4, 86, 85, 0, 2, 1, 3));
    }
  }
  function scores(round, side, x, y) {
    if (!sprite(base + 'ScoreBoard/Base', x, y, 244, 160, 0, side, 1, 2)) {
      box(x, y + 5, 235, 150, '#111a', 23);
      ['良','可','不可','連打'].forEach((v,i) => label(v, x + 58, y + 30 + i * 33, 19, 80, 'white', 'black', 2));
    }
    [round.good,round.ok,round.miss,round.drumroll].forEach((v,i) =>
      digits(base + 'ScoreBoard/Number', v, x + 198, y + 30 + 33 * i, 20, 22, 0, 1, 'right'));
  }
  function player(r, st, t, side, a, hideCombo) {
    if (!sprite(mini + 'Background_' + (side + 1) + 'P', 0, 276, 499, 264)) box(0, 276, 499, 264, side ? '#46cadd' : '#ff6638');
    sprite(mini + 'Background_Score', 0, 276);
    digits(mini + 'Score', st.score, 272, 298, 39, 50, 0, 3, 'right');
    // Score addition pop floating above the score display
    a.scorePops = a.scorePops.filter(p => t - p.t < .42);
    for (const [i, p] of a.scorePops.entries()) {
      const age = t - p.t, u = clamp(age / .42);
      const py = (side ? 566 : 250) + (side ? 1 : -1) * (still.matches ? 0 : u * 56);
      if (i + 1 < a.scorePops.length && a.scorePops[i + 1].t - p.t < .18) continue;
      alpha(1 - clamp((u - .55) / .45), () =>
        digits(mini + 'Score', p.pts, 262, py, 28, 36, side ? 2 : 1, 3, 'right', 10, '+'));
    }
    if (!(r.chart.rank >= 0 && r.chart.rank <= 4 &&
        sprite(mini + 'CourseSymbol', 30, 353, 133, 90, 0, r.chart.rank, 1, 5))) {
      label(r.chart.name, 130, 390, 33, 230);
    }
    plate(0, 447, side, t);
    if (!sprite(mini + 'MiniTaiko', 310, 309, 180, 200, 0, 0, 1, 5)) box(321, 328, 157, 160, '#ffeab7', 80, 6);
    a.drums.forEach((time, i) => {
      if (t - time < .14) alpha(1 - (t - time) / .14, () =>
        sprite(mini + 'MiniTaiko', 310, 309, 180, 200, 0, [4,2,1,3][i], 1, 5));
    });
    if (r.combo > 0 && !hideCombo) {
      const pulse = still.matches ? 0 : Math.max(0, 1 - (t - a.lastGood) * 8);
      const w = Math.min(61, 144 / String(r.combo).length);
      scale(400, 394, 1 + .11 * pulse, () => {
        digits(mini + 'Combo_Number', r.combo, 400, 375, w, 70, r.combo < 10 ? 0 : r.combo < 100 ? 1 : 2, 3);
        if (!sprite(mini + 'Combo_MiniText', 333, 404)) label('コンボ', 400, 426, 22, 124);
      });
    }
  }
  function note(x, id, frame = 0) {
    const tail = id === 10;
    if (!sprite(notes + 'Normal/' + frame + '/' + id, x - (tail ? 83 : 98), center - 98) &&
        !sprite(notes + 'Normal/0/' + id, x - (tail ? 83 : 98), center - 98)) {
      const r = id === 2 || id === 3 ? 76 : 48;
      box(x - r, center - r, r * 2, r * 2, id >= 4 ? '#ffd730' : id % 2 ? '#4dced6' : '#ff5949', r, 8, '#fff5de');
    }
  }
  function seNoteRow(hits, i) {
    const n = hits[i];
    if (n.big) return n.rim ? 6 : 5;
    const prev = hits[i - 1], next = hits[i + 1];
    const closePrev = prev && n.time - prev.time < .18;
    const closeNext = next && next.time - n.time < .18;
    if (n.rim) return closeNext ? 3 : 4;
    if (!closeNext) return 0; // ドン
    if (!closePrev) return 1; // ド
    // Alternate ド / コ across consecutive face notes
    let run = 0;
    for (let j = i - 1; j >= 0 && !hits[j].rim && !hits[j].big && hits[j + 1].time - hits[j].time < .18; j--) run++;
    return run % 2 === 0 ? 1 : 2;
  }
  function track(r, t, beat, gogo, s, a, side) {
    const { bars, notes: hits, rolls } = r.chart;
    const speed = n => (s.constant ? 3.2 : n.speed) * 236;
    const x = n => judge + (n.time - t) * speed(n);
    const active = rolls[r.rollIndex];
    const rolling = active && t >= active.time && t < active.end && (!active.goal || r.hits < active.goal);
    if (!sprite(lane + 'Background_1P', start, 276, 1426, 264)) box(start, 276, 1426, 264, '#282529');
    if (gogo) alpha(.85, () => sprite(lane + 'GoGo', start, 276));
    const last = Math.max(...a.drums);
    if (t - last < .18) alpha(.62 * (1 - (t - last) / .18), () =>
      sprite(lane + (a.rim ? 'Blue' : 'Red'), start, 276));
    if (gogo && !still.matches) {
      const age = Math.max(0, t - a.gogoAt);
      alpha(ease(age / .12), () => {
        if (side) { g.translate(0, 2 * center); g.scale(1, -1); }
        sprite(lane + 'GoGoSoul', judge - 240, center - 300, 480, 600, Math.floor(age * 24) % 8, 0, 8, 1);
      });
    }
    g.save();
    g.beginPath();
    g.rect(start, 276, 1422, 264);
    g.clip();
    for (const bar of bars) {
      const px = x(bar);
      if (px >= start && px <= 1920 && !sprite(base + 'Bar', px, 288)) box(px, 288, 2, 198, '#ffffff88');
    }
    if (!sprite(notes + 'JudgementFrame', judge - 97, center - 97)) box(judge - 76, center - 76, 152, 152, '#ffffff28', 76, 6, '#aaa');
    for (let i = rolls.length - 1; i >= r.rollIndex; i--) {
      const roll = rolls[i], head = x(roll), tail = judge + (roll.end - t) * speed(roll);
      if (head > 2020 || tail < start - 100) continue;
      if (roll.goal) {
        if (head > judge) note(head, 10);
        else continue;
        sprite(base + 'SENotes', head - 65, 487, 130, 40, 0, roll.type === 9 ? 10 : 9, 1, 11);
      } else {
        const xx = Math.max(head, 360), w = Math.max(1, Math.min(2100, tail) - xx), id = roll.type === 6 ? 7 : 4;
        if (!sprite(notes + 'Normal/0/' + (id + 1), xx, center - 98, w, 196)) box(xx, center - 43, w, 86, '#ffb833');
        sprite(notes + 'Normal/0/' + (id + 2), tail, center - 98);
        note(head, id);
        // 連打 + stretched bar + ーっ!!
        sprite(base + 'SENotes', head - 65, 487, 130, 40, 0, 7, 1, 11);
        if (tail > head + 80) {
          sprite(base + 'SENotes_Rolling', head + 65, 487, Math.max(1, tail - head - 130), 40);
          sprite(base + 'SENotes', tail - 65, 487, 130, 40, 0, 8, 1, 11);
        }
      }
    }
    const face = still.matches ? 0 : gogo ? 2 : wrap(beat, 1) < .34 ? 1 : 0;
    for (let i = hits.length - 1; i >= r.index; i--) {
      const n = hits[i], nx = x(n);
      if (nx < start - 100 || nx > 2020) continue;
      const id = Number(n.rim) + 2 * Number(n.big);
      note(nx, id, face);
      sprite(base + 'SENotes', nx - 65, 487, 130, 40, 0, seNoteRow(hits, i), 1, 11);
    }
    if (rolling && active.goal) note(judge, 10);
    g.restore();
  }
  function syncActor(round, st, side, t, beat) {
    const a = actors[side];
    const before = st.gauge;
    const diff = st.sync(round);
    if (diff.added > 0) a.scorePops.push({ pts: diff.added, t });
    if (diff.rankUp >= 0) a.rankPop = { rank: diff.rankUp, t };
    if (diff.cleared) a.beats.clear = beat;
    if (before >= st.params.clearAt && st.gauge < st.params.clearAt) a.beats.clearOut = beat;
    if (diff.souled) a.beats.soul = beat;
    if (st.gauge !== before && st.gauge < 1) {
      scenery.warmGauge(side, st.gauge, st.params);
      const next = st.gauge + 1 / st.params.fullNotes;
      if (st.gauge < st.params.clearAt && next >= st.params.clearAt - 1e-9) warm('clearin');
      if (st.gauge >= st.params.clearAt && st.gauge - st.params.missPenalty / st.params.fullNotes < st.params.clearAt) {
        warm('clearout');
      }
      if (next >= 1 - 1e-9) warm('soulin');
    }
    if (round.combo < a.lastCombo && a.lastCombo >= 10) a.beats.cut = beat;
    a.lastCombo = round.combo;
  }
  function strike(round, st, side, t, z, previousFeedback) {
    const a = actors[side];
    a.drums[z] = t;
    a.rim = z === 0 || z === 3;
    const prevRoll = round.chart.rolls[round.rollIndex];
    const { beat } = Tja.timing(round.chart, t);
    syncActor(round, st, side, t, beat);
    const n = round.chart.notes[round.index - 1], f = round.feedback;
    if (!f || f === previousFeedback || f.time !== t || f.label === '不可') return;
    if (f.popped) {
      a.burst = t;
      a.beats.burst = beat;
      a.sparks.push({ t, id: 2, good: true, big: true });
    }
    if (f.ms != null) {
      a.lastGood = t;
      if (round.combo % 10 === 9) warm(st.gauge >= 1 ? '10combomax' : '10combo');
      if (round.combo % 50 === 0) a.comboTime = t;
      if (round.combo % 10 === 0) a.beats.combo = beat;
    }
    if (!f.balloon && prevRoll && !prevRoll.goal && t >= prevRoll.time && t < prevRoll.end && f.ms == null) {
      a.rollHold = { hits: round.hits, until: prevRoll.end + .55,
        start: a.rollHold?.roll === prevRoll ? a.rollHold.start : t, roll: prevRoll };
    }
    if (!f.balloon) {
      const big = f.ms != null && !!n?.big;
      const id = Number(a.rim) + 2 * Number(big);
      a.sparks.push({ t, id, good: f.label === '良', big });
    }
  }
  function advance(round, st, side, time) {
    const misses = round.miss;
    round.advance(time);
    if (round.miss !== misses) syncActor(round, st, side, time, Tja.timing(round.chart, time).beat);
  }
  function isBalloonPose(r, a, t, beat) {
    const roll = r.chart.rolls[r.rollIndex];
    const breaking = !!(roll?.goal && t >= roll.time && t < roll.end && r.hits < roll.goal);
    const broke = !breaking && a.burst > a.balloonMiss && beat - a.beats.burst < (skin.char.balloonBrokeMotionBeat || 1);
    const missed = !breaking && a.balloonMiss > a.burst && beat - a.beats.miss < (skin.char.balloonMissMotionBeat || 1);
    return { breaking, broke, missed, active: breaking || broke || missed, roll };
  }
  function effects(r, a, t, side, bpose) {
    const f = r.feedback;
    // Effects are positioned relative to the lane. Mirror only the effect
    // coordinates for the lower lane, keeping numbers and labels upright.
    const y = side ? 540 : 0;
    if (!still.matches && t >= a.gogoAt && t - a.gogoAt < .62) {
      const frame = Math.floor((t - a.gogoAt) / .62 * 30);
      g.save();
      if (side) { g.translate(0, 816); g.scale(1, -1); }
      // Black is transparent in these additive particle sheets.
      g.globalCompositeOperation = 'lighter';
      for (const px of [520, 810, 1100, 1390, 1680]) {
        sprite(fx + 'GoGoSplash', px - 140, -4, 280, 544, frame % 10, Math.floor(frame / 10), 10, 3);
      }
      g.restore();
    }
    a.sparks = a.sparks.filter(fx => t - fx.t < .65);
    if (!still.matches) for (const spark of a.sparks) {
      const age = t - spark.t;
      if (age < 0) continue;
      const u = clamp(age / .48);
      const endX = 1843, endY = side ? 590 : 226;
      const px = judge + (endX - judge) * u;
      const peak = side ? 245 : -260;
      const py = center + (endY - center) * u + peak * 4 * u * (1 - u);
      if (age < .24) {
        const i = Math.min(4, Math.floor(age * 21));
        const expRow = (spark.big ? 2 : 0) + (spark.good ? 0 : 1);
        sprite(fx + 'Hit_Explosion', judge - 195, center - 195, 390, 390, i, expRow, 5, 4);
        if (spark.big) alpha(1 - age / .24, () =>
          sprite(fx + 'Hit_Explosion_Big', judge - 195, center - 195, 390, 390, 0, spark.good ? 0 : 1, 1, 2));
        const faces = skin.image(fx + 'Hit_Effects');
        if (faces) {
          // Both 810px sheets have four 195px cells and trailing transparent padding.
          const w = faces.width === 810 ? 195 : faces.width / 4;
          alpha(1 - age / .24, () => g.drawImage(faces, expRow * w, 0, w, faces.height,
            judge - 98, center - 98, 196, 196));
        }
      }
      if (age < .48) {
        sprite(notes + 'Flying/' + spark.id, px - 98, py - 98);
      } else {
        const su = (age - .48) / .17;
        alpha(1 - su, () => {
          sprite(fx + 'Soul_Explosion', endX - 112, endY - 112, 224, 224, spark.good ? 0 : 1, 0, 2, 1);
          g.globalCompositeOperation = 'lighter';
          sprite(fx + 'FireWorks', endX - 128, endY - 128, 256, 256, Math.min(12, Math.floor(su * 13)), 0, 13, 1);
        });
      }
    }
    if (f && t - f.time < .32 && ['良','可','不可'].includes(f.label)) {
      const row = ['良','可','不可'].indexOf(f.label);
      const yy = side ? 489 : 210;
      const u = clamp((t - f.time) * 4);
      const lift = still.matches ? 0 : Math.sin(u * Math.PI) * 12;
      alpha(1 - clamp((t - f.time - .22) * 10), () => {
        if (!sprite(base + 'Judge', judge - 75, yy - lift, 150, 150, 0, row, 1, 3)) {
          label(f.label, judge, yy + 64, 53, 160, row === 0 ? '#ffce19' : 'white');
        }
      });
    }
    const roll = r.chart.rolls[r.rollIndex];
    const live = roll && t >= roll.time && t < roll.end && (!roll.goal || r.hits < roll.goal);
    const balloonY = side ? 271 : 185;
    if (bpose.breaking && roll?.goal) {
      const stage = Math.min(6, Math.floor(7 * r.hits / roll.goal));
      const pulse = still.matches || !f ? 0 : .08 * clamp(1 - (t - f.time) * 10);
      scale(815, balloonY + 180, 1 + pulse, () => sprite(pop + 'Balloon_Anime', 635, balloonY, 390, 360, 0, stage, 1, 8));
      if (!sprite(pop + 'Balloon_Base', 602, y + 32, 284, 254)) box(608, y + 60, 260, 155, '#fff5db', 64, 7);
      digits(pop + 'Balloon_Number', roll.goal - r.hits, 744, y + 144, 72, 86);
    } else if (bpose.missed) {
      sprite(pop + 'Balloon_Miss', 685, y + 108);
    } else if (t - a.burst < .78 && a.burst > a.balloonMiss && !live) {
      const age = t - a.burst;
      if (!still.matches && skin.has(fx + 'Balloon_Rainbow')) {
        const wipe = ease(age / .35);
        const fade = 1 - clamp((age - .42) / .36);
        const rb = skin.image(fx + 'Balloon_Rainbow');
        if (rb) alpha(fade, () => {
          const sw = Math.max(1, rb.width * wipe);
          if (side) { g.translate(0, 816); g.scale(1, -1); }
          g.drawImage(rb, 0, 0, sw, rb.height, 414, 0, 1500 * wipe, 630);
        });
      }
      if (age < .18 && !still.matches) {
        sprite(pop + 'Balloon_Anime', 635, balloonY, 390, 360, 0, 7, 1, 8);
      }
    } else if (a.rollHold && (!live || roll === a.rollHold.roll) && t < a.rollHold.until) {
      // The fan continues opening if the first hit lands just before the end of the roll.
      const age = Math.max(0, t - a.rollHold.start);
      const open = still.matches ? 4 : Math.min(4, Math.floor(age * 29));
      const fade = 1 - clamp((t - (a.rollHold.until - .2)) / .2);
      alpha(fade, () => {
        if (!sprite(pop + 'Roll_Base', 435, y + 8, 380, 240, 0, open, 1, 5)) box(480, y + 40, 285, 166, '#ffbc32', 76, 7);
        scale(624, y + 116, still.matches ? 1 : ease(age / .12), () => {
          digits(pop + 'Roll_Number', a.rollHold.hits, 624, y + 96, 90, 108);
          if (!sprite(pop + 'Roll_Text', 580, y + 168)) label('連打!!', 625, y + 182, 33, 152);
        });
      });
    } else if (t - a.comboTime < .95 && r.combo >= 50) {
      const u = (t - a.comboTime) / .95;
      const comboVal = Math.floor(r.combo / 50) * 50;
      const col = side ? 1 : 0;
      const frameRow = still.matches ? 2 : u < .05 ? 0 : u < .17 ? 1 : 2;
      alpha(still.matches ? 1 : Math.min(1, u * 24, (1 - u) * 10), () => {
        if (!sprite(pop + 'Combo_Base', 437, y + 4, 540, 230, col, frameRow, 2, 3)) {
          box(470, y + 36, 460, 150, '#ffefd0', 22, 8, '#c23');
        }
        if (frameRow) alpha(still.matches ? 1 : ease((u - .05) / .12), () => {
          digits(pop + 'Combo_Number', comboVal, 650, y + 118, 76, 90, col, 2, 'center');
          if (!sprite(pop + 'Combo_Text', 775, y + 128, 117, 46)) label('コンボ!', 825, y + 148, 32, 140, '#ff8b1b');
        });
      });
    }
    // ScoreRank milestone popup near character
    if (a.rankPop && t - a.rankPop.t < 1.1) {
      const ru = (t - a.rankPop.t) / 1.1;
      const sPop = still.matches ? 1 : .7 + .35 * ease(ru / .18) - .05 * ease((ru - .18) / .18);
      alpha(1 - clamp((ru - .75) / .25), () =>
        scale(135, y + 145, sPop, () =>
          sprite(base + 'ScoreRankSymbol', 55, y + 65, 160, 160, a.rankPop.rank, 0, 7, 1)));
    }
  }
  function pose(r, st, a, cue, bpose) {
    const { beat } = cue, cfg = skin.char;
    const age = name => Math.max(0, beat - a.beats[name]);
    const loop = (motion, beats) => ({ motion, beats, phase: wrap(beat / beats, 1) });
    const once = (motion, name, beats) => ({ motion, beats, phase: clamp(age(name) / beats) });
    if (bpose.broke) return once('balloon_broke', 'burst', cfg.balloonBrokeMotionBeat || 1);
    if (bpose.missed) return once('balloon_miss', 'miss', cfg.balloonMissMotionBeat || 1);
    if (bpose.breaking) return { motion: 'balloon_breaking', beats: Infinity, phase: clamp(r.hits / bpose.roll.goal) };
    const full = st.gauge >= 1, cleared = st.gauge >= st.params.clearAt;
    const soul = cfg.soulInMotionBeat || 2, clear = cfg.clearInMotionBeat || 1.5;
    const gogo = cfg.goGoStartMotionBeat || 2, cut = cfg.comboCutMotionBeat || 2;
    const combo = full ? cfg.combo10MaxMotionBeat || 2 : cfg.combo10MotionBeat || 1.5;
    if (full && age('soul') < soul) return once('soulin', 'soul', soul);
    if (cleared && age('clear') < clear) return once('clearin', 'clear', clear);
    const clearOut = cfg.clearOutMotionBeat || clear;
    if (!cleared && age('clearOut') < clearOut && skin.frames(skin.charPath + '/clearout').length) {
      return once('clearout', 'clearOut', clearOut);
    }
    if (cue.gogo && age('gogo') < gogo) return once('gogostart', 'gogo', gogo);
    if (age('cut') < cut) return once('combocut', 'cut', cut);
    if (r.combo && age('combo') < combo) return once(full ? '10combomax' : '10combo', 'combo', combo);
    if (cue.gogo) return loop('gogo', cfg.goGoMotionMotionBeat || 4);
    if (r.feedback?.label === '不可' && beat - Tja.timing(r.chart, r.feedback.time).beat < 2) {
      return loop('miss_loop', cfg.missLoopMotionBeat || 1);
    }
    return cleared ? loop('clear', cfg.clearMotionBeat || 2) : loop('normal', cfg.normalMotionBeat || 4);
  }
  function actor(r, st, a, side, t, cue, bpose, rate) {
    const { motion, phase, beats } = pose(r, st, a, cue, bpose);
    if (!still.matches && !bpose.active) {
      // Decode the return to a looping motion before a brief gesture ends.
      // The destination is the current beat of that loop, not frame zero.
      const next = pose(r, st, a, Tja.timing(r.chart, t + .12 * rate), bpose);
      if (next.motion !== motion) {
        const frames = skin.frames(skin.charPath + '/' + next.motion);
        const i = Math.floor(next.phase * frames.length);
        if (frames.length && a.lookahead !== frames[i]) {
          a.lookahead = frames[i];
          skin.preload(frames.slice(i, i + 4));
        }
      } else a.lookahead = null;
    }
    character(motion, still.matches ? 0 : phase, 'ensoGame', side, bpose.active, beats * 60 / (cue.bpm * rate));
    puchi(t, 'ensoGame', side, bpose.active);
  }
  function trainingOverlay(s, time) {
    const root = '11.TrainingMode/';
    if (!sprite(root + 'BottomPanel/Background', 0, 540, 1920, 540)) return false;
    sprite(root + 'SidePanel/Background', 0, 540, 500, 540);
    const r = s.rounds[0];
    const total = Math.max(1, r.good + r.ok + r.miss);
    const pct = Math.round((r.good + r.ok * .5) / total * 100);
    digits(root + 'SidePanel/HitPercentage_Number', pct, 310, 650, 54, 70, 0, 1, 'right');
    [r.good, r.ok, r.miss].forEach((n, i) =>
      digits(root + 'SidePanel/Judge_Number', n, 380, 745 + i * 62, 52, 50, 0, 1, 'right'));
    const curMeasure = r.chart.measures.findLastIndex(m => m <= time) + 1 || 1;
    digits(root + 'SidePanel/Measure_Number', curMeasure, 240, 990, 30, 36, 0, 1, 'right');
    digits(root + 'SidePanel/Measure_Mini_Number', r.chart.measures.length, 390, 990, 24, 30, 0, 1, 'right');
    const prog = clamp(time / Math.max(.01, s.end));
    sprite(root + 'BottomPanel/Progress_Bar_Base', 250, 780, 1420, 60);
    const barImg = skin.image(root + 'BottomPanel/Progress_Bar');
    if (barImg) g.drawImage(barImg, 0, 0, barImg.width * prog, 60, 277, 780, 1366 * prog, 60);
    label('速度 ×' + s.rate.toFixed(2) + '　F4 通常演奏', 960, 1020, 30, 680, 'white', '#1d1414', 4);
    return true;
  }
  function draw(s, time) {
    const cues = s.rounds.map(r => Tja.timing(r.chart, time));
    // Detect gogo edges and missed balloons
    s.rounds.forEach((r, i) => {
      const a = actors[i], cue = cues[i];
      const next = r.chart.rolls[r.rollIndex];
      if (next?.goal && next !== a.nextBalloon && next.time - time < .45) {
        a.nextBalloon = next;
        warm('balloon_breaking', 12);
        warm('balloon_broke');
        warm('balloon_miss');
      }
      if (!cue.gogo && !a.nextGogo && Tja.timing(r.chart, time + .35).gogo) {
        a.nextGogo = true;
        warm('gogostart');
        skin.preload([fx + 'GoGoSplash', lane + 'GoGo', lane + 'GoGoSoul']);
      }
      if (cue.gogo && !a.wasGogo) {
        a.nextGogo = false;
        a.gogoAt = time;
        a.beats.gogo = cue.beat;
      }
      a.wasGogo = cue.gogo;
      const roll = r.chart.rolls[r.rollIndex - 1];
      if (roll?.goal && roll.end <= time && a.burst < roll.time && a.balloonMiss < roll.time) {
        a.balloonMiss = roll.end;
        a.beats.miss = Tja.timing(r.chart, roll.end).beat;
      }
    });
    const clock = Math.max(0, time - s.start);
    box(0, 0, 1920, 1080, '#d12e33');
    const inTraining = s.practice && s.players === 1 && skin.has('11.TrainingMode/BottomPanel/Background');
    scenery.draw(clock, cues[0].beat, s.trackers[0].gauge, s.trackers[1]?.gauge);
    if (inTraining) trainingOverlay(s, time);
    const bposes = s.rounds.map((r, i) => isBalloonPose(r, actors[i], time, cues[i].beat));
    s.rounds.forEach((r, i) => {
      if (!bposes[i].active) actor(r, s.trackers[i], actors[i], i, time, cues[i], bposes[i], s.rate);
      if (s.showScoreBoard) scores(r, i, 8, i ? 827 : 85);
    });
    label(s.song.title, 1879, 86, 53, 807, 'white', 'black', 6, 'EnsoTitle', 'right');
    sprite(base + 'Genre/Bar', 1587, 103);
    label(s.song.group, 1735, 143, 25.5, 284, 'white', '#353032', 3, 'EnsoGenre');
    s.rounds.forEach((r, side) => {
      g.save();
      if (side) g.translate(0, 628);
      gauge(s.trackers[side].gauge, clock, side, r.chart.rank, side === 1);
      g.restore();
      g.save();
      if (side) g.translate(0, 264);
      track(r, time, cues[side].beat, cues[side].gogo, s, actors[side], side);
      player(r, s.trackers[side], time, side, actors[side], bposes[side].active);
      g.restore();
    });
    s.rounds.forEach((r, side) => {
      if (bposes[side].active) {
        actor(r, s.trackers[side], actors[side], side, time, cues[side], bposes[side], s.rate);
      }
      g.save();
      if (side) g.translate(0, 264);
      effects(r, actors[side], time, side, bposes[side]);
      g.restore();
    });
    target(0, 0, 1920, 1080, 'pause');
  }
  function pauseMenu(index, t) {
    const panel = base + 'Pause/Panel';
    if (!sprite(panel, 0, 0, 1920, 1080)) {
      box(0, 0, 1920, 1080, '#0c0a20a6');
      return false;
    }
    for (let i = 0; i < 3; i++) {
      const y = 335 + i * 162;
      const sheet = i === index ? base + 'Pause/Select_Bar' : base + 'Pause/bar';
      sprite(sheet, 310, y, 1300, 150, 0, i, 1, 3);
      target(450, y + 15, 940, 120, 'pick', i);
    }
    return true;
  }
  return { draw, advance, strike, prepare, reset, gauge, digits, pauseMenu };
}

// One shared transport, with an independent judgement stream for each player.
function createNautsGame(s, skin, view, sound, setRunning) {
  const stage = createNautsStage(skin, view);
  const clock = createTjaTransport();
  let position, buffer;
  function stop() {
    clock.stop();
    setRunning(false);
  }
  function resolveCharts() {
    const list = (s.chosenCharts && s.chosenCharts.length >= s.players)
      ? s.chosenCharts : s.chosen;
    return list.slice(0, s.players).map(i => s.charts[Math.max(0, Math.min(s.charts.length - 1, i))]);
  }
  function start(wave) {
    buffer = wave;
    const charts = resolveCharts();
    const measure = s.practice ? Math.min(s.measure, charts[0].measures.length - 1) : 0;
    const startAt = charts[0].measures[measure];
    const selected = charts.map(chart => NautsSongs.practiceChart(chart, measure, startAt));
    const first = Math.min(...selected.flatMap(c => [c.notes[0]?.time ?? Infinity, c.rolls[0]?.time ?? Infinity]));
    position = measure ? startAt - 1.35 * s.rate : Math.min(0, first - 1.35 * s.rate);
    s.start = position;
    s.end = Math.max(buffer.duration, ...selected.flatMap(c => [(c.notes.at(-1)?.time ?? 0) + .5, c.rolls.at(-1)?.end ?? 0]));
    s.rounds = selected.map(c => new Tja.Round(c));
    s.trackers = selected.map(c => NautsScore.createTracker(c));
    stage.reset();
    setRunning(false, true);
    resume();
  }
  function resume() {
    clock.start(buffer, sound.output, position, s.rate);
    setRunning(true);
  }
  function pause() {
    position = Math.min(s.end, clock.time());
    s.rounds.forEach((r, i) => stage.advance(r, s.trackers[i], i, position));
    stop();
    sound.cue('EnsoGame/Pause');
  }
  function tick() {
    const sample = clock.frame(s.end);
    position = sample.position;
    s.rounds.forEach((r, i) => stage.advance(r, s.trackers[i], i, sample.advanceTo));
    if (sample.advanceTo < s.end) return false;
    stop();
    return true;
  }
  function strike(side, z, timestamp) {
    const t = clock.time(timestamp), r = s.rounds[side];
    if (!r || t > s.end) return;
    const combo = r.combo, pops = r.balloons, previousFeedback = r.feedback;
    r.strike(t, z === 0 || z === 3);
    stage.strike(r, s.trackers[side], side, t, z, previousFeedback);
    if (r.balloons > pops) sound.cue('Taiko/Balloon');
    if (r.combo > combo && (r.combo === 50 || r.combo % 100 === 0)) {
      sound.cue('EnsoGame/Combo/' + (side + 1) + 'P/' + r.combo);
    }
  }
  // Let the last effects finish after the audio stops. Never advance judgement here.
  function draw(tail = 0) { stage.draw(s, position + tail * s.rate); }
  return {
    prepare: song => stage.prepare(song, resolveCharts().map(chart => chart.rank)),
    start, resume, pause, stop, tick, strike, draw,
    gauge: stage.gauge, pauseMenu: stage.pauseMenu
  };
}
