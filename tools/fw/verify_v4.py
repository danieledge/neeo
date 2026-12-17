"""Offline verification of data/firmware/v4/neeo_release.bin (build_v4.py). Exit code 0 only if every check passes;
writes data/firmware/v4/verify.json in the form src/fwpatch.js loadPatched()/fwGate expect.

  1. v4 against v3: same length, version and ROMFS; the only differing bytes are the four v4 sites and the header cksum;
     undoing them gives v3 byte for byte; the five v3 patches are still there.
  2. every v3 check (verify_v3.py, which itself runs every v2 check) run on v4 in a scratch folder. The three v3 checks
     that compare code with v2/stock at the v3 sites only must fail on v4 by design; they are replaced by the same checks
     over the v3 + v4 sites.
  3. each v4 site disassembles (capstone) to exactly the intended instructions; the stock bytes were the expected ones.
  4. the code cave (P9) was dead in stock: no branch or call of any form into it from outside, no pointer word, no MOVW
     of an entry; in v4 the only ways in are the three hooks.
  5. the patched code, run in an emulator (unicorn) on the v4 image, does what it should: see-through colours return at
     once without touching registers the caller keeps, every other colour reaches the stock code with the stock stack;
     the dirty check returns what stock returns for every opaque case and defers (redraw request) for see-through ones.
  6. the pins in src/fwpatch.js CODE_PATCHES.v4 are the v3 pins plus the v4 sites and bytes; FW_BUILDS.v4 = 'v4'.
  7. image end <= 0x08200000; recovery and bootloader files are the stock ones and v4 holds no other file.
"""
import sys, os, json, struct, hashlib, subprocess, tempfile, shutil, io, contextlib, re, collections
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
import build_v4 as B
import v4_patches as VP

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
V4 = os.path.join(FW, 'v4')
BASE, FLASH_END, CODE_END = 0x080E0000, 0x08200000, 0x0816CE28
RECOVERY_SHA = 'd96322d458218cf88d7c234c689ed8995887c479fe8c6ad05a214e51959697f4'
BOOT_SHA = '84127e5750abbcdb48bc7e1df8d8b5b8eb7f34cdca035e55fd0263d729a30e47'
V3_BY_DESIGN = [  # verify_v3 checks that look at the v3 sites only, so v4's extra sites must fail them
    'bytes differing from v2: only inside the patch sites and the 4-byte header cksum',
    'undoing the five patches and the header gives v2 byte for byte',
    'before the ROMFS: stock except the pinned patch sites (and the header cksum)',
]
results = []


def check(name, ok, detail=''):
    results.append((name, bool(ok)))
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))


# ── 4. references into the cave ─────────────────────────────────────────────────────────────────────────────────────
def branch_targets(d):
    """{target: [from, ...]} for every Thumb B/BL/B.W/Bcc(.W)/CBZ/CBNZ decodable at any halfword of the code area."""
    t = collections.defaultdict(list)
    for a in range(BASE, CODE_END - 4, 2):
        o = a - BASE
        h1, h2 = struct.unpack_from('<HH', d, o)
        if (h1 & 0xF800) == 0xF000 and (h2 & 0x8000):
            S = (h1 >> 10) & 1; J1 = (h2 >> 13) & 1; J2 = (h2 >> 11) & 1; imm11 = h2 & 0x7FF
            if h2 & 0x1000:                                    # BL / B.W (T4)
                I1 = 1 ^ (J1 ^ S); I2 = 1 ^ (J2 ^ S)
                off = (S << 24) | (I1 << 23) | (I2 << 22) | ((h1 & 0x3FF) << 12) | (imm11 << 1)
                off -= (1 << 25) if S else 0
                t[a + 4 + off].append(a)
            elif not (h2 & 0x4000):                            # B<c>.W (T3)
                off = (S << 20) | (J2 << 19) | (J1 << 18) | ((h1 & 0x3F) << 12) | (imm11 << 1)
                off -= (1 << 21) if S else 0
                t[a + 4 + off].append(a)
        if (h1 & 0xF800) == 0xE000:                            # B (T2)
            off = (h1 & 0x7FF) << 1; off -= 0x1000 if off & 0x800 else 0
            t[a + 4 + off].append(a)
        if (h1 & 0xF000) == 0xD000 and (h1 & 0x0F00) < 0x0E00:  # B<c> (T1)
            off = (h1 & 0xFF) << 1; off -= 0x200 if off & 0x100 else 0
            t[a + 4 + off].append(a)
        if (h1 & 0xF500) == 0xB100:                            # CBZ / CBNZ
            t[a + 4 + ((((h1 >> 9) & 1) << 6) | (((h1 >> 3) & 0x1F) << 1))].append(a)
    return t


def refs_into(d, lo, hi):
    t = branch_targets(d)
    br = sorted((src, dst) for dst, srcs in t.items() if lo <= dst < hi for src in srcs if not lo <= src < hi)
    ptr = [BASE + i for i in range(0, len(d) - 3, 2) if lo <= (struct.unpack_from('<I', d, i)[0] & ~1) < hi
           and struct.unpack_from('<I', d, i)[0] & 1]
    movw = []
    for o in range(0x1000, CODE_END - BASE - 4, 2):
        h1, h2 = struct.unpack_from('<HH', d, o)
        if (h1 & 0xFBF0) == 0xF240 and not (h2 & 0x8000):
            imm = ((h1 & 0xF) << 12) | (((h1 >> 10) & 1) << 11) | (((h2 >> 12) & 7) << 8) | (h2 & 0xFF)
            if lo & 0xFFFF <= imm < (hi & 0xFFFF) + 1:
                movw.append(BASE + o)
    return br, ptr, movw


# ── 5. emulation ────────────────────────────────────────────────────────────────────────────────────────────────────
def emulate(img):
    from unicorn import Uc, UC_ARCH_ARM, UC_MODE_THUMB, UC_MODE_MCLASS, UC_HOOK_CODE
    from unicorn.arm_const import (UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3, UC_ARM_REG_R12,
                                   UC_ARM_REG_SP, UC_ARM_REG_LR, UC_ARM_REG_PC)
    R = [UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3]
    RAM, STACK_TOP, RET = 0x20000000, 0x20010000, 0x08000100          # RET: an address we stop at (never executed)
    WIDGET, MGR = 0x20004000, 0x20005000

    def machine(code):
        uc = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
        uc.mem_map(0x08000000, 0x00200000)
        uc.mem_write(BASE, code)
        uc.mem_map(RAM, 0x00020000)
        return uc

    def run(uc, entry, stops, regs, stack_words=(), limit=200):
        sp = STACK_TOP - 0x100
        uc.mem_write(sp, b''.join(struct.pack('<I', w) for w in stack_words))
        for r, v in zip(R, regs):
            uc.reg_write(r, v)
        uc.reg_write(UC_ARM_REG_R12, 0x12121212)
        uc.reg_write(UC_ARM_REG_SP, sp)
        uc.reg_write(UC_ARM_REG_LR, RET | 1)
        hit = {}
        def hook(u, addr, size, _):
            if addr in stops:
                hit['at'] = addr
                u.emu_stop()
        h = uc.hook_add(UC_HOOK_CODE, hook)
        try:
            uc.emu_start(entry | 1, RET, count=limit)
        finally:
            uc.hook_del(h)
        pc = uc.reg_read(UC_ARM_REG_PC)
        return hit.get('at', pc), sp, uc

    see = [0x00000001, 0x00FFFFFF, 0x00123456, 0x00000100]
    opaque = [0x00000000, 0x01000000, 0xFF000000, 0xFFFFFFFF, 0x88000000, 0xB0FFFFFF, 0xFF0C0D11]
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()

    # P10 / P11: entry hooks. Colour is the second stack word on entry.
    for name, entry, cont, nregs in (('P10 FillRect', VP.FILLRECT, VP.FILLRECT + 4, 12), ('P11 rounded box', VP.RBOX, VP.RBOX + 4, 9)):
        ok_see, ok_op, det = True, True, []
        for c in see + opaque:
            uc = machine(img)
            regs = [0x0A0A0A0A, 0x11, 0x22, 0x33]
            at, sp, uc = run(uc, entry, {RET, cont}, regs, [0x44, c, 0x20006000])
            r = [uc.reg_read(x) for x in R]
            if c in see:
                good = at == RET and uc.reg_read(UC_ARM_REG_SP) == sp and r == regs
                ok_see &= good
            else:
                # reached the stock code right after the push, with the stock push done: same stack as stock would have
                pushed = struct.unpack('<%dI' % nregs, uc.mem_read(sp - 4 * nregs, 4 * nregs))
                good = at == cont and uc.reg_read(UC_ARM_REG_SP) == sp - 4 * nregs and r == regs and pushed[-1] == RET | 1 \
                    and img[entry + 4 - BASE:entry + 64 - BASE] == stock[entry + 4 - BASE:entry + 64 - BASE]
                if nregs == 12:
                    good = good and list(pushed[:4]) == regs
                ok_op &= good
            if not good:
                det.append('0x%08x' % c)
        check(f'{name}: see-through colours (alpha 0, not 0) return at once, registers and stack untouched', ok_see, ' '.join(det))
        check(f'{name}: 0 and every other colour run the stock code (stock push, then stock bytes)', ok_op, ' '.join(det))

    # P12: the whole FUN_0811A27C, v4 against stock, over layer / global flag / dirty / colours
    def dirty_case(code, layer, glob, dirty, bg, abg, mgr=True):
        uc = machine(code)
        w = bytearray(0x100); w[0x14] = layer; w[0x73] = dirty
        struct.pack_into('<II', w, 0x34, bg, abg)
        uc.mem_write(WIDGET, bytes(w))
        uc.mem_write(0x20002280, bytes([glob]))
        uc.mem_write(0x20002240, struct.pack('<I', MGR if mgr else 0))
        uc.mem_write(MGR, bytes(0xA00))
        uc.reg_write(UC_ARM_REG_R1, 0xCAFE0001)
        at, sp, uc = run(uc, 0x0811A27C, {RET}, [WIDGET, 0xCAFE0001, 0xCAFE0002, 0xCAFE0003])
        return dict(at=at, r0=uc.reg_read(UC_ARM_REG_R0), r1=uc.reg_read(UC_ARM_REG_R1), ip=uc.reg_read(UC_ARM_REG_R12),
                    sp=uc.reg_read(UC_ARM_REG_SP) == sp, dirty=uc.mem_read(WIDGET + 0x73, 1)[0],
                    redraw=uc.mem_read(MGR + 0x9C8, 1)[0])
    same, defer, keep, det = True, True, True, []
    cols = see + opaque
    for layer in (0, 1):
        for glob in (0, 1):
            for dirty in (0, 1):
                for bg in cols:
                    for abg in (bg, 0, 0xFF000000, 0x00000001):
                        v, s = dirty_case(img, layer, glob, dirty, bg, abg), dirty_case(stock, layer, glob, dirty, bg, abg)
                        sees = (bg in see) or (abg in see)
                        keep &= v['at'] == RET and v['sp'] and v['r1'] == 0xCAFE0001 and v['ip'] == 0x12121212 and v['dirty'] == 0
                        if layer == 0 and glob == 0 and dirty and sees:
                            good = v['r0'] == 0 and v['redraw'] == 1
                            defer &= good
                        else:
                            good = v['r0'] == s['r0'] and v['redraw'] == 0 == s['redraw'] and v['dirty'] == s['dirty']
                            same &= good
                        if not good:
                            det.append(f'l{layer} g{glob} d{dirty} {bg:#x}/{abg:#x}')
    v = dirty_case(img, 0, 0, 1, 0x00000001, 0x00000001, mgr=False)
    nomgr = v['r0'] == 1 and v['at'] == RET
    check('P12 dirty check: same result as stock whenever no see-through colour is involved (or layer 1 / full redraw)', same, ' '.join(det[:6]))
    check('P12 dirty check: a dirty see-through widget on layer 0 returns 0 and sets Manager+0x9C8 (full redraw next frame)', defer)
    check('P12 dirty check: always clears the dirty byte, returns, keeps r1, ip and sp (stock touches only r0, r2, r3)', keep)
    check('P12 dirty check: with no Manager it draws as stock (no write through a null pointer)', nomgr)


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    v3 = open(os.path.join(FW, 'v3', 'neeo_release.bin'), 'rb').read()
    new = open(os.path.join(V4, 'neeo_release.bin'), 'rb').read()
    meta = json.load(open(os.path.join(V4, 'build.json')))
    si, ni = Image(stock), Image(new)
    a = si.rom_off
    E = B.edits()

    # ── 1. v4 against v3 ───────────────────────────────────────────────────────────────────────────────────────────
    check('v3 base is the built v3 (sha256, crc 0x3b1613b5)', hashlib.sha256(v3).hexdigest() == B.V3_SHA and cksum(v3) == B.V3_CRC)
    sys_ck = int(subprocess.run(['cksum', os.path.join(V4, 'neeo_release.bin')], capture_output=True, text=True).stdout.split()[0])
    check('file cksum: own code = cksum(1) = build.json', cksum(new) == sys_ck == int(meta['crc'], 16), f'0x{sys_ck:08x}')
    check('file cksum differs from stock, v2 and v3 (the remote sees a new image)', sys_ck not in (0x1e6eea06, 0xce2af7cf, B.V3_CRC))
    check('header: cksum of the payload and payload length', ni.header_ok(), f'0x{ni.hcrc:08x} len {ni.hlen}')
    check('version bytes 0.53.8, same as stock and v3', new[8:12] == v3[8:12] == stock[8:12] == bytes([0, 53, 8, 0]))
    check('same length as v3 and stock', len(new) == len(v3) == len(stock), str(len(new)))
    check('ROMFS and everything after it byte-identical to v3', new[a:] == v3[a:], f'{len(new) - a} bytes from file 0x{a:x}')
    sites = set()
    for _, addr, old, _n in E:
        sites |= set(range(addr - BASE, addr - BASE + len(old)))
    diff = [i for i in range(len(new)) if new[i] != v3[i]]
    check('bytes differing from v3: only inside the four v4 sites and the 4-byte header cksum',
          all(i in sites or i < 4 for i in diff) and any(i < 4 for i in diff), f'{len(diff)} bytes differ, {len(sites)} site bytes')
    back = bytearray(new)
    for _, addr, old, _n in E:
        back[addr - BASE:addr - BASE + len(old)] = old
    back[0:4] = struct.pack('<I', cksum(bytes(back[12:])))
    check('undoing the four v4 patches and the header gives v3 byte for byte', bytes(back) == v3)
    import build_v3 as B3
    v3sites = set()
    for _, addr, old, nw in B3.edits():
        v3sites |= set(range(addr - BASE, addr - BASE + len(old)))
        assert not v3sites & sites
    check('the five v3 patches are in v4 unchanged, and no v4 site overlaps a v3 site',
          all(new[addr - BASE:addr - BASE + len(nw)] == nw for _, addr, _o, nw in B3.edits()) and not (v3sites & sites))
    check('vector table (stack pointer, reset) untouched', new[12:12 + 0x1f0] == stock[12:12 + 0x1f0])
    check('fits the flash slot: image end <= 0x08200000', BASE + len(new) <= FLASH_END, f'end 0x{BASE + len(new):08x}')
    check('before the ROMFS: stock except the v3 and v4 sites (and the header cksum)',
          all(new[i] == stock[i] or i in sites or i in v3sites for i in range(4, a)))

    # ── 3. disassembly ─────────────────────────────────────────────────────────────────────────────────────────────
    for pid, addr, old, nw in E:
        o = addr - BASE
        ok, got = VP.check_intended(addr, new[o:o + len(nw)])
        check(f'{pid} @0x{addr:08x}: stock bytes as expected ({len(old)} bytes), new bytes disassemble as intended',
              stock[o:o + len(old)] == old and new[o:o + len(nw)] == nw and ok, ' ; '.join(got[:3]) + (' ...' if len(got) > 3 else ''))

    # ── 4. the cave was dead, and only the hooks lead into it now ──────────────────────────────────────────────────
    lo, hi = VP.CAVE, VP.CAVE_END
    br, ptr, movw = refs_into(stock, lo, hi)
    check('stock: nothing branches or calls into 0x0815AC78..0x0815ACE3 from outside, no pointer or MOVW to it',
          not br and not ptr and not movw, f'{len(br)} branches, {len(ptr)} pointers, {len(movw)} movw')
    prev = [i for i in VP.disasm(lo - 4, stock[lo - 4 - BASE:lo - BASE])]
    check('stock: the code before the cave cannot fall into it (ends in an unconditional branch + padding)',
          stock[lo - 4 - BASE:lo - BASE] == bytes.fromhex('1ce700bf') and [x[2] for x in prev] == ['b #0x815aab0', 'nop'])
    br4, ptr4, _ = refs_into(new, lo, hi)
    check('v4: the only ways into the cave are the three hooks (P10, P11, P12)',
          sorted(s for s, _ in br4) == sorted([VP.FILLRECT, VP.RBOX, VP.DIRTY]) and not ptr4, ' '.join('%x->%x' % x for x in br4))
    check('v4: the cave code stops before the next function (0x0815ACE4, __aeabi_dmul), which is unchanged',
          VP.CAVE + len(VP.CAVE_BYTES) <= hi and new[hi - BASE:hi - BASE + 64] == stock[hi - BASE:hi - BASE + 64])

    # ── 5. emulation ───────────────────────────────────────────────────────────────────────────────────────────────
    emulate(new)

    # ── 6. pins in src/fwpatch.js ──────────────────────────────────────────────────────────────────────────────────
    js = subprocess.run(['node', '--input-type=module', '-e',
                         "import { CODE_PATCHES, FW_BUILDS } from './src/fwpatch.js'; console.log(JSON.stringify({ p: CODE_PATCHES.v4, p3: CODE_PATCHES.v3, b: FW_BUILDS.v4 }))"],
                        cwd=ROOT, capture_output=True, text=True)
    pins = json.loads(js.stdout) if js.returncode == 0 else {'p': [], 'p3': [], 'b': None}
    want = sorted([(addr - BASE, old.hex(), nw.hex()) for _, addr, old, nw in B3.edits() + E])
    check('src/fwpatch.js CODE_PATCHES.v4 = the v3 pins plus exactly the v4 sites and bytes, in order; FW_BUILDS.v4 = v4',
          [(p['at'], p['old'], p['new']) for p in pins['p']] == want and pins['p'][:len(pins['p3'])] == pins['p3'] and pins['b'] == 'v4',
          f"{len(pins['p'])} pins")

    # ── 7. recovery / bootloader / folder ──────────────────────────────────────────────────────────────────────────
    sh = lambda f: hashlib.sha256(open(os.path.join(FW, 'stock', f), 'rb').read()).hexdigest()
    check('stock recovery and bootloader files unchanged (pinned sha256)', sh('recovery_release.bin') == RECOVERY_SHA and sh('bootloader_release.bin') == BOOT_SHA)
    check('data/firmware/v4 holds only the app image and its json (no recovery or bootloader)',
          set(os.listdir(V4)) <= {'neeo_release.bin', 'build.json', 'verify.json'})

    # ── 2. every v3 check on v4 ────────────────────────────────────────────────────────────────────────────────────
    import verify_v3 as VV3
    tmp = tempfile.mkdtemp(prefix='verify-v4-')
    try:
        shutil.copy(os.path.join(V4, 'neeo_release.bin'), os.path.join(tmp, 'neeo_release.bin'))
        m3 = json.load(open(os.path.join(FW, 'v3', 'build.json')))
        m3['crc'] = meta['crc']
        json.dump(m3, open(os.path.join(tmp, 'build.json'), 'w'))
        VV3.V3, VV3.results = tmp, []
        log = io.StringIO()
        with contextlib.redirect_stdout(log):
            try:
                VV3.main()
            except SystemExit:
                pass
        r3 = VV3.results
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    v3names = [n for n, _ in json.load(open(os.path.join(FW, 'v3', 'verify.json')))['checks']]
    others = [(n, ok) for n, ok in r3 if n not in V3_BY_DESIGN]
    check(f'all {len(v3names)} verify_v3 checks ran on v4 (same list as v3\'s verify.json)', [n for n, _ in r3] == v3names, f'{len(r3)} ran')
    check(f'the {len(others)} v3 checks that do not compare code with v2/stock at the v3 sites only all pass on v4 '
          '(this includes every verify_v2 check bar the one v3 already replaces)', all(ok for _, ok in others),
          ' '.join(n for n, ok in others if not ok) or 'all pass')
    check('the three v3 checks that look at the v3 sites only fail on v4, as they must (replaced by the v3 + v4 checks above)',
          all(dict(r3).get(n) is False for n in V3_BY_DESIGN))

    bad = [n for n, ok in results if not ok]
    print(f'\n{len(results) - len(bad)} of {len(results)} checks passed' + (f'; FAILED: {bad}' if bad else ''))
    json.dump(dict(passed=not bad, checks=results, v3_checks_on_v4=r3, crc=meta['crc'], sha256=hashlib.sha256(new).hexdigest()),
              open(os.path.join(V4, 'verify.json'), 'w'), indent=1)
    sys.exit(1 if bad else 0)


if __name__ == '__main__':
    main()
