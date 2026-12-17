// Pooled world decals (owned by G4): bullet holes, blood, scorch marks.
// One InstancedMesh (single draw call), lit with MeshStandardMaterial + a generated
// normal map so holes catch the scene light. Per-instance atlas tile, alpha and
// roughness come from an extra instanced attribute patched in via onBeforeCompile.
// Three ring buffers share the mesh: holes (oldest recycled), blood, scorch.
import * as THREE from 'three';
import { DECAL } from './atlas.js';

const Z = new THREE.Vector3(0, 0, 1);

export class DecalPool {
  constructor({ map, normalMap, holes = 256, blood = 64, scorch = 32 }) {
    this.ranges = {
      hole: { start: 0, size: holes, head: 0 },
      blood: { start: holes, size: blood, head: 0 },
      scorch: { start: holes + blood, size: scorch, head: 0 },
    };
    const total = holes + blood + scorch;
    this.total = total;
    const geo = new THREE.PlaneGeometry(1, 1);
    this.tile = new Float32Array(total * 4);
    const tileAttr = new THREE.InstancedBufferAttribute(this.tile, 4);
    tileAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aDecal', tileAttr);
    this.tileAttr = tileAttr;

    const mat = new THREE.MeshStandardMaterial({
      name: 'vfx_decals',
      map, normalMap,
      normalScale: new THREE.Vector2(1.2, 1.2),
      roughness: 1, metalness: 0,
      transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
    });
    mat.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec4 aDecal;\nvarying vec2 vDecal;')
        .replace('#include <uv_vertex>', [
          '#include <uv_vertex>',
          '#ifdef USE_MAP',
          '  vMapUv = vMapUv * 0.25 + aDecal.xy;',
          '#endif',
          '#ifdef USE_NORMALMAP',
          '  vNormalMapUv = vNormalMapUv * 0.25 + aDecal.xy;',
          '#endif',
          '  vDecal = aDecal.zw;',
        ].join('\n'));
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vDecal;')
        .replace('#include <map_fragment>', '#include <map_fragment>\n  diffuseColor.a *= vDecal.x;\n  if (diffuseColor.a < 0.01) discard;')
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n  roughnessFactor = vDecal.y;');
    };
    mat.customProgramCacheKey = () => 'vfx_decals_v1';
    this.material = mat;

    const mesh = new THREE.InstancedMesh(geo, mat, total);
    mesh.name = 'vfx_decals';
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.renderOrder = 2;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < total; i++) mesh.setMatrixAt(i, zero);
    mesh.setColorAt(0, new THREE.Color(1, 1, 1));
    for (let i = 1; i < total; i++) mesh.setColorAt(i, new THREE.Color(1, 1, 1));
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.mesh = mesh;

    // scratch
    this._m = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._qz = new THREE.Quaternion();
    this._n = new THREE.Vector3();
    this._p = new THREE.Vector3();
    this._s = new THREE.Vector3();
    this._c = new THREE.Color();
    this.dirtyMin = Infinity; this.dirtyMax = -1;
  }

  /**
   * Place a decal.
   * @param {'hole'|'blood'|'scorch'} pool
   * @param {number} tile DECAL.* index
   * @param {{x,y,z}} point @param {{x,y,z}} normal @param {number} size metres
   * @param {object} [o] {alpha=1, roughness=0.9, tint:[r,g,b], rotation}
   */
  place(pool, tile, point, normal, size, o = undefined) {
    const R = this.ranges[pool];
    if (!R || !point || !normal) return -1;
    const i = R.start + R.head;
    R.head = (R.head + 1) % R.size;
    const n = this._n.set(normal.x, normal.y, normal.z);
    if (n.lengthSq() < 1e-6) n.set(0, 1, 0); else n.normalize();
    const lift = pool === 'scorch' ? 0.02 : 0.008 + (R.head % 7) * 0.0008; // stagger to avoid z-fights between overlaps
    this._p.set(point.x + n.x * lift, point.y + n.y * lift, point.z + n.z * lift);
    this._q.setFromUnitVectors(Z, n);
    this._qz.setFromAxisAngle(Z, o?.rotation ?? Math.random() * Math.PI * 2);
    this._q.multiply(this._qz);
    this._s.set(size, size, 1);
    this._m.compose(this._p, this._q, this._s);
    this.mesh.setMatrixAt(i, this._m);
    const tint = o?.tint;
    this._c.setRGB(tint ? tint[0] : 1, tint ? tint[1] : 1, tint ? tint[2] : 1);
    this.mesh.setColorAt(i, this._c);
    const col = tile % 4, row = Math.floor(tile / 4);
    const t = this.tile;
    t[i * 4] = col * 0.25; t[i * 4 + 1] = (3 - row) * 0.25; t[i * 4 + 2] = o?.alpha ?? 1; t[i * 4 + 3] = o?.roughness ?? 0.92;
    if (i < this.dirtyMin) this.dirtyMin = i;
    if (i > this.dirtyMax) this.dirtyMax = i;
    return i;
  }

  flush() {
    if (this.dirtyMax < 0) return;
    const a = this.dirtyMin, b = this.dirtyMax, n = b - a + 1;
    const im = this.mesh.instanceMatrix;
    im.clearUpdateRanges(); im.addUpdateRange(a * 16, n * 16); im.needsUpdate = true;
    const ic = this.mesh.instanceColor;
    ic.clearUpdateRanges(); ic.addUpdateRange(a * 3, n * 3); ic.needsUpdate = true;
    const ta = this.tileAttr;
    ta.clearUpdateRanges(); ta.addUpdateRange(a * 4, n * 4); ta.needsUpdate = true;
    this.dirtyMin = Infinity; this.dirtyMax = -1;
  }

  clear() {
    this._m.makeScale(0, 0, 0);
    for (let i = 0; i < this.total; i++) { this.mesh.setMatrixAt(i, this._m); this.tile[i * 4 + 2] = 0; }
    for (const k in this.ranges) this.ranges[k].head = 0;
    this.dirtyMin = 0; this.dirtyMax = this.total - 1;
  }

  dispose() { this.mesh.geometry.dispose(); this.material.dispose(); }
}

/** Decal tile + tint + size for a bullet impact on a surface (null = no decal). */
export function holeDecalFor(surface) {
  switch (surface) {
    case 'metal': return { tile: DECAL.METAL, size: 0.13, tint: null, rough: 0.55 };
    case 'wood': return { tile: DECAL.WOOD, size: 0.17, tint: null, rough: 0.9 };
    case 'glass': return { tile: DECAL.GLASS, size: 0.36, tint: null, rough: 0.2 };
    case 'tile': return { tile: DECAL.TILE, size: 0.2, tint: null, rough: 0.7 };
    case 'asphalt': return { tile: DECAL.HOLE0 + ((Math.random() * 3) | 0), size: 0.18, tint: [0.62, 0.6, 0.58], rough: 0.95 };
    case 'sand': return { tile: DECAL.DIRT, size: 0.26, tint: [1.35, 1.15, 0.9], rough: 1 };
    case 'dirt': return { tile: DECAL.DIRT, size: 0.24, tint: null, rough: 1 };
    case 'grass': return { tile: DECAL.DIRT, size: 0.22, tint: [0.9, 0.95, 0.8], rough: 1 };
    case 'snow': return { tile: DECAL.DIRT, size: 0.2, tint: [2.2, 2.4, 2.8], rough: 0.8 };
    case 'water': case 'flesh': return null;
    default: return { tile: DECAL.HOLE0 + ((Math.random() * 3) | 0), size: 0.2, tint: null, rough: 0.92 };
  }
}
