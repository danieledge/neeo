# Remote app firmware v8: reachable on the dock (2026-12-20)

v8 = v7 + three code patches (P18, P19, P20). Built and verified offline. **Not served, not installed, not tried on the remote.** `data/brain/fw-patch` still says what it said before.

**Goal.** With the remote on its dock, a doorbell pop-up pushed over Wi-Fi (a guidata `<pushAction ... callback="ChangeScreen('<door>',1)"/>`) should reach it within about a second and light the screen. Off the dock, sleep stays stock.

**What it does.** While the remote is on the dock, and `powerSaveTimeout` in gui_xml's `appConfig` is **odd** (for example "31"), v8 does two things:
- It polls guidata about once a second instead of every 30 s.
- A ChangeScreen while the screen is dark requests the same wake as a key press.

With an even value (we serve "30"), v8 behaves exactly as v7.

Address convention as in FIRMWARE-V3.md: file offset = address − `0x080E0000`. Confidence labels:
- **Verified:** read in the disassembly; for the patches, also run in an emulator.
- **Inferred:** follows from the code, but was not seen on the remote.

---

## 0. The build

| | v8 |
|---|---|
| Image | `data/firmware/v8/neeo_release.bin` |
| Size | 1 065 468 bytes (same as stock) |
| crc (manifest `<crc>`, POSIX cksum) | **`0x917f6c1c`** |
| sha256 | `cf04128fb2fe4404f22133e28bed158cd44ae90b538bce59fb08c5036f25ac22` |
| Base | v7 (`0xeb61216f`) |
| Differs from base | 96 bytes at the three sites (93 actually change), plus the 4-byte header cksum |
| ROMFS | v7's (= v6's), byte for byte |
| Version bytes | 0.53.8, unchanged |

- **Build:** `python3 tools/fw/build_v8.py`. It works the same way as build_v7:
  - pins the base: sha256, crc, and v7's own `verify.json` must vouch for it;
  - asserts the stock **and** v7 bytes at every site, and any difference aborts;
  - checks that the new bytes disassemble as intended;
  - applies the bytes from `tools/fw/v8_patches.py` and recomputes the header cksum.
  - The recovery and bootloader images are never read or written.
- **Verify:** `python3 tools/fw/verify_v8.py` runs **50 of 50** checks and writes `verify.json` (section 5).
- **Patch listing:** `python3 tools/fw/v8_patches.py` (read-only) shows old and new instructions and checks the surrounding instructions. Add `--image data/firmware/v7/neeo_release.bin` to check against v7.
- **Gate:** `src/fwpatch.js` has:
  - `CODE_PATCHES.v8`: the 14 v7 pins plus 3, in offset order;
  - `FW_BUILDS.v8 = 'v8'`.
- **Tests:** `npm test` passes **48 of 48**. There are 2 new v8 tests, and the switch test now maps `v8`.

---

## 1. Findings: the power states and what happens in each (Verified unless marked)

The PowerManager object is at `0x20001574`. Its fields:
- `+0x1E`: the state, written only by SetState `0x080F0A5C`.
- `+0x1D`: the "wake requested" flag.
- `+0x1C`: the KeepAwake counter.
- `+0x14`: the time of the last key or touch.

Its MainLoop `0x080F118C` runs on the main thread **once a second** (`cyg_thread_delay(1000)` at `0x080EAEAE`). State names (table at `0x08167000`): 0 ACTIVE, 1 ACTIVE_GOING_TO_SLEEP, 2 ACTIVE_ON_DOCK, 3 WAKING_UP, 4 CHARGINGICON_ON_DOCK, 5 DOCKED, 6 GOING_TO_SLEEP, 7 SLEEPING, 8 SHUTDOWN, 9 RESET.

The idle check `0x080F0988` is `now − last activity > setting 10`, in seconds. Setting 10 is read as `strtol(settings[10])` (`0x080F8874`), and 0 means never.

### Off the dock (state 0)
1. **Sleep is blocked** while the KeepAwake counter is above 0. A low battery leads to shutdown instead; it is checked every 240 s.
2. **Dim (state 1):** at the idle timeout the backlight is dimmed (`0x080F5F20`). The remote then waits up to 10 s; any key or touch restores the backlight and returns to state 0.
3. **LCD off (state 6):**
   - the backlight goes to 0 and the LCD switches off (`0x08109D88(0)`);
   - SuspendThreads waits for every registered thread to park ("Wakeup Requested, giving up sleep" if a key comes).
4. **STOP (state 7):**
   - hardware goes down (`0x080F0878`, which includes the JN sleep line);
   - then `0x08109ECC` enters STOP: EXTI event mask lines 8 (accelerometer) and 14 (keypad), PWR_CR LPDS, SLEEPDEEP, WFE.
5. **Wake:** state 3, WakeUpHardware, ResumeThreads, LCD on, backlight restored, idle timer reset, state 0, then an **immediate guidata poll**.

So at the stock 30 s timeout the screen dims for up to 10 s, then the remote stops. No poll can reach it until a key press or a pick-up.

### On the dock
- **Docked means PJ6 high** (section 2). In state 0 on the dock, the MainLoop goes one of two ways:
  - to state 4 (charging icon), then, once the animation is done, through `0x080F0AC4`;
  - or straight to `0x080F0AC4`, if the remote booted on the dock (flag `0x200015F8`).
- **`0x080F0AC4`:**
  - **state 5, DOCKED**, always;
  - if setting 11 (POWER_LCD_OFF_DOCK, default "1", not settable over Wi-Fi) is non-zero: backlight to 0 and **LCD off**.
- **Lit on the dock (state 2, ACTIVE_ON_DOCK):** after a key press on the dock. The idle timeout leads to `0x080F0AC4` and state 5. There is **no dim stage and no STOP**.
- **The STOP path is entered only from state 0** (`0x080F1050`). **On the dock the STM32 never enters STOP** and no thread is suspended (Verified).
- **In state 5 the MainLoop checks only two things:**
  - undocked: `0x080F0B48(0)` wakes to state 0;
  - the wake flag `+0x1D`: `0x080F0B48(2)` does WakeUpHardware, LCD on, backlight restored, idle timer reset, state 2, and an immediate poll.
- **Only the keypad thread sets `+0x1D`.** It calls the setter `0x080F08AC` at `0x080F7FCC`, only when the state is 4 or 5 (`0x080F0CB4`).
  - Touch resets the idle timer only when the state is 2 or below (`0x080F7834`), so a touch does not wake a docked remote.
  - The MainLoop reads `+0x1D` only in states 4 (`0x080F1244`) and 5 (`0x080F1452`).

### Polling in state 5 (Verified; matches the "~31 s polls while docked" seen in the logs)
- The state-manager thread (`0x080EB928`, a 400 ms tick; with v3's P2a the poll queue is checked every tick) is **not gated by the power state**. It runs the poll scheduler `0x080EB688` whenever the app state is 3 (connected).
- When the poll queue is empty, the scheduler re-arms it with "next poll in 30 s" (`0x080EB746: movw r2,#30000`), **whatever the power state**. So DOCKED polls about every 31 s.
- The "about 1 s while active" cadence is **not** a firmware power mode. It is the server's `zzpoke`:
  - a pushAction `TriggerAction` makes the remote schedule polls at +0.2 s (v3 P3), +2.5 s and +7.5 s;
  - the server sends it only for 90 s after the last real key.
  - RequestToSendCommand (`0x080EDB68`) allows commands in every state up to 5 (`0x080F0C94`: state ≤ 5), so the poke works in DOCKED too.
- **A lit screen is not needed for fast polling.** Threads run in state 5, so the polling rate is only a question of the re-arm delay.

### A pushAction in state 5
- **It is acted on (Verified):**
  - guidata's Process (`0x080EC418`) has no power-state check;
  - ChangeScreen (`GUI_CALLBACK_ChangeScreen`, `0x080F4AEC`, entered through the callback table word at `0x080F560C`) runs.
- **The screen stays dark (Verified):** nothing on that path touches the PowerManager. A doorbell ChangeScreen changes the screen, but with the LCD off it is not seen until a key press or a pick-up.

## 2. How the firmware knows it is docked (Verified; reliability Inferred)

- **The signal:** `0x080F60A8` → `0x08109288` reads one GPIO input through the HAL, `0x08145024` with descriptor `0x96010` = GPIOJ IDR bit 6, so **PJ6**.
- **How it is read:** raw, with no debounce and no interrupt. The MainLoop polls it once a second.
- **Other users of the same signal:**
  - the boot-on-dock flag `0x200015F8` (`0x080ECB02`);
  - the GUI variable `tr2.not_charging` (= not PJ6);
  - the low-battery "Please put the remote onto the docking station!" check (`0x080F7054`).
- **The firmware treats PJ6 as "on the dock".** It drives all three `*_ON_DOCK` states.
- **Reliability (Inferred):**
  - A contact bounce drops it to state 0 for at most a second. The next tick re-docks it, playing the charging icon again.
  - Whether PJ6 is "power present" or "charging in progress" cannot be told from the firmware. If it were a charge-status line that drops at full charge, a full remote on the dock would fall back to state 0 and **sleep (STOP)**. It would then stop polling, in stock as in v8.
  - The logs so far (polls continuing on the dock) suggest power present, but a full-charge night on the dock has not been checked. See section 6.

---

## 3. The patches

| Patch | Site (file offset) | Old bytes | New bytes | What it does |
|---|---|---|---|---|
| **P19** | `0x080EB746` (`0x0B746`), 4 bytes | `47f23052` `movw r2,#0x7530` | `6ff015fe` `bl POLL` | The empty-queue re-arm asks the cave for the delay: 250 ms on the dock with the switch on, otherwise 30000 |
| **P20** | `0x080F4AEC` (`0x14AEC`), 4 bytes | `70b58b68` `push {r4,r5,r6,lr}; ldr r3,[r1,#8]` | `66f04abc` `b.w WAKE` | The ChangeScreen entry first runs WAKE in the cave, which redoes these two instructions and returns to `0x080F4AF0` |
| **P18** | `0x0815B374` (`0x7B374`), 88 bytes | head of `__aeabi_frsub` / `__aeabi_fsub` / `__aeabi_fadd` (libgcc) | the cave below | POLL, WAKE, DOCK and two literal words |

P18 code:
```
POLL      0815b374: push  {r0, r1, r4, lr}
          0815b376: bl    DOCK              ; r0 = on the dock and switch on
          0815b37a: movw  r2, #0x7530       ; stock 30000
          0815b37e: cbz   r0, 1f
          0815b380: movs  r2, #0xfa         ; 250 ms
       1: 0815b382: pop   {r0, r1, r4, pc}  ; back to 0x080EB74A: movs r3,#0; add sp; pop.w; b.w RequestGuiDataUpdate
WAKE      0815b384: push  {r0, r1, r2, lr}
          0815b386: bl    DOCK              ; r0 = on the dock and switch on, r1 = state
          0815b38a: cbz   r0, 2f
          0815b38c: cmp   r1, #4            ; state 2 is lit already
          0815b38e: blo   2f
          0815b390: ldr   r0, =0x20001574   ; PowerManager
          0815b392: bl    0x080f08ac        ; the stock wake request (+0x1D = 1), exactly what a key on the dock does
       2: 0815b396: pop.w {r0, r1, r2, lr}  ; registers and lr as on entry
          0815b39a: push  {r4, r5, r6, lr}  ; stock 0x080F4AEC
          0815b39c: ldr   r3, [r1, #8]      ; stock 0x080F4AEE
          0815b39e: b.w   0x080f4af0        ; the rest of ChangeScreen
DOCK      0815b3a2: ldr   r3, =0x20001574
          0815b3a4: ldrb  r1, [r3, #0x1e]   ; power state
          0815b3a6: cmp   r1, #2
          0815b3a8: beq   3f
          0815b3aa: subs  r0, r1, #4
          0815b3ac: cmp   r0, #1
          0815b3ae: bhi   4f                ; not 2, 4 or 5: off the dock, the setting is not read
       3: 0815b3b0: push  {r1, lr}
          0815b3b2: ldr   r0, =0x20001608   ; settings
          0815b3b4: movs  r1, #0xa          ; POWER_SLEEP_TIMEOUT = powerSaveTimeout
          0815b3b6: bl    0x080f8874        ; strtol(settings[10]), the stock getter the idle check uses
          0815b3ba: and   r0, r0, #1        ; odd = on
          0815b3be: pop   {r1, pc}
       4: 0815b3c0: movs  r0, #0
          0815b3c2: bx    lr
          0815b3c4: .word 0x20001574, 0x20001608
```

- **The re-arm:**
  - `lr`, `r3`, `r12` and the flags are dead there; the next instructions are `movs r3,#0; add sp,#0xc; pop.w {r4-r11,lr}; b.w`.
  - POLL keeps `r0` (state manager) and `r1` (reason 0), so only the delay in `r2` changes.
  - With P2a the queue is checked every 400 ms tick. A 250 ms re-arm is due on the second tick after the previous poll, so the period is about **0.8 s plus the poll itself**, close to the poke rate while active.
  - Polls only happen in app state 3 (connected). A failed poll hands over to the stock reconnect path, as before; the re-arm does not loop on errors.
- **The ChangeScreen entry:**
  - `r0` and `r3` are dead at entry: the stock code writes them before reading them.
  - WAKE restores `r0`, `r1`, `r2` and `lr` anyway, and redoes the two stock instructions on the same stack slots. At `0x080F4AF0` everything except `r12` (scratch) is as in stock.
- **The wake request:**
  - It is the stock setter, and the stock MainLoop acts on it: on its next tick (≤ 1 s) it lights the LCD, restores the backlight, resets the idle timer, enters state 2 and schedules an immediate poll.
  - After `powerSaveTimeout` seconds without a key the remote returns to DOCKED, and the LCD goes off again.
- **No lock, no wait:**
  - The state is one byte, read without the PowerManager mutex, as the stock keypad path does (check, then set).
  - The getter is the one the PowerManager thread already calls every second, with no lock. The settings map has none.
  - Key 10 always exists (the constructor creates keys 0 to 11 and sets 10 to "300"), so the getter never inserts.
  - A static call-graph scan of the getter reaches no mutex lock, condition wait or thread delay.

### The cave: why it is safe (Verified, re-checked by verify_v8 on every run)

The app is hard-float: the VFP does single-precision arithmetic. So libgcc's soft-float `__aeabi_frsub` (`0x0815B374`), `__aeabi_fsub` (`0x0815B37C`), `__aeabi_fadd` (`0x0815B380`), `__aeabi_ui2f` (`0x0815B4E0`) and `__aeabi_i2f` (`0x0815B4E8`) are linked but never called.

- **Nothing refers to the block `0x0815B374..0x0815B503` from outside, in stock or v7.** There is:
  - no B, BL, B.W, Bcc(.W), CBZ or CBNZ of any form into it;
  - no pointer word into it;
  - no MOVW of its address.
- **Nothing falls into it:** the code before it ends `bx lr; nop` (the end of `__aeabi_d2f`).
- **The ways into the cave in v8 are only** P19's `bl` (→ POLL) and P20's `b.w` (→ WAKE).
- **The cave leaves only to** the wake setter `0x080F08AC`, the getter `0x080F8874` and `0x080F4AF0`. Every branch inside it goes forward, so there is no loop.
- **Its code ends in `bx lr`**, before the two literal words.
- **The rest of the block** (`0x0815B3CC..0x0815B503`) is untouched and still unreferenced.
- **`__aeabi_ul2f` / `__aeabi_l2f` and v7's cave** (`0x0815B504..`) are v7's byte for byte.
- **Nothing branches into the middle of either site.** ChangeScreen is still entered only through its callback-table word.

---

## 4. The switch: `powerSaveTimeout` odd = dock mode on

- **The setting:** setting 10 is written only from gui_xml `<appConfig powerSaveTimeout="...">` (`0x080F917C`), stored as text without validation, and read with `strtol`. The stock idle check uses the same number as the sleep timeout, so "31" instead of "30" also means sleep after 31 s instead of 30 s. That is the only side effect.
- **Values:**
  - **Odd ("31"):** dock mode on.
  - **Even ("30", the default "300", the "900" the firmware forces at `0x080ECD02`, "" = 0):** dock mode off, exactly v7's behaviour.
- **Off the dock** the new code does not even read the setting.
- **What the server must do (not done here; outside this task's files):**
  - **To switch it on:** serve `powerSaveTimeout="31"`. brain.js already rewrites `neeolink` in appConfig (`src/brain.js` around line 191), so the same place can rewrite `powerSaveTimeout`. The remote reads it on the next gui_xml load: Settings → Reload, or a reboot.
  - **To switch it off:** serve "30" and reload.

---

## 5. Checks (verify_v8.py, 50 of 50)

1. **Against v7:**
   - same length, version and ROMFS;
   - the only differing bytes are the three sites and the header cksum, and undoing them gives v7;
   - the v3 to v7 code patches are unchanged and no site overlaps them;
   - the vector table is untouched;
   - the cksum agrees between our code, `cksum(1)` and `build.json`, and differs from every earlier build.
2. **Disassembly:**
   - stock and v7 bytes at every site;
   - the instructions around each site are stock in stock and v8;
   - the new bytes read back (capstone) as exactly the listing above.
3. **The cave, the sites and the stock code they rely on:**
   - the dead block, no fall-through, only P19 and P20 lead in;
   - the exits and forward-only branches, the untouched rest of the block, ul2f and v7's cave unchanged;
   - nothing branches into the middle of a site; the ChangeScreen pointer;
   - the wake setter, and its callers (stock: the keypad; v8: + WAKE);
   - the MainLoop reads `+0x1D` only in states 4 and 5; SetState writes `+0x1E`;
   - the getter, and its callers (stock: 3 PowerManager sites; v8: + DOCK);
   - key 10 always exists, the getter reaches no blocking call, and the literals equal the stock words.
4. **Emulation (unicorn), v8 against stock.** The grid is power states 0 to 9 × `powerSaveTimeout` 30, 31, 0, 1, 2, 300, 301, 900, 2³¹−1, −1, −2. The getter is stubbed, its arguments are recorded, and it clobbers the scratch registers as a real call may.
   - **The re-arm (from `0x080EB742` to RequestGuiDataUpdate):**
     - every register but `r2` is as in stock (`r12` only when the getter was called);
     - `r2` is 250 exactly for states 2, 4, 5 with an odd value, and 30000 otherwise;
     - the getter is called only in states 2, 4, 5, once, as `(0x20001608, 10)` with an 8-byte aligned stack;
     - RAM is as in stock.
   - **The ChangeScreen entry (to `0x080F4AF0`), also over wake byte 0 and 1:**
     - registers `r0`–`r11`, `sp` and `lr` are as in stock, with the same 16 bytes pushed;
     - `+0x1D` becomes 1 exactly for states 4 and 5 with an odd value, through the real stock setter; otherwise it is untouched;
     - the state byte is never written; RAM is otherwise as in stock.
   - At most 19 and 24 cave instructions run: the threads are never held, so the 30 s software watchdog cannot trip.
   - **Control run:** run against v7, the same emulation fails the delay, getter and wake checks, so they test something.
5. **Pins:** `CODE_PATCHES.v8` is the 14 v7 pins plus exactly these three, in offset order, and `FW_BUILDS.v8 = 'v8'`. Before the ROMFS the image is stock except at the 272 pinned bytes.
6. **Recovery and bootloader:** the stock recovery and bootloader are unchanged (sha256), and the folder holds only the image and its json.
7. **The chain:** verify_v7 runs on v8, and through it v6, v5, v4, v3 and v2 (v7:37 v6:35 v5:29 v4:35 v3:23 v2:40). Only pinned checks fail:
   - **v7: 3.** "bytes differing from v6 only at the two v7 sites", "undoing v7 gives v6", and "before the ROMFS: stock except v7's pins". All three compare with v6 or with v7's pin list.
   - **v6 to v2:** exactly the lists verify_v7 already pins for v7.
   - Every code-site, disassembly and emulation check of v3, v4, v5 and v7 still passes on v8.

---

## 6. Risks and what to watch

- **Not tried on the device.** Everything comes from static analysis and emulation of the patched paths.
- **Doorbell latency (Inferred):**
  - the push arrives with the next poll, about 0.8 to 1.2 s apart;
  - the screen lights at the next MainLoop tick (≤ 1 s);
  - so expect about 1 to 2 s from the server deciding to the screen being lit.
  - The ChangeScreen itself happens at once. If the LCD is off, it is drawn but not seen until the wake.
- **Any ChangeScreen while dark on the dock lights the screen** for `powerSaveTimeout` seconds, not only the doorbell. The server's other pushed ChangeScreens (the back-jump and instant-twin returns in ui.js) come right after a key, when the screen is lit anyway.
- **PJ6 at full charge:** see section 2. If the remote sleeps on the dock at 100 %, the logs show "Power State: STATE_DOCKED -> STATE_ACTIVE" (or ACTIVE → GOING_TO_SLEEP) and the polls stop. That would be a stock limit, not v8's.
- **A stale wake request:**
  - If the remote is undocked between the state read and the flag store (a window of a few instructions), `+0x1D` stays set, and the next time it reaches state 4 or 5 it lights once by itself.
  - The stock keypad path has the same race.
- **Settings read from two more threads:** the state-manager thread (about once a second on the dock) and the thread running ChangeScreen. The map is unlocked in stock too, and the PowerManager thread already reads the same key every second. A concurrent rewrite of key 10 during a gui_xml reload is the same race stock already has.
- **Load:**
  - About one guidata GET a second from a docked remote, 24 hours a day, while the switch is on.
  - The server's per-poll work and logging scale with it. Work tied to idle polls happens about 30 times as often on the dock: for example the warm-up steps that go out "with each idle poll", which were every 31 s.
  - Watch the server CPU and log volume.
- **The idle timeout becomes 31 s** with "31", one second longer, on and off the dock.
- **The cave:** if anything reached the single-precision soft-float helpers through a computed address that static analysis cannot see, it would now run POLL/WAKE code. No such reference exists (no pointer word, MOVW or branch of any form). The app does single-precision on the VFP.
- **Recovery** is as for v3 to v7: a bad app is replaced through the bootloader menu with an earlier build served. The bootloader and recovery are never touched, and the manifest gate still pins them to stock.

### What to check on the device
1. **v8 installed, `powerSaveTimeout="30"`** (switch off): the behaviour must equal v7, with idle polls about every 31 s on the dock.
2. **`powerSaveTimeout="31"` and Reload, on the dock:**
   - the brain or server log shows guidata GETs about every 0.8 to 1.2 s once the screen is dark;
   - guilogger shows "Power State: STATE_ACTIVE_ON_DOCK -> STATE_DOCKED" about 31 s after the last key, with the GETs continuing.
3. **Ring the doorbell with the remote dark on the dock:**
   - the screen lights within about 2 s on the door screen;
   - guilogger shows "STATE_DOCKED -> STATE_ACTIVE_ON_DOCK";
   - 31 s later it is back to DOCKED.
4. **Off the dock, with "31":**
   - it dims about 31 s after the last key and sleeps about 10 s later;
   - no GETs while asleep;
   - an overnight battery comparison with v7 should match.
5. **Overnight on the dock at 100 %:** the GETs keep coming. This answers the PJ6 question.
6. **No "No keepalive from thread [...]" and no unexpected reboot** over a day on the dock.

---

## 7. Install and revert (not done; for the owner)

Install (same steps as v5 to v7):
1. Put `v8` in `data/brain/fw-patch`.
2. Restart the server. A server started before these pins existed treats `v8` as off.
3. Restart the remote on the dock. It downloads all three files; check the log for the gate passing with crc `0x917f6c1c`.
4. Open the bootloader menu: hold POWER 15 s, press POWER + MUTE, then OK (never MENU).

Two restarts within two minutes trip the crash guard. Then set `data/brain/mode` back to `ours`.

Then switch dock mode on from the server (section 4) and reload.

Revert: put `v7` back in `data/brain/fw-patch` and repeat steps 2 to 4. Or keep v8 and serve an even `powerSaveTimeout`. Nothing persistent changes with v8 except the setting itself, which follows gui_xml.
