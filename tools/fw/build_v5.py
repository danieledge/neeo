"""Build the v5 app image into data/firmware/v5/ and the v3w image into data/firmware/v3w/. Offline; serves, installs and
writes nothing else.

v5  = v4 (build_v4.py, crc 0xb11fc2c5) plus the Wi-Fi power-policy patches from docs/FIRMWARE-V5.md
v3w = v3 (build_v3.py, crc 0x3b1613b5) plus the same patches, as a fallback if the v4 device test fails
  P13  cc3100_config_update (0x0810C248): sl_WlanPolicySet(SL_POLICY_PM, SL_LOW_LATENCY_POLICY) instead of SL_NORMAL_POLICY
  P14  config version check (0x0810C3DC): 2 -> 3, so config_update runs once on the first boot of the new image
  P15  config version write (0x0810C2F6): 2 -> 3
The patch bytes come from tools/fw/v5_patches.py (one source). Every site's old bytes are asserted against stock AND the
base before writing. The ROMFS, the version bytes (0.53.8) and every other byte stay the base's; only the 4-byte header
cksum is recomputed. The recovery and bootloader images are never read or written.

usage: python3 tools/fw/build_v5.py            # both
       python3 tools/fw/build_v5.py v5|v3w     # one
"""
import sys, os, json, struct, hashlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
import v5_patches as VP

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
BASE = 0x080E0000
STOCK_SHA = '41b3c82015990096f9c47997107ee6a111867b730b15b9af0cca514f49ae6c78'
BASES = {   # build -> (base folder, base sha256, base crc); the base's own verify.json must vouch for it
    'v5': ('v4', 'a6cba3ba6e3c544e6c567fecec89b9524a9c15f9ad3dad1bad85180279948080', 0xb11fc2c5),
    'v3w': ('v3', 'acc4cd439ba284004f3a8d483103978753227fd4f01d8972697d975d50574a52', 0x3b1613b5),
}
PATCHES = VP.ORDER                                                          # P13 P14 P15


def edits():
    """[(id, addr, old bytes, new bytes)] in address order; sites must not overlap."""
    return VP.edits()


def build(name):
    base_dir, base_sha, base_crc = BASES[name]
    out_dir = os.path.join(FW, name)
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    base = open(os.path.join(FW, base_dir, 'neeo_release.bin'), 'rb').read()
    bverify = json.load(open(os.path.join(FW, base_dir, 'verify.json')))
    assert hashlib.sha256(stock).hexdigest() == STOCK_SHA, 'stock app image is not the brain\'s'
    assert hashlib.sha256(base).hexdigest() == base_sha and cksum(base) == base_crc, f'{base_dir} image is not the built {base_dir}'
    assert bverify['passed'] and bverify['sha256'] == base_sha, f'{base_dir} verify.json does not vouch for this {base_dir}'
    img = Image(base)
    assert img.header_ok() and img.version == bytes([0, 53, 8, 0])

    out = bytearray(base)
    applied = []
    for pid, addr, old, new in edits():
        o = addr - BASE
        assert len(old) == len(new)
        assert 0x1000 <= o and o + len(old) <= img.rom_off, f'{pid} @{addr:#x}: not in the code area'
        assert stock[o:o + len(old)] == old, f'{pid} @{addr:#x}: stock bytes are not {old.hex()}'
        assert base[o:o + len(old)] == old, f'{pid} @{addr:#x}: {base_dir} bytes are not {old.hex()}'
        out[o:o + len(new)] = new
        applied.append(dict(id=pid, title=VP.P[pid][0], addr='0x%08x' % addr, file_offset='0x%05x' % o, old=old.hex(), new=new.hex()))
    payload = bytes(out[12:])
    out[0:8] = struct.pack('<II', cksum(payload), len(payload))    # header: cksum of the payload, payload length; version kept
    out = bytes(out)
    ni = Image(out)
    assert ni.header_ok() and out[8:12] == base[8:12] and len(out) == len(base)
    assert out[img.rom_off:] == base[img.rom_off:], f'ROMFS (and everything after it) must be {base_dir}\'s'
    assert BASE + len(out) <= 0x08200000

    os.makedirs(out_dir, exist_ok=True)
    open(os.path.join(out_dir, 'neeo_release.bin'), 'wb').write(out)
    meta = dict(crc='0x%08x' % cksum(out), size=len(out), sha256=hashlib.sha256(out).hexdigest(), version=ni.version_str(),
                base=dict(build=base_dir, crc='0x%08x' % base_crc, sha256=base_sha),
                stock=dict(crc='0x%08x' % cksum(stock), sha256=STOCK_SHA, size=len(stock)),
                patches=applied)
    json.dump(meta, open(os.path.join(out_dir, 'build.json'), 'w'), indent=1)
    print('built', name, meta['crc'], meta['size'], 'bytes;', len(applied), 'edits:', ' '.join(PATCHES), 'on', base_dir)
    return meta


def main():
    for name in (sys.argv[1:] or ['v5', 'v3w']):
        build(name)


if __name__ == '__main__':
    main()
