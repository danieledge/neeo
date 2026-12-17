"""Build the v6 app image into data/firmware/v6/. Offline; serves, installs and writes nothing else.

v6 = v5 (build_v5.py, crc 0x8a980ea2) with only /rom/fonts/ico28.font.gz replaced: the same icon font (box 29 rows,
every glyph 28 wide, sp 3, no kerning, U+E100 + index), now with the 41 glyphs of tools/fw/glyphs.mjs instead of 38.
The three appended (docs/FIRMWARE-V6.md):
  U+E126 sofa       Lucide sofa
  U+E127 lbpause    tools/fw/custom-icons/lightbulb-pause-b.svg
  U+E128 lbrestore  tools/fw/custom-icons/lightbulb-restore-c.svg
The first 38 bitmaps are taken from v5's own ico28 and asserted equal to a fresh render (tools/fw/icons.mjs), so they
stay byte-identical. The file is deflated as v2 did (zopfli via pigz -11, stock gzip header shape, v2's mtime).
Every other ROMFS file keeps its bytes; the ROMFS is laid out again (mkromfs order, node order unchanged) in the same
region, zero filled. Every code byte, the version bytes (0.53.8) and everything after the ROMFS stay v5's; only the
4-byte header cksum is recomputed. The recovery and bootloader images are never read or written.

usage: python3 tools/fw/build_v6.py
"""
import sys, os, json, gzip, base64, struct, hashlib, subprocess, tempfile, shutil
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
import neeofont as nf
from build_v2 import gz_best

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
OUT = os.path.join(FW, 'v6')
STOCK_SHA = '41b3c82015990096f9c47997107ee6a111867b730b15b9af0cca514f49ae6c78'
BASE_DIR, BASE_SHA, BASE_CRC = 'v5', '43feea8a1a15608311eaf0275054f18a799b4dd2e9c4ae92ce10ec599e36dcdf', 0x8a980ea2
ICO_BASE, OLD_COUNT, Z = 0xE100, 38, 28
FONT = '/fonts/ico28.font.gz'


def glyph_table():
    """[(our name, source)] from tools/fw/glyphs.mjs, the one list."""
    js = subprocess.run(['node', '--input-type=module', '-e',
                         "import { GLYPHS, ICO_BASE, ICO28_V5_COUNT } from './tools/fw/glyphs.mjs'; "
                         "console.log(JSON.stringify({ g: GLYPHS, base: ICO_BASE, old: ICO28_V5_COUNT }))"],
                        cwd=ROOT, capture_output=True, text=True, check=True)
    t = json.loads(js.stdout)
    assert t['base'] == ICO_BASE and t['old'] == OLD_COUNT
    return [(g[0], g[1]) for g in t['g']]


def render():
    """The 28 px coverage squares of every glyph, by tools/fw/icons.mjs (written to a scratch folder only)."""
    tmp = tempfile.mkdtemp(prefix='v6-icons-')
    try:
        out = os.path.join(tmp, 'icons.json')
        subprocess.run(['node', 'tools/fw/icons.mjs', out, str(Z)], cwd=ROOT, check=True, capture_output=True)
        ic = json.load(open(out))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    assert ic['base'] == ICO_BASE
    return ic['names'], [base64.b64decode(b) for b in ic['sizes'][str(Z)]]


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    base = open(os.path.join(FW, BASE_DIR, 'neeo_release.bin'), 'rb').read()
    bverify = json.load(open(os.path.join(FW, BASE_DIR, 'verify.json')))
    assert hashlib.sha256(stock).hexdigest() == STOCK_SHA, 'stock app image is not the brain\'s'
    assert hashlib.sha256(base).hexdigest() == BASE_SHA and cksum(base) == BASE_CRC, 'v5 image is not the built v5'
    assert bverify['passed'] and bverify['sha256'] == BASE_SHA, 'v5 verify.json does not vouch for this v5'
    si, img = Image(stock), Image(base)
    assert img.header_ok() and img.version == bytes([0, 53, 8, 0]) and img.rom_off == si.rom_off
    region = si.rom_used                                    # the stock ROMFS region; v2 to v5 fill its tail with zeros
    assert not any(base[img.rom_off + img.rom_used:img.rom_off + region]), 'v5: the free ROMFS tail is not zero'

    rom = img.romfs()
    again = bytearray(rom.build())
    struct.pack_into('<I', again, 8, img.rom_size)          # the size field: v2 kept stock's, mkromfs would round
    assert bytes(again) == base[img.rom_off:img.rom_off + img.rom_used], 'v5 ROMFS does not rebuild byte-identical'
    rom = img.romfs()
    ent = {p: i for p, i, _ in rom.walk()}
    node = rom.nodes[ent[FONT]]
    old_gz = node.data
    old = nf.parse(gzip.decompress(old_gz))
    assert old['n'] == OLD_COUNT and old['h'] == Z + 1 and old['size'] == Z and old['kn'] == 0

    table = glyph_table()
    names, bm = render()
    assert names == [n for n, _ in table] and len(bm) == len(table) > OLD_COUNT
    for i in range(OLD_COUNT):                              # v5's glyphs, as the remote has them
        w, b = old['glyphs'][ICO_BASE + i]
        assert w == Z and b[Z * Z:] == bytes(Z) and b[:Z * Z] == bm[i], f'glyph {i} ({names[i]}) renders differently from v5'
    raw = nf.icon_font(bm, Z, ICO_BASE, sp=old['sp'])
    new = nf.parse(raw)
    assert (new['n'], new['h'], new['size'], new['sp'], new['kn']) == (len(bm), old['h'], old['size'], old['sp'], 0)
    assert all(new['glyphs'][ICO_BASE + i] == old['glyphs'][ICO_BASE + i] for i in range(OLD_COUNT))

    mtime = struct.unpack_from('<I', old_gz, 4)[0]          # v2's gzip header: same mtime and name
    gz = gz_best(raw, 'ico28.font', mtime)
    assert gz[:10 + len('ico28.font') + 1] == old_gz[:10 + len('ico28.font') + 1] and gzip.decompress(gz) == raw
    node.data = gz

    blob = rom.build()
    free = region - len(blob)
    if free < 0:
        sys.exit(f'payload too big by {-free} bytes')
    blob = bytearray(blob + bytes(free))
    struct.pack_into('<I', blob, 8, img.rom_size)           # the size field as stock and v5 carry it
    payload = base[12:img.rom_off] + bytes(blob) + base[img.rom_off + region:]
    out = struct.pack('<II', cksum(payload), len(payload)) + base[8:12] + payload
    ni = Image(out)
    assert ni.header_ok() and len(out) == len(base) and out[8:12] == base[8:12]
    assert out[4:img.rom_off] == base[4:img.rom_off], 'code must be v5\'s'
    assert out[img.rom_off + region:] == base[img.rom_off + region:]
    nf_files, of = ni.romfs().files(), img.romfs().files()
    assert set(nf_files) == set(of) and all(nf_files[p] == of[p] for p in of if p != FONT) and nf_files[FONT] == gz

    os.makedirs(OUT, exist_ok=True)
    open(os.path.join(OUT, 'neeo_release.bin'), 'wb').write(out)
    added = [dict(name=n, code='#%x' % (ICO_BASE + i), source=src) for i, (n, src) in enumerate(table) if i >= OLD_COUNT]
    meta = dict(crc='0x%08x' % cksum(out), size=len(out), sha256=hashlib.sha256(out).hexdigest(), version=ni.version_str(),
                base=dict(build=BASE_DIR, crc='0x%08x' % BASE_CRC, sha256=BASE_SHA),
                stock=dict(crc='0x%08x' % cksum(stock), sha256=STOCK_SHA, size=len(stock)),
                romfs_free=free, romfs_free_v5=region - img.rom_used,
                ico28=dict(glyphs=len(bm), raw=len(raw), gz=len(gz), gz_v5=len(old_gz), sha256_gz=hashlib.sha256(gz).hexdigest(),
                           names=names, added=added))
    json.dump(meta, open(os.path.join(OUT, 'build.json'), 'w'), indent=1)
    print('built v6', meta['crc'], meta['size'], 'bytes; ico28', len(old_gz), '->', len(gz), 'bytes gz;',
          'ROMFS bytes still free', free, '(v5:', region - img.rom_used, ')')
    for a in added:
        print(f"  {a['code']} {a['name']:10s} {a['source']}")
    return meta


if __name__ == '__main__':
    main()
