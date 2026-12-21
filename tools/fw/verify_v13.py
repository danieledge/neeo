"""Offline verification of data/firmware/v13/neeo_release.bin (build_v13.py). Exit code 0 only if every check passes;
writes data/firmware/v13/verify.json in the form src/fwpatch.js loadPatched()/fwGate expect.

  1. against v12 (built and verified): same length, header version bytes (0.53.8); every code byte is v12's except the
     8-byte version slot ("0.54.13"); every byte after the ROMFS region is v12's; the ROMFS size field is v12's (stock's).
  2. the ROMFS: v12's tree (paths, nodes, modes, links, times); only bootlogo.png and startup.xml.gz differ; startup.xml.gz
     keeps v12's gzip header, both inflaters agree, its trailer is right; in startup.xml only the x / y numbers of the six
     bootlogo lines differ, same element tree; every logo on screen and overlapping nothing on its screen.
  3. bootlogo.png: the stock PNG form (IHDR IDAT IEND, 8-bit RGBA, not interlaced, every CRC right); it is what
     build_v13 makes from assets/logo.png now; transparent corners.
  4. the picture memory at start: every picture in the ROMFS decoded (Pillow, gzip ones unpacked) to width x height x 4
     bytes (a JPEG x 2) and the slot class that takes (smallest class that fits). The logo lands in Generic32k (as stock's word and
     with the raw PNG rows also under 32 768); every other picture has the same class as in v8 (the last build whose
     update download worked), so no picture of v13 takes a Generic300k slot that v8's did not take.
  5. src/fwpatch.js: FW_BUILDS.v13 = 'v13', FW_VERSIONS.v13 = '0.54.13', CODE_PATCHES.v13 = v12's pins with the P21
     site replaced; stock with the v13 pins applied equals v13 from byte 4 to the ROMFS (what the gate compares).
  6. stock recovery and bootloader unchanged (pinned sha256); the folder holds only the image and its json.

usage: python3 tools/fw/verify_v13.py
"""
import sys, os, re, io, json, gzip, zlib, struct, hashlib, subprocess
import xml.etree.ElementTree as ET
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
import build_v13 as B
from build_v9 import gz_header_len
from verify_v9 import boxes, overlap

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
V13 = os.path.join(FW, 'v13')
RECOVERY_SHA = 'd96322d458218cf88d7c234c689ed8995887c479fe8c6ad05a214e51959697f4'
BOOT_SHA = '84127e5750abbcdb48bc7e1df8d8b5b8eb7f34cdca035e55fd0263d729a30e47'
results = []


def check(name, ok, detail=''):
    results.append([name, bool(ok)])
    print(('  ok   ' if ok else '  FAIL ') + name + (f'  [{detail}]' if detail and not ok else ''))
    return ok


def pictures(img):
    """{path: (w, h, decoded bytes, class)} of every PNG / JPEG in the ROMFS (gzip ones unpacked). A PNG counts 4 bytes a
    pixel (ARGB), a JPEG 2 (RGB565, the bottom layer's format; inferred: it puts bg-dithered.jpg, 480 x 800, in the one
    Generic1200k slot the slab report shows held at every boot)."""
    from PIL import Image as P
    out = {}
    for path, data in Image(img).romfs().files().items():
        if not re.search(r'\.(png|jpe?g)(\.gz)?$', path):
            continue
        if path.endswith('.gz'):
            data = gzip.decompress(data)
        im = P.open(io.BytesIO(data))
        w, h = im.size
        n = w * h * (2 if re.search(r'\.jpe?g', path) else 4)
        out[path] = (w, h, n, B.slot_class(n))
    return out


def png_check(png, meta):
    ok = png[:8] == b'\x89PNG\r\n\x1a\n'
    p, chunks, crcs, idat, ihdr = 8, [], True, b'', None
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
    check('v13 logo: PNG signature, chunks exactly IHDR IDAT.. IEND, every chunk CRC right',
          ok and chunks[0] == 'IHDR' and chunks[-1] == 'IEND' and set(chunks[1:-1]) == {'IDAT'} and crcs and p == len(png), str(chunks))
    w, h, depth, ctype, comp, filt, inter = ihdr
    check('v13 logo: 8-bit RGBA, compression 0, filter 0, not interlaced (the stock bootlogo.png form)',
          (depth, ctype, comp, filt, inter) == (8, 6, 0, 0, 0), str(ihdr))
    raw = zlib.decompress(idat)
    check('v13 logo: IDAT inflates to height x (1 + width x 4) bytes, row filters 0..4 only',
          len(raw) == h * (1 + w * 4) and all(raw[y * (1 + w * 4)] <= 4 for y in range(h)))
    from PIL import Image as P
    im = P.open(io.BytesIO(png)); im.load()
    check('v13 logo: decodes to the size build.json records, RGBA',
          im.size == (w, h) == (meta['logo']['width'], meta['logo']['height']) and im.mode == 'RGBA')
    check('v13 logo: bytes = build.json sha256, and it is what build_v13 makes from assets/logo.png now',
          hashlib.sha256(png).hexdigest() == meta['logo']['sha256'] and B.make_logo()[0] == png)
    check('v13 logo: transparent corners (drawn on the start-up screens\' black)',
          im.getpixel((0, 0))[3] == 0 and im.getpixel((w - 1, h - 1))[3] == 0)
    return w, h


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    v8 = open(os.path.join(FW, 'v8', 'neeo_release.bin'), 'rb').read()
    v12 = open(os.path.join(FW, 'v12', 'neeo_release.bin'), 'rb').read()
    new = open(os.path.join(V13, 'neeo_release.bin'), 'rb').read()
    meta = json.load(open(os.path.join(V13, 'build.json')))
    v12v = json.load(open(os.path.join(FW, 'v12', 'verify.json')))
    print('1. against v12')
    check('v13: base is the built and verified v12 (sha256, crc 0xd5a8a113)',
          hashlib.sha256(v12).hexdigest() == B.BASE_SHA and cksum(v12) == B.BASE_CRC and v12v['passed'] and v12v['sha256'] == B.BASE_SHA)
    check('v13: sha256 and file cksum = build.json; differs from v12',
          hashlib.sha256(new).hexdigest() == meta['sha256'] and '0x%08x' % cksum(new) == meta['crc'] and new != v12)
    a, b = Image(v12), Image(new)
    off, R = a.rom_off, B.REGION
    check('v13: header: cksum of the payload and payload length', b.header_ok())
    check('v13: header version bytes 0.53.8, as every build', new[8:12] == v12[8:12] == bytes([0, 53, 8, 0]))
    check('v13: same length as v12 and stock; fits the flash slot', len(new) == len(v12) == len(stock) and B.BASE + len(new) <= 0x08200000)
    vs = B.VSLOT - B.BASE
    diff = [i for i in range(12, off) if new[i] != v12[i]]
    check('v13: every code byte is v12\'s except inside the 8-byte version slot', diff and all(vs <= i < vs + 8 for i in diff), str(diff[:5]))
    check('v13: the version slot reads "0.54.13", NUL padded; v12\'s read "0.54.12"',
          new[vs:vs + 8] == B.NEW_VERSION and v12[vs:vs + 8] == B.OLD_VERSION and B.NEW_VERSION.split(b'\0')[0] == b'0.54.13')
    check('v13: the ROMFS at v12\'s offset; its size field is v12\'s (stock\'s)', b.rom_off == off and new[off + 8:off + 12] == v12[off + 8:off + 12])
    check('v13: every byte after the ROMFS region is v12\'s', new[off + R:] == v12[off + R:])
    end = off + b.rom_used
    check('v13: the ROMFS fits the stock region; the bytes after its last file are zero', b.rom_used <= R and not any(new[end:off + R]))

    print('2. the ROMFS and startup.xml')
    r12, r13 = a.romfs(), b.romfs()
    t = lambda r: {p: (i, n.mode, n.nlink, n.ctime) for p, i, n in r.walk()}
    check('v13 ROMFS: v12\'s tree (paths, node numbers, modes, links, times), same node count', t(r12) == t(r13) and len(r12.nodes) == len(r13.nodes))
    f12, f13 = r12.files(), r13.files()
    changed = sorted(p for p in f12 if f12[p] != f13[p])
    check('v13 ROMFS: only bootlogo.png and startup.xml.gz differ from v12', changed == ['/gui/startup.xml.gz', '/images/bootlogo.png'], str(changed))
    g12, g13 = f12['/gui/startup.xml.gz'], f13['/gui/startup.xml.gz']
    u13 = zlib.decompressobj(31).decompress(g13)
    sysgz = subprocess.run(['gzip', '-dc'], input=g13, capture_output=True)
    check('v13 startup.xml.gz: v12\'s gzip header; both inflaters agree; trailer is crc32 and length of the new text',
          g13[:gz_header_len(g13)] == g12[:gz_header_len(g12)] and sysgz.returncode == 0 and sysgz.stdout == u13
          and g13[-8:] == struct.pack('<II', zlib.crc32(u13) & 0xffffffff, len(u13)))
    x12, x13 = gzip.decompress(g12).decode('utf-8'), u13.decode('utf-8')
    l12, l13 = x12.split('\n'), x13.split('\n')
    d = [(s, u) for s, u in zip(l12, l13) if s != u]
    num = lambda s: re.sub(r'\d+', '#', s)
    check('v13 startup.xml: same line count; only the six bootlogo lines differ, and in them only the x= and y= numbers',
          len(l12) == len(l13) and len(d) == len(B.V9_Y)
          and all('contentId="bootlogo.png"' in s and num(s) == num(u) and re.sub(r' (x|y)="\d+"', '', s) == re.sub(r' (x|y)="\d+"', '', u) for s, u in d))
    nocom = lambda x: re.sub(r'<!--.*?-->', '', x, flags=re.S)
    e12, e13 = ET.fromstring(nocom(x12)), ET.fromstring(nocom(x13))
    check('v13 startup.xml: well-formed (comments aside, as stock), same element tree as v12',
          [(e.tag, sorted(e.attrib)) for e in e12.iter()] == [(e.tag, sorted(e.attrib)) for e in e13.iter()])

    print('3. the logo')
    w, h = png_check(f13['/images/bootlogo.png'], meta)
    bad, n = [], 0
    for sc in e13.iter('screen'):
        for el in sc:
            if el.tag == 'image' and el.get('contentId') == 'bootlogo.png':
                n += 1
                lb = ('logo', int(el.get('x')), int(el.get('y')), w, h)
                if not (0 <= lb[1] and lb[1] + w <= 480 and 0 <= lb[2] and lb[2] + h <= 800):
                    bad.append(f'{sc.get("id")}: off screen')
                if lb[1] != (480 - w) // 2:
                    bad.append(f'{sc.get("id")}: not centred')
                bad += [f'{sc.get("id")}: overlaps {o[0]}' for o in boxes(sc) if overlap(lb, o)]
    check(f'v13 startup.xml: all {len(B.V9_Y)} logos centred, on screen, overlapping nothing else on their screen', n == len(B.V9_Y) and not bad, '; '.join(bad))

    print('4. the picture memory at start (decoded width x height x 4 bytes, a JPEG x 2, and the slot class)')
    p8, p12, p13 = pictures(v8), pictures(v12), pictures(new)
    for path in sorted(p13):
        print(f'       {path:40s} v8 {p8[path][0]}x{p8[path][1]} = {p8[path][2]:>9,} {p8[path][3]:13s}'
              f' v12 {p12[path][2]:>9,} {p12[path][3]:13s} v13 {p13[path][0]}x{p13[path][1]} = {p13[path][2]:>9,} {p13[path][3]}')
    lw, lh, ld, lc = p13['/images/bootlogo.png']
    check(f'v13 logo: {lw} x {lh} x 4 = {ld} bytes decoded, raw PNG rows {lh} x (1 + {lw} x 4) = {lh * (1 + lw * 4)}: '
          f'both under 32 768 by at least 1 024 -> Generic32k (stock\'s word: {p8["/images/bootlogo.png"][2]} -> {p8["/images/bootlogo.png"][3]}; '
          f'v12\'s: {p12["/images/bootlogo.png"][2]} -> {p12["/images/bootlogo.png"][3]})',
          lc == 'Generic32k' and ld <= B.LOGO_MAX and lh * (1 + lw * 4) <= B.LOGO_MAX and p8['/images/bootlogo.png'][3] == 'Generic32k'
          and p12['/images/bootlogo.png'][3] == 'Generic300k' and meta['logo']['decoded_bytes'] == ld)
    same = [p for p in p13 if p != '/images/bootlogo.png' and p13[p] == p8.get(p)]
    check('v13: every other picture is v8\'s size and class (no picture takes a 300k-or-bigger slot v8\'s did not)',
          set(p13) == set(p8) and len(same) == len(p13) - 1)
    big = lambda p: sorted(k for k, v in p.items() if v[3] in ('Generic300k', 'Generic720k', 'Generic1200k'))
    check(f'v13: the pictures of class 300k or bigger are v8\'s exactly ({big(p8)}); v12 had the logo as well',
          big(p13) == big(p8) and big(p12) == sorted(big(p8) + ['/images/bootlogo.png']))

    print('5. the pins in src/fwpatch.js')
    js = subprocess.run(['node', '-e', "import('./src/fwpatch.js').then(m => console.log(JSON.stringify({p: m.CODE_PATCHES, "
                         "v: m.FW_VERSIONS, b: m.FW_BUILDS, s: m.STOCK})))"], cwd=ROOT, capture_output=True, text=True)
    try:
        J = json.loads(js.stdout)
    except ValueError:
        J = None
    if check('v13: src/fwpatch.js loads', J is not None, js.stderr[-300:]):
        p12, p13 = J['p'].get('v12', []), J['p'].get('v13', [])
        want = [dict(at=p['at'], old=p['old'], new=p['new']) for p in p12 if p['at'] != vs] + \
            [dict(at=vs, old=stock[vs:vs + 8].hex(), new=B.NEW_VERSION.hex())]
        want.sort(key=lambda p: p['at'])
        got = [dict(at=p['at'], old=p['old'], new=p['new']) for p in p13]
        check('v13: CODE_PATCHES.v13 = v12\'s pins with the P21 site carrying "0.54.13", in offset order, no overlap',
              got == want and all(x['at'] + len(x['old']) // 2 <= y['at'] for x, y in zip(got, got[1:])))
        check('v13: FW_BUILDS.v13 = \'v13\', FW_VERSIONS.v13 = \'0.54.13\' (v12 still \'0.54.12\')',
              J['b'].get('v13') == 'v13' and J['v'].get('v13') == B.VERSION and J['v'].get('v12') == '0.54.12')
        want_img = bytearray(stock[:off])
        for p in p13:
            want_img[p['at']:p['at'] + len(p['old']) // 2] = bytes.fromhex(p['new'])
        check('v13: stock with the v13 pins applied equals v13 from byte 4 to the ROMFS (what the gate compares)',
              bytes(want_img[4:]) == new[4:off] and J['s']['romOff'] == off and J['s']['romUsed'] == R)
        check('v13: stock and v13 agree after the ROMFS region (what the gate compares)', new[off + R:] == stock[off + R:])

    print('6. the rest')
    sh = lambda f: hashlib.sha256(open(os.path.join(FW, 'stock', f), 'rb').read()).hexdigest()
    check('v13: stock recovery and bootloader files unchanged (pinned sha256)', sh('recovery_release.bin') == RECOVERY_SHA and sh('bootloader_release.bin') == BOOT_SHA)
    check('v13: the folder holds only the image and its json', set(os.listdir(V13)) <= {'neeo_release.bin', 'build.json', 'verify.json'})

    badl = [x for x, ok in results if not ok]
    print(f'v13: {len(results) - len(badl)} of {len(results)} checks passed' + (f'; FAILED: {badl}' if badl else ''))
    json.dump(dict(passed=not badl, checks=results, crc=meta['crc'], sha256=hashlib.sha256(new).hexdigest()),
              open(os.path.join(V13, 'verify.json'), 'w'), indent=1)
    return not badl


if __name__ == '__main__':
    sys.exit(0 if main() else 1)
