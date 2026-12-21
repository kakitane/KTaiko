// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

'use strict';

function validBoardId(uid) { return /^[0-9a-f]{16}$/.test(uid) && !/^(0{16}|f{16})$/.test(uid); }

const Updater = (() => {
  const BASE = 0x10000000, SECTOR = 4096, LIMIT = 2 * 1024 * 1024 - 8192;
  const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  function check(ok, message = 'UF2 の形式が正しくありません') {
    if (!ok) throw new Error(message);
  }

  async function verify(bytes, checksum, version) {
    const name = 'ktaiko-' + version + '.uf2';
    const [hash, file] = checksum.trim().split(/\s+\*?/);
    check(file === name && hash === hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))),
      'ファームウェアの SHA256 が一致しません');
    const count = bytes.length / 512 - 1;
    check(Number.isInteger(count) && count > 0 && count * 256 <= LIMIT);
    const image = new Uint8Array(count * 256);
    for (let i = -1; i < count; i++) {
      const offset = (i + 1) * 512;
      const block = new DataView(bytes.buffer, bytes.byteOffset + offset, 512);
      const word = n => block.getUint32(n * 4, true);
      check(word(0) === 0x0a324655 && word(1) === 0x9e5d5157 && word(4) === 256 && word(127) === 0x0ab16f30);
      if (i < 0) {
        // picotool's RP2350 workaround belongs to another family. Never program its address.
        check(word(2) === 0xa000 && word(3) === 0x10ffff00 && word(5) === 0 && word(6) === 2 &&
          word(7) === 0xe48bff57 && word(72) === 0x9957e304);
        continue;
      }
      check(word(2) === 0x2000 && word(3) === BASE + 256 * i && word(5) === i &&
        word(6) === count && word(7) === 0xe48bff59);
      image.set(bytes.subarray(offset + 32, offset + 288), i * 256);
    }
    return image;
  }

  async function load(version) {
    const path = 'firmware/ktaiko-' + version + '.uf2';
    const get = async url => {
      const res = await fetch(url, { cache: 'no-store', mode: 'same-origin', redirect: 'error' });
      check(res.ok, 'ファームウェアを取得できませんでした');
      return res;
    };
    const [data, hash] = await Promise.all([get(path), get(path + '.sha256')]);
    return verify(new Uint8Array(await data.arrayBuffer()), await hash.text(), version);
  }

  async function transfer(promise) {
    let timer;
    try {
      const r = await Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('USB 応答待ち時間を超えました')), 5000);
      })]);
      check(r.status === 'ok', 'USB 転送に失敗しました');
      return r;
    } finally { clearTimeout(timer); }
  }

  // SDK boot/picoboot.h. IN commands end with a host ACK, OUT with a device ACK.
  async function connection(dev, intf) {
    const endpoints = intf.alternate.endpoints;
    const endpoint = dir => endpoints.find(e => e.type === 'bulk' && e.direction === dir).endpointNumber;
    const input = endpoint('in'), output = endpoint('out');
    // Failed ROM commands halt both bulk endpoints. Reset only the PICOBOOT interface.
    await dev.clearHalt('in', input);
    await dev.clearHalt('out', output);
    await transfer(dev.controlTransferOut({
      requestType: 'vendor', recipient: 'interface', request: 0x41, value: 0, index: intf.interfaceNumber
    }));
    const send = async b => check((await transfer(dev.transferOut(output, b))).bytesWritten === b.length, 'USB 送信が中断されました');
    let token = 0;
    return async (id, args = [], length = 0, payload) => {
      const b = new Uint8Array(32), v = new DataView(b.buffer);
      v.setUint32(0, 0x431fd10b, true);
      v.setUint32(4, ++token, true);
      b[8] = id;
      b[9] = id === 1 ? 1 : args.length * 4;
      v.setUint32(12, length, true);
      args.forEach((a, i) => v.setUint32(16 + i * 4, a, true));
      await send(b);
      if (id & 0x80) {
        const { data } = await transfer(dev.transferIn(input, length));
        check(data.byteLength === length, 'USB 受信が中断されました');
        await send(new Uint8Array(1));
        return new Uint8Array(data.buffer, data.byteOffset, length);
      }
      if (payload) await send(payload);
      const ack = await transfer(dev.transferIn(input, 1));
      check(ack.data.byteLength === 0, 'PICOBOOT の応答が不正です');
    };
  }

  const target = { vendorId: 0x2e8a, productId: 0x000f };
  async function flash(dev, uid, image, progress) {
    const size = Math.ceil(image.length / SECTOR) * SECTOR;
    check(size > 0 && size <= LIMIT && image.length % 256 === 0);
    check(dev.vendorId === target.vendorId && dev.productId === target.productId, 'RP2350 を選択してください');
    let stage = 'USB 接続';
    try {
      await dev.open();
      if (!dev.configuration) await dev.selectConfiguration(1);
      const intf = dev.configuration.interfaces.find(i => i.alternate.interfaceClass === 255 &&
        i.alternate.endpoints.filter(e => e.type === 'bulk').length === 2);
      check(intf, 'PICOBOOT が見つかりません');
      await dev.claimInterface(intf.interfaceNumber);
      stage = 'PICOBOOT 初期化';
      const cmd = await connection(dev, intf);
      stage = '本体 ID 確認';
      // RP2350 nsboot prepends the ROM return count to get_sys_info's four words:
      // count, included flags, package, chip ID low, chip ID high. Match picotool's buffer.
      const info = await cmd(0x8b, [1, 1, 0, 0], 256);
      const view = new DataView(info.buffer, info.byteOffset, info.byteLength);
      check(view.getUint32(0, true) === 4 && view.getUint32(4, true) === 1, 'チップ情報が不正です');
      check(validBoardId(uid) &&
        hex(info.slice(12, 20).reverse()) === uid, '本体の ID が一致しません');
      stage = '排他制御';
      await cmd(1, [1]);
      stage = '書き込み準備';
      await cmd(6); // exit XIP
      stage = 'フラッシュ消去';
      // Invalidate the vector table first and restore it last.
      await cmd(3, [BASE, SECTOR]);
      for (let pos = size - SECTOR; pos >= 0; pos -= SECTOR) {
        const data = image.subarray(pos, pos + SECTOR);
        const range = [BASE + pos, data.length];
        stage = 'フラッシュ消去';
        if (pos) await cmd(3, [BASE + pos, SECTOR]);
        stage = '書き込み';
        await cmd(5, range, data.length, data);
        stage = '読み戻し';
        const read = await cmd(0x84, range, data.length);
        check(read.every((n, i) => n === data[i]), '読み戻した内容が一致しません');
        progress(Math.round(100 * (size - pos) / size));
      }
      stage = '再起動';
      await cmd(0x0a, [0, 500, 0, 0]);
    } catch (e) {
      const reason = e.name === 'NetworkError' ? 'USB 通信に失敗しました' : e.message;
      throw new Error(`${stage}でエラー（${reason}）`, { cause: e });
    } finally { await dev.close().catch(() => {}); }
  }
  return { verify, load, flash, target };
})();
if (typeof module !== 'undefined') module.exports = Updater;

// Only keep the snapshot for this page's update. Do not replay old settings on a later visit.
let pendingUpdate = null;
function updateConnected(info, demo) {
  const button = $('btnUpdate'), version = window.KTAIKO_DEMO.fw;
  const available = !demo && fwOlder(info.fw, version);
  button.hidden = !available || !navigator.usb;
  button.disabled = !available;
  button.onclick = available && !button.hidden ? () => prepareUpdate(info, version, true) : null;
  $('btnBoot').onclick = available ? () => prepareUpdate(info, version, false) : enterBootloader;
  $('btnFwNew').onclick = available ? (button.onclick || $('btnBoot').onclick) : null;
  if (pendingUpdate && !demo) return finishUpdate(info, pendingUpdate);
}

function clearRestoreWarning() {
  $('restoreWarning').hidden = true;
  $('retryRestore').onclick = $('discardRestore').onclick = null;
}

function finishUpdate(info, job) {
  $('direct').hidden = true;
  if (info.uid !== job.uid || info.boardRev !== job.board) {
    status('更新対象と異なる本体です。元の本体に再接続してください', true);
    return;
  }
  if (info.fw !== job.version || info.protoVersion > PROTO_VERSION) {
    pendingUpdate = null;
    status('更新後のバージョンが一致しないため、設定は変更していません', true);
    return;
  }
  job.image = null;
  const owner = client;
  const active = () => client === owner && pendingUpdate === job;
  const restore = () => runBulk(async () => {
    if (!active()) return;
    $('restoreWarning').hidden = true;
    status('更新後の設定を確認中…');
    job.retry = true;
    try {
      const target = updateTarget(values, infos.filter(p => !isReserved(p)), job.params, Presets.adaptNames);
      const changed = await saveUpdateSettings(owner, values, target, job, active);
      if (!active()) return;
      pendingUpdate = null;
      clearRestoreWarning();
      if (changed) {
        values = target;
        snapshot(values);
        build();
        showDeviceInfo(info, false, false);
      }
      status(changed ? '更新前の設定を復元して保存しました' : `FW ${info.fw} と設定の一致を確認しました`);
    } catch (e) {
      if (!active()) return;
      if (job.needsSave) {
        uncertain = true;
        setUnsaved(true);
        try {
          const current = await owner.getAll(infos.length);
          if (!active()) return;
          values = current;
          build();
        } catch { /* keep the snapshot and offer a retry after reconnecting */ }
      }
      if (!active()) return;
      status('');
      $('restoreError').textContent = '設定を復元できませんでした。' + formatError(e);
      $('restoreWarning').hidden = false;
    }
  });
  $('retryRestore').onclick = () => {
    if (unsaved && !confirm('現在の変更を破棄して更新前の設定に戻しますか？')) return;
    restore();
  };
  $('discardRestore').onclick = () => {
    if (!active() || !confirm('更新前の設定の一時保存を破棄しますか？')) return;
    pendingUpdate = null;
    clearRestoreWarning();
  };
  if (!job.retry) return restore();
  $('restoreError').textContent = '更新前の設定がこのタブに残っています。';
  $('restoreWarning').hidden = false;
}

async function prepareUpdate(info, version, direct) {
  if (busyOp) return;
  if (pendingUpdate) return status('先に更新対象の本体に再接続してください', true);
  if (unsaved) return status('変更を保存するか取り消してください', true);
  if (!validBoardId(info.uid)) return status('本体の ID を確認できません', true);
  keyCaptureStop();
  const owner = client, dlg = $('updateDlg'), state = $('backupState');
  const next = $('continueUpdate');
  $('updateTitle').textContent = `ファームウェア更新（${info.fw} → ${version}）`;
  state.textContent = direct ? '更新ファイルを確認中…' : '設定を確認中…';
  state.classList.remove('bad');
  next.disabled = true;
  const session = new AbortController();
  $('cancelUpdate').onclick = () => dlg.close();
  dlg.addEventListener('close', () => session.abort(), { once: true });
  // Ignore a late response if the dialog was dismissed or reopened.
  const active = () => dlg.open && !session.signal.aborted && client === owner;
  dlg.showModal();
  try {
    const image = direct ? await Updater.load(version) : null;
    if (!active()) return;
    const current = await owner.getAll(infos.length);
    if (!active()) return;
    if (unsaved || !sameSettings(current, values)) throw new Error('設定が変わりました。再接続してください');
    const params = settingsParams(current);
    state.textContent = '';
    next.disabled = false;
    next.addEventListener('click', () => {
      if (!active() || next.disabled) return;
      dlg.close();
      runBulk(async () => {
        const latest = await owner.getAll(current.length);
        if (client !== owner || unsaved || !sameSettings(current, latest))
          throw new Error('接続または設定が変わりました。再接続してください');
        const job = pendingUpdate = { image, uid: info.uid, board: info.boardRev, version, params };
        try {
          await leaveUsb(direct ? 'direct' : 'boot', () => owner.bootloader());
        } catch (e) {
          if (pendingUpdate === job) pendingUpdate = null;
          throw e;
        }
      });
    }, { signal: session.signal });
  } catch (e) {
    if (active()) {
      state.classList.add('bad');
      state.textContent = formatError(e);
    }
  }
}

async function writeUpdate() {
  const job = pendingUpdate, state = $('flashState');
  if (!job || !job.image) return;
  $('flash').disabled = $('bootClose').disabled = $('btnConnect').disabled = $('btnDemo').disabled = true;
  try {
    const dev = await navigator.usb.requestDevice({ filters: [Updater.target] });
    if (pendingUpdate !== job || client) return;
    $('flashGuide').hidden = true;
    $('manualUpdate').open = false;
    $('manualUpdate').inert = true;
    state.textContent = '本体を確認中…';
    job.writing = true;
    await Updater.flash(dev, job.uid, job.image, n => { state.textContent = `書き込み・検証中 ${n}%　USB を抜かないでください`; });
    job.image = null;
    $('flash').hidden = true;
    state.textContent = '読み戻し完了。自動接続されない場合は「接続」を押してください';
  } catch (e) {
    $('flashGuide').hidden = false;
    state.textContent = e.name === 'NotFoundError' ? '選択を中止しました' :
      e.message + '。再試行するか、「手動更新の手順」を開いてください。';
  } finally {
    job.writing = false;
    $('manualUpdate').inert = false;
    $('flash').disabled = $('bootClose').disabled = $('btnConnect').disabled = $('btnDemo').disabled = false;
  }
}
