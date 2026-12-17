// STUB — owned by Objects agent O3. Prop catalogue: colliders (pure) + meshes (view).
export const PROP_KINDS = ['crate', 'barrel', 'barrel_explosive', 'sandbags', 'barrier', 'container', 'car_wreck', 'pallet', 'streetlight', 'generator'];
/** Props that the throwables system owns at runtime (they can be destroyed). */
export const DYNAMIC_PROP_KINDS = ['barrel_explosive'];
const SIZES = { crate: [1.2, 1.2, 1.2], barrel: [0.6, 0.9, 0.6], barrel_explosive: [0.6, 0.9, 0.6], sandbags: [2.4, 1.0, 0.8], barrier: [3, 1.1, 0.6], container: [6.1, 2.6, 2.44], car_wreck: [4.4, 1.4, 1.9], pallet: [1.2, 0.15, 1.0], streetlight: [0.3, 6, 0.3], generator: [1.8, 1.2, 1.0] };

/** Pure: AABB colliders for a prop placed at pos (feet) with yaw. */
export function propColliders(kind, pos, yaw = 0, scale = 1) {
  const s = SIZES[kind] || [1, 1, 1];
  const swap = Math.abs(Math.sin(yaw)) > 0.707;
  const hx = (swap ? s[2] : s[0]) * scale / 2, hz = (swap ? s[0] : s[2]) * scale / 2;
  return [{ min: { x: pos.x - hx, y: pos.y, z: pos.z - hz }, max: { x: pos.x + hx, y: pos.y + s[1] * scale, z: pos.z + hz }, surface: kind === 'sandbags' ? 'sand' : kind.startsWith('barrel') || kind === 'container' || kind === 'car_wreck' ? 'metal' : 'wood', kind }];
}

/** View: mesh for a prop. Returns THREE.Object3D with origin at feet. */
export function createPropMesh(THREE, kind, materials, opts = {}) {
  const s = SIZES[kind] || [1, 1, 1];
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...s), materials.get(kind === 'crate' ? 'wood' : 'metal'));
  mesh.position.y = s[1] / 2; mesh.castShadow = mesh.receiveShadow = true;
  const g = new THREE.Group(); g.add(mesh); return g;
}
