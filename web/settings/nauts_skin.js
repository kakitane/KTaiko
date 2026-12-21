// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

'use strict';

// Only browser File objects are used. Skin metadata never becomes a URL or script.
const NautsSkin = (() => {
  const path = s => String(s).replaceAll('\\', '/').normalize('NFC').toLowerCase();
  const valid = name => !/(^|\/)\.{1,2}(\/|$)|^\/|[:\0]/.test(name);
  const key = f => path(f.webkitRelativePath || f.name);
  const mb = 1024 * 1024;
  const compare = new Intl.Collator('ja', { numeric: true }).compare;
  let nextFont = 0;

  function index(files) {
    const configs = files.filter(f => /(^|\/)skinconfig\.json$/.test(key(f)));
    if (configs.length !== 1) throw new Error('SkinConfig.json があるスキンフォルダーを1つ選んでください');
    const prefix = key(configs[0]).slice(0, -'skinconfig.json'.length);
    const map = new Map(), dirs = new Map();
    for (const f of files) {
      const full = key(f);
      if (!full.startsWith(prefix)) continue;
      const name = full.slice(prefix.length);
      if (!valid(name) || !/^(skinconfig\.json$|(image|font|sound)\/.+\.(png|json|aup2|ttf|otf|ogg|wav|mp3)$)/.test(name)) continue;
      map.set(name, f);
      const parts = name.split('/');
      let dir = '';
      for (const part of parts) {
        if (!dirs.has(dir)) dirs.set(dir, new Set());
        dirs.get(dir).add(part);
        dir += part + '/';
      }
    }
    if (![...map.keys()].some(k => k.startsWith('image/') && k.endsWith('.png'))) {
      throw new Error('Image フォルダーにスキン画像が見つかりません');
    }
    const list = dir => [...(dirs.get(path(dir) + '/') || [])].sort(compare);
    return { map, list, clear() { map.clear(); dirs.clear(); } };
  }

  async function json(file, required = false) {
    try {
      if (!file || file.size > mb) throw new Error();
      const obj = JSON.parse(Tja.decode(await file.arrayBuffer()));
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error();
      return obj;
    } catch {
      if (required) throw new Error('SkinConfig.json を読み込めませんでした');
      return {};
    }
  }

  // Bound decoded pixel memory, including animated frames. Never decode the whole directory.
  function textures(files) {
    const cache = new Map(), pending = new Map(), missing = new Set(), queue = [];
    const budget = 96 * mb; // pixels
    let active = 0, pixels = 0, closed = false;
    async function decode({ name, file, resolve }) {
      try {
        const header = new DataView(await file.slice(0, 24).arrayBuffer());
        const w = header.getUint32(16), h = header.getUint32(20);
        if (header.getUint32(0) !== 0x89504e47 || !w || !h || w * h > 24 * mb || closed) throw new Error();
        const bitmap = await createImageBitmap(file);
        if (closed) { bitmap.close(); return; }
        pixels += bitmap.width * bitmap.height;
        cache.set(name, bitmap);
        while (pixels > budget && cache.size > 1) {
          const first = cache.keys().next().value, old = cache.get(first);
          pixels -= old.width * old.height;
          old.close();
          cache.delete(first);
        }
      } catch { missing.add(name); }
      finally {
        pending.delete(name);
        resolve();
        active--;
        pump();
      }
    }
    function pump() {
      while (!closed && queue.length && active < 5) { active++; decode(queue.shift()); }
    }
    function load(name, visible = false) {
      if (pending.has(name)) {
        if (visible) {
          const i = queue.findIndex(item => item.name === name);
          if (i > 0) queue.unshift(queue.splice(i, 1)[0]);
        }
        return pending.get(name);
      }
      const file = files.get('image/' + name + '.png');
      if (closed || !file || file.size > 32 * mb || cached(name) || missing.has(name)) return;
      const ready = new Promise(resolve => {
        const item = { name, file, resolve };
        if (visible) queue.unshift(item);
        else queue.push(item);
      });
      pending.set(name, ready);
      pump();
      return ready;
    }
    function cached(name) {
      const bmp = cache.get(name);
      if (bmp) { cache.delete(name); cache.set(name, bmp); }
      return bmp;
    }
    function get(s) {
      const name = path(s), bmp = cached(name);
      if (!bmp) load(name, true);
      return bmp;
    }
    return {
      get, cached, load, ready: name => cache.has(name) || missing.has(name),
      preload: names => Promise.all(names.map(name => load(path(name)))),
      close() {
        closed = true;
        for (const item of queue.splice(0)) item.resolve();
        for (const img of cache.values()) img.close();
        cache.clear();
        pending.clear();
      }
    };
  }

  async function open(files) {
    const dir = index(files), map = dir.map;
    const config = await json(map.get('skinconfig.json'), true);
    const fontConfig = await json(map.get('font/fontconfig.json'));
    const fontAdjustRaw = await json(map.get('font/fontadjustment.json'));
    const fontAdjust = fontAdjustRaw && typeof fontAdjustRaw.Texts === 'object' && fontAdjustRaw.Texts ? fontAdjustRaw.Texts : {};
    const images = textures(map);
    const fonts = [], id = ++nextFont;
    let closed = false;
    const file = name => map.get(path(name));
    async function font(which, keyName = which + 'FontPath') {
      const target = path(config[keyName] || '');
      if (which === 'english' && !target) return '';
      const f = (valid(target) && /\.(otf|ttf)$/.test(target) && file('font/' + target)) ||
        (which === 'english' ? null : file('font/default.ttf'));
      if (!f || f.size > 32 * mb) return '';
      try {
        const face = new FontFace('LocalSkin' + id + which, await f.arrayBuffer());
        await face.load();
        if (closed) return '';
        document.fonts.add(face);
        fonts.push(face);
        return face.family;
      } catch { return ''; }
    }
    const [main, detail, english] = await Promise.all([
      font('main'), font('detail'), font('english', 'nameplateEnglishFontPath')
    ]);
    const list = name => dir.list('image/' + name);
    const folders = name => list(name).filter(k => list(name + '/' + k).length);
    const motions = new Map();
    function frames(name) {
      if (!motions.has(name)) {
        motions.set(name, list(name).filter(k => /^\d+\.png$/.test(k)).map(k => path(name + '/' + k.slice(0, -4))));
      }
      return motions.get(name);
    }
    const pngs = name => list(name).filter(k => /\.png$/i.test(k)).map(k => name + '/' + k.slice(0, -4));
    const themes = [
      ['上背景','Background/Upper'], ['下背景','Background/Lower/Normal'], ['クリア背景','Background/Lower/Clear'],
      ['踊り子','Dancer'], ['観客','Mob'], ['フッター','Footer']
    ].map(([title, key]) => {
      const options = folders('04.EnsoGame/' + key);
      return { title, key, options: ['', ...options], index: 0 };
    }).filter(row => row.options.length > 1);
    const chars = folders('99.Common/Chara');
    const characters = await Promise.all(chars.map(async folder => {
      const charPath = '99.Common/Chara/' + folder;
      const char = await json(file('image/' + charPath + '/config.json'));
      return { charPath, char, title: char.name || folder };
    }));
    const first = characters.filter(c => /\/\d+\./.test(c.charPath)).at(-1) || characters[0] || { char: {}, charPath: '' };
    const puchiRoot = folders('99.Common/PuchiChara').length ? '99.Common/PuchiChara' : '99.Common/Cosmetic/PuchiChara';
    const puchiList = await Promise.all(folders(puchiRoot).map(async folder => {
      const base = puchiRoot + '/' + folder;
      const cfg = await json(file('image/' + base + '/config.json'));
      const imgPath = base + '/Chara';
      if (!file('image/' + imgPath + '.png')) return null;
      return { title: cfg.charaName || folder, path: imgPath, cfg };
    }));
    const puchis = [{ title: 'なし', path: '', cfg: null }, ...puchiList.filter(Boolean)];
    const plateRoot = '99.Common/NamePlate/Plates';
    const plateList = await Promise.all(folders(plateRoot).map(async folder => {
      const base = plateRoot + '/' + folder;
      const cfg = await json(file('image/' + base + '/plateconfig.json'));
      const hasBase = !!file('image/' + base + '/base.png');
      const hasAnime = !!file('image/' + base + '/anime.aup2');
      if (!hasBase && !hasAnime) return null;
      return { title: folder, id: folder, path: base, hasBase, hasAnime, cfg };
    }));
    const plates = [{ title: '標準', id: '', path: '', hasBase: false, hasAnime: false, cfg: {} }, ...plateList.filter(Boolean)];
    const lastFrame = new Map();
    function sequenceIndex(name, indices, phase, channel = name, seconds = Infinity) {
      const seq = indices?.length ? indices : frames(name);
      if (!seq.length) return;
      // Sample fast beat-synced PNG sequences at up to 60 fps. Select the
      // same subset on each loop, including the first and last pose.
      const count = Math.min(seq.length, Math.max(2, Math.round(seconds * 60)));
      const i = Math.max(0, Math.min(count - 1, Math.floor(phase * count))) || 0;
      const at = j => {
        const k = count === seq.length ? j : Math.round(j * (seq.length - 1) / (count - 1));
        return indices?.length ? path(name + '/' + seq[k]) : seq[k];
      };
      const target = at(i);
      const bmp = images.get(target);
      // A delayed decode must never put a menu pose on the lane, or a previous
      // character in the new character's coordinates. Prefer a recent frame
      // from this sequence, without queueing obsolete frames for decoding.
      const ahead = Math.min(6, count - 1);
      for (let j = 1; j <= ahead; j++) images.load(at((i + j) % count));
      function remember(key, image) {
        lastFrame.set(channel, { name, target: key });
        return image;
      }
      if (bmp) return remember(target, bmp);
      const last = lastFrame.get(channel);
      for (let j = 1; j <= Math.min(i, 8); j++) {
        const key = at(i - j), recent = images.cached(key);
        if (recent) return remember(key, recent);
      }
      const held = last && images.cached(last.target);
      if (last?.name === name && held) return held;
      const first = images.cached(at(0));
      return first ? remember(at(0), first) : held;
    }
    function sequence(name, phase, channel, seconds) {
      return sequenceIndex(name, null, phase, channel, seconds);
    }
    return {
      name: String(config.skinName || 'ローカルスキン').slice(0, 80),
      config, fontConfig, fontAdjust, main, detail, english, characters, ...first,
      puchis, puchiIndex: 0, plates, plateIndex: 0,
      sequence, sequenceIndex, themes,
      list, folders, frames, pngs, file, image: images.get, preload: images.preload,
      imageReady: name => images.ready(path(name)),
      has: name => !!file('image/' + name + '.png'),
      json: name => json(file('image/' + name + '.json')),
      sounds: dir.list('sound/taiko').filter(k => dir.list('sound/taiko/' + k).length),
      close() {
        closed = true;
        images.close();
        for (const face of fonts) document.fonts.delete(face);
        motions.clear();
        lastFrame.clear();
        dir.clear();
      }
    };
  }
  // Capture entries during the drop event. Chromium returns directories in pages.
  async function dropped(transfer, cancelled) {
    const entries = Array.from(transfer.items || [], item => item.webkitGetAsEntry?.()).filter(Boolean);
    if (!entries.some(e => e.isDirectory)) return Array.from(transfer.files);
    const files = [];
    for (const entry of entries) {
      if (cancelled()) return [];
      if (entry.isDirectory) {
        const reader = entry.createReader();
        for (;;) {
          const page = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
          if (!page.length || cancelled()) break;
          entries.push(...page);
        }
      } else if (entry.isFile && /\.(png|json|aup2|ttf|otf|ogg|wav|mp3|m4a|flac|opus|tja|def)$/i.test(entry.name)) {
        files.push(entry);
      }
    }
    const result = [];
    for (let i = 0; i < files.length; i += 32) {
      if (cancelled()) return [];
      const batch = await Promise.all(files.slice(i, i + 32).map(async entry => {
        const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
        Object.defineProperty(file, 'webkitRelativePath', { value: entry.fullPath.slice(1) });
        return file;
      }));
      result.push(...batch);
    }
    return result;
  }
  return { open, index, path, dropped };
})();

if (typeof module !== 'undefined') module.exports = NautsSkin;
// Scene music, cues and hits share the low-latency context with the TJA clock.
function createNautsAudio(ctx, skin, level) {
  const out = ctx.createGain(), hits = ctx.createGain();
  out.connect(ctx.destination);
  hits.connect(ctx.destination);
  out.gain.value = level;
  hits.gain.value = .55;
  const sounds = new Map(), live = new Set();
  let song, requested = '', closed = false, track = 0, generation = 0;
  const folder = 'Taiko/' + skin.sounds[0] + '/';
  async function decode(key) {
    const base = 'Sound/' + key;
    const file = skin.file(base + '.ogg') || skin.file(base + '.wav') || skin.file(base + '.mp3');
    if (!file || file.size > 32 * 1024 * 1024) return;
    try {
      const data = await file.arrayBuffer();
      if (!closed) return await ctx.decodeAudioData(data);
    } catch { /* Optional sounds may use an unsupported codec. */ }
  }
  function get(key) {
    if (!sounds.has(key)) sounds.set(key, decode(key));
    return sounds.get(key);
  }
  function play(buffer, gain, bus, loopStart, start = 0) {
    if (!buffer || closed) return;
    const source = ctx.createBufferSource(), mix = ctx.createGain();
    source.buffer = buffer;
    mix.gain.value = gain;
    mix.connect(bus);
    source.connect(mix);
    if (loopStart != null) {
      source.loop = true;
      source.loopStart = loopStart >= 0 && loopStart < buffer.duration ? loopStart : 0;
    }
    const voice = { source, mix };
    source.onended = () => { source.disconnect(); mix.disconnect(); live.delete(voice); };
    live.add(voice);
    source.start(0, start < buffer.duration ? start : 0);
    return voice;
  }
  function fade() {
    if (!song) return;
    const t = ctx.currentTime;
    song.mix.gain.setTargetAtTime(0, t, .045);
    song.source.stop(t + .22);
    song = null;
  }
  async function bgm(scene, preview, start = 0) {
    if (requested === scene && !preview) return;
    const id = ++track;
    requested = scene;
    fade();
    if (!scene) return;
    const sample = preview || await get('BGM/' + scene);
    if (id !== track || closed) return;
    const loop = skin.config[scene[0].toLowerCase() + scene.slice(1) + 'BGMIntroTimeMs'];
    song = play(sample, preview ? .75 : .55, out, preview ? start : Number(loop) / 1000, start);
  }
  let don, ka, don2, ka2;
  const ready = Promise.all(['don', 'ka', 'don_2P', 'ka_2P'].map(k => get(folder + k)))
    .then(data => { [don, ka, don2, ka2] = data; });
  return {
    ready, bgm, output: out,
    preload: keys => keys.forEach(get),
    hit(rim, second) {
      const sound = rim ? (second && ka2 || ka) : (second && don2 || don);
      if (sound) play(sound, 1, hits);
      return !!sound;
    },
    async cue(key, gain = .85) {
      const id = generation;
      const sample = await get(key);
      if (sample && generation === id) play(sample, gain, out);
    },
    volume(v) { out.gain.setTargetAtTime(v, ctx.currentTime, .02); },
    silence() {
      generation++;
      track++;
      requested = ''; song = null;
      for (const v of live) v.source.stop();
    },
    close() {
      closed = true;
      this.silence();
      out.disconnect();
      hits.disconnect();
      sounds.clear();
    }
  };
}
