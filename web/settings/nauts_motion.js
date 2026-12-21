// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

'use strict';

// A restricted, data-only reader for image layers in AviUtl2 projects.
// Ignore scripts, plugins, audio tracks and project paths. Resolve images by local basename.
const NautsMotion = (() => {
  function bezier(t, a, b) {
    const s = 1 - t;
    return 3 * s * t * (s * a + t * b) + t * t * t;
  }
  function property(raw, fallback = 0) {
    const [values, control] = String(raw ?? '').split('|');
    const [a, b, method] = values.split(',');
    const start = parseFloat(a), end = parseFloat(b);
    if (!Number.isFinite(start)) return () => fallback;
    if (!Number.isFinite(end) || start === end || !method) return () => start;
    const points = control?.split(',').map(Number);
    if (points?.length === 4 && points.every(Number.isFinite)) {
      const [x1, y1, x2, y2] = points;
      return t => {
        if (t <= 0 || t >= 1) return t <= 0 ? start : end;
        let l = 0, r = 1;
        for (let i = 0; i < 11; i++) {
          const m = (l + r) / 2;
          if (bezier(m, x1, 1 - x2) < t) l = m;
          else r = m;
        }
        return start + (end - start) * bezier((l + r) / 2, y1, 1 - y2);
      };
    }
    return t => start + (end - start) * (method.includes('加減速') ? t * t * (3 - 2 * t) : t);
  }

  function object(data, effects) {
    const [first, last] = String(data.frame).split(',').map(Number), layer = Number(data.layer);
    if (!Number.isInteger(layer) || layer < 0 || !Number.isInteger(first) || !Number.isInteger(last) ||
        first < 0 || last < first || last > 10000000 || data.hidden === '1') return;
    const group = effects['グループ制御'];
    const draw = group || effects['標準描画'];
    if (!draw) return;
    const path = effects['画像ファイル']?.['ファイル']?.split(/[\\/]/).pop();
    if (!group && !path?.match(/^[^:]+\.png$/i)) return;
    const resize = effects['拡大率'] || effects['リサイズ'] || {};
    const flip = effects['反転'] || {}, clip = effects['クリッピング'] || {};
    return {
      layer, first, last,
      group: !!group, count: Number(group?.['対象レイヤー数']) || Infinity,
      image: path?.slice(0, -4),
      x: property(draw.X), y: property(draw.Y),
      cx: property(draw['中心X']), cy: property(draw['中心Y']),
      rotation: property(draw['Z軸回転']), zoom: property(draw['拡大率'], 100),
      opacity: property(draw['透明度']), blend: ({ 加算: 'lighter', 乗算: 'multiply' })[draw['合成モード']],
      size: property(resize['拡大率'], 100), sx: property(resize.X, 100), sy: property(resize.Y, 100),
      flipX: flip['左右反転'] === '1' ? -1 : 1, flipY: flip['上下反転'] === '1' ? -1 : 1,
      top: property(clip['上']), left: property(clip['左']), right: property(clip['右']), bottom: property(clip['下'])
    };
  }
  function parse(text) {
    const scene = Object.create(null), items = new Map();
    let section;
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith('[')) {
        section = line === '[scene.0]' ? scene : null;
        const match = line.match(/^\[(\d+)(?:\.(\d+))?\]$/);
        if (!match) continue;
        if (items.size >= 18000) break;
        const [, key, part] = match;
        if (!part) {
          section = Object.create(null);
          items.set(key, { data: section, effects: [] });
        } else if (items.has(key)) {
          section = Object.create(null);
          items.get(key).effects.push(section);
        }
      } else if (section) {
        const i = line.indexOf('=');
        if (i > 0) section[line.slice(0, i)] = line.slice(i + 1);
      }
    }
    const width = Number(scene['video.width']), height = Number(scene['video.height']);
    if (!(width > 0 && height > 0 && width <= 16384 && height <= 16384)) return;
    const layers = new Map(), images = new Set();
    let length = 0;
    for (const { data, effects } of items.values()) {
      const obj = object(data, Object.fromEntries(effects.filter(e => e.disabled !== '1').map(e => [e['effect.name'], e])));
      if (!obj || obj.layer > 512) continue;
      if (!layers.has(obj.layer)) layers.set(obj.layer, []);
      layers.get(obj.layer).push(obj);
      length = Math.max(length, obj.last + 1);
      if (obj.image) images.add(obj.image);
    }
    if (!images.size) return;
    const tracks = [...layers.keys()].sort((a,b) => a - b).map(k => layers.get(k).sort((a,b) => a.first - b.first));
    const fps = Number(scene['video.rate']) / (Number(scene['video.scale']) || 1);
    return { width, height, length, images, tracks, fps: Number.isFinite(fps) && fps > 0 ? fps : 60 };
  }
  function active(track, frame) {
    let lo = 0, hi = track.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (track[mid].first <= frame) lo = mid + 1;
      else hi = mid;
    }
    const obj = track[lo - 1];
    if (obj && frame < obj.last + 1) return obj;
  }
  function draw(scene, ctx, image, frame, x = 0, y = 0) {
    const groups = [];
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, scene.width, scene.height);
    ctx.clip();
    ctx.translate(x + scene.width / 2, y + scene.height / 2);
    for (const track of scene.tracks) {
      const item = active(track, frame);
      if (!item) continue;
      const u = Math.min(1, (frame - item.first) / Math.max(1, item.last - item.first));
      const dx = item.x(u), dy = item.y(u);
      const size = item.size(u) * item.zoom(u) / 1000000;
      const sx = size * item.sx(u) * item.flipX, sy = size * item.sy(u) * item.flipY;
      const rotation = item.rotation(u) * Math.PI / 180;
      const opacity = Math.min(1, Math.max(0, 1 - item.opacity(u) / 100));
      if (item.group) {
        groups.push({ last: item.layer + item.count, dx, dy, sx, sy, rotation, opacity });
        continue;
      }
      if (!opacity || !sx || !sy) continue;
      const bmp = image(item.image);
      if (!bmp) continue;
      const left = item.left(u), top = item.top(u);
      const w = bmp.width - left - item.right(u), h = bmp.height - top - item.bottom(u);
      if (w <= 0 || h <= 0) continue;
      ctx.save();
      // Apply parent transforms before the child's translation so its orbit
      // and its size both follow the animated group pivot.
      for (const group of groups) {
        if (group.last < item.layer) continue;
        ctx.translate(group.dx, group.dy);
        if (group.rotation) ctx.rotate(group.rotation);
        if (group.sx !== 1 || group.sy !== 1) ctx.scale(group.sx, group.sy);
        ctx.globalAlpha *= group.opacity;
      }
      ctx.globalAlpha *= opacity;
      if (item.blend) ctx.globalCompositeOperation = item.blend;
      ctx.translate(dx, dy);
      if (rotation) ctx.rotate(rotation);
      ctx.scale(sx, sy);
      ctx.drawImage(bmp, left, top, w, h, left - bmp.width / 2 - item.cx(u), top - bmp.height / 2 - item.cy(u), w, h);
      ctx.restore();
    }
    ctx.restore();
  }
  async function load(skin, folder, name = 'Anime') {
    const file = skin.file('Image/' + folder + '/' + name + '.aup2');
    if (!file || file.size > 8 * 1024 * 1024) return;
    try {
      const scene = parse(Tja.decode(await file.arrayBuffer()));
      if (!scene) return;
      const paths = new Map([...scene.images].map(k => [k, folder + '/' + k]));
      const available = [...paths.values()].filter(skin.has).slice(0, 64);
      if (!available.length) return;
      const image = k => skin.image(paths.get(k));
      const preload = () => skin.preload(available);
      preload();
      return {
        width: scene.width, height: scene.height, length: scene.length, fps: scene.fps, preload,
        ready: () => available.every(skin.imageReady),
        draw: (ctx, frame, x, y) => draw(scene, ctx, image, frame, x, y),
        loop: (ctx, seconds, x, y, start = 0) => {
          let f = Math.max(0, seconds * scene.fps);
          if (f >= scene.length) {
            const first = Math.max(0, Math.min(scene.length - 1, Number(start) || 0));
            f = first + (f - first) % (scene.length - first);
          }
          draw(scene, ctx, image, f, x, y);
        }
      };
    } catch { /* Optional projects can be missing or use an unsupported format. */ }
  }
  return { parse, active, draw, load, property };
})();

if (typeof module !== 'undefined') module.exports = NautsMotion;
