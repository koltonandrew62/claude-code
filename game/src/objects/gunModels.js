// STUB — owned by agent O2 (procedural weapon models). Anchor names are contractual.
import * as THREE from 'three';
export function createGunModel(defId, materials) {
  const g = new THREE.Group(); g.name = `gun:${defId}`;
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.09, 0.55), materials.get('gun_metal')); g.add(body);
  const anchor = (name, x, y, z) => { const o = new THREE.Object3D(); o.name = name; o.position.set(x, y, z); g.add(o); return o; };
  anchor('muzzle', 0, 0.01, -0.3); anchor('sight', 0, 0.07, -0.05); anchor('magazine', 0, -0.08, -0.05); anchor('leftHand', 0, -0.03, -0.2); anchor('rightHand', 0, -0.05, 0.12); anchor('eject', 0.04, 0.03, -0.02);
  return g;
}
