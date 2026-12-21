// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

'use strict';

// Results are session-local. A practice run never replaces a regular best.
function nautsOutcome(round, tracker) {
  if (round.chart.notes.length && round.miss === 0) return round.ok ? 'FullCombo' : 'DondaFullCombo';
  const gauge = tracker ? tracker.gauge : round.gauge;
  const clearAt = tracker ? tracker.params.clearAt : Tja.clear;
  return gauge >= clearAt ? 'Clear' : 'Failed';
}

function createNautsResult(skin, view, sound, game) {
  const { g, still, sprite, label, ease, clamp, box, alpha, scale, target, character, puchi, plate } = view;
  const root = '05.Result/', end = '04.EnsoGame/End/';
  const panels = ['Panel','Header','Background','Judge_Number','Score_Number','CourseSymbol',
    'BestScore_Plate','BestScore_Number'].map(n => root + n);
  const awards = ['ScoreRank','Crown','Crown_Effect','Speech_Balloon','Speech_Balloon_Text',
    'Background_Clear'].map(n => root + n);
  let normalLayers = [], clearLayers = [], bloom = null;
  let scoreSound = false, done = false, summary = '', skipOffset = 0, run = 0;
  let resultWarmed = false, revealWarmed = false;
  let speechCols = [0, 0], bestDiffs = [0, 0], finalData = [];
  async function loadBackgrounds(players) {
    const id = ++run;
    const folder = root + 'Background';
    const [list, bloomAnime] = await Promise.all([
      Promise.all(skin.folders(folder).filter(k => /^\d+$/.test(k)).map(async k => {
        const dir = folder + '/' + k;
        const cfg = await skin.json(dir + '/Config');
        const pick = async scene => {
          const section = dir + '/' + scene;
          const specific = section + '_' + players + 'P';
          const shared = skin.list(section).length ? section : section + '_1P';
          return NautsMotion.load(skin, skin.list(specific).length ? specific : shared);
        };
        const [normal, clear] = await Promise.all([pick('Normal'), pick('Clear')]);
        return { cfg, normal, clear };
      })),
      NautsMotion.load(skin, root + 'Player_Bloom', 'BloomAnime')
    ]);
    if (id !== run) return;
    normalLayers = list.filter(m => m.normal).map(m => ({ cfg: m.cfg, motion: m.normal }));
    clearLayers = list.filter(m => m.clear).map(m => ({ cfg: m.cfg, motion: m.clear }));
    bloom = bloomAnime;
  }
  function prepare(s) {
    scoreSound = done = resultWarmed = revealWarmed = false;
    skipOffset = 0;
    normalLayers = []; clearLayers = []; bloom = null;
    loadBackgrounds(s.players);
    skin.preload(['Chara','Clear_Text','Text','FullCombo_Text','DondaFullCombo_Text','DondaFullCombo_Background','Fan','Star']
      .map(n => end + n).concat(panels, awards));
    const outcomes = s.rounds.map((r, i) => nautsOutcome(r, s.trackers?.[i]));
    const hasCombo = outcomes.some(o => o.endsWith('Combo'));
    s.endingDuration = hasCombo ? 3.5 : 2.3;
    sound.cue('EnsoGame/End/' + outcomes[0]);
    sound.preload(['BGM/Result','Result/ScoreDon']);
    bestDiffs = [0, 0];
    finalData = s.rounds.map((r, i) => {
      const tr = s.trackers?.[i];
      const score = tr ? tr.score : r.score;
      const gauge = tr ? tr.gauge : r.gauge;
      const outcome = outcomes[i];
      const rank = NautsScore.scoreRank(score);
      const before = s.song.best.get(r.chart.rank);
      if (!s.practice && s.rate === 1 && (!before || before.score < score)) {
        if (before) bestDiffs[i] = score - before.score;
        s.song.best.set(r.chart.rank, {
          score, good: r.good, ok: r.ok, miss: r.miss, combo: r.maxCombo,
          clear: outcome !== 'Failed', total: r.chart.notes.length
        });
      }
      speechCols[i] = outcome === 'DondaFullCombo' ? 0 : Math.floor(Math.random() * 3);
      return { score, gauge, outcome, rank };
    });
    summary = s.rounds.map((r, i) => {
      const d = finalData[i];
      return (i + 1) + 'P　' + r.chart.name + '　' + d.score + ' 点　良 ' + r.good + '　可 ' + r.ok +
        '　不可 ' + r.miss + '　連打 ' + r.drumroll + '　最大コンボ ' + r.maxCombo + '　風船 ' + r.balloons;
    }).join('　');
    return summary;
  }
  function warmResult() {
    // Stage animations may have evicted the result textures during the ending.
    // Refresh them at the fade, including the stamps shown by an early skip.
    if (resultWarmed) return;
    resultWarmed = true;
    skin.preload(panels.concat(skin.frames(skin.charPath + '/result_loop').slice(0, 8), awards));
    for (const layer of normalLayers) layer.motion.preload();
  }
  function ending(s, t) {
    const total = still.matches ? .35 : (s.endingDuration || 2.3);
    if (t >= total - .45) warmResult();
    const hasChara = skin.has(end + 'Chara');
    for (const [i, r] of s.rounds.entries()) {
      const tr = s.trackers?.[i];
      const result = nautsOutcome(r, tr), y = 398 + i * 264;
      const combo = result.endsWith('Combo');
      const pass = result !== 'Failed';
      // Stage 1: クリア成功 / クリア失敗
      const s1End = combo ? 1.45 : total;
      if (t < s1End) {
        const u = still.matches ? 1 : ease(t / .35);
        const hop = still.matches ? 0 : Math.sin(t * 10) * 10;
        if (hasChara) {
          const lx = 740, rx = 1660;
          const row = pass ? 0 : 1;
          const colL = pass ? (still.matches ? 0 : (Math.floor(t * 6) % 2) * 2) : 4;
          const colR = pass ? colL + 1 : 5;
          sprite(end + 'Chara', lx - 100, y - 125 - (1 - u) * 140 + (pass ? hop : 0), 200, 250, colL, row, 6, 3);
          sprite(end + 'Chara', rx - 100, y - 125 - (1 - u) * 140 + (pass ? hop : 0), 200, 250, colR, row, 6, 3);
        }
        scale(1208, y, .55 + .45 * u, () => {
          const drew = pass
            ? (sprite(end + 'Clear_Text', 908, y - 65, 600, 130) || sprite(end + 'Text', 808, y - 75, 800, 150, 0, 1, 1, 2))
            : sprite(end + 'Text', 808, y - 75, 800, 150, 0, 0, 1, 2);
          if (!drew) label(pass ? 'クリア成功' : 'クリア失敗', 1208, y, 86, 800);
        }, 1);
      } else if (combo) {
        // Stage 2: フルコンボ!! / ドンダフルコンボ!! with fans & gold band
        const age = t - 1.45;
        const p = still.matches ? 1 : ease(age / .32);
        if (result === 'DondaFullCombo') {
          const bw = 1422 * p;
          const bg = skin.image(end + 'DondaFullCombo_Background');
          if (bg) g.drawImage(bg, 0, 0, bg.width, bg.height, 498 + (1422 - bw) / 2, 278 + i * 264, bw, 240);
          else box(498 + (1422 - bw) / 2, 278 + i * 264, bw, 240, '#f4b81a');
        }
        const fanRow = Math.min(5, Math.floor(age * 16));
        sprite(end + 'Fan', 516, y - 110, 350, 220, 0, fanRow, 2, 6);
        sprite(end + 'Fan', 1554, y - 110, 350, 220, 1, fanRow, 2, 6);
        if (hasChara) {
          sprite(end + 'Chara', 475, y - 120, 200, 250, 4, 2, 6, 3);
          sprite(end + 'Chara', 1735, y - 120, 200, 250, 5, 2, 6, 3);
        }
        const isDfc = result === 'DondaFullCombo';
        const tw = isDfc ? 1000 : 800, th = 200;
        const flash = still.matches ? 0 : Math.max(0, 1 - age / .35);
        scale(1208, y, isDfc ? .85 + .15 * p : .9 + .1 * p, () => {
          if (!sprite(end + result + '_Text', 1208 - tw / 2, y - th / 2, tw, th, 0, 0, 1, 2)) {
            label(isDfc ? 'ドンダフルコンボ!!' : 'フルコンボ!!', 1208, y, 86, 860, '#fff27a');
          }
          if (flash > 0) alpha(flash, () => sprite(end + result + '_Text', 1208 - tw / 2, y - th / 2, tw, th, 0, 1, 1, 2));
        });
        if (!still.matches) {
          for (let j = 0; j < 26; j++) {
            const px = 520 + (j * 593 + Math.sin(age * 4 + j) * 40) % 1360;
            const py = 278 + i * 264 + ((j * 97 + age * 210) % 240);
            if (j % 3 === 0 && skin.has(end + 'Star')) {
              sprite(end + 'Star', px - 24, py - 24, 48, 48);
            } else {
              g.save();
              g.translate(px, py);
              g.rotate(age * (3 + j % 5) + j);
              box(-8, -4, 16, 8, ['#fff284','#ff5244','#20b6f0','#c48af9'][j % 4]);
              g.restore();
            }
          }
        }
      }
    }
    // Fade to black at end of ending sequence
    if (!still.matches && t > total - .45) {
      alpha((t - (total - .45)) / .45, () => box(0, 0, 1920, 1080, '#000'));
    }
  }
  function digits(score, x, y, big) {
    const str = String(Math.max(0, Math.round(score)));
    const w = big ? Math.min(70, 419 / str.length) : 39;
    const start = x - str.length * w * .88 * (big ? .5 : 1);
    const path = root + (big ? 'Score_Number' : 'Judge_Number');
    const sheet = skin.image(path);
    if (!sheet) {
      label(str, x, y, big ? 75 : 49, big ? 350 : 160, 'white','black',5,'detail',big ? 'center' : 'right');
      return;
    }
    // The second score row is an optional overlay, not the lower half of a digit.
    const rows = big && sheet.height > 2 * (sheet.width / 10) ? 2 : 1;
    for (let j = 0; j < str.length; j++) {
      const dx = start + j * w * .88;
      if (big) {
        for (let row = 0; row < rows; row++) sprite(sheet, dx, y - 41, w, 85, Number(str[j]), row, 10, rows);
      } else sprite(path, dx, y - 25, w, 50, Number(str[j]), 0, 10, 1);
    }
  }
  function panel(r, d, side, t) {
    const { outcome: result, score, gauge, rank } = d;
    const pass = result !== 'Failed';
    const u = ease((t - .2) / .7);
    const duration = still.matches ? 0 : t;
    const dx = side * 956;
    if (!sprite(root + 'Panel', dx, 0, 960, 1080, side, 0, 2, 1)) {
      box(dx + 40, 195, 888, 789, side ? '#43c7d8' : '#f85838', 43, 12);
      box(dx + 61, 264, 845, 340, '#fff9ef');
      label('スコア', dx + 275, 294, 34, 305);
      ['良','可','不可','連打数','最大コンボ数'].forEach((v, i) =>
        label(v, dx + 628, 312 + i * 62, 30, 237));
    }
    if (!(r.chart.rank >= 0 && r.chart.rank <= 4 &&
        sprite(root + 'CourseSymbol', dx + 28, 148, 272, 96, r.chart.rank, 0, 5, 1))) {
      label(r.chart.name, dx + 184, 200, 32, 285);
    }
    g.save();
    g.translate(dx + 55, 192);
    g.scale(.695, .695);
    g.translate(-725, -184);
    game.gauge(gauge * u, duration, side, r.chart.rank);
    g.restore();
    const scaleUp = still.matches ? 1 : 1 + .08 * Math.sin(Math.PI * clamp((t - .9) * 5));
    scale(dx + 284, 362, scaleUp, () => digits(score * u, dx + 284, 362, true));
    [r.good, r.ok, r.miss, r.drumroll, r.maxCombo].forEach((n, i) => {
      const a = ease((t - .28 - i * .09) / .34);
      digits(n * a, dx + 876, 312 + i * 62, false);
    });
    if (bestDiffs[side] > 0 && t >= 1.1) {
      sprite(root + 'BestScore_Plate', dx + 56, 392, 438, 54);
      const str = '+' + bestDiffs[side];
      const img = skin.image(root + 'BestScore_Number');
      if (img) {
        for (let k = 0; k < str.length; k++) {
          const ch = str[k];
          if (ch >= '0' && ch <= '9') sprite(img, dx + 455 - (str.length - k) * 14, 410, 15, 18, Number(ch), 0, 10, 1);
        }
      } else {
        label(str, dx + 450, 419, 20, 140, 'white', '#221515', 3, 'detail', 'right');
      }
    }
    // ScoreRank stamp (t >= 1.45 s)
    const hasScoreRank = rank >= 0 && t >= 1.45;
    if (hasScoreRank) {
      const rp = ease((t - 1.45) / .24);
      const shineRow = still.matches ? 0 : Math.floor((t - 1.45) * 6) % 4;
      scale(dx + 196, 484, still.matches ? 1 : 1.4 - .4 * rp, () =>
        sprite(root + 'ScoreRank', dx + 81, 386, 230, 195, rank, shineRow, 7, 4));
    }
    // Crown stamp (t >= 1.70 s)
    if (pass && t >= 1.7) {
      const cp = ease((t - 1.7) / .25);
      const cx = rank >= 0 ? dx + 372 : dx + 284;
      scale(cx, 488, still.matches ? 1 : 1.4 - .4 * cp, () => {
        g.save();
        g.translate(cx, 488);
        g.rotate(duration * .72);
        sprite(root + 'Crown_Effect', -150, -150);
        g.restore();
        const medal = result === 'DondaFullCombo' ? 2 : result === 'FullCombo' ? 1 : 0;
        if (!sprite(root + 'Crown', cx - 85, 408, 170, 160, medal, Math.floor(duration * 6) % 4, 3, 4)) {
          label('クリア', cx, 488, 54, 240, '#fff179');
        }
      });
    }
    // Sakura bloom behind character after sunrise (t >= 2.0 s)
    if (pass && t >= 2.0 && bloom) {
      bloom.loop(g, still.matches ? 1 : t - 2.0, dx - 15, 555);
    }
    const cfg = skin.char;
    const afterReveal = t >= 2.0;
    let motion = 'result_loop', loopMs = cfg.resultLoopTime || 500, motionTime = t;
    if (afterReveal) {
      motionTime -= 2;
      if (pass) {
        motion = 'result_clear_loop'; loopMs = cfg.resultClearLoopTime || 650;
      } else {
        const failIn = (cfg.resultFailedInTime || 200) / 1000;
        if (t - 2.0 < failIn) { motion = 'result_failed_in'; loopMs = cfg.resultFailedInTime || 200; }
        else { motion = 'result_failed_loop'; loopMs = cfg.resultFailedLoopTime || 500; motionTime -= failIn; }
      }
    }
    character(motion, still.matches ? 0 : (motionTime * 1000 / loopMs) % 1, 'result', side);
    puchi(duration, 'result', side);
    if (t >= 2.05) {
      const bp = ease((t - 2.05) / .22);
      const row = result.endsWith('Combo') ? 0 : pass ? 1 : gauge >= .62 ? 2 : 3;
      const col = speechCols[side];
      const bx = side ? 1035 : 415, by = 580, bw = 470, bh = 306;
      scale(bx + bw / 2, by + bh / 2, bp, () => {
        scale(bx + bw / 2, by + bh / 2, side ? -1 : 1, () =>
          sprite(root + 'Speech_Balloon', bx, by, bw, bh, 0, row, 1, 4), 1);
        if (!sprite(root + 'Speech_Balloon_Text', bx, by, bw, bh, col, row, 3, 4)) {
          label(pass ? 'クリア！' : 'もう一度挑戦！', bx + bw / 2, by + bh / 2, 41, 400);
        }
      });
    }
    plate(side ? 1546 : 36, 886, side, duration);
  }
  function draw(s, age) {
    warmResult();
    // Skip the tally without freezing the new scene until wall time catches up.
    const t = still.matches ? 2.6 : age + skipOffset;
    const pass = finalData.some(d => d.outcome !== 'Failed');
    if (!revealWarmed && t >= 1.05) {
      revealWarmed = true;
      skin.preload(awards);
      const motions = [];
      if (pass) {
        motions.push('result_clear_loop');
        for (const layer of clearLayers) layer.motion.preload();
        bloom?.preload();
      }
      if (finalData.some(d => d.outcome === 'Failed')) motions.push('result_failed_in', 'result_failed_loop');
      skin.preload(motions.flatMap(name => skin.frames(skin.charPath + '/' + name).slice(0, 8)));
    }
    // Normal red Mt. Fuji background shown immediately
    if (!sprite(root + 'Background', 0, 0, 1920, 1080, 0, 0, 1, 2)) box(0, 0, 1920, 1080, '#e43f2b');
    for (const { motion } of normalLayers) {
      motion.loop(g, still.matches ? 2 : t);
    }
    // Clear sunrise blue Mt. Fuji fades in at t >= 2.0 s with its own clock starting at 0
    if (pass && t >= 2.0) {
      const ct = still.matches ? 2 : t - 2.0;
      alpha(still.matches ? 1 : ease(ct / .45), () => {
        sprite(root + 'Background_Clear', 0, 0, 1920, 1080);
        for (const { cfg, motion } of clearLayers) {
          if (cfg.stopAfterClearAnime) motion.draw(g, Math.min(motion.length - 1, ct * motion.fps));
          else motion.loop(g, ct, 0, 0, cfg.clearBgInEndFrame || 0);
        }
      });
    }
    sprite(root + 'Header', 0, 0, 1920, 172);
    label(s.song.title, 960, 78, 55, 1360, 'white', 'black', 7, 'ResultTitle');
    if (!scoreSound && t >= .95) { sound.cue('Result/ScoreDon'); scoreSound = true; }
    s.rounds.forEach((r, i) => panel(r, finalData[i] || { outcome: 'Failed', score: r.score, gauge: r.gauge, rank: -1 }, i, t));
    done = t >= 2.35;
    if (!still.matches && t < .35) {
      alpha(1 - t / .35, () => box(0, 0, 1920, 1080, '#000'));
    }
    if (!done) target(0, 0, 1920, 1080, 'show');
    else alpha(ease((t - 2.35) * 4), () => {
      for (let i = 0; i < 2; i++) {
        const focus = i === s.index, x = 1430 + i * 240;
        box(x, 1002, 210, 52, focus ? '#ffea39' : '#ffffffd8', 26, focus ? 6 : 4);
        label(i ? 'もう一度' : '選曲へ', x + 105, 1028, 28, 175, '#151313', 'white', 2);
        target(x, 1002, 210, 52, 'pick', i);
      }
    });
  }
  function skip(age) {
    if (done) return false;
    skipOffset = Math.max(0, 2.6 - age);
    return true;
  }
  return { prepare, ending, draw, skip };
}
