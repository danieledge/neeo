// A scratch tree for the child-process tests (snapshots, routing): src/ copied (or another tree's src/), node_modules
// linked, a data/ of its own with the given config files, a made-up img-key and the ui-options words. Nothing the dev
// server reads or writes is touched.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = fileURLToPath(new URL('../..', import.meta.url));
export const at = (...p) => path.join(REPO, ...p);

/** config: { 'config.yaml': <path> ... }; src: the src/ folder to copy (default this repo's). */
export function scratch({ config, options = '', fw, src = at('src') }) {
  const root = mkdtempSync(path.join(tmpdir(), 'neeo-snap-'));
  cpSync(src, path.join(root, 'src'), { recursive: true });
  for (const d of ['node_modules', 'tools', 'sim']) symlinkSync(at(d), path.join(root, d)); // read only
  writeFileSync(path.join(root, 'package.json'), readFileSync(at('package.json')));
  const data = path.join(root, 'data'), brain = path.join(data, 'brain');
  mkdirSync(brain, { recursive: true });
  for (const [name, from] of Object.entries(config)) cpSync(from, path.join(data, name));
  writeFileSync(path.join(data, 'img-key'), 'snapshotkey0000000000000', { mode: 0o600 }); // made up: never the real key
  writeFileSync(path.join(brain, 'ui-options'), options);
  if (fw) writeFileSync(path.join(brain, 'fw-running'), fw);
  return root;
}
