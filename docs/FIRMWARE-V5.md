# Remote app firmware v5: Wi-Fi power policy LOW_LATENCY (2026-12-16)

v5 = v4 + three 2-byte code patches (P13 to P15). v3w = v3 + the same three patches, as a fallback in case the v4 device test fails. Both are built and verified offline; **not served, not installed, not tried on the remote**. `data/brain/fw-patch` still says `v4`.

Goal: the remote's Wi-Fi (TI CC3100) should answer quickly while the remote is awake. On the device a picture fetch takes about 0.42 s and a ping to the remote takes 16 to 214 ms (average about 105 ms). That spread is typical of 802.11 power save: the access point holds frames for a dozing station until its next beacon wake-up.

Answer: **feasible as a permanent policy change, not as a wake/sleep toggle.** v5 sets `SL_LOW_LATENCY_POLICY` once and leaves it. The reasons the toggle was not built are in section 3. Whether the latency actually drops has to be measured on the remote.

Address convention as in FIRMWARE-V3.md: file offset = address − `0x080E0000`. "Verified" means read in the disassembly, and for the patches also run in an emulator. "Inferred" means it follows from the code or TI's documentation but was not measured.

---

## 0. The builds

| | v5 | v3w |
|---|---|---|
| Image | `data/firmware/v5/neeo_release.bin` | `data/firmware/v3w/neeo_release.bin` |
| Size | 1 065 468 bytes (same as stock) | the same |
| crc (manifest `<crc>`, POSIX cksum) | **`0x8a980ea2`** | **`0x0091dfd2`** |
| Base | v4 (`0xb11fc2c5`) | v3 (`0x3b1613b5`) |
| Differs from base | 6 bytes at the three sites, plus the 4-byte header cksum | the same |
| Version bytes | 0.53.8, unchanged | the same |
| sha256 | in `build.json` and `verify.json` | the same |

- **Build:** `python3 tools/fw/build_v5.py` builds both; `build_v5.py v5` or `build_v5.py v3w` builds one. It pins the base (sha256, crc, and the base's own `verify.json` must vouch for it), asserts the stock and base bytes at every site, applies the bytes from `tools/fw/v5_patches.py` and recomputes the header cksum.
- **Verify:** `python3 tools/fw/verify_v5.py` runs **29 of 29** checks per build (58 in all) and writes `verify.json` into each folder. That includes the base's own verifier run on the new image (section 4).
- **Patch listing:** `python3 tools/fw/v5_patches.py` (read-only) shows old and new instructions and checks the surrounding instructions. Add `--image data/firmware/v4/neeo_release.bin` to check against v4.
- **Gate:** `src/fwpatch.js` has `CODE_PATCHES.v5` (the 9 v4 pins + 3) and `CODE_PATCHES.v3w` (the 5 v3 pins + 3), both in offset order, and `FW_BUILDS.v5 = 'v5'`, `FW_BUILDS.v3w = 'v3w'`. `npm test`: **30 of 30** pass (5 new tests; the switch test now maps `v5` and `v3w`).

---

## 1. Findings

### 1.1 Where the power policy is set (Verified)

`sl_WlanPolicySet(type, policy, pVal, len)` is `0x0810E6C8`. Its argument bytes go straight into the host command (`0x0810DBEC` with command descriptor `0x081D5700`). It has five callers, and only one sets the power-management policy (type `0x30`):

| Call | Where | What |
|---|---|---|
| `0x0810BBC2` | disconnect `0x0810BB98` | connection policy (`0x10`) 0 |
| `0x0810BD04` | `cc3100_network_save_and_enable_fastconnect` `0x0810BCC0` | connection policy 3 (auto + fast connect) |
| `0x0810C1D4` | `cc3100_config_update` | connection policy 0 |
| `0x0810C216` | `cc3100_config_update` | scan policy (`0x20`) 0 |
| **`0x0810C24C`** | **`cc3100_config_update`** | **PM policy (`0x30`) 0 = `SL_NORMAL_POLICY`** ("Failed to set power mode" on error) |

The `cc3100_config_update` worker is at `0x0810C1C8`. It is reached only through its wrapper `0x0810C3D4`, which is called once at boot from `BootStageHighLevel` (`0x080ECF14`). The wrapper reads the file `config_version` from the CC3100's serial flash (`0x0810C0C8`). If that is 2, it returns. Otherwise it logs "CC3100 config outdated, updating..." and runs the worker, which does the following in order:
1. Connection policy 0.
2. Delete all profiles.
3. Disconnect.
4. DHCP on.
5. Scan policy 0.
6. TX power at full (`sl_WlanSet(1, 10, …)`, "Failed to set full power").
7. **PM policy NORMAL.**
8. mDNS off, device name `TR2-NEEO-<mac>`, RX filters cleared, profiles 0 to 6 deleted, country `JP`.
9. **Writes `config_version` = 2** (`0x0810C2F6`: `movs r0,#2` → `0x0810C148`).
10. `sl_Stop` / `sl_Start`.

So on a remote that has already booted 0.53.8 once, the app **never sets the power policy at all**. The CC3100 keeps the one it stored. TI's sample code describes the power policy as one of the "persistent settings stored in NVMEM (viz. connection profiles & policies, power policy etc)". `NORMAL` is also the CC3100's default. **Current policy on the device: `SL_NORMAL_POLICY` (Inferred from the code; it cannot be read back without new code).**

The Wi-Fi credentials are not taken from the CC3100's stored profiles. Every connect (`0x0810BD48`) passes the SSID and key from `/flash/appconfig.xml` to `sl_WlanConnect` (`0x0810E4DC`) and then saves a profile again. So deleting the profiles in config_update is harmless, and stock does the same thing after every CC3100 service-pack update.

### 1.2 Sleep and wake do not touch the CC3100 (Verified)

The sleep sequence is `0x080F1050`:
1. `0x080F0BAC` dims (state 1) and waits up to about 10 s for activity.
2. `SuspendThreads` `0x080F0FC0` (state 6) parks every registered thread, the Wi-Fi ones included.
3. `PutHardwareToSleep` `0x080F0878`: 6LoWPAN radio, touch and accelerometer, LCD and so on.
4. State 7, then STOP mode (`0x08109ECC`: `SCB->SCR |= SLEEPDEEP; WFE`).
5. On wake: `WakeUpHardware` `0x080F09F4`, `ResumeThreads` `0x080F102C`, state 0, and an immediate poll (`0x080EB554`).

Nothing on this path calls `sl_Stop`, `sl_WlanPolicySet` or the CC3100 hibernate pin. The CC3100 stays powered and associated, under its stored policy, while the STM32 sleeps. The only `sl_Stop`/`sl_Start` outside boot is the link-recovery reset in `CheckConnection` (`0x08101D72` / `0x08101D7E`).

### 1.3 What the policies mean (TI documentation)

From TI's SimpleLink API docs and the CC3100 NWP power-policy page:

| Policy | Value | Behaviour |
|---|---|---|
| `SL_NORMAL_POLICY` | 0 | Default. Wakes for every beacon; the device enters low power based on predicted activity |
| `SL_LOW_LATENCY_POLICY` | 1 | Low-power deep sleep (LPDS) still enabled. A **high threshold before entering 802.11 power save**, so the device stays awake longer after traffic. "Low device latency" |
| `SL_LOW_POWER_POLICY` | 2 | Deep sleep at once, wakes only at DTIM |
| `SL_ALWAYS_ON_POLICY` | 3 | Never enters 802.11 power save or low-power modes |
| `SL_LONG_SLEEP_INTERVAL_POLICY` | 4 | Skips DTIMs up to a maximum interval |

CC3100 datasheet currents:
- Hibernate: 4 µA.
- LPDS: 0.115 mA.
- Idle connected (DTIM 1): **0.69 mA** average.
- Receiving: tens of mA. About 50 mA, from memory of the datasheet; not re-checked.

`ALWAYS_ON` keeps the receiver on, roughly 50 mA against 0.69 mA, all the time, **including while the remote sleeps**, because nothing switches it back (1.2). Rejected.

---

## 2. The patches

| Patch | Site (file offset) | Old | New | What it does |
|---|---|---|---|---|
| **P13** | `0x0810C248` (`0x2C248`) | `2146` `mov r1, r4` (r4 = 0) | `0121` `movs r1, #1` | The PM call at `0x0810C24C` passes `SL_LOW_LATENCY_POLICY` |
| **P14** | `0x0810C3DC` (`0x2C3DC`) | `0228` `cmp r0, #2` | `0328` `cmp r0, #3` | The config update runs unless the stored version is 3 |
| **P15** | `0x0810C2F6` (`0x2C2F6`) | `0220` `movs r0, #2` | `0320` `movs r0, #3` | The config update stores version 3 |

P13 alone would do nothing on this remote: config_update never runs again once the version is 2. P14 and P15 make it run **once**, on the first boot of v5, and then store 3. That one-off run is exactly the stock path, with one argument changed. `movs` sets the flags where `mov r1,r4` did not; the next instruction (`movs r0,#0x30`) sets them again, so nothing reads them.

**Revert is automatic.** v4, v3 or stock read 3, see "not 2", run their own config_update once (with `SL_NORMAL_POLICY`) and store 2 again. Emulation confirms the stock wrapper runs the worker for every version but 2.

---

## 3. Why not "low latency while awake, stock policy while asleep"

That was the brief, and it was looked at. It is not built, for three reasons:

1. **Flash wear (main reason, Inferred).** The PM policy is a persistent NVMEM setting. Setting it on every wake and every sleep would write the CC3100's serial flash twice per sleep cycle. The remote sleeps after 30 s idle, so 50 to 200 cycles a day means 100 to 400 writes a day, or 36 000 to 146 000 a year. Typical SPI NOR endurance is about 100 000 erase cycles per sector. Whether the network processor rewrites its file when the value is unchanged, and how it spreads the writes, is not documented. That same flash holds the CC3100 service pack, so worn-out flash would cost the remote its Wi-Fi.
2. **Sleep path ordering (Verified).** `PutHardwareToSleep` (`0x080F0878`) runs after `SuspendThreads`, when the Wi-Fi threads are parked. A synchronous SimpleLink command from there could wait for a thread that is not running. The only safe spot is the start of `0x080F1050`, before `SuspendThreads`, and the matching one after `ResumeThreads` (`0x080F102C`). Both would need new code in a cave (about 30 bytes each: two `sl_WlanPolicySet` calls and their arguments). That is buildable, but it does not solve point 1.
3. **Low latency already relaxes when idle.** Per TI, `LOW_LATENCY` keeps LPDS. It differs from `NORMAL` mainly in staying in active mode longer after traffic before entering 802.11 power save. While the remote sleeps it sends nothing itself, so it should spend nearly all its time at the same DTIM-wake LPDS floor (0.69 mA idle connected) as under `NORMAL`.

If a device test shows a clear drop in sleep battery life, a v5b with the toggle at the two sites above can be built, accepting the flash writes. Or go back to v4.

### Battery reasoning (Inferred; to be measured)

- **Awake (screen on):** extra current only in the tail after each burst of traffic. At ~50 mA receive against the ~1 mA power-save average, each extra 100 ms of awake tail costs about 5 mAs (1.4 µAh). The screen backlight and the STM32 are far larger loads while awake, so this is noise.
- **Asleep:** only frames from the network (broadcast, multicast, ARP, mDNS on the IoT VLAN) wake the CC3100. If each one now starts a longer active tail, the cost is (frames per minute) × (extra tail) × 50 mA. For example, 10 broadcasts a minute × 0.2 s extra gives about 1.7 mA average on top of ~0.7 mA. That would be a real loss in standby. The tail length under `LOW_LATENCY` is not published, so this is the number to measure.
- **Measure it:**
  - Note the battery % at night with the remote asleep off the dock, and again the next morning: once on v4, once on v5.
  - Compare with v4's drop per hour.
  - A drop more than about 1.5× v4's means the toggle (v5b) or reverting.

### What to expect on latency (Inferred)

`LOW_LATENCY` should help frames that arrive while the remote is in the middle of an exchange, such as a run of picture fetches, a poll, or a key and its follow-up polls. The first frame after an idle gap longer than the power-save threshold still waits for the next beacon (up to ~102 ms). Measure:
- Ping RTT to the remote while it is awake, with `ping -i 0.2` (inside a burst) and `ping -i 2` (idle gaps), before and after.
- The guilogger "Image downloaded in %lldms" lines, and the brain-log gaps between picture GETs on a page of uncached pictures.

---

## 4. Checks (verify_v5.py, 29 of 29 per build)

1. **Against the base (v4 or v3).** Same length, version and ROMFS. Only 8 bytes differ: 6 at the sites and the header cksum. Undoing the patches gives the base exactly. The base's own code patches are untouched and no site overlaps them. The vector table is untouched, the image fits the slot, and before the ROMFS it is stock except at the pinned sites.
2. **Disassembly.** Stock bytes as expected, and the instructions around each site are the stock ones (proves the place). The new bytes read as `movs r1, #1`, `cmp r0, #3` and `movs r0, #3`.
3. **Callers.** The config read and write, the worker and the wrapper each have exactly one caller. `sl_WlanPolicySet` has the five stock callers, and type `0x30` only at `0x0810C24C`.
4. **Emulation (unicorn, on the image itself):**
   - **Wrapper, stored version −1, 0, 1, 2, 3, 4, 256:** the new image runs the update for all but 3; stock runs it for all but 2.
   - **The whole worker, every callee stubbed:** the same 29 calls as stock, in the same order, with the same arguments, except two. Policy (0x30, **1**) where stock has (0x30, 0), and version write **3** where stock has 2. The return value is the same.
5. **Pins.** `CODE_PATCHES.v5` / `.v3w` in `src/fwpatch.js` = the base pins plus exactly these sites, in offset order. `FW_BUILDS` maps the word.
6. **Recovery, bootloader, folder.** The stock recovery and bootloader are unchanged (pinned sha256). The folder holds only the image and its json.
7. **The base's verifier on the new image.**
   - v5: all 35 verify_v4 checks ran; 32 pass. The 3 that compare code at the v4 sites only fail by design and are replaced by check 1.
   - v3w: all 23 verify_v3 checks ran; 20 pass, with 3 failing by design, the same way.

---

## 5. Risks

- **Not tried on the device.** The CC3100 behaviour under `LOW_LATENCY` (battery and latency) is TI's description, not a measurement.
- **The one-off config update on first boot.** It deletes and re-creates the CC3100's stored Wi-Fi profile and restarts the CC3100, so the first boot takes a few seconds longer. This is the stock path, run after every CC3100 service-pack update; the credentials come from `/flash/appconfig.xml`, not the CC3100. If a step fails, the version is not written and it retries next boot, as stock.
- **Flash.** One extra config write on install and one on revert. Nothing per sleep.
- **Standby drain** (section 3) is the main unknown.
- **Recovery** is as for v2 to v4: the bootloader menu with a known-good build served. The bootloader and recovery are never touched.

---

## 6. Per-picture keep-alive (secondary, report only, not built)

Every picture opens and closes its own TCP connection. The path:
- `ContentCollector` → `0x080F06B8` → `0x080F05F4` → `0x0810149C` → `0x08101384`.
- `0x08101384` takes an `HTTPCli` slot from `WiFiSocketPool` (`0x08100C6C` acquire, `0x08100CC8` release) and runs `0x08100EAC` → GET `0x081007E4`.
- **`0x081007E4` builds an `HTTPCli_Struct` on its own stack** (about 0xC0 bytes) and connects with a 3 s timeout (`0x081006C0`). It sets the `Host` and `Accept-Encoding: gzip` fields, sends (`0x0810FF54`) and reads the whole body (`0x0810033C`). Then it **always** disconnects (`0x0810FD00`, on both the error and the success path).

**Feasible, but it is new code, not a byte patch.** What it would take:
- Move the client struct to static RAM (one per pool slot, or one for the ContentCollector thread).
- Skip the connect when that struct is still connected to the same host and port.
- Skip the disconnect on success when the response was read to its end and did not say `Connection: close`.
- On a send error over a kept socket, disconnect, reconnect once and resend.
- Disconnect before sleep, since the socket would not survive a long sleep.

That is roughly 150 to 300 bytes of Thumb code in a cave, plus RAM for the struct, and hooks at `0x081006C0` (the connect) and the two `0x0810FD00` calls in `0x081007E4`. It saves one TCP handshake per picture (one RTT, about 105 ms today) and the CC3100 socket open and close. Our server already keeps idle connections for 75 s. Try `LOW_LATENCY` first: if it brings the RTT down to a few ms, keep-alive is worth much less.

---

## 7. Install and revert (not done; for the owner)

Install (after the v4 test):
1. Put `v5` in `data/brain/fw-patch`, or `v3w` if v4 failed.
2. Restart the server. The running server loaded `src/fwpatch.js` before these pins existed, so it would treat the word as off.
3. Restart the remote on the dock. It downloads all three files; check the log for the gate passing with crc `0x8a980ea2` (v5) or `0x0091dfd2` (v3w).
4. Open the bootloader menu: hold POWER 15 s, press POWER + MUTE, then OK.
5. On the first boot the remote log should show "CC3100 config outdated, updating..." once, then connect as usual. It should not show that line on the next boot.

Two restarts within two minutes trip the crash guard. Then set `data/brain/mode` back to `ours`.

Revert: put `v4` (or `v3`) back in `data/brain/fw-patch` and repeat steps 2 to 4. The old firmware logs "CC3100 config outdated" once and sets `SL_NORMAL_POLICY` again.

What to check after install:
- The latency figures in section 3, before and after.
- An overnight battery drop on the remote while it is off the dock, compared with v4.
- Wi-Fi reconnect after a long sleep still works (unchanged code, but the policy affects how the AP sees the remote).
