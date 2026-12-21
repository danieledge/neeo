"""Offline verification of data/firmware/v9/neeo_release.bin (build_v9.py). Exit code 0 only if every check passes;
writes data/firmware/v9/verify.json in the form src/fwpatch.js loadPatched()/fwGate expect.

  1. against v8 (built and verified): same length, version bytes and header form; every byte before the ROMFS (all the
     code) and every byte after the ROMFS region is v8's; the ROMFS size field is v8's (stock's).
  2. the ROMFS parses and has v8's tree: the same paths, node count, modes, link counts and times. Every file is v8's
     byte for byte except bootlogo.png and the repacked gzip files; jn.bin.gz and Naneye_top_bitmap.bin.gz are v8's.
  3. each repacked gzip file: v8's gzip header and trailer, and it unpacks (Python zlib AND the system gzip, two
     separate inflaters) to v8's bytes exactly; only startup.xml.gz unpacks to other bytes, see 4.
  4. startup.xml: still well-formed XML with v8's element tree; the only lines that differ are the six bootlogo
     <image> lines, and in them only the x / y numbers; every logo lies on the 480 x 800 screen and overlaps no other
     element of its screen (texts, buttons, spinner, header).
  5. bootlogo.png: PNG signature; chunks IHDR IDAT IEND only (as the stock one: no palette, no interlace); IHDR 8-bit
     RGBA, compression 0, filter 0, interlace 0; every chunk CRC right; the IDAT inflates to height x (1 + width x 4)
     bytes with filter types 0..4 only; it decodes (Pillow) to the size the build recorded; it matches build.json.
  6. src/fwpatch.js: FW_BUILDS.v9 = 'v9' and CODE_PATCHES.v9 is CODE_PATCHES.v8 (no new code pins).
  7. the folder holds only the image and its json (never recovery or bootloader files).

usage: python3 tools/fw/verify_v9.py
"""
import sys, os, re, io, json, gzip, zlib, struct, hashlib, subprocess
import xml.etree.ElementTree as ET
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
import build_v9 as B

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
V9 = os.path.join(FW, 'v9')
results = []


def check(name, ok, detail=''):
    results.append([name, bool(ok)])
    print(('  ok   ' if ok else '  FAIL ') + name + (f'  [{detail}]' if detail and not ok else ''))
    return ok


def boxes(screen):
    """(tag, x, y, w, h) of the direct drawable children of a screen (and of its header, at its own y)."""
    out = []
    for el in screen:
        if el.tag == 'header':
            out.append(('header', 0, 0, 480, int(el.get('height', 0))))
            continue
        if el.tag == 'image' and el.get('contentId') == 'spinner-white-plain.png.gz':
            out.append(('spinner', int(el.get('x')), int(el.get('y')), 62, 62))
        elif el.tag == 'image' and el.get('contentId') == 'bootlogo.png':
            continue
        elif all(el.get(k) is not None for k in ('x', 'y', 'width', 'height')):
            out.append((el.tag + ':' + (el.get('text') or '')[:20], int(el.get('x')), int(el.get('y')), int(el.get('width')), int(el.get('height'))))
    return out


def overlap(a, b):
    return a[1] < b[1] + b[3] and b[1] < a[1] + a[3] and a[2] < b[2] + b[4] and b[2] < a[2] + a[4]


def png_check(png, meta):
    ok = png[:8] == b'\x89PNG\r\n\x1a\n'
    p, chunks, crcs, idat = 8, [], True, b''
    while ok and p < len(png):
        n, t = struct.unpack_from('>I4s', png, p)
        body = png[p + 8:p + 8 + n]
        crcs &= struct.unpack_from('>I', png, p + 8 + n)[0] == zlib.crc32(t + body) & 0xffffffff
        chunks.append(t.decode('latin1'))
        if t == b'IHDR':
            ihdr = struct.unpack('>IIBBBBB', body)
        if t == b'IDAT':
            idat += body
        p += 12 + n
    check('v9 logo: PNG signature, chunks exactly IHDR IDAT.. IEND, every chunk CRC right',
          ok and chunks[0] == 'IHDR' and chunks[-1] == 'IEND' and set(chunks[1:-1]) == {'IDAT'} and crcs and p == len(png), str(chunks))
    w, h, depth, ctype, comp, filt, inter = ihdr
    check('v9 logo: 8-bit RGBA, compression 0, filter 0, not interlaced (the stock bootlogo.png form)',
          (depth, ctype, comp, filt, inter) == (8, 6, 0, 0, 0), str(ihdr))
    raw = zlib.decompress(idat)
    rows = [raw[y * (1 + w * 4)] for y in range(h)] if len(raw) == h * (1 + w * 4) else None
    check('v9 logo: IDAT inflates to height x (1 + width x 4) bytes, row filters 0..4 only',
          rows is not None and all(r <= 4 for r in rows), f'{len(raw)} vs {h * (1 + w * 4)}')
    from PIL import Image as P
    im = P.open(io.BytesIO(png)); im.load()
    check('v9 logo: decodes to the size and mode build.json records',
          im.size == (w, h) == (meta['logo']['width'], meta['logo']['height']) and im.mode == 'RGBA')
    check('v9 logo: bytes = build.json sha256, and it is what build_v9 makes from assets/logo.png now',
          hashlib.sha256(png).hexdigest() == meta['logo']['sha256'] and B.make_logo()[0] == png)
    check('v9 logo: fits the screen width; transparent corners (drawn on the startup screens\' black)',
          w <= 480 and h <= 800 and im.getpixel((0, 0))[3] == 0 and im.getpixel((w - 1, h - 1))[3] == 0)
    return w, h


def main():
    v8 = open(os.path.join(FW, 'v8', 'neeo_release.bin'), 'rb').read()
    v9 = open(os.path.join(V9, 'neeo_release.bin'), 'rb').read()
    meta = json.load(open(os.path.join(V9, 'build.json')))
    v8v = json.load(open(os.path.join(FW, 'v8', 'verify.json')))
    print('v9 against v8')
    check('v9: base is the built and verified v8 (sha256, crc 0x917f6c1c)',
          hashlib.sha256(v8).hexdigest() == B.BASE_SHA and cksum(v8) == B.BASE_CRC and v8v['passed'] and v8v['sha256'] == B.BASE_SHA)
    check('v9: sha256 and file cksum = build.json; differs from v8',
          hashlib.sha256(v9).hexdigest() == meta['sha256'] and '0x%08x' % cksum(v9) == meta['crc'] and v9 != v8)
    a, b = Image(v8), Image(v9)
    check('v9: header: cksum of the payload and payload length', b.header_ok())
    check('v9: version bytes 0.53.8, same as v8', v9[8:12] == v8[8:12] == bytes([0, 53, 8, 0]))
    check('v9: same length as v8; fits the flash slot', len(v9) == len(v8) and 0x080E0000 + len(v9) <= 0x08200000)
    check('v9: ROMFS at v8\'s offset; its files end within v8\'s region (the rest zero filled, see below)',
          b.rom_off == a.rom_off and b.rom_used <= a.rom_used)
    check('v9: every byte before the ROMFS (the code) is v8\'s', v9[12:a.rom_off] == v8[12:a.rom_off])
    check('v9: every byte after the ROMFS region is v8\'s', v9[a.rom_off + a.rom_used:] == v8[a.rom_off + a.rom_used:])
    check('v9: ROMFS size field = v8\'s (stock\'s)', v9[a.rom_off + 8:a.rom_off + 12] == v8[a.rom_off + 8:a.rom_off + 12])

    r8, r9 = a.romfs(), b.romfs()
    t8 = {p: (i, n.mode, n.nlink, n.ctime) for p, i, n in r8.walk()}
    t9 = {p: (i, n.mode, n.nlink, n.ctime) for p, i, n in r9.walk()}
    check('v9 ROMFS: same tree as v8 (paths, node numbers, modes, links, times), same node count',
          t8 == t9 and len(r8.nodes) == len(r9.nodes))
    f8, f9 = r8.files(), r9.files()
    changed = sorted(p for p in f8 if f8[p] != f9[p])
    node = {p: i for p, i, _ in r9.walk()}           # hard links (normallight = normal, largelight = large) share a node
    rnodes = {node[p] for p in B.REPACK}
    want = sorted(['/images/bootlogo.png'] + [p for p in f8 if node[p] in rnodes and f8[p] != f9[p]])
    check('v9 ROMFS: only bootlogo.png and repacked gzip files differ from v8', changed == want and all(node[p] in rnodes for p in changed if p != '/images/bootlogo.png'), str(changed))
    check('v9 ROMFS: jn.bin.gz (radio firmware) and Naneye_top_bitmap.bin.gz are v8\'s bytes', all(f8[p] == f9[p] for p in B.NEVER))
    end = max(n.offset + n.size for n in r9.nodes)
    region = v9[a.rom_off:a.rom_off + a.rom_used]
    check('v9 ROMFS: freed bytes after the last file are zero', not any(region[end:]) and end <= a.rom_used)

    for p in B.REPACK:
        g8, g9 = f8[p], f9[p]
        hl8, hl9 = B.gz_header_len(g8), B.gz_header_len(g9)
        u8 = gzip.decompress(g8)
        u9 = zlib.decompressobj(31).decompress(g9)
        sysgz = subprocess.run(['gzip', '-dc'], input=g9, capture_output=True)
        same_hdr = g9[:hl9] == g8[:hl8]
        if p == '/gui/startup.xml.gz':
            check(f'v9 {p}: v8\'s gzip header; both inflaters agree; trailer is crc32 and length of the new text',
                  same_hdr and sysgz.returncode == 0 and sysgz.stdout == u9 and g9[-8:] == struct.pack('<II', zlib.crc32(u9) & 0xffffffff, len(u9)))
            continue
        check(f'v9 {p}: v8\'s gzip header and trailer; unpacks (zlib and gzip) to v8\'s bytes exactly',
              same_hdr and g9[-8:] == g8[-8:] and u9 == u8 and sysgz.returncode == 0 and sysgz.stdout == u8)

    x8 = gzip.decompress(f8['/gui/startup.xml.gz']).decode('utf-8')
    x9 = gzip.decompress(f9['/gui/startup.xml.gz']).decode('utf-8')
    l8, l9 = x8.split('\n'), x9.split('\n')
    diff = [(s, t) for s, t in zip(l8, l9) if s != t]
    num = lambda s: re.sub(r'\d+', '#', s)
    check('v9 startup.xml: same line count; only the six bootlogo lines differ, and in them only numbers in x= and y=',
          len(l8) == len(l9) and len(diff) == len(B.LOGO_Y)
          and all('contentId="bootlogo.png"' in s and num(s) == num(t)
                  and re.sub(r' (x|y)="\d+"', '', s) == re.sub(r' (x|y)="\d+"', '', t) for s, t in diff), f'{len(diff)} lines')
    # the stock file has '--' inside a comment (line 276), which strict XML refuses and the remote's parser accepts:
    # comments are taken out before parsing, in both
    nocom = lambda x: re.sub(r'<!--.*?-->', '', x, flags=re.S)
    e8, e9 = ET.fromstring(nocom(x8)), ET.fromstring(nocom(x9))
    check('v9 startup.xml: well-formed (comments aside, as stock), same element tree as v8',
          [(e.tag, sorted(e.attrib)) for e in e8.iter()] == [(e.tag, sorted(e.attrib)) for e in e9.iter()])

    w, h = png_check(f9['/images/bootlogo.png'], meta)
    bad, n = [], 0
    for sc in e9.iter('screen'):
        for el in sc:
            if el.tag == 'image' and el.get('contentId') == 'bootlogo.png':
                n += 1
                lb = ('logo', int(el.get('x')), int(el.get('y')), w, h)
                if not (0 <= lb[1] and lb[1] + w <= 480 and 0 <= lb[2] and lb[2] + h <= 800):
                    bad.append(f'{sc.get("id")}: off screen')
                bad += [f'{sc.get("id")}: overlaps {o[0]}' for o in boxes(sc) if overlap(lb, o)]
    check(f'v9 startup.xml: all {len(B.LOGO_Y)} logos centred, on screen, overlapping nothing else on their screen',
          n == len(B.LOGO_Y) and not bad, '; '.join(bad))

    js = open(os.path.join(ROOT, 'src', 'fwpatch.js')).read()
    check('v9 src/fwpatch.js: FW_BUILDS.v9 = \'v9\'; CODE_PATCHES.v9 = CODE_PATCHES.v8 (no new code pins)',
          re.search(r"\bv9: 'v9'", js) is not None and re.search(r'^CODE_PATCHES\.v9 = CODE_PATCHES\.v8;', js, re.M) is not None)
    check('v9: the folder holds only the image and its json (no recovery or bootloader)',
          set(os.listdir(V9)) <= {'neeo_release.bin', 'build.json', 'verify.json'})

    badl = [x for x, ok in results if not ok]
    print(f'v9: {len(results) - len(badl)} of {len(results)} checks passed' + (f'; FAILED: {badl}' if badl else ''))
    json.dump(dict(passed=not badl, checks=results, crc=meta['crc'], sha256=hashlib.sha256(v9).hexdigest()),
              open(os.path.join(V9, 'verify.json'), 'w'), indent=1)
    return not badl


if __name__ == '__main__':
    sys.exit(0 if main() else 1)
