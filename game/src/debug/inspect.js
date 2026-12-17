// Pure helpers for the debug overlay / state inspector (Q1).
// No DOM, no three.js: safe to import from Node (tools, tests, replay scripts).

export const ENEMY_STATES = ['idle', 'patrol', 'alert', 'combat', 'cover', 'flank', 'search'];

const round = (v, d = 2) => (Number.isFinite(v) ? +v.toFixed(d) : v);

/** "12.30, 0.00, -4.10" */
export function fmtVec(v, d = 2) {
  if (!v || typeof v !== 'object') return '-';
  return [v.x, v.y, v.z].map((n) => (Number.isFinite(n) ? n.toFixed(d) : '?')).join(', ');
}

/** Compact number for counters: 1234 -> "1.23k", 2400000 -> "2.40M". */
export function fmtCount(n) {
  if (!Number.isFinite(n)) return '-';
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (n >= 1e4) return (n / 1e3).toFixed(1) + 'k';
  return String(Math.round(n));
}

/** Enemy counts: total, alive, dead, per behaviour state and per spawn group (alive only). */
export function enemyBreakdown(enemies = []) {
  const byState = Object.create(null);
  const byGroup = Object.create(null);
  let alive = 0;
  for (const e of enemies) {
    if (!e || !e.alive) continue;
    alive++;
    const st = e.state || 'idle';
    byState[st] = (byState[st] || 0) + 1;
    const g = e.group || '-';
    byGroup[g] = (byGroup[g] || 0) + 1;
  }
  return { total: enemies.length, alive, dead: enemies.length - alive, byState, byGroup };
}

/** "combat 3  alert 1  patrol 2" in a stable order (known states first). */
export function fmtByState(byState) {
  const keys = [...ENEMY_STATES.filter((k) => byState[k]), ...Object.keys(byState).filter((k) => !ENEMY_STATES.includes(k))];
  return keys.length ? keys.map((k) => `${k} ${byState[k]}`).join('  ') : 'none';
}

/** The current MissionDef step, via the mission service when present. */
export function currentStep(ctx) {
  try {
    const viaService = ctx?.services?.mission?.currentStep?.();
    if (viaService) return viaService;
  } catch { /* service mid-rewrite: fall back to the def */ }
  const i = ctx?.state?.mission?.stepIndex ?? 0;
  return ctx?.mission?.steps?.[i] || null;
}

/** Spawn groups from markers named sp_<group>_<n>: [{group, count}] sorted by name. */
export function spawnGroupsFromMarkers(markers = []) {
  const counts = new Map();
  for (const m of markers) {
    const match = /^sp_(.+)_(\d+)$/.exec(m?.name || '');
    if (!match) continue;
    counts.set(match[1], (counts.get(match[1]) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([group, count]) => ({ group, count }));
}

/**
 * Filter syntax: comma/space separated terms, substring match on the event type.
 * "enemy, weapon" keeps either; "-footstep" drops matches; empty keeps everything.
 */
export function parseFilter(text = '') {
  const include = [], exclude = [];
  for (const raw of String(text).toLowerCase().split(/[\s,]+/)) {
    if (!raw) continue;
    if (raw.startsWith('-') || raw.startsWith('!')) { if (raw.length > 1) exclude.push(raw.slice(1)); } else include.push(raw);
  }
  return { include, exclude };
}

export function matchesFilter(type, f) {
  const t = String(type).toLowerCase();
  if (f.exclude.some((x) => t.includes(x))) return false;
  return !f.include.length || f.include.some((x) => t.includes(x));
}

/** Newest `limit` events matching the filter, oldest first. */
export function filterEvents(history = [], filterText = '', limit = 12) {
  const f = parseFilter(filterText);
  const out = [];
  for (let i = history.length - 1; i >= 0 && out.length < limit; i--) {
    if (matchesFilter(history[i].type, f)) out.push(history[i]);
  }
  return out.reverse();
}

function fmtValue(v) {
  if (v === null || v === undefined) return String(v);
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : v.toFixed(2);
  if (typeof v === 'string') return v.length > 24 ? v.slice(0, 23) + '…' : v;
  if (typeof v === 'boolean') return v ? 'y' : 'n';
  if (Array.isArray(v)) return `[${v.length}]`;
  if (typeof v === 'object' && 'x' in v && 'z' in v) return `(${round(v.x, 1)},${round(v.y ?? 0, 1)},${round(v.z, 1)})`;
  if (typeof v === 'object') return '{…}';
  return typeof v;
}

/** One-line payload summary: "id=e12 type=rifleman headshot=y". */
export function summarizePayload(payload, max = 80) {
  if (!payload || typeof payload !== 'object') return payload === undefined ? '' : fmtValue(payload);
  const parts = [];
  let len = 0;
  for (const k of Object.keys(payload)) {
    const s = `${k}=${fmtValue(payload[k])}`;
    len += s.length + 1;
    parts.push(s);
    if (len > max) break;
  }
  const out = parts.join(' ');
  return out.length > max ? out.slice(0, max - 1) + '…' : out;
}

/** JSON.stringify that survives cycles, functions, typed arrays and three.js objects. */
export function safeStringify(value, space = 0) {
  const seen = new WeakSet();
  return JSON.stringify(value, (key, v) => {
    if (typeof v === 'function') return undefined;
    if (typeof v === 'bigint') return String(v);
    if (v && typeof v === 'object') {
      if (seen.has(v)) return '[cycle]';
      seen.add(v);
      if (v.isObject3D || v.isMaterial || v.isTexture || v.isBufferGeometry) return `[${v.type || 'three'}]`;
      if (ArrayBuffer.isView(v)) return Array.from(v);
    }
    return v;
  }, space);
}

/**
 * Self-contained run trace for bug reports and replay triage.
 * @param {object} o
 * @param {object} o.state live state
 * @param {object} [o.tracker] StateTracker
 * @param {object} [o.events] EventBus
 * @param {object} [o.snapshot] full state snapshot (defaults to a copy of state)
 * @param {string} [o.hash] hashState(state)
 * @param {object} [o.extra] anything else (loop stats, renderer info, telemetry)
 */
export function buildTrace({ state, tracker, events, snapshot, hash, extra = {} }) {
  return {
    format: 'black-meridian-trace',
    version: 1,
    createdAt: new Date().toISOString(),
    missionId: state?.missionId ?? null,
    levelId: state?.levelId ?? null,
    mode: state?.mode,
    tick: state?.time?.tick ?? 0,
    seed: state?.seed,
    hash: hash ?? null,
    debugFlags: { ...(state?.debug || {}) },
    tracker: tracker?.export?.() ?? null,
    events: events ? { counts: { ...events.counts }, history: events.history.slice() } : null,
    snapshot: snapshot ?? (state ? JSON.parse(safeStringify(state)) : null),
    ...extra,
  };
}

/** Group dotted diff paths by their first two segments: "enemies.3.pos.x" -> "enemies.3". */
export function summarizeDiff(paths = [], limit = 8) {
  const counts = new Map();
  for (const p of paths) {
    const key = p.split('.').slice(0, 2).join('.');
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const rows = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  return { total: paths.length, groups: rows.length, top: rows.slice(0, limit).map(([path, n]) => ({ path, n })) };
}
