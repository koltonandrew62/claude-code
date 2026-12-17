// Collision world (owned by the player/physics agent). Static geometry is a list of
// axis-aligned boxes; characters are capsules; raycasts also test enemy hitboxes
// (capsule body + head sphere) and the player. Pure logic: runs in Node.
import { clamp } from '../core/math.js';

export const PLAYER_RADIUS = 0.35;
export const ENEMY_RADIUS = 0.35;
export const STAND_HEIGHT = 1.8;
export const CROUCH_HEIGHT = 1.15;
export const STEP_HEIGHT = 0.45;

/** Ray vs AABB slab test. Returns {t, normal} or null. */
export function rayAABB(o, d, box, maxDist) {
  let tmin = 0, tmax = maxDist, nx = 0, ny = 0, nz = 0;
  for (const ax of ['x', 'y', 'z']) {
    const inv = 1 / (d[ax] || 1e-12);
    let t1 = (box.min[ax] - o[ax]) * inv, t2 = (box.max[ax] - o[ax]) * inv;
    let sgn = -1;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; sgn = 1; }
    if (t1 > tmin) { tmin = t1; nx = ny = nz = 0; if (ax === 'x') nx = sgn; else if (ax === 'y') ny = sgn; else nz = sgn; }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }
  if (tmin <= 0 && (o.x >= box.min.x && o.x <= box.max.x && o.y >= box.min.y && o.y <= box.max.y && o.z >= box.min.z && o.z <= box.max.z)) return null; // started inside
  return { t: tmin, normal: { x: nx, y: ny, z: nz } };
}

/** Ray vs sphere. */
export function raySphere(o, d, c, r, maxDist) {
  const ox = o.x - c.x, oy = o.y - c.y, oz = o.z - c.z;
  const b = ox * d.x + oy * d.y + oz * d.z;
  const cc = ox * ox + oy * oy + oz * oz - r * r;
  const disc = b * b - cc;
  if (disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  if (t < 0 || t > maxDist) return null;
  return t;
}

/** Ray vs vertical capsule (approximated as cylinder + caps via closest-approach test). */
export function rayCapsuleY(o, d, base, radius, height, maxDist) {
  // sample-free analytic: treat as infinite cylinder clipped by y range, plus end spheres
  const ox = o.x - base.x, oz = o.z - base.z;
  const a = d.x * d.x + d.z * d.z;
  let best = null;
  if (a > 1e-9) {
    const b = ox * d.x + oz * d.z, c = ox * ox + oz * oz - radius * radius;
    const disc = b * b - a * c;
    if (disc >= 0) {
      const t = (-b - Math.sqrt(disc)) / a;
      const y = o.y + d.y * t;
      if (t >= 0 && t <= maxDist && y >= base.y + radius && y <= base.y + height - radius) best = t;
    }
  }
  for (const cy of [base.y + radius, base.y + height - radius]) {
    const t = raySphere(o, d, { x: base.x, y: cy, z: base.z }, radius, maxDist);
    if (t !== null && (best === null || t < best)) best = t;
  }
  return best;
}

export function enemyHeight(e) { return e.stance === 'crouch' ? CROUCH_HEIGHT : STAND_HEIGHT; }
export function enemyHeadCenter(e) { const h = enemyHeight(e); return { x: e.pos.x, y: e.pos.y + h - 0.17, z: e.pos.z }; }

export function createWorld() {
  const world = {
    colliders: [],          // { min, max, surface, id?, kind? }
    state: null,
    bounds: { min: { x: -500, y: -50, z: -500 }, max: { x: 500, y: 200, z: 500 } },
    bindState(state) { world.state = state; },
    clear() { world.colliders.length = 0; },
    addCollider(c) { world.colliders.push(c); return c; },
    addColliders(list) { for (const c of list) world.colliders.push(c); },
    removeCollider(id) { const i = world.colliders.findIndex((c) => c.id === id); if (i >= 0) world.colliders.splice(i, 1); },
    setBounds(b) { world.bounds = b; },

    /**
     * Raycast against static geometry, enemies and (optionally) the player.
     * opts: { enemies=true, player=false, ignoreEnemyId=null, ignoreColliderIds=[] }
     * returns { hit, distance, point, normal, type:'world'|'enemy'|'player', id, surface, headshot }
     */
    raycast(origin, dir, maxDist = 500, opts = {}) {
      const { enemies = true, player = false, ignoreEnemyId = null } = opts;
      let best = { hit: false, distance: maxDist, point: null, normal: null, type: null, id: null, surface: null, headshot: false };
      for (const c of world.colliders) {
        if (opts.ignoreColliderIds && c.id && opts.ignoreColliderIds.includes(c.id)) continue;
        const r = rayAABB(origin, dir, c, best.distance);
        if (r && r.t < best.distance) best = { hit: true, distance: r.t, normal: r.normal, type: 'world', id: c.id || null, surface: c.surface || 'concrete', headshot: false };
      }
      const st = world.state;
      if (st && enemies) {
        for (const e of st.enemies) {
          if (!e.alive || e.id === ignoreEnemyId) continue;
          const head = raySphere(origin, dir, enemyHeadCenter(e), 0.16, best.distance);
          if (head !== null && head < best.distance) { best = { hit: true, distance: head, normal: null, type: 'enemy', id: e.id, surface: 'flesh', headshot: true }; }
          const body = rayCapsuleY(origin, dir, e.pos, ENEMY_RADIUS, enemyHeight(e) - 0.3, best.distance);
          if (body !== null && body < best.distance) { best = { hit: true, distance: body, normal: null, type: 'enemy', id: e.id, surface: 'flesh', headshot: false }; }
        }
      }
      if (st && player && st.player.alive) {
        const h = st.player.stance === 'crouch' ? CROUCH_HEIGHT : STAND_HEIGHT;
        const t = rayCapsuleY(origin, dir, st.player.pos, PLAYER_RADIUS, h, best.distance);
        if (t !== null && t < best.distance) best = { hit: true, distance: t, normal: null, type: 'player', id: 'player', surface: 'flesh', headshot: false };
      }
      if (best.hit) {
        best.point = { x: origin.x + dir.x * best.distance, y: origin.y + dir.y * best.distance, z: origin.z + dir.z * best.distance };
        if (!best.normal) best.normal = { x: -dir.x, y: -dir.y, z: -dir.z };
      }
      return best;
    },

    /** True if nothing static blocks the segment a→b. */
    lineOfSight(a, b) {
      const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
      const d = Math.hypot(dx, dy, dz) || 1e-6;
      const r = world.raycast(a, { x: dx / d, y: dy / d, z: dz / d }, d, { enemies: false, player: false });
      return !r.hit;
    },

    /**
     * Move a vertical capsule (feet at pos) by delta with collide-and-slide against AABBs,
     * step-up for small ledges, and ground snapping. Returns new pos and contact flags.
     */
    moveCapsule(pos, radius, height, delta) {
      const p = { x: pos.x, y: pos.y, z: pos.z };
      const out = { pos: p, grounded: false, hitCeiling: false, hitWall: false };
      const overl = (c) => p.x + radius > c.min.x && p.x - radius < c.max.x && p.z + radius > c.min.z && p.z - radius < c.max.z && p.y + height > c.min.y && p.y < c.max.y;
      // horizontal axes
      for (const ax of ['x', 'z']) {
        p[ax] += delta[ax];
        for (const c of world.colliders) {
          if (!overl(c)) continue;
          // step up?
          const stepUp = c.max.y - p.y;
          if (stepUp > 0 && stepUp <= STEP_HEIGHT) {
            const saveY = p.y; p.y = c.max.y + 0.001;
            if (!world.colliders.some((o) => o !== c && overl(o))) continue;
            p.y = saveY;
          }
          out.hitWall = true;
          if (delta[ax] > 0) p[ax] = c.min[ax] - radius - 0.001; else if (delta[ax] < 0) p[ax] = c.max[ax] + radius + 0.001;
          else { // already overlapping: push out along the shallower side
            const pushMin = p[ax] + radius - c.min[ax], pushMax = c.max[ax] - (p[ax] - radius);
            p[ax] += pushMin < pushMax ? -pushMin - 0.001 : pushMax + 0.001;
          }
        }
      }
      // vertical
      p.y += delta.y;
      for (const c of world.colliders) {
        if (!overl(c)) continue;
        if (delta.y <= 0) { p.y = c.max.y; out.grounded = true; }
        else { p.y = c.min.y - height - 0.001; out.hitCeiling = true; }
      }
      if (p.y <= 0) { p.y = 0; out.grounded = true; } // ground plane at y=0
      // keep within level bounds
      p.x = clamp(p.x, world.bounds.min.x + radius, world.bounds.max.x - radius);
      p.z = clamp(p.z, world.bounds.min.z + radius, world.bounds.max.z - radius);
      return out;
    },

    /** Highest walkable surface below (x, fromY, z). */
    groundHeight(x, z, fromY = 100) {
      let h = 0;
      for (const c of world.colliders) {
        if (x >= c.min.x && x <= c.max.x && z >= c.min.z && z <= c.max.z && c.max.y <= fromY + 0.01 && c.max.y > h) h = c.max.y;
      }
      return h;
    },
  };
  return world;
}
