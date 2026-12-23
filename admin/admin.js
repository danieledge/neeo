// The setup page (Phase 4). Plain DOM, no build step. Every piece of text from the server or the config goes into the
// page as text (textContent, input values), never as markup; the only markup set from strings is the server's own
// icon set. The Home preview is drawn by the simulator's renderer (/admin/sim/draw.js).
import { renderEls, iconSvg } from '/admin/sim/draw.js';
import { viewDesigner } from '/admin/designer/designer.js';

const app = document.getElementById('app');
const S = {
  view: location.hash.slice(1) || 'status', icons: {}, simIcons: {}, status: null, cfg: null, work: null, savedJson: '',
  problems: [], effective: null, section: 0, picked: false, ents: new Map(), players: null, timers: [], theme: 'night', room: 0, raw: null
};
// A phone (or anything narrower than the sidebar layout): bottom tabs, Config as a list of sections. Matches admin.css.
const narrow = matchMedia('(max-width: 899px)');

// ── tiny DOM helpers ─────────────────────────────────────────────────
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k instanceof Node ? k : String(k));
  return el;
}
/** An icon from the server's fixed set (Lucide). */
function ico(name, size = 20) {
  const s = document.createElement('span');
  s.style.display = 'inline-flex';
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = iconSvg(S.icons, name, 'currentColor', size);
  return s;
}
let toastT;
function toast(text, bad = false) {
  const t = document.getElementById('toast');
  t.textContent = text; t.classList.toggle('bad', bad); t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), bad ? 5000 : 2600);
}
const ago = (t) => {
  if (!t) return 'never';
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;
};
const clock = (t) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

// ── the API ──────────────────────────────────────────────────────────
async function api(path, body) {
  const r = await fetch(path, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let j = {};
  try { j = await r.json(); } catch { /* not JSON */ }
  if (r.status === 401 && !path.endsWith('/login')) { gate(); throw new Error('log in first'); }
  return { status: r.status, ok: r.ok, ...j };
}

// ── paths in the config ("lights[1].id" as the server names them) ──
const pathStr = (p) => p.reduce((s, k) => (typeof k === 'number' ? `${s}[${k}]` : s ? `${s}.${k}` : k), '');
function getIn(o, p) { for (const k of p) { if (o == null) return undefined; o = o[k]; } return o; }
function setIn(p, v) {
  let o = S.work;
  for (let i = 0; i < p.length - 1; i++) { if (o[p[i]] == null || typeof o[p[i]] !== 'object') o[p[i]] = typeof p[i + 1] === 'number' ? [] : {}; o = o[p[i]]; }
  const k = p.at(-1);
  if (v === undefined || v === '') { if (Array.isArray(o)) o[k] = v; else delete o[k]; } else o[k] = v;
  changed();
}

// ── start: which screen ──────────────────────────────────────────────
async function boot() {
  [S.icons, S.simIcons] = await Promise.all([fetch('/admin/api/icons').then((r) => r.json()).catch(() => ({})), fetch('/admin/api/simicons').then((r) => r.json()).catch(() => ({}))]);
  const s = await api('/admin/api/session');
  if (!s.enabled) return disabled(s);
  if (!s.authed) return gate();
  shell();
}
function disabled(s) {
  app.replaceChildren(h('main', { class: 'gate' }, h('div', { class: 'card' },
    h('p', { class: 'eyebrow' }, 'NEEO server'), h('h1', {}, 'Setup is switched off'),
    h('p', {}, `The setup page is disabled: ${s.why ?? 'no admin token'}.`),
    h('p', { class: 'muted' }, s.how ?? ''),
    h('p', { class: 'muted' }, 'It is never open without a token: it can change the house\'s config.'))));
}
function gate() {
  stopTimers();
  const input = h('input', { type: 'password', autocomplete: 'current-password', required: true, id: 'token', 'aria-describedby': 'gatemsg' });
  const msg = h('p', { class: 'f err', id: 'gatemsg', role: 'alert' });
  const form = h('form', { onsubmit: async (ev) => {
    ev.preventDefault();
    msg.textContent = '';
    const r = await api('/admin/api/login', { token: input.value });
    if (r.ok) { input.value = ''; shell(); } else msg.textContent = r.error ?? 'That did not work';
  } },
  h('label', { class: 'f', for: 'token' }, h('span', {}, 'Admin token'), input, h('span', { class: 'doc' }, 'NEEO_ADMIN_TOKEN from the server\'s environment.')),
  msg, h('button', { class: 'ab primary', type: 'submit' }, 'Log in'));
  app.replaceChildren(h('main', { class: 'gate' }, h('div', { class: 'card' }, h('p', { class: 'eyebrow' }, 'NEEO server'), h('h1', {}, 'Setup'), form)));
  input.focus();
}

const VIEWS = [
  ['status', 'Status', 'shield-check', 'Status'], ['config', 'Config', 'settings-2', 'Config'], ['home', 'Home screen', 'house', 'Home'], ['designer', 'Designer', 'layout-grid', 'Design'],
  ['pair', 'Pair a remote', 'link-2', 'Pair'], ['logs', 'Log', 'file-text', 'Log']
];
function shell() {
  // one set of buttons: the sidebar on a wide screen, the bottom tab bar on a phone (admin.css)
  const nav = VIEWS.map(([id, name, icon, short]) => h('button', { class: 'nav', 'data-view': id, onclick: () => go(id) }, ico(icon), h('span', { class: 'full' }, name), h('span', { class: 'short', 'aria-hidden': 'true' }, short)));
  const main = h('main', { class: 'main', id: 'main', tabindex: '-1' });
  const logout = async () => { await api('/admin/api/logout', {}); gate(); };
  app.replaceChildren(h('div', { class: 'shell' },
    h('header', { class: 'topbar' }, h('div', {}, h('p', { class: 'eyebrow' }, 'NEEO server'), h('p', { class: 'tname' }, 'Setup')),
      h('button', { class: 'ab ghost icon', 'aria-label': 'Log out', onclick: logout }, ico('log-out'))),
    h('nav', { class: 'side', 'aria-label': 'Sections' },
      h('div', { class: 'brand' }, h('p', { class: 'eyebrow' }, 'NEEO server'), h('h1', {}, 'Setup')),
      ...nav, h('button', { class: 'nav', onclick: () => { location.href = '/admin/viewer/'; } }, ico('eye'), h('span', { class: 'full' }, 'Viewer'), h('span', { class: 'short', 'aria-hidden': 'true' }, 'Viewer')),
      h('div', { class: 'spacer' }),
      h('button', { class: 'nav out', onclick: logout }, ico('log-out'), 'Log out')),
    main));
  go(S.view);
}
function stopTimers() { for (const t of S.timers) clearInterval(t); S.timers = []; }
async function go(view) {
  if (!VIEWS.some(([id]) => id === view)) view = 'status';
  S.view = view; history.replaceState(null, '', `#${view}`);
  stopTimers();
  for (const b of document.querySelectorAll('.nav[data-view]')) { if (b.dataset.view === view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); }
  const main = document.getElementById('main');
  main.replaceChildren(h('p', { class: 'muted' }, 'Loading…'));
  scrollTo(0, 0);
  try { await ({ status: viewStatus, config: viewConfig, home: viewHome, designer: (m) => viewDesigner(m, { h, api, ico, toast, restart }), pair: viewPair, logs: viewLogs })[view](main); }
  catch (e) { if (e.message !== 'log in first') main.replaceChildren(h('p', { class: 'result bad' }, `Could not load: ${e.message}`)); }
}
const head = (title, text, ...actions) => h('header', { class: 'head' }, h('div', {}, h('h1', {}, title), text ? h('p', {}, text) : null), actions.length ? h('div', { class: 'actions' }, ...actions) : null);

// ── Status ───────────────────────────────────────────────────────────
async function viewStatus(main) {
  const body = h('div', { class: 'grid' });
  main.replaceChildren(head('Status', 'What the server is doing now. It refreshes by itself.'), body);
  const draw = async () => {
    const s = await api('/admin/api/status');
    if (!s.ok) throw new Error(s.error ?? 'no status');
    S.status = s;
    const b = s.brain, f = s.firmware;
    const mode = b.standalone ? 'Standalone' : b.mode === 'ours' ? 'Relay, our screens' : b.mode === 'test' ? 'Relay, test screens' : 'Relay';
    const pollFresh = b.lastPoll && Date.now() - b.lastPoll < 120_000;
    const runN = Number(/^v(\d+)/.exec(f.running ?? '')?.[1] ?? 0); // 0: stock or not known
    const sw = (label, sub, key, on, need = 0) => h('label', { class: 'switch', style: need && runN < need ? 'opacity:.5' : '' }, h('span', {}, h('span', { style: 'color:var(--ink0);font-weight:600' }, label), h('br'), h('span', { class: 'muted', style: 'font-size:13px' }, need && runN < need ? `${sub} Needs firmware v${need}; running ${f.running ?? 'stock / not known'}.` : sub)),
      h('input', { type: 'checkbox', role: 'switch', checked: on, disabled: !!need && runN < need && !on, onchange: async (ev) => {
        const r = await api('/admin/api/switch', { [key]: ev.target.checked });
        toast(r.ok ? `${label}: ${ev.target.checked ? 'on' : 'off'}.${key === 'fwauto' ? '' : ' The remote reloads at its next poll.'}` : r.error, !r.ok); draw();
      } }));
    body.replaceChildren(
      h('section', { class: 'card' }, h('p', { class: 'eyebrow' }, 'Brain'), h('p', { class: 'big' }, mode),
        h('dl', { class: 'kv' },
          h('dt', {}, 'Hardware brain'), h('dd', {}, b.standalone ? 'not used (no brain needed after pairing)' : b.brainIp || 'not set (brain.ip)'),
          b.brainProblem ? [h('dt', {}, 'Problem'), h('dd', { style: 'color:#ff6b6b;font-weight:600' }, `Hardware brain: ${b.brainProblem}: the remote cannot be served. Set brain.ip (Config) to the hardware brain, not this server, or switch to Standalone below.`)] : null,
          b.standaloneProblem ? [h('dt', {}, 'Problem'), h('dd', { style: 'color:#ff6b6b;font-weight:600' }, `Standalone is on but ${b.standaloneProblem}.`)] : null,
          b.upstream ? [h('dt', {}, 'Passing on to'), h('dd', {}, b.upstream)] : null,
          h('dt', {}, 'Config file'), h('dd', { class: 'mono' }, s.config ?? ''))),
      h('section', { class: 'card' }, h('p', { class: 'eyebrow' }, 'Mode'),
        h('p', { class: 'muted', style: 'font-size:13px;margin:0 0 8px' }, 'Relay: the brain\'s own screens. Our screens: ours, still through the brain. Standalone: ours, no brain at all (needs the brain\'s interface captured first: pair, run once in "our screens", then standalone).'),
        h('div', { class: 'row wrap' }, ...[['relay', 'Relay'], ['ours', 'Our screens'], ['standalone', 'Standalone']].map(([m, label]) =>
          h('button', { class: (b.standalone ? 'standalone' : b.mode === 'ours' ? 'ours' : b.mode) === m ? 'ab primary' : 'ab', disabled: (b.standalone ? 'standalone' : b.mode) === m,
            onclick: async () => { const r = await api('/admin/api/switch', { mode: m }); toast(r.ok ? `Mode: ${label}. The remote reloads at its next poll.` : r.error, !r.ok); draw(); } }, label)))),
      h('section', { class: pollFresh ? 'card lit' : 'card' }, h('p', { class: 'eyebrow' }, 'Remote'),
        h('p', { class: pollFresh ? 'big amber' : 'big' }, b.lastPoll ? `Polled ${ago(b.lastPoll)}` : 'Not seen yet'),
        h('dl', { class: 'kv' },
          h('dt', {}, 'From'), h('dd', { class: 'mono' }, b.lastPollIp ?? '-'),
          h('dt', {}, 'Our screens'), h('dd', {}, b.oursLoaded ? (b.layoutStale ? 'loaded, but an older layout: reload the remote' : 'loaded') : 'not loaded'),
          h('dt', {}, 'Room'), h('dd', {}, s.room?.rooms?.[s.room.index] ?? '-'))),
      h('section', { class: 'card' }, h('p', { class: 'eyebrow' }, 'Firmware'),
        h('dl', { class: 'kv' },
          h('dt', {}, 'Offered'), h('dd', {}, `${f.offered}${f.offeredVersion ? ` (${f.offeredVersion})` : ''}`),
          h('dt', {}, 'Running'), h('dd', {}, `${f.running ?? 'not known'}${f.runningVersion ? ` (${f.runningVersion})` : ''}`),
          h('dt', {}, 'Last download'), h('dd', {}, f.served ? `${f.served.build} · ${ago(f.served.at)}${f.served.who ? ` · ${f.served.who}` : ''}` : 'none yet')),
        f.pending && f.auto?.possible ? h('div', { class: 'fwpending' },
          h('p', {}, h('strong', {}, f.auto.installing ? `Installing ${f.pending} now.` : `${f.pending} installs by itself.`),
            f.auto.installing ? ' The remote downloads it and restarts; leave it on the dock for a few minutes.'
              : f.auto.on ? ` Next time the remote sits asleep on its dock for a couple of minutes. Now: ${f.auto.waiting ?? 'starting at its next poll'}.`
                : ' Turned off: switch "Install firmware by itself" on below, or install by hand (hold POWER 15 s, then POWER and MUTE, then OK).')) : null,
        f.pending && !f.auto?.possible ? h('div', { class: 'fwpending' },
          h('p', {}, h('strong', {}, `${f.pending} is not installed yet.`), ' It reports the same version as the running build, so it cannot install by itself. With the remote on its dock: restart it (it downloads the new one), hold POWER for 15 seconds until it turns off, press POWER and MUTE together, then OK (never MENU). It is back in about a minute.'),
          h('button', { class: 'ab', onclick: async () => { const r = await api('/admin/api/firmware-installed', {}); toast(r.ok ? `Recorded: the remote runs ${r.running}` : r.error, !r.ok); draw(); } }, ico('circle-check', 18), "I've installed it")) : null,
        f.auto?.done && !f.pending ? h('p', { class: 'muted', style: 'font-size:13px;margin:12px 0 0' }, `Installed ${f.auto.done.build} by itself ${ago(f.auto.done.at)}.`) : null),
      s.configMinimal ? h('section', { class: 'card lit' }, h('p', { class: 'eyebrow' }, 'No config yet'), h('p', {}, 'The server started without a config and wrote the smallest one that works (one room, Lounge). Fill it in on the Config or Designer page, then restart.')) : null,
      s.off?.length ? h('section', { class: 'card' }, h('p', { class: 'eyebrow' }, 'What is off, and why'),
        ...s.off.map((o) => h('div', { class: 'row wrap' }, h('span', {}, o.what), h('span', { class: 'muted', style: 'font-size:13px;max-width:60ch' }, o.why)))) : null,
      h('section', { class: 'card' }, h('p', { class: 'eyebrow' }, 'Services'),
        h('div', { class: 'row' }, h('span', {}, 'Home Assistant'), h('span', { class: `pill ${s.ha.connected ? 'good' : 'bad'}` }, s.ha.connected ? 'Connected' : 'Not connected')),
        h('div', { class: 'row' }, h('span', {}, 'Music Assistant'), s.ma.used ? h('span', { class: `pill ${s.ma.connected ? 'good' : 'bad'}` }, s.ma.connected ? 'Connected' : 'Not connected') : h('span', { class: 'pill plain' }, 'Not used')),
        s.live?.missing ? h('div', { class: 'row wrap' }, h('span', {}, 'Live camera'), h('span', { class: 'pill plain' }, `Off: ${s.live.missing}`)) : null,
        s.mqtt ? h('div', { class: 'row wrap' }, h('span', {}, 'MQTT / Home Assistant device'), h('span', { class: `pill ${s.mqtt.on && s.mqtt.connected ? 'good' : 'plain'}`, title: s.mqtt.why }, !s.mqtt.on ? `Off: ${s.mqtt.why}` : s.mqtt.connected ? 'Publishing' : `Not connected to the broker${s.mqtt.error ? `: ${s.mqtt.error}` : ' (yet)'}`)) : null),
      h('section', { class: 'card' }, h('p', { class: 'eyebrow' }, 'Remote switches'),
        sw('Brain radio', 'The JN radio link to the hardware brain (firmware v7). Leave it on while the hardware brain is still in use.', 'radio', s.switches.radio, 7),
        sw('Stay awake on the dock', 'Polls about once a second while docked (firmware v8).', 'dock', s.switches.dock, 8),
        sw('Install firmware by itself', 'A new firmware build installs while the remote sleeps on its dock (from v10).', 'fwauto', s.switches.fwauto ?? true, 10),
        h('div', { class: 'row wrap' }, h('span', { class: 'muted', style: 'font-size:13px' }, 'Asks the remote to reload its screens at its next poll, as Settings > Reload does.'),
          h('button', { class: 'ab', onclick: async () => { const r = await api('/admin/api/reload', {}); toast(r.ok ? 'The remote reloads at its next poll' : r.error, !r.ok); } }, ico('refresh-cw', 18), 'Reload the remote'))),
      ...(s.wifi ? [wifiCard(s.wifi, draw, f)] : []),
      ...(s.pendingApply ? [applyCard(s)] : [])
    );
  };
  await draw();
  S.timers.push(setInterval(() => draw().catch(() => {}), 5000));
}
// ── Remote Wi-Fi (firmware v17): preview, then confirm in a dialog; the password is never shown or sent back ──
function wifiCard(w, draw, f = {}) {
  const o = w.offer, l = w.last, off = !w.available; // round 2, item 21: below v17 it is shown, greyed, with the build it needs
  return h('section', { class: o ? 'card lit' : 'card', style: off ? 'opacity:.5' : '' }, h('p', { class: 'eyebrow' }, 'Remote Wi-Fi'),
    off ? h('p', { class: 'muted', style: 'font-size:13px;margin:0' }, `Needs firmware v${w.needs ?? 17}; running ${f.running ?? 'stock / not known'}.`) : null,
    o ? h('p', { class: 'big amber' }, o.served ? `Trying ${o.ssid}` : `Moving to ${o.ssid}`) : null,
    o ? h('p', { class: 'muted', style: 'font-size:13px;margin:0' }, o.served
      ? `The remote fetched the network ${ago(o.servedAt)}. It keeps it only if it reaches this server there, otherwise it goes back by itself (up to about 4 minutes).`
      : `Armed ${ago(o.at)}: the remote picks it up at its next reload.`) : null,
    o && !o.served ? h('button', { class: 'ab', onclick: async () => { const r = await api('/admin/api/wifi-cancel', {}); toast(r.ok ? 'Move cancelled' : r.error, !r.ok); draw(); } }, ico('x', 18), 'Cancel the move') : null,
    l ? h('p', { style: 'font-size:13px;margin:0' }, h('strong', {}, `${l.ssid}: `), `${l.result} (${ago(l.at)})`, l.newIp ? ` Its new address is ${l.newIp}: set remote.address to it (Config) so the live picture keeps working.` : '') : null,
    w.blocked ? h('p', { class: 'muted', style: 'font-size:13px;margin:0' }, `Not now: ${w.blocked}.`) : null,
    w.networks.length ? w.networks.map((n) => h('div', { class: 'row wrap' },
      h('span', {}, h('span', { style: 'color:var(--ink0);font-weight:600' }, n.name), h('br'),
        h('span', { class: 'muted', style: 'font-size:13px' }, `${n.ssid || `(${n.ssidFrom} not set)`} · ${n.password === 'open' ? 'open' : n.password === 'env' ? `password from ${n.passwordEnv}${n.envSet ? '' : ' (not set)'}` : 'password asked once'}`)),
      h('button', { class: 'ab', disabled: off || !!o || !!w.blocked, onclick: () => wifiDialog(n.name, draw) }, ico('wifi', 18), 'Move the remote…')))
      : h('p', { class: 'muted', style: 'font-size:13px;margin:0' }, 'No networks yet: add them under remote.wifi in the config (the password stays in the environment).'));
}
async function wifiDialog(name, draw) {
  const p = await api('/admin/api/wifi-preview', { name });
  if (!p.network) return toast(p.error ?? 'no preview', true);
  const n = p.network;
  const pw = n.password === 'ask' ? h('input', { type: 'password', autocomplete: 'off', placeholder: `The password of ${n.ssid}`, 'aria-label': 'Wi-Fi password' }) : null;
  const dlg = h('dialog', { class: 'card', style: 'max-width:520px;color:var(--ink1)' },
    h('p', { class: 'eyebrow' }, 'Remote Wi-Fi'), h('h2', {}, `Move the remote to ${n.ssid}?`),
    h('dl', { class: 'kv' }, h('dt', {}, 'Now at'), h('dd', { class: 'mono' }, p.from || '-'), h('dt', {}, 'Then at'), h('dd', { class: 'mono' }, p.to ?? 'its address there (DHCP)'),
      h('dt', {}, 'Password'), h('dd', {}, n.password === 'open' ? 'none (open network)' : n.password === 'env' ? `from ${n.passwordEnv} in the server's environment` : 'typed here, kept in memory only until the remote has it')),
    h('ol', { style: 'font-size:14px;margin:0;padding-left:20px' }, p.steps.map((x) => h('li', {}, x))),
    p.ok ? null : h('p', { class: 'bad' }, `Not possible now: ${p.error}`),
    pw,
    h('div', { class: 'row' },
      h('button', { class: 'ab ghost', onclick: () => { dlg.close(); } }, 'Not now'),
      h('button', { class: 'ab primary', disabled: !p.ok, onclick: async () => {
        const r = await api('/admin/api/wifi-move', { name, confirm: true, ...(pw ? { password: pw.value } : {}) });
        if (pw) pw.value = '';
        dlg.close();
        toast(r.ok ? `Moving to ${r.ssid}: the remote picks it up at its next reload` : r.error, !r.ok); draw();
      } }, ico('wifi', 18), 'Move it')));
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}
function applyCard(s) {
  return h('section', { class: 'card lit' }, h('p', { class: 'eyebrow' }, 'Config'), h('p', { class: 'big amber' }, 'Saved, not applied'),
    s.supervised ? h('button', { class: 'ab primary', onclick: restart }, ico('rotate-ccw', 18), 'Restart to apply')
      : h('p', {}, 'Restart the server by hand to apply it (it reads the config at start).'));
}
async function restart() {
  const r = await api('/admin/api/restart', {});
  if (!r.ok) return toast(r.error, true);
  toast('Restarting… this page comes back in a few seconds');
  setTimeout(function wait() { fetch('/admin/api/session').then((x) => (x.ok ? location.reload() : setTimeout(wait, 1500))).catch(() => setTimeout(wait, 1500)); }, 2500);
}

// ── Config ───────────────────────────────────────────────────────────
const SECTIONS = [
  ['Rooms', ['room', 'rooms']], ['Lights', ['lights', 'light_levels', 'scene_light', 'all_off', 'light_pause']],
  ['Scenes', ['scenes', 'house_scenes', 'home_scene_row']], ['Speakers', ['music']], ['TV', ['tv']], ['Apple TV', ['apple_tv']],
  ['Cameras', ['cameras']], ['Doorbell', ['doorbell']], ['Heating', ['heating']], ['Home rows', ['home']], ['Providers', ['providers']], ['IR', ['ir']],
  ['Server', ['server', 'brain', 'remote', 'theme', 'ha_sensors']], ['Raw YAML', null]
];
async function loadConfig() {
  const c = await api('/admin/api/config');
  if (!c.ok) throw new Error(c.error ?? 'no config');
  S.cfg = c; S.work = structuredClone(c.config ?? {}); S.savedJson = JSON.stringify(S.work); S.problems = c.problems ?? []; S.effective = c.effective; S.raw = null;
  // round 2, item 7: what the saved config does not do here stays in the save bar (not only in a toast)
  S.warnings = c.config && !S.problems.length ? ((await api('/admin/api/check', { config: c.config })).warnings ?? []) : [];
}
function drawWarnings() {
  const box = document.getElementById('warnbox');
  if (box) box.replaceChildren(...(S.warnings ?? []).map((w) => h('p', { class: 'result bad' }, w)));
}
const dirty = () => JSON.stringify(S.work) !== S.savedJson;
let checkT;
function changed() {
  clearTimeout(checkT);
  checkT = setTimeout(async () => {
    const r = await api('/admin/api/check', { config: S.work });
    S.problems = r.problems ?? []; if (r.effective) S.effective = r.effective;
    S.warnings = r.warnings ?? [];
    showProblems(); drawWarnings();
    if (S.view === 'home') previewSoon();
  }, 350);
  const st = document.getElementById('savestate');
  if (st) { st.textContent = dirty() ? 'Unsaved changes' : 'No changes'; st.classList.toggle('dirty', dirty()); }
}
function showProblems() {
  const box = document.getElementById('problems');
  for (const el of document.querySelectorAll('.bad-field')) el.classList.remove('bad-field');
  for (const el of document.querySelectorAll('[data-errfor]')) el.remove();
  for (const p of S.problems) {
    const f = document.querySelector(`[data-path="${CSS.escape(p.path)}"]`);
    if (f) { f.classList.add('bad-field'); f.append(h('span', { class: 'err', 'data-errfor': p.path }, p.message)); }
  }
  for (const t of document.querySelectorAll('.tab[data-keys], .secrow[data-keys]')) {
    const keys = t.dataset.keys.split(',');
    const n = S.problems.filter((p) => keys.includes(p.path.split(/[.[]/)[0])).length;
    t.querySelector('.count')?.remove();
    if (n) (t.querySelector('.cslot') ?? t).append(h('span', { class: 'count', 'aria-label': `${n} problem${n > 1 ? 's' : ''}` }, String(n)));
  }
  if (!box) return;
  if (!S.problems.length) { box.replaceChildren(); box.hidden = true; return; }
  box.hidden = false;
  box.replaceChildren(h('h3', {}, ico('triangle-alert', 18), `${S.problems.length} problem${S.problems.length > 1 ? 's' : ''}: the config cannot be saved yet`),
    ...S.problems.slice(0, 30).map((p) => h('button', { type: 'button', onclick: () => jumpTo(p.path) }, p.path ? h('span', { class: 'path' }, p.path) : null, p.message)));
}
function jumpTo(path) {
  const top = path.split(/[.[]/)[0];
  const i = SECTIONS.findIndex(([, keys]) => keys?.includes(top));
  if (i >= 0 && (i !== S.section || !S.picked) && S.view === 'config') { S.section = i; S.picked = true; drawSection(); }
  const f = document.querySelector(`[data-path="${CSS.escape(path)}"]`);
  f?.scrollIntoView({ block: 'center' }); f?.querySelector('input,select,textarea')?.focus();
}
async function save(body) {
  const r = await api('/admin/api/config', body);
  if (!r.ok) {
    S.problems = r.problems ?? [{ path: '', message: r.error ?? 'not saved' }];
    showProblems();
    return toast(r.error ?? 'Not saved', true);
  }
  await loadConfig();
  toast(`Saved. The old file is kept as ${r.backup}${r.warnings?.length ? `. Note: ${r.warnings.join(' ')}` : ''}`);
  return r;
}
function saveBar() {
  const supervised = S.cfg.supervised;
  setTimeout(drawWarnings, 0);
  return h('div', { class: 'savebar' },
    h('div', { class: 'warnbox', id: 'warnbox', 'aria-live': 'polite' }),
    h('span', { class: `state${dirty() ? ' dirty' : ''}`, id: 'savestate' }, dirty() ? 'Unsaved changes' : S.cfg.pendingApply ? 'Saved; not applied until the server restarts' : 'No changes'),
    h('button', { class: 'ab', onclick: async () => { await loadConfig(); go(S.view); } }, 'Discard'),
    h('button', { class: 'ab primary', onclick: async () => {
      const r = await save({ config: S.work });
      if (r) go(S.view);
    } }, ico('save', 18), 'Save'),
    S.cfg.pendingApply ? (supervised ? h('button', { class: 'ab', onclick: restart }, ico('rotate-ccw', 18), 'Restart to apply') : h('span', { class: 'muted', style: 'font-size:13px' }, 'Restart the server to apply')) : null);
}
async function viewConfig(main) {
  await loadConfig();
  const pick = (i) => { S.section = i; S.picked = true; drawSection(); if (narrow.matches) { scrollTo(0, 0); document.getElementById('back')?.focus(); } };
  // wide: a row of tabs; phone: a list of sections, one opened at a time with a way back (admin.css shows one or the other)
  const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Config sections' }, SECTIONS.map(([name, keys], i) => h('button', { class: 'tab', role: 'tab', 'aria-selected': String(i === S.section), 'data-keys': keys?.join(',') ?? '', onclick: () => pick(i) }, name)));
  const list = h('nav', { class: 'seclist', 'aria-label': 'Config sections' }, SECTIONS.map(([name, keys], i) => h('button', { class: 'secrow', 'data-keys': keys?.join(',') ?? '', onclick: () => pick(i) },
    h('span', { class: 'sname' }, h('span', {}, name), h('span', { class: 'skeys' }, keys ? keys.join(' · ') : 'the file as text')), h('span', { class: 'cslot' }), h('span', { class: 'chev', 'aria-hidden': 'true' }))));
  const back = h('div', { class: 'secback' }, h('button', { class: 'ab ghost back', id: 'back', onclick: () => { S.picked = false; drawSection(); scrollTo(0, 0); list.children[S.section]?.focus(); } }, h('span', { class: 'chev left', 'aria-hidden': 'true' }), 'Sections'),
    h('h2', { id: 'secname' }));
  main.replaceChildren(head('Config', `${S.cfg.file}: the house's settings. Each field is checked by the server's own schema; nothing is written until you save, and the old file is kept.`),
    h('div', { class: 'problems', id: 'problems', hidden: true }), h('div', { class: 'cfg', id: 'cfg' }, tabs, list, back, h('div', { id: 'section', class: 'form' })), saveBar());
  if (S.cfg.parseError) { S.section = SECTIONS.length - 1; S.picked = true; }
  drawSection();
}
function drawSection() {
  const box = document.getElementById('section');
  for (const t of document.querySelectorAll('.tab')) t.setAttribute('aria-selected', String(t === document.querySelectorAll('.tab')[S.section]));
  document.getElementById('cfg')?.classList.toggle('picked', S.picked);
  const sn = document.getElementById('secname'); if (sn) sn.textContent = SECTIONS[S.section][0];
  const [, keys] = SECTIONS[S.section];
  if (!keys) { box.replaceChildren(rawEditor()); showProblems(); return; }
  const sch = S.cfg.schema.fields;
  box.replaceChildren(...keys.map((k) => topGroup(k, sch[k])));
  showProblems();
}
function rawEditor() {
  const ta = h('textarea', { class: 'raw', spellcheck: 'false', 'aria-label': 'The config as YAML', value: S.raw ?? S.cfg.text, oninput: (ev) => { S.raw = ev.target.value; } });
  return h('div', { class: 'group' },
    h('div', { class: 'ghead' }, h('div', {}, h('h3', {}, 'Raw YAML'), h('p', {}, 'The file as it is, comments and all. Saving checks it the same way as the forms.'))),
    dirty() ? h('p', { class: 'result bad' }, 'The forms have unsaved changes: saving the YAML here replaces them.') : null,
    S.cfg.parseError ? h('p', { class: 'result bad' }, `The file does not parse: ${S.cfg.parseError}`) : null,
    ta,
    h('div', { class: 'inline' },
      h('button', { class: 'ab', onclick: async () => { const r = await api('/admin/api/check', { text: ta.value }); S.problems = r.problems ?? []; showProblems(); toast(S.problems.length ? `${S.problems.length} problem(s)` : 'The YAML is good'); } }, 'Check'),
      h('button', { class: 'ab primary', onclick: async () => { const r = await save({ text: ta.value }); if (r) go('config'); } }, ico('save', 18), 'Save the YAML')));
}

/** A top-level section: present or not (optional sections can be added and removed). */
function topGroup(key, node) {
  const v = S.work[key];
  const g = h('section', { class: 'group', 'data-path': key });
  const title = h('div', {}, h('h3', {}, label(key)), h('p', {}, node.doc));
  // a plain value (an entity id, a number): its input, empty = the default
  if (!['obj', 'list', 'dict'].includes(node.kind)) { g.removeAttribute('data-path'); g.append(field(node, [key], key)); return g; }
  if (v === undefined || v === null) {
    g.append(h('div', { class: 'ghead' }, title, h('button', { class: 'ab small', onclick: () => { setIn([key], node.kind === 'list' ? [] : {}); drawSection(); } }, ico('plus', 16), 'Add')),
      h('p', { class: 'empty' }, node.optional ? 'Not set: the default applies.' : 'Missing: this section is needed.'));
    return g;
  }
  g.append(h('div', { class: 'ghead' }, title, node.optional ? h('button', { class: 'ab small ghost', onclick: () => { setIn([key], undefined); drawSection(); } }, ico('trash-2', 16), 'Remove') : null));
  g.append(fieldBody(node, [key]));
  return g;
}
/** The editor for a value at `p` (its node from the schema). */
function fieldBody(node, p) {
  const v = getIn(S.work, p);
  if (node.kind === 'obj') {
    const simple = [], nested = [];
    for (const [k, n] of Object.entries(node.fields)) (['obj', 'list', 'dict'].includes(n.kind) ? nested : simple).push(field(n, [...p, k], k));
    return h('div', { class: 'form' }, simple.length ? h('div', { class: 'fields' }, simple) : null, ...nested);
  }
  if (node.kind === 'list') return listBody(node, p, v);
  if (node.kind === 'dict') return dictBody(node, p, v);
  return field(node, p, String(p.at(-1)));
}
function field(node, p, name) {
  const ps = pathStr(p), v = getIn(S.work, p);
  if (['obj', 'list', 'dict'].includes(node.kind)) {
    const g = h('div', { class: 'group', 'data-path': ps });
    const title = h('div', {}, h('h3', {}, label(name)), h('p', {}, node.doc));
    if (v == null) {
      g.append(h('div', { class: 'ghead' }, title, h('button', { class: 'ab small', onclick: () => { setIn(p, node.kind === 'list' ? [] : {}); drawAgain(); } }, ico('plus', 16), 'Add')));
      return g;
    }
    g.append(h('div', { class: 'ghead' }, title, node.optional ? h('button', { class: 'ab small ghost', onclick: () => { setIn(p, undefined); drawAgain(); } }, ico('trash-2', 16), 'Remove') : null), fieldBody(node, p));
    return g;
  }
  const id = `f-${ps.replace(/[^\w-]/g, '_')}`;
  return h('label', { class: 'f', 'data-path': ps, for: id }, h('span', {}, label(name)), input(node, p, v, id), h('span', { class: 'doc' }, node.doc + (node.def !== undefined && node.kind !== 'bool' ? ` (default ${node.def})` : '')));
}
const label = (k) => { const s = String(k).replace(/_/g, ' '); return s[0].toUpperCase() + s.slice(1); };
function drawAgain() { if (S.view === 'config') drawSection(); else go(S.view); }
/** One input for a plain value. */
function input(node, p, v, id) {
  const opt = (value, text, sel) => h('option', { value, selected: sel }, text);
  if (node.kind === 'bool') {
    return h('select', { id, onchange: (ev) => setIn(p, ev.target.value === '' ? undefined : ev.target.value === 'yes') },
      opt('', node.optional ? `default${node.def !== undefined ? ` (${node.def ? 'yes' : 'no'})` : ''}` : 'choose', v == null), opt('yes', 'Yes', v === true), opt('no', 'No', v === false));
  }
  if (node.kind === 'enum') {
    return h('select', { id, onchange: (ev) => setIn(p, ev.target.value || undefined) },
      opt('', node.optional ? `default${node.def !== undefined ? ` (${node.def})` : ''}` : 'choose', v == null), ...node.values.map((x) => opt(x, x, v === x)));
  }
  if (node.kind === 'num') {
    return h('input', { id, type: 'number', value: v ?? '', min: node.min ?? null, max: node.max ?? null, step: node.int ? '1' : 'any', placeholder: node.def ?? '',
      onchange: (ev) => setIn(p, ev.target.value === '' ? undefined : Number(ev.target.value)) });
  }
  if (node.kind === 'either') {
    // a name, or the full form: typed as text; { ... } or [ ... ] is read as JSON
    const asText = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    return h('input', { id, type: 'text', value: asText, spellcheck: 'false', placeholder: node.a.values ? node.a.values.join(' / ') : 'a name, or {"action": ...} as JSON',
      onchange: (ev) => setIn(p, jsonish(ev.target.value)) });
  }
  if (node.kind === 'any' || node.kind === 'target') {
    const asText = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    return h('input', { id, type: 'text', value: asText, spellcheck: 'false', placeholder: node.kind === 'target' ? 'light.kitchen, or ["a.b", "c.d"]' : 'JSON', onchange: (ev) => setIn(p, jsonish(ev.target.value)) });
  }
  // text, URLs, entity ids (with Home Assistant's entities to pick from), Music Assistant player ids
  const list = node.kind === 'entity' ? entityList(node.domains) : /Music Assistant player/i.test(node.doc) ? playerList() : null;
  return h('input', { id, type: 'text', value: v ?? '', list, spellcheck: 'false', autocomplete: 'off', placeholder: node.def ?? node.hint ?? '',
    onchange: (ev) => setIn(p, ev.target.value.trim() === '' ? undefined : ev.target.value.trim()) });
}
function jsonish(s) {
  s = s.trim();
  if (!s) return undefined;
  if (/^[[{]/.test(s)) { try { return JSON.parse(s); } catch { toast('Not valid JSON: kept as text', true); } }
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : s;
}
/** A <datalist> of Home Assistant entities of these domains (fetched once per domain, read only). */
function entityList(domains = []) {
  const id = `ents-${domains.join('-') || 'all'}`;
  if (!document.getElementById(id)) {
    const dl = h('datalist', { id });
    document.body.append(dl);
    Promise.all(domains.map((d) => S.ents.get(d) ?? (S.ents.set(d, api(`/admin/api/entities?domain=${encodeURIComponent(d)}`)), S.ents.get(d))))
      .then((rs) => dl.replaceChildren(...rs.flatMap((r) => r.entities ?? []).map((e) => h('option', { value: e.id }, e.name || e.id))))
      .catch(() => {});
  }
  return id;
}
function playerList() {
  if (!document.getElementById('ma-players')) {
    const dl = h('datalist', { id: 'ma-players' });
    document.body.append(dl);
    api('/admin/api/players').then((r) => dl.replaceChildren(...(r.players ?? []).map((x) => h('option', { value: x.id }, x.name)))).catch(() => {});
  }
  return 'ma-players';
}
function moveIn(p, i, d) {
  const arr = getIn(S.work, p), j = i + d;
  if (!arr || j < 0 || j >= arr.length) return;
  [arr[i], arr[j]] = [arr[j], arr[i]];
  changed(); drawAgain();
}
function listBody(node, p, arr = []) {
  const of = node.of, items = (arr ?? []).map((x, i) => {
    const ip = [...p, i];
    const body = ['obj', 'list', 'dict'].includes(of.kind) ? h('div', { class: 'group', 'data-path': pathStr(ip) }, fieldBody(of, ip))
      : h('label', { class: 'f', 'data-path': pathStr(ip) }, input(of, ip, x, `f-${pathStr(ip).replace(/[^\w-]/g, '_')}`));
    return h('div', { class: 'item' }, h('div', { class: 'body' }, body), h('div', { class: 'ctl' }, h('span', { class: 'idx' }, `${i + 1}`),
      h('button', { class: 'ab small icon ghost', 'aria-label': `Move ${i + 1} up`, onclick: () => moveIn(p, i, -1) }, ico('arrow-up', 16)),
      h('button', { class: 'ab small icon ghost', 'aria-label': `Move ${i + 1} down`, onclick: () => moveIn(p, i, 1) }, ico('arrow-down', 16)),
      h('button', { class: 'ab small icon ghost', 'aria-label': `Remove ${i + 1}`, onclick: () => { getIn(S.work, p).splice(i, 1); changed(); drawAgain(); } }, ico('trash-2', 16))));
  });
  const full = node.max != null && (arr?.length ?? 0) >= node.max;
  return h('div', { class: 'items' }, items.length ? items : h('p', { class: 'empty' }, 'None yet.'),
    h('div', {}, h('button', { class: 'ab small', disabled: full, onclick: () => {
      const a = getIn(S.work, p) ?? (setIn(p, []), getIn(S.work, p));
      a.push(of.kind === 'obj' ? {} : of.kind === 'list' ? [] : ''); changed(); drawAgain();
    } }, ico('plus', 16), full ? `At most ${node.max}` : 'Add')));
}
function dictBody(node, p, obj = {}) {
  const entries = Object.keys(obj ?? {}).map((k) => {
    const ip = [...p, k];
    const body = ['obj', 'list', 'dict'].includes(node.of.kind) ? h('div', { class: 'group', 'data-path': pathStr(ip) }, h('h3', {}, k), fieldBody(node.of, ip))
      : h('label', { class: 'f', 'data-path': pathStr(ip) }, h('span', {}, k), input(node.of, ip, obj[k], `f-${pathStr(ip).replace(/[^\w-]/g, '_')}`));
    return h('div', { class: 'item' }, h('div', { class: 'body' }, body), h('div', { class: 'ctl' }, h('span', { class: 'idx' }, k),
      h('button', { class: 'ab small icon ghost', 'aria-label': `Remove ${k}`, onclick: () => { delete getIn(S.work, p)[k]; changed(); drawAgain(); } }, ico('trash-2', 16))));
  });
  const name = h('input', { type: 'text', placeholder: node.keyHint ?? 'name', 'aria-label': 'New entry\'s name', spellcheck: 'false' });
  return h('div', { class: 'items' }, entries.length ? entries : h('p', { class: 'empty' }, 'None yet.'),
    h('div', { class: 'inline' }, h('label', { class: 'f' }, name), h('button', { class: 'ab small', onclick: () => {
      const k = name.value.trim(); if (!k) return;
      const o = getIn(S.work, p) ?? (setIn(p, {}), getIn(S.work, p));
      if (!(k in o)) o[k] = node.of.kind === 'obj' ? {} : '';
      changed(); drawAgain();
    } }, ico('plus', 16), 'Add')));
}

// ── Home screen editor with the live preview ─────────────────────────
const ROWS = { tv: ['TV', 'tv'], music: ['Music', 'music'], library: ['Library', 'layout-grid'], lights: ['Lights', 'lightbulb'], cameras: ['Cameras', 'video'], rooms: ['Rooms', 'house'], heating: ['Heating', 'thermometer'] };
const GLYPHS = () => S.cfg.schema.fields.home.fields.rows.of.b.fields.icon.values;
async function viewHome(main) {
  await loadConfig();
  const ed = h('div', { class: 'form', id: 'homeform' });
  const scr = h('div', { class: 'screen', 'data-theme': S.theme }), wrap = h('div', { class: 'pwrap' }, scr);
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Day or night' }, ['night', 'day'].map((t) => h('button', { 'aria-pressed': String(S.theme === t), onclick: (ev) => { S.theme = t; for (const b of seg.children) b.setAttribute('aria-pressed', String(b === ev.currentTarget)); previewSoon(); } }, t === 'night' ? 'Night' : 'Day')));
  const roomSel = h('select', { id: 'proom', 'aria-label': 'Room shown', onchange: (ev) => { S.room = Number(ev.target.value); previewSoon(); } });
  const look = S.cfg.look;
  const jump = h('button', { class: 'ab phone-only', onclick: () => document.getElementById('pvbox')?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }) }, ico('eye', 18), 'Preview');
  main.replaceChildren(head('Home screen', 'The rows below Home\'s hero and the scene buttons, in the order the remote shows them. The preview is this server\'s own drawing of the unsaved config; nothing reaches the remote until you save and the server restarts. The Designer edits the same rows (and scenes, keys and more).', h('span', {}, h('a', { class: 'ab', href: '#designer' }, ico('layout-grid', 18), 'Open the Designer'), jump)),
    h('div', { class: 'problems', id: 'problems', hidden: true }),
    h('div', { class: 'homeed' }, ed,
      h('aside', { class: 'preview', id: 'pvbox', 'aria-label': 'Preview' }, h('div', { class: 'pvctl' }, seg, roomSel),
        h('div', { class: 'frame' }, wrap), h('p', { class: 'note', id: 'pnote' }, `Layout as this server draws it: ${look.native ? 'rows (native)' : 'tiles'}${look.scenes ? ', house scene row' : ''}. The live parts (cover, state lines) need the house and are left plain.`))),
    saveBar());
  S.previewEl = scr;
  fitPreview(wrap, scr);
  drawHomeForm();
  previewSoon(0);
}
/** The remote's 480×800 screen scaled to the width the frame has (336 px on a wide screen, less on a narrow phone). */
let fitObs;
function fitPreview(wrap, scr) {
  fitObs?.disconnect();
  fitObs = new ResizeObserver(() => { const k = wrap.clientWidth / 480; if (k > 0) scr.style.transform = `scale(${k})`; });
  fitObs.observe(wrap);
}
/** home.rows as objects, the config's or (none set) the default rows. */
function currentRows() {
  const rows = S.work.home?.rows ?? S.effective?.rows?.map((r) => r.row) ?? [];
  return rows.map((r) => (typeof r === 'string' ? { row: r, label: null, icon: null } : { row: r.row, label: r.label ?? null, icon: r.icon ?? null }));
}
function setRows(rows) {
  S.work.home ??= {};
  S.work.home.rows = rows.map((r) => (r.label || r.icon ? { row: r.row, ...(r.label ? { label: r.label } : {}), ...(r.icon ? { icon: r.icon } : {}) } : r.row));
  changed();
}
function drawHomeForm() {
  const ed = document.getElementById('homeform');
  const shown = currentRows(), hidden = Object.keys(ROWS).filter((k) => !shown.some((r) => r.row === k));
  const list = [...shown.map((r) => ({ ...r, on: true })), ...hidden.map((k) => ({ row: k, label: null, icon: null, on: false }))];
  const rowEl = (r, i) => h('div', { class: `hrow${r.on ? '' : ' off'}`, 'data-path': r.on ? `home.rows[${i}]` : null },
    h('button', { class: 'ab small icon ghost', 'aria-label': r.on ? `Hide ${ROWS[r.row][0]}` : `Show ${ROWS[r.row][0]}`, 'aria-pressed': String(r.on), onclick: () => {
      const rows = currentRows();
      if (r.on) rows.splice(i, 1); else rows.push({ row: r.row, label: null, icon: null });
      setRows(rows); drawHomeForm();
    } }, ico(r.on ? 'eye' : 'eye-off', 18)),
    Object.assign(ico(ROWS[r.row][1], 20), { className: 'gl' }), h('span', { class: 'name' }, ROWS[r.row][0]),
    h('input', { class: 'lbl', type: 'text', value: r.label ?? '', placeholder: 'Its name on Home', 'aria-label': `${ROWS[r.row][0]}: name on Home`, disabled: !r.on, onchange: (ev) => { const rows = currentRows(); rows[i].label = ev.target.value.trim() || null; setRows(rows); } }),
    h('select', { class: 'ico', 'aria-label': `${ROWS[r.row][0]}: glyph`, disabled: !r.on, onchange: (ev) => { const rows = currentRows(); rows[i].icon = ev.target.value || null; setRows(rows); } },
      h('option', { value: '' }, 'Its own glyph'), ...GLYPHS().map((g) => h('option', { value: g, selected: r.icon === g }, g))),
    h('div', { class: 'moves' },
      h('button', { class: 'ab small icon ghost', 'aria-label': `Move ${ROWS[r.row][0]} up`, disabled: !r.on || i === 0, onclick: () => { const rows = currentRows(); [rows[i - 1], rows[i]] = [rows[i], rows[i - 1]]; setRows(rows); drawHomeForm(); } }, ico('arrow-up', 16)),
      h('button', { class: 'ab small icon ghost', 'aria-label': `Move ${ROWS[r.row][0]} down`, disabled: !r.on || i >= shown.length - 1, onclick: () => { const rows = currentRows(); [rows[i + 1], rows[i]] = [rows[i], rows[i + 1]]; setRows(rows); drawHomeForm(); } }, ico('arrow-down', 16))));
  // the scene row: the top-level one, or a room's own
  const rooms = S.work.rooms ?? null;
  const sp = rooms?.[S.room]?.home_scene_row ? ['rooms', S.room, 'home_scene_row'] : ['home_scene_row']; // a room's own row, else the shared one
  const row = getIn(S.work, sp) ?? [];
  const eff = S.effective?.rooms?.[S.room] ?? S.effective?.rooms?.[0];
  const choices = [...(S.effective?.house_scenes ?? []).map((x) => ({ k: x.key, name: `${x.name} (house scene)` })), ...(eff?.scenes ?? []).map((x) => ({ k: x.id, name: `${x.name} (lighting scene)` }))];
  const nameOf = (k) => choices.find((c) => c.k === k)?.name ?? k;
  const add = h('select', { 'aria-label': 'Add a scene to the row', disabled: row.length >= 4 || !choices.length, onchange: (ev) => { if (!ev.target.value) return; const a = getIn(S.work, sp) ?? []; a.push(ev.target.value); setIn(sp, a); drawHomeForm(); } },
    h('option', { value: '' }, row.length >= 4 ? 'The row is full (4)' : choices.length ? 'Add a scene…' : 'No scenes in the config'), ...choices.filter((c) => !row.includes(c.k)).map((c) => h('option', { value: c.k }, c.name)));
  const roomSel = document.getElementById('proom');
  if (roomSel) roomSel.replaceChildren(...(S.effective?.rooms ?? []).map((r, i) => h('option', { value: i, selected: i === S.room }, r.name)));
  if (roomSel) roomSel.hidden = (S.effective?.rooms?.length ?? 1) < 2;
  ed.replaceChildren(
    h('section', { class: 'group', 'data-path': 'home.rows' }, h('div', { class: 'ghead' }, h('div', {}, h('h3', {}, 'Rows'), h('p', {}, 'Up to five, below the hero. A row the house has nothing for is refused when you save (the problems say which).'))),
      h('div', { class: 'rowlist' }, list.map(rowEl)),
      S.work.home?.rows ? h('div', {}, h('button', { class: 'ab small ghost', onclick: () => { delete S.work.home.rows; changed(); drawHomeForm(); } }, ico('rotate-ccw', 16), 'Back to the default rows')) : h('p', { class: 'doc muted' }, 'Default rows: every part this house has, in the usual order.')),
    h('section', { class: 'group', 'data-path': pathStr(sp) }, h('div', { class: 'ghead' }, h('div', {}, h('h3', {}, `Scene row${sp[0] === 'rooms' ? ` · ${rooms[S.room].name}` : ''}`),
      h('p', {}, S.cfg.look.scenes ? 'The four buttons under the rows: house scenes or lighting scenes, in this order. Empty = no scene row.' : 'This server draws Home without the `scenes` option word: the scene places are the room\'s lighting scenes and All off. The list below is used once `native` and `scenes` are on.'))),
      h('div', { class: 'items' }, row.length ? row.map((k, i) => h('div', { class: 'hrow srow' },
        h('span', { class: 'num muted' }, String(i + 1)), Object.assign(ico('sparkles', 18), { className: 'gl' }), h('span', { class: 'name' }, nameOf(k)),
        h('div', { class: 'moves' },
          h('button', { class: 'ab small icon ghost', 'aria-label': `Move ${nameOf(k)} left`, disabled: i === 0, onclick: () => { const a = getIn(S.work, sp); [a[i - 1], a[i]] = [a[i], a[i - 1]]; changed(); drawHomeForm(); } }, ico('arrow-up', 16)),
          h('button', { class: 'ab small icon ghost', 'aria-label': `Move ${nameOf(k)} right`, disabled: i === row.length - 1, onclick: () => { const a = getIn(S.work, sp); [a[i + 1], a[i]] = [a[i], a[i + 1]]; changed(); drawHomeForm(); } }, ico('arrow-down', 16)),
          h('button', { class: 'ab small icon ghost', 'aria-label': `Remove ${nameOf(k)}`, onclick: () => { const a = getIn(S.work, sp); a.splice(i, 1); changed(); drawHomeForm(); } }, ico('trash-2', 16))))) : h('p', { class: 'empty' }, 'No scene row.'),
      h('label', { class: 'f' }, add))));
  showProblems();
}
let previewT, previewSeq = 0;
function previewSoon(ms = 300) {
  clearTimeout(previewT);
  previewT = setTimeout(async () => {
    const scr = S.previewEl; if (!scr) return;
    const my = ++previewSeq;
    scr.classList.add('wait');
    const r = await api('/admin/api/preview', { config: S.work, theme: S.theme, room: S.room }).catch((e) => ({ ok: false, problems: [{ path: '', message: e.message }] }));
    if (my !== previewSeq) return;
    scr.classList.remove('wait');
    const note = document.getElementById('pnote');
    if (!r.ok) { if (note) note.textContent = `No preview while the config has problems (${(r.problems ?? []).length}).`; return; }
    if (note) note.textContent = `Layout as this server draws it: ${r.model.plan.look === 'native' ? 'rows (native)' : 'tiles'}${S.cfg.look.scenes ? ', house scene row' : ''}. The live parts (cover, state lines) need the house and are left plain.`;
    drawPreview(scr, r.model);
  }, ms);
}
function drawPreview(scr, m) {
  scr.dataset.theme = m.theme;
  scr.style.background = m.bg;
  const layer = h('div', { class: 'layer' });
  // the simulator's renderer; nothing in the plan can be pressed or loads a picture
  renderEls(m.els, layer, { svg: (n, c, z) => iconSvg(S.simIcons, n, c, z), setImg: () => {}, wirePress: (el) => { el.style.pointerEvents = 'none'; el.tabIndex = -1; } });
  scr.replaceChildren(h('div', { class: 'bar0' }, h('span', {}, 'NEEO'), h('span', { class: 'num' }, '100%')), layer);
}

// ── Pairing ──────────────────────────────────────────────────────────
async function viewPair(main) {
  const st = await api('/admin/api/status');
  const brain = h('input', { type: 'text', id: 'brainip', value: st.brain?.brainIp ?? '', placeholder: '192.168.1.30', inputmode: 'decimal', spellcheck: 'false' });
  const server = h('input', { type: 'text', id: 'serverip', value: st.publicHost ?? '', placeholder: '192.168.1.20', inputmode: 'decimal', spellcheck: 'false' });
  const result = h('p', { class: 'result', role: 'status' });
  const send = h('button', { class: 'ab primary', onclick: async () => {
    send.disabled = true; result.className = 'result'; result.textContent = 'Asking the brain…';
    const r = await api('/admin/api/pair', { brainIp: brain.value.trim(), serverIp: server.value.trim() });
    send.disabled = false;
    if (r.ok) { result.className = 'result good'; result.textContent = `The brain took it (${r.answer}). It now gives this server's address to the remote when the remote pairs.`; showSave(); }
    else { result.className = 'result bad'; result.textContent = r.error ?? `The brain did not take it (${r.status || 'no answer'}: ${r.answer}). Just after the brain starts it answers 502 for about 45 s: wait and send again.`; }
  } }, ico('radio-tower', 18), 'Send to the brain');
  // review round 2, item 5: this server reads brain.ip at start; without it (or with another address) the remote gets 503
  const saveRow = h('div', { class: 'saverow', 'aria-live': 'polite' });
  const showSave = () => {
    const typed = brain.value.trim();
    if (!typed || typed === (st.brain?.brainIp ?? '')) { saveRow.replaceChildren(); return; }
    saveRow.replaceChildren(h('p', { class: 'result bad' }, st.brain?.brainIp ? `This server's config says the brain is ${st.brain.brainIp}, not ${typed}.` : 'This server does not know the brain\'s address yet (config brain.ip): until it does, the remote gets 503 from it.'),
      h('button', { class: 'ab primary', onclick: async () => {
        const r = await api('/admin/api/brain-ip', { ip: typed });
        if (!r.ok) { toast(r.error ?? 'not saved', true); return; }
        st.brain = { ...(st.brain ?? {}), brainIp: typed };
        saveRow.replaceChildren(h('p', { class: 'result good' }, r.supervised ? 'Saved as brain.ip. The server must restart to use it.' : 'Saved as brain.ip. Restart the server to use it.'),
          r.supervised ? h('button', { class: 'ab primary', onclick: restart }, ico('rotate-ccw', 18), 'Restart to apply') : null);
      } }, 'Save as brain.ip'));
  };
  brain.addEventListener('input', showSave);
  setTimeout(showSave, 0);
  const seen = h('div', { class: 'seen', 'aria-live': 'polite' });
  const step = (title, ...body) => h('section', { class: 'card step' }, h('h3', {}, title), ...body);
  main.replaceChildren(head('Pair a remote', 'The remote learns its server\'s address only when it pairs with a brain over the radio. These steps point it at this server. The button in step 2 is the only thing on this page that contacts a brain, and only when you press it.'),
    h('div', { class: 'steps' },
      step('Before you start', h('ul', {},
        h('li', {}, 'The NEEO brain is plugged in, on the same network as this server, and the remote was paired with it once.'),
        h('li', {}, 'This server answers the remote on port 3000 (HTTP) and 3201 (UDP); a firewall must let them through.'),
        h('li', {}, 'Tested with firmware 0.53.8.'))),
      step('Tell the brain about this server',
        h('div', { class: 'inline' },
          h('label', { class: 'f', for: 'brainip' }, h('span', {}, 'The brain\'s IP address'), brain),
          h('label', { class: 'f', for: 'serverip' }, h('span', {}, 'This server\'s IP address'), server), send),
        result, saveRow,
        h('p', { class: 'muted', style: 'font-size:13px' }, 'It sends overrideBrainHost to the brain; the brain answers WITH_GREAT_POWER_COMES_GREAT_RESPONSIBILITY. To undo it later, send the brain its own address.')),
      step('Make the remote pair again', h('ol', {},
        h('li', {}, 'Stop any other server that answers this remote, or unplug the brain, and press keys on the remote until it says it is reconnecting.'),
        h('li', {}, 'Plug the brain back in and wait about a minute, until it answers again.'),
        h('li', {}, 'Send the address again with the button above: the brain forgets it when it restarts (and after every brain restart).'),
        h('li', {}, 'On the remote, open the "can\'t communicate with brain" screen (tap a tile on the cached home screen) and choose CHANGE BRAIN.'),
        h('li', {}, 'Press the brain\'s top button for about a second, then choose PAIR on the remote, holding it next to the brain.'))),
      step('Watch for the remote', h('p', { class: 'muted' }, 'Requests from anything but this machine, newest first. The remote is pointed here once it asks for gui_xml.'), seen),
      step('After pairing', h('ul', {},
        h('li', {}, 'On its first start against the brain this server keeps the brain\'s interface files; after that the brain is only needed to pair again.'),
        h('li', {}, `Now: ${st.brain?.standalone ? 'standalone (no brain needed)' : 'relaying through the brain'}. To show our screens or go standalone, use the Mode card on Status.`)))));
  const draw = async () => {
    const s = await api('/admin/api/status');
    const list = s.brain?.seen ?? [];
    const hit = list.find((x) => x.what === 'gui_xml' || x.what === 'guidata');
    seen.replaceChildren(
      hit ? h('p', { class: 'okline' }, ico('circle-check', 18), `Remote seen at ${clock(hit.at)} from ${hit.ip}. Next: choose "Our screens" on the Status page's Mode card.`) : h('p', { class: 'muted' }, 'Nothing has asked for this server\'s screens yet.'),
      ...list.slice(0, 8).map((x) => h('div', { class: 'line' }, h('span', { class: 'num muted' }, clock(x.at)), h('span', { class: 'num' }, x.ip), h('span', {}, `${x.what}${x.n > 1 ? ` ×${x.n}` : ''}`))));
  };
  await draw();
  S.timers.push(setInterval(() => draw().catch(() => {}), 2000));
}

// ── Log ──────────────────────────────────────────────────────────────
async function viewLogs(main) {
  let lines = 300, follow = true;
  const pre = h('pre', { class: 'log', tabindex: '0', 'aria-label': 'The remote log' });
  const info = h('p', { class: 'muted', style: 'font-size:13px' });
  const draw = async () => {
    const r = await api(`/admin/api/logs?lines=${lines}`);
    // one block per line, so a wrapped line hangs under its own time on a narrow screen
    pre.replaceChildren(...(r.lines ?? []).map((l) => { const m = /^(\S+Z) (.*)$/.exec(l); return h('span', { class: 'ln' }, ...(m ? [h('span', { class: 't' }, m[1].slice(11, 19)), ` ${m[2]}`] : [l]), '\n'); }));
    info.textContent = r.missing ? 'No log yet (data/brain/remote.log).' : `${(r.lines ?? []).length} lines${r.left ? `, ${r.left} left out (they held XML)` : ''}. Airkeys and secrets are hidden.`;
    if (follow) pre.scrollTop = pre.scrollHeight;
  };
  const sel = h('select', { 'aria-label': 'How many lines', onchange: (ev) => { lines = Number(ev.target.value); draw(); } }, [100, 300, 1000].map((n) => h('option', { value: n, selected: n === lines }, `${n} lines`)));
  main.replaceChildren(head('Log', 'The end of data/brain/remote.log: what the remote asked for and what the server did.', sel,
    h('label', { class: 'switch follow' }, h('span', {}, 'Follow'), h('input', { type: 'checkbox', role: 'switch', checked: true, onchange: (ev) => { follow = ev.target.checked; } })),
    h('button', { class: 'ab refresh', 'aria-label': 'Refresh', onclick: draw }, ico('refresh-cw', 18), h('span', { class: 'txt' }, 'Refresh'))), info, pre);
  await draw();
  S.timers.push(setInterval(() => { if (follow) draw().catch(() => {}); }, 4000));
}

window.addEventListener('hashchange', () => { const v = location.hash.slice(1); if (v && v !== S.view && document.getElementById('main')) go(v); });
window.addEventListener('beforeunload', (ev) => { if (S.work && dirty()) { ev.preventDefault(); ev.returnValue = ''; } });
boot().catch((e) => { app.replaceChildren(h('p', { class: 'boot' }, `Could not start: ${e.message}`)); });
