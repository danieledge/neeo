// 23 Dec: what a NEW install gets when a switch file is missing. An install that has the file keeps exactly what it
// says; these apply only to a missing file (pure: the callers read the files).
import { existsSync, mkdirSync } from 'node:fs';
import { writeAtomic } from './safefile.js';

/** data/brain/ui-options missing and the remote runs a patched build (v2 or later): the newer layout's words. Left out
 *  on purpose: warmup, predict (experiments that add traffic), overtext (unproven layering), dither (a look), fwinfo
 *  (a test aid). The stock firmware gets none: they need the patched fonts and glyphs. */
export const DEFAULT_UI_WORDS = ['native', 'scenes', 'smartkeys', 'doorbell', 'icons', 'shapes', 'jpeg', 'rgb3', 'applogos', 'overdisc', 'fwv2', 'adaptive', 'pickup', 'heroart', 'neutral', 'volbar', 'upnext'];
export const uiWordsWhenMissing = (fw) => ((fw ?? 0) >= 2 ? DEFAULT_UI_WORDS : []);

/** data/brain/radio missing: on, unless the server runs standalone (no brain to talk to). */
export const radioWhenMissing = (standalone) => !standalone;

/** data/brain/fw-auto's text (null = missing) -> on | off | ask. Missing = on: an existing install as before. */
export const fwAutoModeOf = (text) => { const t = text?.trim(); return t === 'off' ? 'off' : t === 'ask' ? 'ask' : 'on'; };

/** At start: a fresh data dir (none of fw-auto, fw-auto.json, fw-running) gets fw-auto = ask, so each new build waits
 *  for one confirmation on the setup page. Returns true when it wrote it. dir: a file URL or path ending in '/'. */
export function markFreshFwAuto(dir) {
  const at = (f) => (dir instanceof URL ? new URL(f, dir) : `${dir}${f}`);
  if (['fw-auto', 'fw-auto.json', 'fw-running'].some((f) => existsSync(at(f)))) return false;
  try { mkdirSync(dir, { recursive: true }); writeAtomic(at('fw-auto'), 'ask\n'); return true; } catch { return false; }
}
