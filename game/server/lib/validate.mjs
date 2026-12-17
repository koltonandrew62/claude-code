// Input validation helpers. Every failure throws HttpError(400, <code>, <message>).
import { HttpError } from './http.mjs';

export const DIFFICULTIES = ['recruit', 'regular', 'hardened', 'veteran'];
export const MISSION_RE = /^m\d\d_[a-z_]+$/;
export const DEVICE_RE = /^[A-Za-z0-9._:-]{8,128}$/;
export const HASH_RE = /^[A-Za-z0-9._:-]{1,128}$/;
export const EVENT_TYPE_RE = /^[A-Za-z0-9_.:/-]{1,64}$/;

export const LIMITS = {
  minTime: 60,          // seconds
  maxTime: 4 * 3600,    // seconds
  maxKills: 400,
  maxDeaths: 999,
  callsignMin: 2,
  callsignMax: 20,
};

export const bad = (code, message) => new HttpError(400, code, message);

export function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function requireObject(body) {
  if (!isPlainObject(body)) throw bad('invalid_body', 'Body must be a JSON object');
  return body;
}

export function missionId(v) {
  if (typeof v !== 'string' || v.length > 48 || !MISSION_RE.test(v)) {
    throw bad('invalid_mission', 'missionId must match m<NN>_<name> (e.g. m01_silent_tide)');
  }
  return v;
}

export function difficulty(v) {
  if (!DIFFICULTIES.includes(v)) throw bad('invalid_difficulty', `difficulty must be one of ${DIFFICULTIES.join(', ')}`);
  return v;
}

export function number(v, name, min, max) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
    throw bad(`invalid_${name}`, `${name} must be a number in [${min}, ${max}]`);
  }
  return v;
}

export function integer(v, name, min, max) {
  if (!Number.isInteger(v) || v < min || v > max) {
    throw bad(`invalid_${name}`, `${name} must be an integer in [${min}, ${max}]`);
  }
  return v;
}

/** Normalises a callsign to 2-20 chars of letters, digits, space, _ - . ' — or null if unusable. */
export function sanitizeCallsign(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N} _.'-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, LIMITS.callsignMax)
    .trim();
  return s.length >= LIMITS.callsignMin ? s : null;
}

/** Validates a POST /runs body; returns the normalised run fields. */
export function run(body) {
  requireObject(body);
  const out = {
    missionId: missionId(body.missionId),
    difficulty: difficulty(body.difficulty),
    time: Math.round(number(body.time, 'time', LIMITS.minTime, LIMITS.maxTime) * 1000) / 1000,
    kills: integer(body.kills, 'kills', 0, LIMITS.maxKills),
    headshots: integer(body.headshots, 'headshots', 0, LIMITS.maxKills),
    accuracy: Math.round(number(body.accuracy, 'accuracy', 0, 1) * 10000) / 10000,
    deaths: integer(body.deaths ?? 0, 'deaths', 0, LIMITS.maxDeaths),
    hash: null,
  };
  if (out.headshots > out.kills) throw bad('invalid_headshots', 'headshots cannot exceed kills');
  if (body.hash !== undefined && body.hash !== null) {
    if (typeof body.hash !== 'string' || !HASH_RE.test(body.hash)) throw bad('invalid_hash', 'hash must be 1-128 chars of [A-Za-z0-9._:-]');
    out.hash = body.hash;
  }
  return out;
}
