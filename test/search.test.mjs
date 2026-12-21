// npm test     src/search.js: the T9 index, its matching and ranking, and one search screen's state (Spell mode, the
// filter, pages, the remote search after a pause). Made-up libraries only; the "remote" is a fake function.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build, match, nameWords, digitsOf, spelledOf, createSearch, toTokens } from '../src/search.js';

const it = (type, n, name, sub) => ({ uri: `example://${type}/${n}`, name, sub, type, image: `https://img.example/${type}-${n}.jpg` });
const LIB = {
  artists: [it('artist', 1, 'Nova Guettard'), it('artist', 2, 'Daft Example'), it('artist', 3, 'Mira Holt'), it('artist', 4, 'AC/DC Tribute Band')],
  albums: [it('album', 1, 'Guess Again', 'Mira Holt'), it('album', 2, 'Home Fields', 'Ada Vance'), it('album', 3, 'Café Nights', 'Mira Holt')],
  playlists: [it('playlist', 1, 'Good Morning'), it('playlist', 2, 'Gone Fishing')],
  tracks: [it('track', 1, 'Home', 'Ada Vance'), it('track', 2, 'Good', 'Mira Holt'), it('track', 3, 'Gone', 'Nova Guettard'), it('track', 4, 'Titan Sky', 'Nova Guettard'), it('track', 5, 'Hood Lights', 'Ada Vance')],
  radios: [it('radio', 1, 'Example FM')],
  recent: [],
  favourites: []
};
const names = (r) => r.map((x) => x.item.name);

test('words and keys', () => {
  assert.deepEqual(nameWords('AC/DC Tribute Band'), ['acdc', 'tribute', 'band']);
  assert.deepEqual(nameWords('Café  Nights'), ['cafe', 'nights']);
  assert.equal(digitsOf('guetta'), '483882');
  assert.equal(digitsOf('nova'), '6682');
  assert.deepEqual(toTokens('3238 1 7865').map((t) => t.d).join(''), '323817865');
});

test('a prefix of any word matches; 1 separates words; keys run on into the next word', () => {
  const idx = build(LIB);
  assert.ok(names(match(idx, '483')).includes('Nova Guettard'), 'gue… of the second word');
  assert.ok(names(match(idx, '6682 1 4838')).includes('Nova Guettard'), 'nova guet…');
  assert.ok(names(match(idx, '66824838')).includes('Nova Guettard'), 'nova guet… without the 1');
  assert.ok(names(match(idx, '66 1 48')).includes('Nova Guettard'), 'a 1 may cut a word short');
  assert.ok(!names(match(idx, '6682 1 7')).includes('Nova Guettard'), 'the next word must match');
  assert.ok(names(match(idx, '2232')).includes('AC/DC Tribute Band'), 'punctuation dropped');
  assert.ok(names(match(idx, '2233')).includes('Cafe Nights'.replace('e', 'é')), 'accents folded');
  assert.deepEqual(match(idx, ''), []);
  assert.deepEqual(match(idx, '1'), [], 'only a separator: nothing');
});

test('ambiguity: 4663 is good / home / gone / hood, whole words first, then recency, then the shortest name', () => {
  const idx = build(LIB);
  const r = match(idx, '4663');
  // every whole word (Home, Good, Gone, Hood…) before the cut ones (Good Morning is whole too: "good" is a word)
  const whole = r.filter((x) => x.whole).map((x) => x.item.name), cut = r.filter((x) => !x.whole).map((x) => x.item.name);
  assert.ok(r.findIndex((x) => !x.whole) === -1 || r.findIndex((x) => !x.whole) > r.findLastIndex((x) => x.whole), 'whole words before cut ones');
  assert.ok(whole.includes('Home') && whole.includes('Good') && whole.includes('Gone') && whole.includes('Hood Lights'));
  // no recency: the shortest names first (Gone, Good, Home are all 4; then alphabetical)
  assert.deepEqual(whole.slice(0, 3), ['Gone', 'Good', 'Home']);
  assert.ok(cut.length === 0 || cut.every((n) => !['Home', 'Good', 'Gone'].includes(n)));
  // played recently: Home comes first, then a favourite (Gone), then the rest
  const idx2 = build({ ...LIB, recent: [LIB.tracks[0]], favourites: [LIB.tracks[2]] });
  assert.deepEqual(names(match(idx2, '4663')).slice(0, 3), ['Home', 'Gone', 'Good']);
});

test('a whole word beats a cut one, even when the cut one was played', () => {
  const idx = build({ ...LIB, recent: [LIB.albums[1]] }); // "Home Fields", played
  const r = match(idx, '4663 1 3');
  assert.equal(r[0].item.name, 'Home Fields'); // home + f…: whole first word, the last cut is the prefix being typed
  const r2 = match(idx, '466');
  assert.equal(r2[0].item.name, 'Home Fields', 'nothing whole: recency first');
});

test('a library item beats one from outside', () => {
  const idx = build(LIB);
  const s = createSearch({ index: () => idx });
  for (const d of '4663') s.key(d);
  s.st.remote = { q: 'good', items: [it('track', 90, 'Goo', 'Outside Band'), it('track', 91, 'Good', 'Elsewhere')] };
  const r = s.results();
  assert.ok(r.findIndex((x) => !x.lib) > r.findLastIndex((x) => x.lib), 'outside results after every library one');
  assert.ok(r.some((x) => x.item.name === 'Good' && !x.lib && x.item.sub === 'Elsewhere') === false, 'same kind and name as a library item: dropped');
});

test('one entry per item across lists, with its recency and favourite', () => {
  const idx = build({ ...LIB, recent: [LIB.tracks[1], LIB.tracks[1]], favourites: [LIB.tracks[1]] });
  const goods = idx.entries.filter((e) => e.item.name === 'Good');
  assert.equal(goods.length, 1);
  assert.equal(goods[0].recent, 0);
  assert.equal(goods[0].fav, true);
});

test('the filter keeps one kind', () => {
  const idx = build(LIB);
  assert.deepEqual([...new Set(match(idx, '4663', { filter: 'track' }).map((x) => x.item.type))], ['track']);
  assert.deepEqual(names(match(idx, '4663', { filter: 'playlist' })).sort(), ['Gone Fishing', 'Good Morning']);
});

test('spelled letters: what the best match spells, or the exact letters in Spell mode', () => {
  const idx = build(LIB);
  assert.equal(spelledOf(match(idx, '483'), toTokens('483')), 'gue');
  assert.equal(spelledOf(match(idx, '6682 1 48'), toTokens('6682 1 48')), 'nova gu');
  assert.equal(spelledOf([], [{ d: '4', ch: 'h' }, { d: '6', ch: 'o' }]), 'ho');
  assert.equal(spelledOf([], toTokens('999')), null);
});

test('Spell mode: the same key again moves to its next letter, exact letters only', () => {
  let t = 0;
  const idx = build(LIB), s = createSearch({ index: () => idx, now: () => t });
  s.spell();
  s.key('4'); t += 300; s.key('4'); // h
  t += 2000; s.key('6'); t += 300; s.key('6'); t += 300; s.key('6'); // o
  assert.equal(s.line(), 'HO');
  assert.ok(names(s.results()).every((n) => /^ho/i.test(n) || / ho/i.test(n)), 'only names spelled h o');
  assert.ok(names(s.results()).includes('Home') && !names(s.results()).includes('Good'));
  t += 2000; s.key('1'); assert.equal(s.st.tokens.at(-1).ch, ' ');
  s.del(); s.del(); assert.equal(s.line(), 'H');
  s.spell(); s.key('6'); // back in T9: a digit key, any of its letters
  assert.ok(names(s.results()).includes('Home') && names(s.results()).includes('Hood Lights'));
});

test('pages of four, the line, delete and clear', () => {
  const idx = build(LIB), s = createSearch({ index: () => idx });
  assert.equal(s.line(), '');
  for (const d of '4') s.key(d);
  const p = s.page();
  assert.equal(p.rows.length, 4);
  assert.ok(p.total >= 2);
  s.turn(1); assert.equal(s.page().pg, 1);
  s.turn(5); assert.equal(s.page().pg, p.total - 1, 'clamped');
  s.key('6'); assert.equal(s.page().pg, 0, 'a key goes back to the first page');
  s.key('9'); s.key('9'); s.key('9');
  assert.equal(s.line(), '46999', 'no match: the digits');
  assert.equal(s.page().n, 0);
  assert.equal(s.del(), true); s.clear(); assert.equal(s.empty(), true); assert.equal(s.del(), false);
  assert.equal(s.cycleFilter(), 'Artists'); for (let i = 0; i < 4; i++) s.cycleFilter(); assert.equal(s.filterName(), 'All');
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
test('the remote search: after a pause, with 3 keys or more, the letters the best match spells; stale answers ignored', async () => {
  const idx = build(LIB), asked = [];
  let release = [];
  const remote = (q) => { asked.push(q); return new Promise((r) => release.push(() => r([it('artist', 77, `${q} Outside`), it('track', 78, 'Unrelated Song')]))); };
  let changes = 0;
  const s = createSearch({ index: () => idx, remote, pause: 30, onChange: () => changes++ });
  s.key('4'); s.key('8'); await sleep(50);
  assert.deepEqual(asked, [], 'two keys: no search');
  s.key('3'); await sleep(10); s.key('8'); // typed again before the pause ran out: one search, for 4838
  await sleep(50);
  assert.deepEqual(asked, ['guet']);
  assert.equal(s.pending(), true);
  release.shift()();
  await sleep(5);
  assert.equal(changes, 1);
  const r = s.results();
  assert.equal(r.at(-1).item.name, 'Unrelated Song', 'one that the keys do not spell comes last');
  assert.ok(r.some((x) => x.item.name === 'guet Outside' && !x.lib));
  // a key while a search is out: its answer is ignored, and the new keys search again
  s.key('8'); await sleep(50);
  assert.deepEqual(asked, ['guet', 'guett']);
  s.key('2'); // stale now
  release.shift()(); await sleep(5);
  assert.equal(changes, 1, 'the stale answer was dropped');
  await sleep(50);
  assert.deepEqual(asked, ['guet', 'guett', 'guetta']);
  release.shift()(); await sleep(5);
  assert.equal(changes, 2);
  assert.equal(s.st.remote.q, 'guetta');
  // nothing in the library spells the keys (T9): no letters, so no remote search
  s.clear(); for (const d of '999') s.key(d); await sleep(50);
  assert.equal(asked.length, 3);
  // Spell mode: the exact letters
  s.clear(); s.spell(); s.key('7'); s.key('8'); s.key('2'); await sleep(50);
  assert.equal(asked.at(-1), 'pta');
  release.shift()(); await sleep(5);
});

test('a failing remote search leaves the library results alone', async () => {
  const idx = build(LIB);
  const s = createSearch({ index: () => idx, remote: () => Promise.reject(new Error('offline')), pause: 10 });
  for (const d of '466') s.key(d);
  const before = names(s.results());
  await sleep(40);
  assert.deepEqual(names(s.results()), before);
  assert.equal(s.st.remote.failed, true);
});

// 20 Dec: smart multi-tap: the names found put the likely letters first, offer words to finish, and an idle list
test('smart typing: likely letters first, word completions, idle list', async () => {
  let t = 0;
  const remote = async () => [it('artist', 9, 'Brina Example'), it('artist', 8, 'Bruno Example'), it('track', 9, 'Bright Lights', 'Nova Guettard')];
  const idle = [it('album', 7, 'Picked Before')];
  const s = createSearch({ index: () => build({}), remote, spell: true, smart: true, idle: () => idle, pause: 1, min: 1, tap: 1000, now: () => t, per: 3 });
  assert.deepEqual(names(s.results()), ['Picked Before'], 'idle list before any key');
  s.key(2); t += 100; s.key(2); t += 2000; s.key(7); t += 100; s.key(7); t += 100; s.key(7); t += 2000; // B, R (nothing found yet)
  assert.equal(s.line(), 'BR');
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(s.completions(), ['brina', 'bruno', 'bright']);
  assert.equal(s.label('4'), 'ghI', 'I continues BR');
  s.key(4); // one press: I, not G
  assert.equal(s.line(), 'BRI');
  t += 2000;
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(s.complete(0), 'brina');
  assert.equal(s.line(), 'BRINA ');
  s.clear();
  assert.equal(s.label('4'), 'GHI', 'nothing to go by: plain capitals');
});

// 21 Dec (D): results() is kept while nothing it is made from changes, and follows items added to the search's list
test('results are kept between polls and follow items added later', async () => {
  let items;
  const remote = async () => (items = [it('artist', 9, 'Brina Example'), it('track', 9, 'Bright Lights', 'Nova Guettard')]);
  const idx = build({}), s = createSearch({ index: () => idx, remote, spell: true, pause: 1, min: 1 });
  s.key(2); await new Promise((r) => setTimeout(r, 20));
  const a = s.results();
  assert.ok(a.length >= 2);
  assert.equal(s.results(), a, 'the same list when nothing changed');
  s.st.remote.items.push(it('playlist', 9, 'Best Of'));
  const b = s.results();
  assert.notEqual(b, a);
  assert.deepEqual(names(b), [...names(a), 'Best Of']);
  s.cycleFilter();
  assert.notEqual(s.results(), b, 'a new filter: made again');
});
