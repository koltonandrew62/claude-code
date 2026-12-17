// B3: the playtest harness works (bot drives the player through the virtual input layer,
// produces a report, the HTML renderer and telemetry service function). It does NOT assert
// that a mission completes — gameplay systems change independently of the harness.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame } from '../src/game.js';
import { playMission, buildNavGrid, summaryMarkdown } from '../tools/bot-playtest.mjs';
import { renderReportHtml } from '../tools/playtest-report.mjs';

test('bot plays the first mission for ~600 ticks, moves, and produces a report', async () => {
  const game = await createGame({ headless: true, seed: 1 });
  const missionId = game.campaign.missions[0].id;
  const rec = await playMission(missionId, { game, maxTicks: 600, seed: 1 });
  assert.equal(rec.missionId, missionId);
  assert.ok(['complete', 'timeout', 'aborted'].includes(rec.outcome), `outcome ${rec.outcome}: ${rec.abortReason}`);
  assert.ok(rec.ticks > 0 && rec.ticks <= 600, `ticks ${rec.ticks}`);
  assert.ok(rec.maxDistFromStart > 1, `bot should move the player (moved ${rec.maxDistFromStart} m)`);
  assert.ok(Array.isArray(rec.steps) && rec.stepsTotal === game.ctx.mission.steps.length);
  assert.ok(rec.stepsReached >= 1);
  for (const k of ['stuckPoints', 'deaths', 'softLocks', 'errors', 'path']) assert.ok(Array.isArray(rec[k]), `${k} array`);
  assert.ok(rec.level && Array.isArray(rec.level.colliders), 'level map recorded');
  assert.ok(Number.isFinite(rec.simMinutes));
  // report rendering works on the result
  const report = { generatedAt: 'test', options: { seed: 1, god: false, maxMinutes: 0, stepBudget: 240 }, missions: [{ ...rec, level: rec.level.id }], levels: { [rec.level.id]: rec.level }, totals: { missions: 1, completed: rec.completed ? 1 : 0 } };
  assert.doesNotThrow(() => JSON.stringify(report));
  const html = renderReportHtml(report);
  assert.match(html, /<svg class="map"/);
  assert.match(html, new RegExp(missionId));
  assert.match(summaryMarkdown(report), /\| mission \|/);
});

test('telemetry service records mission/step events and flushes to the backend sink', async () => {
  const game = await createGame({ headless: true, seed: 2 });
  const tel = game.ctx.services.telemetry;
  assert.equal(typeof tel?.track, 'function');
  assert.equal(typeof tel.flush, 'function');
  assert.equal(typeof tel.exportTrace, 'function');
  const sent = [];
  game.ctx.services.backend = { ...(game.ctx.services.backend || {}), telemetry: (events) => { sent.push(...events); } };
  game.loadMission(game.campaign.missions[0].id);
  game.startMission();
  tel.track('custom_probe', { n: 1 });
  game.step(30);
  const trace = tel.exportTrace();
  const types = trace.events.map((e) => e.type);
  assert.ok(types.includes('mission_start'), types.join(','));
  assert.ok(types.includes('step_start'));
  assert.ok(types.includes('custom_probe'));
  assert.ok(trace.steps.length >= 1);
  assert.ok(tel.flush() >= 0);
  assert.ok(sent.some((e) => e.type === 'mission_start'), 'flush delivered batch to backend.telemetry');
  assert.doesNotThrow(() => JSON.stringify(trace));
});

test('nav grid routes around a wall', () => {
  const world = {
    bounds: { min: { x: -20, y: -5, z: -20 }, max: { x: 20, y: 20, z: 20 } },
    colliders: [{ min: { x: -20, y: 0, z: -0.5 }, max: { x: 10, y: 4, z: 0.5 } }],
  };
  const nav = buildNavGrid(world);
  const path = nav.findPath({ x: 0, y: 0, z: 8 }, { x: 0, y: 0, z: -8 }, 1);
  assert.ok(path && path.length > 2, 'path found');
  assert.ok(path.some((w) => w.x > 10), 'path goes around the open end of the wall');
});
