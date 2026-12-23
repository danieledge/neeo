"""Offline verification of data/firmware/v2/neeo_release.bin (v2: build_v2.py) against the stock image. Exit code 0 only if every
check passes. Also writes the preview PNGs. Uses its own eCos-style path lookup (ecos_open), not Romfs.parse."""
import sys, os, json, gzip, struct, hashlib, subprocess, shutil
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
import neeofont as nf

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
POC = os.path.join(FW, 'v2')
V1 = os.path.join(FW, 'poc')
PREV = [os.path.join(FW, 'previews')] + sys.argv[1:]   # extra preview folders (e.g. the scratchpad) as arguments
FLASH_BASE, FLASH_END = 0x080E0000, 0x08200000
SLOTS = [32768, 65536, 139000, 300000, 720000, 1200000]
results = []


def check(name, ok, detail=''):
    results.append((name, bool(ok)))
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))


def ecos_open(rom, path):
    """Find a file the way the firmware's ROMFS does (find_entry @0x08138d88): linear scan of each directory through
    the `next` offsets, node = header + 32 + 32*number, data = start + node.offset. Returns (node number, bytes)."""
    node = 0
    for part in [p for p in path.split('/') if p]:
        mode, _, _, _, size, _, off = struct.unpack_from('<IIHHIII', rom, 32 + 32 * node)
        if not mode & 1:
            return None
        p, found = 0, None
        while p < size:
            child, nxt = struct.unpack_from('<II', rom, off + p)
            e = rom.index(b'\0', off + p + 8)
            if rom[off + p + 8:e] == part.encode():
                found = child
                break
            p = nxt
        if found is None:
            return None
        node = found
    mode, _, _, _, size, _, off = struct.unpack_from('<IIHHIII', rom, 32 + 32 * node)
    return None if mode & 1 else (node, rom[off:off + size])


def gz_ok(b):
    """Shape of the stock files, and what the firmware reads: '.gz' name -> zlib; size = the last 4 bytes (0x08128234)."""
    raw = gzip.decompress(b)
    return b[:4] == b'\x1f\x8b\x08\x08' and struct.unpack('<I', b[-4:])[0] == len(raw), raw


def main():
    from PIL import Image as PI, ImageDraw, ImageFont
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    new = open(os.path.join(POC, 'neeo_release.bin'), 'rb').read()
    meta = json.load(open(os.path.join(POC, 'poc.json')))
    si, ni = Image(stock), Image(new)
    sys_ck = int(subprocess.run(['cksum', os.path.join(POC, 'neeo_release.bin')], capture_output=True, text=True).stdout.split()[0])

    # ── the image ────────────────────────────────────────────────────────
    check('stock image is the brain\'s (sha256)', hashlib.sha256(stock).hexdigest() == '41b3c82015990096f9c47997107ee6a111867b730b15b9af0cca514f49ae6c78')
    check('patched header: cksum of payload and payload length', ni.header_ok(), f'0x{ni.hcrc:08x} len {ni.hlen}')
    check('version bytes unchanged (0.53.8)', new[8:12] == stock[8:12] == bytes([0, 53, 8, 0]), ni.version_str())
    check('file cksum: own code = cksum(1) = poc.json', cksum(new) == sys_ck == int(meta['crc'], 16), f'0x{sys_ck:08x}')
    check('file cksum differs from stock (so the remote sees a new image)', sys_ck != 0x1e6eea06)
    check('same length as stock', len(new) == len(stock), str(len(new)))
    check('fits the flash slot', FLASH_BASE + len(new) <= FLASH_END, f'{FLASH_END - FLASH_BASE - len(new)} bytes free after the image')
    a, b = si.rom_off, si.rom_off + si.rom_used
    check('ROMFS at the same offset, same size field', ni.rom_off == si.rom_off and ni.rom_size == si.rom_size, hex(a))
    check('every byte before the ROMFS is stock, bar the 4-byte header cksum', new[4:a] == stock[4:a] and new[:4] != stock[:4])
    check('every byte after the ROMFS is stock', new[b:] == stock[b:], f'{len(new) - b} bytes')
    vt_s, vt_n = stock[12:12 + 8], new[12:12 + 8]
    check('vector table (stack pointer, reset) untouched', vt_s == vt_n, vt_n.hex())

    # ── the filesystem ───────────────────────────────────────────────────
    srom, nrom = stock[a:a + si.rom_size], new[a:a + ni.rom_size]
    try:
        nr = ni.romfs()
        parse_ok = True
    except Exception as e:
        parse_ok, nr = False, None
        print('   ', e)
    check('ROMFS parses with the strict reader', parse_ok)
    sr = si.romfs()
    spans = sorted({(nd.offset, nd.offset + nd.size) for nd in nr.nodes} | {(0, 32 + 32 * len(nr.nodes))})
    check('no two nodes overlap; all inside the stock ROMFS bytes; all 32-aligned',
          all(spans[i][1] <= spans[i + 1][0] for i in range(len(spans) - 1)) and spans[-1][1] <= si.rom_used and all(s % 32 == 0 for s, _ in spans),
          f'{len(nr.nodes)} nodes, last byte used {spans[-1][1]} of {si.rom_used}')
    rb = (lambda r: (r.canonical(), r.build())[1])(ni.romfs())  # the size field keeps the stock value, so skip it
    check('rebuilding the parsed patched ROMFS gives the same bytes (canonical mkromfs layout)', rb[:8] + rb[12:] == new[a:a + 8] + new[a + 12:a + nr.used])
    check('padding after the last file is zero', not any(new[a + nr.used:b]))
    dots = True
    for i, nd in enumerate(nr.nodes):
        if nd.is_dir:
            e = dict(nd.entries)
            dots &= e.get(b'.') == i and b'..' in e and nr.nodes[e[b'..']].is_dir
    check('every directory has correct . and ..', dots)
    sfiles, nfiles = sr.files(), nr.files()
    check('every stock path still exists', set(sfiles) <= set(nfiles), f'{len(sfiles)} stock, {len(nfiles)} now')
    added = sorted(set(nfiles) - set(sfiles))
    want_new = sorted(f'/fonts/{n}.font.gz' for n in ('geist15', 'geist18', 'geist22', 'brico28', 'ico28', 'ico40', 'disc', 'disc104', 'logo28', 'logo58'))
    check('new paths are exactly the ten new fonts', added == want_new, ' '.join(p.split('/')[-1][:-8] for p in added))
    lookup = all(ecos_open(nrom, p) is not None and ecos_open(nrom, p)[1] == d for p, d in nfiles.items())
    check('eCos-style lookup (own implementation) finds every path with the same bytes', lookup)
    check('eCos-style lookup on the stock image agrees with the reader', all(ecos_open(srom, p)[1] == d for p, d in sfiles.items()))
    check('unknown name is not found', ecos_open(nrom, '/fonts/nosuch.font.gz') is None and ecos_open(nrom, '/fonts/geist22.font') is None)
    changed = sorted(p for p in sfiles if sfiles[p] != nfiles[p])
    expect = ['/fonts/largelight.font.gz', '/fonts/normallight.font.gz', '/fonts/smallsymbol.font.gz', '/fonts/symbol.font.gz']
    check('stock files with different bytes are exactly the four intended', changed == expect, ' '.join(c.split('/')[-1] for c in changed))
    check('all 23 other stock files byte-identical', sum(1 for p in sfiles if sfiles[p] == nfiles[p]) == len(sfiles) - 4)
    for light, base in (('normallight', 'normal'), ('largelight', 'large')):
        ln, bn = ecos_open(nrom, f'/fonts/{light}.font.gz'), ecos_open(nrom, f'/fonts/{base}.font.gz')
        check(f'{light} is a hard link to {base} (same node) and unpacks to the stock {light}',
              ln[0] == bn[0] and gzip.decompress(ln[1]) == gzip.decompress(sfiles[f'/fonts/{light}.font.gz']) and bn[1] == sfiles[f'/fonts/{base}.font.gz'])

    # ── the fonts ────────────────────────────────────────────────────────
    fonts, ok_all, table = {}, True, []
    for p in sorted(nfiles):
        if not p.endswith('.font.gz'):
            continue
        name = p.split('/')[-1][:-8]
        shape, raw = gz_ok(nfiles[p])
        try:
            f = nf.parse(raw)
        except Exception as e:
            f = None
            print('   ', name, e)
        ok_all &= shape and f is not None
        fonts[name] = f
        slot = next(s for s in SLOTS if s >= len(raw))
        table.append((name, len(nfiles[p]), len(raw), slot, f['n'], f['h'], f['size'], f['sp'], f['kn']))
    check('all 18 font files: stock gzip shape, size trailer right, parse with the firmware-layout parser', ok_all and len(fonts) == 18)
    for t in table:
        print('     %-12s gz %6d  raw %7d  RAM slot %7d  glyphs %3d  rows %3d  size %3d  sp %d  kerning %d' % t)
    sfonts = {p.split('/')[-1][:-8]: gzip.decompress(d) for p, d in sfiles.items() if p.endswith('.font.gz')}
    for nm in ('symbol', 'smallsymbol'):
        sraw, nraw = sfonts[nm], gzip.decompress(nfiles[f'/fonts/{nm}.font.gz'])
        sf, f = nf.parse(sraw), fonts[nm]
        n = sf['n']
        woff, koff = struct.unpack_from('>II', sraw, 10)
        base = koff + 2 * n
        diff = sorted('%04x' % cp for cp in sf['glyphs'] if sf['glyphs'][cp] != f['glyphs'][cp])
        check(f'{nm}: same length, same header/index/widths/kerning; only bitmaps of the mapped glyphs differ',
              len(sraw) == len(nraw) and sraw[:base] == nraw[:base] and sraw[woff:] == nraw[woff:] and diff == sorted(meta['redrawn'][nm]) and sf['order'] == f['order'],
              f'{len(diff)} of {n} glyphs redrawn')
    for nm in ('geist15', 'geist18', 'geist22', 'brico28'):
        f = fonts[nm]
        k = meta['text'][nm]['space_kern']
        kern_ok = (f['kn'] == 0 and set(f['kidx']) == {0xFFFF}) if not k else (
            f['kn'] == 96 and f['kidx'][0] == 0 and set(f['kidx'][1:]) == {0xFFFF} and f['raw_kern'] == b''.join(struct.pack('BBb', 0, j, k) for j in range(95)) + b'\xff\xff\x00')
        check(f'{nm}: ASCII 0x20-0x7E; space zero wide as stock; kerning only after the space, a complete closed list; every other glyph has ink',
              f['order'] == list(range(0x20, 0x7F)) and kern_ok and f['glyphs'][0x20][0] == 0 and all(any(b) for cp, (w, b) in f['glyphs'].items() if cp != 0x20),
              f"sp {f['sp']}, space {3 * f['sp'] + k} px")
    names = meta['ico']['names']
    check('ico28: all glyphs from U+E100, each with ink; ico40: the first 12',
          fonts['ico28']['order'] == [0xE100 + i for i in range(len(names))] and fonts['ico40']['order'] == [0xE100 + i for i in range(12)]
          and all(any(b) for w, b in list(fonts['ico28']['glyphs'].values()) + list(fonts['ico40']['glyphs'].values())), f'{len(names)} glyphs')
    dk = lambda nm, cp, dm: fonts[nm]['order'] == [cp] and fonts[nm]['h'] == dm and fonts[nm]['glyphs'][cp][0] == dm and fonts[nm]['glyphs'][cp][1][dm * (dm // 2) + dm // 2] == 255
    check('disc: only U+E200, 72 px wide, 72 rows; disc104: only U+E201, 104 wide, 104 rows (rows = diameter, so a d x d button may draw it)',
          dk('disc', 0xE200, 72) and dk('disc104', 0xE201, 104))
    lg = meta['logo']
    check('logo28 / logo58: the logos from U+E300 in the listed order, z wide, z+1 rows, each with ink',
          all(fonts[f'logo{z}']['order'] == [lg['base'] + i for i in range(len(lg['names']))] and fonts[f'logo{z}']['h'] == z + 1
              and all(w == z and any(b) for w, b in fonts[f'logo{z}']['glyphs'].values()) for z in (28, 58)), ' '.join(lg['names']))
    check('the seven logos the owner listed are all there', set(['netflix', 'youtube', 'disney', 'iplayer', 'itvx', 'channel4', 'channel5']) <= set(lg['names']) and 'plex' not in lg['names'])
    v1same = [nm for nm in ('symbol', 'smallsymbol', 'geist15', 'geist18', 'geist22', 'brico28', 'ico28', 'ico40')
              if gzip.decompress(nfiles[f'/fonts/{nm}.font.gz']) == open(os.path.join(V1, 'fonts', nm + '.font'), 'rb').read()]
    check('the eight fonts v1 (installed) shares with v2 unpack to exactly v1\'s bytes', len(v1same) == 8, ' '.join(v1same))
    gnu = []
    for p, d in nfiles.items():
        if p.endswith('.gz'):
            r = subprocess.run(['gzip', '-dc'], input=d, capture_output=True)
            gnu.append(r.returncode == 0 and r.stdout == gzip.decompress(d))
    check('every .gz file also unpacks to the same bytes with GNU gzip (a second inflate implementation)', all(gnu), f'{len(gnu)} files')
    check('no font needs a bigger RAM slot than in v1 (all new ones fit the 32 768 class)', all(len(gzip.decompress(nfiles[f'/fonts/{n}.font.gz'])) <= 32768 for n in ('disc', 'disc104', 'logo28', 'logo58')))
    for k in ('small', 'normal', 'large', 'xlargelight'):
        ok = gzip.decompress(nfiles[f'/fonts/{k}.font.gz']) == sfonts[k]
    check('stock text fonts unpack unchanged', all(gzip.decompress(nfiles[f'/fonts/{k}.font.gz']) == sfonts[k] for k in ('small', 'normal', 'normallight', 'large', 'largelight', 'xlargelight')))

    # ── previews ─────────────────────────────────────────────────────────
    lab = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf', 12)
    BG, INK, DIM, AMB = (14, 14, 16), (245, 241, 232), (150, 146, 138), (245, 166, 35)
    # 1. the new fonts, laid out as the firmware lays text out
    im = PI.new('RGB', (480, 960), BG)
    dr = ImageDraw.Draw(im)
    y = 10
    for nm, lines in (('brico28', ['Living Room', 'Now playing 0123456789']), ('geist22', ['Heading 22: The quick brown fox', 'jumps over the lazy dog 12:45']),
                      ('geist18', ['Body 18: Kitchen lights  On 70%', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz 0123456789', '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~']),
                      ('geist15', ['Small 15: Artist - Album (Remastered 2011)', 'Sonos Arc, Kitchen, Bedroom  3 speakers'])):
        dr.text((8, y), nm, fill=AMB, font=lab)
        y += 16
        for s in lines:
            nf.draw(im, fonts[nm], s, 8, y, INK)
            y += fonts[nm]['h'] + 4
        y += 8
    for nm in ('ico28', 'ico40'):
        f = fonts[nm]
        dr.text((8, y), f"{nm}  #e100 … #{0xE100 + f['n'] - 1:04x}", fill=AMB, font=lab)
        y += 16
        x = 8
        for cp in f['order']:
            if x + f['size'] > 472:
                x, y = 8, y + f['h'] + 6
            nf.draw(im, f, chr(cp), x, y, INK)
            x += f['size'] + 8
        y += f['h'] + 12
    dr.text((8, y), 'disc #e200 (72), disc104 #e201 (104), with ico40 glyphs on top', fill=AMB, font=lab)
    y += 18
    d, d104 = fonts['disc'], fonts['disc104']
    nf.draw(im, d, chr(0xE200), 20, y + 16, (38, 38, 42)); nf.draw(im, fonts['ico40'], chr(0xE102), 20 + 16, y + 16 + (72 - 41) // 2, INK)
    nf.draw(im, d104, chr(0xE201), 130, y, AMB); nf.draw(im, fonts['ico40'], chr(0xE100), 130 + 32, y + (104 - 41) // 2, (20, 16, 8))
    nf.draw(im, d, chr(0xE200), 272, y + 16, (38, 38, 42)); nf.draw(im, fonts['ico40'], chr(0xE103), 272 + 16, y + 16 + (72 - 41) // 2, INK)
    y += 112
    import logos as LG
    hexc = lambda c: tuple(int(c[i:i + 2], 16) for i in (1, 3, 5))
    for z in (58, 28):
        f = fonts[f'logo{z}']
        dr.text((8, y), f"logo{z}  #e300 ... #{0xE300 + f['n'] - 1:04x}  " + ('  '.join(lg['names']) if z == 58 else '(each in its brand colour = icoColor)'), fill=AMB, font=lab)
        y += 16
        for i, (nm, col) in enumerate(LG.LOGOS):
            nf.draw(im, f, chr(0xE300 + i), 8 + i * (z + 1), y, hexc(col))
        y += f['h'] + 8
    newfonts = im
    # 2. before / after of every redrawn stock glyph
    sheets = {}
    for nm in ('symbol', 'smallsymbol'):
        sf, f = nf.parse(sfonts[nm]), fonts[nm]
        cps = sorted(int(c, 16) for c in meta['redrawn'][nm])
        cw, chh, cols = 2 * sf['size'] + 26, sf['h'] + 34, 6 if nm == 'symbol' else 6
        rows = (len(cps) + cols - 1) // cols
        sh = PI.new('RGB', (cols * cw, rows * chh + 22), BG)
        d2 = ImageDraw.Draw(sh)
        d2.text((6, 4), f'{nm}: stock (left, grey) -> patched (right)   {len(cps)} glyphs, same cells', fill=AMB, font=lab)
        for i, cp in enumerate(cps):
            x, y0 = (i % cols) * cw, 22 + (i // cols) * chh
            w = sf['glyphs'][cp][0]
            nf.draw(sh, sf, chr(cp), x + 6 + (sf['size'] - w) // 2, y0 + 2, DIM)
            nf.draw(sh, f, chr(cp), x + 14 + sf['size'] + (sf['size'] - w) // 2, y0 + 2, INK)
            d2.text((x + cw // 2, y0 + sf['h'] + 6), f"#{cp:04x} {meta['redrawn'][nm]['%04x' % cp]['lucide']}"[:cw // 7], fill=DIM, font=lab, anchor='mt')
            d2.rectangle((x, y0, x + cw - 1, y0 + chh - 1), outline=(40, 40, 46))
        sheets[nm] = sh
    both = PI.new('RGB', (max(s.size[0] for s in sheets.values()), sum(s.size[1] for s in sheets.values()) + 8), BG)
    both.paste(sheets['symbol'], (0, 0)); both.paste(sheets['smallsymbol'], (0, sheets['symbol'].size[1] + 8))
    for d_ in PREV:
        os.makedirs(d_, exist_ok=True)
        newfonts.save(os.path.join(d_, 'fw-v2-new-fonts.png'))
        both.save(os.path.join(d_, 'fw-v2-icons-before-after.png'))
        print('preview', os.path.join(d_, 'fw-v2-new-fonts.png'), os.path.join(d_, 'fw-v2-icons-before-after.png'))

    bad = [n for n, ok in results if not ok]
    print(f'\n{len(results) - len(bad)} of {len(results)} checks passed' + (f'; FAILED: {bad}' if bad else ''))
    json.dump(dict(passed=not bad, checks=results, crc=meta['crc'], sha256=hashlib.sha256(new).hexdigest()), open(os.path.join(POC, 'verify.json'), 'w'), indent=1)
    sys.exit(1 if bad else 0)


if __name__ == '__main__':
    main()
