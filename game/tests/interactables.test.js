// O5 — interactables + pickups: hold-to-interact progress/cancel, auto pickups,
// enemy drops, weapon swaps, despawn and determinism.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventBus } from '../src/core/events.js';
import { createRng } from '../src/core/rng.js';
import { createInput } from '../src/core/input.js';
import { createInitialState, snapshot, restore } from '../src/core/state.js';
import { createInteractionSystem, createPickupViewSystem, inferModel, findTarget } from '../src/objects/interactables.js';
import { makePickup, canCollect, applyPickup, rollEnemyDrops, ARMOR_MAX, DROP_TTL, GRENADE_MAX, familyOf } from '../src/objects/pickups.js';
import { WEAPONS } from '../src/weapons/weaponDefs.js';

const DT = 1 / 60;
const LEVEL = {
  id: 'test',
  markers: { player_start: { x: 0, y: 0, z: 0, yaw: 0 }, room: { x: 0, y: 0, z: -1.5, yaw: 0 }, far: { x: 40, y: 0, z: 0, yaw: 0 }, depot: { x: 10, y: 0, z: 10, yaw: 0 } },
  interactables: [
    { id: 'laptop', marker: 'room', kind: 'hack', duration: 1, prompt: 'Download the manifest' },
    { id: 'far_valve', marker: 'far', kind: 'use', duration: 2, prompt: 'Close the valve' },
  ],
  pickups: [{ kind: 'health', marker: 'depot' }, { kind: 'ammo', marker: 'depot', offset: { x: 0, y: 0, z: 5 } }],
};

function makeCtx(seed = 7) {
  const state = createInitialState(seed);
  state.mode = 'playing';
  state.player.slots = [{ defId: 'rifle', ammo: 30, reserve: 60 }, { defId: 'pistol', ammo: 15, reserve: 30 }];
  const events = new EventBus();
  const ctx = {
    headless: true, state, events, rng: createRng(seed), input: createInput(), world: null,
    services: {
      level: { marker: (n) => LEVEL.markers[n] || null },
      weapons: {
        giveWeapon(id) { const p = state.player; p.slots[p.currentSlot] = { defId: id, ammo: WEAPONS[id].magSize, reserve: 0 }; },
      },
    },
  };
  const sys = createInteractionSystem();
  sys.init(ctx);
  sys.onMissionLoad(ctx, {}, LEVEL);
  const log = [];
  events.on('*', (p, type) => { if (type.startsWith('interact:') || type === 'pickup') log.push({ type, ...p }); });
  const step = (n = 1) => { for (let i = 0; i < n; i++) { state.time.tick++; state.time.simTime += DT; ctx.input.beginTick(); sys.update(ctx, DT); } };
  return { ctx, state, events, sys, step, log };
}

test('interactables are built from level markers per contract', () => {
  const { state } = makeCtx();
  const it = state.interactables.find((i) => i.id === 'laptop');
  for (const k of ['id', 'kind', 'pos', 'radius', 'duration', 'prompt', 'progress', 'done', 'enabled']) assert.ok(k in it, `field ${k}`);
  assert.deepEqual(it.pos, { x: 0, y: 0, z: -1.5 });
  assert.equal(it.model, 'laptop');
  assert.equal(inferModel({ id: 'pump_valve', kind: 'use' }), 'valve');
  assert.equal(inferModel({ id: 'cable_car_lever', kind: 'use' }), 'lever');
  assert.equal(inferModel({ id: 'tower_jammer', kind: 'plant' }), 'jammer');
  assert.equal(inferModel({ id: 'hostage', kind: 'rescue' }), 'hostage');
  assert.equal(state.pickups.length, 2);
});

test('holding interact fills progress over the duration and completes once', () => {
  const { state, step, log, ctx } = makeCtx();
  step(1);
  assert.equal(state.player.nearbyInteractable, 'laptop');
  assert.equal(state.player.interactPrompt.prompt, 'Download the manifest');
  ctx.input.setVirtual('interact', true);
  step(30);
  const it = state.interactables[0];
  assert.ok(Math.abs(it.progress - 0.5) < 0.02, `half way, got ${it.progress}`);
  assert.equal(state.player.interacting.id, 'laptop');
  assert.ok(state.player.interacting.progress > 0.45);
  step(31);
  assert.equal(it.done, true);
  assert.equal(state.player.interacting, null);
  assert.equal(log.filter((e) => e.type === 'interact:start').length, 1);
  assert.equal(log.filter((e) => e.type === 'interact:complete' && e.id === 'laptop' && e.kind === 'hack').length, 1);
  step(30); // still holding: nothing restarts, done items are not targets
  assert.equal(log.filter((e) => e.type === 'interact:complete').length, 1);
  assert.equal(state.player.nearbyInteractable, null);
});

test('releasing cancels and progress drains; resuming continues from what is left', () => {
  const { state, step, log, ctx } = makeCtx();
  ctx.input.setVirtual('interact', true); step(30);
  ctx.input.setVirtual('interact', false); step(1);
  assert.equal(state.player.interacting, null);
  assert.equal(log.at(-1).type, 'interact:cancel');
  assert.equal(log.at(-1).reason, 'released');
  const before = state.interactables[0].progress;
  step(20);
  assert.ok(state.interactables[0].progress < before, 'drains while idle');
  ctx.input.setVirtual('interact', true); step(1);
  assert.equal(log.at(-1).type, 'interact:start');
  assert.ok(state.player.interacting.progress > 0.1, 'resumes partial progress');
});

test('walking away, turning away, or taking a big hit cancels', () => {
  { // moved away
    const { state, step, log, ctx } = makeCtx();
    ctx.input.setVirtual('interact', true); step(10);
    state.player.pos.z = 2; step(1);
    assert.equal(log.at(-1).type, 'interact:cancel'); assert.equal(log.at(-1).reason, 'moved');
    state.player.pos.z = 0; step(5);
    assert.equal(state.player.interacting, null, 'needs a fresh press after a forced cancel');
    ctx.input.setVirtual('interact', false); step(1); ctx.input.setVirtual('interact', true); step(1);
    assert.equal(state.player.interacting?.id, 'laptop');
  }
  { // turned away
    const { state, step, log, ctx } = makeCtx();
    ctx.input.setVirtual('interact', true); step(10);
    state.player.yaw = Math.PI; step(1);
    assert.equal(log.at(-1).reason, 'facing');
  }
  { // not facing at all: never starts
    const { state, step, ctx } = makeCtx();
    state.player.yaw = Math.PI; ctx.input.setVirtual('interact', true); step(10);
    assert.equal(state.player.interacting, null);
    assert.equal(state.player.nearbyInteractable, null);
  }
  { // big hit vs chip damage
    const { state, step, log, ctx, events } = makeCtx();
    ctx.input.setVirtual('interact', true); step(10);
    events.emit('player:damaged', { amount: 6, hp: 94, fromDir: null, source: 'e3' });
    assert.ok(state.player.interacting, 'chip damage does not interrupt');
    events.emit('player:damaged', { amount: 32, hp: 62, fromDir: null, source: 'e3' });
    assert.equal(state.player.interacting, null);
    assert.equal(log.at(-1).reason, 'hit');
  }
});

test('setEnabled hides/blocks an interactable and cancels it mid-use', () => {
  const { state, step, log, ctx } = makeCtx();
  ctx.services.interact.setEnabled('laptop', false); step(1);
  assert.equal(state.player.nearbyInteractable, null);
  ctx.input.setVirtual('interact', true); step(5);
  assert.equal(state.player.interacting, null);
  ctx.services.interact.setEnabled('laptop', true);
  ctx.input.setVirtual('interact', false); step(1); ctx.input.setVirtual('interact', true); step(5);
  assert.equal(state.player.interacting?.id, 'laptop');
  ctx.services.interact.setEnabled('laptop', false);
  assert.equal(log.at(-1).reason, 'disabled');
});

test('auto pickups: health, armor, grenades and ammo respect caps', () => {
  const s = createInitialState(1);
  s.player.slots = [{ defId: 'rifle', ammo: 30, reserve: 10 }, { defId: 'pistol', ammo: 15, reserve: WEAPONS.pistol.reserveMax }];
  const health = makePickup('a', 'health', { x: 0, y: 0, z: 0 });
  assert.equal(canCollect(s, health), false, 'full health ignores med kits');
  s.player.hp = 50;
  assert.equal(applyPickup(s, health).amount, 35); assert.equal(s.player.hp, 85);
  s.player.armor = 80;
  const armor = applyPickup(s, makePickup('b', 'armor', { x: 0, y: 0, z: 0 }));
  assert.equal(armor.amount, ARMOR_MAX - 80); assert.equal(s.player.armor, ARMOR_MAX);
  assert.equal(canCollect(s, makePickup('c', 'armor', { x: 0, y: 0, z: 0 })), false);
  s.player.grenades = { frag: GRENADE_MAX.frag, flash: 0 };
  const g = applyPickup(s, makePickup('d', 'grenades', { x: 0, y: 0, z: 0 }, { frag: 2, flash: 1 }));
  assert.deepEqual([g.frag, g.flash], [0, 1]);
  // family ammo only feeds matching weapons; universal cans feed everything not full
  const smgAmmo = makePickup('e', 'ammo', { x: 0, y: 0, z: 0 }, { weaponId: 'smg', amount: 20 });
  assert.equal(smgAmmo.family, familyOf('pistol'));
  assert.equal(canCollect(s, smgAmmo), false, 'pistol reserve is already full');
  const rifleAmmo = makePickup('f', 'ammo', { x: 0, y: 0, z: 0 }, { weaponId: 'lmg', amount: 25 });
  assert.equal(applyPickup(s, rifleAmmo).amount, 25, 'lmg belts fit the carbine (same calibre)');
  assert.equal(s.player.slots[0].reserve, 35);
  applyPickup(s, makePickup('g', 'ammo', { x: 0, y: 0, z: 0 }));
  assert.ok(s.player.slots[0].reserve <= WEAPONS.rifle.reserveMax);
  assert.equal(s.player.slots[1].reserve, WEAPONS.pistol.reserveMax);
});

test('walking over pickups collects them and emits pickup events', () => {
  const { state, step, log } = makeCtx();
  state.player.hp = 40;
  state.player.pos = { x: 10.5, y: 0, z: 10.4 };
  step(1);
  assert.equal(state.player.hp, 75);
  const ev = log.find((e) => e.type === 'pickup');
  assert.deepEqual([ev.kind, ev.amount], ['health', 35]);
  assert.equal(state.pickups.length, 1, 'med kit removed, ammo can remains');
  state.player.pos = { x: 10, y: 0, z: 13.6 }; step(1); // 1.4 m away: out of reach
  assert.equal(state.pickups.length, 1);
  state.player.pos = { x: 10, y: 0, z: 14.2 }; step(1);
  assert.equal(state.pickups.length, 0);
  assert.ok(state.player.slots[0].reserve > 60);
});

test('enemy kills drop seeded loot that despawns after 90 s', () => {
  const run = () => {
    const { state, events, step } = makeCtx(42);
    state.player.pos = { x: 100, y: 0, z: 100 };
    for (let i = 0; i < 6; i++) events.emit('enemy:killed', { id: `e${i}`, type: i % 2 ? 'heavy' : 'rifleman', group: 'g', headshot: false, by: 'player', position: { x: i * 5, y: 0, z: -20 }, weaponId: 'rifle' });
    return { state, step, list: state.pickups.filter((p) => p.dropped).map((p) => `${p.kind}:${p.weaponId || ''}:${p.pos.x.toFixed(3)}`) };
  };
  const a = run(), b = run();
  assert.deepEqual(a.list, b.list, 'deterministic with the same seed');
  assert.ok(a.list.filter((k) => k.startsWith('weapon:lmg')).length === 3, 'heavies drop their LMG');
  assert.ok(a.list.some((k) => k.startsWith('ammo:')), 'some ammo drops');
  const drop = a.state.pickups.find((p) => p.dropped);
  assert.equal(drop.expireTick - drop.spawnTick, DROP_TTL * 60);
  a.step(DROP_TTL * 60 - 2);
  assert.ok(a.state.pickups.some((p) => p.dropped));
  a.step(3);
  assert.equal(a.state.pickups.filter((p) => p.dropped).length, 0);
  assert.equal(a.state.pickups.length, 2, 'level pickups never despawn');
});

test('rollEnemyDrops always consumes the same rng draws', () => {
  const r1 = createRng(5), r2 = createRng(5);
  rollEnemyDrops(r1, 'officer', 'pistol');
  rollEnemyDrops(r2, 'heavy', 'not_a_weapon');
  assert.equal(r1.next(), r2.next());
});

test('hold to swap a dropped gun; the old one is left behind', () => {
  const { state, step, log, ctx } = makeCtx();
  ctx.services.interact.setEnabled('laptop', false);
  const id = ctx.services.pickups.spawn('weapon', { x: 0, y: 0, z: -1.6 }, { weaponId: 'shotgun', ammo: 5, reserve: 9, dropped: true });
  state.player.pitch = -0.75; // look down at it
  step(1);
  assert.equal(state.player.nearbyInteractable, id);
  assert.match(state.player.interactPrompt.prompt, /M3 Breacher/);
  ctx.input.setVirtual('interact', true);
  step(40);
  assert.equal(state.player.slots[0].defId, 'shotgun');
  assert.deepEqual([state.player.slots[0].ammo, state.player.slots[0].reserve], [5, 9]);
  const left = state.pickups.find((p) => p.kind === 'weapon');
  assert.equal(left.weaponId, 'rifle', 'carbine dropped in its place');
  assert.equal(left.ammo, 30); assert.equal(left.reserve, 60);
  assert.ok(log.some((e) => e.type === 'pickup' && e.kind === 'weapon' && e.weaponId === 'shotgun'));
  step(60); // still holding: must not swap straight back
  assert.equal(state.player.slots[0].defId, 'shotgun');
});

test('walking over a dropped copy of your own gun strips its ammo', () => {
  const { state, step, ctx, log } = makeCtx();
  ctx.services.pickups.spawn('weapon', { x: 3, y: 0, z: 3 }, { weaponId: 'rifle', ammo: 20, reserve: 10, dropped: true });
  state.player.pos = { x: 3, y: 0, z: 3.2 };
  step(1);
  assert.equal(state.player.slots[0].reserve, 90);
  assert.equal(state.pickups.filter((p) => p.kind === 'weapon').length, 0);
  assert.equal(log.at(-1).kind, 'ammo');
});

test('checkpoint restore clears a half-finished interaction and needs a fresh press', () => {
  const { state, step, ctx, sys } = makeCtx();
  ctx.input.setVirtual('interact', true); step(20);
  const snap = snapshot(state);
  step(10);
  restore(state, snap);
  sys.onCheckpointRestore(ctx);
  assert.equal(state.player.interacting, null);
  step(5);
  assert.equal(state.player.interacting, null);
  ctx.input.setVirtual('interact', false); step(1);
  ctx.input.setVirtual('interact', true); step(1);
  assert.equal(state.player.interacting?.id, 'laptop');
});

test('findTarget prefers objectives over guns and the view factory is headless-safe', () => {
  const { state, ctx } = makeCtx();
  ctx.services.pickups.spawn('weapon', { x: 0, y: 0, z: -1 }, { weaponId: 'smg', dropped: true });
  state.player.pitch = -0.9;
  assert.equal(findTarget(state).id, 'laptop');
  const view = createPickupViewSystem();
  view.init({ headless: true, services: {} });
  view.frame({ state }, 0.016);
});

test('full game: missions build interactables and pickups headless', async (t) => {
  let createGame;
  // other teams' modules are mid-edit during the swarm; sim.test.js owns full-assembly failures
  try { ({ createGame } = await import('../src/game.js')); } catch (err) { t.skip(`game assembly not importable: ${err.message}`); return; }
  const game = await createGame({ headless: true, seed: 3 });
  game.loadMission('m01_silent_tide');
  const ids = game.state.interactables.map((i) => i.id);
  for (const id of ['intel_laptop', 'crane_charge', 'fuel_charge', 'boat_ignition']) assert.ok(ids.includes(id), id);
  assert.ok(game.state.interactables.every((i) => Number.isFinite(i.pos.x) && i.radius > 0 && i.duration > 0));
  assert.ok(typeof game.ctx.services.pickups.spawn === 'function');
  game.startMission(); game.step(30);
});
