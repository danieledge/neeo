"""Offline verification of data/firmware/v7/neeo_release.bin (build_v7.py). Exit code 0 only if every check passes;
writes data/firmware/v7/verify.json in the form src/fwpatch.js loadPatched()/fwGate expect.

  1. against v6: same length, version and ROMFS; the only differing bytes are the two v7 sites and the header cksum;
     undoing them gives v6 byte for byte; the v3..v5 code patches are untouched and no v7 site overlaps them.
  2. each site: the stock (and v6) bytes are the expected ones, the instructions around it are the stock ones, and the
     new bytes disassemble (capstone) to exactly the intended instructions.
  3. the cave was dead in stock and v6: no branch of any form into it from outside, no pointer word, no MOVW, no
     fall-through; in v7 the only way in is P17. The code after it (shared with __aeabi_ul2f) is unchanged and still
     reached by __aeabi_ul2f only. Nothing branches into the middle of the P17 site. The literal P17 reads is the stock
     0x20000360; the flag's only users are the three stock ones.
  4. emulation (unicorn), v7 against stock, from 0x08105F48 to the stock ble's two targets, over the flag (0, 1, 2,
     0xFF) and the keepalive age (-5 .. 2^31): with the flag != 0, the same target, registers and flags as stock; with
     the flag 0, always the no-timeout path (ImAlive next), only r2/r3 differ (both dead there), in a handful of steps.
  5. the pins in src/fwpatch.js CODE_PATCHES.v7 are the v6 pins plus exactly these sites, in offset order;
     FW_BUILDS.v7 = 'v7'; before the ROMFS: stock except the pinned sites.
  6. recovery and bootloader files are the stock ones; the folder holds only the image and its json.
  7. verify_v6.py run on the v7 image (scratch copy of the folders), and through it verify_v5, v4, v3, v2: at every
     level exactly the pinned checks fail that compare the code with that level's base (EXPECTED_FAIL).

usage: python3 tools/fw/verify_v7.py
"""
import sys, os, json, struct, hashlib, subprocess, tempfile, shutil, io, contextlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
import build_v7 as B
import v7_patches as VP

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
V7 = os.path.join(FW, 'v7')
BASE, FLASH_END = 0x080E0000, 0x08200000
RECOVERY_SHA = 'd96322d458218cf88d7c234c689ed8995887c479fe8c6ad05a214e51959697f4'
BOOT_SHA = '84127e5750abbcdb48bc7e1df8d8b5b8eb7f34cdca035e55fd0263d729a30e47'
KNOWN_CRCS = {0x1e6eea06: 'stock', 0xce2af7cf: 'v2', 0x3b1613b5: 'v3', 0xb11fc2c5: 'v4', 0x8a980ea2: 'v5',
              0x0091dfd2: 'v3w', 0x401b07de: 'v6'}
FLAG_USERS = [0x081020AC, 0x081021C4, 0x081023AC]   # literal words = 0x20000369: settings handler, SetEnabled, SetState
results = []


def check(name, ok, detail=''):
    results.append((name, bool(ok)))
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))


def refs():
    """branch_targets / refs_into from verify_v4 (one implementation)."""
    import verify_v4 as V4
    return V4.branch_targets, V4.refs_into


# ── 4. emulation ────────────────────────────────────────────────────────────────────────────────────────────────────
def emulate(new, stock):
    from unicorn import Uc, UC_ARCH_ARM, UC_MODE_THUMB, UC_MODE_MCLASS, UC_HOOK_CODE
    from unicorn import arm_const as A
    REGS = [A.UC_ARM_REG_R0, A.UC_ARM_REG_R1, A.UC_ARM_REG_R2, A.UC_ARM_REG_R3, A.UC_ARM_REG_R4, A.UC_ARM_REG_R5,
            A.UC_ARM_REG_R6, A.UC_ARM_REG_R7, A.UC_ARM_REG_R8, A.UC_ARM_REG_R9, A.UC_ARM_REG_R10, A.UC_ARM_REG_R11,
            A.UC_ARM_REG_R12, A.UC_ARM_REG_SP, A.UC_ARM_REG_LR]
    RAM, SP, LAST = 0x20000000, 0x2000F000, 0x20001D8C
    STOPS = {VP.TIMEOUT, VP.NO_TIMEOUT}

    def run(code, flag, now, last, flags_in):
        uc = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
        uc.mem_map(0x08000000, 0x00200000)
        uc.mem_write(BASE, code)
        uc.mem_map(RAM, 0x00020000)
        uc.mem_write(VP.FLAG, bytes([flag]))
        uc.mem_write(LAST, struct.pack('<I', last & 0xFFFFFFFF))
        uc.mem_write(SP + 0x30, struct.pack('<I', now & 0xFFFFFFFF))
        init = [0x10101010 + 0x01010101 * i for i in range(13)]
        init[5] = LAST
        for r, v in zip(REGS, init + [SP, 0x0800F001]):
            uc.reg_write(r, v)
        uc.reg_write(A.UC_ARM_REG_APSR, flags_in)
        st = {'n': 0}

        def hook(u, addr, size, _):
            st['n'] += 1
            if addr in STOPS:
                st['at'] = addr
                u.emu_stop()
        uc.hook_add(UC_HOOK_CODE, hook)
        uc.emu_start(VP.SITE | 1, 0, count=50)
        regs = [uc.reg_read(r) for r in REGS]
        return st.get('at'), regs, uc.reg_read(A.UC_ARM_REG_APSR) & 0xF0000000, st['n'], bytes(uc.mem_read(RAM, 0x20000))

    ages = [-5, -1, 0, 1, 5, 8, 9, 10, 11, 30, 1000, 0x7FFFFFFF]
    lasts = [0, 1000, 0x7FFFFFF0]
    on_ok, off_ok, det, steps, offs = True, True, [], 0, set()
    for flags_in in (0x00000000, 0xF0000000, 0x60000000):
        for last in lasts:
            for age in ages:
                now = last + age
                for flag in (0, 1, 2, 0xFF):
                    s = run(stock, flag, now, last, flags_in)        # stock ignores the flag; same RAM image
                    n = run(new, flag, now, last, flags_in)
                    steps = max(steps, n[3] - 1)                     # instructions executed before the stop
                    if flag:
                        good = n[0] == s[0] and n[1] == s[1] and n[2] == s[2] and n[4] == s[4]
                        on_ok &= good
                    else:
                        good = n[0] == VP.NO_TIMEOUT and [x for i, x in enumerate(n[1]) if i not in (2, 3)] == \
                            [x for i, x in enumerate(s[1]) if i not in (2, 3)] and n[4] == s[4]
                        offs.add(n[0])
                        off_ok &= good
                    if not good:
                        det.append(f'flag {flag} age {age} last {last} apsr {flags_in:#x}: {n[0]} vs {s[0]}')
    timeouts = sum(1 for a in ages if a > 9)
    check('v7 emulated: flag != 0 (1, 2, 0xFF): same target (timeout path or not), same registers r0-r12/sp/lr, same N Z C V '
          'flags and same RAM as stock, for every keepalive age and starting flags', on_ok, '; '.join(det[:3]))
    check('v7 emulated: flag 0: always the no-timeout path 0x08105F6E (ImAlive next), no reset; every register but the '
          'dead r2/r3 as stock; RAM untouched', off_ok, '; '.join(det[:3]))
    check('v7 emulated: stock times out for exactly the ages > 9 s (the test is the stock one)',
          all((run(stock, 1, 1000 + a, 1000, 0)[0] == VP.TIMEOUT) == (a > 9) for a in ages), f'{timeouts} of {len(ages)} ages')
    check('v7 emulated: every path reaches a stock target within 10 instructions (the thread is never held)', steps <= 10, f'max {steps}')


def base_verifier(new, meta):
    """verify_v6.main() on the v7 image: data/firmware as a scratch copy whose v6 folder holds v7."""
    import verify_v6 as V6
    tmp = tempfile.mkdtemp(prefix='verify-v7-')
    try:
        for d in os.listdir(FW):
            if d != 'v6':
                os.symlink(os.path.join(FW, d), os.path.join(tmp, d))
        os.mkdir(os.path.join(tmp, 'v6'))
        open(os.path.join(tmp, 'v6', 'neeo_release.bin'), 'wb').write(new)
        m6 = json.load(open(os.path.join(FW, 'v6', 'build.json')))
        m6['crc'], m6['sha256'] = meta['crc'], meta['sha256']
        json.dump(m6, open(os.path.join(tmp, 'v6', 'build.json'), 'w'))
        V6.FW, V6.V6, V6.results = tmp, os.path.join(tmp, 'v6'), []
        log = io.StringIO()
        with contextlib.redirect_stdout(log):
            V6.main()
        return V6.results
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


# verify_v6 (and the chain under it) run on the v7 image: the checks that must fail, and only these. v5 to v2 are
# exactly the lists verify_v6 already pins for v6, plus at v5 the one check that compares the code with v5's own pin
# list (v7 adds two code sites). v6's four: three compare the code with v5 / v6's pins, the fourth is the roll-up of
# the verify_v5 run (one more failure there than on v6, the v5 pin check).
EXPECTED_FAIL = {
    'v6': ['v6: every byte before the ROMFS equals v5 (code, vector table, version), bar the 4-byte header cksum',
           'v6: bytes differing from v5: only the header cksum and inside the ROMFS region',
           'v6: before the ROMFS: stock except the pinned code sites (and the header cksum)',
           'v6: verify_v5 on v6: 24 of 29 pass; the 4 that fail are exactly those that compare the image or the ROMFS with its base (or count 38 icons)'],
    'v5': ['v5: ROMFS and everything after it byte-identical to v4',
           'v5: bytes differing from v4: only inside the three v5 sites and the 4-byte header cksum',
           'v5: undoing the three v5 patches and the header gives v4 byte for byte',
           'v5: before the ROMFS: stock except the pinned sites (and the header cksum)',
           'v5: the 32 verify_v4 checks that do not compare code at the v4 sites only all pass'],
}


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    v6 = open(os.path.join(FW, 'v6', 'neeo_release.bin'), 'rb').read()
    new = open(os.path.join(V7, 'neeo_release.bin'), 'rb').read()
    meta = json.load(open(os.path.join(V7, 'build.json')))
    si, bi, ni = Image(stock), Image(v6), Image(new)
    a = si.rom_off
    E = B.edits()
    print('== v7 (= v6 + ' + ' '.join(B.PATCHES) + ')')

    # ── 1. against v6 ──────────────────────────────────────────────────────────────────────────────────────────────
    v6v = json.load(open(os.path.join(FW, 'v6', 'verify.json')))
    check('v7: base is the built and verified v6 (sha256, crc 0x401b07de)', hashlib.sha256(v6).hexdigest() == B.BASE_SHA
          and cksum(v6) == B.BASE_CRC and v6v['passed'] and v6v['sha256'] == B.BASE_SHA)
    sys_ck = int(subprocess.run(['cksum', os.path.join(V7, 'neeo_release.bin')], capture_output=True, text=True).stdout.split()[0])
    check('v7: file cksum: own code = cksum(1) = build.json', cksum(new) == sys_ck == int(meta['crc'], 16), f'0x{sys_ck:08x}')
    check('v7: file cksum differs from stock, v2, v3, v4, v5, v3w and v6', sys_ck not in KNOWN_CRCS)
    check('v7: sha256 = build.json', hashlib.sha256(new).hexdigest() == meta['sha256'])
    check('v7: header: cksum of the payload and payload length', ni.header_ok(), f'0x{ni.hcrc:08x} len {ni.hlen}')
    check('v7: version bytes 0.53.8, same as stock and v6', new[8:12] == v6[8:12] == stock[8:12] == bytes([0, 53, 8, 0]))
    check('v7: same length as v6 and stock; fits the flash slot', len(new) == len(v6) == len(stock) and BASE + len(new) <= FLASH_END, str(len(new)))
    check('v7: ROMFS and everything after it byte-identical to v6', new[a:] == v6[a:])
    sites = set()
    for _, addr, old, _n in E:
        sites |= set(range(addr - BASE, addr - BASE + len(old)))
    diff = [i for i in range(len(new)) if new[i] != v6[i]]
    check('v7: bytes differing from v6: only inside the two v7 sites and the 4-byte header cksum',
          all(i in sites or i < 4 for i in diff) and any(i < 4 for i in diff), f'{len(diff)} bytes differ')
    back = bytearray(new)
    for _, addr, old, _n in E:
        back[addr - BASE:addr - BASE + len(old)] = old
    back[0:4] = struct.pack('<I', cksum(bytes(back[12:])))
    check('v7: undoing the two v7 patches and the header gives v6 byte for byte', bytes(back) == v6)
    basesites = set(i for i in range(4, a) if v6[i] != stock[i])
    check('v7: the v3, v4 and v5 code patches are in v7 unchanged and no v7 site overlaps them',
          all(new[i] == v6[i] for i in basesites) and not (basesites & sites), f'{len(basesites)} v6 code bytes')
    check('v7: vector table (stack pointer, reset) untouched', new[12:12 + 0x1f0] == stock[12:12 + 0x1f0])

    # ── 2. disassembly ─────────────────────────────────────────────────────────────────────────────────────────────
    for pid, addr, old, nw in E:
        o = addr - BASE
        ok, got = VP.check_intended(addr, new[o:o + len(nw)])
        c1, _ = VP.check_context(stock, addr)
        c2, _ = VP.check_context(new, addr)
        check(f'v7: {pid} @0x{addr:08x}: stock and v6 bytes {old.hex()} as expected, in the expected place, new bytes read as intended',
              stock[o:o + len(old)] == old == v6[o:o + len(old)] and new[o:o + len(nw)] == nw and ok and c1 and c2, ' ; '.join(got))

    # ── 3. the cave, the site, the flag ────────────────────────────────────────────────────────────────────────────
    branch_targets, refs_into = refs()
    lo, hi = VP.CAVE, VP.CAVE_END
    dead = [refs_into(x, lo, hi) for x in (stock, v6)]
    check('v7: the cave 0x0815B514..0x0815B527 (__aeabi_l2f head) was dead in stock and v6: no branch of any form from '
          'outside, no pointer word, no MOVW', all(br == [] and p == [] and m == [] for br, p, m in dead), str(dead))
    prev = VP.disasm(lo - 4, stock[lo - 4 - BASE:lo - BASE])
    check('v7: no fall-through into the cave: the stock code before it ends in "b 0x815b528; nop"',
          [g for _, _, g in prev] == ['b #0x815b528', 'nop'])
    br7, p7, m7 = refs_into(new, lo, hi)
    check('v7: the only way into the cave is P17 (b.w at 0x08105F4C to its start)', br7 == [(VP.SITE + 4, VP.CAVE)] and p7 == [] and m7 == [], str(br7))
    tail = lambda d: d[hi - BASE:hi - BASE + 0x68]
    t_s, t_n = branch_targets(stock), branch_targets(new)
    check('v7: the code after the cave (__aeabi_ul2f body from 0x0815B528) unchanged; reached from __aeabi_ul2f '
          '(0x0815B510) only, as before (stock also from l2f\'s own bpl at 0x0815B520, now gone)',
          tail(new) == tail(stock) and sorted(t_n[hi]) == [0x0815B510] and sorted(t_s[hi]) == [0x0815B510, 0x0815B520],
          f'stock {[hex(x) for x in t_s[hi]]} v7 {[hex(x) for x in t_n[hi]]}')
    import callers as C
    check('v7: __aeabi_ul2f keeps its seven stock callers; __aeabi_l2f had none',
          C.callers(0x0815B504)[0] == [('bl', x) for x in (0x081147FE, 0x08114CAA, 0x08116FFC, 0x081233D2, 0x08135498, 0x08135B12, 0x08135B9C)]
          and C.callers(VP.CAVE) == ([], []) or C.callers(VP.CAVE)[0] == [])
    sb = refs_into(stock, VP.SITE + 2, VP.BLE)
    check('v7: nothing in stock branches into the middle of the P17 site (0x08105F4A..0x08105F4F)', sb == ([], [], []), str(sb))
    check('v7: the literal P17 loads (0x08106250) is 0x20000360 in stock, v6 and v7; +9 = the flag 0x20000369',
          all(struct.unpack_from('<I', x, VP.LIT_360 - BASE)[0] == 0x20000360 for x in (stock, v6, new)))
    lits = lambda d: [BASE + i for i in range(0, a, 4) if struct.unpack_from('<I', d, i)[0] == VP.FLAG]
    check('v7: the flag 0x20000369 has its three stock users only (settings handler, SetEnabled, SetState)',
          lits(stock) == lits(new) == FLAG_USERS, ' '.join(hex(x) for x in lits(new)))
    noto = VP.disasm(VP.NO_TIMEOUT, new[VP.NO_TIMEOUT - BASE:VP.NO_TIMEOUT - BASE + 6])
    check('v7: the no-timeout path starts "ldr r0, =SWWatchdog; bl ImAlive" (r2, r3 and flags dead there)',
          [g for _, _, g in noto] == ['ldr r0, [pc, #0x2ac]', 'bl #0x80f0cec'])

    # ── 4. emulation ───────────────────────────────────────────────────────────────────────────────────────────────
    emulate(new, stock)

    # ── 5. pins ────────────────────────────────────────────────────────────────────────────────────────────────────
    js = subprocess.run(['node', '--input-type=module', '-e',
                         "import { CODE_PATCHES, FW_BUILDS } from './src/fwpatch.js'; "
                         "console.log(JSON.stringify({ p: CODE_PATCHES.v7, pb: CODE_PATCHES.v6, b: FW_BUILDS.v7 }))"],
                        cwd=ROOT, capture_output=True, text=True)
    pins = json.loads(js.stdout) if js.returncode == 0 else {'p': [], 'pb': [], 'b': None}
    want = sorted([(p['at'], p['old'], p['new']) for p in pins['pb']] + [(addr - BASE, old.hex(), nw.hex()) for _, addr, old, nw in E])
    check('v7: src/fwpatch.js CODE_PATCHES.v7 = the v6 pins plus exactly the v7 sites and bytes, in offset order; FW_BUILDS.v7 = v7',
          [(p['at'], p['old'], p['new']) for p in pins['p']] == want and pins['b'] == 'v7' and len(pins['pb']) == 12,
          f"{len(pins['p'])} pins")
    pinned = set()
    for p in pins['p']:
        pinned |= set(range(p['at'], p['at'] + len(p['old']) // 2))
    check('v7: before the ROMFS: stock except the pinned sites (and the header cksum)',
          all(new[i] == stock[i] or i in pinned for i in range(4, a)), f'{len(pinned)} pinned bytes')

    # ── 6. recovery / bootloader / folder ──────────────────────────────────────────────────────────────────────────
    sh = lambda f: hashlib.sha256(open(os.path.join(FW, 'stock', f), 'rb').read()).hexdigest()
    check('v7: stock recovery and bootloader files unchanged (pinned sha256)', sh('recovery_release.bin') == RECOVERY_SHA and sh('bootloader_release.bin') == BOOT_SHA)
    check('data/firmware/v7 holds only the app image and its json (no recovery or bootloader)',
          set(os.listdir(V7)) <= {'neeo_release.bin', 'build.json', 'verify.json'})

    # ── 7. v6's verifier (and the chain under it) on the v7 image ──────────────────────────────────────────────────
    rb6 = base_verifier(new, meta)
    import verify_v5 as V5, verify_v4 as V4, verify_v3 as V3, verify_v2 as V2
    chain = {'v6': rb6, 'v5': V5.results, 'v4': V4.results, 'v3': V3.results, 'v2': V2.results}
    names6 = [x for x, _ in v6v['checks']]
    check(f'v7: all {len(names6)} verify_v6 checks ran on v7 (same list as v6\'s verify.json), and with them verify_v5, v4, v3, v2',
          len(rb6) == len(names6) and all(x == y or x.startswith('v6: verify_v5 on v6:') and y.startswith('v6: verify_v5 on v6:')
                                          for (x, _), y in zip(rb6, names6)) and all(chain[k] for k in chain), ' '.join(f'{k}:{len(r)}' for k, r in chain.items()))
    import verify_v6 as V6
    for k, r in chain.items():
        failed = [x for x, ok in r if not ok]
        want_f = EXPECTED_FAIL.get(k, V6.EXPECTED_FAIL.get(k))
        check(f'v7: verify_{k} on v7: {len(r) - len(failed)} of {len(r)} pass; the {len(want_f)} that fail are exactly '
              'those that compare the code (or the image, ROMFS or icon count) with that level\'s base or pins',
              failed == want_f, ' | '.join(sorted(set(failed) ^ set(want_f))) or 'as expected')

    bad = [x for x, ok in results if not ok]
    print(f'v7: {len(results) - len(bad)} of {len(results)} checks passed' + (f'; FAILED: {bad}' if bad else ''))
    json.dump(dict(passed=not bad, checks=results, base_checks=rb6, chain_failed_by_design=EXPECTED_FAIL, crc=meta['crc'],
                   sha256=hashlib.sha256(new).hexdigest()),
              open(os.path.join(V7, 'verify.json'), 'w'), indent=1)
    return not bad


if __name__ == '__main__':
    sys.exit(0 if main() else 1)
