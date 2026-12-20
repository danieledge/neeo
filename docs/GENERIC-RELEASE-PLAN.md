# Plan: a generic NEEO brain anyone can run

Goal: someone with a NEEO remote (and its brain, used once for pairing) runs one container, opens a web page, picks
their Home Assistant entities, and gets this remote experience. Nothing in the code names this house.

## Where we are (19 Dec; Phases 1 and 2 done 20 Dec)

Already generic: the brain protocol (`brain.js`, standalone mode, no brain needed after pairing), the picture pipeline
(`cards.js`, `fourzl.js`, RGB565 dither), the gui_xml/guidata engine and its firmware rules, the firmware gate, the
container. Tied to this house:

| Where | What |
|---|---|
| `config.js` | Sonos ids, Apple TV entities, app lists, the TV power-sensor watts, lights, scenes, All Off list, doorbell entities and replies, cameras |
| `ui.js` (3 000 lines) | screen set and order, Home layout, labels ("Lounge", "Living Room"), Frame/art-mode logic |
| `controller.js` | 23 entity ids; the ha-dash dependency (Frame painting, Netflix now playing) |
| `atv.js` | our own Apple TV bridge (pyatv) instead of HA |
| `brain.js` / `config.js` | dev-box and brain IPs as defaults |
| `data/` | firmware (NEEO's, not ours to ship), captures from our brain |

## Shape of the release

1. **One container** (`ghcr.io/<owner>/neeo-brain`), also packaged as a **Home Assistant add-on** (most owners run HA;
   the add-on gets the HA token and URL for free).
2. **Home Assistant is the integration layer.** Lights, scenes, media players, cameras, doorbell events, remotes: all
   through HA's websocket. Music Assistant and the Apple TV bridge become optional extras, not requirements.
3. **A config file plus a web admin page** (the simulator's port, 3210):
   - pairing wizard: finds the brain, sends `overrideBrainHost`, walks through the re-pair, captures the brain's base
     files, switches to standalone;
   - entity picker: lists HA entities by domain; the user assigns them to roles;
   - screen editor: which screens exist, their order, the Home tiles and scene buttons, with the live simulator
     preview beside it;
   - theme (Moonlit day/night, with the switch time from HA's `sun.sun`), options, logs.
4. **Every button can be an HA action.** A tile is bound to a service call, a script, or fires a `neeo_button` event
   so users build automations. The remote's battery, the screen it's on and its last key are exposed back to HA
   (a small companion integration, later).

## Config model (data/config.yaml, schema-checked at start)

```yaml
rooms:
  - name: Living Room
    music: { provider: ha, entity: media_player.living_room }   # or provider: music_assistant
    tv:
      remote: remote.living_room_appletv
      media: media_player.living_room_appletv
      state: { from: media_player }        # or { from: power, entity: sensor.tv_power, on: 95, art: 25 }
      apps: { favourites: [Netflix, YouTube], hidden: [] }
    lights: [ { entity: light.lounge }, { entity: light.lamps, name: Lamps } ]
    scenes: [ { entity: scene.relax, icon: sofa } ]
    all_off: { entity: script.all_off }   # one action instead of a list of lights
cameras: [ { entity: camera.front_door, name: Front } ]
doorbell: { ring: event.front_doorbell, camera: camera.front_door, replies: [] }
home: [ hero, tv, music, library, lights, cameras, scenes ]   # order of the Home tiles
```

Our house becomes one example config. Its personal parts (Frame art-mode, ha-dash, the light-pause timer) become
optional "extras" that switch on only when configured.

## IR (20 Dec: not used in this house, but most NEEO owners relied on it; wired in Phase 2)

The remote has no IR emitter of its own (no IR code in the 0.53.8 image); every IR command came from the brain's
blasters, driven by the NEEO app's device setup. So IR is a provider like any other: a button sends an action, the
provider turns it into IR.

- **`ha` (default):** any Home Assistant action: `remote.send_command` on a Broadlink or an ESPHome IR blaster, or a
  SmartIR climate/media entity. Works with no brain at all; most owners who replaced the brain already have one.
- **`neeo_brain` (optional, for owners who keep the brain on):** the stock brain's own REST API still triggers the
  recipes and device macros set up before the NEEO cloud closed (`/v1/projects/home/rooms/<room>/devices/<device>/
  macros/<macro>/trigger`, as documented for the old brain API; to verify on a stock brain). No rooting needed. The admin page can list them from the brain so they can be picked as
  buttons. Its IR codes are frozen (no new devices without the dead NEEO cloud, unless the owner runs NEEO-Meta-Plus).
- In config (as built in Phase 2): `ir.devices.<name>` with a provider, a template (tv, amp, soundbar, projector: their
  usual commands) and `commands` (a name on the blaster / brain, or a full action such as `{ action:
  remote.send_command, target: remote.lounge_ir, data: { device: tv, command: power } }` or `{ macro: POWER ON }` /
  `{ recipe: Watch TV }`). Bound by `tv.routes` (`volume: ir:amp`, `power: ir:projector`), a house scene step `{ do: ir,
  device, command }`, or the action `ir:<device>:<command>` on any button.
- Test plan: the brain API path is only verifiable on a stock brain with configured devices (ours has none: no IR here),
  so it needs a beta owner; the HA path can be tested with any HA `remote` entity in a dry-run mode.

## Phases

| # | Work | Done when |
|---|---|---|
| 0 | Standalone brain, container, dev/prod switch | **done 19 Dec** |
| 1 | Pull every constant out of `config.js`, `controller.js`, `ui.js` into `data/config.yaml` with a schema and defaults; our house runs from its own config with no visible change | **done 20 Dec** (see Phase 1 below) |
| 2 | Providers: `ha` for lights/scenes/media/cameras/events and IR (see IR); `music_assistant`, `appletv` and `neeo_brain` (the brain's IR recipes) optional. The controller talks to roles, not entity ids | **done 20 Dec** (see Phase 2 below; `neeo_brain` untested) |
| 3 | Screens from config: Home tiles, scene buttons, room list, labels; split `ui.js` by screen | a second, made-up house config renders without code changes |
| 4 | Web admin: pairing wizard, entity picker, screen editor with the simulator, logs | a new user pairs and configures without editing files |
| 5 | Packaging: GHCR image, HA add-on repo, README, example configs, a fresh-install test on a clean VM | someone else installs it |
| 6 | Firmware patches (fonts, icons, Wi-Fi latency) as an opt-in local patcher: it reads the stock files from the user's own brain and applies our diff, with the same gate. NEEO's binaries are never shipped | v6 built from a user's brain matches ours byte for byte |
| 7 | Beta with a few NEEO owners (GitHub, the HA forum, r/neeo) | three outside installs working |

Phase 1 is the big safe step (pure refactor). Phase 3 is the biggest single job: `ui.js` assumes this house's
screen set. Phases 2 and 4 can run in parallel once 1 is in.

## Phase 1: what was done (20 Dec)

- **Snapshots first.** `test/snapshot.test.mjs` renders gui_xml, every screen's guidata (peek) and the simulator's
  screens from a fake state, offline and dry-run (a scratch copy of `src/` with its own `data/`; fetch, child
  processes and every Music Assistant write refused; frozen clock). Baseline of the house recorded from the code
  before the refactor; after it: identical, 3 variants x 27 files.
- **Where the snapshots live.** They name this house's entities and rooms, so the house baseline is in `data/snapshots/`
  (ignored). A second suite renders `config.example.yaml` (a made-up house) into `test/snapshots/`, public, and is
  what Phase 3 will check against ("a second, made-up house config renders").
- **Config.** `data/config.yaml` (ignored, mode 600), read by `src/settings.js` (schema, defaults, errors by path),
  mapped by `src/config.js` onto the old exports with the same shapes. YAML via the `yaml` package; a
  `data/config.json` with the same fields also works. `data/cameras.json` and `data/scenes.json` are folded in and no
  longer read. Inventory and the file: `docs/KNOWLEDGE.md` §12, `config.example.yaml`.
- **Decisions.** Keys are snake_case and stay close to the old exports (Phase 2/3 reshape them into `rooms:`; the
  sketch above is still the target). Env still wins over the file where it did before. Missing config = the server
  stops with "copy config.example.yaml". `ir:` is accepted and ignored until Phase 2. Room wording comes from
  `room.name` / `room.name_lower` / `room.lights_group` ("With Living Room", "Downstairs lights off").
- **Left for later.** Frame / art-mode wording and drawing, the ha-dash Netflix and painting extras (now off without
  `tv.ha_dash_url`), `en-GB` formatting, the screen set itself (Phase 3), `deploy/compose.yml`'s NAS address and
  the Dockerfile's `TZ` (Phase 5 packaging), `sim/` titles.

## Phase 2: what was done (20 Dec)

- **Roles and providers** in `src/providers/` (KNOWLEDGE §12 "Providers"): the controller's `run()` and the house
  scenes ask roles (music, the Apple TV, the TV's keys, lights, scenes, the doorbell, IR); each role's provider comes
  from `providers:`; every write leaves through one sink with four doors (`ha`, `ma`, `bridge`, `http`), which tests and
  `NEEO_DRYRUN=1` swap for a recorder. Camera stills go through the `ha` provider; the screens' state reads still use
  `ha.state` / `atv.js` directly (Phase 3 territory).
- **TV key styles** (idea credited to CarolinaControl/neeo-revived-ha-addon): `tv.keys { style: appletv | samsung |
  androidtv | custom, remote, map }`, and `tv.routes { nav, transport, volume, power }` send each key group to the
  Apple TV, the TV's remote, the music, IR, an entity or nowhere.
- **IR** as specified above: `ha` (tested with fakes) and `neeo_brain` (written from the documented brain API, untested).
- **Verification:** this house's snapshots are byte-identical; a routing test presses every key and action in a
  scratch copy and records the calls at the transport: the house and the example give the same calls as the Phase 1
  code, and a second made-up house (`test/configs/samsung-ha-only.yaml`: Apple TV through HA only, a Samsung TV for
  POWER and VOL, no power sensor, IR through HA and the brain) renders (snapshot suite `samsung`) and routes every key
  to the right service. The house config also routes cleanly with `providers.apple_tv: ha` (the plan's "done when").
- **Decisions.**
  - Defaults keep the old behaviour exactly; `tv.keys` alone changes nothing until a route names `tv` (explicit over
    magic). `data/config.yaml` needed no change.
  - `apple_tv` stays required: the screens assume an Apple TV. `tv.power_sensor` became optional, with `tv.entity`.
  - `providers.apple_tv: ha` ignores the bridge even when `ATV_BRIDGE_URL` is set; without a bridge the cached app list
    (`data/atv-apps.json`) is not loaded.
  - The music role has one provider (`music_assistant`): the Library, Queue and Speakers screens are MA's. An `ha`
    music provider (a plain media_player) is Phase 3 with the screens.
  - `NEEO_DRYRUN=1` now covers the simulator's `/api/action` too (the sink logs instead of sending).
  - One behaviour fix: a quick app pressed while the bridge's app list is empty sent its bundle id to HA's
    `select_source`; it now sends the app's name.
- **Left for Phase 3 / later.** Labels still say "Apple TV" whatever the routes; a house without an Apple TV; an `ha`
  music provider; binding a hard key per screen to IR (gui_xml keys are per screen); the screens' state reads through
  roles; a `media_player` TV's own app list. Phase 4: the admin page can list the brain's macros and recipes
  (`neeo_brain.js` `catalogue()` is there) and the entities for the routes. The brain path needs a beta owner with IR
  devices to confirm the URLs and the project's shape.

## Rules for the public code

- No IPs, entity ids, names or room names in code; defaults are empty or detected (`PUBLIC_HOST` from the outgoing
  interface).
- No NEEO binaries or fonts in the image; stock assets come from the user's brain at pairing.
- Bundled fonts stay OFL (Geist, Bricolage Grotesque); icons Lucide (ISC).
- Secrets only from the environment or the add-on's options.
- Our house config and data stay in this private setup, never in the public repo.

## Risks

- Only firmware 0.53.8 and one remote are tested; other brains' gui_xml may differ (the projectId handling is already
  general).
- Pairing still needs a working brain; a dead brain means no new pairing. Document it plainly.
- `ui.js` is large and tuned by hand to the firmware's quirks; splitting it must keep the firmware rules
  (placeholderText on image buttons, layout sent once, focus variants). Keep the existing tests and add screen
  snapshot tests before the split.
