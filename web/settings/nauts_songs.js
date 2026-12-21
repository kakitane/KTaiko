// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

'use strict';

// Read inexpensive metadata first. Only the current song needs a decoded waveform.
const NautsSongs = (() => {
  const types = ['すべての曲', 'ポップス', 'キッズ', 'アニメ', 'ボーカロイド™曲', 'ゲームミュージック',
    'ナムコオリジナル', 'クラシック', 'バラエティ', 'その他'];
  const courseNames = ['easy', 'normal', 'hard', 'oni', 'edit'];
  const rankThresholds = [500000, 600000, 700000, 800000, 900000, 950000, 1000000];
  const filespec = /\.(ogg|wav|mp3|m4a|flac|opus)$/i;
  const compare = new Intl.Collator('ja', { numeric: true }).compare;
  function genre(name) {
    if (!name) return 0;
    const i = types.indexOf(name);
    if (i >= 1 && i <= 8) return i;
    const match = [/pop|ポップ/i, /kids|キッズ/i, /anime|アニメ/i, /vocal|ボーカロイド|初音/i,
      /game|ゲーム/i, /namco|ナムコ/i, /classic|クラシック/i, /variety|バラエティ/i].findIndex(r => r.test(name));
    return match < 0 ? 0 : match + 1;
  }
  function scoreRank(score) {
    let rank = -1;
    for (let i = 0; i < rankThresholds.length; i++) if (score >= rankThresholds[i]) rank = i;
    return rank;
  }
  function header(text) {
    const meta = Object.create(null);
    for (const line of text.split(/\r?\n/)) {
      if (/^\s*#START/i.test(line)) break;
      const m = line.match(/^\s*#?([a-z\d]+)\s*:\s*(.+)/i);
      if (m) meta[m[1].toUpperCase()] = m[2].split('//')[0].trim();
    }
    return meta;
  }
  function extractLevels(text) {
    const levels = [null, null, null, null, null];
    let rank = 3, level = null, inCourse = false;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.split('//')[0].trim();
      if (!line) continue;
      if (/^#START\b/i.test(line)) { inCourse = true; continue; }
      if (/^#END\b/i.test(line)) {
        if (rank >= 0 && rank <= 4 && level !== null) levels[rank] = level;
        inCourse = false; level = null; continue;
      }
      if (inCourse) continue;
      const m = line.match(/^([A-Z]+)\s*:\s*(.+)/i);
      if (!m) continue;
      const key = m[1].toUpperCase(), val = m[2].trim();
      if (key === 'COURSE') {
        rank = /^\d$/.test(val) ? Number(val) : courseNames.indexOf(val.toLowerCase());
      } else if (key === 'LEVEL') {
        const n = Number(val);
        level = Number.isFinite(n) && n > 0 ? n : null;
      }
    }
    return levels;
  }
  const pathOf = file => (file.webkitRelativePath || file.name).replaceAll('\\', '/').normalize('NFC');
  const dirOf = name => name.slice(0, name.lastIndexOf('/') + 1);
  function resolve(dir, relative) {
    const parts = [];
    for (const s of (dir + relative.replaceAll('\\','/')).split('/')) {
      if (s === '..') parts.pop();
      else if (s && s !== '.') parts.push(s);
    }
    return parts.join('/').normalize('NFC').toLowerCase();
  }
  async function scan(files, cancelled = () => false) {
    const scores = files.filter(f => /\.tja$/i.test(f.name));
    if (!scores.length) throw new Error('TJA と音源を一緒に選んでください');
    const boxes = new Map(), audio = new Map(), songs = [], errors = [];
    for (const file of files) {
      const path = pathOf(file).toLowerCase();
      if (filespec.test(path)) audio.set(path, file);
      if (file.name.toLowerCase() === 'box.def' && file.size < 65536) {
        boxes.set(dirOf(path), header(Tja.decode(await file.arrayBuffer())));
      }
    }
    for (let i = 0; i < scores.length; i += 12) {
      if (cancelled()) break;
      await Promise.all(scores.slice(i, i + 12).map(async file => {
        try {
          if (file.size > 4194304) throw new Error('譜面が大きすぎます');
          const path = pathOf(file), dir = dirOf(path), d = dir.toLowerCase();
          const text = Tja.decode(await file.arrayBuffer());
          const meta = header(text);
          const wave = audio.get(resolve(d, meta.WAVE || '')) ||
            (scores.length === 1 && audio.size === 1 && audio.values().next().value);
          if (!wave) throw new Error('音源 ' + (meta.WAVE || '') + ' が見つかりません');
          if (wave.size > 100 * 1024 * 1024) throw new Error('音源が大きすぎます');
          let folder = d;
          while (folder && !boxes.has(folder)) folder = dirOf(folder.slice(0, -1));
          const box = boxes.get(folder) || {};
          const group = meta.GENRE || box.GENRE || box.TITLE || 'その他';
          const title = meta.TITLEJA || meta.TITLE || file.name.slice(0, -4);
          const subtitle = (meta.SUBTITLEJA || meta.SUBTITLE || '').replace(/^(\+\+|--)/, '');
          const demo = Math.max(0, Number(meta.DEMOSTART) || 0);
          const id = genre(group);
          const levels = extractLevels(text);
          const explanation = [box.EXPLANATION, box.EXPLANATION1, box.EXPLANATION2, box.EXPLANATION3]
            .filter(Boolean).join('\n');
          songs.push({ key: path.toLowerCase(), file, wave, title, subtitle, group, id, demo, levels,
            boxDetail: explanation,
            genreId: meta.SONGGENREID || box.SONGGENREID || group, best: new Map(), song: true,
            detail: [group, meta.BPM && 'BPM ' + meta.BPM].filter(Boolean).join('　') });
        } catch (e) { errors.push(file.name + '　' + e.message); }
      }));
    }
    if (!songs.length && errors.length) throw new Error(errors[0]);
    return { songs: songs.sort((a,b) => compare(a.title, b.title)), errors };
  }
  function categories(library) {
    const groups = new Map();
    for (const song of library) {
      if (!groups.has(song.group)) groups.set(song.group, []);
      groups.get(song.group).push(song);
    }
    const items = [...groups].map(([title, list]) => {
      const explain = list.find(s => s.boxDetail)?.boxDetail;
      return { title, list, id: list[0].id, count: list.length,
        detail: explain || (title === 'その他' ? 'ジャンル未指定の曲' : title + ' の曲') };
    });
    items.sort((a,b) => (a.id || 9) - (b.id || 9) || compare(a.title, b.title));
    if (items.length > 1) items.unshift({ title: types[0], list: library, id: 0, count: library.length, detail: '曲名順に表示' });
    return items;
  }
  function flatten(groups, openGroup) {
    if (groups.length <= 1) return groups[0]?.list || [];
    const items = [];
    groups.forEach((g, i) => {
      if (i === openGroup) {
        items.push({ back: true, id: 'Back', title: 'とじる', groupIndex: i, color: '#8f5e24', detail: '' });
        items.push(...g.list);
        items.push({ back: true, id: 'Back', title: 'とじる', groupIndex: i, color: '#8f5e24', detail: '' });
      } else {
        items.push({ ...g, groupIndex: i });
      }
    });
    return items;
  }
  function practiceChart(chart, measure, start = chart.measures[measure]) {
    if (!measure) return chart;
    return { ...chart, notes: chart.notes.filter(n => n.time >= start), rolls: chart.rolls.filter(n => n.time >= start) };
  }
  return { scan, categories, flatten, scoreRank, rankThresholds, genre, practiceChart };
})();
if (typeof module !== 'undefined') module.exports = NautsSongs;
function createNautsSelection(skin, view) {
  const { g, still, ease, wrap, clamp, box, label, sprite, scale, alpha, panel, target, wheel, controls, menuPlayer, puchi, plate } = view;
  const folder = '02.SongSelect/', diff = folder + 'Difficulty_Select/';
  function background(id, now) {
    const img = skin.image(folder + 'Background/' + id);
    if (img) {
      const offset = still.matches ? 0 : Math.floor(now * 49 % 960);
      for (let x = -offset; x < 1920; x += 960) sprite(img, x, 0, 960, 1080);
    } else box(0, 0, 1920, 1080, '#40bed5');
    sprite(folder + 'Header');
  }
  function digitsSmall(name, n, x, y, w, h, align = 'right') {
    const str = String(Math.max(0, Math.round(n)));
    if (!skin.image(name)) {
      label(str, x, y + h / 2, h * .85, 220, '#151319', 'white', 2, 'detail', align);
      return;
    }
    const step = w * .92;
    const left = align === 'right' ? x - str.length * step : align === 'center' ? x - str.length * step / 2 : x;
    for (let i = 0; i < str.length; i++) sprite(name, left + i * step, y, w, h, Number(str[i]), 0, 10, 1);
  }
  function scoreSummary(stats, rank = 3) {
    const panelRank = Math.max(0, Math.min(4, rank));
    if (!sprite(folder + 'ScorePanel', 22, 308, 340, 200, 0, panelRank, 1, 5)) {
      box(22, 308, 340, 196, '#5c3c6e', 22, 5);
    }
    const nums = folder + 'ScorePanel_Number';
    // Rows match R-Style ScorePanel (340x200 cell): ranks 0..2, ranks 3..5, crowns 0..2, total
    if (stats) {
      const r = stats.ranks || [0,0,0,0,0,0,0];
      const c = stats.crowns || [0,0,0];
      digitsSmall(nums, r[6], 342, 336, 18, 22);
      digitsSmall(nums, r[0], 112, 376, 18, 22);
      digitsSmall(nums, r[1], 222, 376, 18, 22);
      digitsSmall(nums, r[2], 342, 376, 18, 22);
      digitsSmall(nums, r[3], 112, 412, 18, 22);
      digitsSmall(nums, r[4], 222, 412, 18, 22);
      digitsSmall(nums, r[5], 342, 412, 18, 22);
      digitsSmall(nums, c[0], 112, 452, 18, 22);
      digitsSmall(nums, c[1], 222, 452, 18, 22);
      digitsSmall(nums, c[2], 342, 452, 18, 22);
    }
  }
  function best(song, rank, y = 558) {
    const record = song?.best?.get(rank);
    if (!record) return;
    if (!sprite(folder + 'BestScorePanel/Panel', 22, y, 340, 105)) {
      box(28, y + 10, 326, 84, '#fff9e5', 26, 6);
      label('自己ベスト', 192, y + 26, 22, 192, 'white', 'black', 3);
    }
    if (rank >= 0 && rank <= 4) {
      sprite(folder + 'BestScorePanel/CourseSymbol', 34, y + 42, 64, 40, 0, rank, 1, 5);
    }
    digitsSmall(folder + 'BestScorePanel/Number', record.score, 326, y + 48, 24, 28, 'right');
  }
  function songs(s, items, t, now) {
    const item = items[s.index];
    background(item?.id ?? 1, now);
    controls(t);
    menuPlayer('songSelect', t, s.players);
    scoreSummary(s.stats, s.rank ?? 3);
    if (!item) {
      box(399, 354, 1122, 365, '#fffaf1', 48, 10);
      label('曲を追加', 960, 442, 60, 910, '#171414', 'white');
      label('TJA と音源をまとめて選択', 960, 527, 36, 984, '#463b3b', 'white', 2, 'detail');
      for (let i = 0; i < 2; i++) {
        const x = 477 + i * 504;
        box(x, 585, 461, 92, i ? '#4bc6d9' : '#f55048', 42, 7);
        label(i ? 'フォルダー' : 'ファイル', x + 230, 631, 42, 433);
        target(x, 585, 461, 92, i ? 'folder' : 'files');
      }
      return;
    }
    wheel(s, items, t, now);
    box(1622, 240, 232, 56, 'white', 28, 4);
    label((s.index + 1) + ' / ' + items.length + ' 曲', 1738, 268, 30, 198, 'black', 'white', 2);
    if (item.song && item.best.size) {
      const topRank = [...item.best.keys()].sort((a, b) => b - a)[0];
      best(item, topRank, 558);
    }
  }
  function slotChart(s, slot) {
    if (slot < 3) return s.charts.find(c => c.rank === slot);
    const edit = s.charts.find(c => c.rank === 4), oni = s.charts.find(c => c.rank === 3);
    if (s.ura && edit) return edit;
    return oni || edit;
  }
  function difficulty(s, t, now) {
    const song = s.song;
    const activeChart = s.index >= 0 ? slotChart(s, s.index) : slotChart(s, s.chosen[s.side] ?? 3);
    const bgRank = activeChart?.rank ?? (s.ura ? 4 : 3);
    background(song.id, now);
    // Giant course symbol behind player/score panel
    const flipAge = !still.matches && s.uraFlipAt ? now - s.uraFlipAt : 9;
    if (bgRank >= 0 && bgRank <= 4) {
      sprite(diff + 'CourseSymbol/' + bgRank, -110, 160, 520, 520, 0, 0, 1, 2);
      if (flipAge < .45) alpha(1 - flipAge / .45, () =>
        sprite(diff + 'CourseSymbol/' + bgRank, -110, 160, 520, 520, 0, 1, 1, 2));
    }
    const starting = s.deciding || s.phase === 'loading';
    const progress = s.deciding ? clamp((now - s.decideAt) / s.decideDuration) : 1;
    menuPlayer('songSelect', now - s.difficultyAt, s.players, {
      start: starting ? progress : null, waiting: s.side && !starting ? now - s.waitAt : undefined
    });
    scoreSummary(s.stats, bgRank);
    if (activeChart && s.players === 1) best(song, activeChart.rank, 558);
    const fade = still.matches ? 1 : ease(t / .25);
    alpha(fade, () => {
      if (!sprite(diff + 'Background/' + song.id, 339, 48, 1242, 780)) box(356, 60, 1208, 750, '#ff783b', 40, 10);
      label(song.title, 960, song.subtitle ? 212 : 240, 51, 1050, 'white', 'black', 7, 'DifficultySelectTitle');
      label(song.subtitle, 960, 266, 32, 1040, 'white', 'black', 4, 'DifficultySelectSubTitle');
      const sheet = skin.image(diff + 'Difficulty_Panel');
      const curFx = skin.image(diff + 'Cursor_Effect');
      const curSmall = skin.image(diff + 'Cursor_Effect_Small');
      const hover = still.matches ? 0 : Math.sin(now * 8) * 7;
      const cy = 396;
      for (let i = -2; i < 4; i++) {
        const chart = i >= 0 ? slotChart(s, i) : null;
        const rank = chart ? chart.rank : i;
        const x = i === -2 ? 384 : i === -1 ? 516 : 648 + 215 * i;
        const w = i < 0 ? 112 : 194, h = i < 0 ? 112 : 353;
        const selected = i === s.index;
        const enabled = i < 0 || !!chart;
        const active = !still.matches && selected ? Math.sin(Math.PI * clamp((now - s.moved) * 5)) : 0;
        const flipping = i === 3 && flipAge < 1.1;
        if (selected) {
          if (i < 0 && curSmall) {
            sprite(curSmall, x - 24, cy - 24, 160, 160, 0, 0, 2, 1);
            alpha(still.matches ? .7 : .5 + .5 * Math.sin(now * 8), () =>
              sprite(curSmall, x - 24, cy - 24, 160, 160, 1, 0, 2, 1));
          } else if (i >= 0 && curFx) {
            sprite(curFx, x - 23, cy - 23, 240, 400, 0, 0, 3, 1);
            alpha(still.matches ? .7 : .5 + .5 * Math.sin(now * 8), () =>
              sprite(curFx, x - 23, cy - 23, 240, 400, 1, 0, 3, 1));
          } else {
            box(x - 9, cy - 10, w + 18, h + 22, '#fff319', 39, 6, '#ffe72a');
          }
        }
        scale(x + w / 2, cy + h, 1 + .04 * active, () => {
          alpha(enabled ? 1 : .4, () => {
            if (sheet && (i < 0 || (rank >= 0 && rank <= 4))) {
              const sx = i < 0 ? 2 + 132 * (i + 2) : 266 + 215 * rank;
              g.drawImage(sheet, sx, 1, w, h, x, cy, w, h);
            } else {
              const displayRank = chart ? chart.rank : i;
              box(x, cy, w, h, ['#e24d28','#8aba22','#2982b6','#bd2789','#574bd0'][displayRank] || '#39bfba', 26, 7);
              label(i < 0 ? (i === -2 ? '戻る' : '設定') : chart ? chart.name : '', x + w / 2, cy + h / 2, 32, w - 14);
            }
          });
          if (chart) {
            const rec = song.best.get(chart.rank);
            if (rec) {
              const crown = rec.miss === 0 && chart.notes?.length ? (rec.ok ? 2 : 3) : rec.clear ? 1 : 0;
              sprite(diff + 'Crown', x + 12, cy + 12, 50, 40, crown, 0, 4, 1);
              const sr = NautsSongs.scoreRank(rec.score);
              if (sr >= 0) sprite(diff + 'ScoreRank', x + 76, cy + 10, 51, 44, sr, 0, 7, 1);
            } else {
              sprite(diff + 'Crown', x + 12, cy + 12, 50, 40, 0, 0, 4, 1);
            }
            digitsSmall(diff + 'Difficulty_Level_Number', chart.level || 0, x + 112, cy + 244, 23, 28, 'center');
            for (let k = 0; k < Math.min(10, chart.level); k++) {
              const xx = x + 13 + 16.8 * k;
              if (!sprite(diff + 'Difficulty_Level_Star', xx, cy + 292, 18, 18)) {
                label('★', xx + 9, cy + 301, 17, 18, 'white', 'black', 1, 'detail');
              }
            }
          }
          if (flipping) {
            const shine = 1 - Math.abs(flipAge - .55) / .55;
            alpha(clamp(shine), () => sprite(diff + 'Difficulty_Panel_Shine', x - 11, cy - 2, 216, 356));
          }
        });
        if (flipping && skin.has(diff + 'Oni_Transition')) {
          const toUra = s.ura ? 1 : 0;
          const u = flipAge / 1.1;
          const grow = 1 + .4 * Math.sin(u * Math.PI);
          const cx = x + w / 2, ocy = cy + 110;
          g.save();
          g.translate(cx, ocy);
          g.scale(grow, grow);
          alpha(u < .8 ? 1 : 1 - (u - .8) / .2, () => {
            g.save();
            g.rotate(u * Math.PI * 2);
            sprite(diff + 'Oni_Transition', -150, -150, 300, 300, toUra, 2, 2, 4);
            g.restore();
            const showCol = u < .4 ? (1 - toUra) : toUra;
            sprite(diff + 'Oni_Transition', -150, -150, 300, 300, showCol, 0, 2, 4);
            if (Math.abs(u - .4) < .15) alpha(1 - Math.abs(u - .4) / .15, () =>
              sprite(diff + 'Oni_Transition', -150, -150, 300, 300, 1, 3, 2, 4));
          });
          g.restore();
        }
        if (selected) {
          const bx = x + w / 2, by = cy - 118 + hover;
          if (!sprite(diff + 'Player_Cursor', bx - 68, by, 136, 130, 0, s.side, 1, 3)) {
            label((s.side + 1) + 'P ▼', bx, by + 63, 38, 135);
          }
        }
        if (s.side && i === s.chosen[0]) {
          // Oni and Edit share a card. Keep the locked course visible when 2P flips it.
          const locked = s.charts[s.chosenCharts[0]].rank;
          const player = locked === rank ? '1P' : locked === 4 ? '1P 裏' : '1P おに';
          label(player, x + w / 2, cy + h - 21, 26, 145, 'white', '#f0351c', 4);
        }
        if (enabled) target(x, cy, w, h, 'pick', i);
      }
      controls(now - s.difficultyAt, true);
    });
  }
  function menu(title, rows, index, t, { profile, side } = {}) {
    const compact = !!profile;
    box(0, 0, 1920, 1080, compact ? '#0c0a2055' : '#0c0a20a6');
    const useSkinOpt = side != null && skin.has(folder + 'Option/Background');
    if (useSkinOpt) {
      const w = 480, h = Math.max(614, 150 + rows.length * 76);
      const x = (1920 - w) / 2, y = (1080 - h) / 2;
      scale(960, 540, still.matches ? 1 : .86 + .14 * ease(t * 5), () => {
        sprite(folder + 'Option/Background', x, y, w, h);
        sprite(folder + 'Option/PlayerSide', x + w / 2 - 32, y - 54, 64, 64, side ? 2 : 0, 0, 3, 1);
        label(title, 960, y + 58, 38, 400, '#1d1515', 'white', 3);
        rows.forEach((row, i) => {
          const yy = y + 106 + i * 74, focus = i === index;
          const parts = row.split('　');
          target(x + 58, yy, 364, 52, 'pick', i);
          sprite(folder + 'Option/Option_Base', x + 58, yy, 364, 52);
          if (focus) box(x + 54, yy - 4, 372, 60, '#fff31966', 14, 5, '#ffef0d');
          if (parts.length >= 2) {
            label(parts[0], x + 145, yy + 26, 22, 160, '#1d1515', 'white', 2, 'detail');
            sprite(folder + 'Option/Option_Value_Base', x + 234, yy + 6, 180, 40);
            label(parts.slice(1).join(' '), x + 324, yy + 26, 21, 130, '#1d1515', 'white', 1, 'detail');
            for (const dir of [-1, 1]) {
              const ax = x + 324 + dir * 74;
              g.save();
              g.translate(ax, yy + 26);
              if (dir > 0) g.scale(-1, 1);
              sprite(folder + 'Option/Option_Value_Arrow', -14, -16, 28, 32);
              g.restore();
              target(ax - 24, yy, 48, 52, 'adjust', { index: i, direction: dir });
            }
          } else {
            label(row, 960, yy + 26, 26, 300, '#1d1515', 'white', 2);
          }
        });
      });
      return;
    }
    if (compact) {
      const w = 1120, rowStep = Math.min(72, Math.floor(780 / rows.length)), rowH = rowStep - 10;
      const h = 132 + rows.length * rowStep;
      const x = profile === 2 ? (1920 - w) / 2 : 660, y = Math.max(40, (1080 - h) / 2), cx = x + w / 2;
      scale(cx, 540, still.matches ? 1 : .9 + .1 * ease(t * 5), () => {
        box(x, y, w, h, '#fff5d7f2', 36, 10);
        label(title, cx, y + 54, 42, w - 120, '#1d1515', 'white', 3);
        rows.forEach((row, i) => {
          const yy = y + 98 + i * rowStep, focus = i === index;
          const parts = row.split('　');
          target(x + 42, yy, w - 84, rowH, 'pick', i);
          box(x + 42, yy, w - 84, rowH, focus ? '#f74443' : '#f7c574', 20, focus ? 6 : 3);
          if (parts.length >= 2) {
            label(parts[0], x + 230, yy + rowH / 2, 28, 320, 'white', '#1e1013', 4);
            label(parts.slice(1).join(' '), x + 710, yy + rowH / 2, 28, 430, 'white', '#1e1013', 4);
            for (const dir of [-1, 1]) {
              const ax = x + 710 + dir * 250;
              label(dir < 0 ? '◀' : '▶', ax, yy + rowH / 2, 26, 44, '#fff', '#301921', 4, 'detail');
              target(ax - 44, yy, 88, rowH, 'adjust', { index: i, direction: dir });
            }
          } else {
            label(row, cx, yy + rowH / 2, 31, w - 200, 'white', '#1e1013', 4);
          }
        });
      });
      return;
    }
    const w = 910, h = 190 + rows.length * 106;
    const x = (1920 - w) / 2, y = (1080 - h) / 2;
    scale(960, 540, still.matches ? 1 : .83 + .17 * ease(t * 5), () => {
      box(x, y, w, h, '#fff5d7', 44, 12);
      label(title, 960, y + 74, 53, 825, '#1d1515', 'white');
      rows.forEach((row,i) => {
        const yy = y + 137 + i * 106, focus = i === index;
        box(x + 46, yy, w - 92, 87, focus ? '#f74443' : '#f7c574', 28, focus ? 7 : 3);
        label(row, 960, yy + 42, 39, w - 292, 'white', '#1e1013', 4);
        target(x + 46, yy, w - 92, 87, 'pick', i);
        if (side != null && i !== rows.length - 1) {
          for (const direction of [-1,1]) {
            const cx = 960 + 348 * direction;
            label(direction < 0 ? '◀' : '▶', cx, yy + 42, 32, 53, '#fff', '#301921', 4, 'detail');
            target(cx - 58, yy, 116, 87, 'adjust', { index: i, direction });
          }
        }
      });
    });
  }
  function curtain(p) {
    // p = 0 (open, offscreen) .. 1 (fully closed meeting at center)
    if (p <= 0) return;
    const u = ease(p);
    const fade = skin.image('03.SongLoading/Background_Fade');
    const bg = skin.image('03.SongLoading/Background');
    if (u >= .999 && bg) { sprite(bg, 0, 0, 1920, 1080); return; }
    if (fade) {
      // Background_Fade transparent center gap is x=729..1190 (half gap ~232px)
      const dxL = -960 + 1192 * u;
      const dxR = 1920 - 1192 * u;
      if (dxL > 0 && bg) g.drawImage(bg, 0, 0, dxL + 2, 1080, 0, 0, dxL + 2, 1080);
      if (dxR + 960 < 1920 && bg) {
        const rx = dxR + 958, rw = 1920 - rx;
        g.drawImage(bg, rx, 0, rw, 1080, rx, 0, rw, 1080);
      }
      g.drawImage(fade, 0, 0, 960, 1080, dxL, 0, 960, 1080);
      g.drawImage(fade, 960, 0, 960, 1080, dxR, 0, 960, 1080);
    } else if (bg) {
      const w = 960 * u;
      g.drawImage(bg, 0, 0, w, 1080, 0, 0, w, 1080);
      g.drawImage(bg, 1920 - w, 0, w, 1080, 1920 - w, 0, w, 1080);
    } else {
      const w = 960 * u;
      box(0, 0, w, 1080, '#f84649');
      box(1920 - w, 0, w, 1080, '#29b6f6');
    }
  }
  function loading(song, t) {
    const prefix = '03.SongLoading/';
    const closeEnd = .42;
    if (t < closeEnd && !still.matches) {
      curtain(t / closeEnd);
      return;
    }
    const age = still.matches ? 1 : t - closeEnd;
    if (!sprite(prefix + 'Background', 0, 0, 1920, 1080)) box(0, 0, 1920, 1080, '#f84649');
    const light = skin.image(prefix + 'Background_Light');
    if (light) {
      const glow = still.matches ? .7 : .55 + .35 * Math.sin(age * 6);
      // Clip stars (y < 660) to exclude baked lower beta text, replace lower glow with smooth gradient
      g.save();
      g.beginPath();
      g.rect(0, 0, 1920, 660);
      g.clip();
      alpha(glow, () => sprite(light, 0, 0, 1920, 1080));
      g.restore();
      const grad = g.createLinearGradient(0, 560, 0, 1080);
      grad.addColorStop(0, 'rgba(255,255,255,0)');
      grad.addColorStop(1, 'rgba(255,255,255,' + (0.28 * glow).toFixed(3) + ')');
      g.fillStyle = grad;
      g.fillRect(0, 560, 1920, 520);
    }
    const slide = still.matches ? 0 : 420 * (1 - ease(age / .32));
    const chara = skin.image(prefix + 'Chara');
    if (chara) {
      g.drawImage(chara, 0, 0, 960, 1080, -slide, 0, 960, 1080);
      g.drawImage(chara, 960, 0, 960, 1080, 960 + slide, 0, 960, 1080);
    }
    alpha(still.matches ? 1 : ease(age / .28), () => {
      sprite(prefix + 'Plate', 160, 262, 1600, 270);
      label(song.title, 960, 338, 64, 1420, 'white', 'black', 7, 'SongLoadingTitle');
      label(song.subtitle, 960, 439, 38, 1300, '#130e13', 'white', 0, 'SongLoadingSubTitle');
      label('ゲームのヒント', 960, 748, 34, 600, 'white', '#0b080b', 5);
      label('曲をえらぶ時、同じフチをすばやく2回たたくと、', 960, 814, 34, 1280, '#1b1414', 'white', 0, 'detail');
      label('カーソルが一気に「7曲分」うごいて便利だよ！', 960, 868, 34, 1280, '#1b1414', 'white', 0, 'detail');
    });
  }
  return { songs, difficulty, menu, loading, curtain, slotChart, scoreSummary, best };
}
