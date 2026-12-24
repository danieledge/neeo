"""Offline verification of data/firmware/v20/neeo_release.bin (build_v20.py). Exit code 0 only if every check passes;
writes data/firmware/v20/verify.json.

  1. against v19: same length and header; the ROMFS and everything after the stock ROMFS end are v19's; v17's MOVE,
     v18's P42, v19's P44, v16's P33 and P35 byte for byte; the differing bytes all inside the five sites; v19's bytes put
     back give v19.
  2. the sites and what the new code takes for granted, read from the code:
     - the copy it removes: every slot class's CopyTo (vtable +0x2C) is a b.w to 0x081170D4, which walks the holder
       chain and calls 0x0813B5D0, a plain CPU memcpy (word loop, no interrupt mask, no supervisor call, no DMA2D);
     - the slab classes (the real GenericSlotFactory, emulated): 288 x 216 x 2 + 0x13 is a Generic128k slot, 320 x 240
       and 448 x 336 are Generic300k slots (the step the owner measured);
     - the 4ZL decode's holder: 0x08111F58 allocates into ImageContent +4 with the split byte at +8; 0x08111F76 frees
       through the slot's vtable +4: a slot moves between two ImageContents with its pointer alone;
     - the Image draw (0x08124FC8) takes ImageContent +4 and calls its GetDataPtr (+8) on every draw: nothing keeps the
       old data pointer across frames;
     - the render's HasChanged branch (0x08119708..0x08119716) and the stock full-redraw path (0x081195C6: the global
       0x20002280, the scope cleared by 0x0811A49C);
     - the new code reached only from P32 (LIVE), P40 (RD20) and P45 (VARLOC); v16's P33 reached by nothing now; P35
       still only from P34; the string varLocal.
  3. emulation (unicorn):
     a. UpdateFromGuiXml's reads: v19's (wifiMove, dockLcdOff, dockMin, dockMax, dma2dGap), then varLocal -> 0x24, then
        the stock ones; GAP's AMTCR cases as v19;
     b. the render's branch, v19 against v20, for a variable changed or not x varLocal absent, "0", "1", "2", "", "x",
        "01": the full redraw exactly as v19 unless a variable changed and varLocal is 1; then 0x20002280 and +0x9C8
        untouched, the scope cleared once, the render goes on at 0x081195D8; r4..r11 and sp kept;
     c. the picture loop: a normal address; ".live" as v16..v19 (the copy); ".swap" (no CopyTo, no data pointer asked,
        the slots exchanged under the lock, the mark after the exchange and before the unlock, the stored picture
        showing each frame's pixels, every holder freed once and the last one kept by the stored picture); ".swap" with
        a split holder (the copy); the stops (not a picture, gone from the cache, another size, a 204) in both modes.
  4. "0.54.20"; src/fwpatch.js pins (CODE_PATCHES.v20, ROM_CODE.v20 = P39 + P42 + P44 + P46); stock + pins = v20 up to
     the ROMFS.
  5. stock recovery and bootloader unchanged; the folder holds only the image and its json.

usage: python3 tools/fw/verify_v20.py
"""
import sys, os, json, struct, hashlib, subprocess, itertools
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
import build_v20 as B
import build_v19 as B19
import build_v18 as B18
import build_v17 as B17
import build_v16 as B16
import build_v15 as B15
import verify_v4 as V4
import verify_v14 as V14
import verify_v17 as V17
from verify_v15 import World, QUEUE, COLLECTOR, GUI_OBJ, GX, ITEM_SP_OFF, STUB, HOLDER_VT, CONTENT_VT, RET
import verify_v15 as V15

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
V20 = os.path.join(FW, 'v20')
BASE = B.BASE
results = []
check = V17.check
V17.results = results
lines, texts, word, cstr = V17.lines, V17.texts, V17.word, V17.cstr
SP0, HEAP = 0x20008000, 0x20040000
STRVT = 0x081E0B30
FULL_FLAG = B.FULL_FLAG
CLASS_VT = [0x0816984C, 0x0816989C, 0x081698EC, 0x0816993C, 0x0816998C, 0x081699DC, 0x08169A2C, 0x08169A7C, 0x08169ACC]
COPYTO, MEMCPY = 0x081170D4, 0x0813B5D0


def config_vec(uc, keys):
    vec, heap = HEAP, HEAP + 0x1000
    for i, kk in enumerate(sorted(keys)):
        e = vec + 0x14 * i
        uc.mem_write(heap, keys[kk] + b'\0')
        uc.mem_write(e, bytes([kk, 0, 0, 0]) + struct.pack('<IIII', STRVT, heap, len(keys[kk]), len(keys[kk]) + 1))
        heap += 0x40
    uc.mem_write(B17.MAPVEC, struct.pack('<IIII', 0x081E05E4, vec, 0x14 * len(keys), 0x14 * len(keys)))


def in_new(addr, img_is_v20):
    return (B18.CODE <= addr < B18.CODE_CODE_END or B19.CODE <= addr < B19.CODE_CODE_END
            or (img_is_v20 and B.CODE <= addr < B.CODE_CODE_END))


# ── 3a. UpdateFromGuiXml's appConfig reads ────────────────────────────────────────────────────────────────────────────
def run_reads(img, keys=None, clock=True, amtcr0=0xDEAD0000, v20=True):
    from unicorn import UC_HOOK_CODE, UC_HOOK_MEM_WRITE
    from unicorn import arm_const as A
    uc = V17.machine(img)
    uc.mem_map(0x40023000, 0x1000)
    uc.mem_map(0x4002B000, 0x1000)
    uc.mem_write(B19.RCC_AHB1ENR, struct.pack('<I', (1 << B19.DMA2DEN_BIT | 0x7) if clock else 0x7))
    uc.mem_write(B19.DMA2D_AMTCR, struct.pack('<I', amtcr0))
    config_vec(uc, {0: b'Edge', 7: b'192.0.2.10', **(keys or {})})
    init = dict(r0=0x20005000, r4=0x20005000, r5=B17.MAP, r6=0x66666666, r7=0x77777777, r8=0x88888888, r9=0x99999999,
                r10=0xAAAAAAAA, r11=0xBBBBBBBB, sp=SP0)
    for n, v in init.items():
        uc.reg_write(getattr(A, 'UC_ARM_REG_' + n.upper()), v)
    calls, other, amtcr, foreign = [], [], [], []

    def hook(u, addr, size, _):
        if addr == B18.ATTR:
            r = [u.reg_read(x) for x in (A.UC_ARM_REG_R0, A.UC_ARM_REG_R1, A.UC_ARM_REG_R2, A.UC_ARM_REG_R3)]
            calls.append((r[1], cstr(img, r[3]), r[0] == B17.MAP and r[2] == 0x20005000))
            u.reg_write(A.UC_ARM_REG_PC, u.reg_read(A.UC_ARM_REG_LR) | 1)
        elif addr == 0x080F9194:
            u.emu_stop()
        elif not (0x080F913A <= addr < 0x080F9194 or in_new(addr, v20)):
            other.append(hex(addr))
            u.emu_stop()

    def wr(u, access, addr, size, value, _):
        if addr == B19.DMA2D_AMTCR:
            amtcr.append(value & 0xFFFFFFFF)
        elif not (SP0 - 64 <= addr < SP0):
            foreign.append((hex(addr), size))
    uc.hook_add(UC_HOOK_CODE, hook)
    uc.hook_add(UC_HOOK_MEM_WRITE, wr)
    uc.emu_start(0x080F913A | 1, 0x08000100, count=5000)
    kept = all(uc.reg_read(getattr(A, 'UC_ARM_REG_' + n.upper())) == init[n] for n in ('r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'r11', 'sp'))
    after = struct.unpack('<I', bytes(uc.mem_read(B19.DMA2D_AMTCR, 4)))[0]
    return calls, amtcr, after, other, kept, foreign


# ── 3b. the render's HasChanged branch ────────────────────────────────────────────────────────────────────────────────
GUIX = 0x20020000


def run_render(img, changed, var, v20=True):
    """From 0x08119708 (the render, +0x9C8 found 0) to 0x081195D8, HasChanged stubbed to `changed`, the scope's clear
    stubbed, the config holding key 0x24 = var (None: absent). -> dict(path, clears, full, b9c8, other, kept, foreign)."""
    from unicorn import UC_HOOK_CODE, UC_HOOK_MEM_WRITE
    from unicorn import arm_const as A
    uc = V17.machine(img)
    config_vec(uc, {0: b'Edge', **({} if var is None else {B.KEY_VAR: var})})
    uc.mem_write(GUIX + 0x9C8, b'\0')
    uc.mem_write(FULL_FLAG, b'\0')
    sp = SP0 - 0x100
    init = dict(r4=GUIX, r5=GUIX + 0x994, r6=0x66666666, r7=0x77777777, r8=GUIX + 4, r9=0x99999999, r10=0xAAAAAAAA,
                r11=0xBBBBBBBB, sp=sp)
    for n, v in init.items():
        uc.reg_write(getattr(A, 'UC_ARM_REG_' + n.upper()), v)
    seen = dict(clears=[], has=[], other=[], foreign=[], full=[], b9c8=[], stock=False)

    def hook(u, addr, size, _):
        r0 = u.reg_read(A.UC_ARM_REG_R0)
        if addr == B.HAS_CHANGED:
            seen['has'].append(r0)
            u.reg_write(A.UC_ARM_REG_R0, 1 if changed else 0)
            u.reg_write(A.UC_ARM_REG_PC, u.reg_read(A.UC_ARM_REG_LR) | 1)
        elif addr == B.SCOPE_CLEAR:
            seen['clears'].append(r0)
            u.reg_write(A.UC_ARM_REG_PC, u.reg_read(A.UC_ARM_REG_LR) | 1)
        elif addr == B.AFTER:
            u.emu_stop()
        else:
            if addr == B.FULL_PATH:
                seen['stock'] = True
            if not (0x08119708 <= addr < 0x08119716 or B.FULL_PATH <= addr < B.AFTER or in_new(addr, v20)):
                seen['other'].append(hex(addr))
                u.emu_stop()

    def wr(u, access, addr, size, value, _):
        if addr == FULL_FLAG:
            seen['full'].append(value & 0xFF)
        elif addr == GUIX + 0x9C8:
            seen['b9c8'].append(value & 0xFF)
        elif not (sp - 64 <= addr < sp):
            seen['foreign'].append((hex(addr), size))
    uc.hook_add(UC_HOOK_CODE, hook)
    uc.hook_add(UC_HOOK_MEM_WRITE, wr)
    uc.emu_start(0x08119708 | 1, 0x08000100, count=5000)
    seen['pc'] = uc.reg_read(A.UC_ARM_REG_PC)
    seen['kept'] = all(uc.reg_read(getattr(A, 'UC_ARM_REG_' + n.upper())) == init[n] for n in ('r4', 'r6', 'r7', 'r8', 'r9', 'r10', 'r11', 'sp'))
    return seen


# ── 3c. the picture loop (verify_v15's world: slots moving between pictures are tracked) ─────────────────────────────
class World20(World):
    def __init__(self, uc, script, stored=(448, 336), gone_from=None, split=0):
        super().__init__(uc, script, stored, gone_from)
        self.split, self.freed, self.first_holder = split, [], self.store_holder

    def identify(self, r):
        c = super().identify(r)
        if c and self.split:
            self.uc.mem_write(c + 8, bytes([self.split]))
        return c

    def holder_delete(self, r):
        self.freed.append(r[0])
        return super().holder_delete(r)

    def content_delete(self, r):
        assert r[0] in self.live_contents, hex(r[0])
        h = self.r32(r[0] + 4)
        self.freed.append(h)
        self.live_contents.discard(r[0])
        self.live_holders.discard(h)
        return 0


def emu_tail(img, url, lo, hi, script=(), stored=(448, 336), gone_from=None, split=0, limit=300_000):
    from unicorn import UC_HOOK_CODE, UC_HOOK_MEM_WRITE
    from unicorn import arm_const as A
    uc = V15.machine(img)
    W = World20(uc, script, stored, gone_from, split)
    sp = 0x20008000
    uc.mem_write(sp, b'\xCC' * 0x100)
    data = W.alloc(len(url) + 1)
    uc.mem_write(data, url + b'\0')
    item = sp + ITEM_SP_OFF
    uc.mem_write(item + 0xC, struct.pack('<III', 0x081E0B30, data, len(url)))
    uc.mem_write(COLLECTOR, struct.pack('<I', QUEUE))
    uc.mem_write(B15.GUI, struct.pack('<I', GUI_OBJ))
    uc.mem_write(GUI_OBJ + 4, struct.pack('<I', GX))
    uc.mem_write(B15.WATCHDOG, struct.pack('<I', 0x2000ABCD))
    vt_h = {4: 'h_delete', 8: 'h_data', 0x2C: 'h_copy'}
    vt_c = {4: 'c_delete'}
    fake = {}
    for i, (off, nm) in enumerate(list(vt_h.items()) + [(o + 0x1000, n) for o, n in vt_c.items()]):
        fake[STUB + 0x10 * i] = nm
        uc.mem_write((HOLDER_VT if off < 0x1000 else CONTENT_VT) + (off & 0xFFF), struct.pack('<I', (STUB + 0x10 * i) | 1))
    stubs = {B15.DONE: 'done', B15.IM_ALIVE: 'im_alive', B15.SUSPEND: 'suspend', B15.DELAY: 'delay', B15.DOWNLOAD: 'download',
             B15.IDENTIFY: 'identify', B15.LOCK: 'lock', B15.UNLOCK: 'unlock', B15.FIND: 'find', B15.MAP_END: 'map_end',
             B15.REDRAW: 'redraw', **fake}
    act = dict(download=W.download, identify=W.identify, find=W.find, h_delete=W.holder_delete, h_data=W.data_ptr,
               h_copy=W.copy_to, c_delete=W.content_delete, lock=W.lock, unlock=W.unlock)
    calls, hit, other, marks, bad_w, slot_w = [], {}, [], [], [], []
    init = dict(sp=sp, r4=COLLECTOR, r5=0x55555555, r6=0x66666666, r7=0x77777777, r8=0x88888888, r9=0x99999999,
                r10=0xAAAAAAAA, r11=0xBBBBBBBB, lr=RET | 1)
    for n, v in init.items():
        uc.reg_write(getattr(A, 'UC_ARM_REG_' + n.upper()), v)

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
        elif not (lo <= addr < hi or 0x080EE14C <= addr < 0x080EE154 or 0x08129000 <= addr < 0x0812901A):
            other.append(addr)
            u.emu_stop()

    def wr(u, access, addr, size, value, _):
        pc = u.reg_read(A.UC_ARM_REG_PC)
        if not lo <= pc < hi:
            return
        if sp - 0x40 <= addr < sp + 0x30:
            return
        if W.store_content <= addr < W.store_content + 0x48:
            marks.append((addr - W.store_content, size, value, W.locked, len(W.copied), len(calls)))
            if addr - W.store_content == B.SLOT:
                slot_w.append(('stored', value, W.locked, len(calls)))
        elif any(c <= addr < c + 0x48 for c in W.live_contents):
            c = next(c for c in W.live_contents if c <= addr < c + 0x48)
            if addr - c == B.SLOT:
                slot_w.append(('new', value, W.locked, len(calls)))
            else:
                bad_w.append((hex(pc), hex(addr)))
        else:
            bad_w.append((hex(pc), hex(addr)))
    h = uc.hook_add(UC_HOOK_CODE, hook)
    hw = uc.hook_add(UC_HOOK_MEM_WRITE, wr)
    try:
        uc.emu_start(0x080EE14C | 1, RET, count=limit)
    finally:
        uc.hook_del(h)
        uc.hook_del(hw)
    after = {n: uc.reg_read(getattr(A, 'UC_ARM_REG_' + n.upper())) for n in ('sp', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'r11')}
    shown_holder = W.r32(W.store_content + 4)
    shown = bytes(uc.mem_read(W.r32(shown_holder + 8), 16))
    mark_now = uc.mem_read(W.store_content + B.MARK, 1)[0]
    return dict(ok=bool(hit.get('stop')), calls=calls, after=after, other=other, world=W, item=item, sp=sp, shown=shown,
                shown_holder=shown_holder, marks=[m for m in marks if m[0] == B.MARK], all_marks=marks, bad_w=bad_w,
                slot_w=slot_w, mark=mark_now)


FRAME_COPY = ['im_alive', 'suspend', 'download', 'identify', 'h_delete', 'lock', 'find', 'h_data', 'h_copy', 'unlock', 'c_delete']
FRAME_SWAP = ['im_alive', 'suspend', 'download', 'identify', 'h_delete', 'lock', 'find', 'unlock', 'c_delete']
END = ['im_alive', 'suspend', 'download', 'identify', 'done']
KEPT = dict(r5=0x55555555, r6=0x66666666, r7=0x77777777, r8=0x88888888, r9=0x99999999, r10=0xAAAAAAAA, r11=0xBBBBBBBB)


def regs_kept(e):
    return e['after']['sp'] == e['sp'] and e['after']['r4'] == COLLECTOR and all(e['after'][r] == v for r, v in KEPT.items())


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    v19 = open(os.path.join(FW, 'v19', 'neeo_release.bin'), 'rb').read()
    new = open(os.path.join(V20, 'neeo_release.bin'), 'rb').read()
    meta = json.load(open(os.path.join(V20, 'build.json')))
    v19v = json.load(open(os.path.join(FW, 'v19', 'verify.json')))
    print('1. against v19')
    check('v20: base is the built and verified v19 (crc 0xb99912b9)', hashlib.sha256(v19).hexdigest() == B.BASE_SHA
          and cksum(v19) == B.BASE_CRC and v19v['passed'] and v19v['sha256'] == B.BASE_SHA)
    check('v20: sha256 and cksum = build.json; differs from v19', hashlib.sha256(new).hexdigest() == meta['sha256']
          and '0x%08x' % cksum(new) == meta['crc'] and new != v19)
    a, b = Image(v19), Image(new)
    check('v20: header cksum and length; version bytes 0.53.8; same length', b.header_ok() and new[8:12] == v19[8:12] and len(new) == len(v19))
    check('v20: the ROMFS is v19\'s (table and every file); everything after the stock ROMFS end too',
          new[a.rom_off:a.rom_off + a.rom_used] == v19[a.rom_off:a.rom_off + a.rom_used] and a.romfs().files() == b.romfs().files()
          and new[B.SLACK_END - BASE:] == v19[B.SLACK_END - BASE:])
    same = lambda lo, hi: new[lo - BASE:hi - BASE] == v19[lo - BASE:hi - BASE]
    check('v20: v17\'s MOVE (P39), v18\'s P42, v19\'s P44, v16\'s P33 (0x0815B41C) and P35 byte for byte; the slab set-up '
          '(0x080FF4E0..0x081001D0) unchanged', same(B17.CODE, B17.CODE_END) and same(B18.CODE, B18.CODE_END)
          and same(B19.CODE, B19.CODE_END) and same(B16.CAVE, B16.LOOP_END) and same(B16.CODE, B16.CODE_END)
          and same(0x080FF4E0, 0x081001D0))
    ed = B.edits(stock)
    sites = [(x - BASE, x - BASE + len(o)) for _, x, o, _ in ed] + [(B.CODE - BASE, B.CODE_END - BASE)]
    diff = [i for i in range(8, len(new)) if new[i] != v19[i]]
    check(f'v20: the {len(diff)} differing bytes are all inside the five sites', diff and all(any(lo <= i < hi for lo, hi in sites) for i in diff))
    back = bytearray(new)
    for _, x, o, _ in ed:
        back[x - BASE:x - BASE + len(o)] = o
    back[B.CODE - BASE:B.CODE_END - BASE] = b'\0' * (B.CODE_END - B.CODE)
    check('v20: v19\'s bytes put back give v19', bytes(back[8:]) == v19[8:])

    print('2. the sites')
    try:
        B.check_table(stock, v19); tab = True
    except AssertionError as e:
        tab = str(e)
    check('v20: every site\'s stock, v19 and new bytes as listed; the new code, literals and string read as listed (capstone); '
          'the render\'s branch is HasChanged, cmp r0, #0, bne.w 0x081195C6, b 0x081195D8', tab is True, str(tab))
    thunks = [word(v19, vt + 0x2C) for vt in CLASS_VT]
    tt = [texts(v19, t & ~1, (t & ~1) + 4) for t in thunks]
    check('v20 (the cause): every slot class\'s CopyTo (vtable +0x2C, Generic16 .. Generic1200k) is b.w 0x081170D4',
          all(t == [f'b.w #{COPYTO:#x}'] for t in tt), str(tt))
    ct = texts(v19, COPYTO, 0x08117178)
    calls = [t for t in ct if t.startswith(('bl ', 'blx'))]
    check('v20 (the cause): CopyTo 0x081170D4 walks the holder chain (vtable +0x10 size, +0x24 next, +8 data) and copies '
          'with one call of 0x0813B5D0 per slot', calls.count(f'bl #{MEMCPY:#x}') == 1 and 'ldr r3, [r3, #0x24]' in ct
          and 'ldr r3, [r3, #8]' in ct and all(c == f'bl #{MEMCPY:#x}' or c.startswith('blx r3') for c in calls), str(calls))
    mt = texts(v19, MEMCPY, 0x0813B688)
    bad = [t for t in mt if t.split()[0] in ('cpsid', 'cpsie', 'svc', 'msr', 'mrs', 'bl', 'blx', 'wfi', 'wfe', 'dmb', 'dsb')]
    pool = [t for t in mt if '[pc' in t]
    check('v20 (the cause): 0x0813B5D0 is a plain CPU memcpy (16 bytes a turn with ldr/str, then words, then bytes): no '
          'interrupt mask, no call, no supervisor call, no literal (so no peripheral such as the DMA2D), ends in bx lr',
          not bad and not pool and mt.count('bx lr') == 2 and 'ldr r6, [r3, #-0x10]' in mt and 'str r6, [r4, #-0x10]' in mt
          and 'ldrb r4, [r1], #1' in mt, str(bad + pool))
    k128, k300, k700 = 0x21F08, 0x493F0, 0xAFC90
    want = {(224, 168): k128, (256, 192): k128, (288, 216): k128, (304, 228): k128, (312, 232): k300, (320, 240): k300, (448, 336): k700}
    picked = {wh: [c[0] for c in V14.emu_factory(v19, wh[0] * wh[1] * 2 + 0x13, 0)] for wh in want}
    check('v20 (the cause): the real GenericSlotFactory (emulated on the class table the slab set-up builds) puts a w x h '
          'x 2 + 0x13 frame of 224 x 168, 256 x 192, 288 x 216 (124 435 B) and 304 x 228 (138 643 B) in Generic128k '
          '(stride 0x21F08); 312 x 232 and 320 x 240 (153 619 B) in Generic300k (stride 0x493F0), 448 x 336 (301 075 B, over '
          'its 300 000) in Generic700k (0xAFC90): every steady size the owner measured is a Generic128k frame, every one '
          'that wobbled a larger class', all(picked[wh] == [k] for wh, k in want.items()), str(picked))
    t1 = texts(v19, 0x08111F58, 0x08111F8C)
    check('v20: the decode\'s holder (0x08111F58, r0 = ImageContent +4): the slot from the factory (+0x4C) with the split '
          'byte at +4 (ImageContent +8) is stored at ImageContent +4; the free (0x08111F76) calls the slot\'s vtable +4 '
          'and clears +4 and the split byte: a slot belongs to whichever ImageContent holds its pointer',
          t1[:9] == ['push {r3, r4, r5, lr}', 'mov r4, r0', 'mov r5, r1', 'bl #0x8124978', 'ldrb r1, [r4, #4]', 'ldr r3, [r0, #0x4c]',
                     'add.w r0, r5, #0x13', 'blx r3', 'str r0, [r4]']
          and t1[14:23] == ['mov r4, r0', 'ldr r0, [r0]', 'cbz r0, #0x8111f84', 'ldr r3, [r0]', 'ldr r3, [r3, #4]', 'blx r3', 'movs r3, #0',
                          'str r3, [r4]', 'strb r3, [r4, #4]'], str(t1))
    t2 = texts(v19, 0x0812510E, 0x08125118) + texts(v19, 0x0812515A, 0x08125160)
    check('v20: the Image draw (0x08124FC8) takes the picture\'s slot (ImageContent +4) and its data pointer (GetDataPtr, '
          'vtable +8) on every draw, just before the blit (0x08120CEC): no data pointer is kept from one frame to the next',
          t2 == ['ldr r0, [r5, #4]', 'it ne', 'movne r3, #0', 'str r3, [sp, #0x5c]', 'cbnz r0, #0x812515a', 'ldr r3, [r0]',
                 'ldr r3, [r3, #8]', 'blx r3'], str(t2))
    t3 = texts(v19, B.FULL_PATH, B.AFTER)
    check('v20 P45: the stock full-redraw path (0x081195C6): +0x9C8 = 0, the global 0x20002280 = 1, then the scope\'s flag '
          'cleared (0x0811A49C, r0 = GUI + 0x994); on at 0x081195D8',
          t3 == ['movs r3, #0', 'strb.w r3, [r4, #0x9c8]', 'ldr r3, [pc, #0x1c8]', 'movs r2, #1', 'mov r0, r5', 'strb r2, [r3]',
                 f'bl #{B.SCOPE_CLEAR:#x}'] and word(v19, 0x08119798) == FULL_FLAG
          and texts(v19, 0x081195B8, 0x081195C6) == ['ldrb.w r3, [r4, #0x9c8]', 'addw r5, r4, #0x994', 'cmp r3, #0', 'beq.w #0x8119708'], str(t3))
    br, ptr, mw = V4.refs_into(new, B.CODE, B.CODE_END)
    code_br = sorted(x for x in br if x[1] < B.CODE_CODE_END and not (B.CODE <= x[0] < B.CODE_END))
    check('v20: the new code is reached only from P32 (LIVE), P40 (RD20) and P45 (VARLOC); no pointer or MOVW into it',
          code_br == sorted([(B15.HOOK, B.LIVE), (B.READ_SITE, B.RD20), (B.VAR_SITE, B.VARLOC)]) and not ptr and not mw, f'{code_br} {ptr} {mw}')
    br, ptr, mw = V4.refs_into(new, B16.CAVE, B16.LOOP_END)
    inner = [x for x in br if not (B16.CAVE <= x[0] < B16.LOOP_END)]
    check('v20: v16\'s P33 (0x0815B41C) is reached by nothing now (its only way in was P32)', not inner and not ptr and not mw, f'{inner} {ptr}')
    br, ptr, mw = V4.refs_into(new, B16.CODE, B16.CODE_END)
    inner = [x for x in br if not (B16.CODE <= x[0] < B16.CODE_END)]
    check('v20: P35 still reached from P34 (0x0811A294) and the two dead unwind calls only, as in v16..v19',
          sorted(x[0] for x in inner) == sorted(x[0] for x in V4.refs_into(v19, B16.CODE, B16.CODE_END)[0] if not (B16.CODE <= x[0] < B16.CODE_END))
          and (B16.P12_SITE, B16.CODE) in inner, str(inner))
    check('v20: GAP is called from RD20 (and no longer from the P40 site); the string is varLocal',
          texts(new, B.RD20 + 2, B.RD20 + 6) == [f'bl #{B.GAP:#x}'] and texts(new, B.READ_SITE, B.READ_SITE + 4) == [f'bl #{B.RD20:#x}']
          and cstr(new, B.STR_ADDR['S_VAR']) == 'varLocal')

    print('3. emulation')
    want19 = [(0x20, 'wifiMove'), (11, 'dockLcdOff'), (0x21, 'dockMin'), (0x22, 'dockMax'), (0x23, 'dma2dGap'), (3, 'guiLoc'),
              (4, 'guiDataLoc'), (7, 'cp6Ipv4'), (10, 'powerSaveTimeout'), (9, 'neeolink')]
    c19, *_ = run_reads(v19, v20=False)
    c20, w20, _, o20, kept, foreign = run_reads(new)
    want20 = want19[:5] + [(0x24, 'varLocal')] + want19[5:]
    check('v20 emulated UpdateFromGuiXml: v19\'s reads (wifiMove, dockLcdOff, dockMin, dockMax, dma2dGap), then varLocal -> '
          '0x24, then guiLoc ... neeolink', [c[:2] for c in c19] == want19 and [c[:2] for c in c20] == want20
          and all(c[2] for c in c20) and not o20 and kept and not foreign and not w20, f'{c20} {o20} {foreign}')
    cases = [(None, True, []), (b'', True, []), (b'ab', True, []), (b'0', True, [0]), (b'8', True, [0x801]), (b'255', True, [0xFF01]),
             (b'999', True, [0xFF01]), (b'8', False, [])]
    res = []
    for val, clock, want in cases:
        c, w, after, other, kept, foreign = run_reads(new, keys=None if val is None else {0x23: val}, clock=clock)
        res.append(w == want and after == (want[-1] if want else 0xDEAD0000) and not other and kept and not foreign)
    check('v20 emulated GAP through RD20: dma2dGap absent, empty, letters or the clock off: AMTCR untouched; 0 -> 0; 8 -> '
          '0x801; 255, 999 -> 0xFF01 (as v19)', all(res))

    det, n_local, n = [], 0, 0
    for changed, var in itertools.product((False, True), (None, b'0', b'1', b'2', b'', b'x', b'01', b'1000')):
        n += 1
        s19, s20 = run_render(v19, changed, var, v20=False), run_render(new, changed, var)
        local = changed and var in (b'1', b'01')
        ok19 = s19['pc'] == B.AFTER and s19['kept'] and not s19['other'] and not s19['foreign'] \
            and s19['full'] == ([1] if changed else []) and s19['clears'] == ([GUIX + 0x994] if changed else [])
        if local:
            n_local += 1
            ok = s20['pc'] == B.AFTER and s20['kept'] and not s20['other'] and not s20['foreign'] and not s20['full'] \
                and not s20['b9c8'] and s20['clears'] == [GUIX + 0x994] and not s20['stock']
        else:
            ok = all(s20[k] == s19[k] for k in ('pc', 'kept', 'full', 'b9c8', 'clears', 'has')) and not s20['other'] and not s20['foreign']
        if not (ok and ok19):
            det.append(f'changed={changed} var={var}: v19 {s19} v20 {s20}')
    check(f'v20 emulated render branch, {n} cases (a variable changed or not x varLocal absent, "0", "1", "2", "", "x", '
          f'"01", "1000"): in the {n_local} with a change and varLocal 1 ("1", "01") the scope is cleared once, 0x20002280 '
          'and +0x9C8 are not written, the render goes on at 0x081195D8; every other case does exactly what v19 does (no '
          'change: no config read; a change: the full redraw); r4, r6..r11 and sp kept; no other write',
          not det and n_local == 2, '; '.join(det[:2]))

    lo, hi = B.CODE, B.CODE_END
    good = True
    for url in (b'neeo/c/0123456789abcdef', b'ab', b'', b'neeo/live/Live', b'neeo/live/x.swa', b'neeo/live/x.Swap', b'neeo/live/x.swapp'):
        e = emu_tail(new, url, lo, hi)
        good = good and e['ok'] and not e['other'] and [(c[0], c[1][:2]) for c in e['calls']] == [('done', [QUEUE, e['item']])] \
            and e['after']['sp'] == e['sp'] and not e['all_marks'] and not e['bad_w']
    check('v20 emulated, a normal picture (a card, "ab", empty, ".../Live", ".swa", ".Swap", ".swapp"): done(queue, item) once, '
          'nothing else written; back at 0x080EE154 with sp kept', good)

    frames = [('frame', 448, 336, 0x20 + i) for i in range(6)]
    e19 = emu_tail(v19, b'neeo/live/cam1/7.live', B16.CAVE, B16.LOOP_END, frames + [('none',)])
    e = emu_tail(new, b'neeo/live/cam1/7.live', lo, hi, frames + [('none',)])
    W = e['world']
    names = [c[0] for c in e['calls']]
    cp = [c[1] for c in e['calls'] if c[0] == 'h_copy']
    good = e['ok'] and not e['other'] and names == FRAME_COPY * 6 + END == [c[0] for c in e19['calls']] \
        and all(c[1] == W.store_data and c[3] == 448 * 336 * 3 for c in cp) and e['shown'] == bytes([0x25]) * 16 \
        and e['shown_holder'] == W.first_holder and len(W.copied) == 6 and not W.live_holders and not W.live_contents \
        and W.locked == 0 and regs_kept(e) and not e['bad_w'] and not e['slot_w'] and len(e['marks']) == 6 and e['mark'] == 1 \
        and [(m[2], m[3]) for m in e['marks']] == [(1, 1)] * 6
    check('v20 emulated ".live", 6 frames then a 204: what v19 (v16\'s P33) does, call for call: CopyTo into the stored '
          'buffer each frame, the mark after it under the lock, no slot moved, everything freed, r4..r11 and sp kept', good,
          f'{names[:12]} {e["bad_w"]} {e["slot_w"]}')

    e = emu_tail(new, b'neeo/live/cam1/7.swap', lo, hi, frames + [('none',)])
    W = e['world']
    names = [c[0] for c in e['calls']]
    idx = lambda nm: [i for i, c in enumerate(e['calls']) if c[0] == nm]
    locks, unlocks = idx('lock'), idx('unlock')
    sw = e['slot_w']
    pairs = [sw[i:i + 2] for i in range(0, len(sw), 2)]
    swaps_ok = len(sw) == 12 and all(p[0][0] == 'stored' and p[1][0] == 'new' and p[0][2] == p[1][2] == 1
                                     and locks[k] < p[0][3] <= unlocks[k] for k, p in enumerate(pairs))
    marks_ok = len(e['marks']) == 6 and all(m[2] == 1 and m[3] == 1 and locks[k] < m[5] <= unlocks[k] and m[5] >= pairs[k][1][3]
                                            for k, m in enumerate(e['marks']))
    new_holders = [c[1] for c in e['calls'] if c[0] == 'identify']
    freed_ok = sorted(W.freed) == sorted(set(W.freed)) and W.first_holder in W.freed and e['shown_holder'] not in W.freed \
        and not W.live_contents and W.live_holders == {e['shown_holder']}
    good = e['ok'] and not e['other'] and names == FRAME_SWAP * 6 + END and not W.copied and 'h_data' not in names \
        and e['shown'] == bytes([0x25]) * 16 and swaps_ok and marks_ok and freed_ok and W.locked == 0 and regs_kept(e) \
        and not e['bad_w'] and 'redraw' not in names and e['mark'] == 1 \
        and [m[0] for m in e['all_marks'] if m[0] not in (B.MARK, B.SLOT)] == []
    check('v20 emulated ".swap", 6 frames then a 204: per frame ImAlive, SuspendOnRequest, download, identify, the download '
          'buffer freed, lock, find, unlock, the new picture freed: no CopyTo and no data pointer asked; under the lock '
          'the stored picture\'s +4 takes the new frame\'s slot and the new picture\'s +4 the old one, then the mark '
          '(+0x39 = 1) before the unlock; the stored picture shows the last frame (0x25); every slot freed exactly once '
          '(the first stored one with frame 1\'s picture), the last frame\'s slot kept by the stored picture; nothing '
          'else of either picture written; r4..r11 and sp kept', good,
          f'{names[:12]} sw={sw[:4]} marks={e["marks"][:2]} bad={e["bad_w"]} freed={len(W.freed)} live={W.live_holders}')

    e = emu_tail(new, b'neeo/live/cam1/7.swap', lo, hi, frames[:3] + [('none',)], split=1)
    W = e['world']
    names = [c[0] for c in e['calls']]
    check('v20 emulated ".swap" with a split (chained) new holder (+8 = 1): the copy, as ".live" (CopyTo each frame, no slot '
          'moved, the mark, everything freed)', e['ok'] and not e['other'] and names == FRAME_COPY * 3 + END and len(W.copied) == 3
          and not e['slot_w'] and len(e['marks']) == 3 and e['shown'] == bytes([0x22]) * 16 and not W.live_contents
          and not W.live_holders and W.locked == 0 and regs_kept(e) and not e['bad_w'], f'{names[:12]} {e["slot_w"]}')

    stop_cases = [
        ('not a picture on frame 3', dict(script=frames[:2] + [('nopic',)]), 2, ['im_alive', 'suspend', 'download', 'identify', 'h_delete', 'done']),
        ('the address gone from the cache on frame 3', dict(script=frames, gone_from=3), 2, ['im_alive', 'suspend', 'download', 'identify', 'h_delete', 'lock', 'find', 'unlock', 'c_delete', 'done']),
        ('another size on frame 2 (240 x 180)', dict(script=frames[:1] + [('frame', 240, 180, 0x77)]), 1, ['im_alive', 'suspend', 'download', 'identify', 'h_delete', 'lock', 'find', 'unlock', 'c_delete', 'done']),
        ('a 204 at once', dict(script=[('none',)]), 0, END),
    ]
    for mode, per in ((b'live', FRAME_COPY), (b'swap', FRAME_SWAP)):
        for what, kw, nf, tail in stop_cases:
            e = emu_tail(new, b'neeo/live/cam1/7.' + mode, lo, hi, **kw)
            W = e['world']
            names = [c[0] for c in e['calls']]
            ok = e['ok'] and not e['other'] and names == per * nf + tail and len(W.copied) == (nf if mode == b'live' else 0) \
                and len(e['slot_w']) == (0 if mode == b'live' else 2 * nf) and len(e['marks']) == nf and not W.live_contents \
                and W.live_holders == (set() if mode == b'live' or not nf else {e['shown_holder']}) and W.locked == 0 \
                and not e['bad_w'] and regs_kept(e)
            check(f'v20 emulated stop, ".{mode.decode()}", {what}: nothing done with it (no copy, no slot moved, no mark), the '
                  'lock released, everything freed, done once', ok, f'{names} {e["slot_w"]} {W.live_holders} {e["other"]}')

    print('4. version and pins')
    vs = B.VSLOT - BASE
    check('v20: the version slot reads "0.54.20"', new[vs:vs + 8] == B.NEW_VERSION and v19[vs:vs + 8] == B.OLD_VERSION)
    js = subprocess.run(['node', '-e', "import('./src/fwpatch.js').then(m => console.log(JSON.stringify({p: m.CODE_PATCHES, r: m.ROM_CODE, "
                         "v: m.FW_VERSIONS, b: m.FW_BUILDS})))"], cwd=ROOT, capture_output=True, text=True)
    try:
        J = json.loads(js.stdout)
    except ValueError:
        J = None
    if check('v20: src/fwpatch.js loads', J is not None, js.stderr[-300:]):
        p19, p20 = J['p'].get('v19', []), J['p'].get('v20', [])
        mine = {x - BASE for _, x, _, _ in ed}
        want = [dict(at=p['at'], old=p['old'], new=p['new']) for p in p19 if p['at'] not in mine] + \
            [dict(at=x - BASE, old=stock[x - BASE:x - BASE + len(n)].hex(), new=n.hex()) for _, x, _, n in ed]
        want.sort(key=lambda p: p['at'])
        got = [dict(at=p['at'], old=p['old'], new=p['new']) for p in p20]
        check('v20: CODE_PATCHES.v20 = v19\'s pins with P32, P40, P45 and P21\'s new bytes', got == want)
        rc = [(p['at'], p['new']) for p in (J.get('r') or {}).get('v20', [])]
        check('v20: ROM_CODE.v20 = v17\'s P39, v18\'s P42, v19\'s P44 and P46, every byte',
              rc == [(B17.CODE - BASE, B17.CODE_BYTES.hex()), (B18.CODE - BASE, B18.CODE_BYTES.hex()),
                     (B19.CODE - BASE, B19.CODE_BYTES.hex()), (B.CODE - BASE, B.CODE_BYTES.hex())])
        check('v20: FW_BUILDS.v20 = \'v20\', FW_VERSIONS.v20 = \'0.54.20\'', J['b'].get('v20') == 'v20' and J['v'].get('v20') == B.VERSION)
        img = bytearray(stock[:a.rom_off])
        for p in p20:
            img[p['at']:p['at'] + len(p['old']) // 2] = bytes.fromhex(p['new'])
        check('v20: stock with the v20 pins equals v20 from byte 4 to the ROMFS', bytes(img[4:]) == new[4:a.rom_off])

    print('5. the rest')
    sh = lambda f: hashlib.sha256(open(os.path.join(FW, 'stock', f), 'rb').read()).hexdigest()
    check('v20: stock recovery and bootloader unchanged', sh('recovery_release.bin') == V17.RECOVERY_SHA and sh('bootloader_release.bin') == V17.BOOT_SHA)
    check('v20: the folder holds only the image and its json', set(os.listdir(V20)) <= {'neeo_release.bin', 'build.json', 'verify.json'})
    bad = [x for x, ok in results if not ok]
    print(f'v20: {len(results) - len(bad)} of {len(results)} checks passed' + (f'; FAILED: {bad}' if bad else ''))
    json.dump(dict(passed=not bad, checks=results, crc=meta['crc'], sha256=hashlib.sha256(new).hexdigest()),
              open(os.path.join(V20, 'verify.json'), 'w'), indent=1)
    return not bad


if __name__ == '__main__':
    sys.exit(0 if main() else 1)
