// Replay recording + determinism: recorded virtual input played into fresh headless
// games must reproduce the run tick for tick (src/core/replay.js, tools/replay.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createInput } from '../src/core/input.js';
import {
  createRecorder, runReplay, verifyReplay, validateReplay, startReplayGame, createScriptedDriver,
  firstDivergence, deepHash, REPLAY_FORMAT, REPLAY_VERSION,
} from '../src/core/replay.js';

// game.js pulls in every sim module. While the swarm is mid-edit a file can briefly be
// missing: then these tests SKIP with the reason (set BM_STRICT=1 to make that a failure).
let createGame = null, importError = null;
try { ({ createGame } = await import('../src/game.js')); } catch (err) { importError = err; }
function needGame(t) {
  if (createGame) return true;
  if (process.env.BM_STRICT !== '1' && importError?.code === 'ERR_MODULE_NOT_FOUND') {
    t.skip(`game.js not importable (a module is mid-edit): ${String(importError.message).split('\n')[0]}`);
    return false;
  }
  throw importError;
}

const MISSION = 'm01_silent_tide';

/** Record `ticks` of scripted bot input (same path as `node tools/replay.mjs record`). */
async function record({ seed = 1337, ticks = 600, botSeed = 7, missionId = MISSION } = {}) {
  const { game } = await startReplayGame(createGame, { seed, missionId });
  const rec = createRecorder(game.input, { game });
  const drive = createScriptedDriver({ seed: botSeed });
  const hashes = [];
  for (let f = 0; f < ticks; f++) { drive(game, rec, f); game.step(1); hashes.push(game.hash()); }
  return { replay: rec.export(), game, hashes };
}

test('recorder forwards to input and logs ops at the current tick', () => {
  const input = createInput();
  const rec = createRecorder(input, { seed: 3, missionId: 'mX' });
  rec.setVirtual('forward', true);
  rec.injectLook(10.123456, -2);
  rec.advance(2);
  rec.tap('reload');
  rec.setVirtual('forward', false);
  rec.advance();
  rec.clearVirtual();
  rec.advance(4);
  assert.equal(rec.tick, 7);
  assert.equal(rec.opCount, 5);
  input.beginTick();
  assert.equal(input.pressed('reload'), true, 'tap forwarded');
  assert.deepEqual(input.consumeLook(), { x: 10.12, y: -2 }, 'look forwarded (rounded to 1/100 px, as recorded)');
  const r = rec.export();
  assert.equal(r.format, REPLAY_FORMAT);
  assert.equal(r.version, REPLAY_VERSION);
  assert.equal(r.seed, 3);
  assert.equal(r.missionId, 'mX');
  assert.equal(r.length, 7);
  assert.deepEqual(r.ticks, [
    { t: 0, ops: [['v', 'forward', 1], ['l', 10.12, -2]] },
    { t: 2, ops: [['t', 'reload'], ['v', 'forward', 0]] },
    { t: 3, ops: [['c']] },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r, 'replay is plain JSON');
  assert.throws(() => rec.command('pause'), /needs createRecorder/);
});

test('recorder bound to a game follows the update counter and records commands/settings', async (t) => {
  if (!needGame(t)) return;
  const { game } = await startReplayGame(createGame, { seed: 11, missionId: MISSION });
  if (game.state.mode !== 'playing') game.setMode('playing'); // skip an intro cutscene if any
  const rec = createRecorder(game.input, { game });
  assert.equal(rec.tick, 0);
  assert.equal(rec.export().seed, 11);
  assert.equal(rec.export().missionId, MISSION);
  game.step(3);
  rec.setSetting('sensitivity', 1.5);
  rec.command('pause');
  assert.equal(game.state.mode, 'paused');
  assert.equal(game.state.settings.sensitivity, 1.5);
  game.step(2);
  rec.command('resume');
  assert.throws(() => rec.command('loadMission', 'm02_ash_market'), /not allowed/);
  assert.deepEqual(rec.export().ticks, [
    { t: 3, ops: [['s', 'sensitivity', 1.5], ['g', 'pause']] },
    { t: 5, ops: [['g', 'resume']] },
  ]);
});

test('validateReplay rejects malformed replays', () => {
  assert.throws(() => validateReplay(null), /not an object/);
  assert.throws(() => validateReplay({ ticks: 3 }), /ticks/);
  assert.throws(() => validateReplay({ ticks: [{ t: 2, ops: [] }, { t: 1, ops: [] }] }), /order/);
  assert.throws(() => validateReplay({ format: 'other', ticks: [] }), /format/);
  assert.throws(() => validateReplay({ version: REPLAY_VERSION + 1, ticks: [] }), /newer/);
  assert.ok(validateReplay({ ticks: [] }));
});

test('playback reproduces the recording run tick for tick (hash timeline + final state)', async (t) => {
  if (!needGame(t)) return;
  const { replay, game, hashes } = await record({ ticks: 600 });
  const run = await runReplay(createGame, JSON.parse(JSON.stringify(replay)));
  assert.equal(run.ticks, 600);
  const f = hashes.findIndex((h, i) => h !== run.hashes[i]);
  assert.equal(f, -1, `playback diverged from the recording at tick ${f}`);
  assert.equal(run.hash, game.hash());
  assert.equal(run.deepHash, deepHash(game.state), 'full state identical, not just the summary hash');
  assert.equal(run.simTick, game.state.time.tick);
  assert.ok(run.timeline.samples.length > 0, 'tracker timeline exported');
  assert.equal(run.finalState.missionId, MISSION);
});

test('same replay -> same hash (twice in one process, via verifyReplay)', async (t) => {
  if (!needGame(t)) return;
  const { replay } = await record({ ticks: 600, seed: 21 });
  const report = await verifyReplay(createGame, replay);
  assert.equal(report.ok, true, `diverged: ${JSON.stringify(report.divergence)}`);
  assert.equal(report.runs[0].hash, report.runs[1].hash);
  assert.equal(report.runs[0].deepHash, report.runs[1].deepHash);
  assert.equal(report.runs[0].eventHash, report.runs[1].eventHash);
  assert.ok(report.eventCount > 0, 'events were digested');
});

test('verifyReplay pinpoints the first divergent tick and the differing state paths', async (t) => {
  if (!needGame(t)) return;
  const { replay } = await record({ ticks: 240, seed: 31 });
  // a createGame whose games disagree at sim tick 100 (odd vs even instance), like a stray Math.random()
  let n = 0;
  const flaky = async (opts) => {
    const g = await createGame(opts);
    const k = n++;
    const step = g.step;
    g.step = (c = 1) => { step(c); if (g.state.time.tick === 100) g.state.mission.flags.qaFlaky = k % 2 ? 7 : 3; };
    return g;
  };
  const report = await verifyReplay(flaky, replay);
  assert.equal(report.ok, false);
  assert.ok(report.divergence, 'divergence reported');
  assert.equal(report.divergence.simTick, 100);
  assert.deepEqual(report.divergence.paths, ['mission.flags.qaFlaky']);
  assert.equal(report.divergence.kind, 'full state');

  const a = { hashes: ['a', 'b', 'c'], eventHashes: [1, 2, 3], deepHashes: [] };
  assert.equal(firstDivergence(a, { ...a, hashes: ['a', 'x', 'c'] }), 1);
  assert.equal(firstDivergence(a, { ...a, eventHashes: [1, 2, 4] }), 2);
  assert.equal(firstDivergence(a, a), -1);
});

test('a different seed -> a different run', async (t) => {
  if (!needGame(t)) return;
  const { replay } = await record({ ticks: 600, seed: 41 });
  const a = await runReplay(createGame, replay);
  const b = await runReplay(createGame, { ...replay, seed: 42 });
  if (!a.rngConsumed && !b.rngConsumed) {
    t.skip('no sim system consumes ctx.rng yet (stub AI/weapons): the seed cannot influence the run');
    return;
  }
  const differs = a.hashes.some((h, i) => h !== b.hashes[i]) || a.eventHash !== b.eventHash ||
    deepHash(a.finalState, { omit: ['seed'] }) !== deepHash(b.finalState, { omit: ['seed'] });
  assert.ok(differs, 'ctx.rng was consumed but seeds 41 and 42 produced identical state, events and hashes');
});

test('settings stored in the replay are applied before the mission loads', async (t) => {
  if (!needGame(t)) return;
  const { game } = await startReplayGame(createGame, { seed: 5, missionId: MISSION, settings: { sensitivity: 2, invertY: true, notAKey: 1 } });
  assert.equal(game.state.settings.sensitivity, 2);
  assert.equal(game.state.settings.invertY, true);
  assert.equal('notAKey' in game.state.settings, false, 'unknown keys are ignored');
  const rec = createRecorder(game.input, { game });
  assert.equal(rec.export().settings.sensitivity, 2, 'recorder captures current settings');
});
