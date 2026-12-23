<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-readme-dark.png">
    <img src="assets/logo-readme-light.png" alt="NEEO Reborn" width="220">
  </picture>
</p>

# NEEO Reborn

[![Buy me a coffee](https://img.shields.io/badge/Buy%20me%20a%20coffee-support-FFDD00?logo=buymeacoffee&logoColor=000)](https://buymeacoffee.com/danedge)

Turns the end-of-life NEEO remote (TR2) into a fast, good-looking living room controller for Home Assistant, Music Assistant and an Apple TV: something like a Spotify Car Thing on a stick. No NEEO cloud, no NEEO app, no IR.

This repo is the server that replaces the NEEO brain's software, plus everything learnt on the way about the remote, its protocol and its firmware.

> **Status:** in daily use in the author's house. The remote runs our own screens (Home, Now playing, Library, Queue, Speakers, Apple TV, Apps, Lights, Cameras, Doorbell, Heating) and, optionally, a patched firmware (v1 to v18: icons, fonts, speed, a live camera picture, a docked screen). A designer on the setup page edits Home, scenes, keys and more without touching YAML. New here? Start with [docs/SETUP.md](docs/SETUP.md).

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
| v19 | The screen **jolt** made visible (each LTDC underrun uploaded) and a DMA2D gap (`remote.live.dma2d_gap`, `dmagap=`) so the panel's scan-out is not starved. Installed 23 Dec |
| v20 | The live frame **swapped in, not copied** (no wobble at full size, to be proven) and `varLocal` (a variable change without the full redraw, option word `varlocal`). Built, not yet installed: [docs/FIRMWARE-V20.md](docs/FIRMWARE-V20.md) |

**Installing.** The first patched build is installed by hand from stock: hold POWER 15 s, then POWER and MUTE together, then OK (never MENU), with the build named in `data/brain/fw-patch`. From v10 on, the next builds install by themselves on the dock (the Status page shows what is waiting and why). **A new install asks first:** on a fresh data dir the server writes `data/brain/fw-auto` = `ask`, and each new build named in `fw-patch` waits until you press **Install vN** on Status; then it installs on the dock by itself. Switching "Install firmware by itself" on (`fw-auto` = `on`) drops the question; off (`off`) stops self-install. An install from before 23 Dec with no `fw-auto` file keeps installing without asking, as it did. Recovery: name `stock` in `fw-patch` (it installs the same way), or use the bootloader menu above. Building the images: [tools/fw/README.md](tools/fw/README.md).

**Safety:** the bootloader and recovery images are never changed or served from anywhere but the brain. Every request re-checks the version, checksums and recovery/bootloader bytes against the brain, and on any mismatch the server refuses and relays stock firmware instead (`src/fwpatch.js`, tested in `test/`). Installing is the bootloader menu's OK (hold POWER 15 s, then POWER + MUTE, then OK), which runs before the app, so stock can always be put back the same way.

**No firmware is distributed here.** The build tools (`tools/fw/`) patch the stock image that your own brain serves; the images, the extracted ROMFS and the stock glyphs stay out of the repo. Use at your own risk.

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
| `HA_URL`, `HA_TOKEN` | Home Assistant: its address (`http://192.168.1.10:8123`: an IP, because Alpine and Docker cannot always resolve `.local`) and a long-lived access token (your HA profile > Security) |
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

- The setup page is plain HTTP on 0.0.0.0:3210: the admin token and session cookie cross the LAN in the clear. Put a TLS reverse proxy in front and set `NEEO_ADMIN_ORIGIN`. The remote's own port :3000 (`/shorturl`) and UDP 3201 accept house actions from any host on the LAN without a login (the remote cannot send one): keep this server off untrusted networks.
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

## Credits

- [sbaechler/neeo-custom-brain](https://github.com/sbaechler/neeo-custom-brain) and [Ton-O/MetaBrain](https://github.com/Ton-O/MetaBrain) for the groundwork on the brain protocol.
- [Lucide](https://lucide.dev) icons (ISC), [Geist](https://vercel.com/font) and [Bricolage Grotesque](https://github.com/ateliertriay/bricolage) fonts (SIL OFL).
- NEEO is a trademark of its owners; this project is not affiliated with them. App names and logos belong to their owners.

If this helped you bring a NEEO back to life, you can [buy me a coffee](https://buymeacoffee.com/danedge).

## License

MIT, see [LICENSE](LICENSE). It covers this repo's own code and docs only: NEEO's firmware and files are not part of it and are never published here.
