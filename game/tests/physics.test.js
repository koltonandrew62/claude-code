// Physics world (A4): broadphase correctness vs brute force, capsule movement robustness.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, rayAABB, PLAYER_RADIUS, STAND_HEIGHT, STEP_HEIGHT, normalizeSurface } from '../src/physics/world.js';
import { createInitialState } from '../src/core/state.js';

// small deterministic PRNG for test data
function prng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const box = (min, max, extra = {}) => ({ min: { x: min[0], y: min[1], z: min[2] }, max: { x: max[0], y: max[1], z: max[2] }, surface: 'concrete', ...extra });

function randomWorld(n, seed = 7) {
  const r = prng(seed);
  const w = createWorld();
  const list = [];
  for (let i = 0; i < n; i++) {
    const x = (r() - 0.5) * 400, z = (r() - 0.5) * 400, y = r() * 6;
    const sx = 0.2 + r() * (r() < 0.05 ? 60 : 6), sz = 0.2 + r() * (r() < 0.05 ? 60 : 6), sy = 0.2 + r() * 8;
    list.push(box([x, y, z], [x + sx, y + sy, z + sz], { id: 'c' + i }));
  }
  list.push(box([-300, -1, -300], [300, 0, 300], { id: 'slab', surface: 'asphalt' })); // huge: "big" list
  w.addColliders(list);
  return { w, list, r };
}
function bruteRay(list, o, d, maxDist) {
  let best = maxDist, id = null;
  for (const c of list) { const h = rayAABB(o, d, c, best); if (h && h.t < best) { best = h.t; id = c.id; } }
  return { t: best, id };
}

test('broadphase raycast matches brute force on 3000+ random AABBs', () => {
  const { w, list, r } = randomWorld(3000);
  let hits = 0;
  for (let i = 0; i < 3000; i++) {
    const o = { x: (r() - 0.5) * 420, y: 0.5 + r() * 15, z: (r() - 0.5) * 420 };
    let d = { x: r() - 0.5, y: (r() - 0.5) * (i % 4 === 0 ? 2 : 0.3), z: r() - 0.5 };
    if (i % 50 === 0) d = { x: 0, y: -1, z: 0 };
    if (i % 51 === 0) d = { x: 1, y: 0, z: 0 };
    const l = Math.hypot(d.x, d.y, d.z); d = { x: d.x / l, y: d.y / l, z: d.z / l };
    const maxDist = i % 3 === 0 ? 1000 : 80;
    const got = w.raycast(o, d, maxDist, { enemies: false, ground: false });
    const exp = bruteRay(list, o, d, maxDist);
    if (exp.id) {
      hits++;
      assert.ok(got.hit, `ray ${i} should hit ${exp.id}`);
      assert.ok(Math.abs(got.distance - exp.t) < 1e-6, `ray ${i}: ${got.distance} vs ${exp.t}`);
    } else assert.equal(got.hit, false, `ray ${i} should miss`);
  }
  assert.ok(hits > 500, 'test rays actually hit things');
});

test('broadphase overlap queries match brute force', () => {
  const { w, list, r } = randomWorld(3000, 11);
  for (let i = 0; i < 500; i++) {
    const c = { x: (r() - 0.5) * 400, y: r() * 10, z: (r() - 0.5) * 400 }, rad = 0.2 + r() * 6;
    const got = new Set(w.overlapSphere(c, rad).map((b) => b.id));
    const exp = new Set(list.filter((b) => {
      const qx = Math.min(Math.max(c.x, b.min.x), b.max.x), qy = Math.min(Math.max(c.y, b.min.y), b.max.y), qz = Math.min(Math.max(c.z, b.min.z), b.max.z);
      return (c.x - qx) ** 2 + (c.y - qy) ** 2 + (c.z - qz) ** 2 < rad * rad;
    }).map((b) => b.id));
    assert.deepEqual([...got].sort(), [...exp].sort());
    const gh = w.groundHeight(c.x, c.z, c.y);
    let eh = 0;
    for (const b of list) if (c.x >= b.min.x && c.x <= b.max.x && c.z >= b.min.z && c.z <= b.max.z && b.max.y <= c.y + 0.01 && b.max.y > eh) eh = b.max.y;
    assert.equal(gh, eh);
  }
});

test('broadphase is fast with 3000+ AABBs', () => {
  const { w, r } = randomWorld(3500, 3);
  const t0 = performance.now();
  w.markDirty(); w.stats(); // force a rebuild
  const tBuild = performance.now() - t0;
  const t1 = performance.now();
  for (let i = 0; i < 20000; i++) {
    const a = r() * Math.PI * 2;
    w.raycast({ x: (r() - 0.5) * 300, y: 1.6, z: (r() - 0.5) * 300 }, { x: Math.cos(a), y: 0, z: Math.sin(a) }, 120, { enemies: false });
  }
  const tRays = performance.now() - t1;
  const t2 = performance.now();
  for (let i = 0; i < 5000; i++) w.moveCapsule({ x: (r() - 0.5) * 300, y: 0, z: (r() - 0.5) * 300 }, PLAYER_RADIUS, STAND_HEIGHT, { x: 0.1, y: -0.01, z: 0.07 });
  const tMove = performance.now() - t2;
  assert.ok(tBuild < 200, `rebuild ${tBuild.toFixed(1)} ms`);
  assert.ok(tRays < 1500, `20k rays ${tRays.toFixed(1)} ms`);
  assert.ok(tMove < 1500, `5k moves ${tMove.toFixed(1)} ms`);
});

test('broadphase tracks clear/add/remove and direct pushes', () => {
  const w = createWorld();
  const o = { x: 0, y: 1, z: 0 }, d = { x: 0, y: 0, z: -1 };
  w.addCollider(box([-1, 0, -6], [1, 3, -5], { id: 'a' }));
  assert.ok(Math.abs(w.raycast(o, d, 100).distance - 5) < 1e-9);
  w.addCollider(box([-1, 0, -3], [1, 3, -2], { id: 'b' })); // incremental insert
  assert.ok(Math.abs(w.raycast(o, d, 100).distance - 2) < 1e-9);
  w.removeCollider('b');
  assert.ok(Math.abs(w.raycast(o, d, 100).distance - 5) < 1e-9);
  w.colliders.push(box([-1, 0, -4], [1, 3, -3.5], { id: 'c' })); // someone pushed directly
  assert.equal(w.raycast(o, d, 100).id, 'c');
  w.clear();
  assert.equal(w.raycast(o, d, 100).hit, false);
  w.addColliders([box([-1, 0, -9], [1, 3, -8], { id: 'd' })]);
  assert.equal(w.raycast(o, d, 100).id, 'd');
});

test('raycast: ground plane, normals, surfaces, ignore lists, lineOfSight', () => {
  const w = createWorld();
  w.setGroundSurface('asphalt');
  w.addCollider(box([-1, 0, -6], [1, 3, -5], { id: 'cont', surface: 'container_red' }));
  const g = w.raycast({ x: 0, y: 2, z: 0 }, { x: 0, y: -1, z: 0 }, 50);
  assert.equal(g.hit, true); assert.equal(g.id, 'ground'); assert.equal(g.surface, 'asphalt'); assert.ok(Math.abs(g.distance - 2) < 1e-9);
  assert.equal(w.raycast({ x: 0, y: 2, z: 0 }, { x: 0, y: -1, z: 0 }, 50, { ground: false }).hit, false);
  const h = w.raycast({ x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: -1 }, 50);
  assert.equal(h.surface, 'metal'); assert.equal(h.material, 'container_red'); assert.deepEqual(h.normal, { x: 0, y: 0, z: 1 });
  assert.equal(w.raycast({ x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: -1 }, 50, { ignoreColliderIds: ['cont'] }).hit, false);
  assert.equal(w.lineOfSight({ x: 0, y: 1, z: 0 }, { x: 0, y: 1, z: -10 }), false);
  assert.equal(w.lineOfSight({ x: 0, y: 1, z: 0 }, { x: 3, y: 1, z: -10 }), true);
  assert.equal(normalizeSurface('plywood'), 'wood');
  assert.equal(normalizeSurface('brick'), 'concrete');
  assert.equal(normalizeSurface('snow'), 'snow');
  // enemy + player still hittable
  const s = createInitialState(); w.bindState(s);
  s.enemies.push({ id: 'e1', alive: true, pos: { x: 0, y: 0, z: -3 }, stance: 'stand' });
  assert.equal(w.raycast({ x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: -1 }, 50).type, 'enemy');
  s.player.pos = { x: 0, y: 0, z: 2 };
  assert.equal(w.raycast({ x: 0, y: 1, z: 5 }, { x: 0, y: 0, z: -1 }, 50, { player: true }).type, 'player');
});

test('no tunnelling at 30 m/s through thin walls (per-tick and single huge delta)', () => {
  const w = createWorld();
  w.addCollider(box([-5, 0, -10.05], [5, 3, -10])); // 5 cm wall
  let pos = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < 90; i++) pos = w.moveCapsule(pos, PLAYER_RADIUS, STAND_HEIGHT, { x: 0, y: 0, z: -30 / 60 }).pos;
  assert.ok(pos.z >= -10 + PLAYER_RADIUS - 1e-3, `stopped in front of wall, z=${pos.z}`);
  const r = w.moveCapsule({ x: 0, y: 0, z: 0 }, PLAYER_RADIUS, STAND_HEIGHT, { x: 0, y: 0, z: -40 });
  assert.ok(r.pos.z >= -10 + PLAYER_RADIUS - 1e-3 && r.hitWall, `huge delta blocked, z=${r.pos.z}`);
  // falling fast onto a thin floor
  w.addCollider(box([20, 4.95, -2], [24, 5, 2]));
  const f = w.moveCapsule({ x: 22, y: 8, z: 0 }, PLAYER_RADIUS, STAND_HEIGHT, { x: 0, y: -6, z: 0 });
  assert.equal(f.pos.y, 5); assert.equal(f.grounded, true);
  // jumping into a thin ceiling
  const u = w.moveCapsule({ x: 22, y: 0, z: 0 }, PLAYER_RADIUS, STAND_HEIGHT, { x: 0, y: 5, z: 0 });
  assert.ok(u.hitCeiling && u.pos.y + STAND_HEIGHT <= 4.95 + 1e-6);
});

test('slides along walls and stays out of corners', () => {
  const w = createWorld();
  w.addCollider(box([-10, 0, -2], [10, 3, -1])); // wall in front (-z)
  w.addCollider(box([2, 0, -10], [3, 3, 10]));   // wall to the right (+x)
  let pos = { x: 0, y: 0, z: 0 };
  // diagonal into the front wall: slides along x
  let r;
  for (let i = 0; i < 30; i++) { r = w.moveCapsule(pos, PLAYER_RADIUS, STAND_HEIGHT, { x: -0.07, y: 0, z: -0.07 }); pos = r.pos; }
  assert.ok(pos.z >= -1 + PLAYER_RADIUS - 1e-3); assert.ok(pos.x < -1.5, `slid along wall x=${pos.x}`);
  assert.ok(r.hitWall && r.wallNormal && r.wallNormal.z > 0.9);
  // into the inner corner
  pos = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < 60; i++) pos = w.moveCapsule(pos, PLAYER_RADIUS, STAND_HEIGHT, { x: 0.1, y: 0, z: -0.1 }).pos;
  assert.ok(pos.x <= 2 - PLAYER_RADIUS + 1e-3 && pos.z >= -1 + PLAYER_RADIUS - 1e-3, `corner ${pos.x},${pos.z}`);
  // round outer corner: grazing a box edge deflects instead of snagging
  const w2 = createWorld();
  w2.addCollider(box([0, 0, -5], [2, 3, -3]));
  let q = { x: -0.3, y: 0, z: 0 };
  for (let i = 0; i < 100; i++) q = w2.moveCapsule(q, PLAYER_RADIUS, STAND_HEIGHT, { x: 0, y: 0, z: -0.08 }).pos;
  assert.ok(q.z < -6, `slipped past the corner z=${q.z}`);
});

test('step-up, ground snap down stairs, ceilings and capsule fit', () => {
  const w = createWorld();
  w.addCollider(box([1, 0, -2], [3, 0.3, 2], { surface: 'wood' }));   // step
  w.addCollider(box([3, 0, -2], [5, 0.6, 2], { surface: 'metal' }));  // second step (rise 0.3)
  w.addCollider(box([8, 0, -2], [9, 1.0, 2]));                       // too tall
  let pos = { x: 0, y: 0, z: 0 }, r, stepped = 0;
  for (let i = 0; i < 40; i++) { r = w.moveCapsule(pos, PLAYER_RADIUS, STAND_HEIGHT, { x: 0.1, y: 0, z: 0 }); pos = r.pos; stepped += r.stepped; }
  assert.ok(pos.y === 0.6 && pos.x > 4, `climbed stairs ${pos.x},${pos.y}`);
  assert.ok(Math.abs(stepped - 0.6) < 1e-9);
  assert.equal(w.surfaceAt(pos.x, pos.y, pos.z), 'metal');
  // walk off the top (drop 0.6 > step: falls) and into a 1 m box: blocked
  for (let i = 0; i < 40; i++) { r = w.moveCapsule(pos, PLAYER_RADIUS, STAND_HEIGHT, { x: 0.1, y: -0.2, z: 0 }); pos = r.pos; }
  assert.equal(pos.y, 0);
  assert.ok(pos.x <= 8 - PLAYER_RADIUS + 1e-3, `blocked by the 1 m box x=${pos.x}`);
  // snap down a 0.3 step while walking back
  pos = { x: 4, y: 0.6, z: 0 };
  let snapped = 0;
  for (let i = 0; i < 16; i++) { r = w.moveCapsule(pos, PLAYER_RADIUS, STAND_HEIGHT, { x: -0.1, y: 0, z: 0 }, { snapDown: STEP_HEIGHT }); pos = r.pos; snapped += r.snapped; }
  assert.ok(Math.abs(snapped - 0.3) < 1e-9, `snapped down one step (${snapped})`);
  assert.equal(pos.y, 0.3); assert.ok(r.grounded);
  // ceiling / fit
  w.addCollider(box([-20, 1.4, -2], [-15, 2, 2]));
  assert.equal(w.capsuleFits({ x: -17, y: 0, z: 0 }, PLAYER_RADIUS, STAND_HEIGHT), false);
  assert.equal(w.capsuleFits({ x: -17, y: 0, z: 0 }, PLAYER_RADIUS, 1.15), true);
  assert.equal(w.overlapCapsule({ x: -17, y: 0, z: 0 }, PLAYER_RADIUS, STAND_HEIGHT).length, 1);
  assert.equal(w.surfaceAt(-30, 0, 0), 'concrete');
});
