<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-readme-dark.png">
    <img src="assets/logo-readme-light.png" alt="NEEO Reborn" width="220">
  </picture>
</p>

# NEEO Reborn

[![Buy me a coffee](https://img.shields.io/badge/Buy%20me%20a%20coffee-support-FFDD00?logo=buymeacoffee&logoColor=000)](https://buymeacoffee.com/danedge)

## What this is

NEEO was a start-up from Bern, Switzerland, that made the NEEO remote and its brain, a high-end universal remote system. Control4 bought NEEO in February 2019 (reported at $11 million in cash plus about $4.6 million of assumed debt). Sales to consumers stopped, the team moved on to Control4's own remotes and panels, and owners were promised support and an upgrade path to Control4. In practice the hardware was end-of-life: no new features, and an uncertain future for the app and the cloud.

Sources: [CE Pro](https://www.cepro.com/news/control4_acquires_neeo_remote_control/), [Home Theater Review](https://hometheaterreview.com/control4-acquires-remote-maker-neeo), [Startupticker.ch](https://www.startupticker.ch/en/news/february-2019/control4-acquires-neeo).

I still had a TR2 remote and a brain, and I wanted the remote back in my living room. This project is the result. It is a Node server that takes over the brain's software, so the remote runs its own screens for Home Assistant, Music Assistant and an Apple TV. There is no NEEO cloud, no NEEO app and no IR. The repo also holds everything I learnt about the remote, its protocol and its firmware along the way.

It is in daily use in my house. The remote has screens for Home, Now playing, Library, Queue, Speakers, Apple TV, Apps, Lights, Cameras, Doorbell, Heating and Settings. You can also put a patched firmware on it (builds v1 to v21) for new icons and fonts, more speed, a live camera picture and a bedside clock screen on the dock. The menu you get by holding POWER is yours to set up. A designer on the setup page edits Home, scenes, keys and that menu without touching YAML.

New here? Read [docs/GETTING-STARTED.md](docs/GETTING-STARTED.md).

## What's new

By firmware build, newest first. Each build needs a server from the same day or later. The server still works with older builds and with stock firmware, and switches off what a build lacks. The full history is in [CHANGELOG.md](CHANGELOG.md).

**v21 (25 Dec)**
- 24 more icons in the remote's own icon font: moon, door, lock, flame, thermometer, fan, blinds, plug, search, heart, list, cast, mic, radio, podcast, film, battery, wifi, warning, info, clock, calendar, cloud and rain. The designer offers them all; on older builds each draws as a similar old icon.
- On the server the same day: Home's banner can show the weather as a picture (opt-in, Settings > Weather), Heating uses the new thermometer, and a fix for a crash caused by an oversized screens file (see the changelog).

**v20 (24 Dec)**
- The live camera picture at full size (448 × 336) no longer makes the screen wobble. v20 swaps each frame in instead of copying it. Full size is now the default, at about 1.6 frames a second; on v19 and earlier the server cuts it to 288 × 216.
- The Heating dial updates its number without redrawing the screen (option word `varlocal`).
- The camera shows "Loading..." until its first frame, and Home's banner sky follows the time of day.

**v19 (23 Dec)**
- Camera picture presets: Tiny, Smooth, Balanced, Sharp. Before v20, 288 × 216 is the largest size that stays steady.
- The remote reports screen underruns to the server log.
- On the server the same day: a new Settings screen, the POWER-hold menu, Heating cards, alerts for remote problems, the setup guide and the designer.

**v18 (23 Dec)**
- The docked screen: on its stand the remote becomes a bedside clock with the date, weather, music or a camera, and its brightness follows the room.

**v17 (23 Dec)**
- Move the remote to another Wi-Fi network from the setup page (Status > Remote Wi-Fi), without the brain.

**v16 (22 Dec)**
- The live camera picture (from v15) redraws only itself, so the rest of the screen stays still.

## The screens

Drawn by the setup page's viewer from the example config (`config.example.yaml`) with made-up music, rooms and cameras, offline, on firmware v19. The camera pictures are placeholders. Night theme unless marked.

<table>
  <tr><td align="center"><img src="assets/screens/home-night.png" alt="Home" width="180"><br><sub>Home</sub></td><td align="center"><img src="assets/screens/now-playing-night.png" alt="Now playing" width="180"><br><sub>Now playing</sub></td><td align="center"><img src="assets/screens/library-night.png" alt="Library" width="180"><br><sub>Library</sub></td><td align="center"><img src="assets/screens/lights-night.png" alt="Lights" width="180"><br><sub>Lights</sub></td></tr>
  <tr><td align="center"><img src="assets/screens/heating-night.png" alt="Heating" width="180"><br><sub>Heating</sub></td><td align="center"><img src="assets/screens/cameras-night.png" alt="Cameras" width="180"><br><sub>Cameras</sub></td><td align="center"><img src="assets/screens/apple-tv-night.png" alt="Apple TV" width="180"><br><sub>Apple TV</sub></td><td align="center"><img src="assets/screens/settings-night.png" alt="Settings" width="180"><br><sub>Settings</sub></td></tr>
  <tr><td align="center"><img src="assets/screens/power-menu-night.png" alt="POWER held, with the example power_menu" width="180"><br><sub>POWER held (example <code>power_menu</code>)</sub></td><td align="center"><img src="assets/screens/home-day.png" alt="Home, day theme" width="180"><br><sub>Home, day theme</sub></td><td align="center"><img src="assets/screens/now-playing-day.png" alt="Now playing, day" width="180"><br><sub>Now playing, day</sub></td><td align="center"><img src="assets/screens/lights-day.png" alt="Lights, day" width="180"><br><sub>Lights, day</sub></td></tr>
</table>

## Getting started

The full guide is [docs/GETTING-STARTED.md](docs/GETTING-STARTED.md). The short version:

1. Start the server with Docker or Node 22 on a machine on the same LAN, with `HA_URL`, `HA_TOKEN`, `NEEO_ADMIN_TOKEN` and `NEEO_BRAIN_IP` set.
2. Open `http://<server>:3210/admin/`. The setup guide opens by itself.
3. Tell the brain about the server: `curl http://<brain>:3000/projects/home/tr2/overrideBrainHost/<server>`. It answers `WITH_GREAT_POWER_COMES_GREAT_RESPONSIBILITY`.
4. Pair the remote once more (CHANGE BRAIN on the remote, press the brain's top, PAIR). It now talks to the server.
5. On Status > Mode, choose "Our screens", then fill in your house on the setup page.

You don't need to root or jailbreak the brain. The stock brain accepts that one call, and the server never writes to it.

## How it works

The remote is not a browser. It is a microcontroller (STM32 running eCos) that draws its screens from an XML description (`gui_xml`) it fetches from its brain over Wi-Fi. It polls for live values (`guidata_xml`) and sends taps and key presses back as short actions (HTTP `/shorturl/<id>` or UDP 3201).

So the trick is to make this server its brain and serve our own `gui_xml`. Text and icons are drawn by the remote itself where possible. Only cover art and camera stills are sent as small pictures (in the remote's own 4ZL format, or baseline JPEG), each at the exact size it is drawn.

```
 TR2 remote  ──Wi-Fi──▶  this server (Node)  ──▶  Home Assistant, Music Assistant, Apple TV (pyatv bridge)
     ▲
     └──6LoWPAN radio──  original NEEO brain   (pairing and firmware files only, see below)
```

The custom-brain idea was first worked out in [sbaechler/neeo-custom-brain](https://github.com/sbaechler/neeo-custom-brain).

## What the brain is still needed for

The brain's software is replaced completely. Screens, pictures, key presses, live values and actions all go between the remote and this server over Wi-Fi. I keep the brain box for its 802.15.4 / 6LoWPAN radio (an NXP JN5168), which nothing else in the house has.

| Job | Brain needed? | Why |
|---|---|---|
| Everyday use | No | All Wi-Fi, remote to server. |
| Pairing (first setup, after a remote reset, a new Wi-Fi password) | Yes | The remote learns the Wi-Fi details and its brain's address only over the radio. `overrideBrainHost` makes the brain hand out this server's address, and the remote keeps it until it pairs again. |
| Firmware updates | Yes, for the stock files | The server serves the patched app image, but takes the manifest, recovery and bootloader images from the brain and checks them byte for byte. |
| Airkey check | Relayed | The brain holds the radio network key; the server passes its answer on. |
| Instant push (e.g. the doorbell) | Optional | The brain can push over the radio to a remote that is awake. A sleeping remote turns its radio off, so the server relies on fast Wi-Fi polling instead. |
| NEEO app and cloud | No | Gone, and not used. |

You could retire the brain if you are happy to plug it back in whenever you need to pair. It uses little power, so I leave mine on. Mine is rooted (a [DustBuilder](https://builder.dontvacuum.me/neeo.html) image) so I could look inside it, but that is optional and the server never writes to it.

## Firmware patches

The remote's firmware image has a checksum but no signature, and its read-only filesystem (ROMFS) holds the fonts and icons. The tools here build patched app images from your own brain's stock one. Builds v1 to v9 keep the stock version string (0.53.8). From v10 each build has its own (`0.54.N`), which is what lets the remote install a new build by itself on its dock. Each build has a page in `docs/FIRMWARE-V<n>.md`.

| Build | What it adds |
|---|---|
| v1 | Stock icons redrawn as [Lucide](https://lucide.dev) at the same code points; new fonts (Geist, Bricolage Grotesque) and icon fonts. The option word `native` needs v2 or later |
| v2 | App logos (Netflix, YouTube, ...) and round-button discs as glyphs, so they never need downloading |
| v3 | Five small code changes for speed: no 300 ms pause between picture downloads, faster first poll, faster reconnect ([docs/FIRMWARE-V3.md](docs/FIRMWARE-V3.md)) |
| v4 | See-through native widgets (`heroart`, `onepic`, `npart`) |
| v5 | Wi-Fi power policy LOW_LATENCY |
| v6 | Three more icons |
| v7 | The radio keepalive resets only while the radio is on, so the Brain radio switch works from here (switch it off without the brain) |
| v8 | Reachable on the dock (about one poll a second): dock mode Awake |
| v9 | The NEEO Reborn logo at start-up |
| v10 | Its own version string, so it installs itself on the dock (`data/brain/fw-patch` names the build; on a new install each build waits for Install vN on Status) |
| v11 to v13 | A 200 ms tick, quicker pictures, no RSSI redraws, a smaller start-up logo |
| v14 | An update that does not need the picture slots, so later builds install the normal way on the dock |
| v15, v16 | The live camera picture (needs `UNIFI_PROTECT_*`, `remote.address`, ffmpeg), then redrawing it alone |
| v17 | Wi-Fi move from the setup page (Status > Remote Wi-Fi), without the brain |
| v18 | The docked screen (`remote.dock_screen`, dock mode Screen): the screen stays on and its brightness follows the room |
| v19 | Each LTDC underrun reported, and a DMA2D gap (`remote.live.dma2d_gap`, `dmagap=`). On the remote the gap did not stop the live picture's wobble; a smaller picture did (see the [changelog](CHANGELOG.md#23-december), 23 Dec) |
| v20 | Live frames swapped in, not copied, so the full-size 448 × 336 camera picture is steady (on v19, 304 × 228 was steady and 312 × 232 wobbled: it depends on where the frame sits in memory, not how long the copy takes). Also `varLocal`, a variable change without a full redraw (option word `varlocal`), for the Heating dial. [docs/FIRMWARE-V20.md](docs/FIRMWARE-V20.md) |
| v21 | 24 more icons in ico28 (house, media and status sets). The ROMFS is laid out around v17 to v20's code, with one file after it ([docs/FIRMWARE-V21.md](docs/FIRMWARE-V21.md)) |

**Safety.** The bootloader and recovery images are never changed, and only ever come from the brain. Every request re-checks the version, the checksums and the recovery and bootloader bytes against the brain. On any mismatch the server refuses and relays stock firmware instead (`src/fwpatch.js`, tested in `test/`). Installing by hand goes through the bootloader menu (hold POWER 15 s, then POWER + MUTE, then OK), which runs before the app, so you can always put stock back the same way.

**No firmware is distributed here.** The build tools (`tools/fw/`) patch the stock image your own brain serves. The images, the extracted ROMFS and the stock glyphs stay out of the repo. Use at your own risk.

### How to upgrade the firmware

From v10 on, a new build installs over Wi-Fi. Your first patched build goes on by hand (see Recovery below).

1. Name the build in `data/brain/fw-patch` (for example `v20`). Open the setup page's Status.
2. Press **Install v20**.
3. Then either leave the remote on its stand for a few minutes, or turn it off and on: hold POWER, choose **Turn off the remote**, then press POWER to start it. Turning it off and on works for 30 minutes after you press Install.
4. The remote shows **Preparing firmware upgrade**, then the NEEO logo, and restarts by itself. This takes about 2 minutes. Leave it alone until then.
5. Status then shows **Running: v20**.

Status tells you which step the install is at: waiting for the remote, installing, done, or failed and why.

If nothing happens, look at Status. If it says waiting, put the remote on its stand and leave it, or turn it off and on again. If it says failed, read the reason, press Install again and turn the remote off and on. If it fails twice, use Recovery.

A new install asks before each build (`data/brain/fw-auto` = `ask`, the default for a fresh data folder). The switch "Install firmware by itself" on Status (`on`) lets new builds install on the stand without asking; `off` stops it. Building the images: [tools/fw/README.md](tools/fw/README.md).

### Recovery

- **Go back to stock:** put `stock` in `data/brain/fw-patch` and install it the same way.
- **The bootloader menu** (for the first patched build, or when the remote will not start): hold POWER for 15 seconds until it turns off. Then press POWER and MUTE together, then OK. The remote installs the build named in `fw-patch`. **Never press MENU there: it erases the remote (factory reset).**

## Docs

| Doc | What |
|---|---|
| [docs/GETTING-STARTED.md](docs/GETTING-STARTED.md) | Start here: what you need, the server, pointing the remote at it, screens, firmware, troubleshooting |
| [docs/SETUP.md](docs/SETUP.md) | The same steps as a short checklist |
| [docs/REFERENCE.md](docs/REFERENCE.md) | Repo layout, environment variables, Docker, modes, option words, security, the setup page, viewer and designer |
| [CHANGELOG.md](CHANGELOG.md) | What changed, day by day |
| [docs/KNOWLEDGE.md](docs/KNOWLEDGE.md) | My project log: hardware, pairing, protocol, every finding and decision. It describes my own network; yours will differ |
| [docs/DESIGNER.md](docs/DESIGNER.md) | The designer on the setup page and the config fields behind it |
| [docs/FIRMWARE-V10.md](docs/FIRMWARE-V10.md) ... [V20](docs/FIRMWARE-V20.md) | One page per patched build (V4 to V9 likewise); [V3](docs/FIRMWARE-V3.md) has the decompile findings |
| [docs/GENERIC-RELEASE-PLAN.md](docs/GENERIC-RELEASE-PLAN.md) | What it took to make this work in other houses, and what is left |
| [docs/REMOTE-ASSETS.md](docs/REMOTE-ASSETS.md) | The remote's fonts, icons, image formats (4ZL, JPEG, PNG), gui_xml attributes, ROMFS, firmware install path |
| [docs/STYLE.md](docs/STYLE.md) | The Moonlit design system on the remote: type, colour, components, layout, key map |

## Credits

- [sbaechler/neeo-custom-brain](https://github.com/sbaechler/neeo-custom-brain) and [Ton-O/MetaBrain](https://github.com/Ton-O/MetaBrain) for the groundwork on the brain protocol.
- [Lucide](https://lucide.dev) icons (ISC), [Geist](https://vercel.com/font) and [Bricolage Grotesque](https://github.com/ateliertriay/bricolage) fonts (SIL OFL).
- NEEO is a trademark of its owners. This project is not affiliated with them. App names and logos belong to their owners.

If this helped you bring a NEEO back to life, you can [buy me a coffee](https://buymeacoffee.com/danedge).

## License

MIT, see [LICENSE](LICENSE). It covers this repo's own code and docs only. NEEO's firmware and files are not part of it and are never published here.
