// 23 Dec (the designer, docs/DESIGNER.md): a screen's own hardware keys from the config (`keys`, config.js KEYS).
// Phase 1: Home. Each mapped press becomes TriggerAction('zzk.<screen>.<key>.<short|long>') on the key (ui.js runs it
// through exec as kact:..., controller.js actionPlan); a press that opens a screen also changes screen on the remote
// itself, at once. Keys left out keep what ui.js gives them; the Apple TV screen and the others are not touched.
export const FW_KEY = { menu: 'MENU', mute: 'MUTE', ch_up: 'CHUP', ch_down: 'CHDOWN', vol_up: 'VOLUP', vol_down: 'VOLDOWN', back: 'BACK', power: 'POWER', ok: 'OK', up: 'UP', down: 'DOWN', left: 'LEFT', right: 'RIGHT' };

/** keys (ui.js's { FWID: { p, r, lp, lr } } of one screen copy) with the config's map applied, in place. */
export function applyKeyMap(screen, map, keys, { TA, GO }) {
  for (const [k, v] of Object.entries(map ?? {})) {
    const id = FW_KEY[k];
    if (!id || (!v.short && !v.long)) continue;
    const cur = { ...(keys[id] ?? {}) };
    const cb = (press) => { const a = v[press], t = TA(`zzk.${screen}.${k}.${press}`); return a.screen ? `${t};${GO(`z${a.screen}`, 1)}` : t; };
    if (v.short) {
      if (k === 'power') cur.r = cb('short');
      else { cur.p = cb('short'); delete cur.r; }
      delete cur.lr;
      // round 2, item 10: a key that keeps a long press of its own (smart MUTE) must send only one of the two
      if (!v.long && cur.lp != null && cur.p != null && cur.r == null) { cur.r = cur.p; delete cur.p; }
    }
    if (v.long) {
      // a key with both: the short one on release, so the firmware sends only one of them (as OK with a held action)
      if (cur.p != null && cur.r == null) { cur.r = cur.p; delete cur.p; }
      cur.lp = cb('long'); delete cur.lr;
    }
    keys[id] = cur;
  }
  return keys;
}
