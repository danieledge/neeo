<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-readme-dark.png">
    <img src="assets/logo-readme-light.png" alt="NEEO Reborn" width="220">
  </picture>
</p>

# NEEO Reborn

[![Buy me a coffee](https://img.shields.io/badge/Buy%20me%20a%20coffee-support-FFDD00?logo=buymeacoffee&logoColor=000)](https://buymeacoffee.com/danedge)

## What is NEEO Reborn?

**The history.** NEEO was a Swiss start-up from Bern that made the NEEO remote and brain, a premium universal remote system. In February 2019 Control4 acquired NEEO (reported at $11 million cash plus about $4.6 million of assumed debt). NEEO's direct-to-consumer sales stopped, the NEEO team moved to work on Control4's own remotes, touch panels and keypads, and existing owners were promised support and an upgrade path to Control4. For owners the hardware became end-of-life: no new features, and an uncertain future for the app and cloud.

**What this project does.** It brings the TR2 remote back as a fast, good-looking living-room controller for Home Assistant, Music Assistant and an Apple TV, with no NEEO cloud, no NEEO app and no IR. This repo is the server that replaces the NEEO brain's software, plus everything learnt on the way about the remote, its protocol and its firmware.

> **Status:** in daily use in the author's house. The remote runs our own screens (Home, Now playing, Library, Queue, Speakers, Apple TV, Apps, Lights, Cameras, Doorbell, Heating, and Settings with the dock modes Screen, Awake and Sleep) and, optionally, a patched firmware (v1 to v20: icons, fonts, speed, a live camera picture, a docked screen). On v20 the live camera picture is full size (448 × 336) and steady; before v20 its steady size is 288 × 216. The menu that holding POWER opens is configurable. A designer on the setup page edits Home, scenes, keys, the POWER-hold menu and more without touching YAML. New here? Start with [docs/SETUP.md](docs/SETUP.md).

Sources: [CE Pro](https://www.cepro.com/news/control4_acquires_neeo_remote_control/), [Home Theater Review](https://hometheaterreview.com/control4-acquires-remote-maker-neeo), [Startupticker.ch](https://www.startupticker.ch/en/news/february-2019/control4-acquires-neeo).

## What's new

By firmware build, newest first. Each build needs the server version of the same day or later; the server keeps working with older builds and with stock firmware (features a build lacks are switched off). Full detail in the [changelog](#changelog).

**v20 (24 Dec)**
- **The live camera at full size, steady.** v20 hands each new frame to the screen instead of copying it, so the 448 × 336 picture no longer makes the whole screen wobble. Full size at full detail is now the default (about 1.6 frames a second, the remote's own pace); on v19 and earlier it is cut to 288 × 216 automatically.
- **A smoother Heating dial** (option word `varlocal`): pressing - / + changes the number without redrawing the whole screen.
- The camera shows a centred "Loading..." until its first frame, and Home's banner sky follows the time of day even when the page's theme has not reloaded yet.

**v19 (23 Dec)**
- **Camera picture presets** (Tiny, Smooth, Balanced, Sharp) on the remote's Settings and the setup page. Device tests showed the wobble follows the picture's size: 288 × 216 is the largest steady size before v20.
- The remote reports screen underruns to the server log, for diagnosis.
- Server side the same day: a redesigned **Settings** screen (Reload, Dock, Brain radio, Camera picture, Theme, Firmware, Problems, About), a configurable **POWER-hold menu**, the **Heating** cards, alerts for remote problems, and the setup guide and designer.

**v18 (23 Dec)**
- **The docked screen** (dock mode Screen): on its stand the remote stays on as a bedside clock with the date, weather, music or a camera; its brightness follows the room.

**v17 (23 Dec)**
- **Move the remote to another Wi-Fi network** from the setup page (Status > Remote Wi-Fi), without the original brain.

**v16 (22 Dec)**
- **The live camera picture** (with v15) redraws only itself, so the rest of the screen stays still while it updates.

## The screens

Drawn by the setup page's viewer from the example config (`config.example.yaml`) with made-up music, rooms and cameras, offline, on firmware v19; the camera pictures are placeholders. The night theme unless marked.

<table>
  <tr><td align="center"><img src="assets/screens/home-night.png" alt="Home" width="180"><br><sub>Home</sub></td><td align="center"><img src="assets/screens/now-playing-night.png" alt="Now playing" width="180"><br><sub>Now playing</sub></td><td align="center"><img src="assets/screens/library-night.png" alt="Library" width="180"><br><sub>Library</sub></td><td align="center"><img src="assets/screens/lights-night.png" alt="Lights" width="180"><br><sub>Lights</sub></td></tr>
  <tr><td align="center"><img src="assets/screens/heating-night.png" alt="Heating" width="180"><br><sub>Heating</sub></td><td align="center"><img src="assets/screens/cameras-night.png" alt="Cameras" width="180"><br><sub>Cameras</sub></td><td align="center"><img src="assets/screens/apple-tv-night.png" alt="Apple TV" width="180"><br><sub>Apple TV</sub></td><td align="center"><img src="assets/screens/settings-night.png" alt="Settings" width="180"><br><sub>Settings</sub></td></tr>
  <tr><td align="center"><img src="assets/screens/power-menu-night.png" alt="POWER held, with the example power_menu" width="180"><br><sub>POWER held (example <code>power_menu</code>)</sub></td><td align="center"><img src="assets/screens/home-day.png" alt="Home, day theme" width="180"><br><sub>Home, day theme</sub></td><td align="center"><img src="assets/screens/now-playing-day.png" alt="Now playing, day" width="180"><br><sub>Now playing, day</sub></td><td align="center"><img src="assets/screens/lights-day.png" alt="Lights, day" width="180"><br><sub>Lights, day</sub></td></tr>
</table>

## How it works

The remote is not a browser. It is a microcontroller (STM32 + eCos) that draws its screens natively from an XML description (`gui_xml`) fetched from "its brain" over Wi-Fi, polls live values (`guidata_xml`), and reports taps and hardware keys back as short actions (HTTP `/shorturl/<id>` or UDP 3201).

So we tell the remote that **this server is its brain**, and serve our own `gui_xml`: native text and icons where possible, small pre-rendered pictures (in the remote's own 4ZL format, or baseline JPEG) only for cover art and camera stills, each sent at the exact size it is drawn.

```
 TR2 remote  ──Wi-Fi──▶  this server (Node)  ──▶  Home Assistant, Music Assistant, Apple TV (pyatv bridge)
     ▲
     └──6LoWPAN radio──  original NEEO brain   (pairing and firmware files only, see below)
```

The custom-brain idea was first reverse-engineered in [sbaechler/neeo-custom-brain](https://github.com/sbaechler/neeo-custom-brain).

## What the original brain hardware is still needed for

The brain's software is fully replaced: screens, images, key presses, live updates and every action go between the remote and this server over Wi-Fi. The brain box itself is kept for the one thing nothing else in the house has: its **802.15.4 / 6LoWPAN radio** (NXP JN5168).

| Job | Brain needed? | Why |
|---|---|---|
| Everyday use (screens, keys, music, TV, lights, cameras) | **No** | All Wi-Fi, remote ↔ this server. |
| **Pairing** (first set-up, after a remote reset, or a changed Wi-Fi password) | **Yes** | The remote only learns the Wi-Fi details and its brain's address over the radio. We point it at this server with the brain's `overrideBrainHost`, and it keeps that until it pairs again. |
| **Firmware updates** (stock, or our patched builds) | **Yes, as the source of the stock files** | The remote downloads firmware from its brain. This server serves the patched app image, but takes the manifest and the recovery and bootloader images from the brain and checks them byte for byte, so those two are always the genuine stock files. |
| **Airkey check** | Relayed | The brain holds the radio network key; this server relays its answer. |
| Instant push (e.g. doorbell while idle) | Optional | The brain can send a radio push (`testpushaction`) to a remote that is awake. A sleeping remote switches its radio off, so we mostly rely on fast Wi-Fi polling instead. |
| NEEO app / cloud | No | Gone, and not used. |

**Could it be retired?** Yes, if you accept that pairing again means plugging it back in. Power draw is low, so we keep it on as the radio and firmware source. Our brain is rooted (DustBuilder image) so it can be inspected read-only; this server never writes to it.

## Firmware patches

The remote's firmware image has a checksum but no signature, and its read-only filesystem (ROMFS) holds the fonts and icons. We build patched app images from your own brain's stock one. Builds v1 to v9 keep the stock version string (0.53.8); **from v10 each build has its own** (`0.54.N`), which is what lets the remote install a new build by itself while it sits on its dock. Details per build in `docs/FIRMWARE-V<n>.md`.

| Build | What it adds |
|---|---|
| v1 | Stock icons redrawn as [Lucide](https://lucide.dev) at the same code points; new fonts (Geist, Bricolage Grotesque) and icon fonts. The option word `native` needs v2 or later |
| v2 | App logos (Netflix, YouTube, ...) and round-button discs as glyphs, so they never need downloading |
| v3 | Five small code changes for speed: no 300 ms pause between picture downloads, faster first poll, faster reconnect ([docs/FIRMWARE-V3.md](docs/FIRMWARE-V3.md)) |
| v4 | See-through native widgets (`heroart`, `onepic`, `npart`) |
| v5 | Wi-Fi power policy LOW_LATENCY |
| v6 | Three more icons |
| v7 | The JN radio keepalive resets only while the radio is on: the **Brain radio** switch matters from here (without the hardware brain, switch it off) |
| v8 | Reachable on the dock (about one poll a second): the dock mode **Awake** |
| v9 | The NEEO Reborn logo at start-up |
| v10 | Its own version string: **installs itself on the dock** (`data/brain/fw-patch` names the build; on a new install each build waits for **Install vN** on Status) |
| v11 to v13 | A 200 ms tick, quicker pictures, no RSSI redraws, a smaller start-up logo |
| v14 | An update that does not need the picture slots (the normal dock route works for the next builds) |
| v15, v16 | The **live camera picture** (needs `UNIFI_PROTECT_*`, `remote.address`, ffmpeg) and its redraw alone |
| v17 | **Wi-Fi move** from the setup page (Status > Remote Wi-Fi), without the brain |
| v18 | The **docked screen** (`remote.dock_screen`, the dock mode **Screen**): the LCD stays on, brightness follows the room |
| v19 | The screen **jolt** made visible (each LTDC underrun uploaded) and a DMA2D gap (`remote.live.dma2d_gap`, `dmagap=`) so the panel's scan-out is not starved. Tested on the remote: the gap did not stop the live picture's wobble, a smaller picture did (see the changelog, 23 Dec) |
| v20 | The live frame **swapped in, not copied**: the full-size (448 × 336) camera picture is steady (on v19 a 304 × 228 picture was steady and 312 × 232 wobbled: where the frame sits in memory, not how long the copy takes). And `varLocal`, a variable change without the full redraw (option word `varlocal`), for the Heating dial. Installed 24 Dec: [docs/FIRMWARE-V20.md](docs/FIRMWARE-V20.md) |

**Safety:** the bootloader and recovery images are never changed or served from anywhere but the brain. Every request re-checks the version, checksums and recovery/bootloader bytes against the brain, and on any mismatch the server refuses and relays stock firmware instead (`src/fwpatch.js`, tested in `test/`). Installing is the bootloader menu's OK (hold POWER 15 s, then POWER + MUTE, then OK), which runs before the app, so stock can always be put back the same way.

**No firmware is distributed here.** The build tools (`tools/fw/`) patch the stock image that your own brain serves; the images, the extracted ROMFS and the stock glyphs stay out of the repo. Use at your own risk.

### How to upgrade the firmware

From v10 on, a new build installs over Wi-Fi. Your first patched build goes on by hand (see Recovery below).

1. Name the build in `data/brain/fw-patch` (for example `v20`). Open the setup page's **Status**.
2. Press **Install v20**.
3. Then do one of these:
   - leave the remote on its stand for a few minutes, or
   - turn it off and on: hold POWER, choose **Turn off the remote**, then press POWER to start it. This works for 30 minutes after you press Install.
4. The remote shows **Preparing firmware upgrade**, then the NEEO logo. It restarts by itself. This takes about 2 minutes. Leave it alone until then.
5. Status then shows **Running: v20**. It worked.

Status says which step the install is at: waiting for the remote, installing, done, or failed and why.

**If nothing happens:** look at Status. If it says *waiting*, put the remote on its stand and do not touch it, or turn it off and on again. If it says *failed*, read the reason, press Install again and turn the remote off and on. If it fails twice, use Recovery.

**Asking first:** a new install asks before each build (`data/brain/fw-auto` = `ask`, the default for a fresh data folder). The switch "Install firmware by itself" on Status (`on`) installs new builds on the stand without asking; `off` stops it. Building the images: [tools/fw/README.md](tools/fw/README.md).

### Recovery

- **Go back to stock:** name `stock` in `data/brain/fw-patch` and install it the same way.
- **The bootloader menu** (for the first patched build, or when the remote will not start): hold POWER for 15 seconds until it turns off. Then press POWER and MUTE together, then OK. The remote installs the build named in `fw-patch`. **Never press MENU there: it erases the remote (factory reset).**

## Docs

| Doc | What |
|---|---|
| [docs/SETUP.md](docs/SETUP.md) | Start here: install, pair, mode, firmware, Wi-Fi, designer, in order |
| [docs/KNOWLEDGE.md](docs/KNOWLEDGE.md) | The author's project log: hardware, pairing, protocol, every finding and decision, round by round (it names his own network: yours differs) |
| [docs/DESIGNER.md](docs/DESIGNER.md) | The designer on the setup page and the config fields behind it |
| [docs/FIRMWARE-V10.md](docs/FIRMWARE-V10.md) ... [V20](docs/FIRMWARE-V20.md) | One page per patched build (V4 to V9 likewise); [V3](docs/FIRMWARE-V3.md) has the decompile findings |
| [docs/GENERIC-RELEASE-PLAN.md](docs/GENERIC-RELEASE-PLAN.md) | What making this usable in other houses took, and what is left |
| [docs/REMOTE-ASSETS.md](docs/REMOTE-ASSETS.md) | The remote's fonts, icons, image formats (4ZL, JPEG, PNG), gui_xml attributes, ROMFS, firmware install path |
| [docs/STYLE.md](docs/STYLE.md) | The Moonlit design system on the remote: type, colour, components, layout, key map |

## Layout

| Path | What |
|---|---|
| `src/settings.js`, `src/config.js` | The house config: the schema for `data/config.yaml` (every field, checked at start) and what the rest of the code reads from it |
| `src/brain.js`, `src/brainguard.js` | Brain emulation on :3000 and UDP :3201 (modes `relay`, `ours`, standalone), firmware serving, the relay loop guard |
| `src/ui.js`, `src/cards.js`, `src/fourzl.js` | Our interface on the remote: gui_xml screens, live guidata, pre-rendered cards in 4ZL |
| `src/ui/`, `src/providers/` | Screen parts; the Home Assistant, Music Assistant and Apple TV roles |
| `src/fwpatch.js`, `src/fwauto.js`, `src/fwfont.js` | Firmware patch gate, self-install on the dock, native font and glyph styles |
| `src/live.js`, `src/wifimove.js`, `src/dock.js`, `src/hasensors.js` | Live camera picture (v15), Wi-Fi move (v17), docked screen (v18), the remote as a Home Assistant device (MQTT) |
| `src/controller.js` | Live state and every action |
| `src/ha.js`, `src/ma.js`, `src/atv.js` | Home Assistant, Music Assistant and Apple TV (pyatv bridge) clients |
| `src/admin/`, `admin/`, `src/viewer/` | The setup page (server side, browser side) and the viewer |
| `tools/fw/` | Firmware tools: ROMFS and font packers, glyph redraw, builds and verifiers ([README](tools/fw/README.md)) |
| `tools/deploy-nas`, `tools/brain-switch` | **The author's own** dev box + Synology NAS scripts (promote HEAD to a container on the NAS; switch the remote between dev and prod). Optional: everything is an environment variable, see the header of each |
| `deploy/` | Dockerfile, `compose.yml`, `neeo.env.example`, the fonts the cards use |
| `test/` | `npm test` |

## Run

Needs **Node 22 or later** (the built-in WebSocket). Credentials come from the environment, never from the repo:

| Variable | For |
|---|---|
| `HA_URL`, `HA_TOKEN` | Home Assistant: its address (`http://192.0.2.10:8123`: an IP, because Alpine and Docker cannot always resolve `.local`) and a long-lived access token (your HA profile > Security) |
| `MA_URL`, `MA_TOKEN` | optional, Music Assistant: the server (`http://host:8095`) and a token (Music Assistant settings > your user) |
| `ATV_BRIDGE_URL` | optional, the author's pyatv bridge for the Apple TV (`ha-dash/tools/appletv/atv_bridge.py`, not in this repo: without it the Apple TV goes through Home Assistant) |
| `NEEO_BRAIN_IP` | the hardware brain's address (or `brain.ip` in the config). Required unless standalone: it must not be this server's own address |
| `NEEO_PUBLIC_HOST`, `NEEO_PORT`, `NEEO_REMOTE_IP` | this server's address for picture URLs, the setup page's port (3210), the remote's fixed address (or the same in the config) |
| `MQTT_HOST`, `MQTT_PORT`, `MQTT_USERNAME`, `MQTT_PASSWORD` | optional: the remote as a Home Assistant device (MQTT discovery) and its events as device triggers. `MQTT_HOST` has no default; no login = an anonymous broker (`Z2M_USERNAME` / `Z2M_PASSWORD` are still read). It publishes wherever `MQTT_HOST` is set (and in the container); `NEEO_HA_SENSORS=0` turns it off. Two machines must not publish at once |
| `UNIFI_PROTECT_URL`, `UNIFI_PROTECT_USERNAME`, `UNIFI_PROTECT_PASSWORD`, `UNIFI_PROTECT_FINGERPRINT` | optional, the live camera picture (firmware v15+, `cameras[].live`, `remote.address`, `ffmpeg` installed). The fingerprint pins the console's certificate: `openssl s_client -connect <console>:443 </dev/null 2>/dev/null \| openssl x509 -noout -fingerprint -sha256`. Without it no login is tried (fail closed); Status says what is missing |
| `WIFI_*_SSID`, `WIFI_*_PASSWORD` | optional, the networks `remote.wifi` names (firmware v17) |
| `NEEO_STANDALONE=1` | standalone from the environment (cannot be switched off from the setup page) |

The house itself (entities, players, lights, cameras, scenes, addresses) goes in `data/config.yaml`. Without the file the
server starts with a one-room config (`room: { name: Lounge }`, written to `data/config.yaml`) and Status says so; fill it in on the
setup page, or copy `config.example.yaml`, which documents every field. The server checks the file at start and names any
field that is wrong. The `data/` folder must be writable by the user running the server (the start says who when it is not).

Flows are Home Assistant's: a scene button or a key can call one of a short list of Home Assistant actions
(`scene.turn_on`, `script.turn_on`, `automation.trigger`, `button.press`, `input_button.press`, lights, switches), or
press an **event**, which Home Assistant offers as a device trigger ("NEEO Remote film_night pressed") in its automation
editor (needs MQTT above; the setup page warns when you save an event with MQTT off). See `config.example.yaml` (house
scenes, `tv.keys.map`) and KNOWLEDGE §15.

```bash
npm install
npm start          # brain on :3000 + UDP 3201, setup page and viewer on :3210/admin/
npm test
```

Without Docker you also need: the fonts in `deploy/fonts/` installed for fontconfig (`mkdir -p ~/.local/share/fonts/neeo && cp deploy/fonts/*.ttf ~/.local/share/fonts/neeo/ && fc-cache -f`; otherwise the cards fall back to DejaVu), `ffmpeg` for the live camera picture (optional), and `ping` with raw-socket rights for the Firmware screen's Wi-Fi ping (optional).

### Docker

```bash
mkdir -p data && chown 1000:1000 data            # the folder must be writable by NEEO_UID:NEEO_GID (default 1000:1000)
# data/config.yaml is optional: without it the server writes a one-room one (or copy config.example.yaml there and edit it)
cp deploy/neeo.env.example neeo.env && chmod 600 neeo.env   # HA_URL, HA_TOKEN, NEEO_BRAIN_IP, NEEO_ADMIN_TOKEN, ...
docker compose -f deploy/compose.yml up -d --build
```

`neeo.env` must exist (`touch neeo.env` if you have nothing to put in it): Compose refuses to start without it. Host networking (the remote talks to the host's :3000 and UDP :3201). `NEEO_UID`, `NEEO_GID`, `NEEO_TZ` (default UTC), `NEEO_DATA` (default `./data`) and `NEEO_ENV_FILE` (default `./neeo.env`) are read from the shell or from `deploy/.env`. Set `NEEO_PUBLIC_HOST` in `neeo.env` (or `server.public_host` in the config) to the host's address as the remote reaches it.

### Modes

Where the remote's screens come from (Status > Mode, or the files `data/brain/mode` and `data/brain/standalone`):

| Mode | The remote gets | Needs |
|---|---|---|
| Relay | the hardware brain's own screens, through this server | `brain.ip` |
| Our screens (`mode` = `ours`) | our screens, built on the brain's interface, still through the brain | `brain.ip` |
| Standalone (`standalone` = `on`, or `NEEO_STANDALONE=1`) | our screens, no brain at all | the brain's interface captured first |

The order: **pair** (setup page > Pair a remote), run once in "Our screens" so the server keeps the brain's interface (`data/brain/last-brain-gui.xml`, `last-brain-guidata.xml`), then, if you want, standalone. Standalone without those two files answers 404, and Status says so. Pairing again always needs the brain.

### Option words

The newer screens are switched on by words in `data/brain/ui-options` (space or newline separated; create the file). Each is read only together with **`native`**, which needs patched firmware **v2 or later** (fonts and icons on the remote). `native scenes smartkeys doorbell` gives the scene row on Home and the Lights screen, house scenes, MUTE held and POWER held (Night, or your own buttons with `power_menu` / turn off), and the doorbell's quick replies; add `instant volbar heroart upnext neutral` for the rest of the author's set (`docs/KNOWLEDGE.md` lists each word; `heroart` and `onepic` need v4+, `overdisc` / `applogos` need v2). `native`, `doorbell`, `scenes`, `smartkeys`, `instant`, `volbar` and `neutral` are read when the server starts: restart, then Reload on the remote. The designer saves scenes and doorbell replies happily without the words; the setup page warns, because they then show nothing. **Defaults:** with no `data/brain/ui-options` file at all and a remote on firmware v2 or later (`data/brain/fw-running`), the server uses `native scenes smartkeys doorbell icons shapes jpeg rgb3 applogos overdisc fwv2 adaptive pickup heroart neutral volbar upnext` (src/defaults.js; left out: `warmup`, `predict`, `overtext`, `dither`, `fwinfo`). Restart once the firmware is known, so the words read at start apply. A file, even an empty one, replaces the defaults; stock firmware gets none (the older layout).

### Security, backups, updating

- The setup page is plain HTTP on port 3210 on every interface: the admin token and session cookie cross the LAN in the clear. Put a TLS reverse proxy in front and set `NEEO_ADMIN_ORIGIN`. The remote's own port :3000 (`/shorturl`) and UDP 3201 accept house actions from any host on the LAN without a login (the remote cannot send one): keep this server off untrusted networks.
- `data/` holds the brain's captured files, which contain your Wi-Fi password: back it up privately. To keep across an upgrade: `config.yaml`, `brain/` (`last-brain-*.xml`, `ui-options`, `mode`, `standalone`, `fw-*`), `firmware/`, `img-key`, `atv-*.json`. The setup page keeps the last ten config backups.
- Updating: `git pull`, `npm install`, restart (Docker: `docker compose -f deploy/compose.yml up -d --build`). Snapshot tests (`SNAP_UPDATE=1`) may need re-recording if the layout changed.

### Other settings the remote needs

- **Brain radio** (Status): firmware v7 and later only; with no `data/brain/radio` file it is on, or off when the server runs standalone (a file keeps what it says). Stock firmware has no such switch (its radio is always on) and the page greys it: it cannot be turned on there, and the server refuses that too. On v7+, turning it off may cost the radio doorbell push and the airkey path, so switch it on while the hardware brain is in use.
- **Install firmware by itself:** a new install asks for each build (Status: Install vN; Settings > Firmware on the remote only shows it: the remote's actions come over UDP, which anyone on the LAN can forge); see the firmware section.
- **Settings on the remote** (Home's gear): Reload; **Dock** Screen / Awake / Sleep (what the remote does on its dock: the docked screen of v18, dark but awake with Wi-Fi up (v8), or asleep as stock; kept in `data/brain/dock-mode`, default Screen when `remote.dock_screen.enabled` and v18, else Awake; a freeze after a wake from the docked screen holds Screen down to Awake until a press on the row clears it); **Brain radio**; **Camera picture** Tiny / Smooth / Balanced / Sharp (`data/brain/live-preset`, over `remote.live`; the `live…` option words still win); **Theme** Auto / Day / Night (`data/brain/theme-choice`); **Firmware** (up to date, or a build waiting for its Install); **Problems** (the last stall or crash, OK clears it); About. What the remote reads only with its layout (dock, radio, theme) says "on reload" until you press Reload. Status on the setup page has the same choices (Remote settings), and Home Assistant's remote device a **Dock mode** sensor.
- **The remote in Home Assistant (MQTT):** on wherever `MQTT_HOST` is set (and `ha_sensors.enabled` is not false, `NEEO_HA_SENSORS` not `0`).

### The setup page

`http://<server>:3210/admin/`: status (the mode control, the remote's last poll, firmware, Home Assistant, Music
Assistant, MQTT and the live camera, and why any of them is off; the radio switch, the dock mode, camera picture and theme as on the remote's Settings; reload the remote), the config as forms with entity pickers (plus a raw YAML
tab), the **Designer** for Home, scenes and keys, the pairing steps, and the log. It is off until you give it a token:

| Variable | For |
|---|---|
| `NEEO_ADMIN_TOKEN` | the page's password, at least 16 characters (`openssl rand -hex 24`). Not set: the page is off and says so |
| `NEEO_SUPERVISED=1` | set when something restarts the server when it exits (Docker `restart:`, systemd). The page can then apply a saved config by restarting; without it, it asks you to restart by hand |
| `NEEO_ADMIN_ORIGIN` | only behind a reverse proxy that rewrites the Host: the page's public origin(s), comma-separated, e.g. `https://neeo.example.lan` |

A save is checked by the same schema as at start (problems are shown by field), the old file is kept as
`config.yaml.bak-<time>` (the last ten), and the new one is written with mode 600. The page never shows a token,
airkey or Wi-Fi password, and the pairing button is the only thing on it that contacts a brain.

### The viewer

`http://<server>:3210/admin/viewer/` (also where `/` goes), behind the setup page's login: the remote as this server
draws it. It reads the same gui_xml and guidata the remote gets, from a session of its own (the real remote's screen,
way back and pages are not moved), and draws them at 480 x 800 with the remote's own bitmap fonts when a firmware
image is in `data/firmware/` (stand-in fonts otherwise). The 14 keys are on the page and on the keyboard (arrows,
Enter = OK, Esc = Back, H, M, P, + / -, 0, [ ]); hold a key for a long press, drag the screen sideways to slide.

Its actions are a dry run: the log says what each would send ("would Home Assistant: light.turn_on ...") and nothing
reaches the house. The **Live** switch sends them for real; it is off every time the page loads. A few actions are
never sent from the viewer in a dry run (the brain radio and dock switches, Settings' rows, moving the remote to another room), and
holding POWER is never sent at all.

The old simulator (`/sim/`) and its unauthenticated `/api/action` are gone.

### The designer

The setup page's **Designer** (`/admin/#designer`): Home's rows, the scene row, house scenes, Home's hardware keys,
the docked screen, cameras and the doorbell, speakers and groups, the Library and Now playing, each as a list of
widgets to reorder, add, remove and rename, with a glyph from the remote's own icon font and an action per button or
key (a built-in, a screen, a house scene, a Home Assistant event or a Home Assistant action). Entity, player and
music pickers are filled from Home Assistant and Music Assistant (read only). The preview is the remote's own drawing
of the unsaved config (a dry run: a press says what it would do). Problems show at their field; a save checks that
the file was not changed elsewhere, keeps a backup, and can be undone. See `docs/DESIGNER.md`.

## Changelog

All dates are 2026. Newest first; each date groups that day's commits by area.

### 24 December

- **Firmware:** upgrades start when they should. On the stand with the docked clock screen, the clock's picture every minute no longer counts as "the remote in use", so the install starts; keys, a live camera or a screen you open still hold it. The firmware files are checked as soon as you ask for a build, so the first restart after Install installs it (before, the check was still running and the restart went by). Install on Status now also works by turning the remote off and on, and Status says the step: waiting, installing, done or failed. The README has a short "How to upgrade the firmware" and a Recovery section.
- **Firmware:** v20 is installed on the remote. A server-only test on v19 first: a 304 × 228 picture was steady and 312 × 232 wobbled, so the wobble comes from where the frame sits in the remote's memory, not the copy's length. On v20, which swaps the frame in instead of copying it, 320 × 240 and the full 448 × 336 are steady.
- **Performance:** Smooth, the default camera preset, is now 448 × 336 at full detail on v20 (about 1.6 frames a second, limited by the remote's own decode and draw), and is cut to 288 × 216 on earlier builds. New test sizes `s304` and `s312`.
- **Screens:** the Heating dial can update its number without a full redraw (v20, option word `varlocal`).
- **Screens:** the live camera shows a centred "Loading..." until its first frame, in place of the firmware's "LIVE" at the left.
- **Screens:** Home's banner sky follows the sun, so after a night the morning banner is no longer the amber dusk while the page waits for its next reload.
- **Screens:** the white focus frame can have rounded corners (trial option word `roundfocus`, firmware v4 and later). The corners are built from the same solid bars as the sides, row by row, with a radius that keeps an even gap around the cards and the Home banner. A first try with the firmware's own rounded button frames came out grey at the corners, because those 1 px lines are antialiased.
- **Screens:** the light arrows always reach the ends: a light at 99% now goes up to 100%, and one at 1% goes down to Off. A level within 2% counted as already reached, so 99% stopped short. This is fixed in all three places that step a light: the Lights screen, a focused light row, and the instant feedback overlay.

### 23 December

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

### 22 December

- **Firmware:** v14 downloads the app image into one large slot, so later builds install by the normal dock route.
- **Firmware:** v15 adds the live camera picture (a picture address that keeps fetching new frames), and v16 repaints only the live picture on each frame instead of the whole screen.
- **Screens:** the Camera and Doorbell screens show a live picture on v15 or later (frozen after 2 minutes without a key, stills on older firmware), and the option word `nolive` turns it off without a restart.
- **Security:** the live picture fails closed: it is served only to the remote's fixed address, and the camera stream is read only from a console whose certificate is pinned.
- **Reliability:** the recovery-mode install offers the chosen build in every manifest, and About reports the firmware the remote is actually running.
- **Screens:** the Apple TV no longer gets a stray OK when its screen is opened from Home, and a speaker that Music Assistant re-creates under a new id is followed (`music.sonos_ids`).
- **Docs:** the v13 field result (a recovery install factory-resets the remote, which must pair again) and the Wi-Fi move design.

### 21 December

- **Firmware:** v9 shows the NEEO Reborn logo at start-up; v10 gives each build its own version string, so a build installs itself while the remote sleeps on its dock; v11 (a 200 ms tick, the first poll after a key at once), v12 (shorter picture and slide pauses, no Wi-Fi signal redraws) and v13 (a smaller start-up logo) make it quicker.
- **Firmware:** self-install fails closed (explicit offers only, files checked first, the remote pinned by its address and serial), installs at a genuine boot, and stops at the first memory failure; an install mode and a recovery offer cover the by-hand routes.
- **Performance:** pictures move off the event loop and are sent by priority, up to three at a time; screens and pictures are warmed ahead; opaque cards go at 2 or 3 bytes a pixel; slides between screens take 150 ms; live values are sent only when they change, and large answers are gzipped.
- **Performance:** every action keeps the remote polling fast while it runs; search no longer rebuilds the screen on each letter; play / pause no longer rebuilds its area.
- **Reliability:** a failed or slow action says so on the remote; Home Assistant and Music Assistant time-outs and reconnects are tuned; caches are bounded; state files are written whole; a clean stop, `/healthz` and a Docker health check; logs rotate by size; bad requests and failed sends no longer crash the server.
- **Screens:** About loses the Regulatory and Wi-Fi signal rows and labels the radio chip's version clearly; scenes run independent steps side by side and turn lights off in one call; the Home greeting's sun or moon follows the clock; wide TV stills sit on a plain dark frame.
- **Docs:** the NEEO Reborn logo in the README, and the MIT license.

### 20 December

- **Setup page and designer:** the house moves into `data/config.yaml` (checked against a schema at start), with an example config, snapshot tests and two made-up houses; screens a house lacks are not built.
- **Setup page and designer:** the setup page at `/admin/` (status, config forms, a Home editor, pairing, the log) behind `NEEO_ADMIN_TOKEN`, made for phones too.
- **Screens:** music search on the remote: a letter keypad with multi-tap, suggested words, recent picks, and Music Assistant's search after every letter.
- **Screens:** Settings gains Brain radio and Dock awake switches; About shows the NEEO Reborn logo; the Apple TV screen shows an opened app at once.
- **Firmware:** v8 keeps the remote reachable on its dock (about one poll a second), the dock mode Awake.
- **Security:** speaker actions accept only known speakers, and the simulator refuses requests from another origin.

### 19 December

- **Firmware:** v7 makes the brain radio switchable, so the remote can run without the hardware brain.
- **Reliability:** standalone mode (no hardware brain at all), a Docker container, a Home Assistant watchdog, a remote reload trigger, and the theme kept across restarts.
- **Screens:** the Home banner shows the greeting when idle and opens the TV or Now playing; MENU on Home opens the Apple TV screen.
- **Docs:** the plan for a generic release that works in other houses.

### 18 December

- **Screens:** a greeting banner on Home (good morning, afternoon or evening) with day and night skies, a redesigned volume card and track screen, and colour fixes for the remote's 16-bit screen.

### 17 December

- **Firmware:** v4 (see-through native widgets), v5 (a low-latency Wi-Fi power policy) and v6 (three more icons).
- **Screens:** adaptive Home, pick-up, doorbell quick replies, house scenes and smart keys; instant feedback, the volume card, Up next, preloading, and a Lights row with Bright, Relax and a pause for automations.
- **Reliability:** a crash guard that reloads a remote that has gone quiet, a few times an hour at most.

### 16 December

- **First release:** our own server replaces the NEEO brain's software, with native screens for music, the Apple TV, lights, cameras and the doorbell, live values, cover-art and camera pictures, and a browser simulator.
- **Firmware:** v1 (redrawn icons and new fonts), v2 (app logos and button discs as glyphs) and v3 (five small code changes for speed), with a gate that keeps the recovery and bootloader images byte for byte stock.
- **Docs:** the protocol, the remote's assets and the firmware findings.

## Credits

- [sbaechler/neeo-custom-brain](https://github.com/sbaechler/neeo-custom-brain) and [Ton-O/MetaBrain](https://github.com/Ton-O/MetaBrain) for the groundwork on the brain protocol.
- [Lucide](https://lucide.dev) icons (ISC), [Geist](https://vercel.com/font) and [Bricolage Grotesque](https://github.com/ateliertriay/bricolage) fonts (SIL OFL).
- NEEO is a trademark of its owners; this project is not affiliated with them. App names and logos belong to their owners.

If this helped you bring a NEEO back to life, you can [buy me a coffee](https://buymeacoffee.com/danedge).

## License

MIT, see [LICENSE](LICENSE). It covers this repo's own code and docs only: NEEO's firmware and files are not part of it and are never published here.
