// The Heating screen's state (23 Dec): Home Assistant climate entities as zones, what each one shows, and the next
// target or mode a key asks for. No drawing here (src/ui/heating.js draws), no calls (the controller's climate.temp /
// climate.mode actions make them). A target or mode just asked for is shown at once (optimistic) until Home Assistant
// reports it, or for OPT_MS at most.

export const OPT_MS = 8000;
// climate supported_features: TARGET_TEMPERATURE = 1 (HA ClimateEntityFeature)
const TARGET = 1;
const MODE_WORD = { heat: 'Heat', auto: 'Auto', off: 'Off', cool: 'Cool', heat_cool: 'Heat / cool', dry: 'Dry', fan_only: 'Fan' };
const ACTION_WORD = { heating: 'Heating', idle: 'Idle', off: 'Off', cooling: 'Cooling', drying: 'Drying', fan: 'Fan', preheating: 'Preheating', defrosting: 'Defrosting' };

/** One decimal at most, no trailing ".0" ("19.5", "20"). */
export const fmtTemp = (t) => (Number.isFinite(t) ? String(Math.round(t * 10) / 10) : '--');

/** states: a Map-like of Home Assistant states (get, iteration); cfg: config.js HEATING ({ zones, step, modes }). */
export function createClimate({ states, cfg = { zones: null, step: null, modes: ['heat', 'auto', 'off'] }, now = () => Date.now() }) {
  const opt = new Map(); // id -> { target, mode, until }
  const st = (id) => states.get(id);

  /** The zones in order: the config's, else every climate entity (by name). */
  function zones() {
    if (cfg.zones) return cfg.zones.map((z) => ({ id: z.id, name: z.name ?? st(z.id)?.attributes?.friendly_name ?? z.id.split('.')[1] }));
    const out = [];
    for (const [id, s] of states) if (id.startsWith('climate.')) out.push({ id, name: s.attributes?.friendly_name ?? id.split('.')[1] });
    return out.sort((a, b) => a.name.localeCompare(b.name, 'en-GB'));
  }

  /** What a zone shows: { id, name, ok (reachable), current, target, mode, action, line, heating, canTarget, modes,
   *  step, min, max }. The target and mode just asked for win for a few seconds. */
  function view(z) {
    const s = st(z.id), a = s?.attributes ?? {}, o = opt.get(z.id), t = now();
    // what was asked for is shown until Home Assistant reports it (or OPT_MS passes)
    const done = o && s && (o.target == null || a.temperature === o.target) && (o.mode == null || s.state === o.mode);
    const live = o && t < o.until && !done ? o : null;
    if (o && !live) opt.delete(z.id);
    const ok = !!s && s.state !== 'unavailable' && s.state !== 'unknown';
    const mode = live?.mode ?? s?.state ?? null;
    const target = live?.target ?? (Number.isFinite(a.temperature) ? a.temperature : null);
    const current = Number.isFinite(a.current_temperature) ? a.current_temperature : null;
    const canTarget = ok && !!((a.supported_features ?? 0) & TARGET) && target != null;
    // what it is doing: hvac_action when the integration gives one, else the mode (evohome gives none)
    const action = a.hvac_action ?? null;
    const heating = action ? action === 'heating' || action === 'preheating' : mode !== 'off' && canTarget && current != null && current < target - 0.2;
    const modes = (cfg.modes ?? ['heat', 'auto', 'off']).filter((m) => (a.hvac_modes ?? []).includes(m));
    // without hvac_action a zone in heat mode is "Heating" below its target, else "Idle"; other modes say their name
    const line = !ok ? 'Unavailable' : mode === 'off' ? 'Off' : action ? ACTION_WORD[action] ?? action : mode === 'heat' && canTarget ? (heating ? 'Heating' : 'Idle') : MODE_WORD[mode] ?? mode ?? '';
    const step = cfg.step ?? (Number.isFinite(a.target_temp_step) ? a.target_temp_step : 0.5);
    return { id: z.id, name: z.name, ok, current, target, mode, action, line, heating, canTarget, modes, step,
      min: Number.isFinite(a.min_temp) ? a.min_temp : 5, max: Number.isFinite(a.max_temp) ? a.max_temp : 35 };
  }

  /** The target one step up (dir 1) or down (-1), on the step grid, within min..max; null when it cannot move. Shown at
   *  once. A held arrow steps from the target just asked for, not from the last one Home Assistant reported. */
  function stepTarget(id, dir) {
    const z = zones().find((x) => x.id === id);
    if (!z) return null;
    const v = view(z);
    if (!v.canTarget) return null;
    const next = Math.round((Math.round(v.target / v.step) + Math.sign(dir)) * v.step * 100) / 100;
    const t = Math.min(v.max, Math.max(v.min, next));
    if (t === v.target) return null;
    opt.set(id, { ...opt.get(id), target: t, until: now() + OPT_MS });
    return t;
  }

  /** The next mode of the zone's (heat -> auto -> off -> heat, those it supports); null with fewer than two. */
  function nextMode(id) {
    const z = zones().find((x) => x.id === id);
    if (!z) return null;
    const v = view(z);
    if (!v.ok || v.modes.length < 2) return null;
    const i = v.modes.indexOf(v.mode), m = v.modes[(i + 1) % v.modes.length];
    opt.set(id, { ...opt.get(id), mode: m, until: now() + OPT_MS });
    return m;
  }

  /** A call failed: show Home Assistant's own state again. */
  const drop = (id) => opt.delete(id);

  return { zones, view, stepTarget, nextMode, drop, MODE_WORD };
}
