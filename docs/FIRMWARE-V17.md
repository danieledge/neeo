# Remote app firmware v17: the Wi-Fi move from our server (2026-12-23)

v17 = v16 with **the remote's Wi-Fi network changed from this server, without the brain**, and its own version
**0.54.17**. It was built and verified offline with `tools/fw/build_v17.py` and `tools/fw/verify_v17.py`: 41 of 41
checks pass, emulation included. It is not yet installed.

This replaces the design in FIRMWARE-V14.md §5, re-checked against what v15 and v16 taught (§1). The docked screensaver
asked for alongside it is **v18**, built on v17 (FIRMWARE-V18.md).

## 1. What changed from the v14 design

- **No credentials in gui_xml.** The v14 design put `<wifiMove ssid pass …>` in gui_xml. v17 puts only a token there
  (`appConfig wifiMove="<16 hex>"`). The remote then **fetches** the name and password itself, from the server its own
  config names (key 7, the address it already trusts), at `GET /neeo/wifimove?<token>`. The server answers that only
  to the remote's fixed address, only while a move is armed, only after the gui_xml with the mark has gone out, only
  with that token (compared in constant time), and only once.
- **gui_xml can no longer set the Wi-Fi at all.** The stock `UpdateFromGuiXml` reads appConfig `wifiSsid` into key 0
  and `wifiPass` into key 1, in memory, from anyone who serves gui_xml. v17 stops both reads (P36, P37).
- **The run point.** Not the StateManager's `tick & 7` branch, but the StateManager's own connection check
  (`0x080F0738`), which already runs between requests and holds the sleep counter (P38). MOVE runs there and then
  calls the stock CheckConnection exactly as before.
- **The test of the new network is the stock one.** `Connect` (`0x08100FF8`, up to 60 s for an address, and it saves
  the CC3100 profile with fast-connect) and `CheckBrainIpReachable` (`0x08101918`: GET of the gui address at key 7, five
  tries, then `projects/checkAirkey` must answer `OK`). The v14 worry about CC3100 profiles is settled: Connect with
  flag 1 deletes all profiles and adds the one it joins (`0x0810BCC0`), so after a fallback the old one is the only
  profile again.
- **Where the code lives.** No dead stock function is big enough (494 B of code, 672 B with literals and strings). v17
  uses the zero padding after v16's ROMFS (`0x081C9B16` to the stock ROMFS end `0x081CC27E`, about 10 KB), which the
  gate already lets differ from stock. It is pinned byte for byte in `src/fwpatch.js` `ROM_CODE.v17` (new) and by the
  verify.json sha256.

## 2. The sites (against v16)

| | where | what |
|---|---|---|
| P36 | `0x080F9144` (`UpdateFromGuiXml`) | `movs r1, #0` -> `movs r1, #0x20`: the first appConfig read goes to key 0x20 (memory only: the file writer `0x080F8CFC` writes keys 0..11) |
| P36L | `0x080F920C` (its literal) | "wifiSsid" -> "wifiMove" (P39's string). Loaded by that one instruction only (verify scans every pc-relative load) |
| P37 | `0x080F9154` | `bl 0x080F86A4` (wifiPass -> key 1) -> `nop.w` |
| P38 | `0x080F074A` | `bl CheckConnection` -> `bl MOVE` |
| P39 | `0x081CA000..0x081CA2BC` | MOVE, its literals and strings (ROMFS padding) |
| P21 | `0x080853D4` | "0.54.17" |

630 bytes differ from v16. The ROMFS files, every pool and the start-up are v16's: the memory at start is v16's.

## 3. MOVE, step by step

Runs every 400 ms in app state 3 with no sleep due (the StateManager), r0 = WiFiService:

1. Key 0x20 absent or empty: straight to CheckConnection (as v16). This is the only cost when no move is offered: a
   walk of the 12-entry config vector.
2. A mark over 32 bytes is cleared with no request. Otherwise a copy of it is kept as the query, then the mark is
   cleared: **one try per offer**, whatever happens next.
3. Wi-Fi not connected: stop (the copy freed; the server can offer again).
4. `GET http://<key 7>:3000/neeo/wifimove?<token>` with the stock HttpRequest (200 needed).
5. Check the answer strictly: 12 to 106 bytes, last byte 0, `NEEOWIFI\0`, a name of 1..32 bytes, a password of 0..63,
   and the password's 0 is the last byte. Anything else: freed, no change, nothing logged.
6. Copy the old name and password; log `WifiMove: to [name]` (the name only); set keys 0 and 1 (memory); free the
   answer.
7. Disconnect, `Connect` (new), `CheckBrainIpReachable` (this server, on the new network).
8. Both pass: write `/flash/appconfig.xml` (the new network from now on), log `saved: on the new network`.
9. Either fails: keys 0 and 1 back to the old values, log `failed (n): back to the old network`, disconnect, `Connect`
   (old). The file is never written. If even the old network does not join, the stock CheckConnection keeps trying it.
10. CheckConnection, as before.

**Never stranded.** The file changes only after the remote has reached this server on the new network. A reboot or
crash in the middle boots from the old file, and the stock start (`0x0810115C`) joins the file's network whenever the
chip's profile differs. **Time limit:** at most about 60 s (join) + about 80 s (five reach tries) + 60 s (join back),
so the remote is back on the old network within about 4 minutes in the worst case. While MOVE runs, the StateManager
does not tick (no sleep, no ALS); the screen may still respond, but nothing reaches the server.

## 4. The server (src/wifimove.js, brain.js, the setup page)

- **Config** `remote.wifi`: a list of `{ name, ssid | ssid_env, password_env | open, address }`. `address` (the
  remote's reservation on that network) is required. `ssid_env` must be `WIFI_..._SSID` and `password_env`
  `WIFI_..._PASSWORD` (e.g. `WIFI_IOT_SSID` / `WIFI_IOT_PASSWORD`, already in `~/.secrets`).
  A password value is not a config key at all. Without `password_env` the setup page asks for it once.
- **Setup page**, Status > **Remote Wi-Fi** (shown only when fw-running is v17 or later): each network, a preview
  dialog (from, to, where the password comes from, the steps), a password field when needed, and "Move it". Then the
  offer's state, a cancel before the fetch, and the outcome.
- **Arming** needs: v17 running, `remote.address` set, the server in mode `ours` with no upstream (the process that
  builds the gui_xml also answers the fetch). It writes reload-now, so the remote fetches gui_xml at its next poll.
- **The mark** goes into the appConfig of gui_xml **to the remote's fixed address only**. **The network** goes from
  `GET /neeo/wifimove` to that address only, once; any other request is a 404 and a log line ("refused"). The offer
  ends after 10 minutes unfetched.
- **The password** is read from the environment when armed, or typed; it is in memory until it is sent, then dropped.
  It is never logged (the log names the SSID and where the password came from), never in a setup-page answer or the
  log view: the secret guard checks the value of every configured `password_env` and a typed one while it is held,
  whatever the variables are called. Never in the repo or a file.
- **The outcome** comes from where the remote shows up next: from the network's configured `address` = moved; from
  the old address 30 s or more after the fetch = it went back; anything else (another device, no request) for 6
  minutes = no word. The
  remote's own log upload has the `WifiMove:` lines.

## 5. Threat model

- Anyone who can answer the remote's gui_xml could already replace its whole interface, and on stock (or v16) could set
  its Wi-Fi name and password in memory through appConfig. v17 removes that: gui_xml carries only a mark.
- The network is fetched from the server the remote already trusts (key 7), never from whoever served the mark. A
  spoofed mark makes the remote ask our server, which answers 404 unless a move is armed.
- The fetch is plain HTTP on the LAN, as everything the remote does (no TLS on the remote). The password crosses the
  current network once. An observer on that network who can see the remote's traffic would see it.
- The server answers only the remote's configured address, with the token of the gui_xml it sent there, after it
  sent it. Someone spoofing that address would also need the token, which travels in that gui_xml (plain HTTP): an
  observer of the remote's traffic could get both. The owner accepted this risk (23 Dec).
- ROMFS: v17 and v18 keep every file; `/rom/Naneye_top_bitmap.bin.gz` (4411 B) must never be removed (without it
  BootStagePeripherals 0x080ED64C loops at boot): both verify scripts check it.

## 6. Verification (`verify_v17.py`, 41 checks)

1. Against v16: same length and header, the ROMFS identical, everything after the stock ROMFS end identical, the slab
   set-up unchanged, the differing bytes all in the six sites, v16 back when its bytes are put back.
2. Static: every site's bytes and disassembly; UpdateFromGuiXml's attribute list; the literal loaded only once; the
   connection-check layout; P39 reached only from P38; every stock callee named by its own log strings; MOVE's
   HttpRequest call matches VerifyProjectKey's; the boot path rejoins the file's network; P39 within the padding.
3. Emulation (unicorn), against a model of the config map, the Wi-Fi, the server and the file:
   - UpdateFromGuiXml: v16 reads keys 0, 1, 3, 4, 7, 10, 9; v17 reads 0x20, 3, 4, 7, 10, 9;
   - the connection check: no offer, empty offer, Wi-Fi down, three server refusals, 11 malformed answers, three working
     moves (WPA, open, 32-byte name with 63-byte password), the new network not joining, the server unreachable there,
     neither network joining. Each time: the calls in order, keys 0 and 1, the file written only after both tests and
     only with the tested network, the old network back on failure, the answer freed once, the password in no log, the
     mark cleared before the request, writes only in MOVE's frame, CheckConnection reached with the same r0 and lr, the
     sleep counter balanced, r4..r11 and sp kept.
4. Pins: `CODE_PATCHES.v17`, `ROM_CODE.v17`, `FW_VERSIONS`, `FW_BUILDS`; stock plus the pins equals v17 up to the ROMFS.
5. Recovery and bootloader unchanged; the folder holds only the image and its json.

## 7. Install and test plan

1. `v17` in fw-patch, install by the dock route as v14 to v16. Install mode and recovery are the fallbacks.
2. fw-running reads `v17`, the remote reports 0.54.17; check that the live picture still works (v16's path is
   unchanged).
3. Before any move: on the new network, a DHCP reservation for the remote, and the firewall letting it reach this
   server's address on port 3000 (TCP). Add the network to `remote.wifi` (`ssid_env: WIFI_IOT_SSID`,
   `password_env: WIFI_IOT_PASSWORD`, `address: <the reservation>`).
4. **First test: the fallback.** Add a made-up network the remote cannot join (e.g. `ssid: NoSuchNet`, open), arm it
   with the remote awake and off the dock. Expect in the log: `wifi: ... sent to <remote>`, then the remote silent for
   up to about 2 minutes, then polls from the old address and "back on the old network". The remote's log upload
   should show `WifiMove: to [NoSuchNet]` and `failed (-1): back to the old network`.
5. **Then the real move.** Arm the IoT network. Expect "moved: ... (now at <new address>)". Set `remote.address` (or
   NEEO_REMOTE_IP) to the new address and restart, so the live picture keeps working (it goes only to that address).
6. Reboot the remote once: it should come back on the new network (the file was written).
7. Moving back: the old network as a second `remote.wifi` entry, same procedure.

If a move leaves the remote unreachable on both networks (not expected), it keeps the old file: a reboot (hold POWER)
joins the old network again.
