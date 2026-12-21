// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

// Single-player TJA. All times are seconds relative to the start of the audio.
'use strict';

const Tja = (() => {
  const names = ['かんたん', 'ふつう', 'むずかしい', 'おに', '裏'];
  const levels = ['easy', 'normal', 'hard', 'oni', 'edit'];
  const good = 0.03, ok = 0.075, clear = .8;

  function decode(bytes) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { return new TextDecoder('shift_jis').decode(bytes); }
  }

  function numeric(text, key, positive = false) {
    const n = Number(text);
    if (!text || !Number.isFinite(n) || (positive && n <= 0)) throw new Error(key + ' の値が不正です');
    return n;
  }

  function course(meta, lines) {
    const notes = [], rolls = [], bars = [], measures = [];
    const balloons = (meta.BALLOON || '').split(',').map(Number);
    let bpm = numeric(meta.BPM, 'BPM', true), time = 0 - numeric(meta.OFFSET ?? '0', 'OFFSET');
    let scroll = 1, beats = 4, linesOn = true, gogo = false, roll = null, balloon = 0;
    let measure = [], slots = 0, beat = 0;
    const cues = [{ time, bpm, beat, gogo }];
    const point = () => ({ time, speed: bpm * scroll / 60, gogo });
    function command(line) {
      const [key, arg] = line.split(/\s+/);
      switch (key.toUpperCase()) {
        case '#BPMCHANGE': bpm = numeric(arg, key, true); break;
        case '#MEASURE': {
          const [a, b] = arg?.split('/') || [];
          beats = numeric(a, key, true) * 4 / numeric(b, key, true);
          break;
        }
        case '#SCROLL': scroll = numeric(arg, key, true); break;
        case '#DELAY': time += numeric(arg, key); break;
        case '#GOGOSTART': gogo = true; break;
        case '#GOGOEND': gogo = false; break;
        case '#BARLINEOFF': linesOn = false; break;
        case '#BARLINEON': linesOn = true; break;
        case '#BRANCHSTART': throw new Error('分岐譜面には対応していません');
        case '#BMSCROLL': case '#HBSCROLL': throw new Error(key + ' には対応していません');
      }
    }
    // A command can split a measure across multiple lines. Count all slots
    // before advancing the clock and apply each command at its exact position.
    function flush() {
      if (!slots) { measure.push('0'); slots = 1; }
      let first = true;
      for (const item of measure) {
        if (item[0] === '#') {
          command(item);
          cues.push({ time, bpm, beat, gogo });
          continue;
        }
        if (first) {
          measures.push(time);
          if (linesOn) bars.push(point());
        }
        first = false;
        for (const digit of item) {
          const n = Number(digit);
          if (n === 8) {
            if (roll) { roll.end = time; rolls.push(roll); roll = null; }
          } else if (n === 9 && roll?.type === 9) {
            // The second 9 is a marker inside the same balloon.
          } else if (n > 0) {
            if (roll) throw new Error('連打の終端がありません');
            if (n <= 4) notes.push({ ...point(), rim: n % 2 === 0, big: n >= 3 });
            else roll = { ...point(), type: n, goal: n >= 7 ? balloons[balloon++] || 1 : 0 };
          }
          time += beats * 60 / bpm / slots;
          beat += beats / slots;
        }
      }
      slots = 0;
      measure = [];
    }
    for (const line of lines) {
      if (line.startsWith('#')) { measure.push(line); continue; }
      const data = line.replace(/\s/g, '');
      if (/[^\d,]/.test(data)) throw new Error('未対応の音符があります');
      for (const part of data.match(/\d+|,/g) || []) {
        if (part === ',') flush();
        else { slots += part.length; measure.push(part); }
      }
    }
    if (slots || roll || (!notes.length && !rolls.length)) throw new Error('譜面の区切りや音符を確認してください');
    if (!Number.isFinite(time) || time > 36000 || notes.some((n, i) => i && n.time < notes[i - 1].time))
      throw new Error('譜面の時刻が不正です');
    const raw = meta.COURSE || 'Oni';
    const rank = /^\d$/.test(raw) ? Number(raw) : levels.indexOf(raw.toLowerCase());
    const name = (names[rank] || raw) + (meta.LEVEL ? ' ★' + meta.LEVEL : '');
    return { notes, rolls, bars, measures, cues, name, rank, level: Number(meta.LEVEL) || 0,
      scoreInit: Number((meta.SCOREINIT || '').split(',')[0]) || 0,
      scoreDiff: Number(meta.SCOREDIFF) || 0,
      duration: time, title: meta.TITLEJA || meta.TITLE, wave: meta.WAVE };
  }

  function parse(text) {
    const meta = Object.create(null), courses = [];
    let lines = null;
    for (const src of text.split(/\r\n?|\n/)) {
      const line = src.split('//')[0].trim();
      if (!line) continue;
      if (/^#START\b/i.test(line)) {
        if (lines) throw new Error('#END がありません');
        lines = [];
      } else if (/^#END\b/i.test(line) && lines) {
        courses.push(course(meta, lines));
        lines = null;
        delete meta.BALLOON;
        delete meta.SCOREINIT;
        delete meta.SCOREDIFF;
      } else if (lines) lines.push(line);
      else {
        const i = line.indexOf(':');
        if (i > 0) meta[line.slice(0, i).trim().toUpperCase()] = line.slice(i + 1).trim();
      }
    }
    if (lines || !courses.length) throw new Error('TJA の #START と #END を確認してください');
    return courses.sort((a, b) => a.rank - b.rank);
  }

  // Cues may share a timestamp. A positive #DELAY holds the current beat
  // until the next cue, even if a tempo change occurs at the same beat.
  function timing(chart, time) {
    const cues = chart.cues;
    let i = 0;
    while (i + 1 < cues.length && cues[i + 1].time <= time) i++;
    const cue = cues[i];
    const beat = cue.beat + (time - cue.time) * cue.bpm / 60;
    return { beat: Math.min(beat, cues[i + 1]?.beat ?? Infinity), gogo: cue.gogo, bpm: cue.bpm };
  }

  class Round {
    constructor(chart) {
      this.chart = chart;
      this.index = this.rollIndex = this.combo = this.maxCombo = 0;
      this.good = this.ok = this.miss = this.drumroll = this.balloons = 0;
      this.hits = 0;
      this.feedback = null;
    }
    // Practice scoring is independent of a chart's arcade score metadata.
    get score() { return this.good * 1000 + this.ok * 500 + this.drumroll * 100; }
    get gauge() {
      return Math.min(1, (this.good + this.ok * .5) / Math.max(1, this.chart.notes.length));
    }
    advance(t) {
      const { notes, rolls } = this.chart;
      while (this.index < notes.length && notes[this.index].time < t - ok) {
        const note = notes[this.index++];
        this.combo = 0;
        this.miss++;
        this.feedback = { time: note.time + ok, label: '不可' };
      }
      while (this.rollIndex < rolls.length && rolls[this.rollIndex].end <= t) {
        this.rollIndex++;
        this.hits = 0;
      }
    }
    strike(t, rim) {
      this.advance(t);
      // A balloon can start within the timing window of the preceding note.
      const roll = this.chart.rolls[this.rollIndex];
      if (roll?.goal && t >= roll.time && this.hits < roll.goal && !rim) {
        this.hits++;
        this.drumroll++;
        if (this.hits === roll.goal) this.balloons++;
        this.feedback = { time: t, balloon: true, popped: this.hits === roll.goal };
        return;
      }
      // Fast patterns can have overlapping windows. A missed stroke must
      // not steal the next correctly timed stroke.
      const { notes } = this.chart;
      let best = -1, diff;
      for (let i = this.index; i < notes.length && notes[i].time <= t + ok; i++) {
        const delta = t - notes[i].time;
        if (rim === notes[i].rim && (best < 0 || Math.abs(delta) < Math.abs(diff))) {
          best = i;
          diff = delta;
        }
      }
      if (best >= 0) {
        if (best > this.index) {
          this.miss += best - this.index;
          this.combo = 0;
          this.index = best;
        }
        const accurate = Math.abs(diff) <= good;
        if (accurate) this.good++;
        else this.ok++;
        this.maxCombo = Math.max(this.maxCombo, ++this.combo);
        this.index++;
        this.feedback = { time: t, label: accurate ? '良' : '可', ms: Math.round(diff * 1000) };
        return;
      }
      if (!roll || roll.goal || t < roll.time) return;
      this.hits++;
      this.drumroll++;
      this.feedback = { time: t, label: this.hits + ' 連打' };
    }
  }
  return { parse, decode, timing, Round, clear };
})();
if (typeof module !== 'undefined') module.exports = Tja;
