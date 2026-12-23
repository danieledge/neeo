"""Build the v3 app image into data/firmware/v3/. Offline; serves, installs and writes nothing else.

v3 = v2 (build_v2.py, crc 0xce2af7cf, installed 2026-12-16) plus five code patches from docs/FIRMWARE-V3.md:
  P1   ContentCollector: 300 ms sleep after every picture -> 20 ms
  P2a  StateManager: run the guidata poll queue every 400 ms tick (was every second tick)
  P3   first guidata poll after a key at +200 ms (was +500)
  P5   CheckBrainIpReachable: sleep 1 s only before a retry, not after a ping that succeeded
  P6   reconnect: wait for the state manager in 50 ms steps (was 500)
The patch bytes come from tools/fw/v3_patches.py (one source). Every site's old bytes are asserted against stock AND v2
before writing. The ROMFS, the version bytes (0.53.8) and every other byte stay v2's; only the 4-byte header cksum is
recomputed (as neeofw.Image.with_romfs does for v2). The recovery and bootloader images are never read or written.
"""
import sys, os, json, struct, hashlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
import v3_patches as VP

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
OUT = os.path.join(FW, 'v3')
BASE = 0x080E0000
STOCK_SHA = '41b3c82015990096f9c47997107ee6a111867b730b15b9af0cca514f49ae6c78'
V2_SHA = '6c551da251de0478390a3543b05b7e4ceb545819e4b13f0a2895d9e95eacd58d'   # data/firmware/v2/poc.json
V2_CRC = 0xce2af7cf
PATCHES = ['P1', 'P2a', 'P3', 'P5', 'P6']                                    # approved by the owner 2026-12-16; no P4, no P8


def edits():
    """[(id, addr, old bytes, new bytes)] in address order; sites must not overlap."""
    out = [(pid, a, bytes.fromhex(o), n) for pid in PATCHES for a, o, n in VP.P[pid][1]]
    out.sort(key=lambda e: e[1])
    for x, y in zip(out, out[1:]):
        assert x[1] + len(x[2]) <= y[1], f'{x[0]} and {y[0]} overlap'
    return out


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    v2 = open(os.path.join(FW, 'v2', 'neeo_release.bin'), 'rb').read()
    v2verify = json.load(open(os.path.join(FW, 'v2', 'verify.json')))
    assert hashlib.sha256(stock).hexdigest() == STOCK_SHA, 'stock app image is not the brain\'s'
    assert hashlib.sha256(v2).hexdigest() == V2_SHA and cksum(v2) == V2_CRC, 'v2 image is not the installed v2'
    assert v2verify['passed'] and v2verify['sha256'] == V2_SHA, 'v2 verify.json does not vouch for this v2'
    img = Image(v2)
    assert img.header_ok() and img.version == bytes([0, 53, 8, 0])

    out = bytearray(v2)
    applied = []
    for pid, addr, old, new in edits():
        o = addr - BASE
        assert len(old) == len(new)
        assert 0x1000 <= o and o + len(old) <= img.rom_off, f'{pid} @{addr:#x}: not in the code area'
        assert stock[o:o + len(old)] == old, f'{pid} @{addr:#x}: stock bytes are not {old.hex()}'
        assert v2[o:o + len(old)] == old, f'{pid} @{addr:#x}: v2 bytes are not {old.hex()}'
        out[o:o + len(new)] = new
        applied.append(dict(id=pid, title=VP.P[pid][0], addr='0x%08x' % addr, file_offset='0x%05x' % o, old=old.hex(), new=new.hex()))
    payload = bytes(out[12:])
    out[0:8] = struct.pack('<II', cksum(payload), len(payload))    # header: cksum of the payload, payload length; version kept
    out = bytes(out)
    ni = Image(out)
    assert ni.header_ok() and out[8:12] == v2[8:12] and len(out) == len(v2)
    assert out[img.rom_off:] == v2[img.rom_off:], 'ROMFS (and everything after it) must be v2\'s'
    assert BASE + len(out) <= 0x08200000

    os.makedirs(OUT, exist_ok=True)
    open(os.path.join(OUT, 'neeo_release.bin'), 'wb').write(out)
    meta = dict(crc='0x%08x' % cksum(out), size=len(out), sha256=hashlib.sha256(out).hexdigest(), version=ni.version_str(),
                base=dict(build='v2', crc='0x%08x' % V2_CRC, sha256=V2_SHA),
                stock=dict(crc='0x%08x' % cksum(stock), sha256=STOCK_SHA, size=len(stock)),
                patches=applied)
    json.dump(meta, open(os.path.join(OUT, 'build.json'), 'w'), indent=1)
    print('built', meta['crc'], meta['size'], 'bytes;', len(applied), 'edits:', ' '.join(PATCHES))


if __name__ == '__main__':
    main()
