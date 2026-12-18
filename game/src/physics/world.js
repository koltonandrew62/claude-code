// Collision world (owned by the player/physics agent A4). Static geometry is a list of
// axis-aligned boxes indexed by a uniform XZ grid broadphase; characters are vertical
// capsules (circle footprint in XZ, flat feet); raycasts also test enemy hitboxes
// (capsule body + head sphere), the player and the y=0 ground plane.
// Pure logic: no DOM, no three.js — runs in Node.
import { clamp } from '../core/math.js';

export const PLAYER_RADIUS = 0.35;
export const ENEMY_RADIUS = 0.35;
export const STAND_HEIGHT = 1.8;
export const CROUCH_HEIGHT = 1.15;
export const STEP_HEIGHT = 0.45;
/** Broadphase cell size (metres, XZ). */
export const GRID_CELL = 4;

/** Canonical surfaces (docs/CONTRACTS.md). Collider `surface` values are normalised to these. */
export const SURFACES = ['concrete', 'metal', 'wood', 'sand', 'dirt', 'snow', 'grass', 'glass', 'water', 'flesh', 'asphalt', 'tile'];
const SURFACE_SET = new Set(SURFACES);
const SURFACE_RULES = [
  [/container|metal|steel|iron|rust|corrugat|grate|pipe|tank|gun_|vehicle|car|truck/, 'metal'],
  [/wood|plywood|crate|pallet|plank|timber/, 'wood'],
  [/marble|tile|ceramic/, 'tile'],
  [/sandbag|sand/, 'sand'],
  [/snow|ice/, 'snow'],
  [/grass|foliage|moss|hedge|camo/, 'grass'],
  [/glass|window|screen/, 'glass'],
  [/water|puddle/, 'water'],
  [/asphalt|road|tarmac/, 'asphalt'],
  [/dirt|mud|gravel|soil|earth|tarp|fabric|carpet|canvas|cloth/, 'dirt'],
  [/skin|flesh|uniform/, 'flesh'],
  [/concrete|brick|plaster|stone|rock|cinder|cement|emissive/, 'concrete'],
];
const surfaceCache = new Map();
/** Map any material/surface name to one of SURFACES (default 'concrete'). */
export function normalizeSurface(s) {
  if (!s || typeof s !== 'string') return 'concrete';
  if (SURFACE_SET.has(s)) return s;
  let out = surfaceCache.get(s);
  if (out) return out;
  out = 'concrete';
  const low = s.toLowerCase();
  for (const [re, surf] of SURFACE_RULES) if (re.test(low)) { out = surf; break; }
  surfaceCache.set(s, out);
  return out;
}

// ---------------------------------------------------------------------------------
// Primitive tests (exported, signatures unchanged)

/** Ray vs AABB slab test. Returns {t, normal} or null (null when the ray starts inside). */
export function rayAABB(o, d, box, maxDist) {
  const t = rayBoxT(o, d, box.min, box.max, maxDist);
  if (t < 0) return null;
  return { t, normal: { x: _hitAxis === 0 ? _hitSign : 0, y: _hitAxis === 1 ? _hitSign : 0, z: _hitAxis === 2 ? _hitSign : 0 } };
}

// Allocation-free slab test used by the broadphase. Returns t (>= 0) or -1 and leaves
// the entry face in _hitAxis/_hitSign.
let _hitAxis = -1, _hitSign = 0;
function rayBoxT(o, d, mn, mx, maxDist) {
  let tmin = 0, tmax = maxDist, axis = -1, sign = 0;
  // x
  {
    const inv = 1 / (d.x || 1e-12);
    let t1 = (mn.x - o.x) * inv, t2 = (mx.x - o.x) * inv, s = -1;
    if (t1 > t2) { const k = t1; t1 = t2; t2 = k; s = 1; }
    if (t1 > tmin) { tmin = t1; axis = 0; sign = s; }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return -1;
  }
  {
    const inv = 1 / (d.y || 1e-12);
    let t1 = (mn.y - o.y) * inv, t2 = (mx.y - o.y) * inv, s = -1;
    if (t1 > t2) { const k = t1; t1 = t2; t2 = k; s = 1; }
    if (t1 > tmin) { tmin = t1; axis = 1; sign = s; }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return -1;
  }
  {
    const inv = 1 / (d.z || 1e-12);
    let t1 = (mn.z - o.z) * inv, t2 = (mx.z - o.z) * inv, s = -1;
    if (t1 > t2) { const k = t1; t1 = t2; t2 = k; s = 1; }
    if (t1 > tmin) { tmin = t1; axis = 2; sign = s; }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return -1;
  }
  if (tmin <= 0 && o.x >= mn.x && o.x <= mx.x && o.y >= mn.y && o.y <= mx.y && o.z >= mn.z && o.z <= mx.z) return -1; // started inside
  _hitAxis = axis; _hitSign = sign;
  return tmin;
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

/** Ray vs vertical capsule (cylinder clipped by y range, plus end spheres). */
export function rayCapsuleY(o, d, base, radius, height, maxDist) {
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

/** Squared XZ distance from point (x,z) to the footprint rectangle of box c. */
function rectDist2(x, z, c) {
  const qx = x < c.min.x ? c.min.x : x > c.max.x ? c.max.x : x;
  const qz = z < c.min.z ? c.min.z : z > c.max.z ? c.max.z : z;
  const dx = x - qx, dz = z - qz;
  return dx * dx + dz * dz;
}

const FLOOR_EPS = 1e-3;   // a box top this close above the feet counts as floor, not wall
const SKIN = 1e-4;        // separation left after a push-out
const OVERLAP_EPS = 1e-7; // footprint overlap tolerance (squared metres)
const BIG_CELLS = 1024;   // colliders spanning more cells than this live in a flat list
const KEY_LIM = 32000;

/**
 * @param {object} [opts]
 * @param {number} [opts.cellSize] broadphase cell size (default GRID_CELL)
 */
export function createWorld(opts = {}) {
  const CELL = opts.cellSize > 0 ? opts.cellSize : GRID_CELL;
  const INV = 1 / CELL;

  // ---- broadphase (rebuilt lazily whenever the collider list changes) ----
  let grid = new Map();        // cell key -> [collider index]
  let big = [];                // indices of huge colliders, always tested
  let list = [];               // colliders as indexed by the grid
  let stamps = new Uint32Array(64);
  let stampId = 0;
  let builtFor = null, builtLen = -1, dirty = true;
  const gb = { minx: 0, miny: 0, minz: 0, maxx: 0, maxy: 0, maxz: 0, any: false };

  const cellOf = (v) => { const i = Math.floor(v * INV); return i < -KEY_LIM ? -KEY_LIM : i > KEY_LIM ? KEY_LIM : i; };
  const key = (ix, iz) => (ix + 32768) * 65536 + (iz + 32768);
  const nextStamp = () => { if (++stampId >= 0xfffffff0) { stamps.fill(0); stampId = 1; } return stampId; };
  const validBox = (c) => c && c.min && c.max && Number.isFinite(c.min.x) && Number.isFinite(c.min.y) && Number.isFinite(c.min.z)
    && Number.isFinite(c.max.x) && Number.isFinite(c.max.y) && Number.isFinite(c.max.z);

  function insert(c) {
    if (!validBox(c)) return;
    const idx = list.length;
    list.push(c);
    if (idx >= stamps.length) { const s = new Uint32Array(stamps.length * 2); s.set(stamps); stamps = s; }
    const ix0 = cellOf(c.min.x), ix1 = cellOf(c.max.x), iz0 = cellOf(c.min.z), iz1 = cellOf(c.max.z);
    if ((ix1 - ix0 + 1) * (iz1 - iz0 + 1) > BIG_CELLS) big.push(idx);
    else {
      for (let ix = ix0; ix <= ix1; ix++) for (let iz = iz0; iz <= iz1; iz++) {
        const k = key(ix, iz);
        let a = grid.get(k);
        if (!a) { a = []; grid.set(k, a); }
        a.push(idx);
      }
    }
    if (!gb.any) { gb.minx = c.min.x; gb.miny = c.min.y; gb.minz = c.min.z; gb.maxx = c.max.x; gb.maxy = c.max.y; gb.maxz = c.max.z; gb.any = true; }
    else {
      if (c.min.x < gb.minx) gb.minx = c.min.x; if (c.min.y < gb.miny) gb.miny = c.min.y; if (c.min.z < gb.minz) gb.minz = c.min.z;
      if (c.max.x > gb.maxx) gb.maxx = c.max.x; if (c.max.y > gb.maxy) gb.maxy = c.max.y; if (c.max.z > gb.maxz) gb.maxz = c.max.z;
    }
  }

  function rebuild() {
    grid = new Map(); big = []; list = []; gb.any = false;
    if (stamps.length < world.colliders.length + 1) stamps = new Uint32Array(Math.max(64, world.colliders.length * 2));
    else stamps.fill(0);
    stampId = 0;
    for (const c of world.colliders) insert(c);
    builtFor = world.colliders; builtLen = world.colliders.length; dirty = false;
  }
  function ensure() {
    if (dirty || builtFor !== world.colliders || builtLen !== world.colliders.length) rebuild();
  }

  /** Visit every collider whose XZ footprint touches the rect (deduplicated). */
  function forEachInRect(minx, minz, maxx, maxz, fn) {
    ensure();
    if (!list.length) return;
    const s = nextStamp();
    const ix0 = cellOf(minx), ix1 = cellOf(maxx), iz0 = cellOf(minz), iz1 = cellOf(maxz);
    if ((ix1 - ix0 + 1) * (iz1 - iz0 + 1) > 4096) {
      for (const c of list) if (c.max.x >= minx && c.min.x <= maxx && c.max.z >= minz && c.min.z <= maxz) fn(c);
      return;
    }
    for (let ix = ix0; ix <= ix1; ix++) for (let iz = iz0; iz <= iz1; iz++) {
      const cell = grid.get(key(ix, iz));
      if (!cell) continue;
      for (let i = 0; i < cell.length; i++) {
        const idx = cell[i];
        if (stamps[idx] === s) continue;
        stamps[idx] = s;
        const c = list[idx];
        if (c.max.x >= minx && c.min.x <= maxx && c.max.z >= minz && c.min.z <= maxz) fn(c);
      }
    }
    for (const idx of big) {
      const c = list[idx];
      if (c.max.x >= minx && c.min.x <= maxx && c.max.z >= minz && c.min.z <= maxz) fn(c);
    }
  }
  function gatherRect(minx, minz, maxx, maxz) {
    const out = [];
    forEachInRect(minx, minz, maxx, maxz, (c) => out.push(c));
    return out;
  }

  /** Closest static hit along a ray using a 2D DDA over the grid. Mutates `best`. */
  function castStatic(o, d, best, ignoreIds) {
    ensure();
    if (!list.length) return;
    const test = (c) => {
      if (ignoreIds && c.id != null && ignoreIds.includes(c.id)) return;
      const t = rayBoxT(o, d, c.min, c.max, best.t);
      if (t >= 0 && t < best.t) { best.t = t; best.c = c; best.axis = _hitAxis; best.sign = _hitSign; }
    };
    for (const idx of big) test(list[idx]);
    // clip the ray to the bounds of all colliders
    let t0 = 0, t1 = best.t;
    const clip = (oa, da, lo, hi) => {
      if (Math.abs(da) < 1e-12) return oa >= lo && oa <= hi;
      let a = (lo - oa) / da, b = (hi - oa) / da;
      if (a > b) { const k = a; a = b; b = k; }
      if (a > t0) t0 = a; if (b < t1) t1 = b;
      return t0 <= t1;
    };
    const e = 1e-6;
    if (!clip(o.x, d.x, gb.minx - e, gb.maxx + e) || !clip(o.y, d.y, gb.miny - e, gb.maxy + e) || !clip(o.z, d.z, gb.minz - e, gb.maxz + e)) return;
    const sx = o.x + d.x * t0, sz = o.z + d.z * t0;
    let ix = cellOf(sx), iz = cellOf(sz);
    const adx = Math.abs(d.x), adz = Math.abs(d.z);
    const stepX = d.x > 0 ? 1 : -1, stepZ = d.z > 0 ? 1 : -1;
    let tMaxX = adx < 1e-12 ? Infinity : t0 + (d.x > 0 ? (ix + 1) * CELL - sx : sx - ix * CELL) / adx;
    let tMaxZ = adz < 1e-12 ? Infinity : t0 + (d.z > 0 ? (iz + 1) * CELL - sz : sz - iz * CELL) / adz;
    const tDX = adx < 1e-12 ? Infinity : CELL / adx, tDZ = adz < 1e-12 ? Infinity : CELL / adz;
    const s = nextStamp();
    for (let guard = 0; guard < 200000; guard++) {
      const cell = grid.get(key(ix, iz));
      if (cell) {
        for (let i = 0; i < cell.length; i++) {
          const idx = cell[i];
          if (stamps[idx] === s) continue;
          stamps[idx] = s;
          test(list[idx]);
        }
      }
      const tn = tMaxX < tMaxZ ? tMaxX : tMaxZ;
      if (tn > best.t || tn > t1) break;
      if (tMaxX < tMaxZ) { ix += stepX; tMaxX += tDX; } else { iz += stepZ; tMaxZ += tDZ; }
    }
  }

  const world = {
    colliders: [],          // { min, max, surface, id?, kind? }
    state: null,
    bounds: { min: { x: -500, y: -50, z: -500 }, max: { x: 500, y: 200, z: 500 } },
    /** Surface of the implicit y=0 ground plane (set from level.ground.material). */
    groundSurface: 'concrete',
    bindState(state) { world.state = state; },
    clear() { world.colliders.length = 0; dirty = true; },
    addCollider(c) {
      world.colliders.push(c);
      if (!dirty && builtFor === world.colliders && builtLen === world.colliders.length - 1) { insert(c); builtLen = world.colliders.length; }
      else dirty = true;
      return c;
    },
    addColliders(cs) { for (const c of cs) world.colliders.push(c); dirty = true; },
    /** Remove the first collider with this id (or this exact collider object). */
    removeCollider(id) {
      const i = typeof id === 'object' && id ? world.colliders.indexOf(id) : world.colliders.findIndex((c) => c.id === id);
      if (i >= 0) { world.colliders.splice(i, 1); dirty = true; }
    },
    /** Call after mutating a collider's min/max in place (doors, movers). */
    updateCollider() { dirty = true; },
    /** Force a broadphase rebuild on the next query. */
    markDirty() { dirty = true; },
    setBounds(b) { if (b && b.min && b.max) world.bounds = b; },
    setGroundSurface(s) { world.groundSurface = normalizeSurface(s || 'concrete'); },
    /** Broadphase statistics (debug overlay). */
    stats() { ensure(); return { colliders: list.length, cells: grid.size, big: big.length, cellSize: CELL }; },

    /** Colliders whose AABB overlaps the box [min, max]. */
    queryAABB(min, max) {
      const out = [];
      forEachInRect(min.x, min.z, max.x, max.z, (c) => { if (c.max.y >= min.y && c.min.y <= max.y) out.push(c); });
      return out;
    },

    /** Colliders intersecting a sphere. */
    overlapSphere(center, r) {
      const out = [];
      const r2 = r * r;
      forEachInRect(center.x - r, center.z - r, center.x + r, center.z + r, (c) => {
        const qx = clamp(center.x, c.min.x, c.max.x), qy = clamp(center.y, c.min.y, c.max.y), qz = clamp(center.z, c.min.z, c.max.z);
        const dx = center.x - qx, dy = center.y - qy, dz = center.z - qz;
        if (dx * dx + dy * dy + dz * dz < r2) out.push(c);
      });
      return out;
    },

    /** Colliders overlapping a vertical capsule (feet at pos). Floors touching the feet are excluded. */
    overlapCapsule(pos, radius, height) {
      const out = [], r2 = radius * radius;
      forEachInRect(pos.x - radius, pos.z - radius, pos.x + radius, pos.z + radius, (c) => {
        if (c.max.y <= pos.y + FLOOR_EPS || c.min.y >= pos.y + height) return;
        if (rectDist2(pos.x, pos.z, c) < r2 - OVERLAP_EPS) out.push(c);
      });
      return out;
    },
    /** True when a capsule of this size fits at pos (e.g. head clearance before standing). */
    capsuleFits(pos, radius, height) { return world.overlapCapsule(pos, radius, height).length === 0; },

    /**
     * Raycast against static geometry, the ground plane, enemies and (optionally) the player.
     * opts: { enemies=true, player=false, ignoreEnemyId=null, ignoreColliderIds=[], ground=true, world=true }
     * returns { hit, distance, point, normal, type:'world'|'enemy'|'player', id, surface, headshot, material? }
     */
    raycast(origin, dir, maxDist = 500, opts = {}) {
      const { enemies = true, player = false, ignoreEnemyId = null } = opts;
      let best = { hit: false, distance: maxDist, point: null, normal: null, type: null, id: null, surface: null, headshot: false };
      if (!origin || !dir || !Number.isFinite(origin.x + origin.y + origin.z + dir.x + dir.y + dir.z) || !(maxDist > 0)) return best;
      if (opts.world !== false) {
        const sb = { t: maxDist, c: null, axis: -1, sign: 0 };
        castStatic(origin, dir, sb, opts.ignoreColliderIds && opts.ignoreColliderIds.length ? opts.ignoreColliderIds : null);
        if (sb.c) {
          const n = { x: sb.axis === 0 ? sb.sign : 0, y: sb.axis === 1 ? sb.sign : 0, z: sb.axis === 2 ? sb.sign : 0 };
          best = { hit: true, distance: sb.t, normal: n, type: 'world', id: sb.c.id ?? null, surface: normalizeSurface(sb.c.surface), headshot: false, material: sb.c.surface || null };
        }
        // implicit ground plane at y = 0
        if (opts.ground !== false && dir.y < -1e-9 && origin.y > 1e-5) {
          const t = origin.y / -dir.y;
          if (t < best.distance) best = { hit: true, distance: t, normal: { x: 0, y: 1, z: 0 }, type: 'world', id: 'ground', surface: world.groundSurface, headshot: false, material: world.groundSurface };
        }
      }
      const st = world.state;
      if (st && enemies && st.enemies) {
        for (const e of st.enemies) {
          if (!e.alive || e.id === ignoreEnemyId || !e.pos) continue;
          const head = raySphere(origin, dir, enemyHeadCenter(e), 0.16, best.distance);
          if (head !== null && head < best.distance) { best = { hit: true, distance: head, normal: null, type: 'enemy', id: e.id, surface: 'flesh', headshot: true }; }
          const body = rayCapsuleY(origin, dir, e.pos, ENEMY_RADIUS, enemyHeight(e) - 0.3, best.distance);
          if (body !== null && body < best.distance) { best = { hit: true, distance: body, normal: null, type: 'enemy', id: e.id, surface: 'flesh', headshot: false }; }
        }
      }
      if (st && player && st.player && st.player.alive) {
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

    /** True if nothing static (boxes or ground plane) blocks the segment a→b. */
    lineOfSight(a, b, opts = {}) {
      const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
      const d = Math.hypot(dx, dy, dz);
      if (!(d > 1e-6)) return true;
      // stop just short of b so a target point resting on a surface is not self-occluded
      const r = world.raycast(a, { x: dx / d, y: dy / d, z: dz / d }, Math.max(1e-6, d - 1e-4), { enemies: false, player: false, ignoreColliderIds: opts.ignoreColliderIds });
      return !r.hit;
    },

    /**
     * Move a vertical capsule (feet at pos) by delta. Collide-and-slide against AABBs with a
     * circular footprint (smooth sliding round corners), sub-stepped so nothing tunnels,
     * step-up onto small ledges, swept floor/ceiling contacts and optional ground snapping.
     * opts: { stepHeight=STEP_HEIGHT, snapDown=(delta.y===0 ? STEP_HEIGHT : 0), noclip=false }
     * returns { pos, grounded, hitCeiling, hitWall, wallNormal, normals, stepped, snapped, ground }
     *   ground = supporting collider (null on the ground plane / airborne).
     */
    moveCapsule(pos, radius, height, delta, opts = {}) {
      const p = { x: +pos.x || 0, y: +pos.y || 0, z: +pos.z || 0 };
      const out = { pos: p, grounded: false, hitCeiling: false, hitWall: false, wallNormal: null, normals: [], stepped: 0, snapped: 0, ground: null };
      let dx = +delta.x || 0, dy = +delta.y || 0, dz = +delta.z || 0;
      if (!Number.isFinite(dx + dy + dz)) { dx = 0; dy = 0; dz = 0; }
      if (opts.noclip) { p.x += dx; p.y += dy; p.z += dz; return out; }
      ensure();
      const r = radius > 0 ? radius : PLAYER_RADIUS, r2 = r * r;
      const stepH = opts.stepHeight ?? STEP_HEIGHT;
      const snapDown = opts.snapDown ?? (dy === 0 ? STEP_HEIGHT : 0);
      const maxSub = Math.max(0.02, r * 0.45); // < radius: the centre can never cross a face
      let wnx = 0, wnz = 0;
      let cands = [];

      const fitsAt = (x, y, z) => {
        for (const c of cands) {
          if (c.max.y <= y + FLOOR_EPS || c.min.y >= y + height) continue;
          if (rectDist2(x, z, c) < r2 - OVERLAP_EPS) return false;
        }
        return true;
      };
      const addNormal = (nx, nz) => {
        wnx += nx; wnz += nz; out.hitWall = true;
        for (const n of out.normals) if (n.x * nx + n.z * nz > 0.995) return;
        if (out.normals.length < 6) out.normals.push({ x: nx, y: 0, z: nz });
      };
      const resolveH = () => {
        for (let it = 0; it < 4; it++) {
          let moved = false;
          for (const c of cands) {
            if (c.max.y <= p.y + FLOOR_EPS || c.min.y >= p.y + height) continue;
            const qx = p.x < c.min.x ? c.min.x : p.x > c.max.x ? c.max.x : p.x;
            const qz = p.z < c.min.z ? c.min.z : p.z > c.max.z ? c.max.z : p.z;
            const ox = p.x - qx, oz = p.z - qz, d2 = ox * ox + oz * oz;
            if (d2 >= r2 - OVERLAP_EPS) continue;
            const rise = c.max.y - p.y;
            if (rise > 0 && rise <= stepH && fitsAt(p.x, c.max.y, p.z)) { out.stepped += rise; p.y = c.max.y; moved = true; continue; }
            let nx, nz, pen;
            if (d2 > 1e-12) { const d = Math.sqrt(d2); nx = ox / d; nz = oz / d; pen = r - d; }
            else { // centre inside the footprint: leave through the nearest side
              const l = p.x - c.min.x, rr = c.max.x - p.x, b = p.z - c.min.z, f = c.max.z - p.z;
              const m = Math.min(l, rr, b, f);
              if (m === l) { nx = -1; nz = 0; } else if (m === rr) { nx = 1; nz = 0; } else if (m === b) { nx = 0; nz = -1; } else { nx = 0; nz = 1; }
              pen = m + r;
            }
            p.x += nx * (pen + SKIN); p.z += nz * (pen + SKIN);
            addNormal(nx, nz);
            moved = true;
          }
          if (!moved) break;
        }
      };
      const resolveV = (yBefore, sdy) => {
        if (sdy <= 0) {
          let top = -Infinity, sup = null;
          for (const c of cands) {
            const t = c.max.y;
            if (t > yBefore + FLOOR_EPS || t < p.y || t <= top) continue;
            if (c.min.y >= yBefore + height) continue;
            if (rectDist2(p.x, p.z, c) < r2 - OVERLAP_EPS) { top = t; sup = c; }
          }
          if (sup) { p.y = top; out.grounded = true; out.ground = sup; }
          if (p.y <= 0 && (!sup || top <= 0)) { p.y = 0; out.grounded = true; out.ground = null; }
        } else {
          let low = Infinity;
          for (const c of cands) {
            const b = c.min.y;
            if (b < yBefore + height - FLOOR_EPS || b > p.y + height || b >= low) continue;
            if (c.max.y <= yBefore + FLOOR_EPS) continue;
            if (rectDist2(p.x, p.z, c) < r2 - OVERLAP_EPS) low = b;
          }
          if (low < Infinity) { p.y = Math.max(yBefore, low - height - SKIN); out.hitCeiling = true; }
        }
      };

      const horiz = Math.hypot(dx, dz);
      const segs = Math.max(1, Math.ceil(horiz / 8));
      for (let sgi = 0; sgi < segs; sgi++) {
        const sdx = dx / segs, sdy = dy / segs, sdz = dz / segs;
        const m = r + stepH + 0.05;
        cands = gatherRect(Math.min(p.x, p.x + sdx) - m, Math.min(p.z, p.z + sdz) - m, Math.max(p.x, p.x + sdx) + m, Math.max(p.z, p.z + sdz) + m);
        const n = Math.max(1, Math.ceil(Math.hypot(sdx, sdz) / maxSub));
        for (let i = 0; i < n; i++) {
          p.x += sdx / n; p.z += sdz / n;
          if (cands.length) resolveH();
          const yb = p.y;
          p.y += sdy / n;
          resolveV(yb, sdy / n);
        }
      }
      // snap down onto ground just below (stairs, small drops) when not moving up
      if (!out.grounded && snapDown > 0 && dy <= 0) {
        let top = -Infinity, sup = null;
        for (const c of cands) {
          const t = c.max.y;
          if (t > p.y + FLOOR_EPS || t < p.y - snapDown || t <= top) continue;
          if (rectDist2(p.x, p.z, c) < r2 - OVERLAP_EPS) { top = t; sup = c; }
        }
        if (!sup && p.y - snapDown <= 0) top = 0;
        if (top > -Infinity) { out.snapped = p.y - top; p.y = top; out.grounded = true; out.ground = sup; }
      }
      if (p.y <= 0) { p.y = 0; out.grounded = true; if (out.ground && out.ground.max.y > 0) out.ground = null; }
      // keep within level bounds
      const bmin = world.bounds?.min, bmax = world.bounds?.max;
      if (bmin && bmax) {
        p.x = clamp(p.x, bmin.x + r, bmax.x - r);
        p.z = clamp(p.z, bmin.z + r, bmax.z - r);
      }
      if (out.hitWall) {
        const l = Math.hypot(wnx, wnz);
        out.wallNormal = l > 1e-6 ? { x: wnx / l, y: 0, z: wnz / l } : (out.normals[0] || null);
      }
      return out;
    },

    /** Highest walkable surface below (x, fromY, z) (0 = ground plane). */
    groundHeight(x, z, fromY = 100) {
      let h = 0;
      forEachInRect(x, z, x, z, (c) => {
        if (x >= c.min.x && x <= c.max.x && z >= c.min.z && z <= c.max.z && c.max.y <= fromY + 0.01 && c.max.y > h) h = c.max.y;
      });
      return h;
    },

    /**
     * Surface under a point: the highest collider top at or just below y within `radius`
     * of (x, z), else the ground plane's surface. Always one of SURFACES.
     */
    surfaceAt(x, y, z, radius = 0) {
      let top = -Infinity, sup = null;
      const r2 = radius * radius;
      forEachInRect(x - radius, z - radius, x + radius, z + radius, (c) => {
        if (c.max.y > y + 0.05 || c.max.y <= top) return;
        if (radius > 0 ? rectDist2(x, z, c) <= r2 : (x >= c.min.x && x <= c.max.x && z >= c.min.z && z <= c.max.z)) { top = c.max.y; sup = c; }
      });
      if (!sup || top < 0) return world.groundSurface;
      return normalizeSurface(sup.surface);
    },
  };
  return world;
}
