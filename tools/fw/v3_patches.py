#!/usr/bin/env python3
"""Candidate code patches for a "v3" app image (NEEO TR2 app 0.53.8). READ-ONLY.

This script does NOT build, write or serve any image. For each candidate patch it
checks that the stock bytes at the address are what we expect, then prints the old
and new instructions side by side (capstone), so a later build step can apply them
with confidence. See docs/FIRMWARE-V3.md for what each patch does and why.

usage:
  python3 tools/fw/v3_patches.py            # check + show every patch
  python3 tools/fw/v3_patches.py P1 P4      # only these
  python3 tools/fw/v3_patches.py --json     # machine-readable list (addr, file offset, old, new)
  python3 tools/fw/v3_patches.py --image data/firmware/v2/neeo_release.bin   # check against v2
  (v2 differs from stock only in the 4-byte header checksum and the ROMFS, so every site matches)

Address convention as thumbdis.py: base 0x080E0000 = file offset 0 (the 12-byte
header is part of the flashed image), so file offset = address - 0x080E0000.
Only the app image is touched; never the bootloader or recovery.
"""
import json, struct, sys
from capstone import Cs, CS_ARCH_ARM, CS_MODE_THUMB, CS_MODE_MCLASS

BASE = 0x080E0000
IMG = __import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)), '..', '..', 'data/firmware/stock/neeo_release.bin')
if '--image' in sys.argv:
    IMG = sys.argv[sys.argv.index('--image') + 1]
d = open(IMG, 'rb').read()
md = Cs(CS_ARCH_ARM, CS_MODE_THUMB | CS_MODE_MCLASS)

# ---- tiny Thumb-2 encoders (checked against capstone below) -----------------
def bl(at, target):
    """BL from address `at` to `target` (both even)."""
    off = target - (at + 4)
    assert -(1 << 24) <= off < (1 << 24) and off % 2 == 0
    S = (off >> 24) & 1
    I1 = (off >> 23) & 1; I2 = (off >> 22) & 1
    J1 = (1 ^ I1) ^ S; J2 = (1 ^ I2) ^ S
    imm10 = (off >> 12) & 0x3ff; imm11 = (off >> 1) & 0x7ff
    h1 = 0xF000 | (S << 10) | imm10
    h2 = 0xD000 | (J1 << 13) | (J2 << 11) | imm11
    return struct.pack('<HH', h1, h2)

def mov_w_imm8(rd, imm):
    """MOV.W rd, #imm for 0 <= imm <= 255 (T2, plain 8-bit immediate)."""
    assert 0 <= imm <= 255
    return struct.pack('<HH', 0xF04F, (rd << 8) | imm)

def movw(rd, imm16):
    """MOVW rd, #imm16 (T3)."""
    i = (imm16 >> 11) & 1; imm4 = imm16 >> 12; imm3 = (imm16 >> 8) & 7; imm8 = imm16 & 0xff
    return struct.pack('<HH', 0xF240 | (i << 10) | imm4, (imm3 << 12) | (rd << 8) | imm8)

def movs(rd, imm8):            # MOVS rd, #imm8 (T1)
    return struct.pack('<H', 0x2000 | (rd << 8) | imm8)

def b_cond(at, target, cond):  # B<cond> (T1), cond: 0=eq 1=ne
    off = (target - (at + 4)) // 2
    assert -128 <= off < 128
    return struct.pack('<H', 0xD000 | (cond << 8) | (off & 0xff))

NOP = b'\x00\xbf'
U32 = lambda v: struct.pack('<I', v)

# ---- the candidate patches ---------------------------------------------------
# Each: id -> (title, [(addr, expected_old_hex, new_bytes), ...])
P = {}

P['P1'] = ('ContentCollector: 300 ms sleep after every picture -> 20 ms', [
    (0x080EE16C, '4ff49670', mov_w_imm8(0, 20)),          # mov.w r0,#300 -> #20 (cyg_thread_delay ticks = ms)
])

P['P2'] = ('StateManager tick 400 -> 200 ms and run the guidata poll queue every tick (was every 2nd)', [
    (0x080EB9CE, '4ff4c870', mov_w_imm8(0, 200)),         # mov.w r0,#400 -> #200
    (0x080EB9EA, 'ced4', NOP),                             # bmi (skip odd ticks) -> nop
])

P['P2a'] = ('Conservative variant of P2: keep the 400 ms tick, only run the poll queue every tick', [
    (0x080EB9EA, 'ced4', NOP),
])

P['P3'] = ('First guidata poll after a key/command at +500 ms -> +200 ms (2.5 s and 7.5 s kept)', [
    (0x080EDC40, '4ff4fa72', mov_w_imm8(2, 200)),         # mov.w r2,#500 -> #200
])

P['P4'] = ('Round buttons: children of a button stop painting a square of the button colour', [
    # DrawIco (0x0811fdac): 'if (layer != 1) FillRect(box, bg)'  ->  never fill
    (0x0811FE20, '0bd0', b'\x0b\xe0'),                     # beq 0x0811fe3a -> b 0x0811fe3a
    # button parser (0x08126364), text label: replace setBackgroundColor(label, button.bg)
    # with SetTransparent(label) = FUN_081173f2 (sets +0xc4, which DrawLabel already honours)
    (0x0812684A, '33682046d3f814a0f3f7b0fc01463046d047',
        b'\x30\x46' + bl(0x0812684C, 0x081173F2) + NOP * 6),   # mov r0,r6 ; bl SetTransparent ; nops
    # same for secondText (r8)
    (0x081268E6, 'd8f800302046d3f814b0f3f761fc01464046d847',
        b'\x40\x46' + bl(0x081268E8, 0x081173F2) + NOP * 7),   # mov r0,r8 ; bl SetTransparent ; nops
])

P['P5'] = ('CheckBrainIpReachable: sleep 1 s only after a FAILED ping (was: also after success)', [
    (0x0810198E, '4ff47a70002139f0eefe14f0ff0401d0002ee3d1',
        b'\x00\x2e'                                   # cmp   r6,#0
        + b_cond(0x08101990, 0x081019A2, 0)           # beq   done (success: no sleep)
        + bytes.fromhex('4ff47a70')                   # mov.w r0,#1000
        + b'\x00\x21'                                 # movs  r1,#0
        + bl(0x08101998, 0x0813B774)                  # bl    cyg_thread_delay
        + b'\xe4\xb2'                                 # uxtb  r4,r4   (tries left)
        + b'\x00\x2c'                                 # cmp   r4,#0
        + b_cond(0x081019A0, 0x0810196A, 1)),         # bne   retry
])

P['P6'] = ('Reconnect: wait for StateManager ack in 50 ms steps (was 500 ms)', [
    (0x080EEA16, '4ff4fa70', mov_w_imm8(0, 50)),
])

P['P7'] = ('Idle guidata poll every 30 s -> 10 s (only matters while awake, e.g. docked)', [
    (0x080EB746, '47f23052', movw(2, 10000)),
])

# Slot rebalance, 64 MB SDRAM branch only (the 32 MB branch at 0x080ff8dc is left alone,
# so on a 32 MB board this patch does nothing). Counts appear 3 times per class:
# capacity (+0x14), free count (+0x1c) and the malloc size literal.
S32K, S139K, S300K = 0x8010, 0x21F08, 0x493F0          # slot stride = size + 16
P['P8'] = ('Slot rebalance (64 MB branch): 32k 500->250, 139k 40->80, 300k 16->24 (net -0.24 MB)', [
    (0x080FF9F2, '4ff4fa72', mov_w_imm8(2, 250)),       # 32k capacity
    (0x080FFA08, '4ff4fa73', mov_w_imm8(3, 250)),       # 32k free count
    (0x080FFC2C, '401ffa00', U32(250 * S32K)),          # 32k malloc size (was 500*0x8010)
    (0x080FFA90, '2822', movs(2, 80)),                  # 139k capacity
    (0x080FFAA2, '2823', movs(3, 80)),                  # 139k free count
    (0x080FFC44, '40d95400', U32(80 * S139K)),          # 139k malloc size
    (0x080FFADC, '1022', movs(2, 24)),                  # 300k capacity
    (0x080FFAEE, '1023', movs(3, 24)),                  # 300k free count
    (0x080FFC50, '003f4900', U32(24 * S300K)),          # 300k malloc size
])

def dis(at, b):
    out = []
    for i in md.disasm(b, at):
        out.append('%08x: %-7s %s' % (i.address, i.mnemonic, i.op_str))
    return out or ['(data) ' + b.hex()]

def check(pid):
    title, edits = P[pid]
    ok = True
    print('== %s: %s' % (pid, title))
    for at, old_hex, new in edits:
        o = at - BASE
        old = d[o:o + len(bytes.fromhex(old_hex))]
        good = old.hex() == old_hex and len(new) == len(old)
        ok &= good
        print('  @%08x (file 0x%06x) %s  %s -> %s' % (at, o, 'OK ' if good else 'BAD', old.hex(), new.hex()))
        if len(old) == 4 and at >= 0x080FFC00 and at < 0x080FFC70:   # literal words
            print('      literal 0x%x -> 0x%x' % (struct.unpack('<I', old)[0], struct.unpack('<I', new)[0]))
            continue
        a, b = dis(at, old), dis(at, new)
        for k in range(max(len(a), len(b))):
            print('      %-44s | %s' % (a[k] if k < len(a) else '', b[k] if k < len(b) else ''))
    return ok

if __name__ == '__main__':
    args = [a for a in sys.argv[1:] if not a.startswith('--') and a != IMG]
    ids = args or list(P)
    if '--json' in sys.argv:
        print(json.dumps({k: {'title': P[k][0], 'edits': [
            {'addr': hex(a), 'file_offset': hex(a - BASE), 'old': o, 'new': n.hex()} for a, o, n in P[k][1]]}
            for k in ids}, indent=1))
        sys.exit(0)
    bad = [k for k in ids if not check(k)]
    print('\nall expected stock bytes found' if not bad else '\nMISMATCH in: ' + ' '.join(bad))
    sys.exit(1 if bad else 0)
