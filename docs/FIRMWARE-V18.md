# Remote app firmware v18: the screen stays on on the dock (2026-12-23)

v18 = v17 with the **docked screensaver's firmware part**: on the dock the LCD can stay on, with its brightness following
the room light between limits the server sets (or a fixed level, or dark at night). Version **0.54.18**. It was built and
verified offline with `tools/fw/build_v18.py` and `tools/fw/verify_v18.py`: 31 of 31 checks pass, emulation included.
It is not yet installed.

v17 (the Wi-Fi move) and v18 were split. The Wi-Fi move needed no new research. The dock needed the power and backlight
state machine (below), and the server's docked screen is a new screen in `src/ui.js` (§5, not built here).

## 1. What the stock app does on the dock (decompile, FIRMWARE-V8.md §1)

- **PowerManager** `0x20001574`: `+0x1E` the state (5 = DOCKED, 2 = lit on the dock, 0 = off the dock), `+0x20` the
  backlight object (`+0x24` saved level, `+0x25` 0 normal / 1 dim / 2 off).
- **Entering DOCKED** (`0x080F0AC4`): if config key 11 (POWER_LCD_OFF_DOCK, default "1", in `/flash/appconfig.xml`,
  nothing sets it over Wi-Fi) reads non-zero: backlight 0 (`0x080F5F3C`) and LCD off (`0x08109D88(0)`). Then state 5.
  With key 11 = 0 nothing is turned off: the screen stays as it is. That the GUI keeps drawing there is inferred
  (threads are not suspended on the dock, and a pushed ChangeScreen runs in DOCKED, FIRMWARE-V8.md); not yet seen.
- **Brightness** (StateManager, every 8 ticks = 3.2 s): MeasureALS (`0x080F7FF8`) takes the brighter of the two light
  sensors, `/400`, clamped to 1, `^0.2`, `* 8`, into a ring of 8; the average is rounded to a whole **k = 0..8**
  (`0x080F80C4`); SetBrightness (`0x080F5E84`) sets `40 + 60 * k / 8` (in a ramp) when the backlight state is normal.
  So the stock range is 40 to 100 in 9 steps, and it runs on the dock too.
- **Leaving DOCKED**: a key (the keypad thread's wake flag): state 2, backlight restored to `+0x24`; lifting: state 0.
  Touch does not wake a docked remote.

## 2. What v18 changes

| | where | what |
|---|---|---|
| P40 | `0x080F9154` | v17's `nop.w` (the old wifiPass read) -> `bl READS`: UpdateFromGuiXml also reads appConfig `dockLcdOff` -> key 11, `dockMin` -> key 0x21, `dockMax` -> key 0x22 (0x21/0x22 memory only) |
| P41 | `0x080EBA2E` | the StateManager's `bl SetBrightness` -> `bl BRIGHT` |
| P42 | `0x081CA2BC..0x081CA3C8` | READS, BRIGHT, FIND, ATOI, literals and the three names, after v17's MOVE in the ROMFS padding (220 B of code) |
| P21 | | "0.54.18" |

**BRIGHT**: in state 5 with the backlight normal and `dockMax` a number of 1 to 3 digits:
`level = dockMin + (min(dockMax,100) - dockMin) * k / 8` (dockMin absent = 0, above dockMax = dockMax), set in 250 ms
when it differs from the current level. `dockMax` 0 = dark. In every other case (off the dock, lit on the dock after a
key, no dockMax): the stock SetBrightness with the same arguments. It reads the config vector without making entries.

Memory at start is v17's (and v16's): no new RAM. Keys 0x21/0x22 exist only once a gui_xml has set them.

## 3. The server (src/dock.js, brain.js, settings)

- `remote.dock_screen` in the config (setup page Config): `enabled`, `brightness` (`follow_room` | `fixed`), `min`,
  `max`, `level`, `night_off`, `night_start`, `night_end` (server time zone).
- gui_xml's appConfig (firmware v18 or later only): `dockLcdOff="0" dockMin=… dockMax=…` when enabled (at night
  `dockMax="0"`); `dockLcdOff="1" dockMax=""` (stock) when not. Builds before v18 get nothing new.
- The night starting or ending writes reload-now (appConfig is read only with a gui_xml), checked once a minute.
- While the screen is kept on, firmware v8's dock wake (odd powerSaveTimeout) is held off: a content change would
  otherwise wake the remote out of DOCKED (state 2, then the stock idle timeout).
- 23 Dec: **the dock mode** (src/remoteprefs.js, data/brain/dock-mode; the remote's Settings > Dock, or Status):
  `screen` (the attributes above, powerSaveTimeout even), `awake` (stock dark dock, powerSaveTimeout odd: v8's dock
  wake), `sleep` (stock dark dock, even). `enabled` now means the docked screen is set up, so Screen can be chosen; it
  is the default until another mode is chosen (else Awake, unless the old data/brain/dock-awake said off). Screen is
  not offered below v18. The stall hold gives Awake. A choice applies at the next gui_xml (the Settings row says "on
  reload"); the night watch compares against the mode of the last gui_xml, so a choice never reloads the remote by
  itself.

**Update rate.** DOCKED polls every ~31 s (the stock re-arm, FIRMWARE-V8.md). A faster tick on the dock is cheap in the
firmware (P19 already returns 250 ms with the dock switch), but it would mean a poll every 250 ms all night; it is left
at 30 s. If the docked screen needs a live clock, the cheapest is a per-minute delay: a small change to v8's POLL (not
in v18).

## 4. Verification (`verify_v18.py`, 31 checks)

Against v17 (ROMFS, MOVE, only the four sites differ); the StateManager call site, SetBrightness's gate and scale, k
being a whole 0..8, the DOCKED entry's key 11 check, the registers at P40; the new code reached only from P40 and P41.
Emulated: UpdateFromGuiXml's reads (wifiMove, dockLcdOff, dockMin, dockMax, then the stock ones; never the Wi-Fi name
or password); BRIGHT in every power state, both dimmed states, six unusable dockMax values, k = 0..9 and eight value
cases, and "already at that level". Each run keeps r4..r11 and sp and writes only its own stack. Pins: `CODE_PATCHES.v18`,
`ROM_CODE.v18` (P39 + P42).

## 5. The docked screen's content (`src/ui/docked.js`, `dockCheck` in `src/ui.js`, 23 Dec)

The firmware keeps the screen on; what it shows is the server's screen `dock` (built only with
`dock_screen.enabled`, acted on only with firmware v18 running).

- **When.** The server does not see the power state; it reads it from the polls. Two poll gaps in a row of 25 to 45 s
  (DOCKED re-arms about every 31 s) and no key or touch for 90 s: a ChangeScreen to `dock` in the next answer (as a
  pick-up jump). Not while the doorbell minute is on, not on the doorbell screen, not during another jump, not in
  the night window (`night_off`: the screen is dark then).
- **Back.** On `dock`, a poll less than 20 s after the last (a key wakes the remote, or it is lifted: it polls at
  once) sends it to what matters now, as a pick-up: Now playing, the Apple TV screen, or Home. OK or CH go Home too.
- **What it shows.** Music playing on the living room: its cover (384 x 384), title, artist and album under it, the
  time small above (a 256 x 76 picture); OK on the cover opens Now playing. Else the Apple TV playing: the same with
  the programme art (448 x 252), the programme and the app. Else the clock, the date and the weather (the first
  `weather.*` entity of Home Assistant). Updates come with the dock polls, so the clock is at most about 31 s behind.
- **The look (23 Dec, later: the owner: "make it look nicer, remove the border").** A bedside clock, dark and calm. The screen
  is `bare`: no header (no title, no back arrow) and no stops, so no focus frame; its one live area runs from under
  the status bar to the foot (480 x 770). OK and CH+ / CH- are keys of the screen (Home); BACK goes Home too. The time
  is a picture, Bricolage at 150 px (the native faces stop at 28), the colon in a muted amber and fixed in the middle
  (12h: smaller, centred, with am / pm); the date natively under it (Geist 22); the weather a small picture: a Lucide
  icon (amber for sun and clear skies), the temperature, the word ("Partly cloudy"). No foot. Each picture's page is
  the theme's page colour cut to 5 bits a channel (as the Heating dial), so it sits flat on the native page.
  A camera as a part: a 448 x 252 still under the weather; as the background: the still across the top (480 x 430),
  its foot fading into the page, the clock, date and weather under it.
- **Traffic.** One small picture a minute: the clock (448 x 140 at 2 bytes a pixel, under the 139 000 slot). The next
  minute's picture is sent ahead at the dock polls (ui.js, `offer` once each), so at the minute it is set at once,
  without a preload and a switch one poll later. The weather's picture changes only with the weather; the date is text.
- **The doorbell** needs nothing new: its alert screen is pushed as always and, with v18, is seen on the dock
  without waking the remote. (Its live camera there would need the remote to poll faster than it does on the dock:
  left for later.)

## 6. Install and test plan

1. After v17 has been installed and its Wi-Fi test done: `v18` in fw-patch, dock install. fw-running `v18`, 0.54.18.
2. Without `dock_screen` in the config: on the dock the screen goes dark as before (stock). Check that.
3. Add `remote.dock_screen: { enabled: true }`, restart, reload the remote. Put it on the dock: after the charging
   animation and the idle timeout, the screen should stay on. Cover the sensors / switch the light off: within a few
   seconds it should dim towards `min`. The remote's log shows no "Setting Brightness" lines on the dock (BRIGHT does
   not log); off the dock it does again.
4. A key on the dock lights it normally (stock); lifting it too.
5. `night_off` with a start a few minutes ahead: at that minute the server logs "dock screen: … from now on", the
   remote reloads at its next poll and goes dark on the dock.
6. If anything looks wrong: `enabled: false` (stock dock behaviour, no reinstall), or v17 again by the dock route.

## 7. Risks

- **Key 11 in the file** (accepted by the owner, 23 Dec). The config writer runs after a Wi-Fi move or a settings change; it would store key 11 = 0.
  The server sends `dockLcdOff` in every gui_xml (0 or 1), so it is set again at each start; on another server or the
  brain, a remote with a stored 0 would keep its screen on when docked (as if enabled) until it is set back.
- **The screen on all night** (backlight at `min` in a dark room unless `night_off`): the remote is on its charger.
- **After a key on the dock** the backlight returns to the level saved at the last dim (`+0x24`) for up to 3.2 s,
  until the stock SetBrightness runs.
- The config vector is read without a lock, as MOVE does (v17); entries are made only when a gui_xml is applied.
