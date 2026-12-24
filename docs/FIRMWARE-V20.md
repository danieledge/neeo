# Remote app firmware v20: the live frame swapped in, not copied; varLocal (2026-12-24)

v20 = v19 with a second way for the live picture's loop to take a frame, **without the copy**, and an opt-in
**varLocal** switch (a changed guidata variable without the full redraw), with its own version **0.54.20**. Built and
verified offline with `tools/fw/build_v20.py` and `tools/fw/verify_v20.py` (42 of 42 checks, emulation included).
**Not installed** and not offered: `data/brain/fw-patch` does not name it.

- image: `data/firmware/v20/neeo_release.bin`, 1 065 468 bytes, crc **0x056207bb**, sha256
  `bc49b64a4f62f05844a1c5a14ba5433c651b3b0cbf79569bb0c6d0fe03af3742` (`build.json`, `verify.json` beside it)
- base: v19 (crc 0xb99912b9), 5 sites, 327 bytes changed; 302 B of code (336 B with literals and string) in the ROMFS
  padding after v19's P44, 7 442 B of the padding left.

## 1. The evidence (23 Dec, on v19)

- The whole screen wobbles **only while live frames arrive**: both layers shift, the Wi-Fi icon on the bottom layer
  too. v19 uploaded an `LTDC FIFO Underrun` line about once per error upload (the logger batches; the count is a floor).
- It follows the **frame's area**, not its rate: 224 × 168 (even at 8 fps), 256 × 192 and 288 × 216 (about 3 fps) are
  steady; 320 × 240 (even at 0.5 fps) and 448 × 336 wobble.
- v19's DMA2D gap (`dmagap=8`, `64`) did not help; nor did `live0` (the camera areas on layer 0, drawn only when they
  change). So neither the top layer's every-frame redraw nor the DMA2D's bus share is the trigger.
- Album covers (300 × 300, decoded once into a picture slot) never wobble. What is per frame only on the live loop is
  v16's P33: download, decode, then **copy** the frame over the stored picture.

## 2. What P33's copy is (read from the code)

| Question | Answer | Where |
|---|---|---|
| CPU memcpy, DMA2D or in place? | **CPU memcpy.** CopyTo is vtable +0x2C; every slot class's (Generic16 .. Generic1200k) is `b.w 0x081170D4`, which walks the holder chain (+0x10 size, +0x24 next, +8 data) and calls newlib `memcpy` `0x0813B5D0` once per slot: 16 bytes a turn with ldr/str, no peripheral literal | `0x081170D4`, `0x0813B5D0` |
| Where does it write? | From the decoded frame's slot to the stored picture's slot (ImageContent +4), both in SDRAM (one heap over `0xC0000000`) | P33 `0x0815B41C` |
| Interrupts, scheduler? | Both stay on: no `cpsid`, `msr`, `svc` in memcpy or CopyTo | verify_v20 section 2 |
| Mutex? | The ContentManager mutex `0x200022F0` (eCos) is held round the find, the copy and the mark; the 4ZL decode holds its own (`0x20002258`) and writes the frame once into a new slot | P33, `0x08119AD8` |
| Bus priority? | None set by the firmware; the CPU, the DMA2D and the two LTDC layers share the 32-bit FMC to the SDRAM by the bus matrix's round robin | |

**Why about 154 kB breaks it and 124 kB does not: the slab classes.** The decode asks the slot factory
(`0x080FF4E0`, via `0x08111F58`) for w × h × 2 + 0x13 bytes. Emulated on the class table the slab set-up builds:

| Size | Bytes | Slab class | On the device |
|---|---|---|---|
| 224 × 168 | 75 283 | Generic128k (stride 0x21F08) | steady (8 fps too) |
| 256 × 192 | 98 323 | Generic128k | steady |
| 288 × 216 | 124 435 | Generic128k | steady |
| 304 × 228 (s304) | 138 643 | Generic128k | not tried |
| 312 × 232 (s312) | 144 787 | Generic300k (stride 0x493F0) | not tried |
| 320 × 240 | 153 619 | Generic300k | wobbles (0.5 fps too) |
| 448 × 336 | 301 075 | Generic700k (stride 0xAFC90) | wobbles |

Every steady size is a Generic128k frame, every wobbling one a larger class: the measured step is exactly the class
step. The pools are malloc'd one after another, so a larger class is **another place in the SDRAM**. Two readings fit,
and they cannot be told apart offline:

- (a) **where** the frame sits: the larger pools may share an SDRAM internal bank (and rows) with the two framebuffers,
  so the copy's reads and writes cause row misses that starve the LTDC's FIFO (ST's AN4861 advice is to keep the
  framebuffers in a bank of their own);
- (b) **how long** the copy is: 124 kB is about 3 to 4.5 ms of memcpy, 154 kB about 4 to 5.5 ms, near the eCos 5 ms
  slice and a LTDC line budget the panel cannot ride out.

Either way the copy (a read and a write of the whole frame, in one burst, every frame) is what grows with the area.
s304 and s312 (both added to the server) tell (a) from (b): about the same length, the two sides of the class step.

## 3. What v20 does

**The swap.** The stored picture's ImageContent and the new frame's ImageContent each hold a slot pointer at +4. The
code shows that a slot belongs to whichever ImageContent holds the pointer: the decode stores the factory's slot at +4
(`0x08111F58`), the free calls that slot's vtable +4 and clears +4 (`0x08111F76`), and the Image draw (`0x08124FC8`)
reads +4 and calls GetDataPtr on **every draw** (`0x0812510E`, `0x0812515A`), keeping no data pointer between frames.
So under the ContentManager mutex v20 exchanges the two pointers: the stored picture shows the new pixels, and the new
ImageContent, freed as before, takes the old slot with it. No memcpy at all; the decode still writes the frame once.
Both slots are the same byte size (the loop already stops on a size change), so the same class: no pool's count moves.

**Opt-in by address.** v16's loop recognises an address ending in `live`; v20's also takes `swap`. `.live` does
exactly what v16..v19 do (emulated call for call against v19). `.swap` swaps, unless either holder is split (chained
over several slots, ImageContent +8 non-zero): then it copies, as before.

**varLocal** (FIRMWARE-V19.md section 7, built as designed): appConfig `varLocal` (config key 0x24) read with v19's
`dma2dGap`; at the render's HasChanged branch, `varLocal` = 1 clears the scope's changed flag without the full-redraw
global `0x20002280`. Absent, `0`, anything else: stock.

| Patch | Address | File offset | Stock | v19 | v20 |
|---|---|---|---|---|---|
| P32 | `0x080EE150` | `0x0E150` | `bl 0x80e9138` (done) | `bl 0x815b41c` (P33) | `bl 0x81ca41c` (LIVE) |
| P40 | `0x080F9154` | `0x19154` | `bl 0x80f86a4` | `bl 0x81ca3c8` (GAP) | `bl 0x81ca51a` (RD20) |
| P45 | `0x08119710` | `0x39710` | `bne.w 0x81195c6` | stock | `bne.w 0x81ca52e` (VARLOC) |
| P21 | `0x081653D4` | `0x853D4` | `"0.53.8"` | `"0.54.19"` | `"0.54.20"` |
| P46 | `0x081CA41C` | `0xEA41C` | ROMFS padding (zero) | zero | LIVE, RD20, VARLOC, literals, `"varLocal"` (336 B) |

- **LIVE** `0x081CA41C..0x081CA51A`: v16's loop, plus the mode in `[sp+12]` (0 copy, 1 swap) from the address's last
  four bytes, and at the copy: `cbz mode, COPY; ldrb split new; ldrb split stored; orrs; bne COPY; swap +4; b MARK`.
- **RD20** `0x081CA51A`: v19's GAP, then the attribute read for key 0x24 (`0x080F86A4`), back to the guiLoc read.
- **VARLOC** `0x081CA52E`: v18's FIND and ATOI for key 0x24; 1: `0x0811A49C(scope)` and on at `0x081195D8`; else
  `b.w 0x081195C6` (the stock full redraw).
- v16's P33 stays in place, reached by nothing; P35 (the live button drawn alone) is reached from P34 as before.

## 4. The server

- **The address:** a session on fw-running v20 or later ends in `.swap` (`src/live.js` `liveMode`); the option word
  `livecopy` keeps `.live` (an A/B on v20). `LIVE_RE` takes both. A change of mode starts a new session.
- **The size:** on v15..v19 (or v20 with `livecopy`) a size above 288 × 216 is cut to s288; `livePrefs()` names the
  size asked for in `capped`, the log says `(full cut to s288: firmware v20 for more)`, and Settings' hint says
  "Shown at 288 x 216: larger needs firmware v20". The option word `livebig` lets it through (a test on v19). The
  default stays smooth = s288 on every build; on v20 balanced and sharp are 448 × 336 again.
- **New sizes** `s304` (304 × 228) and `s312` (312 × 232), for `livesize=` (the test in section 6).
- **varLocal:** sent in appConfig to v20 and later always (`"0"` or `"1"`, next to `dma2dGap`, `gapAttrs`), `"1"` only
  with the option word `varlocal` and never with `live0`. A change makes the remote reload (brain.js' 5 s watch).
- The session and end log lines name the mode (`swapped in, no copy: firmware v20` / `copied over the stored picture`).

## 5. Verification (`verify_v20.py`, 42 of 42)

1. **Against v19:** v19 is the built and verified one; sha and crc = build.json; header, length; the ROMFS and
   everything after the stock ROMFS end are v19's; v17's P39, v18's P42, v19's P44, v16's P33 and P35 and the slab
   set-up byte for byte; all 327 differing bytes inside the five sites; v19's bytes put back give v19.
2. **Static:** every site's stock, v19 and new bytes and the whole new code (capstone); the cause's reads (every
   CopyTo thunk, CopyTo's single memcpy call, memcpy with no mask, call, supervisor call or literal); the slab classes
   by the real GenericSlotFactory, emulated (the table in section 2); the decode's holder and its free; the Image draw
   taking +4 and GetDataPtr on every draw; the stock full-redraw path; the new code reached only from P32, P40, P45;
   P33 reached by nothing; P35 only from P34 and v16's dead unwind calls; GAP called from RD20.
3. **Emulation (unicorn):** UpdateFromGuiXml's reads (v19's, then varLocal -> 0x24, then the stock ones) and v19's
   eight AMTCR cases through RD20; the render's branch in 16 cases (a variable changed or not × varLocal absent, `0`,
   `1`, `2`, ``, `x`, `01`, `1000`): stock (v19, step by step) in all but the two with a change and varLocal 1, which
   clear the scope once and write neither `0x20002280` nor +0x9C8; the loop: seven normal addresses (done once,
   nothing written), `.live` × 6 frames call for call as v19, `.swap` × 6 frames (no CopyTo, no data pointer, the
   exchange and then the mark inside the lock, the stored picture showing the last frame, every slot freed exactly
   once and the last one kept), `.swap` with a split holder (the copy), and the four stops in both modes; r4..r11 and
   sp kept everywhere.
4. "0.54.20"; `src/fwpatch.js` `CODE_PATCHES.v20`, `ROM_CODE.v20` (P39 + P42 + P44 + P46), `FW_BUILDS.v20`,
   `FW_VERSIONS.v20`; stock + the pins = v20 to the ROMFS.
5. Stock recovery and bootloader unchanged; the folder holds only the image and its json.

`npm test`: 381 of 381 (the v20 pins and gate, the cut, the swap address, varLocal).

## 6. Test plan on the device

**Before installing anything (v19, server only, 5 minutes): which reading is it?** `livesize=s304` in ui-options,
open the Doorbell a minute; then `livesize=s312` (both need `livebig` on v19: `livebig livesize=s304`). s304 steady
and s312 wobbling = the pool's place (a); both steady or both wobbling = the copy's length (b) (then 312 is under the
limit, or 304 over it). v20 removes the copy in both cases; the answer says how much it should help.

**On v20:**

1. Write `v20` to fw-patch; install by the dock route, as v14 to v19 (it asks first on Status). fw-running reads
   `v20`, the remote 0.54.20. Nothing else changes: the default is still smooth (s288), now swapped
   (the log: `swapped in, no copy: firmware v20`). Open the Doorbell: steady, as on v19.
2. `livesize=small` (320 × 240): steady? Then `livesharp` (448 × 336, half detail) and `livesize=full livedetail=full`:
   steady? Watch the Wi-Fi icon and the header text, and the prod log for `LTDC FIFO underruns`.
3. A/B: add `livecopy` at full size: the wobble should come back (the copy, as v19). Take it away again.
4. If 448 × 336 is steady swapped: put the preset that looks best in `remote.live.preset` (balanced or sharp).
   If it still wobbles swapped, the decode's own write (or the pool's place) is the trigger: keep s288 (section 8).
5. **varLocal:** `varlocal` in ui-options (the remote reloads). Heating: hold + and -: the number should count with no
   flicker of the ring. Check that the screen headers' values (volume, fps, `[[k...]]` text on layer 0) still update
   on a screen change; they may lag until then. Take `varlocal` away if anything looks stale.

## 7. Rollback

- `livecopy` in ui-options: v20 copies as v19 did (and the size is cut to s288 again). `varlocal` removed: stock.
- Back to v19: name `v19` in fw-patch; the dock install takes it as any build (v19's image and verify.json are kept).
- From a remote that will not start: the boot install (hold POWER 15 s, then POWER and MUTE together, then OK) with
  `v19` or `stock` in fw-patch. Recovery mode factory-resets the remote (re-pair via the brain).

## 8. Risks and what is left

- **The decode may be the trigger too.** The swap removes a read and a write of the frame; the 4ZL decode still writes
  it once into a Generic300k / 700k slot. If (a) is right and the decode's write alone is enough, the big sizes still
  wobble. Then: keep s288, or a **server-only fallback** (not built): three strips of 448 × 112 (100 kB, Generic128k)
  in three live buttons, each its own address and loop.
- **A frame's blit and the free.** After the swap the old slot is freed while the render may be blitting from it; the
  pool does not clear memory and the next decode into it comes a download later, so at worst one frame shows torn,
  never a fault. The copy had the same race (it wrote into the buffer being shown).
- **varLocal and layer 0:** a variable-bound element on layer 0 (the header's `[[k...]]`) shows a new value only at
  the next full redraw. Hence off by default, never with `live0`.
- **The config read at run time** (VARLOC, every changed frame) reads the config vector from the drawing thread while
  the network thread may rebuild it on a gui_xml, as v18's BRIGHT already does; not seen to fail.
- No change to the installer, the recovery or the bootloader; all v19 behaviour stays as long as the server sends
  `.live` and `varLocal="0"`.
