# Remote app firmware: candidate patches for v3 (2026-12-16)

The research below led to a v3 build (section 0): built and verified offline, not yet served or installed. The findings come from decompiling the stock TR2 app image (`data/firmware/stock/neeo_release.bin`, app 0.53.8) with Ghidra and checking each patch site by disassembly.

v2 (`data/firmware/v2/neeo_release.bin`) differs from stock only in the 4-byte header checksum and the ROMFS (from `0x0816CE2C`). Every code address below is the same in both, so v3 = v2 + these code patches + a new header checksum.

Confidence labels:
- **Verified:** read in the disassembly; the bytes at the site were checked by `tools/fw/v3_patches.py`.
- **Inferred:** follows from the code and the logs, but not measured on the remote.

Addresses use the convention of `tools/fw/thumbdis.py`: file offset = address − `0x080E0000`. Only the app image is touched. The bootloader and recovery images are never touched. A bad build is recoverable through the bootloader menu (hold POWER 15 s, POWER + MUTE, OK) with the stock or v2 manifest served.

---

## 0. The v3 build (2026-12-16)

The owner approved v3 = v2 + **P1, P2a, P3, P5, P6**. P4 and P8 are not in it.

| | |
|---|---|
| Image | `data/firmware/v3/neeo_release.bin`, 1 065 468 bytes (same as stock and v2) |
| crc (manifest `<crc>`, POSIX cksum) | **`0x3b1613b5`** |
| sha256 | in `data/firmware/v3/build.json` and `verify.json` |
| Version bytes | 0.53.8, unchanged, so the remote takes it through the bootloader menu, not the upgrade path |
| Differs from v2 | 31 bytes inside the five patch sites, plus the 4-byte header cksum. The ROMFS and everything after it are v2's byte for byte |
| Build | `python3 tools/fw/build_v3.py`. It starts from v2, asserts the stock and v2 bytes at every site, applies the patches (bytes from `tools/fw/v3_patches.py`) and recomputes the header cksum |
| Verify | `python3 tools/fw/verify_v3.py`: **23 of 23** checks pass, which writes `verify.json`. Every verify_v2 check is also run on v3: 39 of 40 pass. The 40th ("every byte before the ROMFS is stock") must fail on a code patch, and a check that code differs from stock only at the pinned sites replaces it. Each patch disassembles (capstone) to exactly the intended instructions |
| Gate | `src/fwpatch.js` pins the five sites in `CODE_PATCHES.v3` (offset, stock bytes, new bytes). The gate accepts a code difference only at those exact sites with those exact bytes. `FW_BUILDS` has `v3: 'v3'`. `npm test`: 22 of 22 pass |

**Install:**
1. Put `v3` in `data/brain/fw-patch`.
2. Restart the server. The running server loaded `src/fwpatch.js` before `v3` and the code-patch pins existed, so it would treat `v3` as off and serve stock.
3. Restart the remote on the dock. It downloads all three files; check the log for the gate passing.
4. Open the bootloader menu: hold POWER 15 s, press POWER + MUTE, then OK.

**Revert:** put `v2` back in `data/brain/fw-patch` and repeat steps 2 to 4. To go back to stock, empty or remove the file.

Two restarts within two minutes trip the crash guard, as they did with v2. Then set `data/brain/mode` back to `ours`.

**What to check after install:**
- **P1:** a page of uncached pictures. The gaps between picture GETs in the brain log should be about 0.3 s shorter.
- **P2a, P3:** after play/pause or volume, the first guidata GET should arrive about 200 to 600 ms after the command, not 500 to 1300 ms.
- **P5, P6:** after a sleep long enough to drop Wi-Fi, time wake to the first guidata GET.
- Scroll while pictures load and watch for stutter (P1 risk).

---

## 1. Ranked shortlist

| Rank | Patch | What it changes | Expected gain | Risk | Confidence |
|---|---|---|---|---|---|
| 1 | **P1** picture pacing | 300 ms sleep after every downloaded picture → 20 ms | About 0.28 s less per picture: a page of 12 pictures appears about 3.4 s sooner | Low | Verified |
| 2 | **P3 + P2a** state after a key | First poll after a key at +500 ms → +200 ms; poll queue checked every 400 ms tick instead of every second tick | State (play/pause, volume, now playing) shows 0.3 to 0.7 s sooner after a key | Low | Verified |
| 3 | **P5 + P6** wake reconnect | No 1 s sleep after a ping that succeeded; 500 ms → 50 ms steps while waiting for the state manager | About 1.0 to 1.5 s off each reconnect after sleep | Low | Verified |
| 4 | **P8** slot rebalance | 64 MB layout: Generic32k 500 → 250 slots, 139k 40 → 80, 300k 16 → 24 | More full-size pictures stay cached, so fewer re-downloads when going back to a page. Total reserve shrinks by 0.24 MB | Medium | Verified bytes; the need for it is inferred |
| 5 | **P4** round buttons | Button icon and label stop painting their own square of the button colour | A true circle with a native pressed colour, without the disc glyph | Low to medium | Verified |

P2 (a 200 ms tick), P7 (a 10 s idle poll) and a few other changes are listed in section 3 but left out of the shortlist.

Suggested v3: P1, P2a, P3, P5 and P6. All five only change constants or a branch. Add P8 only if the remote logs "Unable to make space in cache" or pictures visibly reload. Add P4 if a native pressed colour on round buttons is wanted.

`python3 tools/fw/v3_patches.py` checks the stock bytes at every site and prints old and new instructions side by side. Add `--json` for a list a build step can apply, or `--image <file>` to check another image. The script does not write anything.

---

## 2. The patches in detail

### P1. ContentCollector: 300 ms sleep after every picture (rank 1)

**How it works today.** `ContentCollector` (loop `0x080EDEB8`) fetches the pictures. (21 Dec correction: not one thread but three, `CCollector_0`, `_1` and `_2` in the remote's own log, guilogger.log; the server now offers up to three pictures an answer, ui.js PICS_AT_ONCE.) For each it pops the queue, downloads (`0x080F06B8`), decodes synchronously (`0x080EDDEC`), logs `Image downloaded in %lldms, decoded in %lldms`, and then always sleeps 300 ms:

```
080ee16c: mov.w r0, #0x12c     ; 300 (1 tick = 1 ms: SysTick reload = HCLK/1000)
080ee170: movs  r1, #0
080ee172: bl    0x813b774      ; cyg_thread_delay
```

Real timings from guilogger: download 189 to 411 ms, decode 69 to 307 ms. The brain's server log shows tiny pictures arriving 0.8 to 1.1 s apart. The fixed 300 ms is a third of that.

The queue push (`0x080E9BCC`, called by the download callback `0x080EA0E0`) adds a 300 ms not-before delay only when the app state (`0x20001600`) is not 2 or 3. In normal use (state 3) it is 0, so there is no second delay to patch.

| | |
|---|---|
| Change | `0x080EE16C` (file `0x0E16C`): `4f f4 96 70` → `4f f0 14 00` (`mov.w r0,#20`) |
| Gain | About 280 ms per picture |
| Risk | The sleep probably gives the render thread and the Wi-Fi stack time between pictures. At 20 ms the thread still yields. Watch for stutter while scrolling during a load. Any value from 0 to 255 fits the same instruction. |
| Test | Open a page with 10+ uncached pictures. Compare the brain's request timestamps (gap between GETs) and the guilogger lines before and after. Scroll while it loads. |

A second 300 ms sits in the loop's wait branch (`0x080EDF9E`). It runs only when the queue holds an item whose not-before time has not come yet, so it does not slow normal loads. Left alone.

**Not cheap: keep-alive or parallel fetches.** Every picture opens a new TCP connection: the server log shows a new client port and request `#1` each time. The HTTP layer (`0x080F05F4` → `0x0810149C` → `0x08101384` → `0x08100EAC` → `0x081007E4`, TI HTTPCli) connects (3 s timeout, `0x081006C0`), sends `Host` and `Accept-Encoding: gzip` only, reads, and always disconnects (`0x0810FD00`). Keeping the socket open or running two collector threads would need new code, not a byte patch. On the brain side, small pictures and gzip help more.

### P2a, P2 and P3. Poll timing (rank 2)

**How it works today.** The state manager loop (`0x080EB928`) ticks every 400 ms:

```
080eb9ce: mov.w r0, #0x190     ; 400 ms per tick
...
080eb9e8: lsls  r2, r4, #0x1f
080eb9ea: bmi   0x80eb98a      ; odd tick: skip the rest
```

On even ticks only, it updates the Wi-Fi icon (`0x080EB454`), runs `0x080F763C` and, in state 3, the guidata poll scheduler (`0x080EB688`). So a scheduled poll fires up to 800 ms late.

After a key that sends a command (`RequestToSendCommand`, `0x080EDB68`), three polls are scheduled at +500, +2500 and +7500 ms:

```
080edc40: mov.w r2, #0x1f4     ; 500
080edc50: movw  r2, #0x9c4     ; 2500
080edc5e: movw  r2, #0x1d4c    ; 7500
```

With an empty queue the scheduler sets the next poll 30 s ahead (`0x080EB746: movw r2,#0x7530`). Waking from sleep schedules an immediate poll (`0x080F10A0` → `0x080EB554`), so wake is already quick.

So the first refresh after a key lands between 500 and 1300 ms, on average about 900 ms.

| Patch | Change | Effect |
|---|---|---|
| **P3** | `0x080EDC40`: `4f f4 fa 72` → `4f f0 c8 02` (`mov.w r2,#200`) | First poll at +200 ms |
| **P2a** | `0x080EB9EA`: `ce d4` → `00 bf` (nop) | Poll queue checked every 400 ms tick |
| P2 (not recommended) | P2a plus `0x080EB9CE`: `4f f4 c8 70` → `4f f0 c8 00` (`mov.w r0,#200`) | 200 ms ticks |

With P3 + P2a the first refresh lands between 200 and 600 ms, on average about 400 ms. That saves about 0.5 s on every key that changes state.

Risk:
- P2a also runs the Wi-Fi icon update and `0x080F763C` every tick. Both are small.
- P2 also halves every other counter on the same tick: ambient brightness every 8 ticks (3.2 s → 1.6 s), log upload and memory info every 120 ticks (48 s → 24 s), and TR2_STATS every 600 ticks. That is why it is left out.
- If the brain sends the new state later than 200 ms after the command, the +200 ms poll returns old data. The +2500 ms poll still catches the change. Check how fast HA and Music Assistant report the change.

Test: press play/pause and volume while watching the brain's request log. Measure key-to-GET time, and watch whether the screen shows the new state on the first poll.

**P7 (optional, not shortlisted):** the idle poll at 30 s → 10 s (`0x080EB746`: `47 f2 30 52` → `42 f2 10 72`, `movw r2,#10000`). It matters only while the remote is awake and idle, for example in the dock. It costs Wi-Fi traffic and battery. Pushes from the brain are better for that case.

### P5 and P6. Reconnect after wake (rank 3)

**How it works today.** `StartReconnecting` (`0x080EEA34`) sets state 2, then:
1. `0x08101240`: up to 5 checks of the Wi-Fi link, 1 s apart. There is no sleep if the first check passes.
2. `TryRecoverConnection` (`0x08101AE4`).
3. `CheckBrainIpReachable` (`0x08101918`): a ping GET to the brain, then **always** a 1 s sleep, even when the ping succeeded. After that comes the checkAirkey check (`0x08101730`).
4. `0x080EEA08`: waits for the state manager in 500 ms steps (`0x080EEA16: mov.w r0,#0x1f4`).
5. `TryLoadGui` (`0x080F2E44`).

Stock ping loop:
```
0810198e: mov.w r0, #0x3e8     ; 1000
08101992: movs  r1, #0
08101994: bl    0x813b774      ; sleep 1 s, whatever the result
08101998: ands  r4, r4, #0xff  ; tries left
0810199c: beq   0x81019a2
0810199e: cmp   r6, #0         ; r6 = ping failed
081019a0: bne   0x810196a      ; retry
```

**P5** rewrites these 20 bytes in place so the sleep runs only before a retry:
```
0810198e: cmp   r6, #0
08101990: beq   0x81019a2      ; ping OK: go on at once
08101992: mov.w r0, #0x3e8
08101996: movs  r1, #0
08101998: bl    0x813b774      ; re-encoded for the new address
0810199c: uxtb  r4, r4
0810199e: cmp   r4, #0
081019a0: bne   0x810196a
```
Bytes: `4ff47a70002139f0eefe14f0ff0401d0002ee3d1` → `002e07d04ff47a70002139f0ecfee4b2002ce3d1`.

One behaviour changes: when the ping still fails on the last try, stock slept 1 s before giving up. Now it gives up at once, and the outer reconnect loop has its own delays.

**P6:** `0x080EEA16`: `4f f4 fa 70` → `4f f0 32 00` (`mov.w r0,#50`). The wait for the state manager ends within 50 ms of its acknowledgement instead of up to 500 ms.

| | |
|---|---|
| Gain | About 1 s (P5) plus up to 0.45 s (P6) per reconnect. A reconnect happens after a sleep long enough for the Wi-Fi to drop, and after brain or AP outages. |
| Risk | Low. With P5 the first request after the ping follows straight on. If the brain's server were slow to accept a second connection that soon, the next step's own timeout covers it. |
| Test | Let the remote sleep long enough to reconnect, wake it, and time wake → first guidata GET in the brain log. Compare the remote log lines from `StartReconnecting` to `TryLoadGui`. Also pull the brain's network cable and check that the remote still retries and recovers. |

`CheckConnection` (`0x08101CF0`) has a 2.0 s retry throttle and a 50 ms reset delay for the CC3100. The Wi-Fi connect itself (`0x08100FF8`) has a 3 s timeout. Those are tied to radio behaviour and left alone.

### P8. Picture cache slot rebalance (rank 4)

**How it works today.** The picture cache is a set of fixed-size slot pools, set up once at boot by `0x080FF8C8`. There are two layouts, picked by the SDRAM size probe (`0x08109764`, table `0x0816CA24`): 64 MiB and 32 MiB. The heap is dlmalloc over the whole SDRAM at `0xC0000000`. Each pool is one malloc made at boot.

64 MiB layout (the one our remote almost certainly has, see below):

| Class | Slots | Stride (size + 16) | Reserved | Peak use seen in logs |
|---|---|---|---|---|
| Generic16 | 200 | 0x20 | 6.4 KB | |
| Generic512 | 100 | 0x2E0 | 73.6 KB | |
| Generic4k | 40 | 0x1010 | 164 KB | |
| Generic32k | **500** | 0x8010 | **16.4 MB** | 9 |
| Generic64k | 160 | 0x10010 | 10.5 MB | 4 |
| Generic139k | 40 | 0x21F08 | 5.56 MB | 2 |
| Generic300k | 16 | 0x493F0 | 4.8 MB | 2 |
| Generic720k | 16 | 0xAFC90 | 11.5 MB | 1 |
| Generic1200k | 3 | 0x124F90 | 3.6 MB | 1 |
| **Total** | | | **52.6 MB (78% of 64 MiB)** | |

The 32 MiB layout has 100 / 50 / 20 / 125 / 20 / 14 / 7 / 7 / 2 slots, 17.0 MB in total.

Rules that matter:
- A request takes the smallest class at least as big as the picture (`GenericSlotFactory`, `0x080FF4E0`). There is no fall-back to a larger class when that class is full.
- When a class is full, `MakeSpace` (`0x081291A8`) evicts unreferenced pictures in LRU order. If none is free, it logs "Unable to make space in cache, won't add image!" (`0x0812959C`).
- The class follows the decoded size, not the file size. Assuming 4 bytes a pixel (inferred: the 139 000 class fits a 186×186 ARGB picture almost exactly), a 300×300 cover is 360 000 bytes and uses a 720k slot, and a 220×220 cover (193 600 bytes) uses a 300k slot.

**Why our remote is the 64 MiB variant (inferred, strong):**
- The exception log shows `memused=89.4%` at 25 s uptime, about 7 MB free.
- A decoded picture sits at `0xC1C40B00`, about 28.3 MB into the heap. In the 64 MiB layout that address falls in the 139k pool.

To confirm on the device: find the boot line with the arena size, or look for 501st-slot behaviour.

**Proposed change** (64 MiB branch only; the 32 MiB branch at `0x080FFD84` is untouched). Each class's count appears twice (capacity at +0x14, free count at +0x1C) next to one literal that is the malloc size (count × stride):

| Site | Old | New |
|---|---|---|
| `0x080FF9F2` / `0x080FFA08` (32k counts) | `mov.w r2/r3,#500` | `mov.w r2/r3,#250` |
| `0x080FFC2C` (32k size literal, used once) | `0x00FA1F40` | `0x007D0FA0` |
| `0x080FFA90` / `0x080FFAA2` (139k counts) | `movs #40` | `movs #80` |
| `0x080FFC44` (139k size literal, used once) | `0x0054D940` | `0x00A9B280` |
| `0x080FFADC` / `0x080FFAEE` (300k counts) | `movs #16` | `movs #24` |
| `0x080FFC50` (300k size literal, used once) | `0x00493F00` | `0x006DDE80` |

The total drops by 0.24 MB, so free heap stays at about 7 MB. The class sizes do not change, so the size table registered through `0x080FF650` is untouched. Each literal-pool word is loaded by exactly one instruction (checked with `fn.py`).

| | |
|---|---|
| Gain | Twice as many medium covers (139k: up to about 190×190) and 50% more 300k pictures stay cached. Going back to a recently seen page costs no re-download. Today's peaks are low (9 / 4 / 2 / 2 / 1 / 1), so the gain appears only on pages with many medium-size pictures. Tune the numbers to the gui's real picture sizes before building. |
| Risk | Medium. If the remote were the 32 MiB variant, the patch would do nothing (that branch is untouched), so it is harmless there. If some code needs more than 250 small (≤ 32 KB decoded) pictures at once, those would start evicting: fonts and glyphs are not in these pools, but small icons downloaded as pictures are. |
| Test | Boot, check the `memused` and slab lines (`logSlabInfo`, LogMemoryInfo every 48 s). Browse every page twice and watch the brain log for repeated GETs of the same picture. |

Cheaper alternative with no firmware change: size pictures on the brain so that each lands just under a class limit (for example a 186×186 cover at 138 384 bytes rather than 200×200 at 160 000). That keeps them in the 139k class instead of the 300k class.

### P4. Round buttons: barrel and square shapes (rank 5)

**Why radius = half the size still draws a barrel (72 px) or a square (104 px).** The rounded rectangle itself is right. `graphicElement` and `button` parse `edgeRadius` with `"%3d %3d %3d %3d"` (1, 2 or 4 values) into button+`0x188`. Button draw (`0x08125AE8`) draws the background with `0x08121602`: a Wu-style anti-aliased circle (`0x08121264`) at each corner plus fill bands. With r = h/2 that is a correct circle. The radius is masked to 8 bits.

Then the button draws its children, and each child paints its own background rectangle in the button's colour:
- The icon child (+`0x1BC`) is given the button's `backgroundColor` by the button parser (`0x08126364`). `DrawIco` (`0x0811FDAC`) fills its whole box unless the element's layer byte is 1 (`0x0811FE1C..0x0811FE20`).
- The text and secondText labels (+`0x1B4`, +`0x1B8`) are filled the same way by `DrawLabel` (`0x081178DC`) unless their transparent flag (+`0xC4`) is set. That flag is set only for textViews inside images (`0x081173F2`, used from `0x08125524`).
- Button child layout (`0x08125F84`): an icon-only button gives the icon box the glyph width × full height, a vertical bar across the circle. A labelled button gives the label box (width − 2 × hpad) × the remaining height, which covers most of the circle and makes a square. Glyph plus label gives the barrel.

**Patch:**

| Site | Old | New |
|---|---|---|
| `0x0811FE20` (DrawIco) | `0b d0` `beq 0x811fe3a` | `0b e0` `b 0x811fe3a`: never fill the icon box |
| `0x0812684A`, 18 bytes (text label) | `ldr r3,[r6]; mov r0,r4; ldr.w sl,[r3,#0x14]; bl 0x811a1b6; mov r1,r0; mov r0,r6; blx sl` (set background to the button's colour) | `mov r0,r6; bl 0x81173f2` (set transparent) + 6 nops |
| `0x081268E6`, 20 bytes (secondText) | the same with r8 / fp | `mov r0,r8; bl 0x81173f2` + 7 nops |

`0x081173F2` is `movs r3,#1; strb.w r3,[r0,#0xc4]; bx lr`, so it touches no other register. `sl` and `fp` are reloaded before their next use (`0x0812685E`).

| | |
|---|---|
| Gain | A real circle at any size, and `pressedBackgroundColor` gives a native pressed colour. The v2 disc glyphs (`disc` #e200, `disc104` #e201, "overdisc") already give the shape, so the download-time gain is small. The main gain is the pressed colour. |
| Risk | Low to medium. A standalone `<icon>` with a `backgroundColor` loses its fill; the brain's gui and `startup.xml` contain none. A button label whose text changes without a full button redraw could leave the old text showing through. Our labels are static. |
| Test | One test screen: round 72 and 104 px buttons with icon only, label only, and both, with and without `pressedBackgroundColor`. Also check a rectangular button and a list row with a label still look right. |

No-firmware alternative: a `graphicElement type="Circle" radius="…"` (x and y are the centre) under a glyph button with no background. This draws a true circle but has no pressed colour.

---

## 3. Other findings

### Header and font-styles order

The stock `BuildFromXML` (`0x08113C24`) parses `guiConfig`, `keypadMapping`, `font-styles` (`AddFontsFromXML`, `0x081128B8`), `header` (`0x08126E30`), `popupStyle`, then each `screen`. A header inside a `<screen>` is built by `BuildScreen` (`0x081133CC` → `0x08113954`), which also runs after the fonts. The only other caller is `ReplaceScreenContent` (`0x0811F408`, gui data updates of a CustomView).

**So the code does not build the header before the fonts.** The REMOTE-ASSETS note "BuildFromXML parses `<header>` before it loads the fonts" is not supported by the code, and needs another explanation. Two facts in `AddFontsFromXML` fit the symptom better:
- A font is added only if no font of that name is in the container yet. The font set is kept across gui reloads, so a reload never replaces a font of the same name.
- The file is always `<fontdir>/<name>.font.gz`. The `file` and `size` attributes are not read here. If that file is missing, the log says `Font: %s doesn't exist`. The font lookup (`0x081127D8`) then falls back to `normal`.

Look for `Font: %s doesn't exist` and `Font: add %s to container` in the remote log of the first load after a start. No patch is proposed until the cause is seen.

### Sleep, wake and keys (no firmware needed)

| Setting | Where | Value |
|---|---|---|
| Sleep after inactivity | gui_xml `appConfig` `powerSaveTimeout` (s); check `0x080F0988` | The brain sends 30 |
| Key repeat | `<key repeat>`; default 100 ms (`0x0811B8xx`) | The brain uses 80 |
| Long press | `<key longPressDelay>`; default 500 ms | The brain uses 400 and 2000 |
| Brightness on wake | Wake handler `0x080F102C` → `0x080F5F60` restores the saved brightness **in 150 ms** (150 is the fade time, not a level; corrected 21 Dec, FIRMWARE-V11.md §4) | Fixed |
| Idle dim (not a wake) | `0x080F0BAC`: dims to 10 in 500 ms, then waits in 100 ms steps (up to 10 s) before sleep (corrected 21 Dec; v11 makes the dim 150 ms) | Left alone in v3 |

All the timing users feel on keys and sleep can be changed in the gui, not the firmware.

### Built-in pictures (ROMFS)

`GetImageContent` (`0x08129304`) looks a name up among the internal pictures first, then the picture cache, and only then asks the brain. So a button `image="wifiIcon.png"` is drawn from the ROMFS with no download (found in the code; not tried on the remote).

`LoadInternalImages` (`0x080ED1D8`) registers a fixed list. The name is the bare file name; the second number is how many frames the picture holds:

| Name | ROMFS file | Kept |
|---|---|---|
| `6lowpanIcon.png` (5 frames), `wifiIcon.png` (4), `batteryicon_set.png` (10), `chargingicon.png`, `download.png` (2), `slider.png`, `switch.png` (2), `loading` (spinner, 19) | `/rom/images/...` | Permanently (internal list) |
| `sonos-placeholder-small.png`, `sonos-placeholder-medium.jpg`, `sonos-placeholder-big.jpg`, background `bg-dithered.jpg.gz` | `/rom/images/...` | In the normal picture cache, so they can be evicted. After that the remote would ask the brain for the same name (inferred from the `+0x38` branch in `0x0811F5D4`) |

Adding new built-in pictures:
- **Data-only (ROMFS change, no code):** replace the bytes of an existing file under the same name, for example the three Sonos placeholders, which our gui never shows. The gui then names e.g. `sonos-placeholder-small.png` for that picture. Pictures in the cache class can be evicted, so the brain should also serve the same file under that name as a fall-back.
- **New names:** needs a code change to the load list (each entry is about 30 bytes of code plus the path strings). That is not a tiny patch.
- **Room:** v2 leaves 2 144 ROMFS bytes free. That fits a few small PNG icons, not covers. Replacing the three Sonos placeholders frees their size in addition. The image ends at `0x081E41FC`, which leaves 114 180 bytes before the slot limit (`0x08200000`). Whether the app can use that space for ROMFS data was not determined.

### Smaller items checked and left alone

- The render thread (`0x080F1C24`) has no fixed delay in its redraw loop.
- `WaitForImagePreload` (`0x080F2430`) polls in 200 ms steps, up to 151 steps (about 30 s), at gui load. Lowering the step to 50 ms would save up to 150 ms on a full gui load. Not shortlisted.
- 6LoWPAN connect waits 5 s (`0x08102560`). The software watchdog runs at 5 s (`0x080F0120`).

---

## 4. Not determined

- Whether the remote has 64 or 32 MiB of SDRAM. 64 is strongly inferred. P8 does nothing on a 32 MiB board.
- Why a header font fell back to `normal` (see section 3). The stated cause does not match the code.
- Whether the brain answers fast enough for a +200 ms first poll (P3) to see the new state.
- Whether pictures drawn from built-in names work on the device (code path only).
- Whether the 114 180 bytes between the image end and `0x08200000` are usable for ROMFS data.
- Exact speed of the uJPEG/LZ4 decoders (69 to 307 ms per picture measured). No cheap patch was found there. Smaller pictures on the brain side help most.

## 5. Tools

- `tools/fw/v3_patches.py`: lists and checks P1 to P8 against an image (read-only).
- `tools/fw/annotate_c.py`: puts string and value comments into Ghidra's C output.
- `tools/fw/callers.py`: finds BL / B.W callers of an address and pointers to it.
- Ghidra 12.2 project and full decompile: `/tmp/claude-1000/s/195376567033/scratchpad/ghidra/` (scratchpad, not kept; `out/all_ann.c` is the annotated decompile).
