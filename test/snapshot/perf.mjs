// Checks for the speed work of 21 Dec (child process of test/perf.test.mjs), in the fake house of fake-house.mjs:
// offline, dry-run, frozen clock that the checks move on themselves. Prints one JSON line: { results, violations }.
// PERF_CHECKS names the checks to run (comma-separated).
import { createRequire, syncBuiltinESMExports } from 'node:module';
// file reads are counted (7: the settings cache): patched before the code under test is loaded
const fs = createRequire(import.meta.url)('node:fs');
const reads = new Map(), realRead = fs.readFileSync;
fs.readFileSync = function (f, ...a) { const k = String(f?.href ?? f).split('/').pop(); reads.set(k, (reads.get(k) ?? 0) + 1); return realRead.call(this, f, ...a); };
syncBuiltinESMExports();
const H = await import('./fake-house.mjs');
const { ui, violations, advance } = H;

const results = {};
// a made-up brain gui_xml with the parts buildOursGui needs (no house data)
const BRAIN_GUI = `<doc><keypadMapping longPressDelay="600"/><header id="h" backgroundColor="#FF000000"/><guiConfig startScreenId="5"/>`
  + `<appConfig powerSaveTimeout="30"/><font-styles></font-styles><popupStyle id="PowerOffConfirm"/><popupStyle id="charging_screen"/>`
  + `<screen id="loading" type="Custom"></screen><screen id="0" type="Custom"><button x="1" y="1" onClick="ChangeScreen('5',1)"/></screen>`
  + `<screen id="settings" type="Custom"><button x="10" y="20" icoFont="symbol" icoChar="#e000" icoColor="#FFFFFFFF" textColor="#FFFFFFFF" onClick="ChangeScreen('systeminfo',1)" text="ABOUT"/></screen>`
  + `<screen id="systeminfo" type="Custom"><textView x="1" y="1" text="About"/></screen>`
  + `<screen id="regulatory" type="Custom"><screen id="grid0" type="Custom"></screen></screen><screen id="5" type="Custom"></screen></doc>`;
const checks = {
  // 3: the Firmware screen's ping runs only while the remote shows that screen (uiWarm builds every screen)
  fwping() {
    const before = violations.length;
    ui.uiAction('zzon.home.0');
    ui.uiWarm(); ui.uiGuidata();
    const warm = violations.length - before;
    ui.uiAction('zzon.fw.0');
    ui.uiGuidata();
    return { pingsWhileOnHome: warm, pingsOnFw: violations.length - before - warm };
  },
  // 10: the brain's Regulatory screen is not kept in our gui_xml
  async regulatory() {
    const brain = await H.mod('brain.js');
    const x = brain.buildOursGui(BRAIN_GUI);
    return { regulatory: x.includes('id="regulatory"'), grid0: x.includes('id="grid0"'), settings: x.includes('id="settings"'), systeminfo: x.includes('id="systeminfo"') };
  },
  // item 5: after a reload the open screen's layout goes with its pictures; while those are not fetched, no warm-up
  // layout for another screen goes (without the gate the Rooms layout went 4.5 s after Home's, 6th poll); once
  // fetched, the warm-up's layouts follow
  openfirst() {
    ui.uiReset('reload');
    let first = null, before = 0, after = 0;
    const seq = [];
    const others = (x) => [...x.matchAll(/<screenContent id="z([a-z]+)_live/g)].filter((m) => m[1] !== ui.uiCurrent()).length;
    for (let i = 0; i < 7; i++) { advance(900); const x = ui.uiGuidata(); seq.push(`${ui.uiCurrent()}:${[...x.matchAll(/<screenContent id="([^"]+)"/g)].map((m) => m[1]).join('+')}`); first ??= /<screenContent id="zhome_live"/.test(x) ? [...x.matchAll(/(neeo\/c\/[0-9a-f]{16})/g)].map((m) => m[1]) : null; before += others(x); }
    for (const u of first ?? []) { ui.uiFetchStart(u); ui.uiFetched(u, 5); }
    for (let j = 0; j < 30; j++) { advance(900); after += others(ui.uiGuidata()); }
    return { pics: (first?.length ?? 0) > 0, before, after: after > 0, ...(before ? { seq } : {}) };
  },
  // Q5: a rebuilt area's log line names the first element that differs and the attributes that changed
  areadiff() {
    const a = '<screenContent id="zhome_live"><textView id="h1" font="brico28" x="24" text="[[k.zhome_live.t1]]"/><image x="0" image="[[k.zhome_live.i0]]"/></screenContent>';
    const b = a.replace('font="brico28"', 'font="geist22"');
    return { same: ui.uiAreaDiff(a, a), diff: ui.uiAreaDiff(a, b), added: ui.uiAreaDiff(a, a.replace('</screenContent>', '<button x="1"/></screenContent>')) };
  },
  // Q2 / Q3: BACK on Now playing reached from the Library: the remote goes to the usual parent (Home) by itself; the
  // corrective jump to the Library waits for Home's onLoad (or 250 ms), goes with direction 0, and Home's content is
  // not sent meanwhile; a jump served before Home's onLoad is served again in the first answer after it
  backfix() {
    const go = (a) => { ui.uiAction(a); advance(300); return ui.uiGuidata(); };
    go('zzon.home.0'); advance(3000); ui.uiGuidata(); go('zzon.lib.0'); advance(3000); ui.uiGuidata(); go('zzon.np.0'); advance(3000); ui.uiGuidata();
    ui.uiAction('zzbl.np'); advance(100);
    const at100 = ui.uiGuidata();                      // 100 ms after the key, Home's onLoad not in yet
    ui.uiAction('zzon.home.0'); advance(50);
    const onHome = ui.uiGuidata();                     // Home's onLoad came: the jump now
    // the other case: no poll before 250 ms, the jump served on np, then Home's onLoad: served again at once
    go('zzon.lib.0'); advance(3000); ui.uiGuidata(); go('zzon.np.0'); advance(3000); ui.uiGuidata();
    ui.uiAction('zzbl.np'); advance(300);
    const late = ui.uiGuidata();                       // 300 ms, still on np: served
    ui.uiAction('zzon.home.0'); advance(100);
    const again = ui.uiGuidata();
    const jump = (x) => /ChangeScreen\('zlib[^']*',0\)/.test(x);
    return { early: jump(at100), onHome: jump(onHome), homeContent: /zhome_live/.test(onHome), late: jump(late), again: jump(again), againContent: /zhome_live/.test(again) };
  },
  // Q4: typing on Search sets words and key labels in place; no layout of the screen goes again
  searchkeys() {
    ui.uiAction('zzon.home.0'); advance(500); ui.uiGuidata();
    ui.uiAction('zzon.search.0'); advance(500);
    const first = ui.uiGuidata();
    let rebuilds = 0, bytes = 0, sets = 0;
    for (const k of ['zzs.k.2', 'zzs.k.2', 'zzs.k.6', 'zzs.k.6', 'zzs.k.6', 'zzs.k.3']) {
      ui.uiAction(k); advance(1600);
      for (let i = 0; i < 3; i++) { const x = ui.uiGuidata(); bytes += x.length; if (/<screenContent id="zsearch_live/.test(x)) rebuilds++; sets += (x.match(/<element key="k\.zsearch_live/g) ?? []).length; advance(400); }
    }
    // the letter keys' labels and the words are textViews (variables), not button text
    const btnText = [...first.matchAll(/<button [^>]*\btext="([^"]+)"/g)].map((m) => m[1]).filter((x) => /^[A-Z]{3,4}$/.test(x));
    return { built: /<screenContent id="zsearch_live/.test(first), rebuilds, sets: sets > 0, letterButtons: btnText.length, letterVars: /<element key="k\.zsearch_live\.t\d+">ABC<\/element>/.test(first) };
  },
  // F1: while a firmware install is due or under way (setUiHold) no warm-up layouts or pictures go; uiHeavyAt follows
  hold() {
    ui.uiAction('zzon.home.0'); advance(1000); ui.uiGuidata();
    const heavy = ui.uiHeavyAt();
    ui.setUiHold(() => true); ui.uiReset('reload');
    let extra = 0;
    for (let i = 0; i < 60; i++) { advance(1000); const x = ui.uiGuidata(); if (/<screenContent id="z(?!home)|type="image"/.test(x)) extra++; }
    ui.setUiHold(() => false);
    let after = 0;
    for (let i = 0; i < 60; i++) { advance(1000); const x = ui.uiGuidata(); if (/<screenContent id="z(?!home)|type="image"/.test(x)) after++; }
    return { heavy: heavy > 0, extra, after: after > 0 };
  },
  // P1: guiConfig's scrollingDuration set to ours, added when the brain's file has none, replaced when it has one
  async scrolling() {
    const brain = await H.mod('brain.js');
    const cfg = (x) => /<guiConfig\b[^>]*>/.exec(x)[0];
    const added = cfg(brain.buildOursGui(BRAIN_GUI)), replaced = cfg(brain.buildOursGui(BRAIN_GUI.replace('<guiConfig ', '<guiConfig scrollingDuration="350" ')));
    return { added: added.match(/scrollingDuration="(\d+)"/g), replaced: replaced.match(/scrollingDuration="(\d+)"/g), start: /startScreenId="zhome"/.test(added) };
  },
  // 13: a log over its size limit becomes <name>.1, and the new one starts empty
  async logrotate() {
    const brain = await H.mod('brain.js');
    const f = new URL(`file://${H.ROOT}/data/rot.log`), line = 'x'.repeat(99) + '\n';
    for (let i = 0; i < 25; i++) brain.appendRotating(f, line, 1000);
    const size = (u) => { try { return fs.statSync(u).size; } catch { return -1; } };
    return { now: size(f), old: size(new URL(f.href + '.1')), older: size(new URL(f.href + '.2')) };
  },
  // 11: camera stills are asked for at a set width (HA scales, or the camera makes a small snapshot)
  async camwidth() {
    const { cameraStill } = await H.mod('providers/ha.js');
    const seen = [], real = globalThis.fetch;
    globalThis.fetch = async (u) => { seen.push(String(u)); throw new Error('offline'); };
    await cameraStill('camera.example').catch(() => {});
    globalThis.fetch = real;
    return { url: seen[0] };
  },
  // 12: a card made from our own /img picture (Apple TV art) gets the bytes in-process, not over HTTP from itself
  async ownimg() {
    const sharp = createRequire(`${H.ROOT}/package.json`)('sharp');
    const red = await sharp({ create: { width: 64, height: 36, channels: 3, background: '#ff0000' } }).jpeg().toBuffer();
    const { img } = await H.mod('images.js'), cards = await H.mod('cards.js'), { from4zl } = await H.mod('fourzl.js');
    const seen = [], real = globalThis.fetch;
    globalThis.fetch = async (u) => {
      seen.push(String(u));
      if (String(u).endsWith('/state')) return new Response(JSON.stringify({ playing: { art: 'abc' } }));
      if (String(u).endsWith('/artwork')) return new Response(red);
      throw new Error('offline');
    };
    const u = cards.card({ w: 40, h: 40, ops: [{ o: 'im', u: img.atv('abc', 40), x: 0, y: 0, w: 40, h: 40 }] });
    const out = await cards.render(u.split('/').pop());
    globalThis.fetch = real;
    const px = from4zl(out.z).data;
    return { viaHttp: seen.some((x) => x.includes('/img/')), bridge: seen.filter((x) => /\/(state|artwork)$/.test(x)).length, rgb: [px[0], px[1], px[2]] };
  },
  // 1: a pick-up after a nap: the jump's answer leaves out the screen being left and brings the target's values; the
  // target then opens without a new layout (no 15-minute resend)
  wake() {
    const poll = (n = 1) => { let x = ''; for (let i = 0; i < n; i++) { advance(700); x = ui.uiGuidata(); } return x; };
    ui.uiAction('zzon.np.1'); poll(4);                 // Now playing built
    ui.uiAction('zzon.home.0'); poll(4);               // Home built, the remote is on Home
    advance(20 * 60_000);                              // asleep 20 minutes (the music plays on)
    const jump = poll();
    ui.uiAction('zzon.np.1');
    const open = poll();
    return {
      jumpToNp: /ChangeScreen\('znp[^']*',1\)/.test(jump), jumpHasHomeLayout: jump.includes('<screenContent id="zhome'),
      jumpHasNpValues: /<element key="k\.znp_live/.test(jump), openHasLayout: open.includes('<screenContent')
    };
  },
  // 5: docked (polls a second apart, nobody touching it for minutes), the pick-up's target is kept current
  docked() {
    const poll = () => { advance(1000); return ui.uiGuidata(); };
    ui.uiAction('zzon.np.1'); for (let i = 0; i < 4; i++) poll();
    ui.uiAction('zzon.home.0'); for (let i = 0; i < 4; i++) poll();
    for (let i = 0; i < 130; i++) poll();              // two minutes on the dock
    const p = H.ctl.music.players.get(H.cfg.MUSIC.player);
    p.current_media = { ...p.current_media, title: 'A Docked Change', queue_item_id: 'q9' };
    let seen = false;
    for (let i = 0; i < 8; i++) if (/<element key="k\.znp_live[^"]*">A Docked Change/.test(poll())) seen = true; // Now playing's own value, not Home's hero
    return { seen };
  },
  // 6: a card is drawn to raw pixels (no PNG kept); a PNG only on request
  async rawcard() {
    const cards = await H.mod('cards.js');
    const h = cards.card({ w: 40, h: 20, ops: [{ o: 'r', x: 0, y: 0, w: 40, h: 20, c: '#336699' }] }).split('/').pop();
    const r = await cards.render(h), png = await cards.cardPng(h);
    return { keys: Object.keys(r).sort(), png: png.toString('latin1', 1, 4) };
  },
  // 18: shuffle-and-play asks MA for shuffle only when it is off
  async shuffleplay() {
    const { setSink, recorder } = await H.mod('providers/sink.js'), ctl = H.ctl;
    const uri = ctl.b64.enc('library://album/1'), out = {};
    for (const on of [false, true]) {
      const r = recorder(); setSink(r);
      ctl.music.queue = { ...ctl.music.queue, shuffle_enabled: on };
      await ctl.run(`play:shuffle:${uri}`);
      out[on ? 'whenOn' : 'whenOff'] = r.calls.map((c) => c.command);
    }
    setSink(null);
    return out;
  },
  // P4: the remote's own requests are answered without the Access-Control-* headers; a 404 keeps the brain's set
  async cors() {
    const http = await import('node:http');
    fs.writeFileSync(new URL('../data/brain/mode', new URL(`file://${H.ROOT}/src/`)), 'ours\n');
    const brain = await H.mod('brain.js');
    const srv = http.createServer(brain.handle);
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const get = (p) => new Promise((ok, fail) => http.get({ host: '127.0.0.1', port: srv.address().port, path: p }, (r) => { r.resume(); r.on('end', () => ok(r)); }).on('error', fail));
    const a = await get('/shorturl/zzpoke'), b = await get('/neeo/c/0000000000000000');
    srv.close();
    const acao = (r) => Object.keys(r.headers).filter((k) => k.startsWith('access-control-')).length;
    return { status: a.statusCode, length: a.headers['content-length'], server: a.headers.server, acao: acao(a), notFound: b.statusCode, notFoundAcao: acao(b) };
  },
  // P5: room.vol+ held: each press steps from the level sent last (3 s), not from the speaker's last report
  async roomvol() {
    const { setSink, recorder } = await H.mod('providers/sink.js'), ctl = H.ctl;
    const id = [...ctl.music.players.keys()].find((x) => x !== H.cfg.MUSIC.player);
    const r = recorder(); setSink(r);
    const was = ctl.music.players.get(id).volume_level;
    const sent = async (a) => { await ctl.run(a); return r.calls.at(-1)?.args?.volume_level; };
    const held = [await sent(`room.vol+:${id}`), await sent(`room.vol+:${id}`), await sent(`room.vol+:${id}`)]; // no report in between
    H.advance(200); const down = await sent(`room.vol-:${id}`);
    H.advance(3100); const later = await sent(`room.vol+:${id}`); // 3 s on: the reported level again
    setSink(null);
    return { was, held, down, later };
  },
  // A: the 4ZL pixel work in a worker gives the same bytes as on the event loop, and holds the loop up far less
  async worker() {
    const { packOff } = await H.mod('fourzl.js'), { pack4zl } = await H.mod('pixels.js');
    const { monitorEventLoopDelay } = await import('node:perf_hooks');
    const w = 448, h = 392, img = Buffer.alloc(w * h * 4);
    let x = 7; for (let i = 0; i < img.length; i++) img[i] = ((i >> 2) % w) / 2 + ((x = (Math.imul(x, 1103515245) + 12345) >>> 0) >>> 27);
    const same = [];
    for (const opt of [{}, { dither: true }, { rgb565: true }]) {
      const a = await packOff(Buffer.from(img), w, h, 4, opt), b = pack4zl(Buffer.from(img), w, h, 4, opt);
      same.push(a.equals(b));
    }
    const stall = async (f) => { const m = monitorEventLoopDelay({ resolution: 1 }); m.enable(); for (let i = 0; i < 4; i++) { await f(); await new Promise((r) => setTimeout(r, 1)); } m.disable(); return m.max / 1e6; };
    const inline = await stall(async () => pack4zl(Buffer.from(img), w, h, 4, {}));
    const off = await stall(() => packOff(Buffer.from(img), w, h, 4, {}));
    return { same, inlineMs: Math.round(inline), workerMs: Math.round(off) };
  },
  // A: background renders wait in a queue (at most 2 at a time); a card the remote asks for is drawn at once
  async priority() {
    const cards = await H.mod('cards.js');
    const mk = (i) => cards.card({ w: 200, h: 200, ops: [{ o: 'r', x: 0, y: 0, w: 200, h: 200, c: `#${(0x100000 + i).toString(16)}` }] });
    const warm = Array.from({ length: 12 }, (_, i) => mk(i));
    cards.withPriority(2, () => warm.forEach((u) => cards.prewarm(u)));
    const queued = cards.bgPending();
    const t = performance.now(); await cards.render(mk(99).split('/').pop()); const askMs = performance.now() - t;
    while (cards.bgPending()) await new Promise((r) => setTimeout(r, 5));
    return { queued, askMs: Math.round(askMs) };
  },
  // C: clean() with its ASCII shortcut gives what the per-character fold gave
  async clean() {
    const { clean } = await H.mod('nowplaying.js');
    const old = (s, max) => {
      const FOLD = { 'ø': 'o', '’': "'", '–': '-', '…': '...' };
      let out = '';
      for (const ch of String(s ?? '')) { const f = FOLD[ch] ?? ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, ''); out += /^[\x20-\x7e]*$/.test(f) ? f : ch === '\n' || ch === '\t' || ch === ' ' ? ' ' : ''; }
      out = out.replace(/\[\[/g, '[ [').replace(/\s+/g, ' ').trim();
      return out.length > max ? out.slice(0, max - 3).trimEnd() + '...' : out;
    };
    const bad = [];
    for (const s of ['Plain Title', '  two  spaces ', 'a [[b]] c', 'x'.repeat(80), 'Café – Déjà vu…', 'tab\there', '', null, 'Ünïcødé ’quote’'])
      for (const max of [10, 40, 200]) if (clean(s, max) !== old(s, max)) bad.push([s, max, clean(s, max), old(s, max)]);
    return { bad };
  },
  // E: the queue and its items are asked for together; the items again only when the queue had moved
  async queue() {
    const { maSent, setQueueAt } = H, out = {};
    for (const [name, at] of [['same', 0], ['moved', 3]]) {
      H.ctl.music.queue = { ...(H.ctl.music.queue ?? {}), current_index: 0 };
      setQueueAt(at); maSent.length = 0;
      await H.ctl.refreshQueue();
      out[name] = { sent: maSent.map((m) => `${m.command}${m.args.offset != null ? '@' + m.args.offset : ''}`), first: H.ctl.music.queueItems[0]?.queue_item_id, start: H.ctl.music.queueStart };
    }
    return out;
  },
  // B: plan steps: chains side by side, each chain in order; 0 % lights in one turn_off
  async plan() {
    const log = [], step = (what, chain, ms) => ({ what, chain, call: async () => { log.push(`+${what}`); await new Promise((r) => setTimeout(r, ms)); log.push(`-${what}`); } });
    const t = performance.now();
    await H.ctl.runPlan('test', [step('tv on', 'tv', 40), step('open app', 'tv', 10), step('lamp', 'light:a', 30), step('group', 'music:x', 20), step('play', 'music:x', 10), step('IR amp on', undefined, 20), step('IR amp input', undefined, 5)]);
    const ms = performance.now() - t;
    const movie = H.ctl.housePlan('movie').map((x) => `${x.what}|${x.chain ?? ''}`);
    return { log, parallel: ms < 70, movie };
  },
  // K: what a warm-up answer costs (ms of server time), and what the run did
  warmcost() {
    ui.uiReset('reload');
    const ms = []; let maxPics = 0, maxLen = 0;
    for (let i = 0; i < 120; i++) { advance(900); const t = performance.now(); const x = ui.uiGuidata(); ms.push(performance.now() - t); maxLen = Math.max(maxLen, Buffer.byteLength(x)); maxPics = Math.max(maxPics, (x.match(/<element key="kn\d" type="image">/g) ?? []).length); if (!ui.uiWarmup() || ui.uiWarmup().done) break; }
    ms.sort((a, b) => a - b);
    const w = ui.uiWarmup();
    return { polls: ms.length, median: +ms[ms.length >> 1].toFixed(2), p90: +ms[Math.floor(ms.length * 0.9)].toFixed(2), done: w?.done, layouts: w?.layouts, had: w?.had, tried: w?.tried, maxPics, maxLen };
  },
  // I: the record of the remote's pictures survives a gui_xml fetch, is checked, and one refetch drops only that one
  held() {
    const held = () => Object.values(ui.uiSlots()).reduce((a, b) => a + b, 0), said = [];
    ui.setUiLog((l) => { if (/^sleep check: after/.test(l)) said.push(l.replace(/.*: /, '')); });
    const fetchAll = (x) => { for (const m of x.matchAll(/(neeo\/c\/[0-9a-f]{16})/g)) { ui.uiFetchStart(m[1]); ui.uiFetched(m[1], 5); } };
    const poll = (n = 1, fetch = true) => { let x = ''; for (let i = 0; i < n; i++) { advance(1000); x = ui.uiGuidata(); if (fetch) fetchAll(x); } return x; };
    ui.uiAction('zzon.home.0'); poll(6);
    ui.uiAction('zzon.np.1'); poll(6);
    const before = held();
    ui.uiReset('reload');
    const afterReset = held();
    poll(20, false);                                    // nothing asked again: the check says it survived
    const afterCheck = held();
    const one = [...ui.uiGuidata({ peek: 'home' }).matchAll(/(neeo\/c\/[0-9a-f]{16})/g)].map((m) => m[1]).find((u) => true);
    ui.uiFetchStart(one); ui.uiFetched(one, 5);         // asked again outside a check: that one only (then held again)
    const afterOne = held();
    ui.uiReset('reload');
    let probe = null;
    for (let i = 0; i < 25 && !probe; i++) { advance(1000); const x = ui.uiGuidata(); probe = /<element key="kn0" type="image">(neeo\/c\/[0-9a-f]{16})/.exec(x)?.[1]; }
    if (probe) { ui.uiFetchStart(probe); ui.uiFetched(probe, 5); }
    poll(20, false);
    return { before, afterReset, afterCheck, afterOne, probe: !!probe, said };
  },
  // H: cameras open at once with a recent snapshot, the new one swapped in place; snapshots asked for ahead
  async cams() {
    const shots = [];
    let release = [];
    ui.setShotFn((ent, key) => { shots.push(ent); return new Promise((r) => release.push(r)); });
    const tick = async (ms = 700) => { advance(ms); await new Promise((r) => setTimeout(r, 5)); return ui.uiGuidata(); };
    // a first visit takes snapshots; the remote goes back Home
    ui.uiAction('zzon.cams.0'); await tick(); release.splice(0).forEach((r) => r()); for (let i = 0; i < 4; i++) await tick();
    ui.uiAction('zzon.home.0'); for (let i = 0; i < 3; i++) await tick();
    advance(60_000); shots.length = 0;
    // back a minute later: the layout in the first answer, with the minute-old snapshots, and new ones asked for
    ui.uiAction('zzon.cams.0');
    const first = await tick();
    const asked = shots.length;
    const firstPic = /neeo\/c\/[0-9a-f]{16}/.test(first), placeholder = /Getting a picture/i.test(first);
    release.splice(0).forEach((r) => r());
    let swapped = false, relayout = false;
    for (let i = 0; i < 4; i++) { const x = await tick(); if (/<element key="k\.zcams_live[^"]*">neeo\/c\//.test(x)) swapped = true; if (x.includes('<screenContent id="zcams')) relayout = true; }
    // a ring: the doorbell camera's snapshot is asked for at once
    shots.length = 0;
    H.ctl.bus.emit('popup', { id: 'doorbell', until: Date.now() + 60_000 });
    const ring = shots.slice();
    release.splice(0).forEach((r) => r());
    ui.setShotFn(null);
    return { firstPic, placeholder, asked: asked > 0, swapped, relayout, ring: ring.length === 1 };
  },
  // L: page cards (Home's hero) at 3 bytes a pixel, same pixels as at 4
  // item 3: every opaque page card without a photo goes as RGB565 (format 2); per kind (Home's hero, the Library grid,
  // About's logo) the remote's screen shows the same pixels as from the 3- and 4-byte versions (each cut to 5/6/5 bits
  // as the firmware cuts a picture when it draws it), and its decoded size is w x h x 2
  async cards565() {
    const cards = await H.mod('cards.js'), { decodePic } = await H.mod('fourzl.js');
    const cut = (d) => { const o = []; for (let i = 0; i < d.length; i += 4) o.push((d[i] >> 3) << 11 | (d[i + 1] >> 2) << 5 | (d[i + 2] >> 3)); return o; };
    const peeks = ['home', 'lib'].map((n) => ui.uiGuidata({ peek: n })).join('') + ui.uiAboutXml('<doc></doc>');
    const urls = [...new Set([...peeks.matchAll(/neeo\/c\/([0-9a-f]{16})/g)].map((m) => m[1]))];
    const out = {};
    for (const h of urls) {
      const spec = cards.cardSpec(h);
      if (spec?.q !== '2') continue;
      const kind = spec.w === 448 && spec.h <= 140 ? 'hero' : spec.w === 160 && spec.h === 152 ? 'logo' : `${spec.w}x${spec.h}`;
      if (out[kind]) continue;
      const z2 = (await cards.render(h)).z;
      const res = { fmt: z2[13], decoded: cards.specBytes(spec) === spec.w * spec.h * 2, bytes2: z2.length };
      for (const [name, q] of [['q3', '3'], ['q4', undefined]]) {
        const other = cards.card({ ...spec, q }).split('/').pop(), zo = (await cards.render(other)).z;
        const a = cut((await decodePic(z2)).data), b = cut((await decodePic(zo)).data);
        let diff = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++;
        res[name] = diff; res[`bytes${name.slice(1)}`] = zo.length;
      }
      out[kind] = res;
    }
    return out;
  },
  async hero3() {
    const cards = await H.mod('cards.js'), { decodePic } = await H.mod('fourzl.js');
    const urls = [...ui.uiGuidata({ peek: 'home' }).matchAll(/neeo\/c\/([0-9a-f]{16})/g)].map((m) => m[1]);
    const hero = urls.map((h) => [h, cards.cardSpec(h)]).find(([, c]) => c.w === 448 && c.h >= 120 && c.h <= 140);
    if (!hero) return { hero: false };
    const [h, spec] = hero, four = cards.card({ ...spec, q: undefined }).split('/').pop();
    const a = await decodePic((await cards.render(h)).z), b = await decodePic((await cards.render(four)).z);
    let diff = 0, alpha = 0;
    for (let i = 0; i < a.data.length; i += 4) { for (let k = 0; k < 3; k++) diff = Math.max(diff, Math.abs(a.data[i + k] - b.data[i + k])); if (b.data[i + 3] !== 255) alpha++; }
    return { hero: true, q: spec.q, diff, alpha, bytes3: (await cards.render(h)).z.length, bytes4: (await cards.render(four)).z.length };
  },
  // 16: big guidata answers gzipped when asked for gzip; small ones and requests without it plain
  async gzip() {
    const { guidataGzip, GZIP_MIN } = await H.mod('brain.js'), zlib = await import('node:zlib');
    ui.uiAction('zzon.np.1');
    const mid = Buffer.from(ui.uiGuidata()), small = Buffer.from('<?xml version="1.0"?><update><element key="kclock">20:30</element></update>');
    let big = mid; while (big.length <= GZIP_MIN) big = Buffer.concat([big, mid]);
    const gz = guidataGzip(big, 'gzip');
    return { min: GZIP_MIN, midSize: mid.length, mid: mid.length <= GZIP_MIN ? guidataGzip(mid, 'gzip') : 'over', bigSize: big.length, gz: !!gz && zlib.gunzipSync(gz).equals(big), gzSize: gz?.length, noAsk: guidataGzip(big, undefined), small: guidataGzip(small, 'gzip') };
  },
  // Q8: our gui_xml gzipped once per text (the same Buffer back for the same text), the last two kept
  async gzonce() {
    const { gzipOnce } = await H.mod('brain.js'), zlib = await import('node:zlib');
    const a = '<doc>' + 'x'.repeat(5000) + '</doc>', b = a + ' ', c = b + ' ';
    const ga = gzipOnce(a), same = gzipOnce(a) === ga, ok = zlib.gunzipSync(ga).toString() === a;
    gzipOnce(b); gzipOnce(c);
    return { same, ok, evicted: gzipOnce(a) !== ga };
  },
  // 8 / P2: the header's values live in an area of their own (z<name>_liveh), Cloned by every copy: in the layout's
  // answer, then on change only; nothing for a focus move; kept current while another screen shows
  idle8() {
    const poll = () => { advance(1000); return ui.uiGuidata(); };
    ui.uiAction('zzon.home.0'); let first = ''; for (let i = 0; i < 4; i++) { const x = poll(); if (x.includes('<screenContent id="zhome')) first = x; }
    let maxEls = 0;
    for (let i = 0; i < 40; i++) { const x = poll(); maxEls = Math.max(maxEls, (x.match(/<element key="k\.zhome/g) ?? []).length); }
    const clock = (x) => /<element key="k\.zhome_liveh\.t\d+">\d\d:\d\d</.test(x);
    const clockInLayout = /<screenContent id="zhome_liveh">[^]*text="\d\d:\d\d"/.test(first) || (clock(first) && first.includes('<screenContent id="zhome_liveh">'));
    advance(60_000); const minute = poll();
    ui.uiAction('zzon.home.3'); const copy = poll();       // a focus move to another copy of Home
    ui.uiAction('zzon.np.1'); for (let i = 0; i < 3; i++) poll();
    advance(60_000); const away = poll();                  // the minute turns while Now playing shows
    ui.uiAction('zzon.home.0'); const back = poll();
    return { clockInLayout, resent: maxEls, clockAfterMinute: clock(minute), moveSends: copy.includes('zhome_liveh'), clockWhileAway: clock(away), backClock: clock(back), backLayout: back.includes('<screenContent id="zhome_liveh"'), oldElements: /<element key="k(clock|date|vol)">/.test(first + minute + back) };
  },
  // P2: in gui_xml no header holds a value; a screen without a <header> has its areas, frames and twins' overlays
  // 70 px lower and its header area Cloned in every copy
  // item 4: the focus rings' bars (progressBar value 100 in gui_xml) carry progressBarColor only
  rings() {
    const g = ui.uiGuiXml(), all = [...g.matchAll(/<progressBar [^>]*value="100"\/>/g)].map((m) => m[0]);
    return { rings: all.length > 0, withBg: all.filter((x) => /backgroundColor|frameColor/.test(x)).length };
  },
  hdgui() {
    const g = ui.uiGuiXml(), bad = [], screens = [...g.matchAll(/<screen type="Custom" id="(z[^"]+)"[^>]*>([^]*?)<\/screen>\n(?=<screen type="Custom" id=|$)/g)];
    let lowered = 0, twins = 0, clones = 0;
    for (const [, id, body] of screens) {
      const hdr = /<header\b[^]*?<\/header>/.exec(body)?.[0];
      if (hdr && /\[\[k/.test(hdr)) bad.push(`${id}: a value in its header`);
      if (hdr) continue;
      lowered++; if (/_x[a-z]$/.test(id)) twins++;
      const name = id.replace(/^z/, '').replace(/[-_].*$/, '');
      if (!new RegExp(`(id|source)="z${name}_liveh"`).test(body)) bad.push(`${id}: no header area`);
      if (body.includes(`source="z${name}_liveh"`)) clones++;
      for (const m of body.matchAll(/<(screen|progressBar)\b[^>]*\sy="(\d+)"[^>]*>/g)) if (+m[2] < 70 && !/_liveh"/.test(m[0])) bad.push(`${id}: ${m[1]} at y ${m[2]}`);
      const ov = body.replace(/<key [^>]*\/>/g, '').split('</screen>').pop();
      for (const m of ov.matchAll(/<(button|textView)\b[^>]*\sy="(\d+)"/g)) if (+m[2] < 70 && /_x[a-z]$/.test(id)) bad.push(`${id}: overlay ${m[1]} at y ${m[2]}`);
    }
    return { bad: bad.slice(0, 5), lowered: lowered > 0, twins, clones: clones > 0, size: g.length };
  },
  // 2: PLAY/PAUSE on Now playing sets values; no new layout
  pp() {
    const poll = () => { advance(800); return ui.uiGuidata(); };
    ui.uiAction('zzon.np.1'); for (let i = 0; i < 4; i++) poll();
    ui.uiAction('zzplay'); let layout = false, hiddenVals = 0;
    for (let i = 0; i < 4; i++) { const x = poll(); if (x.includes('<screenContent id="znp')) layout = true; hiddenVals += (x.match(/<element key="k\.znp_live[^"]*\.h\d+">[01]</g) ?? []).length; }
    const peek = ui.uiGuidata({ peek: 'np' });
    return { layout, hiddenVals, signs: (peek.match(/<button hidden="[01]"/g) ?? []).length };
  },
  // P3: an action under way (here one that does not end until released), and for a second after it ends, asks the
  // remote back in every answer (a new poke id each time); then the poke goes back to every 2 s
  async acting() {
    let release = null; const runs = [];
    ui.setDryHook((a) => { runs.push(a); return new Promise((r) => { release = r; }); });
    const pokeId = (x) => x.match(/<pushAction actionID="(\d+)" callback="TriggerAction\('zzpoke'\)"/)?.[1] ?? null;
    const ids = (n) => { const out = []; for (let i = 0; i < n; i++) { advance(300); out.push(pokeId(ui.uiGuidata())); } return out; };
    ui.uiAction('zzon.rooms.0'); for (let i = 0; i < 8; i++) { advance(30_000); ui.uiGuidata(); } // 4 minutes on: no poke, no ahead()
    const idle = { acting: ui.uiActing(), ids: ids(3) };
    ui.uiAction('zzr.vu.1');
    const busy = { run: runs[0] ?? null, acting: ui.uiActing(), ids: ids(4) };
    advance(16_000); const stuck = ui.uiActing();
    ui.uiAction('zzon.lights.0'); advance(3000); ui.uiGuidata();
    ui.uiAction('zzlt.set.0.50');
    const light = { run: runs.at(-1), acting: ui.uiActing() };
    release(); await new Promise((r) => setTimeout(r, 0));
    advance(600); const settling = ui.uiActing();
    advance(500); const settled = ui.uiActing();
    ui.setDryHook(null);
    const fresh = (a) => a.every((x) => x) && new Set(a).size === a.length;
    return { idleActing: idle.acting, idleFresh: fresh(idle.ids), run: busy.run?.split(':')[0], busyActing: busy.acting, busyFresh: fresh(busy.ids),
      stuck, lightRun: light.run?.split(':')[0], lightActing: light.acting, settling, settled };
  },
  // v15 (docs/FIRMWARE-V15.md): the Camera screen shows the live address only when fw-running names v15 or later;
  // v14 and before keep the stills exactly as now. A fake Protect and ffmpeg (nothing leaves the process).
  async livecam() {
    const { EventEmitter } = await import('node:events'), { PassThrough } = await import('node:stream');
    const live = await H.mod('live.js'), spawned = [];
    const spawn = () => { const p = new EventEmitter(); p.stdout = new PassThrough(); p.stderr = new PassThrough(); p.kill = () => {}; spawned.push(p); return p; };
    const file = new URL('../data/brain/fw-running', new URL(`file://${H.ROOT}/src/`));
    const out = {};
    live.setLiveRemote(() => '10.0.0.5');
    const poll = (ip) => live.liveAs(ip, () => ui.uiGuidata());
    for (const [fw, ip] of [['v14', '10.0.0.5'], ['v15', '10.0.0.5'], ['v13', '10.0.0.5'], ['v15other', '10.0.0.66']]) {
      fs.writeFileSync(file, `${fw.slice(0, 3)}\n`);
      live.liveReset();
      live.setLiveDeps({ spawn, resolve: async () => ({ url: 'rtsps://console.example:7441/x', label: 'fake' }), fw: file });
      ui.uiAction('zzon.home.0'); advance(3000); poll(ip);
      ui.uiAction('zzon.cam.0');
      let x = '';
      for (let i = 0; i < 4; i++) { advance(900); x += poll(ip); }
      out[fw] = { live: /image="neeo\/live\/\d+\/[0-9a-f]{32}\.live"/.test(x), stills: /neeo\/c\/[0-9a-f]{16}|Getting a picture/.test(x) };
      await new Promise((r) => setTimeout(r, 0));
    }
    // `nolive` in ui-options: stills again on a v15 remote
    const opt = new URL('../data/brain/ui-options', new URL(`file://${H.ROOT}/src/`)), had = realRead(opt, 'utf8');
    fs.writeFileSync(file, 'v15\n'); live.liveReset(); live.setLiveDeps({ spawn, resolve: async () => ({ url: 'rtsps://console.example:7441/x', label: 'fake' }), fw: file });
    fs.writeFileSync(opt, `${had} nolive`); await new Promise((r) => setTimeout(r, 1100));
    ui.uiAction('zzon.home.0'); advance(3000); poll('10.0.0.5'); ui.uiAction('zzon.cam.0');
    let y = ''; for (let i = 0; i < 4; i++) { advance(900); y += poll('10.0.0.5'); }
    out.nolive = { live: /neeo\/live\//.test(y), stills: /neeo\/c\/[0-9a-f]{16}|Getting a picture/.test(y) };
    // 23 Dec (the wobble): the presets. The picture's button takes the preset's size, centred in the 448 x 336 place,
    // and the poke goes every preset.poke s while the live picture is on the screen (0: none)
    const shape = (x) => { const m = /<button image="neeo\/live\/[^"]+" [^>]*x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)"/.exec(x); return m ? m.slice(1).map(Number) : null; };
    const visit = async (words, polls) => {
      fs.writeFileSync(opt, `${had} ${words}`); await new Promise((r) => setTimeout(r, 1100));
      live.liveReset(); live.setLiveDeps({ spawn, resolve: async () => ({ url: 'rtsps://console.example:7441/x', label: 'fake' }), fw: file });
      ui.uiAction('zzon.home.0'); advance(3000); poll('10.0.0.5'); ui.uiAction('zzon.cam.0');
      let z = '', ids = new Set(), pokes = 0;
      for (let i = 0; i < polls; i++) {
        advance(900); const a = poll('10.0.0.5'); z += a;
        for (const m of a.matchAll(/<pushAction actionID="(\d+)" callback="TriggerAction\('zzpoke'\)"/g)) { ids.add(m[1]); pokes++; }
      }
      return { shape: shape(z), pokeIds: ids.size, pokes };
    };
    out.presets = {};
    for (const w of ['', 'livesharp', 'livesharp livebig', 'livetiny', 'livebalanced livepoke=0']) out.presets[w || 'default'] = await visit(w, 12);
    fs.writeFileSync(opt, had);
    live.liveReset();
    out.ffmpeg = spawned.length;
    return out;
  },
  // 23 Dec, the Heating screen: a step shows at once (the next answer has the new target) and a held arrow becomes one
  // call once the arrows rest; OK steps the mode; a page past the last is the last (the example house has 3 zones)
  // 24 Dec: 1 to 3 zones are room cards: the dial (a picture) and over it the target's own small picture, cut from the
  // same drawing. A step changes only the number's picture; the dial follows once the step is sent.
  async heat() {
    const { cardSpec, cardRaw } = await H.mod('cards.js'), runs = [];
    const big = (h) => cardSpec(h)?.ops?.find((o) => o.o === 't' && o.f === 'b');
    // the first card's pictures with a target in them: [dial, number] (the dial is the larger)
    const pics = (x) => [...x.matchAll(/neeo\/c\/([0-9a-f]{16})/g)].map((m) => m[1]).filter((h, i, a) => big(h) && a.indexOf(h) === i).slice(0, 2).sort((a, b) => cardSpec(b).w - cardSpec(a).w);
    const target = (h) => (h ? String(big(h).s).replace('°', '') : null);
    // (a peek is the screen's whole content: the pictures' places are its image="" attributes, the variables of the
    // template the remote gets)
    const imgs = (x) => [...x.matchAll(/ image="([^"]*)"/g)].map((m) => m[1]);
    const layout = (x) => x.replace(/ image="[^"]*"/g, ' image=""');
    ui.setDryHook((a) => { runs.push(a); });
    ui.uiAction('zzon.heat.0');
    // the numbers (nearest first) and the dials one step up and down go ahead as preloads (aheadPics)
    let ahead = []; for (let i = 0; i < 16; i++) { advance(900); ahead.push(...[...ui.uiGuidata().matchAll(/<element key="kn\d+" type="image">neeo\/c\/([0-9a-f]{16})</g)].map((m) => m[1])); }
    const aheadNums = [...new Set(ahead.filter((h) => cardSpec(h)?.w > cardSpec(h)?.h && big(h)).map((h) => big(h).s))];
    const aheadDials = [...new Set(ahead.filter((h) => cardSpec(h)?.w === cardSpec(h)?.h && big(h)).map((h) => big(h).s))].sort();
    const before = ui.uiGuidata({ peek: 'heat' }), [dial0, num0] = pics(before);
    // the number's picture is the dial's own pixels where it lies (the ops moved by a multiple of 4)
    const D = await cardRaw(cardSpec(dial0)), N = await cardRaw(cardSpec(num0));
    const at = (h) => { const b = new RegExp(`<button image="neeo/c/${h}"[^>]* x="(\\d+)" y="(\\d+)" width="(\\d+)" height="(\\d+)"`).exec(before); return b && { x: +b[1], y: +b[2], w: +b[3], h: +b[4] }; };
    const gd = at(dial0), gn = at(num0);
    let differ = 0; const where = [];
    for (let y = 0; y < N.height; y++) for (let x = 0; x < N.width; x++) for (let c = 0; c < 3; c++) {
      if (N.data[(y * N.width + x) * 4 + c] !== D.data[((y + gn.y - gd.y) * D.width + x + gn.x - gd.x) * 4 + c]) { differ++; if (where.length < 6) where.push([x, y, c, N.data[(y * N.width + x) * 4 + c], D.data[((y + gn.y - gd.y) * D.width + x + gn.x - gd.x) * 4 + c]]); }
    }
    // the number's ink lies wholly in its picture: the dial drawn without it differs from the dial only inside the box
    const spec = cardSpec(dial0), bare = await cardRaw({ ...spec, ops: spec.ops.filter((o) => o !== big(dial0)) });
    let outside = 0;
    for (let y = 0; y < D.height; y++) for (let x = 0; x < D.width; x++) {
      const i = (y * D.width + x) * 4, inBox = x >= gn.x - gd.x && x < gn.x - gd.x + gn.w && y >= gn.y - gd.y && y < gn.y - gd.y + gn.h;
      if (!inBox && (D.data[i] !== bare.data[i] || D.data[i + 1] !== bare.data[i + 1] || D.data[i + 2] !== bare.data[i + 2])) outside++;
    }
    const inside = gn.x >= gd.x && gn.y >= gd.y && gn.x + gn.w <= gd.x + gd.w && gn.y + gn.h <= gd.y + gd.h;
    const aligned = (gn.x - gd.x) % 4 === 0 && (gn.y - gd.y) % 4 === 0;
    for (let i = 0; i < 3; i++) { ui.uiAction('zzht.su.0'); advance(300); await new Promise((r) => setTimeout(r, 300)); } // (the clock is frozen: moved on by hand)
    const shown = ui.uiGuidata({ peek: 'heat' }), [dial1, num1] = pics(shown);
    const changed = imgs(shown).map((u, i) => (u !== imgs(before)[i] ? i : -1)).filter((i) => i >= 0);
    const early = runs.length;
    await new Promise((r) => setTimeout(r, 1400));
    const afterRest = [...runs];
    const rested = ui.uiGuidata({ peek: 'heat' }), [dial2, num2] = pics(rested);
    ui.uiAction('zzht.ok.0'); advance(400);
    ui.uiAction('zzht.pgn'); advance(400); ui.uiAction('zzht.pgn');
    const paged = ui.uiGuidata({ peek: 'heat' });
    ui.setDryHook(null);
    return { aheadNums, aheadDials, before: [target(dial0), target(num0)], shown: [target(dial1), target(num1)], rested: [target(dial2), target(num2)],
      numSize: [gn.w, gn.h], inside, aligned, differ, where, outside, changed, sameLayout: layout(before) === layout(shown), early, afterRest, runs, cur: ui.uiCurrent(), pagedHasLounge: /text="Lounge"/.test(paged) };
  },
  // 23 Dec: BACK on the Apple TV screen with the TV off leaves the screen (a jump to the one below it) and sends no
  // Menu to the Apple TV; with the TV on it is the Apple TV's Menu and the remote stays
  atvback() {
    const ran = [];
    ui.setDryHook((a) => { ran.push(a); });
    ui.uiAction('zzon.home.0'); advance(500); ui.uiGuidata();
    ui.uiAction('zzon.atv.0'); advance(500); ui.uiGuidata();
    advance(500); ui.uiAction('zza.left'); ui.uiAction('zza.up');
    const arrows = ran.filter((a) => /^atv:(left|up)$/.test(a)).length;
    advance(500); ui.uiAction('zza.back'); advance(300);
    const x = ui.uiGuidata();
    ui.setDryHook(null);
    return { menu: ran.includes('atv:menu'), jump: /ChangeScreen\('zhome[^']*',-1\)/.test(x), arrows };
  },
  // 23 Dec: the opening press (OK on a place that opens a screen reaches that screen's OK too), on either side of the
  // screen's onLoad: 20:11:15 zza.ok 2 ms before zzon.atv.0; 20:11:38 zzon.rooms.0 then zzr.ok.0 1 ms later
  async openpress() {
    const ran = [];
    ui.setDryHook((a) => { ran.push(a); });
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    ui.uiAction('zzon.home.0'); advance(500); ui.uiGuidata();
    ui.uiAction('zza.ok'); advance(2); ui.uiAction('zzon.atv.0'); await wait(80);
    const okBefore = [...ran]; ran.length = 0;
    advance(1000); ui.uiAction('zza.ok'); await wait(10);
    const okLater = [...ran]; ran.length = 0;
    ui.uiAction('zzon.home.0'); advance(500);
    ui.uiAction('zzon.rooms.0'); advance(1); ui.uiAction('zzr.ok.0'); await wait(80);
    const roomsAfter = [...ran]; ran.length = 0;
    advance(1000); ui.uiAction('zzr.ok.0'); await wait(10);
    const roomsLater = [...ran]; ran.length = 0;
    // an OK for a screen not reported yet, and no onLoad follows: it runs after the hold
    ui.uiAction('zzon.home.0'); advance(500); ui.uiAction('zza.ok'); await wait(80);
    const okNoOpen = [...ran];
    ui.setDryHook(null);
    return { okBefore, okLater, roomsAfter, roomsLater: roomsLater.length, okNoOpen };
  },
  // 23 Dec: the docked screen is pushed at most DOCK_PUSH_MAX times without its onLoad, and never to an older layout
  dockpush() {
    const pushes = (n) => { let c = 0; for (let i = 0; i < n; i++) { advance(31_000); if (/ChangeScreen\('zdock/.test(ui.uiGuidata())) c++; } return c; };
    ui.uiAction('zzon.home.0'); advance(500); ui.uiGuidata();
    const unanswered = pushes(20);
    ui.uiAction('zzon.dock.0'); advance(300); ui.uiGuidata();
    advance(5000); ui.uiGuidata(); // woken: back to Home
    ui.uiAction('zzon.home.0'); advance(500); ui.uiGuidata();
    const again = pushes(8);
    ui.uiReset('reload'); ui.uiStale(true);
    const stale = pushes(8);
    return { unanswered, again, stale };
  },
  // 7: ui-options is read at most once a second, and a word written to it counts within a second or so
  async optcache() {
    ui.uiAction('zzon.home.0'); ui.uiGuidata();
    reads.clear();
    for (let i = 0; i < 5; i++) ui.uiGuidata();
    const perFivePolls = reads.get('ui-options') ?? 0;
    const file = new URL('../data/brain/ui-options', new URL(`file://${H.ROOT}/src/`));
    const had = ui.uiOptions().has('perftest');
    fs.writeFileSync(file, realRead(file, 'utf8') + ' perftest');
    await new Promise((r) => setTimeout(r, 1100));
    return { perFivePolls, had, seen: ui.uiOptions().has('perftest') };
  }
};

for (const name of (process.env.PERF_CHECKS ?? '').split(',').filter(Boolean)) {
  try { results[name] = await checks[name](); } catch (e) { results[name] = { error: e.stack ?? String(e) }; }
}
console.log(JSON.stringify({ results, violations }));
process.exit(0);
