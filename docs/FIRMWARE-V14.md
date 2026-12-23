# Remote app firmware v14: an update that does not need the picture slots (2026-12-22)

v14 = v13 with two changes to the app's own update path, and its own version **0.54.14**. Built and verified offline
(`tools/fw/build_v14.py`, `tools/fw/verify_v14.py`, 36 of 36 checks, emulation included). Not yet installed.

The second goal of this round, changing the remote's Wi-Fi from our server without the brain, is designed in §5. It is
**not in v14**. §5.4 says why, and what it needs.

## 1. Why

Every failed install so far (v11, v12 from v10; FIRMWARE-V12.md §7, FIRMWARE-V13.md §1) ran out of picture slots. The
app's update (`Upgrade` 0x080F6B80 → `DownloadBinaries` 0x080F6548 → `ReadResponse` 0x0810033C) asks the GUI library's
`GenericSlotFactory` (0x080FF4E0, GUILib table +0x4c) for the image buffer with the "split" flag set. The flag divides
the request by four: 1 065 487 bytes become 266 371 bytes, which is the **Generic300k** class. The download then grows
a chain of four Generic300k slots (append 0x0811724E, grow 0x080FC5F4 with five LRU evictions).

Generic300k is the class every 300 x 300 picture card uses (139 001 to 300 000 bytes decoded). The pool has 7 slots
(32 MiB layout) or 16 (64 MiB layout). The start-up screens hold 2 of them for good: the spinner and one more. v10's
200 x 191 logo held a third. Whatever the server has just shown can hold the rest, and pinned pictures cannot be
evicted. v13 moved the logo out of that class. The download still depends on the same pool the cards fill.

## 2. What changed

| Site | v13 | v14 |
|---|---|---|
| P29 `0x080F6D12`..`0x080F6D2F` (Upgrade, before `bl DownloadBinaries`) | the three image holders: pointer 0, split byte 1 | the same 30 bytes rewritten. The app holder's split byte is **0**. Recovery's and bootloader's stay 1. Same registers and arguments. |
| P30 `0x080F6D42` (Upgrade's failure log) | `bl 0x080F984C` (the logger) | `bl 0x0815B408` (P31) |
| P31 `0x0815B408`, 20 bytes in the dead `__aeabi_fadd` body after v12's cave | dead code | the same log line (the fifth argument copied), then `bl 0x080F2404` (the ReloadGUI push action), `pop {r4, pc}` |
| P21 `0x081653D4` | "0.54.13" | "0.54.14" |

Everything else is v13's byte for byte, including the ROMFS. 52 bytes change, plus the header cksum. The image is still
1 065 468 B, with header version 0.53.8. Pins: `CODE_PATCHES.v14` = v13's, with P21 replaced, plus P29, P30 and P31;
`FW_VERSIONS.v14 = '0.54.14'`.

- crc `0xf000b3ef`
- sha256 `615d39362437d5ec5d35f85a24bb087b3327af42229a2e86566411683e1affb4`

### 2.1 P29: the app image in one Generic1200k slot

Without the split flag, `ReadResponse` asks for Content-Length + 0x13 bytes as one request. The factory searches its
key table for the first class whose key (the pool stride) is not below the request. The table is filled at
0x080FFC28.., and `verify_v14.py` reads its keys and allocator words from the code.

| Image | Bytes + 0x13 | v13 (split) | v14 |
|---|---|---|---|
| app | 1 065 487 | 266 371 → **Generic300k x 4**, chained | **Generic1200k x 1** (key 0x124F90 = 1 200 016) |
| recovery | 415 635 | 103 908 → Generic139k x 3 | the same |
| bootloader | 253 971 | 63 492 → Generic64k x 4 | the same |

Room: 1 200 000 − 1 065 487 = **134 513 bytes**. The app image can grow to 1 199 981 bytes before it outgrows the class.

Who else uses Generic1200k: only a request of more than 720 016 bytes (key 0xAFC90). That means a picture over
720 000 bytes decoded, or a gui_xml / guidata body that big after inflating.

- v13's ROMFS has one such picture: `bg-dithered.jpg`, 480 x 800 x 2 = 768 000 B. It is held from boot.
- Every slab report on record (v7 to v13, including v13's first one at 19:57:33 on 22 Dec) reads
  `Generic1200k : allocated=1, maxallocated=1`.
- Our server's largest picture in the logs decodes to 451 584 B. The gui_xml is 219 532 B.

Pools (the slab set-up 0x080FF8C8; the SDRAM probe value 0x2000000 selects the first):

| Layout | Generic1200k slots | held from boot | free for the image | Generic300k slots | held from boot |
|---|---|---|---|---|---|
| 32 MiB | 2 | 1 | **1** | 7 | 2 |
| 64 MiB | 3 | 1 | **2** | 16 | 2 |

The Generic1200k allocator (0x080FBF48) evicts least-recently-used holders five times before it gives up, as every
class does. So even an unpinned picture of that class would make room.

**Memory at start is v13's exactly.** The arithmetic:

- The ROMFS (every picture and `startup.xml`) is v13's byte for byte, so the start-up holds the same slots:
  Generic300k 2, Generic1200k 1, Generic32k as v13.
- The slab set-up (0x080FF8C8..0x081001D0) is unchanged, so the pools are the same: 32 MiB layout
  100/50/20/125/20/14/7/7/2, 64 MiB layout 200/100/40/500/160/40/16/16/3.
- The new code runs only inside Upgrade.
- During an update, v14 uses 1 Generic1200k slot where v13 used 4 Generic300k slots. Recovery (3 x Generic139k) and
  bootloader (4 x Generic64k) are unchanged.

Rejected alternatives (§1 of the task):

- **A buffer from the ordinary heap** (`operator new` 0x081523CC, where the pools themselves come from). The image
  object has to be a `GenericSlot` with about eight virtual methods used on this path:
  - +4 delete
  - +8 data
  - +0xc size
  - +0x10 capacity
  - +0x1c crc
  - +0x2c CopyTo
  - +0x34 append
  - +0x44 grow

  The flash writer (0x08128648) and the CRC check (0x08108634) read it through those methods. A new class in a code
  cave means about 200 bytes of new code that cannot be tested offline against the real allocator, and a 1 MB
  `operator new` into a heap whose fragmentation after hours of use is unknown. If it fails, there is no fallback.
- **Streaming to /flash in ReadResponse.** The CRC check (0x08108114 → 0x08108634) compares the downloaded object's
  crc before anything is written ("Tried to save invalid binary, Crc error"). That would mean rewriting the check, the
  writer and the integrity pass (0x081084FC), and a failure halfway would leave a partial `/flash/image`. The stock
  recovery also rewrites `/flash/image` from the network, so that would be safe, but it is far more code to change.

P29 changes one byte of meaning in code that already handles both flag values: every gui_xml and guidata download is
unsplit. It uses a class nothing competes for.

### 2.2 P30 + P31: a failed update reloads the project

On a failure, stock Upgrade logs "Downloading binaries failed." or "CRC and write to flash failed." and returns 1, with
`startup.xml`'s "Remote upgrade" screen still on display. Until now the server's ReloadGUI push (FIRMWARE-V10.md) was
what brought the project back.

v14 calls the same function the ReloadGUI push action runs (0x080F2404, registered by 0x080F3038). When the app state
byte 0x20001600 is 3 (running), it calls `StateManager::RequestGuiReload` (0x080EB640). That function locks the
StateManager mutex (+0x1c), sets the reload flag (+0x15) and unlocks. The update service (0x080F763C) is called from
the StateManager thread's main loop (0x080EB928, "EnterMainLoop") **without** that mutex held. Right after the
service returns, the loop calls `HandleGuiUpdateRequest` (0x080EB688), which sees the flag and reloads ("Reloading GUI...", `TryLoadGui`). If the
update service still holds the connection lock (0x20001574), that reload says "Can't reload gui now, try again later"
and keeps the flag. In state 2 (pairing) nothing happens, as with the push action.

The retry is unchanged. A failed Upgrade leaves the service's "do update" flag set, so the next pass fetches the
manifest again. Our server answers that manifest with the running version after a failure (fwauto), so the pass ends
"Firmware is up to date!".

## 3. Verified offline (`verify_v14.py`, 36 checks) and not

Verified:

- **Against v13:** same length, header, ROMFS and everything after it. Only the four sites differ, and putting v13's
  bytes back gives v13.
- **Disassembly:** every site's stock and v13 bytes are as listed, and the old and new bytes disassemble (capstone) to
  exactly the listed instructions.
- **Branches and the cave:**
  - Nothing branches into the middle of P29's block.
  - Both failures reach P30: the download failure falls through from 0x080F6D34, and the CRC failure branches to
    0x080F6D38 from 0x080F6DC6.
  - Nothing in stock or v13 refers into the cave's part of the dead block. The only way in is P30.
  - The cave leaves only by the logger, the ReloadGUI action and `pop {r4, pc}`.
- **The ReloadGUI action:** 0x080F2404 is the registered callback (the word 0x080F3078 = 0x080F2405), and it tests
  state 3, then `b.w` RequestGuiReload(*0x200015FC).
- **Emulation (unicorn):**
  - Upgrade's holder set-up, from stacks of 0x00, 0x5A and 0xFF: the same registers and arguments at the `bl
    DownloadBinaries` as v13. Only the app's split byte differs (and its 3 padding bytes are now 0).
  - `GenericSlotFactory` on the real key table: app goes to Generic300k in v13 and Generic1200k in v14. Recovery and
    bootloader go to the same allocators as before.
  - Both failure paths, in app states 3 and 2: the log call is v13's exactly. RequestGuiReload(StateManager) is called
    once in state 3, never in state 2. The function returns to 0x080F6D46 with sp and r5..r11 as v13 leaves them.
- **The memory table** (§2.1), the pins (stock + pins = v14, which is what the gate compares) and the stock
  recovery/bootloader sha256.

Not verified offline:

- That the Generic1200k allocator, append and the flash writer handle a 1 MB unsplit object at run time. The same code
  already handles bg-dithered's 768 000 B slot and every unsplit download, but no 1 MB download has gone through it.
- Which pool layout the remote has. Either one leaves a slot free.
- That the reload after a failure looks right on screen. It is the same reload a ReloadGUI push does.
- v14 helps only when v14 is the running app, because the running app does its own download. v13 → v14 still uses
  v13's split download into Generic300k (§6).

## 4. Risks

- A server sending a picture over 720 000 B decoded, or a gui_xml or guidata over 720 016 B after inflating, would use
  Generic1200k slots. If it pinned one, an update would wait on LRU evictions as before. Today the largest is 451 584 B.
  Keep every picture under 720 000 B decoded.
- If the reload after a failure fires while the update service keeps the connection lock, the reload waits ("Can't
  reload gui now"). That is the existing, tested behaviour of HandleGuiUpdateRequest.
- If the download itself fails in a new way, the usual fallbacks still work. Recovery mode needs nothing from the app.

## 5. Changing the remote's Wi-Fi from our server (designed here; superseded by FIRMWARE-V17.md, built as v17)

### 5.1 What the stock app already does (decompile evidence)

- The Wi-Fi settings live in the app's config object at 0x20001608, a map keyed by a byte. The names are in the table
  at 0x20000308: `WIFI_SSID` 0, `WIFI_PASSWORD` 1, ..., `BRAIN_IPV4`, `BRAIN_IPV6`. The `AppConfig` writer 0x080F8CFC
  stores the whole map in `/flash/appconfig.xml`.
- **Every gui_xml already carries Wi-Fi fields the app reads.** `BuildGUI` (0x080F24A0) calls `UpdateFromGuiXml`
  (0x080F90F4) after each successful parse. That reads `<doc><appConfig>` attributes into the map:
  - `wifiSsid` → 0
  - `wifiPass` → 1
  - `guiLoc` → 3
  - `guiDataLoc` → 4
  - `cp6Ipv4` → 7
  - `neeolink` → 9
  - `powerSaveTimeout` → 10
  - `projectId`

  An attribute that is absent is left alone (0x080F86A4). It changes **memory only**: no join, no file.
- The file is written from memory when:
  - pairing joins the new network (`StartPairing` 0x080EF168: `Connect` 0x08100FF8 then the writer);
  - guidata's `brainHostname` changes (`CheckVersionAndProjectOutdated`, "New Brain hostname detected, will update the
    AppConfig.");
  - a lost link is recovered (`CheckConnection` 0x08101CF0: "Brain found, all good.").
- `Connect` (0x08100FF8) joins with map keys 0, 1 and 2. `TryRecoverConnection` (0x08101AE4) checks the brain again,
  then asks zeroconf over the brain's radio, then mDNS by the brain hostname (key 6), and stores a new address in key 7.

So with **any** current build, `wifiSsid` / `wifiPass` in our gui_xml would sit in memory untested. The next file
write would then store them: a lost link recovered, or a brain-hostname change. If they are wrong, the remote joins
nothing at its next start, and the way back is a re-pair through the brain. **The server must never put
`wifiSsid`, `wifiPass`, `guiLoc`, `guiDataLoc` or `cp6Ipv4` in appConfig.** The brain's gui_xml has none of them today
(checked: its appConfig carries projectId, powerSaveTimeout, neeolink), and brain.js passes only those through.

### 5.2 The design (v15)

1. **Server.** A setup-page action "Remote Wi-Fi" reads `NEEO_REMOTE_WIFI_SSID` / `NEEO_REMOTE_WIFI_PASSWORD` from the
   environment (Vaultwarden → `sync-secrets` → `~/.secrets.env` on the NAS), optionally with a brain/server IPv4. It
   arms a one-shot offer for 10 minutes.
   - The next gui_xml **to the remote's known address only** (`isRemote`) carries a new element
     `<wifiMove ssid="…" pass="…" ipv4="…" token="…"/>`. It is never put in appConfig, never written to
     `data/brain/last-*`, and never logged (the log shows the SSID length and a hash).
   - The server pushes ReloadGUI so the remote fetches it.
   - The outcome is logged from what follows: a checkAirkey and guidata from the new network's address with the token
     echoed means success. A guilogger line "wifiMove failed" or the old address coming back means failure.
2. **Firmware.**
   - A hook in `UpdateFromGuiXml` (after its appConfig reads) copies `<wifiMove>` into a pending slot. It never touches
     keys 0/1.
   - A hook in the StateManager loop, at the `(tick & 7) == 0` branch, outside every lock, runs the move when one is
     pending and the app state is 3:
     1. Save keys 0, 1 and 7.
     2. Set the new ones and call `Connect` (0x08100FF8).
     3. Ping the address and verify the project key, as `TryRecoverConnection` does ("Verifying project key with IP").
     4. On success, call the writer 0x080F8CFC.
     5. On any failure, restore keys 0, 1 and 7, call `Connect` again (the old network), and log "wifiMove failed" to
        guilogger. The file is untouched.
   - The pending slot is cleared before the attempt, so a crash during the attempt boots with the old file.
3. **Trust.** Anyone on the LAN who can answer the remote's gui_xml request can already replace its whole interface
   (that is what this server does). The element adds the ability to move the remote to another network, which means
   denying service, or pointing it at another server, or at the same one. Limits:
   - it is accepted only in gui_xml, not in guidata or pushes from other hosts;
   - only once per boot;
   - only with a token the remote echoes back.

   It is not stronger than the existing trust in whoever serves gui_xml. The remote has no TLS and no server key.

### 5.3 Risks of the Wi-Fi move

- `Connect` mid-session drops the HTTP client. The move must run from the StateManager loop with no request in
  flight. The hook point above is between requests, but that is not provable offline.
- The CC3100 keeps its own connection profiles. If `Connect` adds a profile (0x0810BD48 with flag 1), the network
  processor may later join the old or the new network by itself. To check: which simplelink calls 0x0810BD48 makes.
- A wrong password with the old network gone means the old-network fallback fails too. The remote then keeps the old
  file and recovers as today: through the recovery's mDNS / brain fallbacks, or a re-pair.

### 5.4 Why it is not in v14

v14 is the first real test of the normal on-dock route (v13 → v14), and P29 / P31 are small, emulated changes. The
Wi-Fi move is about 150 bytes of new code driving the Wi-Fi chip and the connection state. Its correctness depends on
run-time behaviour that no offline check here can cover: the HTTP client mid-request and the CC3100 profiles. Shipping
both at once would make a failed v14 install impossible to read. Proposal: v15 = v14 + the Wi-Fi move, once v14 has
installed through the dock route. Meanwhile the server code (setup action, env vars, the outcome log) waits for the
firmware, so no dead path ships.

## 6. Install plan

v14 is installed by v13's own update (v13 runs it). This is the **first test of the normal on-dock route since the big
logo went**: v13 holds 2 Generic300k slots at start, as v8 did when it installed v10.

1. Deploy the server (with today's fixes) and copy `data/firmware/v14/` (bin, build.json, verify.json) to the NAS
   firmware folder.
2. `echo v14 > data/brain/fw-patch` on prod. `fw-running` should read v13. The setup page should say v14 can be served.
3. Leave the remote on its dock, idle (no key for a few minutes). fwauto opens the window, the manifest names 0.54.14,
   and the app runs "New Firmware available: 0.54.14", then the startup_RemoteUpgrade screen, then the download, then
   "Let's do it!", then a restart.

   Log lines: `FW local neeo_release.bin … [v14]`, then the new start with `appversion=0.54.14`, then
   `firmware: the remote runs v14`.
4. If it fails ("Failed to append http chunk!" in guilogger, or the window closes), use **install mode**
   (`data/brain/fw-install` = v14, then a POWER-hold restart, FIRMWARE-V10.md §2.2). It starts the download from the small
   install GUI with nothing of ours loaded.
5. If install mode fails too, use **recovery mode** (`data/brain/fw-recovery` = v14, 30 minutes):
   1. Turn the remote off (POWER 15 s).
   2. POWER + MUTE.
   3. MENU (recovery). Every manifest now gets v14's crc (no time window since 22 Dec).

   As on 22 Dec, the recovery install factory-resets, so re-pair through the brain afterwards.
6. After the install, set `fw-patch` to v14 (never leave an older build there). About should say "Patched v14" on
   the first start, because fw-running is now written before that gui_xml is built.

Once v14 runs, every later install uses v14's download: one Generic1200k slot, whatever cards are loaded.
