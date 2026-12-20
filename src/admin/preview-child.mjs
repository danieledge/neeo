// The admin page's check and preview of an unsaved config (Phase 4), in a child process of its own, because the config
// is read once when the modules load (settings.js, config.js). The parent (src/admin/preview.js) writes the config to
// a private temp file and runs this with NEEO_CONFIG pointing at it and a clean environment (no tokens).
//
// It loads only the config, Home's layout and its plan (src/ui/homeplan.js): no Home Assistant, Music Assistant,
// bridge, brain or remote; nothing is written. Prints one JSON line: { ok, model } or { ok: false, errors }.
//   PREVIEW_OPTIONS  the option words (native, scenes) of the running server; PREVIEW_THEME night | day;
//   PREVIEW_ROOM     the room to show (an index); PREVIEW_CHECK=1 only loads the config (the save's last check).
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
// belt and braces: this process has no business on the network
globalThis.fetch = async () => { throw new Error('no network in the preview'); };
globalThis.WebSocket = class { constructor() { throw new Error('no network in the preview'); } };

try {
  const cfg = await import('../config.js');
  if (process.env.PREVIEW_CHECK === '1') { out({ ok: true }); process.exit(0); }
  const room = Number(process.env.PREVIEW_ROOM ?? 0);
  if (room > 0) cfg.useRoom(room);
  const words = new Set((process.env.PREVIEW_OPTIONS ?? '').split(/\s+/).filter(Boolean));
  const { homePlan } = await import('../ui/homeplan.js');
  out({ ok: true, model: homePlan({ native: words.has('native'), scenesOn: words.has('scenes'), theme: process.env.PREVIEW_THEME === 'day' ? 'day' : 'night' }) });
} catch (e) {
  out({ ok: false, errors: e.problems ?? [String(e.message).split('\n')[0]] });
}
process.exit(0);
