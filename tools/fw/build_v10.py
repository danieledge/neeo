"""Build the v10 app image into data/firmware/v10/. Offline; serves, installs and writes nothing else.

v10 = v9 (build_v9.py, crc 0x23bbf7b1) plus one data pin (docs/FIRMWARE-V10.md):
  P21  0x081653D4 (file offset 0x853D4, 8 bytes): the app's compiled version string "0.53.8\\0\\0" -> "0.54.10\\0".
The app compares this string (sscanf %d.%d.%d, equality of all three) with a manifest's <v> and with guidata's
tr2version, and reports it as appversion. A build with its own version therefore takes NEEO's own update path
(download, backup-SRAM pending flag, restart, the bootloader installs the app) with no key presses, and stops by itself
once it runs (offered = running). The header version bytes stay 0.53.8 (the bootloader only needs them non-zero).
Everything else is v9's byte for byte; only the 4-byte header cksum is recomputed.

usage: python3 tools/fw/build_v10.py
"""
import sys, os, json, struct, hashlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
OUT = os.path.join(FW, 'v10')
BASE = 0x080E0000
STOCK_SHA = '41b3c82015990096f9c47997107ee6a111867b730b15b9af0cca514f49ae6c78'
BASE_DIR, BASE_SHA, BASE_CRC = 'v9', 'fb7d53b175880f62a803a179b7c3e9919c78773c893976322120d5d9a35a8950', 0x23bbf7b1
VERSION = '0.54.10'
SITE = 0x081653D4
OLD = b'0.53.8\0\0'
NEW = VERSION.encode('ascii') + b'\0' * (8 - len(VERSION))
EDITS = [('P21', SITE, OLD, NEW)]


def main():
    assert len(NEW) == 8 and NEW.endswith(b'\0') and all(0 <= int(x) <= 127 for x in VERSION.split('.'))
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    base = open(os.path.join(FW, BASE_DIR, 'neeo_release.bin'), 'rb').read()
    bverify = json.load(open(os.path.join(FW, BASE_DIR, 'verify.json')))
    assert hashlib.sha256(stock).hexdigest() == STOCK_SHA, 'stock app image is not the brain\'s'
    assert hashlib.sha256(base).hexdigest() == BASE_SHA and cksum(base) == BASE_CRC, 'v9 image is not the built v9'
    assert bverify['passed'] and bverify['sha256'] == BASE_SHA, 'v9 verify.json does not vouch for this v9'
    img = Image(base)
    out = bytearray(base)
    for pid, addr, old, new in EDITS:
        o = addr - BASE
        assert 0x1000 <= o and o + len(old) <= img.rom_off
        assert stock[o:o + len(old)] == old and base[o:o + len(old)] == old, f'{pid}: stock / v9 bytes are not {old!r}'
        assert stock[o - 12:o] == b'd91faab1\0\0\0\0' and stock[o + 8:o + 18] == b'Version %s', f'{pid}: not the version slot'
        out[o:o + len(new)] = new
    payload = bytes(out[12:])
    out[0:8] = struct.pack('<II', cksum(payload), len(payload))
    out = bytes(out)
    ni = Image(out)
    assert ni.header_ok() and out[8:12] == base[8:12] and len(out) == len(base)
    diff = [i for i in range(8, len(out)) if out[i] != base[i]]
    assert all(SITE - BASE <= i < SITE - BASE + 8 for i in diff), diff[:8]
    os.makedirs(OUT, exist_ok=True)
    open(os.path.join(OUT, 'neeo_release.bin'), 'wb').write(out)
    meta = dict(crc='0x%08x' % cksum(out), size=len(out), sha256=hashlib.sha256(out).hexdigest(), version=ni.version_str(),
                app_version=VERSION, base=dict(build=BASE_DIR, crc='0x%08x' % BASE_CRC, sha256=BASE_SHA),
                patches=[dict(id=p, addr='0x%08x' % a, file_offset='0x%05x' % (a - BASE), old=o.hex(), new=n.hex()) for p, a, o, n in EDITS])
    json.dump(meta, open(os.path.join(OUT, 'build.json'), 'w'), indent=1)
    print('built v10', meta['crc'], meta['size'], 'bytes; app version', VERSION, '; bytes changed', len(diff))
    return meta


if __name__ == '__main__':
    main()
