"""Build the v16 app image into data/firmware/v16/. Offline; serves, installs and writes nothing else.

v16 = v15 (build_v15.py, crc 0xc3852e0f) with the live picture redrawn ALONE, not the whole screen (docs/FIRMWARE-V16.md).
On v15 each live frame set the GUI's redraw-all flag (0x08117DFC, Manager +0x9C8). The next frame then turned that into
the full-redraw global (0x20002280): every widget painted again, back to front, and all 800 rows copied to the panel.
That is the "everything jiggles" of 22 Dec. v16:
  P33   the live loop (v15's cave, same place and size), after a frame is copied over the stored picture: no redraw-all.
        It marks the stored picture instead: ImageContent +0x39 = 1 (a padding byte: +0x38 is a byte, +0x40 a u64;
        nothing reads or writes +0x39 of a picture). Under the ContentManager mutex, after the copy, before unlock.
  P34   ShouldDraw (0x0811A27C), the path for a layer-0 widget when no full redraw runs (0x0811A294, v4's P12 hook):
        goes to P35 first.
  P35   new code in __gnu_Unwind_Save_WMMXD (0x0815C3CC; iWMMXt coprocessor code: it faults on this Cortex-M7, and
        nothing reaches it, as no unwind entry in this image pops WMMX registers): if the widget is a Button (vtable
        0x081D7F68) whose picture (its Image at +0x88, that Image's content at +0xA8 = Button +0x130) is marked: clear
        the mark and draw it now (the stock "dirty" return, 0x0811A28A: clear +0x73, return 1). Else on to v4's P12 as
        before (r2 = 0, r3 = the widget).
        So the Button repaints alone, as a focus change does: its background, then its Image draws the stored picture
        (the new pixels), and only its rows are copied to the panel.
  P21   the app version string "0.54.15" -> "0.54.16" (0x081653D4)
Everything else is v15's byte for byte (the ROMFS too: the memory at start is v15's). The recovery and bootloader images
are never read or written.

usage: python3 tools/fw/build_v16.py           build data/firmware/v16/
       python3 tools/fw/build_v16.py --show    list the sites and the code (writes nothing)
"""
import sys, os, json, struct, hashlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
from build_v12 import _t4, H, lines, ldr_imm
import build_v15 as B15
from build_v15 import (mov_hi, add_imm_t3, addw, ldr_w, DONE, DOWNLOAD, IDENTIFY, IM_ALIVE, SUSPEND, DELAY, LOCK, UNLOCK, FIND,
                       MAP_END, SIZE, REDRAW, NET, WATCHDOG, SUSPENDER, CM_MUTEX, GUI, CM_OFF, LIVE_WORD, HOOK, CAVE,
                       DEAD_LO, DEAD_END, EQ, NE, LO)

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
OUT = os.path.join(FW, 'v16')
BASE = 0x080E0000
STOCK_SHA = B15.STOCK_SHA
BASE_DIR, BASE_SHA, BASE_CRC = 'v15', '4526fd8634879ca3ba75c29dce927214fd4026676e522557eea26559896db5f8', 0xc3852e0f
VERSION = '0.54.16'
VSLOT = B15.VSLOT
OLD_VERSION = b'0.54.15\0'
NEW_VERSION = VERSION.encode('ascii') + b'\0' * (8 - len(VERSION))

# ShouldDraw and the classes the new check reads (docs/FIRMWARE-V16.md §2)
SHOULD_DRAW = 0x0811A27C      # widget r0 -> 1 = draw it now; r1 and ip kept (FIRMWARE-V4 §1.4)
P12_SITE = 0x0811A294         # its layer-0 / no-full-redraw path: v4's P12 b.w 0x0815ACA8 (stock ldrb.w r0, [r0, #0x73])
P12_CAVE = 0x0815ACA8         # v4's P12: the dirty byte, see-through widgets deferred to a full redraw
DIRTY_RET = 0x0811A28A        # stock: movs r2, #0; strb.w r2, [r3, #0x73]; movs r0, #1; bx lr
BUTTON_VT = 0x081D7F68        # guilib::Button (typeinfo "N6guilib6ButtonE"); its Image at +0x88
IMAGE_VT = 0x081D7DE8         # guilib::Image (typeinfo "N6guilib5ImageE"); its content at +0xA8
BUTTON_CONTENT = 0x88 + 0xA8  # = 0x130
MARK = 0x39                   # ImageContent: +0x38 a byte, +0x40 a u64: +0x39 is padding
CODE = 0x0815C3CC             # P35: __gnu_Unwind_Save_WMMXD (68 bytes of stcl p1, ...; bx lr)
CODE_DEAD_END = 0x0815C410    # its end (__gnu_Unwind_Restore_WMMXC follows)


# ── a small two-pass Thumb assembler (as build_v15); every line is checked against capstone ─────────────────────────
def strb_w(rt, rn, imm):
    assert 0 <= imm < 4096
    return H(0xF880 | rn, (rt << 12) | imm)


def ldrb_w(rt, rn, imm):
    assert 0 <= imm < 4096
    return H(0xF890 | rn, (rt << 12) | imm)


class Asm:
    def __init__(self):
        self.P = []

    def op(self, b, text, what=''):
        self.P.append((None, len(b), lambda at, L, b=b: b, lambda at, L, t=text: t, what))

    def lab(self, name):
        self.P.append((name, 0, lambda at, L: b'', lambda at, L: '', ''))

    def bl(self, target, what=''):
        self.P.append((None, 4, lambda at, L: _t4(at, target, True), lambda at, L: f'bl #{target:#x}', what))

    def bw(self, target, what=''):
        self.P.append((None, 4, lambda at, L: _t4(at, target, False), lambda at, L: f'b.w #{target:#x}', what))

    def bc(self, cond, label, mn, what=''):
        def enc(at, L):
            off = L[label] - (at + 4)
            assert off % 2 == 0 and -256 <= off <= 254, (label, off)
            return H(0xD000 | (cond << 8) | ((off >> 1) & 0xFF))
        self.P.append((None, 2, enc, lambda at, L: f'{mn} #{L[label]:#x}', what))

    def b(self, label, what=''):
        def enc(at, L):
            off = L[label] - (at + 4)
            assert off % 2 == 0 and -2048 <= off <= 2046
            return H(0xE000 | ((off >> 1) & 0x7FF))
        self.P.append((None, 2, enc, lambda at, L: f'b #{L[label]:#x}', what))

    def cbz(self, rn, label, what=''):
        def enc(at, L):
            off = L[label] - (at + 4)
            assert off % 2 == 0 and 0 <= off <= 126, (label, off)
            return H(0xB100 | ((off >> 6) << 9) | (((off >> 1) & 0x1F) << 3) | rn)
        self.P.append((None, 2, enc, lambda at, L: f'cbz r{rn}, #{L[label]:#x}', what))

    def lit(self, rt, name, what=''):
        def enc(at, L):
            off = L[name] - ((at + 4) & ~3)
            assert off % 4 == 0 and 0 <= off < 1024
            return H(0x4800 | (rt << 8) | (off >> 2))
        self.P.append((None, 2, enc, lambda at, L: f'ldr r{rt}, [pc, #{L[name] - ((at + 4) & ~3):#x}]', what))

    def ldr(self, rt, rn, imm, what=''):
        self.op(ldr_imm(rt, rn, imm), f'ldr r{rt}, [r{rn}' + ((f', #{imm}]' if imm < 10 else f', #{imm:#x}]') if imm else ']'), what)

    def ldrw(self, rt, rn, imm, what=''):
        self.op(ldr_w(rt, rn, imm), f'ldr.w {reg(rt)}, [r{rn}, #{imm:#x}]', what)

    def vcall(self, r, what):
        if r:
            self.op(H(0x4600 | (r << 3)), f'mov r0, r{r}')
        self.ldr(3, 0, 0)
        self.ldr(3, 3, 4)
        self.op(H(0x4798), 'blx r3', what)


def reg(r):
    return {12: 'ip'}.get(r, f'r{r}')


def assemble(asm, A, lits):
    L, at = {}, A
    for name, size, *_ in asm.P:
        if name:
            L[name] = at
        at += size
    code_end = at
    pad = (-at) % 4
    at += pad
    for name, _, _ in lits:
        L[name] = at
        at += 4
    code, listing, at = b'', [], A
    for name, size, enc, text, what in asm.P:
        if name:
            continue
        b = enc(at, L)
        assert len(b) == size
        listing.append((at, text(at, L), what))
        code += b
        at += size
    code += b'\0\xbf' * (pad // 2)          # nop
    for name, v, what in lits:
        code += struct.pack('<I', v)
    return code, listing, L, code_end


# ── P33: v15's live loop, the redraw-all replaced by the picture's mark ───────────────────────────────────────────────
def loop():
    a = Asm()
    a.op(H(0xE92D, 0x41FF), 'push.w {r0, r1, r2, r3, r4, r5, r6, r7, r8, lr}',
         '40 bytes, sp stays 8-aligned; the r0..r3 slots are the work slots: [sp] holder, [sp+4] its split byte, [sp+8] size')
    a.op(mov_hi(8, 1), 'mov r8, r1', 'r8 = the queue item (its address string at +0xc: data +0x10, length +0x14); r4 = the collector')
    a.lit(7, 'L_NET', 'r7 = 0x20001460, the network; the watchdog, suspender and GUI pointers are near it')
    a.ldr(2, 1, 0x14, 'length')
    a.op(H(0x2A04), 'cmp r2, #4')
    a.bc(LO, 'DONE', 'blo', 'shorter than "live": a normal picture')
    a.ldr(3, 1, 0x10, 'data')
    a.op(H(0x4413), 'add r3, r2')
    a.op(H(0xF853, 0x3C04), 'ldr r3, [r3, #-0x4]', 'its last 4 bytes')
    a.lit(2, 'L_LIVE')
    a.op(H(0x4293), 'cmp r3, r2')
    a.bc(NE, 'DONE', 'bne', 'not "...live": a normal picture, the stock done')
    a.lab('LOOP')
    a.ldrw(0, 7, WATCHDOG - NET, '*0x200015F4')
    a.bl(IM_ALIVE, 'SWWatchdog ImAlive, as the stock loop after each picture')
    a.op(addw(0, 7, SUSPENDER - NET), f'addw r0, r7, #{SUSPENDER - NET:#x}', '0x20001574')
    a.bl(SUSPEND, 'SuspendOnRequest: sleep / the update service can hold this thread here, as in the stock loop')
    a.op(H(0x2000), 'movs r0, #0')
    a.op(H(0x9000), 'str r0, [sp]', 'holder: none')
    a.op(H(0x9001), 'str r0, [sp, #4]', 'split 0 (as the stock loop\'s holder)')
    a.op(H(0x4638), 'mov r0, r7', 'the network')
    a.op(add_imm_t3(1, 8, 0xC), 'add.w r1, r8, #0xc', '&address')
    a.op(H(0x466A), 'mov r2, sp', '&holder')
    a.bl(DOWNLOAD, 'download the same address again (the server holds it until a new frame)')
    a.op(H(0x4620), 'mov r0, r4')
    a.op(H(0x4669), 'mov r1, sp')
    a.bl(IDENTIFY, 'identify and decode: ImageContent or 0 (no data, 204, not a picture)')
    a.op(H(0x4605), 'mov r5, r0', 'r5 = the new picture')
    a.op(H(0x9800), 'ldr r0, [sp]')
    a.cbz(0, 'NOHOLD')
    a.vcall(0, 'the download buffer freed (holder +4: delete)')
    a.lab('NOHOLD')
    a.op(H(0x2D00), 'cmp r5, #0')
    a.bc(EQ, 'DONE', 'beq', 'no picture: stop')
    a.lit(0, 'L_MUTEX')
    a.bl(LOCK, 'the ContentManager mutex (as AddExternalImageContent)')
    a.ldrw(0, 7, GUI - NET, '*0x20001510, the GUI')
    a.ldr(0, 0, 4)
    a.op(addw(6, 0, CM_OFF), 'addw r6, r0, #0x8d0', 'r6 = the ContentManager')
    a.op(add_imm_t3(0, 6, 0x24), 'add.w r0, r6, #0x24', 'its map of stored pictures')
    a.op(add_imm_t3(1, 8, 0xC), 'add.w r1, r8, #0xc')
    a.bl(FIND, 'the entry of this address, or the map end')
    a.ldr(1, 6, 0x28)
    a.ldr(2, 6, 0x2C)
    a.op(H(0x4411), 'add r1, r2', 'the map end (data + size, as 0x081121C2)')
    a.op(H(0x4288), 'cmp r0, r1')
    a.bc(EQ, 'UNLOCK', 'beq', 'gone from the cache: stop')
    a.ldr(6, 0, 0x10, 'r6 = the stored picture (kept to the end of the round)')
    a.op(H(0x4628), 'mov r0, r5')
    a.bl(SIZE, 'byte size of the new one (width x height x planes x format bytes)')
    a.op(H(0x9002), 'str r0, [sp, #8]')
    a.op(H(0x4630), 'mov r0, r6')
    a.bl(SIZE, 'byte size of the stored one')
    a.op(H(0x9902), 'ldr r1, [sp, #8]')
    a.op(H(0x4288), 'cmp r0, r1')
    a.bc(NE, 'UNLOCK', 'bne', 'another size: stop')
    a.ldr(0, 6, 4, 'the stored picture\'s holder')
    a.ldr(3, 0, 0); a.ldr(3, 3, 8)
    a.op(H(0x4798), 'blx r3', 'its data pointer (GetDataPtr, holder +8)')
    a.op(H(0x4601), 'mov r1, r0', 'r1 = destination')
    a.ldr(0, 5, 4, 'the new picture\'s holder')
    a.ldr(3, 0, 0)
    a.ldrw(12, 3, 0x2C, 'its CopyTo (r6 stays the stored picture)')
    a.op(H(0x2200), 'movs r2, #0', 'from offset 0')
    a.op(H(0x9B02), 'ldr r3, [sp, #8]', 'its byte size')
    a.op(H(0x47E0), 'blx ip', 'CopyTo(holder, destination, 0, size): the new pixels over the stored ones')
    a.op(H(0x2301), 'movs r3, #1')
    a.op(strb_w(3, 6, MARK), f'strb.w r3, [r6, #{MARK:#x}]', 'the mark: P35 draws the Button showing it, alone (v15: redraw all)')
    a.lit(0, 'L_MUTEX')
    a.bl(UNLOCK)
    a.vcall(5, 'the new picture freed (its decode buffer with it)')
    a.b('LOOP')
    a.lab('UNLOCK')
    a.lit(0, 'L_MUTEX')
    a.bl(UNLOCK)
    a.vcall(5, 'the new picture freed')
    a.lab('DONE')
    a.ldr(0, 4, 0, 'the queue (collector +0), as the stock call')
    a.op(mov_hi(1, 8), 'mov r1, r8')
    a.bl(DONE, 'the stock "done" for the queue item')
    a.op(H(0xE8BD, 0x81FF), 'pop.w {r0, r1, r2, r3, r4, r5, r6, r7, r8, pc}', 'back to the picture loop (0x080EE154; r0..r3 are not read there)')
    return a


LOOP_LITS = B15.LITS


# ── P35: ShouldDraw's check for a marked live picture ────────────────────────────────────────────────────────────────
def check_code():
    a = Asm()
    a.ldr(0, 3, 0, 'r3 = r0 = the widget, r2 = 0 (ShouldDraw at 0x0811A294): its vtable')
    a.lit(2, 'L_BUTTON')
    a.op(H(0x4290), 'cmp r0, r2')
    a.bc(NE, 'P12', 'bne', 'not a Button: as v15')
    a.ldrw(0, 3, BUTTON_CONTENT, 'its Image\'s picture (Button +0x88, Image +0xa8)')
    a.cbz(0, 'P12', 'none: as v15')
    a.op(ldrb_w(2, 0, MARK), f'ldrb.w r2, [r0, #{MARK:#x}]', 'the mark P33 sets after each frame')
    a.cbz(2, 'P12', 'not marked: as v15')
    a.op(H(0x2200), 'movs r2, #0')
    a.op(strb_w(2, 0, MARK), f'strb.w r2, [r0, #{MARK:#x}]', 'mark cleared')
    a.bw(DIRTY_RET, 'draw it now: the stock "dirty" return (clear +0x73, return 1)')
    a.lab('P12')
    a.op(H(0x2200), 'movs r2, #0', 'r2 = 0 again, as P12 takes it')
    a.bw(P12_CAVE, 'v4\'s P12, as v15 (r3 = the widget)')
    return a


CODE_LITS = [('L_BUTTON', BUTTON_VT, 'guilib::Button vtable')]

LOOP_BYTES, LOOP_LISTING, LOOP_LABELS, LOOP_CODE_END = assemble(loop(), CAVE, LOOP_LITS)
LOOP_END = CAVE + len(LOOP_BYTES)
CODE_BYTES, CODE_LISTING, CODE_LABELS, CODE_CODE_END = assemble(check_code(), CODE, CODE_LITS)
CODE_END = CODE + len(CODE_BYTES)
P34 = _t4(P12_SITE, CODE, False)
# compatibility names (verify_v16 reuses verify_v15's loop emulation)
CAVE_END, CAVE_BYTES, LABELS = LOOP_END, LOOP_BYTES, LOOP_LABELS

EDITS = [
    ('P34', P12_SITE, '90f87300', _t4(P12_SITE, P12_CAVE, False).hex(), P34.hex(), f'b.w #{P12_CAVE:#x}', f'b.w #{CODE:#x}',
     'ShouldDraw\'s layer-0 path goes through P35 (then v4\'s P12)'),
    ('P33', CAVE, None, B15.CAVE_BYTES.hex(), LOOP_BYTES.hex(), '(v15 live loop)', 'the live loop, below', 'the live picture loop: the picture marked, no redraw-all'),
    ('P35', CODE, None, None, CODE_BYTES.hex(), '(dead __gnu_Unwind_Save_WMMXD)', 'the check, below', 'ShouldDraw: a Button showing a marked picture draws now'),
    ('P21', VSLOT, b'0.53.8\0\0'.hex(), OLD_VERSION.hex(), NEW_VERSION.hex(), '"0.54.15"', '"0.54.16"', 'the app version string'),
]


def resolve(stock):
    out = []
    for pid, a, s, b, n, oi, ni, what in EDITS:
        ln = len(bytes.fromhex(n))
        if s is None:
            s = stock[a - BASE:a - BASE + ln].hex()
        if b is None:
            b = s
        out.append((pid, a, s, b, n, oi, ni, what))
    return out


def reads_as(addr, b, text):
    if addr == VSLOT:
        return b.split(b'\0')[0].decode('ascii', 'replace') == text.strip('"') and b.endswith(b'\0')
    for start, listing, code_end, labels, lits in ((CAVE, LOOP_LISTING, LOOP_CODE_END, LOOP_LABELS, LOOP_LITS),
                                                   (CODE, CODE_LISTING, CODE_CODE_END, CODE_LABELS, CODE_LITS)):
        if addr == start:
            if text.startswith('('):
                return True
            n = code_end - start
            got = lines(b[:n], addr)
            lv = [struct.unpack_from('<I', b, labels[k] - start)[0] for k, _, _ in lits]
            return [(x, t) for x, t, _ in got] == [(x, t) for x, t, _ in listing] and sum(s for *_, s in got) == n \
                and lv == [v for _, v, _ in lits]
    got = lines(b, addr)
    return '; '.join(t for _, t, _ in got) == text and sum(s for *_, s in got) == len(b)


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
    assert DEAD_LO < CAVE and LOOP_END == DEAD_END and CAVE % 4 == 0, hex(LOOP_END)
    assert CODE % 4 == 0 and CODE_END <= CODE_DEAD_END, hex(CODE_END)


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    base = open(os.path.join(FW, BASE_DIR, 'neeo_release.bin'), 'rb').read()
    bverify = json.load(open(os.path.join(FW, BASE_DIR, 'verify.json')))
    assert hashlib.sha256(stock).hexdigest() == STOCK_SHA
    assert hashlib.sha256(base).hexdigest() == BASE_SHA and cksum(base) == BASE_CRC, 'v15 image is not the built v15'
    assert bverify['passed'] and bverify['sha256'] == BASE_SHA, 'v15 verify.json does not vouch for this v15'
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
    payload = bytes(out[12:])
    out[0:8] = struct.pack('<II', cksum(payload), len(payload))
    out = bytes(out)
    ni = Image(out)
    assert ni.header_ok() and out[8:12] == base[8:12] and len(out) == len(base)
    assert out[img.rom_off:] == base[img.rom_off:]
    sites = [(a - BASE, a - BASE + len(o)) for _, a, o, _ in edits(stock)]
    diff = [i for i in range(8, len(out)) if out[i] != base[i]]
    assert all(any(lo <= i < hi for lo, hi in sites) for i in diff)
    os.makedirs(OUT, exist_ok=True)
    open(os.path.join(OUT, 'neeo_release.bin'), 'wb').write(out)
    lst = lambda L: [['0x%08x' % a, t, w] for a, t, w in L]
    meta = dict(crc='0x%08x' % cksum(out), size=len(out), sha256=hashlib.sha256(out).hexdigest(), version=ni.version_str(),
                app_version=VERSION, base=dict(build=BASE_DIR, crc='0x%08x' % BASE_CRC, sha256=BASE_SHA),
                loop=dict(start='0x%08x' % CAVE, end='0x%08x' % LOOP_END, bytes=len(LOOP_BYTES), listing=lst(LOOP_LISTING)),
                check=dict(start='0x%08x' % CODE, end='0x%08x' % CODE_END, bytes=len(CODE_BYTES), room_left=CODE_DEAD_END - CODE_END,
                           listing=lst(CODE_LISTING)),
                bytes_changed=len(diff), patches=applied)
    json.dump(meta, open(os.path.join(OUT, 'build.json'), 'w'), indent=1)
    print('built v16', meta['crc'], len(out), 'bytes; app version', VERSION, ';', len(applied), 'sites,', len(diff),
          f'bytes changed against {BASE_DIR}; check {len(CODE_BYTES)} B in Save_WMMXD ({CODE_DEAD_END - CODE_END} B left)')
    return meta


def show():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    base = open(os.path.join(FW, BASE_DIR, 'neeo_release.bin'), 'rb').read()
    check_table(stock, base)
    for pid, a, s, b, n, oi, ni, what in resolve(stock):
        print(f'{pid:5s} {a:08x}  {what}')
        for start, listing, labels, lits in ((CAVE, LOOP_LISTING, LOOP_LABELS, LOOP_LITS), (CODE, CODE_LISTING, CODE_LABELS, CODE_LITS)):
            if a == start:
                for at, t, w in listing:
                    print(f'          {at:08x}: {t:34s} {w}')
                for k, v, w in lits:
                    print(f'          {labels[k]:08x}: .word 0x{v:08x}  {w}')
                break
        else:
            print(f'          {oi} -> {ni}')


if __name__ == '__main__':
    show() if '--show' in sys.argv else main()
