// Headless end-to-end simulation: every mission loads, runs, and its markers/interactables exist.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame } from '../src/game.js';

test('every mission loads headless and simulates 5 seconds without errors', async () => {
  const game = await createGame({ headless: true, seed: 1 });
  for (const m of game.campaign.missions) {
    game.loadMission(m.id);
    assert.equal(game.state.mode, 'briefing');
    game.startMission();
    game.step(300);
    assert.ok(['playing', 'dead', 'debrief', 'cutscene'].includes(game.state.mode), `${m.id} mode ${game.state.mode}`);
    assert.ok(Number.isFinite(game.state.player.pos.x), `${m.id} player position is finite`);
  }
});

test('mission markers referenced by story exist in their level', async () => {
  const game = await createGame({ headless: true });
  const missing = [];
  const walk = (node, mission) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach((n) => walk(n, mission));
    const level = game.ctx.levels[mission.levelId];
    if (typeof node.marker === 'string' && !level.markers[node.marker]) missing.push(`${mission.id}: marker ${node.marker}`);
    if (node.type === 'spawn' || node.type === 'wave') {
      if (!Object.keys(level.markers).some((k) => k.startsWith(`sp_${node.group}_`))) missing.push(`${mission.id}: spawn group ${node.group}`);
    }
    if (node.type === 'interact' && !(level.interactables || []).some((i) => i.id === node.id)) missing.push(`${mission.id}: interactable ${node.id}`);
    for (const v of Object.values(node)) walk(v, mission);
  };
  for (const m of game.campaign.missions) walk([m.intro, m.steps], m);
  assert.deepEqual(missing, []);
});

test('same seed + same inputs => same state hash (determinism)', async () => {
  const run = async () => {
    const g = await createGame({ headless: true, seed: 99 });
    g.loadMission(g.campaign.missions[0].id); g.startMission();
    g.input.setVirtual('forward', true); g.step(120);
    g.input.injectLook(200, 0); g.step(60);
    return g.hash();
  };
  assert.equal(await run(), await run());
});
