"""Offline verification of data/firmware/v10/neeo_release.bin (build_v10.py). Exit code 0 only if every check passes;
writes data/firmware/v10/verify.json in the form src/fwpatch.js loadPatched()/fwGate expect.

  1. against v9 (built and verified): same length, header version bytes (0.53.8) and ROMFS; the only differing bytes
     are the 8-byte version slot and the header cksum; the slot sits between the commit "d91faab1" and "Version %s".
  2. the new string: NUL terminated within its 8 bytes, three numbers 0..127, as the app's sscanf("%d.%d.%d") reads it;
     different from "0.53.8" (so a manifest of either version starts the update path on the other).
  3. every place in the code that loads the slot's address (literal pool words 0x081653D4) still points at it, and no
     word points into the middle of the slot (the string is only ever read from its start).
  4. src/fwpatch.js: FW_BUILDS.v10 = 'v10', FW_VERSIONS.v10 = the string, CODE_PATCHES.v10 = the v9 pins plus P21 only.
  5. the folder holds only the image and its json.

usage: python3 tools/fw/verify_v10.py
"""
import sys, os, re, json, struct, hashlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
import build_v10 as B

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
V10 = os.path.join(FW, 'v10')
results = []


def check(name, ok, detail=''):
    results.append([name, bool(ok)])
    print(('  ok   ' if ok else '  FAIL ') + name + (f'  [{detail}]' if detail and not ok else ''))
    return ok


def main():
    v9 = open(os.path.join(FW, 'v9', 'neeo_release.bin'), 'rb').read()
    new = open(os.path.join(V10, 'neeo_release.bin'), 'rb').read()
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    meta = json.load(open(os.path.join(V10, 'build.json')))
    v9v = json.load(open(os.path.join(FW, 'v9', 'verify.json')))
    o = B.SITE - B.BASE
    print('v10 against v9')
    check('v10: base is the built and verified v9', hashlib.sha256(v9).hexdigest() == B.BASE_SHA and cksum(v9) == B.BASE_CRC and v9v['passed'] and v9v['sha256'] == B.BASE_SHA)
    check('v10: sha256 and cksum = build.json', hashlib.sha256(new).hexdigest() == meta['sha256'] and '0x%08x' % cksum(new) == meta['crc'])
    ni, bi = Image(new), Image(v9)
    check('v10: header cksum and length right; header version bytes 0.53.8 as v9', ni.header_ok() and new[8:12] == v9[8:12] == bytes([0, 53, 8, 0]))
    check('v10: same length as v9; fits the flash slot', len(new) == len(v9) and B.BASE + len(new) <= 0x08200000)
    diff = [i for i in range(12, len(new)) if new[i] != v9[i]]
    check('v10: only bytes inside the 8-byte version slot differ from v9 (header cksum aside)', diff and all(o <= i < o + 8 for i in diff), str(diff[:10]))
    check('v10: ROMFS and everything after the code are v9\'s', new[bi.rom_off:] == v9[bi.rom_off:])
    check('v10: the slot is between the commit "d91faab1" and "Version %s", as in stock', stock[o - 12:o] == new[o - 12:o] == b'd91faab1\0\0\0\0' and new[o + 8:o + 18] == b'Version %s')
    s = new[o:o + 8]
    txt = s.split(b'\0')[0].decode('ascii', 'replace')
    m = re.fullmatch(r'(\d+)\.(\d+)\.(\d+)', txt)
    check(f'v10: the slot holds "{txt}", NUL terminated, three numbers 0..127', b'\0' in s and m and all(0 <= int(x) <= 127 for x in m.groups()) and txt == B.VERSION == meta['app_version'])
    check('v10: the version differs from stock\'s 0.53.8 (as numbers)', m and tuple(map(int, m.groups())) != (0, 53, 8))
    words = [i for i in range(0x1000, bi.rom_off - 3, 4) if struct.unpack_from('<I', new, i)[0] == B.SITE]
    inside = [i for i in range(0x1000, bi.rom_off - 3, 2) if B.SITE < struct.unpack_from('<I', new, i)[0] < B.SITE + 8]
    sw = [i for i in range(0x1000, bi.rom_off - 3, 4) if struct.unpack_from('<I', stock, i)[0] == B.SITE]
    check(f'v10: the code loads the slot by its start ({len(words)} literal words, as stock), nothing points into its middle', words == sw and len(words) >= 1 and not inside, f'{len(words)} {len(sw)} {inside[:4]}')
    js = open(os.path.join(ROOT, 'src', 'fwpatch.js')).read()
    pin = re.search(r"P\(0x853d4, '([0-9a-f]+)', '([0-9a-f]+)'", js)
    check('v10 src/fwpatch.js: FW_BUILDS.v10, FW_VERSIONS.v10 = the string, CODE_PATCHES.v10 = v9 pins + P21 (same bytes)',
          re.search(r"\bv10: 'v10'", js) and re.search(r"v10: '" + re.escape(B.VERSION) + "'", js)
          and 'CODE_PATCHES.v10 = sorted([...CODE_PATCHES.v9,' in js and pin and pin.group(1) == B.OLD.hex() and pin.group(2) == B.NEW.hex())
    check('v10: the folder holds only the image and its json', set(os.listdir(V10)) <= {'neeo_release.bin', 'build.json', 'verify.json'})
    bad = [x for x, ok in results if not ok]
    print(f'v10: {len(results) - len(bad)} of {len(results)} checks passed' + (f'; FAILED: {bad}' if bad else ''))
    json.dump(dict(passed=not bad, checks=results, crc=meta['crc'], sha256=hashlib.sha256(new).hexdigest()), open(os.path.join(V10, 'verify.json'), 'w'), indent=1)
    return not bad


if __name__ == '__main__':
    sys.exit(0 if main() else 1)
