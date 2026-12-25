# Reference

The details behind [GETTING-STARTED.md](GETTING-STARTED.md): where things are in the repo, every environment variable, Docker, the modes, the option words, security, and the setup page's tools.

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
| `tools/fw/` | Firmware tools: ROMFS and font packers, glyph redraw, builds and verifiers ([README](../tools/fw/README.md)) |
| `tools/deploy-nas`, `tools/brain-switch` | My own dev box and Synology NAS scripts (promote HEAD to a container on the NAS; switch the remote between dev and prod). Optional: everything is an environment variable, see the header of each |
| `deploy/` | Dockerfile, `compose.yml`, `neeo.env.example`, the fonts the cards use |
| `test/` | `npm test` |

## Running it

It needs Node 22 or later (for the built-in WebSocket). Credentials come from the environment, never from the repo:

| Variable | For |
|---|---|
| `HA_URL`, `HA_TOKEN` | Home Assistant: its address (`http://192.0.2.10:8123`; use an IP, because Alpine and Docker cannot always resolve `.local`) and a long-lived access token (your HA profile > Security) |
| `MA_URL`, `MA_TOKEN` | Optional. Music Assistant: the server (`http://host:8095`) and a token (Music Assistant settings > your user) |
| `ATV_BRIDGE_URL` | Optional. My pyatv bridge for the Apple TV (`ha-dash/tools/appletv/atv_bridge.py`, not in this repo). Without it the Apple TV goes through Home Assistant |
| `NEEO_BRAIN_IP` | The hardware brain's address (or `brain.ip` in the config). Required unless standalone. It must not be this server's own address |
| `NEEO_PUBLIC_HOST`, `NEEO_PORT`, `NEEO_REMOTE_IP` | This server's address for picture URLs, the setup page's port (3210), the remote's fixed address (or the same in the config) |
| `MQTT_HOST`, `MQTT_PORT`, `MQTT_USERNAME`, `MQTT_PASSWORD` | Optional. The remote as a Home Assistant device (MQTT discovery), and its events as device triggers. `MQTT_HOST` has no default. No login means an anonymous broker (`Z2M_USERNAME` / `Z2M_PASSWORD` are still read). It publishes wherever `MQTT_HOST` is set (and in the container); `NEEO_HA_SENSORS=0` turns it off. Two machines must not publish at once |
| `UNIFI_PROTECT_URL`, `UNIFI_PROTECT_USERNAME`, `UNIFI_PROTECT_PASSWORD`, `UNIFI_PROTECT_FINGERPRINT` | Optional. The live camera picture (firmware v15+, `cameras[].live`, `remote.address`, `ffmpeg` installed). The fingerprint pins the console's certificate: `openssl s_client -connect <console>:443 </dev/null 2>/dev/null \| openssl x509 -noout -fingerprint -sha256`. Without it no login is tried (fail closed), and Status says what is missing |
| `WIFI_*_SSID`, `WIFI_*_PASSWORD` | Optional. The networks `remote.wifi` names (firmware v17) |
| `NEEO_STANDALONE=1` | Standalone from the environment (then it cannot be switched off from the setup page) |

The house itself (entities, players, lights, cameras, scenes, addresses) goes in `data/config.yaml`. Without the file the server starts with a one-room config (`room: { name: Lounge }`, written to `data/config.yaml`) and Status says so. Fill it in on the setup page, or copy `config.example.yaml`, which documents every field. The server checks the file at start and names any field that is wrong. The `data/` folder must be writable by the user running the server (the start-up log says who when it is not).

Flows belong to Home Assistant. A scene button or a key can call one of a short list of Home Assistant actions (`scene.turn_on`, `script.turn_on`, `automation.trigger`, `button.press`, `input_button.press`, lights, switches), or press an event, which Home Assistant offers as a device trigger ("NEEO Remote film_night pressed") in its automation editor. Events need MQTT; the setup page warns when you save one with MQTT off. See `config.example.yaml` (house scenes, `tv.keys.map`) and KNOWLEDGE §15.

```bash
npm install
npm start          # brain on :3000 + UDP 3201, setup page and viewer on :3210/admin/
npm test
```

Without Docker you also need the fonts in `deploy/fonts/` installed for fontconfig (`mkdir -p ~/.local/share/fonts/neeo && cp deploy/fonts/*.ttf ~/.local/share/fonts/neeo/ && fc-cache -f`; otherwise the cards fall back to DejaVu). Optional: `ffmpeg` for the live camera picture, and `ping` with raw-socket rights for the Firmware screen's Wi-Fi ping.

## Docker

```bash
mkdir -p data && chown 1000:1000 data            # must be writable by NEEO_UID:NEEO_GID (default 1000:1000)
# data/config.yaml is optional: without it the server writes a one-room one (or copy config.example.yaml there and edit it)
cp deploy/neeo.env.example neeo.env && chmod 600 neeo.env   # HA_URL, HA_TOKEN, NEEO_BRAIN_IP, NEEO_ADMIN_TOKEN, ...
docker compose -f deploy/compose.yml up -d --build
```

`neeo.env` must exist (`touch neeo.env` if you have nothing to put in it), or Compose refuses to start. The container uses host networking, because the remote talks to the host's :3000 and UDP :3201. `NEEO_UID`, `NEEO_GID`, `NEEO_TZ` (default UTC), `NEEO_DATA` (default `./data`) and `NEEO_ENV_FILE` (default `./neeo.env`) are read from the shell or from `deploy/.env`. Set `NEEO_PUBLIC_HOST` in `neeo.env` (or `server.public_host` in the config) to the host's address as the remote reaches it.

## Modes

Where the remote's screens come from (Status > Mode, or the files `data/brain/mode` and `data/brain/standalone`):

| Mode | The remote gets | Needs |
|---|---|---|
| Relay | the hardware brain's own screens, through this server | `brain.ip` |
| Our screens (`mode` = `ours`) | our screens, built on the brain's interface, still through the brain | `brain.ip` |
| Standalone (`standalone` = `on`, or `NEEO_STANDALONE=1`) | our screens, no brain at all | the brain's interface captured first |

The order: pair (setup page > Pair a remote), run once in "Our screens" so the server keeps the brain's interface (`data/brain/last-brain-gui.xml`, `last-brain-guidata.xml`), then go standalone if you want. Standalone without those two files answers 404, and Status says so. Pairing again always needs the brain.

## Option words

The newer screens are switched on by words in `data/brain/ui-options` (space or newline separated; create the file). Each one is read only together with `native`, which needs patched firmware v2 or later (fonts and icons on the remote).

- `native scenes smartkeys doorbell` gives the scene row on Home and the Lights screen, house scenes, MUTE held and POWER held (Night, or your own buttons with `power_menu` / turn off), and the doorbell's quick replies.
- Add `instant volbar heroart upnext neutral` for the rest of my set. `docs/KNOWLEDGE.md` lists each word. `heroart` and `onepic` need v4+, `overdisc` and `applogos` need v2.
- `native`, `doorbell`, `scenes`, `smartkeys`, `instant`, `volbar` and `neutral` are read when the server starts: restart, then Reload on the remote.
- The designer saves scenes and doorbell replies without the words, and the setup page warns you, because they then show nothing.

Defaults: with no `data/brain/ui-options` file at all and a remote on firmware v2 or later (`data/brain/fw-running`), the server uses `native scenes smartkeys doorbell icons shapes jpeg rgb3 applogos overdisc fwv2 adaptive pickup heroart neutral volbar upnext` (`src/defaults.js`; left out: `warmup`, `predict`, `overtext`, `dither`, `fwinfo`). Restart once the firmware is known, so the words read at start apply. A file, even an empty one, replaces the defaults. Stock firmware gets none (the older layout).

## Security, backups, updating

- The setup page is plain HTTP on port 3210 on every interface, so the admin token and session cookie cross the LAN in the clear. Put a TLS reverse proxy in front and set `NEEO_ADMIN_ORIGIN`. The remote's own port :3000 (`/shorturl`) and UDP 3201 accept house actions from any host on the LAN without a login (the remote cannot send one). Keep this server off untrusted networks.
- `data/` holds the brain's captured files, which contain your Wi-Fi password. Back it up privately. To keep across an upgrade: `config.yaml`, `brain/` (`last-brain-*.xml`, `ui-options`, `mode`, `standalone`, `fw-*`), `firmware/`, `img-key`, `atv-*.json`. The setup page keeps the last ten config backups.
- Updating: `git pull`, `npm install`, restart (Docker: `docker compose -f deploy/compose.yml up -d --build`). Snapshot tests (`SNAP_UPDATE=1`) may need re-recording if the layout changed.

## Other settings the remote needs

- **Brain radio** (Status). Firmware v7 and later only. With no `data/brain/radio` file it is on, or off when the server runs standalone (a file keeps what it says). Stock firmware has no such switch (its radio is always on), so the page greys it out and the server refuses to turn it on. On v7+, turning it off may cost the radio doorbell push and the airkey path, so leave it on while the hardware brain is in use.
- **Install firmware by itself.** A new install asks for each build (Status: Install vN). Settings > Firmware on the remote only shows the state, because the remote's actions come over UDP, which anyone on the LAN can forge. See the firmware section of the README.
- **Settings on the remote** (Home's gear):
  - Reload.
  - Dock: Screen / Awake / Sleep. What the remote does on its dock: the docked screen (v18), dark but awake with Wi-Fi up (v8), or asleep as stock. Kept in `data/brain/dock-mode`. The default is Screen when `remote.dock_screen.enabled` is set and the firmware is v18, otherwise Awake. A freeze after a wake from the docked screen holds Screen down to Awake until a press on the row clears it.
  - Brain radio.
  - Camera picture: Tiny / Smooth / Balanced / Sharp (`data/brain/live-preset`, over `remote.live`; the `live…` option words still win).
  - Theme: Auto / Day / Night (`data/brain/theme-choice`).
  - Firmware: up to date, or a build waiting for its Install.
  - Problems: the last stall or crash; OK clears it.
  - About.

  Settings the remote reads only with its layout (dock, radio, theme) say "on reload" until you press Reload. Status on the setup page has the same choices (Remote settings), and Home Assistant's remote device has a Dock mode sensor.
- **The remote in Home Assistant (MQTT)** is on wherever `MQTT_HOST` is set (and `ha_sensors.enabled` is not false, `NEEO_HA_SENSORS` not `0`).

## The setup page

`http://<server>:3210/admin/` has the status (the mode control, the remote's last poll, firmware, Home Assistant, Music Assistant, MQTT and the live camera, and why any of them is off; the radio switch, dock mode, camera picture and theme as on the remote's Settings; reload the remote), the config as forms with entity pickers (plus a raw YAML tab), the Designer for Home, scenes and keys, the pairing steps, the setup guide and the log. It is off until you give it a token:

| Variable | For |
|---|---|
| `NEEO_ADMIN_TOKEN` | The page's password, at least 16 characters (`openssl rand -hex 24`). Not set: the page is off and says so |
| `NEEO_SUPERVISED=1` | Set this when something restarts the server when it exits (Docker `restart:`, systemd). The page can then apply a saved config by restarting; without it, it asks you to restart by hand |
| `NEEO_ADMIN_ORIGIN` | Only behind a reverse proxy that rewrites the Host: the page's public origin(s), comma-separated, e.g. `https://neeo.example.lan` |

A save is checked by the same schema as at start (problems are shown by field). The old file is kept as `config.yaml.bak-<time>` (the last ten), and the new one is written with mode 600. The page never shows a token, airkey or Wi-Fi password, and the pairing button is the only thing on it that contacts a brain.

## The viewer

`http://<server>:3210/admin/viewer/` (also where `/` goes), behind the setup page's login, shows the remote as this server draws it. It reads the same gui_xml and guidata the remote gets, from a session of its own (the real remote's screen, way back and pages are not moved), and draws them at 480 x 800 with the remote's own bitmap fonts when a firmware image is in `data/firmware/` (stand-in fonts otherwise). The 14 keys are on the page and on the keyboard (arrows, Enter = OK, Esc = Back, H, M, P, + / -, 0, [ ]). Hold a key for a long press, and drag the screen sideways to slide.

Its actions are a dry run: the log says what each would send ("would Home Assistant: light.turn_on ...") and nothing reaches the house. The Live switch sends them for real; it is off every time the page loads. A few actions are never sent from the viewer in a dry run (the brain radio and dock switches, Settings' rows, moving the remote to another room), and holding POWER is never sent at all.

The old simulator (`/sim/`) and its unauthenticated `/api/action` are gone.

## The designer

The setup page's Designer (`/admin/#designer`) covers Home's rows, the scene row, house scenes, Home's hardware keys, the POWER-hold menu, the docked screen, cameras and the doorbell, speakers and groups, the Library and Now playing. Each is a list of widgets to reorder, add, remove and rename, with a glyph from the remote's own icon font and an action per button or key (a built-in, a screen, a house scene, a Home Assistant event or a Home Assistant action). Entity, player and music pickers are filled from Home Assistant and Music Assistant (read only). The preview is the remote's own drawing of the unsaved config (a dry run: a press says what it would do). Problems show at their field. A save checks that the file was not changed elsewhere, keeps a backup, and can be undone. See [DESIGNER.md](DESIGNER.md).
