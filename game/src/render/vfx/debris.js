// Tumbling debris chunks (owned by G4): small lit rock/metal fragments thrown by
// explosions. CPU-simulated because they bounce and settle; the pool is tiny (<= 96),
// one InstancedMesh, no allocations per frame. Optional smoke trails via a callback.
import * as THREE from 'three';

function chunkGeometry() {
  const geo = new THREE.IcosahedronGeometry(0.5, 0);
  const pos = geo.attributes.position;
  // jitter shared corners consistently so the chunk stays closed
  const seen = new Map();
  for (let i = 0; i < pos.count; i++) {
    const key = `${pos.getX(i).toFixed(3)},${pos.getY(i).toFixed(3)},${pos.getZ(i).toFixed(3)}`;
    let k = seen.get(key);
    if (!k) { k = 0.65 + Math.random() * 0.6; seen.set(key, k); }
    pos.setXYZ(i, pos.getX(i) * k, pos.getY(i) * k * 0.7, pos.getZ(i) * k);
  }
  geo.computeVertexNormals();
  return geo;
}

export class DebrisPool {
  constructor({ capacity = 72 } = {}) {
    this.capacity = capacity;
    this.material = new THREE.MeshStandardMaterial({ name: 'vfx_debris', color: 0xffffff, roughness: 0.92, metalness: 0.05, flatShading: true });
    this.mesh = new THREE.InstancedMesh(chunkGeometry(), this.material, capacity);
    this.mesh.name = 'vfx_debris';
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = true;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    const c = new THREE.Color();
    for (let i = 0; i < capacity; i++) { this.mesh.setMatrixAt(i, zero); this.mesh.setColorAt(i, c.setRGB(0.3, 0.29, 0.27)); }
    this.items = [];
    for (let i = 0; i < capacity; i++) {
      this.items.push({ alive: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, ax: 0, ay: 1, az: 0, ang: 0, spin: 0, size: 0.1, age: 0, life: 3, floor: 0, rest: false, trail: 0, trailAcc: 0 });
    }
    this.head = 0;
    this.active = 0;
    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._p = new THREE.Vector3(); this._s = new THREE.Vector3(); this._a = new THREE.Vector3(); this._c = c;
  }

  spawn(x, y, z, vx, vy, vz, size, floor, color, trail = 0) {
    const i = this.head;
    this.head = (i + 1) % this.capacity;
    const d = this.items[i];
    if (!d.alive) this.active++;
    d.alive = true; d.rest = false;
    d.x = x; d.y = y; d.z = z; d.vx = vx; d.vy = vy; d.vz = vz;
    const ax = Math.random() - 0.5, ay = Math.random() - 0.5, az = Math.random() - 0.5;
    const l = Math.hypot(ax, ay, az) || 1;
    d.ax = ax / l; d.ay = ay / l; d.az = az / l;
    d.ang = Math.random() * 6.28; d.spin = (Math.random() - 0.5) * 22;
    d.size = size; d.age = 0; d.life = 3.5 + Math.random() * 2.5; d.floor = floor;
    d.trail = trail; d.trailAcc = 0;
    this.mesh.setColorAt(i, this._c.setRGB(color[0], color[1], color[2]));
    this.mesh.instanceColor.needsUpdate = true;
  }

  /** @param {(x,y,z,strength)=>void} onTrail called for smoking chunks */
  update(dt, onTrail) {
    if (!this.active || dt <= 0) return;
    const m = this._m;
    let any = false;
    for (let i = 0; i < this.capacity; i++) {
      const d = this.items[i];
      if (!d.alive) continue;
      any = true;
      d.age += dt;
      if (d.age >= d.life) {
        d.alive = false; this.active--;
        m.makeScale(0, 0, 0); this.mesh.setMatrixAt(i, m);
        continue;
      }
      if (!d.rest) {
        d.vy -= 9.81 * dt;
        const drag = Math.exp(-0.25 * dt);
        d.vx *= drag; d.vz *= drag;
        d.x += d.vx * dt; d.y += d.vy * dt; d.z += d.vz * dt;
        d.ang += d.spin * dt;
        if (d.y < d.floor + d.size * 0.3) {
          d.y = d.floor + d.size * 0.3;
          if (d.vy < -1.2) { d.vy = -d.vy * 0.32; d.vx *= 0.55; d.vz *= 0.55; d.spin *= 0.6; }
          else { d.vy = 0; d.vx *= 0.3; d.vz *= 0.3; d.spin = 0; d.rest = true; }
        }
        if (d.trail > 0 && onTrail && d.age < 1.4) {
          d.trailAcc += dt * 28;
          while (d.trailAcc >= 1) { d.trailAcc -= 1; onTrail(d.x, d.y, d.z, d.trail * (1 - d.age / 1.4)); }
        }
      }
      const shrink = 1 - Math.max(0, (d.age - (d.life - 0.6)) / 0.6);
      this._a.set(d.ax, d.ay, d.az);
      this._q.setFromAxisAngle(this._a, d.ang);
      this._p.set(d.x, d.y, d.z);
      const s = d.size * shrink;
      this._s.set(s, s, s);
      m.compose(this._p, this._q, this._s);
      this.mesh.setMatrixAt(i, m);
    }
    if (any) this.mesh.instanceMatrix.needsUpdate = true;
  }

  clear() {
    this._m.makeScale(0, 0, 0);
    for (let i = 0; i < this.capacity; i++) { this.items[i].alive = false; this.mesh.setMatrixAt(i, this._m); }
    this.active = 0;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose() { this.mesh.geometry.dispose(); this.material.dispose(); }
}
