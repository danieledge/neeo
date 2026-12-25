"""Build data/firmware/v21/neeo_release.bin: v20 with 24 more glyphs in the icon font ico28 (docs/FIRMWARE-V21.md).

v21 = v20 (build_v20.py, crc 0x056207bb) with /rom/fonts/ico28.font.gz rebuilt with the 65 glyphs of tools/fw/glyphs.mjs
instead of 41 (the same font: box 29 rows, every glyph 28 wide, sp 3, no kerning, U+E100 + index), and its own version
string "0.54.21". The 24 appended (the owner's three sets, 24 Dec), U+E129 to U+E140:
  house  moon door lock flame thermometer fan blinds plug
  media  search heart list cast mic radio podcast film
  status battery wifi warning info clock calendar cloud rain
The first 41 bitmaps are taken from v20's own ico28 and asserted equal to a fresh render (tools/fw/icons.mjs), so they
stay byte-identical. The file is deflated as v2 to v6 did (zopfli via pigz -11, v6's gzip header: same name and mtime).

The room. The ROMFS region runs from the ROMFS header to the stock ROMFS end (SLACK_END, 0x081CC27E). v20's files end
at 0x081C9B16; v17 to v20 keep code in the padding after them: P39, P42, P44 and P46, 0x081CA000 to 0x081CA56C, called
at those addresses. The new ico28 is 4 659 B larger, so the files no longer fit before that code. v21 lays the ROMFS
out again the mkromfs way (directories, then the files, in node order, each 32-aligned) with one rule more: a file that
would overlap the code starts at the first 32-aligned offset after it. Each file is read by its node's offset and size
(eCos romfs, and neeofw / src/viewer/romfs.js), never by walking the data, so a gap between two files is harmless; the
size field stays stock's, as in every build. The code's bytes, the version slot apart every byte before the ROMFS, and
every byte after SLACK_END stay v20's; the header cksum is recomputed. The recovery and bootloader are never touched.

  P21  0x081653D4  "0.54.20" -> "0.54.21" (the 8-byte version slot)

usage: python3 tools/fw/build_v21.py
"""
import sys, os, json, gzip, struct, hashlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum, al, HDR, NODE, MAGIC
import neeofont as nf
from build_v2 import gz_best
import build_v6 as B6
import build_v17 as B17
import build_v20 as B20

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
OUT = os.path.join(FW, 'v21')
BASE = 0x080E0000
STOCK_SHA = B6.STOCK_SHA
BASE_DIR, BASE_SHA, BASE_CRC = 'v20', 'bc49b64a4f62f05844a1c5a14ba5433c651b3b0cbf79569bb0c6d0fe03af3742', 0x056207bb
VERSION = '0.54.21'
VSLOT = B20.VSLOT                                   # 0x081653D4
OLD_VERSION = B20.NEW_VERSION                       # b'0.54.20\0'
NEW_VERSION = VERSION.encode('ascii') + b'\0' * (8 - len(VERSION))
ICO_BASE, OLD_COUNT, Z = 0xE100, 41, 28
FONT = '/fonts/ico28.font.gz'
CODE_LO, CODE_HI = B17.CODE, B20.CODE_END          # 0x081CA000..0x081CA56C: P39, P42, P44, P46 (v17..v20)
SLACK_END = B17.SLACK_END                           # 0x081CC27E: the stock ROMFS end; after it the image is stock's


def glyph_table():
    """[(our name, source)] from tools/fw/glyphs.mjs, the one list; and its two old counts."""
    import subprocess
    js = subprocess.run(['node', '--input-type=module', '-e',
                         "import { GLYPHS, ICO_BASE, ICO28_V5_COUNT, ICO28_V20_COUNT } from './tools/fw/glyphs.mjs'; "
                         "console.log(JSON.stringify({ g: GLYPHS, base: ICO_BASE, v5: ICO28_V5_COUNT, v20: ICO28_V20_COUNT }))"],
                        cwd=ROOT, capture_output=True, text=True, check=True)
    t = json.loads(js.stdout)
    assert t['base'] == ICO_BASE and t['v5'] == 38 and t['v20'] == OLD_COUNT
    return [(g[0], g[1]) for g in t['g']]


render = B6.render                                  # tools/fw/icons.mjs at 28 px, in a scratch folder


def layout(rom, hole, limit):
    """The ROMFS laid out as Romfs.build() does (directories, then files, node order, 32-aligned), except that a blob
    which would overlap `hole` (lo, hi: offsets from the ROMFS header) starts at the first 32-aligned offset after it.
    Returns (bytes of length `limit`, zero where nothing is, the hole zero too) and the end of the last blob."""
    lo, hi = hole
    n = len(rom.nodes)
    pos = al(32 + 32 * n)
    blobs = []
    for want_dir in (True, False):
        for nd in rom.nodes:
            if nd.is_dir != want_dir:
                continue
            b = rom.dir_bytes(nd) if nd.is_dir else nd.data
            if pos < hi and pos + len(b) > lo:
                pos = al(hi)
            nd.offset, nd.size = pos, len(b)
            blobs.append((pos, b))
            pos = al(pos + len(b))
    end = max(p + len(b) for p, b in blobs)
    if end > limit:
        raise SystemExit(f'the ROMFS does not fit: {end - limit} bytes too many')
    out = bytearray(limit)
    struct.pack_into(HDR, out, 0, MAGIC, n, 0, rom.dev, rom.name)   # size field: written by the caller (stock's)
    for i, nd in enumerate(rom.nodes):
        struct.pack_into(NODE, out, 32 + 32 * i, nd.mode, nd.nlink, nd.uid, nd.gid, nd.size, nd.ctime, nd.offset)
        out[32 + 32 * i + 24:32 + 32 * i + 32] = b'<%6d>' % i
    for p, b in blobs:
        assert not (p < hi and p + len(b) > lo)
        out[p:p + len(b)] = b
    return out, end, blobs


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    base = open(os.path.join(FW, BASE_DIR, 'neeo_release.bin'), 'rb').read()
    bverify = json.load(open(os.path.join(FW, BASE_DIR, 'verify.json')))
    assert hashlib.sha256(stock).hexdigest() == STOCK_SHA, 'stock app image is not the brain\'s'
    assert hashlib.sha256(base).hexdigest() == BASE_SHA and cksum(base) == BASE_CRC, 'v20 image is not the built v20'
    assert bverify['passed'] and bverify['sha256'] == BASE_SHA, 'v20 verify.json does not vouch for this v20'
    si, img = Image(stock), Image(base)
    assert img.header_ok() and img.version == bytes([0, 53, 8, 0]) and img.rom_off == si.rom_off
    ro = img.rom_off
    region = SLACK_END - BASE - ro                       # 390 230: the stock ROMFS's bytes
    assert region == si.rom_used and img.rom_size == si.rom_size
    assert BASE + ro + img.rom_used == B17.ROM_USED_END, 'v20 files do not end where v17..v20 say'
    hole = (CODE_LO - BASE - ro, CODE_HI - BASE - ro)
    assert base[CODE_LO - BASE:CODE_HI - BASE] == B17.CODE_BYTES + B20_code_between() and B20.CODE_END == CODE_HI
    assert not any(base[ro + img.rom_used:CODE_LO - BASE]) and not any(base[CODE_HI - BASE:SLACK_END - BASE])
    assert base[VSLOT - BASE:VSLOT - BASE + 8] == OLD_VERSION

    rom = img.romfs()
    again = bytearray(rom.build())
    struct.pack_into('<I', again, 8, img.rom_size)
    assert bytes(again) == base[ro:ro + img.rom_used], 'v20 ROMFS does not rebuild byte-identical'
    rom = img.romfs()
    ent = {p: i for p, i, _ in rom.walk()}
    node = rom.nodes[ent[FONT]]
    old_gz = node.data
    old = nf.parse(gzip.decompress(old_gz))
    assert old['n'] == OLD_COUNT and old['h'] == Z + 1 and old['size'] == Z and old['kn'] == 0

    table = glyph_table()
    names, bm = render()
    assert names == [n for n, _ in table] and len(bm) == len(table) > OLD_COUNT
    for i in range(OLD_COUNT):                           # v20's glyphs (v6's), as the remote has them
        w, b = old['glyphs'][ICO_BASE + i]
        assert w == Z and b[Z * Z:] == bytes(Z) and b[:Z * Z] == bm[i], f'glyph {i} ({names[i]}) renders differently from v20'
    raw = nf.icon_font(bm, Z, ICO_BASE, sp=old['sp'])
    new = nf.parse(raw)
    assert (new['n'], new['h'], new['size'], new['sp'], new['kn']) == (len(bm), old['h'], old['size'], old['sp'], 0)
    assert all(new['glyphs'][ICO_BASE + i] == old['glyphs'][ICO_BASE + i] for i in range(OLD_COUNT))
    assert new['n'] < 256 and ICO_BASE + new['n'] - 1 < 0xE200, 'ico28 would run into the disc code points'
    assert len(raw) <= 65536, 'ico28 unpacked must stay in the 65 536-byte slot class'

    mtime = struct.unpack_from('<I', old_gz, 4)[0]
    gz = gz_best(raw, 'ico28.font', mtime)
    assert gz[:10 + len('ico28.font') + 1] == old_gz[:10 + len('ico28.font') + 1] and gzip.decompress(gz) == raw
    node.data = gz

    blob, end, blobs = layout(rom, hole, region)
    struct.pack_into('<I', blob, 8, img.rom_size)        # the size field as stock and every build carry it
    blob[hole[0]:hole[1]] = base[CODE_LO - BASE:CODE_HI - BASE]   # v17..v20's code, where it is called
    out = bytearray(base)
    out[ro:ro + region] = blob
    out[VSLOT - BASE:VSLOT - BASE + 8] = NEW_VERSION
    payload = bytes(out[12:])
    out[0:8] = struct.pack('<II', cksum(payload), len(payload))
    out = bytes(out)

    ni = Image(out)
    assert ni.header_ok() and len(out) == len(base) and out[8:12] == base[8:12] and ni.rom_size == img.rom_size
    assert out[4:ro] == base[4:VSLOT - BASE] + NEW_VERSION + base[VSLOT - BASE + 8:ro]
    assert out[CODE_LO - BASE:CODE_HI - BASE] == base[CODE_LO - BASE:CODE_HI - BASE]
    assert out[SLACK_END - BASE:] == base[SLACK_END - BASE:]
    nfiles, ofiles = ni.romfs().files(), img.romfs().files()
    assert set(nfiles) == set(ofiles) and all(nfiles[p] == ofiles[p] for p in ofiles if p != FONT) and nfiles[FONT] == gz
    free_before = hole[0] - max([p + len(b) for p, b in blobs if p < hole[0]])
    free_after = region - end

    os.makedirs(OUT, exist_ok=True)
    open(os.path.join(OUT, 'neeo_release.bin'), 'wb').write(out)
    added = [dict(name=n, code='#%x' % (ICO_BASE + i), source=src) for i, (n, src) in enumerate(table) if i >= OLD_COUNT]
    moved = sorted(p for p, i, nd in ni.romfs().walk() if nd.offset > hole[0])
    meta = dict(crc='0x%08x' % cksum(out), size=len(out), sha256=hashlib.sha256(out).hexdigest(), version=ni.version_str(),
                app_version=VERSION, base=dict(build=BASE_DIR, crc='0x%08x' % BASE_CRC, sha256=BASE_SHA),
                stock=dict(crc='0x%08x' % cksum(stock), sha256=STOCK_SHA, size=len(stock)),
                romfs=dict(files_end='0x%08x' % (BASE + ro + end), code='0x%08x..0x%08x' % (CODE_LO, CODE_HI),
                           after_code=moved, free_before_code=free_before, free_after=free_after,
                           free_v20=dict(before_code=CODE_LO - B17.ROM_USED_END, after_code=SLACK_END - CODE_HI)),
                ico28=dict(glyphs=len(bm), raw=len(raw), gz=len(gz), gz_v20=len(old_gz), sha256_gz=hashlib.sha256(gz).hexdigest(),
                           names=names, added=added),
                patches=[dict(id='P21', addr='0x%08x' % VSLOT, file_offset='0x%05x' % (VSLOT - BASE), old=OLD_VERSION.hex(),
                              new=NEW_VERSION.hex(), what='the app version string')])
    json.dump(meta, open(os.path.join(OUT, 'build.json'), 'w'), indent=1)
    print('built v21', meta['crc'], meta['size'], 'bytes; app version', VERSION, '; ico28', len(old_gz), '->', len(gz),
          'bytes gz; files after the code:', ', '.join(moved), f'; ROMFS free: {free_after} B after the files',
          f'({free_before} B in the gap before the code)')
    for a in added:
        print(f"  {a['code']} {a['name']:12s} {a['source']}")
    return meta


def B20_code_between():
    """v18's P42, v19's P44 and v20's P46 follow v17's P39 back to back."""
    import build_v18 as B18, build_v19 as B19
    assert B17.CODE_END == B18.CODE and B18.CODE_END == B19.CODE and B19.CODE_END == B20.CODE
    return B18.CODE_BYTES + B19.CODE_BYTES + B20.CODE_BYTES


if __name__ == '__main__':
    main()
