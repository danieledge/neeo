"""Offline verification of data/firmware/v12/neeo_release.bin (build_v12.py). Exit code 0 only if every check passes;
writes data/firmware/v12/verify.json in the form src/fwpatch.js loadPatched()/fwGate expect.

  1. against v11 (built and verified): same length, header version bytes (0.53.8) and ROMFS; the only differing bytes
     are inside the six v12 sites (header cksum aside), and putting v11's bytes back at the sites gives v11 exactly.
  2. every site: the stock and v11 bytes are the listed ones; old and new bytes disassemble (capstone) to exactly the
     listed instructions (the cave line for line, its literal as a word, the version as its text); the functions around
     the sites disassemble line for line as v11's except the listed lines.
  3. P24 (picture threads): the patched delay is cyg_thread_delay(1) before the lock, the "waiting" flag and the
     condition wait; every pass of the wait loop blocks in that wait, so 1 ms cannot spin. P25 (slide step): the GUILib
     callback +0x38 is SetPause(ms) of the ContentCollectorQueue (the table is filled in an emulator), its timer ends the
     pause with SetPause(0). P26: the tr2.wifi_rssi string is used by that one call only, no ROMFS file names it, and the
     code after the nop reads no register the call would have set.
  4. P27 / P28: the stock vsync wait is reached only through the GUILib table word; the cave sits in the dead soft-float
     block (no branch, pointer or MOVW into it from outside, nothing falls into it), leaves only to cyg_thread_delay,
     sched_yield and its caller. The LTDC timing (809 lines of 505 clocks, 1 vsync line), the 24 MHz pixel clock and the
     1 ms kernel tick are read from the code that sets them.
  5. emulation (unicorn) of the vsync wait against a modelled LTDC line counter and kernel tick: from every line of
     the frame, with the worst-case 1 ms sleep and with tick phases spread over the millisecond, v12 returns in the
     same vsync line as stock (never a frame later); it sleeps most of the frame; a control with the sleep 1.1 ms too
     long misses frames, so the check catches a miss.
  6. the version slot: "0.54.12", NUL terminated, three numbers 0..127, differs from 0.53.8 and v11's 0.54.11.
  7. src/fwpatch.js: FW_BUILDS.v12 = 'v12', FW_VERSIONS.v12 = '0.54.12', CODE_PATCHES.v12 = v11's pins with the P21
     site replaced plus exactly these sites, in offset order; stock with the v12 pins applied equals v12 before the ROMFS.
  8. stock recovery and bootloader unchanged (pinned sha256); the folder holds only the image and its json.

usage: python3 tools/fw/verify_v12.py [--quick]     (--quick: fewer emulated starts)
"""
import sys, os, re, json, struct, hashlib, subprocess, gzip
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
import build_v12 as B

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
V12 = os.path.join(FW, 'v12')
BASE = B.BASE
RECOVERY_SHA = 'd96322d458218cf88d7c234c689ed8995887c479fe8c6ad05a214e51959697f4'
BOOT_SHA = '84127e5750abbcdb48bc7e1df8d8b5b8eb7f34cdca035e55fd0263d729a30e47'
LINE_NS = (B.TOTALW + 1) / B.PCLK_HZ * 1e9      # 21 041.7 ns
NLINES = B.TOTALH + 1                            # 809
FRAME_NS = LINE_NS * NLINES                      # 17.02 ms
TICK_NS = 1_000_000
results = []


def check(name, ok, detail=''):
    results.append([name, bool(ok)])
    print(('  ok   ' if ok else '  FAIL ') + name + (f'  [{detail}]' if detail and not ok else ''))
    return ok


def cs():
    from capstone import Cs, CS_ARCH_ARM, CS_MODE_THUMB, CS_MODE_MCLASS
    return Cs(CS_ARCH_ARM, CS_MODE_THUMB | CS_MODE_MCLASS)


def lines(img, lo, hi):
    return [(i.address, f'{i.mnemonic} {i.op_str}'.strip()) for i in cs().disasm(img[lo - BASE:hi - BASE], lo)]


def at(img, a):
    """The one instruction at a, as text."""
    i = next(cs().disasm(img[a - BASE:a - BASE + 4], a))
    return f'{i.mnemonic} {i.op_str}'.strip()


def word(img, a):
    return struct.unpack_from('<I', img, a - BASE)[0]


def lit_loads(img, target, code_end):
    """Every LDR (literal) in the code, 16- or 32-bit, that loads the word at `target`."""
    hits = []
    for a in range(BASE + 0x1000, code_end - 2, 2):
        o = a - BASE
        h = struct.unpack_from('<H', img, o)[0]
        if h >> 11 == 0b01001 and ((a + 4) & ~3) + (h & 0xFF) * 4 == target:
            hits.append(a)
        elif (h & 0xFF7F) == 0xF85F:
            h2 = struct.unpack_from('<H', img, o + 2)[0]
            off = h2 & 0xFFF
            if ((a + 4) & ~3) + (off if h & 0x80 else -off) == target:
                hits.append(a)
    return hits


# ── the vsync emulation ─────────────────────────────────────────────────────────────────────────────────────────────
class Vsync:
    """The vsync wait (entry 0x08108ECC) of an image in unicorn. Time t (ns) runs with the instructions (insn_ns each),
    sched_yield (yield_ns) and cyg_thread_delay (to the next 1 ms tick, or a full tick in worst mode, plus extra_ns).
    The LTDC answers from t: CPSR.CYPOS = line, CDSR.VSYNCS = 1 on line 0 only (SSCR VSH = 0), TWCR = 0x01F80328."""
    RET, SP = 0x08000100, 0x2000F000

    def __init__(self, img, insn_ns=12.0, yield_ns=2000.0):
        from unicorn import Uc, UC_ARCH_ARM, UC_MODE_THUMB, UC_MODE_MCLASS, UC_HOOK_CODE, UC_HOOK_BLOCK, UC_HOOK_MEM_WRITE
        from unicorn import arm_const as A
        self.A, self.insn_ns, self.yield_ns = A, insn_ns, yield_ns
        code = bytearray(img)
        for f in (B.DELAY, B.YIELD):
            code[f - BASE:f - BASE + 2] = bytes.fromhex('7047')          # bx lr: time is charged by the hooks
        uc = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
        uc.mem_map(0x08000000, 0x00200000)
        uc.mem_write(BASE, bytes(code))
        uc.mem_map(0x20000000, 0x00020000)
        uc.mmio_map(0x40016000, 0x1000, self._read, None, self._write, None)
        self.counts = {}
        self.md = cs()
        uc.hook_add(UC_HOOK_BLOCK, self._block)
        uc.hook_add(UC_HOOK_CODE, self._delay, begin=B.DELAY, end=B.DELAY)
        uc.hook_add(UC_HOOK_CODE, self._yield, begin=B.YIELD, end=B.YIELD)
        uc.hook_add(UC_HOOK_MEM_WRITE, self._memw)
        self.uc = uc

    def line(self, t):
        return int(t // LINE_NS) % NLINES

    def _read(self, uc, off, size, _):
        t, y, r = self.s['t'], self.line(self.s['t']), off - 0x800
        if r == 0x48:
            v = 4 if y <= B.VSH else 0
            self.s['cdsr'] = (t, v)
        elif r == 0x44:
            v = (int((t % LINE_NS) / LINE_NS * (B.TOTALW + 1)) << 16) | y
        elif r == 0x14:
            v = (B.TOTALW << 16) | B.TOTALH
        else:
            self.s['bad'].append(('read', hex(0x40016000 + off)))
            v = 0
        return v

    def _write(self, uc, off, size, value, _):
        self.s['bad'].append(('write', hex(0x40016000 + off)))

    def _memw(self, uc, access, addr, size, value, _):
        if not (self.SP - 0x40 <= addr < self.SP):
            self.s['bad'].append(('store', hex(addr)))

    def _block(self, uc, addr, size, _):
        n = self.counts.get((addr, size))
        if n is None:
            n = self.counts[(addr, size)] = max(1, len(list(self.md.disasm(bytes(uc.mem_read(addr, size)), addr))))
        self.s['t'] += n * self.insn_ns

    def _delay(self, uc, addr, size, _):
        s, A = self.s, self.A
        ticks = uc.reg_read(A.UC_ARM_REG_R0) | (uc.reg_read(A.UC_ARM_REG_R1) << 32)
        s['ticks'].add(ticks)
        t = s['t']
        if s['worst']:
            wake = t + ticks * TICK_NS
        else:                                            # the alarm fires at the tick when the counter reaches now + ticks
            k = (t - s['phase']) // TICK_NS
            wake = s['phase'] + (k + ticks) * TICK_NS
        wake += s['extra']
        s['slept'] += wake - t
        s['wakes'].append(wake)
        s['t'] = wake

    def _yield(self, uc, addr, size, _):
        self.s['t'] += self.yield_ns
        self.s['yields'] += 1

    def run(self, t0, phase=0.0, worst=False, extra=0.0):
        A, uc = self.A, self.uc
        self.s = dict(t=t0, phase=phase, worst=worst, extra=extra, slept=0.0, wakes=[], yields=0, ticks=set(), cdsr=None, bad=[])
        uc.reg_write(A.UC_ARM_REG_SP, self.SP)
        uc.reg_write(A.UC_ARM_REG_LR, self.RET | 1)
        for r in (A.UC_ARM_REG_R4, A.UC_ARM_REG_R5, A.UC_ARM_REG_R6):
            uc.reg_write(r, 0x44440000 + r)
        uc.emu_start(B.VSYNC_FN | 1, self.RET, count=5_000_000)
        s = self.s
        kept = all(uc.reg_read(r) == 0x44440000 + r for r in (A.UC_ARM_REG_R4, A.UC_ARM_REG_R5, A.UC_ARM_REG_R6)) \
            and uc.reg_read(A.UC_ARM_REG_SP) == self.SP and uc.reg_read(A.UC_ARM_REG_PC) == self.RET
        # the vsync it must catch: the line-0 window it starts in, else the next frame's line 0
        first = (t0 // LINE_NS) * LINE_NS if self.line(t0) == 0 else -(-t0 // FRAME_NS) * FRAME_NS
        tr, v = s['cdsr']
        caught = v == 4 and first <= tr < first + LINE_NS
        last_wake = s['wakes'][-1] if s['wakes'] else None
        return dict(t0=t0, caught=caught, late=tr - first, wait=s['t'] - t0, slept=s['slept'], yields=s['yields'],
                    ticks=s['ticks'], bad=s['bad'], kept=kept, slack=(first - last_wake) if last_wake is not None else None)


def sweep(vs, starts, **kw):
    return [vs.run(t0, **kw) for t0 in starts]


def main():
    quick = '--quick' in sys.argv
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    v11 = open(os.path.join(FW, 'v11', 'neeo_release.bin'), 'rb').read()
    new = open(os.path.join(V12, 'neeo_release.bin'), 'rb').read()
    meta = json.load(open(os.path.join(V12, 'build.json')))
    v11v = json.load(open(os.path.join(FW, 'v11', 'verify.json')))
    ni, bi = Image(new), Image(v11)
    code_end = BASE + bi.rom_off
    E = B.edits(stock)
    rows = B.resolve(stock)
    sites = [(a, len(o)) for _, a, o, _ in E]
    in_site = lambda i: any(a - BASE <= i < a - BASE + n for a, n in sites)

    print('1. v12 against v11')
    check('v12: base is the built and verified v11', hashlib.sha256(v11).hexdigest() == B.BASE_SHA and cksum(v11) == B.BASE_CRC
          and v11v['passed'] and v11v['sha256'] == B.BASE_SHA)
    check('v12: sha256 and cksum = build.json', hashlib.sha256(new).hexdigest() == meta['sha256'] and '0x%08x' % cksum(new) == meta['crc'])
    check('v12: header cksum and length right; header version bytes 0.53.8 as v11', ni.header_ok() and new[8:12] == v11[8:12] == bytes([0, 53, 8, 0]))
    check('v12: same length as v11; fits the flash slot', len(new) == len(v11) and BASE + len(new) <= 0x08200000)
    diff = [i for i in range(12, len(new)) if new[i] != v11[i]]
    check(f'v12: only bytes inside the {len(sites)} sites differ from v11 ({len(diff)} bytes; header cksum aside)',
          diff and all(in_site(i) for i in diff) and len(diff) == meta['bytes_changed'], str([hex(i) for i in diff if not in_site(i)][:8]))
    undo = bytearray(new)
    for _, a, old, _ in E:
        undo[a - BASE:a - BASE + len(old)] = old
    check('v12: v11\'s bytes put back at the sites give v11 exactly (header cksum aside)', bytes(undo[4:]) == v11[4:])
    check('v12: ROMFS and everything after the code are v11\'s', new[bi.rom_off:] == v11[bi.rom_off:])
    check('v12: no site in the header, the vector table or the ROMFS', all(0x1000 <= a - BASE and a - BASE + n <= bi.rom_off for a, n in sites))

    print('2. the sites, read back')
    ok, bad = True, []
    for pid, a, s, b, n, oi, nI, _ in rows:
        o, ln = a - BASE, len(bytes.fromhex(s))
        good = stock[o:o + ln].hex() == s and v11[o:o + ln].hex() == b and new[o:o + ln].hex() == n \
            and B.reads_as(a, bytes.fromhex(b), oi) and B.reads_as(a, bytes.fromhex(n), nI)
        ok &= good
        if not good:
            bad.append(f'{pid}@{a:#x}')
    check('v12: at every site stock and v11 hold the listed bytes, v12 the new ones; each reads (capstone) as the listed '
          'old and new instructions (the cave line for line, its literal 0x40016800)', ok, ' '.join(bad))
    cave_lines = lines(new, B.CAVE, B.CAVE_CODE_END)
    check(f'v12: the cave disassembles to the {len(B.CAVE_LISTING)} listed instructions, ending at its literal word',
          [(a, t) for a, t in cave_lines] == [(a, t) for a, t, _ in B.CAVE_LISTING] and word(new, B.CAVE_CODE_END) == B.LTDC)
    listed = {a: (oi, nI) for _, a, _, _, _, oi, nI, _ in rows if a not in (B.VSLOT, B.CAVE)}
    for name, lo, hi, site in [('the Wi-Fi icon variables 0x080EB454 (P26)', 0x080EB454, 0x080EB534, 0x080EB4C4),
                               ('the picture thread MainLoop 0x080EDEB8 (P24)', 0x080EDEB8, 0x080EE18C, 0x080EDF9E),
                               ('the slide animation 0x08116F80 (P25)', 0x08116F80, 0x081170D0, 0x08116FE6)]:
        x, y = lines(v11, lo, hi), lines(new, lo, hi)
        dif = [(p, q) for p, q in zip(x, y) if p != q]
        good = len(x) == len(y) and [p[0] for p in x] == [q[0] for q in y] and len(dif) == 1 \
            and dif[0][0][0] == site and listed[site] == (dif[0][0][1], dif[0][1][1])
        check(f'v12: {name} disassembles line for line as v11 except its one site ({len(x)} lines)', good,
              str([(hex(p[0]), p[1], q[1]) for p, q in dif][:4]))
    x = lines(v11, B.VSYNC_FN, B.VSYNC_FN + 0x18)
    check('v12: the stock vsync wait in v11 is the busy poll (CDSR 0x40016848 bit 2, sched_yield between reads); v12 '
          'puts b.w to the cave over its first two instructions, the rest is v11\'s (dead)',
          [t for _, t in x] == ['push {r4, lr}', 'ldr r4, [pc, #0x14]', 'ldr r3, [r4]', 'lsls r2, r3, #0x1d', 'bmi #0x8108ee0',
                                'bl #0x8146d80', 'ldr r3, [r4]', 'lsls r3, r3, #0x1d', 'bpl #0x8108ed6', 'pop {r4, pc}', 'nop']
          and word(v11, 0x08108EE4) == 0x40016848 and at(new, B.VSYNC_FN) == 'b.w #0x815b3cc'
          and new[B.VSYNC_FN - BASE + 4:B.VSYNC_FN - BASE + 0x1C] == v11[B.VSYNC_FN - BASE + 4:B.VSYNC_FN - BASE + 0x1C])

    print('3. P24, P25, P26 in context')
    want = {0x080EDF96: 'cbnz r5, #0x80edf9e', 0x080EDF98: 'cbnz r6, #0x80edf9e', 0x080EDF9C: 'beq #0x80ee08a',
            0x080EDF9E: 'mov.w r0, #1', 0x080EDFA2: 'movs r1, #0', 0x080EDFA4: 'bl #0x813b774',
            0x080EDFBA: 'bl #0x8146c98', 0x080EDFE8: 'strb r2, [r4, #8]', 0x080EDFFE: 'bl #0x8146d14',
            0x080EE006: 'strb r3, [r4, #8]', 0x080EE018: 'bl #0x8146cc4', 0x080EE074: 'b #0x80edf96',
            0x080EE07C: 'b #0x80edf96', 0x080EE086: 'blx r2', 0x080EE088: 'b #0x80ee002'}
    got = {a: at(new, a) for a in want}
    check('v12 P24: the wait loop (0x080EDF96..0x080EE07C) is cyg_thread_delay(1), lock (0x08146C98), waiting flag = 1, '
          'condition wait (0x08146D14, or the queue\'s own wait via blx r2), flag = 0, unlock; both back edges go to '
          '0x080EDF96. Every pass blocks in the condition wait, so the 1 ms delay cannot spin', got == want,
          str({hex(a): (got[a], want[a]) for a in want if got[a] != want[a]}))
    push = [t for _, t in lines(new, 0x080E9DD4, 0x080E9DEC)]
    check('v12 P24: Push (0x080E9BCC) signals a picture thread only while its waiting flag is set (0x080E9DD8 ldrb [r3,#8], '
          'beq skips the cond_signal 0x08146CF4 at 0x080E9DE8): a push during the delay is not delivered, and a condition '
          'signal without a waiter is lost (the lost wake-up)',
          push == ['ldr r3, [r4], #4', 'ldrb r3, [r3, #8]', 'cmp r3, #0', 'beq #0x80e9dce', 'ldr r3, [r0, #0x10]', 'cmp r3, r7',
                   'bne.w #0x80ea04c', 'mov r0, r8', 'bl #0x8146cf4'], str(push))
    sp = lines(new, 0x080E8D38, 0x080E8D42) + lines(new, 0x080E8CF0, 0x080E8D1C)
    check('v12 P25: callback 0x080E8D38 is SetPause(*0x2000150C, ms) (b.w 0x080E8B90, the ContentCollectorQueue); the '
          'pause timer handler 0x080E8CF0 ends it with SetPause(queue, 0)',
          [t for _, t in sp[:4]] == ['ldr r3, [pc, #8]', 'mov r1, r0', 'ldr r0, [r3]', 'b.w #0x80e8b90'] and word(new, 0x080E8D44) == 0x2000150C
          and [t for _, t in sp[4:]][-7:] == ['ldr r0, [r4]', 'movs r1, #0', 'add sp, #8', 'pop.w {r4, lr}', 'b.w #0x80e8b90', 'add sp, #8', 'pop {r4, pc}']
          and word(new, 0x080E8D1C) == 0x2000150C)
    table = guilib_table(new)
    check('v12 P25 (emulated): BootStageRendering fills the GUILib table with +0x1c = 0x08108ECD (the vsync wait), '
          '+0x38 = 0x080E8D39 (SetPause), +0x3c = 0x080F81E5 (the ms clock)',
          table and table[0x1C] == 0x08108ECD and table[0x38] == 0x080E8D39 and table[0x3C] == 0x080F81E5, str(table))
    ctx = lines(new, 0x08116FE0, 0x08116FEC)
    check('v12 P25: the slide step loads the callback (ldr r1,[r0,#0x38] after GUILib get 0x08124978) and calls it with '
          'r0 = 50 (was 300); nothing else changes in the loop',
          [t for _, t in ctx] == ['bl #0x8124978', 'ldr r1, [r0, #0x38]', 'mov.w r0, #0x32', 'blx r1'])
    rssi_refs, rom_hits = rssi_refs_of(new, code_end)
    check('v12 P26: "tr2.wifi_rssi" (0x08165614) has one pointer word (0x080EB54C), loaded once (0x080EB4B6, for the '
          'nopped call); no ROMFS file names wifi_rssi', rssi_refs == ([0x080EB54C], [0x080EB4B6]) and not rom_hits,
          f'{rssi_refs} {rom_hits}')
    after = lines(new, 0x080EB4C4, 0x080EB4D0) + lines(new, 0x081516A8, 0x081516B0)
    check('v12 P26: after the nop: mov r0, sp; str r4, [sp]; bl 0x081516A8 (the string destructor, which reads only r0), '
          'so no register the call would have set is read; r4..r8 are callee-saved either way',
          [t for _, t in after] == ['nop.w', 'mov r0, sp', 'str r4, [sp]', 'bl #0x81516a8',
                                    'push {r4, lr}', 'ldr r3, [pc, #0xc]', 'str r3, [r0]', 'mov r4, r0'])
    check('v12 P26: tr2.wifi_icon_hidden and tr2.wifi_rssi_state are still set (the calls at 0x080EB4A0 and 0x080EB4E0)',
          at(new, 0x080EB4A0) == at(new, 0x080EB4E0) == 'bl #0x811f660')

    print('4. P27 / P28: the hook, the cave, the hardware')
    import verify_v4 as V4
    br, ptr, mw = V4.refs_into(new, B.VSYNC_FN, B.VSYNC_FN + 0x18)
    check('v12: the vsync wait 0x08108ECC is reached only through the GUILib table word 0x080F22C8; nothing branches '
          'into it or its middle', br == [] and ptr == [B.VSYNC_PTR] and word(new, B.VSYNC_PTR) == B.VSYNC_FN | 1, f'{br} {ptr}')
    dead = [V4.refs_into(x, B.CAVE, B.DEAD_END) for x in (stock, v11)]
    outside = [[(s, d) for s, d in r[0] if not B.DEAD_LO <= s < B.DEAD_END] for r in dead]
    check('v12: in stock and v11 nothing outside the dead soft-float block refers to [0x0815B3CC, 0x0815B504): no branch, '
          'pointer word or MOVW', all(o == [] and r[1] == [] and r[2] == [] for o, r in zip(outside, dead)), str(dead))
    br, ptr, mw = V4.refs_into(new, B.CAVE, B.DEAD_END)
    ext = [(s, d) for s, d in br if not B.DEAD_LO <= s < B.DEAD_END]
    check('v12: the only way into the cave is P27\'s b.w at 0x08108ECC (to its start)', ext == [(B.VSYNC_FN, B.CAVE)]
          and ptr == [] and mw == [], f'{ext} {ptr} {mw}')
    check('v12: nothing falls into the cave: before it are v8\'s two literal words, after v8\'s "bx lr" at 0x0815B3C2',
          at(new, 0x0815B3C2) == 'bx lr' and word(new, 0x0815B3C4) == 0x20001574 and word(new, 0x0815B3C8) == 0x20001608)
    exits = [(a, t) for a, t in cave_lines if t.startswith(('b', 'pop')) and not t.startswith('bic')]
    inside = all(B.CAVE <= int(t.split('#')[1], 16) < B.CAVE_CODE_END for a, t in exits if t.startswith('b') and not t.startswith('bl '))
    check('v12: the cave leaves only by bl cyg_thread_delay (0x0813B774), bl sched_yield (0x08146D80) and pop {.., pc}; '
          'every branch stays in the cave; its last instruction before the pad is an unconditional b',
          inside and {t for _, t in exits if t.startswith('bl ')} == {'bl #0x813b774', 'bl #0x8146d80'}
          and [t for _, t in exits if t.startswith('pop')] == ['pop {r4, r5, r6, pc}'] and cave_lines[-2][1].startswith('b #'))
    check('v12: the rest of the dead block (0x0815B408..0x0815B503) and __aeabi_ul2f / v7\'s cave after it are v11\'s',
          new[B.CAVE_END - BASE:B.DEAD_END - BASE + 0x40] == v11[B.CAVE_END - BASE:B.DEAD_END - BASE + 0x40])
    ltdc = lines(new, 0x08108D7C, 0x08108DD0)
    lt = [t for _, t in ltdc]
    hw = (word(new, 0x08108E04) == 0x40016818 and word(new, 0x08108E08) == 0x40016808 and word(new, 0x08108E0C) == 0xF000F800
          and word(new, 0x08108E10) == 0x4001680C and word(new, 0x08108E14) == 0x40016810 and word(new, 0x08108E18) == 0x01F40323
          and 'orr r2, r2, #0x140000' in lt and 'orr r2, r2, #3' in lt and 'orr r3, r3, #0x1f80000' in lt
          and 'orr r3, r3, #0x328' in lt and 'str r3, [r5, #8]' in lt and 'ands r3, r0' in lt)
    check('v12: the LTDC timing set at 0x08108D7C: SSCR masked to 0 (1 vsync line), BPCR 20/3, AWCR 500/803, TWCR '
          '504/808 (0x01F80328): 505 clocks a line, 809 lines a frame, 800 active', hw)
    pll = lines(new, 0x08111348, 0x08111380)
    pt = [t for _, t in pll]
    clk = ('movs r3, #5' in pt or any('#5' in t for t in pt)) and any('#0xf0' in t for t in pt) and \
        word(new, 0x08144E94) == 0x07005410 and word(new, 0x08144EC8) == 0x07405410 and word(new, 0x08144EA8) == 168_000_000
    check('v12: the pixel clock: PLLSAI N 240, R 5, DIVR /2 (0x08111348) from a 1 MHz VCO input (PLLCFGR 0x07405410 HSE '
          'or 0x07005410 HSI: PLLM 16 of 16 MHz; SYSCLK 168 MHz with N 336, P 2) = 24 MHz', clk, str(pt[:16]))
    tick = [t for _, t in lines(new, 0x081535A8, 0x081535CA)]
    check('v12: the kernel tick: SysTick LOAD = HCLK x 0x10624DD3 >> 38 - 1 = HCLK / 1000 - 1 (1 ms), CTRL 5; '
          'cyg_thread_delay(n) sets the alarm at counter + n (0x0813BF30)',
          'umull r1, r3, r1, r3' in tick and 'lsrs r3, r3, #6' in tick and 'subs r3, #1' in tick and word(new, 0x081535F0) == 0x10624DD3
          and word(new, 0x08153600) == 0xE000E014 and at(new, 0x0813BF30) == 'adds.w r2, fp, r8' and at(new, 0x0813BF36) == 'adc.w r3, ip, sb')
    check('v12: frame = 809 x 505 / 24 MHz = 17.02 ms (58.7 Hz); a line 21.04 us; the cave sleeps only with more than 95 '
          'lines (2.0 ms) left', abs(FRAME_NS - 17_022_708) < 1 and B.MARGIN_LINES == 95 and abs(LINE_NS * 95 - 1_998_958) < 1)

    print('5. emulation: the vsync wait against a modelled LTDC and kernel tick')
    try:
        import unicorn  # noqa: F401
        have = True
    except ImportError:
        have = False
    if check('v12 emulation: unicorn available', have):
        emulate_all(v11, new, quick)

    print('6. the version slot')
    o = B.VSLOT - BASE
    s = new[o:o + 8]
    txt = s.split(b'\0')[0].decode('ascii', 'replace')
    m = re.fullmatch(r'(\d+)\.(\d+)\.(\d+)', txt)
    check(f'v12: the slot holds "{txt}", NUL terminated, three numbers 0..127', b'\0' in s and m and all(0 <= int(x) <= 127 for x in m.groups())
          and txt == B.VERSION == meta['app_version'])
    check('v12: the version differs (as numbers) from stock 0.53.8 and from v11 0.54.11',
          m and tuple(map(int, m.groups())) not in ((0, 53, 8), (0, 54, 11)))
    words = [i for i in range(0x1000, bi.rom_off - 3, 4) if struct.unpack_from('<I', new, i)[0] == B.VSLOT]
    insd = [i for i in range(0x1000, bi.rom_off - 3, 2) if B.VSLOT < struct.unpack_from('<I', new, i)[0] < B.VSLOT + 8]
    sw = [i for i in range(0x1000, bi.rom_off - 3, 4) if struct.unpack_from('<I', stock, i)[0] == B.VSLOT]
    check(f'v12: the code loads the slot by its start ({len(words)} literal words, as stock), nothing points into its middle',
          words == sw and len(words) >= 1 and not insd)

    print('7. the pins in src/fwpatch.js')
    js = subprocess.run(['node', '-e', "import('./src/fwpatch.js').then(m => console.log(JSON.stringify({p: m.CODE_PATCHES, "
                         "v: m.FW_VERSIONS, b: m.FW_BUILDS, s: m.STOCK})))"], cwd=ROOT, capture_output=True, text=True)
    try:
        J = json.loads(js.stdout)
    except ValueError:
        J = None
    if check('v12: src/fwpatch.js loads', J is not None, js.stderr[-300:]):
        p11, p12 = J['p'].get('v11', []), J['p'].get('v12', [])
        want = sorted([p for p in p11 if p['at'] != 0x853D4] + [dict(at=a - BASE, old=s, new=n) for _, a, s, _, n, *_ in rows],
                      key=lambda p: p['at'])
        got = [dict(at=p['at'], old=p['old'], new=p['new']) for p in p12]
        want = [dict(at=p['at'], old=p['old'], new=p['new']) for p in want]
        check('v12: CODE_PATCHES.v12 = v11\'s pins without its P21 bytes, plus exactly the v12 sites (stock old bytes, v12 '
              'new bytes), in offset order, no overlap', got == want and all(x['at'] + len(x['old']) // 2 <= y['at'] for x, y in zip(got, got[1:])))
        check('v12: FW_BUILDS.v12 = \'v12\', FW_VERSIONS.v12 = \'0.54.12\' (v11 still \'0.54.11\')',
              J['b'].get('v12') == 'v12' and J['v'].get('v12') == B.VERSION and J['v'].get('v11') == '0.54.11')
        want_img = bytearray(stock[:bi.rom_off])
        for p in p12:
            want_img[p['at']:p['at'] + len(p['old']) // 2] = bytes.fromhex(p['new'])
        check('v12: stock with the v12 pins applied equals v12 from byte 4 to the ROMFS (what the gate compares)',
              bytes(want_img[4:]) == new[4:bi.rom_off] and J['s']['romOff'] == bi.rom_off)

    print('8. the rest')
    sh = lambda f: hashlib.sha256(open(os.path.join(FW, 'stock', f), 'rb').read()).hexdigest()
    check('v12: stock recovery and bootloader files unchanged (pinned sha256)', sh('recovery_release.bin') == RECOVERY_SHA and sh('bootloader_release.bin') == BOOT_SHA)
    check('v12: the folder holds only the image and its json', set(os.listdir(V12)) <= {'neeo_release.bin', 'build.json', 'verify.json', 'vsync.json'})

    bad = [x for x, ok in results if not ok]
    print(f'v12: {len(results) - len(bad)} of {len(results)} checks passed' + (f'; FAILED: {bad}' if bad else ''))
    json.dump(dict(passed=not bad, checks=results, crc=meta['crc'], sha256=hashlib.sha256(new).hexdigest()),
              open(os.path.join(V12, 'verify.json'), 'w'), indent=1)
    return not bad


def rssi_refs_of(img, code_end):
    """(pointer words to the string "tr2.wifi_rssi", the literal loads of those words), and the ROMFS files naming
    wifi_rssi (gzip files unpacked)."""
    s = img.find(b'\0tr2.wifi_rssi\0') + 1
    a = BASE + s
    ptrs = [BASE + i for i in range(0, len(img) - 3, 2) if struct.unpack_from('<I', img, i)[0] == a]
    loads = [x for p in ptrs for x in lit_loads(img, p, code_end)]
    hits = []
    for path, data in Image(img).romfs().files().items():
        if path.endswith('.gz'):
            try:
                data = gzip.decompress(data)
            except OSError:
                pass
        if b'wifi_rssi' in data:
            hits.append(path)
    return (ptrs, loads), hits


def guilib_table(img):
    """Run BootStageRendering's prologue (0x080F1FD8) up to the call of GUILib Init (0x080F203A) and return the 0x58-byte
    callback table it passes in r0, as {offset: word}."""
    from unicorn import Uc, UC_ARCH_ARM, UC_MODE_THUMB, UC_MODE_MCLASS
    from unicorn import arm_const as A
    uc = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
    uc.mem_map(0x08000000, 0x00200000)
    uc.mem_write(BASE, img)
    uc.mem_map(0x20000000, 0x00020000)
    uc.reg_write(A.UC_ARM_REG_SP, 0x2000F000)
    try:
        uc.emu_start(0x080F1FD8 | 1, 0x080F203A, count=200)
    except Exception:
        return None
    r0 = uc.reg_read(A.UC_ARM_REG_R0)
    raw = bytes(uc.mem_read(r0, 0x58))
    return {i: struct.unpack_from('<I', raw, i)[0] for i in range(0, 0x58, 4)}


def emulate_all(v11, new, quick):
    step = 7 if quick else 1
    starts = [(k + 0.37) * LINE_NS for k in range(0, NLINES, step)] + [0.0, LINE_NS * 0.98, FRAME_NS - 1.0]
    v12 = Vsync(new)
    worst = sweep(v12, starts, worst=True)
    ok = all(r['caught'] for r in worst)
    clean = all(not r['bad'] and r['kept'] and r['ticks'] <= {1} for r in worst)
    slack = min(r['slack'] for r in worst if r['slack'] is not None)
    check(f'v12 emulated, worst-case sleep (every cyg_thread_delay(1) takes a full 1 ms), {len(starts)} start points over '
          f'the frame: every call returns in the first vsync line (never a frame late)', ok,
          str([(round(r['t0']), round(r['late'])) for r in worst if not r['caught']][:4]))
    check('v12 emulated: the wait reads only LTDC TWCR / CPSR / CDSR, writes nothing but its own stack, keeps r4..r6, sp '
          'and returns to its caller; it asks only for 1-tick delays', clean)
    check(f'v12 emulated: the smallest slack between the last wake-up and the vsync is {slack / 1e6:.3f} ms (>= 1.0 ms '
          'with a full 1 ms sleep)', slack >= 1_000_000)
    phases = [(k * 0.137) % 1.0 * TICK_NS for k in range(len(starts))]
    tickd = [v12.run(t0, phase=ph) for t0, ph in zip(starts, phases)]
    check(f'v12 emulated, tick phases spread over the millisecond ({len(starts)} runs): every call returns in the first '
          'vsync line', all(r['caught'] for r in tickd), str([(round(r['t0']), round(r['late'])) for r in tickd if not r['caught']][:4]))
    lat = [v12.run(t0, worst=True, extra=900_000) for t0 in starts[::max(1, 16 // step)]]
    check('v12 emulated: still never late with 0.9 ms of extra wake-up latency on top of the full 1 ms tick',
          all(r['caught'] for r in lat))
    ctl = [v12.run(t0, worst=True, extra=1_100_000) for t0 in starts[::max(1, 8 // step)]]
    nmiss = sum(not r['caught'] for r in ctl)
    check(f'v12 emulation control: with the sleep 1.1 ms too long the check sees late frames ({nmiss} of {len(ctl)})', nmiss > 0)
    old = Vsync(v11)
    ref_starts = starts[::max(1, 40 // step)]
    ref = sweep(old, ref_starts)
    check(f'v11 (stock wait) emulated, {len(ref_starts)} starts: it returns in the first vsync line and never sleeps '
          '(the reference the v12 check uses)', all(r['caught'] and r['slept'] == 0 for r in ref))
    # how much of the wait is sleep: a call just after the vsync (nothing to draw) and the average over the frame
    after = v12.run(1.37 * LINE_NS, worst=True)
    after_t = v12.run(1.37 * LINE_NS, phase=0.5 * TICK_NS)
    avg_wait = sum(r['wait'] for r in tickd) / len(tickd)
    avg_busy = sum(r['wait'] - r['slept'] for r in tickd) / len(tickd)
    max_busy = max(r['wait'] - r['slept'] for r in tickd + worst)
    frac = 1 - avg_busy / avg_wait
    check(f'v12 emulated: a wait from just after the vsync lasts {after["wait"] / 1e6:.2f} ms, {after["slept"] / 1e6:.2f} ms '
          f'of it asleep ({after_t["slept"] / 1e6:.2f} with the tick at half phase); over all starts the thread sleeps '
          f'{frac * 100:.0f}% of its wait; it busy-polls at most {max_busy / 1e6:.2f} ms a call (v11: up to the whole '
          f'{FRAME_NS / 1e6:.2f} ms frame)', after['slept'] / after['wait'] > 0.85 and max_busy < 2.2e6 and frac > 0.75)
    json.dump(dict(line_us=LINE_NS / 1000, frame_ms=FRAME_NS / 1e6, lines=NLINES, margin_lines=B.MARGIN_LINES,
                   starts=len(starts), worst_min_slack_ms=slack / 1e6, after_vsync=dict(wait_ms=after['wait'] / 1e6, slept_ms=after['slept'] / 1e6),
                   avg_wait_ms=avg_wait / 1e6, avg_busy_ms=avg_busy / 1e6, sleep_fraction=frac, max_busy_ms=max_busy / 1e6,
                   control_misses=[nmiss, len(ctl)], insn_ns=v12.insn_ns, yield_ns=v12.yield_ns),
              open(os.path.join(V12, 'vsync.json'), 'w'), indent=1)


if __name__ == '__main__':
    sys.exit(0 if main() else 1)
