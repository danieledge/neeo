// Music search on the remote (docs/MUSIC-SEARCH-PLAN.md): T9 over the names you can play, and the state of one search
// screen (the keys typed, Spell mode, the filter, the page, the Music Assistant search after a pause).
//
// Pure apart from the timer of the remote search: no Music Assistant, Home Assistant or screen code in here. ui.js
// feeds it the library lists it already caches and the read-only search call; the unit tests feed it made-up lists.
//
// The keypad is a phone's: 2 abc, 3 def, 4 ghi, 5 jkl, 6 mno, 7 pqrs, 8 tuv, 9 wxyz; 1 is the space between words and
// 0 is the digit 0. A name is stored as its words (lower case, accents folded, punctuation dropped: "AC/DC" -> "acdc").
// A key sequence matches a name when it spells the start of one of its words, or of a run of words from there on:
//  - "483" matches "David Guetta" (gue…), "3238 1 7865" and "32387865" match "Daft Punk" (1 = the next word; without
//    it the keys run on into the next word);
//  - a 1 may cut a word short: "32 1 78" matches "DAft PUnk".
// Spell mode (multi-tap) types exact letters: a token then carries its letter as well as its key, and only that
// letter matches.

const LETTERS = { 2: 'abc', 3: 'def', 4: 'ghi', 5: 'jkl', 6: 'mno', 7: 'pqrs', 8: 'tuv', 9: 'wxyz' };
export const KEY_LETTERS = LETTERS;
const DIGIT = {};
for (const [d, s] of Object.entries(LETTERS)) for (const c of s) DIGIT[c] = d;
for (let d = 0; d <= 9; d++) DIGIT[String(d)] = String(d);

/** Lower case, accents folded (é -> e), every other character kept. */
export const fold = (s) => String(s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
/** A name's words as the index keeps them: split at spaces, then only a-z and 0-9 kept in each. */
export const nameWords = (name) => fold(name).split(/\s+/).map((w) => w.replace(/[^a-z0-9]/g, '')).filter(Boolean);
/** The keys that type a word ("guetta" -> "488382"). */
export const digitsOf = (w) => [...w].map((c) => DIGIT[c] ?? '').join('');

/** Tokens from a key string ("483", "3238 1 7865": spaces ignored) or as they are. A token: { d: '0'…'9', ch: letter
 *  or null }. d '1' is the word separator. */
export function toTokens(x) {
  if (Array.isArray(x)) return x;
  return [...String(x ?? '')].filter((c) => /[0-9]/.test(c)).map((d) => ({ d, ch: null }));
}

/** Kinds in the order of the filter chip; `null` = all. Radio stations show under All only. */
export const FILTERS = [[null, 'All'], ['artist', 'Artists'], ['album', 'Albums'], ['track', 'Tracks'], ['playlist', 'Playlists']];

/**
 * The index: every playable name of the lists, once. lists = { recent, favourites, playlists, albums, artists, radios,
 * tracks } of items as ma.toItem gives them ({ uri, name, sub, type, image }). An item in several lists is one entry,
 * with its place in Recently played (`recent`, 0 = the last one) and whether it is a favourite.
 */
export function build(lists = {}) {
  const byUri = new Map(), byName = new Map();
  const recentAt = new Map();
  (lists.recent ?? []).forEach((it, i) => { if (!recentAt.has(it.uri)) recentAt.set(it.uri, i); });
  const favs = new Set((lists.favourites ?? []).map((it) => it.uri));
  // the order decides which copy of a duplicate is kept: the library lists first (they have the fullest entries)
  for (const kind of ['artists', 'albums', 'playlists', 'tracks', 'radios', 'favourites', 'recent']) {
    for (const it of lists[kind] ?? []) {
      if (!it?.uri || !it.name) continue;
      const key = `${it.type}|${fold(it.name)}|${fold(it.sub)}`;
      const had = byUri.get(it.uri) ?? byName.get(key);
      const r = recentAt.get(it.uri);
      if (had) {
        if (r != null && (had.recent == null || r < had.recent)) had.recent = r;
        if (favs.has(it.uri)) had.fav = true;
        continue;
      }
      const words = nameWords(it.name);
      if (!words.length) continue;
      const e = { item: it, words, lib: true, recent: r ?? null, fav: favs.has(it.uri) };
      byUri.set(it.uri, e); byName.set(key, e);
    }
  }
  return { entries: [...byUri.values()], at: Date.now() };
}

/** Index entries for items that are not in the library (the remote search's), ranked after every library item. */
export const outside = (items) => items.filter((it) => it?.uri && it.name).map((it) => ({ item: it, words: nameWords(it.name), lib: false, recent: null, fav: false })).filter((e) => e.words.length);

/**
 * Does the key sequence match this entry from word i on? null, or { spelled, whole }: spelled = the letters it typed
 * (words joined by a space), whole = every word it touched was typed to its end.
 */
function matchAt(words, tokens, i) {
  let w = i, p = 0, spelled = '', whole = true;
  for (let t = 0; t < tokens.length; t++) {
    const tok = tokens[t];
    if (tok.d === '1') {
      if (p === 0) continue; // a 1 at the start or a second one in a row: nothing to end
      if (p < words[w].length) whole = false; // the word was cut short
      if (w + 1 >= words.length) return t === tokens.length - 1 ? { spelled, whole } : null; // past the last word
      w++; p = 0; spelled += ' ';
      continue;
    }
    if (p === words[w].length) { // the word is typed to its end: the keys run on into the next word
      if (w + 1 >= words.length) return null;
      w++; p = 0; spelled += ' ';
    }
    const c = words[w][p];
    if (DIGIT[c] !== tok.d || (tok.ch && tok.ch !== c)) return null;
    spelled += c; p++;
  }
  if (p > 0 && p < words[w].length) whole = false;
  return { spelled: spelled.trimEnd(), whole };
}

/** The best way this entry matches (a word typed whole beats one cut short; then the earlier word), or null. */
export function matchEntry(e, tokens) {
  let best = null;
  for (let i = 0; i < e.words.length; i++) {
    const m = matchAt(e.words, tokens, i);
    if (m && (!best || (m.whole && !best.whole))) best = { ...m, start: i };
    if (best?.whole) break;
  }
  return best;
}

const BIG = 1e9;
/** How recently or often it was played: its place in Recently played, else a favourite, else never. */
const recency = (e) => (e.recent != null ? e.recent : e.fav ? 1000 : BIG);
/**
 * The ranking: a whole-word match first, then a library item over one from outside, then recently or often played,
 * then the shortest name; ties by the word it matched at (the first word first), then by name.
 */
export function rank(a, b) {
  return (b.whole - a.whole) || (b.e.lib - a.e.lib) || (recency(a.e) - recency(b.e)) || (a.e.item.name.length - b.e.item.name.length)
    || (a.start - b.start) || a.e.item.name.localeCompare(b.e.item.name);
}

/**
 * The entries the keys match, best first: [{ item, spelled, whole, start, lib }]. filter: a kind of FILTERS (null =
 * all). Without a single key typed: nothing.
 */
export function match(index, keys, { filter = null, limit = 200 } = {}) {
  const tokens = toTokens(keys);
  if (!tokens.some((t) => t.d !== '1')) return [];
  const out = [];
  for (const e of index?.entries ?? index ?? []) {
    if (filter && e.item.type !== filter) continue;
    const m = matchEntry(e, tokens);
    if (m) out.push({ e, ...m });
  }
  out.sort(rank);
  return out.slice(0, limit).map((r) => ({ item: r.e.item, spelled: r.spelled, whole: r.whole, start: r.start, lib: r.e.lib }));
}

/** What the keys typed, as letters: the exact letters in Spell mode, else what the best match spells; null when
 *  nothing matches (then the line shows the digits). */
export function spelledOf(results, tokens) {
  tokens = toTokens(tokens);
  if (tokens.length && tokens.every((t) => t.d === '1' || t.ch)) return tokens.map((t) => (t.d === '1' ? ' ' : t.ch)).join('').replace(/\s+/g, ' ');
  return results[0]?.spelled ?? null;
}

/**
 * One search screen's state. opts:
 *  - index(): the library index (build), asked whenever results are needed (ui.js rebuilds it when the lists change);
 *  - remote(query): a promise of items found beyond the library (Music Assistant's music/search; read-only), or null;
 *  - pause: ms with no key before the remote search (600); min: keys needed first (3);
 *  - tap: ms within which the same key in Spell mode moves on to its next letter (1200);
 *  - onChange(): called when remote results arrive (the screen is then sent again);
 *  - now(): the clock (tests).
 */
// 20 Dec (the owner chose them): with `smart`, the names already found guide the typing. The letters that continue the
// word being typed (in any word of those names) come first on each key, so BR then GHI gives I at the first press, and
// the screen offers whole words to finish it (BRITNEY, BRUNO). `idle`: what the rows show before a key is pressed.
export function createSearch({ index, remote = null, pause = 600, min = 3, tap = 1200, spell = false, smart = false, idle = null, onChange = () => {}, now = () => Date.now(), per = 4 } = {}) {
  const st = { tokens: [], spell, filter: 0, page: 0, last: null, remote: null, busy: null, seq: 0, timer: null };
  const typed = () => st.tokens.filter((t) => t.d !== '1').length;
  // the library's matches, worked out again only when the keys, the filter or the index change (read on every poll)
  let memo = null;
  let resMemo = null;
  const lib = () => {
    const idx = index?.() ?? [], key = `${st.filter}|${st.tokens.map((t) => t.d + (t.ch ?? '')).join(',')}`;
    if (memo?.idx !== idx || memo.key !== key) memo = { idx, key, out: match(idx, st.tokens, { filter: FILTERS[st.filter][0] }) };
    return memo.out;
  };
  const query = () => {
    const q = spelledOf(lib().length ? lib() : match(index?.() ?? [], st.tokens), st.tokens);
    return q && q.replace(/\s/g, '').length >= min ? q.trim() : null;
  };
  function changed() {
    st.page = 0; st.seq++;
    clearTimeout(st.timer); st.timer = null;
    if (st.busy) st.busy = null; // its answer will be ignored (seq)
    // nothing to search for (too few keys, or T9 keys that spell nothing in the library): no timer, so the screen
    // does not say "Searching" for a search that will never go out
    if (!remote || typed() < min || !query()) { st.remote = null; return; }
    st.timer = setTimeout(() => {
      st.timer = null;
      const q = query();
      if (!q) { st.remote = null; return; }
      if (st.remote?.q === q) return;
      const seq = st.seq;
      st.busy = { q, at: now() };
      Promise.resolve().then(() => remote(q)).then((items) => {
        if (seq !== st.seq) return; // a key came meanwhile: stale
        st.busy = null; st.remote = { q, items: items ?? [] }; onChange();
      }, () => { if (seq === st.seq) { st.busy = null; st.remote = { q, items: [], failed: true }; onChange(); } });
    }, pause);
  }
  const api = {
    st,
    /** A key 0-9. In Spell mode the same key again within `tap` ms moves the last letter on (2: a, b, c, 2). */
    key(d) {
      d = String(d);
      if (!/^[0-9]$/.test(d)) return;
      const t = now(), last = st.tokens[st.tokens.length - 1];
      if (st.spell && LETTERS[d]) {
        // 20 Dec: letters only (the digit after them is gone). The order of a key's letters is fixed at its first press
        // (smart: the likely ones first), so results arriving between two presses never reorder the cycle
        if (last && last.d === d && last.ch && st.last && st.last.d === d && t - st.last.at < tap) {
          const set = last.set ?? LETTERS[d];
          last.ch = set[(set.indexOf(last.ch) + 1) % set.length]; // after the last letter, the first again
        } else { const set = api.order(d); st.tokens.push({ d, ch: set[0], set }); }
      } else st.tokens.push({ d, ch: st.spell && d === '1' ? ' ' : st.spell && d === '0' ? '0' : null });
      st.last = { d, at: t };
      changed();
    },
    del() { if (!st.tokens.length) return false; st.tokens.pop(); st.last = null; changed(); return true; },
    clear() { st.tokens = []; st.last = null; st.remote = null; st.filter = 0; changed(); }, // 20 Dec: a new search is All again
    /** Back to All (a new search: the screen opened with nothing typed). */
    all() { if (st.filter) { st.filter = 0; st.page = 0; st.remote = null; changed(); } },
    /** The letter still open for another press of its key (multi-tap), or null. */
    open: () => (st.spell && st.last && now() - st.last.at < tap ? st.tokens[st.tokens.length - 1]?.ch ?? null : null),
    spell() { st.spell = !st.spell; st.last = null; return st.spell; },
    cycleFilter() { st.filter = (st.filter + 1) % FILTERS.length; st.page = 0; if (st.spell) { st.remote = null; changed(); } return FILTERS[st.filter][1]; }, // spell: the filter picks what is searched (Playlists)
    filterName: () => FILTERS[st.filter][1],
    empty: () => !st.tokens.length,
    pending: () => !!(st.timer || st.busy),
    /** The word being typed: the letters after the last space ('' at the start of a word). */
    word: () => { let w = ''; for (const t of st.tokens) w = t.d === '1' ? '' : w + (t.ch ?? ''); return w; },
    /** Words of the names found that the word being typed starts (longer than it), best first. */
    completions(n = 3) {
      const cur = api.word();
      if (!smart || !st.tokens.length || !cur) return [];
      const out = [];
      for (const r of api.results().slice(0, 24)) {
        for (const w of nameWords(r.item.name)) if (w.length > cur.length && w.startsWith(cur) && /^[a-z]+$/.test(w) && !out.includes(w)) out.push(w);
      }
      return out.slice(0, n);
    },
    /** The letters that come next after the word being typed, in the names found (empty: nothing to go by). */
    next() {
      const cur = api.word(), set = new Set();
      if (!smart || !cur) return set;
      for (const r of api.results().slice(0, 24)) for (const w of nameWords(r.item.name)) if (w.length > cur.length && w.startsWith(cur)) set.add(w[cur.length]);
      return set;
    },
    /** A key's letters in the order its presses give them: the likely ones first (smart), then the rest. */
    order(d) {
      const all = LETTERS[d] ?? '', nx = api.next();
      if (!nx.size) return all;
      return [...all].filter((c) => nx.has(c)).join('') + [...all].filter((c) => !nx.has(c)).join('');
    },
    /** A key's label: the likely letters in capitals, the others small ("ghI"); all capitals with nothing to go by. */
    label(d) {
      const all = LETTERS[d] ?? '', nx = api.next();
      return nx.size ? [...all].map((c) => (nx.has(c) ? c.toUpperCase() : c)).join('') : all.toUpperCase();
    },
    /** A completion chosen: it replaces the word being typed, and a space follows it. */
    complete(i) {
      const w = api.completions()[i];
      if (!w) return false;
      while (st.tokens.length && st.tokens[st.tokens.length - 1].d !== '1') st.tokens.pop();
      for (const ch of w) if (DIGIT[ch] && LETTERS[DIGIT[ch]]) st.tokens.push({ d: DIGIT[ch], ch });
      st.tokens.push({ d: '1', ch: ' ' });
      st.last = null; changed();
      return w;
    },
    /** Every result, the library's first, then the remote search's (those not in the library), each { item, lib, spelled }.
     *  Before any key: the idle list (recent searches, recently played). */
    results() {
      if (!st.tokens.length) return (idle?.() ?? []).map((item) => ({ item, spelled: null, whole: false, start: 0, lib: true, idle: true }));
      const mine = lib();
      if (!st.remote?.items?.length) return mine;
      // 21 Dec: kept while nothing it is made from has changed (it was made again for every row, the count and the
      // page of every poll). The remote search's items grow in place (playlists come later), hence their count.
      const ix = index?.(), rk = `${st.filter}|${st.spell ? 1 : 0}|${st.tokens.map((t) => t.d + (t.ch ?? '')).join(',')}|${st.remote.items.length}`;
      if (resMemo && resMemo.mine === mine && resMemo.remote === st.remote && resMemo.items === st.remote.items && resMemo.ix === ix && resMemo.rk === rk) return resMemo.out;
      const f = FILTERS[st.filter][0], seen = new Set(mine.map((r) => r.item.uri)), names = new Set(mine.map((r) => `${r.item.type}|${fold(r.item.name)}`));
      for (const e of (index?.() ?? { entries: [] }).entries ?? []) { seen.add(e.item.uri); }
      const out = outside(st.remote.items).filter((e) => (!f || e.item.type === f) && !seen.has(e.item.uri) && !names.has(`${e.item.type}|${fold(e.item.name)}`));
      // those the keys spell first (in their ranking), then the rest in the search's own order
      const hit = [], rest = [];
      for (const e of out) { const m = matchEntry(e, st.tokens); if (m) hit.push({ e, ...m }); else rest.push(e); }
      if (!st.spell) hit.sort(rank); // exact letters: keep the search's own order (the best known first)
      const res = [...mine, ...hit.map((r) => ({ item: r.e.item, spelled: r.spelled, whole: r.whole, start: r.start, lib: false })), ...rest.map((e) => ({ item: e.item, spelled: null, whole: false, start: 0, lib: false }))];
      resMemo = { mine, remote: st.remote, items: st.remote.items, ix, rk, out: res };
      return res;
    },
    /** The page of `per` results: { rows, pg, total, n }. */
    page() {
      const all = api.results(), total = Math.max(1, Math.ceil(all.length / per));
      st.page = Math.max(0, Math.min(st.page, total - 1));
      return { rows: all.slice(st.page * per, st.page * per + per), pg: st.page, total, n: all.length };
    },
    turn(by) { st.page += by; return api.page().pg; },
    /** The input line: the letters typed (Spell) or spelled by the best match, else the digits; '' when empty. */
    line() {
      if (!st.tokens.length) return '';
      const sp = spelledOf(lib().length ? lib() : match(index?.() ?? [], st.tokens), st.tokens);
      return (sp ?? st.tokens.map((t) => (t.d === '1' ? ' ' : t.d)).join('')).toUpperCase();
    },
    query
  };
  return api;
}
