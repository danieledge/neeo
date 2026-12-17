"""Build the v4 app image into data/firmware/v4/. Offline; serves, installs and writes nothing else.

v4 = v3 (build_v3.py, crc 0x3b1613b5) plus the see-through widget patches from docs/FIRMWARE-V4.md:
  P9   the code P10 to P12 jump to, over __aeabi_ul2d / __aeabi_l2d (unreferenced libgcc code, 0x0815AC78, 96 bytes)
  P10  FillRect (0x08120C96): a see-through colour (alpha 0, value not 0: "#00RRGGBB", RRGGBB != 0) paints nothing
  P11  rounded box (0x08121602, button backgrounds): the same
  P12  dirty check (0x0811A294): a dirty widget whose background or active background is see-through asks for the
       firmware's full redraw and draws in the next frame (picture first), instead of repainting alone over itself
The patch bytes come from tools/fw/v4_patches.py (one source). Every site's old bytes are asserted against stock AND v3
before writing. The ROMFS, the version bytes (0.53.8), the five v3 patches and every other byte stay v3's; only the
4-byte header cksum is recomputed. The recovery and bootloader images are never read or written.
"""
import sys, os, json, struct, hashlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
import v4_patches as VP

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
OUT = os.path.join(FW, 'v4')
BASE = 0x080E0000
STOCK_SHA = '41b3c82015990096f9c47997107ee6a111867b730b15b9af0cca514f49ae6c78'
V3_SHA = 'acc4cd439ba284004f3a8d483103978753227fd4f01d8972697d975d50574a52'   # data/firmware/v3/build.json, verify.json
V3_CRC = 0x3b1613b5
PATCHES = VP.ORDER                                                          # P9 P10 P11 P12


def edits():
    """[(id, addr, old bytes, new bytes)] in address order; sites must not overlap."""
    return VP.edits()


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    v3 = open(os.path.join(FW, 'v3', 'neeo_release.bin'), 'rb').read()
    v3verify = json.load(open(os.path.join(FW, 'v3', 'verify.json')))
    assert hashlib.sha256(stock).hexdigest() == STOCK_SHA, 'stock app image is not the brain\'s'
    assert hashlib.sha256(v3).hexdigest() == V3_SHA and cksum(v3) == V3_CRC, 'v3 image is not the built v3'
    assert v3verify['passed'] and v3verify['sha256'] == V3_SHA, 'v3 verify.json does not vouch for this v3'
    img = Image(v3)
    assert img.header_ok() and img.version == bytes([0, 53, 8, 0])

    out = bytearray(v3)
    applied = []
    for pid, addr, old, new in edits():
        o = addr - BASE
        assert len(old) == len(new)
        assert 0x1000 <= o and o + len(old) <= img.rom_off, f'{pid} @{addr:#x}: not in the code area'
        assert stock[o:o + len(old)] == old, f'{pid} @{addr:#x}: stock bytes are not {old.hex()}'
        assert v3[o:o + len(old)] == old, f'{pid} @{addr:#x}: v3 bytes are not {old.hex()}'
        out[o:o + len(new)] = new
        applied.append(dict(id=pid, title=VP.P[pid][0], addr='0x%08x' % addr, file_offset='0x%05x' % o, old=old.hex(), new=new.hex()))
    payload = bytes(out[12:])
    out[0:8] = struct.pack('<II', cksum(payload), len(payload))    # header: cksum of the payload, payload length; version kept
    out = bytes(out)
    ni = Image(out)
    assert ni.header_ok() and out[8:12] == v3[8:12] and len(out) == len(v3)
    assert out[img.rom_off:] == v3[img.rom_off:], 'ROMFS (and everything after it) must be v3\'s'
    assert BASE + len(out) <= 0x08200000

    os.makedirs(OUT, exist_ok=True)
    open(os.path.join(OUT, 'neeo_release.bin'), 'wb').write(out)
    meta = dict(crc='0x%08x' % cksum(out), size=len(out), sha256=hashlib.sha256(out).hexdigest(), version=ni.version_str(),
                base=dict(build='v3', crc='0x%08x' % V3_CRC, sha256=V3_SHA),
                stock=dict(crc='0x%08x' % cksum(stock), sha256=STOCK_SHA, size=len(stock)),
                labels={k: '0x%08x' % v for k, v in VP.LAB.items()},
                patches=applied)
    json.dump(meta, open(os.path.join(OUT, 'build.json'), 'w'), indent=1)
    print('built', meta['crc'], meta['size'], 'bytes;', len(applied), 'edits:', ' '.join(PATCHES))


if __name__ == '__main__':
    main()
