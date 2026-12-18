// Shared helpers for the refinery and mountain maps (G5b).
// Top half: pure data helpers (Node-safe). Bottom half: a view-only decor batcher that
// merges every decor piece into one mesh per material, so a whole map's dressing costs
// a few dozen draw calls. Nothing here touches the DOM or imports three at module level.

/** Seeded mulberry32 — level data must be identical on every load. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Seeded smooth 3-D value noise in [0,1] (rocks, drifts, dunes). */
export function noise3(seed = 1) {
  const h = (x, y, z) => { let n = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 1274126177) + Math.imul(seed, 1442695041)) | 0; n = Math.imul(n ^ (n >>> 13), 1103515245); n ^= n >>> 16; return (n >>> 0) / 4294967296; };
  const f = (t) => t * t * (3 - 2 * t), l = (a, b, t) => a + (b - a) * t;
  return (x, y, z) => {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z), u = f(x - xi), v = f(y - yi), w = f(z - zi);
    return l(l(l(h(xi, yi, zi), h(xi + 1, yi, zi), u), l(h(xi, yi + 1, zi), h(xi + 1, yi + 1, zi), u), v),
      l(l(h(xi, yi, zi + 1), h(xi + 1, yi, zi + 1), u), l(h(xi, yi + 1, zi + 1), h(xi + 1, yi + 1, zi + 1), u), v), w);
  };
}

/** Yaw that looks from (fx,fz) toward (tx,tz). yaw 0 looks -Z, +yaw turns left. */
export const face = (fx, fz, tx, tz) => Math.atan2(-(tx - fx), -(tz - fz));
const r3 = (v) => Math.round(v * 1000) / 1000;
export const mk = (x, z, yaw = 0, y = 0) => ({ x, y, z, yaw: r3(yaw) });

/** sp_<group>_1..N markers, each facing `toward` [x,z]. pts: [[x,z,y?], ...] */
export function spawnGroup(markers, group, pts, toward) {
  pts.forEach(([x, z, y = 0], i) => { markers[`sp_${group}_${i + 1}`] = mk(x, z, face(x, z, toward[0], toward[1]), y); });
}

/** Block from two corners in any order. */
export function blk(x0, y0, z0, x1, y1, z1, mat, extra) {
  return { min: [Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1)], max: [Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1)], mat, ...(extra || {}) };
}
/** Invisible collider from two corners. */
export function col(x0, y0, z0, x1, y1, z1, surface = 'concrete') {
  return { min: { x: Math.min(x0, x1), y: Math.min(y0, y1), z: Math.min(z0, z1) }, max: { x: Math.max(x0, x1), y: Math.max(y0, y1), z: Math.max(z0, z1) }, surface };
}
/** Collider around a vertical cylinder (inscribed-ish square so the AABB never pokes out far). */
export const colCyl = (x, z, r, y0, y1, surface = 'metal') => col(x - r * 0.78, y0, z - r * 0.78, x + r * 0.78, y1, z + r * 0.78, surface);

/** Plus-shaped collider pair for an axis-aligned soft mound (dune, berm): hugs its knee-high contour. */
export function moundCols(x, z, sx, sy, sz, surface = 'sand') {
  return [col(x - sx * 0.8, 0, z - sz * 0.45, x + sx * 0.8, sy * 0.8, z + sz * 0.45, surface), col(x - sx * 0.45, 0, z - sz * 0.8, x + sx * 0.45, sy * 0.8, z + sz * 0.8, surface)];
}

/**
 * Enterable hut: four walls (door gap centred on `doorSide`), lintel and roof slab.
 * Returns blocks. Walls `t` thick, height h. doorSide: 'n'|'s'|'e'|'w'.
 */
export function hutBlocks(x0, z0, x1, z1, { h = 2.8, t = 0.2, door = 1.1, doorSide = 's', wall = 'plywood', roof = 'corrugated', doorAt = 0.5 } = {}) {
  const out = [];
  const wallX = (z, xa, xb) => out.push(blk(xa, 0, z, xb, h, z + t, wall));
  const wallZ = (x, za, zb) => out.push(blk(x, 0, za, x + t, h, zb, wall));
  const gapX = (z) => { const c = x0 + (x1 - x0) * doorAt; wallX(z, x0, c - door / 2); wallX(z, c + door / 2, x1); out.push(blk(c - door / 2, 2.1, z, c + door / 2, h, z + t, wall, { noShadow: true })); };
  const gapZ = (x) => { const c = z0 + (z1 - z0) * doorAt; wallZ(x, z0 + t, c - door / 2); wallZ(x, c + door / 2, z1 - t); out.push(blk(x, 2.1, c - door / 2, x + t, h, c + door / 2, wall, { noShadow: true })); };
  if (doorSide === 'n') gapX(z0); else wallX(z0, x0, x1);
  if (doorSide === 's') gapX(z1 - t); else wallX(z1 - t, x0, x1);
  if (doorSide === 'w') gapZ(x0); else wallZ(x0, z0 + t, z1 - t);
  if (doorSide === 'e') gapZ(x1 - t); else wallZ(x1 - t, z0 + t, z1 - t);
  out.push(blk(x0 - 0.15, h, z0 - 0.15, x1 + 0.15, h + 0.18, z1 + 0.15, roof));
  return out;
}

/** Stair run from (x0,z0) climbing toward +dir with rises <= 0.4 m. axis 'x'|'z', sign +1|-1. */
export function stairBlocks(x0, z0, width, height, axis = 'z', sign = -1, mat = 'concrete', tread = 0.45) {
  const n = Math.ceil(height / 0.4); const rise = height / n; const out = [];
  for (let i = 0; i < n; i++) {
    const a = i * tread * sign, b = (i + 1) * tread * sign;
    if (axis === 'z') out.push(blk(x0, 0, z0 + a, x0 + width, rise * (i + 1), z0 + b, mat));
    else out.push(blk(x0 + a, 0, z0, x0 + b, rise * (i + 1), z0 + width, mat));
  }
  return out;
}

// ---------------------------------------------------------------------------------
// VIEW ONLY: decor batcher. Usage inside decorate(ctx, group):
//   const d = createDecor(ctx); d.box(d.m('metal_painted', 0xd8d0bc), x,y,z, sx,sy,sz); ...; d.flush(group);
// ---------------------------------------------------------------------------------
const tintCache = new WeakMap();

export function createDecor(ctx, { uv: defaultUv = 2, kit = null } = {}) {
  const THREE = ctx.THREE;
  const buckets = new Map();
  const mats = new Map();
  let lib = tintCache.get(ctx.materials);
  if (!lib) { lib = new Map(); tintCache.set(ctx.materials, lib); }
  const E = new THREE.Euler(), Q = new THREE.Quaternion(), P = new THREE.Vector3(), S = new THREE.Vector3(), M4 = new THREE.Matrix4();
  const UP = new THREE.Vector3(0, 1, 0), RIGHT = new THREE.Vector3(1, 0, 0), O = new THREE.Vector3();

  /** Material key. hex tints a clone; flags: {emissive, noShadow, opacity, side}. */
  function m(name, hex, flags = {}) {
    const key = `${name}|${hex ?? ''}|${flags.emissive ? 'e' : ''}|${flags.opacity ?? ''}|${flags.double ? 'd' : ''}`;
    if (!mats.has(key)) {
      let mat = lib.get(key);
      if (!mat) {
        const own = name.startsWith('_') && kit?.mat ? kit.mat(name) : null; // builder-owned special (_road, _paint, _oil, _glow_*)
        if (own) { mats.set(key, { mat: own, shadow: false }); return key; }
        const base = ctx.materials.get(name);
        mat = hex == null && !flags.opacity && !flags.double ? base : base.clone();
        if (hex != null) { mat.color?.setHex(hex); if (flags.emissive && mat.emissive) { mat.emissive.setHex(hex); mat.emissiveIntensity = flags.emissive; } }
        if (flags.opacity) { mat.transparent = true; mat.opacity = flags.opacity; mat.depthWrite = false; }
        if (flags.double) mat.side = THREE.DoubleSide;
        lib.set(key, mat);
      }
      mats.set(key, { mat, shadow: !flags.noShadow && !flags.emissive && !flags.opacity });
    }
    return key;
  }

  function push(key, g) {
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(g);
  }
  /** Adds geometry (consumed) with transform. r = [rx, ry, rz] Euler YXZ, s = [sx,sy,sz]. */
  function add(key, geo, x, y, z, r, s) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (g !== geo) geo.dispose();
    E.set(r?.[0] || 0, r?.[1] || 0, r?.[2] || 0, 'YXZ'); Q.setFromEuler(E);
    M4.compose(P.set(x, y, z), Q, S.set(s?.[0] ?? 1, s?.[1] ?? 1, s?.[2] ?? 1));
    g.applyMatrix4(M4);
    push(key, g);
  }
  function scaleUv(g, fu, fv) { const uv = g.attributes.uv; if (!uv) return; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * fu, uv.getY(i) * fv); }

  /** Box centred at (x,y,z) with metre-true UVs. o: {ry, rx, rz, uv} */
  function box(key, x, y, z, sx, sy, sz, o = {}) {
    const g = new THREE.BoxGeometry(sx, sy, sz); const u = o.uv || defaultUv; const uv = g.attributes.uv;
    const dims = [[sz, sy], [sz, sy], [sx, sz], [sx, sz], [sx, sy], [sx, sy]];
    for (let f = 0; f < 6; f++) for (let i = 0; i < 4; i++) { const k = f * 4 + i; uv.setXY(k, uv.getX(k) * dims[f][0] / u, uv.getY(k) * dims[f][1] / u); }
    add(key, g, x, y, z, [o.rx, o.ry, o.rz]);
  }
  /** Box resting on the ground: (x, z) centre, y0 bottom. */
  const boxOn = (key, x, y0, z, sx, sy, sz, o) => box(key, x, y0 + sy / 2, z, sx, sy, sz, o);
  /** Vertical cylinder from y0 to y0+h. o: {rt, seg, open, uv, rx, rz, ry, thetaStart, thetaLength} */
  function cyl(key, x, y0, z, r, h, o = {}) {
    const rt = o.rt ?? r; const g = new THREE.CylinderGeometry(rt, r, h, o.seg || 20, o.hs || 1, !!o.open, o.thetaStart || 0, o.thetaLength || Math.PI * 2);
    scaleUv(g, (2 * Math.PI * Math.max(r, rt)) / (o.uv || defaultUv), h / (o.uv || defaultUv));
    if (o.rx || o.rz) { g.translate(0, h / 2, 0); add(key, g, x, y0, z, [o.rx, o.ry, o.rz]); } else add(key, g, x, y0 + h / 2, z, [0, o.ry || 0, 0]);
  }
  /** Round member between two points (pipes, rails, cables, legs). */
  function pipe(key, ax, ay, az, bx, by, bz, r, seg = 10, o = {}) {
    const dir = new THREE.Vector3(bx - ax, by - ay, bz - az); const L = dir.length(); if (L < 1e-4) return;
    const g = o.square ? new THREE.BoxGeometry(r * 2, r * (o.hr || 2), L) : new THREE.CylinderGeometry(r, r, L, seg, 1, !o.caps);
    if (!o.square) { g.rotateX(Math.PI / 2); scaleUv(g, (2 * Math.PI * r) / defaultUv, L / defaultUv); }
    else scaleUv(g, L / defaultUv, (r * 2) / defaultUv);
    const m = new THREE.Matrix4().lookAt(O, dir, Math.abs(dir.y / L) > 0.98 ? RIGHT : UP);
    m.setPosition((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2); g.applyMatrix4(m);
    const gg = g.index ? g.toNonIndexed() : g; if (gg !== g) g.dispose(); push(key, gg);
  }
  /** Square-section member between two points (beams, braces, ladder rails). */
  const beam = (key, ax, ay, az, bx, by, bz, w, h) => pipe(key, ax, ay, az, bx, by, bz, w / 2, 4, { square: true, hr: h ? (h / w) * 2 : 2 });
  /** Sphere / ellipsoid / dome. o: {thetaLength (from top), seg} s = scale per axis */
  function sphere(key, x, y, z, r, o = {}) {
    const g = new THREE.SphereGeometry(r, o.seg || 16, o.rings || (o.thetaLength && o.thetaLength < Math.PI ? 6 : 12), 0, Math.PI * 2, 0, o.thetaLength || Math.PI);
    scaleUv(g, (2 * Math.PI * r) / defaultUv, (Math.PI * r) / defaultUv);
    add(key, g, x, y, z, [o.rx, o.ry, o.rz], o.s);
  }
  /** Area-weighted smooth normals for a triangle soup whose shared corners carry the same key. */
  function smoothNormals(g, keys) {
    const p = g.attributes.position.array, n = g.attributes.position.count, acc = new Map(), nor = new Float32Array(n * 3);
    for (let i = 0; i < n; i += 3) {
      const a = i * 3, ux = p[a + 3] - p[a], uy = p[a + 4] - p[a + 1], uz = p[a + 5] - p[a + 2], vx = p[a + 6] - p[a], vy = p[a + 7] - p[a + 1], vz = p[a + 8] - p[a + 2];
      const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
      for (let k = 0; k < 3; k++) { let t = acc.get(keys[i + k]); if (!t) acc.set(keys[i + k], t = [0, 0, 0]); t[0] += fx; t[1] += fy; t[2] += fz; }
    }
    for (let i = 0; i < n; i++) { const t = acc.get(keys[i]), l = Math.hypot(t[0], t[1], t[2]) || 1; nor[i * 3] = t[0] / l; nor[i * 3 + 1] = t[1] / l; nor[i * 3 + 2] = t[2] / l; }
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    return nor;
  }
  /**
   * Boulder / crag: noise-displaced sphere with a few soft planar breaks, smooth-shaded.
   * (sx,sy,sz) are radii in metres. o.cap = material key for a snow/sand shell lying on the upward faces.
   */
  function rock(key, x, y, z, sx, sy, sz, ry = 0, seed = 1, detail = 4, o = {}) {
    const g = new THREE.IcosahedronGeometry(1, Math.max(2, detail)); const pos = g.attributes.position, n = pos.count;
    const R = rng(seed * 7919 + 13), N = noise3(seed * 31 + 7), cuts = [], keys = new Array(n);
    for (let i = 3 + Math.floor(R() * 3); i > 0; i--) { const a = R() * Math.PI * 2, e = (R() - 0.3) * 1.5; cuts.push([Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e), 0.6 + R() * 0.3]); }
    for (let i = 0; i < n; i++) {
      let px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
      keys[i] = Math.round(px * 2000) + ',' + Math.round(py * 2000) + ',' + Math.round(pz * 2000);
      const f = 0.8 + N(px * 1.2 + 5, py * 1.2 + 5, pz * 1.2 + 5) * 0.42 + N(px * 3.3, py * 3.3, pz * 3.3) * 0.1;
      px *= f; py *= f; pz *= f;
      for (const c of cuts) { const t = px * c[0] + py * c[1] + pz * c[2] - c[3]; if (t > 0) { px -= c[0] * t * 0.85; py -= c[1] * t * 0.85; pz -= c[2] * t * 0.85; } }
      pos.setXYZ(i, px * sx, py * sy, pz * sz);
    }
    const nor = smoothNormals(g, keys);
    scaleUv(g, (Math.PI * 2 * Math.max(sx, sz)) / (defaultUv * 1.5), (Math.PI * sy) / (defaultUv * 1.5));
    if (o.cap) {
      const th = o.capT ?? Math.min(0.5, 0.05 * Math.min(sx, sz) + 0.05), lo = o.capMin ?? 0.34, P = pos.array, U = g.attributes.uv.array, cp = [], cn = [], cu = [];
      for (let i = 0; i < n; i += 3) {
        if (nor[i * 3 + 1] < lo || nor[i * 3 + 4] < lo || nor[i * 3 + 7] < lo) continue;
        for (let k = i; k < i + 3; k++) {
          const ny = nor[k * 3 + 1], w = Math.min(1, (ny - lo) / 0.36), off = 0.015 + th * w * w * (3 - 2 * w);
          cp.push(P[k * 3] + nor[k * 3] * off, P[k * 3 + 1] + ny * off + off * 0.4, P[k * 3 + 2] + nor[k * 3 + 2] * off); cn.push(nor[k * 3], ny, nor[k * 3 + 2]); cu.push(U[k * 2], U[k * 2 + 1]);
        }
      }
      if (cp.length) {
        const cg = new THREE.BufferGeometry();
        cg.setAttribute('position', new THREE.Float32BufferAttribute(cp, 3)); cg.setAttribute('normal', new THREE.Float32BufferAttribute(cn, 3)); cg.setAttribute('uv', new THREE.Float32BufferAttribute(cu, 2));
        add(o.cap, cg, x, y, z, [0, ry, 0]);
      }
    }
    add(key, g, x, y, z, [0, ry, 0]);
  }
  /** Rings of points (same count, wrapped) -> smooth-shaded surface. Ring 0 is the top/centre. */
  function ringMesh(rings, uvS = defaultUv) {
    const n = rings[0].length, pos = [], uv = [], idx = [];
    for (const ring of rings) for (const p of ring) { pos.push(p[0], p[1], p[2]); uv.push(p[0] / uvS, (p[2] + p[1] * 0.5) / uvS); }
    for (let j = 0; j + 1 < rings.length; j++) for (let i = 0; i < n; i++) { const a = j * n + i, b = j * n + ((i + 1) % n), c = a + n, e = b + n; idx.push(a, b, c, b, e, c); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeVertexNormals();
    return g;
  }
  /**
   * Soft mound resting on y (dune, snow drift, berm): the rim meets the ground tangentially.
   * (sx,sz) footprint radii, sy height. o: {ry, seg, rings, seed, skew (-1..1 pushes the crest along local +X), lump, pow}
   */
  function mound(key, x, y, z, sx, sy, sz, o = {}) {
    const seg = o.seg || 18, nr = o.rings || 6, skew = o.skew || 0, lump = o.lump ?? 0.25, pw = o.pow || 1, N = noise3((o.seed || 1) * 131 + 3), rings = [];
    for (let j = 0; j <= nr; j++) {
      const t = j / nr, ring = [];
      for (let i = 0; i < seg; i++) {
        const a = (i / seg) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
        const rr = t * (1 + lump * 0.7 * (N(ca * 1.3 + 3, 7.5, sa * 1.3 + 3) - 0.5));
        const hgt = Math.pow(Math.cos(t * Math.PI / 2), 2 * pw) * (1 + lump * 1.2 * (N(ca * rr * 2.1 + 9, 1.5, sa * rr * 2.1 + 9) - 0.5));
        ring.push([(ca * rr + skew * 0.5 * hgt) * sx, hgt * sy - 0.04, sa * rr * sz]);
      }
      rings.push(ring);
    }
    add(key, ringMesh(rings, o.uv || defaultUv * 2), x, y, z, [0, o.ry || 0, 0]);
  }
  /** Pipe through a polyline with swept elbows and weld collars at every corner. pts: [[x,y,z], ...] */
  function run(key, pts, r, seg = 12, bend = r * 2.6) {
    const V = pts.map((p) => new THREE.Vector3(p[0], p[1], p[2])); let s = V[0];
    for (let i = 1; i < V.length; i++) {
      const B = V[i];
      if (i === V.length - 1) { pipe(key, s.x, s.y, s.z, B.x, B.y, B.z, r, seg); break; }
      const din = B.clone().sub(V[i - 1]), dout = V[i + 1].clone().sub(B), li = din.length(), lo = dout.length(); din.divideScalar(li); dout.divideScalar(lo);
      const k = Math.min(bend, li * 0.45, lo * 0.45), a = B.clone().addScaledVector(din, -k), c = B.clone().addScaledVector(dout, k);
      pipe(key, s.x, s.y, s.z, a.x, a.y, a.z, r, seg);
      const tg = new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(a, B, c), 7, r, seg, false);
      scaleUv(tg, (k * 1.6) / defaultUv, (2 * Math.PI * r) / defaultUv);
      push(key, tg.toNonIndexed()); tg.dispose();
      for (const [q, dq] of [[a, din], [c, dout]]) pipe(key, q.x - dq.x * 0.05, q.y - dq.y * 0.05, q.z - dq.z * 0.05, q.x + dq.x * 0.05, q.y + dq.y * 0.05, q.z + dq.z * 0.05, r * 1.16, seg, { caps: true });
      s = c;
    }
  }
  /**
   * Conifer: tapered trunk, drooping needle skirts with a ragged rim, snow lying on every tier.
   * needles: [keyA, keyB] (double-sided materials). o: {lean, tiers, seg}
   */
  function conifer(bark, needles, snowKey, x, z, h, r, seed = 1, o = {}) {
    const R = rng(seed * 977 + 5), tiers = o.tiers || 6, seg = o.seg || 12, lean = o.lean || 0, rot = [lean, 0, lean * 0.7];
    cyl(bark, x, 0, z, 0.07 + h * 0.022, h * 0.9, { rt: 0.03, seg: 7, rx: lean || 1e-6, rz: lean * 0.7 });
    for (let k = 0; k < tiers; k++) {
      const f = k / (tiers - 1), y0 = h * (0.2 + 0.62 * f), rr = r * (1 - 0.8 * f), hh = h * (0.3 - 0.1 * f), tw = R() * 6.28, lift = hh * 0.04 + 0.03;
      const rim = []; for (let i = 0; i < seg; i++) rim.push((i % 2 ? 0.7 : 1) * (0.86 + R() * 0.28));
      const ring = (rad, yf, wob, up = 0) => rim.map((m, i) => { const a = tw + (i / seg) * Math.PI * 2, q = rr * rad * (1 + (m - 1) * wob); return [Math.cos(a) * q, y0 + hh * yf - (wob === 1 ? (m - 0.7) * hh * 0.25 : 0) + up, Math.sin(a) * q]; });
      add(needles[k % needles.length], ringMesh([ring(0.04, 1, 0), ring(0.58, 0.36, 0.4), ring(1, 0.04, 1)]), x, 0, z, rot);
      if (snowKey) add(snowKey, ringMesh([ring(0.03, 1, 0, lift), ring(0.56, 0.37, 0.4, lift), ring(0.8, 0.2, 0.8, lift * 0.6)]), x, 0, z, rot);
    }
    if (snowKey) cyl(snowKey, x, h * 0.9, z, r * 0.07, h * 0.1, { rt: 0.01, seg: 6 });
  }
  /** Torus (valve wheels, wire coils, rings). Axis along local Z unless rx given. */
  function torus(key, x, y, z, R, r, o = {}) {
    const g = new THREE.TorusGeometry(R, r, o.ts || 6, o.rs || 16, o.arc || Math.PI * 2);
    add(key, g, x, y, z, [o.rx || 0, o.ry || 0, o.rz || 0]);
  }
  /** Flat horizontal plate (decals, markings, stains) lying at height y. */
  function plate(key, x, y, z, sx, sz, ry = 0) {
    const g = new THREE.PlaneGeometry(sx, sz); g.rotateX(-Math.PI / 2); scaleUv(g, sx / defaultUv, sz / defaultUv);
    add(key, g, x, y, z, [0, ry, 0]);
  }
  function disc(key, x, y, z, r, seg = 24, inner = 0) {
    const g = inner > 0 ? new THREE.RingGeometry(inner, r, seg) : new THREE.CircleGeometry(r, seg); g.rotateX(-Math.PI / 2);
    add(key, g, x, y, z);
  }
  /** Arbitrary geometry (consumed). */
  const geom = (key, g, x = 0, y = 0, z = 0, r, s) => add(key, g, x, y, z, r, s);

  /** Merge each bucket into one mesh and add to group. Returns draw-call count. */
  function flush(group) {
    let n = 0;
    for (const [key, list] of buckets) {
      if (!list.length) continue;
      let count = 0; for (const g of list) count += g.attributes.position.count;
      const pos = new Float32Array(count * 3), nor = new Float32Array(count * 3), uv = new Float32Array(count * 2);
      let o = 0;
      for (const g of list) {
        const c = g.attributes.position.count;
        pos.set(g.attributes.position.array.subarray(0, c * 3), o * 3);
        if (g.attributes.normal) nor.set(g.attributes.normal.array.subarray(0, c * 3), o * 3);
        if (g.attributes.uv) uv.set(g.attributes.uv.array.subarray(0, c * 2), o * 2);
        o += c; g.dispose();
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      geo.computeBoundingSphere(); geo.computeBoundingBox();
      const { mat, shadow } = mats.get(key);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = shadow; mesh.receiveShadow = !mat.transparent; mesh.name = `decor:${key.split('|')[0]}`;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      group.add(mesh); n++;
    }
    buckets.clear();
    return n;
  }

  return { THREE, m, box, boxOn, cyl, pipe, beam, sphere, rock, mound, run, conifer, torus, plate, disc, geom, flush };
}

/** Lattice mast (square or triangular) from y0 to y0+h, tapering. View-only via decor. */
export function lattice(d, key, x, z, y0, h, base, top, sides = 4, braceEvery = 3, member = 0.08) {
  const pts = (y) => {
    const t = (y - y0) / h; const w = base + (top - base) * t; const out = [];
    for (let i = 0; i < sides; i++) { const a = (i / sides) * Math.PI * 2 + Math.PI / sides; out.push([x + Math.cos(a) * w, y, z + Math.sin(a) * w]); }
    return out;
  };
  const steps = Math.max(1, Math.round(h / braceEvery));
  for (let s = 0; s < steps; s++) {
    const ya = y0 + (s / steps) * h, yb = y0 + ((s + 1) / steps) * h; const A = pts(ya), B = pts(yb);
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      d.pipe(key, ...A[i], ...B[i], member, 5);
      d.pipe(key, ...B[i], ...B[j], member * 0.7, 4);
      d.pipe(key, ...(s % 2 ? A[i] : A[j]), ...(s % 2 ? B[j] : B[i]), member * 0.55, 4);
    }
  }
}
