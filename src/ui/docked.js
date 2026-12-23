// The docked screen (firmware v18, config remote.dock_screen; docs/FIRMWARE-V18.md §5). With v18 the remote's screen
// stays on while it sits on its dock (DOCKED), its brightness from the room light. ui.js moves it here after two
// regular dock polls (~31 s apart) with nobody touching it, and back (to what matters now, as a pick-up) on a key or
// a lift. It shows, by priority: now playing (Music Assistant on the living room, or the Apple TV) with its cover;
// else the clock, the date and the weather (the first weather.* entity of Home Assistant). The doorbell needs nothing
// here: its own alert screen is pushed as always, and with v18 it is seen on the dock without waking the remote.
// It updates with the dock polls (about every 31 s): the clock shows minutes, so it is at most half a minute behind.
// OK or CH goes Home; any key that wakes it also brings it back (dockCheck in ui.js).
import { ha } from '../ha.js';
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

export function dockedScreen(k) {
  const { P, T, TA, GO, nt, tx, ib, hf, foot, withNative, npState, tvNow, VOLKEYS, ntSee, still } = k;
  const cfg = { ...DOCK_DEFAULT, ...(k.cfg ?? REMOTE.dockScreen ?? {}) };
  const bg = cfg.camera_as === 'background' && still;
  const text = (x, y, w, h, s, font, nfont, color) => (withNative() ? (bg && ntSee ? ntSee : nt)(x, y, w, h, s, nfont, color, 'Center') : tx(x, y, w, h, s, hf(font), color, 'Center'));
  const home = GO('zhome', -1);
  const screen = {
    title: 'Docked', parent: ['home', 0], start: 0,
    stops: [{ x: P, y: 8, w: 448, h: 600, ok: home }],
    keys: { ...VOLKEYS, CHUP: { p: home }, CHDOWN: { p: home } },
    live(t = new Date()) {
      const c = T(), els = [];
      const { time, date } = dockTime(t, cfg);
      const s = npState?.() ?? {}, tv = tvNow?.() ?? {};
      // the first now-playing part (in the config's order) that plays takes the screen
      const now = cfg.parts.find((p) => (p === 'music' && s.playing && s.title && !s.tv) || (p === 'atv' && tv.on && tv.title));
      const music = now === 'music', film = now === 'atv';
      if (music || film) {
        // now playing: the cover, the title and the line under it; the time small at the top
        const art = music ? s.art : tv.art, title = music ? s.title : tv.title, sub = music ? [s.artist, s.album].filter(Boolean).join(' · ') : tv.app ?? '';
        els.push(text(P, 16, 448, 30, date ? `${time}  ·  ${date}` : time, 'small', 'geist15', c.ink2));
        if (art) els.push(ib(64, 64, 352, 352, [{ o: 'r', x: 0, y: 0, w: 352, h: 352, r: 18, c: c.surface }, { o: 'im', u: art, x: 0, y: 0, w: 352, h: 352, r: 18 }], music ? GO('znp') : home, { bg: c.surface }));
        els.push(text(P, 440, 448, 40, title, 'normal', 'brico28', c.ink0), text(P, 486, 448, 26, sub, 'small', 'geist18', c.ink1));
      } else {
        // the other parts, top to bottom in the config's order: the clock (and the date), the weather, the camera
        const rest = cfg.parts.filter((p) => p === 'clock' || p === 'weather' || (p === 'camera' && still && !bg));
        if (bg) els.push(still(P, 8, 448, 600, home));
        const w = rest.includes('weather') ? weatherLine(ha.connected ? ha.states : null, cfg.weather) : '';
        const hOf = (p) => (p === 'clock' ? (date ? 96 : 56) : p === 'weather' ? (w ? 40 : 0) : 252);
        const total = rest.reduce((a, p) => a + hOf(p), 0);
        // (without a camera where it always was: the clock at 170; with one, the stack centred)
        let y = rest.includes('camera') ? Math.max(16, Math.round((600 - total) / 2)) : 162;
        for (const p of rest) {
          if (p === 'clock') { els.push(text(P, y + 8, 448, 40, time, 'normal', 'brico28', c.ink0)); if (date) els.push(text(P, y + 64, 448, 26, date, 'small', 'geist18', c.ink1)); }
          if (p === 'weather' && w) els.push(text(P, y + 12, 448, 26, w, 'small', 'geist18', c.ink2));
          if (p === 'camera') els.push(still(P + 56, y + 8, 336, 236, home));
          y += hOf(p);
        }
      }
      els.push(foot('OK: Home'));
      return els;
    }
  };
  return { screen };
}
