// First-person muzzle flash (owned by G4). Lives in the viewmodel scene (ctx.vm.scene)
// so it sits exactly on the gun regardless of world FOV. Front "star" card facing the
// camera, three forward flame petals around the barrel axis, a soft halo, and a tiny
// point light that kicks the gun and hands for a frame or two.
import * as THREE from 'three';
import { TILE } from './atlas.js';

function tileTexture(atlas, tile) {
  const t = atlas.clone();               // shares the uploaded image source
  t.repeat.set(0.25, 0.25);
  t.offset.set((tile % 4) * 0.25, (3 - Math.floor(tile / 4)) * 0.25);
  t.needsUpdate = true;
  return t;
}

const WEAPON_FLASH = { rifle: 1, smg: 0.8, shotgun: 1.45, sniper: 1.35, lmg: 1.15, pistol: 0.72 };

export class ViewmodelFlash {
  constructor(atlas) {
    const mk = (tile, color) => new THREE.MeshBasicMaterial({
      map: tileTexture(atlas, tile), color, transparent: true, depthWrite: false, depthTest: false,
      blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide,
    });
    this.group = new THREE.Group();
    this.group.name = 'vfx_vm_flash';
    this.group.visible = false;
    const quad = new THREE.PlaneGeometry(1, 1);
    this.starMat = mk(TILE.STAR, new THREE.Color(5.5, 3.6, 1.8));
    this.haloMat = mk(TILE.GLOW, new THREE.Color(1.6, 0.85, 0.35));
    this.petalMat = mk(TILE.PETAL, new THREE.Color(4.2, 2.4, 1.0));
    this.halo = new THREE.Mesh(quad, this.haloMat);
    this.star = new THREE.Mesh(quad, this.starMat);
    this.petals = [];
    // petal geometry: base at origin, tip along -Z
    const petalGeo = new THREE.PlaneGeometry(1, 1);
    petalGeo.translate(0, 0.5, 0);
    petalGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < 3; i++) {
      const m = new THREE.Mesh(petalGeo, this.petalMat);
      m.rotation.z = (i / 3) * Math.PI;
      this.petals.push(m);
      this.group.add(m);
    }
    this.group.add(this.halo, this.star);
    for (const o of [this.halo, this.star, ...this.petals]) { o.renderOrder = 1000; o.frustumCulled = false; }
    this.light = new THREE.PointLight(0xffb060, 0, 2.2, 2);
    this.light.name = 'vfx_vm_flash_light';
    this.t = 1; this.dur = 0.05; this.scale = 1; this.bright = 1;
    this._v = new THREE.Vector3();
  }

  attach(vmScene) { vmScene.add(this.group); vmScene.add(this.light); }

  fire(weaponId, suppressed) {
    const s = (WEAPON_FLASH[weaponId] ?? 1) * (0.85 + Math.random() * 0.3);
    this.scale = suppressed ? s * 0.35 : s;
    this.bright = suppressed ? 0.25 : 1;
    this.t = 0;
    this.dur = suppressed ? 0.03 : 0.045 + Math.random() * 0.015;
    this.star.rotation.z = Math.random() * Math.PI * 2;
    const showPetals = !suppressed && Math.random() > 0.2;
    for (let i = 0; i < this.petals.length; i++) {
      const p = this.petals[i];
      p.visible = showPetals;
      const len = (0.14 + Math.random() * 0.14) * this.scale;
      const wid = (0.07 + Math.random() * 0.04) * this.scale;
      p.scale.set(wid, len, 1);
      p.rotation.z = (i / 3) * Math.PI + (Math.random() - 0.5) * 0.5;
    }
  }

  /** @param {object|null} muzzle {position:{x,y,z}, direction?:{x,y,z}} in vm-scene coords */
  update(dt, muzzle, vmCamera) {
    if (this.t >= 1) { if (this.group.visible) { this.group.visible = false; this.light.intensity = 0; } return; }
    this.t += dt / this.dur;
    const k = Math.max(0, 1 - this.t);
    const e = k * k * this.bright;
    if (this.t >= 1 || e <= 0.002) { this.t = 1; this.group.visible = false; this.light.intensity = 0; return; }
    const g = this.group;
    g.visible = true;
    const p = muzzle?.position;
    if (p) g.position.set(p.x, p.y, p.z);
    else {
      // fallback: ~0.6 m ahead of the vm camera, slightly right and down
      this._v.set(0.11, -0.09, -0.62);
      if (vmCamera) this._v.applyMatrix4(vmCamera.matrixWorld);
      g.position.copy(this._v);
    }
    const dir = muzzle?.direction;
    if (dir) { this._v.set(g.position.x - dir.x, g.position.y - dir.y, g.position.z - dir.z); g.lookAt(this._v); }
    else if (vmCamera) g.quaternion.copy(vmCamera.quaternion);
    const s = this.scale * (0.75 + 0.25 * k);
    this.star.scale.set(0.2 * s, 0.2 * s, 1);
    this.halo.scale.set(0.5 * s, 0.5 * s, 1);
    this.starMat.opacity = e;
    this.petalMat.opacity = e;
    this.haloMat.opacity = e * 0.8;
    this.light.position.copy(g.position);
    this.light.intensity = 0.9 * e * this.scale;
  }

  dispose() {
    for (const m of [this.starMat, this.haloMat, this.petalMat]) { m.map?.dispose(); m.dispose(); }
  }
}
