// node --test test/     Firmware patch gate (src/fwpatch.js). Needs data/firmware/stock, poc, v2, v3, v4, v5, v3w, v6, v7, v8, v9, v10, v11 and v12.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { STOCK, CODE_PATCHES, ROM_CODE, FW_BUILDS, FwRefused, cksum, parseManifest, patchedManifest, checkStockFile, checkPatchedImage, fwGate, fwBody, fwPatchOn, fwPatchWhich, loadPatched, FW_PATH, FW_VERSIONS, buildVersion, manifestWithVersion, goodVersion } from '../src/fwpatch.js';

const D = new URL('../data/firmware/', import.meta.url);
const rd = (p) => readFileSync(new URL(p, D));
const app = rd('stock/neeo_release.bin'), rec = rd('stock/recovery_release.bin'), boot = rd('stock/bootloader_release.bin'), xml = rd('stock/neeo.xml').toString('latin1');
const poc = rd('poc/neeo_release.bin'), verify = JSON.parse(rd('poc/verify.json'));
const H = '/1c5e991f04ecf55708298be91907df8894a0c38c';
const refused = (fn, re) => assert.throws(fn, (e) => e instanceof FwRefused && (!re || re.test(e.message)));
const flip = (buf, at) => { const b = Buffer.from(buf); b[at] ^= 1; return b; };
const reheader = (b) => { b.writeUInt32LE(cksum(b.subarray(12)), 0); return b; };

test('cksum is the POSIX cksum the manifest uses', () => {
  assert.equal(cksum(Buffer.from('123456789')), 930766865); // `printf 123456789 | cksum`
  assert.equal('0x' + cksum(app).toString(16), STOCK.app.crc);
  assert.equal('0x' + cksum(rec).toString(16), STOCK.recovery.crc);
  assert.equal('0x' + cksum(boot).toString(16), STOCK.bootloader.crc);
});

test('the brain\'s manifest parses and carries the pinned stock values', () => {
  const m = parseManifest(xml);
  assert.deepEqual(m, { v: '0.53.8', f: `${H}/neeo_release.bin`, crc: STOCK.app.crc, r: `${H}/recovery_release.bin`, rcrc: STOCK.recovery.crc, b: `${H}/bootloader_release.bin`, bcrc: STOCK.bootloader.crc });
});

test('patched manifest: only the text inside <crc> differs from the brain\'s', () => {
  const out = patchedManifest(xml, verify.crc);
  assert.equal(out.length, xml.length);
  assert.equal(out.replace(`<crc>${verify.crc}</crc>`, `<crc>${STOCK.app.crc}</crc>`), xml);
  const m = parseManifest(out);
  assert.equal(m.rcrc, '0xf78e7c6a');
  assert.equal(m.bcrc, '0x4aa8d510');
  assert.equal(m.v, '0.53.8');
  assert.equal(m.r, `${H}/recovery_release.bin`);
  assert.equal(m.b, `${H}/bootloader_release.bin`);
  assert.equal(m.f, `${H}/neeo_release.bin`);
});

test('REFUSED: a deliberately wrong rcrc', () => refused(() => patchedManifest(xml.replace('<rcrc>0xf78e7c6a', '<rcrc>0xf78e7c6b'), verify.crc), /rcrc/));
test('REFUSED: a wrong bcrc', () => refused(() => patchedManifest(xml.replace('<bcrc>0x4aa8d510', '<bcrc>0x00000000'), verify.crc), /bcrc/));
test('REFUSED: rcrc and bcrc swapped', () => refused(() => patchedManifest(xml.replace('0xf78e7c6a', 'X').replace('0x4aa8d510', '0xf78e7c6a').replace('X', '0x4aa8d510'), verify.crc), /rcrc/));
test('REFUSED: another version (would take the upgrade path)', () => refused(() => patchedManifest(xml.replace('0.53.8', '0.53.9'), verify.crc), /version/));
test('REFUSED: recovery or bootloader path changed', () => {
  refused(() => patchedManifest(xml.replace('recovery_release.bin', 'recovery_patched.bin'), verify.crc), /expected form/);
  refused(() => patchedManifest(xml.replace('bootloader_release.bin</b>', 'neeo_release.bin</b>'), verify.crc), /expected form/);
  refused(() => patchedManifest(xml.replace(`<b>${H}`, '<b>/0000000000000000000000000000000000000000'), verify.crc), /one folder/);
});
test('REFUSED: anything unexpected in the manifest', () => {
  refused(() => patchedManifest(xml.replace('<rec></rec>', '<rec>x</rec>'), verify.crc));
  refused(() => patchedManifest(xml + '<fw/>', verify.crc));
  refused(() => patchedManifest('', verify.crc));
  refused(() => patchedManifest(undefined, verify.crc));
  refused(() => patchedManifest(xml.replace('0x1e6eea06', '0x1e6eea07'), verify.crc), /app crc/);
});
test('REFUSED: a malformed or stock patched crc', () => {
  refused(() => patchedManifest(xml, '0x123'));
  refused(() => patchedManifest(xml, '0xE3AB125E'));
  refused(() => patchedManifest(xml, '0x1e6eea06</crc><rcrc>0x00000000</rcrc><crc>0x1e6eea06'));
  refused(() => patchedManifest(xml, STOCK.app.crc));
});

test('stock recovery and bootloader pass; one changed bit, a short file or the wrong file is REFUSED', () => {
  assert.ok(checkStockFile('recovery', rec));
  assert.ok(checkStockFile('bootloader', boot));
  for (const [k, b] of [['recovery', rec], ['bootloader', boot]]) {
    refused(() => checkStockFile(k, flip(b, 0)));
    refused(() => checkStockFile(k, flip(b, b.length - 1)));
    refused(() => checkStockFile(k, flip(b, 100_000)));
    refused(() => checkStockFile(k, b.subarray(0, b.length - 1)));
    refused(() => checkStockFile(k, Buffer.concat([b, Buffer.alloc(1)])));
    refused(() => checkStockFile(k, undefined));
  }
  refused(() => checkStockFile('bootloader', rec));
  refused(() => checkStockFile('recovery', boot));
  refused(() => checkStockFile('nosuch', boot));
});

test('the patched image passes; any change outside the ROMFS, to the version or to the verified file is REFUSED', () => {
  assert.equal(checkPatchedImage(poc, app, verify), verify.crc);
  assert.equal(poc.length, app.length);
  refused(() => checkPatchedImage(reheader(flip(poc, 0x1000)), app, verify), /before the ROMFS/);          // a code byte
  refused(() => checkPatchedImage(reheader(flip(poc, 12)), app, verify), /before the ROMFS/);              // the vector table
  refused(() => checkPatchedImage(reheader(flip(poc, STOCK.romOff + STOCK.romUsed + 5)), app, verify), /after the ROMFS/);
  refused(() => checkPatchedImage(flip(poc, 9), app, verify), /version/);
  refused(() => checkPatchedImage(flip(poc, 0), app, verify), /header cksum/);
  refused(() => checkPatchedImage(flip(poc, STOCK.romOff + 5000), app, verify), /header cksum/);
  refused(() => checkPatchedImage(reheader(flip(poc, STOCK.romOff + 5000)), app, verify), /verify_poc/);   // inside the ROMFS but not the verified file
  refused(() => checkPatchedImage(poc, app, { ...verify, passed: false }), /verify_poc/);
  refused(() => checkPatchedImage(poc, app, undefined), /verify_poc/);
  refused(() => checkPatchedImage(app, app, verify), /stock image/);
  refused(() => checkPatchedImage(poc, flip(app, 0x2000), verify));                                        // the brain's app is not stock
  refused(() => checkPatchedImage(Buffer.concat([poc, Buffer.alloc(4)]), app, verify));
});

const brain = (over = {}) => async (p) => {
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot, ...over };
  if (!files[p]) throw new Error(`brain 404 ${p}`);
  return files[p];
};
const gateArgs = (over) => ({ get: brain(over), manifestPath: `${H}/neeo.xml`, patchedImage: poc, verify });

test('the whole gate against a stock brain: patched manifest and image, stock recovery and bootloader', async () => {
  const g = await fwGate(gateArgs());
  assert.equal(g.manifest.toString('latin1'), patchedManifest(xml, verify.crc));
  assert.ok(g.image.equals(poc));
  assert.ok(g.recovery.equals(rec) && g.bootloader.equals(boot));
  assert.equal(g.paths.rcrc, STOCK.recovery.crc);
  assert.equal(g.paths.bcrc, STOCK.bootloader.crc);
});
test('the whole gate REFUSES: wrong rcrc on the brain, changed bootloader or recovery bytes, missing file, brain down', async () => {
  const bad = async (over, re) => assert.rejects(fwGate(gateArgs(over)), (e) => (re ? e instanceof FwRefused && re.test(e.message) : true));
  await bad({ [`${H}/neeo.xml`]: Buffer.from(xml.replace('0xf78e7c6a', '0xdeadbeef'), 'latin1') }, /rcrc/);
  await bad({ [`${H}/neeo.xml`]: Buffer.from(xml.replace('0x4aa8d510', '0xdeadbeef'), 'latin1') }, /bcrc/);
  await bad({ [`${H}/bootloader_release.bin`]: flip(boot, 77) }, /bootloader_release/);
  await bad({ [`${H}/recovery_release.bin`]: flip(rec, 77) }, /recovery_release/);
  await bad({ [`${H}/bootloader_release.bin`]: rec }, /bootloader_release/);
  await bad({ [`${H}/neeo_release.bin`]: flip(app, 5000) }, /neeo_release/);
  await bad({ [`${H}/recovery_release.bin`]: undefined });
  await assert.rejects(fwGate({ ...gateArgs(), get: async () => { throw new Error('timeout'); } }));
  await assert.rejects(fwGate({ ...gateArgs(), patchedImage: reheader(flip(poc, 0x3000)) }), FwRefused);
  await assert.rejects(fwGate({ ...gateArgs(), manifestPath: '/0000000000000000000000000000000000000000/neeo.xml', get: async (p) => brain()(p.replace(/^\/0{40}/, H)) }), FwRefused);
});

test('bodies sent with the switch on: same length as the brain\'s; ranges; a changed stock file is refused mid-relay', async () => {
  const g = await fwGate(gateArgs());
  const m = fwBody('neeo.xml', g, 200, undefined, Buffer.from(xml, 'latin1'));
  assert.equal(m.length, 323);
  assert.ok(m.equals(g.manifest));
  assert.ok(fwBody('neeo_release.bin', g, 200, undefined, app).equals(poc));
  assert.ok(fwBody('neeo_release.bin', g, 206, `bytes 1000-1999/${app.length}`, app.subarray(1000, 2000)).equals(poc.subarray(1000, 2000)));
  assert.ok(fwBody('recovery_release.bin', g, 200, undefined, rec).equals(rec));
  assert.ok(fwBody('bootloader_release.bin', g, 200, undefined, boot).equals(boot));
  assert.ok(fwBody('bootloader_release.bin', g, 206, `bytes 0-99/${boot.length}`, boot.subarray(0, 100)).equals(boot.subarray(0, 100)));
  refused(() => fwBody('bootloader_release.bin', g, 200, undefined, flip(boot, 9)), /changed/);
  refused(() => fwBody('recovery_release.bin', g, 200, undefined, flip(rec, 9)), /changed/);
  refused(() => fwBody('bootloader_release.bin', g, 200, undefined, boot.subarray(1)));
  refused(() => fwBody('neeo.xml', g, 200, undefined, Buffer.from(xml.replace('0xf78e7c6a', '0x00000000'), 'latin1')), /changed/);
  refused(() => fwBody('neeo_release.bin', g, 404, undefined, Buffer.alloc(0)));
  refused(() => fwBody('neeo_release.bin', g, 206, 'bytes 0-99/5', app.subarray(0, 100)));
  refused(() => fwBody('neeo_release.bin', g, 200, undefined, app.subarray(0, 100)));
});

test('the switch: off unless the file holds exactly the word on (first build) or v2', () => {
  const d = mkdtempSync(path.join(tmpdir(), 'fwsw-'));
  const f = path.join(d, 'fw-patch');
  assert.equal(fwPatchOn(f), false);                       // no file
  assert.equal(fwPatchWhich(f), null);
  for (const [txt, want] of [['on', 'poc'], ['on\n', 'poc'], [' on ', 'poc'], ['v2', 'v2'], ['v2\n', 'v2'], ['off', null], ['', null], ['ON', null], ['V2', null], ['on please', null], ['1', null], ['true', null],
    ['v3', 'v3'], ['v3\n', 'v3'], ['V3', null], ['v4', 'v4'], ['v4\n', 'v4'], ['V4', null], ['v5', 'v5'], ['v5\n', 'v5'], ['V5', null], ['v3w', 'v3w'], ['V3W', null], ['v6', 'v6'], ['v6\n', 'v6'], ['V6', null], ['v7', 'v7'], ['v7\n', 'v7'], ['V7', null], ['v8', 'v8'], ['v8\n', 'v8'], ['V8', null], ['v9', 'v9'], ['v9\n', 'v9'], ['V9', null], ['v10', 'v10'], ['V10', null], ['v11', 'v11'], ['v11\n', 'v11'], ['V11', null], ['v12', 'v12'], ['v12\n', 'v12'], ['V12', null], ['v13', 'v13'], ['v13\n', 'v13'], ['V13', null], ['v14', 'v14'], ['v14\n', 'v14'], ['V14', null], ['v15', 'v15'], ['v15\n', 'v15'], ['V15', null], ['v16', 'v16'], ['v16\n', 'v16'], ['V16', null], ['v17', 'v17'], ['v17\n', 'v17'], ['V17', null], ['v18', 'v18'], ['v18\n', 'v18'], ['V18', null], ['v19', 'v19'], ['v19\n', 'v19'], ['V19', null], ['v20', 'v20'], ['v20\n', 'v20'], ['V20', null], ['v21', 'v21'], ['v21\n', 'v21'], ['V21', null], ['v22', null], ['v20 v21', null], ['v19 v20', null], ['v18 v19', null], ['v17 v18', null], ['v16 v17', null], ['v15 v16', null], ['v14 v15', null], ['v13 v14', null], ['v12 v13', null], ['v11 v12', null], ['v10 v11', null], ['v8 v9', null], ['v9 v10', null], ['v7 v8', null], ['v6 v7', null], ['v4w', null], ['v5 v6', null], ['v3 v4', null], ['v2 v3', null], ['v5 v3w', null],
    ['poc', null], ['constructor', null], ['__proto__', null], ['on v2', null]]) {
    writeFileSync(f, txt);
    assert.equal(fwPatchWhich(f), want, JSON.stringify(txt));
    assert.equal(fwPatchOn(f), want !== null, JSON.stringify(txt));
  }
});

test('`on` keeps meaning the first build, the one installed on the remote (crc 0xe3ab125e)', () => {
  const p1 = loadPatched('poc'), dflt = loadPatched();
  assert.ok(p1.patchedImage.equals(dflt.patchedImage) && p1.patchedImage.equals(poc));
  assert.equal(checkPatchedImage(p1.patchedImage, app, p1.verify), '0xe3ab125e');
  refused(() => loadPatched('../stock'));
  refused(() => loadPatched('nosuch'));
});

test('v2: passes the same gate; version, rcrc, bcrc, paths, recovery and bootloader as the brain\'s; only <crc> differs', async () => {
  const v2 = loadPatched('v2');
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const g = await fwGate({ get: async (p) => files[p], manifestPath: `${H}/neeo.xml`, ...v2 });
  assert.equal(g.crc, v2.verify.crc);
  assert.notEqual(g.crc, '0xe3ab125e');
  assert.notEqual(g.crc, STOCK.app.crc);
  assert.equal(v2.patchedImage.length, app.length);
  assert.equal(v2.patchedImage.subarray(8, 12).toString('hex'), app.subarray(8, 12).toString('hex'));
  assert.equal(g.manifest.toString('latin1').replace(`<crc>${g.crc}</crc>`, `<crc>${STOCK.app.crc}</crc>`), xml);
  assert.ok(g.recovery.equals(rec) && g.bootloader.equals(boot));
  // v2's verify.json does not vouch for the first build, nor the other way round
  refused(() => checkPatchedImage(poc, app, v2.verify), /verification/);
  refused(() => checkPatchedImage(v2.patchedImage, app, verify), /verification/);
  // a wrong rcrc from the brain still refuses with the v2 image
  await assert.rejects(fwGate({ get: async (p) => (p.endsWith('neeo.xml') ? Buffer.from(xml.replace('0xf78e7c6a', '0xf78e7c6b'), 'latin1') : files[p]), manifestPath: `${H}/neeo.xml`, ...v2 }), (e) => e instanceof FwRefused);
});

test('only the four firmware paths are ever touched', () => {
  for (const p of [`${H}/neeo.xml`, `${H}/neeo_release.bin`, `${H}/recovery_release.bin`, `${H}/bootloader_release.bin`]) assert.ok(FW_PATH.test(p));
  for (const p of ['/projects/home/tr2/gui_xml', '/tr2firmware/neeo.xml', `${H}/other.bin`, `${H}/neeo.xml/x`, `/x${H}/neeo.xml`]) assert.ok(!FW_PATH.test(p));
});

test('v3: v2 plus the five pinned code patches passes the gate; only <crc> differs in the manifest', async () => {
  const v3 = loadPatched('v3'), v2 = loadPatched('v2');
  assert.equal(FW_BUILDS.v3, 'v3');
  assert.equal(v3.codePatches, CODE_PATCHES.v3);
  assert.equal(v3.codePatches.length, 5);
  assert.deepEqual(loadPatched('v2').codePatches, []);
  assert.deepEqual(loadPatched('poc').codePatches, []);
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const g = await fwGate({ get: async (p) => files[p], manifestPath: `${H}/neeo.xml`, ...v3 });
  assert.equal(g.crc, v3.verify.crc);
  assert.equal(g.crc, '0x3b1613b5');
  for (const c of [STOCK.app.crc, '0xe3ab125e', v2.verify.crc]) assert.notEqual(g.crc, c);
  assert.equal(g.manifest.toString('latin1').replace(`<crc>${g.crc}</crc>`, `<crc>${STOCK.app.crc}</crc>`), xml);
  assert.ok(g.recovery.equals(rec) && g.bootloader.equals(boot));
  assert.equal(v3.patchedImage.length, app.length);
  assert.equal(v3.patchedImage.subarray(8, 12).toString('hex'), STOCK.versionBytes);
  // v3 = v2 outside the patch sites and the header cksum; the ROMFS is v2's
  const sites = v3.codePatches.flatMap((p) => Array.from({ length: p.old.length / 2 }, (_, i) => p.at + i));
  for (let i = 4; i < app.length; i++) if (v3.patchedImage[i] !== v2.patchedImage[i]) assert.ok(sites.includes(i), `byte ${i} differs from v2`);
  for (const p of v3.codePatches) {
    assert.equal(app.subarray(p.at, p.at + p.old.length / 2).toString('hex'), p.old);
    assert.equal(v3.patchedImage.subarray(p.at, p.at + p.new.length / 2).toString('hex'), p.new);
  }
});

test('v3 REFUSED: without its code patches, with one patch missing or changed, or with any other code byte changed', () => {
  const v3 = loadPatched('v3'), v2 = loadPatched('v2');
  const ok = (img, pins = v3.codePatches, vf = v3.verify) => checkPatchedImage(img, app, vf, pins);
  assert.equal(ok(v3.patchedImage), v3.verify.crc);
  refused(() => checkPatchedImage(v3.patchedImage, app, v3.verify), /before the ROMFS/);           // no pins: code differs
  refused(() => ok(v3.patchedImage, v3.codePatches.slice(1)), /before the ROMFS/);                // one pin missing
  refused(() => ok(v3.patchedImage, v3.codePatches.map((p, i) => (i ? p : { ...p, new: 'd4ce' }))), /before the ROMFS/); // other new bytes
  refused(() => ok(v3.patchedImage, v3.codePatches.map((p, i) => (i ? p : { ...p, old: 'd4ce' }))), /stock bytes/);      // old bytes wrong
  refused(() => ok(v3.patchedImage, [...v3.codePatches].reverse()), /bad code patch/);           // out of order
  refused(() => ok(v3.patchedImage, [{ at: 0, old: '00', new: '01' }]), /bad code patch/);        // the header
  refused(() => ok(v3.patchedImage, [{ at: 12, old: app.subarray(12, 16).toString('hex'), new: '00000000' }]), /bad code patch/); // vector table
  refused(() => ok(v3.patchedImage, [{ at: STOCK.romOff - 1, old: app.subarray(STOCK.romOff - 1, STOCK.romOff + 1).toString('hex'), new: '0000' }]), /bad code patch/); // into the ROMFS
  refused(() => ok(v3.patchedImage, [{ at: 0x2000, old: '', new: '' }]), /bad code patch/);
  refused(() => ok(reheader(flip(v3.patchedImage, 0x1000))), /before the ROMFS/);               // a code byte outside the sites
  refused(() => ok(reheader(flip(v3.patchedImage, CODE_PATCHES.v3[0].at))), /before the ROMFS/); // a site byte changed
  refused(() => ok(reheader(flip(v3.patchedImage, STOCK.romOff + STOCK.romUsed + 5))), /after the ROMFS/);
  refused(() => ok(flip(v3.patchedImage, 0)), /header cksum/);
  refused(() => ok(v3.patchedImage, v3.codePatches, v2.verify), /verification/);                  // v2's verify.json does not vouch for v3
  refused(() => ok(v2.patchedImage, v3.codePatches, v2.verify), /before the ROMFS/);              // v2 lacks the patches
  refused(() => ok(v3.patchedImage, v3.codePatches, { ...v3.verify, passed: false }), /verification/);
});

test('v3 REFUSED by the whole gate when the brain is not stock', async () => {
  const v3 = loadPatched('v3');
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const run = (over) => fwGate({ get: async (p) => ({ ...files, ...over })[p], manifestPath: `${H}/neeo.xml`, ...v3 });
  await assert.rejects(run({ [`${H}/neeo.xml`]: Buffer.from(xml.replace('0xf78e7c6a', '0xf78e7c6b'), 'latin1') }), FwRefused);
  await assert.rejects(run({ [`${H}/bootloader_release.bin`]: flip(boot, 3) }), FwRefused);
  await assert.rejects(run({ [`${H}/recovery_release.bin`]: flip(rec, 3) }), FwRefused);
  await assert.rejects(run({ [`${H}/neeo_release.bin`]: flip(app, CODE_PATCHES.v3[2].at) }), FwRefused);
});

test('v4: v3 plus the four see-through pins passes the gate; only <crc> differs in the manifest', async () => {
  const v4 = loadPatched('v4'), v3 = loadPatched('v3');
  assert.equal(FW_BUILDS.v4, 'v4');
  assert.equal(v4.codePatches, CODE_PATCHES.v4);
  assert.equal(v4.codePatches.length, 9);
  assert.deepEqual(v4.codePatches.slice(0, 5), CODE_PATCHES.v3);                                   // every v3 pin, unchanged
  assert.deepEqual(v4.codePatches.slice(5).map((p) => p.at), [0x3a294, 0x40c96, 0x41602, 0x7ac78]);
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const g = await fwGate({ get: async (p) => files[p], manifestPath: `${H}/neeo.xml`, ...v4 });
  assert.equal(g.crc, v4.verify.crc);
  for (const c of [STOCK.app.crc, '0xe3ab125e', '0xce2af7cf', v3.verify.crc]) assert.notEqual(g.crc, c);
  assert.equal(g.manifest.toString('latin1').replace(`<crc>${g.crc}</crc>`, `<crc>${STOCK.app.crc}</crc>`), xml);
  assert.ok(g.recovery.equals(rec) && g.bootloader.equals(boot));
  assert.equal(v4.patchedImage.length, app.length);
  assert.equal(v4.patchedImage.subarray(8, 12).toString('hex'), STOCK.versionBytes);
  // v4 = v3 outside the four v4 sites and the header cksum; the ROMFS is v3's (= v2's)
  const sites = v4.codePatches.slice(5).flatMap((p) => Array.from({ length: p.old.length / 2 }, (_, i) => p.at + i));
  for (let i = 4; i < app.length; i++) if (v4.patchedImage[i] !== v3.patchedImage[i]) assert.ok(sites.includes(i), `byte ${i} differs from v3`);
  for (const p of v4.codePatches) {
    assert.equal(app.subarray(p.at, p.at + p.old.length / 2).toString('hex'), p.old);
    assert.equal(v4.patchedImage.subarray(p.at, p.at + p.new.length / 2).toString('hex'), p.new);
  }
});

test('v4 REFUSED: with v3\'s pins only, with a v4 pin missing or changed, with any other code byte changed', () => {
  const v4 = loadPatched('v4'), v3 = loadPatched('v3');
  const ok = (img, pins = v4.codePatches, vf = v4.verify) => checkPatchedImage(img, app, vf, pins);
  assert.equal(ok(v4.patchedImage), v4.verify.crc);
  refused(() => ok(v4.patchedImage, CODE_PATCHES.v3), /before the ROMFS/);                         // v3 pins do not cover v4
  for (let k = 5; k < 9; k++) refused(() => ok(v4.patchedImage, v4.codePatches.filter((_, i) => i !== k)), /before the ROMFS/);
  refused(() => ok(v4.patchedImage, v4.codePatches.map((p, i) => (i === 6 ? { ...p, new: '39f0efbe' } : p))), /before the ROMFS/);
  refused(() => ok(v4.patchedImage, v4.codePatches.map((p, i) => (i === 8 ? { ...p, old: p.new } : p))), /stock bytes/);
  refused(() => ok(v4.patchedImage, [...v4.codePatches].reverse()), /bad code patch/);
  refused(() => ok(reheader(flip(v4.patchedImage, CODE_PATCHES.v4[8].at + 40))), /before the ROMFS/); // a byte inside the cave
  refused(() => ok(reheader(flip(v4.patchedImage, 0x7ace4))), /before the ROMFS/);                    // the byte after the cave
  refused(() => ok(reheader(flip(v4.patchedImage, STOCK.romOff + 7))), /ROMFS|verification/);        // ROMFS changed: verify.json no longer vouches
  refused(() => ok(v4.patchedImage, v4.codePatches, v3.verify), /verification/);                     // v3's verify.json does not vouch for v4
  refused(() => ok(v3.patchedImage, v4.codePatches, v3.verify), /before the ROMFS/);                 // v3 lacks the v4 patches
  refused(() => ok(v4.patchedImage, v4.codePatches, { ...v4.verify, passed: false }), /verification/);
});

test('v4 REFUSED by the whole gate when the brain is not stock', async () => {
  const v4 = loadPatched('v4');
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const run = (over) => fwGate({ get: async (p) => ({ ...files, ...over })[p], manifestPath: `${H}/neeo.xml`, ...v4 });
  await assert.rejects(run({ [`${H}/bootloader_release.bin`]: flip(boot, 3) }), FwRefused);
  await assert.rejects(run({ [`${H}/recovery_release.bin`]: flip(rec, 3) }), FwRefused);
  await assert.rejects(run({ [`${H}/neeo_release.bin`]: flip(app, CODE_PATCHES.v4[8].at) }), FwRefused);
});

// v5 = v4 + the Wi-Fi power-policy pins (docs/FIRMWARE-V5.md); v3w = v3 + the same three pins.
const WIFI = [[0x2c248, '2146', '0121'], [0x2c2f6, '0220', '0320'], [0x2c3dc, '0228', '0328']];
for (const [name, base, n] of [['v5', 'v4', 9], ['v3w', 'v3', 5]]) {
  test(`${name}: ${base} plus the three Wi-Fi policy pins passes the gate; only <crc> differs in the manifest`, async () => {
    const v = loadPatched(name), b = loadPatched(base);
    assert.equal(FW_BUILDS[name], name);
    assert.equal(v.codePatches, CODE_PATCHES[name]);
    assert.equal(v.codePatches.length, n + 3);
    const key = (p) => `${p.at}:${p.old}:${p.new}`;
    assert.deepEqual(v.codePatches.filter((p) => !WIFI.some(([at]) => at === p.at)), CODE_PATCHES[base]);  // every base pin, unchanged
    assert.deepEqual(v.codePatches.filter((p) => WIFI.some(([at]) => at === p.at)).map((p) => [p.at, p.old, p.new]), WIFI);
    for (let i = 1; i < v.codePatches.length; i++) assert.ok(v.codePatches[i].at > v.codePatches[i - 1].at, 'offset order');
    assert.equal(new Set(v.codePatches.map(key)).size, v.codePatches.length);
    const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
    const g = await fwGate({ get: async (p) => files[p], manifestPath: `${H}/neeo.xml`, ...v });
    assert.equal(g.crc, v.verify.crc);
    for (const c of [STOCK.app.crc, '0xe3ab125e', '0xce2af7cf', '0x3b1613b5', '0xb11fc2c5']) assert.notEqual(g.crc, c);
    assert.equal(g.manifest.toString('latin1').replace(`<crc>${g.crc}</crc>`, `<crc>${STOCK.app.crc}</crc>`), xml);
    assert.ok(g.recovery.equals(rec) && g.bootloader.equals(boot));
    assert.equal(v.patchedImage.subarray(8, 12).toString('hex'), STOCK.versionBytes);
    // = the base outside the three sites and the header cksum
    const sites = WIFI.flatMap(([at, old]) => Array.from({ length: old.length / 2 }, (_, i) => at + i));
    for (let i = 4; i < app.length; i++) if (v.patchedImage[i] !== b.patchedImage[i]) assert.ok(sites.includes(i), `byte ${i} differs from ${base}`);
    for (const [at, old, nu] of WIFI) {
      assert.equal(app.subarray(at, at + 2).toString('hex'), old);
      assert.equal(v.patchedImage.subarray(at, at + 2).toString('hex'), nu);
    }
  });

  test(`${name} REFUSED: with ${base}'s pins only, with a Wi-Fi pin missing or changed, with another byte changed`, () => {
    const v = loadPatched(name), b = loadPatched(base);
    const ok = (img, pins = v.codePatches, vf = v.verify) => checkPatchedImage(img, app, vf, pins);
    assert.equal(ok(v.patchedImage), v.verify.crc);
    refused(() => ok(v.patchedImage, CODE_PATCHES[base]), /before the ROMFS/);
    for (const [at] of WIFI) refused(() => ok(v.patchedImage, v.codePatches.filter((p) => p.at !== at)), /before the ROMFS/);
    refused(() => ok(v.patchedImage, v.codePatches.map((p) => (p.at === 0x2c248 ? { ...p, new: '0321' } : p))), /before the ROMFS/); // ALWAYS_ON is not what was built
    refused(() => ok(v.patchedImage, v.codePatches.map((p) => (p.at === 0x2c3dc ? { ...p, old: p.new } : p))), /stock bytes/);
    refused(() => ok(v.patchedImage, [...v.codePatches].reverse()), /bad code patch/);
    refused(() => ok(reheader(flip(v.patchedImage, 0x2c24a))), /before the ROMFS/);                // the byte after P13
    refused(() => ok(v.patchedImage, v.codePatches, b.verify), /verification/);                       // the base's verify.json does not vouch
    refused(() => ok(b.patchedImage, v.codePatches, b.verify), /before the ROMFS/);                   // the base lacks the Wi-Fi patches
    refused(() => ok(v.patchedImage, v.codePatches, { ...v.verify, passed: false }), /verification/);
  });
}

test('v5 and v3w REFUSED by the whole gate when the brain is not stock', async () => {
  for (const name of ['v5', 'v3w']) {
    const v = loadPatched(name);
    const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
    const run = (over) => fwGate({ get: async (p) => ({ ...files, ...over })[p], manifestPath: `${H}/neeo.xml`, ...v });
    await assert.rejects(run({ [`${H}/bootloader_release.bin`]: flip(boot, 3) }), FwRefused);
    await assert.rejects(run({ [`${H}/recovery_release.bin`]: flip(rec, 3) }), FwRefused);
    await assert.rejects(run({ [`${H}/neeo_release.bin`]: flip(app, 0x2c248) }), FwRefused);
  }
});

// v6 = v5 with only /rom/fonts/ico28 rebuilt: 41 glyphs, three appended (docs/FIRMWARE-V6.md). Same code, same pins.
test('v6: the v5 code and pins, only the ROMFS differs; passes the gate; only <crc> differs in the manifest', async () => {
  const v = loadPatched('v6'), b = loadPatched('v5');
  assert.equal(FW_BUILDS.v6, 'v6');
  assert.equal(v.codePatches, CODE_PATCHES.v5);
  assert.equal(CODE_PATCHES.v6, CODE_PATCHES.v5);
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const g = await fwGate({ get: async (p) => files[p], manifestPath: `${H}/neeo.xml`, ...v });
  assert.equal(g.crc, v.verify.crc);
  assert.equal(g.crc, JSON.parse(rd('v6/build.json')).crc);
  for (const c of [STOCK.app.crc, '0xe3ab125e', '0xce2af7cf', '0x3b1613b5', '0xb11fc2c5', '0x8a980ea2', '0x0091dfd2']) assert.notEqual(g.crc, c);
  assert.equal(g.manifest.toString('latin1').replace(`<crc>${g.crc}</crc>`, `<crc>${STOCK.app.crc}</crc>`), xml);
  assert.ok(g.recovery.equals(rec) && g.bootloader.equals(boot));
  assert.equal(v.patchedImage.length, b.patchedImage.length);
  const a = STOCK.romOff, e = STOCK.romOff + STOCK.romUsed;
  assert.ok(v.patchedImage.subarray(4, a).equals(b.patchedImage.subarray(4, a)), 'code and version = v5');
  assert.ok(v.patchedImage.subarray(e).equals(b.patchedImage.subarray(e)), 'after the ROMFS = v5');
  assert.ok(!v.patchedImage.subarray(a, e).equals(b.patchedImage.subarray(a, e)), 'the ROMFS differs');
  assert.ok(v.verify.passed && v.verify.sha256 !== b.verify.sha256);
});

test('v6 REFUSED: with v3/v4 pins, with a Wi-Fi pin missing, a code byte changed, or v5\'s verify.json', async () => {
  const v = loadPatched('v6'), b = loadPatched('v5');
  const ok = (img, pins = v.codePatches, vf = v.verify) => checkPatchedImage(img, app, vf, pins);
  assert.equal(ok(v.patchedImage), v.verify.crc);
  refused(() => ok(v.patchedImage, CODE_PATCHES.v4), /before the ROMFS/);
  refused(() => ok(v.patchedImage, v.codePatches.filter((p) => p.at !== 0x2c248)), /before the ROMFS/);
  refused(() => ok(reheader(flip(v.patchedImage, 0x2c24a))), /before the ROMFS/);
  refused(() => ok(reheader(flip(v.patchedImage, STOCK.romOff + STOCK.romUsed + 5))), /after the ROMFS/);
  refused(() => ok(reheader(flip(v.patchedImage, STOCK.romOff + 1000))), /verification/);   // a ROMFS byte: no longer the verified file
  refused(() => ok(v.patchedImage, v.codePatches, b.verify), /verification/);
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const run = (over) => fwGate({ get: async (p) => ({ ...files, ...over })[p], manifestPath: `${H}/neeo.xml`, ...v });
  await assert.rejects(run({ [`${H}/bootloader_release.bin`]: flip(boot, 3) }), FwRefused);
  await assert.rejects(run({ [`${H}/recovery_release.bin`]: flip(rec, 3) }), FwRefused);
});

test('v6: ico28 code points of the three new glyphs (tools/fw/glyphs.mjs, only ever appended)', async () => {
  const { fwGlyph } = await import('../src/fwfont.js');
  const { GLYPHS, ICO28_V5_COUNT } = await import('../tools/fw/glyphs.mjs');
  assert.equal(GLYPHS.length, 65);  // v21 appended 24 (test below)
  assert.equal(ICO28_V5_COUNT, 38);
  assert.deepEqual(['offline', 'sofa', 'lbpause', 'lbrestore'].map((n) => fwGlyph(n)), ['e125', 'e126', 'e127', 'e128']);
  assert.throws(() => fwGlyph('sofa', 'ico40'));
  assert.deepEqual(JSON.parse(rd('v6/build.json')).ico28.added.map((x) => x.code), ['#e126', '#e127', '#e128']);
});

// v7 = v6 plus the keepalive pins (docs/FIRMWARE-V7.md): the JN5168 keepalive reset only while the 6LoWPAN flag is on.
const KEEPALIVE = [[0x25f48, '0c9b2a689b1a092b', 'c14a527a55f0e2ba'],
  [0x7b514, '50ea010208bf704711f0004302d5404261eb4101', '0c9b22b12a689b1a092baaf717bdaaf724bd00bf']];
test('v7: v6 plus the two keepalive pins passes the gate; same ROMFS as v6; only <crc> differs in the manifest', async () => {
  const v = loadPatched('v7'), b = loadPatched('v6');
  assert.equal(FW_BUILDS.v7, 'v7');
  assert.equal(v.codePatches, CODE_PATCHES.v7);
  assert.equal(v.codePatches.length, CODE_PATCHES.v6.length + 2);
  assert.deepEqual(v.codePatches.filter((p) => !KEEPALIVE.some(([at]) => at === p.at)), CODE_PATCHES.v6);  // every v6 pin, unchanged
  assert.deepEqual(v.codePatches.filter((p) => KEEPALIVE.some(([at]) => at === p.at)).map((p) => [p.at, p.old, p.new]), KEEPALIVE);
  for (let i = 1; i < v.codePatches.length; i++) assert.ok(v.codePatches[i].at > v.codePatches[i - 1].at, 'offset order');
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const g = await fwGate({ get: async (p) => files[p], manifestPath: `${H}/neeo.xml`, ...v });
  assert.equal(g.crc, v.verify.crc);
  assert.equal(g.crc, JSON.parse(rd('v7/build.json')).crc);
  for (const c of [STOCK.app.crc, '0xe3ab125e', '0xce2af7cf', '0x3b1613b5', '0xb11fc2c5', '0x8a980ea2', '0x0091dfd2', '0x401b07de']) assert.notEqual(g.crc, c);
  assert.equal(g.manifest.toString('latin1').replace(`<crc>${g.crc}</crc>`, `<crc>${STOCK.app.crc}</crc>`), xml);
  assert.ok(g.recovery.equals(rec) && g.bootloader.equals(boot));
  assert.equal(v.patchedImage.subarray(8, 12).toString('hex'), STOCK.versionBytes);
  const sites = KEEPALIVE.flatMap(([at, old]) => Array.from({ length: old.length / 2 }, (_, i) => at + i));
  for (let i = 4; i < app.length; i++) if (v.patchedImage[i] !== b.patchedImage[i]) assert.ok(sites.includes(i), `byte ${i} differs from v6`);
  for (const [at, old, nu] of KEEPALIVE) {
    assert.equal(app.subarray(at, at + old.length / 2).toString('hex'), old);
    assert.equal(v.patchedImage.subarray(at, at + nu.length / 2).toString('hex'), nu);
  }
});

test('v7 REFUSED: with v6\'s pins only, a keepalive pin missing, a cave byte changed, or v6\'s verify.json', async () => {
  const v = loadPatched('v7'), b = loadPatched('v6');
  const ok = (img, pins = v.codePatches, vf = v.verify) => checkPatchedImage(img, app, vf, pins);
  assert.equal(ok(v.patchedImage), v.verify.crc);
  refused(() => ok(v.patchedImage, CODE_PATCHES.v6), /before the ROMFS/);
  for (const [at] of KEEPALIVE) refused(() => ok(v.patchedImage, v.codePatches.filter((p) => p.at !== at)), /before the ROMFS/);
  refused(() => ok(reheader(flip(v.patchedImage, 0x7b514 + 10))), /before the ROMFS/);           // a byte inside the cave
  refused(() => ok(reheader(flip(v.patchedImage, 0x25f50))), /before the ROMFS/);                // the stock ble after P17
  refused(() => ok(v.patchedImage, v.codePatches, b.verify), /verification/);
  refused(() => ok(b.patchedImage, v.codePatches, b.verify), /before the ROMFS/);                // v6 lacks the keepalive patches
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const run = (over) => fwGate({ get: async (p) => ({ ...files, ...over })[p], manifestPath: `${H}/neeo.xml`, ...v });
  await assert.rejects(run({ [`${H}/bootloader_release.bin`]: flip(boot, 3) }), FwRefused);
  await assert.rejects(run({ [`${H}/recovery_release.bin`]: flip(rec, 3) }), FwRefused);
});

// v8 = v7 plus the dock pins (docs/FIRMWARE-V8.md): on the dock, with powerSaveTimeout odd, polls every ~1 s and a
// ChangeScreen while dark requests the same wake as a key press.
const DOCK = [[0x0b746, '47f23052', '6ff015fe'], [0x14aec, '70b58b68', '66f04abc'],
  [0x7b374, '80f0004002e000bf81f0004142001fbf5fea410392ea030f7fea226c7fea236c6ad04fea1262d2eb1363c1bfd218414048404140b8bf5b42192b88bf704710f0004f40f4000020f07f4018bf404211f0004f41f4000121f0',
    '13b500f014f847f2305200b1fa2213bd07b500f00cf820b1042902d30c4895f78bfabde8074070b58b6899f7a7bb084b997f022902d0081f012807d802b505480a219df75dfa00f0010002bd002070477415002008160020']];
test('v8: v7 plus the three dock pins passes the gate; same ROMFS as v7; only <crc> differs in the manifest', async () => {
  const v = loadPatched('v8'), b = loadPatched('v7');
  assert.equal(FW_BUILDS.v8, 'v8');
  assert.equal(v.codePatches, CODE_PATCHES.v8);
  assert.equal(v.codePatches.length, CODE_PATCHES.v7.length + 3);
  assert.deepEqual(v.codePatches.filter((p) => !DOCK.some(([at]) => at === p.at)), CODE_PATCHES.v7);  // every v7 pin, unchanged
  assert.deepEqual(v.codePatches.filter((p) => DOCK.some(([at]) => at === p.at)).map((p) => [p.at, p.old, p.new]), DOCK);
  for (let i = 1; i < v.codePatches.length; i++) assert.ok(v.codePatches[i].at > v.codePatches[i - 1].at, 'offset order');
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const g = await fwGate({ get: async (p) => files[p], manifestPath: `${H}/neeo.xml`, ...v });
  assert.equal(g.crc, v.verify.crc);
  assert.equal(g.crc, JSON.parse(rd('v8/build.json')).crc);
  for (const c of [STOCK.app.crc, '0xe3ab125e', '0xce2af7cf', '0x3b1613b5', '0xb11fc2c5', '0x8a980ea2', '0x0091dfd2', '0x401b07de', '0xeb61216f']) assert.notEqual(g.crc, c);
  assert.equal(g.manifest.toString('latin1').replace(`<crc>${g.crc}</crc>`, `<crc>${STOCK.app.crc}</crc>`), xml);
  assert.ok(g.recovery.equals(rec) && g.bootloader.equals(boot));
  assert.equal(v.patchedImage.subarray(8, 12).toString('hex'), STOCK.versionBytes);
  const sites = DOCK.flatMap(([at, old]) => Array.from({ length: old.length / 2 }, (_, i) => at + i));
  for (let i = 4; i < app.length; i++) if (v.patchedImage[i] !== b.patchedImage[i]) assert.ok(sites.includes(i), `byte ${i} differs from v7`);
  for (const [at, old, nu] of DOCK) {
    assert.equal(app.subarray(at, at + old.length / 2).toString('hex'), old);
    assert.equal(v.patchedImage.subarray(at, at + nu.length / 2).toString('hex'), nu);
  }
});

test('v8 REFUSED: with v7\'s pins only, a dock pin missing, a cave byte changed, or v7\'s verify.json', async () => {
  const v = loadPatched('v8'), b = loadPatched('v7');
  const ok = (img, pins = v.codePatches, vf = v.verify) => checkPatchedImage(img, app, vf, pins);
  assert.equal(ok(v.patchedImage), v.verify.crc);
  refused(() => ok(v.patchedImage, CODE_PATCHES.v7), /before the ROMFS/);
  for (const [at] of DOCK) refused(() => ok(v.patchedImage, v.codePatches.filter((p) => p.at !== at)), /before the ROMFS/);
  refused(() => ok(reheader(flip(v.patchedImage, 0x7b374 + 0x3a))), /before the ROMFS/);         // a byte inside the cave
  refused(() => ok(reheader(flip(v.patchedImage, 0x7b3cc))), /before the ROMFS/);                // the dead rest after it
  refused(() => ok(reheader(flip(v.patchedImage, 0x0b74a))), /before the ROMFS/);                // the stock movs r3,#0 after P19
  refused(() => ok(reheader(flip(v.patchedImage, 0x14af0))), /before the ROMFS/);                // the stock cmp r3,#0xf after P20
  refused(() => ok(v.patchedImage, v.codePatches, b.verify), /verification/);
  refused(() => ok(b.patchedImage, v.codePatches, b.verify), /before the ROMFS/);                // v7 lacks the dock patches
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const run = (over) => fwGate({ get: async (p) => ({ ...files, ...over })[p], manifestPath: `${H}/neeo.xml`, ...v });
  await assert.rejects(run({ [`${H}/bootloader_release.bin`]: flip(boot, 3) }), FwRefused);
  await assert.rejects(run({ [`${H}/recovery_release.bin`]: flip(rec, 3) }), FwRefused);
});

// v9 = v8 with the NEEO Reborn logo on the startup screens (docs/FIRMWARE-V9.md): ROMFS only, the same code and pins.
test('v9: v8\'s code and pins exactly; only the ROMFS differs; passes the gate; only <crc> differs in the manifest', async () => {
  const v = loadPatched('v9'), b = loadPatched('v8');
  assert.equal(FW_BUILDS.v9, 'v9');
  assert.equal(v.codePatches, CODE_PATCHES.v8);
  assert.equal(CODE_PATCHES.v9, CODE_PATCHES.v8);
  const a = STOCK.romOff, e = STOCK.romOff + STOCK.romUsed;
  assert.ok(v.patchedImage.subarray(8, a).equals(b.patchedImage.subarray(8, a)), 'code is v8\'s');
  assert.ok(v.patchedImage.subarray(e).equals(b.patchedImage.subarray(e)), 'after the ROMFS is v8\'s');
  assert.ok(!v.patchedImage.subarray(a, e).equals(b.patchedImage.subarray(a, e)), 'the ROMFS differs');
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const g = await fwGate({ get: async (p) => files[p], manifestPath: `${H}/neeo.xml`, ...v });
  assert.equal(g.crc, v.verify.crc);
  assert.equal(g.crc, JSON.parse(rd('v9/build.json')).crc);
  assert.notEqual(g.crc, b.verify.crc);
  assert.equal(g.manifest.toString('latin1').replace(`<crc>${g.crc}</crc>`, `<crc>${STOCK.app.crc}</crc>`), xml);
  assert.ok(g.recovery.equals(rec) && g.bootloader.equals(boot));
});

test('v9 REFUSED: a code byte changed, v8\'s verify.json, or a changed recovery / bootloader', async () => {
  const v = loadPatched('v9'), b = loadPatched('v8');
  const ok = (img, pins = v.codePatches, vf = v.verify) => checkPatchedImage(img, app, vf, pins);
  assert.equal(ok(v.patchedImage), v.verify.crc);
  refused(() => ok(reheader(flip(v.patchedImage, 0x7b374 + 0x3a))), /before the ROMFS/);
  refused(() => ok(reheader(flip(v.patchedImage, 0x20000))), /before the ROMFS/);
  refused(() => ok(v.patchedImage, CODE_PATCHES.v7), /before the ROMFS/);
  refused(() => ok(v.patchedImage, v.codePatches, b.verify), /verification/);
  refused(() => ok(reheader(flip(v.patchedImage, STOCK.romOff + 5000))), /verification/);       // a ROMFS byte: no longer the verified file
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const run = (over) => fwGate({ get: async (p) => ({ ...files, ...over })[p], manifestPath: `${H}/neeo.xml`, ...v });
  await assert.rejects(run({ [`${H}/bootloader_release.bin`]: flip(boot, 3) }), FwRefused);
  await assert.rejects(run({ [`${H}/recovery_release.bin`]: flip(rec, 3) }), FwRefused);
});

// v10 = v9 plus its own version string (docs/FIRMWARE-V10.md): the remote then takes NEEO's own update path by itself.
test('v10: v9 plus only the version pin passes the gate; FW_VERSIONS says 0.54.10', async () => {
  const v = loadPatched('v10'), b = loadPatched('v9');
  assert.equal(FW_BUILDS.v10, 'v10');
  assert.equal(FW_VERSIONS.v10, '0.54.10'); assert.equal(buildVersion('v10'), '0.54.10'); assert.equal(buildVersion('v9'), '0.53.8'); assert.equal(buildVersion(null), '0.53.8');
  assert.deepEqual(v.codePatches.filter((p) => p.at !== 0x853d4), CODE_PATCHES.v9);
  assert.deepEqual(v.codePatches.filter((p) => p.at === 0x853d4).map((p) => [p.old, p.new]), [['302e35332e380000', '302e35342e313000']]);
  for (let i = 4; i < app.length; i++) if (v.patchedImage[i] !== b.patchedImage[i]) assert.ok(i >= 0x853d4 && i < 0x853dc, `byte ${i} differs from v9`);
  assert.equal(v.patchedImage.subarray(0x853d4, 0x853dc).toString('latin1'), '0.54.10\0');
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const g = await fwGate({ get: async (p) => files[p], manifestPath: `${H}/neeo.xml`, ...v });
  assert.equal(g.crc, JSON.parse(rd('v10/build.json')).crc);
  refused(() => checkPatchedImage(v.patchedImage, app, v.verify, CODE_PATCHES.v9), /before the ROMFS/);   // the pin must be named
  refused(() => checkPatchedImage(v.patchedImage, app, b.verify, v.codePatches), /verification/);
});

// v11 = v10 plus the timing patches (docs/FIRMWARE-V11.md): a 200 ms StateManager tick with its periodic jobs' divisors
// doubled, the first poll after a key at once, a 150 ms idle dim, and its own version 0.54.11. v10's P3 and P21 sites
// carry other bytes, so their pins are replaced, not added.
const V11_SITES = [[0x0b98a, '6307', '2307'], [0x0b994, '9b09', 'db09'], [0x0b99a, 'b4ebc30f', 'b4eb031f'], [0x0b9ae, '9b09', 'db09'],
  [0x0b9b0, '4ff41672', '4ff49662'], [0x0b9c2, '5b0c', '9b0c'], [0x0b9ce, '4ff4c870', '4ff0c800'], [0x0ba06, '6307', '2307'],
  [0x0ba94, '00a30200', '00460500'], [0x0dc40, '4ff4fa72', '4ff00002'], [0x10bbc, '4ff4fa71', '4ff09601'],
  [0x853d4, '302e35332e380000', '302e35342e313100']];
test('v11: v10\'s pins with P3 and P21 replaced, plus the tick sites, pass the gate; FW_VERSIONS says 0.54.11', async () => {
  const v = loadPatched('v11'), b = loadPatched('v10');
  assert.equal(FW_BUILDS.v11, 'v11');
  assert.equal(FW_VERSIONS.v11, '0.54.11'); assert.equal(buildVersion('v11'), '0.54.11'); assert.equal(FW_VERSIONS.v10, '0.54.10');
  const at = new Set(V11_SITES.map(([a]) => a));
  assert.deepEqual(v.codePatches.filter((p) => !at.has(p.at)), CODE_PATCHES.v10.filter((p) => !at.has(p.at)));
  assert.deepEqual(v.codePatches.filter((p) => at.has(p.at)).map((p) => [p.at, p.old, p.new]), V11_SITES);
  assert.equal(v.codePatches.length, CODE_PATCHES.v10.length - 2 + V11_SITES.length);
  for (let i = 1; i < v.codePatches.length; i++) assert.ok(v.codePatches[i - 1].at + v.codePatches[i - 1].old.length / 2 <= v.codePatches[i].at, 'in order, no overlap');
  const inSite = (i) => V11_SITES.some(([a, o]) => i >= a && i < a + o.length / 2);
  for (let i = 4; i < app.length; i++) if (v.patchedImage[i] !== b.patchedImage[i]) assert.ok(inSite(i), `byte ${i} differs from v10`);
  assert.equal(v.patchedImage.subarray(0x853d4, 0x853dc).toString('latin1'), '0.54.11\0');
  assert.equal(v.patchedImage.readUInt32LE(0x0ba94), 345600, 'logSlabInfo literal: 2 x 172800 ticks of 200 ms = 19.2 h');
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const g = await fwGate({ get: async (p) => files[p], manifestPath: `${H}/neeo.xml`, ...v });
  assert.equal(g.crc, JSON.parse(rd('v11/build.json')).crc);
  assert.equal(parseManifest(manifestWithVersion(g.manifest.toString('latin1'), '0.54.11')).crc, g.crc);
  refused(() => checkPatchedImage(v.patchedImage, app, v.verify, CODE_PATCHES.v10), /before the ROMFS/);   // v10's pins do not cover v11
  refused(() => checkPatchedImage(b.patchedImage, app, b.verify, CODE_PATCHES.v11), /before the ROMFS/);   // nor v11's v10
  refused(() => checkPatchedImage(v.patchedImage, app, b.verify, v.codePatches), /verification/);
});

test('v11 REFUSED: one tick byte changed back, or a byte next to a site', () => {
  const v = loadPatched('v11');
  const back = Buffer.from(v.patchedImage); back[0x0b9ce + 1] = 0xf4; reheader(back);              // mov.w r0,#0x190 again
  refused(() => checkPatchedImage(back, app, { ...v.verify, crc: '0x' + cksum(back).toString(16).padStart(8, '0') }, v.codePatches), /before the ROMFS/);
  const next = reheader(flip(v.patchedImage, 0x0b9d2));
  refused(() => checkPatchedImage(next, app, v.verify, v.codePatches), /before the ROMFS|verification/);
});

// v12 = v11 plus the picture and drawing patches (docs/FIRMWARE-V12.md): picture threads wait 1 ms (was 300) before
// they sleep on the queue, a slide step pauses pictures 50 ms (was 300), no tr2.wifi_rssi every tick, and the drawing
// thread sleeps in 1 ms ticks until 2 ms before the vsync (new code after v8's cave). v11's P21 pin is replaced.
const V12_SITES = [[0x0b4c4, '34f0ccf8', 'aff30080'], [0x0df9e, '4ff49670', '4ff00100'], [0x28ecc, '10b5054c', '52f07eba'],
  [0x36fe6, '4ff49670', '4ff03200'], [0x7b3cc, null, null], [0x853d4, '302e35332e380000', '302e35342e313200']];
test('v12: v11\'s pins with P21 replaced, plus the picture, RSSI and vsync sites, pass the gate; FW_VERSIONS says 0.54.12', async () => {
  const v = loadPatched('v12'), b = loadPatched('v11');
  assert.equal(FW_BUILDS.v12, 'v12');
  assert.equal(FW_VERSIONS.v12, '0.54.12'); assert.equal(buildVersion('v12'), '0.54.12'); assert.equal(FW_VERSIONS.v11, '0.54.11');
  const at = new Set(V12_SITES.map(([a]) => a));
  assert.deepEqual(v.codePatches.filter((p) => !at.has(p.at)), CODE_PATCHES.v11.filter((p) => !at.has(p.at)));
  const mine = v.codePatches.filter((p) => at.has(p.at));
  assert.deepEqual(mine.map((p) => p.at), V12_SITES.map(([a]) => a));
  for (const [a, o, n] of V12_SITES) if (o) assert.deepEqual(mine.filter((p) => p.at === a).map((p) => [p.old, p.new]), [[o, n]]);
  const cave = mine.find((p) => p.at === 0x7b3cc);
  assert.equal(cave.old, app.subarray(0x7b3cc, 0x7b3cc + 60).toString('hex'), 'the cave pin holds the stock (dead fadd) bytes');
  assert.equal(cave.new.length, 120); assert.equal(cave.new.slice(-8), '00680140', 'ends with the LTDC base 0x40016800');
  assert.equal(v.codePatches.length, CODE_PATCHES.v11.length - 1 + V12_SITES.length);
  for (let i = 1; i < v.codePatches.length; i++) assert.ok(v.codePatches[i - 1].at + v.codePatches[i - 1].old.length / 2 <= v.codePatches[i].at, 'in order, no overlap');
  const inSite = (i) => mine.some((p) => i >= p.at && i < p.at + p.old.length / 2);
  for (let i = 4; i < app.length; i++) if (v.patchedImage[i] !== b.patchedImage[i]) assert.ok(inSite(i), `byte ${i} differs from v11`);
  assert.equal(v.patchedImage.length, b.patchedImage.length, 'no bigger than v11');
  assert.equal(v.patchedImage.subarray(0x853d4, 0x853dc).toString('latin1'), '0.54.12\0');
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const g = await fwGate({ get: async (p) => files[p], manifestPath: `${H}/neeo.xml`, ...v });
  assert.equal(g.crc, JSON.parse(rd('v12/build.json')).crc);
  assert.equal(parseManifest(manifestWithVersion(g.manifest.toString('latin1'), '0.54.12')).crc, g.crc);
  refused(() => checkPatchedImage(v.patchedImage, app, v.verify, CODE_PATCHES.v11), /before the ROMFS/);   // v11's pins do not cover v12
  refused(() => checkPatchedImage(b.patchedImage, app, b.verify, CODE_PATCHES.v12), /before the ROMFS/);   // nor v12's v11
  refused(() => checkPatchedImage(v.patchedImage, app, b.verify, v.codePatches), /verification/);
});

test('v12 REFUSED: one cave byte changed, the hook undone, or a byte next to a site', () => {
  const v = loadPatched('v12');
  const fake = (buf) => ({ ...v.verify, crc: '0x' + cksum(buf).toString(16).padStart(8, '0') });
  const cave = Buffer.from(v.patchedImage); cave[0x7b3cc + 0x14] ^= 0x01; reheader(cave);           // the 95-line margin
  refused(() => checkPatchedImage(cave, app, fake(cave), v.codePatches), /before the ROMFS/);
  const hook = Buffer.from(v.patchedImage); app.copy(hook, 0x28ecc, 0x28ecc, 0x28ed0); reheader(hook); // stock busy poll again
  refused(() => checkPatchedImage(hook, app, fake(hook), v.codePatches), /before the ROMFS/);
  const next = reheader(flip(v.patchedImage, 0x7b3cc + 60));
  refused(() => checkPatchedImage(next, app, v.verify, v.codePatches), /before the ROMFS|verification/);
});

// v13 = v12 with a start-up logo for the 32k picture class (docs/FIRMWARE-V13.md): ROMFS only, plus "0.54.13" in P21
test('v13: v12\'s pins with P21 carrying 0.54.13, the same code as v12 otherwise, passes the gate; FW_VERSIONS says 0.54.13', async () => {
  const v = loadPatched('v13'), b = loadPatched('v12');
  assert.equal(FW_BUILDS.v13, 'v13'); assert.equal(FW_VERSIONS.v13, '0.54.13'); assert.equal(buildVersion('v13'), '0.54.13');
  assert.deepEqual(v.codePatches.filter((p) => p.at !== 0x853d4), b.codePatches.filter((p) => p.at !== 0x853d4));
  assert.deepEqual(v.codePatches.filter((p) => p.at === 0x853d4).map((p) => p.new), ['302e35342e313300']);
  const R = STOCK.romOff;
  for (let i = 12; i < R; i++) if (v.patchedImage[i] !== b.patchedImage[i]) assert.ok(i >= 0x853d4 && i < 0x853dc, `code byte ${i} differs from v12`);
  assert.ok(v.patchedImage.subarray(R + STOCK.romUsed).equals(b.patchedImage.subarray(R + STOCK.romUsed)), 'after the ROMFS: v12\'s');
  assert.equal(v.patchedImage.subarray(0x853d4, 0x853dc).toString('latin1'), '0.54.13\0');
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const g = await fwGate({ get: async (p) => files[p], manifestPath: `${H}/neeo.xml`, ...v });
  assert.equal(g.crc, JSON.parse(rd('v13/build.json')).crc);
  assert.ok(g.recovery.equals(rec) && g.bootloader.equals(boot), 'recovery and bootloader: the stock bytes, whatever app is offered');
  const m = parseManifest(manifestWithVersion(g.manifest.toString('latin1'), '0.54.13'));
  assert.equal(m.crc, g.crc); assert.equal(m.rcrc, STOCK.recovery.crc); assert.equal(m.bcrc, STOCK.bootloader.crc);
  refused(() => checkPatchedImage(v.patchedImage, app, v.verify, CODE_PATCHES.v12), /before the ROMFS/);   // v12's pins say 0.54.12
  const logo = JSON.parse(rd('v13/build.json')).logo;
  assert.ok(logo.decoded_bytes <= 32768 && logo.width * logo.height * 4 === logo.decoded_bytes, 'the logo decodes into the 32k class');
});

// v14 = v13 with the app image downloaded whole into one Generic1200k slot and a GUI reload after a failed update
// (docs/FIRMWARE-V14.md): P29, P30, P31 and "0.54.14" in P21
test('v14: v13\'s pins with P21 carrying 0.54.14 plus P29 to P31, v13\'s ROMFS, passes the gate; FW_VERSIONS says 0.54.14', async () => {
  const v = loadPatched('v14'), b = loadPatched('v13');
  assert.equal(FW_BUILDS.v14, 'v14'); assert.equal(FW_VERSIONS.v14, '0.54.14'); assert.equal(buildVersion('v14'), '0.54.14');
  const sites = [0x16d12, 0x16d42, 0x7b408, 0x853d4];
  assert.deepEqual(v.codePatches.filter((p) => !sites.includes(p.at)), b.codePatches.filter((p) => p.at !== 0x853d4));
  assert.deepEqual(v.codePatches.filter((p) => sites.includes(p.at)).map((p) => p.at), sites);
  const within = (i) => v.codePatches.some((p) => sites.includes(p.at) && i >= p.at && i < p.at + p.old.length / 2);
  for (let i = 12; i < v.patchedImage.length; i++) if (v.patchedImage[i] !== b.patchedImage[i]) assert.ok(within(i), `byte ${i} differs from v13 outside the v14 sites`);
  assert.equal(v.patchedImage.subarray(0x853d4, 0x853dc).toString('latin1'), '0.54.14\0');
  assert.equal(v.patchedImage[0x16d12 + 2] | v.patchedImage[0x16d12 + 3] << 8, 0x0004, 'P29 strd r0, r0, [sp, #0x10]');
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const g = await fwGate({ get: async (p) => files[p], manifestPath: `${H}/neeo.xml`, ...v });
  assert.equal(g.crc, JSON.parse(rd('v14/build.json')).crc);
  assert.ok(g.recovery.equals(rec) && g.bootloader.equals(boot), 'recovery and bootloader: the stock bytes');
  const m = parseManifest(manifestWithVersion(g.manifest.toString('latin1'), '0.54.14'));
  assert.equal(m.crc, g.crc); assert.equal(m.rcrc, STOCK.recovery.crc); assert.equal(m.bcrc, STOCK.bootloader.crc);
  refused(() => checkPatchedImage(v.patchedImage, app, v.verify, CODE_PATCHES.v13), /before the ROMFS/);   // v13's pins do not cover v14
  const d = JSON.parse(rd('v14/build.json')).download;
  assert.equal(d.v14_class, 'Generic1200k'); assert.equal(d.v13_class, 'Generic300k'); assert.ok(d.headroom > 100000);
});

test('v14 REFUSED: the app holder split again, or a cave byte changed', () => {
  const v = loadPatched('v14');
  const fake = (buf) => ({ ...v.verify, crc: '0x' + cksum(buf).toString(16).padStart(8, '0') });
  const split = Buffer.from(v.patchedImage); app.copy(split, 0x16d12, 0x16d12, 0x16d30); reheader(split);   // v13's block
  refused(() => checkPatchedImage(split, app, fake(split), v.codePatches), /before the ROMFS/);
  const cave = Buffer.from(v.patchedImage); cave[0x7b408 + 2] ^= 0x01; reheader(cave);
  refused(() => checkPatchedImage(cave, app, fake(cave), v.codePatches), /before the ROMFS/);
});

// v15 = v14 with the live picture (docs/FIRMWARE-V15.md): P32 (the picture loop's done -> P33), P33 and "0.54.15"
test('v15: v14\'s pins with P21 carrying 0.54.15 plus P32 and P33, v14\'s ROMFS, passes the gate; FW_VERSIONS says 0.54.15', async () => {
  const v = loadPatched('v15'), b = loadPatched('v14');
  assert.equal(FW_BUILDS.v15, 'v15'); assert.equal(FW_VERSIONS.v15, '0.54.15'); assert.equal(buildVersion('v15'), '0.54.15');
  const sites = [0xe150, 0x7b41c, 0x853d4];
  assert.deepEqual(v.codePatches.filter((p) => !sites.includes(p.at)), b.codePatches.filter((p) => p.at !== 0x853d4));
  assert.deepEqual(v.codePatches.filter((p) => sites.includes(p.at)).map((p) => p.at), sites);
  const within = (i) => v.codePatches.some((p) => sites.includes(p.at) && i >= p.at && i < p.at + p.old.length / 2);
  for (let i = 12; i < v.patchedImage.length; i++) if (v.patchedImage[i] !== b.patchedImage[i]) assert.ok(within(i), `byte ${i} differs from v14 outside the v15 sites`);
  assert.equal(v.patchedImage.subarray(0x853d4, 0x853dc).toString('latin1'), '0.54.15\0');
  assert.equal(v.patchedImage.subarray(0x7b41c + 0xdc, 0x7b41c + 0xe0).toString('latin1'), 'live', 'the cave\'s "live" word');
  const R = STOCK.romOff;
  assert.ok(v.patchedImage.subarray(R).equals(b.patchedImage.subarray(R)), 'the ROMFS and after: v14\'s (memory at start)');
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const g = await fwGate({ get: async (p) => files[p], manifestPath: `${H}/neeo.xml`, ...v });
  assert.equal(g.crc, JSON.parse(rd('v15/build.json')).crc);
  assert.ok(g.recovery.equals(rec) && g.bootloader.equals(boot), 'recovery and bootloader: the stock bytes');
  const m = parseManifest(manifestWithVersion(g.manifest.toString('latin1'), '0.54.15'));
  assert.equal(m.crc, g.crc); assert.equal(m.rcrc, STOCK.recovery.crc); assert.equal(m.bcrc, STOCK.bootloader.crc);
  refused(() => checkPatchedImage(v.patchedImage, app, v.verify, CODE_PATCHES.v14), /before the ROMFS/);   // v14's pins do not cover v15
});

test('v15 REFUSED: the picture loop not hooked, or a cave byte changed', () => {
  const v = loadPatched('v15');
  const fake = (buf) => ({ ...v.verify, crc: '0x' + cksum(buf).toString(16).padStart(8, '0') });
  const hook = Buffer.from(v.patchedImage); app.copy(hook, 0xe150, 0xe150, 0xe154); reheader(hook);   // stock bl done
  refused(() => checkPatchedImage(hook, app, fake(hook), v.codePatches), /before the ROMFS/);
  const cave = Buffer.from(v.patchedImage); cave[0x7b41c + 0x40] ^= 0x01; reheader(cave);
  refused(() => checkPatchedImage(cave, app, fake(cave), v.codePatches), /before the ROMFS/);
});

// v16 = v15 with the live picture drawn alone (docs/FIRMWARE-V16.md): P34 (ShouldDraw -> P35), P33 (the mark, no
// redraw-all), P35 (the check, in the dead Save_WMMXD) and "0.54.16"
test('v16: v15\'s pins with the P12 site, P33 and P21 replaced plus P35, v15\'s ROMFS, passes the gate; FW_VERSIONS says 0.54.16', async () => {
  const v = loadPatched('v16'), b = loadPatched('v15');
  assert.equal(FW_BUILDS.v16, 'v16'); assert.equal(FW_VERSIONS.v16, '0.54.16'); assert.equal(buildVersion('v16'), '0.54.16');
  const sites = [0x3a294, 0x7b41c, 0x7c3cc, 0x853d4];
  assert.deepEqual(v.codePatches.filter((p) => !sites.includes(p.at)), b.codePatches.filter((p) => !sites.includes(p.at)));
  assert.deepEqual(v.codePatches.filter((p) => sites.includes(p.at)).map((p) => p.at), sites);
  const within = (i) => v.codePatches.some((p) => sites.includes(p.at) && i >= p.at && i < p.at + p.old.length / 2);
  for (let i = 12; i < v.patchedImage.length; i++) if (v.patchedImage[i] !== b.patchedImage[i]) assert.ok(within(i), `byte ${i} differs from v15 outside the v16 sites`);
  assert.equal(v.patchedImage.subarray(0x853d4, 0x853dc).toString('latin1'), '0.54.16\0');
  assert.equal(v.patchedImage.subarray(0x7b41c + 0xdc, 0x7b41c + 0xe0).toString('latin1'), 'live', 'the loop\'s "live" word');
  assert.equal(v.patchedImage.readUInt32LE(0x7c3cc + 0x24), 0x081d7f68, 'P35\'s literal: the Button vtable');
  assert.equal(b.patchedImage.subarray(0x7b4d8, 0x7b4dc).toString('hex'), 'bcf790fc', 'v15: bl 0x08117DFC (redraw all) in the loop');
  assert.notEqual(v.patchedImage.subarray(0x7b4d8, 0x7b4dc).toString('hex'), 'bcf790fc', 'v16: not there');
  const R = STOCK.romOff;
  assert.ok(v.patchedImage.subarray(R).equals(b.patchedImage.subarray(R)), 'the ROMFS and after: v15\'s (memory at start)');
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const g = await fwGate({ get: async (p) => files[p], manifestPath: `${H}/neeo.xml`, ...v });
  assert.equal(g.crc, JSON.parse(rd('v16/build.json')).crc);
  assert.ok(g.recovery.equals(rec) && g.bootloader.equals(boot), 'recovery and bootloader: the stock bytes');
  refused(() => checkPatchedImage(v.patchedImage, app, v.verify, CODE_PATCHES.v15), /before the ROMFS/);   // v15's pins do not cover v16
});

test('v16 REFUSED: ShouldDraw not hooked, or a byte of the check changed', () => {
  const v = loadPatched('v16'), b = loadPatched('v15');
  const fake = (buf) => ({ ...v.verify, crc: '0x' + cksum(buf).toString(16).padStart(8, '0') });
  const hook = Buffer.from(v.patchedImage); b.patchedImage.copy(hook, 0x3a294, 0x3a294, 0x3a298); reheader(hook);   // v15's b.w P12
  refused(() => checkPatchedImage(hook, app, fake(hook), v.codePatches), /before the ROMFS/);
  const code = Buffer.from(v.patchedImage); code[0x7c3cc + 0x10] ^= 0x01; reheader(code);
  refused(() => checkPatchedImage(code, app, fake(code), v.codePatches), /before the ROMFS/);
});

// v17 = v16 with the Wi-Fi move (docs/FIRMWARE-V17.md): P36/P36L/P37 (UpdateFromGuiXml), P38 (the connection check)
// and P39 (MOVE) in the ROMFS region's padding, pinned in ROM_CODE
test('v17: v16\'s pins plus P36, P36L, P37, P38 and "0.54.17"; P39 pinned in ROM_CODE after the ROMFS; v16\'s ROMFS files; passes the gate', async () => {
  const v = loadPatched('v17'), b = loadPatched('v16');
  assert.equal(FW_BUILDS.v17, 'v17'); assert.equal(FW_VERSIONS.v17, '0.54.17'); assert.equal(buildVersion('v17'), '0.54.17');
  const sites = [0x1074a, 0x19144, 0x19154, 0x1920c, 0x853d4];
  assert.deepEqual(v.codePatches.filter((p) => !sites.includes(p.at)), b.codePatches.filter((p) => p.at !== 0x853d4));
  assert.deepEqual(v.romCode.map((p) => p.at), [0xea000]);
  const code = Buffer.from(v.romCode[0].new, 'hex');
  assert.ok(v.patchedImage.subarray(0xea000, 0xea000 + code.length).equals(code));
  assert.ok(b.patchedImage.subarray(0xea000, 0xea000 + code.length).equals(Buffer.alloc(code.length)), 'v16: zero padding there');
  const within = (i) => v.codePatches.some((p) => sites.includes(p.at) && i >= p.at && i < p.at + p.old.length / 2) || (i >= 0xea000 && i < 0xea000 + code.length);
  for (let i = 12; i < v.patchedImage.length; i++) if (v.patchedImage[i] !== b.patchedImage[i]) assert.ok(within(i), `byte ${i} differs from v16 outside the v17 sites`);
  assert.equal(v.patchedImage.subarray(0x853d4, 0x853dc).toString('latin1'), '0.54.17\0');
  assert.ok(code.includes(Buffer.from('neeo/wifimove\0')) && code.includes(Buffer.from('NEEOWIFI\0')) && code.includes(Buffer.from('wifiMove\0')));
  assert.equal(v.patchedImage.readUInt32LE(0x1920c), 0x080e0000 + 0xea000 + code.indexOf(Buffer.from('wifiMove\0')), 'the attribute name points at P39\'s "wifiMove"');
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const g = await fwGate({ get: async (p) => files[p], manifestPath: `${H}/neeo.xml`, ...v });
  assert.equal(g.crc, JSON.parse(rd('v17/build.json')).crc);
  refused(() => checkPatchedImage(v.patchedImage, app, v.verify, CODE_PATCHES.v16), /before the ROMFS/);   // v16's pins do not cover v17
});

test('v17 REFUSED: a byte of MOVE changed (even with a verify.json made for it), the hook gone, or ROM_CODE outside the ROMFS region', () => {
  const v = loadPatched('v17'), b = loadPatched('v16');
  const fake = (buf) => ({ ...v.verify, sha256: createHash('sha256').update(buf).digest('hex'), crc: '0x' + cksum(buf).toString(16).padStart(8, '0') });
  const m = Buffer.from(v.patchedImage); m[0xea000 + 0x40] ^= 0x01; reheader(m);
  refused(() => checkPatchedImage(m, app, fake(m), v.codePatches, v.romCode), /ROMFS-region code/);
  const hook = Buffer.from(v.patchedImage); b.patchedImage.copy(hook, 0x1074a, 0x1074a, 0x1074e); reheader(hook);
  refused(() => checkPatchedImage(hook, app, fake(hook), v.codePatches, v.romCode), /before the ROMFS/);
  refused(() => checkPatchedImage(v.patchedImage, app, v.verify, v.codePatches, [{ at: 0x1000, new: '00' }]), /bad ROMFS-region code/);
  refused(() => checkPatchedImage(v.patchedImage, app, v.verify, v.codePatches, [{ at: STOCK.romOff + STOCK.romUsed - 1, new: '0000' }]), /bad ROMFS-region code/);
  assert.ok(Object.isFrozen(ROM_CODE) && Object.isFrozen(ROM_CODE.v17));
});

// v18 = v17 with the docked screensaver (docs/FIRMWARE-V18.md): P40 (READS), P41 (BRIGHT), P42 after v17's P39
test('v18: v17\'s pins with P40, P41 and "0.54.18"; ROM_CODE = P39 + P42; v17\'s ROMFS; passes the gate', async () => {
  const v = loadPatched('v18'), b = loadPatched('v17');
  assert.equal(FW_BUILDS.v18, 'v18'); assert.equal(FW_VERSIONS.v18, '0.54.18'); assert.equal(buildVersion('v18'), '0.54.18');
  const sites = [0x0ba2e, 0x19154, 0x853d4];
  assert.deepEqual(v.codePatches.filter((p) => !sites.includes(p.at)), b.codePatches.filter((p) => !sites.includes(p.at)));
  assert.deepEqual(v.romCode.map((p) => p.at), [0xea000, 0xea2bc]);
  assert.deepEqual(v.romCode[0], b.romCode[0]);
  const code = Buffer.from(v.romCode[1].new, 'hex');
  assert.ok(b.patchedImage.subarray(0xea2bc, 0xea2bc + code.length).equals(Buffer.alloc(code.length)), 'v17: zero padding there');
  const within = (i) => v.codePatches.some((p) => sites.includes(p.at) && i >= p.at && i < p.at + p.old.length / 2) || (i >= 0xea2bc && i < 0xea2bc + code.length);
  for (let i = 12; i < v.patchedImage.length; i++) if (v.patchedImage[i] !== b.patchedImage[i]) assert.ok(within(i), `byte ${i} differs from v17 outside the v18 sites`);
  assert.ok(['dockLcdOff', 'dockMin', 'dockMax'].every((n) => code.includes(Buffer.from(`${n}\0`))));
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const g = await fwGate({ get: async (p) => files[p], manifestPath: `${H}/neeo.xml`, ...v });
  assert.equal(g.crc, JSON.parse(rd('v18/build.json')).crc);
  const m = Buffer.from(v.patchedImage); m[0xea2bc + 0x30] ^= 1; reheader(m);
  const fake = { ...v.verify, sha256: createHash('sha256').update(m).digest('hex'), crc: '0x' + cksum(m).toString(16).padStart(8, '0') };
  refused(() => checkPatchedImage(m, app, fake, v.codePatches, v.romCode), /ROMFS-region code/);
  refused(() => checkPatchedImage(v.patchedImage, app, v.verify, CODE_PATCHES.v17, ROM_CODE.v17), /before the ROMFS/);
});

// v19 = v18 with the LTDC underrun uploaded and the DMA2D gap (docs/FIRMWARE-V19.md): P43, P40 -> GAP, P44 after P42
test('v19: v18\'s pins with P43, P40 (GAP) and "0.54.19"; ROM_CODE = P39 + P42 + P44; v18\'s ROMFS; passes the gate', async () => {
  const v = loadPatched('v19'), b = loadPatched('v18');
  assert.equal(FW_BUILDS.v19, 'v19'); assert.equal(FW_VERSIONS.v19, '0.54.19'); assert.equal(buildVersion('v19'), '0.54.19');
  const sites = [0x19154, 0x28f18, 0x853d4];
  assert.deepEqual(v.codePatches.filter((p) => !sites.includes(p.at)), b.codePatches.filter((p) => !sites.includes(p.at)));
  assert.deepEqual(v.romCode.map((p) => p.at), [0xea000, 0xea2bc, 0xea3c8]);
  assert.deepEqual(v.romCode.slice(0, 2), b.romCode);
  const code = Buffer.from(v.romCode[2].new, 'hex');
  assert.ok(b.patchedImage.subarray(0xea3c8, 0xea3c8 + code.length).equals(Buffer.alloc(code.length)), 'v18: zero padding there');
  const within = (i) => v.codePatches.some((p) => sites.includes(p.at) && i >= p.at && i < p.at + p.old.length / 2) || (i >= 0xea3c8 && i < 0xea3c8 + code.length);
  for (let i = 12; i < v.patchedImage.length; i++) if (v.patchedImage[i] !== b.patchedImage[i]) assert.ok(within(i), `byte ${i} differs from v18 outside the v19 sites`);
  assert.ok(code.includes(Buffer.from('dma2dGap\0')));
  assert.equal(v.codePatches.find((p) => p.at === 0x28f18).new, '0649074b23220620', 'the underrun line: ERR, module 0x23, level 6');
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const g = await fwGate({ get: async (p) => files[p], manifestPath: `${H}/neeo.xml`, ...v });
  assert.equal(g.crc, JSON.parse(rd('v19/build.json')).crc);
  const m = Buffer.from(v.patchedImage); m[0xea3c8 + 0x10] ^= 1; reheader(m);
  const fake = { ...v.verify, sha256: createHash('sha256').update(m).digest('hex'), crc: '0x' + cksum(m).toString(16).padStart(8, '0') };
  refused(() => checkPatchedImage(m, app, fake, v.codePatches, v.romCode), /ROMFS-region code/);
  refused(() => checkPatchedImage(v.patchedImage, app, v.verify, CODE_PATCHES.v18, ROM_CODE.v18), /before the ROMFS/);
});

// v20 = v19 with the live frame swapped in (no copy) and varLocal (docs/FIRMWARE-V20.md): P32 -> LIVE, P40 -> RD20, P45
test('v20: v19\'s pins with P32 (LIVE), P40 (RD20), P45 (VARLOC) and "0.54.20"; ROM_CODE = P39 + P42 + P44 + P46; passes the gate', async () => {
  const v = loadPatched('v20'), b = loadPatched('v19');
  assert.equal(FW_BUILDS.v20, 'v20'); assert.equal(FW_VERSIONS.v20, '0.54.20'); assert.equal(buildVersion('v20'), '0.54.20');
  const sites = [0x0e150, 0x19154, 0x39710, 0x853d4];
  assert.deepEqual(v.codePatches.filter((p) => !sites.includes(p.at)), b.codePatches.filter((p) => !sites.includes(p.at)));
  assert.deepEqual(v.romCode.map((p) => p.at), [0xea000, 0xea2bc, 0xea3c8, 0xea41c]);
  assert.deepEqual(v.romCode.slice(0, 3), b.romCode);
  const code = Buffer.from(v.romCode[3].new, 'hex');
  assert.ok(b.patchedImage.subarray(0xea41c, 0xea41c + code.length).equals(Buffer.alloc(code.length)), 'v19: zero padding there');
  const within = (i) => v.codePatches.some((p) => sites.includes(p.at) && i >= p.at && i < p.at + p.old.length / 2) || (i >= 0xea41c && i < 0xea41c + code.length);
  for (let i = 12; i < v.patchedImage.length; i++) if (v.patchedImage[i] !== b.patchedImage[i]) assert.ok(within(i), `byte ${i} differs from v19 outside the v20 sites`);
  assert.ok(code.includes(Buffer.from('varLocal\0')) && code.includes(Buffer.from('swap')) && code.includes(Buffer.from('live')));
  assert.equal(v.codePatches.find((p) => p.at === 0x39710).old, '7ff459af', 'P45: the stock bne.w to the full redraw');
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const g = await fwGate({ get: async (p) => files[p], manifestPath: `${H}/neeo.xml`, ...v });
  assert.equal(g.crc, JSON.parse(rd('v20/build.json')).crc);
  const m = Buffer.from(v.patchedImage); m[0xea41c + 0x10] ^= 1; reheader(m);
  const fake = { ...v.verify, sha256: createHash('sha256').update(m).digest('hex'), crc: '0x' + cksum(m).toString(16).padStart(8, '0') };
  refused(() => checkPatchedImage(m, app, fake, v.codePatches, v.romCode), /ROMFS-region code/);
  refused(() => checkPatchedImage(v.patchedImage, app, v.verify, CODE_PATCHES.v19, ROM_CODE.v19), /before the ROMFS/);
});

// v21 = v20 with 24 more glyphs in ico28 (docs/FIRMWARE-V21.md): the ROMFS laid round v17..v20's code, "0.54.21"
test('v21: v20\'s pins with "0.54.21"; ROM_CODE = v20\'s; the code bytes where v20 has them; passes the gate', async () => {
  const v = loadPatched('v21'), b = loadPatched('v20');
  assert.equal(FW_BUILDS.v21, 'v21'); assert.equal(FW_VERSIONS.v21, '0.54.21'); assert.equal(buildVersion('v21'), '0.54.21');
  assert.deepEqual(v.codePatches.filter((p) => p.at !== 0x853d4), b.codePatches.filter((p) => p.at !== 0x853d4));
  assert.equal(v.codePatches.find((p) => p.at === 0x853d4).new, Buffer.from('0.54.21\0').toString('hex'));
  assert.deepEqual(v.romCode, b.romCode);
  for (const p of v.romCode) assert.ok(v.patchedImage.subarray(p.at, p.at + p.new.length / 2).equals(b.patchedImage.subarray(p.at, p.at + p.new.length / 2)));
  // before the ROMFS only the header cksum and the version slot differ from v20; after the stock ROMFS end nothing
  for (let i = 4; i < STOCK.romOff; i++) if (v.patchedImage[i] !== b.patchedImage[i]) assert.ok(i >= 0x853d4 && i < 0x853dc, `byte ${i} differs from v20 before the ROMFS`);
  assert.ok(v.patchedImage.subarray(STOCK.romOff + STOCK.romUsed).equals(b.patchedImage.subarray(STOCK.romOff + STOCK.romUsed)));
  const files = { [`${H}/neeo.xml`]: Buffer.from(xml, 'latin1'), [`${H}/neeo_release.bin`]: app, [`${H}/recovery_release.bin`]: rec, [`${H}/bootloader_release.bin`]: boot };
  const g = await fwGate({ get: async (p) => files[p], manifestPath: `${H}/neeo.xml`, ...v });
  assert.equal(g.crc, JSON.parse(rd('v21/build.json')).crc);
  const m = Buffer.from(v.patchedImage); m[v.romCode[3].at + 4] ^= 1; reheader(m);
  const fake = { ...v.verify, sha256: createHash('sha256').update(m).digest('hex'), crc: '0x' + cksum(m).toString(16).padStart(8, '0') };
  refused(() => checkPatchedImage(m, app, fake, v.codePatches, v.romCode), /ROMFS-region code/);
  refused(() => checkPatchedImage(v.patchedImage, app, v.verify, CODE_PATCHES.v20, ROM_CODE.v20), /before the ROMFS/);
  refused(() => checkPatchedImage(v.patchedImage, app, b.verify, v.codePatches, v.romCode), /verification/);
});

test('v21: ico28 holds the 24 new glyphs at U+E129..U+E140, the first 41 as v20; the viewer\'s ROMFS reader finds every file', async () => {
  const { fwGlyph } = await import('../src/fwfont.js');
  const { GLYPHS, ICO28_V20_COUNT } = await import('../tools/fw/glyphs.mjs');
  const { romfsFiles, parseFont } = await import('../src/viewer/romfs.js');
  const { gunzipSync } = await import('node:zlib');
  assert.equal(ICO28_V20_COUNT, 41);
  assert.deepEqual(GLYPHS.slice(41).map((g) => g[0]), ['moon', 'door', 'lock', 'flame', 'thermometer', 'fan', 'blinds', 'plug', 'search', 'heart', 'list', 'cast', 'mic', 'radio', 'podcast', 'film',
    'battery', 'wifi', 'warning', 'info', 'clock', 'calendar', 'cloud', 'rain']);
  assert.deepEqual(['lbrestore', 'moon', 'rain'].map((n) => fwGlyph(n)), ['e128', 'e129', 'e140']);
  const bj = JSON.parse(rd('v21/build.json'));
  assert.deepEqual(bj.ico28.added.map((x) => x.code), Array.from({ length: 24 }, (_, i) => '#' + (0xe129 + i).toString(16)));
  const f21 = romfsFiles(rd('v21/neeo_release.bin')), f20 = romfsFiles(rd('v20/neeo_release.bin'));
  assert.deepEqual(Object.keys(f21).sort(), Object.keys(f20).sort());
  for (const k of Object.keys(f20)) if (k !== '/fonts/ico28.font.gz') assert.ok(f21[k].equals(f20[k]), k);
  const a = parseFont(gunzipSync(f21['/fonts/ico28.font.gz'])), o = parseFont(gunzipSync(f20['/fonts/ico28.font.gz']));
  assert.equal(Object.keys(a.glyphs).length, 65); assert.equal(Object.keys(o.glyphs).length, 41);
  assert.equal(a.h, 29); assert.equal(a.sp, o.sp);
  for (let cp = 0xe129; cp <= 0xe140; cp++) assert.equal(a.glyphs[cp]?.[0], 28, cp.toString(16));
});

test('v21 glyphs only on v21: a build without one draws its stand-in (one of the first 38)', async () => {
  const { fwGlyphFor, glyphSince, GLYPH_STANDIN, fwGlyph } = await import('../src/fwfont.js');
  const { GLYPHS, ICO28_V5_COUNT } = await import('../tools/fw/glyphs.mjs');
  const first = new Set(GLYPHS.slice(0, ICO28_V5_COUNT).map((g) => g[0]));
  for (const [n] of GLYPHS.slice(ICO28_V5_COUNT)) { assert.ok(first.has(GLYPH_STANDIN[n]), n); fwGlyph(GLYPH_STANDIN[n]); }
  assert.deepEqual(['play', 'sofa', 'moon'].map(glyphSince), [2, 6, 21]);
  assert.equal(fwGlyphFor('moon', 20), 'scene'); assert.equal(fwGlyphFor('moon', 21), 'moon'); assert.equal(fwGlyphFor('moon', 0), 'scene');
  assert.equal(fwGlyphFor('warning', 22), 'warning'); assert.equal(fwGlyphFor('rain', 6), 'sun');
  assert.equal(fwGlyphFor('sofa', 5), 'scene'); assert.equal(fwGlyphFor('sofa', 6), 'sofa'); assert.equal(fwGlyphFor('sofa', 20), 'sofa');
  assert.equal(fwGlyphFor('play', 0), 'play'); assert.equal(fwGlyphFor('not-a-glyph', 0), 'not-a-glyph');
});

test('manifestWithVersion: only <v> changes; rcrc, bcrc, paths, crc, empty <rec> and <git> stay; bad versions refused', () => {
  const out = manifestWithVersion(xml, '0.54.10');
  assert.equal(out.replace('<v>0.54.10</v>', `<v>${STOCK.version}</v>`), xml);
  const m = parseManifest(out);
  assert.equal(m.v, '0.54.10'); assert.equal(m.rcrc, STOCK.recovery.crc); assert.equal(m.bcrc, STOCK.bootloader.crc);
  assert.equal(manifestWithVersion(xml, STOCK.version), xml);
  assert.equal(manifestWithVersion(out, STOCK.version), xml);
  for (const bad of ['0.54', '0.54.128', '1.2.3.4', 'x', '', null, '0.54.10<rec>1</rec>']) refused(() => manifestWithVersion(xml, bad), /version/);
  refused(() => manifestWithVersion(xml.replace('<rec></rec>', '<rec>1</rec>'), '0.54.10'), /expected form/);
  refused(() => manifestWithVersion(xml.replace('<git></git>', '<git>d91faab1</git>'), '0.54.10'), /expected form/);
  assert.ok(goodVersion('0.54.10') && goodVersion('0.53.8') && !goodVersion('0.54.200'));
});
