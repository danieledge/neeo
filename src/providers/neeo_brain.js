// Provider `neeo_brain` (IR): the stock NEEO brain's own REST API triggers the device macros and recipes set up in the
// NEEO app before its cloud closed. The brain's IR blasters send them; no rooting needed, the brain must stay on.
//
// UNTESTED. Written from the documented API of the stock brain (port 3000), never run against a brain with IR devices:
// the brain in the house this was written in has none, and it is never contacted by this code's tests. Needs a beta
// owner to confirm (docs/GENERIC-RELEASE-PLAN.md, IR). As documented:
//   GET /v1/projects/home                                                    the project: rooms, their devices, macros, recipes
//   GET /v1/projects/home/rooms/<room>/devices/<device>/macros/<macro>/trigger   one device macro (POWER ON, VOLUME UP ...)
//   GET /v1/projects/home/rooms/<room>/recipes/<recipe>/execute                  a recipe ("Watch TV")
// <room>, <device>, <macro>, <recipe> are the brain's keys (long digit strings). Config may give names instead; they
// are looked up in the project once (and again when one is not found) and matched without regard to case.
const KEY = /^\d+$/;
const list = (x) => (Array.isArray(x) ? x : Object.values(x ?? {}));
const same = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();

export function neeoBrain({ sink, host, port = 3000 }) {
  const base = `http://${host}:${port}/v1/projects/home`;
  let project = null;
  async function load(force) {
    if (project && !force) return project;
    const text = await sink.http('GET', base);
    project = typeof text === 'string' ? JSON.parse(text) : text;
    return project;
  }
  /** The key of `name` among `items` (by key, name or label). */
  const find = (items, name) => list(items).find((x) => String(x.key) === String(name) || same(x.name, name) || same(x.label, name));
  async function keys({ room, device, macro, recipe }) {
    if ([room, device ?? '0', macro ?? recipe].every((v) => KEY.test(String(v)))) return { room, device, macro, recipe };
    for (const force of [false, true]) {
      const p = await load(force);
      const r = find(p?.rooms, room);
      const d = device != null ? find(r?.devices, device) : null;
      const m = macro != null ? find(d?.macros, macro) : null;
      const c = recipe != null ? find(r?.recipes, recipe) : null;
      if (r && (recipe != null ? c : d && m)) return { room: r.key, device: d?.key, macro: m?.key, recipe: c?.key };
    }
    throw new Error(`the NEEO brain has no ${recipe != null ? `recipe "${recipe}"` : `macro "${macro}" on "${device}"`} in room "${room}"`);
  }
  const enc = encodeURIComponent;
  return {
    base,
    /** { room, device, macro } or { room, recipe }: run it on the brain. */
    async run(a) {
      const k = await keys(a);
      const url = a.recipe != null
        ? `${base}/rooms/${enc(k.room)}/recipes/${enc(k.recipe)}/execute`
        : `${base}/rooms/${enc(k.room)}/devices/${enc(k.device)}/macros/${enc(k.macro)}/trigger`;
      return sink.http('GET', url);
    },
    /** Every macro and recipe the brain has, for a picker (Phase 4's admin page). */
    async catalogue() {
      const p = await load(true);
      return list(p?.rooms).map((r) => ({
        room: r.name, key: r.key,
        recipes: list(r.recipes).map((c) => ({ name: c.name ?? c.label, key: c.key })),
        devices: list(r.devices).map((d) => ({ name: d.name, key: d.key, macros: list(d.macros).map((m) => ({ name: m.name ?? m.label, key: m.key })) }))
      }));
    }
  };
}
