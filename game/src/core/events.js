// Central event bus. Every cross-system notification goes through here.
// The bus keeps a ring buffer of recent events (for the debug overlay / tests)
// and per-type counters (for state tracking).
export class EventBus {
  constructor({ historySize = 512 } = {}) {
    this.handlers = new Map();
    this.history = [];
    this.historySize = historySize;
    this.counts = Object.create(null);
    this.tick = 0;
  }

  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type).add(fn);
    return () => this.off(type, fn);
  }

  once(type, fn) {
    const off = this.on(type, (p, t) => { off(); fn(p, t); });
    return off;
  }

  off(type, fn) {
    this.handlers.get(type)?.delete(fn);
  }

  emit(type, payload = {}) {
    this.counts[type] = (this.counts[type] || 0) + 1;
    this.history.push({ tick: this.tick, type, payload });
    if (this.history.length > this.historySize) this.history.shift();
    const run = (set) => {
      if (!set) return;
      for (const fn of [...set]) {
        try { fn(payload, type); } catch (err) { console.error(`[events] listener for "${type}" threw`, err); }
      }
    };
    run(this.handlers.get(type));
    run(this.handlers.get('*'));
  }

  /** Events of a type since a tick (inclusive). Handy in tests. */
  since(tick, type) {
    return this.history.filter((e) => e.tick >= tick && (!type || e.type === type));
  }

  clearHistory() { this.history.length = 0; this.counts = Object.create(null); }
}
