// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

'use strict';

// The track and its timing share a fixed coordinate system at every display size.
function createTjaStage(canvas) {
  const g = canvas.getContext('2d');
  const controls = canvas.closest('#stage');
  const selection = controls.querySelector('.tja-selection'), bar = controls.querySelector('#playBar');
  const progress = controls.querySelector('.tja-progress');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const ink = '#17181a', paper = '#fafafa', gray = '#66686d';
  const face = '#ff6558', rim = '#64ceff';
  const start = 332, top = 190, bottom = 362, target = 411, center = 258;
  const bag = new Path2D('M0 -21 Q28 -42 56 -40 C111 -40 111 40 56 40 Q28 42 0 21Z');
  const number = new Intl.NumberFormat('ja-JP');
  const cat = new Path2D('M-47 8 L-42 -42 Q-41 -47 -36 -44 L-15 -29 Q0 -32 15 -29 L36 -44 Q41 -47 42 -42 L47 8 Q51 37 18 37 L-18 37 Q-51 37 -47 8Z');

  function box(x, y, w, h, color, radius = 0) {
    g.fillStyle = color;
    if (!radius) { g.fillRect(x, y, w, h); return; }
    g.beginPath();
    g.roundRect(x, y, w, h, radius);
    g.fill();
  }
  function circle(x, y, r, color, width = 0) {
    g.beginPath();
    g.arc(x, y, r, 0, 2 * Math.PI);
    if (width) {
      g.strokeStyle = color;
      g.lineWidth = width;
      g.stroke();
    } else {
      g.fillStyle = color;
      g.fill();
    }
  }
  function label(text, x, y, size, color, align = 'left', weight = 600, max = 640) {
    g.fillStyle = color;
    g.font = weight + ' ' + size + 'px "Segoe UI", "Yu Gothic UI", Meiryo, sans-serif';
    g.textAlign = align;
    g.textBaseline = 'middle';
    g.fillText(text, x, y, max);
  }

  function mascot(x, y, scale, beat, pulse, dark) {
    g.save();
    g.translate(x, y - 9 * Math.sin(beat * Math.PI / 2) ** 2);
    g.scale(scale, scale);
    g.rotate(.085 * Math.sin(beat * Math.PI / 2));
    g.fillStyle = dark ? ink : paper;
    g.fill(cat);
    g.strokeStyle = ink;
    g.lineWidth = 3;
    g.stroke(cat);
    for (const side of [-1, 1]) {
      const h = 18 - 13 * pulse;
      box(side * 17 - 4, 5 - h / 2, 8, h, dark ? paper : ink, 4);
    }
    g.restore();
  }

  function stage(beat, pulse, cover, floor) {
    const space = top - cover;
    if (space > 40) mascot(164, top - space * .44, space / 140, beat, pulse, true);
    box(0, floor, 1280, 720 - floor, '#efeff0');
    const scale = Math.min(1.25, (floor - bottom - 16) / 112);
    for (let i = 0; i < 5; i++) {
      const x = 152 + 244 * i, phase = beat + i % 2;
      box(x - 57, floor - 3, 114, 6, '#d7d7da', 3);
      if (scale > 0) mascot(x, floor - 45 * scale, scale, phase, pulse, i % 2 === 0);
    }
  }

  function header(chart, value, cover) {
    const title = chart.title || chart.wave || 'TJA';
    if (cover < 24) {
      label(title, 1230, 58, 45, ink, 'right', 750, 635);
      label(chart.name, 1230, 109, 26, gray, 'right');
    } else if (cover < 133) {
      label(title, 1230, (cover + 157) / 2, Math.min(36, 148 - cover), ink, 'right', 750, 635);
    }
    const left = 485, width = 689, mark = left + width * Tja.clear;
    box(left, 162, width, 13, '#dedfe1', 6);
    if (value > 0) box(left, 162, width * value, 13, ink, 6);
    box(mark - 2, 156, 4, 25, ink, 2);
    if (cover < 24) label('クリア', mark, 140, 18, value >= Tja.clear ? ink : gray, 'center');
    label(Math.floor(value * 100) + '%', 1260, 168, 26, ink, 'right', 700, 78);
  }

  function player(round, pulse) {
    box(0, top, start, bottom - top, '#ebebed');
    label(number.format(round.score), 26, 227, 39, ink, 'left', 750, 164);
    label('スコア', 27, 263, 19, gray);
    box(27, 290, 134, 2, '#d1d1d3');
    label(round.chart.name, 27, 324, 24, ink, 'left', 650, 147);
    circle(254, 275, 62, ink);
    label(round.combo, 254, 264, 45 + 4 * pulse, paper, 'center', 750, 104);
    label('コンボ', 254, 303, 18, paper, 'center');
  }

  function note(x, isRim, big) {
    const radius = big ? 44 : 32;
    circle(x, center, radius + 3, ink);
    circle(x, center, radius, isRim ? rim : face);
    if (big) circle(x, center, radius - 6, paper, 3);
  }

  // The red head reaches the target first. The bag grows to its right.
  function balloon(x, ratio, pulse) {
    g.save();
    g.translate(x, center);
    const size = 1 + .38 * ratio + .05 * pulse;
    g.scale(size, size);
    g.fillStyle = '#ffb947';
    g.strokeStyle = ink;
    g.lineWidth = 3;
    g.fill(bag);
    g.stroke(bag);
    box(43, -24, 25, 6, '#fff6db', 3);
    g.restore();
    circle(x, center, 32, ink);
    circle(x, center, 28, face);
    circle(x, center, 28, paper, 3);
  }

  function rollCounter(r, hits, t, cover) {
    const text = r.goal ? 'あと ' + (r.goal - hits) + ' 打' : hits + ' 連打';
    const y = Math.max(91, (cover + 153) / 2);
    label(text, target, y, 33, ink, 'center', 750, 200);
    box(target - 68, y + 24, 136, 6, '#dedfe1', 3);
    box(target - 68, y + 24, 136 * (r.end - t) / (r.end - r.time), 6, ink, 3);
  }

  function burst(age) {
    if (still.matches || age >= .24) return;
    g.save();
    g.translate(target, center);
    g.globalAlpha = 1 - age / .24;
    for (let i = 0; i < 10; i++) {
      g.rotate(Math.PI / 5);
      box(-2, 40 + age * 120, 4, 15, '#ffb947', 2);
    }
    g.restore();
  }

  function track(round, t, constant, gogo, pulse, cover) {
    const { notes, rolls, bars } = round.chart;
    const speed = n => (constant ? 3.2 : n.speed) * 232;
    const x = n => target + (n.time - t) * speed(n);
    box(start, top, 1280 - start, bottom - top, ink);
    box(start, center - 1, 1280 - start, 2, '#353638');
    box(start, 326, 1280 - start, bottom - 326, '#333438');
    if (gogo) box(start, top, 1280 - start, 5, '#88898c');
    g.save();
    g.beginPath();
    g.rect(start, top, 1280 - start, bottom - top);
    g.clip();
    for (const bar of bars) {
      const bx = x(bar);
      if (bx >= start && bx <= 1280) box(bx, top, 2, 326 - top, '#47484c');
    }
    circle(target, center, 49, paper, 4);
    circle(target, center, 33, '#57595d', 2);
    if (pulse > 0) {
      g.globalAlpha = pulse;
      circle(target, center, 50 + 16 * (1 - pulse), paper, 3);
      g.globalAlpha = 1;
    }
    const active = rolls[round.rollIndex];
    const rolling = active && active.time <= t && t < active.end && (!active.goal || round.hits < active.goal);
    for (let i = round.rollIndex; i < rolls.length; i++) {
      const r = rolls[i], hits = i === round.rollIndex ? round.hits : 0;
      if (r.goal && hits >= r.goal) continue;
      const a = x(r), b = target + (r.end - t) * speed(r);
      if (a > 1330 || b < target) continue;
      if (r.goal) {
        if (a > target) balloon(a, 0, 0);
      } else {
        const left = Math.max(start - 50, a), radius = r.type === 6 ? 40 : 29;
        box(left - radius, center - radius, Math.min(1330, b) - left + 2 * radius,
          radius * 2, paper, radius);
        box(left - 3, center - 12, 6, 24, ink, 3);
      }
    }
    for (let i = notes.length - 1; i >= round.index; i--) {
      const n = notes[i], nx = x(n);
      if (nx >= start - 50 && nx <= 1330) note(nx, n.rim, n.big);
    }
    const f = round.feedback;
    if (rolling && active.goal) balloon(target, round.hits / active.goal, pulse);
    if (f?.popped) burst(t - f.time);
    g.restore();
    if (rolling) {
      rollCounter(active, round.hits, t, cover);
    } else if (f && t - f.time < .38 && (!f.balloon || f.popped)) {
      label(f.popped ? '成功' : f.label, target, 159, 34, ink, 'center', 750, 132);
      if (f.ms != null) label((f.ms > 0 ? '+' : '') + f.ms + ' ms', target, 344, 21, paper, 'center');
    }
  }

  function draw(round, t, constant) {
    if (!canvas.clientWidth || !canvas.clientHeight) return;
    const w = Math.min(2560, Math.round(canvas.clientWidth * (window.devicePixelRatio || 1)));
    const h = Math.round(w * 9 / 16);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const chart = round.chart;
    const cue = Tja.timing(chart, t);
    const beat = still.matches ? 0 : cue.beat;
    const pulse = round.feedback && round.feedback.label !== '不可' && !still.matches
      ? Math.max(0, 1 - Math.abs(t - round.feedback.time) / .16) : 0;
    g.setTransform(w / 1280, 0, 0, h / 720, 0, 0);
    box(0, 0, 1280, 720, paper);
    // Keep the lane fixed when fullscreen controls cover the top and bottom.
    let cover = 0, floor = 634;
    if (document.fullscreenElement === controls && !controls.classList.contains('hide-controls')) {
      const rect = canvas.getBoundingClientRect(), row = selection.getBoundingClientRect();
      const edge = row.top > rect.top + rect.height / 2 ? bar.getBoundingClientRect().bottom : row.bottom;
      cover = Math.max(0, (edge - rect.top) * 720 / rect.height);
      floor = Math.min(floor, (progress.getBoundingClientRect().top - rect.top) * 720 / rect.height - 8);
    }
    stage(beat, pulse, cover, floor);
    header(chart, round.gauge, cover);
    player(round, pulse);
    track(round, t, constant, cue.gogo, pulse, cover);
  }
  return { draw };
}
