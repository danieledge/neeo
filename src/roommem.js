// The room the remote is on, kept over a restart (Phase 4; left over from Phase 3): data/brain/room holds the room's
// name (a name, not a number, so reordering `rooms:` in the config cannot land the remote in another room). A name the
// config no longer has, or no file, is the first room.
import { mkdirSync, readFileSync } from 'node:fs';
import { writeAtomic } from './safefile.js';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOM_FILE = fileURLToPath(new URL('../data/brain/room', import.meta.url));

/** The index in `names` of the room kept in `file`, else 0. */
export function savedRoom(names, file = ROOM_FILE) {
  let name;
  try { name = readFileSync(file, 'utf8').trim(); } catch { return 0; }
  const i = names.indexOf(name);
  return i > 0 ? i : 0;
}

/** Keep `name` as the room the remote is on. Never throws: losing the memory must not stop a room change. */
export function saveRoom(name, file = ROOM_FILE) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeAtomic(file, `${name}\n`);
    return true;
  } catch { return false; }
}
