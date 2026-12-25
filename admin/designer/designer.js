// The setup page's designer (docs/DESIGNER.md, phase 1): Home's rows, the scene row, the house scenes and Home's
// hardware keys as lists of widgets, each with its action; a live preview drawn by the viewer's renderer from the
// unsaved config (dry run: a press says what it would do); inline problems at the field; save with a "changed
// elsewhere" check, and undo of the last save. Plain DOM like admin.js; text from the config goes in as text only.
import { ROW_NAMES, KEY_NAMES, STEP_NAMES, homeRows, setHomeRows, sceneRow, sceneRowPath, getPath, setPath, roomScenes, sceneFor, renameSceneKey, sceneUses, entitiesUsed, homeKeys, setHomeKey, pressText, pressKind, newSceneKey, powerMenu, powerStart, setPowerMenu } from './map.js';
import { loadGui, contentAreas, callbacks, screenKeys, frame, hitAt, TR2_VARS } from '/admin/viewer/model.js';
import { paint, loadFonts, fontReady } from '/admin/viewer/paint.js';

let X; // the page's helpers from admin.js: { h, api, ico, toast, restart }
const D = { cfg: null, work: null, saved: '', hash: null, screen: 'home', sel: null, room: 0, problems: [], preview: null, theme: null, ents: new Map(), seq: 0, timer: null, said: null, drag: null, pv: null, maItems: null };
const PRESS_KINDS = [['none', 'As usual'], ['builtin', 'Built-in'], ['screen', 'Go to a screen'], ['scene', 'Run a house scene'], ['event', 'Home Assistant event'], ['action', 'Home Assistant action']];
const SCREENS = [['home', 'Home rows'], ['scenes', 'Scene row'], ['house', 'House scenes'], ['keys', 'Hardware keys'], ['power', 'POWER held'], ['dock', 'Docked screen'], ['cameras', 'Cameras'], ['speakers', 'Speakers'], ['library', 'Library and Now playing']];
// the screen the preview shows for each part of the designer
const PREVIEW_OF = { home: 'home', scenes: 'home', house: 'home', keys: 'home', power: 'home', dock: 'dock', cameras: 'cams', speakers: 'rooms', library: 'lib' };
const clone = (v) => JSON.parse(JSON.stringify(v));
const pstr = (p) => p.reduce((s, k) => (typeof k === 'number' ? `${s}[${k}]` : s ? `${s}.${k}` : k), '');

export async function viewDesigner(main, helpers) {
  X = helpers;
  const r = await X.api('/admin/api/designer');
  if (!r.ok) throw new Error(r.error ?? 'no config');
  if (!r.config) { main.replaceChildren(X.h('p', { class: 'result bad' }, `The config does not parse: ${r.parseError}. Fix it in Config > Raw first.`)); return; }
  D.cfg = r; D.work = clone(r.config); D.saved = JSON.stringify(r.config); D.hash = r.hash; D.problems = r.problems ?? []; D.sel = null;
  loadFonts(['ico28', 'geist15', 'geist18', 'geist22', 'normal', 'small', 'symbol', 'smallsymbol'], () => { drawPreview(); if (D.picker) D.picker(); });
  const { h } = X;
  main.replaceChildren(
    h('header', { class: 'head' }, h('div', {}, h('h1', {}, 'Designer'), h('p', {}, 'Home\'s rows, buttons and keys, each with what it does. The preview is the remote\'s own drawing of the unsaved config; pressing in it says what would happen, nothing is sent. Nothing reaches the remote until you save.')),
      h('div', { class: 'actions' }, h('button', { class: 'ab ghost', onclick: undo, title: 'Put back the config before the last save' }, X.ico('rotate-ccw', 18), 'Undo last save'), h('button', { class: 'ab ghost', onclick: () => viewDesigner(main, helpers) }, X.ico('refresh-cw', 18), 'Reload'))),
    h('div', { class: 'problems', id: 'dproblems', hidden: true }),
    h('div', { class: 'designer' },
      h('nav', { class: 'dscreens', 'aria-label': 'Screens' }, ...SCREENS.map(([id, name]) => h('button', { class: 'tab', 'data-s': id, 'aria-pressed': String(D.screen === id), onclick: () => { const was = pvScreen(); D.screen = id; D.sel = null; drawAll(); if (pvScreen() !== was) previewSoon(0); else drawPreview(); /* POWER held: the popup over the same Home */ } }, name)),
        h('label', { class: 'f', id: 'droomf' }, h('span', {}, 'Room'), h('select', { id: 'droom', onchange: (ev) => { D.room = Number(ev.target.value); D.sel = null; drawAll(); previewSoon(0); } }))),
      h('section', { class: 'dlist', id: 'dlist', 'aria-label': 'Widgets' }),
      h('section', { class: 'dedit', id: 'dedit', 'aria-label': 'Edit' }),
      h('aside', { class: 'dpreview', 'aria-label': 'Preview' },
        h('div', { class: 'seg', id: 'dz-theme', role: 'group', 'aria-label': 'Day or night' }, ['night', 'day'].map((t) => h('button', { 'aria-pressed': String(D.theme === t), onclick: (ev) => { D.theme = t; for (const b of ev.currentTarget.parentNode.children) b.setAttribute('aria-pressed', String(b === ev.currentTarget)); previewSoon(0); } }, t === 'night' ? 'Night' : 'Day'))),
        h('label', { class: 'f' }, h('span', {}, 'Preview'), h('select', { id: 'dpv', onchange: (ev) => { D.pv = ev.target.value || null; previewSoon(0); } },
          h('option', { value: '' }, 'The screen being edited'), ...[['home', 'Home'], ['np', 'Now playing'], ['lib', 'Library'], ['rooms', 'Speakers'], ['cams', 'Cameras'], ['door', 'Doorbell'], ['dock', 'Docked']].map(([v, t]) => h('option', { value: v }, t)))),
        h('canvas', { id: 'dcanvas', width: 480, height: 800, 'aria-label': 'Home as the remote draws it' }),
        h('div', { class: 'dkeys', 'aria-label': 'Hardware keys: what they do on the screen shown' }, ...['POWER', 'BACK', 'MENU', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'OK', 'VOLUP', 'VOLDOWN', 'MUTE', 'CHUP', 'CHDOWN', 'HOME'].map((k) => h('button', { class: 'ab small ghost', onclick: () => sayKey(k) }, k))),
        h('div', { class: 'dsaid', id: 'dsaid', 'aria-live': 'polite' }, h('p', { class: 'muted' }, 'Press a button in the preview, or a key above.')))),
    h('div', { class: 'savebar', id: 'dsave' }));
  const cv = document.getElementById('dcanvas');
  cv.addEventListener('click', (ev) => { const b = cv.getBoundingClientRect(); pressAt(((ev.clientX - b.left) / b.width) * 480, ((ev.clientY - b.top) / b.height) * 800); });
  drawAll();
  previewSoon(0);
}

// ── state ───────────────────────────────────────────────────────────
const dirty = () => JSON.stringify(D.work) !== D.saved;
let checkT;
function changed({ redraw = true } = {}) {
  if (redraw) drawAll();
  drawSave();
  clearTimeout(checkT);
  checkT = setTimeout(async () => { const r = await X.api('/admin/api/check', { config: D.work }); D.problems = r.problems ?? []; D.cfg.effective = r.effective ?? D.cfg.effective; showProblems(); }, 350);
  previewSoon();
}
function drawAll() {
  for (const b of document.querySelectorAll('.dscreens .tab')) b.setAttribute('aria-pressed', String(b.dataset.s === D.screen));
  const rooms = D.cfg.effective?.rooms ?? [];
  const rs = document.getElementById('droom');
  if (rs) { rs.replaceChildren(...rooms.map((r, i) => X.h('option', { value: i, selected: i === D.room }, r.name))); document.getElementById('droomf').hidden = rooms.length < 2; }
  drawList(); drawEdit(); drawSave(); showProblems();
}
function drawSave() {
  const bar = document.getElementById('dsave');
  if (!bar) return;
  const { h } = X;
  const n = D.problems.length;
  bar.replaceChildren(h('span', { class: n ? 'err' : 'muted' }, n ? `${n} problem${n > 1 ? 's' : ''}: nothing can be saved until they are fixed` : dirty() ? 'Unsaved changes' : 'Saved'),
    h('button', { class: 'ab ghost', disabled: !dirty(), onclick: () => { D.work = JSON.parse(D.saved); D.sel = null; changed(); } }, 'Discard'),
    h('button', { class: 'ab primary', disabled: !dirty() || n > 0, onclick: save }, X.ico('save', 18), 'Save'));
}

// ── the widget lists of the screen picked ───────────────────────────
// Each screen is one or more lists (sections): items { id, name, sub, icon, move, remove }, a move, an "Add" palette.
const arr = (p) => getPath(D.work, p) ?? [];
function arrSet(p, a) { setPath(D.work, p, a); }
const moveIn = (p) => (from, to) => { const a = arr(p).slice(); a.splice(to, 0, a.splice(from, 1)[0]); arrSet(p, a); };
const removeAt = (p, i, after) => () => { const a = arr(p).slice(); a.splice(i, 1); arrSet(p, a); after?.(); D.sel = null; changed(); };
const dockPath = ['remote', 'dock_screen'];
const ROW_GLYPH = { tv: 'tv', music: 'music', library: 'library', lights: 'light', cameras: 'camera', rooms: 'home', heating: 'thermometer' };
const DOCK_NAMES = { music: ['Music now playing', 'music'], atv: ['Apple TV now playing', 'tv'], clock: ['Clock and date', 'sun'], weather: ['Weather', 'sun'], camera: ['Camera still', 'camera'] };
const LIB_NAMES = { recent: 'Recently played', favourites: 'Favourites', playlists: 'Playlists', albums: 'Albums', artists: 'Artists', radios: 'Radio' };
const NP_NAMES = { queue: ['Queue', 'queue'], library: ['Library', 'library'], speakers: ['Speakers', 'speaker'] };
/** The music section's lists, filled with today's defaults when the config leaves them out (written only once changed). */
const musicList = (k, def) => getPath(D.work, ['music', ...k]) ?? def;
function sections() {
  const d = D.cfg.designer;
  if (D.screen === 'home') {
    const { rows } = homeRows(D.work, D.cfg.effective), on = new Set(rows.map((r) => r.row));
    return [{ max: 5, items: rows.map((r, i) => ({ id: `row:${r.row}`, name: r.label ?? ROW_NAMES[r.row], sub: r.label ? ROW_NAMES[r.row] : 'built-in row', icon: r.icon ?? ROW_GLYPH[r.row], move: true, remove: () => { rows.splice(i, 1); setHomeRows(D.work, rows, D.cfg.effective); D.sel = null; changed(); } })),
      move: (a, b) => { rows.splice(b, 0, rows.splice(a, 1)[0]); setHomeRows(D.work, rows, D.cfg.effective); },
      opts: d.rows.filter((r) => !on.has(r)).map((r) => [`row:${r}`, ROW_NAMES[r]]), add: (v) => { rows.push({ row: v.slice(4), label: null, icon: null }); setHomeRows(D.work, rows, D.cfg.effective); D.sel = v; } }];
  }
  if (D.screen === 'scenes') {
    const w = sceneRow(D.work, D.room), refs = w.map((y) => y.ref), on = new Set(refs), p = sceneRowPath(D.work, D.room);
    return [{ max: 4, items: w.map((x, i) => ({ id: `sr:${i}`, name: x.name, sub: x.kind === 'house' ? 'house scene' : x.kind === 'light' ? 'lighting scene' : 'not in the config', icon: x.icon, move: true, remove: () => { refs.splice(i, 1); setPath(D.work, p, refs); D.sel = null; changed(); } })),
      move: (a, b) => { refs.splice(b, 0, refs.splice(a, 1)[0]); setPath(D.work, p, refs); },
      opts: [['new', 'A new button (any action)…'], ...(D.cfg.effective?.music && d.steps.includes('music.play') ? [['play', 'A radio or playlist (one tap)…']] : []),
        ...(D.work.house_scenes ?? []).filter((s) => !on.has(s.key)).map((s) => [`hs:${s.key}`, `${s.name} (house scene)`]), ...roomScenes(D.work, D.room).filter((s) => !on.has(s.id)).map((s) => [`ls:${s.id}`, `${s.name} (lighting scene)`])],
      add: (v) => {
        if (v === 'new' || v === 'play') { const sc = v === 'new' ? sceneFor(D.work, 'Button', 'scene', { builtin: 'lights.off' }) : { key: newSceneKey(D.work, 'radio'), name: 'Radio', icon: 'music', steps: [{ do: 'music.play', uri: '' }] }; (D.work.house_scenes ??= []).push(sc); refs.push(sc.key); }
        else refs.push(v.slice(3));
        setPath(D.work, p, refs); D.sel = `sr:${refs.length - 1}`;
      } }];
  }
  if (D.screen === 'house') {
    const list = D.work.house_scenes ?? [];
    return [{ items: list.map((sc, i) => ({ id: `hs:${i}`, name: sc.name, sub: `${(sc.steps ?? []).length} step${(sc.steps ?? []).length === 1 ? '' : 's'}${sc.event ? `, event ${sc.event}` : ''}`, icon: sc.icon, move: true, remove: () => {
      const uses = sceneUses(D.work, sc.key);
      if (uses.length && !confirm(`${sc.name} is used by ${uses.join(', ')}. Remove it there too?`)) return;
      for (const u of uses) { const p = u.match(/[a-z_]+|\d+/g).map((k) => (/^\d+$/.test(k) ? Number(k) : k)); const a = getPath(D.work, p); if (Array.isArray(a)) setPath(D.work, p, a.filter((k) => k !== sc.key)); else setHomeKey(D.work, p[2], p[3], null); }
      list.splice(i, 1); D.sel = null; changed();
    } })), move: moveIn(['house_scenes']),
    opts: [['new', 'A new house scene']], add: () => { (D.work.house_scenes ??= []).push({ key: newSceneKey(D.work, 'scene'), name: 'Scene', icon: 'scene', steps: [{ do: 'lights.off', ids: 'downstairs' }] }); D.sel = `hs:${D.work.house_scenes.length - 1}`; } }];
  }
  if (D.screen === 'keys') {
    const keys = homeKeys(D.work);
    return [{ items: Object.entries(KEY_NAMES).map(([k, name]) => ({ id: `key:${k}`, name, sub: `${d.hwKeys[k].includes('s') ? `short: ${pressText(keys[k].short, d)}` : 'short: moves the focus'}${d.hwKeys[k].includes('l') ? ` · long: ${pressText(keys[k].long, d)}` : ''}` })) }];
  }
  if (D.screen === 'power') {
    // 23 Dec (the owner): POWER held's buttons (power_menu); Turn off the remote and Cancel always stay under them
    const pm = powerMenu(D.work), list = pm.buttons, used = new Set(list.map((b) => b.scene).filter(Boolean));
    const own = () => (pm.implicit ? powerStart(D.work) : list);
    const name = (k) => (D.work.house_scenes ?? []).find((x) => x.key === k)?.name ?? k;
    return [{ title: 'Buttons', doc: 'Above Turn off the remote and Cancel, in this order (1 to 3).', max: 3,
      items: list.map((b, i) => ({ id: `pw:${i}`, name: b.label, sub: `${pm.implicit ? 'as usual (no power_menu): ' : ''}${b.scene ? `house scene ${name(b.scene)}` : b.steps ? `${b.steps.length} step${b.steps.length === 1 ? '' : 's'} of its own` : 'the room\'s lights off'}`, icon: b.icon ?? 'power', move: !pm.implicit,
        remove: pm.implicit ? null : () => { const a = list.slice(); a.splice(i, 1); setPowerMenu(D.work, a); D.sel = null; changed(); } })),
      move: (a, b) => { const x = list.slice(); x.splice(b, 0, x.splice(a, 1)[0]); setPowerMenu(D.work, x); },
      opts: [['new', 'A new house scene (TV off)…'], ['steps', 'Steps of its own…'], ...(D.work.house_scenes ?? []).filter((x) => !used.has(x.key) || pm.implicit).map((x) => [`hs:${x.key}`, `${x.name} (house scene)`])],
      add: (v) => {
        const a = own().slice();
        if (v === 'new') { const sc = { key: newSceneKey(D.work, 'tv_off'), name: 'TV off', icon: 'tv', steps: [{ do: 'tv', on: false }] }; (D.work.house_scenes ??= []).push(sc); a.push({ label: sc.name, icon: 'tv', scene: sc.key }); }
        else if (v === 'steps') a.push({ label: 'Button', icon: 'power', steps: [{ do: 'tv', on: false }] });
        else { const sc = (D.work.house_scenes ?? []).find((x) => x.key === v.slice(3)); a.push({ label: sc?.name ?? v.slice(3), ...(sc?.icon ? { icon: sc.icon } : {}), scene: v.slice(3) }); }
        setPowerMenu(D.work, a.slice(0, 3)); D.sel = `pw:${Math.min(a.length, 3) - 1}`;
      } }];
  }
  if (D.screen === 'dock') {
    const ds = getPath(D.work, dockPath);
    if (!ds) return [];
    const parts = ds.parts ?? ['music', 'atv', 'clock', 'weather'], on = new Set(parts), pp = [...dockPath, 'parts'];
    const own = () => { if (!ds.parts) ds.parts = parts.slice(); };
    return [{ title: 'Parts, by priority', doc: 'Music and Apple TV take the whole screen while they play (the first of them that plays); the others stand top to bottom in this order.', max: 5,
      items: parts.map((p, i) => ({ id: `dock:${p}`, name: DOCK_NAMES[p][0], sub: p === 'camera' ? (ds.camera ?? 'no camera picked') : p === 'weather' ? (ds.weather ?? 'the first weather entity') : p === 'clock' ? `${ds.clock ?? '24h'}, date ${ds.date ?? 'long'}` : 'while it plays', icon: DOCK_NAMES[p][1], move: true, remove: () => { own(); removeAt(pp, i)(); } })),
      move: (a, b) => { own(); moveIn(pp)(a, b); }, opts: d.dockParts.filter((p) => !on.has(p)).map((p) => [`dock:${p}`, DOCK_NAMES[p][0]]),
      add: (v) => { own(); ds.parts.push(v.slice(5)); D.sel = v; } }];
  }
  if (D.screen === 'cameras') {
    const cams = D.work.cameras ?? [];
    return [{ title: 'Cameras', doc: 'The Cameras screen, in this order (the first is the large one).', items: cams.map((c, i) => ({ id: `cam:${i}`, name: c.name, sub: `${c.id}${c.live === false ? ' · stills only' : ''}${c.home === false ? ' · not on Home' : ''}${c.refresh_s ? ` · every ${c.refresh_s} s` : ''}`, icon: 'camera', move: true, remove: removeAt(['cameras'], i) })),
      move: moveIn(['cameras']), opts: [['new', 'A camera']], add: () => { (D.work.cameras ??= []).push({ id: 'camera.new_camera', name: 'Camera' }); D.sel = `cam:${D.work.cameras.length - 1}`; } },
    { title: 'Doorbell', items: D.work.doorbell ? [{ id: 'door', name: 'Doorbell', sub: `${D.work.doorbell.camera} · ${D.work.doorbell.popup === false ? 'no popup' : `popup ${D.work.doorbell.popup_seconds ?? 60} s`}`, icon: 'bell' }] : [],
      opts: D.work.doorbell ? [] : [['door', 'A doorbell']], add: () => { D.work.doorbell = {}; const cam = (D.work.cameras ?? [])[0]?.id; if (cam) D.work.doorbell.camera = cam; /* no made-up entity ids: the empty fields are flagged by the check */ D.sel = 'door'; } }];
  }
  if (D.screen === 'speakers') {
    if (!D.work.music) return [];
    const pl = D.work.music.rooms ?? [], gr = D.work.music.groups ?? [];
    return [{ title: 'Speakers', doc: 'The Speakers screen\'s players, in order, with their names (Music Assistant ids).', items: pl.map((p, i) => ({ id: `spk:${i}`, name: p.name, sub: p.id, icon: 'speaker', move: true, remove: removeAt(['music', 'rooms'], i) })),
      move: moveIn(['music', 'rooms']), opts: [['new', 'A speaker']], add: () => { (D.work.music.rooms ??= []).push({ id: '', name: 'Speaker' }); D.sel = `spk:${D.work.music.rooms.length - 1}`; } },
    { title: 'Groups', doc: 'Speaker presets: a scene step "Group speakers" joins them to the first (a button on Home can run it).', max: 8, items: gr.map((g, i) => ({ id: `grp:${i}`, name: g.name, sub: g.players.join(', '), icon: g.icon ?? 'speaker', move: true, remove: removeAt(['music', 'groups'], i) })),
      move: moveIn(['music', 'groups']), opts: [['new', 'A group']], add: () => { (D.work.music.groups ??= []).push({ name: `Group ${gr.length + 1}`, players: [D.work.music.player ?? '', ''].filter((x, j) => x || j) }); D.sel = `grp:${D.work.music.groups.length - 1}`; } }];
  }
  if (D.screen === 'library') {
    if (!D.work.music) return [];
    const lib = musicList(['library'], d.libKinds.slice()), btn = musicList(['now_playing', 'buttons'], d.npButtons.slice());
    const own = (k, v) => { if (!getPath(D.work, ['music', ...k])) setPath(D.work, ['music', ...k], v); };
    return [{ title: 'Library tiles', doc: 'The Library screen\'s tiles, in order.', max: 6,
      items: lib.map((k, i) => ({ id: `lib:${k}`, name: LIB_NAMES[k], sub: '', icon: k === 'radios' ? 'music' : 'library', move: true, remove: lib.length > 1 ? () => { own(['library'], lib); removeAt(['music', 'library'], i)(); } : null })),
      move: (a, b) => { own(['library'], lib); moveIn(['music', 'library'])(a, b); }, opts: d.libKinds.filter((k) => !lib.includes(k)).map((k) => [`lib:${k}`, LIB_NAMES[k]]), add: (v) => { own(['library'], lib); D.work.music.library.push(v.slice(4)); } },
    { title: 'Now playing buttons', doc: 'Under the transport, in order (none: no row).', max: 3,
      items: btn.map((k, i) => ({ id: `np:${k}`, name: NP_NAMES[k][0], icon: NP_NAMES[k][1], move: true, remove: () => { own(['now_playing', 'buttons'], btn); removeAt(['music', 'now_playing', 'buttons'], i)(); } })),
      move: (a, b) => { own(['now_playing', 'buttons'], btn); moveIn(['music', 'now_playing', 'buttons'])(a, b); }, opts: d.npButtons.filter((k) => !btn.includes(k)).map((k) => [`np:${k}`, NP_NAMES[k][0]]), add: (v) => { own(['now_playing', 'buttons'], btn); D.work.music.now_playing.buttons.push(v.slice(3)); } }];
  }
  return [];
}
function drawList() {
  const el = document.getElementById('dlist');
  if (!el) return;
  const { h } = X;
  const secs = sections();
  el.replaceChildren(...[h('h2', {}, SCREENS.find(([id]) => id === D.screen)[1]), h('p', { class: 'doc muted' }, SCREEN_DOC[D.screen]()),
    SETTINGS[D.screen] ? h('button', { class: `ab small ghost${D.sel === 'settings' ? ' sel' : ''}`, onclick: () => { D.sel = 'settings'; drawAll(); } }, X.ico('settings-2', 16), 'Screen settings') : null,
    ...secs.map((sec, si) => h('section', { class: 'wsec' }, sec.title ? h('h3', {}, sec.title) : null, sec.doc ? h('p', { class: 'doc muted' }, sec.doc) : null,
      h('ol', { class: 'wlist', role: 'list' }, ...sec.items.map((it, i) => h('li', {
        class: `witem${D.sel === it.id ? ' sel' : ''}`, draggable: it.move ? 'true' : null,
        ondragstart: (ev) => { D.drag = [si, i]; ev.dataTransfer.effectAllowed = 'move'; }, ondragover: (ev) => { if (D.drag?.[0] === si && it.move) ev.preventDefault(); },
        ondrop: (ev) => { ev.preventDefault(); if (D.drag?.[0] === si && D.drag[1] !== i) { sec.move(D.drag[1], i); D.sel = null; changed(); } D.drag = null; }
      },
      it.move ? h('span', { class: 'grip', 'aria-hidden': 'true' }, '::') : h('span', { class: 'grip' }),
      glyphEl(it.icon), h('button', { class: 'wname', onclick: () => { D.sel = it.id; drawAll(); } }, h('b', {}, it.name), h('span', { class: 'muted' }, it.sub ?? '')),
      it.move ? h('span', { class: 'moves' },
        h('button', { class: 'ab small icon ghost', 'aria-label': `Move ${it.name} up`, disabled: i === 0, onclick: () => { sec.move(i, i - 1); D.sel = null; changed(); } }, X.ico('arrow-up', 16)),
        h('button', { class: 'ab small icon ghost', 'aria-label': `Move ${it.name} down`, disabled: i === sec.items.length - 1, onclick: () => { sec.move(i, i + 1); D.sel = null; changed(); } }, X.ico('arrow-down', 16))) : null,
      it.remove ? h('button', { class: 'ab small icon ghost', 'aria-label': `Remove ${it.name}`, onclick: () => it.remove() }, X.ico('trash-2', 16)) : null))),
      sec.opts?.length ? h('label', { class: 'f palette' }, h('span', {}, 'Add'), h('select', { disabled: sec.max != null && sec.items.length >= sec.max, onchange: (ev) => { const v = ev.target.value; ev.target.value = ''; if (v) { sec.add(v); changed(); } } },
        h('option', { value: '' }, sec.max != null && sec.items.length >= sec.max ? `Full (${sec.max})` : 'Add…'), ...sec.opts.map(([v, t]) => h('option', { value: v }, t)))) : null)),
    !secs.length && SETTINGS[D.screen] ? h('p', { class: 'empty' }, 'Nothing to list yet: see the screen settings.') : null].filter(Boolean));
}
const SCREEN_DOC = {
  home: () => `Home's rows under the hero, in order (at most five). ${homeRows(D.work, D.cfg.effective).implicit ? 'Now: the house\'s default rows.' : ''}`,
  scenes: () => `The buttons under the rows (at most four). Each runs a house scene or a lighting scene${D.cfg.look?.scenes ? '' : ' (this server draws them once the option words native and scenes are on)'}.`,
  house: () => 'One press, several things: steps in order, with waits between. Used by the scene row (option words `native scenes`), keys and POWER held (needs the word `smartkeys` too).',
  power: () => `What holding POWER offers${D.cfg.look?.smartkeys === false ? ' (this server shows the remote\'s own question until the option words native and smartkeys are on)' : ''}: up to three buttons, then Turn off the remote and Cancel, which always stay. Each runs a house scene or steps of its own. With none set it is Night (the house scene night). Touch only, as the remote's own question.`,
  keys: () => 'What Home\'s keys do. Arrows and OK move the focus on Home, so only their long press can be mapped; the Apple TV screen keeps its own keys.',
  dock: () => (getPath(D.work, dockPath) ? 'What the remote shows on its dock (firmware v18). It updates with the dock polls, about every 31 s.' : 'The docked screen is off in this config (firmware v18 keeps the screen on while the remote sits on its dock).'),
  cameras: () => 'Which cameras, their order and names, which Home names, live picture and refresh per camera; the doorbell.',
  speakers: () => (D.work.music ? 'The Music Assistant players the remote offers, the default player per room, speaker groups and the volume.' : 'No music section in this config.'),
  library: () => (D.work.music ? 'The Library screen, the search and the Now playing screen.' : 'No music section in this config.')
};

// ── the editor of the widget picked ─────────────────────────────────
function drawEdit() {
  const el = document.getElementById('dedit');
  if (!el) return;
  const { h } = X;
  if (!D.sel) { el.replaceChildren(h('p', { class: 'empty' }, 'Pick a widget to edit it.')); return; }
  const [kind, ref] = [D.sel.split(':')[0], D.sel.slice(D.sel.indexOf(':') + 1)];
  if (D.sel === 'settings' && SETTINGS[D.screen]) { el.replaceChildren(...SETTINGS[D.screen]()); return; }
  if (kind === 'dock') {
    const ds = getPath(D.work, dockPath), p = dockPath, put = (k, v) => { if (v == null || v === '') delete ds[k]; else ds[k] = v; changed({ redraw: false }); drawList(); };
    const body = {
      music: [h('p', { class: 'doc muted' }, 'While music plays in this room: its cover, title and artist, the time above. OK on the cover opens Now playing.')],
      atv: [h('p', { class: 'doc muted' }, 'While the Apple TV plays something with a title: its picture, title and app.')],
      clock: [select('Clock', [['24h', '24 hours (18:05)'], ['12h', '12 hours (6:05 pm)']], ds.clock ?? '24h', (v) => put('clock', v), [...p, 'clock']),
        select('Date', [['long', 'Tuesday 23 December'], ['short', 'Tue 23 Dec'], ['none', 'No date']], ds.date ?? 'long', (v) => put('date', v), [...p, 'date'])],
      weather: [entityField('Weather entity (empty: the first one)', ds.weather ?? '', 'weather', (v) => put('weather', v || null), [...p, 'weather'])],
      camera: [entityField('Camera', ds.camera ?? '', 'camera', (v) => put('camera', v || null), [...p, 'camera']),
        select('Shown as', [['part', 'A part, in its place'], ['background', 'The background, behind the others']], ds.camera_as ?? 'part', (v) => put('camera_as', v), [...p, 'camera_as']),
        num('A new still every (s)', ds.camera_refresh_s ?? 120, (v) => put('camera_refresh_s', v), [...p, 'camera_refresh_s'], 30, 3600)]
    }[ref] ?? [];
    el.replaceChildren(h('h2', {}, DOCK_NAMES[ref]?.[0] ?? ref), ...body);
    return;
  }
  if (kind === 'cam') {
    const i = Number(ref), cam = D.work.cameras?.[i];
    if (!cam) { el.replaceChildren(); return; }
    const p = ['cameras', i], put = (k, v) => { if (v == null || v === '') delete cam[k]; else cam[k] = v; changed({ redraw: false }); drawList(); };
    el.replaceChildren(h('h2', {}, cam.name),
      text('Name', cam.name, (v) => put('name', v), [...p, 'name']),
      entityField('Camera entity', cam.id, 'camera', (v) => put('id', v), [...p, 'id']),
      check('Named on Home\'s Cameras row', cam.home !== false, (v) => put('home', v ? null : false), [...p, 'home']),
      check('Live picture allowed (firmware v15; off: stills only)', cam.live !== false, (v) => put('live', v ? null : false), [...p, 'live']),
      num('A new still every (s; empty: 5 on its own screen, 30 in the grid)', cam.refresh_s ?? '', (v) => put('refresh_s', v), [...p, 'refresh_s'], 5, 600));
    return;
  }
  if (kind === 'door') {
    const db = D.work.doorbell, p = ['doorbell'], put = (k, v) => { if (v == null || v === '') delete db[k]; else db[k] = v; changed({ redraw: false }); drawList(); };
    el.replaceChildren(h('h2', {}, 'Doorbell'),
      entityField('Its camera', db.camera, 'camera', (v) => put('camera', v), [...p, 'camera']),
      text('Ring entity (its state is the time of the last ring)', db.ring, (v) => put('ring', v.trim()), [...p, 'ring'], 'event.doorbell_ring'),
      entityField('Person sensor (optional)', db.person ?? '', 'binary_sensor', (v) => put('person', v || null), [...p, 'person']),
      check('A ring brings up the doorbell screen', db.popup !== false, (v) => put('popup', v ? null : false), [...p, 'popup']),
      num('It stays up (s)', db.popup_seconds ?? 60, (v) => put('popup_seconds', v), [...p, 'popup_seconds'], 5, 3600),
      h('button', { class: 'ab small ghost', onclick: () => { delete D.work.doorbell; D.sel = null; changed(); } }, X.ico('trash-2', 16), 'No doorbell'));
    return;
  }
  if (kind === 'spk') {
    const i = Number(ref), sp = D.work.music.rooms?.[i];
    if (!sp) { el.replaceChildren(); return; }
    const p = ['music', 'rooms', i];
    el.replaceChildren(h('h2', {}, sp.name), text('Name', sp.name, (v) => { sp.name = v; changed({ redraw: false }); drawList(); }, [...p, 'name']),
      playerField('Music Assistant player', sp.id, (v) => { sp.id = v; changed({ redraw: false }); drawList(); }, [...p, 'id']));
    return;
  }
  if (kind === 'grp') {
    const i = Number(ref), g = D.work.music.groups?.[i];
    if (!g) { el.replaceChildren(); return; }
    const p = ['music', 'groups', i];
    el.replaceChildren(h('h2', {}, g.name), text('Name', g.name, (v) => { g.name = v; changed({ redraw: false }); drawList(); }, [...p, 'name']),
      glyphField(g.icon ?? null, (v) => { if (v) g.icon = v; else delete g.icon; changed({ redraw: false }); drawList(); drawEdit(); }, [...p, 'icon']),
      h('h3', {}, 'Players (the first leads)'), ...g.players.map((id, j) => h('div', { class: 'inline' }, playerField(`Player ${j + 1}`, id, (v) => { g.players[j] = v; changed({ redraw: false }); drawList(); }, [...p, 'players', j]),
        h('button', { class: 'ab small icon ghost', 'aria-label': 'Remove the player', disabled: g.players.length <= 2, onclick: () => { g.players.splice(j, 1); changed({ redraw: false }); drawEdit(); } }, X.ico('trash-2', 16)))),
      h('button', { class: 'ab small ghost', disabled: g.players.length >= 8, onclick: () => { g.players.push(''); changed({ redraw: false }); drawEdit(); } }, X.ico('plus', 16), 'Add a player'));
    return;
  }
  if (kind === 'lib' || kind === 'np') { el.replaceChildren(h('h2', {}, kind === 'lib' ? LIB_NAMES[ref] : NP_NAMES[ref][0]), h('p', { class: 'doc muted' }, kind === 'lib' ? 'A tile of the Library screen: Music Assistant\'s list of that kind. Order and remove it in the list.' : 'A button of the Now playing screen: it opens that screen.')); return; }
  if (kind === 'row') {
    const { rows } = homeRows(D.work, D.cfg.effective), i = rows.findIndex((r) => r.row === ref), r = rows[i];
    if (!r) { el.replaceChildren(); return; }
    const p = ['home', 'rows', i];
    const put = (k, v) => { r[k] = v || null; setHomeRows(D.work, rows, D.cfg.effective); changed({ redraw: false }); drawList(); };
    el.replaceChildren(h('h2', {}, ROW_NAMES[r.row]), h('p', { class: 'doc muted' }, `A built-in row: it opens the ${ROW_NAMES[r.row]} screen. Its name and glyph are yours.`),
      text('Name on Home', r.label ?? '', (v) => put('label', v), [...p, 'label'], ROW_NAMES[r.row]),
      glyphField(r.icon, (v) => { put('icon', v); drawEdit(); }, [...p, 'icon']));
    return;
  }
  if (kind === 'sr') {
    const w = sceneRow(D.work, D.room)[Number(ref)];
    if (!w) { el.replaceChildren(); return; }
    if (w.kind === 'house') { const i = D.work.house_scenes.findIndex((s) => s.key === w.ref); el.replaceChildren(h('p', { class: 'doc muted' }, 'This button runs a house scene: what it does is edited here (and in House scenes).'), ...sceneEditor(i)); return; }
    if (w.kind === 'light') {
      const list = roomScenes(D.work, D.room), j = list.findIndex((s) => s.id === w.ref);
      const base = Array.isArray(D.work.rooms) && Array.isArray(D.work.rooms[D.room]?.scenes) ? ['rooms', D.room, 'scenes', j] : ['scenes', j];
      el.replaceChildren(h('h2', {}, w.name), h('p', { class: 'doc muted' }, `A lighting scene (${w.ref}): the button turns it on. To make it do something else, replace it with a new button.`),
        text('Label', list[j].name, (v) => { list[j].name = v; changed({ redraw: false }); drawList(); }, [...base, 'name']),
        glyphField(list[j].icon ?? null, (v) => { if (v) list[j].icon = v; else delete list[j].icon; changed({ redraw: false }); drawList(); drawEdit(); }, [...base, 'icon']));
      return;
    }
    el.replaceChildren(h('p', { class: 'result bad' }, `${w.ref} is neither a house scene nor a lighting scene: remove it, or add a scene with that key.`));
    return;
  }
  if (kind === 'hs') { el.replaceChildren(...sceneEditor(Number(ref))); return; }
  if (kind === 'pw') {
    const pm = powerMenu(D.work), i = Number(ref), b = pm.buttons[i];
    if (!b) { el.replaceChildren(); return; }
    // the first change writes power_menu (from today's Night when its scene exists)
    const edit = (f) => { const a = pm.implicit ? powerStart(D.work) : pm.buttons; const x = a[i] ?? (a.push({ ...b }), a[a.length - 1]); f(x); setPowerMenu(D.work, a); changed({ redraw: false }); drawList(); };
    const p = ['power_menu', i], scenes = D.work.house_scenes ?? [];
    const runs = b.scene ? `hs:${b.scene}` : b.steps ? 'steps' : '';
    const sci = scenes.findIndex((x) => x.key === b.scene);
    el.replaceChildren(h('h2', {}, `${b.label} (POWER held)`),
      ...(pm.implicit ? [h('p', { class: 'doc muted' }, 'This is the usual Night: there is no power_menu in the config yet. A change here writes one.')] : []),
      text('Label', b.label, (v) => edit((x) => { x.label = v.trim(); }), [...p, 'label']),
      glyphField(b.icon ?? 'power', (v) => { edit((x) => { if (v) x.icon = v; else delete x.icon; }); drawEdit(); }, [...p, 'icon']),
      select('Runs', [...(runs ? [] : [['', 'The room\'s lights off (no night scene)']]), ...scenes.map((x) => [`hs:${x.key}`, `House scene: ${x.name}`]), ['steps', 'Steps of its own']], runs, (v) => {
        edit((x) => { if (v === 'steps') { x.steps = x.scene ? JSON.parse(JSON.stringify(scenes.find((y) => y.key === x.scene)?.steps ?? [])) : x.steps ?? []; if (!x.steps.length) x.steps.push({ do: 'tv', on: false }); delete x.scene; } else if (v) { x.scene = v.slice(3); delete x.steps; } });
        drawEdit();
      }, [...p, b.scene ? 'scene' : 'steps']),
      ...(b.steps && !pm.implicit ? [stepsEditor(D.work.power_menu[i].steps, [...p, 'steps'], () => {})]
        : sci >= 0 ? [h('p', { class: 'doc muted' }, 'The house scene it runs, edited here (and in House scenes):'), ...sceneEditor(sci)] : []));
    return;
  }
  if (kind === 'key') {
    const k = ref, allow = D.cfg.designer.hwKeys[k], cur = homeKeys(D.work)[k];
    el.replaceChildren(h('h2', {}, `${KEY_NAMES[k]} on Home`),
      h('p', { class: 'doc muted' }, 'Left as usual, the key does what the server always did on Home. A key mapped here does only this on Home; the other screens keep theirs.'),
      ...['short', 'long'].map((press) => (allow.includes(press[0])
        ? h('section', { class: 'group' }, h('h3', {}, press === 'short' ? 'Short press' : 'Long press (held)'), pressEditor(cur[press], (a) => { setHomeKey(D.work, k, press, a); changed({ redraw: false }); drawList(); drawEdit(); }, ['keys', 'home', k, press]))
        : h('p', { class: 'muted' }, `${press === 'short' ? 'Short' : 'Long'} press: kept by Home (${press === 'short' ? 'it moves the focus' : 'the power-off question'}).`))));
  }
}
/** Round 2, item 7: under every event field, whether the event can reach Home Assistant now (MQTT). */
const mqttHelp = (base = '') => {
  const m = D.cfg?.mqtt;
  const now = !m ? '' : !m.on ? `MQTT is off (${m.why}): this event goes nowhere.` : !m.connected ? `MQTT is on but not connected to the broker${m.error ? ` (${m.error})` : ''}: a press is lost until it is.` : 'MQTT is connected: a press reaches Home Assistant.';
  return [base, now].filter(Boolean).join(' ');
};

/** A house scene's editor: name, key, glyph, event, screen after, failure policy, steps, entities used. */
function sceneEditor(i) {
  const { h } = X;
  const sc = D.work.house_scenes?.[i];
  if (!sc) return [];
  const p = ['house_scenes', i];
  const set = (k, v) => { if (v == null || v === '') delete sc[k]; else sc[k] = v; changed({ redraw: false }); drawList(); };
  const d = D.cfg.designer, used = entitiesUsed(sc);
  return [h('h2', {}, sc.name),
    text('Name', sc.name, (v) => set('name', v), [...p, 'name']),
    text('Key (its id)', sc.key, (v) => { const to = v.trim(); if (!to || to === sc.key) return; if ((D.work.house_scenes ?? []).some((s) => s.key === to)) { X.toast(`${to} is taken`, true); drawEdit(); return; } renameSceneKey(D.work, sc.key, to); changed(); }, [...p, 'key']),
    glyphField(sc.icon ?? null, (v) => { set('icon', v); drawEdit(); }, [...p, 'icon']),
    text('Event first (optional)', sc.event ?? '', (v) => set('event', v.trim()), [...p, 'event'], 'film_night', mqttHelp('A Home Assistant device trigger, "NEEO Remote <name> pressed": lower case, digits, _.')),
    select('Then open', [['', 'Stay where it was'], ...Object.entries(d.screens)], sc.screen ?? '', (v) => set('screen', v), [...p, 'screen']),
    select('When a step fails', [['', 'Go on with the rest (default)'], ['stop', 'Stop at the next wait']], sc.on_error === 'stop' ? 'stop' : '', (v) => set('on_error', v || null), [...p, 'on_error']),
    stepsEditor(sc.steps ?? [], [...p, 'steps'], () => { if (sc.steps && !sc.steps.length) delete sc.steps; }, () => (sc.steps ??= [])),
    h('p', { class: 'muted' }, used.length ? `Entities used: ${used.join(', ')}` : 'Entities used: none named directly.')];
}
/** A list of steps (a house scene's, a POWER-held button's): each with its fields, moves and remove; an Add palette.
 *  `emptied` runs after a remove (a scene drops an empty steps list). */
function stepsEditor(steps, p, emptied, attach = () => steps) {
  const { h } = X, d = D.cfg.designer;
  return h('section', { class: 'group' }, h('h3', {}, 'Steps'), h('p', { class: 'doc muted' }, 'In order. Steps between two waits run side by side where they do not touch the same thing (the TV before its app, one speaker\'s steps in turn); the steps after setting a select wait for it.'),
    h('ol', { class: 'steps' }, ...steps.map((st, j) => h('li', { class: 'step', 'data-path': pstr([...p, j]) },
      h('div', { class: 'shead' }, h('b', {}, STEP_NAMES[st.do] ?? st.do),
        h('span', { class: 'moves' },
          h('button', { class: 'ab small icon ghost', 'aria-label': 'Step up', disabled: j === 0, onclick: () => { steps.splice(j - 1, 0, steps.splice(j, 1)[0]); changed({ redraw: false }); drawEdit(); } }, X.ico('arrow-up', 16)),
          h('button', { class: 'ab small icon ghost', 'aria-label': 'Step down', disabled: j === steps.length - 1, onclick: () => { steps.splice(j + 1, 0, steps.splice(j, 1)[0]); changed({ redraw: false }); drawEdit(); } }, X.ico('arrow-down', 16)),
          h('button', { class: 'ab small icon ghost', 'aria-label': 'Remove the step', onclick: () => { steps.splice(j, 1); emptied(); changed({ redraw: false }); drawEdit(); } }, X.ico('trash-2', 16)))),
      ...stepFields(st, [...p, j])))),
    h('label', { class: 'f' }, h('span', {}, 'Add a step'), h('select', { onchange: (ev) => { const v = ev.target.value; ev.target.value = ''; if (!v) return; attach().push(newStep(v)); changed({ redraw: false }); drawEdit(); } },
      h('option', { value: '' }, 'Add…'), ...d.steps.map((s) => h('option', { value: s }, STEP_NAMES[s] ?? s)))));
}
function newStep(k) {
  return { lights: { do: 'lights', set: {} }, 'lights.off': { do: 'lights.off', ids: 'downstairs' }, ha: { do: 'ha', service: 'scene.turn_on', entity: '' }, event: { do: 'event', name: '' }, builtin: { do: 'builtin', name: 'lights.off' },
    tv: { do: 'tv', on: true }, 'atv.app': { do: 'atv.app', id: '' }, 'music.resume': { do: 'music.resume' }, 'music.play': { do: 'music.play', uri: '' }, 'music.group': { do: 'music.group', name: D.work.music?.groups?.[0]?.name ?? '' }, 'music.pause.all': { do: 'music.pause.all' }, ir: { do: 'ir', device: '', command: '' }, delay: { do: 'delay', ms: 1000 }, 'frame.update': { do: 'frame.update' } }[k];
}
function stepFields(st, p) {
  const d = D.cfg.designer, put = (k, v) => { if (v === '' || v == null) delete st[k]; else st[k] = v; changed({ redraw: false }); };
  switch (st.do) {
    case 'delay': return [num('Wait (ms)', st.ms, (v) => put('ms', v), [...p, 'ms'], 0, 60000)];
    case 'event': return [text('Event name', st.name ?? '', (v) => put('name', v.trim()), [...p, 'name'], 'film_night', mqttHelp())];
    case 'builtin': return [select('Built-in', Object.entries(d.builtins), st.name, (v) => put('name', v), [...p, 'name'])];
    case 'ha': return [select('Action', d.haActions.map((a) => [a, a]), st.service, (v) => { put('service', v); if (!/select_option$/.test(v)) put('option', null); drawEdit(); }, [...p, 'service']), entityField('Entity', st.entity, st.service?.split('.')[0], (v) => put('entity', v), [...p, 'entity']),
      ...(/select_option$/.test(st.service ?? '') ? [text('Option to pick', st.option ?? '', (v) => put('option', v.trim()), [...p, 'option'], 'On', 'One of the entity\'s options, as Home Assistant spells it. The steps after this one wait for it.')] : [])];
    case 'frame.update': return [check('Draw the dashboard again first (Refresh now)', !!st.refresh, (v) => put('refresh', v || null), [...p, 'refresh']),
      X.h('p', { class: 'doc muted' }, D.work.tv?.ha_dash_url ? 'ha-dash puts the dashboard or art (input_select.frame_home_screen) on the Frame straight away.' : 'No tv.ha_dash_url in the config: this step is skipped unless HA_DASH_URL is set (the Frame then switches at ha-dash\'s next 2-minute run).')];
    case 'tv': return [select('The TV', [['1', 'On'], ['0', 'Off']], st.on ? '1' : '0', (v) => put('on', v === '1'), [...p, 'on'])];
    case 'atv.app': return [text('App (bundle id or name)', st.id ?? '', (v) => put('id', v.trim()), [...p, 'id'], 'com.netflix.Netflix')];
    case 'music.resume': return [text('Speaker (Music Assistant id; empty = the room\'s)', st.player ?? '', (v) => put('player', v.trim()), [...p, 'player'])];
    case 'music.play': return [itemField('Radio, playlist or album (uri)', st.uri, (v) => { put('uri', v); const it = D.maItems?.find((x) => x.uri === v); if (it) put('name', it.name); }, [...p, 'uri']),
      playerField('On (empty: the room\'s speaker)', st.player ?? '', (v) => put('player', v), [...p, 'player']), check('Shuffled', !!st.shuffle, (v) => put('shuffle', v || null), [...p, 'shuffle'])];
    case 'music.group': return [select('Group', (D.work.music?.groups ?? []).map((g) => [g.name, `${g.name} (${g.players.join(', ')})`]), st.name, (v) => put('name', v), [...p, 'name'])];
    case 'ir': return [text('IR device', st.device ?? '', (v) => put('device', v.trim()), [...p, 'device'], 'amp'), text('Command', st.command ?? '', (v) => put('command', v.trim()), [...p, 'command'], 'power_on')];
    case 'lights.off': return [select('Which', [['downstairs', 'The room\'s all_off lights'], ['list', 'These lights']], st.ids === 'downstairs' ? 'downstairs' : 'list', (v) => { put('ids', v === 'downstairs' ? 'downstairs' : []); drawEdit(); }, [...p, 'ids']),
      ...(Array.isArray(st.ids) ? [entityField('Lights (comma between)', st.ids.join(', '), 'light', (v) => put('ids', String(v ?? '').split(',').map((x) => x.trim()).filter(Boolean)), [...p, 'ids'], true)] : [])];
    case 'lights': {
      const { h } = X, ents = Object.entries(st.set ?? {});
      return [...ents.map(([id, pct], n) => h('div', { class: 'inline' }, entityField(`Light ${n + 1}`, id, 'light', (v) => { const o = {}; for (const [k, x] of Object.entries(st.set)) o[k === id ? v : k] = x; st.set = o; changed({ redraw: false }); drawEdit(); }, [...p, 'set']),
        num('%', pct, (v) => { st.set[id] = v; changed({ redraw: false }); }, [...p, 'set', id], 0, 100),
        h('button', { class: 'ab small icon ghost', 'aria-label': 'Remove the light', onclick: () => { delete st.set[id]; changed({ redraw: false }); drawEdit(); } }, X.ico('trash-2', 16)))),
      h('button', { class: 'ab small ghost', onclick: () => { st.set ??= {}; st.set['light.new_light'] = 50; changed({ redraw: false }); drawEdit(); } }, X.ico('plus', 16), 'Add a light')];
    }
    default: return [];
  }
}
/** One press action: kind, then its own fields. a = null: as usual. */
function pressEditor(a, put, p) {
  const { h } = X, d = D.cfg.designer, kind = pressKind(a);
  const box = h('div', { class: 'press' });
  const kinds = select('Does', PRESS_KINDS, kind, (k) => put(k === 'none' ? null : { builtin: { builtin: 'lights.off' }, screen: { screen: 'home' }, scene: { scene: D.work.house_scenes?.[0]?.key ?? '' }, event: { event: '' }, action: { action: 'scene.turn_on', entity: '' } }[k]), p);
  box.append(kinds);
  const upd = (k, v) => put({ ...a, [k]: v === '' ? null : v });
  if (kind === 'builtin') box.append(select('Built-in', Object.entries(d.builtins), a.builtin, (v) => upd('builtin', v), [...p, 'builtin']));
  if (kind === 'screen') box.append(select('Screen', Object.entries(d.screens), a.screen, (v) => upd('screen', v), [...p, 'screen']));
  if (kind === 'scene') box.append(select('House scene', (D.work.house_scenes ?? []).map((s) => [s.key, s.name]), a.scene, (v) => upd('scene', v), [...p, 'scene']));
  if (kind === 'event') box.append(text('Event name', a.event ?? '', (v) => upd('event', v.trim()), [...p, 'event'], 'menu_held', mqttHelp('Home Assistant shows "NEEO Remote <name> pressed" as a device trigger.')));
  if (kind === 'action') {
    box.append(select('Action', d.haActions.map((x) => [x, x]), a.action, (v) => put({ action: v, entity: '' }), [...p, 'action']),
      entityField('Entity', a.entity ?? '', a.action?.split('.')[0], (v) => upd('entity', v), [...p, 'entity']));
    if (/select_option$/.test(a.action ?? '')) box.append(text('Option to pick', a.data?.option ?? '', (v) => put({ ...a, data: v.trim() ? { ...(a.data ?? {}), option: v.trim() } : null }), [...p, 'data', 'option'], 'On'));
  }
  return box;
}

// ── fields ──────────────────────────────────────────────────────────
function fieldWrap(label, input, path, doc) {
  const { h } = X;
  return h('label', { class: 'f', 'data-path': pstr(path) }, h('span', {}, label), input, doc ? h('span', { class: 'doc' }, doc) : null, h('span', { class: 'err', 'data-err': pstr(path) }));
}
function text(label, value, set, path, placeholder, doc) { return fieldWrap(label, X.h('input', { type: 'text', value: value ?? '', placeholder: placeholder ?? '', onchange: (ev) => set(ev.target.value) }), path, doc); }
function num(label, value, set, path, min, max) { return fieldWrap(label, X.h('input', { type: 'number', value: value ?? '', min, max, onchange: (ev) => set(ev.target.value === '' ? null : Number(ev.target.value)) }), path); }
function select(label, opts, value, set, path) {
  return fieldWrap(label, X.h('select', { onchange: (ev) => set(ev.target.value) }, ...opts.map(([v, t]) => X.h('option', { value: v, selected: String(value ?? '') === String(v) }, t))), path);
}
function check(label, on, set, path) { return fieldWrap(label, X.h('input', { type: 'checkbox', checked: !!on, onchange: (ev) => set(ev.target.checked) }), path); }
/** A Music Assistant player id, with the live players as choices (read only). */
function playerField(label, value, set, path) {
  const { h } = X;
  if (!document.getElementById('dl-players')) {
    const dl = h('datalist', { id: 'dl-players' });
    document.body.append(dl);
    X.api('/admin/api/players').then((r) => dl.replaceChildren(...(r.players ?? []).map((p) => h('option', { value: p.id }, p.name)))).catch(() => {});
  }
  return fieldWrap(label, h('input', { type: 'text', value: value ?? '', list: 'dl-players', spellcheck: 'false', onchange: (ev) => set(ev.target.value.trim()) }), path, 'From Music Assistant\'s players.');
}
/** A Music Assistant item (radio, playlist, favourite) by its uri, with the live ones as choices (read only). */
function itemField(label, value, set, path) {
  const { h } = X;
  if (!document.getElementById('dl-maitems')) {
    const dl = h('datalist', { id: 'dl-maitems' });
    document.body.append(dl);
    Promise.all(['radios', 'playlists', 'favourites'].map((k) => X.api(`/admin/api/music/items?kind=${k}`).then((r) => r.items ?? []).catch(() => [])))
      .then((ls) => { const seen = new Set(); dl.replaceChildren(...ls.flat().filter((i) => !seen.has(i.uri) && seen.add(i.uri)).map((i) => h('option', { value: i.uri }, `${i.name}${i.type ? ` (${i.type})` : ''}`))); D.maItems = ls.flat(); });
  }
  return fieldWrap(label, h('input', { type: 'text', value: value ?? '', list: 'dl-maitems', spellcheck: 'false', placeholder: 'library://radio/12', onchange: (ev) => set(ev.target.value.trim()) }), path, 'Music Assistant\'s radios, playlists and favourites.');
}
/** Each screen's own settings (the "Screen settings" button). */
const SETTINGS = {
  dock: () => {
    const { h } = X, ds = getPath(D.work, dockPath), p = dockPath;
    if (!ds) return [h('h2', {}, 'Docked screen'), h('p', { class: 'doc muted' }, 'Off. With firmware v18 the screen can stay on while the remote sits on its dock.'), h('button', { class: 'ab primary', onclick: () => { setPath(D.work, dockPath, { enabled: true }); changed(); } }, 'Turn it on')];
    const put = (k, v) => { if (v == null || v === '') delete ds[k]; else ds[k] = v; changed({ redraw: false }); };
    return [h('h2', {}, 'Docked screen'), check('Set up (firmware v18): the remote\'s Settings > Dock offers Screen', ds.enabled, (v) => put('enabled', v), [...p, 'enabled']),
      select('Brightness', [['follow_room', 'Follows the room light'], ['fixed', 'Fixed']], ds.brightness ?? 'follow_room', (v) => { put('brightness', v); drawEdit(); }, [...p, 'brightness']),
      ...((ds.brightness ?? 'follow_room') === 'fixed' ? [num('Level (%)', ds.level ?? 40, (v) => put('level', v), [...p, 'level'], 0, 100)]
        : [num('In a dark room (%)', ds.min ?? 15, (v) => put('min', v), [...p, 'min'], 0, 100), num('In a bright room (%)', ds.max ?? 70, (v) => put('max', v), [...p, 'max'], 0, 100)]),
      check('Dark at night', ds.night_off, (v) => { put('night_off', v); drawEdit(); }, [...p, 'night_off']),
      ...(ds.night_off ? [text('Night from (HH:MM)', ds.night_start ?? '23:00', (v) => put('night_start', v.trim()), [...p, 'night_start']), text('Until (HH:MM)', ds.night_end ?? '06:30', (v) => put('night_end', v.trim()), [...p, 'night_end'])] : [])];
  },
  speakers: () => {
    const { h } = X, m = D.work.music;
    if (!m) return [h('p', { class: 'empty' }, 'No music section in this config.')];
    const rooms = Array.isArray(D.work.rooms) ? D.work.rooms : null, put = (k, v) => { if (v == null || v === '') delete m[k]; else m[k] = v; changed({ redraw: false }); };
    return [h('h2', {}, 'Speakers and volume'),
      ...(rooms ? rooms.map((r, i) => playerField(`${r.name}: its speaker`, r.music?.player ?? '', (v) => { r.music = { ...(r.music ?? {}), player: v }; changed({ redraw: false }); }, ['rooms', i, 'music', 'player']))
        : [playerField('The room\'s speaker', m.player ?? '', (v) => put('player', v), ['music', 'player'])]),
      check('Also list every other Music Assistant player', m.rooms_from_ma !== false, (v) => put('rooms_from_ma', v ? null : false), ['music', 'rooms_from_ma']),
      h('label', { class: 'f', 'data-path': 'music.downstairs' }, h('span', {}, '"Pause everything" and the Speakers screen\'s speakers (comma between)'),
        h('input', { type: 'text', value: (m.downstairs ?? []).join(', '), list: 'dl-players', onchange: (ev) => put('downstairs', ev.target.value.split(',').map((x) => x.trim()).filter(Boolean)) }), h('span', { class: 'err', 'data-err': 'music.downstairs' })),
      num('Volume step of VOL+ / VOL-', m.volume_step ?? 3, (v) => put('volume_step', v), ['music', 'volume_step'], 1, 20),
      ...(D.work.tv ? [select('VOL+ / VOL- / MUTE while the TV is on', [['', 'As the house decides (music when there is music)'], ['music', 'The music speaker'], ['tv', 'The TV\'s own remote'], ['none', 'Nothing']], getPath(D.work, ['tv', 'routes', 'volume']) ?? '', (v) => { D.work.tv.routes ??= {}; if (v) D.work.tv.routes.volume = v; else delete D.work.tv.routes.volume; changed({ redraw: false }); }, ['tv', 'routes', 'volume'])] : []),
      ...(D.work.apple_tv ? [playerField('The Apple TV screen\'s volume keys drive (empty: the room\'s speaker)', D.work.apple_tv.volume_player ?? '', (v) => { if (v) D.work.apple_tv.volume_player = v; else delete D.work.apple_tv.volume_player; changed({ redraw: false }); }, ['apple_tv', 'volume_player'])] : [])];
  },
  library: () => {
    const { h } = X, m = D.work.music;
    if (!m) return [h('p', { class: 'empty' }, 'No music section in this config.')];
    const d = D.cfg.designer, types = m.search ?? ['artist', 'album', 'track'];
    return [h('h2', {}, 'Search and Now playing'),
      h('fieldset', { class: 'f', 'data-path': 'music.search' }, h('legend', {}, 'The search\'s All filter asks Music Assistant for'), ...d.searchTypes.map((t) => h('label', { class: 'inline' }, h('input', { type: 'checkbox', checked: types.includes(t), onchange: (ev) => {
        const next = d.searchTypes.filter((x) => (x === t ? ev.target.checked : types.includes(x)));
        if (JSON.stringify(next) === JSON.stringify(['artist', 'album', 'track'])) delete m.search; else m.search = next;
        changed({ redraw: false }); drawEdit();
      } }), ` ${t}${t === 'playlist' ? ' (through Spotify\'s shared client: rate-limited, slow)' : ''}`)), h('span', { class: 'err', 'data-err': 'music.search' })),
      select('The line at the foot of Now playing', [['next', 'The next track'], ['hints', 'The keys'], ['none', 'Nothing']], m.now_playing?.foot ?? 'next', (v) => { m.now_playing ??= {}; if (v === 'next') delete m.now_playing.foot; else m.now_playing.foot = v; if (!Object.keys(m.now_playing).length) delete m.now_playing; changed({ redraw: false }); }, ['music', 'now_playing', 'foot'])];
  },
  cameras: null
};
/** An entity id with a list of the live ones of its domain (Home Assistant, read only). */
function entityField(label, value, domain, set, path, many = false) {
  const { h } = X;
  const id = `dl-${domain ?? 'any'}`;
  if (domain && !document.getElementById(id)) {
    const dl = h('datalist', { id });
    document.body.append(dl);
    if (!D.ents.has(domain)) D.ents.set(domain, X.api(`/admin/api/entities?domain=${encodeURIComponent(domain)}`).then((r) => r.entities ?? []).catch(() => []));
    D.ents.get(domain).then((list) => dl.replaceChildren(...list.map((e) => h('option', { value: e.id }, e.name || e.id))));
  }
  return fieldWrap(label, h('input', { type: 'text', value: Array.isArray(value) ? value.join(', ') : value ?? '', list: many ? null : id, placeholder: domain ? `${domain}.…` : 'domain.object_id', spellcheck: 'false', onchange: (ev) => set(ev.target.value.trim()) }), path,
    domain ? `From Home Assistant's ${domain} entities.` : null);
}
/** A glyph of the firmware's icon font (tools/fw/glyphs.mjs), drawn with the remote's own font when the server has it. */
function glyphEl(name, size = 28) {
  const cv = document.createElement('canvas');
  cv.width = size; cv.height = size; cv.className = 'gly';
  const g = D.cfg.designer.glyphs.find((x) => x.name === name);
  const f = fontReady('ico28');
  if (g && f) paint(cv.getContext('2d'), [{ k: 'glyph', font: 'ico28', cp: g.cp, c: '#f5f1e8', x: (size - 29) / 2, y: (size - 29) / 2, w: 29, h: 29 }], new Map());
  else if (name) { const ctx = cv.getContext('2d'); ctx.strokeStyle = '#8a867d'; ctx.strokeRect(3.5, 3.5, size - 7, size - 7); ctx.fillStyle = '#c9c5bc'; ctx.font = '13px sans-serif'; ctx.textAlign = 'center'; ctx.fillText(name[0].toUpperCase(), size / 2, size / 2 + 5); } // no font: a box with the initial; the full name is the tooltip (round 3, item 11)
  // a glyph of a later build than the remote runs: the remote (and the preview) draw a stand-in until it has that build
  cv.title = name ? (g?.since > 6 ? `${name} (firmware v${g.since}; a stand-in before it)` : name) : 'its own glyph';
  return cv;
}
function glyphField(value, set, path) {
  const { h } = X;
  const grid = h('div', { class: 'glyphs', role: 'listbox', 'aria-label': 'Glyph' });
  const draw = () => grid.replaceChildren(h('button', { class: `gbtn${!value ? ' on' : ''}`, role: 'option', 'aria-selected': String(!value), onclick: () => set(null), title: 'Its own glyph' }, '—'),
    ...D.cfg.designer.glyphs.map((g) => h('button', { class: `gbtn${value === g.name ? ' on' : ''}`, role: 'option', 'aria-selected': String(value === g.name), 'aria-label': g.name, onclick: () => set(g.name) }, glyphEl(g.name))));
  draw();
  D.picker = draw;
  return fieldWrap('Glyph', grid, path, `Glyphs of the remote's own icon font${fontReady('ico28') ? '' : ' (the pictures appear once a firmware image is in data/firmware: until then each shows its initial, and its name when you point at it)'}. Colours follow the theme (a colour per widget is a later phase).`);
}

// ── problems at their field ─────────────────────────────────────────
function showProblems() {
  const box = document.getElementById('dproblems');
  if (!box) return;
  for (const e of document.querySelectorAll('#dedit [data-err]')) e.textContent = '';
  for (const e of document.querySelectorAll('.bad-field')) e.classList.remove('bad-field');
  const loose = [];
  for (const pr of D.problems) {
    // the field itself, else the closest one above it
    let path = pr.path, hit = null;
    while (path && !(hit = document.querySelector(`#dedit [data-err="${CSS.escape(path)}"]`))) path = path.replace(/(\.[A-Za-z0-9_]+|\[\d+\])$/, '') === path ? '' : path.replace(/(\.[A-Za-z0-9_]+|\[\d+\])$/, '');
    if (hit) { hit.textContent = pr.message; hit.closest('.f')?.classList.add('bad-field'); } else loose.push(pr);
  }
  box.hidden = !loose.length;
  box.replaceChildren(...loose.map((pr) => X.h('p', {}, X.h('b', {}, pr.path || 'config'), `: ${pr.message}`)));
  drawSave();
}

// ── save, undo ──────────────────────────────────────────────────────
async function save() {
  const r = await X.api('/admin/api/config', { config: D.work, base: D.hash });
  if (r.status === 409 && r.changed) { saidBox([X.h('p', { class: 'result bad' }, r.error), X.h('button', { class: 'ab', onclick: () => document.querySelector('.head .actions .ab:last-child')?.click() }, 'Reload')]); X.toast('Changed elsewhere: reload first', true); return; }
  if (!r.ok) { D.problems = r.problems ?? [{ path: '', message: r.error }]; showProblems(); X.toast(r.error ?? 'Not saved', true); return; }
  D.saved = JSON.stringify(D.work); D.hash = r.hash ?? D.hash;
  drawSave();
  X.toast(`Saved. The old config is kept as ${r.backup}.`);
  saidBox([...(r.warnings ?? []).map((w) => X.h('p', { class: 'result bad' }, `Saved, but: ${w}`)), X.h('p', {}, r.supervised ? 'Saved. Restart the server to apply it; the remote then reloads by itself.' : 'Saved. Restart the server by hand to apply it.'), r.supervised ? X.h('button', { class: 'ab primary', onclick: X.restart }, 'Restart now') : null]);
}
async function undo() {
  if (dirty() && !confirm('Unsaved changes here are lost. Put back the config before the last save?')) return;
  const r = await X.api('/admin/api/config/undo', { base: D.hash });
  if (!r.ok) { X.toast(r.error ?? 'Nothing undone', true); return; }
  X.toast(`Put back ${r.restored}; the one replaced is kept as ${r.backup}.`);
  await viewDesigner(document.getElementById('main'), X);
}

// ── the preview: the viewer's renderer, the unsaved config, dry run ─
/** The screen the preview shows: the one picked, else the one the designer edits (Docked while it is off: Home). */
function pvScreen() {
  const s = D.pv ?? PREVIEW_OF[D.screen] ?? 'home';
  return s === 'dock' && !getPath(D.work, [...dockPath, 'enabled']) ? 'home' : s;
}
function previewSoon(ms = 600) {
  clearTimeout(D.timer);
  D.timer = setTimeout(async () => {
    const my = ++D.seq;
    document.getElementById('dcanvas')?.classList.add('wait');
    const r = await X.api('/admin/api/designer/preview', { config: D.work, theme: D.theme, screen: pvScreen() }).catch((e) => ({ ok: false, problems: [{ message: e.message }] }));
    if (my !== D.seq) return;
    document.getElementById('dcanvas')?.classList.remove('wait');
    if (!r.ok) { saidBox([X.h('p', { class: 'muted' }, `No preview while the config has problems: ${(r.problems ?? []).map((x) => x.message).join('; ').slice(0, 300)}`)]); return; }
    // the toggle opens on the theme of the moment (the server's sun): mark it once the first preview says which
    if (D.theme == null && (r.theme === 'day' || r.theme === 'night')) { D.theme = r.theme; for (const b of document.getElementById('dz-theme')?.children ?? []) b.setAttribute('aria-pressed', String(b.textContent.toLowerCase() === r.theme)); }
    const gui = loadGui(r.gui);
    const images = new Map();
    await Promise.all(Object.entries(r.pics ?? {}).map(([hsh, url]) => new Promise((res) => { const im = new Image(); im.onload = () => { images.set(`neeo/c/${hsh}`, im); res(); }; im.onerror = res; im.src = url; })));
    D.preview = { gui, areas: contentAreas(r.content), vars: { ...TR2_VARS, ...r.els }, acts: r.acts, images, screen: `z${r.screen ?? 'home'}`, hits: [] };
    loadFonts(gui.fonts, drawPreview);
    drawPreview();
  }, ms);
}
function drawPreview() {
  const P = D.preview, cv = document.getElementById('dcanvas');
  if (!P || !cv) return;
  // POWER held: the question over Home, as the remote shows it (touches go to it)
  const popup = D.screen === 'power' && !D.pv && P.gui.popups.has('zNight') ? 'zNight' : null;
  const f = frame(P.gui, { screen: P.screen, areas: P.areas, vars: P.vars, popup, image: (u) => { const im = P.images.get(u); return im ? { w: im.naturalWidth, h: im.naturalHeight } : null; }, rows: (n) => fontReady(n)?.font.h, now: new Date() });
  P.hits = f.hits;
  paint(cv.getContext('2d'), f.ops, P.images);
}
function saidBox(nodes) { document.getElementById('dsaid')?.replaceChildren(...nodes.filter(Boolean)); }
/** What callbacks would do, in lines. */
function cbLines(cb) {
  const P = D.preview, out = [];
  for (const { fn, args } of callbacks(cb)) {
    if (fn === 'TriggerAction') { const l = P.acts?.[args[0]]; if (l?.length) out.push(...l); else if (l) out.push(`(${args[0]}: the server notes it, no house call)`); else out.push(`${args[0]} (not dry-run in the preview)`); }
    else if (fn === 'ChangeScreen') out.push(`opens ${String(args[0]).replace(/^z/, '').replace(/-\d+$/, '')}${String(args[0]).startsWith('zhome') ? ' (focus moves on Home)' : ''}`);
    else if (fn === 'ShowPopup') out.push(`shows the popup ${args[0]}`);
    else out.push(`${fn}()`);
  }
  return out;
}
function pressAt(x, y) {
  const P = D.preview;
  if (!P) return;
  const hit = hitAt(P.hits, x, y);
  if (!hit?.el) { saidBox([X.h('p', { class: 'muted' }, 'Nothing to press there.')]); return; }
  const a = hit.el.a, lines = [...cbLines(a.onClick), ...cbLines(a.onPress), ...cbLines(a.onRelease)], long = cbLines(a.onLongPress);
  const label = a.text || a.placeholderText || 'this button';
  saidBox([X.h('p', {}, X.h('b', {}, `Pressing ${label.trim() === '.' ? 'this button' : label}`), ' (dry run, nothing sent):'), X.h('ul', {}, ...(lines.length ? lines : ['nothing']).map((l) => X.h('li', {}, l))),
    long.length ? X.h('p', {}, X.h('b', {}, 'Held:'), ` ${long.join('; ')}`) : null]);
}
function sayKey(id) {
  const P = D.preview;
  if (!P) return;
  const k = screenKeys(P.gui.screens.get(P.screen))[id] ?? {};
  const short = [...cbLines(k.onPress), ...cbLines(k.onRelease)], long = [...cbLines(k.onLongPress), ...cbLines(k.onLongPressRepeat)];
  saidBox([X.h('p', {}, X.h('b', {}, `${id} on ${P.screen.slice(1)}`), ' (dry run):'), X.h('p', {}, `Short: ${short.length ? short.join('; ') : 'nothing'}`), X.h('p', {}, `Held: ${long.length ? long.join('; ') : 'nothing'}`)]);
}
