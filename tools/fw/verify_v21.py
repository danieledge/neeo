"""Offline verification of data/firmware/v21/neeo_release.bin (build_v21.py). Exit code 0 only if every check passes;
writes data/firmware/v21/verify.json in the form src/fwpatch.js loadPatched() / fwGate expect.

  1. against v20: v20 is the built and verified one; same length, header shape and version bytes; every byte before
     the ROMFS is v20's bar the header cksum and the version slot ("0.54.21"); every byte after the stock ROMFS end is
     v20's; v17..v20's code in the ROMFS region (P39, P42, P44, P46) byte for byte at the same addresses.
  2. the ROMFS: magic, node count, the stock size field; the same tree, node order and node metadata as v20 (only
     offsets and sizes move); every directory and file 32-aligned, inside the stock ROMFS bytes, overlapping no other
     and not the code; every byte of the region that is neither the header, the node table, a directory, a file nor the
     code is zero; every file but ico28 byte-identical to v20's; src/viewer/romfs.js reads the same files.
  3. ico28: v6..v20's gzip header; 65 glyphs, the same box (29 rows), size 28, spacing 3, no kerning, U+E100..U+E140 in
     order; the first 41 byte-identical to v20's; the 24 new ones 28 wide, inked, last row empty and equal to a fresh
     render (tools/fw/icons.mjs); unpacked it stays in the 65 536-byte slot class, as v6..v20's.
  4. src/fwpatch.js: CODE_PATCHES.v21 = v20's pins with P21's new bytes; ROM_CODE.v21 = ROM_CODE.v20; FW_BUILDS.v21,
     FW_VERSIONS.v21; stock + the v21 pins = v21 from byte 4 to the ROMFS.
  5. verify_v20.py run on the v21 image (a scratch copy of the folders): exactly the checks that compare the ROMFS or
     the version with v19 / v20 fail (EXPECTED_FAIL); every other one passes, the emulation of v20's code included.
  6. stock recovery and bootloader unchanged; the folder holds only the image and its json.

usage: python3 tools/fw/verify_v21.py
"""
import sys, os, re, io, json, gzip, struct, hashlib, subprocess, tempfile, shutil, contextlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum, al
import neeofont as nf
import build_v21 as B
import build_v17 as B17, build_v18 as B18, build_v19 as B19, build_v20 as B20

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
V21 = os.path.join(FW, 'v21')
BASE, FLASH_END = 0x080E0000, 0x08200000
RECOVERY_SHA = 'd96322d458218cf88d7c234c689ed8995887c479fe8c6ad05a214e51959697f4'
BOOT_SHA = '84127e5750abbcdb48bc7e1df8d8b5b8eb7f34cdca035e55fd0263d729a30e47'
NEW = list(range(0xE129, 0xE141))
# verify_v20 on the v21 image: the checks that must fail, and only these (as patterns: one name carries a count). Each
# compares the ROMFS or the version slot with v19 or v20, which v21 changes by design.
EXPECTED_FAIL = [
    r"v20: the ROMFS is v19's \(table and every file\); everything after the stock ROMFS end too",
    r'v20: the \d+ differing bytes are all inside the five sites',
    r"v20: v19's bytes put back give v19",
    r'v20: the version slot reads "0\.54\.20"',
    r'v20: stock with the v20 pins equals v20 from byte 4 to the ROMFS',
]
results = []


def check(name, ok, detail=''):
    results.append([name, bool(ok)])
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))
    return ok


def run_v20_verifier(new, meta):
    """verify_v20.main() with data/firmware as a scratch copy whose v20 folder holds the v21 image (and a build.json
    naming its crc and sha256). -> its results."""
    import verify_v17 as V17
    import verify_v20 as V20
    tmp = tempfile.mkdtemp(prefix='verify-v21-')
    try:
        for d in os.listdir(FW):
            if d not in ('v20', 'v21'):
                os.symlink(os.path.join(FW, d), os.path.join(tmp, d))
        os.mkdir(os.path.join(tmp, 'v20'))
        open(os.path.join(tmp, 'v20', 'neeo_release.bin'), 'wb').write(new)
        m = json.load(open(os.path.join(FW, 'v20', 'build.json')))
        m['crc'], m['sha256'] = meta['crc'], meta['sha256']
        json.dump(m, open(os.path.join(tmp, 'v20', 'build.json'), 'w'))
        got = []
        V20.FW, V20.V20, V20.results, V17.results = tmp, os.path.join(tmp, 'v20'), got, got
        V20.check = V17.check
        with contextlib.redirect_stdout(io.StringIO()):
            V20.main()
        return got
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    v20 = open(os.path.join(FW, 'v20', 'neeo_release.bin'), 'rb').read()
    new = open(os.path.join(V21, 'neeo_release.bin'), 'rb').read()
    meta = json.load(open(os.path.join(V21, 'build.json')))
    si, bi, ni = Image(stock), Image(v20), Image(new)
    ro = si.rom_off
    region = B.SLACK_END - BASE - ro
    lo, hi = B.CODE_LO - BASE, B.CODE_HI - BASE
    vs = B.VSLOT - BASE
    print('== v21 (= v20 + ico28 with 65 glyphs, "0.54.21")')

    # ── 1. against v20 ─────────────────────────────────────────────────────────────────────────────────────────────
    v20v = json.load(open(os.path.join(FW, 'v20', 'verify.json')))
    check('v21: base is the built and verified v20 (sha256, crc 0x056207bb)', hashlib.sha256(v20).hexdigest() == B.BASE_SHA
          and cksum(v20) == B.BASE_CRC and v20v['passed'] and v20v['sha256'] == B.BASE_SHA)
    sys_ck = int(subprocess.run(['cksum', os.path.join(V21, 'neeo_release.bin')], capture_output=True, text=True).stdout.split()[0])
    check('v21: file cksum: own code = cksum(1) = build.json', cksum(new) == sys_ck == int(meta['crc'], 16), f'0x{sys_ck:08x}')
    known = {}
    for d in os.listdir(FW):
        f = os.path.join(FW, d, 'build.json')
        if d != 'v21' and os.path.exists(f):
            known[int(json.load(open(f))['crc'], 16)] = d
    known[cksum(stock)] = 'stock'
    check('v21: file cksum differs from stock and every other build on this machine', sys_ck not in known, f'{len(known)} known')
    check('v21: sha256 = build.json', hashlib.sha256(new).hexdigest() == meta['sha256'])
    check('v21: header: cksum of the payload and payload length; version bytes 0.53.8', ni.header_ok() and new[8:12] == v20[8:12] == bytes([0, 53, 8, 0]))
    check('v21: same length as v20 and stock; fits the flash slot', len(new) == len(v20) == len(stock) and BASE + len(new) <= FLASH_END, str(len(new)))
    check('v21: ROMFS at the same offset as stock and v20', ni.rom_off == bi.rom_off == ro, hex(ro))
    check('v21: the version slot reads "0.54.21" (v20: "0.54.20")', new[vs:vs + 8] == B.NEW_VERSION and v20[vs:vs + 8] == B.OLD_VERSION
          and meta['app_version'] == '0.54.21')
    diff = [i for i in range(4, ro) if new[i] != v20[i]]
    check('v21: before the ROMFS every byte is v20\'s (code, vector table) bar the header cksum and the version slot',
          all(vs <= i < vs + 8 for i in diff) and new[:4] != v20[:4], f'{len(diff)} bytes differ')
    check('v21: every byte after the stock ROMFS end equals v20 (and stock)', new[ro + region:] == v20[ro + region:] == stock[ro + region:])
    check('v21: v17\'s P39, v18\'s P42, v19\'s P44 and v20\'s P46 byte for byte at 0x081CA000..0x081CA56C, as v20',
          new[lo:hi] == v20[lo:hi] == B17.CODE_BYTES + B18.CODE_BYTES + B19.CODE_BYTES + B20.CODE_BYTES and B.CODE_HI == B20.CODE_END)

    # ── 2. the ROMFS ───────────────────────────────────────────────────────────────────────────────────────────────
    rn, rb = ni.romfs(), bi.romfs()
    hdr = struct.unpack_from('<IIII16s', new, ro)
    check('v21: ROMFS header: magic, node count, dev, name as v20; the size field stock\'s',
          hdr == struct.unpack_from('<IIII16s', v20, ro) and hdr[2] == si.rom_size, f'{hdr[1]} nodes, size {hdr[2]}')
    meta_of = lambda r: [(nd.mode, nd.nlink, nd.uid, nd.gid, nd.ctime, nd.entries) for nd in r.nodes]
    check('v21: ROMFS tree, node order and node metadata (mode, links, owner, time, directory entries) as v20',
          meta_of(rn) == meta_of(rb), f'{len(rn.nodes)} nodes')
    spans = sorted((nd.offset, nd.offset + nd.size, i) for i, nd in enumerate(rn.nodes))
    table_end = 32 + 32 * len(rn.nodes)
    ok = all(s % 32 == 0 for s, _, _ in spans) and spans[0][0] >= al(table_end) and spans[-1][1] <= region \
        and all(a[1] <= b[0] for a, b in zip(spans, spans[1:])) and not any(s < hi - ro and e > lo - ro for s, e, _ in spans)
    check('v21: every directory and file 32-aligned, after the node table, inside the stock ROMFS bytes, no two overlapping, '
          'none overlapping the code', ok, f'last ends {spans[-1][1]} of {region}')
    used = bytearray(region)
    for s, e, _ in spans:
        used[s:e] = b'\1' * (e - s)
    used[:table_end] = b'\1' * table_end
    used[lo - ro:hi - ro] = b'\1' * (hi - lo)
    check('v21: every other byte of the ROMFS region is zero', not any(new[ro + i] for i in range(region) if not used[i]),
          f'{region - sum(used)} free bytes')
    fn, fb = rn.files(), rb.files()
    check('v21: same file list as v20', sorted(fn) == sorted(fb), f'{len(fn)} files')
    other = [p for p in fb if p != B.FONT]
    check('v21: every ROMFS file but /fonts/ico28.font.gz byte-identical to v20', all(fn.get(p) == fb[p] for p in other), f'{len(other)} files')
    after = sorted(p for p, i, nd in rn.walk() if nd.offset >= hi - ro)
    check('v21: build.json names the files after the code and the room left', after == meta['romfs']['after_code']
          and meta['romfs']['free_after'] == region - spans[-1][1], f"{after}, {meta['romfs']['free_after']} B free")
    js = subprocess.run(['node', '--input-type=module', '-e',
                         "import { romfsFiles } from './src/viewer/romfs.js'; import { readFileSync } from 'node:fs'; "
                         "import { createHash } from 'node:crypto'; const f = romfsFiles(readFileSync(process.argv[1])); "
                         "console.log(JSON.stringify(Object.fromEntries(Object.entries(f).map(([k, v]) => [k, createHash('sha256').update(v).digest('hex')]))))",
                         os.path.join(V21, 'neeo_release.bin')], cwd=ROOT, capture_output=True, text=True)
    vfiles = json.loads(js.stdout) if js.returncode == 0 else {}
    check('v21: src/viewer/romfs.js (the designer\'s fonts) reads the same files with the same bytes',
          vfiles == {p: hashlib.sha256(d).hexdigest() for p, d in fn.items()}, js.stderr[-200:])

    # ── 3. ico28 ───────────────────────────────────────────────────────────────────────────────────────────────────
    gz, gz0 = fn[B.FONT], fb[B.FONT]
    nm = len('ico28.font') + 1
    check('v21: ico28 gzip header as v20\'s (deflate, name ico28.font, same mtime, OS) and a good crc and length',
          gz[:10 + nm] == gz0[:10 + nm] and len(gzip.decompress(gz)) == struct.unpack_from('<I', gz, len(gz) - 4)[0])
    raw, raw0 = gzip.decompress(gz), gzip.decompress(gz0)
    f, f0 = nf.parse(raw), nf.parse(raw0)
    check('v21: ico28 has 65 glyphs, v20 41; same box (29 rows), size 28, spacing 3, no kerning',
          f['n'] == 65 and f0['n'] == 41 and (f['h'], f['size'], f['sp'], f['kn']) == (f0['h'], f0['size'], f0['sp'], 0) == (29, 28, 3, 0))
    check('v21: ico28 code points U+E100..U+E140 in order', f['order'] == list(range(0xE100, 0xE141)))
    check('v21: ico28 first 41 glyphs (code point, width, bitmap) byte-identical to v20\'s',
          f['order'][:41] == f0['order'] and all(f['glyphs'][c] == f0['glyphs'][c] for c in f0['order']))
    check('v21: ico28 unpacked is 53 385 B: still the 65 536-byte slot class (v6..v20: 33 681 B, the same class)',
          32768 < len(raw0) < len(raw) <= 65536, f'{len(raw0)} -> {len(raw)}')
    names, bm = B.render()
    want = [(x['code'], x['name']) for x in meta['ico28']['added']]
    check('v21: build.json names the 24 new glyphs U+E129..U+E140 as tools/fw/glyphs.mjs does',
          want == [('#%x' % c, names[c - 0xE100]) for c in NEW] and len(names) == 65)
    bad = []
    for cp in NEW:
        w, b = f['glyphs'][cp]
        ink = sum(1 for x in b if x > 128)
        if not (w == 28 and ink > 40 and b[28 * 28:] == bytes(28) and b[:28 * 28] == bm[cp - 0xE100]):
            bad.append(f'{cp:x} {names[cp - 0xE100]} ink {ink}')
    check('v21: ico28 U+E129..U+E140: each 28 wide, inked (over 40 px past half), last row empty, equal to a fresh render of its SVG',
          not bad, '; '.join(bad))

    # ── 4. pins ────────────────────────────────────────────────────────────────────────────────────────────────────
    js = subprocess.run(['node', '-e', "import('./src/fwpatch.js').then(m => console.log(JSON.stringify({p: m.CODE_PATCHES, r: m.ROM_CODE, "
                         "v: m.FW_VERSIONS, b: m.FW_BUILDS})))"], cwd=ROOT, capture_output=True, text=True)
    try:
        J = json.loads(js.stdout)
    except ValueError:
        J = None
    if check('v21: src/fwpatch.js loads', J is not None, js.stderr[-300:]):
        p20, p21 = J['p'].get('v20', []), J['p'].get('v21', [])
        want = [dict(p, new=B.NEW_VERSION.hex()) if p['at'] == vs else p for p in p20]
        check('v21: CODE_PATCHES.v21 = v20\'s pins with P21\'s new bytes ("0.54.21")',
              [(p['at'], p['old'], p['new']) for p in p21] == [(p['at'], p['old'], p['new']) for p in want] and any(p['at'] == vs for p in p20))
        check('v21: ROM_CODE.v21 = ROM_CODE.v20 (P39, P42, P44, P46), every byte',
              [(p['at'], p['new']) for p in J['r'].get('v21', [])] == [(p['at'], p['new']) for p in J['r'].get('v20', [])] != [])
        check('v21: FW_BUILDS.v21 = \'v21\', FW_VERSIONS.v21 = \'0.54.21\'', J['b'].get('v21') == 'v21' and J['v'].get('v21') == B.VERSION)
        img = bytearray(stock[:ro])
        for p in p21:
            img[p['at']:p['at'] + len(p['old']) // 2] = bytes.fromhex(p['new'])
        check('v21: stock with the v21 pins equals v21 from byte 4 to the ROMFS', bytes(img[4:]) == new[4:ro])
        ok = all(not (p['at'] < ro + s + (e - s) and p['at'] + len(p['new']) // 2 > ro + s) for p in J['r'].get('v21', []) for s, e, _ in spans)
        check('v21: no ROMFS directory or file overlaps the ROM_CODE pins', ok)

    # ── 5. v20's verifier on the v21 image ─────────────────────────────────────────────────────────────────────────
    r20 = run_v20_verifier(new, meta)
    failed = [x for x, ok in r20 if not ok]
    n20 = len(v20v['checks'])
    match = len(failed) == len(EXPECTED_FAIL) and all(re.fullmatch(p, x) for p, x in zip(EXPECTED_FAIL, failed))
    check(f'v21: verify_v20 on v21: all {n20} checks ran; {len(r20) - len(failed)} pass (the emulation of v20\'s code included); '
          f'the {len(EXPECTED_FAIL)} that fail are exactly those that compare the ROMFS or the version with v19 / v20',
          len(r20) == n20 and match, ' | '.join(failed) if not match else 'as expected')

    # ── 6. recovery / bootloader / folder ──────────────────────────────────────────────────────────────────────────
    sh = lambda f: hashlib.sha256(open(os.path.join(FW, 'stock', f), 'rb').read()).hexdigest()
    check('v21: stock recovery and bootloader files unchanged (pinned sha256)', sh('recovery_release.bin') == RECOVERY_SHA and sh('bootloader_release.bin') == BOOT_SHA)
    check('data/firmware/v21 holds only the app image and its json (no recovery or bootloader)',
          set(os.listdir(V21)) <= {'neeo_release.bin', 'build.json', 'verify.json'})

    bad = [x for x, ok in results if not ok]
    print(f'v21: {len(results) - len(bad)} of {len(results)} checks passed' + (f'; FAILED: {bad}' if bad else ''))
    json.dump(dict(passed=not bad, checks=results, base_checks=r20, base_failed_by_design=EXPECTED_FAIL, crc=meta['crc'],
                   sha256=hashlib.sha256(new).hexdigest()), open(os.path.join(V21, 'verify.json'), 'w'), indent=1)
    return not bad


if __name__ == '__main__':
    sys.exit(0 if main() else 1)
