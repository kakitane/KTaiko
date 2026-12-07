// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

// KTaiko settings page (WebUSB; WebHID with ?hid). Parameter ranges come from the device (PARAM_INFO), labels from below.
'use strict';
const { Client, FLAGS, CAP_STATE, PROTO_VERSION, fwOlder } = window.KTaikoProto;
// PC mode USB IDs: 1209:D0CA from firmware 1.0.0, 1209:0001 (pid.codes test ID) up to 0.5.2
const VID = 0x1209, PIDS = [0xD0CA, 0x0001];

const ROLES = ['左ふち（カッ）', '左面（ドン）', '右面（ドン）', '右ふち（カッ）'];
const ROLE_KEYS = ['l_rim', 'l_face', 'r_face', 'r_rim'];
// [name, unit, help]: short names, the help says what the value does and when to raise or lower it
const LABELS = {
  refractory_ms: ['多重防止期間', 'ms', '叩いた後、同じセンサーで次の打撃を受け付けない期間。同じ部位で多重が起きる場合は上げる。上げすぎると連打が入らなくなる'],
  dyn_start_pct: ['多重防止しきい値', '%', '叩いた後、そのセンサーのしきい値を打撃の強さのこの % まで上げる（残響で複数回入るのを防ぐ）。1 回叩いて 2 回以上入るなら上げる。上げすぎると連打が入らなくなる'],
  dyn_tau_ms: ['しきい値減衰時間', 'ms', '上げたしきい値が元に戻る速さ。残響が長い太鼓なら長く'],
  face_to_rim_pct: ['面→ふちのクロストーク', '%', '面を叩いたとき、同じ側のふちの反応がその打撃のこの % 未満なら、振動の伝わりとして捨てる。面を叩いてふちも入るなら上げる'],
  rim_to_face_pct: ['ふち→面のクロストーク', '%', 'ふちを叩いたとき、同じ側の面の反応がこの % 未満なら捨てる。ふちを叩いて面も入るなら上げる'],
  face_to_rim_l_pct: ['左面→左ふちのクロストーク', '%', '左面を叩いたとき、左ふちの反応がこの % 未満なら捨てる。左面を叩いて左ふちも入るなら上げる'],
  rim_to_face_l_pct: ['左ふち→左面のクロストーク', '%', '左ふちを叩いたとき、左面の反応がこの % 未満なら捨てる。左ふちを叩いて左面も入るなら上げる'],
  face_to_rim_r_pct: ['右面→右ふちのクロストーク', '%', '右面を叩いたとき、右ふちの反応がこの % 未満なら捨てる。右面を叩いて右ふちも入るなら上げる'],
  rim_to_face_r_pct: ['右ふち→右面のクロストーク', '%', '右ふちを叩いたとき、右面の反応がこの % 未満なら捨てる。右ふちを叩いて右面も入るなら上げる'],
  xtalk_l2r_pct: ['左→右のクロストーク', '%', '左側を叩いたとき、右側の反応がこの % 未満なら捨てる。左を叩いて右も入るなら上げ、左右同時の大音符で右が抜けるなら下げる'],
  xtalk_r2l_pct: ['右→左のクロストーク', '%', '右側を叩いたとき、左側の反応がこの % 未満なら捨てる。右を叩いて左も入るなら上げ、左右同時の大音符で左が抜けるなら下げる'],
  face_rim_lock_ms: ['面⇔ふち排他期間', 'ms', '面を受け付けたあと、この時間はふちを受け付けない（ふちのあとの面も同じ）。面とふちが一緒に入るなら上げる。上げすぎると、面とふちを素早く続けて叩いたときに後の打撃が入らない。0 で使わない（そのときは自動調整をやり直す）'],
  cross_mask_pct: ['クロストークマスク', '%', '打撃のあと、ほかのセンサーのしきい値を一時的に打撃の強さのこの % まで上げる（遅れて届く振動を打撃にしない）'],
  scan_us: ['判定期間', 'µs', '最初の反応から、どのセンサーが一番強いかを比べ終えるまでの時間。長いほど誤判定しにくくなるが、遅延が増える'],
  early_decide: ['早期確定', '', '一番強いセンサーがはっきりしたら、判定期間の終わりを待たずに確定して遅延を減らす'],
  led_hit: ['LED 点滅', '', '受け付けた打撃ごとにモード LED を点滅させる'],
  key_hold_ms: ['キー押下時間', 'ms', 'PC モードで 1 打あたりキーを押している時間。メモ帳では入力されるがゲームでは反応しないといった場合には大きく'],
  sw_hold_ms: ['ボタン押下時間', 'ms', 'Switch モードで 1 打あたりボタンを押している時間。ゲームで入らない打撃があるなら長く'],
  sw_spread: ['連打用ボタン数', '個', '連打のとき、部位ごとのボタンを何個まで使い分けるか'],
};
const labelOf = (name) => (LABELS[name] || [name])[0];
const DET_GROUPS = [
  ['多重防止', ['refractory_ms', 'dyn_start_pct', 'dyn_tau_ms']],
  ['クロストーク', ['face_rim_lock_ms', 'face_to_rim_l_pct', 'rim_to_face_l_pct', 'face_to_rim_r_pct', 'rim_to_face_r_pct', 'face_to_rim_pct',
    'rim_to_face_pct', 'xtalk_l2r_pct', 'xtalk_r2l_pct', 'cross_mask_pct']],   // per side from 1.1.0, one pair before
  ['判定速度', ['scan_us', 'early_decide']],
  ['その他', ['led_hit']],
];
const SW_BUTTONS = [[0, 'Y'], [1, 'B'], [2, 'A'], [3, 'X'], [4, 'L'], [5, 'R'], [6, 'ZL'], [7, 'ZR'], [8, '−'], [9, '+'],
                    [10, 'Lスティック押し'], [11, 'Rスティック押し'], [12, 'HOME'], [13, 'キャプチャー'],
                    [16, '十字↑'], [17, '十字→'], [18, '十字↓'], [19, '十字←'], [255, 'なし']];
// KeyboardEvent.code -> HID usage (key names as printed on a Japanese keyboard). Esc cancels the key capture,
// so it cannot be assigned.
const HID_KEYS = {};
'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').forEach((ch, i) => { HID_KEYS['Key' + ch] = [0x04 + i, ch]; });
'1234567890'.split('').forEach((d, i) => { HID_KEYS['Digit' + d] = [0x1E + i, d]; });
Object.assign(HID_KEYS, {
  Enter: [0x28, 'Enter'], Backspace: [0x2A, 'BackSpace'], Tab: [0x2B, 'Tab'], Space: [0x2C, 'Space'],
  Minus: [0x2D, '-'], Equal: [0x2E, '^'], BracketLeft: [0x2F, '@'], BracketRight: [0x30, '['], Backslash: [0x31, ']'],
  Semicolon: [0x33, ';'], Quote: [0x34, ':'], Comma: [0x36, ','], Period: [0x37, '.'], Slash: [0x38, '/'],
  IntlRo: [0x87, '\\（ろ）'], IntlYen: [0x89, '¥'], NonConvert: [0x8B, '無変換'], Convert: [0x8A, '変換'],
  Insert: [0x49, 'Insert'], Home: [0x4A, 'Home'], PageUp: [0x4B, 'PageUp'], Delete: [0x4C, 'Delete'], End: [0x4D, 'End'],
  PageDown: [0x4E, 'PageDown'], ArrowRight: [0x4F, '→'], ArrowLeft: [0x50, '←'], ArrowDown: [0x51, '↓'], ArrowUp: [0x52, '↑'],
  NumpadDivide: [0x54, 'テンキー /'], NumpadMultiply: [0x55, 'テンキー *'], NumpadSubtract: [0x56, 'テンキー -'],
  NumpadAdd: [0x57, 'テンキー +'], NumpadEnter: [0x58, 'テンキー Enter'], NumpadDecimal: [0x63, 'テンキー .'],
  ControlLeft: [0xE0, '左 Ctrl'], ShiftLeft: [0xE1, '左 Shift'], AltLeft: [0xE2, '左 Alt'], MetaLeft: [0xE3, '左 Win'],
  ControlRight: [0xE4, '右 Ctrl'], ShiftRight: [0xE5, '右 Shift'], AltRight: [0xE6, '右 Alt'], MetaRight: [0xE7, '右 Win'],
});
for (let i = 1; i <= 12; i++) HID_KEYS['F' + i] = [0x39 + i, 'F' + i];
for (let i = 1; i <= 9; i++) HID_KEYS['Numpad' + i] = [0x58 + i, 'テンキー ' + i];
HID_KEYS.Numpad0 = [0x62, 'テンキー 0'];
const KEY_NAME = { 0x29: 'Esc' };   // a value set before Esc was reserved for cancelling
Object.values(HID_KEYS).forEach(([u, n]) => { KEY_NAME[u] = n; });

const $ = (id) => document.getElementById(id);
let transportRef = null;
let client = null, device = null, infos = [], values = [], byName = {};
// parameter by name; undefined when the connected firmware does not have it (older firmware has fewer)
const param = (name) => infos[byName[name]];

// The status line floats at the bottom of the window, so it is seen even while the settings are hidden
// (connect errors, update guide). Messages that are not errors disappear after a few seconds.
let statusTimer = null;

// Every value change goes through here: the board answers with the value it took, which is kept until 保存.
let unsaved = false;
function setUnsaved(on) {
  unsaved = on;
  $('btnSave').classList.toggle('unsaved', on);
  $('unsavedNote').hidden = !on;
}
async function setValue(id, v) {
  values[id] = await client.set(id, v);
  setUnsaved(true);
  renderPresets();   // the 「今の設定」 mark follows every change
  return values[id];
}

function status(msg, bad) {
  const s = $('status');
  s.textContent = msg; s.className = bad ? 'bad' : ''; s.hidden = !msg;
  clearTimeout(statusTimer);
  if (msg && !bad) statusTimer = setTimeout(() => { s.hidden = true; }, 6000);
}

// Two ways to the board's settings interface, both carrying the same 64-byte messages (firmware/src/proto.h):
//  WebUSB : the vendor bulk interface (the default; fast enough to read a waveform recording in one go)
//  WebHID : the vendor HID interface (?hid), one report per ms; firmware 0.4 and earlier have only this one
const viaHid = new URLSearchParams(location.search).has('hid');
const hidListening = new WeakSet();   // HID devices that already have the inputreport listener
let onHidReport = null;               // receive callback of the current client (WebHID)
const LINK = viaHid ? {
  api: () => navigator.hid,
  // the board's config interface (the keyboard interface of the same board is a separate HIDDevice)
  isBoard: (d) => d.vendorId === VID && PIDS.includes(d.productId) && d.collections.some((c) => c.usagePage === 0xFF00),
  request: async () => (await navigator.hid.requestDevice({
    filters: PIDS.map((p) => ({ vendorId: VID, productId: p, usagePage: 0xFF00 })) }))[0],
  open: async (d) => {
    if (!d.opened) await d.open();   // still open after a connection attempt that failed
    if (!hidListening.has(d)) {      // one listener per device, however often it is connected
      hidListening.add(d);
      d.addEventListener('inputreport', (e) => {
        if (e.device === device && onHidReport) onHidReport(new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength));
      });
    }
    return { send: (b) => d.sendReport(0, b), onReport: (cb) => { onHidReport = cb; } };
  },
} : {
  api: () => navigator.usb,
  isBoard: (d) => d.vendorId === VID && PIDS.includes(d.productId),
  request: () => navigator.usb.requestDevice({ filters: PIDS.map((p) => ({ vendorId: VID, productId: p, classCode: 0xFF })) }),
  // Reading stopped. When the board leaves USB (unplugged, update mode, reboot) the transfers fail too, and the
  // disconnect event may come after them: wait for it, and report only a board that is still there.
  open: (d) => window.KTaikoUsb.open(d, () => setTimeout(() => {
    if (device === d && !leaving) status('本体からの受信が止まりました。もう一度「接続」を押してください', true);
  }, 1000)),
};

// Open a board and load its settings. Throws on failure; false = it runs in Switch mode.
async function openDevice(d) {
  // the previous connection's transport goes first: closing it later would close the board just opened
  const old = transportRef;
  transportRef = null;
  if (old && old.close) await old.close();
  device = d;
  return start(await LINK.open(d), false);
}

async function connect() {
  try {
    const d = await LINK.request();
    if (d) await openDevice(d);
  } catch (e) { if (e.name !== 'NotFoundError') status(e.message, true); }   // NotFoundError: the chooser was cancelled
}

// A board this page already has permission for (page opened, or back on USB after an update, a reboot or
// re-plugging) is connected without pressing 接続. Right after it appears it may not answer yet: retried.
let autoBusy = false;
async function autoConnect(d) {
  if (autoBusy || !LINK.isBoard(d) || !$('main').hidden) return;
  autoBusy = true;
  try {
    for (let i = 0; i < 4; i++) {
      if (i) await sleep(500);
      if (!$('main').hidden) return;   // connected meanwhile (button or demo)
      try { await openDevice(d); return; } catch (e) { /* not ready yet */ }
    }
    $('devinfo').textContent = '本体が見つかりました。「接続」を押してください';
  } finally { autoBusy = false; }
}

async function startDemo() {
  if (!window.KTaikoDemo || !window.KTAIKO_DEMO) { status('デモ用のファイルが読み込めませんでした', true); return; }
  // a recording comes as fast as over the link this page uses: WebHID 1 chunk per ms; WebUSB 10 per ms is an
  // estimate for the bulk endpoint (the real time is measured on the board, test procedure 5-7)
  const perMs = viaHid ? 1 : 10;
  try { await start(window.KTaikoDemo.makeDemoTransport(window.KTAIKO_DEMO, perMs), true); } catch (e) { status(e.message, true); return; }
  if (new URLSearchParams(location.search).has('calib')) { calibOpen(); calibStart(); }   // demo: run the wizard by itself
}

// End everything that belongs to the previous connection: after a reboot or an update the board starts
// with its monitor off, so the page must not think it is still on.
function stopSession() {
  if (client) { client.onLevels = null; client.onHit = null; }
  if (transportRef && transportRef.close) transportRef.close();
  if (calib) calibAbort('');
  if ($('calibDlg').open) $('calibDlg').close();
  keyCaptureStop();
  ptReset();
  setUnsaved(false);   // the board starts again from its saved settings
  $('monOn').checked = false;
  waveStop('');
}

// The board runs older firmware than the newest in this repository (demo_params.js is generated from it, CI keeps
// it in sync): say so while it is connected (hidden with the settings, see style.css). fw '' hides it.
function showFwNew(fw) {
  const latest = (window.KTAIKO_DEMO || {}).fw;
  $('fwNew').hidden = !fwOlder(fw, latest);
  $('fwNewVer').textContent = latest;
  $('fwNewCur').textContent = fw;
}

// Throws on failure (the caller reports it); returns false when the board runs in Switch mode.
let devProto = 0;   // protocol version of the connected board
async function start(transport, demo) {
  stopSession();
  clearLog();
  resetChart();
  $('demoBanner').hidden = !demo;
  $('swnote').hidden = true;
  transportRef = transport;
  client = new Client(transport);
  client.onLevels = showLevels;
  client.onHit = logHit;
  const info = await client.info();
  if (info.mode !== 0) { $('swnote').hidden = false; return false; }
  devProto = info.protoVersion;
  await client.monitor(false);   // match the unticked box (the board may still stream from the last connection)
  infos = [];
  for (let id = 0; id < info.paramCount; id++) infos.push(await client.paramInfo(id));
  byName = {};
  infos.forEach((p) => { byName[p.name] = p.id; });
  values = await client.getAll(info.paramCount);
  $('devinfo').textContent = demo ? `デモ表示中（本体なし）— FW ${info.fw} の設定項目`
    : `接続中 — FW ${info.fw}・ID ${info.uid}` + (info.loadResult === 0 ? '・設定は既定値' : '') +
    (info.resetByWatchdog ? '・前回はウォッチドッグで再起動（動作が止まった）' : '');
  build();
  showFwNew(demo ? '' : info.fw);
  waveSupported(devProto >= 3);
  $('main').hidden = false;
  $('bootPanel').hidden = true;
  $('btnBootGuide').hidden = true;
  inUpdate = false;
  if (info.protoVersion > PROTO_VERSION) status('本体のファームウェアがこのページより新しいため、一部の機能が使えない可能性があります。ページを再読み込みしてください', true);
  else status('読み込みました');
  return true;
}

function numberInput(p, onSet) {
  const el = document.createElement('input');
  el.type = 'number'; el.min = p.min; el.max = p.max; el.value = values[p.id];
  el.addEventListener('change', async () => {
    if (el.value.trim() === '') { el.value = values[p.id]; return; }   // emptied: keep the value (Number('') would be 0)
    const v = Math.round(Number(el.value));
    if (!(v >= p.min && v <= p.max)) { status(`${p.name}: ${p.min}〜${p.max} の範囲で入力してください`, true); el.value = values[p.id]; return; }
    try { await setValue(p.id, v); el.value = values[p.id]; status('変更しました（未保存）'); if (chart) chart.redraw(); if (onSet) onSet(); }
    catch (e) { status(e.message, true); el.value = values[p.id]; }
  });
  return el;
}

function selectInput(p, options) {
  const el = document.createElement('select');
  options.forEach(([v, label]) => { const o = document.createElement('option'); o.value = v; o.textContent = label; el.appendChild(o); });
  el.value = values[p.id];
  el.addEventListener('change', async () => {
    try { await setValue(p.id, Number(el.value)); status('変更しました（未保存）'); buildLegend(); }
    catch (e) { status(e.message, true); el.value = values[p.id]; }
  });
  return el;
}

// on/off parameters (range 0..1) are shown as a checkbox instead of a number
function isBool(p) { return p.min === 0 && p.max === 1; }

function boolInput(p) {
  const wrap = document.createElement('label');
  wrap.className = 'switch';
  const el = document.createElement('input');
  el.type = 'checkbox'; el.checked = values[p.id] === 1;
  const text = document.createElement('span');
  text.setAttribute('aria-hidden', 'true');   // the checkbox state says it; the name is the parameter's label
  const show = () => { text.textContent = el.checked ? '有効' : '無効'; };
  show();
  el.addEventListener('change', async () => {
    try { await setValue(p.id, el.checked ? 1 : 0); status('変更しました（未保存）'); }
    catch (e) { status(e.message, true); el.checked = values[p.id] === 1; }
    show();
  });
  wrap.append(el, text);
  return wrap;
}

function paramRow(container, name) {
  const p = param(name);
  if (!p) return;   // not in this firmware
  const [label, unit, help] = LABELS[name] || [name, '', ''];
  const div = document.createElement('div');
  div.className = 'param';
  const lab = document.createElement('label');
  lab.textContent = label;   // may be the name the board reports: text, never markup
  div.appendChild(lab);
  let el;
  if (isBool(p)) {
    div.appendChild(boolInput(p));
    el = div.querySelector('input');
    div.insertAdjacentHTML('beforeend', `<span class="unit"></span><small>${help}（既定: ${p.def ? '有効' : '無効'}）</small>`);
  } else {
    el = div.appendChild(numberInput(p));
    div.insertAdjacentHTML('beforeend', `<span class="unit">${unit}</span><small>${help}（${p.min}〜${p.max}、既定 ${p.def}）</small>`);
  }
  // the label names the control, the help line describes it (ids set as properties: the name comes from the board)
  el.id = 'p-' + p.name;
  lab.htmlFor = el.id;
  div.lastElementChild.id = 'h-' + p.name;
  el.setAttribute('aria-describedby', div.lastElementChild.id);
  container.appendChild(div);
}

// Key assignment: one button waits for a key at a time. Esc, clicking the button again, another button, the
// window losing focus or the connection ending cancel the wait.
let keyCap = null;   // {b, show, h}
function keyCaptureStop() {
  if (!keyCap) return;
  window.removeEventListener('keydown', keyCap.h, true);
  window.removeEventListener('blur', keyCaptureStop);
  keyCap.show();
  keyCap = null;
}
const keyName = (v) => KEY_NAME[v] || '0x' + v.toString(16);
function keyCapture(p) {
  const b = document.createElement('button');
  const show = () => { b.textContent = keyName(values[p.id]); };
  show();
  b.addEventListener('click', () => {
    const again = keyCap && keyCap.b === b;
    keyCaptureStop();
    if (again) return;
    b.textContent = 'キーを押してください…（Esc で取り消し）';
    const h = async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      keyCaptureStop();
      if (e.code === 'Escape') return;
      const k = HID_KEYS[e.code];
      if (!k) { status(`「${e.code}」は割り当てられません`, true); return; }
      try { await setValue(p.id, k[0]); status('変更しました（未保存）'); } catch (err) { status(err.message, true); }
      show();
      keyDupNote();
    };
    keyCap = { b, show, h };
    window.addEventListener('keydown', h, true);
    window.addEventListener('blur', keyCaptureStop);
  });
  return b;
}
// Zones set to the same key send that key for each of them (one press per hit).
function keyDupNote() {
  const el = $('keyDup');
  if (!el) return;
  const by = {};
  ROLE_KEYS.forEach((rk, i) => { const p = param('key_' + rk); if (p) (by[values[p.id]] = by[values[p.id]] || []).push(ROLES[i]); });
  const dup = Object.entries(by).filter(([, zs]) => zs.length > 1).map(([v, zs]) => `${zs.join('・')} = ${keyName(Number(v))}`);
  el.textContent = dup.length ? `同じキーを使う部位があります（${dup.join('、')}）。どの部位を叩いても同じキーが入ります。` : '';
  el.hidden = !dup.length;
}

// table cell with the control for parameter `name` (named `label` for screen readers), or a dash if this
// firmware does not have it
function cell(name, label, make) {
  const td = document.createElement('td');
  const p = param(name);
  if (p) td.appendChild(make(p)).setAttribute('aria-label', label); else td.textContent = '—';
  return td;
}

const meters = [];
function build() {
  keyCaptureStop();
  document.querySelectorAll('input[name=mode]').forEach((r) => {
    r.checked = Number(r.value) === values[byName.mode];
    r.onchange = async () => { try { await setValue(byName.mode, Number(r.value)); status('モードを変更しました。「保存して再起動」で反映されます'); } catch (e) { status(e.message, true); } };
  });
  const tb = $('chTable').querySelector('tbody');
  tb.innerHTML = '';
  meters.length = 0;
  for (let c = 0; c < 4; c++) {
    const tr = document.createElement('tr');
    tr.insertAdjacentHTML('beforeend', `<td>CH${c}</td>`);
    tr.appendChild(cell('ch_role' + c, `CH${c} 部位`, (p) => selectInput(p, ROLES.map((r, i) => [i, r]))));
    tr.appendChild(cell('ch_threshold' + c, `CH${c} しきい値`, (p) => numberInput(p)));
    tr.appendChild(cell('ch_gain' + c, `CH${c} 感度 %`, (p) => numberInput(p)));
    const td4 = document.createElement('td');
    const m = document.createElement('div'); m.className = 'meter'; m.innerHTML = '<div class="bar"></div><div class="thr"></div><div class="peak"></div><div class="sat">飽和</div>';
    const dc = document.createElement('small'); dc.className = 'dc'; dc.hidden = true;
    td4.append(m, dc); tr.appendChild(td4); tb.appendChild(tr);
    meters.push({ el: m, dc, hold: 0, satUntil: 0 });
  }
  const det = $('detParams'); det.innerHTML = '';
  DET_GROUPS.forEach(([title, names]) => {
    if (!names.some(param)) return;   // none of them in this firmware
    const h = document.createElement('h3'); h.textContent = title;
    const grid = document.createElement('div'); grid.className = 'grid';
    names.forEach((n) => paramRow(grid, n));
    det.append(h, grid);
  });
  const kp = $('keyParams'); kp.innerHTML = '';
  const keyRow = document.createElement('div'); keyRow.className = 'key-row';   // the four zones in one row, drum order
  kp.appendChild(keyRow);
  ROLE_KEYS.forEach((rk, i) => {
    const p = param('key_' + rk);
    if (!p) return;
    const div = document.createElement('div'); div.className = 'key';
    div.innerHTML = `<label id="kl-${rk}">${ROLES[i]}</label>`;
    // named 「zone + key」 (and 「zone + キーを押してください…」 while waiting)
    const b = div.appendChild(keyCapture(p));
    b.id = 'kb-' + rk;
    b.setAttribute('aria-labelledby', `kl-${rk} kb-${rk}`);
    keyRow.appendChild(div);
  });
  const dup = document.createElement('p'); dup.id = 'keyDup'; dup.className = 'note bad'; dup.hidden = true;
  kp.appendChild(dup);
  keyDupNote();
  paramRow(kp, 'key_hold_ms');
  const sb = $('swTable').querySelector('tbody'); sb.innerHTML = '';
  ROLE_KEYS.forEach((rk, i) => {
    const tr = document.createElement('tr');
    tr.insertAdjacentHTML('beforeend', `<td>${ROLES[i]}</td>`);
    for (let k = 0; k < 4; k++) tr.appendChild(cell(`sw_${rk}_${k}`, `${ROLES[i]}のボタン ${k + 1}`, (p) => selectInput(p, SW_BUTTONS)));
    sb.appendChild(tr);
  });
  const sp = $('swParams'); sp.innerHTML = '';
  paramRow(sp, 'sw_hold_ms');
  paramRow(sp, 'sw_spread');
  buildLegend();
  renderPresets();
}

const FULL = 2048;
// ---- level chart (web/settings/chart.js)
let chart = null;
let devOffset = Infinity;   // page clock - board clock (ms), the smallest seen = the least delayed report
function initChart() {
  chart = window.KTaikoChart.create($('chart'), $('chartTip'), {
    threshold: (c) => { const p = param('ch_threshold' + c); return p ? values[p.id] : null; },
    label: (c) => { const p = param('ch_role' + c); return `CH${c}` + (p ? ' ' + ROLES[values[p.id]] : ''); },
    shortLabel: (c) => `CH${c}`,
  });
  chart.setWindow(Number($('chartWindow').value));   // the page's default, or what the browser restored
  $('chartWindow').onchange = (e) => chart.setWindow(Number(e.target.value));
  $('chartLog').onchange = (e) => chart.setLog(e.target.checked);
  $('chartPause').onclick = () => {
    const on = $('chartPause').textContent === '一時停止';
    chart.setPaused(on);
    $('chartPause').textContent = on ? '再開' : '一時停止';
  };
  $('chartCsv').onclick = () => {
    if (!chart.count) { status('グラフのデータがありません（モニターをオンにしてください）', true); return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([chart.csv()], { type: 'text/csv' }));
    a.download = `ktaiko-levels-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    status('グラフのデータを CSV に保存しました（最大 60 秒分）');
  };
  buildLegend();
}
// legend = channel switches; the names follow the zones set in the channel table
function buildLegend() {
  legendInto($('chartLegend'), (c, on) => chart.setVisible(c, on));
  legendInto($('waveLegend'), (c, on) => wave.setVisible(c, on));
  if (chart) chart.redraw();
  if (wave) wave.redraw();
}
function legendInto(lg, onToggle) {
  const on = [0, 1, 2, 3].map((c) => { const b = lg.querySelector(`input[data-ch="${c}"]`); return b ? b.checked : true; });
  lg.replaceChildren();
  for (let c = 0; c < 4; c++) {
    const lab = document.createElement('label');
    const box = document.createElement('input'); box.type = 'checkbox'; box.checked = on[c]; box.dataset.ch = c;
    box.onchange = () => onToggle(c, box.checked);
    const key = document.createElement('span'); key.className = 'key'; key.style.background = `var(--ch${c})`;
    const txt = document.createElement('span');
    const p = param('ch_role' + c);
    txt.textContent = `CH${c}` + (p ? ' ' + ROLES[values[p.id]] : '');
    lab.append(box, key, txt);
    lg.appendChild(lab);
  }
}
function resetChart() {
  devOffset = Infinity;
  if (!chart) return;
  chart.clear();
  chart.setPaused(false);
  $('chartPause').textContent = '一時停止';
}

// ---- hit waveform (web/settings/wave.js): the board records 131 ms around one hit, the page reads it out
let wave = null;
let waveRun = null;   // the current arm -> wait -> read cycle; replaced or cleared to stop it
const chLabel = (c) => { const p = param('ch_role' + c); return `CH${c}` + (p ? ' ' + ROLES[values[p.id]] : ''); };
function initWave() {
  wave = window.KTaikoWave.create($('wave'), $('waveTip'), { label: chLabel, shortLabel: (c) => `CH${c}` });
  // errors of a cycle that was stopped meanwhile (disconnect, cancel) are not reported
  $('waveArm').onclick = () => (waveRun ? waveCancel() : waveArm()).catch((e) => { if (waveRun) { waveStop(''); status(e.message, true); } });
  $('waveRange').onchange = (e) => wave.setRange(e.target.value);
  $('waveFit').onchange = (e) => wave.setFit(e.target.checked);
  $('waveCsv').onclick = () => {
    if (!wave.capture) { status('波形がありません（「記録を待つ」を押して叩いてください）', true); return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([wave.csv()], { type: 'text/csv' }));
    a.download = `ktaiko-wave-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    status('波形を CSV に保存しました');
  };
}
function waveSupported(ok) {
  $('waveOld').hidden = ok;
  ['waveArm', 'waveCh', 'waveFlags', 'wavePre', 'waveRepeat'].forEach((id) => { $(id).disabled = !ok; });
}
function waveStop(msg) {
  waveRun = null;
  $('waveArm').textContent = '記録を待つ';
  $('waveStatus').textContent = msg;
}
async function waveArm() {
  const run = waveRun = {};
  $('waveArm').textContent = '取り消す';
  const flags = Number($('waveFlags').value);
  const pre = Math.round(Number($('wavePre').value) * 1000 / 64);   // ms -> 64 us frames
  let took = '';   // read time of the last recording, kept on screen while recording again
  for (;;) {
    let st = await client.captureArm(pre, Number($('waveCh').value), flags);
    while (waveRun === run && st.state !== CAP_STATE.DONE) {
      $('waveStatus').textContent = (st.state === CAP_STATE.POST ? '記録中…' : st.state === CAP_STATE.WAITING ? (flags ? '叩いてください（待っています）' : '記録中…') : '準備中…') +
        (took ? `　前回の${took}` : '');
      await new Promise((r) => setTimeout(r, 100));
      if (waveRun !== run) return;
      st = await client.captureStatus();
      if (st.state === CAP_STATE.IDLE) { waveStop('取り消されました'); return; }
    }
    if (waveRun !== run) return;
    const t0 = performance.now();
    const cap = await client.captureRead(st, (done, total) => {
      if (waveRun !== run) return false;
      $('waveStatus').textContent = `読み込み中 ${Math.round(100 * done / total)}%`;
      return true;
    });
    if (waveRun !== run || !cap) return;
    waveShow(cap);
    took = `読み込み ${((performance.now() - t0) / 1000).toFixed(2)} 秒`;
    if (!$('waveRepeat').checked) { waveStop(`記録しました（${new Date().toLocaleTimeString()}・${took}）`); return; }
  }
}
async function waveCancel() {
  waveStop('取り消しました');
  if (client) await client.captureCancel();
}
function waveShow(cap) {
  wave.show(cap);
  const res = window.KTaikoWave.analyze(cap), tb = $('waveTable').tBodies[0];
  const f = (v, d) => (v == null ? '—' : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(d)} ms`);
  tb.replaceChildren();
  res.forEach((r, c) => {
    const tr = document.createElement('tr');
    [chLabel(c), String(Math.round(r.peak)), f(r.firstMs, 2),
     r.aboveMs == null ? '—' : `${r.open ? '> ' : ''}${r.aboveMs.toFixed(1)} ms`,
     r.freq == null ? '—' : `${Math.round(r.freq)} Hz`].forEach((t) => { const td = document.createElement('td'); td.textContent = t; tr.appendChild(td); });
    tb.appendChild(tr);
  });
  $('waveTable').hidden = false;
  const t = cap.trigger;
  const notes = [t ? `きっかけ: CH${t.ch} の${t.flags & FLAGS.ACCEPTED ? '受け付けた打撃' : 'クロストークとして除外した反応'}（強さ ${t.peak}、確定まで ${(t.delayUs / 1000).toFixed(2)} ms）`
                   : 'きっかけ: なし（すぐに記録）'];
  if (cap.broken) notes.push('記録の途中で処理が止まった時間があります（設定の保存など）。波形の一部が抜けています。');
  $('waveNote').textContent = notes.join(' ');
  $('waveNote').hidden = false;
}

function showLevels(l) {
  // the least delayed report gives the offset; it may creep up by 0.2 ms/s (200 ppm), so a board clock that
  // runs slower than the page's does not move the hit markers away from their peaks over a long session
  const off = performance.now() - l.tMs;
  devOffset = Number.isFinite(devOffset) ? Math.min(off, devOffset + 0.002) : off;
  if (chart) chart.addLevels(l.tMs, l.level, l.sat);
  if (calib) calibFrame(l);
  $('dropped').textContent = `取りこぼし: ${l.dropped}` + (l.dropped ? '（0 でない場合はご連絡ください）' : '') +
    (l.monDropped ? `　モニターに表示しきれなかった打撃: ${l.monDropped}（演奏には影響なし）` : '');
  const now = performance.now();
  const hasBase = devProto >= 2;   // older firmware does not send the baselines
  if (pt && hasBase) {
    pt.base = l.base.slice();
    if (!(pt.baseShownAt > now - 250)) { pt.baseShownAt = now; ptEval(); }
  }
  l.level.forEach((v, c) => {
    const m = meters[c];
    if (!m) return;
    m.hold = Math.max(v, m.hold * 0.97);
    // the input reached the end of the ADC range: shown for 0.7 s (one report covers only 10 ms)
    if (l.sat >> c & 1) m.satUntil = now + 700;
    m.el.classList.toggle('clipped', m.satUntil > now);
    const tp = param('ch_threshold' + c);
    m.el.querySelector('.bar').style.width = Math.min(100, 100 * v / FULL) + '%';
    m.el.querySelector('.peak').style.left = Math.min(100, 100 * m.hold / FULL) + '%';
    m.el.querySelector('.thr').hidden = !tp;
    if (tp) m.el.querySelector('.thr').style.left = Math.min(100, 100 * values[tp.id] / FULL) + '%';
    m.dc.hidden = !hasBase;
    if (hasBase) {
      const b = l.base[c], off = !dcOk(b);
      m.dc.textContent = `DC ${b}（${volts(b)} V）` + (off ? ' ずれ' : '');
      m.dc.classList.toggle('bad', off);
    }
  });
}

// Input DC level (baseline). The 1.65 V bias reads about 1812 counts (1.46 V), not 2048: every ADC conversion
// takes charge from the input through the 1 MOhm bias resistor (about 1 pF at 125 ksps per channel, ~8 MOhm to
// ground). Measured on a rev 0.3 board; 1/10 of the ADC rate gave 2008. Accepted: 1812 +/- 200 counts (about
// 10 % of the bias). Outside it, a sensor or the input circuit leaks current (or is shorted).
const DC_LO = 1612, DC_HI = 2012;
const dcOk = (b) => b >= DC_LO && b <= DC_HI;
const volts = (counts) => (counts * 3.3 / 4096).toFixed(2);

// ---- production test
const PT_RANGES = { ptVbus: [4.75, 5.25], pt3v3: [3.23, 3.37], ptBias: [1.55, 1.68] };  // VBIAS with the firmware running: the ADC load lowers it to about 1.61 V
let pt = null;   // {uid, fw, ch:[bool x4], base:[counts x4] | null}
function ptEval() {
  if (!pt) return;
  const res = { volt: {}, ok: true };
  for (const [id, [lo, hi]] of Object.entries(PT_RANGES)) {
    const v = parseFloat($(id).value);
    const ok = v >= lo && v <= hi;
    res.volt[id] = Number.isFinite(v) ? v : null;
    $(id + 'R').textContent = `${lo}〜${hi} ` + (Number.isFinite(v) ? (ok ? '合格' : '不合格') : '');
    res.ok = res.ok && ok;
  }
  $('ptCh').textContent = pt.ch.map((v, c) => `CH${c} ${v ? '✔' : '・'}`).join('  ');
  res.ok = res.ok && pt.ch.every(Boolean);
  const dcPass = !!pt.base && pt.base.every(dcOk);
  $('ptDc').textContent = pt.base ? pt.base.map((b, c) => `CH${c} ${volts(b)}`).join('  ') : '（モニターの値を待っています）';
  $('ptDcR').textContent = `${volts(DC_LO)}〜${volts(DC_HI)} V ` + (pt.base ? (dcPass ? '合格' : '不合格') : '');
  res.ok = res.ok && dcPass;
  const vis = {};
  document.querySelectorAll('.ptv').forEach((b) => { vis[b.dataset.k] = b.checked; res.ok = res.ok && b.checked; });
  res.visual = vis;
  $('ptResult').textContent = res.ok ? '合格' : '未完了 / 不合格';
  $('ptResult').className = res.ok ? 'pass' : '';
  return res;
}
// a new board (or the end of the connection) starts with an empty form: nothing of the previous board remains
function ptReset() {
  pt = null;
  ['ptVbus', 'pt3v3', 'ptBias'].forEach((id) => { $(id).value = ''; $(id + 'R').textContent = PT_RANGES[id].join('〜'); });
  document.querySelectorAll('.ptv').forEach((b) => { b.checked = false; });
  $('ptId').textContent = '-'; $('ptIdR').textContent = ''; $('ptDc').textContent = '-'; $('ptDcR').textContent = '';
  $('ptCh').textContent = 'CH0 ・ CH1 ・ CH2 ・ CH3';
  $('ptResult').textContent = '未判定'; $('ptResult').className = '';
}
async function ptStart() {
  ptReset();
  const info = await client.info();
  pt = { uid: info.uid, fw: info.fw, ch: [false, false, false, false], base: null, started: new Date().toISOString() };
  $('ptId').textContent = `${info.uid} / ${info.fw}`;
  $('ptIdR').textContent = info.resetByWatchdog ? 'ウォッチドッグ再起動あり（要確認）' : '';
  await client.monitor(true);
  $('monOn').checked = true;
  ptEval();
  status('検査中: 電圧を入力し、各 CH を 1 回ずつ叩いてください');
}
function ptSave() {
  const r = ptEval();
  if (!pt || !r) { status('先に「検査を始める」を押してください', true); return; }
  const rec = { format: 'ktaiko-production-test', version: 1, uid: pt.uid, fw: pt.fw, started: pt.started,
    finished: new Date().toISOString(), voltages: r.volt, channels: pt.ch, baseline_counts: pt.base, visual: r.visual, pass: r.ok };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(rec, null, 1)], { type: 'application/json' }));
  a.download = `ktaiko-test-${pt.uid}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  status(r.ok ? '合格として記録しました' : '不合格 / 未完了として記録しました', !r.ok);
}

const counts = [0, 0, 0, 0];
function clearLog() { $('hitLog').innerHTML = ''; counts.fill(0); $('hitCounts').textContent = ''; $('dropped').textContent = ''; }
function logHit(h) {
  // on the chart at the first threshold crossing, in the board's clock (the HIT time is the detector's own clock)
  if (chart && Number.isFinite(devOffset)) chart.addHit(performance.now() - devOffset - h.delayUs / 1000, h.ch, h.role, h.peak, h.flags);
  if (pt && (h.flags & FLAGS.ACCEPTED)) { pt.ch[h.ch] = true; ptEval(); }
  const ok = h.flags & FLAGS.ACCEPTED;
  if (ok) counts[h.ch]++;
  const why = ok ? '受付' : 'クロストークとして除外';
  const li = document.createElement('li');
  li.className = ok ? 'ok' : 'rej';
  li.textContent = `${(h.tUs / 1000).toFixed(1)} ms  CH${h.ch} ${ROLES[h.role]}  強さ ${h.peak}  判定 ${(h.delayUs / 1000).toFixed(2)} ms  ${why}`;
  const log = $('hitLog');
  log.insertBefore(li, log.firstChild);
  while (log.children.length > 200) log.removeChild(log.lastChild);
  $('hitCounts').textContent = '受付数: ' + counts.map((n, c) => `CH${c}=${n}`).join('  ');
}

const NO_MONITOR_DATA = 'モニターのデータが届きませんでした。本体をつなぎ直し、「接続」からやり直してください';

// ---- auto-calibration wizard in a dialog (web/settings/calib.js does the maths)
// Steps: noise (drum untouched) -> each zone hit softly (the softest hit that should count: thresholds) ->
// each zone hit normally (zones, gains, crosstalk ratios) -> each face hit near its rim (that side's face->rim
// ratio) -> result, applied only when the user says so.
const { detectHits, compute, frameMax, XT_KEYS } = window.KTaikoCalib;
const CALIB_HITS = { weak: 5, normal: 8, edge: 5 };
const CALIB_STEP = { noise: 0, weak: 1, normal: 2, edge: 3, result: 4 };
const EDGE_ZONES = [1, 2];   // left face, right face
const perSideBoard = () => !!param('face_to_rim_l_pct');   // firmware 1.1.0 and later
// face <-> rim time lock on (firmware 1.2.0): calibration keeps the same-side ratios low and skips the near-rim step
const lockOn = () => { const p = param('face_rim_lock_ms'); return !!p && values[p.id] > 0; };
let calib = null;        // the running measurement; replaced or cleared to stop it
let calibRows = null;    // proposal shown in the result: [label, now, proposed, param name, value]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const demoFocus = (z, weak) => { if (transportRef && transportRef.setFocus) transportRef.setFocus(z, weak); };

// view: intro | noise | weak | normal | edge | result | stopped (message + retry) | fail (message only)
function calibView(view, msg) {
  const k = view in CALIB_STEP ? CALIB_STEP[view] : -1;
  [...$('calibSteps').children].forEach((li, i) => { li.classList.toggle('now', i === k); li.classList.toggle('done', i < k); });
  $('calibStepEdge').hidden = $('calibIntroEdge').hidden = lockOn();
  const running = view === 'noise' || view === 'weak' || view === 'normal' || view === 'edge';
  $('calibIntro').hidden = view !== 'intro';
  $('btnCalibGo').hidden = view !== 'intro';
  $('btnCalibNext').hidden = !(view === 'weak' || view === 'normal' || view === 'edge');
  $('btnCalibStop').hidden = !running;
  $('btnCalibApply').hidden = view !== 'result';
  $('btnCalibRetry').hidden = !(view === 'result' || view === 'stopped');
  $('btnCalibClose').hidden = running;
  $('calibCount').replaceChildren();
  if (view !== 'result' && view !== 'stopped') $('calibResult').replaceChildren();
  $('calibStep').textContent = msg || '';
}
function calibOpen() {
  calibRows = null;
  calibView('intro');
  if (!$('calibDlg').open) $('calibDlg').showModal();
  $('btnCalibGo').focus();
}
// One LEVELS report while the wizard runs. At the start of each zone the reports are dropped until the drum has
// been quiet for 3 reports (30 ms), so the ringing of the previous zone's last hit is not counted as a hit here.
function calibFrame(l) {
  const f = l.level.slice();
  f.sat = l.sat;
  if (calib.quiet < 3) {
    calib.quiet = frameMax(f, calib.weight) < calib.thr ? calib.quiet + 1 : 0;
    return;
  }
  calib.frames.push(f);
  calibProgress();
}
function calibProgress() {
  if (!calib || !(calib.phase in CALIB_HITS)) return;
  const need = CALIB_HITS[calib.phase], hits = detectHits(calib.frames, calib.thr, 15, calib.weight), n = Math.min(hits.length, need);
  const edge = calib.phase === 'edge';
  $('calibStep').textContent = edge ? `${ROLES[calib.zone]}のふちに近いところを、普段の強さで ${need} 回叩いてください`
    : `${ROLES[calib.zone]}を、` + (calib.phase === 'weak' ? 'ゲームで反応してほしい一番弱い強さで' : '普段の強さで') + ` ${need} 回叩いてください`;
  const dots = document.createElement('span'); dots.className = 'dots ' + (ROLE_KEYS[calib.zone].endsWith('rim') ? 'rim' : 'face'); dots.textContent = '●'.repeat(n) + '○'.repeat(need - n);
  const where = edge ? `面 ${EDGE_ZONES.indexOf(calib.zone) + 1} / 2` : `部位 ${calib.zone + 1} / 4`;
  const txt = `${n} / ${need}　${where}` + (hits.length ? `　直前の打撃の強さ ${Math.max(...hits[hits.length - 1])}` : '');
  $('calibCount').replaceChildren(dots, txt);
  // the last hit's sample takes its report and the next two: finish when those have arrived too
  if (hits.length >= need && calib.until === undefined) calib.until = calib.frames.length + 2;
  if (calib.until !== undefined && calib.frames.length >= calib.until && calib.done) calib.done();
}
function calibAbort(msg) {
  if (calib && calib.skip) { const s = calib.skip; calib = null; s(); } else calib = null;
  demoFocus(null);
  calibView('stopped', msg);
}
const calibParams = () => [0, 1, 2, 3].flatMap((c) => ['ch_role' + c, 'ch_gain' + c, 'ch_threshold' + c]).concat(XT_KEYS(perSideBoard()));
async function calibRun() {
  if (!client || calib) return;
  if (!calibParams().every(param)) { calibView('fail', 'このファームウェアでは自動調整を使えません。ファームウェアを更新してください'); return; }
  // weights: levels are compared as if every channel had gain 100, so different gains already set on the
  // board do not make soft hits on a low-gain channel go uncounted
  const gain = [0, 1, 2, 3].map((c) => values[byName['ch_gain' + c]]), weight = gain.map((g) => 100 / g);
  const run = calib = { phase: 'noise', frames: [], weak: [], normal: [], edge: [[], []], quiet: 3, weight };
  calibView('noise', '太鼓に触れないでください');
  await client.monitor(true);   // also when the box is ticked: the board may have restarted meanwhile
  $('monOn').checked = true;
  demoFocus('quiet');
  for (let s = 5; s > 0 && calib === run; s--) { $('calibStep').textContent = `太鼓に触れないでください。ノイズを測っています…あと ${s} 秒`; await sleep(1000); }
  if (calib !== run) return;
  if (!run.frames.length) { calibAbort(NO_MONITOR_DATA); return; }
  const noise = [0, 1, 2, 3].map((c) => Math.max(0, ...run.frames.map((f) => f[c])));
  const loudest = Math.max(...noise);
  if (loudest > 800) {   // somebody touched the drum while the noise was measured
    calibAbort(`ノイズが大きすぎます（最大 ${loudest}）。太鼓に触れずに、もう一度始めてください`);
    return;
  }
  // a hit is counted when the loudest channel reaches this (soft hits: just above the noise); gain-100 units
  const loudRaw = Math.max(...noise.map((v, c) => v * weight[c]));
  const thr = { weak: Math.max(15, 2 * loudRaw), normal: Math.max(40, 3 * loudRaw) };
  for (const phase of ['weak', 'normal']) {
    calibView(phase);
    for (let z = 0; z < 4 && calib === run; z++) {
      Object.assign(run, { phase, zone: z, thr: thr[phase], frames: [], quiet: 0, until: undefined });
      demoFocus(z, phase === 'weak');
      await new Promise((resolve) => { run.done = resolve; run.skip = resolve; calibProgress(); setTimeout(resolve, 60000); });
      if (calib !== run) return;   // stopped, or the connection ended
      run[phase][z] = detectHits(run.frames, thr[phase], 15, weight).slice(0, CALIB_HITS[phase]);
    }
  }
  // each face near its rim: the rim sensor's share sets that side's face->rim ratio (not needed with the lock)
  if (!lockOn()) calibView('edge');
  for (let side = 0; side < 2 && calib === run && !lockOn(); side++) {
    const z = EDGE_ZONES[side];
    Object.assign(run, { phase: 'edge', zone: z, thr: thr.normal, frames: [], quiet: 0, until: undefined });
    demoFocus(z, false);
    await new Promise((resolve) => { run.done = resolve; run.skip = resolve; calibProgress(); setTimeout(resolve, 60000); });
    if (calib !== run) return;
    run.edge[side] = detectHits(run.frames, thr.normal, 15, weight).slice(0, CALIB_HITS.edge);
  }
  demoFocus(null);
  const cur = { gain, defThreshold: [0, 1, 2, 3].map((c) => infos[byName['ch_threshold' + c]].def) };
  const r = compute(noise, run.weak, run.normal, cur, run.edge, perSideBoard(), lockOn());
  calib = null;
  showCalib(r);
}
function showCalib(r) {
  const out = $('calibResult');
  const para = (cls, lines) => {
    const e = document.createElement('p'); e.className = cls;
    lines.forEach((t, i) => { if (i) e.appendChild(document.createElement('br')); e.append(t); });
    return e;
  };
  if (!r.ok) {
    calibView('stopped', '自動調整できませんでした');
    out.replaceChildren(para('bad', r.errors), ...(r.notes.length ? [para('note', r.notes)] : []));
    return;
  }
  const pr = r.proposal, rows = [];
  for (let c = 0; c < 4; c++) {
    rows.push([`CH${c} 部位`, ROLES[values[byName['ch_role' + c]]], ROLES[pr.role[c]], 'ch_role' + c, pr.role[c]]);
    rows.push([`CH${c} しきい値`, values[byName['ch_threshold' + c]], pr.threshold[c], 'ch_threshold' + c, pr.threshold[c]]);
    rows.push([`CH${c} 感度 %`, values[byName['ch_gain' + c]], pr.gain[c], 'ch_gain' + c, pr.gain[c]]);
  }
  const xt = XT_KEYS(perSideBoard());
  xt.forEach((n) => rows.push([labelOf(n) + ' %', values[byName[n]], pr[n], n, pr[n]]));
  calibRows = rows;
  const table = document.createElement('table');
  const head = table.createTHead().insertRow();
  ['項目', '今の値', '提案'].forEach((t) => { const th = document.createElement('th'); th.textContent = t; head.appendChild(th); });
  const tb = table.createTBody();
  rows.forEach(([n, a, b]) => {
    const tr = tb.insertRow();
    [n, a, b].forEach((t) => { tr.insertCell().textContent = t; });
    if (String(a) !== String(b)) tr.lastChild.className = 'chg';
  });
  const m = r.measured, fmt = (v) => (v == null ? '—' : v);
  calibView('result', '提案を確かめて、よければ「提案を適用する」を押してください');
  out.replaceChildren(
    para('note', [`測定（CH0 / CH1 / CH2 / CH3）: ノイズ最大 ${m.noise.join(' / ')}、一番弱い弱打 ${m.weakMin.map(fmt).join(' / ')}（新しい感度で）、` +
      'クロストークの最大 ' + xt.map((n) => `${labelOf(n).replace('のクロストーク', '')} ${Math.round(m.leak[n] * 100)}%`).join('・')]),
    table,
    ...(r.notes.length ? [para('note', r.notes)] : []));
}
function calibStart() {
  calibRun().catch((e) => { calib = null; demoFocus(null); calibView('stopped', e.message); });
}
async function calibApply() {
  const rows = calibRows;
  if (!rows || !client) return;
  try {
    for (const [, , , name, v] of rows) await setValue(byName[name], v);
  } catch (e) { $('calibStep').textContent = e.message; return; }
  build();
  calibRows = null;
  $('calibDlg').close();
  status('提案を適用しました（未保存）。叩いて確かめてから「保存」を押してください');
}

function exportSettings() {
  const params = {};
  infos.forEach((p) => { params[p.name] = values[p.id]; });
  const blob = new Blob([JSON.stringify({ format: 'ktaiko-settings', version: 1, saved: new Date().toISOString(), params }, null, 1)],
    { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'ktaiko-settings.json';
  a.click();
  URL.revokeObjectURL(a.href);
  status('設定をファイルに保存しました');
}

// Send {name: value} to the board (settings file, preset). The mode is never changed; settings named by another
// firmware version are translated (presets.js adaptNames); names this firmware does not have and values out of its
// range are skipped and listed.
async function applyParams(params) {
  const skipped = [];
  let n = 0;
  const adapted = window.KTaikoPresets.adaptNames(params, (name) => Object.hasOwn(byName, name));
  for (const [name, v] of Object.entries(adapted.params)) {
    const id = Object.hasOwn(byName, name) ? byName[name] : undefined;   // not "constructor" and the like
    if (id === undefined || name === 'mode') { if (name !== 'mode') skipped.push(name); continue; }
    const p = infos[id];
    if (!Number.isInteger(v) || v < p.min || v > p.max) { skipped.push(`${name}=${v}`); continue; }
    try { await setValue(id, v); n++; } catch (e) { skipped.push(`${name}=${v}`); }
  }
  return { n, skipped };
}
const skippedNote = (skipped) => (skipped.length ? `。読み込めなかった項目: ${skipped.join(', ')}` : '');

async function importSettings(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch (e) { status('JSON として読めませんでした', true); return; }
  if (!data || data.format !== 'ktaiko-settings' || !data.params || typeof data.params !== 'object' || Array.isArray(data.params)) {
    status('KTaiko の設定ファイルではありません', true); return;
  }
  const { n, skipped } = await applyParams(data.params);
  build();
  status(`${n} 項目を読み込みました（未保存、モードは変更しません）` + skippedNote(skipped), skipped.length > 0);
}

// ---- presets: named sets of every setting but the mode, kept in this browser (web/settings/presets.js)
const Presets = window.KTaikoPresets;
let presetStore = null;   // localStorage, or null where the browser does not allow it
try { presetStore = window.localStorage; presetStore.getItem(Presets.KEY); } catch (e) { presetStore = null; }
let presets = presetStore ? Presets.load(presetStore) : [];

function renderPresets() {
  const ul = $('presetList');
  ul.replaceChildren(...presets.map((p) => {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'preset-name';
    name.textContent = p.name;   // typed by the user: text, never markup
    li.appendChild(name);
    if (Presets.matches(p, infos, values)) {
      const cur = document.createElement('span');
      cur.className = 'preset-cur';
      cur.textContent = '← 今の設定';
      li.appendChild(cur);
    } else {
      const b = document.createElement('button');
      b.textContent = '切り替え';
      b.setAttribute('aria-label', `${p.name} に切り替え`);
      b.onclick = () => switchPreset(p.name);
      li.appendChild(b);
    }
    const del = document.createElement('button');
    del.textContent = '削除';
    del.setAttribute('aria-label', `${p.name} を削除`);
    del.onclick = () => deletePreset(p.name);
    li.appendChild(del);
    return li;
  }));
  $('presetEmpty').hidden = presets.length > 0;
}

function storePresets(list) {
  if (!Presets.save(presetStore, list)) { status('ブラウザにプリセットを保存できませんでした', true); return false; }
  presets = list;
  renderPresets();
  return true;
}

function savePreset() {
  const name = Presets.normalizeName($('presetName').value);
  if (!name) { status(`名前を 1〜${Presets.MAX_NAME} 文字で入力してください`, true); return; }
  if (Presets.find(presets, name) && !confirm(`プリセット「${name}」を今の設定で上書きしますか？`)) return;
  if (!storePresets(Presets.upsert(presets, name, Presets.paramsFrom(infos, values)))) return;
  $('presetName').value = '';
  status(`今の設定をプリセット「${name}」として保存しました`);
}

// one click: the preset's values are sent and saved on the board (a preset is a finished set, nothing to try first)
async function switchPreset(name) {
  const p = Presets.find(presets, name);
  if (!p || !client) return;
  if (unsaved && !confirm(`保存していない変更は失われます。プリセット「${name}」に切り替えますか？`)) return;
  try {
    const { skipped } = await applyParams(p.params);
    build();
    await client.save();
    setUnsaved(false);
    status(`プリセット「${name}」に切り替えて保存しました` + skippedNote(skipped), skipped.length > 0);
  } catch (e) { build(); status(e.message, true); }
}

function deletePreset(name) {
  if (!confirm(`プリセット「${name}」を削除しますか？`)) return;
  if (storePresets(Presets.remove(presets, name))) status(`プリセット「${name}」を削除しました`);
}

async function act(fn, okMsg) { try { await fn(); status(okMsg); } catch (e) { status(e.message, true); } }

// ---- leaving USB on purpose (BOOTLOADER / REBOOT)
// The board answers and then leaves USB. The answer can also be lost when the board goes first, so the
// disconnect event counts as success too; either way the page shows what happened instead of 「切断されました」.
let leaving = null;    // {kind: 'boot' | 'reboot', gone}
let inUpdate = false;  // the update guide belongs to the current state (the board went into update mode)

function showLeft(kind) {
  $('main').hidden = true;
  if (kind === 'boot') {
    inUpdate = true;
    $('bootState').hidden = false;
    $('bootBack').hidden = true;
    $('bootPanel').hidden = false;
    $('btnBootGuide').hidden = true;
    $('devinfo').textContent = 'ファームウェア更新モード（未接続）';
  } else {
    $('devinfo').textContent = '再起動しました。PC モードなら、もう一度「接続」を押してください';
  }
}

async function leaveUsb(kind, send) {
  const l = leaving = { kind, gone: false };
  try {
    await send();
  } catch (e) {
    if (!l.gone) { if (leaving === l) leaving = null; throw e; }
  }
  if (!l.gone) showLeft(kind);
  setTimeout(() => { if (leaving === l) leaving = null; }, 5000);   // no disconnect follows (demo)
}

function enterBootloader() {
  if (!confirm('ファームウェア更新モードに入ります。保存していない変更は失われます。続けますか？')) return;
  act(() => leaveUsb('boot', () => client.bootloader()), 'ファームウェア更新モードに入りました');
}

// Link to the newest released firmware file. Its version comes from demo_params.js, which the test run
// regenerates from the firmware sources (firmware/tests/gen_demo_params.js).
function setFirmwareLink() {
  const fw = window.KTAIKO_DEMO && window.KTAIKO_DEMO.fw;
  if (!fw) return;
  $('fwLink').href = `https://github.com/kakitane/KTaiko/raw/master/firmware/release/ktaiko-${fw}.uf2`;
  $('fwName').textContent = `ktaiko-${fw}.uf2`;
}

window.addEventListener('load', () => {
  // developer features: the demo button with ?dev or ?demo, the production test and the CSV export (test
  // procedure) only with ?dev
  const q = new URLSearchParams(location.search);
  if (q.has('dev') || q.has('demo')) $('btnDemo').hidden = false;
  if (q.has('dev')) ['ptestSection', 'chartCsv', 'waveCsv'].forEach((id) => { $(id).hidden = false; });
  $('btnDemo').onclick = startDemo;
  initChart();
  initWave();
  setFirmwareLink();
  if (q.has('demo')) startDemo();
  if (!LINK.api()) { $('nolink').hidden = false; $('btnConnect').disabled = true; }
  else $('btnConnect').onclick = connect;
  $('btnSave').onclick = () => act(async () => { await client.save(); setUnsaved(false); }, '保存しました');
  $('btnSaveReboot').onclick = () => act(async () => { await client.save(); setUnsaved(false); await leaveUsb('reboot', () => client.reboot()); }, '保存して再起動しました');
  $('btnDefaults').onclick = () => {
    if (!confirm('モード以外の設定を既定値に戻します（未保存）。続けますか？')) return;
    act(async () => { await client.defaults(); values = await client.getAll(infos.length); setUnsaved(true); build(); }, '既定値に戻しました（未保存）');
  };
  // leaving the page with changes that are not saved: the browser asks first (not in the demo)
  window.addEventListener('beforeunload', (e) => { if (unsaved && client && $('demoBanner').hidden) { e.preventDefault(); e.returnValue = ''; } });
  $('btnBoot').onclick = enterBootloader;
  // the guide can be closed and opened again until the board is connected again
  $('bootClose').onclick = () => { $('bootPanel').hidden = true; $('btnBootGuide').hidden = !inUpdate; };
  $('btnBootGuide').onclick = () => { $('bootPanel').hidden = false; $('btnBootGuide').hidden = true; };
  $('monOn').onchange = (e) => act(() => client.monitor(e.target.checked), e.target.checked ? 'モニター表示中' : 'モニター停止');
  $('btnExport').onclick = exportSettings;
  $('btnCalib').onclick = calibOpen;
  $('btnCalibGo').onclick = calibStart;
  $('btnCalibRetry').onclick = calibStart;
  $('btnCalibNext').onclick = () => { if (calib && calib.skip) calib.skip(); };
  $('btnCalibStop').onclick = () => calibAbort('中止しました');
  $('btnCalibApply').onclick = calibApply;
  $('btnCalibClose').onclick = () => $('calibDlg').close();
  // Esc or 閉じる while measuring stops the measurement
  $('calibDlg').addEventListener('close', () => { if (calib) { calibAbort(''); status('自動調整を中止しました'); } });
  $('btnImport').onclick = () => $('importFile').click();
  $('importFile').onchange = (e) => { if (e.target.files[0]) importSettings(e.target.files[0]); e.target.value = ''; };
  $('btnPresetSave').onclick = savePreset;
  // Enter saves, but not the Enter that confirms a Japanese input conversion
  $('presetName').onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) savePreset(); };
  if (!presetStore) { $('presetNoStore').hidden = false; $('presetName').disabled = true; $('btnPresetSave').disabled = true; }
  $('btnPtStart').onclick = () => ptStart().catch((e) => status(e.message, true));
  $('btnPtSave').onclick = ptSave;
  ['ptVbus', 'pt3v3', 'ptBias'].forEach((id) => { $(id).oninput = ptEval; });
  document.querySelectorAll('.ptv').forEach((b) => { b.onchange = ptEval; });
  $('btnClearLog').onclick = clearLog;
  $('status').onclick = () => { $('status').hidden = true; };
  if (LINK.api()) {
    LINK.api().addEventListener('disconnect', (e) => {
      if (e.device !== device) return;
      device = null;
      stopSession();
      const l = leaving;
      leaving = null;
      if (l) { l.gone = true; showLeft(l.kind); return; }
      $('main').hidden = true;
      $('devinfo').textContent = '切断されました';
    });
    // a board this page already has permission for is back on USB (after an update, a reboot or re-plugging)
    LINK.api().addEventListener('connect', (e) => {
      if (!LINK.isBoard(e.device) || !$('main').hidden) return;
      if (inUpdate) { $('bootState').hidden = true; $('bootBack').hidden = false; }
      $('devinfo').textContent = '本体が見つかりました。接続しています…';
      autoConnect(e.device);
    });
    // a board allowed on an earlier visit is already plugged in
    if (!q.has('demo')) LINK.api().getDevices().then((ds) => { const d = ds.find(LINK.isBoard); if (d) autoConnect(d); });
  }
});
