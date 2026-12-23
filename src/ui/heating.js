// The Heating screen (23 Dec; Home's row `heating`, config `heating`). One row a zone (a Home Assistant climate entity),
// five a page (CH+ / CH-, or DOWN past the last row, as the music lists): the zone's card (OK: its next mode, heat ->
// auto -> off, of those it supports), its target, the room's temperature and what it is doing, and - / + (LEFT / RIGHT)
// for the target in its step. A step shows at once; the call to Home Assistant goes 1.2 s after the last step of a
// zone, so a held arrow is one call (evohome and the like are cloud services with rate limits).
// The rows are fixed places (gui_xml is sent once); texts and the on-bar are variables, so a step sends values only.
// What it draws with is ui.js's, handed in by heatingScreen(k), as Home's (src/ui/home.js).
import { ha } from '../ha.js';
import { TYPE } from '../theme.js';
import { createClimate, fmtTemp } from '../climate.js';
import { HEATING } from '../config.js';

export const HEAT_PER = 5;
const SEND_AFTER_MS = 1200;

export function heatingScreen(k) {
  const { HL, P, A, T, TA, GO, S, gb, ib, nt, tx, hf, mark, stepBtn, foot, block, HA_OFF, withNative, overText, pageOf, pagerHint, keyHint, VOLKEYS, pageKeys, pageEdges, grid, exec, throttle, say, logger } = k;
  // (ha.states is replaced on every connect: read through ha each time)
  const C = k.climate ?? createClimate({ cfg: HEATING, states: { get: (id) => ha.states.get(id), [Symbol.iterator]: () => ha.states[Symbol.iterator]() } });
  const ROWS = grid(HEAT_PER, 1, P, 8, 448, 104, 0, 12);
  const VX = 200, VW = 88;
  const text = (x, y, w, h, s, font, color, align = 'Center') => (withNative() ? nt(x, y, w, h, s, font, color, align) : tx(x, y, w, h, s, font, color, align));

  /** The zones of the page on show, with the page: { rows: [view], pg, total, n }. */
  function page() {
    const zs = C.zones(), { pg, total } = pageOf('heat', zs.length, HEAT_PER);
    return { rows: zs.slice(pg * HEAT_PER, pg * HEAT_PER + HEAT_PER).map((z) => C.view(z)), pg, total, n: zs.length };
  }

  const screen = {
    title: 'Heating', parent: ['home', HL.stopOf('heating')], start: 0,
    stops: ROWS.map((r, i) => ({ ...r, ok: TA(`zzht.ok.${i}`), left: TA(`zzht.sd.${i}`), right: TA(`zzht.su.${i}`), repeat: true })),
    keys: { ...VOLKEYS, ...pageKeys('ht') }, edges: pageEdges('ht'), slide: 'ht',
    live() {
      const c = T(), els = [], off = !ha.connected, first = ROWS[0];
      if (off) return [block(first.x, first.y, first.w, first.h, ...HA_OFF, GO('zhome', -1)), foot()];
      const { rows, pg, total, n } = page();
      if (!n) return [block(first.x, first.y, first.w, first.h, 'sun', 'No heating found', 'Home Assistant has no climate entities', GO('zhome', -1)), foot()];
      rows.forEach((v, i) => {
        const r = ROWS[i], ok = TA(`zzht.ok.${i}`);
        // the card: the glyph over the zone's name; its colours never change, so a page turn is the only rebuild
        if (withNative()) els.push(gb(r.x, r.y, 176, overText() ? r.h : 92, 'sun', ok, { fg: v.ok ? c.ink1 : c.ink2, bg: c.surface, text: v.name, tfont: 'geist18', vp: 6 }));
        else els.push(ib(r.x, r.y, 176, r.h, [{ o: 'i', n: 'sun', x: 16, y: 18, z: 28, c: v.ok ? c.ink1 : c.ink2 }, { o: 't', x: 16, y: 80, w: 148, s: v.name, z: TYPE.s, wt: 600, c: c.ink0 }], ok, { bg: c.surface, st: c.surface, r: 18 }));
        // the amber bar under the card: calling for heat (hvac_action, or below its target when the entity gives none)
        els.push(mark(r.x + 88, r.y + (overText() ? r.h - 16 : 96), v.ok && v.heating, overText() ? c.surface : undefined));
        if (!v.ok) { els.push(text(VX, r.y + 40, 248, 24, 'Unavailable', hf('small'), c.ink2, 'Left')); return; }
        // the target (or, for one without a target, its mode), the room's temperature, what it is doing
        const big = v.mode === 'off' ? 'Off' : v.canTarget ? fmtTemp(v.target) : C.MODE_WORD[v.mode] ?? v.mode ?? '';
        els.push(text(VX, r.y + 10, VW, 36, big, hf('normal'), c.ink0),
          text(VX, r.y + 48, VW, 22, v.current == null ? '' : `Now ${fmtTemp(v.current)}`, hf('small'), c.ink1),
          text(VX, r.y + 72, VW, 22, v.mode === 'off' ? '' : v.line, hf('small'), c.ink2));
        if (v.canTarget) els.push(stepBtn(296, r.y, r.h, 'minus', TA(`zzht.sd.${i}`)), stepBtn(384, r.y, r.h, 'plus', TA(`zzht.su.${i}`)));
      });
      els.push(foot(keyHint(pagerHint(pg, total, 'Left and right: target'), 'OK: mode')));
      return els;
    }
  };

  // a step is shown at once and sent once the arrows rest (one call for a held key)
  const pending = new Map(); // id -> timer
  function sendSoon(id, t) {
    clearTimeout(pending.get(id));
    const timer = setTimeout(() => { pending.delete(id); exec(`climate.temp:${id}:${t}`); }, SEND_AFTER_MS);
    timer.unref?.();
    pending.set(id, timer);
  }

  /** zzht.<verb>.<row>: ok (next mode), su / sd (target up / down), pgn / pgp (page). */
  function action(verb, n) {
    if (verb === 'pgn' || verb === 'pgp') { S.page.heat = (S.page.heat ?? 0) + (verb === 'pgn' ? 1 : -1); return true; }
    const { rows } = page(), v = rows[n];
    if (!v) return true;
    if (verb === 'ok') {
      if (!throttle(`ht.mode.${v.id}`, 1500)) return true;
      const m = C.nextMode(v.id);
      if (!m) { say(v.ok ? `${v.name}: no other mode` : `${v.name} is unavailable`); return true; }
      exec(`climate.mode:${v.id}:${m}`); say(`${v.name}: ${C.MODE_WORD[m] ?? m}`);
      return true;
    }
    if (verb === 'su' || verb === 'sd') {
      if (!throttle(`ht.${v.id}`, 250)) return true;
      const t = C.stepTarget(v.id, verb === 'su' ? 1 : -1);
      if (t == null) { if (v.canTarget) say(`${v.name}: ${verb === 'su' ? 'highest' : 'lowest'} already`); return true; }
      sendSoon(v.id, t);
      return true;
    }
    logger(`unknown heating action ${verb}`);
    return true;
  }

  return { screen, action, count: () => C.zones().length, climate: C };
}
