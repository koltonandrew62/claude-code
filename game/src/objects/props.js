// Prop catalogue (owner: O3). Colliders are pure data (Node-importable, no three.js);
// meshes come from ./propModels/* which receive THREE as a parameter.
//
// Conventions (all props):
// - Origin at the feet (y = 0 is the ground contact), metres, real-world scale.
// - At yaw 0 the prop's long axis runs along +X. Level placement applies
//   `object.rotation.y = yaw` (three.js convention) and a uniform `scale`; propColliders
//   uses the same rotation, so meshes and colliders always agree.
import { buildPropMesh, propVariantCount, propTemplate } from './propModels/index.js';

/** Axis-aligned local box [x0, y0, z0, x1, y1, z1]. */
const bx = (w, h, d, cx = 0, cz = 0, y0 = 0, surface) => {
  const b = [cx - w / 2, y0, cz - d / 2, cx + w / 2, y0 + h, cz + d / 2];
  if (surface) b.surface = surface;
  return b;
};

/**
 * Local collision boxes + default surface per kind. `size` is the overall footprint
 * [x, y, z] for tools/AI (cover search, placement checks).
 */
export const PROP_DEFS = {
  crate:            { size: [1.2, 1.2, 1.2], surface: 'wood', boxes: [bx(1.2, 1.2, 1.2)] },
  barrel:           { size: [0.6, 0.9, 0.6], surface: 'metal', boxes: [bx(0.56, 0.9, 0.56)] },
  barrel_explosive: { size: [0.6, 0.9, 0.6], surface: 'metal', boxes: [bx(0.56, 0.9, 0.56)] },
  // two-step profile: wide base courses, narrower top courses
  sandbags:         { size: [2.4, 1.0, 0.8], surface: 'sand', boxes: [bx(2.4, 0.56, 0.8), bx(2.3, 0.44, 0.6, 0, 0.0, 0.56)] },
  // jersey barrier: 0.81 m tall, 0.61 base, tapering to 0.15 top
  barrier:          { size: [3.0, 0.81, 0.61], surface: 'concrete', boxes: [bx(3.0, 0.33, 0.61), bx(3.0, 0.48, 0.3, 0, 0, 0.33)] },
  container:        { size: [6.06, 2.59, 2.44], surface: 'metal', boxes: [bx(6.06, 2.59, 2.44)] },
  car_wreck:        { size: [4.5, 1.42, 1.8], surface: 'metal', boxes: [bx(4.5, 0.92, 1.8), bx(2.3, 0.5, 1.56, -0.15, 0, 0.92)] },
  pallet:           { size: [1.2, 0.144, 1.0], surface: 'wood', boxes: [bx(1.2, 0.144, 1.0)] },
  streetlight:      { size: [0.3, 7.6, 0.3], surface: 'metal', boxes: [bx(0.36, 7.4, 0.36)] },
  generator:        { size: [2.2, 1.35, 1.05], surface: 'metal', boxes: [bx(2.2, 1.35, 1.05)] },
  truck:            { size: [7.4, 3.15, 2.5], surface: 'metal', boxes: [bx(2.4, 2.6, 2.4, 2.5), bx(4.9, 1.25, 2.4, -1.15), bx(4.5, 1.85, 2.5, -1.3, 0, 1.25)] },
  forklift:         { size: [3.2, 2.2, 1.2], surface: 'metal', boxes: [bx(2.1, 2.2, 1.2, -0.35), bx(1.05, 0.25, 1.0, 1.25), bx(0.2, 2.15, 0.9, 0.72)] },
  tires:            { size: [0.7, 1.0, 0.7], surface: 'dirt', boxes: [bx(0.7, 1.0, 0.7)] },
  oil_drum_stack:   { size: [1.25, 1.06, 1.25], surface: 'metal', boxes: [bx(1.25, 1.06, 1.25)] },
  cable_reel:       { size: [1.2, 1.2, 0.95], surface: 'wood', boxes: [bx(1.05, 1.2, 0.95), bx(1.2, 0.9, 0.95, 0, 0, 0.15)] },
  tank_trap:        { size: [1.6, 1.25, 1.6], surface: 'metal', boxes: [bx(1.0, 1.15, 1.0)] },
  concrete_block:   { size: [1.6, 0.8, 0.8], surface: 'concrete', boxes: [bx(1.6, 0.8, 0.8)] },
  fence_panel:      { size: [3.5, 2.0, 0.6], surface: 'metal', boxes: [bx(3.5, 2.0, 0.08)] },
  tarp_pile:        { size: [2.3, 1.1, 1.6], surface: 'dirt', boxes: [bx(2.1, 0.75, 1.45), bx(1.4, 0.3, 1.0, -0.1, 0, 0.75)] },
  ammo_box:         { size: [1.0, 0.62, 0.55], surface: 'wood', boxes: [bx(1.0, 0.62, 0.55)] },
  radio_set:        { size: [1.2, 1.55, 0.6], surface: 'wood', boxes: [bx(1.2, 0.95, 0.6)] },
  laptop_table:     { size: [1.5, 0.98, 0.7], surface: 'wood', boxes: [bx(1.5, 0.75, 0.7)] },
  desk:             { size: [1.4, 1.2, 0.75], surface: 'wood', boxes: [bx(1.4, 0.76, 0.75)] },
  chair:            { size: [0.5, 0.92, 0.52], surface: 'wood', boxes: [bx(0.48, 0.48, 0.5)] },
  shelf:            { size: [2.0, 2.0, 0.6], surface: 'metal', boxes: [bx(2.0, 2.0, 0.6)] },
  locker:           { size: [0.9, 1.85, 0.5], surface: 'metal', boxes: [bx(0.9, 1.85, 0.5)] },
  market_stall:     { size: [2.6, 2.45, 2.0], surface: 'wood', boxes: [bx(2.4, 0.92, 0.75, 0, 0.45), bx(2.4, 2.3, 0.12, 0, -0.75), bx(0.1, 2.3, 0.1, -1.2, 0.85), bx(0.1, 2.3, 0.1, 1.2, 0.85)] },
  boat:             { size: [7.2, 2.4, 2.85], surface: 'metal', boxes: [bx(6.8, 1.05, 2.8, 0.05), bx(1.0, 0.75, 0.9, 0.6, 0, 0.95)] },
  pipe_stack:       { size: [6.0, 1.05, 1.7], surface: 'metal', boxes: [bx(6.0, 0.6, 1.7), bx(6.0, 0.45, 1.1, 0, 0, 0.6)] },
  scaffold:         { size: [2.6, 4.1, 1.3], surface: 'metal', boxes: [bx(0.1, 4.1, 0.1, -1.25, -0.6), bx(0.1, 4.1, 0.1, 1.25, -0.6), bx(0.1, 4.1, 0.1, -1.25, 0.6), bx(0.1, 4.1, 0.1, 1.25, 0.6), bx(2.6, 0.08, 1.3, 0, 0, 2.0, 'wood'), bx(2.6, 0.08, 1.3, 0, 0, 0.1, 'wood')] },
  satellite_dish:   { size: [2.4, 2.6, 2.0], surface: 'metal', boxes: [bx(0.9, 0.3, 0.9), bx(0.2, 1.5, 0.2, 0, 0, 0.3), bx(0.8, 2.2, 2.2, -0.2, 0, 0.4)] },
  palm_tree:        { size: [0.5, 7.5, 0.5], surface: 'wood', boxes: [bx(0.5, 6.5, 0.5)] },
  pine_tree:        { size: [0.5, 9.0, 0.5], surface: 'wood', boxes: [bx(0.5, 8.0, 0.5)] },
  rock:             { size: [2.2, 1.3, 1.7], surface: 'concrete', boxes: [bx(1.9, 0.75, 1.5), bx(1.3, 0.5, 1.0, -0.1, 0.05, 0.75)] },
};

export const PROP_KINDS = Object.keys(PROP_DEFS);
/** Props that the throwables system owns at runtime (they can be destroyed). */
export const DYNAMIC_PROP_KINDS = ['barrel_explosive'];

/** Overall local footprint [x, y, z] in metres (unscaled), or null for unknown kinds. */
export function propSize(kind) { return PROP_DEFS[kind]?.size?.slice() ?? null; }

const SNAP = 0.035; // ~2 degrees: treat as axis-aligned

/**
 * Pure: AABB colliders for a prop placed at pos (feet) with yaw (rotation about +Y,
 * three.js convention) and uniform scale. Multiple boxes for stepped/L-shaped props;
 * long boxes at diagonal yaws are split into segments so the union hugs the shape.
 */
export function propColliders(kind, pos, yaw = 0, scale = 1) {
  const def = PROP_DEFS[kind] || { surface: 'wood', boxes: [bx(1, 1, 1)] };
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const ac = Math.abs(c), as = Math.abs(s);
  const diagonal = Math.min(ac, as) > SNAP;
  const out = [];
  const px = pos?.x || 0, py = pos?.y || 0, pz = pos?.z || 0;
  for (const b of def.boxes) {
    const x0 = b[0] * scale, x1 = b[3] * scale, z0 = b[2] * scale, z1 = b[5] * scale;
    const y0 = py + b[1] * scale, y1 = py + b[4] * scale;
    const w = x1 - x0, d = z1 - z0;
    // split along the long horizontal axis when rotated off-axis
    let nx = 1, nz = 1;
    if (diagonal) {
      if (w > d * 1.6) nx = Math.min(8, Math.ceil(w / Math.max(d, 0.25)));
      else if (d > w * 1.6) nz = Math.min(8, Math.ceil(d / Math.max(w, 0.25)));
    }
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
      const sx0 = x0 + (w * i) / nx, sx1 = x0 + (w * (i + 1)) / nx;
      const sz0 = z0 + (d * j) / nz, sz1 = z0 + (d * (j + 1)) / nz;
      const cx = (sx0 + sx1) / 2, cz = (sz0 + sz1) / 2, hx = (sx1 - sx0) / 2, hz = (sz1 - sz0) / 2;
      // three.js rotation.y: x' = x cos + z sin ; z' = -x sin + z cos
      const wx = px + cx * c + cz * s, wz = pz - cx * s + cz * c;
      let ex = hx * ac + hz * as, ez = hx * as + hz * ac;
      if (diagonal && (nx > 1 || nz > 1)) { ex *= 0.92; ez *= 0.92; } // trim overlap corners a little
      out.push({ min: { x: wx - ex, y: y0, z: wz - ez }, max: { x: wx + ex, y: y1, z: wz + ez }, surface: b.surface || def.surface, kind });
    }
  }
  return out;
}

/**
 * View: mesh for a prop. Returns THREE.Object3D with origin at feet (no DOM access).
 * opts: { seed, variant }. Geometry is cached per kind+variant at module level, so
 * hundreds of instances share buffers. Streetlights set `userData.light =
 * {offset:{x,y,z}, color, intensity, distance}` (offset in local, unscaled metres).
 */
export function createPropMesh(THREE, kind, materials, opts = {}) {
  return buildPropMesh(THREE, PROP_DEFS[kind] ? kind : 'crate', materials, opts);
}

/** Convenience for level builders: mesh positioned/rotated/scaled from a LevelDef prop entry. */
export function placeProp(THREE, prop, materials, seed) {
  const s = seed ?? hashPos(prop.pos);
  const obj = createPropMesh(THREE, prop.kind, materials, { seed: s, variant: prop.variant });
  obj.position.set(prop.pos.x, prop.pos.y || 0, prop.pos.z);
  obj.rotation.y = prop.yaw || 0;
  if (prop.scale && prop.scale !== 1) obj.scale.setScalar(prop.scale);
  const L = obj.userData.light;
  if (L) { // world-space light position for the builder (offset is local)
    obj.updateMatrix();
    const v = new THREE.Vector3(L.offset.x, L.offset.y, L.offset.z).applyMatrix4(obj.matrix);
    L.world = { x: v.x, y: v.y, z: v.z };
  }
  return obj;
}

/**
 * Instancing hook: shared [{geometry, material}] parts for kind+variant (feet origin,
 * yaw 0). Use with THREE.InstancedMesh when placing many copies of one kind.
 */
export function propTemplateParts(THREE, kind, materials, opts = {}) {
  return propTemplate(THREE, PROP_DEFS[kind] ? kind : 'crate', materials, opts);
}

/** Number of visual variants for a kind (selected by seed unless opts.variant given). */
export function propVariants(kind) { return propVariantCount(kind); }

function hashPos(p) {
  const x = Math.round((p?.x || 0) * 100), z = Math.round((p?.z || 0) * 100);
  let h = (x * 73856093) ^ (z * 19349663);
  h = Math.imul(h ^ (h >>> 13), 0x5bd1e995);
  return (h ^ (h >>> 15)) >>> 0;
}
