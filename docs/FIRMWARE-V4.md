# Remote app firmware v4: see-through native widgets (2026-12-16)

v4 = v3 + four code patches (P9 to P12). Built and verified offline; **not served, not installed, not tried on the remote**. `data/brain/fw-patch` still says `v3`.

Goal: a native `<button>` or `<textView>` laid over a picture (`<image>` or a picture button) paints its icon, text and frame but no background, so the picture shows through. The device test of 2026-12-16 (KNOWLEDGE.md, "overlay transparency test") showed that stock firmware always paints an opaque box.

Answer: **feasible, with one condition.** The fill can be skipped cheaply. But the firmware repaints a widget alone, over its own old pixels, whenever its state changes. So a see-through widget also has to be repainted together with the whole screen. v4 does both.

Address convention as in FIRMWARE-V3.md: file offset = address − `0x080E0000`. "Verified" means read in the disassembly or decompile, and for the patches also run in an emulator.

---

## 0. The v4 build

| | |
|---|---|
| Image | `data/firmware/v4/neeo_release.bin`, 1 065 468 bytes (same as stock, v2, v3) |
| crc (manifest `<crc>`, POSIX cksum) | **`0xb11fc2c5`** |
| sha256 | `a6cba3ba6e3c544e6c567fecec89b9524a9c15f9ad3dad1bad85180279948080` (also in `build.json`, `verify.json`) |
| Version bytes | 0.53.8, unchanged |
| Differs from v3 | 108 bytes at the four v4 sites, plus the 4-byte header cksum. The ROMFS and everything after it are v3's (that is, v2's) byte for byte. The five v3 patches are unchanged. |
| Build | `python3 tools/fw/build_v4.py`. It starts from v3 (sha256 and crc pinned, v3's `verify.json` must vouch for it), asserts the stock and v3 bytes at every site, applies the bytes from `tools/fw/v4_patches.py` and recomputes the header cksum |
| Verify | `python3 tools/fw/verify_v4.py`: **35 of 35** checks pass, and it writes `verify.json`. Every verify_v3 check is also run on v4, which includes every verify_v2 check: 20 of 23 pass. The 3 that must fail by design compare code only at the five v3 sites; they are replaced by the same checks over the v3 + v4 sites. See section 4 for the full list |
| Patch listing | `python3 tools/fw/v4_patches.py` (read-only) shows old and new instructions for every site. Add `--image data/firmware/v3/neeo_release.bin` to check against v3 |
| Gate | `src/fwpatch.js`: `CODE_PATCHES.v4` = the five v3 pins + the four v4 pins (offset, stock bytes, new bytes); `FW_BUILDS.v4 = 'v4'`. `npm test`: **25 of 25** pass (3 new v4 tests; the switch test now maps `v4` to `v4`) |

---

## 1. Findings

### 1.1 The colour parser keeps the alpha byte (Verified)

- Every colour attribute goes through `GetAttrUInt` `0x08113E9C` → `0x0812A7F0` → `0x0812A34C`. A leading `#` is skipped and the rest is read with `sscanf("%x")`. Without `#`, it is read with `"%u"`.
- `"#AARRGGBB"` becomes the 32-bit value `0xAARRGGBB`; nothing is masked.
- The widget setters store the value raw: `SetBackgroundColor` `0x08119FC8` writes `+0x34`, and `SetActiveBackgroundColor` `0x08119FD0` writes `+0x38`. Both then call `Invalidate` (vtable `+0x4C` = `0x0811A07A`, sets dirty byte `+0x73`). The base constructor `0x08113024` sets both to 0, and the foreground to `0xFF808080`.
- **`"#00000000"` is the value 0, which is also what "no attribute" gives.** The firmware cannot tell the two apart. The stock brain gui uses `backgroundColor="#00000000"` 44 times and `frameColor="#00000000"` 82 times to mean "none". The firmware's own layer-1 clear also fills with 0 (`0x081195A0`). So 0 cannot be made see-through without changing stock screens.

### 1.2 Why the alpha byte has no effect (Verified)

- **The display.** LTDC init (`0x08109CE2..0x08109D02` → `0x08108CCC`) sets up two 480 × 800 layers:
  - Canvas layer 0, the LTDC bottom layer, pixel format 2 = **RGB565**. All gui widgets draw here.
  - Canvas layer 1, the top layer, format 4 = ARGB4444. It is an overlay, used by popups and the loading spinner, cleared to 0 every frame.
  - Blending factors are `0x607` (pixel alpha × constant alpha). The background colour is black (`0x080ECAFE`).
- **FillRect** (canvas vtable `+8` = `0x08120C96` → worker `0x081207F8`) converts ARGB8888 to the layer's format (`0x081200DA`: case 0 → 2 = RGB565) and writes the pixels raw. DMA2D register-to-memory does the same in hardware (driver table `0x20002298 +4` = `0x0810A7D5`).
- **The result:** on layer 0 the alpha byte is simply dropped, so every fill is opaque. 0 and `#00000000` give black. That matches A, B and C of the device test: A and B are the same value 0 (black, close to our screen colour), and C is black.
- **Pictures and text blend; fills do not.** The blit `0x081205D0` (software path) and DMA2D (`+0` = `0x0810A941`) read the destination and mix by source alpha. So text and glyphs drawn on a picture look right, and so do PNGs with transparent corners. Only the background fills overwrite.

### 1.3 Where widgets fill their background (Verified)

| Widget | Function | Fill |
|---|---|---|
| button | draw `0x08125AE8` | `0x08125B8A`: `RoundedBox(0x08121602)` with `+0x38` (states 1, 2, 4) or `+0x34` (states 0, 3, 5). `RoundedBox` draws spans through FillRect (vtable `+8`), and corners for radius > 1 through `0x08121264`, which writes horizontal lines (`0x08120890`) and pixels (`0x0812053C`) directly, not through FillRect |
| button icon (`icoChar`) | DrawIco `0x0811FDAC` | FillRect of the whole icon box with the button's colour, unless the layer byte is 1 (`0x0811FE1C..20`). This is P4's site |
| button text and secondText | DrawLabel `0x081178DC` | FillRect with the button's colour, unless `+0xC4` is set (set only for labels inside a picture, `0x081173F2`) or the layer is 1. The button parser `0x08126364` gives each label the button's colours. These are P4's other two sites |
| textView | DrawLabel `0x081178DC` | the same |
| container / screen | `0x0811C0C6` | FillRect with `+0x34`, or its background picture |

P4 (v3 research) cleared the icon and label fills for every button. That would not have been enough on its own: the button's own `RoundedBox` still paints first.

### 1.4 Redraw: the widget repaints itself alone (Verified). This decides feasibility

- **Per frame.** The render loop (`0x080F1C24`) has no sleep and is paced by the display flip. Each frame runs `0x081195A0`. Each widget's draw function first calls `ShouldDraw` `0x0811A27C`, which returns 1 if any of these holds, and clears `+0x73`:
  - the widget is on layer 1;
  - the global full-redraw flag `0x20002280` is set;
  - the widget's own dirty byte `+0x73` is set.
- **Containers repaint the background only when they are dirty themselves.** A container (`0x0811C0C6`) repaints its background and invalidates and draws all its children only when it is dirty itself. Otherwise each child decides alone.
- **Only the dirty rows are copied.** The flush (`0x081224B8`) copies only the dirty row ranges from the back buffer to the front buffer, or all 800 rows when the global flag is set.
- **A state change repaints only that widget.** Focus, press or a text change redraws the one widget, over whatever its own last drawing left in the back buffer. **The picture underneath is not redrawn first.** That works in stock only because every widget paints its own opaque background first.
- **Without that fill, stale pixels stay.** Example from the button draw: the frame is drawn only when its colour is not 0 (`local_4c != 0`). With `frameColor` none and `selectedFrameColor` set, the focus ring would stay after focus leaves. A label redrawn with new text would sit on top of the old text. The same text drawn again blends its edge pixels again, so it gets bolder with every redraw.
- **Full redraws already happen, back to front.** They draw everything from the picture upwards. Each one starts when `Manager+0x9C8` is set (`RequestRedrawAll` `0x08117DFC`, Manager = `*0x20002240`); the next frame turns that into the global flag. Three things trigger one:
  - a screen load;
  - `ReplaceScreenContent` `0x0811F408` (guidata `screenContent`);
  - **every picture that arrives** (`AddExternalImageContent` `0x0812959C` → `0x081296A4`).

  So a picture that finishes loading is drawn under the overlay, not over it.

**Conclusion:** skipping the fill alone would look right on first draw, but focus, press and text changes would leave stale pixels. It works if a see-through widget's own repaint is turned into a full redraw. That is P12.

---

## 2. The patches

**See-through colour** = any value with alpha byte 0 that is not 0: `0x00000001..0x00FFFFFF`, written `"#00RRGGBB"` with `RRGGBB ≠ 000000`. Use **`"#00000001"`**. `"#00000000"` keeps its stock meaning, a black fill.

| Patch | Site (file offset) | Old bytes | New bytes | What it does |
|---|---|---|---|---|
| **P10** | `0x08120C96` (`0x40C96`), FillRect entry | `2de9ff47` `push.w {r0-r3,r4-sl,lr}` | `39f0efbf` `b.w 0x0815AC78` | See-through colour: return at once, paint nothing. Any other colour: the original push, then back to `0x08120C9A` |
| **P11** | `0x08121602` (`0x41602`), RoundedBox entry | `2de9f04f` `push.w {r4-fp,lr}` | `39f045bb` `b.w 0x0815AC90` | The same for the button background, so its corner circles are skipped too |
| **P12** | `0x0811A294` (`0x3A294`), ShouldDraw dirty path | `90f87300` `ldrb.w r0,[r0,#0x73]` | `40f008bd` `b.w 0x0815ACA8` | Dirty widget, layer 0, no full redraw running, and `+0x34` or `+0x38` see-through: clear dirty, set `Manager+0x9C8`, return 0 (draw in the next frame, which is a full redraw). Every other case returns exactly what stock returns |
| **P9** | `0x0815AC78` (`0x7AC78`), 96 bytes | `__aeabi_ul2d` + `__aeabi_l2d` (libgcc) | the code below | The code for P10 to P12 |

P9 replaces code nothing calls (Verified, re-checked by verify_v4 on every run):
- In the whole code area there is no B, BL, B.W, Bcc(.W), CBZ or CBNZ of any form into `0x0815AC78..0x0815ACE3` from outside. The only target inside is `0x0815AC9E`, reached from within.
- No pointer word points into the range, and no MOVW builds its address.
- The code before it ends in `b 0x0815AAB0; nop`, so nothing can fall into it.
- The next function, `__aeabi_dmul` at `0x0815ACE4`, is unchanged; 12 stock bytes stay unused between.

P9 code:
```
C1  0815ac78: ldr.w  ip, [sp, #4]        ; FillRect colour (6th arg)
    0815ac7c: tst.w  ip, #0xff000000
    0815ac80: bne    C1go                ; alpha != 0: stock
    0815ac82: cmp.w  ip, #0
    0815ac86: bne    RET                 ; alpha 0, not 0: paint nothing
C1go0815ac88: push.w {r0-r3, r4-sl, lr}  ; the replaced instruction
    0815ac8c: b.w    0x08120c9a
C2  0815ac90: ldr.w  ip, [sp, #4]        ; RoundedBox colour (6th arg); same test
    ...       (same five instructions)
    0815aca0: push.w {r4-fp, lr}
    0815aca4: b.w    0x08121606
C3  0815aca8: ldrb.w r0, [r3, #0x73]     ; r3 = widget, r2 = 0 (as stock at 0x0811a294)
    0815acac: strb.w r2, [r3, #0x73]     ; clear dirty, as stock
    0815acb0: cbz    r0, RET             ; not dirty: 0
    0815acb2: ldr    r2, [r3, #0x34]     ; backgroundColor
    0815acb4: cbz    r2, C3b
    0815acb6: lsrs   r2, r2, #24
    0815acb8: beq    DEFER
C3b 0815acba: ldr    r2, [r3, #0x38]     ; activeBackgroundColor
    0815acbc: cbz    r2, RET
    0815acbe: lsrs   r2, r2, #24
    0815acc0: bne    RET                 ; opaque: return the dirty byte, as stock
DEFER0815acc2: ldr   r2, =0x20002240     ; &Manager
    0815acc4: ldr    r2, [r2]
    0815acc6: cbz    r2, RET             ; no Manager: draw as stock
    0815acc8: movs   r0, #1
    0815acca: strb.w r0, [r2, #0x9c8]    ; = RequestRedrawAll (0x08117dfc)
    0815acce: movs   r0, #0              ; do not draw now
RET 0815acd0: bx     lr
    0815acd2: nop
    0815acd4: .word  0x20002240
```

The stock `ShouldDraw` touches only r0, r2 and r3. C3 uses only those, so a caller that keeps a value in r1 or ip across the call (GCC's IPA register allocation allows that) is safe. The skip paths of C1 and C2 return before the push and touch only ip; the stock functions clobber every caller-saved register anyway.

---

## 3. Using it in gui_xml

```xml
<!-- picture first (it is drawn first in a full redraw) -->
<image ... />
<!-- see-through tap target with a focus ring -->
<button x=".." y=".." width=".." height=".." backgroundColor="#00000001" activeBackgroundColor="#00000001"
        frameColor="#00000000" selectedFrameColor="#FFF4B860" edgeRadius="14" onClick="..."/>
<!-- see-through text on the picture -->
<textView ... backgroundColor="#00000001" textColor="#FFFFFFFF" text="C"/>
```

- Put the picture before the widgets on top of it: a full redraw draws a container's children in list order, which is inferred to be document order.
- A pressed look still works: give an opaque `activeBackgroundColor`. The button covers the picture while pressed, and the full redraw restores the picture on release.
- `frameColor`, `selectedFrameColor`, `badgeColor` and `graphicElement` circles are **not** see-through-aware. A see-through value there paints black. Use `#00000000` for none, or an opaque colour.
- `edgeRadius` is fine (P11 skips the corner circles too).
- The `overtest` screen (src/ui.js) still sends `#00000000`. To try v4 it needs `#00000001` in its B and C lines (not changed here).

---

## 4. Checks (verify_v4.py, 35 of 35)

1. **Against v3.** Same length, version and ROMFS. The only bytes that differ are inside the four v4 sites and the header cksum. Undoing them gives v3 exactly. The five v3 patches are present and unchanged, and no site overlaps them. The vector table is untouched. Before the ROMFS, the image is stock except at the v3 and v4 sites.
2. **Disassembly.** All four sites: the stock bytes are as expected, and the new bytes disassemble (capstone) to exactly the listing above.
3. **The cave.** Dead in stock (as described in section 2); no fall-through into it. In v4 the only ways in are the three hooks. The next function is unchanged.
4. **Emulation (unicorn, on the v4 image itself):**
   - **P10 and P11.** See-through colours (`0x00000001`, `0x00FFFFFF`, `0x00123456`, `0x00000100`) return to the caller with sp and r0 to r3 untouched. 0 and opaque colours (`0x01000000`, `0xFF000000`, `0xFFFFFFFF`, `0x88000000`, `0xB0FFFFFF`, `0xFF0C0D11`) reach the stock code at +4 with the stock push on the stack.
   - **P12, the whole ShouldDraw run against stock.** The grid covers: layer 0 or 1 × global flag 0 or 1 × dirty 0 or 1 × 11 background colours × 4 active colours. Results:
     - Every case without a see-through colour, and every layer-1 or full-redraw case, returns exactly what stock returns and writes nothing else.
     - A dirty see-through widget returns 0 and sets `Manager+0x9C8`.
     - In every case the dirty byte is cleared, and r1, ip and sp are kept.
     - With a null Manager it behaves as stock.
5. **Pins.** `CODE_PATCHES.v4` in src/fwpatch.js = the v3 pins + exactly these four sites and bytes, in order. `FW_BUILDS.v4 = 'v4'`.
6. **Recovery, bootloader, folder.** The stock recovery and bootloader are unchanged (pinned sha256). `data/firmware/v4` holds only the image and its json.
7. **Every verify_v3 check run on v4** (which runs every verify_v2 check): 20 of 23 pass. The 3 that fail by design are those that look at the v3 sites only.

`npm test`: 25 of 25 pass.

---

## 5. Risks

- **Not tried on the device.** Everything above comes from static analysis and emulation of the patched functions. The redraw behaviour of a whole frame has not been run.
- **Cost of a change.** Each focus, press or text change on a see-through widget costs a full-screen redraw, one frame later. That is the same path every picture arrival already takes. If focus feels slow on such a page, this is why. A see-through widget that changes every frame (an animated or scrolling label, or a progress bar given a see-through background) makes every frame a full redraw. Do not give see-through backgrounds to animated widgets.
- **6-digit colours.** Any colour `0x00000001..0x00FFFFFF` used as a background or fill now paints nothing. In stock it painted opaque (RGB565 drops the alpha).
  - Our gui, the brain's gui_xml and the ROM `startup.xml` use only 8-digit colours. Their only alpha-0 value is `#00000000`, which is unchanged.
  - A gui written with 6-digit `#RRGGBB` colours would lose its backgrounds.
  - An internal firmware fill with such a constant would vanish too. None was found among the direct FillRect callers (they pass 0, `0xB0FFFFFF`, `0xFF…` values), but the virtual callers were not traced exhaustively.
- **An opaque widget under a see-through one.** If it repaints alone (for example a progress bar under a see-through button), it still covers the see-through widget until the next full redraw. That is stock z-order behaviour, not new.
- **The code cave.** If anything reached `__aeabi_ul2d` or `__aeabi_l2d` through a computed address that static analysis cannot see, it would now run P9's code. No such reference exists: no pointer word, no MOVW, no branch of any form. A 64-bit integer to double conversion is not used anywhere visible.
- **Recovery** is as for v2 and v3: a bad app is replaced through the bootloader menu with v3 served. The bootloader and recovery are never touched.

---

## 6. Install and revert (not done; for the owner)

Install:
1. Put `v4` in `data/brain/fw-patch`.
2. Restart the server. The running server loaded `src/fwpatch.js` before the `v4` pins existed, so it would treat `v4` as off.
3. Restart the remote on the dock. It downloads all three files; check the log for the gate passing with crc `0xb11fc2c5`.
4. Open the bootloader menu: hold POWER 15 s, press POWER + MUTE, then OK.

Two restarts within two minutes trip the crash guard. Then set `data/brain/mode` back to `ours`.

Revert: put `v3` back in `data/brain/fw-patch` and repeat steps 2 to 4.

What to check after install:
- **The see-through widgets.** The overtest screen with `#00000001` should show the picture behind B's tiles and behind C, with B's frames and C's text on top.
  - Move focus across B's tiles with the arrows: no focus ring should stay behind.
  - Press and hold a tile.
  - Change C's text through guidata, and check that no old text remains.
- **Focus delay.** Focus moves on a see-through page should not feel slower than on a normal page.
- **Normal screens.** Every normal screen should look exactly as on v3, since nothing in them is see-through.
