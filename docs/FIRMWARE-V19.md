# Remote app firmware v19: the jolt made visible, and a DMA2D gap (2026-12-23)

v19 = v18 with the firmware's own LTDC underrun line **uploaded** and a **DMA2D dead time** the server sets, with its
own version **0.54.19**. Built and verified offline with `tools/fw/build_v19.py` and `tools/fw/verify_v19.py` (28 of
28 checks, emulation included). **Not installed.**

## 1. The jolt: what it is

**What was seen (23 Dec).** On the Doorbell's live screen the whole screen jolts once per picture: every text doubled
and shifted sideways, tear bands across the Refresh button. It stays with the `smooth` preset as it then was (320 × 240,
quarter detail, 0.5 fps, 11.4 kB a frame), so the frame's size and rate seemed not to be the cause (the later device
tests found the size is, section 5).

**Not the server.** During the 21:25:34 session (31 frames in 60.6 s) the remote polled guidata 8 times in 67 s
(`close lag ... guidata n=8`, 250 B average): one poll per four frames, so no variable can change once a frame. The
frame answer itself carries no variable. Nothing in `src/live.js` or the guidata path changes per frame.

**The firmware's own drawing (from the decompile).**

- **Our whole interface is on the top layer.** Every screen's live area is `layer="1"` (480 × 700; the stock brain's
  only layer-1 area is 480 × 250). ShouldDraw (`0x0811A27C`) answers 1 for every widget with `+0x14 == 1` on every
  frame, and the render (`0x081195A0`) first clears the whole top-layer back buffer (FillRect 480 × 800 ARGB4444, 768 kB,
  DMA2D register-to-memory), then redraws every layer-1 widget into it, then flips it at the vsync (`0x08121162`,
  immediate reload). So the camera picture, the cards and the text are blitted by the DMA2D 58 times a second, whether
  anything changed or not. v16's P35 never runs for them (ShouldDraw returns before P34 on layer 1): the live picture
  is simply drawn again on the next frame.
- **The LTDC reads two full-screen layers** (`0x08109CBC`: layer 1 RGB565 and layer 2 ARGB4444, 480 × 800 each,
  24 MHz pixel clock, 58.7 Hz): about 96 MB/s from the same SDRAM, without pause during the active lines.
- **The DMA2D never yields**: no code writes `DMA2D_AMTCR` (`0x4002B04C`, the dead-time register).
- **A live frame adds a burst**: the 4ZL decode into a new holder, then P33's CPU copy of 154 to 301 kB over the stored
  picture, plus the network buffers.

**The cause (high confidence on the mechanism, to be confirmed by v19's log).** An LTDC FIFO underrun: when the
SDRAM cannot keep both layers fed, the LTDC loses its place in the line, and the rest of the frame is shifted sideways.
That is the photo: copies of each text at different offsets (several frames, each shifted differently, during the
exposure), the shift larger further down, the status bar on the bottom layer hardly touched, and the stair-step edges
at the left of the Refresh button where the shift changed mid-frame. The steady top-layer redraw keeps the bus close to
its limit; each frame's decode and copy tips it over. The Home screen jiggle of 19 Dec (BACKLOG) is the same thing with
another burst (a picture or a guidata change).

**Why the log never showed it.** The firmware already notices underruns: the LTDC error interrupt (vector 0x5A,
IRQ 89; ISR `0x08108CA0`, IER = 6) stores LTDC_ISR, and `LTDC_checkForError` (`0x08108EE8`, once per render loop) logs
"LTDC FIFO Underrun Interrupt", but at INF (level 3). INF lines reach the server only as context inside an error
upload; the five error uploads of 22 and 23 Dec were not taken during a live session.

**Ruled out.** A late layer flip (the top-layer address written with an immediate reload after the vsync wait) would
need a preemption inside a window of a few instructions; it cannot happen on every frame. Server variables (above).

## 2. What v19 does

| Site | Address (file offset) | Bytes | What |
|---|---|---|---|
| P43 | `0x08108F18` (`0x28F18`) | 8 | checkForError's underrun line: `(3, "INF", 0x22)` → `(6, "ERR", 0x23)`, the level of DrawIco's errors, which the remote uploads to `/guilogger/tr2/error` |
| P40 | `0x080F9154` (`0x19154`) | 4 | v18's `bl READS` → `bl GAP` |
| P44 | `0x081CA3C8` (`0xEA3C8`) | 84 | GAP (58 B), its literals and the string `dma2dGap`, after v18's P42 in the ROMFS region's padding |
| P21 | `0x081653D4` (`0x853D4`) | 8 | `"0.54.19"` |

**GAP** runs in UpdateFromGuiXml, each time the remote takes a gui_xml:

1. v18's READS (dockLcdOff, dockMin, dockMax), unchanged;
2. appConfig `dma2dGap` → config key 0x23 (the stock attribute reader `0x080F86A4`);
3. v18's FIND and ATOI: 1 to 3 digits, else -1;
4. absent, empty or not a number: nothing (AMTCR stays as it is);
5. the DMA2D clock off (RCC AHB1ENR bit 23): nothing;
6. otherwise `DMA2D_AMTCR = n ? (min(n, 255) << 8) | 1 : 0`: a dead time of n AHB cycles between the DMA2D's accesses,
   or none (stock).

The register keeps its value across sleep (the clock is gated, not reset) and is set again with every gui_xml.

- v19: crc **0xb99912b9**, sha256 in `data/firmware/v19/build.json` / `verify.json`; 83 bytes differ from v18.
- Pins: `CODE_PATCHES.v19`, `ROM_CODE.v19 = [P39, P42, P44]` in src/fwpatch.js; `FW_BUILDS.v19`, `FW_VERSIONS.v19`.

## 3. The server

- `remote.live.dma2d_gap` (0..255, default 0) in the config; the option word **`dmagap=<n>`** in
  `data/brain/ui-options` wins (no restart). src/live.js `dmaGap()` / `gapAttrs()`.
- brain.js puts `dma2dGap="<n>"` in appConfig for v19 and later (always, so 0 turns it off again), and asks the remote
  to reload (reload-now) when the value changes.
- Each upload with "LTDC FIFO Underrun Interrupt" logs `remote: N LTDC FIFO underruns in this upload`.

## 4. Verification (`verify_v19.py`)

1. Against v18: header, length, ROMFS, everything after the stock ROMFS end; differences only in the four sites; v18's
   bytes put back give v18.
2. The sites: checkForError's layout and literals; the new underrun line; the logger's levels; the LTDC error ISR, its
   vector and IER; no stock literal of AMTCR; the DMA2D clock bit; GAP reached only from P40; READS only from GAP.
3. Emulation: UpdateFromGuiXml reads v18's keys, then `dma2dGap` → 0x23, then the stock ones; GAP with the value
   absent, empty, letters, a trailing space, a sign, four digits, the clock off (AMTCR untouched), 0 (0), 1, 8, 16
   (`n << 8 | 1`), 255, 256, 999 (`0xFF01`); r4..r11 and sp kept, no write but its stack and AMTCR.
4. `"0.54.19"`; the pins; stock + pins = v19 up to the ROMFS.
5. Recovery and bootloader unchanged.

**Not verified:** anything on the device: that an underrun is what the photo shows, and which gap removes it without
slowing the screen too much (the top layer's redraw takes longer with a gap; above some value the render loop drops
from 58 to 29 frames a second: slides and focus moves get coarser).

## 5. Install and test plan

1. Write `v19` to fw-patch; install by the dock route, as v14 to v18. fw-running reads `v19`, the remote 0.54.19.
2. **Proof first, no gap** (`dmagap=0`, the default): open the Doorbell for a minute. The prod log should show
   `remote: N LTDC FIFO underruns in this upload` within a few minutes (the error upload is batched). Underruns
   reported = the cause confirmed. None while it still jolts = the hypothesis is wrong (then look at the flip in
   `0x08121162` and the top layer).
3. **The fix:** `dmagap=8` in ui-options (the remote reloads by itself). Open the Doorbell for a minute: no jolt, no
   underrun lines? Then try `dmagap=4` (faster drawing) and `dmagap=16` (if it still jolts). Check that a slide between
   screens and a focus move still feel quick. Put the value that works in `remote.live.dma2d_gap`.
4. Back to v18 is the usual dock install; `dmagap=0` alone restores stock DMA2D timing on v19.

**Results on the device (23 Dec):** `dmagap=8` and `dmagap=64` did not stop the wobble, nor did `live0` (the areas on
layer 0); the wobble follows the frame's size: 288 × 216 and below are steady, 320 × 240 and above wobble, and tiny
at 8 fps is steady, so smooth is now 288 × 216 at full detail and 3 fps (tiny 224 × 168, full, 3 fps); the remote
stops asking for frames 2 min after the last key, by design.

## 6. Later, if the gap is not enough or costs too much

- **Lighter steady load (server only):** the top layer is cleared and redrawn every frame because our areas are
  `layer="1"`. A live area on layer 0 is drawn only when it changes (and v16's P35 then repaints the live button
  alone), at the cost of a full redraw for each `screenContent` change. Worth a trial behind an option word.
- **A slower pixel clock** (PLLSAI, `0x08111348`): 20 MHz instead of 24 lowers the LTDC's demand by a sixth (49 Hz).
- **A paced P33 copy** (chunks with a 1 ms sleep between them) for the live frame's own burst.

**24 Dec:** the wobble's step is the remote's slab class step (every steady size a Generic128k frame), and P33's copy
is a CPU memcpy of the whole frame: v20 swaps the frame in instead (docs/FIRMWARE-V20.md).

## 7. The Heating dial: one picture per step, no full redraw (built in v20 as varLocal, off by default: FIRMWARE-V20.md)

**Today:** any guidata variable that changes sets the scope's changed byte (`Scope::Set` `0x0811A8E4`); the render
(`0x081195A0`, at `0x081195B8..0x081195D8` and `0x08119708`) sees `Scope::HasChanged` (`0x0811A454`) and sets the
full-redraw global `0x20002280`. On layer 0 that repaints every widget and copies all 800 rows to the displayed buffer
(the DMA2D burst above: the "flicker" on each step).

**What the full redraw is for:** only layer-0 widgets. Every layer-1 widget is drawn again on every frame anyway
(section 1), and reads its `[[variable]]` then. So for a widget on layer 1, a variable change needs no redraw at all.

**v20 design (P45, one site):** at `0x08119708` (the HasChanged branch), when appConfig `varLocal="1"` (config key
0x24, read in GAP's way), clear the scope's changed byte (`0x0811A49C`, as the stock path does) **without** setting
`0x20002280`. With `varLocal="0"` or absent: stock. Nothing else changes; it is not specific to pictures, so an
ordinary image button (`image="[[k...]]"`), a text or a progress bar bound to a variable all work, as long as they sit
in a `layer="1"` area. A variable-bound element on layer 0 (the header title `[[kct]]`, if it is drawn in the 70 px
header rather than in the `h` live area) would then not refresh until the next full redraw: the server sends
`varLocal="1"` only when every variable-bound element of the gui_xml is inside a layer-1 area (checked when gui_xml is
built; the header's variable titles move into the `h` area, which already exists as `hdT`).

**How the Heating dial uses it:** one `image="[[kh.dial.<zone>]]"` button in the card (layer 1). On each - / + tick the
server answers with that one variable set to the dial for the new target (`aheadPics` has already sent the dials one
step either way, so the remote has the picture). The remote draws the new dial on its next frame: no full redraw, no
800-row copy, no layout change, so `numPic` and the frozen ring (KNOWLEDGE section 15) are no longer needed and the
ring and dot move with every step. Without v20 (or with `varLocal="0"`), today's numPic path stays.

**Risk to check on the device:** a variable change on screen with `varLocal="1"` must show within one frame; anything
that relied on the full redraw to clean up after a see-through widget on layer 0 (v4's P12) is unaffected (P12 still
asks for its own full redraw).
