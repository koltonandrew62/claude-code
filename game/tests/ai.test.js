// Enemy AI unit tests (A1): perception/LOS, nav grid A* around a wall, cover, damage,
// and determinism of a short scripted fight. Uses a minimal headless ctx (no game.js) so
// it stays independent of other systems that are mid-rewrite.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventBus } from '../src/core/events.js';
import { createRng } from '../src/core/rng.js';
import { createInitialState, snapshot, restore } from '../src/core/state.js';
import { createWorld } from '../src/physics/world.js';
import { createAISystem } from '../src/ai/aiSystem.js';
import { NavGrid } from '../src/ai/navGrid.js';
import { ENEMY_TYPES, ENEMY_TYPE_IDS, DIFFICULTY, composeGroup } from '../src/ai/enemyTypes.js';
import { sightTest } from '../src/ai/perception.js';

const box = (x0, y0, z0, x1, y1, z1) => ({ min: { x: x0, y: y0, z: z0 }, max: { x: x1, y: y1, z: z1 }, surface: 'concrete' });
const BARKS = { enemy: Object.fromEntries(['spotted', 'lost', 'reloading', 'grenade', 'hurt', 'flank', 'suppress', 'allyDown', 'idle', 'alerted', 'search', 'retreat'].map((k) => [k, [`${k} a`, `${k} b`]])) };

function makeCtx({ seed = 5, colliders = [], markers = {}, difficulty = 'regular', timeOfDay = 'day' } = {}) {
  const state = createInitialState(seed);
  state.mode = 'playing';
  state.timeOfDay = timeOfDay;
  state.settings.difficulty = difficulty;
  const world = createWorld(); world.bindState(state);
  world.setBounds({ min: { x: -40, y: -10, z: -60 }, max: { x: 40, y: 40, z: 40 } });
  world.addColliders(colliders);
  const throws = [];
  const ctx = {
    headless: true, state, events: new EventBus(), rng: createRng(seed), world,
    campaign: { barks: BARKS }, mission: { weather: 'clear' }, level: { markers },
    services: {
      level: { markersWithPrefix: (pre) => Object.keys(markers).filter((k) => k.startsWith(pre)).sort().map((k) => ({ name: k, ...markers[k] })) },
      throwables: { throw: (...a) => throws.push(a) },
    },
  };
  const ai = createAISystem();
  ai.init(ctx); ai.onMissionLoad(ctx, ctx.mission, ctx.level);
  const step = (n) => { for (let i = 0; i < n; i++) { state.time.tick++; state.time.simTime += 1 / 60; ctx.events.tick = state.time.tick; ai.update(ctx, 1 / 60); } };
  return { ctx, state, world, ai, step, throws };
}

test('enemy types and difficulty tables are complete', () => {
  assert.deepEqual(ENEMY_TYPE_IDS.sort(), ['heavy', 'officer', 'rifleman', 'shotgunner', 'smg', 'sniper']);
  for (const t of Object.values(ENEMY_TYPES)) for (const k of ['hp', 'armor', 'speed', 'weaponId', 'accuracy', 'reaction']) assert.ok(t[k] !== undefined, k);
  for (const d of ['recruit', 'regular', 'hardened', 'veteran']) assert.ok(DIFFICULTY[d]);
  assert.ok(DIFFICULTY.veteran.damage > DIFFICULTY.recruit.damage);
  const roof = composeGroup('roof', 4, createRng(1));
  assert.ok(roof.every((t) => t === 'sniper' || t === 'rifleman'));
  const big = composeGroup('plaza', 8, createRng(1));
  assert.ok(big.includes('heavy') && big.includes('officer'));
});

test('perception: vision cone, range and line of sight', () => {
  const { ctx, state, world } = makeCtx({ colliders: [box(-3, 0, -10.5, 3, 3, -9.5)] });
  const id = ctx.services.ai.spawnEnemy('rifleman', { x: 0, y: 0, z: 0 }, 0); // faces -Z
  const e = state.enemies.find((x) => x.id === id);
  const p = state.player;
  const opts = { range: 60, central: 0.9, peripheral: 1.55 };
  p.pos = { x: 0, y: 0, z: -6 };
  assert.equal(sightTest(world, e, p, opts).visible, true, 'in front, clear');
  p.pos = { x: 0, y: 0, z: -15 };
  assert.equal(sightTest(world, e, p, opts).visible, false, 'behind the wall');
  p.pos = { x: 0, y: 0, z: 8 };
  assert.equal(sightTest(world, e, p, opts).visible, false, 'behind the enemy');
  p.pos = { x: -8, y: 0, z: -4 };
  assert.equal(sightTest(world, e, p, opts).zone, 'peripheral');
  p.pos = { x: 20, y: 0, z: -80 };
  assert.equal(sightTest(world, e, p, { ...opts, range: 30 }).visible, false, 'out of range');
});

test('detection builds over time, slower at night, then alerts the group', () => {
  const run = (timeOfDay) => {
    const { ctx, state, step } = makeCtx({ timeOfDay });
    ctx.services.ai.spawnEnemy('rifleman', { x: 0, y: 0, z: 0 }, 0, 'g');
    ctx.services.ai.spawnEnemy('rifleman', { x: 6, y: 0, z: 6 }, Math.PI, 'g'); // facing away
    state.player.pos = { x: 0, y: 0, z: -22 };
    let alertedAt = -1;
    ctx.events.on('enemy:alerted', () => { if (alertedAt < 0) alertedAt = state.time.tick; });
    step(600);
    return { alertedAt, states: state.enemies.map((e) => e.state) };
  };
  const day = run('day'), night = run('night');
  assert.ok(day.alertedAt > 0, 'spotted by day');
  assert.ok(day.states.every((s) => ['combat', 'cover', 'flank'].includes(s)), `group alerted: ${day.states}`);
  assert.ok(night.alertedAt < 0 || night.alertedAt > day.alertedAt, 'night slows detection');
});

test('nav grid: A* routes around a wall and smoothing keeps the path walkable', () => {
  const wall = box(-10, 0, -0.5, 10, 3, 0.5);
  const nav = new NavGrid([wall], { min: { x: -20, z: -20 }, max: { x: 20, z: 20 } });
  assert.notEqual(nav.comp[nav.cellAt(0, 0)], nav.comp[nav.cellAt(0, -8)], 'wall top is not reachable');
  assert.equal(nav.walkLine(0, -8, 0, 8), false);
  const r = nav.findPath({ x: 0, y: 0, z: -8 }, { x: 0, y: 0, z: 8 });
  assert.ok(r && !r.partial, 'path found');
  const pts = [{ x: 0, z: -8 }, ...r.points];
  assert.ok(pts.some((q) => Math.abs(q.x) > 10), 'goes around the wall end');
  for (let i = 1; i < pts.length; i++) assert.ok(nav.walkLine(pts[i - 1].x, pts[i - 1].z, pts[i].x, pts[i].z), `segment ${i} walkable`);
  assert.ok(r.points.length < 8, `smoothed (${r.points.length} pts)`);
  // cover cells exist next to the wall
  assert.ok(nav.coverCells(0, -2, 3).length > 0);
  // unreachable (enclosed) goal returns a partial / null path without hanging
  const ring = [box(5, 0, 5, 9, 3, 5.4), box(5, 0, 8.6, 9, 3, 9), box(5, 0, 5, 5.4, 3, 9), box(8.6, 0, 5, 9, 3, 9)];
  const nav2 = new NavGrid(ring, { min: { x: -20, z: -20 }, max: { x: 20, z: 20 } });
  const r2 = nav2.findPath({ x: -10, y: 0, z: -10 }, { x: 7, y: 0, z: 7 });
  assert.ok(r2 === null || r2.points.length >= 1);
});

test('enemy walks a path around a wall with moveCapsule', () => {
  const { ctx, state, step } = makeCtx({ colliders: [box(-10, 0, -0.5, 10, 3, 0.5)] });
  ctx.services.ai.spawnEnemy('smg', { x: 0, y: 0, z: -8 }, 0, 'g');
  const e = state.enemies[0];
  e.ai.patrol = false;
  state.player.pos = { x: -38, y: 0, z: -58 }; // far out of sight
  e.state = 'alert'; e.alert = 0.6; e.ai.phase = 'go';
  e.ai.investigate = { x: 0, y: 0, z: 8 };
  e.ai.goal = { x: 0, y: 0, z: 8 }; e.ai.pathReq = true;
  step(60 * 14);
  assert.ok(e.pos.z > 4, `crossed to the far side (z=${e.pos.z.toFixed(2)})`);
});

test('damage intake: armor, headshot kill, stats and events', () => {
  const { ctx, state } = makeCtx();
  const id = ctx.services.ai.spawnEnemy('heavy', { x: 0, y: 0, z: -10 }, 0, 'g');
  const e = state.enemies[0];
  const killed = [];
  ctx.events.on('enemy:killed', (k) => killed.push(k));
  ctx.events.emit('hit', { attackerId: 'player', targetType: 'enemy', targetId: id, damage: 100, headshot: false, weaponId: 'rifle' });
  assert.ok(Math.abs(e.hp - (240 - 65)) < 1e-6, `armor applied (${e.hp})`);
  assert.ok(['combat', 'cover', 'flank'].includes(e.state));
  ctx.events.emit('hit', { attackerId: 'player', targetType: 'enemy', targetId: id, damage: 400, headshot: true, weaponId: 'rifle' });
  assert.equal(e.alive, false);
  assert.equal(e.anim.deathKind, 'headshot');
  assert.equal(state.stats.kills, 1); assert.equal(state.stats.headshots, 1);
  assert.equal(killed.length, 1);
  // explosion falloff + LOS
  const id2 = ctx.services.ai.spawnEnemy('rifleman', { x: 10, y: 0, z: 0 }, 0, 'h');
  const e2 = state.enemies.find((x) => x.id === id2);
  ctx.events.emit('explosion', { position: { x: 13, y: 0, z: 0 }, radius: 7, damage: 160, source: 'player' });
  assert.ok(e2.hp < 100 && e2.hp > 0, `partial blast damage (${e2.hp})`);
});

function fight(seed) {
  const cover = [box(-6, 0, -12, -3, 1.2, -11), box(3, 0, -14, 6, 2.5, -13), box(-1, 0, -20, 1, 2.5, -19)];
  const markers = { sp_yard_1: { x: -4.5, y: 0, z: -16, yaw: 0 }, sp_yard_2: { x: 4.5, y: 0, z: -17, yaw: 0 }, sp_yard_3: { x: 0, y: 0, z: -24, yaw: 0 }, sp_yard_4: { x: 8, y: 0, z: -22, yaw: 0 }, sp_yard_5: { x: -8, y: 0, z: -22, yaw: 0 }, sp_yard_6: { x: 0, y: 0, z: -28, yaw: 0 } };
  const { ctx, state, step, throws } = makeCtx({ seed, colliders: cover, markers });
  ctx.services.ai.spawnGroup('yard', {});
  state.player.pos = { x: 0, y: 0, z: 6 };
  const log = { playerHits: 0, damage: 0, fired: 0, barks: 0 };
  ctx.events.on('hit', (h) => { if (h.targetType === 'player') { log.playerHits++; log.damage += h.damage; } });
  ctx.events.on('weapon:fired', (w) => { if (w.shooter !== 'player') log.fired++; });
  ctx.events.on('bark', () => log.barks++);
  ctx.services.ai.alertAll('yard');
  for (let s = 0; s < 12; s++) {
    step(60);
    // player strafes and shoots back at the first live enemy
    state.player.pos = { x: Math.sin(s) * 4, y: 0, z: 6 };
    state.player.moveSpeed = 3;
    const t = state.enemies.find((e) => e.alive);
    if (t && s % 3 === 2) ctx.events.emit('hit', { attackerId: 'player', targetType: 'enemy', targetId: t.id, damage: 40, headshot: false, weaponId: 'rifle' });
  }
  return { log, throws: throws.length, enemies: JSON.stringify(state.enemies), hash: state.enemies.map((e) => `${e.id}:${e.pos.x.toFixed(3)},${e.pos.z.toFixed(3)}:${e.hp.toFixed(1)}:${e.state}`).join('|') };
}

test('a short fight is deterministic and enemies engage', () => {
  const a = fight(11), b = fight(11);
  assert.equal(a.hash, b.hash);
  assert.equal(a.enemies, b.enemies);
  assert.deepEqual(a.log, b.log);
  assert.ok(a.log.fired > 0, 'enemies fired');
  assert.ok(a.log.barks > 0, 'enemies barked');
  assert.ok(a.log.damage < 100 * 3, `damage is bounded (${a.log.damage})`);
});

test('snapshot/restore mid-fight reproduces the same future', () => {
  const markers = { sp_g_1: { x: -3, y: 0, z: -15, yaw: 0 }, sp_g_2: { x: 3, y: 0, z: -15, yaw: 0 } };
  const cover = [box(-6, 0, -12, -1, 1.2, -11), box(1, 0, -12, 6, 1.2, -11)];
  const h = makeCtx({ seed: 21, colliders: cover, markers });
  h.ctx.services.ai.spawnGroup('g', { alert: true });
  h.state.player.pos = { x: 0, y: 0, z: 5 };
  h.step(120);
  const snap = snapshot(h.state); const rngState = h.ctx.rng.getState();
  h.step(180);
  const after = JSON.stringify(h.state.enemies);
  restore(h.state, snap); h.ctx.rng.setState(rngState);
  h.ai.onCheckpointRestore(h.ctx);
  h.step(180);
  assert.equal(JSON.stringify(h.state.enemies), after);
});

test('stunned enemies do not fire; camping player draws a grenade', () => {
  const markers = { sp_g_1: { x: 0, y: 0, z: -16, yaw: 0 }, sp_g_2: { x: 4, y: 0, z: -16, yaw: 0 } };
  const { ctx, state, step, throws } = makeCtx({ seed: 4, colliders: [box(-4, 0, -2, 4, 2.2, -1.5)], markers, difficulty: 'veteran' });
  ctx.services.ai.spawnGroup('g', { enemyType: 'rifleman', alert: true });
  state.player.pos = { x: 0, y: 0, z: 0 }; state.player.stance = 'crouch';
  for (const e of state.enemies) e.stunnedUntil = state.time.tick + 120;
  let fired = 0; ctx.events.on('weapon:fired', (w) => { if (w.shooter !== 'player') fired++; });
  step(100);
  assert.equal(fired, 0, 'no fire while stunned');
  step(60 * 20);
  assert.ok(throws.length >= 1, 'grenade thrown at a camper');
  const [type, origin, dir, owner] = throws[0];
  assert.equal(type, 'frag'); assert.ok(origin.y > 1); assert.ok(dir.y > 0); assert.ok(owner.startsWith('en'));
});
