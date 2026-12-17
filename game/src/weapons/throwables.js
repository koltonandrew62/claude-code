// Throwables & explosives (owned by O4).
//   createThrowableSystem()      SIM  — player/AI grenades, bounce physics, fuses, frag
//                                       blasts, flashbangs, explosive barrels.
//   createThrowableViewSystem()  VIEW — grenade models in flight, barrel meshes, burning
//                                       barrels, husks of destroyed barrels.
// Sim code is headless-safe: no DOM, no three.js import, seeded ctx.rng only.
//
// state.projectiles[] entry:
//   { id, kind:'grenade', type:'frag'|'flash', owner, pos, prevPos, vel, fuse, age,
//     grounded, resting, bounces, lastBounceTick, spawnTick, seed }
// state.props[] entry (explosive barrels, see explosives.js):
//   { id:'prop_N', kind, pos, yaw, scale, hp, maxHp, alive, burning, fuse, lastAttacker, ... }
import { allocId } from '../core/state.js';
import { createPropMesh } from '../objects/props.js'; // pure module: mesh factory takes THREE as a parameter
import { dirFromYawPitch, rightFromYaw, clamp, smoothstep } from '../core/math.js';
import {
  spawnExplosion as explode, spawnBarrels, rebuildBarrelColliders, updateExplosives,
  damageProp, findProp, BULLET_FALLBACK_DAMAGE, BARREL,
} from './explosives.js';

export { blastFalloff, explosionDamage, BARREL } from './explosives.js';

/** Throwable definitions. Ids are contractual: frag, flash. */
export const THROWABLES = {
  frag: {
    id: 'frag', name: 'Frag grenade', fuse: 3.0, radius: 7, innerRadius: 1.6, damage: 160,
    throwSpeed: 15.5, upBoost: 3.0, collisionRadius: 0.042, bounciness: 1.0, rollDrag: 1.0,
  },
  flash: {
    id: 'flash', name: 'Flashbang', fuse: 1.6, radius: 12, damage: 0, stunMax: 5.0,
    throwSpeed: 14.5, upBoost: 2.6, collisionRadius: 0.032, bounciness: 1.1, rollDrag: 0.8,
  },
};

export const GRAVITY = 9.81;
export const THROW_COOLDOWN = 0.85;      // seconds between player throws
const MAX_PROJECTILES = 32;
const REST_SPEED = 0.16;                 // below this on the ground a grenade settles
const BOUNCE_EVENT_SPEED = 0.9;          // min normal impact speed for a bounce event

/** Restitution (normal) and tangential friction per surface, plus rolling drag (m/s^2). */
export const SURFACE_PHYSICS = {
  concrete: { e: 0.38, f: 0.28, roll: 2.6 },
  asphalt: { e: 0.34, f: 0.32, roll: 3.0 },
  metal: { e: 0.46, f: 0.18, roll: 1.8 },
  wood: { e: 0.34, f: 0.3, roll: 2.8 },
  tile: { e: 0.42, f: 0.2, roll: 2.0 },
  glass: { e: 0.4, f: 0.15, roll: 1.8 },
  sand: { e: 0.1, f: 0.6, roll: 9.0 },
  dirt: { e: 0.16, f: 0.5, roll: 6.5 },
  grass: { e: 0.2, f: 0.45, roll: 6.0 },
  snow: { e: 0.06, f: 0.7, roll: 11.0 },
  water: { e: 0.02, f: 0.85, roll: 14.0 },
  flesh: { e: 0.12, f: 0.5, roll: 6.0 },
};
const surf = (s) => SURFACE_PHYSICS[s] || SURFACE_PHYSICS.concrete;

const len3 = (v) => Math.hypot(v.x, v.y, v.z);

/**
 * Ballistic aim helper for AI: unit direction that lands a throw of `speed` from
 * origin on target (low arc). Falls back to a 45 degree lob when out of range.
 */
export function solveThrowDir(origin, target, speed = THROWABLES.frag.throwSpeed, g = GRAVITY) {
  const dx = target.x - origin.x, dz = target.z - origin.z, dy = target.y - origin.y;
  const h = Math.hypot(dx, dz);
  if (h < 1e-4) return { x: 0, y: dy >= 0 ? 1 : -1, z: 0 };
  const v2 = speed * speed;
  const disc = v2 * v2 - g * (g * h * h + 2 * dy * v2);
  const theta = disc >= 0 ? Math.atan2(v2 - Math.sqrt(disc), g * h) : Math.PI / 4;
  const c = Math.cos(theta);
  return { x: (dx / h) * c, y: Math.sin(theta), z: (dz / h) * c };
}

function groundSurface(ctx) {
  const m = ctx.level?.ground?.material;
  return m && SURFACE_PHYSICS[m] ? m : 'concrete';
}

/** Highest support (collider top or ground plane) under a point, plus its surface. */
function supportUnder(ctx, x, z, fromY) {
  let top = 0, surface = groundSurface(ctx);
  for (const c of ctx.world?.colliders || []) {
    if (x >= c.min.x && x <= c.max.x && z >= c.min.z && z <= c.max.z && c.max.y <= fromY + 0.01 && c.max.y > top) {
      top = c.max.y; surface = c.surface || 'concrete';
    }
  }
  return { top, surface };
}

/** Create a grenade projectile in state. Returns the projectile. */
function spawnProjectile(ctx, type, origin, vel, owner) {
  const { state, events } = ctx;
  const def = THROWABLES[type] || THROWABLES.frag;
  if (!Array.isArray(state.projectiles)) state.projectiles = [];
  // keep the list bounded: retire the oldest dud if something spams throws
  if (state.projectiles.length >= MAX_PROJECTILES) state.projectiles.shift();
  const g = {
    id: allocId(state, 'gr'),
    kind: 'grenade',
    type: def.id,
    owner: owner ?? 'world',
    pos: { x: origin.x, y: origin.y, z: origin.z },
    prevPos: { x: origin.x, y: origin.y, z: origin.z },
    vel: { x: vel.x, y: vel.y, z: vel.z },
    fuse: def.fuse,
    age: 0,
    grounded: false,
    resting: false,
    bounces: 0,
    lastBounceTick: -999,
    spawnTick: state.time.tick,
    seed: ctx.rng ? Math.floor(ctx.rng.next() * 1e9) : 0, // view uses it for tumble axis
  };
  state.projectiles.push(g);
  events.emit('grenade:thrown', { type: g.type, owner: g.owner, id: g.id, position: { ...g.pos }, velocity: { ...g.vel } });
  return g;
}

/** Move the spawn point back toward the eye if a wall is in the way. */
function safeSpawnPoint(ctx, eye, point) {
  const dx = point.x - eye.x, dy = point.y - eye.y, dz = point.z - eye.z;
  const d = Math.hypot(dx, dy, dz);
  if (d < 1e-4 || typeof ctx.world?.raycast !== 'function') return point;
  const dir = { x: dx / d, y: dy / d, z: dz / d };
  const r = ctx.world.raycast(eye, dir, d + 0.06, { enemies: false, player: false });
  if (!r?.hit) return point;
  const back = Math.max(0, r.distance - 0.08);
  return { x: eye.x + dir.x * back, y: eye.y + dir.y * back, z: eye.z + dir.z * back };
}

/** Player throw from the eye: forward + a little lift + some inherited velocity. */
function playerThrow(ctx, type) {
  const { state, events } = ctx;
  const p = state.player;
  const def = THROWABLES[type];
  if (!def) return null;
  const infinite = !!state.debug?.infiniteAmmo;
  if (!infinite && !((p.grenades?.[type] ?? 0) > 0)) {
    events.emit('grenade:empty', { type });
    return null;
  }
  const fwd = dirFromYawPitch(p.yaw, p.pitch);
  const right = rightFromYaw(p.yaw);
  const eye = { x: p.pos.x, y: p.pos.y + (p.eyeHeight ?? 1.65), z: p.pos.z };
  const hand = { x: eye.x + fwd.x * 0.35 + right.x * 0.14, y: eye.y + fwd.y * 0.35 - 0.1, z: eye.z + fwd.z * 0.35 + right.z * 0.14 };
  const origin = safeSpawnPoint(ctx, eye, hand);
  const pv = p.vel || { x: 0, y: 0, z: 0 };
  const vel = {
    x: fwd.x * def.throwSpeed + pv.x * 0.6,
    y: fwd.y * def.throwSpeed + def.upBoost + Math.max(0, pv.y) * 0.4,
    z: fwd.z * def.throwSpeed + pv.z * 0.6,
  };
  if (!infinite) p.grenades[type] -= 1;
  p.throwCooldown = THROW_COOLDOWN;
  if (state.stats) state.stats.grenadesThrown = (state.stats.grenadesThrown || 0) + 1;
  const g = spawnProjectile(ctx, type, origin, vel, 'player');
  const lines = ctx.campaign?.barks?.player?.[type];
  if (Array.isArray(lines) && lines.length && ctx.rng) {
    events.emit('bark', { speaker: 'player', line: ctx.rng.pick(lines), position: { ...eye } });
  }
  return g;
}

/** One physics tick for a grenade: gravity, swept collision, bounce, roll, rest. */
export function stepGrenade(ctx, g, dt) {
  const { state, events, world } = ctx;
  const def = THROWABLES[g.type] || THROWABLES.frag;
  const R = def.collisionRadius;
  g.prevPos = { x: g.pos.x, y: g.pos.y, z: g.pos.z };

  if (g.resting) {
    // something under it may have been blown away
    const sup = supportUnder(ctx, g.pos.x, g.pos.z, g.pos.y - R + 0.02);
    if (g.pos.y - R - sup.top > 0.02) { g.resting = false; g.grounded = false; }
    else return;
  }

  g.vel.y -= GRAVITY * dt;
  // light air drag
  const drag = 1 - 0.015 * dt;
  g.vel.x *= drag; g.vel.y *= drag; g.vel.z *= drag;

  let remaining = dt;
  let contactUp = null; // surface of an upward-facing contact this tick
  for (let iter = 0; iter < 4 && remaining > 1e-6; iter++) {
    const mx = g.vel.x * remaining, my = g.vel.y * remaining, mz = g.vel.z * remaining;
    const dist = Math.hypot(mx, my, mz);
    if (dist < 1e-7) break;
    const dir = { x: mx / dist, y: my / dist, z: mz / dist };
    let tHit = Infinity, normal = null, surface = null;
    // static colliders (swept ray from the centre, padded by the radius)
    if (typeof world?.raycast === 'function') {
      const r = world.raycast(g.pos, dir, dist + R, { enemies: false, player: false });
      if (r?.hit && r.normal) {
        const nd = -(dir.x * r.normal.x + dir.y * r.normal.y + dir.z * r.normal.z);
        const t = Math.max(0, r.distance - R / Math.max(0.2, nd));
        if (t <= dist) { tHit = t; normal = r.normal; surface = r.surface || 'concrete'; }
      }
    }
    // ground plane y = 0
    if (dir.y < 0) {
      const t = (g.pos.y - R) / -dir.y;
      if (t <= dist && t < tHit) { tHit = Math.max(0, t); normal = { x: 0, y: 1, z: 0 }; surface = groundSurface(ctx); }
    }
    if (!normal) {
      g.pos.x += mx; g.pos.y += my; g.pos.z += mz;
      break;
    }
    g.pos.x += dir.x * tHit; g.pos.y += dir.y * tHit; g.pos.z += dir.z * tHit;
    remaining *= 1 - tHit / dist;
    // resolve velocity: reflect normal part with restitution, scrub tangential part
    const vn = g.vel.x * normal.x + g.vel.y * normal.y + g.vel.z * normal.z;
    if (vn < 0) {
      const sp = surf(surface);
      const e = clamp(sp.e * def.bounciness, 0, 0.9);
      const tx = g.vel.x - normal.x * vn, ty = g.vel.y - normal.y * vn, tz = g.vel.z - normal.z * vn;
      // tangential scrub only on real impacts, so resting contact does not double up with rolling drag
      const keep = 1 - sp.f * clamp((-vn - 0.3) / 7, 0, 0.85);
      g.vel.x = tx * keep - normal.x * vn * e;
      g.vel.y = ty * keep - normal.y * vn * e;
      g.vel.z = tz * keep - normal.z * vn * e;
      // nudge off the surface so the next sweep does not start inside it
      g.pos.x += normal.x * 0.002; g.pos.y += normal.y * 0.002; g.pos.z += normal.z * 0.002;
      if (-vn > BOUNCE_EVENT_SPEED && state.time.tick - g.lastBounceTick > 2) {
        g.bounces++;
        g.lastBounceTick = state.time.tick;
        events.emit('grenade:bounce', { position: { ...g.pos }, id: g.id, type: g.type, speed: -vn, surface });
      }
    }
    if (normal.y > 0.7) contactUp = surface;
  }

  // world bounds: soft walls
  const b = world?.bounds;
  if (b) {
    for (const ax of ['x', 'z']) {
      if (g.pos[ax] < b.min[ax]) { g.pos[ax] = b.min[ax]; g.vel[ax] = Math.abs(g.vel[ax]) * 0.3; }
      if (g.pos[ax] > b.max[ax]) { g.pos[ax] = b.max[ax]; g.vel[ax] = -Math.abs(g.vel[ax]) * 0.3; }
    }
  }
  if (g.pos.y < R) { g.pos.y = R; if (g.vel.y < 0) g.vel.y = 0; contactUp = contactUp || groundSurface(ctx); }

  // ground contact: rolling + settling
  const sup = supportUnder(ctx, g.pos.x, g.pos.z, g.pos.y);
  const onGround = g.pos.y - R - sup.top < 0.012 && g.vel.y <= 0.6;
  g.grounded = onGround || !!contactUp;
  if (onGround) {
    if (Math.abs(g.vel.y) < 0.9) { g.vel.y = 0; g.pos.y = sup.top + R; }
    const sp = surf(contactUp || sup.surface);
    const h = Math.hypot(g.vel.x, g.vel.z);
    if (h > 0) {
      const nh = Math.max(0, h - sp.roll * def.rollDrag * dt);
      g.vel.x *= nh / h; g.vel.z *= nh / h;
    }
    if (len3(g.vel) < REST_SPEED) {
      g.vel.x = g.vel.y = g.vel.z = 0;
      g.resting = true;
    }
  }
}

/** Flashbang detonation: player blind intensity and enemy stuns. */
export function flashbangEffects(ctx, pos, def = THROWABLES.flash, source = 'world') {
  const { state, world } = ctx;
  const R = def.radius;
  const origin = { x: pos.x, y: pos.y + 0.15, z: pos.z };
  const los = (a, b) => (typeof world?.lineOfSight === 'function' ? world.lineOfSight(a, b) : true);
  let intensity = 0;
  let sawIt = false;
  const p = state.player;
  if (p?.alive && p.pos) {
    const eye = { x: p.pos.x, y: p.pos.y + (p.eyeHeight ?? 1.65), z: p.pos.z };
    const dx = origin.x - eye.x, dy = origin.y - eye.y, dz = origin.z - eye.z;
    const d = Math.hypot(dx, dy, dz) || 1e-6;
    if (d < R * 1.15) {
      sawIt = los(origin, eye);
      if (sawIt) {
        const fwd = dirFromYawPitch(p.yaw || 0, p.pitch || 0);
        const facing = (fwd.x * dx + fwd.y * dy + fwd.z * dz) / d;
        const distF = 1 - smoothstep(R * 0.15, R * 1.1, d);
        const faceF = 0.18 + 0.82 * smoothstep(-0.3, 0.85, facing);
        intensity = distF * faceF;
      } else {
        // around a corner: concussion and bounce light only when close
        intensity = 0.3 * (1 - smoothstep(0.5, R * 0.4, d));
      }
      if (d < 3) intensity = Math.max(intensity, 0.55 * (1 - d / 3)); // the bang itself
      intensity = clamp(intensity, 0, 1);
    }
  }
  const stunned = [];
  for (const e of state.enemies || []) {
    if (!e?.alive || !e.pos) continue;
    const head = { x: e.pos.x, y: e.pos.y + (e.stance === 'crouch' ? 1.0 : 1.62), z: e.pos.z };
    const dx = origin.x - head.x, dy = origin.y - head.y, dz = origin.z - head.z;
    const d = Math.hypot(dx, dy, dz) || 1e-6;
    if (d > R || !los(origin, head)) continue;
    const fwd = dirFromYawPitch(e.yaw || 0, e.aimPitch || 0);
    const facing = (fwd.x * dx + fwd.y * dy + fwd.z * dz) / d;
    const k = (1 - smoothstep(R * 0.3, R, d)) * (0.45 + 0.55 * smoothstep(-0.3, 0.8, facing));
    const seconds = 1.2 + (def.stunMax - 1.2) * k;
    const until = state.time.tick + Math.round(seconds * 60);
    e.stunnedUntil = Math.max(e.stunnedUntil || 0, until);
    stunned.push(e.id);
    ctx.events.emit('enemy:stunned', { id: e.id, until: e.stunnedUntil, intensity: k, source });
  }
  return { intensity, stunned, los: sawIt };
}

function detonate(ctx, g) {
  const def = THROWABLES[g.type] || THROWABLES.frag;
  const position = { x: g.pos.x, y: g.pos.y, z: g.pos.z };
  if (g.type === 'flash') {
    const r = flashbangEffects(ctx, position, def, g.owner);
    ctx.events.emit('flashbang', {
      position, intensity: r.intensity, duration: r.intensity > 0 ? 0.6 + 4.4 * r.intensity : 0,
      source: g.owner, radius: def.radius, stunned: r.stunned,
    });
  } else {
    explode(ctx, position, { radius: def.radius, damage: def.damage, inner: def.innerRadius, source: g.owner, kind: 'frag', weaponId: 'frag' });
  }
}

function ensureState(state) {
  if (!Array.isArray(state.projectiles)) state.projectiles = [];
  if (!Array.isArray(state.props)) state.props = [];
}

export function createThrowableSystem() {
  return {
    name: 'throwables',
    init(ctx) {
      const { events } = ctx;
      ensureState(ctx.state);
      ctx.services.throwables = {
        defs: THROWABLES,
        /** AI/script throw. dir is normalised; speed defaults to the def's throw speed. */
        throw(type, origin, dir, ownerId = 'world', opts = {}) {
          const def = THROWABLES[type] || THROWABLES.frag;
          const l = Math.hypot(dir?.x || 0, dir?.y || 0, dir?.z || 0) || 1;
          const speed = opts.speed ?? def.throwSpeed;
          const vel = { x: (dir.x / l) * speed, y: (dir.y / l) * speed, z: (dir.z / l) * speed };
          return spawnProjectile(ctx, def.id, origin, vel, ownerId).id;
        },
        /** Unit throw direction that lands on target (pass the same speed to throw()). */
        aimAt(origin, target, speed) { return solveThrowDir(origin, target, speed ?? THROWABLES.frag.throwSpeed); },
        spawnExplosion(pos, opts = {}) { return explode(ctx, pos, opts); },
        damageProp(id, amount, attackerId = 'world') { return damageProp(ctx, findProp(ctx.state, id), amount, attackerId); },
        /** Live grenades (for AI "Grenade!" reactions / HUD danger indicator). */
        live() { return (ctx.state.projectiles || []).filter((g) => g.kind === 'grenade'); },
      };
      // weapons emit targetType 'world' with the collider id (= prop id) for barrels
      events.on('hit', (h) => {
        if (!h || h.explosive || !h.targetId) return;
        if (h.targetType !== 'world' && h.targetType !== 'prop') return;
        const prop = findProp(ctx.state, h.targetId);
        if (!prop || !prop.alive) return;
        const amount = h.damage > 0 ? h.damage : (BULLET_FALLBACK_DAMAGE[h.weaponId] ?? 28);
        damageProp(ctx, prop, amount, h.attackerId ?? 'world');
      });
    },
    onMissionLoad(ctx, mission, level) {
      ctx.state.projectiles = [];
      spawnBarrels(ctx, level);
      if (ctx.state.player) ctx.state.player.throwCooldown = 0;
    },
    onCheckpointRestore(ctx) {
      ensureState(ctx.state);
      rebuildBarrelColliders(ctx);
    },
    update(ctx, dt) {
      const { state, input } = ctx;
      ensureState(state);
      const p = state.player;
      if (p) {
        p.throwCooldown = Math.max(0, (p.throwCooldown || 0) - dt);
        if (p.alive && !p.interacting && p.throwCooldown <= 0 && input) {
          if (input.pressed?.('frag')) playerThrow(ctx, 'frag');
          else if (input.pressed?.('tactical')) playerThrow(ctx, 'flash');
        }
      }
      // grenades
      const list = state.projectiles;
      let removed = false;
      for (let i = 0; i < list.length; i++) {
        const g = list[i];
        if (g.kind && g.kind !== 'grenade') continue;
        g.age += dt;
        stepGrenade(ctx, g, dt);
        g.fuse -= dt;
        if (g.fuse <= 1e-9) { g.detonated = true; removed = true; detonate(ctx, g); }
      }
      if (removed) state.projectiles = state.projectiles.filter((g) => !g.detonated);
      // barrels: cook-off and chain reactions
      updateExplosives(ctx, dt);
    },
  };
}

// ===========================================================================
// VIEW
// ===========================================================================

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function makeGrenadeMaterials(THREE, materials) {
  const std = (color, roughness, metalness) => new THREE.MeshStandardMaterial({ color, roughness, metalness });
  return {
    olive: std(0x4a5237, 0.62, 0.28),
    oliveLight: std(0x5d6646, 0.5, 0.4),
    steel: materials?.get?.('gun_metal') || std(0x7d807c, 0.38, 0.85),
    brass: std(0x9b8450, 0.35, 0.8),
    dark: std(0x101112, 0.9, 0.1),
    flashBody: std(0x2e3130, 0.55, 0.35),
    flashBand: std(0x8c8a7e, 0.7, 0.1),
  };
}

/** Pineapple-pattern body: sphere displaced into raised segments with grooves. */
function fragBodyGeometry(THREE) {
  const r = 0.03, stretch = 1.2;
  const geo = new THREE.SphereGeometry(r, 40, 30);
  const pos = geo.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const yn = v.y / r; // -1..1
    const a = Math.atan2(v.z, v.x);
    const gv = Math.pow(Math.abs(Math.cos(a * 4)), 14);           // 8 vertical grooves
    const gh = Math.pow(Math.abs(Math.cos(yn * Math.PI * 2.5)), 14); // 5 horizontal grooves
    const pole = 1 - smoothstep(0.72, 0.93, Math.abs(yn));
    const k = 1 - 0.075 * Math.max(gv, gh) * pole;
    v.x *= k; v.z *= k; v.y *= stretch * (1 - 0.03 * gh * pole);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  return geo;
}

/** Fuse head + spoon + pin ring shared by both grenades. bodyTop = y of the body top. */
function addFuseAssembly(THREE, group, m, bodyTop, bodyRadius) {
  const fuse = new THREE.Mesh(new THREE.CylinderGeometry(0.0085, 0.0105, 0.02, 14), m.steel);
  fuse.position.y = bodyTop + 0.009; group.add(fuse);
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.0115, 0.0115, 0.006, 14), m.steel);
  cap.position.y = bodyTop + 0.021; group.add(cap);
  const striker = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.012, 0.014), m.steel);
  striker.position.set(0.008, bodyTop + 0.018, 0); group.add(striker);

  // spoon: lever that runs from the fuse head down the side of the body
  const spoon = new THREE.Group(); spoon.name = 'spoon';
  const top = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.0025, 0.012), m.oliveLight);
  top.position.set(0.012, bodyTop + 0.025, 0); spoon.add(top);
  const bend = new THREE.Mesh(new THREE.BoxGeometry(0.0025, 0.012, 0.012), m.oliveLight);
  bend.position.set(0.0225, bodyTop + 0.019, 0); spoon.add(bend);
  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.0025, 0.05, 0.011), m.oliveLight);
  arm.position.set(bodyRadius + 0.0045, bodyTop - 0.022, 0); arm.rotation.z = 0.12; spoon.add(arm);
  group.add(spoon);

  // safety pin through the fuse and its pull ring
  const pinG = new THREE.Group(); pinG.name = 'pin';
  const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.0012, 0.0012, 0.03, 6), m.brass);
  pin.rotation.x = Math.PI / 2; pin.position.set(-0.002, bodyTop + 0.012, 0); pinG.add(pin);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.0095, 0.0013, 6, 22), m.brass);
  ring.position.set(-0.004, bodyTop + 0.006, 0.022); ring.rotation.set(0.25, 0.35, 0.4); pinG.add(ring);
  group.add(pinG);
  return { spoon, pin: pinG };
}

/**
 * Detailed grenade model (metres, origin at the centre of the body, +Y = fuse).
 * opts.armed: thrown grenade (spoon and pin gone). Exported for the viewmodel (M1).
 */
export function createGrenadeModel(THREE, type, materials, opts = {}) {
  const m = opts.mats || makeGrenadeMaterials(THREE, materials);
  const g = new THREE.Group();
  g.name = `grenade_${type}`;
  let parts;
  if (type === 'flash') {
    const h = 0.094, r = 0.021;
    const body = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 28), m.flashBody);
    g.add(body);
    for (const y of [h / 2 - 0.004, -h / 2 + 0.004]) {
      const rim = new THREE.Mesh(new THREE.CylinderGeometry(r + 0.0015, r + 0.0015, 0.007, 28), m.steel);
      rim.position.y = y; g.add(rim);
    }
    const band = new THREE.Mesh(new THREE.CylinderGeometry(r + 0.0004, r + 0.0004, 0.008, 28), m.flashBand);
    band.position.y = -0.012; g.add(band);
    // venting ports: two staggered rows of dark recessed holes
    // one instanced draw call for all 16 ports
    const ports = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.0042, 0.0042, 0.003, 10), m.dark, 16);
    const o = new THREE.Object3D();
    for (let row = 0, k = 0; row < 2; row++) {
      for (let i = 0; i < 8; i++, k++) {
        const a = (i + row * 0.5) / 8 * Math.PI * 2;
        o.position.set(Math.cos(a) * (r - 0.0008), 0.012 + row * 0.018, Math.sin(a) * (r - 0.0008));
        o.rotation.set(0, -a, Math.PI / 2);
        o.updateMatrix();
        ports.setMatrixAt(k, o.matrix);
      }
    }
    ports.instanceMatrix.needsUpdate = true;
    g.add(ports);
    parts = addFuseAssembly(THREE, g, m, h / 2, r);
  } else {
    const body = new THREE.Mesh(fragBodyGeometry(THREE), m.olive);
    g.add(body);
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.013, 0.006, 16), m.oliveLight);
    collar.position.y = 0.034; g.add(collar);
    parts = addFuseAssembly(THREE, g, m, 0.036, 0.03);
  }
  if (opts.armed) { parts.spoon.visible = false; parts.pin.visible = false; }
  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return g;
}

function makeFlameTexture(THREE) {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas'); c.width = 64; c.height = 128;
  const x = c.getContext('2d');
  const grd = x.createRadialGradient(32, 100, 2, 32, 82, 56);
  grd.addColorStop(0, 'rgba(255,236,190,1)');
  grd.addColorStop(0.25, 'rgba(255,170,70,0.95)');
  grd.addColorStop(0.6, 'rgba(200,70,20,0.45)');
  grd.addColorStop(1, 'rgba(60,20,10,0)');
  x.fillStyle = grd; x.fillRect(0, 0, 64, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function createThrowableViewSystem() {
  let THREE = null, root = null, mats = null, flameTex = null, flameMat = null, huskMat = null;
  const grenades = new Map(); // id -> { obj, q (spin), axis, rate }
  const barrels = new Map();  // id -> { obj, husk, flame }
  const templates = {};

  function template(type) {
    if (!templates[type]) templates[type] = createGrenadeModel(THREE, type, null, { mats, armed: true });
    return templates[type];
  }

  function clearBarrels() {
    for (const b of barrels.values()) { root.remove(b.obj); if (b.husk) root.remove(b.husk); if (b.flame) root.remove(b.flame); }
    barrels.clear();
  }
  function clearGrenades() {
    for (const g of grenades.values()) root.remove(g.obj);
    grenades.clear();
  }

  function makeHusk(prop, seed) {
    const s = prop.scale || 1;
    const husk = new THREE.Group();
    const shell = new THREE.Mesh(new THREE.CylinderGeometry(0.29 * s, 0.3 * s, 0.24 * s, 18, 1, true), huskMat);
    shell.position.y = 0.12 * s; husk.add(shell);
    const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.28 * s, 0.28 * s, 0.015, 18), huskMat);
    const a = (seed % 628) / 100;
    lid.position.set(Math.cos(a) * 0.75 * s, 0.03, Math.sin(a) * 0.75 * s);
    lid.rotation.set(0.35, a, 0.2); husk.add(lid);
    husk.position.set(prop.pos.x, prop.pos.y, prop.pos.z);
    husk.rotation.set(((seed >> 3) % 20 - 10) * 0.01, prop.yaw || 0, ((seed >> 7) % 20 - 10) * 0.01);
    husk.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    return husk;
  }

  function makeFlame(prop, seed) {
    const s = prop.scale || 1;
    const flame = new THREE.Group();
    for (let i = 0; i < 2; i++) {
      const q = new THREE.Mesh(new THREE.PlaneGeometry(0.32 * s, 0.62 * s), flameMat);
      q.rotation.y = i * Math.PI / 2; q.position.y = 0.26 * s; flame.add(q);
    }
    const a = (seed % 628) / 100;
    flame.position.set(prop.pos.x + Math.cos(a) * 0.18 * s, prop.pos.y + BARREL.height * s - 0.02, prop.pos.z + Math.sin(a) * 0.18 * s);
    flame.renderOrder = 5;
    return flame;
  }

  function syncBarrels(ctx, t) {
    const props = ctx.state.props || [];
    const seen = new Set();
    for (const prop of props) {
      if (!prop?.id) continue;
      seen.add(prop.id);
      let b = barrels.get(prop.id);
      const seed = hashStr(prop.id);
      if (!b) {
        let obj = null;
        try {
          // createPropMesh is O3's (detailed drum with hazard markings); fallback below if it throws.
          obj = createPropMesh(THREE, prop.kind, ctx.materials, { seed, damaged: false });
        } catch (err) { obj = null; }
        if (!obj) {
          obj = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.9, 20), new THREE.MeshStandardMaterial({ color: 0x8e2a1c, roughness: 0.6, metalness: 0.4 }));
          obj.position.y = 0.45;
          const wrap = new THREE.Group(); wrap.add(obj); obj = wrap;
        }
        obj.position.set(prop.pos.x, prop.pos.y, prop.pos.z);
        obj.rotation.y = prop.yaw || 0;
        obj.scale.setScalar(prop.scale || 1);
        obj.name = prop.id;
        obj.userData.propId = prop.id;
        obj.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
        root.add(obj);
        b = { obj, husk: null, flame: null, seed };
        barrels.set(prop.id, b);
      }
      b.obj.visible = !!prop.alive;
      if (!prop.alive) {
        if (!b.husk) { b.husk = makeHusk(prop, seed); root.add(b.husk); }
        b.husk.visible = true;
      } else if (b.husk) b.husk.visible = false;
      const burning = prop.alive && prop.burning && flameMat;
      if (burning && !b.flame) { b.flame = makeFlame(prop, seed); root.add(b.flame); }
      if (b.flame) {
        b.flame.visible = !!burning;
        if (burning) {
          const fl = 0.85 + 0.25 * Math.sin(t * 31 + seed) * Math.sin(t * 17.3 + seed * 0.37) + Math.random() * 0.08;
          b.flame.scale.set(1 + 0.12 * Math.sin(t * 23 + seed), fl, 1);
          const cam = ctx.camera;
          if (cam) b.flame.rotation.y = Math.atan2(cam.position.x - b.flame.position.x, cam.position.z - b.flame.position.z);
        }
      }
    }
    for (const [id, b] of barrels) {
      if (seen.has(id)) continue;
      root.remove(b.obj); if (b.husk) root.remove(b.husk); if (b.flame) root.remove(b.flame);
      barrels.delete(id);
    }
  }

  function syncGrenades(ctx, dt, alpha) {
    const list = ctx.state.projectiles || [];
    const seen = new Set();
    for (const g of list) {
      if (g.kind && g.kind !== 'grenade') continue;
      seen.add(g.id);
      let v = grenades.get(g.id);
      if (!v) {
        const obj = template(g.type).clone();
        const seed = g.seed || hashStr(g.id);
        // initial orientation: as held, tipped forward along the throw
        obj.rotation.set(((seed % 100) / 100 - 0.5) * 0.6, (seed % 628) / 100, -0.4);
        root.add(obj);
        const rate = 9 + (seed % 900) / 100; // rad/s tumble in flight
        v = { obj, rate, seed, axis: new THREE.Vector3(), q: new THREE.Quaternion(), tmp: new THREE.Vector3() };
        grenades.set(g.id, v);
      }
      const a = alpha ?? 1;
      const pp = g.prevPos || g.pos;
      v.obj.position.set(pp.x + (g.pos.x - pp.x) * a, pp.y + (g.pos.y - pp.y) * a, pp.z + (g.pos.z - pp.z) * a);
      const sp = Math.hypot(g.vel.x, g.vel.y, g.vel.z);
      if (!g.resting && sp > 0.05) {
        const hx = g.vel.x, hz = g.vel.z;
        if (g.grounded) {
          // rolling: spin about the body's own long axis, rate from ground speed
          const def = THROWABLES[g.type] || THROWABLES.frag;
          v.obj.rotateY(Math.min(60, Math.hypot(hx, hz) / def.collisionRadius * 0.5) * dt);
        } else {
          // in flight: tumble about the axis perpendicular to travel, cross(up, vel)
          v.axis.set(hz, 0, -hx);
          if (v.axis.lengthSq() < 1e-8) v.axis.set(1, 0, 0);
          v.axis.normalize();
          v.q.setFromAxisAngle(v.axis, v.rate * dt);
          v.obj.quaternion.premultiply(v.q);
        }
      }
      if (g.grounded || g.resting) {
        // settle onto its side: bring the local fuse axis level with the ground
        v.tmp.set(0, 1, 0).applyQuaternion(v.obj.quaternion);
        const target = v.tmp.clone(); target.y = 0;
        if (target.lengthSq() < 1e-6) target.set(1, 0, 0);
        target.normalize();
        v.q.setFromUnitVectors(v.tmp, target);
        const settle = new THREE.Quaternion().slerp(v.q, 1 - Math.exp(-12 * dt));
        v.obj.quaternion.premultiply(settle);
      }
    }
    for (const [id, v] of grenades) {
      if (seen.has(id)) continue;
      root.remove(v.obj);
      grenades.delete(id);
    }
  }

  let elapsed = 0;

  return {
    name: 'throwablesView',
    init(ctx) {
      THREE = ctx.THREE;
      if (!THREE || !ctx.scene) return;
      root = new THREE.Group();
      root.name = 'throwables';
      ctx.scene.add(root);
      mats = makeGrenadeMaterials(THREE, ctx.materials);
      huskMat = new THREE.MeshStandardMaterial({ color: 0x241a15, roughness: 0.95, metalness: 0.3, side: THREE.DoubleSide });
      flameTex = makeFlameTexture(THREE);
      if (flameTex) {
        flameMat = new THREE.MeshBasicMaterial({ map: flameTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false });
      }
      // view hints for other view systems (viewmodel grenade in hand, HUD)
      ctx.services.throwablesView = {
        createModel: (type, opts = {}) => createGrenadeModel(THREE, type, ctx.materials, { mats, ...opts }),
        barrelObject: (id) => barrels.get(id)?.obj || null,
      };
    },
    onMissionLoad() { if (root) { clearGrenades(); clearBarrels(); } },
    onCheckpointRestore() { if (root) { clearGrenades(); clearBarrels(); } },
    frame(ctx, frameDt, alpha) {
      if (!root) return;
      const dt = Math.min(0.1, frameDt || 0);
      elapsed += dt;
      syncGrenades(ctx, ctx.state.mode === 'paused' ? 0 : dt, alpha);
      syncBarrels(ctx, elapsed);
    },
  };
}
