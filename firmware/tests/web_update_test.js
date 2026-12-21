// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { createHash, webcrypto } = require('node:crypto');
if (!globalThis.crypto) globalThis.crypto = webcrypto;
const { verify, flash, target } = require('../../web/settings/update');
// Reconnecting after an update must clear the previous board's update action.
const button = {}, notice = {}, boot = {};
const page = {
  window: { KTAIKO_DEMO: { fw: '1.7.0' } }, navigator: { usb: {} },
  location: { search: '' }, URLSearchParams, $: id => ({ btnUpdate: button, btnFwNew: notice, btnBoot: boot })[id],
  enterBootloader() {},
  fwOlder: require('../../web/settings/proto').fwOlder
};
require('node:vm').runInNewContext(fs.readFileSync(require.resolve('../../web/settings/update'), 'utf8'), page);
for (const [fw, available] of [['1.6.0', true], ['1.7.0', false], ['1.8.0', false], ['', false], ['1.6.9', true]]) {
  page.updateConnected({ fw }, false);
  assert.equal(button.hidden, !available);
  assert.equal(button.disabled, !available);
  assert.equal(typeof button.onclick === 'function', available);
  assert.equal(notice.onclick, button.onclick);
}
for (const [search, usb, demo, fw, manual] of [
  ['', undefined, false, '1.6.0', true], ['?dev', undefined, false, '1.6.0', true],
  ['?demo', {}, true, '1.6.0', false],
  ['?dev', {}, true, '1.6.0', false], ['', {}, false, '1.7.0', false]
]) {
  page.location.search = search;
  page.navigator.usb = usb;
  page.updateConnected({ fw }, demo);
  assert.equal(button.hidden, true);
  assert.equal(button.onclick, null);
  assert.equal(notice.onclick, manual ? boot.onclick : null);
  if (manual) assert.notEqual(boot.onclick, page.enterBootloader);
}

const version = process.argv[2];
const filename = 'ktaiko-' + version + '.uf2';
const path = '../../web/settings/firmware/' + filename;
const bytes = fs.readFileSync(path);
const hash = fs.readFileSync(path + '.sha256', 'utf8');
const uid = '0807060504030201';

function fake(fault) {
  const flash = new Uint8Array(2 * 1024 * 1024);
  const history = [];
  let id, addr, size;
  const cleared = [];
  let ready = false;
  return {
    ...target, history, flash,
    configuration: { interfaces: [{ interfaceNumber: 1, alternate: { interfaceClass: 255,
      endpoints: ['in','out'].map(direction => ({ direction, type: 'bulk', endpointNumber: direction === 'in' ? 4 : 3 })) } }] },
    async open() {}, async claimInterface() {}, async close() { this.closed = true; },
    async clearHalt(direction, ep) { cleared.push([direction, ep]); },
    async controlTransferOut(opts) {
      assert.deepEqual(cleared, [['in',4],['out',3]]);
      assert.deepEqual(opts, { requestType:'vendor', recipient:'interface', request:0x41, value:0, index:1 });
      ready = true;
      return { status:'ok', bytesWritten:0 };
    },
    async transferOut(endpoint, b) {
      assert(ready);
      assert.equal(endpoint, 3);
      if (b.length === 32) {
        const v = new DataView(b.buffer);
        assert.equal(v.getUint32(0, true), 0x431fd10b);
        id = b[8];
        history.push(id);
        if (id === 0x8b) {
          assert.equal(b[9], 16);
          assert.equal(v.getUint32(12, true), 256);
          assert.equal(v.getUint32(16, true), 1);
          assert.equal(v.getUint32(20, true), 1);
        }
        addr = v.getUint32(16, true) - 0x10000000;
        size = v.getUint32(20, true);
        if ([3,5,132].includes(id)) assert(addr >= 0 && addr + size <= flash.length - 8192);
        if (id === 3) flash.fill(255, addr, addr + size);
      } else if (b.length !== 1) {
        assert.equal(id, 5);
        if (fault === 'disconnect') throw new Error('disconnect');
        flash.set(b, addr);
      }
      return { status:'ok', bytesWritten:b.length };
    },
    async transferIn(endpoint, length) {
      assert.equal(endpoint, 4);
      let data = new Uint8Array(0);
      if (id === 0x8b) {
        if (fault === 'transfer' || length < 20) throw new DOMException('A transfer error has occurred.', 'NetworkError');
        data = new Uint8Array(length);
        const info = new DataView(data.buffer);
        info.setUint32(0, fault === 'count' ? 3 : 4, true);
        info.setUint32(4, fault === 'flags' ? 0 : 1, true);
        info.setUint32(8, 1, true);
        info.setUint32(12, 0x04030201, true);
        info.setUint32(16, 0x08070605, true);
      }
      if (id === 132) {
        assert.equal(length, size);
        data = flash.slice(addr, addr + size);
        if (fault === 'corrupt') data[0] ^= 1;
      }
      return { status:'ok', data:new DataView(data.buffer) };
    }
  };
}

(async () => {
  const image = await verify(bytes, hash, version);
  assert.deepEqual(image.slice(0, 256), new Uint8Array(bytes.subarray(544, 800)));
  await assert.rejects(verify(bytes, 'wrong', version));
  for (const [offset, n] of [[12,0], [512+12,0x101fe000], [512+28,0], [1024+20,0]]) {
    const bad = Buffer.from(bytes);
    bad.writeUInt32LE(n, offset);
    await assert.rejects(verify(bad, createHash('sha256').update(bad).digest('hex') + ' *' + filename, version));
  }
  const oversize = fake();
  await assert.rejects(flash(oversize, uid, new Uint8Array(0x1fe100), () => {}));
  assert.equal(oversize.history.length, 0);
  const wrong = fake();
  await assert.rejects(flash(wrong, '0123456789abcdef', image, () => {}), /ID/);
  assert.deepEqual(wrong.history, [139]);
  for (const fault of ['count','flags','transfer']) {
    const dev = fake(fault);
    await assert.rejects(flash(dev, uid, image, () => {}), /本体 ID 確認/);
    assert.deepEqual(dev.history, [0x8b]);
    assert(dev.closed);
  }
  for (const reason of ['disconnect','corrupt']) {
    const dev = fake(reason);
    await assert.rejects(flash(dev, uid, image, () => {}), /disconnect|読み戻し/);
    assert(dev.closed && !dev.history.includes(10));
  }
  const dev = fake();
  await flash(dev, uid, image, () => {});
  assert.deepEqual(dev.flash.slice(0, image.length), image);
  assert.equal(dev.history.at(-1), 10);
  console.log('UF2 and PICOBOOT PASS');
})().catch(e => { console.error(e); process.exitCode = 1; });
