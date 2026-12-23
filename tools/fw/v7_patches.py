#!/usr/bin/env python3
"""Code patches for a "v7" app image (NEEO TR2 app 0.53.8): the JN5168 keepalive reset only while the radio is on.
READ-ONLY.

This script does NOT build, write or serve any image. It lists the v7 patch bytes, checks the stock bytes at every site
and prints old and new instructions side by side (capstone). build_v7.py and verify_v7.py import P / edits() from here.
See docs/FIRMWARE-V7.md for the findings behind it.

The idea, in short:
  * The JnAsyncHandler thread (0x08105EDC, "JNASYNC") runs check_keepalive inline on every loop: if more than 9 s have
    passed since the JN last sent keepalive message 0xd (time in 0x20001D8C), it logs "Keepalive timeout, resetting JN"
    and pulses the JN reset line (0x08106ADC). With the brain unplugged the JN never sends one, so this fires ~every 10 s
    while the STM32 is awake (docked included).
  * The byte 0x20000369 is the SixLoWpanService "enabled" flag: 1 at boot (.data), set to (SIXLOWPAN_ENABLE == "true")
    on every settings change (0x08102054; gui_xml <appConfig neeolink=...> writes that setting), forced to 1 by
    StartPairing (0x080EF17A). Stock only uses it to report the 6LoWPAN link state.
  * P17 rewrites the 8 bytes before the stock `ble` at 0x08105F50: load the flag (through the function's own literal
    0x20000360 at 0x08106250, + 9), then branch to the cave. P16 (the cave, over the unused head of __aeabi_l2f) goes
    straight to the stock "no timeout" path 0x08105F6E when the flag is 0; otherwise it does the stock
    `ldr r3,[sp,#0x30]; ldr r2,[r5]; subs r3,r3,r2; cmp r3,#9` and returns to the stock `ble` at 0x08105F50, so with the
    flag 1 the registers and flags at the ble, and everything after it, are exactly stock.

usage:
  python3 tools/fw/v7_patches.py                 # check + show every patch against stock
  python3 tools/fw/v7_patches.py --image data/firmware/v6/neeo_release.bin
  python3 tools/fw/v7_patches.py --json

Address convention as thumbdis.py / v3_patches.py: file offset = address - 0x080E0000.
"""
import json, struct, sys
from capstone import Cs, CS_ARCH_ARM, CS_MODE_THUMB, CS_MODE_MCLASS

BASE = 0x080E0000
IMG = __import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)), '..', '..', 'data/firmware/stock/neeo_release.bin')
if '--image' in sys.argv:
    IMG = sys.argv[sys.argv.index('--image') + 1]

# ---- sites -------------------------------------------------------------------
JNASYNC = 0x08105EDC         # JnAsyncHandler thread entry (pointer at 0x081068E0, created by 0x08106858)
SITE = 0x08105F48            # ldr r3,[sp,#0x30]; ldr r2,[r5]; subs r3,r3,r2; cmp r3,#9   (8 bytes replaced)
BLE = 0x08105F50             # ble 0x08105F6E: the stock keepalive test, kept
TIMEOUT = 0x08105F52         # stock timeout path: log "Keepalive timeout, resetting JN", reset the JN, restart the timer
NO_TIMEOUT = 0x08105F6E      # stock no-timeout path: ImAlive (SW watchdog) then wait for the next JN message
LIT_360 = 0x08106250         # the function's literal pool word 0x20000360 (stock, used by ldr r3 at 0x08106020)
FLAG = 0x20000369            # SixLoWpanService enabled flag = LIT_360 + 9
CAVE = 0x0815B514            # __aeabi_l2f entry (libgcc), unreferenced; its tail 0x0815B528 is shared with __aeabi_ul2f
CAVE_END = 0x0815B528        # first byte still used (reached by __aeabi_ul2f's `b 0x0815B528`)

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

def cbz(at, target, rn):                                   # CBZ (forward only, 0..126)
    off = target - (at + 4); assert off % 2 == 0 and 0 <= off <= 126 and rn < 8
    return struct.pack('<H', 0xB100 | (((off >> 6) & 1) << 9) | (((off >> 1) & 0x1F) << 3) | rn)

def ldr_lit(at, target, rt):                               # LDR rt,[pc,#imm] (T1)
    base = (at + 4) & ~3; off = target - base; assert off % 4 == 0 and 0 <= off < 1024 and rt < 8
    return struct.pack('<H', 0x4800 | (rt << 8) | (off >> 2))

def ldrb_imm(rt, rn, imm): assert imm < 32; return struct.pack('<H', 0x7800 | (imm << 6) | (rn << 3) | rt)  # LDRB (T1)
def ldr_sp(rt, imm): assert imm % 4 == 0 and imm < 1024; return struct.pack('<H', 0x9800 | (rt << 8) | (imm >> 2))  # LDR rt,[sp,#imm]
def ldr_imm(rt, rn, imm): assert imm % 4 == 0 and imm < 128; return struct.pack('<H', 0x6800 | ((imm >> 2) << 6) | (rn << 3) | rt)
def subs_reg(rd, rn, rm): return struct.pack('<H', 0x1A00 | (rm << 6) | (rn << 3) | rd)  # SUBS (T1)
def cmp_imm(rn, imm): return struct.pack('<H', 0x2800 | (rn << 8) | imm)              # CMP (T1)
NOP = b'\x00\xbf'


def cave():
    """Assemble P16 at CAVE. Entered from P17 with r2 = the flag byte; sp, r5 as in the stock loop."""
    lab = {}
    for _ in range(2):
        out = bytearray(); at = lambda: CAVE + len(out)
        emit = out.extend
        lab['C'] = at()
        emit(ldr_sp(3, 0x30))                          # r3 = now (seconds), as stock 0x08105F48
        emit(cbz(at(), lab.get('OFF', at() + 14), 2))  # flag 0: radio off, no keepalive check
        emit(ldr_imm(2, 5, 0))                         # r2 = last keepalive time, as stock 0x08105F4A
        emit(subs_reg(3, 3, 2))                        # as stock 0x08105F4C
        emit(cmp_imm(3, 9))                            # as stock 0x08105F4E
        emit(b_w(at(), BLE))                           # back to the stock `ble`: stock registers and flags
        lab['OFF'] = at()
        emit(b_w(at(), NO_TIMEOUT))                    # the stock no-timeout path (ImAlive next)
        emit(NOP)                                      # pad to CAVE_END: the rest of __aeabi_l2f's head
    assert CAVE + len(out) == CAVE_END, hex(CAVE + len(out))
    return bytes(out), lab


CAVE_BYTES, LAB = cave()
SITE_BYTES = ldr_lit(SITE, LIT_360, 2) + ldrb_imm(2, 2, FLAG - 0x20000360) + b_w(SITE + 4, LAB['C'])

# id -> (title, [(addr, expected stock hex, new bytes), ...])
P = {
    'P16': ('Code for P17, over the unused head of __aeabi_l2f (libgcc)', [
        (CAVE, '50ea0102 08bf 7047 11f00043 02d5 4042 61eb4101'.replace(' ', ''), CAVE_BYTES)]),
    'P17': ('check_keepalive: skip the JN keepalive test (no reset) while the 6LoWPAN flag 0x20000369 is 0', [
        (SITE, '0c9b 2a68 9b1a 092b'.replace(' ', ''), SITE_BYTES)]),
}
ORDER = ['P16', 'P17']

# what each site must disassemble to (capstone text)
INTENDED = {
    CAVE: ['ldr r3, [sp, #0x30]', 'cbz r2, #0x%x' % LAB['OFF'], 'ldr r2, [r5]', 'subs r3, r3, r2', 'cmp r3, #9',
           'b.w #0x%x' % BLE, 'b.w #0x%x' % NO_TIMEOUT, 'nop'],
    SITE: ['ldr r2, [pc, #0x%x]' % (LIT_360 - ((SITE + 4) & ~3)), 'ldrb r2, [r2, #9]', 'b.w #0x%x' % CAVE],
}
# the instructions around each site, stock and patched alike (proves the site is the one meant); None = the site
CONTEXT = {
    SITE: (0x08105F3C, ['bl #0x813b688', 'mov r1, r6', 'add r0, sp, #0x30', 'bl #0x8147ba8', None,
                        'ble #0x%x' % NO_TIMEOUT, 'ldr r1, [pc, #0x2dc]', 'ldr r3, [pc, #0x2dc]']),
    CAVE: (0x0815B504, ['orrs.w r2, r0, r1', 'it eq', 'bxeq lr', 'mov.w r3, #0', 'b #0x815b528', 'nop', None,
                        'movs.w ip, r1']),
}


def _check_patch_table():
    """The stock hex above really is stock (fails loudly at import otherwise)."""
    d = open(__import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)), '..', '..', 'data/firmware/stock/neeo_release.bin'), 'rb').read()
    for pid in ORDER:
        for at, old, new in P[pid][1]:
            assert len(bytes.fromhex(old)) == len(new), f'{pid}: length'
            assert d[at - BASE:at - BASE + len(new)].hex() == old, f'{pid} @{at:#x}: stock is {d[at - BASE:at - BASE + len(new)].hex()}'
    assert struct.unpack_from('<I', d, LIT_360 - BASE)[0] == FLAG - 9, 'literal 0x08106250 is not 0x20000360'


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
    got = disasm(at, b)
    return [g for _, _, g in got] == INTENDED[at] and sum(s for _, s, _ in got) == len(b), [g for _, _, g in got]


def check_context(img_bytes, at):
    """The site sits where it should: the instructions around it are the stock ones (the site itself skipped)."""
    start, want = CONTEXT[at]
    n = len(P['P16'][1][0][2]) if at == CAVE else len(SITE_BYTES)
    got = disasm(start, img_bytes[start - BASE:start - BASE + 64])
    seq, a = [], start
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
            b = disasm(at, new)
            for k in range(max(len(a), len(b))):
                l = '%08x: %s' % (a[k][0], a[k][2]) if k < len(a) else ''
                r = '%08x: %s' % (b[k][0], b[k][2]) if k < len(b) else ''
                print('      %-40s | %s' % (l, r))
    print('labels:', ' '.join('%s=%08x' % kv for kv in sorted(LAB.items(), key=lambda kv: kv[1])))
    print('\nall stock bytes found, all patches read as intended' if good else '\nMISMATCH')
    return good


if __name__ == '__main__':
    if '--json' in sys.argv:
        print(json.dumps({k: {'title': P[k][0], 'edits': [
            {'addr': hex(a), 'file_offset': hex(a - BASE), 'old': o, 'new': n.hex()} for a, o, n in P[k][1]]} for k in ORDER}, indent=1))
        sys.exit(0)
    sys.exit(0 if show(IMG) else 1)
