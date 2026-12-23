"""Build data/firmware/v18/neeo_release.bin: v17 + the docked screensaver's firmware part (docs/FIRMWARE-V18.md).

On the dock the stock app ends in state 5 (DOCKED, 0x080F0AC4): if config key 11 (POWER_LCD_OFF_DOCK, default "1") is
not 0 it turns the backlight and the LCD off. Key 11 is in /flash/appconfig.xml but nothing sets it over Wi-Fi. The
brightness is set every 8 StateManager ticks (3.2 s) by SetBrightness 0x080F5E84 from the room light (the two ALS, max,
/400, ^0.2, eight-sample average, rounded to k = 0..8): level = 40 + 60 * k / 8, only while the backlight is in its
normal state (+0x25 == 0).

  P40  0x080F9154  v17's nop.w (the old wifiPass read) -> bl READS: UpdateFromGuiXml also reads appConfig
                   dockLcdOff -> key 11, dockMin -> key 0x21, dockMax -> key 0x22 (0x21/0x22 memory only: the writer
                   stores keys 0..11). dockLcdOff="0" keeps the LCD on in DOCKED (the stock check, unchanged).
  P41  0x080EBA2E  the StateManager's bl SetBrightness -> bl BRIGHT: in state 5 (DOCKED) with key 0x22 a number,
                   level = min + (max - min) * k / 8 (max 0 = dark), set when it differs; otherwise SetBrightness as
                   before (off the dock, lifted, woken by a key: stock).
  P42  0x081CA2BC  READS, BRIGHT, FIND, ATOI, literals and strings, after v17's P39 in the ROMFS region's padding.
  P21  "0.54.18".

usage: python3 tools/fw/build_v18.py [--show]
"""
import sys, os, json, struct, hashlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
from build_v12 import _t4, H, lines
import build_v16 as B16
import build_v17 as B17

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
OUT = os.path.join(FW, 'v18')
BASE = 0x080E0000
STOCK_SHA = B16.STOCK_SHA
BASE_DIR, BASE_SHA, BASE_CRC = 'v17', '806aaff79f2efc5793376d6787f23b821e2f75458f8c7f6ec5a329c17edd6161', 0x05c163b0
VERSION = '0.54.18'
VSLOT = B16.VSLOT
OLD_VERSION = b'0.54.17\0'
NEW_VERSION = VERSION.encode('ascii') + b'\0' * (8 - len(VERSION))

MAP, MAPVEC = B17.MAP, B17.MAPVEC
PM = 0x20001574               # PowerManager: +0x1E state (5 = DOCKED)
ATTR = 0x080F86A4             # (MAP, key, element, attribute name): config key = the attribute, if it is there
SETBRIGHT = 0x080F5E84        # SetBrightness(obj, k): stock
BL_GET = 0x08109EC0           # the backlight level now
BL_SET = 0x08109E30           # backlight to (level, ms)
READ_SITE = 0x080F9154        # v17's P37 (nop.w)
BRIGHT_SITE = 0x080EBA2E      # bl 0x080F5E84 in the StateManager loop
CODE = B17.CODE_END           # 0x081CA2BC, 4-aligned
ROM_USED_END, SLACK_END = B17.ROM_USED_END, B17.SLACK_END
KEY_LCD, KEY_MIN, KEY_MAX = 11, 0x21, 0x22
RAMP_MS = 250
NE, HI, LS, EQ = 0x1, 0x8, 0x9, 0x0
B17.CN[LS] = 'ls'


class Asm(B17.Asm):
    def cbnz(self, rn, label, what=''):
        def enc(at, L):
            off = L[label] - (at + 4)
            assert off % 2 == 0 and 0 <= off <= 126, (label, off)
            return H(0xB900 | ((off >> 6) << 9) | (((off >> 1) & 0x1F) << 3) | rn)
        self.P.append((None, 2, enc, lambda at, L: f'cbnz r{rn}, #{L[label]:#x}', what))

    def ldrb(self, rt, rn, imm, what=''):
        assert 0 <= imm < 32
        self.op(H(0x7800 | (imm << 6) | (rn << 3) | rt), f'ldrb r{rt}, [r{rn}' + ((f', #{imm}]' if imm < 10 else f', #{imm:#x}]') if imm else ']'), what)

    def bsub(self, label, what=''):
        """bl to a label of this code."""
        self.P.append((None, 4, lambda at, L: _t4(at, L[label], True), lambda at, L: f'bl #{L[label]:#x}', what))

    def r3(self, op, rd, rn, rm, what=''):
        code = {'adds': 0x1800, 'subs': 0x1A00}[op]
        self.op(H(code | (rm << 6) | (rn << 3) | rd), f'{op} r{rd}, r{rn}, r{rm}', what)

    def imm3(self, op, rd, rn, imm, what=''):
        code = {'adds': 0x1C00, 'subs': 0x1E00}[op]
        self.op(H(code | (imm << 6) | (rn << 3) | rd), f'{op} r{rd}, r{rn}, #{imm}', what)

    def imm8(self, op, rd, imm, what=''):
        code = {'adds': 0x3000, 'subs': 0x3800}[op]
        self.op(H(code | (rd << 8) | imm), f'{op} r{rd}, #{imm if imm < 10 else hex(imm)}', what)

    def cmpr(self, rn, rm, what=''):
        self.op(H(0x4280 | (rm << 3) | rn), f'cmp r{rn}, r{rm}', what)

    def muls(self, rdm, rn, what=''):
        self.op(H(0x4340 | (rn << 3) | rdm), f'muls r{rdm}, r{rn}, r{rdm}', what)

    def lsrs(self, rd, rm, imm, what=''):
        self.op(H(0x0800 | (imm << 6) | (rm << 3) | rd), f'lsrs r{rd}, r{rm}, #{imm}', what)


def code():
    a = Asm()
    # READS: from UpdateFromGuiXml (P40), r4 = the <appConfig> element, r5 = the config (as at the stock reads)
    a.lab('READS')
    a.op(H(0xB508), 'push {r3, lr}', 'UpdateFromGuiXml: r4 = <appConfig>, r5 = the config')
    for key, name in ((KEY_LCD, 'S_LCD'), (KEY_MIN, 'S_MIN'), (KEY_MAX, 'S_MAX')):
        a.lit(3, name)
        a.mov(2, 4)
        a.movs(1, key)
        a.mov(0, 5)
        a.call(ATTR, f'key {key:#x} = appConfig {name} (if present)')
    a.op(H(0xBD08), 'pop {r3, pc}', 'back to 0x080F9158 (the guiLoc read)')
    # BRIGHT: r0 = the backlight object copy (+5 = PowerManager +0x25), r1 = k (0..8, the room light)
    a.lab('BRIGHT')
    a.op(H(0xB570), 'push {r4, r5, r6, lr}', 'from the StateManager (P41) every 8 ticks: r0 = backlight object, r1 = k')
    a.mov(4, 0)
    a.mov(5, 1)
    a.lit(3, 'L_PM')
    a.ldrb(3, 3, 0x1E, 'the power state')
    a.cmpi(3, 5)
    a.bcn(NE, 'STOCK', 'not DOCKED: stock SetBrightness')
    a.ldrb(3, 4, 5, 'the backlight state (0 normal, 1 dim, 2 off)')
    a.cbnz(3, 'RET', 'off or dim: leave it')
    a.movs(0, KEY_MAX)
    a.bsub('FIND')
    a.bsub('ATOI', 'max, or -1')
    a.mov(6, 0)
    a.imm8('adds', 0, 1)
    a.bcn(EQ, 'STOCK', 'no dockMax (absent, empty, not a number): stock')
    a.cmpi(6, 100)
    a.bcn(LS, 'HI_OK')
    a.movs(6, 100, 'at most 100')
    a.lab('HI_OK')
    a.movs(0, KEY_MIN)
    a.bsub('FIND')
    a.bsub('ATOI', 'min, or -1')
    a.imm3('adds', 1, 0, 1)
    a.bcn(NE, 'LO_SET')
    a.movs(0, 0, 'no dockMin: 0')
    a.lab('LO_SET')
    a.cmpr(0, 6)
    a.bcn(LS, 'LO_OK')
    a.mov(0, 6, 'min above max: max')
    a.lab('LO_OK')
    a.cmpi(5, 8)
    a.bcn(LS, 'K_OK')
    a.movs(5, 8)
    a.lab('K_OK')
    a.r3('subs', 1, 6, 0, 'max - min')
    a.muls(1, 5, '* k')
    a.lsrs(1, 1, 3, '/ 8')
    a.r3('adds', 6, 0, 1, 'r6 = the level: min + (max - min) * k / 8')
    a.call(BL_GET)
    a.cmpr(0, 6)
    a.bcn(EQ, 'RET', 'already there')
    a.mov(0, 6)
    a.movs(1, RAMP_MS)
    a.call(BL_SET, 'the backlight to the level, in 250 ms')
    a.lab('RET')
    a.op(H(0xBD70), 'pop {r4, r5, r6, pc}')
    a.lab('STOCK')
    a.mov(0, 4)
    a.mov(1, 5)
    a.op(bytes.fromhex('bde87040'), 'pop.w {r4, r5, r6, lr}')
    a.bw(SETBRIGHT, 'the stock SetBrightness, as before P41')
    # FIND: r0 = key -> r0 = its string (entry + 4), or 0. The config's sorted vector, read only (no entry is made)
    a.lab('FIND')
    a.lit(3, 'L_MAPVEC')
    a.ldr(1, 3, 4)
    a.ldr(2, 3, 8)
    a.op(H(0x440A), 'add r2, r1')
    a.lab('F_LOOP')
    a.cmpr(1, 2)
    a.bcn(B17.HS, 'F_NONE')
    a.ldrb(3, 1, 0)
    a.cmpr(3, 0)
    a.bcn(EQ, 'F_HIT')
    a.imm8('adds', 1, 0x14)
    a.b('F_LOOP')
    a.lab('F_HIT')
    a.imm3('adds', 0, 1, 4)
    a.op(H(0x4770), 'bx lr')
    a.lab('F_NONE')
    a.movs(0, 0)
    a.op(H(0x4770), 'bx lr')
    # ATOI: r0 = a string or 0 -> its value (1 to 3 decimal digits), else -1
    a.lab('ATOI')
    a.op(H(0xB510), 'push {r4, lr}')
    a.cbz(0, 'A_BAD')
    a.ldr(1, 0, 8, 'length')
    a.ldr(2, 0, 4, 'data')
    a.cbz(1, 'A_BAD')
    a.cmpi(1, 3)
    a.bcn(HI, 'A_BAD')
    a.movs(0, 0)
    a.movs(4, 10)
    a.lab('A_LOOP')
    a.ldrb(3, 2, 0)
    a.imm8('subs', 3, 0x30)
    a.cmpi(3, 9)
    a.bcn(HI, 'A_BAD', 'not a digit')
    a.muls(0, 4)
    a.r3('adds', 0, 0, 3)
    a.imm8('adds', 2, 1)
    a.imm8('subs', 1, 1)
    a.bcn(NE, 'A_LOOP')
    a.op(H(0xBD10), 'pop {r4, pc}')
    a.lab('A_BAD')
    a.movs(0, 0)
    a.imm8('subs', 0, 1)
    a.op(H(0xBD10), 'pop {r4, pc}')
    return a


STRINGS = [('S_LCD', b'dockLcdOff'), ('S_MIN', b'dockMin'), ('S_MAX', b'dockMax')]


def layout():
    lits0 = [('L_PM', PM, ''), ('L_MAPVEC', MAPVEC, '')] + [(k, 0, '') for k, _ in STRINGS]
    code0, *_ = B16.assemble(code(), CODE, lits0)
    at, addr, blob = CODE + len(code0), {}, b''
    for k, s in STRINGS:
        addr[k] = at + len(blob)
        blob += s + b'\0' * (4 - len(s) % 4)
    lits = [('L_PM', PM, 'PowerManager'), ('L_MAPVEC', MAPVEC, 'the config vector')] + [(k, addr[k], s.decode()) for k, s in STRINGS]
    c, listing, labels, code_end = B16.assemble(code(), CODE, lits)
    assert len(c) == len(code0)
    return c + blob, listing, labels, code_end, lits, addr


CODE_BYTES, CODE_LISTING, CODE_LABELS, CODE_CODE_END, CODE_LITS, STR_ADDR = layout()
CODE_END = CODE + len(CODE_BYTES)
READS, BRIGHT = CODE_LABELS['READS'], CODE_LABELS['BRIGHT']

EDITS = [
    # (id, addr, stock, base, new, base text, new text, what)
    ('P40', READ_SITE, 'fff7a6fa', 'aff30080', _t4(READ_SITE, READS, True).hex(), 'nop.w', f'bl #{READS:#x}',
     'UpdateFromGuiXml also reads dockLcdOff (key 11), dockMin (0x21), dockMax (0x22)'),
    ('P41', BRIGHT_SITE, None, None, _t4(BRIGHT_SITE, BRIGHT, True).hex(), f'bl #{SETBRIGHT:#x}', f'bl #{BRIGHT:#x}',
     'the StateManager\'s brightness: BRIGHT (on the dock with dockMax) or SetBrightness'),
    ('P21', VSLOT, b'0.53.8\0\0'.hex(), OLD_VERSION.hex(), NEW_VERSION.hex(), '"0.54.17"', '"0.54.18"', 'the app version string'),
]
ROM_EDITS = [('P42', CODE, CODE_BYTES.hex(), 'READS, BRIGHT, FIND, ATOI, their literals and strings (ROMFS region padding)')]


def resolve(stock):
    out = []
    for pid, a, s, b, n, oi, ni, what in EDITS:
        ln = len(bytes.fromhex(n))
        if s is None:
            s = stock[a - BASE:a - BASE + ln].hex()
        out.append((pid, a, s, b if b is not None else s, n, oi, ni, what))
    return out


def reads_as(addr, b, text):
    if addr == VSLOT:
        return b.split(b'\0')[0].decode('ascii', 'replace') == text.strip('"') and b.endswith(b'\0')
    got = lines(b, addr)
    return '; '.join(t for _, t, _ in got) == text and sum(s for *_, s in got) == len(b)


def code_reads(b):
    n = CODE_CODE_END - CODE
    got = lines(b[:n], CODE)
    ok = [(x, t) for x, t, _ in got] == [(x, t) for x, t, _ in CODE_LISTING] and sum(s for *_, s in got) == n
    ok = ok and all(struct.unpack_from('<I', b, CODE_LABELS[k] - CODE)[0] == v for k, v, _ in CODE_LITS)
    for k, s in STRINGS:
        o = STR_ADDR[k] - CODE
        ok = ok and b[o:o + len(s) + 1] == s + b'\0'
    return ok, got


def edits(stock=None):
    stock = stock or open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    out = sorted([(pid, a, bytes.fromhex(b), bytes.fromhex(n)) for pid, a, _, b, n, *_ in resolve(stock)], key=lambda x: x[1])
    for x, y in zip(out, out[1:]):
        assert x[1] + len(x[2]) <= y[1], f'{x[0]} and {y[0]} overlap'
    return out


def check_table(stock, base):
    for pid, a, s, b, n, oi, ni, _ in resolve(stock):
        o = a - BASE
        s, b, n = bytes.fromhex(s), bytes.fromhex(b), bytes.fromhex(n)
        assert len(s) == len(b) == len(n), f'{pid}: lengths'
        assert stock[o:o + len(s)] == s, f'{pid} @{a:#x}: stock differs'
        assert base[o:o + len(b)] == b, f'{pid} @{a:#x}: {BASE_DIR} is {base[o:o + len(b)].hex()}, not {b.hex()}'
        assert reads_as(a, b, oi), f'{pid} @{a:#x}: {BASE_DIR} bytes do not read as {oi}: {lines(b, a)}'
        assert reads_as(a, n, ni), f'{pid} @{a:#x}: new bytes do not read as {ni}: {lines(n, a)}'
    ok, got = code_reads(CODE_BYTES)
    assert ok, f'P42 does not read as listed: {[(hex(x), t) for x, t, _ in got]}'
    o = CODE - BASE
    assert base[o:o + len(CODE_BYTES)] == b'\0' * len(CODE_BYTES), 'P42: v17 is not 0 there'
    assert ROM_USED_END <= CODE and CODE_END <= SLACK_END and CODE % 4 == 0, hex(CODE_END)


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    base = open(os.path.join(FW, BASE_DIR, 'neeo_release.bin'), 'rb').read()
    bverify = json.load(open(os.path.join(FW, BASE_DIR, 'verify.json')))
    assert hashlib.sha256(stock).hexdigest() == STOCK_SHA
    assert hashlib.sha256(base).hexdigest() == BASE_SHA and cksum(base) == BASE_CRC, 'v17 image is not the built v17'
    assert bverify['passed'] and bverify['sha256'] == BASE_SHA, 'v17 verify.json does not vouch for this v17'
    img = Image(base)
    assert img.header_ok() and img.version == bytes([0, 53, 8, 0])
    check_table(stock, base)
    out = bytearray(base)
    applied, rows = [], {r[1]: r for r in resolve(stock)}
    for pid, addr, old, new in edits(stock):
        o = addr - BASE
        assert 0x1000 <= o and o + len(old) <= img.rom_off
        out[o:o + len(new)] = new
        r = rows[addr]
        applied.append(dict(id=pid, addr='0x%08x' % addr, file_offset='0x%05x' % o, length=len(new), stock=r[2],
                            old=old.hex(), new=new.hex(), old_insn=r[5], new_insn=r[6], what=r[7]))
    o = CODE - BASE
    out[o:o + len(CODE_BYTES)] = CODE_BYTES
    applied.append(dict(id='P42', addr='0x%08x' % CODE, file_offset='0x%05x' % o, length=len(CODE_BYTES), stock=None,
                        old='00' * len(CODE_BYTES), new=CODE_BYTES.hex(), what=ROM_EDITS[0][3]))
    payload = bytes(out[12:])
    out[0:8] = struct.pack('<II', cksum(payload), len(payload))
    out = bytes(out)
    ni = Image(out)
    assert ni.header_ok() and out[8:12] == base[8:12] and len(out) == len(base)
    assert out[img.rom_off:img.rom_off + img.rom_used] == base[img.rom_off:img.rom_off + img.rom_used]
    assert out[SLACK_END - BASE:] == base[SLACK_END - BASE:]
    sites = [(a - BASE, a - BASE + len(x)) for _, a, x, _ in edits(stock)] + [(o, o + len(CODE_BYTES))]
    diff = [i for i in range(8, len(out)) if out[i] != base[i]]
    assert all(any(lo <= i < hi for lo, hi in sites) for i in diff)
    os.makedirs(OUT, exist_ok=True)
    open(os.path.join(OUT, 'neeo_release.bin'), 'wb').write(out)
    lst = lambda L: [['0x%08x' % a, t, w] for a, t, w in L]
    meta = dict(crc='0x%08x' % cksum(out), size=len(out), sha256=hashlib.sha256(out).hexdigest(), version=ni.version_str(),
                app_version=VERSION, base=dict(build=BASE_DIR, crc='0x%08x' % BASE_CRC, sha256=BASE_SHA),
                dock=dict(start='0x%08x' % CODE, end='0x%08x' % CODE_END, bytes=len(CODE_BYTES), code_bytes=CODE_CODE_END - CODE,
                          labels={k: '0x%08x' % v for k, v in CODE_LABELS.items() if not k.startswith(('L_', 'S_'))},
                          listing=lst(CODE_LISTING), strings={k: '0x%08x' % v for k, v in STR_ADDR.items()}),
                bytes_changed=len(diff), patches=applied)
    json.dump(meta, open(os.path.join(OUT, 'build.json'), 'w'), indent=1)
    print('built v18', meta['crc'], len(out), 'bytes; app version', VERSION, ';', len(applied), 'sites,', len(diff),
          f'bytes changed against {BASE_DIR}; {CODE_CODE_END - CODE} B of code, {len(CODE_BYTES)} B with literals and strings')
    return meta


def show():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    base = open(os.path.join(FW, BASE_DIR, 'neeo_release.bin'), 'rb').read()
    check_table(stock, base)
    for pid, a, s, b, n, oi, ni, what in resolve(stock):
        print(f'{pid:5s} {a:08x}  {what}\n          {oi} -> {ni}')
    for at, t, w in CODE_LISTING:
        print(f'          {at:08x}: {t:34s} {w}')
    for k, v, w in CODE_LITS:
        print(f'          {CODE_LABELS[k]:08x}: .word 0x{v:08x}  {w}')


if __name__ == '__main__':
    show() if '--show' in sys.argv else main()
