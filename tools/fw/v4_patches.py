#!/usr/bin/env python3
"""Code patches for a "v4" app image (NEEO TR2 app 0.53.8): see-through native widgets. READ-ONLY.

This script does NOT build, write or serve any image. It assembles the v4 patch bytes, checks the stock bytes at every
site and prints old and new instructions side by side (capstone). build_v4.py imports P / EDITS from here.
See docs/FIRMWARE-V4.md for the findings behind it.

The idea, in short:
  * A "see-through" colour is any ARGB value whose alpha byte is 0 and which is not 0 itself: 0x00000001..0x00FFFFFF,
    written "#00RRGGBB" with RRGGBB != 000000 in gui_xml, e.g. backgroundColor="#00000001". "#00000000" stays what it is
    in stock (the value 0 also means "no colour given", and the stock brain gui and the firmware's layer-1 clear rely on
    it), so it still fills black.
  * P10 FillRect (canvas vtable +8, 0x08120C96) and P11 the rounded box (0x08121602, button backgrounds) paint nothing
    for a see-through colour. Every other colour, 0 included, runs the stock code unchanged.
  * P12 the per-widget "do I draw?" check (0x0811A27C, dirty path only): a widget whose backgroundColor or
    activeBackgroundColor is see-through does not repaint alone when it becomes dirty (the stock engine repaints only
    the dirty widget, over its own old pixels). Instead it asks for the firmware's own full redraw (Manager+0x9C8, the
    flag RequestRedrawAll 0x08117DFC sets) and draws in the next frame, where the whole screen is drawn back to front,
    so the picture under it is drawn first.
  * P9 is the code all three jump to, placed over __aeabi_ul2d / __aeabi_l2d (0x0815AC78..0x0815ACE3, libgcc), which
    nothing in the image calls: no BL/B/B.W/Bcc/CBZ to either entry, no pointer word, no MOVW of the address.

usage:
  python3 tools/fw/v4_patches.py                 # check + show every patch against stock
  python3 tools/fw/v4_patches.py --image data/firmware/v3/neeo_release.bin
  python3 tools/fw/v4_patches.py --json

Address convention as thumbdis.py / v3_patches.py: file offset = address - 0x080E0000.
"""
import json, struct, sys
from capstone import Cs, CS_ARCH_ARM, CS_MODE_THUMB, CS_MODE_MCLASS

BASE = 0x080E0000
IMG = __import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)), '..', '..', 'data/firmware/stock/neeo_release.bin')
if '--image' in sys.argv:
    IMG = sys.argv[sys.argv.index('--image') + 1]

# ---- sites -------------------------------------------------------------------
FILLRECT = 0x08120C96        # canvas FillRect(this, x, y, w, h, colour): push.w {r0-r3,r4-sl,lr}
RBOX = 0x08121602            # rounded box (button background): push.w {r4-fp,lr}
DIRTY = 0x0811A294           # FUN_0811A27C dirty path: ldrb.w r0,[r0,#0x73]; strb.w r2,[r3,#0x73]; bx lr
CAVE = 0x0815AC78            # __aeabi_ul2d + __aeabi_l2d, unreferenced
CAVE_END = 0x0815ACE4        # next function (__aeabi_dmul) starts here
MANAGER_PTR = 0x20002240     # GUI Manager singleton (FUN_08117D94 returns *0x20002240)
REDRAW_ALL = 0x9C8           # Manager+0x9C8: FUN_081195A0 turns it into the full-redraw flag 0x20002280

# ---- tiny Thumb-2 encoders (every result is checked against capstone below) -----
def _t4(at, target, bl):
    if target is None: return b'\0' * 4
    off = target - (at + 4)
    assert -(1 << 24) <= off < (1 << 24) and off % 2 == 0
    S = (off >> 24) & 1; I1 = (off >> 23) & 1; I2 = (off >> 22) & 1
    J1 = (1 ^ I1) ^ S; J2 = (1 ^ I2) ^ S
    h1 = 0xF000 | (S << 10) | ((off >> 12) & 0x3FF)
    h2 = (0xD000 if bl else 0x9000) | (J1 << 13) | (J2 << 11) | ((off >> 1) & 0x7FF)
    return struct.pack('<HH', h1, h2)

def b_w(at, target): return _t4(at, target, False)        # B.W (T4)

def b_cond(at, target, cond):                              # B<c> (T1); 0 eq, 1 ne
    if target is None: return b'\0' * 2
    off = target - (at + 4); assert off % 2 == 0 and -256 <= off < 256
    return struct.pack('<H', 0xD000 | (cond << 8) | ((off >> 1) & 0xFF))

def cbz(at, target, rn, nz=False):                         # CBZ / CBNZ (forward only, 0..126)
    if target is None: return b'\0' * 2
    off = target - (at + 4); assert off % 2 == 0 and 0 <= off <= 126 and rn < 8
    return struct.pack('<H', (0xB900 if nz else 0xB100) | (((off >> 6) & 1) << 9) | (((off >> 1) & 0x1F) << 3) | rn)

def ldr_lit(at, target, rt):                               # LDR rt,[pc,#imm] (T1)
    if target is None: return b'\0' * 2
    base = (at + 4) & ~3; off = target - base; assert off % 4 == 0 and 0 <= off < 1024 and rt < 8
    return struct.pack('<H', 0x4800 | (rt << 8) | (off >> 2))

def ldr_imm(rt, rn, imm):                                  # LDR rt,[rn,#imm] (T1)
    assert imm % 4 == 0 and imm < 128; return struct.pack('<H', 0x6800 | ((imm >> 2) << 6) | (rn << 3) | rt)

def lsrs(rd, rm, sh): return struct.pack('<H', 0x0800 | (sh << 6) | (rm << 3) | rd)   # LSRS (T1)
def movs(rd, imm): return struct.pack('<H', 0x2000 | (rd << 8) | imm)               # MOVS (T1)
def ldrb_w(rt, rn, imm): return struct.pack('<HH', 0xF890 | rn, (rt << 12) | imm)   # LDRB.W (T2)
def strb_w(rt, rn, imm): return struct.pack('<HH', 0xF880 | rn, (rt << 12) | imm)   # STRB.W (T2)
LDR_IP_SP4 = struct.pack('<HH', 0xF8DD, 0xC004)            # ldr.w ip, [sp, #4]
TST_IP_ALPHA = struct.pack('<HH', 0xF01C, 0x4F7F)          # tst.w ip, #0xff000000
CMP_IP_0 = struct.pack('<HH', 0xF1BC, 0x0F00)              # cmp.w ip, #0
BX_LR = b'\x70\x47'
NOP = b'\x00\xbf'
PUSH_FILLRECT = bytes.fromhex('2de9ff47')                  # push.w {r0, r1, r2, r3, r4, r5, r6, r7, r8, sb, sl, lr}
PUSH_RBOX = bytes.fromhex('2de9f04f')                      # push.w {r4, r5, r6, r7, r8, sb, sl, fp, lr}


def cave():
    """Assemble P9 at CAVE. Returns (bytes, labels). Two passes so forward labels resolve."""
    lab = {}
    for _ in range(2):
        out = bytearray(); at = lambda: CAVE + len(out)
        def emit(b): out.extend(b)
        L = lambda n: lab.get(n)                    # pass 1: None (placeholder of the right size)
        # C1: FillRect entry. Colour = 6th argument = [sp, #4] on entry.
        lab['C1'] = at()
        emit(LDR_IP_SP4); emit(TST_IP_ALPHA)
        emit(b_cond(at(), L('C1go'), 1))             # alpha != 0: stock code
        emit(CMP_IP_0)
        emit(b_cond(at(), L('RET'), 1))              # alpha 0 and colour != 0: see-through, paint nothing
        lab['C1go'] = at()
        emit(PUSH_FILLRECT); emit(b_w(at(), FILLRECT + 4))
        # C2: rounded box entry. Colour = 6th argument = [sp, #4] on entry.
        lab['C2'] = at()
        emit(LDR_IP_SP4); emit(TST_IP_ALPHA)
        emit(b_cond(at(), L('C2go'), 1))
        emit(CMP_IP_0)
        emit(b_cond(at(), L('RET'), 1))
        lab['C2go'] = at()
        emit(PUSH_RBOX); emit(b_w(at(), RBOX + 4))
        # C3: dirty path of FUN_0811A27C. On entry r3 = widget, r2 = 0; only r0, r2, r3 and flags may change
        # (the stock function touches nothing else, so callers may rely on r1 and ip surviving).
        lab['C3'] = at()
        emit(ldrb_w(0, 3, 0x73))                     # r0 = dirty byte (the stock return value)
        emit(strb_w(2, 3, 0x73))                     # clear it (r2 = 0), as stock
        emit(cbz(at(), L('RET'), 0))                 # not dirty: return 0
        emit(ldr_imm(2, 3, 0x34))                    # backgroundColor
        emit(cbz(at(), L('C3b'), 2))
        emit(lsrs(2, 2, 24))
        emit(b_cond(at(), L('DEFER'), 0))            # alpha 0, colour != 0: see-through
        lab['C3b'] = at()
        emit(ldr_imm(2, 3, 0x38))                    # activeBackgroundColor
        emit(cbz(at(), L('RET'), 2))
        emit(lsrs(2, 2, 24))
        emit(b_cond(at(), L('RET'), 1))              # opaque: return the dirty byte, as stock
        lab['DEFER'] = at()
        emit(ldr_lit(at(), L('LIT'), 2))             # r2 = &Manager
        emit(ldr_imm(2, 2, 0))                       # r2 = Manager
        emit(cbz(at(), L('RET'), 2))                 # no Manager: behave as stock
        emit(movs(0, 1)); emit(strb_w(0, 2, REDRAW_ALL))   # Manager->redrawAll = 1 (as FUN_08117DFC)
        emit(movs(0, 0))                             # and do not draw now
        lab['RET'] = at()
        emit(BX_LR)
        if at() % 4: emit(NOP)
        lab['LIT'] = at()
        emit(struct.pack('<I', MANAGER_PTR))
    assert CAVE + len(out) <= CAVE_END
    return bytes(out), lab


CAVE_BYTES, LAB = cave()

# id -> (title, [(addr, expected stock hex, new bytes), ...])
P = {
    'P9': ('Code for P10 to P12, over the unused __aeabi_ul2d / __aeabi_l2d', [
        (CAVE, None, CAVE_BYTES)]),
    'P10': ('FillRect: a see-through colour paints nothing', [
        (FILLRECT, '2de9ff47', b_w(FILLRECT, LAB['C1']))]),
    'P11': ('Rounded box (button background): a see-through colour paints nothing', [
        (RBOX, '2de9f04f', b_w(RBOX, LAB['C2']))]),
    'P12': ('Dirty widget with a see-through background: full redraw next frame instead of repainting alone', [
        (DIRTY, '90f87300', b_w(DIRTY, LAB['C3']))]),
}


def _stock_cave():
    d = open(__import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)), '..', '..', 'data/firmware/stock/neeo_release.bin'), 'rb').read()
    return d[CAVE - BASE:CAVE - BASE + len(CAVE_BYTES)].hex()


P['P9'] = (P['P9'][0], [(CAVE, _stock_cave(), CAVE_BYTES)])
ORDER = ['P9', 'P10', 'P11', 'P12']

# what each site must disassemble to (capstone text), for verify_v4.py
INTENDED = {
    FILLRECT: ['b.w #0x%x' % LAB['C1']],
    RBOX: ['b.w #0x%x' % LAB['C2']],
    DIRTY: ['b.w #0x%x' % LAB['C3']],
    CAVE: [
        'ldr.w ip, [sp, #4]', 'tst.w ip, #-0x1000000', 'bne #0x%x' % LAB['C1go'], 'cmp.w ip, #0', 'bne #0x%x' % LAB['RET'],
        'push.w {r0, r1, r2, r3, r4, r5, r6, r7, r8, sb, sl, lr}', 'b.w #0x%x' % (FILLRECT + 4),
        'ldr.w ip, [sp, #4]', 'tst.w ip, #-0x1000000', 'bne #0x%x' % LAB['C2go'], 'cmp.w ip, #0', 'bne #0x%x' % LAB['RET'],
        'push.w {r4, r5, r6, r7, r8, sb, sl, fp, lr}', 'b.w #0x%x' % (RBOX + 4),
        'ldrb.w r0, [r3, #0x73]', 'strb.w r2, [r3, #0x73]', 'cbz r0, #0x%x' % LAB['RET'],
        'ldr r2, [r3, #0x34]', 'cbz r2, #0x%x' % LAB['C3b'], 'lsrs r2, r2, #0x18', 'beq #0x%x' % LAB['DEFER'],
        'ldr r2, [r3, #0x38]', 'cbz r2, #0x%x' % LAB['RET'], 'lsrs r2, r2, #0x18', 'bne #0x%x' % LAB['RET'],
        'ldr r2, [pc, #0x%x]' % (LAB['LIT'] - ((LAB['DEFER'] + 4) & ~3)), 'ldr r2, [r2]', 'cbz r2, #0x%x' % LAB['RET'],
        'movs r0, #1', 'strb.w r0, [r2, #0x9c8]', 'movs r0, #0', 'bx lr',
    ] + (['nop'] if LAB['LIT'] - LAB['RET'] == 4 else []),
}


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
    """The new bytes at `at` read back as INTENDED[at] (code part) and, for the cave, end with the literal."""
    want = INTENDED[at]
    code = b if at != CAVE else b[:LAB['LIT'] - CAVE]
    got = disasm(at, code)
    ok = [g for _, _, g in got] == want and sum(s for _, s, _ in got) == len(code)
    if at == CAVE:
        ok = ok and b[LAB['LIT'] - CAVE:] == struct.pack('<I', MANAGER_PTR)
    return ok, [g for _, _, g in got]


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
            good &= match and ok
            print('  @%08x (file 0x%05x) %d bytes  old %s  new reads as intended: %s' % (at, o, len(new), 'OK' if match else 'BAD', 'OK' if ok else 'NO'))
            a = [g for _, _, g in disasm(at, old)]
            for k in range(max(len(a), len(got))):
                print('      %-46s | %s' % (a[k] if k < len(a) else '', got[k] if k < len(got) else ''))
    print('labels:', ' '.join('%s=%08x' % kv for kv in sorted(LAB.items(), key=lambda kv: kv[1])))
    print('\nall stock bytes found, all patches read as intended' if good else '\nMISMATCH')
    return good


if __name__ == '__main__':
    if '--json' in sys.argv:
        print(json.dumps({k: {'title': P[k][0], 'edits': [
            {'addr': hex(a), 'file_offset': hex(a - BASE), 'old': o, 'new': n.hex()} for a, o, n in P[k][1]]} for k in ORDER}, indent=1))
        sys.exit(0)
    sys.exit(0 if show(IMG) else 1)
