// Shared helpers for the Novagrad (city) and Site Meridian (facility) maps.
// Top half is pure (Node-safe, used to author LevelDef data); the rest is VIEW-ONLY
// and only runs inside decorate(ctx, group): THREE always comes from ctx.THREE.

// ---------------------------------------------------------------- pure helpers
/** Deterministic PRNG (mulberry32) so authored jitter is identical every load. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Yaw (radians) that looks from (x,z) toward (tx,tz). yaw 0 looks -Z, +yaw turns left. */
export const yawTo = (x, z, tx, tz) => Math.atan2(-(tx - x), -(tz - z));
export const deg = (d) => (d * Math.PI) / 180;
export const mk = (x, z, yaw = 0, y = 0) => ({ x, y, z, yaw });

/** Spawn group markers sp_<g>_1..N, each facing the point it defends. */
export function spawnGroup(markers, g, pts, face) {
  pts.forEach(([x, z, y = 0], i) => { markers[`sp_${g}_${i + 1}`] = mk(x, z, yawTo(x, z, face[0], face[1]), y); });
}

/** Block helper: box(x0,z0,x1,z1,y0,y1,mat,extra) -> LevelDef block with sorted corners. */
export function box(x0, z0, x1, z1, y0, y1, mat, extra) {
  return { min: [Math.min(x0, x1), y0, Math.min(z0, z1)], max: [Math.max(x0, x1), y1, Math.max(z0, z1)], mat, ...(extra || {}) };
}

/** Wall along X or Z with door gaps: gaps = [[from,to],...] along the wall axis. */
export function wall(axis, fixed, from, to, t, h, mat, gaps = [], y0 = 0) {
  const out = [];
  const g = [...gaps].sort((a, b) => a[0] - b[0]);
  let cur = from;
  for (const [a, b] of [...g, [to, to]]) {
    if (a > cur + 0.05) {
      out.push(axis === 'x' ? box(cur, fixed - t / 2, a, fixed + t / 2, y0, h, mat) : box(fixed - t / 2, cur, fixed + t / 2, a, y0, h, mat));
    }
    cur = Math.max(cur, b);
  }
  return out;
}

// ---------------------------------------------------------------- view helpers
const FACES = [
  { n: [1, 0, 0], r: [0, 0, -1], u: [0, 1, 0], h: ['x', 'z', 'y'] },
  { n: [-1, 0, 0], r: [0, 0, 1], u: [0, 1, 0], h: ['x', 'z', 'y'] },
  { n: [0, 0, 1], r: [1, 0, 0], u: [0, 1, 0], h: ['z', 'x', 'y'] },
  { n: [0, 0, -1], r: [-1, 0, 0], u: [0, 1, 0], h: ['z', 'x', 'y'] },
  { n: [0, 1, 0], r: [1, 0, 0], u: [0, 0, -1], h: ['y', 'x', 'z'], top: true },
  { n: [0, -1, 0], r: [1, 0, 0], u: [0, 0, 1], h: ['y', 'x', 'z'], bottom: true },
];

/**
 * Geometry accumulator: many boxes/quads/primitive geometries -> ONE BufferGeometry
 * (one draw call per material). UVs are in metres * uv scale so textures keep scale.
 */
export class Batch {
  constructor() { this.p = []; this.n = []; this.uv = []; this.idx = []; }
  get empty() { return this.p.length === 0; }

  _quad(c, nrm, uvs) {
    const i = this.p.length / 3;
    for (const v of c) this.p.push(v[0], v[1], v[2]);
    for (let k = 0; k < 4; k++) this.n.push(nrm[0], nrm[1], nrm[2]);
    this.uv.push(...uvs);
    this.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }

  /**
   * Box from centre (cx,cy,cz) and size (sx,sy,sz), rotated rotY about its centre.
   * o: {rotY, su, sv, uo, vo, skip:{top,bottom,sides}, worldV}
   */
  box(cx, cy, cz, sx, sy, sz, o = {}) {
    const rot = o.rotY || 0, cs = Math.cos(rot), sn = Math.sin(rot);
    const R = (v) => [v[0] * cs + v[2] * sn, v[1], -v[0] * sn + v[2] * cs];
    const half = { x: sx / 2, y: sy / 2, z: sz / 2 };
    const su = o.su ?? 0.5, sv = o.sv ?? 0.5, uo = o.uo || 0, vo = o.vo || 0;
    for (const f of FACES) {
      if (f.top && o.skipTop) continue;
      if (f.bottom && (o.skipBottom ?? true)) continue;
      if (!f.top && !f.bottom && o.skipSides) continue;
      const hn = half[f.h[0]], hr = half[f.h[1]], hu = half[f.h[2]];
      const n = R(f.n), r = R(f.r), u = R(f.u);
      const fc = [cx + n[0] * hn, cy + n[1] * hn, cz + n[2] * hn];
      const pt = (a, b) => [fc[0] + r[0] * a + u[0] * b, fc[1] + r[1] * a + u[1] * b, fc[2] + r[2] * a + u[2] * b];
      const corners = [pt(-hr, -hu), pt(hr, -hu), pt(hr, hu), pt(-hr, hu)];
      let v0 = 0, v1 = 2 * hu;
      if (!f.top && !f.bottom && o.worldV !== false) { v0 = cy - hu; v1 = cy + hu; }
      const U0 = uo, U1 = uo + 2 * hr * su, V0 = vo + v0 * sv, V1 = vo + v1 * sv;
      this._quad(corners, n, [U0, V0, U1, V0, U1, V1, U0, V1]);
    }
    return this;
  }

  /** Box from min/max corners (axis aligned). */
  aabb(x0, y0, z0, x1, y1, z1, o) {
    return this.box((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, Math.abs(x1 - x0), Math.abs(y1 - y0), Math.abs(z1 - z0), o);
  }

  /** Flat decal quad on the ground: centre, size, rotation; y offset small above 0. */
  flat(cx, cz, sx, sz, rotY = 0, y = 0.015, uvRect = null) {
    const cs = Math.cos(rotY), sn = Math.sin(rotY);
    const P = (a, b) => [cx + a * cs + b * sn, y, cz - a * sn + b * cs];
    const hx = sx / 2, hz = sz / 2;
    const uv = uvRect ? [uvRect[0], uvRect[1], uvRect[2], uvRect[1], uvRect[2], uvRect[3], uvRect[0], uvRect[3]] : [0, 0, sx, 0, sx, sz, 0, sz];
    this._quad([P(-hx, hz), P(hx, hz), P(hx, -hz), P(-hx, -hz)], [0, 1, 0], uv);
    return this;
  }

  /** Vertical quad (sign face) centred at (cx,cy,cz), facing direction yaw (normal). */
  panel(cx, cy, cz, w, h, yaw, uvRect = [0, 0, 1, 1]) {
    // normal = (sin yaw, 0, cos yaw) : yaw 0 faces +Z
    const nx = Math.sin(yaw), nz = Math.cos(yaw);
    const rx = nz, rz = -nx; // right vector when looking at the face
    const hw = w / 2, hh = h / 2;
    const P = (a, b) => [cx + rx * a, cy + b, cz + rz * a];
    this._quad([P(-hw, -hh), P(hw, -hh), P(hw, hh), P(-hw, hh)], [nx, 0, nz], [uvRect[0], uvRect[1], uvRect[2], uvRect[1], uvRect[2], uvRect[3], uvRect[0], uvRect[3]]);
    return this;
  }

  /** Rounded box (smooth edges and normals) centred at (cx,cy,cz). o: {r, rotY, rotX, rotZ, seg}. */
  rbox(THREE, cx, cy, cz, sx, sy, sz, o = {}) {
    return this.geo(roundedBoxGeo(THREE, sx, sy, sz, o.r ?? Math.min(sx, sy, sz) * 0.25, o.seg ?? 2), mat4(THREE, cx, cy, cz, o.rotX || 0, o.rotY || 0, o.rotZ || 0));
  }

  /** Append any THREE geometry transformed by a Matrix4 (cylinders, cones, spheres). */
  geo(geometry, matrix) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    if (matrix) g.applyMatrix4(matrix);
    const pos = g.attributes.position, nor = g.attributes.normal, uv = g.attributes.uv;
    const base = this.p.length / 3;
    for (let i = 0; i < pos.count; i++) {
      this.p.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      this.n.push(nor.getX(i), nor.getY(i), nor.getZ(i));
      this.uv.push(uv ? uv.getX(i) : 0, uv ? uv.getY(i) : 0);
      this.idx.push(base + i);
    }
    g.dispose();
    if (geometry !== g) geometry.dispose();
    return this;
  }

  build(THREE) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }

  mesh(THREE, material, { cast = true, receive = true, name } = {}) {
    if (this.empty) return null;
    const m = new THREE.Mesh(this.build(THREE), material);
    m.castShadow = cast; m.receiveShadow = receive; m.matrixAutoUpdate = false; m.updateMatrix();
    if (name) m.name = name;
    return m;
  }
}

/** Matrix helper: translate + rotate (x,y,z radians, YXZ) + scale. */
export function mat4(THREE, x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  const m = new THREE.Matrix4();
  m.compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), new THREE.Vector3(sx, sy, sz));
  return m;
}

/** Safe library material lookup with a fallback colour. */
export function libMat(ctx, name) {
  try { return ctx.materials?.get?.(name) || new ctx.THREE.MeshStandardMaterial({ color: 0x777777, roughness: 0.85 }); } catch { return new ctx.THREE.MeshStandardMaterial({ color: 0x777777, roughness: 0.85 }); }
}

function canvas(w, h) {
  if (typeof document !== 'undefined') { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  return null;
}

function canvasTex(THREE, c, { repeat = true, srgb = true } = {}) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

/**
 * Office curtain-wall facade: base map (glass + mullions + spandrels) and an
 * emissive map of lit windows. 32 bays x 32 floors per tile.
 * Use with Batch.box su = 1/(32*bay), sv = 1/(32*floor).
 */
export function facadeTextures(THREE, seed, { litRatio = 0.28, warm = true, spandrel = '#1b1e22', glass = '#0f1418', lit = ['#ffd9a0', '#fff1d6', '#cfe6ff'], blinds = 0.35 } = {}) {
  const N = 32, S = 16, W = N * S;
  const base = canvas(W, W), emi = canvas(W, W);
  if (!base || !emi) return null;
  const r = rng(seed), b = base.getContext('2d'), e = emi.getContext('2d');
  b.fillStyle = spandrel; b.fillRect(0, 0, W, W);
  e.fillStyle = '#000'; e.fillRect(0, 0, W, W);
  for (let row = 0; row < N; row++) {
    // whole floors tend to be lit together (cleaning crew, night shift)
    const floorBias = r() < 0.18 ? 0.75 : r() < 0.3 ? 0.02 : litRatio;
    for (let col = 0; col < N; col++) {
      const x = col * S, y = row * S;
      b.fillStyle = glass; b.fillRect(x + 1, y + 2, S - 2, S - 5);
      // subtle sky reflection gradient in glass
      b.fillStyle = `rgba(120,140,160,${0.04 + r() * 0.06})`; b.fillRect(x + 1, y + 2, S - 2, 4);
      if (r() < floorBias) {
        const c = lit[Math.floor(r() * lit.length)];
        e.fillStyle = c; e.globalAlpha = 0.45 + r() * 0.55;
        e.fillRect(x + 1, y + 2, S - 2, S - 5);
        if (r() < blinds) { e.globalAlpha = 1; e.fillStyle = '#000'; e.fillRect(x + 1, y + 2, S - 2, Math.floor((S - 5) * (0.3 + r() * 0.6))); }
        e.globalAlpha = 1;
      }
    }
  }
  return { map: canvasTex(THREE, base), emissiveMap: canvasTex(THREE, emi), litColor: warm ? 0xffe2b8 : 0xdfeeff };
}

/**
 * Sign atlas: rows of text signs on one canvas -> one texture, one draw call.
 * signs: [{text, color, bg, font, glow, stroke}]; returns {texture, rect(i)} UV rects.
 */
export function signAtlas(THREE, signs, { rowH = 96, width = 1024 } = {}) {
  const c = canvas(width, rowH * signs.length);
  if (!c) return null;
  const g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  signs.forEach((s, i) => {
    const y = i * rowH;
    if (s.bg) { g.fillStyle = s.bg; g.fillRect(0, y, width, rowH); }
    if (s.border) { g.strokeStyle = s.border; g.lineWidth = 6; g.strokeRect(6, y + 6, width - 12, rowH - 12); }
    g.font = s.font || `700 ${Math.floor(rowH * 0.62)}px "Barlow Condensed", "Arial Narrow", Arial, sans-serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    const tx = width / 2, ty = y + rowH / 2 + 2;
    if (s.glow) { g.shadowColor = s.color; g.shadowBlur = 18; g.fillStyle = s.color; g.fillText(s.text, tx, ty); g.shadowBlur = 8; }
    g.fillStyle = s.color; g.fillText(s.text, tx, ty);
    if (s.core) { g.shadowBlur = 0; g.fillStyle = s.core; g.globalAlpha = 0.65; g.fillText(s.text, tx, ty); g.globalAlpha = 1; }
    g.shadowBlur = 0;
  });
  const tex = canvasTex(THREE, c, { repeat: false });
  const n = signs.length;
  // canvas row 0 is the top of the texture -> v near 1
  return { texture: tex, rect: (i) => [0, 1 - (i + 1) / n, 1, 1 - i / n] };
}

/**
 * Below-ground pit visible through the ground plane (view-only).
 * The pit interior is drawn first (renderOrder -3), then a colour-less depth mask at the
 * opening (renderOrder -2) makes the y=0 ground plane fail its depth test over the hole.
 * Anything else living below y=0 must be added via `under` so it draws before the mask.
 */
export function makePit(ctx, group, { shape = 'box', x, z, w = 4, d = 4, radius = 6, depth = 10, wallMat, floorMat, rotY = 0 }) {
  const THREE = ctx.THREE;
  const under = [];
  const add = (mesh) => { mesh.renderOrder = -3; mesh.castShadow = false; mesh.receiveShadow = true; group.add(mesh); under.push(mesh); return mesh; };
  let maskGeo;
  if (shape === 'circle') {
    const wallGeo = new THREE.CylinderGeometry(radius, radius, depth, 48, 6, true);
    const m = add(new THREE.Mesh(wallGeo, wallMat.clone()));
    m.material.side = THREE.BackSide;
    m.position.set(x, -depth / 2, z);
    const fl = add(new THREE.Mesh(new THREE.CircleGeometry(radius, 48), floorMat));
    fl.rotation.x = -Math.PI / 2; fl.position.set(x, -depth + 0.01, z);
    maskGeo = new THREE.CircleGeometry(radius + 0.02, 48);
  } else {
    const b = new Batch();
    const cs = Math.cos(rotY), sn = Math.sin(rotY);
    // inward facing walls: build an outward box and flip via BackSide
    b.box(0, -depth / 2, 0, w, depth, d, { skipTop: true, skipBottom: false, su: 0.5, sv: 0.5 });
    const m = add(new THREE.Mesh(b.build(THREE), wallMat.clone()));
    m.material.side = THREE.BackSide;
    m.position.set(x, 0, z); m.rotation.y = rotY;
    maskGeo = new THREE.PlaneGeometry(w + 0.04, d + 0.04);
    maskGeo.rotateX(-Math.PI / 2); maskGeo.rotateY(rotY);
    void cs; void sn;
  }
  const mask = new THREE.Mesh(maskGeo, new THREE.MeshBasicMaterial({ colorWrite: false }));
  if (shape === 'circle') maskGeo.rotateX(-Math.PI / 2);
  mask.position.set(x, 0.004, z);
  mask.renderOrder = -2; mask.castShadow = false; mask.receiveShadow = false; mask.name = 'pit_mask';
  group.add(mask);
  return { addUnder: (obj) => { obj.traverse?.((o) => { o.renderOrder = -3; o.castShadow = false; }); group.add(obj); return obj; } };
}

/** Emissive-only material helper (neon, screens, lamp lenses): bright enough to bloom. */
export function glowMat(THREE, color, intensity = 2.5, opts = {}) {
  return new THREE.MeshStandardMaterial({ color: 0x000000, emissive: color, emissiveIntensity: intensity, roughness: 0.4, metalness: 0, ...opts });
}

/** Instanced copies of one geometry with jittered transforms (trees, bollards, racks). */
export function instanced(THREE, geometry, material, transforms, { cast = true, receive = true } = {}) {
  const im = new THREE.InstancedMesh(geometry, material, transforms.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3(), p = new THREE.Vector3();
  transforms.forEach((t, i) => {
    e.set(t.rx || 0, t.ry || 0, t.rz || 0, 'YXZ'); q.setFromEuler(e);
    p.set(t.x, t.y || 0, t.z); s.set(t.sx ?? t.s ?? 1, t.sy ?? t.s ?? 1, t.sz ?? t.s ?? 1);
    m.compose(p, q, s); im.setMatrixAt(i, m);
  });
  im.castShadow = cast; im.receiveShadow = receive; im.instanceMatrix.needsUpdate = true;
  im.computeBoundingSphere?.();
  return im;
}

/** Irregular puddle decal geometry (merged), to catch reflections on wet ground. */
export function puddles(THREE, list, seed = 7) {
  const r = rng(seed), b = new Batch();
  for (const [x, z, rad] of list) {
    const seg = 14, geo = new THREE.CircleGeometry(1, seg);
    const pos = geo.attributes.position;
    for (let i = 1; i < pos.count; i++) { const k = 0.65 + r() * 0.5; pos.setXY(i, pos.getX(i) * k, pos.getY(i) * k * (0.6 + r() * 0.5)); }
    b.geo(geo, mat4(THREE, x, 0.008, z, -Math.PI / 2, r() * Math.PI, 0, rad, rad, 1));
  }
  return b;
}

/** Rounded box geometry centred on the origin (same idea as three's RoundedBoxGeometry, no addon import). */
export function roundedBoxGeo(THREE, sx, sy, sz, r = 0.1, seg = 2) {
  const rad = Math.max(0.001, Math.min(r, sx / 2, sy / 2, sz / 2));
  const n = seg * 2 + 1, g = new THREE.BoxGeometry(1, 1, 1, n, n, n);
  const pos = g.attributes.position, nor = g.attributes.normal, half = 0.5 / n;
  const bx = sx / 2 - rad, by = sy / 2 - rad, bz = sz / 2 - rad;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    let nx = x - Math.sign(x) * half, ny = y - Math.sign(y) * half, nz = z - Math.sign(z) * half;
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    pos.setXYZ(i, bx * Math.sign(x) + nx * rad, by * Math.sign(y) + ny * rad, bz * Math.sign(z) + nz * rad);
    nor.setXYZ(i, nx, ny, nz);
  }
  return g;
}

/** Octagon-ish AABB set approximating a vertical cylinder (round tanks, columns, planters). */
export function roundColliders(x, z, r, h, surface = 'metal', y0 = 0) {
  return [[1, 0.42], [0.74, 0.74], [0.42, 1]].map(([a, b]) => ({ min: { x: x - r * a, y: y0, z: z - r * b }, max: { x: x + r * a, y: h, z: z + r * b }, surface }));
}

/** AABB strips approximating a yawed box (vehicles). Local -Z is the nose, like marker yaw. */
export function obbColliders(cx, cz, yaw, len, wid, h, segs = 2, surface = 'metal') {
  const out = [], dx = -Math.sin(yaw), dz = -Math.cos(yaw);
  for (let i = 0; i < segs; i++) {
    const t = (i + 0.5) / segs - 0.5, px = cx + dx * t * len, pz = cz + dz * t * len, sl = len / segs;
    const ex = Math.abs(dx) * sl / 2 + Math.abs(dz) * wid / 2, ez = Math.abs(dz) * sl / 2 + Math.abs(dx) * wid / 2;
    out.push({ min: { x: px - ex, y: 0, z: pz - ez }, max: { x: px + ex, y: h, z: pz + ez }, surface });
  }
  return out;
}

/** Vehicle shells (metres): w, l, body height/centre, cabin size/offset, wheel radius/axle offset, collider height h. */
export const CARS = {
  sedan: { w: 1.82, l: 4.5, bh: 0.62, by: 0.66, cw: 1.58, cl: 2.3, ch: 0.58, cz: 0.25, wr: 0.33, wz: 1.45, h: 1.48 },
  suv: { w: 1.95, l: 4.8, bh: 0.8, by: 0.84, cw: 1.76, cl: 3.0, ch: 0.68, cz: 0.5, wr: 0.4, wz: 1.55, h: 1.86 },
  van: { w: 2.0, l: 5.2, bh: 1.0, by: 0.95, cw: 1.9, cl: 4.3, ch: 0.9, cz: 0.4, wr: 0.38, wz: 1.7, h: 2.3, solid: true },
  jeep: { w: 1.85, l: 3.9, bh: 0.62, by: 0.8, cw: 1.7, cl: 1.5, ch: 0.42, cz: 1.05, wr: 0.44, wz: 1.25, h: 1.75, open: true },
};
export const carColliders = (c) => obbColliders(c.x, c.z, c.yaw || 0, CARS[c.kind || 'sedan'].l, CARS[c.kind || 'sedan'].w, CARS[c.kind || 'sedan'].h, Math.abs(Math.sin(2 * (c.yaw || 0))) > 0.3 ? 4 : 2, 'metal');

/**
 * Vehicle from rounded shells: b = {body, glass, wheel, trim, head, tail} Batches (trim/head/tail optional).
 * c = {x, z, yaw, kind}. Round wheels, smooth body: nothing box-edged.
 */
export function addCar(THREE, b, c) {
  const s = CARS[c.kind || 'sedan'], yaw = c.yaw || 0, cs = Math.cos(yaw), sn = Math.sin(yaw), x = c.x, z = c.z;
  const L = (lx, lz) => [x + lx * cs + lz * sn, z - lx * sn + lz * cs];
  const top = s.by + s.bh / 2;
  b.body.rbox(THREE, x, s.by, z, s.w, s.bh, s.l, { r: Math.min(0.24, s.bh * 0.4), rotY: yaw });
  const [kx, kz] = L(0, s.cz);
  if (s.open) { // open utility vehicle: rear tub, bonnet, raked windscreen, roll bar, spare wheel
    b.body.rbox(THREE, kx, top + s.ch / 2 - 0.05, kz, s.cw, s.ch, s.cl, { r: 0.12, rotY: yaw });
    const [hx, hz] = L(0, -s.l / 2 + 0.75); b.body.rbox(THREE, hx, top + 0.1, hz, s.cw - 0.2, 0.28, 1.3, { r: 0.1, rotY: yaw });
    const [gx, gz] = L(0, -0.42); b.glass.rbox(THREE, gx, top + 0.42, gz, s.cw - 0.1, 0.62, 0.06, { r: 0.03, rotY: yaw, rotX: -0.22 });
    const [rx, rz] = L(0, 0.3); (b.trim || b.body).geo(new THREE.TorusGeometry(s.cw / 2 - 0.06, 0.045, 8, 20, Math.PI), mat4(THREE, rx, top, rz, 0, yaw, 0, 1, 0.95, 1));
    const [px, pz] = L(0, s.l / 2 + 0.1); b.wheel.geo(new THREE.CylinderGeometry(s.wr, s.wr, 0.24, 20), mat4(THREE, px, top + 0.1, pz, Math.PI / 2, yaw, 0));
  } else if (s.solid) {
    b.body.rbox(THREE, kx, top + s.ch / 2 - 0.06, kz, s.cw, s.ch, s.cl, { r: 0.22, rotY: yaw });
    const [gx, gz] = L(0, s.cz - s.cl / 2 + 0.6); b.glass.rbox(THREE, gx, top + s.ch / 2 + 0.04, gz, s.cw + 0.03, s.ch * 0.52, 1.26, { r: 0.16, rotY: yaw });
  } else {
    b.glass.rbox(THREE, kx, top + s.ch / 2 - 0.06, kz, s.cw, s.ch, s.cl, { r: 0.22, rotY: yaw });
    b.body.rbox(THREE, kx, top + s.ch - 0.08, kz, s.cw - 0.12, 0.1, s.cl - 0.6, { r: 0.05, rotY: yaw });
  }
  for (const lx of [-1, 1]) for (const lz of [-1, 1]) {
    const [wx, wz] = L(lx * (s.w / 2 - 0.1), lz * s.wz);
    b.wheel.geo(new THREE.CylinderGeometry(s.wr, s.wr, 0.24, 20), mat4(THREE, wx, s.wr, wz, 0, yaw, Math.PI / 2));
    if (b.trim) b.trim.geo(new THREE.CylinderGeometry(s.wr * 0.52, s.wr * 0.52, 0.26, 12), mat4(THREE, wx, s.wr, wz, 0, yaw, Math.PI / 2));
    const lamp = lz < 0 ? b.head : b.tail;
    if (lamp) { const [hx, hz] = L(lx * (s.w / 2 - 0.34), lz * (s.l / 2 - 0.01)); lamp.rbox(THREE, hx, s.by + 0.1, hz, 0.4, 0.15, 0.08, { r: 0.04, rotY: yaw }); }
  }
}

/** Soft streaked falloff map for fake wet-ground reflections and light spill (use with additive quads). */
export function spillTexture(THREE) {
  const c = canvas(64, 128);
  if (!c) return null;
  const g = c.getContext('2d'), r = rng(31);
  const grad = g.createLinearGradient(0, 0, 0, 128);
  grad.addColorStop(0, '#fff'); grad.addColorStop(0.3, '#777'); grad.addColorStop(0.7, '#222'); grad.addColorStop(1, '#000');
  g.fillStyle = grad; g.fillRect(0, 0, 64, 128);
  g.globalCompositeOperation = 'multiply';
  for (let x = 0; x < 64; x += 2) { const v = Math.floor(120 + r() * 135); g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(x, 0, 2, 128); }
  const side = g.createLinearGradient(0, 0, 64, 0);
  side.addColorStop(0, '#000'); side.addColorStop(0.3, '#fff'); side.addColorStop(0.7, '#fff'); side.addColorStop(1, '#000');
  g.fillStyle = side; g.fillRect(0, 0, 64, 128);
  return canvasTex(THREE, c, { repeat: false });
}

/** Additive light-spill material (pairs with spillTexture; plain soft colour without a canvas). */
export function spillMat(THREE, tex, color, strength = 1) {
  const m = new THREE.MeshBasicMaterial({ map: tex || null, color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -5 });
  m.color.multiplyScalar(tex ? strength : strength * 0.25);
  return m;
}

/** Canvas-painted texture (null where there is no canvas, e.g. under Node): draw(g, w, h). */
export function paintTexture(THREE, w, h, draw, opts) {
  const c = canvas(w, h);
  if (!c) return null;
  draw(c.getContext('2d'), w, h);
  return canvasTex(THREE, c, opts);
}
