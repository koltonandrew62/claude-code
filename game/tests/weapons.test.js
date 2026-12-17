// Weapons (O1): pure logic (timing, recoil, spread, falloff, reload, ADS, switching, melee)
// plus the sim system driven through a minimal headless ctx.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WEAPONS, WEAPON_IDS } from '../src/weapons/weaponDefs.js';
import {
  createWeaponInstance, createWeaponState, stepWeapon, fireInterval, damageAtDistance, hitDamage,
  computeSpread, recoilPattern, recoilKick, consumeCounterAim, spreadDir, pelletDirections,
  angleBetweenDeg, canReload, magCapacity, reloadDuration, findMeleeTarget, stepAds, moveSpeedMultiplier,
  ensureWeaponState,
} from '../src/weapons/weaponLogic.js';
import { createWeaponSystem } from '../src/weapons/weaponSystem.js';
import { createRng } from '../src/core/rng.js';
import { EventBus } from '../src/core/events.js';
import { createInput } from '../src/core/input.js';
import { createWorld } from '../src/physics/world.js';
import { createInitialState } from '../src/core/state.js';

const DT = 1 / 60;
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} expected ${b} got ${a}`);

function mkPlayer(primary = 'rifle', secondary = 'pistol') {
  return {
    slots: [createWeaponInstance(primary), createWeaponInstance(secondary)].filter(Boolean),
    currentSlot: 0, weaponState: createWeaponState(), ads: 0, pitch: 0, yaw: 0,
    sprinting: false, moveSpeed: 0, grounded: true, stance: 'stand', alive: true,
  };
}

/** Step for `seconds`; inpFn(tickIndex) -> input. Returns {shots:[{t,...}], events:[{t,...}]}. */
function run(p, seconds, inpFn = () => ({}), rng = createRng(1), opts = {}) {
  const shots = [], events = [];
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    const out = stepWeapon(p, inpFn(i), DT, rng, { tick: i, ...opts });
    for (const s of out.shots) shots.push({ t: i * DT, ...s });
    for (const e of out.events) events.push({ t: i * DT, ...e });
  }
  return { shots, events };
}
const press = (i, at = 0) => (i === at ? { firePressed: true, fireDown: true } : {});

test('defs: six contractual weapons with distinct fictional identities and contract fields', () => {
  assert.deepEqual([...WEAPON_IDS].sort(), ['lmg', 'pistol', 'rifle', 'shotgun', 'smg', 'sniper']);
  const fields = ['id', 'name', 'slot', 'fireMode', 'rpm', 'magSize', 'reloadTime', 'reloadEmptyTime', 'adsTime', 'adsFov', 'scope', 'sound', 'recoil', 'equipTime', 'pellets'];
  for (const id of WEAPON_IDS) {
    const d = WEAPONS[id];
    for (const f of fields) assert.ok(d[f] !== undefined, `${id}.${f}`);
    assert.equal(d.id, id);
    for (const k of ['vertical', 'horizontal', 'recovery']) assert.ok(Number.isFinite(d.recoil[k]), `${id}.recoil.${k}`);
  }
  assert.equal(WEAPONS.rifle.name, 'VK-12 Carbine'); assert.equal(WEAPONS.rifle.scope, 'reddot'); assert.equal(WEAPONS.rifle.fireMode, 'auto');
  assert.equal(WEAPONS.smg.scope, 'holo'); assert.ok(WEAPONS.smg.rpm > WEAPONS.rifle.rpm);
  assert.equal(WEAPONS.shotgun.fireMode, 'pump'); assert.equal(WEAPONS.shotgun.pellets, 8); assert.equal(WEAPONS.shotgun.reloadKind, 'shell');
  assert.equal(WEAPONS.sniper.fireMode, 'bolt'); assert.equal(WEAPONS.sniper.scope, 'scope8x'); assert.ok(WEAPONS.sniper.headshotLethal);
  assert.equal(WEAPONS.lmg.magSize, 100); assert.ok(WEAPONS.lmg.adsTime > WEAPONS.rifle.adsTime); assert.ok(WEAPONS.lmg.reloadTime > 4.5);
  assert.equal(WEAPONS.pistol.fireMode, 'semi'); assert.equal(WEAPONS.pistol.slot, 'secondary');
  assert.equal(new Set(WEAPON_IDS.map((id) => WEAPONS[id].name)).size, 6);
  assert.equal(createWeaponInstance('nope'), null);
});

test('auto fire matches the RPM over a sustained burst (sub-tick remainder carried)', () => {
  for (const id of ['rifle', 'smg', 'lmg']) {
    const p = mkPlayer(id);
    p.slots[0].ammo = 500;
    const { shots } = run(p, 3, () => ({ fireDown: true }));
    const expected = 3 / fireInterval(WEAPONS[id]);
    assert.ok(Math.abs(shots.length - expected) <= 1.01, `${id}: ${shots.length} shots vs ${expected}`);
  }
});

test('semi-auto fires once per press and is capped by RPM; holding does not repeat', () => {
  const p = mkPlayer('pistol');
  const held = run(p, 1, (i) => ({ fireDown: true, firePressed: i === 0 }));
  assert.equal(held.shots.length, 1);
  const q = mkPlayer('pistol');
  const spam = run(q, 1, () => ({ fireDown: true, firePressed: true }));
  const cap = Math.ceil(1 / fireInterval(WEAPONS.pistol)) + 1;
  assert.ok(spam.shots.length >= cap - 2 && spam.shots.length <= cap, `${spam.shots.length} vs cap ${cap}`);
});

test('bolt action: shot, then a full cycle; early clicks are buffered only briefly', () => {
  const p = mkPlayer('sniper');
  const cyc = fireInterval(WEAPONS.sniper);
  const r1 = run(p, 0.1, (i) => press(i));
  assert.equal(r1.shots.length, 1);
  assert.equal(p.weaponState.phase, 'cycling');
  near(p.weaponState.phaseDuration, cyc, 1e-9);
  const r2 = run(p, 0.5, (i) => press(i, 5));           // click mid-cycle: dropped
  assert.equal(r2.shots.length, 0);
  const remaining = cyc - 0.6;
  const r3 = run(p, remaining + 0.2, (i) => press(i, Math.max(0, Math.round((remaining - 0.05) / DT)))); // click 50 ms before ready: buffered
  assert.equal(r3.shots.length, 1);
});

test('pump shotgun: 8 pellets in a bounded, seeded pattern', () => {
  const def = WEAPONS.shotgun;
  const aim = { x: 0, y: 0, z: -1 };
  const a = pelletDirections(aim, def, 0, 0, createRng(3));
  const b = pelletDirections(aim, def, 0, 0, createRng(3));
  assert.equal(a.length, 8);
  assert.deepEqual(a, b);
  const maxAng = Math.max(...a.map((d) => angleBetweenDeg(d, aim)));
  assert.ok(maxAng <= def.pelletSpread * 1.25, `pattern ${maxAng}`);
  assert.ok(maxAng >= def.pelletSpread * 0.6, 'pattern is not collapsed');
  const ads = pelletDirections(aim, def, 0, 1, createRng(3));
  assert.ok(Math.max(...ads.map((d) => angleBetweenDeg(d, aim))) < maxAng, 'ADS tightens the pattern');
  const p = mkPlayer('shotgun');
  run(p, 0.05, (i) => press(i));
  assert.equal(p.weaponState.phase, 'cycling');
});

test('recoil: deterministic per weapon + seed, climbs while firing, partially recovers when released', () => {
  const pattern = (id) => Array.from({ length: 12 }, (_, i) => recoilPattern(WEAPONS[id], i));
  assert.deepEqual(pattern('rifle'), pattern('rifle'));
  assert.notDeepEqual(pattern('rifle'), pattern('smg'));
  const k1 = recoilKick(WEAPONS.rifle, 4, createRng(9)), k2 = recoilKick(WEAPONS.rifle, 4, createRng(9));
  assert.deepEqual(k1, k2);
  assert.ok(recoilKick(WEAPONS.rifle, 4, createRng(9), { ads: 1 }).pitch < k1.pitch, 'ADS reduces kick');

  const spray = () => {
    const p = mkPlayer('rifle');
    const trace = [];
    run(p, 1, () => ({ fireDown: true }), createRng(42));
    trace.push(p.pitch, p.yaw);
    return { p, trace };
  };
  const A = spray(), B = spray();
  assert.deepEqual(A.trace, B.trace, 'same seed + inputs => same recoil');
  const peak = A.p.pitch;
  assert.ok(peak > 0.03, `muzzle climbed ${peak}`);
  assert.ok(A.p.weaponState.recoil.pitch > 0);
  run(A.p, 1.5, () => ({}));
  assert.ok(A.p.pitch < peak, 'recovers toward origin');
  assert.ok(A.p.pitch > 0.05 * peak, 'only partial recovery');
  near(A.p.weaponState.recoil.pitch, 0, 1e-4, 'banked recoil spent');

  const rec = { pitch: 0.02, yaw: -0.01 };
  consumeCounterAim(rec, -0.015, 0.004);
  near(rec.pitch, 0.005, 1e-12); near(rec.yaw, -0.006, 1e-12);
  consumeCounterAim(rec, -1, 1);
  assert.deepEqual(rec, { pitch: 0, yaw: 0 });
});

test('spread model: hip > ADS, moving/airborne/sprint widen, crouch tightens, bloom grows and recovers', () => {
  const d = WEAPONS.rifle;
  const still = computeSpread(d, {});
  assert.ok(computeSpread(d, { ads: 1 }) < still * 0.2);
  assert.ok(computeSpread(d, { moveSpeed: 4.2 }) > still);
  assert.ok(computeSpread(d, { grounded: false }) > computeSpread(d, { moveSpeed: 4.2 }));
  assert.ok(computeSpread(d, { crouched: true }) < still);
  assert.ok(computeSpread(d, { sprinting: true }) > still);
  assert.ok(computeSpread(d, { bloom: 1 }) > still);
  assert.ok(computeSpread(WEAPONS.sniper, {}) > 5 && computeSpread(WEAPONS.sniper, { ads: 1 }) === 0, 'sniper must be scoped');
  for (let i = 0; i < 50; i++) {
    const dir = spreadDir({ x: 0, y: 0, z: -1 }, 2, createRng(i));
    assert.ok(angleBetweenDeg(dir, { x: 0, y: 0, z: -1 }) <= 2.0001);
  }
  const p = mkPlayer('rifle');
  run(p, 0.5, () => ({ fireDown: true }));
  const bloomed = p.weaponState.bloom;
  assert.ok(bloomed > 0.5 && bloomed <= d.bloomMax);
  run(p, 1, () => ({}));
  assert.equal(p.weaponState.bloom, 0);
  assert.equal(p.weaponState.shotIndex, 0, 'spray pattern restarts');
});

test('damage falloff, headshot multipliers, lethal sniper headshots, shotgun close range', () => {
  const r = WEAPONS.rifle;
  assert.equal(damageAtDistance(r, 5, false), r.damage.base);
  assert.equal(damageAtDistance(r, r.damage.falloffEnd + 50, false), r.damage.minDamage);
  const mid = damageAtDistance(r, (r.damage.falloffStart + r.damage.falloffEnd) / 2, false);
  near(mid, (r.damage.base + r.damage.minDamage) / 2, 1e-9);
  assert.equal(damageAtDistance(r, 5, true), r.damage.base * r.damage.headMult);
  let last = Infinity;
  for (let dist = 0; dist < 150; dist += 5) { const v = damageAtDistance(r, dist); assert.ok(v <= last); last = v; }
  assert.ok(hitDamage(WEAPONS.sniper, 400, true) >= 1000, 'one-shot headshot at any range');
  assert.ok(hitDamage(WEAPONS.sniper, 30, false) >= 100, 'body shot drops line infantry');
  assert.ok(WEAPONS.shotgun.pellets * damageAtDistance(WEAPONS.shotgun, 4) >= 120);
  assert.ok(WEAPONS.shotgun.pellets * damageAtDistance(WEAPONS.shotgun, 40) < 40);
  near(hitDamage(r, 5, false, 0.6), r.damage.base * 0.6, 1e-9, 'penetration loss');
});

test('reload: tactical vs empty timing, chamber +1, reserve accounting, refusals', () => {
  const d = WEAPONS.rifle;
  const p = mkPlayer('rifle');
  Object.assign(p.slots[0], { ammo: 10, reserve: 100 });
  const r = run(p, d.reloadTime - 0.05, (i) => (i === 0 ? { reloadPressed: true } : {}));
  assert.equal(r.events[0].type, 'reload:start'); assert.equal(r.events[0].empty, false);
  assert.equal(p.weaponState.phase, 'reloading'); assert.equal(p.slots[0].ammo, 10, 'commits at the end');
  const r2 = run(p, 0.1);
  assert.equal(r2.events.find((e) => e.type === 'reload:end')?.empty, false);
  assert.equal(p.slots[0].ammo, d.magSize + 1); assert.equal(p.slots[0].reserve, 100 - (d.magSize + 1 - 10));

  const q = mkPlayer('rifle');
  Object.assign(q.slots[0], { ammo: 0, reserve: 12 });
  const e = run(q, d.reloadEmptyTime + 0.05, (i) => (i === 0 ? { reloadPressed: true } : {}));
  const end = e.events.find((x) => x.type === 'reload:end');
  assert.ok(end && end.empty); near(end.t, d.reloadEmptyTime, 2 * DT);
  assert.equal(q.slots[0].ammo, 12); assert.equal(q.slots[0].reserve, 0);

  assert.equal(canReload(d, { ammo: d.magSize, reserve: 50 }), false, 'full');
  assert.equal(canReload(d, { ammo: 5, reserve: 0 }), false, 'no reserve');
  assert.equal(canReload(d, { ammo: 5, reserve: 0 }, true), true, 'infinite ammo');
  assert.equal(magCapacity(WEAPONS.lmg, 50), 100, 'belt-fed: no +1');
  assert.ok(reloadDuration(WEAPONS.lmg, 0) > reloadDuration(WEAPONS.smg, 0));
});

test('empty magazine: dry-fire event once per pull, then automatic reload', () => {
  const p = mkPlayer('rifle');
  Object.assign(p.slots[0], { ammo: 3, reserve: 60 });
  const r = run(p, 0.6, () => ({ fireDown: true }));
  assert.equal(r.shots.length, 3);
  assert.ok(r.events.some((e) => e.type === 'reload:start' && e.empty));
  const q = mkPlayer('rifle');
  Object.assign(q.slots[0], { ammo: 0, reserve: 0 });
  const z = run(q, 0.5, (i) => ({ fireDown: true, firePressed: i === 0 }));
  assert.equal(z.events.filter((e) => e.type === 'empty').length, 1);
  assert.equal(z.shots.length, 0);
});

test('shotgun: shell-by-shell reload, interrupted by fire after the current shell', () => {
  const d = WEAPONS.shotgun;
  const p = mkPlayer('shotgun');
  Object.assign(p.slots[0], { ammo: 3, reserve: 20 });
  run(p, d.reloadStartTime + 2 * d.shellTime + 0.03, (i) => (i === 0 ? { reloadPressed: true } : {}));
  assert.equal(p.slots[0].ammo, 5); assert.equal(p.slots[0].reserve, 18);
  assert.equal(p.weaponState.stage, 'shell');
  // click mid-shell: that shell completes, the gun returns to ready and the shot goes off
  const r = run(p, d.shellTime + d.reloadEndTime + 0.25, (i) => (i === 5 ? { firePressed: true, fireDown: true } : {}));
  const shell = r.events.filter((e) => e.type === 'reload:shell');
  assert.equal(shell.length, 1);
  assert.ok(r.events.some((e) => e.type === 'reload:end' && e.interrupted));
  assert.equal(r.shots.length, 1, 'interrupting shot fires');
  assert.equal(p.slots[0].ammo, 5);
  // full tube from empty ends with the pump
  const q = mkPlayer('shotgun');
  Object.assign(q.slots[0], { ammo: 0, reserve: 40 });
  const full = run(q, reloadDuration(d, 0) + 0.05, (i) => (i === 0 ? { reloadPressed: true } : {}));
  assert.equal(q.slots[0].ammo, d.magSize);
  near(full.events.find((e) => e.type === 'reload:end').t, reloadDuration(d, 0), 3 * DT);
});

test('switching: holster then equip timing, cancels reload, no firing mid-switch', () => {
  const p = mkPlayer('rifle', 'pistol');
  Object.assign(p.slots[0], { ammo: 5, reserve: 60 });
  run(p, 0.5, (i) => (i === 0 ? { reloadPressed: true } : {}));
  const r = run(p, 1.2, (i) => (i === 0 ? { switchTo: 1 } : { fireDown: true, firePressed: true }));
  assert.ok(r.events[0].type === 'reload:cancel');
  assert.equal(p.slots[0].ammo, 5, 'cancelled reload keeps the old magazine');
  const sw = r.events.find((e) => e.type === 'switched');
  assert.equal(sw.weaponId, 'pistol'); near(sw.t, WEAPONS.rifle.holsterTime, 2 * DT);
  const firstShot = r.shots[0];
  assert.ok(firstShot.t >= WEAPONS.rifle.holsterTime + WEAPONS.pistol.equipTime - 2 * DT, `fired at ${firstShot?.t}`);
  assert.equal(p.currentSlot, 1);
});

test('ADS blend timing, sprint drops ADS, sprint-to-fire delay', () => {
  const d = WEAPONS.rifle;
  near(stepAds(0, 1, d, d.adsTime / 2), 0.5, 1e-9);
  const p = mkPlayer('rifle');
  run(p, d.adsTime / 2, () => ({ adsDown: true }));
  near(p.ads, 0.5, 0.05);
  run(p, d.adsTime / 2 + DT, () => ({ adsDown: true }));
  assert.equal(p.ads, 1);
  // toggle mode
  const t = mkPlayer('rifle');
  run(t, 0.4, (i) => ({ toggleAds: true, adsPressed: i === 0, adsDown: i === 0 }));
  assert.equal(t.ads, 1);
  // sprint
  run(p, 0.3, () => ({ adsDown: true, sprinting: true, fireDown: true }));
  assert.equal(p.ads, 0); assert.equal(p.weaponState.phase, 'sprinting');
  const r = run(p, 0.5, () => ({ fireDown: true }));
  assert.ok(r.shots.length > 0);
  near(r.shots[0].t, d.sprintToFire, 2 * DT, 'first shot waits for sprint-to-fire');
  assert.ok(moveSpeedMultiplier(WEAPONS.lmg, 1) < moveSpeedMultiplier(WEAPONS.smg, 1));
});

test('melee: range/cone check, impact timing and cooldown', () => {
  const feet = { x: 0, y: 0, z: 0 };
  const e = (id, x, z, alive = true) => ({ id, alive, pos: { x, y: 0, z } });
  assert.equal(findMeleeTarget(feet, 0, [e('a', 0, -1.5)])?.id, 'a');
  assert.equal(findMeleeTarget(feet, 0, [e('a', 0, -2.5)]), null, 'too far');
  assert.equal(findMeleeTarget(feet, 0, [e('a', 0, 1.2)]), null, 'behind');
  assert.equal(findMeleeTarget(feet, 0, [e('a', 0, -1.2, false)]), null, 'dead');
  assert.equal(findMeleeTarget(feet, 0, [e('far', 0.2, -1.8), e('close', -0.1, -1.0)])?.id, 'close');
  const p = mkPlayer('rifle');
  const r = run(p, 1.2, (i) => (i === 0 || i === 20 ? { meleePressed: true } : {}));
  const swings = r.events.filter((x) => x.type === 'melee');
  assert.equal(swings.length, 1, 'cooldown blocks the second swing');
  near(swings[0].t, WEAPONS.rifle.melee.impactAt, 2 * DT);
  run(p, 0.1, () => ({}));
  const r2 = run(p, 0.5, (i) => (i === 0 ? { meleePressed: true } : {}));
  assert.equal(r2.events.filter((x) => x.type === 'melee').length, 1);
});

test('ensureWeaponState upgrades the bare state.js weaponState', () => {
  const s = createInitialState(1);
  const ws = ensureWeaponState(s.player.weaponState);
  assert.equal(ws.phase, 'idle'); assert.equal(ws.roundCount, 0); assert.ok(ws.recoil);
  assert.doesNotThrow(() => JSON.stringify(ws));
});

// ---------------------------------------------------------------------------------------
// system, driven through a minimal headless ctx (no other systems involved)
// ---------------------------------------------------------------------------------------

function mkCtx(seed = 7) {
  const state = createInitialState(seed);
  state.mode = 'playing';
  const world = createWorld();
  world.bindState(state);
  const ctx = {
    headless: true, state, events: new EventBus({ historySize: 4096 }), rng: createRng(seed),
    input: createInput(), world, services: {}, campaign: { barks: { player: { reload: ['Changing mags.', 'Reloading.'] } } },
    level: { ground: { material: 'asphalt' } }, mission: null,
  };
  const sys = createWeaponSystem();
  sys.init(ctx);
  const tick = (n = 1) => { for (let i = 0; i < n; i++) { ctx.input.beginTick(); state.time.tick++; sys.update(ctx, DT); } };
  return { ctx, state, sys, tick };
}
const enemy = (id, x, z) => ({ id, type: 'rifleman', alive: true, hp: 100, pos: { x, y: 0, z }, stance: 'stand', alert: 0, state: 'idle' });

test('system: loadout, raise, aimed fire -> weapon:fired + hit on an enemy; stats', () => {
  const { ctx, state, sys, tick } = mkCtx();
  sys.onMissionLoad(ctx, { loadout: { primary: 'rifle', secondary: 'bogus', grenades: { frag: 3 } } });
  assert.deepEqual(state.player.slots.map((s) => s.defId), ['rifle', 'pistol']);
  assert.equal(state.player.grenades.frag, 3);
  assert.equal(ctx.services.weapons.currentDef().id, 'rifle');
  state.enemies.push(enemy('en1', 0, -8));
  ctx.input.setVirtual('ads', true);
  tick(60);
  assert.equal(state.player.ads, 1);
  ctx.input.tapVirtual('fire');
  tick(2);
  const fired = ctx.events.history.filter((e) => e.type === 'weapon:fired');
  assert.equal(fired.length, 1);
  assert.equal(fired[0].payload.shooter, 'player'); assert.equal(fired[0].payload.ads, true);
  const hits = ctx.events.history.filter((e) => e.type === 'hit' && e.payload.targetType === 'enemy');
  assert.equal(hits.length, 1); assert.equal(hits[0].payload.targetId, 'en1');
  assert.ok(hits[0].payload.damage >= WEAPONS.rifle.damage.base);
  assert.equal(state.stats.shotsFired, 1); assert.equal(state.stats.shotsHit, 1);
  assert.equal(state.player.slots[0].ammo, WEAPONS.rifle.magSize - 1);
  assert.ok(state.player.pitch > 0, 'recoil applied to the view');
});

test('system: infinite ammo, sprint blocks fire, ground impacts, penetration through wood not concrete', () => {
  const { ctx, state, sys, tick } = mkCtx(3);
  sys.onMissionLoad(ctx, { loadout: { primary: 'rifle', secondary: 'pistol' } });
  tick(40);
  state.debug.infiniteAmmo = true;
  state.player.sprinting = true;
  ctx.input.setVirtual('fire', true);
  tick(20);
  assert.equal(state.stats.shotsFired, 0, 'no fire while sprinting');
  state.player.sprinting = false;
  state.player.pitch = -0.6; // at the floor
  tick(30);
  assert.ok(state.stats.shotsFired > 2);
  assert.equal(state.player.slots[0].ammo, WEAPONS.rifle.magSize, 'infinite ammo');
  const ground = ctx.events.history.filter((e) => e.type === 'hit' && e.payload.targetType === 'world');
  assert.ok(ground.length > 0 && Math.abs(ground[0].payload.point.y) < 1e-6, 'bullets impact the ground plane');
  ctx.input.setVirtual('fire', false);
  tick(60);

  // thin wooden wall between player and enemy: penetrates with reduced damage
  state.player.pitch = 0; state.player.yaw = 0;
  state.player.weaponState.recoil = { pitch: 0, yaw: 0 };
  state.enemies.push(enemy('en2', 0, -10));
  ctx.world.addCollider({ min: { x: -2, y: 0, z: -5.05 }, max: { x: 2, y: 3, z: -4.95 }, surface: 'wood', id: 'plank' });
  ctx.input.setVirtual('ads', true); tick(40);
  ctx.input.tapVirtual('fire'); tick(2);
  const pen = ctx.events.history.filter((e) => e.type === 'hit' && e.payload.targetId === 'en2');
  assert.equal(pen.length, 1, 'penetrated the plank');
  assert.ok(pen[0].payload.damage < WEAPONS.rifle.damage.base * WEAPONS.rifle.damage.headMult);
  tick(60);
  ctx.world.removeCollider('plank');
  ctx.world.addCollider({ min: { x: -2, y: 0, z: -5.5 }, max: { x: 2, y: 3, z: -4.5 }, surface: 'concrete', id: 'wall' });
  state.player.pitch = 0; state.player.yaw = 0; state.player.weaponState.recoil = { pitch: 0, yaw: 0 };
  ctx.input.tapVirtual('fire'); tick(2);
  assert.equal(ctx.events.history.filter((e) => e.type === 'hit' && e.payload.targetId === 'en2').length, 1, 'concrete stops it');
});

test('system: switching, giveWeapon by role, refill, melee hit, reload bark', () => {
  const { ctx, state, sys, tick } = mkCtx(11);
  ctx.rng = { next: () => 0.1 }; // deterministic bark roll
  sys.onMissionLoad(ctx, { loadout: { primary: 'smg', secondary: 'pistol' } });
  tick(40);
  ctx.input.tapVirtual('swap'); tick(40);
  assert.equal(state.player.currentSlot, 1);
  assert.ok(ctx.events.history.some((e) => e.type === 'weapon:switched' && e.payload.weaponId === 'pistol'));
  const idx = ctx.services.weapons.giveWeapon('sniper');
  assert.equal(idx, 0, 'sniper replaces the primary');
  assert.deepEqual(state.player.slots.map((s) => s.defId), ['sniper', 'pistol']);
  assert.equal(ctx.services.weapons.currentDef().id, 'sniper');
  state.player.slots[0].reserve = 0;
  ctx.services.weapons.refillAmmo();
  assert.equal(state.player.slots[0].reserve, WEAPONS.sniper.reserveMax);
  tick(60);

  state.enemies.push(enemy('en3', 0.1, -1.3));
  ctx.input.tapVirtual('melee'); tick(40);
  const melee = ctx.events.history.find((e) => e.type === 'weapon:melee');
  assert.equal(melee.payload.hit, true);
  assert.ok(ctx.events.history.some((e) => e.type === 'hit' && e.payload.weaponId === 'melee' && e.payload.targetId === 'en3'));

  state.enemies[0].alert = 1;
  state.player.slots[0].ammo = 2;
  ctx.input.tapVirtual('reload'); tick(2);
  assert.ok(ctx.events.history.some((e) => e.type === 'weapon:reload:start'));
  const bark = ctx.events.history.find((e) => e.type === 'bark');
  assert.ok(bark && bark.payload.speaker === 'player' && typeof bark.payload.line === 'string');
  ctx.input.tapVirtual('weapon2'); tick(2);
  assert.ok(ctx.events.history.some((e) => e.type === 'weapon:reload:cancel'), 'switch cancels reload');
});
