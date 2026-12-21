// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

'use strict';

// Skin sprites and hit areas use the same logical 1920 x 1080 coordinates.
function createNautsView(canvas, skin) {
  const g = canvas.getContext('2d', { alpha: false });
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const entry = '01.Entry/', common = '99.Common/';
  const areas = [];
  let largeGuide, smallGuide, changeAnime, plateAnimeId = '', plateAnime = null;
  NautsMotion.load(skin, common + 'Control_Guide/Large').then(v => { largeGuide = v; });
  NautsMotion.load(skin, common + 'Control_Guide/Small').then(v => { smallGuide = v; });
  NautsMotion.load(skin, '10.PlayerCustomize/ChangeAnime').then(v => { changeAnime = v; });
  const adjustKeys = {
    SongSelectTitle: 'SongSelect.OpenSongTitle',
    SongSelectSubTitle: 'SongSelect.OpenSongSubtitle',
    GenreFolder: 'SongSelect.BoxTitle',
    BoxExplanation: 'SongSelect.Explanation',
    DifficultySelectTitle: 'SongSelect.DifficultyTitle',
    DifficultySelectSubTitle: 'SongSelect.DifficultySubtitle',
    SongLoadingTitle: 'SongLoading.SongTitle',
    SongLoadingSubTitle: 'SongLoading.SongSubtitle',
    EnsoTitle: 'EnsoGame.SongTitle',
    EnsoGenre: 'EnsoGame.Genre',
    ResultTitle: 'Result.SongTitle',
    NameplateName: 'NamePlate.PlayerName'
  };
  const clamp = x => Math.max(0, Math.min(1, x));
  const ease = x => 1 - (1 - clamp(x)) ** 3;
  const wrap = (n, length) => (n % length + length) % length;
  const number = (v, fallback) => Number.isFinite(v) ? v : fallback;
  function box(x, y, w, h, color, r = 0, line = 0, edge = '#171518') {
    g.fillStyle = color;
    if (!r && !line) { g.fillRect(x, y, w, h); return; }
    g.beginPath();
    g.roundRect(x, y, w, h, r);
    g.fill();
    if (line) { g.lineWidth = line; g.strokeStyle = edge; g.stroke(); }
  }
  function label(text, x, y, size, max, color = 'white', outline = '#0b080b', width = 6, style = '', align = 'center', adjustKey = '') {
    const detail = style === 'detail', font = detail ? skin.detail : skin.main;
    const prefix = detail ? 'detail' : 'main', conf = skin.fontConfig;
    if (style && !detail) {
      size = number(conf[style + 'FontSize'], size) * number(conf.GlobalScale, 1);
      width = number(conf[style + 'BorderWidth'], width);
      x += number(conf[style + 'X'], 0);
      y += number(conf[style + 'Y'], 0);
    }
    const adj = skin.fontAdjust?.[adjustKey || adjustKeys[style]];
    if (adj) {
      x += number(adj.OffsetX, 0);
      y += number(adj.OffsetY, 0);
    }
    x += number(skin.config[prefix + 'FontOffsetX'], 0);
    y += number(skin.config[prefix + 'FontOffsetY'], 0);
    g.save();
    g.font = (font ? '' : '900 ') + Math.max(8, Math.min(180, size)) + 'px ' + (font ? font + ',' : '') + '"Yu Gothic UI",sans-serif';
    g.textAlign = align;
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    if (style) g.letterSpacing = number(conf[style + 'LetterSpacing'], 0) + 'px';
    const line = String(text ?? '').slice(0, 160);
    if (width > 0) {
      g.lineWidth = width * 2;
      g.strokeStyle = outline;
      g.strokeText(line, x, y, max);
    }
    g.fillStyle = color;
    g.fillText(line, x, y, max);
    g.restore();
  }
  function sprite(name, x = 0, y = 0, w, h, col = 0, row = 0, cols = 1, rows = 1) {
    const img = typeof name === 'string' ? skin.image(name) : name;
    if (!img) return false;
    const sw = img.width / cols, sh = img.height / rows;
    g.drawImage(img, col * sw, row * sh, sw, sh, x, y, w ?? sw, h ?? sh);
    return true;
  }
  function alpha(a, draw) {
    g.save();
    g.globalAlpha *= clamp(a);
    draw();
    g.restore();
  }
  function scale(x, y, ratio, draw, sy = ratio) {
    g.save();
    g.translate(x, y);
    g.scale(ratio, sy);
    g.translate(-x, -y);
    draw();
    g.restore();
  }
  // Stretch only the center of a rounded frame, retaining its corners.
  function panel(name, x, y, w, h, color, row = 0, rows = 1) {
    const img = skin.image(name);
    if (!img) { if (color) box(x, y, w, h, color, 34, 9); return false; }
    const sh = img.height / rows, sy = row * sh;
    const edge = Math.min(50, Math.floor(sh / 3), Math.floor(h / 3));
    g.drawImage(img, 0, sy, img.width, edge, x, y, w, edge);
    g.drawImage(img, 0, sy + edge, img.width, sh - 2 * edge, x, y + edge - 1, w, h - 2 * edge + 2);
    g.drawImage(img, 0, sy + sh - edge, img.width, edge, x, y + h - edge, w, edge);
    return true;
  }
  function target(x, y, w, h, action, value) {
    const { a, d, e, f } = g.getTransform();
    areas.push({ x: a * x + e, y: d * y + f, w: w * a, h: h * d, action, value });
  }
  function hit(event) {
    const rect = canvas.getBoundingClientRect();
    const x = (event.clientX - rect.left) * 1920 / rect.width;
    const y = (event.clientY - rect.top) * 1080 / rect.height;
    return areas.findLast(a => x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + a.h);
  }
  function begin() {
    areas.length = 0;
    g.resetTransform();
    g.globalAlpha = 1;
    box(0, 0, 1920, 1080, '#282431');
  }
  function character(motion, fraction, scene, side = 0, balloon = false, seconds) {
    const cfg = skin.char, isGame = scene === 'ensoGame';
    const dir = [motion, 'normal', 'clear'].map(k => skin.charPath + '/' + k).find(k => skin.frames(k).length);
    if (!dir) return;
    const img = skin.sequence(dir, fraction, [skin.charPath, scene, side, balloon].join(':'), seconds);
    if (!img) return;
    const key = balloon ? 'ensoGameBalloon' : scene;
    const x = number(cfg[key + 'X']?.[side], 0);
    const y = number(cfg[key + 'Y']?.[side], 480);
    const s = number(cfg[balloon ? 'ensoGameBalloonScale' : scene + (isGame ? 'NormalScale' : 'Scale')],
      scene === 'playerCustomize' ? number(cfg.resultScale, 1) : 1);
    sprite(img, x, y, img.width * s, img.height * s);
  }
  function puchi(t, scene, side = 0, balloon = false) {
    const item = skin.puchis?.[skin.puchiIndex];
    if (!item?.path) return;
    const img = skin.image(item.path);
    if (!img) return;
    const cfg = item.cfg || {};
    const count = Math.max(1, Number(cfg.charaImageCount) || 1);
    const sw = Number(cfg.charaSizeWidth) || img.width / count;
    const sh = Number(cfg.charaSizeHeight) || img.height;
    const key = balloon ? 'ensoGameBalloon' : scene;
    const x = number(cfg[key + 'X']?.[side], side ? 1673 : -9);
    const y = number(cfg[key + 'Y']?.[side], 672) + (still.matches ? 0 : Math.sin(t * 4) * 6);
    const s = number(cfg[key + 'Scale'], 1);
    const frame = still.matches ? 0 : wrap(Math.floor(t * 4), count);
    g.drawImage(img, frame * sw, 0, sw, sh, x, y, sw * s, sh * s);
  }
  function plate(x, y, side = 0, t = 0) {
    const path = common + 'NamePlate/NamePlate_Base';
    const base = skin.image(path);
    const item = skin.plates?.[skin.plateIndex];
    if (item && item.id !== plateAnimeId) {
      plateAnimeId = item.id;
      plateAnime = null;
      if (item.hasAnime) {
        const current = item.id;
        NautsMotion.load(skin, item.path).then(v => { if (plateAnimeId === current) plateAnime = v; });
      }
    }
    if (base) {
      g.drawImage(base, 0, 0, 338, 80, x, y, 338, 80);
      if (item?.id) {
        const ax = number(item.cfg?.adjustX, 0), ay = number(item.cfg?.adjustY, 0);
        if (plateAnime) plateAnime.loop(g, still.matches ? 0 : t, x + ax, y + 18 + ay);
        else if (item.hasBase) sprite(item.path + '/Base', x + ax, y + 18 + ay);
      }
      const sx = side ? 164 : 0;
      g.drawImage(base, sx, 80, 82, 80, x, y, 82, 80);
    } else box(x + 8, y + 5, 320, 66, 'white', 34, 5);
    if (!base) label((side + 1) + 'P', x + 41, y + 40, 26, 48, 'white', 'black', 4);
    const conf = skin.fontConfig || {};
    const nx = x + number(conf.NameplateNameNoTitleX, 189);
    const ny = y + 39 + number(conf.NameplateNameY, 2);
    label('KTaiko', nx, ny, number(conf.NameplateNameFontSize, 25.5), 220, 'white', '#0b080b',
      number(conf.NameplateNameBorderWidth, 3), 'NameplateName', 'center', 'NamePlate.PlayerName');
  }
  function sceneBackground(t) {
    if (!sprite(entry + 'Background', 0, 0, 1920, 1080)) box(0, 0, 1920, 1080, '#43bdce');
    if (!still.matches) {
      alpha(.52 * (1 + Math.sin(t * 4)), () => sprite(entry + 'Background_Effect', 0, 0, 1920, 1080));
      for (let i = 0; i < 5; i++) {
        const u = wrap(t / 2.6 + i * .41, 1);
        const size = 310 * ease(u * 2);
        const x = [351, 1125, 785, 1536, 630][i], y = [105, 280, 194, 172, 346][i];
        alpha(.86 * Math.sin(Math.PI * u), () =>
          sprite(entry + 'Background_Fireworks', x - size / 2, y - size / 2, size, size, i % 2, 0, 2, 1));
      }
    }
    sprite(entry + 'Header', 0, 0, 1920, 1080);
  }
  function entryScreen(index, t) {
    sceneBackground(t);
    for (let i = 0; i < 2; i++) {
      const selected = i === index;
      const y = 504 + 176 * i, size = selected && !still.matches ? 1 + .013 * Math.sin(5 * t) : 1;
      const x = still.matches ? 0 : -1420 * (1 - ease((t - .08 * i) * 3));
      g.save();
      g.translate(x, 0);
      scale(960, y, size, () => {
        if (!sprite(entry + 'CreditBar', 380, y - 95 + (i ? 9 : -5), 1172, 190, 0, i, 1, 2)) {
          box(400, y - 73, 1120, 146, '#ffee3d', 36, 8);
          label((i + 1) + '人プレイ', 642, y, 57, 326, '#161415', 'white');
        }
        label('太鼓をたたいてスタート！', 1145, y, 54, 610, 'white', 'black', 7);
        if (selected) {
          const d = still.matches ? 0 : 7 * Math.sin(8 * t);
          if (!sprite(entry + 'Cursor_Right', 300 + d, y - 50, 88, 100)) {
            label('▶', 350 + d, y, 52, 65, '#ffee37', 'black', 7, 'detail');
          }
          if (!sprite(entry + 'Cursor_Left', 1532 - d, y - 50, 88, 100)) {
            label('◀', 1570 - d, y, 52, 65, '#ffee37', 'black', 7, 'detail');
          }
        }
        target(399, y - 80, 1122, 160, 'pick', i);
      });
      g.restore();
    }
    label('フリープレイ', 960, 1050, 35, 470);
  }
  function controls(t, small = false) {
    const motion = small ? smallGuide : largeGuide;
    if (motion) motion.loop(g, still.matches ? 0 : t, small ? 760 : -5, small ? 930 : 20);
  }
  function scrollOffset(state, now) {
    return still.matches ? 0 : state.delta * (1 - ease((now - state.moved) / .205));
  }
  function expansion(state, now) {
    if (still.matches) return 1;
    const age = now - state.moved;
    return age < .08 ? (state.expanded || 0) * (1 - ease(age / .08)) : ease((age - .08) / .22);
  }
  // Continue from the displayed position even when another hit arrives mid-scroll.
  function scroll(state, step, length, now) {
    const next = wrap(state.index + step, length);
    if (length === 2) step = next - state.index;
    state.delta = step + scrollOffset(state, now);
    state.expanded = expansion(state, now);
    state.moved = now;
    state.index = next;
  }
  function wheel(state, items, t, now, mode = false) {
    const delta = scrollOffset(state, now);
    const open = mode ? 1 : expansion(state, now);
    const size = mode ? 179 : 130, grow = mode ? 228 : 211 * open;
    const h = mode ? 152 : 133;
    const intro = still.matches ? 0 : 1 - ease(t / .36);
    const count = Math.min(mode ? 3 : 5, Math.floor(items.length / 2));
    const cards = [];
    const closest = -Math.round(delta);
    for (let i = closest - count; i <= closest + count; i++) {
      if (items.length === 2 && (state.index + i < 0 || state.index + i >= 2)) continue;
      if (items.length > 2 && items.length === count * 2 && Math.abs(i + delta) > count) continue;
      if (items.length > 2 && items.length === count * 2 && i + delta === -count) continue;
      const index = wrap(state.index + i, items.length), item = items[index];
      const d = i + delta, focus = clamp(1 - Math.abs(d));
      const cy = (mode ? 540 : 524) + size * d + grow / 2 * Math.max(-1, Math.min(1, d));
      const cx = (mode ? 960 : 973) + d * (mode ? 49 : 42) + (mode ? 0 : focus * 25) + intro * (index % 2 ? -900 : 900);
      const width = mode ? 980 : 938, height = h + grow * focus;
      const x = cx - width / 2, y = cy - height / 2;
      cards.push({ item, index, cx, cy, x, y, width, height, focus, selected: i === 0 });
    }
    const base = mode ? entry + 'Bar/' : '02.SongSelect/Bar/';
    const diffSheet = !mode ? skin.image('02.SongSelect/Difficulty_Panel') : null;
    const numSheet = !mode ? skin.image('02.SongSelect/Difficulty_Level_Number') : null;
    for (const { item, index, cx, cy, x, y, width, height, focus, selected } of cards.sort((a,b) => a.focus - b.focus)) {
      if (y > 1080 || y + height < 0) continue;
      const bar = mode ? base + 'Bar/' + item.id : base + item.id;
      if (!mode) panel(base + 'shadow', x - 5, y - 5, width + 10, height + 11, '');
      if (selected) {
        const glow = still.matches ? .7 : .5 + .5 * Math.sin(now * 7);
        const selPath = base + 'Selected';
        if (skin.has(selPath)) {
          panel(selPath, x - 35, y - 24, width + 70, height + 48, '', 0, 3);
          alpha(glow, () => panel(selPath, x - 35, y - 24, width + 70, height + 48, '', 1, 3));
        } else {
          box(x + (mode ? 4 : -13), y - 9, width + (mode ? -8 : 23), height + 18, '#ffef0d', 52, 8 + glow * 4, '#fff813');
        }
      }
      panel(bar, x, y, width, height, item.color || '#39bdd1');
      if (!mode && item.song) {
        if (!panel(base + 'Overlay', x, y, width, height, '') && focus > .1) {
          box(x + 19, y + 15 + focus * 95 * open, width - 38, Math.max(0, height - 37 - focus * 95 * open), '#ffffff70', 22);
        }
        if (item.best?.size) {
          const topRank = [...item.best.keys()].sort((a, b) => b - a)[0];
          const rec = item.best.get(topRank);
          const crown = rec.miss === 0 && rec.total ? (rec.ok ? 1 : 2) : rec.clear ? 0 : -1;
          if (crown >= 0) sprite('02.SongSelect/ClearType_Symbol', x + 4, y + 12, 80, 81, crown, topRank, 3, 5);
          const sr = NautsSongs.scoreRank(rec.score);
          if (sr >= 0) sprite('02.SongSelect/ScoreRank_Symbol', x + 2, y + height - 86, 80, 80, sr, topRank, 7, 5);
        }
      } else if (!mode && !item.back) {
        sprite(base + 'Decoration', x, y, width, height);
      } else if (mode && focus > 0) {
        if (!panel(base + 'Overlay', x, y, width, height, '')) {
          box(x + 43, y + 35 + focus * 105, width - 86, height - 70 - focus * 105, '#ffffff70', 22);
        }
      }
      const unfold = mode ? focus : focus * open;
      const titleY = mode ? cy - focus * 103 : cy - unfold * 94;
      if (!(mode && sprite(base + 'Title/' + item.id, cx - 490, titleY - 80))) {
        const style = mode ? '' : item.song ? 'SongSelectTitle' : item.back ? '' : 'GenreFolder';
        label(item.title, cx, titleY + (mode ? 0 : 19), mode ? 68 : item.song ? 42 : 52, 760,
          'white', item.edge || '#241325', 7, style);
      }
      if (unfold > .05) alpha(unfold, () => {
        if (item.song) {
          label(item.subtitle, cx, cy - 30, 23, 720, 'white', '#261419', 4, 'SongSelectSubTitle');
          const lv = item.levels || [];
          const hasBoth = lv[3] != null && lv[4] != null;
          const showUra = hasBoth ? !still.matches && Math.floor((now - state.moved) / 1.5) % 2 === 1 : lv[4] != null;
          const slots = [0, 1, 2, showUra ? 4 : 3];
          slots.forEach((rank, si) => {
            const sx = cx - 372 + si * 188, sy = cy + 32;
            const level = lv[rank];
            alpha(level != null ? 1 : .35, () => {
              if (diffSheet) {
                g.drawImage(diffSheet, rank * 182, 0, 182, 90, sx, sy, 182, 90);
              } else {
                box(sx, sy, 182, 90, ['#e24d28','#8aba22','#2982b6','#bd2789','#574bd0'][rank], 16, 4);
              }
              if (level != null) {
                const digits = String(level);
                if (numSheet) {
                  const step = 24, left = sx + 140 - digits.length * (step / 2);
                  for (let k = 0; k < digits.length; k++) {
                    g.drawImage(numSheet, Number(digits[k]) * 31, 0, 31, 38, left + k * step, sy + 28, 27, 34);
                  }
                } else {
                  label(digits, sx + 132, sy + 45, 34, 64, 'white', '#1d1215', 4, 'detail');
                }
              }
            });
          });
        } else if (!item.back) {
          const offset = cy + 50;
          const lines = (item.detail || '').split('\n');
          lines.forEach((line, n) => label(line, cx, offset + 20 + (n - (lines.length - 1) / 2) * 50,
            33, 535, 'white', item.edge || 'black', 5, 'BoxExplanation'));
          const pop = mode ? base + 'Pop/' + item.id : '02.SongSelect/Box_Pop/' + item.id;
          const bounce = still.matches ? 0 : 6 * Math.sin(now * 5);
          scale(cx, cy + 132, .76 + .24 * unfold, () => sprite(pop, cx - 672, cy - 232 + bounce, 1344, 486));
        }
        if (item.count != null) {
          if (!sprite('02.SongSelect/Maker_Balloon', cx - 435, y - 84)) box(cx - 390, y - 66, 780, 73, 'white', 36, 6);
          label('全 ' + item.count + ' 曲', cx, y - 31, 36, 610);
        }
      });
      target(x, y, width, height, 'pick', index);
    }
  }
  function menuPlayer(scene, t, players, { start, changed, waiting } = {}) {
    const isMode = scene === 'entry';
    const profile = scene === 'playerCustomize';
    const loop = (isMode ? skin.char.entryModeLoopTime : skin.char.songSelectLoopTime) || 1000;
    const starting = start != null && skin.frames(skin.charPath + '/songselect_start').length;
    const motion = starting ? 'songselect_start' : isMode ? 'entry_loop' : 'songselect_loop';
    const phase = starting ? start : wrap(t * 1000 / loop, 1);
    for (let side = 0; side < players; side++) {
      if (side === 0 && !starting && waiting >= 0 && skin.frames(skin.charPath + '/songselect_wait_loop').length) {
        const wait = wrap(waiting * 1000 / (skin.char.songSelectWaitLoopTime || 560), 1);
        character('songselect_wait_loop', still.matches ? 0 : wait, scene, side);
      } else character(motion, still.matches ? 0 : phase, scene, side);
      puchi(t, scene, side);
      if (profile && !still.matches && changeAnime && changed * changeAnime.fps < changeAnime.length) {
        changeAnime.draw(g, changed * changeAnime.fps, (side ? 1710 : 210) - changeAnime.width / 2, 810 - changeAnime.height / 2);
      }
      plate(side ? 1552 : 30, profile ? 976 : 862, side, t);
    }
  }
  function modeScreen(state, items, t, now) {
    sceneBackground(t);
    controls(t);
    menuPlayer('entry', t, state.players);
    wheel(state, items, t, now, true);
    label('フリープレイ', 960, 1050, 35, 470);
  }
  function transition(t) {
    if (still.matches || t >= .22) return;
    alpha(1 - ease(t / .22), () => box(0, 0, 1920, 1080, '#100c14'));
  }
  return { g, still, clamp, ease, wrap, box, label, sprite, scale, alpha, panel, target, hit, begin, clearTargets: () => { areas.length = 0; },
    sceneBackground, character, puchi, plate, entryScreen, modeScreen, controls, menuPlayer, scroll, wheel, transition };
}
