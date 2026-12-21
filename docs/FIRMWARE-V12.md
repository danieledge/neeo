# Remote app firmware v12: quicker pictures, no RSSI redraws, a drawing thread that sleeps (2026-12-21)

v12 = v11 plus five patches and its own version string **`"0.54.12"`**:
- **P24:** the picture threads sleep 1 ms instead of 300 before they wait for work, so a wake-up is much less likely
  to be lost.
- **P25:** a slide (scroll) step pauses the picture queue for 50 ms instead of 300.
- **P26:** the firmware no longer sets `tr2.wifi_rssi` every StateManager tick.
- **P27 + P28:** the drawing thread no longer busy-polls for the vsync for the whole frame. It sleeps in 1 ms ticks
  until about 2 ms before the vsync, then polls as before. The new code is in the dead soft-float block after v8's cave.

Built and verified offline (`tools/fw/build_v12.py`; `verify_v12.py` passes 50 of 50). **Not offered, not installed,
not tried on the remote.** `data/brain/fw-patch` is unchanged. The owner decides whether v12 is offered.

| | v12 |
|---|---|
| Image | `data/firmware/v12/neeo_release.bin` (git-ignored; NAS only, never GitHub) |
| crc (manifest `<crc>`, POSIX cksum) | **`0xd5a8a113`** |
| sha256 | `9c7f40163d44e084825e850d003b92cc6a1c61424fc35fbb3e2dba1ac7562608` |
| Base | v11 (`0x88d44fdd`) |
| Differs from base | 75 bytes at 6 sites (§1), plus the 4-byte header cksum. The ROMFS and everything after the code are v11's |
| Size, header version bytes | **1 065 468 bytes, the same as v11** (the new code fills a dead region; no ROMFS growth); 0.53.8, unchanged |
| App version (compiled string) | `0.54.12`, in v10's 8-byte slot at `0x081653D4` |
| Pins (`src/fwpatch.js`) | `CODE_PATCHES.v12` = v11's pins with the P21 site replaced, plus 5 new sites: 33 pins. `FW_VERSIONS.v12 = '0.54.12'`, `FW_BUILDS.v12 = 'v12'` |
| Tests | `npm test`: 172 of 172. New: the v12 gate test, a refusal test (a cave byte, the hook undone, a byte next to a site), the switch word `v12`, and going back from 0.54.12 to v11 (fwauto) |

Labels: **Verified** means read in the disassembly, and for P28 also run in an emulator. **Inferred** means it follows
from the code but has not been seen on the remote. Addresses use the convention of FIRMWARE-V3.md: file offset =
address − `0x080E0000`.

Not in v12: the bootloader, recovery, Wi-Fi settings, fonts and the ROMFS. The image download that ran out of memory
for v11 is not changed (§7).

---

## 1. The patches

| Id | Address (file offset) | v11 bytes → v12 bytes | Instruction | What it does | Evidence |
|---|---|---|---|---|---|
| **P26** | `0x080EB4C4` (`0x0B4C4`) | `34f0ccf8` → `aff30080` | `bl 0x0811F660` → `nop.w` | No `SetVariable("tr2.wifi_rssi", rssi)` each StateManager tick | Verified |
| **P24** | `0x080EDF9E` (`0x0DF9E`) | `4ff49670` → `4ff00100` | `mov.w r0,#0x12c` → `#1` | Picture threads: `cyg_thread_delay(1)` (was 300) before they lock the queue and wait | Verified (code); the effect is Inferred |
| **P27** | `0x08108ECC` (`0x28ECC`) | `10b5054c` → `52f07eba` | `push {r4,lr}; ldr r4,[pc,#0x14]` → `b.w 0x0815B3CC` | The vsync wait goes to P28 | Verified |
| **P25** | `0x08116FE6` (`0x36FE6`) | `4ff49670` → `4ff03200` | `mov.w r0,#0x12c` → `#0x32` | Slide step: `SetPause(50)` on the picture queue (was 300) | Verified (code); the effect is Inferred |
| **P28** | `0x0815B3CC` (`0x7B3CC`), 60 bytes | dead `__aeabi_fadd` body → the code in §5 | | Sleep until 2 ms before the vsync, then poll as stock | Verified, emulated |
| **P21** | `0x081653D4` (`0x853D4`) | `"0.54.11\0"` → `"0.54.12\0"` | version string | What the remote compares with a manifest `<v>` and guidata `tr2version`, and sends as `appversion` | Verified (v10 field test) |

`python3 tools/fw/build_v12.py --show` prints this table and the cave listing from the build's own list. It checks the
stock and v11 bytes at every site.

## 2. P24: the lost picture wake-up (Verified code; effect Inferred)

**The loop.** Each picture thread (`CCollector_0`..`_2`, MainLoop `0x080EDEB8`, priority 4) waits for work like this
(`0x080EDF96..0x080EE07C`):
1. If the app is not connected, there is no link, or the queue is empty or paused: `cyg_thread_delay(300)` (`0x080EDF9E`).
2. Lock the queue mutex (`0x08146C98`), log "CC Wait State …".
3. Set its own "waiting" flag (`strb r2,[r4,#8]`, `0x080EDFE8`).
4. Wait on the queue's condition variable (`0x08146D14`, `0x080EDFFE`).
5. Clear the flag, unlock, check again, and go back to step 1.

**Why a wake-up is lost.**
- Push (`0x080E9BCC`) signals a picture thread only while its waiting flag is set (`0x080E9DD8`: `ldrb r3,[r3,#8]`, then
  `beq` skips the `cond_signal` at `0x080E9DE8`). During the 300 ms sleep the flag is 0.
- The pause timer's end (`SetPause(0)`, `0x080E8B90`, from the timer handler `0x080E8CF0`) signals the condition
  whether or not anyone waits. An eCos condition signal with no waiter does nothing.
- The thread then locks and waits **without looking at the queue again**. It stays asleep until the next push.

**What v12 changes:** the sleep becomes 1 tick. `cyg_thread_delay(n)` sets the alarm at counter + n
(`0x0813BF30`), and the tick is 1 ms (§5.2). So the thread sleeps for at most 1 ms (0 to 1 ms), not 300. The window
for a lost wake-up shrinks from 300 ms to under 1 ms. It does not close: that would need a re-check of the queue under
the lock, which is a larger patch.

**It cannot spin (Verified).** Every pass of the loop blocks in the condition wait (step 4); both back edges
(`0x080EE074`, `0x080EE07C`) go to `0x080EDF96`. So the loop runs once per signal, not once per millisecond. The
signals are all event driven:
- a push;
- `SetPause(0)`: the end of a pause, or after each command sent over Wi-Fi (SendCommand `0x080F053C` pauses with 300, then ends the pause);
- `WaitForImagePreload` at start-up, every 200 ms for at most 30 s;
- the link-state callback `0x080E8866`.

Each extra pass costs one "CC Wait State" log line, as before.

**Risk:** low. Watch: pictures that used to appear only after the next key or poll now appear by themselves.

## 3. P25: the picture pause after each slide step (Verified code; effect Inferred)

The slide animation (`0x08116F80`, styles 1/−1/2/−2/−3, its duration from gui_xml `scrollingDuration`, default
350 ms) calls GUILib callback `+0x38` with 300 before each step.

What the callback is:
- BootStageRendering fills the callback table. `verify_v12` runs that code in an emulator: `+0x38` = `0x080E8D39`.
- `0x080E8D38` is `SetPause(*0x2000150C, ms)`, a tail call to `0x080E8B90` on the ContentCollectorQueue.
- So it is **not a sleep**. It pauses picture loading for 300 ms, and the timer is re-armed at every step.

The animation loop itself does not wait. Each step draws, and the drawing thread waits for the vsync (§5).

**v12:** the pause is 50 ms. Pictures resume 50 ms after the last slide step instead of 300 ms.
- **Risk:** if one step took longer than 50 ms, the pause could end in the middle of a slide. Picture downloads would
  then start during it, and so would the "Setting Timer to non zero" log line (once per pause start).
- A step is one frame, about 17 ms (§5). So this needs two missed frames in a row. Low.
- **Watch:** smooth slides. After a slide, the pictures of the new page come about 0.25 s sooner.

## 4. P26: no tr2.wifi_rssi every tick (Verified)

`0x080EB454` (every StateManager tick, 200 ms in v11) sets four GUI variables:
- `tr2.6lowpan_rssi_state`;
- `tr2.wifi_icon_hidden`;
- `tr2.wifi_rssi` (the dBm value);
- `tr2.wifi_rssi_state` (0/1/2, which drives the Wi-Fi icon).

Any change of `tr2.wifi_rssi` forces a redraw, and the value moves by a dB or two all the time.

- **The nop:** only the `bl` to `SetVariable` (`0x0811F660`) goes.
  - The string is still built and freed.
  - The next instructions are `mov r0,sp; str r4,[sp]; bl 0x081516A8` (the string destructor, which reads only
    `r0`). So no register the call would have set is read.
- **Nothing else uses it:**
  - The string `"tr2.wifi_rssi"` (`0x08165614`) has one pointer word (`0x080EB54C`), loaded once, for this call.
  - No ROMFS file names `wifi_rssi` (gzip files unpacked).
- **What still works:** the RSSI is still read (`0x0810BAC0`, cached for 5 s), and `tr2.wifi_rssi_state` and
  `tr2.wifi_icon_hidden` are still set. So the Wi-Fi icon works as before.
- **What changes:** the variable is never created. The About screen's **"Wi-Fi signal (dBm)"** row
  (`src/ui.js`, `[[tr2.wifi_rssi]]`) goes blank. The server should drop that row for v12.

**Risk:** very low. **Watch:** the Wi-Fi icon still changes with the signal; the screen no longer redraws when nothing
on it changed.

## 5. P27 + P28: the drawing thread sleeps until 2 ms before the vsync (Verified, emulated)

### 5.1 The stock wait

The RenderingThread is created at `0x080F227E` with priority 5. CCollector is 4, and the scheduler maps p to eCos
31 − p (`0x08146E98`). So the drawing thread is the higher priority of the two.

It waits for the vsync with GUILib callback `+0x1c` = `0x08108ECC`. The only reference is the table word
`0x080F22C8`. It is called before each frame's layer-address reload (`0x08121162`, `0x081224B8`):
```
08108ecc: push {r4, lr}
          ldr  r4, =0x40016848      ; LTDC CDSR
          ldr  r3, [r4]; lsls r2, r3, #29; bmi done     ; VSYNCS (bit 2) set: return
    loop: bl   0x08146d80           ; sched_yield (0x0813C4CC): hands over to an EQUAL priority only
          ldr  r3, [r4]; lsls r3, r3, #29; bpl loop
    done: pop  {r4, pc}
```
No other thread has priority 5, so the yield returns at once. The thread spins for the rest of each frame, and the
picture threads (4) and everything below get no CPU until the vsync.

### 5.2 The numbers, from the code (Verified)

| What | Where | Value |
|---|---|---|
| LTDC timing | `0x08108D7C`: SSCR masked to 0; BPCR `\|0x140000\|3`; AWCR `0x01F40323`; TWCR `\|0x1F80000\|0x328` | VSYNC 1 line, back porch 3, 800 active lines, front porch 5: **809 lines** (TOTALH 808). **505 clocks a line** (TOTALW 504; 480 active) |
| Pixel clock | `0x08111348`: PLLSAI N 240, R 5, DIVR /2; PLLM 16 of a 16 MHz HSE (PLLCFGR `0x07405410`) or HSI (`0x07005410`, "Using HSI Clock"): 1 MHz VCO input; SYSCLK 168 MHz | **24 MHz** either way |
| Line time | 505 / 24 MHz | **21.04 µs** |
| Frame period | 809 × 505 / 24 MHz | **17.02 ms (58.7 Hz)** |
| VSYNCS high | SSCR VSH = 0; the polarity bits make VSYNC active high | one line, 21 µs a frame |
| Kernel tick | SysTick LOAD = HCLK / 1000 − 1 (`0x081535A8`: `umull` by `0x10624DD3`, `>>38`, −1) | **1 ms**; `cyg_thread_delay(1)` wakes at the next tick, 0 to 1 ms later |

### 5.3 The new wait (P28, `0x0815B3CC`)
```
0815b3cc: push  {r4, r5, r6, lr}
          ldr   r4, =0x40016800         ; LTDC
          ldr   r3, [r4, #0x48]         ; CDSR
          lsls  r3, r3, #29
          bmi   DONE                    ; in vsync now: return at once, as stock
SLEEP     ldr   r5, [r4, #0x14]         ; TWCR
          ubfx  r5, r5, #0, #11         ; TOTALH (808)
          ldr   r6, [r4, #0x44]         ; CPSR
          uxth  r6, r6                  ; CYPOS, the current line
          adds  r6, #95
          cmp   r6, r5
          bhs   POLL                    ; 95 lines (2.0 ms) or less left in the frame, or CYPOS past TOTALH
          movs  r0, #1
          movs  r1, #0
          bl    0x0813b774              ; cyg_thread_delay(1)
          ldr   r3, [r4, #0x48]
          lsls  r3, r3, #29
          bpl   SLEEP                   ; not in vsync: look at the line again
DONE      pop   {r4, r5, r6, pc}
POLL      ldr   r3, [r4, #0x48]         ; the stock loop: check, sched_yield, check again
          lsls  r3, r3, #29
          bmi   DONE
          bl    0x08146d80
          b     POLL
          nop
          .word 0x40016800
```
P27 puts `b.w 0x0815B3CC` over the first two instructions of `0x08108ECC`. The rest of the stock function is dead.

**The line math.**
- The thread sleeps only while TOTALH − CYPOS ≥ 96. That is, at least 97 lines, 2.04 ms, before the next vsync
  line; at least 2.02 ms counting the part of the current line already gone.
- A sleep ends within 1 ms (one tick). So the thread wakes with at least 1.02 ms (48 lines) to go.
- It then either sleeps once more or starts the stock poll, with 1.0 to 2.0 ms left.
- The return still happens only when the stock VSYNCS test says so. **The layer swap stays inside vsync**: no
  tearing can come from this patch. A late wake-up costs a frame (34 ms instead of 17), as a preempted poll did
  before.
- TWCR is read at run time. If TOTALH reads 0 (LTDC not set up), or CYPOS reads past it, the code polls as stock.

**Why the slow-down risk is the same as stock:**
- Higher-priority threads delay a wake-up exactly as they delayed the stock poll.
- An equal-priority thread would get the CPU at every stock yield anyway, and there is none.
- Lower-priority threads (the picture threads, 4) are preempted at the tick that wakes the drawing thread.

### 5.4 Emulation (unicorn, `verify_v12.py` §5; results in `data/firmware/v12/vsync.json`)

**The model:**
- The wait from `0x08108ECC` runs in an emulator with a modelled LTDC:
  - CPSR.CYPOS = ⌊t / 21.04 µs⌋ mod 809;
  - CDSR.VSYNCS = 1 on line 0 only;
  - TWCR = `0x01F80328`.
- `cyg_thread_delay(n)` wakes at the next 1 ms tick after counter + n. In the worst-case mode it always takes a full
  1 ms.
- `sched_yield` costs 2 µs; each instruction costs 12 ns.

**The checks, from 812 start points (every line of the frame plus edge cases):**

| Check | Result |
|---|---|
| Worst-case 1 ms sleep | every call returns in the **first** vsync line after it starts, the same as v11's stock wait under the same model. Never a frame late |
| Tick phases spread over the millisecond | the same |
| Smallest slack, from the last wake-up to the vsync | **1.020 ms** (worst case) |
| Extra wake-up latency of 0.9 ms on top of the full tick | still never late |
| Control: the sleep 1.1 ms too long | the check sees late frames (4 of 102), so it does catch a miss |
| Sleep | a wait from just after the vsync lasts 16.99 ms, **15.0 ms of it asleep** (15.5 ms with the tick at half phase). Over all start points the thread sleeps **83%** of its wait and busy-polls at most **2.02 ms** a call (v11: up to the whole 17 ms frame) |
| Hygiene | it reads only TWCR, CPSR and CDSR; writes nothing but its own stack; keeps r4..r6 and sp; returns to its caller; asks only for 1-tick delays |

### 5.5 The cave (Verified, re-checked by verify_v12 on every run)

- `0x0815B3CC..0x0815B407` is in the soft-float block v8 proved dead (`0x0815B374..0x0815B503`; see FIRMWARE-V8.md
  §3). It starts right after v8's cave and its two literal words.
- **Nothing outside the block refers to the cave, in stock and v11:** no branch of any form, no pointer word, no MOVW.
  In v12 the only way in is P27's `b.w`.
- **Nothing falls into it:** v8's code ends in `bx lr` at `0x0815B3C2`, then its literals.
- **It leaves only to** `cyg_thread_delay`, `sched_yield` and its caller. Every branch stays inside it. Its loops end
  only at a vsync, as the stock one does.
- **The rest of the block** (`0x0815B408..0x0815B503`), `__aeabi_ul2f` and v7's cave are v11's.

### 5.6 Risk and what to watch

- **Frames:** a missed vsync now needs a wake-up more than 1 ms late, from a tick ISR delayed by a long
  interrupts-off section, or a higher-priority thread.
  - New exposure: a **lower**-priority thread that disables interrupts or locks the scheduler for more than 1 ms.
    Before, such a thread could not run while the drawing thread spun.
  - **Inferred:** rare. The cost is one dropped frame, never tearing.
- **More CPU for the picture threads:**
  - Decoding now runs during frames. If a picture thread holds a lock the drawing thread needs (heap, GUI), a frame
    can wait for it.
  - **Inferred:** frame times may get less even while pictures decode; picture download plus decode should get faster.
- **Watch it on the device with the hidden FPS meter:**
  - CheckFPSMeterCode `0x080F7BD0`: press **CH+, BACK** three times (key codes `0x08`/`0x10` ×3, table `0x08168B58`).
    This toggles the frame-time graph (flag `0x20001514`, logged "FPS METER SET TO: %d").
  - Compare v11 and v12 while scrolling a list and while a page of pictures loads. Frame times should stay at about
    17 ms (34 ms would be a missed vsync).
  - Picture logs ("Image downloaded in … decoded in …ms", FIRMWARE-V11.md §5) should show shorter decode times on
    v12.
- **Battery:** the CPU now idles for most of each frame instead of spinning. Expect equal or lower drain while the
  screen is on (Inferred).

## 6. Version, pins, tests

- P21: `"0.54.12"` in the slot. The code loads the slot only by its start (4 literal words, as stock).
- `CODE_PATCHES.v12` = v11's pins without the P21 bytes, plus the five sites with their stock bytes. The cave pin holds
  the stock dead bytes (60). Stock with these pins applied equals v12 up to the ROMFS: that is what the gate compares.
- Tests (`npm test`, 172 of 172):
  - the v12 gate (v11's pins refuse v12 and v12's refuse v11);
  - a refusal test: a cave byte changed, the hook put back to stock, a byte just after the cave;
  - the switch word `v12` (`v13`, `V12` and `v11 v12` stay off);
  - fwauto: a remote on 0.54.12 offered v11 installs it on the dock, and only there.

## 7. Note for a later build: how the image download buffers (Inferred; not changed in v12)

v11 failed to install with "Failed to append http chunk!" / "Giving up: Out of memory". From the decompile:

- **ReadResponse** (`0x0810033C`):
  - It reads the body in 1460-byte chunks (`0x5B4`) into a 1464-byte stack buffer (`0x08110214`).
  - It appends each chunk to a caller-supplied buffer object through its vtable `+0x34`. That append failing is
    "Failed to append http chunk!" (`0x08100658`).
  - Nothing in ReadResponse reserves the Content-Length first. So the whole 1 065 468-byte image grows in the heap by
    appends, and each growth may need the old and the new block at once.
- **With gzip** (Content-Encoding gzip), it first allocates a 0x19013-byte (≈100 KB) decompress buffer through GUILib
  `+0x4c`, on top of that.
- **DownloadBinaries** (`0x080F6548`) fetches the app, recovery and bootloader images this way one after another
  ("Failed to download NEEO image" is the first).

So the install needs about 1 MB of contiguous heap, plus growth slack. That matches the server-side fix (no gzip, no
pictures or other heap users during an install). A firmware fix, for example streaming each chunk to flash or
reserving the buffer from Content-Length, would be a separate build.

v12's image is exactly v11's size, so it needs the same memory to install.

## 8. Install and revert (not done; for the owner)

Install, the v11 way:
1. Deploy this code to prod (the NAS). A server that does not know `v12` treats the word as nothing to offer.
2. Copy `data/firmware/v12` to the NAS.
3. `echo v12 > data/brain/fw-patch` there.
4. Leave the remote on its dock. It installs by itself (src/fwauto.js). Mind §7: the v11 install ran out of memory, so
   wait for the server's install-path fix first.
5. The setup page shows Running `v12 (0.54.12)`.
6. Drop the About row "Wi-Fi signal (dBm)" on v12 (§4).

**Revert:** `echo v11 > data/brain/fw-patch` (or `v10`). That build then reinstalls itself on the dock; this is
covered by the test `fwauto: a remote on v12 … offered v11 …`. Conditions:
- `data/firmware/v11` must still be on the NAS and pass the gate;
- `data/brain/fw-auto` must not be `off`.

If the remote cannot run v12 at all (no polls), use the bootloader menu (POWER 15 s, POWER + MUTE, OK) with an earlier
build served.
