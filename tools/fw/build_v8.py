"""Build the v8 app image into data/firmware/v8/. Offline; serves, installs and writes nothing else.

v8 = v7 (build_v7.py, crc 0xeb61216f) plus the dock patches from docs/FIRMWARE-V8.md:
  P18  cave over the unused head of __aeabi_frsub/fsub/fadd (0x0815B374, 88 bytes): POLL, WAKE and DOCK
  P19  guidata re-arm (0x080EB746, 4 bytes): bl POLL instead of movw r2,#30000: 250 ms on the dock, else 30 s
  P20  GUI_CALLBACK_ChangeScreen entry (0x080F4AEC, 4 bytes): b.w WAKE: on the dock and dark, the stock wake request
Both act only while the PowerManager is on the dock (state 2, 4 or 5) and gui_xml powerSaveTimeout is odd (e.g. "31");
with an even value (we serve "30") v8 behaves as v7.
The patch bytes come from tools/fw/v8_patches.py (one source). Every site's old bytes are asserted against stock AND the
base before writing; any difference aborts. The ROMFS, the version bytes (0.53.8) and every other byte stay v7's; only
the 4-byte header cksum is recomputed. The recovery and bootloader images are never read or written.

usage: python3 tools/fw/build_v8.py
"""
import sys, os, json, struct, hashlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
import v8_patches as VP

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
OUT = os.path.join(FW, 'v8')
BASE = 0x080E0000
STOCK_SHA = '41b3c82015990096f9c47997107ee6a111867b730b15b9af0cca514f49ae6c78'
BASE_DIR, BASE_SHA, BASE_CRC = 'v7', 'c2f5c6ffb71c493bb00faecedc41451863c223a408b95d0f0bc34c1a3f85f5f4', 0xeb61216f
PATCHES = VP.ORDER                                                          # P18 P19 P20


def edits():
    """[(id, addr, old bytes, new bytes)] in address order; sites must not overlap."""
    return VP.edits()


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    base = open(os.path.join(FW, BASE_DIR, 'neeo_release.bin'), 'rb').read()
    bverify = json.load(open(os.path.join(FW, BASE_DIR, 'verify.json')))
    assert hashlib.sha256(stock).hexdigest() == STOCK_SHA, 'stock app image is not the brain\'s'
    assert hashlib.sha256(base).hexdigest() == BASE_SHA and cksum(base) == BASE_CRC, 'v7 image is not the built v7'
    assert bverify['passed'] and bverify['sha256'] == BASE_SHA, 'v7 verify.json does not vouch for this v7'
    img = Image(base)
    assert img.header_ok() and img.version == bytes([0, 53, 8, 0])

    out = bytearray(base)
    applied = []
    for pid, addr, old, new in edits():
        o = addr - BASE
        assert len(old) == len(new)
        assert 0x1000 <= o and o + len(old) <= img.rom_off, f'{pid} @{addr:#x}: not in the code area'
        assert stock[o:o + len(old)] == old, f'{pid} @{addr:#x}: stock bytes are not {old.hex()}'
        assert base[o:o + len(old)] == old, f'{pid} @{addr:#x}: {BASE_DIR} bytes are not {old.hex()}'
        ok, got = VP.check_intended(addr, new)
        assert ok, f'{pid} @{addr:#x}: new bytes read as {got}'
        out[o:o + len(new)] = new
        applied.append(dict(id=pid, title=VP.P[pid][0], addr='0x%08x' % addr, file_offset='0x%05x' % o, old=old.hex(), new=new.hex()))
    # the stock code the cave calls must be there, unchanged, in the base as well
    assert out[VP.REQ_WAKE - BASE:VP.REQ_WAKE - BASE + 6].hex() == '012343777047'
    assert struct.unpack_from('<I', out, VP.CS_PTR - BASE)[0] == VP.CS_ENTRY | 1
    payload = bytes(out[12:])
    out[0:8] = struct.pack('<II', cksum(payload), len(payload))    # header: cksum of the payload, payload length; version kept
    out = bytes(out)
    ni = Image(out)
    assert ni.header_ok() and out[8:12] == base[8:12] and len(out) == len(base)
    assert out[img.rom_off:] == base[img.rom_off:], f'ROMFS (and everything after it) must be {BASE_DIR}\'s'
    assert BASE + len(out) <= 0x08200000

    os.makedirs(OUT, exist_ok=True)
    open(os.path.join(OUT, 'neeo_release.bin'), 'wb').write(out)
    meta = dict(crc='0x%08x' % cksum(out), size=len(out), sha256=hashlib.sha256(out).hexdigest(), version=ni.version_str(),
                base=dict(build=BASE_DIR, crc='0x%08x' % BASE_CRC, sha256=BASE_SHA),
                stock=dict(crc='0x%08x' % cksum(stock), sha256=STOCK_SHA, size=len(stock)),
                switch='gui_xml appConfig powerSaveTimeout: odd = dock mode on (e.g. "31"), even = off (v7 behaviour)',
                patches=applied)
    json.dump(meta, open(os.path.join(OUT, 'build.json'), 'w'), indent=1)
    print('built v8', meta['crc'], meta['size'], 'bytes;', len(applied), 'edits:', ' '.join(PATCHES), 'on', BASE_DIR)
    return meta


if __name__ == '__main__':
    main()
