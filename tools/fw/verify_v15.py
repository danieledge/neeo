"""Offline verification of data/firmware/v15/neeo_release.bin (build_v15.py). Exit code 0 only if every check passes;
writes data/firmware/v15/verify.json in the form src/fwpatch.js loadPatched()/fwGate expect.

  1. against v14 (built and verified): same length, header version bytes, ROMFS and everything after it (every picture
     and screen at start is v14's; no byte of the slab set-up changes: the memory at start is v14's); the only differing
     bytes are inside the three sites (header cksum aside); v14's bytes put back give v14 exactly.
  2. every site: stock and v14 bytes as listed; old and new bytes disassemble (capstone) to exactly the listed
     instructions; the hook is the picture loop's call of the queue's "done" after a stored picture (0x080EE14C:
     add r1, sp, #0x58; ldr r0, [r4]; bl); nothing branches into the cave from outside but P32; it leaves only by bl to
     the stock functions it names, its own branches and pop {.., pc}; the stock functions are what the cave takes them
     for (from their code and the stock picture loop's own calls).
  3. emulation (unicorn) of the picture loop's tail from 0x080EE14C to 0x080EE154 in v14 and v15, with the firmware
     functions it calls stubbed (download, identify, map lookup, holder and picture objects with vtables) and the real
     ImageContent size function (0x08129000):
     a. a normal picture address (a card, a short one, one ending "Live" or "liv"): v15 calls done exactly as v14, once,
        with the same arguments, and nothing else; back at 0x080EE154 with sp and r4..r11 as v14 leaves them;
     b. a live address, 6 frames then a 204 (no holder): per frame ImAlive, SuspendOnRequest, download of the same
        address, identify, the download buffer freed, lock, lookup, copy of the new pixels over the stored picture's
        buffer (the bytes land), unlock, the new picture freed, redraw; then done once; every holder and picture it got
        freed once; lock and unlock balanced; registers as v14 leaves them;
     c. stops: a picture that does not decode (holder, no picture), the address gone from the cache, another size, an
        error on the first frame: no copy, the lock released, the new picture freed, done once.
  4. the version slot "0.54.15"; src/fwpatch.js pins (CODE_PATCHES.v15 = v14's with the P21 site replaced plus P32,
     P33); stock with the v15 pins applied equals v15 from byte 4 to the ROMFS.
  5. stock recovery and bootloader unchanged (pinned sha256); the folder holds only the image and its json.

usage: python3 tools/fw/verify_v15.py
"""
import sys, os, json, struct, hashlib, subprocess
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
import build_v15 as B
import verify_v4 as V4

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
V15 = os.path.join(FW, 'v15')
BASE = B.BASE
RECOVERY_SHA = 'd96322d458218cf88d7c234c689ed8995887c479fe8c6ad05a214e51959697f4'
BOOT_SHA = '84127e5750abbcdb48bc7e1df8d8b5b8eb7f34cdca035e55fd0263d729a30e47'
results = []


def check(name, ok, detail=''):
    results.append([name, bool(ok)])
    print(('  ok   ' if ok else '  FAIL ') + name + (f'  [{detail}]' if detail and not ok else ''))
    return ok


def lines(img, lo, hi):
    return [(a, t) for a, t, _ in B.lines(img[lo - BASE:hi - BASE], lo)]


def word(img, a):
    return struct.unpack_from('<I', img, a - BASE)[0]


def cstr(img, a):
    o = a - BASE
    return img[o:img.index(b'\0', o)].decode('latin-1')


# ── emulation ───────────────────────────────────────────────────────────────────────────────────────────────────────
RAM, RET = 0x20000000, 0x08000100
STUB = 0x08000200                    # fake code addresses for the vtable methods (never executed: the hook returns)
HOLDER_VT, CONTENT_VT = 0x20012000, 0x20012100
HEAP = 0x20014000
QUEUE, COLLECTOR, GUI_OBJ, GX = 0x20011000, 0x20011100, 0x20011200, 0x20010000
CM = GX + B.CM_OFF
ITEM_SP_OFF = 0x58


class World:
    """The firmware around the picture loop, as stubs. script: one entry per download, each
    ('frame', w, h, fill) a picture of w x h x 3 bytes, ('nopic',) a holder that is not a picture, ('none',) no holder
    (the 204). cache: 'hit' (the address is stored as a w0 x h0 picture) or 'gone' from frame n on."""

    def __init__(self, uc, script, stored=(448, 336), gone_from=None):
        self.uc, self.script, self.stored, self.gone_from = uc, list(script), stored, gone_from
        self.calls, self.heap, self.n = [], HEAP, 0
        self.live_holders, self.live_contents, self.locked = set(), set(), 0
        self.copied = []
        # the stored picture: content + its holder with a data buffer
        w0, h0 = stored
        self.store_data = self.alloc(w0 * h0 * 3)
        uc.mem_write(self.store_data, b'\x11' * (w0 * h0 * 3))
        self.store_holder = self.obj(HOLDER_VT, [0, self.store_data])
        self.store_content = self.content(self.store_holder, w0, h0)
        self.entry = self.alloc(0x14)
        uc.mem_write(self.entry + 0x10, struct.pack('<I', self.store_content))
        self.map_data = self.alloc(0x14 * 4)
        uc.mem_write(CM + 0x24, struct.pack('<III', 0, self.map_data, 0x14 * 4))

    def alloc(self, n):
        a = self.heap
        self.heap += (n + 15) & ~7
        return a

    def obj(self, vt, words):
        a = self.alloc(4 * (len(words) + 1))
        self.uc.mem_write(a, struct.pack('<I', vt) + b''.join(struct.pack('<I', x) for x in words))
        return a

    def content(self, holder, w, h):
        a = self.alloc(0x48)
        self.uc.mem_write(a, b'\0' * 0x48)
        self.uc.mem_write(a, struct.pack('<II', CONTENT_VT, holder))
        self.uc.mem_write(a + 0xA, struct.pack('<H', 1))
        self.uc.mem_write(a + 0xC, struct.pack('<II', w, h))
        self.uc.mem_write(a + 0x1C, struct.pack('<I', 1))    # format 1: 3 bytes a pixel (table 0x081D8750)
        return a

    def r32(self, a):
        return struct.unpack('<I', self.uc.mem_read(a, 4))[0]

    # stubs: (r0..r3) -> r0
    def download(self, r):
        self.n += 1
        step = self.script.pop(0) if self.script else ('none',)
        self.cur = step
        if step[0] == 'none':
            return 0xFFFFFFFF
        w, h = (step[1], step[2]) if step[0] == 'frame' else (1, 1)
        data = self.alloc(w * h * 3)
        self.uc.mem_write(data, bytes([step[3] if step[0] == 'frame' else 0]) * (w * h * 3))
        hd = self.obj(HOLDER_VT, [0, data, w * h * 3])
        self.live_holders.add(hd)
        self.uc.mem_write(r[2], struct.pack('<I', hd))
        return w * h * 3

    def identify(self, r):
        hd = self.r32(r[1])
        if not hd or self.cur[0] != 'frame':
            return 0
        _, w, h, fill = self.cur
        data = self.alloc(w * h * 3)
        self.uc.mem_write(data, bytes([fill]) * (w * h * 3))
        nh = self.obj(HOLDER_VT, [0, data, w * h * 3])
        self.live_holders.add(nh)
        c = self.content(nh, w, h)
        self.live_contents.add(c)
        return c

    def find(self, r):
        if self.gone_from is not None and self.n >= self.gone_from:
            return self.map_data + 0x14 * 4          # the map end ([map+4] + [map+8])
        return self.entry

    def holder_delete(self, r):
        assert r[0] in self.live_holders, hex(r[0])
        self.live_holders.discard(r[0])
        return 0

    def content_delete(self, r):
        assert r[0] in self.live_contents, hex(r[0])
        self.live_contents.discard(r[0])
        self.live_holders.discard(self.r32(r[0] + 4))    # its holder goes with it
        return 0

    def data_ptr(self, r):
        return self.r32(r[0] + 8)

    def copy_to(self, r):
        src = self.r32(r[0] + 8)
        n = r[3]
        self.uc.mem_write(r[1], bytes(self.uc.mem_read(src + r[2], n)))
        self.copied.append((r[1], n))
        return n

    def lock(self, r):
        self.locked += 1
        return 0

    def unlock(self, r):
        self.locked -= 1
        return 0


def machine(img):
    from unicorn import Uc, UC_ARCH_ARM, UC_MODE_THUMB, UC_MODE_MCLASS
    uc = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
    uc.mem_map(0x08000000, 0x00200000)
    uc.mem_write(BASE, img)
    uc.mem_map(RAM, 0x02000000)
    return uc


def emu_tail(img, url, script=(), stored=(448, 336), gone_from=None, limit=200_000):
    """The picture loop from 0x080EE14C (after the stored picture) to 0x080EE154, the queue item's address = url."""
    from unicorn import UC_HOOK_CODE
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
    names = ['done', 'im_alive', 'suspend', 'delay', 'download', 'identify', 'lock', 'unlock', 'find', 'map_end', 'redraw',
             'h_delete', 'h_data', 'h_copy', 'c_delete']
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
    calls, hit, other = [], {}, []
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
        elif not (B.CAVE <= addr < B.CAVE_END or 0x080EE14C <= addr < 0x080EE154 or 0x08129000 <= addr < 0x0812901A):
            other.append(addr)
            u.emu_stop()
    h = uc.hook_add(UC_HOOK_CODE, hook)
    try:
        uc.emu_start(0x080EE14C | 1, RET, count=limit)
    finally:
        uc.hook_del(h)
    after = {n: uc.reg_read(getattr(A, 'UC_ARM_REG_' + n.upper())) for n in ('sp', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'r11')}
    store = bytes(uc.mem_read(W.store_data, 16))
    return dict(ok=bool(hit.get('stop')), calls=calls, after=after, other=other, world=W, item=item, sp=sp, store=store,
                url=item + 0xC)


FRAME = ['im_alive', 'suspend', 'download', 'identify', 'h_delete', 'lock', 'find', 'h_data', 'h_copy', 'unlock', 'c_delete', 'redraw']


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    v14 = open(os.path.join(FW, 'v14', 'neeo_release.bin'), 'rb').read()
    new = open(os.path.join(V15, 'neeo_release.bin'), 'rb').read()
    meta = json.load(open(os.path.join(V15, 'build.json')))
    v14v = json.load(open(os.path.join(FW, 'v14', 'verify.json')))
    print('1. against v14')
    check('v15: base is the built and verified v14 (sha256, crc 0xf000b3ef)',
          hashlib.sha256(v14).hexdigest() == B.BASE_SHA and cksum(v14) == B.BASE_CRC and v14v['passed'] and v14v['sha256'] == B.BASE_SHA)
    check('v15: sha256 and file cksum = build.json; differs from v14',
          hashlib.sha256(new).hexdigest() == meta['sha256'] and '0x%08x' % cksum(new) == meta['crc'] and new != v14)
    a, b = Image(v14), Image(new)
    off = a.rom_off
    check('v15: header: cksum of the payload and payload length', b.header_ok())
    check('v15: header version bytes 0.53.8, as every build', new[8:12] == v14[8:12] == bytes([0, 53, 8, 0]))
    check('v15: same length as v14 and stock; fits the flash slot', len(new) == len(v14) == len(stock) and BASE + len(new) <= 0x08200000)
    check('v15: the ROMFS and everything after it are v14\'s byte for byte (the pictures and screens at start)',
          b.rom_off == off and new[off:] == v14[off:])
    check('v15: the memory at start is v14\'s: same ROMFS, the slab set-up and pools unchanged (0x080FF4E0..0x081001D0), '
          'the new code runs only in a picture thread after a picture is stored',
          new[0x080FF4E0 - BASE:0x081001D0 - BASE] == v14[0x080FF4E0 - BASE:0x081001D0 - BASE])
    ed = B.edits(stock)
    sites = [(x - BASE, x - BASE + len(o)) for _, x, o, _ in ed]
    diff = [i for i in range(8, len(new)) if new[i] != v14[i]]
    check(f'v15: the {len(diff)} differing bytes (header cksum aside) are all inside the three sites',
          diff and all(any(lo <= i < hi for lo, hi in sites) for i in diff), str([hex(i) for i in diff[:6]]))
    back = bytearray(new)
    for _, x, o, _ in ed:
        back[x - BASE:x - BASE + len(o)] = o
    check('v15: v14\'s bytes put back at the sites give v14 exactly (header aside)', bytes(back[8:]) == v14[8:])

    print('2. the sites')
    try:
        B.check_table(stock, v14)
        tab = True
    except AssertionError as e:
        tab = str(e)
    check('v15: every site\'s stock and v14 bytes as listed; the new bytes disassemble to exactly the listed instructions', tab is True, str(tab))
    check('v15: the new bytes at each site are the listed ones', all(new[x - BASE:x - BASE + len(n)] == n for _, x, _, n in ed))
    tail14 = lines(v14, 0x080EE13E, 0x080EE160)
    want_tail = [(0x080EE13E, 'bl #0x811f5d4'), (0x080EE142, 'ldr r3, [pc, #0x48]'), (0x080EE144, 'str r3, [sp, #0x48]'),
                 (0x080EE146, 'add r0, sp, #0x48'), (0x080EE148, 'bl #0x81516a8'), (0x080EE14C, 'add r1, sp, #0x58'),
                 (0x080EE14E, 'ldr r0, [r4]'), (0x080EE150, 'bl #0x80e9138'), (0x080EE154, 'ldr r0, [sp, #0x30]'),
                 (0x080EE156, 'cbz r0, #0x80ee15e'), (0x080EE158, 'ldr r3, [r0]'), (0x080EE15A, 'ldr r3, [r3, #4]'), (0x080EE15C, 'blx r3')]
    check('v15 P32: the hooked call is the picture loop\'s "done" right after the picture is stored (bl 0x0811F5D4) and '
          'its address string freed; the holder is freed after it (v14 and stock)',
          tail14 == want_tail and lines(stock, 0x080EE13E, 0x080EE160) == want_tail
          and lines(new, 0x080EE13E, 0x080EE160) == [(x, 'bl #0x815b41c' if x == B.HOOK else t) for x, t in want_tail])
    loop = [t for _, t in lines(v14, 0x080EE08E, 0x080EE0BA)]
    check('v15: the stock loop calls download(network r8 = 0x20001460, &address sp+0x64 = the item at sp+0x58 + 0xc, '
          '&holder) with holder 0 and split byte 0, then identify(collector r4, &holder); the item comes from the queue '
          '(0x080E921C(*collector, sp+0x58))',
          loop == ['movs r3, #0', 'mov sb, r0', 'mov sl, r1', 'add r2, sp, #0x30', 'add r1, sp, #0x64', 'mov r0, r8',
                   'str r3, [sp, #0x30]', 'strb.w r3, [sp, #0x34]', 'bl #0x80f06b8', 'adds r0, #4', 'beq.w #0x80ee1c4',
                   'bl #0x80f81e4', 'strd r0, r1, [sp, #0x20]', 'add r1, sp, #0x30', 'mov r0, r4', 'bl #0x80eddec']
          and lines(v14, 0x080EDF46, 0x080EDF4A)[0][1] == 'ldr.w r8, [pc, #0x278]' and word(v14, 0x080EE1C0) == B.NET
          and [t for _, t in lines(v14, 0x080EDF62, 0x080EDF6C)] == ['add r1, sp, #0x58', 'ldr r0, [r4]', 'uxtb r6, r6', 'bl #0x80e921c'])
    after = lines(v14, 0x080EE15E, 0x080EE176)
    check('v15: after each picture the stock loop calls ImAlive(*0x200015F4), SuspendOnRequest(0x20001574) and delays '
          '(the cave does the first two each frame)',
          [t for _, t in after] == ['ldr.w r0, [fp]', 'bl #0x80f0414', 'ldr r0, [pc, #0x2c]', 'bl #0x80f0cec',
                                    'mov.w r0, #0x14', 'movs r1, #0', 'bl #0x813b774'] and word(v14, 0x080EE194) == B.SUSPENDER
          and lines(v14, 0x080EDEF2, 0x080EDEF6)[0][1] == 'ldr.w fp, [pc, #0x2c8]' and word(v14, 0x080EE1BC) == B.WATCHDOG)
    idf = lines(v14, 0x080EDDEC, 0x080EDDF2)
    check('v15: identify returns 0 at once for no holder (ldr r3, [r1]; cmp r3, #0; beq -> movs r0, #0; bx lr), 0 for 9 '
          'bytes or fewer, and reads the holder with vtable +0x2c (holder, dst, offset, n)',
          [t for _, t in idf] == ['ldr r3, [r1]', 'cmp r3, #0', 'beq #0x80ede7c'] and lines(v14, 0x080EDE7C, 0x080EDE80) ==
          [(0x080EDE7C, 'movs r0, #0'), (0x080EDE7E, 'bx lr')] and lines(v14, 0x080EDE02, 0x080EDE06)[0][1] == 'cmp r0, #9'
          and [t for _, t in lines(v14, 0x080EDE0C, 0x080EDE18)] == ['ldr r3, [r0]', 'movs r2, #0', 'ldr r6, [r3, #0x2c]',
                                                                   'add r1, sp, #8', 'movs r3, #5', 'blx r6'])
    add = lines(v14, 0x081295DC, 0x081295F2)
    check('v15: AddExternalImageContent (0x0812959C) looks the address up the same way: lock 0x200022F0, '
          'find(cm + 0x24, address), compare with the map end (0x081121C2 = [map+4] + [map+8])',
          [t for _, t in add] == ['add.w r7, r5, #0x24', 'mov r1, r6', 'mov r0, r7', 'bl #0x8129178', 'mov r8, r0', 'mov r0, r7',
                                  'bl #0x81121c2', 'cmp r8, r0']
          and [t for _, t in lines(v14, 0x081121C2, 0x081121CA)] == ['ldrd r2, r0, [r0, #4]', 'add r0, r2', 'bx lr']
          and word(v14, 0x081296AC) == B.CM_MUTEX and lines(v14, 0x081295BC, 0x081295C2) == [(0x081295BC, 'ldr r0, [pc, #0xec]'), (0x081295BE, 'bl #0x8146c98')])
    st = lines(v14, 0x080EE0FE, 0x080EE106)
    check('v15: the picture\'s holder is at +4 and its data pointer is the holder\'s vtable +8 (the stock log prints it as '
          '"data: 0x%08x"); a picture is freed with its vtable +4 (AddExternal\'s duplicate path)',
          [t for _, t in st] == ['ldr r2, [r3]', 'mov r0, r3', 'ldr r3, [r2, #8]', 'blx r3']
          and 'data: 0x%08x' in cstr(v14, word(v14, 0x080EE1B4)) and
          [t for _, t in lines(v14, 0x0812963E, 0x08129646)] == ['ldr r3, [r4]', 'mov r0, r4', 'ldr r3, [r3, #4]', 'blx r3'])
    check('v15: the size (0x08129000) is width (+0xc) x height (+0x10) x planes (+0xa) x format bytes (+0x1c, table '
          '0x081D8750: format 1 = 3 bytes)',
          [t for _, t in lines(v14, 0x08129000, 0x08129018)][:6] == ['ldrd r2, r3, [r0, #0xc]', 'muls r2, r3, r2', 'ldrh r3, [r0, #0xa]',
                                                                    'muls r3, r2, r3', 'ldr r2, [r0, #0x1c]', 'cmp r2, #9']
          and v14[0x081D8750 - BASE + 1] == 3)
    t14, t15 = V4.branch_targets(v14), V4.branch_targets(new)
    br, ptr, mw = V4.refs_into(new, B.CAVE, B.DEAD_END)
    ext = [(s, d) for s, d in br if not B.CAVE <= s < B.DEAD_END]
    check('v15: the only way into the cave is P32\'s bl at 0x080EE150 (to its start)', ext == [(B.HOOK, B.CAVE)] and ptr == [] and mw == [],
          f'{ext} {ptr} {mw}')
    dead = V4.refs_into(v14, B.CAVE, B.DEAD_END)
    check('v15: in v14 nothing outside [0x0815B41C, 0x0815B504) refers into it (no branch, pointer word or MOVW)',
          [(s, d) for s, d in dead[0] if not B.CAVE <= s < B.DEAD_END] == [] and dead[1] == [] and dead[2] == [])
    check('v15: nothing falls into the cave: before it is v14\'s cave ending in pop {r4, pc}',
          lines(new, 0x0815B416, 0x0815B41C) == [(0x0815B416, 'bl #0x80f2404'), (0x0815B41A, 'pop {r4, pc}')])
    cl = [t for _, t in lines(new, B.CAVE, B.CAVE_CODE_END)]
    leave = sorted({t for t in cl if t.startswith(('bl ', 'blx', 'pop', 'b ', 'b.w', 'bx'))})
    allowed = {f'bl #{x:#x}' for x in (B.DONE, B.IM_ALIVE, B.SUSPEND, B.DOWNLOAD, B.IDENTIFY, B.LOCK, B.UNLOCK, B.FIND, B.SIZE, B.REDRAW)}
    allowed |= {'blx r3', 'blx r6', 'pop.w {r0, r1, r2, r3, r4, r5, r6, r7, r8, pc}', f'b #{B.LABELS["LOOP"]:#x}'}
    check('v15: the cave leaves only by bl to done, ImAlive, SuspendOnRequest, download, identify, lock, unlock, find, size, '
          'redraw; blx to a holder or picture vtable method; its own loop branch; pop {.., pc}', set(leave) <= allowed, str(leave))
    inner = [d for d in t15 if B.CAVE < d < B.CAVE_END and any(not B.CAVE <= s < B.CAVE_END for s in t15[d])]
    check('v15: no branch from outside lands inside the cave', inner == [], str([hex(x) for x in inner]))
    check('v15: the cave fits the dead block (to 0x0815B503); its literals are "live", 0x20001460, 0x200022F0',
          B.CAVE_END <= B.DEAD_END and new[B.CAVE_END - BASE - 12:B.CAVE_END - BASE] ==
          struct.pack('<III', B.LIVE_WORD, B.NET, B.CM_MUTEX) and new[B.CAVE_END - BASE:B.DEAD_END - BASE] == v14[B.CAVE_END - BASE:B.DEAD_END - BASE])

    print('3. emulation')
    try:
        import unicorn  # noqa: F401
        have = True
    except ImportError:
        have = False
    if check('v15 emulation: unicorn available', have):
        good, det = True, []
        for url in (b'neeo/c/0123456789abcdef', b'ab', b'', b'neeo/live/Live', b'neeo/live/x.liv', b'neeo/live/x.livE'):
            e14, e15 = emu_tail(v14, url), emu_tail(new, url)
            one = e14['ok'] and e15['ok'] and not e15['other'] and [(c[0], c[1][:2]) for c in e14['calls']] == [(c[0], c[1][:2]) for c in e15['calls']] == [('done', [QUEUE, e14['item']])] and e14['after'] == e15['after'] and e15['after']['sp'] == e15['sp']
            good &= one
            if not one:
                det.append(f'{url}: {e14["calls"]} | {e15["calls"]} {e15["after"]} {e15["other"]}')
        check('v15 emulated, a normal picture (a card, "ab", empty, ".../Live", ".liv", ".livE"): done(queue, item) once, as '
              'v14, nothing else; back at 0x080EE154 with sp and r4..r11 as v14', good, '; '.join(det)[:600])

        frames = [('frame', 448, 336, 0x20 + i) for i in range(6)]
        e = emu_tail(new, b'neeo/live/cam1/7.live', frames + [('none',)])
        e14 = emu_tail(v14, b'neeo/live/cam1/7.live')
        names = [c[0] for c in e['calls']]
        W = e['world']
        want = FRAME * 6 + ['im_alive', 'suspend', 'download', 'identify', 'done']
        dl = [c[1] for c in e['calls'] if c[0] == 'download']
        cp = [c[1] for c in e['calls'] if c[0] == 'h_copy']
        good = e['ok'] and not e['other'] and names == want and all(d[0] == B.NET and d[1] == e['url'] and d[2] == e['sp'] - 40 for d in dl) \
            and all(c[1] == W.store_data and c[2] == 0 and c[3] == 448 * 336 * 3 for c in cp) \
            and e['store'] == bytes([0x25]) * 16 and len(W.copied) == 6 \
            and not W.live_holders and not W.live_contents and W.locked == 0 and e['after'] == e14['after'] \
            and [c[1][:2] for c in e['calls'] if c[0] == 'done'] == [[QUEUE, e['item']]] \
            and all(c[1][0] == 0x2000ABCD for c in e['calls'] if c[0] == 'im_alive') \
            and all(c[1][:2] == [COLLECTOR, e['sp'] - 40] for c in e['calls'] if c[0] == 'identify') \
            and all(c[1][0] == B.SUSPENDER for c in e['calls'] if c[0] == 'suspend') \
            and all(c[1][0] == GX for c in e['calls'] if c[0] == 'redraw') \
            and all(c[1][0] == CM + 0x24 and c[1][1] == e['url'] for c in e['calls'] if c[0] == 'find') \
            and all(c[1][0] == B.CM_MUTEX for c in e['calls'] if c[0] in ('lock', 'unlock'))
        check('v15 emulated, a live address (".../7.live"), 6 frames of 448 x 336 then a 204: per frame ImAlive(*0x200015F4), '
              'SuspendOnRequest(0x20001574), download(0x20001460, the same address, &holder on its own stack, 40 bytes below the loop\'s), identify, the download '
              'buffer freed, lock(0x200022F0), find(cm + 0x24, the address), the stored buffer, CopyTo(new holder, it, 0, '
              '451 584), unlock, the new picture freed, redraw(gui + 4); then done(queue, item) once. The last frame\'s '
              'bytes are in the stored buffer; every holder and picture freed once; lock balanced; registers as v14',
              good, f'{names} {W.live_holders} {W.live_contents} {W.locked} {e["store"]} {e["after"]} {e14["after"]} {e["other"]}')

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
                and not W.live_contents and W.locked == 0 and e['after'] == e14['after']
            check(f'v15 emulated stop, {what}: no copy of it, the lock released, everything freed, done once, registers as v14',
                  ok, f'{names} {W.live_holders} {W.live_contents} {W.locked} {e["other"]}')

    print('4. version and pins')
    vs = B.VSLOT - BASE
    check('v15: the version slot reads "0.54.15", NUL padded; v14\'s read "0.54.14"',
          new[vs:vs + 8] == B.NEW_VERSION and v14[vs:vs + 8] == B.OLD_VERSION and B.NEW_VERSION.split(b'\0')[0] == b'0.54.15')
    js = subprocess.run(['node', '-e', "import('./src/fwpatch.js').then(m => console.log(JSON.stringify({p: m.CODE_PATCHES, "
                         "v: m.FW_VERSIONS, b: m.FW_BUILDS, s: m.STOCK})))"], cwd=ROOT, capture_output=True, text=True)
    try:
        J = json.loads(js.stdout)
    except ValueError:
        J = None
    if check('v15: src/fwpatch.js loads', J is not None, js.stderr[-300:]):
        p14, p15 = J['p'].get('v14', []), J['p'].get('v15', [])
        want = [dict(at=p['at'], old=p['old'], new=p['new']) for p in p14 if p['at'] != vs] + \
            [dict(at=x - BASE, old=stock[x - BASE:x - BASE + len(n)].hex(), new=n.hex()) for _, x, _, n in ed]
        want.sort(key=lambda p: p['at'])
        got = [dict(at=p['at'], old=p['old'], new=p['new']) for p in p15]
        check('v15: CODE_PATCHES.v15 = v14\'s pins with the P21 site carrying "0.54.15" plus P32, P33, in offset order, no overlap',
              got == want and all(x['at'] + len(x['old']) // 2 <= y['at'] for x, y in zip(got, got[1:])))
        check('v15: FW_BUILDS.v15 = \'v15\', FW_VERSIONS.v15 = \'0.54.15\' (v14 still \'0.54.14\')',
              J['b'].get('v15') == 'v15' and J['v'].get('v15') == B.VERSION and J['v'].get('v14') == '0.54.14')
        want_img = bytearray(stock[:off])
        for p in p15:
            want_img[p['at']:p['at'] + len(p['old']) // 2] = bytes.fromhex(p['new'])
        R = J['s']['romUsed']
        check('v15: stock with the v15 pins applied equals v15 from byte 4 to the ROMFS (what the gate compares)',
              bytes(want_img[4:]) == new[4:off] and J['s']['romOff'] == off)
        check('v15: stock and v15 agree after the ROMFS region (what the gate compares)', new[off + R:] == stock[off + R:])

    print('5. the rest')
    sh = lambda f: hashlib.sha256(open(os.path.join(FW, 'stock', f), 'rb').read()).hexdigest()
    check('v15: stock recovery and bootloader files unchanged (pinned sha256)', sh('recovery_release.bin') == RECOVERY_SHA and sh('bootloader_release.bin') == BOOT_SHA)
    check('v15: the folder holds only the image and its json', set(os.listdir(V15)) <= {'neeo_release.bin', 'build.json', 'verify.json'})

    badl = [x for x, ok in results if not ok]
    print(f'v15: {len(results) - len(badl)} of {len(results)} checks passed' + (f'; FAILED: {badl}' if badl else ''))
    json.dump(dict(passed=not badl, checks=results, crc=meta['crc'], sha256=hashlib.sha256(new).hexdigest()),
              open(os.path.join(V15, 'verify.json'), 'w'), indent=1)
    return not badl


if __name__ == '__main__':
    sys.exit(0 if main() else 1)
