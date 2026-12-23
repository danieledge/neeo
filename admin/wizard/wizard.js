// The setup guide: ten steps from a fresh install to a remote on our screens (docs/SETUP.md). Each step says why it
// matters, asks only for what it needs, and shows a live check (done / not yet, and why) from GET /admin/api/wizard.
// Nothing is written without a yes in a dialog first: the config through POST /admin/api/wizard/save (confirm: true,
// the stale-page hash), the brain's address through /admin/api/brain-ip, the pairing call through /admin/api/pair and
// the mode through /admin/api/switch. Where the guide is (its progress) is kept on the server, in data/brain/wizard.json.
// Text from the server or the config goes in as text, never as markup; the pictures are art.js's fixed SVG.
import { remoteSvg, screenBox, KEYS_BOX, brainSvg, welcomeSvg, servicesSvg, wifiSvg, doneSvg } from './art.js';
import { mount, builtin, preview, message, painterOf } from './screens.js';

let X; // { h, api, ico, toast, restart, go, timer }
const W = { d: null, cfg: null, hash: null, i: 0, timer: null, starter: null, areas: null, pick: {}, area: '', dock: null, seq: 0 };
const STEPS = [
  ['welcome', 'Welcome'], ['connections', 'Connect'], ['room', 'Room'], ['brain', 'Pair'], ['screens', 'Screens'],
  ['firmware', 'Firmware'], ['wifi', 'Wi-Fi'], ['layout', 'Home'], ['dock', 'Dock'], ['done', 'Done']
];
const OPTIONAL = new Set(['firmware', 'wifi', 'dock']);

export async function viewWizard(main, ctx) {
  X = ctx;
  main.replaceChildren(X.h('p', { class: 'muted' }, 'Loading the setup guide…'));
  await load();
  W.i = Math.max(0, STEPS.findIndex(([id]) => id === W.d.progress.at));
  draw(main);
  X.timer(setInterval(() => refresh().catch(() => {}), 3000));
}

async function load() {
  const [d, c] = await Promise.all([X.api('/admin/api/wizard'), X.api('/admin/api/config')]);
  if (!d.ok) throw new Error(d.error ?? 'the setup guide did not load');
  W.d = d; W.cfg = c.ok ? c.config : null; W.hash = c.hash ?? d.hash;
}
async function refresh() {
  const d = await X.api('/admin/api/wizard');
  if (!d.ok) return;
  W.d = d;
  paintStepper();
  paintCheck();
  STEP[cur()].live?.();
}
const cur = () => STEPS[W.i][0];
const chk = (id) => W.d.steps.find((s) => s.id === id);

// ── frame: stepper, the step, the bar of Back / Skip / Next ─────────
let root, stepper, body, art, check, nav;
function draw(main) {
  stepper = X.h('nav', { class: 'wz-steps', 'aria-label': 'Steps' });
  body = X.h('div', { class: 'wz-text' });
  art = X.h('figure', { class: 'wz-art' });
  check = X.h('div', { class: 'wz-check', role: 'status', 'aria-live': 'polite' });
  nav = X.h('div', { class: 'wz-nav' });
  root = X.h('div', { class: 'wz' },
    X.h('header', { class: 'wz-top' },
      X.h('div', {}, X.h('p', { class: 'eyebrow amber' }, 'Setup guide'), X.h('p', { class: 'wz-count', id: 'wzcount' })),
      X.h('button', { class: 'ab ghost small', onclick: leave }, 'Leave the guide')),
    stepper,
    X.h('section', { class: 'wz-card' }, X.h('div', { class: 'wz-grid' }, body, art)),
    nav);
  main.replaceChildren(root);
  show();
}
function show(dir = 0) {
  clearTimeout(W.timer);
  const id = cur(), s = STEP[id];
  paintStepper();
  document.getElementById('wzcount').textContent = `Step ${W.i + 1} of ${STEPS.length} · ${STEPS[W.i][1]}${OPTIONAL.has(id) ? ' (optional)' : ''}`;
  const val = (v) => (typeof v === 'function' ? v() : v);
  body.replaceChildren(X.h('h1', { class: 'wz-title', tabindex: '-1' }, val(s.title)), X.h('p', { class: 'wz-why' }, val(s.why)), ...[s.body()].flat().filter(Boolean), check);
  const pics = [s.art()].flat().filter(Boolean);
  art.replaceChildren(...pics);
  art.hidden = !pics.length;
  root.querySelector('.wz-grid').classList.toggle('solo', !pics.length);
  root.querySelector('.wz-grid').classList.toggle('art-first', !!s.artFirst); // on a phone: the picture above the text
  root.querySelector('.wz-card').classList.remove('in-l', 'in-r');
  void root.offsetWidth;
  root.querySelector('.wz-card').classList.add(dir < 0 ? 'in-l' : 'in-r');
  paintCheck();
  paintNav();
  body.querySelector('.wz-title').focus({ preventScroll: true });
  scrollTo({ top: 0, behavior: 'smooth' });
  X.api('/admin/api/wizard/progress', { at: id }).catch(() => {});
}
function paintStepper() {
  const n = STEPS.length;
  stepper.replaceChildren(
    X.h('div', { class: 'wz-track', 'aria-hidden': 'true' }, X.h('div', { class: 'wz-fill', style: `width:${(W.i / (n - 1)) * 100}%` })),
    X.h('ol', {}, ...STEPS.map(([id, label], i) => {
      const st = chk(id)?.state ?? 'todo';
      const cls = `wz-dot ${i === W.i ? 'now' : ''} ${st}`;
      return X.h('li', {}, X.h('button', { class: cls, 'aria-current': i === W.i ? 'step' : null, 'aria-label': `${i + 1}. ${label}: ${words(st)}`, onclick: () => goTo(i) },
        X.h('span', { class: 'n' }, st === 'done' && i !== W.i ? X.ico('check', 14) : String(i + 1)), X.h('span', { class: 'l' }, label)));
    })));
}
const words = (st) => ({ done: 'done', todo: 'not yet', optional: 'optional', blocked: 'not possible yet', skipped: 'skipped' })[st] ?? st;
function paintCheck() {
  const c = chk(cur());
  if (!c || cur() === 'welcome' || cur() === 'done') { check.replaceChildren(); check.hidden = true; return; }
  check.hidden = false;
  const icon = c.state === 'done' ? 'circle-check' : c.state === 'blocked' ? 'circle-alert' : 'circle-dashed';
  const head = c.state === 'done' ? 'Done' : c.state === 'blocked' ? 'Not possible yet' : c.state === 'skipped' ? 'Skipped' : OPTIONAL.has(c.id) ? 'Optional' : 'Not yet';
  check.className = `wz-check ${c.state}`;
  check.replaceChildren(X.ico(icon, 20), X.h('div', {}, X.h('strong', {}, `${head}. `), X.h('span', {}, c.why)));
}
function paintNav() {
  const id = cur(), last = W.i === STEPS.length - 1;
  nav.replaceChildren(...[
    X.h('button', { class: 'ab ghost', disabled: W.i === 0, onclick: () => goTo(W.i - 1) }, X.ico('chevron-left', 18), 'Back'),
    X.h('span', { class: 'wz-sp' }),
    !last && id !== 'welcome' ? X.h('button', { class: 'ab ghost', onclick: skip }, 'Skip') : null,
    last ? X.h('button', { class: 'ab primary', onclick: finish }, X.ico('check', 18), 'Finish')
      : X.h('button', { class: 'ab primary', onclick: next }, id === 'welcome' ? 'Start' : 'Next', X.ico('chevron-right', 18))].filter(Boolean));
}
function goTo(i) { if (i < 0 || i >= STEPS.length || i === W.i) return; const d = i - W.i; W.i = i; show(d); }
async function next() {
  if (cur() === 'welcome') await X.api('/admin/api/wizard/progress', { mark: { step: 'welcome', as: 'done' } });
  goTo(W.i + 1); refresh().catch(() => {});
}
async function skip() { await X.api('/admin/api/wizard/progress', { mark: { step: cur(), as: 'skipped' } }); goTo(W.i + 1); refresh().catch(() => {}); }
async function finish() {
  await X.api('/admin/api/wizard/progress', { finished: true });
  X.toast('The setup guide is done. It stays in the menu as "Setup guide".');
  X.go('status');
}
async function leave() {
  await X.api('/admin/api/wizard/progress', { dismissed: true });
  X.toast('Left the guide. Open it again from the menu: "Setup guide".');
  X.go('status');
}

// ── small parts ─────────────────────────────────────────────────────
/** Ask before a write; resolves true only on the yes button. */
function confirmBox({ title, lines = [], yes, danger = false }) {
  return new Promise((done) => {
    const dlg = X.h('dialog', { class: 'card wz-dlg' },
      X.h('p', { class: 'eyebrow' }, 'Please confirm'), X.h('h2', {}, title),
      lines.length ? X.h('ul', { class: 'wz-list' }, ...lines.map((l) => X.h('li', {}, l))) : null,
      X.h('div', { class: 'row' },
        X.h('button', { class: 'ab ghost', value: 'no', onclick: () => dlg.close('no') }, 'Not now'),
        X.h('button', { class: danger ? 'ab danger' : 'ab primary', onclick: () => dlg.close('yes') }, yes)));
    dlg.addEventListener('close', () => { done(dlg.returnValue === 'yes'); dlg.remove(); });
    document.body.append(dlg);
    dlg.showModal();
  });
}
/** Save one of the guide's own steps (room, layout, dock) after a yes. */
async function saveStep(step, patch, title, lines) {
  if (!(await confirmBox({ title, lines, yes: 'Save' }))) return false;
  const r = await X.api('/admin/api/wizard/save', { step, patch, base: W.hash, confirm: true });
  if (r.status === 409 && r.changed) { X.toast('The config was changed elsewhere. The guide reloaded it: check and save again.', true); await load(); show(); return false; }
  if (!r.ok) { X.toast(r.problems?.length ? `Not saved: ${r.problems.map((p) => `${p.path ? `${p.path}: ` : ''}${p.message}`).join('; ').slice(0, 240)}` : r.error ?? 'Not saved', true); return false; }
  W.hash = r.hash;
  await load();
  X.toast(r.supervised ? 'Saved. Restart the server to apply it (button below).' : 'Saved. Restart the server to apply it.');
  show();
  return true;
}
const code = (...lines) => X.h('pre', { class: 'wz-code' }, lines.join('\n'));
const tip = (...kids) => X.h('div', { class: 'wz-tip' }, X.ico('info', 18), X.h('div', {}, ...kids));
const field = (label, input, doc) => X.h('label', { class: 'f' }, X.h('span', {}, label), input, doc ? X.h('span', { class: 'doc' }, doc) : null);
const applyRow = () => (W.d.pendingApply ? X.h('div', { class: 'wz-apply' }, X.h('span', {}, 'Saved, not applied yet. The server reads its config when it starts.'),
  W.d.supervised ? X.h('button', { class: 'ab primary', onclick: X.restart }, X.ico('rotate-ccw', 18), 'Restart now') : X.h('span', { class: 'muted' }, 'Restart it by hand.')) : null);

/** The remote picture with a screen in it: a built-in screen id, or a config to preview ({ config, screen }). crop: the
 *  top of the remote only (true), or its keys only ('keys'). A picture with a screen opens larger when pressed. */
function remotePic({ screen = null, preview = null, hi = [], dock = false, badge = null, caption = null, small = false, crop = false, size = '' } = {}) {
  const box = screenBox({ dock, badge, crop });
  if (crop === 'keys') { // the keys only, no screen
    const k = X.h('div', { class: 'wz-remote keys', style: `aspect-ratio:${KEYS_BOX.w / KEYS_BOX.h}` });
    k.innerHTML = remoteSvg({ hi, badge, crop }); // fixed markup from art.js
    return X.h('div', { class: 'wz-pic' }, k, caption ? X.h('figcaption', {}, caption) : null);
  }
  const pic = X.h('div', { class: `wz-remote${small ? ' small' : ''}${crop ? ' crop' : ''}${size ? ` ${size}` : ''}`, style: `aspect-ratio:${box.ratio}` });
  pic.innerHTML = remoteSvg({ hi, dock, badge, crop }); // fixed markup from art.js
  const cv = X.h('canvas', { width: 480, height: 800, class: 'wz-screen', 'aria-hidden': 'true' });
  const zoom = X.h('button', { class: 'wz-zoom', style: `left:${box.left * 100}%;top:${box.top * 100}%;width:${box.width * 100}%;height:${box.height * 100}%`, 'aria-label': `Show this screen larger${caption ? `: ${caption}` : ''}`, onclick: () => enlarge(cv, caption?.replace(/ Press it to see it larger\.$/, '')) },
    cv, X.h('span', { class: 'wz-zoom-i', 'aria-hidden': 'true' }, X.ico('eye', 16)));
  pic.append(zoom);
  if (screen) mount(cv, builtin(screen));
  else if (preview) previewInto(cv, preview);
  else mount(cv, message(''));
  return X.h('div', { class: 'wz-pic' }, pic, caption ? X.h('figcaption', {}, caption) : null);
}
/** The screen of a picture, as large as the window allows (at most the remote's own 480 x 800). */
function enlarge(cv, caption) {
  const c = painterOf(cv);
  if (!c) return;
  const big = X.h('canvas', { width: 480, height: 800, class: 'wz-big', 'aria-label': caption ?? 'The remote\'s screen' });
  const dlg = X.h('dialog', { class: 'wz-lightbox', onclick: (ev) => { if (ev.target === dlg) dlg.close(); } },
    X.h('div', { class: 'wz-lb-frame' }, big),
    X.h('div', { class: 'wz-lb-bar' }, caption ? X.h('p', {}, caption) : X.h('span'), X.h('button', { class: 'ab', onclick: () => dlg.close() }, X.ico('x', 18), 'Close')));
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  mount(big, c.paint, { h: c.h, y0: c.y0 });
}
/** A band of a built-in screen, large enough to read: y0 and h in the remote's pixels. */
function screenPart(id, y0, h, caption) {
  const cv = X.h('canvas', { width: 480, height: h, class: 'wz-band', 'aria-hidden': 'true' });
  const f = X.h('div', { class: 'wz-bandf' }, cv);
  mount(cv, builtin(id), { h, y0 });
  return X.h('div', { class: 'wz-pic' }, f, caption ? X.h('figcaption', {}, caption) : null);
}
async function previewInto(cv, { config, screen = 'home' }) {
  if (!config) { mount(cv, message('No preview:\nthe config does not load')); return; }
  if (!painterOf(cv)) mount(cv, message('Drawing…'));
  const my = ++W.seq;
  const r = await X.api('/admin/api/designer/preview', { config, theme: 'night', screen }).catch(() => ({ ok: false }));
  if (my !== W.seq && cv.dataset.live === '1') return;
  if (!r.ok) { mount(cv, message('No preview yet:\nthe config has a problem')); return; }
  mount(cv, await preview(r));
}
function previewSoon(cv, p, ms = 450) { clearTimeout(W.timer); cv.dataset.live = '1'; W.timer = setTimeout(() => previewInto(cv, p), ms); }
const roomName = () => W.cfg?.rooms?.[0]?.name ?? W.cfg?.room?.name ?? '';

// ── the steps ───────────────────────────────────────────────────────
const STEP = {
  welcome: {
    title: 'Let\'s set up your remote',
    why: 'This guide takes your NEEO remote from a fresh install to showing your home: lights, TV, music and more. It takes about 15 minutes. You can stop at any point; it remembers where you were.',
    body: () => [
      X.h('div', { class: 'wz-need' },
        X.h('div', {}, X.h('h3', {}, 'You need'), X.h('ul', { class: 'wz-list check' },
          X.h('li', {}, X.h('strong', {}, 'Your NEEO remote'), ', charged, on its dock.'),
          X.h('li', {}, X.h('strong', {}, 'Its NEEO brain'), ', plugged in and on the same network. Only for pairing.'),
          X.h('li', {}, X.h('strong', {}, 'Home Assistant'), ', with its address and a long-lived token.'))),
        X.h('div', {}, X.h('h3', {}, 'Nice to have'), X.h('ul', { class: 'wz-list plain' },
          X.h('li', {}, 'Music Assistant, for music on your speakers.'),
          X.h('li', {}, 'An Apple TV, for the TV screen.'),
          X.h('li', {}, 'UniFi Protect, for a live camera picture.'),
          X.h('li', {}, 'An MQTT broker, to see the remote in Home Assistant.')))),
      tip('Nothing changes without your say-so. Every step that saves something asks first.')
    ],
    artFirst: true,
    art: () => X.h('div', { class: 'wz-svg wide' }, svg(welcomeSvg()))
  },

  connections: {
    title: 'Connect your home',
    why: 'The remote shows what Home Assistant knows. This server reads it with a token. The token stays in the server\'s environment, never in the config file.',
    body: () => {
      const sv = chk('connections').services;
      const row = (k, icon, name, what, how) => {
        const s = sv[k];
        const said = X.h('p', { class: 'wz-said', 'aria-live': 'polite' });
        const pill = X.h('span', { class: `pill ${s.state === 'good' ? 'good' : s.state === 'bad' ? 'bad' : s.state === 'part' ? 'on' : 'plain'}` }, s.state === 'good' ? 'Connected' : s.state === 'bad' ? 'Not connected' : s.state === 'part' ? 'Partly' : 'Not set');
        const test = X.h('button', { class: 'ab small', onclick: async () => {
          test.disabled = true; said.className = 'wz-said'; said.textContent = 'Testing…';
          const r = await X.api('/admin/api/wizard/test', { what: k });
          test.disabled = false; said.className = `wz-said ${r.ok ? 'good' : 'bad'}`; said.textContent = r.said ?? r.error ?? '';
        } }, 'Test');
        const det = how ? X.h('details', { class: 'wz-how', open: k === 'ha' && s.state !== 'good' }, X.h('summary', {}, k === 'ha' ? 'How to connect it' : 'How to set it up'), ...how) : null;
        return X.h('div', { class: `wz-svc ${k === 'ha' ? 'main' : ''}`, 'data-svc': k },
          X.h('div', { class: 'wz-svc-h' }, X.h('span', { class: 'wz-svc-i' }, X.ico(icon, 20)), X.h('div', {}, X.h('strong', {}, name), X.h('span', { class: 'muted' }, what)), pill, test),
          said, det);
      };
      return [
        row('ha', 'house', 'Home Assistant', 'Needed. Lights, TV, heating, cameras.', [
          X.h('ol', { class: 'wz-list num' },
            X.h('li', {}, 'In Home Assistant, open your profile, then Security. Create a long-lived access token.'),
            X.h('li', {}, 'Put the address and the token in the server\'s environment (with Docker: deploy/neeo.env):')),
          code('HA_URL=http://homeassistant.local:8123', 'HA_TOKEN=<your long-lived token>'),
          X.h('p', { class: 'muted small' }, 'Then restart the server and press Test.')]),
        row('ma', 'music', 'Music Assistant', 'Optional. Your music and speakers.', [code('MA_URL=http://music-assistant.local:8095', 'MA_TOKEN=<its token>'), X.h('p', { class: 'muted small' }, 'Step 8 adds the music row once it is connected.')]),
        row('atv', 'tv', 'Apple TV', 'Optional. The TV screen and its keys.', [X.h('p', { class: 'small' }, 'Step 8 adds it from Home Assistant. For quicker keys, run the bridge and set:'), code('ATV_BRIDGE_URL=http://<bridge>:8765')]),
        row('protect', 'camera', 'UniFi Protect', 'Optional. A live camera picture (firmware v15).', [code('UNIFI_PROTECT_URL=https://<console>', 'UNIFI_PROTECT_USERNAME=<a local user>', 'UNIFI_PROTECT_PASSWORD=<its password>', 'UNIFI_PROTECT_FINGERPRINT=<the console\'s SHA-256>')]),
        row('mqtt', 'radio-tower', 'MQTT broker', 'Optional. The remote as a device in Home Assistant.', [X.h('p', { class: 'small' }, 'Set the broker in the environment (README, "Home Assistant device"). Without it everything else works.')])
      ];
    },
    art: () => X.h('div', { class: 'wz-svg wide', id: 'wzsvc' }, svg(servicesSvg(Object.fromEntries(Object.entries(chk('connections').services).map(([k, v]) => [k, v.state]))))),
    live: () => {
      const el = document.getElementById('wzsvc');
      if (el) el.replaceChildren(svg(servicesSvg(Object.fromEntries(Object.entries(chk('connections').services).map(([k, v]) => [k, v.state])))));
      for (const [k, s] of Object.entries(chk('connections').services)) {
        const p = root.querySelector(`[data-svc="${k}"] .pill`);
        if (p) { p.className = `pill ${s.state === 'good' ? 'good' : s.state === 'bad' ? 'bad' : s.state === 'part' ? 'on' : 'plain'}`; p.textContent = s.state === 'good' ? 'Connected' : s.state === 'bad' ? 'Not connected' : s.state === 'part' ? 'Partly' : 'Not set'; }
      }
    }
  },

  room: {
    title: 'Name your room',
    why: 'The remote lives in one room. Its name shows on the screens and in messages, such as "Lounge lights off". Pick its Home Assistant area and its lights come along.',
    body: () => {
      const name = X.h('input', { type: 'text', value: roomName(), maxlength: '30', autocomplete: 'off', placeholder: 'Living Room', id: 'wzroom' });
      const sel = X.h('select', { id: 'wzarea', disabled: true }, X.h('option', { value: '' }, 'Loading areas…'));
      const found = X.h('p', { class: 'muted small', 'aria-live': 'polite' });
      const cv = () => root.querySelector('.wz-art canvas');
      const draft = () => { const c = structuredClone(W.cfg ?? {}); const n = name.value.trim() || 'Room'; if (Array.isArray(c.rooms)) c.rooms[0] = { ...c.rooms[0], name: n }; else c.room = { ...(c.room ?? {}), name: n }; return c; };
      name.addEventListener('input', () => { const c = cv(); if (c) previewSoon(c, { config: draft() }); });
      const lightsOf = () => W.areas?.find((a) => a.id === sel.value)?.lights ?? [];
      sel.addEventListener('change', () => { W.area = sel.value; const l = lightsOf(); found.textContent = sel.value ? (l.length ? `${l.length} light${l.length > 1 ? 's' : ''} in this area: ${l.slice(0, 4).map((x) => x.name).join(', ')}${l.length > 4 ? ', …' : ''}.` : 'No lights in this area.') : ''; });
      X.api('/admin/api/wizard/areas').then((r) => {
        W.areas = r.areas ?? [];
        sel.replaceChildren(X.h('option', { value: '' }, W.areas.length ? 'No area (skip)' : r.source === 'none' ? 'Home Assistant is not connected' : 'No areas in Home Assistant'), ...W.areas.map((a) => X.h('option', { value: a.id, selected: a.id === W.area }, a.name)));
        sel.disabled = !W.areas.length;
        if (W.area) sel.dispatchEvent(new Event('change'));
      }).catch(() => { sel.replaceChildren(X.h('option', { value: '' }, 'Could not read the areas')); });
      const save = X.h('button', { class: 'ab primary', onclick: async () => {
        const n = name.value.trim();
        if (!n) { X.toast('Give the room a name first', true); name.focus(); return; }
        const l = lightsOf(), keepLights = (W.cfg?.rooms?.[0]?.lights ?? W.cfg?.lights ?? []).length;
        const patch = { name: n, ...(sel.value && l.length && !keepLights ? { lights: l } : {}) };
        await saveStep('room', patch, `Save the room as "${n}"?`, [`The room is called ${n}.`, patch.lights ? `Its lights: ${l.map((x) => x.name).join(', ')}.` : keepLights ? 'Its lights stay as they are.' : 'No lights yet (you can add them in step 8).', 'The old config is kept as a backup.']);
      } }, X.ico('save', 18), 'Save the room');
      return [X.h('div', { class: 'wz-form' }, field('Room name', name, 'As a title: "Living Room", "Lounge", "Den".'), field('Home Assistant area (optional)', sel, 'Its lights become the room\'s lights.'), found), X.h('div', { class: 'wz-actions' }, save), applyRow()];
    },
    art: () => remotePic({ preview: { config: W.cfg }, crop: true, size: 'big', caption: 'Home, as the remote will draw it. Press it to see it larger.' })
  },

  brain: {
    title: 'Pair the remote with this server',
    why: 'The remote learns a server\'s address only when it pairs with its NEEO brain. You tell the brain about this server, then pair the remote again. After that the brain is only needed to pair again.',
    body: () => {
      const c = chk('brain');
      const bip = X.h('input', { type: 'text', value: c.brainIp || c.savedBrainIp || '', placeholder: '192.168.1.30', inputmode: 'decimal', spellcheck: 'false', autocomplete: 'off' });
      const sip = X.h('input', { type: 'text', value: c.publicHost ?? '', placeholder: '192.168.1.20', inputmode: 'decimal', spellcheck: 'false', autocomplete: 'off' });
      const said = X.h('p', { class: 'wz-said', 'aria-live': 'polite' });
      const saveIp = X.h('button', { class: 'ab', onclick: async () => {
        const ip = bip.value.trim();
        if (!(await confirmBox({ title: `Save ${ip || '(empty)'} as the brain's address?`, lines: ['It goes into the config as brain.ip.', 'The server reads it when it starts: restart it afterwards.'], yes: 'Save' }))) return;
        const r = await X.api('/admin/api/brain-ip', { ip, base: W.hash });
        said.className = `wz-said ${r.ok ? 'good' : 'bad'}`;
        said.textContent = r.ok ? `Saved. ${r.warning ?? 'Restart the server to use it.'}` : r.error ?? 'Not saved';
        if (r.ok) { await load(); refresh(); }
      } }, X.ico('save', 18), 'Save as the brain\'s address');
      const send = X.h('button', { class: 'ab primary', onclick: async () => {
        if (!(await confirmBox({ title: 'Send this server\'s address to the brain?', lines: [`The brain at ${bip.value.trim() || '?'} is told to give ${sip.value.trim() || '?'} to the remote when it pairs.`, 'This is the only call this page makes to the brain.', 'The brain forgets it when it restarts: send it again then.'], yes: 'Send it' }))) return;
        send.disabled = true; said.className = 'wz-said'; said.textContent = 'Asking the brain…';
        const r = await X.api('/admin/api/pair', { brainIp: bip.value.trim(), serverIp: sip.value.trim() });
        send.disabled = false;
        said.className = `wz-said ${r.ok ? 'good' : 'bad'}`;
        said.textContent = r.ok ? 'The brain took it. Now pair the remote (below).' : r.error ?? `The brain did not take it (${r.status || 'no answer'}). Just after it starts it needs about 45 seconds: wait and try again.`;
      } }, X.ico('radio-tower', 18), 'Send to the brain');
      const tl = (n, title, text, pic) => X.h('li', { class: 'wz-tl' }, X.h('span', { class: 'wz-tl-n' }, String(n)),
        X.h('div', { class: `wz-tl-b${pic ? ' pic' : ''}` }, X.h('div', { class: 'wz-tl-t' }, X.h('h3', {}, title), ...[text].flat()), pic ? X.h('div', { class: 'wz-tl-pic' }, pic) : null));
      return [
        X.h('ol', { class: 'wz-timeline' },
          tl(1, 'Where is the brain?', [X.h('p', {}, 'Its address on your network. Your router\'s list of devices shows it.'),
            X.h('div', { class: 'wz-inline' }, field('The brain\'s address', bip), field('This server\'s address', sip, 'The one the remote can reach.')),
            X.h('div', { class: 'wz-actions' }, send, saveIp), said, applyRow()]),
          tl(2, 'Make the remote ask again', [X.h('p', {}, 'Unplug the brain for a moment, or stop any other server. Press a tile on the remote until it shows "Something went wrong". Plug the brain back in, wait a minute, then send the address again (above). Choose ', X.h('strong', {}, 'CHANGE BRAIN'), '.'),
            X.h('div', { class: 'wz-pair' }, screenPart('s_ohno', 50, 270, 'The remote says "Oh no! Something went wrong!"'), screenPart('s_ohno', 440, 270, 'Choose CHANGE BRAIN.'))]),
          tl(3, 'Press the brain\'s top, then PAIR', [X.h('p', {}, 'Press the top of the brain for about a second. Its light blinks. Then tap ', X.h('strong', {}, 'PAIR'), ' on the remote, close to the brain.'),
            X.h('div', { class: 'wz-pair' }, X.h('figure', { class: 'wz-pic' }, X.h('div', { class: 'wz-svg brain' }, svg(brainSvg())), X.h('figcaption', {}, '1. Press the top for a second.')),
              screenPart('s_pair', 440, 270, '2. Tap PAIR on the remote while it blinks.'))]),
          tl(4, 'Wait for the remote', [X.h('div', { class: 'wz-seen', id: 'wzseen' })]))
      ];
    },
    art: () => null,
    live: () => {
      const c = chk('brain'), el = document.getElementById('wzseen');
      if (!el) return;
      el.className = `wz-seen ${c.remoteSeen ? 'good' : ''}`;
      el.replaceChildren(X.h('span', { class: 'wz-pulse', 'aria-hidden': 'true' }), X.h('span', {}, c.remoteSeen ? `The remote talks to this server${c.seenFrom ? ` (from ${c.seenFrom})` : ''}.` : 'Waiting for the remote… This updates by itself.'));
    }
  },

  screens: {
    title: 'Show our screens',
    why: 'Right now the remote shows the brain\'s own screens, passed through this server. Switch to ours: your room, lights and music, drawn by this server. The first time, the server keeps a copy of the brain\'s files, so it can later run without the brain.',
    body: () => {
      const c = chk('screens');
      const card = (m, title, text, icon) => X.h('div', { class: `wz-mode ${c.mode === m ? 'on' : ''}` }, X.h('span', { class: 'wz-svc-i' }, X.ico(icon, 20)), X.h('div', {}, X.h('strong', {}, title), X.h('span', { class: 'muted' }, text)), c.mode === m ? X.h('span', { class: 'pill good' }, 'Now') : null);
      const sw = (m, label, lines, text = label) => X.h('button', { class: m === 'ours' ? 'ab primary' : 'ab', disabled: c.mode === m || (m === 'standalone' && !c.captured), onclick: async () => {
        if (!(await confirmBox({ title: `Switch to ${label.toLowerCase()}?`, lines, yes: 'Switch' }))) return;
        const r = await X.api('/admin/api/switch', { mode: m });
        X.toast(r.ok ? `${label}: the remote changes at its next poll.` : r.error, !r.ok);
        refresh().then(() => show());
      } }, text);
      return [
        X.h('div', { class: 'wz-modes' },
          card('relay', 'The brain\'s screens', 'As NEEO made them. Passed through.', 'radio-tower'),
          card('ours', 'Our screens', 'Your home, drawn here. Still through the brain.', 'layout-grid'),
          card('standalone', 'Standalone', 'Our screens with no brain at all.', 'server')),
        X.h('div', { class: 'wz-actions' },
          sw('ours', 'Our screens', ['The remote reloads and shows this server\'s screens.', 'The brain\'s files are kept the first time.', 'You can switch back on the Status page.'], c.mode === 'ours' ? 'Our screens are on' : 'Switch to our screens'),
          sw('standalone', 'Standalone', ['The server answers the remote alone.', 'The brain can be unplugged. Pairing again needs it.', 'Unless you have set it on the Status page, the brain radio is off in standalone (on with the brain).'], 'Go standalone')),
        X.h('p', { class: 'muted small' }, 'On firmware v2 or later our screens use the newer layout (fonts, icons, the volume bar) by themselves; a data/brain/ui-options file of your own changes that (README, "Option words").'),
        !c.captured ? X.h('p', { class: 'muted small' }, 'Standalone opens once the brain\'s files are kept: run on our screens for one poll first.') : null
      ];
    },
    art: () => remotePic({ preview: { config: W.cfg }, crop: true, size: 'big', caption: 'Our Home screen. Press it to see it larger.' })
  },

  firmware: {
    title: 'Firmware (optional)',
    why: 'The remote works with its own firmware. Patched builds add sharper fonts and icons, speed, and new features such as the docked screen. Nothing installs until you say so: by hand, or with Install on the Status page.',
    body: () => {
      const c = chk('firmware');
      const B = [['v2', 'New fonts, icons and app logos. The newer screens come on by themselves (until you set your own option words).'], ['v10', 'Installs the next builds on the dock, once you say Install.'], ['v15', 'A live camera picture.'], ['v17', 'Move the remote to another Wi-Fi network.'], ['v18', 'The docked screen: a clock, weather or what\'s playing.']];
      const have = new Set(c.builds);
      return [
        X.h('div', { class: 'wz-fw-now' }, X.h('span', { class: 'muted' }, 'The remote runs'), X.h('span', { class: 'big amber' }, c.running ?? 'stock'), c.pending ? X.h('span', { class: 'pill on' }, `${c.pending} waiting`) : null),
        X.h('div', { class: 'wz-builds' }, ...B.map(([v, what]) => {
          const n = parseInt(v.slice(1), 10), got = c.fw >= n;
          return X.h('div', { class: `wz-build ${got ? 'got' : ''}` }, X.h('span', { class: 'v' }, v), X.h('span', {}, what), X.h('span', { class: `pill ${got ? 'good' : 'plain'}` }, got ? 'You have it' : have.has(v) ? 'On this machine' : 'Not here'));
        })),
        X.h('h3', {}, 'How to offer a build'),
        X.h('p', {}, 'Name it in one small file on the server. The remote fetches it the next time it checks.'),
        code(`echo ${c.builds.at(-1) ?? 'v18'} > data/brain/fw-patch`),
        c.confirm ? X.h('div', { class: 'wz-tip wz-wait' }, X.ico('clock', 18), X.h('div', {}, X.h('strong', {}, `${c.confirm} is waiting for you.`), ' Nothing installs until you press ', X.h('strong', {}, `Install ${c.confirm}`), ' on the ', X.h('a', { href: '#status', onclick: (ev) => { ev.preventDefault(); X.go('status'); } }, 'Status page'), '. Then leave the remote on its dock.')) : null,
        tip(c.fw >= 10 ? (c.auto ? 'From v10 a build installs on the dock while the remote sleeps there. A new install asks first: each new build waits for Install vN on the Status page. Switch "Install firmware by itself" off there to start each one by hand.' : 'Installing by itself is off: start each build by hand (right).') : 'From the stock firmware, the first build goes in by hand (right). From v10 on, a new build waits for Install vN on the Status page, then installs on the dock.'),
        X.h('p', { class: 'muted small' }, 'Build them first: tools/fw/README.md. The bootloader and recovery are never touched, and "stock" in fw-patch goes back.')
      ];
    },
    art: () => X.h('div', { class: 'wz-fwpics' },
      X.h('p', { class: 'eyebrow' }, 'On the dock, v10 and later'),
      screenPart('s_fwprep', 200, 240, '1. It downloads the build while it sleeps on the dock…'),
      screenPart('s_fwapply', 200, 240, '2. …applies it, and restarts by itself in about a minute.'),
      X.h('p', { class: 'eyebrow' }, 'By hand, from stock'),
      X.h('div', { class: 'wz-keyrow' },
        remotePic({ hi: ['power'], crop: 'keys', caption: '1. Hold POWER for 15 s' }),
        remotePic({ hi: ['power', 'mute'], crop: 'keys', caption: '2. POWER and MUTE together' }),
        remotePic({ hi: ['ok'], crop: 'keys', caption: '3. OK. Never MENU: it resets the remote and it must pair again' })))
  },

  wifi: {
    title: 'Remote Wi-Fi (optional)',
    why: 'Firmware v17 can move the remote to another Wi-Fi network, such as an IoT network, without the brain. It tries the new network and goes back by itself if it cannot reach this server there.',
    body: () => {
      const c = chk('wifi');
      return [
        c.state === 'blocked' ? X.h('div', { class: 'wz-empty' }, X.ico('wifi-off', 28), X.h('p', {}, X.h('strong', {}, 'Not on this firmware.'), ` ${c.why} Skip this step; it is not needed.`)) : null,
        X.h('p', {}, 'Add the networks to the config, with the password in the environment:'),
        code('remote:', '  wifi:', '    - name: IoT', '      ssid_env: WIFI_IOT_SSID', '      password_env: WIFI_IOT_PASSWORD', '      address: 192.168.20.31'),
        X.h('p', {}, 'Then move it from Status, Remote Wi-Fi. It asks before it moves anything.'),
        X.h('div', { class: 'wz-actions' }, X.h('button', { class: 'ab', onclick: () => X.go('status') }, X.ico('external-link', 18), 'Open Status'))
      ];
    },
    artFirst: true,
    art: () => X.h('div', { class: 'wz-svg wide' }, svg(wifiSvg(chk('wifi').state === 'blocked')))
  },

  layout: {
    title: 'Your Home screen',
    why: 'Home is the remote\'s start screen, with a row for each part of your home. Here is a starter built from what is connected. Pick the rows you want. You can change everything later in the Designer.',
    body: () => {
      const list = X.h('div', { class: 'wz-rows' }, X.h('p', { class: 'muted' }, 'Looking at what Home Assistant has…'));
      const cv = () => root.querySelector('.wz-art canvas');
      const draft = () => {
        const c = structuredClone(W.cfg ?? {});
        for (const r of W.starter?.rows ?? []) if (r.state === 'new' && W.pick[r.row]) Object.assign(c, patchOf(r));
        return c;
      };
      const patchOf = (r) => (r.row === 'music' && W.pick.player ? { music: { player: W.pick.player } } : r.patch);
      const ICON = { tv: 'tv', music: 'music', lights: 'lightbulb', cameras: 'video', heating: 'thermometer' };
      const fits = X.h('div', { 'aria-live': 'polite' });
      const paint = () => {
        // Home fits five rows; the library comes with Music Assistant; rooms, then heating, are left out first
        const on = (W.starter?.rows ?? []).filter((r) => r.state === 'have' || (r.state === 'new' && W.pick[r.row])).map((r) => r.row);
        const n = on.length + (on.includes('music') && (W.d.steps.find((x) => x.id === 'connections').services.ma.used || W.pick.music) ? 1 : 0);
        fits.replaceChildren(n > 5 && on.includes('heating') ? tip('Home fits five rows. With these, Heating is left out of Home; its screen is still there. Pick which five in the Designer.') : '');
        const fresh = (W.starter?.rows ?? []).some((r) => r.state === 'new');
        use.disabled = !fresh;
        use.lastChild.textContent = fresh ? 'Use this Home' : 'Nothing new to add';
        list.replaceChildren(...(W.starter?.rows ?? []).map((r) => {
          const box = X.h('input', { type: 'checkbox', role: 'switch', checked: r.state === 'have' || !!W.pick[r.row], disabled: r.state !== 'new', 'aria-label': r.label, onchange: (ev) => { W.pick[r.row] = ev.target.checked; paint(); const c = cv(); if (c) previewSoon(c, { config: draft() }); } });
          const player = r.row === 'music' && r.choices?.length > 1 ? X.h('select', { 'aria-label': 'Speaker', onchange: (ev) => { W.pick.player = ev.target.value; const c = cv(); if (c) previewSoon(c, { config: draft() }); } }, ...r.choices.map((p) => X.h('option', { value: p.id, selected: p.id === (W.pick.player ?? r.patch.music.player) }, p.name))) : null;
          return X.h('label', { class: `wz-row ${r.state}` }, X.h('span', { class: 'wz-svc-i' }, X.ico(ICON[r.row], 20)), X.h('span', { class: 'wz-row-t' }, X.h('strong', {}, r.label), X.h('span', { class: 'muted' }, r.state === 'have' ? `Set. ${r.why}` : r.why), player), X.h('span', { class: 'switch' }, box));
        }));
      };
      X.api(`/admin/api/wizard/starter${W.area ? `?area=${encodeURIComponent(W.area)}` : ''}`).then((r) => {
        W.starter = r;
        for (const x of r.rows ?? []) if (x.state === 'new' && W.pick[x.row] === undefined) W.pick[x.row] = true;
        paint();
        const c = cv(); if (c) previewSoon(c, { config: draft() }, 0);
      });
      const use = X.h('button', { class: 'ab primary', onclick: async () => {
        const rows = (W.starter?.rows ?? []).filter((r) => r.state === 'new' && W.pick[r.row]);
        if (!rows.length) { X.toast('Nothing new to add. Open the Designer to change Home.'); return; }
        const patch = Object.assign({}, ...rows.map(patchOf));
        await saveStep('layout', patch, 'Use this Home?', [...rows.map((r) => `${r.label}: ${r.row === 'music' && W.pick.player ? (r.choices.find((p) => p.id === W.pick.player)?.name ?? '') : r.why}`), 'The old config is kept as a backup.']);
      } }, X.ico('check', 18), X.h('span', {}, 'Use this Home'));
      return [list, fits, X.h('div', { class: 'wz-actions' }, use, X.h('button', { class: 'ab', onclick: () => X.go('designer') }, X.ico('layout-grid', 18), 'Open the Designer')), applyRow()];
    },
    art: () => remotePic({ preview: { config: W.cfg }, crop: true, size: 'big', caption: 'Home with the rows you picked. Press it to see it larger.' })
  },

  dock: {
    title: 'On the dock',
    why: 'With firmware v18 the screen can stay on while the remote sits on its dock: a clock, the weather, what is playing, or a camera. Without it the screen goes dark on the dock, as before.',
    body: () => {
      const c = chk('dock'), d = W.dock ??= { enabled: true, parts: ['music', 'atv', 'clock', 'weather'], clock: '24h', brightness: 'follow_room', ...(W.cfg?.remote?.dock_screen ?? {}) };
      const cams = W.cfg?.cameras ?? [];
      const cv = () => root.querySelector('.wz-art canvas');
      const draft = () => { const x = structuredClone(W.cfg ?? {}); x.remote = { ...(x.remote ?? {}), dock_screen: shape() }; return x; };
      const shape = () => { const o = { ...d }; if (!o.parts.includes('camera')) { delete o.camera; } return o; };
      const upd = () => { const v = cv(); if (v) previewSoon(v, { config: draft(), screen: 'dock' }); };
      const PARTS = [['music', 'What\'s playing'], ['atv', 'Apple TV playing'], ['clock', 'Clock and date'], ['weather', 'Weather'], ['camera', 'A camera']];
      const parts = X.h('div', { class: 'wz-chips' }, ...PARTS.map(([k, label]) => X.h('label', { class: 'wz-chip' }, X.h('input', { type: 'checkbox', checked: d.parts.includes(k), disabled: k === 'camera' && !cams.length, onchange: (ev) => {
        d.parts = ev.target.checked ? [...d.parts, k] : d.parts.filter((x) => x !== k);
        if (k === 'camera' && ev.target.checked && !d.camera) d.camera = cams[0]?.id;
        upd();
      } }), X.h('span', {}, label))));
      const camSel = cams.length ? X.h('select', { onchange: (ev) => { d.camera = ev.target.value; upd(); } }, ...cams.map((x) => X.h('option', { value: x.id, selected: x.id === d.camera }, x.name))) : null;
      const clock = X.h('select', { onchange: (ev) => { d.clock = ev.target.value; upd(); } }, X.h('option', { value: '24h', selected: d.clock !== '12h' }, '24-hour (14:30)'), X.h('option', { value: '12h', selected: d.clock === '12h' }, '12-hour (2:30)'));
      const save = X.h('button', { class: 'ab primary', onclick: async () => {
        await saveStep('dock', { dock_screen: shape() }, 'Turn on the docked screen?', [`It shows: ${d.parts.map((p) => PARTS.find(([k]) => k === p)?.[1]).join(', ')}.`, 'Brightness follows the room.', c.state === 'blocked' ? 'It shows once the remote runs firmware v18.' : 'The remote picks it up after a restart of the server.']);
      } }, X.ico('save', 18), 'Save the docked screen');
      return [
        c.state === 'blocked' ? tip(X.h('strong', {}, 'Needs firmware v18. '), `The remote runs ${chk('firmware').running ?? 'stock'}. You can set it up now; it shows once the remote has v18.`) : null,
        X.h('div', { class: 'wz-form' }, X.h('div', { class: 'f' }, X.h('span', {}, 'What it shows'), parts, X.h('span', { class: 'doc' }, 'Music and the Apple TV take the whole screen while they play.')),
          camSel ? field('Camera', camSel) : null, field('Clock', clock)),
        X.h('div', { class: 'wz-actions' }, save, X.h('button', { class: 'ab', onclick: () => X.go('designer') }, X.ico('layout-grid', 18), 'More in the Designer')),
        X.h('p', { class: 'muted small' }, 'Cameras: the Designer\'s Cameras section picks which show on Home and which may go live.'),
        applyRow()
      ];
    },
    art: () => {
      const x = structuredClone(W.cfg ?? {}), d = W.dock ?? { enabled: true, parts: ['music', 'atv', 'clock', 'weather'], ...(W.cfg?.remote?.dock_screen ?? {}) };
      x.remote = { ...(x.remote ?? {}), dock_screen: { ...d, enabled: true } };
      return remotePic({ preview: { config: x, screen: 'dock' }, crop: true, size: 'big', caption: 'The docked screen. Press it to see it larger.' });
    }
  },

  done: {
    title: () => (left().length ? 'Almost there' : 'You\'re set'),
    why: () => (left().length ? `${left().length === 1 ? 'One step still needs' : `${left().length} steps still need`} you: ${left().map((id) => STEPS.find(([k]) => k === id)[1]).join(', ')}. Tap one to go back to it. The rest can wait.` : 'Your remote is set up. Here is what is on, and what is still off. You can come back to this guide at any time from the menu.'),
    body: () => {
      const off = chk('done').off ?? [];
      return [
        X.h('ul', { class: 'wz-sum' }, ...STEPS.slice(1, -1).map(([id, label], i) => {
          const c = chk(id);
          return X.h('li', { class: c.state }, X.h('button', { onclick: () => goTo(i + 1) }, X.ico(c.state === 'done' ? 'circle-check' : c.state === 'blocked' ? 'circle-alert' : 'circle-dashed', 18), X.h('strong', {}, label), X.h('span', { class: 'muted' }, c.why), X.ico('chevron-right', 16)));
        })),
        off.length ? X.h('details', { class: 'wz-how' }, X.h('summary', {}, `What is off, and why (${off.length})`), X.h('ul', { class: 'wz-list plain' }, ...off.map((o) => X.h('li', {}, X.h('strong', {}, `${o.what}: `), o.why)))) : null,
        applyRow(),
        X.h('div', { class: 'wz-actions' }, X.h('button', { class: 'ab', onclick: () => X.go('designer') }, X.ico('layout-grid', 18), 'Open the Designer'), X.h('button', { class: 'ab', onclick: () => X.go('status') }, X.ico('shield-check', 18), 'Open Status'))
      ];
    },
    art: () => (left().length ? remotePic({ preview: { config: W.cfg }, crop: true, size: 'big', caption: 'Home as it is now.' }) : X.h('div', { class: 'wz-svg done' }, svg(doneSvg())))
  }
};
/** The steps the remote needs that are not done yet (the optional ones never count). */
const left = () => ['connections', 'room', 'brain', 'screens', 'layout'].filter((id) => chk(id)?.state !== 'done');
/** A fixed SVG string from art.js as a node. */
function svg(s) { const t = document.createElement('template'); t.innerHTML = s; return t.content.firstElementChild; }
