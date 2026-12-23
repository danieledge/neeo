// npm test     The viewer (/admin/viewer/, src/viewer/ + admin/viewer/): it draws what the server sends the remote,
// from its own session, and its actions are a dry run. The session runs in a scratch copy of src/ in the fake house
// (test/snapshot/viewer.mjs: offline, no processes, no network); the page's model (admin/viewer/model.js) is plain code
// and is tested here directly. The login is tested in test/admin.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { at, scratch } from './snapshot/scratch.mjs';
import { parseXml, loadGui, callbacks, frame, hitAt, layoutText, colour, screenKeys } from '../admin/viewer/model.js';

const NATIVE = 'warmup icons shapes jpeg rgb3 native overtext applogos overdisc fwv2 adaptive pickup doorbell scenes smartkeys heroart neutral dither volbar upnext predict';

/** One case of the harness in a fresh scratch tree (no NEEO_DRYRUN: the viewer's own dry run is what is tested). */
function viewerCase(name, { options = '', scenario = 'music' } = {}) {
  const root = scratch({ config: { 'config.yaml': at('config.example.yaml') }, options, fw: 'v14' });
  try {
    const env = { PATH: process.env.PATH, HOME: root, TZ: 'Europe/London', LANG: 'C.UTF-8', NEEO_THEME: 'night',
      MA_URL: 'http://ma.example', MA_TOKEN: 'viewer', ATV_BRIDGE_URL: 'http://atv.example', SNAP_ROOT: root, SNAP_SCENARIO: scenario,
      SNAP_TIME: String(Date.parse('2026-12-20T20:30:00Z')), VIEWER_CASE: name, VIEWER_MODEL: at('admin', 'viewer', 'model.js') };
    const s = execFileSync(process.execPath, [at('test', 'snapshot', 'viewer.mjs')], { env, cwd: root, encoding: 'utf8', timeout: 90_000, stdio: ['ignore', 'pipe', 'pipe'] });
    return JSON.parse(s.trim().split('\n').pop());
  } finally { rmSync(root, { recursive: true, force: true }); }
}

for (const [label, options] of [['plain', ''], ['native', NATIVE]]) {
  test(`viewer: Home, Lights, Now playing and About drawn from our gui_xml and guidata (${label})`, () => {
    const r = viewerCase('render', { options });
    assert.equal(r.crashed, undefined, r.crashed);
    assert.ok(r.ok, r.error);
    assert.equal(r.start, 'zhome', 'guiConfig starts on our Home');
    assert.equal(r.statusBar, 30);
    assert.ok(r.ours > 50, `our screens are in the layout (${r.ours})`);
    if (label === 'native') for (const f of ['geist18', 'ico28', 'disc']) assert.ok(r.fonts.includes(f), `font ${f} declared`);
    const { zhome, zlights, znp, systeminfo } = r.shots;
    assert.equal(zhome.cur, 'home'); assert.equal(zlights.cur, 'lights'); assert.equal(znp.cur, 'np');
    for (const [id, s] of Object.entries(r.shots)) {
      assert.ok(s.inBounds, `${id}: everything inside 480 x 800`);
      assert.ok(s.hits > 0, `${id}: something to press`);
      assert.ok(s.texts.includes('20:30'), `${id}: the status bar clock`);
    }
    for (const s of [zhome, zlights, znp]) assert.ok(s.content > 0, 'the live area was filled from <screenContent>');
    assert.ok(zhome.bars >= 4, 'Home: the focus frame (four bars at 100)');
    assert.ok(znp.texts.includes('Harbour Lights'), 'Now playing: the fake house\'s track');
    assert.ok(zlights.texts.includes('Lights'), 'Lights: its title');
    if (label === 'native') {
      assert.ok(zhome.texts.includes('Lights') && zhome.texts.includes('Music'), 'Home: its rows as native text');
      assert.ok(zlights.texts.includes('Ceiling') || zlights.texts.length > 5, 'Lights: the light names');
    }
    assert.ok(systeminfo.texts.includes('Patched v14'), 'About: ours, naming the firmware the remote runs');
    assert.deepEqual(r.houseCalls, []); assert.deepEqual(r.violations, []);
    assert.equal(r.pic?.status, 200); assert.equal(r.pic.type, 'image/png'); assert.ok(r.pic.png, 'a card decoded to PNG');
    assert.equal(r.nopic.status, 404);
  });
}

test('viewer: dry run: every action of the layout is described, none reaches the house, the real remote is not moved', () => {
  const r = viewerCase('dry', { options: NATIVE });
  assert.equal(r.crashed, undefined, r.crashed);
  assert.ok(r.ok, r.error);
  assert.ok(r.tried > 100, `tried ${r.tried} action ids`);
  assert.ok(r.described > 10, `described ${r.described} house calls`);
  assert.deepEqual(r.errors, []);
  assert.equal(r.liveFlags, 0);
  assert.deepEqual(r.houseCalls, [], 'no Home Assistant service call');
  assert.deepEqual(r.writes, [], 'no request that is not a read');
  assert.deepEqual(r.violations, [], 'no Music Assistant command but reads, no process');
  for (const id of ['zzpwlong', 'zzfw.radio', 'zzfw.dock', 'zzrm.ok.0', 'zzset.ok.1', 'zzset.ok.5', 'zzset.ok.6']) assert.ok(r.refused.includes(id), `${id} refused in dry run`);
  assert.deepEqual(r.realAfter, r.realBefore, 'the real remote\'s screen, way back, doorbell alert and room are as they were');
  assert.deepEqual(r.changed, [], 'no file of data/brain/ changed');
  assert.ok(r.sample.length && r.sample.every((s) => /^zz\S+ -> \S/.test(s) && !/undefined/.test(s)), r.sample.join('\n')); // explain.js: words for each call
});

test('viewer model: XML, callbacks, colours, keys', () => {
  const x = parseXml('<doc><a b="1 &amp; 2" c=\'x\'/><screen id="s"><key id="OK" onPress="TriggerAction(&apos;zzok&apos;)"/></screen><!-- c --></doc>');
  const doc = x.c[0];
  assert.equal(doc.c[0].a.b, '1 & 2'); assert.equal(doc.c[0].a.c, 'x');
  assert.deepEqual(screenKeys(doc.c[1]).OK.onPress, "TriggerAction('zzok')");
  assert.deepEqual(callbacks("TriggerAction('zzh.ok');ChangeScreen('zlights-2', -1);HidePopup()"),
    [{ fn: 'TriggerAction', args: ['zzh.ok'] }, { fn: 'ChangeScreen', args: ['zlights-2', -1] }, { fn: 'HidePopup', args: [] }]);
  assert.equal(colour('#FFF4B860'), 'rgb(244,184,96)');
  assert.equal(colour('#00000000'), null);
  assert.equal(colour('#80000000'), 'rgba(0,0,0,0.502)');
});

test('viewer model: layout as the firmware (status bar + header, live areas, hidden, rows, popups, touches)', () => {
  const g = loadGui('<doc><header height="30"/><guiConfig startScreenId="a"/>'
    + '<popupStyle id="p" x="40" y="200" width="400" height="200" backgroundColor="#FF222222"><button x="0" y="0" width="100" height="50" text="OK" onClick="HidePopup()"/></popupStyle>'
    + '<screen type="Custom" id="a"><header height="70"><textView x="0" y="0" width="480" height="70" text="Title"/></header>'
    + '<button x="10" y="20" width="100" height="40" text="Go" font="normal" onClick="ChangeScreen(\'b\',1)"/>'
    + '<textView x="0" y="100" width="480" height="10" font="normal" text="too low"/>'
    + '<textView x="0" y="120" width="480" height="40" font="normal" text="[[v]]" hidden="[[h]]"/>'
    + '<screen type="Custom" id="a_live" x="0" y="200" width="480" height="300"><textView x="0" y="0" width="100" height="30" text="old"/></screen></screen>'
    + '<screen type="Custom" id="b"><button x="0" y="0" width="480" height="60" text="B"/></screen></doc>');
  assert.equal(g.start, 'a');
  const areas = new Map([['a_live', parseXml('<screenContent id="a_live"><textView x="5" y="6" width="100" height="30" text="new"/></screenContent>').c[0]]]);
  const f = frame(g, { screen: 'a', areas, vars: { v: 'shown', h: '0' } });
  const t = (s) => f.ops.find((o) => o.k === 'text' && o.s === s);
  assert.equal(t('Title').y, 30, 'the screen header under the status bar');
  assert.equal(t('Go').y, 30 + 70 + 20, 'elements under status bar and header');
  assert.ok(!t('too low') && f.ops.some((o) => o.k === 'skip' && o.s === 'too low'), 'lower than the font: not drawn');
  assert.ok(t('shown'), 'a variable filled in');
  assert.ok(t('new') && !t('old'), 'the live area shows the server\'s content');
  assert.equal(t('new').x, 5 + 5 * 0 + 0); assert.equal(t('new').y, 100 + 200 + 6);
  assert.ok(!frame(g, { screen: 'a', vars: { v: 'shown', h: '1' } }).ops.some((o) => o.s === 'shown'), 'hidden="1"');
  assert.equal(hitAt(f.hits, 20, 130).el.a.text, 'Go');
  const withPop = frame(g, { screen: 'a', popup: 'p', vars: {} });
  assert.equal(hitAt(withPop.hits, 20, 130).el, null, 'with a popup up, touches outside it go to the popup');
  assert.equal(hitAt(withPop.hits, 50, 210).el.a.text, 'OK');
});

test('viewer model: text measured as the firmware (glyph widths, 2 x sp for a space, sp and kerning between)', () => {
  const font = { h: 10, sp: 2, glyphs: { 65: [5, 0], 66: [4, 50], 95: [6, 90] }, kern: { '65,66': -1 } };
  const l = layoutText(font, 'AB A');
  // A(5) +sp+kern(2-1) B(4) +sp(2) space(4) +sp(2) A(5)
  assert.deepEqual(l.glyphs.map((g) => g.x), [0, 6, 18]);
  assert.equal(l.w, 23);
  assert.equal(layoutText(font, 'AZ').w, 5 + 2 + 6, 'a missing glyph: as wide as "_", not drawn');
  assert.equal(layoutText(font, 'AZ').glyphs.length, 1);
});

test('the old simulator and its unauthenticated /api/action are gone; / goes to the viewer', () => {
  const s = readFileSync(at('src', 'server.js'), 'utf8');
  assert.doesNotMatch(s, /['"]\/api\/action['"]/);
  assert.doesNotMatch(s, /startsWith\('\/sim|\/api\/(screen|popup|events|icons)['"]/);
  assert.match(s, /Location: '\/admin\/viewer\/'/);
  assert.match(s, /createViewerSession/);
});
