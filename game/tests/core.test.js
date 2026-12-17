import test from 'node:test';
import assert from 'node:assert/strict';
import { EventBus } from '../src/core/events.js';
import { createRng } from '../src/core/rng.js';
import { createInitialState, snapshot, restore, hashState, diffState } from '../src/core/state.js';
import { createWorld } from '../src/physics/world.js';
import { createLoop } from '../src/core/loop.js';

test('event bus delivers, records history and isolates listener errors', () => {
  const bus = new EventBus();
  const got = [];
  bus.on('x', () => { throw new Error('boom'); });
  bus.on('x', (p) => got.push(p.v));
  const origError = console.error; console.error = () => {};
  bus.emit('x', { v: 1 });
  console.error = origError;
  assert.deepEqual(got, [1]);
  assert.equal(bus.counts.x, 1);
  assert.equal(bus.history.at(-1).type, 'x');
});

test('rng is deterministic per seed', () => {
  const a = createRng(42), b = createRng(42);
  for (let i = 0; i < 100; i++) assert.equal(a.next(), b.next());
});

test('state snapshot/restore round-trips and keeps identity', () => {
  const s = createInitialState(7);
  const snap = snapshot(s);
  s.player.hp = 5; s.enemies.push({ id: 'x' });
  const ref = s;
  restore(s, snap);
  assert.equal(ref, s);
  assert.equal(s.player.hp, 100);
  assert.equal(s.enemies.length, 0);
  assert.equal(hashState(s), hashState(snapshot(s)));
  assert.ok(diffState(snap, { ...snap, mode: 'playing' }).includes('mode'));
});

test('world raycast hits boxes and enemy heads', () => {
  const w = createWorld();
  const s = createInitialState();
  w.bindState(s);
  w.addCollider({ min: { x: -1, y: 0, z: -11 }, max: { x: 1, y: 3, z: -10 }, surface: 'concrete' });
  const r = w.raycast({ x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: -1 }, 100);
  assert.ok(r.hit); assert.equal(r.type, 'world'); assert.ok(Math.abs(r.distance - 10) < 1e-6);
  s.enemies.push({ id: 'e1', alive: true, pos: { x: 0, y: 0, z: -5 }, stance: 'stand' });
  const h = w.raycast({ x: 0, y: 1.63, z: 0 }, { x: 0, y: 0, z: -1 }, 100);
  assert.equal(h.type, 'enemy'); assert.equal(h.headshot, true);
});

test('loop.step advances fixed ticks synchronously', () => {
  let n = 0;
  const loop = createLoop({ update: () => n++, render: () => {} });
  loop.step(10);
  assert.equal(n, 10);
});
