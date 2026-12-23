#!/usr/bin/env python3
"""Annotate a Ghidra decompile dump of neeo_release.bin (0.53.8).

Ghidra leaves literal-pool loads as DAT_xxxxxxxx. This replaces each with
DAT_xxxxxxxx/*=0xVALUE "string"*/ when the literal points at a C string,
or /*=0xVALUE*/ otherwise, and FUN_ names with known names (names.txt: addr name).

usage: annotate_c.py all.c [image] > all_ann.c
Image base 0x080E0000, file offset 0 = the 12-byte header (same as thumbdis.py).
"""
import re, struct, sys
BASE = 0x080E0000
src = sys.argv[1]
img = sys.argv[2] if len(sys.argv) > 2 else __import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)), '..', '..', 'data/firmware/stock/neeo_release.bin')
d = open(img, 'rb').read()

def cstr(a):
    o = a - BASE
    if 0 <= o < len(d):
        e = d.find(b'\0', o)
        s = d[o:e]
        if 0 < len(s) < 100 and all(32 <= c < 127 for c in s):
            return s.decode()

def lit(m):
    a = int(m.group(1), 16)
    o = a - BASE
    if not (0 <= o <= len(d) - 4):
        return m.group(0)
    v = struct.unpack_from('<I', d, o)[0]
    s = cstr(v)
    if s:
        return '%s/*"%s"*/' % (m.group(0), s.replace('*/', '* /'))
    return '%s/*=0x%x*/' % (m.group(0), v)

out = re.sub(r'\bDAT_(0[0-9a-f]{7})\b', lit, open(src).read())
out = re.sub(r'\bs_\w+_(0[0-9a-f]{7})\b', lambda m: '%s/*"%s"*/' % (m.group(0), (cstr(int(m.group(1), 16)) or '?')), out)
sys.stdout.write(out)
