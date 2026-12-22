"""Offline verification of data/firmware/v14/neeo_release.bin (build_v14.py). Exit code 0 only if every check passes;
writes data/firmware/v14/verify.json in the form src/fwpatch.js loadPatched()/fwGate expect.

  1. against v13 (built and verified): same length, header version bytes, ROMFS and everything after it (so every
     picture and screen at start is v13's: the memory at start is v13's); the only differing bytes are inside the four
     sites (header cksum aside); v13's bytes put back at the sites give v13 exactly.
  2. every site: stock and v13 bytes as listed; old and new bytes disassemble (capstone) to exactly the listed
     instructions; nothing branches into the rewritten block or the cave from outside but P30; the cave sits in the
     dead soft-float block after v12's cave and leaves only by the logger, the ReloadGUI action and pop {.., pc}.
  3. the memory arithmetic: the class each image takes (from the factory's own key table, read from the code), the
     pools of both SDRAM layouts, the classes the start-up holds (v13's slab reports), the room left.
  4. emulation (unicorn):
     a. Upgrade's holder set-up, v13 and v14, from garbage stacks: the same arguments, stores and registers at the bl
        DownloadBinaries; only the app holder's split byte differs (1 -> 0; its three padding bytes become 0).
     b. GenericSlotFactory (0x080FF4E0) on the class table the slab set-up builds: v13 sends the app image to the
        Generic300k allocator (a quarter, chained), v14 to the Generic1200k one (whole); recovery and bootloader to the
        same allocators in both.
     c. Upgrade's failure path, both failures ("Downloading binaries failed.", "CRC and write to flash failed."), v13
        and v14: the same log call (level, tag, colour, function, message); v14 then calls RequestGuiReload with the
        StateManager when the app state is 3, and not when it is 2; it returns to 0x080F6D46 with sp and r4..r11 as
        they were.
  5. the version slot "0.54.14"; src/fwpatch.js pins (CODE_PATCHES.v14 = v13's with the P21 site replaced plus P29,
     P30, P31); stock with the v14 pins applied equals v14 from byte 4 to the ROMFS.
  6. stock recovery and bootloader unchanged (pinned sha256); the folder holds only the image and its json.

usage: python3 tools/fw/verify_v14.py
"""
import sys, os, json, struct, hashlib, subprocess
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
import build_v14 as B
import verify_v4 as V4

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
V14 = os.path.join(FW, 'v14')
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
RAM, STACK_TOP, RET = 0x20000000, 0x20010000, 0x08000100


def machine(img):
    from unicorn import Uc, UC_ARCH_ARM, UC_MODE_THUMB, UC_MODE_MCLASS
    uc = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
    uc.mem_map(0x08000000, 0x00200000)
    uc.mem_write(BASE, img)
    uc.mem_map(RAM, 0x00020000)
    return uc


def regs(uc, names):
    from unicorn import arm_const as A
    return {n: uc.reg_read(getattr(A, 'UC_ARM_REG_' + n.upper())) for n in names}


def run(uc, entry, stop, init, stubs=None, limit=400):
    """Run from entry until stop; every stub address records (r0..r3, [sp]) and returns to lr."""
    from unicorn import UC_HOOK_CODE
    from unicorn import arm_const as A
    for n, v in init.items():
        uc.reg_write(getattr(A, 'UC_ARM_REG_' + n.upper()), v)
    calls, hit = [], {}

    def hook(u, addr, size, _):
        if addr == stop:
            hit['stop'] = True
            u.emu_stop()
        elif stubs and addr in stubs:
            r = [u.reg_read(x) for x in (A.UC_ARM_REG_R0, A.UC_ARM_REG_R1, A.UC_ARM_REG_R2, A.UC_ARM_REG_R3)]
            sp = u.reg_read(A.UC_ARM_REG_SP)
            calls.append((stubs[addr], r, struct.unpack('<I', u.mem_read(sp, 4))[0], sp))
            u.reg_write(A.UC_ARM_REG_R0, 0)
            u.reg_write(A.UC_ARM_REG_PC, u.reg_read(A.UC_ARM_REG_LR) | 1)
    h = uc.hook_add(UC_HOOK_CODE, hook)
    try:
        uc.emu_start(entry | 1, RET, count=limit)
    finally:
        uc.hook_del(h)
    return bool(hit.get('stop')), calls


def emu_flags(img, garbage):
    """Upgrade from 0x080F6D0E (movs r0, #0) to the bl DownloadBinaries: (stack 0x00..0x4F, registers)."""
    uc = machine(img)
    sp = STACK_TOP - 0x400
    uc.mem_write(sp, bytes([garbage]) * 0x100)
    init = dict(sp=sp, r4=0x20001700, r5=0x081E0B30, r6=0x20001510, r7=0x77777777, r8=sp + 0x20, r9=0x99, r10=0xAA, r11=0xBB, lr=RET | 1)
    ok, _ = run(uc, 0x080F6D0E, B.FLAGS_END, init)
    return ok, bytes(uc.mem_read(sp, 0x50)), regs(uc, ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'sp']), sp


def factory_table(img):
    """[(key, allocator)] as the slab set-up enters them (0x080FFC28..): keys and function words from its literal pool."""
    keys = [0x20, 0x2E0, 0x1010, 0x8010, word(img, 0x080FFC34), word(img, 0x080FFD80), word(img, 0x080FFD4C),
            word(img, 0x080FFD50), word(img, 0x080FFD54)]
    fns = [word(img, 0x080FFD5C + 4 * i) for i in range(9)]
    return list(zip(keys, fns))


def emu_factory(img, size, split):
    """GenericSlotFactory(size, split) on the real class table: the allocator it tail-calls, and with which flag."""
    uc = machine(img)
    table = factory_table(img)
    vec = 0x20008000
    uc.mem_write(vec, b''.join(struct.pack('<II', k, f) for k, f in table))
    uc.mem_write(0x20001BBC, struct.pack('<III', 0, vec, 8 * len(table)))
    stubs = {f & ~1: k for k, f in table}
    sp = STACK_TOP - 0x400
    ok, calls = run(uc, 0x080FF4E0, RET, dict(sp=sp, r0=size, r1=split, lr=RET | 1), stubs)
    return calls


def emu_fail(img, entry, state):
    """Upgrade's failure path from `entry` (the download failure at 0x080F6D36, the CRC failure at 0x080F6DC4) to
    0x080F6D46 with the logger and RequestGuiReload stubbed; the app state byte at 0x20001600 = state."""
    uc = machine(img)
    sp = STACK_TOP - 0x400
    uc.mem_write(sp - 0x40, b'\xCC' * 0x140)
    uc.mem_write(B.APP_STATE, bytes([state]))
    uc.mem_write(B.STATE_MGR, struct.pack('<I', 0x20009000))
    init = dict(sp=sp, r4=0x44444444, r5=0x55555555, r6=0x66666666, r7=0x77777777, r8=0x88888888, r9=0x99999999,
                r10=0xAAAAAAAA, r11=0xBBBBBBBB, lr=RET | 1)
    ok, calls = run(uc, entry, 0x080F6D46, init, {B.LOG: 'log', B.REQUEST_RELOAD: 'reload'})
    after = regs(uc, ['sp', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'r11'])
    return ok, calls, after, sp


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    v13 = open(os.path.join(FW, 'v13', 'neeo_release.bin'), 'rb').read()
    new = open(os.path.join(V14, 'neeo_release.bin'), 'rb').read()
    meta = json.load(open(os.path.join(V14, 'build.json')))
    v13v = json.load(open(os.path.join(FW, 'v13', 'verify.json')))
    print('1. against v13')
    check('v14: base is the built and verified v13 (sha256, crc 0x3887c0b3)',
          hashlib.sha256(v13).hexdigest() == B.BASE_SHA and cksum(v13) == B.BASE_CRC and v13v['passed'] and v13v['sha256'] == B.BASE_SHA)
    check('v14: sha256 and file cksum = build.json; differs from v13',
          hashlib.sha256(new).hexdigest() == meta['sha256'] and '0x%08x' % cksum(new) == meta['crc'] and new != v13)
    a, b = Image(v13), Image(new)
    off = a.rom_off
    check('v14: header: cksum of the payload and payload length', b.header_ok())
    check('v14: header version bytes 0.53.8, as every build', new[8:12] == v13[8:12] == bytes([0, 53, 8, 0]))
    check('v14: same length as v13 and stock; fits the flash slot', len(new) == len(v13) == len(stock) and BASE + len(new) <= 0x08200000)
    check('v14: the ROMFS and everything after it are v13\'s byte for byte (the pictures and screens at start)',
          b.rom_off == off and new[off:] == v13[off:])
    ed = B.edits(stock)
    sites = [(x - BASE, x - BASE + len(o)) for _, x, o, _ in ed]
    diff = [i for i in range(8, len(new)) if new[i] != v13[i]]
    check(f'v14: the {len(diff)} differing bytes (header cksum aside) are all inside the four sites',
          diff and all(any(lo <= i < hi for lo, hi in sites) for i in diff), str([hex(i) for i in diff[:6]]))
    back = bytearray(new)
    for _, x, o, _ in ed:
        back[x - BASE:x - BASE + len(o)] = o
    check('v14: v13\'s bytes put back at the sites give v13 exactly (header aside)', bytes(back[8:]) == v13[8:])

    print('2. the sites')
    try:
        B.check_table(stock, v13)
        tab = True
    except AssertionError as e:
        tab = str(e)
    check('v14: every site\'s stock and v13 bytes as listed; v13 and v14 bytes disassemble to exactly the listed instructions', tab is True, str(tab))
    check('v14: the new bytes at each site are the listed ones', all(new[x - BASE:x - BASE + len(n)] == n for _, x, _, n in ed))
    up = lines(new, 0x080F6D0E, 0x080F6D36)
    up13 = lines(v13, 0x080F6D0E, 0x080F6D36)
    check('v14 P29: before and after the block v13\'s instructions (movs r0, #0; movs r7, #1 | bl #0x80f6548; cbz r0)',
          up[:2] == up13[:2] == [(0x080F6D0E, 'movs r0, #0'), (0x080F6D10, 'movs r7, #1')]
          and up[-2:] == up13[-2:] and up[-2][1] == 'bl #0x80f6548')
    t13, t14 = V4.branch_targets(v13), V4.branch_targets(new)
    inner = [d for d in t14 if B.FLAGS < d < B.FLAGS_END] + [d for d in t13 if B.FLAGS < d < B.FLAGS_END]
    check('v14 P29: nothing branches into the middle of the rewritten block (v13 or v14)', inner == [], str([hex(x) for x in inner]))
    check('v14 P30: Upgrade\'s two failures both reach the hooked call: the download failure falls through from 0x080F6D34 '
          '(cbz r0 to success), the CRC failure branches to 0x080F6D38 (from 0x080F6DC6)',
          lines(new, 0x080F6D34, 0x080F6D48)[0][1] == 'cbz r0, #0x80f6d8a' and 0x080F6DC6 in t14.get(0x080F6D38, [])
          and lines(new, 0x080F6D42, 0x080F6D48) == [(0x080F6D42, 'bl #0x815b408'), (0x080F6D46, 'movs r4, #1')])
    dead = [V4.refs_into(x, B.CAVE, B.DEAD_END) for x in (stock, v13)]
    outside = [[(s, d) for s, d in r[0] if not B.DEAD_LO <= s < B.DEAD_END] for r in dead]
    check('v14: in stock and v13 nothing outside the dead soft-float block refers to [0x0815B408, 0x0815B504): no branch, '
          'pointer word or MOVW', all(o == [] and r[1] == [] and r[2] == [] for o, r in zip(outside, dead)), str(dead))
    br, ptr, mw = V4.refs_into(new, B.CAVE, B.DEAD_END)
    ext = [(s, d) for s, d in br if not B.DEAD_LO <= s < B.DEAD_END]
    check('v14: the only way into the cave is P30\'s bl at 0x080F6D42 (to its start)', ext == [(B.FAIL_LOG, B.CAVE)] and ptr == [] and mw == [],
          f'{ext} {ptr} {mw}')
    check('v14: nothing falls into the cave: before it is the last word of v12\'s cave (the LTDC literal 0x40016800)',
          word(new, 0x0815B404) == 0x40016800 and lines(new, 0x0815B400, 0x0815B404) == [(0x0815B400, 'b #0x815b3f6'), (0x0815B402, 'nop')])
    cl = lines(new, B.CAVE, B.CAVE_END)
    check('v14: the cave leaves only by bl logger (0x080F984C), bl ReloadGUI action (0x080F2404) and pop {r4, pc}',
          [t for _, t in cl if t.startswith(('b', 'pop'))] == ['bl #0x80f984c', 'bl #0x80f2404', 'pop {r4, pc}'])
    check('v14: the rest of the dead block (0x0815B41C..0x0815B503) is v13\'s', new[B.CAVE_END - BASE:B.DEAD_END - BASE] == v13[B.CAVE_END - BASE:B.DEAD_END - BASE])
    ra = lines(new, B.RELOAD_ACTION, B.RELOAD_ACTION + 0x14)
    check('v14: 0x080F2404 is the ReloadGUI action (the callback 0x080F3038 registers: word 0x080F3078 = 0x080F2405): '
          'state byte 0x20001600 == 3 -> b.w RequestGuiReload(*0x200015FC)',
          word(new, 0x080F3078) == B.RELOAD_ACTION | 1 and [t for _, t in ra][:7] ==
          ['ldr r3, [pc, #0x10]', 'ldrb r3, [r3]', 'cmp r3, #3', 'beq #0x80f240e', 'bx lr', 'ldr r3, [pc, #0xc]', 'ldr r0, [r3]']
          and word(new, 0x080F2418) == B.APP_STATE and word(new, 0x080F241C) == B.STATE_MGR
          and lines(new, 0x080F2412, 0x080F2416) == [(0x080F2412, 'b.w #0x80eb640')])
    msgs = [cstr(new, word(new, x)) for x in (0x080F6E48, 0x080F6E54)]
    check(f'v14: the two failure messages are {msgs}', msgs == ['Downloading binaries failed.', 'CRC and write to flash failed.'])

    print('3. the memory arithmetic')
    vs = B.VSLOT - BASE
    tbl = factory_table(new)
    check('v14: the factory\'s key table (pool strides, from the code): ' + ', '.join(f'{c} 0x{k:x}' for c, k in B.CLASSES),
          [k for k, _ in tbl] == [k for _, k in B.CLASSES] and factory_table(v13) == tbl == factory_table(stock))
    sizes = dict(app=len(new), recovery=len(open(os.path.join(FW, 'stock', 'recovery_release.bin'), 'rb').read()),
                 bootloader=len(open(os.path.join(FW, 'stock', 'bootloader_release.bin'), 'rb').read()))
    k = dict(B.CLASSES)
    for name, n in sizes.items():
        req = n + B.EXTRA
        c13, c14 = B.slot_class(req, True), B.slot_class(req, name != 'app')
        per = k[c13] - 16
        print(f'       {name:10s} {n:>9,} B + 0x13 = {req:>9,}: v13 split -> {req >> 2:>7,} -> {c13} x {-(-req // per)} '
              f'(chained) | v14 -> {"whole -> " + c14 + " x 1" if name == "app" else "as v13"}')
    app = sizes['app'] + B.EXTRA
    room = k['Generic1200k'] - 16 - app
    check(f'v14: the app image request {app:,} B fits one Generic1200k slot (1 200 000 B) with {room:,} B to spare '
          f'(an app image up to {k["Generic1200k"] - 16 - B.EXTRA:,} B); v13 asked for four Generic300k slots',
          B.slot_class(app, False) == 'Generic1200k' and room > 100_000 and B.slot_class(app, True) == 'Generic300k'
          and meta['download']['headroom'] == room)
    held = dict(Generic300k=2, Generic1200k=1)   # the slab report at every v13 start (bg-dithered.jpg 480 x 800 x 2 = 768 000 B)
    for lay, p in B.POOLS.items():
        print(f'       {lay}: Generic1200k {p["Generic1200k"]} slots, start-up holds {held["Generic1200k"]} (bg-dithered.jpg), '
              f'free {p["Generic1200k"] - held["Generic1200k"]} >= the 1 the app image needs; Generic300k {p["Generic300k"]} '
              f'slots, start-up holds {held["Generic300k"]}, every card of 139 001..300 000 B competes for the rest')
    check('v14: in both SDRAM layouts a Generic1200k slot is free once the start-up holds its one (2 - 1 or 3 - 1); only a '
          'picture over 720 000 B decoded can take one (v13\'s ROMFS: only bg-dithered.jpg)',
          all(p['Generic1200k'] - held['Generic1200k'] >= 1 for p in B.POOLS.values()))
    check('v14: the memory at start is v13\'s: same ROMFS (pictures, startup.xml), same slab set-up and pools (no byte of '
          '0x080FF8C8..0x081001D0 changed), the new code runs only inside Upgrade',
          new[off:] == v13[off:] and new[0x080FF8C8 - BASE:0x081001D0 - BASE] == v13[0x080FF8C8 - BASE:0x081001D0 - BASE])

    print('4. emulation')
    try:
        import unicorn  # noqa: F401
        have = True
    except ImportError:
        have = False
    if check('v14 emulation: unicorn available', have):
        good = True
        for g in (0x00, 0x5A, 0xFF):
            ok13, m13, r13, sp = emu_flags(v13, g)
            ok14, m14, r14, _ = emu_flags(new, g)
            d = [i for i in range(0x50) if m13[i] != m14[i]]
            good &= ok13 and ok14 and r13 == r14 and m13[0x14] == 1 and m14[0x14] == 0 and m14[0x15:0x18] == b'\0\0\0' \
                and set(d) <= {0x14, 0x15, 0x16, 0x17} and 0x14 in d and m14[0x1C] == m14[0x24] == 1 \
                and m14[0x10:0x14] == m14[0x18:0x1C] == m14[0x20:0x24] == b'\0' * 4 and struct.unpack('<I', m14[0:4])[0] == sp + 0x20 \
                and r14['r0'] == 0x20001700 and r14['r1'] == sp + 0x48 and r14['r2'] == sp + 0x10 and r14['r3'] == sp + 0x18
        check('v14 emulated (stacks of 0x00, 0x5A, 0xFF): at the bl DownloadBinaries the registers are v13\'s (r0 service, '
              'r1 manifest, r2 &app, r3 &recovery, [sp] &bootloader); every holder pointer 0; recovery and bootloader split 1; '
              'the app\'s split byte 0 (v13: 1); no other byte differs', good)
        rows, good = [], True
        for name, n in sizes.items():
            req = n + B.EXTRA
            c13 = emu_factory(v13, req, 1)
            c14 = emu_factory(new, req, 0 if name == 'app' else 1)
            want13 = B.slot_class(req, True)
            want14 = B.slot_class(req, name != 'app')
            g13 = [c for c, kk in B.CLASSES if c13 and kk == c13[0][0]]
            g14 = [c for c, kk in B.CLASSES if c14 and kk == c14[0][0]]
            rows.append(f'{name}: v13 {g13} v14 {g14}')
            good &= len(c13) == len(c14) == 1 and g13 == [want13] and g14 == [want14] and c13[0][1][0] == 1 \
                and c14[0][1][0] == (0 if name == 'app' else 1)
        check('v14 emulated GenericSlotFactory on the real class table: ' + '; '.join(rows) + ' (each allocator called once, '
              'with the split flag)', good)
        good, det = True, []
        for entry, msg in ((0x080F6D36, 'Downloading binaries failed.'), (0x080F6DC4, 'CRC and write to flash failed.')):
            for state in (3, 2):
                ok13, c13, a13, sp = emu_fail(v13, entry, state)
                ok14, c14, a14, _ = emu_fail(new, entry, state)
                logs13 = [(c[1], c[2]) for c in c13 if c[0] == 'log']
                logs14 = [(c[1], c[2]) for c in c14 if c[0] == 'log']
                rel = [c[1][0] for c in c14 if c[0] == 'reload']
                one = ok13 and ok14 and len(logs13) == len(logs14) == 1 and logs13 == logs14 \
                    and logs14[0][0][0] == 5 and cstr(new, logs14[0][0][1]) == 'ERR' and logs14[0][0][2] == 0x5B \
                    and cstr(new, logs14[0][0][3]) == 'Upgrade' and cstr(new, logs14[0][1]) == msg \
                    and rel == ([0x20009000] if state == 3 else []) and not [c for c in c13 if c[0] == 'reload'] \
                    and a14 == a13 and a14['sp'] == sp
                good &= one
                if not one:
                    det.append(f'{msg} state {state}: {c13} {c14} {a13} {a14}')
        check('v14 emulated failure paths (download, CRC) x app state (3, 2): the log call is v13\'s exactly (5, "ERR", '
              '0x5b, "Upgrade", the message); then RequestGuiReload(StateManager 0x20009000) once in state 3, never in '
              'state 2 (v13: never); back at 0x080F6D46 with sp and r5..r11 as v13 leaves them', good, '; '.join(det)[:600])

    print('5. version and pins')
    check('v14: the version slot reads "0.54.14", NUL padded; v13\'s read "0.54.13"',
          new[vs:vs + 8] == B.NEW_VERSION and v13[vs:vs + 8] == B.OLD_VERSION and B.NEW_VERSION.split(b'\0')[0] == b'0.54.14')
    js = subprocess.run(['node', '-e', "import('./src/fwpatch.js').then(m => console.log(JSON.stringify({p: m.CODE_PATCHES, "
                         "v: m.FW_VERSIONS, b: m.FW_BUILDS, s: m.STOCK})))"], cwd=ROOT, capture_output=True, text=True)
    try:
        J = json.loads(js.stdout)
    except ValueError:
        J = None
    if check('v14: src/fwpatch.js loads', J is not None, js.stderr[-300:]):
        p13, p14 = J['p'].get('v13', []), J['p'].get('v14', [])
        want = [dict(at=p['at'], old=p['old'], new=p['new']) for p in p13 if p['at'] != vs] + \
            [dict(at=x - BASE, old=stock[x - BASE:x - BASE + len(n)].hex(), new=n.hex()) for _, x, _, n in ed]
        want.sort(key=lambda p: p['at'])
        got = [dict(at=p['at'], old=p['old'], new=p['new']) for p in p14]
        check('v14: CODE_PATCHES.v14 = v13\'s pins with the P21 site carrying "0.54.14" plus P29, P30, P31, in offset '
              'order, no overlap', got == want and all(x['at'] + len(x['old']) // 2 <= y['at'] for x, y in zip(got, got[1:])))
        check('v14: FW_BUILDS.v14 = \'v14\', FW_VERSIONS.v14 = \'0.54.14\' (v13 still \'0.54.13\')',
              J['b'].get('v14') == 'v14' and J['v'].get('v14') == B.VERSION and J['v'].get('v13') == '0.54.13')
        want_img = bytearray(stock[:off])
        for p in p14:
            want_img[p['at']:p['at'] + len(p['old']) // 2] = bytes.fromhex(p['new'])
        R = J['s']['romUsed']
        check('v14: stock with the v14 pins applied equals v14 from byte 4 to the ROMFS (what the gate compares)',
              bytes(want_img[4:]) == new[4:off] and J['s']['romOff'] == off)
        check('v14: stock and v14 agree after the ROMFS region (what the gate compares)', new[off + R:] == stock[off + R:])

    print('6. the rest')
    sh = lambda f: hashlib.sha256(open(os.path.join(FW, 'stock', f), 'rb').read()).hexdigest()
    check('v14: stock recovery and bootloader files unchanged (pinned sha256)', sh('recovery_release.bin') == RECOVERY_SHA and sh('bootloader_release.bin') == BOOT_SHA)
    check('v14: the folder holds only the image and its json', set(os.listdir(V14)) <= {'neeo_release.bin', 'build.json', 'verify.json'})

    badl = [x for x, ok in results if not ok]
    print(f'v14: {len(results) - len(badl)} of {len(results)} checks passed' + (f'; FAILED: {badl}' if badl else ''))
    json.dump(dict(passed=not badl, checks=results, crc=meta['crc'], sha256=hashlib.sha256(new).hexdigest()),
              open(os.path.join(V14, 'verify.json'), 'w'), indent=1)
    return not badl


if __name__ == '__main__':
    sys.exit(0 if main() else 1)
