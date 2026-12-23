"""Build data/firmware/v19/neeo_release.bin: v18 + the LTDC underrun made visible + a DMA2D gap knob (docs/FIRMWARE-V19.md).

The jolt (23 Dec): on our screens every widget lives in a layer="1" area (480 x 700), and the firmware clears the whole
top layer (480 x 800 ARGB4444, 768 kB) and redraws every layer-1 widget into it on every frame (0x081195A0), with the
DMA2D at full speed, while the LTDC reads two full-screen layers (about 96 MB/s) from the same SDRAM. Each live frame
adds a burst on top (the 4ZL decode and the 154 to 301 kB copy of P33, the network buffers). The panel then shows
whole lines shifted sideways for a frame or two: an LTDC FIFO underrun. The stock firmware notices an underrun (LTDC
error IRQ, 0x08108CA0) and logs it, but only at INF level (0x08108F1C), which the remote never uploads on its own.

  P43  0x08108F18  checkForError's underrun line: INF (level 3, module 0x22) -> ERR (level 6, module 0x23), the level
                   the remote uploads as /guilogger/tr2/error (as DrawIco's): every underrun now reaches the server.
  P40  0x080F9154  v18's bl READS -> bl GAP: GAP calls READS (v18's three keys, unchanged), then reads appConfig
                   dma2dGap -> config key 0x23 and, when it is 0..999 and the DMA2D clock is on, writes DMA2D_AMTCR:
                   0 = off (stock), n = a dead time of min(n, 255) AHB cycles between the DMA2D's accesses (EN).
                   Absent or not a number: AMTCR untouched. The server sends it (remote.dma2d_gap, option word dmagap=).
  P44  0x081CA3C8  GAP, its literals and string, after v18's P42 in the ROMFS region's padding.
  P21  "0.54.19".

usage: python3 tools/fw/build_v19.py [--show]
"""
import sys, os, json, struct, hashlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
from build_v12 import _t4, H, lines
import build_v16 as B16
import build_v17 as B17
import build_v18 as B18

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
OUT = os.path.join(FW, 'v19')
BASE = 0x080E0000
STOCK_SHA = B16.STOCK_SHA
BASE_DIR, BASE_SHA, BASE_CRC = 'v18', 'af5c660452b21c24400fcb63290e1f2ea1c6f89a19f2cdc9afddd9406cff5838', 0xe1c50d31
VERSION = '0.54.19'
VSLOT = B16.VSLOT
OLD_VERSION = b'0.54.18\0'
NEW_VERSION = VERSION.encode('ascii') + b'\0' * (8 - len(VERSION))

MAP = B17.MAP
ATTR = B18.ATTR               # (MAP, key, element, attribute name): config key = the attribute, if it is there
READS = B18.READS             # v18's appConfig reads (dockLcdOff, dockMin, dockMax)
FIND = B18.CODE_LABELS['FIND']  # r0 = key -> its string or 0 (v18's P42)
ATOI = B18.CODE_LABELS['ATOI']  # r0 = string or 0 -> 0..999, else -1 (v18's P42)
READ_SITE = B18.READ_SITE     # 0x080F9154: v18's bl READS
UNDERRUN_SITE = 0x08108F18    # checkForError: ldr r1, ="INF"; ldr r3, =name; movs r2, #0x22; movs r0, #3
UNDERRUN_OLD, UNDERRUN_NEW = '0949074b22220320', '0649074b23220620'
LIT_INF, LIT_ERR = 0x08108F40, 0x08108F34   # checkForError's literal pool: "INF" and "ERR" (the transfer-error line's)
CODE = B18.CODE_END           # 0x081CA3C8, 4-aligned
ROM_USED_END, SLACK_END = B17.ROM_USED_END, B17.SLACK_END
KEY_GAP = 0x23
RCC_AHB1ENR, DMA2DEN_BIT = 0x40023830, 23
DMA2D_AMTCR = 0x4002B04C
EQ, NE, LS, PL = 0x0, 0x1, 0x9, 0x5
B17.CN[LS] = 'ls'
B17.CN[PL] = 'pl'


class Asm(B18.Asm):
    def lit(self, rt, name, what=''):
        def enc(at, L):
            off = L[name] - ((at + 4) & ~3)
            assert off % 4 == 0 and 0 <= off < 1024
            return H(0x4800 | (rt << 8) | (off >> 2))

        def txt(at, L):
            off = L[name] - ((at + 4) & ~3)
            return f'ldr r{rt}, [pc, #{off if off < 10 else hex(off)}]'
        self.P.append((None, 2, enc, txt, what))

    def lsls(self, rd, rm, imm, what=''):
        self.op(H(0x0000 | (imm << 6) | (rm << 3) | rd), f'lsls r{rd}, r{rm}, #{imm}', what)

    def str_(self, rt, rn, what=''):
        self.op(H(0x6000 | (rn << 3) | rt), f'str r{rt}, [r{rn}]', what)


def code():
    a = Asm()
    # GAP: from UpdateFromGuiXml (P40), r4 = the <appConfig> element, r5 = the config (as at the stock reads)
    a.lab('GAP')
    a.op(H(0xB508), 'push {r3, lr}', 'UpdateFromGuiXml: r4 = <appConfig>, r5 = the config')
    a.call(READS, "v18's reads: dockLcdOff, dockMin, dockMax (r4, r5 kept)")
    a.lit(3, 'S_GAP')
    a.mov(2, 4)
    a.movs(1, KEY_GAP)
    a.mov(0, 5)
    a.call(ATTR, f'key {KEY_GAP:#x} = appConfig dma2dGap (if present)')
    a.movs(0, KEY_GAP)
    a.call(FIND)
    a.call(ATOI, 'the gap, or -1')
    a.imm3('adds', 1, 0, 1)
    a.bcn(EQ, 'RET', 'absent, empty or not a number: AMTCR as it is')
    a.cmpi(0, 0xFF)
    a.bcn(LS, 'CLAMP_OK')
    a.movs(0, 0xFF, 'at most 255 cycles')
    a.lab('CLAMP_OK')
    a.lit(3, 'L_RCC')
    a.ldr(3, 3, 0, 'RCC AHB1ENR')
    a.lsls(3, 3, 31 - DMA2DEN_BIT, 'DMA2DEN to the sign bit')
    a.bcn(PL, 'RET', 'the DMA2D clock is off: leave it')
    a.lsls(1, 0, 8, 'DT << 8')
    a.cbz(0, 'WRITE', '0: AMTCR = 0 (off, stock)')
    a.imm8('adds', 1, 1, '| EN')
    a.lab('WRITE')
    a.lit(3, 'L_AMTCR')
    a.str_(1, 3, 'DMA2D_AMTCR')
    a.lab('RET')
    a.op(H(0xBD08), 'pop {r3, pc}', 'back to 0x080F9158 (the guiLoc read)')
    return a


STRINGS = [('S_GAP', b'dma2dGap')]


def layout():
    lits0 = [('L_RCC', RCC_AHB1ENR, ''), ('L_AMTCR', DMA2D_AMTCR, '')] + [(k, 0, '') for k, _ in STRINGS]
    code0, *_ = B16.assemble(code(), CODE, lits0)
    at, addr, blob = CODE + len(code0), {}, b''
    for k, s in STRINGS:
        addr[k] = at + len(blob)
        blob += s + b'\0' * (4 - len(s) % 4)
    lits = [('L_RCC', RCC_AHB1ENR, 'RCC AHB1ENR'), ('L_AMTCR', DMA2D_AMTCR, 'DMA2D AMTCR')] + [(k, addr[k], s.decode()) for k, s in STRINGS]
    c, listing, labels, code_end = B16.assemble(code(), CODE, lits)
    assert len(c) == len(code0)
    return c + blob, listing, labels, code_end, lits, addr


CODE_BYTES, CODE_LISTING, CODE_LABELS, CODE_CODE_END, CODE_LITS, STR_ADDR = layout()
CODE_END = CODE + len(CODE_BYTES)
GAP = CODE_LABELS['GAP']

EDITS = [
    # (id, addr, stock, base, new, base text, new text, what)
    ('P43', UNDERRUN_SITE, UNDERRUN_OLD, UNDERRUN_OLD, UNDERRUN_NEW,
     'ldr r1, [pc, #0x24]; ldr r3, [pc, #0x1c]; movs r2, #0x22; movs r0, #3',
     'ldr r1, [pc, #0x18]; ldr r3, [pc, #0x1c]; movs r2, #0x23; movs r0, #6',
     'checkForError: "LTDC FIFO Underrun Interrupt" logged as ERR (level 6, uploaded) instead of INF'),
    ('P40', READ_SITE, 'fff7a6fa', _t4(READ_SITE, READS, True).hex(), _t4(READ_SITE, GAP, True).hex(), f'bl #{READS:#x}', f'bl #{GAP:#x}',
     'UpdateFromGuiXml: GAP (v18\'s READS, then dma2dGap -> key 0x23 -> DMA2D_AMTCR)'),
    ('P21', VSLOT, b'0.53.8\0\0'.hex(), OLD_VERSION.hex(), NEW_VERSION.hex(), '"0.54.18"', '"0.54.19"', 'the app version string'),
]
ROM_EDITS = [('P44', CODE, CODE_BYTES.hex(), 'GAP, its literals and string (ROMFS region padding, after P42)')]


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
    out = sorted([(pid, a, bytes.fromhex(b), bytes.fromhex(n)) for pid, a, _, b, n, *_ in EDITS], key=lambda x: x[1])
    for x, y in zip(out, out[1:]):
        assert x[1] + len(x[2]) <= y[1], f'{x[0]} and {y[0]} overlap'
    return out


def check_table(stock, base):
    for pid, a, s, b, n, oi, ni, _ in EDITS:
        o = a - BASE
        s, b, n = bytes.fromhex(s), bytes.fromhex(b), bytes.fromhex(n)
        assert len(s) == len(b) == len(n), f'{pid}: lengths'
        assert stock[o:o + len(s)] == s, f'{pid} @{a:#x}: stock differs'
        assert base[o:o + len(b)] == b, f'{pid} @{a:#x}: {BASE_DIR} is {base[o:o + len(b)].hex()}, not {b.hex()}'
        assert reads_as(a, b, oi), f'{pid} @{a:#x}: {BASE_DIR} bytes do not read as {oi}: {lines(b, a)}'
        assert reads_as(a, n, ni), f'{pid} @{a:#x}: new bytes do not read as {ni}: {lines(n, a)}'
    ok, got = code_reads(CODE_BYTES)
    assert ok, f'P44 does not read as listed: {[(hex(x), t) for x, t, _ in got]}'
    o = CODE - BASE
    assert base[o:o + len(CODE_BYTES)] == b'\0' * len(CODE_BYTES), 'P44: v18 is not 0 there'
    assert ROM_USED_END <= CODE and CODE_END <= SLACK_END and CODE % 4 == 0, hex(CODE_END)
    w = lambda x: struct.unpack_from('<I', base, x - BASE)[0]
    cs = lambda x: base[w(x) - BASE:].split(b'\0')[0]
    assert cs(LIT_INF) == b'INF' and cs(LIT_ERR) == b'ERR', 'checkForError\'s literals are not "INF" / "ERR"'


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    base = open(os.path.join(FW, BASE_DIR, 'neeo_release.bin'), 'rb').read()
    bverify = json.load(open(os.path.join(FW, BASE_DIR, 'verify.json')))
    assert hashlib.sha256(stock).hexdigest() == STOCK_SHA
    assert hashlib.sha256(base).hexdigest() == BASE_SHA and cksum(base) == BASE_CRC, 'v18 image is not the built v18'
    assert bverify['passed'] and bverify['sha256'] == BASE_SHA, 'v18 verify.json does not vouch for this v18'
    img = Image(base)
    assert img.header_ok() and img.version == bytes([0, 53, 8, 0])
    check_table(stock, base)
    out = bytearray(base)
    applied, rows = [], {r[1]: r for r in EDITS}
    for pid, addr, old, new in edits(stock):
        o = addr - BASE
        assert 0x1000 <= o and o + len(old) <= img.rom_off
        out[o:o + len(new)] = new
        r = rows[addr]
        applied.append(dict(id=pid, addr='0x%08x' % addr, file_offset='0x%05x' % o, length=len(new), stock=r[2],
                            old=old.hex(), new=new.hex(), old_insn=r[5], new_insn=r[6], what=r[7]))
    o = CODE - BASE
    out[o:o + len(CODE_BYTES)] = CODE_BYTES
    applied.append(dict(id='P44', addr='0x%08x' % CODE, file_offset='0x%05x' % o, length=len(CODE_BYTES), stock=None,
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
                gap=dict(start='0x%08x' % CODE, end='0x%08x' % CODE_END, bytes=len(CODE_BYTES), code_bytes=CODE_CODE_END - CODE,
                         labels={k: '0x%08x' % v for k, v in CODE_LABELS.items() if not k.startswith(('L_', 'S_'))},
                         listing=lst(CODE_LISTING), strings={k: '0x%08x' % v for k, v in STR_ADDR.items()}),
                bytes_changed=len(diff), patches=applied)
    json.dump(meta, open(os.path.join(OUT, 'build.json'), 'w'), indent=1)
    print('built v19', meta['crc'], len(out), 'bytes; app version', VERSION, ';', len(applied), 'sites,', len(diff),
          f'bytes changed against {BASE_DIR}; {CODE_CODE_END - CODE} B of code, {len(CODE_BYTES)} B with literals and strings')
    return meta


def show():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    base = open(os.path.join(FW, BASE_DIR, 'neeo_release.bin'), 'rb').read()
    check_table(stock, base)
    for pid, a, s, b, n, oi, ni, what in EDITS:
        print(f'{pid:5s} {a:08x}  {what}\n          {oi} -> {ni}')
    for at, t, w in CODE_LISTING:
        print(f'          {at:08x}: {t:34s} {w}')
    for k, v, w in CODE_LITS:
        print(f'          {CODE_LABELS[k]:08x}: .word 0x{v:08x}  {w}')


if __name__ == '__main__':
    show() if '--show' in sys.argv else main()
