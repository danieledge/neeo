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

> **Status (2026-12-16):** in daily use. The remote runs our own screens (Home, Now playing, Library, Queue, Speakers, Apple TV, Apps, Lights, Cameras, Doorbell) and a patched firmware with modern icons, fonts and app logos stored on the remote itself.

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

The remote's firmware image has a checksum but no signature, and its read-only filesystem (ROMFS) holds the fonts and icons. We build patched app images at the same version (0.53.8), so nothing about the update path changes:

| Build | What it changes |
|---|---|
| v1 | Stock icons redrawn as [Lucide](https://lucide.dev) at the same code points; new fonts (Geist, Bricolage Grotesque) and icon fonts; no new code |
| v2 | Plus app logos (Netflix, YouTube, Disney+, BBC iPlayer, ITVX, Channel 4, Channel 5, Prime Video) and round-button discs as glyphs, so they never need downloading |
| v3 | Plus five tiny code changes for speed: no 300 ms pause between picture downloads, faster first poll after a key, faster reconnect after sleep. Details: [docs/FIRMWARE-V3.md](docs/FIRMWARE-V3.md) |

**Safety:** the bootloader and recovery images are never changed or served from anywhere but the brain. Every request re-checks the version, checksums and recovery/bootloader bytes against the brain, and on any mismatch the server refuses and relays stock firmware instead (`src/fwpatch.js`, tested in `test/`). Installing is the bootloader menu's OK (hold POWER 15 s, then POWER + MUTE, then OK), which runs before the app, so stock can always be put back the same way.

**No firmware is distributed here.** The build tools (`tools/fw/`) patch the stock image that your own brain serves; the images, the extracted ROMFS and the stock glyphs stay out of the repo. Use at your own risk.

## Docs

| Doc | What |
|---|---|
| [docs/KNOWLEDGE.md](docs/KNOWLEDGE.md) | The project log: hardware, pairing, protocol, every finding and decision, round by round |
| [docs/REMOTE-ASSETS.md](docs/REMOTE-ASSETS.md) | The remote's fonts, icons, image formats (4ZL, JPEG, PNG), gui_xml attributes, ROMFS, firmware install path |
| [docs/FIRMWARE-V3.md](docs/FIRMWARE-V3.md) | Decompile findings (picture fetch, polling, reconnect, cache, round-button drawing) and the v3 patches |
| [docs/STYLE.md](docs/STYLE.md) | The Moonlit design system on the remote: type, colour, components, layout, key map |

## Layout

| Path | What |
|---|---|
| `src/config.js` | Every entity and id: music player, Apple TV, lights, scenes, cameras, doorbell, TV power thresholds |
| `src/brain.js` | Brain emulation on :3000 and UDP :3201 (`data/brain/mode`: `relay`, `test` or `ours`), firmware serving |
| `src/ui.js`, `src/cards.js`, `src/fourzl.js` | Our interface on the remote: gui_xml screens, live guidata, pre-rendered cards in 4ZL |
| `src/fwpatch.js`, `src/fwfont.js` | Firmware patch gate; native font and glyph styles |
| `src/controller.js` | Live state and every action |
| `src/ha.js`, `src/ma.js`, `src/atv.js` | Home Assistant, Music Assistant and Apple TV (pyatv bridge) clients |
| `src/screens.js`, `sim/` | Browser simulator of the remote (480×800 plus the hardware keys) |
| `tools/fw/` | Firmware tools: ROMFS and font packers, glyph redraw, disassembly helpers, builds and verifiers |
| `test/` | `npm test` |

## Run

Credentials come from the environment, never from the repo:

| Variable | For |
|---|---|
| `HA_URL`, `HA_TOKEN` | Home Assistant |
| `MA_URL`, `MA_TOKEN` | Music Assistant |
| `ATV_BRIDGE_URL` | optional, the pyatv bridge |
| `MQTT_HOST`, `MQTT_PORT`, `Z2M_USERNAME`, `Z2M_PASSWORD` | optional: the remote as a Home Assistant device (MQTT discovery), and its events as device triggers |

The house itself (entities, players, lights, cameras, scenes, addresses) goes in `data/config.yaml`: copy
`config.example.yaml`, which documents every field. The server checks it at start and names any field that is wrong.

Flows are Home Assistant's: a scene button or a key can call one of a short list of Home Assistant actions
(`scene.turn_on`, `script.turn_on`, `automation.trigger`, `button.press`, `input_button.press`, lights, switches), or
press an **event**, which Home Assistant offers as a device trigger ("NEEO Remote film_night pressed") in its automation
editor. See `config.example.yaml` (house scenes, `tv.keys.map`) and KNOWLEDGE §15.

```bash
npm install
npm start          # brain on :3000 + UDP 3201, setup page and viewer on :3210/admin/
npm test
```

Then point the remote at this server through the brain (`curl http://<brain>:3000/projects/home/tr2/overrideBrainHost/<this server>`, then re-pair; see KNOWLEDGE §8e) and set `data/brain/mode` to `ours`. `data/` is git-ignored: runtime state, the brain's captured files (which can contain your Wi-Fi password), firmware images and your house config (`data/config.yaml`).

### The setup page

`http://<server>:3210/admin/`: status (brain mode, the remote's last poll, firmware, Home Assistant and Music
Assistant, the radio and dock switches, reload the remote), the config as forms with entity pickers (plus a raw YAML
tab), the Home screen editor with a live preview, the pairing steps, and the log. It is off until you give it a token:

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
never sent from the viewer in a dry run (the brain radio and dock switches, moving the remote to another room), and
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
