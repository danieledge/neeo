"""NEEO TR2 bitmap font (.font / .font.gz): parser (as the firmware's GUIFont loader @0x08123b1e reads it),
builders (text from a TTF, icons from coverage bitmaps, discs) and a renderer that lays text out the way the
firmware does (width @0x08123a24, advance/kerning @0x0812399e). Offline tool. Big-endian file.

 0 u16 n glyphs      2 u16 row count (all glyphs)   4 u16 nominal size   6 u16 spacing unit `sp`
 8 u16 index offset (20)   10 u32 width table offset   14 u32 kerning index offset   18 u16 number of kerning triples
 index: n x (u16 code point, u32 bitmap offset)   kerning index: n x u16 (0xFFFF = none)   bitmaps (w*h bytes, 8-bit
 coverage, rows)   width table (n bytes)   kerning triples (first glyph, second glyph, s8 adjust).
Firmware layout: a space advances 2*sp and is never drawn; any other glyph advances its width; between two characters
sp (+ kerning adjust) is added; a missing glyph is drawn as nothing and is as wide as '_' or 3*sp.
"""
import struct, zlib, gzip


def parse(d: bytes):
    n, h, size, sp, idx = struct.unpack_from('>HHHHH', d, 0)
    woff, koff = struct.unpack_from('>II', d, 10)
    kn = struct.unpack_from('>H', d, 18)[0]
    base = koff + 2 * n
    if not (idx + 6 * n <= len(d) and koff + 2 * n <= len(d) and woff + n + 3 * kn <= len(d)):
        raise ValueError('font tables outside the file')
    glyphs, order = {}, []
    for i in range(n):
        cp, off = struct.unpack_from('>HI', d, idx + 6 * i)
        w = d[woff + i]
        if base + off + w * h > woff:
            raise ValueError(f'glyph {cp:04x} bitmap runs into the width table')
        if cp in glyphs:
            raise ValueError(f'duplicate code point {cp:04x}')
        glyphs[cp] = (w, d[base + off:base + off + w * h])
        order.append(cp)
    kidx = struct.unpack_from('>%dH' % n, d, koff)
    kern, tri = {}, d[woff + n:woff + n + 3 * kn]
    for i in range(n):  # the firmware's own walk: from kidx[i], while the triple's first byte is i
        p = kidx[i]
        if not kn or p == 0xFFFF:
            continue
        while p + 3 <= len(tri) and tri[p] == i:
            if tri[p + 1] < n:
                kern.setdefault((order[i], order[tri[p + 1]]), struct.unpack_from('b', tri, p + 2)[0])
            p += 3
        if p + 3 > len(tri) and len(tri) and tri[-3] == i:
            kern['open-ended'] = kern.get('open-ended', 0) + 1  # the last list has no closing triple (stock fonts do this)
    return dict(n=n, h=h, size=size, sp=sp, kn=kn, glyphs=glyphs, order=order, kidx=kidx, kern=kern, raw=len(d), raw_kern=tri)


def pack(glyphs, h, size, sp, first_kern=None):
    """glyphs: [(code point, width, bitmap bytes)]. Kerning: none (count 0, index all 0xFFFF), or `first_kern` = one
    adjust added after glyph 0 whatever follows: triples (0, j, adjust) for every j, so the firmware's scan
    (0x0812399e: walk the triples while their first byte is this glyph) always finds its pair; a (0xFF, 0xFF, 0)
    triple closes the list."""
    n = len(glyphs)
    idx, kidx = 20, 20 + 6 * n
    ents, data = b'', b''
    for cp, w, b in glyphs:
        if not (0 <= w <= 255 and len(b) == w * h and 0 < cp <= 0xFFFF):
            raise ValueError(f'bad glyph {cp:04x}')
        ents += struct.pack('>HI', cp, len(data))
        data += b
    woff = kidx + 2 * n + len(data)
    ktab, tri = b'\xff\xff' * n, b''
    if first_kern:
        assert n < 255 and -128 <= first_kern <= 127
        ktab = b'\x00\x00' + b'\xff\xff' * (n - 1)
        tri = b''.join(struct.pack('BBb', 0, j, first_kern) for j in range(n)) + b'\xff\xff\x00'
    return struct.pack('>HHHHH', n, h, size, sp, idx) + struct.pack('>IIH', woff, kidx, len(tri) // 3) + ents + ktab + data + bytes(w for _, w, _ in glyphs) + tri


def gz_like_stock(raw: bytes, name: str, mtime: int) -> bytes:
    """gzip with the same header shape as the stock files: deflate, FNAME set, XFL 0, OS 3 (Unix)."""
    c = zlib.compressobj(9, zlib.DEFLATED, -15, 9)
    body = c.compress(raw) + c.flush()
    out = b'\x1f\x8b\x08\x08' + struct.pack('<I', mtime) + b'\x00\x03' + name.encode() + b'\0' + body + struct.pack('<II', zlib.crc32(raw), len(raw) & 0xFFFFFFFF)
    assert gzip.decompress(out) == raw
    return out


def text_font(ttf, px, cps=range(0x20, 0x7F)):
    """A text face. Box: px+2 rows, baseline at 0.8 of it (the stock faces' proportions). The side bearings are kept
    inside each bitmap (bitmap width = advance - sp, the sp taken off the two sides in the split that widens fewest
    glyphs), so the firmware's fixed gap `sp` restores the true advance and no kerning table is needed.
    A space is 2*sp + the sp after it = 3*sp."""
    from PIL import Image, ImageFont, ImageDraw
    f = ImageFont.truetype(ttf, px)
    h = px + 2
    base = round(0.8 * h)
    def ink(ch, pad=8):
        # the real ink box (getbbox gives the advance box): draw on a roomy canvas and look
        im = Image.new('L', (round(f.getlength(ch)) + 2 * pad, h + 2 * pad), 0)
        ImageDraw.Draw(im).text((pad, pad + base), ch, font=f, fill=255, anchor='ls')
        box = im.getbbox()
        return (box[0] - pad, box[1] - pad - base, box[2] - pad, box[3] - pad - base) if box else (0, 0, 0, 0)

    def make(cl, sp):
        # each bitmap covers the pen range [cl, advance - (sp - cl)); a glyph whose ink does not fit is widened
        glyphs, clipped, widened = [], [], 0
        for cp in cps:
            ch = chr(cp)
            if ch == ' ':
                glyphs.append((cp, 0, b''))  # as stock: present, zero wide
                continue
            adv = round(f.getlength(ch))
            l, t, r, b = ink(ch)                     # ink box relative to the pen and the baseline
            x0 = max(0, cl - l) - cl              # where the pen sits in the bitmap (shifted right if ink would be cut)
            w = max(1, adv - sp, r + x0)          # never cut ink on the right
            widened += w - max(1, adv - sp)
            if base + t < 0 or base + b > h:
                clipped.append(ch)
            im = Image.new('L', (w, h), 0)
            ImageDraw.Draw(im).text((x0, base), ch, font=f, fill=255, anchor='ls')
            glyphs.append((cp, w, im.tobytes()))
        return widened, cl, glyphs, clipped
    best = None
    for sp in (1, 2, 3):                                   # the gap that has to widen the fewest glyphs
        for c in range(sp + 1):
            m = make(c, sp) + (sp,)
            if best is None or m[0] < best[0]:
                best = m
    widened, cl, glyphs, clipped, sp = best
    # a space is 2*sp, plus the sp after it, plus this adjust (kerning after glyph 0 = the space): the TTF's own width
    space = round(f.getlength(' '))
    k = space - 3 * sp
    assert glyphs[0][0] == 0x20
    return pack(glyphs, h, px, sp, first_kern=k), dict(h=h, base=base, sp=sp, crop_left=cl, widened_px=widened, space=space, space_kern=k, clipped=clipped)


def icon_font(bitmaps, z, base_cp, sp=None):
    """bitmaps: z*z coverage squares. Box z+1 rows (as stock: 58 -> 59, 30 -> 31), every glyph z wide."""
    glyphs = [(base_cp + i, z, bytes(b) + bytes(z)) for i, b in enumerate(bitmaps)]
    return pack(glyphs, z + 1, z, sp or max(1, round(z / 11)))


def disc_font(diams, base_cp):
    """Solid anti-aliased discs, one glyph a diameter, centred in a box as high as the largest."""
    from PIL import Image, ImageDraw
    h = max(diams) + 1
    glyphs = []
    for i, dm in enumerate(diams):
        s = 8
        big = Image.new('L', (dm * s, dm * s), 0)
        ImageDraw.Draw(big).ellipse((0, 0, dm * s - 1, dm * s - 1), fill=255)
        sm = big.resize((dm, dm), Image.LANCZOS)
        im = Image.new('L', (dm, h), 0)
        im.paste(sm, (0, (h - 1 - dm) // 2))
        glyphs.append((base_cp + i, dm, im.tobytes()))
    return pack(glyphs, h, max(diams), 2)


def layout(font, text):
    """[(x, code point)] and the total width, exactly as the firmware measures (0x08123a24)."""
    g, sp, x, out = font['glyphs'], font['sp'], 0, []
    cps = [ord(c) for c in text]
    for i, cp in enumerate(cps):
        if cp == 0x20:
            x += 2 * sp
        else:
            if cp in g:
                out.append((x, cp))
                x += g[cp][0]
            else:
                x += g[0x5F][0] if 0x5F in g else 3 * sp
        if i + 1 < len(cps):
            x += sp + (font['kern'].get((cp, cps[i + 1]), 0) if font['kn'] and cp in g and cps[i + 1] in g else 0)
    return out, x


def draw(im, font, text, x, y, color):
    """Blend text into an RGB PIL image with the font's coverage as alpha; returns the width."""
    from PIL import Image
    pos, width = layout(font, text)
    for gx, cp in pos:
        w, b = font['glyphs'][cp]
        if w:
            im.paste(Image.new('RGB', (w, font['h']), color), (x + gx, y), Image.frombytes('L', (w, font['h']), b))
    return width
