// STUB — owned by Graphics agent G5. Turns LevelDefs into colliders (pure) and meshes (view).
import { propColliders, DYNAMIC_PROP_KINDS } from '../objects/props.js';

/** Pure: all static colliders for a level (blocks + static props). */
export function buildLevelColliders(level) {
  const out = [];
  for (const b of level.blocks || []) {
    out.push({ min: { x: b.min[0], y: b.min[1], z: b.min[2] }, max: { x: b.max[0], y: b.max[1], z: b.max[2] }, surface: b.mat || 'concrete' });
  }
  for (const p of level.props || []) {
    if (DYNAMIC_PROP_KINDS.includes(p.kind)) continue;
    out.push(...propColliders(p.kind, p.pos, p.yaw || 0, p.scale || 1));
  }
  return out;
}

/** View system: builds level meshes on mission load. */
export function createLevelViewSystem() {
  let group = null;
  return {
    name: 'levelView',
    async init() {},
    onMissionLoad(ctx, mission, level) {
      const THREE = ctx.THREE;
      if (group) { ctx.scene.remove(group); group.traverse((o) => o.geometry?.dispose?.()); }
      group = new THREE.Group(); group.name = 'level';
      const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), ctx.materials.get('asphalt'));
      ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; group.add(ground);
      for (const b of level.blocks || []) {
        const sx = b.max[0] - b.min[0], sy = b.max[1] - b.min[1], sz = b.max[2] - b.min[2];
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), ctx.materials.get(b.mat || 'concrete'));
        mesh.position.set(b.min[0] + sx / 2, b.min[1] + sy / 2, b.min[2] + sz / 2);
        mesh.castShadow = mesh.receiveShadow = true; group.add(mesh);
      }
      ctx.scene.add(group);
    },
  };
}
