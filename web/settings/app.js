// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

// KTaiko settings page (WebUSB; WebHID with ?hid). Parameter ranges come from the device (PARAM_INFO), labels from below.
'use strict';
const { Client, FLAGS, OUTPUT, CAP_STATE, PROTO_VERSION, fwOlder } = window.KTaikoProto;
const Simple = window.KTaikoSimple;
// PC mode USB IDs: 1209:D0CA from firmware 1.0.0, 1209:0001 (pid.codes test ID) up to 0.5.2
const VID = 0x1209, PIDS = [0xD0CA, 0x0001];

const ROLES = ['左ふち（カッ）', '左面（ドン）', '右面（ドン）', '右ふち（カッ）'];
const ROLE_KEYS = ['l_rim', 'l_face', 'r_face', 'r_rim'];
// [name, unit, help]: short names, the help says what the value does and when to raise or lower it
const LABELS = {
  refractory_ms: ['多重防止期間', 'ms', '叩いた後、同じセンサーで次の打撃を受け付けない期間です。二度打ち（多重反応）が起きる場合は上げてください。上げすぎると連打が反応しなくなります'],
  dyn_start_pct: ['多重防止しきい値', '%', '叩いた後、そのセンサーのしきい値を打撃の強さのこの % まで引き上げます（残響による二度打ちを防ぎます）。1 回叩いて 2 回以上反応する場合は上げてください。上げすぎると連打が反応しなくなります'],
  dyn_tau_ms: ['しきい値減衰時間', 'ms', '打撃後に上がったしきい値が下がる速さを調整します。強打の後に弱い打撃が抜ける場合は短く、残響で二度打ちになる場合は長くしてください'],
  face_to_rim_pct: ['面→ふちのクロストーク', '%', '面を叩いたとき、同じ側のふちの反応がこの % 未満なら振動の漏れとして除外します。面を叩いてふちも反応する場合は上げてください'],
  rim_to_face_pct: ['ふち→面のクロストーク', '%', 'ふちを叩いたとき、同じ側の面の反応がこの % 未満なら振動の漏れとして除外します。ふちを叩いて面も反応する場合は上げてください'],
  face_to_rim_l_pct: ['左面→左ふちのクロストーク', '%', '左面を叩いたとき、左ふちの反応がこの % 未満なら除外します。左面を叩いて左ふちも反応する場合は上げてください'],
  rim_to_face_l_pct: ['左ふち→左面のクロストーク', '%', '左ふちを叩いたとき、左面の反応がこの % 未満なら除外します。左ふちを叩いて左面も反応する場合は上げてください'],
  face_to_rim_r_pct: ['右面→右ふちのクロストーク', '%', '右面を叩いたとき、右ふちの反応がこの % 未満なら除外します。右面を叩いて右ふちも反応する場合は上げてください'],
  rim_to_face_r_pct: ['右ふち→右面のクロストーク', '%', '右ふちを叩いたとき、右面の反応がこの % 未満なら除外します。右ふちを叩いて右面も反応する場合は上げてください'],
  xtalk_l2r_pct: ['左→右のクロストーク', '%', '左側を叩いたとき、右側の反応がこの % 未満なら除外します。左を叩いて右も反応する場合は上げ、左右同時の大音符で右が抜ける場合は下げてください'],
  xtalk_r2l_pct: ['右→左のクロストーク', '%', '右側を叩いたとき、左側の反応がこの % 未満なら除外します。右を叩いて左も反応する場合は上げ、左右同時の大音符で左が抜ける場合は下げてください'],
  face_rim_lock_ms: ['面⇔ふち排他期間', 'ms', '面の打撃を受け付けたあと、この時間はふちを受け付けません（ふちのあとの面も同じです）。面とふちが同時に反応する場合は上げてください。上げすぎると、面とふちを素早く続けて叩いたときに後の打撃が反応しなくなります。0 で無効になります（変更した場合は自動調整をやり直してください）'],
  face_lock_ms: ['面同士の排他期間', 'ms', '片方の面を受け付けたあと、この時間はもう一方の面を受け付けません。左面と右面の誤反応を防ぎます。0 で無効（大音符の両手同時押しを優先する場合は 0 にしてください）'],
  rim_lock_ms: ['ふち同士の排他期間', 'ms', '片方のふちを受け付けたあと、この時間はもう一方のふちを受け付けません。左ふちと右ふちの誤反応を防ぎます。0 で無効（大音符の両手同時押しを優先する場合は 0 にしてください）'],
  cross_mask_pct: ['クロストークマスク', '%', '打撃のあと、ほかのセンサーのしきい値を一時的に打撃の強さのこの % まで引き上げます（遅れて届く振動の誤検出を防ぎます）'],
  scan_us: ['判定期間', 'µs', '最初に反応してから各センサーの強さを比較する時間です。長いほど誤判定しにくくなりますが、遅延が増えます'],
  early_decide: ['早期確定', '', '最も強いセンサーが確定した時点で、判定期間の終了を待たずに判定して遅延を減らします'],
  led_hit: ['LED 点滅', '', '受け付けた打撃ごとにモード LED を一瞬消灯させます'],
  drop_held: ['キー入力のスタック', '', 'キー/ボタン押下時間が終わらないうちに再入力された場合の処理方法です。スタックの場合は現在の入力が終わり次第保留されていた入力を処理し、スキップの場合はその入力は無かったものとして破棄します。AC挙動はスキップです。'],
  key_hold_ms: ['キー押下時間', 'ms', 'PC モードで 1 打あたりキーを押す時間です。メモ帳では入力されるのにゲームで反応しない場合は長くしてください'],
  sw_hold_ms: ['ボタン押下時間', 'ms', 'Switch モードで 1 打あたりボタンを押す時間です。ゲームで反応しない打撃がある場合は長くしてください'],
  sw_spread: ['連打用ボタン数', '個', '連打のとき、部位ごとのボタンを何個まで使い分けるかを指定します'],
  sw_type: ['Switch コントローラー種別', '', 'Switch モードで認識させる HORI コントローラーの種類を選びます'],
};
const labelOf = (name) => (LABELS[name] || [name])[0];
const DET_GROUPS = [
  ['多重防止', ['refractory_ms', 'dyn_start_pct', 'dyn_tau_ms']],
  ['クロストーク', ['face_rim_lock_ms', 'face_lock_ms', 'rim_lock_ms', 'face_to_rim_l_pct', 'rim_to_face_l_pct', 'face_to_rim_r_pct', 'rim_to_face_r_pct', 'face_to_rim_pct',
    'rim_to_face_pct', 'xtalk_l2r_pct', 'xtalk_r2l_pct', 'cross_mask_pct']],   // per side from 1.1.0, one pair before
  ['判定速度', ['scan_us', 'early_decide']],
  ['出力', ['drop_held', 'led_hit']],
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
let runningMode = 0;   // INFO.mode of the active session (always 0 in PC mode)
let uiMode = 'simple';
const isSimple = () => uiMode === 'simple';
let connSeq = 0;       // incremented on every connection/demo attempt to cancel superseded ones
let busyOp = false;    // serialises bulk save / defaults / preset operations
// parameter by name; undefined when the connected firmware does not have it (older firmware has fewer)
const param = (name) => infos[byName[name]];
let hasAux = false;
const isReserved = (p) => (p.min === 0 && p.max === 0) || /^reserved\d+$/.test(p.name) ||
  (!hasAux && /^aux_(key|sw|mod|mask)\d+$/.test(p.name));
const hitReasonJa = (flags) => (flags & FLAGS.ACCEPTED ? '受付' : flags & FLAGS.REJ_LOCK ? '排他期間で除外' : 'クロストークとして除外');
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// The status line floats at the bottom of the window, so it is seen even while the settings are hidden
// (connect errors, update guide). Messages that are not errors disappear after a few seconds.
let statusTimer = null;

// Every value change goes through here: the board answers with the value it took, which is kept until 保存.
let unsaved = false, uncertain = false, savedValues = [];
function snapshot(values) {
  savedValues = values.slice();
  uncertain = false;
  setUnsaved(false);
}
async function saveSettings() {
  const owner = client;
  const current = await owner.getAll(infos.length);
  if (owner !== client) throw new Error('接続が変わりました');
  await owner.save();
  if (owner !== client) throw new Error('接続が変わりました');
  values = current;
  snapshot(current);
  build();
}
async function undoChanges() {
  const owner = client;
  try {
    const restored = await restoreSettings(owner, savedValues);
    if (owner !== client) throw new Error('接続が変わりました');
    values = restored;
    build();
    snapshot(restored);
  } catch (e) {
    if (owner === client) {
      uncertain = true;
      setUnsaved(true);
      try {
        const current = await owner.getAll(infos.length);
        if (owner === client) { values = current; build(); }
      } catch { /* leave undo enabled for retry */ }
    }
    throw e;
  }
}
function setUnsaved(on) {
  unsaved = on;
  $('btnUndo').disabled = !on || busyOp;
  $('btnSave').classList.toggle('unsaved', on);
  $('unsavedNote').hidden = !on;
}
async function setValue(id, v) {
  const owner = client;
  try {
    const accepted = await owner.set(id, v);
    if (owner !== client) throw new Error('接続が変わりました');
    values[id] = accepted;
  } catch (e) {
    if (owner === client && e.status !== 2) { uncertain = true; setUnsaved(true); }
    throw e;
  }
  setUnsaved(uncertain || !sameSettings(values, savedValues));
  renderPresets();   // the 「今の設定」 mark follows every change
  syncSimpleControls();
  return values[id];
}

function formatError(e) {
  if (e && e.status === 1) return '本体がこのコマンドに対応していません（ファームウェアを更新してください）';
  if (e && e.status === 2) return '指定された値が範囲外か、現在の状態では実行できません';
  if (e && e.status === 3) return '本体への保存（フラッシュ書き込み）に失敗しました';
  const msg = (e && e.message) || String(e);
  if (/no response/.test(msg)) return '本体からの応答がタイムアウトしました。接続を確認してください';
  if (/not a KTaiko device/.test(msg)) return 'KTaiko 本体ではありません';
  let m = msg.match(/recording: (\d+) of (\d+) chunks did not arrive/);
  if (m) return `波形データの一部が受信できませんでした（${m[2]} 中 ${m[1]} 欠落）`;
  if (/recording: (unknown format|invalid header)/.test(msg)) return '波形データの形式が正しくありません';
  m = msg.match(/^USB: (.+)/);
  if (m) return `USB 通信エラーが発生しました（${m[1]}）`;
  return msg;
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
    return {
      send: (b) => d.sendReport(0, b),
      onReport: (cb) => { onHidReport = cb; },
      close: async () => { onHidReport = null; try { if (d.opened) await d.close(); } catch (e) { /* unplugged */ } },
    };
  },
} : {
  api: () => navigator.usb,
  isBoard: (d) => d.vendorId === VID && PIDS.includes(d.productId),
  request: () => navigator.usb.requestDevice({ filters: PIDS.map((p) => ({ vendorId: VID, productId: p, classCode: 0xFF })) }),
  // Reading stopped. When the board leaves USB (unplugged, update mode, reboot) the transfers fail too, and the
  // disconnect event may come after them: wait for it, and report only a board that is still there.
  open: (d) => window.KTaikoUsb.open(d, () => setTimeout(() => {
    if (device === d && !leaving) {
      device = null;
      stopSession();
      $('main').hidden = true;
      $('devinfo').textContent = '切断されました';
      status('本体からの受信が止まりました。もう一度「接続」を押してください', true);
    }
  }, 1000)),
};

// Open a board and load its settings. Throws on failure; false = it runs in Switch mode.
async function openDevice(d) {
  const seq = ++connSeq;
  stopSession();
  $('main').hidden = true;
  const old = transportRef;
  transportRef = null;
  if (old && old.close) await old.close();
  if (seq !== connSeq) return false;
  device = d;
  const transport = await LINK.open(d);
  if (seq !== connSeq) { if (transport.close) await transport.close(); return false; }
  return start(transport, false, seq);
}

async function connect() {
  try {
    const d = await LINK.request();
    if (d) await openDevice(d);
  } catch (e) { if (e.name !== 'NotFoundError') status(formatError(e), true); }   // NotFoundError: the chooser was cancelled
}

// A board this page already has permission for (page opened, or back on USB after an update, a reboot or
// re-plugging) is connected without pressing 接続. Right after it appears it may not answer yet: retried.
let autoBusy = false;
async function autoConnect(d) {
  if (autoBusy || !LINK.isBoard(d) || !$('main').hidden) return;
  autoBusy = true;
  const startSeq = connSeq;
  try {
    for (let i = 0; i < 4; i++) {
      if (i) await sleep(500);
      if (!$('main').hidden || connSeq !== startSeq) return;   // connected or user acted meanwhile
      try {
        const ok = await openDevice(d);
        if (ok || connSeq !== startSeq + i + 1) return;
      } catch (e) { /* not ready yet */ }
    }
    if ($('main').hidden && connSeq === startSeq + 4) $('devinfo').textContent = '本体が見つかりました。「接続」を押してください';
  } finally { autoBusy = false; }
}

async function startDemo() {
  if (!window.KTaikoDemo || !window.KTAIKO_DEMO) { status('デモ用のファイルが読み込めませんでした', true); return; }
  const seq = ++connSeq;
  device = null;   // unplugging a real board must not abort the demo
  stopSession();
  const old = transportRef;
  transportRef = null;
  if (old && old.close) await old.close();
  if (seq !== connSeq) return;
  // a recording comes as fast as over the link this page uses: WebHID 1 chunk per ms; WebUSB 10 per ms is an
  // estimate for the bulk endpoint (the real time is measured on the board, test procedure 5-7)
  const perMs = viaHid ? 1 : 10;
  try { await start(window.KTaikoDemo.makeDemoTransport(window.KTAIKO_DEMO, perMs), true, seq); } catch (e) { status(formatError(e), true); return; }
  if (seq === connSeq && new URLSearchParams(location.search).has('calib')) { calibOpen(); calibStart(); }   // demo: run the wizard by itself
}

// Simple and detailed views control the same monitor stream.
function setMonitorChecked(on) {
  $('monOn').checked = $('monOnSimple').checked = on;
}

function syncSwTypeUi() {
  const swTypeParam = param('sw_type');
  const isTatacon = !!swTypeParam && values[swTypeParam.id] === 1;
  if (swTypeParam) {
    if (isSimple()) {
      $('swTypeNote').textContent = isTatacon
        ? 'タタコンとして認識されます。保存して Switch モードで起動すると反映されます。'
        : 'USBコントローラーとして認識されます。保存して Switch モードで起動すると反映されます。';
    } else {
      $('swTypeNote').textContent = isTatacon
        ? 'タタコン（0F0D:00F0 / Taiko Controller）として認識されます。ボタンはタタコン標準（左ふち = ZL、左面 = Lスティック押し、右面 = Rスティック押し、右ふち = ZR）に固定され、下のボタン割り当てと連打用ボタン数は使われません。変更は「保存」して Switch モードで起動すると反映されます。'
        : 'USBコントローラー（0F0D:0092 / USB Controller）として認識されます。部位ごとのボタン割り当てと連打用ボタン数が使えます。変更は「保存」して Switch モードで起動すると反映されます。';
    }
  }
  $('swHoripadBtns').classList.toggle('sw-disabled', isTatacon);
  const resetPad = $('btnSwDefaults');
  if (resetPad) resetPad.disabled = isTatacon;
  $('swTable').querySelectorAll('select').forEach((el) => { el.disabled = isTatacon; });
  const spreadEl = $('p-sw_spread');
  if (spreadEl) {
    spreadEl.disabled = isTatacon;
    spreadEl.closest('.param').classList.toggle('sw-disabled', isTatacon);
  }
}

function buildSimpleDet() {
  const root = $('detSimple');
  root.replaceChildren();
  const grid = document.createElement('div');
  grid.className = 'grid';

  const refP = param('refractory_ms');
  if (refP) {
    const div = document.createElement('div');
    div.className = 'param';
    const lab = document.createElement('label');
    lab.htmlFor = 's-refractory_ms';
    lab.textContent = LABELS.refractory_ms[0];
    const el = document.createElement('input');
    el.type = 'number'; el.id = 's-refractory_ms'; el.min = refP.min; el.max = refP.max; el.value = values[refP.id];
    el.addEventListener('change', async () => {
      if (el.value.trim() === '') { el.value = values[refP.id]; return; }
      const v = Math.round(Number(el.value));
      if (!(v >= refP.min && v <= refP.max)) {
        status(`${labelOf(refP.name)}: ${refP.min}〜${refP.max} の範囲で入力してください`, true);
        el.value = values[refP.id];
        return;
      }
      try { await setValue(refP.id, v); el.value = values[refP.id]; status('変更しました（未保存）'); if (chart) chart.redraw(); }
      catch (e) { status(formatError(e), true); el.value = values[refP.id]; }
    });
    const unit = document.createElement('span');
    unit.className = 'unit'; unit.textContent = LABELS.refractory_ms[1];
    const help = document.createElement('small');
    help.id = 'sh-refractory_ms';
    help.textContent = `${LABELS.refractory_ms[2]}（${refP.min}〜${refP.max}、既定 ${refP.def}）`;
    el.setAttribute('aria-describedby', help.id);
    div.append(lab, el, unit, help);
    grid.appendChild(div);
  }

  const xt = Simple.xtalkSummary(param, values);
  if (xt) {
    const div = document.createElement('div');
    div.className = 'param';
    const lab = document.createElement('label');
    lab.htmlFor = 's-xtalk';
    lab.textContent = 'クロストーク';
    const el = document.createElement('input');
    el.type = 'number'; el.id = 's-xtalk'; el.min = xt.lo; el.max = xt.hi; el.value = xt.value;
    el.addEventListener('change', async () => {
      const cur = Simple.xtalkSummary(param, values);
      if (!cur) return;
      if (el.value.trim() === '') { el.value = cur.value; return; }
      const v = Math.round(Number(el.value));
      const writes = Simple.xtalkWrites(v, param, values);
      if (!writes) {
        status(`クロストーク: ${cur.lo}〜${cur.hi} の範囲で入力してください`, true);
        el.value = cur.value;
        return;
      }
      await runBulk(async () => {
        el.disabled = true;
        try {
          for (const [name, val] of writes) await setValue(byName[name], val);
          status('クロストークを全方向に変更しました（未保存）');
        } finally {
          el.disabled = false;
          syncSimpleControls();
          if (chart) chart.redraw();
        }
      });
    });
    const unit = document.createElement('span');
    unit.className = 'unit'; unit.textContent = '%';
    const help = document.createElement('small');
    help.id = 'sh-xtalk';
    const note = document.createElement('span');
    note.id = 's-xtalk-note';
    help.append('叩いた部位以外のセンサーへの振動漏れを除外する強さです。別の部位が一緒に反応する場合は上げ、左右同時の大音符が抜ける場合は下げてください', note);
    el.setAttribute('aria-describedby', help.id);
    div.append(lab, el, unit, help);
    grid.appendChild(div);
  }

  root.appendChild(grid);
}

function syncSimpleControls() {
  const refP = param('refractory_ms');
  if (refP) {
    const sEl = $('s-refractory_ms');
    const pEl = $('p-refractory_ms');
    if (sEl && document.activeElement !== sEl && sEl.value !== String(values[refP.id])) sEl.value = values[refP.id];
    if (pEl && document.activeElement !== pEl && pEl.value !== String(values[refP.id])) pEl.value = values[refP.id];
  }
  const xt = Simple.xtalkSummary(param, values);
  if (xt) {
    const el = $('s-xtalk');
    const note = $('s-xtalk-note');
    if (el && document.activeElement !== el && el.value !== String(xt.value)) el.value = xt.value;
    if (note) note.textContent = xt.mixed ? `（現在は方向別に ${xt.min}〜${xt.max}%。変更すると全方向に適用します）` : '';
    for (const name of [...xt.keys, 'cross_mask_pct']) {
      const p = param(name);
      const pEl = p && $('p-' + name);
      if (pEl && document.activeElement !== pEl && pEl.value !== String(values[p.id])) pEl.value = values[p.id];
    }
  }
}

function applyUiMode(mode, persist) {
  uiMode = mode === 'detail' ? 'detail' : 'simple';
  document.body.classList.toggle('ui-simple', isSimple());
  document.querySelectorAll('input[name=uiMode]').forEach((r) => { r.checked = r.value === uiMode; });
  if (persist) Simple.saveUiMode(presetStore, uiMode);
  if (isSimple() && waveRun) waveCancel().catch(() => {});
  const hideSw = isSimple() && infos.length > 0 && !param('sw_type');
  $('sSw').hidden = $('swLink').hidden = hideSw;
  if (infos.length) { syncSwTypeUi(); syncSimpleControls(); }
  if (!isSimple()) {
    if (chart) chart.redraw();
    if (wave) wave.redraw();
  }
}

function stopSession() {
  clearRestoreWarning();
  if ($('updateDlg').open) $('updateDlg').close();
  if ($('chordDlg').open) $('chordDlg').close();
  if ($('diagDlg').open) $('diagDlg').close();
  if ($('playDlg').open) $('playDlg').close();
  if (client) { client.onLevels = null; client.onHit = null; }
  const old = transportRef;
  transportRef = null;
  client = null;
  if (old && old.close) Promise.resolve(old.close()).catch(() => {});
  if (calib) calibAbort('');
  if ($('calibDlg').open) $('calibDlg').close();
  keyCaptureStop();
  ptReset();
  setUnsaved(false);   // the board starts again from its saved settings
  setMonitorChecked(false);
  showAuxKeys(0);
  waveStop('');
}

function showDeviceInfo(info, demo, defaults) {
  const board = BOARD_NAME[info.boardRev] || '不明';
  $('devinfo').textContent = demo ? 'デモ表示中'
    : `接続中 ・ ${board}` + (defaults ? '・設定は既定値' : '') +
    (info.resetByWatchdog ? '・前回はウォッチドッグにより再起動（応答停止を検出）' : '');
}

// demo_params.js tracks the firmware distributed with this page.
function showFirmware(fw, demo) {
  const latest = window.KTAIKO_DEMO.fw;
  const available = !demo && fwOlder(fw, latest);
  $('fwNew').hidden = !available;
  $('fwNewVer').textContent = latest;
  $('fwNewCur').textContent = fw;
  $('fwSummary').textContent = available ? `${fw} → ${latest}`
    : demo ? fw : fw === latest ? `${fw}（最新）` : `${fw}（更新なし）`;
  $('fwSummary').classList.toggle('available', available);
}

// Throws on failure (the caller reports it); returns false when the board runs in Switch mode.
let devProto = 0;   // protocol version of the connected board
let devBoardRev = 2;
async function start(transport, demo, seq = ++connSeq) {
  clearLog();
  resetChart();
  resetWave();
  $('demoBanner').hidden = !demo;
  $('swnote').hidden = true;
  transportRef = transport;
  client = new Client(transport);
  client.onLevels = showLevels;
  client.onHit = logHit;
  const closeIfStillOurs = async () => {
    if (transportRef === transport) {
      transportRef = null;
      client = null;
      $('main').hidden = true;
      $('demoBanner').hidden = true;
    }
    if (transport.close) try { await transport.close(); } catch (e) { /* ignore */ }
  };
  try {
    const info = await client.info();
    if (seq !== connSeq) { await closeIfStillOurs(); return false; }
    if (info.mode !== 0) {
      await closeIfStillOurs();
      $('swnote').hidden = false;
      return false;
    }
    runningMode = info.mode;
    devProto = info.protoVersion;
    devBoardRev = info.boardRev;
    dcWin = DC_WINDOW[info.boardRev] || DC_WINDOW[2];
    await client.monitor(false);   // clear stale events and pause streaming while loading the settings
    if (seq !== connSeq) { await closeIfStillOurs(); return false; }
    const nextInfos = [];
    for (let id = 0; id < info.paramCount; id++) {
      nextInfos.push(await client.paramInfo(id));
      if (seq !== connSeq) { await closeIfStillOurs(); return false; }
    }
    const nextValues = await client.getAll(info.paramCount);
    if (seq !== connSeq) { await closeIfStillOurs(); return false; }
    infos = nextInfos;
    byName = {};
    infos.forEach((p) => { byName[p.name] = p.id; });
    // Both boards share a stable settings table. Omit unused physical keys from rev 0.3 backups and presets.
    hasAux = devBoardRev === 3 && Array.from({ length: 12 }, (_, i) => i + 1)
      .every((n) => param('aux_key' + n) && param('aux_sw' + n));
    values = nextValues;
    snapshot(values);
    const board = BOARD_NAME[info.boardRev] || '不明';
    $('settingsActions').open = $('firmwareActions').open = false;
    $('boardInfo').textContent = demo ? `デモ ・ ${board}` : `基板 ${board} ・ ID ${info.uid}`;
    showDeviceInfo(info, demo, info.loadResult === 0);
    build();
    await client.monitor(true);
    if (seq !== connSeq || transportRef !== transport) { await closeIfStillOurs(); return false; }
    setMonitorChecked(true);
    showFirmware(info.fw, demo);
    waveSupported(devProto >= 3);
    $('main').hidden = false;
    $('bootPanel').hidden = true;
    $('btnBootGuide').hidden = true;
    inUpdate = false;
    if (info.protoVersion > PROTO_VERSION) status('本体のファームウェアがこのページより新しいため、一部の機能が使えない可能性があります。ページを再読み込みしてください', true);
    else status('読み込みました');
    await updateConnected(info, demo);
    return true;
  } catch (e) {
    await closeIfStillOurs();
    throw e;
  }
}

function numberInput(p) {
  const el = document.createElement('input');
  el.type = 'number'; el.min = p.min; el.max = p.max; el.value = values[p.id];
  el.addEventListener('change', async () => {
    if (el.value.trim() === '') { el.value = values[p.id]; return; }   // emptied: keep the value (Number('') would be 0)
    const v = Math.round(Number(el.value));
    if (!(v >= p.min && v <= p.max)) { status(`${labelOf(p.name)}: ${p.min}〜${p.max} の範囲で入力してください`, true); el.value = values[p.id]; return; }
    try { await setValue(p.id, v); el.value = values[p.id]; status('変更しました（未保存）'); if (chart) chart.redraw(); }
    catch (e) { status(formatError(e), true); el.value = values[p.id]; }
  });
  return el;
}

function selectInput(p, options, onChanged) {
  const el = document.createElement('select');
  options.forEach(([v, label]) => { const o = document.createElement('option'); o.value = v; o.textContent = label; el.appendChild(o); });
  el.value = values[p.id];
  el.addEventListener('change', async () => {
    try { await setValue(p.id, Number(el.value)); status('変更しました（未保存）'); if (onChanged) onChanged(); }
    catch (e) { status(formatError(e), true); el.value = values[p.id]; }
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
    catch (e) { status(formatError(e), true); el.checked = values[p.id] === 1; }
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
  if (name === 'drop_held') {
    const choices = [[0, 'スタック'], [1, 'スキップ']];
    el = div.appendChild(selectInput(p, choices));
    div.insertAdjacentHTML('beforeend', `<span class="unit"></span><small>${help}（既定: ${choices[p.def]?.[1] ?? '—'}）</small>`);
  } else if (isBool(p)) {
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
      try { await setValue(p.id, k[0]); status('変更しました（未保存）'); } catch (err) { status(formatError(err), true); }
      show();
      keyDupNote();
    };
    keyCap = { b, show, h };
    window.addEventListener('keydown', h, true);
    window.addEventListener('blur', keyCaptureStop);
  });
  return b;
}
// Zones set to the same key share its hold interval.
function keyDupNote() {
  const el = $('keyDup');
  if (!el) return;
  const by = {};
  ROLE_KEYS.forEach((rk, i) => { const p = param('key_' + rk); if (p) (by[values[p.id]] = by[values[p.id]] || []).push(ROLES[i]); });
  const dup = Object.entries(by).filter(([, zs]) => zs.length > 1).map(([v, zs]) => `${zs.join('・')} = ${keyName(Number(v))}`);
  el.textContent = dup.length ? `同じキーが割り当てられている部位があります（${dup.join('、')}）。` : '';
  el.hidden = !dup.length;
}

// table cell with the control for parameter `name` (named `label` for screen readers), or a dash if this
// firmware does not have it
function cell(name, label, make) {
  const td = document.createElement('td');
  const p = param(name);
  if (p) {
    const input = td.appendChild(make(p));
    input.id = 'p-' + name;
    input.setAttribute('aria-label', label);
  } else td.textContent = '—';
  return td;
}

function resetMapping(params, title) {
  return runBulk(async () => {
    const changed = params.filter((p) => values[p.id] !== p.def);
    if (!changed.length) { status(title + 'は既定値です'); return; }
    if (!confirm(title + 'だけを既定に戻しますか？')) return;
    try {
      for (const p of changed) await setValue(p.id, p.def);
      status(title + 'を既定に戻しました（未保存）');
    } finally {
      build();
    }
  });
}

const auxLabels = [];
let auxHeld = 0;
function showAuxKeys(mask, force = false) {
  if (!force && mask === auxHeld) return;
  auxHeld = mask;
  auxLabels.forEach((label, i) => {
    const held = !!(mask & (1 << i));
    label.classList.toggle('held', held);
    label.firstChild.textContent = 'K' + (i + 1) + (held ? ' 押下中' : '');
  });
}

function chordButton(index, sw, extra) {
  const b = document.createElement('button');
  const options = sw ? SW_BUTTONS.filter(([code]) => code !== 255)
    : ['Ctrl', 'Shift', 'Alt', 'Win', '右 Ctrl', '右 Shift', '右 Alt', '右 Win'].map((name, bit) => [bit, name]);
  const title = 'K' + index + (sw ? ' 追加ボタン' : ' 修飾キー');
  const selected = options.filter(([bit]) => values[extra.id] & (1 << bit)).map(([, name]) => name);
  b.textContent = selected.length ? '＋' + selected.join('＋') : (sw ? '＋ボタン' : '＋修飾');
  b.setAttribute('aria-label', title + ' ' + selected.join('＋'));
  b.onclick = () => {
    const dlg = $('chordDlg'), apply = $('chordApply');
    $('chordTitle').textContent = title;
    $('chordError').textContent = '';
    const boxes = [];
    $('chordOptions').replaceChildren(...options.map(([bit, name]) => {
      const label = document.createElement('label'), input = document.createElement('input');
      input.type = 'checkbox';
      input.value = 1 << bit;
      input.checked = !!(values[extra.id] & (1 << bit));
      label.className = 'choice';
      label.append(input, name);
      boxes.push(input);
      return label;
    }));
    $('chordClear').onclick = () => boxes.forEach(box => { box.checked = false; });
    $('chordClose').onclick = () => dlg.close();
    apply.onclick = async () => {
      const mask = boxes.reduce((m, box) => box.checked ? m | Number(box.value) : m, 0);
      dlg.inert = true;
      try {
        await setValue(extra.id, mask);
        dlg.close();
        buildAux();
      } catch (e) { $('chordError').textContent = formatError(e); }
      finally { dlg.inert = false; }
    };
    dlg.showModal();
  };
  return b;
}

function buildAux() {
  $('sAux').hidden = $('auxLink').hidden = !hasAux;
  const groups = [$('auxTop'), $('auxLeft'), $('auxRight')];
  groups.forEach((el) => el.replaceChildren());
  auxLabels.length = 0;
  if (!hasAux) return;
  const sw = document.querySelector('input[name=auxMode]:checked').value === 'sw';
  const names = sw ? SW_BUTTONS : [[0, 'なし'], ...Object.entries(KEY_NAME)];
  const params = [];
  for (let i = 0; i < 12; i++) {
    const p = param((sw ? 'aux_sw' : 'aux_key') + (i + 1));
    params.push(p);
    const label = document.createElement('label');
    const code = values[p.id];
    const options = sw || !code || KEY_NAME[code] ? names : [...names, [code, keyName(code)]];
    label.append('K' + (i + 1), selectInput(p, options));
    const item = document.createElement('div');
    item.append(label);
    const extra = param((sw ? 'aux_mask' : 'aux_mod') + (i + 1));
    if (extra) {
      params.push(extra);
      item.append(chordButton(i + 1, sw, extra));
    }
    groups[Math.floor(i / 4)].append(item);
    auxLabels.push(label);
  }
  showAuxKeys(auxHeld, true);
  document.querySelectorAll('input[name=auxMode]').forEach((r) => { r.onchange = buildAux; });
  $('btnAuxDefaults').onclick = () => resetMapping(params, (sw ? 'Switch' : 'PC') + ' の本体キー配置');
}

const meters = [];
function build() {
  keyCaptureStop();
  const modeRadios = document.querySelectorAll('input[name=mode]');
  const syncMode = () => modeRadios.forEach((x) => { x.checked = Number(x.value) === values[byName.mode]; });
  syncMode();
  modeRadios.forEach((r) => {
    r.onchange = async () => {
      try { await setValue(byName.mode, Number(r.value)); status('モードを変更しました。「保存して再起動」で反映されます'); }
      catch (e) { syncMode(); status(formatError(e), true); }
    };
  });
  const tb = $('chTable').querySelector('tbody');
  tb.innerHTML = '';
  meters.length = 0;
  for (let c = 0; c < 4; c++) {
    const tr = document.createElement('tr');
    tr.insertAdjacentHTML('beforeend', `<td>CH${c}</td>`);
    tr.appendChild(cell('ch_role' + c, `CH${c} 部位`, (p) => selectInput(p, ROLES.map((r, i) => [i, r]), buildLegend)));
    tr.appendChild(cell('ch_threshold' + c, `CH${c} しきい値`, (p) => numberInput(p)));
    tr.appendChild(cell('ch_gain' + c, `CH${c} 感度 %`, (p) => numberInput(p)));
    const td4 = document.createElement('td');
    const m = document.createElement('div'); m.className = 'meter'; m.innerHTML = '<div class="bar"></div><div class="thr"></div><div class="peak"></div><div class="sat">飽和</div>';
    const dc = document.createElement('small'); dc.className = 'dc'; dc.hidden = true;
    td4.append(m, dc); tr.appendChild(td4); tb.appendChild(tr);
    meters.push({ el: m, bar: m.querySelector('.bar'), thr: m.querySelector('.thr'), peak: m.querySelector('.peak'), dc, hold: 0, satUntil: 0 });
  }
  buildSimpleDet();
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
    div.innerHTML = `<span class="key-label" id="kl-${rk}">${ROLES[i]}</span>`;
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
  const kh = $('p-key_hold_ms');
  if (kh) kh.closest('.param').classList.add('detail-only');
  const sb = $('swTable').querySelector('tbody'); sb.innerHTML = '';
  ROLE_KEYS.forEach((rk, i) => {
    const tr = document.createElement('tr');
    tr.insertAdjacentHTML('beforeend', `<td>${ROLES[i]}</td>`);
    for (let k = 0; k < 4; k++) tr.appendChild(cell(`sw_${rk}_${k}`, `${ROLES[i]}のボタン ${k + 1}`, (p) => selectInput(p, SW_BUTTONS)));
    sb.appendChild(tr);
  });
  const resetPad = $('btnSwDefaults');
  const padButtons = infos.filter((p) => /^sw_[lr]_(rim|face)_[0-3]$/.test(p.name));
  resetPad.hidden = padButtons.length !== 16;
  resetPad.onclick = () => resetMapping(padButtons, 'Switch のボタン配置');
  const sp = $('swParams'); sp.innerHTML = '';
  paramRow(sp, 'sw_hold_ms');
  paramRow(sp, 'sw_spread');
  const swTypeParam = param('sw_type');
  const swTypeWrap = $('swTypeWrap');
  swTypeWrap.hidden = !swTypeParam;
  if (swTypeParam) {
    const swTypeRadios = document.querySelectorAll('input[name=sw_type]');
    const syncSwTypeRadios = () => swTypeRadios.forEach((x) => { x.checked = Number(x.value) === values[swTypeParam.id]; });
    syncSwTypeRadios();
    swTypeRadios.forEach((r) => {
      r.onchange = async () => {
        try {
          await setValue(swTypeParam.id, Number(r.value));
          syncSwTypeUi();
          status('Switch コントローラー種別を変更しました（未保存）。保存して Switch モードで起動すると反映されます');
        } catch (e) {
          syncSwTypeRadios();
          status(formatError(e), true);
        }
      };
    });
  }
  const hideSw = isSimple() && !swTypeParam;
  $('sSw').hidden = $('swLink').hidden = hideSw;
  syncSwTypeUi();
  buildAux();
  buildLegend();
  renderPresets();
  syncSimpleControls();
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
  chart.setLog($('chartLog').checked);
  $('chartWindow').onchange = (e) => chart.setWindow(Number(e.target.value));
  $('chartLog').onchange = (e) => chart.setLog(e.target.checked);
  $('chartPause').onclick = () => {
    const on = $('chartPause').textContent === '一時停止';
    chart.setPaused(on);
    $('chartPause').textContent = on ? '再開' : '一時停止';
  };
  $('chartCsv').onclick = () => {
    if (!chart.count) { status('グラフのデータがありません（モニターを有効にしてください）', true); return; }
    downloadBlob(new Blob([chart.csv()], { type: 'text/csv' }), `ktaiko-levels-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.csv`);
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

function resetWave() {
  if (wave) wave.show(null);
  $('waveTable').hidden = true;
  $('waveNote').hidden = true;
}

// ---- hit waveform (web/settings/wave.js): the board records 131 ms around one hit, the page reads it out
let wave = null;
let waveRun = null;   // { ac: AbortController }: replaced or cleared to stop the current cycle
const chLabel = (c) => { const p = param('ch_role' + c); return `CH${c}` + (p ? ' ' + ROLES[values[p.id]] : ''); };
function initWave() {
  wave = window.KTaikoWave.create($('wave'), $('waveTip'), { label: chLabel, shortLabel: (c) => `CH${c}` });
  wave.setRange($('waveRange').value);
  wave.setFit($('waveFit').checked);
  // errors of a cycle that was stopped meanwhile (disconnect, cancel) are not reported
  $('waveArm').onclick = () => (waveRun ? waveCancel() : waveArm()).catch((e) => { if (waveRun) { waveStop(''); status(formatError(e), true); } });
  $('waveRange').onchange = (e) => wave.setRange(e.target.value);
  $('waveFit').onchange = (e) => wave.setFit(e.target.checked);
  $('waveCsv').onclick = () => {
    if (!wave.capture) { status('波形がありません（「記録待機」を押して叩いてください）', true); return; }
    downloadBlob(new Blob([wave.csv()], { type: 'text/csv' }), `ktaiko-wave-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.csv`);
    status('波形を CSV に保存しました');
  };
}
function waveSupported(ok) {
  $('waveOld').hidden = ok;
  ['waveArm', 'waveCh', 'waveFlags', 'wavePre', 'waveRepeat'].forEach((id) => { $(id).disabled = !ok; });
}
function waveStop(msg) {
  const prev = waveRun;
  waveRun = null;
  if (prev && prev.ac) prev.ac.abort();
  $('waveArm').textContent = '記録待機';
  $('waveStatus').textContent = msg;
}
async function waveArm() {
  const run = waveRun = { ac: new AbortController() };
  $('waveArm').textContent = '取り消す';
  let took = '';   // read time of the last recording, kept on screen while recording again
  for (;;) {
    const flags = Number($('waveFlags').value);
    const pre = Math.round(Number($('wavePre').value) * 1000 / 64);   // ms -> 64 us frames
    const chm = Number($('waveCh').value);
    let st;
    try {
      st = await client.captureArm(pre, chm, flags);
    } catch (e) {
      // Older firmware rejected DET_REJ_LOCK (0x08) in flagmask with ST_BAD_ARG (status 2): fall back to 0x07 mask.
      if ((flags & FLAGS.REJ_LOCK) && e.status === 2) st = await client.captureArm(pre, chm, flags & 0x07);
      else throw e;
    }
    while (waveRun === run && st.state !== CAP_STATE.DONE) {
      $('waveStatus').textContent = (st.state === CAP_STATE.POST ? '記録中…' : st.state === CAP_STATE.WAITING ? (flags ? '打撃を待っています（太鼓を叩いてください）' : '記録中…') : '準備中…') +
        (took ? `（前回: ${took}）` : '');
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
    }, run.ac.signal);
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
  const trigWhy = t ? (t.flags & FLAGS.ACCEPTED ? '受け付けた打撃' : t.flags & FLAGS.REJ_LOCK ? '排他期間で除外した反応' : 'クロストークとして除外した反応') : '';
  const notes = [t ? `トリガー: CH${t.ch} の${trigWhy}（強さ ${t.peak}、確定まで ${(t.delayUs / 1000).toFixed(2)} ms）`
                   : 'トリガー: なし（即時記録）'];
  if (cap.broken) notes.push('記録の途中で処理が一時停止したため（設定の保存など）、波形の一部が欠けています。');
  $('waveNote').textContent = notes.join(' ');
  $('waveNote').hidden = false;
}

function showLevels(l) {
  if (diagnosis) {
    sample(diagnosis.current, l, diagnosis.prev);
    diagnosis.prev = l;
  }
  if (hasAux && $('monOn').checked) showAuxKeys(l.keys);
  // the least delayed report gives the offset; it may creep up by 0.2 ms/s (200 ppm), so a board clock that
  // runs slower than the page's does not move the hit markers away from their peaks over a long session.
  // A large forward jump (e.g. PC sleep/resume) resets the offset immediately.
  const off = performance.now() - l.tMs;
  devOffset = !Number.isFinite(devOffset) || off - devOffset > 500 ? off : Math.min(off, devOffset + 0.002);
  if (chart) chart.addLevels(l.tMs, l.level, l.sat);
  if (calib) calibFrame(l);
  $('dropped').textContent = [l.pending && `保留中 ${l.pending}`, l.dropped && `取りこぼし ${l.dropped}`,
    l.monDropped && `表示漏れ ${l.monDropped}`].filter(Boolean).join('　');
  const now = performance.now();
  const hasBase = devProto >= 2;   // older firmware does not send the baselines
  if (pt && hasBase) {
    pt.base = l.base.slice();
    if (pt.keys && pt.keys.down !== l.keys) {
      // Count one complete press from neutral. A short between neighbours must not pass as two keys.
      const keys = pt.keys;
      if (!l.keys) {
        keys.done |= keys.single;
        keys.single = 0;
      } else {
        keys.single = keys.down === 0 && !(l.keys & (l.keys - 1)) ? l.keys : 0;
      }
      keys.down = l.keys;
      pt.baseShownAt = 0;
    }
    if (!(pt.baseShownAt > now - 250)) { pt.baseShownAt = now; ptEval(); }
  }
  const markLeft = (pct) => `calc(${pct}% - ${(2 * pct / 100).toFixed(2)}px)`;   // keeps 2 px marker inside overflow:hidden
  l.level.forEach((v, c) => {
    const m = meters[c];
    if (!m) return;
    m.hold = Math.max(v, m.hold * 0.97);
    // the input reached the end of the ADC range: shown for 0.7 s (one report covers only 10 ms)
    if (l.sat >> c & 1) m.satUntil = now + 700;
    m.el.classList.toggle('clipped', m.satUntil > now);
    const tp = param('ch_threshold' + c);
    m.bar.style.width = Math.min(100, 100 * v / FULL) + '%';
    m.peak.style.left = markLeft(Math.min(100, 100 * m.hold / FULL));
    m.thr.hidden = !tp;
    if (tp) m.thr.style.left = markLeft(Math.min(100, 100 * values[tp.id] / FULL));
    m.dc.hidden = !hasBase;
    if (hasBase) {
      const b = l.base[c], dcBad = !dcOk(b);
      m.dc.textContent = `DC ${b}（${volts(b)} V）` + (dcBad ? ' 範囲外' : '');
      m.dc.classList.toggle('bad', dcBad);
    }
  });
}

// Input DC level (baseline), per board (INFO boardRev). Rev 0.3: the 1.65 V bias reads about 1812 counts (1.46 V),
// not 2048: every ADC conversion takes charge from the input through the 1 MOhm bias resistor (about 1 pF at 125 ksps
// per channel, ~8 MOhm to ground). Measured on a rev 0.3 board; 1/10 of the ADC rate gave 2008. Rev 1.0 (100 kOhm
// bias): about 2020, estimated from the same load (not measured yet). Accepted: +/- 200 counts (about 10 % of the
// bias). Outside it, a sensor or the input circuit leaks current (or is shorted).
const DC_WINDOW = { 2: [1612, 2012], 3: [1820, 2220] };
const BOARD_NAME = { 2: 'rev 0.3', 3: 'rev 1.0' };
let dcWin = DC_WINDOW[2];
const dcOk = (b) => b >= dcWin[0] && b <= dcWin[1];
const volts = (counts) => (counts * 3.3 / 4096).toFixed(2);

// ---- production test
// VBIAS: rev 0.3 (100k/100k) ~1.61 V under ADC load; rev 1.0 (10k/10k) ~1.65 V (up to ~1.685 V at 3V3 = 3.37 V).
// TP8 is an optional off-state screen with a local 100 mV tolerance, measured with J3 empty.
const PT_RANGES = { ptVbus: [4.75, 5.25], pt3v3: [3.23, 3.37], ptBias: [1.55, 1.70], ptHost: [0, 0.1] };
let pt = null;   // {uid, fw, boardRev, ch:[bool x4], base:[counts x4] | null}
function ptEval() {
  if (!pt) return;
  const res = { volt: {}, ok: true };
  for (const [id, [lo, hi]] of Object.entries(PT_RANGES)) {
    if (id === 'ptHost' && pt.boardRev !== 3) continue;
    const input = $(id);
    const v = input.valueAsNumber;
    const skipped = id === 'ptHost' && !input.value && !input.validity.badInput;
    const ok = v >= lo && v <= hi;
    res.volt[id] = Number.isFinite(v) ? v : null;
    $(id + 'R').textContent = `${lo}〜${hi} ` + (Number.isFinite(v) ? (ok ? '合格' : '不合格') : '');
    res.ok = res.ok && (skipped || ok);
  }
  $('ptCh').textContent = pt.ch.map((v, c) => `CH${c} ${v ? '✔' : '・'}`).join('  ');
  res.ok = res.ok && pt.ch.every(Boolean);
  if (pt.keys) {
    const { done, down } = pt.keys;
    res.keys = Array.from({ length: 12 }, (_, i) => !!(done & (1 << i)));
    $('ptKeys').textContent = res.keys.map((ok, i) => 'K' + (i + 1) + (down & (1 << i) ? '↓' : ok ? '✓' : '·')).join(' ');
    $('ptKeysR').textContent = res.keys.filter(Boolean).length + ' / 12';
    res.ok = res.ok && done === 0xFFF && down === 0;
  }
  const dcPass = !!pt.base && pt.base.every(dcOk);
  $('ptDc').textContent = pt.base ? pt.base.map((b, c) => `CH${c} ${volts(b)}`).join('  ') : '（モニターの値を待っています）';
  $('ptDcR').textContent = `${volts(dcWin[0])}〜${volts(dcWin[1])} V ` + (pt.base ? (dcPass ? '合格' : '不合格') : '');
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
  Object.keys(PT_RANGES).forEach((id) => { $(id).value = ''; $(id + 'R').textContent = PT_RANGES[id].join('〜'); });
  $('ptHostRow').hidden = true;
  document.querySelectorAll('.ptv').forEach((b) => { b.checked = false; });
  $('ptId').textContent = '-'; $('ptIdR').textContent = ''; $('ptDc').textContent = '-'; $('ptDcR').textContent = '';
  $('ptCh').textContent = 'CH0 ・ CH1 ・ CH2 ・ CH3';
  $('ptKeysRow').hidden = true;
  $('ptResult').textContent = '未判定'; $('ptResult').className = '';
}
async function ptStart() {
  ptReset();
  const info = await client.info();
  pt = { uid: info.uid, fw: info.fw, boardRev: info.boardRev, ch: [false, false, false, false], base: null, started: new Date().toISOString() };
  pt.chipRev = info.chipRev;
  $('ptHostRow').hidden = info.boardRev !== 3;
  if (hasAux && info.boardRev === 3) {
    pt.keys = { down: null, single: 0, done: 0 };
    $('ptKeysRow').hidden = false;
  }
  $('ptId').textContent = `${info.uid} / ${info.fw} (${BOARD_NAME[info.boardRev] || 'rev?'})` +
    (info.chipRev == null ? '' : ` / RP2354A CHIP_ID.REVISION = ${info.chipRev}`);
  $('ptIdR').textContent = info.resetByWatchdog ? 'ウォッチドッグ再起動あり（要確認）' : '';
  await client.monitor(true);
  setMonitorChecked(true);
  ptEval();
  status(pt.keys ? '各 CH を叩き、本体キーを 1 つずつ押して離してください' : '電圧を入力し、各 CH を 1 回ずつ叩いてください');
}
function ptSave() {
  const r = ptEval();
  if (!pt || !r) { status('先に「検査を始める」を押してください', true); return; }
  const rec = { format: 'ktaiko-production-test', version: 1, uid: pt.uid, fw: pt.fw, boardRev: pt.boardRev, started: pt.started,
    finished: new Date().toISOString(), voltages: r.volt, channels: pt.ch, baseline_counts: pt.base, visual: r.visual, pass: r.ok };
  if (pt.chipRev != null) rec.chipRev = pt.chipRev;
  if (pt.keys) { rec.keys = r.keys; rec.keysDown = pt.keys.down; }
  downloadBlob(new Blob([JSON.stringify(rec, null, 1)], { type: 'application/json' }), `ktaiko-test-${pt.uid}.json`);
  status(r.ok ? '合格として記録しました' : '不合格 / 未完了として記録しました', !r.ok);
}

const counts = [0, 0, 0, 0];
let sent = 0, queued = 0, discarded = 0;
function clearLog() {
  $('hitLog').replaceChildren();
  counts.fill(0);
  sent = queued = discarded = 0;
  $('hitCounts').textContent = $('outputCounts').textContent = $('dropped').textContent = '';
}
function logHit(h) {
  if (diagnosis) diagnosis.current.hits.push(h);
  if (playRunning && !playDemo) play.hit(h, FLAGS, OUTPUT);
  // on the chart at the first threshold crossing, in the board's clock (the HIT time is the detector's own clock)
  const result = h.output;
  const submitted = result === OUTPUT.DIRECT || result === OUTPUT.QUEUED;
  const dropped = result === OUTPUT.HELD || result === OUTPUT.FULL || result === OUTPUT.OFFLINE;
  if (chart && Number.isFinite(devOffset))
    chart.addHit(performance.now() - devOffset - (h.delayUs + h.ageUs) / 1000, h.ch, h.role, h.peak, h.flags, result, h.key, h.waitUs);
  if (pt && (h.flags & FLAGS.ACCEPTED)) { pt.ch[h.ch] = true; ptEval(); }
  const ok = h.flags & FLAGS.ACCEPTED;
  if (ok) counts[h.ch]++;
  let why = hitReasonJa(h.flags);
  if (submitted) {
    sent++;
    if (result === OUTPUT.QUEUED) queued++;
    why = `${result === OUTPUT.QUEUED ? '保留後に' : ''}${keyName(h.key)} 出力　待ち ${(h.waitUs / 1000).toFixed(2)} ms`;
  } else if (dropped) {
    discarded++;
    why = result === OUTPUT.HELD ? '押下中のため破棄' : result === OUTPUT.FULL ? '保留上限で破棄' : 'USB 停止中';
  }
  const li = document.createElement('li');
  li.className = dropped ? 'bad' : ok ? 'ok' : 'rej';
  li.textContent = `${(h.tUs / 1000).toFixed(1)} ms  CH${h.ch} ${ROLES[h.role]}  強さ ${h.peak}  判定 ${(h.delayUs / 1000).toFixed(2)} ms  ${why}`;
  const log = $('hitLog');
  log.insertBefore(li, log.firstChild);
  while (log.children.length > 200) log.removeChild(log.lastChild);
  $('hitCounts').textContent = '判定受付　' + counts.map((n, c) => `CH${c}=${n}`).join('  ');
  if (sent || discarded) $('outputCounts').textContent = `キー出力 ${sent}（うち保留 ${queued}）　破棄 ${discarded}`;
}

const NO_MONITOR_DATA = 'モニターのデータが届きませんでした。本体をつなぎ直し、「接続」からやり直してください';

// ---- auto-calibration wizard in a dialog (web/settings/calib.js does the maths)
// Steps: noise (drum untouched) -> each zone hit softly (the softest hit that should count: thresholds) ->
// each zone hit normally (zones, gains, crosstalk ratios) -> each face hit near its rim (that side's face->rim
// ratio) -> both faces together -> result, applied only when the user says so.
const { detectHits, compute, frameMax, XT_KEYS, PAIR_FRAMES } = window.KTaikoCalib;
const CALIB_HITS = { weak: 5, normal: 8, edge: 5, pair: 5 };
const CALIB_STEP = { noise: 0, weak: 1, normal: 2, edge: 3, pair: 4, result: 5 };
const EDGE_ZONES = [1, 2];   // left face, right face
const perSideBoard = () => !!param('face_to_rim_l_pct');   // firmware 1.1.0 and later
// face <-> rim time lock on (firmware 1.2.0): calibration keeps the same-side ratios low and skips the near-rim step
const lockOn = () => { const p = param('face_rim_lock_ms'); return !!p && values[p.id] > 0; };
let calib = null;        // the running measurement; replaced or cleared to stop it
let calibRows = null;    // proposal shown in the result: [label, now, proposed, param name, value]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const demoFocus = (z, weak) => { if (transportRef && transportRef.setFocus) transportRef.setFocus(z, weak); };

// view: intro | noise | weak | normal | edge | pair | result | stopped (message + retry) | fail (message only)
function calibView(view, msg) {
  const k = view in CALIB_STEP ? CALIB_STEP[view] : -1;
  [...$('calibSteps').children].forEach((li, i) => { li.classList.toggle('now', i === k); li.classList.toggle('done', i < k); });
  $('calibStepEdge').hidden = $('calibIntroEdge').hidden = lockOn();
  const running = view === 'noise' || Object.hasOwn(CALIB_HITS, view);
  $('calibIntro').hidden = view !== 'intro';
  $('btnCalibGo').hidden = view !== 'intro';
  $('btnCalibNext').hidden = !Object.hasOwn(CALIB_HITS, view);
  $('btnCalibNext').textContent = view === 'pair' ? '両面打ちをスキップ' : 'この部位をスキップして次へ';
  $('btnCalibStop').hidden = !running;
  $('btnCalibApply').hidden = view !== 'result';
  $('btnCalibPair').hidden = view !== 'result';
  if (view !== 'result') $('btnCalibPair').onclick = null;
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
  f.tMs = l.tMs;
  if (calib.quiet < 3) {
    calib.quiet = frameMax(f, calib.weight) < calib.thr ? calib.quiet + 1 : 0;
    return;
  }
  calib.frames.push(f);
  calibProgress();
}
function calibProgress() {
  if (!calib || !(calib.phase in CALIB_HITS)) return;
  const pair = calib.phase === 'pair';
  const need = CALIB_HITS[calib.phase], hits = detectHits(calib.frames, calib.thr, 15, calib.weight, pair), n = Math.min(hits.length, need);
  const edge = calib.phase === 'edge';
  const stepMsg = pair ? `左右の面を同時に、1秒間隔で ${need} 回叩いてください`
    : edge ? `${ROLES[calib.zone]}のふちに近いところを、普段の強さで ${need} 回叩いてください`
    : `${ROLES[calib.zone]}を、` + (calib.phase === 'weak' ? 'ゲームで反応してほしい一番弱い強さで' : '普段の強さで') + ` ${need} 回叩いてください`;
  if ($('calibStep').textContent !== stepMsg) $('calibStep').textContent = stepMsg;
  const where = pair ? '両面打ち' : edge ? `面 ${EDGE_ZONES.indexOf(calib.zone) + 1} / 2` : `部位 ${calib.zone + 1} / 4`;
  const txt = `${n} / ${need}　${where}` + (hits.length ? `　直前の打撃の強さ ${Math.max(...hits[hits.length - 1])}` : '');
  if (calib.lastTxt !== txt) {
    calib.lastTxt = txt;
    const dots = document.createElement('span'); dots.className = 'dots ' + (!pair && ROLE_KEYS[calib.zone].endsWith('rim') ? 'rim' : 'face'); dots.textContent = '●'.repeat(n) + '○'.repeat(need - n);
    $('calibCount').replaceChildren(dots, txt);
  }
  // Finish only after the last sample's entire window has arrived.
  if (hits.length >= need && calib.until === undefined) calib.until = calib.frames.length + (pair ? PAIR_FRAMES : 3) - 1;
  if (calib.until !== undefined && calib.frames.length >= calib.until && calib.done) calib.done();
}
function calibAbort(msg) {
  if (calib && calib.skip) { const s = calib.skip; calib = null; s(); } else calib = null;
  demoFocus(null);
  calibView('stopped', msg);
}
const calibParams = () => [0, 1, 2, 3].flatMap((c) => ['ch_role' + c, 'ch_gain' + c, 'ch_threshold' + c]).concat(XT_KEYS(perSideBoard()));
function calibWaitStep(run) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const finish = (complete, timedOut = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (timedOut && calib === run) status(run.phase === 'pair' ? '両面打ちをスキップしました' : '60 秒経過したため次の部位へ進みました', true);
      resolve(complete);
    };
    run.done = () => finish(true);
    run.skip = () => finish(false);
    calibProgress();
    timer = setTimeout(() => finish(false, true), 60000);
  });
}
async function calibRun() {
  if (!client || calib) return;
  if (!calibParams().every(param)) { calibView('fail', 'このファームウェアでは自動調整を使えません。ファームウェアを更新してください'); return; }
  // weights: levels are compared as if every channel had gain 100, so different gains already set on the
  // board do not make soft hits on a low-gain channel go uncounted
  const gain = [0, 1, 2, 3].map((c) => values[byName['ch_gain' + c]]), weight = gain.map((g) => 100 / g);
  const run = calib = { phase: 'noise', frames: [], weak: [], normal: [], edge: [[], []], quiet: 3, weight };
  calibView('noise', '太鼓に触れないでください');
  await client.monitor(true);   // also when the box is ticked: the board may have restarted meanwhile
  if (calib !== run) return;
  setMonitorChecked(true);
  demoFocus('quiet');
  for (let s = 5; s > 0 && calib === run; s--) { $('calibStep').textContent = `太鼓に触れないでください。ノイズを測っています…あと ${s} 秒`; await sleep(1000); }
  if (calib !== run) return;
  if (!run.frames.length) { calibAbort(NO_MONITOR_DATA); return; }
  const noise = [0, 1, 2, 3].map((c) => Math.max(0, ...run.frames.map((f) => f[c])));
  // Compare noise in gain-100 units so low current gain cannot hide a loud disturbance and deadlock detection.
  const loudRaw = Math.max(...noise.map((v, c) => v * weight[c]));
  if (loudRaw > 800) {   // somebody touched the drum while the noise was measured
    calibAbort(`ノイズが大きすぎます（感度 100% 換算で最大 ${Math.round(loudRaw)}）。太鼓に触れずに、もう一度やり直してください`);
    return;
  }
  // a hit is counted when the loudest channel reaches this (soft hits: just above the noise); gain-100 units
  const thr = { weak: Math.max(15, 2 * loudRaw), normal: Math.max(40, 3 * loudRaw) };
  for (const phase of ['weak', 'normal']) {
    calibView(phase);
    for (let z = 0; z < 4 && calib === run; z++) {
      Object.assign(run, { phase, zone: z, thr: thr[phase], frames: [], quiet: 0, until: undefined, lastTxt: '' });
      demoFocus(z, phase === 'weak');
      await calibWaitStep(run);
      if (calib !== run) return;   // stopped, or the connection ended
      run[phase][z] = detectHits(run.frames, thr[phase], 15, weight).slice(0, CALIB_HITS[phase]);
    }
  }
  // each face near its rim: the rim sensor's share sets that side's face->rim ratio (not needed with the lock)
  if (!lockOn()) calibView('edge');
  for (let side = 0; side < 2 && calib === run && !lockOn(); side++) {
    const z = EDGE_ZONES[side];
    Object.assign(run, { phase: 'edge', zone: z, thr: thr.normal, frames: [], quiet: 0, until: undefined, lastTxt: '' });
    demoFocus(z, false);
    await calibWaitStep(run);
    if (calib !== run) return;
    run.edge[side] = detectHits(run.frames, thr.normal, 15, weight).slice(0, CALIB_HITS.edge);
  }
  const cur = { gain, defThreshold: [0, 1, 2, 3].map((c) => infos[byName['ch_threshold' + c]].def),
    dynTauMs: values[byName.dyn_tau_ms], crossMaskPct: values[byName.cross_mask_pct] };
  // Report bad wiring or insufficient single hits before asking for the optional paired hits.
  const single = compute(noise, run.weak, run.normal, cur, run.edge, perSideBoard(), lockOn());
  if (!single.ok) {
    demoFocus(null);
    calib = null;
    showCalib(single);
    return;
  }
  return calibPair({ single, noise, cur, weak: run.weak, normal: run.normal, edge: run.edge, weight, thr: thr.normal });
}

// Retain only the single-hit samples for a retry, never the previous pair frames.
async function calibPair(data) {
  calibRows = null;
  const run = calib = { phase: 'pair', frames: [], quiet: 0, weight: data.weight, thr: data.thr };
  calibView('pair');
  demoFocus('pair', false);
  const complete = await calibWaitStep(run);
  if (calib !== run) return;
  demoFocus(null);
  calib = null;
  const pairs = complete ? detectHits(run.frames, run.thr, 15, run.weight, true).slice(0, CALIB_HITS.pair) : [];
  showCalib(complete ? compute(data.noise, data.weak, data.normal, data.cur, data.edge, perSideBoard(), lockOn(), pairs) : data.single);
  $('btnCalibPair').onclick = () => {
    if (client && !calib && !busyOp) calibPair(data).catch(calibError);
  };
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
  calibView('result', '提案内容を確認し、問題なければ「提案を適用する」を押してください');
  const pairSummary = m.paired ? [`両面打ち　有効 ${m.paired.used} / ${m.paired.total} 組`,
    ...m.paired.changes.map(({ key, before, after }) => `${labelOf(key)}　単打のみ ${before}% → 補正後 ${after}%`)] : [];
  if (m.paired && m.paired.clipped) pairSummary.push(`飽和した ${m.paired.clipped} 組を除外しました。再測定は少し弱めに叩いてください。`);
  const measNote = para('note', [`測定結果（CH0〜CH3、調整後の感度換算）: ノイズ最大 ${(m.noiseNew || m.noise).join(' / ')}、弱打の最小値 ${m.weakMin.map(fmt).join(' / ')}、` +
    'クロストーク最大値 ' + xt.map((n) => `${labelOf(n).replace('のクロストーク', '')} ${Math.round(m.leak[n] * 100)}%`).join('・')]);
  if (isSimple()) {
    const changed = rows.filter(([, a, b]) => String(a) !== String(b)).length;
    const summary = para('calib-summary', [changed ? `${changed} 項目を変更する提案を作成しました。` : '現在の設定から変更はありません。']);
    const details = document.createElement('details');
    details.className = 'calib-details';
    const sum = document.createElement('summary');
    sum.textContent = '詳細を見る';
    details.append(sum, ...(pairSummary.length ? [para('calib-pairs', pairSummary)] : []), measNote, table);
    out.replaceChildren(
      summary,
      ...(m.paired && m.paired.clipped ? [para('note', [`飽和した ${m.paired.clipped} 組を除外しました。再測定は少し弱めに叩いてください。`])] : []),
      ...(r.notes.length ? [para('note', r.notes)] : []),
      details);
  } else {
    out.replaceChildren(
      ...(pairSummary.length ? [para('calib-pairs', pairSummary)] : []),
      measNote,
      table,
      ...(r.notes.length ? [para('note', r.notes)] : []));
  }
}
function calibError(e) { calib = null; demoFocus(null); calibView('stopped', formatError(e)); }
function calibStart() { calibRun().catch(calibError); }
async function calibApply() {
  const rows = calibRows;
  if (!rows || !client || busyOp) return;
  busyOp = true;
  const buttons = ['btnCalibApply', 'btnCalibPair', 'btnCalibRetry', 'btnCalibClose'];
  buttons.forEach((id) => { $(id).disabled = true; });
  try {
    for (const [, , , name, v] of rows) await setValue(byName[name], v);
    build();
    calibRows = null;
    $('calibDlg').close();
    status('提案を適用しました（未保存）。叩いて確かめてから「保存」を押してください');
  } catch (e) {
    // Some gains may already have changed, so the old samples cannot be reused.
    $('btnCalibPair').hidden = true;
    $('calibStep').textContent = formatError(e);
  } finally {
    busyOp = false;
    setUnsaved(unsaved);
    buttons.forEach((id) => { $(id).disabled = false; });
  }
}

function settingsParams(current) {
  return Object.fromEntries(infos.filter(p => !isReserved(p)).map(p => [p.name, current[p.id]]));
}
function downloadSettings(params) {
  downloadBlob(new Blob([JSON.stringify({ format: 'ktaiko-settings', version: 1, saved: new Date().toISOString(), params }, null, 1)],
    { type: 'application/json' }), 'ktaiko-settings.json');
}
function exportSettings() {
  downloadSettings(settingsParams(values));
  status('設定のダウンロードを開始しました');
}

// Send {name: value} to the board (settings file, preset). The mode is never changed; settings named by another
// firmware version are translated (presets.js adaptNames); names this firmware does not have and values out of its
// range are skipped and listed. Transport errors / timeouts abort immediately instead of hanging or saving half-applied data.
async function applyParams(params) {
  const skipped = [];
  let n = 0;
  const adapted = window.KTaikoPresets.adaptNames(params, (name) => Object.hasOwn(byName, name));
  for (const [name, v] of Object.entries(adapted.params)) {
    if (name === 'mode' || /^reserved\d+$/.test(name)) continue;
    const id = Object.hasOwn(byName, name) ? byName[name] : undefined;   // not "constructor" and the like
    if (id === undefined) { skipped.push(name); continue; }
    const p = infos[id];
    if (isReserved(p)) continue;
    if (!Number.isInteger(v) || v < p.min || v > p.max) { skipped.push(`${name}=${v}`); continue; }
    try { await setValue(id, v); n++; }
    catch (e) {
      if (e && e.status === 2) skipped.push(`${name}=${v}`);   // ST_BAD_ARG (e.g. invalid Switch button code)
      else throw e;
    }
  }
  return { n, skipped };
}
const skippedNote = (skipped) => (skipped.length ? `。読み込めなかった項目: ${skipped.join(', ')}` : '');

async function importSettings(file) {
  if (busyOp) return;
  let data;
  try { data = JSON.parse(await file.text()); } catch (e) { status('JSON ファイルとして読み込めませんでした', true); return; }
  if (!data || data.format !== 'ktaiko-settings' || !data.params || typeof data.params !== 'object' || Array.isArray(data.params)) {
    status('KTaiko の設定ファイルではありません', true); return;
  }
  await runBulk(async () => {
    const { n, skipped } = await applyParams(data.params);
    build();
    status(`${n} 項目を読み込みました（未保存、モードは変更しません）` + skippedNote(skipped), skipped.length > 0);
  });
}

// ---- presets: named sets of every setting but the mode, kept in this browser (web/settings/presets.js)
const Presets = window.KTaikoPresets;
let presetStore = null;   // localStorage, or null where the browser does not allow it
try { presetStore = window.localStorage; presetStore.getItem(Presets.KEY); } catch (e) { presetStore = null; }
let presets = presetStore ? Presets.load(presetStore) : [];

function renderPresets() {
  const ul = $('presetList');
  const available = infos.filter((p) => !isReserved(p));
  ul.replaceChildren(...presets.map((p) => {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'preset-name';
    name.textContent = p.name;   // typed by the user: text, never markup
    li.appendChild(name);
    if (Presets.matches(p, available, values)) {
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
  if (!storePresets(Presets.upsert(presets, name, Presets.paramsFrom(infos.filter((p) => !isReserved(p)), values)))) return;
  $('presetName').value = '';
  status(`今の設定をプリセット「${name}」として保存しました`);
}

const BULK_BTNS = ['btnSave', 'btnSaveReboot', 'btnDefaults', 'btnImport', 'btnBoot', 'btnFwNew', 'retryRestore', 'discardRestore'];
async function runBulk(fn, okMsg) {
  if (busyOp) return;
  busyOp = true;
  $('main').inert = true;
  $('btnUndo').disabled = true;
  BULK_BTNS.forEach((id) => { $(id).disabled = true; });
  try {
    await fn();
    if (okMsg) status(okMsg);
  } catch (e) {
    status(formatError(e), true);
  } finally {
    busyOp = false;
    $('main').inert = false;
    setUnsaved(unsaved);
    BULK_BTNS.forEach((id) => { $(id).disabled = false; });
  }
}

// one click: the preset's values are sent and saved on the board (a preset is a finished set, nothing to try first)
async function switchPreset(name) {
  const p = Presets.find(presets, name);
  if (!p || !client || busyOp) return;
  if (unsaved && !confirm(`保存していない変更は失われます。プリセット「${name}」に切り替えますか？`)) return;
  await runBulk(async () => {
    try {
      // Discard an unsaved mode toggle before saving the preset so it cannot accidentally persist Switch mode.
      const modeId = byName.mode;
      if (modeId !== undefined && values[modeId] !== runningMode) await setValue(modeId, runningMode);
      const { skipped } = await applyParams(p.params);
      build();
      await saveSettings();
      status(`プリセット「${name}」に切り替えて保存しました` + skippedNote(skipped), skipped.length > 0);
    } catch (e) {
      build();
      throw e;
    }
  });
}

function deletePreset(name) {
  if (!confirm(`プリセット「${name}」を削除しますか？`)) return;
  if (storePresets(Presets.remove(presets, name))) status(`プリセット「${name}」を削除しました`);
}

// ---- leaving USB on purpose (BOOTLOADER / REBOOT)
// The board answers and then leaves USB. The answer can also be lost when the board goes first, so the
// disconnect event counts as success too; either way the page shows what happened instead of 「切断されました」.
let leaving = null;    // {kind: 'boot' | 'direct' | 'reboot', gone}
let inUpdate = false;  // the update guide belongs to the current state (the board went into update mode)

function showLeft(kind) {
  stopSession();
  $('main').hidden = true;
  $('demoBanner').hidden = true;
  if (kind === 'boot' || kind === 'direct') {
    inUpdate = true;
    $('direct').hidden = kind !== 'direct';
    $('manualUpdate').open = kind === 'boot';
    $('flashGuide').hidden = $('flash').hidden = false;
    $('flashState').textContent = '';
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
  runBulk(() => leaveUsb('boot', () => client.bootloader()), 'ファームウェア更新モードに入りました');
}

// Link to the newest released firmware file. Its version comes from demo_params.js, which the test run
// regenerates from the firmware sources (firmware/tests/gen_demo_params.js).
function setFirmwareLink() {
  const fw = window.KTAIKO_DEMO && window.KTAIKO_DEMO.fw;
  if (!fw) return;
  $('fwLink').href = `firmware/ktaiko-${fw}.uf2`;
  $('fwLink').download = 'ktaiko-' + fw + '.uf2';
  $('fwName').textContent = `ktaiko-${fw}.uf2`;
}

window.addEventListener('load', () => {
  // developer features: the demo button with ?dev or ?demo, the production test and the CSV export (test
  // procedure) only with ?dev
  const q = new URLSearchParams(location.search);
  if (q.has('dev') || q.has('demo')) $('btnDemo').hidden = false;
  if (q.has('dev')) ['ptestSection', 'chartCsv', 'waveCsv'].forEach((id) => { $(id).hidden = false; });
  applyUiMode(Simple.loadUiMode(presetStore, location.search), false);
  document.querySelectorAll('input[name=uiMode]').forEach((r) => { r.onchange = () => applyUiMode(r.value, true); });
  $('btnDemo').onclick = startDemo;
  initChart();
  initWave();
  setFirmwareLink();
  if (q.has('demo')) startDemo();
  if (!LINK.api()) { $('nolink').hidden = false; $('btnConnect').disabled = true; }
  else $('btnConnect').onclick = connect;
  $('btnUndo').onclick = () => runBulk(undoChanges, '変更を取り消しました');
  $('btnSave').onclick = () => runBulk(saveSettings, '保存しました');
  $('btnSaveReboot').onclick = () => runBulk(async () => { await saveSettings(); await leaveUsb('reboot', () => client.reboot()); }, '保存して再起動しました');
  $('btnDefaults').onclick = () => {
    if (!confirm('モード以外の設定を既定値に戻します（未保存）。続けますか？')) return;
    runBulk(async () => {
      const owner = client;
      uncertain = true;
      setUnsaved(true);
      await owner.defaults();
      const current = await owner.getAll(infos.length);
      if (client !== owner) throw new Error('接続が変わりました');
      values = current;
      uncertain = false;
      setUnsaved(!sameSettings(values, savedValues));
      build();
    }, '既定値に戻しました（未保存）');
  };
  // leaving the page with changes that are not saved: the browser asks first (not in the demo)
  window.addEventListener('beforeunload', (e) => { if (pendingUpdate || (unsaved && client && $('demoBanner').hidden)) { e.preventDefault(); e.returnValue = ''; } });
  $('flash').onclick = writeUpdate;
  // the guide can be closed and opened again until the board is connected again
  $('bootClose').onclick = () => { $('bootPanel').hidden = true; $('btnBootGuide').hidden = !inUpdate; };
  $('btnBootGuide').onclick = () => { $('bootPanel').hidden = false; $('btnBootGuide').hidden = true; };
  const toggleMonitor = async (e) => {
    const want = e.target.checked;
    setMonitorChecked(want);
    try {
      await client.monitor(want);
      if (!want) { showAuxKeys(0); $('dropped').textContent = ''; }
      status(want ? 'モニター表示中' : 'モニター停止');
    }
    catch (err) { setMonitorChecked(!want); status(formatError(err), true); }
  };
  $('monOn').onchange = toggleMonitor;
  $('monOnSimple').onchange = toggleMonitor;
  $('btnExport').onclick = exportSettings;
  initPlay();
  initDiagnosis();
  $('btnCalib').onclick = calibOpen;
  $('btnCalibGo').onclick = calibStart;
  $('btnCalibRetry').onclick = calibStart;
  $('btnCalibNext').onclick = () => { if (calib && calib.skip) calib.skip(); };
  $('btnCalibStop').onclick = () => calibAbort('中止しました');
  $('btnCalibApply').onclick = calibApply;
  $('btnCalibClose').onclick = () => $('calibDlg').close();
  // Esc or 閉じる while measuring stops the measurement
  $('calibDlg').addEventListener('close', () => {
    $('btnCalibPair').onclick = null;
    if (calib) { calibAbort(''); status('自動調整を中止しました'); }
  });
  $('btnImport').onclick = () => $('importFile').click();
  $('importFile').onchange = (e) => {
    if (e.target.files[0]) importSettings(e.target.files[0]).catch((err) => status(formatError(err), true));
    e.target.value = '';
  };
  $('btnPresetSave').onclick = savePreset;
  // Enter saves, but not the Enter that confirms a Japanese input conversion
  $('presetName').onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) savePreset(); };
  if (!presetStore) { $('presetNoStore').hidden = false; $('presetName').disabled = true; $('btnPresetSave').disabled = true; }
  $('btnPtStart').onclick = () => ptStart().catch((e) => status(formatError(e), true));
  $('btnPtSave').onclick = ptSave;
  Object.keys(PT_RANGES).forEach((id) => { $(id).oninput = ptEval; });
  document.querySelectorAll('.ptv').forEach((b) => { b.onchange = ptEval; });
  $('btnClearLog').onclick = clearLog;
  $('status').onclick = () => { $('status').hidden = true; };
  $('status').onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') { e.preventDefault(); $('status').hidden = true; } };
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
      if (pendingUpdate?.writing || !LINK.isBoard(e.device) || !$('main').hidden) return;
      if (inUpdate) { $('bootState').hidden = true; $('bootBack').hidden = false; }
      $('devinfo').textContent = '本体が見つかりました。接続しています…';
      autoConnect(e.device);
    });
    // a board allowed on an earlier visit is already plugged in
    if (!q.has('demo')) LINK.api().getDevices().then((ds) => { const d = ds.find(LINK.isBoard); if (d) autoConnect(d); }).catch(() => {});
  }
});
