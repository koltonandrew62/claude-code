// Explosives (owned by O4): blast damage model, explosive barrels (dynamic props)
// and chain reactions. Pure simulation code — no DOM, no three.js, seeded ctx.rng only.
//
// Damage routing (see docs/CONTRACTS.md):
//   'explosion' {position, radius, damage, source, kind, weaponId} is emitted FIRST. The AI (A1)
//     and the player system (A4) both apply blast damage from that event themselves.
//   enemies -> also 'hit' {targetType:'enemy', explosive:true} for hit markers / telemetry; the AI
//     ignores explosive hits in the same tick as an 'explosion', so there is no double damage.
//   player  -> NO 'hit' by default (A4 already takes blast damage from 'explosion'; a second
//     path would double it). Set EXPLOSION_ROUTING.playerHit = true if A4 stops doing that.
//   barrels -> handled here (state.props), never via events
// Every blast 'hit' carries explosive:true, sourcePos, fromDir (unit vector from the
// target TOWARD the blast: where the damage came from) and blastDir (the opposite).
import { propColliders, DYNAMIC_PROP_KINDS } from '../objects/props.js';
import { clamp } from '../core/math.js';
import { allocId } from '../core/state.js';

/** Tuning for explosive barrels (red fuel drums). */
export const BARREL = {
  kind: 'barrel_explosive',
  hp: 50,
  radius: 6.5,            // blast radius (m)
  innerRadius: 1.4,       // full damage inside this
  damage: 150,
  chainDelay: [0.15, 0.35], // seconds between a blast reaching a barrel and it going up
  burnThreshold: 0.5,     // below this hp fraction a punctured barrel burns...
  burnDps: 14,            // ...and cooks off at this rate
  halfWidth: 0.3,
  height: 0.9,
};

/** Bullet damage used when a weapon reports 0 damage against world geometry. */
export const BULLET_FALLBACK_DAMAGE = { pistol: 24, smg: 22, rifle: 30, lmg: 32, shotgun: 14, sniper: 95, melee: 10 };

const BLAST_LIFT = 0.22;

/** Which blast results are also sent as 'hit' events (see header). */
export const EXPLOSION_ROUTING = { enemyHit: true, playerHit: false }; // raise blast origin so grenades lying on a surface still see over it

/**
 * Normalised blast falloff: 1 inside `inner`, eased down to 0 at `radius`.
 * Shape: (1 - t)^1.7 so damage drops fast past the lethal core.
 */
export function blastFalloff(dist, radius, inner = radius * 0.22, exponent = 1.7) {
  if (!(radius > 0) || dist >= radius) return 0;
  if (dist <= inner) return 1;
  const t = (dist - inner) / Math.max(1e-6, radius - inner);
  return Math.pow(1 - t, exponent);
}

/** Damage at a distance for a blast of maxDamage/radius (no cover). */
export function explosionDamage(maxDamage, dist, radius, inner) {
  return maxDamage * blastFalloff(dist, radius, inner);
}

const unit = (dx, dy, dz) => { const l = Math.hypot(dx, dy, dz) || 1; return { x: dx / l, y: dy / l, z: dz / l }; };

function clear(world, a, b) {
  if (typeof world?.lineOfSight !== 'function') return true;
  return world.lineOfSight(a, b);
}

/**
 * Exposure of a body to a blast: samples feet/chest/head and returns the nearest
 * visible sample distance and the fraction of samples with line of sight.
 */
function exposure(world, origin, samples) {
  let visible = 0, nearest = Infinity;
  for (const s of samples) {
    const d = Math.hypot(s.x - origin.x, s.y - origin.y, s.z - origin.z);
    if (clear(world, origin, s)) { visible++; if (d < nearest) nearest = d; }
  }
  return { fraction: visible / samples.length, nearest };
}

function bodySamples(pos, height) {
  return [
    { x: pos.x, y: pos.y + 0.3, z: pos.z },
    { x: pos.x, y: pos.y + height * 0.55, z: pos.z },
    { x: pos.x, y: pos.y + height - 0.15, z: pos.z },
  ];
}

// ---------------------------------------------------------------------------
// Barrels
// ---------------------------------------------------------------------------

export function isDynamicProp(kind) {
  return (DYNAMIC_PROP_KINDS || ['barrel_explosive']).includes(kind);
}

/** AABB collider for a barrel prop (id = prop id so weapon hits can find it). */
export function barrelCollider(prop) {
  let c = null;
  try { c = propColliders(prop.kind, prop.pos, prop.yaw || 0, prop.scale || 1)?.[0] || null; } catch { c = null; }
  if (!c) {
    const s = prop.scale || 1, h = BARREL.halfWidth * s;
    c = { min: { x: prop.pos.x - h, y: prop.pos.y, z: prop.pos.z - h }, max: { x: prop.pos.x + h, y: prop.pos.y + BARREL.height * s, z: prop.pos.z + h }, surface: 'metal' };
  }
  return { min: { ...c.min }, max: { ...c.max }, surface: c.surface || 'metal', kind: prop.kind, id: prop.id };
}

export function barrelCenter(prop) {
  const s = prop.scale || 1;
  return { x: prop.pos.x, y: prop.pos.y + BARREL.height * s * 0.5, z: prop.pos.z };
}

/** Create state.props from level.props (dynamic kinds only) and add their colliders. */
export function spawnBarrels(ctx, level) {
  const { state, world } = ctx;
  state.props = [];
  for (const p of level?.props || []) {
    if (!isDynamicProp(p.kind)) continue;
    const prop = {
      id: allocId(state, 'prop_'),
      kind: p.kind,
      pos: { x: p.pos.x, y: p.pos.y || 0, z: p.pos.z },
      yaw: p.yaw || 0,
      scale: p.scale || 1,
      hp: BARREL.hp, maxHp: BARREL.hp,
      alive: true,
      burning: false,   // punctured and cooking off (view shows a jet of flame)
      fuse: null,       // seconds until detonation once fatally damaged
      lastAttacker: null,
      lastHitTick: -1,
      destroyedTick: -1,
    };
    state.props.push(prop);
    world?.addCollider?.(barrelCollider(prop));
  }
  return state.props;
}

/** After a checkpoint restore: colliders of live barrels come back, dead ones stay gone. */
export function rebuildBarrelColliders(ctx) {
  const { state, world } = ctx;
  if (!Array.isArray(state.props)) state.props = [];
  for (const prop of state.props) {
    world?.removeCollider?.(prop.id);
    if (prop.alive) world?.addCollider?.(barrelCollider(prop));
  }
}

export function findProp(state, id) {
  if (!id || !Array.isArray(state.props)) return null;
  for (const p of state.props) if (p.id === id) return p;
  return null;
}

/**
 * Damage a barrel. Lethal damage arms its fuse (immediate for bullets, a short
 * randomised delay for blasts so chains ripple instead of popping in one frame).
 */
export function damageProp(ctx, prop, amount, attacker = 'world', { fromBlast = false } = {}) {
  const { state, events, rng } = ctx;
  if (!prop || !prop.alive || prop.fuse !== null || !(amount > 0)) return false;
  prop.hp -= amount;
  prop.lastAttacker = attacker ?? prop.lastAttacker;
  prop.lastHitTick = state.time.tick;
  if (prop.hp <= 0) {
    prop.hp = 0;
    const [a, b] = BARREL.chainDelay;
    prop.fuse = fromBlast ? (rng ? rng.range(a, b) : (a + b) / 2) : 0;
  } else if (prop.hp < prop.maxHp * BARREL.burnThreshold && !prop.burning) {
    prop.burning = true;
    events.emit('prop:burning', { id: prop.id, kind: prop.kind, position: barrelCenter(prop) });
  }
  events.emit('prop:damaged', { id: prop.id, kind: prop.kind, hp: prop.hp, attackerId: attacker });
  return true;
}

function detonateBarrel(ctx, prop) {
  const { state, world, events } = ctx;
  prop.alive = false;
  prop.hp = 0;
  prop.burning = false;
  prop.fuse = null;
  prop.destroyedTick = state.time.tick;
  world?.removeCollider?.(prop.id);
  const center = barrelCenter(prop);
  events.emit('prop:destroyed', { id: prop.id, kind: prop.kind, position: center, attackerId: prop.lastAttacker });
  spawnExplosion(ctx, center, {
    radius: BARREL.radius, damage: BARREL.damage, inner: BARREL.innerRadius,
    source: prop.lastAttacker || 'world', persistent: true, kind: 'barrel', weaponId: 'barrel', propId: prop.id,
  });
}

/** Tick barrels: cook-off burn and armed fuses. */
export function updateExplosives(ctx, dt) {
  const props = ctx.state.props;
  if (!Array.isArray(props) || !props.length) return;
  for (const prop of props) {
    if (!prop.alive) continue;
    if (prop.burning && prop.fuse === null) {
      prop.hp -= BARREL.burnDps * dt;
      if (prop.hp <= 0) { prop.hp = 0; prop.fuse = 0; }
    }
    if (prop.fuse !== null) {
      prop.fuse -= dt;
      if (prop.fuse <= 1e-9) detonateBarrel(ctx, prop);
    }
  }
}

// ---------------------------------------------------------------------------
// Blasts
// ---------------------------------------------------------------------------

/**
 * Apply blast damage around pos: enemies and player via 'hit' events (line of sight
 * and partial cover via three body samples), barrels directly, loose grenades get
 * shoved. Returns a summary (used by tests and telemetry).
 */
export function applyBlast(ctx, pos, opts = {}) {
  const { state, events, world } = ctx;
  const radius = opts.radius ?? 6;
  const maxDamage = opts.damage ?? 120;
  const inner = opts.inner ?? radius * 0.22;
  const source = opts.source ?? 'world';
  const weaponId = opts.weaponId ?? 'explosion';
  const origin = { x: pos.x, y: pos.y + BLAST_LIFT, z: pos.z };
  const summary = { enemies: [], player: 0, props: [] };
  if (!(maxDamage > 0) || !(radius > 0)) return summary;

  const hitFor = (targetType, targetId, point, damage) => {
    const fromDir = unit(origin.x - point.x, origin.y - point.y, origin.z - point.z);
    events.emit('hit', {
      attackerId: source, targetType, targetId, point, normal: { x: -fromDir.x, y: -fromDir.y, z: -fromDir.z },
      surface: 'flesh', damage, headshot: false, weaponId,
      explosive: true, fromDir, blastDir: { x: -fromDir.x, y: -fromDir.y, z: -fromDir.z },
      sourcePos: { x: pos.x, y: pos.y, z: pos.z }, radius,
    });
  };

  // enemies (snapshot the list: hit handlers may mutate it)
  for (const e of [...(state.enemies || [])]) {
    if (!e?.alive || !e.pos) continue;
    const h = e.stance === 'crouch' ? 1.15 : 1.8;
    const dx = e.pos.x - origin.x, dz = e.pos.z - origin.z;
    if (Math.hypot(dx, dz) > radius + 1) continue;
    const ex = exposure(world, origin, bodySamples(e.pos, h));
    if (!ex.fraction) continue;
    const dmg = maxDamage * blastFalloff(ex.nearest, radius, inner) * (0.45 + 0.55 * ex.fraction);
    if (dmg < 1) continue;
    const chest = { x: e.pos.x, y: e.pos.y + h * 0.55, z: e.pos.z };
    summary.enemies.push({ id: e.id, damage: dmg, distance: ex.nearest });
    if (EXPLOSION_ROUTING.enemyHit) hitFor('enemy', e.id, chest, dmg);
  }

  // player
  const p = state.player;
  if (p?.alive && p.pos) {
    const h = p.stance === 'crouch' ? 1.15 : 1.8;
    if (Math.hypot(p.pos.x - origin.x, p.pos.z - origin.z) <= radius + 1) {
      const ex = exposure(world, origin, bodySamples(p.pos, h));
      if (ex.fraction) {
        const dmg = maxDamage * blastFalloff(ex.nearest, radius, inner) * (0.45 + 0.55 * ex.fraction);
        if (dmg >= 1) {
          const chest = { x: p.pos.x, y: p.pos.y + h * 0.55, z: p.pos.z };
          summary.player = dmg;
          summary.playerFromDir = unit(origin.x - chest.x, origin.y - chest.y, origin.z - chest.z);
          if (EXPLOSION_ROUTING.playerHit) hitFor('player', 'player', chest, dmg);
        }
      }
    }
  }

  // barrels (chain reactions): test LOS to the barrel's skin facing the blast so the
  // barrel's own collider does not occlude itself.
  for (const prop of state.props || []) {
    if (!prop.alive || prop.fuse !== null || prop.id === opts.propId) continue;
    const c = barrelCenter(prop);
    const d = Math.hypot(c.x - origin.x, c.y - origin.y, c.z - origin.z);
    if (d > radius) continue;
    const toBlast = unit(origin.x - c.x, origin.y - c.y, origin.z - c.z);
    const skin = { x: c.x + toBlast.x * (BARREL.halfWidth + 0.12), y: c.y + toBlast.y * 0.3, z: c.z + toBlast.z * (BARREL.halfWidth + 0.12) };
    if (d > 0.9 && !clear(world, origin, skin)) continue;
    const dmg = maxDamage * blastFalloff(Math.max(0, d - BARREL.halfWidth), radius, inner);
    if (dmg < 1) continue;
    summary.props.push({ id: prop.id, damage: dmg });
    damageProp(ctx, prop, dmg, source, { fromBlast: true });
  }

  // loose grenades get kicked around by nearby blasts
  for (const g of state.projectiles || []) {
    if (!g?.pos || !g.vel) continue;
    const d = Math.hypot(g.pos.x - origin.x, g.pos.y - origin.y, g.pos.z - origin.z);
    if (d > radius * 0.6 || d < 1e-3) continue;
    const k = 7 * (1 - d / (radius * 0.6));
    const dir = unit(g.pos.x - origin.x, Math.max(0.35, g.pos.y - origin.y + 0.5), g.pos.z - origin.z);
    g.vel.x += dir.x * k; g.vel.y += dir.y * k; g.vel.z += dir.z * k;
    g.resting = false; g.grounded = false;
  }
  return summary;
}

/**
 * Public explosion entry point (services.throwables.spawnExplosion).
 * opts: { radius=6, damage=120, source='world', persistent=false, kind='generic', weaponId, inner }
 * Emits 'explosion' first (VFX/audio/camera react), then applies damage.
 */
export function spawnExplosion(ctx, pos, opts = {}) {
  const position = { x: pos?.x ?? 0, y: pos?.y ?? 0, z: pos?.z ?? 0 };
  const radius = clamp(opts.radius ?? 6, 0, 60);
  const damage = Math.max(0, opts.damage ?? 120);
  const source = opts.source ?? 'world';
  const weaponId = opts.weaponId || (opts.kind && opts.kind !== 'generic' ? opts.kind : 'explosion');
  ctx.events.emit('explosion', {
    position, radius, damage, source,
    persistent: !!opts.persistent, kind: opts.kind || 'generic', weaponId,
  });
  return applyBlast(ctx, position, { ...opts, radius, damage, source, weaponId });
}
