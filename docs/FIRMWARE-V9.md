# Remote app firmware v9: the NEEO Reborn logo at startup (2026-12-21)

v9 = v8 with the NEEO Reborn logo on the remote's own startup screens. **Data only: the code is v8's byte for byte**, so
nothing the remote does after it has loaded our interface changes. Built and verified offline (`tools/fw/build_v9.py`,
`tools/fw/verify_v9.py`, 31 of 31 checks).

![The Reconnecting screen with v9 (mock-up from the built files)](style/startup-logo-v9.png)

## 1. What the remote shows while it starts

| When | What draws it | Can we change it? |
|---|---|---|
| The first second after power on, before the app runs | The **bootloader**, from its own ROMFS (`bootlogo.png`, 480 x 36) | **No.** The bootloader is never written: a bad one bricks the remote without SWD access. The recovery image has a copy too, and stays stock. |
| "Reconnecting", from the app starting until it has its interface (a few seconds) | The **app**: `startup_reconnect` in `/rom/gui/startup.xml`, picture `/rom/images/bootlogo.png` (186 x 36, the word NEEO) | **Yes**, in the app image's ROMFS, as the fonts were changed since v2 |
| First-time setup, pairing, demo / EMC modes, "Preparing Remote firmware upgrade", "applying updates" | The app, the same picture in five more screens of `startup.xml` | Yes, the same file |

So v9 changes the picture the app shows (the longest of the startup screens). The bootloader's brief "NEEO" before it
remains; nothing short of writing the bootloader can change that.

## 2. What changed (ROMFS only)

| File | v8 | v9 |
|---|---|---|
| `/images/bootlogo.png` | 2 891 B, 186 x 36 | 10 894 B, 200 x 191: `assets/logo.png` cut to its drawing, 64 colours (no dither), 8-bit RGBA, not interlaced, chunks IHDR IDAT IEND (the stock file's form; the stock pictures use the same row filters) |
| `/gui/startup.xml.gz` | | only the `x` / `y` of the six bootlogo `<image>`s: centred (x 140) and moved up so the bigger logo overlaps no text, button or spinner (checked per screen) |
| `xlargelight`, `large`, `normal`, `small` fonts; `spinner-white-plain.png.gz`; `bg-dithered.jpg.gz` | stock deflate | the same bytes deflated again with zopfli (`pigz -11`), keeping each stock gzip header and trailer: **lossless**, checked with two separate inflaters. This makes the room (the ROMFS was full). Our own fonts have been zopfli-packed since v2. |
| `jn.bin.gz` (the radio's firmware), `Naneye_top_bitmap.bin.gz` | | untouched |

The ROMFS keeps its place, length and size field; 2 313 bytes are left free (zero filled). The image keeps its length
(1 065 468 B) and version (0.53.8).

| | v9 |
|---|---|
| Image | `data/firmware/v9/neeo_release.bin` (NAS only, never GitHub) |
| crc (manifest `<crc>`) | **`0x23bbf7b1`** |
| sha256 | `fb7d53b175880f62a803a179b7c3e9919c78773c893976322120d5d9a35a8950` |
| Base | v8 (`0x917f6c1c`) |
| Code pins (`src/fwpatch.js`) | `CODE_PATCHES.v9 = CODE_PATCHES.v8` |

## 3. Speed after boot

None of it can change: the code is v8's, and the only new data is a picture and a screen layout that the remote reads
only on its startup screens (before it has our interface, and during firmware installs). Our interface never names
`bootlogo.png`. The recompressed fonts unpack to exactly the same bytes; they are unpacked once at start, as before
(zopfli output inflates at the same speed or faster). The logo decodes to about 150 KB for those few seconds, against
1.5 MB for the stock page background.

## 4. Install and revert

As every build since v2 (same version, so a restart only downloads it):
1. `echo v9 > data/brain/fw-patch` on the NAS (the server reads it on every request).
2. Restart the remote on its dock: it downloads v9 into `/flash`.
3. Hold POWER 15 s until it is off, press POWER + MUTE together, then **OK** (never MENU). Back in about a minute.
4. On the setup page, Status > Firmware: "I've installed it".

Revert: `echo v8 > data/brain/fw-patch`, then the same restart and bootloader OK.

**21 Dec, status page:** a restart after a download no longer counts as an install (it was assumed for a day, which
would have shown v9 as running before the bootloader step). A downloaded build that is not the running one shows as
waiting for install, with the steps, until "I've installed it".
