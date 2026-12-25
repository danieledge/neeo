# The designer (setup page, phase 1)

The setup page's Designer (`/admin/#designer`) edits what the remote shows and what each button and key does. It
works on the config file (`data/config.yaml`) and nothing else: there is no second store. A save goes through the
same checked path as the Config page (backup, temp file, rename), and the remote gets it at the next restart, as
today.

Files: `admin/designer/designer.js` (the page), `admin/designer/map.js` (its model of the config, no DOM, tested),
`src/admin/designer-preview.js` + `src/admin/designer-child.mjs` (the preview), `src/ui/keymap.js` (Home's keys in
gui_xml), `test/designer.test.mjs`.

## 1. Data model: today's config as screens, widgets and actions

| Designer screen | Widgets (ordered) | Config it edits |
|---|---|---|
| Home rows | the built-in rows: tv, music, library, lights, cameras, rooms, heating; label + glyph each | `home.rows` (left out = the house's default rows; written only once changed) |
| Scene row | up to 4 buttons, each a house scene or a lighting scene | `home_scene_row`, or `rooms[i].home_scene_row` |
| House scenes | one-press scenes: name, key, glyph, event, steps, then-open screen, failure policy | `house_scenes` |
| Hardware keys | Home's 13 keys, short and long | `keys.home` (new) |
| POWER held | 1 to 3 buttons above Turn off the remote and Cancel: label, glyph, a house scene or steps of its own; the preview shows the popup | `power_menu` (left out = Night) |
| Docked screen | parts by priority: music, atv, clock, weather, camera; screen settings | `remote.dock_screen` (parts etc. new) |
| Cameras | cameras in order (name, entity, on Home, live, refresh); the doorbell | `cameras`, `doorbell` |
| Speakers | the Speakers screen's players; groups; default player per room; volume | `music.rooms`, `music.groups` (new), `rooms[i].music.player`, `music.volume_step`, `tv.routes.volume`, `apple_tv.volume_player` |
| Library and Now playing | Library tiles; Now playing buttons; search kinds; the foot line | `music.library`, `music.now_playing`, `music.search` (new) |

**Glyphs** are the names of `tools/fw/glyphs.mjs` (the picker shows all of them). `sofa`, `lbpause` and `lbrestore`
need firmware v6. The 24 from `moon` to `rain` need v21 (docs/FIRMWARE-V21.md). On an older build the remote and the
preview draw a stand-in (`src/fwfont.js` `GLYPH_STANDIN`), and the picker's tooltip names the build.

The TV's own key map (`tv.keys.map`) and `tv.routes` stay where they are: they say where the TV's keys go while the
TV is what is on, and the designer does not move them (phase 2 shows them).

**An action** (a press) is one of:

- `{ builtin: name }`: a built-in behaviour (`BUILTINS` in `src/settings.js`: tv.power, lights.off, all.pause, the
  music and TV transport and volume, the Apple TV's play/pause, home, menu, fwd, rew, the next/previous room, none);
- `{ screen: name }`: go to a screen (`GO_SCREENS`);
- `{ scene: key }`: run a house scene;
- `{ event: name }`: press a Home Assistant device trigger of the NEEO Remote device (`src/hasensors.js`);
- `{ action: service, entity, data? }`: call one Home Assistant action of the allow-list (`HA_STEP_SERVICES`);
  `input_select.select_option` / `select.select_option` take one entity of their domain and `data: { option }`.

**Scene-row buttons stay references** (a house scene key or a lighting scene id), as the remote has always read
them. A new button with any action is stored as a house scene of its own (one step `{ do: ha }`, `{ do: event }` or
`{ do: builtin }`, an `event:`, or only a `screen:`), and the row names its key. So every button can do anything a
scene can, and nothing new is needed at run time to draw or run it. A radio or playlist button is a house scene with a
`{ do: music.play, uri }` step.

**Scene steps** gain `delay` (`{ do: delay, ms }`), `builtin`, `music.play` and `music.group`. The steps between two
delays run side by side where they touch different things (the chains of `runPlan`, as before); a delay waits for all
of them. `on_error: stop` ends the scene at the next delay after a failed step; the default (`continue`) runs the rest,
as before.

## 2. What the schema gained

All optional; every default is today's behaviour, so an existing config reads and runs the same (tested: the
example, the three test houses and this house's `data/config.yaml` validate, and the designer's model writes each back
unchanged, to the byte).

- `keys.home.<key>.short|long`: one action each. Keys: menu, mute, ch_up, ch_down, vol_up, vol_down, back, power, ok,
  up, down, left, right. Allowed presses (`HW_KEYS`): arrows and OK long only (short moves the focus); vol_up,
  vol_down and power short only (VOL repeats; POWER held is the power-off question).
- `house_scenes[].on_error`, `screen` (any of `GO_SCREENS`, checked against what the house has), screen-only scenes;
  steps `delay`, `builtin`, `music.play`, `music.group`.
- `power_menu` (23 Dec): POWER held's buttons, 1 to 3, each `{ label, icon?, scene }` or `{ label, icon?, steps }`;
  left out, Night (the house scene `night`) as before. A button's scene must be a `house_scenes` key.
- Scene steps (23 Dec): `{ do: ha, service: input_select.select_option, entity, option }` (and `select.select_option`;
  the steps after it wait for it), and `{ do: frame.update, refresh? }` (ha-dash's POST /api/frame: the Frame's
  dashboard or art at once; without `tv.ha_dash_url` / `HA_DASH_URL` it is skipped with a log line).
- `remote.dock_screen.parts`, `weather`, `clock` (24h/12h), `date` (long/short/none), `camera`, `camera_as`
  (part/background), `camera_refresh_s`.
- `cameras[].home`, `live`, `refresh_s`; `doorbell.popup`.
- `music.groups`, `music.library`, `music.search`, `music.now_playing.buttons|foot`.

Errors name the exact path (`keys.home.up: Home keeps the short press of up (it moves the focus)`), and the page shows
each under its field.

## 3. Routing: Home's keys without breaking the Apple TV screen (proposal, built)

Keys are per screen, so a mapping on Home never reaches another screen: `keys.home` is applied to Home's copies only
(`applyKeyMap` in `src/ui/keymap.js`, before the INSTANT rewrite), and the Apple TV, Now playing and every other
screen keep the bindings they have. Phase 1 maps Home only; `keys.<screen>` is the shape for later screens.

- A short press of MENU, MUTE, CH, BACK becomes the key's press callback; POWER's short is its release (its long press
  stays the firmware's power-off question).
- A long press makes the short one fire on release (so a hold does not fire both); arrows and OK keep their focus
  moves on press and get only a long press. OK's long applies to every focus copy of Home.
- A press is `TriggerAction('zzk.home.<key>.<press>')`; the server runs `kact:` (`actionPlan`). A screen action is a
  local `ChangeScreen` as well, so it is instant.
- The remote has no play/pause key; play/pause is `{ builtin: music.toggle }` or `atv.play_pause` on any mappable key.

## 4. Backward compatibility

- No new field is required; every default is what the server did before. `config.example.yaml` documents them (as
  comments, so the example and its snapshots are unchanged).
- A save that changes nothing leaves the file byte for byte (`mergeYaml` returns the old text). A change keeps the
  comments, as the Config page always did (the yaml writer re-flows comment columns: unchanged from before).
- The designer reads `GET /admin/api/designer` (the config, its hash, the choices it offers) and saves with
  `POST /admin/api/config { config, base: hash }`: a file changed since the page loaded it is a 409 "changed
  elsewhere: reload", nothing written. `POST /admin/api/config/undo { base }` puts back the newest backup and keeps the
  file it replaces as a backup too (so a second undo redoes). Both are behind the login and the Origin check.

## 5. The preview

`POST /admin/api/designer/preview { config, screen, theme }` runs `src/admin/designer-child.mjs` in a scratch tree: a
temp copy of `src/`, its own `data/` with only the config, the option words and the running firmware version, a clean
environment (no tokens), fetch, WebSocket and child processes stubbed, and ui.js's dry hook. It returns our gui_xml in
a small shell of the brain's parts, the screen's content and values, its pictures (PNG data URLs), and for each action
id of the screen what a press would do (explain.js words). The page draws it with the viewer's renderer (the
firmware's bitmap fonts) and answers a tap or a key with those words. Home Assistant's live states (ids, states and
plain attributes, no pictures or tokens) are handed in so Home looks like the house; nothing reaches a device.

## 6. Ideas borrowed (ideas only, no code)

- **Unfolded Circle (Remote Two, its activity editor):** short and long press per key; activities as ordered steps with
  delay steps; a per-activity failure policy (stop or carry on); the list of entities an activity uses ("Entities
  used" under a house scene).
- **hass-av-scenes:** preview a press before saving (our dry-run explanations); a scene as a flow of steps; the
  "changed elsewhere, reload" guard on save.
- **Universal Remote Card (Home Assistant):** rows and columns of widgets, a palette to add from, a key palette of
  built-in actions.

Licences: nothing was copied or adapted from any of them; their code was not read for this. Check each project's
licence before taking any code later.

## 7. Phases

- **Phase 1 (this):** Home rows, the scene row, house scenes, Home's keys, the docked screen, cameras and the
  doorbell, Music Assistant (speakers, groups, default player, volume, Library, search, Now playing buttons), with the
  live preview, inline errors, save with the conflict check, and undo.
- **Phase 2:** other screens' layouts and keys (`keys.<screen>`), the TV key map in the designer, colours per widget,
  Now playing widgets beyond the button row, the Speakers screen showing groups.
- **Phase 3:** new widget types (sliders, an entity tile), several pages of Home.

## Decisions for the owner

- New buttons are stored as house scenes (one step or an event); is that the shape you want, or a `buttons:` section?
- Home only for key mapping in phase 1; arrows and OK long press only; POWER short only.
- `music.search` keeps playlists out by default (the 21 Dec Spotify rate limit).
- Home's Cameras row names the cameras marked `home` only when some are not (else the count, as before).
- `doorbell.popup: false` notes a ring without the doorbell screen; a "Home hero only" mode is not built.
