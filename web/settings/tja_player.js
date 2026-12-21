// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

'use strict';

// Use the audio output clock for both rendering and input, including slow practice.
function createTjaTransport() {
  let source, origin, speed, startAt, displayed;
  function stop() {
    if (source) { source.stop(); source.disconnect(); source = null; }
  }
  function start(buffer, gain, offset, rate = 1) {
    stop();
    speed = rate;
    displayed = startAt = offset;
    origin = audio.currentTime + .06 - offset / rate;
    if (offset >= buffer.duration) return;
    source = audio.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    source.connect(gain);
    source.start(origin + Math.max(0, offset) / rate, Math.max(0, offset));
  }
  function time(timestamp) {
    const when = timestamp ?? performance.now();
    const stamp = audio.getOutputTimestamp?.();
    const at = stamp?.performanceTime > 0 ? stamp.contextTime + (when - stamp.performanceTime) / 1000
      : audio.currentTime + (when - performance.now()) / 1000;
    // The output clock trails a newly scheduled source. Hold the paused frame
    // until playback catches up, but judge queued keys at their own timestamps.
    const position = Math.max(startAt, (Math.min(at, audio.currentTime) - origin) * speed);
    if (timestamp != null) return position;
    displayed = Math.max(displayed, position);
    return displayed;
  }
  function frame(end) {
    const previous = displayed;
    const position = Math.min(end, time());
    // After a long task, rAF can run before keydowns queued during the stall.
    // Draw at audio time, but give the input queue a turn before expiring notes.
    // Round.strike still checks the original timestamp against the usual windows.
    const advanceTo = previous < end && displayed - previous > .05 * speed ? previous : position;
    return { position, advanceTo };
  }
  return { start, stop, time, frame };
}

function initTjaPlayer(setRunning) {
  const transport = createTjaTransport();
  const lane = $('lane'), picker = $('tjaFiles'), action = $('songPlay'), select = $('course');
  const renderer = createTjaStage(lane);
  const stage = $('stage');
  let controlsTimer;
  function showControls() {
    clearTimeout(controlsTimer);
    stage.classList.remove('hide-controls');
    if (state === 'playing' && document.fullscreenElement === stage) {
      controlsTimer = setTimeout(() => stage.classList.add('hide-controls'), 1800);
    }
  }
  let charts, music, gain, round, waiting, loading = 0, frame, position, end;
  let state = 'empty';
  const clock = t => Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0');
  function draw() {
    if (!round || $('tjaPanel').hidden) return;
    renderer.draw(round, position, $('constantScroll').checked);
    const done = state === 'done';
    const label = done ? '最大コンボ' : 'コンボ';
    if ($('comboLabel').textContent !== label) $('comboLabel').textContent = label;
    for (const [id, n] of [['tjaGood',round.good], ['tjaOk',round.ok], ['tjaMiss',round.miss],
      ['tjaRoll',round.drumroll], ['tjaCombo',done ? round.maxCombo : round.combo]]) {
      if ($(id).textContent !== String(n)) $(id).textContent = n;
    }
    $('songProgress').value = Math.max(0, position);
    const times = clock(Math.max(0, position)) + ' / ' + clock(end);
    if ($('songTime').textContent !== times) $('songTime').textContent = times;
  }
  function halt() {
    clearTimeout(controlsTimer);
    stage.classList.remove('hide-controls');
    cancelAnimationFrame(frame);
    transport.stop();
    setRunning(false);
  }
  function pause() {
    if (state !== 'playing') return;
    position = Math.min(end, transport.time());
    round.advance(position);
    halt();
    state = 'paused';
    action.textContent = '再開';
    draw();
  }
  function reset() {
    halt();
    if (!music) return;
    const chart = charts[select.selectedIndex];
    round = new Tja.Round(chart);
    state = 'ready';
    const first = Math.min(chart.notes[0]?.time ?? Infinity, chart.rolls[0]?.time ?? Infinity);
    position = Math.min(0, first - 1);
    end = Math.max(music.duration, (chart.notes.at(-1)?.time ?? 0) + .5, chart.rolls.at(-1)?.end ?? 0);
    $('songProgress').max = end;
    $('songTitle').textContent = chart.title || chart.wave;
    $('songHint').textContent = chart.notes.length + ' 音符';
    $('songState').textContent = '';
    action.textContent = '演奏開始';
    setRunning(false, true);
    draw();
  }
  function animate() {
    if (state !== 'playing') return;
    const sample = transport.frame(end);
    position = sample.position;
    round.advance(sample.advanceTo);
    if (sample.advanceTo >= end) {
      halt();
      state = 'done';
      action.textContent = 'もう一度';
      $('songHint').textContent = (round.gauge >= Tja.clear ? 'クリア' : '演奏終了') +
        '　' + round.score + ' 点　' + (round.good + round.ok) + ' / ' + round.chart.notes.length +
        ' 音符　風船 ' + round.balloons + ' 個';
    } else frame = requestAnimationFrame(animate);
    draw();
  }
  action.onclick = async () => {
    if (state === 'playing') { pause(); return; }
    if (state === 'done') reset();
    const current = round;
    try {
      await audio.resume();
      if (!current || current !== round || $('tjaPanel').hidden || state === 'playing') return;
      transport.start(music, gain, position);
      state = 'playing';
      showControls();
      action.textContent = '一時停止';
      setRunning(true);
      animate();
    } catch {
      halt();
      state = 'paused';
      action.textContent = '再開';
      $('songState').textContent = '音源を再生できませんでした';
    }
  };

  function leave() {
    loading++;
    halt();
    $('songState').textContent = '';
  }
  function close() {
    leave();
    if (gain) gain.disconnect();
    gain = charts = music = round = waiting = null;
    state = 'empty';
    $('tjaPicker').hidden = false;
    $('tjaLoaded').hidden = true;
    $('tjaOpen').textContent = 'TJAと音源を選択';
    $('songTitle').textContent = '';
    select.replaceChildren();
  }
  async function load(files) {
    if (!files.length) return;
    pause();
    const token = ++loading;
    const message = $('songState');
    message.classList.remove('bad');
    message.textContent = '読み込み中…';
    try {
      const scores = files.filter(f => /\.tja$/i.test(f.name));
      if (scores.length > 1) throw new Error('TJA は1つだけ選択してください');
      const score = scores[0] || waiting;
      if (!score) throw new Error('TJA と音源を一緒に選択してください');
      if (score.size > 4 * 1024 * 1024) throw new Error('譜面ファイルが大きすぎます');
      const parsed = Tja.parse(Tja.decode(await score.arrayBuffer()));
      if (token !== loading) return;
      const waves = files.filter(f => /\.(ogg|wav|mp3|m4a|flac|opus)$/i.test(f.name));
      const name = parsed[0].wave?.split(/[/\\]/).pop();
      const wave = waves.find(f => f.name.toLowerCase() === name?.toLowerCase()) || (waves.length === 1 && waves[0]);
      if (!wave) {
        waiting = score;
        $('tjaOpen').textContent = '音源を選択';
        message.textContent = (name || '曲の音源') + ' を選択してください';
        return;
      }
      if (wave.size > 100 * 1024 * 1024) throw new Error('音源が大きすぎます');
      const buffer = await audio.decodeAudioData(await wave.arrayBuffer());
      if (token !== loading) return;
      if (!gain) {
        gain = audio.createGain();
        gain.connect(audio.destination);
      }
      gain.gain.value = $('songVolume').value / 100;
      charts = parsed;
      music = buffer;
      waiting = null;
      select.replaceChildren(...charts.map(c => new Option(c.name)));
      $('tjaPicker').hidden = true;
      $('tjaLoaded').hidden = false;
      reset();
    } catch (e) {
      if (token !== loading) return;
      message.classList.add('bad');
      message.textContent = e.name === 'EncodingError' ? '音源を再生できません。形式を確認してください' : e.message;
    }
  }
  $('tjaOpen').onclick = $('tjaChange').onclick = () => { pause(); picker.click(); };
  picker.onchange = () => { load(Array.from(picker.files)); picker.value = ''; };
  stage.addEventListener('pointermove', showControls);
  stage.addEventListener('pointerdown', showControls);
  stage.addEventListener('focusin', showControls);
  document.addEventListener('fullscreenchange', showControls);
  stage.ondragover = e => e.preventDefault();
  stage.ondrop = e => {
    e.preventDefault();
    if ($('playModes').hidden || $('skinMode').checked) return;
    if (!$('tjaMode').checked) $('tjaMode').click();
    load(Array.from(e.dataTransfer.files));
  };
  select.onchange = reset;
  $('songVolume').oninput = () => { if (gain) gain.gain.value = $('songVolume').value / 100; };
  $('constantScroll').onchange = draw;
  new ResizeObserver(() => { if (state !== 'playing') draw(); }).observe(lane);
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  return {
    pause, reset, leave, close,
    strike(z, timestamp) {
      if (state !== 'playing') return;
      round.strike(transport.time(timestamp), z === 0 || z === 3);
    }
  };
}
