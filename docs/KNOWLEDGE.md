# NEEO revival: what we know (2026-12-13)

Everything learned so far about bringing the owner's original NEEO remote and brain back as a living room controller for Home Assistant and Music Assistant. The README covers how to run the project; this file covers why it is built this way and the facts it depends on.

> **For newcomers:** this is the author's log of one house. Its own addresses, SSIDs, VLANs, logins, paths and entity ids are kept out of the repo, in private house notes (`data/docs/HOUSE.md`, not published); where one mattered, the text says "see the private house notes". Nothing here is a default: use [SETUP.md](SETUP.md) to set up your own.

Confidence labels:
- **Verified:** tested here against the owner's own systems.
- **Documented:** taken from a primary source, such as code or a datasheet.
- **Reported:** from a single community source, not yet tested here.

---

## 1. Decisions

| Date | Decision | Why |
|---|---|---|
| 2026-12-13 | **Replace the brain's software with our own server.** Use neither the stock NEEO UI nor the SDK. | the owner wants a rich, Car Thing-like controller. The SDK only offers NEEO's stock widgets. |
| 2026-12-13 | **No IR.** Everything is controlled over IP through Home Assistant and Music Assistant. | the owner has no need for IR. |
| 2026-12-13 | **Never rely on the NEEO phone app.** | The app is gone or unsupported. |
| 2026-12-13 | **Main screens:** music (Music Assistant, living room Sonos) and the Apple TV. **Secondary:** lights and cameras, with a popup when the doorbell rings. | the owner's brief. |
| 2026-12-13 | **Build offline first:** the engine, the screens and a browser simulator. The remote's own screen format (gui_xml) waits until a real file can be captured from the brain. | The brain is unplugged, and the format is only partly documented. |

## 2. Status of the hardware and platform

- NEEO was bought by Control4 in 2019. The consumer remote stopped being sold, and the **NEEO cloud shut down around Q1 2021** (Documented: [jac459/neeo2021onward FAQ](https://github.com/jac459/neeo2021onward/blob/main/FAQ.md)).
  - **Still works without the cloud:** the remote and brain carry on working on the LAN.
  - **Lost with the cloud:** adding devices from the online database, cloud backup and restore, and remote firmware recovery (Reported: [Planet NEEO](https://planet.neeo.com/t/h49lc7/cloud-shutdown-impact)).
- Control4 still sells its own "Neeo Remote", but that is a different product for Control4 OS 3 and is irrelevant here ([Control4](https://www.control4.com/neeo)).
- **Do not factory-reset the brain or remote.** A reset needs the cloud to recover.

## 3. Hardware

Documented by the custom-brain project's `docs/HARDWARE.md` (analysed 2026-12-06 from a rooted brain): [sbaechler/neeo-custom-brain](https://github.com/sbaechler/neeo-custom-brain).

### Remote ("TR2")
- **Screen:** 3", **480×800**, 291 ppi, capacitive multi-touch (Documented: [NEEO datasheet via reseller](https://www.beamer-discount.de/media/pdf/31/a3/57/manufacturer-1000003688-pdf-1-de-datenblattKebiZ9YHhb6Tt.pdf)). The HARDWARE notes independently give 480 px wide.
- **Not a browser.** It is an STM32F427/437-class Cortex-M4 running eCos. The GUI library (Antmicro) draws `gui_xml` natively. It includes libpng and zlib, and no JPEG library was mentioned, so **we serve PNG only**.
- Wi-Fi is a TI CC3100; TCP/IP and mDNS run on that chip.
- 802.15.4 radio: NXP JN5168 ("NEEOlink", 6LoWPAN).
- 16 MB SPI flash. It keeps `/flash/appconfig.xml`: Wi-Fi SSID and password, brain IPv4/IPv6, brain hostname, project key, sleep timeout.
- 14 hardware keys: MUTE, HOME, POWER, VOLUP, VOLDOWN, BACK, CHUP, CHDOWN, d-pad, OK, MENU. Long press and repeat are configurable.
- LIS2DH accelerometer (wakes on lift), 2 ambient light sensors, a fuel gauge with charging and dock detection, and a NanEye camera that was never used.
- **Hidden boot modes:**
  - Hold BACK while powering on: pairing mode (FTUE).
  - VOLUP+BACK: FCC test mode.
  - Recovery (Reported, FAQ): hold power 15 s, press power and mute together, choose recovery, then hold the brain's top for 8 s to re-pair.
- **Firmware:**
  - Images are protected only by a `cksum` CRC, with no signature.
  - The remote downloads firmware from whichever "brain" it is paired with (`/tr2firmware/neeo.xml`).
  - A patched app image would be accepted, but **never touch the bootloader**: a bad bootloader bricks the remote unless you have SWD access.
  - **Patched app image built, not flashed (2026-12-15):** `docs/REMOTE-ASSETS.md` §10. Stock code, our fonts and Lucide icons in its ROMFS, served only when `data/brain/fw-patch` holds `on` (it is `off`) and only after `src/fwpatch.js` has checked that the manifest's `rcrc`/`bcrc` and the recovery and bootloader bytes are the brain's stock ones. Flash, revert and recovery steps are in §10.5.
  - **Bootloader menu:** hold POWER 15 s, then POWER + MUTE. OK = reinstall `/flash/image`, MENU = recovery mode (downloads all three images from the brain), BACK = restart. Reported and read from the bootloader's strings; never exercised here.
  - **When the app rewrites recovery and bootloader (Disassembly, `CheckIntegrity` `0x080f6784`):** only after a download, and only if the downloaded recovery's version differs from the installed one (`0x081083f8`) or the installed bootloader's cksum differs from the downloaded file's header (`0x08107b64`); then it programs both. With the brain's stock files neither differs.

### Brain ("CP6")
- Allwinner A20 with 1 GB RAM, running Arch Linux ARM, Node 8.11. Firmware **0.53.8/0.53.9 (2018)** was the last release.
- **Ports:**
  - nginx: 3000 (API), 3200 (web UIs).
  - `cp6.js` (main logic and all remote traffic): 3001, plus UDP 3201 (IPv4) and UDP 3901 (IPv6 CoAP).
  - Other services: device adapter/SDK on 3002/3500, directory adapter 3003, image service 3004, HomeKit 3005, Z-Wave (Java).
- Its radio runs a 6LoWPAN border router (Contiki) on the JN5168, with an AES-128 per-brain network key ("airkey") stored in `/steady/neeo/system/airkey.cache`.
- **Web UIs on the brain**, usable without the phone app (Reported):
  - `http://<brain>:3200/eui` is the remote UI in a browser.
  - `http://<brain>:3200/iui/index.html` is the setup and admin UI (Wi-Fi, settings).
- **Rooting:** [DustBuilder](https://builder.dontvacuum.me/neeo.html) builds a patched firmware with SSH enabled.
  - It warns the brain can be bricked.
  - Its privacy text says it may sell submitted email addresses, so use a throwaway address.
  - Rooting is only needed for brain-side changes, such as a push sender or Meta-Plus.
- **TLS:** the brain's 2018 CA store is broken. The custom-brain repo has a refresh script, which is only relevant if the brain itself must reach HTTPS.

## 4. How the remote talks to the brain

Documented by the custom-brain project's `docs/HARDWARE.md` §3; not yet tested here.

1. **Pairing (radio only).** The remote joins the brain's 6LoWPAN network with the airkey, then makes a CoAP request: `GET /projects/home/tr2/zero_conf_xml?a` to `[fdXX::1]:3901`. The reply gives the Wi-Fi SSID and password, the gui_xml/guidata_xml paths, the **brain IPv4** and the region.
2. **Reconnect (Wi-Fi only, no radio needed).**
   - The remote pings the stored `BRAIN_IPV4` and calls `GET /projects/checkAirkey?airkey=<hex>`. **An emulator just answers `OK`.**
   - If that IP doesn't answer, it resolves `BRAIN_HOSTNAME` (`NEEO-xxxxxxxx.local`) over mDNS.
   - It then loads `gui_xml` and `guidata_xml` over HTTP on port 3000.
3. **Commands from the remote.**
   - `TriggerAction('<id>')` becomes the short URL `/shorturl/<id>`.
   - Transports: UDP datagram to :3201 (fire-and-forget), `GET :3000/shorturl/<id>` (when a reply is wanted), or CoAP over 6LoWPAN.
4. **Push from brain to remote: radio only.**
   - CoAP `POST coap://[remote-ipv6]:5683/update` with a zlib-deflated XML payload, at most 980 bytes.
   - `<updateGui/>` makes the remote reload; `<update>…</update>` is a delta.
   - **No Wi-Fi push listener was found.** Over Wi-Fi the remote only pulls.
5. **Redirecting the remote to another server (Reported).**
   - Send `curl http://<brain>:3000/projects/home/tr2/overrideBrainHost/<server-ip>` to the real brain. It replies `WITH_GREAT_POWER_COMES_GREAT_RESPONSIBILITY`.
   - This only rewrites the brain IP the remote is given, so the real brain must stay on for the radio.
6. **mDNS:** the remote looks for `_neeo._tcp`, and checks the TXT records strictly:
   - `upd`: a date.
   - `rel`: the firmware string, for example `0.53.9-20180424-02ae61b-0810-163048`. It should match `/systeminfo` `firmwareVersion`.
   - `reg`: for example `EU`.
   - `hon`: the hostname without `.local`.

### Is the brain hardware needed?
- **For first pairing or re-pairing: yes.** That includes a remote reset or changed Wi-Fi credentials. Only the brain's radio can hand over Wi-Fi details and an address.
- **Afterwards: probably not.** The remote reconnects over Wi-Fi to its stored IP or hostname. If our server takes over the old brain's IP or advertises its hostname, the remote should connect with no brain at all. That would leave updates pull-only (no push).
- **For live push** (now playing, doorbell popup without a pull): the brain's radio is needed. It would have to be rooted to run a small push sender, or replaced by an 802.15.4 USB stick. The stick is feasible, but the JN5168 link-layer security hasn't been reverse-engineered yet.
- **Open question for the owner:** has the Wi-Fi password changed since the NEEO was last used? If so, the remote has to pair again through the brain.

## 5. The `gui_xml` screen format

Documented by the custom-brain project's `docs/GUI_XML.md`. **We have not yet seen a real file:** capture one from the owner's brain (`GET :3000/projects/home/tr2/gui_xml`).

- Root `<doc>`, containing:
  - `<keypadMapping>`: hardware key codes, `longPressDelay`, `repeat`.
  - `<header>`: the status bar.
  - `<guiConfig>`: for example `startScreenId`, `volumePopupTimeout`.
  - `<appConfig>`, `<font-styles>`: TTF fonts and the `symbol` icon font (`#e0xx` characters).
  - `<popupStyle id>` and `<screen id>` elements.
- **Screens:**
  - `type="Custom"`: absolute x/y layout.
  - `type="Grid"`: rows.
  - `type="Clone"`.
  - Attributes: `collection="1/6"` (page dots), `onSlideToLeft/Right`, `onLoad/onUnload`, ARGB colours.
- **Components:**
  - `button`: x, y, width, height; frame/background/active colours; `text`, `secondText`, `font`; `icoFont`/`icoChar`; `image` URL; `onClick`/`onPress`/`onLongPress`/`onRelease`.
  - `textView`: static text or a binding such as `[[tr2.battery_percentage]]`.
  - `image`: `contentId`, `hidden`, `activeFrame`.
  - Also `loader`, `progressBar`, `guiClock`, and `graphicElement type="HLine"`.
- **Key overrides per screen:** `<key id="MUTE" onPress="TriggerAction('5n')"/>`.
- **Actions:**
  - `TriggerAction('<id>')` calls `/shorturl/<id>`.
  - `ChangeScreen('<id>', ±1)`.
  - `ActivateScenario(...)`.
  - `ShowPopup('<id>')` and `HidePopup()`.
- **Unknowns to settle from a real capture:**
  - Screen and header heights in the XML, font names and sizes, icon character codes, and keypad codes.
  - Whether there is a native scrolling list (`listDampingFactor` suggests one exists).
  - How `guidata_xml` and `screenContent` carry dynamic text.
  - What triggers a re-pull: `onLoad`, or the response to an action.
  - Whether the remote can show JPEG.

## 6. Options considered and rejected or kept in reserve

| Option | What it is | Verdict |
|---|---|---|
| NEEO SDK driver (`neeo-sdk` 0.53.8, npm) | A Node driver that the stock brain discovers. It offers buttons, sliders, switches, text labels, images, browsable lists (64 per page, thumbnails, tiles, button rows, info items), and a beta player widget for MUSICPLAYER/MEDIAPLAYER/VOD (cover art, title, description, play, mute, shuffle, repeat, volume, ROOT and QUEUE directories). State is pushed with `registerSubscriptionFunction` and `updateCallback`. | **Reserve.** Works with the stock brain and keeps live push, but uses stock widgets only, and adding a device to a room normally needs the app (the brain's `:3200/iui` might stand in). |
| jac459/meta (metadriver) | A NEEO driver platform; needs Mosquitto and Node-RED; MQTT without auth. Last commit January 2026. | Rejected: wrong architecture for this setup. |
| Ton-O/NEEO-Meta-Plus | Patches the brain's `cp6.js` to serve firmware, device data and IR codes locally. Docker image `tonot1/neeo-meta-plus`. Active (last commit 2026-12-10). Needs a rooted brain. | Only useful for IR, which is not needed. |
| openHAB NEEO binding, Homey app, homebridge-neeo | Integrations for other platforms. | Not applicable. |
| Unfolded Circle Remote 3 | The modern NEEO successor. Community HA integration [JackJPowell/hass-unfoldedcircle](https://github.com/JackJPowell/hass-unfoldedcircle); Apple TV supported. Reports of dropouts. | Replacement option if the NEEO hardware fails. |
| Sofabaton X2 | Harmony-like; HA over MQTT plus a local HACS integration (HA 2026.1+); Apple TV over Bluetooth; no real screen. | Cheaper replacement; weak for browsing music. |

## 7. Music Assistant facts (Verified 2026-12-13)

- **Server:** MA **2.10.16**, schema 65, HA add-on, `MA_URL` = the add-on's address (the house's: see the private house notes). WebSocket at `/ws`; the first frame is server info, then `auth` with `MA_TOKEN`. Events are pushed to every client: `player_updated`, `queue_updated`, `queue_items_updated`, and so on.
- **Living room player:** a Sonos, named by its `RINCON_…` id (the house's ids: see the private house notes). Its queue id is the same string. There are also `universal_player` wrappers ("Living Room+", "Family Room+"); ignore them.
- **The Living Room id changes after Movie mode (22 Dec, Verified).** MA 2.11 deletes the Amp's player when
  sonos-mode bonds it to the soundbar as rears, and re-creates it as a random `pl…` id when it leaves; `players/get
  RINCON_…` (its old id) then returns null and the remote said "Music is offline". The new player still lists the
  Sonos id in its `protocols` (domain `sonos`). `music.sonos_ids: true` (setup page, Speakers; off by default) makes
  `src/ma.js` learn Sonos id -> player id and translate at the boundary, so the config keeps the RINCON ids.
- **MA lost every Sonos at 20:00 on 22 Dec**; the fix was MA's Sonos provider set to manual IP addresses for the
  speakers and the add-on restarted (outside this project).
- **Player fields used:** `playback_state`/`state`, `volume_level` (0–100), `volume_muted`, `elapsed_time` and `elapsed_time_last_updated` (epoch seconds), `active_source` (`tv`, `line_in`, `airplay`, `spotify`, or the player id for an MA queue), `source_list`, `group_members`, `can_group_with`, `synced_to`.
- **`current_media` fields used:** `title`, `artist`, `album`, `image_url`, `duration`, `queue_item_id`, and **`palette`** (`background_dark` and others; used to tint the Now Playing screen).
- **Commands confirmed:**
  - `players/all`.
  - `player_queues/get_active_queue {player_id}`, `player_queues/items {queue_id, limit, offset}`.
  - `music/{playlists|albums|artists|radios|tracks}/library_items {limit, order_by, favorite}`.
  - `music/recently_played_items`, `music/item_by_uri`.
  - `music/albums/album_tracks`, `music/playlists/playlist_tracks`.
  - `players/cmd/set_members` (requires `target_player`), `players/cmd/select_source` (requires `player_id`).
- **Assumed from the MA API, not yet exercised:**
  - `players/cmd/{play_pause|play|pause|next|previous|volume_set|volume_mute}`.
  - `player_queues/{play_media|play_index|clear|shuffle|repeat|transfer}`.
  - The argument names for `set_members` (`player_ids_to_add`/`_remove`).
- **Gotchas:**
  - **Library artists** (`library://artist/N`) return nothing from `artist_tracks`/`artist_albums`. Use the artist's Spotify provider mapping (from `item_by_uri`), which returns albums but no top tracks.
  - Radio library is empty, and Favourites has few items.
  - **Spotify allows one stream at a time.** Fix a stuck stream by reloading the provider when nothing is playing (`recoverSpotify`, as in ha-dash).
  - `imageproxy` sizes: 80/160/256/512/1024.

## 8. Home Assistant entities for the living room (Verified 2026-12-13)

The house's entity ids (Apple TV, Sonos, TV, lights, scenes, doorbell, cameras) are in the private house notes; this
project reads them from `data/config.yaml` (`config.example.yaml` shows the shape).

## 8a. Apple TV control (2026-12-13)

**Primary route: ha-dash's native bridge, not HA.** The bridge is `ha-dash/tools/appletv/atv_bridge.py`: pyatv over the Companion and AirPlay protocols, paired with the Apple TV's credentials (from the environment, never the repo). It runs as a system unit `appletv-bridge` on another host, port 5181 (moved off the dev box on 2026-12-15; until 2026-12-16 this server still pointed at the old address, so every Apple TV key and the TV power fell back to HA, slowly, and TV power-on failed: the Frame said "wait a moment" and went back to art). Set with `ATV_BRIDGE_URL` (the house's addresses: see the private house notes).

| Endpoint | Use in the NEEO server (`src/atv.js`) |
|---|---|
| `GET /events` (SSE) | Live state: `power`, `app {name, id}`, `playing {state, title, sub, duration, position, at, art}`, `keyboard`, `volume` |
| `POST /command {name, hold}` | Buttons: up/down/left/right/select/menu/home take `hold` (long press); play_pause, skip_forward/backward, next/previous, volume_up/down |
| `POST /power {on}` | Power |
| `POST /launch {id}` | Launch an app by **bundle id**. It must be in the bridge's last app list |
| `GET /apps` | App list (`[{name, id}]`); cached by us in `data/atv-apps.json` |
| `GET /artwork` | Now-playing artwork; we resize it to PNG (`/img/<key>/atv`) |
| `POST /seek`, `POST /text` | Seek; type into a focused text box on the TV. Not used yet: the remote needs an on-screen keyboard first |

- **App icons:** iTunes lookup by bundle id, the same as ha-dash `/api/appicon`. Cached in `data/atv-icons.json`. Covers come from `*.mzstatic.com`, which the image route allows.
- **Fallback when the bridge is down:** HA's `remote.living_room_appletv` `send_command` (pyatv command names; `home_hold` for Control Centre) and `media_player.select_source` by app **name** (HA's `source_list`).
- **Bridge problem seen 2026-12-13:** `/apps` fails with `Command FetchLaunchableApplicationsEvent failed`, although the bridge is connected (connected since 2026-12-06). So launch by id is unavailable, and the Apps screen falls back to HA app names and generated tiles. The likely fix is `sudo systemctl restart appletv-bridge`; if that doesn't work, re-pair with `ha-dash/tools/appletv/pair.sh`. This belongs to ha-dash and was not changed from this project.
- **If the NEEO server moves to another host,** the bridge is only on the dev box's localhost. Either keep this server on the dev box or set `ATV_BRIDGE_URL` and expose the bridge.
- **Key mapping on the Apple TV screen:**
  - d-pad and OK go to the Apple TV, and holding them sends a long press.
  - BACK sends Menu; MENU sends Home; holding Home opens Control Centre.
  - CH+/CH− skip ±10 s; POWER toggles the Apple TV.
  - Volume goes to the living room Sonos.

### Is the TV on? (researched in ha-dash, 2026-12-13)

**How ha-dash does it:**
- **Never trust the Frame's own entities.** The Frame's own `media_player` reads "on" while the Frame shows art. `$lib/ha/playing.ts` `isTvAwake()` uses the **Apple TV's** state for the living room instead: CEC ties the Frame to it. For the bedroom it uses a watt sensor at ≥ 20 W, because an Android TV box stays "on".
- **Turning the TV off = sleeping the Apple TV** (`RoomTv.svelte`). CEC turns the Frame off with it, and there is no separate Frame command.
- **AirPlay ghosts.** A Sonos whose source is AirPlay while the TV is off is ignored. It keeps the last programme and reads "playing".
- **Unreliable apps.** In `$lib/tvApps.ts` `UNRELIABLE_NOW_PLAYING` (Netflix), the title, series and art are stale leftovers, so it shows the app name and icon instead. For Netflix it uses `/api/netflix/now-playing`, a scraper of the account's watch history (today's title only).
- **Fallback title.** When the Apple TV has no title, the Sonos's AirPlay metadata is used.
- **Watchdog for a stale HA integration.** `package_appletv_watchdog.yaml` reloads the Apple TV integration when the Sonos has AirPlayed for 2 minutes while the Apple TV reads off.
- **Frame caption while off.** An `input_select` (Auto = dashboard 05:00–10:00, On, Off), plus `/api/frame` for the current painting ("Showing artwork · Copper Eclipse").

**What this project does (one step further):**
- On/off comes from the AV socket's power meter (an HA sensor; the house's: private house notes). It feeds the whole stack: Frame, Apple TV, Sonos Arc and Hue hub.
- One week of readings (06–13 Dec) falls into three clear bands:

  | Socket reading | Meaning | Hours that week |
  |---|---|---|
  | < 25 W | Everything off | 74 h |
  | 30–70 W | Frame showing art | 50 h |
  | 110–170 W | TV really on | 40 h |

- Thresholds are set in `config.js` `TV`: on ≥ 95 W, art ≥ 25 W.
- The Apple TV's own state (bridge, then HA) is only used when the socket can't be read.
- It doesn't go stale, which matters because both sources were stale at the same moment: at 12:40 the bridge said "on, BBC iPlayer", HA said off, and the socket read 17.8 W.
- Caveat: the socket is cut while the alarm is armed. It then reads 0 W, which still correctly means off.
- **Likely cause of the bridge's `/apps` failure:** the Apple TV is asleep. `FetchLaunchableApplications` only answers while it's awake, so re-check with the TV on before restarting or re-pairing anything.

## 8b. Look and feel: one theme with the phone, wall tablet and Car Thing (2026-12-13)

The remote uses ha-dash's **Moonlit** theme, the same one the Car Thing copies. The shared tokens are in `src/theme.js`, which names its sources:
- ha-dash `src/app.css` and `src/routes/+layout.svelte`
- the Car Thing page in ha-dash, `src/routes/carthing/+page.svelte`
- carthing-dash `docs/STYLE-GUIDE.md` and `style-tokens.css`

When the phone or Car Thing theme changes, update `src/theme.js` to match.

- **Day and night:** the same rule as ha-dash. The sun below the horizon means night; if the sun is unknown, the hub mode decides (`Night`).
  - Night: the bg-0 background (#0c0d11) with the amber glow, and the warm ivory ink ramp.
  - Day: the Car Thing's slate-sky gradient with white-alpha inks.
  - Every screen redraws when it flips. `NEEO_THEME=day|night` forces one for testing.
- **Solid colours only:** the real remote draws flat colours, so every translucent token is pre-mixed into a solid hex. The page gradient is a PNG (`/img/<key>/bg`).
- **Fonts:** the Car Thing's families and roles.
  - Bricolage Grotesque for the clock and titles (28 px and up).
  - Geist for UI text.
  - Geist Mono, tabular, for times and volume.
  - Tracked-caps Geist 600 for eyebrows.
  - Sizes run xl 44, l 28, m 22, s 18, xs 15, label 13. The remote's pixel is about 1.4× the Car Thing's visual angle (291 ppi at about 35 cm, against 235 ppi at 60 cm).
  - The image server renders text with Geist from `~/.local/share/fonts/neeo` (TTFs from the `geist` npm package). On another host, install them there too, or tiles fall back to DejaVu.
  - The remote's own text uses its firmware font. Only text drawn into PNGs can carry Geist on the device.
- **Icons:** Lucide (`lucide-static`), stroke 2, as in ha-dash and the Car Thing. `src/icons.js` maps our names to Lucide names and serves them at `/api/icons`.
  - Sizes follow the style guide: 32 in hero buttons, 24 in buttons, 20 next to a label.
  - For the real remote these will need rendering to PNG, in the guixml step.
- **Component states, as on the Car Thing:**
  - Amber = playing, lights on, or selected, with amber-ink (#1d1509) text on amber fills. The play button is amber.
  - Pressed = scale 0.96 over 80 ms.
  - A light that is off shows "Off" as a selected segment (lighter fill, ink-0, weight 600) rather than amber.
  - Lit rows (lights on, the active room) use the lit fill.
  - ink-3 is never used for text.
  - Radii: pill 99, tile 18, button 14, art 10.
  - Toasts are amber pills.
- **No X, close or dismiss buttons** (the Car Thing's standing rule). BACK closes, and the doorbell popup says "BACK closes".
- **App tiles without App Store icons** (while the bridge's app list is down) use the theme surface with the app's colour as a short bar, instead of a block of brand colour.

## 8c. Arrow keys and focus (2026-12-13)

The remote has a physical d-pad and OK, so no screen draws on-screen arrows. One set of rules covers every list-like screen, and the player screens pass the keys straight through.

**Focus screens** (Home, Library, lists, albums, an album or playlist, Queue, Rooms, Apps, Lights, Cameras):
1. **Arrows move a focus ring** to the nearest item in that direction on screen (preferring items in the same row or column). It is the Car Thing's focus style: a 3 px ink-0 ring with a 3 px gap.
2. **The first arrow or OK press only shows the ring,** so a stray press does nothing. Touching the screen hides it, so keys and touch mix freely.
3. **OK presses the focused item; holding OK (600 ms) is its long press:** add to queue on covers and tracks, send or bring music here on rooms.
4. **Value rows are one stop:**

   | Row | Left / right | OK | Hold OK |
   |---|---|---|---|
   | Light | Step through Off / 25 / 50 / 100 (Off / On for switches), using the new `light.step` action | Toggle | — |
   | Room | Volume down / up | Join or leave the living room group (play/pause for the living room itself) | Send or bring music here |

   Holding left or right repeats. `light.step` steps from the level it just sent for 3 s, because HA reports back more slowly than a held key repeats.
5. **Paging:** CH+ is the next page and CH− the previous one (CH+ means forward everywhere: next track, +10 s, next camera). Moving down or right past the last item turns to the next page and focuses its first item; up or left past the first item goes to the previous page and focuses its last. CH+/− still page.
6. **Starting point:** the screen's main item — the now-playing card on Home, the first light or room, the current queue track, the current app. BACK returns to the item you left.

**Remote mode** (no ring):
- **Music:** left/right previous/next track, OK play/pause, up Queue, down Library, CH skip, MENU Rooms.
- **Apple TV:** the d-pad and OK go to the Apple TV, and holding one sends a long press. BACK = Menu (hold: long Menu), MENU = the Apple TV's Home (hold: Control Centre), CH ±10 s, POWER toggles the TV.
  - On screen it shows what's on (artwork, title, progress) and the controls with no physical key: −10 s, a hero play/pause (power when the TV is off), Home, Apps and Control Centre.
- **Single camera:** left/right go to the previous or next camera.

**How it's built:**
- `computeFocus()` in `src/screens.js` builds the map on the server from the layout. For each stop it records the neighbour (or edge action) in each direction, OK, long press and the start item.
- Elements opt out with `nf` (header back, pager arrows, the buttons inside a row). A row opts in as one stop with `fo: { ok, left, right, long }`, and `fs` marks the start. The paged list's own items carry `pl`: paging lands on the first or last of them (not on a header or scene button above the list), and only the last or first of them turns the page with RIGHT or LEFT. Screens in remote mode set `direct: true` and can give held keys a `keysLong` map.
- `sim/sim.js` drew and drove it (retired 23 Dec: the viewer, §13, draws the real gui_xml instead).
- **For the real remote** (the gui_xml step), each stop becomes a variant of the screen with that item framed. The arrows `ChangeScreen()` between variants on the remote itself, with no network trip, and OK and the row arrows `TriggerAction()`. `<key onLongPress>` carries the holds.
- A check that every stop is reachable from the start with arrows alone passes on every screen (2026-12-13).

## 8d. Robustness (2026-12-13)

- **Music Assistant connection** (`src/ma.js`):
  - The handshake must finish within 10 s.
  - **Heartbeat:** after 30 s with no traffic, send `info` (375 bytes, about 70 ms). If there's no answer within 10 s, drop the socket. A half-open connection never fires `close`, which is why a heartbeat is needed.
  - **Reconnect** with backoff: 1 s, doubling to 30 s, and back to 1 s after a success.
  - `onMaStatus` tells the controller on every change. On up it resyncs players and the queue at once (events missed while down are lost). On down it marks music offline, and the Music card says "Music Assistant reconnecting…". The 60 s resync stays as a safety net.
  - Tested against a fake MA (`scratchpad/fakema.mjs`):

    | Case | Result |
    |---|---|
    | Half-open connection | Dropped at 40 s, back 1 s later |
    | Clean close | Back after 1 s |
    | Stuck handshake | Gives up at 10 s, retries after 2 s |
    | Calls after reconnect | Succeed |

  - ha-dash's `src/lib/server/ma.ts` has the same gap (no heartbeat) and could take the same fix.
- **Apple TV artwork race** (`src/atv.js` `artworkFor`): the bridge's `/artwork` serves only the current picture, with no id. We now read `/state` before and after the download and keep the bytes only if both reads name the requested `art` id. The bridge swaps id and bytes together, so that proves the bytes match. Otherwise the request fails, nothing is cached, and the next redraw asks again. Tested with a fake bridge: a change before or during the download, or a request for a stale id, is refused.

## 8e. The real brain, first look (2026-12-13)

Plugged in on 2026-12-13. Both devices joined the house's IoT Wi-Fi (its own VLAN) by themselves, so the remote's stored Wi-Fi details still work.

| | Brain | Remote |
|---|---|---|
| IP | DHCP on the IoT VLAN (no reservation yet) | DHCP on the IoT VLAN |
| Hostname | `NEEO-xxxxxxxx` | `TR2-NEEO-xxxxxxxxxxx` |
| MAC | 5c:f3:70:xx:xx:xx | 88:4a:ea:xx:xx:xx (TI CC3100) |

- Brain firmware 0.53.9 (2018-04-24); the remote runs tr2 0.53.8. Hardware revision 5, EU region.
- Ports: 3000 (API) and 3200 are open; UDP 3201 is not reachable from the dev box over TCP, which is expected.
- Captured read-only into `data/brain/` (git-ignored): `systeminfo.json`, `gui_xml.xml` (46.8 KB), `guidata_xml.xml`, `project.json`. None of them contains the Wi-Fi password.
- `project.json` lists the stock template rooms, but the Living Room still has the old setup: **TV** (5 pages, with UK channel logos) and **Apple TV** (2 pages) recipes, with key bindings such as `TriggerAction('2')` for MUTE.
- **Real `gui_xml`, facts we only had second-hand before:**
  - `<keypadMapping>` codes: POWER `#0001` (long press 2000 ms), HOME `#0002`, MUTE `#0004`, CHUP `#0008`, BACK `#0010`, VOLUP `#0020`, UP `#0040`, RIGHT `#0080`, OK `#0100`, LEFT `#0200`, DOWN `#0400`, CHDOWN `#0800`, MENU `#1000`, VOLDOWN `#2000`. VOL keys: long press 400 ms, repeat 80 ms. CH and arrows: repeat 80 ms.
  - Header is 30 px high, with battery, charging and download icons bound to `[[tr2.*]]` variables.
  - Fonts: gui_xml declares `fontlight.ttf` and `fontbold.ttf` at 16/23/32/54, plus `streamline-app-selection.ttf` symbols at 30/58, but the remote reads only each style's `name` and loads `/rom/fonts/<name>.font.gz`. **Corrected 2026-12-14 (font files, `REMOTE-ASSETS.md` §3):** there is no light and bold pair at 23 and 32 px: `normallight` = `normal` and `largelight` = `large`, byte for byte. The remote has four text faces (16, 23, 32, 54 px), one weight each, **ASCII only** (0x20 to 0x7E). Our type has to be drawn into pictures or mapped onto these faces.
  - `guiConfig`: page dots at y 780, `touchRegionModificator` 15, list damping/acceleration, `startScreenId`.
  - 10 `popupStyle`s (message 440×250 at y 250, radius 15; full-screen ones for upgrade and power-off).
  - Screens use `<header height="70">` with the title as a `textView` and a back button (`icoChar #e034`). Home is a `Custom` screen; a TV channel page is a `Grid` (`elementWidth/Height 155`). Settings has `ReloadGUI()`.
- **Images (Verified 2026-12-13).** A button's `image` is a path relative to the brain, e.g. `v1/imagecache/getresized/100/80/<url-encoded source URL>`. The brain fetches the source (plain http works; its HTTPS is broken and NEEO's S3 icons are gone, so it falls back to a music-note picture) and answers `Content-Type: application/x-lzip`:
  - 16-byte header, little-endian: magic `4ZL\0`, width u16, height u16, raw size u32 (= w×h×4), u32 `1`.
  - Then one **LZ4 block** that decodes to w×h pixels in **B, G, R, A** order with straight (not premultiplied) alpha. The brain also adds light ordered dithering.
  - Tested by having the brain convert a red/green/half-transparent-blue PNG served from the dev box: red came back `00 00 ff ff`, the blue `ff 0a 0a 80`. This also proved the IoT VLAN can reach the dev box.
- **Redirect done (2026-12-13).** Both devices have DHCP reservations (addresses: see the private house notes). `overrideBrainHost/<dev box>` was sent to the brain. `src/brain.js` listens on :3000 and UDP :3201, logs every request to `data/brain/remote.log` (airkey hidden) and relays it to the real brain.
  - **To undo:** `curl http://<brain>:3000/projects/home/tr2/overrideBrainHost/<brain>`, then restart the remote.
- **The remote's start-up over Wi-Fi (Verified 2026-12-13, through the relay):**
  1. `GET /projects/home/tr2/gui_xml`. Request headers are only `Host` and `Accept-Encoding: gzip`, over HTTP/1.1.
  2. `GET /projects/checkAirkey?airkey=…`, answered `OK`.
  3. `GET /<hash>/neeo.xml`: the **firmware manifest** (`<fw><v>0.53.8</v>` plus paths and CRCs of `neeo_release.bin`, `recovery_release.bin`, `bootloader_release.bin`). The remote updates itself if this offers a different version, so an emulator must relay it or answer with the remote's own version.
  4. `GET /projects/home/tr2/gui_xml?serial=…&appversion=0.53.8&recversion=1.1.14&blversion=0.0.1&hwversion=1`, then `guidata_xml` twice.
  5. The images on the start screens, in the 4ZL format.
  6. `POST /guilogger/tr2/info`: the remote's own log, plain text, about 900 bytes.
- **First test screen, 2026-12-13 19:41 (failed, cause not certain).** In test mode the remote fetched our `gui_xml` (the brain's file plus a `neeotest` screen set as `startScreenId`, with `backgroundColor` on a Custom screen and a 440×180 image sent as an uncompressed literal-only LZ4 block, 318 KB). It never asked for the image. It showed the charging screen (battery was low) and rebooted. After that it made **no** request to our server at all (not even after re-sending `overrideBrainHost` and "try again"), although it was on Wi-Fi and ping works both ways between the IoT VLAN and the dev box. Recovery: undo the override (`overrideBrainHost/<brain>`), then "change brain" → pair (radio, next to the brain): it loaded the old interface from the brain directly.
  - Next attempt should: charge the remote first; leave `startScreenId` alone and reach the test screen from a button; use a small, properly LZ4-compressed image (the brain's are ≤ ~2 KB); avoid attributes the brain's own Custom screens don't use.
  - **Cause found (Fable agent, 2026-12-13):** a firmware 0.53.8 bug, not HTTP. The remote posts its crash log to `POST /guilogger/tr2/exception` on the next good boot (saved in `data/brain/guilogger.log`): `BuildGUI … EXCEPTION: 5 … pc=0x0815176e`. Disassembly of `neeo_release.bin` shows a `<button image=…>` **without a non-empty `placeholderText`** leaves its placeholder label null, then sets text on it. **Rule: every image button needs `placeholderText="…"` (non-empty) and `placeholderTextColor`.** gzip + `Content-Length` (not chunked) is fine; non-numeric screen ids are fine.
- **First working custom screen, 2026-12-13 21:08 (Verified).** With `placeholderText` added, Settings → Reload loaded our `gui_xml`, the TEST button and `neeotest` showed, the remote fetched `/neeo/img/hello/300/120` (our LZ4 4ZL, 10 KB, 300×120) and drew it. PRESS ME, OK and MENU arrived as UDP datagrams on :3201 (`"zzpress"`, `"zzok"`, `"zzmenu"`) about a second after each press.
  - **`guidata_xml` is polled often while the remote is in use:** every 1–3 s after button presses (not only at start-up). This is the likely live-update channel over Wi-Fi.
  - **The remote now keeps our server as its brain** (it paired after `overrideBrainHost`). Switching `data/brain/mode` between `relay` and `test` plus Settings → Reload changes the interface; no pairing needed.
  - **How the redirect actually takes effect:** the remote learns the brain IP only when it pairs. A reload or restart keeps the old IP. To force pairing: unplug the brain, press keys until "Reconnecting…", plug the brain back in, wait until `overrideBrainHost` answers `WITH_GREAT_POWER…` (nginx gives 502 for ~45 s after boot), then "change brain" → Pair.
- **Live updates over Wi-Fi work (Verified on the remote, 2026-12-13 21:16).** `guidata_xml` is pulled ~1 s after every key/touch (then every ~1 s while active, ~31 s when idle). Its format (firmware 0.53.8, found by the Fable agent from disassembly; handler `Process` @ `0x080ec418`):
  - Root `<update>` (root `<updateGui/>` = full gui_xml reload).
  - `<element key="K" type="T">VALUE</element>`: sets `[[K]]` wherever gui_xml uses it (`text="[[K]]"`, `hidden="[[K]]"`); no rebuild.
  - `<screenContent id="X">…</screenContent>`: empties Custom screen X and builds the given children (textView, button, image, progressBar, switch, guiClock, nested screen, icon, …). Ours must come **after** the brain's `screenContent id="active"`: the firmware walks the first one without null checks.
  - `<pushAction actionID="N" callback="…"/>`: runs `callback` once per new `actionID` (presumably an onClick string such as `ChangeScreen(…)`; not tested yet). The likely route for a doorbell popup.
  - `<version tr2version projectId brainHostname>`: a different `projectId` from gui_xml's makes the remote reload; a different `tr2version` starts a firmware upgrade. Always pass the brain's live values through (the projectId changed tonight after re-pairing), never hard-code them.
  - Served plain (no gzip) with `Content-Length`.
  - Test (`liveGuidata()` in `src/brain.js`): a `[[neeolive_var]]` text and a `neeolive` area on the TEST screen showed the server time and a PRESS ME counter, both updating about a second after each press.
- **Now Playing screen (built 2026-12-13, not yet seen on the remote).** `src/nowplaying.js`, test mode only. A NOW PLAYING button on the Living Room screen opens the static screen `neeonp` (header, key overrides, one empty Custom area `neeonp_live`). While the remote is on that screen, every `guidata_xml` answer carries the whole area: player name and volume, 300×300 album art, title / artist / album, a `progressBar` with elapsed and total time, and PREV / PLAY-PAUSE / NEXT. About 1.7–2.4 KB a poll, 380 B when the screen is closed.
  - **The remote says when the screen is open:** `onLoad="TriggerAction('zznpon')"` and `onUnload="TriggerAction('zznpoff')"` on the screen (the brain's own `systeminfo` screen uses `onLoad="TriggerAction('1')"`). A fetch of `gui_xml` by the remote also closes it, so after a crash and restart nothing of ours is sent until the screen is opened again (no crash loop).
  - **Actions:** `zzplay`, `zzprev`, `zznext`, `zzvolup`, `zzvoldn`, `zzmute` (UDP :3201 or `/shorturl`), mapped to the controller's `music.*` actions on the living room player. Keys: OK, LEFT/RIGHT, VOL (with `onLongPressRepeat`, sent to MA at most every 150 ms), MUTE; HOME and BACK go to the Living Room screen. State is shown optimistically for a few seconds until MA's own event arrives.
  - **Art:** `neeo/art/<hash>/300`, hash = first 12 hex of sha1(art URL), so a new track is a new URL. Converted with `to4zl(..., { rgb565: true })` (colours cut to 5/6/5 bits: a photo is ~180 KB instead of ~280 KB) and kept for the last 12 pictures.
  - **`data/brain/np-options`** (words `nobar`, `noart`, `noicons`) switches parts off without a restart, to isolate a crash.
  - Text is folded to ASCII (`clean()`). **Corrected 2026-12-14:** this is required, not a precaution. Every text font holds the 95 glyphs 0x20 to 0x7E and nothing else; any other character draws nothing, takes the width of `_`, logs `Font: Requested char not available [XXXX]` and posts an error to the brain (`REMOTE-ASSETS.md` §3). Since round 12 every native text value goes through `asc()` in `src/ui.js`, whatever the options.
- **More firmware facts (disassembly, 0.53.8):**
  - **Image memory:** decoded images live in fixed slots: 500 × 32 768 B, 160 × 65 536, 40 × 139 000, 16 × 300 000, 16 × 720 000, 3 × 1 200 000 (pool setup @ `0x080ff8f0`). 100×80 fits a 32 k slot exactly, which is why the brain uses that size; 300×300 (360 000 B) takes a 720 k slot.
  - **Image cache:** by URL, reference-counted (`GetImageContent` @ `0x08129304`, `RemoveReference` @ `0x081293a4`); an unused image is only dropped when room is needed, so rebuilding a `screenContent` every second does not fetch its image again. An unknown URL is requested through a download callback.
  - **`progressBar`** (@ `0x08128938`): `value` is a literal 0–100 (clamped) or a `[[variable]]`; also `progressBarColor`, `backgroundColor`, `frameColor`.
  - **Callbacks:** `ChangeScreen`, `PreviousScreen`, `TriggerAction`, `ActivateScenario`, `ShowPopup`, `KeepAwake(0|1)`, `ReloadGUI`, `PowerOff`; `textView` alignment is `Left`, `Center` or `Right`.
  - **Transport glyphs** (symbol font; inferred from which brain macros the recipe screens bind, not seen labelled): `#e036` play, `#e037` pause, `#e038` stop, `#e03e` reverse, `#e03a` forward, `#e03c` record. **Corrected 2026-12-14:** previous and next track glyphs exist, `#e03b` and `#e039` (font file, `REMOTE-ASSETS.md` §4); used since round 12 (option word `icons`).
- **Gotcha: header case.** The remote's HTTP client matches response header names case-sensitively. Node lowercases headers it relays (`content-encoding: gzip`), so the remote tried to read gzip as XML, re-fetched `gui_xml` every 1.5–4 s and showed "Reconnecting…" with "change brain" and "try again". Sending the brain's headers byte-for-byte (`Content-Encoding`, `Transfer-Encoding: chunked`) fixed it; "try again" then connected. Anything we serve ourselves must use the same exact header spelling.

## 8f. What the brain is still for (decision 2026-12-13)

Screens, images, key presses and live updates now go remote ↔ our server over Wi-Fi. The brain's remaining role is its **6LoWPAN radio (JN5168)**, which nothing else in the house has.

- **Needed for:**
  - **Pairing.** The remote gets its Wi-Fi credentials and server IP over the radio (zeroconf). A reset or lost pairing needs the brain again (procedure in §8e).
  - **Radio push (corrected 2026-12-13, from firmware):** the remote's JN5168 runs Contiki with a CoAP `update` resource (`POST coap://[remote]:5683/update`, compressed `<update>` XML, ≤15000 B decompressed). It goes through the same `Process` as Wi-Fi guidata and applies directly (no pull). It is dropped unless the remote is connected, and the remote **switches its radio off when asleep** (`nullrdc`, no low-power listening), so a push **cannot wake or reach a sleeping remote** (inferred, not tested). On wake the remote pulls guidata immediately anyway. Sending pushes needs root on the brain (DustBuilder patched image), which is not planned.
  - **Radio push without SSH (second Fable review, 2026-12-13):** the stock brain has `GET /projects/home/tr2/testpushaction?callback=…`, which sends a radio `<pushAction>` to the paired remote. The callback must contain `ChangeScreen('<digits>',1)` (or `,-1)`); the regex is not anchored. Probing with an invalid callback answers `{"success":true}` and sends nothing. **Planned use:** a doorbell screen with a numeric id whose `onLoad` sends a `TriggerAction`; that command makes the remote pull guidata at +0.5/2.5/7.5 s. Untested on the remote.
  - **The stock brain's own pushes** (`cp6.js`, public in github.com/Ton-O/MetaBrain): zlib, CoAP :5683, at most 980 B compressed, ASCII. It pushes `<element>` for live values, `pushAction ChangeScreen` when a recipe starts from the app, and `<updateGui/>` on project changes. Pushes are accepted even with `neeolink="false"`.
  - **Sleep is STM32 STOP mode,** woken only by the accelerometer (EXTI 8) or the keypad (EXTI 14). The JN5168 sits on a UART and cannot wake it, so a sleeping remote is unreachable (confirmed by a second disassembly). **Docked ≠ asleep (inferred):** on the charger only the LCD turns off, so it should keep polling and accept pushes. To test: watch for ~31 s polls while docked.
  - **Our brain is rooted (re-flashed 2026-12-13, Verified).** A DustBuilder job (image `neeo_firmware_0.53.9-20180424-02ae61b-0810-163048_emmc.img`, same version as before). **Login over SSH** with the key the build was made for, as a user in group wheel with passwordless `sudo` (user, key and address: see the private house notes). Settings, the Wi-Fi address and pairing survived; the projectId changed again (always pass it through). The brain runs Node v8.11.2; `/` is 2 GB (622 MB used); `/steady` (488 MB) persists.
    - **How it was flashed:** network cable plugged in; power off; hold the top button while powering on until the LED blinks red; the recovery web UI appears on the wired DHCP address. Then `GET /checkforfirmware?server=<job dir URL>`, `/downloadfirmware?server=…`, `/installfirmware?server=…` (progress: `GET /getstatus`). About 7 min in total; it reboots by itself. With the cable still in, the brain reports `ip` (wired) and `wlanip` (Wi-Fi) apart.
  - **Faster updates without the brain (to test):** after a Wi-Fi command the firmware pulls guidata at +0.5, +2.5 and +7.5 s. A guidata `<pushAction actionID="N" callback="TriggerAction('zzpoke')"/>` with a new `N` every ~2 s should make an awake remote poll every ~2 s instead of 31 s. The idle timer is reset only by keys and touch, so sleep should be unaffected (inferred).
  - **Possibly** wake on pick-up. Not confirmed.
- **Could do, with work:**
  - **IR blaster.** Not wanted, kept as a fallback for a device with no network control.
  - **A small always-on Linux box.** The dev box is far better for hosting.
- **Not needed for:** screens, images, buttons or live updates (our server), the NEEO app or cloud (gone).
- **Retiring it:** possible if updates only while the remote is in use are acceptable. Plug it in only to pair again.
- **Decision:** keep it plugged in as the radio link (low power). Faster updates via the Wi-Fi `pushAction` self-poke instead of the radio (radio push cannot reach a sleeping remote either).

## 8g. Our own interface on the remote: mode `ours` (built 2026-12-13)

`data/brain/mode` now takes `relay` (byte-identical pass-through), `test` (the brain's screens plus NOW PLAYING; the TEST button, `neeotest`, `neeolive` and the PRESS ME counter are gone) or **`ours`**: our own gui_xml, served natively. Read on every request, so a change needs no restart, only Settings → Reload on the remote. Everything in this section is **checked locally only** (well-formed XML, the firmware rules, decoded images, previews); nothing of it has been seen on the remote yet.

**Files:** `src/ui.js` (screens, live content, actions), `src/cards.js` (pre-rendered pictures), `src/fourzl.js` (4ZL encode/decode), `src/brain.js` (modes, gui_xml assembly, guards, radio jump).

**gui_xml structure** (`buildOursGui`, ~196 kB, 9.6 kB gzipped, 113 screens):
- **From the brain's live file, verbatim:** `keypadMapping`, the global `header`, `guiConfig`, `appConfig` (so `projectId` is always the brain's current one), `font-styles`, every `popupStyle`, and the screens `loading`, `0`, `settings`, `systeminfo`, `regulatory`. The brain's room and recipe screens are dropped.
- **Changed in those parts, nothing else:** `startScreenId="zhome"`; the page gradient and status-bar colour (theme `gradTop`/`gradBottom`); every reference to the brain's start screen → `zhome`; Settings' back → `zhome`, plus `onLoad="TriggerAction('zzon.sys')"` on Settings.
- **23 Dec: Settings is ours** (`src/ui/settings.js`, screen id `settings`, the brain's own dropped). The firmware names no screen but `loading` among its strings (`settings` appears there only in Wi-Fi text), so the id is free to reuse: Home's gear and About's back keep `ChangeScreen('settings')`. Eight rows as Home's (`homeRow`): Reload (`ReloadGUI()` on the remote), Dock (Screen / Awake / Sleep, `src/remoteprefs.js`), Brain radio, Camera picture, Theme, Firmware (status only, 23 Dec security review: TriggerAction reaches us as a UDP datagram, every action in remote.log, none over HTTP, and a UDP source can be forged by anyone on the LAN, so no remote action may confirm an install; Status's Install vN, behind the setup page's login, does. Problems' OK is accepted like every other action: at worst a forged one hides a notice or ends the dock's stall hold), Problems (OK clears), About (the brain's `systeminfo` as `uiAboutXml` makes it, `onLoad` `zzon.sys`; a brain file without one gets ours). Rows act with `zzset.ok.<n>`; dock, radio and theme are stored at once and say "on reload" until the next gui_xml.
- **Our screens** (ids start `z`; the doorbell is `9001`). Each is a `Custom` screen with key overrides, a 70 px `<header>` (title, back `#e034`, one right-hand control), and an empty live area `z<name>_live` (480×700, `layer="1"`). Lights and Speakers have two areas (`…_live` and `…_live2`) so a change resends only half.
- **Only element types and attributes the brain's own file uses.** Two firmware facts confirmed by disassembly for this build:
  - `ChangeScreen('<id>',N)`: N is the transition. `1` slide right, `-1` slide left, `2`/`-2`/`-3` overlays, **`0` none** (`SetTransition` @ `0x08116420`). One argument also means none.
  - `Clone` keeps a pointer to its source screen and delegates to it (`CloneView` @ `0x08128712`), so it shows the source's current content. The source must come earlier in the file.
- **Checked before sending, else the brain's file is relayed:** unique screen ids, every image button has `placeholderText` + `placeholderTextColor`, every `ChangeScreen` target exists, every Clone source comes first.

**Screens and keys** (HOME → Home; POWER short = TV power, held 2 s = `PowerOffConfirm`; VOL and MUTE → living room Sonos, everywhere):

| Screen | What it shows | Keys |
|---|---|---|
| `zhome` (start) | Clock and date in the header. Hero: the TV while it is on, else music (the doorbell for a minute after a ring), with play/pause. TV row + power. Music, Library, Lights, Cameras. Six scene buttons | OK play/pause on the hero; CH± next/previous track (±10 s on TV); MENU the Apple TV screen (its Home button while the TV is on) |
| `znp` | Art, title, progress, previous / play / next, Queue / Library / Speakers | OK play/pause; ◀ ▶ and CH± tracks; ▲ Queue; ▼ Library; MENU Speakers |
| `zatv` | What's on, progress, −10 s / play (power when off) / +10 s, Home / Apps / Control Centre (round 10: iPlayer / Netflix / Apps / Control) | Arrows and OK → Apple TV (held arrows repeat; held OK = long press); BACK = Menu; MENU = TV Home (held: Control Centre); CH± ±10 s |
| `zapps` | 12 apps a page with App Store icons | OK launches and returns to `zatv`; CH± pages |
| `zlib`, `zlist`, `zitem` | Six categories with a cover; 9 covers a page; one album/playlist/artist/track with Play / Shuffle / Next / Add and 6 tracks a page | OK opens or plays; held OK adds to the queue; CH± pages |
| `zqueue`, `zrooms` | Shuffle / Repeat / Clear and 7 tracks a page; six speakers with Join / Send here / volume | Queue: OK jumps. Speakers: OK joins or leaves, ◀ ▶ volume, held OK moves the music |
| `zlights` | Five scenes, eight lights with Off / 25 / 50 / 100, ALL OFF in the header | OK toggles; ◀ ▶ step the level |
| `zcams`, `zcam` | Doorbell large plus five thumbnails; one camera at 448×336. **Round 8: stills** with "Updated … ago" under them | Grid: OK opens. Camera: OK = Refresh (start stop); ◀ ▶ on Refresh and CH± change camera |
| `9001` | Doorbell still, "Someone's at the door", Refresh / Camera view (round 8) | OK = Refresh; BACK goes Home |

**Arrow keys and focus.** Each focus stop is its own copy of the screen (`z<name>-<k>`; the start stop is `z<name>` and holds the real live area, the others a `Clone` of it). Arrows `ChangeScreen(…,0)` between copies on the remote itself; the frame around a stop is four 4 px `progressBar`s at 100 % in the gutter. Stops are fixed places: OK sends `zz<screen>.ok.<slot>` and the server maps the slot to what is shown there now. The frame is always visible (no "first press only shows it"), starts at a fixed stop, and BACK returns to the parent's stop that leads here. `nofocus` in `data/brain/ui-options` builds without copies (arrows then do nothing on focus screens).

**Pictures** (`src/cards.js`). Almost everything visible is an image button: a native rounded button (`backgroundColor`, `activeBackgroundColor` for the pressed state, `edgeRadius`) with a transparent pre-rendered card on top: Geist type, Lucide icons, art with rounded corners, scrims. Served as 4ZL at `neeo/c/<16 hex>`, the hash of the card's whole description (theme included), so changed content is a new URL. Sizes are chosen to fit the remote's image slots (largest: 448×336 camera, 300×300 art). Largest 4ZL ≈ 190 kB (a camera); most are 1–20 kB. Bounded: 900 descriptions, 260 rendered or 48 MB, 90 sources. `flat` in `ui-options` bakes the background into the card instead (no pressed state), if the native background misbehaves.

**Live updates** (`uiGuidata`). After the brain's own `<version>` and `screenContent id="active"` (fetched live, kept 3 s, its last answer reused if the brain is away):
- `<element>` variables every time: `kclock`, `kdate`, `kvol`, `klt`/`kit`/`kct` (header titles). Names must start with `k`: see the update below.
- `<screenContent>` for the screen the remote is on only, and only areas whose content changed since last sent (again after 30 s). The remote says where it is with each screen's `onLoad="TriggerAction('zzon.<name>')"`; any screen-specific action corrects a lost one. An answer is capped at 12 kB; typical 0.3 kB idle, 2–4 kB on a change, 11 kB entering Lights.
- Nothing of ours is sent until the remote has fetched our gui_xml (remembered in `data/brain/ours-loaded`).
- One `<pushAction>`: the poke (§8f), a new id at most every 2 s on Home, Now Playing, Apple TV, Queue, Speakers and the cameras, and only for 90 s after the last real key or touch, so it cannot keep the remote awake. `nopoke` in `data/brain/np-options` switches it off. `zzpoke` does nothing (logged every 20th).
- Lists load in the background; guidata never waits (answers in 2–50 ms).
- The theme is fixed when gui_xml is built (native colours cannot change later): day/night follows on the next Reload or restart of the remote.

**Actions** (`uiAction`; UDP :3201 or `/shorturl`). `zzon.*` where the remote is · `zzpower` · `zzvolup` `zzvoldn` `zzmute` `zzplay` `zznext` `zzprev` (Now Playing's own, with optimistic state) · `zzh.*` Home · `zza.*`/`zzah.*` Apple TV press/hold (round 10: `zza.app.iplayer`, `zza.app.netflix` start that app) · `zzapps.*` · `zzlib.*` `zzl.*` `zzi.*` library · `zzq.*` queue · `zzr.*` speakers · `zzlt.*` lights · `zzcams.*` `zzcam.*` · `zzdoorbell` `zzdoor.close`. All go to the controller's `run()` through one function; **`dryrun` in `ui-options` (or `NEEO_DRYRUN=1`) logs instead of acting.** Held keys are thinned (Apple TV 140 ms, speaker volume 200 ms, light steps 350 ms).

**TV power** (POWER key, Home's power button, the Apple TV header and hero). The controller's `tv.power`, ported from ha-dash's `RoomTv`: waking or sleeping the Apple TV, with HDMI-CEC switching the Frame. On/off is judged by the AV socket's watts (`tvAwake`). Two differences from ha-dash, both already in the simulator: the command goes through the pyatv bridge first (HA `remote.turn_on/off` if it is down; ha-dash calls `media_player.turn_on/off`), and state comes from the socket rather than HA's Apple TV entity. The screen says "Turning on the TV" at once, and a second press within 8 s is ignored. The stock long press is wired as the brain's recipe screens wire it (`onRelease` short, `onLongPress="ShowPopup('PowerOffConfirm')"`); whether a release after the long press also fires is not known.

**Doorbell.** For 60 s after a ring: Home's hero is the snapshot; the next guidata carries `pushAction … ChangeScreen('9001',1)` (once per ring; `nodoorpush`); and `radioJump('9001')` asks the brain to push the same jump by radio (§8f `testpushaction`). The radio jump runs only for a real, fresh ring from HA, once per ring, at most once a minute, only in mode `ours` with our interface loaded; `noradio` switches it off and `dryrun` logs it. **Never called in testing.** Screen `9001`'s `onLoad="TriggerAction('zzdoorbell')"` makes the remote pull the snapshot.

**Guards.**
- **Fallback:** any error building our gui_xml or guidata → the brain's own answer is relayed.
- **Crash guard:** a gui_xml request without a query is a boot (Reload adds `?serial=…`). Two within 2 minutes in mode `ours` → `data/brain/mode` is rewritten to `relay` and `CRASH GUARD` is logged. Set it back by hand. Not counted while the brain is unreachable (see next point).
- **The brain must be reachable.** Our gui_xml and guidata survive without it (its last answers are kept in `data/brain/last-brain-gui.xml` and `last-brain-guidata.xml`; guidata then asks it only every 15 s), but `checkAirkey`, `neeo.xml` and the rest of the boot sequence are still relayed. **Seen 2026-12-13 22:06:** the brain dropped off the network (no ping) at about 22:00:50; the remote woke, took our gui_xml (first time on the device), sent `checkAirkey` 1.3 s later, which failed, and then asked for gui_xml again every ~4 s. The guard (then without the exception above) read that as a boot loop and set `relay`. So: a failed `checkAirkey` makes the remote refetch gui_xml, and our gui_xml was at least accepted far enough for the boot to go on to its next step. Nothing more is known from the device yet.
- **Checking a mode without the remote:** from the dev box only, `?zzmode=ours|test|relay` answers one request in that mode, `guidata_xml?zzpeek=<screen>` shows one screen's content without touching state, and `neeo/c/<hash>?png` returns a card as PNG. `scratchpad/build/check.mjs` builds everything, renders previews and routes every action id dry.

**Left out for now:** an artist's albums (artists show top tracks), the queue's "TV sound" switch, focus memory inside a screen, automatic day/night reload, an on-screen keyboard.

### 8g, update of the night of 2026-12-13: layout 7 (supersedes the screen/key table above where they differ)

**The crash at 22:43 and the firmware bug behind it (fixed, the most important fact in this section).**
- Settings → Reload killed the remote: `ReloadGUI … BuildGUI: Building GUI.... FATAL ERROR: erase 120` (guilogger `/exception` posted 22:44:51).
- Cause, by disassembly: on a reload `Scope::Clear` (@`0x0811a5ec`) erases every variable whose name does not start `[[tr2` from a **sorted** list (0x20-byte entries) while walking it, advancing after each erase. It skips every other entry, and if the **last** entry of the list is one it erases, it steps past the end and the next erase trips ustl's `memblock::erase` assert (`ep + n <= size()`, memblock.cpp line 120).
- The brain's own variables all sort before `tr2` (`hide_…`, `loading_…`, numeric ids), so the stock interface never hits it. Ours were called `zz…`/`z…_live…`, which sort **after** `tr2`: a reload crashed whenever the count worked out odd (about every second reload; the 22:16 and 22:30 reloads were luck).
- **Rule: every variable name we send or bind must sort before `tr2`. All of ours now start with `k`** (`kclock`, `kdate`, `kvol`, `klt`, `kit`, `kct`, `kfps`, `k.<area>.<i|t|v><n>`, `kp.…`, `kn<n>`). `scratchpad/build/vars.mjs` checks it. A side effect of the same bug: about half of our variables survive a reload with their old value; harmless, we resend.
- The crash guard tripped partly on a false boot: after a restart of our server the remote re-fetches `gui_xml` without a query (22:43:10) without having booted. Such a fetch in the first 45 s after our own start is no longer counted.
- **One-step revert:** once a build has run on the remote for 3 minutes, its source is copied to `data/brain/good-src/` (`PROVEN` says which layout and when). Revert = `cp data/brain/good-src/*.js src/` and restart. (A mode serving an old gui_xml alone would not work: the live content and action ids must match the gui.)
- **Corrected 2026-12-14 (font files, `REMOTE-ASSETS.md` §3):** glyph `#e028` (power) **is** in the remote's `symbol` font (58 px); it is missing only from `smallsymbol` (30 px). The `GetCharData … [E028]` errors of 2026-12-13 therefore came from a use with `icoFont="smallsymbol"`, not from the brain's own `PowerOffConfirm` popup, which uses `symbol` and is fine. Until round 12 our Apple TV and Home power buttons were pictures; with the option word `icons` they are `#e028` in `symbol`.

**In-place updates (no more blank flash).** Replacing a `screenContent` rebuilds the area and every picture shows its placeholder first. So an area's content is sent as a template: each card picture, text and bar value is a variable (`image="[[k.zhome_live.i0]]"`, `text="[[…t1]]"`, `value="[[…v2]]"`), and the template is resent only when its structure changes. Firmware facts:
- guidata `Process` @`0x080ec418`: `<element key type="image">URL</element>` also calls `ContentManager::GetImageContent(url, addRef=0)` (@`0x08129304`) = download into the cache without showing (a preload).
- The image element resolves its source through `Scope::Get` on **every draw** (@`0x08124ef8`); a source starting `[[` is one whole variable name. When the resolved URL changes and the picture is cached, the swap is immediate. A button's `image` goes through the same code.
- So a new picture is first preloaded (`kp.<var>`), and the variable is switched when our server has seen the remote's GET finish (or after 1.5 s if it never asked: already cached). Cards whose colour shows a state draw that colour themselves, so a state change is a new picture, not a new layout.
- Option words in `data/brain/ui-options`: `noinplace` (old behaviour), `livecam` (round 8: the near-live camera below instead of stills; off by default), `nolive`, `prefetch` (off by default: preload neighbouring screens' pictures; ran 4 minutes on the device without trouble, not yet proven; round 9: only for screens the remote has not built yet, and only pictures of the 139 000 B slot class or smaller), `nofocus`, `flat`, `nodoorpush`, `noradio`, `dryrun`. Round 9 adds `prebuild` (off, unproven), and four ways back that are off unless written there: `reenter`, `pictitle`, `noahead`, `nonear` (see round 9). Round 11 adds `warmup` (off, unproven: after a reload the layouts and pictures of the main screens are sent ahead while the remote is idle; it takes the place of `prefetch` and `prebuild`) and `nowarmlayout` (with it: pictures only); see round 11.

**Near-live camera** (single camera and doorbell screens; **since round 8 only with the option word `livecam`**, see round 8). A new snapshot is rendered only when the previous one has reached the remote, at most every 450 ms, while the last real key is under 2 minutes old; the remote is poked on every answer meanwhile. Measured on the device 22:33: **about 0.6 frames a second at full detail (448×336, ~190 kB per frame, ~0.9 s to deliver)**. After 5 frames the server tries half detail (~70 kB) and keeps it only if at least 25 % faster; that part has not run on the device yet. The header shows the rate. Cost: about one poll a second and 200 kB a second of Wi-Fi while watching; it stops on leaving the screen, on sleep, or after 2 minutes without a key. `nolive` switches it off.

**Layout rules.** Play/pause is always the 104 px amber circle; previous/next 80 px circles; cards and tiles rounded rectangles; round = action. Every tappable element is at least 72×72 with 8 px between neighbours (`scratchpad/build/touch.mjs`); the header buttons are 100×70 and 120×70 because the header is 70 px high. One hint/confirmation line at the bottom of every screen (`foot`): it shows a toast for 3 s ("Added to queue", "Relax scene on") or the screen's hint.

**Screens now.** Home: hero + play, TV row + power, Music / Library / Lights / Cameras, then Bright / Focus / Relax / All off (the wall tablet's three lounge scenes; All off = the wall tablet's downstairs list in `config.js` `ALL_OFF`, only those that are on). Speakers: downstairs only, `MUSIC.downstairs` = Living Room and Family Room (HA has no floors; the Office is upstairs per ha-dash's wall page `upstairsGroups`), two 148 px rows with volume − / +. Lights: Lounge, Lamps, Dining table, Cove, Christmas tree (Ambience, Skylight, Kitchen removed), 104 px rows with − / +. Item screen: Play / Shuffle start at once, show "Starting…" and jump to Now Playing; the same play within 5 s is ignored.

**Key map (one set of rules).**

| Key | Everywhere | Exceptions |
|---|---|---|
| VOL+ / VOL− / MUTE | Living Room Sonos (music and TV sound). Held: repeats, throttled | none |
| POWER | short: TV on/off (8 s lock-out). Held 2 s: the remote's own power-off question; the release after it is ignored | none |
| HOME | Home, way back emptied | none |
| BACK | back to the screen you came from | Home: nothing. **TV contexts** (Home while the TV is on, Apple TV screen, Now Playing showing the TV): the Apple TV's back |
| header back arrow | always screen back, also in TV contexts | |
| MENU | nothing (also on the camera screens) | TV contexts: Apple TV Home (Apple TV screen: held = Control Centre). Home, TV off: Lights (via server) |
| Arrows | move the focus only; DOWN past the last row / UP past the first turns the page on paged lists | Apple TV screen: the Apple TV's arrows. Speakers and Lights rows: LEFT/RIGHT = that row's volume / level. Camera, on Refresh: LEFT/RIGHT = previous / next camera (round 8) |
| OK | activates the focused element (held on a list item: add to queue; on a speaker: move the music there) | Apple TV screen: Apple TV select. Camera, Doorbell alert: Refresh is the start stop, so OK = a new still (round 8) |
| CH+ / CH− | next / previous page on paged screens | Home, Now Playing: next / previous track (±10 s on TV). Apple TV: ±10 s. Camera: next / previous camera |

Held keys repeat every 80 ms on the remote; the server lets through one track step per 600 ms, one page per 300 ms, one camera per 350 ms, one play/pause per 350 ms.

**BACK, screen by screen** (key and header arrow are the same unless stated). Screens with one way in go back on the remote itself; the others send `zzback` and the server, which keeps the way back from the `onLoad` reports (`zzon.<screen>.<stop>`), answers in the next poll (~0.5 s) with `ChangeScreen`.

| Screen | BACK |
|---|---|
| Home | nothing (TV on: key = Apple TV back) |
| Now Playing | where you came from, via server (showing the TV: key = Apple TV back, arrow = screen back) |
| Apple TV | key = Apple TV back; arrow = Home |
| Apps | Apple TV screen |
| Library | where you came from (Home or Now Playing), via server |
| List → Library, Item → List | on the remote |
| Queue, Speakers | where you came from, via server |
| Lights | Home |
| Cameras | Home (its Cameras tile), on the remote (round 8; was via server) |
| Camera | Cameras, on the remote |
| Doorbell alert | Home, on the remote (round 8; was "where the remote was when it rang", via server) |

Round 8: the camera screens' BACK (key and arrow) is `TriggerAction('zzleave.<screen>');ChangeScreen(<parent>,-1)`: the jump
is the remote's own, and the action tells the server at once (it stops that screen's pictures even if the parent's `onLoad`
report is late or lost; leaving the alert also ends the doorbell's minute on Home). A server jump (`zzback`, MENU → Lights,
POWER → Apple TV) is now kept 10 s (was 4) but dropped as soon as the remote reports another screen, so it is never stale.

**Performance.** Card hashes now survive a restart (`data/brain/card-specs.json`; before, the remote kept asking for hashes the new process did not know: 71 × 404 in 15 minutes). No card over 200 kB (blur fallback). Keep-alive 75 s. The server renders the likely next cards every 20 s while the remote is in use. Before figures (22:16–22:31, `zzon` → last image, median): Home 1.6 s, Now Playing 3.0, Apple TV 1.8, Library 4.9, List 2.6, Item 2.5, Speakers 1.9, Lights 3.9, Cameras 2.7, Camera 1.1. **After figures are still to be measured** (`python3 scratchpad/build/loadtimes.py <since-iso>`): the remote crashed on the reload before it showed the new layout.

**Round 2 the same night (visual pass).**
- Titles are sentence case ("Now Playing", "Apple TV"), as on the wall tablet and the Car Thing. Amber is only the primary action, an active state and the doorbell alert.
- Scenes have the wall tablet's icons (sun, focus, sparkles).
- The doorbell alert (`9001`, title "At the door" in amber) is an amber banner with a ringing bell, the snapshot, and Dismiss / All cameras. The camera viewer has a LIVE badge and the camera's name as title.
- Every header variable is sent in every guidata answer (also `kfps`, empty when not live), so no binding is ever shown unset.
- Lights rows map to: Lounge `light.living_room_ceiling` (the Hue room: dining 1–3, sofa 1–2, AV left/right/middle), Lamps `light.living_room_lamps`, Dining table `light.living_room_dinning_table`, Cove `light.living_room_cove_light` (on/off only), Christmas tree `light.living_room_christmas_tree`. A light HA reports as unavailable, or any light while HA is disconnected, shows "Unavailable" dimmed.
- Offline and empty states: "Music is offline / Music Assistant reconnects by itself" (Home hero, Now Playing, Library tiles "Offline", lists, Queue, Speakers); "Home Assistant is offline" in the bottom line of Home, Lights, Cameras, Camera and under the Apple TV title; "The queue is empty / Add something from the library"; "No ring yet". Previews: `scratchpad/build/previews/states/`.

**Round 3 the same night (after an independent design review).** Done: page gradient top `#0f1014` and a 1 px hairline inside every surface card (card op `b`), so cards have an edge; pressed colour is the lit colour; focus ring 3 px with a 3 px gap (still square: rounding it needs corner pictures in the static screens, which is unproven there and would add fetches on every focus move); Home tile icons neutral, amber/lit only when lights are on or music plays; Library tiles carry no text on the art (picture on top, caption band below); − / + are 72 px circles; volume and level bars amber only when playing, grouped or on, and no empty bar on a light that is off; Apple TV when off shows only the art, "Turn on the TV" and the one power button; the alert has an ink-0 title, one "All cameras" button and "BACK closes"; hints are one short line at most (`2 / 4` on paged lists, "LEFT / RIGHT volume"); Now Playing's bar is 4 px and its bottom line says "Next: …". **Not done from that review:** titles/footers as pictures (`imgtitles` was not built: pictures in the header are unproven), the one-card Home hero, dropping focus stops on empty lists (stops are fixed in the static file), a shared empty-state block with icon, rows for short cover lists, cropping the cameras' timestamp, the mono volume figure, scene check mark, live doorbell age, art glow.

**Round 4 the same night (against `docs/STYLE.md`).**
- Flow changes, all answered by the server with a `ChangeScreen` in the next poll (~0.5 s): **MENU on Home with the TV off opens Lights**; **POWER switching the TV on from Home or Now Playing jumps to the Apple TV screen**; **OK on Home's hero opens the Apple TV screen when the hero is the TV** (music hero: OK is still play/pause); on an empty queue OK opens the Library; the doorbell alert's button and OK open the **live doorbell view** (was All cameras). BACK / MENU on Home with the TV on are unchanged (Apple TV back / Home), as the user decided.
- Apple TV with the TV off shows only the art, "Turn on the TV" and the power button. Play is drawn neutral while music is offline. The playing queue row is lit with an amber title, not a full amber fill. Speakers and Lights both use − / +. Lights' "All off" is a native button (104×48, radius 14) in the header. TV icon and power glyph are amber when on (no blue/green). LIVE dot is the `bad` red. Scene buttons are 104 px tall; button icons 22 px. Copy: "Now playing", "Left and right: volume", "Reconnecting…", "Play next".
- A camera's first live frame is sent at half detail (~70 kB), the following ones as before.
- **Not done from the round 4 review:** OK on a cover playing at once with hold = open (it would replace hold = add to queue and needs per-kind care for artists and radio; the key map is unchanged: OK opens, hold adds); the full type scale and Bricolage / Geist Mono (sizes are still mixed); Library mosaics; cropping the cameras' burned-in timestamp; one offline block per Library screen; focus memory in Library and Lights; level % as native text on Lights; rounded focus ring.

**Round 5 the same night (the rest of `docs/STYLE.md`; checked locally only, like rounds 2 to 4).** Layout number still 7: no focus stop, slot or screen id changed, so a remote with round 4's gui_xml stays in step.
- **Type and fonts.** Every text in a card is on the scale 13 (the caps eyebrow only) / 15 / 18 / 22 / 28 (`theme.js` `TYPE`); nothing is 12.5, 14, 16.5, 19, 21 or 26 any more. Card text takes a family (`f` in a text op, `cards.js`): Bricolage Grotesque for the 28 px titles (Now playing, Apple TV, the item's name), Geist Mono for numbers (durations, track numbers, volume, light %, camera time), Geist for the rest. Both new families are in `~/.local/share/fonts/neeo` and sharp/librsvg finds them (test render `scratchpad/build/r5/font.png`). Only Regular and Bold files exist: Bricolage "600" is drawn with **Bold**, Geist Mono "500" with **Regular**. Button labels are 18 with a 24 px icon; the four-up buttons (103 wide: the item's actions, the Apple TV row) take 15 and a 20 px icon, because 18 does not fit them. Icons are 20 / 24 / 28 / 32 only.
- **One offline or empty block a screen** (`block()` in `ui.js`: icon, what is wrong, the way out, drawn in the first focus stop's place). Library offline: the block replaces the first tile and the other five keep only their names (no six "Offline"). Lights without Home Assistant: the block in the first row, the other rows names only. A light that is unavailable has no − / + (the row stays a stop). Cameras, the single camera, the doorbell alert and the Apple TV screen say "Home Assistant is offline / Reconnecting…" once, where the picture or title is; Home says it in the foot and its tiles no longer repeat "Offline". Queue, Speakers, lists, the item and Apps use the same block for empty, loading and offline. "TV off" is no longer followed by "Screen off" (one line a fact; "Frame showing art · …" still shows, it is a second fact).
- **Library pictures.** A tile shows a 2 × 2 mosaic of the list's first four distinct covers (42 px each), one whole cover when there are one to three, the plain icon when none. A picture that three or more items share is not a cover (Music Assistant's own logo on its built-in playlists) and is left out. Music Assistant's image proxy gives 256 px at the least (`size=128` answers 400).
- **Cameras.** The camera's own burned-in date and time is cut off: the top 5 % of every snapshot (`cr` in a picture op; measured on all six cameras, it ends 3.1 to 3.5 % down; the Garden camera has none). The large pictures carry a 36 px band at the foot, black at 55 %: the camera's name, and our own time in Geist Mono (hours and minutes on Cameras, with seconds on the live view; the time the frame was asked for, so a frame keeps one URL).
- **Focus memory, built but off: option word `focusmem`.** Library comes up on the category last opened (also after BACK from a list), Lights on the row last focused. A screen is always entered at its start stop, so the server follows with `ChangeScreen('<that stop's copy>',0)` in the next poll (the BACK route's push, without a slide), dropped if the focus has moved meanwhile or after 2.5 s. Off by default because a pushed `ChangeScreen(…,0)` has never run on the device, and the ring will be seen to hop from the first stop about half a second after the screen opens.
- **Bytes.** The LZ4 encoder (`fourzl.js`) now also tries the same place in the row of pixels above as a match (ordinary LZ4 output; every picture type checked to decode to the identical pixels, `r5/rt.mjs`): a full camera frame went from ~187 to ~150 kB, a half-detail one from ~70 to ~54 kB, flat cards 10 to 30 % smaller. **Quick first pictures** (`quickPic`, on by default, off with `noquick`): for 2.5 s after a list page or Now playing is opened (4 s on Cameras), the photos are sent at half detail (and 4 bits a colour for covers), then the sharp ones are preloaded and swapped in place; skipped when the remote fetched the sharp picture in the last ten minutes. A list page of nine covers was 349 kB (over the 250 kB limit) and is 117 kB at first paint; Cameras 231 → 86 kB; Now playing 197 → 64 kB. Photos over 120 kB get the light 0.6 blur; fewer colours on the final picture were tried and rejected (bands badly on the infra-red cameras).
- **Budget, first paint with nothing cached** (`scratchpad/build/r5/perf.mjs`; pictures = distinct URLs; estimate from STYLE 9.1's fit):

| Screen | Pictures (≤ 8, limit 12) | kB (≤ 150, limit 250) | Estimate |
|---|---|---|---|
| Home | **12** | 77 | 2.6 s |
| Now playing | 8 | 64 | 2.0 s |
| Apple TV (TV off) | 3 | 7 | 1.2 s |
| Apps | **12** | 90 | 2.6 s |
| Library | 8 | 112 | 2.0 s |
| List (9 covers) | **9** | 117 | 2.2 s |
| Item | **10** | 100 | 2.3 s |
| Queue | **10** | 90 | 2.3 s |
| Speakers | 4 | 18 | 1.3 s |
| Lights | 7 | 27 | 1.8 s |
| Cameras | 6 | 86 | 1.7 s |
| Camera, Doorbell | 3 | 61 / 67 | 1.2 s |

  Every screen is inside the byte budget. **Five are over the 8-picture budget and none over the limit of 12; that was not fixed.** Each button is one picture, so Home (12 buttons), Apps (12 icons), a list page (9 covers), the item (header, 4 actions, 5 tracks) and the queue (3 controls, 7 tracks) cannot go under 9 to 12 without a redesign: fewer things on the screen, or tiles and rows drawn natively in the firmware's own font. That is a design decision for daylight and the device, not a blind change at night. What softens it already: pictures are cached by URL, so only the first visit pays; `prefetch` (still off, unproven) loads the neighbouring screens' cards ahead.
- **72 px rule and the Lights header button.** STYLE's component table gives the header's right-hand button as 104 × 48, its checklist asks 72 × 72 for every target, and the header is 70 px high. The button stays 104 × 48 as the table says; the checklist now says the 72 px rule is for the live area. The firmware's `touchRegionModificator="15"` probably widens the touch area (unverified). "All off" is also on Home at 103 × 104.
- **Not done:** the picture-count budget (above); Bricolage SemiBold and Geist Mono Medium files (Bold and Regular stand in); focus stops that show nothing when a list is empty or offline (stops are fixed in gui_xml: only the first one holds the block, the ring can still be moved to an empty place); the 1 s wait before "Loading"; level % as native text; the rounded focus ring.
- **Previews:** `scratchpad/build/previews/final5/` (`contact-all.png` night, `contact-day.png`, single screens, `perf.txt`) and `states5/` (Music Assistant away, Home Assistant away, `quick-first-pictures.png`). Checks: `scratchpad/build/r5/` (`check5.mjs` previews and action routing, `static.mjs` rules, `perf.mjs` budget, `round5.mjs` focus memory and quick pictures, `rt.mjs` encoder round trip) plus the earlier `touch.mjs`, `nav.mjs`, `vars.mjs`, `unit.mjs`, `flow3.mjs`, `flow4.mjs`. `NEEO_UI_OPTIONS="word word"` adds option words for one process without touching `data/brain/ui-options`.

**Round 6, 2026-12-14 (picture budget; checked locally only).** Home, Apps, List, Item and Queue were over STYLE 9.2's 8 pictures at first paint. Redesigned so every screen is within it, **layout 8** (`GUI_LAYOUT` bumped: Apps and List have fewer focus stops, so a remote with layout 7 is told to reload).
- **New pattern: native buttons** (`nb()` in `ui.js`, STYLE 5). A button that would only show a word is now a native firmware button: background, `edgeRadius` 14, pressed colour and the label in the firmware's `normal` (23 bold), with exactly the element and attributes the brain's own REGULATORY and popup buttons use (`x y height width alignment edgeRadius onClick backgroundColor activeBackgroundColor font text textColor activeTextColor`; no image, so no placeholder needed). Proven on the device only in the sense that the brain's stock Settings/About screens draw them; **none of ours has been seen yet** (the Lights header's "All off", round 4, is the same element). Its label is static in the template (the in-place update only templates `image`, textView `text` and bar `value`), so a label change rebuilds the area once.
- **New pattern: on-bar** (`mark()`): a 32 × 4 `progressBar` under a native button, value 100 (amber) when on, 0 otherwise, its background pre-mixed from the page gradient at that height. The value is a variable, so a scene change is set in place (`flow3`: "scene … set[1]", no layout resent).
- **Nothing is layered.** KNOWLEDGE has no proof that a native element drawn over a picture or another button draws on top or passes touches, so merged pictures with buttons over them were **not built** (not even behind an option word). Every native element sits beside or under the pictures.
- **Home:** the four scene buttons (Bright, Focus, Relax, All off) are native, 103 × 80, labels only (the icons are gone: that was the price of 4 pictures); the scene that is on has the amber on-bar under it. The tiles grew to 218 × 112 to use the space. Hero, play, TV row, power and the four tiles stay pictures: **12 → 8**.
- **Apps:** 8 a page in 2 × 4 cells of 218 × 148 (icon 88, name 18 under it; the app that is on: lit card, amber name). **12 → 8**; 37 apps are now 5 pages.
- **List:** seven rows a page, 448 × 80, each one picture: cover 56 (round for an artist, radio icon for radio when there is no cover), name 18/600, second line 15. Was nine covers 3 × 3. **9 → 7**, 117 → 50 kB. Quick first pictures still apply.
- **Item:** Play / Shuffle / Up next / Add are native (Play the amber fill). "Play next" became **"Up next"**: "Play next" does not fit 103 px in a 23 px bold face; the toast still says "Playing next". **10 → 6**.
- **Queue:** Shuffle / Repeat / Clear are native; on = lit with amber ink and the word says it ("Shuffle on", "Repeat all", "Repeat one"; off just "Shuffle", "Repeat"). **10 → 7**. A toggle rebuilds the queue area once (its row pictures are cached by then).
- **Unchanged:** key map, BACK rules, slots of every other screen, action ids (`zzapps.ok.0–7`, `zzl.ok.0–6`/`zzl.add.0–6` now), the amber play circle, speakers, lights, TV hero rules.
- **Budget, first paint, nothing cached** (`scratchpad/build/r6/perf.mjs`, also in `previews/final6/perf.txt`):

| Screen | Pictures | kB | Estimate |
|---|---|---|---|
| Home | **8** (was 12) | 70 | 2.0 s |
| Now playing | 8 | 64 | 2.0 s |
| Apple TV (TV off) | 3 | 11 | 1.2 s |
| Apps | **8** (was 12) | 66 | 2.0 s |
| Library | 8 | 112 | 2.0 s |
| List | **7** (was 9) | 50 | 1.8 s |
| Item | **6** (was 10) | 92 | 1.7 s |
| Queue | **7** (was 10) | 81 | 1.8 s |
| Speakers | 4 | 18 | 1.3 s |
| Lights | 7 | 28 | 1.8 s |
| Cameras | 6 | 109 | 1.7 s |
| Camera / Doorbell | 3 | 81 / 87 | 1.2 s |

  Every screen is now within 8 pictures and 150 kB.
- **Previews** draw native text in DejaVu Sans (the firmware's `fontbold.ttf` is not on the dev box), so on the device the native labels will look somewhat different in shape and width; DejaVu is wide, so they should if anything fit better. `previews/final6/` (`contact-all.png`, `contact-day.png`, singles, `perf.txt`); `previews/redesign-before-after.png`. Checks in `scratchpad/build/r6/` (`check6.mjs`, `static.mjs`, `perf.mjs`, `round6.mjs`) plus `touch.mjs`, `nav.mjs`, `vars.mjs`, `unit.mjs`, `flow3.mjs`, `flow4.mjs`. Round 5 sources for roll-back: `scratchpad/build/r6/pre/`.
- **Not done:** merged pictures with native buttons layered over them (unproven: needs one device test of a textView or button over a picture first); native text inside list rows (it would need layering too, and the Geist row cards fit the budget anyway).

**Round 7, 2026-12-14 (live numbers are native; checked locally only).** Dimming a light or changing a speaker's volume
used to draw the new value into the row's picture, so every step was a new card (preloaded, fetched over the remote's
slow Wi-Fi, then swapped on the next poll). Now the number is native. Layout number unchanged (8): no focus stop, slot,
screen id or action id changed.
- **Rows.** Each Lights and Speakers row is a card of 176 × 104 (Speakers 176 × 148) holding only the icon, the name and,
  for speakers, a state word (Playing, Paused, With Living Room, Own music, Not playing; no track title any more, it made
  a new picture per track), lit with an amber icon when on / playing / grouped. Beside it, in its own column (x 200–288,
  nothing over the card or the circles), the **live value** (`liveValue()` in `ui.js`, STYLE 5): a `textView` in the
  firmware's `normal` (23 bold), ink0, "70%" / "Off" / "On" (Cove) or "36" / "Mute", and a 72 × 6 `progressBar` under it,
  amber, on an invisible track (the page colour pre-mixed at its height, as the on-bar), value 0 when the light is off or
  the speaker is not playing or grouped. The − / + circles, the 12 / 16 px row gaps, the key map, BACK, the light list,
  downstairs-only speakers, the offline block and the unavailable row (full-width card, no value, no − / +) are
  unchanged.
- **Why it is in place.** The template (`template()`) already turns every textView `text` and bar `value` into a variable
  (`k.zlights_live.t<n>`, `….v<n>`); colours are fixed in the template, so a step only sends those two variables and the
  area is never rebuilt. The card's picture changes only with on/off, playing/grouped or availability.
- **Proven or not.** `textView text="[[k…]]"` updated by `<element>` is verified on the remote (21:16 test, §8e).
  `progressBar value="[[…]]"` is what the brain's own upgrade screen uses; ours (focus ring, on-bars, these bars) have not
  been seen on the device. A native element **beside** a picture is the only arrangement used (checked by
  `r7/overlap.mjs`: no textView or bar overlaps any button on any screen, also with lights on at several levels, one
  unavailable and Home Assistant away). The firmware's bold face is not on the dev box, so the previews draw DejaVu Bold:
  the real "100%" should be narrower; whether it fits 88 px is to be seen (test plan step 13).
- **Measured** (`scratchpad/build/r7/level.mjs`, fake state in the test process only, actions dry), per step:

| | before (round 6) | after (round 7) |
|---|---|---|
| light level step | 1 new picture (4.4 kB 4ZL) + preload and swap, 218 B of guidata over the idle answer; shown on the **2nd** poll after the picture arrived | **0 pictures**, 2 variables, 93–95 B; shown on the **1st** poll |
| speaker volume step | 1 new picture (6.7–6.8 kB) + preload and swap, 146 B; 2nd poll | **0 pictures**, 1 variable (2 while playing), 44 B; 1st poll |
| light switched off / on | 1 picture (off card) / 0 if cached | the same (the card's look changes): 1 picture of 3.2 kB, 310 B; or 0 and 159 B |

  Before, a step cost no picture only when that exact row (level included) had been shown in the last ten minutes.
  First paint: Lights 7 pictures, 23 kB (was 28), entering guidata 7.1 kB (was 5.2, under the 8 kB budget: 15 more
  variables); Speakers 4 pictures, 17 kB (was 18), 3.2 kB. Full table: `previews/final7/perf.txt`.
- **Previews** `scratchpad/build/previews/final7/` (`lights.png`, `speakers.png` night; `-day`; `-night-fake` / `-day-fake`
  with lights at 100 / 25 / off / on / 50 and the living room playing with the Family Room grouped, fake state only) and
  `previews/lights-speakers-before-after.png`. Checks in `scratchpad/build/r7/` (`check7.mjs` (`FAKE=1` for the fake
  state), `static.mjs`, `perf.mjs`, `round6.mjs`, `overlap.mjs`, `level.mjs`, `rt.mjs`) plus `touch.mjs`, `nav.mjs`,
  `vars.mjs`, `unit.mjs`, `flow3.mjs`, `flow4.mjs`. Round 6 sources for roll-back: `scratchpad/build/r7/pre/`.
- **Not done:** a visible track under the level bar (it would show an empty bar for a light that is off, against STYLE;
  the colour cannot change without rebuilding the area, and whether `hidden="[[…]]"` works on a `progressBar` is not
  known); native text inside other cards (Now playing's volume is already a header value).

**Round 8, 2026-12-14 (camera stills; native BACK on the camera screens).** **Layout 9** (`GUI_LAYOUT` bumped: the
Camera and Doorbell alert screens have new focus stops and the camera screens' BACK changed), so the remote must be
reloaded (Settings → Reload).
- **Why.** `remote.log` 09:31:45–09:32:30: on Cameras, Camera and the Doorbell screens the near-live view and the grid's
  4 s refresh kept the remote's Wi-Fi busy: ~130 kB 4ZL frames taking 2–4 s each ("4zl 132793B 3943ms"), the next asked
  for before the last had arrived, thumbnails (12–30 kB) every 20 s. BACK was pressed ~15 times and MENU 3 times in ~25 s
  and the screen did not change. Cameras' BACK was server-routed (`zzback` → `S.backPush`, a `pushAction` in the next
  guidata, 4 s expiry), and a remote busy with pictures did not act on it. Two more faults found in the same window:
  (1) the server's way back was wrong: Doorbell → Camera → (native BACK) Cameras left the stack `home>door>cam>cams`, so
  `zzback` on Cameras jumped to **Camera**, not Home; (2) at 09:32:21 the remote sent `zzmn.home` (MENU on Home) while
  the server still thought it was on Cameras (the Home `onLoad` report never arrived), so it kept sending Cameras
  pictures to a remote that had left.
- **Stills** (`ui.js` "camera stills", `cards.js` `camShot`). A snapshot is fetched from HA first and offered only once it
  is here (a failed refresh keeps the old picture). Each picture place shows one snapshot: half detail first, then full
  detail once (only if that camera's full card is under 200 kB: the noisy Front camera's is ~300 kB, so it stays at
  half, ~136 kB). Auto refresh (once a poll, `planStills`): never while any picture is on its way to the remote; not
  within 5 s of a key or touch or while a server jump waits; only while the remote is in use (90 s after the last key,
  the poke's window); after the radio has been quiet 3 s (5 s on the grid), or 3 × the last camera picture's delivery
  time on a slow link. Camera and Doorbell alert: every 5 s at half detail. Grid: one picture at a time, each about every
  30 s (the large one at half detail, thumbnails sharp). Home's doorbell hero (60 s after a ring): every 15 s. A
  screen's first layout waits up to 1.5 s for its first snapshots, so the remote does not fetch "Getting a picture"
  cards only to replace them. `livecam` in `ui-options` brings the near-live view back (default off); `nolive` is now
  redundant.
- **Refresh.** Camera: a native Refresh button (448 × 72, y 448) is the start stop, so **OK = a new still** (full detail
  where allowed; never on top of a picture in flight); LEFT / RIGHT on it and CH± change camera; DOWN reaches the two
  camera buttons; tapping the picture refreshes too (it used to be next camera). Doorbell alert: Refresh (start stop) and
  Camera view (was "Live view"), native, y 488. `zzcam.refresh`, `zzdoor.refresh`.
- **How old.** A native `small` ink2 line under the picture (grid: one line at y 504 for the oldest picture), a template
  variable: "Updated just now" / "Updated 15 s ago" (5 s steps) / "Updated 2 min ago" / past an hour "Updated 08:15";
  "Refreshing…" after Refresh; "Couldn't refresh · updated 2 min ago" when the last try failed or HA is away (the old
  picture stays); with no picture at all the offline block. The band keeps the snapshot's own time (with seconds on
  Camera and the alert). The LIVE badge is gone.
- **BACK and MENU.** Cameras → Home (stop 6, the Cameras tile), Camera → Cameras, Doorbell alert → Home: all native,
  `TriggerAction('zzleave.<screen>');ChangeScreen(<parent>,-1)`; `zzleave` moves the server off the screen at once (and
  ends the doorbell minute). The alert used to go back to wherever the remote was when it rang: the fixed parent Home was
  chosen because a doorbell can interrupt any screen, and "where it was" needs the server. MENU stays nothing on the
  camera screens. Server jumps in general: kept 10 s (was 4), dropped when the remote reports another screen (`from`), so
  never stale; camera refreshes pause while one waits. MENU/BACK on Home and Now Playing (`zzmn.*`, `zzbk.*`) now also
  tell the server which screen the remote is on.
- **Renderer.** The blur fallback now checks the size after its last step (it could serve 310 kB); non-camera cards get
  two more steps (1.8, 2.6); a half-detail camera picture is never blurred (blurring undid the pixel doubling: Front 136 →
  290 kB).
- **Timing simulation** (`scratchpad/build/r8/timing.mjs`, virtual clock, real snapshots and cards, dry): a remote fetching
  pictures one at a time at 0.7 s + 1 ms/kB, polling every second. Before = round 7 sources, after = round 8.

| | before | after |
|---|---|---|
| Cameras, in use (10–70 s) | 2.6 MB/min, radio busy 41 % | 0.29 MB/min, busy 10 % |
| Cameras, left alone (90–150 s) | 2.5 MB/min | 0 |
| Camera (Doorbell), in use | 4.5 MB/min, busy 77 % | 0.92 MB/min, busy 16 % |
| Camera, left alone | 4.2 MB/min | 0 |
| Doorbell alert, in use | 4.7 MB/min, busy 78 % | 0.92 MB/min, busy 16 % |
| BACK on Cameras / Doorbell (12 presses each) | via server: 11/12 and 12/12 arrive, worst 2.3 s | native: at once; radio free for the next screen within 0.5 s worst |
| Same on slow Wi-Fi (1.5 s + 20 ms/kB, like 09:32) | via server: **0/12 and 0/12** (remote always mid-download) | native: at once; radio busy 20 % on Camera/alert, 38 % on the grid |

  Full output `previews/final8/timing.txt`; step-by-step behaviour `previews/final8/stills.txt` (`r8/stills.mjs`: the
  "Updated" line, the 5 s key pause, a failing HA keeping the picture, Refresh, a waiting jump, at most one picture in
  flight). First paint (`r8/perf.mjs`): Cameras 6 pictures 127 kB, Camera 3 / 84 kB, alert 2 / 86 kB.
- **Previews** `scratchpad/build/previews/final8/`: `cams.png`, `cam.png` (Doorbell camera), `cam-2.png` (Front; its
  title reads Doorbell only in the preview, which does not set the remote's camera), `door.png` (alert), `door-off.png`
  (HA away: "Couldn't refresh · updated 10 s ago" under the kept picture). Checks in `scratchpad/build/r8/` (`check8.mjs`,
  `static.mjs`, `overlap.mjs`, `perf.mjs`, `stills.mjs`, `timing.mjs`, `touch.mjs`, `nav.mjs`, `vars.mjs`, `unit.mjs`,
  `flow3.mjs`, `flow4.mjs`, `round6.mjs`, `rt.mjs`). Round 7 sources for roll-back: `scratchpad/build/r8/pre/`.
- **Not done:** per-tile ages on the grid (no room beside the thumbnails without layering; one line instead); MENU on the
  camera screens (nothing, as the key map says); Home's MENU → Lights is still server-routed (it depends on whether the
  TV is on), but now waits 10 s and is never sent to the wrong screen. Garage and the bedroom camera show the same picture in
  every preview since round 5: that comes from HA, not from us.

**Round 9, 2026-12-14 evening (the list loop; music and screen changes made faster).** Layout number unchanged (9):
no focus stop, slot, screen id, action id or anything else in gui_xml changed, so **no Reload is needed**. Checked
locally only (dry runs and a timing simulation); the "before" figures are from the remote's own log.

- **The list loop ("Artists keeps jumping around"), fixed first.** `remote.log` 18:45:13–18:45:34: on the List screen
  the remote fetched the same six row pictures again and again, three at a time, each about once a second, for as long
  as the screen was open (103 requests for 12 pictures; 482 B idle guidata in between, so the server was not asking for
  it). Cause, as far as it can be told without the device's own log: **the picture size class.** A round-6 list row
  was 448 × 80 = 143 360 B decoded, just over the 139 000 B slots (forty of them, §8e), so each row took one of the
  **sixteen 300 000 B slots**, which Now playing's title cards (one per track, 448 × 80 too), Home's hero cards and
  the item header also use. Seven rows at once did not fit what was free: loading rows 4–6 dropped rows 1–3, drawing
  asked for them again, and so on. Every screen that worked uses at most two pictures of that class at once; the
  screens with many pictures at once (Library 6 tiles, Home 5, the queue's 448 × 72 rows) are all in the 139 000 B
  class or smaller. It was the first real visit to a layout-8 list on the device (the two earlier ones left within a
  second). **Fix:** the row's picture is 448 × 76 (136 192 B), centred in the unchanged 80 px focus stop, so gui_xml is
  untouched; the coarse-first step is gone from list rows (a row is 7–13 kB either way; it doubled the fetches and the
  slots). `r9/slots.mjs` now counts pictures per slot class on every screen (limit 3 of the 300 000 class), and the
  server writes `REFETCH LOOP on <screen>` to `remote.log` if any picture is fetched 4 times in 10 s. **Not proven on
  the device yet**, and the exact number of free slots is not known: if the list loops again, that log line will say
  which picture, and the next step is a row of two smaller pictures.
- **Where the time went** (`r9/measure.py 2026-12-14T18:40 2026-12-14T18:46`, medians):

| | measured |
|---|---|
| our server: a guidata answer / a picture | 5 ms / 0 ms (cards are rendered ahead; the 8.6 s render seen earlier in the day was a cold camera card). Not the problem |
| the remote's first poll after a music key | 0.57 s (NEXT; 0.73 play/pause, 0.77 volume; worst 1.4 s). Firmware: it pulls 0.5 s after its UDP action. Cannot be shortened |
| then a poll about every | 1.1 s while keys are being pressed |
| a picture, once named | asked for ~0.25 s later; 0.1 s + 1 s per 350–400 kB; three at a time |
| NEXT → new title on screen | 1.12 s: the title was a picture (10 kB), fetched after the first answer |
| NEXT → new cover on screen | 1.46 s: 100–195 kB, fetched after the first answer |
| NEXT → the whole area rebuilt (blank flash) | 19 of 22 skips: the cover's `placeholderText` was the track title, which is part of the layout |
| the same cover fetched twice | whenever both the optimistic and the confirmed state were shown: Music Assistant names it `…?size=512` in the queue and `…?size=512&fmt=jpg` on the player (two seen back to back in the window, 284 kB) |
| opening any screen | old content at once, then the layout sent again 0.5–1.15 s later (3–7 kB, blank flash, every picture drawn again): on **every** visit |
| Music Assistant state | already pushed over its websocket (`player_updated`, `queue_updated`); never stale by more than its own delay. Polling was not the problem |

- **What changed.**
  - **Now playing's layout no longer depends on the track** (constant placeholder), so a new track sets variables and
    never rebuilds the area.
  - **Title and artist · album are native text** (`normal` and `small`, centred, ASCII-folded, cut at 34 / 52
    characters): the new track's name is in the first answer after the key, with no picture. The Bricolage picture
    title is gone (`pictitle` brings it back, as a 448 × 76 card).
  - **One URL per cover** (`canonArt` in `nowplaying.js`): the optimistic and the confirmed state name the same
    picture, so it is fetched once.
  - **Optimistic NEXT is chained and looked up by id** (`npNext`): a second NEXT before Music Assistant confirms the
    first shows the track after that one; before, only the first press of a run was optimistic (the queue window is
    refreshed 400 ms after a track change). PREVIOUS is unchanged (no optimistic title: whether it restarts the track
    or goes back depends on the player).
  - **What the next key needs is sent ahead** (`aheadPics` in `ui.js`), while the remote is idle (1.5 s after a key,
    nothing on its way, no camera still due) and in use (2 minutes): the other face of the amber play/pause circle,
    and for the next queue item the cover (Now playing, Queue) or the hero card and Music tile (Home), plus Home's hero
    in the other play state. Three pictures an answer, each offered once in ten minutes. A press of NEXT or PLAY then
    needs no fetch at all.
  - **A cover that is not there yet is shown at once, coarse first** (`now` on `ib()`, `quickPic` from the time the
    track changed): the half-detail cover (~50 kB) appears as soon as it is fetched, the sharp one follows in place
    1.5 s later if the track is still the same. Skipping through five tracks no longer queues five 170 kB covers
    behind an old one.
  - **A screen is built once** (`enter()`): opening a screen the remote has built before sends no layout, only what
    changed since (`syncVars` `direct`). The camera screens are still rebuilt on entry (their layout waits for the
    snapshots). Insurance: a layout older than 15 minutes is sent again on entry, and an answer whose connection broke
    before it was written counts as not sent (`uiLost`).
  - **The screens one press away are kept current** (`ahead()` → the NEAR map, only screens the remote has already
    built): their text and bar variables and their pictures (preloaded, then switched) follow the state while the
    remote sits idle on a neighbour, each at most every 3 s. Opening Now playing from Home after the track changed
    shows the new title and cover in the slide itself.
  - **The remote's poll no longer waits for the brain** (`brainGuidata`): an answer under a minute old is served at
    once and renewed behind it (was ~30 ms every third second, at times 100).
  - While an optimistic state waits for Music Assistant, the remote is asked back at once (poke on every answer).
- **Not changed:** key map, BACK rules, speakers, lights, scenes, camera stills, the amber circle, Home's hero and
  tiles (eyebrow "· playing", "N up next" kept: their next states are sent ahead instead), every action id. The
  first-poll delay after a key (0.5–0.8 s) is the firmware's; the only thing that would beat it is a second copy of a
  screen with the other play glyph, switched by the key itself (`ChangeScreen(…,0)`), which was not built.
- **Option words** (`data/brain/ui-options`). Off by default, unproven: `prefetch` (cards of neighbouring screens the
  remote has not built yet; it helps only the first visit after a reload and fills image slots with pictures that may
  never be shown, which after the list loop is a reason to leave it off), `prebuild` (such a screen's layout ahead
  too: a layout for a screen the remote is not on has never been tried). On by default because they only use
  mechanisms in daily use (variables, `type="image"` preloads, in-place switches), each with a word to go back without
  a restart: `reenter` (rebuild on every visit), `pictitle` (picture title), `noahead` (nothing sent ahead for the
  next track), `nonear` (neighbours not kept current).
- **Before / after.** Before: the remote's log, 18:40–18:46 (median; n in brackets). After: `r9/sim9.mjs`, a virtual
  remote with the timings measured above, real cards and covers, a faked queue, dry (**simulated**, not measured). The
  same simulation run on the round 8 sources gives the "before (sim)" column, which is close to the log.

| From the key to… | before (log) | before (sim) | after (sim) |
|---|---|---|---|
| NEXT on Now playing → new title | 1.12 s (17) | 0.97 s | **0.57 s** (the first answer) |
| NEXT on Now playing → new cover | 1.46 s (17) | 1.34 s | **0.57 s** when the track had played ≥ ~3 s (cover sent ahead); else coarse cover ~0.4 s after the first answer |
| NEXT × 3 quickly → last title / a cover / sharp cover | — | 2.05 / 2.15 / 2.15 s | **0.57** / 0.96 / 3.87 s |
| … and fetched meanwhile | — | 328 kB, 3 layouts | 103 kB, 0 layouts |
| NEXT: layout rebuilt | 19 of 22 | every time | never |
| PLAY/PAUSE → glyph | 0.73 s (7); the first one after a reload two polls | 0.73 s (first: 1.83 s) | 0.73 s, the first too |
| VOL± → header value | 0.77 s (6) | 0.77 s | 0.77 s (unchanged: firmware poll) |
| NEXT (CH+) on Home → hero card | first answer 1.17 s (1, CH−), then the card's fetch | 1.67 s | **0.57 s** |
| PAUSE on Home → hero card says "paused" | — | 1.83 s | 0.73 s |
| Play on an album → Now playing says "Starting…" | title picture 0.35 s after the screen's answer (1) | — | in the first answer (native) |

| Opening a screen → fully drawn | before (log: answer with the layout / last picture) | after (sim) |
|---|---|---|
| Home (again) | 0.95 / 1.19 s (5), rebuilt every time | **0 s**: already drawn in the slide, 0 layouts |
| Now playing (again, same track) | 0.95 / 3.96 s (3; the coarse-then-sharp cover) | **0 s** |
| Now playing, track changed while on Home | title 1.11 s, cover 1.13 s, sharp 4.05 s (before, sim) | **0 s** (kept current from Home) |
| Lights (again) | not opened in this window; before (sim): rebuilt at 0.75 s, 8 kB | **0 s**, answer 1 kB |
| Library, Speakers, Apple TV, Item (again) | 0.74 / 1.32, 0.78 / 1.71, 1.15 / 1.56, 0.50 / 0.94 s (first visits in this window) | 0 s on a later visit; a first visit after a reload is as before |
| List | 0.84 s, then the loop (24 fetches in 6 s) | 7 pictures once (first visit ~1.8 s by STYLE 9.1's fit) |
| Cameras, Camera, Doorbell | 3.3 / 5.5 s, 0.34 / 0.79 s | unchanged (round 8 stills) |
| any first visit after a reload | Home 1.35 s, Lights 1.34 s (sim) | the same (`prefetch` / `prebuild`, off, would shorten it) |

- **Checks** in `scratchpad/build/r9/`: `measure.py` (the tables above from the log), `loops.py` (repeated fetches per
  visit), `slots.mjs` (slot classes), `flow9.mjs` (no layout on a later visit, native title, cover ahead, NEXT / PLAY /
  volume in the first answer, Music Assistant's two cover names give one URL, "Starting…"), `sim9.mjs before|after`
  (`sim-before.txt`, `sim-after.txt`), plus round 8's `static`, `overlap`, `touch`, `nav`, `vars`, `unit`, `flow3`,
  `flow4`, `round6`, `check8`, `perf`. Round 8 sources for roll-back: `scratchpad/build/r9/pre/`.
- **Not done:** native text in list and queue rows (needs layering); PREVIOUS optimistic; the play/pause flip without
  waiting for the poll (above); a first visit after a reload (behind `prefetch` / `prebuild`).

**Round 10, 2026-12-14 night (Apple TV screen: a session left behind, playing or paused, the button row).** Layout
number unchanged (9): the Apple TV screen has no focus stops, and gui_xml is byte for byte what it was
(`r10/gui-before.xml` = `r10/gui-after.xml`, 173 067 B), so **no Reload is needed**; the screen's content is sent as a
new layout once, by itself. Checked locally only (faked states, dry runs).

- **A session left behind is not "now"** (`atvNow()` in `screens.js`, `ATV_STALE_MS` in `config.js` = **20 minutes**).
  Seen 20:14Z: the screen showed "BBC Weekend News · Channels" with its art and an empty bar; HA's
  `media_player.living_room_appletv` was `paused`, Channels, `media_position_updated_at` 00:43:19Z. Channels keeps a
  paused session for days. Rule: when the TV is **not playing** and the Apple TV has reported no change to its item for
  more than 20 minutes, the item's title, second line, artwork and position are dropped. The time is the bridge's
  `playing.at` (its last pyatv push; pyatv pushes only on a change) or, without the bridge, HA's
  `media_position_updated_at`, else the entity's `last_updated`. The bridge's time starts again when the bridge
  reconnects, so when HA holds the same title, also not playing, the **older** of the two counts. A time that is not
  known never makes an item stale. A programme paused under 20 minutes ago shows as before; something playing is never
  stale, however old its last push (a long film).
- **What shows instead** (`idle` in `atvNow()`'s answer): the app's icon as the art and its name as the title, with
  "Nothing playing" under it; with no app, "Apple TV" and the TV placeholder. On the Apple TV screen the progress bar,
  its times and the two skip buttons are not drawn then (a new layout, once, when the state turns; CH± still skip).
  Home's hero says "Nothing playing" instead of "Paused"; Home's TV row and Now playing's TV mode the same (they all
  read `atvNow()`). Not done on purpose: an app that simply reports nothing (iPlayer in its menus, `playing: null`)
  shows its name without "Nothing playing", as before, because whether it plays cannot be told from that alone.
- **Playing or paused is asked of every source** (found the same evening: BBC iPlayer was playing and Home's TV row
  said "BBC iPlayer · paused"). With the bridge connected, `playing` came only from the bridge's item, and iPlayer gives
  it none (`playing: null`) while HA's Apple TV said `playing` and the Sonos played its sound over AirPlay. Now the TV
  is playing when (a) the bridge's item is playing, or (b) HA's Apple TV state is `playing`, or (c) the TV is on, the
  Sonos (`media_player.living_room`) is `playing` from AirPlay, and the Apple TV has **not** reported a pause in the
  last 20 minutes (the Sonos alone is the weakest sign: it can keep a session). So "playing" by HA or AirPlay is never
  turned into "paused" by an old item of the bridge's, and a pause just made is not undone by a Sonos that lags.
  An item that is not the one playing (HA names another title or none, or only the Sonos says "playing") is a leftover
  of another app: not shown; the Sonos's AirPlay title or the app's name stands in. `atvNow()` also answers `paused`
  (the Apple TV itself reported a pause under 20 minutes ago); Now playing's TV mode takes its glyph from
  `atvNow().playing`, or the Sonos's own state unless `paused` (`nowplaying.js`), so it agrees with Home.
- **The button row** is iPlayer, Netflix, Apps, Control (was Menu, Home, Apps, Control). Menu and Home are the BACK
  and MENU keys, unchanged. Four-up, 103 × 72, 12 apart, at the same place. iPlayer and Netflix are picture buttons
  with the App Store icon (24 px, as the Apps screen trims and rounds it) and a 15 px label (`appPill`; the name alone
  until the icon is known); they send `zza.app.iplayer` / `zza.app.netflix` (`APPLE_TV.quickApps`), which run
  `atv.app:uk.co.bbc.iplayer` / `atv.app:com.netflix.Netflix`, exactly what the Apps screen runs for them, and the
  foot says "Opening BBC iPlayer". One start per app per 1.5 s; a held press does nothing. Pictures: 103 × 72 decodes to
  29 664 B (the 32 768 B slots), 2–3 kB each. The screen has 10 pictures with something playing, as before this round
  (over STYLE 9.2's budget of 8, under its limit of 12), and 8 with nothing playing.
- **Foot:** "Arrows, OK and Back: Apple TV. Menu: its Home" (ASCII; MENU held is still Control Centre, also the
  Control button).
- Home's TV row, when it stands alone: "Playing" / "Paused" / "Nothing playing" with a capital.
- **Checks** in `scratchpad/build/r10/`: `unit10.mjs` (the two rules on 21 faked states, the screen's geometry in three
  states, one new layout when the state turns, Now playing's TV mode, dry routing of the new ids), `gui.mjs` (gui_xml
  before = after), `prev10.mjs` + `sheet10.mjs` (`previews/atv-before-after.png`), `flow9-music.mjs` (round 9's flow
  with the living room faked onto its own queue: with the TV on, `r9/flow9.mjs` tests "TV sound" and three of its music
  checks fail, two of them on the round 9 sources too), plus `static`, `overlap`, `touch`, `nav`, `vars`, `unit`,
  `flow3`, `flow4`, `round6`, `check8`, `perf`, `slots` (`out-*.txt`). Round 9 sources: `scratchpad/build/r10/pre/`.
- **Not done:** the other face of play/pause is not sent ahead while Now playing shows the TV (`aheadPics` is for
  music), so the first flip there fetches one 1 kB picture. The bridge (ha-dash, not ours to change) still gives no
  item for iPlayer, so its title comes from the Sonos's AirPlay data or is the app's name.

**Round 11, 2026-12-14 late (warm-up after a reload: option word `warmup`, off by default).** Layout number
unchanged (9): gui_xml is byte for byte what it was (`r11/gui-before.xml` = `r11/gui-after.xml`, 173 067 B), so **no
Reload is needed** for the build itself; the word is read on every poll, so writing it needs no restart either. Without
the word nothing changes except two new log lines after a sleep (below). **Checked locally only** (dry runs and a
timing simulation); nothing of it has run on the device.

- **Why.** After a reload the remote has none of our layouts and, as far as we know, none of our pictures: every first
  visit builds its screen at the first answer (0.75 s) and then fetches 3 to 8 pictures (1.1 to 1.4 s in all, simulated;
  1.3 to 2.5 s by STYLE 9.1's fit). Round 9's `prebuild` and `prefetch` were the first try: unproven, three pictures an
  answer, no count of the slots.
- **What `warmup` does** (`warmStep` in `ui.js`; the rules are in the comment above it). A run starts when gui_xml is
  fetched (Reload, boot, or the reconnect after our own restart: `uiReset`, the same thing that empties round 9's
  "built once" state), or when the word is first seen. Then, only while the remote is left alone:
  1. **Layouts**, one area an answer: Speakers first (see the unknown below), then Now playing, Apple TV, Lights,
     Library, Queue, List, Item, Apps. Never the camera screens (they are rebuilt on every visit and their layout waits
     for snapshots). Home is built by the remote's own first poll. Marked as built exactly like a visited screen, so a
     later visit sends no layout (round 9's `enter()`); a layout whose answer never reached the remote is taken back
     (`uiLost`, `S.off`).
  2. **Pictures**, one at a time, in the order the screens are used: Home, Now playing (plus the other face of
     play/pause and the next track's cover), Apple TV, Lights, Library, Speakers, Queue, then List and Item as last
     used (`S.listKind`, `S.item`: kept over a reload). Each is a `<element key="kn0" type="image">` preload (§8g
     "In-place updates"), the mechanism in daily use since round 9. The next one is offered only when the last has
     arrived (or the remote never asked for it within 1.5 s: it has it), no other fetch is under way, and 0.8 s have
     passed. Never a camera picture (`cam:` sources), each picture once a run, at most 60 offers a run.
- **Pauses.** No step within **5 s** of a key, touch, screen change or any UDP action (`S.lastUser`; `zzpoke` does not
  count), nor while a picture for the open screen is on its way, a camera still is due or the doorbell is up. A picture
  already on its way cannot be taken back; nothing new is offered. Within those 5 s round 9's `ahead()` works as
  before (next-key pictures, neighbours kept current), except while a warm-up picture is still in flight. The remote
  is asked back at once (the poke) only for 120 s after the last key, so the run cannot keep it awake longer than
  round 9 does; after that a step still goes out with each idle poll (every 31 s, e.g. on the dock).
- **Slot classes** (§8e). `S.has` is the server's guess at the remote's picture cache since its last gui_xml fetch:
  every card it fetched, by class; when a class holds more than it has slots, the one fetched longest ago is taken as
  dropped (a guess: the firmware drops "unused" pictures when it needs room, which one is not known). Nothing is
  warmed into a class that holds `WARM_CAP` or more: **30 of the forty 139 000 B slots (75 %)**, 8 of the sixteen
  300 000 B and 8 of the sixteen 720 000 B (50 %: heroes, covers and camera stills come and go there), 120 / 60 of the
  two small classes, none of the 1.2 MB class. A layout whose missing pictures would pass a limit is left for its first
  visit. So List and Item get what room remains: in the simulation the List fits and five of the Item's six pictures
  do not.
- **Never a refetch loop.** A picture is offered once a run. If the remote asks again for a picture it had (outside
  the sleep check), that class is taken as full and closed for the run (`warmup: the remote asked again for a picture
  it had …`). Round 9's `REFETCH LOOP` line ends the run (`warmup stopped: …`).
- **The one unknown about layouts, and how the run finds out.** Whether the firmware fetches a layout's pictures when
  it *builds* the layout or only when it first *draws* it is not known (the image element resolves its source on every
  draw, §8g; the stock brain sends `screenContent id="active"` in every poll whatever screen is open, so a layout for
  a screen that is not open is routine for the firmware, but its is empty). So the first layout sent is the Speakers
  screen's (four small pictures, ~16 kB) and the server watches: if the remote fetches them by itself, the log says
  `warmup: the remote fetched N pictures by itself when it was sent a layout` and from there each screen's pictures go
  first, one at a time, and its layout after them (a layout with pictures still missing is left for its first visit).
  Otherwise all layouts go first (`warmup: N layouts sent in Y s; the remote fetched none of their pictures by
  itself`). Both ways are in the simulation (`sim11.mjs` and `sim11.mjs eager`).
- **Sleep.** Hypothesis: sleep is STM32 STOP mode (§8f), RAM is kept, so layouts and pictures survive sleep and only a
  reload or reboot (a gui_xml fetch) clears them. Not relied on: a poll after more than 50 s without one (idle polls
  come every 31 s) is taken as a wake-up and logged (`remote back after N s without a poll … it had M pictures`), and
  15 s later `sleep check: N s without a poll, then the remote asked again for K of the M pictures it had: no refetch,
  its picture cache survived` or `… its picture cache did NOT survive`. These two lines are written with or without
  the word. With `warmup` one small picture the remote had and is not showing is offered as a test after 5 s of quiet
  (cached: no request follows), so the answer does not depend on what the open screen shows; and if pictures were
  lost, the guess is emptied and the pictures (not the layouts) are warmed again (`warmup started (pictures lost in
  sleep)`). A remote that only went out of Wi-Fi reach reads the same as a sleep.
- **With the other words.** `warmup` takes the place of `prefetch` and `prebuild`: while it is set they are not read
  (the run does both jobs, paced and counted). `nowarmlayout` beside it: pictures only (the way back if a warmed
  screen ever opens empty; then also `reenter` until the next Reload). `noahead`, `nonear`, `reenter` work as before.
  After the run the built screens are kept current by round 9's `ahead()` (the NEAR map, three pictures an answer,
  2 minutes after a key); a screen two presses away gets what changed when it is opened.
- **Log lines** (`data/brain/remote.log`, all start `ui warmup` except the sleep check): `warmup started (reload|boot
  or reconnect|option turned on|pictures lost in sleep): the remote has N pictures (…)` · `warmup layout z…_live (N
  B)` · `warmup picture <screen> neeo/c/… (139000 B class, 12/40 held)` · `warmup paused (key, touch or screen change)
  at N layouts, M pictures` · `warmup resumed after N s` · `warmup: layout … left for its first visit (…)` · the
  summary **`warmup: N layouts, M pictures, X kB in Y s (…; slots held now: 30/40 of 139000, 6/16 of 300000, 2/16 of
  720000)`**. While the run is on, guidata lines carry `+content` although the remote sits still (the layouts).
- **Simulated** (`r11/sim11.mjs`: round 9's virtual remote plus the slot classes with a least-recently-used guess, the
  poke's polls at +1 / +3 / +8 s, sleep 45 s after the last key as seen in the log; real cards, a faked queue, dry).
  **Not measured.** First visit of each screen after a reload, time until fully drawn:

| Screen | before (`warmup` off) | 20 s after the reload (layouts there, pictures begun) | once the run has finished | complete on the remote, s after the reload |
|---|---|---|---|---|
| Home | 1.34 s (8 pictures) | 1.34 s | 1.34 s (the remote's own first paint; not changed) | 1.3 |
| Now playing | 1.30 s (6) | 0.12 s (2 left) | **0 s** (drawn in the slide) | 21 |
| Apple TV | 1.11 s (3) | 0.21 s | **0 s** | 24 |
| Lights | 1.33 s (7) | 0.34 s | **0 s** | 31 |
| Library | 1.42 s (8) | 0.44 s | **0 s** | 39 |
| Speakers | 1.23 s (4) | 0.24 s | **0 s** | 41 |
| Queue | 1.40 s (7) | 0.40 s | **0 s** | 48 |
| List (last category) | 1.16 s (3) | 0.25 s | **0 s** | 51 |
| Item (last album) | 1.35 s (6) | 0.37 s | 0.27 s (5 pictures left out by the 139 000 B limit) | not |

  The run: started 5.8 s after the reload, 9 layouts by 14.8 s, **37 pictures, 449 kB, finished at 53 s** with the
  remote kept awake. Left alone it falls asleep at about 45 s with 9 layouts and 29 pictures done (Queue and List
  open); the rest follows when it is next awake and idle (23 s after the pick-up in the simulation). Fullest: 139 000 B
  class **30/40 (75 %)**, 300 000 B 6/16, 720 000 B 2/16; nothing dropped by the remote, no picture fetched twice, no
  `REFETCH LOOP`; one layout or one picture an answer, never more than one picture on its way once the run is going;
  largest answer 7.2 kB. A key during the run (pressed while a warm-up picture was on its way): VOL+ first answer and
  value 0.77 s with and without; NEXT on Home 0.57 s both; opening Lights 1.33 s without, 0.33 s with; no step within
  5 s of the key. The simulation has no model of two transfers sharing the radio: a warm-up picture already on its way
  when a key comes still has to finish (most are 3 to 20 kB, ~0.1 s; a sharp cover up to ~190 kB, ~0.6 s). If the
  remote fetches a layout's pictures at once (`eager`): the Speakers test brings four pictures three at a time, then
  one at a time, 7 layouts and 33 pictures in 47 s, the same limits held. Cache lost in sleep: the log says so and 40
  pictures are warmed again in 42 s. A remote already holding 40 pictures of the 139 000 B class: none added.
- **Risks.** (1) A layout for a screen the remote is not on is unproven on the device (as `prebuild` was); if a warmed
  screen opens empty or wrong: remove `warmup`, add `reenter`, Reload. (2) The slot count is the server's guess; the
  refetch guard is the backstop. (3) If the poke does keep the remote awake after all, a run adds at most 2 minutes
  after the last key. (4) A run after our own restart starts from an empty guess although the remote may be full: the
  limits then count only what it fetches from there on (it fetches nothing it already has).
- **Checks** in `scratchpad/build/r11/` (all against a copy of the sources with its own data folder, `r11/app`, so the
  live server's files are not touched): `sim11.mjs`, `sim11.mjs eager` (`out-sim11.txt`, `out-sim11-eager.txt`),
  `unit11.mjs` (the words, the XML rules on the run's own answers, a lost answer, the guards, nothing without the
  word), `checks/` = rounds 8 to 10's `static`, `vars`, `touch`, `overlap`, `nav`, `unit`, `flow3`, `flow4`, `round6`,
  `check8`, `perf`, `slots`, `flow9-music`, `unit10`, `gui` (`out/out-*.txt`). Round 10 sources: `r11/pre/`.

**TV art-mode flicker fix, 2026-12-15.** The TV state comes from the AV socket's watts (on at 95 W or more, art 25-95 W). Dark scenes pulled the stack below 95 W for 5-25 s (seen as low as 73 W), so the remote briefly showed "Frame showing art" while watching. `tvDisplay()` in src/controller.js now holds 'on' through a dip that stays at or above `TV.dipFloor` (60 W; dips seen to 66.5 W, art at or below 48 W) for up to `TV.dipHoldMs` (60 s); below 60 W (art is about 30-48 W, off under 25 W) it changes at once, so switching off or to art is still immediate. Rollback: build/r13/pre/controller.js in the scratchpad.

**Round 15, 2026-12-15 night (native text and icons in our own faces: option word `native`; checked locally only).**
The remote runs the patched firmware since 20:28 (`REMOTE-ASSETS.md` §10, field result), so Geist 15 / 18 / 22,
Bricolage 28 and our Lucide icons exist on it as fonts. With the word `native` in `data/brain/ui-options` every card
that held only words, icons and flat shapes is drawn by the firmware, and a picture is only ever artwork (a cover, a
library collage, an app logo, programme art, a camera still), cut down to the artwork itself. Rules for the
components: `docs/STYLE.md` 3.3a and 6.3. **Nothing of this has been seen on the device**: the fonts have never been
declared on it (only the redrawn `#e06d` cog has been seen).
- **Switching it on.** Add the word `native` to `data/brain/ui-options`, restart the server, then Settings > Reload on
  the remote. The word changes gui_xml (five `<font-style>` declarations: `geist15 geist18 geist22 brico28 ico28`,
  and the headers use them), so `GUI_LAYOUT` is 10 with it and 9 without (read once, when the server starts): Home's
  foot asks for the Reload. Without the Reload the remote has no such fonts: text falls back to `normal` (too wide for
  its places) and the glyphs are not drawn; harmless, ugly.
- **Without the word nothing changes**: gui_xml is byte for byte the same (173 067 B) and every screen's content is
  the same string as before this round, with no words and with today's `warmup icons shapes jpeg rgb3`
  (`r15/checks/identity.mjs`, which runs the old and the new sources side by side).
- **What moved, screen by screen.**
  - **Home**: the hero card (336 x 164, a 300 000 B slot) is now the cover alone (104 x 104: 32 448 B decoded at 3
    bytes a pixel, the 500-slot class) with the room, PLAYING, the title on two lines and the artist as native text;
    the TV row is two glyph buttons (`tv`, `power`) and two native lines; the four tiles are glyph buttons (glyph over
    name) with an on-bar and a state line under each; the scene buttons use Geist 18. Pictures: the cover and the
    round play button.
  - **Now playing**: title in Bricolage 28 and artist - album in Geist 15 (they were stock `normal` / `small`), times
    in Geist 15, Queue / Library / Speakers as glyph-over-word buttons. Cover and the three round buttons are pictures.
  - **Apple TV**: the title card (a picture of two lines of text) is two native lines; Apps and Control are
    glyph-over-word buttons. Art, the round buttons and the two app buttons (logo and name) are pictures.
  - **Apps**: the logo alone is the picture (88 x 88, the 500-slot class; the tile was a 139 000 B slot), the name is
    native, the open app has an on-bar.
  - **Library**: the collage alone is the picture (92 x 92), name and count native; Queue and Speakers are glyph
    buttons.
  - **List**: the cover alone is the picture (72 x 72; a row was 448 x 76 in the 40-slot class), name and kind native.
  - **Item**: the cover alone (104 x 104), the title on two lines in Bricolage 28 and two Geist 15 lines; the track
    rows (five pictures of words) are a `play` glyph button, number, name, second line and length: no picture.
  - **Queue**: Shuffle / Repeat / Clear are glyph-over-word buttons; a row is its cover (72 x 72) with native name,
    artist and length; the playing row has an amber bar beside its cover and "Now playing".
  - **Lights, Speakers**: the card is a glyph button (bulb or speaker over the name) with fixed colours and an on-bar
    under it (a tall Speakers row: the state word); values in Geist 22. The - / + round buttons are pictures.
  - **Cameras**: the thumbnails are the still alone (136 x 80, the 500-slot class) with the name as native text.
    **Camera, Doorbell**: lines and buttons in our faces; the amber banner is one native button (`bellring` over the
    headline), "Rang ..." moved to the foot. The stills keep their name band (drawn in the picture, as before).
  - **Headers and feet**: title Geist 22, clock Bricolage 28, date and values Geist 15, foot Geist 15.
- **Set in place.** Every native word and bar is a template variable, and no colour or glyph depends on a state that
  changes often: play / pause, a new track, a light switched or dimmed, the queue moving on, the app that is open
  and a page turn of the item's tracks send variables only: no layout, no picture (`r15/checks/native.mjs` D). What
  still builds an area again: the TV switching on or off (its two glyphs turn amber), Shuffle / Repeat toggled, a
  light or speaker becoming unavailable.
- **Decisions.**
  - **Round buttons stay pictures.** A button draws one glyph. The fonts on the remote hold a solid disc (`disc`) and
    bare signs (`ico40`, `ico28`) but no disc with the sign cut out, the firmware cannot be changed again tonight,
    and `edgeRadius` = half the size is a barrel. So there is no single-element circle with a sign; the round 13
    picture stays (it also swaps play / pause in place, which a glyph cannot). `ico40` and `disc` are therefore not
    declared (each font loaded keeps a slot for good).
  - **No text on a button.** The hero, the TV row and the rows have no surface behind their words; the touch target
    is the artwork or glyph button at the row's left, the focus stop and OK cover the whole row as before.
  - **Two sub-words, both off, both unproven layering** (only read with `native`): `overtext` puts a native
    `surface` button under the words of the hero, the TV row and the List / Item / Queue rows (the cards as they
    were, the whole row touchable); `overdisc` draws every round button as the disc glyph with a sign glyph button on
    top, same place and size (then `ico40` and `disc` are declared too, no picture is left on Lights and Speakers,
    and play / pause rebuilds its area). The overlap check allows exactly these pairs and only with the words.
  - **A state block stays a picture** (empty, offline, loading), and so do the Apple TV screen's two app buttons and
    Home's doorbell hero.
- **Server side.** `src/fwfont.js`: `FW_METRICS` (glyph widths of the four faces, from
  `data/firmware/poc/fonts/*.font`), `fwTextWidth` (the firmware's measure), `fwCut`, `fwWrap`,
  `fwFontStyles(names)`. `src/ui.js`: `withNative`, `nativeFonts`, `hf` (stock face -> ours), `nt` (text), `gb`
  (glyph button), `under`, `discBtn`, `vmark`, `heroNative`, `rowText`, and a `native` branch in every screen.
  `src/brain.js` declares `nativeFonts()`. `aheadPics` sends the next track's hero cover ahead instead of the hero
  card and tile.
- **Numbers** (pictures, kB sent, estimated first paint = 0.7 s + 0.15 s a picture + 1 ms a kB; pictures by slot
  class; live state of 15 Dec 20:52, `r15/table15.mjs`; `nativeover` = `native overtext overdisc`):

| Screen | on: pictures, kB, est. s | by slot class | native: pictures, kB, est. s | by slot class | nativeover: pictures, kB, est. s | by slot class |
|---|---|---|---|---|---|---|
| home | 7, 49.8, 1.80 | 1x64k 5x139k 1x300k | 2, 4.5, 1.00 | 1x32k 1x64k | 1, 2.1, 0.85 | 1x32k |
| np | 4, 13.8, 1.31 | 2x32k 1x64k 1x300k | 4, 13.8, 1.31 | 2x32k 1x64k 1x300k | 1, 7.4, 0.86 | 1x300k |
| atv | 8, 23.5, 1.92 | 5x32k 1x64k 2x300k | 7, 19.8, 1.77 | 5x32k 1x64k 1x300k | 3, 10.7, 1.16 | 2x32k 1x300k |
| apps | 8, 52.8, 1.95 | 8x139k | 8, 34.5, 1.93 | 8x32k | 8, 34.5, 1.93 | 8x32k |
| lib | 6, 85, 1.68 | 6x139k | 6, 18.2, 1.62 | 5x32k 1x64k | 6, 18.2, 1.62 | 5x32k 1x64k |
| list | 3, 41.8, 1.19 | 3x139k | 3, 6.9, 1.16 | 3x32k | 3, 6.9, 1.16 | 3x32k |
| item | 6, 84.5, 1.68 | 5x139k 1x300k | 1, 4.7, 0.85 | 1x32k | 1, 4.7, 0.85 | 1x32k |
| queue | 1, 7.8, 0.86 | 1x139k | 1, 7.8, 0.86 | 1x139k | 1, 7.8, 0.86 | 1x139k |
| rooms | 2, 3.1, 1.00 | 2x32k | 2, 3.1, 1.00 | 2x32k | 0, 0, 0.70 | - |
| lights | 2, 3.1, 1.00 | 2x32k | 2, 3.1, 1.00 | 2x32k | 0, 0, 0.70 | - |
| cams | 6, 28.7, 1.63 | 5x64k 1x720k | 6, 24.8, 1.62 | 5x32k 1x720k | 6, 24.8, 1.62 | 5x32k 1x720k |
| cam | 1, 14.3, 0.86 | 1x720k | 1, 14.3, 0.86 | 1x720k | 1, 14.3, 0.86 | 1x720k |
| door | 2, 22.9, 1.02 | 1x300k 1x720k | 1, 14.3, 0.86 | 1x720k | 1, 14.3, 0.86 | 1x720k |
| cam-2 | 1, 18.2, 0.87 | 1x720k | 1, 18.2, 0.87 | 1x720k | 1, 18.2, 0.87 | 1x720k |
| door-off | 2, 22.9, 1.02 | 1x300k 1x720k | 1, 14.3, 0.86 | 1x720k | 1, 14.3, 0.86 | 1x720k |
| all | 59, 472.2 |  | 46, 202.3 |  | 34, 178.2 |  |

  With a fake state (music playing, a seven-row queue; `table15.mjs fake`): Queue 7 pictures / 60.9 kB / 1.81 s
  (7 x 139 000) becomes 5 / 11.0 kB / 1.46 s (5 x 32 768); Home 7 / 52.1 kB / 1.80 s becomes 2 / 5.8 kB / 1.01 s.
  With `native` no screen but Now playing and Apple TV (art) and the camera stills uses a slot above the 160-slot
  class. gui_xml: 173 527 B (173 633 B with the two sub-words). Largest live area: Queue 6.1 kB (7.3 kB with the
  sub-words), under the 12 kB rule.
- **Checks** (`/tmp/claude-1000/s/195376567033/scratchpad/build/r15/run-checks.sh off|on|native|nativeover`, dry
  run, a copy of the sources in `r15/app`; all pass in all four modes): static, overlap, touch, slots, vars, nav,
  unit, flow4, perf, gui, check12 (live and fake states), formats; `identity.mjs` for off / on; `native.mjs` for
  the native modes (fonts declared = fonts used; every glyph in its font; all native text ASCII and inside its box by
  the firmware's measure; pictures are artwork, round buttons or the kept state blocks only; the in-place cases
  above). `checks/fwfont.mjs` draws the new faces from the font files for the previews:
  `build/previews/native-off-vs-on.png` and `native-off-vs-on-fake.png` (today / native / native + sub-words).
- **To look at on the remote, never seen there**: (1) the five fonts load at all when declared (and what a sixth and
  seventh do, for `overdisc`); they are hard links in the ROMFS; (2) where the firmware puts our faces vertically in
  a textView and in a button (the server assumes the stock placement; a line may sit a few pixels high or low);
  (3) a glyph from `ico28` over a `text` label in one button (the brain only does this with `symbol`); (4) spacing:
  the server measures with the font files' widths, a line that is cut too early or runs into its neighbour means the
  measure is off; (5) that the many textViews really update in place without a flash; (6) only with the sub-words:
  a textView on top of a button (`overtext`), a button on top of a button and the 104 px `disc` glyph (`overdisc`).
- **Rollback.** Take the word `native` out of `data/brain/ui-options`, restart the server, Settings > Reload: the
  remote gets exactly what it had before (byte-identical, see above). The code of before the round is in
  `/tmp/claude-1000/s/195376567033/scratchpad/build/r15/pre/` (a scratch folder: it does not survive a reboot);
  restore only `src/ui.js`, `src/brain.js` and `src/fwfont.js` from it: `controller.js` and `config.js` were changed
  by other work the same evening (the TV art-mode hold-off) and the copies in `pre/` are older than that.

**Round 15b, 2026-12-15 late (native on the remote: device results, polish pass, keys).** `native` went live on the
patched firmware (v1 fonts) with `overtext`; two photos (IMG_2582, IMG_2584) and `data/brain/guilogger.log` came
back. What they showed, what the firmware really does (read from `data/firmware/stock/neeo_release.bin` with
`tools/fw/thumbdis.py`, nothing written), and what changed.

- **Proven on the device:** the five fonts load and draw; a glyph from `ico28` over a label in one button; text on
  top of a native surface button (hero, TV row), so `overtext` is right for text; widths as the server measures
  them, except the word gap (below).
- **An element lower than its font is not drawn at all.** DrawLabel (0x081178dc) and the icon draw compare the
  element's height with the font's row count and return after logging "... is not high enough". Rows: geist15 17,
  geist18 20, geist22 24, brico28 30, ico28 29, ico40 41, stock normal / normallight 25, small 18, large 34, symbol
  59, smallsymbol 31; **v1 `disc` 105**, which is why `overdisc`'s disc never drew in a 104 px (or 72 / 80 px)
  button: not a missing glyph.
- **"Minimal height: 25" and "Requested char not available [E1xx] / [E201]" in the log were the fallback face.**
  They were logged once each, before Settings > Reload: the remote still had a gui_xml that did not declare our
  fonts, so labels fell back to `normal` (25 rows) and glyph codes were looked up in a font without them. The photos
  taken afterwards show the same 20 and 22 px labels in Geist. The real minimum is the font's own rows; nothing
  needs 25. (Not excluded: that header elements fall back on the very first load after a start; the header boxes are
  70 high, so either face is drawn.)
- **How a button with glyph and label is laid out** (0x08125934 / 0x08125f84): glyph cell (font rows), then
  `verticalPadding` (attribute, default 15; `horizontalPadding` default 5), then the label line, the block centred
  in the button. Label box = button height - padding - glyph rows; under the label font's rows the label is not
  drawn. Measured on the photo in an 80 px tile: glyph cell top 8, label top 52, as computed. `gb()` now writes
  `verticalPadding` (4; 6 on tiles, scene buttons and rows). An icon-only button centres its glyph; a textView
  centres its text. `checks/check12.mjs` draws this way and `checks/native.mjs` fails anything under the rows.
- **Word gap.** On the photos a space in Geist 15 / 18 is 3 to 4 px; the font tables add up to 5. The preview
  renderer now draws a space as 2 x spacing + the space's kerning entry; the server's measure (`fwTextWidth`) is
  kept wider on purpose (it cuts early, never late).
- **Not reproduced from the code:** the "black background" of a focused tile (the focus is four 3 px bars around the
  stop, no fill; probably photo contrast) and the power button "too low" on Home's TV row (same y and height as the
  row in the XML; the scene row in the same photo shows the same slope, about 20 px across the width: the photo's
  tilt). Neither was changed.
- **Polish pass, per screen** (all behind `native`; cards only with `overtext`):
  - Headers: date and header values in `geist18` ink1 (was geist15 ink2). Text buttons `geist22`, pills and
    glyph-over-label buttons `geist18`. Nothing under `geist15`.
  - Home ("Mix 1", the owner's choice of 15 Dec out of four alternatives; `build/previews/home-mix.png`): hero card
    336 x 132 with a 100 px cover inside and the 104 px round play / pause beside it; eyebrow + PLAYING (amber) /
    PAUSED once; title Bricolage 28 on one line when it fits (then artist and album under it), else Geist 22 on two
    (then one line). Then five rows of 72 px, 8 px apart (`homeRow()`): TV (368 wide, with a separate 72 px power
    button), Music, Library, Lights, Cameras. A row = card, glyph, name (Geist 22), state right-aligned (Geist 15,
    amber while on: two texts in one place, so on / off is set in place), chevron, and an amber bar at the left
    edge while on. TV row: "TV" + "Off - Frame showing art", or "Apple TV remote" + "On" with amber glyphs (the
    row is built again when the TV switches: rare, nothing fetched). Then the four scene buttons, 72 high, glyph
    over name (Geist 18), the active one marked; content ends at y 738, the foot under it ("Menu: lights" / "Back
    and Menu: Apple TV"). The doorbell hero still fills the hero's place (448 x 132, the one picture kept). Focus
    stops and their order are as before (hero with play / pause as one stop, TV, power, Music, Library, Lights,
    Cameras, four scenes), so the D-pad runs down one column and BACK from each screen lands on its row. Without
    `native` Home is the 2 x 2 tile layout, byte-identical.
  - Now playing, Apple TV: pills in Geist 18; the Apple TV screen's app pills use the logo glyph with `applogos`.
  - Apps: order from `config.js` `favouriteApps` (Netflix, YouTube / BBC iPlayer, ITVX / Channel 4, Channel 5 /
    Disney+, Prime Video), `lastApps: ['Plex']` sorts last (this order applies without `native` too). Tile = card
    with logo, name and on-bar inside.
  - Library: card a cell with collage, name and count inside. Album: head card with the cover on it and 16 px
    between cover and title; row number inside the row card. Queue: row card, the playing bar inside it. List: as
    before with Geist 18 / 15.
  - Speakers, Lights: the card is the whole row high with the state word / on-bar inside.
  - Cameras, Camera, Doorbell, Settings: faces only (Geist 18 buttons, Geist 15 names and feet).
- **New words.** `applogos` (needs the v2 firmware: `logo28`, `logo58`, codes `#e300`-`#e307`, `fwLogo()`): app
  tiles and the two Apple TV pills as glyph buttons in brand colour; Apps page 1 then offers no picture
  (`native.mjs` checks it: 0 pictures, 8 glyph tiles). `overdisc` is read only together with **`fwv2`** (v2: `disc`
  72 rows, `disc104` 104 rows, via `fwDiscFont`). On v1 neither font exists: leave both words off until v2 is
  installed. `GUI_LAYOUT` with `native` is 11 (+1 `applogos`, +2 `overdisc fwv2`), so the remote asks for Reload
  once after each change of these words.
- **Keys (with `native`; without it exactly as 8g).** The TR2's keys are HOME, BACK, MENU, POWER, MUTE, VOL+/-,
  CH+/-, arrows and OK: there are no transport keys. Two gaps were filled: MENU on the music screens opens the
  Queue (Now playing while it shows music, Library, List, Album, Speakers) and on the Queue the Speakers; CH+ / CH-
  on Library and Speakers (no pages there) are next / previous track as on Home and Now playing. Everything else is
  as decided before (BACK / MENU on Home with the TV on = Apple TV; BACK on the camera screens is a native
  ChangeScreen; BACK never waits; MENU rests on Lights, Cameras, Camera, Doorbell and Apps). The full table, screen
  by screen, is STYLE.md 10.1; `checks/keys.mjs` checks it on all 78 screen variants (every key present where it
  must be, the same on every focus variant, CH and MENU as the table says, every action id ours; dry). The foot
  names the key that matters most (STYLE 10.4).
- **Checks.** `run-checks.sh off|on|native|nativeover|v2` (`nativeover` = `native overtext`, `v2` = `native overtext
  applogos overdisc fwv2`): static, overlap, touch, slots, vars, nav, keys, unit, flow4, perf, gui, check12 (live
  and fake), formats, identity (off, on: gui_xml and every screen byte-identical to before round 15) and native
  (native modes): all pass in all five. Previews: `build/previews/native-off-vs-on.png`, `-fake.png`, and Home in
  seven states `build/previews/home-native-states.png`.
- **Numbers after the pass** (live state 21:48, same estimate as above; pictures / kB / s): all screens 59 / 509 kB
  without `native`, 46 / 246 kB with `native overtext`, 24 / 182 kB with the v2 words. Home 7 / 45 / 1.80 -> 2 / 9 /
  1.01 (v2: 1 / 7 / 0.9); Album 6 / 85 / 1.68 -> 1 / 5 / 0.85; Apps 8 / 54 / 1.95 -> 8 / 35 / 1.93 (smaller slots) and
  with `applogos` 0 / 0 / 0.70; Speakers and Lights 2 / 3 / 1.00, with `overdisc fwv2` 0 / 0 / 0.70; fake seven-row
  Queue 7 / 61 / 1.81 -> 5 / 11 / 1.5. The polish pass added no picture. gui_xml 176 495 B (176 764 B with the v2
  words; 173 067 B without `native`, unchanged). Largest live area: Home 7.4 kB, under the 12 kB rule.
- **Still not seen on the device:** a glyph or artwork button on a card button and a progress bar on a card button
  (tiles, rows, Library cells: if one fails to draw, take `overtext` out and the same content stands on the page);
  `verticalPadding` values other than the default; the in-place update of text standing on a card; everything of
  v2 (logo and disc fonts).
- **Words to use.** v1 firmware (now): `warmup icons shapes jpeg rgb3 native overtext`, restart, Settings > Reload.
  After v2 is installed: add `applogos` (and, to try the glyph round buttons, `overdisc fwv2`). Rollback: take
  `native` out, restart, Reload.

**Round 15c, 2026-12-16 (BACK "sometimes feels unresponsive").** What `data/brain/remote.log` shows:

- The server's way back (`zzback`, screens with several ways in: Now playing, Library, Queue, Speakers) is answered
  in the next poll. The remote polls about once a second and a key does not make it poll sooner, so the jump waits
  0 to 1 s, and the remote then needs about 0.6 s to change screen: 1.1 to 1.3 s from key to screen on a good day
  (15 Dec 20:29, 20:32, 21:05).
- 15 Dec 20:19:07 to 20:19:12, just after entering Now playing with its pictures still loading: BACK three times,
  the jump was served each time (564 B answers) and the remote never changed screen. Why the firmware did not act
  on those pushActions is not known (the ids were new each time). Each jump was served once and then forgotten.
- **Change, with `native` (gui_xml differs with the word anyway; without it BACK is as it was): local first.**
  Library, Queue, Speakers (key and header arrow) and Now playing's header arrow now run
  `TriggerAction('zzbl.<screen>');ChangeScreen(<usual parent>,-1)`: the remote goes back by itself at once, as
  Lights and the camera screens always did (Library -> Home's Library row, Queue and Speakers -> Now playing, Now
  playing -> Home's Music row), and the server is told with the same press. The server compares with the real way
  back (`S.stack`): the same place, nothing more; the same screen but another row (Now playing opened from the
  hero), one jump to that row's copy (direction 0, as an arrow key); another screen (Now playing opened from an
  album, Library from Now playing), one jump back to it, and the hop over the usual parent does not touch the
  stack (`S.backFix`). The rare case costs a glimpse of the usual parent first.
- **Now playing's BACK key stays with the server** (`zzbk.np`): while that screen shows the TV it is the Apple TV's
  back, and a key's action is fixed in gui_xml, so it cannot know. A clean way would be a second copy of the screen
  for the TV case (own id, the server moves the remote between them when the TV state changes); not done. Home's
  BACK key never changes screen (TV on: Apple TV back; off: nothing).
- **No jump is lost quietly** (always, with or without the word): a BACK jump is offered again, at most three times
  and 2.5 s apart, until the remote reports the screen it leads to; a second press keeps the first press's clock.
  The log (`[ui]` lines) says `back: jump to zhome-3 served 604 ms after the key`, `back: np -> home.3 on the
  remote 1270 ms after the key`, `back (local): lib -> home.4 on the remote 310 ms after the key`, and a line when
  a jump is dropped (the remote reported another screen meanwhile) or given up after 10 s. If a jump is acted on
  but its screen report is lost, the repeat makes that screen come up once more: accepted.
- Checks: `checks/keys.mjs` rule 7 (the BACK strings in gui_xml; local BACK the usual way, from the hero, from an
  album with the stack kept; the server jump served, served again unconfirmed, confirmed and timed; a dropped jump
  logged). Not seen on the device yet: the pushed jump to another row's copy with direction 0, and whether a jump
  offered again is acted on where the first was not.

**Round 15d, 2026-12-16 morning (photo IMG_2588, v3 firmware, words `native overtext applogos overdisc fwv2`).**

- **A text's box is filled; an element is not see-through on top of another.** Every textView on a card showed as a
  dark box, and of two textViews in one place (the amber and the grey state, one of them empty) the later one hid the
  earlier: the Lights row and the TV row had an empty dark box and no state. The brain's own textViews all carry a
  `backgroundColor`. Now: (1) with `overtext` every text that lies wholly on a native button with a background gets
  that button's colour as its `backgroundColor` (`onCards()` in `liveParts`, written in front of the other
  attributes so the text stays the last one for `template()`); (2) never two texts in one place: a row's state is
  one text in ink1 and "on" is the amber bar at its left; the hero says PLAYING in amber or nothing (paused is the
  play sign on the round button). Both are set in place. `checks/overlap.mjs` fails a text over a text and a text on
  a card without the card's colour. Texts on the page (foot, Now playing) have no background set: none showed a box.
- **The round button with `overdisc fwv2` had no disc** (a dim play sign alone). The sign was a second glyph button
  as large as the disc, without a background, on top of it: most likely it covered the disc as the texts covered
  their cards (the other reading, that the `disc104` glyph itself was not drawn, is not excluded; the log has no
  DrawIco error on v3). Now the sign is a small button inside the disc (56 px on the 104 px disc, 44 px on the
  72 px one) whose background is the disc's colour, and both buttons carry the onClick. If the disc glyph is the
  part that fails, the remote will show an amber square with the sign: that tells the two apart.
- **Row correction after a local BACK stays off.** The stack's row for the parent is the row that had the focus, not
  the row that was touched: Library opened by touching its row while the focus was on the hero gives Home k 0, and
  the "correction" pulled the focus from the Library row to the hero. A touch is not reported, so the row is never
  known for sure; the usual parent row (gui_xml) is the landing.
- **Option A (the owner): Now playing's BACK key is screen back, on the remote itself**, with `native` (as its header
  arrow, `zzbl.np`); the Apple TV's back stays on Home and the Apple TV screen. Its foot says "Menu: Apple TV home"
  while it shows the TV. No screen of ours waits for a poll on BACK any more.
- Checks: all five modes pass. `identity.mjs` compares against the pre-round `ui.js` / `brain.js` / `fwfont.js` with
  today's other modules (`atv.js`, `controller.js`, `config.js` were changed by other work on 16 Dec).

**Round 13, 2026-12-15 (transport icons).** The firmware's play / pause / previous / next / skip glyphs all carry a thin ring, which looked odd inside the amber disc. `roundBtn()` in src/ui.js now always draws these as pictures (the standard solid glyphs, as with the switches off), even with `icons` and `shapes` on. Power still uses the font glyph. This costs two small pictures (65 536 B class) per screen. Rollback: build/r13/pre/ui.js in the scratchpad.

**Firmware bug found (photos, 15 Dec):** a native `backgroundColor` with `edgeRadius` = half the button's size is not drawn as a circle but as a barrel (72 px ± steps) or a plain square (104 px play/pause). Smaller radii (14, 18) draw correctly. So every round button (transport, power, ± steps) now draws its disc inside its own picture (4-byte, transparent corners: one picture reused on every row) and has no native background. The `shapes` round buttons are switched off in code for the same reason. Cost: no pressed colour on round buttons (the focus frame still shows).

**Round 12, 2026-12-14 night (the firmware's own icons and shapes, JPEG, 3-byte 4ZL: four option words; ASCII always).**
Layout number unchanged (9): gui_xml is byte for byte the same with the words on or off (173 067 B), so **no Reload is
needed** to turn a word on or off; the next answer the remote gets builds the screen the new way. Based on
`docs/REMOTE-ASSETS.md` (font files, the gui_xml parser, the JPEG decoder) and on two things read from the firmware for
this round: the JPEG decoder is KeyJ's small baseline decoder (`uJPEG`) and it writes **3 bytes a pixel, blue first**
(its colour conversion @ `0x0812c018` stores B, G, R), so a decoded JPEG costs w x h x 3 in a slot, and 4ZL format 1
(header byte 13 = 1) is taken to be the same B, G, R. None of the four has been seen on the device yet.
- **The words** (in `data/brain/ui-options`, separated by spaces or new lines; read on every answer, no restart).
  To turn one off, delete the word; nothing else is needed, no Reload.
  - **`icons`**: the firmware's icon font instead of icon pictures, with the button attributes the brain's own screens
    use (`icoFont`, `icoChar`, `icoColor`, `activeIcoColor`; not the `icon` element, which the brain never uses). Now
    playing: previous `#e03b` and next `#e039` (ringed glyphs, no disc). Apple TV: skip back `#e03e`, forward `#e03a`,
    power `#e028` on its disc. Home: the TV row is a 76 px glyph button (`smallsymbol` `#e00d`) beside a 260 px text
    card, the power button is `#e028`; both amber while the TV is on. Queue: Shuffle `#e072` and Repeat `#e085` as
    icon buttons (amber on `lit` when on, and the foot says "Shuffle on - Repeat all"). Lights and Speakers: the card
    is a native button, the bulb `#e071` or speaker `#e005` over the name in `small`; the Speakers state word is a
    native line under the card. The buttons that were an icon and a word in a 72 px picture (Queue / Library /
    Speakers, Apps / Control, the two camera names) become native text buttons: a 58 px glyph over a label does not
    fit 72 px, and `smallsymbol` has no library or apps glyph. Home's tiles, the app icons and the hero cards stay
    pictures. Rules in `docs/STYLE.md` 6.1.
  - **`shapes`**: the amber play / pause circle (Home, Now playing, Apple TV) is a native button, background amber,
    `edgeRadius` = half its size, glyph `#e036` / `#e037` (or the large power `#e09a`) in amberInk; the - / + circles
    of Lights and Speakers are native buttons with "-" / "+" in `large`. This is the direct route (the parser has
    `backgroundColor` and `edgeRadius` on a button, and our round controls have had a native round background since
    round 5), so **nothing is drawn on top of anything and there is no shape + icon pair**. The other route, a
    `graphicElement type="Rectangle"` disc under a button without a background, is behind a fifth word, **`gfx`**
    (only with `shapes`), left **off**: three pairs then, each exactly co-located (Home 104x104 at 360,38; Now playing
    104x104 at 188,448; Apple TV 104x104 at 188,400).
  - **`jpeg`**: a card that is mostly a photograph (camera viewer, grid and thumbnails, the doorbell picture, a cover
    on Now playing, programme art; 60 % of the card or more, App Store icons not counted) is sent as a baseline JPEG:
    sharp, quality 76, 4:2:0, not progressive, the standard Huffman tables, one scan, a JFIF header, as the JPEGs in
    the firmware's ROM are (those also carry restart markers, which the decoder treats as optional; ours have none).
    Same pixel size. With it the camera's half-detail step is gone (a sharp JPEG is a quarter of the half-detail 4ZL).
  - **`rgb3`**: every other card with a picture in it (list rows, library tiles, app tiles, the hero cards) is 4ZL
    with 3 bytes a pixel. The 2-byte formats are not attempted.
  - Both formats are opaque, so `ib()` draws the page gradient at the card's height and the card's background into
    the picture (rounded corners look as before). Cards without a picture stay 4-byte 4ZL with transparency. The card
    spec carries `q` (`j` or `3`), so each format has its own URL; the Content-Type is unchanged (the remote goes by
    the first bytes). Slot accounting uses `specBytes()` (x 3 with `q`): a 448x336 still is 451 584 B decoded instead
    of 602 112 (same 720 000 class), a 141x104 thumbnail 43 992 instead of 58 656. `data/brain/remote.log` has one
    `card <hash> WxH jpeg|4zl3 N B instead of 4ZL M B: saved ...` line per picture made, and each fetch says `jpeg`,
    `4zl3` or `4zl`.
- **ASCII, always (no word).** Every native text value (textView, button text, placeholderText, the header
  variables, static titles) goes through `asc()`: "·" becomes "-", "…" becomes "...", curly quotes straight,
  accents folded, anything else outside 0x20 to 0x7E dropped. Text drawn into pictures is untouched.
- **Bytes at first paint**, nothing cached, the fixture of the checks (off = `warmup` only; on = the four words):

| Screen | pictures off | kB off | pictures on | kB on | saved | est. first paint off -> on | on: formats, glyphs |
|---|---|---|---|---|---|---|---|
| home | 8 | 48.1 | 6 | 42 | 13 % | 1.9 s -> 1.6 s | 0 jpeg, 1 4zl3, 5 4zl; 3 glyphs |
| np | 7 | 48.5 | 1 | 29.1 | 40 % | 1.8 s -> 0.9 s | 0 jpeg, 1 4zl3, 0 4zl; 3 glyphs |
| atv | 10 | 50.8 | 4 | 31.3 | 38 % | 2.3 s -> 1.3 s | 0 jpeg, 3 4zl3, 1 4zl; 4 glyphs |
| apps | 8 | 65.3 | 8 | 52.8 | 19 % | 2 s -> 2 s | 0 jpeg, 8 4zl3, 0 4zl; 0 glyphs |
| lib | 8 | 112 | 6 | 87.7 | 22 % | 2 s -> 1.7 s | 0 jpeg, 5 4zl3, 1 4zl; 0 glyphs |
| list | 3 | 51.5 | 3 | 41.8 | 19 % | 1.2 s -> 1.2 s | 0 jpeg, 3 4zl3, 0 4zl; 0 glyphs |
| item | 6 | 92.5 | 6 | 84.5 | 9 % | 1.7 s -> 1.7 s | 0 jpeg, 1 4zl3, 5 4zl; 0 glyphs |
| queue | 1 | 7.8 | 1 | 7.8 | 0 % | 0.9 s -> 0.9 s | 0 jpeg, 0 4zl3, 1 4zl; 2 glyphs |
| rooms | 4 | 16.4 | 0 | 0 | 100 % | 1.3 s -> 0.7 s | 0 jpeg, 0 4zl3, 0 4zl; 2 glyphs |
| lights | 7 | 22.8 | 0 | 0 | 100 % | 1.8 s -> 0.7 s | 0 jpeg, 0 4zl3, 0 4zl; 5 glyphs |
| cams | 6 | 214.7 | 6 | 28.2 | 87 % | 1.8 s -> 1.6 s | 6 jpeg, 0 4zl3, 0 4zl; 0 glyphs |
| cam | 3 | 133.2 | 1 | 14.1 | 89 % | 1.3 s -> 0.9 s | 1 jpeg, 0 4zl3, 0 4zl; 0 glyphs |
| door | 2 | 135.4 | 2 | 22.7 | 83 % | 1.1 s -> 1 s | 1 jpeg, 0 4zl3, 1 4zl; 0 glyphs |
| cam-2 | 3 | 171.3 | 1 | 17.5 | 90 % | 1.3 s -> 0.9 s | 1 jpeg, 0 4zl3, 0 4zl; 0 glyphs |
| door-off | 2 | 135.4 | 2 | 22.7 | 83 % | 1.1 s -> 1 s | 1 jpeg, 0 4zl3, 1 4zl; 0 glyphs |
| all | 78 | 1305.7 | 47 | 482.2 | 63 % | | |

  A camera refresh while the viewer is left alone: **54.7 kB** a picture off (half detail, 4ZL), **14.1 kB** on (full
  detail, JPEG), every 5 s; the Refresh key 127 kB + 55 kB off, 14 kB on. Now playing with a real cover: 11 kB (JPEG)
  instead of about 34 kB. Lights and Speakers need no picture at all.
- **What changes in behaviour.** (1) A glyph and its colours are fixed when an element is built, so play / pause
  (with `shapes`), a light or speaker going on or off and Shuffle / Repeat (with `icons`) send that area's layout
  again (2 to 6 kB, nothing to fetch) instead of swapping a picture. (2) An opaque card no longer shows the pressed
  colour through its corners. (3) The firmware's glyphs are thin outlines, lighter than the Lucide pictures.
- **Risks, none seen on the device.** (1) JPEG decoding time on the remote is unknown: a 448x336 picture may hold the
  interface for a moment at every camera refresh; if it stutters, remove `jpeg`. Our sizes are not all multiples of 16
  (141x104, 300x300); the ROM's JPEGs are. (2) The 3-byte order comes from the disassembly only: if list covers have
  red and blue swapped or look torn, remove `rgb3`. (3) Where a button has a glyph and a text, the firmware is assumed
  to put the text under the glyph, centred (the brain's "LIVING ROOM" button): if names sit on the bulbs, remove
  `icons`. (4) `edgeRadius` 52 on a 104 px button with a glyph is new in this combination. (5) Native text widths are
  checked against the font files; a label wider than its button is cut by the firmware in an unknown way.
- **Checks** in `scratchpad/build/r12/` (copy of the sources with its own data folder, `r12/app`), each run with the
  words off and on (`run-checks.sh off|on`, results in `out-off/`, `out-on/`): `node --check`; `static` (well-formed,
  unique ids, placeholderText, variable names), `vars`, `touch` (72 px, 8 px), `overlap` (none; pairs listed, none
  without `gfx`), `nav` (every stop reachable), `flow4`, `unit`, `unit11`, `sim11`, `slots`, `perf`, `check12`
  (previews drawn with the remote's own font bitmaps, every glyph in its font, every text ASCII and inside its
  element), `formats` (3-byte round trip and byte order, JPEG baseline and decodable, decoded size = accounting, no
  transparent card sent opaque), `stills12` (the camera's bytes). Previews: `scratchpad/build/previews/final12/` and
  `previews/switches-off-vs-on.png`. Round 11 sources: `r12/pre/`.

**Morning test plan** (mode is `ours`; the remote is on the brain's stock screens until step 1).
1. Wake the remote, Settings → Reload GUI. It should come up on our Home within ~10 s. Check `data/brain/remote.log`: `remote has our interface`, no `CRASH GUARD`.
2. Reload a second and third time (this is what crashed). If it survives three, the variable-name fix is proven.
3. Home: MENU (TV off) opens Lights; POWER switches the TV on and jumps to the Apple TV screen. Arrows walk every tile; press Relax, the tile is marked and the bottom line says "Relax scene on".
4. Now Playing: LEFT/RIGHT move between previous / play / next, DOWN to Queue / Library / Speakers, UP back; CH+ next track. BACK returns to where you were (half a second).
5. Library → an album → Play: "Starting…" and the jump to Now Playing; BACK returns to the album.
6. Speakers: Living Room and Family Room; LEFT/RIGHT change the focused room's volume; OK on Family Room joins it ("Grouped with Living Room").
7. Lights: five rows; OK toggles, LEFT/RIGHT dim.
8. (Superseded by step 15, round 8: the cameras are stills now.) Ring the bell: the amber banner "Someone's at the door" should appear; BACK goes Home.
9. With the TV on: BACK on Home and on the Apple TV screen = Apple TV back; MENU = TV Home; the header arrow leaves. Note whether programme art is whole (not cropped).
10. Hold POWER 2 s: the remote's power-off question appears and the TV does **not** switch.
11. Round 5, by eye: titles in the new faces (Now playing's title, the times in the queue); Library tiles show small cover mosaics; no date stamp at the top of any camera picture and our time in the band at its foot; opening a list page or Cameras shows coarse pictures that turn sharp within a few seconds without a blink. If the coarse step annoys or misbehaves: add `noquick` to `data/brain/ui-options` (no reload needed).
12. Round 6, by eye: Home's scene buttons are plain words in the remote's own bold font; press Relax: the small amber bar moves under Relax without the screen blinking. Apps shows 8 big icons a page (CH+ pages). Albums is a list of rows with small covers. On an album, Play / Shuffle / Up next / Add are native and their labels fit (tell us if any is cut off); on the Queue, Shuffle turns into "Shuffle on" (one blink of the queue is expected). Any native label cut or misplaced: tell us which.
13. Round 7, Lights and Speakers: each row is a card with the icon and name, then the value in the remote's own bold
    font with a short amber bar under it, then − / +. Hold RIGHT on a light: the % should change on every step within
    about a second, without the row blinking or its card reloading (in `data/brain/remote.log`: no `neeo/c/` fetch per
    step, only when the light goes on or off). The same with the volume on Speakers. Tell us if "100%" is cut off or
    crowds the − circle, and whether the bar looks right without a track.
14. Then, one at a time with someone watching: add `prefetch` to `data/brain/ui-options`; then `focusmem` (open Lights, move to the third row, HOME, open Lights again: the ring should hop to the third row within a second; the same for Library after opening Albums).
15. Round 8, cameras (after Settings → Reload: layout 9). Open Cameras: the six pictures appear within a few seconds,
    then sit still; the line under the grid counts ("Updated 10 s ago"); about every 5 s one picture is renewed (each
    about every 30 s). Press BACK at any moment: Home at once, even while a picture is loading. Open the Doorbell camera:
    a still with "Updated just now" under it and the time with seconds in its band, no LIVE badge; it renews about every
    5 s while you leave it; press any key and it waits 5 s. OK (Refresh is focused) or tap the picture: "Refreshing…",
    then a new sharp picture within about 2 s. LEFT / RIGHT and CH± change camera; DOWN reaches the camera buttons.
    BACK: Cameras at once. Ring the bell (or wait for one): Refresh and Camera view under the picture, BACK goes Home.
    In `data/brain/remote.log`: no two `neeo/c/` camera fetches overlapping, no new one within 5 s of a key. To test a
    failure, nothing is needed: if HA drops, the picture must stay with "Couldn't refresh · updated …". If the old live
    view is wanted back: add `livecam` to `data/brain/ui-options` (no reload needed).
16. Round 9 (no Reload needed). **Library → Artists: the rows must sit still**; in `data/brain/remote.log` each row
    picture (`neeo/c/…`, 7–13 kB) is fetched once, and there is no `REFETCH LOOP` line. Try Albums and Playlists too.
    Then Now playing, with a queue: wait about five seconds, press NEXT: the title and artist (now the remote's own
    font, plain letters) and the cover should change together about half a second after the key, with no blank flash
    of the whole screen; in the log, no `+content` on the guidata line after `zznext` and no cover (`100000B`+) fetched
    after it. Press NEXT three times quickly: the title follows each press, a coarse cover appears within about a
    second of the last and turns sharp a few seconds later. PLAY/PAUSE: the amber circle flips on the first poll, also
    the very first time. Go Home and back to Now playing, Lights, Library a few times: each should appear complete in
    the slide, without the blink half a second later (log: no `+content` on a second visit, except the cameras). On
    Home, CH+ : the hero card changes about half a second after the key. Tell us if a long title is cut badly or
    crowds the screen edge, and if anything shows an old state after opening a screen (then: `reenter` in
    `data/brain/ui-options`). The other ways back, no restart needed: `pictitle`, `noahead`, `nonear`.
17. Round 10 (no Reload needed), Apple TV screen. The row under the amber circle is iPlayer, Netflix, Apps, Control,
    each with its icon; tell us if a label is cut or an icon missing. Press iPlayer: the foot says "Opening BBC
    iPlayer" and the app opens on the TV; the same for Netflix; Apps and Control as before; BACK = Apple TV back, MENU =
    its Home. Play something in iPlayer: Home's TV row and hero must say playing (pause glyph), not "paused". Pause
    it: the title stays with a play glyph. Leave it paused for over 20 minutes (or open Channels, which keeps an old
    session): the screen shows the app's icon and name with "Nothing playing", no bar and no skip buttons, and Home's
    hero says "Nothing playing"; press play: the programme is back within a poll or two. In `data/brain/remote.log`:
    `ui run atv.app:uk.co.bbc.iplayer` after the press, and one `+content` for `atv` when the state turns.
18. Round 11, the warm-up (no Reload needed for the build; one is part of the test). `printf '\nwarmup\n' >>
    data/brain/ui-options` (the file does not exist yet: that creates it; words are separated by spaces or new lines,
    and the leading new line keeps the word apart from whatever is there; no restart; to turn it off, delete the
    word). Then Settings → Reload GUI and **leave the remote alone on Home** (it sleeps about 45 s after the last
    key; the run then goes on the next time it is awake and has been left alone for 5 s). In `data/brain/remote.log` (`grep -E 'warmup|sleep check|remote back|REFETCH'
    data/brain/remote.log | tail -80`): `warmup started (reload)` about 6 s after the reload; `warmup layout
    zrooms_live`; then either `N layouts sent … fetched none of their pictures by itself` or `the remote fetched N
    pictures by itself when it was sent a layout` (**tell us which**: it settles what the firmware does); one `warmup
    picture …` about every second, each followed by one `GET /neeo/c/…`; and at the end `warmup: N layouts, M
    pictures, X kB in Y s`. If it fell asleep first, press a key, wait 5 s: `warmup resumed`. Press a key in the
    middle: `warmup paused`, the key is answered as fast as ever, `warmup resumed` 5 s later. Then open each main
    screen once (Now playing, Apple TV, Lights, Library, Speakers, Queue, a list, an album): each should be complete
    in the slide, no blank frame and no pictures popping in; in the log no `+content` and no `neeo/c/` fetch after its
    `zzon.…` (the album may fetch a few). There must be **no `REFETCH LOOP`** line and no `asked again for a picture it
    had`. Then **let it sleep** (a few minutes), pick it up: `remote back after N s without a poll … it had M
    pictures`, and about 15 s later `sleep check: … no refetch, its picture cache survived` or `… did NOT survive`
    (then `warmup started (pictures lost in sleep)` follows by itself): **tell us which**. Open the screens again:
    still instant? If a warmed screen opens empty or wrong: take `warmup` out of `data/brain/ui-options`, add
    `reenter`, Reload (or `nowarmlayout` beside `warmup` for pictures only). The cameras are not part of it.
19. Round 12 (no Reload needed). `data/brain/ui-options` holds `warmup icons shapes jpeg rgb3`. One screen at a
    time: **Lights** (bulb over each name, lit cards amber; OK toggles and the card changes; - / + are round and say
    "-" and "+"); **Speakers**; **Now playing** (ringed previous / next beside an amber circle with a ringed pause;
    press OK: it flips to play; is the amber disc round?); **Queue** (shuffle and repeat glyphs; press one: amber, and
    the foot says so); **Home** (TV glyph, power glyph, both amber with the TV on); **Apple TV**. Then pictures:
    **Library and a list** (covers the right colours? If red and blue are swapped: `rgb3` is wrong, remove it and
    tell us); **Cameras** and one camera (pictures clean, no blocks, no wrong colours; does the remote stutter every
    5 s while a camera is open?). In `data/brain/remote.log`: fetches say `jpeg` / `4zl3`, camera stills are about
    15 kB, and there is no `GetCharData` / `Requested char` error at the brain (`guilogger`), no `REFETCH LOOP`. To
    turn one off, delete its word from the file (no restart, no Reload): `sed -i 's/\bicons\b//' data/brain/ui-options`
    (likewise `shapes`, `jpeg`, `rgb3`); all four: `echo warmup > data/brain/ui-options`.
If anything misbehaves: `echo relay > data/brain/mode` and Reload.

## 8h. Firmware patch PoC (2026-12-15, built and checked offline, not flashed)

Full account: `docs/REMOTE-ASSETS.md` §10. In short:
- **What:** `data/firmware/poc/neeo_release.bin` = stock 0.53.8 app, same length and version, no code change; `/rom/fonts` gains `geist15`, `geist18`, `geist22`, `brico28`, `ico28`, `ico40`, `disc`, and 78 glyphs of `symbol` / `smallsymbol` are redrawn with Lucide in their stock cells. Room: `normallight` and `largelight` became hard links to `normal` and `large` (identical when unpacked). Manifest crc `0xe3ab125e`.
- **Rules learned (Disassembly):** the ROMFS code checks no offset against the filesystem size; an unknown font style falls back to `normal`; an unknown `icoFont` draws nothing; fonts are found as `/rom/fonts/<name>.font.gz`; field 18 of a `.font` is the number of kerning triples; a space advances twice the spacing unit and is never drawn.
- **Switches:** `data/brain/fw-patch` = `on` serves the patched manifest and app (it is `off`; off = byte-identical relay, checked). Option word `fwfont` adds the font styles and the test screen `zfwfont` (hold HOME on Home). `?zzfwpatch=1` from this machine previews the firmware answers.
- **Checks:** stock images rebuild byte-identical (`tools/fw/rebuild_stock.py`); `tools/fw/verify_poc.py` 34 of 34; `npm test` 17 of 17 (wrong `rcrc`, wrong `bcrc`, changed recovery or bootloader bytes are refused and the stock files relayed).
- **Not done:** no flash, no device test. The procedure, the revert (`echo off > data/brain/fw-patch`, restart the remote on the dock) and the recovery path are in REMOTE-ASSETS §10.5.

**v2 (2026-12-15, built and verified, not served):** `data/firmware/v2/` (crc `0xce2af7cf`): discs as two fonts (`disc` 72 rows, `disc104` 104 rows; an icon element must be at least as high as its font's rows, DrawIco `0x0811fdac`), app logo fonts `logo28` / `logo58` (`#e300`…`#e307`). `data/brain/fw-patch` = `v2` serves it (after a server restart); install is the bootloader menu OK again. Details: `REMOTE-ASSETS.md` §10.9.

## 9. What was built

- **Architecture:** a Node 22 server, with no framework, plus sharp.
  - **Engine** (`controller.js`): MA and HA state, plus all actions as strings.
  - **Screens** (`screens.js`): a flat list of positioned elements, restricted to what gui_xml can express.
  - **Simulator** (`sim/`): renders the same models in a browser at 480×800 with the 14 hardware keys, swipes and long press.
- **Images** (`images.js`):
  - PNG at exact sizes: MA covers through MA's imageproxy, camera snapshots through HA's `camera_proxy`, Apple TV artwork through `entity_picture`, and generated app tiles.
  - The remote can't send auth headers, so image URLs carry a random key (`data/img-key`, mode 600).
  - Camera snapshots are cached for 3 s.
- **Screens:** Home, Music, Library, list pages, item pages (album/playlist/artist), artist albums, Queue, Rooms, Apple TV, Apps, Lights, Cameras, single camera, and the doorbell popup. Screenshots are in `docs/screens/` (git-ignored because they show the cameras).
- **Design rules:**
  - Taken from the Car Thing: discrete light levels (Off/25/50/100) with no dragging; hold to add to the queue.
  - BACK goes back one screen; HOME goes to Home.
  - Volume keys drive the living room Sonos.
  - On the Apple TV screen, BACK sends Menu to the Apple TV, and CH keys skip ±10 s.
  - Pages are 6 covers (2×3); paging uses the CH keys and swipes.
- **Not yet done:**
  - ~~Writing `gui_xml` and `guidata_xml` and serving them~~: done, see §8g (mode `ours`).
  - mDNS and running without the brain.
  - A systemd service.
  - Testing actions that change things in the house: play, volume, lights, grouping and the Apple TV were deliberately not triggered. Tested so far: the doorbell popup and an invalid action.

## 10. Next steps
1. Plug in the brain. Note its IP and hostname, and save `/systeminfo`, `gui_xml` and `guidata_xml` into `data/`, since they may contain the Wi-Fi password and must stay out of git.
2. Using the real file, map our fonts, icons, key codes and status-bar height; write `src/guixml.js`.
3. Add the brain-emulation endpoints and mDNS. Then try `overrideBrainHost` first (keeping the brain on), and later try running with the brain unplugged, taking over its IP or hostname.
4. Measure when the remote re-pulls. Decide whether pull-only is acceptable or whether a rooted-brain push sender is needed.
5. Make it a systemd user service; consider moving it to another host.

## Sources
- [sbaechler/neeo-custom-brain](https://github.com/sbaechler/neeo-custom-brain): `docs/HARDWARE.md`, `docs/GUI_XML.md`, `docs/BRAIN_CA_UPDATE.md`, `server.ts` (commits up to 2026-12-07).
- [NEEO SDK docs](https://neeoinc.github.io/neeo-sdk) · [neeo-sdk](https://github.com/NEEOInc/neeo-sdk) · [neeo-sdk-examples](https://github.com/NEEOInc/neeo-sdk-examples) (player example in `lib/playerComponent`).
- [jac459/neeo2021onward FAQ](https://github.com/jac459/neeo2021onward/blob/main/FAQ.md) · [jac459/meta](https://github.com/jac459/meta) · [jac459/NeeoDriversInBrain](https://github.com/jac459/NeeoDriversInBrain) · [Ton-O/NEEO-Meta-Plus](https://github.com/Ton-O/NEEO-Meta-Plus) · [DustBuilder](https://builder.dontvacuum.me/neeo.html).
- [Planet NEEO: cloud shutdown impact](https://planet.neeo.com/t/h49lc7/cloud-shutdown-impact) (the site no longer resolves).
- [NEEO datasheet (reseller copy)](https://www.beamer-discount.de/media/pdf/31/a3/57/manufacturer-1000003688-pdf-1-de-datenblattKebiZ9YHhb6Tt.pdf) · [Control4 Neeo](https://www.control4.com/neeo) · [CEPro on the Control4 acquisition](https://www.cepro.com/news/why_control4_bought_neeo_eol_clarity_diy_remote/7624/).
- [hass-unfoldedcircle](https://github.com/JackJPowell/hass-unfoldedcircle) · [Sofabaton X local HA integration](https://community.home-assistant.io/t/sofabaton-x-local-home-assistant-integration-for-the-x1-x1s-and-x2/1025412).

**Field result, 2026-12-15 (supersedes the install steps above where they differ).** The same-version manifest path does NOT install the app: CheckIntegrity (0x081083b4) cksums the files in `/flash` (`/flash/image`, `/flash/recovery`, `/flash/bootloader`), not the running code. With `fw-patch` on, the remote downloaded the patched app to `/flash/image` at 20:06 and then stopped (recovery version and bootloader CRC matched, so no flashing, no flag, no restart). The bootloader installs `/flash/image` only on (a) the update-pending flag at backup SRAM 0x40024000, set only by the app's `Upgrade` path when the manifest VERSION differs, (b) a CRC-bad installed app, or (c) the bootloader menu's OK key. **Working install procedure (done 20:28 UTC, remote docked, 87 %):** hold POWER 15 s until off, press POWER + MUTE together, "NEEO Bootloader" menu, press OK (never MENU). It reinstalled the patched app from `/flash/image`; the Home header `#e06d` then showed the Lucide cog. **Revert:** `echo off > data/brain/fw-patch`, restart the remote (it re-downloads stock into `/flash`, nothing flashed), then the same POWER + MUTE, OK sequence installs stock. `blversion=0.0.1` in the remote's requests is an app/bootloader version-field mismatch (app reads 0x418, bootloader writes 0x41a), not meaningful. The real brain's manifest over the radio may also restore stock in `/flash/image` by itself (harmless until the next OK).

**2026-12-16, v2 installed (the owner confirmed: Apps logos visible).** fw-patch `v2` (crc 0xce2af7cf). Sequence: switch to v2, restart the remote on the dock (it downloads all three files, gate passed, then "reconnecting"), bootloader menu OK ("starting upgrade process"), back up in about a minute. The two restarts within two minutes tripped the crash guard, which set `data/brain/mode` to `relay` and served the stock interface; set back to `ours` and Reload. ui-options now `warmup icons shapes jpeg rgb3 native overtext applogos`. Same day: the server still pointed at the old Apple TV bridge address (127.0.0.1:5181) after the bridge moved to another host, so TV power-on failed ("wait a moment", back to art); fixed in src/atv.js.

**2026-12-16, v3 built and verified, not served.** `data/firmware/v3/` (crc `0x3b1613b5`) = v2 + five code patches: picture pacing 300 → 20 ms (P1), guidata poll queue every 400 ms tick (P2a), first poll after a key at +200 ms (P3), no 1 s sleep after a good brain ping on reconnect (P5), reconnect wait in 50 ms steps (P6). ROMFS and version are v2's. The firmware gate (`src/fwpatch.js`) now allows code differences, but only at the five sites pinned in `CODE_PATCHES.v3`. `tools/fw/build_v3.py`, `verify_v3.py` (23/23), `npm test` 22/22. Install: fw-patch `v3`, restart the server, restart the remote on the dock, then bootloader menu (POWER 15 s, POWER + MUTE, OK). Revert: fw-patch `v2` and the same steps. Details and the research behind it: `FIRMWARE-V3.md`.

**2026-12-21, v9 built and verified (startup logo).** `data/firmware/v9/` (crc `0x23bbf7b1`) = v8 code byte for byte, ROMFS only: `/rom/images/bootlogo.png` is the NEEO Reborn logo (200 x 191), and `startup.xml` places it on the six startup screens. The room came from deflating stock gzip files again with zopfli (lossless). The bootloader's own logo, shown for about a second before the app, cannot change (the bootloader is never written). A restart after a download does not install anything: `fw-running` changes only with the setup page's "I've installed it". Details: `FIRMWARE-V9.md`.

**2026-12-21, v10: firmware that installs itself.** The remote takes NEEO's own update path (download, backup-SRAM flag, restart, the bootloader installs the app; no keys) whenever the version it is offered differs from its compiled string (`0x081653D4`, `"0.53.8"`, also sent as `appversion`). v10 = v9 with that string `"0.54.10"`. `src/fwauto.js` offers a different version (one guidata `tr2version`, then the manifest `<v>` for 10 minutes) only while the remote sleeps on its dock, else always the version it runs; `fw-running` follows `appversion`. Switch `data/brain/fw-auto`. **First install by itself on 21 Dec 09:27-09:29 UTC (docked, from v8): about 2.5 minutes, no keys, no repeat.** Details: `FIRMWARE-V10.md`.

### 2026-12-16: overlay transparency test (option `overtest`, now off)
Question: can one picture per page sit behind see-through native buttons, so a page costs one picture fetch?
Result on the device (v3 firmware): **no.** All three test pictures were fetched (log), but:
- A: buttons with no background attribute hid the picture completely (the area showed the plain screen colour).
- B: buttons with `backgroundColor="#00000000"` were drawn as solid dark boxes; only the frame colour showed.
- C: a textView with `backgroundColor="#00000000"` was a solid dark box on the green/red picture.
The firmware ignores the alpha byte for widget backgrounds and always paints an opaque rectangle (matches the
decompile finding behind P4). Combined pictures only work where nothing is drawn on top of them.
**Follow-up, v4 (built and verified offline 2026-12-16, not installed):** the alpha byte is parsed, but layer 0 is RGB565,
so every fill is opaque. A see-through widget also needs a full redraw on every change, because the firmware repaints a
dirty widget alone. `data/firmware/v4/` (crc `0xb11fc2c5`) = v3 + P9 to P12: `backgroundColor="#00000001"` (alpha 0,
not 0) paints nothing, and such a widget redraws with the whole screen. `#00000000` is unchanged. Details, install and
risks: `FIRMWARE-V4.md`.

### 2026-12-16: round 16, Home that follows the room, pick-up, doorbell replies, house scenes, smart keys
Five option words, each off by default, each read only with `native` (the patched firmware). Write them in
`data/brain/ui-options`. `adaptive` and `pickup` change no gui_xml: they need only a server restart. `doorbell`,
`scenes` and `smartkeys` each give another gui_xml: layout number +32 / +64 / +128 (v2 words + all three = 238), so
after the restart press Settings > Reload on the remote. Without the words, gui_xml and every screen's content are
byte-identical to before (checked: `identity` for off, on and the v2 word set).
- **`adaptive`** (ui.js `homeContext`): the Home hero (the start stop) follows the room. Doorbell minute: the door.
  TV on (AV watts rule, as before): the Apple TV hero. Music playing: Now playing. **Evening** (19:00 to 02:00, or
  the sun down after 15:00) with nothing playing: a new **Lights hero**: bulb glyph (no picture), "N lights on" /
  "Lights are off", the active scene, OK opens Lights (server jump), the round button is the Relax scene. Otherwise:
  the music hero as always. The rows are **not** reordered: focus stops and their OK / BACK landings are static in
  gui_xml, so moving rows would need every row's OK through the server (slower) and would land BACK on the wrong row.
  The hero is where the remote starts, so it is the most likely action. No extra picture: the lights hero has none.
- **`pickup`** (ui.js `pickupJump`, called from `sleepCheck`): when the remote polls again after a gap (> 50 s,
  "remote back after N s"), and nobody pressed anything for 2 minutes or more, it is sent in the next answer to
  Now playing (music on the living room, not TV sound), else the Apple TV screen (TV on), else Home. Not when it is
  there already, on the doorbell alert or Settings, or while another push waits. Log: `pickup: idle N s on X: jump to Y`.
- **`doorbell`**: the alert screen (9001) gets two quick replies for the doorbell's LCD and Dismiss / Refresh / Camera
  (Refresh is still the start stop, so a stray OK never sends a message). Entities (Verified 2026-12-16, read-only):
  ring `event.g4_doorbell_pro_doorbell`; LCD custom text `text.g4_doorbell_pro_doorbell`; LCD presets
  `select.g4_doorbell_pro_doorbell_text` (Default Message (WELCOME), LEAVE PACKAGE AT DOOR, DO NOT DISTURB).
  "Be right back" sets the text (30 characters at most), "Leave package" picks the preset; after `replyMinutes` (5)
  the earlier text is put back (controller `doorReplyPlan`). The jump on a ring is unchanged (guidata push plus the
  brain's radio push). **No Talk** (the remote has no microphone) and **no "Talk on phone"**: HA has no two-way audio to a
  phone, and a push that opens the Protect app on the right camera is not verified; the phone already gets the Protect
  ring notification.
- **`scenes`**: Home's scene row is Movie / Music / Relax / Night; the Lights screen gets Bright / Focus / Relax under
  the five rows. House scenes live in `data/config.yaml` `house_scenes` (git-ignored; was `data/scenes.json` until 20 Dec,
  §12; the committed example is `config.example.yaml`). Steps: lights levels, lights off, one allow-listed HA service, TV
  on/off (the POWER key's path, only if needed), an Apple TV app, resume Music Assistant, pause everything. Movie:
  ceiling and dining table off, lamps 20 %, TV on, remote goes to the Apple TV screen. Music: resume the living room,
  remote goes to Now playing. Night: pause all, TV off, downstairs lights off (not HA's `downstairs_night_mode`,
  which sets night levels rather than off). Movie starts no app by default: add `{ "do": "atv.app", "id": "<bundle>" }`.
- **`smartkeys`**: VOL / MUTE go to what plays: TV or living room music = the living room Sonos (as before), else the
  first other downstairs speaker playing on its own (`room.vol±`, `room.mute`, 200 ms pace, toast). MUTE: acts on
  release; **held = pause everything** (downstairs speakers and the Apple TV; the release after it is ignored).
  POWER held: our own popup `zNight` instead of the brain's PowerOffConfirm (same form: full screen, locked, touch):
  **Night** (the Night scene, then Home), **Turn off the remote** (`PowerOff(0)`, as before), **Cancel**. brain.js
  puts the popupStyle right after the brain's own popups.
  23 Dec: the buttons above Turn off the remote and Cancel are config `power_menu` (1 to 3, each a house scene or
  steps of its own; `zzpw.b.<i>` -> controller `pwbtn:<i>`); left out, Night as above, the same XML. The owner's:
  Dashboard / Art mode (input_select.frame_home_screen On / Off, the TV off, then `frame.update`: ha-dash POST
  /api/frame starts its Frame uploader at once, else its timer does it within 2 min). A select_option step ends its
  phase (a 0 ms delay after it), so the TV goes off only once the mode is set.
- Checked dry only (every action to the dry hook; HA service calls and non-GET fetches fenced, none happened); not yet
  tried on the remote. To try: Home in the evening, ring test (Protect app), a scene, MUTE held, POWER held.

### 2026-12-17: Home's fourth scene button is Restore, not Night
The owner: Night turned everything off from a one-press shortcut. The button is now **Restore** (icon `refresh`): it runs
HA `script.apply_downstairs_scene` ("Downstairs: Apply Current Mode Scene"), which puts the downstairs lights back to
the scene the house mode (day / evening / night) calls for. Defined in git-ignored data/config.yaml `house_scenes` (example in
config.example.yaml); `HOME_SCENE_ROW` ends in `restore`. The Night scene stays only behind the POWER-held question.

### 2026-12-17: crash guard, false trips and auto-recovery (src/brain.js)
- 20:48 false trip: a reconnect 46 s after a server restart (the reconnect window was 45 s) plus a query-less gui_xml
  2.6 s after POWER was held and Cancel pressed in our question (no boot: focus reports went on at once). Lights then
  showed an empty card because relay mode serves none of our content. Now: reconnect window 120 s, and a query-less
  gui_xml within 30 s of `zzpwlong` is not counted.
- Auto-recovery: after a trip, once 3 minutes pass with no further boot (boots while relaying are tracked too), the
  server writes `ours` back and adds `<pushAction callback="ReloadGUI()">` to the next guidata answer, so the remote
  fetches our interface by itself. At most 3 recoveries an hour; then relay stays until the mode is set by hand.

### 2026-12-17: round 17, instant feedback, volume card, Up next, prefetch, hero art, neutral greys, one picture a page

Each feature is its own option word in `data/brain/ui-options` (all off unless written there). Firmware v5 confirmed on
the device 17 Dec: `backgroundColor="#00000001"` is see-through (no attribute or `#00000000` stays opaque); a change to a
see-through element redraws the whole screen, so see-through is kept to text that changes rarely and to touch areas.

- `instant` (layout +256): every focus copy whose key changes a state (Now playing play/pause, Home hero action and the
  four scene buttons, Lights rows on/off and -/+, Lights scenes, Speakers on/off) has a twin `<copy>_x<tag>`: the same
  copy with an overlay of the predicted state and an amber focus frame. The copy's key does its action and then
  `ChangeScreen(twin,0)` on the remote itself, so the change is visible at the key press with no round trip. On the twin
  a toggle key goes back to the plain copy (a second press undoes visibly), a step key stays. The server tracks the twin
  (`zzon.<name>.<k>.x<tag>`), fills the overlay values (from the predicted state; the real one once it agrees) and puts
  the remote back on the plain copy with a quiet push once it has answered twice, 700 ms after the key and 700 ms after
  the last key (retried 3 times 2.5 s apart). A failed action drops the optimistic state, so the plain copy shows the truth.
  BACK: Library opened from Now playing, Queue from Library and Speakers from Library have their own copies
  (`zlib_np-<k>` etc.) whose BACK goes straight to the right parent on the remote; no Home flash then a corrective jump.
  Chains the copies do not cover (Queue reached via Now playing > Library) still get the quiet server jump.
  Cost: gui_xml 196 479 B (r16 + fwinfo) to 313 179 B (12 187 B gzip), 85 to 133 screens (28 twins, 26 parent copies).
  The remote accepted 300 kB+ before (v2 cards); still to be seen on a Reload.
- `volbar` (layout +512): VOL+/-/MUTE show popup `zVol` (867 B): target name (smartkeys rule), number in stock
  `xlargelight` (a 139 000 B glyph slot), a bar and a line, hidden 2 s after the last volume key by a pushed
  `HidePopup()`. The firmware sends touches to the popup and ignores ChangeScreen while it is up, so every binding that
  changes screen is prefixed `HidePopup();` (safe with no popup), and server pushes are prefixed too while it may be up.
  `volumePopupTimeout` is ignored by the firmware, hence the server-side hide.
- `upnext`: Now playing's foot is "Up next: Title - Artist" from the queue. The bar and times already advance on each
  poll; there is no extra poll (progress is as fine as the poll, within the 90 s poke window).
- `predict`: when focus rests 400 ms on a Home row, a Library tile or a list row, the server offers the target screen's
  pictures one at a time as `kn0`, within the slot and warm caps, skipping what the remote has; any key pauses it. In the
  fenced sim nothing needed offering (the remote already held everything); real numbers come from `uiPredictStats`.
- `heroart`: Home's hero is one picture per state (448 x 132, the 300 000 B class) with the headline and one line as
  see-through native text and one round amber action button on the right with a label (Relax / Play / Pause / Turn on /
  Look). States: music (the cover blurred and darkened as the backdrop), TV on, TV off in art mode (the Frame drawn: walnut
  frame, slim gap, pale mat, a quiet landscape), evening lights (warm amber glow), day (cooler), doorbell (the still).
  The TV row says "Art mode" or "Off". The Apple TV screen with the TV off shows the same Frame drawing (card op `svg`).
  HA has no Frame art image read-only without new credentials (only `entity_picture_local` on media_player.55_the_frame,
  idle; ha-dash `/api/frame` gives title and artist), so the drawing stays.
  Cards gained `{o:'svg'}` (raw SVG) and `im` with `bl` (backdrop: shrink to 1/24, modulate, then grow and blur: sharp
  keeps one resize a pipeline, so it is two pipelines).
- `neutral` (layout +1024): night greys on exact RGB565 steps (#080808, #101010, #212021, #292829) so the cards stay
  grey on the remote (the old #1f2127 shows as teal (25,32,33)).
- `onepic`: Library's six tiles are one 448 x 474 picture (the 720 000 B class) with see-through touch buttons and
  labels on it: 6 pictures (17.7 kB, est. 1.6 s) become 1 (73.6 kB, est. 0.9 s). The list's covers are one 72 px wide
  column picture: 3-7 pictures (est. 1.2 s for 3) become 1 (est. 0.9 s). Not done: the album page is already one
  picture; the camera grid refreshes each still every ~30 s, so one picture would refetch all six each time.
- `npart`: music with a cover: the cover is a 448 x 392 backdrop (still one picture, the 720 000 B class) darkened at
  its foot, the title and line see-through on it (one full redraw a track, with the new cover anyway); bar, times and
  buttons stay opaque below.
- Checks: `checks/r17.mjs` (fenced, dry) covers twins, the push back, via copies, volbar hide/prefix and predict;
  overlap allows elements wholly on a picture with these words; keys/native accept the `HidePopup();` prefix and drawn
  illustrations.
- Note: `fwinfo` and `scenes` both add 64 to GUI_LAYOUT; harmless while both are always on together, but a change of
  only one of them would not be noticed as a new layout.

### 2026-12-17: firmware v6 built (offline, not installed): three more ico28 glyphs

- v6 = v5 with only `/rom/fonts/ico28` rebuilt, 41 glyphs. New: `#e126` sofa (Lucide), `#e127` lbpause and `#e128`
  lbrestore (our own SVGs in `tools/fw/custom-icons/`, `custom:<name>` in `tools/fw/glyphs.mjs`). crc `0x401b07de`.
  Code, version 0.53.8 and every other ROMFS file are v5's; 1 408 ROMFS bytes left (v5: 2 144), so about 5 more
  28 px glyphs fit before something else has to give.
- `tools/fw/build_v6.py`, `verify_v6.py` (35 of 35), `preview_v6.py`; `FW_BUILDS.v6`, `CODE_PATCHES.v6 = v5's`.
  Details and install steps: docs/FIRMWARE-V6.md. Until a remote runs v6 the three code points draw nothing.

### 2026-12-17: banding on the 16-bit panel, option word `dither`
- The panel is RGB565. Round 17's large smooth dark pictures (Home hero art, Now playing art backdrop) showed visible
  colour bands that small pictures never made noticeable. `dither` (src/fourzl.js) applies a 4x4 Bayer ordered dither
  before the cut to 5/6/5 bits, for 4ZL only (dither before JPEG made dark areas blotchy; big JPEGs now quality 90). The flag is in every card/art URL hash, so toggling it
  makes the remote fetch fresh pictures.
- `instant` switched off the same evening: screens opened noticeably slower with its 330 kB / 133-screen gui_xml.

### 2026-12-17: theme review against ha-dash, day banner, black banner corners
- Token check (src/theme.js vs ha-dash app.css, +layout.svelte .day, the Car Thing's :global(.day)): DAY surface,
  surface2, line, track and inks are exactly the Car Thing's day values pre-mixed on the slate (#28384e = rgba(16,24,38,
  .30) etc.); amber #ffbf5e, bad/sky/good as ha-dash day. NIGHT differs on purpose: surfaces one step lighter (LCD
  crushes dark greys) and, with `neutral`, pure RGB565 greys. NIGHT `good` is ha-dash's ok-ink #92c884 (its --color-good
  is #9bd17a). Day `lit` #5a5246 is warmer than a straight flattening of the Car Thing's lit fill (~#515252); kept.
- Home's greeting banner: colours now in theme `hero`. Its art follows the theme, not the clock (the theme follows
  sun.sun, so the sun shows exactly while it is up): night = the liked amber dusk with moon; day = the wall tablet's
  slate sky #4c6585 -> #3c516d (vertical, one hue family) with the amber sun. Gone: the orange sun card a night theme
  showed before 18:00, and the flat #3b5273 day card. Greeting text uses the theme inks.
- Black corners: the banner is a 4-byte 4ZL whose rounded corners are transparent; on the device they showed black.
  Home has see-through (v4) texts over it, so its redraws are full ones, and transparent pixels evidently come out black
  there (the transparent Apple TV frame card and the round buttons, on screens without see-through widgets, look right).
  Fix: `ib(..., { page: true })` draws the page gradient at that height under the card, so it is opaque; used for the
  hero and for Library's and List's one-picture cards when they have no cover (then they are 4-byte too). Cause inferred,
  not proven; the fix holds either way.
- Previews (panel simulated: 4x4 Bayer + 5-bit cut): scratchpad/build/theme/out/sheet-day.png, sheet-night.png,
  banner-*.png.

## 11. Running without the hardware brain, and dev/prod (19 Dec)

- **Moved to the NAS (Verified 19 Dec 13:40).** `overrideBrainHost/<the NAS>`, then the pairing dance. Gotcha: with the
  dev server standalone, unplugging the brain does *not* make the remote show "Reconnecting…" (its server still
  answers over Wi-Fi); stop the server it is on as well. After the brain reboots, resend `overrideBrainHost` once it
  answers. "Change brain" appears on the "can't communicate with brain" screen (tap a tile from the cached home screen
  to reach it), not in the home screen. Prod saved fresh `last-brain-*.xml` on the first boot, then standalone was
  switched on there; the brain can be unplugged.

- **Standalone** (`data/brain/standalone` = `on`, or `NEEO_STANDALONE=1`): the server never contacts the brain. Mode is
  always `ours`; the base is the brain's last gui_xml/guidata (`data/brain/last-brain-*.xml`); `checkAirkey` is
  answered `OK`, log uploads 200 (kept in guilogger.log), `/systeminfo` from its last copy, anything else 404.
  Firmware comes from `data/firmware/stock` (+ the patched build named in `fw-patch`) through the same pinned sha256
  checks (`fwGate` with a local `get`). Verified 19 Dec: all four firmware answers, a Range request, airkey, guidata
  and gui_xml identical to the brain-backed answers. The crash guard only logs (no brain to fall back on).
- Without the standalone switch, a relay error on `checkAirkey`, log uploads or `/systeminfo` is now answered
  locally, so an unplugged brain no longer stops a boot.
- **What only the brain's radio can do:** re-pairing (a reset remote, a new Wi-Fi password, a new server address) and
  the doorbell radio jump (built, never exercised; the Wi-Fi pushAction still opens the doorbell screen on the next
  poll of an awake remote). Keys, actions, live data and firmware are all Wi-Fi.
- **Dev/prod switch:** the remote keeps one server address, so prod is that address; while prod's
  `data/brain/upstream` names a host, prod passes every HTTP request and UDP datagram on to it (`x-neeo-via` stops a
  loop). `tools/brain-switch dev|prod|status` flips it and makes the remote reload from the new side.
- **Container:** `deploy/Dockerfile` (node:22-alpine, house fonts, 426 MB, ~34 MB RAM idle; cards rendered in it are
  byte-identical to the dev box's), `deploy/compose.yml` (host network, data volume), `tools/deploy-nas` (ships HEAD,
  writes `neeo.env` chmod 600 from the environment, `--first` seeds the data dir).
- **The brain's hardware (read 19 Dec):** 2 × Cortex-A7 (A20), 1 GB RAM (~660 MB free with the stock stack), 1.3 GB
  free on /, glibc 2.27, Node 8.11. Our server (Node 22 + sharp) would need its own Debian armhf root there.

## 12. Config (Phase 1 of the generic release, 20 Dec)

- **One file per house:** `data/config.yaml` (git-ignored, mode 600; never in the public repo). Every value about this
  house that was a constant in `src/` lives there now: Music Assistant player ids, the Apple TV's entities, app lists
  and bridge URL, the TV's power-sensor bands, lights, scenes, the light-pause scripts, the All off list, cameras
  (was `data/cameras.json`), the doorbell, house scenes (was `data/scenes.json`), the Home scene row, the dev box,
  brain and remote addresses, the time zone and the room's name in labels. `config.example.yaml` in the repo root is a
  made-up house that documents every field.
- **Loader:** `src/settings.js` reads it once at start (`NEEO_CONFIG`, else `data/config.yaml`, else
  `data/config.json`), checks it against its schema and fills defaults. A wrong or missing field stops the server
  with every problem listed by path (`lights[1].id: "switch.lamp" is not an entity id of light.`). `src/config.js`
  maps it onto the old exports (`MUSIC`, `APPLE_TV`, `TV`, `LIGHTS`, `DOORBELL` …, same shapes) plus `ROOM`, `THEME`,
  `BRAIN`, `REMOTE`, `TIMEZONE`, `SCENE_LIGHT`. Env still wins where it did: `NEEO_PUBLIC_HOST`, `NEEO_PORT`,
  `NEEO_BRAIN_IP`, `ATV_BRIDGE_URL`, `HA_DASH_URL`. Secrets stay in the environment only.
- **Optional parts switch off cleanly:** no `apple_tv.bridge_url` = HA only (atv.js never connects); no
  `tv.ha_dash_url` = no painting or Netflix title; no `remote.ip` = no Wi-Fi ping until `fw-served.json` names the
  remote; no `server.public_host` = this machine's first LAN IPv4.
- **Still in code on purpose:** firmware facts (screen size, slot classes, 0.53.8 rules), the app-logo glyph map
  (bundle ids of the logos baked into our font), `UNRELIABLE_NOW_PLAYING` and `ATV_STALE_MS` (general behaviour),
  `en-GB` formatting, and the Frame / art-mode wording (Phase 2 "extras").
- **Prod:** `tools/deploy-nas` checks `data/config.yaml` against the schema first, then copies it to
  prod's `data/config.yaml` (under `NEEO_PROD_ROOT`, from `tools/house.local`) on every deploy (ssh stdin, umask 077). The container reads it at start.
- **Snapshot tests** (`npm test`, `test/snapshot.test.mjs`): gui_xml, every screen's guidata content (peeked) and the
  simulator's screens, rendered from a fake state in three variants (plain night with the TV on; all of this house's
  option words, night, music playing; the same by day with the doorbell ringing). Offline by construction: the code
  runs from a scratch copy of `src/` with its own `data/`, fetch rejects, child processes throw, Music Assistant is a
  read-only fake, HA is never started, the clock is frozen. Two suites: `example` (config.example.yaml, baseline in
  `test/snapshots/`, public) and `house` (data/config.yaml, baseline in `data/snapshots/`, private). The house
  baseline was recorded from the code before Phase 1 and is identical after it. `SNAP_UPDATE=1 npm test` records a
  new baseline after an intended change.

### Providers (Phase 2 of the generic release, 20 Dec)

- **Roles, not services.** The controller asks a role to act; the config picks the provider; every write leaves
  through one sink (`src/providers/sink.js`: `ha`, `ma`, `bridge`, `http` doors). `src/providers/`:
  `index.js` (`createRoles`: the roles and the key routes), `ha.js` (lights, scenes, scripts, media players, remotes,
  doorbell LCD, any action, camera stills), `music_assistant.js` (every MA command; the reads stay in `ma.js`),
  `appletv.js` (bridge first, HA while it is down; or HA only), `keys.js` (key names, groups, the key styles),
  `tvkeys.js` (`tv.keys`), `ir.js` (IR devices and templates), `neeo_brain.js` (the stock brain's REST API, untested),
  `record.js` (a recording sink for tests).
- **Config** (all optional, defaults = what the server always did): `providers:` (music `music_assistant`; apple_tv
  `appletv` | `ha`, default appletv with a `bridge_url`, else ha; lights / scenes / cameras / doorbell `ha`; ir `ha` |
  `neeo_brain`), `tv.power_sensor` now optional with `tv.entity` (the TV's own media_player / remote / switch) for on /
  off, `tv.keys { style: appletv | samsung | androidtv | custom, remote, map }`, `tv.routes { nav, transport, volume,
  power }` (each `apple_tv`, `tv`, `music` (volume only), `none`, `ir:<device>` or an entity), and `ir { neeo_brain:
  { host, port }, devices: { <name>: { provider, template, target, device, room, commands } } }`. House scene step
  `{ do: ir, device, command }` and the action `ir:<device>:<command>` reach IR from any button. This house's
  `data/config.yaml` needed no change.
- **Key styles** (credited to CarolinaControl/neeo-revived-ha-addon): appletv (HA apple_tv: `select`, `menu`,
  `home_hold`, `skip_forward` ...), samsung (`KEY_UP`, `KEY_ENTER`, `KEY_RETURN`, `KEY_VOLUP`, `KEY_POWER` ...),
  androidtv (`DPAD_UP`, `DPAD_CENTER`, `BACK`, `VOLUME_UP` ...), custom (the map only). A map entry overrides any key
  with a command name or a full HA action. POWER uses `power_on` / `power_off` from the map, else the remote entity's
  turn_on / turn_off. The controller's `atv:menu` is BACK (the Apple TV's name); the remote's MENU sends `atv:home`.
- **VOL / MUTE:** with `tv.routes.volume` other than `music`, the remote's VOL and MUTE go there while the TV is on
  (`tv.vol+`, `tv.vol-`, `tv.mute`); otherwise the music's volume as always (ui.js changes nothing with the default).
- **IR:** `ha` = any HA action; a named command is `remote.send_command { device, command }` on the device's blaster.
  `neeo_brain` = `GET /v1/projects/home/rooms/<room>/devices/<device>/macros/<macro>/trigger` or
  `.../rooms/<room>/recipes/<recipe>/execute` on the brain (port 3000); names are looked up in `GET /v1/projects/home`
  (read once, again on a miss), keys (digits) are used as they are. **Untested on a real brain:** ours has no IR devices
  and is never contacted by the tests. Templates (tv, amp, soundbar, projector) give the usual commands; with
  neeo_brain they become NEEO's macro names (POWER ON, VOLUME UP, CURSOR ENTER, MUTE TOGGLE ...).
- **What is lost without the bridge** (`providers.apple_tv: ha`, or no `bridge_url`): everything still works through
  HA's apple_tv integration (keys with holds through `hold_secs`, Control Centre as `home_hold`, the app switcher,
  power, apps by name from `source_list`), but:
  - state is HA's, which lags and goes stale (§8a: on 13 Dec HA's state and the bridge's were both wrong at once); with
    no power sensor the TV's on / off then rests on it (or on `tv.entity`);
  - no programme artwork from the bridge (HA's `entity_picture` stands in when the app gives one) and no progress bar
    (the bridge's position and duration);
  - the Apps screen lists HA's `source_list` names: no bundle ids, so no App Store icons or app-logo glyphs except for
    the app in front (`app_id`) and quick_apps; generated tiles for the rest;
  - launch by bundle id becomes launch by name (`select_source`; quick_apps give the name for a bundle id);
  - keys are slower through HA, and while this server fell back to HA (until 16 Dec, §8a) TV power-on failed: the Frame
    said "wait a moment" and went back to art;
  - seek and text input (the bridge's `/seek`, `/text`; not used yet).
- **Dry run:** `NEEO_DRYRUN=1` now also stops the sink: every call is logged as `[dry-run] ha remote.send_command ...`
  and nothing is sent (it used to stop only ui.js's actions; the simulator's `/api/action` acted).
- **Tests** (`npm test`, all offline): `test/providers.test.mjs` (each provider with a recording sink: every key of
  each style, the Apple TV through the bridge and HA, routes, IR through HA and through the brain with a made-up
  project, the dry-run sink); `test/routing.test.mjs` (every remote key and controller action pressed in a scratch
  copy with the house faked, the calls recorded at the transport: the example house and this house give exactly the
  same calls as the Phase 1 code (git `a655762`), TV on with the bridge up and TV off with it down; and the made-up
  `test/configs/samsung-ha-only.yaml` house routes each key to the right service); a third snapshot suite `samsung`
  (baseline `test/snapshots-samsung/`). This house's snapshots are byte-identical. One intended change found by the
  routing test: a quick app pressed while the bridge's app list is empty used to send its bundle id to HA's
  `select_source`; it now sends the app's name.

### Screens from config (Phase 3 of the generic release, 20 Dec)

- **Optional parts.** `apple_tv`, `tv`, `music`, `doorbell`, `light_pause` and `cameras` may be left out. A screen of
  a part the house lacks is not built at all (`src/ui/layout.js` `SCREENS_ON`: atv needs a TV, apps an Apple TV, np
  music, lib / list / item / queue / rooms Music Assistant, lights some lights, cams / cam cameras or a doorbell, door
  a doorbell, house two rooms). Every way into such a screen (NEAR, WARM_SCREENS, PREDICT_TO, VIA, MENU, POWER, the
  house scenes' `screen`, pickup) is filtered, so no key leads to a screen that does not exist. `config.js` gives the
  missing parts an inert shape (DOORBELL with `ring: null`, APPLE_TV with no entities and provider `none`) and `HAS`
  says what is there.
- **Home from config** (`home: { rows, ch }`). `rows`: up to 5 of tv, music, library, lights, cameras, rooms, each a
  name or `{ row, label, icon }` (icon: a glyph of `tools/fw/glyphs.mjs`; picture icons without `native` fall back to
  the row's own when icons.js has no such picture). Left out: every row the house has, in the old order. With
  `native` the rows are 72 px from y 152 in the listed order; without it the TV (or the first row) is the wide place
  with its power button and the others are 2 x 2 tiles. `src/ui/layout.js` computes the places and the focus stops
  once (hero, rows, the four scene places when any room has a scene row); the parents of TV / Now playing / Library /
  Lights / Cameras / Rooms, PREDICT_TO and the scene stops' twins (`instantOf`) come from it (`stopOf(kind)`,
  `sceneStop0`). The owner's rows (tv, music, library, lights, cameras) give exactly the old layout.
- **Home's code** moved to `src/ui/home.js` (`homeScreen(kit)`: ui.js hands it the drawing helpers and state it uses;
  it returns the screen and the hero helpers ui.js still needs). The rest of ui.js is unsplit (see the plan).
- **Labels.** `apple_tv.name` (default "Apple TV") and `tv.name` (default "TV"); `TV_NAME` is the one the screens say
  ("Apple TV remote", "Back and Menu: Apple TV", the TV screen's title). The TV screen without an Apple TV shows power,
  the picture, transport and no app buttons; its keys go to `tv.keys` by `tv.routes` (Phase 2).
- **No music:** no Music row, no Now playing; Home's hero is the lights (the `evening` look) whenever the TV is off;
  PLAY / NEXT / PREV do nothing, VOL only reaches the TV's own keys; the music actions answer "no music in the config".
- **Several rooms** (`rooms:` instead of `room:`): each room has its name, lights, scenes, scene_light, all_off,
  home_scene_row and speaker (`music: { player }` or `{ entity }`), inheriting the top-level ones it leaves out. The TV,
  Apple TV, cameras, doorbell, house scenes and IR are the house's. `config.js` `useRoom(i)` changes the room's exports
  in place (LIGHTS, SCENES, ALL_OFF, HOME_SCENE_ROW, MUSIC.player / name, ROOM; ESM live bindings for SCENE_LIGHT and
  ROOM_INDEX), so every reader follows without a new import; controller `setRoom(i)` also resets light steps, re-reads
  the MA queue and redraws. The layout is sized by the room with the most lights and scenes (LIGHTS_MAX,
  SCENES_MAX), so moving between rooms never changes gui_xml (the layout number stays). The move is local state, not
  a house action: it runs in dry-run too and calls nothing. Ways to move: the Rooms screen (internal name `house`,
  Home's row `rooms`; OK = that room, then Home), and with `home.ch: rooms` CH+ / CH- on Home (the TV's own CH while it
  is the hero, as before). With several rooms Home's header names the room instead of the date. One room behaves
  exactly as before. The current room is kept over a restart in `data/brain/room` (§13; before Phase 4, the first room).
- **providers.music: ha** (`src/providers/ha_music.js`). Reads: the room's media_player as a Music Assistant-shaped
  player (`haPlayer`): title (`media_title`), artist (`media_artist`, else `media_album_artist`), album
  (`media_album_name`), cover (`entity_picture` through our `/img/ent/` proxy), progress (`media_position`,
  `media_duration`, `media_position_updated_at`), playing / paused / idle, volume (`volume_level`) and mute
  (`is_volume_muted`). Commands: play, pause, play_pause, next / previous track, volume_set (VOL+ / VOL- step), mute,
  select_source. Not there: the library, the queue, shuffle / repeat, grouping speakers and moving the music (the
  Library, Queue and Speakers screens and the np pills are left out; those actions reject with "not with
  providers.music ha"). "Pause everything" pauses every room's media_player that plays. Music Assistant is not started.
- **Checks** (settings.js, by path): room vs rooms ("give either room ... or rooms ..., not both", "room: missing"),
  duplicate room names, a room's speaker missing for its provider (`rooms[1].music.entity: missing`), the wrong kind
  of id (`music.player: a Music Assistant id; with providers.music ha give music.entity`), music.rooms / downstairs with
  provider ha, a room speaker without a music section, house-scene steps that need a missing part (`atv.app` an Apple
  TV, `music.resume` Music Assistant, `music.pause.all` music, `tv` a TV) and screens that do not exist, `home.rows`
  needing a part ("cameras" needs cameras) or listed twice, `home.ch: rooms` with one room, glyph names, routes naming
  a missing part. `tv.routes` defaults follow what the house has (apple_tv, else tv with keys, else none; volume music
  with music; power the TV's entity when it has no keys).
- **Tests:** two more made-up houses, `test/configs/two-rooms-ha-music.yaml` (two rooms, a TV with an Android TV
  remote and no Apple TV, music through HA, no cameras, home.ch rooms) and `test/configs/minimal-lights.yaml` (one
  room, lights and scenes only): snapshot suites `two-rooms` (plus a variant on its second room, `SNAP_ROOM=1`) and
  `minimal` (baselines `test/snapshots-two-rooms/`, `test/snapshots-minimal/`), routing tests (every key and action;
  the Rooms screen and CH between rooms; the HA music calls; nothing but HA called), settings tests for the new
  checks. This house's snapshots and routing table are unchanged, and so are the example's and the Samsung house's.

## 13. The setup page (Phase 4 of the generic release, 20 Dec)

`http://<server>:<port>/admin/` on the simulator's server (same bind, same port). Backend `src/admin/`, page `admin/`
(plain HTML, CSS and JS; Moonlit, docs/STYLE.md; Geist / Bricolage and Lucide from the project).

- **Views.** Status (brain mode, last poll and its address, firmware offered and last downloaded from
  `data/brain/fw-served.json`, HA and MA connected, the radio switch and (23 Dec) the remote's settings (dock mode,
  camera picture, theme: as Settings on the remote), reload the remote = touch
  `data/brain/reload-now`). Config (one tab per section, forms generated from `settings.js` `describeSchema()`, entity
  pickers by domain, MA player picker, a raw YAML tab; every change is checked by the server and problems are shown by
  path). Home screen (rows: order, show / hide, label, glyph; the scene row; a preview drawn from the unsaved config,
  night / day, per room). Pair a remote (the steps of §8e, one button that sends overrideBrainHost, and "remote seen at
  10:42 from 1.2.3.4" from `brainStatus().seen`). Log (the end of `data/brain/remote.log`, cleaned).
- **Apply.** Save = check by schema, then a child-process load of config.js, then `config.yaml.bak-<time>` (mode 600,
  newest ten kept), then a temp file at mode 600 renamed over. The running server keeps the old config until a
  restart: with `NEEO_SUPERVISED=1` the page offers "Restart to apply" (touch reload-now, exit 75, Docker's restart
  brings it back); without it, it says to restart by hand.
- **Room memory.** `data/brain/room` holds the current room's name (`src/roommem.js`); the controller starts there,
  else in the first room.

### Security design

- **Login.** `NEEO_ADMIN_TOKEN` (16+ characters) from the environment. None or too short: every admin API answers 403
  and the page says how to enable it; there is no fallback without auth. The token is compared in constant time
  (sha256 digests, `timingSafeEqual`). Logins: 5 a minute per address.
- **Session.** Cookie `neeo_admin=v1.<expiry>.<HMAC>`, `HttpOnly; SameSite=Strict; Path=/admin`, 12 hours, `Secure`
  behind HTTPS. Its key is derived from the token, so it is not the token and changing the token ends every session.
- **CSRF.** Every POST must carry an Origin whose host is the request's Host (or `X-Forwarded-Host`, or one of
  `NEEO_ADMIN_ORIGIN`); no Origin = refused. Bodies must be `application/json` (no simple-form CSRF), 8 KB (256 KB for
  the config).
- **Input and output.** No request names a file: the page's three files come from a fixed map, the config path is the
  server's own. Entity domains are `^[a-z_]{2,32}$`; brain and server addresses must be IPv4. The page builds DOM with
  `textContent` only (no HTML from data); strict CSP (`script-src 'self'`, `frame-ancestors 'none'`), nosniff,
  no-referrer, no-store.
- **No secrets out.** Entities return id and name only (attributes can hold `?token=` picture URLs). The preview drops
  picture sources. Every JSON answer is checked against the known secret values (env vars named like
  `*TOKEN|*PASSWORD|*SECRET|*_KEY|*CREDENTIALS`, the image key) and is refused with a 500 if one appears. The log
  view drops every line with XML (gui_xml captures hold the Wi-Fi password) and masks airkeys, tokens, passwords,
  auth headers and the known secret values.
- **The brain.** Only the pairing button contacts a brain, only on a press, at most once every 3 s, to an IPv4
  address the user typed, and it is logged.
- **`/api/action` (the simulator's), decision: not changed; proposal.** It can change the house, but so can the
  remote's own unauthenticated channels (UDP 3201, `:3000/shorturl`), and the owner's dev workflow drives it from the dev
  box. Requiring the admin login would add friction without closing the house to the LAN. What is worth doing: its
  body parser accepts any content type, so a web page on any site could POST to it from a browser on the LAN
  (`no-cors`, text/plain). Proposal: refuse a POST whose Origin is present and is not this server (tools and curl send
  none and stay allowed), and an opt-in `NEEO_SIM_LOCKED=1` that puts `/sim/` and `/api/*` behind the admin login for
  installs that want it. `/api/screen` and `/api/events` show the house's state read-only.
- **Open.** tools/deploy-nas copies dev's `data/config.yaml` to the NAS on every deploy, so a change made in prod's
  setup page is overwritten by the next deploy. Either dev stays the source (and prod's page is for status and
  pairing), or deploy-nas stops copying when prod's file is newer.
- **Tests** (`test/admin.test.mjs`, offline: fakes for HA, the brain and the restart): disabled without a token, 401
  on a wrong or forged cookie, expiry, Origin / content type / size / rate limit, a bad config refused by path with
  nothing written, a good save (backup, mode 600, comments kept, no secret in answers), the secret guard, restart only
  when supervised, entities (live states and the REST fallback, ids and names only), the pairing URL (sent to a fake
  only; bad addresses never sent), log cleaning, the preview's row order, and the room memory (unit and a controller
  start in a scratch tree).

### 2026-12-23: the viewer replaces the simulator

- **Why.** The simulator (`/sim/`) drew `src/screens.js`'s early models, not what the remote gets, so it looked
  different and new screens never showed in it. `/admin/viewer/` draws what this server sends the remote: the same
  gui_xml (`brain.js viewerGui`, built from the brain's last gui_xml as `buildOursGui` builds the remote's) and the
  same guidata.
- **Its own session, ui.js unchanged.** `src/viewer/session.js` loads a second, private instance of `ui.js`,
  `nowplaying.js` and `ui/home.js` (a `node:module registerHooks` resolve hook adds `?neeoviewer=<n>` to those three
  when the importer carries it; Node 22.15 or newer). The house modules (config, ha, controller, MA, Apple TV, cards)
  are shared, so it sees the same house. Its screen, way back, pages, focus and optimistic values are its own; the
  real remote's are not moved. `buildOursGui(..., { ui })` builds the viewer's gui_xml with that instance, so the real
  instance's twin-action table is not rebuilt either.
- **Dry run.** The instance's `exec()` always has ui.js's dry hook set: each action is described (`src/viewer/explain.js`,
  e.g. "Home Assistant: light.turn_on light.x brightness_pct 100") and not run. Live (the page's switch, off on every
  load) clears the hook for that one call. Refused in a dry run because they change shared things outside `exec()`:
  `zzfw.radio`, `zzfw.dock`, Settings' `zzset.ok.<n>`, `zzrm.ok.<n>`, room-changing CH on Home; `zzpwlong` is never
  sent. The doorbell alert deadline and the data/brain files an action can write (search-recent, radio, dock-awake,
  dock-mode, dock-screen-hold, live-preset, theme-choice, fw-auto-confirmed, reload-now, theme-last, held-pictures)
  are put back after each dry action.
- **Drawing** (`admin/viewer/model.js`, plain code, tested in node; `paint.js` on a canvas): status bar 30 px, a
  screen's `<header>` under it, content under both; nested and Clone screens; live areas from `<screenContent>`;
  `[[vars]]` from the poll's `<element>` values (a `kp.<key>` preload is taken as the value); hidden; the firmware's
  text measure (glyph width, sp, kerning, a space = 2 sp) with the bitmap fonts read from a firmware image's ROMFS
  (`src/viewer/romfs.js`, served to the logged-in page only); an element lower than its font's rows is not drawn;
  pressed colours; popups take every touch and block ChangeScreen; keys with long press and repeat from
  keypadMapping. Cards come from `cards.js` and are decoded from 4ZL / JPEG to PNG on the server.
- **Not drawn yet / differs:** the battery and Wi-Fi icons are placeholders, the status bar clock is the browser's;
  the live camera stream (`livez`) shows its placeholder; no slide animation between screens; Grid screens are laid
  out approximately; the brain's own `active` area on screen `0` stays empty.
- **Retired:** `/sim/` (index, sim.js, sim.css), `/api/action`, `/api/screen`, `/api/popup`, `/api/events`,
  `/api/icons`. `sim/draw.js`, `screen.css` and the fonts stay for the setup page's Home preview, now served under
  `/admin/sim/`. `/` redirects to `/admin/viewer/`.
- **Tests:** `test/viewer.test.mjs` (render of Home, Lights, Now playing, About from the fake house, plain and native;
  every action id of the layout in a dry run with no HA call, no MA write, no write request, the real remote's
  screen, room, doorbell alert and data/brain files unchanged; the model's layout and text rules),
  `test/admin.test.mjs` (the viewer API needs the login, a POST the page's Origin).

### 2026-12-20: music search (built; not yet tried on the remote)

- **Screen `search`**, from a full-width "Search" button on Library (stop 8). T9 on a 3 x 4 keypad of native keys
  over every playable name the server already caches (`src/search.js`: build / match / rank, and the screen's state),
  then Music Assistant's `music/search` (read-only) 600 ms after the last key, with the letters the best library match
  spells. Plan and what differs from it: `docs/MUSIC-SEARCH-PLAN.md` ("As built").
- **No rebuild per key.** The typed line and the filter are header variables (`ksq`, `ksf`); each of the four result
  rows is always the same three elements (cover picture, title, line; an empty place is a see-through picture and
  empty texts), so a key only sends variables. `test/snapshot/render.mjs` types 4 8 3 and fails when a key changed
  the layout (`screens/search-typed.xml`).
- **Actions:** `zzs.k.<0-9>`, `zzs.del`, `zzs.clr`, `zzs.ok.<row>`, `zzs.add.<row>`, `zzs.filter` (the chip and MENU),
  `zzs.spell` (held OK on 0), `zzs.pgn` / `zzs.pgp` (CH), `zzs.back` (BACK: one key off, then back as `zzback`). OK on
  an artist, album or playlist opens the item screen by a server jump (the row's kind is known only on the server); a
  track or station plays and Now playing follows the same way. An empty result place sends the focus to the last
  filled row, else to the 2 key (`emptyStop`).
- **The item screen's BACK asks the server** now (`backVia: 'server'`), since Search opens it too.
- **gui_xml +42 kB** (16 focus copies; the house 182 -> 224 kB). Watch screen opening times after the reload.
- Real library (read-only check): 99 names indexed in 1 ms; `music/search` took 4.4 s ("Searching..." meanwhile).

## 14. Wi-Fi move and re-pairing (22 Dec)

- **Target network:** a 2.4 GHz WPA2-PSK SSID with PMF off, on the IoT VLAN (its name, passphrase variable and the
  network being retired: see the private house notes). DHCP reservations are by MAC, so the brain and the remote keep their addresses.
- **The brain's Wi-Fi lives in two files:** `/steady/neeo/system/wireless/neeo.conf` (wpa_supplicant) and
  `/steady/neeo/cp6/wifi.json` (what it hands the remote when pairing, plaintext). Changed by hand over SSH (the brain's
  SSH user, sudo), new network at priority 10 and the old one kept at priority 1 as a fallback; backups
  `*.bak-20261222`. Do not use the brain's `POST /v1/wifi/connect`: it replaces the whole config and deletes the
  saved credentials on any failure. The IoT gateway does not answer ping: check reachability with HTTP to the NAS.
- **`overrideBrainHost` is held in memory only** (`tempBrainHostOverride` in `/opt/cp6/cp6.js`): resend
  `curl http://<brain>:3000/projects/home/tr2/overrideBrainHost/<server>` after every brain restart and
  just before a pairing.
- **There is no Wi-Fi push:** the remote takes Wi-Fi details only when it pairs. Without a reset: make it lose the
  server (stop `neeo-brain` briefly) so it shows "Something went wrong", then CHANGE BRAIN, press the brain's top 1 s,
  PAIR. Pairing rewrites `/flash/appconfig.xml` only after the new Wi-Fi joins (decompile `0x080ef168`); only the
  pairing settings reset (sleep timeout back to 300).


## 15. Heating screen and the remote in Home Assistant (23 Dec; built, not yet on the remote or the broker)

- **Heating screen** (`src/ui/heating.js`, state in `src/climate.js`; internal name `heat`, actions `zzht.*`): config
  `heating` (left out: no screen; `heating: {}`: every `climate.*` Home Assistant has, by name; `zones: [{ id, name }]`
  for a list and order; `step` (default the entity's `target_temp_step`, else 0.5); `modes` (default heat, auto, off)).
  One row a zone, five a page (CH+ / CH-, DOWN past the last row): the card (OK: the next mode it supports), the target
  (`Off` when off), `Now 20.6`, and Heating / Idle / Off (`hvac_action` when the integration gives one; evohome gives
  none, so a zone in heat below its target by more than 0.2 is "Heating": a guess, not the boiler), the amber on-bar
  under the card while heating, and - / + (LEFT / RIGHT) when the entity takes a target (`supported_features` bit 1;
  evohome's controller entity has none). A step shows at once (optimistic, 8 s or until HA reports it); the
  `climate.set_temperature` call goes 1.2 s after the last step of a zone, so a held arrow is one call (evohome is a
  cloud API). Mode: `climate.set_hvac_mode`. The controller (`climate.temp:<id>:<t>`, `climate.mode:<id>:<mode>`) takes
  only a zone of the screen, a target within its min / max and a mode in its `hvac_modes`.
- **Room cards (24 Dec, the owner's pick "Big room cards").** A config naming 1 to 3 zones gets one large card a room
  (heights 380 / 316 / 206, one focus stop each; `HEAT_CARDS`, fixed at start, `GUI_LAYOUT` +32768 so a remote with the
  list's stops is asked to Reload): the thermometer, the name (Geist 22), `Mode: Heat` at the right, and a dial between
  the - / + discs. The dial is one picture (up to 232 x 232, RGB565 with `page`: 107 kB decoded, the 139 000 B class):
  a 270 degree ring on a 10 to 30 degree scale (wider when needed), filled up to the room's temperature (amber while
  heating, grey idle), the rest of the way to the target faint amber, a dot at the target; the target in Bricolage 58,
  "Heating" (amber, with a flame and a warm glow) or "Idle", and "Room 19.2°". Off: the ring alone, "Off", the head
  dimmed, no - / +. An amber bar at the card's left edge (set in place) while it heats. The target is in the picture
  (native fonts stop at 28 px and have no degree sign), so a step is a new dial: `aheadPics` sends the dials one step
  up and down of each card ahead, so the remote has the picture before the key. The dial's background is the card's
  colour cut to 5 bits a channel (#212021 dithered into a speckled lighter square otherwise; the viewer draws native
  colours at 8 bits, so it shows a faint square on the day theme that the remote's 16-bit screen does not have).
  More zones (or `heating: {}`) keep the list, redrawn: thermometer, name, "Heating - Room 19.2", the target in
  Bricolage 28, - / +, the amber bar at the left while heating.
- **24 Dec, two fixes from the owner's photo (v18):**
  - *Dark squares round - / +.* With `overdisc` the step button is the disc glyph on a button with no background,
    and such a button fills its box with the plain screen colour, not with what lies under it (16 Dec, overlay test A).
    On the page it hardly shows; on a card it is a dark 72 px square. `stepBtn(..., behind)` / `discBtn(..., behind)`:
    on a card (`overtext`, the cards and the native list) the box's background and pressed background are the card's
    colour (`c.surface`, the same native colour as `under()`'s card, so the same 16-bit value), square; the disc
    pressed is lighter there (`press`), since the darker pressed disc is the night card's own colour. The picture
    variant (without `overdisc`) gets the same native background. Lights and Speakers (on the page) are unchanged.
  - *The dial flickers on each step.* Two causes. (1) **Any guidata variable that changes redraws the whole screen**:
    `Scope::Set` (`0x0811A8E4`) sets the scope's changed byte when the value differs, and the render (`0x081195A0`)
    sees `Scope::HasChanged` (`0x0811A454`) and sets the full-redraw global `0x20002280`, so every widget repaints
    and all 800 rows are copied (as v15's live picture did; FIRMWARE-V16.md section 1). A preload (`kp.<var>`, `kn0`)
    is a variable too. No server change avoids one full redraw per visible change. (2) The step's picture was rarely on
    the remote: `ahead()` runs only 1.5 s after the last key, so a run of steps fetched a new 232 x 232 dial each step
    (9 kB, 107 648 B decoded) and took two answers (preload, then switch), two full redraws (prod 23 Dec 21:03:40:
    a new dial every 250 ms). Now the target has its own small picture over the dial (`numPic`, 168 x 46 at 232, 90 x 31
    at 136: the 32 768 B class), the very same drawing as the dial cut to a box inside the ring and its dot (cards.js
    `cut`: the ops drawn at the dial's size and the part extracted, so the pixels are identical, the corner on a
    multiple of 4 for `dither`; drawn moved instead, the glow came out a level apart and the 16-bit cut made it a step).
    A step changes only that picture; the dial keeps the view of the first step (`frozen`) until the step is sent
    (1.2 s after the last), then its dot and line follow once. `ahead()` sends the numbers 1 to 5 steps either way,
    nearest first, and the dials one step either way. So a step is one variable set to a picture the remote has:
    one answer, one full redraw, nothing fetched or decoded, no new layout. Before its picture arrives (first visit)
    the number's place shows the card's colour (its native background), not the plain screen colour.
  - Not proven on the device. What to look for: holding + shows the number counting with no flicker of the ring;
    the dot moves about a second after letting go. If the screen still flickers on each step, it is the full redraw
    itself, and the fix is firmware (a variable change invalidating only the widgets bound to it). Design (built
    in v20 as `varLocal`, option word `varlocal`, not installed: FIRMWARE-V20.md): FIRMWARE-V19.md section 7: on layer 1 every widget is drawn every frame anyway, so a variable change
    needs no full redraw there (`varLocal`), and the dial can then be one picture swapped per step. No Reload: gui_xml
    is unchanged (snapshots); the screen's live area is sent again once, with the number's element in it.
- **The heating icon is a thermometer everywhere** (Home's row, the cards, the list; the owner: no sun): natively the
  stock `smallsymbol` glyph `#e032` (Lucide's thermometer in the patched firmware's redraw; ico28 has none, so `gb`
  maps the name `thermometer` to it), in pictures Lucide's `thermometer`; Lucide's `flame` marks heating in the dial.
- **Home**: row `heating` (thermometer, above). The
  default rows take it only when there is space (five at most: rooms, then heating are left out first), so a house with
  tv music library lights cameras (this one) must list it in `home.rows` to get it. Its line: "2 heating" (lit) or
  "12 zones, idle". gui_xml +10 kB; `GUI_LAYOUT` +16384 with a heating section (the remote is told to reload).
- Live check (read only, 23 Dec): this house's 12 climate entities (evohome zones, the controller, the air conditioner)
  rendered from saved states: 3 pages, names from HA, the AC (off, no target) without - / +.
- **The remote in Home Assistant** (`src/hasensors.js`): MQTT discovery, one device "NEEO Remote" (`neeo_<10 hex of
  sha256(serial)>`, `neeo_remote` until the remote's first start with a serial is seen; the old id's entities are then
  removed; kept in `data/brain/ha-sensors.json`). Entities: Awake, Last seen (timestamp, at most once a minute), Last
  key press, Last action (`zz...` ids; screen reports `zzon` / `zzleave` are keys but not actions), Screen (follows the
  remote's own availability: online while polls come, offline 60 s after the last), Picked up (ON after a 50 s gap,
  `off_delay` 30, not retained), Docked (inferred: polls under 5 s apart and no key for 2 minutes, as ui.js dockedNow,
  or fwauto's docked; unknown while asleep with dock-awake off), Firmware (`v16 (0.54.16)`, also the device's
  sw_version), Backlight (the last "Setting Brightness from X to Y" of a log upload: rare, so it appears late).
  Firmware v18's poll fields go in through `remoteFeed.values({ battery, charging, light_1, light_2, rssi, docked })`:
  their entities appear with the first value. Bridge availability `neeo/remote/bridge` (LWT offline).
- **Never in the remote's way:** brain.js `handle` notes guidata polls, `/shorturl/zz...` and the boot's serial before any
  pass-on (so prod sees the remote also while it relays to dev), `onUdp` the actions; the feed only stores values. A
  timer publishes (QoS 0, retained states, one round a second at most, nothing queued while the broker is away,
  everything again on reconnect, backoff 5 s doubling to 5 min).
- **Where it runs:** broker `MQTT_HOST` / `MQTT_PORT` (1883), login `Z2M_USERNAME` / `Z2M_PASSWORD` (as
  ha-dash; `tools/deploy-nas` now copies them into `neeo.env` when set). On in the container (`NODE_ENV=production`) or
  with `NEEO_HA_SENSORS=1`; `NEEO_HA_SENSORS=0` or `ha_sensors.enabled: false` off. The dev box stays quiet by default:
  two publishers would overwrite each other's retained states. Config `ha_sensors { enabled, prefix (neeo),
  discovery_prefix (homeassistant) }`. Checked 23 Dec: the login connects to the broker (connect only, nothing
  published).
- **Flows are Home Assistant's** (the owner, 23 Dec: "a button just executes something in HA"). Two ways:
  - `{ do: ha, service, entity }` scene steps, from an allow-list (`HA_STEP_SERVICES` in `src/settings.js`, checked at
    load and again in controller.js `housePlan`): scene.turn_on, script.turn_on, **automation.trigger, button.press,
    input_button.press** (new), light.turn_on / turn_off, switch.turn_on / turn_off, media_player.media_pause. Never
    any service. (`tv.keys.map` full actions have no list: they are the house's own TV remote commands, as before.)
  - **Events**: `{ do: event, name }` as a step, `event: name` on a house scene (with no steps that is all it does,
    so a Home row / scene row entry can be just a trigger), or `tv.keys.map.<key>: { event: name }` for a hardware key
    routed to the TV's keys. Names: `[a-z0-9_]{1,40}`. Each name is an MQTT device trigger of the "NEEO Remote" device
    (`homeassistant/device_automation/neeo_<id>/<name>/config`, retained: `automation_type trigger`, `type
    button_short_press`, `subtype <name>`, `topic neeo/remote/event/<name>`, `payload press`), so HA's automation
    editor offers "NEEO Remote <name> pressed" (the wording is HA's, from the type). A press publishes `press` there,
    not retained. A name that leaves the config is removed: the publisher subscribes to its own
    `device_automation/neeo_<id>/+/config` and empties any retained one not in the config (also those of an older run);
    `setEvents()` does it live. A new device id moves them. With MQTT off (no login, not in the container,
    `ha_sensors.enabled: false`) the first press logs "event X went nowhere" once; with the broker away each press is
    logged as not sent (QoS 0, nothing queued: a press later would surprise).

### 2026-12-23: the designer (phase 1)

- `docs/DESIGNER.md` has the model and the decisions. In short: everything stays in the config; new fields are all
  optional with today's behaviour as the default (`keys.home`, scene `delay` / `builtin` / `music.play` /
  `music.group` steps and `on_error`, `remote.dock_screen` parts / weather / clock / date / camera, `cameras[]` home /
  live / refresh_s, `doorbell.popup`, `music.groups` / `library` / `search` / `now_playing`).
- Home's keys: `src/ui/keymap.js` rewrites Home's key bindings only; the Apple TV screen keeps its own. Arrows and OK
  long press only; a long press moves the short one to release.
- `runPlan` splits a plan at its delay steps; chains still run side by side inside a phase; `on_error: stop` breaks
  after a phase with a failure.
- The preview runs `src/admin/designer-child.mjs` in a scratch copy of `src/` (clean env, network and processes
  stubbed, dry hook), and the page draws it with the viewer's renderer.
- `mergeYaml` now returns the old text when nothing changed (the yaml writer moved the comment columns).
- The snapshots under `test/snapshots-*` were recorded again for 5000934 (Home rows without a pressed colour).

