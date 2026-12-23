#!/usr/bin/env python3
"""Code patches for a "v8" app image (NEEO TR2 app 0.53.8): on the dock, poll about once a second and light the screen
when something changes it. READ-ONLY.

This script does NOT build, write or serve any image. It lists the v8 patch bytes, checks the stock bytes at every site
and prints old and new instructions side by side (capstone). build_v8.py and verify_v8.py import P / edits() from here.
See docs/FIRMWARE-V8.md for the findings behind it.

The idea, in short:
  * The PowerManager (object 0x20001574, state byte +0x1E) never enters STOP on the dock: it goes ACTIVE_ON_DOCK (2) ->
    idle timeout -> DOCKED (5), LCD off if setting 11 is set. Threads keep running there, so the state manager keeps
    polling guidata_xml, but its own re-arm is "next poll in 30 s" (0x080EB746, movw r2,#30000) whatever the power
    state. And a pushed ChangeScreen runs in DOCKED but nothing tells the PowerManager, so the screen stays dark: only
    the keypad thread requests a wake on the dock (it calls the stock setter 0x080F08AC, PowerManager +0x1D = 1, which
    the MainLoop acts on in states 4 and 5 only).
  * The switch: setting 10 (POWER_SLEEP_TIMEOUT, gui_xml <appConfig powerSaveTimeout=...>) read as a number, the same
    way the stock idle check does (0x080F8874 = strtol(settings[key])). Odd = dock mode on (e.g. "31"), even = off
    (e.g. "30", the default "300", the forced "900"). Off the dock the setting is never read by the new code.
  * P19 (0x080EB746): the 30 s re-arm calls POLL in the cave instead: 250 ms when the PowerManager is on the dock
    (state 2, 4 or 5) and the switch is on, otherwise the stock 30000.
  * P20 (0x080F4AEC, the entry of GUI_CALLBACK_ChangeScreen): goes to WAKE in the cave first: when the PowerManager is
    in CHARGINGICON_ON_DOCK (4) or DOCKED (5) and the switch is on, it calls the stock wake setter 0x080F08AC, exactly as
    a key press on the dock does. Then the two stock instructions it replaced and back to 0x080F4AF0.
  * P18: the cave itself, over the head of the unused single-precision soft-float block (__aeabi_frsub / fsub / fadd /
    ui2f / i2f, 0x0815B374..0x0815B503: the app is hard-float, nothing references any of it).

usage:
  python3 tools/fw/v8_patches.py                 # check + show every patch against stock
  python3 tools/fw/v8_patches.py --image data/firmware/v7/neeo_release.bin
  python3 tools/fw/v8_patches.py --json

Address convention as thumbdis.py / v3_patches.py: file offset = address - 0x080E0000.
"""
import json, struct, sys
from capstone import Cs, CS_ARCH_ARM, CS_MODE_THUMB, CS_MODE_MCLASS

BASE = 0x080E0000
IMG = __import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)), '..', '..', 'data/firmware/stock/neeo_release.bin')
if '--image' in sys.argv:
    IMG = sys.argv[sys.argv.index('--image') + 1]

# ---- the stock code and data the patch relies on ------------------------------------------------------------------
PM = 0x20001574              # PowerManager object (literal at e.g. 0x080EDC8C, 0x080F075C)
PM_WAKE = 0x1D               # byte: wake requested (set by 0x080F08AC, consumed by the MainLoop in states 4 and 5)
PM_STATE = 0x1E              # byte: power state, written only by SetState 0x080F0A5C (strb r4,[r5,#0x1e] at 0x080F0AA8)
SETTINGS = 0x20001608        # settings object (literal at 0x080F09CC, used by the stock idle check 0x080F0988)
SLEEP_TIMEOUT = 10           # settings key POWER_SLEEP_TIMEOUT = gui_xml appConfig powerSaveTimeout
GET_NUM = 0x080F8874         # strtol(settings[key], 0, 10) (stock; its callers are the PowerManager's idle/dock checks)
REQ_WAKE = 0x080F08AC        # movs r3,#1; strb r3,[r0,#0x1d]; bx lr  (stock; its only caller is the keypad thread)
STATES_DOCK = (2, 4, 5)      # STATE_ACTIVE_ON_DOCK, STATE_CHARGINGICON_ON_DOCK, STATE_DOCKED
STATES_DARK = (4, 5)         # where the stock MainLoop acts on PM_WAKE
FAST_MS = 250                # next poll on the dock (the state manager ticks every 400 ms: one poll every 2 ticks)
SLOW_MS = 30000              # stock

# ---- sites -------------------------------------------------------------------------------------------------------
POLL_SITE = 0x080EB746       # movw r2,#0x7530 in HandleGuiUpdateRequest (0x080EB688): queue empty -> next poll in 30 s
POLL_RET = 0x080EB74A        # movs r3,#0 (then add sp; pop.w; b.w RequestGuiDataUpdate 0x080EB554)
RGDU = 0x080EB554            # RequestGuiDataUpdate(sm, reason, delay lo, delay hi)
CS_ENTRY = 0x080F4AEC        # GUI_CALLBACK_ChangeScreen: push {r4,r5,r6,lr}; ldr r3,[r1,#8]  (pointer at 0x080F560C)
CS_CONT = 0x080F4AF0         # cmp r3,#0xf: the rest of ChangeScreen, unchanged
CS_PTR = 0x080F560C          # the callback table word 0x080F4AED ("ChangeScreen")
CAVE = 0x0815B374            # __aeabi_frsub (libgcc), unreferenced, like the whole block up to __aeabi_ul2f
DEAD_END = 0x0815B504        # __aeabi_ul2f (used, unchanged): the dead block is [CAVE, DEAD_END)

# ---- tiny Thumb-2 encoders (every result is checked against capstone below) -----
def _t4(at, target, bl):
    off = target - (at + 4)
    assert -(1 << 24) <= off < (1 << 24) and off % 2 == 0
    S = (off >> 24) & 1; I1 = (off >> 23) & 1; I2 = (off >> 22) & 1
    J1 = (1 ^ I1) ^ S; J2 = (1 ^ I2) ^ S
    h1 = 0xF000 | (S << 10) | ((off >> 12) & 0x3FF)
    h2 = (0xD000 if bl else 0x9000) | (J1 << 13) | (J2 << 11) | ((off >> 1) & 0x7FF)
    return struct.pack('<HH', h1, h2)

def b_w(at, target): return _t4(at, target, False)        # B.W (T4)
def bl(at, target): return _t4(at, target, True)          # BL

def cbz(at, target, rn):                                   # CBZ (forward only, 0..126)
    off = target - (at + 4); assert off % 2 == 0 and 0 <= off <= 126 and rn < 8
    return struct.pack('<H', 0xB100 | (((off >> 6) & 1) << 9) | (((off >> 1) & 0x1F) << 3) | rn)

def bcond(at, target, cond):                               # B<c> (T1)
    off = target - (at + 4); assert off % 2 == 0 and -256 <= off <= 254
    return struct.pack('<H', 0xD000 | (cond << 8) | ((off >> 1) & 0xFF))
EQ, LO, HI = 0x0, 0x3, 0x8

def ldr_lit(at, target, rt):                               # LDR rt,[pc,#imm] (T1)
    base = (at + 4) & ~3; off = target - base; assert off % 4 == 0 and 0 <= off < 1024 and rt < 8
    return struct.pack('<H', 0x4800 | (rt << 8) | (off >> 2))

def ldrb_imm(rt, rn, imm): assert imm < 32; return struct.pack('<H', 0x7800 | (imm << 6) | (rn << 3) | rt)  # LDRB (T1)
def ldr_imm(rt, rn, imm): assert imm % 4 == 0 and imm < 128; return struct.pack('<H', 0x6800 | ((imm >> 2) << 6) | (rn << 3) | rt)
def cmp_imm(rn, imm): assert imm < 256; return struct.pack('<H', 0x2800 | (rn << 8) | imm)   # CMP (T1)
def movs_imm(rd, imm): assert imm < 256; return struct.pack('<H', 0x2000 | (rd << 8) | imm)  # MOVS (T1)
def subs_imm3(rd, rn, imm): assert imm < 8; return struct.pack('<H', 0x1E00 | (imm << 6) | (rn << 3) | rd)  # SUBS (T1)
def and_w_1(rd, rn): return struct.pack('<HH', 0xF000 | rn, (rd << 8) | 1)                  # AND.W rd,rn,#1 (T1)
def push(regs, lr): return struct.pack('<H', 0xB400 | (0x100 if lr else 0) | sum(1 << r for r in regs))
def pop(regs, pc): return struct.pack('<H', 0xBC00 | (0x100 if pc else 0) | sum(1 << r for r in regs))
def pop_w_lr(regs): return struct.pack('<HH', 0xE8BD, 0x4000 | sum(1 << r for r in regs))   # POP.W {regs, lr}
MOVW_R2_30000 = bytes.fromhex('47f23052')                  # movw r2,#0x7530: the stock bytes of the site
BX_LR = struct.pack('<H', 0x4770)
NOP = b'\x00\xbf'
CS_STOCK = bytes.fromhex('70b58b68')                       # push {r4,r5,r6,lr}; ldr r3,[r1,#8]: the stock bytes of the site
assert CS_STOCK == push([4, 5, 6], True) + ldr_imm(3, 1, 8)


def cave():
    """Assemble P18 at CAVE: POLL, WAKE, DOCK and the literal pool."""
    lab = {}
    for _ in range(3):
        out = bytearray(); at = lambda: CAVE + len(out)
        emit = out.extend
        g = lambda k: lab.get(k, (((at() + 4) & ~3) + 4) if k.startswith('LIT') else at() + 4)   # pass 1: placeholders
        # POLL: from P19's bl at 0x080EB746. In: r0 = state manager, r1 = 0 (reason). Out: r2 = delay; r0, r1 kept.
        lab['POLL'] = at()
        emit(push([0, 1, 4], True))                    # keep r0, r1 (r4: 8-byte stack alignment for the call)
        emit(bl(at(), g('DOCK')))                      # r0 = on the dock and switch on
        emit(MOVW_R2_30000)                            # the stock delay
        emit(cbz(at(), g('P1'), 0))
        emit(movs_imm(2, FAST_MS))                     # on the dock: 250 ms
        lab['P1'] = at()
        emit(pop([0, 1, 4], True))                     # back to 0x080EB74A (movs r3,#0 ...)
        # WAKE: from P20's b.w at the ChangeScreen entry. In: r1 = the arguments, lr = the caller's return address.
        lab['WAKE'] = at()
        emit(push([0, 1, 2], True))                    # r0..r2 and lr kept as on entry (r3 is overwritten by the stock ldr)
        emit(bl(at(), g('DOCK')))                      # r0 = on the dock and switch on, r1 = state
        emit(cbz(at(), g('W1'), 0))
        emit(cmp_imm(1, STATES_DARK[0]))               # state 2 is already lit: nothing to do
        emit(bcond(at(), g('W1'), LO))
        lab['LDR_W'] = at()
        emit(ldr_lit(at(), g('LIT_PM'), 0))
        emit(bl(at(), REQ_WAKE))                       # the stock wake request, as a key press on the dock
        lab['W1'] = at()
        emit(pop_w_lr([0, 1, 2]))                      # registers and lr as on entry
        emit(CS_STOCK)                                 # stock 0x080F4AEC / 0x080F4AEE
        emit(b_w(at(), CS_CONT))                       # the rest of ChangeScreen
        # DOCK: r0 = 1 if the power state is 2, 4 or 5 and (strtol(settings[10]) & 1), else 0; r1 = the power state.
        # Reads the setting only on the dock. No lock taken (the state is one byte; the stock idle check reads the
        # same setting the same way). Clobbers r2, r3, r12 and the flags.
        lab['DOCK'] = at()
        emit(ldr_lit(at(), g('LIT_PM'), 3))
        emit(ldrb_imm(1, 3, PM_STATE))
        emit(cmp_imm(1, 2))
        emit(bcond(at(), g('D1'), EQ))
        emit(subs_imm3(0, 1, 4))
        emit(cmp_imm(0, 1))
        emit(bcond(at(), g('D0'), HI))                 # not 4 or 5
        lab['D1'] = at()
        emit(push([1], True))
        lab['LDR_S'] = at()
        emit(ldr_lit(at(), g('LIT_SET'), 0))
        emit(movs_imm(1, SLEEP_TIMEOUT))
        emit(bl(at(), GET_NUM))
        emit(and_w_1(0, 0))                            # odd = on
        emit(pop([1], True))
        lab['D0'] = at()
        emit(movs_imm(0, 0))
        emit(BX_LR)
        while at() % 4:
            emit(NOP)
        lab['LIT_PM'] = at(); emit(struct.pack('<I', PM))
        lab['LIT_SET'] = at(); emit(struct.pack('<I', SETTINGS))
    assert CAVE + len(out) <= DEAD_END, hex(CAVE + len(out))
    return bytes(out), lab


CAVE_BYTES, LAB = cave()
CAVE_CODE_END = LAB['LIT_PM']                                 # code ends here; the two literal words follow
POLL_BYTES = bl(POLL_SITE, LAB['POLL'])
CS_BYTES = b_w(CS_ENTRY, LAB['WAKE'])


def _stock_hex(at, n):
    d = open(__import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)), '..', '..', 'data/firmware/stock/neeo_release.bin'), 'rb').read()
    return d[at - BASE:at - BASE + n].hex()


# id -> (title, [(addr, expected stock hex, new bytes), ...])
P = {
    'P18': ('Code for P19 and P20, over the unused head of __aeabi_frsub/fsub/fadd (libgcc)', [
        (CAVE, _stock_hex(CAVE, len(CAVE_BYTES)), CAVE_BYTES)]),
    'P19': ('guidata re-arm: next poll in 250 ms (not 30 s) on the dock when powerSaveTimeout is odd', [
        (POLL_SITE, '47f23052', POLL_BYTES)]),
    'P20': ('ChangeScreen: on the dock and dark, request a wake (as a key press) when powerSaveTimeout is odd', [
        (CS_ENTRY, '70b58b68', CS_BYTES)]),
}
ORDER = ['P18', 'P19', 'P20']

# what each site must disassemble to (capstone text)
INTENDED = {
    CAVE: (['push {r0, r1, r4, lr}', 'bl #0x%x' % LAB['DOCK'], 'movw r2, #0x7530', 'cbz r0, #0x%x' % LAB['P1'],
            'movs r2, #0xfa', 'pop {r0, r1, r4, pc}',
            'push {r0, r1, r2, lr}', 'bl #0x%x' % LAB['DOCK'], 'cbz r0, #0x%x' % LAB['W1'], 'cmp r1, #4',
            'blo #0x%x' % LAB['W1'], 'ldr r0, [pc, #0x%x]' % (LAB['LIT_PM'] - ((LAB['LDR_W'] + 4) & ~3)),
            'bl #0x%x' % REQ_WAKE, 'pop.w {r0, r1, r2, lr}', 'push {r4, r5, r6, lr}', 'ldr r3, [r1, #8]',
            'b.w #0x%x' % CS_CONT,
            'ldr r3, [pc, #0x%x]' % (LAB['LIT_PM'] - ((LAB['DOCK'] + 4) & ~3)), 'ldrb r1, [r3, #0x1e]', 'cmp r1, #2',
            'beq #0x%x' % LAB['D1'], 'subs r0, r1, #4', 'cmp r0, #1', 'bhi #0x%x' % LAB['D0'],
            'push {r1, lr}', 'ldr r0, [pc, #0x%x]' % (LAB['LIT_SET'] - ((LAB['LDR_S'] + 4) & ~3)), 'movs r1, #0xa',
            'bl #0x%x' % GET_NUM, 'and r0, r0, #1', 'pop {r1, pc}', 'movs r0, #0', 'bx lr']
           + ['nop'] * ((LAB['LIT_PM'] - LAB['D0'] - 4) // 2)),
    POLL_SITE: ['bl #0x%x' % LAB['POLL']],
    CS_ENTRY: ['b.w #0x%x' % LAB['WAKE']],
}
# the instructions around each site, stock and patched alike (proves the site is the one meant); None = the site
CONTEXT = {
    POLL_SITE: (0x080EB742, ['mov r1, r5', 'mov r0, r4', None, 'movs r3, #0', 'add sp, #0xc',
                             'pop.w {r4, r5, r6, r7, r8, sb, sl, fp, lr}', 'b.w #0x%x' % RGDU]),
    CS_ENTRY: (0x080F4AEC, [None, 'cmp r3, #0xf', 'sub sp, #0x70', 'bls #0x80f4bde', 'add r0, sp, #8']),
    CAVE: (0x0815B36C, ['orr r0, r0, #0x800000', 'bx lr', 'nop', None]),   # __aeabi_d2f's last return: no fall-through
}


def _check_patch_table():
    """The stock hex above really is stock, and the literals the cave carries are the stock ones (fails loudly at import)."""
    d = open(__import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)), '..', '..', 'data/firmware/stock/neeo_release.bin'), 'rb').read()
    for pid in ORDER:
        for at, old, new in P[pid][1]:
            assert len(bytes.fromhex(old)) == len(new), f'{pid}: length'
            assert d[at - BASE:at - BASE + len(new)].hex() == old, f'{pid} @{at:#x}: stock is {d[at - BASE:at - BASE + len(new)].hex()}'
    w = lambda a: struct.unpack_from('<I', d, a - BASE)[0]
    assert w(0x080F09CC) == SETTINGS, 'the idle check\'s settings literal is not 0x20001608'
    assert w(0x080F075C) == PM, 'the KeepAwake wrapper\'s PowerManager literal is not 0x20001574'
    assert d[REQ_WAKE - BASE:REQ_WAKE - BASE + 6].hex() == '012343777047', 'the wake setter is not movs r3,#1; strb r3,[r0,#0x1d]; bx lr'
    assert struct.unpack_from('<I', d, CS_PTR - BASE)[0] == CS_ENTRY | 1, 'the ChangeScreen callback pointer moved'


_check_patch_table()


def edits():
    """[(id, addr, old bytes, new bytes)] in address order; sites never overlap."""
    out = [(pid, a, bytes.fromhex(o), n) for pid in ORDER for a, o, n in P[pid][1]]
    out.sort(key=lambda e: e[1])
    for x, y in zip(out, out[1:]):
        assert x[1] + len(x[2]) <= y[1], f'{x[0]} and {y[0]} overlap'
    return out


def disasm(at, b):
    md = Cs(CS_ARCH_ARM, CS_MODE_THUMB | CS_MODE_MCLASS)
    return [(i.address, i.size, f'{i.mnemonic} {i.op_str}'.strip()) for i in md.disasm(b, at)]


def check_intended(at, b):
    """The new bytes read back as INTENDED (for the cave: the code part; the literal words are checked as words)."""
    if at == CAVE:
        code, lits = b[:CAVE_CODE_END - CAVE], b[CAVE_CODE_END - CAVE:]
        got = disasm(at, code)
        ok = [g for _, _, g in got] == INTENDED[at] and sum(s for _, s, _ in got) == len(code) \
            and lits == struct.pack('<II', PM, SETTINGS)
        return ok, [g for _, _, g in got] + ['.word 0x%08x' % x for x in struct.unpack('<%dI' % (len(lits) // 4), lits)]
    got = disasm(at, b)
    return [g for _, _, g in got] == INTENDED[at] and sum(s for _, s, _ in got) == len(b), [g for _, _, g in got]


def check_context(img_bytes, at):
    """The site sits where it should: the instructions around it are the stock ones (the site itself skipped)."""
    start, want = CONTEXT[at]
    n = {CAVE: len(CAVE_BYTES), POLL_SITE: len(POLL_BYTES), CS_ENTRY: len(CS_BYTES)}[at]
    got = disasm(start, img_bytes[start - BASE:start - BASE + 64])
    seq = []
    for addr, s, g in got:
        if at <= addr < at + n:
            if not seq or seq[-1] is not None:
                seq.append(None)
        else:
            seq.append(g)
        if len(seq) == len(want):
            break
    return seq == want, seq


def show(img):
    d = open(img, 'rb').read()
    good = True
    for pid in ORDER:
        title, eds = P[pid]
        print('== %s: %s' % (pid, title))
        for at, old_hex, new in eds:
            o = at - BASE
            old = d[o:o + len(new)]
            match = old.hex() == old_hex
            ok, got = check_intended(at, new)
            ctx, _ = check_context(d, at)
            good &= match and ok and ctx
            print('  @%08x (file 0x%05x) %d bytes  old %s  context %s  new reads as intended: %s' % (
                at, o, len(new), 'OK' if match else 'BAD (%s)' % old.hex(), 'OK' if ctx else 'BAD', 'OK' if ok else 'NO'))
            a = disasm(at, old)
            b = got
            addrs = [x[0] for x in disasm(at, new[:CAVE_CODE_END - CAVE] if at == CAVE else new)]
            for k in range(max(len(a), len(b))):
                l = '%08x: %s' % (a[k][0], a[k][2]) if k < len(a) else ''
                r = ('%08x: %s' % (addrs[k], b[k]) if k < len(addrs) else '          %s' % b[k]) if k < len(b) else ''
                print('      %-44s | %s' % (l, r))
    print('labels:', ' '.join('%s=%08x' % kv for kv in sorted(LAB.items(), key=lambda kv: kv[1])))
    print('\nall stock bytes found, all patches read as intended' if good else '\nMISMATCH')
    return good


if __name__ == '__main__':
    if '--json' in sys.argv:
        print(json.dumps({k: {'title': P[k][0], 'edits': [
            {'addr': hex(a), 'file_offset': hex(a - BASE), 'old': o, 'new': n.hex()} for a, o, n in P[k][1]]} for k in ORDER}, indent=1))
        sys.exit(0)
    sys.exit(0 if show(IMG) else 1)
