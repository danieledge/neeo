"""Build the v7 app image into data/firmware/v7/. Offline; serves, installs and writes nothing else.

v7 = v6 (build_v6.py, crc 0x401b07de) plus the keepalive patches from docs/FIRMWARE-V7.md:
  P16  cave over the unused head of __aeabi_l2f (0x0815B514, 20 bytes): the keepalive test, gated on the 6LoWPAN flag
  P17  check_keepalive in the JnAsyncHandler thread (0x08105F48, 8 bytes): load the flag 0x20000369, go to the cave
With the flag 0 (gui_xml neeolink="false") the JN is no longer reset every ~10 s; with the flag 1 (neeolink="true", or
after StartPairing) the stock test runs with stock registers and flags.
The patch bytes come from tools/fw/v7_patches.py (one source). Every site's old bytes are asserted against stock AND the
base before writing; any difference aborts. The ROMFS, the version bytes (0.53.8) and every other byte stay v6's; only
the 4-byte header cksum is recomputed. The recovery and bootloader images are never read or written.

usage: python3 tools/fw/build_v7.py
"""
import sys, os, json, struct, hashlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
import v7_patches as VP

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
OUT = os.path.join(FW, 'v7')
BASE = 0x080E0000
STOCK_SHA = '41b3c82015990096f9c47997107ee6a111867b730b15b9af0cca514f49ae6c78'
BASE_DIR, BASE_SHA, BASE_CRC = 'v6', '46131f701e158a89f464bf8356e5a779b28442efe8dda2de2a1758f7726ae269', 0x401b07de
PATCHES = VP.ORDER                                                          # P16 P17


def edits():
    """[(id, addr, old bytes, new bytes)] in address order; sites must not overlap."""
    return VP.edits()


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    base = open(os.path.join(FW, BASE_DIR, 'neeo_release.bin'), 'rb').read()
    bverify = json.load(open(os.path.join(FW, BASE_DIR, 'verify.json')))
    assert hashlib.sha256(stock).hexdigest() == STOCK_SHA, 'stock app image is not the brain\'s'
    assert hashlib.sha256(base).hexdigest() == BASE_SHA and cksum(base) == BASE_CRC, 'v6 image is not the built v6'
    assert bverify['passed'] and bverify['sha256'] == BASE_SHA, 'v6 verify.json does not vouch for this v6'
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
    # the literal P17 reads must be there, unchanged, in the base as well
    assert struct.unpack_from('<I', out, VP.LIT_360 - BASE)[0] == VP.FLAG - 9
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
                patches=applied)
    json.dump(meta, open(os.path.join(OUT, 'build.json'), 'w'), indent=1)
    print('built v7', meta['crc'], meta['size'], 'bytes;', len(applied), 'edits:', ' '.join(PATCHES), 'on', BASE_DIR)
    return meta


if __name__ == '__main__':
    main()
