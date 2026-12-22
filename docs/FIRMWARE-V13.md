# Remote app firmware v13: a start-up logo that fits the 32k picture class (2026-12-21)

v13 = v12 with v9's NEEO Reborn logo drawn at **90 x 86** instead of 200 x 191, and its own version **0.54.13**.
The code is v12's byte for byte, apart from the 8-byte version string. Built and verified offline
(`tools/fw/build_v13.py`, `tools/fw/verify_v13.py`, 32 of 32 checks).

## 1. Why

Every v11 and v12 install from v10 ran out of memory 1 to 2 s into the 1 MB app download, including three tries at a
fresh boot with nothing of our interface loaded (21:15, 21:45 and 21:51). The download chains four Generic300k picture
slots (FIRMWARE-V12.md §7). The remote's own slab report, taken at boot before any request, shows what changed:

| Boot | Running | Generic32k held | Generic300k held (never freed) |
|---|---|---|---|
| 19 Dec 14:17, 20 Dec 17:46 and 19:59 | v7, v8 | 7 | 2 |
| 21 Dec 09:30, 16:48, 21:19, 21:50 | v10 | 6 | **3** |

One picture moved up from the 32k class to the 300k class, and stayed there. That picture is the start-up logo:

| bootlogo.png | Size | Decoded (4 bytes a pixel) | Class |
|---|---|---|---|
| stock (v2..v8): the NEEO word | 186 x 36 | 26 784 | Generic32k |
| v9..v12: NEEO Reborn | 200 x 191 | 152 800 | **Generic300k** (over 139 000) |
| v13: NEEO Reborn | 90 x 86 | 30 960 (PNG rows 31 046) | Generic32k |

The six start-up screens show it, including "Preparing Remote firmware upgrade", which is on screen during the
download, so the logo cannot be evicted to make room. v8 installed v10 at 09:27 with 2 slots held; every build since
v9 holds 3.

`verify_v13.py` decodes every picture in the ROMFS of v8, v12 and v13. Only the logo differs. The pictures of class 300k
or bigger are v8's exactly: `spinner-white-plain.png.gz` 1178 x 62 = 292 144 B (300k), `bg-dithered.jpg.gz`
480 x 800 x 2 = 768 000 B (1200k), and `sonos-placeholder-big.jpg` (720k).

Not known: why v8, with 2 slots held, was enough while 16 slots should leave room for four more. Either the remote has
the 32 MiB pool layout (7 Generic300k slots; the slot count read on 20 Dec never went above 7 in 51 allocations), or
something else holds slots during the download. Either way, v13 holds what v8 held.

## 2. What changed

| Where | v12 | v13 |
|---|---|---|
| `/images/bootlogo.png` | 10 894 B, 200 x 191 | 4 522 B, 90 x 86, the same drawing, 64 colours, 8-bit RGBA, IHDR IDAT IEND (the stock form) |
| `/gui/startup.xml.gz` | | only the x / y of the six bootlogo `<image>`s: centred (x 195), each logo's centre where v9's was |
| `0x081653D4` (P21) | "0.54.12" | "0.54.13" |

The ROMFS keeps its place and size field, with 10 088 bytes zero-filled at its end. The image keeps its length
(1 065 468 B) and its header version (0.53.8). Pins: `CODE_PATCHES.v13` = v12's, with P21 replaced;
`FW_VERSIONS.v13 = '0.54.13'`.

## 3. Install: recovery mode with the recovery offer

v10 cannot download any app image, so the update path, install mode and the start-up integrity check all fail on it.
The way in is the bootloader menu's **recovery mode**. That is the stock recovery image (1.1.14), a separate program
with its own memory and its own small logo (480 x 36: Generic139k class). What it does, read from its code (base
`0x08060000`):

- It uses the Wi-Fi and brain address it knows ("DO WE KNOW A WIFI AND BRAIN? IS IT ALIVE?": a ping and
  `/projects/checkAirkey`, both answered by this server). It fetches `/1c5e991f…/neeo.xml`, then the app, recovery and
  bootloader images from fixed paths. The app goes into holders with the same split flag as the app's update (four
  Generic300k slots; its own pictures hold none).
- It checks each image's cksum against the manifest's crc / rcrc / bcrc ("Invalid images detected"), then writes
  `/flash/image`, `/flash/recovery` and `/flash/bootloader` to the external flash ("Writing file to flash: %s").
- The internal bootloader is written only on a "Bootloader Upgrade requested" boot, which refuses the same version
  ("Tried to overwrite bootloader with the same version"). The server always serves the stock recovery and bootloader
  bytes (pinned sha256), which the 09:27 install showed match the remote's own (checked, not written).
- If no brain answers, it searches by mDNS. Then it asks for the brain's button to be held for 8 s ("Press the button
  on the center top of the NEEO Brain"), which is a re-pairing.

**The recovery offer** (`src/fwauto.js`, `data/brain/fw-recovery`):
- Write a build word (`v13`). It is valid for 30 minutes from the file's time, used once, and checked every 5 s.
- Once armed, every manifest offers that build's version and crc, whoever asks, and the image files are that build's.
  (22 Dec: a first version gave a manifest asked within a minute of the app's last poll the running version. That
  gave the recovery's first manifest v10's crc, 55 s after the POWER hold, with v13's image, and its first try failed
  its checks. Now there is no time window; the log names the pattern: "the app's start" when a gui_xml probe came just
  before, else "the recovery mode (or an app waking up)", with the request's header names.)
- Once the whole app image has gone, the manifest keeps offering v13 until the remote's app starts and reports its
  version. That way v13's own start-up integrity check sees v13, not v10, which would start an update back.
- The start ends the offer:
  - 0.54.13 means installed: `fw-running` becomes v13 and normal service resumes.
  - Another version means failed: the running build is served again.
- The offer also ends 30 minutes after arming with no download, 30 minutes after the download with no start, or after
  4 whole downloads.

Steps (remote on its dock throughout):
1. Hold POWER 15 s until the remote is off.
2. On the server: `echo v13 > data/brain/fw-recovery` (prod: the NAS's `data/brain`). Wait for
   `RECOVERY OFFER: armed for v13 (0.54.13)` in the log.
3. Press POWER and MUTE together: the bootloader menu. Press **MENU** (recovery mode). Not OK, not BACK.
4. Expected log lines:
   - `firmware manifest: <v>0.54.13</v> (RECOVERY OFFER, asked by …)`
   - `FW local neeo_release.bin … [v13]`, then the recovery and bootloader files
   - `RECOVERY OFFER: the whole v13 app image went to …`
   - after its restart, `firmware manifest: <v>0.54.13</v>`
   - `RECOVERY OFFER: v13 installed (the remote starts with 0.54.13)`
   - `firmware: the remote runs v13`

If it goes wrong:
- **"No NEEO Brain found!"** or the brain-button screen: the recovery did not reach this server. Do not press the
  brain's button. Press POWER to turn the remote off; nothing has been written. Check the server, then try again.
- **"Failed to download firmware" / "Press OK to try again"**: OK retries (up to 4 downloads in all).
- **The remote comes back on 0.54.10** (`RECOVERY OFFER FAILED: … started with 0.54.10`): the recovery may still have
  written v13 to `/flash/image`. Write the word again, then use the bootloader menu with **OK** (reinstall
  `/flash/image`). The new app's first manifest then offers v13.

## 4. Field result (22 Dec 2026, Verified)

- **Installed** through recovery mode at 19:49 (POWER 15 s, POWER + MUTE, MENU), with `fw-recovery` = `v13` and
  `fw-patch` = `v13`. At 19:56:39 the remote started with `appversion=0.54.13` and the server recorded `fw-running` v13.
- **First try failed, second worked.** Recovery asked for the manifest 53 s after the old app's last request, so the
  "app is awake" guard answered with v10's crc and the v13 image failed its check ("Failed to download firmware, press
  OK to try again"). OK retried with the v13 manifest and all three files went in ~2.7 s. To fix: recovery must always
  get the offered build's crc (the guard is for the app only).
- **Recovery mode factory-resets the remote.** After "Verifying integrity" it showed "Resetting to factory settings",
  then the built-in "Nice to meet you / GET STARTED" setup: `/flash/appconfig.xml` (Wi-Fi, brain address, pairing) was
  cleared. It needed a re-pair through the real brain's radio: brain plugged in and pointed at us
  (`overrideBrainHost`), GET STARTED, press the brain's top 1 s, PAIR. The firmware and our interface were unaffected.
- After the reset the remote reports `blversion=58.32.1` (was `0.0.1`); it boots normally. Not yet explained.
- The first gui_xml after the start still said "Patched v10" on About (built before `fw-running` changed); a reload
  fixed it. To fix: record the new build before building that answer.
- **Future installs:** v13 holds what v8 held at start, so the normal on-dock route (FIRMWARE-V10 §2) should work
  again. Not yet proven: test it once with a build that differs only in its version string. Install mode is the
  second route; recovery mode stays the last resort because of the reset.

