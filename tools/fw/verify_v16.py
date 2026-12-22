"""Offline verification of data/firmware/v16/neeo_release.bin (build_v16.py). Exit code 0 only if every check passes;
writes data/firmware/v16/verify.json in the form src/fwpatch.js loadPatched()/fwGate expect.

  1. against v15 (built and verified): same length, header version bytes, ROMFS and everything after it (the memory at
     start is v15's: the same pictures and screens, the slab set-up unchanged); the only differing bytes are inside the
     four sites (header cksum aside); v15's bytes put back give v15 exactly.
  2. the sites and what the new code takes for granted, read from the code:
     - ShouldDraw (0x0811A27C) as FIRMWARE-V4 §1.4 has it, with v4's P12 at 0x0811A294, and its stock "dirty" return
       at 0x0811A28A;
     - guilib::Button (vtable 0x081D7F68, its typeinfo name) builds a guilib::Image at +0x88 and zeroes +0x130 (that
       Image's content, +0xA8); its draw asks ShouldDraw for itself first, then draws that Image; the Image's draw
       takes its picture from the ContentManager into +0xA8;
     - ImageContent is 0x48 bytes, +0x38 a byte and +0x40 a u64; no instruction in stock reads or writes +0x39 of
       anything except two in the network stack (0x0814E538, 0x08150458); v16 adds the three in P33 / P35;
     - P35's place, __gnu_Unwind_Save_WMMXD (0x0815C3CC): iWMMXt coprocessor code (stcl p1), which faults on this
       Cortex-M7; only _Unwind_VRS_Pop's WMMXD case calls it (0x0815C1AE, 0x0815C270), and no unwind entry of this
       image (1 739 in .ARM.exidx, their .ARM.extab words) has a WMMX opcode (0xC0..0xC7);
     - the loop (P33) differs from v15's only in the tail: no redraw-all, the mark set after the copy.
  3. emulation (unicorn):
     a. ShouldDraw, v15 and v16, every combination of: class (Button, Image, Label), layer 0 / 1, full redraw running
        or not, dirty or not, picture none / one, mark 0 / 1 / 0x60, background none / opaque / see-through, active
        background none / see-through. A Button on layer 0, no full redraw, with a marked picture: v16 returns 1,
        clears the mark and the dirty byte, writes nothing else (no redraw-all: Manager +0x9C8 and 0x20002280
        untouched). Every other case: v16 returns what v15 returns and writes exactly what v15 writes. r1, ip and sp
        kept in every case;
     b. the picture loop's tail as verify_v15 (normal addresses as v15; a live address, 6 frames then a 204; the
        stops), with v16: no redraw-all call, no write to Manager +0x9C8 or 0x20002280; after each copy, before the
        unlock, the stored picture's +0x39 = 1 (nothing else of it written).
  4. the version slot "0.54.16"; src/fwpatch.js pins (CODE_PATCHES.v16 = v15's with the P12 site, P33 and P21
     replaced, plus P35); stock with the v16 pins applied equals v16 from byte 4 to the ROMFS.
  5. stock recovery and bootloader unchanged (pinned sha256); the folder holds only the image and its json.

usage: python3 tools/fw/verify_v16.py
"""
import sys, os, json, struct, hashlib, subprocess, re, itertools
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
import build_v16 as B
import build_v15 as B15
import verify_v4 as V4
from verify_v15 import World, machine, QUEUE, COLLECTOR, GUI_OBJ, GX, CM, ITEM_SP_OFF, STUB, HOLDER_VT, CONTENT_VT, RET

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
V16 = os.path.join(FW, 'v16')
BASE = B.BASE
RECOVERY_SHA = 'd96322d458218cf88d7c234c689ed8995887c479fe8c6ad05a214e51959697f4'
BOOT_SHA = '84127e5750abbcdb48bc7e1df8d8b5b8eb7f34cdca035e55fd0263d729a30e47'
MANAGER_PTR, FULL_FLAG = 0x20002240, 0x20002280
results = []


def check(name, ok, detail=''):
    results.append([name, bool(ok)])
    print(('  ok   ' if ok else '  FAIL ') + name + (f'  [{detail}]' if detail and not ok else ''))
    return ok


def lines(img, lo, hi):
    return [(a, t) for a, t, _ in B.lines(img[lo - BASE:hi - BASE], lo)]


def texts(img, lo, hi):
    return [t for _, t in lines(img, lo, hi)]


def word(img, a):
    return struct.unpack_from('<I', img, a - BASE)[0]


def type_name(img, vt):
    ti = word(img, vt - 4)
    n = word(img, ti + 4)
    o = n - BASE
    return img[o:img.index(b'\0', o)].decode('latin-1')


def mark_sites(img):
    """Every instruction (linear capstone sweep of the code area) whose memory operand is [reg, #0x39]."""
    from capstone import Cs, CS_ARCH_ARM, CS_MODE_THUMB, CS_MODE_MCLASS
    md = Cs(CS_ARCH_ARM, CS_MODE_THUMB | CS_MODE_MCLASS)
    md.skipdata = True
    lo, hi = 0x080E1000, V4.CODE_END
    return sorted(i.address for i in md.disasm(img[lo - BASE:hi - BASE], lo)
                  if re.search(r'\[(r\d+|sb|sl|fp|ip), #0x39\]', i.op_str))


def exidx_wmmx(img):
    """(entries, [function with a WMMX or unknown unwind opcode]) from the image's .ARM.exidx (found by its shape)."""
    def prel31(addr, w):
        off = w & 0x7FFFFFFF
        if off & 0x40000000:
            off -= 0x80000000
        return (addr + off) & 0xFFFFFFFF
    n, o, best = len(img), 0x1000, (0, 0)
    while o < n - 8:
        st, prev, cnt = o, 0, 0
        while o < n - 8:
            w0, w1 = struct.unpack_from('<II', img, o)
            f = prel31(BASE + o, w0)
            if w0 & 0x80000000 or not (BASE <= f < V4.CODE_END) or f < prev:
                break
            if not (w1 == 1 or w1 & 0x80000000 or BASE <= prel31(BASE + o + 4, w1) < BASE + n):
                break
            prev, cnt, o = f, cnt + 1, o + 8
        if cnt > best[1]:
            best = (st, cnt)
        o = st + 4 if cnt <= 100 else o
    st, cnt = best

    def ops(bs):
        i, bad = 0, []
        while i < len(bs):
            b = bs[i]
            if b == 0xB0:
                break
            if b & 0xC0 in (0x00, 0x40) or b & 0xF0 in (0x90, 0xA0) or b & 0xF8 == 0xB8 or b & 0xF8 == 0xD0:
                i += 1
            elif b & 0xF0 == 0x80 or b in (0xB1, 0xB3, 0xC8, 0xC9):
                i += 2
            elif b == 0xB2:
                i += 1
                while bs[i] & 0x80:
                    i += 1
                i += 1
            else:                       # 0xC0..0xC7: iWMMXt; anything else: not known
                bad.append(b)
                i += 1
        return bad
    bad = []
    for k in range(cnt):
        a = BASE + st + 8 * k
        f = prel31(a, word(img, a))
        w1 = word(img, a + 4)
        if w1 == 1:
            continue
        if w1 & 0x80000000:
            bs = [(w1 >> 16) & 0xFF, (w1 >> 8) & 0xFF, w1 & 0xFF]
        else:
            t = prel31(a + 4, w1)
            w = word(img, t)
            if w & 0x80000000:
                if (w >> 24) & 0xF == 0:
                    bs = [(w >> 16) & 0xFF, (w >> 8) & 0xFF, w & 0xFF]
                else:
                    nw = (w >> 16) & 0xFF
                    bs = [(w >> 8) & 0xFF, w & 0xFF] + [x for j in range(nw) for x in struct.pack('>I', word(img, t + 4 + 4 * j))]
            else:                       # generic model: personality routine, then the opcodes in the __gxx form
                w2 = word(img, t + 4)
                nw = (w2 >> 24) & 0xFF
                bs = [(w2 >> 16) & 0xFF, (w2 >> 8) & 0xFF, w2 & 0xFF] + [x for j in range(nw) for x in struct.pack('>I', word(img, t + 8 + 4 * j))]
        if ops(bs):
            bad.append(hex(f))
    return BASE + st, cnt, bad


# ── 3a. ShouldDraw ──────────────────────────────────────────────────────────────────────────────────────────────────
WIDGET, CONTENT, MANAGER, SP = 0x20004000, 0x20005000, 0x20006000, 0x20008000
LABEL_VT = 0x081D6494          # guilib::Label
WATCH = [(WIDGET, 0x200), (CONTENT, 0x48), (MANAGER, 0xA00), (MANAGER_PTR, 0x4), (FULL_FLAG, 0x4)]


def should_draw(img, vt, layer, full, dirty, content, mark, bg, act):
    from unicorn import UC_HOOK_CODE
    from unicorn import arm_const as A
    uc = machine(img)
    uc.mem_write(WIDGET, b'\x5A' * 0x200)
    uc.mem_write(WIDGET, struct.pack('<I', vt))
    uc.mem_write(WIDGET + 0x14, bytes([layer]))
    uc.mem_write(WIDGET + 0x34, struct.pack('<II', bg, act))
    uc.mem_write(WIDGET + 0x73, bytes([dirty]))
    uc.mem_write(WIDGET + B.BUTTON_CONTENT, struct.pack('<I', CONTENT if content else 0))
    uc.mem_write(CONTENT, b'\xA5' * 0x48)
    uc.mem_write(CONTENT + B.MARK, bytes([mark]))
    uc.mem_write(MANAGER, b'\0' * 0xA00)
    uc.mem_write(MANAGER_PTR, struct.pack('<I', MANAGER))
    uc.mem_write(FULL_FLAG, bytes([full, 0, 0, 0]))
    regs = dict(r0=WIDGET, r1=0x11111111, r2=0x22222222, r3=0x33333333, r12=0xC0C0C0C0, sp=SP, lr=RET | 1)
    for n, v in regs.items():
        uc.reg_write(getattr(A, 'UC_ARM_REG_' + n.upper()), v)
    ok_pc = [(B.SHOULD_DRAW, B.SHOULD_DRAW + 0x24), (B.P12_CAVE, B.P12_CAVE + 0x2C), (B.CODE, B.CODE_CODE_END)]
    other = []

    def hook(u, addr, size, _):
        if not any(lo <= addr < hi for lo, hi in ok_pc):
            other.append(addr)
            u.emu_stop()
    h = uc.hook_add(UC_HOOK_CODE, hook)
    before = [bytes(uc.mem_read(a, n)) for a, n in WATCH]
    uc.emu_start(B.SHOULD_DRAW | 1, RET, count=200)
    uc.hook_del(h)
    after = [bytes(uc.mem_read(a, n)) for a, n in WATCH]
    r = {n: uc.reg_read(getattr(A, 'UC_ARM_REG_' + n.upper())) for n in ('r0', 'r1', 'r12', 'sp', 'pc')}
    return dict(r0=r['r0'], kept=(r['r1'], r['r12'], r['sp']) == (0x11111111, 0xC0C0C0C0, SP), done=r['pc'] == RET and not other,
                before=before, after=after, other=other)


def grid():
    for vt, layer, full, dirty, content, mark, bg, act in itertools.product(
            (B.BUTTON_VT, B.IMAGE_VT, LABEL_VT), (0, 1), (0, 1), (0, 1), (0, 1), (0, 1, 0x60),
            (0, 0xFF102030, 0x00000001), (0, 0x00000001)):
        yield dict(vt=vt, layer=layer, full=full, dirty=dirty, content=content, mark=mark, bg=bg, act=act)


# ── 3b. the picture loop's tail (verify_v15's world, plus memory watches) ──────────────────────────────────────────
def emu_tail(img, url, script=(), stored=(448, 336), gone_from=None, limit=200_000):
    from unicorn import UC_HOOK_CODE, UC_HOOK_MEM_WRITE
    from unicorn import arm_const as A
    uc = machine(img)
    W = World(uc, script, stored, gone_from)
    sp = 0x20008000
    uc.mem_write(sp, b'\xCC' * 0x100)
    data = W.alloc(len(url) + 1)
    uc.mem_write(data, url + b'\0')
    item = sp + ITEM_SP_OFF
    uc.mem_write(item + 0xC, struct.pack('<III', 0x081E0B30, data, len(url)))
    uc.mem_write(COLLECTOR, struct.pack('<I', QUEUE))
    uc.mem_write(B.GUI, struct.pack('<I', GUI_OBJ))
    uc.mem_write(GUI_OBJ + 4, struct.pack('<I', GX))
    uc.mem_write(B.WATCHDOG, struct.pack('<I', 0x2000ABCD))
    vt_h = {4: 'h_delete', 8: 'h_data', 0x2C: 'h_copy'}
    vt_c = {4: 'c_delete'}
    fake = {}
    for i, (off, nm) in enumerate(list(vt_h.items()) + [(o + 0x1000, n) for o, n in vt_c.items()]):
        fake[STUB + 0x10 * i] = nm
        uc.mem_write((HOLDER_VT if off < 0x1000 else CONTENT_VT) + (off & 0xFFF), struct.pack('<I', (STUB + 0x10 * i) | 1))
    stubs = {B.DONE: 'done', B.IM_ALIVE: 'im_alive', B.SUSPEND: 'suspend', B.DELAY: 'delay', B.DOWNLOAD: 'download',
             B.IDENTIFY: 'identify', B.LOCK: 'lock', B.UNLOCK: 'unlock', B.FIND: 'find', B.MAP_END: 'map_end',
             B.REDRAW: 'redraw', **fake}
    act = dict(download=W.download, identify=W.identify, find=W.find, h_delete=W.holder_delete, h_data=W.data_ptr,
               h_copy=W.copy_to, c_delete=W.content_delete, lock=W.lock, unlock=W.unlock)
    calls, hit, other, marks, bad_w = [], {}, [], [], []
    init = dict(sp=sp, r4=COLLECTOR, r5=0x55555555, r6=0x66666666, r7=0x77777777, r8=0x88888888, r9=0x99999999,
                r10=0xAAAAAAAA, r11=0xBBBBBBBB, lr=RET | 1)
    for n, v in init.items():
        uc.reg_write(getattr(A, 'UC_ARM_REG_' + n.upper()), v)
    cave_lo, cave_hi = B.CAVE, B.CAVE_END

    def hook(u, addr, size, _):
        if addr == 0x080EE154:
            hit['stop'] = True
            u.emu_stop()
        elif addr in stubs:
            r = [u.reg_read(x) for x in (A.UC_ARM_REG_R0, A.UC_ARM_REG_R1, A.UC_ARM_REG_R2, A.UC_ARM_REG_R3)]
            nm = stubs[addr]
            calls.append((nm, r))
            u.reg_write(A.UC_ARM_REG_R0, act[nm](r) if nm in act else 0)
            u.reg_write(A.UC_ARM_REG_PC, u.reg_read(A.UC_ARM_REG_LR) | 1)
        elif not (cave_lo <= addr < cave_hi or 0x080EE14C <= addr < 0x080EE154 or 0x08129000 <= addr < 0x0812901A):
            other.append(addr)
            u.emu_stop()

    def wr(u, access, addr, size, value, _):
        pc = u.reg_read(A.UC_ARM_REG_PC)
        if not cave_lo <= pc < cave_hi:
            return
        if W.store_content <= addr < W.store_content + 0x48:
            marks.append((addr - W.store_content, size, value, W.locked, len(W.copied), len(calls)))
        if GX <= addr < GX + 0xA00 or FULL_FLAG <= addr < FULL_FLAG + 4 or GUI_OBJ <= addr < GUI_OBJ + 8:
            bad_w.append((hex(pc), hex(addr)))
    h = uc.hook_add(UC_HOOK_CODE, hook)
    hw = uc.hook_add(UC_HOOK_MEM_WRITE, wr)
    try:
        uc.emu_start(0x080EE14C | 1, RET, count=limit)
    finally:
        uc.hook_del(h)
        uc.hook_del(hw)
    after = {n: uc.reg_read(getattr(A, 'UC_ARM_REG_' + n.upper())) for n in ('sp', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'r11')}
    store = bytes(uc.mem_read(W.store_data, 16))
    mark_now = uc.mem_read(W.store_content + B.MARK, 1)[0]
    return dict(ok=bool(hit.get('stop')), calls=calls, after=after, other=other, world=W, item=item, sp=sp, store=store,
                url=item + 0xC, marks=marks, bad_w=bad_w, mark=mark_now)


FRAME = ['im_alive', 'suspend', 'download', 'identify', 'h_delete', 'lock', 'find', 'h_data', 'h_copy', 'unlock', 'c_delete']


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    v15 = open(os.path.join(FW, 'v15', 'neeo_release.bin'), 'rb').read()
    new = open(os.path.join(V16, 'neeo_release.bin'), 'rb').read()
    meta = json.load(open(os.path.join(V16, 'build.json')))
    v15v = json.load(open(os.path.join(FW, 'v15', 'verify.json')))
    print('1. against v15')
    check('v16: base is the built and verified v15 (sha256, crc 0xc3852e0f)',
          hashlib.sha256(v15).hexdigest() == B.BASE_SHA and cksum(v15) == B.BASE_CRC and v15v['passed'] and v15v['sha256'] == B.BASE_SHA)
    check('v16: sha256 and file cksum = build.json; differs from v15',
          hashlib.sha256(new).hexdigest() == meta['sha256'] and '0x%08x' % cksum(new) == meta['crc'] and new != v15)
    a, b = Image(v15), Image(new)
    off = a.rom_off
    check('v16: header: cksum of the payload and payload length', b.header_ok())
    check('v16: header version bytes 0.53.8, as every build', new[8:12] == v15[8:12] == bytes([0, 53, 8, 0]))
    check('v16: same length as v15 and stock; fits the flash slot', len(new) == len(v15) == len(stock) and BASE + len(new) <= 0x08200000)
    check('v16: the ROMFS and everything after it are v15\'s byte for byte (the pictures and screens at start)',
          b.rom_off == off and new[off:] == v15[off:])
    check('v16: the memory at start is v15\'s: same ROMFS, the slab set-up and pools unchanged (0x080FF4E0..0x081001D0); '
          'the new code runs only in a picture thread on a live address and in ShouldDraw',
          new[0x080FF4E0 - BASE:0x081001D0 - BASE] == v15[0x080FF4E0 - BASE:0x081001D0 - BASE])
    ed = B.edits(stock)
    sites = [(x - BASE, x - BASE + len(o)) for _, x, o, _ in ed]
    diff = [i for i in range(8, len(new)) if new[i] != v15[i]]
    check(f'v16: the {len(diff)} differing bytes (header cksum aside) are all inside the four sites',
          diff and all(any(lo <= i < hi for lo, hi in sites) for i in diff), str([hex(i) for i in diff[:6]]))
    back = bytearray(new)
    for _, x, o, _ in ed:
        back[x - BASE:x - BASE + len(o)] = o
    check('v16: v15\'s bytes put back at the sites give v15 exactly (header aside)', bytes(back[8:]) == v15[8:])

    print('2. the sites')
    try:
        B.check_table(stock, v15)
        tab = True
    except AssertionError as e:
        tab = str(e)
    check('v16: every site\'s stock and v15 bytes as listed; the new bytes disassemble to exactly the listed instructions', tab is True, str(tab))
    check('v16: the new bytes at each site are the listed ones', all(new[x - BASE:x - BASE + len(n)] == n for _, x, _, n in ed))
    sd = lines(v15, B.SHOULD_DRAW, B.SHOULD_DRAW + 0x24)
    want_sd = [(0x811a27c, 'ldrb r2, [r0, #0x14]'), (0x811a27e, 'cmp r2, #1'), (0x811a280, 'mov r3, r0'), (0x811a282, 'beq #0x811a28a'),
               (0x811a284, 'ldr r2, [pc, #0x18]'), (0x811a286, 'ldrb r2, [r2]'), (0x811a288, 'cbz r2, #0x811a294'),
               (0x811a28a, 'movs r2, #0'), (0x811a28c, 'strb.w r2, [r3, #0x73]'), (0x811a290, 'movs r0, #1'), (0x811a292, 'bx lr'),
               (0x811a294, 'b.w #0x815aca8'), (0x811a298, 'strb.w r2, [r3, #0x73]'), (0x811a29c, 'bx lr'), (0x811a29e, 'nop')]
    check('v16 P34: ShouldDraw (0x0811A27C): layer 1 or the full-redraw global (0x20002280) -> 0x0811A28A (clear +0x73, '
          'return 1); else (r2 = 0, r3 = the widget) v4\'s P12 at 0x0811A294; v16 sends that path to P35 first',
          sd == want_sd and word(v15, 0x0811A2A0) == FULL_FLAG
          and lines(new, B.SHOULD_DRAW, B.SHOULD_DRAW + 0x24) == [(x, f'b.w #{B.CODE:#x}' if x == B.P12_SITE else t) for x, t in want_sd],
          str(sd))
    check('v16: guilib::Button\'s vtable is 0x081D7F68 and guilib::Image\'s 0x081D7DE8 (their typeinfo names); both '
          'take the stock Invalidate (vtable +0x4c = 0x0811A07A)',
          type_name(v15, B.BUTTON_VT) == 'N6guilib6ButtonE' and type_name(v15, B.IMAGE_VT) == 'N6guilib5ImageE'
          and word(v15, B.BUTTON_VT + 0x4C) == word(v15, B.IMAGE_VT + 0x4C) == 0x0811A07B)
    ctor = lines(v15, 0x0812621A, 0x08126220)
    check('v16: the Button constructor builds its Image at +0x88 (vtable 0x081D7DE8), zeroes +0x130 (the Image\'s '
          'content, Image +0xa8) and sets its own vtable 0x081D7F68 (the only two references to it: here and its destructor)',
          ctor == [(0x812621a, 'ldr r2, [pc, #0x13c]'), (0x812621c, 'str.w r2, [r4, #0x88]')] and word(v15, 0x08126358) == B.IMAGE_VT
          and ('str.w r5, [r4, #0x130]' in texts(v15, 0x0812627E, 0x08126282)) and word(v15, 0x0812635C) == B.BUTTON_VT
          and sorted(BASE + i for i in range(0, 0x8CE28, 4) if struct.unpack_from('<I', v15, i)[0] == B.BUTTON_VT) == [0x08125894, 0x0812635C])
    bd = texts(v15, 0x08125AE8, 0x08125B00)
    bi = texts(v15, 0x08125C36, 0x08125C7C)
    check('v16: the Button\'s draw (vtable +0x48 = 0x08125AE8) asks ShouldDraw for itself first (nothing drawn if 0), '
          'and draws its Image (r8 = Button + 0x88) with the Image\'s draw (0x08124FC8)',
          word(v15, B.BUTTON_VT + 0x48) == 0x08125AE9 and bd[:7] == ['push.w {r4, r5, r6, r7, r8, sb, sl, fp, lr}', 'sub sp, #0x3c',
                                                                  'mov fp, r3', 'ldr r3, [sp, #0x64]', 'str r2, [sp, #0x10]', 'mov r4, r0', 'mov r6, r1']
          and bd[7:9] == ['str r3, [sp, #0x18]', 'bl #0x811a27c'] and texts(v15, 0x08125AFE, 0x08125B04) == ['cmp r0, #0', 'beq.w #0x8125f52']
          and bi[0] == 'add.w r8, r4, #0x88' and bi[-2:] == ['mov r1, r6', 'bl #0x8124fc8'] and word(v15, B.IMAGE_VT + 0x48) == 0x08124FC9)
    im = texts(v15, 0x08124F4E, 0x08124F6C)
    check('v16: the Image\'s draw takes its picture from the ContentManager (0x08129304, by its address, +0x98) into '
          '+0xa8 each time it draws (states 0 and 2), so the stored picture with the new pixels is what it draws',
          im == ['bl #0x8117f52', 'movs r3, #1', 'add r2, sp, #4', 'mov r1, r5', 'bl #0x8129304', 'cmp r0, #2', 'bne #0x8124f7a',
                 'ldr r3, [sp, #4]', 'cbz r3, #0x8124f86', 'str.w r3, [r4, #0xa8]', 'strb.w r0, [r4, #0xc0]']
          and texts(v15, 0x08124F06, 0x08124F0C) == ['mov r1, r0', 'add.w r5, r4, #0x98'], str(im))
    ic = texts(v15, 0x08119CBE, 0x08119CEC)
    check('v16: ImageContent is 0x48 bytes (CreateImageContent 0x08119CB8: new(0x48)); +0x38 is a byte (strb), +0x40 a '
          'u64 (strd), so +0x39..+0x3f are padding the constructor never writes',
          ic[0] == 'movs r0, #0x48' and 'strb.w r5, [r4, #0x38]' in texts(v15, 0x08119D08, 0x08119D0C)
          and 'strb.w r3, [r0, #0x38]' in texts(v15, 0x08119BBA, 0x08119BBE) and 'strd r0, r1, [r4, #0x40]' in texts(v15, 0x08119C9E, 0x08119CA2))
    m15, m16 = mark_sites(v15), mark_sites(new)
    mine = sorted(x for x, t, _ in B.LOOP_LISTING + B.CODE_LISTING if '#0x39]' in t)
    check('v16: in v15 only the network stack touches [reg, #0x39] (0x0814E538, 0x08150458; no picture code); v16 adds '
          'exactly the mark\'s three (P33 sets it, P35 reads and clears it)',
          m15 == [0x0814E538, 0x08150458] and m16 == sorted(m15 + mine) and len(mine) == 3, f'{[hex(x) for x in m15]} {[hex(x) for x in m16]}')
    wm = texts(v15, B.CODE, B.CODE_DEAD_END)
    tb = V4.branch_targets(v15)
    callers = sorted(s for d in range(B.CODE, B.CODE_DEAD_END) for s in tb.get(d, []) if not B.CODE <= s < B.CODE_DEAD_END)
    st, cnt, bad = exidx_wmmx(v15)
    check('v16 P35\'s place: __gnu_Unwind_Save_WMMXD (0x0815C3CC..0x0815C40F): 16 x stcl p1 (iWMMXt, no such '
          'coprocessor on the Cortex-M7: it would fault), bx lr; called only from _Unwind_VRS_Pop\'s WMMXD case '
          '(0x0815C1AE, 0x0815C270); no pointer to it',
          wm == [f'stcl p1, c{k}, [r0], #8' for k in range(16)] + ['bx lr', 'nop'] and callers == [0x0815C1AE, 0x0815C270]
          and not V4.refs_into(v15, B.CODE, B.CODE_DEAD_END)[1], f'{wm[:3]} {[hex(c) for c in callers]}')
    check(f'v16: no unwind entry pops WMMX registers: {cnt} .ARM.exidx entries at {st:#x} (and their .ARM.extab words), '
          'no opcode 0xC0..0xC7 or unknown; so _Unwind_VRS_Pop is never asked for WMMXD and P35 is reached only by P34',
          cnt > 1500 and not bad, str(bad[:5]))
    br, ptr, mw = V4.refs_into(new, B.CODE, B.CODE_DEAD_END)
    check('v16: in v16 the ways into P35 are P34 (0x0811A294, to its start) and the two dead unwinder calls; nothing lands '
          'inside it; no pointer or MOVW', sorted(br) == sorted([(B.P12_SITE, B.CODE), (0x0815C1AE, B.CODE), (0x0815C270, B.CODE)])
          and not ptr and not mw, f'{br} {ptr} {mw}')
    cl = texts(new, B.CODE, B.CODE_CODE_END)
    dests = {t.split()[1].rstrip(',') for t in cl if t.split()[0] in ('ldr', 'ldr.w', 'ldrb.w', 'movs', 'mov')}
    stores = [t for t in cl if t.startswith('str')]
    check('v16 P35 leaves only to 0x0811A28A (the stock "draw it": clear +0x73, return 1) and v4\'s P12 (0x0815ACA8); it '
          'reads the vtable before +0x130; it writes r0 and r2 only (r3 = the widget for P12; r1 and ip kept) and stores '
          'only the cleared mark',
          [t for t in cl if t.startswith(('b', 'bx', 'pop'))] == ['bne #0x815c3ea', 'b.w #0x811a28a', 'b.w #0x815aca8']
          and cl[0] == 'ldr r0, [r3]' and cl[4] == 'ldr.w r0, [r3, #0x130]' and dests == {'r0', 'r2'}
          and stores == [f'strb.w r2, [r0, #{B.MARK:#x}]'], f'{cl} {dests}')
    l15, l16 = texts(v15, B.CAVE, B15.CAVE_CODE_END), texts(new, B.CAVE, B.LOOP_CODE_END)
    i15, i16 = l15.index('ldr r6, [r0]'), l16.index('ldr.w ip, [r3, #0x2c]') - 1
    norm = lambda L: [re.sub(r'#0x815b4[0-9a-f]{2}\b', '#L', t) for t in L]
    check('v16 P33: v15\'s loop up to the copy, byte for byte in meaning; then CopyTo through ip (r6 stays the stored '
          'picture), the mark (+0x39 = 1), unlock, the new picture freed, and the next round: no redraw-all (no bl 0x08117DFC)',
          norm(l15[:i15]) == norm(l16[:i16]) and l16[i16:i16 + 9] == ['ldr r3, [r0]', 'ldr.w ip, [r3, #0x2c]', 'movs r2, #0', 'ldr r3, [sp, #8]',
                                                          'blx ip', 'movs r3, #1', 'strb.w r3, [r6, #0x39]', 'ldr r0, [pc, #0x30]', 'bl #0x8146cc4']
          and f'bl #{B.REDRAW:#x}' in l15 and f'bl #{B.REDRAW:#x}' not in l16
          and new[B.CAVE_END - BASE - 12:B.CAVE_END - BASE] == struct.pack('<III', B.LIVE_WORD, B.NET, B.CM_MUTEX)
          and B.CAVE_END == B.DEAD_END)
    t16 = V4.branch_targets(new)
    ext = sorted((s, d) for d, ss in t16.items() if B.CAVE <= d < B.CAVE_END for s in ss if not B.CAVE <= s < B.CAVE_END)
    check('v16: the only way into the loop is P32\'s bl at 0x080EE150 (to its start)', ext == [(B.HOOK, B.CAVE)], str(ext))

    print('3. emulation')
    try:
        import unicorn  # noqa: F401
        have = True
    except ImportError:
        have = False
    if check('v16 emulation: unicorn available', have):
        n = live = same = 0
        det = []
        for g in grid():
            e15, e16 = should_draw(v15, **g), should_draw(new, **g)
            n += 1
            is_live = g['vt'] == B.BUTTON_VT and g['layer'] == 0 and not g['full'] and g['content'] and g['mark']
            if not (e15['done'] and e16['done'] and e15['kept'] and e16['kept']):
                det.append(f'{g}: ran off {e15["other"]} {e16["other"]}')
                continue
            if is_live:
                want = [bytearray(x) for x in e16['before']]
                want[0][0x73] = 0
                want[1][B.MARK] = 0
                if e16['r0'] == 1 and e16['after'] == [bytes(x) for x in want]:
                    live += 1
                else:
                    det.append(f'{g}: live r0={e16["r0"]}')
            elif e16['r0'] == e15['r0'] and e16['after'] == e15['after']:
                same += 1
            else:
                det.append(f'{g}: v15 r0={e15["r0"]} v16 r0={e16["r0"]}')
        nlive = sum(1 for g in grid() if g['vt'] == B.BUTTON_VT and g['layer'] == 0 and not g['full'] and g['content'] and g['mark'])
        check(f'v16 emulated ShouldDraw, {n} cases (class x layer x full redraw x dirty x picture x mark x background x '
              f'active background): the {nlive} with a Button on layer 0, no full redraw and a marked picture return 1 '
              'and clear only the mark and the dirty byte (Manager +0x9C8, 0x20002280, the colours, the picture '
              'untouched); every other case returns and writes exactly what v15 does; r1, ip and sp kept everywhere',
              not det and live == nlive and same == n - nlive and nlive == 2 * 3 * 2 * 2, '; '.join(det[:4]))

        for url in (b'neeo/c/0123456789abcdef', b'ab', b'', b'neeo/live/Live', b'neeo/live/x.liv', b'neeo/live/x.livE'):
            e = emu_tail(new, url)
            good = e['ok'] and not e['other'] and [(c[0], c[1][:2]) for c in e['calls']] == [('done', [QUEUE, e['item']])] \
                and e['after']['sp'] == e['sp'] and not e['marks'] and not e['bad_w']
            if not good:
                break
        check('v16 emulated, a normal picture (a card, "ab", empty, ".../Live", ".liv", ".livE"): done(queue, item) once, '
              'nothing else written; back at 0x080EE154 with sp kept', good, f'{url} {e["calls"]} {e["other"]}')

        frames = [('frame', 448, 336, 0x20 + i) for i in range(6)]
        e = emu_tail(new, b'neeo/live/cam1/7.live', frames + [('none',)])
        names = [c[0] for c in e['calls']]
        W = e['world']
        want = FRAME * 6 + ['im_alive', 'suspend', 'download', 'identify', 'done']
        cp = [c[1] for c in e['calls'] if c[0] == 'h_copy']
        ucalls = [i for i, c in enumerate(e['calls']) if c[0] == 'unlock']
        ccalls = [i for i, c in enumerate(e['calls']) if c[0] == 'h_copy']
        marks_ok = len(e['marks']) == 6 and all(m[0] == B.MARK and m[1] == 1 and m[2] == 1 and m[3] == 1 and m[4] == k + 1
                                                 and ccalls[k] < m[5] <= ucalls[k] for k, m in enumerate(e['marks']))
        good = e['ok'] and not e['other'] and names == want and all(c[1] == W.store_data and c[3] == 448 * 336 * 3 for c in cp) \
            and e['store'] == bytes([0x25]) * 16 and len(W.copied) == 6 and not W.live_holders and not W.live_contents \
            and W.locked == 0 and e['after']['sp'] == e['sp'] and e['after']['r4'] == COLLECTOR \
            and all(e['after'][r] == v for r, v in dict(r5=0x55555555, r6=0x66666666, r7=0x77777777, r8=0x88888888,
                                                          r9=0x99999999, r10=0xAAAAAAAA, r11=0xBBBBBBBB).items()) \
            and 'redraw' not in names and not e['bad_w'] and marks_ok and e['mark'] == 1
        check('v16 emulated, a live address (".../7.live"), 6 frames then a 204: per frame as v15 (ImAlive, '
              'SuspendOnRequest, download, identify, the download buffer freed, lock, find, the stored buffer, CopyTo, '
              'unlock, the new picture freed) but no redraw-all: no call of 0x08117DFC, no write to Manager +0x9C8, to '
              '0x20002280 or anywhere in the GUI object; the stored picture\'s +0x39 set to 1 once a frame, after its '
              'copy and before the unlock (the lock held), nothing else of it written; done once; everything freed; '
              'r4..r11 and sp kept', good,
              f'{names[:14]} {e["marks"]} {e["bad_w"]} {W.locked} {e["other"]}')

        cases = [
            ('not a picture on frame 3', dict(script=frames[:2] + [('nopic',)]), FRAME * 2 + ['im_alive', 'suspend', 'download', 'identify', 'h_delete', 'done'], 2),
            ('the address gone from the cache on frame 3', dict(script=frames, gone_from=3), FRAME * 2 + ['im_alive', 'suspend', 'download', 'identify', 'h_delete', 'lock', 'find', 'unlock', 'c_delete', 'done'], 2),
            ('another size on frame 2 (240 x 180)', dict(script=frames[:1] + [('frame', 240, 180, 0x77)]), FRAME + ['im_alive', 'suspend', 'download', 'identify', 'h_delete', 'lock', 'find', 'unlock', 'c_delete', 'done'], 1),
            ('a 204 at once', dict(script=[('none',)]), ['im_alive', 'suspend', 'download', 'identify', 'done'], 0),
        ]
        for what, kw, want, ncopy in cases:
            e = emu_tail(new, b'neeo/live/cam1/7.live', **kw)
            W = e['world']
            names = [c[0] for c in e['calls']]
            ok = e['ok'] and not e['other'] and names == want and len(W.copied) == ncopy and not W.live_holders \
                and not W.live_contents and W.locked == 0 and len(e['marks']) == ncopy and not e['bad_w'] and e['after']['sp'] == e['sp']
            check(f'v16 emulated stop, {what}: no copy of it and no mark for it, the lock released, everything freed, done once',
                  ok, f'{names} {e["marks"]} {W.locked} {e["other"]}')

    print('4. version and pins')
    vs = B.VSLOT - BASE
    check('v16: the version slot reads "0.54.16", NUL padded; v15\'s read "0.54.15"',
          new[vs:vs + 8] == B.NEW_VERSION and v15[vs:vs + 8] == B.OLD_VERSION and B.NEW_VERSION.split(b'\0')[0] == b'0.54.16')
    js = subprocess.run(['node', '-e', "import('./src/fwpatch.js').then(m => console.log(JSON.stringify({p: m.CODE_PATCHES, "
                         "v: m.FW_VERSIONS, b: m.FW_BUILDS, s: m.STOCK})))"], cwd=ROOT, capture_output=True, text=True)
    try:
        J = json.loads(js.stdout)
    except ValueError:
        J = None
    if check('v16: src/fwpatch.js loads', J is not None, js.stderr[-300:]):
        p15, p16 = J['p'].get('v15', []), J['p'].get('v16', [])
        mine = {x - BASE for _, x, _, _ in ed}
        want = [dict(at=p['at'], old=p['old'], new=p['new']) for p in p15 if p['at'] not in mine] + \
            [dict(at=x - BASE, old=stock[x - BASE:x - BASE + len(n)].hex(), new=n.hex()) for _, x, _, n in ed]
        want.sort(key=lambda p: p['at'])
        got = [dict(at=p['at'], old=p['old'], new=p['new']) for p in p16]
        check('v16: CODE_PATCHES.v16 = v15\'s pins with the P12 site (P34), P33 and P21 carrying v16\'s bytes, plus P35, '
              'in offset order, no overlap', got == want and all(x['at'] + len(x['old']) // 2 <= y['at'] for x, y in zip(got, got[1:])))
        check('v16: FW_BUILDS.v16 = \'v16\', FW_VERSIONS.v16 = \'0.54.16\' (v15 still \'0.54.15\')',
              J['b'].get('v16') == 'v16' and J['v'].get('v16') == B.VERSION and J['v'].get('v15') == '0.54.15')
        want_img = bytearray(stock[:off])
        for p in p16:
            want_img[p['at']:p['at'] + len(p['old']) // 2] = bytes.fromhex(p['new'])
        R = J['s']['romUsed']
        check('v16: stock with the v16 pins applied equals v16 from byte 4 to the ROMFS (what the gate compares)',
              bytes(want_img[4:]) == new[4:off] and J['s']['romOff'] == off)
        check('v16: stock and v16 agree after the ROMFS region (what the gate compares)', new[off + R:] == stock[off + R:])

    print('5. the rest')
    sh = lambda f: hashlib.sha256(open(os.path.join(FW, 'stock', f), 'rb').read()).hexdigest()
    check('v16: stock recovery and bootloader files unchanged (pinned sha256)', sh('recovery_release.bin') == RECOVERY_SHA and sh('bootloader_release.bin') == BOOT_SHA)
    check('v16: the folder holds only the image and its json', set(os.listdir(V16)) <= {'neeo_release.bin', 'build.json', 'verify.json'})

    badl = [x for x, ok in results if not ok]
    print(f'v16: {len(results) - len(badl)} of {len(results)} checks passed' + (f'; FAILED: {badl}' if badl else ''))
    json.dump(dict(passed=not badl, checks=results, crc=meta['crc'], sha256=hashlib.sha256(new).hexdigest()),
              open(os.path.join(V16, 'verify.json'), 'w'), indent=1)
    return not badl


if __name__ == '__main__':
    sys.exit(0 if main() else 1)
