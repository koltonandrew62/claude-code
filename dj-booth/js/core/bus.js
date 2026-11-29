// App-wide event bus. Event names and payloads are listed in the contract.

const map = new Map();

export const bus = {
  on(ev, fn) {
    if (!map.has(ev)) map.set(ev, new Set());
    map.get(ev).add(fn);
    return () => bus.off(ev, fn);
  },
  once(ev, fn) {
    const off = bus.on(ev, p => { off(); fn(p); });
    return off;
  },
  off(ev, fn) { map.get(ev)?.delete(fn); },
  emit(ev, payload) {
    const s = map.get(ev);
    if (!s) return;
    for (const fn of [...s]) { try { fn(payload); } catch (e) { console.error(`[bus] ${ev}`, e); } }
  },
};

/** Shorthand for a user-facing notification. kind: 'info' | 'ok' | 'warn' | 'error' */
export const toast = (msg, kind = 'info') => bus.emit('toast', { msg, kind });
