# Remote app firmware v15: a live picture (2026-12-22)

v15 = v14 plus a **live picture**, with its own version **0.54.15**. It was built and verified offline with
`tools/fw/build_v15.py` and `tools/fw/verify_v15.py`: 39 of 39 checks pass, emulation included. It is not yet installed.

The Wi-Fi move (FIRMWARE-V14.md §5) is now planned for v16.

## 1. What it does

**A normal picture.** The picture threads (`CCollector_0`..`_2`, MainLoop `0x080EDEB8`) take an address from the
queue, then:
1. download it;
2. identify and decode it;
3. store it in the ContentManager's cache, then set the GUI's redraw flag;
4. mark the queue item done (`0x080E9138`).

Once a picture is stored, the GUI never asks for that address again. The stock store also refuses a second picture under
an address it already has ("Duplicated element, won't add!").

**A live picture.** v15 changes what happens at step 4 when the address ends in **`live`**. The thread stays on that
address and runs this loop:

1. It calls SWWatchdog ImAlive and SuspendOnRequest, as the stock loop does after every picture. Sleep and the update
   service can still hold the thread here.
2. It downloads the **same address** again. The server holds the request until it has a new frame.
3. It identifies and decodes the answer. The download buffer is then freed.
4. **If there is no picture, the loop stops.** This covers the server's **204**, any HTTP or network error (for example
   Wi-Fi off in sleep), and an answer that is not a picture.
5. It takes the ContentManager mutex (`0x200022F0`) and looks the address up in the cache map (ContentManager + 0x24).
   This is the same lookup that AddExternalImageContent makes.
   - If the address is gone (evicted, or the GUI reloaded), the loop stops.
   - If the byte size (width × height × planes × format bytes, `0x08129000`) differs from the stored picture's, the
     loop stops.
6. It copies the new pixels **over the stored picture's buffer**, using the new holder's CopyTo (`vtable +0x2c`) into
   the stored holder's data pointer (`vtable +8`). The stored picture keeps:
   - its object;
   - its slot;
   - its cache entry;
   - every screen element that points at it.
7. It unlocks the mutex, frees the new picture (and its decode buffer with it), sets the GUI's redraw flag
   (`0x08117DFC`, as after a stored picture), and goes back to step 1.

When the loop stops, the queue item gets the stock "done" and the thread returns to the stock loop. The last frame stays
on the screen.

**Memory is fixed.** The loop holds one stored picture. Each round it also uses one download buffer and one decode
buffer, and frees both in the same round.

A 448 × 336 frame at 3 bytes a pixel is 451 584 B, which falls in the Generic720k class (7 slots in the 32 MiB layout,
16 in the 64 MiB one). The stored frame holds one of those slots. Each decode holds a second one for a moment. A 15 to
23 kB JPEG download fits the Generic32k class. No new address is made per frame, so there is no cache churn. The old
near-live mode made one address per frame and held up to 6 Generic720k slots.

**One picture thread of the three** is busy while a live picture runs. The other two load every other picture.

## 2. The sites

| Site | v14 | v15 |
|---|---|---|
| P32 `0x080EE150` (picture loop, after the store) | `bl 0x080E9138` (queue item done) | `bl 0x0815B41C` (P33) |
| P33 `0x0815B41C`..`0x0815B503` | dead soft-float code (`__aeabi_fadd`/`fsub` bodies, after v14's cave) | the live loop: 220 bytes of code and 3 literals (`"live"`, `0x20001460`, `0x200022F0`). It fills the dead block exactly |
| P21 `0x081653D4` | "0.54.14" | "0.54.15" |

Everything else is v14's byte for byte, including the ROMFS and the slab set-up. **The memory at start is v14's.** 234
bytes change, plus the header cksum.

- crc `0xc3852e0f`
- sha256 `4526fd8634879ca3ba75c29dce927214fd4026676e522557eea26559896db5f8`

The pins are `CODE_PATCHES.v15` (v14's, with P21 replaced, plus P32 and P33), `FW_VERSIONS.v15 = '0.54.15'` and
`FW_BUILDS.v15 = 'v15'`.

The cave's full listing is printed by `python3 tools/fw/build_v15.py --show` and stored in
`data/firmware/v15/build.json`.

### 2.1 Evidence, all from the code (`verify_v15.py` §2)

**The hook site.** `0x080EE14C: add r1, sp, #0x58; ldr r0, [r4]; bl 0x080E9138` comes:
- right after the store (`bl 0x0811F5D4`);
- right after the URL copy is freed;
- before the holder is freed.

This is the same in stock and v14.

**The queue item.** It sits at sp+0x58 of the loop. Its address string is at +0xc, with the data at +0x10 and the
length at +0x14. The stock download is passed sp+0x64, which is that string.

**Download.** The stock loop calls `0x080F06B8(r8 = 0x20001460, &address, &holder)`, with the holder zeroed and its
split byte 0.

**Identify** (`0x080EDDEC`):
- it returns 0 at once when there is no holder;
- it returns 0 for 9 bytes or fewer;
- it reads the holder with `vtable +0x2c(holder, dst, offset, n)`.

**Watchdog and suspend.** After each picture the stock loop calls ImAlive(`*0x200015F4`), then
SuspendOnRequest(`0x20001574`), then waits 20 ms. The cave makes the first two calls every frame. It has no sleep of its
own: each round waits on the network, so it does not spin.

**The cache lookup.** AddExternalImageContent (`0x0812959C`) does the following:
- locks `0x200022F0`;
- calls `find(cm + 0x24, address)` (`0x08129178`);
- compares the result with the map end (`0x081121C2` = `[map+4] + [map+8]`, computed inline in the cave);
- frees a picture through `vtable +4`.

**The data pointer.** The picture's holder is at +4, and its data pointer is `holder vtable +8`. The stock log prints it
as "data: 0x%08x".

**The size.** `0x08129000` computes width (+0xc) × height (+0x10) × planes (+0xa) × the bytes of its format (+0x1c,
table `0x081D8750`; format 1 is 3 bytes).

**Branches.** The only way into the cave is P32. The cave leaves only through:
- `bl` to the ten stock functions it names;
- `blx` to a holder or picture vtable method;
- its own loop branch;
- `pop {r0-r8, pc}`.

The push of r0..r3 is only a 16-byte work area. sp stays 8-aligned. The loop at `0x080EE154` reads none of r0..r3.

### 2.2 Emulation (unicorn, `verify_v15.py` §3)

The loop's tail is run from `0x080EE14C` to `0x080EE154` in both v14 and v15. Download, identify, the map, the lock and
the vtables are stubbed. The size function is the real `0x08129000`. These are the results:

**A normal picture.** The addresses tried were a card, "ab", an empty address, ".../Live", ".liv" and ".livE". For each:
- `done(queue, item)` is called once, exactly as in v14;
- nothing else is called;
- sp and r4..r11 end as v14 leaves them.

**A live address**, 6 frames of 448 × 336, then a 204. Each frame makes these calls in this order:
1. ImAlive(`*0x200015F4`)
2. SuspendOnRequest(`0x20001574`)
3. download(`0x20001460`, the same address, &holder)
4. identify(collector, &holder)
5. the holder freed
6. lock(`0x200022F0`)
7. find(cm + 0x24, address)
8. the stored data pointer
9. CopyTo(new holder, stored data, 0, 451 584)
10. unlock
11. the new picture freed
12. redraw(gui + 4)

After the 204, `done` is called once. The last frame's bytes end up in the stored buffer. Every holder and picture is
freed exactly once, the lock is balanced, and the registers end as in v14.

**Stops.** Four cases were run:
- not a picture on frame 3;
- the address gone from the cache on frame 3;
- another size (240 × 180) on frame 2;
- a 204 on the first round.

In each case the new picture is not copied, the lock is released, everything is freed, and `done` is called once.

**The emulation found one bug, now fixed.** The first cave freed the new picture without loading it into r0.

## 3. The server (src/live.js)

**The address.** When the Camera or Doorbell screen opens and fw-running names v15 or later, `ui.js` (`liveView`) puts
a plain picture button on `neeo/live/<n>/<32 hex>.live` instead of the still card.
- There is one address per visit, with a random 128-bit id.
- The text under the picture says "Live".
- With v14 or older, or when Protect is not configured, the screens show the stills exactly as before. A test covers
  this (`test/perf.test.mjs`).

**The frames.** ffmpeg reads the camera's **Low** RTSPS stream from UniFi Protect:
`rtsps://<console>:7441/<alias>?enableSrtp`. It finds the alias by logging in to Protect's API and matching the HA
entity to a Protect camera name. The stream is then processed as follows:
- the top 5 % is cut off (the camera's burned-in time);
- the rest is scaled to cover 448 × 336;
- it is output at 8 fps as raw RGB;
- only the newest frame is kept.

Each request gets the newest frame not yet sent, waiting up to 1 s for one. The frame is drawn with:
- the name band and the LIVE badge (one transparent card, drawn once);
- the screen's hairline edge;
- the page colour in the rounded corners.

It is sent as a baseline JPEG at quality 70 (`toJpeg`).

**The end of a session (204).** The server ends a session when any of these happens:
- the remote leaves the screen;
- no poll for 10 s (asleep or out of range);
- no key for 2 minutes;
- the stream fails, or no new frame arrives for 4 s.

After a failure, the screens show the stills for 30 s. ffmpeg is stopped 8 s after a session ends.

**Security.**
- **Only the remote** gets the live picture. Its address is the remote's fixed address from the config:
  `remote.address`, a DHCP reservation, or `NEEO_REMOTE_IP`, which wins.
  - The address of the remote's last start is not used, because the serial that start shows travels in plain HTTP.
  - Neither set: no live picture.
  - `brain.js` builds each gui_xml and guidata answer for its caller (`liveAs`). A live address is made, kept or ended
    only for that caller.
  - Frames are served only to that address.
  - Without a configured address, the screens show stills and every frame request gets 204.
- **The Protect login** (credentials from the environment only) goes only to a console whose certificate matches
  `UNIFI_PROTECT_FINGERPRINT`. Without a pin, nothing is tried and the screens show stills.
- **The stream.** ffmpeg never talks TLS to the console itself.
  - Node opens the TLS connection to port 7441 and checks the certificate against the same pin before any byte goes
    either way.
  - ffmpeg then reads RTSP through a loopback tunnel: 127.0.0.1, a random port, one connection only (`pinnedTunnel`).
  - Without a pin, or with another certificate, no stream starts.
- The stream address (its alias is a key) and the credentials never go into a log. They are also cut out of ffmpeg's
  error text.

**Measuring.** `live.js` logs a line every 10 frames with:
- the fps;
- the bytes per frame;
- the remote's time from one answer to its next request (decode, copy, redraw and a new connection).

The hidden FPS meter (CH+, BACK ×3) shows the drawing thread's frame times while the picture runs.

## 4. Expected rate (estimated, not measured)

| Step | Time |
|---|---|
| Download a 15 to 23 kB JPEG at 200 to 500 kB/s | about 30 to 115 ms |
| New TCP connection (every request) | a few ms |
| JPEG decode (not measured yet; 13 Dec PNG/4ZL decodes took 69 to 307 ms) | about 100 to 300 ms |
| Copy of 451 KB | about 2 to 5 ms |
| Redraw | runs in parallel on the drawing thread |

That gives **about 2 to 5 frames a second**, against 0.6 for the old near-live mode. Decode is the unknown: the first
session's log lines will show it.

## 5. Verified, inferred and not verified

**Verified** (code and emulation):
- the hook site;
- the calling conventions;
- the stop paths;
- normal pictures unchanged;
- lock and free balance;
- the memory at start is v14's.

**Not verified on the device:**
1. **The redraw.** The redraw flag is assumed to repaint a picture whose pixels changed under the same object. The stock
   store sets the same flag for a new picture, but a renderer that caches per object could miss the change.
   **Watch:** the picture changes on screen.
2. **Tearing inside the picture.** If the drawing thread reads the picture without the ContentManager mutex, a frame can
   show part old and part new rows of the camera image for one vsync. The screen itself stays double-buffered.
3. **Keys stay responsive.** The UI and drawing threads outrank the picture threads (priority 5 against 4), but JPEG
   decoding takes the decoder lock `0x2000226C`. If the drawing thread needs that lock, a frame can wait for a decode
   (see FIRMWARE-V12.md §5.6). **Watch:** BACK and MENU on the Camera screen, and the FPS meter.
4. **The 204 path in the HTTP layer.** The research pass read that ReadResponse returns before allocating on a 204.
   **Watch:** the log shows the loop ending (no further requests on that session's address).
5. **Memory.** Each visit leaves one 451 584 B picture in the cache under an address that is never used again. The cache
   drops unused pictures when it needs room (MakeSpace), as it did for the old one-address-per-frame mode.
   **Watch:** slab reports after several visits.
6. **The size check uses only the byte count.** A frame of a different shape with the same byte count would be copied.
   The server always sends 448 × 336.
7. **The lock's result is not checked.** The stock code asserts instead.
8. **The tunnelled stream.** ffmpeg sends plain RTSP (`rtsp://127.0.0.1:<port>/<alias>?enableSrtp`, with
   `-rtsp_transport tcp`) through Node's TLS connection. On the wire this is what rtsps sends, but the request URIs name
   127.0.0.1. It is not yet tested against Protect. **Watch:** the "first frame" log line.

## 6. Install plan

v14 installed by the normal dock route on 22 Dec at 21:24:32 (one app fetch, 8 s for all files, restart, 0.54.14
reported). v15 goes the same way:
1. Write `v15` to fw-patch.
2. Install by the dock route. Install mode and recovery are the fallbacks, as in FIRMWARE-V14.md §6.
3. After the install, fw-running reads v15, so the server starts serving the live address.
4. Before the camera screen goes live, the house needs:
   - the Protect env values (§7);
   - the Low RTSP stream switched on for each camera.

## 7. What the owner has to do

**In Protect, for each camera:** open the camera, then Settings, then Advanced, then RTSP, and switch on **Low**. This
has not been checked or changed from here. `live.js` logs "RTSP is off for its Low quality stream" for any camera that
does not have it.

**The secrets.**
- `UNIFI_PROTECT_USERNAME` and `UNIFI_PROTECT_PASSWORD`: from the environment (the house's secret store).
- `UNIFI_PROTECT_FINGERPRINT` is new. It is the SHA-256 of the Protect console's certificate; it goes in the same store.
- `UNIFI_PROTECT_URL` comes from the environment or `tools/house.local` (`tools/deploy-nas`).
- `tools/deploy-nas` writes all four to `neeo.env` only when the fingerprint is set.
- The live picture needs the remote's fixed address in `data/config.yaml`, under `remote:`, as
  `address: <its DHCP reservation>`. `NEEO_REMOTE_IP` overrides it.
