#!/usr/bin/env python3
"""List direct BL/B.W callers of functions in neeo_release.bin (0.53.8), and
literal-pool words that point at them (vtables, callback tables).

usage: callers.py 0x080ec118 [0x... ...]
Same address convention as thumbdis.py (base 0x080E0000, file offset 0 = header).
"""
import struct, sys
BASE = 0x080E0000
d = open(__import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)), '..', '..', 'data/firmware/stock/neeo_release.bin'), 'rb').read()
CODE_END = 0x0816CE28  # ROMFS starts here

def t32_target(a):
    o = a - BASE
    h1, h2 = struct.unpack_from('<HH', d, o)
    if (h1 & 0xf800) != 0xf000 or (h2 & 0x8000) != 0x8000:
        return None, None
    S = (h1 >> 10) & 1; imm10 = h1 & 0x3ff
    J1 = (h2 >> 13) & 1; J2 = (h2 >> 11) & 1; imm11 = h2 & 0x7ff
    I1 = 1 ^ (J1 ^ S); I2 = 1 ^ (J2 ^ S)
    off = (S << 24) | (I1 << 23) | (I2 << 22) | (imm10 << 12) | (imm11 << 1)
    if S:
        off -= 1 << 25
    kind = 'bl' if (h2 & 0xd000) == 0xd000 else ('b.w' if (h2 & 0xd000) == 0x9000 else None)
    return kind, a + 4 + off

def callers(t):
    out = []
    for a in range(BASE, CODE_END - 4, 2):
        k, tgt = t32_target(a)
        if k and tgt == t:
            out.append((k, a))
    ptrs = [BASE + i for i in range(0, len(d) - 3, 2) if struct.unpack_from('<I', d, i)[0] == (t | 1)]
    return out, ptrs

if __name__ == '__main__':
    for x in sys.argv[1:]:
        t = int(x, 16)
        c, p = callers(t)
        print(hex(t), ' '.join('%s@%x' % (k, a) for k, a in c), '| ptr@', ' '.join(hex(a) for a in p))
