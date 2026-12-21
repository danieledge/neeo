"""Build the v9 app image into data/firmware/v9/. Offline; serves, installs and writes nothing else.

v9 = v8 (build_v8.py, crc 0x917f6c1c) with the NEEO Reborn logo on the remote's own startup screens. Data only:
the code is v8's byte for byte (no new pins), and so is everything outside the ROMFS bar the 8-byte header cksum.
What changes inside the ROMFS (docs/FIRMWARE-V9.md):
  - /images/bootlogo.png: the stock 186x36 NEEO word becomes assets/logo.png, cut to its drawing, 200 px wide,
    64 colours (no dither), still an 8-bit RGBA, non-interlaced PNG like the stock one (IHDR IDAT IEND)
  - /gui/startup.xml.gz: only the x / y of the six <image contentId="bootlogo.png"> elements, to centre the bigger
    logo above each screen's text and spinner. Nothing else in the file changes (verify_v9.py checks the diff)
  - the room: stock gzip files deflated again with zopfli (pigz -11), lossless, the same way every font since v2 was.
    Each keeps its stock gzip header and trailer (crc32 and length of the same unpacked bytes). jn.bin.gz (the radio's
    firmware) and Naneye_top_bitmap.bin.gz are never touched
The image keeps v8's length; the freed bytes at the end of the ROMFS region are zero filled.
The logo is only read by those startup screens, which the remote shows before it has its interface; once the
interface is loaded nothing refers to it, so nothing after boot changes.

usage: python3 tools/fw/build_v9.py
"""
import sys, os, re, io, json, gzip, zlib, struct, hashlib, subprocess
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
OUT = os.path.join(FW, 'v9')
LOGO_SRC = os.path.join(ROOT, 'assets', 'logo.png')
BASE_DIR, BASE_SHA, BASE_CRC = 'v8', 'cf04128fb2fe4404f22133e28bed158cd44ae90b538bce59fb08c5036f25ac22', 0x917f6c1c
LOGO_W, LOGO_COLOURS = 200, 64
# stock gzip files deflated again (lossless). Never jn.bin.gz or Naneye_top_bitmap.bin.gz.
REPACK = ['/fonts/xlargelight.font.gz', '/fonts/large.font.gz', '/fonts/normal.font.gz', '/fonts/small.font.gz',
          '/images/spinner-white-plain.png.gz', '/images/bg-dithered.jpg.gz', '/gui/startup.xml.gz']
NEVER = ['/jn.bin.gz', '/Naneye_top_bitmap.bin.gz']
# where each bootlogo goes, by screen id (the stock place is x 147, y 130 or 200 for a 186 x 36 word)
LOGO_Y = {'0': 100, 'startup_reconnect': 215, 'demomode': 130, 'emcmode': 130,
          'startup_RemoteUpgrade': 60, 'startup_RemoteIntegrity': 60}


def gz_header_len(gz):
    """Length of a gzip member's header (RFC 1952): fixed 10 bytes plus FEXTRA / FNAME / FCOMMENT / FHCRC."""
    assert gz[:3] == b'\x1f\x8b\x08'
    flg, p = gz[3], 10
    if flg & 4: p += 2 + struct.unpack_from('<H', gz, p)[0]
    if flg & 8: p = gz.index(b'\0', p) + 1
    if flg & 16: p = gz.index(b'\0', p) + 1
    if flg & 2: p += 2
    return p


def regz(gz, raw=None):
    """`gz` with its deflate stream made again by zopfli; the stock header and trailer are kept. `raw` replaces the
    content (then the trailer is that content's crc32 and length). Returns the smaller of old and new when raw is None."""
    hl = gz_header_len(gz)
    old_raw = gzip.decompress(gz)
    data = old_raw if raw is None else raw
    z = subprocess.run(['pigz', '-11', '-n', '-c'], input=data, capture_output=True, check=True).stdout
    body = z[gz_header_len(z):-8]
    assert zlib.decompress(body, -15) == data
    out = gz[:hl] + body + struct.pack('<II', zlib.crc32(data) & 0xffffffff, len(data) & 0xffffffff)
    assert gzip.decompress(out) == data
    if raw is None:
        assert out[-8:] == gz[-8:]
        return out if len(out) < len(gz) else gz
    return out


def make_logo():
    from PIL import Image as P
    im = P.open(LOGO_SRC).convert('RGBA')
    bb = im.getchannel('A').point(lambda a: 255 if a > 8 else 0).getbbox()
    im = im.crop(bb)
    w, h = LOGO_W, round(im.height * LOGO_W / im.width)
    r = im.resize((w, h), P.LANCZOS)
    px = r.load()
    for y in range(h):
        for x in range(w):
            if px[x, y][3] == 0:
                px[x, y] = (0, 0, 0, 0)
    q = r.quantize(LOGO_COLOURS, method=P.Quantize.FASTOCTREE, dither=P.Dither.NONE).convert('RGBA')
    b = io.BytesIO()
    q.save(b, 'PNG', optimize=True)                 # 8-bit RGBA, non-interlaced; IHDR IDAT IEND only
    return b.getvalue(), w, h


def move_logos(xml, w, h):
    """Only the x / y of each bootlogo <image>, by the screen it sits in."""
    out, n, screen = [], 0, None
    for line in xml.split('\n'):
        m = re.search(r'<screen [^>]*\bid="([^"]+)"', line)
        if m:
            screen = m.group(1)
        if 'contentId="bootlogo.png"' in line:
            assert screen in LOGO_Y, f'bootlogo in screen {screen}, which has no place'
            new = re.sub(r'<image x="147" y="\d+" ', f'<image x="{(480 - w) // 2}" y="{LOGO_Y[screen]}" ', line, count=1)
            assert new != line, line
            line, n = new, n + 1
        out.append(line)
    assert n == len(LOGO_Y), f'{n} bootlogos moved, expected {len(LOGO_Y)}'
    return '\n'.join(out)


def main():
    base = open(os.path.join(FW, BASE_DIR, 'neeo_release.bin'), 'rb').read()
    bverify = json.load(open(os.path.join(FW, BASE_DIR, 'verify.json')))
    assert hashlib.sha256(base).hexdigest() == BASE_SHA and cksum(base) == BASE_CRC, 'v8 image is not the built v8'
    assert bverify['passed'] and bverify['sha256'] == BASE_SHA, 'v8 verify.json does not vouch for this v8'
    img = Image(base)
    assert img.header_ok() and img.version == bytes([0, 53, 8, 0])
    rom = img.romfs()
    again = bytearray(rom.build())
    struct.pack_into('<I', again, 8, img.rom_size)          # the size field: stock's, as v2..v8 carry it
    assert bytes(again) == base[img.rom_off:img.rom_off + img.rom_used], 'v8 ROMFS does not rebuild byte-identical'
    nodes = {p: rom.nodes[i] for p, i, _ in rom.walk()}

    logo, w, h = make_logo()
    sizes = {'/images/bootlogo.png': dict(old=len(nodes['/images/bootlogo.png'].data), new=len(logo))}
    nodes['/images/bootlogo.png'].data = logo
    for p in REPACK:
        old = nodes[p].data
        if p == '/gui/startup.xml.gz':
            xml = gzip.decompress(old).decode('utf-8')
            nodes[p].data = regz(old, move_logos(xml, w, h).encode('utf-8'))
        else:
            nodes[p].data = regz(old)
        sizes[p] = dict(old=len(old), new=len(nodes[p].data))
    blob = rom.build()
    free = img.rom_used - len(blob)
    if free < 0:
        sys.exit(f'ROMFS too big by {-free} bytes: {sizes}')
    blob = bytearray(blob + bytes(free))
    struct.pack_into('<I', blob, 8, img.rom_size)           # the size field as stock and v2..v8 carry it
    assert rom.size <= img.rom_size
    blob = bytes(blob)
    out = img.with_romfs(blob)
    ni = Image(out)
    assert ni.header_ok() and out[8:12] == base[8:12] and len(out) == len(base)
    assert out[12:img.rom_off] == base[12:img.rom_off], 'code must be v8\'s'
    assert out[img.rom_off + img.rom_used:] == base[img.rom_off + img.rom_used:], 'what follows the ROMFS must be v8\'s'

    os.makedirs(OUT, exist_ok=True)
    open(os.path.join(OUT, 'neeo_release.bin'), 'wb').write(out)
    meta = dict(crc='0x%08x' % cksum(out), size=len(out), sha256=hashlib.sha256(out).hexdigest(), version=ni.version_str(),
                base=dict(build=BASE_DIR, crc='0x%08x' % BASE_CRC, sha256=BASE_SHA),
                logo=dict(src='assets/logo.png', width=w, height=h, colours=LOGO_COLOURS, bytes=len(logo),
                          sha256=hashlib.sha256(logo).hexdigest()),
                logo_y=LOGO_Y, romfs_free=free, files=sizes)
    json.dump(meta, open(os.path.join(OUT, 'build.json'), 'w'), indent=1)
    print('built v9', meta['crc'], meta['size'], 'bytes; logo', w, 'x', h, len(logo), 'B; ROMFS bytes still free', free)
    return meta


if __name__ == '__main__':
    main()
