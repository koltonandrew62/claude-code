// STUB — owned by agent M2 (soldier models + procedural animation).
export function createSoldierRig(THREE, materials, opts = {}) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 1.0, 4, 8), materials.get('uniform_enemy')); body.position.y = 0.85; body.castShadow = true; g.add(body);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.15, 12, 8), materials.get('skin')); head.position.y = 1.62; g.add(head);
  return { root: g, update() {} };
}
export function createEnemyViewSystem() {
  const rigs = new Map();
  return {
    name: 'enemyView',
    onMissionLoad(ctx) { for (const r of rigs.values()) ctx.scene.remove(r.root); rigs.clear(); },
    frame(ctx, dt, alpha) {
      const seen = new Set();
      for (const e of ctx.state.enemies) {
        seen.add(e.id);
        let r = rigs.get(e.id); if (!r) { r = createSoldierRig(ctx.THREE, ctx.materials, { type: e.type }); rigs.set(e.id, r); ctx.scene.add(r.root); }
        r.root.position.set(e.prevPos.x + (e.pos.x - e.prevPos.x) * alpha, e.pos.y, e.prevPos.z + (e.pos.z - e.prevPos.z) * alpha);
        r.root.rotation.set(e.alive ? 0 : -Math.PI / 2, e.yaw, 0);
      }
      for (const [id, r] of rigs) if (!seen.has(id)) { ctx.scene.remove(r.root); rigs.delete(id); }
    },
  };
}
