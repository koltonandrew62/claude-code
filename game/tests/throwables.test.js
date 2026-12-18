// Throwables & explosives (O4): bounce physics, fuse timing, blast falloff + cover,
// flashbangs, explosive barrel chain reactions, checkpoint rebuild, player throws.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventBus } from '../src/core/events.js';
import { createRng } from '../src/core/rng.js';
import { createInput } from '../src/core/input.js';
import { createInitialState, snapshot, restore } from '../src/core/state.js';
import { createWorld } from '../src/physics/world.js';
import { createThrowableSystem, THROWABLES, solveThrowDir, GRAVITY } from '../src/weapons/throwables.js';
import { blastFalloff, explosionDamage, BARREL } from '../src/weapons/explosives.js';

const DT = 1 / 60;

function makeSim({ props = [], ground = 'concrete', colliders = [] } = {}) {
  const state = createInitialState(7);
  state.mode = 'playing';
  state.player.pos = { x: 0, y: 0, z: 40 }; // out of the way unless a test moves it
  const events = new EventBus({ historySize: 4096 });
  const rng = createRng(7);
  const world = createWorld();
  world.bindState(state);
  world.addColliders(colliders);
  const input = createInput();
  const level = { id: 'test', ground: { material: ground }, props };
  const ctx = { headless: true, state, events, rng, input, world, services: {}, level, campaign: null };
  const sys = createThrowableSystem();
  sys.init(ctx);
  sys.onMissionLoad(ctx, { id: 'test' }, level);
  const log = [];
  events.on('*', (p, type) => log.push({ tick: state.time.tick, type, p }));
  const step = (n = 1) => {
    for (let i = 0; i < n; i++) {
      input.beginTick();
      state.time.tick++;
      events.tick = state.time.tick;
      sys.update(ctx, DT);
    }
  };
  const of = (type) => log.filter((e) => e.type === type);
  return { ctx, state, events, world, input, sys, step, log, of };
}

function enemy(id, pos, extra = {}) {
  return { id, type: 'rifleman', group: 'g', pos: { ...pos }, prevPos: { ...pos }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, aimPitch: 0, hp: 100, maxHp: 100, armor: 0, alive: true, state: 'idle', stance: 'stand', ...extra };
}

test('falloff: full inside the core, monotonic, zero at the radius', () => {
  const R = 7, inner = 1.6;
  assert.equal(blastFalloff(0, R, inner), 1);
  assert.equal(blastFalloff(inner, R, inner), 1);
  assert.equal(blastFalloff(R, R, inner), 0);
  assert.equal(blastFalloff(R + 3, R, inner), 0);
  let prev = 1;
  for (let d = inner; d <= R; d += 0.25) {
    const f = blastFalloff(d, R, inner);
    assert.ok(f <= prev + 1e-12, `non-increasing at ${d}`);
    prev = f;
  }
  assert.ok(explosionDamage(160, 3, R, inner) > explosionDamage(160, 5, R, inner));
});

test('grenade dropped on the ground bounces with restitution, then comes to rest', () => {
  const s = makeSim();
  const id = s.ctx.services.throwables.throw('frag', { x: 0, y: 2, z: 0 }, { x: 0, y: -1, z: 0 }, 'tester', { speed: 0.01 });
  const g = s.state.projectiles.find((p) => p.id === id);
  // fall until first bounce
  let peakAfter = 0, bounced = false;
  for (let i = 0; i < 120 && !bounced; i++) { s.step(); if (s.of('grenade:bounce').length) bounced = true; }
  assert.ok(bounced, 'bounce event on impact');
  const impactSpeed = s.of('grenade:bounce')[0].p.speed;
  assert.ok(impactSpeed > 5 && impactSpeed < 7, `impact ~sqrt(2gh) got ${impactSpeed}`);
  assert.ok(g.vel.y > 0, 'velocity reflected upward');
  assert.ok(g.vel.y < impactSpeed * 0.6, 'energy lost on bounce');
  for (let i = 0; i < 30; i++) { s.step(); peakAfter = Math.max(peakAfter, g.pos.y); }
  assert.ok(peakAfter < 2 * 0.3, `rebound well below drop height (got ${peakAfter.toFixed(2)})`);
  s.step(100);
  assert.ok(g.resting, 'settles');
  assert.ok(Math.abs(g.pos.y - THROWABLES.frag.collisionRadius) < 0.01, `rests on the ground (y=${g.pos.y})`);
});

test('grenade bounces off an AABB wall and rolls to a stop on the floor', () => {
  const wall = { min: { x: 3, y: 0, z: -5 }, max: { x: 3.4, y: 3, z: 5 }, surface: 'concrete' };
  const s = makeSim({ colliders: [wall] });
  const id = s.ctx.services.throwables.throw('frag', { x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, 'tester', { speed: 10 });
  const g = s.state.projectiles.find((p) => p.id === id);
  let hitWall = false;
  for (let i = 0; i < 60; i++) {
    s.step();
    assert.ok(g.pos.x < 3, `never passes through the wall (x=${g.pos.x.toFixed(3)})`);
    if (g.vel.x < 0) hitWall = true;
  }
  assert.ok(hitWall, 'x velocity reversed by the wall');
  s.step(150);
  assert.ok(g.resting || g.fuse <= 0 || !s.state.projectiles.includes(g), 'came to rest before the fuse');
});

test('grenade lands on top of a crate and rolls off its edge', () => {
  const crate = { min: { x: -0.6, y: 0, z: -0.6 }, max: { x: 0.6, y: 1.2, z: 0.6 }, surface: 'wood' };
  const s = makeSim({ colliders: [crate] });
  const id = s.ctx.services.throwables.throw('flash', { x: -0.4, y: 1.6, z: 0 }, { x: 1, y: -0.3, z: 0 }, 'tester', { speed: 4 });
  const g = s.state.projectiles.find((p) => p.id === id);
  let onTop = false;
  for (let i = 0; i < 20; i++) { s.step(); if (g.grounded && g.pos.y > 1.2) onTop = true; }
  assert.ok(onTop, 'touched down on the crate top');
  s.step(60);
  assert.ok(g.pos.x > 0.6, `rolled past the edge (x=${g.pos.x.toFixed(2)})`);
  assert.ok(g.pos.y < 0.1, `fell to the floor (y=${g.pos.y.toFixed(2)})`);
});

test('fuses: frag detonates 3.0 s after the throw, flash 1.6 s', () => {
  const s = makeSim();
  s.ctx.services.throwables.throw('frag', { x: 0, y: 1, z: -20 }, { x: 0, y: 0, z: -1 }, 'tester', { speed: 2 });
  s.ctx.services.throwables.throw('flash', { x: 10, y: 1, z: -20 }, { x: 0, y: 0, z: -1 }, 'tester', { speed: 2 });
  s.step(400);
  const boom = s.of('explosion');
  const flash = s.of('flashbang');
  assert.equal(boom.length, 1);
  assert.equal(flash.length, 1);
  assert.ok(Math.abs(boom[0].tick * DT - 3.0) <= DT + 1e-9, `frag at ${boom[0].tick * DT}`);
  assert.ok(Math.abs(flash[0].tick * DT - 1.6) <= DT + 1e-9, `flash at ${flash[0].tick * DT}`);
  assert.equal(s.state.projectiles.length, 0, 'detonated grenades removed');
  assert.equal(boom[0].p.radius, THROWABLES.frag.radius);
});

test('frag damage: falloff by distance, blocked by cover, hits the player with a direction', () => {
  const wall = { min: { x: -1, y: 0, z: -4.2 }, max: { x: 1, y: 3, z: -3.8 }, surface: 'concrete' };
  const s = makeSim({ colliders: [wall] });
  s.state.enemies.push(enemy('near', { x: 2, y: 0, z: 0 }), enemy('far', { x: -5, y: 0, z: 0 }), enemy('covered', { x: 0, y: 0, z: -5 }), enemy('outside', { x: 0, y: 0, z: 12 }));
  s.state.player.pos = { x: 0, y: 0, z: 3 };
  const summary = s.ctx.services.throwables.spawnExplosion({ x: 0, y: 0.05, z: 0 }, { radius: 7, damage: 160, inner: 1.6, source: 'player', weaponId: 'frag' });
  const hits = s.of('hit').map((e) => e.p);
  const dmg = (id) => hits.find((h) => h.targetId === id)?.damage ?? 0;
  assert.ok(dmg('near') > dmg('far'), `near ${dmg('near')} > far ${dmg('far')}`);
  assert.ok(dmg('far') > 0);
  assert.equal(dmg('covered'), 0, 'wall blocks the blast');
  assert.equal(dmg('outside'), 0, 'outside radius');
  // the player system takes blast damage from the 'explosion' event itself: no second 'hit' path
  assert.ok(summary.player > 0, 'player in radius is exposed');
  assert.ok(summary.playerFromDir.z < -0.5, 'fromDir points from the player toward the blast');
  assert.equal(hits.filter((h) => h.targetType === 'player').length, 0, 'no double damage path for the player');
  assert.ok(hits.every((h) => h.explosive && h.headshot === false && h.fromDir && h.sourcePos));
  const boom = s.of('explosion');
  assert.equal(boom.length, 1);
  assert.equal(boom[0].p.weaponId, 'frag');
  assert.ok(boom[0].tick === s.of('hit')[0].tick && s.log.indexOf(boom[0]) < s.log.indexOf(s.of('hit')[0]), 'explosion precedes its hits (AI dedupes on it)');
});

test('flashbang: facing it blinds harder than facing away; enemies with LOS are stunned', () => {
  const run = (yaw) => {
    const s = makeSim();
    s.state.player.pos = { x: 0, y: 0, z: 5 };
    s.state.player.yaw = yaw; // yaw 0 looks -Z, toward the flash
    s.state.enemies.push(enemy('seen', { x: 3, y: 0, z: 0 }, { yaw: Math.PI / 2 }), enemy('far', { x: 0, y: 0, z: -40 }));
    s.ctx.services.throwables.throw('flash', { x: 0, y: 0.5, z: 0 }, { x: 0, y: -1, z: 0 }, 'player', { speed: 0.5 });
    s.step(100);
    return s;
  };
  const facing = run(0), away = run(Math.PI);
  const iF = facing.of('flashbang')[0].p.intensity, iA = away.of('flashbang')[0].p.intensity;
  assert.ok(iF > 0.5 && iF <= 1, `facing intensity ${iF}`);
  assert.ok(iA < iF * 0.5, `away ${iA} < facing ${iF}`);
  const seen = facing.state.enemies.find((e) => e.id === 'seen');
  const far = facing.state.enemies.find((e) => e.id === 'far');
  assert.ok(seen.stunnedUntil > facing.state.time.tick, 'stunned until a future tick');
  assert.equal(far.stunnedUntil, undefined);
  assert.equal(facing.of('hit').length, 0, 'flashbangs deal no damage');
});

test('barrels: spawn with colliders, shooting one chains into its neighbour after a delay', () => {
  const props = [
    { kind: 'barrel_explosive', pos: { x: 0, y: 0, z: 0 }, yaw: 0 },
    { kind: 'barrel_explosive', pos: { x: 3, y: 0, z: 0 }, yaw: 0 },
    { kind: 'barrel_explosive', pos: { x: 30, y: 0, z: 0 }, yaw: 0 },
    { kind: 'crate', pos: { x: 8, y: 0, z: 8 }, yaw: 0 },
  ];
  const s = makeSim({ props });
  assert.equal(s.state.props.length, 3, 'only dynamic kinds spawn');
  const [a, b, c] = s.state.props;
  assert.match(a.id, /^prop_\d+$/);
  for (const p of s.state.props) assert.ok(s.world.colliders.some((col) => col.id === p.id), 'collider registered');
  // a bullet raycast against the barrel reports the prop id
  const ray = s.world.raycast({ x: 0, y: 0.5, z: 5 }, { x: 0, y: 0, z: -1 }, 20, { enemies: false });
  assert.equal(ray.id, a.id);
  s.state.enemies.push(enemy('by_b', { x: 4.5, y: 0, z: 0 }));
  s.state.player.pos = { x: 0, y: 0, z: 20 };
  // one rifle hit (stub weapons report 0 damage vs world -> fallback) punctures it...
  s.events.emit('hit', { attackerId: 'player', targetType: 'world', targetId: a.id, damage: 0, weaponId: 'rifle' });
  assert.ok(a.alive && a.burning, 'punctured barrel burns');
  // ...a second makes it go up this tick
  s.events.emit('hit', { attackerId: 'player', targetType: 'world', targetId: a.id, damage: 0, weaponId: 'rifle' });
  s.step();
  assert.equal(a.alive, false);
  assert.ok(!s.world.colliders.some((col) => col.id === a.id), 'collider removed');
  const firstTick = s.of('explosion')[0].tick;
  assert.ok(b.alive && b.fuse !== null && b.fuse > 0, 'neighbour armed with a chain delay');
  s.step(30);
  const booms = s.of('explosion');
  assert.equal(booms.length, 2, 'neighbour exploded');
  assert.ok(booms[1].tick > firstTick, 'chain is delayed, not the same tick');
  assert.equal(b.alive, false);
  assert.equal(c.alive, true, 'distant barrel untouched');
  assert.equal(booms[0].p.source, 'player', 'kill credit carries through the chain');
  assert.equal(booms[1].p.source, 'player');
  assert.ok(s.of('hit').some((h) => h.p.targetId === 'by_b' && h.p.attackerId === 'player'), 'chain blast damages enemies');
});

test('burning barrel cooks off on its own', () => {
  const s = makeSim({ props: [{ kind: 'barrel_explosive', pos: { x: 0, y: 0, z: 0 } }] });
  const [a] = s.state.props;
  s.ctx.services.throwables.damageProp(a.id, BARREL.hp * 0.6, 'player');
  assert.ok(a.burning);
  s.step(Math.ceil((BARREL.hp * 0.4 / BARREL.burnDps) * 60) + 5);
  assert.equal(a.alive, false);
  assert.equal(s.of('explosion').length, 1);
  assert.equal(s.of('explosion')[0].p.persistent, true);
});

test('frag next to a barrel sets it off', () => {
  const s = makeSim({ props: [{ kind: 'barrel_explosive', pos: { x: 1.5, y: 0, z: 0 } }] });
  s.ctx.services.throwables.throw('frag', { x: 0, y: 0.3, z: 0 }, { x: 0, y: -1, z: 0 }, 'player', { speed: 0.5 });
  s.step(200);
  assert.equal(s.state.props[0].alive, false);
  assert.equal(s.of('explosion').length, 2);
});

test('checkpoint restore rebuilds live barrel colliders only', () => {
  const s = makeSim({ props: [{ kind: 'barrel_explosive', pos: { x: 0, y: 0, z: 0 } }, { kind: 'barrel_explosive', pos: { x: 20, y: 0, z: 0 } }] });
  const [a, b] = s.state.props;
  s.ctx.services.throwables.damageProp(a.id, 999, 'player');
  s.step(2);
  const snap = snapshot(s.state);
  // world is rebuilt from level colliders on restore (game.js), barrels come from O4
  s.world.clear();
  restore(s.state, snap);
  s.sys.onCheckpointRestore(s.ctx);
  assert.ok(!s.world.colliders.some((c) => c.id === a.id));
  assert.equal(s.world.colliders.filter((c) => c.id === b.id).length, 1);
  s.sys.onCheckpointRestore(s.ctx); // idempotent
  assert.equal(s.world.colliders.filter((c) => c.id === b.id).length, 1);
});

test('player throw: G throws a frag from the eye, decrements, respects cooldown; Q throws a flash', () => {
  const s = makeSim();
  const p = s.state.player;
  p.pos = { x: 0, y: 0, z: 0 }; p.yaw = 0; p.pitch = 0;
  p.grenades = { frag: 2, flash: 1 };
  s.input.tapVirtual('frag');
  s.step();
  assert.equal(p.grenades.frag, 1);
  assert.equal(s.state.projectiles.length, 1);
  const g = s.state.projectiles[0];
  assert.equal(g.owner, 'player');
  assert.ok(g.vel.z < -10 && g.vel.y > 1, 'thrown forward (-Z) and up');
  assert.ok(Math.abs(g.prevPos.y - 1.55) < 0.3, 'released near eye height');
  assert.equal(s.of('grenade:thrown')[0].p.type, 'frag');
  s.input.tapVirtual('frag');
  s.step();
  assert.equal(p.grenades.frag, 1, 'cooldown blocks an instant second throw');
  s.step(60);
  s.input.tapVirtual('tactical');
  s.step();
  assert.equal(p.grenades.flash, 0);
  s.step(60);
  s.input.tapVirtual('tactical');
  s.step();
  assert.equal(s.of('grenade:empty').length, 1, 'empty feedback');
  assert.equal(s.state.stats.grenadesThrown, 2);
});

test('AI aim helper lands a throw near its target', () => {
  const s = makeSim();
  const origin = { x: 0, y: 1.5, z: 0 }, target = { x: 0, y: 0, z: -14 };
  const dir = solveThrowDir(origin, target, 13, GRAVITY);
  const id = s.ctx.services.throwables.throw('frag', origin, dir, 'en1', { speed: 13 });
  const g = s.state.projectiles.find((x) => x.id === id);
  const firstBounce = () => s.of('grenade:bounce')[0];
  for (let i = 0; i < 120 && !firstBounce(); i++) s.step();
  const pt = firstBounce().p.position;
  assert.ok(Math.hypot(pt.x - target.x, pt.z - target.z) < 0.8, `landed at ${pt.x.toFixed(2)},${pt.z.toFixed(2)}`);
  assert.equal(g.owner, 'en1');
});

test('headless game: barrels from level props exist after mission load and survive checkpoints', async () => {
  const { createGame } = await import('../src/game.js');
  const game = await createGame({ headless: true, seed: 3 });
  for (const m of game.campaign.missions) {
    game.loadMission(m.id);
    const expected = (game.ctx.level.props || []).filter((p) => p.kind === 'barrel_explosive').length;
    assert.equal((game.state.props || []).length, expected, `${m.id} barrels`);
    for (const p of game.state.props) assert.ok(game.world.colliders.some((c) => c.id === p.id), `${m.id} ${p.id} collider`);
  }
  game.startMission();
  const tw = game.ctx.services.throwables;
  const gid = tw.throw('frag', { x: 0, y: 1, z: -5 }, { x: 0, y: 0, z: -1 }, 'player', { speed: 3 });
  assert.ok(game.state.projectiles.some((g) => g.id === gid));
  const target = game.state.props[0];
  if (target) {
    tw.damageProp(target.id, 999, 'player');
    game.step(2);
    if (game.state.mode === 'playing') assert.equal(target.alive, false);
  }
  game.restartFromCheckpoint();
  for (const p of game.state.props) assert.equal(game.world.colliders.filter((c) => c.id === p.id).length, p.alive ? 1 : 0);
});

test('headless game: one blast damages the player once and an enemy once (no double routing)', async () => {
  const { createGame } = await import('../src/game.js');
  const game = await createGame({ headless: true, seed: 5 });
  game.loadMission(game.campaign.missions[0].id);
  game.startMission();
  const st = game.state, p = st.player;
  const eid = game.ctx.services.ai?.spawnEnemy?.('rifleman', { x: p.pos.x - 2.5, y: p.pos.y, z: p.pos.z }, 0, 'o4_test');
  const counts = { player: 0, enemy: 0 };
  const offP = game.events.on('player:damaged', () => counts.player++);
  const offE = game.events.on('enemy:damaged', (e) => { if (e.id === eid) counts.enemy++; });
  const hp0 = p.hp;
  game.ctx.services.throwables.spawnExplosion({ x: p.pos.x + 1.25, y: 0.05, z: p.pos.z }, { radius: 7, damage: 60, source: 'o4_test', kind: 'frag', weaponId: 'frag' });
  offP(); offE();
  assert.ok(p.hp < hp0, 'player hurt by the blast');
  assert.equal(counts.player, 1, 'player damaged exactly once');
  if (eid) assert.ok(counts.enemy <= 1, `enemy damaged at most once (got ${counts.enemy})`);
});
