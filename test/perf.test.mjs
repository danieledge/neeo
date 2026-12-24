// npm test     The speed work of 21 Dec: each change that can be checked off the remote, in a scratch copy of the code
// with the fake house (test/snapshot/fake-house.mjs, offline and dry). The checks themselves are in
// test/snapshot/perf.mjs; the pure ones (LZ4, settings cache) are here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { at, scratch } from './snapshot/scratch.mjs';
import { lz4Block, from4zl } from '../src/fourzl.js';

const NATIVE = 'warmup icons shapes jpeg rgb3 native overtext applogos overdisc fwv2 fwinfo adaptive pickup doorbell scenes smartkeys heroart neutral dither volbar upnext predict';

/** Run checks in one child process; options = the ui-options words, scenario as fake-house.mjs knows them. */
function perf(checks, { options = NATIVE, scenario = 'music', config = at('config.example.yaml'), env = {}, fw = 'v6' } = {}) {
  const root = scratch({ config: { 'config.yaml': config }, options, fw });
  try {
    const out = execFileSync(process.execPath, [at('test', 'snapshot', 'perf.mjs')], {
      env: { PATH: process.env.PATH, HOME: root, TZ: 'Europe/London', LANG: 'C.UTF-8', NEEO_DRYRUN: '1', NEEO_THEME: 'night',
        MA_URL: 'http://ma.example', MA_TOKEN: 'perf', ATV_BRIDGE_URL: 'http://atv.example', HA_DASH_URL: 'http://hadash.example',
        SNAP_ROOT: root, SNAP_SCENARIO: scenario, SNAP_TIME: String(Date.parse('2026-12-20T20:30:00Z')), PERF_CHECKS: checks.join(','), ...env },
      cwd: root, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe']
    });
    const r = JSON.parse(out.trim().split('\n').pop());
    for (const [k, v] of Object.entries(r.results)) if (v?.error) throw new Error(`${k}: ${v.error}`);
    return r;
  } catch (e) { if (e.stdout != null) throw new Error(`perf ${checks} failed (${e.status}): ${e.stdout}\n${e.stderr}`); throw e; }
  finally { rmSync(root, { recursive: true, force: true }); }
}

test('3: the Firmware screen pings the remote only while it is shown', () => {
  const { results } = perf(['fwping']);
  assert.equal(results.fwping.pingsWhileOnHome, 0, 'uiWarm or a poll on Home ran the ping');
  assert.equal(results.fwping.pingsOnFw, 1, 'the Firmware screen did not ping');
});

test('7: ui-options is read at most once a second, and a change still counts', () => {
  const { results } = perf(['optcache']);
  assert.ok(results.optcache.perFivePolls <= 1, `ui-options read ${results.optcache.perFivePolls} times in five polls`);
  assert.equal(results.optcache.had, false);
  assert.equal(results.optcache.seen, true, 'a word written to ui-options was not seen after 1.1 s');
});

test('10: gui_xml no longer carries the unreachable Regulatory screen', () => {
  const { results } = perf(['regulatory']);
  assert.deepEqual(results.regulatory, { regulatory: false, grid0: false, settings: true, systeminfo: true });
});

test('F1: while a firmware install is due or under way no warm-up layouts or pictures go', () => {
  assert.deepEqual(perf(['hold']).results.hold, { heavy: true, extra: 0, after: true });
});

test('P1: the slide between screens is 150 ms (guiConfig scrollingDuration, added or replaced)', () => {
  const { results } = perf(['scrolling']);
  assert.deepEqual(results.scrolling, { added: ['scrollingDuration="150"'], replaced: ['scrollingDuration="150"'], start: true });
});

test('13: the logs rotate by size (one old copy)', () => {
  const { results } = perf(['logrotate']);
  // 25 lines of 100 B with a 1000 B limit: rotated at lines 11 and 21, so 5 lines now and 10 in the old copy
  assert.deepEqual(results.logrotate, { now: 500, old: 1000, older: -1 });
});

test('11: camera stills are asked for 896 px wide', () => {
  const { results } = perf(['camwidth']);
  assert.match(results.camwidth.url, /\/api\/camera_proxy\/camera\.example\?width=896$/);
});

test('12: a card from our own /img picture gets its bytes in-process', () => {
  const { results } = perf(['ownimg']);
  assert.equal(results.ownimg.viaHttp, false, 'the card fetched /img over HTTP');
  assert.equal(results.ownimg.bridge, 3, 'state, artwork, state from the bridge');
  assert.ok(results.ownimg.rgb[0] > 240 && results.ownimg.rgb[1] < 20 && results.ownimg.rgb[2] < 20, `not the red picture: ${results.ownimg.rgb}`);
});

test('1: a pick-up after a nap jumps without rebuilding the screen it leaves, and the target opens without a layout', () => {
  const { results } = perf(['wake']);
  assert.deepEqual(results.wake, { jumpToNp: true, jumpHasHomeLayout: false, jumpHasNpValues: true, openHasLayout: false });
});

test('5: on the dock the pick-up target (Now playing) is kept current', () => {
  const { results } = perf(['docked']);
  assert.equal(results.docked.seen, true);
});

test('6: a card keeps only the picture the remote gets; a PNG is drawn on request', () => {
  const { results } = perf(['rawcard']);
  assert.deepEqual(results.rawcard, { keys: ['z'], png: 'PNG' });
});

test('18: shuffle and play: shuffle asked for only when it is off, and always before play', () => {
  const { results } = perf(['shuffleplay']);
  assert.deepEqual(results.shuffleplay, { whenOff: ['player_queues/shuffle', 'player_queues/play_media'], whenOn: ['player_queues/play_media'] });
});

test('A: 4ZL pixel work in a worker: same bytes, the event loop held up less', () => {
  const { results } = perf(['worker']);
  assert.deepEqual(results.worker.same, [true, true, true]);
  assert.ok(results.worker.workerMs < results.worker.inlineMs, JSON.stringify(results.worker));
  console.log('# worker', JSON.stringify(results.worker));
});

test('A: warm-up renders wait in a queue, a card the remote asks for does not', () => {
  const { results } = perf(['priority']);
  assert.equal(results.priority.queued, 12); // 2 drawing, 10 waiting
  console.log('# priority', JSON.stringify(results.priority));
});

test('C: clean() with its ASCII shortcut gives the same text', () => {
  assert.deepEqual(perf(['clean']).results.clean, { bad: [] });
});

test('E: queue and items asked for together, the items again only if the queue moved', () => {
  const { results } = perf(['queue']);
  assert.deepEqual(results.queue.same, { sent: ['player_queues/get_active_queue', 'player_queues/items@0'], first: 'q1', start: 0 });
  assert.equal(results.queue.moved.sent.at(-1), 'player_queues/items@3');
  assert.equal(results.queue.moved.start, 3);
});

test('B: scene steps run side by side, in order within a chain; lights at 0 % go out in one call', () => {
  const { log, parallel, movie } = perf(['plan']).results.plan;
  const at = (x) => log.indexOf(x);
  assert.ok(parallel, 'the chains did not overlap');
  assert.ok(at('-tv on') < at('+open app'), 'the app opened before the TV was on');
  assert.ok(at('-group') < at('+play'), 'played before the speakers were grouped');
  assert.ok(at('-IR amp on') < at('+IR amp input'), 'IR out of order');
  assert.ok(at('+lamp') < at('-tv on'), 'the lamp waited for the TV');
  assert.deepEqual(movie.filter((x) => x.startsWith('off:') || x.startsWith('light.')), ['off: light.lounge_ceiling, light.lounge_reading|light:light.lounge_ceiling,light.lounge_reading', 'light.lounge_lamps 20%|light:light.lounge_lamps']);
});

test('K: a warm-up run with its screens built once a run does the same work', () => {
  const w = perf(['warmcost']).results.warmcost;
  console.log('# warmcost', JSON.stringify(w));
  // layouts 6 -> 8 on 21 Dec: WARM_AREA_MAX 12 000 warms Lights and the Queue too
  assert.deepEqual({ done: w.done, layouts: w.layouts, had: w.had, tried: w.tried }, { done: true, layouts: 8, had: 12, tried: 12 });
  assert.ok(w.maxLen <= 11_700, `a warm-up answer of ${w.maxLen} B: larger than the remote has taken (11.7 kB)`);
  assert.equal(w.maxPics, 3, 'J: up to three pictures offered in one answer');
});

test('I: the record of the remote\'s pictures is kept over a gui_xml fetch and checked', () => {
  const h = perf(['held']).results.held;
  assert.ok(h.before > 0);
  assert.deepEqual({ ...h, before: 0 }, { before: 0, afterReset: h.before, afterCheck: h.before, afterOne: h.before, probe: true,
    said: ['no refetch, its picture cache survived', 'its picture cache did NOT survive'] });
});

test('H: Cameras opens at once with the last snapshot, the new one set in place; a ring asks for a snapshot', () => {
  // (the first answer need not carry the pictures: the remote still has the last ones set, since 8 values go on change)
  const r = perf(['cams']).results.cams;
  assert.deepEqual({ ...r, firstPic: undefined }, { firstPic: undefined, placeholder: false, asked: true, swapped: true, relayout: false, ring: true });
});

test('L: Home\'s hero goes at 3 bytes a pixel (with no565), the same pixels as at 4', () => {
  const r = perf(['hero3'], { options: NATIVE + ' no565' }).results.hero3;
  console.log('# hero3', JSON.stringify(r));
  assert.deepEqual({ hero: r.hero, q: r.q, diff: r.diff, alpha: r.alpha }, { hero: true, q: '3', diff: 0, alpha: 0 });
  assert.ok(r.bytes3 < r.bytes4);
});

test('3: opaque page cards without a photo go as RGB565: the same screen pixels as at 3 and 4 bytes, per kind', () => {
  for (const options of [NATIVE, NATIVE.replace(' dither', '')]) {
    const r = perf(['cards565'], { options }).results.cards565;
    console.log('# cards565', options.includes('dither') ? 'dither' : 'no dither', JSON.stringify(r));
    for (const kind of ['hero', 'logo']) assert.ok(r[kind], `${kind}: a q '2' card`);
    for (const [kind, x] of Object.entries(r)) {
      assert.equal(x.fmt, 2, kind); assert.equal(x.decoded, true, kind);
      assert.equal(x.q3, 0, `${kind}: same pixels as the 3-byte card`); assert.equal(x.q4, 0, `${kind}: same pixels as the 4-byte card`);
    }
  }
});

test('16 / 6: guidata answers over 16 kB are gzipped when the request takes gzip; smaller ones go plain', () => {
  const r = perf(['gzip']).results.gzip;
  console.log('# gzip', JSON.stringify(r));
  assert.equal(r.min, 16000);
  assert.ok(r.midSize > 1500, 'a layout answer');
  if (r.mid !== 'over') assert.equal(r.mid, null, 'a layout under 16 kB goes plain');
  assert.ok(r.bigSize > 16000);
  assert.equal(r.gz, true);
  assert.ok(r.gzSize < r.bigSize / 2);
  assert.equal(r.noAsk, null);
  assert.equal(r.small, null);
});

test('8 / P2: the header\'s values are an area of its own: in the layout, then on change only, current while away', () => {
  const r = perf(['idle8']).results.idle8;
  console.log('# idle8', JSON.stringify(r));
  assert.deepEqual(r, { clockInLayout: true, resent: 0, clockAfterMinute: true, moveSends: false, clockWhileAway: true, backClock: true, backLayout: false, oldElements: false });
});

test('P2: no header holds a value; such screens have their parts 70 px lower and the header area Cloned', () => {
  const r = perf(['hdgui'], { options: NATIVE + ' instant' }).results.hdgui;
  console.log('# hdgui', JSON.stringify(r));
  assert.deepEqual(r.bad, []);
  assert.ok(r.lowered && r.clones && r.twins > 0, JSON.stringify(r));
});

test('2: PLAY/PAUSE on Now playing sets two values instead of sending a new layout', () => {
  assert.deepEqual(perf(['pp']).results.pp, { layout: false, hiddenVals: 2, signs: 2 });
});

// 4: the LZ4 encoder before 21 Dec, kept to prove the faster one writes the same bytes
function lz4Old(src, stride = 0) {
  const n = src.length, out = [], table = new Int32Array(1 << 16).fill(-1);
  const LAST_LITERALS = 5, MF_LIMIT = 12;
  const hash = (i) => ((Math.imul(src.readUInt32LE(i), 2654435761) >>> 16) & 0xffff);
  const putLen = (len) => { while (len >= 255) { out.push(255); len -= 255; } out.push(len); };
  let anchor = 0, i = 0;
  while (i + MF_LIMIT < n) {
    const h = hash(i), cur = src.readUInt32LE(i);
    let ref = table[h];
    table[h] = i;
    const mlen = (r) => { if (r < 0 || i - r > 65535 || src.readUInt32LE(r) !== cur) return 0; let l = 4; while (i + l < n - LAST_LITERALS && src[r + l] === src[i + l]) l++; return l; };
    let len = mlen(ref);
    if (stride && stride <= 65535 && i >= stride) { const l2 = mlen(i - stride); if (l2 > len) { len = l2; ref = i - stride; } }
    if (len < 4) { i++; continue; }
    const lit = i - anchor, m = len - 4;
    out.push(((lit >= 15 ? 15 : lit) << 4) | (m >= 15 ? 15 : m));
    if (lit >= 15) putLen(lit - 15);
    for (let k = anchor; k < i; k++) out.push(src[k]);
    const off = i - ref;
    out.push(off & 255, off >> 8);
    if (m >= 15) putLen(m - 15);
    i += len; anchor = i;
  }
  const lit = n - anchor;
  out.push((lit >= 15 ? 15 : lit) << 4);
  if (lit >= 15) putLen(lit - 15);
  for (let k = anchor; k < n; k++) out.push(src[k]);
  return Buffer.from(out);
}

test('4: the faster LZ4 encoder writes byte for byte what the old one wrote', () => {
  let seed = 7;
  const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 24;
  const cases = [];
  for (const n of [0, 1, 5, 12, 13, 14, 20, 300, 4096]) cases.push([Buffer.from(Array.from({ length: n }, rnd)), 0]);
  const w = 64, h = 48;
  const flat = Buffer.alloc(w * h * 4, 0x21), grad = Buffer.alloc(w * h * 4), noisy = Buffer.alloc(w * h * 3), rows = Buffer.alloc(w * h * 4);
  for (let i = 0; i < grad.length; i++) grad[i] = (i >> 6) & 255;
  for (let i = 0; i < noisy.length; i++) noisy[i] = (i % 7 === 0 ? rnd() : 40 + (i % 3));
  for (let y = 0; y < h; y++) for (let x = 0; x < w * 4; x++) rows[y * w * 4 + x] = y % 2 ? rnd() : rows[(y - 1 < 0 ? 0 : y - 1) * w * 4 + x];
  cases.push([flat, w * 4], [flat, 0], [grad, w * 4], [noisy, w * 3], [noisy, 0], [rows, w * 4], [Buffer.alloc(200_000, 5), 1024], [Buffer.alloc(70_000).map(() => rnd()), 0]);
  for (const [buf, stride] of cases) {
    const a = lz4Old(buf, stride), b = lz4Block(buf, stride);
    assert.ok(a.equals(b), `differs for ${buf.length} B, stride ${stride}`);
  }
  // and it still decodes (the remote's 4ZL: 16-byte header, then the block)
  const head = Buffer.alloc(16); head.write('4ZL\0', 0, 'latin1'); head.writeUInt16LE(w, 4); head.writeUInt16LE(h, 6); head.writeUInt32LE(rows.length, 8); head[12] = 1;
  const back = from4zl(Buffer.concat([head, lz4Block(rows, w * 4)]));
  const bgra = Buffer.from(rows); for (let i = 0; i < bgra.length; i += 4) { const r = bgra[i]; bgra[i] = bgra[i + 2]; bgra[i + 2] = r; }
  assert.ok(back.data.equals(bgra));
});

test('Q8: our gui_xml is gzipped once per text (the last two kept)', () => {
  assert.deepEqual(perf(['gzonce']).results.gzonce, { same: true, ok: true, evicted: true });
});

test('4: focus rings: progressBars at value 100 carry no backgroundColor / frameColor (drawn over at 100 %)', () => {
  assert.deepEqual(perf(['rings'], { options: NATIVE }).results.rings, { rings: true, withBg: 0 });
});

test('5: no warm-up layout for another screen while the open screen\'s pictures are still to come', () => {
  const r = perf(['openfirst'], { options: NATIVE + ' warmup' }).results.openfirst;
  console.log('# openfirst', JSON.stringify(r));
  assert.deepEqual(r, { pics: true, before: 0, after: true });
});

test('Q5: a rebuilt area says which element differs (and which attributes)', () => {
  const r = perf(['areadiff']).results.areadiff;
  assert.equal(r.same, 'same elements');
  assert.match(r.diff, /^element 2 of 4\/4 textView#h1 -> textView#h1 \[font: brico28 -> geist22\]/);
  assert.match(r.added, /^element 4 of 4\/5 \/screenContent -> button/);
});

test('Q2 / Q3: a corrective BACK jump waits for the usual parent\'s onLoad, slides 0, skips the parent\'s content', () => {
  const r = perf(['backfix']).results.backfix;
  console.log('# backfix', JSON.stringify(r));
  assert.deepEqual(r, { early: false, onHome: true, homeContent: false, late: true, again: true, againContent: false });
});

test('Q4: a keypress on Search sets its words and key labels in place, no rebuild', () => {
  const r = perf(['searchkeys']).results.searchkeys;
  console.log('# searchkeys', JSON.stringify(r));
  assert.equal(r.built, true);
  assert.equal(r.rebuilds, 0);
  assert.equal(r.sets, true);
  assert.equal(r.letterButtons, 0, 'no letter group as a button text');
  assert.equal(r.letterVars, true, 'ABC as a textView variable');
});

test('P3: while an action runs, and for a second after it ends, the remote is asked back in every answer', () => {
  const r = perf(['acting']).results.acting;
  console.log('# acting', JSON.stringify(r));
  assert.deepEqual(r, { idleActing: false, idleFresh: false, run: 'room.vol+', busyActing: true, busyFresh: true,
    stuck: false, lightRun: 'light', lightActing: true, settling: true, settled: false });
});

test('P5: a held volume key on a speaker steps from the level sent last (3 s), so no step is lost', () => {
  const r = perf(['roomvol']).results.roomvol;
  assert.deepEqual(r, { was: r.was, held: [r.was + 4, r.was + 8, r.was + 12], down: r.was + 8, later: r.was + 4 });
});

test('P4: answers to the remote\'s own requests carry no Access-Control-* headers (a 404 keeps the brain\'s set)', () => {
  assert.deepEqual(perf(['cors']).results.cors, { status: 200, length: '2', server: 'nginx', acao: 0, notFound: 404, notFoundAcao: 3 });
});

test('v15 live camera: the live address only when fw-running is v15 and only for the verified remote (v14, v13: the stills as now)', () => {
  const { results } = perf(['livecam'], { env: { UNIFI_PROTECT_URL: 'https://console.example', UNIFI_PROTECT_USERNAME: 'made-up', UNIFI_PROTECT_PASSWORD: 'made-up', UNIFI_PROTECT_FINGERPRINT: 'AB'.repeat(32) } });
  const r = results.livecam;
  assert.deepEqual(r.v15, { live: true, stills: false });
  assert.equal(r.v14.live, false); assert.equal(r.v14.stills, true);
  assert.equal(r.v13.live, false); assert.equal(r.v13.stills, true);
  assert.equal(r.v15other.live, false, 'a poll from another address than the verified remote never gets a live address');
  const P = r.presets; console.log('# presets', JSON.stringify(P));
  // 23 Dec (the wobble): the default preset (smooth) is 288 x 216 centred in the 448 x 336 place; sharp is 22 Dec's
  // 24 Dec: on v15..v19 (the copy) a size above 288 x 216 is cut to it; livebig lets it through (firmware v20 swaps)
  assert.deepEqual(P.default.shape.slice(2), [288, 216]); assert.deepEqual(P.livesharp.shape.slice(2), [288, 216]);
  assert.deepEqual(P['livesharp livebig'].shape.slice(2), [448, 336]);
  assert.deepEqual(P.livetiny.shape.slice(2), [224, 168]); assert.deepEqual(P['livebalanced livepoke=0'].shape.slice(2), [288, 216]);
  const big = P['livesharp livebig'];
  assert.equal(P.default.shape[0] - big.shape[0], 80); assert.equal(P.default.shape[1] - big.shape[1], 60);
  // the poke: a new id every 2 s on sharp (as other screens), every 10 s on smooth, none with livepoke=0 (11 s of polls)
  assert.ok(P.livesharp.pokeIds >= 5, `sharp: ${P.livesharp.pokeIds} poke ids`); assert.ok(big.pokeIds >= 5);
  assert.ok(P.default.pokeIds <= 2, `smooth: ${P.default.pokeIds} poke ids`);
  assert.equal(P['livebalanced livepoke=0'].pokes, 0);
  assert.equal(r.ffmpeg, 1 + 5, 'one frame source for the v15 visit, and one for each preset visit');
  assert.deepEqual(r.nolive, { live: false, stills: true }, '`nolive` in ui-options: stills on v15');
});

test('23 Dec: Heating: a step shows at once, a held arrow is one call when the arrows rest, OK steps the mode', () => {
  // (without `warmup`: a fresh server's warm-up run takes the idle answers from ahead() after 5 s, as after a reload)
  const { results: { heat } } = perf(['heat'], { options: NATIVE.replace('warmup ', '') });
  console.log('# heat', JSON.stringify({ ...heat, runs: undefined }));
  assert.deepEqual(heat.before, ['20', '20'], 'the dial and its number picture');
  // 24 Dec: the numbers go ahead nearest first, up to five steps either way, and the dials one step up and down
  assert.deepEqual(heat.aheadNums.slice(0, 2).sort(), ['19.5°', '20.5°'], `the first card's numbers one step down and up first: ${heat.aheadNums}`);
  assert.ok(['18°', '22.5°'].every((t) => heat.aheadNums.includes(t)), `five steps either way: ${heat.aheadNums}`);
  assert.ok(['19.5°', '20.5°'].every((t) => heat.aheadDials.includes(t)), `the dials one step down and up: ${heat.aheadDials}`);
  // the number's picture: inside the dial, on its 4 x 4 dither grid, exactly the dial's pixels there
  assert.equal(heat.inside, true); assert.equal(heat.aligned, true);
  assert.equal(heat.differ, 0, `the number picture is pixel for pixel the dial where it lies: ${JSON.stringify(heat.where)}`);
  assert.equal(heat.outside, 0, 'the number\'s ink lies wholly inside its picture');
  assert.ok(heat.numSize[0] * heat.numSize[1] * 2 <= 32_768, `the number is in the 32 768 B class: ${heat.numSize}`);
  // three steps: only the number moved (one variable, no new layout); the dial keeps 20 until the step is sent
  assert.deepEqual(heat.shown, ['20', '21.5'], 'three steps of 0.5 shown before Home Assistant has them, on the number');
  assert.equal(heat.changed.length, 1, `one variable changed by the steps: ${heat.changed}`);
  assert.equal(heat.sameLayout, true, 'a step is not a new layout');
  assert.equal(heat.early, 0, 'nothing sent while the arrow is held');
  assert.deepEqual(heat.afterRest, ['climate.temp:climate.lounge:21.5']);
  assert.deepEqual(heat.rested, ['21.5', '21.5'], 'once sent, the dial shows it too');
  assert.deepEqual(heat.runs, ['climate.temp:climate.lounge:21.5', 'climate.mode:climate.lounge:off']);
  assert.equal(heat.cur, 'heat');
  assert.equal(heat.pagedHasLounge, true, 'three zones are one page: CH+ stays on it');
});

test('23 Dec: BACK on the Apple TV screen with the TV off leaves the screen, no Menu, and the arrows do nothing; with the TV on they are the Apple TV\'s', () => {
  assert.deepEqual(perf(['atvback'], { scenario: 'music' }).results.atvback, { menu: false, jump: true, arrows: 0 });
  assert.deepEqual(perf(['atvback'], { scenario: 'tv' }).results.atvback, { menu: true, jump: false, arrows: 2 });
});

test('23 Dec: the opening press is not run on either side of the onLoad (Apple TV OK 2 ms before, Speakers OK 1 ms after); a later OK is', () => {
  const r = perf(['openpress'], { scenario: 'tv' }).results.openpress;
  assert.deepEqual(r.okBefore, [], 'zza.ok 2 ms before zzon.atv ran');
  assert.deepEqual(r.okLater, ['atv:ok']);
  assert.deepEqual(r.roomsAfter, [], 'zzr.ok 1 ms after zzon.rooms ran');
  assert.ok(r.roomsLater >= 1, 'a Speakers OK a second later did not run');
  assert.deepEqual(r.okNoOpen, ['atv:ok']);
});

test('23 Dec: the docked screen is pushed at most twice without its onLoad, again once it was seen, never to an older layout', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'neeo-dock-'));
  try {
    const cfg = path.join(dir, 'config.yaml');
    writeFileSync(cfg, readFileSync(at('config.example.yaml'), 'utf8').replace(/^remote:\n/m, 'remote:\n  dock_screen: { enabled: true }\n'));
    const r = perf(['dockpush'], { config: cfg, fw: 'v18' }).results.dockpush;
    assert.deepEqual(r, { unanswered: 2, again: 2, stale: 0 });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
