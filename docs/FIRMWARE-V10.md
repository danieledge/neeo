# Remote app firmware v10: installs itself on the dock (2026-12-21)

v10 = v9 plus one data pin: the app's own version string `"0.53.8"` becomes **`"0.54.10"`**. That is all it changes,
and it is enough for the remote to install new builds through NEEO's own update path: no bootloader menu, no keys.
The server (`src/fwauto.js`) decides when, and only ever while the remote is asleep on its dock.

Built and verified offline (`tools/fw/build_v10.py`, `verify_v10.py` 12 of 12). Rehearsed against the dev server
with a simulated remote. **Installed itself on the remote on 21 Dec 2026, 09:27 to 09:29 UTC** (§5).

| | v10 |
|---|---|
| Image | `data/firmware/v10/neeo_release.bin` (NAS only, never GitHub) |
| crc | **`0x650b4653`** |
| sha256 | `7a20b557c30efe4fe5f426325930d2e60dd2e369b4a243aec96f160c82aed251` |
| Base | v9 (`0x23bbf7b1`) |
| Differs from base | 3 bytes inside the 8-byte slot at `0x081653D4` (file offset `0x853D4`), plus the header cksum |
| Header version bytes | 0.53.8, unchanged (the bootloader only needs them non-zero) |
| Pins (`src/fwpatch.js`) | `CODE_PATCHES.v10` = v9's + P21; `FW_VERSIONS.v10 = '0.54.10'` |

Labels: **Verified** = read in the disassembly (or, for the server, tested). **Inferred** = follows from the code,
not seen on the remote.

## 1. How the remote decides to update (Verified, stock 0.53.8)

- **Its version** is the compiled string `"0.53.8"` at `0x081653D4` (an 8-byte slot between the commit `"d91faab1"`
  and `"Version %s"`), not the image header. The same string is sent as `appversion` (`gui_xml?serial=…&appversion=`)
  and shown as `tr2.appversion`. Four literal words load it, all by its start.
- **Compare** (`0x08108974`, parse `0x08108998`): `sscanf("%d.%d.%d")` into three int8, then equality of all three.
  Any difference counts, lower too. A suffix is ignored.
- **What starts the update path (`Upgrade`, `0x080F6B80`):**
  - at connect, a manifest `<v>` that differs, with `<git>` empty ("No integrity check required, because fw is
    outdated.");
  - a guidata `<version tr2version>` that differs ("Gui Data detected new firmware upgrade for remote."), also a
    guidata parse error;
  - the GUI function `CheckForTr2Upgrade()`.
- **The path:** fetches the manifest; if it is up to date, stops ("Firmware is up to date!"). Else shows
  `startup_RemoteUpgrade`, downloads all three files, checks each against `crc` / `rcrc` / `bcrc`, writes them to
  `/flash`, sets backup-SRAM word 0 = 1 ("app update pending") and restarts. No dock or battery check in the app.
- **Recovery and bootloader:** word 1 (factory reset) is set only by a non-empty `<rec>`, word 2 (bootloader upgrade,
  boots into recovery) only by a bootloader cksum that differs from `/flash/bootloader` or a non-empty `<git>`. With
  the stock files and `<rec></rec><git></git>` empty (the gate's manifest pattern refuses anything else), **only the
  app is installed**.
- **Bootloader** (`IsValidImage 0x080071F8`): each `/flash` file needs a sane size, a header version that is not 0 or
  0xFFFFFF, and a right cksum. No downgrade rule. Its install states want the dock and enough battery
  ("Please put the remote onto the docking station!") (Inferred from strings and states).

**The trap:** after an install the remote compares again. A manifest that still says another version reinstalls at
every boot; a guidata tr2version that still differs starts `Upgrade` at every poll. So the version the remote is
offered must equal the one it runs, except for the moment an install is wanted.

## 2. The design (src/fwauto.js)

Each build that should install itself carries its own version (v10 = 0.54.10, later builds 0.54.N, each part ≤ 127).

| What | Rule |
|---|---|
| Running version | the `appversion` of the remote's last start (kept in `data/brain/fw-auto.json`); 0.53.8 until it reports one |
| `data/brain/fw-running` | follows it: a reported 0.54.10 is v10. Builds that say 0.53.8 still need "I've installed it" |
| guidata `tr2version` | always the running version, except **one** answer: the trigger |
| The trigger | the offered build's version differs from the running one, the switch `data/brain/fw-auto` is not `off`, and the remote is **docked**: it has polled without a break (no gap over 45 s) for 2 minutes with no key press, touch or awake poke for 150 s. Off the dock the remote sleeps and stops polling, so this cannot be true in the hand |
| Manifest `<v>` | the offered version for 10 minutes after the trigger (the install window), the running version at every other time. A remote that reconnects off the dock is never sent into an update. Only `<v>` changes (`manifestWithVersion`, checked: crc, paths, stock `rcrc` / `bcrc`, empty `<rec>` / `<git>`) |
| Retries | one per 30 minutes, at most 3 a day per version |
| Crash guard | for 20 minutes after a trigger, query-less gui_xml fetches are not counted as boots (an install restarts twice) |
| Done | a start that reports the offered version ends the window; from then on the remote is offered what it runs |
| Going back | offer an older build (fw-patch) whose version differs, e.g. stock (0.53.8): it installs the same way, on the dock |
| What fw-patch offers (21 Dec) | a build word (`on`, `v2` … `v10`) or the word **`stock`**. Anything else (no file, unreadable, empty, `off`, a typo) offers **nothing**: the remote keeps the build it runs. Before, those meant stock, so a v10 remote on its dock installed stock by itself |
| Files checked first (21 Dec) | an install starts only for a build whose files pass the same checks as the firmware paths (standalone: data/firmware/stock + the build, `fwGate`); until then the setup page says "checking the firmware files" or why they fail |
| Running version unknown (21 Dec) | fw-auto.json lost or torn: the version of the build data/brain/fw-running names (v10 = 0.54.10), not 0.53.8, which would start the update path at every poll. fw-auto.json is written whole (temp file + rename) |
| Failure (21 Dec) | a second whole app fetch in one window, or the remote's "Out of memory" log: the window closes at once, the build waits 24 h (FAIL_HOLD), and the next guidata pushes **ReloadGUI()** once: `Upgrade` leaves the remote on NEEO's startup interface ("Hi! Nice to meet you"), not ours. The remote uploads its error log 2 to 5 minutes later; up to 20 minutes after the window it is kept with the failure (`remote`), or makes one |

### 2.1 Boot install (21 Dec evening; after v11 and v12 ran out of memory, FIRMWARE-V12.md §7)

At a genuine boot nothing of the interface is loaded, so the four Generic300k slots the app download needs are free.

- **What a boot looks like** (remote.log 09:29 and 16:47): a gui_xml **without** a query (the connect probe), then
  checkAirkey and the manifest, then within seconds a gui_xml **with** `?serial=…&appversion=…` and no guidata poll in
  between. A reconnect has the probe and the manifest but no serial fetch; ReloadGUI and Settings > Reload have the
  serial fetch but polls before it. `bootStart`: serial fetch, a probe less than 90 s before, no poll since.
- **What happens then:** the install window opens at that serial fetch, which is answered with a **small gui_xml**
  (the brain's keys, header, config, fonts and popups, its loading screen and a root screen "0" saying "Installing
  firmware"; about 13 kB, plain, no pictures, well under the 300 kB class). The first guidata carries the trigger
  (`tr2version` = offered); the manifest says the offered version for the window; no warm-up, layouts, pictures or gzip
  meanwhile. Done = the start that reports the new version; the remote then fetches our full gui_xml by itself. A window
  that ends without an install, or a failure, pushes ReloadGUI() once.
  (The connect-time manifest comes before the serial fetch, so the boot is only known after it: the trigger is the
  guidata one, with the small interface loaded instead of ours.)
- **Dock.** The remote does not report charging (its boot query has serial, versions and hwversion only), and a boot
  ends any run of polls, so the dock rule cannot be checked at a boot. Two ways in:
  - **automatic:** the remote was seen docked (`docked()`) less than 5 minutes before the boot's probe: a crash or a
    power cut where it sat. All the usual limits apply (switch, 30-minute retries, 3 a day, 24 h after a failure).
  - **by hand:** `data/brain/fw-boot` holds the offered build's word (e.g. `v12`), written less than 30 minutes before.
    The person restarts the remote **on its dock**. It lifts the retry limits and the 24 h failure hold for that one
    boot (the switch `fw-auto`, the versions and the file checks still apply); writing the file again allows one more.
- **Restart on the dock:** hold POWER, choose "Turn off the remote", then press POWER (or lift it and set it back) so it
  starts while on the dock.
- **Log lines:** `firmware: BOOT INSTALL: the remote booted (runs …, armed by data/brain/fw-boot | seen on its dock
  before the boot); offering …`, `-> the small install gui_xml (boot install, …)`, `firmware: boot install: the first
  guidata carries tr2version …`, then the manifest and the three `FW local …` lines, the restart, and `firmware: the
  remote started with …: the install of … is done`. Or `firmware: the remote booted (runs …); no install at this boot:
  <why>`, `FIRMWARE INSTALL FAILED: …`, `firmware: ReloadGUI() sent to the remote …`.

### 2.2 Install mode (21 Dec, after the 21:15 boot-install try)

At 21:15 the boot install never armed: after a POWER hold the remote's query-less gui_xml got our full interface, no
serial fetch followed, and the manifest said `<v>0.54.10</v>` with **v12's crc** (it was fw-patch's build), so the
start-up integrity check downloaded the app every 5 s, ran out of memory and ended on NEEO's "Oh no" screen.

- **Manifest crc (fix):** the firmware paths serve the build the remote runs (`data/brain/fw-running`), not fw-patch's,
  except inside an install window or install mode (`fwServedBuild`, brain.js). fw-running unknown: fw-patch's, as before.
- **Install mode:** `data/brain/fw-install` holds a build word with its own version (v10 on), valid 30 minutes from its
  writing, used once; `fw-auto` not `off`; the build's files pass the checks. While armed:
  - every gui_xml to the remote (query or not, after a POWER hold or not) is the small install one (§2.1), plain;
  - once it has gone, the manifest (version and crc) and every guidata (`tr2version`) offer the armed build. Before
    that nothing is offered, so a wake's manifest or a poll cannot start the download with our full interface loaded;
  - no warm-up, predict, layouts, pictures, live content or gzip; kept in fw-auto.json across restarts.
  - **Done:** a start reporting the armed version: `INSTALL MODE: v12 installed …`; that same gui_xml is our full one.
  - **Failed:** a second whole app download, or 10 minutes without the new version: `INSTALL MODE FAILED: …`; the
    manifest and guidata say the running build (its crc) again and the next guidata pushes ReloadGUI().
- **Use:** `echo v12 > data/brain/fw-install`, then restart the remote on its dock (hold POWER, turn it off, start it
  again on the dock).

The setup page shows offered and running build with their versions, whether the next build installs by itself and,
if it waits, why ("waiting for the remote to sit on its dock"). Switch: "Install firmware by itself".

**Rehearsal (dev server, 21 Dec, a simulated remote from the LAN):** start reporting 0.53.8; quiet polls every 20 s;
the 7th answer (2 min) carried `tr2version="0.54.10"`, the ones before and after 0.53.8; the manifest then said
`<v>0.54.10</v>` with v10's crc; two query-less gui_xml fetches were not counted as boots; a start reporting 0.54.10
recorded v10 as running, after which guidata and the manifest both said 0.54.10.

### 2.3 Recovery offer (21 Dec, after install mode's 21:45 and 21:51 tries)

Install mode worked, but the download still ran out of memory: a running v10 holds one Generic300k slot more than v8
from boot, its start-up logo (FIRMWARE-V13.md §1). So no app-driven install can work from v10. `data/brain/fw-recovery`
= a build word arms the **recovery offer** for the bootloader menu's recovery mode: every manifest offers that build,
the offer keeps going through the new app's first start, and that start ends it. The details, steps and log lines are in
FIRMWARE-V13.md §3.

## 3. Risks

- **Field-tested once** (§5). The bootloader menu install (POWER 15 s, POWER + MUTE, OK) stays the fallback, and
  `fw-auto off` stops all of this.
- **Off the dock:** the trigger needs the dock. If a remote were lifted between the trigger and the restart, the
  bootloader would ask for the dock and wait (Inferred).
- **The real brain:** a remote that reaches it (relay mode passing its 0.53.8, or the radio fallback) would install
  stock by itself. Our server rewrites the brain's manifest `<v>` and guidata `tr2version` on the paths it serves;
  keep the radio off.
- **Wear:** one app flash per install, as with the manual way.
- **Who counts as the remote:** the address of its last start, and only a start with the serial first seen (kept as a
  sha256) may move it. Polls, the trigger and the manifest window from any other host are ignored. While prod passes
  the remote on to the dev box (`tools/brain-switch dev`), the dev server sees every request as coming from the NAS,
  so there anything relayed by prod counts as the remote: keep that switch for short dev sessions.

## 4. Use

data/brain/fw-patch words: `v10` (or another build) = offer that build; `stock` = offer stock (going back); anything
else, `off` included, = offer nothing (what is served if the remote asks by itself is still stock). data/brain/fw-auto
`off` stops installs by themselves altogether.


1. Copy `data/firmware/v10` to the NAS; `echo v10 > data/brain/fw-patch` there.
2. Leave the remote on its dock. Within a few minutes of it going to sleep it downloads v10, restarts and installs.
3. The setup page then shows Running `v10 (0.54.10)`.

Later builds: give each a new `FW_VERSIONS` entry and its own version string pin, and offer it the same way.

## 5. Field result, 21 Dec 2026 (v8 running, remote asleep on its dock, the owner watching)

| UTC | What happened (NAS log) |
|---|---|
| 09:27:00 | fw-patch set to v10; the next guidata answer carried `tr2version="0.54.10"` (the remote had been polling every ~30 s for over an hour) |
| 09:27:01 | the remote fetched the manifest at once: `<v>0.54.10</v>` (install window) |
| 09:27:05 – 09:27:10 | it downloaded the app (v10), then the stock recovery and bootloader (checked, not written) |
| 09:27:10 – 09:29:29 | restart, the bootloader installed the app (about 2 minutes 20 seconds in all) |
| 09:29:29 | gui_xml without a query: not counted as a boot (install window); our interface served |
| 09:29:31 | manifest check after the start: `<v>0.54.10</v>` = its own, so "up to date" (no second download) |
| 09:29:41 | `gui_xml?serial=…&appversion=0.54.10&recversion=1.1.14…`: install done; fw-running = v10 |

The crash guard did not trip (mode stayed `ours`); recovery stayed 1.1.14. Every later build: new version string,
new `FW_VERSIONS` entry, `echo vN > data/brain/fw-patch`, leave the remote on its dock.
