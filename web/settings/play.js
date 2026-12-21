// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

'use strict';

class Play {
  constructor(keys) {
    this.keys = keys;
    this.counts = [0, 0, 0, 0];
    this.recent = [];
    this.start = null;
    this.total = this.best = this.accepted = this.discarded = this.rejected = 0;
  }
  get unlocksModes() { return this.total >= 1000; }
  rate(t) {
    while (this.recent.length && this.recent[0] <= t - 1000) this.recent.shift();
    return this.recent.length;
  }
  key(code, repeat, t) {
    const z = this.keys.indexOf(code);
    if (!code || z < 0 || repeat) return;
    this.start ??= t;
    this.total++;
    this.recent.push(t);
    this.best = Math.max(this.best, this.rate(t));
    if (this.keys.lastIndexOf(code) !== z) return -1;
    this.counts[z]++;
    return z;
  }
  hit(h, flags, output) {
    if (h.flags & flags.ACCEPTED) this.accepted++;
    else if (h.flags & (flags.REJ_LOCK | flags.REJ_XTALK)) this.rejected++;
    if ([output.HELD, output.FULL, output.OFFLINE].includes(h.output)) this.discarded++;
  }
}

if (typeof module !== 'undefined') module.exports = Play;

let play, playRunning = false, playDemo, audio, volume, samples, soundsReady;

// Decode once on opening the dialog. A fresh source per strike lets the tails overlap.
async function prepareSounds() {
  if (samples) return;
  try {
    if (!audio) {
      audio = new AudioContext({ latencyHint: 'interactive' });
      volume = audio.createGain();
      volume.connect(audio.destination);
    }
    const { don, ka } = window.KTAIKO_HIT_SOUNDS;
    samples = await Promise.all([don, ka].map(data =>
      audio.decodeAudioData(Uint8Array.from(atob(data), c => c.charCodeAt(0)).buffer)));
    $('sound').disabled = false;
  } catch {
    $('sound').checked = false;
    $('sound').disabled = true;
    $('playNotice').textContent += ' 打音を読み込めませんでした';
  }
}

function enableAudio() {
  if (!samples) return;
  volume.gain.value = $('sound').checked ? 0.55 : 0;
  if (!$('sound').checked) return;
  audio.resume().catch(() => { $('sound').checked = false; });
}

function strike(z) {
  const el = $('drum').children[z];
  clearTimeout(el.timer);
  el.classList.add('lit');
  el.timer = setTimeout(() => el.classList.remove('lit'), 95);
  if (!$('sound').checked) return;
  if (!samples) {
    const current = play;
    soundsReady.then(() => {
      if (play === current && playRunning && samples && $('sound').checked) playSound(z);
    });
    return;
  }
  playSound(z);
}

function playSound(z) {
  const source = audio.createBufferSource();
  source.buffer = samples[z === 0 || z === 3 ? 1 : 0];
  source.connect(volume);
  source.start();
}

function initPlay() {
  const dlg = $('playDlg'), stage = $('stage'), modes = $('playModes');
  let timer, owner, restore;
  function draw() {
    const t = performance.now();
    $('elapsed').textContent = ((t - (play.start ?? t)) / 1000).toFixed(1);
    $('rate').textContent = play.rate(t);
    $('total').textContent = play.total;
    $('best').textContent = play.best;
    play.counts.forEach((n, z) => { $('zoneScore').children[z].lastChild.textContent = n; });
    $('playDevice').textContent = playDemo ? 'デモ ・ キーボード入力のみ' :
      `本体受付 ${play.accepted}　出力破棄 ${play.discarded}　判定除外 ${play.rejected}`;
  }
  function stop(msg) {
    if (playRunning) draw();
    playRunning = false;
    clearInterval(timer);
    $('playStop').hidden = true;
    $('playState').textContent = msg;
  }
  function resetCounts() {
    for (const el of $('drum').children) {
      clearTimeout(el.timer);
      el.classList.remove('lit');
    }
    play = new Play(ROLE_KEYS.map(k => values[byName['key_' + k]]));
    $('zoneScore').replaceChildren(...play.keys.map((k, z) => {
      const span = document.createElement('span');
      span.append(ROLES[z].split('（')[0] + '　' + keyName(k), document.createElement('b'));
      return span;
    }));
    draw();
  }
  function reset() {
    stop('最初の一打で計測開始');
    resetCounts();
    playRunning = true;
    timer = setInterval(draw, 50);
  }
  function runningChanged(running, fresh) {
    if (fresh) resetCounts();
    playRunning = running;
    if (play) draw();
  }
  const song = initTjaPlayer(runningChanged);
  const arcade = createNautsPlayer(runningChanged, draw);
  function switchMode() {
    if (modes.hidden && !$('freeMode').checked) {
      $('freeMode').checked = true;
      return;
    }
    const skinned = $('skinMode').checked;
    stage.classList.toggle('skin-mode', skinned);
    $('skinPanel').hidden = !skinned;
    if (!skinned) arcade.leave();
    const tja = $('tjaMode').checked;
    stage.classList.toggle('tja-mode', tja);
    $('tjaPanel').hidden = !tja;
    if (tja) {
      stop('');
      resetCounts();
      song.reset();
    } else if (skinned) {
      song.leave();
      stop('');
      resetCounts();
      arcade.enter();
    } else {
      song.leave();
      reset();
    }
  }
  $('freeMode').onchange = $('tjaMode').onchange = $('skinMode').onchange = switchMode;
  $('btnPlay').onclick = async () => {
    if (busyOp) return;
    keyCaptureStop();
    playDemo = !$('demoBanner').hidden;
    owner = client;
    restore = !playDemo && !$('monOn').checked;
    $('freeMode').checked = true;
    switchMode();
    $('playNotice').textContent = new Set(play.keys).size < 4 ? '重複キーは部位を特定できないため、総打数と秒速のみ集計します' : '';
    dlg.showModal();
    soundsReady = prepareSounds().then(enableAudio);
    if (restore) {
      try { await owner.monitor(true); }
      catch { $('playNotice').textContent += ' 本体の集計を開始できませんでした'; }
    }
  };
  $('playStop').onclick = () => stop('停止中 ・ リセットで再計測');
  $('sound').onchange = enableAudio;
  $('playReset').onclick = () => $('skinMode').checked ? arcade.reset() : $('tjaMode').checked ? song.reset() : reset();
  $('playClose').onclick = () => dlg.close();
  dlg.onclose = () => {
    song.close();
    arcade.close();
    stop('');
    if (document.fullscreenElement === stage) document.exitFullscreen();
    if (restore && owner === client) owner.monitor(false).catch(e => status(formatError(e), true));
  };
  $('expand').hidden = !document.fullscreenEnabled;
  $('expand').onclick = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await stage.requestFullscreen();
    } catch { $('playNotice').textContent = '全画面に切り替えられませんでした'; }
  };
  document.addEventListener('fullscreenchange', () => {
    $('expand').textContent = document.fullscreenElement ? '全画面を終了' : '全画面';
  });
  window.addEventListener('blur', () => {
    if ($('skinMode').checked) arcade.pause();
    else if ($('tjaMode').checked) song.pause();
    else if (playRunning) stop('フォーカスが外れたため停止しました。リセットで再計測');
  });
  window.addEventListener('keydown', e => {
    if (!dlg.open) return;
    if ($('skinMode').checked) { arcade.key(e); return; }
    if (!playRunning) return;
    const code = HID_KEYS[e.code]?.[0];
    if (!play.keys.includes(code)) return;
    e.preventDefault();
    const z = play.key(code, e.repeat, performance.now());
    if (z === undefined) return;
    if ($('tjaMode').checked) {
      if (z >= 0) song.strike(z, e.timeStamp);
    } else if (play.total === 1) {
      $('playState').textContent = '計測中';
      $('playStop').hidden = false;
    } else if (play.unlocksModes && modes.hidden) {
      // Keep the modes available until reload, even after a reset or close.
      modes.hidden = false;
    }
    if (z >= 0) strike(z);
    draw();
  });
}
