# Changelog

All dates are 2026. Newest first; each date groups that day's commits by area.

## 25 December

- **Firmware:** v21 is installed. It is v20 with 24 more icons in the remote's own icon font. House: moon, door, lock, flame, thermometer, fan, blinds, plug. Media: search, heart, list, cast, mic, radio, podcast, film. Status: battery, wifi, warning, info, clock, calendar, cloud, rain. The designer offers all of them. On older firmware each new icon draws as a similar old one, never as a blank.
- **Reliability:** fixed a crash that turned the remote's screen black and then left it restarting in a loop. The rounded focus frame trial (`roundfocus`, 24 Dec) drew each corner as one bar per pixel row, about 8,500 elements, and made the screens file 988 kB instead of about 236 kB. The remote ran out of room building it. The trial is removed. The server now refuses to send a screens file over 600 kB, sends the last good one instead and raises an alert, and a test fails if the screens grow past 400 kB. The remote's own log uploads, which had stopped on 24 Dec, came back with the fix. v21 was first suspected and rolled back to v20, then reinstalled once the real cause was found.
- **Screens:** Home's banner can show the weather (opt-in, off by default): clouds, rain, snow, sleet, hail, fog, thunder or wind, drawn in the sun's corner by day and by night, with no text. It follows Home Assistant's weather entity and stays clear of the album art and titles. Switch it on with Settings > Weather on the remote, Remote settings on the setup page, or `home.weather: true`.
- **Screens:** Heating uses the new thermometer icon on v21 (the stock one before).
- **Screens:** Settings on the remote has a ninth row, Weather; the rows are a little shorter so all nine fit.
- **Screens:** the remote now switches between the day and night themes by itself. Before, only Home's banner changed at sunrise and sunset, and the rest waited for a reload. On Auto, once the sun flips and the remote has been left alone for 45 seconds, the server tells it to reload in the new colours (at most once every 5 minutes).
- **Setup page:** the designer's Heating row shows the thermometer (it still showed the sun).
- **Docs:** the README opens with a Features section: every screen, with pictures drawn by `tools/screenshots.mjs` from the example house, and how music search works.
- **Setup page:** the designer's preview opens on Day or Night to match the time of day, and its banner follows the sun like the remote's.
- **Docs:** a new [getting started guide](docs/GETTING-STARTED.md). You do not need to root the brain: the standard brain accepts the takeover command. The README is shorter, with the reference sections moved to [docs/REFERENCE.md](docs/REFERENCE.md) and this changelog to its own file.

## 24 December

- **Firmware:** upgrades start when they should. On the stand with the docked clock screen, the clock's picture every minute no longer counts as "the remote in use", so the install starts; keys, a live camera or a screen you open still hold it. The firmware files are checked as soon as you ask for a build, so the first restart after Install installs it (before, the check was still running and the restart went by). Install on Status now also works by turning the remote off and on, and Status says the step: waiting, installing, done or failed. The README has a short "How to upgrade the firmware" and a Recovery section.
- **Firmware:** v20 is installed on the remote. A server-only test on v19 first: a 304 × 228 picture was steady and 312 × 232 wobbled, so the wobble comes from where the frame sits in the remote's memory, not the copy's length. On v20, which swaps the frame in instead of copying it, 320 × 240 and the full 448 × 336 are steady.
- **Performance:** Smooth, the default camera preset, is now 448 × 336 at full detail on v20 (about 1.6 frames a second, limited by the remote's own decode and draw), and is cut to 288 × 216 on earlier builds. New test sizes `s304` and `s312`.
- **Screens:** the Heating dial can update its number without a full redraw (v20, option word `varlocal`).
- **Screens:** the live camera shows a centred "Loading..." until its first frame, in place of the firmware's "LIVE" at the left.
- **Screens:** Home's banner sky follows the sun, so after a night the morning banner is no longer the amber dusk while the page waits for its next reload.
- **Screens:** the white focus frame can have rounded corners (trial option word `roundfocus`, firmware v4 and later). The corners are built from the same solid bars as the sides, row by row, with a radius that keeps an even gap around the cards and the Home banner. A first try with the firmware's own rounded button frames came out grey at the corners, because those 1 px lines are antialiased.
- **Screens:** the light arrows always reach the ends: a light at 99% now goes up to 100%, and one at 1% goes down to Off. A level within 2% counted as already reached, so 99% stopped short. This is fixed in all three places that step a light: the Lights screen, a focused light row, and the instant feedback overlay.

## 23 December

- **Screens:** Settings is redesigned in our own style (one list of eight rows: Reload, Dock, Brain radio, Camera picture, Theme, Firmware, Problems, About), and the dock switch becomes three modes: Screen (the docked screen, v18), Awake (dark but reachable, v8) and Sleep (as stock).
- **Screens:** Settings no longer has the stock UPGRADE button (our builds install over the dock), About sits beside Reload, and Firmware on the remote only shows the state, because the remote's presses arrive over UDP, which anyone on the LAN can forge; installing is confirmed on the setup page.
- **Screens:** the menu that holding POWER opens is configurable (`power_menu`): one to three buttons of your own above Turn off and Cancel, each running a house scene or its own steps; without it you get Night as before.
- **Screens:** scene steps can now set an option on a Home Assistant select (`select_option`), and the steps after it wait for it; a new `frame.update` step refreshes an external picture-frame service and never stops the scene if it fails.
- **Screens:** Heating shows one large card a room for one to three zones, with a dial picture of the room and target temperatures and - / + step buttons; more zones keep a list. The step buttons now take the card's colour, and a step redraws only a small number picture, so the dial no longer flickers.
- **Screens:** the Home banner no longer has a round play / pause button: a touch opens the TV or Now playing, and the greeting's sun or moon shows there.
- **Screens:** BACK and MENU on Home stay on the remote and never reach the Apple TV; MENU on Home opens the Apple TV screen, and on the Apple TV screen with the TV off BACK leaves the screen instead of waking the Apple TV.
- **Screens:** the docked screen is a bare bedside clock (a large time, the date, the weather, the music or camera), with the next minute's picture sent ahead so the minute flips without a download.
- **Screens:** the Apple TV screen loses its header power icon (the big button stays), and Home's rows no longer flash when pressed.
- **Performance:** the live camera picture gets presets (Tiny, Smooth, Balanced, Sharp; `remote.live`, Settings > Camera picture, or option words). Device tests found that the whole-screen wobble follows the frame's area, not its rate: 288 × 216 and smaller are steady, 320 × 240 and larger wobble, so Smooth, the default, is now 288 × 216 at full detail and at most 3 frames a second, and Tiny is 224 × 168.
- **Firmware:** v19 uploads each LTDC FIFO underrun (the panel's scan-out running short) to the server's log, and adds a DMA2D gap (`remote.live.dma2d_gap`, option word `dmagap=`) to give the scan-out its share of memory. On the remote, gaps of 8 and 64 did not stop the wobble, nor did the trial option word `live0`; the smaller picture above did.
- **Firmware:** v17 lets the setup page move the remote to another Wi-Fi network without the brain (rebuilt so the move carries a one-time token), and v18 keeps the screen on while docked, its brightness following the room light within limits you set.
- **Reliability:** remote problems become alerts: a poll stall (keys arrive but the remote no longer polls) or the remote's own crash report shows on Status, in the viewer, on the remote's Settings > Problems and as a Home Assistant sensor, with an optional Pushover notice. A freeze after waking from the docked screen holds the dock mode at Awake until you clear it.
- **Reliability:** one rule for every screen stops the OK release that follows opening it from being run as a press, and the brain relay refuses to loop back to itself.
- **Setup page and designer:** a setup guide walks a new install through ten steps (connections, room, brain and pairing, our screens, firmware, Wi-Fi, a starter Home, the docked screen, a summary), each with a live check and a confirm before anything is written.
- **Setup page and designer:** the designer edits Home's rows, the scene row, house scenes, Home's keys, the POWER-hold menu, the docked screen, cameras and the doorbell, speakers, the Library and Now playing, with a live preview drawn as the remote draws it.
- **Setup page and designer:** the viewer (behind the setup page's login) replaces the old simulator: it draws what the remote is sent, and its actions are a dry run unless you switch Live on.
- **Setup page and designer:** Status says what is off and why (Home Assistant, Music Assistant, the Apple TV bridge, MQTT, the live camera, option words, the docked screen, firmware), greys switches your firmware lacks, and has the remote's settings (dock mode, camera picture, theme); the setup page has a mode control.
- **Setup page and designer:** flows are Home Assistant's: a scene step may also run an automation or press a button, and an event shows up in Home Assistant as a device trigger (over MQTT).
- **Setup page and designer:** new installs get sensible defaults: with no option-word file and firmware v2 or later, the newer layout's words; the brain radio on unless standalone; and on a fresh data folder each new firmware build waits for **Install vN** on Status before it installs itself. Existing installs keep what they had.
- **Security:** the live picture and the Wi-Fi move are served only to the remote's configured address and need tokens checked in constant time; Status shows the MQTT broker's real state.
- **Docs:** three review rounds rewrote the docs for a newcomer (docs/SETUP.md, the README's modes, Docker, option words, environment), Docker and the deploy script got neutral defaults, and the house's own details left the public docs and code.

## 22 December

- **Firmware:** v14 downloads the app image into one large slot, so later builds install by the normal dock route.
- **Firmware:** v15 adds the live camera picture (a picture address that keeps fetching new frames), and v16 repaints only the live picture on each frame instead of the whole screen.
- **Screens:** the Camera and Doorbell screens show a live picture on v15 or later (frozen after 2 minutes without a key, stills on older firmware), and the option word `nolive` turns it off without a restart.
- **Security:** the live picture fails closed: it is served only to the remote's fixed address, and the camera stream is read only from a console whose certificate is pinned.
- **Reliability:** the recovery-mode install offers the chosen build in every manifest, and About reports the firmware the remote is actually running.
- **Screens:** the Apple TV no longer gets a stray OK when its screen is opened from Home, and a speaker that Music Assistant re-creates under a new id is followed (`music.sonos_ids`).
- **Docs:** the v13 field result (a recovery install factory-resets the remote, which must pair again) and the Wi-Fi move design.

## 21 December

- **Firmware:** v9 shows the NEEO Reborn logo at start-up; v10 gives each build its own version string, so a build installs itself while the remote sleeps on its dock; v11 (a 200 ms tick, the first poll after a key at once), v12 (shorter picture and slide pauses, no Wi-Fi signal redraws) and v13 (a smaller start-up logo) make it quicker.
- **Firmware:** self-install fails closed (explicit offers only, files checked first, the remote pinned by its address and serial), installs at a genuine boot, and stops at the first memory failure; an install mode and a recovery offer cover the by-hand routes.
- **Performance:** pictures move off the event loop and are sent by priority, up to three at a time; screens and pictures are warmed ahead; opaque cards go at 2 or 3 bytes a pixel; slides between screens take 150 ms; live values are sent only when they change, and large answers are gzipped.
- **Performance:** every action keeps the remote polling fast while it runs; search no longer rebuilds the screen on each letter; play / pause no longer rebuilds its area.
- **Reliability:** a failed or slow action says so on the remote; Home Assistant and Music Assistant time-outs and reconnects are tuned; caches are bounded; state files are written whole; a clean stop, `/healthz` and a Docker health check; logs rotate by size; bad requests and failed sends no longer crash the server.
- **Screens:** About loses the Regulatory and Wi-Fi signal rows and labels the radio chip's version clearly; scenes run independent steps side by side and turn lights off in one call; the Home greeting's sun or moon follows the clock; wide TV stills sit on a plain dark frame.
- **Docs:** the NEEO Reborn logo in the README, and the MIT license.

## 20 December

- **Setup page and designer:** the house moves into `data/config.yaml` (checked against a schema at start), with an example config, snapshot tests and two made-up houses; screens a house lacks are not built.
- **Setup page and designer:** the setup page at `/admin/` (status, config forms, a Home editor, pairing, the log) behind `NEEO_ADMIN_TOKEN`, made for phones too.
- **Screens:** music search on the remote: a letter keypad with multi-tap, suggested words, recent picks, and Music Assistant's search after every letter.
- **Screens:** Settings gains Brain radio and Dock awake switches; About shows the NEEO Reborn logo; the Apple TV screen shows an opened app at once.
- **Firmware:** v8 keeps the remote reachable on its dock (about one poll a second), the dock mode Awake.
- **Security:** speaker actions accept only known speakers, and the simulator refuses requests from another origin.

## 19 December

- **Firmware:** v7 makes the brain radio switchable, so the remote can run without the hardware brain.
- **Reliability:** standalone mode (no hardware brain at all), a Docker container, a Home Assistant watchdog, a remote reload trigger, and the theme kept across restarts.
- **Screens:** the Home banner shows the greeting when idle and opens the TV or Now playing; MENU on Home opens the Apple TV screen.
- **Docs:** the plan for a generic release that works in other houses.

## 18 December

- **Screens:** a greeting banner on Home (good morning, afternoon or evening) with day and night skies, a redesigned volume card and track screen, and colour fixes for the remote's 16-bit screen.

## 17 December

- **Firmware:** v4 (see-through native widgets), v5 (a low-latency Wi-Fi power policy) and v6 (three more icons).
- **Screens:** adaptive Home, pick-up, doorbell quick replies, house scenes and smart keys; instant feedback, the volume card, Up next, preloading, and a Lights row with Bright, Relax and a pause for automations.
- **Reliability:** a crash guard that reloads a remote that has gone quiet, a few times an hour at most.

## 16 December

- **First release:** our own server replaces the NEEO brain's software, with native screens for music, the Apple TV, lights, cameras and the doorbell, live values, cover-art and camera pictures, and a browser simulator.
- **Firmware:** v1 (redrawn icons and new fonts), v2 (app logos and button discs as glyphs) and v3 (five small code changes for speed), with a gate that keeps the recovery and bootloader images byte for byte stock.
- **Docs:** the protocol, the remote's assets and the firmware findings.
