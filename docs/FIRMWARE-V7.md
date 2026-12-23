# Remote app firmware v7: JN5168 keepalive reset only while the radio is on (2026-12-19)

v7 = v6 + two code patches (P16, P17). Built and verified offline; **not served, not installed, not tried on the remote**. `data/brain/fw-patch` still says `v6`.

Goal: with the brain unplugged, the remote's log repeats "check_keepalive: Keepalive timeout, resetting JN" about every 10 s while it is awake (docked included), and pulses the JN5168's reset line each time. v7 keeps the stock behaviour when the 6LoWPAN setting is on and skips the keepalive test when it is off. We already serve `<appConfig ... neeolink="false"/>` in gui_xml, so on our server the setting is off.

Address convention as in FIRMWARE-V3.md: file offset = address − `0x080E0000`. "Verified" means read in the disassembly, and for the patches also run in an emulator. "Inferred" means it follows from the code but was not seen on the remote.

---

## 0. The build

| | v7 |
|---|---|
| Image | `data/firmware/v7/neeo_release.bin` |
| Size | 1 065 468 bytes (same as stock) |
| crc (manifest `<crc>`, POSIX cksum) | **`0xeb61216f`** |
| sha256 | `c2f5c6ffb71c493bb00faecedc41451863c223a408b95d0f0bc34c1a3f85f5f4` |
| Base | v6 (`0x401b07de`) |
| Differs from base | 28 bytes at the two sites, plus the 4-byte header cksum |
| ROMFS | v6's, byte for byte (so the 41-glyph ico28 is kept) |
| Version bytes | 0.53.8, unchanged |

- **Build:** `python3 tools/fw/build_v7.py`. It pins the base (sha256, crc, and v6's own `verify.json` must vouch for it), asserts the stock **and** v6 bytes at every site (any difference aborts), checks that the new bytes disassemble as intended, applies the bytes from `tools/fw/v7_patches.py` and recomputes the header cksum. The recovery and bootloader images are never read or written.
- **Verify:** `python3 tools/fw/verify_v7.py` runs **37 of 37** checks and writes `verify.json` (section 4).
- **Patch listing:** `python3 tools/fw/v7_patches.py` (read-only) shows old and new instructions and checks the surrounding instructions. Add `--image data/firmware/v6/neeo_release.bin` to check against v6.
- **Gate:** `src/fwpatch.js` has `CODE_PATCHES.v7` (the 12 v6 pins + 2, in offset order) and `FW_BUILDS.v7 = 'v7'`. `npm test`: **35 of 35** pass (2 new tests; the switch test now maps `v7`).

---

## 1. Findings (Verified, disassembly of 0.53.8)

- **check_keepalive** is inline in the JnAsyncHandler thread (`0x08105EDC`, "JNASYNC", created at `0x08106858` during BootStagePeripherals "Init SixLoWpan..."). Each loop iteration reads the time (seconds) and compares it with the time of the last keepalive (message id 0xd from the JN, stored at `0x20001D8C`): `ldr r3,[sp,#0x30]; ldr r2,[r5]; subs r3,r3,r2; cmp r3,#9; ble 0x08105F6E` at `0x08105F48`. Over 9 s, it logs the message, calls `0x08106ADC` (JN reset line `0x6d402` low 50 ms, high, wait 100 ms; **only the JN**, not the remote) and restarts the timer. Then, timeout or not, `0x08105F6E` calls ImAlive for the software watchdog and waits for the next JN message.
- **The 6LoWPAN flag** is the byte `0x20000369`: 1 at boot (`.data`), set to `SIXLOWPAN_ENABLE == "true"` by the settings-changed handler `0x08102054` on every settings change, forced to 1 by StartPairing (`0x080EF17A`). `SIXLOWPAN_ENABLE` is setting key 9, written only by gui_xml `<appConfig neeolink="...">` (`0x080F918A`). In stock the flag only decides whether SixLoWpanService::SetState (`0x0810233C`) reports the link as connected. It does not gate the JN start or the keepalive. Its three users (literal words) are `0x081020AC`, `0x081021C4` and `0x081023AC`.
- **"No keepalive from thread [%s], rebooting."** (`0x080F005A`) is a different mechanism: the software watchdog. Any registered thread silent for over 30 s triggers FATAL ERROR and a full reboot. JNASYNC is registered, so the patch must never hold that thread, and it doesn't (section 4).

---

## 2. The patches

| Patch | Site (file offset) | Old bytes | New bytes | What it does |
|---|---|---|---|---|
| **P17** | `0x08105F48` (`0x25F48`), 8 bytes | `0c9b2a689b1a092b` `ldr r3,[sp,#0x30]; ldr r2,[r5]; subs r3,r3,r2; cmp r3,#9` | `c14a527a55f0e2ba` `ldr r2,[pc,#0x304]; ldrb r2,[r2,#9]; b.w 0x0815B514` | Loads the flag: the literal at `0x08106250` is the function's own stock pool word `0x20000360`, +9 = `0x20000369`. Then goes to the cave. The stock `ble` at `0x08105F50` stays. |
| **P16** | `0x0815B514` (`0x7B514`), 20 bytes | head of `__aeabi_l2f` (libgcc): `50ea0102 08bf 7047 11f00043 02d5 4042 61eb4101` | `0c9b22b12a689b1a092baaf717bdaaf724bd00bf` | The cave, below |

P16 code:
```
0815b514: ldr   r3, [sp, #0x30]   ; now, as stock 0x08105F48
0815b516: cbz   r2, OFF           ; flag 0: radio off
0815b518: ldr   r2, [r5]          ; last keepalive, as stock 0x08105F4A
0815b51a: subs  r3, r3, r2        ; as stock 0x08105F4C
0815b51c: cmp   r3, #9            ; as stock 0x08105F4E
0815b51e: b.w   0x08105f50        ; back to the stock ble: stock registers and flags
OFF:
0815b522: b.w   0x08105f6e        ; the stock no-timeout path (ImAlive, wait for the JN)
0815b526: nop                     ; pads to 0x0815B528, the rest of __aeabi_l2f (shared with __aeabi_ul2f)
```

- **Flag != 0** (neeolink "true", or after StartPairing): at the `ble`, r0 to r12, sp, lr and N Z C V are exactly the stock values. Everything after it is stock: timeout, log, reset.
- **Flag 0** (neeolink "false", which we serve): the code goes straight to the no-timeout path. No log line, no reset. Only r2 and r3 differ from stock, and both are dead there: the next instructions are `ldr r0, =SWWatchdog; bl ImAlive`, and every later use reloads them. The thread reaches ImAlive as before.
- The patch writes nothing to memory and adds no literal.

### The cave: why it is safe (Verified, re-checked by verify_v7 on every run)

`__aeabi_ul2f` (`0x0815B504`, unsigned 64-bit to float) and `__aeabi_l2f` (`0x0815B514`, signed) share their body from `0x0815B528`. Only `__aeabi_l2f`'s own head, `0x0815B514..0x0815B527`, is reused:
- In stock and v6 there is no B, BL, B.W, Bcc(.W), CBZ or CBNZ of any form into `0x0815B514..0x0815B527` from outside. There is no pointer word (with the Thumb bit) into it anywhere in the image, and no MOVW of its address. `__aeabi_l2f` has no caller. `__aeabi_ul2f` has its seven stock callers, all to `0x0815B504`.
- Nothing falls into it: the code before it ends in `b 0x0815B528; nop`.
- `0x0815B528` onwards is unchanged. In v7 it is reached only from `__aeabi_ul2f` (`0x0815B510`); in stock also from l2f's own `bpl` at `0x0815B520`, which is now gone. Nothing in the cave falls into it: the last instruction is `nop` after an unconditional `b.w`.
- In v7 the only way into the cave is P17's `b.w` at `0x08105F4C`.
- Nothing in stock branches into the middle of the P17 site (`0x08105F4A..0x08105F4F`).
- The cave is new. It doesn't touch v4's P9 cave (`0x0815AC78`) or any v3 to v6 site.

---

## 3. What to expect

- **Log:** with `neeolink="false"`, no more "Keepalive timeout, resetting JN" while the remote is awake. Exception: shortly after boot, before the first settings change clears the flag (see risks).
- **The JN** is still initialised and reset once at boot by stock code, and the boot-time JN version check and upgrade path are untouched. So v7 can't fall into the "Failed to upgrade JN" FATAL boot loop that a held-in-reset JN would cause. After that it is simply no longer reset.
  - The JN keeps its power and its own firmware. Whatever it does without a brain (Inferred: tries to join, radio on) continues; v7 removes the reset cycle, not the radio.
  - The stock "JN sleep" signal (pin `0x34402` low) on STOP sleep is unchanged.
- **Pairing over the radio** still works: StartPairing sets the flag to 1, so the stock keepalive runs during pairing.
- **To get the stock behaviour back without reflashing:** serve `neeolink="true"`, then Settings → Reload.

---

## 4. Checks (verify_v7.py, 37 of 37)

1. **Against v6.**
   - Same length, version and ROMFS.
   - The only differing bytes are the two v7 sites (28 bytes) and the header cksum. Undoing them gives v6 byte for byte.
   - The v3, v4 and v5 code patches are unchanged and no site overlaps them.
   - The vector table is untouched.
   - The cksum agrees between our code, `cksum(1)` and `build.json` (`0xeb61216f`), and differs from every earlier build.
2. **Disassembly.**
   - At both sites the stock and v6 bytes are the expected ones, and the instructions around each site are the stock ones in stock and in v7.
   - The new bytes read back (capstone) as exactly the listing above:
     - P17: `ldr r2, [pc, #0x304] ; ldrb r2, [r2, #9] ; b.w #0x815b514`
     - P16: `ldr r3, [sp, #0x30] ; cbz r2, #0x815b522 ; ldr r2, [r5] ; subs r3, r3, r2 ; cmp r3, #9 ; b.w #0x8105f50 ; b.w #0x8105f6e ; nop`
3. **Cave, site, flag.**
   - The cave was dead; nothing falls into it; P17 is the only way in; the code after it and `__aeabi_ul2f`'s callers are unchanged.
   - Nothing branches into the middle of the site.
   - The literal at `0x08106250` is `0x20000360` in stock, v6 and v7.
   - The flag has only its three stock users.
   - The no-timeout path starts with `ldr r0; bl ImAlive`.
4. **Emulation (unicorn), v7 against stock, from `0x08105F48` to the two targets of the stock `ble`.** The grid covers flag 0, 1, 2 and 0xFF; keepalive age −5, −1, 0, 1, 5, 8, 9, 10, 11, 30, 1000 and 2^31−1 s; three base times; three sets of starting N Z C V flags.
   - **Flag != 0:** same target, same r0 to r12, sp, lr, same N Z C V and same RAM as stock in every case. Stock times out for exactly the ages over 9 s.
   - **Flag 0:** always `0x08105F6E`; every register but r2 and r3 as stock; RAM untouched.
   - Every path reaches a stock target within 10 instructions.
5. **Pins.** `CODE_PATCHES.v7` is the 12 v6 pins plus exactly these two sites and bytes, in offset order, and `FW_BUILDS.v7 = 'v7'`. Before the ROMFS the image is stock except at the 176 pinned bytes.
6. **Recovery and bootloader.** The stock recovery and bootloader are unchanged (pinned sha256), and `data/firmware/v7` holds only the image and its two json files.
7. **The chain.** verify_v6 runs on v7, and through it verify_v5, v4, v3 and v2. All checks ran (v6:35 v5:29 v4:35 v3:23 v2:40). At each level exactly the pinned checks fail, all by design:
   - **v6:** 4 fail. Three compare the code with v5 or v6's pins; the fourth is the roll-up of the verify_v5 run.
   - **v5:** 5 fail. These are v6's 4 plus "before the ROMFS: stock except the pinned sites", which compares against v5's pin list.
   - **v4, v3, v2:** the same checks fail as on v6.
   - Every code-site, disassembly and emulation check of v3, v4 and v5 still passes on v7.

---

## 5. Risks

- **Not tried on the device.** Everything above comes from static analysis and emulation of the patched instructions.
- **A reset or two early in boot (Inferred).** The flag is 1 in `.data` and the JNASYNC thread starts in BootStagePeripherals. Settings are loaded later (`0x080ECF6E`), and gui_xml's `neeolink` arrives later still. Until the first settings change runs the handler, the stock keepalive is live, so expect at most one or two "resetting JN" lines in the first tens of seconds.
  - Whether `neeolink="false"` is already in `/flash/appconfig.xml` at that point depends on a stock save path (CheckConnection "Brain found, all good" saves the settings).
- **StartPairing forces the flag to 1.** This is the intended stock behaviour, but after a pairing attempt the resets come back until the next settings change, for example a gui_xml reload.
- **A hung JN is no longer reset while the flag is 0.** That is the point of the patch, and the radio is unused with the brain unplugged. Turning the radio back on means `neeolink="true"` plus a reload, not only a brain.
- **Battery.** The reset cycle stops, but the JN stays powered and its firmware may keep its radio active (Inferred). The saving has to be measured. The bigger lever would be keeping the JN asleep, which v7 doesn't attempt.
- **The cave.** If anything reached `__aeabi_l2f` through a computed address that static analysis can't see, it would now run P16's code. No such reference exists: no pointer word, no MOVW, no branch of any form. A signed 64-bit integer to float conversion isn't used anywhere visible; the unsigned one is, and it is unchanged.
- **Recovery** is as for v3 to v6: a bad app is replaced through the bootloader menu with an earlier build served. The bootloader and recovery are never touched; the manifest gate still pins them to stock.

---

## 6. Install and revert (not done; for the owner)

Install (same steps as v5/v6):
1. Put `v7` in `data/brain/fw-patch`.
2. Restart the server. A server started before these pins existed treats `v7` as off.
3. Restart the remote on the dock. It downloads all three files; check the log for the gate passing with crc `0xeb61216f`.
4. Open the bootloader menu: hold POWER 15 s, press POWER + MUTE, then OK (never MENU).

Two restarts within two minutes trip the crash guard. Then set `data/brain/mode` back to `ours`.

What to check after install:
- The Home header still shows v6's icons. The ROMFS is v6's, so `#e126` to `#e128` must still draw.
- `data/brain/remote.log` / guilogger: no "Keepalive timeout, resetting JN" a minute after boot with the remote awake on the dock. At most one or two lines right after boot.
- No "No keepalive from thread [JNASYNC]" and no unexpected reboot over an hour on the dock.
- An overnight battery comparison with v6, off the dock.

Revert: put `v6` back in `data/brain/fw-patch` and repeat steps 2 to 4. Nothing persistent changes with v7: no setting, no CC3100 config, no JN firmware.
