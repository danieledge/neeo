"""Single-colour app logo glyphs for the firmware fonts logo28 / logo58 (offline tool, used by build_v2.py).

Our own simplified drawings (one coverage bitmap each; the colour is the element's icoColor in gui_xml), not the
owners' artwork. The order fixes the code points (U+E300 + index): only ever append.
"""
import os
from PIL import Image, ImageDraw, ImageFont

TTF = os.path.expanduser('~/.local/share/fonts/neeo/')
if not os.path.isdir(TTF): TTF = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), 'deploy', 'fonts') + os.sep  # the repo's own copies (same files)
LOGO_BASE = 0xE300
# name, the colour the interface should give it (brand colour, lightened where the brand's own is too dark on our dark surfaces)
LOGOS = [('netflix', '#E50914'), ('youtube', '#FF0000'), ('disney', '#3D9BFF'), ('iplayer', '#FF4C98'),
         ('itvx', '#DEEB52'), ('channel4', '#FFFFFF'), ('channel5', '#E6007E'), ('prime', '#1A98FF')]
S = 8  # supersampling


def _text(d, z, text, ttf, box, stretch=1.0):
    """text scaled to fill box (x0, y0, x1, y1 in 0..100 units), by its ink"""
    x0, y0, x1, y1 = [v * z * S / 100 for v in box]
    f = ImageFont.truetype(TTF + ttf, 400)
    l, t, r, b = f.getbbox(text)
    im = Image.new('L', (r - l, b - t), 0)
    ImageDraw.Draw(im).text((-l, -t), text, font=f, fill=255)
    im = im.crop(im.getbbox())
    k = min((x1 - x0) / im.width, (y1 - y0) / im.height)
    w, h = max(1, round(im.width * k * stretch)), max(1, round(im.height * k))
    w = min(w, round(x1 - x0))
    im = im.resize((w, h), Image.LANCZOS)
    d._image.paste(255, (round((x0 + x1 - w) / 2), round((y0 + y1 - h) / 2)), im)


def draw(name, z):
    """z*z bytes of 8-bit coverage"""
    n = z * S
    im = Image.new('L', (n, n), 0)
    d = ImageDraw.Draw(im)
    u = n / 100
    P = lambda pts, fill=255: d.polygon([(x * u, y * u) for x, y in pts], fill=fill)
    if name == 'netflix':      # the N: two posts and the diagonal
        P([(22, 6), (40, 6), (40, 94), (22, 94)]); P([(60, 6), (78, 6), (78, 94), (60, 94)]); P([(22, 6), (40, 6), (78, 94), (60, 94)])
    elif name == 'youtube':    # the rounded screen with the play triangle cut out
        d.rounded_rectangle((3 * u, 17 * u, 97 * u, 83 * u), radius=20 * u, fill=255)
        P([(40, 33), (40, 67), (68, 50)], 0)
    elif name == 'disney':     # the arc over "D+"
        d.arc((2 * u, 6 * u, 98 * u, 110 * u), 196, 338, fill=255, width=round(7 * u))
        _text(d, z, 'D+', 'BricolageGrotesque-Bold.ttf', (10, 36, 90, 94))
    elif name == 'iplayer':    # the play mark: a slab and a triangle
        P([(14, 12), (32, 12), (32, 88), (14, 88)]); P([(41, 12), (41, 88), (92, 50)])
    elif name == 'itvx':
        _text(d, z, 'itvX', 'BricolageGrotesque-Bold.ttf', (2, 18, 98, 82))
    elif name == 'channel4':   # a 4 of blocks: stem, bar, diagonal, a hair apart
        P([(58, 6), (76, 6), (76, 56), (58, 56)]); P([(58, 75), (76, 75), (76, 94), (58, 94)])
        P([(8, 59), (92, 59), (92, 72), (8, 72)]); P([(38, 6), (55, 6), (55, 30), (27, 56), (8, 56)])
    elif name == 'channel5':
        _text(d, z, '5', 'BricolageGrotesque-Bold.ttf', (10, 4, 90, 96))
    elif name == 'prime':      # "prime" over the smile
        _text(d, z, 'prime', 'Geist-SemiBold.ttf', (2, 10, 98, 58))
        d.arc((12 * u, 30 * u, 88 * u, 88 * u), 30, 150, fill=255, width=round(7 * u))
        P([(78, 62), (92, 66), (82, 78)])
    else:
        raise ValueError(name)
    return im.resize((z, z), Image.LANCZOS).tobytes()


if __name__ == '__main__':
    import sys
    out = sys.argv[1]
    bg = (24, 24, 28)
    sheet = Image.new('RGB', (len(LOGOS) * 100 + 20, 250), bg)
    dd = ImageDraw.Draw(sheet)
    f = ImageFont.truetype(TTF + 'Geist-Medium.ttf', 13)
    for i, (nm, col) in enumerate(LOGOS):
        for z, y in ((58, 20), (28, 110)):
            a = Image.frombytes('L', (z, z), draw(nm, z))
            x = 20 + i * 100 + (58 - z) // 2
            dd.rounded_rectangle((x - 12 - (58 - z) // 2, y - 12, x + z + 12 + (58 - z) // 2, y + z + 12), 14, fill=(44, 44, 50))
            sheet.paste(Image.new('RGB', (z, z), col), (x, y), a)
        dd.text((20 + i * 100, 170), nm, font=f, fill=(200, 200, 205))
        dd.text((20 + i * 100, 188), '#e3%02x' % i, font=f, fill=(140, 140, 150))
        dd.text((20 + i * 100, 206), col, font=f, fill=(140, 140, 150))
    sheet = sheet.resize((sheet.width * 2, sheet.height * 2), Image.NEAREST)
    sheet.save(out)
