// Player controller (A4): movement feel numbers, jump, crouch clearance, step-up, slide,
// look, damage/regen/death, footsteps, noclip. Uses a minimal headless ctx so it does
// not depend on other systems.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventBus } from '../src/core/events.js';
import { createInput } from '../src/core/input.js';
import { createInitialState } from '../src/core/state.js';
import { createWorld, STAND_HEIGHT, PLAYER_RADIUS } from '../src/physics/world.js';
import { createPlayerSystem, MOVE } from '../src/player/playerSystem.js';

const DT = 1 / 60;
const box = (min, max, surface = 'concrete', id) => ({ min: { x: min[0], y: min[1], z: min[2] }, max: { x: max[0], y: max[1], z: max[2] }, surface, id });

function harness({ colliders = [], pos = { x: 0, y: 0, z: 0 }, yaw = 0, settings = {}, ground = 'asphalt' } = {}) {
  const state = createInitialState(1);
  state.mode = 'playing';
  Object.assign(state.settings, settings);
  const events = new EventBus({ historySize: 5000 });
  const input = createInput();
  const world = createWorld();
  world.bindState(state);
  world.addColliders(colliders);
  const ctx = { headless: true, state, events, input, world, services: {}, level: { ground: { material: ground } } };
  const sys = createPlayerSystem();
  sys.init(ctx);
  state.player.pos = { ...pos }; state.player.prevPos = { ...pos }; state.player.yaw = yaw;
  sys.onMissionLoad(ctx, {}, ctx.level);
  const step = (n = 1, each) => { for (let i = 0; i < n; i++) { input.beginTick(); state.time.tick++; sys.update(ctx, DT); each?.(i); } };
  const count = (type) => events.history.filter((e) => e.type === type);
  return { ctx, state, p: state.player, events, input, world, sys, step, count };
}

test('accelerates crisply to walk speed and stops quickly', () => {
  const h = harness();
  h.input.setVirtual('forward', true);
  let t95 = null;
  h.step(60, (i) => { if (t95 === null && h.p.moveSpeed >= 0.95 * MOVE.walk) t95 = (i + 1) * DT; });
  assert.ok(Math.abs(h.p.moveSpeed - 4.2) < 1e-6, `walk ${h.p.moveSpeed}`);
  assert.ok(t95 !== null && t95 <= 0.2, `95% walk speed in ${t95}s`);
  assert.ok(h.p.pos.z < -3, 'moved forward along -Z (yaw 0)');
  h.input.setVirtual('forward', false);
  let tStop = null;
  h.step(30, (i) => { if (tStop === null && h.p.moveSpeed < 0.05) tStop = (i + 1) * DT; });
  assert.ok(tStop !== null && tStop <= 0.17, `stopped in ${tStop}s`);
});

test('sprint 6.6, crouch 2.2, ADS 2.6; no sprint while ADS or crouched', () => {
  const h = harness({ settings: { toggleCrouch: true } });
  h.input.setVirtual('forward', true); h.input.setVirtual('sprint', true);
  h.step(60);
  assert.equal(h.p.sprinting, true); assert.ok(Math.abs(h.p.moveSpeed - 6.6) < 1e-6, `sprint ${h.p.moveSpeed}`);
  h.p.ads = 1; h.step(60);
  assert.equal(h.p.sprinting, false); assert.ok(Math.abs(h.p.moveSpeed - 2.6) < 1e-6, `ads ${h.p.moveSpeed}`);
  h.p.ads = 0; h.input.setVirtual('sprint', false); h.step(30);
  h.input.tapVirtual('crouch'); h.step(60);
  assert.equal(h.p.stance, 'crouch'); assert.equal(h.p.sliding, false);
  h.input.setVirtual('sprint', true); h.step(1); h.input.setVirtual('sprint', false); // sprint press stands up
  assert.equal(h.p.stance, 'stand');
  h.input.tapVirtual('crouch'); h.step(1);
  h.input.setVirtual('sprint', true); h.step(1);
  h.input.tapVirtual('crouch'); h.step(60); // re-crouch while holding sprint
  assert.equal(h.p.stance, 'crouch'); assert.equal(h.p.sprinting, false);
  assert.ok(Math.abs(h.p.moveSpeed - 2.2) < 1e-6, `crouch ${h.p.moveSpeed}`);
  assert.ok(Math.abs(h.p.eyeHeight - MOVE.eyeCrouch) < 0.01, `crouch eye ${h.p.eyeHeight}`);
});

test('jump reaches ~1.0 m, emits jump/land, coyote time and jump buffer work', () => {
  const h = harness();
  h.input.tapVirtual('jump');
  let maxY = 0;
  h.step(60, () => { maxY = Math.max(maxY, h.p.pos.y); });
  assert.ok(maxY > 0.97 && maxY <= 1.001, `jump apex ${maxY}`);
  assert.equal(h.count('player:jump').length, 1);
  const land = h.count('player:land');
  assert.equal(land.length, 1); assert.ok(land[0].payload.fallSpeed > 5, `fallSpeed ${land[0].payload.fallSpeed}`);
  assert.equal(h.p.grounded, true);

  // coyote: run off a 2 m ledge, press jump 4 ticks later -> still jumps
  const c = harness({ colliders: [box([-3, 0, -3], [3, 2, 3])], pos: { x: 0, y: 2, z: 0 } });
  c.input.setVirtual('forward', true);
  let leftAt = -1;
  for (let i = 0; i < 120 && leftAt < 0; i++) { c.step(1); if (!c.p.grounded) leftAt = i; }
  assert.ok(leftAt > 0, 'walked off');
  c.step(4);
  c.input.tapVirtual('jump'); c.step(1);
  assert.equal(c.count('player:jump').length, 1, 'coyote jump');
  // too late: no jump
  const d = harness({ colliders: [box([-3, 0, -3], [3, 2, 3])], pos: { x: 0, y: 2, z: 0 } });
  d.input.setVirtual('forward', true);
  for (let i = 0; i < 120 && d.p.grounded; i++) d.step(1);
  d.step(12); d.input.tapVirtual('jump'); d.step(1);
  assert.equal(d.count('player:jump').length, 0, 'no jump after coyote window');

  // buffer: press jump shortly before landing -> jumps on touchdown
  const b = harness({ pos: { x: 0, y: 1.2, z: 0 } });
  b.p.grounded = false;
  for (let i = 0; i < 60 && b.p.pos.y > 0.25; i++) b.step(1);
  b.input.tapVirtual('jump');
  b.step(20);
  assert.equal(b.count('player:jump').length, 1, 'buffered jump fired');
});

test('crouch clearance: cannot stand under a low ceiling, stands once clear', () => {
  const h = harness({ colliders: [box([-2, 1.4, -6], [2, 3, -1])], settings: { toggleCrouch: true } });
  h.input.tapVirtual('crouch'); h.step(10);
  assert.equal(h.p.stance, 'crouch');
  h.input.setVirtual('forward', true); h.step(90); h.input.setVirtual('forward', false); h.step(10);
  assert.ok(h.p.pos.z < -2 && h.p.pos.z > -5, `under the ceiling z=${h.p.pos.z}`);
  h.input.tapVirtual('crouch'); h.step(20);
  assert.equal(h.p.stance, 'crouch', 'blocked by ceiling');
  assert.ok(h.p.eyeHeight < 1.4, `eye below ceiling ${h.p.eyeHeight}`);
  h.input.tapVirtual('jump'); h.step(5);
  assert.equal(h.count('player:jump').length, 0, 'no jump into the ceiling');
  h.input.setVirtual('forward', true); h.step(120);
  assert.ok(h.p.pos.z < -6.4);
  assert.equal(h.p.stance, 'stand', 'auto-stands once clear');
  assert.ok(h.count('player:stance').length >= 2);
  // standing player cannot walk into the low gap
  const s = harness({ colliders: [box([-2, 1.4, -6], [2, 3, -1])] });
  s.input.setVirtual('forward', true); s.step(90);
  assert.ok(s.p.pos.z >= -1 + PLAYER_RADIUS - 1e-3, `blocked standing z=${s.p.pos.z}`);
});

test('step-up stairs smoothly, blocked by tall boxes', () => {
  const stairs = [];
  for (let i = 0; i < 5; i++) stairs.push(box([-2, 0, -2 - (i + 1) * 0.6], [2, 0.3 * (i + 1), -2 - i * 0.6], 'wood'));
  const h = harness({ colliders: [...stairs, box([-2, 0, -14], [2, 1.5, -5])] });
  h.input.setVirtual('forward', true);
  let maxEyeJump = 0, prevEye = h.p.pos.y + h.p.eyeHeight;
  h.step(120, () => { const e = h.p.pos.y + h.p.eyeHeight; maxEyeJump = Math.max(maxEyeJump, Math.abs(e - prevEye)); prevEye = e; });
  assert.ok(Math.abs(h.p.pos.y - 1.5) < 1e-9, `top of stairs y=${h.p.pos.y}`);
  assert.equal(h.count('player:land').length, 0, 'no landing spam on stairs');
  assert.ok(maxEyeJump < 0.2, `camera smoothed over steps (max ${maxEyeJump.toFixed(3)} m/tick)`);
  const t = harness({ colliders: [box([-2, 0, -3], [2, 0.8, -2])] });
  t.input.setVirtual('forward', true); t.step(60);
  assert.equal(t.p.pos.y, 0); assert.ok(t.p.pos.z >= -2 + PLAYER_RADIUS - 1e-3);
});

test('slide: sprint + crouch gives a burst that decays, with events', () => {
  const h = harness({ settings: { toggleCrouch: true } });
  h.input.setVirtual('forward', true); h.input.setVirtual('sprint', true);
  h.step(60);
  h.input.tapVirtual('crouch'); h.step(1);
  assert.equal(h.p.sliding, true); assert.equal(h.p.stance, 'crouch');
  assert.ok(h.p.moveSpeed > 7.5, `slide burst ${h.p.moveSpeed}`);
  assert.equal(h.count('player:slide:start').length, 1);
  h.step(90);
  assert.equal(h.p.sliding, false); assert.equal(h.count('player:slide:end').length, 1);
  assert.equal(h.p.stance, 'crouch', 'ends in crouch');
  assert.ok(h.p.moveSpeed <= MOVE.crouch + 1e-6);
});

test('mouse look: sensitivity, ADS scale, invertY and pitch clamp', () => {
  const h = harness({ settings: { sensitivity: 1.5, adsSensitivity: 0.5 } });
  h.input.injectLook(100, 0); h.step(1);
  assert.ok(Math.abs(h.p.yaw - -100 * 1.5 * 0.0022) < 1e-12);
  h.p.ads = 1; h.input.injectLook(0, 10); h.step(1);
  assert.ok(Math.abs(h.p.pitch - -10 * 1.5 * 0.5 * 0.0022) < 1e-12);
  h.state.settings.invertY = true; h.p.ads = 0;
  h.input.injectLook(0, 100000); h.step(1);
  assert.equal(h.p.pitch, 1.5);
});

test('damage: difficulty, armor first, god, regen after 4.5 s, death once', () => {
  const h = harness({ settings: { difficulty: 'veteran' } });
  h.state.enemies.push({ id: 'e9', alive: true, pos: { x: 10, y: 0, z: 0 } });
  h.p.armor = 10;
  h.events.emit('hit', { attackerId: 'e9', targetType: 'player', damage: 10 });
  assert.ok(Math.abs(h.p.hp - (100 - (22 - 10))) < 1e-9, `hp ${h.p.hp}`);
  assert.equal(h.p.armor, 0);
  const dmg = h.count('player:damaged')[0].payload;
  assert.ok(Math.abs(dmg.amount - 22) < 1e-9); assert.ok(dmg.fromDir.x > 0.9, 'fromDir points at shooter'); assert.equal(dmg.source, 'e9');
  h.events.emit('hit', { attackerId: 'e9', targetType: 'enemy', damage: 50 });
  assert.ok(Math.abs(h.p.hp - 88) < 1e-9, 'ignores non-player hits');
  h.step(Math.round(4.0 / DT));
  assert.ok(h.p.hp < 100, 'no regen before delay');
  h.step(Math.round(1.0 / DT));
  assert.equal(h.p.hp, 100, 'regenerated to max');
  h.state.debug.god = true;
  h.events.emit('hit', { targetType: 'player', damage: 500 });
  assert.equal(h.p.hp, 100);
  h.state.debug.god = false;
  h.state.settings.difficulty = 'recruit';
  h.events.emit('hit', { targetType: 'player', damage: 100 });
  assert.equal(h.p.hp, 50);
  h.events.emit('hit', { targetType: 'player', damage: 500 });
  h.events.emit('hit', { targetType: 'player', damage: 500 });
  h.events.emit('explosion', { position: { ...h.p.pos }, radius: 5, damage: 200 });
  assert.equal(h.p.alive, false); assert.equal(h.p.hp, 0);
  assert.equal(h.count('player:died').length, 1, 'died exactly once');
});

test('explosions fall off with distance and are blocked by cover', () => {
  const h = harness({ colliders: [box([-3, 0, -3], [3, 4, -2.5])] });
  h.events.emit('explosion', { position: { x: 0, y: 0.1, z: -5 }, radius: 6, damage: 100, source: 'frag' });
  assert.equal(h.p.hp, 100, 'wall blocks the blast');
  h.events.emit('explosion', { position: { x: 5, y: 0.1, z: 0 }, radius: 6, damage: 100, source: 'frag' });
  const near = 100 - h.p.hp;
  assert.ok(near > 5 && near < 60, `partial damage ${near}`);
  h.p.hp = 100;
  h.events.emit('explosion', { position: { x: 1, y: 0.1, z: 0 }, radius: 6, damage: 100, source: 'frag' });
  assert.ok(100 - h.p.hp > near, 'closer hurts more');
  h.p.hp = 100;
  h.events.emit('explosion', { position: { x: 20, y: 0.1, z: 0 }, radius: 6, damage: 100 });
  assert.equal(h.p.hp, 100, 'out of radius');
});

test('footsteps by distance with the surface under foot', () => {
  const h = harness({ colliders: [box([-3, 0, -40], [3, 0.2, -10], 'plywood')], ground: 'grass' });
  h.input.setVirtual('forward', true);
  h.step(150);
  const steps = h.count('player:footstep').map((e) => e.payload);
  assert.ok(steps.length >= 6, `steps ${steps.length}`);
  assert.ok(steps.some((s) => s.surface === 'grass') && steps.some((s) => s.surface === 'wood'), JSON.stringify([...new Set(steps.map((s) => s.surface))]));
  assert.ok(steps.every((s) => s.sprinting === false && s.crouched === false));
  const dist = -h.p.pos.z;
  assert.ok(Math.abs(steps.length - dist / MOVE.stride.walk) <= 1.5, `stride cadence ${steps.length} over ${dist.toFixed(1)} m`);
});

test('wall sliding keeps tangential speed; noclip flies through walls', () => {
  const h = harness({ colliders: [box([-20, 0, -2], [20, 3, -1])], yaw: Math.PI / 4 }); // looking -Z/-X diagonal
  h.input.setVirtual('forward', true); h.step(90);
  assert.ok(h.p.pos.z >= -1 + PLAYER_RADIUS - 1e-3);
  assert.ok(h.p.moveSpeed > 2.5 && h.p.moveSpeed < 3.2, `sliding along wall at ${h.p.moveSpeed}`);
  h.state.debug.noclip = true; h.p.yaw = 0;
  h.step(60);
  assert.ok(h.p.pos.z < -3, `noclip passed the wall z=${h.p.pos.z}`);
  h.input.setVirtual('forward', false); h.input.setVirtual('jump', true); h.step(30);
  assert.ok(h.p.pos.y > 1, 'noclip flies up');
});

test('controller state is JSON and snapshot-deterministic', () => {
  const run = () => {
    const h = harness({ colliders: [box([-2, 0, -6], [2, 0.4, -4])] });
    h.input.setVirtual('forward', true); h.input.setVirtual('sprint', true);
    h.step(40); h.input.tapVirtual('jump'); h.step(40); h.input.injectLook(50, 20); h.step(30);
    return JSON.stringify(h.p);
  };
  assert.equal(run(), run());
  assert.ok(STAND_HEIGHT > MOVE.eyeStand);
});
