# Remote app firmware v6: three more icons in ico28 (2026-12-17)

v6 = v5 with only the font `/rom/fonts/ico28.font.gz` rebuilt: 41 glyphs instead of 38. Built and verified offline; **not served, not installed, not tried on the remote**. `data/brain/fw-patch` is unchanged.

## What changed

| Code point | Name (`fwGlyph`) | Drawn from |
|---|---|---|
| `#e126` | `sofa` | Lucide `sofa` |
| `#e127` | `lbpause` | `tools/fw/custom-icons/lightbulb-pause-b.svg` (a light bulb with pause bars) |
| `#e128` | `lbrestore` | `tools/fw/custom-icons/lightbulb-restore-c.svg` (a small bulb inside a restore arrow) |

- `tools/fw/glyphs.mjs`: the three are appended to `GLYPHS`, so the first 38 code points stay the same. `ICO28_V5_COUNT = 38`. A source of `custom:<name>` means `tools/fw/custom-icons/<name>.svg`. These use the same 24-unit viewBox, stroke 2 and round caps as Lucide. `tools/fw/icons.mjs` loads them.
- ico40 is unchanged (12 glyphs).
- `build_v2.py` now takes only the first 38 for ico28, so running it again still gives v2.
- The font format is the same as before: 29 rows, every glyph 28 wide, sp 3, no kerning.
  - Raw size: 33 681 bytes. Gzipped (zopfli, the same gzip header as v5's): 6 351 bytes, up from 5 623.
  - The first 38 bitmaps come from v5's own ico28. A fresh render produces them byte for byte.
- ROMFS: every other file, the node order and the metadata are v5's. The layout is rebuilt in the same region, and the tail is filled with zeros. **1 408 bytes are still free** (v5 had 2 144).
- Code, the vector table, the version bytes 0.53.8 and everything after the ROMFS are v5's. Only the 4-byte header cksum is new. The recovery and bootloader are never touched.

| | v6 |
|---|---|
| Image | `data/firmware/v6/neeo_release.bin`, 1 065 468 bytes |
| crc (manifest `<crc>`) | **`0x401b07de`** |
| sha256 | `46131f701e158a89f464bf8356e5a779b28442efe8dda2de2a1758f7726ae269` |
| Base | v5 (`0x8a980ea2`, sha256 pinned) |

## Build, verify, preview

- `python3 tools/fw/build_v6.py`: pins v5 (sha256, crc, and v5's `verify.json` must vouch for it). It renders the glyphs, asserts that the first 38 equal v5's, and writes `data/firmware/v6/{neeo_release.bin,build.json}`. The build is reproducible: the same sha256 on every run.
- `python3 tools/fw/verify_v6.py`: **35 of 35** checks pass, and it writes `verify.json`. It checks that:
  - every byte outside the ROMFS equals v5 (bar the header cksum);
  - every ROMFS file other than ico28 equals v5, along with the tree and node metadata;
  - ico28's first 38 glyphs are byte-identical to v5's, and the three new ones sit at U+E126 to U+E128 and match a fresh render;
  - the pins are correct and the stock recovery and bootloader are unchanged;
  - running `verify_v5.py` on v6 (and through it verify_v4, v3 and v2) fails exactly the pinned checks that compare the image or ROMFS with that level's base, or that count 38 icons. Everything else passes, including the v5 code-site, disassembly and emulation checks.
- `src/fwpatch.js`: `FW_BUILDS.v6 = 'v6'`, `CODE_PATCHES.v6 = CODE_PATCHES.v5`. `npm test`: 33 of 33 pass (3 new v6 tests; the switch test maps `v6`).
- `python3 tools/fw/preview_v6.py` writes `data/firmware/previews/v6-ico28.png`. It reads ico28 back from the v6 image and draws it white on #0c0d11 at 1:1, then shows the three new glyphs at 4x.

## Install and revert (not done; for the owner)

The steps are the same as for v5 (FIRMWARE-V5.md §7):
1. Put `v6` in `data/brain/fw-patch` and restart the server.
2. Restart the remote on the dock. The gate should pass with crc `0x401b07de`.
3. Open the bootloader menu: hold POWER 15 s, press POWER + MUTE, then OK.

Revert: put `v5` back and repeat.

If the remote is already on v5, nothing about Wi-Fi changes: the CC3100 config version stays 3 and the update does not run again. If it comes from v4 or older, the first boot runs the v5 one-off config update.

Until v6 is installed, `#e126` to `#e128` draw nothing on the remote. Expect one "Requested char not available" log line per glyph, which is harmless. So the interface should use `sofa`, `lbpause` and `lbrestore` only when the remote runs v6.
