"""Build the v13 app image into data/firmware/v13/. Offline; serves, installs and writes nothing else.

v13 = v12 (build_v12.py, crc 0xd5a8a113) with a smaller start-up logo, so the running app no longer keeps a Generic300k
picture slot from boot (docs/FIRMWARE-V13.md):
  - /images/bootlogo.png: v9's logo (assets/logo.png cut to its drawing) scaled to 90 x 86 instead of 200 x 191. It
    decodes to 90 x 86 x 4 = 30 960 bytes, inside the Generic32k class (32 768), where the stock 186 x 36 NEEO word
    (26 784) sat. v9's 200 x 191 logo decoded to 152 800 bytes, over the 139 000 class, so it took a Generic300k slot
    for as long as the start-up screens hold it (the whole time: the remote's slab report at boot reads Generic300k
    allocated 3 on v10 against 2 on v7 and v8, Generic32k 6 against 7). The image download chains four of those slots
    (FIRMWARE-V12.md §7); every v11 and v12 install from v10 ran out after one or two
  - /gui/startup.xml.gz: only the x / y of the six bootlogo <image>s: the smaller logo centred where v9's was
  - P21 the app version string "0.54.12" -> "0.54.13" (0x081653D4, the 8-byte slot v10 introduced)
Everything else is v12's byte for byte (code, the other ROMFS files, what follows the ROMFS); the header cksum is
recomputed. The recovery and bootloader images are never read or written.

usage: python3 tools/fw/build_v13.py
"""
import sys, os, re, io, json, gzip, struct, hashlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
from build_v9 import regz

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
OUT = os.path.join(FW, 'v13')
LOGO_SRC = os.path.join(ROOT, 'assets', 'logo.png')
BASE_DIR, BASE_SHA, BASE_CRC = 'v12', '9c7f40163d44e084825e850d003b92cc6a1c61424fc35fbb3e2dba1ac7562608', 0xd5a8a113
VERSION = '0.54.13'
VSLOT, BASE = 0x081653D4, 0x080E0000
OLD_VERSION = b'0.54.12\0'
NEW_VERSION = VERSION.encode('ascii') + b'\0' * (8 - len(VERSION))
LOGO_W, LOGO_COLOURS = 90, 64
REGION = 390230               # the ROMFS region of the stock image (src/fwpatch.js STOCK.romUsed); v9..v12 zero fill its end
# the picture slot classes (GenericSlotFactory 0x080FF4E0, sizes from the pool strides in FIRMWARE-V3.md: stride - 16)
CLASSES = [('Generic16', 16), ('Generic512', 512), ('Generic4k', 4096), ('Generic32k', 32768), ('Generic64k', 65536),
           ('Generic139k', 139000), ('Generic300k', 300000), ('Generic720k', 720000), ('Generic1200k', 1200000)]
# what the logo may decode to: below the 32k class with room to spare for whatever the decoder adds (inferred 4 bytes a
# pixel: the 139 000 class fits a 186 x 186 ARGB picture almost exactly); the raw PNG rows (filter byte + 4 per pixel)
# must fit as well, in case the decoder holds those instead
LOGO_MAX = 32768 - 1024
# v9's logo top for each screen (build_v9.LOGO_Y), for a 191-high logo; v13 keeps each logo's centre
V9_Y, V9_H = {'0': 100, 'startup_reconnect': 215, 'demomode': 130, 'emcmode': 130,
              'startup_RemoteUpgrade': 60, 'startup_RemoteIntegrity': 60}, 191


def slot_class(n):
    """The class a request of n bytes takes: the smallest that fits (no fall-back to a bigger one)."""
    return next((c for c, size in CLASSES if n <= size), 'none')


def make_logo():
    """(png, w, h): v9's logo drawn again at LOGO_W wide, 8-bit RGBA, 64 colours, no dither (as build_v9.make_logo)."""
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


def logo_y(h):
    return {s: y + (V9_H - h) // 2 for s, y in V9_Y.items()}


def move_logos(xml, w, h):
    """Only the x / y of each bootlogo <image>, by the screen it sits in."""
    ys, out, n, screen = logo_y(h), [], 0, None
    for line in xml.split('\n'):
        m = re.search(r'<screen [^>]*\bid="([^"]+)"', line)
        if m:
            screen = m.group(1)
        if 'contentId="bootlogo.png"' in line:
            assert screen in ys, f'bootlogo in screen {screen}, which has no place'
            new = re.sub(r'<image x="\d+" y="\d+" ', f'<image x="{(480 - w) // 2}" y="{ys[screen]}" ', line, count=1)
            assert new != line, line
            line, n = new, n + 1
        out.append(line)
    assert n == len(ys), f'{n} bootlogos moved, expected {len(ys)}'
    return '\n'.join(out)


def main():
    base = open(os.path.join(FW, BASE_DIR, 'neeo_release.bin'), 'rb').read()
    bverify = json.load(open(os.path.join(FW, BASE_DIR, 'verify.json')))
    assert hashlib.sha256(base).hexdigest() == BASE_SHA and cksum(base) == BASE_CRC, 'v12 image is not the built v12'
    assert bverify['passed'] and bverify['sha256'] == BASE_SHA, 'v12 verify.json does not vouch for this v12'
    img = Image(base)
    assert img.header_ok() and img.version == bytes([0, 53, 8, 0])
    assert base[VSLOT - BASE:VSLOT - BASE + 8] == OLD_VERSION, 'v12 version slot is not "0.54.12"'
    rom = img.romfs()
    region = base[img.rom_off:img.rom_off + REGION]
    again = bytearray(rom.build())
    struct.pack_into('<I', again, 8, img.rom_size)          # the size field: stock's, as v2..v12 carry it
    assert bytes(again) + bytes(REGION - len(again)) == region, 'v12 ROMFS (and its zero fill) does not rebuild byte-identical'
    nodes = {p: rom.nodes[i] for p, i, _ in rom.walk()}

    logo, w, h = make_logo()
    decoded, rows = w * h * 4, h * (1 + w * 4)
    assert decoded <= LOGO_MAX and rows <= LOGO_MAX and slot_class(decoded) == 'Generic32k', (w, h, decoded, rows)
    sizes = {'/images/bootlogo.png': dict(old=len(nodes['/images/bootlogo.png'].data), new=len(logo))}
    nodes['/images/bootlogo.png'].data = logo
    p = '/gui/startup.xml.gz'
    old = nodes[p].data
    nodes[p].data = regz(old, move_logos(gzip.decompress(old).decode('utf-8'), w, h).encode('utf-8'))
    sizes[p] = dict(old=len(old), new=len(nodes[p].data))
    blob = rom.build()
    free = REGION - len(blob)
    if free < 0:
        sys.exit(f'ROMFS too big by {-free} bytes: {sizes}')
    blob = bytearray(blob + bytes(free))
    struct.pack_into('<I', blob, 8, img.rom_size)
    assert rom.size <= img.rom_size
    out = bytearray(base[:img.rom_off] + bytes(blob) + base[img.rom_off + REGION:])
    out[VSLOT - BASE:VSLOT - BASE + 8] = NEW_VERSION
    payload = bytes(out[12:])
    out[0:8] = struct.pack('<II', cksum(payload), len(payload))
    out = bytes(out)
    ni = Image(out)
    assert ni.header_ok() and out[8:12] == base[8:12] and len(out) == len(base)
    code = [i for i in range(12, img.rom_off) if out[i] != base[i]]
    assert all(VSLOT - BASE <= i < VSLOT - BASE + 8 for i in code), 'code differs from v12 outside the version slot'
    assert out[img.rom_off + REGION:] == base[img.rom_off + REGION:], 'what follows the ROMFS region must be v12\'s'

    os.makedirs(OUT, exist_ok=True)
    open(os.path.join(OUT, 'neeo_release.bin'), 'wb').write(out)
    meta = dict(crc='0x%08x' % cksum(out), size=len(out), sha256=hashlib.sha256(out).hexdigest(), version=ni.version_str(),
                app_version=VERSION, base=dict(build=BASE_DIR, crc='0x%08x' % BASE_CRC, sha256=BASE_SHA),
                logo=dict(src='assets/logo.png', width=w, height=h, colours=LOGO_COLOURS, bytes=len(logo),
                          decoded_bytes=decoded, png_rows_bytes=rows, slot_class=slot_class(decoded),
                          sha256=hashlib.sha256(logo).hexdigest()),
                logo_y=logo_y(h), romfs_free=free, files=sizes, code_bytes_changed=len(code))
    json.dump(meta, open(os.path.join(OUT, 'build.json'), 'w'), indent=1)
    print('built v13', meta['crc'], meta['size'], 'bytes; app version', VERSION, '; logo', w, 'x', h, len(logo), 'B, decodes to',
          decoded, 'B (', slot_class(decoded), '); ROMFS bytes still free', free)
    return meta


if __name__ == '__main__':
    main()
