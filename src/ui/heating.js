// The Heating screen (23 Dec; Home's row `heating`, config `heating`). A zone is a Home Assistant climate entity.
// Two looks, fixed by the config when the server starts (gui_xml is sent once, so the stops never depend on the state):
//  - Room cards (24 Dec, the owner's pick "Big room cards"): a house whose config names 1 to 3 zones gets one large
//    card a room. The card: the thermometer and the room's name, its mode, and a dial (a picture): a 270 degree ring
//    filled up to the room's temperature with a dot at the target, the target large in the middle with the room's
//    temperature under it. Heating: the fill amber, a warm glow and a flame in the dial, an amber bar at the card's
//    left edge; idle: the fill grey; off: the ring alone, "Off", dimmed. - / + (LEFT / RIGHT) either side of the dial.
//  - The list: more zones, or `heating: {}` (every climate entity, known only once Home Assistant answers): five rows a
//    page (CH+ / CH-, or DOWN past the last row, as the music lists): thermometer, name, what it is doing and the
//    room's temperature, the target large, - / +, an amber bar at the left while it calls for heat.
// OK: the zone's next mode (heat -> auto -> off, of those it supports). A step shows at once (a native value in the list;
// in the cards the target's own small picture over the dial, the numbers up to five steps either way sent ahead by
// ahead(), and the dial itself once the step is sent: see "the target's own picture"); the call to Home
// Assistant goes 1.2 s after the last step of a zone, so a held arrow is one call (evohome and the like are cloud
// services with rate limits). What it draws with is ui.js's, handed in by heatingScreen(k), as Home's (src/ui/home.js).
// The icon of heating everywhere (Home's row, the cards, the list): a thermometer. Natively it is the stock
// `smallsymbol` glyph #e032 (redrawn as Lucide's thermometer in the patched firmware; ico28 has none), in pictures
// Lucide's `thermometer`; Lucide's `flame` marks a zone that is heating, in the dial.
import { ha } from '../ha.js';
import { TYPE } from '../theme.js';
import { createClimate, fmtTemp } from '../climate.js';
import { HEATING } from '../config.js';

/** Cards with 1 to 3 configured zones, else the list (five rows a page). */
export const HEAT_CARDS = HEATING.zones && HEATING.zones.length >= 1 && HEATING.zones.length <= 3 ? HEATING.zones.length : 0;
export const HEAT_PER = HEAT_CARDS || 5;
const SEND_AFTER_MS = 1200;
/** The thermometer as a native glyph: the stock small icon font (30 rows: its element must be at least 30 high). */
export const THERMO = { font: 'smallsymbol', code: 'e032' };

export function heatingScreen(k) {
  const { P, A, T, TA, GO, S, mix, gb, ib, ico, nt, tx, hf, stepBtn, foot, block, under, vmark, HA_OFF, withNative, withIcons, overText, pageOf, pagerHint, keyHint, VOLKEYS, pageKeys, pageEdges, grid, exec, throttle, say, logger } = k;
  // (ha.states is replaced on every connect: read through ha each time)
  const C = k.climate ?? createClimate({ cfg: HEATING, states: { get: (id) => ha.states.get(id), [Symbol.iterator]: () => ha.states[Symbol.iterator]() } });
  // the places: cards share the content area (8 to 652) evenly, 12 apart; one card alone is not stretched to the foot
  const CARD_H = { 1: 380, 2: 316, 3: 206 }[HEAT_CARDS];
  const ROWS = HEAT_CARDS ? grid(HEAT_CARDS, 1, P, 8, 448, CARD_H, 0, 12) : grid(HEAT_PER, 1, P, 8, 448, 104, 0, 12);
  const text = (x, y, w, h, s, font, color, align = 'Left') => (withNative() ? nt(x, y, w, h, s, font, color, align) : tx(x, y, w, h, s, font, color, align));

  /** The zones of the page on show, with the page: { rows: [view], pg, total, n }. */
  function page() {
    const zs = C.zones(), { pg, total } = pageOf('heat', zs.length, HEAT_PER);
    return { rows: zs.slice(pg * HEAT_PER, pg * HEAT_PER + HEAT_PER).map((z) => C.view(z)), pg, total, n: zs.length };
  }
  const isOff = (v) => !v.ok || v.mode === 'off';
  const deg = (t) => `${fmtTemp(t)}°`;
  const q565 = (hex) => '#' + [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) & 0xf8).toString(16).padStart(2, '0')).join('');

  /** The thermometer glyph as a button (native), or a picture of it. */
  function thermo(x, y, z, click, fg, bg) {
    const c = T();
    if (withNative()) return gb(x, y, z, z, 'thermometer', click, { fg, afg: fg, bg, abg: bg, r: 4 }); // ico28's from v21, else the stock one (gb)
    if (withIcons()) return ico(x, y, z, z, THERMO.code, click, { font: 'smallsymbol', fg, afg: fg, bg, abg: bg, r: 4 });
    return ib(x, y, z, z, [{ o: 'i', n: 'thermometer', x: (z - 26) / 2, y: (z - 26) / 2, z: 26, c: fg }], click, { bg, abg: bg, r: 4, edge: false });
  }

  // ── the dial (one picture a card) ─────────────────────────────────────────────────────────────────────────────────
  /** The dial's scale: 10 to 30 degrees, wider when the target or the room is outside it. */
  const scale = (v) => {
    const ts = [v.current, isOff(v) ? null : v.target].filter(Number.isFinite);
    return [Math.min(10, ...ts.map((t) => Math.floor(t - 1))), Math.max(30, ...ts.map((t) => Math.ceil(t + 1)))];
  };
  /** The dial's ops, d x d. On a card (`overtext`) its page is the card's colour, else the page's (ib draws it). */
  function dialOps(v, d) {
    const c = T(), s = d / 232, sw = Math.max(8, Math.round(14 * s)), R = d / 2 - sw / 2 - Math.round(6 * s), m = d / 2;
    const off = isOff(v), heat = !off && v.heating, [lo, hi] = scale(v);
    const ang = (t) => 135 + 270 * Math.min(1, Math.max(0, (t - lo) / (hi - lo)));
    const pt = (a) => [m + R * Math.cos((a * Math.PI) / 180), m + R * Math.sin((a * Math.PI) / 180)].map((n) => n.toFixed(1)).join(' ');
    const arc = (a1, a2, col, op = 1) => (a2 - a1 < 0.5 ? '' : `<path d="M${pt(a1)} A${R.toFixed(1)} ${R.toFixed(1)} 0 ${a2 - a1 > 180 ? 1 : 0} 1 ${pt(a2)}" fill="none" stroke="${col}" stroke-width="${sw}" stroke-linecap="round"${op < 1 ? ` opacity="${op}"` : ''}/>`);
    // the card's colour cut to the panel's 5 bits a channel (the value the firmware shows for the card around it), so the
    // `dither` pass leaves it flat: #212021 dithered speckled a lighter square round the dial
    const bg = q565(overText() ? c.surface : c.gradTop), track = mix(bg, c.ink0, off ? 0.07 : 0.11);
    let svg = '';
    // heating: a warm glow inside the ring (one hue, fading to nothing before the picture's edge)
    if (heat) svg += `<defs><radialGradient id="hg" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="${c.amber}" stop-opacity="0.26"/><stop offset="0.75" stop-color="${c.amber}" stop-opacity="0.08"/><stop offset="1" stop-color="${c.amber}" stop-opacity="0"/></radialGradient></defs><circle cx="${m}" cy="${m}" r="${(d / 2).toFixed(1)}" fill="url(#hg)"/>`;
    svg += arc(135, 405, track);
    const cur = Number.isFinite(v.current) ? ang(v.current) : null, tgt = !off && v.canTarget ? ang(v.target) : null;
    if (cur != null) svg += arc(135, cur, off ? mix(bg, c.ink0, 0.22) : heat ? c.amber : c.ink2);
    // heating: the way still to go, faint amber, up to the target
    if (heat && cur != null && tgt != null && tgt > cur) svg += arc(cur, tgt, c.amber, 0.32);
    // the target: a dot on the ring (ink0, ringed in the page colour so it stands off the fill)
    if (tgt != null) { const [x, y] = pt(tgt).split(' '); svg += `<circle cx="${x}" cy="${y}" r="${(sw * 0.78).toFixed(1)}" fill="${c.ink0}" stroke="${bg}" stroke-width="${Math.max(2, Math.round(3 * s))}"/>`; }
    const ops = [{ o: 'r', x: 0, y: 0, w: d, h: d, r: 0, c: bg }, { o: 'svg', s: svg }];
    // the words: the target (Bricolage, large), the state and the room's temperature under it; a flame above while
    // heating. A small dial (three cards) keeps the target and one line.
    const big = d >= 170, zn = Math.round((off || !v.canTarget ? 46 : 58) * s), zw = Math.max(13, Math.round(15 * s)), iw = d * 0.62;
    const main = !v.ok ? '--' : off ? 'Off' : v.canTarget ? deg(v.target) : C.MODE_WORD[v.mode] ?? v.mode ?? '';
    const now = Number.isFinite(v.current) ? `Room ${deg(v.current)}` : '';
    const state = !v.ok ? 'Unavailable' : off ? '' : v.line;
    if (heat) { const z = big ? Math.round(22 * s) : 16; ops.push({ o: 'i', n: 'flame', x: m - z / 2, y: big ? m - Math.round(74 * s) : m - 46, z, c: c.amber, sw: 2.2 }); }
    ops.push({ o: 't', x: m, y: m + Math.round((big ? 20 : 16) * s), w: d * 0.86, s: main, z: zn, wt: 600, f: 'b', c: off ? c.ink2 : c.ink0, a: 'middle' });
    if (big) {
      if (state) ops.push({ o: 't', x: m, y: m + Math.round(50 * s), w: iw, s: state, z: zw, wt: 600, c: heat ? c.amber : c.ink2, a: 'middle' });
      if (now) ops.push({ o: 't', x: m, y: m + Math.round((state ? 72 : 52) * s), w: iw, s: now, z: zw, wt: 500, c: off ? c.ink2 : c.ink1, a: 'middle' });
    } else if (now || state) ops.push({ o: 't', x: m, y: m + Math.round(48 * s), w: iw, s: now || state, z: zw, wt: 500, c: heat ? c.amber : off ? c.ink2 : c.ink1, a: 'middle' });
    return ops;
  }
  /** The card's dial size and place for a card r. */
  const dialAt = (r) => { const d = Math.min(232, r.h - 70); return { d, x: r.x + Math.round((r.w - d) / 2), y: r.y + 60 + Math.round((r.h - 60 - d - 10) / 2) }; };
  const dial = (v, r, click) => { const g = dialAt(r); return ib(g.x, g.y, g.d, g.d, dialOps(v, g.d), click, { page: true, edge: false }); };

  // ── the target's own picture over the dial (24 Dec, "the widget flickers when controlling the temp") ─────────────────
  // Any guidata variable that changes makes the firmware redraw the WHOLE screen (Scope::Set marks the scope changed,
  // 0x0811A8E4; the render 0x081195A0 sees HasChanged and sets the full-redraw global 0x20002280), and a picture the
  // remote does not have yet costs two such answers (the preload's kp. variable, then the switch) and a decode. The
  // dial is 232 x 232 (107 648 B decoded); ahead() sent only one step up and down, and only once the keys had rested
  // 1.5 s, so a held or repeated arrow fetched, decoded and swapped the whole dial on every step (prod log 23 Dec
  // 21:03:40: one new 232 x 232 picture every 250 ms, two answers each).
  // Now a step changes only the number: a small picture (`numAt`, ~168 x 48 at the full size, the 32 768 B class,
  // 500 slots) that lies wholly inside the ring, cut from the very same drawing as the dial (the same ops, moved by a
  // multiple of 4 so the `dither` pattern lines up), so on the remote it is pixel for pixel the dial's own number. The
  // dial itself keeps the view it had when the arrows were first pressed (`frozen`) until the step is sent (1.2 s after
  // the last one): then the ring's dot and the state line follow, once. ahead() sends the numbers NUM_AHEAD steps up and
  // down while the remote is idle, nearest first, so a run of steps is a switch to a picture the remote already has:
  // one answer, nothing to fetch or decode, no new layout.
  /** The number's box inside a dial of size d (dial coordinates): around the target's ink (Bricolage 600 at zn: its top
   *  0.69 zn above the baseline, nothing below it; "88.8°" is 1.21 zn either side of the middle), inside the ring and
   *  its dot. Its top left corner is on a multiple of 4 (the dither's grid); 232: 168 x 46 at (32, 92), 136: 90 x 31. */
  const numBox = (d) => {
    const s = d / 232, sw = Math.max(8, Math.round(14 * s)), R = d / 2 - sw / 2 - Math.round(6 * s), m = d / 2;
    const zn = Math.round(58 * s), base = m + Math.round((d >= 170 ? 20 : 16) * s);
    const y0 = Math.floor((base - Math.ceil(zn * 0.72) - 1) / 4) * 4, y1 = base + 2;
    // the inner edge of the ring less the target's dot (radius sw * 0.78 and its ring), a pixel to spare
    const inner = R - sw * 0.78 - Math.max(2, Math.round(3 * s)) - 1, dy = Math.max(m - y0, y1 - m);
    const half = Math.sqrt(Math.max(0, inner * inner - dy * dy)), x0 = Math.ceil((m - half) / 4) * 4;
    return { x: x0, y: y0, w: Math.floor(m + half) - x0, h: y1 - y0 };
  };
  /** The target's picture for a card r: the dial of `base` (its colours, glow and scale) showing `target`, drawn whole
   *  and cut to numBox (cards.js `cut`: the same pixels as the dial there). */
  const numPic = (base, target, r, click) => {
    const g = dialAt(r), b = numBox(g.d);
    // on a card its native background is the card's colour, so before its picture is there (a first visit) the place
    // shows the dial's middle, not the plain screen colour of a button without one
    const bg = overText() ? T().surface : undefined;
    return ib(g.x + b.x, g.y + b.y, b.w, b.h, dialOps({ ...base, target }, g.d), click, { page: true, edge: false, cut: { x: b.x, y: b.y, w: g.d, h: g.d }, ...(bg ? { bg, abg: bg, r: 0 } : {}) });
  };
  /** zone id -> the view the dial shows while its arrows are in use (until the step is sent) */
  const frozen = new Map();
  const NUM_AHEAD = 5;
  /** The view a card's dial shows: the frozen one, unless the mode or what can be set has changed since. */
  const dialView = (v) => { const f = frozen.get(v.id); return f && f.mode === v.mode && f.canTarget === v.canTarget && f.ok === v.ok ? f : v; };

  // ── a card (1 to 3 zones) ─────────────────────────────────────────────────────────────────────────────────────────
  function cardEls(v, r, i) {
    const c = T(), ok = TA(`zzht.ok.${i}`), ov = overText(), off = isOff(v), g = dialAt(r), cy = g.y + g.d / 2;
    const els = [...under(r.x, r.y, r.w, r.h, ok, 18, c.surface)];
    // the head: thermometer, name (Geist 22), the mode at the right; dimmed when off (a mode change builds it again)
    els.push(thermo(r.x + 14, r.y + 12, 40, ok, off ? c.ink2 : c.ink1, ov ? c.surface : undefined),
      text(r.x + 58, r.y + 18, 250, 30, v.name, hf('normal'), off ? c.ink2 : c.ink0),
      text(r.x + r.w - 150, r.y + 22, 134, 24, !v.ok ? 'Unavailable' : `Mode: ${C.MODE_WORD[v.mode] ?? v.mode ?? '-'}`, hf('small'), c.ink2, 'Right'));
    // calling for heat: an amber bar at the card's left edge, set in place
    els.push(vmark(r.x + 6, Math.round(cy - 40), 80, v.ok && !off && v.heating, ov ? c.surface : undefined));
    // the dial, and over it (later in the layout, so drawn on top) the target alone: a step changes only that
    const dv = dialView(v);
    els.push(dial(dv, r, ok));
    if (v.canTarget && !off) els.push(numPic(dv, v.target, r, ok));
    // the - / + stand on the card: their boxes take its colour (`overtext`), not the plain screen colour
    if (v.canTarget && !off) els.push(stepBtn(r.x + 8, g.y, g.d, 'minus', TA(`zzht.sd.${i}`), ov ? c.surface : undefined), stepBtn(r.x + r.w - 92, g.y, g.d, 'plus', TA(`zzht.su.${i}`), ov ? c.surface : undefined));
    return els;
  }

  // ── a list row (more zones) ───────────────────────────────────────────────────────────────────────────────────────
  function rowEls(v, r, i) {
    const c = T(), ok = TA(`zzht.ok.${i}`), ov = overText(), off = isOff(v), heat = v.ok && !off && v.heating;
    const now = Number.isFinite(v.current) ? `Room ${fmtTemp(v.current)}` : '';
    const line = !v.ok ? 'Unavailable' : [off ? 'Off' : v.line, now].filter(Boolean).join(' - ');
    const big = !v.ok ? '--' : off ? 'Off' : v.canTarget ? fmtTemp(v.target) : C.MODE_WORD[v.mode] ?? v.mode ?? '';
    if (withNative()) {
      const els = [...under(r.x, r.y, r.w, r.h, ok, 18, c.surface),
        thermo(r.x + 16, r.y + 36, 32, ok, off ? c.ink2 : c.ink1, ov ? c.surface : undefined),
        vmark(r.x + 6, r.y + 24, 56, heat, ov ? c.surface : undefined),
        nt(r.x + 54, r.y + 22, 158, 28, v.name, 'geist22', off ? c.ink2 : c.ink0),
        nt(r.x + 54, r.y + 56, 158, 22, line, 'geist15', c.ink1),
        nt(r.x + 212, r.y + 34, 64, 34, big, 'brico28', off ? c.ink2 : c.ink0, 'Center')];
      if (v.canTarget && !off) els.push(stepBtn(r.x + 276, r.y, r.h, 'minus', TA(`zzht.sd.${i}`), ov ? c.surface : undefined), stepBtn(r.x + 360, r.y, r.h, 'plus', TA(`zzht.su.${i}`), ov ? c.surface : undefined));
      return els;
    }
    // without `native`: the row's words are one picture (thermometer, flame while heating, name, line, the target with
    // its degree sign), the amber bar inside it
    const els = [ib(r.x, r.y, 280, r.h, [
      ...(heat ? [{ o: 'r', x: 0, y: 24, w: 4, h: 56, r: 2, c: c.amber }] : []),
      { o: 'i', n: heat ? 'flame' : 'thermometer', x: 16, y: 38, z: 28, c: heat ? c.amber : off ? c.ink2 : c.ink1 },
      { o: 't', x: 56, y: 46, w: 150, s: v.name, z: TYPE.s, wt: 600, c: off ? c.ink2 : c.ink0 },
      { o: 't', x: 56, y: 70, w: 150, s: !v.ok ? line : [off ? 'Off' : v.line, Number.isFinite(v.current) ? `Room ${deg(v.current)}` : ''].filter(Boolean).join(' · '), z: TYPE.xs, c: heat ? c.amber : c.ink2 },
      { o: 't', x: 244, y: 62, w: 76, s: v.canTarget && !off ? `${big}°` : big, z: TYPE.l, wt: 600, f: 'b', c: off ? c.ink2 : c.ink0, a: 'middle' }
    ], ok, { bg: c.surface, st: c.surface, r: 18 })];
    if (v.canTarget && !off) els.push(stepBtn(r.x + 284, r.y, r.h, 'minus', TA(`zzht.sd.${i}`)), stepBtn(r.x + 364, r.y, r.h, 'plus', TA(`zzht.su.${i}`)));
    return els;
  }

  const screen = {
    title: 'Heating', parent: ['home', k.HL.stopOf('heating')], start: 0,
    stops: ROWS.map((r, i) => ({ ...r, ok: TA(`zzht.ok.${i}`), left: TA(`zzht.sd.${i}`), right: TA(`zzht.su.${i}`), repeat: true })),
    keys: { ...VOLKEYS, ...pageKeys('ht') }, edges: pageEdges('ht'), slide: 'ht',
    live() {
      const els = [], first = ROWS[0], blockH = Math.min(first.h, 104);
      if (!ha.connected) return [block(first.x, first.y, first.w, blockH, ...HA_OFF, GO('zhome', -1)), foot()];
      const { rows, pg, total, n } = page();
      if (!n) return [block(first.x, first.y, first.w, blockH, 'thermometer', 'No heating found', 'Home Assistant has no climate entities', GO('zhome', -1)), foot()];
      rows.forEach((v, i) => els.push(...(HEAT_CARDS ? cardEls(v, ROWS[i], i) : rowEls(v, ROWS[i], i))));
      els.push(foot(keyHint(pagerHint(pg, total, 'Left and right: target'), 'OK: mode')));
      return els;
    }
  };

  /** What the cards' next steps will show (image buttons; ui.js sends their pictures ahead, three an answer, while the
   *  remote is idle), nearest first: the target's picture 1 to NUM_AHEAD steps up and down for each card, then the dials
   *  one step up and down (a single press: the dial's own change after it is then on the remote too). The list needs
   *  none: its target is a native value. */
  function ahead() {
    if (!HEAT_CARDS || !ha.connected) return [];
    const nums = [], dials = [];
    const at = (v, n) => Math.min(v.max, Math.max(v.min, Math.round((Math.round(v.target / v.step) + n) * v.step * 100) / 100));
    const rows = page().rows;
    for (let n = 1; n <= NUM_AHEAD; n++) {
      rows.forEach((v, i) => {
        if (!v.canTarget || isOff(v)) return;
        const dv = dialView(v);
        for (const dir of [1, -1]) {
          const t = at(v, dir * n);
          if (t === at(v, dir * (n - 1))) continue; // at the edge already
          nums.push(numPic(dv, t, ROWS[i], TA(`zzht.ok.${i}`)));
          if (n === 1) dials.push(dial({ ...v, target: t }, ROWS[i], TA(`zzht.ok.${i}`)));
        }
      });
    }
    return [...nums.slice(0, 2 * rows.length), ...dials, ...nums.slice(2 * rows.length)];
  }

  // a step is shown at once and sent once the arrows rest (one call for a held key)
  // (and then the dial, frozen while the arrows are in use, shows it too: its dot and its line move once)
  const pending = new Map(); // id -> timer
  function sendSoon(id, t) {
    clearTimeout(pending.get(id));
    const timer = setTimeout(() => { pending.delete(id); frozen.delete(id); exec(`climate.temp:${id}:${t}`); }, SEND_AFTER_MS);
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
      // the first step of a run: the dial keeps what it showed until the step is sent (only the number moves)
      if (HEAT_CARDS && !frozen.has(v.id)) frozen.set(v.id, v);
      sendSoon(v.id, t);
      return true;
    }
    logger(`unknown heating action ${verb}`);
    return true;
  }

  return { screen, action, ahead, count: () => C.zones().length, climate: C, numBox };
}
