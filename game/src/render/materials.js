// STUB — owned by agent G3 (procedural PBR materials). Names are contractual.
import * as THREE from 'three';
export const MATERIAL_NAMES = ['concrete', 'concrete_dark', 'brick', 'plaster', 'metal', 'metal_painted', 'rust', 'corrugated', 'asphalt', 'sand', 'dirt', 'snow', 'rock', 'grass', 'wood', 'plywood', 'glass', 'fabric', 'camo', 'sandbag', 'tarp', 'container_red', 'container_blue', 'container_green', 'container_yellow', 'gun_metal', 'gun_polymer', 'gun_wood', 'skin', 'uniform_enemy', 'uniform_player', 'emissive_warning', 'emissive_screen', 'emissive_light', 'water', 'tile', 'carpet', 'marble'];
export function createMaterialLibrary() {
  const cache = new Map();
  const colors = { concrete: 0x8a8a85, brick: 0x8b4a3a, metal: 0x6d7378, asphalt: 0x2b2b2e, sand: 0xc9ae7c, wood: 0x7a5a3a, sandbag: 0xa8956b, snow: 0xe9eef2, glass: 0x88aacc, water: 0x1d3a4a };
  return {
    names: MATERIAL_NAMES,
    get(name) {
      if (!cache.has(name)) cache.set(name, new THREE.MeshStandardMaterial({ color: colors[name] ?? 0x888888, roughness: 0.85, metalness: name.includes('metal') ? 0.6 : 0.05 }));
      return cache.get(name);
    },
  };
}
