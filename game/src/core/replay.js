// Input recording and headless replay (determinism tooling; owner Q3).
//
// A replay is the smallest thing that reproduces a run: seed + mission + settings +
// every virtual-input op, stamped with the update tick at which it was latched.
// Because the simulation is a pure function of (seed, state, input), playing the ops
// back into a fresh headless game must give identical state hashes every tick.
//
//   const rec = createRecorder(game.input, { game });   // after loadMission/startMission
//   rec.setVirtual('forward', true); rec.injectLook(40, 0); rec.tap('reload');
//   game.step(1); ...
//   const replay = rec.export();                        // plain JSON
//   const run = await runReplay(createGame, replay);    // {hash, hashes, timeline, finalState, ...}
//   const report = await verifyReplay(createGame, replay); // run twice, locate first divergence
//
// "Tick" here is the number of game update calls since recording began (the loop's
// update counter), NOT state.time.tick: update() is also called while paused/dead,
// and input latched in those ticks is consumed there, so the update count is the
// only clock that lines up exactly between recording and playback.
//
// Pure module: no DOM, no three.js, no wall clock in anything that feeds the sim.
import { hashState, diffState, snapshot } from './state.js';
import { createRng } from './rng.js';

export const REPLAY_FORMAT = 'black-meridian-replay';
export const REPLAY_VERSION = 1;

/**
 * Op encoding (one entry per call, order preserved within a tick):
 *   ['v', action, 1|0]   input.setVirtual(action, down)
 *   ['t', action]        input.tapVirtual(action)
 *   ['l', dx, dy]        input.injectLook(dx, dy)   (pixels, rounded to 1/100)
 *   ['c']                input.clearVirtual()
 *   ['s', key, value]    ctx.services.settings.set(key, value)
 *   ['g', name, ...args] game API call from REPLAY_COMMANDS
 */
export const REPLAY_COMMANDS = ['startMission', 'pause', 'resume', 'saveCheckpoint', 'restartFromCheckpoint', 'completeMission', 'failMission', 'setMode'];

const FNV_OFFSET = 0x811c9dc5;
function fnv(h, str) {
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
const hex = (h) => (h >>> 0).toString(16).padStart(8, '0');
const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const clone = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

/** FNV-1a over the full JSON state (stricter than hashState). `omit` drops top-level keys. */
export function deepHash(state, { omit = [] } = {}) {
  let obj = state;
  if (omit.length) { obj = { ...state }; for (const k of omit) delete obj[k]; }
  return hex(fnv(FNV_OFFSET, JSON.stringify(obj)));
}

/**
 * Record virtual input. Every method forwards to `input` and logs the op at the current tick.
 * @param {object} input  the game's input (createInput)
 * @param {object} [opts]
 * @param {object} [opts.game]      game from createGame: enables setSetting/command, and the tick
 *                                  clock follows game.loop.stats.ticks automatically
 * @param {() => number} [opts.getTick] custom tick clock (otherwise an internal counter, see advance())
 * @param {number} [opts.seed] @param {string} [opts.missionId] @param {object} [opts.settings]
 * @param {object} [opts.meta]  free-form info stored in the replay
 */
export function createRecorder(input, opts = {}) {
  const game = opts.game || null;
  const clock = opts.getTick || (game ? () => game.loop.stats.ticks : null);
  const seed = opts.seed ?? game?.state?.seed ?? null;
  const missionId = opts.missionId ?? game?.state?.missionId ?? null;
  const settings = opts.settings !== undefined ? clone(opts.settings) : (game ? clone(game.state.settings) : null);
  let base = clock ? clock() : 0;
  let own = 0;
  let entries = [];
  let opCount = 0;
  const now = () => (clock ? clock() - base : own);

  function log(op) {
    const t = now();
    const last = entries[entries.length - 1];
    if (last && t < last.t) throw new Error(`replay recorder: tick went backwards (${t} < ${last.t})`);
    if (last && last.t === t) last.ops.push(op); else entries.push({ t, ops: [op] });
    opCount++;
  }
  const needGame = (what) => { if (!game) throw new Error(`replay recorder: ${what} needs createRecorder(input, { game })`); };

  const rec = {
    /** Ticks elapsed since recording began. */
    get tick() { return now(); },
    get opCount() { return opCount; },
    setVirtual(action, down) { input.setVirtual(action, !!down); log(['v', action, down ? 1 : 0]); },
    tap(action) { input.tapVirtual(action); log(['t', action]); },
    tapVirtual(action) { rec.tap(action); },
    injectLook(dx, dy = 0) { const x = round2(dx), y = round2(dy); input.injectLook(x, y); log(['l', x, y]); },
    clearVirtual() { input.clearVirtual(); log(['c']); },
    /** Change a setting through the settings service (systems see settings:changed). */
    setSetting(key, value) { needGame('setSetting'); game.ctx.services.settings.set(key, value); log(['s', key, clone(value)]); },
    /** Call a whitelisted game API method (pause, resume, restartFromCheckpoint, ...). */
    command(name, ...args) {
      needGame('command');
      if (!REPLAY_COMMANDS.includes(name)) throw new Error(`replay recorder: command "${name}" not allowed`);
      game[name](...args);
      log(['g', name, ...clone(args)]);
    },
    /** Advance the internal clock (only when recording without a game/getTick). */
    advance(n = 1) { if (clock) throw new Error('replay recorder: clock follows the game; call game.step()'); own += n; },
    /** Convenience: game.step(n) when bound to a game, else advance(n). */
    step(n = 1) { if (game) game.step(n); else rec.advance(n); },
    /** Drop everything recorded so far and restart the tick count at 0. */
    reset() { entries = []; opCount = 0; own = 0; base = clock ? clock() : 0; },
    /** Serialisable replay. `extra` may carry { checks, meta, length }. */
    export(extra = {}) {
      return {
        format: REPLAY_FORMAT,
        version: REPLAY_VERSION,
        seed,
        missionId,
        settings: clone(settings),
        length: extra.length ?? now(),
        ticks: entries.map((e) => ({ t: e.t, ops: clone(e.ops) })),
        meta: { ...(opts.meta || {}), ...(extra.meta || {}) },
        ...(extra.checks ? { checks: extra.checks } : {}),
      };
    },
  };
  return rec;
}

/** Throws a readable error if `replay` is not a usable replay object. */
export function validateReplay(replay) {
  if (!replay || typeof replay !== 'object') throw new Error('replay: not an object');
  if (replay.format && replay.format !== REPLAY_FORMAT) throw new Error(`replay: unknown format ${replay.format}`);
  if ((replay.version ?? 1) > REPLAY_VERSION) throw new Error(`replay: version ${replay.version} is newer than supported ${REPLAY_VERSION}`);
  if (!Array.isArray(replay.ticks)) throw new Error('replay: missing ticks[]');
  let prev = -1;
  for (const e of replay.ticks) {
    if (!Number.isInteger(e?.t) || e.t < 0 || !Array.isArray(e.ops)) throw new Error(`replay: bad tick entry ${JSON.stringify(e)}`);
    if (e.t < prev) throw new Error(`replay: ticks out of order at t=${e.t}`);
    prev = e.t;
  }
  return replay;
}

/** Apply one op to a running game (exported for tools that drive a live game). */
export function applyOp(game, op) {
  const input = game.input;
  switch (op[0]) {
    case 'v': input.setVirtual(op[1], !!op[2]); break;
    case 't': input.tapVirtual(op[1]); break;
    case 'l': input.injectLook(op[1], op[2]); break;
    case 'c': input.clearVirtual(); break;
    case 's': game.ctx.services.settings?.set(op[1], op[2]); break;
    case 'g':
      if (!REPLAY_COMMANDS.includes(op[1])) throw new Error(`replay: command "${op[1]}" not allowed`);
      game[op[1]](...op.slice(2));
      break;
    default: throw new Error(`replay: unknown op ${JSON.stringify(op)}`);
  }
}

/** Running FNV digest of every event emitted on the bus (type + JSON payload). */
export function attachEventDigest(events) {
  let h = FNV_OFFSET, count = 0;
  const off = events.on('*', (payload, type) => {
    h = fnv(h, type);
    let s; try { s = JSON.stringify(payload) ?? ''; } catch { s = '<unserialisable>'; }
    h = fnv(h, s);
    count++;
  });
  return { get value() { return h; }, get hash() { return hex(h); }, get count() { return count; }, off };
}

/**
 * Build a headless game exactly the way recordings and replays both start:
 * createGame({seed}) -> apply settings -> event digest -> loadMission -> startMission.
 */
export async function startReplayGame(createGame, { seed = 1337, missionId = null, settings = null, start = true } = {}) {
  const game = await createGame({ headless: true, seed });
  if (settings) {
    const svc = game.ctx.services.settings;
    for (const [k, v] of Object.entries(settings)) {
      if (!(k in game.state.settings)) continue; // key no longer exists in the schema
      if (JSON.stringify(game.state.settings[k]) === JSON.stringify(v)) continue;
      if (svc?.set) svc.set(k, clone(v)); else game.state.settings[k] = clone(v);
    }
  }
  const digest = attachEventDigest(game.events);
  if (missionId) {
    game.loadMission(missionId);
    if (start) game.startMission();
  }
  return { game, digest };
}

/**
 * Open a replay as a steppable session (fresh headless game, ops applied per tick).
 * session.step() applies the ops for the current tick and advances one update; returns false at the end.
 */
export async function openReplay(createGame, replay, { ticks } = {}) {
  validateReplay(replay);
  const lastT = replay.ticks.length ? replay.ticks[replay.ticks.length - 1].t : -1;
  const total = Math.max(0, Math.floor(ticks ?? replay.length ?? lastT + 1));
  const { game, digest } = await startReplayGame(createGame, {
    seed: replay.seed ?? 1337, missionId: replay.missionId, settings: replay.settings, start: replay.start !== false,
  });
  const rngStart = game.ctx.rng.getState();
  const byTick = new Map();
  for (const e of replay.ticks) {
    if (byTick.has(e.t)) byTick.get(e.t).push(...e.ops); else byTick.set(e.t, [...e.ops]);
  }
  const session = {
    game, digest, total, frame: 0,
    get done() { return session.frame >= total; },
    get rngConsumed() { return game.ctx.rng.getState() !== rngStart; },
    step() {
      if (session.frame >= total) return false;
      const ops = byTick.get(session.frame);
      if (ops) for (const op of ops) applyOp(game, op);
      game.step(1);
      session.frame++;
      return true;
    },
  };
  return session;
}

/**
 * Play a replay into a fresh headless game.
 * @param {Function} createGame  createGame from src/game.js
 * @param {object} replay
 * @param {object} [opts]
 * @param {number} [opts.ticks]      how many update ticks to run (default replay.length)
 * @param {number} [opts.deepEvery]  sample a full-state hash every N ticks (default 30, 0 = off)
 * @param {(f:number, game:object)=>void} [opts.onTick] called after every tick
 * @returns {Promise<{hash, deepHash, eventHash, eventCount, hashes, eventHashes, deepHashes,
 *   timeline, finalState, ticks, simTick, rngConsumed, ms, game}>}
 */
export async function runReplay(createGame, replay, opts = {}) {
  const deepEvery = opts.deepEvery ?? 30;
  const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
  const session = await openReplay(createGame, replay, { ticks: opts.ticks });
  const { game, digest, total } = session;
  const hashes = new Array(total);
  const eventHashes = new Array(total);
  const deepHashes = [];
  for (let f = 0; f < total; f++) {
    session.step();
    hashes[f] = hashState(game.state);
    eventHashes[f] = digest.value;
    if (deepEvery > 0 && ((f + 1) % deepEvery === 0 || f === total - 1)) deepHashes.push([f, deepHash(game.state)]);
    opts.onTick?.(f, game);
  }
  const ms = typeof performance !== 'undefined' ? performance.now() - t0 : 0;
  return {
    hash: hashState(game.state),
    deepHash: deepHash(game.state),
    eventHash: digest.hash,
    eventCount: digest.count,
    hashes,
    eventHashes,
    deepHashes,
    timeline: game.tracker.export(),
    finalState: snapshot(game.state),
    ticks: total,
    simTick: game.state.time.tick,
    rngConsumed: session.rngConsumed,
    ms,
    game,
  };
}

/**
 * Step two fresh sessions of the same replay in lockstep (up to `ticks`) and stop at
 * the first tick where state hash, event stream or full state differ.
 * @returns {Promise<null | {tick, simTick, kind, hashA, hashB, paths, sessions:[a,b]}>}
 */
export async function locateDivergence(createGame, replay, { ticks } = {}) {
  const a = await openReplay(createGame, replay, { ticks });
  const b = await openReplay(createGame, replay, { ticks });
  while (a.step() && b.step()) {
    const ha = hashState(a.game.state), hb = hashState(b.game.state);
    const ea = a.digest.value, eb = b.digest.value;
    const da = deepHash(a.game.state), db = deepHash(b.game.state);
    if (ha === hb && ea === eb && da === db) continue;
    return {
      tick: a.frame - 1, simTick: a.game.state.time.tick,
      kind: ha !== hb ? 'state hash' : da !== db ? 'full state' : 'event stream',
      hashA: ha, hashB: hb,
      paths: diffState(snapshot(a.game.state), snapshot(b.game.state)),
      sessions: [a, b],
    };
  }
  return null;
}

/** First tick index where two runs differ (state hash, event stream or sampled deep hash); -1 if none. */
export function firstDivergence(a, b) {
  const n = Math.min(a.hashes.length, b.hashes.length);
  let first = -1;
  for (let f = 0; f < n; f++) {
    if (a.hashes[f] !== b.hashes[f] || a.eventHashes[f] !== b.eventHashes[f]) { first = f; break; }
  }
  const da = new Map(a.deepHashes), db = new Map(b.deepHashes);
  for (const [f, h] of da) {
    if (first >= 0 && f >= first) break;
    if (db.has(f) && db.get(f) !== h) { first = f; break; }
  }
  if (first < 0 && a.hashes.length !== b.hashes.length) first = n;
  return first;
}

/**
 * Run a replay `runs` times and compare tick by tick. On divergence, both runs are
 * repeated up to the divergent tick and their states diffed (diffState paths).
 * Also compares against hashes stored in replay.checks (from the recording run).
 */
export async function verifyReplay(createGame, replay, { ticks, runs = 2, maxPaths = 40 } = {}) {
  const results = [];
  for (let i = 0; i < Math.max(2, runs); i++) results.push(await runReplay(createGame, replay, { ticks }));
  const a = results[0];
  const report = {
    ok: true,
    ticks: a.ticks,
    simTick: a.simTick,
    hash: a.hash,
    deepHash: a.deepHash,
    eventHash: a.eventHash,
    eventCount: a.eventCount,
    rngConsumed: a.rngConsumed,
    runs: results.map((r) => ({ hash: r.hash, deepHash: r.deepHash, eventHash: r.eventHash, ms: Math.round(r.ms) })),
    divergence: null,
    recording: null,
  };
  for (let i = 1; i < results.length && report.ok; i++) {
    const b = results[i];
    let f = firstDivergence(a, b);
    if (f < 0 && (a.deepHash !== b.deepHash || a.eventHash !== b.eventHash)) f = a.ticks - 1;
    if (f < 0) continue;
    report.ok = false;
    // re-run two fresh games in lockstep to pin the exact tick and diff the states there
    const loc = await locateDivergence(createGame, replay, { ticks: f + 1 });
    if (loc) {
      const [x, y] = loc.sessions.map((s) => snapshot(s.game.state));
      report.divergence = {
        run: i, tick: loc.tick, simTick: loc.simTick, kind: loc.kind, hashA: loc.hashA, hashB: loc.hashB,
        paths: loc.paths.slice(0, maxPaths), pathCount: loc.paths.length, reproduced: true,
        sample: loc.paths.slice(0, 8).map((p) => ({ path: p, a: pick(x, p), b: pick(y, p) })),
      };
    } else {
      const kind = a.hashes[f] !== b.hashes[f] ? 'state hash' : a.eventHashes[f] !== b.eventHashes[f] ? 'event stream' : 'full state';
      report.divergence = { run: i, tick: f, simTick: null, kind, hashA: a.hashes[f], hashB: b.hashes[f], paths: [], pathCount: 0, reproduced: false, sample: [] };
    }
  }
  const checks = replay.checks;
  if (checks?.hashes?.length) {
    let bad = null;
    for (const [f, h] of checks.hashes) {
      if (f >= a.ticks) break;
      if (a.hashes[f] !== h) { bad = { tick: f, expected: h, actual: a.hashes[f] }; break; }
    }
    const finalComparable = checks.length === undefined || checks.length === a.ticks;
    if (!bad && finalComparable && checks.final && checks.final !== a.hash) bad = { tick: a.ticks - 1, expected: checks.final, actual: a.hash };
    report.recording = bad ? { ok: false, ...bad } : { ok: true, compared: checks.hashes.filter(([f]) => f < a.ticks).length };
  }
  return report;
}

function pick(obj, path) {
  let v = obj;
  for (const k of path.split('.')) { if (v == null) return v; v = v[k]; }
  return v && typeof v === 'object' ? JSON.stringify(v).slice(0, 80) : v;
}

/**
 * Scripted "bot-ish" driver for recordings and tests: walks toward the active
 * objective marker, looks around, strafes, jumps, crouches, fires in bursts,
 * reloads, swaps weapons and restarts from checkpoint on death. Deterministic
 * (own seeded rng); it only READS game state and acts through the recorder.
 * @returns {(game, rec, f:number) => void} call once per tick before game.step(1)
 */
export function createScriptedDriver({ seed = 7 } = {}) {
  const rng = createRng(seed);
  const held = new Set();
  let behaviour = 'advance', until = 0, fireUntil = 0, nextBurst = 40, wobble = 0;
  let lastPos = null, lastPosTick = 0;
  const hold = (rec, a, v) => { if (v === held.has(a)) return; if (v) held.add(a); else held.delete(a); rec.setVirtual(a, v); };
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  return function drive(game, rec, f) {
    const s = game.state;
    if (s.mode === 'briefing') { rec.command('startMission'); return; }
    if (s.mode === 'dead') { held.clear(); rec.clearVirtual(); rec.command('restartFromCheckpoint'); return; }
    if (s.mode !== 'playing') { if (held.size) { held.clear(); rec.clearVirtual(); } return; }
    const p = s.player;
    const obj = [...(s.objectives || [])].reverse().find((o) => o.status === 'active' && o.marker);
    const target = obj?.marker || game.ctx.level?.markers?.extract || { x: p.pos.x, z: p.pos.z - 50 };

    // behaviour schedule
    if (f >= until) {
      const r = rng.next();
      behaviour = r < 0.45 ? 'advance' : r < 0.65 ? 'strafe' : r < 0.78 ? 'sprint' : r < 0.9 ? 'crouch' : 'scan';
      until = f + rng.int(45, 140);
      wobble = rng.range(-0.35, 0.35);
      if (behaviour === 'crouch') rec.tap('crouch');
    }
    // stuck: barely moved for 1.5 s -> jump + strafe
    if (!lastPos || f - lastPosTick >= 90) {
      if (lastPos && Math.hypot(p.pos.x - lastPos.x, p.pos.z - lastPos.z) < 0.6 && behaviour !== 'scan') {
        rec.tap('jump'); behaviour = 'strafe'; until = f + 60; wobble = rng.sign() * 0.9;
      }
      lastPos = { x: p.pos.x, z: p.pos.z }; lastPosTick = f;
    }

    // look: steer toward the objective (yaw 0 looks -Z, +yaw turns left; mouse right turns right)
    const want = Math.atan2(-(target.x - p.pos.x), -(target.z - p.pos.z)) + (behaviour === 'scan' ? Math.sin(f / 25) * 1.2 : wobble);
    const err = wrap(want - p.yaw);
    const lx = clamp(-err * 60, -25, 25) + rng.range(-1.5, 1.5);
    const ly = clamp(p.pitch * 120, -8, 8) + rng.range(-0.8, 0.8);
    rec.injectLook(lx, ly);

    // move
    const moving = behaviour !== 'scan';
    hold(rec, 'forward', moving);
    hold(rec, 'sprint', behaviour === 'sprint');
    const strafeDir = behaviour === 'strafe' ? (Math.sin(f / 40) > 0 ? 'left' : 'right') : null;
    hold(rec, 'left', strafeDir === 'left');
    hold(rec, 'right', strafeDir === 'right');
    if (rng.chance(0.004)) rec.tap('jump');

    // fire in bursts, more often when enemies are alive nearby
    const near = (s.enemies || []).some((e) => e.alive && Math.hypot(e.pos.x - p.pos.x, e.pos.z - p.pos.z) < 45);
    if (f >= nextBurst) { fireUntil = f + rng.int(6, near ? 40 : 14); nextBurst = fireUntil + rng.int(near ? 20 : 60, near ? 70 : 200); }
    const firing = f < fireUntil && behaviour !== 'sprint';
    hold(rec, 'fire', firing);
    hold(rec, 'ads', firing && near);
    if (!firing && rng.chance(0.006)) rec.tap('reload');
    if (rng.chance(0.0015)) rec.tap('swap');
  };
}
