# Remote app firmware v16: the live picture redrawn alone (2026-12-22)

v16 = v15 with **only the live picture's own button repainted** for each frame, with its own version **0.54.16**. It was
built and verified offline with `tools/fw/build_v16.py` and `tools/fw/verify_v16.py`: 40 of 40 checks pass, emulation
included. It is not yet installed.

The Wi-Fi move (FIRMWARE-V14.md §5) is now planned for v17.

## 1. Why: the jiggle

v15 (FIRMWARE-V15.md) ends each frame with the stock "stored picture" call `0x08117DFC`, which sets the GUI
Manager's `+0x9C8`. The render function (`0x081195A0`) takes that as a request to **redraw everything**: it sets the
full-redraw global `0x20002280`, every widget's ShouldDraw (`0x0811A27C`) then answers 1, every widget repaints, and the
painter (`0x0812251A`) copies all 800 rows to the panel. For each frame (several a second), the whole screen was redrawn,
which showed as a jiggle.

## 2. What v16 does

The stock GUI already has a per-widget path. A focus change does not redraw the screen: it sets the dirty byte
(`+0x73`, the Invalidate at vtable `+0x4C` = `0x0811A07A`) of the widgets involved. In the next round only they repaint
(ShouldDraw reads and clears `+0x73`; a container repaints only when it is dirty itself, otherwise its children decide
alone), and only their rows are flushed.

The picture thread cannot call Invalidate on the button: it does not know which widget shows the picture, and widgets are
not safe to touch from that thread. v16 therefore marks the **picture**, and lets the button find the mark when the GUI
asks it whether to draw:

- **P33, the loop (v15's P33 with the tail changed).** After the copy, while the ContentManager mutex is still held, the
  loop sets byte `+0x39` of the stored ImageContent to 1. There is **no call of `0x08117DFC`**, so there is no redraw of
  the whole screen. The rest of the loop is v15's: same 232 bytes, same place, same literals.
- **P34, ShouldDraw's layer-0 path (`0x0811A294`).** v4's P12 put a `b.w` to its cave (`0x0815ACA8`) here. v16 points
  it at P35 instead.
- **P35, the check (40 bytes at `0x0815C3CC`).** If the widget's vtable is guilib::Button's (`0x081D7F68`), and its
  image content (`Button +0x130`, which is the Image's `+0xA8` at `Button +0x88`) is not null, and that content's
  `+0x39` is not zero:
  - it clears `+0x39`;
  - it jumps to `0x0811A28A`, ShouldDraw's own "draw it" return (clear `+0x73`, return 1).

  In every other case it goes on to v4's P12 unchanged, with the same registers.

So a frame repaints the live button alone, on the GUI thread's next round, with the stock Button and Image draw. The
Image draw (`0x08124FC8`) takes the picture from the ContentManager into `+0xA8` on every draw (states 0 and 2), under
the same mutex the loop holds while copying. The repaint therefore reads a whole frame, not one half-copied.

### 2.1 The mark byte

ImageContent is 0x48 bytes (CreateImageContent `0x08119CB8`). `+0x38` is a byte (strb) and `+0x40` a u64 (strd), so
`+0x39..+0x3F` is padding that no constructor writes. A linear sweep of the code finds only two instructions that touch
`[reg, #0x39]`: `0x0814E538` and `0x08150458`, both in the network stack on other objects. v16 adds three: P33's set,
and P35's read and clear.

A new ImageContent is allocated, not zeroed, so `+0x39` may start as garbage. The cost is at most one extra repaint of
that button: it is read once and cleared.

### 2.2 P35's place: `__gnu_Unwind_Save_WMMXD`

Free space was needed: the dead soft-float block used by earlier builds is full. `0x0815C3CC..0x0815C40F` (68 B) is
`__gnu_Unwind_Save_WMMXD`: 16 × `stcl p1` and `bx lr`. It is dead code:

- iWMMXt is an XScale coprocessor. On this Cortex-M7 those instructions fault.
- It is called only from `_Unwind_VRS_Pop`'s WMMXD case (`0x0815C1AE`, `0x0815C270`), and nothing points to it.
- That case runs only for an unwind opcode 0xC0..0xC7. The verifier parses all 1 739 `.ARM.exidx` entries (at
  `0x080E4FF0`) and their `.ARM.extab` words: there are no such opcodes and no unknown ones.

`restore_non_core_regs` (`0x0815BA94`) is reached with the WMMX flags already set to "nothing saved".

P35 uses 40 of the 68 bytes, leaving 28.

### 2.3 Other cases

- **Layer 1, or the full-redraw global set.** ShouldDraw goes to `0x0811A28A` before P34. Nothing changes, and the mark
  stays for the next layer-0 check, which costs one extra repaint.
- **Another class with a marked picture** (an Image placed directly on a page, for example). This is not handled: v16
  repaints only Buttons. On a v16 remote the live picture is a Button (the camera card), as it is in v15.
- **A see-through Button with a marked picture.** It skips v4's P12 "defer to the background" step. The live button is
  opaque, so this does not arise.

## 3. The sites

| Site | Address (file offset) | Bytes | What |
|---|---|---|---|
| P34 | `0x0811A294` (`0x3A294`) | 4 | `b.w 0x0815C3CC` (v15: `b.w 0x0815ACA8`) |
| P33 | `0x0815B41C` (`0x7B41C`) | 232 | the loop: v15's, with the mark in place of the redraw-all |
| P35 | `0x0815C3CC` (`0x7C3CC`) | 40 | the check, in the dead Save_WMMXD |
| P21 | `0x081653D4` (`0x853D4`) | 8 | `"0.54.16"` |

108 bytes differ from v15. Everything else is the same, including the ROMFS and everything after it. The memory at start
is v15's: the same pictures and screens, and the slab set-up and pools unchanged (`0x080FF4E0..0x081001D0`).

- v16: crc **0xe22e1c27**, sha256 in `data/firmware/v16/build.json` / `verify.json`.
- Pins: `CODE_PATCHES.v16` in src/fwpatch.js (v15's, with the P12 site, P33 and P21 carrying v16's bytes, plus P35).
- Gate: `FW_BUILDS.v16`, `FW_VERSIONS.v16 = '0.54.16'`.

## 4. Verification (`verify_v16.py`)

1. **Against v15.** Same length and header, ROMFS identical, every differing byte inside the four sites, and v15's bytes
   put back give v15.
2. **From the code:**
   - ShouldDraw's stock layout;
   - the Button and Image RTTI names, the Button constructor (Image at `+0x88`, `+0x130` zeroed), and the Button draw
     (ShouldDraw first, then the Image draw);
   - the Image draw re-fetching from the ContentManager into `+0xA8`;
   - the ImageContent layout, and the `[reg, #0x39]` sweep;
   - Save_WMMXD's code and callers, and the exidx parse;
   - the ways into P35 (P34 and the two dead calls only);
   - P35's exits and registers (it writes r0 and r2 only, and stores only the cleared mark);
   - P33 equal to v15's up to the copy, with no `bl 0x08117DFC`.
3. **Emulation:**
   - a. ShouldDraw, v15 against v16, in 864 cases (class × layer × full redraw × dirty × picture × mark × background ×
     active background). In the 24 live cases v16 returns 1 and clears only the mark and the dirty byte. In every other
     case it returns and writes exactly what v15 does. r1, ip and sp are kept in all cases.
   - b. The picture loop:
     - normal addresses: as v15;
     - a live address, 6 frames then a 204: no redraw-all call, no write to the GUI object (Manager `+0x9C8`) or to
       `0x20002280`. The mark is set once a frame, after the copy and before the unlock, and nothing else of the
       picture is written;
     - the stops (not a picture, address gone, another size, 204 at once): no mark.
4. **Pins and gate:** `CODE_PATCHES.v16`, and stock with the pins applied equals v16 up to the ROMFS.
5. Recovery and bootloader are unchanged.

**Not verified:** the real GUI thread round on the device:

- that the live button is the Button the camera screen builds (ui.js uses a button for the card, as v15's live picture
  does);
- that no layer-1 overlay sits over it and gets drawn over it.

The first session will show this.

## 5. The server: livez frames (src/live.js)

Frames for a v16 remote go as **livez**: a 2-bytes-a-pixel 4ZL (RGB565, format 2, no dither). The picture is half the
camera's detail (each 2 × 2 block is one colour, the average of its four pixels), with the name band, the LIVE badge and
the corners at full detail. JPEG stays for v15.

- **Every frame of a session has the same form, the first too.** The loop copies a frame over the stored one only when
  the byte sizes match: 448 × 336 × 2 = 301 056 B, a Generic300k slot, against JPEG's 451 584 B in a 720k slot. The
  form is chosen when the session starts (`fw-running` ≥ v16), and a change of fw-running later does not change it.
- **The 4ZL decode gives one contiguous buffer.** This is from the decompile. The decoder (`0x08119AD8`):
  - checks w × h × bpp against the raw size;
  - allocates one holder for it (`0x08111F58`, split byte 0 from the constructor);
  - takes the single data pointer (`0x08119828`, holder vtable `+8`);
  - LZ4-decompresses linearly into it.

  The loop's CopyTo (`+0x2C`) into the stored holder's data pointer works for it as for a JPEG.
- **Size.** Measured on three local photos at 448 × 336:

  | Format | Size |
  |---|---|
  | livez | 79 to 105 kB |
  | JPEG q80 | 35 to 53 kB |
  | full-detail RGB565 4ZL | 175 to 250 kB |

  Half detail is what brings livez to about 40 % of a full-detail 4ZL: each odd row repeats the one above it. A
  decode in JavaScript on the server takes 3.5 to 6 ms; the remote's own LZ4 decode is not measured.
- **The log.** It says `session started (livez: …)` or `(JPEG)`, and each 10-frame stats line names the form.

## 6. Install and test plan

1. Write `v16` to fw-patch, and install by the dock route, as v14 and v15 were. Install mode and recovery are the
   fallbacks (FIRMWARE-V14.md §6).
2. Check that fw-running reads `v16` and the remote reports 0.54.16.
3. Remove `nolive` from ui-options. No restart is needed.
4. Open a camera screen and watch the log:
   - `session started (livez: half detail, 4ZL RGB565)`;
   - the stats lines: fps, B a frame (about 80 to 110 kB expected), and "remote N ms from an answer to its next
     request" (decode, copy, redraw, connect).
5. Look at the screen:
   - the rest of the page should stay still, with only the picture changing;
   - the hint, the name band and the keys should still respond.
6. If it jiggles or misdraws, put `nolive` back (stills, no restart) and report what was seen.

Expected rate: not measured. The JPEG decode is gone, so the per-frame cost is the download of about 100 kB, the LZ4
decode, a 301 kB copy and one button's repaint. If the download is the limit, a few frames a second.

## 7. The wobble on v16 to v18, and the presets (23 Dec)

**What was seen.** On a v18 remote, with the Doorbell's live picture running, the **whole** screen wobbled, not
only the picture. Every text was doubled and shifted sideways (the title, the name band, "Refresh", the camera
buttons, the hint), and there were tear bands across the Refresh button. The owner's photo is the reference.

**What it is not.**

- The firmware hook: P33 to P35 are byte-identical in v16, v17 and v18.
- The server: a session sends one content answer, then about 59 identical 226-byte quiet polls with no reload flag.
  Nothing asks the remote to redraw the screen.

**The hypothesis (medium to low confidence).** The panel's scan-out slips: the LTDC underruns while the remote
decodes each frame and copies it. With the 22 Dec settings, each frame was:

- 45 to 69 kB to fetch and LZ4-decode;
- 301 056 B to copy over the stored picture;
- sent 1.6 to 3 times a second. The log showed 69 kB a frame, 1.59 fps, and 440 ms from an answer to the remote's
  next request.

If the copy and the decode compete with the LTDC for the same SDRAM, the panel reads late. A late read shows as a
sideways shift of whole lines across the screen, which is what the photo shows.

Two older signs point the same way:

- the "Home screen jiggle" of 19 Dec (BACKLOG);
- `DMA_TransferBuffers: Background is smaller than the surface!`, which has been in the guilogger since then.

This is not proven.

**What the server does now (src/live.js, no firmware change).** Four knobs:

| Knob | Values | Effect |
|---|---|---|
| fps | 0 to 10 | The remote's next request is held until 1 / fps after the last answer. 0 = no hold (22 Dec). |
| detail | full, half, quarter | Each 1, 2 × 2 or 4 × 4 block is one colour: fewer bytes to fetch and decode. |
| size | full 448 × 336, medium 384 × 288, small 320 × 240, s288 288 × 216, s256 256 × 192, tiny 224 × 168 | The bytes copied each frame: 301 / 221 / 154 / 124 / 98 / 75 kB. The picture is centred in its place. |
| poke | 0 to 10 s | A new poke id every that many seconds while the picture runs. 0 = none. The remote's frame requests keep the session alive, as polls do. |

The knobs come in four presets (smooth and tiny as changed after the device tests late on 23 Dec, below). The
frame sizes of balanced and sharp are livez, measured on five local photos:

| Preset | Size | Detail | fps at most | Poke | Bytes a frame | Copy a frame |
|---|---|---|---|---|---|---|
| **smooth** (default) | 288 × 216 (s288) | full | 3 | 10 s | not measured | 124 kB |
| balanced | 448 × 336 | quarter | 1 | 6 s | 19 to 29 kB | 301 kB |
| sharp (22 Dec's) | 448 × 336 | half | no limit | 2 s | 61 to 88 kB | 301 kB |
| tiny | 224 × 168 | full | 3 | 10 s | not measured | 75 kB |

Until then smooth was 320 × 240 at quarter detail and 0.5 fps (11 to 16 kB a frame), and tiny 224 × 168 at quarter
detail and 0.5 fps (6 to 9 kB).

The 4ZL format has no 8-bit or grey format that the remote is known to read: the 2-byte formats other than RGB565
are not known (src/fourzl.js). Grey would therefore still be 2 bytes a pixel, so detail is the knob for bytes.

**How to switch them.** Three places (23 Dec: the third, between the other two):

- **The config** (`data/config.yaml`, read at start): `remote.live: { preset, fps, detail, size, poke_s }`. A
  preset can be given alone, or with knobs that override it (see config.example.yaml).
- **The remote's Settings > Camera picture** (or the setup page's Status, Remote settings): Tiny, Smooth, Balanced or
  Sharp, kept in `data/brain/live-preset`. It wins over the config (its preset and knobs) and applies at once.
- **At runtime, with no restart:** an option word in `data/brain/ui-options`. It is read within a second and wins
  over the config.
  - `livesmooth`, `livebalanced`, `livesharp` or `livetiny` takes that preset whole.
  - `livefps=1`, `livedetail=half`, `livesize=full` or `livepoke=0` changes one knob on top of the preset.

A change of size or detail ends the running session and starts a new one with a new address, because the remote's
loop stops at the first frame of another byte size. The screen re-lays its picture at once. A change of fps or
poke applies to the next request.

**The log, per session.** Three kinds of line:

- `session started (...), preset smooth (288x216, full detail, 3 fps at most, poke every 10 s; from default)`;
- every 10 frames: the fps, the bytes a frame with the preset, the remote's time from an answer to its next
  request, and how long we held each request for the rate;
- at the end: `over (why) after N frames in T s; preset ..., B a frame, fps, remote avg / most ms ..., held ...`.

The remote's time does not include our hold, so it can be compared across presets.

**What to try on the device.** Open the Doorbell or a camera for 30 s or more with each preset:

1. **tiny** first. If the wobble is gone or much smaller, the hypothesis holds: the copy and decode size is what
   matters.
2. **smooth**, then **balanced**, to find the biggest picture that stays still.
3. **sharp** to confirm that it brings the wobble back.
4. To tell size from rate apart:
   - `livesharp livefps=0.5`: full size and detail, rarely;
   - `livetiny livefps=0`: small, as fast as the remote asks.
5. `livepoke=0` on its own, to rule the polls in or out.

After each one, note what the screen did, and the end-of-session line from the prod log.

If the wobble stays the same with **tiny** (75 kB copied every 2 s), the hypothesis is wrong. Look at the GUI's
own redraw instead: the layer-1 path, and the full-redraw global being set by something else.

**Later on 23 Dec: the cause and v19.** The smooth preset still jolts, so size is not it. The firmware redraws our
whole interface (it is on the top layer) every frame, and each live frame's decode and copy tips the SDRAM over: an
LTDC FIFO underrun. v19 uploads each underrun and adds a DMA2D gap: FIRMWARE-V19.md.

**The device tests, late on 23 Dec: it is the size after all.** Neither a DMA2D gap nor layer 0 stopped the wobble;
the frame's area does. 224 × 168, 256 × 192 and 288 × 216 at full detail and about 3 fps are steady (tiny is steady
at 8 fps too); 320 × 240 and above wobble. So smooth is now 288 × 216 (s288) at full detail, 3 fps at most, and tiny
224 × 168 at full detail, 3 fps at most (FIRMWARE-V19.md, section 5). 24 Dec: every steady size is a Generic128k
frame and every wobbling one a larger slab class; v20 takes the frame without the copy (FIRMWARE-V20.md), and the
server cuts sizes above 288 × 216 to s288 for builds before v20 (option word `livebig` for a test).

**Firmware options for a later build (design notes only, nothing built).**

- **A chunked copy.** P33 copies the frame in one CopyTo while it holds the ContentManager mutex. It could copy in
  rows of, say, 8 to 16 kB instead, with a yield (`osDelay(0)` / the RTOS yield) between them. That would let the
  LTDC's AHB/AXI reads in between. The mutex would then be taken per chunk, so the Image draw might read a frame
  that is half old and half new: a tear inside the picture only, which is acceptable.
- **A vblank-synced copy.** Wait for the LTDC's line interrupt or the vertical blanking flag (`LTDC_CDSR.VSYNCS`)
  before the copy, so it runs while the panel is not being read. A 301 kB copy takes about 2 to 5 ms, which may not
  fit in one blanking time. Combined with chunks, one chunk would be copied per blank.
- **DMA2D for the copy.** A low-priority DMA2D memory-to-memory transfer instead of the CPU's memcpy. The AXI
  arbitration would then favour the LTDC. Check first what the stock painter already uses DMA2D for, since the
  `DMA_TransferBuffers` message comes from there.
- **The LTDC's FIFO underrun flag (`LTDC_ISR.FUIF`).** Count it in the guilogger stats. That would prove or
  disprove the underrun directly, before anything else is changed.
