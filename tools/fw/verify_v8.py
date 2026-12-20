"""Offline verification of data/firmware/v8/neeo_release.bin (build_v8.py). Exit code 0 only if every check passes;
writes data/firmware/v8/verify.json in the form src/fwpatch.js loadPatched()/fwGate expect.

  1. against v7: same length, version and ROMFS; the only differing bytes are the three v8 sites and the header cksum;
     undoing them gives v7 byte for byte; the v3..v7 code patches are untouched and no v8 site overlaps them.
  2. each site: the stock (and v7) bytes are the expected ones, the instructions around it are the stock ones, and the
     new bytes disassemble (capstone) to exactly the intended instructions.
  3. the cave block (__aeabi_frsub/fsub/fadd/ui2f/i2f, 0x0815B374..0x0815B503) was dead in stock and v7: no branch of
     any form into it from outside, no pointer word, no MOVW, no fall-through. In v8 the only ways in are P19 (bl POLL)
     and P20 (b.w WAKE); the cave leaves only to the stock wake setter, the stock setting getter and the rest of
     ChangeScreen; its branches are all forward (no loop). Nothing branches into the middle of a site; ChangeScreen is
     still entered only through its callback-table word. The stock code the cave relies on is unchanged: the wake
     setter and its consumers (MainLoop states 4 and 5), SetState's state byte, the getter and its callers, the
     literals, the settings constructor (key 10 always exists). The getter reaches no lock, wait or delay.
  4. emulation (unicorn), v8 against stock: the re-arm path from 0x080EB742 to RequestGuiDataUpdate, and the
     ChangeScreen entry to 0x080F4AF0, over every power state 0..9 and powerSaveTimeout values (odd, even, 0, -1, big):
     only r2 (the delay) or the wake byte differ, exactly when on the dock and odd; the setting is read only on the
     dock, with the right arguments and an 8-byte aligned stack; short straight-line paths.
  5. the pins in src/fwpatch.js CODE_PATCHES.v8 are the v7 pins plus exactly these sites, in offset order;
     FW_BUILDS.v8 = 'v8'; before the ROMFS: stock except the pinned sites.
  6. recovery and bootloader files are the stock ones; the folder holds only the image and its json.
  7. verify_v7.py run on the v8 image (scratch copy of the folders), and through it verify_v6, v5, v4, v3, v2: at every
     level exactly the pinned checks fail that compare the code with that level's base or pins (EXPECTED_FAIL).

usage: python3 tools/fw/verify_v8.py
"""
import sys, os, json, struct, hashlib, subprocess, tempfile, shutil, io, contextlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
import build_v8 as B
import v8_patches as VP

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
V8 = os.path.join(FW, 'v8')
BASE, FLASH_END = 0x080E0000, 0x08200000
RECOVERY_SHA = 'd96322d458218cf88d7c234c689ed8995887c479fe8c6ad05a214e51959697f4'
BOOT_SHA = '84127e5750abbcdb48bc7e1df8d8b5b8eb7f34cdca035e55fd0263d729a30e47'
KNOWN_CRCS = {0x1e6eea06: 'stock', 0xce2af7cf: 'v2', 0x3b1613b5: 'v3', 0xb11fc2c5: 'v4', 0x8a980ea2: 'v5',
              0x0091dfd2: 'v3w', 0x401b07de: 'v6', 0xeb61216f: 'v7'}
GET_NUM_CALLERS = [0x080F0992, 0x080F09BA, 0x080F0ACE]      # stock: the idle check (twice) and the dock LCD check
REQ_WAKE_CALLERS = [0x080F7FCC]                              # stock: the keypad thread, when on the dock and idle
WAKE_READERS = [0x080F1244, 0x080F1452]                      # stock MainLoop: ldrb r3,[r4,#0x1d] in states 4 and 5
BLOCKING = {0x08146C98: 'mutex lock', 0x08146D14: 'cond wait', 0x08146D38: 'cond timed wait', 0x0813B774: 'thread delay'}
results = []


def check(name, ok, detail=''):
    results.append((name, bool(ok)))
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))


def refs():
    """branch_targets / refs_into from verify_v4 (one implementation)."""
    import verify_v4 as V4
    return V4.branch_targets, V4.refs_into


def callgraph(d, root, depth=6):
    """Functions reachable from root by BL / tail branch (linear sweep per function). Static and approximate."""
    from capstone import Cs, CS_ARCH_ARM, CS_MODE_THUMB, CS_MODE_MCLASS
    md = Cs(CS_ARCH_ARM, CS_MODE_THUMB | CS_MODE_MCLASS); md.skipdata = True
    COND = ('eq', 'ne', 'lt', 'gt', 'le', 'ge', 'hi', 'ls', 'lo', 'hs', 'mi', 'pl')

    def body(f):
        calls, far = set(), f
        for i in md.disasm(d[f - BASE:f - BASE + 0x600], f):
            t = None
            if (i.mnemonic.startswith('b') or i.mnemonic in ('cbz', 'cbnz')) and '#' in i.op_str and not i.mnemonic.startswith('bic'):
                try:
                    t = int(i.op_str.split('#')[-1], 16)
                except ValueError:
                    t = None
            if t is not None:
                if i.mnemonic == 'bl' or not f <= t < f + 0x600:
                    calls.add(t)
                else:
                    far = max(far, t)
            end = (i.mnemonic.startswith('pop') and 'pc' in i.op_str) or (i.mnemonic == 'bx' and i.op_str == 'lr') \
                or i.mnemonic in ('b', 'b.w') or (i.mnemonic.startswith('ldr') and i.op_str.startswith('pc'))
            if end and i.address >= far and not i.mnemonic.endswith(COND):
                break
        return calls
    seen, todo = {}, [(root, 0)]
    while todo:
        f, k = todo.pop()
        if f in seen or k > depth:
            continue
        seen[f] = k
        todo += [(c, k + 1) for c in body(f)]
    return seen


# ── 4. emulation ────────────────────────────────────────────────────────────────────────────────────────────────────
def emulate(new, stock):
    from unicorn import Uc, UC_ARCH_ARM, UC_MODE_THUMB, UC_MODE_MCLASS, UC_HOOK_CODE
    from unicorn import arm_const as A
    REGS = [A.UC_ARM_REG_R0, A.UC_ARM_REG_R1, A.UC_ARM_REG_R2, A.UC_ARM_REG_R3, A.UC_ARM_REG_R4, A.UC_ARM_REG_R5,
            A.UC_ARM_REG_R6, A.UC_ARM_REG_R7, A.UC_ARM_REG_R8, A.UC_ARM_REG_R9, A.UC_ARM_REG_R10, A.UC_ARM_REG_R11,
            A.UC_ARM_REG_R12, A.UC_ARM_REG_SP, A.UC_ARM_REG_LR]
    RAM, SP0 = 0x20000000, 0x2000F000                 # SP0: 8-byte aligned, as at a public interface
    WAKE_B, STATE_B = VP.PM + VP.PM_WAKE, VP.PM + VP.PM_STATE
    SM, ARGS = 0x20004000, 0x20005000

    def run(code, entry, stops, state, value, regs, stack, wake0=0):
        uc = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
        uc.mem_map(0x08000000, 0x00200000)
        uc.mem_write(BASE, code)
        uc.mem_map(RAM, 0x00020000)
        uc.mem_write(STATE_B, bytes([state]))
        uc.mem_write(WAKE_B, bytes([wake0]))
        uc.mem_write(ARGS + 8, struct.pack('<I', 0x20))          # ChangeScreen: argument count field (> 15: main path)
        uc.mem_write(SP0, b''.join(struct.pack('<I', w) for w in stack))
        for r, v in zip(REGS, regs[:13] + [SP0, regs[13]]):     # r0..r12, sp, lr
            uc.reg_write(r, v)
        st = {'n': 0, 'get': [], 'trace': []}

        def hook(u, addr, size, _):
            st['n'] += 1
            if addr in stops:
                st['at'] = addr
                u.emu_stop()
            elif addr == VP.GET_NUM:                              # the setting getter: stubbed, arguments recorded
                st['get'].append((u.reg_read(A.UC_ARM_REG_R0), u.reg_read(A.UC_ARM_REG_R1), u.reg_read(A.UC_ARM_REG_SP) % 8))
                u.reg_write(A.UC_ARM_REG_R0, value & 0xFFFFFFFF)
                for r in (A.UC_ARM_REG_R1, A.UC_ARM_REG_R2, A.UC_ARM_REG_R3, A.UC_ARM_REG_R12):
                    u.reg_write(r, 0xDEAD0000 | r)                      # caller-saved: clobbered, as a real call may
                u.reg_write(A.UC_ARM_REG_PC, u.reg_read(A.UC_ARM_REG_LR))
            elif VP.CAVE <= addr < VP.DEAD_END:
                st['trace'].append(addr)
        uc.hook_add(UC_HOOK_CODE, hook)
        uc.emu_start(entry | 1, 0, count=200)
        return dict(at=st.get('at'), regs=[uc.reg_read(r) for r in REGS], n=st['n'], get=st['get'],
                    ram=bytes(uc.mem_read(RAM, 0x20000)), sp=uc.reg_read(A.UC_ARM_REG_SP), trace=st['trace'])

    def same_ram(a, b, skip=()):
        """RAM equal outside the dead stack below the final SP (and the bytes in skip)."""
        lo = (a['sp'] - 0x200) - RAM
        x, y = bytearray(a['ram']), bytearray(b['ram'])
        x[lo:a['sp'] - RAM] = y[lo:a['sp'] - RAM] = bytes(a['sp'] - RAM - lo)
        for s in skip:
            x[s - RAM] = y[s - RAM] = 0
        return x == y

    STATES = list(range(10))
    VALUES = [30, 31, 0, 1, 2, 300, 301, 900, 0x7FFFFFFF, -1, -2]
    regs0 = [0x10101010 + 0x01010101 * i for i in range(13)] + [0x0800F001]

    # --- the re-arm: from 0x080EB742 (both stock paths go there) to RequestGuiDataUpdate ---
    saved = [0x40404040 + 0x01010101 * i for i in range(8)] + [0x0800E001]      # r4..r11, lr popped by pop.w
    stack = [0xAAAA0000, 0xAAAA0001, 0xAAAA0002] + saved                        # add sp,#0xc then pop.w
    pr = list(regs0); pr[4] = SM; pr[5] = 0                                     # r4 = state manager, r5 = 0 (queue empty)
    ok_same, ok_delay, ok_get, ok_ram, steps, det = True, True, True, True, 0, []
    for state in STATES:
        for value in VALUES:
            s = run(stock, 0x080EB742, {VP.RGDU}, state, value, pr, stack)
            n = run(new, 0x080EB742, {VP.RGDU}, state, value, pr, stack)
            dock = state in VP.STATES_DOCK
            want = VP.FAST_MS if dock and value & 1 else VP.SLOW_MS
            ok_same &= n['at'] == s['at'] == VP.RGDU and [x for i, x in enumerate(n['regs']) if i not in (2, 12)] == \
                [x for i, x in enumerate(s['regs']) if i not in (2, 12)] and (bool(n['get']) or n['regs'][12] == s['regs'][12])
            ok_delay &= s['regs'][2] == VP.SLOW_MS and n['regs'][2] == want and s['regs'][3] == n['regs'][3] == 0 \
                and n['regs'][1] == 0 and n['regs'][0] == SM
            ok_get &= n['get'] == ([(VP.SETTINGS, VP.SLEEP_TIMEOUT, 0)] if dock else []) and s['get'] == []
            ok_ram &= same_ram(n, s)
            steps = max(steps, len(n['trace']))
            if not (n['regs'][2] == want):
                det.append(f'state {state} value {value}: delay {n["regs"][2]}')
    check('v8 emulated, re-arm (0x080EB742 to RequestGuiDataUpdate): same target, and every register but r2 (r0 = state '
          'manager, r1 = 0, r3 = 0, r4..r11, sp, lr) as stock, for every power state 0..9 and setting value; r12 (scratch, '
          'not an argument of RequestGuiDataUpdate) differs only when the getter was called', ok_same)
    check(f'v8 emulated, re-arm: the delay is {VP.FAST_MS} ms exactly when the state is 2, 4 or 5 and powerSaveTimeout is '
          f'odd; otherwise the stock {VP.SLOW_MS}', ok_delay, '; '.join(det[:3]))
    check('v8 emulated, re-arm: the setting is read only on the dock (state 2, 4, 5), once, as (0x20001608, 10), with an '
          '8-byte aligned stack; off the dock it is never read', ok_get)
    check('v8 emulated, re-arm: RAM as stock (outside the dead stack below SP)', ok_ram)
    s_poll = steps

    # --- the ChangeScreen entry: from 0x080F4AEC to 0x080F4AF0 (after the two stock instructions it replaces) ---
    cr = list(regs0); cr[1] = ARGS; cr[13] = 0x0800D001                         # r1 = arguments, lr = the caller
    ok_same, ok_wake, ok_get, ok_ram, ok_keep, steps, det = True, True, True, True, True, 0, []
    for state in STATES:
        for value in VALUES:
            for wake0 in (0, 1):
                s = run(stock, VP.CS_ENTRY, {VP.CS_CONT}, state, value, cr, [], wake0)
                n = run(new, VP.CS_ENTRY, {VP.CS_CONT}, state, value, cr, [], wake0)
                dark = state in VP.STATES_DARK
                woke = n['ram'][WAKE_B - RAM]
                ok_same &= n['at'] == s['at'] == VP.CS_CONT and [x for i, x in enumerate(n['regs']) if i != 12] == \
                    [x for i, x in enumerate(s['regs']) if i != 12] and n['regs'][3] == 0x20
                ok_wake &= woke == (1 if (dark and value & 1) or wake0 else 0) and s['ram'][WAKE_B - RAM] == wake0
                ok_get &= n['get'] == ([(VP.SETTINGS, VP.SLEEP_TIMEOUT, 0)] if state in VP.STATES_DOCK else [])
                ok_ram &= same_ram(n, s, skip=[WAKE_B])
                ok_keep &= n['ram'][STATE_B - RAM] == state
                steps = max(steps, len(n['trace']))
                if woke != (1 if (dark and value & 1) or wake0 else 0):
                    det.append(f'state {state} value {value} wake0 {wake0}: wake {woke}')
    check('v8 emulated, ChangeScreen entry (to 0x080F4AF0): same registers r0..r11, sp, lr as stock (r3 = the argument '
          'count, as stock; r12 is scratch), the same 16 bytes pushed, for every power state, setting value and wake byte', ok_same)
    check('v8 emulated, ChangeScreen entry: the wake byte PowerManager+0x1D becomes 1 exactly when the state is 4 or 5 '
          'and powerSaveTimeout is odd (through the stock setter 0x080F08AC); otherwise untouched', ok_wake, '; '.join(det[:3]))
    check('v8 emulated, ChangeScreen entry: the setting is read only on the dock (state 2, 4, 5), as (0x20001608, 10), '
          '8-byte aligned; RAM otherwise as stock; the power state itself never written', ok_get and ok_ram and ok_keep)
    check('v8 emulated: both paths are short and straight (re-arm %d, ChangeScreen %d cave instructions, at most 30): '
          'no loop, no wait, the calling thread is never held' % (s_poll, steps), s_poll <= 30 and steps <= 30)


def base_verifier(new, meta):
    """verify_v7.main() on the v8 image: data/firmware as a scratch copy whose v7 folder holds v8."""
    import verify_v7 as V7
    tmp = tempfile.mkdtemp(prefix='verify-v8-')
    try:
        for d in os.listdir(FW):
            if d != 'v7':
                os.symlink(os.path.join(FW, d), os.path.join(tmp, d))
        os.mkdir(os.path.join(tmp, 'v7'))
        open(os.path.join(tmp, 'v7', 'neeo_release.bin'), 'wb').write(new)
        m7 = json.load(open(os.path.join(FW, 'v7', 'build.json')))
        m7['crc'], m7['sha256'] = meta['crc'], meta['sha256']
        json.dump(m7, open(os.path.join(tmp, 'v7', 'build.json'), 'w'))
        V7.FW, V7.V7, V7.results = tmp, os.path.join(tmp, 'v7'), []
        log = io.StringIO()
        with contextlib.redirect_stdout(log):
            V7.main()
        return V7.results
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


# verify_v7 (and the chain under it) run on the v8 image: the checks that must fail, and only these. v7's three compare
# the code with v6 or with v7's own pin list (v8 adds three code sites). v6 to v2 are exactly the lists verify_v7 already
# pins for v7 (the v6 roll-up included): v8 changes nothing they look at beyond what v7 changed.
EXPECTED_FAIL = {
    'v7': ['v7: bytes differing from v6: only inside the two v7 sites and the 4-byte header cksum',
           'v7: undoing the two v7 patches and the header gives v6 byte for byte',
           'v7: before the ROMFS: stock except the pinned sites (and the header cksum)'],
}


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    v7 = open(os.path.join(FW, 'v7', 'neeo_release.bin'), 'rb').read()
    new = open(os.path.join(V8, 'neeo_release.bin'), 'rb').read()
    meta = json.load(open(os.path.join(V8, 'build.json')))
    si, bi, ni = Image(stock), Image(v7), Image(new)
    a = si.rom_off
    E = B.edits()
    print('== v8 (= v7 + ' + ' '.join(B.PATCHES) + ')')

    # ── 1. against v7 ──────────────────────────────────────────────────────────────────────────────────────────────
    v7v = json.load(open(os.path.join(FW, 'v7', 'verify.json')))
    check('v8: base is the built and verified v7 (sha256, crc 0xeb61216f)', hashlib.sha256(v7).hexdigest() == B.BASE_SHA
          and cksum(v7) == B.BASE_CRC and v7v['passed'] and v7v['sha256'] == B.BASE_SHA)
    sys_ck = int(subprocess.run(['cksum', os.path.join(V8, 'neeo_release.bin')], capture_output=True, text=True).stdout.split()[0])
    check('v8: file cksum: own code = cksum(1) = build.json', cksum(new) == sys_ck == int(meta['crc'], 16), f'0x{sys_ck:08x}')
    check('v8: file cksum differs from stock, v2, v3, v4, v5, v3w, v6 and v7', sys_ck not in KNOWN_CRCS)
    check('v8: sha256 = build.json', hashlib.sha256(new).hexdigest() == meta['sha256'])
    check('v8: header: cksum of the payload and payload length', ni.header_ok(), f'0x{ni.hcrc:08x} len {ni.hlen}')
    check('v8: version bytes 0.53.8, same as stock and v7', new[8:12] == v7[8:12] == stock[8:12] == bytes([0, 53, 8, 0]))
    check('v8: same length as v7 and stock; fits the flash slot', len(new) == len(v7) == len(stock) and BASE + len(new) <= FLASH_END, str(len(new)))
    check('v8: ROMFS and everything after it byte-identical to v7', new[a:] == v7[a:])
    sites = set()
    for _, addr, old, _n in E:
        sites |= set(range(addr - BASE, addr - BASE + len(old)))
    diff = [i for i in range(len(new)) if new[i] != v7[i]]
    check('v8: bytes differing from v7: only inside the three v8 sites and the 4-byte header cksum',
          all(i in sites or i < 4 for i in diff) and any(i < 4 for i in diff), f'{len(diff)} bytes differ')
    back = bytearray(new)
    for _, addr, old, _n in E:
        back[addr - BASE:addr - BASE + len(old)] = old
    back[0:4] = struct.pack('<I', cksum(bytes(back[12:])))
    check('v8: undoing the three v8 patches and the header gives v7 byte for byte', bytes(back) == v7)
    basesites = set(i for i in range(4, a) if v7[i] != stock[i])
    check('v8: the v3, v4, v5 and v7 code patches are in v8 unchanged and no v8 site overlaps them',
          all(new[i] == v7[i] for i in basesites) and not (basesites & sites), f'{len(basesites)} v7 code bytes')
    check('v8: vector table (stack pointer, reset) untouched', new[12:12 + 0x1f0] == stock[12:12 + 0x1f0])

    # ── 2. disassembly ─────────────────────────────────────────────────────────────────────────────────────────────
    for pid, addr, old, nw in E:
        o = addr - BASE
        ok, got = VP.check_intended(addr, new[o:o + len(nw)])
        c1, _ = VP.check_context(stock, addr)
        c2, _ = VP.check_context(new, addr)
        check(f'v8: {pid} @0x{addr:08x}: stock and v7 bytes as expected ({len(old)} bytes), in the expected place, new bytes read as intended',
              stock[o:o + len(old)] == old == v7[o:o + len(old)] and new[o:o + len(nw)] == nw and ok and c1 and c2, ' ; '.join(got))

    # ── 3. the cave, the sites, the stock code it relies on ────────────────────────────────────────────────────────
    branch_targets, refs_into = refs()
    lo, hi = VP.CAVE, VP.DEAD_END
    dead = [refs_into(x, lo, hi) for x in (stock, v7)]
    check('v8: the block 0x0815B374..0x0815B503 (__aeabi_frsub, fsub, fadd, ui2f, i2f) was dead in stock and v7: no '
          'branch of any form from outside, no pointer word, no MOVW', all(br == [] and p == [] and m == [] for br, p, m in dead), str(dead))
    prev = VP.disasm(lo - 4, stock[lo - 4 - BASE:lo - BASE])
    check('v8: no fall-through into the cave: the stock code before it ends in "bx lr; nop" (__aeabi_d2f)',
          [g for _, _, g in prev] == ['bx lr', 'nop'])
    br8, p8, m8 = refs_into(new, lo, hi)
    check('v8: the only ways into the cave are P19 (bl POLL at 0x080EB746) and P20 (b.w WAKE at 0x080F4AEC)',
          br8 == [(VP.POLL_SITE, VP.LAB['POLL']), (VP.CS_ENTRY, VP.LAB['WAKE'])] and p8 == [] and m8 == [], str(br8))
    t8 = branch_targets(new)
    cend = VP.CAVE + len(VP.CAVE_BYTES)
    starts = set(x for x, _, _ in VP.disasm(VP.CAVE, new[VP.CAVE - BASE:VP.CAVE_CODE_END - BASE]))   # real instructions only
    inner = sorted((s, x) for x, ss in t8.items() for s in ss if s in starts)
    exits = sorted(set(x for s, x in inner if not VP.CAVE <= x < VP.CAVE_CODE_END))
    check('v8: the cave leaves only to the stock wake setter 0x080F08AC, the setting getter 0x080F8874 and the rest of '
          'ChangeScreen 0x080F4AF0; every branch inside it goes forward (no loop)',
          exits == sorted([VP.REQ_WAKE, VP.GET_NUM, VP.CS_CONT]) and all(x > s for s, x in inner if VP.CAVE <= x < VP.CAVE_CODE_END),
          ' '.join(hex(x) for x in exits))
    code = VP.disasm(VP.CAVE, new[VP.CAVE - BASE:VP.CAVE_CODE_END - BASE])
    check('v8: nothing in the cave falls into its literal words or the dead rest of the block: the last instruction '
          'is "bx lr", and the rest of the block (0x%08x..0x0815B503) is stock and still unreferenced (counting real '
          'instructions only: halfwords inside cave instructions that happen to decode as branches are not code)' % cend,
          code[-1][2] == 'bx lr' and new[cend - BASE:hi - BASE] == stock[cend - BASE:hi - BASE]
          and [r for r in refs_into(new, cend, hi)[0] if not VP.CAVE <= r[0] < cend or r[0] in starts] == []
          and refs_into(new, cend, hi)[1:] == ([], []))
    check('v8: __aeabi_ul2f / __aeabi_l2f (0x0815B504..) and v7\'s cave are v7\'s byte for byte',
          new[hi - BASE:hi - BASE + 0x80] == v7[hi - BASE:hi - BASE + 0x80])
    mid = [refs_into(x, VP.POLL_SITE + 2, VP.POLL_SITE + 4) + refs_into(x, VP.CS_ENTRY + 2, VP.CS_ENTRY + 4) for x in (stock, new)]
    check('v8: nothing branches into the middle of the P19 or P20 site (stock and v8)', all(r == ([], [], [], [], [], []) for r in mid), str(mid))
    import callers as C
    ptrs = lambda d, v: [BASE + i for i in range(0, len(d) - 3, 2) if struct.unpack_from('<I', d, i)[0] == v]
    check('v8: GUI_CALLBACK_ChangeScreen is entered only through its callback-table word 0x080F560C (no branch), in '
          'stock and v8', all(ptrs(x, VP.CS_ENTRY | 1) == [VP.CS_PTR] and VP.CS_ENTRY not in branch_targets(x) for x in (stock, new)))
    t_s = branch_targets(stock)
    check('v8: the wake setter 0x080F08AC is stock (movs r3,#1; strb r3,[r0,#0x1d]; bx lr); its callers: the keypad '
          'thread (stock) and WAKE (v8)',
          new[VP.REQ_WAKE - BASE:VP.REQ_WAKE - BASE + 6] == stock[VP.REQ_WAKE - BASE:VP.REQ_WAKE - BASE + 6]
          and sorted(t_s[VP.REQ_WAKE]) == REQ_WAKE_CALLERS and sorted(t8[VP.REQ_WAKE]) == sorted(REQ_WAKE_CALLERS + [VP.LAB['W1'] - 4]),
          f"v8 {[hex(x) for x in t8[VP.REQ_WAKE]]}")
    rd = lambda d, a_, n=2: [g for _, _, g in VP.disasm(a_, d[a_ - BASE:a_ - BASE + n])]
    check('v8: the MainLoop acts on the wake byte only in states 4 and 5 (ldrb r3,[r4,#0x1d] at 0x080F1244 and '
          '0x080F1452, after cmp r5,#4 / cmp r5,#5 at 0x080F11AE / 0x080F11B8), unchanged',
          all(rd(x, w) == ['ldrb r3, [r4, #0x1d]'] for x in (stock, new) for w in WAKE_READERS)
          and all(rd(x, 0x080F11AE, 4) == ['cmp r5, #4', 'beq #0x80f123a'] and rd(x, 0x080F11B8, 6) == ['cmp r5, #5', 'beq.w #0x80f144a']
                  for x in (stock, new)))
    check('v8: the power state byte is PowerManager+0x1E: SetState stores it (strb r4,[r5,#0x1e] at 0x080F0AA8) and '
          'the MainLoop switches on it (ldrb r5,[r4,#0x1e] at 0x080F11A0), unchanged',
          all(rd(x, 0x080F0AA8) == ['strb r4, [r5, #0x1e]'] and rd(x, 0x080F11A0) == ['ldrb r5, [r4, #0x1e]'] for x in (stock, new)))
    gsrc = new[VP.GET_NUM - BASE:VP.GET_NUM - BASE + 0x20]
    check('v8: the setting getter 0x080F8874 (strtol(settings[key], 0, 10)) is stock; its callers: the idle check '
          '(twice) and the dock LCD check (stock) and DOCK (v8)',
          gsrc == stock[VP.GET_NUM - BASE:VP.GET_NUM - BASE + 0x20] and sorted(t_s[VP.GET_NUM]) == GET_NUM_CALLERS
          and sorted(t8[VP.GET_NUM]) == sorted(GET_NUM_CALLERS + [VP.LAB['LDR_S'] + 4]),
          f"v8 {[hex(x) for x in t8[VP.GET_NUM]]}")
    check('v8: the setting getter reaches no mutex lock, condition wait or thread delay (static call graph)',
          not (set(callgraph(new, VP.GET_NUM)) & set(BLOCKING)), f'{len(callgraph(new, VP.GET_NUM))} functions')
    check('v8: key 10 always exists: the settings constructor creates keys 0..11 (loop to cmp r4,#0xc at 0x080F88BC) and '
          'sets key 10 to "300" (0x080F88C0), so the getter never inserts',
          all(rd(x, 0x080F88BC, 4) == ['cmp r4, #0xc', 'bne #0x80f88a6'] and rd(x, 0x080F88C0) == ['movs r3, #0xa'] for x in (stock, new))
          and stock[0x08168DE8 - BASE:0x08168DEC - BASE] == b'300\0')
    w = lambda d, a_: struct.unpack_from('<I', d, a_ - BASE)[0]
    check('v8: the cave\'s literals are the stock PowerManager (as at 0x080F075C) and settings (as at 0x080F09CC) objects',
          w(new, VP.LAB['LIT_PM']) == w(stock, 0x080F075C) == VP.PM and w(new, VP.LAB['LIT_SET']) == w(stock, 0x080F09CC) == VP.SETTINGS)
    check('v8: the re-arm site sits on the path where lr, r3 and the flags are dead: "movs r3,#0; add sp,#0xc; pop.w '
          '{r4-r11,lr}; b.w RequestGuiDataUpdate" follows it (stock and v8)',
          all(VP.check_context(x, VP.POLL_SITE)[0] for x in (stock, new)))

    # ── 4. emulation ───────────────────────────────────────────────────────────────────────────────────────────────
    emulate(new, stock)

    # ── 5. pins ────────────────────────────────────────────────────────────────────────────────────────────────────
    js = subprocess.run(['node', '--input-type=module', '-e',
                         "import { CODE_PATCHES, FW_BUILDS } from './src/fwpatch.js'; "
                         "console.log(JSON.stringify({ p: CODE_PATCHES.v8, pb: CODE_PATCHES.v7, b: FW_BUILDS.v8 }))"],
                        cwd=ROOT, capture_output=True, text=True)
    pins = json.loads(js.stdout) if js.returncode == 0 else {'p': [], 'pb': [], 'b': None}
    want = sorted([(p['at'], p['old'], p['new']) for p in pins['pb']] + [(addr - BASE, old.hex(), nw.hex()) for _, addr, old, nw in E])
    check('v8: src/fwpatch.js CODE_PATCHES.v8 = the v7 pins plus exactly the v8 sites and bytes, in offset order; FW_BUILDS.v8 = v8',
          [(p['at'], p['old'], p['new']) for p in pins['p']] == want and pins['b'] == 'v8' and len(pins['pb']) == 14,
          f"{len(pins['p'])} pins")
    pinned = set()
    for p in pins['p']:
        pinned |= set(range(p['at'], p['at'] + len(p['old']) // 2))
    check('v8: before the ROMFS: stock except the pinned sites (and the header cksum)',
          all(new[i] == stock[i] or i in pinned for i in range(4, a)), f'{len(pinned)} pinned bytes')

    # ── 6. recovery / bootloader / folder ──────────────────────────────────────────────────────────────────────────
    sh = lambda f: hashlib.sha256(open(os.path.join(FW, 'stock', f), 'rb').read()).hexdigest()
    check('v8: stock recovery and bootloader files unchanged (pinned sha256)', sh('recovery_release.bin') == RECOVERY_SHA and sh('bootloader_release.bin') == BOOT_SHA)
    check('data/firmware/v8 holds only the app image and its json (no recovery or bootloader)',
          set(os.listdir(V8)) <= {'neeo_release.bin', 'build.json', 'verify.json'})

    # ── 7. v7's verifier (and the chain under it) on the v8 image ──────────────────────────────────────────────────
    rb7 = base_verifier(new, meta)
    import verify_v6 as V6, verify_v5 as V5, verify_v4 as V4, verify_v3 as V3, verify_v2 as V2
    chain = {'v7': rb7, 'v6': V6.results, 'v5': V5.results, 'v4': V4.results, 'v3': V3.results, 'v2': V2.results}
    names7 = [x for x, _ in v7v['checks']]
    check(f'v8: all {len(names7)} verify_v7 checks ran on v8 (same list as v7\'s verify.json), and with them verify_v6, v5, v4, v3, v2',
          len(rb7) == len(names7) and all(x == y or x.split(':')[0] == y.split(':')[0] and 'pass' in x for (x, _), y in zip(rb7, names7))
          and all(chain[k] for k in chain), ' '.join(f'{k}:{len(r)}' for k, r in chain.items()))
    import verify_v7 as V7
    for k, r in chain.items():
        failed = [x for x, ok in r if not ok]
        want_f = EXPECTED_FAIL.get(k, V7.EXPECTED_FAIL.get(k, V6.EXPECTED_FAIL.get(k)))
        if '--show-chain' in sys.argv:
            print(f'   chain {k}: failed {failed}')
        check(f'v8: verify_{k} on v8: {len(r) - len(failed)} of {len(r)} pass; the {len(want_f or [])} that fail are exactly '
              'those that compare the code (or the image, ROMFS or icon count) with that level\'s base or pins',
              failed == want_f, ' | '.join(sorted(set(failed) ^ set(want_f or []))) or 'as expected')

    bad = [x for x, ok in results if not ok]
    print(f'v8: {len(results) - len(bad)} of {len(results)} checks passed' + (f'; FAILED: {bad}' if bad else ''))
    json.dump(dict(passed=not bad, checks=results, base_checks=rb7, chain_failed_by_design=EXPECTED_FAIL, crc=meta['crc'],
                   sha256=hashlib.sha256(new).hexdigest()),
              open(os.path.join(V8, 'verify.json'), 'w'), indent=1)
    return not bad


if __name__ == '__main__':
    sys.exit(0 if main() else 1)
