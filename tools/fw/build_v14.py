"""Build the v14 app image into data/firmware/v14/. Offline; serves, installs and writes nothing else.

v14 = v13 (build_v13.py, crc 0x3887c0b3) plus two changes to the app's own update (docs/FIRMWARE-V14.md):
  P29   Upgrade (0x080F6B80) asks for the app image WHOLE, not split (0x080F6D12..0x080F6D2F rewritten, same 30 bytes,
        same calls): the three image holders' split flags were all 1; the app's is now 0, recovery's and bootloader's
        stay 1. ReadResponse (0x0810033C) then allocates Content-Length + 0x13 bytes in ONE slot instead of a quarter of
        that and a chain of four: 1 065 468 + 19 = 1 065 487 bytes -> the Generic1200k class (stride 0x124F90), not
        four Generic300k slots (stride 0x493F0), the class every 300 x 300 picture card competes for and the one each
        failed install ran out of
  P30   Upgrade's failure log (0x080F6D42, "Downloading binaries failed." or "CRC and write to flash failed.") calls P31
        instead of the logger
  P31   new code in the dead soft-float block after v12's cave (0x0815B408, 20 bytes): the same log call (its fifth
        argument copied), then the ReloadGUI push action's own function (0x080F2404: when the app state 0x20001600 is
        3, RequestGuiReload(StateManager) sets the reload flag; the StateManager loop reloads the project GUI right
        after the update service returns), so a failed install leaves the project on screen, not startup.xml's
        "Remote upgrade" screen
  P21   the app version string "0.54.13" -> "0.54.14" (0x081653D4, the 8-byte slot v10 introduced)
Everything else is v13's byte for byte (the ROMFS too, so the pictures and screens at start are v13's); only the 4-byte
header cksum is recomputed. The recovery and bootloader images are never read or written. Every site's stock and v13
bytes are asserted, and the new bytes must disassemble (capstone) to exactly the intended instructions.

usage: python3 tools/fw/build_v14.py           build data/firmware/v14/
       python3 tools/fw/build_v14.py --show    list the sites, old and new instructions (writes nothing)
"""
import sys, os, json, struct, hashlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
from build_v12 import _t4, H, lines

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
OUT = os.path.join(FW, 'v14')
BASE = 0x080E0000
STOCK_SHA = '41b3c82015990096f9c47997107ee6a111867b730b15b9af0cca514f49ae6c78'
BASE_DIR, BASE_SHA, BASE_CRC = 'v13', 'c2f98d1e668500e0c7241e616870976bad20450ec6f59bedb2ca5ddfc3287ed9', 0x3887c0b3
VERSION = '0.54.14'
VSLOT = 0x081653D4
OLD_VERSION = b'0.54.13\0'
NEW_VERSION = VERSION.encode('ascii') + b'\0' * (8 - len(VERSION))

# the stock functions and data
UPGRADE = 0x080F6B80          # FirmwareUpgradeService::Upgrade
DOWNLOAD = 0x080F6548         # DownloadBinaries(service, manifest, &app, &recovery, &bootloader) (5th argument on the stack)
LOG = 0x080F984C              # the logger: (level, tag, colour, function, format, ...): fifth argument and on, on the stack
RELOAD_ACTION = 0x080F2404    # the "ReloadGUI" push action (registered at 0x080F3038): state 3 -> RequestGuiReload
REQUEST_RELOAD = 0x080EB640   # StateManager::RequestGuiReload: lock +0x1c, flag +0x15 = 1, unlock
APP_STATE, STATE_MGR = 0x20001600, 0x200015FC
FLAGS = 0x080F6D12            # P29: the holders' initialisation, up to the bl DownloadBinaries at 0x080F6D30
FLAGS_END = 0x080F6D30
FAIL_LOG = 0x080F6D42         # P30: bl LOG in Upgrade's failure path (both failures branch to 0x080F6D38 before it)
CAVE = 0x0815B408             # P31: right after v12's cave (0x0815B3CC..0x0815B407), inside the dead __aeabi_fadd body
DEAD_LO, DEAD_END = 0x0815B374, 0x0815B504   # the soft-float block v8 proved dead (__aeabi_ul2f at 0x0815B504 is live)

# the slot classes: the key GenericSlotFactory (0x080FF4E0) searches is the pool stride (size + 16), from the table
# 0x080FFC28.. fills (keys 0x20 .. 0x124F90); a request takes the first class whose key is not below it
CLASSES = [('Generic16', 0x20), ('Generic718', 0x2E0), ('Generic4k', 0x1010), ('Generic32k', 0x8010),
           ('Generic64k', 0x10010), ('Generic139k', 0x21F08), ('Generic300k', 0x493F0), ('Generic720k', 0xAFC90),
           ('Generic1200k', 0x124F90)]
# the pools (slots of each class) the slab set-up 0x080FF8C8 makes: 32 MiB of SDRAM (probe 0x2000000) and 64 MiB
POOLS = {'32 MiB': dict(zip([c for c, _ in CLASSES], [100, 50, 20, 125, 20, 14, 7, 7, 2])),
         '64 MiB': dict(zip([c for c, _ in CLASSES], [200, 100, 40, 500, 160, 40, 16, 16, 3]))}
EXTRA = 0x13                  # ReadResponse asks for Content-Length + 0x13


def slot_class(n, split):
    """The class GenericSlotFactory picks for a request of n bytes (split: n >> 2)."""
    m = n >> 2 if split else n
    return next((c for c, k in CLASSES if m <= k), None)


def flags_block():
    """P29: the same stores and argument set-up as v13, in the same 30 bytes; the app holder's split byte is now 0."""
    A = FLAGS
    prog = [
        (H(0xE9CD, 0x0004), 'strd r0, r0, [sp, #0x10]', 'app holder: pointer 0 and split 0 (the word at sp+0x14)'),
        (H(0x9006), 'str r0, [sp, #0x18]', 'recovery holder pointer 0'),
        (H(0x9008), 'str r0, [sp, #0x20]', 'bootloader holder pointer 0'),
        (H(0xAB06), 'add r3, sp, #0x18', 'r3 = &recovery holder'),
        (H(0xAA04), 'add r2, sp, #0x10', 'r2 = &app holder'),
        (H(0xF8CD, 0x8000), 'str.w r8, [sp]', 'fifth argument: &bootloader holder (r8 = sp + 0x20)'),
        (H(0xA912), 'add r1, sp, #0x48', 'r1 = the manifest'),
        (H(0x4620), 'mov r0, r4', 'r0 = the service'),
        (H(0xF88D, 0x701C), 'strb.w r7, [sp, #0x1c]', 'recovery split 1 (r7 = 1), as stock'),
        (H(0xF88D, 0x7024), 'strb.w r7, [sp, #0x24]', 'bootloader split 1, as stock'),
        (H(0xBF00), 'nop', 'to 0x080F6D30, the bl DownloadBinaries'),
    ]
    return assemble(A, prog, FLAGS_END)


def cave():
    """P31: log as the caller asked (its fifth argument at the caller's [sp]), then the ReloadGUI action; returns."""
    A = CAVE
    prog = [
        (H(0xB510), 'push {r4, lr}', '8 bytes'),
        (H(0x9C02), 'ldr r4, [sp, #8]', 'the log\'s fifth argument (the message), at the caller\'s [sp]'),
        (H(0xB082), 'sub sp, #8', 'stack stays 8-aligned (16 bytes below the caller\'s sp)'),
        (H(0x9400), 'str r4, [sp]', 'fifth argument again'),
        (_t4(A + 8, LOG, True), 'bl #0x80f984c', 'the log line, as v13 writes it (r0..r3 untouched so far)'),
        (H(0xB002), 'add sp, #8', ''),
        (_t4(A + 14, RELOAD_ACTION, True), 'bl #0x80f2404', 'ReloadGUI: app state 3 -> RequestGuiReload(StateManager)'),
        (H(0xBD10), 'pop {r4, pc}', 'back to Upgrade (0x080F6D46: movs r4, #1, the failure return)'),
    ]
    return assemble(A, prog)


def assemble(A, prog, end=None):
    code, listing, at = b'', [], A
    for b, text, what in prog:
        listing.append((at, text, what))
        code += b
        at += len(b)
    assert end is None or at == end, hex(at)
    return code, listing


FLAGS_BYTES, FLAGS_LISTING = flags_block()
CAVE_BYTES, CAVE_LISTING = cave()
CAVE_END = CAVE + len(CAVE_BYTES)
HOOK = _t4(FAIL_LOG, CAVE, True)
V13_FLAGS = ('str r0, [sp, #0x10]; str r0, [sp, #0x18]; str r0, [sp, #0x20]; add r3, sp, #0x18; add r2, sp, #0x10; '
             'str.w r8, [sp]; add r1, sp, #0x48; mov r0, r4; strb.w r7, [sp, #0x14]; strb.w r7, [sp, #0x1c]; '
             'strb.w r7, [sp, #0x24]')

# (id, address, stock hex, v13 hex, v14 hex, v13 instruction(s), v14 instruction(s), what); None = read from stock
EDITS = [
    ('P29', FLAGS, None, None, FLAGS_BYTES.hex(), V13_FLAGS, '; '.join(t for _, t, _ in FLAGS_LISTING),
     'Upgrade: the app image holder\'s split flag 0 (one Generic1200k slot), recovery and bootloader 1 as before'),
    ('P30', FAIL_LOG, None, None, HOOK.hex(), 'bl #0x80f984c', 'bl #0x815b408',
     'Upgrade\'s failure log goes through P31'),
    ('P31', CAVE, None, None, CAVE_BYTES.hex(), '(dead __aeabi_fadd body)', 'log, then ReloadGUI, below',
     'the failure log line, then the ReloadGUI push action'),
    ('P21', VSLOT, b'0.53.8\0\0'.hex(), OLD_VERSION.hex(), NEW_VERSION.hex(), '"0.54.13"', '"0.54.14"',
     'the app version string (compared with manifest <v> and guidata tr2version, sent as appversion)'),
]


def stock_bytes(stock, addr, n):
    return stock[addr - BASE:addr - BASE + n].hex()


def resolve(stock):
    """EDITS with stock / v13 bytes filled in from stock (v13 = stock at P29, P30 and P31; checked)."""
    out = []
    for pid, a, s, b, n, oi, ni, what in EDITS:
        if s is None:
            s = b = stock_bytes(stock, a, len(bytes.fromhex(n)))
        out.append((pid, a, s, b, n, oi, ni, what))
    return out


def reads_as(addr, b, text):
    if addr == VSLOT:
        return b.split(b'\0')[0].decode('ascii', 'replace') == text.strip('"') and b.endswith(b'\0')
    if addr == CAVE:
        if text.startswith('(dead'):
            return True
        got = lines(b, addr)
        return [(a, t) for a, t, _ in got] == [(a, t) for a, t, _ in CAVE_LISTING] and sum(s for *_, s in got) == len(b)
    got = lines(b, addr)
    return '; '.join(t for _, t, _ in got) == text and sum(s for *_, s in got) == len(b)


def edits(stock=None):
    stock = stock or open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    out = [(pid, a, bytes.fromhex(b), bytes.fromhex(n)) for pid, a, _, b, n, *_ in resolve(stock)]
    out.sort(key=lambda x: x[1])
    for x, y in zip(out, out[1:]):
        assert x[1] + len(x[2]) <= y[1], f'{x[0]} and {y[0]} overlap'
    return out


def check_table(stock, base):
    for pid, a, s, b, n, oi, ni, _ in resolve(stock):
        o = a - BASE
        s, b, n = bytes.fromhex(s), bytes.fromhex(b), bytes.fromhex(n)
        assert len(s) == len(b) == len(n), f'{pid} @{a:#x}: lengths'
        assert stock[o:o + len(s)] == s, f'{pid} @{a:#x}: stock is {stock[o:o + len(s)].hex()}, not {s.hex()}'
        assert base[o:o + len(b)] == b, f'{pid} @{a:#x}: {BASE_DIR} is {base[o:o + len(b)].hex()}, not {b.hex()}'
        assert reads_as(a, b, oi), f'{pid} @{a:#x}: {BASE_DIR} bytes do not read as {oi}: {lines(b, a)}'
        assert reads_as(a, n, ni), f'{pid} @{a:#x}: new bytes do not read as {ni} ({lines(n, a)})'
    assert DEAD_LO < CAVE and CAVE_END <= DEAD_END and CAVE % 4 == 0


def main():
    assert len(NEW_VERSION) == 8 and NEW_VERSION.endswith(b'\0') and all(0 <= int(x) <= 127 for x in VERSION.split('.'))
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    base = open(os.path.join(FW, BASE_DIR, 'neeo_release.bin'), 'rb').read()
    bverify = json.load(open(os.path.join(FW, BASE_DIR, 'verify.json')))
    assert hashlib.sha256(stock).hexdigest() == STOCK_SHA, 'stock app image is not the brain\'s'
    assert hashlib.sha256(base).hexdigest() == BASE_SHA and cksum(base) == BASE_CRC, 'v13 image is not the built v13'
    assert bverify['passed'] and bverify['sha256'] == BASE_SHA, 'v13 verify.json does not vouch for this v13'
    img = Image(base)
    assert img.header_ok() and img.version == bytes([0, 53, 8, 0])
    check_table(stock, base)

    out = bytearray(base)
    applied = []
    rows = {r[1]: r for r in resolve(stock)}
    for pid, addr, old, new in edits(stock):
        o = addr - BASE
        assert 0x1000 <= o and o + len(old) <= img.rom_off, f'{pid} @{addr:#x}: not in the code area'
        out[o:o + len(new)] = new
        row = rows[addr]
        applied.append(dict(id=pid, addr='0x%08x' % addr, file_offset='0x%05x' % o, length=len(new), stock=row[2],
                            old=old.hex(), new=new.hex(), old_insn=row[5], new_insn=row[6], what=row[7]))
    payload = bytes(out[12:])
    out[0:8] = struct.pack('<II', cksum(payload), len(payload))
    out = bytes(out)
    ni = Image(out)
    assert ni.header_ok() and out[8:12] == base[8:12] and len(out) == len(base)
    assert out[img.rom_off:] == base[img.rom_off:], 'ROMFS (and everything after it) must be v13\'s'
    sites = [(a - BASE, a - BASE + len(o)) for _, a, o, _ in edits(stock)]
    diff = [i for i in range(8, len(out)) if out[i] != base[i]]
    assert all(any(lo <= i < hi for lo, hi in sites) for i in diff), [hex(i) for i in diff[:8]]

    size = len(out)
    os.makedirs(OUT, exist_ok=True)
    open(os.path.join(OUT, 'neeo_release.bin'), 'wb').write(out)
    meta = dict(crc='0x%08x' % cksum(out), size=size, sha256=hashlib.sha256(out).hexdigest(), version=ni.version_str(),
                app_version=VERSION, base=dict(build=BASE_DIR, crc='0x%08x' % BASE_CRC, sha256=BASE_SHA),
                stock=dict(crc='0x%08x' % cksum(stock), sha256=STOCK_SHA, size=len(stock)),
                download=dict(request=size + EXTRA, v13_class=slot_class(size + EXTRA, True), v14_class=slot_class(size + EXTRA, False),
                              headroom=dict(CLASSES)['Generic1200k'] - 16 - (size + EXTRA)),
                flags=dict(listing=[['0x%08x' % a, t, w] for a, t, w in FLAGS_LISTING]),
                cave=dict(start='0x%08x' % CAVE, end='0x%08x' % CAVE_END, bytes=len(CAVE_BYTES),
                          listing=[['0x%08x' % a, t, w] for a, t, w in CAVE_LISTING]),
                bytes_changed=len(diff), patches=applied)
    json.dump(meta, open(os.path.join(OUT, 'build.json'), 'w'), indent=1)
    print('built v14', meta['crc'], size, 'bytes; app version', VERSION, ';', len(applied), 'sites,', len(diff),
          'bytes changed against', BASE_DIR, '(header cksum aside)')
    return meta


def show():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    base = open(os.path.join(FW, BASE_DIR, 'neeo_release.bin'), 'rb').read()
    check_table(stock, base)
    for pid, a, s, b, n, oi, ni, what in resolve(stock):
        print(f'{pid:5s} {a:08x} (file 0x{a - BASE:05x})  {what}')
        if a in (CAVE, FLAGS):
            for at, t, w in (CAVE_LISTING if a == CAVE else FLAGS_LISTING):
                print(f'          {at:08x}: {t:26s} {w}')
        else:
            print(f'          {oi} -> {ni}')
    print('all stock and v13 bytes found; every new site reads as intended')


if __name__ == '__main__':
    show() if '--show' in sys.argv else main()
