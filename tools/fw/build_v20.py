"""Build data/firmware/v20/neeo_release.bin: v19 + a live picture with no copy (swap) + varLocal (docs/FIRMWARE-V20.md).

The wobble (23 Dec, on v19): while live frames arrive the whole screen shifts (both layers, the Wi-Fi icon too) and v19
uploads "LTDC FIFO underrun" lines. It follows the frame's area: 224 x 168, 256 x 192 and 288 x 216 are steady (even at
8 fps), 320 x 240 and 448 x 336 wobble (even at 0.5 fps). A DMA2D gap and the areas on layer 0 did not help. What
grows with the area each frame is P33's copy: CopyTo (0x081170D4) is newlib's memcpy (0x0813B5D0) on the CPU, word by
word from the decoded frame's slot to the stored picture's slot, both in SDRAM, the whole frame in one call, under the
ContentManager mutex (interrupts and the scheduler stay on; no DMA2D). And the step between 288 x 216 and 320 x 240 is
the slab class: w x h x 2 + 0x13 = 124 435 B (288 x 216) is a Generic128k slot (stride 0x21F08), 153 619 B (320 x 240)
a Generic300k slot (stride 0x493F0) and 301 075 B (448 x 336) a Generic700k one: other pools, elsewhere in the SDRAM.
Which of the two (the copy's length or the pool's place) breaks the scan-out is not known offline; the server's sizes
s304 (Generic128k, 138 643 B) and s312 (Generic300k, 144 787 B) tell them apart on the device.
v20 does not copy at all: the stored picture takes the new frame's slot, the new picture takes the old one and is
freed with it. The decode stays (one write of the frame); the copy (a read and a write of it) is gone.

  P32  0x080EE150  the picture loop's "done": bl P33 (v16's loop, still in place, now unreached) -> bl LIVE (P46).
  P46  0x081CA41C  LIVE: v16's loop (download, decode, the ContentManager mutex, the stored picture by its address, the
                   size check, the mark +0x39, unlock, free), plus:
                     - the address may end in "live" (as v15..v19: the frame copied over the stored one) or in "swap";
                     - "swap": the two ImageContents' slot pointers (+4) exchanged under the mutex (when neither holder
                       is split, +8 = 0; else the copy, as before); the stored picture shows the new slot at its next
                       draw (the Image draw reads +4 every time, 0x08124FC8), the old slot goes back to its pool with
                       the new ImageContent.
                   RD20: v19's GAP (v18's reads, dma2dGap), then appConfig varLocal -> config key 0x24.
                   VARLOC: when a guidata variable changed (Scope::HasChanged) and varLocal is 1, the scope's flag is
                   cleared (0x0811A49C, as the stock path) without the full redraw (0x20002280): layer-1 widgets are
                   drawn every frame anyway and read their [[variable]] then. Otherwise (absent, 0, anything else):
                   stock.
  P40  0x080F9154  v19's bl GAP -> bl RD20.
  P45  0x08119710  the render's HasChanged branch: bne.w 0x081195C6 (set the full redraw) -> bne.w VARLOC.
  P21  "0.54.20".

usage: python3 tools/fw/build_v20.py [--show]
"""
import sys, os, json, struct, hashlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
from build_v12 import _t4, H, lines
from build_v15 import mov_hi, add_imm_t3, addw
import build_v15 as B15
import build_v16 as B16
import build_v17 as B17
import build_v18 as B18
import build_v19 as B19

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
OUT = os.path.join(FW, 'v20')
BASE = 0x080E0000
STOCK_SHA = B16.STOCK_SHA
BASE_DIR, BASE_SHA, BASE_CRC = 'v19', 'a063e536d4e397a667a584cc2dc866377bd5ebb567323be4c97399fecbc7cdd7', 0xb99912b9
VERSION = '0.54.20'
VSLOT = B16.VSLOT
OLD_VERSION = b'0.54.19\0'
NEW_VERSION = VERSION.encode('ascii') + b'\0' * (8 - len(VERSION))

# the picture loop (docs/FIRMWARE-V15.md, V16.md): the same stock functions as v16's P33
from build_v15 import (DONE, DOWNLOAD, IDENTIFY, IM_ALIVE, SUSPEND, LOCK, UNLOCK, FIND as MAPFIND, SIZE, NET, WATCHDOG,
                       SUSPENDER, CM_MUTEX, GUI, CM_OFF, LIVE_WORD, HOOK, EQ, NE, LO)
SWAP_WORD = struct.unpack('<I', b'swap')[0]
OLD_LOOP = B16.CAVE           # 0x0815B41C: v16's P33 (v16..v19), left in place, reached by nothing in v20
MARK = B16.MARK               # 0x39
SLOT, SPLIT = 4, 8            # ImageContent +4: its slot (GenericSlotHolder m_data), +8: the holder's split byte

# the render (0x081195A0) and its scope (docs/FIRMWARE-V19.md section 7)
VAR_SITE = 0x08119710         # bne.w 0x081195C6 after Scope::HasChanged (0x0811A454) at 0x0811970A
FULL_PATH = 0x081195C6        # stock: +0x9C8 = 0, the full-redraw global 0x20002280 = 1, the scope's flag cleared
AFTER = 0x081195D8            # stock: the render goes on (ldr.w r6, [r4, #0x360])
SCOPE_CLEAR = 0x0811A49C      # Scope: the changed flag cleared (r0 = the scope, GUI + 0x994)
HAS_CHANGED = 0x0811A454
FULL_FLAG = 0x20002280
KEY_VAR = 0x24

ATTR, FIND, ATOI, GAP = B18.ATTR, B18.CODE_LABELS['FIND'], B18.CODE_LABELS['ATOI'], B19.GAP
READ_SITE = B18.READ_SITE     # 0x080F9154
CODE = B19.CODE_END           # 0x081CA41C, 4-aligned, after v19's P44
ROM_USED_END, SLACK_END = B17.ROM_USED_END, B17.SLACK_END
LS = 0x9


class Asm(B19.Asm):
    def str_imm(self, rt, rn, imm, what=''):
        assert imm % 4 == 0 and imm < 128
        self.op(H(0x6000 | ((imm >> 2) << 6) | (rn << 3) | rt), f'str r{rt}, [r{rn}' + ((f', #{imm}]' if imm < 10 else f', #{imm:#x}]') if imm else ']'), what)

    def orrs(self, rdn, rm, what=''):
        self.op(H(0x4300 | (rm << 3) | rdn), f'orrs r{rdn}, r{rm}', what)


def code():
    a = Asm()
    # ── LIVE: the picture loop's "done" (P32), r0 = the queue, r1 = the item, r4 = the collector ─────────────────────
    a.lab('LIVE')
    a.op(H(0xE92D, 0x41FF), 'push.w {r0, r1, r2, r3, r4, r5, r6, r7, r8, lr}',
         '40 bytes, as v16\'s P33: [sp] holder, [sp+4] its split byte, [sp+8] size, [sp+12] the mode (0 copy, 1 swap)')
    a.op(mov_hi(8, 1), 'mov r8, r1', 'r8 = the queue item (its address string at +0xc: data +0x10, length +0x14)')
    a.lit(7, 'L_NET', 'r7 = 0x20001460, the network (the base for the watchdog, suspender and GUI pointers)')
    a.ldr(2, 1, 0x14, 'length')
    a.cmpi(2, 4)
    a.bcn(LO, 'DONE', 'shorter than 4: a normal picture')
    a.ldr(3, 1, 0x10, 'data')
    a.op(H(0x4413), 'add r3, r2')
    a.op(H(0xF853, 0x3C04), 'ldr r3, [r3, #-0x4]', 'its last 4 bytes')
    a.lit(2, 'L_LIVE')
    a.cmpr(3, 2)
    a.bcn(EQ, 'M_COPY', '"...live": the copy, as v15..v19')
    a.lit(2, 'L_SWAP')
    a.cmpr(3, 2)
    a.bcn(NE, 'DONE', 'neither: a normal picture, the stock done')
    a.movs(2, 1, '"...swap": no copy')
    a.b('M_SET')
    a.lab('M_COPY')
    a.movs(2, 0)
    a.lab('M_SET')
    a.strsp(2, 12, 'the mode, for every frame of this address')
    a.lab('LOOP')
    a.ldrw(0, 7, WATCHDOG - NET, '*0x200015F4')
    a.bl(IM_ALIVE, 'SWWatchdog ImAlive, as the stock loop after each picture')
    a.op(addw(0, 7, SUSPENDER - NET), f'addw r0, r7, #{SUSPENDER - NET:#x}', '0x20001574')
    a.bl(SUSPEND, 'SuspendOnRequest, as in the stock loop')
    a.movs(0, 0)
    a.strsp(0, 0, 'holder: none')
    a.strsp(0, 4, 'split 0 (as the stock loop\'s holder)')
    a.mov(0, 7, 'the network')
    a.op(add_imm_t3(1, 8, 0xC), 'add.w r1, r8, #0xc', '&address')
    a.op(H(0x466A), 'mov r2, sp', '&holder')
    a.bl(DOWNLOAD, 'download the same address again (the server holds it until a new frame)')
    a.mov(0, 4)
    a.op(H(0x4669), 'mov r1, sp')
    a.bl(IDENTIFY, 'identify and decode: ImageContent or 0 (no data, 204, not a picture)')
    a.mov(5, 0, 'r5 = the new picture')
    a.ldrsp(0, 0)
    a.cbz(0, 'NOHOLD')
    a.vcall(0, 4, 'the download buffer freed (holder +4: delete)')
    a.lab('NOHOLD')
    a.cmpi(5, 0)
    a.bcn(EQ, 'DONE', 'no picture: stop')
    a.lit(0, 'L_MUTEX')
    a.bl(LOCK, 'the ContentManager mutex (as AddExternalImageContent)')
    a.ldrw(0, 7, GUI - NET, '*0x20001510, the GUI')
    a.ldr(0, 0, 4)
    a.op(addw(6, 0, CM_OFF), 'addw r6, r0, #0x8d0', 'r6 = the ContentManager')
    a.op(add_imm_t3(0, 6, 0x24), 'add.w r0, r6, #0x24', 'its map of stored pictures')
    a.op(add_imm_t3(1, 8, 0xC), 'add.w r1, r8, #0xc')
    a.bl(MAPFIND, 'the entry of this address, or the map end')
    a.ldr(1, 6, 0x28)
    a.ldr(2, 6, 0x2C)
    a.op(H(0x4411), 'add r1, r2', 'the map end (data + size, as 0x081121C2)')
    a.cmpr(0, 1)
    a.bcn(EQ, 'UNLOCK', 'gone from the cache: stop')
    a.ldr(6, 0, 0x10, 'r6 = the stored picture (kept to the end of the round)')
    a.mov(0, 5)
    a.bl(SIZE, 'byte size of the new one (width x height x planes x format bytes)')
    a.strsp(0, 8)
    a.mov(0, 6)
    a.bl(SIZE, 'byte size of the stored one')
    a.ldrsp(1, 8)
    a.cmpr(0, 1)
    a.bcn(NE, 'UNLOCK', 'another size: stop')
    a.ldrsp(3, 12)
    a.cbz(3, 'COPY', 'mode 0: the copy')
    a.ldrb(0, 5, SPLIT, 'the new holder\'s split byte')
    a.ldrb(1, 6, SPLIT, 'the stored one\'s')
    a.orrs(0, 1)
    a.bcn(NE, 'COPY', 'a split (chained) holder: the copy, as before')
    a.ldr(0, 5, SLOT, 'the new frame\'s slot')
    a.ldr(1, 6, SLOT, 'the stored picture\'s slot')
    a.str_imm(0, 6, SLOT, 'the stored picture now shows the new frame\'s pixels (no copy)')
    a.str_imm(1, 5, SLOT, 'the new picture takes the old slot: freed with it below')
    a.b('MARK')
    a.lab('COPY')
    a.ldr(0, 6, 4, 'the stored picture\'s holder')
    a.ldr(3, 0, 0); a.ldr(3, 3, 8)
    a.op(H(0x4798), 'blx r3', 'its data pointer (GetDataPtr, holder +8)')
    a.mov(1, 0, 'r1 = destination')
    a.ldr(0, 5, 4, 'the new picture\'s holder')
    a.ldr(3, 0, 0)
    a.ldrw(12, 3, 0x2C, 'its CopyTo')
    a.movs(2, 0, 'from offset 0')
    a.ldrsp(3, 8, 'its byte size')
    a.op(H(0x47E0), 'blx ip', 'CopyTo(holder, destination, 0, size): the new pixels over the stored ones')
    a.lab('MARK')
    a.movs(3, 1)
    a.op(B16.strb_w(3, 6, MARK), f'strb.w r3, [r6, #{MARK:#x}]', 'the mark: P35 draws the Button showing it, alone (v16)')
    a.lit(0, 'L_MUTEX')
    a.bl(UNLOCK)
    a.vcall(5, 4, 'the new picture freed (copy: its decode buffer; swap: the old slot)')
    a.b('LOOP')
    a.lab('UNLOCK')
    a.lit(0, 'L_MUTEX')
    a.bl(UNLOCK)
    a.vcall(5, 4, 'the new picture freed')
    a.lab('DONE')
    a.ldr(0, 4, 0, 'the queue (collector +0), as the stock call')
    a.op(mov_hi(1, 8), 'mov r1, r8')
    a.bl(DONE, 'the stock "done" for the queue item')
    a.op(H(0xE8BD, 0x81FF), 'pop.w {r0, r1, r2, r3, r4, r5, r6, r7, r8, pc}', 'back to the picture loop (0x080EE154)')
    # ── RD20: from UpdateFromGuiXml (P40), r4 = the <appConfig> element, r5 = the config ────────────────────────────
    a.lab('RD20')
    a.op(H(0xB508), 'push {r3, lr}', 'UpdateFromGuiXml: r4 = <appConfig>, r5 = the config')
    a.call(GAP, "v19's GAP: v18's reads, then dma2dGap (r4, r5 kept)")
    a.lit(3, 'S_VAR')
    a.mov(2, 4)
    a.movs(1, KEY_VAR)
    a.mov(0, 5)
    a.call(ATTR, f'key {KEY_VAR:#x} = appConfig varLocal (if present)')
    a.op(H(0xBD08), 'pop {r3, pc}', 'back to 0x080F9158 (the guiLoc read)')
    # ── VARLOC: the render, a guidata variable changed; r4 = the GUI, r5 = its scope (GUI + 0x994) ─────────────────
    a.lab('VARLOC')
    a.movs(0, KEY_VAR)
    a.call(FIND, 'v18\'s FIND: the config string of key 0x24, or 0 (no entry made; r4.. kept)')
    a.call(ATOI, 'v18\'s ATOI: 0..999, else -1')
    a.cmpi(0, 1)
    a.bcn(EQ, 'LOCAL', 'varLocal = 1')
    a.bw(FULL_PATH, 'otherwise stock: the full redraw')
    a.lab('LOCAL')
    a.mov(0, 5)
    a.call(SCOPE_CLEAR, 'the scope\'s changed flag cleared, as the stock path does')
    a.bw(AFTER, 'on with the render, no full redraw (0x20002280 untouched)')
    return a


STRINGS = [('S_VAR', b'varLocal')]
LITS = [('L_LIVE', LIVE_WORD, '"live"'), ('L_SWAP', SWAP_WORD, '"swap"'), ('L_NET', NET, 'the network'), ('L_MUTEX', CM_MUTEX, 'ContentManager mutex')]


def layout():
    lits0 = LITS + [(k, 0, '') for k, _ in STRINGS]
    code0, *_ = B16.assemble(code(), CODE, lits0)
    at, addr, blob = CODE + len(code0), {}, b''
    for k, s in STRINGS:
        addr[k] = at + len(blob)
        blob += s + b'\0' * (4 - len(s) % 4)
    lits = LITS + [(k, addr[k], s.decode()) for k, s in STRINGS]
    c, listing, labels, code_end = B16.assemble(code(), CODE, lits)
    assert len(c) == len(code0)
    return c + blob, listing, labels, code_end, lits, addr


CODE_BYTES, CODE_LISTING, CODE_LABELS, CODE_CODE_END, CODE_LITS, STR_ADDR = layout()
CODE_END = CODE + len(CODE_BYTES)
LIVE, RD20, VARLOC = CODE_LABELS['LIVE'], CODE_LABELS['RD20'], CODE_LABELS['VARLOC']

EDITS = [
    # (id, addr, stock, base, new, base text, new text, what)
    ('P32', HOOK, _t4(HOOK, DONE, True).hex(), _t4(HOOK, OLD_LOOP, True).hex(), _t4(HOOK, LIVE, True).hex(),
     f'bl #{OLD_LOOP:#x}', f'bl #{LIVE:#x}', 'the picture loop\'s "done" goes through LIVE (P46) instead of v16\'s P33'),
    ('P40', READ_SITE, 'fff7a6fa', _t4(READ_SITE, GAP, True).hex(), _t4(READ_SITE, RD20, True).hex(), f'bl #{GAP:#x}',
     f'bl #{RD20:#x}', 'UpdateFromGuiXml: RD20 (v19\'s GAP, then varLocal -> key 0x24)'),
    ('P45', VAR_SITE, B17.t3_bcond(VAR_SITE, FULL_PATH, NE).hex(), B17.t3_bcond(VAR_SITE, FULL_PATH, NE).hex(),
     B17.t3_bcond(VAR_SITE, VARLOC, NE).hex(), f'bne.w #{FULL_PATH:#x}', f'bne.w #{VARLOC:#x}',
     'the render: a changed guidata variable goes through VARLOC (varLocal = 1: no full redraw)'),
    ('P21', VSLOT, b'0.53.8\0\0'.hex(), OLD_VERSION.hex(), NEW_VERSION.hex(), '"0.54.19"', '"0.54.20"', 'the app version string'),
]
ROM_EDITS = [('P46', CODE, CODE_BYTES.hex(), 'LIVE (the loop, copy or swap), RD20, VARLOC, literals and string (ROMFS region padding, after P44)')]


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
    assert ok, f'P46 does not read as listed: {[(hex(x), t) for x, t, _ in got]}'
    o = CODE - BASE
    assert base[o:o + len(CODE_BYTES)] == b'\0' * len(CODE_BYTES), 'P46: v19 is not 0 there'
    assert ROM_USED_END <= CODE and CODE_END <= SLACK_END and CODE % 4 == 0, hex(CODE_END)
    # the render's branch as the design takes it: HasChanged, then cmp r0, #0; bne.w FULL_PATH; b AFTER
    t = [x[1] for x in lines(base[0x08119708 - BASE:0x08119716 - BASE], 0x08119708)]
    assert t == ['mov r0, r5', f'bl #{HAS_CHANGED:#x}', 'cmp r0, #0', f'bne.w #{FULL_PATH:#x}', f'b #{AFTER:#x}'], t


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    base = open(os.path.join(FW, BASE_DIR, 'neeo_release.bin'), 'rb').read()
    bverify = json.load(open(os.path.join(FW, BASE_DIR, 'verify.json')))
    assert hashlib.sha256(stock).hexdigest() == STOCK_SHA
    assert hashlib.sha256(base).hexdigest() == BASE_SHA and cksum(base) == BASE_CRC, 'v19 image is not the built v19'
    assert bverify['passed'] and bverify['sha256'] == BASE_SHA, 'v19 verify.json does not vouch for this v19'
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
    applied.append(dict(id='P46', addr='0x%08x' % CODE, file_offset='0x%05x' % o, length=len(CODE_BYTES), stock=None,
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
                code=dict(start='0x%08x' % CODE, end='0x%08x' % CODE_END, bytes=len(CODE_BYTES), code_bytes=CODE_CODE_END - CODE,
                          room_left=SLACK_END - CODE_END,
                          labels={k: '0x%08x' % v for k, v in CODE_LABELS.items() if not k.startswith(('L_', 'S_'))},
                          listing=lst(CODE_LISTING), strings={k: '0x%08x' % v for k, v in STR_ADDR.items()}),
                bytes_changed=len(diff), patches=applied)
    json.dump(meta, open(os.path.join(OUT, 'build.json'), 'w'), indent=1)
    print('built v20', meta['crc'], len(out), 'bytes; app version', VERSION, ';', len(applied), 'sites,', len(diff),
          f'bytes changed against {BASE_DIR}; {CODE_CODE_END - CODE} B of code, {len(CODE_BYTES)} B with literals and strings,'
          f' {SLACK_END - CODE_END} B of the padding left')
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
