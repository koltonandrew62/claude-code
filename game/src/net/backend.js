// Backend client (B2). Talks to the zero-dependency server in server/ (B1) over
// REST, with a local store that keeps the game fully usable without it.
//
// Design rules:
//  - Never throws. Every public method resolves to a value (null / [] / object).
//  - No DOM at import time. `location` / `localStorage` are only read through
//    guarded helpers, and only when the caller asks for them.
//  - Network only when a base URL is configured. With none, everything lands in
//    the local store (personal bests, last cloud save) and nothing is queued.
//  - Writes that fail for network reasons are queued (persisted to storage) and
//    drained in order once the server answers again.

export const STORAGE_KEYS = Object.freeze({
  backend: 'bm:backend',     // base URL override (also settable via ?backend=)
  device: 'bm:device',       // stable per-browser device id
  callsign: 'bm:callsign',
  profile: 'bm:profile',     // { profileId, token, baseUrl }
  queue: 'bm:queue',         // offline write queue
  bests: 'bm:pb',            // personal bests { missionId: { difficulty: [run] } }
  cloud: 'bm:cloud',         // last cloud save mirror { data, savedAt }
});

const MAX_QUEUE = 200;
const MAX_TELEMETRY_BATCH = 500;
const MAX_BESTS = 10;

// ---------------------------------------------------------------------------
// storage helpers
// ---------------------------------------------------------------------------

/** In-memory Storage-alike (headless, tests, sandboxed frames). */
export function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => map.clear(),
    get length() { return map.size; },
    _map: map,
  };
}

/** localStorage if usable, otherwise an in-memory fallback. Never throws. */
export function defaultStorage() {
  try {
    const ls = globalThis.localStorage;
    if (ls) {
      const probe = '__bm_probe__';
      ls.setItem(probe, '1');
      ls.removeItem(probe);
      return ls;
    }
  } catch {}
  return createMemoryStorage();
}

/** Wrap any storage so reads/writes cannot throw and JSON is handled. */
export function safeStore(storage) {
  const s = storage || createMemoryStorage();
  return {
    raw: s,
    get(key) { try { return s.getItem(key); } catch { return null; } },
    set(key, value) { try { s.setItem(key, value); return true; } catch { return false; } },
    remove(key) { try { s.removeItem(key); } catch {} },
    getJSON(key, fallback = null) {
      try {
        const raw = s.getItem(key);
        if (raw == null || raw === '') return fallback;
        const v = JSON.parse(raw);
        return v == null ? fallback : v;
      } catch { return fallback; }
    },
    setJSON(key, value) { try { s.setItem(key, JSON.stringify(value)); return true; } catch { return false; } },
  };
}

// ---------------------------------------------------------------------------
// discovery
// ---------------------------------------------------------------------------

/** Accept only absolute http(s) URLs; strip trailing slashes and a trailing /api. */
export function normalizeBaseUrl(value) {
  try {
    if (typeof value !== 'string') return null;
    const v = value.trim();
    if (!v) return null;
    const u = new URL(v);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    let path = u.pathname.replace(/\/+$/, '');
    if (path.endsWith('/api')) path = path.slice(0, -4);
    return `${u.origin}${path}`;
  } catch { return null; }
}

/**
 * Find the server: `?backend=http://host:port` wins (and is remembered), then
 * localStorage['bm:backend']. `?backend=off` clears the remembered value.
 */
export function discoverBackendUrl({ search, storage } = {}) {
  const store = safeStore(storage);
  try {
    let query = search;
    if (query == null) { try { query = globalThis.location?.search || ''; } catch { query = ''; } }
    const params = new URLSearchParams(query || '');
    if (params.has('backend')) {
      const raw = params.get('backend');
      if (/^(off|none|0|false)$/i.test(raw || '')) { store.remove(STORAGE_KEYS.backend); return null; }
      const url = normalizeBaseUrl(raw);
      if (url) { store.set(STORAGE_KEYS.backend, url); return url; }
    }
  } catch {}
  return normalizeBaseUrl(store.get(STORAGE_KEYS.backend));
}

function makeDeviceId() {
  try { if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID(); } catch {}
  const hex = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
  return `${hex()}${hex()}-${hex()}-4${hex().slice(1)}-${hex()}-${hex()}${hex()}${hex()}`;
}

function makeCallsign(deviceId) {
  let h = 0;
  for (const c of String(deviceId)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `WARDEN-${String(100 + (h % 900))}`;
}

// ---------------------------------------------------------------------------
// run helpers (pure)
// ---------------------------------------------------------------------------

const num = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** Normalise a run record so the store and the server always see the same shape. */
export function normalizeRun(run = {}) {
  const r = run && typeof run === 'object' ? run : {};
  return {
    missionId: String(r.missionId || 'unknown'),
    difficulty: String(r.difficulty || 'regular'),
    time: Math.max(0, num(r.time)),
    kills: Math.max(0, Math.round(num(r.kills))),
    headshots: Math.max(0, Math.round(num(r.headshots))),
    accuracy: Math.min(1, Math.max(0, num(r.accuracy))),
    deaths: Math.max(0, Math.round(num(r.deaths))),
    hash: r.hash != null ? String(r.hash) : null,
    callsign: r.callsign ? String(r.callsign).slice(0, 24) : undefined,
    ts: num(r.ts, Date.now()),
  };
}

/** Leaderboard order: fastest time, then fewer deaths, then accuracy. */
export function compareRuns(a, b) {
  return (num(a.time, Infinity) - num(b.time, Infinity))
    || (num(a.deaths) - num(b.deaths))
    || (num(b.accuracy) - num(a.accuracy));
}

/** Pull an entry list out of whatever shape the server answered with. */
export function extractEntries(body) {
  if (Array.isArray(body)) return body;
  if (!body || typeof body !== 'object') return [];
  for (const k of ['entries', 'runs', 'leaderboard', 'top', 'results', 'items']) {
    if (Array.isArray(body[k])) return body[k];
  }
  return [];
}

// ---------------------------------------------------------------------------
// client
// ---------------------------------------------------------------------------

class HttpError extends Error {
  constructor(status, body) { super(`HTTP ${status}`); this.status = status; this.body = body; }
}

const isTransient = (err) => !(err instanceof HttpError) || err.status >= 500 || err.status === 429 || err.status === 408;

/**
 * @param {object} opts
 * @param {string|null} [opts.baseUrl]   server origin; omit to auto-discover, null for offline
 * @param {Function}    [opts.fetchImpl] fetch-compatible function (default globalThis.fetch)
 * @param {Storage}     [opts.storage]   Storage-alike (default localStorage or memory)
 * @param {object}      [opts.events]    EventBus; receives 'backend:status' {online}
 * @param {number}      [opts.timeoutMs=6000]
 * @param {number}      [opts.retries=2] extra attempts for transient failures
 * @param {number}      [opts.backoffMs=400] first backoff; doubles each attempt
 * @param {Function}    [opts.sleep]     (ms) => Promise, injectable for tests
 * @param {string}      [opts.callsign]
 */
export function createBackendClient(opts = {}) {
  const storage = opts.storage || defaultStorage();
  const store = safeStore(storage);
  const baseUrl = 'baseUrl' in opts ? normalizeBaseUrl(opts.baseUrl) : discoverBackendUrl({ storage });
  const fetchImpl = typeof opts.fetchImpl === 'function' ? opts.fetchImpl
    : (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  const timeoutMs = num(opts.timeoutMs, 6000);
  const retries = Math.max(0, Math.round(num(opts.retries, 2)));
  const backoffMs = Math.max(0, num(opts.backoffMs, 400));
  const maxBackoffMs = Math.max(backoffMs, num(opts.maxBackoffMs, 8000));
  const sleep = typeof opts.sleep === 'function' ? opts.sleep : (ms) => new Promise((r) => setTimeout(r, ms));
  const events = opts.events || null;
  const configured = !!(baseUrl && fetchImpl);

  let online = false;
  let draining = null;
  let profilePromise = null;
  let profileFailNetwork = true;
  let queueSeq = 0;
  const statusListeners = new Set();

  // identity -----------------------------------------------------------------
  let deviceId = store.get(STORAGE_KEYS.device);
  if (!deviceId) { deviceId = makeDeviceId(); store.set(STORAGE_KEYS.device, deviceId); }
  let callsign = opts.callsign || store.get(STORAGE_KEYS.callsign) || makeCallsign(deviceId);
  let profile = store.getJSON(STORAGE_KEYS.profile, null);
  if (profile && profile.baseUrl && profile.baseUrl !== baseUrl) profile = null; // token belongs to another server

  function setOnline(value) {
    const v = !!value;
    if (v === online) return;
    online = v;
    try { events?.emit?.('backend:status', { online: v }); } catch {}
    for (const fn of [...statusListeners]) { try { fn(v); } catch {} }
    if (v) drain();
  }

  // transport ----------------------------------------------------------------
  async function attempt(method, path, body, auth) {
    const Ctl = globalThis.AbortController;
    const ctl = Ctl ? new Ctl() : null;
    let timer = null;
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (auth && profile?.token) headers.Authorization = `Bearer ${profile.token}`;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => { try { ctl?.abort(); } catch {} reject(new Error('timeout')); }, timeoutMs);
    });
    try {
      const req = Promise.resolve().then(() => fetchImpl(`${baseUrl}/api${path}`, {
        method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, signal: ctl?.signal,
      }));
      const res = await Promise.race([req, timeout]);
      let data = null;
      try {
        const text = typeof res?.text === 'function' ? await Promise.race([res.text(), timeout]) : null;
        data = text ? JSON.parse(text) : null;
      } catch { data = null; }
      if (!res || !res.ok) throw new HttpError(res?.status ?? 0, data);
      return data;
    } finally { clearTimeout(timer); }
  }

  /** One request with timeout + exponential backoff. Resolves {ok, data, status, network}. */
  async function request(method, path, body, { auth = false, retry = retries } = {}) {
    if (!configured) return { ok: false, network: true, status: 0, data: null };
    let lastErr = null;
    for (let i = 0; i <= retry; i++) {
      try {
        const data = await attempt(method, path, body, auth);
        setOnline(true);
        return { ok: true, data, status: 200, network: false };
      } catch (err) {
        lastErr = err;
        if (err instanceof HttpError && err.status < 500) setOnline(true); // it answered; it is up
        if (!isTransient(err) || i === retry) break;
        try { await sleep(Math.min(maxBackoffMs, backoffMs * 2 ** i)); } catch {}
      }
    }
    const network = !(lastErr instanceof HttpError) || lastErr.status >= 500 || lastErr.status === 429 || lastErr.status === 408;
    if (!(lastErr instanceof HttpError)) setOnline(false);
    return { ok: false, network, status: lastErr instanceof HttpError ? lastErr.status : 0, data: lastErr?.body ?? null };
  }

  /** Authenticated request; re-registers once if the token was rejected. */
  async function authed(method, path, body, o) {
    if (!(await ensureProfile())) return { ok: false, network: profileFailNetwork, status: 0, data: null };
    let r = await request(method, path, body, { ...o, auth: true });
    if (!r.ok && r.status === 401) {
      profile = null; store.remove(STORAGE_KEYS.profile);
      if (await ensureProfile()) r = await request(method, path, body, { ...o, auth: true });
    }
    return r;
  }

  async function ensureProfile() {
    if (!configured) return null;
    if (profile?.token) return profile;
    if (!profilePromise) {
      profilePromise = (async () => {
        const r = await request('POST', '/profile', { deviceId, callsign });
        profileFailNetwork = !r.ok && r.network;
        const d = r.ok && r.data && typeof r.data === 'object' ? r.data : null;
        if (d && (d.token || d.profileId)) {
          profile = { profileId: d.profileId ?? null, token: d.token ?? null, callsign: d.callsign || callsign, baseUrl };
          store.setJSON(STORAGE_KEYS.profile, profile);
          return profile;
        }
        return null;
      })().catch(() => null).finally(() => { profilePromise = null; });
    }
    return profilePromise;
  }

  // offline queue ------------------------------------------------------------
  const readQueue = () => { const q = store.getJSON(STORAGE_KEYS.queue, []); return Array.isArray(q) ? q : []; };
  const writeQueue = (q) => store.setJSON(STORAGE_KEYS.queue, q.slice(-MAX_QUEUE));

  function enqueue(item) {
    if (!configured) return false;
    try {
      let q = readQueue();
      if (item.kind === 'save') q = q.filter((x) => x.kind !== 'save'); // only the latest save matters
      if (item.kind === 'telemetry') {
        const last = q[q.length - 1];
        if (last?.kind === 'telemetry' && (last.body?.events?.length || 0) + item.body.events.length <= MAX_TELEMETRY_BATCH) {
          last.body.events.push(...item.body.events);
          writeQueue(q);
          return true;
        }
      }
      q.push({ ...item, id: `${Date.now().toString(36)}-${(queueSeq++).toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`, queuedAt: Date.now() });
      if (q.length > MAX_QUEUE) {
        // shed telemetry first, then the oldest entries
        const tIdx = q.findIndex((x) => x.kind === 'telemetry');
        q.splice(tIdx >= 0 ? tIdx : 0, 1);
      }
      writeQueue(q);
      return true;
    } catch { return false; }
  }

  /** Send queued writes in order. Stops at the first network failure. */
  function drain() {
    if (!configured) return Promise.resolve({ sent: 0, remaining: 0 });
    if (draining) return draining;
    draining = (async () => {
      let sent = 0;
      try {
        for (let guard = 0; guard < MAX_QUEUE + 5; guard++) {
          const q = readQueue();
          if (!q.length) break;
          const item = q[0];
          const r = item.auth
            ? await authed(item.method, item.path, item.body, { retry: 0 })
            : await request(item.method, item.path, item.body, { retry: 0 });
          if (!r.ok && r.network) break;              // still offline: keep it for later
          const after = readQueue();                  // drop it (sent, or permanently rejected)
          const idx = after.findIndex((x) => (item.id ? x.id === item.id : x.queuedAt === item.queuedAt && x.path === item.path));
          if (idx >= 0) { after.splice(idx, 1); writeQueue(after); } else break;
          if (r.ok) sent++;
        }
      } catch {}
      return { sent, remaining: readQueue().length };
    })().finally(() => { draining = null; });
    return draining;
  }

  // local fallback store -----------------------------------------------------
  function recordBest(run) {
    try {
      const all = store.getJSON(STORAGE_KEYS.bests, {}) || {};
      const byMission = (all[run.missionId] ||= {});
      const list = Array.isArray(byMission[run.difficulty]) ? byMission[run.difficulty] : [];
      list.push({ ...run, callsign: run.callsign || callsign, local: true });
      list.sort(compareRuns);
      byMission[run.difficulty] = list.slice(0, MAX_BESTS);
      store.setJSON(STORAGE_KEYS.bests, all);
      const rank = byMission[run.difficulty].findIndex((x) => x.ts === run.ts && x.time === run.time) + 1;
      return { personalRank: rank || null, personalBest: rank === 1 };
    } catch { return { personalRank: null, personalBest: false }; }
  }

  function personalBests(missionId, difficulty) {
    try {
      const all = store.getJSON(STORAGE_KEYS.bests, {}) || {};
      if (!missionId) return all;
      const byMission = all[missionId] || {};
      const list = difficulty
        ? (byMission[difficulty] || [])
        : Object.values(byMission).flat().sort(compareRuns);
      return list.map((r, i) => ({ ...r, rank: i + 1, local: true }));
    } catch { return missionId ? [] : {}; }
  }

  // public API ---------------------------------------------------------------
  async function ping() {
    try {
      if (!configured) return false;
      const r = await request('GET', '/health', undefined, { retry: 0 });
      return r.ok;
    } catch { return false; }
  }

  async function start() {
    try {
      if (!configured) return false;
      if (!(await ping())) return false;
      await ensureProfile();
      await drain();
      return online;
    } catch { return false; }
  }

  async function submitRun(input) {
    try {
      const run = normalizeRun({ callsign, ...input });
      const local = recordBest(run);
      if (!configured) return { rank: null, queued: false, offline: true, ...local };
      const body = { ...run };
      const r = await authed('POST', '/runs', body);
      if (r.ok) {
        const rank = num(r.data?.rank, null);
        return { rank, queued: false, offline: false, ...local };
      }
      if (r.network) { enqueue({ kind: 'run', method: 'POST', path: '/runs', body, auth: true }); return { rank: null, queued: true, offline: true, ...local }; }
      return { rank: null, queued: false, offline: false, rejected: r.status, ...local };
    } catch { return null; }
  }

  /** {source:'online'|'local', entries, error?} — the UI uses this to label the table. */
  async function leaderboard(missionId, difficulty) {
    try {
      if (!missionId) return { source: 'local', entries: [] };
      const local = () => ({ source: 'local', entries: personalBests(missionId, difficulty) });
      if (!configured) return local();
      const qs = difficulty ? `?difficulty=${encodeURIComponent(difficulty)}` : '';
      const r = await request('GET', `/leaderboards/${encodeURIComponent(missionId)}${qs}`, undefined, { retry: 1 });
      if (!r.ok) return { ...local(), error: r.network ? 'offline' : `status ${r.status}` };
      const entries = extractEntries(r.data)
        .filter((e) => e && typeof e === 'object')
        .map((e, i) => ({ ...e, rank: num(e.rank, i + 1), mine: isMine(e) }));
      return { source: 'online', entries };
    } catch { return { source: 'local', entries: [] }; }
  }

  async function getLeaderboard(missionId, difficulty) {
    try { return (await leaderboard(missionId, difficulty)).entries || []; } catch { return []; }
  }

  function isMine(e) {
    try {
      if (profile?.profileId != null && e.profileId != null) return String(e.profileId) === String(profile.profileId);
      return !!e.callsign && e.callsign === callsign;
    } catch { return false; }
  }

  async function saveCloud(data) {
    try {
      if (data == null || typeof data !== 'object') return null;
      const payload = JSON.parse(JSON.stringify(data));
      const savedAt = Date.now();
      store.setJSON(STORAGE_KEYS.cloud, { data: payload, savedAt });
      if (!configured) return { ok: true, local: true, queued: false, savedAt };
      const r = await authed('PUT', '/save', payload);
      if (r.ok) return { ok: true, local: false, queued: false, savedAt };
      if (r.network) { enqueue({ kind: 'save', method: 'PUT', path: '/save', body: payload, auth: true }); return { ok: true, local: true, queued: true, savedAt }; }
      return { ok: false, local: true, queued: false, savedAt, rejected: r.status };
    } catch { return null; }
  }

  async function loadCloud() {
    try {
      const mirror = store.getJSON(STORAGE_KEYS.cloud, null);
      const localData = mirror && typeof mirror === 'object' ? mirror.data ?? null : null;
      if (!configured) return localData;
      const r = await authed('GET', '/save', undefined, { retry: 1 });
      if (!r.ok) return localData;
      const d = r.data;
      if (!d || typeof d !== 'object') return localData;
      const remote = d.data && typeof d.data === 'object' ? d.data : (d.save && typeof d.save === 'object' ? d.save : d);
      return Object.keys(remote).length ? remote : localData;
    } catch { return null; }
  }

  async function telemetry(list) {
    try {
      const evs = (Array.isArray(list) ? list : list ? [list] : []).filter((e) => e && typeof e === 'object').slice(0, MAX_TELEMETRY_BATCH);
      if (!evs.length || !configured) return null;
      const body = { events: JSON.parse(JSON.stringify(evs)) };
      const r = await request('POST', '/telemetry', body, { retry: 1 });
      if (r.ok) return { ok: true, queued: false };
      if (r.network) { enqueue({ kind: 'telemetry', method: 'POST', path: '/telemetry', body, auth: false }); return { ok: false, queued: true }; }
      return { ok: false, queued: false };
    } catch { return null; }
  }

  async function getStats(missionId) {
    try {
      if (!configured || !missionId) return null;
      const r = await request('GET', `/stats/${encodeURIComponent(missionId)}`, undefined, { retry: 1 });
      return r.ok ? r.data : null;
    } catch { return null; }
  }

  function setCallsign(value) {
    try {
      const v = String(value || '').trim().replace(/[^\w\- .]/g, '').slice(0, 24);
      if (!v) return callsign;
      callsign = v;
      store.set(STORAGE_KEYS.callsign, v);
      return v;
    } catch { return callsign; }
  }

  return {
    get online() { return online; },
    get configured() { return configured; },
    get baseUrl() { return baseUrl; },
    get deviceId() { return deviceId; },
    get callsign() { return callsign; },
    get profile() { return profile ? { profileId: profile.profileId, callsign: profile.callsign || callsign } : null; },
    queueLength: () => { try { return readQueue().length; } catch { return 0; } },
    onStatus(fn) { statusListeners.add(fn); return () => statusListeners.delete(fn); },
    start, ping, flush: drain, ensureProfile: async () => { try { return !!(await ensureProfile()); } catch { return false; } },
    submitRun, leaderboard, getLeaderboard, personalBests, saveCloud, loadCloud, telemetry, getStats, setCallsign,
    /** Mark offline (e.g. window 'offline' event). */
    markOffline() { setOnline(false); },
  };
}
