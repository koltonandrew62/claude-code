// STUB — owned by agent G2 (sky, lighting, fog, weather).
import * as THREE from 'three';
export function createEnvironmentSystem() {
  let group = null;
  return {
    name: 'environment',
    onMissionLoad(ctx) {
      if (group) ctx.scene.remove(group);
      group = new THREE.Group();
      const night = ctx.state.timeOfDay === 'night';
      ctx.scene.background = new THREE.Color(night ? 0x0a0f1a : 0x9db4c8);
      ctx.scene.fog = new THREE.Fog(ctx.scene.background, 30, 220);
      group.add(new THREE.HemisphereLight(0xbfd4ff, 0x3a3020, night ? 0.4 : 1.2));
      const sun = new THREE.DirectionalLight(0xffffff, night ? 0.6 : 2.5); sun.position.set(40, 80, 20); sun.castShadow = true;
      sun.shadow.mapSize.set(2048, 2048); Object.assign(sun.shadow.camera, { left: -60, right: 60, top: 60, bottom: -60, far: 250 });
      group.add(sun, sun.target); ctx.scene.add(group);
    },
    frame() {},
  };
}
