# NEEO remote: style guide

Every screen we draw on the NEEO remote (mode `ours`, `src/ui.js` + `src/cards.js`) follows this guide. Where it and older
notes in `KNOWLEDGE.md` disagree on look or layout, this guide wins. Firmware facts (crashes, quirks) stay in `KNOWLEDGE.md`
§8e–8g and are repeated here only where a screen must obey them.

Written 2026-12-13. Sources of truth for the look, read-only: ha-dash `src/app.css` and `src/routes/+layout.svelte` (phone),
`src/routes/wall/+page.svelte` (wall tablet), `src/routes/carthing/+page.svelte` with carthing-dash `docs/STYLE-GUIDE.md` and
`docs/style-tokens.css` (Car Thing). Tokens in code: `src/theme.js`.

Sample sheets (scratch copies; regenerate with
`FONTCONFIG_FILE=/tmp/claude-1000/s/195376567033/scratchpad/style/fonts.conf node /tmp/claude-1000/s/195376567033/scratchpad/style/render.mjs`,
and copy them into `docs/style/` if they should be kept):
- Colour tokens and contrast: `docs/style/swatches.png`
- Type scale: `docs/style/type.png`
- Components: `docs/style/components.png`
- Layout grid (Home): `docs/style/layout.png`

---

## 1. Principles

1. **Sofa first.** It is used one-handed, at about 35 cm, often in the dark, often without looking down for long. Big targets,
   one glance per screen, and every screen must work with the d-pad alone.
2. **One hero per screen.** Each screen has one thing it is for: the track, the TV, the doorbell, the light row. It gets the
   most space and the one amber fill. Everything else is quieter.
3. **Amber means "now".** An amber fill is the one primary action (play/pause, Play, TV power when the TV is off) or the
   doorbell alert. Amber ink or an amber edge marks something that is on or playing. Nothing else is ever amber.
4. **Speed is a feature.** A screen that takes 3 s to paint feels broken on a remote. Draw flat shapes and changing text
   natively. Use pictures only where they make a visible difference, and reuse them.
5. **Same house, same look.** It is the Car Thing's Moonlit theme: the same inks, amber, radii, icon set and focus ring as
   the phone, wall tablet and Car Thing. Someone who knows one should recognise the others.
6. **Say what happened.** Every press gets an answer within about a second: the state changes optimistically, or the foot line
   says what happened.
7. **Never a dead end.** Offline, empty and loading states say what is wrong in words, and the focus always lands on something
   that does something.

---

## 2. Colour

### 2.1 Which dashboard the remote copies

The three ha-dash surfaces share one palette but differ in treatment:

| | Phone (ha-dash main) | Wall tablet (`/wall`) | Car Thing (`/carthing`) | **Remote** |
|---|---|---|---|---|
| Page, night | `--color-bg-0` #0c0d11 under a photo, glass blur | animated orbs, panels rgba(24,26,33,.78) | flat bg-0 + amber glow .07 top right | **Car Thing**, flattened: gradient #0f1014 → #0c0d11 |
| Page, day | photo + grey glass rgba(20,28,40,.62) | slate #4c6585 → #2b3a50, warm glow .30 | slate #3a4e68 → #2b3a50, glow ≤ .06 (contrast fix) | **Car Thing**: #3a4e68 → #2b3a50 |
| Surfaces | glass, blur 22 px | rgba panel + 1 px white .06 border | white .045 / .085, 1 px white .08 line | **Car Thing**, pre-mixed to solid hex |
| Eyebrows | Geist Mono 10–11 px caps | Geist Mono 11 px caps | Geist 600 16 px caps (mono banned for eyebrows) | **Car Thing**: Geist 600 caps |
| "Good" | #9bd17a, #92c884 for small text | #9bd17a | #92c884 | **#92c884** |
| Focus | 2 px moon outline | none (touch only) | 3 px ink-0 ring, 3 px gap | **Car Thing** |
| Radii | card 18, tile 14, chip 12, pill 99 | card 18, pill 99 | tile 18, button 14, art 10, pill 99 | **Car Thing** |

The remote copies the Car Thing because it has the same constraints: a small screen, flat drawing (no blur, no alpha), a
physical focus model. The firmware draws only solid colours, so every translucent token is pre-mixed onto its background.

### 2.2 Tokens

Night is the default (the remote is mostly used in the evening). Day follows ha-dash's rule (sun above the horizon), but the
theme is fixed when gui_xml is built, so it changes only on the next Reload. Design and check every screen in both.

| Token | Night | Day | Source (ha-dash / Car Thing) | Use |
|---|---|---|---|---|
| `bg` | #0c0d11 | #33465f | `--color-bg-0` / day slate | page, gradient bottom (night) |
| `gradTop` / `gradBottom` | #0f1014 / #0c0d11 | #3a4e68 / #2b3a50 | `--ct-bg` flattened | the firmware page gradient and status bar |
| `surface` | #17181c | #28384e | `--ct-surface` (white .045 / slate .30) | cards, tiles, rows |
| `surface2` | #212226 | #233145 | `--ct-surface-2` (.085 / .46) | buttons, round buttons, art placeholders |
| `hairline` | #2e2f33 | #303d50 | surface2 + 6 % white | 1 px edge inside every surface card |
| `track` | #24252a | #5c6b7f | `--ct-track` | progress and level bar background |
| `lit` | #3a3227 | #5a5246 | `--ct-lit-fill` flattened | on/playing fill; also the pressed fill |
| `litLine` | #6b5534 | #a08458 | amber border .35 | 1 px edge of a lit card |
| `ink0` | #f5f1e8 | #f8f9fa | `--color-ink-0` | titles, values, focus ring |
| `ink1` | #c9c5bc | #dee1e5 | `--color-ink-1` | body text, button labels, icons |
| `ink2` | #8a8780 | #bec4cc | `--color-ink-2` | secondary lines on `surface` and `bg` only |
| `ink3` | #56544f | #959fac | `--color-ink-3` | decoration only (placeholders, dividers). **Never text** |
| `amber` | #f4b860 | #ffbf5e | `--color-amber` | see 2.3 |
| `amberInk` | #1d1509 | #1d1509 | `--amber-ink` | text and icons on amber fills |
| `good` | #92c884 | #8fdc95 | `--color-ok-ink` | healthy, connected |
| `bad` | #e07a6b | #ff9a8a | `--color-bad` / `--ct-bad-ink` | offline, error, LIVE dot |
| `sky` | #7fb3ff | #a8ccff | `--color-sky` / `--ct-sky-ink` | information accents only (rare) |

Native colours are written `#AARRGGBB` with `AA` = `FF` (helper `A()` in `ui.js`). There is no alpha blending: a "translucent"
look must be pre-mixed or drawn into a picture.

### 2.3 Usage rules

- **Surfaces.** Page → `surface` for cards, tiles and rows → `surface2` for buttons inside or beside them. Every `surface` or
  `surface2` card has a 1 px `hairline` inside its edge, so it has an outline on the dark page. No shadows, no gradients
  inside cards (except the camera name band, 7.3).
- **Ink levels.** `ink0` for the one thing to read in each element (title, value). `ink1` for labels and body. `ink2` for
  secondary lines on `surface` and `bg` only. On `lit` and `surface2`, secondary text is `ink1` (ink2 fails there, see 2.4).
- **Amber fill**: one per screen, the primary action. Exceptions: the doorbell alert banner and the toast.
- **Amber ink / edge**: something is on or playing now. The Music tile's icon while music plays, a light row that is on,
  the active scene, the playing track's title in a list, the eyebrow "LIVING ROOM · PLAYING". Never decoration, never
  "selected" or "focused".
- **Lit** (`lit` fill + `litLine` edge): a card whose thing is on (a light, the room that plays, the playing queue row). Always
  paired with amber ink inside it, because lit and surface differ by only 1.4:1.
- **Device on/off.** On = amber (TV icon, power glyph, light icons). Off = `ink1`. Do not use `good` or `sky` for "on".
- **Home's greeting banner** (theme token `hero`, 17 Dec). Its picture follows the theme, its words the clock. Night: a
  radial amber dusk `#6e421a` -> `#2e1c0e` with a crescent moon and stars. Day: the wall tablet's slate sky, a vertical
  fade `#4c6585` -> `#3c516d` (a step lighter than the page) with the amber rayed sun. Text `ink0` / `ink1` on it.
  Panel rules learned on the device: flat colours and fades within one hue are safe; a fade that changes hue (warm to
  slate) bands green and pink; orange on the slate page clashes.
- **Pictures with transparency on see-through screens** get the page behind them (`ib(..., { page: true })`): the
  remote showed the greeting banner's transparent rounded corners as black.
- **good / bad**: health only (connected, offline, battery, LIVE dot). Always with a word or icon, never colour alone.
- **Disabled**: avoid. Hide what cannot work. If it must show (play while music is offline), draw it in `surface2` with an
  `ink3` icon, never amber, and keep focus off it.

### 2.4 Contrast (measured, WCAG ratio)

| Text | on surface (night / day) | on lit | on surface2 | Verdict |
|---|---|---|---|---|
| ink0 | 15.7 / 11.3 | — | — | all uses |
| ink1 | 10.3 / 9.1 | 7.3 / 5.9 | — | all uses |
| ink2 | 4.9 / 6.8 | **3.5** / 4.4 | **4.4** / 7.5 | surface and bg only |
| ink3 | **2.3** / 4.4 | — | — | never text |
| amber | 10.0 / 7.3 | 7.1 / 4.7 | — | text OK at any size |
| amberInk on amber | 10.2 / 11.1 | | | |
| bad | 6.1 / 5.8 | | | |

Minimum 4.5:1 for any information text at any size (24 px on this screen is still only ~2 mm). 3:1 for the focus ring, bars
against their track (amber on track: 8.6 night, 3.3 day) and selected versus unselected. Text over photos sits on a band of
black at ≥ 55 % (white is 11:1 on it).

---

## 3. Type

### 3.1 Two kinds of text

| | Native (firmware) | Pre-rendered (in card pictures) |
|---|---|---|
| Fonts | the remote's four bitmap faces only (one weight each) | Geist 400/500/600, Geist Mono 500, Bricolage Grotesque 600 |
| Sizes | small 16 · normal 23 · large 32 · xlargelight 54 (`normallight` = `normal` and `largelight` = `large`, the same file: there is no light and bold pair) | the scale in 3.2, nothing else |
| Costs | nothing to load; changes by `<element>` variable without a redraw | a picture per change: new URL, fetch, slot |
| Characters | **ASCII only**, 0x20 to 0x7E: anything else draws nothing and posts an error. Every native value goes through `asc()` ("·" becomes "-", "…" becomes "...", quotes straight, accents folded). No `<` or `>` either (XML entities are unproven) | full Unicode |
| Use for | everything that changes often, and the header | names, titles and labels that carry the look |

Physical basis: 480 × 800 at ~291 ppi, held at ~35 cm, so 1 px ≈ 0.86 arcmin, about 1.4 × the Car Thing's pixel. The Car
Thing's 16 px floor is ~12 px here. The scale below sits above that on purpose, for sofa distance and tired eyes.

### 3.2 Pre-rendered scale (`theme.js` `TYPE`)

| Role | px | Family / weight | Line height | Used for |
|---|---|---|---|---|
| display | 44 | Bricolage 600, −0.02em | 1.1 | a full-screen headline (rare) |
| title | 28 | Bricolage 600, −0.02em | 1.15, 2 lines max | album/playlist title on its own screen, alert headline |
| heading | 22 | Geist 600, −0.01em | 1.2, 2 lines max | hero title (track, programme) |
| body | 18 | Geist 600 (names) / 500 (labels) | 1.3 | tile names, row titles, button labels |
| small | 15 | Geist 500 (400 for long text) | 1.3 | second lines, captions, cover titles |
| eyebrow | 13 | Geist 600, UPPERCASE, +0.08em (≈1 px) | 1.0 | one context line above a hero title. The only caps |
| number | 15 / 18 / 22 | Geist Mono 500, tabular | — | durations, volume, %, times inside cards |

- **Floor: 15 px** for any text, **13 px** only for the uppercase eyebrow. No sizes between steps (no 12.5, 14, 15.5, 19, 21,
  26): round to the nearest step.
- Bricolage only at 28 px and up. Bricolage Grotesque and Geist Mono are installed in `~/.local/share/fonts/neeo` (since
  2026-12-13, round 5), as Regular and Bold files only: "Bricolage 600" is drawn with Bold and "Geist Mono 500" with Regular
  until a SemiBold and a Medium file are added there.
- Button labels are body 18 with a 24 px icon. Exception: the four-up buttons (103 wide) use small 15 and a 20 px icon,
  because "Shuffle" or "Control" with an icon does not fit at 18.

### 3.3 Native roles

| Style | Role |
|---|---|
| `large` 32 bold | the Home clock |
| `normal` 23 bold | header title; Now playing's track title (round 9: native, so a new track shows with the first answer) |
| `normallight` 23 | the same face as `normal`; the one line of an empty or offline state when it is native |
| `small` 16 light | Now playing's artist · album line (round 9); foot line (hint or toast), header right-hand values (`VOL 36`, frame rate), the date, pager `2 / 4` |
| `xlargelight` 54 | reserved (a full-screen value such as a volume overlay) |

### 3.3a Native roles with our own faces (option word `native`, round 15; patched firmware only)

The patched firmware (`REMOTE-ASSETS.md` §10) has four faces of ours as fonts, so the pre-rendered scale of 3.2 can be
drawn natively. With `native` every text on our screens is native; the stock faces are no longer used by them.

| Role (3.2) | Face | Box (px rows) | Used for |
|---|---|---|---|
| title 28 | `brico28` Bricolage Bold 28 | 30 | Home clock; Now playing and Apple TV title (one line, cut with "..."); the item screen's title (two lines); a logo-less app's initials |
| heading 22 | `geist22` Geist SemiBold 22 | 24 | header title; Home hero title (two lines); live values ("50%", "36"); the doorbell banner |
| body 18 | `geist18` Geist SemiBold 18 | 20 | tile, card and row names; app names; native button labels |
| small 15 | `geist15` Geist Medium 15 | 17 | second lines, state lines, times, the date, header values, the foot; the eyebrow in capitals |

- **ASCII only**, as every native text (`asc()`); the eyebrow is upper-cased on the server. Geist Mono is not on the
  remote: numbers are Geist 15.
- **The server measures.** `src/fwfont.js` holds each face's glyph widths, taken from the font files the firmware
  loads, and the firmware's own measure (`fwTextWidth`). `fwCut` cuts a text to its element with "..." and `fwWrap`
  breaks a title into two lines at spaces; a two-line title is always two textViews, the second empty when unused, so
  the layout never depends on the text.
- **Vertical place.** A textView is as high as its face's box plus 2 to 10 px and the text is taken to sit centred in
  it (not verified on the device, see KNOWLEDGE round 15). Positions are chosen so the baselines fall where the
  pictures had them.
- **Colour never carries a change.** A textView's colour is fixed when it is built. A word that would change colour
  (PLAYING in amber) is its own textView beside the neutral one, empty when it does not apply; a card that was lit
  gets an on-bar (section 5) instead of a lit fill.

**Round 15b (after the first device photos, 2026-12-15): what changed in the roles above.**

- **Nothing under Geist 15, and one step up for what is pressed or read at a glance.** Header date and header values
  (volume, "All off"): `geist18`, ink1. Text-only native buttons (`nb`): `geist22`. Pills and glyph-over-label
  buttons (scene buttons, Queue / Library / Speakers, tiles): `geist18`. Second lines, state lines, the eyebrow and
  the foot stay `geist15`.
- **Hero title:** Bricolage 28 on one line when it fits (then artist and, for music, album under it), else Geist 22
  on two lines (then one line: the hero card is 132 high). The state is said once: PLAYING (amber) or PAUSED
  (ink2) beside the eyebrow, never again as a line. The block is centred in the card's height.
- **Firmware height rule (disassembly of DrawLabel / DrawIco, KNOWLEDGE round 15b): an element lower than its
  font's row count is not drawn at all.** Rows: geist15 17, geist18 20, geist22 24, brico28 30, ico28 29, ico40 41,
  logo28 29, logo58 59, disc 72 (v2; 105 on v1), disc104 104, stock normal 25, small 18, large 34, symbol 59,
  smallsymbol 31. `checks/native.mjs` fails a textView, glyph button or label box under these.
- **A button with a glyph and a label** is laid out by the firmware as glyph cell, `verticalPadding`, label line,
  the three centred as one block in the button. `verticalPadding` defaults to 15; `gb()` sets 4 (tiles, scenes and
  rows 6) so glyph + label fit 72 and 76 px buttons. The label's box is button height - padding - glyph rows and
  must be at least the label font's rows.

- **A text's box is filled (device, 16 Dec).** A text on a card carries the card's colour as `backgroundColor`
  (`onCards()` does it); two texts never share a place; a state that changes is one text in one colour, and what
  must change colour is said by an amber bar instead.

### 3.4 Truncation, lines and casing

- One line by default, with an ellipsis "…" (one character, not "..."). The width estimate in `cards.js` cuts it. Native text
  does not ellipsise: the server cuts it first (`clean(text, n)`).
- Two lines only for hero titles (heading 22) and the item title (title 28). The second line ends in "…".
- Never cut a number, a time or a state word: cut the name in front of it instead.
- **Sentence case everywhere**: "Now playing", "All cameras", "Turn on the TV". Proper names keep their capitals ("Apple TV",
  "Living Room", "BBC iPlayer"). Uppercase only for the eyebrow.
- Key names in hints: as they read on the remote, in sentence case ("Left and right: volume", "Back closes"). No shouting
  ("LEFT / RIGHT").
- Numbers: "3:19", "50%", "2 / 4". Times of day 24 h ("20:12"); "today" lower case after "Rang".

---

## 4. Layout

### 4.1 The screen

```
y   0 ┌─────────────── status bar 30 (firmware: battery, charging) ───────────────┐
   30 ├─ header 70: back 0–100 │ title 100–380 (centred) │ right control 380–480 ──┤
  100 ├────────────────────────────────────────────────────────────────────────────┤
      │16│                content 448 wide, live area y 100–800                 │16│
      │  │   first element at y 108 (8 below the header)                          │  │
  748 │  │   content ends here at the latest                                      │  │
  760 │  │   foot line 760–792: hint or toast (native small 16, centred)          │  │
  800 └────────────────────────────────────────────────────────────────────────────┘
```

- **Live-area coordinates** (`ui.js`) start at y 100: the content box is x 16–464, y 8–648 there, and the foot is y 660–692.
- **Margins** 16 left and right. **Rhythm** 4 px: every x, y, w and h is a multiple of 4 except where three columns divide 448
  (141 / 141 / 142).
- **Gaps**: 12 between cards in a grid, 8 between list rows and between a card and its own buttons (the minimum between any two
  targets: it also holds the focus ring), 16–24 between groups.
- The firmware page dots sit at y 780: we do not use native paged lists, so nothing else may draw there except the foot text.
- Only native elements in the header until a picture in a header is proven on the device.

### 4.2 Grids (all 448 wide)

| Columns | Cell widths | Gap | Used for |
|---|---|---|---|
| 1 | 448 | — | rows, banners, the camera |
| 2 | 218 + 218 | 12 | Home tiles, Library categories |
| 3 | 141 + 141 + 142 | 12 | buttons, apps, covers, camera thumbnails |
| 4 | 103 + 103 + 103 + 103 | 12 | scenes, the item screen's actions |

### 4.3 Templates (live-area y, px)

| Template | Block | Size |
|---|---|---|
| **Header** (every screen) | back button 100 × 70, title textView 280 × 70, right control 100 × 70 (or 120 × 70) | static, native |
| **Hero** (Home) | card 336 × 164 at (16, 8) + play 104 round at (360, 38) | then 12 gap |
| **Hero** (Now playing) | art 300 × 300 r 14 at (90, 6); **native** title 448 × 40 at y 318 (`normal`, ink0, centred, cut at 34 characters) and artist · album 448 × 28 at y 360 (`small`, ink1, cut at 52), round 9 (was a title card, a picture per track; `pictitle` in `ui-options` brings it back as a 448 × 76 card); bar 400 × 4 at (40, 406) with native times under it; transport at y 448 (80 / 104 / 80, 24 apart); 3 buttons at y 572 | |
| **Device row** (Home TV) | card 344 × 76 + 96 × 76 power button, 8 gap | |
| **Tiles** | 218 × 112, 2-up, 12 gap (round 6; was 100) | |
| **Scene row** | 4 × 103 × 80 native buttons, 12 gap; the active one's 32 × 4 amber bar at live y 610 | |
| **List row** | 448 × 72, 8 gap (pitch 80), up to 7 a page; **tall** (List screen) in an 80 px stop with art 56: its picture is **448 × 76**, centred in the stop (round 9: at 448 × 80 it decoded to 143 360 B, over the 139 000 B slot, see 9.3 "Slot classes") | |
| **App grid** | 218 × 148, 2 × 4, 12 gap: 8 apps a page | |
| **Value row** (lights, speakers) | card 176 × 104 (148 for two speakers) at x 16 + **live value** column 88 at x 200 (native text 88 × 36, bar 72 × 6 under it) + − 72 at x 300 + + 72 at x 388 (circles centred vertically). Round 7; was a 272 card with the value drawn in it | 12 gap (16 for speakers), up to 5 a page |
| **Camera** (round 8) | picture 448 × 336 r 14 at y 8 (Doorbell alert: y 104 under the 84 banner); "Updated …" line 448 × 26 right under it (y 352 / 448); Camera: doorbell lines at 384 and 410, native Refresh 448 × 72 at y 448 (the start stop), the two camera buttons 218 × 72 at y 532; Doorbell alert: Refresh and Camera view 218 × 72 at y 488. Grid: 448 × 252 + 2 × 3 thumbnails 141 × 104, its line at y 504 | |
| **Button row** | 72 high, 3-up or 4-up grid | |
| **Foot** | textView 448 × 32 at y 660 | always present |

Fill the screen: if a screen's content ends more than ~60 px above the foot, enlarge the hero or the main block rather than
leave a gap (Home's scene row is 104 high for this reason).

---

## 5. Components

"Native" = firmware element with colours and `edgeRadius`; "card" = pre-rendered 4ZL picture laid transparently on a native
button (`ib()` in `ui.js`). Each button gets its pressed state from `activeBackgroundColor`. See
`docs/style/components.png`.

| Component | Size | Native | Card | Rules |
|---|---|---|---|---|
| **Header** | 480 × 70 | everything | — | title `normal` ink0 centred; back `icoChar #e034` ink1; right control a native value (`small` ink2) or a native text button with a `surface2` background, 104 × 48, r 14, so it reads as a button and not a status |
| **Back** | 100 × 70 | yes | — | always top left; the header arrow always means "screen back" (it never goes to the Apple TV) |
| **Hero card** | 336 × 164, r 18 | background, pressed | art 112 r 10, eyebrow 13 amber or ink2, heading 22 ink0 (2 lines), small 15 ink1 | OK = its main action; one per screen |
| **Tile** | 218 × 100, r 18 | background | icon 28 at (16, 14), name 18/600 at baseline 64, sub 15 at baseline 86 | sub is state ("2 on", "27 up next"); on lit: sub ink1, icon amber |
| **List row** | 448 × 72, r 14 | background | art 48 r 10 at (12, 12), title 18/600, sub 15, trailing number 15 mono ink2 right at 432 | playing row: lit + litLine, title amber, `audio-lines` 20 amber before the time. Not an amber fill |
| **Button** ("pill") | h 72, r 14, 141 / 218 / 448 wide | background, pressed | icon 24 + label 18 (600 on, 500 off), left of centre | primary = amber fill + amberInk (one per screen); others `surface2` + ink0 |
| **Round action** | 104 (hero), 80 (transport, power), 72 (minor, −/+) | circle (`edgeRadius` = w/2) | icon 32 / 32 / 24 | round = action, square = place; 104 only for play/pause or TV power, amber |
| **− / + controls** | 72 round, 8 apart, right of a value row | yes | icon `minus` / `plus` 24 ink0 | the same for light level and speaker volume (not speaker glyphs) |
| **Progress bar** | 448 × 4 (track), 72 × 6 (level, in a live value) | `progressBar`, value 0–100 via variable | — | amber on `track` only while playing / on; nothing drawn for a light that is off |
| **Live value** | column 88 wide beside a value row's card: text 88 × 36, level bar 72 × 6 at 8 below it | textView `normal` (23 bold) ink0 centred + `progressBar` amber on an invisible track (page colour pre-mixed at its height, as the on-bar) | — | round 7. **Live numbers are native text**: a number that the user changes by holding a key (level, volume) is never drawn in a picture. Colours fixed so the layout never changes with state: text always ink0 ("50%", "Off", "On", "36", "Mute"); bar value 0 when off / not playing (nothing shows), else the level, amber. A step sends two `<element>`s and no picture. The card beside it holds only what changes rarely (icon, name, state word, lit fill). Beside the card, never over it |
| **Focus ring** | 3 px ink0, 3 px outside the stop | four `progressBar`s at 100 % | — | square corners (rounded is unproven); never colour alone; the stop rectangle covers the whole element(s) OK acts on |
| **Native button** | h 72–80, r 14, any width | background, pressed, label in the firmware's `normal` 23 bold, centred | — | round 6. For flat text-only actions (scenes, Play / Shuffle / Up next / Add, Shuffle / Repeat / Clear): costs no picture. `surface2` + ink0; primary = `amber` + amberInk; on = `lit` + amber ink and the word says it ("Shuffle on"). ASCII, ≤ ~7 characters at 103 wide, ≤ ~10 at 141. The label is static: a change rebuilds the area, so a state that changes often is shown by an **on-bar** instead |
| **On-bar** | 32 × 4, centred 6–10 px under a native button | `progressBar`, value 0 / 100 via variable | — | amber when on; at 0 it shows only the page colour behind it (pre-mixed from the gradient). Never overlaps the button |
| **Pressed** | — | `activeBackgroundColor` = `lit` | — | the only pressed feedback the firmware gives; every button has it |
| **Badge (LIVE)** | 64 × 26, r 13, at (12, 12) of the photo | — | black .60 band, `bad` dot r 4.5, "LIVE" 13/600 ink0 caps | on any picture that refreshes by itself |
| **Toast / foot** | 448 × 32 at y 660 | textView `small` | — | hint in ink2; a toast replaces it for 3.5 s. Toast colour: a second textView in `amber`, swapped with `hidden="[[k…]]"`. Optional once proven: an amber native pill 240 × 40 r 20 behind it. Never more than one line |
| **Empty state** | the first stop's rectangle, or 448 × 160 | — | icon 32 ink2 (stroke 1.5 from 48), line 18/600 ink0, action line 15 ink2 | always names the way out ("OK opens the library"); it *is* the focus stop, so the ring never frames nothing |
| **Offline state** | same block | — | icon `cloud-off` 32 ink2, "Music is offline", "Reconnecting…" | one block per screen, not one "Offline" per tile; controls that need the service are hidden |
| **Alert (doorbell)** | banner 448 × 84 r 18 amber + live picture 448 × 336 r 14 | background | `bell-ring` 32 amberInk, headline 22/700 amberInk, line 15 amberInk | the only full-width amber; header title not repeated in the banner; OK = live doorbell view; Back closes |

---

## 6. Icons

- **Lucide** (`lucide-static`, mapped in `src/icons.js`), stroke 2 in its 24 unit box, round caps and joins. Transport glyphs
  (play, pause, skip) filled, as on the Car Thing. Stroke 1.5 only at 48 px and up (placeholders).
- **Sizes**: 20 inline with text (row markers, eyebrows); 24 in buttons, list rows and −/+; 28 in tiles and scene buttons;
  32 in round 80/104 buttons and the alert; 48–64 for placeholders. Nothing under 20.
- **Colour**: ink1 by default; ink0 inside `surface2` buttons; amberInk on amber; amber only when the thing is on; ink2 for
  placeholders.
- **Firmware glyphs** (`symbol` 58 px, 83 glyphs; `smallsymbol` 30 px, 21 glyphs; all listed in `REMOTE-ASSETS.md` §4).
  Always in the header: back `#e034`, settings `#e06d`. With the option word `icons` (round 12) also in the content,
  see 6.1. A code point must be in the font it is asked from (`#e028` is in `symbol` only): `ico()` in `src/ui.js`
  refuses one that is not. Everything else is Lucide in a picture.
- **No X, close or dismiss** icons or labels (the Car Thing's standing rule). BACK closes.
- An icon never carries a state alone: pair it with a word or a value.
- One icon URL per (name, size, colour): draw an icon the same way everywhere so it is one cache entry.

### 6.1 Built-in icons (option word `icons`, round 12)

A button draws a glyph of the remote's icon font with `icoFont` / `icoChar` / `icoColor` / `activeIcoColor`, as the
brain's own screens do. It costs no picture, no slot and no fetch. Rules:

| Role | Glyph | Font | Where |
|---|---|---|---|
| play / pause | not used: a picture | | the standard solid glyph on the amber circle. The ringed `#e036` / `#e037` looked wrong inside the disc (15 Dec) |
| previous / next track | not used: a picture | | solid glyphs on a surface2 disc, to match play |
| skip back / forward | not used: a picture | | Apple TV screen, as above |
| power | `#e028` (small), `#e09a` (large) | `symbol` | Home and Apple TV power; the large one in an amber circle |
| shuffle / repeat | `#e072` / `#e085` | `symbol` | Queue, icon-only buttons |
| light | `#e071` | `symbol` | Lights cards, over the name |
| speaker | `#e005` | `symbol` | Speakers cards, over the name |
| TV | `#e00d` | `smallsymbol` | Home's TV row, a 76 px button beside the text card |

- **Style.** The firmware's glyphs are thin outlines (about 2 px at 58 px), the transport ones inside a ring; Lucide in
  our pictures is stroke 2 at 24 to 32 px, transport filled. They are different hands, so **do not mix them inside one
  group**: a row of controls is all firmware glyphs or all pictures. Home's tiles, the app icons and the hero cards
  stay Lucide pictures; the header is always firmware.
- **Colour.** ink0 (ink1 or ink2 for a thing that is off) on `surface` / `surface2`; amber only when the thing is on
  (then on `lit`); amberInk on the amber circle. Pressed: the background goes to `lit`; a glyph without a background
  goes to ink2.
- **With a label.** `text` on the same button puts the name under the glyph (the brain's "LIVING ROOM" button), in
  `small`. It needs about 58 + 4 + 18 px, so only in buttons 96 px high or more. In a 72 px button use the word alone
  (a native text button) or the glyph alone: Queue / Library / Speakers, Apps / Control and the camera names are words.
- **State.** A glyph and its colours are fixed when the element is built: a change (on / off, play / pause) is a new
  layout of that area, with nothing to fetch. An icon never carries a state alone: Shuffle and Repeat say theirs in the
  foot line as well.
- **Size and reach.** The button is the touch target: 72 px or more each way, 8 px gaps, as everywhere.

### 6.2 Native shapes (option word `shapes`, round 12)

- A **round button** is a native button whose background is the circle: `backgroundColor` + `edgeRadius` = half its
  size (this is how every round control's background has been drawn since round 5), with the glyph (`icoChar`) or the
  sign ("+" / "-" in `large`) as its own content. One element, nothing on top of anything: rule 9.3 "nothing layered"
  holds without an exception.
- `graphicElement` (`type="Rectangle"` with `edgeRadius`, `Circle`) under a button is **not** used: the brain's own
  screens only prove `HLine`, and a shape under a button is the one case of something drawn on top of something else.
  The word `gfx` (beside `shapes`) draws the amber disc that way for a test on the device; it stays off until someone
  has looked at it. If it is ever used: the shape and its button have exactly the same x, y, width and height, and the
  button is the touch target.

### 6.3 Native components (option word `native`, round 15)

With `native` a picture is only ever artwork: a cover, a library collage, an app logo, programme art, a camera still.
Everything else is native text (3.3a) and glyphs of our own icon font. Icons are `ico28` (38 Lucide glyphs at 28 px,
`#e100` to `#e125`, names in `tools/fw/glyphs.mjs`; `fwGlyph(name)` gives the code) drawn by a button's `icoFont` /
`icoChar`, exactly as 6.1. Rules as in 6.1 and 9.3: nothing on top of anything, 72 px targets, 8 px gaps.

| Component | Built from | Rules |
|---|---|---|
| **Glyph button** (`gb()`) | one native button: `ico28` glyph, optionally a label under it (the firmware's icon-over-label), background `surface` or `surface2`, r 18 or 14 | 28 + 4 + 17 (Geist 15) = 49 px fits a 72 px button, 28 + 4 + 20 (Geist 18) = 52 fits 80. Glyph ink1 on `surface`, ink0 on `surface2`; amber only for a device that is on (the TV and power glyphs) or a toggle that is on (Shuffle, Repeat) |
| **Tile** (Home; replaced by the Home row in round 15b, see below) | glyph button 218 x 80 (glyph + name, Geist 18), an on-bar 32 x 4 at 4 px under it, the state line (Geist 15, ink2, centred) under that; all inside the 218 x 112 focus stop | glyph and colours never change: "on" is the amber on-bar (Music playing, a light on), the state is the line. Both are variables |
| **Hero** (Home) | artwork picture 104 x 104 r 10 at (16, 38); beside it at x 140, 212 wide: eyebrow (Geist 15 capitals, ink2) with PLAYING right-aligned in amber, title on two lines (Geist 22, ink0), one line (Geist 15, ink1); the round play button as before | the picture is the cover alone (32 448 B decoded at 3 bytes a pixel: the 500-slot class). Play / pause and a new track set variables; only a new cover is fetched |
| **Device row** (Home TV) | glyph button 76 x 76 (`tv`), two native lines at x 112 (Geist 18 ink0, Geist 15 ink2), glyph button 96 x 76 (`power`) | glyphs amber while the TV is on (a new layout when it switches: rare, nothing fetched) |
| **List row** (List, Queue) | cover picture 72 x 72 r 10 (round for an artist) at the row's left, the touch target; title (Geist 18 ink0) and second line (Geist 15 ink2) beside it; Queue: the length right-aligned, and a 4 x 40 amber bar between cover and text on the row that is playing (with "Now playing" as its second line) | one small picture a row (15 552 B decoded: the 500-slot class, was the 40-slot class). The playing row moves by variables |
| **Track row** (Item) | glyph button 72 x 72 (`play`, `surface2`, r 14), number (Geist 15 ink2), name and second line, length | no picture. The same elements on every page: a page turn sets variables only |
| **Item head** | cover 104 x 104 at (16, 22); title on two lines in Bricolage 28 at x 136, then two Geist 15 lines | |
| **Value row** (Lights, Speakers) | glyph button 176 x 92 (`light` / `speaker` over the name, Geist 18, colours fixed), an on-bar under it, the live value (Geist 22) and the - / + round buttons | on / off sets the on-bar, the value and the level bar: no picture, no new layout. A tall Speakers row has its state word under the card instead of the on-bar |
| **App cell** | logo picture 88 x 88 r 21 (23 232 B decoded), the name under it (Geist 18, centred), an on-bar under the app that is open | no surface behind it. Without a logo: a native button 88 x 88 `surface2` r 21 with two letters in Bricolage 28 |
| **Library cell** | collage picture 92 x 92 (2 x 2 covers of 44, or one cover) at (14, 8) of the cell; name (Geist 18) and count (Geist 15 ink2) under it | 25 392 B decoded |
| **Camera thumbnail** | still 136 x 80 r 10; the camera's name under it (Geist 15, centred) | 32 640 B decoded (was 141 x 104 with the name in it, the 65 536 B class) |
| **Button with an icon** | glyph button, the word under the glyph in Geist 15 (Queue / Library / Speakers, Apps / Control, Shuffle / Repeat / Clear) | a word alone where the icon is not in the font (the camera names) |
| **Alert banner** | one native button 448 x 84 `amber` r 18: `bellring` glyph over "Someone's at the door" (Geist 22, amberInk) | when it rang is in the foot |
| **Round buttons** | unchanged: the picture of round 13 (disc and sign in one transparent 4-byte picture) | see below |

- **Round buttons stay pictures.** The installed fonts hold a solid disc (`disc`: `#e200` 72 px, `#e201` 104 px) and
  bare signs (`ico40`, `ico28`), but no glyph that is a disc with the sign cut out, and a button draws one glyph. A
  native background with `edgeRadius` = half the size is a barrel on the remote and is never used. So a circle with a
  sign in one element does not exist: play / pause, previous / next, skip, power and - / + keep their picture (small,
  the 32 768 / 65 536 B classes, one URL shared by every row and screen, and play / pause swaps in place as a
  variable). The sub-word **`overdisc`** (off, unproven) draws them as two buttons in the same place, the disc glyph
  under a sign glyph: no picture, but layered, and play / pause then rebuilds its area because a glyph is fixed when
  it is built.
- **No surface behind text.** A textView on a button is layering and unproven, so with `native` the hero, the TV row
  and the list rows have no card behind their words: text stands on the page, and the touch target is the artwork or
  glyph button beside it (the focus stop still frames the whole row, and OK acts on it). The sub-word **`overtext`**
  (off, unproven) puts a native `surface` button (r 14 / 18, its own onClick) under those words, 8 px from the
  artwork, as the cards were.
- **Round 15b: `overtext` is on, and cards enclose their content.** The first device photos show text drawn on a
  native surface button (hero, TV row), so the card-under-text layering is proven for text. With `overtext` every
  component is one `surface` card with everything inside it: the Home row (below), the hero (336 x 132 card, a
  100 px cover at 16 px inside it),
  Library cells, the album head, album and queue rows (number and playing bar inside the card), Speakers and Lights
  rows (state word / on-bar inside). Artwork on a card has a `surface` rectangle behind its rounded corners. Still
  not seen on the device: a glyph button on a card button and a progress bar on a card button (the tiles and rows
  use both).
- **Home with `native` ("Mix 1", round 15b; live-area y):** hero 8 to 140 (card 336 wide + the 104 px round button);
  five rows of 72 px with 8 px gaps from 152 (TV 368 wide + power button 72 x 72 `surface2` at x 392; Music;
  Library; Lights; Cameras); scene buttons 556 to 628 (4 x 103, 12 px gaps), the active scene's bar at 634; foot
  at 668. **Home row** (`homeRow()`): card r 14; glyph (`ico28`, ink1; amber for the TV while it is on) centred at
  x 56; name Geist 22 ink0 at x 88; state Geist 15 right-aligned, ending 46 px before the card's right edge, ink2,
  or amber while the thing is on (two textViews in one place, one empty); chevron (`right`, ink2) at the right; an
  amber bar 4 x 32 at x 26 while on. The whole row is the touch target and one focus stop.
- **Scene buttons** (Home): glyph over label (`sun`, `light`, `scene`, `power`; Geist 18, `surface2`), the active
  scene marked by the on-bar under it, as in `docs/style/components.png`.
- **App logos as glyphs (`applogos`, v2 firmware only).** Fonts `logo58` / `logo28` hold eight single-colour logos
  (`#e300` to `#e307`: Netflix, YouTube, Disney+, iPlayer, ITVX, Channel 4, Channel 5, Prime Video). With the word
  an app tile is one native button: logo glyph in the brand colour over the name, the on-bar inside. Apps page 1
  (those eight, in `favouriteApps` order) then offers no picture at all, and the Apple TV screen's two app pills
  use `logo28`. Apps without a glyph keep their logo picture on later pages. `checks/native.mjs` fails a picture
  URL on page 1.
- **`overdisc` needs `fwv2`.** The v1 `disc` font is 105 rows, so its glyphs never drew in 72 or 104 px buttons.
  v2 has `disc` (72 rows) and `disc104`; the round-button-as-two-glyphs variant is read only with both words.
- **A state block stays a picture** (empty, offline, loading): one a screen, rare, and its layout is the icon-left
  card of section 5.

---

### 6.4 Round 16 components (option words `adaptive`, `doorbell`, `scenes`, `smartkeys`; with `native`)

- **Lights hero** (`adaptive`, Home in the evening with nothing playing): the hero frame as ever, a 100 px bulb glyph
  button (amber when a light is on, no picture) in the cover's place, kicker LIGHTS, title "N lights on" / "Lights are
  off", the active scene, "Button: Relax"; the round button is a bulb on the amber disc. Live word ON (amber).
- **Doorbell alert with replies** (`doorbell`): banner y8 (84), still y104 (336), age line; replies at y488 (two
  218 x 72 text buttons, Geist 18, amber mark under the one the doorbell shows); Dismiss / Refresh / Camera at y576
  (three 144 x 72 glyph-over-label buttons, Geist 15). The foot says what the doorbell shows. Refresh is the start stop.
- **Scene buttons** (`scenes`): glyph over the name (Geist 18), surface2, radius 14, amber mark under the active one.
  Home: Movie (tv) / Music (music) / Relax (light) / Night (power). Lights: Bright (sun) / Focus (light) / Relax
  (scene), three 144 x 72 at y588, marks at 662, foot unchanged.
- **Night popup `zNight`** (`smartkeys`): full screen on the background colour, "Good night?" (Bricolage 28) and one
  line of what it does (Geist 15, ink1); Night 360 x 132 on the amber fill, then Turn off the remote and Cancel
  (360 x 104, surface2), glyph over label. Touch only, like the remote's own power question.
  With `power_menu` (23 Dec): "Switch off?" (Bricolage 28, no line under it); each button on the amber fill as Night;
  one is 360 x 132 where Night is; two are 360 x 120 at y186 / 320 (gap 14) and three 360 x 100 at y176 / 288 / 400;
  Turn off the remote and Cancel follow on surface2 (96 high at y474 / 584 for two, 88 at y532 / 632 for three).

## 7. Imagery

### 7.1 Art (album, playlist, programme)
- Radius 10 at 48–112 px, 14 at 240 px and up. Square, cover-fit; programme art that is not square uses the whole picture on a
  blurred copy of itself (`wholeArt`), never a crop that cuts faces or titles.
- **No text on art.** Captions go in a band below the picture (Library tiles) or beside it (rows, hero). Over a photo that
  fills its card, text sits on a black band of at least 55 %.
- RGB565 for photos (`p: true`).
- Placeholder: `surface2` square with the kind's icon (music, tv) at 38 % of the size, ink2. Library categories without
  meaningful art (the Music Assistant logo, a cropped blank playlist cover) use the placeholder or a 2 × 2 mosaic of real
  covers, never the provider's logo.

### 7.2 App icons
- App Store icons, radius 24 % of the size, trimmed of their grey rim (`ic: true`). Label 15 ink1 under it.
- In a four-up button (the Apple TV screen's iPlayer and Netflix, round 10): the icon at 24 px, radius 6, left of a
  15 px label, on `surface2`; one picture of the 32 768 B class.
- Without an icon: `surface` tile with the app's name 18/600 and the app's brand colour as a 28 × 3 bar. Never a block of
  brand colour.

### 7.3 Camera snapshots
- 4:3, cover-fit, radius 14. **Crop the camera's own burned-in timestamp** (the top ~5 % strip on UniFi images) and show our own
  time in the name band: camera name 15/600 ink0 left, time 15 mono ink1 right, on black at 55 %, 36 high.
- **Cameras are stills** (round 8). One snapshot, refreshed gently: never a stream, no LIVE badge (the near-live view
  is kept only behind the option word `livecam`, off). The band's time is the time the snapshot was taken (Camera and
  Doorbell with seconds, "09:32:15"; the grid's large picture hours and minutes).
- **How old it is, in words, natively.** Under every camera picture (one line for the grid) a native `small` textView in
  ink2, a `k…` variable updated on each poll: "Updated just now" (under 5 s), "Updated 15 s ago" (5 s steps), "Updated
  2 min ago", past an hour the time ("Updated 08:15", "Updated yesterday 08:15"). Never drawn into the picture. While a
  Refresh is fetched: "Refreshing…". A failed refresh (HA away, snapshot error) keeps the old picture and says
  "Couldn't refresh · updated 2 min ago"; with no picture at all, the screen's offline block. Never a blank picture.

### 7.4 Placeholders while loading
- `placeholderText` is required on every image button (firmware crash otherwise) and is drawn in the button's own background
  colour, so it never shows. The native background is the visible placeholder: a card never flashes white or blank.

---

## 8. Motion and feedback

- **No animation.** The firmware swaps state instantly. Screen changes use `ChangeScreen(id, 0)` within a screen (focus
  copies) and `±1` slides only between screens; nothing else moves.
- **Pressed**: `activeBackgroundColor` (lit) on every button.
- **Optimistic state**: the server shows the result at once (play ↔ pause, light level, volume, scene marked, "Turning on the
  TV") for up to 3–8 s or until the real state arrives. If the real state disagrees afterwards, show the real one and say so
  in the foot ("The TV did not respond").
- **The foot answers every action without a visible state** ("Added to queue", "Relax scene on", "Playing next"). 3.5 s, one
  line, sentence case, no full stop.
- **Repeat presses**: the same "start" within 5 s is ignored; power has an 8 s lock-out; held keys are thinned (see 10.1).
- **Swaps, not rebuilds**: changing content goes through variables (`text`, `image`, `value`) so the area is not rebuilt and
  nothing flashes its placeholder. A new picture is preloaded and swapped only when it has arrived.
- **Round 17 (option words, off unless written in `data/brain/ui-options`; v4+ firmware for the see-through ones):**
  - `instant`: a key that changes a state (play / pause, light on / off and steps, scene, speaker on / off) shows the
    result **on the remote, in the same press**: the copy's key switches to a twin screen whose overlay shows the
    predicted state and whose focus frame is **amber** (amber frame = "done, the house is catching up"). The server
    puts the remote back on the plain copy within about a second, and if the action failed the plain copy shows the
    real state. Never show a predicted state for long: a twin is left after one confirmed answer.
  - `volbar`: VOL / MUTE show a centred card (440 x 230, surface colour, radius 22): the target's name (Geist 22, ink1),
    the number (stock `xlargelight` 54 px, ink0) or MUTE, an amber bar 16 px high on the track colour, one quiet line
    (Geist 15, ink2). No picture. Gone 2 s after the last volume key, or at once with any screen-changing key or a tap.
  - `upnext`: Now playing's foot says "Up next: Title - Artist" (native, set in place).
  - `heroart`: Home's hero is one picture a state with the words on it (see-through text, two lines at most: headline
    Bricolage 28 or Geist 22, one Geist 15 line, never instructions such as "Button: Relax"), and one round action button
    (72 px disc, amber) on the picture's right with a Geist 15 label under it (Relax, Play, Pause, Turn on, Look). Backdrops:
    the cover's own colours blurred and darkened (music, TV), a warm amber glow (evening lights), the Frame drawn on a
    dusk wall (TV off in art mode), the doorbell still darkened. The Frame drawing: walnut frame, slim dark gap, pale mat,
    a quiet landscape with an amber moon. The TV row says "Art mode" / "Off", never a long caption.
  - `neutral`: night greys that sit on exact RGB565 steps (#212021, #292829, page #101010 to #080808), so cards stay
    neutral on the remote (the web greys turned teal: red keeps 5 bits, green 6).
  - `onepic`: a page of many small pictures becomes one picture with see-through native buttons and labels on it
    (Library grid, the list's cover column). Only texts that change rarely may be see-through (a change redraws the whole
    screen); bars and buttons whose state changes stay opaque.
  - `npart`: Now playing's cover is the backdrop (448 x 392), darkened at its foot, with the title and the line under it
    on it; the bar, times and buttons stay below, opaque.

---

## 9. Performance budget

### 9.1 What we measured (`data/brain/remote.log`, 2026-12-13)
- Wi-Fi delivery: a 190 kB camera frame takes ~0.9 s (≈ 210 kB/s).
- Screen entry (`zzon` → last picture, median): Home 1.8 s (10 pictures, 49 kB), Now playing 1.7 (5, 199 kB), Apple TV 2.3
  (7, 31 kB), Library 1.5 (6, 117 kB), List 2.6 (9, 185 kB), Item 2.5 (11, 64 kB), Queue 2.4 (11, 109 kB), Speakers 1.7 (7,
  35 kB), Lights 3.9 (8, 38 kB, two areas), Cameras 1.4 (4, 249 kB), Camera 6.4 (live, 866 kB in the window).
- A fit across those: **time ≈ 0.7 s + 0.15 s per new picture + ~1 ms per kB** (large photos stream at ~4.5 ms per kB). The
  number of pictures matters more than their bytes, until a picture passes ~100 kB.
- 4ZL sizes: median 4.7 kB, 90th percentile 49 kB, largest 269 kB (before the 200 kB cap).
- 138 picture requests answered 404 in one evening (stale hashes; fixed by `card-specs.json`): every 404 costs a request and
  leaves a blank.
- **2026-12-14 18:40–18:46 (round 9, `r9/measure.py`):** the remote's first poll comes 0.57 s (median; up to 1.4 s) after
  a music key and 0.5–1.15 s after a screen's `onLoad`, then about every 1.1 s: that part is the firmware's and cannot be
  shortened, so everything a key needs must be in that first answer. A picture is asked for ~0.25 s after the answer that
  names it and takes ~0.1 s + 1 s per 350–400 kB, three at a time. Our server answered guidata in 5 ms (median) and
  pictures in 0 ms (rendered ahead); the time went into rebuilt layouts, picture fetches and second polls.

### 9.2 Budgets (per screen, first paint, nothing cached)

| | Budget | Hard limit |
|---|---|---|
| First paint | ≤ 1.5 s warm, ≤ 2.0 s cold | 2.5 s |
| New picture URLs at first paint | ≤ 8 | 12 |
| New 4ZL bytes at first paint | ≤ 150 kB | 250 kB |
| One card (no photo) | ≤ 20 kB | 64 kB |
| One photo (art, app icon sheet) | ≤ 120 kB | 200 kB |
| Camera still | ≤ 80 kB first picture and every auto refresh (half detail); full detail once on opening and on Refresh | 200 kB (`cards.js` blurs above it; still over it: half detail only) |
| Decoded size per picture | ≤ 139 000 B (40 slots) for cards | one ≤ 300 000 (16 slots) hero and one ≤ 720 000 (16 slots) photo per screen; never the 1.2 MB class (3 slots) |
| guidata answer, idle | ≤ 0.5 kB | |
| guidata answer, on a change | ≤ 4 kB | |
| guidata answer, entering a screen | ≤ 8 kB | 12 kB (server cap) |
| Pictures of one slot class on a screen at once (round 9) | any number ≤ 65 536 B decoded; ≤ 16 of the 139 000 B class | ≤ 3 of the 300 000 B class (16 slots), ≤ 4 of the 720 000 B class counting a camera's half / full / next still, none of the 1.2 MB class (`r9/slots.mjs`) |
| A music key's result (play/pause, next, volume) | complete in the first answer after the key: 0 pictures to fetch | a cover not yet on the remote: the coarse one within ~0.5 s of that answer |
| Opening a screen the remote has built before | 0 layouts, 0 pictures, answer ≤ 1.5 kB | |
| In-place picture swaps | ≤ 1 per second per screen | cameras: 1 picture in flight, at most one new still every 5 s |
| Warm-up after a reload (round 11, `warmup`) | 1 layout or 1 picture an answer, 1 picture in flight; idle ≥ 5 s | held per class ≤ 30 / 40 (139 000 B), ≤ 8 / 16 (300 000 B), ≤ 8 / 16 (720 000 B); 60 offers a run |
| First visit after a reload, warmed (round 11, simulated) | 0 layouts, 0 pictures: drawn in the slide | layout only (pictures still to come): ≤ 0.5 s |

### 9.3 Rules
- **Must be native, never a picture:** flat shapes and backgrounds (`backgroundColor` + `edgeRadius`), progress and level
  bars, the focus ring, the header (title, clock, date, values), the foot (hints, toasts), pager text, and **any text that
  changes more often than about once a minute** (clock, elapsed time, volume, light level, frame rate, "x minutes ago").
- **Live numbers are native text** (round 7): a value the user steps with a held key (light level, speaker volume) is a
  live value (section 5) beside its card. The card then changes only when something visual changes (on/off, playing,
  available), so a step costs no picture and shows on the next poll.
- **A card holds only what changes rarely.** If one part of a card changes often, that part becomes a native textView or bar
  laid over the card, and the card stays one cached URL.
- **Same description = same URL = cache hit.** Use the standard sizes in 4.2/4.3 so a button drawn on two screens is the same
  picture. Do not put the screen's name, a page number or a timestamp in a card that could otherwise be shared.
- **Icons separate from labels** only when that saves fetches (an icon used on many screens). Otherwise one card per button.
- **Text-only buttons are native** (round 6): a button whose picture would only be a word is a native button (section 5). Keep
  pictures for art, app icons, cards with two lines or a figure, and buttons whose icon carries meaning (transport, power).
- **Nothing layered** until it is proven on the device: no native element drawn over a picture or another button. Native
  text and bars sit beside or under pictures, never on them.
- **Photos last.** Lay out cards so the native backgrounds paint first; art and cameras arrive after them.
- **Cameras are stills, refreshed at most every 5 s, never queued** (round 8; 2026-12-14 09:31–09:32 a near-live view
  and a 4 s grid refresh kept the remote's Wi-Fi busy with 130 kB frames taking 2–4 s each, and 15 BACK and 3 MENU
  presses went unanswered for 25 s). A new snapshot is sent only when nothing else is on its way to the remote, the
  radio has been quiet for 3 s (5 s on the grid), no key or touch came in the last 5 s, no server jump is waiting, and
  the remote is in use (90 s, the poke's window). Auto refreshes are half detail; full detail once on opening and on
  Refresh. The grid refreshes one picture at a time, each about every 30 s. Target: the radio idle ≥ 80 % of each cycle.
  The snapshot is fetched from HA before its card is offered, so a failure keeps the old picture.
- **The way out never waits for the radio.** BACK on a screen with a fixed parent is a native `ChangeScreen` (plus a
  `TriggerAction` before it that tells the server at once). Server-routed jumps (`zzback`, MENU → Lights) wait for a
  poll, which a busy remote may answer late: they are kept 10 s, dropped if the remote is no longer on the screen they
  were asked from, and camera refreshes pause while one is waiting.
- **Slot classes** (round 9). The firmware keeps decoded pictures in fixed pools (KNOWLEDGE 8e): 500 × 32 768 B, 160 ×
  65 536, 40 × 139 000, 16 × 300 000, 16 × 720 000, 3 × 1 200 000. A repeated element (list row, tile, thumbnail) must
  decode to ≤ 139 000 B (w × h × 4): 448 wide means ≤ 77 high. Seven list rows of 448 × 80 (143 360 B each, so the
  sixteen-slot class) made the remote drop one row to load the next and fetch the same pictures in a loop for as long as
  the screen was open (2026-12-14 18:45, "Artists keeps jumping around"). The larger classes are for one hero or photo a
  screen. `r9/slots.mjs` counts them; the server logs `REFETCH LOOP` when one picture is fetched 4 times in 10 s.
- **Picture formats** (round 12). A decoded picture costs w × h × 4 bytes as 4ZL with transparency, and **w × h × 3**
  as a baseline JPEG (option word `jpeg`) or as 4ZL with 3 bytes a pixel (`rgb3`); `specBytes()` in `src/cards.js`
  counts it. JPEG is for a card that is mostly a photograph (a camera still, a cover, programme art: 60 % of the card
  or more): 4:2:0, quality 76, not progressive, standard Huffman tables. 3-byte 4ZL is for the other cards with a
  picture in them. Both are opaque: `ib()` draws the page gradient at the card's height and the card's background into
  the picture, so the rounded corners look as before; the price is that the pressed colour no longer shows through
  (the focus frame and the action still answer the press). Cards without a picture stay 4-byte 4ZL with transparency.
  The 2-byte formats are not used (their layout is unknown).
- **The layout never depends on the content** (round 9). Anything that differs from track to track or item to item is a
  variable (a picture, a text, a bar value), never an attribute in the layout: Now playing's cover had the track's title
  as its `placeholderText`, so every new track rebuilt the area (blank flash, every picture drawn again; 19 of 22 skips
  in the log).
- **A screen is built once** (round 9). The remote keeps a screen's content while it is elsewhere, so a later visit only
  sets what changed (`enter()`); the layout is not sent again. The camera screens are the exception (their first layout
  waits for the snapshots).
- **One URL per picture, whoever names it** (round 9). Music Assistant names one cover two ways (`?size=512` from a queue
  item, `?size=512&fmt=jpg` from the player); `canonArt()` makes them one, or the remote fetches 100 to 195 kB twice.
- **What the next key needs is sent ahead** (round 9; replaces "preload the likely next screen"). While the remote is idle
  (1.5 s after a key, nothing on its way) and in use (2 minutes): the other face of play/pause, the next track's cover,
  hero card and tile (`aheadPics`), and the variables and pictures of the screens one press away **that the remote has
  already built** (`nearSync`, the NEAR map), three pictures an answer. Then a key's result is complete in the first
  answer after it. Pictures for screens the remote has not built yet stay behind `prefetch` (off).
- **Warming is paced, counted and off the key path** (round 11, option word `warmup`, off until proven; KNOWLEDGE 8g
  round 11). Anything sent for a screen the remote has not opened yet (a layout, a picture) goes out one thing an
  answer and **one picture at a time, never queued**; only when no key, touch or screen change came in the last 5 s
  and nothing else is on its way; never a camera picture; each picture once. The server counts what the remote holds
  per slot class since its last gui_xml fetch and warms nothing into a class at **75 % (30 of the forty 139 000 B
  slots; 8 of sixteen in the 300 000 B and 720 000 B classes)**. A picture the remote asks for again closes its class;
  a `REFETCH LOOP` ends the run. A key during warming must be answered as fast as without it (`r11/sim11.mjs`).
- **A wrong picture is worse than none.** After a track change the cover is shown at once (coarse first, `now`), not
  preloaded behind the old one: the old cover next to the new title would be wrong for a second or two.
- **Count before shipping.** `scratchpad/build/check.mjs` previews; `loadtimes.py <since>` after a device run. A new screen that
  misses the budget is redesigned (fewer pictures) before it is optimised (smaller pictures).

---

## 10. Interaction rules

### 10.1 Key map (one set of rules)

| Key | Everywhere | Exceptions |
|---|---|---|
| VOL+ / VOL− / MUTE | Living Room Sonos (music and TV sound). Held: repeats, throttled | **With `smartkeys` (round 16):** with no TV and no living room music, the downstairs speaker that plays; MUTE acts on release and **held pauses everything** |
| POWER | short: TV on/off (8 s lock-out). Held 2 s: the remote's own power-off question; the release after it is ignored | **With `smartkeys`:** held asks our `zNight` popup: Night (scene), or the 1 to 3 buttons of `power_menu` / Turn off the remote / Cancel |
| HOME | Home, way back emptied | none |
| BACK | back to the screen you came from | Home: nothing. **TV contexts** (Home while the TV is on, Apple TV screen, Now playing showing the TV): the Apple TV's back |
| Header back arrow | always screen back, also in TV contexts | |
| MENU | nothing (Lights, Cameras, Camera, Doorbell, Apps) | TV contexts: Apple TV Home (Apple TV screen: held = Control Centre). Home, TV off: Lights. **With `native` (round 15b):** Now playing (music), Library, List, Album, Speakers: the Queue; Queue: Speakers |
| Arrows | move the focus only; DOWN past the last row / UP past the first turns the page on paged lists | Apple TV screen: the Apple TV's arrows. Speakers and Lights rows: LEFT/RIGHT = that row's volume / level. Camera, on Refresh: LEFT/RIGHT = previous / next camera |
| OK | activates the focused element (held on a list item: add to queue; on a speaker: move the music there) | Apple TV screen: Apple TV select. Camera and Doorbell alert: the start stop is Refresh, so OK takes a new still. **With `adaptive`**, Home's lights hero (evening, nothing playing): OK opens Lights |
| CH+ / CH− | next / previous page on paged screens | Home, Now playing: next / previous track (±10 s on TV). Apple TV: ±10 s. Camera: next / previous camera. **With `native` (round 15b):** Library and Speakers (no pages): next / previous track |

Held keys repeat every 80 ms on the remote; the server lets through one track step per 600 ms, one page per 300 ms, one camera
per 350 ms, one play/pause per 350 ms, Apple TV keys per 140 ms, speaker volume per 200 ms, light steps per 350 ms.
CH+ always means "forward". A new screen may not give a key a meaning outside this table; if it needs one, change this table.

### 10.2 BACK, screen by screen

Key and header arrow are the same unless stated. Screens with one way in go back on the remote itself; the others send
`zzback` and the server answers in the next poll (~0.5 s) with `ChangeScreen`, from the stack it keeps from `onLoad` reports.

| Screen | BACK |
|---|---|
| Home | nothing (TV on: key = Apple TV back) |
| Now playing | where you came from, via server (showing the TV: key = Apple TV back, arrow = screen back) |
| Apple TV | key = Apple TV back; arrow = Home |
| Apps | Apple TV screen |
| Library | where you came from (Home or Now playing), via server |
| List → Library, Item → List | on the remote |
| Queue, Speakers | where you came from, via server |
| Lights | Home |
| Cameras | Home (Cameras tile), on the remote (round 8; was via server) |
| Camera | Cameras, on the remote |
| Doorbell alert | Home, on the remote (round 8; was "where the remote was when it rang", via server). With `doorbell` (round 16) also its Dismiss button |

The camera screens' BACK sends `zzleave.<screen>` just before the native jump, so the server stops their pictures at
once even if the parent's `onLoad` report is late. MENU does nothing on the camera screens.

BACK returns to the focus stop you left from.

### 10.3 Focus
- Every focus screen has a start stop: the screen's hero or its first useful item (the now-playing card, the current queue
  track, the first light, Play on an item). Never an empty or disabled element.
- Order: arrows go to the nearest stop in that direction, same row or column first. Every stop must be reachable from the start
  with arrows alone (`check.mjs`).
- Stops are fixed per layout. An empty list therefore puts its empty-state block in the first stop's rectangle; unused stops
  further on are skipped by pointing their neighbours past them, or the list is drawn so every stop has content.
- A stop covers everything OK acts on. A value row is one stop (LEFT/RIGHT change its value, OK toggles).
- Remote-mode screens (Apple TV, single camera) have no ring; their foot says so once ("Arrows, OK and Back: Apple TV. Menu: its Home").

**Round 15b: every key, screen by screen** (checked for every focus variant by `checks/keys.mjs`; "n" = only with
the word `native`). VOL+ / VOL- / MUTE (Living Room Sonos), HOME (Home) and POWER (TV on/off; held: the remote's
power-off question) are the same on all 13 screens. The TR2 has no transport keys: its keys are HOME, BACK, MENU,
POWER, MUTE, VOL+/-, CH+/-, the four arrows and OK.

| Screen | BACK | MENU | CH+ / CH- | Arrows | OK (held) |
|---|---|---|---|---|---|
| Home | TV on: Apple TV back; else nothing | TV on: Apple TV Home; else Lights | next / previous track (TV hero: +/-10 s) | focus | the focused card; hero = play / pause, or the Apple TV remote when the TV is the hero |
| Now playing | screen back (16 Dec; without `native`: Apple TV back while the TV is shown) | TV shown: Apple TV Home; music: Queue (n) | next / previous track (TV: +/-10 s) | focus | focused button (start: play / pause) |
| Apple TV | Apple TV back (held: its long back) | Apple TV Home (held: Control Centre) | +10 s / -10 s | the Apple TV's arrows | Apple TV select (held: long select) |
| Apps | Apple TV screen | nothing | next / previous page | focus; past the edge turns the page | open the app |
| Library | screen back | Queue (n) | next / previous track (n) | focus | open |
| List | Library | Queue (n) | next / previous page | focus; past the edge turns the page | play / open (held: add to queue) |
| Album | List | Queue (n) | next / previous page | focus; DOWN past the last row turns the page | play, shuffle, play next, a track |
| Queue | screen back | Speakers (n) | next / previous page | focus; DOWN past the last row turns the page | jump to the track; Shuffle, Repeat, Clear |
| Speakers | screen back | Queue (n) | next / previous track (n) | UP / DOWN focus; LEFT / RIGHT that speaker's volume | speaker on / off (held: move the music there) |
| Lights | Home | nothing | nothing | UP / DOWN focus; LEFT / RIGHT that light's level | light on / off |
| Cameras | Home | nothing | nothing | focus | open the camera |
| Camera | Cameras | nothing | next / previous camera | LEFT / RIGHT camera, focus | new still |
| Doorbell alert | Home | nothing | nothing | focus | new still; Live |

**BACK reacts on the remote itself (round 15c, with `native`).** Library, Queue and Speakers (key and header arrow)
and Now playing's header arrow go to their usual parent at once and tell the server (`zzbl.<screen>`); the server
follows with one jump only when the real way back is another screen or another row. Since 16 Dec Now playing's BACK key does the same (always screen back;
the Apple TV's back is on Home and the Apple TV screen only). A new screen with several ways in must do the same: a local jump to its usual parent plus the report,
never a server-only BACK.

Kept deliberately: MENU does nothing on the house screens (lights, cameras, apps) because nothing there is the
obvious second action and a key that surprises is worse than a key that rests; CH never changes a light.

### 10.4 Hints
- One line in the foot, only where the screen has a non-obvious key: the TV context ("Back = Apple TV back"), value rows
  ("Left and right: level"), pagers ("2 / 4"), the alert ("Back closes"). Otherwise the foot is empty or shows "Next: …".
- Never explain the obvious (OK, arrows on a grid). A toast always wins over a hint.
- **Round 15b, with `native`: the foot names the one key that matters most**, short, after the pager: Home "Menu:
  lights" (TV on: "Back and Menu: Apple TV"), Now playing "Next: ..." or "CH: next track - Menu: queue", Library
  "CH: next track - Menu: queue", List "2 / 4 - Hold OK: add to queue", Album and Apps "2 / 3 - CH: page", Speakers
  "Left and right: volume - Hold OK: music here", Lights "Left and right: level", Camera "Left and right: camera".

### 10.5 Empty, loading, offline
- **Loading**: nothing for up to 1 s (native backgrounds already show the layout); then the empty-state block with "Loading".
- **Empty**: the empty-state block with what to do next ("The queue is empty" / "OK opens the library"), and OK does that.
- **Offline**: one block per screen, the service named ("Music is offline", "Home Assistant is offline") and "Reconnecting…".
  Hide controls that cannot work; never show an amber play for a player that is offline.
- **A session left behind is not "now"** (round 10): a TV programme that is not playing and has not changed for 20
  minutes is not shown; the app's icon and name stand in, with "Nothing playing", and the bar and skip buttons go.
- **Unavailable item** (a light HA reports unavailable): the row shows "Unavailable" in ink2, no bar, −/+ hidden, still focusable
  so the ring does not jump.

---

## 11. Pre-ship checklist (any new or changed screen)

1. **Firmware rules** (`check.mjs` passes): every image button has a non-empty `placeholderText` and `placeholderTextColor`;
   every variable name starts with `k`; every `ChangeScreen` target exists; Clone sources come first; only element types and
   attributes the brain's own file uses; nothing but native elements in the header.
2. **Budget** (9.2): ≤ 8 new pictures and ≤ 150 kB at first paint; no picture over its slot class and no repeated
   element over 139 000 B decoded (`r9/slots.mjs`); nothing in the layout that changes with the content (`r9/flow9.mjs`); nothing that changes every
   second is inside a picture; measured with `loadtimes.py` after the first device run.
3. **Touch**: every target in the live area ≥ 72 × 72 with ≥ 8 px to its neighbours (`touch.mjs`). The header is 70 px high, so
   its controls are the exception: back 100 × 70, and the right-hand button 104 × 48 as in section 5.
4. **Keys**: every key does what 10.1 says; BACK per 10.2; the start stop is useful; every stop reachable; no ring around nothing.
5. **One hero, one amber fill**; amber elsewhere only for things that are on.
6. **Type**: only scale sizes; nothing under 15 px except the 13 px eyebrow; ink2 not on lit or surface2; sentence case;
   native text ASCII-folded and pre-cut.
7. **Both themes** previewed (`NEEO_THEME=day|night`), and the offline and empty states previewed (`previews/states*`).
8. **Feedback**: every action changes something on screen or in the foot within a second.
