> **20 Dec, changed after trying it:** T9 failed for names outside the library (BRIT for Britney showed "2748" and
> found nothing: no library name spelled it, so there were no letters to search with). Search now uses **exact
> letters by multi-tap** (2 = a, b, c, 2; 1 = a space; the same key within 0.9 s moves on) and Music Assistant's search
> **300 ms after every letter, from the first**. Without playlists MA answers a 1-3 letter prefix in about 0.3 s, best
> known first ("bri": Britney Spears; "d": David Guetta); with playlists it took about 4 s, so playlists are searched
> only with the Playlists filter. Answers are cached per query for 10 minutes. MA throttles bursts (about 25 calls in a
> few seconds stalled it for 8 s), so it is one search per pause. The T9 matcher in src/search.js stays (tests, and
> library matching of the exact letters). Tried and dropped: an English letter-pair model to guess letters, and a
> dictionary from popular Spotify playlists.
>
> **20 Dec, later (the owner chose them):** the names found guide the typing (`smart` in createSearch). Each key's
> letters that continue the word being typed come first in its cycle and show in capitals on the key ("ghI" after BR;
> the order is fixed at a key's first press), three suggested words finish the word (a tap puts it in with a space),
> and before a key the rows show recent search picks (data/brain/search-recent.json) then recently played. Three
> result rows now, the word line under them. Messages go in the centred foot line.

# Music search on the remote: plan (20 Dec), built 20 Dec

**Status: built** (the owner approved the plan with two decisions: T9 over the library plus Music Assistant's search
after a pause; the Search entry on Library). Checked offline only (unit tests, snapshots, previews from made-up data)
and with read-only calls to the real Music Assistant; **not yet tried on the remote**. What was built, and where it
differs from the plan below, is in "As built" at the end.

## The problem

The remote has a 480 × 800 touch screen, a D-pad with OK, and no letter keys. A full A–Z keyboard would need about 36 px keys, which are too small to hit reliably on this screen (STYLE: touch targets are 72 px). Every key press is a round trip: UDP to the server, then the next guidata poll. Typing must therefore take as few presses as possible, and each press may change only text variables, never the layout.

## Recommendation: T9 over what you can play, with the results growing as you type

**The screen** (one new screen, `search`, reached from a Search tile on Library):

```
  ‹  Search                    (header)
  ┌──────────────────────────────────┐
  │ GUET▌            Artists·Albums… │  ← the letters the best match spells; the filter
  └──────────────────────────────────┘
  ┌ [art] David Guetta      Artist   ┐  ← 4 result rows (native text; cover pictures
  ├ [art] Guetta Blaster    Album    ┤     come from the card cache as today)
  ├ [art] Titanium          Track    ┤
  └ [art] …                          ┘
  ┌──────┬──────┬──────┐
  │ 1 ␣  │ 2abc │ 3def │  ← 3 × 4 keypad, 148 × 72 keys (big targets)
  │ 4ghi │ 5jkl │ 6mno │
  │7pqrs │ 8tuv │9wxyz │
  │  ⌫   │ 0 ⌕  │ Clear│
  └──────┴──────┴──────┘
```

- **Typing:** each key adds a digit and the server answers with the best matches. "Guetta" is `4 8 3 8 8 2`, but `4 8 3` already brings up David Guetta. `1` separates words ("daft punk" = `3238 1 7865`, or just `7865`, since a match on any word counts).
- **Matching** on the server, against a T9 index of everything playable by name:
  - the library: artists, albums, playlists, tracks;
  - favourites, radio stations, and recently played.
  - Each name is stored as digit strings per word ("david guetta" → `32843`, `488382`). A key sequence matches when it is a prefix of a word, or a run of words split by `1`.
  - Ranking: whole-word match first, then a library item over a provider-only one, then recently or often played, then shortest name.
  - Building the index from the cached lists takes milliseconds; it is rebuilt when MA's library changes.
- **Beyond the library (Spotify):**
  - Pure T9 can't search Spotify: there is no word list to decode the digits against. So the letters that the best library match spells (shown in the input line) go to MA's `music/search` once the typing pauses (about 600 ms) and at least 3 keys are in. Its results join the list below the library's, marked "Spotify".
  - For words that aren't in the library at all, a **"Spell" toggle** (hold `0`) switches the same keypad to multi-tap (press 2 twice for B) for exact letters. It is slower but always works.
- **D-pad:** the four result rows and the 12 keys are focus stops. Up and down move between results and keys. OK on a result opens it (artist, album or playlist: the item screen; a track or station: it plays). Hold OK adds it to the queue, as the lists do now. CH+/CH− page the results. BACK deletes a digit, and goes back once the line is empty.
- **The filter chip** (Artists · Albums · Tracks · Playlists · All) narrows the results. Tapping it cycles through the five.

## Why this rather than the alternatives

| Option | Presses for "Guetta" | Notes |
|---|---|---|
| **T9 over the library (this plan)** | 3 | Few wrong guesses, because it only has to match names you have. |
| Multi-tap A–Z on the same keypad | 12 | Kept as the "Spell" fallback. |
| Full on-screen QWERTY | 6, on small keys | 36 px keys on this panel lead to missed taps; it needs a second layout for numbers. |
| Letter wheel / D-pad alphabet | 20+ | Slow. |
| Voice | – | The remote has no microphone. A phone or HA Assist could fill the same search screen later. |
| Type on a phone (HA or admin page) | – | A good extra: a "search from phone" field on the admin page could drive this screen's results. Not the main way. |

## How it fits the engine

- **Layout:** fixed. Twelve native keys (`nb`/`gb`), four result rows (native text plus one cover each), and the input line as a text variable. A key press changes variables only, so nothing rebuilds and the update lands at the next poll (≈ 100 ms while the remote is awake).
- **Actions:** `zzs.k.<0-9>`, `zzs.del`, `zzs.clr`, `zzs.ok.<row>`, `zzs.add.<row>`, `zzs.filter`, `zzs.spell`. The keys go through the existing UDP path with no throttle, because each press counts. The server keeps a per-session digit buffer.
- **Opening a result:** this reuses the item screen and `play:` actions as they are.
- **Providers:**
  - Music Assistant: full support.
  - `providers.music: ha` (Phase 3): only HA's `media_player.browse_media` search where the integration supports it; otherwise no Search tile.

## Build steps (about two days of work)

1. A T9 index module (`src/search.js`): build, match, rank, with unit tests on made-up libraries (ambiguity cases: 4663 = "good"/"home"/"gone").
2. MA wiring: the index fed from the library lists already cached; `music/search` after the pause, cancelled when a new key arrives.
3. The screen: keypad, rows, input line, filter, Spell mode; snapshots; focus stops; a Search tile on Library (a fifth tile, or replacing the least-used one: **to decide**).
4. Try it on the remote and tune the ranking and the pause length.
5. Later: the admin page's "search from phone" box.

## Open questions

- **Where the Search tile goes:** add it to Library (Recommended) or put it on Home.
- **Covers in results:** with covers (Recommended; they come from the card cache, so they're mostly instant) or text only (fastest).
- **Spotify:** should results beyond the library appear automatically after the pause (Recommended), or only when you press "More from Spotify"?

## As built (20 Dec)

**Files.** `src/search.js` (the T9 index: `build`, `match`, `rank`, and `createSearch`, one search screen's state:
keys, Spell mode, filter, page, the remote search after the pause), `test/search.test.mjs` (made-up libraries,
including the 4663 good / home / gone / hood case), the screen `search` in `src/ui.js`, `ma.search()` in `src/ma.js`
(read-only `music/search`), and `screens/search.xml` + `screens/search-typed.xml` in every snapshot suite with Music
Assistant (`test/snapshot/render.mjs` types 4 8 3 and fails if a key changed the layout).

**As planned.** T9 over recently played, favourites, playlists, albums, artists, stations and library tracks (the
lists `ui.js` already caches; the index is rebuilt when one of them is loaded anew; 99 names of the real library in
1 ms, a match well under 1 ms). Ranking: whole-word match, then library over outside, then recently played (its place
in Recently played; a favourite counts as often played, after any recent item), then the shortest name. After 600 ms
without a key and with 3 keys or more, the letters the best match spells go to `music/search`; a key meanwhile makes
the answer stale (ignored) and starts the pause again. Results beyond the library come after every library result,
marked with their provider in the second line ("Track - Artist - Spotify"). Four result rows (cover picture through
the card path, name and line as native text), a 3 x 4 keypad of native keys, focus stops on the rows and keys, OK
opens an artist / album / playlist on the item screen and plays a track or station (Now playing follows), held OK
queues, CH+ / CH- page, BACK deletes a key and leaves once the line is empty. A key, Delete, Clear, the filter and Spell
change variables only: no layout goes out (checked on the real guidata path: 400 to 800 B an answer).

**Different from the plan.**
- **The typed line and the filter chip are in the header**, not in a row of the page: the line is the title variable
  `ksq` ("GUE_"; "Search" when empty), the chip a header button with the variable `ksf` on it. That leaves room for
  the four 72 px rows, the keypad (keys 144 x 72, 8 apart; the plan's 148) and the foot line.
- **MENU cycles the filter too.** The chip is in the header, so it is touch only, not a focus stop.
- **Spell is held OK on the 0 key** (the focus on it), as the plan's "hold 0". A tap on the touch screen cannot hold,
  so Spell has no touch way in (see the open question below). Tapping 0 types the digit 0. **Held OK on Delete clears.**
- **Matching is a little looser:** without a 1 the keys run on into the next word ("32387865" finds Daft Punk), and a
  1 may cut a word short ("32 1 78"); a cut word never ranks as a whole-word match.
- **Results from the remote search** that the keys spell come first, then the rest in Music Assistant's order (an
  artist's other names, "Titanium" for "guet"); one already in the library index is left out.
- **No search glyph:** the firmware fonts have no magnifier, so the Library entry is a full-width native button
  "Search" under Queue and Speakers (stop 8: the stops before it keep their numbers).
- **The item screen's BACK now asks the server** (`zzbl.item`): with `native` it still goes to the list at once, and
  the server follows with a jump back to Search when the item was opened from there.
- **gui_xml grows by about 42 kB** (the house: 182 -> 224 kB pretty-printed, 83 -> 100 screens): the 16 focus copies
  of the new screen. `instant`'s 330 kB / 133 screens felt slower on the remote (KNOWLEDGE, 17 Dec), so watch screen
  opening times after the reload. `GUI_LAYOUT` is bumped (houses with Music Assistant only), so the remote is asked to
  reload.
- **Music Assistant's search is slow:** 4.4 s for "guet" on the real house (Spotify). The first row says
  "Searching..." meanwhile; the library results are there at once.

**Still open.**
- A touch way into Spell (for example a tap on the typed line), if it is wanted without the D-pad.
- Ranking: a played track can come before its artist ("483": a David Guetta remix before David Guetta, because the
  track was played recently). Try it, then decide whether artists should come first among equals.
- The pause (600 ms) and the 3 keys: to tune on the remote.
- `providers.music: ha` has no Search (no Library either); the admin page's "search from phone" box is not built.
