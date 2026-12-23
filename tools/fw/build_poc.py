"""Build the patched app image (data only, no code change) into data/firmware/poc/. Offline; serves nothing.

What changes inside /rom/fonts (everything else in the ROMFS, and every byte outside it except the 8-byte header
cksum, stays stock):
  - normallight.font.gz / largelight.font.gz become hard links to normal / large (their unpacked bytes are identical,
    asserted here), which frees the room; nothing is appended and the image keeps its stock length
  - symbol / smallsymbol: same file layout, widths, kerning; the bitmaps of the mapped glyphs redrawn with Lucide
  - new: geist15 geist18 geist22 brico28 (text), ico28 ico40 (Lucide icons, U+E100..), disc (solid discs, U+E200..)
"""
import sys, os, json, gzip, base64, struct, hashlib, subprocess
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, Romfs, Node, cksum
import neeofont as nf

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
POC = os.path.join(FW, 'poc')
TTF = os.path.expanduser('~/.local/share/fonts/neeo/')
if not os.path.isdir(TTF): TTF = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), 'deploy', 'fonts') + os.sep  # the repo's own copies (same files)
STOCK_SHA = '41b3c82015990096f9c47997107ee6a111867b730b15b9af0cca514f49ae6c78'  # /opt/tr2/neeo_release.bin on the brain
TEXT = [('geist15', 'Geist-Medium.ttf', 15), ('geist18', 'Geist-SemiBold.ttf', 18), ('geist22', 'Geist-SemiBold.ttf', 22), ('brico28', 'BricolageGrotesque-Bold.ttf', 28)]
ICO_BASE, DISC_BASE, DISCS, ICO40 = 0xE100, 0xE200, [72, 104], 12


def run(*a):
    r = subprocess.run(a, cwd=ROOT, capture_output=True, text=True)
    if r.returncode:
        sys.exit(f'{a}: {r.stderr}')
    print(r.stdout.strip())


def main():
    os.makedirs(os.path.join(POC, 'fonts'), exist_ok=True)
    raw = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    assert hashlib.sha256(raw).hexdigest() == STOCK_SHA, 'stock app image is not the brain\'s'
    img = Image(raw)
    assert img.header_ok() and img.version == bytes([0, 53, 8, 0])
    rom = img.romfs()
    assert rom.build() == raw[img.rom_off:img.rom_off + img.rom_used], 'gate A: stock ROMFS does not rebuild byte-identical'
    rom = img.romfs()
    fonts_i = dict(rom.nodes[0].entries)[b'fonts']
    fdir = rom.nodes[fonts_i]
    ent = dict(fdir.entries)
    data = lambda n: rom.nodes[ent[n.encode()]].data
    mtime = rom.nodes[ent[b'normal.font.gz']].ctime

    # 1. hard links: only if the unpacked fonts really are the same
    for light, base in (('normallight', 'normal'), ('largelight', 'large')):
        assert gzip.decompress(data(light + '.font.gz')) == gzip.decompress(data(base + '.font.gz')), f'{light} differs from {base}'

    # 2. redraw stock icon glyphs in place (bitmap bytes only)
    cells = {}
    stockfont = {}
    for nm, z in (('symbol', 58), ('smallsymbol', 30)):
        d = gzip.decompress(data(nm + '.font.gz'))
        f = nf.parse(d)
        stockfont[nm] = d
        c = {}
        for cp, (w, b) in f['glyphs'].items():
            rows = [y for y in range(f['h']) if any(b[y * w:(y + 1) * w])]
            cols = [x for x in range(w) if any(b[y * w + x] for y in range(f['h']))]
            c['%04x' % cp] = dict(w=w, h=f['h'], ink=[cols[0], rows[0], cols[-1], rows[-1]])
        cells[nm] = dict(z=z, cells=c)
    json.dump(cells, open(os.path.join(POC, 'cells.json'), 'w'))
    run('node', 'tools/fw/redraw.mjs', 'data/firmware/poc/cells.json', 'data/firmware/poc/redraw.json')
    run('node', 'tools/fw/icons.mjs', 'data/firmware/poc/icons.json', '28', '40')
    red = json.load(open(os.path.join(POC, 'redraw.json')))
    newfiles, redrawn = {}, {}
    for nm in ('symbol', 'smallsymbol'):
        d = bytearray(stockfont[nm])
        n, h = struct.unpack_from('>HH', d, 0)
        woff, koff = struct.unpack_from('>II', d, 10)
        base = koff + 2 * n
        redrawn[nm] = {}
        for i in range(n):
            cp, off = struct.unpack_from('>HI', d, 20 + 6 * i)
            r = red[nm].get('%04x' % cp)
            if not r:
                continue
            w = d[woff + i]
            b = base64.b64decode(r['b'])
            assert len(b) == w * h
            d[base + off:base + off + w * h] = b
            redrawn[nm]['%04x' % cp] = dict(lucide=r['lucide'], filled=r['filled'], scale=r['scale'])
        assert len(d) == len(stockfont[nm])
        # nothing but bitmap bytes moved: header, index, kerning index, widths and kerning triples are stock
        assert d[:base] == stockfont[nm][:base] and d[woff:] == stockfont[nm][woff:]
        newfiles[nm] = bytes(d)

    # 3. new fonts
    info = {}
    for nm, ttf, px in TEXT:
        newfiles[nm], i = nf.text_font(TTF + ttf, px)
        assert not i['clipped'], f'{nm}: ink cut off {i["clipped"]}'
        info[nm] = dict(ttf=ttf, px=px, **i)
    ic = json.load(open(os.path.join(POC, 'icons.json')))
    assert ic['base'] == ICO_BASE
    for z, count in ((28, None), (40, ICO40)):  # ico40: only the first 12 (transport, plus, minus, check, x, power, cog)
        newfiles[f'ico{z}'] = nf.icon_font([base64.b64decode(b) for b in ic['sizes'][str(z)][:count]], z, ICO_BASE)
    newfiles['disc'] = nf.disc_font(DISCS, DISC_BASE)

    # 4. the new /rom/fonts
    def setfile(name, blob):
        k = (name + '.font.gz').encode()
        gz = nf.gz_like_stock(blob, name + '.font', mtime)
        open(os.path.join(POC, 'fonts', name + '.font'), 'wb').write(blob)
        if k in ent:
            rom.nodes[ent[k]].data = gz
        else:
            nd = Node(0x4b0008, 1, 0, 0, 0, mtime, 0)
            nd.data = gz
            rom.nodes.append(nd)
            fdir.entries.append((k, len(rom.nodes) - 1))
            ent[k] = len(rom.nodes) - 1
        return len(gz)
    sizes = {}
    for nm, blob in newfiles.items():
        sizes[nm] = dict(raw=len(blob), gz=setfile(nm, blob))
    for light, base in (('normallight', 'normal'), ('largelight', 'large')):
        fdir.entries = [(n, ent[(base + '.font.gz').encode()] if n == (light + '.font.gz').encode() else c) for n, c in fdir.entries]
        rom.nodes[ent[(base + '.font.gz').encode()]].nlink = 2
    rom.canonical()                      # mkromfs numbering; drops the two nodes nothing names any more
    blob = rom.build()
    free = img.rom_used - len(blob)
    if free < 0:
        sys.exit(f'payload too big by {-free} bytes: {sizes}')
    blob = bytearray(blob + bytes(free))  # same region, zero filled; the image keeps its stock length
    struct.pack_into('<I', blob, 8, img.rom_size)
    out = img.with_romfs(bytes(blob))
    assert len(out) == len(raw) and out[8:12] == raw[8:12]
    open(os.path.join(POC, 'neeo_release.bin'), 'wb').write(out)
    meta = dict(crc='0x%08x' % cksum(out), size=len(out), sha256=hashlib.sha256(out).hexdigest(), version=img.version_str(),
                stock=dict(crc='0x%08x' % cksum(raw), sha256=STOCK_SHA, size=len(raw)),
                romfs_free=free, fonts=sizes, text=info, redrawn=redrawn,
                ico=dict(base=ICO_BASE, names=ic['names'], ico40=ic['names'][:ICO40]), disc=dict(base=DISC_BASE, diameters=DISCS))
    json.dump(meta, open(os.path.join(POC, 'poc.json'), 'w'), indent=1)
    print('built', meta['crc'], meta['size'], 'bytes; ROMFS bytes still free', free)
    for k, v in sizes.items():
        print(f'  {k:12s} raw {v["raw"]:7d}  gz {v["gz"]:6d}')


if __name__ == '__main__':
    main()
