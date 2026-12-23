// 23 Dec (20:07:26 to past 20:13, firmware v18, a minute after the remote was woken from the docked screen): the remote
// stopped asking for guidata altogether, while its keys kept arriving (UDP) and its screens still fetched a picture now
// and then. Without polls nothing of ours reaches it: no layout (Search a blank page), no camera stills, no volume
// number or HidePopup (the popup stuck at 33), no Apple TV state, no jump (BACK on the Apple TV screen went nowhere).
// Its periodic stats post (/guilogger, every ~5.6 min) stopped too. Nothing the server sends can restart it: the only
// way to the remote is an answer to its own poll.
//
// Every key on firmware v3 or later is followed by a poll 0.2 s later (P3), so keys without a poll are a sure sign:
// STALL_KEYS of them over more than STALL_MS, and no poll since. Then one line in the log (and on the console, so the
// container log has it) says so and what to do on the remote; onStall runs once a stall, onBack when polls return.
export const STALL_KEYS = 3, STALL_MS = 20_000;

export function createPollStall({ now = () => Date.now(), log = () => {}, onStall = () => {}, onBack = () => {} } = {}) {
  let lastPoll = 0, keys = [], stalled = null;
  return {
    /** A guidata poll from the remote. */
    poll(t = now()) {
      if (stalled) {
        const s = stalled; stalled = null;
        log(`poll stall over: the remote polls again, ${Math.round((t - s.lastPoll) / 1000)} s after its last poll (${s.keys} keys meanwhile)`);
        try { onBack(s); } catch { /* only a note */ }
      }
      lastPoll = t; keys = [];
    },
    /** A key or touch from the remote (its TriggerAction ids; the poke is not one: it comes from a poll's answer). */
    action(id, t = now()) {
      if (id === 'zzpoke' || !lastPoll) return;
      if (stalled) { stalled.keys++; return; }
      keys.push(t);
      if (keys.length >= STALL_KEYS && t - keys[0] > STALL_MS) {
        stalled = { at: t, lastPoll, keys: keys.length, first: keys[0] };
        log(`POLL STALL: ${keys.length} keys in ${Math.round((t - keys[0]) / 1000)} s and no guidata poll for ${Math.round((t - lastPoll) / 1000)} s (each key brings one 0.2 s later): the remote's poll loop has stopped, so none of our screens can change on it. On the remote: Settings > Reload, or hold POWER to restart it`);
        try { onStall(stalled); } catch { /* only a note */ }
      }
    },
    state: () => stalled
  };
}
