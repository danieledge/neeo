"""Offline verification of data/firmware/v18/neeo_release.bin (build_v18.py). Exit code 0 only if every check passes;
writes data/firmware/v18/verify.json.

  1. against v17: same length and header; the ROMFS and everything after the stock ROMFS end are v17's; the differing
     bytes are all inside the four sites; v17's bytes put back give v17.
  2. the sites and what the new code takes for granted: the StateManager's brightness call, SetBrightness's gate and
     scale, the room-light average being a whole number 0..8, the DOCKED entry's key 11 check, UpdateFromGuiXml's reads;
     the new code reached only from P40 and P41; v17's MOVE untouched.
  3. emulation (unicorn): UpdateFromGuiXml's reads (v18 adds dockLcdOff -> 11, dockMin -> 0x21, dockMax -> 0x22, no
     Wi-Fi name or password); BRIGHT in every power state, every backlight state, with dockMax absent, empty, not a
     number, too long, 0, over 100, dockMin absent or above dockMax, k from 0 to 8 and above; each time the level set
     (or not), SetBrightness called exactly as before when it should be, registers and sp kept, writes only in its frame.
  4. "0.54.18"; src/fwpatch.js pins (CODE_PATCHES.v18, ROM_CODE.v18 = P39 + P42); stock + pins = v18 up to the ROMFS.
  5. stock recovery and bootloader unchanged; the folder holds only the image and its json.

usage: python3 tools/fw/verify_v18.py
"""
import sys, os, json, struct, hashlib, subprocess
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
import build_v18 as B
import build_v17 as B17
import verify_v4 as V4
import verify_v17 as V17

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
V18 = os.path.join(FW, 'v18')
BASE = B.BASE
results = []
check = V17.check
V17.results = results
lines, texts, word, cstr = V17.lines, V17.texts, V17.word, V17.cstr


def reads(img):
    """UpdateFromGuiXml's appConfig reads (0x080F913A..0x080F9194), the new code included: (key, attribute, args ok)."""
    from unicorn import UC_HOOK_CODE
    from unicorn import arm_const as A
    uc = V17.machine(img)
    calls, other = [], []
    for n, v in dict(r0=0x20005000, r4=0x20005000, r5=B.MAP, sp=0x20008000).items():
        uc.reg_write(getattr(A, 'UC_ARM_REG_' + n.upper()), v)

    def hook(u, addr, size, _):
        if addr == 0x080F86A4:
            r = [u.reg_read(x) for x in (A.UC_ARM_REG_R0, A.UC_ARM_REG_R1, A.UC_ARM_REG_R2, A.UC_ARM_REG_R3)]
            calls.append((r[1], cstr(img, r[3]), r[0] == B.MAP and r[2] == 0x20005000))
            u.reg_write(A.UC_ARM_REG_PC, u.reg_read(A.UC_ARM_REG_LR) | 1)
        elif addr == 0x080F9194:
            u.emu_stop()
        elif not (0x080F913A <= addr < 0x080F9194 or B.CODE <= addr < B.CODE_CODE_END):
            other.append(hex(addr))
            u.emu_stop()
    uc.hook_add(UC_HOOK_CODE, hook)
    uc.emu_start(0x080F913A | 1, 0x08000100, count=400)
    return calls, other


# ── BRIGHT, from the StateManager's call site ───────────────────────────────────────────────────────────────────────
SP0, HEAP = 0x20008000, 0x20040000
STRVT = 0x081E0B30


def bright(img, state=5, bl=0, k=4, keys=None, cur=55):
    """Run 0x080EBA2C (add r0, sp, #8; bl BRIGHT) to 0x080EBA32 with the backlight object at sp+8 (+5 = bl), r1 = k."""
    from unicorn import UC_HOOK_CODE, UC_HOOK_MEM_WRITE
    from unicorn import arm_const as A
    uc = V17.machine(img)
    uc.mem_write(B.PM + 0x1E, bytes([state]))
    keys = {0: b'Edge', 1: b'pw', 7: b'192.0.2.10', 11: b'0', **(keys or {})}
    vec, heap = HEAP, HEAP + 0x1000
    for i, kk in enumerate(sorted(keys)):
        e = vec + 0x14 * i
        uc.mem_write(heap, keys[kk] + b'\0')
        uc.mem_write(e, bytes([kk, 0, 0, 0]) + struct.pack('<IIII', STRVT, heap, len(keys[kk]), len(keys[kk]) + 1))
        heap += 0x40
    uc.mem_write(B.MAPVEC, struct.pack('<IIII', 0x081E05E4, vec, 0x14 * len(keys), 0x14 * len(keys)))
    uc.mem_write(SP0 + 8, struct.pack('<I', 0x08165330) + bytes([77, bl, 0xEE, 0xEE]))
    init = dict(r1=k, r4=0x44444444, r5=0x55555555, r6=0x66666666, r7=0x77777777, r8=0x88888888, r9=0x99999999,
                r10=0xAAAAAAAA, r11=0xBBBBBBBB, sp=SP0)
    for n, v in init.items():
        uc.reg_write(getattr(A, 'UC_ARM_REG_' + n.upper()), v)
    calls, other, writes = [], [], []

    def hook(u, addr, size, _):
        r = lambda n: u.reg_read(getattr(A, f'UC_ARM_REG_R{n}'))
        ret = None
        if addr == B.SETBRIGHT:
            calls.append(('stock', r(0) == SP0 + 8, r(1), r(4), r(5), r(6))); ret = 0
        elif addr == B.BL_GET:
            calls.append(('get',)); ret = cur
        elif addr == B.BL_SET:
            calls.append(('set', r(0), r(1))); ret = 0
        elif addr == 0x080EBA32:
            u.emu_stop(); return
        elif not (0x080EBA2C <= addr < 0x080EBA32 or B.CODE <= addr < B.CODE_CODE_END):
            other.append(hex(addr)); u.emu_stop(); return
        if ret is not None:
            u.reg_write(A.UC_ARM_REG_R0, ret)
            u.reg_write(A.UC_ARM_REG_PC, u.reg_read(A.UC_ARM_REG_LR) | 1)

    def wr(u, access, addr, size, value, _):
        if B.CODE <= u.reg_read(A.UC_ARM_REG_PC) < B.CODE_CODE_END:
            writes.append((addr, size))
    uc.hook_add(UC_HOOK_CODE, hook)
    uc.hook_add(UC_HOOK_MEM_WRITE, wr)
    uc.emu_start(0x080EBA2C | 1, 0, count=20_000)
    after = {n: uc.reg_read(getattr(A, 'UC_ARM_REG_' + n.upper())) for n in init if n not in ('r1',)}
    kept = all(after[n] == init[n] for n in after)
    own = all(SP0 - 24 <= a and a + s <= SP0 for a, s in writes)   # BRIGHT's push and ATOI's
    obj = bytes(uc.mem_read(SP0 + 8, 8))
    return calls, kept and not other and own and obj[4:6] == bytes([77, bl]), other


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    v17 = open(os.path.join(FW, 'v17', 'neeo_release.bin'), 'rb').read()
    new = open(os.path.join(V18, 'neeo_release.bin'), 'rb').read()
    meta = json.load(open(os.path.join(V18, 'build.json')))
    v17v = json.load(open(os.path.join(FW, 'v17', 'verify.json')))
    print('1. against v17')
    check('v18: base is the built and verified v17', hashlib.sha256(v17).hexdigest() == B.BASE_SHA and cksum(v17) == B.BASE_CRC
          and v17v['passed'] and v17v['sha256'] == B.BASE_SHA)
    check('v18: sha256 and cksum = build.json; differs from v17', hashlib.sha256(new).hexdigest() == meta['sha256']
          and '0x%08x' % cksum(new) == meta['crc'] and new != v17)
    a, b = Image(v17), Image(new)
    check('v18: header cksum and length; version bytes 0.53.8; same length', b.header_ok() and new[8:12] == v17[8:12] and len(new) == len(v17))
    check('v18: the ROMFS is v17\'s (table and every file: the memory at start); everything after the stock ROMFS end too',
          new[a.rom_off:a.rom_off + a.rom_used] == v17[a.rom_off:a.rom_off + a.rom_used] and a.romfs().files() == b.romfs().files()
          and new[B.SLACK_END - BASE:] == v17[B.SLACK_END - BASE:])
    check('v18: v17\'s MOVE (P39) unchanged', new[B17.CODE - BASE:B17.CODE_END - BASE] == v17[B17.CODE - BASE:B17.CODE_END - BASE])
    ed = B.edits(stock)
    sites = [(x - BASE, x - BASE + len(o)) for _, x, o, _ in ed] + [(B.CODE - BASE, B.CODE_END - BASE)]
    diff = [i for i in range(8, len(new)) if new[i] != v17[i]]
    check(f'v18: the {len(diff)} differing bytes are all inside the four sites', diff and all(any(lo <= i < hi for lo, hi in sites) for i in diff))
    back = bytearray(new)
    for _, x, o, _ in ed:
        back[x - BASE:x - BASE + len(o)] = o
    back[B.CODE - BASE:B.CODE_END - BASE] = b'\0' * (B.CODE_END - B.CODE)
    check('v18: v17\'s bytes put back give v17', bytes(back[8:]) == v17[8:])

    nan = b.romfs().files().get('/Naneye_top_bitmap.bin.gz')
    check('v18: /rom/Naneye_top_bitmap.bin.gz is there (4411 B; without it BootStagePeripherals 0x080ED64C loops at boot)',
          nan is not None and len(nan) == 4411)
    print('2. the sites')
    try:
        B.check_table(stock, v17); tab = True
    except AssertionError as e:
        tab = str(e)
    check('v18: every site\'s stock, v17 and new bytes as listed; the new code, literals and strings read as listed', tab is True, str(tab))
    check('v18 P41: the StateManager, every 8 ticks, measures the room light (0x080F7FF8), copies the backlight state '
          '(PowerManager +0x24/+0x25) into an object at sp+8, averages (0x080F80C4) and calls SetBrightness(obj, k)',
          texts(v17, 0x080EBA0A, 0x080EBA34) == ['add r0, sp, #0x10', 'bl #0x80f7ff8', 'ldr r1, [pc, #0x88]', 'ldrb.w r2, [r6, #0x24]',
                                                'ldrb.w r3, [r6, #0x25]', 'str r1, [sp, #8]', 'add r0, sp, #0x10', 'strb.w r2, [sp, #0xc]',
                                                'strb.w r3, [sp, #0xd]', 'bl #0x80f80c4', 'mov r1, r0', 'add r0, sp, #8', 'bl #0x80f5e84', 'b #0x80eb98e']
          and word(v17, 0x080EBA9C) == 0x08165330)
    t = texts(v17, 0x080F80EA, 0x080F8116)
    check('v18: the average is a whole number: the mean of the eight samples (each 8 * (light/400)^0.2, at most 8), '
          'rounded (0x0815B2D4) and converted with vcvt.u32.f32: k = 0..8',
          t[0] == 'vmov.f32 s14, #1.250000e-01' and 'bl #0x815b2d4' in t and 'vcvt.u32.f32 s15, s15' in t, str(t))
    check('v18: SetBrightness (0x080F5E84) acts only when the object\'s +5 is 0 (normal) and sets 40 + 60 * k / 8 '
          '(vcvt with 3 fraction bits, * 60.0)', texts(v17, 0x080F5E84, 0x080F5EA2) == ['push {r4, r5, r6, lr}', 'sub sp, #0x18', 'ldrb r3, [r0, #5]',
                                                                                    'str r1, [sp, #0x14]', 'cbz r3, #0x80f5e92', 'add sp, #0x18', 'pop {r4, r5, r6, pc}',
                                                                                    'vmov s15, r1', 'vldr s14, [pc, #0x74]', 'vcvt.f32.u32 s15, s15, #3', 'vmul.f32 s15, s15, s14']
          and word(v17, 0x080F5F0C) == 0x42700000)
    check('v18: the DOCKED entry (0x080F0AC4) turns the backlight and LCD off only when config key 11 reads non-zero '
          '(strtol, 0x080F8874); 0 leaves both as they are', texts(v17, 0x080F0AC4, 0x080F0AD4) == ['push {r4, r5, r6, lr}', 'movs r1, #0xb', 'sub sp, #0x10',
                                                                                                   'mov r4, r0', 'ldr r0, [pc, #0x68]', 'bl #0x80f8874', 'cbnz r0, #0x80f0b18']
          and texts(v17, 0x080F0B18, 0x080F0B2A) == ['add.w r0, r4, #0x20', 'movs r1, #0', 'bl #0x80f5f3c', 'movs r0, #0', 'bl #0x8109d88', 'b #0x80f0ad4'],
          str(texts(v17, 0x080F0B18, 0x080F0B2A)))
    check('v18 P40: v17\'s nop.w at 0x080F9154 sits where r4 = <appConfig> and r5 = the config (the stock reads\' '
          'registers), before the guiLoc read', texts(v17, 0x080F914C, 0x080F9160)[:5] == ['ldr r3, [pc, #0xc0]', 'mov r2, r4', 'movs r1, #1', 'mov r0, r5', 'nop.w'])
    br, ptr, mw = V4.refs_into(new, B.CODE, B.CODE_END)
    code_br = sorted(x for x in br if x[1] < B.CODE_CODE_END and not (B.CODE <= x[0] < B.CODE_END))
    check('v18: the new code is reached only from P40 (READS) and P41 (BRIGHT); no pointer or MOVW into it',
          code_br == sorted([(B.BRIGHT_SITE, B.BRIGHT), (B.READ_SITE, B.READS)]) and not ptr and not mw, f'{code_br} {ptr} {mw}')
    check('v18: the strings are dockLcdOff, dockMin, dockMax', [cstr(new, B.STR_ADDR[k]) for k, _ in B.STRINGS] == ['dockLcdOff', 'dockMin', 'dockMax'])

    print('3. emulation')
    c17, o17 = reads(v17)
    c18, o18 = reads(new)
    want = [(0x20, 'wifiMove'), (11, 'dockLcdOff'), (0x21, 'dockMin'), (0x22, 'dockMax'), (3, 'guiLoc'), (4, 'guiDataLoc'), (7, 'cp6Ipv4'), (10, 'powerSaveTimeout'), (9, 'neeolink')]
    check('v18 emulated UpdateFromGuiXml: wifiMove -> 0x20, dockLcdOff -> 11, dockMin -> 0x21, dockMax -> 0x22, then '
          'guiLoc, guiDataLoc, cp6Ipv4, powerSaveTimeout, neeolink; never the Wi-Fi name or password',
          not o18 and [c[:2] for c in c18] == want and all(c[2] for c in c18) and not any(c[0] in (0, 1) for c in c18), f'{c18} {o18}')

    res = []
    for st in (0, 1, 2, 3, 4, 6):
        calls, ok, other = bright(new, state=st, k=5, keys={0x22: b'80'})
        res.append(ok and calls == [('stock', True, 5, 0x44444444, 0x55555555, 0x66666666)])
    check('v18 emulated BRIGHT, not DOCKED (states 0, 1, 2, 3, 4, 6), dockMax set: SetBrightness(obj, k) with the '
          'caller\'s r4..r6, exactly as v17', all(res))
    res = []
    for mx in (None, b'', b'abc', b'1000', b'-5', b'8 '):
        calls, ok, other = bright(new, k=3, keys={} if mx is None else {0x22: mx})
        res.append(ok and calls == [('stock', True, 3, 0x44444444, 0x55555555, 0x66666666)])
    check('v18 emulated BRIGHT, DOCKED without a usable dockMax (absent, empty, letters, four digits, a sign, a space): '
          'SetBrightness as before (the screensaver is off: stock)', all(res))
    res = []
    for bl in (1, 2):
        calls, ok, other = bright(new, bl=bl, keys={0x22: b'80'})
        res.append(ok and calls == [])
    check('v18 emulated BRIGHT, DOCKED with the backlight dimmed or off (+5 = 1, 2: the LCD-off path of key 11): nothing', all(res))
    res = []
    for k in range(10):
        calls, ok, other = bright(new, k=k, keys={0x21: b'20', 0x22: b'80'}, cur=1)
        lvl = 20 + 60 * min(k, 8) // 8
        res.append(ok and calls == [('get',), ('set', lvl, B.RAMP_MS)])
    check('v18 emulated BRIGHT, DOCKED, dockMin 20, dockMax 80, k = 0..9: the level 20 + 60 * k / 8 (k above 8 as 8) '
          'set in 250 ms', all(res))
    cases = [({0x22: b'60'}, 8, 60), ({0x22: b'60'}, 0, 0), ({0x21: b'90', 0x22: b'60'}, 0, 60), ({0x21: b'x', 0x22: b'60'}, 4, 30),
             ({0x21: b'10', 0x22: b'150'}, 8, 100), ({0x21: b'30', 0x22: b'0'}, 8, 0), ({0x21: b'45', 0x22: b'45'}, 2, 45), ({0x22: b'100'}, 8, 100)]
    res = []
    for keys, k, lvl in cases:
        calls, ok, other = bright(new, k=k, keys=keys, cur=200)
        res.append(ok and calls == [('get',), ('set', lvl, B.RAMP_MS)])
        if not res[-1]:
            print('    ', keys, k, calls, other)
    check('v18 emulated BRIGHT: dockMin absent = 0, above dockMax = dockMax, not a number = 0; dockMax over 100 = 100; '
          'dockMax 0 = dark; min = max = a fixed level', all(res))
    calls, ok, other = bright(new, k=8, keys={0x21: b'20', 0x22: b'80'}, cur=80)
    check('v18 emulated BRIGHT: the level already there: read, not set again', ok and calls == [('get',)])

    print('4. version and pins')
    vs = B.VSLOT - BASE
    check('v18: the version slot reads "0.54.18"', new[vs:vs + 8] == B.NEW_VERSION and v17[vs:vs + 8] == B.OLD_VERSION)
    js = subprocess.run(['node', '-e', "import('./src/fwpatch.js').then(m => console.log(JSON.stringify({p: m.CODE_PATCHES, r: m.ROM_CODE, "
                         "v: m.FW_VERSIONS, b: m.FW_BUILDS})))"], cwd=ROOT, capture_output=True, text=True)
    try:
        J = json.loads(js.stdout)
    except ValueError:
        J = None
    if check('v18: src/fwpatch.js loads', J is not None, js.stderr[-300:]):
        p17, p18 = J['p'].get('v17', []), J['p'].get('v18', [])
        mine = {x - BASE for _, x, _, _ in ed}
        want = [dict(at=p['at'], old=p['old'], new=p['new']) for p in p17 if p['at'] not in mine] + \
            [dict(at=x - BASE, old=stock[x - BASE:x - BASE + len(n)].hex(), new=n.hex()) for _, x, _, n in ed]
        want.sort(key=lambda p: p['at'])
        got = [dict(at=p['at'], old=p['old'], new=p['new']) for p in p18]
        check('v18: CODE_PATCHES.v18 = v17\'s pins with P40, P41 and P21\'s new bytes', got == want)
        rc = [(p['at'], p['new']) for p in (J.get('r') or {}).get('v18', [])]
        check('v18: ROM_CODE.v18 = v17\'s P39 and P42, every byte', rc == [(B17.CODE - BASE, B17.CODE_BYTES.hex()), (B.CODE - BASE, B.CODE_BYTES.hex())])
        check('v18: FW_BUILDS.v18 = \'v18\', FW_VERSIONS.v18 = \'0.54.18\'', J['b'].get('v18') == 'v18' and J['v'].get('v18') == B.VERSION)
        img = bytearray(stock[:a.rom_off])
        for p in p18:
            img[p['at']:p['at'] + len(p['old']) // 2] = bytes.fromhex(p['new'])
        check('v18: stock with the v18 pins equals v18 from byte 4 to the ROMFS', bytes(img[4:]) == new[4:a.rom_off])

    print('5. the rest')
    sh = lambda f: hashlib.sha256(open(os.path.join(FW, 'stock', f), 'rb').read()).hexdigest()
    check('v18: stock recovery and bootloader unchanged', sh('recovery_release.bin') == V17.RECOVERY_SHA and sh('bootloader_release.bin') == V17.BOOT_SHA)
    check('v18: the folder holds only the image and its json', set(os.listdir(V18)) <= {'neeo_release.bin', 'build.json', 'verify.json'})
    bad = [x for x, ok in results if not ok]
    print(f'v18: {len(results) - len(bad)} of {len(results)} checks passed' + (f'; FAILED: {bad}' if bad else ''))
    json.dump(dict(passed=not bad, checks=results, crc=meta['crc'], sha256=hashlib.sha256(new).hexdigest()),
              open(os.path.join(V18, 'verify.json'), 'w'), indent=1)
    return not bad


if __name__ == '__main__':
    sys.exit(0 if main() else 1)
