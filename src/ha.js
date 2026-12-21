// Home Assistant WebSocket client: keeps every state in memory, emits changes, calls services.
// HA_URL / HA_TOKEN come from ~/.secrets (Vaultwarden "Home Assistant").
import { EventEmitter } from 'node:events';

const HA_URL = (process.env.HA_URL ?? '').replace(/\/$/, '');
const HA_TOKEN = process.env.HA_TOKEN ?? '';

class HA extends EventEmitter {
  states = new Map();
  connected = false;
  #ws = null;
  #seq = 0;
  #pending = new Map();
  #retry = 1000;
  #openedAt = 0;
  #authedAt = 0;

  start() {
    // 21 Dec (reliability review): this used to throw, which stopped the server at start; without Home Assistant the
    // remote still gets its screens (offline), and the log says why
    if (!HA_URL || !HA_TOKEN) { console.error('[ha] HA_URL / HA_TOKEN not set: Home Assistant stays offline'); return; }
    this.#open();
    // Heartbeat: a half-open socket (HA host gone without a close) never fires onclose, so states would freeze and
    // calls hang. No pong within 10 s = drop it and reconnect.
    setInterval(() => {
      const ws = this.#ws;
      if (this.connected && ws) this.send({ type: 'ping' }, 10_000).catch(() => this.#drop(ws));
      // 19 Dec: a socket that never got to auth_ok (HA restarting, or a stalled open) left us "offline" for hours
      // with no retry: one still not connected 30 s after opening is dropped and opened again
      else if (ws && stuckBeforeReady({ connected: this.connected, openedAt: this.#openedAt, authedAt: this.#authedAt, now: Date.now() })) { console.warn('[ha] stuck before auth_ok: reconnecting'); this.#drop(ws); }
    }, 30_000).unref();
  }

  #open() {
    const ws = new WebSocket(`${HA_URL.replace(/^http/, 'ws')}/api/websocket`);
    this.#ws = ws;
    this.#openedAt = Date.now();
    this.#authedAt = 0;
    // #onMessage is async: a rejection there (socket closed between auth_ok and get_states, as when HA restarts)
    // was unhandled and took the whole process down. Treat it as a lost connection instead.
    ws.onmessage = (ev) => {
      if (this.#ws !== ws) return;
      let m;
      try { m = JSON.parse(String(ev.data)); } catch { return; }
      this.#onMessage(m).catch((e) => { console.warn('[ha]', e.message); this.#drop(ws); });
    };
    ws.onclose = () => this.#drop(ws);
    ws.onerror = () => {};
  }

  /** The connection `ws` is gone (closed, failed or silent): fail its calls and reconnect, once per socket. */
  #drop(ws) {
    if (this.#ws !== ws) return;
    this.#ws = null;
    try { ws.close(); } catch { /* already closing */ }
    const was = this.connected;
    this.connected = false;
    for (const p of this.#pending.values()) { clearTimeout(p.timer); p.reject(new Error('HA connection closed')); }
    this.#pending.clear();
    if (was) this.emit('status', false);
    setTimeout(() => this.#open(), this.#retry);
    this.#retry = Math.min(this.#retry * 2, 30_000);
  }

  async #onMessage(m) {
    if (m.type === 'auth_required') { this.#ws.send(JSON.stringify({ type: 'auth', access_token: HA_TOKEN })); return; }
    if (m.type === 'auth_invalid') { console.error('[ha] auth invalid'); return; }
    if (m.type === 'auth_ok') {
      this.#authedAt = Date.now();
      const states = await this.send({ type: 'get_states' }, 60_000);
      this.states = new Map(states.map((s) => [s.entity_id, s]));
      await this.send({ type: 'subscribe_events', event_type: 'state_changed' });
      this.connected = true;
      this.#retry = 1000; // (21 Dec: only now; reset at auth_ok, a get_states failing again and again retried every second)
      this.emit('status', true);
      this.emit('ready');
      return;
    }
    if (m.type === 'event') {
      const e = m.event;
      if (e.event_type === 'state_changed') {
        const { entity_id, new_state, old_state } = e.data;
        if (new_state) this.states.set(entity_id, new_state); else this.states.delete(entity_id);
        this.emit('state', entity_id, new_state, old_state);
      }
      return;
    }
    if (m.type === 'result' || m.type === 'pong') {
      const p = this.#pending.get(m.id);
      if (!p) return;
      this.#pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.success === false) p.reject(new Error(m.error?.message ?? 'HA error'));
      else p.resolve(m.result);
    }
  }

  send(msg, timeoutMs = 20_000) {
    const id = ++this.#seq;
    return new Promise((resolve, reject) => {
      if (!this.#ws || this.#ws.readyState !== 1) return reject(new Error('HA not connected'));
      // a call HA never answers used to hang its /api/action request for good
      const timer = setTimeout(() => { this.#pending.delete(id); reject(new Error(`HA ${msg.type} timed out`)); }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.#ws.send(JSON.stringify({ id, ...msg }));
    });
  }

  call(domain, service, data = {}, target) {
    return this.send({ type: 'call_service', domain, service, service_data: data, ...(target ? { target } : {}) });
  }

  state(id, fallback = undefined) { return this.states.get(id)?.state ?? fallback; }
  attr(id, key) { return this.states.get(id)?.attributes?.[key]; }

  /** GET an authenticated HA path (camera_proxy, media_player_proxy...) as a Buffer. */
  async fetchBuffer(path) {
    // An absolute URL (an entity_picture can be a provider's own https link) is fetched WITHOUT the token:
    // the HA token only ever goes to HA itself.
    const url = /^https?:/.test(path) ? path : `${HA_URL}${path}`;
    const own = url.startsWith(HA_URL + '/');
    const r = await fetch(url, { headers: own ? { Authorization: `Bearer ${HA_TOKEN}` } : {}, signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`HA ${path.split("?")[0]} -> ${r.status}`); // no query: media proxy URLs carry an access token
    return Buffer.from(await r.arrayBuffer());
  }
}

/** 21 Dec (reliability review): a socket is stuck when it has been open 30 s without reaching auth_ok. Once it has, its
 *  get_states has a 60 s limit of its own: a slow HA (a big instance starting) used to be dropped in the middle of it
 *  at 30 s, again and again, and never connected. */
export function stuckBeforeReady({ connected, openedAt, authedAt, now }) { // authedAt: this socket's auth_ok, else 0
  return !connected && !authedAt && now - openedAt > 30_000;
}

export const ha = new HA();
