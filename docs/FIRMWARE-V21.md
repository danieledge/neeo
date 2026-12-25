# Remote app firmware v21: 24 more icons in ico28 (2026-12-25)

v21 = v20 with only the font `/rom/fonts/ico28.font.gz` rebuilt (65 glyphs instead of 41) and its own version
**0.54.21**. Built and verified offline with `tools/fw/build_v21.py` and `tools/fw/verify_v21.py` (35 of 35).
**Installed 25 Dec 2026** (14:24, after a rollback to v20 that turned out to be unneeded: the crash that day was the 988 kB gui_xml of the `roundfocus` trial, not this build).

## What changed

The owner's three sets (24 Dec), Lucide, the same drawing as before (24-unit viewBox, stroke 2, round caps, outline):

| Code points | Names (`fwGlyph`) |
|---|---|
| `#e129` to `#e130` (house) | `moon`, `door` (Lucide door-open), `lock`, `flame`, `thermometer`, `fan`, `blinds`, `plug` |
| `#e131` to `#e138` (media) | `search`, `heart`, `list`, `cast`, `mic`, `radio`, `podcast`, `film` |
| `#e139` to `#e140` (status) | `battery`, `wifi`, `warning` (Lucide triangle-alert), `info`, `clock`, `calendar`, `cloud`, `rain` (Lucide cloud-rain) |

- `tools/fw/glyphs.mjs`: the 24 are appended to `GLYPHS`, so the first 41 code points stay the same.
  `ICO28_V20_COUNT = 41`. No name was already taken (`offline` is cloud-off, `sun` is sun).
- The font format is the same: 29 rows, every glyph 28 wide, sp 3, no kerning.
  - Raw: 53 385 bytes (v20: 33 681). Gzipped (zopfli, v20's gzip header): 11 010 bytes (v20: 6 351).
  - Unpacked it stays in the 65 536-byte slot class, the class ico28 has taken since v6.
  - The first 41 bitmaps come from v20's own ico28. A fresh render produces them byte for byte.
- ico40 is unchanged (12 glyphs).

## The room

v17 to v20 keep their code in the ROMFS region's padding: P39, P42, P44 and P46, `0x081CA000` to `0x081CA56C`,
called at those addresses. v20's files ended 1 258 bytes before it. The new ico28 is 4 659 bytes larger, so the files
no longer fit in front of the code.

v21 lays the ROMFS out again the mkromfs way (directories, then files, in node order, 32-aligned), with one rule
more: a file that would overlap the code starts after it. Only `/gui/startup.xml.gz` (3 662 B) moves behind the code.
Each file is read by its node's offset and size (eCos romfs, `neeofw.py`, `src/viewer/romfs.js`), never by walking
the data, so the gap is harmless. The size field stays stock's, as in every build.

| | v20 | v21 |
|---|---|---|
| Files end | `0x081C9B16` | `0x081CB3D6` (after the code) |
| Free before the code | 1 258 B | 258 B |
| Free after the code, to the stock ROMFS end | 7 442 B | **3 752 B** |

New code in a later build goes after `0x081CB3D6` (32-aligned), or the ROMFS moves round it as v21 does.

## The image

| | v21 |
|---|---|
| Image | `data/firmware/v21/neeo_release.bin`, 1 065 468 bytes |
| crc (manifest `<crc>`) | **`0x9b45799f`** |
| sha256 | `e169fc9459be0a1c57286e29c01323ef3cf6f15e70c783ba38cf3ed918d8c068` |
| Base | v20 (`0x056207bb`, sha256 pinned) |
| Version | `0.54.21` (P21, the 8-byte slot at `0x081653D4`) |

Every byte before the ROMFS is v20's, apart from the header cksum and the version slot. v17 to v20's code is
byte for byte at the same addresses, and everything after the stock ROMFS end is unchanged. The recovery and
bootloader are never touched.

## Build and verify

- `python3 tools/fw/build_v21.py` pins v20 (sha256, crc, and v20's `verify.json` must vouch for it). It renders the
  glyphs, asserts that the first 41 equal v20's, and writes `data/firmware/v21/{neeo_release.bin,build.json}`. The
  build is reproducible: the same sha256 on every run.
- `python3 tools/fw/verify_v21.py`: **35 of 35** checks pass, and it writes `verify.json`. It checks that:
  - the bytes outside the ROMFS and the code are v20's;
  - the ROMFS has the same tree and node metadata as v20, every file 32-aligned, none overlapping another or the
    code, every other byte zero;
  - every file other than ico28 is byte-identical to v20's, and `src/viewer/romfs.js` reads the same files;
  - ico28's first 41 glyphs equal v20's, and the 24 new ones sit at U+E129 to U+E140 and match a fresh render;
  - the pins in `src/fwpatch.js` are right;
  - running `verify_v20.py` on v21 (emulation included) fails exactly the 5 checks that compare the ROMFS or the
    version with v19 / v20, and passes the other 37.
- `src/fwpatch.js`: `CODE_PATCHES.v21` (v20's with P21 "0.54.21"), `ROM_CODE.v21 = ROM_CODE.v20`, `FW_BUILDS.v21`,
  `FW_VERSIONS.v21`. `npm test`: 392 of 392 (the v21 pins and gate, the glyphs, the stand-ins).

## The server

- `src/fwfont.js` `glyphSince(name)` gives 2, 6 or 21. `fwGlyphFor(name, fw)` gives the glyph to draw on the build
  the remote runs (`data/brain/fw-running`): the glyph itself, or its stand-in from `GLYPH_STANDIN` before v21. For
  example `moon` draws as `scene`, `warning` as `bell`. Every stand-in is one of the first 38. `src/ui.js` `gb()`
  uses it for every ico28 glyph, which replaces v6's own `V6_STANDIN`. So a v20 remote never shows a blank button.
- `heating` keeps the stock `smallsymbol` thermometer (`#e032`) on every build, so the name `thermometer` in a config
  draws that glyph too.
- Config and designer: the glyph lists come from `GLYPHS`, so `home.rows[].icon`, `house_scenes`, `scenes` and
  `power_menu` take the new names. The designer's picker draws each glyph with the running build's ico28: until v21
  runs, the 24 show as a marked box, and their tooltip says "firmware v21; a stand-in before it". `src/icons.js` has
  them too, so pictures (without `native`) draw them on every build.
- The `fwfont` test screen still shows the first 41 glyphs. The 24 more would not fit above ico40's rows.

## Install and revert (not done; for the owner)

Install it the same way as v14 to v20: write `v21` to fw-patch, then install by the dock route (it asks first on
Status). fw-running should then read `v21`, and the remote 0.54.21. Nothing else changes. A config glyph such as
`moon` then draws itself instead of its stand-in.

Revert: name `v20` in fw-patch and install the same way. From a remote that will not start, use the boot install
(hold POWER 15 s, then POWER and MUTE together, then OK) with `v20` or `stock` in fw-patch.

## Risks

- This is the first build with a gap inside the ROMFS, and the first with a file (`startup.xml.gz`, read at every
  start) placed behind code. By the eCos romfs reader that is fine, but it has not been tried on the device. If the
  remote does not start, use the boot install above.
- Some glyphs are fine-grained at 28 px: `blinds` (slats 1 px apart), `film` (small sprocket holes), `fan`,
  `podcast` and `door` (a 1 px knob). Look at them on the device before you lean on them.
