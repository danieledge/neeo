// A sink that records calls instead of making them (tests, dry runs). No imports: unit tests load it without the config.

/** One call in words (logs and test failures). */
export function describe(c) {
  const j = (o) => (o && Object.keys(o).length ? ` ${JSON.stringify(o)}` : '');
  if (c.via === 'ha') return `ha ${c.service}${j(c.data)}${c.target ? ` -> ${JSON.stringify(c.target.entity_id ?? c.target)}` : ''}`;
  if (c.via === 'ma') return `ma ${c.command}${j(c.args)}`;
  if (c.via === 'bridge') return `bridge ${c.path}${j(c.body)}`;
  return `http ${c.method} ${c.url}${j(c.body)}`;
}

/**
 * A sink that records instead of acting. `reply(call)` answers reads (default: undefined). `calls` holds every call
 * as { via: 'ha', service: 'light.turn_on', data, target } / { via: 'ma', command, args } / { via: 'bridge', path,
 * body } / { via: 'http', method, url } (keep: false = log only, for a long dry run).
 */
export function recorder({ reply = () => undefined, log, keep = true } = {}) {
  const calls = [];
  const rec = (c) => { if (keep) calls.push(c); log?.(describe(c)); return Promise.resolve(reply(c)); };
  return {
    calls,
    ha: (domain, service, data = {}, target) => rec({ via: 'ha', service: `${domain}.${service}`, data, ...(target ? { target } : {}) }),
    ma: (command, args = {}) => rec({ via: 'ma', command, args }),
    bridge: (path, body) => rec({ via: 'bridge', path, body }),
    http: (method, url, { body } = {}) => rec({ via: 'http', method, url, ...(body !== undefined ? { body } : {}) })
  };
}
