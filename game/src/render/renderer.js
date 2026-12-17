// STUB — owned by agent G1 (renderer + post-processing).
import * as THREE from 'three';
export function createRenderer(canvas, settings, ctx) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(2, globalThis.devicePixelRatio || 1));
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.autoClear = false;
  const gfx = {
    renderer,
    resize(w, h) { renderer.setSize(w, h, false); for (const cam of [ctx.camera, ctx.vm.camera]) { cam.aspect = w / h; cam.updateProjectionMatrix(); } },
    render(scene, camera, vmScene, vmCamera) { renderer.clear(); renderer.render(scene, camera); renderer.clearDepth(); renderer.render(vmScene, vmCamera); },
    setQuality() {}, setDamage() {}, setFlash() {},
  };
  return gfx;
}
