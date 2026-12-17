"""Offline verification of data/firmware/v6/neeo_release.bin (build_v6.py). Exit code 0 only if every check passes;
writes data/firmware/v6/verify.json in the form src/fwpatch.js loadPatched()/fwGate expect.

  1. against v5: same length and version; every byte outside the ROMFS region equals v5 except the 4-byte header
     cksum; the free tail of the region is zero; stock before the ROMFS except the pinned code sites.
  2. the ROMFS: same tree, node metadata and file list as v5; every file but /fonts/ico28.font.gz byte-identical.
  3. ico28: parses as the firmware loader reads it; 41 glyphs, same box, size, spacing, no kerning; the first 38
     (code point, width, bitmap) byte-identical to v5's; the 3 new ones at U+E126..E128, 28 wide, inked, inside the box,
     and equal to a fresh render of their SVGs (tools/fw/icons.mjs); gzip header shaped as v5's.
  4. src/fwpatch.js: CODE_PATCHES.v6 = CODE_PATCHES.v5; FW_BUILDS.v6 = 'v6'.
  5. recovery and bootloader files are the stock ones; the folder holds only the image and its json.
  6. verify_v5.py run on the v6 image (in a scratch copy of the folders), and through it verify_v4, v3 and v2: at every
     level exactly the pinned checks fail that compare the whole image or the ROMFS with that level's base, or count
     ico28's 38 glyphs (EXPECTED_FAIL); every other check (code sites, disassembly, emulation, pins) passes.

usage: python3 tools/fw/verify_v6.py
"""
import sys, os, json, gzip, struct, hashlib, subprocess, tempfile, shutil, io, contextlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
import neeofont as nf
import build_v6 as B

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
V6 = os.path.join(FW, 'v6')
BASE, FLASH_END = 0x080E0000, 0x08200000
RECOVERY_SHA = 'd96322d458218cf88d7c234c689ed8995887c479fe8c6ad05a214e51959697f4'
BOOT_SHA = '84127e5750abbcdb48bc7e1df8d8b5b8eb7f34cdca035e55fd0263d729a30e47'
KNOWN_CRCS = {0x1e6eea06: 'stock', 0xce2af7cf: 'v2', 0x3b1613b5: 'v3', 0xb11fc2c5: 'v4', 0x8a980ea2: 'v5', 0x0091dfd2: 'v3w'}
NEW = [(0xE126, 'sofa'), (0xE127, 'lbpause'), (0xE128, 'lbrestore')]
# The chain of verifiers v5 -> v4 -> v3 -> v2 run on the v6 image: the checks each must fail, and only these. All are
# by design: each compares the whole image or the ROMFS with its own base (v6 changes ico28 in the ROMFS), or is a
# "the base verifier's other checks all pass" roll-up of such a failure, or (v2) counts ico28's glyphs (38 there).
EXPECTED_FAIL = {
    'v5': ['v5: ROMFS and everything after it byte-identical to v4',
           'v5: bytes differing from v4: only inside the three v5 sites and the 4-byte header cksum',
           'v5: undoing the three v5 patches and the header gives v4 byte for byte',
           'v5: the 32 verify_v4 checks that do not compare code at the v4 sites only all pass'],
    'v4': ['ROMFS and everything after it byte-identical to v3',
           'bytes differing from v3: only inside the four v4 sites and the 4-byte header cksum',
           'undoing the four v4 patches and the header gives v3 byte for byte',
           'before the ROMFS: stock except the v3 and v4 sites (and the header cksum)',
           'the 20 v3 checks that do not compare code with v2/stock at the v3 sites only all pass on v4 (this includes every verify_v2 check bar the one v3 already replaces)'],
    'v3': ['ROMFS and everything after it byte-identical to v2',
           'bytes differing from v2: only inside the patch sites and the 4-byte header cksum',
           'undoing the five patches and the header gives v2 byte for byte',
           'before the ROMFS: stock except the pinned patch sites (and the header cksum)',
           'the 39 v2 checks that do not compare code with stock all pass on v3'],
    'v2': ['every byte before the ROMFS is stock, bar the 4-byte header cksum',
           'ico28: all glyphs from U+E100, each with ink; ico40: the first 12',
           "the eight fonts v1 (installed) shares with v2 unpack to exactly v1's bytes"],
}
results = []


def check(name, ok, detail=''):
    results.append((name, bool(ok)))
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))


def base_verifier(new, meta):
    """verify_v5.verify('v5') on the v6 image: data/firmware as a scratch copy whose v5 folder holds v6."""
    import verify_v5 as V5
    tmp = tempfile.mkdtemp(prefix='verify-v6-')
    try:
        for d in os.listdir(FW):
            if d != 'v5':
                os.symlink(os.path.join(FW, d), os.path.join(tmp, d))
        os.mkdir(os.path.join(tmp, 'v5'))
        open(os.path.join(tmp, 'v5', 'neeo_release.bin'), 'wb').write(new)
        m5 = json.load(open(os.path.join(FW, 'v5', 'build.json')))
        m5['crc'] = meta['crc']
        json.dump(m5, open(os.path.join(tmp, 'v5', 'build.json'), 'w'))
        V5.FW, V5.results = tmp, []
        log = io.StringIO()
        with contextlib.redirect_stdout(log):
            V5.verify('v5')
        return V5.results
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    v5 = open(os.path.join(FW, 'v5', 'neeo_release.bin'), 'rb').read()
    new = open(os.path.join(V6, 'neeo_release.bin'), 'rb').read()
    meta = json.load(open(os.path.join(V6, 'build.json')))
    si, bi, ni = Image(stock), Image(v5), Image(new)
    a, region = si.rom_off, si.rom_used
    print('== v6 (= v5 + ico28 with 41 glyphs)')

    # ── 1. against v5 ──────────────────────────────────────────────────────────────────────────────────────────────
    v5v = json.load(open(os.path.join(FW, 'v5', 'verify.json')))
    check('v6: base is the built and verified v5 (sha256, crc 0x8a980ea2)', hashlib.sha256(v5).hexdigest() == B.BASE_SHA
          and cksum(v5) == B.BASE_CRC and v5v['passed'] and v5v['sha256'] == B.BASE_SHA)
    sys_ck = int(subprocess.run(['cksum', os.path.join(V6, 'neeo_release.bin')], capture_output=True, text=True).stdout.split()[0])
    check('v6: file cksum: own code = cksum(1) = build.json', cksum(new) == sys_ck == int(meta['crc'], 16), f'0x{sys_ck:08x}')
    check('v6: file cksum differs from stock, v2, v3, v4, v5 and v3w', sys_ck not in KNOWN_CRCS)
    check('v6: sha256 = build.json', hashlib.sha256(new).hexdigest() == meta['sha256'])
    check('v6: header: cksum of the payload and payload length', ni.header_ok(), f'0x{ni.hcrc:08x} len {ni.hlen}')
    check('v6: version bytes 0.53.8, same as stock and v5', new[8:12] == v5[8:12] == stock[8:12] == bytes([0, 53, 8, 0]))
    check('v6: same length as v5 and stock; fits the flash slot', len(new) == len(v5) == len(stock) and BASE + len(new) <= FLASH_END, str(len(new)))
    check('v6: ROMFS at the same offset as stock and v5', ni.rom_off == bi.rom_off == a, hex(a))
    check('v6: every byte before the ROMFS equals v5 (code, vector table, version), bar the 4-byte header cksum',
          new[4:a] == v5[4:a] and new[:4] != v5[:4])
    check('v6: every byte after the ROMFS region equals v5 (and stock)', new[a + region:] == v5[a + region:] == stock[a + region:])
    diff = [i for i in range(len(new)) if new[i] != v5[i]]
    check('v6: bytes differing from v5: only the header cksum and inside the ROMFS region',
          all(i < 4 or a <= i < a + region for i in diff), f'{len(diff)} bytes differ')
    check('v6: ROMFS fits its region; the rest of the region is zero', ni.rom_used <= region and not any(new[a + ni.rom_used:a + region]),
          f'{region - ni.rom_used} bytes free')
    check('v6: ROMFS size field as stock and v5', struct.unpack_from('<I', new, a + 8) == struct.unpack_from('<I', v5, a + 8) == (si.rom_size,))
    import verify_v5 as V5
    js = subprocess.run(['node', '--input-type=module', '-e',
                         "import { CODE_PATCHES, FW_BUILDS } from './src/fwpatch.js'; "
                         "console.log(JSON.stringify({ p: CODE_PATCHES.v6, p5: CODE_PATCHES.v5, b: FW_BUILDS.v6 }))"],
                        cwd=ROOT, capture_output=True, text=True)
    pins = json.loads(js.stdout) if js.returncode == 0 else {'p': None, 'p5': [], 'b': None}
    pinned = set()
    for p in pins['p'] or []:
        pinned |= set(range(p['at'], p['at'] + len(p['old']) // 2))
    check('v6: before the ROMFS: stock except the pinned code sites (and the header cksum)',
          all(new[i] == stock[i] or i in pinned for i in range(4, a)), f'{len(pinned)} pinned bytes')

    # ── 2. the ROMFS ───────────────────────────────────────────────────────────────────────────────────────────────
    rn, rb = ni.romfs(), bi.romfs()
    meta_of = lambda r: [(nd.mode, nd.nlink, nd.uid, nd.gid, nd.ctime, nd.entries) for nd in r.nodes]
    check('v6: ROMFS tree, node order and node metadata (mode, links, owner, time, directory entries) as v5',
          meta_of(rn) == meta_of(rb), f'{len(rn.nodes)} nodes')
    fn, fb = rn.files(), rb.files()
    check('v6: same file list as v5', sorted(fn) == sorted(fb), f'{len(fn)} files')
    other = [p for p in fb if p != B.FONT]
    check('v6: every ROMFS file but /fonts/ico28.font.gz byte-identical to v5', all(fn.get(p) == fb[p] for p in other), f'{len(other)} files')
    check('v6: hard links kept (normallight = normal, largelight = large)',
          all(dict((p, i) for p, i, _ in rn.walk())[f'/fonts/{x}light.font.gz'] == dict((p, i) for p, i, _ in rn.walk())[f'/fonts/{x}.font.gz']
              and nd.nlink == 2 for x in ('normal', 'large') for nd in [rn.nodes[dict((p, i) for p, i, _ in rn.walk())[f'/fonts/{x}.font.gz']]]))

    # ── 3. ico28 ───────────────────────────────────────────────────────────────────────────────────────────────────
    gz, gz5 = fn[B.FONT], fb[B.FONT]
    nm = len('ico28.font') + 1
    check('v6: ico28 gzip header as v5\'s (deflate, name ico28.font, same mtime, OS) and a good crc and length',
          gz[:10 + nm] == gz5[:10 + nm] and len(gzip.decompress(gz)) == struct.unpack_from('<I', gz, len(gz) - 4)[0])
    raw, raw5 = gzip.decompress(gz), gzip.decompress(gz5)
    f, f5 = nf.parse(raw), nf.parse(raw5)
    check('v6: ico28 has 41 glyphs, v5 38; same box (29 rows), size 28, spacing and no kerning',
          f['n'] == 41 and f5['n'] == 38 and (f['h'], f['size'], f['sp'], f['kn']) == (f5['h'], f5['size'], f5['sp'], 0) == (29, 28, f5['sp'], 0),
          f"h {f['h']} sp {f['sp']}")
    check('v6: ico28 code points U+E100..U+E128 in order', f['order'] == list(range(0xE100, 0xE100 + 41)))
    check('v6: ico28 first 38 glyphs (code point, width, bitmap) byte-identical to v5\'s',
          f['order'][:38] == f5['order'] and all(f['glyphs'][c] == f5['glyphs'][c] for c in f5['order']))
    n = f['n']
    check('v6: ico28 file: bitmaps of the first 38 at the same place relative to the bitmap area as v5',
          raw[20 + 6 * n + 2 * n:20 + 6 * n + 2 * n + 38 * 28 * 29] == raw5[20 + 6 * 38 + 2 * 38:20 + 6 * 38 + 2 * 38 + 38 * 28 * 29])
    _, bm = B.render()
    for cp, name in NEW:
        w, b = f['glyphs'][cp]
        ink = sum(1 for x in b if x > 128)
        check(f'v6: ico28 #{cp:x} {name}: 28 wide, inked, last row empty, equal to a fresh render of its SVG',
              w == 28 and ink > 40 and b[28 * 28:] == bytes(28) and b[:28 * 28] == bm[cp - 0xE100], f'{ink} px over half')
    check('v6: build.json names the three new glyphs and their code points',
          [(x['code'], x['name']) for x in meta['ico28']['added']] == [('#%x' % c, n) for c, n in NEW])

    # ── 4. pins ────────────────────────────────────────────────────────────────────────────────────────────────────
    check('v6: src/fwpatch.js CODE_PATCHES.v6 = CODE_PATCHES.v5 (12 pins); FW_BUILDS.v6 = v6',
          pins['p'] is not None and pins['p'] == pins['p5'] and len(pins['p5']) == 12 and pins['b'] == 'v6', f"{len(pins['p'] or [])} pins")

    # ── 5. recovery / bootloader / folder ──────────────────────────────────────────────────────────────────────────
    sh = lambda f: hashlib.sha256(open(os.path.join(FW, 'stock', f), 'rb').read()).hexdigest()
    check('v6: stock recovery and bootloader files unchanged (pinned sha256)', sh('recovery_release.bin') == RECOVERY_SHA and sh('bootloader_release.bin') == BOOT_SHA)
    check('data/firmware/v6 holds only the app image and its json (no recovery or bootloader)',
          set(os.listdir(V6)) <= {'neeo_release.bin', 'build.json', 'verify.json'})

    # ── 6. v5's verifier on the v6 image ───────────────────────────────────────────────────────────────────────────
    rb5 = base_verifier(new, meta)
    import verify_v4 as V4, verify_v3 as V3, verify_v2 as V2   # the nested runs leave their results in these modules
    chain = {'v5': rb5, 'v4': V4.results, 'v3': V3.results, 'v2': V2.results}
    names5 = [x for x, _ in v5v['checks']]
    check(f'v6: all {len(names5)} verify_v5 checks ran on v6 (same list as v5\'s verify.json), and with them verify_v4, v3, v2',
          [x for x, _ in rb5] == names5 and all(chain[k] for k in chain), ' '.join(f'{k}:{len(r)}' for k, r in chain.items()))
    for k, r in chain.items():
        failed = [x for x, ok in r if not ok]
        check(f'v6: verify_{k} on v6: {len(r) - len(failed)} of {len(r)} pass; the {len(EXPECTED_FAIL[k])} that fail are exactly '
              'those that compare the image or the ROMFS with its base (or count 38 icons)',
              failed == EXPECTED_FAIL[k], ' | '.join(sorted(set(failed) ^ set(EXPECTED_FAIL[k]))) or 'as expected')

    bad = [x for x, ok in results if not ok]
    print(f'v6: {len(results) - len(bad)} of {len(results)} checks passed' + (f'; FAILED: {bad}' if bad else ''))
    json.dump(dict(passed=not bad, checks=results, base_checks=rb5, chain_failed_by_design=EXPECTED_FAIL, crc=meta['crc'], sha256=hashlib.sha256(new).hexdigest()),
              open(os.path.join(V6, 'verify.json'), 'w'), indent=1)
    return not bad


if __name__ == '__main__':
    sys.exit(0 if main() else 1)
