// The viewer's own session (the setup page's /admin/viewer/, docs/KNOWLEDGE.md §13): a browser page that draws what
// this server sends the remote, from the same gui_xml and the same screen code, without moving the real remote's state.
//
// Isolation. src/ui.js keeps one remote's session in module state (S: the screen it is on, the way back, pages, the
// item open, what it holds, the theme it was given). The viewer gets a second, private instance of ui.js and of the two
// modules that keep per-remote state beside it (nowplaying.js: the optimistic play state and the action runner;
// ui/home.js), loaded with a ?neeoviewer=<n> query by a resolve hook (node:module registerHooks, Node 22.15+). The
// house modules (config, ha, controller, Music Assistant, Apple TV, cards) stay shared: the viewer sees the same house.
// So the viewer's keys, pages and jumps are its own, and ui.js is not changed.
//
// Dry run. The viewer instance's actions go through its own exec(), with ui.js's dry hook set: every controller action
// is collected and described (explain.js), none is run. A call with live = true clears the hook for the duration of
// that one synchronous call, so its exec() runs the action as the remote's would (a deferred send, e.g. a held volume
// key's, stays dry). A few actions change shared things outside exec() (the brain radio and dock switches, Settings' rows, the room,
// the doorbell alert, the POWER-held crash-guard note): in dry run they are refused and described instead, and the
// files of data/brain/ an action could write are put back as they were.
//
// What the viewer sees comes from the viewer instance: its uiGuidata() (the remote's own path: jumps, popups' values)
// and a peek at its current screen (the same <screenContent> the remote gets, with the values filled in).
import module from 'node:module';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { bus, door } from '../controller.js';
import { ROOMS, HOME, HAS } from '../config.js';
import { atvNow } from '../screens.js';
import { explain } from './explain.js';

const MARK = 'neeoviewer';
const SRC = new URL('../', import.meta.url).href;
const COPIED = new Set(['ui.js', 'nowplaying.js', 'ui/home.js']);
let hooked = false;
/** The resolve hook: inside a ?neeoviewer=<n> module, ui.js, nowplaying.js and ui/home.js resolve to their own copy. */
function hook() {
  if (hooked) return true;
  if (typeof module.registerHooks !== 'function') return false;
  module.registerHooks({
    resolve(spec, ctx, next) {
      const r = next(spec, ctx), parent = ctx.parentURL ?? '', q = parent.indexOf(`?${MARK}=`);
      if (q < 0 || !r.url.startsWith(SRC)) return r;
      const file = r.url.split('?')[0];
      return COPIED.has(file.slice(SRC.length)) ? { ...r, url: `${file}${parent.slice(q)}`, shortCircuit: true } : r;
    }
  });
  hooked = true;
  return true;
}

// data/brain files an action of ui.js can write outside exec(): put back after a dry action
const GUARDED = ['search-recent.json', 'radio', 'dock-awake', 'dock-mode', 'dock-screen-hold', 'live-preset', 'theme-choice', 'fw-auto-confirmed', 'reload-now', 'theme-last', 'held-pictures.json'];
const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/**
 * deps: gui(ui) -> our gui_xml as the remote would get it now, built by the given ui.js instance (brain.js viewerGui), dataDir (URL of data/),
 *       log(line) (optional: the server's log for live actions), now()
 */
export async function createViewerSession(deps) {
  if (!hook()) throw new Error(`the viewer needs Node 22.15 or newer (module.registerHooks); this is ${process.version}`);
  const brainDir = new URL('brain/', deps.dataDir);
  let gen = 0, vui = null, vnp = null, added = [];
  const lines = []; // the viewer's log: { at, kind, text }
  let seq = 0;
  const note = (kind, text) => { lines.push({ n: ++seq, at: Date.now(), kind, text: String(text).slice(0, 400) }); if (lines.length > 300) lines.splice(0, lines.length - 300); };
  let seenLine = 0;
  const pushSeen = new Set();

  /** A fresh viewer instance (and its bus listeners in place of the last one's). */
  async function load() {
    const before = Object.fromEntries(['popup', 'doorPerson', 'toast', 'change', 'room'].map((e) => [e, bus.listeners(e)]));
    for (const [e, f] of added) bus.off(e, f);
    gen++;
    vui = await import(`${SRC}ui.js?${MARK}=${gen}`);
    vnp = await import(`${SRC}nowplaying.js?${MARK}=${gen}`);
    added = Object.entries(before).flatMap(([e, was]) => bus.listeners(e).filter((f) => !was.includes(f)).map((f) => [e, f]));
    vui.setUiLog((l) => note('ui', l));
    vui.setDryHook(collect);
    try { deps.gui(vui); } catch { /* the page asks again (gui()); this builds the instance's twin-action table */ }
    vui.uiReset('viewer');
  }
  let collected = null;
  function collect(a) {
    const text = explain(a);
    if (collected) collected.push({ a, explain: text });
    else note('dry', `${a}: ${text.join(' / ')}`); // a deferred send (a held key's volume) after its action returned
  }
  const themeLast = () => { try { return readFileSync(new URL('theme-last', brainDir), 'utf8').trim() === 'day' ? 'day' : 'night'; } catch { return 'night'; } };
  await load();

  /** The guarded files' contents (null = absent). */
  const snapshot = () => GUARDED.map((f) => { const u = new URL(f, brainDir); try { return [u, readFileSync(u)]; } catch { return [u, null]; } });
  const restore = (snap) => {
    for (const [u, buf] of snap) {
      let now = null; try { now = readFileSync(u); } catch { /* absent */ }
      if (buf === null ? now === null : now && buf.equals(now)) continue;
      if (buf === null) rmSync(u, { force: true }); else writeBack(u, buf);
    }
  };

  /** The reason a dry action is not passed to the viewer instance (it would change something shared), or null. */
  function refused(id) {
    const [head, verb] = id.split('.');
    if (id === 'zzpwlong') return 'POWER held: the remote shows its power-off question (the crash guard is not told)';
    if (head === 'zzfw') return verb === 'radio' ? 'would switch the brain radio and reload the remote' : verb === 'dock' ? 'would switch "dock awake" and reload the remote' : 'would ping the remote';
    // 23 Dec: Settings (src/ui/settings.js): each row changes the real remote's settings (or the alerts, or confirms a
    // firmware install)
    if (head === 'zzset') return `would change the remote's ${['', 'dock mode', 'brain radio', 'camera picture', 'theme', 'firmware install', 'problems', ''][Number(id.split('.')[2])] || 'settings'} (Settings)`;
    if (head === 'zzrm' && verb === 'ok') return `would make ${ROOMS[Number(id.split('.')[2])]?.name ?? 'that room'} the remote's room`;
    if (id === 'zzh.chu' || id === 'zzh.chd') {
      const np = vnp.npState(), tv = atvNow();
      if (!(tv.on && (np.tv || !np.playing)) && (HOME.ch === 'rooms' || !HAS.music) && ROOMS.length > 1) return `would switch the remote to the ${id === 'zzh.chu' ? 'next' : 'previous'} room`;
    }
    return null;
  }

  return {
    get generation() { return gen; },
    /** The page (re)starts: a fresh session; a new instance when the remote's theme has changed since. */
    async reset() {
      if (vui.uiTheme().name !== themeLast()) await load();
      vui.uiReset('viewer');
      pushSeen.clear();
      note('viewer', 'session reset: Home, nothing pressed');
      return { ok: true };
    },
    gui() {
      const xml = deps.gui(vui);
      if (!xml) throw new Error('no gui_xml: there is no brain gui_xml on this machine yet. Pair the remote (Pair page), save brain.ip and restart, then run the remote once in "Our screens" (Status > Mode): the brain\'s interface is captured then. Or ours did not build from it (see the server log)');
      return { xml, theme: vui.uiTheme().name };
    },
    /** One TriggerAction id from the page. live: run it for real (one call). */
    action(id, live = false) {
      id = String(id ?? '');
      if (!/^zz[a-z0-9.]{0,120}$/i.test(id)) return { ok: false, id, error: 'not one of our actions' };
      const out = { ok: true, id, live: !!live, sent: [], note: null };
      if (!/^zz(on|poke)\b/.test(id)) {
        const why = id === 'zzpwlong' || !live ? refused(id) : null;
        if (why) { out.note = why; out.refused = true; note(live ? 'live' : 'dry', `${id}: not sent: ${why}`); return out; }
      }
      const snap = live ? null : snapshot();
      const doorWas = door.popupUntil;
      collected = [];
      if (live) vui.setDryHook(null);
      try { vui.uiAction(id); }
      catch (e) { out.ok = false; out.error = e.message; }
      finally {
        if (live) vui.setDryHook(collect);
        out.sent = collected; collected = null;
        if (!live) { door.popupUntil = doorWas; restore(snap); }
      }
      if (live) { for (const s of out.sent) note('live', `${id}: ${s.a}`); deps.log?.(`viewer: live action ${id}`); }
      else if (out.sent.length) for (const s of out.sent) note('dry', `${id}: would ${s.explain.join(' / ')}`);
      else if (!/^zz(on|poke)\b/.test(id)) note('dry', `${id}: no house call`);
      // in live mode the server may still be dry as a whole (NEEO_DRYRUN, ui-options dryrun): its exec logs then
      if (live && out.sent.length === 0 && /^zz(?!on|poke)/.test(id)) out.note = 'sent; no house call came of it (or the server itself is in dry run)';
      return out;
    },
    /** The remote's poll, for the viewer's session: what its screen shows now, the jumps the server asks for, values. */
    poll() {
      const full = vui.uiGuidata();
      const push = [];
      for (const m of full.matchAll(/<pushAction actionID="([^"]*)" callback="([^"]*)"\s*\/>/g)) {
        const cb = unesc(m[2]);
        if (/^TriggerAction\('zzpoke'\)$/.test(cb) || pushSeen.has(m[1])) continue;
        pushSeen.add(m[1]); if (pushSeen.size > 200) pushSeen.delete(pushSeen.values().next().value);
        push.push(cb);
      }
      const els = {};
      // a picture value is sent first as kp.<key> (the remote preloads it, then reports it): the page loads it itself
      for (const m of full.matchAll(/<element key="([^"]+)"(?: type="[^"]*")?>([^<]*)<\/element>/g)) els[m[1].replace(/^kp\./, '')] = unesc(m[2]);
      const cur = vui.uiCurrent();
      let content = '', error = null;
      if (vui.screenNames().includes(cur)) { try { content = vui.uiGuidata({ peek: cur }); } catch (e) { error = e.message; } }
      const log = lines.filter((l) => l.n > seenLine);
      if (log.length) seenLine = log[log.length - 1].n;
      return { cur, stack: vui.uiStack(), content, els, push, log, error, theme: vui.uiTheme().name };
    },
    /** The whole log (a page that has just opened). */
    log: () => { seenLine = seq; return lines.slice(); },
    /** Tests: the viewer instance itself. */
    get ui() { return vui; },
    get np() { return vnp; }
  };
}

/** A file written back as it was (sync: nothing runs in between). */
function writeBack(u, buf) {
  const tmp = new URL(`${u.href}.viewer-tmp`);
  try { writeFileSync(tmp, buf, { mode: 0o600 }); renameSync(tmp, u); } catch { /* best effort: only a record */ }
}
