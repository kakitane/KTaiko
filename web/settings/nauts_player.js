// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

'use strict';

function createNautsPlayer(setRunning, updateCounts) {
  const stage = $('stage'), canvas = $('skinCanvas');
  const state = { phase: 'entry', index: 0, players: 1, practice: false, since: 0, moved: 0, delta: 0 };
  const modes = [
    { id: 0, title: '演奏ゲーム', detail: '好きな曲と難易度を\n選んで演奏', color: '#ff2d57' },
    { id: 3, title: '特訓モード', detail: '速さと開始小節を変えて\n繰り返し練習', color: '#cb58b1' },
    { id: 2, title: 'プレイヤー設定', detail: 'キャラクターや背景を選択', color: '#40c067' }
  ];
  let skin, view, sound, frame, controls, token = 0, active = false;
  const seconds = () => performance.now() / 1000;
  const level = () => $('skinVolume').value / 100;
  function statusLine(text = '', error = false) {
    $('skinStatus').textContent = text;
    $('skinStatus').classList.toggle('bad', error);
  }
  function controlsOn() {
    if (!active) return;
    clearTimeout(controls);
    stage.classList.remove('hide-controls');
    if (skin && document.fullscreenElement === stage) {
      controls = setTimeout(() => {
        if (active && document.fullscreenElement === stage) stage.classList.add('hide-controls');
      }, 1900);
    }
  }
  const library = new Map();
  const pauseRows = ['演奏を再開', 'もう一度', '選曲に戻る'];
  let secondKeys = [];
  let game, result;
  let selection, list = [], groups = [], openGroup = -1, music, preview, change = 0, adding = 0;
  let lastRimDir = 0, lastRimAt = -10, opening = false;
  function tracks() { return NautsSongs.flatten(groups, openGroup); }
  function computeStats() {
    const ranks = [0, 0, 0, 0, 0, 0, 0], crowns = [0, 0, 0];
    for (const song of library.values()) {
      for (const rec of song.best.values()) {
        const sr = NautsSongs.scoreRank(rec.score);
        if (sr >= 0) ranks[sr]++;
        if (rec.miss === 0 && rec.total) crowns[rec.ok ? 1 : 2]++;
        else if (rec.clear) crowns[0]++;
      }
    }
    state.stats = { ranks, crowns };
  }
  function browse(index = 0) {
    computeStats();
    list = tracks();
    go('songs', Math.max(0, Math.min(index, Math.max(0, list.length - 1))));
    audition();
  }
  async function add(files) {
    if (!files.length || !skin || !active) return;
    const id = ++adding;
    statusLine('曲を読み込み中…');
    try {
      const { songs, errors } = await NautsSongs.scan(files, () => id !== adding);
      if (id !== adding) return;
      for (const item of songs) {
        const old = library.get(item.key);
        if (old?.file.lastModified === item.file.lastModified) item.best = old.best;
        library.set(item.key, item);
      }
      groups = NautsSongs.categories([...library.values()].sort((a,b) => a.title.localeCompare(b.title, 'ja')));
      openGroup = groups.length === 1 ? 0 : -1;
      if (state.phase === 'songs') browse();
      else canvas.focus();
      if (errors.length) statusLine(songs.length + ' 曲追加　' + errors.length + ' 件を除外　' + errors[0], true);
      else if (state.phase !== 'songs') statusLine(library.size + ' 曲 読み込み済み');
    } catch (e) { if (id === adding) statusLine(e.message, true); }
  }
  function audioFor(item) {
    if (music?.file === item.wave) return music.buffer;
    const buffer = item.wave.arrayBuffer().then(data => audio.decodeAudioData(data));
    music = { file: item.wave, buffer };
    return buffer;
  }
  function cancelPreview() {
    change++;
    clearTimeout(preview);
    state.deciding = false;
  }
  function audition() {
    cancelPreview();
    sound.bgm('SongSelect');
    const id = change, item = list[state.index];
    if (!item?.song) return;
    preview = setTimeout(async () => {
      try {
        const wave = await audioFor(item);
        if (id === change) sound.bgm('Preview', wave, item.demo);
      } catch { if (id === change) statusLine('音源を再生できません。形式を確認してください', true); }
    }, 550);
  }
  function slotForRank(charts, rank) {
    return rank >= 3 ? 3 : Math.max(0, Math.min(2, rank));
  }
  function chartIndexForSlot(charts, slot, ura) {
    if (slot < 3) return charts.findIndex(c => c.rank === slot);
    const edit = charts.findIndex(c => c.rank === 4);
    const oni = charts.findIndex(c => c.rank === 3);
    if (ura && edit >= 0) return edit;
    return oni >= 0 ? oni : edit;
  }
  async function chooseSong(item) {
    const id = ++change;
    clearTimeout(preview);
    try {
      const charts = Tja.parse(Tja.decode(await item.file.arrayBuffer()));
      if (id !== change) return;
      const hasOni = charts.some(c => c.rank === 3);
      const hasEdit = charts.some(c => c.rank === 4);
      const prefRank = state.rank ?? 3;
      const ura = hasEdit && (!hasOni || prefRank === 4);
      let startSlot = slotForRank(charts, prefRank);
      if (chartIndexForSlot(charts, startSlot, ura) < 0) {
        startSlot = [3, 2, 1, 0].find(sl => chartIndexForSlot(charts, sl, ura) >= 0) ?? 0;
      }
      const chosen = [startSlot];
      Object.assign(state, { song: item, charts, chosen, chosenCharts: [Math.max(0, chartIndexForSlot(charts, startSlot, ura))],
        side: 0, songIndex: state.index, measure: 0, difficultyAt: seconds(),
        rate: state.practice ? .75 : 1, constant: false, repeat: false, ura, uraHits: 0, uraFlipAt: 0, deciding: false });
      skin.preload(['Background', 'Background_Fade', 'Background_Light', 'Chara', 'Plate'].map(k => '03.SongLoading/' + k)
        .concat(skin.frames(skin.charPath + '/songselect_start').slice(0, 8),
          '02.SongSelect/Difficulty_Select/Oni_Transition', '02.SongSelect/Difficulty_Select/Difficulty_Panel_Shine'));
      go('difficulty', startSlot);
      const wave = await audioFor(item);
      if (id === change) sound.bgm('Preview', wave, item.demo);
    } catch (e) {
      if (id !== change) return;
      if (state.phase === 'difficulty') browse(state.songIndex);
      statusLine(e.name === 'EncodingError' ? '音源を再生できません' : e.message, true);
    }
  }
  function profile() {
    const rows = ['キャラクター　' + (skin.title || 'なし')];
    if (skin.puchis?.length > 1) rows.push('ぷちキャラ　' + (skin.puchis[skin.puchiIndex]?.title || 'なし'));
    if (skin.plates?.length > 1) rows.push('プレート　' + (skin.plates[skin.plateIndex]?.title || '標準'));
    rows.push('判定内訳　' + (state.showScoreBoard ? '表示' : '非表示'));
    for (const row of skin.themes) rows.push(row.title + '　' + (row.options[row.index] || '自動'));
    rows.push('決定');
    return rows;
  }
  function adjust(dir) {
    if (state.phase === 'options') {
      optionChange(dir);
      return;
    }
    let idx = state.index;
    if (idx === 0 && skin.characters.length) {
      const current = skin.characters.findIndex(c => c.charPath === skin.charPath);
      Object.assign(skin, skin.characters[view.wrap(current + dir, skin.characters.length)]);
      state.characterAt = seconds();
      guide();
      return;
    }
    idx--;
    if (skin.puchis?.length > 1) {
      if (idx === 0) { skin.puchiIndex = view.wrap(skin.puchiIndex + dir, skin.puchis.length); guide(); return; }
      idx--;
    }
    if (skin.plates?.length > 1) {
      if (idx === 0) { skin.plateIndex = view.wrap(skin.plateIndex + dir, skin.plates.length); guide(); return; }
      idx--;
    }
    if (idx === 0) { state.showScoreBoard = !state.showScoreBoard; guide(); return; }
    idx--;
    if (idx >= 0 && idx < skin.themes.length) {
      const row = skin.themes[idx];
      row.index = view.wrap(row.index + dir, row.options.length);
    }
    guide();
  }
  function options() {
    const rows = ['演奏速度　× ' + state.rate.toFixed(2), '等速表示　' + (state.constant ? 'オン' : 'オフ')];
    if (state.practice) rows.push('開始小節　' + (state.measure + 1), '繰り返し　' + (state.repeat ? 'オン' : 'オフ'));
    rows.push(state.starting ? '演奏開始' : '決定');
    return rows;
  }
  function optionChange(dir) {
    const i = state.index;
    if (i === 0) state.rate = .5 + .05 * view.wrap(Math.round((state.rate - .5) * 20) + dir, 21);
    if (i === 1) state.constant = !state.constant;
    if (i === 2 && state.practice) {
      const ci = Math.max(0, chartIndexForSlot(state.charts, state.starting ? state.chosen[0] : state.courseIndex, state.ura));
      const n = state.charts[ci].measures.length;
      state.measure = view.wrap(state.measure + dir, n);
    }
    if (i === 3 && state.practice) state.repeat = !state.repeat;
    guide();
  }
  function guide() {
    const text = state.phase === 'entry' ? (state.index + 1) + '人プレイ' : 'モード選択';
    const pair = state.phase === 'entry' ? state.index === 1 : state.players === 2;
    const extra = pair ? '　2P　' + secondKeys.map(k => k.slice(3)).join(' ') : '';
    const hasBothUra = state.phase === 'difficulty' && state.charts?.some(c => c.rank === 3) && state.charts?.some(c => c.rank === 4);
    const help = state.phase === 'result' ? '縁で移動・面で決定　F2 リトライ　F3 選曲' :
      state.phase === 'playing' ? 'Esc / クリックで一時停止　F2 リトライ　F3 選曲' :
      state.phase === 'difficulty' && hasBothUra ? '縁で移動・面で決定　右縁10回で裏切替　Esc で戻る' :
      ['options','profile'].includes(state.phase) ? '縁で移動・面で変更　← → で調整　Esc で戻る' :
      '縁で移動・面で決定　← → / Enter / Esc';
    $('skinGuide').textContent = skin.name + '　' + help + extra;
    $('skinTools').classList.toggle('skin-result', state.phase === 'result');
    const diffChart = state.phase === 'difficulty' && state.index >= 0 ? selection?.slotChart(state, state.index) : null;
    canvas.setAttribute('aria-label', state.phase === 'mode' ? modes[state.index].title :
      state.phase === 'profile' ? profile()[state.index] :
      state.phase === 'songs' ? (list[state.index]?.title || '曲を追加') :
      state.phase === 'difficulty' ? (diffChart?.name || (state.index === -2 ? '戻る' : '設定')) :
      state.phase === 'options' ? options()[state.index] : state.phase === 'paused' ? pauseRows[state.index] :
      state.phase === 'result' ? state.summary + (state.index ? '　もう一度' : '　選曲へ') :
      state.phase === 'playing' ? state.song.title + '　演奏中' : state.phase === 'loading' ? '読み込み中' : text);
    canvas.dataset.phase = state.phase;
    $('skinBack').textContent = state.phase === 'entry' ? 'スキン解除' : state.phase === 'playing' ? '一時停止' : '戻る';
    for (const id of ['skinAdd','skinAddFolder','skinChange']) $(id).disabled = !['entry','mode','songs'].includes(state.phase);
  }
  function render() {
    if (!active || !skin) return;
    const now = seconds();
    if (state.phase === 'difficulty' && state.deciding && now - state.decideAt >= state.decideDuration) startSong();
    if (state.phase === 'playing' && game.tick()) finish();
    if (state.phase === 'ending' && now - state.since >= (view.still.matches ? .35 : state.endingDuration || 2.3)) showResult();
    const t = Math.max(0, now - state.since);
    view.begin();
    if (state.phase === 'entry') view.entryScreen(state.index, t);
    if (state.phase === 'mode') view.modeScreen(state, modes, t, now);
    if (state.phase === 'profile') {
      if (!view.sprite('10.PlayerCustomize/Background', 0, 0, 1920, 1080)) view.sceneBackground(t);
      const header = '10.PlayerCustomize/Header';
      view.sprite(header, 0, 0, 402, 87, 0, 1, 1, 2);
      view.sprite(header, 0, 0, 402, 87, 0, 0, 1, 2);
      view.label('プレイヤー設定', 201, 49, 38, 340, 'white', '#1d1515', 5);
      view.menuPlayer('playerCustomize', t, state.players, { changed: now - state.characterAt });
      selection.menu('プレイヤー設定', profile(), state.index, t, { profile: state.players });
    }
    if (state.phase === 'songs') selection.songs(state, list, t, now);
    if (state.phase === 'difficulty') selection.difficulty(state, t, now);
    if (state.phase === 'options') {
      selection.difficulty({ ...state, index: state.courseIndex }, t + 1, now);
      view.clearTargets();
      selection.menu(state.practice ? '特訓設定' : '演奏設定', options(), state.index, t, { side: state.side });
    }
    if (state.phase === 'loading') {
      if (!state.retry && t < .42 && !view.still.matches && state.song) {
        selection.difficulty({ ...state, index: state.chosen[state.side] ?? 3 }, t + 1, now);
        view.clearTargets();
      }
      selection.loading(state.song, state.retry ? t + .42 : t);
    }
    if (['playing','paused','ending'].includes(state.phase)) {
      game.draw(state.phase === 'ending' ? t : 0);
    }
    if (state.phase === 'playing' && opening && t < .45 && !view.still.matches) {
      selection.curtain(1 - t / .45);
    }
    if (state.phase === 'ending') {
      view.clearTargets();
      result.ending(state, t);
      view.target(0, 0, 1920, 1080, 'show');
    }
    if (state.phase === 'result') result.draw(state, t);
    if (state.phase === 'paused') {
      view.clearTargets();
      if (!game.pauseMenu(state.index, t)) selection.menu('一時停止', pauseRows, state.index, t);
    }
    if (!['options','difficulty','loading','playing','paused','ending','result'].includes(state.phase)) {
      view.transition(t);
    }
    frame = requestAnimationFrame(render);
  }
  function go(phase, index = 0) {
    opening = phase === 'playing' && state.phase === 'loading';
    const since = seconds();
    Object.assign(state, { phase, index, since, moved: since, delta: 0, expanded: 0 });
    view.clearTargets();
    lastRimAt = -10;
    statusLine();
    if (phase === 'entry' || phase === 'mode') sound.bgm('Entry');
    else if (phase === 'profile') {
      sound.bgm('PlayerCustomize');
      state.characterAt = -Infinity;
      skin.preload(['10.PlayerCustomize/Background', '10.PlayerCustomize/Header']);
    }
    if (phase === 'entry' || phase === 'mode') {
      const motion = phase === 'mode' ? 'songselect_loop' : 'entry_loop';
      skin.preload(skin.frames(skin.charPath + '/' + motion).slice(0, 8));
    }
    guide();
    canvas.focus({ preventScroll: true });
  }
  function toggleUra() {
    if (state.deciding) return;
    const hasOni = state.charts.some(c => c.rank === 3);
    const hasEdit = state.charts.some(c => c.rank === 4);
    if (!hasOni || !hasEdit) return;
    state.ura = !state.ura;
    state.uraHits = 0;
    state.uraFlipAt = seconds();
    sound.cue('SongSelect/UraFlip');
    guide();
  }
  function move(direction, clicked = false) {
    if (state.deciding) return;
    if (state.phase === 'songs') {
      if (list.length < 2) return;
      const now = seconds();
      let step = direction;
      if (!clicked && Math.abs(direction) === 1 && direction === lastRimDir && now - lastRimAt < .18 && list.length > 7) {
        step = direction * 7;
        sound.cue('SongSelect/Skip');
        lastRimAt = -10;
      } else {
        lastRimDir = direction;
        lastRimAt = clicked ? -10 : now;
      }
      view.scroll(state, step, list.length, now);
      statusLine();
      audition();
      guide();
      return;
    }
    if (state.phase === 'difficulty') {
      const valid = [-2, -1];
      for (let slot = 0; slot < 4; slot++) {
        if (chartIndexForSlot(state.charts, slot, state.ura) >= 0) valid.push(slot);
      }
      const pos = valid.indexOf(state.index);
      if (direction > 0 && state.index === 3) {
        const hasOni = state.charts.some(c => c.rank === 3);
        const hasEdit = state.charts.some(c => c.rank === 4);
        if (hasOni && hasEdit) {
          state.uraHits = (state.uraHits || 0) + 1;
          if (state.uraHits >= 10) toggleUra();
          state.moved = seconds();
          guide();
          return;
        }
      }
      state.uraHits = 0;
      const nextPos = Math.max(0, Math.min(valid.length - 1, (pos < 0 ? valid.length - 1 : pos) + Math.sign(direction)));
      state.index = valid[nextPos];
      state.moved = seconds();
      guide();
      return;
    }
    const count = state.phase === 'mode' ? modes.length : state.phase === 'profile' ? profile().length :
      state.phase === 'options' ? options().length : state.phase === 'paused' ? pauseRows.length : 2;
    if (state.phase === 'mode') view.scroll(state, direction, count, seconds());
    else {
      state.index = view.wrap(state.index + direction, count);
      state.moved = seconds();
    }
    guide();
  }
  function decide() {
    if (state.deciding) return;
    if (state.phase === 'entry') {
      state.players = state.index + 1;
      sound.cue('Entry/Join');
      go('mode');
    } else if (state.phase === 'mode') {
      if (state.index === 2) {
        state.original = skin.characters.findIndex(c => c.charPath === skin.charPath);
        state.origPuchi = skin.puchiIndex;
        state.origPlate = skin.plateIndex;
        state.origScoreBoard = state.showScoreBoard;
        state.themes = skin.themes.map(row => row.index);
        go('profile');
        return;
      }
      state.practice = state.index === 1;
      sound.cue('Entry/ModeSelected');
      openGroup = groups.length === 1 ? 0 : -1;
      browse();
    } else if (state.phase === 'songs') {
      const item = list[state.index];
      if (!item) { $('skinFiles').click(); return; }
      if (item.back) {
        const prev = item.groupIndex;
        openGroup = -1;
        browse(prev);
      } else if (item.song) {
        chooseSong(item);
      } else {
        openGroup = item.groupIndex;
        browse(item.groupIndex + 1);
      }
    } else if (state.phase === 'difficulty') {
      if (state.index === -2) { back(); return; }
      if (state.index === -1) {
        state.starting = false;
        state.courseIndex = state.chosen[state.side] ?? state.chosen[0];
        go('options');
        return;
      }
      const ci = chartIndexForSlot(state.charts, state.index, state.ura);
      if (ci < 0) return;
      state.chosen[state.side] = state.index;
      state.chosenCharts = state.chosenCharts || [];
      state.chosenCharts[state.side] = ci;
      state.rank = state.charts[ci].rank;
      if (state.side + 1 < state.players) {
        state.waitAt = seconds();
        state.side++;
        state.uraHits = 0;
        state.chosen[state.side] = state.index;
        state.chosenCharts[state.side] = ci;
        guide();
      } else if (state.practice) {
        state.starting = true;
        state.courseIndex = state.index;
        go('options', options().length - 1);
      } else {
        cancelPreview();
        sound.bgm('');
        skin.preload(['Background', 'Background_Fade', 'Background_Light', 'Chara', 'Plate'].map(k => '03.SongLoading/' + k));
        state.deciding = true;
        state.decideAt = seconds();
        state.decideDuration = view.still.matches ? .05 :
          Math.max(.1, Math.min(2, Number(skin.char.songSelectSongStartTime) / 1000 || .42));
      }
    } else if (state.phase === 'options') {
      if (state.index < options().length - 1) { optionChange(1); return; }
      if (state.starting) startSong();
      else go('difficulty', state.courseIndex);
    } else if (state.phase === 'result') {
      if (result.skip(seconds() - state.since)) return;
      if (state.index === 1) startSong(true);
      else returnToSongs();
    } else if (state.phase === 'paused') {
      if (state.index === 0) resume();
      else if (state.index === 1) startSong(true);
      else returnToSongs();
    } else if (state.phase === 'profile') {
      if (state.index < profile().length - 1) { adjust(1); return; }
      sound.cue('PlayerCustomize/CharaChange');
      go('mode');
    }
  }
  async function startSong(retry = false) {
    cancelPreview();
    const id = change;
    game.stop();
    sound.bgm('');
    state.retry = retry;
    go('loading');
    try {
      const [wave] = await Promise.all([audioFor(state.song), game.prepare(state.song),
        new Promise(resolve => setTimeout(resolve, retry ? 560 : 1550)), audio.resume()]);
      if (id !== change) return;
      game.start(wave);
      go('playing');
      if (document.hidden) pause();
    } catch (e) {
      if (id !== change) return;
      returnToSongs();
      statusLine(e.name === 'EncodingError' ? '音源を再生できません' : '演奏を開始できませんでした', true);
    }
  }
  function finish() {
    if (state.practice && state.repeat) { startSong(true); return; }
    state.summary = result.prepare(state);
    go('ending');
  }
  function showResult() {
    sound.bgm('Result');
    go('result');
  }
  function returnToSongs() {
    game.stop();
    browse(state.songIndex);
  }
  function resume() {
    if (state.phase !== 'paused') return;
    game.resume();
    go('playing');
  }
  function back() {
    if (!skin) return;
    sound.cue('Cancel');
    if (state.phase === 'playing') pause();
    else if (state.phase === 'paused') resume();
    else if (state.phase === 'ending' || state.phase === 'result') returnToSongs();
    else if (state.phase === 'entry') clearSkin();
    else if (state.phase === 'profile') {
      if (state.original >= 0) Object.assign(skin, skin.characters[state.original]);
      if (state.origPuchi != null) skin.puchiIndex = state.origPuchi;
      if (state.origPlate != null) skin.plateIndex = state.origPlate;
      if (state.origScoreBoard != null) state.showScoreBoard = state.origScoreBoard;
      skin.themes.forEach((row, i) => { row.index = state.themes[i]; });
      go('mode', 2);
    } else if (state.phase === 'songs') {
      cancelPreview();
      if (groups.length > 1 && openGroup >= 0) {
        const prev = openGroup;
        openGroup = -1;
        browse(prev);
      } else go('mode', state.practice ? 1 : 0);
    } else if (state.phase === 'difficulty' && state.side > 0) {
      if (state.deciding) {
        cancelPreview();
        sound.bgm('SongSelect');
      }
      state.side--;
      const rank = state.charts[state.chosenCharts[state.side]].rank;
      if (rank === 3 || rank === 4) state.ura = rank === 4;
      state.uraHits = state.uraFlipAt = 0;
      go('difficulty', state.chosen[state.side]);
    } else if (state.phase === 'options') go('difficulty', state.courseIndex);
    else if (['difficulty','loading'].includes(state.phase)) browse(state.songIndex);
    else go('entry', state.players - 1);
  }
  function hit(zone, second) {
    if (!$('sound').checked) return;
    if (!sound.hit(zone === 0 || zone === 3, second) && samples) playSound(zone);
  }
  function input(action, value) {
    if (!active || !skin) return;
    if (audio.state === 'suspended') audio.resume().catch(() => {});
    if (action === 'back') return back();
    if (state.deciding) return;
    if (action === 'pause') { pause(); return; }
    if (state.phase === 'ending' && action !== 'move') { showResult(); return; }
    if (['loading','playing','ending'].includes(state.phase)) return;
    if (action === 'show') { result.skip(seconds() - state.since); return; }
    if (action === 'folder' || action === 'files') {
      $(action === 'folder' ? 'skinLibrary' : 'skinFiles').click();
      return;
    }
    if (action === 'move') { hit(value < 0 ? 0 : 3); move(value); return; }
    if (action === 'adjust') {
      state.index = value.index;
      adjust(value.direction);
      hit(value.direction < 0 ? 0 : 3);
      return;
    }
    if (action === 'pick' && ['mode','songs'].includes(state.phase) && state.index !== value) {
      const length = state.phase === 'mode' ? modes.length : list.length;
      let step = value - state.index;
      if (Math.abs(step) > length / 2) step -= Math.sign(step) * length;
      move(step, true);
      hit(0);
      return;
    }
    if (action === 'pick') {
      state.index = value;
      guide();
    }
    hit(1);
    decide();
  }
  function key(e) {
    if (!skin || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
    let zone = play.keys.indexOf(HID_KEYS[e.code]?.[0]);
    const second = state.players === 2 ? secondKeys.indexOf(e.code) : -1;
    if (state.phase === 'playing' && (zone >= 0 || second >= 0)) {
      e.preventDefault();
      if (e.repeat) return;
      if (zone >= 0) {
        const z = play.key(play.keys[zone], false, performance.now());
        if (z >= 0) { game.strike(0, z, e.timeStamp); hit(z, false); }
        updateCounts();
      } else {
        game.strike(1, second, e.timeStamp);
        hit(second, true);
      }
      return;
    }
    if (['playing','paused','ending','result'].includes(state.phase) && ['F2','F3','F4'].includes(e.code)) {
      e.preventDefault();
      if (!e.repeat) {
        if (e.code === 'F2') startSong(true);
        else if (e.code === 'F3') returnToSongs();
        else if (e.code === 'F4' && state.players === 1 && ['playing','paused'].includes(state.phase)) {
          state.practice = !state.practice;
          state.rate = state.practice ? .75 : 1;
          startSong(true);
        }
      }
      return;
    }
    if (state.phase === 'difficulty' && e.shiftKey && e.code === 'ArrowRight' && state.index === 3) {
      e.preventDefault();
      if (!e.repeat) toggleUra();
      return;
    }
    if (state.phase === 'difficulty' && state.side === 1 && second >= 0) zone = second;
    if (zone < 0 && e.code !== 'Escape' && e.target.closest?.('button, input, select')) return;
    if (['options','profile'].includes(state.phase) && ['ArrowLeft','ArrowRight'].includes(e.code)) {
      e.preventDefault();
      adjust(e.code === 'ArrowLeft' ? -1 : 1);
      return;
    }
    const dir = ['ArrowUp','ArrowLeft'].includes(e.code) || zone === 0 ? -1 :
      ['ArrowDown','ArrowRight'].includes(e.code) || zone === 3 ? 1 : 0;
    const action = dir ? 'move' : zone >= 0 || ['Enter','Space'].includes(e.code) ? 'decide' :
      ['Escape','Backspace'].includes(e.code) ? 'back' : '';
    if (!action) return;
    e.preventDefault();
    if (!e.repeat) input(action, dir);
  }
  function pause() {
    if (active && skin && state.phase === 'playing') {
      game.pause();
      go('paused');
    }
  }
  function reset() {
    if (!skin) return;
    if (['playing','paused','ending','result'].includes(state.phase)) { startSong(true); return; }
    cancelPreview();
    game.stop();
    go('entry');
  }
  function leave() {
    if (!active) return;
    active = false;
    game?.stop();
    state.phase = 'entry';
    cancelPreview();
    adding++;
    token++;
    cancelAnimationFrame(frame);
    clearTimeout(controls);
    stage.classList.remove('hide-controls');
    sound?.silence();
    statusLine();
    setRunning(false);
  }
  function enter() {
    active = true;
    secondKeys = [...'CVNMZXBQ'].map(k => 'Key' + k).filter(k => !play.keys.includes(HID_KEYS[k][0])).slice(0,4);
    if (!skin) return;
    reset();
    render();
    controlsOn();
  }
  function clearSkin() {
    token++;
    cancelAnimationFrame(frame);
    clearTimeout(controls);
    stage.classList.remove('hide-controls');
    sound?.close();
    skin?.close();
    cancelPreview();
    adding++;
    game?.stop();
    skin = view = sound = selection = game = result = null;
    state.phase = 'entry';
    canvas.hidden = $('skinTools').hidden = true;
    canvas.width = 1920;
    delete canvas.dataset.phase;
    $('skinPicker').hidden = false;
    $('skinGuide').textContent = '';
    statusLine();
    if (active) $('skinOpen').focus();
  }
  async function selectSkin(files) {
    if (!files.length || !active) return;
    const id = ++token;
    statusLine('スキンを読み込み中…');
    let next, effects;
    try {
      next = await NautsSkin.open(files);
      if (id !== token) { next.close(); return; }
      effects = createNautsAudio(audio, next, level());
      effects.preload(['Entry/Join', 'Entry/ModeSelected', 'Cancel']);
      const entryFrames = next.frames(next.charPath + '/entry_loop');
      await Promise.all([effects.ready, next.preload((entryFrames.length ? entryFrames : next.frames(next.charPath + '/normal')).slice(0, 8)),
        next.preload(['Background', 'Background_Effect', 'Header',
        'Background_Fireworks', 'CreditBar', 'Cursor_Left', 'Cursor_Right'].map(k => '01.Entry/' + k)
        .concat(['Background', 'Background_Fade', 'Background_Light', 'Chara', 'Plate'].map(k => '03.SongLoading/' + k)))]);
      if (id !== token) { effects.close(); next.close(); return; }
      clearSkin();
      skin = next;
      sound = effects;
      view = createNautsView(canvas, skin);
      selection = createNautsSelection(skin, view);
      game = createNautsGame(state, skin, view, sound, setRunning);
      result = createNautsResult(skin, view, sound, game);
      canvas.hidden = $('skinTools').hidden = false;
      $('skinPicker').hidden = true;
      enter();
    } catch (e) {
      next?.close();
      effects?.close();
      if (id === token) statusLine(e.message, true);
    }
  }
  $('skinOpen').onclick = $('skinChange').onclick = () => {
    pause();
    audio?.resume().catch(() => {});
    $('skinFolder').click();
  };
  $('skinFolder').onchange = e => { selectSkin(Array.from(e.target.files)); e.target.value = ''; };
  $('skinBack').onclick = back;
  $('skinAdd').onclick = () => $('skinFiles').click();
  $('skinAddFolder').onclick = () => $('skinLibrary').click();
  $('skinFiles').onchange = $('skinLibrary').onchange = e => { add(Array.from(e.target.files)); e.target.value = ''; };
  stage.addEventListener('drop', async e => {
    if (!active || (skin && $('skinAdd').disabled)) return;
    e.preventDefault();
    const id = ++token;
    statusLine('読み込み中…');
    try {
      const files = await NautsSkin.dropped(e.dataTransfer, () => token !== id);
      if (token !== id) return;
      if (!files.length) throw new Error('スキンまたは曲のフォルダーを選んでください');
      if (!skin || files.some(f => f.name.toLowerCase() === 'skinconfig.json')) await selectSkin(files);
      else await add(files);
    } catch {
      if (token === id) statusLine('フォルダーを読み込めません。ボタンから選択してください', true);
    }
  });
  $('skinVolume').oninput = () => sound?.volume(level());
  canvas.onpointermove = e => { canvas.style.cursor = view?.hit(e) ? 'pointer' : ''; };
  canvas.onclick = e => {
    canvas.focus({ preventScroll: true });
    const area = view?.hit(e);
    if (area) input(area.action, area.value);
  };
  canvas.onwheel = e => {
    if (e.ctrlKey || !e.deltaY) return;
    e.preventDefault();
    if (seconds() - state.moved > .08) input('move', Math.sign(e.deltaY));
  };
  stage.addEventListener('pointermove', controlsOn);
  stage.addEventListener('focusin', controlsOn);
  document.addEventListener('fullscreenchange', controlsOn);
  document.addEventListener('visibilitychange', () => { if (document.hidden && active) pause(); });
  return { enter, leave, reset, key, pause, close() {
    leave();
    clearSkin();
    library.clear();
    groups = list = [];
    music = state.charts = state.song = state.rounds = null;
    state.rank = undefined;
  } };
}
