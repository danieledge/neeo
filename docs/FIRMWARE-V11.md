# Remote app firmware v11: a 200 ms tick, the first poll at once (2026-12-21)

v11 = v10 plus three timing changes and its own version string **`"0.54.11"`**:
- **P22:** the StateManager thread ticks every 200 ms instead of 400. Four jobs counted on that tick keep their real-time
  period, because their divisors are doubled (P22a to P22d).
- **P3 (new value):** the first guidata poll after a command is due at once instead of at +200 ms, so it goes at the
  next tick (0 to 200 ms).
- **P23:** the idle dim before sleep fades out in 150 ms instead of 500.

Built and verified offline (`tools/fw/build_v11.py`; `verify_v11.py` passes 38 of 38). **Not offered, not installed,
not tried on the remote.** `data/brain/fw-patch` is unchanged. The owner decides whether v11 is offered.

| | v11 |
|---|---|
| Image | `data/firmware/v11/neeo_release.bin` (git-ignored; NAS only, never GitHub) |
| crc (manifest `<crc>`, POSIX cksum) | **`0x88d44fdd`** |
| sha256 | `be2dd0e464f57ab1f318680ab49f98ea18fd68f9d1f294f5278db8793b7139e8` |
| Base | v10 (`0x650b4653`) |
| Differs from base | 18 bytes at 12 sites (§1), plus the 4-byte header cksum. The ROMFS and everything after the code are v10's |
| Size, header version bytes | 1 065 468 bytes; 0.53.8, unchanged (the bootloader only needs them non-zero) |
| App version (compiled string) | `0.54.11`, in v10's 8-byte slot at `0x081653D4` |
| Pins (`src/fwpatch.js`) | `CODE_PATCHES.v11` = v10's pins with the P3 and P21 sites replaced (other bytes), plus 10 new sites: 28 pins. `FW_VERSIONS.v11 = '0.54.11'`, `FW_BUILDS.v11 = 'v11'` |
| Tests | `npm test`: 169 of 169. New: the v11 gate test, a refusal test, the switch word `v11`, and going back from 0.54.11 to v10 (fwauto) |

Labels: **Verified** means read in the disassembly, and for P22 also run in an emulator. **Inferred** means it follows
from the code but has not been seen on the remote. Addresses use the convention of FIRMWARE-V3.md: file offset =
address − `0x080E0000`.

Not in v11: P7 and P8 (picture-cache slots), the bootloader, recovery, Wi-Fi settings, fonts and the ROMFS. Item 4 of the
request (decode-time logging) needed no patch (§5).

---

## 1. The patches

| Id | Address (file offset) | v10 bytes → v11 bytes | Instruction | What it does | Evidence |
|---|---|---|---|---|---|
| **P22** | `0x080EB9CE` (`0x0B9CE`) | `4ff4c870` → `4ff0c800` | `mov.w r0,#0x190` → `#0xc8` | StateManager tick: `cyg_thread_delay(200)` (was 400). 1 tick = 1 ms | Verified |
| **P22a** | `0x080EB98A` (`0x0B98A`) | `6307` → `2307` | `lsls r3,r4,#0x1d` → `#0x1c` | Ambient light every 16 ticks, was 8 (3.2 s kept). Path where no poll was checked | Verified |
| **P22a** | `0x080EBA06` (`0x0BA06`) | `6307` → `2307` | same | The same test, on the path after the poll scheduler | Verified |
| **P22b** | `0x080EB994` (`0x0B994`) | `9b09` → `db09` | `lsrs r3,r3,#6` → `#7` | Logs and memory info: q = n / 240, was n / 120 (48 s kept). Magic word `0x88888889` kept | Verified |
| **P22b** | `0x080EB99A` (`0x0B99A`) | `b4ebc30f` → `b4eb031f` | `cmp.w r4,r3,lsl #3` → `lsl #4` | n == q × 15 × 16 = q × 240 | Verified |
| **P22c** | `0x080EB9AE` (`0x0B9AE`) | `9b09` → `db09` | `lsrs r3,r3,#6` → `#7` | TR2_STATS: q = n / 1200, was n / 600 (240 s kept). Magic word `0x1b4e81b5` kept | Verified |
| **P22c** | `0x080EB9B0` (`0x0B9B0`) | `4ff41672` → `4ff49662` | `mov.w r2,#0x258` → `#0x4b0` | n − q × 1200 | Verified |
| **P22d** | `0x080EB9C2` (`0x0B9C2`) | `5b0c` → `9b0c` | `lsrs r3,r3,#0x11` → `#0x12` | logSlabInfo: q = n / 345600, was n / 172800 (19.2 h kept). Magic word `0xc22e4507` kept | Verified |
| **P22d** | `0x080EBA94` (`0x0BA94`) | `00a30200` → `00460500` | literal 172800 → 345600 | Loaded only by `ldr r2,[pc,#0xd0]` at `0x080EB9C0`; no other load, no pointer | Verified |
| **P3** | `0x080EDC40` (`0x0DC40`) | `4ff0c802` → `4ff00002` | `mov.w r2,#0xc8` → `#0` | First guidata poll after a command at +0 ms (stock +500, v3 to v10 +200). The +2.5 s and +7.5 s polls are unchanged | Verified (code); the effect is Inferred |
| **P23** | `0x080F0BBC` (`0x10BBC`) | `4ff4fa71` → `4ff09601` | `mov.w r1,#0x1f4` → `#0x96` | Idle dim (state 1): fade to brightness 10 in 150 ms, was 500 | Verified (code); the look is Inferred |
| **P21** | `0x081653D4` (`0x853D4`) | `"0.54.10\0"` → `"0.54.11\0"` | version string | What the remote compares with a manifest `<v>` and guidata `tr2version`, and sends as `appversion` | Verified (v10 field test) |

`python3 tools/fw/build_v11.py --show` prints this table from the build's own list and checks the stock and v10 bytes
at every site.

## 2. P22: the 200 ms tick and every consumer of it (Verified)

**The loop.** The StateManager thread (`0x080EB928`, "EnterMainLoop") keeps its tick count n in r4: `movs r4,#0`
(`0x080EB986`), `adds r4,#1` before each `cyg_thread_delay(400)` (`0x080EB9D4`). Each pass runs:

| Every tick (v11: every 200 ms, was 400) | What it is | Why twice as often is fine |
|---|---|---|
| `0x080F0CEC` SuspendOnRequest | parks the thread when the PowerManager asks (going to sleep) | a mutex and a list lookup; the thread parks sooner |
| `0x080F0C94` + `0x080EDA90` (app state 3) | power state ≤ 5, then the CommandDispatcher tick: KeepAwake +1 / CheckConnection / KeepAwake −1, then any queued command | CheckConnection reads a cached link byte (`0x20001F2D`); its recovery path is limited by time (2.0 s, `0x08101D38..0x08101D4A`); the KeepAwake count is balanced |
| `0x080EB454` | the `tr2.wifi_*` and `tr2.6lowpan_rssi_state` GUI variables | RSSI comes from `0x0810BAC0`, which queries the CC3100 at most every 5 s (`0x0810BAE4`, by the clock); 6LoWPAN state and RSSI are memory reads |
| `0x080F763C` | the firmware-update state machine | returns at once unless an update flag is set (§2.3) |
| `0x080EB688` | the guidata poll queue | compares the ms clock (`0x080F81E4`) with each entry's due time, so nothing is counted in ticks; a poll is now due within 200 ms instead of 400 |

The table above covers stock. Since v3, P2a (`0x080EB9EA` nop) runs the icon variables, the update state machine and
the poll queue every tick, not every second tick. v11 keeps P2a.

| Every k ticks | Job | Stock / v10 | v11 |
|---|---|---|---|
| n % 8 → n % 16 | MeasureALS `0x080F7FF8`, `0x080F80C4`, SetBrightness `0x080F5E84` (ambient light) | 8 × 400 ms = 3.2 s | 16 × 200 ms = 3.2 s |
| n % 120 → n % 240 | SendLogsToBrain `0x080EA908` (app state 3 only) and LogMemoryInfo `0x08109888` | 48 s | 48 s |
| n % 600 → n % 1200 | TR2_STATS `0x08101680` | 240 s | 240 s |
| n % 172800 → n % 345600 | logSlabInfo `0x080FF604` | 19.2 h | 19.2 h |

### 2.1 Why none is missed (Verified, re-checked by verify_v11 on every run)

- **The count:** the thread touches r4 at exactly 12 instructions: the prologue `push`, `= 0`, `+ 1`, the four
  modulo tests (the ALS test twice), and the parity test at `0x080EB9E8`, which is dead since v3 because P2a's nop
  follows it. r4 is never stored, copied or passed on. The callees preserve it (AAPCS callee-saved) and cannot read
  it, so no other code can count these ticks.
- **The calls:** the loop calls exactly the 6 per-tick functions, the 7 periodic ones and `cyg_thread_delay`, at the
  same addresses as v10.
- **Counters inside the per-tick callees:** I scanned the call graph from the six per-tick callees, 3 to 4 levels deep,
  for any counter in memory (load, add or subtract 1, store back). It finds only:
  - `0x080F6EDC` (§2.3);
  - pool and queue sizes counted per poll or per picture (`0x080EBAE0`, `0x080EC118`, `0x081291A8`);
  - the balanced KeepAwake count (`0x080F07E4`);
  - CheckConnection's CC3100-reset count (`+0x48`, one per reset);
  - the SimpleLink sequence byte (`0x0810DBEC`).

  Everything else in those paths is timed by the clock, not by the tick.
- **The arithmetic:** each job keeps the compiler's magic word and gets one more shift, so floor(floor(n/d)/2) =
  floor(n/2d). It is exact for every 32-bit n: the words meet the bound e × (2³² − 1) < 2ˢ (e = m × d − 2ˢ) for the old
  and the doubled divisor. Boundary values near every multiple are also tested.
- **Emulation (unicorn):** the whole loop runs from `0x080EB97E` with every callee stubbed and a virtual clock fed by
  the thread's own delays.
  - **v10 and v11, 1000 s, app state 3 and app state 0:** every periodic job runs at the same virtual times (ALS 313
    times, logs and memory 21, TR2_STATS 5). The per-tick callees run exactly twice as often. The delay is 200 (v10:
    400).
  - **38.4 h:** logSlabInfo runs at 0, 19.2 h and 38.4 h in both.
  - **Control:** v10 with only the tick halved runs every job twice as often, and the check catches it.

### 2.2 Where the tick does not matter

- Everything given in ms is unchanged: the poll delays (+0 / +2.5 / +7.5 s, the 30 s idle re-arm, v8's 250 ms docked
  re-arm), CheckConnection's 2 s, the RSSI cache's 5 s and SendLogsToBrain's own time limit.
- The polls are only placed on a finer 200 ms grid.

### 2.3 The one counter left as it is (Verified)

`0x080F6EDC` (ErrorLoopHandler) counts failed firmware-integrity checks. It runs from the update state machine, once a
tick, while a check is pending. After 5 failures it logs "Unable to download neeo.xml for firmware intergrity check!"
and gives up.

Each failure is a download attempt of `neeo.xml` (`0x080F6784`), so this counts attempts, not time. Doubling it would
mean 10 downloads instead of 5. It also already ran twice as fast since v3's P2a with nothing seen. It runs only when
the update path cannot fetch the manifest. Kept at 5.

## 3. P3: the first poll after a key (Verified code; timing Inferred)

`RequestToSendCommand` (`0x080EDB68`) sends the command first (`0x080F053C`). Only when that answer asks for an update
(return 2) does it queue three polls, at +0, +2500 and +7500 ms (`0x080EDC4A`, `0x080EDC58`, `0x080EDC66`). So the
server has the command before the first poll is even queued.

With +0 the entry is due at once, and the poll queue takes it at the next tick, 0 to 200 ms later (P22). Before:
- stock: +500 ms on a 2 × 400 ms grid, 0.5 to 1.3 s;
- v3 to v10: +200 ms on a 400 ms grid, 0.4 to 0.8 s.

Expected now: about 0.0 to 0.2 s plus the poll itself. On the brain log that is the gap from the action to its guidata
GET (the timing table in KNOWLEDGE.md: 0.57 to 0.77 s).

How many polls a key makes is unchanged (three). The server's poke (`zzpoke`, a new id at most every 2 s) also goes
through this path, so polls while the remote is in the hand keep their number and only come earlier.

## 4. P23 and the "wake fade" (Verified; correction of FIRMWARE-V3.md §3)

The request was "the 500 ms fade on wake (around `0x080F0BAC`) down to about 150 ms". The code says otherwise:

- `0x080F0BAC` is **the idle dim, not a wake.** Its only caller is the state-0 idle path (`0x080F1054`). It sets state
  1 (ACTIVE_GOING_TO_SLEEP) and dims to brightness 10 in 500 ms (`0x080F5F20` → `0x08109E30(10, 500)`). It then waits
  in 100 ms steps, up to 10 s, for a key or a touch before the screen goes off.
- **Every wake fade-in is already 150 ms in stock.** RestoreBrightness `0x080F5F60` passes its second argument to the
  backlight fade `0x08109E30(level, ms)` as the time. The three wakes give it `movs r1,#0x96` = 150 ms:
  - `0x080F0B88`: the docked wake (v8's doorbell wake);
  - `0x080F103E`: the wake from STOP;
  - `0x080F10C0`: a key during the dim.

  FIRMWARE-V3.md read the 150 as a brightness level. That row is corrected.
- The fade steps one brightness unit at a time, waiting ms / Δ per step (`udiv`, at least one 1 ms tick). So 150 ms over
  at most 100 units is about 100 to 200 ms. There is no shorter wake fade worth having.

**What v11 changes (P23):** the dim-out becomes 150 ms. The one case where a user waits on it: a key pressed while the
screen is dimming. The dim runs on the PowerManager thread and blocks it, so the key is seen only after the fade. That
wait drops from up to 500 ms to up to 150 ms; the 150 ms restore follows as before.

Off the dock only: the remote never dims on the dock (FIRMWARE-V8.md §1). The wake fade-ins are untouched; verify_v11
checks that all three still say 150. If the quicker dim looks abrupt, P23 is one site: drop its row from `EDITS` in
build_v11.py and its pin, then rebuild.

## 5. Decode-time logging: already there, no patch

The ContentCollector already logs every picture at info level in the remote's own log (guilogger, `0x080EE128`):
`%s:Image downloaded in %lldms, decoded in %lldms (0x%08x, data: 0x%08x)`. %s is the thread (`CCollector_0`..`_2`).
For example: `CCollector_2:Image downloaded in 189ms, decoded in 69ms`.

It does not name the format (JPEG or 4ZL). Adding that would need a new format string and an argument taken from the
decoder's dispatch, which is more than a tiny patch. Skipped.

The server knows each picture's format (remote.log `card … jpeg … instead of 4ZL`), so the two logs can be matched by
order and time.

## 6. Docked polling: is a faster idle poll still needed? (recommendation only)

- **v8 and v10, dock mode on** (`powerSaveTimeout` odd): the empty queue is re-armed with 250 ms at the tick after a
  poll, and the poll is due at the tick after that. The gap is 2 ticks + the poll ≈ **0.8 s + the poll**. This is the
  "~1 s" of FIRMWARE-V8.md.
- **v11:** the re-arm tick comes 200 ms after the poll, and 250 ms needs two more ticks. The gap is 3 × 200 ms + the
  poll ≈ **0.6 s + the poll** (Inferred from the code). That is about a third more GETs from a docked remote, 24 hours
  a day, while dock mode is on.
- **Dock mode off** (even value): still the stock 30 s re-arm, about 30 s between polls. That is what the field log in
  FIRMWARE-V10.md §5 shows on v8: "polling every ~30 s for over an hour".
- **Our logs:** `data/brain/remote.log` on this box has no real v8 docked session to measure. Its last remote polls are
  the 21 Dec rehearsal (simulated, 20 s apart). Earlier days were before v8. Prod's log is on the NAS and was not read.

**Recommendation:** no faster idle polling on the dock. With dock mode on, v11 already polls more often than v8, and
P7 (30 s → 10 s) only matters with dock mode off. If the extra load shows on the server, the place to change is v8's
250 ms in the cave (`0x0815B380`, `movs r2,#0xfa`). For example, 350 to 400 ms gives 0.8 s + the poll again at the
200 ms tick. That is not done here.

## 7. Risks and what to watch on the remote

- **Not tried on the device.** Everything comes from static analysis and emulation.
- **P22, the thread wakes five times a second while awake or docked** (was 2.5). The work per tick is a few memory
  reads and mutexes; the radio is not asked more often (above).
  - Asleep off the dock the thread is parked, as before.
  - Risk: low. A battery cost, if any, would show over a day off the dock: compare it with v10.
  - Watch: the battery over a day; no "No keepalive" or watchdog restarts; the Wi-Fi icon still right.
- **P22, the periodic jobs:** watch the remote's own log (guilogger, uploaded with the logs):
  - `LogMemoryInfo` "RAM: …" lines still about 48 s apart;
  - `TR2_STATS` about every 4 minutes;
  - the ambient-light brightness steps ("Setting Brightness from …") no more often than before.

  If any of these comes twice as often, a consumer was missed. Revert.
- **P3:**
  - **Risk:** the first poll can now arrive before the server has applied a slow action (Home Assistant, Music
    Assistant). It then shows the old state, which the +2.5 s poll corrects. That happened at +200 ms too, only less
    often.
  - **Watch:** in the server log, key → first guidata GET about 0.1 to 0.3 s (was about 0.6 to 0.8 s).
  - **Watch for flicker:** play/pause and volume showing the old value first, then the new.
- **P23:**
  - **Risk:** a quicker dim at the idle timeout, off the dock.
  - **Watch:** dim after `powerSaveTimeout` s in the hand, about 10 s dim, then off. A key during the dim brings the
    screen back, quickly. Wake from sleep looks as before (150 ms).
- **P21 and the install:**
  - Installed the v10 way: the remote reports 0.54.11 after the start, and the setup page shows Running `v11 (0.54.11)`.
  - A manifest or guidata that still said 0.54.10 would start the update path at every poll. fwauto prevents that
    (offered = running once v11 runs), as for v10.
- **Docked load:** about 1.3 × the GETs of v8 with dock mode on (§6). Watch server CPU and log volume.
- **The cave and the other patches** are v10's byte for byte.
- **Recovery:** the bootloader and recovery are never touched. The bootloader menu (POWER 15 s, POWER + MUTE, OK) with
  an earlier build served stays the fallback.

## 8. Install and revert (not done; for the owner)

Install, the v10 way:
1. Deploy this code to prod (the NAS). A server that does not know `v11` treats the word as nothing to offer.
2. Copy `data/firmware/v11` to the NAS.
3. `echo v11 > data/brain/fw-patch` there.
4. Leave the remote on its dock. Within a few minutes of it going quiet it downloads v11, restarts and installs (about
   2.5 minutes).
5. The setup page shows Running `v11 (0.54.11)`.

**Revert:** `echo v10 > data/brain/fw-patch`. v10 then reinstalls itself on the dock. This was checked in `src/fwauto.js`
and is now a test (`fwauto: a remote on v11 … offered v10 …`):
- `fwPatchOffer()` gives build v10, whose `buildVersion` is 0.54.10.
- `blocked()` sees 0.54.10 ≠ the running 0.54.11 and waits only for the dock (polls with no gap over 45 s for 2
  minutes, no key for 150 s). Then one guidata answer carries `tr2version="0.54.10"`, and the manifest says
  `<v>0.54.10</v>` for 10 minutes.
- The remote installs v10 and reports 0.54.10, and fw-running becomes v10.
- Conditions: `data/firmware/v10` must still be on the NAS and pass the gate (`servable`), and `data/brain/fw-auto` must
  not be `off`. Retries: one per 30 minutes, at most 3 a day.

`stock` works the same way (0.53.8). If the remote cannot run v11 at all (no polls), use the bootloader menu with
`fw-patch v10` served.
