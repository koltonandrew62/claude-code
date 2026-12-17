// Prop modelling kit (O3). Pure JS: receives THREE as a parameter and never imports it,
// so props.js stays importable from Node / headless sims. No DOM access anywhere:
// decal and alpha textures are generated as DataTextures from typed arrays.

export function mulberry32(seed) {
  let a = (seed >>> 0) || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * Collects parts per material, bakes metre-scale UVs and vertex-colour grime, then merges
 * them into one BufferGeometry per material. Result is a template shared by all instances.
 */
export class PartBuilder {
  constructor(T, seed = 1, opts = {}) {
    this.T = T; this.rng = mulberry32(seed); this.parts = new Map();
    this.grime = opts.grime ?? 0.62; this.grimeH = opts.grimeH ?? 0.45;
    this._m = new T.Matrix4(); this._q = new T.Quaternion(); this._e = new T.Euler(); this._v = new T.Vector3(); this._s = new T.Vector3();
  }
  r(a = 0, b = 1) { return a + (b - a) * this.rng(); }
  /** add(material, geometry, {x,y,z, rx,ry,rz, order, sx,sy,sz, s, c: tint, uv:'box'|'keep'|'cyl', uvs}) */
  add(mat, geo, o = {}) {
    const T = this.T;
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    if (!g.attributes.normal) g.computeVertexNormals();
    this._e.set(o.rx || 0, o.ry || 0, o.rz || 0, o.order || 'XYZ');
    this._q.setFromEuler(this._e);
    const s = o.s ?? 1;
    this._s.set((o.sx ?? 1) * s, (o.sy ?? 1) * s, (o.sz ?? 1) * s);
    this._v.set(o.x || 0, o.y || 0, o.z || 0);
    this._m.compose(this._v, this._q, this._s);
    // keep original UVs around for 'keep' mode (decals) before transforming
    g.applyMatrix4(this._m);
    const n = g.attributes.position.count;
    const pos = g.attributes.position.array, nor = g.attributes.normal.array;
    let uv = g.attributes.uv ? g.attributes.uv.array : null;
    const mode = o.uv || 'box';
    if (mode === 'box' || !uv) {
      uv = new Float32Array(n * 2);
      const k = o.uvs ?? 1;
      for (let i = 0; i < n; i++) {
        const ax = Math.abs(nor[i * 3]), ay = Math.abs(nor[i * 3 + 1]), az = Math.abs(nor[i * 3 + 2]);
        const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
        if (ax >= ay && ax >= az) { uv[i * 2] = z * k; uv[i * 2 + 1] = y * k; }
        else if (ay >= az) { uv[i * 2] = x * k; uv[i * 2 + 1] = z * k; }
        else { uv[i * 2] = x * k; uv[i * 2 + 1] = y * k; }
      }
    } else if (mode === 'scale') { // scale existing 0..1 UVs to metres
      uv = uv.slice(); for (let i = 0; i < n; i++) { uv[i * 2] *= o.us || 1; uv[i * 2 + 1] *= o.vs || 1; }
    }
    const col = new Float32Array(n * 3);
    const c = o.c ?? 1;
    let cr, cg, cb;
    if (typeof c === 'number' && c <= 4) { cr = cg = cb = c; }
    else { const cc = new T.Color(c); cr = cc.r; cg = cc.g; cb = cc.b; }
    for (let i = 0; i < n; i++) { col[i * 3] = cr; col[i * 3 + 1] = cg; col[i * 3 + 2] = cb; }
    const out = { pos: new Float32Array(pos), nor: new Float32Array(nor), uv: new Float32Array(uv), col, noGrime: !!o.noGrime };
    if (!this.parts.has(mat)) this.parts.set(mat, []);
    this.parts.get(mat).push(out);
    g.dispose();
    return this;
  }
  /** Merge into [{mat, geometry}] */
  build() {
    const T = this.T, res = [];
    for (const [mat, list] of this.parts) {
      let n = 0; for (const p of list) n += p.pos.length / 3;
      const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), uv = new Float32Array(n * 2), col = new Float32Array(n * 3);
      let o = 0;
      for (const p of list) {
        const cnt = p.pos.length / 3;
        pos.set(p.pos, o * 3); nor.set(p.nor, o * 3); uv.set(p.uv, o * 2);
        for (let i = 0; i < cnt; i++) {
          const y = p.pos[i * 3 + 1], ny = p.nor[i * 3 + 1];
          let f = p.noGrime ? 1 : this.grime + (1 - this.grime) * smooth(0, this.grimeH, y);
          if (ny < -0.6) f *= 0.6;
          col[(o + i) * 3] = p.col[i * 3] * f; col[(o + i) * 3 + 1] = p.col[i * 3 + 1] * f; col[(o + i) * 3 + 2] = p.col[i * 3 + 2] * f;
        }
        o += cnt;
      }
      const geo = new T.BufferGeometry();
      geo.setAttribute('position', new T.BufferAttribute(pos, 3));
      geo.setAttribute('normal', new T.BufferAttribute(nor, 3));
      geo.setAttribute('uv', new T.BufferAttribute(uv, 2));
      geo.setAttribute('color', new T.BufferAttribute(col, 3));
      geo.computeBoundingBox(); geo.computeBoundingSphere();
      res.push({ mat, geometry: geo });
    }
    return res;
  }
}

// ---------- primitive geometry helpers (all centred, metres) ----------
export function geo(T) {
  const box = (w, h, d) => new T.BoxGeometry(w, h, d);
  /** Chamfered box: crisp 45-degree bevels catch light like real edges. */
  const cbox = (w, h, d, b = 0.01) => {
    b = Math.min(b, w / 2 - 1e-3, h / 2 - 1e-3, d / 2 - 1e-3);
    if (b < 0.002) return box(w, h, d);
    const s = new T.Shape(), x = w / 2 - b, y = h / 2 - b;
    s.moveTo(-x, -y); s.lineTo(x, -y); s.lineTo(x, y); s.lineTo(-x, y); s.lineTo(-x, -y);
    const g = new T.ExtrudeGeometry(s, { depth: d - 2 * b, bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelSegments: 1, curveSegments: 1 });
    g.translate(0, 0, -(d - 2 * b) / 2);
    return g;
  };
  const cyl = (rt, rb, h, seg = 16, open = false) => new T.CylinderGeometry(rt, rb, h, seg, 1, open);
  /** Extrude a 2D profile (array of [x,y]) along Z by depth (centred). */
  const prism = (pts, depth, bevel = 0) => {
    const s = new T.Shape(); s.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i++) s.lineTo(pts[i][0], pts[i][1]);
    const g = new T.ExtrudeGeometry(s, bevel > 0
      ? { depth: depth - 2 * bevel, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel * 0.7, bevelSegments: 1, curveSegments: 4 }
      : { depth, bevelEnabled: false, curveSegments: 4 });
    g.translate(0, 0, bevel > 0 ? -(depth - 2 * bevel) / 2 : -depth / 2);
    return g;
  };
  const lathe = (pts, seg = 24) => new T.LatheGeometry(pts.map(([x, y]) => new T.Vector2(x, y)), seg);
  const sphere = (r, ws = 12, hs = 8) => new T.SphereGeometry(r, ws, hs);
  const plane = (w, h) => new T.PlaneGeometry(w, h);
  /** Tube between two points (radius r). */
  const rod = (a, b, r = 0.02, seg = 6) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], len = Math.hypot(dx, dy, dz);
    const g = new T.CylinderGeometry(r, r, len, seg, 1, false);
    const q = new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), new T.Vector3(dx / len, dy / len, dz / len));
    g.applyQuaternion(q); g.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
    return g;
  };
  /** Square-section bar between two points (scaffold tubes, angle iron). */
  const bar = (a, b, w = 0.05, h = w) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], len = Math.hypot(dx, dy, dz);
    const g = new T.BoxGeometry(w, len, h);
    const q = new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), new T.Vector3(dx / len, dy / len, dz / len));
    g.applyQuaternion(q); g.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
    return g;
  };
  /** Displace vertices by a smooth seeded noise (lumpy rocks, sacks, tarps, dents). */
  const lumpy = (g, amt, rng, freq = 2.2, keepBottom = true) => {
    g = g.index ? g : g; const p = g.attributes.position;
    const ph = [rng() * 10, rng() * 10, rng() * 10, rng() * 10, rng() * 10, rng() * 10];
    const v = new T.Vector3();
    // weld-safe: noise is a pure function of position, so shared verts move together
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      const n = Math.sin(v.x * freq + ph[0]) * Math.sin(v.y * freq * 1.3 + ph[1]) * Math.sin(v.z * freq * 0.9 + ph[2])
        + 0.5 * Math.sin(v.x * freq * 2.7 + ph[3]) * Math.sin(v.z * freq * 2.3 + ph[4]) * Math.sin(v.y * freq * 2.1 + ph[5]);
      const len = v.length() || 1;
      let k = 1 + (n * amt) / len;
      if (keepBottom && v.y < -0.0001) k = 1 + (n * amt * 0.3) / len;
      p.setXYZ(i, v.x * k, v.y * k, v.z * k);
    }
    g.computeVertexNormals();
    return g;
  };
  return { box, cbox, cyl, prism, lathe, sphere, plane, rod, bar, lumpy };
}

// ---------- materials ----------
// Custom material recipes. `base` borrows the library material's surface maps (normal,
// roughness) so procedural paints still share the G3 look; colour comes from here.
export const CUSTOM_MATS = {
  paint_olive: { base: 'metal_painted', color: 0x4b4f36, rough: 0.72, metal: 0.25 },
  paint_tan: { base: 'metal_painted', color: 0x9c8a66, rough: 0.75, metal: 0.2 },
  paint_red: { base: 'metal_painted', color: 0x8e2418, rough: 0.55, metal: 0.3 },
  paint_blue: { base: 'metal_painted', color: 0x24476b, rough: 0.6, metal: 0.3 },
  paint_grey: { base: 'metal_painted', color: 0x6c7074, rough: 0.6, metal: 0.35 },
  paint_white: { base: 'metal_painted', color: 0xc9c6bb, rough: 0.6, metal: 0.2 },
  paint_yellow: { base: 'metal_painted', color: 0xc7951c, rough: 0.6, metal: 0.25 },
  paint_black: { base: 'metal_painted', color: 0x1d1f20, rough: 0.6, metal: 0.3 },
  paint_sedan_a: { base: 'metal_painted', color: 0x6e6a5e, rough: 0.5, metal: 0.4 },
  burnt: { base: 'rust', color: 0x2b2420, rough: 0.95, metal: 0.4 },
  scorched: { base: 'rust', color: 0x4a3426, rough: 0.9, metal: 0.5 },
  rubber: { base: 'gun_polymer', color: 0x161616, rough: 0.92, metal: 0 },
  steel: { base: 'metal', color: 0x8b9096, rough: 0.45, metal: 0.85 },
  steel_dark: { base: 'gun_metal', color: 0x3a3d40, rough: 0.55, metal: 0.8 },
  chrome: { base: 'metal', color: 0xb8bcc0, rough: 0.2, metal: 1 },
  galvanised: { base: 'metal', color: 0x9aa0a2, rough: 0.5, metal: 0.8 },
  plastic_black: { base: 'gun_polymer', color: 0x1c1d1e, rough: 0.6, metal: 0 },
  plastic_grey: { base: 'gun_polymer', color: 0x4c4f52, rough: 0.55, metal: 0 },
  canvas: { base: 'fabric', color: 0x5b5a3c, rough: 0.95, metal: 0 },
  hull_grey: { base: 'fabric', color: 0x2f3336, rough: 0.7, metal: 0 },
  canvas_stripe: { base: 'fabric', color: 0x8f2f26, rough: 0.9, metal: 0 },
  canvas_cream: { base: 'fabric', color: 0xb9ab88, rough: 0.9, metal: 0 },
  cardboard: { base: 'plywood', color: 0x9c7c52, rough: 0.9, metal: 0 },
  paper: { base: 'plaster', color: 0xd8d3c4, rough: 0.9, metal: 0 },
  leaf_palm: { color: 0x4b5e2a, rough: 0.8, metal: 0, alpha: 'palm', side: 2 },
  leaf_pine: { color: 0x2a3a26, rough: 0.9, metal: 0, alpha: 'pine', side: 2 },
  bark: { base: 'wood', color: 0x5b4a3a, rough: 0.95, metal: 0 },
  bark_palm: { base: 'wood', color: 0x7d6a52, rough: 0.95, metal: 0 },
  chainlink: { color: 0x9aa0a2, rough: 0.5, metal: 0.8, alpha: 'chainlink', side: 2 },
  glass_dark: { base: 'glass', color: 0x1b2226, rough: 0.08, metal: 0.2, opacity: 0.55 },
  glass_broken: { base: 'glass', color: 0x2a3236, rough: 0.15, metal: 0.2, alpha: 'shatter', side: 2 },
  lamp_lens: { color: 0xffe0b0, emissive: 0xffb060, emissiveIntensity: 3, rough: 0.3, metal: 0 },
  screen: { color: 0x0b1410, emissive: 0x6fb0a0, emissiveIntensity: 1.2, rough: 0.2, metal: 0, alpha: 'screen', useMapAsEmissive: true },
  led_green: { color: 0x0a2a10, emissive: 0x30ff60, emissiveIntensity: 2, rough: 0.4, metal: 0 },
  led_red: { color: 0x2a0a0a, emissive: 0xff3020, emissiveIntensity: 2, rough: 0.4, metal: 0 },
  stencil_white: { color: 0xd6d0bf, rough: 0.8, metal: 0, alpha: 'stencil', transparent: false, decal: true },
  stencil_yellow: { color: 0xc8a033, rough: 0.8, metal: 0, alpha: 'stencil', decal: true },
  stencil_black: { color: 0x141414, rough: 0.8, metal: 0, alpha: 'stencil', decal: true },
  hazard_diamond: { color: 0xffffff, rough: 0.6, metal: 0, alpha: 'hazard', decal: true },
  hazard_stripes: { color: 0xffffff, rough: 0.7, metal: 0.2, alpha: 'stripes', decal: true },
  produce_orange: { base: 'fabric', color: 0xc8671e, rough: 0.7, metal: 0 },
  produce_green: { base: 'fabric', color: 0x5d7a2a, rough: 0.7, metal: 0 },
  produce_red: { base: 'fabric', color: 0x8e2418, rough: 0.7, metal: 0 },
};

const FALLBACK = { concrete: 0x8a8a85, concrete_dark: 0x5f5f5a, wood: 0x7a5a3a, plywood: 0x9a7a52, metal: 0x6d7378, metal_painted: 0x5d6468, rust: 0x6b3d22, sand: 0xc9ae7c, sandbag: 0xa8956b, tarp: 0x3f4a3a, fabric: 0x55554a, camo: 0x4f5a3c, rock: 0x77746c, glass: 0x88aacc, asphalt: 0x2b2b2e, dirt: 0x5a4a38, corrugated: 0x707478, container_red: 0x8a2c20, container_blue: 0x23476b, container_green: 0x3b5a36, container_yellow: 0xc49a1c, gun_metal: 0x2e3134, gun_polymer: 0x202224, emissive_light: 0xffe0b0, emissive_screen: 0x8fe0c0, emissive_warning: 0xff5020 };

const matCache = new WeakMap(); // library -> Map(name -> material)
const texCache = new Map();     // THREE -> Map(key -> texture)

function libGet(lib, name) {
  try { return lib && typeof lib.get === 'function' ? lib.get(name) : null; } catch { return null; }
}

/** Resolve a material name (library or custom recipe) to a vertex-colour-enabled material. */
export function resolveMaterial(T, lib, name) {
  const key = lib || T;
  let m = matCache.get(key);
  if (!m) { m = new Map(); matCache.set(key, m); }
  if (m.has(name)) return m.get(name);
  let out;
  const recipe = CUSTOM_MATS[name];
  if (recipe) {
    const base = recipe.base ? libGet(lib, recipe.base) : null;
    out = new T.MeshStandardMaterial({ color: recipe.color, roughness: recipe.rough ?? 0.8, metalness: recipe.metal ?? 0 });
    if (base && !recipe.alpha) {
      if (base.normalMap) { out.normalMap = base.normalMap; out.normalScale = base.normalScale?.clone?.() || out.normalScale; }
      if (base.roughnessMap) out.roughnessMap = base.roughnessMap;
      if (base.aoMap) out.aoMap = base.aoMap;
    }
    if (recipe.emissive) { out.emissive = new T.Color(recipe.emissive); out.emissiveIntensity = recipe.emissiveIntensity ?? 1; }
    if (recipe.alpha) {
      const tex = alphaTexture(T, recipe.alpha);
      out.map = tex; out.alphaTest = 0.5;
      if (recipe.useMapAsEmissive) out.emissiveMap = tex;
    }
    if (recipe.opacity) { out.transparent = true; out.opacity = recipe.opacity; out.depthWrite = false; }
    if (recipe.side === 2) out.side = T.DoubleSide;
    if (recipe.decal) { out.polygonOffset = true; out.polygonOffsetFactor = -2; out.polygonOffsetUnits = -2; }
    out.vertexColors = true;
  } else {
    const src = libGet(lib, name);
    if (src && src.isMaterial) {
      out = src.clone();
      if (src.onBeforeCompile && Object.prototype.hasOwnProperty.call(src, 'onBeforeCompile')) out.onBeforeCompile = src.onBeforeCompile;
      if (Object.prototype.hasOwnProperty.call(src, 'customProgramCacheKey')) out.customProgramCacheKey = src.customProgramCacheKey;
      if ('vertexColors' in out && !out.isShaderMaterial) out.vertexColors = true;
    } else {
      out = new T.MeshStandardMaterial({ color: FALLBACK[name] ?? 0x808080, roughness: 0.8, metalness: /metal|rust|gun/.test(name) ? 0.6 : 0.05, vertexColors: true });
      if (name.startsWith('emissive')) { out.emissive = new T.Color(FALLBACK[name] ?? 0xffffff); out.emissiveIntensity = 2; }
    }
  }
  out.name = `prop_${name}`;
  m.set(name, out);
  return out;
}

// ---------- DataTextures (no DOM) ----------
function makeTex(T, w, h, fill, opts = {}) {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4; const c = fill(x / w, y / h, x, y);
    data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = c[3];
  }
  const t = new T.DataTexture(data, w, h, T.RGBAFormat);
  t.colorSpace = opts.srgb === false ? T.NoColorSpace : T.SRGBColorSpace;
  t.wrapS = t.wrapT = opts.repeat ? T.RepeatWrapping : T.ClampToEdgeWrapping;
  t.magFilter = T.LinearFilter; t.minFilter = T.LinearMipmapLinearFilter; t.generateMipmaps = true;
  t.anisotropy = 4; t.needsUpdate = true;
  return t;
}

// 5x7 stencil font (rows top->bottom, 5 bits each, MSB = left). Stencil gaps are added at render.
const FONT = {
  A: [14, 17, 17, 31, 17, 17, 17], B: [30, 17, 17, 30, 17, 17, 30], C: [14, 17, 16, 16, 16, 17, 14], D: [30, 17, 17, 17, 17, 17, 30],
  E: [31, 16, 16, 30, 16, 16, 31], F: [31, 16, 16, 30, 16, 16, 16], G: [14, 17, 16, 23, 17, 17, 15], H: [17, 17, 17, 31, 17, 17, 17],
  I: [14, 4, 4, 4, 4, 4, 14], J: [7, 2, 2, 2, 2, 18, 12], K: [17, 18, 20, 24, 20, 18, 17], L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17], N: [17, 17, 25, 21, 19, 17, 17], O: [14, 17, 17, 17, 17, 17, 14], P: [30, 17, 17, 30, 16, 16, 16],
  Q: [14, 17, 17, 17, 21, 18, 13], R: [30, 17, 17, 30, 20, 18, 17], S: [15, 16, 16, 14, 1, 1, 30], T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14], V: [17, 17, 17, 17, 17, 10, 4], W: [17, 17, 17, 21, 21, 21, 10], X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4], Z: [31, 1, 2, 4, 8, 16, 31], 0: [14, 17, 19, 21, 25, 17, 14], 1: [4, 12, 4, 4, 4, 4, 14],
  2: [14, 17, 1, 2, 4, 8, 31], 3: [31, 2, 4, 2, 1, 17, 14], 4: [2, 6, 10, 18, 31, 2, 2], 5: [31, 16, 30, 1, 1, 17, 14],
  6: [6, 8, 16, 30, 17, 17, 14], 7: [31, 1, 2, 4, 8, 8, 8], 8: [14, 17, 17, 14, 17, 17, 14], 9: [14, 17, 17, 15, 1, 2, 12],
  '.': [0, 0, 0, 0, 0, 12, 12], '-': [0, 0, 0, 31, 0, 0, 0], '/': [1, 1, 2, 4, 8, 16, 16], ' ': [0, 0, 0, 0, 0, 0, 0], '#': [10, 31, 10, 10, 31, 10, 0],
};

/** Stencil text atlas: lines of text, white glyphs with alpha. Worn: random pixel dropout. */
export function stencilTexture(T, lines, seed = 7, w = 256, h = 128) {
  const key = 'st:' + lines.join('|') + ':' + seed + ':' + w + 'x' + h;
  const cache = texCacheFor(T);
  if (cache.has(key)) return cache.get(key);
  const rng = mulberry32(seed);
  const grid = new Uint8Array(w * h);
  const lh = Math.floor(h / lines.length);
  lines.forEach((line, li) => {
    const scale = Math.max(1, Math.min(Math.floor((w - 8) / (line.length * 6)), Math.floor((lh - 4) / 8)));
    const tw = line.length * 6 * scale - scale;
    const ox = Math.floor((w - tw) / 2), oy = li * lh + Math.floor((lh - 7 * scale) / 2);
    for (let ci = 0; ci < line.length; ci++) {
      const gph = FONT[line[ci]] || FONT[' '];
      for (let r = 0; r < 7; r++) for (let c = 0; c < 5; c++) {
        if (!((gph[r] >> (4 - c)) & 1)) continue;
        if (r === 3 && (line[ci] === 'O' || line[ci] === '0' || line[ci] === 'D')) continue; // stencil bridges
        for (let yy = 0; yy < scale; yy++) for (let xx = 0; xx < scale; xx++) {
          const px = ox + (ci * 6 + c) * scale + xx, py = oy + r * scale + yy;
          if (px >= 0 && px < w && py >= 0 && py < h) grid[py * w + px] = 1;
        }
      }
    }
  });
  const t = makeTex(T, w, h, (u, v, x, y) => {
    const on = grid[(h - 1 - y) * w + x];
    const worn = rng() < 0.12 || (Math.sin(x * 0.21 + seed) * Math.sin(y * 0.17) > 0.82);
    return [255, 255, 255, on && !worn ? 255 : 0];
  });
  cache.set(key, t);
  return t;
}

function texCacheFor(T) { let c = texCache.get(T); if (!c) { c = new Map(); texCache.set(T, c); } return c; }

/** Named procedural alpha/colour textures used by custom materials. */
export function alphaTexture(T, name) {
  const cache = texCacheFor(T);
  if (cache.has(name)) return cache.get(name);
  let t;
  if (name === 'chainlink') {
    t = makeTex(T, 64, 64, (u, v) => {
      // diamond wire: two families of diagonal lines, slightly wavy (woven)
      const a = Math.abs(((u + v) * 4) % 1 - 0.5), b = Math.abs(((u - v + 1) * 4) % 1 - 0.5);
      const on = a > 0.43 || b > 0.43;
      return [200, 205, 208, on ? 255 : 0];
    }, { repeat: true });
  } else if (name === 'palm') {
    // frond: central rachis + many leaflets angled outwards
    t = makeTex(T, 128, 256, (u, v) => {
      const x = (u - 0.5) * 2, along = v; // v along frond
      const width = Math.sin(Math.min(1, along * 1.15) * Math.PI) * 0.95;
      if (Math.abs(x) < 0.035) return [92, 84, 52, 255];
      const leaf = (Math.abs(x) * 0.55 + along * 9) % 1;
      const on = Math.abs(x) < width && leaf < 0.62 && leaf > 0.08;
      const shade = 0.75 + 0.25 * (1 - Math.abs(x));
      return [Math.round(110 * shade), Math.round(128 * shade), Math.round(64 * shade), on ? 255 : 0];
    });
  } else if (name === 'pine') {
    t = makeTex(T, 128, 128, (u, v, x, y) => {
      const n = Math.sin(x * 1.7) * Math.sin(y * 2.3) + Math.sin(x * 0.53 + y * 0.91) * 0.8;
      const edge = 1 - v; // denser near top of card
      const on = n + edge * 1.4 > 0.2 && (u > 0.04 && u < 0.96);
      const s = 0.7 + 0.3 * Math.sin(x * 0.9 + y * 0.4);
      return [Math.round(70 * s), Math.round(98 * s), Math.round(60 * s), on ? 255 : 0];
    });
  } else if (name === 'shatter') {
    t = makeTex(T, 64, 64, (u, v) => {
      const cx = u - 0.35, cy = v - 0.6, r = Math.hypot(cx, cy), a = Math.atan2(cy, cx);
      const crack = Math.abs(Math.sin(a * 7 + r * 3)) < 0.06 || Math.abs(Math.sin(r * 40)) < 0.08 && r < 0.3;
      const hole = r < 0.18 + 0.08 * Math.sin(a * 5);
      const keep = !hole && (u < 0.1 || v < 0.15 || r > 0.55 || !crack);
      return [190, 205, 210, keep && (u > 0.02 && v > 0.02) ? 255 : 0];
    });
  } else if (name === 'screen') {
    t = makeTex(T, 128, 80, (u, v, x, y) => {
      const yy = 79 - y; let c = [10, 22, 18];
      if (yy < 8) c = [30, 70, 60];
      else if (x > 70 && x < 122 && yy > 14 && yy < 70) { // map panel
        const g = (Math.sin(x * 0.35) + Math.sin(yy * 0.31 + x * 0.1)) > 0.6; c = g ? [60, 120, 90] : [20, 48, 40];
        if (Math.abs(x - 96) < 2 && Math.abs(yy - 40) < 2) c = [220, 120, 60];
      } else if (x > 6 && x < 64 && yy > 14 && (yy % 7) < 3 && x < 20 + ((yy * 37) % 44)) c = [120, 200, 170];
      return [c[0], c[1], c[2], 255];
    });
  } else if (name === 'hazard') {
    // flammable diamond: red field, white border, flame glyph, class number
    t = makeTex(T, 128, 128, (u, v) => {
      const d = Math.abs(u - 0.5) + Math.abs(v - 0.5);
      if (d > 0.5) return [0, 0, 0, 0];
      if (d > 0.47) return [200, 30, 25, 255];
      if (d > 0.43) return [235, 230, 220, 255];
      const fx = (u - 0.5) * 2.4, fy = (v - 0.62) * 2.4;
      const flame = fy > -0.45 && fy < 0.55 && Math.abs(fx) < (0.38 - fy * 0.35) * (0.75 + 0.25 * Math.cos(fy * 9 + fx * 4)) && !(fy > -0.1 && Math.abs(fx) < 0.08 + fy * 0.1);
      const base = fy < -0.45 && fy > -0.53 && Math.abs(fx) < 0.42;
      if (flame || base) return [20, 18, 16, 255];
      if (v < 0.24 && v > 0.13 && Math.abs(u - 0.5) < 0.03 + (v - 0.13) * 0.2 && !(v > 0.17 && v < 0.2 && u > 0.5)) return [20, 18, 16, 255]; // "3"-ish mark
      return [205, 32, 24, 255];
    });
  } else if (name === 'stripes') {
    t = makeTex(T, 64, 64, (u, v) => ((u + v) * 4) % 1 < 0.5 ? [210, 160, 30, 255] : [25, 24, 22, 255], { repeat: true });
  } else {
    t = makeTex(T, 4, 4, () => [255, 255, 255, 255]);
  }
  cache.set(name, t);
  return t;
}

/** Decal material with a specific stencil texture (cached per text). */
export function stencilMaterial(T, lib, recipeName, lines, seed) {
  const key = lib || T;
  let m = matCache.get(key); if (!m) { m = new Map(); matCache.set(key, m); }
  const id = `${recipeName}#${lines.join('|')}#${seed}`;
  if (m.has(id)) return m.get(id);
  const r = CUSTOM_MATS[recipeName];
  const mat = new T.MeshStandardMaterial({ color: r.color, roughness: r.rough, metalness: r.metal, map: stencilTexture(T, lines, seed), alphaTest: 0.5, vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  mat.name = 'prop_stencil';
  m.set(id, mat);
  return mat;
}
