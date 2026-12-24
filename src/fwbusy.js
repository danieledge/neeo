// 24 Dec (the owner: the v20 install never started on the dock with the docked clock screen on): fwauto's `busy` waits
// for a minute without layouts or pictures to the remote (21 Dec, v11 ran out of memory). The docked screen sends its
// clock picture every minute (and its camera still, a new cover), so that minute never came. Only traffic that comes
// from someone using the remote counts now; the remote's own background refresh does not.
//
// Counts as use (busy):
//  - anything while a live camera is on screen (its frames fill the remote's memory);
//  - anything within USE_MS of a key or touch (S.lastUser in ui.js);
//  - a layout (screenContent) for any screen but the docked one (a pick-up, a reload, a doorbell jump);
//  - a picture within USE_MS of other traffic that counted (the pictures a user-driven layout fetches).
// Background (not busy): the docked screen's own layout and pictures, and pictures on any screen when nobody has used
// the remote for USE_MS and nothing that counted went in that time (header clocks, a new cover).
export const USE_MS = 60_000;

/** Does this heavy traffic count as use? `layout`: a screenContent went (else a picture); `cur`: the screen the remote
 *  is on; `lastUser`: the last key or touch; `live`: a live camera on screen; `useAt`: the last traffic that counted. */
export function heavyIsUse({ t, layout = false, cur, lastUser = 0, live = false, useAt = 0 }) {
  if (live) return true;
  if (t - (lastUser ?? 0) < USE_MS) return true;
  if (cur === 'dock') return false;
  if (layout) return true;
  return t - (useAt ?? 0) < USE_MS;
}

/** Keeps when heavy traffic last went (`heavyAt`, all of it) and when traffic that counts as use last went (`useAt`). */
export function createUseTracker() {
  let heavyAt = 0, useAt = 0;
  return {
    heavy(t, o = {}) { heavyAt = t; if (heavyIsUse({ ...o, t, useAt })) useAt = t; },
    heavyAt: () => heavyAt,
    useAt: () => useAt,
    reset() { heavyAt = 0; useAt = 0; }
  };
}
