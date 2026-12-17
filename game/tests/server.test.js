// Backend (server/) integration tests: real HTTP on an ephemeral port, temp data dir.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server/index.mjs';
import { JsonStore } from '../server/lib/store.mjs';
import { RateLimiter } from '../server/lib/http.mjs';

const MISSION = 'm01_silent_tide';
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-server-test-'));
const dataDir = path.join(tmpRoot, 'data');
let app, base;

async function boot(opts = {}) {
  const a = createServer({ dataDir, log: false, debounceMs: 10, cors: ['https://play.example.com'], profileRate: { capacity: 1000, refillPerSec: 100 }, ...opts });
  const port = await a.listen(0, '127.0.0.1');
  return { a, base: `http://127.0.0.1:${port}/api` };
}

async function call(method, url, { body, token, headers = {}, raw } = {}) {
  const h = { ...headers };
  if (body !== undefined || raw !== undefined) h['Content-Type'] = 'application/json';
  if (token) h.Authorization = `Bearer ${token}`;
  const res = await fetch(url.startsWith('http') ? url : base + url, {
    method, headers: h, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null };
}

async function makeProfile(deviceId, callsign) {
  const r = await call('POST', '/profile', { body: { deviceId, callsign } });
  assert.ok(r.status === 201 || r.status === 200, JSON.stringify(r.json));
  return r.json;
}

const run = (over = {}) => ({
  missionId: MISSION, difficulty: 'regular', time: 600, kills: 30, headshots: 10, accuracy: 0.5, deaths: 1, hash: 'h0', ...over,
});

before(async () => { ({ a: app, base } = await boot()); });
after(async () => {
  await app?.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('health reports ok, version and uptime', async () => {
  const r = await call('GET', '/health');
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(typeof r.json.version, 'string');
  assert.equal(typeof r.json.uptime, 'number');
  assert.equal(r.headers.get('content-type'), 'application/json; charset=utf-8');
});

test('unknown routes, wrong methods, bad JSON and oversized bodies give JSON errors', async () => {
  let r = await call('GET', '/nope');
  assert.equal(r.status, 404); assert.equal(r.json.code, 'not_found'); assert.ok(r.json.error);
  r = await call('GET', base.replace('/api', '/index.html'));
  assert.equal(r.status, 404);
  r = await call('DELETE', '/health');
  assert.equal(r.status, 405); assert.equal(r.json.code, 'method_not_allowed'); assert.equal(r.headers.get('allow'), 'GET');
  r = await call('POST', '/profile', { raw: '{"deviceId": ' });
  assert.equal(r.status, 400); assert.equal(r.json.code, 'invalid_json');
  r = await call('POST', '/profile', { raw: JSON.stringify({ deviceId: 'x'.repeat(300 * 1024) }) });
  assert.equal(r.status, 413); assert.equal(r.json.code, 'payload_too_large');
  r = await call('POST', '/profile', { body: [1, 2] });
  assert.equal(r.status, 400); assert.equal(r.json.code, 'invalid_body');
});

test('CORS: localhost and configured origins allowed, others rejected; preflight works', async () => {
  let r = await call('GET', '/health', { headers: { Origin: 'http://127.0.0.1:5173' } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('access-control-allow-origin'), 'http://127.0.0.1:5173');
  r = await call('GET', '/health', { headers: { Origin: 'http://localhost:3000' } });
  assert.equal(r.headers.get('access-control-allow-origin'), 'http://localhost:3000');
  r = await call('GET', '/health', { headers: { Origin: 'https://play.example.com' } });
  assert.equal(r.headers.get('access-control-allow-origin'), 'https://play.example.com');
  r = await call('GET', '/health', { headers: { Origin: 'https://evil.example' } });
  assert.equal(r.status, 403); assert.equal(r.json.code, 'cors_forbidden');
  assert.equal(r.headers.get('access-control-allow-origin'), null);
  r = await call('OPTIONS', '/save', { headers: { Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'authorization,content-type' } });
  assert.equal(r.status, 204);
  assert.match(r.headers.get('access-control-allow-methods'), /PUT/);
  assert.match(r.headers.get('access-control-allow-headers'), /Authorization/);
  r = await call('GET', '/health', { headers: { Origin: 'http://localhost.evil.example' } });
  assert.equal(r.status, 403);
});

test('profile: create, idempotent per deviceId, callsign sanitised and validated', async () => {
  const r1 = await call('POST', '/profile', { body: { deviceId: 'device-alpha-0001', callsign: '  Rook <b>Adair</b>!!  ' } });
  assert.equal(r1.status, 201);
  assert.match(r1.json.profileId, /^p_/);
  assert.ok(r1.json.token.length >= 32);
  assert.equal(r1.json.callsign, 'Rook bAdairb');
  const r2 = await call('POST', '/profile', { body: { deviceId: 'device-alpha-0001' } });
  assert.equal(r2.status, 200);
  assert.equal(r2.json.profileId, r1.json.profileId);
  assert.equal(r2.json.token, r1.json.token);
  assert.equal(r2.json.created, false);
  const r3 = await call('POST', '/profile', { body: { deviceId: 'device-alpha-0001', callsign: 'WARDEN-2' } });
  assert.equal(r3.json.token, r1.json.token);
  assert.equal(r3.json.callsign, 'WARDEN-2');
  const long = await call('POST', '/profile', { body: { deviceId: 'device-long-0001', callsign: 'A'.repeat(40) } });
  assert.equal(long.json.callsign.length, 20);

  for (const [body, code] of [
    [{ callsign: 'Nobody' }, 'invalid_device'],
    [{ deviceId: 'short', callsign: 'Nobody' }, 'invalid_device'],
    [{ deviceId: 'bad device id!', callsign: 'Nobody' }, 'invalid_device'],
    [{ deviceId: 'device-new-0001' }, 'invalid_callsign'],
    [{ deviceId: 'device-new-0001', callsign: 'x' }, 'invalid_callsign'],
    [{ deviceId: 'device-new-0001', callsign: '<<>>' }, 'invalid_callsign'],
    [{ deviceId: 'device-new-0001', callsign: 42 }, 'invalid_callsign'],
  ]) {
    const r = await call('POST', '/profile', { body });
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.json.code, code);
  }
});

test('auth: missing, malformed and unknown tokens are rejected', async () => {
  let r = await call('GET', '/save');
  assert.equal(r.status, 401); assert.equal(r.json.code, 'auth_required');
  assert.equal(r.headers.get('www-authenticate'), 'Bearer');
  r = await call('GET', '/save', { headers: { Authorization: 'Basic abc' } });
  assert.equal(r.status, 401); assert.equal(r.json.code, 'invalid_token');
  r = await call('GET', '/save', { token: 'A'.repeat(43) });
  assert.equal(r.status, 401); assert.equal(r.json.code, 'invalid_token');
  r = await call('POST', '/runs', { body: run() });
  assert.equal(r.status, 401);
  const p = await makeProfile('device-auth-0001', 'Auth Test');
  r = await call('GET', '/profile', { token: p.token });
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json).sort(), ['callsign', 'createdAt', 'profileId']);
  assert.equal(r.json.profileId, p.profileId);
});

test('cloud save: empty default, write, read, partial update, version + stale checks', async () => {
  const { token } = await makeProfile('device-save-0001', 'Saver');
  let r = await call('GET', '/save', { token });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { progress: null, settings: null, achievements: null, version: 0, updatedAt: null });

  r = await call('PUT', '/save', { token, body: { progress: { unlocked: ['m01_silent_tide'] }, settings: { fov: 90 }, achievements: ['first_blood'], version: 0 } });
  assert.equal(r.status, 200); assert.equal(r.json.version, 1); assert.equal(typeof r.json.updatedAt, 'number');
  const firstUpdatedAt = r.json.updatedAt;

  r = await call('PUT', '/save', { token, body: { settings: { fov: 100 } } }); // no version: last write wins
  assert.equal(r.json.version, 2);
  r = await call('GET', '/save', { token });
  assert.deepEqual(r.json.progress, { unlocked: ['m01_silent_tide'] }, 'omitted fields keep their value');
  assert.deepEqual(r.json.settings, { fov: 100 });
  assert.deepEqual(r.json.achievements, ['first_blood']);
  assert.equal(r.json.version, 2);

  r = await call('PUT', '/save', { token, body: { progress: {}, version: 1 } });
  assert.equal(r.status, 409); assert.equal(r.json.code, 'version_conflict'); assert.equal(r.json.current.version, 2);
  r = await call('PUT', '/save', { token, body: { progress: {}, updatedAt: firstUpdatedAt - 60_000 } });
  assert.equal(r.status, 409); assert.equal(r.json.code, 'stale_save');
  r = await call('PUT', '/save', { token, body: { progress: { x: 1 }, updatedAt: Date.now() + 86_400_000 } });
  assert.equal(r.status, 200); assert.ok(r.json.updatedAt <= Date.now(), 'future timestamps are clamped');

  for (const [body, code] of [
    [{ progress: 'nope' }, 'invalid_save'],
    [{}, 'invalid_save'],
    [{ progress: {}, version: -1 }, 'invalid_version'],
    [{ progress: {}, updatedAt: 'not a date' }, 'invalid_updated_at'],
  ]) {
    r = await call('PUT', '/save', { token, body });
    assert.equal(r.status, 400, JSON.stringify(body)); assert.equal(r.json.code, code);
  }
  // Saves are per profile.
  const other = await makeProfile('device-save-0002', 'Other');
  r = await call('GET', '/save', { token: other.token });
  assert.equal(r.json.version, 0);
});

test('runs: validation failures', async () => {
  const { token } = await makeProfile('device-runs-0001', 'Validator');
  for (const [over, code] of [
    [{ missionId: 'mission1' }, 'invalid_mission'],
    [{ missionId: 'm1_silent' }, 'invalid_mission'],
    [{ missionId: 'm01_Silent' }, 'invalid_mission'],
    [{ missionId: '../m01_x' }, 'invalid_mission'],
    [{ difficulty: 'easy' }, 'invalid_difficulty'],
    [{ time: 59.9 }, 'invalid_time'],
    [{ time: 4 * 3600 + 1 }, 'invalid_time'],
    [{ time: '600' }, 'invalid_time'],
    [{ accuracy: 1.01 }, 'invalid_accuracy'],
    [{ accuracy: -0.1 }, 'invalid_accuracy'],
    [{ kills: 401 }, 'invalid_kills'],
    [{ kills: 2.5 }, 'invalid_kills'],
    [{ kills: 5, headshots: 6 }, 'invalid_headshots'],
    [{ deaths: -1 }, 'invalid_deaths'],
    [{ hash: 'has spaces' }, 'invalid_hash'],
  ]) {
    const r = await call('POST', '/runs', { token, body: run(over) });
    assert.equal(r.status, 400, JSON.stringify(over)); assert.equal(r.json.code, code, JSON.stringify(over));
  }
  const ok = await call('POST', '/runs', { token, body: run({ missionId: 'm02_ash_market', time: 60, kills: 400, headshots: 400, accuracy: 1 }) });
  assert.equal(ok.status, 201);
});

test('runs + leaderboards: ranks, personal bests, ordering, dedupe, filters', async () => {
  const M = 'm03_glass_desert';
  const a = await makeProfile('device-lb-a-0001', 'Alpha');
  const b = await makeProfile('device-lb-b-0001', 'Bravo');
  const c = await makeProfile('device-lb-c-0001', 'Charlie');

  let r = await call('POST', '/runs', { token: a.token, body: run({ missionId: M, time: 500, accuracy: 0.4, hash: 'a1' }) });
  assert.equal(r.status, 201);
  assert.equal(r.json.rank, 1); assert.equal(r.json.personalBest, true); assert.equal(r.json.total, 1);

  r = await call('POST', '/runs', { token: b.token, body: run({ missionId: M, time: 450, accuracy: 0.3, hash: 'b1' }) });
  assert.equal(r.json.rank, 1); assert.equal(r.json.personalBest, true);

  // Slower run by A: not a PB; ranks behind B; A's best stays at rank 2.
  r = await call('POST', '/runs', { token: a.token, body: run({ missionId: M, time: 700, hash: 'a2' }) });
  assert.equal(r.json.personalBest, false);
  assert.equal(r.json.rank, 2);
  assert.deepEqual({ time: r.json.best.time, rank: r.json.best.rank }, { time: 500, rank: 2 });

  // C ties B's time with better accuracy -> ahead of B.
  r = await call('POST', '/runs', { token: c.token, body: run({ missionId: M, time: 450, accuracy: 0.9, hash: 'c1' }) });
  assert.equal(r.json.rank, 1);

  // Duplicate submission (same hash + time) is idempotent.
  r = await call('POST', '/runs', { token: c.token, body: run({ missionId: M, time: 450, accuracy: 0.9, hash: 'c1' }) });
  assert.equal(r.status, 200); assert.equal(r.json.duplicate, true); assert.equal(r.json.personalBest, false);

  // Different difficulty is a separate board.
  r = await call('POST', '/runs', { token: a.token, body: run({ missionId: M, difficulty: 'veteran', time: 900, hash: 'a3' }) });
  assert.equal(r.json.rank, 1); assert.equal(r.json.personalBest, true); assert.equal(r.json.total, 1);

  r = await call('GET', `/leaderboards/${M}?difficulty=regular`);
  assert.equal(r.status, 200);
  assert.equal(r.json.total, 3);
  assert.deepEqual(r.json.entries.map((e) => [e.rank, e.callsign, e.time]), [[1, 'Charlie', 450], [2, 'Bravo', 450], [3, 'Alpha', 500]]);
  const text = JSON.stringify(r.json);
  for (const secret of [a.token, a.profileId, 'profileId', 'hash', 'device']) assert.ok(!text.includes(secret), `leaderboard leaks ${secret}`);
  assert.equal(r.json.me, undefined);

  r = await call('GET', `/leaderboards/${M}?difficulty=regular&limit=1`, { token: a.token });
  assert.equal(r.json.entries.length, 1);
  assert.equal(r.json.me.rank, 3); assert.equal(r.json.me.callsign, 'Alpha');

  r = await call('GET', `/leaderboards/${M}?difficulty=veteran`);
  assert.deepEqual(r.json.entries.map((e) => e.callsign), ['Alpha']);

  r = await call('GET', `/leaderboards/${M}`); // all difficulties: best per player
  assert.equal(r.json.difficulty, null);
  assert.deepEqual(r.json.entries.map((e) => [e.callsign, e.time]), [['Charlie', 450], ['Bravo', 450], ['Alpha', 500]]);

  r = await call('GET', '/leaderboards/m99_nobody_home');
  assert.equal(r.status, 200); assert.deepEqual(r.json.entries, []);
  r = await call('GET', `/leaderboards/${M}?difficulty=godlike`);
  assert.equal(r.status, 400); assert.equal(r.json.code, 'invalid_difficulty');
  r = await call('GET', '/leaderboards/not-a-mission');
  assert.equal(r.status, 400); assert.equal(r.json.code, 'invalid_mission');
});

test('leaderboards are capped at 100 entries', async () => {
  const M = 'm04_sandglass';
  for (let i = 0; i < 105; i++) {
    const p = await makeProfile(`device-cap-${String(i).padStart(4, '0')}`, `Cap ${i}`);
    const r = await call('POST', '/runs', { token: p.token, body: run({ missionId: M, time: 100 + i, hash: `cap${i}` }) });
    assert.equal(r.status, 201);
  }
  const r = await call('GET', `/leaderboards/${M}?difficulty=regular&limit=500`);
  assert.equal(r.json.total, 105);
  assert.equal(r.json.entries.length, 100);
  assert.equal(r.json.entries[0].time, 100);
  assert.equal(r.json.entries[99].time, 199);
});

test('telemetry: batches accepted, invalid events rejected, limits enforced', async () => {
  const { token } = await makeProfile('device-tel-0001', 'Telemetry');
  let r = await call('POST', '/telemetry', { token, body: { events: [
    { type: 'mission:start', missionId: 'm05_white_static', t: 1 },
    { type: 'weapon:fired', data: { weaponId: 'rifle' } },
    { nope: true },
    { type: 'bad type with spaces' },
    { type: 'big', blob: 'x'.repeat(2100) },
    'string-event',
  ] } });
  assert.equal(r.status, 200);
  assert.deepEqual([r.json.accepted, r.json.rejected], [2, 4]);

  r = await call('POST', '/telemetry', { token, body: { events: 'nope' } });
  assert.equal(r.status, 400); assert.equal(r.json.code, 'invalid_events');
  r = await call('POST', '/telemetry', { token, body: { events: Array.from({ length: 501 }, () => ({ type: 'x' })) } });
  assert.equal(r.status, 413); assert.equal(r.json.code, 'batch_too_large');
  r = await call('POST', '/telemetry', { token: 'B'.repeat(43), body: { events: [{ type: 'x' }] } });
  assert.equal(r.status, 401);
  r = await call('POST', '/telemetry', { body: { events: [{ type: 'anon' }] } }); // anonymous is allowed (per-IP bucket)
  assert.equal(r.status, 200);
});

test('stats: completion rate, median time and bucketed death points', async () => {
  const M = 'm06_iron_ladder';
  const { token } = await makeProfile('device-stats-0001', 'Statistician');
  const p2 = await makeProfile('device-stats-0002', 'Second');
  for (const [tok, time, hash] of [[token, 300, 's1'], [token, 500, 's2'], [p2.token, 400, 's3'], [p2.token, 1000, 's4']]) {
    assert.equal((await call('POST', '/runs', { token: tok, body: run({ missionId: M, time, hash }) })).status, 201);
  }
  const events = [
    ...Array.from({ length: 4 }, () => ({ type: 'mission:start', missionId: M })),
    { type: 'mission:complete', missionId: M, stats: {} },
    { type: 'death', missionId: M, pos: { x: 1, y: 0, z: 1 } },
    { type: 'death', missionId: M, position: [2, 0, 3] },
    { type: 'player:died', data: { missionId: M, pos: { x: 4.9, z: 0.1 } } },
    { type: 'death', missionId: M, x: -12, z: 33 },
    { type: 'death', missionId: M }, // no position: counted, not plotted
    { type: 'death', missionId: 'm07_riptide', x: 0, z: 0 }, // other mission
  ];
  let r = await call('POST', '/telemetry', { token, body: { events } });
  assert.equal(r.json.accepted, events.length);
  // Batch-level missionId applies to events without one.
  r = await call('POST', '/telemetry', { token, body: { missionId: M, events: [{ type: 'mission:complete' }] } });
  assert.equal(r.json.accepted, 1);

  r = await call('GET', `/stats/${M}`);
  assert.equal(r.status, 200);
  assert.equal(r.json.runs, 4);
  assert.equal(r.json.players, 2);
  assert.equal(r.json.starts, 4);
  assert.equal(r.json.completions, 2);
  assert.equal(r.json.completionRate, 0.5);
  assert.equal(r.json.medianTime, 450);
  assert.equal(r.json.bestTime, 300);
  assert.equal(r.json.deaths, 5);
  assert.equal(r.json.bucketSize, 5);
  assert.deepEqual(r.json.deathPoints, [{ x: 2.5, z: 2.5, count: 3 }, { x: -12.5, z: 32.5, count: 1 }]);

  r = await call('GET', `/stats/${M}?difficulty=veteran`);
  assert.equal(r.json.runs, 0); assert.equal(r.json.medianTime, null);
  r = await call('GET', '/stats/m08_embers');
  assert.deepEqual([r.json.runs, r.json.completionRate, r.json.medianTime, r.json.deathPoints.length], [0, null, null, 0]);
  r = await call('GET', '/stats/BAD');
  assert.equal(r.status, 400); assert.equal(r.json.code, 'invalid_mission');
});

test('rate limits: telemetry token bucket per token, new profiles per IP', async () => {
  const dir = path.join(tmpRoot, 'rl');
  const a = createServer({ dataDir: dir, log: false, debounceMs: 10, telemetryRate: { capacity: 600, refillPerSec: 0.001 }, profileRate: { capacity: 2, refillPerSec: 0.001 } });
  const port = await a.listen(0);
  const u = `http://127.0.0.1:${port}/api`;
  try {
    const p1 = await call('POST', `${u}/profile`, { body: { deviceId: 'device-rl-0001', callsign: 'One' } });
    const p2 = await call('POST', `${u}/profile`, { body: { deviceId: 'device-rl-0002', callsign: 'Two' } });
    assert.equal(p2.status, 201);
    let r = await call('POST', `${u}/profile`, { body: { deviceId: 'device-rl-0003', callsign: 'Three' } });
    assert.equal(r.status, 429); assert.equal(r.json.code, 'rate_limited'); assert.ok(Number(r.headers.get('retry-after')) > 0);
    r = await call('POST', `${u}/profile`, { body: { deviceId: 'device-rl-0001' } }); // existing device still works
    assert.equal(r.status, 200);

    const batch = { events: Array.from({ length: 500 }, (_, i) => ({ type: 'tick', i })) };
    r = await call('POST', `${u}/telemetry`, { token: p1.json.token, body: batch });
    assert.equal(r.status, 200);
    r = await call('POST', `${u}/telemetry`, { token: p1.json.token, body: batch });
    assert.equal(r.status, 429); assert.equal(r.json.code, 'rate_limited');
    r = await call('POST', `${u}/telemetry`, { token: p2.json.token, body: batch }); // separate bucket
    assert.equal(r.status, 200);
  } finally {
    await a.close();
  }
});

test('token bucket refills over time', () => {
  let t = 0;
  const rl = new RateLimiter({ capacity: 10, refillPerSec: 2, now: () => t });
  assert.equal(rl.take('k', 10).ok, true);
  const denied = rl.take('k', 4);
  assert.equal(denied.ok, false); assert.equal(denied.retryAfter, 2);
  t = 2000;
  assert.equal(rl.take('k', 4).ok, true);
  assert.equal(rl.take('k', 11).ok, false);
  t = 100_000; rl.sweep();
  assert.equal(rl.buckets.size, 0);
});

test('persistence: data survives restart; writes are atomic files; nothing leaks', async () => {
  const p = await makeProfile('device-persist-0001', 'Persist');
  await call('PUT', '/save', { token: p.token, body: { progress: { chapter: 3 } } });
  await call('POST', '/runs', { token: p.token, body: run({ missionId: 'm09_neon_rain', time: 777, hash: 'p1' }) });
  await app.close();

  const files = fs.readdirSync(dataDir);
  for (const f of ['profiles.json', 'saves.json', 'runs.json', 'telemetry.json']) {
    assert.ok(files.includes(f), `${f} written`);
    JSON.parse(fs.readFileSync(path.join(dataDir, f), 'utf8'));
  }
  assert.ok(!files.some((f) => f.endsWith('.tmp')), 'no temp files left behind');
  const profilesText = fs.readFileSync(path.join(dataDir, 'profiles.json'), 'utf8');
  assert.ok(!profilesText.includes(p.token), 'token not stored in plain text');
  assert.ok(!profilesText.includes('device-persist-0001'), 'deviceId not stored in plain text');
  assert.ok(fs.readdirSync(path.join(dataDir, 'telemetry')).some((f) => f.endsWith('.ndjson')), 'raw telemetry log written');

  ({ a: app, base } = await boot());
  let r = await call('GET', '/save', { token: p.token });
  assert.equal(r.status, 200); assert.deepEqual(r.json.progress, { chapter: 3 });
  r = await call('GET', '/leaderboards/m09_neon_rain');
  assert.equal(r.json.entries[0].callsign, 'Persist');
  r = await call('POST', '/profile', { body: { deviceId: 'device-persist-0001' } });
  assert.equal(r.json.token, p.token, 'same token after restart');
  r = await call('POST', '/runs', { token: p.token, body: run({ missionId: 'm09_neon_rain', time: 777, hash: 'p1' }) });
  assert.equal(r.json.duplicate, true, 'dedupe index rebuilt on load');
});

test('store: debounced flush, corrupt files set aside', async () => {
  const dir = path.join(tmpRoot, 'store');
  const warnings = [];
  const s = new JsonStore(dir, { debounceMs: 5, warn: (m) => warnings.push(m) });
  const c = s.collection('things', () => ({ n: 0 }));
  c.n = 1; s.touch('things');
  c.n = 2; s.touch('things');
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'things.json'), 'utf8')), { n: 2 });
  c.n = 3; s.touch('things');
  await s.close();
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'things.json'), 'utf8')).n, 3);

  fs.writeFileSync(path.join(dir, 'broken.json'), '{ not json');
  fs.writeFileSync(path.join(dir, 'stale.json.123.abcd.tmp'), 'partial');
  const s2 = new JsonStore(dir, { warn: (m) => warnings.push(m) });
  assert.deepEqual(s2.collection('broken', () => ({ fresh: true })), { fresh: true });
  assert.equal(warnings.length, 1);
  const after = fs.readdirSync(dir);
  assert.ok(after.some((f) => f.startsWith('broken.json.corrupt-')));
  assert.ok(!after.some((f) => f.endsWith('.tmp')));
  assert.throws(() => s2.collection('../escape'));
  await s2.close();
});
