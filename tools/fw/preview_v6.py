"""Preview of ico28 as built into data/firmware/v6 (offline): every glyph read back from the image's own ROMFS and
drawn as the remote draws it (8-bit coverage as alpha, white on the interface's #0c0d11), at 1:1 in a 9-a-row grid
with each code point under it, then the three v6 glyphs again enlarged 4x (nearest neighbour, so the pixels show).
Output: data/firmware/previews/v6-ico28.png (shown at 2x so the 1:1 grid is easy to look at).

usage: python3 tools/fw/preview_v6.py
"""
import sys, os, gzip
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from PIL import Image, ImageDraw, ImageFont
from neeofw import Image as FwImage
import neeofont as nf

ROOT = os.path.dirname(os.path.dirname(HERE))
SRC = os.path.join(ROOT, 'data', 'firmware', 'v6', 'neeo_release.bin')
OUT = os.path.join(ROOT, 'data', 'firmware', 'previews', 'v6-ico28.png')
BG, INK, DIM, NEW = (0x0c, 0x0d, 0x11), (255, 255, 255), (0x80, 0x84, 0x90), (0xff, 0xb0, 0x40)
LABEL = os.path.expanduser('~/.local/share/fonts/neeo/GeistMono-Regular.ttf')


def main():
    f = nf.parse(gzip.decompress(FwImage(open(SRC, 'rb').read()).romfs().files()['/fonts/ico28.font.gz']))
    h, cps = f['h'], f['order']
    cw, ch, cols = 52, 50, 9
    rows = (len(cps) + cols - 1) // cols
    zoom, zw = 4, 3 * (28 * 4 + 24)
    W = max(cols * cw + 16, zw + 16)
    H = 8 + rows * ch + 16 + h * zoom + 24
    im = Image.new('RGB', (W, H), BG)
    d = ImageDraw.Draw(im)
    lab = ImageFont.truetype(LABEL, 9)
    for i, cp in enumerate(cps):
        w, b = f['glyphs'][cp]
        x, y = 8 + (i % cols) * cw + (cw - w) // 2, 8 + (i // cols) * ch
        im.paste(Image.new('RGB', (w, h), INK), (x, y), Image.frombytes('L', (w, h), b))
        d.text((8 + (i % cols) * cw + cw // 2, y + h + 2), '%x' % cp, fill=NEW if i >= 38 else DIM, font=lab, anchor='mt')
    y0 = 8 + rows * ch + 8
    for k, cp in enumerate(cps[38:]):
        w, b = f['glyphs'][cp]
        g = Image.frombytes('L', (w, h), b).resize((w * zoom, h * zoom), Image.NEAREST)
        x = 8 + k * (28 * zoom + 24)
        d.rectangle((x - 1, y0 - 1, x + w * zoom, y0 + h * zoom), outline=(0x24, 0x26, 0x2e))
        im.paste(Image.new('RGB', g.size, INK), (x, y0), g)
        d.text((x + w * zoom // 2, y0 + h * zoom + 4), '#%x' % cp, fill=NEW, font=lab, anchor='mt')
    im = im.resize((W * 2, H * 2), Image.NEAREST)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    im.save(OUT)
    print(OUT, im.size, len(cps), 'glyphs')


if __name__ == '__main__':
    main()
