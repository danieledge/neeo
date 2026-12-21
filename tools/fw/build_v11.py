"""Build the v11 app image into data/firmware/v11/. Offline; serves, installs and writes nothing else.

v11 = v10 (build_v10.py, crc 0x650b4653) plus the timing patches of docs/FIRMWARE-V11.md:
  P22   StateManager tick 400 -> 200 ms (0x080EB9CE). The tick count n (r4 of the thread, never stored) also drives four
        periodic jobs; each keeps its real-time period by doubling its divisor (P22a..P22d):
  P22a  ambient light (MeasureALS + SetBrightness) every 16 ticks, was 8 (3.2 s): 0x080EB98A and 0x080EBA06
  P22b  SendLogsToBrain + LogMemoryInfo every 240 ticks, was 120 (48 s): 0x080EB994 (n/240), 0x080EB99A (q*240)
  P22c  TR2_STATS every 1200 ticks, was 600 (240 s): 0x080EB9AE (n/1200), 0x080EB9B0 (1200)
  P22d  logSlabInfo every 345600 ticks, was 172800 (19.2 h): 0x080EB9C2 (n/345600), literal 0x080EBA94 (345600)
  P3    first guidata poll after a command at +0 ms (v3: +200, stock +500): 0x080EDC40, i.e. at the next tick (0..200 ms)
  P23   idle dim fade-out 500 -> 150 ms (0x080F0BBC, in the dim-before-sleep 0x080F0BAC). The wake fade-INs are already
        150 ms in stock (0x080F0B88, 0x080F103E, 0x080F10C0: movs r1,#0x96), see the doc
  P21   the app version string "0.54.10" -> "0.54.11" (0x081653D4, the 8-byte slot v10 introduced)
Everything else is v10's byte for byte; only the 4-byte header cksum is recomputed. The recovery and bootloader images
are never read or written. Every site's stock and v10 bytes are asserted, and the new bytes must disassemble (capstone)
to exactly the intended instruction, before anything is written.

usage: python3 tools/fw/build_v11.py           build data/firmware/v11/
       python3 tools/fw/build_v11.py --show    list the sites, old and new instructions (writes nothing)
"""
import sys, os, json, struct, hashlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
OUT = os.path.join(FW, 'v11')
BASE = 0x080E0000
STOCK_SHA = '41b3c82015990096f9c47997107ee6a111867b730b15b9af0cca514f49ae6c78'
BASE_DIR, BASE_SHA, BASE_CRC = 'v10', '7a20b557c30efe4fe5f426325930d2e60dd2e369b4a243aec96f160c82aed251', 0x650b4653
VERSION = '0.54.11'
VSLOT = 0x081653D4
V10_VERSION = b'0.54.10\0'
NEW_VERSION = VERSION.encode('ascii') + b'\0' * (8 - len(VERSION))

TICK_MS_OLD, TICK_MS_NEW = 400, 200
LOOP = (0x080EB928, 0x080EBA58)        # the StateManager thread function (EnterMainLoop), its code part
PERIODIC = {                            # job: (stock period in ticks, v11 period in ticks, what runs)
    'als': (8, 16, 'MeasureALS 0x080F7FF8 + 0x080F80C4 + SetBrightness 0x080F5E84 (ambient light)'),
    'logs': (120, 240, 'SendLogsToBrain 0x080EA908 (app state 3 only) + LogMemoryInfo 0x08109888'),
    'stats': (600, 1200, 'TR2_STATS 0x08101680'),
    'slab': (172800, 345600, 'logSlabInfo 0x080FF604'),
}

# (id, address, stock hex, v10 hex, v11 hex, v10 instruction, v11 instruction, what)
EDITS = [
    ('P22a', 0x080EB98A, '6307', '6307', '2307', 'lsls r3, r4, #0x1d', 'lsls r3, r4, #0x1c',
     'ambient light: n % 16 == 0 (was n % 8), path where no poll was checked'),
    ('P22b', 0x080EB994, '9b09', '9b09', 'db09', 'lsrs r3, r3, #6', 'lsrs r3, r3, #7',
     'logs / memory info: q = n / 240 (was n / 120; magic 0x88888889 kept)'),
    ('P22b', 0x080EB99A, 'b4ebc30f', 'b4ebc30f', 'b4eb031f', 'cmp.w r4, r3, lsl #3', 'cmp.w r4, r3, lsl #4',
     'logs / memory info: n == q * 15 * 16 = q * 240 (was q * 120)'),
    ('P22c', 0x080EB9AE, '9b09', '9b09', 'db09', 'lsrs r3, r3, #6', 'lsrs r3, r3, #7',
     'TR2_STATS: q = n / 1200 (was n / 600; magic 0x1b4e81b5 kept)'),
    ('P22c', 0x080EB9B0, '4ff41672', '4ff41672', '4ff49662', 'mov.w r2, #0x258', 'mov.w r2, #0x4b0',
     'TR2_STATS: n - q * 1200 (was q * 600)'),
    ('P22d', 0x080EB9C2, '5b0c', '5b0c', '9b0c', 'lsrs r3, r3, #0x11', 'lsrs r3, r3, #0x12',
     'logSlabInfo: q = n / 345600 (was n / 172800; magic 0xc22e4507 kept)'),
    ('P22', 0x080EB9CE, '4ff4c870', '4ff4c870', '4ff0c800', 'mov.w r0, #0x190', 'mov.w r0, #0xc8',
     'StateManager tick: cyg_thread_delay(200) (was 400)'),
    ('P22a', 0x080EBA06, '6307', '6307', '2307', 'lsls r3, r4, #0x1d', 'lsls r3, r4, #0x1c',
     'ambient light: n % 16 == 0 (was n % 8), path after the poll scheduler'),
    ('P22d', 0x080EBA94, '00a30200', '00a30200', '00460500', '.word 0x0002a300', '.word 0x00054600',
     'logSlabInfo: literal 172800 -> 345600 (loaded only by ldr r2,[pc,#0xd0] at 0x080EB9C0)'),
    ('P3', 0x080EDC40, '4ff4fa72', '4ff0c802', '4ff00002', 'mov.w r2, #0xc8', 'mov.w r2, #0',
     'first guidata poll after a command at +0 ms (stock +500, v3..v10 +200): due at the next tick'),
    ('P23', 0x080F0BBC, '4ff4fa71', '4ff4fa71', '4ff09601', 'mov.w r1, #0x1f4', 'mov.w r1, #0x96',
     'idle dim (state 1) fade-out to brightness 10 in 150 ms (was 500)'),
    ('P21', VSLOT, b'0.53.8\0\0'.hex(), V10_VERSION.hex(), NEW_VERSION.hex(), '"0.54.10"', '"0.54.11"',
     'the app version string (compared with manifest <v> and guidata tr2version, sent as appversion)'),
]
LITERALS = {0x080EBA94, VSLOT}           # data sites: checked as words / text, not as instructions


def disasm(at, b):
    from capstone import Cs, CS_ARCH_ARM, CS_MODE_THUMB, CS_MODE_MCLASS
    md = Cs(CS_ARCH_ARM, CS_MODE_THUMB | CS_MODE_MCLASS)
    return [f'{i.mnemonic} {i.op_str}'.strip() for i in md.disasm(b, at)]


def reads_as(addr, b, text):
    """The bytes at addr read as `text`: one instruction filling all of them, or the literal / string."""
    if addr == VSLOT:
        return b.split(b'\0')[0].decode('ascii', 'replace') == text.strip('"') and b.endswith(b'\0')
    if addr in LITERALS:
        return len(b) == 4 and text == '.word 0x%08x' % struct.unpack('<I', b)[0]
    from capstone import Cs, CS_ARCH_ARM, CS_MODE_THUMB, CS_MODE_MCLASS
    md = Cs(CS_ARCH_ARM, CS_MODE_THUMB | CS_MODE_MCLASS)
    got = list(md.disasm(b, addr))
    return len(got) == 1 and got[0].size == len(b) and f'{got[0].mnemonic} {got[0].op_str}'.strip() == text


def edits():
    """[(id, addr, v10 bytes, v11 bytes)] in address order; sites never overlap."""
    out = [(pid, a, bytes.fromhex(b), bytes.fromhex(n)) for pid, a, _, b, n, *_ in EDITS]
    for x, y in zip(out, out[1:]):
        assert x[1] + len(x[2]) <= y[1], f'{x[0]} and {y[0]} overlap or are out of order'
    return out


def check_table(stock, base):
    """Every site: stock and v10 bytes as listed, old and new bytes read as listed. Raises on any difference."""
    for pid, a, s, b, n, oi, ni, _ in EDITS:
        o = a - BASE
        s, b, n = bytes.fromhex(s), bytes.fromhex(b), bytes.fromhex(n)
        assert len(s) == len(b) == len(n), f'{pid} @{a:#x}: lengths'
        assert stock[o:o + len(s)] == s, f'{pid} @{a:#x}: stock is {stock[o:o + len(s)].hex()}, not {s.hex()}'
        assert base[o:o + len(b)] == b, f'{pid} @{a:#x}: {BASE_DIR} is {base[o:o + len(b)].hex()}, not {b.hex()}'
        assert reads_as(a, b, oi), f'{pid} @{a:#x}: {BASE_DIR} bytes do not read as {oi}'
        assert reads_as(a, n, ni), f'{pid} @{a:#x}: new bytes do not read as {ni} ({disasm(a, n)})'


def main():
    assert len(NEW_VERSION) == 8 and NEW_VERSION.endswith(b'\0') and all(0 <= int(x) <= 127 for x in VERSION.split('.'))
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    base = open(os.path.join(FW, BASE_DIR, 'neeo_release.bin'), 'rb').read()
    bverify = json.load(open(os.path.join(FW, BASE_DIR, 'verify.json')))
    assert hashlib.sha256(stock).hexdigest() == STOCK_SHA, 'stock app image is not the brain\'s'
    assert hashlib.sha256(base).hexdigest() == BASE_SHA and cksum(base) == BASE_CRC, 'v10 image is not the built v10'
    assert bverify['passed'] and bverify['sha256'] == BASE_SHA, 'v10 verify.json does not vouch for this v10'
    img = Image(base)
    assert img.header_ok() and img.version == bytes([0, 53, 8, 0])
    check_table(stock, base)
    assert stock[VSLOT - BASE - 12:VSLOT - BASE] == b'd91faab1\0\0\0\0' and stock[VSLOT - BASE + 8:VSLOT - BASE + 18] == b'Version %s'

    out = bytearray(base)
    applied = []
    for pid, addr, old, new in edits():
        o = addr - BASE
        assert 0x1000 <= o and o + len(old) <= img.rom_off, f'{pid} @{addr:#x}: not in the code area'
        out[o:o + len(new)] = new
        row = next(e for e in EDITS if e[1] == addr)
        applied.append(dict(id=pid, addr='0x%08x' % addr, file_offset='0x%05x' % o, stock=row[2], old=old.hex(), new=new.hex(),
                            old_insn=row[5], new_insn=row[6], what=row[7]))
    payload = bytes(out[12:])
    out[0:8] = struct.pack('<II', cksum(payload), len(payload))    # header: cksum of the payload, payload length; version kept
    out = bytes(out)
    ni = Image(out)
    assert ni.header_ok() and out[8:12] == base[8:12] and len(out) == len(base)
    assert out[img.rom_off:] == base[img.rom_off:], f'ROMFS (and everything after it) must be {BASE_DIR}\'s'
    assert BASE + len(out) <= 0x08200000
    sites = [(a - BASE, a - BASE + len(o)) for _, a, o, _ in edits()]
    diff = [i for i in range(8, len(out)) if out[i] != base[i]]
    assert all(any(lo <= i < hi for lo, hi in sites) for i in diff), [hex(i) for i in diff[:8]]

    os.makedirs(OUT, exist_ok=True)
    open(os.path.join(OUT, 'neeo_release.bin'), 'wb').write(out)
    meta = dict(crc='0x%08x' % cksum(out), size=len(out), sha256=hashlib.sha256(out).hexdigest(), version=ni.version_str(),
                app_version=VERSION, base=dict(build=BASE_DIR, crc='0x%08x' % BASE_CRC, sha256=BASE_SHA),
                stock=dict(crc='0x%08x' % cksum(stock), sha256=STOCK_SHA, size=len(stock)),
                tick_ms=dict(old=TICK_MS_OLD, new=TICK_MS_NEW),
                periodic={k: dict(old_ticks=a, new_ticks=b, seconds=a * TICK_MS_OLD / 1000, runs=w) for k, (a, b, w) in PERIODIC.items()},
                bytes_changed=len(diff), patches=applied)
    json.dump(meta, open(os.path.join(OUT, 'build.json'), 'w'), indent=1)
    print('built v11', meta['crc'], meta['size'], 'bytes; app version', VERSION, ';', len(applied), 'sites,', len(diff),
          'bytes changed against', BASE_DIR, '(header cksum aside)')
    return meta


def show():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    base = open(os.path.join(FW, BASE_DIR, 'neeo_release.bin'), 'rb').read()
    check_table(stock, base)
    for pid, a, s, b, n, oi, ni, what in EDITS:
        print(f'{pid:5s} {a:08x} (file 0x{a - BASE:05x})  {b:>16s} -> {n:<16s}  {oi:22s} -> {ni:22s}  {what}')
    print('all stock and v10 bytes found; every new site reads as intended')


if __name__ == '__main__':
    show() if '--show' in sys.argv else main()
