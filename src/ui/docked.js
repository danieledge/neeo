// The docked screen (firmware v18, config remote.dock_screen; docs/FIRMWARE-V18.md §5). With v18 the remote's screen
// stays on while it sits on its dock (DOCKED), its brightness from the room light. ui.js moves it here after two
// regular dock polls (~31 s apart) with nobody touching it, and back (to what matters now, as a pick-up) on a key or
// a lift. It shows, by priority: now playing (Music Assistant on the living room, or the Apple TV) with its cover;
// else the clock, the date and the weather (the first weather.* entity of Home Assistant). The doorbell needs nothing
// here: its own alert screen is pushed as always, and with v18 it is seen on the dock without waking the remote.
// It updates with the dock polls (about every 31 s): the clock shows minutes, so it is at most half a minute behind.
// OK or CH goes Home; any key that wakes it also brings it back (dockCheck in ui.js).
// 23 Dec, later (the owner, photo of it on the charger: "make it look nicer, remove the border"): a bedside clock. No header,
// no back arrow, no focus frame (the screen is `bare` and has no stops: OK is a key of the screen). The time is a
// picture (Bricolage, 150 px: the native faces stop at 28), the date under it natively, the weather a small picture
// (icon, temperature, word) that changes only with the weather. Music: the cover large, the title, artist and album
// under it, the time small above. The clock's picture for the next minute is sent ahead (ui.js aheadPics), so the
// minute changes with nothing to fetch: one small picture a minute.
import { ha } from '../ha.js';
import { textWidth } from '../cards.js';
import { TIMEZONE, REMOTE } from '../config.js';
import { lf } from '../timefmt.js';

export const DOCK_IDLE = 90_000;            // untouched this long, and two dock-like gaps: the docked screen
export const DOCK_GAP_MIN = 25_000, DOCK_GAP_MAX = 45_000;   // DOCKED polls every ~31 s (the stock re-arm)
export const WOKE_GAP = 20_000;             // on the docked screen, a poll sooner than this: woken by a key or a lift

/** The weather now from `only` (an entity id) or else the first weather.* entity: "7°, cloudy", or ''. */
export function weatherLine(states, only = null) {
  for (const [id, s] of states ?? []) {
    if (!id.startsWith('weather.') || (only && id !== only) || !s || s.state === 'unavailable' || s.state === 'unknown') continue;
    const t = s.attributes?.temperature, u = s.attributes?.temperature_unit ?? '°';
    const word = String(s.state).replace(/-/g, ' ').replace('partlycloudy', 'partly cloudy').replace('clear night', 'clear');
    return [Number.isFinite(t) ? `${Math.round(t)}${u.startsWith('°') ? '°' : ` ${u}`}` : null, word].filter(Boolean).join(', ');
  }
  return '';
}

const WX_WORD = { sunny: 'Sunny', 'clear-night': 'Clear', partlycloudy: 'Partly cloudy', cloudy: 'Cloudy', fog: 'Fog', hail: 'Hail', lightning: 'Thunder',
  'lightning-rainy': 'Thunderstorms', pouring: 'Heavy rain', rainy: 'Rain', snowy: 'Snow', 'snowy-rainy': 'Sleet', windy: 'Windy', 'windy-variant': 'Windy', exceptional: 'Unusual weather' };
/** The weather now, for the picture: { cond, temp ("7°" or ''), word ("Partly cloudy") }, or null. */
export function weatherNow(states, only = null) {
  for (const [id, s] of states ?? []) {
    if (!id.startsWith('weather.') || (only && id !== only) || !s || s.state === 'unavailable' || s.state === 'unknown') continue;
    const t = s.attributes?.temperature, u = s.attributes?.temperature_unit ?? '°';
    const cond = String(s.state);
    return { cond, temp: Number.isFinite(t) ? `${Math.round(t)}${u.startsWith('°') ? '°' : ` ${u}`}` : '', word: WX_WORD[cond] ?? cond.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()) };
  }
  return null;
}

/** Should the remote go to the docked screen now? (cur: the screen it is on; gaps: the last two poll gaps, ms.) */
export function dockDue({ on, cur, idle, gaps, door, busy }) {
  if (!on || cur === 'dock' || cur === 'door' || door || busy || idle < DOCK_IDLE) return false;
  return gaps.length >= 2 && gaps.slice(-2).every((g) => g >= DOCK_GAP_MIN && g <= DOCK_GAP_MAX);
}

// 23 Dec (the designer): what it shows comes from remote.dock_screen: parts (by priority), the weather entity, the clock
// (24h / 12h), the date (long / short / none), a camera still as a part or the background. Left out: as before (now
// playing music, else the Apple TV, else the clock, the long date and the first weather entity).
export const DOCK_DEFAULT = { parts: ['music', 'atv', 'clock', 'weather'], weather: null, clock: '24h', date: 'long', camera: null, camera_as: 'part' };
/** The clock and the date as the config asks. */
export function dockTime(t, cfg = DOCK_DEFAULT, tz = TIMEZONE) {
  const time = cfg.clock === '12h' ? lf(t, { hour: 'numeric', minute: '2-digit', hourCycle: 'h12', timeZone: tz }) : lf(t, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz });
  const date = cfg.date === 'none' ? '' : cfg.date === 'short' ? lf(t, { weekday: 'short', day: 'numeric', month: 'short', timeZone: tz }) : lf(t, { weekday: 'long', day: 'numeric', month: 'long', timeZone: tz });
  return { time, date };
}

// The places, in the live area (0 = just under the status bar; 770 high: the screen is bare)
const AREA_H = 770, CW = 448, CH = 140, CZ = 150, SW = 256, SH = 76, SZ = 64, WH = 56;
const SUN = new Set(['sunny', 'clear-night', 'partlycloudy']);
/** A colour cut to 5 bits a channel: what the panel shows for the native page around a picture, so the picture's own
 *  page (drawn in this colour) is flat and matches it (heating.js's dial: the day page's green dithered to a box). */
export const q565 = (hex) => '#' + [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) & 0xf8).toString(16).padStart(2, '0')).join('');

export function dockedScreen(k) {
  const { P, T, GO, nt, tx, ib, hf, mix, withNative, npState, tvNow, VOLKEYS, still } = k;
  const cfg = { ...DOCK_DEFAULT, ...(k.cfg ?? REMOTE.dockScreen ?? {}) };
  const text = (x, y, w, h, s, font, nfont, color) => (withNative() ? nt(x, y, w, h, s, nfont, color, 'Center') : tx(x, y, w, h, s, hf(font), color, 'Center'));
  const home = GO('zhome', -1);

  /** The time as a picture: the hours right of the colon, the minutes left of it (the colon stays put as the digits
   *  change), the colon in a muted amber; 12h: am / pm small after the minutes. Its page is drawn in (ib's `page`). */
  function clockPic(time, x, y, small = false) {
    const c = T(), w = small ? SW : CW, h = small ? SH : CH, zz = small ? SZ : CZ;
    const m = /^(\d{1,2}):(\d{2})\s*(.*)$/.exec(time) ?? [null, time, '', ''];
    const [, hh, mm, ap] = m, bg = q565(c.gradTop);
    // 12h: smaller, and the group (hours, colon, minutes, am / pm) centred; 24h: the colon in the middle
    const z = ap && !small ? Math.round(zz * 0.86) : zz, half = z * 0.15, base = Math.round(h / 2 + z * 0.36);
    const apz = Math.round(z * 0.2), left = textWidth(hh, z, 400, 'b') + half, right = textWidth(mm, z, 400, 'b') + half + (ap ? 8 + textWidth(ap, apz, 500) : 0);
    const cx = Math.round(w / 2 + (left - right) / 2);
    const ops = [{ o: 'r', x: 0, y: 0, w, h, r: 0, c: bg },
      { o: 't', x: cx - half, y: base, w: cx - half, s: hh, z, wt: 400, f: 'b', c: c.ink0, a: 'end', ls: 0 },
      { o: 't', x: cx, y: base - Math.round(z * 0.04), w: z * 0.4, s: ':', z, wt: 400, f: 'b', c: mix(c.amber, bg, 0.3), a: 'middle', ls: 0 },
      { o: 't', x: cx + half, y: base, w: w - cx - half, s: mm, z, wt: 400, f: 'b', c: c.ink0, a: 'start', ls: 0 }
    ];
    if (ap) ops.push({ o: 't', x: cx + half + textWidth(mm, z, 400, 'b') + 8, y: base, w: 60, s: ap, z: apz, wt: 500, c: c.ink2, a: 'start' });
    return ib(x, y, w, h, ops, home, { page: true, edge: false });
  }
  /** The weather as a picture: its icon, the temperature, the word; centred. */
  function weatherPic(wx, x, y) {
    const c = T(), night = c.name === 'night', z = 34, tz = 34, wz = 20;
    const icon = `wx-${wx.cond}${wx.cond === 'partlycloudy' && night ? '-night' : ''}`;
    const tw = wx.temp ? Math.round(textWidth(wx.temp, tz, 400, 'b') * 0.85) : 0, ww = textWidth(wx.word, wz, 500);
    const total = z + 14 + (tw ? tw + 14 : 0) + ww, x0 = Math.max(0, Math.round((CW - total) / 2)), mid = WH / 2;
    const ops = [{ o: 'r', x: 0, y: 0, w: CW, h: WH, r: 0, c: q565(c.gradTop) }, { o: 'i', n: icon, x: x0, y: mid - z / 2, z, c: SUN.has(wx.cond) ? c.amber : c.ink1, sw: 1.8 }];
    let at = x0 + z + 14;
    if (tw) { ops.push({ o: 't', x: at, y: Math.round(mid + tz * 0.36), w: tw + 8, s: wx.temp, z: tz, wt: 400, f: 'b', c: c.ink0 }); at += tw + 14; }
    ops.push({ o: 't', x: at, y: Math.round(mid + wz * 0.36), w: CW - at, s: wx.word, z: wz, wt: 500, c: c.ink2 });
    return ib(x, y, CW, WH, ops, home, { page: true, edge: false });
  }

  /** What takes the screen now: 'music', 'atv' or null (the clock and the rest). */
  function playing() {
    const s = npState?.() ?? {}, tv = tvNow?.() ?? {};
    const now = cfg.parts.find((p) => (p === 'music' && s.playing && s.title && !s.tv) || (p === 'atv' && tv.on && tv.title));
    return { now, s, tv };
  }

  function live(t = new Date()) {
    const c = T(), els = [];
    const { time, date } = dockTime(t, cfg);
    const { now, s, tv } = playing();
    if (now) {
      // now playing: the time small at the top, the cover (square for music, 16:9 for the Apple TV's programme art),
      // the title, then the artist and the album (or the app), centred as one block
      const music = now === 'music', art = music ? s.art : tv.art, title = music ? s.title : tv.title;
      const sub = music ? s.artist ?? '' : tv.app && tv.app !== tv.title ? tv.app : '', sub2 = music ? s.album ?? '' : '';
      const aw = music ? 384 : CW, ah = music ? 384 : 252;
      const total = SH + 20 + (art ? ah + 24 : 0) + 40 + (sub ? 32 : 0) + (sub2 ? 26 : 0);
      let y = Math.max(8, Math.round((AREA_H - total) / 2));
      els.push(clockPic(time, Math.round((480 - SW) / 2), y, true)); y += SH + 20;
      if (art) {
        const ax = Math.round((480 - aw) / 2);
        els.push(ib(ax, y, aw, ah, [{ o: 'r', x: 0, y: 0, w: aw, h: ah, r: 20, c: c.surface }, { o: 'im', u: art, x: 0, y: 0, w: aw, h: ah, r: 20 }], music ? GO('znp') : home, { bg: c.surface, r: 20, p: true, edge: false }));
        y += ah + 24;
      }
      els.push(text(P, y, 448, 40, title, 'normal', 'brico28', c.ink0)); y += 46;
      if (sub) { els.push(text(P, y, 448, 26, sub, 'small', 'geist18', c.ink1)); y += 32; }
      if (sub2) els.push(text(P, y, 448, 22, sub2, 'small', 'geist15', c.ink2));
      return els;
    }
    // the clock, the date, the weather and the camera, top to bottom in the config's order, centred as one block;
    // the camera as the backdrop: its picture across the top, fading into the page, the rest under it
    const bg = cfg.camera_as === 'background' && still;
    const rest = cfg.parts.filter((p) => p === 'clock' || p === 'weather' || (p === 'camera' && still && !bg));
    const wx = rest.includes('weather') ? weatherNow(ha.connected ? ha.states : null, cfg.weather) : null;
    const hOf = (p) => (p === 'clock' ? CH + (date ? 52 : 0) : p === 'weather' ? (wx ? WH + 28 : 0) : 252 + 32);
    const total = rest.reduce((a, p) => a + hOf(p), 0);
    let y;
    if (bg) { els.push(still(0, 0, 480, 430, home, { fade: true })); y = Math.max(420, AREA_H - 24 - total); }
    else y = Math.max(8, Math.round((AREA_H - total) / 2) - (rest.includes('camera') ? 0 : 24));
    for (const p of rest) {
      if (p === 'clock') {
        els.push(clockPic(time, P, y));
        if (date) els.push(text(P, y + CH + 12, 448, 32, date, 'normal', 'geist22', c.ink1));
      }
      if (p === 'weather' && wx) els.push(weatherPic(wx, P, y + 28));
      if (p === 'camera') els.push(still(P, y + 32, 448, 252, home));
      y += hOf(p);
    }
    return els;
  }

  const screen = {
    title: '', bare: true, parent: ['home', 0], start: 0,
    // no stops: no focus frame. OK and CH go Home; any key wakes the remote, and the server then takes it back
    keys: { ...VOLKEYS, OK: { p: home }, CHUP: { p: home }, CHDOWN: { p: home } },
    live
  };
  /** The clock's picture one minute on (ui.js sends it ahead): the large one, or the small one over now playing. */
  function ahead(t = new Date()) {
    if (!cfg.parts.includes('clock') && !playing().now) return [];
    const { time } = dockTime(new Date(t.getTime() + 60_000), cfg), small = !!playing().now;
    return [clockPic(time, small ? Math.round((480 - SW) / 2) : P, 0, small)];
  }
  return { screen, ahead };
}
