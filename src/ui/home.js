// Home (Phase 3 of the generic release: split out of ui.js). The hero (what the room is doing now), the rows the config
// lists (home.rows: tv music library lights cameras rooms heating, in its order; src/ui/layout.js places them) and the scene row.
// What it draws with (the theme, the native elements, pictures, the state S) is ui.js's and is handed in by
// homeScreen(k); its code is as it was in ui.js, the rows aside. The firmware rules are ui.js's (KNOWLEDGE 8g): the
// stops are fixed places (gui_xml is sent once), what changes is set in place (variables), image buttons carry a
// placeholderText (ib), the layout changes only when the config or an option word does.
import { ha } from '../ha.js';
import { door, music, tvExtra } from '../controller.js';
import { npState } from '../nowplaying.js';
import { isNight, TYPE, theme, themeByName } from '../theme.js';
import { themeChoice, weatherOn } from '../remoteprefs.js';
import { CAMERAS, DOORBELL, HOME_SCENE_ROW, HOUSE_SCENES, LIGHTS, ROOM, ROOMS, SCENES, TIMEZONE, TV_NAME, HOME, HAS, HEATING, cap } from '../config.js';
import { fwDisc, fwDiscFont, fwTextWidth, fwWrap } from '../fwfont.js';
import { ICONS } from '../icons.js';
import { ROW_KINDS } from './layout.js';
import { createClimate } from '../climate.js';
import { weatherNow } from './docked.js';
// 23 Dec (the designer): Home's Cameras row names the cameras marked home (cameras[].home) when some are not: two
// by name, more as a count
// (all of them, the default: the count, as before)
const camsLine = () => {
  const on = CAMERAS.filter((x) => x.home !== false), n = on.length === CAMERAS.length || !on.length ? CAMERAS.length : on.length;
  return on.length < CAMERAS.length && on.length && on.length <= 2 ? on.map((x) => x.name).join(' · ') : `${n} camera${n === 1 ? '' : 's'}`;
};

// 23 Dec: the Heating row's line (read only; the Heating screen keeps its own state, src/ui/heating.js)
const HEAT = createClimate({ cfg: HEATING, states: { get: (id) => ha.states.get(id), [Symbol.iterator]: () => ha.states[Symbol.iterator]() } });

export function homeScreen(k) {
  const { HL, P, A, mix, DOOR_SCREEN, TA, GO, ago, S, T, ib, asc, ico, withIcons, withNative, overText, adaptiveOn, SCENES_ON, SEE, HERO2, hf, hv, nt, gb, under, has40, vmark, nb, mark, wholeArt, art, stillPic, tvOffSub, lightPct, tvNow, doorActive, foot, roundBtn, frameSvg, wallSvg, ntSee, VOLKEYS, activeScene } = k;
  const HERO_H = HL.heroH, HOME_SCENES = HL.scenes, SCENE_MARK_Y = HL.sceneMarkY;

  /** Evening, for `adaptive`: from 19:00 to 02:00, or the sun down after 15:00 (ha-dash's day / night rule). */
  function evening(t = Date.now()) {
    const h = Number(new Date(t).toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: TIMEZONE })) % 24;
    return h >= 19 || h < 2 || (h >= 15 && isNight());
  }
  /** What Home's hero is about with `adaptive` (and the doorbell, always): door, tv, music, evening or idle. The TV and
   *  music cases are the hero as it always was (the TV while it is on and no music of our own plays); `evening` is new:
   *  nothing playing after dark puts the lights at the top; `idle` is the music hero as always (last track, play). */
  function homeContext(tv, np) {
    if (doorActive()) return 'door';
    if (tv.on && (np.tv || !np.playing)) return 'tv';
    if (np.playing) return 'music';
    // Phase 3: a house without music has the lights at the top whenever the TV is not on
    if ((adaptiveOn() && evening()) || !HAS.music) return 'evening';
    return 'idle';
  }
  /** A house scene for Home's scene row with `scenes`: { key, name, icon, house } or a lighting scene of SCENES. */
  const homeSceneAt = (i) => {
    const k = HOME_SCENE_ROW[i], h = HOUSE_SCENES.find((x) => x.key === k);
    if (h) return { key: h.key, name: h.name, icon: h.icon ?? 'scene', house: h };
    const l = SCENES.find((x) => x.id === k);
    return l ? { key: l.id, name: l.name, icon: l.icon ?? 'light', light: l } : null;
  };

  /** Home's Music tile, for the state `np` and the number of tracks after this one. */
  const upNextNow = () => Math.max(0, (music.queue?.items ?? 0) - (music.queue?.current_index ?? 0) - 1);
  // (Phase 3: providers.music ha has no queue, so the line says what the speaker does)
  const musicTile = (np, upNext, c) => ['music', 'Music', !HAS.ma ? (!np.ok ? 'Speaker' : np.playing ? 'Playing' : np.title ? 'Paused' : 'Nothing playing') : !np.ok ? 'Player and queue' : upNext ? `${upNext} up next` : np.title ? 'Last track' : 'Nothing queued', np.playing ? c.amber : c.ink1, 'znp', np.playing ? c.lit : c.surface];
  const tileBtn = (r, [icon, name, sub, tint, to, bg], c) => ib(r.x, r.y, r.w, r.h, [{ o: 'i', n: icon, x: 16, y: 18, z: 28, c: tint }, { o: 't', x: 16, y: 74, w: 190, s: name, z: TYPE.s, wt: 600, c: c.ink0 }, { o: 't', x: 16, y: 96, w: 190, s: sub, z: TYPE.xs, c: bg === c.lit ? c.ink1 : c.ink2 }], GO(to), { bg, st: c.surface });

  /** Home's hero card for music (336 x 164): cover, the room and whether it plays, title and artist. One function, so
   *  the two cards a key can ask for next (the other play state, the next track) can be named and sent ahead (aheadPics). */
  function musicHero(np) {
    const c = T();
    const title = np.title || (np.ok ? 'Nothing playing' : 'Music is offline');
    const sub = np.title ? np.artist : np.ok ? (HAS.ma ? 'Pick something from the library' : 'Start it from its app') : 'Reconnecting…';
    return ib(P, 8, 336, 164, [
      ...art(np.art, 16, 26, 112, 10, np.ok ? 'music' : 'offline', c, {}),
      { o: 't', x: 144, y: 44, w: 180, s: `${np.name}${np.playing ? ' · playing' : np.title ? ' · paused' : ''}`, z: TYPE.label, wt: 600, ls: 1, up: true, c: np.playing ? c.amber : c.ink2 },
      { o: 't', x: 144, y: 76, w: 180, s: title, z: TYPE.m, wt: 600, ls: -0.2, c: c.ink0, l: 2, lh: 26 },
      { o: 't', x: 144, y: 136, w: 180, s: sub, z: TYPE.xs, c: c.ink1 }
    ], GO('znp'), { bg: c.surface, p: true });
  }
  /** Home's hero with `native` (round 15): the artwork alone as a picture (104 x 104: 32 448 B at 3 bytes a pixel, the
   *  500-slot class; it was a 336 x 164 card of the 300 000 B class) and beside it, as native text set in place, the
   *  room or app (ink2) with PLAYING in amber, the title on two lines (Geist 22, wrapped here by the font's widths) and
   *  one line under it (Geist 15). Play / pause and a new track change only variables: nothing is built again, and only
   *  a new cover is fetched. */
  // With `overtext` the hero is one card again (336 x 164, as the picture was): the surface is a native button and the
  // cover lies on it, its corners filled with the surface colour instead of the page's. Without the word the cover
  // stands alone at the left edge and the words have no surface.
  const heroArt = (u, icon, opt, to) => (overText()
    ? ib(P + 16, 24, 100, 100, [{ o: 'r', x: 0, y: 0, w: 100, h: 100, r: 0, c: T().surface }, ...art(u, 0, 0, 100, 10, icon, T(), opt)], GO(to), { p: !!u })
    : ib(P, 24, 100, 100, art(u, 0, 0, 100, 10, icon, T(), opt), GO(to), { p: !!u }));
  function heroNative({ u, icon, opt = {}, to, where, live, paused, title, sub, third, glyph, glyphOn = false, liveWord = 'PLAYING' }) {
    // The card's lines, top to bottom: where (Geist 15) with the state at its right (PLAYING amber, PAUSED grey: two
    // texts in one place, one of them empty, so the state is set in place and said once), the title (Bricolage 28 when
    // it fits on one line, else Geist 22 on two), one line under it (artist or programme, Geist 15) and for music the
    // album. The block is centred in the card, level with the cover and the round button; its places change only when
    // the number of lines or the title's face does (then the area is built again), never with play / pause.
    // Mix 1: the card is 336 x 132 with a 100 px cover; a two-line title leaves room for one line under it, a one-line
    // title for two (artist and album).
    const c = T(), x = overText() ? P + 132 : 132, w = 336 - x, big = fwTextWidth('brico28', asc(title)) <= w;
    const [l1, l2] = big ? [asc(title), ''] : fwWrap('geist22', asc(title), w, 2), two = !!l2, has3 = !!third && !two, hT = big ? 34 : two ? 52 : 26;
    const hBlock = 22 + 4 + hT + (sub != null ? 24 : 0) + (has3 ? 20 : 0), y0 = 8 + Math.round((HERO_H - hBlock) / 2), yt = y0 + 26, ys = yt + hT + 4;
    // round 16 (`adaptive`): a glyph in the cover's place (the lights hero): a native button, no picture
    const pic = glyph ? gb(overText() ? P + 16 : P, 24, 100, 100, glyph, GO(to), { fg: glyphOn ? c.amber : c.ink1, bg: c.surface2, abg: c.lit, r: 10 }) : heroArt(u, icon, opt, to);
    return [...(overText() ? under(P, 8, 336, HERO_H, GO(to), 18) : []), pic,
      nt(x, y0, w - 72, 22, asc(where).toUpperCase(), 'geist15', c.ink2), nt(x + w - 70, y0, 70, 22, live ? liveWord : '', 'geist15', c.amber, 'Right'), // one text, set in place (two in one place hid each other on the remote, 16 Dec): PLAYING in amber or nothing; paused is the play sign on the round button
      ...(big ? [nt(x, yt, w, 34, l1, 'brico28', c.ink0)] : [nt(x, yt, w, 26, l1, 'geist22', c.ink0), ...(two ? [nt(x, yt + 26, w, 26, l2, 'geist22', c.ink0)] : [])]),
      ...(sub != null ? [nt(x, ys, w, 20, sub, 'geist15', c.ink1)] : []), ...(has3 ? [nt(x, ys + 20, w, 20, third, 'geist15', c.ink2)] : [])];
  }

  /** The hero's sky: theme.js `hero` (night amber dusk, day slate), rounded like every other card (17 Dec). */
  // 24 Dec (the owner: "in day the banner is showing the wrong colour, orange"): the page's theme is fixed when gui_xml is
  // built, so after a night the remote keeps the night page until a reload, and its banner kept the amber dusk at 09:17.
  // The banner is a picture, so its sky follows the sun now (Settings > Theme's day or night when fixed); the page
  // around it still changes on the next reload.
  // The designer's preview forces its page theme (NEEO_THEME) but passes the real sun as NEEO_SKY (25 Dec: its banner
  // was the night amber at 11:03).
  const skyTheme = () => { const tc = themeChoice(); return tc !== 'auto' ? themeByName(tc) : process.env.NEEO_SKY ? themeByName(process.env.NEEO_SKY) : ha.connected ? theme() : T(); };
  function skySvg() {
    const g = skyTheme().hero;
    return (g.at === 'linear'
      ? `<defs><linearGradient id="gm" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${g.c0}"/><stop offset="1" stop-color="${g.c1}"/></linearGradient></defs>`
      : `<defs><radialGradient id="gm" cx="0.9" cy="0.2" r="1.2"><stop offset="0" stop-color="${g.c0}"/><stop offset="1" stop-color="${g.c1}"/></radialGradient></defs>`)
      + `<rect width="448" height="${HERO_H}" rx="18" fill="url(#gm)"/>`;
  }
  /** The greeting's moon and stars (evening) or sun, top right of the hero (moved out of greeting, 23 Dec: the TV and
   *  music banners show it too, in place of their round play / pause button). */
  function celestialSvg(evening = (() => { const hr = process.env.NEEO_GREET_HOUR ? +process.env.NEEO_GREET_HOUR : new Date().getHours(); return hr < 5 || hr >= 18; })()) {
    const c = T();
    return (evening
          ? `<mask id="mm"><rect width="448" height="${HERO_H}" fill="#fff"/><circle cx="403" cy="42" r="19" fill="#000"/></mask><circle cx="392" cy="50" r="22" fill="#f5e6c4" mask="url(#mm)"/>`
            + [[330, 30, 1.6], [356, 88, 1.2], [420, 96, 1.4], [300, 70, 1]].map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${c.ink0}" opacity="0.7"/>`).join('')
          // a drawn sun (17 Dec): amber disc and eight rounded rays, the theme's sun glyph at hero size
          : `<circle cx="392" cy="54" r="15" fill="${c.amber}"/>` + [0, 45, 90, 135, 180, 225, 270, 315].map((a) => { const r = (a * Math.PI) / 180, [x1, y1, x2, y2] = [392 + 23 * Math.cos(r), 54 + 23 * Math.sin(r), 392 + 32 * Math.cos(r), 54 + 32 * Math.sin(r)]; return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${c.amber}" stroke-width="5" stroke-linecap="round"/>`; }).join(''));
  }
  // ── 25 Dec (the owner): the weather on the banner (home.weather) ────────────────────────────────────────────────
  // Drawn into the banner's picture, in the sun's corner only (x 340 to 448): the left of the banner keeps the cover,
  // the TV's picture and the words, whatever the weather. Flat shapes at an opacity, no new gradients (fades between
  // hues band on the 16-bit panel). Pictures only, no words (the owner: the time of day and the weather, not a forecast). The picture changes only when the condition does (controller.js: the weather's
  // state or its whole degrees), so a steady day costs nothing.
  const wxNow = () => (weatherOn() && ha.connected ? weatherNow(ha.states, HOME.weatherEntity) : null);
  const hourNow = () => (process.env.NEEO_GREET_HOUR ? +process.env.NEEO_GREET_HOUR : new Date().getHours());
  const isEvening = () => { const hr = hourNow(); return hr < 5 || hr >= 18; };
  function cloud(cx, cy, s, fill, op) {
    const n = (v) => v.toFixed(1);
    return `<g fill="${fill}" opacity="${op}"><ellipse cx="${n(cx)}" cy="${n(cy)}" rx="${n(30 * s)}" ry="${n(11 * s)}"/>`
      + `<circle cx="${n(cx - 13 * s)}" cy="${n(cy - 5 * s)}" r="${n(12 * s)}"/><circle cx="${n(cx + 5 * s)}" cy="${n(cy - 11 * s)}" r="${n(17 * s)}"/>`
      + `<circle cx="${n(cx + 20 * s)}" cy="${n(cy - 3 * s)}" r="${n(11 * s)}"/></g>`;
  }
  /** { back, front, sun: 1 shown / 0.35 faint / 0 hidden } for a Home Assistant weather condition. */
  function wxLayers(cond, night) {
    const day = !night, light = day ? '#eef2f7' : '#b9a68c', deep = day ? '#c3cedb' : '#7d6a55', dark = day ? '#8e9aab' : '#4d3f31';
    const drop = day ? '#e4eefa' : '#e6d6bd', bolt = '#f2b84b';
    const dim = (op) => `<rect width="448" height="${HERO_H}" rx="18" fill="${day ? '#3c4a5c' : '#120c07'}" opacity="${op}"/>`;
    const two = (col1, col2) => cloud(410, 50, 0.85, col1, 0.9) + cloud(372, 70, 1, col2, 0.95);
    const streaks = (n, len) => Array.from({ length: n }, (_, i) => { const x = 346 + i * (84 / Math.max(1, n - 1)), y = 86 + (i % 2) * 6; return `<line x1="${x.toFixed(1)}" y1="${y}" x2="${(x - 5).toFixed(1)}" y2="${y + len}" stroke="${drop}" stroke-width="2.5" stroke-linecap="round" opacity="0.85"/>`; }).join('');
    const dots = (n, r) => Array.from({ length: n }, (_, i) => `<circle cx="${(348 + i * (80 / Math.max(1, n - 1))).toFixed(1)}" cy="${90 + (i % 2) * 10 + (i % 3) * 3}" r="${r}" fill="#ffffff" opacity="0.9"/>`).join('');
    const boltSvg = `<polygon points="394,80 381,102 392,102 385,122 406,94 395,94 402,80" fill="${bolt}"/>`;
    switch (cond) {
      case 'partlycloudy': return { back: '', front: cloud(374, 80, 0.9, light, 0.95), sun: 1 };
      case 'cloudy': return { back: dim(0.12), front: two(deep, light), sun: 0 };
      case 'rainy': return { back: dim(0.18), front: two(deep, light) + streaks(6, 16), sun: 0 };
      case 'pouring': return { back: dim(0.28), front: two(dark, deep) + streaks(9, 22), sun: 0 };
      case 'snowy': return { back: dim(0.12), front: two(deep, light) + dots(7, 2.6), sun: 0 };
      case 'snowy-rainy': return { back: dim(0.16), front: two(deep, light) + streaks(4, 14) + dots(4, 2.6), sun: 0 };
      case 'hail': return { back: dim(0.2), front: two(dark, deep) + dots(6, 3.4), sun: 0 };
      case 'fog': return { back: '', front: [40, 56, 72, 88, 104].map((y, i) => `<rect x="${346 + (i % 2) * 10}" y="${y}" width="${90 - (i % 2) * 16}" height="6" rx="3" fill="#ffffff" opacity="0.4"/>`).join(''), sun: 0.35 };
      case 'lightning': return { back: dim(0.3), front: two(dark, deep) + boltSvg, sun: 0 };
      case 'lightning-rainy': return { back: dim(0.32), front: two(dark, deep) + boltSvg + streaks(5, 16).replace(/opacity="0.85"/g, 'opacity="0.7"'), sun: 0 };
      case 'windy': case 'windy-variant': return { back: '', front: [[332, 92], [346, 106], [326, 118]].map(([x, y], i) => `<path d="M${x} ${y} q24 -8 48 0 t${40 - i * 8} -4" fill="none" stroke="#ffffff" stroke-width="3" stroke-linecap="round" opacity="0.7"/>`).join(''), sun: 1 };
      default: return null; // sunny, clear-night, exceptional: the sky as it is
    }
  }
  /** The banner's sky with the sun or moon, and the weather over it when home.weather is on. */
  function skyScene(evening = isEvening()) {
    const w = wxNow(), L = w ? wxLayers(w.cond, evening) : null;
    if (!L) return skySvg() + celestialSvg(evening);
    return skySvg() + L.back + (L.sun === 1 ? celestialSvg(evening) : L.sun ? `<g opacity="${L.sun}">${celestialSvg(evening)}</g>` : '') + L.front;
  }

  /** The hero's state: { kind, bg ops, headline, line, button }. */
  function heroState(np, tv) {
    const c = T(), tvHero = tv.on && (np.tv || !np.playing), ctx = homeContext(tv, np);
    // 19 Dec (the owner): playing = the greeting's sky (same colours by day and by night) without the sun or moon, the
    // cover on it; it was a blurred, darkened copy of the cover
    const backdrop = (u, opt = {}) => [{ o: 'svg', s: skySvg() }, ...(u ? [{ o: 'im', u, x: 16, y: 16, w: 100, h: 100, r: 10, ...opt }] : [])];
    if (doorActive()) return { kind: 'door', head: 'Someone at the door', line: `Rang ${ago(door.ringAt).replace('Today', 'today')}`, btn: ['camera', 'Look', GO(DOOR_SCREEN), true], click: GO(DOOR_SCREEN) };
    // 17 Dec (the owner): with nothing playing and the TV off, no button: a greeting by the time of day and the lights' state;
    // a touch (or OK) opens Lights
    const greeting = () => {
      const hr = process.env.NEEO_GREET_HOUR ? +process.env.NEEO_GREET_HOUR : new Date().getHours(), on = LIGHTS.filter((l) => lightPct(l) > 0).length, sc = activeScene(); // NEEO_GREET_HOUR: preview another time of day
      const evening = hr < 5 || hr >= 18, head = evening ? 'Good evening' : hr < 12 ? 'Good morning' : 'Good afternoon';
      // The words follow the clock, the picture follows the theme (17 Dec, theme review). The theme is ha-dash's rule
      // (the sun above or below the horizon), so the sun is drawn exactly while it is up: night = the amber dusk with a
      // crescent moon and stars (liked on the device), day = the wall tablet's slate sky with the amber sun. Never orange
      // on the slate page (it clashed), and each banner fades within one hue (warm-to-slate banded green and pink).
      // Colours: theme.js `hero`.
      // 21 Dec (the owner: "why does good afternoon have a moon?"): the sun or the moon now follows the same clock as the
      // words (moon and stars from 18:00 to 05:00), not the theme: in December the sun sets near 16:00 and the banner said
      // Good afternoon under a moon. The sky's colours still follow the theme.
      const sky = skyScene(evening);
      return { kind: 'greet', bg: [{ o: 'svg', s: sky }], head, line: `${on ? `${on} light${on > 1 ? 's' : ''} on` : 'Lights off'}${sc ? ` - ${sc.name}` : ''}`, btn: null, art: false, click: GO('zlights') };
    };
    if (ctx === 'evening') return greeting();
    if (tvHero) {
      const live = tv.playing;
      return { kind: 'tv', bg: backdrop(tv.art, tv.isIcon ? { ic: true, r: 22 } : wholeArt(tv.art)), head: tv.title || TV_NAME, line: tv.sub || (tv.app && tv.app !== tv.title ? tv.app : tv.idle ? 'Nothing playing' : TV_NAME), btn: [live ? 'pause' : 'play', live ? 'Pause' : 'Play', TA('zzh.play'), true], art: !!tv.art }; // the picture takes the touch, not the round button: a touch opens the TV screen
    }
    if (false && !tv.on && tv.display === 'art' && !np.playing) { // 19 Dec (the owner): art mode shows the greeting; the TV row already says Art mode
      const p = tvExtra.painting;
      return { kind: 'frame', bg: [{ o: 'svg', s: wallSvg(448, HERO_H) }, { o: 'svg', s: frameSvg(14, 30, 112) }], head: 'Art mode', line: p?.title ? `The Frame - ${p.title}` : 'The Frame', btn: ['power', 'Turn on', TA('zzpower'), ha.connected], art: true, click: GO('zatv') };
    }
    const live = np.playing;
    if (!live) return greeting(); // 19 Dec: paused or stopped music is not shown; the Music row says what is queued
    return { kind: 'music', bg: backdrop(np.art), head: np.title || (np.ok ? 'Nothing playing' : 'Music is offline'), line: np.title ? [np.artist, live ? null : 'paused'].filter(Boolean).join(' - ') : np.ok ? (HAS.ma ? 'Pick from the library' : 'Start it from its app') : 'Reconnecting...', btn: [live ? 'pause' : 'play', live ? 'Pause' : 'Play', TA('zzh.play'), np.ok], art: !!np.art };
  }

  const HERO_BTN = { x: 376, y: 8 + (132 - 72) / 2, d: 72 }; // 19 Dec (the owner): no label under the circle; the circle centred in the 132 px hero, 16 px to the right
  function heroArtCard(np, tv) {
    // 23 Dec (the owner): no round play / pause on the TV or music banner: the greeting's moon (or sun) shows there; a
    // touch on the banner does what it did (h.click, else zzh.play)
    const h0 = heroState(np, tv), h = h0.kind === 'tv' || h0.kind === 'music' ? { ...h0, btn: null, bg: [{ o: 'svg', s: skyScene() }, ...h0.bg.slice(1)] } : h0;
    const c = T(), x = h.art ? P + 132 : P + 24, w = (h.btn ? HERO_BTN.x - 14 : P + 330) - x, click = h.click ?? TA('zzh.play');
    const bg = h.kind === 'door'
      ? stillPic('home.door', DOORBELL.camera, (src) => ib(P, 8, 448, HERO_H, [...(src ? [{ o: 'im', ...src.op, x: 0, y: 0, w: 448, h: HERO_H, r: 18 }] : [{ o: 'r', x: 0, y: 0, w: 448, h: HERO_H, r: 18, c: c.surface }]), { o: 'r', x: 0, y: 0, w: 448, h: HERO_H, r: 18, c: '#000000', op: 0.35 }], click, { bg: c.surface, p: true }))
      : ib(P, 8, 448, HERO_H, h.bg, click, { bg: c.surface, edge: false, page: true }); // 17 Dec: always 4ZL (dithered), never JPEG: a JPEG of the smooth wash bands on the 16-bit panel
    const big = fwTextWidth('brico28', asc(h.head)) <= w;
    if (!h.btn) return [bg, big ? ntSee(x, 8 + 30, w, 34, h.head, 'brico28', c.ink0) : ntSee(x, 8 + 34, w, 26, h.head, 'geist22', c.ink0), ntSee(x, 8 + 74, w, 22, h.line, 'geist15', c.name === 'day' ? c.ink1 : '#d8d2c6')]; // the greeting: the theme's inks (day: cool white, as ha-dash's day text)
    const [b, label, bclick, can] = h.btn, fill = can ? c.amber : c.surface2, ink = can ? c.amberInk : c.ink3, down = mix(fill, '#000000', 0.2), z = 44, o = (HERO_BTN.d - z) / 2;
    const disc = gb(P + HERO_BTN.x - P, HERO_BTN.y, HERO_BTN.d, HERO_BTN.d, null, bclick, { font: fwDiscFont(72), code: fwDisc(72), fg: fill, afg: down }).replace(' frameColor="#00000000"', ` frameColor="#00000000" backgroundColor="${SEE}" activeBackgroundColor="${SEE}"`);
    const sign = gb(HERO_BTN.x + o, HERO_BTN.y + o, z, z, b, bclick, { font: has40(b) ? 'ico40' : 'ico28', fg: ink, afg: ink, bg: fill, abg: down, r: 0 });
    return [bg,
      big ? ntSee(x, 8 + 30, w, 34, h.head, 'brico28', '#f5f1e8') : ntSee(x, 8 + 34, w, 26, h.head, 'geist22', '#f5f1e8'),
      ntSee(x, 8 + 74, w, 22, h.line, 'geist15', '#d8d2c6'),
      disc, sign];
  }

  /** A row of Home with `native` (Mix 1): a card 72 high with the glyph, the name (Geist 22), the state right-aligned
   *  (Geist 15; amber while the thing is on: two texts in one place, one of them empty, so on / off is set in place),
   *  a chevron, and an amber bar at the left edge while it is on. No picture. Without `overtext` there is no card:
   *  the glyph is the button and the words stand on the page. */
  function homeRow(y, w, glyph, name, state, on, click, fg, rh = 72) {
    // rh: the row's height (25 Dec: Settings' nine rows are 64 high); the contents stay centred
    y += (rh - 72) / 2;
    const c = T(), ov = overText(), nx = ov ? 88 : 104, nw = Math.min(fwTextWidth('geist22', asc(name)) + 8, w - 150), sx = nx + nw + 12, sw = P + w - 46 - sx;
    // 23 Dec (the owner: "no flash"): a press leaves the row as it is (it was the amber-tinted lit fill round the text)
    return [...under(P, y - (rh - 72) / 2, w, rh, click, 14, c.surface),
      ov ? gb(36, y + 16, 40, 40, glyph, click, { fg: fg ?? c.ink1, bg: c.surface, abg: c.surface, r: 4 }) : gb(P, y - (rh - 72) / 2, 72, rh, glyph, click, { fg: fg ?? c.ink1, bg: c.surface, r: 14 }),
      vmark(ov ? 26 : 94, y + 20, 32, on, ov ? c.surface : undefined),
      nt(nx, y + 22, nw, 28, name, 'geist22', c.ink0),
      nt(sx, y + 25, sw, 22, state, 'geist15', c.ink1, 'Right'), // one text in one colour, set in place (two texts in one place hid each other on the remote, 16 Dec; a colour is fixed when the area is built): "on" is the amber bar at the left
      gb(P + w - 42, y + 20, 32, 32, 'right', ov ? click : null, { fg: c.ink2, ...(ov ? { bg: c.surface, abg: c.surface, r: 4 } : {}) })];
  }

  /** Home's TV row (always the TV of the house: the Apple TV's remote when there is one, else the TV's own screen). */
  function tvRow(r, c, tv, tvHero) {
    const els = [];
    const pend = tv.pending;
    const name = r.own ? r.label : 'TV';
    // while the TV is the hero above, this row is the way into its remote rather than the same title twice
    const tvLine = pend ? (pend.on ? 'Turning on the TV' : 'Turning off the TV') : !tv.on ? `${name} off` : tvHero && !doorActive() ? `${TV_NAME} remote` : tv.title;
    // (round 10: a session left behind is "Nothing playing", not "paused"; and one word alone starts with a capital)
    const tvWord = [tv.app !== tv.title ? tv.app : null, tv.playing ? 'playing' : 'paused'].filter(Boolean).join(' · ');
    const tvSub = pend ? 'One moment' : !tv.on ? tvOffSub(tv) : tvHero && !doorActive() ? (HAS.appleTv ? 'Arrows, apps, control centre' : 'Power and keys') : tv.idle ? 'Nothing playing' : tvWord.charAt(0).toUpperCase() + tvWord.slice(1);
    if (withNative()) {
      // round 15: no picture. The TV glyph and the power glyph are buttons (ico28, amber while the TV is on); the two
      // lines between them are native text, set in place
      // round 15b, Mix 1: one row as the four under it. Off: "TV" and why ("Off - Frame showing art"); on: "Apple TV
      // remote" with "On" (or "Playing" while music is the hero) in amber, amber glyphs and the bar at the left.
      const st = pend ? (pend.on ? 'Turning on' : 'Turning off') : tv.on ? (!tvHero && tv.playing ? 'Playing' : 'On') : HERO2() ? (tv.display === 'art' ? 'Art mode' : 'Off') : ['Off', tvOffSub(tv)].filter(Boolean).join(' - ');
      els.push(...homeRow(r.y, r.w, r.icon, tv.on ? `${TV_NAME} remote` : name, st, tv.on && !pend, GO('zatv'), tv.on ? c.amber : c.ink1));
    } else if (withIcons()) {
      // round 12: the TV glyph is a native button of its own (the small icon font), side by side with the card that
      // holds the two lines; the power button is the firmware's power glyph. Same place, same focus stops, one
      // picture instead of two; the glyphs are amber while the TV is on.
      els.push(ico(P, 184, 76, 76, 'tv', GO('zatv'), { font: 'smallsymbol', fg: tv.on ? c.amber : c.ink1, bg: c.surface }));
      els.push(ib(P + 84, 184, 260, 76, [
        { o: 't', x: 16, y: tvSub ? 33 : 44, w: 232, s: tvLine, z: TYPE.s, wt: 600, c: c.ink0 },
        ...(tvSub ? [{ o: 't', x: 16, y: 56, w: 232, s: tvSub, z: TYPE.xs, c: c.ink2 }] : [])
      ], GO('zatv'), { bg: c.surface }));
      els.push(ico(368, 184, 96, 76, 'power', TA('zzpower'), { fg: tv.on ? c.amber : c.ink1, bg: c.surface }));
    } else {
      els.push(ib(P, 184, 344, 76, [
        { o: 'r', x: 12, y: 12, w: 52, h: 52, r: 10, c: c.surface2 }, { o: 'i', n: pic(r.icon, 'tv'), x: 24, y: 24, z: 28, c: tv.on ? c.amber : c.ink1 },
        { o: 't', x: 78, y: tvSub ? 33 : 44, w: 254, s: tvLine, z: TYPE.s, wt: 600, c: c.ink0 },
        ...(tvSub ? [{ o: 't', x: 78, y: 56, w: 254, s: tvSub, z: TYPE.xs, c: c.ink2 }] : [])
      ], GO('zatv'), { bg: c.surface }));
      els.push(ib(368, 184, 96, 76, [{ o: 'i', n: 'power', x: 32, y: 22, z: 32, c: tv.on ? c.amber : c.ink1 }], TA('zzpower'), { bg: c.surface }));
    }
    return els;
  }
  /** A picture icon (icons.js) for a glyph name: the row's own default where the picture set has no such icon. */
  const pic = (name, dflt) => (ICONS[name] ? name : dflt);
  /** One of Home's other rows as [icon, name, sub, tint, to, bg] (the tile's words; homeRow and tileBtn draw it). Offline
   *  is said once a screen (the hero for music, the foot for Home Assistant): the tiles then only say what they are. */
  function tileOf(r, c, np, tv, lightsOn) {
    const icon = withNative() ? r.icon : pic(r.icon, ROW_KINDS[r.kind].icon), to = `z${r.to}`;
    const t = r.kind === 'music' ? musicTile(np, upNextNow(), c)
      : r.kind === 'library' ? ['library', 'Library', 'Playlists, albums', c.ink1, 'zlib', c.surface]
      : r.kind === 'lights' ? ['light', 'Lights', !ha.connected ? cap(ROOM.nameLower) : lightsOn ? `${lightsOn} on` : 'All off', lightsOn ? c.amber : c.ink1, 'zlights', lightsOn ? c.lit : c.surface]
      : r.kind === 'cameras' ? ['camera', 'Cameras', (ha.connected && isFinite(door.ringAt) ? `Doorbell ${ago(door.ringAt).replace('Today ', '')}` : camsLine()), c.ink1, 'zcams', c.surface]
      : r.kind === 'heating' ? heatTile(c, to)
      : ['home', 'Rooms', ROOM.name, c.ink1, to, c.surface];
    // the row's own glyph and name from the config (home.rows: label, icon); Music keeps its own line ("3 up next")
    return [icon, r.own ? r.label : t[1], t[2], t[3], to, t[5]];
  }
  /** 23 Dec: Home's Heating row: how many zones call for heat (lit while one does), else how many there are. */
  function heatTile(c, to) {
    const zs = HEAT.zones(), on = zs.filter((z) => { const v = HEAT.view(z); return v.ok && v.heating; }).length;
    const sub = !ha.connected ? 'Heating' : on ? `${on} heating` : zs.length ? `${zs.length} zone${zs.length === 1 ? '' : 's'}, idle` : 'No zones';
    return ['thermometer', 'Heating', sub, on ? c.amber : c.ink1, to, on ? c.lit : c.surface];
  }
  /** The wide place without the TV (a house with no TV): the first row as a card 344 x 76. */
  const wideBtn = (r, [icon, name, sub, tint, to, bg], c) => ib(r.x, r.y, r.w, r.h, [
    { o: 'r', x: 12, y: 12, w: 52, h: 52, r: 10, c: c.surface2 }, { o: 'i', n: icon, x: 24, y: 24, z: 28, c: tint },
    { o: 't', x: 78, y: 33, w: 254, s: name, z: TYPE.s, wt: 600, c: c.ink0 }, { o: 't', x: 78, y: 56, w: 254, s: sub, z: TYPE.xs, c: c.ink2 }
  ], GO(to), { bg, st: c.surface });

  const home = {
      poke: true, start: 0,
      stops: [
        // the hero, the rows in the layout's order, the scene places (src/ui/layout.js); 17 Dec: the small power button
        // beside the TV row is not a stop (the TV row's full width)
        ...HL.stops.map(({ kind, ...r }, i) => ({ ...r, ok: kind === 'hero' ? TA('zzh.play') : kind === 'scene' ? TA(`zzh.sc.${i - HL.sceneStop0}`) : GO(`z${HL.row(kind).to}`) }))
      ],
      // BACK: the TV's back (the Apple TV's, or the TV's own keys) while the TV is on, else nothing (the server decides: zzbk.home)
      keys: { ...VOLKEYS, CHUP: { p: TA('zzh.chu') }, CHDOWN: { p: TA('zzh.chd') }, MENU: { p: TA('zzmn.home') }, BACK: { p: TA('zzbk.home') } },
      header: (c) => `<textView x="16" y="0" height="70" width="150" alignment="Left" font="${hf('large')}" textColor="${A(c.ink0)}" text="[[kclock]]"/>`
        + `<textView x="166" y="0" height="70" width="210" alignment="Left" font="${hv()}" textColor="${A(withNative() ? c.ink1 : c.ink2)}" text="[[kdate]]"/>`
        + `<button x="380" y="0" height="70" width="100" onClick="ChangeScreen('settings',1)" icoFont="smallsymbol" icoChar="#e06d" icoColor="${A(c.ink1)}" activeIcoColor="${A(c.ink2)}"/>`,
      live() {
        const c = T(), np = npState(), tv = tvNow(), els = [];
        // hero: what the room is doing now. The doorbell for a minute after a ring, the TV while it is on, else music.
        const tvHero = tv.on && (np.tv || !np.playing);
        if (HERO2()) els.push(...heroArtCard(np, tv));
        else if (doorActive()) {
          // a still, refreshed every 15 s while the remote is in use (planStills)
          els.push(stillPic('home.door', DOORBELL.camera, (src) => ib(P, 8, 448, HERO_H, [
            ...(src ? [{ o: 'im', ...src.op, x: 0, y: 0, w: 448, h: HERO_H, r: 18 }] : []),
            { o: 'sc', x: 0, y: HERO_H - 100, w: 448, h: 100, r: 18, c: '#000000', a0: 0, a1: 0.85 },
            { o: 'i', n: 'bell', x: 16, y: HERO_H - 54, z: 28, c: c.amber }, { o: 't', x: 52, y: HERO_H - 36, w: 380, s: 'Someone is at the door', z: TYPE.m, wt: 600, c: '#f5f1e8' },
            { o: 't', x: 52, y: HERO_H - 14, w: 380, s: `Rang ${ago(door.ringAt).replace('Today', 'today')}  ·  OK to look`, z: TYPE.xs, c: '#c9c5bc' }
          ], GO(DOOR_SCREEN), { bg: c.surface, p: true })));
        } else if (homeContext(tv, np) === 'evening') {
          // round 16, `adaptive`: after dark with nothing playing, the lights are the hero (the start stop: OK opens the
          // Lights screen, zzh.play). A glyph instead of a cover, so no picture; the round button is the Relax scene
          // (touch only). Its layout differs from the music hero's, so the hero is built again when the context turns.
          const on = LIGHTS.filter((l) => lightPct(l) > 0).length, sc = activeScene(), relax = SCENES.find((x) => /relax/i.test(x.name)) ?? SCENES[0];
          els.push(...heroNative({ glyph: 'light', glyphOn: on > 0, to: 'zlights', where: 'Lights', live: on > 0, liveWord: 'ON', title: on ? `${on} light${on > 1 ? 's' : ''} on` : 'Lights are off', sub: sc ? `${sc.name} scene` : 'Evening', third: relax ? `Button: ${relax.name}` : '' }));
          els.push(roundBtn(360, 8 + (HERO_H - 104) / 2, 104, 'light', TA('zzh.relax'), true, !!relax && ha.connected));
        } else {
          const live = tvHero ? tv.playing : np.playing;
          // round 15b: the state is said once (PLAYING / PAUSED beside the room or app), so the line under the title is
          // the programme or artist and never "Playing" again; with nothing to say there the title is simply centred
          if (withNative()) els.push(...heroNative(tvHero
            ? { u: tv.art, icon: 'tv', opt: tv.isIcon ? { ic: true, r: 22 } : wholeArt(tv.art), to: 'zatv', where: tv.app && tv.app !== tv.title && tv.app !== 'TV' ? tv.app : TV_NAME, live, paused: !live && !tv.idle, title: tv.title, sub: tv.sub || (tv.idle ? 'Nothing playing' : null) }
            : { u: np.art, icon: np.ok ? 'music' : 'offline', to: 'znp', where: np.name, live, paused: !live && !!np.title, title: np.title || (np.ok ? 'Nothing playing' : 'Music is offline'), sub: np.title ? np.artist : np.ok ? (HAS.ma ? 'Pick from the library' : 'Start it from its app') : 'Reconnecting...', third: np.title ? np.album : '' }));
          else if (!tvHero) els.push(musicHero(np));
          else els.push(ib(P, 8, 336, 164, [
            ...art(tv.art, 16, 26, 112, 10, 'tv', c, tv.isIcon ? { ic: true, r: 24 } : wholeArt(tv.art)),
            { o: 't', x: 144, y: 44, w: 180, s: `${TV_NAME}${tv.app && tv.app !== tv.title ? ' · ' + tv.app : ''}`, z: TYPE.label, wt: 600, ls: 1, up: true, c: live ? c.amber : c.ink2 },
            { o: 't', x: 144, y: 76, w: 180, s: tv.title, z: TYPE.m, wt: 600, ls: -0.2, c: c.ink0, l: 2, lh: 26 },
            { o: 't', x: 144, y: 136, w: 180, s: tv.sub || (tv.playing ? 'Playing' : 'Paused'), z: TYPE.xs, c: c.ink1 }
          ], GO('zatv'), { bg: c.surface, p: true }));
          const can = tvHero || np.ok;
          els.push(roundBtn(360, 8 + (HERO_H - 104) / 2, 104, live ? 'pause' : 'play', TA('zzh.play'), true, can));
        }
        // Phase 3: the rows the config lists (home.rows), in its order, where src/ui/layout.js puts them; the owner's house
        // (tv, music, library, lights, cameras) draws exactly as before
        const lightsOn = LIGHTS.filter((l) => lightPct(l) > 0).length;
        for (const r of HL.rows) {
          if (r.kind === 'tv') { els.push(...tvRow(r, c, tv, tvHero)); continue; }
          const t = tileOf(r, c, np, tv, lightsOn);
          // round 15, `native`: a tile is a glyph button with its name under the glyph (Geist 18), an amber on-bar under
          // it (Music while it plays, Lights while one is on) and its state line (Geist 15), all inside the tile's focus
          // stop. Glyph and colours never change, so the bar and the line are set in place: no picture, nothing rebuilt.
          // round 15b, Mix 1: a row each (homeRow); glyph and colours never change, the bar and the state are set in place
          if (withNative()) els.push(...homeRow(r.y, r.w, r.icon, t[1], t[2], t[5] === c.lit, GO(t[4])));
          else els.push(r.wide ? wideBtn(r, t, c) : tileBtn(r, t, c));
        }
  // the three scenes and All off: the scene last switched on is marked (amber), at once when it is pressed here
        const active = activeScene()?.id ?? null;
        // native buttons (no pictures): the label in the firmware's bold face, the one that is on marked by an amber bar
        // under it, set in place, so a scene change never rebuilds Home
        // round 16, `scenes`: Movie / Music / Relax / Night (homeSceneAt); a house scene is marked for 6 s after its press
        if (SCENES_ON) HOME_SCENES.forEach((r, i) => {
          const sc = homeSceneAt(i);
          els.push(gb(r.x, r.y, r.w, r.h, sc?.icon ?? 'scene', TA(`zzh.sc.${i}`), { fg: c.ink1, bg: c.surface2, r: 14, text: sc?.name ?? '', tfont: 'geist18', vp: 6 }), mark(r.x + r.w / 2, SCENE_MARK_Y, !!sc && sc.key === active));
        });
        else HOME_SCENES.forEach((r, i) => {
          const sc = SCENES[i], on = !!sc && sc.id === active;
          // round 15b, `native`: glyph over the name (Geist 18), as the style sheet draws a scene button
          if (withNative()) els.push(gb(r.x, r.y, r.w, r.h, ['sun', 'light', 'scene', 'power'][i], TA(`zzh.sc.${i}`), { fg: c.ink1, bg: c.surface2, r: 14, text: sc ? sc.name : 'All off', tfont: 'geist18', vp: 6 }), mark(r.x + r.w / 2, SCENE_MARK_Y, on));
          else
          els.push(nb(r.x, r.y, r.w, r.h, sc ? sc.name : 'All off', TA(`zzh.sc.${i}`)), mark(r.x + r.w / 2, SCENE_MARK_Y, on));
        });
        els.push(foot(S.stale ? 'New layout: open Settings and press Reload' : !ha.connected ? 'Home Assistant is offline' : withNative() && HAS.tv ? `Menu: ${TV_NAME}` : ''));
        return els;
      }
  };
  return { home, evening, homeContext, homeSceneAt, upNextNow, musicTile, tileBtn, musicHero, heroArt, heroNative, heroState, HERO_BTN, heroArtCard, homeRow };
}
