// Enemy soldier models + view system (M2).
// A rigid-part articulated rig (no skinning): every bone owns ONE merged mesh of all the
// gear that rides on it, textured through a small shared atlas (camo / nylon / smooth /
// ghillie strips) and tinted per vertex, so a fully kitted soldier is ~17 body draw calls
// plus the world gun. Appearance is seeded per enemy id (uniform tone, kit colour, helmet,
// balaclava, backpack, rolled sleeves, radio, knee pads ...) and varies by enemy type and
// by mission biome. Animation lives in rigAnim.js.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import * as Guns from '../objects/gunModels.js';
import { createAnimState, animateRig, trackMotion } from './rigAnim.js';

// ------------------------------------------------------------------ small seeded RNG
function rng(seed) {
  let a = (seed >>> 0) || 1;
  const next = () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, range: (lo, hi) => lo + (hi - lo) * next(), pick: (arr) => arr[Math.floor(next() * arr.length) % arr.length], chance: (p) => next() < p };
}
export function hashSeed(str) {
  let h = 2166136261;
  for (const c of String(str)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

// ------------------------------------------------------------------ atlas textures
// 256x256, four horizontal strips (each seamless horizontally; RepeatWrapping on U):
// v 0-.25 camo, .25-.5 nylon kit, .5-.75 smooth (skin/paint/rubber), .75-1 ghillie/burlap.
const REGION = { camo: 0, kit: 1, smooth: 2, ghillie: 3 };
const PALETTES = {
  urban: { camo: [0x4b4f4a, 0x33362f, 0x60645a, 0x3e423b], kit: [0x2d302b, 0x3b3e33, 0x232427, 0x45473c], boots: [0x23201c, 0x1b1b1c, 0x352d24], gloves: [0x242528, 0x34362f, 0x3f3a30], helmet: [0x3a3d36, 0x2b2d2a, 0x4a4b42], bala: [0x1d1e20, 0x2f312d, 0x3a3833] },
  arid: { camo: [0x9a8a6a, 0x76674d, 0xb3a37f, 0x5f5442], kit: [0x7d6c50, 0x8d7c5c, 0x4c4b3a, 0x6a5c46], boots: [0x6b5a44, 0x5a4a38, 0x3a3128], gloves: [0x6e5e48, 0x4a4136, 0x2c2a26], helmet: [0x8b7a5a, 0x6e6448, 0x4f4d3c], bala: [0x7a6b52, 0x3f3a31, 0x2a2826] },
  alpine: { camo: [0xb8bcbc, 0x8a8f90, 0xd6d8d5, 0x6b7071], kit: [0xc9cac5, 0x5d6260, 0x3d403b, 0x8a8d88], boots: [0x2a2826, 0x3a3631, 0x1d1d1e], gloves: [0x3a3c3b, 0xbfc0bb, 0x2a2b2c], helmet: [0xcfd0cb, 0x9a9e9c, 0x4a4e4b], bala: [0xd0d1cc, 0x2c2e2f, 0x6a6e6c] },
};
const SKIN = [0xc99d7e, 0xa97a5c, 0x8a5b40, 0x6a4431, 0xdcb393, 0xb98b69, 0x7d5039];
const GHILLIE = [0x4f5233, 0x5f5a3a, 0x6b6243, 0x3f4429, 0x7a6c48, 0x55583a];
const LEVEL_BIOME = { harbor: 'urban', city: 'urban', facility: 'urban', town: 'arid', refinery: 'arid', mountain: 'alpine' };

const _matCache = new Map(); // biome -> { kit, gloss }
let _dataTex = null;
function noise2(seed) {
  const r = rng(seed);
  const g = []; for (let i = 0; i < 64 * 64; i++) g.push(r.next());
  return (x, y, cells) => { // periodic in x over `cells` cells
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
    const at = (i, j) => g[(((j % 64) + 64) % 64) * 64 + (((i % cells) + cells) % cells)];
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const a = at(xi, yi) + (at(xi + 1, yi) - at(xi, yi)) * sx;
    const b = at(xi, yi + 1) + (at(xi + 1, yi + 1) - at(xi, yi + 1)) * sx;
    return a + (b - a) * sy;
  };
}
function fbm(n, x, y, cells, oct = 3) { let s = 0, a = 0.5, f = 1; for (let o = 0; o < oct; o++) { s += a * n(x * f, y * f, cells * f); a *= 0.5; f *= 2; } return s / 0.875; }

function makeAtlas(biome) {
  const W = 256, H = 256, data = new Uint8Array(W * H * 4);
  const n1 = noise2(11), n2 = noise2(23), n3 = noise2(37);
  const pal = PALETTES[biome].camo.map((h) => new THREE.Color(h));
  const put = (i, r, g, b) => { data[i] = clamp255(r); data[i + 1] = clamp255(g); data[i + 2] = clamp255(b); data[i + 3] = 255; };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, strip = y >> 6, ly = y & 63;
    if (strip === 0) { // camo: layered blobs (sRGB)
      const u = (x / W) * 6, v = (ly / 64) * 1.6;
      const a = fbm(n1, u, v, 6), b = fbm(n2, u * 1.4 + 3, v * 1.4, 8), c = fbm(n3, u * 2.2, v * 2.2 + 5, 13);
      let col = pal[0];
      if (a > 0.56) col = pal[1];
      if (b > 0.6) col = pal[2];
      if (c > 0.64) col = pal[3];
      const w = 0.93 + 0.07 * n3(x * 0.5, ly * 0.5, 128) + ((x + ly) % 2 ? 0.015 : -0.015);
      put(i, col.r * 255 * w, col.g * 255 * w, col.b * 255 * w);
    } else if (strip === 1) { // nylon: weave + wear
      const weave = ((x >> 1) + (ly >> 1)) % 2 ? 0.03 : -0.03;
      const v = 222 * (0.92 + 0.08 * fbm(n2, x / 16, ly / 16, 16) + weave);
      put(i, v, v, v);
    } else if (strip === 2) { // smooth: subtle mottling
      const v = 238 * (0.95 + 0.05 * fbm(n1, x / 24, ly / 24, 10.6667));
      put(i, v, v, v);
    } else { // burlap/ghillie strands
      const s = fbm(n3, x / 3, ly / 18, 85.333, 2);
      const v = 255 * (0.6 + 0.5 * s);
      put(i, v, v * 0.97, v * 0.9);
    }
  }
  const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  setupTex(tex);
  return tex;
}
function makeDataTex() { // R = height (bump), G = roughness
  const W = 256, H = 256, data = new Uint8Array(W * H * 4);
  const n = noise2(71);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, strip = y >> 6, ly = y & 63;
    let h = 128, r = 220;
    if (strip === 0) { h = 128 + 40 * (((x + ly) % 2) ? 1 : -1) * 0.5 + 30 * (fbm(n, x / 8, ly / 8, 32) - 0.5); r = 228 + 18 * (fbm(n, x / 20, ly / 20, 12.8) - 0.5); }
    else if (strip === 1) { h = 128 + 60 * ((((x >> 1) + (ly >> 1)) % 2) ? 0.5 : -0.5); r = 200 + 30 * (fbm(n, x / 14, ly / 14, 18.2857) - 0.5); }
    else if (strip === 2) { h = 128 + 20 * (fbm(n, x / 6, ly / 6, 42.6667) - 0.5); r = 140 + 40 * (fbm(n, x / 18, ly / 18, 14.2222) - 0.5); }
    else { h = 128 + 110 * (fbm(n, x / 2, ly / 14, 128, 2) - 0.5); r = 248; }
    data[i] = clamp255(h); data[i + 1] = clamp255(r); data[i + 2] = 0; data[i + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  setupTex(tex);
  return tex;
}
function setupTex(tex) {
  tex.wrapS = THREE.RepeatWrapping; tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true; tex.anisotropy = 4; tex.needsUpdate = true;
}
const clamp255 = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);

function soldierMaterials(biome) {
  if (_matCache.has(biome)) return _matCache.get(biome);
  if (!_dataTex) _dataTex = makeDataTex();
  const kit = new THREE.MeshStandardMaterial({ name: `soldier_kit_${biome}`, vertexColors: true, map: makeAtlas(biome), roughnessMap: _dataTex, bumpMap: _dataTex, bumpScale: 0.6, roughness: 1, metalness: 0 });
  const gloss = new THREE.MeshStandardMaterial({ name: 'soldier_visor', color: 0x0d0f11, roughness: 0.12, metalness: 0.7 });
  const out = { kit, gloss };
  _matCache.set(biome, out);
  return out;
}

// ------------------------------------------------------------------ geometry builder
const _mat4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _eul = new THREE.Euler(), _pos = new THREE.Vector3(), _scl = new THREE.Vector3();
const _col = new THREE.Color();
function M(px = 0, py = 0, pz = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  _eul.set(rx, ry, rz, 'XYZ'); _q.setFromEuler(_eul); _pos.set(px, py, pz); _scl.set(sx, sy, sz);
  return _mat4.clone().compose(_pos, _q, _scl);
}
class PartBuilder {
  constructor() { this.parts = []; }
  /** @param region 'camo'|'kit'|'smooth'|'ghillie'  @param uRep horizontal texture repeats */
  add(geo, color, region, matrix, uRep = 1) {
    let g = geo.index ? geo.toNonIndexed() : geo;
    if (g !== geo) geo.dispose();
    if (matrix) g.applyMatrix4(matrix);
    const n = g.attributes.position.count;
    // keep a uniform attribute set
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
    if (!g.attributes.normal) g.computeVertexNormals();
    const uv = g.attributes.uv ? g.attributes.uv.array : new Float32Array(n * 2);
    const r = REGION[region] ?? 1, v0 = r * 0.25 + 0.012, span = 0.25 - 0.024;
    const out = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const u = uv[i * 2], v = uv[i * 2 + 1];
      out[i * 2] = u * uRep;
      out[i * 2 + 1] = v0 + (v >= 0 && v <= 1 ? v : v - Math.floor(v)) * span;
    }
    g.setAttribute('uv', new THREE.BufferAttribute(out, 2));
    _col.set(color);
    const c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { c[i * 3] = _col.r; c[i * 3 + 1] = _col.g; c[i * 3 + 2] = _col.b; }
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    this.parts.push(g);
    return this;
  }
  build() {
    if (!this.parts.length) return null;
    const merged = mergeGeometries(this.parts, false);
    for (const p of this.parts) p.dispose();
    this.parts = [];
    merged.computeBoundingSphere();
    return merged;
  }
}
const rbox = (w, h, d, r = 0.01, seg = r >= 0.03 ? 2 : 1) => new RoundedBoxGeometry(w, h, d, seg, Math.min(r, w / 2 - 1e-4, h / 2 - 1e-4, d / 2 - 1e-4));
const caps = (r, len, cap = 4, rad = 10) => new THREE.CapsuleGeometry(r, len, cap, rad);
const sph = (r, ws = 14, hs = 10, ts = 0, tl = Math.PI) => new THREE.SphereGeometry(r, ws, hs, 0, Math.PI * 2, ts, tl);
const cyl = (rt, rb, h, seg = 10, open = false) => new THREE.CylinderGeometry(rt, rb, h, seg, 1, open);
function plate(w, h, depth, bevel = 0.012) {
  const s = new THREE.Shape(), r = 0.035, x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - 0.07); s.lineTo(x + w - 0.06, y + h); // shooter's cut at the top corners
  s.lineTo(x + 0.06, y + h); s.lineTo(x, y + h - 0.07);
  s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
  const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 4 });
  g.translate(0, 0, -depth / 2);
  return g;
}

// ------------------------------------------------------------------ dimensions
export const SOLDIER_DIMS = {
  hipY: 0.95, ankleY: 0.09, thigh: 0.43, shin: 0.41, upperArm: 0.285, forearm: 0.255, hand: 0.1,
  hipJoint: 0.095, hipJointY: -0.045, spineY: 0.09, chestY: 0.2, neckY: 0.3, headY: 0.075,
  shoulderX: 0.185, shoulderY: 0.245,
};

// ------------------------------------------------------------------ appearance
function rollLook(type, seed, biome) {
  const r = rng(seed);
  const P = PALETTES[biome] || PALETTES.urban;
  const tone = r.range(0.86, 1.1);
  const warm = r.range(-0.05, 0.05);
  const camoTint = new THREE.Color(tone + warm, tone, tone - warm);
  const L = {
    type, camoTint, pantsTint: camoTint.clone().multiplyScalar(r.range(0.9, 1.05)),
    kit: r.pick(P.kit), kit2: r.pick(P.kit), boots: r.pick(P.boots), gloves: r.pick(P.gloves), helmet: r.pick(P.helmet),
    bala: r.pick(P.bala), skin: r.pick(SKIN), coverCamo: r.chance(0.6),
    helmetOn: true, balaclava: r.chance(0.5), nvg: r.chance(0.45), goggles: r.chance(0.25), headset: r.chance(0.6),
    backpack: r.chance(0.3), radio: r.chance(0.55), kneePads: r.chance(0.65), glovesOn: r.chance(0.85), rolled: r.chance(0.22),
    holster: r.chance(0.3), dumpPouch: r.chance(0.5), pouches: 3, plates: true, beard: r.chance(0.3),
    cap: null, ghillie: false, visor: false, pauldrons: false, shells: false, bulk: 1, slim: 1, height: r.range(0.97, 1.04),
    r,
  };
  if (type === 'heavy') Object.assign(L, { visor: true, pauldrons: true, bulk: 1.16, balaclava: true, nvg: false, goggles: false, kneePads: true, glovesOn: true, backpack: r.chance(0.5), rolled: false, pouches: 4, height: r.range(1.01, 1.05) });
  if (type === 'smg') Object.assign(L, { plates: false, pouches: 2, backpack: false, slim: 0.92, helmetOn: r.chance(0.45), cap: r.chance(0.5) ? 'ballcap' : null, nvg: false });
  if (type === 'shotgunner') Object.assign(L, { shells: true, pouches: 2 });
  if (type === 'sniper') Object.assign(L, { ghillie: true, helmetOn: false, cap: 'boonie', plates: false, pouches: 2, backpack: true, nvg: false, goggles: false, kneePads: false, balaclava: r.chance(0.3), rolled: false });
  if (type === 'officer') Object.assign(L, { helmetOn: false, cap: r.chance(0.5) ? 'beret' : 'peaked', balaclava: false, plates: false, pouches: 0, backpack: false, radio: true, nvg: false, goggles: false, kneePads: false, glovesOn: r.chance(0.4), holster: true, rolled: false, officer: true });
  if (!L.helmetOn) { L.nvg = false; L.goggles = false; }
  return L;
}

// ------------------------------------------------------------------ body part builders
function buildHips(b, L, D) {
  const w = L.bulk * L.slim;
  b.add(rbox(0.33 * w, 0.21, 0.21 * L.bulk, 0.07), L.pantsTint, 'camo', M(0, -0.03, 0), 2);
  b.add(rbox(0.355 * w, 0.055, 0.235 * L.bulk, 0.02), L.officer ? 0x2a2420 : L.kit2, 'kit', M(0, 0.06, 0));
  b.add(rbox(0.055, 0.04, 0.012, 0.005), 0x2a2a2a, 'smooth', M(0, 0.06, -0.12 * L.bulk));
  if (!L.officer) {
    b.add(rbox(0.09, 0.09, 0.05, 0.015), L.kit, 'kit', M(-0.1, 0.0, 0.12 * L.bulk, 0.1)); // IFAK
    if (L.dumpPouch) b.add(rbox(0.1, 0.13, 0.06, 0.03), L.kit2, 'kit', M(0.12, -0.02, 0.1 * L.bulk, 0.15, 0.4));
    b.add(rbox(0.06, 0.08, 0.05, 0.012), L.kit, 'kit', M(-0.175 * w, 0.02, -0.02)); // side pouch
  }
  if (L.type === 'heavy') b.add(rbox(0.2, 0.18, 0.045, 0.03), L.kit, 'kit', M(0, -0.1, -0.12, 0.12)); // groin protector
  if (L.ghillie) for (let i = 0; i < 14; i++) strand(b, L, (L.r.next() - 0.5) * 0.3, 0.02, 0.11 + L.r.next() * 0.02, 0.18 + L.r.next() * 0.12, 0.25);
}

function buildSpine(b, L, D) {
  const w = L.bulk * L.slim;
  b.add(rbox(0.31 * w, 0.24, 0.2 * L.bulk, 0.08), L.camoTint, 'camo', M(0, 0.1, 0.005), 2);
  if (L.plates) b.add(rbox(0.36 * w, 0.13, 0.27 * L.bulk, 0.04), L.kit, 'kit', M(0, 0.14, 0.003), 2); // cummerbund
  else if (!L.officer) b.add(rbox(0.33 * w, 0.06, 0.24 * L.bulk, 0.025), L.kit, 'kit', M(0, 0.17, 0));
  if (L.officer) { // jacket front placket + buttons
    b.add(rbox(0.02, 0.24, 0.01, 0.004), L.camoTint.clone().multiplyScalar(0.8), 'camo', M(0, 0.11, -0.104));
  }
}

function buildChest(b, L, D, gloss) {
  const w = L.bulk * L.slim, bk = L.bulk;
  b.add(rbox(0.37 * w, 0.31, 0.22 * bk, 0.08), L.camoTint, 'camo', M(0, 0.15, 0.005), 2);
  for (const s of [-1, 1]) b.add(sph(0.072 * bk, 12, 8), L.camoTint, 'camo', M(s * (D.shoulderX - 0.005), D.shoulderY - 0.005, 0.01, 0, 0, 0, 1.05, 0.9, 1.05)); // deltoids
  b.add(cyl(0.066, 0.075, 0.05, 12), L.camoTint, 'camo', M(0, 0.3, 0.008)); // collar
  if (L.plates) {
    const t = L.type === 'heavy' ? 0.05 : 0.035;
    b.add(plate(0.29 * w, 0.29, t), L.kit, 'kit', M(0, 0.15, -0.128 * bk), 1);
    b.add(plate(0.29 * w, 0.3, t), L.kit, 'kit', M(0, 0.15, 0.13 * bk), 1);
    for (const s of [-1, 1]) b.add(rbox(0.065, 0.03, 0.27 * bk, 0.012), L.kit, 'kit', M(s * 0.115, 0.312, 0.0)); // shoulder straps
    if (L.type === 'heavy') b.add(rbox(0.2, 0.07, 0.17, 0.03), L.kit, 'kit', M(0, 0.33, -0.03, 0.15)); // throat protector
    // magazine pouches with mags proud of the flaps
    const n = L.pouches, pw = 0.072;
    for (let i = 0; i < n; i++) {
      const x = (i - (n - 1) / 2) * (pw + 0.006);
      b.add(rbox(pw, 0.11, 0.048, 0.012), L.kit2, 'kit', M(x, 0.075, -0.168 * bk));
      b.add(rbox(pw - 0.012, 0.035, 0.028, 0.006), 0x1d1e1f, 'smooth', M(x, 0.14, -0.166 * bk));
      b.add(rbox(pw + 0.004, 0.012, 0.052, 0.004), L.kit2, 'kit', M(x, 0.125, -0.168 * bk));
    }
    b.add(rbox(0.17, 0.07, 0.03, 0.012), L.kit, 'kit', M(0, 0.205, -0.165 * bk)); // admin pouch
    if (L.r.chance(0.5)) b.add(rbox(0.06, 0.04, 0.006, 0.003), 0x5a5a55, 'kit', M(0.04, 0.215, -0.182 * bk)); // name tape
  } else if (!L.officer) {
    // light chest rig
    b.add(rbox(0.3 * w, 0.14, 0.06, 0.025), L.kit, 'kit', M(0, 0.06, -0.118), 1);
    for (let i = 0; i < Math.max(2, L.pouches); i++) {
      const x = (i - 0.5) * 0.08;
      b.add(rbox(0.07, 0.1, 0.045, 0.012), L.kit2, 'kit', M(x, 0.07, -0.16));
      b.add(rbox(0.058, 0.03, 0.026, 0.006), 0x1d1e1f, 'smooth', M(x, 0.13, -0.158));
    }
    for (const s of [-1, 1]) b.add(rbox(0.04, 0.02, 0.24, 0.008), L.kit, 'kit', M(s * 0.1, 0.31, 0, 0, s * 0.15)); // H-harness
  } else {
    // officer: open jacket collar, epaulettes, ribbon bar
    for (const s of [-1, 1]) {
      b.add(rbox(0.09, 0.02, 0.1, 0.008), L.camoTint, 'camo', M(s * 0.12, 0.3, -0.03, 0.4, 0, s * -0.25));
      b.add(rbox(0.05, 0.012, 0.1, 0.005), L.kit, 'kit', M(s * 0.14, 0.302, 0.01, 0, 0, s * -0.1));
    }
    b.add(rbox(0.05, 0.015, 0.008, 0.003), 0x7a3030, 'smooth', M(-0.08, 0.22, -0.115));
    b.add(rbox(0.012, 0.012, 0.006, 0.003), 0xb59a55, 'smooth', M(0.07, 0.2, -0.114));
  }
  if (L.shells) for (let row = 0; row < 2; row++) for (let i = 0; i < 6; i++) b.add(cyl(0.009, 0.009, 0.05, 6), 0x8a2a22, 'smooth', M(-0.11 + i * 0.022 + (row ? 0.01 : 0), 0.23 - row * 0.05, -0.17 * bk, 0, 0, 0));
  if (L.radio) {
    b.add(rbox(0.06, 0.15, 0.045, 0.012), 0x2a2b2a, 'smooth', M(-0.12 * w, 0.17, 0.165 * bk, 0, 0.2));
    b.add(rbox(0.07, 0.12, 0.055, 0.012), L.kit2, 'kit', M(-0.12 * w, 0.13, 0.163 * bk, 0, 0.2));
    b.add(cyl(0.0035, 0.005, 0.38, 5), 0x161616, 'smooth', M(-0.13 * w, 0.43, 0.2 * bk, -0.22, 0, 0.12));
    b.add(cyl(0.006, 0.006, 0.03, 6), 0x161616, 'smooth', M(-0.122 * w, 0.255, 0.18 * bk));
  }
  if (L.backpack) {
    b.add(rbox(0.29, 0.36, 0.15, 0.05), L.kit2, 'kit', M(0, 0.14, 0.24 * bk), 1);
    b.add(rbox(0.27, 0.08, 0.16, 0.035), L.kit, 'kit', M(0, 0.33, 0.235 * bk, -0.1));
    for (const s of [-1, 1]) b.add(rbox(0.06, 0.2, 0.05, 0.015), L.kit, 'kit', M(s * 0.165, 0.1, 0.24 * bk));
    b.add(cyl(0.05, 0.05, 0.27, 10), 0x2d302b, 'kit', M(0, 0.0, 0.27 * bk, 0, 0, Math.PI / 2)); // bedroll
  }
  if (L.pauldrons) for (const s of [-1, 1]) b.add(rbox(0.07, 0.06, 0.14, 0.025), L.kit, 'kit', M(s * 0.17, 0.29, 0, 0, 0, s * -0.5));
  if (L.ghillie) { // drape over shoulders and back
    for (let i = 0; i < 46; i++) {
      const a = L.r.range(-1.25, 1.25), rr = 0.19;
      const x = Math.sin(a) * rr, z = Math.cos(a) * rr * 0.8 + 0.02;
      strand(b, L, x, L.r.range(0.22, 0.33), z, L.r.range(0.16, 0.32), 0.35);
    }
    b.add(rbox(0.36, 0.12, 0.25, 0.05), GHILLIE[1], 'ghillie', M(0, 0.28, 0.03), 2);
  }
}

function strand(b, L, x, y, z, len, spread) {
  const col = new THREE.Color(L.r.pick(GHILLIE)).multiplyScalar(L.r.range(0.8, 1.15));
  const g = new THREE.ConeGeometry(L.r.range(0.012, 0.022), len, 4, 1);
  g.translate(0, -len / 2, 0);
  b.add(g, col, 'ghillie', M(x, y, z, L.r.range(-spread, spread) + (z > 0 ? 0.2 : -0.1), L.r.range(0, 3), L.r.range(-spread, spread)));
}

function buildNeck(b, L) {
  const c = L.balaclava ? L.bala : L.skin;
  b.add(cyl(0.05, 0.058, 0.11, 10), c, L.balaclava ? 'kit' : 'smooth', M(0, 0.045, 0.005));
}

function buildHead(b, L, D, gloss) {
  const hc = new THREE.Vector3(0, 0.09, -0.004); // head centre
  const faceRegion = L.balaclava ? 'kit' : 'smooth';
  const faceCol = L.balaclava ? L.bala : L.skin;
  b.add(sph(1, 16, 12), faceCol, faceRegion, M(hc.x, hc.y, hc.z, 0, 0, 0, 0.086, 0.11, 0.1));
  b.add(sph(1, 12, 8), faceCol, faceRegion, M(0, 0.036, -0.045, 0, 0, 0, 0.062, 0.045, 0.06)); // jaw
  b.add(rbox(0.024, 0.042, 0.03, 0.01), faceCol, faceRegion, M(0, 0.083, -0.098, -0.25)); // nose
  b.add(rbox(0.088, 0.018, 0.025, 0.008), faceCol, faceRegion, M(0, 0.112, -0.088)); // brow
  for (const s of [-1, 1]) b.add(sph(1, 8, 6), faceCol, faceRegion, M(s * 0.085, 0.088, 0.008, 0, 0, 0, 0.014, 0.028, 0.02)); // ears
  if (L.balaclava) {
    b.add(rbox(0.092, 0.03, 0.02, 0.009), L.skin, 'smooth', M(0, 0.099, -0.089)); // eye slot
    for (const s of [-1, 1]) b.add(sph(0.0095, 8, 6), 0x15110f, 'smooth', M(s * 0.026, 0.099, -0.098));
  } else {
    for (const s of [-1, 1]) b.add(sph(0.011, 8, 6), 0x1a1411, 'smooth', M(s * 0.028, 0.098, -0.091, 0, 0, 0, 1, 0.75, 0.6));
    b.add(rbox(0.032, 0.008, 0.01, 0.003), new THREE.Color(L.skin).multiplyScalar(0.7), 'smooth', M(0, 0.05, -0.098)); // mouth
    if (L.beard) b.add(sph(1, 12, 8, Math.PI * 0.35, Math.PI * 0.65), new THREE.Color(L.skin).multiplyScalar(0.45), 'smooth', M(0, 0.046, -0.044, 0, 0, 0, 0.066, 0.05, 0.064));
    if (!L.helmetOn && L.cap !== 'boonie') b.add(sph(1, 14, 8, 0, Math.PI * 0.5), 0x1e1915, 'smooth', M(hc.x, hc.y + 0.004, hc.z + 0.004, 0, 0, 0, 0.09, 0.112, 0.104)); // hair
  }
  if (L.helmetOn) {
    const hr = L.type === 'heavy' ? 0.138 : 0.128;
    const hy = 0.112;
    const shellCol = L.coverCamo ? L.camoTint : L.helmet;
    b.add(sph(hr, 20, 10, 0, Math.PI * 0.5), shellCol, L.coverCamo ? 'camo' : 'smooth', M(0, hy, 0.004, -0.08, 0, 0, 1, 0.96, 1.1));
    b.add(new THREE.TorusGeometry(hr, 0.007, 5, 24), L.helmet, 'kit', M(0, hy, 0.004, Math.PI / 2 - 0.08, 0, 0, 1, 1.1, 1));
    for (const s of [-1, 1]) b.add(rbox(0.014, 0.028, 0.11, 0.005), 0x1f2021, 'smooth', M(s * (hr - 0.004), hy + 0.03, 0.005, 0, 0, s * 0.2)); // rails
    b.add(rbox(0.06, 0.04, 0.05, 0.012), L.kit2, 'kit', M(0, hy + 0.06, hr + 0.008, -0.6)); // counterweight
    b.add(rbox(0.04, 0.012, 0.006, 0.003), 0x3a3b38, 'kit', M(0, hy + 0.12, 0.045, -0.3)); // velcro
    if (L.headset) for (const s of [-1, 1]) b.add(cyl(0.036, 0.036, 0.03, 12), 0x1b1c1d, 'smooth', M(s * 0.096, 0.086, 0.004, 0, 0, Math.PI / 2));
    if (L.type === 'heavy') for (const s of [-1, 1]) b.add(rbox(0.03, 0.08, 0.1, 0.012), L.helmet, 'smooth', M(s * 0.12, 0.07, 0.01));
    if (L.nvg || L.visor) b.add(rbox(0.05, 0.035, 0.02, 0.008), 0x1a1b1c, 'smooth', M(0, hy + 0.06, -hr - 0.0, -0.45)); // shroud
    if (L.nvg) {
      b.add(rbox(0.03, 0.05, 0.03, 0.008), 0x202122, 'smooth', M(0, hy + 0.085, -hr - 0.025, -0.9));
      for (const s of [-1, 1]) b.add(cyl(0.016, 0.018, 0.075, 10), 0x1b1c1d, 'smooth', M(s * 0.022, hy + 0.115, -hr - 0.03, -1.15));
    }
    if (L.goggles) {
      b.add(new THREE.TorusGeometry(hr + 0.004, 0.012, 4, 24, Math.PI * 1.1), 0x2a2a2a, 'kit', M(0, hy + 0.03, 0.004, Math.PI / 2, 0, 0, 1, 1.1, 1));
      b.add(rbox(0.13, 0.042, 0.035, 0.015), 0x2b2c2a, 'smooth', M(0, hy + 0.045, -hr + 0.012, 0.25));
    }
    for (const s of [-1, 1]) b.add(cyl(0.004, 0.004, 0.12, 4), 0x1a1a1a, 'kit', M(s * 0.07, 0.05, -0.03, 0.4, 0, s * 0.35)); // chin strap
  } else if (L.cap === 'beret') {
    b.add(sph(0.11, 16, 8), L.r.pick([0x2a1b1e, 0x1d2420, 0x232323]), 'kit', M(0.012, 0.172, 0.004, 0, 0, -0.22, 1.02, 0.34, 1.02));
    b.add(new THREE.TorusGeometry(0.092, 0.008, 5, 22), 0x151515, 'smooth', M(0, 0.155, 0.002, Math.PI / 2 - 0.08, 0, -0.05, 1, 1.1, 1));
    b.add(rbox(0.018, 0.022, 0.006, 0.004), 0xb59a55, 'smooth', M(-0.045, 0.17, -0.093, -0.1, 0.4));
  } else if (L.cap === 'peaked') {
    b.add(cyl(0.104, 0.094, 0.07, 18), L.camoTint, 'camo', M(0, 0.185, 0.002, -0.06));
    b.add(cyl(0.1, 0.1, 0.012, 18), L.camoTint, 'camo', M(0, 0.222, 0.006, -0.06));
    b.add(rbox(0.13, 0.008, 0.07, 0.004), 0x161616, 'smooth', M(0, 0.158, -0.1, 0.3));
    b.add(rbox(0.02, 0.022, 0.006, 0.004), 0xb59a55, 'smooth', M(0, 0.195, -0.102, -0.06));
  } else if (L.cap === 'ballcap') {
    b.add(sph(0.1, 16, 8, 0, Math.PI * 0.5), L.kit, 'kit', M(0, 0.13, 0.004, 0, 0, 0, 1, 0.85, 1.07));
    b.add(rbox(0.12, 0.008, 0.08, 0.004), L.kit, 'kit', M(0, 0.135, -0.118, 0.12));
    if (L.headset) for (const s of [-1, 1]) b.add(cyl(0.034, 0.034, 0.03, 12), 0x1b1c1d, 'smooth', M(s * 0.094, 0.086, 0.004, 0, 0, Math.PI / 2));
  } else if (L.cap === 'boonie') {
    b.add(cyl(0.1, 0.105, 0.075, 16), GHILLIE[0], 'ghillie', M(0, 0.175, 0.002));
    b.add(cyl(0.165, 0.17, 0.012, 18), GHILLIE[2], 'ghillie', M(0, 0.142, 0.002));
    for (let i = 0; i < 40; i++) {
      const a = L.r.range(0, Math.PI * 2), rr = L.r.range(0.09, 0.17);
      const front = Math.cos(a) < -0.55; // keep the face clear-ish
      strand(b, L, Math.sin(a) * rr, 0.16 + L.r.range(0, 0.06), Math.cos(a) * rr, front ? L.r.range(0.04, 0.08) : L.r.range(0.1, 0.24), 0.4);
    }
  }
  if (L.visor && gloss) {
    // ballistic visor: separate glossy mesh
    const g = new THREE.SphereGeometry(0.142, 18, 8, Math.PI * 0.55, Math.PI * 0.9, Math.PI * 0.4, Math.PI * 0.3);
    return { visor: g, at: [0, 0.098, 0.0] };
  }
  return null;
}

function buildUpperArm(b, L, s) {
  const w = L.bulk * L.slim;
  b.add(caps(0.05 * w, 0.2), L.camoTint, 'camo', M(0, -0.13, 0, 0, 0, 0, 1, 1, 1.05), 2);
  b.add(rbox(0.006, 0.05, 0.045, 0.003), L.officer ? 0x4a4640 : L.kit2, 'kit', M(s * 0.052 * w, -0.07, 0)); // patch
  if (L.ghillie) for (let i = 0; i < 6; i++) strand(b, L, s * 0.04, -0.02, L.r.range(-0.03, 0.04), L.r.range(0.08, 0.15), 0.3);
}
function buildForearm(b, L, s) {
  const w = L.bulk * L.slim;
  if (L.rolled) {
    b.add(cyl(0.052, 0.05, 0.05, 10), L.camoTint.clone().multiplyScalar(0.92), 'camo', M(0, -0.03, 0));
    b.add(caps(0.037, 0.17), L.skin, 'smooth', M(0, -0.14, 0));
  } else {
    b.add(caps(0.044 * w, 0.19), L.camoTint, 'camo', M(0, -0.12, 0), 2);
  }
  if (L.glovesOn) b.add(cyl(0.041, 0.039, 0.05, 10), L.gloves, 'kit', M(0, -0.23, 0));
  if (L.type === 'heavy') b.add(rbox(0.07, 0.12, 0.06, 0.02), L.kit, 'kit', M(0, -0.07, 0.01));
}
function buildHand(b, L, s) {
  const c = L.glovesOn ? L.gloves : L.skin, reg = L.glovesOn ? 'kit' : 'smooth';
  b.add(rbox(0.032, 0.09, 0.08, 0.012), c, reg, M(0, -0.045, 0)); // palm
  b.add(rbox(0.034, 0.055, 0.075, 0.012), c, reg, M(-s * 0.012, -0.095, 0.0, 0, 0, -s * 0.6)); // curled fingers
  b.add(caps(0.011, 0.035, 2, 6), c, reg, M(-s * 0.02, -0.04, -0.035, -0.6, 0, -s * 0.3)); // thumb
}
function buildThigh(b, L, s) {
  const w = L.bulk * L.slim;
  b.add(caps(0.072 * w, 0.3), L.pantsTint, 'camo', M(0, -0.2, 0.003, 0, 0, 0, 1, 1, 1.08), 2);
  if (!L.officer) b.add(rbox(0.035, 0.13, 0.11, 0.015), L.pantsTint, 'camo', M(s * 0.07 * w, -0.22, 0.0)); // cargo pocket
  if (L.holster && s > 0) {
    b.add(rbox(0.05, 0.16, 0.08, 0.015), 0x1e1f1e, 'smooth', M(0.085 * w, -0.15, 0.01, 0, 0, 0.05));
    b.add(rbox(0.06, 0.03, 0.09, 0.006), L.kit2, 'kit', M(0.075 * w, -0.25, 0.0));
  }
  if (L.type === 'sniper' && s < 0) b.add(rbox(0.04, 0.12, 0.08, 0.015), L.kit2, 'kit', M(-0.08, -0.2, 0.0));
}
function buildShin(b, L, s) {
  const w = L.bulk * L.slim;
  b.add(caps(0.056 * w, 0.3), L.pantsTint, 'camo', M(0, -0.19, 0.004, 0, 0, 0, 1, 1, 1.08), 2);
  b.add(cyl(0.062, 0.058, 0.05, 10), L.pantsTint.clone().multiplyScalar(0.92), 'camo', M(0, -0.335, 0.004)); // blousing
  if (L.kneePads) {
    b.add(rbox(0.088, 0.11, 0.045, 0.02), L.kit, 'kit', M(0, -0.02, -0.058, 0.08));
    b.add(cyl(0.064, 0.064, 0.018, 10, true), 0x1d1e1d, 'kit', M(0, -0.045, 0.002));
  }
}
function buildFoot(b, L) {
  b.add(rbox(0.098, 0.13, 0.125, 0.035), L.boots, 'kit', M(0, 0.0, 0.0));
  b.add(rbox(0.1, 0.075, 0.18, 0.033), L.boots, 'kit', M(0, -0.048, -0.075));
  b.add(rbox(0.104, 0.026, 0.285, 0.01), 0x161514, 'smooth', M(0, -0.078, -0.05));
  b.add(rbox(0.06, 0.02, 0.1, 0.006), new THREE.Color(L.boots).multiplyScalar(0.7), 'kit', M(0, 0.0, -0.065, 0.3)); // laces
}

// ------------------------------------------------------------------ world gun
const _gunCache = new Map(); // weaponId -> template info
function fallbackRifle(materials) {
  const g = new THREE.Group();
  const mat = materials?.get?.('gun_metal') || new THREE.MeshStandardMaterial({ color: 0x222325, roughness: 0.5, metalness: 0.6 });
  const parts = [[0.045, 0.07, 0.42, 0, 0.02, -0.12], [0.03, 0.12, 0.05, 0, -0.06, 0.0], [0.04, 0.06, 0.24, 0, 0.0, 0.2], [0.03, 0.1, 0.05, 0, -0.06, -0.15], [0.015, 0.015, 0.25, 0, 0.03, -0.45]];
  for (const [w, h, d, x, y, z] of parts) { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x, y, z); m.castShadow = true; g.add(m); }
  const a = (name, x, y, z) => { const o = new THREE.Object3D(); o.name = name; o.position.set(x, y, z); g.add(o); };
  a('rightHand', 0, -0.05, 0.02); a('leftHand', 0, -0.02, -0.22); a('magazine', 0, -0.07, -0.13); a('muzzle', 0, 0.03, -0.58);
  return g;
}
function makeGun(weaponId, materials) {
  let g = null;
  try {
    if (typeof Guns.createWorldGunModel === 'function') g = Guns.createWorldGunModel(weaponId, materials);
    else if (typeof Guns.createGunModel === 'function') g = Guns.createGunModel(weaponId, materials, THREE);
  } catch (err) { console.warn('[soldierRig] gun model failed, using fallback', err); g = null; }
  if (!g) g = fallbackRifle(materials);
  g.updateMatrixWorld(true);
  const anchor = (name, fb) => {
    const o = g.getObjectByName(name);
    if (!o) return fb ? new THREE.Vector3(...fb) : null;
    const v = new THREE.Vector3(); o.getWorldPosition(v); // gun at identity -> gun space
    return v;
  };
  const isPistol = weaponId === 'pistol';
  const info = {
    rightHand: anchor('rightHand', [0, -0.05, 0.03]),
    leftHand: anchor('leftHand', isPistol ? [-0.03, -0.05, 0.03] : [0, -0.03, -0.22]),
    magazine: anchor('magazine', null),
    magNode: g.getObjectByName('magazine') || null,
  };
  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return { g, info };
}

// ------------------------------------------------------------------ rig factory
/**
 * Build one articulated soldier.
 * @param {typeof THREE} _THREE three namespace (module import is used; kept for contract)
 * @param {{get(name:string):THREE.Material}} materials ctx.materials
 * @param {{type?:string, seed?:number, weaponId?:string, biome?:'urban'|'arid'|'alpine'}} opts
 * @returns {{root:THREE.Group, update(dt:number, enemy:object, ctx:object):void, dispose():void}}
 */
export function createSoldierRig(_THREE, materials, opts = {}) {
  const type = opts.type || 'rifleman';
  const seed = (opts.seed ?? 1) >>> 0;
  const biome = PALETTES[opts.biome] ? opts.biome : 'urban';
  const weaponId = opts.weaponId || { smg: 'smg', shotgunner: 'shotgun', heavy: 'lmg', sniper: 'sniper', officer: 'pistol' }[type] || 'rifle';
  const D = { ...SOLDIER_DIMS };
  const L = rollLook(type, seed, biome);
  const mats = soldierMaterials(biome);
  const root = new THREE.Group();
  root.name = `soldier:${type}`;
  const geos = [];
  const bone = (name, parent, x, y, z, build) => {
    const o = new THREE.Group(); o.name = name; o.position.set(x, y, z); parent.add(o);
    if (build) {
      const b = new PartBuilder(); const extra = build(b);
      const geo = b.build();
      if (geo) { const m = new THREE.Mesh(geo, mats.kit); m.castShadow = true; m.receiveShadow = true; m.name = `${name}:mesh`; o.add(m); geos.push(geo); }
      if (extra?.visor) { const vm = new THREE.Mesh(extra.visor, mats.gloss); vm.position.fromArray(extra.at); vm.castShadow = false; o.add(vm); geos.push(extra.visor); }
    }
    return o;
  };
  const sc = L.height;
  const body = new THREE.Group(); body.scale.setScalar(sc); root.add(body);
  const hips = bone('hips', body, 0, D.hipY, 0, (b) => buildHips(b, L, D));
  const spine = bone('spine', hips, 0, D.spineY, 0, (b) => buildSpine(b, L, D));
  const chest = bone('chest', spine, 0, D.chestY, 0, (b) => buildChest(b, L, D));
  const neck = bone('neck', chest, 0, D.neckY, 0.008, (b) => buildNeck(b, L));
  const head = bone('head', neck, 0, D.headY, 0, (b) => buildHead(b, L, D, mats.gloss));
  const arm = (s) => {
    const ua = bone(s < 0 ? 'upperArmL' : 'upperArmR', chest, s * D.shoulderX, D.shoulderY, 0.01, (b) => buildUpperArm(b, L, s));
    const fa = bone(s < 0 ? 'forearmL' : 'forearmR', ua, 0, -D.upperArm, 0, (b) => buildForearm(b, L, s));
    const h = bone(s < 0 ? 'handL' : 'handR', fa, 0, -D.forearm, 0, (b) => buildHand(b, L, s));
    return [ua, fa, h];
  };
  const leg = (s) => {
    const th = bone(s < 0 ? 'thighL' : 'thighR', hips, s * D.hipJoint, D.hipJointY, 0, (b) => buildThigh(b, L, s));
    const sh = bone(s < 0 ? 'shinL' : 'shinR', th, 0, -D.thigh, 0, (b) => buildShin(b, L, s));
    const ft = bone(s < 0 ? 'footL' : 'footR', sh, 0, -D.shin, 0, (b) => buildFoot(b, L));
    return [th, sh, ft];
  };
  const [uaL, faL, hL] = arm(-1), [uaR, faR, hR] = arm(1);
  const [thL, shL, ftL] = leg(-1), [thR, shR, ftR] = leg(1);
  D.shoulderL = uaL.position.clone(); D.shoulderR = uaR.position.clone();
  D.hipY = D.hipY; // body is scaled; dims stay in body space

  const { g: gun, info: gunInfo } = makeGun(weaponId, materials);
  chest.add(gun);

  const rig = {
    root, body, type, seed, weaponId, pistol: weaponId === 'pistol', dims: D, look: L, gun, gunInfo, drop: null,
    bones: { root: body, hips, spine, chest, neck, head, uaL, uaR, faL, faR, hL, hR, thL, thR, shL, shR, ftL, ftR },
    anim: createAnimState(seed % 100000),
    yaw: 0, inited: false,
    update(dt, enemy, ctx, info = {}) {
      animateRig(rig, rig.anim, dt, enemy || { alive: true, anim: {} }, { tick: ctx?.state?.time?.tick ?? 0, lod: info.lod ?? 0, targetYaw: info.targetYaw ?? rig.yaw, rigYaw: rig.yaw, shots: info.shots ?? 0, fresh: info.fresh });
    },
    reset() {
      if (gun.parent !== chest) chest.add(gun);
      rig.drop = null;
      rig.anim = createAnimState(seed % 100000);
      if (gunInfo.magNode) gunInfo.magNode.visible = true;
      rig.inited = false;
    },
    dispose() {
      root.removeFromParent();
      for (const g of geos) g.dispose();
      geos.length = 0;
    },
    drawCalls() { let n = 0; root.traverse((o) => { if (o.isMesh) n++; }); return n; },
  };
  // neutral pose so a freshly built rig never shows a T-pose
  rig.update(0, { alive: true, anim: {}, stance: 'stand' }, null, {});
  return rig;
}

// ------------------------------------------------------------------ view system
const wrapA = (a) => { a = (a + Math.PI) % (Math.PI * 2); if (a < 0) a += Math.PI * 2; return a - Math.PI; };
const POOL_CAP = 6;

export function createEnemyViewSystem() {
  const rigs = new Map(); // enemy id -> rig
  const pool = new Map(); // key -> [rig]
  const shots = new Map(); // enemy id -> count since last frame
  let biome = 'urban';
  let unsub = null;
  const frustum = new THREE.Frustum(), projM = new THREE.Matrix4(), sphere = new THREE.Sphere();
  let frameNo = 0;

  const keyOf = (e) => `${e.type}|${e.weaponId || ''}|${biome}`;
  function acquire(ctx, e) {
    const k = keyOf(e);
    const list = pool.get(k);
    let rig = list?.pop();
    if (!rig) rig = createSoldierRig(ctx.THREE, ctx.materials, { type: e.type, seed: hashSeed(e.id), weaponId: e.weaponId, biome });
    else rig.reset();
    rig.poolKey = k;
    ctx.scene.add(rig.root);
    return rig;
  }
  function release(rig) {
    rig.root.removeFromParent();
    const list = pool.get(rig.poolKey) || [];
    if (list.length < POOL_CAP) { rig.reset(); list.push(rig); pool.set(rig.poolKey, list); } else rig.dispose();
  }
  function clearAll(dispose) {
    for (const rig of rigs.values()) { if (dispose) rig.dispose(); else release(rig); }
    rigs.clear();
    if (dispose) { for (const list of pool.values()) for (const r of list) r.dispose(); pool.clear(); }
    shots.clear();
  }

  return {
    name: 'enemyView',
    init(ctx) {
      unsub?.();
      unsub = ctx.events?.on?.('weapon:fired', (p) => {
        const id = p?.shooter;
        if (id && id !== 'player' && rigs.has(id)) shots.set(id, (shots.get(id) || 0) + 1);
      }) || null;
    },
    onMissionLoad(ctx, mission, level) {
      clearAll(true);
      const lid = level?.id || ctx.level?.id || ctx.state?.levelId;
      biome = LEVEL_BIOME[lid] || 'urban';
    },
    onCheckpointRestore() { clearAll(false); },
    /** debug/tools: rig for an enemy id */
    rigFor(id) { return rigs.get(id) || null; },
    frame(ctx, frameDt, alpha) {
      if (!ctx.scene || !ctx.state) return;
      frameNo++;
      const paused = ctx.state.mode === 'paused';
      const dt = paused ? 0 : Math.min(frameDt || 0, 0.1);
      const cam = ctx.camera;
      let cx = 0, cz = 0, haveCam = false;
      if (cam) {
        cam.updateMatrixWorld();
        projM.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
        frustum.setFromProjectionMatrix(projM);
        cx = cam.matrixWorld.elements[12]; cz = cam.matrixWorld.elements[14]; haveCam = true;
      }
      const seen = new Set();
      const tick = ctx.state.time?.tick ?? 0;
      for (const e of ctx.state.enemies || []) {
        if (!e || e.id == null) continue;
        seen.add(e.id);
        let rig = rigs.get(e.id);
        let fresh = false;
        if (rig && rig.poolKey !== keyOf(e)) { release(rig); rig = null; }
        if (!rig) { rig = acquire(ctx, e); rigs.set(e.id, rig); fresh = true; }
        const pp = e.prevPos || e.pos, p = e.pos || pp;
        const a = Number.isFinite(alpha) ? alpha : 1;
        const x = pp.x + (p.x - pp.x) * a, y = (pp.y ?? 0) + ((p.y ?? 0) - (pp.y ?? 0)) * a, z = pp.z + (p.z - pp.z) * a;
        rig.root.position.set(x, y, z);
        const targetYaw = Number.isFinite(e.yaw) ? e.yaw : 0;
        if (!rig.inited) { rig.yaw = targetYaw; rig.inited = true; }
        else if (e.alive !== false) rig.yaw += wrapA(targetYaw - rig.yaw) * (1 - Math.exp(-9 * dt));
        rig.root.rotation.set(0, rig.yaw, 0);
        if (dt <= 0 && !fresh) continue;
        // LOD: distance + visibility
        const dist = haveCam ? Math.hypot(x - cx, z - cz) : 0;
        sphere.center.set(x, y + 0.9, z); sphere.radius = 1.4;
        const visible = !haveCam || frustum.intersectsSphere(sphere);
        const lod = dist > 90 ? 2 : dist > 50 ? 1 : 0;
        if (e.alive === false && !fresh && rig.anim.deathStart >= 0 && rig.anim.deathT > 1.6 && (!rig.drop || rig.drop.t > 0.6)) continue; // settled corpse: static
        trackMotion(rig.anim, x, z, rig.yaw, dt, e);
        const n = shots.get(e.id) || 0;
        let stepDt = dt;
        if (!fresh && e.alive !== false) {
          const every = !visible ? (dist > 30 ? 8 : 3) : lod === 2 ? 4 : lod === 1 ? 2 : 1;
          rig.anim.lodAcc += dt;
          if (every > 1 && (frameNo + (rig.seed & 7)) % every !== 0 && n === 0) continue;
          stepDt = rig.anim.lodAcc; rig.anim.lodAcc = 0;
        }
        rig.update(Math.min(stepDt, 0.25), e, ctx, { lod, targetYaw, shots: n, fresh: fresh && e.alive === false && tick - (e.anim?.deathTick ?? tick) > 60 });
        if (n) shots.delete(e.id);
      }
      for (const [id, rig] of rigs) if (!seen.has(id)) { rigs.delete(id); release(rig); }
    },
  };
}
