// Route handlers for /api: profiles + auth, cloud saves, runs + leaderboards,
// telemetry ingest and per-mission stats.
import crypto from 'node:crypto';
import { HttpError, RateLimiter } from './http.mjs';
import * as v from './validate.mjs';

const sha256 = (s) => crypto.createHash('sha256').update(s).digest();
const deviceKeyOf = (deviceId) => sha256(`bm-device:${deviceId}`).toString('hex');
const sealKeyOf = (deviceId) => sha256(`bm-seal:${deviceId}`);
const tokenHashOf = (token) => sha256(`bm-token:${token}`).toString('hex');

// Tokens are stored only as a hash plus a copy sealed (AES-256-GCM) with a key derived
// from the deviceId, so the data files hold no usable credential, yet POST /profile can
// return the same token again for the same device (idempotent).
function seal(deviceId, token) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', sealKeyOf(deviceId), iv);
  const data = Buffer.concat([c.update(token, 'utf8'), c.final()]);
  return { iv: iv.toString('base64url'), tag: c.getAuthTag().toString('base64url'), data: data.toString('base64url') };
}
function unseal(deviceId, s) {
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', sealKeyOf(deviceId), Buffer.from(s.iv, 'base64url'));
    d.setAuthTag(Buffer.from(s.tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(s.data, 'base64url')), d.final()]).toString('utf8');
  } catch { return null; }
}

/** Leaderboard order: time asc, then accuracy desc, then earliest date. */
export const compareRuns = (a, b) => a.time - b.time || b.accuracy - a.accuracy || a.date - b.date;

const DEATH_TYPES = new Set(['death', 'player:died', 'player:death']);
const START_TYPES = new Set(['mission:start']);
const COMPLETE_TYPES = new Set(['mission:complete']);
const MAX_BATCH = 500;
const MAX_EVENT_BYTES = 2048;
const MAX_DEATH_POINTS = 1000;

function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round(((s[m - 1] + s[m]) / 2) * 1000) / 1000;
}

/** Pulls {x, z} out of the common shapes a telemetry event may carry. */
function eventPosition(ev) {
  const cands = [ev, ev.pos, ev.position, ev.data, ev.data?.pos, ev.data?.position, ev.payload, ev.payload?.pos, ev.payload?.position];
  for (const c of cands) {
    if (Array.isArray(c) && c.length >= 2) {
      const x = c[0], z = c.length >= 3 ? c[2] : c[1];
      if (Number.isFinite(x) && Number.isFinite(z)) return { x, z };
    } else if (c && typeof c === 'object' && Number.isFinite(c.x) && Number.isFinite(c.z)) {
      return { x: c.x, z: c.z };
    }
  }
  return null;
}

function eventMission(ev, fallback) {
  const m = ev.missionId ?? ev.data?.missionId ?? ev.payload?.missionId ?? ev.mission ?? fallback;
  return typeof m === 'string' && m.length <= 48 && v.MISSION_RE.test(m) ? m : null;
}

/**
 * Registers all /api routes on `router`.
 * @param {import('./http.mjs').Router} router
 * @param {{store: import('./store.mjs').JsonStore, version: string, startedAt: number,
 *   now?: () => number, telemetryRate?: {capacity, refillPerSec}, profileRate?: {capacity, refillPerSec},
 *   deathBucket?: number, rawTelemetry?: boolean}} opts
 */
export function registerApi(router, opts) {
  const { store, version, startedAt } = opts;
  const now = opts.now ?? (() => Date.now());

  // ---- collections + in-memory indexes ------------------------------------------------
  const profiles = store.collection('profiles', () => ({ byId: {} }));
  const saves = store.collection('saves', () => ({ byProfile: {} }));
  const runs = store.collection('runs', () => ({ byMission: {} }));
  const telemetry = store.collection('telemetry', () => ({ bucketSize: opts.deathBucket ?? 5, byMission: {} }));
  const byDevice = new Map();
  const byToken = new Map();
  for (const p of Object.values(profiles.byId)) { byDevice.set(p.deviceKey, p.profileId); byToken.set(p.tokenHash, p.profileId); }
  const runKeys = new Set();
  for (const list of Object.values(runs.byMission)) for (const r of list) if (r.hash) runKeys.add(dedupeKey(r));
  const boardCache = new Map();

  const telemetryLimiter = new RateLimiter({ capacity: 2000, refillPerSec: 20, ...opts.telemetryRate, now });
  const profileLimiter = new RateLimiter({ capacity: 20, refillPerSec: 1 / 60, ...opts.profileRate, now });
  const sweep = setInterval(() => { telemetryLimiter.sweep(); profileLimiter.sweep(); }, 60_000);
  sweep.unref();

  function dedupeKey(r) { return `${r.profileId}|${r.missionId}|${r.difficulty}|${r.hash}|${r.time}`; }

  function authenticate(c, { required = true } = {}) {
    const h = c.req.headers.authorization;
    if (!h) {
      if (required) throw new HttpError(401, 'auth_required', 'Authorization: Bearer <token> required');
      return null;
    }
    const m = /^Bearer\s+([A-Za-z0-9_-]{16,128})\s*$/i.exec(h);
    const id = m && byToken.get(tokenHashOf(m[1]));
    const profile = id && profiles.byId[id];
    if (!profile) throw new HttpError(401, 'invalid_token', 'Unknown or malformed token');
    return profile;
  }

  // ---- leaderboards -------------------------------------------------------------------
  /** Best run per profile for a mission (+ difficulty, or across all when null), sorted. */
  function board(missionId, difficulty) {
    const key = `${missionId}|${difficulty ?? '*'}`;
    let b = boardCache.get(key);
    if (b) return b;
    const best = new Map();
    for (const r of runs.byMission[missionId] ?? []) {
      if (difficulty && r.difficulty !== difficulty) continue;
      const cur = best.get(r.profileId);
      if (!cur || compareRuns(r, cur) < 0) best.set(r.profileId, r);
    }
    b = [...best.values()].sort(compareRuns);
    boardCache.set(key, b);
    return b;
  }
  function invalidateBoards(missionId) {
    for (const k of boardCache.keys()) if (k.startsWith(`${missionId}|`)) boardCache.delete(k);
  }
  function entry(r, rank) {
    return {
      rank, callsign: profiles.byId[r.profileId]?.callsign ?? 'UNKNOWN', time: r.time, accuracy: r.accuracy,
      kills: r.kills, headshots: r.headshots, deaths: r.deaths, difficulty: r.difficulty, date: r.date,
    };
  }
  /** 1-based position `run` takes among other players' bests on its board. */
  function rankOf(run) {
    let rank = 1;
    for (const e of board(run.missionId, run.difficulty)) {
      if (e.profileId !== run.profileId && compareRuns(e, run) < 0) rank++;
    }
    return rank;
  }

  // ---- routes ---------------------------------------------------------------------------
  router.add('GET', '/api/health', () => ({
    ok: true, version, api: 1, uptime: Math.round((now() - startedAt) / 1000), time: now(),
  }));

  router.add('POST', '/api/profile', async (c) => {
    const body = v.requireObject(await c.json());
    if (typeof body.deviceId !== 'string' || !v.DEVICE_RE.test(body.deviceId)) {
      throw v.bad('invalid_device', 'deviceId must be 8-128 chars of [A-Za-z0-9._:-]');
    }
    const callsign = v.sanitizeCallsign(body.callsign);
    if (body.callsign !== undefined && !callsign) {
      throw v.bad('invalid_callsign', 'callsign must contain 2-20 letters, digits, spaces or _ - . \'');
    }
    const deviceKey = deviceKeyOf(body.deviceId);
    const existingId = byDevice.get(deviceKey);
    if (existingId) {
      const p = profiles.byId[existingId];
      const token = unseal(body.deviceId, p.sealed);
      if (!token) throw new HttpError(500, 'internal_error', 'Stored credential unreadable');
      if (callsign && callsign !== p.callsign) { p.callsign = callsign; p.updatedAt = now(); store.touch('profiles'); }
      return { profileId: p.profileId, token, callsign: p.callsign, created: false };
    }
    if (!callsign) throw v.bad('invalid_callsign', 'callsign is required for a new profile');
    const limit = profileLimiter.take(`ip:${c.ip}`);
    if (!limit.ok) throw new HttpError(429, 'rate_limited', 'Too many new profiles from this address', { retryAfter: limit.retryAfter });
    const profileId = `p_${crypto.randomBytes(9).toString('base64url')}`;
    const token = crypto.randomBytes(32).toString('base64url');
    const t = now();
    profiles.byId[profileId] = {
      profileId, callsign, deviceKey, tokenHash: tokenHashOf(token), sealed: seal(body.deviceId, token), createdAt: t, updatedAt: t,
    };
    byDevice.set(deviceKey, profileId);
    byToken.set(tokenHashOf(token), profileId);
    store.touch('profiles');
    return [201, { profileId, token, callsign, created: true }];
  });

  router.add('GET', '/api/profile', (c) => {
    const p = authenticate(c);
    return { profileId: p.profileId, callsign: p.callsign, createdAt: p.createdAt };
  });

  const SAVE_FIELDS = ['progress', 'settings', 'achievements'];
  const emptySave = () => ({ progress: null, settings: null, achievements: null, version: 0, updatedAt: null });

  router.add('GET', '/api/save', (c) => {
    const p = authenticate(c);
    return saves.byProfile[p.profileId] ?? emptySave();
  });

  router.add('PUT', '/api/save', async (c) => {
    const p = authenticate(c);
    const body = v.requireObject(await c.json());
    for (const f of SAVE_FIELDS) {
      if (body[f] !== undefined && body[f] !== null && typeof body[f] !== 'object') {
        throw v.bad('invalid_save', `${f} must be an object, array or null`);
      }
    }
    if (!SAVE_FIELDS.some((f) => body[f] !== undefined)) throw v.bad('invalid_save', `Body needs at least one of ${SAVE_FIELDS.join(', ')}`);
    const current = saves.byProfile[p.profileId] ?? emptySave();
    if (body.version !== undefined && body.version !== null) {
      if (!Number.isInteger(body.version) || body.version < 0) throw v.bad('invalid_version', 'version must be a non-negative integer');
      if (body.version !== current.version) {
        throw new HttpError(409, 'version_conflict', `Save is at version ${current.version}, not ${body.version}`, { current });
      }
    }
    let updatedAt = now();
    if (body.updatedAt !== undefined && body.updatedAt !== null) {
      const ts = typeof body.updatedAt === 'string' ? Date.parse(body.updatedAt) : body.updatedAt;
      if (!Number.isFinite(ts) || ts < 0) throw v.bad('invalid_updated_at', 'updatedAt must be epoch milliseconds or an ISO date');
      if (current.updatedAt && ts < current.updatedAt) {
        throw new HttpError(409, 'stale_save', 'A newer save already exists (last write wins)', { current });
      }
      updatedAt = Math.min(Math.round(ts), now()); // never in the future
    }
    const next = { ...current, version: current.version + 1, updatedAt };
    for (const f of SAVE_FIELDS) if (body[f] !== undefined) next[f] = body[f];
    saves.byProfile[p.profileId] = next;
    store.touch('saves');
    return { ok: true, version: next.version, updatedAt: next.updatedAt };
  });

  router.add('POST', '/api/runs', async (c) => {
    const p = authenticate(c);
    const fields = v.run(await c.json());
    const run = { id: `r_${crypto.randomBytes(6).toString('base64url')}`, profileId: p.profileId, ...fields, date: now() };
    const list = (runs.byMission[run.missionId] ??= []);
    const dup = run.hash && runKeys.has(dedupeKey(run))
      ? list.find((r) => r.profileId === run.profileId && dedupeKey(r) === dedupeKey(run)) : null;
    const prevBest = board(run.missionId, run.difficulty).find((r) => r.profileId === p.profileId);
    let personalBest = false;
    if (!dup) {
      personalBest = !prevBest || compareRuns(run, prevBest) < 0;
      list.push(run);
      if (run.hash) runKeys.add(dedupeKey(run));
      invalidateBoards(run.missionId);
      store.touch('runs');
    }
    const subject = dup ?? run;
    const b = board(run.missionId, run.difficulty);
    const best = b.find((r) => r.profileId === p.profileId);
    const res = {
      ok: true, runId: subject.id, rank: rankOf(subject), personalBest,
      best: { time: best.time, accuracy: best.accuracy, date: best.date, rank: b.indexOf(best) + 1 },
      total: b.length,
    };
    if (dup) res.duplicate = true;
    return [dup ? 200 : 201, res];
  });

  router.add('GET', '/api/leaderboards/:missionId', (c) => {
    const missionId = v.missionId(c.params.missionId);
    const d = c.query.get('difficulty');
    const difficulty = d ? v.difficulty(d) : null;
    const rawLimit = Number.parseInt(c.query.get('limit') ?? '100', 10);
    const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, rawLimit)) : 100;
    const me = authenticate(c, { required: false });
    const b = board(missionId, difficulty);
    const res = { missionId, difficulty, total: b.length, entries: b.slice(0, limit).map((r, i) => entry(r, i + 1)) };
    if (me) {
      const i = b.findIndex((r) => r.profileId === me.profileId);
      res.me = i >= 0 ? entry(b[i], i + 1) : null;
    }
    return res;
  });

  router.add('POST', '/api/telemetry', async (c) => {
    const profile = authenticate(c, { required: false });
    const body = await c.json();
    const events = Array.isArray(body) ? body : body?.events;
    if (!Array.isArray(events)) throw v.bad('invalid_events', 'Body must be {events: [...]}');
    if (events.length > MAX_BATCH) throw new HttpError(413, 'batch_too_large', `At most ${MAX_BATCH} events per batch`);
    const limit = telemetryLimiter.take(profile ? `p:${profile.profileId}` : `ip:${c.ip}`, Math.max(1, events.length));
    if (!limit.ok) throw new HttpError(429, 'rate_limited', 'Telemetry rate limit exceeded', { retryAfter: limit.retryAfter });
    const batchMission = Array.isArray(body) ? undefined : body.missionId;
    const t = now();
    const accepted = [];
    let rejected = 0;
    for (const ev of events) {
      const type = v.isPlainObject(ev) ? (ev.type ?? ev.name ?? ev.event) : null;
      if (typeof type !== 'string' || !v.EVENT_TYPE_RE.test(type) || Buffer.byteLength(JSON.stringify(ev)) > MAX_EVENT_BYTES) {
        rejected++; continue;
      }
      accepted.push(ev);
      const mission = eventMission(ev, batchMission);
      if (!mission) continue;
      const agg = (telemetry.byMission[mission] ??= { starts: 0, completions: 0, deaths: 0, deathBuckets: {} });
      if (START_TYPES.has(type)) agg.starts++;
      else if (COMPLETE_TYPES.has(type)) agg.completions++;
      else if (DEATH_TYPES.has(type)) {
        agg.deaths++;
        const pos = eventPosition(ev);
        if (pos) {
          const k = `${Math.floor(pos.x / telemetry.bucketSize)},${Math.floor(pos.z / telemetry.bucketSize)}`;
          agg.deathBuckets[k] = (agg.deathBuckets[k] ?? 0) + 1;
        }
      }
    }
    if (accepted.length) {
      store.touch('telemetry');
      if (opts.rawTelemetry !== false) {
        const who = profile?.profileId ?? null;
        const lines = accepted.map((ev) => JSON.stringify({ ...ev, missionId: ev.missionId ?? batchMission, at: t, profileId: who })).join('\n') + '\n';
        store.append(`telemetry/${new Date(t).toISOString().slice(0, 10)}.ndjson`, lines);
      }
    }
    return { ok: true, accepted: accepted.length, rejected };
  });

  router.add('GET', '/api/stats/:missionId', (c) => {
    const missionId = v.missionId(c.params.missionId);
    const d = c.query.get('difficulty');
    const difficulty = d ? v.difficulty(d) : null;
    const list = (runs.byMission[missionId] ?? []).filter((r) => !difficulty || r.difficulty === difficulty);
    const agg = telemetry.byMission[missionId] ?? { starts: 0, completions: 0, deaths: 0, deathBuckets: {} };
    const size = telemetry.bucketSize;
    const deathPoints = Object.entries(agg.deathBuckets)
      .map(([k, count]) => {
        const [bx, bz] = k.split(',').map(Number);
        return { x: (bx + 0.5) * size, z: (bz + 0.5) * size, count };
      })
      .sort((a, b) => b.count - a.count || a.x - b.x || a.z - b.z)
      .slice(0, MAX_DEATH_POINTS);
    return {
      missionId, difficulty,
      runs: list.length,
      players: new Set(list.map((r) => r.profileId)).size,
      starts: agg.starts,
      completions: agg.completions,
      completionRate: agg.starts ? Math.min(1, Math.round((agg.completions / agg.starts) * 10000) / 10000) : null,
      medianTime: median(list.map((r) => r.time)),
      bestTime: list.length ? list.reduce((m, r) => Math.min(m, r.time), Infinity) : null,
      deaths: agg.deaths,
      bucketSize: size,
      deathPoints,
    };
  });

  return { dispose() { clearInterval(sweep); } };
}
