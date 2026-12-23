# Fonts, icons and other assets on the NEEO remote (TR2)

Research of 2026-12-14. Static analysis only: nothing was changed on the remote, the brain or the running server, and no firmware was served. Question: can the remote load more fonts or other assets stored on the remote itself, so our interface needs fewer downloaded pictures, and which icons does its built-in icon font hold?

Confidence labels as in `KNOWLEDGE.md`:
- **Verified:** read directly from the firmware files (extracted, parsed, rendered) or from our own logs.
- **Disassembly:** read from the code of `neeo_release.bin` 0.53.8; not run on the device.
- **Inferred:** a conclusion from the above, not tested.

Nothing in this file has been tried on the device. **Update 2026-12-15:** §10 describes the patched app image that was then built and checked offline (still not flashed), and answers the two open code questions of §7C.

## 1. Short answers

| Question | Answer |
|---|---|
| Where do the fonts live? | Inside the app image, in an eCos ROMFS at `/rom/fonts/`, as pre-rendered bitmap files (`<name>.font.gz`). No TTF is on the remote. The `file` and `size` attributes of `<font-style>` are ignored. |
| Can gui_xml name other fonts? | Yes, by name, but only files that exist in `/rom/fonts/`. There are eight, of which six are distinct. |
| Can the remote download fonts or asset packs? | No. It only ever requests gui_xml, guidata_xml, pictures, the firmware manifest and the three firmware images, and posts its log. |
| Can a picture come from the remote itself? | Yes, 16 built-in pictures by name (`contentId`, and by the code also a button's `image`). None is useful to us except perhaps the spinner. |
| Is the SPI flash usable for assets? | No. Only `appconfig.xml` and the three firmware images are written to it, and nothing reads fonts or pictures from it. |
| Which icons exist? | 83 glyphs at 58 px (`symbol`) and 21 at 30 px (`smallsymbol`). Contact sheet: `/tmp/claude-1000/s/195376567033/scratchpad/fw/icon-font.png`. Names in §4. |
| Could a patched firmware carry our own fonts and icons? | Technically yes, as a data-only change to the ROMFS (no code patch), with about 114 kB of room. Risk is moderate and the recovery path is good, but it is a firmware flash of a device that cannot be replaced. Not recommended yet. |

Three findings matter more than the fonts for cutting downloads (§6): the remote decodes **JPEG and PNG** as well as 4ZL; 4ZL has **other pixel formats** (3, 2 and 1 bytes a pixel); and there are native **`icon`**, **`graphicElement` Circle / Rectangle** and **`switch`** elements we do not use.

## 2. The firmware files

Fetched read-only from the brain (`GET :3000/1c5e991f04ecf55708298be91907df8894a0c38c/…`; on the brain they are in `/opt/tr2/`, dated 2019-02-01). Copies: `/tmp/claude-1000/s/195376567033/scratchpad/fw/img/`.

| File | Size | `cksum` of the file | Manifest | Version in header | Flash address |
|---|---|---|---|---|---|
| `neeo_release.bin` | 1 065 468 | `0x1e6eea06` | `crc` matches | 0.53.8 | `0x080E0000` |
| `recovery_release.bin` | 415 616 | `0xf78e7c6a` | `rcrc` matches | 1.1.14 | `0x08060000` |
| `bootloader_release.bin` | 253 952 | `0x4aa8d510` | `bcrc` matches | 1.1.2 | `0x08000000` |

**Image format (Verified).** A 12-byte header, little-endian: `u32` POSIX `cksum` of the payload, `u32` payload length, four version bytes (`00 35 08 00` = 0.53.8). The payload starts with the Cortex-M vector table. The manifest's CRC is the POSIX `cksum` of the whole file, header included. There is no signature. Both values can be recomputed with `cksum`.

**Size limit (Disassembly, `0x08108826`).** An image must end at or before `0x08200000`. The app may therefore be 1 179 648 bytes; it is 1 065 468, so **114 180 bytes are free**.

**Inside the app image (Verified).** An eCos ROMFS (magic `.moR`, name `ROMFS v1.0`) at file offset `0x8ce28`, 390 240 bytes, 31 nodes, mounted at `/rom`. Extracted to `/tmp/claude-1000/s/195376567033/scratchpad/fw/rom-neeo/`:

| Path | Stored | Unpacked | Note |
|---|---|---|---|
| `fonts/small.font.gz` | 13 876 | 23 534 | 16 px text |
| `fonts/normal.font.gz` | 17 540 | 35 704 | 23 px text |
| `fonts/normallight.font.gz` | 17 545 | 35 704 | **byte-identical to `normal`** |
| `fonts/large.font.gz` | 21 953 | 56 166 | 32 px text |
| `fonts/largelight.font.gz` | 21 958 | 56 166 | **byte-identical to `large`** |
| `fonts/xlargelight.font.gz` | 34 333 | 136 727 | 54 px text |
| `fonts/symbol.font.gz` | 51 543 | 259 218 | 58 px icons, 83 glyphs |
| `fonts/smallsymbol.font.gz` | 4 838 | 16 557 | 30 px icons, 21 glyphs |
| `images/` (16 files) | 159 k | | see §5 |
| `gui/startup.xml.gz` | 3 798 | 37 584 | the built-in first-time-setup interface |
| `jn.bin.gz` | 48 996 | 71 608 | firmware for the JN5168 radio |
| `Naneye_top_bitmap.bin.gz` | 4 411 | 32 298 | FPGA bitstream for the unused camera |

The recovery and bootloader images each have a small ROMFS of their own (boot logo, `normal.font.gz`, and in recovery the radio firmware).

**The SPI flash (Disassembly).** JFFS2 on `/dev/flash/0/0,0xFF0000`, mounted at `/flash`. The only paths in the app, recovery and bootloader are `/flash/appconfig.xml`, `/flash/image`, `/flash/recovery` and `/flash/bootloader` (the downloaded firmware, kept there for the bootloader to install).

## 3. Fonts

**How a font is found (Disassembly, `AddFontsFromXML` @ `0x081128b8`).** For every `<font-style name="X">` the firmware builds the path `/rom/fonts/` + `X` + `.font.gz`, checks that it exists and loads it under the name `X`. Only `name` is read: `file="fontlight.ttf"` and `size="23"` mean nothing to the remote. The folder is a constant in the code (`0x080f2060`). A name with `../` in it cannot leave the ROMFS (Inferred: eCos picks the filesystem from the path's prefix, and ROMFS has no way up past its root). `normal` is mandatory and is loaded first.

So gui_xml can use exactly these names, and already declares all of them: `small`, `normal`, `normallight`, `large`, `largelight`, `xlargelight`, `symbol`, `smallsymbol`.

**Facts that correct or settle `KNOWLEDGE.md`:**
- **There is no light and bold at 23 and 32 px.** `normallight` = `normal` and `largelight` = `large`, byte for byte. The remote has four text faces: 16, 23, 32 and 54 px, one weight each (a medium grotesque, close to Roboto Medium).
- **Text is ASCII only:** 95 glyphs, `0x20` to `0x7E`, in every text font. Anything else logs `Font: Requested char not available [XXXX]` and draws nothing; its width is taken from `_`. Our log has 20 × `[B7]` (the middle dot) and 10 × `[2026]` (the ellipsis). Each such error is posted to `/guilogger/tr2/error`, so a stray character also costs a request. Folding to ASCII (`clean()`) is required, not a precaution.
- **`#e028` exists**, but only in `symbol` (58 px), not in `smallsymbol`. The four `[E028]` errors of 2026-12-13 22:17 to 22:35 therefore fit a use with `icoFont="smallsymbol"`, and not the brain's power-off popup, which uses `symbol`. The note in §8g of `KNOWLEDGE.md` that the stock popup causes the message is not supported by the font file.
- **Previous and next track glyphs exist:** `#e03b` and `#e039`.

**The `.font` format (Verified by parsing and rendering all eight files; loader `GUIFont` @ `0x08123b1e`).** Big-endian.

| Offset | Type | Meaning |
|---|---|---|
| 0 | u16 | number of glyphs `n` |
| 2 | u16 | glyph height in rows (the same for every glyph) |
| 4 | u16 | nominal size (16, 23, 32, 54, 58, 30) |
| 6 | u16 | spacing unit: a space is 2 × this wide, a missing glyph 3 × |
| 8 | u16 | offset of the glyph index (20) |
| 10 | u32 | offset of the width table: one byte a glyph, so at most 255 px wide |
| 14 | u32 | offset of the kerning index: `n` × u16, `0xFFFF` = none |
| 18 | u16 | number of kerning triples (0 = no kerning; the code only tests it for zero) |
| index | `n` × (u16 code point, u32 offset) | offset into the bitmap data, which starts right after the kerning index |
| bitmaps | width × height bytes a glyph | 8-bit coverage, row by row; the colour comes from the element (`textColor`, `icoColor`) |
| after the width table | | kerning triples (first glyph index, second glyph index, signed adjust), grouped by first glyph; the kerning index holds each glyph's byte offset into them |

**Layout rules (Disassembly 2026-12-15: draw `0x08120f10`, measure `0x08123a24`, gap `0x0812399e`).** The stock bitmaps are cropped tight to the ink. A glyph advances by its width; between two characters the spacing unit is added, plus the pair's kerning adjust if there is one; a space is never drawn and advances 2 × the unit (its glyph is in the file with width 0). The fonts are found through a sorted map built at load, so the index order is free (the icon fonts are not sorted).

Text arrives as UTF-8 and code points are 16-bit, so a font may hold any code point up to `U+FFFF`. A loaded font is kept unpacked in RAM in one of the image slots (§8e of `KNOWLEDGE.md`): `symbol` takes one of the sixteen 300 000-byte slots and `xlargelight` one of the forty 139 000-byte slots, permanently.

Tools written for this (scratchpad, not in the project): `fw/tools/romfs.py` (extract a ROMFS), `fw/tools/font.py` (parse and draw a font), `fw/tools/mkfont.py` (TTF to `.font`, for the size estimates in §7C).

## 4. The icon font

Contact sheet of every glyph, labelled with its code point: **`/tmp/claude-1000/s/195376567033/scratchpad/fw/icon-font.png`** (the scratchpad is cleared on reboot; copy it if it should be kept).

The names below are NEEO's own, from the brain's web interface stylesheet (`:3200/eui/styles-*.css`), which maps class names to the same code points. That font has 156 glyphs (`e000` to `e09b`); the remote carries only the ones listed here. Use `#eXXX` in `icoChar`, as the brain does.

**`symbol`, 58 px, 83 glyphs** (bitmap 59 rows high):

| Code | Name | Code | Name | Code | Name |
|---|---|---|---|---|---|
| `#e003` | account | `#e037` | pause | `#e06a` | keypad |
| `#e005` | speaker, music | `#e038` | stop | `#e06b` | more |
| `#e006` | volume-down, volume-minus | `#e039` | next, next-track, skip-forward | `#e06d` | settings (three lines) |
| `#e007` | skip-seconds-backward | `#e03a` | forward, transport-forward | `#e06f` | menu |
| `#e008` | volume-up, volume-plus | `#e03b` | previous, skip-backward, previous-track | `#e071` | lightbulb, brightness |
| `#e00a` | plugin, accessory (brick) | `#e03c` | rec, record | `#e072` | shuffle |
| `#e00b` | hammer-2 | `#e03e` | reverse, backward, transport-backward | `#e073` | lamp, study |
| `#e00c` | action, script | `#e03f` | help, error, warning | `#e074` | cert-ce |
| `#e00d` | tv | `#e040` | degree | `#e076` | mute-off, volume-medium |
| `#e010` | projector | `#e043` | joystick-3 | `#e077` | mute-on, mute-onoff, mute-toggle |
| `#e011` | av-receiver, device | `#e046` | snorkel | `#e079` | information |
| `#e012` | tuner, wireless-router | `#e047` | pop-corn | `#e07a` | vod, movie-play (clapperboard) |
| `#e014` | sofa-1 | `#e048` | balloon | `#e084` | source-switch |
| `#e016` | bed | `#e049` | back | `#e085` | repeat |
| `#e018` | cursor-right | `#e04d` | library | `#e088` | house (home) |
| `#e019` | cursor-down, channel-down | `#e04e` | sofa-3 | `#e089` | navdown, chevron-down |
| `#e01a` | cursor-up, channel-up | `#e04f` | garage | `#e08a` | open, navup, chevron-up |
| `#e01b` | cursor-left | `#e051` | recordings, folder-media, my-recordings | `#e08b` | playall |
| `#e01d` | scenario | `#e056` | cert-weee | `#e08d` | skip-seconds-forward |
| `#e027` | dvd-player | `#e057` | cube, room | `#e08e` | snake |
| `#e028` | power-onoff-small | `#e059` | kitchen | `#e091` | apple-tv, device-apple-tv |
| `#e02a` | delete, remove | `#e05b` | beer | `#e092` | sonos, device-sonos |
| `#e02b` | restore | `#e05c` | coffee-cup-1 | `#e093` | shortcut (empty circle) |
| `#e032` | clima, thermostat, thermometer-medium | `#e05d` | pizza | `#e096` | recipe-default (ring, part filled) |
| `#e033` | navright, show-more, chevron-right-thick | `#e05e` | flower | `#e099` | upgrade |
| `#e034` | navleft, chevron-left-thick | `#e05f` | function dot (filled circle) | `#e09a` | power-onoff (large) |
| `#e035` | bomb, error, reset | `#e064` | cert-fcc | `#e09b` | previous-channel |
| `#e036` | play, play-pause-toggle | `#e069` | refresh |  |  |

**`smallsymbol`, 30 px, 21 glyphs** (bitmap 31 rows high). `#e086` and `#e08c` exist only here:

| Code | Name | Code | Name | Code | Name |
|---|---|---|---|---|---|
| `#e005` | speaker, music | `#e027` | dvd-player | `#e071` | lightbulb, brightness |
| `#e00d` | tv | `#e032` | clima, thermostat, thermometer-medium | `#e07a` | vod, movie-play (clapperboard) |
| `#e010` | projector | `#e033` | navright, show-more, chevron-right-thick | `#e086` | queue |
| `#e011` | av-receiver, device | `#e034` | navleft, chevron-left-thick | `#e08c` | close |
| `#e012` | tuner, wireless-router | `#e043` | joystick-3 | `#e08e` | snake |
| `#e018` | cursor-right | `#e05f` | function dot (filled circle) | `#e091` | apple-tv, device-apple-tv |
| `#e01b` | cursor-left | `#e06d` | settings (three lines) | `#e092` | sonos, device-sonos |

**Icons we asked about:**

| Wanted | 58 px (`symbol`) | 30 px (`smallsymbol`) |
|---|---|---|
| Power | `#e028` (small ring), `#e09a` (large) | none |
| Play / pause / stop | `#e036` / `#e037` / `#e038` (each in a circle), `#e08b` plain triangle | none |
| Next / previous track | `#e039` / `#e03b` (in a circle) | none |
| Forward / rewind | `#e03a` / `#e03e`; skip seconds `#e08d` / `#e007` | none |
| Shuffle / repeat | `#e072` / `#e085` | none |
| Queue | none | `#e086` |
| Volume up / down | `#e008` / `#e006` (speaker with + / −) | none |
| Volume / mute | `#e076` / `#e077` | none |
| Light bulb | `#e071`; lamp `#e073` | `#e071` |
| Speaker | `#e005`; Sonos `#e092` | `#e005`; `#e092` |
| TV | `#e00d`; Apple TV `#e091`; video `#e07a` | all three |
| Home | `#e088` (house) | none |
| Back | `#e034` chevron, `#e049` arrow, `#e09b` return | `#e034` |
| Chevrons | `#e033` `#e034` thick; `#e089` `#e08a` down / up; `#e018`–`#e01b` thin | `#e033` `#e034`, `#e018` `#e01b` |
| Settings / menu | `#e06d` (three lines), `#e06b` (three dots), `#e06f` ("MENU") | `#e06d` |
| Apps | `#e06a` (keypad) or `#e00a` (brick) at best | none |
| Close | `#e02a` (in a circle) | `#e08c` |
| Refresh | `#e069`, `#e02b`, `#e099` | none |
| Info / warning | `#e079` / `#e03f` | none |
| Rooms | sofa `#e04e`, armchair `#e014`, bed `#e016`, garage `#e04f`, kitchen `#e059` | none |
| Filled / empty circle | `#e05f` / `#e093` | `#e05f` |
| **Camera, bell, check mark, plain plus, plain minus, cog** | **none** | **none** |

The source font does have a camera (`e050`), webcam (`e02f`), CCTV (`e015`), door (`e017`), check mark (`e02c`), plus (`e029`, `e060`), minus (`e061`), home (`e06e`), search (`e01c`), heart (`e026`), star (`e01f`), alarm clock (`e055`) and a settings glyph (`e08f`), but they were left out of the remote's file.

**Limits.** Two sizes only, and the icons are a thin outline style (Streamline), which does not match Lucide at stroke 2. The glyph sits in a box 58 (or 30) px wide; the colour is free (`icoColor`, `activeIcoColor`), one colour a glyph.

## 5. gui_xml: every element and attribute found

**In the brain's own gui_xml (Verified, `data/brain/last-brain-gui.xml`):**

| Element | Attributes used there |
|---|---|
| `appConfig` | `neeolink powerSaveTimeout projectId` |
| `button` | `x y width height alignment edgeRadius font text textColor activeTextColor backgroundColor activeBackgroundColor frameColor icoFont icoChar icoColor activeIcoColor image imageX placeholderText placeholderTextColor onClick onLongPress` |
| `chargingIcon` | `id x y width height backgroundColor foregroundColor animationNumber` |
| `font-style` | `name file size` |
| `graphicElement` | `type x y width elementColor` |
| `guiClock` | `x y width height alignment font text clockType backgroundColor foregroundColor` |
| `guiConfig` | `startScreenId backgroundGradientColorTop backgroundGradientColorBottom dotColor dotActiveColor dotDistance dotRadius dotYPos listAccelerationFactor listDampingFactor touchRegionModificator volumePopupTimeout` |
| `header` | `height backgroundColor` |
| `image` | `id x y contentId hidden activeFrame animationTime backgroundColor placeholderText` |
| `key` | `id code longPressDelay repeat onPress onRelease onLongPress onLongPressRepeat` |
| `loader` | `id x y` |
| `message` | `x y width height alignment font text textColor backgroundColor` |
| `popupStyle` | `id x y width height backgroundColor edgeRadius locked` |
| `progressBar` | `id x y width height value progressBarColor backgroundColor frameColor` |
| `screen` | `id type x y width height layer source collection backgroundColor frameColor textColor elementWidth elementHeight verticalOffset onLoad onUnload onSlideToLeft onSlideToRight` |
| `textView` | `id x y width height alignment font text textColor backgroundColor icoColor hidden` |
| also | `doc`, `keypadMapping`, `font-styles`, `row` (no attributes) |

**In the firmware's parser, beyond that (Disassembly: attribute names grouped by the function that reads them):**

| Parser (address) | Names it reads |
|---|---|
| Element dispatch (`0x0811427c`) | `textView graphicElement message button switch scrollBar chargingIcon progressBar icon`; elsewhere `image guiClock loader header screen overlay` |
| Screen (`0x081133cc`) | types `Custom`, `Grid`, `Clone`, **`FastList`**; `elementWidth elementHeight verticalOffset splitLineColor overscrollColor overscrollBottomColor overscrollHeight scrollIndicatorColor overscrollIcon overscrollIconColor overscrollIconFont loadingImage onPullDown isMarkedItemCallback source onSlideToLeft onSlideToRight onSlideToDown onLoad onUnload backgroundColor collection layer slideTolerance` |
| Button (`0x08126364`) | the list above plus **`secondText imageHeight imageY image_x image_y verticalPadding selectedFrameColor badgeColor badgeRadius badgeAlignment onRelease onPress onLongPressRepeat`** |
| **`icon`** (`0x0811ff18`) | `icoChar icoFont` (default `symbol`) `textColor backgroundColor` |
| **`graphicElement`** (`0x08136114`) | types `HLine`, `VLine`, **`Rectangle`**, **`Circle`**; `elementColor radius edgeRadius hidden` |
| **`switch`** (`0x0811ca0c`) | `state switchColor activeSwitchColor onIcoChar offIcoChar onIcoColor offIcoColor icoFont icoColor activeIcoColor selectedFrameColor frameColor backgroundColor textColor activeTextColor font onClick onPress onRelease onLongPress onLongPressRepeat onValueChange` |
| Slider (`0x081245bc`, element name not identified) | `barColor inactiveBarColor minValue maxValue frameColor selectedFrameColor onValueChange onClick onPress onRelease` |
| Button variants (`0x0811d3dc`, `0x0811ecfc`) | `active` (`true` / `false`); `description descriptionFont descriptionColor` |
| Text base (`0x08117abc`) | `font textColor backgroundColor frameColor alignment hidden` |
| `image` (`0x08125524`) | `contentId placeholder placeholderText placeholderTextColor font backgroundColor animationTime activeFrame hidden` |
| `guiClock` (`0x08128de8`) | `clockType` (also `uptime`) `foregroundColor backgroundColor font alignment onClick onPress onRelease` |
| `chargingIcon`, `loader` | `foregroundColor backgroundColor animationNumber`; `loadingProgress color` |
| List content (`0x08115dcc`) | `listItem listHeader listPanel listButton toggleListButton`; `parent previous next listLength listOffset title status` |
| `guiConfig` | also `scrollingDuration logToUart logUserAction` |
| `key` | `repeat longPressDelay` |
| Transitions by name | `SLIDE_RIGHT SLIDE_LEFT MIN_OVERLAY_UP OVERLAY_DOWN` (the built-in `startup.xml` writes `ChangeScreen('x','SLIDE_RIGHT')`) |
| `tr2.*` variables | `battery_percentage battery_state not_charging startCharging chargingIconDone wifi_rssi wifi_rssi_state wifi_icon_hidden 6lowpan_rssi_state appversion jn5168version deviceserial fw_dl_hidden integrity_tr2_screen_text loading_screen_xml` |

**No path or scheme for assets.** There is no `res://`, `file:` or `flash:` and no font attribute other than the style name. A picture is named in one of two ways:
- `contentId="<name>"` on `<image>`: one of the built-in pictures.
- `image="<relative URL>"` on a button: fetched from the brain. `GetImageContent` (@ `0x08129304`) looks the name up among the built-in pictures first, then in the download cache, and only then asks for a download, so a built-in name should also work in a button's `image` (Disassembly, not tested).

**Built-in pictures (Verified, `/rom/images/`).** The name is the file name, as in `contentId="bootlogo.png"` and `contentId="app_store_badge.png.gz"`.

| Name | Size | What |
|---|---|---|
| `bg-dithered.jpg.gz` | 480×800 | the stock page background |
| `spinner-white-plain.png.gz` | 1178×62 | 19 frames of the loading spinner |
| `batteryicon_set.png` | 410×16 | battery states (frames) |
| `switch.png`, `slider.png` | 142×37, 35×35 | artwork of the native switch and slider knob |
| `sonos-placeholder-small.png`, `-medium.jpg`, `-big.jpg` | 80×80, 215×215, 480×480 | cover placeholders |
| `bootlogo.png`, `brainbuttonpress.png`, `app_store_badge.png.gz`, `google_play_badge.png.gz` | | setup screens |
| `wifiIcon.png`, `6lowpanIcon.png`, `chargingicon.png`, `download.png` | | status bar |

The list is fixed in the code (`LoadInternalImages`), one call a file.

## 6. Does the remote fetch or store anything else?

**No (Verified against the log, Disassembly for the code).** In `data/brain/remote.log` (about 6 400 requests since 2026-12-13) the remote asked only for: `gui_xml`, `guidata_xml`, pictures (`neeo/c/…`, `neeo/art/…`, `v1/imagecache/…`), `checkAirkey`, the firmware manifest, and posted `/guilogger/tr2/{info,error,exception}`. The firmware's own URL strings add only `/shorturl/`, `/projects/home/tr2/zero_conf_xml`, `/tr2firmware/neeo.xml?a` (the manifest over the radio) and the three `.bin` files. There is no theme, icon-set or resource-bundle request, and no code that writes a downloaded picture to `/flash`. Pictures live in RAM only and are gone after a restart.

**Three things found on the way that reduce downloads without touching the firmware. All Disassembly, none tested:**

1. **The remote decodes JPEG and PNG, not only 4ZL.** Every downloaded picture goes through one function (`CreateImageContent` @ `0x08119cb8`, called from `IdentifyAndCreateImageContent`) that looks at the first bytes: `89 50 4E 47` PNG (libpng), `FF D8` JPEG (a small decoder, class `uJPEG`, so expect baseline JPEG only), `4ZL\0` LZ4. The stock background and the Sonos placeholders are JPEGs decoded by the same code. A 448×336 camera still is about 150 kB as 4ZL and 20 to 30 kB as JPEG; a 300×300 cover 100 to 190 kB against 15 to 25 kB. Decoding costs CPU time on the remote instead of Wi-Fi time; which is faster has to be measured. A JPEG becomes 3 bytes a pixel in memory (no alpha), so it also needs a smaller slot than 4ZL's 4 bytes.
2. **4ZL has a pixel-format byte.** Header byte 13 selects the format and the decoder checks `width × height × bytes` against the raw size, with bytes per pixel `4, 3, 2, 2, 2, 2, 2, 2, 2, 1` for formats 0 to 9 (table @ `0x081d66fc`). We send format 0 (BGRA). Format 1 is 3 bytes without alpha, the same in-memory format a JPEG or an opaque PNG gets, so it is very likely drawn correctly; formats 2 to 8 are 16-bit (formats 3, 4, 6, 7 with alpha, 2, 5, 8 without) and 9 is one byte with alpha. Which 16-bit layout each number means was not worked out. Two bytes a pixel would halve every picture's slot: a 448×80 row would need 71 680 bytes instead of 143 360, and a 300×300 cover 180 000 instead of 360 000.
3. **Header byte 12 is a frame count.** A picture may be a horizontal strip of frames (its width must divide evenly), shown one at a time with `activeFrame` on `<image>`, as the battery icon is. One download could then hold both faces of a control.

And native elements we do not use yet: **`icon`** (a glyph without a button), **`graphicElement type="Circle"` and `"Rectangle"`** with `radius` / `edgeRadius` (round buttons and a rounded focus ring without pictures), **`switch`** with on and off glyphs, `secondText` and `badge…` on buttons, and the `FastList` screen type with `listItem` rows (a native scrolling list).

## 7. The options

### A. Use the built-in icon font natively: yes, no risk

- **What:** `icoFont` / `icoChar` on a button, exactly as the brain's own screens do, or the `icon` element. Tint with `icoColor` and `activeIcoColor`.
- **Good candidates:** the header back arrow (already native), previous / play / pause / next (`#e03b #e036 #e037 #e039`), shuffle, repeat, queue, volume and mute, power, TV, Apple TV, Sonos, bulb, lamp, house, sofa, refresh, close, chevrons, info and warning.
- **Not covered:** camera, bell, check mark, plain plus and minus, a cog. Those stay pictures or become words.
- **Cost:** the look. Thin Streamline outlines in a circle are not Lucide, and there are only two sizes (58 and 30 px, with just 21 glyphs at 30). A 104 px amber play circle would be a native round shape (`graphicElement` Circle, untested) with a 58 px glyph in it.
- **Effort:** small. Each icon-only picture button replaced saves one download a screen. A glyph cannot change through a variable as far as is known (`icoChar` is read when the element is built), so play / pause would rebuild its area, or use two elements with `hidden="[[…]]"`.
- **Risk:** none to the device. A code point missing from the chosen font draws nothing and posts an error to the log; check against §4.

### B. Add fonts or assets without a firmware change: not possible

There is no mechanism. Fonts come only from `/rom/fonts/` inside the app image; built-in pictures are a fixed list; nothing is downloaded to flash. The useful no-firmware routes are the three leads in §6 (JPEG, smaller 4ZL formats, frame strips) and the unused native elements.

### C. A patched app image with our own fonts and icons: possible, moderate risk, not recommended now

**What it would be.** No code change. Fonts are found by name, so adding `/rom/fonts/geist18.font.gz` and declaring `<font-style name="geist18"/>` in gui_xml is enough. The work is rebuilding the ROMFS inside `neeo_release.bin`, fixing the header (`cksum` and length), and serving the file with a manifest whose `<crc>` is the new file's `cksum`.

**Space.** 114 180 bytes are free after the image. The ROMFS sits in the middle of the image (other data follows it), so it cannot simply grow; the choices are:
- rebuild it in place within its 390 240 bytes, replacing files we never show (the two store badges, 17 kB; the Sonos placeholders, 25 kB; `xlargelight` if unused, 34 kB), or
- keep it in place and point new directory entries at file data appended after the image (ROMFS offsets are relative to its start; whether eCos checks them against the filesystem size must be read from the code first).

Moving the whole ROMFS to the end does not fit (390 kB into 114 kB), although only one pointer refers to it (`0x0810af08`).

**What fits (measured with `mkfont.py`, ASCII, no kerning):**

| Font | Unpacked | gzip |
|---|---|---|
| Geist SemiBold 15 / 18 / 22 / 28 | 17.5 / 24.9 / 36.0 / 57.2 kB | 5.3 / 6.8 / 8.5 / 11.1 kB |
| Geist Mono 18 | 27.0 kB | 7.0 kB |
| Bricolage Bold 28 | 51.9 kB | 12.1 kB |
| 40 Lucide icons at 32 px (estimate) | 41 kB | about 8 kB |

The whole type scale plus a Lucide icon set at two sizes is about 70 kB compressed, so it fits. Each loaded font also takes a RAM slot for good (the 32 768 or 65 536-byte classes at these sizes, of which there are 500 and 160). The missing Streamline glyphs could be restored the same way from the brain's `streamline-app-selection.woff`.

**How the remote takes a firmware (Disassembly, `CheckIntegrity` @ `0x080f6784`).** After connecting it fetches the manifest. If the manifest's version equals its own, it compares the `cksum` of all three installed images (app at `0x080E0000`, recovery at `0x08060000`, bootloader at `0x08000000`) with `crc`, `rcrc` and `bcrc`. On any mismatch it logs "Invalid firmware images, starting download", downloads all three files, checks them, writes them to `/flash/image`, `/flash/recovery` and `/flash/bootloader`, and restarts; the bootloader then installs the app ("Firmware update pending"). So a patched image is delivered by a manifest with the **same version and a different `crc`**, and reverted the same way by the stock manifest. (A different version goes through the separate upgrade path, driven by `tr2version` in guidata.)

**Risks, in order of seriousness:**
1. **The running app itself rewrites the recovery and the bootloader** when their installed CRC differs from the manifest (`Programmed Recovery`, `Programmed Bootloader`, same function). A manifest with a wrong `rcrc` or `bcrc` would make the remote flash its bootloader, the one step that can brick it (power loss or a bad file during the write, and only SWD gets it back). A patched manifest must pass the brain's `rcrc`, `bcrc` and both file paths through untouched and change `crc` and `<f>` only. This is the main reason for caution: a bug in our manifest code is enough.
2. **A patched app that passes its CRC but crashes early** (a malformed font or ROMFS). The bootloader checks only the CRC, so it would start it every time. The way out is the bootloader's key combination (§3 of `KNOWLEDGE.md`: hold power 15 s, then power and mute): its menu offers "Press OK to reinstall latest firmware" (from `/flash/image`, which would be the same patched file, so no help), "Press MENU to enter recovery mode", "Press BACK to reboot". Recovery is a separate image with its own Wi-Fi and radio code; it finds a brain, downloads the manifest and all three images from it and installs them. With our server relaying the stock files, or with the real brain, that restores stock. This path is Reported, never exercised here, and may need the re-pairing step ("press the button on the Brain for 8 seconds").
3. **Flip-flopping.** Whenever the remote sees the stock manifest (our server in `relay` mode, the fallback when our build fails, or the real brain directly after a re-pair) it will find its app "invalid" and reinstall stock by itself. The remote can also ask for the manifest over the radio (`/tr2firmware/neeo.xml?a`), which only the real brain answers. A lasting patch would therefore also need the brain's own copies in `/opt/tr2/` replaced, which is a change on the brain. Harmless, but each flip is a full firmware flash on the dock.
4. **Flash wear and battery.** The bootloader asks for the dock and refuses on low battery; an install takes minutes.
5. **Gui_xml tied to the firmware.** A gui_xml naming `geist18` on a stock remote: the font is logged as missing and the style is not registered. What an element does with an unknown style name was not traced; it must be read from the code before relying on it.

**Never the bootloader.** Nothing in this option changes `bootloader_release.bin` or `recovery_release.bin`; they must be served byte-identical with their stock CRCs.

**Effort.** Two to three days: a ROMFS builder that reproduces the stock one byte for byte first (the proof that the format is understood), the font converter with kerning, an offline check that re-parses the patched image with the same tools, manifest handling in `src/brain.js` with a hard check that `rcrc`/`bcrc` equal the brain's, then one supervised flash and one supervised revert.

**Is it realistic?** Yes technically; the format is fully understood and no code is patched. It would let most text cards (titles, list rows, labels, values) and all icons be native, which is the bulk of our pictures. But it puts an irreplaceable device through firmware flashes for a visual gain, and the recovery path has never been tried. It should wait until options A and the §6 leads have been used and measured, and until the recovery procedure has been exercised once on purpose with stock firmware.

### D. Assets on the SPI flash: not possible without new code

The JFFS2 filesystem is large (16 MB, about 1.7 MB used by the three firmware files) and writable, but the app writes only `appconfig.xml` and the firmware files to it, by fixed names, and reads fonts and pictures only from `/rom`. No request, push message or gui_xml attribute writes a file. Using it would need new code in the app (a downloader and a second font folder), which is a real firmware modification, far beyond option C's data swap. Verdict: no.

## 8. Recommendation

1. **Now, no risk:** use the stock glyphs where the style can take them (option A), starting with one screen to judge the look on the device: Now playing's previous / next, the queue's shuffle / repeat, the header controls. Keep `clean()` and check every `icoChar` against §4 (`smallsymbol` has 21 glyphs only).
2. **Next, biggest saving, firmware untouched:** test the three leads of §6 one at a time behind option words, on a screen that can be left with BACK:
   - a camera still and a cover served as **baseline JPEG** (compare the log's delivery times with 4ZL, and look for `JPEG: Error…` in the guilogger);
   - a 4ZL in **format 1** (3 bytes, opaque pictures), then format 2 (2 bytes) to learn its layout;
   - `graphicElement type="Circle"` and `"Rectangle"`, and the `icon` element, on a test screen.
3. **Correct `KNOWLEDGE.md`** on the four points in §3 (light = bold at 23 and 32 px, ASCII only, `#e028`, previous / next glyphs) and add JPEG support to §3 and §8e.
4. **Keep option C in reserve.** Before ever using it: read the two open code questions (ROMFS offset checks, unknown font-style name), rebuild the stock image byte for byte offline, and rehearse the bootloader menu and recovery with stock firmware.
5. **Drop option D.**

## 9. Where things are

**Since 2026-12-15 the durable copies are in the project** (see §10): the three stock images and the manifest in `data/firmware/stock/`, the contact sheets, the extracted ROMFS and the brain's stylesheet in `data/firmware/research/`, and the tools in `tools/fw/` (`thumbdis.py`, `xref.py`, `fn.py`, `attrs.py`, `font.py`; `romfs.py` and `mkfont.py` were replaced by `neeofw.py` and `neeofont.py`). The original research workspace was under `/tmp/claude-1000/s/195376567033/scratchpad/fw/` (cleared on reboot):

| Path | What |
|---|---|
| `img/` | the three firmware files and `neeo.xml`, as served by the brain |
| `rom-neeo/`, `rom-recovery/`, `rom-bootloader/` | the extracted ROMFS of each image (fonts unpacked next to the `.gz`) |
| `icon-font.png` | contact sheet of both icon fonts |
| `symbol-sheet.png`, `smallsymbol-sheet.png`, `text-normal-sheet.png` | single sheets |
| `tools/romfs.py`, `font.py`, `mkfont.py` | extractor, font parser and renderer, TTF converter (proof of concept) |
| `tools/thumbdis.py`, `xref.py`, `fn.py`, `attrs.py` | disassembly helpers (image base `0x080E0000`, file offset 0 = the 12-byte header) |
| `poc/` | Geist, Geist Mono and Bricolage converted to `.font` for the size table |
| `brainweb/eui.css` | the brain's stylesheet, source of the glyph names |

## 10. PoC: a patched app image with our fonts and icons (built 2026-12-15, NOT flashed)

The owner asked for the proof of concept of option C. It is built, checked offline and wired into the server behind a switch that is **off**. The remote has not been offered it; nothing below has run on the device.

### 10.1 What it is

`data/firmware/poc/neeo_release.bin`: the stock 0.53.8 app image with a different `/rom/fonts` folder. **No code byte differs.** Same length (1 065 468), same version bytes, the ROMFS at the same place; outside the ROMFS only the 4-byte header cksum differs. Manifest crc `0xe3ab125e` (stock `0x1e6eea06`).

| In `/rom/fonts` | What | Stored | In RAM when declared (slot class) |
|---|---|---|---|
| `geist15` | Geist Medium 15, ASCII 0x20-0x7E | 5 481 | 13 726 (32 768) |
| `geist18` | Geist SemiBold 18 | 6 901 | 19 383 (32 768) |
| `geist22` | Geist SemiBold 22 | 8 547 | 27 779 (32 768) |
| `brico28` | Bricolage Bold 28 | 12 141 | 42 923 (65 536) |
| `ico28` | 38 Lucide icons at 28 px, `#e100` to `#e125` | 5 977 | 31 218 (32 768) |
| `ico40` | the first 12 of them at 40 px (`#e100` to `#e10b`) | 2 391 | 19 808 (32 768) |
| `disc` | solid discs: `#e200` 72 px, `#e201` 104 px | 1 404 | 18 518 (32 768) |
| `symbol` (rebuilt) | 60 of its 83 glyphs redrawn with Lucide, same cells | 45 982 (was 51 543) | 259 218, unchanged |
| `smallsymbol` (rebuilt) | 18 of its 21 glyphs redrawn | 4 450 (was 4 838) | 16 557, unchanged |
| `normallight`, `largelight` | now hard links to `normal` and `large` | 0 (were 17 545 and 21 958) | unchanged |

- **Where the room came from.** `normallight` and `largelight` unpack to exactly the bytes of `normal` and `large` (asserted at build time), so their directory entries now name the same node (a hard link, which eCos mkromfs itself produces; nlink 2). That frees 39.5 kB; the redrawn `symbol` compresses 5.6 kB better. Nothing is appended, nothing stock is removed, every stock path still opens, and 2 176 bytes of the ROMFS are still free. The 114 180 bytes after the image are untouched.
- **Icon names** (`tools/fw/glyphs.mjs`, order = code point from `#e100`): play pause prev next rew fwd plus minus check x power cog | bell camera music library light tv apps queue speaker home scene shuffle repeat vol- vol+ mute refresh back right up down sun clear playing bellring offline. Lucide, stroke 2 on the 24 grid, transport filled, as `src/cards.js` draws them. `src/fwfont.js` `fwGlyph(name, font)` gives the code.
- **Text metrics.** Box = px + 2 rows, baseline at 0.8 of it (the stock faces' proportions). Spacing unit 1; each bitmap keeps its side bearings (width = advance - 1), so no pair kerning is needed. The space gets the TTF's width through one closed kerning list after glyph 0 (the space): triples `(0, j, k)` for every glyph `j`, then `(0xFF, 0xFF, 0)`, so the firmware's scan always finds its pair and stops. Glyphs whose ink is wider than that are 1 px wider than true (37 to 64 px over a whole font).
- **Redrawn stock glyphs** (`tools/fw/redraw.mjs` holds the map). The files keep their length, header, index, width table and kerning; only bitmap bytes of the mapped glyphs change, each drawn inside its stock cell and centred on the stock ink box, so widths, advance and baseline are stock. Stroke = 2/24 of the font size (4.8 px at 58, 2.5 px at 30); seven glyphs had to shrink to fit their cell (`#e028` power to 0.70, `#e06b`, `#e03f`, `#e079`, `#e059`, `#e05d`, `#e076`). Transport `#e036` to `#e03e` and `#e08b` are solid without a ring. `#e06d` (three lines, used as Settings) is now a cog. Left stock on purpose: certification marks (`#e056 #e064 #e074`), MENU, keypad, degree, the dots and rings (`#e05f #e093 #e096`), skip-seconds, and a dozen with no good Lucide match. This changes the look of the **stock** interface too (relay mode, Settings, the power-off popup).
- **Previews:** `data/firmware/previews/fw-new-fonts.png` (the new fonts laid out with the firmware's own rules) and `fw-icons-before-after.png` (every redrawn glyph, stock next to new). Copies in `/tmp/claude-1000/s/195376567033/scratchpad/build/previews/`.

### 10.2 The two open code questions (Disassembly, 0.53.8)

1. **Does eCos ROMFS check offsets against the filesystem size? No.** The fstab entry is at `0x081e3dec` (mount `0x08138d1c`, open `0x08138e6c`, opendir `0x08138eec`, stat `0x08138f84`). `romfs_mount` checks the magic and that the node count is not zero, and nothing else; the size field (header + 8) is never read. `find_entry` (`0x08138d88`) walks a directory through the `next` offsets and turns an entry's node number into `header + 32 + 32 × n` without checking it against the node count. The read function (`0x08138c7c`) copies from `header + node.offset + position`, limited only by the node's size. So data appended after the image **would** be readable. The PoC does not need it: everything stays inside the stock ROMFS bytes.
   Also found: the mount is `mount("0x0816CE28", "/rom", "romfs")` at `0x0810aed8`; the ROMFS blob is 390 230 bytes (the size field says 390 240) and other data follows it directly, so it cannot grow in place; node padding is the text `<%6d>` of the node number.
2. **How does a style name become a file, and what does an unknown name do?** `AddFontsFromXML` (`0x081128b8`): for each `<font-style name="X">` not yet loaded, path = `/rom/fonts/` + X + `.font.gz`; if the file is missing it logs `Font: X doesn't exist` and goes on; else it loads it (`GUIFont` `0x08123bfc`) and logs `Font: add X to container`. A font already loaded is skipped, so fonts stay loaded across reloads. An element asks `GetFont` (`0x081127d8`, 18 callers): an empty or **unknown name returns the default font `normal`** (`0x08112790`). So a gui_xml that names `geist22` on a stock remote draws that text in `normal`; an `icoFont` that does not exist draws nothing and logs `Requested char not available` once per glyph. No crash by this code; not tried.
   A file is taken as gzip by its `.gz` name (`0x081281ec`) and its unpacked size is read from the last four bytes (`0x08128234`); the new files have the same gzip header shape as the stock ones.

**The bootloader question, read again (`CheckIntegrity` `0x080f6784`).** Before any download the app compares all three installed images with the manifest (`0x08108004`); our log has `FW checked, everything is ok.`, so the remote's recovery and bootloader are the brain's stock files. After a download it writes the three files to `/flash`, then decides whether to program recovery and bootloader itself: recovery by **version** (`0x081083f8`: the downloaded header's version against the installed image at `0x08060000`), bootloader by **CRC** (`0x08107b64`: the cksum of the installed bytes at `0x08000000` against the downloaded file's header). Only if one of the two differs does it log `Image Version`, show "flashing images..." and program **both** (`Programmed Recovery`, `Programmed Bootloader`). With byte-identical stock files both compare equal and that branch is skipped. This is the reason the server never serves those two files from anywhere but the brain and compares them bit for bit.

### 10.3 Checks passed (all offline)

- **Gate A, format proven:** `python3 tools/fw/rebuild_stock.py data/firmware/stock/*.bin` parses each stock image, forgets every offset and node number, lays the ROMFS out again and rebuilds the image: **byte-identical for all three** (app `0x1e6eea06`, recovery `0xf78e7c6a`, bootloader `0x4aa8d510`, same sha256). The recovery and bootloader were only read for this; they are never rebuilt for serving.
- **`python3 tools/fw/verify_poc.py`: 34 of 34.** Header cksum and length; version bytes; file cksum by our code = `cksum(1)`; same length; fits the slot (114 180 B free); every byte before and after the ROMFS stock; vector table untouched; strict re-parse; no overlap, all inside the stock ROMFS bytes; canonical mkromfs layout; zero padding; `.` and `..`; all 27 stock paths present; exactly 7 new paths; a second, independent eCos-style lookup finds every path; 23 stock files byte-identical and the 4 intended ones different; the two links share a node and unpack to the stock bytes; all 15 fonts parse with the firmware-layout parser; `symbol`/`smallsymbol` differ only in the mapped bitmaps; the new text fonts are complete ASCII with the closed kerning list. It writes `data/firmware/poc/verify.json`, which names the verified file's sha256; the server refuses any other file.
- **`npm test` (`test/fwpatch.test.mjs`): 17 of 17**, including a deliberately wrong `rcrc`, a wrong `bcrc`, the two swapped, another version, changed paths, one flipped bit in the recovery or bootloader, a patched image with a changed code byte, and the brain's bytes changing mid-relay.
- **On the running server, switch off:** manifest and the three files fetched through `:3000` are byte-identical (body and headers, the Date line aside) to the brain's and to the server before the change. With `?zzfwpatch=1` from this machine: the manifest differs from the brain's only inside `<crc>`, the app is the patched file, recovery and bootloader are the brain's.

### 10.4 Server wiring (`src/fwpatch.js`, `src/brain.js`)

- **Switch: `data/brain/fw-patch`, holding the word `on`.** Anything else or no file = off. It is `off`. Read on every request, no restart.
- Off: the four firmware paths are relayed as always; none of the new code runs.
- On, for each GET of `/<hash>/neeo.xml`, `neeo_release.bin`, `recovery_release.bin`, `bootloader_release.bin`: `fwGate` fetches the brain's manifest and all three files and requires: the manifest in exactly the known form; version 0.53.8; `rcrc` `0xf78e7c6a`; `bcrc` `0x4aa8d510`; the brain's app crc stock; all paths in one folder; recovery and bootloader bytes stock by size, cksum and sha256; the patched image stock outside its ROMFS, right header, verified by `verify.json`. Then the manifest sent is the brain's own bytes with only the text in `<crc>` replaced (same length), the app is the patched file (same length), and recovery and bootloader are **relayed from the brain** and compared with the checked bytes on the way through. The brain's response headers are passed on unchanged.
- **Any failure: `FW-PATCH REFUSED …` in `data/brain/remote.log` and the brain's stock manifest and files, untouched.** A mismatch discovered mid-relay answers 502.
- From this machine only: `curl 'http://127.0.0.1:3000/<hash>/neeo.xml?zzfwpatch=1'` shows what the remote would get.
- **Test screen:** option word `fwfont` in `data/brain/ui-options` (off) declares the seven font styles and adds the static screen `zfwfont` (`src/fwfont.js`): the four text faces next to stock `normal`, all `ico28` and `ico40` glyphs, the discs, one disc with a glyph on top, four redrawn stock glyphs. Hold HOME on Home to open it; BACK or HOME leaves. With `fwfont` the remote loads all seven fonts (six 32 768-byte slots, one 65 536). Without the word, gui_xml is unchanged (checked: the output with the word minus the three additions equals the output without).

### 10.5 Supervised flash (the owner present; nothing here has been done)

Before: `cd ~/www/neeo && python3 tools/fw/rebuild_stock.py data/firmware/stock/*.bin && python3 tools/fw/verify_poc.py && npm test`, and the `?zzfwpatch=1` preview above. (`build_poc.py` rebuilds the image; run `verify_poc.py` after it or the server refuses the file.)

1. Remote **on the dock**, well charged, and it stays there. Brain powered and on the network (the recovery path needs it).
2. Optional: add the word `fwfont` to `data/brain/ui-options`.
3. `tail -f data/brain/remote.log | grep -a -i 'FW-PATCH\|neeo.xml\|_release.bin\|guilogger'` in one window.
4. `echo on > data/brain/fw-patch`.
5. The remote asks for the manifest when it starts or reconnects (five times in the last two days). To make it ask: restart it (hold POWER, confirm power off, switch on again).
6. Expected lines: `FW-PATCH neeo.xml for 172.24.20.123: checks passed … manifest with crc 0xe3ab125e`; then GETs of `neeo_release.bin` (`PATCHED app image`), `recovery_release.bin` and `bootloader_release.bin` (`the brain's stock file, compared byte for byte`); then nothing while it writes `/flash`, restarts and the bootloader installs the app ("Firmware update pending" on its screen); then a new start: `gui_xml`, the manifest again, **no further downloads**. The time is not known: the earlier study says "minutes"; the three downloads are 1.7 MB.
7. Good: it comes back to Home; with `fwfont`, hold HOME for the test screen; the back arrow and Settings icons look new.
8. **Stop signs.** `FW-PATCH REFUSED`: nothing patched was sent; set the switch off and read the reason. The three downloads repeating after the restart: set the switch off (it then installs stock). `Programmed Recovery` / `Programmed Bootloader` in `data/brain/guilogger.log`, or "flashing images..." on the remote: **leave it on the dock, do not touch it** until it has restarted; this must not happen with stock files and would mean §10.2 was read wrongly.

**Revert (one step):** `echo off > data/brain/fw-patch`, then restart the remote on the dock. It sees the stock crc, logs `Invalid firmware images, starting download...` and installs the stock app the same way. Remove `fwfont` from `ui-options` as well.

**It may revert by itself.** The remote can also ask the real brain for the manifest over the radio (`/tr2firmware/neeo.xml?a`), and any time it sees the stock manifest it reinstalls stock. Harmless, but it is a flash: keep the remote near its dock while patched, and treat the PoC as temporary.

**If it does not come back** (stuck logo, restart loop, black screen):
1. Set the switch off first, so everything it can download is stock.
2. Leave it on the dock for ten minutes; an install may still be running.
3. Hold POWER 15 s (forces it off), then press POWER and MUTE together: the bootloader menu. **MENU = recovery mode** (a separate image with its own Wi-Fi and radio code: it finds the brain, downloads the manifest and all three images and installs them; stock, with the switch off). OK = reinstall `/flash/image` (the same file again: only useful if the install was interrupted). BACK = restart.
4. Recovery may ask for pairing: hold the brain's top button 8 s. If recovery cannot reach our server, point the brain's `overrideBrainHost` back at the brain itself so the remote talks to it directly.
5. Past that, only SWD on the board brings it back. The bootloader and recovery are not touched by this PoC, which is what keeps steps 3 and 4 available.

### 10.6 Not verified (be clear about this)

- Nothing has run on the remote: the patched image, hard links in its ROMFS (designed into eCos, never used by the stock image), a font with the one-glyph kerning list, glyphs as large as the 104 px disc (stock maximum 58), the test screen, two buttons on top of each other.
- Where the firmware puts a text box vertically (by rows or by nominal size) was not traced; the new faces copy the stock proportions.
- The bootloader's own install step and all timings are from the earlier study and the FAQ, not from a run. The recovery mode has never been exercised here.
- An image is downloaded with a plain GET (no `Range` string in the app); the relay also handles 206 in case.
- The speed figures in §10.7 are arithmetic, not measurements.

### 10.7 What it would save if the interface used it (estimate; live content of 2026-12-15 19:25)

Formula from the measurements in `KNOWLEDGE.md`: a picture costs about 0.15 s + 1 ms per kB. "Native" = no picture in it (text, icon, shapes only), so the patched fonts could draw it.

| Screen | Pictures now | Could be native | Left | Load now | Load then | Slots freed |
|---|---|---|---|---|---|---|
| Home | 7 (53.5 kB) | 6 (28.3 kB): four tiles, the TV card, the play disc | 1: the hero card | 1.10 s | 0.17 s | five of the 139 000 class, one 65 536; the hero drops from the 300 000 class to 139 000 if its text goes native and only the art stays |
| Now playing | 4 (21.5 kB) | 3 (6.5 kB): previous, play, next | 1: the cover | 0.62 s | 0.17 s | two 32 768, one 65 536 |
| Lights (and Speakers) | 2 (3.1 kB) | 2: the round step buttons | 0 | 0.30 s | 0 | two 32 768 |
| Library | 6 (85.0 kB) | 1 (4.6 kB): the tile without covers | 5 | 0.99 s | 0.83 s | one 139 000 |
| List page, queue | 3 rows shown (41.8 kB; 31.0 kB) | 0 whole pictures | the same number, but cover-only (60 px, about 3 kB each) with native title and subtitle | 0.49 s | about 0.46 s | each row moves from the 139 000 class (40 slots) to 32 768 (500 slots) |

So the gain is large where a picture holds only words and an icon (Home, the transport, the step buttons) and small where the picture is a cover: there the count stays and only bytes and slot class improve. Texts would also change in place instead of as a new picture. Still to be solved in the gui before any of this: a tile needs an icon and two lines of text on one pressable background, and whether text views may lie on a button (drawing order, touch) has not been tried on the device.

### 10.8 Files

| Path | What |
|---|---|
| `tools/fw/neeofw.py` | image header, ROMFS reader and builder (mkromfs layout, hard links), POSIX cksum |
| `tools/fw/neeofont.py` | `.font` parser, text / icon / disc builders, stock-shaped gzip, firmware-rule text layout |
| `tools/fw/rebuild_stock.py` | gate A |
| `tools/fw/build_poc.py`, `verify_poc.py` | build and verify the patched image (`data/firmware/poc/`, previews in `data/firmware/previews/`) |
| `tools/fw/glyphs.mjs`, `icons.mjs`, `redraw.mjs` | icon list, Lucide to bitmaps, the stock-glyph map |
| `tools/fw/thumbdis.py`, `xref.py`, `fn.py`, `attrs.py`, `font.py` | the disassembly helpers of the first study |
| `src/fwpatch.js`, `src/fwfont.js`, `test/fwpatch.test.mjs` | the gate, the font names and test screen, the tests |
| `data/firmware/stock/` | the brain's three images and manifest (git-ignored; firmware binaries live only under `data/`) |
| `data/firmware/poc/` | `neeo_release.bin` (patched), `poc.json`, `verify.json`, `fonts/*.font` |
| `data/brain/fw-patch` | the switch (`off`) |

**Field result, 2026-12-15 (supersedes the install steps above where they differ).** The same-version manifest path does NOT install the app: CheckIntegrity (0x081083b4) cksums the files in `/flash` (`/flash/image`, `/flash/recovery`, `/flash/bootloader`), not the running code. With `fw-patch` on, the remote downloaded the patched app to `/flash/image` at 20:06 and then stopped (recovery version and bootloader CRC matched, so no flashing, no flag, no restart). The bootloader installs `/flash/image` only on (a) the update-pending flag at backup SRAM 0x40024000, set only by the app's `Upgrade` path when the manifest VERSION differs, (b) a CRC-bad installed app, or (c) the bootloader menu's OK key. **Working install procedure (done 20:28 UTC, remote docked, 87 %):** hold POWER 15 s until off, press POWER + MUTE together, "NEEO Bootloader" menu, press OK (never MENU). It reinstalled the patched app from `/flash/image`; the Home header `#e06d` then showed the Lucide cog. **Revert:** `echo off > data/brain/fw-patch`, restart the remote (it re-downloads stock into `/flash`, nothing flashed), then the same POWER + MUTE, OK sequence installs stock. `blversion=0.0.1` in the remote's requests is an app/bootloader version-field mismatch (app reads 0x418, bootloader writes 0x41a), not meaningful. The real brain's manifest over the radio may also restore stock in `/flash/image` by itself (harmless until the next OK).

### 10.9 Field result and v2 (2026-12-15, evening)

**Corrects 10.5 and the revert paragraphs above.** The first build (crc `0xe3ab125e`) is installed and running (bootloader menu, OK, 20:28). The manifest path alone does not install an app of the same version (Disassembly):

- `CheckIntegrity` cksums the *files* `/flash/image`, `/flash/recovery`, `/flash/bootloader` (`0x081083b4`), not the running code. On a mismatch it downloads all three into `/flash` and stops there: it programs only recovery (version differs) or bootloader (cksum differs), never the app, and sets no flag.
- The bootloader installs `/flash/image` only when (a) the app's `Upgrade` path set the pending flag (backup SRAM `0x40024000`; only when the manifest *version* differs), (b) the installed app fails its header cksum, or (c) **bootloader menu, OK**: hold POWER 15 s, press POWER + MUTE, press OK. It checks the three `/flash` files (size, version, cksum) first, programs the app only, and touches recovery only if its installed cksum is bad or its version differs from `/flash/recovery`.
- So to install or to go back: serve the wanted manifest, restart the remote (it downloads into `/flash`; check the log), then the bootloader menu and OK. Nothing in the log tells which app runs (`appversion` is the same; `blversion=0.0.1` is a constant read two bytes off the place the 1.1.2 bootloader writes its version).

**Device findings with the first build.**
- `DrawIco` (`0x0811fdac`) refuses a glyph when the element is lower than the font's row count ("Icon … is not high enough … Minimal height: 105"): the one `disc` font had 105 rows, so a 104, 80 or 72 px button drew no disc. A label needs its font's rows too (geist15 17, geist18 20, geist22 24, brico28 30; "Minimal height: 25" is the stock `normal`).
- `GetCharData: Requested char not available [E101 …]` for glyphs that are in `ico28` as built (all 38, checked in the installed image): the same line appears on stock firmware for the brain's own Power off button (`#e028`, present in `symbol`). The char was looked up in a font that does not hold it (a button's text face, or `normal` after a fall-back), not a fault in our glyph tables. Not fully traced.
- BuildFromXML parses `<header>` before it loads the fonts of `<font-styles>`: a header element naming one of our fonts on the first gui load after a start gets `normal`.

**v2** (`tools/fw/build_v2.py`, `verify_v2.py` 40 of 40, `data/firmware/v2/`, crc `0xce2af7cf`, same length and version, 2 144 ROMFS bytes free; not served, not installed):
- `disc` = only `#e200` (72 px, 72 rows); new `disc104` = `#e201` (104 px, 104 rows): a d x d button now draws its disc (`fwDiscFont(d)` in `src/fwfont.js`).
- `logo28` / `logo58` (rows 29 / 59): our own single-colour drawings, `#e300` Netflix, `#e301` YouTube, `#e302` Disney+, `#e303` BBC iPlayer, `#e304` ITVX, `#e305` Channel 4, `#e306` Channel 5, `#e307` Prime Video; colour = `icoColor` (`FW_LOGOS`, `fwLogo(name)`). Preview: `data/firmware/previews/fw-logos.png`.
- Room: every font file we write is deflated with zopfli (`pigz -11`, lossless, same gzip header shape; also unpacked with GNU gzip in the checks). The eight fonts shared with the first build unpack to the same bytes. The stock files we never rewrote keep their bytes. A zopfli stream has not been read by the remote yet.
- Switch: `data/brain/fw-patch` = `on` serves the first build (as before), `v2` serves v2, anything else off (`fwPatchWhich`). A server started before this change reads `v2` as off, so restart the server first. Preview from this machine: `?zzfwpatch=v2`. Test screen: option word `fwfont2`.
