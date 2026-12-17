// STUB — owned by agent M1 (first-person weapon/arms motion).
import { createGunModel } from '../objects/gunModels.js';
export function createViewmodelSystem() {
  let current = null, currentId = null;
  return {
    name: 'viewmodel',
    frame(ctx) {
      const p = ctx.state.player; const id = p.slots[p.currentSlot]?.defId;
      if (id !== currentId) { if (current) ctx.vm.scene.remove(current); currentId = id; if (id) { current = createGunModel(id, ctx.materials); ctx.vm.scene.add(current); } }
      if (current) current.position.set(0.18 * (1 - p.ads), -0.16 + 0.07 * p.ads, -0.42);
    },
    init(ctx) { const THREE = ctx.THREE; ctx.vm.scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 1.5)); },
  };
}
