"""Offline verification of data/firmware/v11/neeo_release.bin (build_v11.py). Exit code 0 only if every check passes;
writes data/firmware/v11/verify.json in the form src/fwpatch.js loadPatched()/fwGate expect.

  1. against v10 (built and verified): same length, header version bytes (0.53.8) and ROMFS; the only differing bytes
     are inside the twelve v11 sites (header cksum aside), and putting v10's bytes back at the sites gives v10 exactly.
  2. every site: the stock and v10 bytes are the listed ones; old and new bytes disassemble (capstone) to exactly the
     listed instruction (the literal as its word, the version as its text); the whole StateManager thread function, the
     command path around P3 and the idle dim around P23 disassemble line for line as v10's except the listed lines.
  3. the tick and who counts it: the only tick count is r4 of the StateManager thread. Every instruction of the thread
     function that touches r4 is listed (set to 0, +1 per tick, the four modulo tests, the dead parity test v3's P2a
     left); r4 is never stored, moved or passed on. The calls in the loop are exactly the known per-tick and periodic
     ones. The patched literal is loaded by one instruction only and no word points at it. The three magic divisions
     stay exact for every 32-bit tick count with the doubled divisors (the bound the compiler's own constants meet).
  4. emulation (unicorn), v10 against v11: the whole loop runs with its callees stubbed and a virtual clock fed by
     the thread's own delays. Every periodic job (ambient light, logs + memory info, TR2_STATS, slab info) runs at
     exactly the same virtual times in v11 as in v10, in app state 3 and outside it, including the 19.2 h slab job;
     the per-tick callees run exactly twice as often; the delay is 200 ms (v10: 400).
  5. P3: the three polls after a command are requested at +0, +2500 and +7500 ms. P23: the dim function's only caller
     is the idle path of state 0; the wake fade-ins (docked wake, wake from STOP, a key during the dim) still pass
     150 ms and are unchanged.
  6. the version slot: "0.54.11", NUL terminated, three numbers 0..127, differs from 0.53.8 and from v10's 0.54.10; the
     code still loads it only by its start.
  7. src/fwpatch.js: FW_BUILDS.v11 = 'v11', FW_VERSIONS.v11 = '0.54.11', CODE_PATCHES.v11 = v10's pins with the P3 and
     P21 sites replaced plus exactly these sites, in offset order; stock with the v11 pins applied equals v11 before the
     ROMFS.
  8. stock recovery and bootloader unchanged (pinned sha256); the folder holds only the image and its json.

usage: python3 tools/fw/verify_v11.py
"""
import sys, os, re, json, struct, hashlib, subprocess
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
import build_v11 as B

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
V11 = os.path.join(FW, 'v11')
BASE = B.BASE
RECOVERY_SHA = 'd96322d458218cf88d7c234c689ed8995887c479fe8c6ad05a214e51959697f4'
BOOT_SHA = '84127e5750abbcdb48bc7e1df8d8b5b8eb7f34cdca035e55fd0263d729a30e47'
DELAY = 0x0813B774                       # cyg_thread_delay(ticks), 1 tick = 1 ms
# the calls of the StateManager loop (0x080EB97E..0x080EBA58), by kind
PER_TICK = {0x080F0CEC: 'SuspendOnRequest', 0x080F0C94: 'power state <= 5', 0x080EDA90: 'CommandDispatcher tick',
            0x080EB454: 'Wi-Fi / 6LoWPAN icon variables', 0x080F763C: 'firmware-update state machine',
            0x080EB688: 'guidata poll queue (HandleGuiUpdateRequest)'}
PERIODIC = {0x080F7FF8: 'als', 0x080F80C4: 'als', 0x080F5E84: 'als', 0x080EA908: 'logs', 0x08109888: 'logs',
            0x08101680: 'stats', 0x080FF604: 'slab'}
R4_USES = {0x080EB928: 'push.w {r4, r5, r6, r7, r8, sb, sl, lr}', 0x080EB986: 'movs r4, #0',
           0x080EB98A: 'lsls r3, r4, #0x1c', 0x080EB990: 'umull r2, r3, r3, r4', 0x080EB99A: 'cmp.w r4, r3, lsl #4',
           0x080EB9AA: 'umull r2, r3, r7, r4', 0x080EB9B4: 'mls r3, r2, r3, r4', 0x080EB9BC: 'umull r2, r3, r8, r4',
           0x080EB9C4: 'mls r3, r2, r3, r4', 0x080EB9D4: 'adds r4, #1', 0x080EB9E8: 'lsls r2, r4, #0x1f',
           0x080EBA06: 'lsls r3, r4, #0x1c'}
MAGIC = [  # (job, magic word literal address, its value, total shift in v10, divisor in v10)
    ('logs', 0x080EBA90, 0x88888889, 38, 120), ('stats', 0x080EBA8C, 0x1B4E81B5, 38, 600),
    ('slab', 0x080EBAAC, 0xC22E4507, 49, 172800)]
WAKE_FADES = [0x080F0B88, 0x080F103E, 0x080F10C0]     # movs r1,#0x96 before RestoreBrightness 0x080F5F60
results = []


def check(name, ok, detail=''):
    results.append([name, bool(ok)])
    print(('  ok   ' if ok else '  FAIL ') + name + (f'  [{detail}]' if detail and not ok else ''))
    return ok


def cs(detail=False):
    from capstone import Cs, CS_ARCH_ARM, CS_MODE_THUMB, CS_MODE_MCLASS
    md = Cs(CS_ARCH_ARM, CS_MODE_THUMB | CS_MODE_MCLASS)
    md.detail = detail
    return md


def lines(img, lo, hi):
    return [(i.address, f'{i.mnemonic} {i.op_str}'.strip()) for i in cs().disasm(img[lo - BASE:hi - BASE], lo)]


def bl_targets(img, lo, hi):
    out = []
    for i in cs().disasm(img[lo - BASE:hi - BASE], lo):
        if i.mnemonic == 'bl':
            out.append((i.address, int(i.op_str.lstrip('#'), 16)))
    return out


def lit_loads(img, target, code_end):
    """Every LDR (literal) in the code, 16- or 32-bit, that loads the word at `target`."""
    hits = []
    for a in range(BASE + 0x1000, code_end - 2, 2):
        o = a - BASE
        h = struct.unpack_from('<H', img, o)[0]
        if h >> 11 == 0b01001 and ((a + 4) & ~3) + (h & 0xFF) * 4 == target:
            hits.append(a)
        elif (h & 0xFF7F) == 0xF85F:                       # ldr.w rt,[pc,#+/-imm12]
            h2 = struct.unpack_from('<H', img, o + 2)[0]
            off = h2 & 0xFFF
            if ((a + 4) & ~3) + (off if h & 0x80 else -off) == target:
                hits.append(a)
    return hits


def emulate(img, horizon_ms, appstate, keep):
    """The StateManager loop from 0x080EB97E with every callee stubbed (movs r0,#1; bx lr) and cyg_thread_delay fed
    into a virtual clock. Returns ({callee: [virtual ms, ...]} for the names in `keep`, delays seen, per-tick counts)."""
    from unicorn import Uc, UC_ARCH_ARM, UC_MODE_THUMB, UC_MODE_MCLASS, UC_HOOK_CODE
    from unicorn import arm_const as A
    code = bytearray(img)
    for a in list(PER_TICK) + list(PERIODIC):
        code[a - BASE:a - BASE + 4] = bytes.fromhex('01207047')
    code[DELAY - BASE:DELAY - BASE + 2] = bytes.fromhex('7047')
    uc = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
    uc.mem_map(0x08000000, 0x00200000)
    uc.mem_write(BASE, bytes(code))
    uc.mem_map(0x20000000, 0x00020000)
    uc.mem_write(0x20001600, bytes([appstate]))           # the app state byte the loop reads (3 = connected)
    st = {'t': 0, 'ev': {}, 'delays': set(), 'tick': {}}

    def hook(u, addr, size, _):
        if addr == DELAY:
            ms = u.reg_read(A.UC_ARM_REG_R0)
            st['delays'].add(ms)
            st['t'] += ms
            if st['t'] >= horizon_ms:
                u.emu_stop()
        elif addr in PERIODIC:
            if PERIODIC[addr] in keep:
                st['ev'].setdefault(addr, []).append(st['t'])
        else:
            st['tick'][addr] = st['tick'].get(addr, 0) + 1
    for a in [DELAY] + list(PERIODIC) + list(PER_TICK):
        uc.hook_add(UC_HOOK_CODE, hook, begin=a, end=a)
    uc.reg_write(A.UC_ARM_REG_SP, 0x2000F000)
    uc.reg_write(A.UC_ARM_REG_R9, 0x20004000)               # sb: the StateManager object
    uc.reg_write(A.UC_ARM_REG_R10, 0x20006000)              # sl
    uc.emu_start(0x080EB97E | 1, 0)
    return st


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    v10 = open(os.path.join(FW, 'v10', 'neeo_release.bin'), 'rb').read()
    new = open(os.path.join(V11, 'neeo_release.bin'), 'rb').read()
    meta = json.load(open(os.path.join(V11, 'build.json')))
    v10v = json.load(open(os.path.join(FW, 'v10', 'verify.json')))
    ni, bi = Image(new), Image(v10)
    code_end = BASE + bi.rom_off
    sites = [(a, len(o)) for _, a, o, _ in B.edits()]
    in_site = lambda i: any(a - BASE <= i < a - BASE + n for a, n in sites)

    print('1. v11 against v10')
    check('v11: base is the built and verified v10', hashlib.sha256(v10).hexdigest() == B.BASE_SHA and cksum(v10) == B.BASE_CRC
          and v10v['passed'] and v10v['sha256'] == B.BASE_SHA)
    check('v11: sha256 and cksum = build.json', hashlib.sha256(new).hexdigest() == meta['sha256'] and '0x%08x' % cksum(new) == meta['crc'])
    check('v11: header cksum and length right; header version bytes 0.53.8 as v10', ni.header_ok() and new[8:12] == v10[8:12] == bytes([0, 53, 8, 0]))
    check('v11: same length as v10; fits the flash slot', len(new) == len(v10) and BASE + len(new) <= 0x08200000)
    diff = [i for i in range(12, len(new)) if new[i] != v10[i]]
    check(f'v11: only bytes inside the {len(sites)} sites differ from v10 ({len(diff)} bytes; header cksum aside)',
          diff and all(in_site(i) for i in diff) and len(diff) == meta['bytes_changed'], str([hex(i) for i in diff if not in_site(i)][:8]))
    undo = bytearray(new)
    for _, a, old, _ in B.edits():
        undo[a - BASE:a - BASE + len(old)] = old
    check('v11: v10\'s bytes put back at the sites give v10 exactly (header cksum aside)', bytes(undo[4:]) == v10[4:])
    check('v11: ROMFS and everything after the code are v10\'s', new[bi.rom_off:] == v10[bi.rom_off:])
    check('v11: no site in the header, the vector table or the ROMFS', all(0x1000 <= a - BASE and a - BASE + n <= bi.rom_off for a, n in sites))

    print('2. the sites, read back')
    ok, bad = True, []
    for pid, a, s, b, n, oi, nI, _ in B.EDITS:
        o, ln = a - BASE, len(bytes.fromhex(s))
        good = stock[o:o + ln].hex() == s and v10[o:o + ln].hex() == b and new[o:o + ln].hex() == n \
            and B.reads_as(a, bytes.fromhex(b), oi) and B.reads_as(a, bytes.fromhex(n), nI)
        ok &= good
        if not good:
            bad.append(f'{pid}@{a:#x}')
    check('v11: at every site stock and v10 hold the listed bytes, v11 the new ones; each reads (capstone) as the listed '
          'old and new instruction', ok, ' '.join(bad))
    listed = {a: (oi, nI) for _, a, _, _, _, oi, nI, _ in B.EDITS if a not in B.LITERALS}
    for name, lo, hi in [('the StateManager thread function', *B.LOOP), ('RequestToSendCommand (P3)', 0x080EDB68, 0x080EDC8A),
                         ('the idle dim 0x080F0BAC (P23)', 0x080F0BAC, 0x080F0C16)]:
        x, y = lines(v10, lo, hi), lines(new, lo, hi)
        dif = [(p, q) for p, q in zip(x, y) if p != q]
        good = len(x) == len(y) and [p[0] for p in x] == [q[0] for q in y] and dif \
            and all(p[0] in listed and listed[p[0]] == (p[1], q[1]) for p, q in dif)
        check(f'v11: {name} disassembles line for line as v10 except the listed sites ({len(dif)} lines)', good,
              str([(hex(p[0]), p[1], q[1]) for p, q in dif if p[0] not in listed][:4]))

    print('3. the tick and everything that counts it')
    md = cs(True)
    from capstone.arm import ARM_REG_R4
    r4 = {}
    for i in md.disasm(new[B.LOOP[0] - BASE:B.LOOP[1] - BASE], B.LOOP[0]):
        rr, ww = i.regs_access()
        if ARM_REG_R4 in rr or ARM_REG_R4 in ww:
            r4[i.address] = f'{i.mnemonic} {i.op_str}'.strip()
    check('v11: every instruction of the StateManager thread that touches r4 (the tick count) is one of the 12 listed: '
          'the prologue push, = 0, + 1 per tick, the four modulo tests (ALS twice), the dead parity test of v3\'s P2a',
          r4 == R4_USES, str(sorted(set(r4.items()) ^ set(R4_USES.items()))[:4]))
    stores = [a for a, t in r4.items() if (t.startswith('str') or t.startswith('mov ') or t.startswith('push')) and a != B.LOOP[0]]
    check('v11: r4 is never stored, copied or pushed inside the loop (no other code can see the tick count; the callees '
          'preserve it as AAPCS callee-saved)', not stores, str(stores))
    p2a = new[0x080EB9EA - BASE:0x080EB9EC - BASE] == b'\x00\xbf'
    check('v11: the parity test 0x080EB9E8 is dead: v3\'s P2a nop follows it (the poll queue runs every tick)', p2a)
    calls = bl_targets(new, 0x080EB97E, B.LOOP[1])
    kinds = {t for _, t in calls}
    check('v11: the loop calls exactly the 6 per-tick functions, the 7 periodic ones and cyg_thread_delay (nothing else '
          'runs on the tick)', kinds == set(PER_TICK) | set(PERIODIC) | {DELAY}, str(sorted(hex(k) for k in kinds - set(PER_TICK) - set(PERIODIC) - {DELAY})))
    check('v11: the loop\'s calls are those of v10 at the same addresses', calls == bl_targets(v10, 0x080EB97E, B.LOOP[1]))
    loads = lit_loads(new, 0x080EBA94, code_end)
    ptrs = [BASE + i for i in range(0, len(new) - 3, 2) if struct.unpack_from('<I', new, i)[0] in (0x080EBA94, 0x080EBA95)]
    check('v11: the literal 0x080EBA94 (345600) is loaded by one instruction only (0x080EB9C0, the slab test) and no '
          'word points at it', loads == [0x080EB9C0] and not ptrs, f'{[hex(x) for x in loads]} {[hex(x) for x in ptrs]}')
    magic_ok, det = True, []
    for job, lit, m, sh, dv in MAGIC:
        word = struct.unpack_from('<I', new, lit - BASE)[0]
        loaded = lit_loads(new, lit, code_end)
        e_old, e_new = m * dv - (1 << sh), m * 2 * dv - (1 << (sh + 1))
        # floor(x*m / 2^s) == floor(x / d) for every 0 <= x < 2^32 when 0 <= e = m*d - 2^s and e * (2^32 - 1) < 2^s
        good = word == m and len(loaded) == 1 and 0 <= e_old and e_old * 0xFFFFFFFF < (1 << sh) \
            and 0 <= e_new and e_new * 0xFFFFFFFF < (1 << (sh + 1))
        for x in [0, 1, dv - 1, dv, 2 * dv - 1, 2 * dv, 2 * dv + 1, 0xFFFFFFFF, 0xFFFFFFFE] + \
                 [k * 2 * dv + j for k in (1, 2, 3, 1000, 0xFFFFFFFF // (2 * dv)) for j in (-1, 0, 1)]:
            x &= 0xFFFFFFFF
            good &= (x * m) >> (sh + 1) == x // (2 * dv) and (x * m) >> sh == x // dv
        magic_ok &= good
        if not good:
            det.append(job)
    check('v11: the three magic divisions (n/120 -> n/240, n/600 -> n/1200, n/172800 -> n/345600: one more shift, the '
          'compiler\'s magic words kept, each loaded once) are exact for every 32-bit tick count', magic_ok, ' '.join(det))

    print('4. emulation: the loop of v10 and v11 against a virtual clock')
    try:
        import unicorn  # noqa: F401
        have = True
    except ImportError:
        have = False
    check('v11 emulation: unicorn available', have)
    if have:
        for appstate in (3, 0):
            a = emulate(v10, 1_000_000, appstate, {'als', 'logs', 'stats', 'slab'})
            b = emulate(new, 1_000_000, appstate, {'als', 'logs', 'stats', 'slab'})
            jobs = {f: (len(a['ev'].get(f, [])), a['ev'].get(f) == b['ev'].get(f)) for f in PERIODIC}
            expect_logs = appstate == 3
            want = {0x080F7FF8: 313, 0x080F80C4: 313, 0x080F5E84: 313, 0x080EA908: 21 if expect_logs else 0, 0x08109888: 21,
                    0x08101680: 5, 0x080FF604: 1}
            check(f'v11 emulated, app state {appstate}, 1000 s: every periodic job runs at exactly v10\'s virtual times '
                  '(ALS every 3.2 s, logs + memory info every 48 s, TR2_STATS every 240 s)',
                  all(jobs[f][1] for f in PERIODIC) and {f: jobs[f][0] for f in PERIODIC} == want, str(jobs))
            pt = all(b['tick'].get(f, 0) == 2 * a['tick'].get(f, 0) for f in PER_TICK) and a['tick'].get(0x080EB688, 0) == (2500 if appstate == 3 else 0) \
                and a['tick'].get(0x080F0CEC) == 2500
            check(f'v11 emulated, app state {appstate}: the per-tick callees run exactly twice as often (5000 vs 2500 in '
                  '1000 s); the thread delays only 200 ms (v10: 400 ms)', pt and a['delays'] == {400} and b['delays'] == {200},
                  f'{a["tick"]} {b["tick"]} {a["delays"]} {b["delays"]}')
        # control: v10 with only the tick halved (no divisor doubled) must fail the same comparison, so it tests something
        ctl = bytearray(v10)
        ctl[0x080EB9CE - BASE:0x080EB9D2 - BASE] = bytes.fromhex('4ff0c800')
        a = emulate(v10, 1_000_000, 3, {'als', 'logs', 'stats'})
        c = emulate(bytes(ctl), 1_000_000, 3, {'als', 'logs', 'stats'})
        check('v11 emulation control: v10 with only the 200 ms tick (P22 without P22a..d) runs every periodic job twice as '
              'often, and the comparison above catches it', all(len(c["ev"].get(f, [])) >= 2 * len(a["ev"].get(f, [])) - 1 for f in
                                                                (0x080F7FF8, 0x08109888, 0x08101680)) and c['ev'] != a['ev'])
        H = 2 * 172800 * 400 + 1000
        a = emulate(v10, H, 3, {'slab'})
        b = emulate(new, H, 3, {'slab'})
        sl = a['ev'].get(0x080FF604)
        check('v11 emulated, 38.4 h: logSlabInfo runs at exactly v10\'s times (0, 19.2 h, 38.4 h)',
              sl == b['ev'].get(0x080FF604) == [0, 69_120_000, 138_240_000], f'{sl} {b["ev"].get(0x080FF604)}')

    print('5. P3 and P23 in context')
    polls = []
    for addr, t in [(0x080EDC40, 0x080EDC4A), (0x080EDC50, 0x080EDC58), (0x080EDC5E, 0x080EDC66)]:
        polls.append((lines(new, addr, addr + 4)[0][1], dict(lines(new, t, t + 4)).get(t)))
    check('v11 P3: after a command the three polls are requested at +0, +2500, +7500 ms (RequestGuiDataUpdate 0x080EB554)',
          polls == [('mov.w r2, #0', 'bl #0x80eb554'), ('movw r2, #0x9c4', 'bl #0x80eb554'), ('movw r2, #0x1d4c', 'bl #0x80eb554')], str(polls))
    sys.path.insert(0, HERE)
    import callers as C
    dim_callers, dim_ptrs = C.callers(0x080F0BAC)
    fade_callers, _ = C.callers(0x080F5F20)
    check('v11 P23: the idle dim 0x080F0BAC is called only from the state-0 idle path (0x080F1054), and the dim fade '
          '0x080F5F20 only from it (0x080F0BC0): only going to sleep changes', [a for _, a in dim_callers] == [0x080F1054]
          and not dim_ptrs and [a for _, a in fade_callers] == [0x080F0BC0])
    wf = [new[a - BASE:a - BASE + 2] == v10[a - BASE:a - BASE + 2] == stock[a - BASE:a - BASE + 2] == b'\x96\x21' for a in WAKE_FADES]
    check('v11: the wake fade-ins are 150 ms already, unchanged (movs r1,#0x96 at 0x080F0B88 docked wake, 0x080F103E wake '
          'from STOP, 0x080F10C0 a key during the dim)', all(wf), str(wf))

    print('6. the version slot')
    o = B.VSLOT - BASE
    s = new[o:o + 8]
    txt = s.split(b'\0')[0].decode('ascii', 'replace')
    m = re.fullmatch(r'(\d+)\.(\d+)\.(\d+)', txt)
    check(f'v11: the slot holds "{txt}", NUL terminated, three numbers 0..127', b'\0' in s and m and all(0 <= int(x) <= 127 for x in m.groups())
          and txt == B.VERSION == meta['app_version'])
    check('v11: the version differs (as numbers) from stock 0.53.8 and from v10 0.54.10',
          m and tuple(map(int, m.groups())) not in ((0, 53, 8), (0, 54, 10)))
    words = [i for i in range(0x1000, bi.rom_off - 3, 4) if struct.unpack_from('<I', new, i)[0] == B.VSLOT]
    inside = [i for i in range(0x1000, bi.rom_off - 3, 2) if B.VSLOT < struct.unpack_from('<I', new, i)[0] < B.VSLOT + 8]
    sw = [i for i in range(0x1000, bi.rom_off - 3, 4) if struct.unpack_from('<I', stock, i)[0] == B.VSLOT]
    check(f'v11: the code loads the slot by its start ({len(words)} literal words, as stock), nothing points into its middle',
          words == sw and len(words) >= 1 and not inside)

    print('7. the pins in src/fwpatch.js')
    js = subprocess.run(['node', '-e', "import('./src/fwpatch.js').then(m => console.log(JSON.stringify({p: m.CODE_PATCHES, "
                         "v: m.FW_VERSIONS, b: m.FW_BUILDS, s: m.STOCK})))"], cwd=ROOT, capture_output=True, text=True)
    try:
        J = json.loads(js.stdout)
    except ValueError:
        J = None
    if check('v11: src/fwpatch.js loads', J is not None, js.stderr[-300:]):
        p10, p11 = J['p'].get('v10', []), J['p'].get('v11', [])
        want = sorted([p for p in p10 if p['at'] not in (0x0DC40, 0x853D4)] +
                      [dict(at=a - BASE, old=s, new=n) for _, a, s, _, n, *_ in B.EDITS], key=lambda p: p['at'])
        got = [dict(at=p['at'], old=p['old'], new=p['new']) for p in p11]
        want = [dict(at=p['at'], old=p['old'], new=p['new']) for p in want]
        check('v11: CODE_PATCHES.v11 = v10\'s pins without its P3 and P21 bytes, plus exactly the v11 sites (stock old '
              'bytes, v11 new bytes), in offset order, no overlap', got == want and all(x['at'] + len(x['old']) // 2 <= y['at'] for x, y in zip(got, got[1:])))
        check('v11: FW_BUILDS.v11 = \'v11\', FW_VERSIONS.v11 = \'0.54.11\' (v10 still \'0.54.10\')',
              J['b'].get('v11') == 'v11' and J['v'].get('v11') == B.VERSION and J['v'].get('v10') == '0.54.10')
        want_img = bytearray(stock[:bi.rom_off])
        for p in p11:
            want_img[p['at']:p['at'] + len(p['old']) // 2] = bytes.fromhex(p['new'])
        check('v11: stock with the v11 pins applied equals v11 from byte 4 to the ROMFS (what the gate compares)',
              bytes(want_img[4:]) == new[4:bi.rom_off] and J['s']['romOff'] == bi.rom_off)

    print('8. the rest')
    sh = lambda f: hashlib.sha256(open(os.path.join(FW, 'stock', f), 'rb').read()).hexdigest()
    check('v11: stock recovery and bootloader files unchanged (pinned sha256)', sh('recovery_release.bin') == RECOVERY_SHA and sh('bootloader_release.bin') == BOOT_SHA)
    check('v11: the folder holds only the image and its json', set(os.listdir(V11)) <= {'neeo_release.bin', 'build.json', 'verify.json'})

    bad = [x for x, ok in results if not ok]
    print(f'v11: {len(results) - len(bad)} of {len(results)} checks passed' + (f'; FAILED: {bad}' if bad else ''))
    json.dump(dict(passed=not bad, checks=results, crc=meta['crc'], sha256=hashlib.sha256(new).hexdigest()),
              open(os.path.join(V11, 'verify.json'), 'w'), indent=1)
    return not bad


if __name__ == '__main__':
    sys.exit(0 if main() else 1)
