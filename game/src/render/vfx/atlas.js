// Procedural texture atlases for the VFX system (owned by G4).
// Everything is painted once at init into canvases: no external image assets.
//
//  - Particle atlas: 1024 px, 4x4 tiles. RGB = shading detail (grey), A = coverage.
//    Tints and HDR intensity come from per-particle colours in the shader.
//  - Decal atlas: 1024 px, 4x4 tiles, sRGB colour + alpha, plus a matching tangent-space
//    normal map derived from a painted height field (bullet holes catch real light).
//
// Tiles are addressed by index (row-major from the top-left of the canvas). Because
// canvas textures are uploaded with flipY, "up" in a tile painter (v = +1) is +V in UV space.
import * as THREE from 'three';

export const TILE = Object.freeze({
  GLOW: 0, SMOKE0: 1, SMOKE1: 2, SMOKE2: 3,
  FLAME0: 4, FLAME1: 5, STREAK: 6, STAR: 7,
  DUST: 8, CHIP: 9, RING: 10, SPRAY: 11,
  MIST: 12, SPECKS: 13, GLINT: 14, PETAL: 15,
});

export const DECAL = Object.freeze({
  HOLE0: 0, HOLE1: 1, HOLE2: 2, METAL: 3,
  WOOD: 4, GLASS: 5, BLOOD0: 6, BLOOD1: 7,
  SCORCH0: 8, SCORCH1: 9, DIRT: 10, TILE: 11,
});

// ---------------------------------------------------------------------------
// noise
// ---------------------------------------------------------------------------
function mulberry(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createNoise(seed) {
  const rnd = mulberry(seed);
  const perm = new Uint8Array(512);
  const vals = new Float32Array(256);
  for (let i = 0; i < 256; i++) { perm[i] = i; vals[i] = rnd(); }
  for (let i = 255; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); const t = perm[i]; perm[i] = perm[j]; perm[j] = t; }
  for (let i = 0; i < 256; i++) perm[i + 256] = perm[i];
  const noise = (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const X = xi & 255, Y = yi & 255;
    const a = vals[perm[X + perm[Y]]], b = vals[perm[X + 1 + perm[Y]]];
    const c = vals[perm[X + perm[Y + 1]]], d = vals[perm[X + 1 + perm[Y + 1]]];
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  const fbm = (x, y, oct = 5) => {
    let sum = 0, amp = 0.5, f = 1, norm = 0;
    for (let i = 0; i < oct; i++) { sum += amp * noise(x * f + i * 17.3, y * f - i * 9.1); norm += amp; amp *= 0.5; f *= 2.03; }
    return sum / norm;
  };
  return { noise, fbm, rnd };
}

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const sstep = (e0, e1, x) => { const t = clamp01((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };

function makeCanvas(size) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(size, size);
  const c = document.createElement('canvas'); c.width = c.height = size; return c;
}

// Paint one tile: fn(u, v, r, theta, out) with u,v in [-1,1] (v up), writes out.{r,g,b,a,h}.
function paintTile(data, heights, atlas, tiles, index, fn) {
  const ts = atlas / tiles;
  const col = index % tiles, row = Math.floor(index / tiles);
  const o = { r: 1, g: 1, b: 1, a: 0, h: 0.5 };
  for (let y = 0; y < ts; y++) {
    const v = 1 - ((y + 0.5) / ts) * 2;
    for (let x = 0; x < ts; x++) {
      const u = ((x + 0.5) / ts) * 2 - 1;
      const r = Math.sqrt(u * u + v * v);
      o.r = o.g = o.b = 1; o.a = 0; o.h = 0.5;
      fn(u, v, r, Math.atan2(v, u), o);
      // hard guard band so mip levels never bleed between tiles
      const border = 1 - sstep(0.94, 1.0, Math.max(Math.abs(u), Math.abs(v)));
      const px = ((row * ts + y) * atlas + col * ts + x);
      const i = px * 4;
      data[i] = clamp01(o.r) * 255; data[i + 1] = clamp01(o.g) * 255; data[i + 2] = clamp01(o.b) * 255;
      data[i + 3] = clamp01(o.a * border) * 255;
      if (heights) heights[px] = o.h * border + 0.5 * (1 - border);
    }
  }
}

// ---------------------------------------------------------------------------
// particle atlas
// ---------------------------------------------------------------------------
export function createParticleAtlas() {
  const SIZE = 1024, TILES = 4;
  const canvas = makeCanvas(SIZE);
  const g = canvas.getContext('2d');
  const img = g.createImageData(SIZE, SIZE);
  const d = img.data;
  const N = createNoise(9071);
  const rnd = N.rnd;

  // soft glow — gaussian core with a long, faint halo
  paintTile(d, null, SIZE, TILES, TILE.GLOW, (u, v, r, th, o) => {
    o.a = Math.exp(-r * r * 6.5) * 0.85 + Math.exp(-r * r * 2.2) * 0.25;
  });

  // smoke puffs: billowy fbm blobs, top-lit
  const smoke = (seed, freq, roll) => (u, v, r, th, o) => {
    const n = N.fbm(u * freq + seed * 7.3, v * freq + seed * 3.1, 5);
    const b = 1 - Math.abs(N.fbm(u * freq * 1.7 + seed * 11.0, v * freq * 1.7 - seed * 5.0, 4) * 2 - 1);
    const edge = r + (n - 0.5) * 0.75 - b * roll;
    const shape = 1 - sstep(0.3, 0.92, edge);
    o.a = shape * (0.5 + 0.7 * n * n + 0.15 * b);
    const lit = 0.6 + 0.34 * b + 0.16 * v - 0.08 * u;
    o.r = o.g = o.b = lit;
  };
  paintTile(d, null, SIZE, TILES, TILE.SMOKE0, smoke(1, 1.7, 0.12));
  paintTile(d, null, SIZE, TILES, TILE.SMOKE1, smoke(2, 2.1, 0.18));
  paintTile(d, null, SIZE, TILES, TILE.SMOKE2, smoke(3, 1.4, 0.08));

  // flames: turbulent licks with a hot core (tint applied in shader)
  const flame = (seed) => (u, v, r, th, o) => {
    const n = N.fbm(u * 2.6 + seed * 13.1, v * 2.2 - seed * 4.7, 5);
    const t = 1 - Math.abs(N.fbm(u * 4.0 - seed * 3.3, v * 3.0 + seed * 8.8, 4) * 2 - 1);
    const vert = r + (n - 0.5) * 1.05 - Math.max(0, v) * 0.12;
    const shape = 1 - sstep(0.12, 0.9, vert);
    const core = Math.exp(-r * r * 4.5);
    o.a = shape * (0.55 + 0.45 * t + 0.25 * core);
    const lum = 0.5 + 0.55 * core + 0.25 * (t - 0.5);
    o.r = lum; o.g = lum * 0.97; o.b = lum * 0.93;
  };
  paintTile(d, null, SIZE, TILES, TILE.FLAME0, flame(1));
  paintTile(d, null, SIZE, TILES, TILE.FLAME1, flame(2));

  // streak: head at v=+1 (UV top), soft tail toward v=-1 — used for velocity-stretched quads
  paintTile(d, null, SIZE, TILES, TILE.STREAK, (u, v, r, th, o) => {
    const across = Math.exp(-u * u * 9) * 0.65 + Math.exp(-u * u * 40) * 0.5;
    const along = Math.pow(clamp01((v + 1) * 0.5), 1.4) * (1 - sstep(0.82, 1.0, v));
    o.a = across * along;
    o.r = o.g = o.b = 0.75 + 0.25 * Math.exp(-u * u * 60);
  });

  // muzzle star: uneven spikes over a white-hot core
  const spikes = [];
  for (let i = 0; i < 7; i++) spikes.push({ a: (i / 7) * Math.PI * 2 + (rnd() - 0.5) * 0.5, len: 0.55 + rnd() * 0.42, w: 0.1 + rnd() * 0.08 });
  paintTile(d, null, SIZE, TILES, TILE.STAR, (u, v, r, th, o) => {
    let s = 0;
    for (const k of spikes) {
      let da = th - k.a; da = Math.atan2(Math.sin(da), Math.cos(da));
      const w = k.w * (1 - r * 0.6);
      s = Math.max(s, Math.exp(-(da * da) / (w * w)) * (1 - sstep(0.0, k.len, r)));
    }
    const n = N.fbm(r * 5 + 3.0, th * 2.2, 4);
    const core = Math.exp(-r * r * 22) + Math.exp(-r * r * 5) * 0.45;
    o.a = clamp01(core + s * (0.55 + 0.7 * n));
    o.r = 1; o.g = 0.96; o.b = 0.9;
  });

  // dust: broad, soft, low-frequency
  paintTile(d, null, SIZE, TILES, TILE.DUST, (u, v, r, th, o) => {
    const n = N.fbm(u * 1.3 + 40, v * 1.3 + 12, 5);
    const shape = 1 - sstep(0.15, 0.95, r + (n - 0.5) * 0.5);
    o.a = shape * (0.35 + 0.65 * n);
    o.r = o.g = o.b = 0.78 + 0.22 * n + 0.08 * v;
  });

  // chip: irregular faceted fragment (also stretched into splinters/shards)
  paintTile(d, null, SIZE, TILES, TILE.CHIP, (u, v, r, th, o) => {
    const R = 0.5 + 0.32 * N.noise(Math.cos(th) * 1.6 + 5, Math.sin(th) * 1.6 + 5);
    o.a = 1 - sstep(R - 0.05, R, r);
    const facet = Math.floor((th + Math.PI) / (Math.PI / 3));
    o.r = o.g = o.b = 0.55 + 0.25 * ((facet * 0.37) % 1) + 0.2 * v;
  });

  // ring: broken soft annulus for shockwaves and ripples
  paintTile(d, null, SIZE, TILES, TILE.RING, (u, v, r, th, o) => {
    const n = N.fbm(Math.cos(th) * 2 + 70, Math.sin(th) * 2 + 70, 4);
    const dd = (r - 0.7) / 0.11;
    o.a = Math.exp(-dd * dd) * (0.45 + 0.75 * n) + 0.1 * (1 - sstep(0.2, 0.75, r)) * n;
  });

  // spray: cluster of droplets biased toward the centre
  const drops = [];
  for (let i = 0; i < 46; i++) { const a = rnd() * Math.PI * 2, rr = Math.pow(rnd(), 0.7) * 0.72; drops.push({ x: Math.cos(a) * rr, y: Math.sin(a) * rr * 1.15, s: 0.025 + rnd() * 0.06 * (1 - rr * 0.6), k: 0.5 + rnd() * 0.5 }); }
  paintTile(d, null, SIZE, TILES, TILE.SPRAY, (u, v, r, th, o) => {
    let a = 0;
    for (const p of drops) { const dx = u - p.x, dy = v - p.y; const dist = Math.sqrt(dx * dx + dy * dy); if (dist < p.s) a = Math.max(a, (1 - sstep(p.s * 0.45, p.s, dist)) * p.k); }
    a = Math.max(a, (1 - sstep(0.0, 0.8, r)) * 0.25 * N.fbm(u * 5, v * 5, 3));
    o.a = a; o.r = o.g = o.b = 0.85 + 0.15 * v;
  });

  // mist: fine-grained puff (blood mist, fine powder)
  paintTile(d, null, SIZE, TILES, TILE.MIST, (u, v, r, th, o) => {
    const n = N.fbm(u * 5.5 + 90, v * 5.5 + 30, 5);
    const n2 = N.fbm(u * 1.5 + 11, v * 1.5 + 77, 3);
    const shape = 1 - sstep(0.1, 0.95, r + (n2 - 0.5) * 0.6);
    o.a = shape * (0.25 + 0.9 * n * n);
    o.r = o.g = o.b = 0.8 + 0.2 * n;
  });

  // specks: dirt clods and grit kicked up by impacts
  const specks = [];
  for (let i = 0; i < 70; i++) { const a = rnd() * Math.PI * 2, rr = Math.pow(rnd(), 0.8) * 0.8; specks.push({ x: Math.cos(a) * rr, y: Math.sin(a) * rr, s: 0.012 + rnd() * 0.035, k: 0.6 + rnd() * 0.4 }); }
  paintTile(d, null, SIZE, TILES, TILE.SPECKS, (u, v, r, th, o) => {
    let a = 0;
    for (const p of specks) { const dx = u - p.x, dy = v - p.y; const dist = Math.sqrt(dx * dx + dy * dy); if (dist < p.s) a = Math.max(a, (1 - sstep(p.s * 0.6, p.s, dist)) * p.k); }
    const haze = (1 - sstep(0.0, 0.9, r)) * 0.3 * N.fbm(u * 3 + 3, v * 3, 4);
    o.a = Math.max(a, haze); o.r = o.g = o.b = 0.7 + 0.3 * v * 0.5;
  });

  // glint: sharp four-point sparkle (glass, snow, wet metal)
  paintTile(d, null, SIZE, TILES, TILE.GLINT, (u, v, r, th, o) => {
    const au = Math.abs(u), av = Math.abs(v);
    const cross = Math.max(Math.exp(-au * 38) * Math.exp(-av * 3.2), Math.exp(-av * 38) * Math.exp(-au * 3.2));
    o.a = clamp01(cross * 0.9 + Math.exp(-r * r * 40) * 0.9);
  });

  // petal: forward flame tongue for the side view of muzzle flashes; base v=-1, tip v=+1
  paintTile(d, null, SIZE, TILES, TILE.PETAL, (u, v, r, th, o) => {
    const t = (v + 1) * 0.5;
    const n = N.fbm(u * 3 + 50, v * 4.5 + 20, 4);
    const w = 0.42 * Math.pow(Math.max(0, 1 - t), 0.55) * (0.75 + 0.5 * n) + 0.01;
    o.a = Math.exp(-(u * u) / (w * w) * 2.4) * sstep(0.0, 0.1, t) * (1 - sstep(0.62, 1.0, t)) * (0.55 + 0.6 * n);
    const core = Math.exp(-(u * u) / (w * w) * 9) * (1 - t);
    o.r = 0.8 + 0.2 * core; o.g = 0.76 + 0.24 * core; o.b = 0.7 + 0.3 * core;
  });

  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 1;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------
// decal atlas (colour + normal map)
// ---------------------------------------------------------------------------
export function createDecalAtlas() {
  const SIZE = 1024, TILES = 4;
  const canvas = makeCanvas(SIZE);
  const g = canvas.getContext('2d');
  const img = g.createImageData(SIZE, SIZE);
  const d = img.data;
  const H = new Float32Array(SIZE * SIZE).fill(0.5);
  const N = createNoise(4413);
  const rnd = N.rnd;

  const setRGB = (o, r, gg, b) => { o.r = r; o.g = gg; o.b = b; };

  // concrete bullet hole: dark bore, chipped crater of fresh aggregate, powder ring, hairline cracks
  const hole = (seed, base, crack) => {
    const cracks = [];
    for (let i = 0; i < 5; i++) cracks.push({ a: rnd() * Math.PI * 2, len: 0.35 + rnd() * 0.35 });
    return (u, v, r, th, o) => {
      const jag = N.fbm(Math.cos(th) * 2.4 + seed * 9, Math.sin(th) * 2.4 + seed * 4, 3);
      const holeR = 0.07 + jag * 0.06;
      const craterR = 0.2 + jag * 0.16;
      const dustR = 0.62 + 0.15 * N.noise(Math.cos(th) * 2 + seed, Math.sin(th) * 2);
      const n = N.fbm(u * 9 + seed * 5, v * 9 - seed * 2, 4);
      if (r < holeR) { setRGB(o, 0.05, 0.05, 0.05); o.a = 1; o.h = 0.0; return; }
      if (r < craterR) {
        const t = (r - holeR) / (craterR - holeR);
        const c = base * (0.82 + 0.35 * n) * (0.65 + 0.35 * t);
        setRGB(o, c, c * 0.98, c * 0.94); o.a = 1; o.h = 0.1 + t * 0.55 + (n - 0.5) * 0.15; return;
      }
      let a = 0;
      if (r < dustR) { const t = (r - craterR) / (dustR - craterR); a = (1 - t) * (1 - t) * 0.55 * (0.4 + 0.8 * n); }
      for (const k of cracks) {
        let da = th - k.a; da = Math.atan2(Math.sin(da), Math.cos(da));
        const dist = Math.abs(Math.sin(da)) * r;
        if (Math.cos(da) > 0 && r < k.len * crack) a = Math.max(a, (1 - sstep(0.004, 0.012, dist)) * 0.8 * (1 - r / (k.len * crack)));
      }
      const c = base * 1.05;
      setRGB(o, c * (0.75 + 0.25 * n), c * (0.74 + 0.25 * n), c * (0.72 + 0.25 * n)); o.a = a; o.h = 0.55 + a * 0.1;
    };
  };
  paintTile(d, H, SIZE, TILES, DECAL.HOLE0, hole(1, 0.62, 1.0));
  paintTile(d, H, SIZE, TILES, DECAL.HOLE1, hole(2, 0.58, 0.8));
  paintTile(d, H, SIZE, TILES, DECAL.HOLE2, hole(3, 0.66, 1.15));
  paintTile(d, H, SIZE, TILES, DECAL.TILE, hole(4, 0.85, 1.5));

  // metal: punched hole, bright raised lip, scraped paint, soot
  paintTile(d, H, SIZE, TILES, DECAL.METAL, (u, v, r, th, o) => {
    const n = N.fbm(u * 8 + 3, v * 8 + 1, 4);
    const holeR = 0.085 + 0.015 * N.noise(Math.cos(th) * 3, Math.sin(th) * 3);
    if (r < holeR) { setRGB(o, 0.02, 0.02, 0.02); o.a = 1; o.h = 0; return; }
    if (r < holeR + 0.07) { const t = (r - holeR) / 0.07; const c = 0.78 - 0.2 * t; setRGB(o, c, c * 0.97, c * 0.92); o.a = 1; o.h = 0.9 - t * 0.3; return; }
    if (r < 0.34 + 0.08 * n) { const c = 0.5 + 0.2 * n; setRGB(o, c, c * 0.96, c * 0.9); o.a = 0.85 * (1 - sstep(0.22, 0.4, r)); o.h = 0.45; return; }
    setRGB(o, 0.06, 0.055, 0.05); o.a = (1 - sstep(0.3, 0.6, r)) * 0.4 * n; o.h = 0.5;
  });

  // wood: bore plus torn fibres along the grain (v axis)
  paintTile(d, H, SIZE, TILES, DECAL.WOOD, (u, v, r, th, o) => {
    const n = N.fbm(u * 18 + 7, v * 2.5, 4);
    const holeR = 0.08 + 0.02 * N.noise(th * 2, 3);
    if (r < holeR) { setRGB(o, 0.05, 0.035, 0.02); o.a = 1; o.h = 0; return; }
    const spread = 0.17 + 0.5 * Math.max(0, 1 - Math.abs(u) * 4.5) * (0.4 + 0.8 * n);
    const inSplinter = Math.abs(v) < spread && Math.abs(u) < 0.28 - Math.abs(v) * 0.25;
    if (inSplinter) { setRGB(o, 0.78 + 0.12 * n, 0.62 + 0.1 * n, 0.42 + 0.08 * n); o.a = 0.95; o.h = 0.7 + 0.25 * n; return; }
    setRGB(o, 0.2, 0.14, 0.08); o.a = (1 - sstep(0.15, 0.4, r)) * 0.45; o.h = 0.45;
  });

  // glass: crushed centre, radial cracks, broken concentric arcs
  const radials = [];
  for (let i = 0; i < 11; i++) radials.push({ a: rnd() * Math.PI * 2, len: 0.45 + rnd() * 0.5 });
  paintTile(d, H, SIZE, TILES, DECAL.GLASS, (u, v, r, th, o) => {
    setRGB(o, 0.92, 0.95, 0.97); o.h = 0.5;
    if (r < 0.04) { setRGB(o, 0.08, 0.09, 0.1); o.a = 0.85; o.h = 0.2; return; }
    if (r < 0.11) { o.a = 0.75 * (0.6 + 0.4 * N.fbm(u * 30, v * 30, 2)); o.h = 0.6; return; }
    let a = 0;
    for (const k of radials) {
      let da = th - k.a; da = Math.atan2(Math.sin(da), Math.cos(da));
      if (Math.cos(da) <= 0 || r > k.len) continue;
      const wob = (N.noise(r * 12 + k.a * 5, 1) - 0.5) * 0.02;
      const dist = Math.abs(Math.sin(da) * r + wob);
      a = Math.max(a, (1 - sstep(0.003, 0.009, dist)) * 0.85 * (1 - r / k.len * 0.6));
    }
    for (const rr of [0.22, 0.38, 0.55]) {
      const gap = N.noise(Math.cos(th) * 3 + rr * 10, Math.sin(th) * 3);
      if (gap > 0.45 && r < 0.9) a = Math.max(a, (1 - sstep(0.003, 0.008, Math.abs(r - rr - (gap - 0.5) * 0.03))) * 0.6);
    }
    o.a = a; o.h = 0.5 + a * 0.15;
  });

  // blood: dark, irregular, with satellite droplets
  const bloodTile = (seed) => {
    const sats = [];
    for (let i = 0; i < 14; i++) { const a = rnd() * Math.PI * 2, rr = 0.45 + rnd() * 0.42; sats.push({ x: Math.cos(a) * rr, y: Math.sin(a) * rr, s: 0.015 + rnd() * 0.04 }); }
    return (u, v, r, th, o) => {
      const n = N.fbm(u * 2.4 + seed * 6, v * 2.4 + seed * 3, 5);
      const edge = r + (n - 0.5) * 0.6;
      let a = 1 - sstep(0.3, 0.36, edge);
      for (const p of sats) { const dx = u - p.x, dy = v - p.y; const dist = Math.sqrt(dx * dx + dy * dy); if (dist < p.s) a = Math.max(a, 1 - sstep(p.s * 0.7, p.s, dist)); }
      const dn = N.fbm(u * 10, v * 10, 3);
      setRGB(o, 0.27 + 0.1 * dn, 0.025, 0.02); o.a = a * 0.92; o.h = 0.5 + a * 0.06;
    };
  };
  paintTile(d, H, SIZE, TILES, DECAL.BLOOD0, bloodTile(1));
  paintTile(d, H, SIZE, TILES, DECAL.BLOOD1, bloodTile(2));

  // scorch: soot burst with radial streaks
  const scorch = (seed) => (u, v, r, th, o) => {
    const n = N.fbm(u * 2 + seed * 9, v * 2 + seed * 4, 5);
    const rays = N.fbm(Math.cos(th) * 4 + seed, Math.sin(th) * 4 + seed * 2, 3);
    const edge = r + (n - 0.5) * 0.5 - (rays - 0.5) * 0.35;
    const a = (1 - sstep(0.12, 0.92, edge)) * (0.7 + 0.3 * rays);
    const c = 0.03 + 0.06 * n + 0.05 * sstep(0.2, 0.8, r);
    setRGB(o, c, c * 0.9, c * 0.8); o.a = a * 0.95; o.h = 0.5 - 0.08 * (1 - sstep(0.0, 0.35, r));
  };
  paintTile(d, H, SIZE, TILES, DECAL.SCORCH0, scorch(1));
  paintTile(d, H, SIZE, TILES, DECAL.SCORCH1, scorch(2));

  // dirt: soft crater with scattered clods (sand, dirt, grass, snow)
  paintTile(d, H, SIZE, TILES, DECAL.DIRT, (u, v, r, th, o) => {
    const n = N.fbm(u * 4 + 33, v * 4 + 21, 4);
    const crater = 1 - sstep(0.12, 0.4, r + (n - 0.5) * 0.3);
    const rq = (r - 0.42) / 0.12; const ring = Math.exp(-rq * rq) * n;
    setRGB(o, 0.2 + 0.1 * ring, 0.16 + 0.08 * ring, 0.11 + 0.05 * ring);
    o.a = clamp01(crater * 0.85 + ring * 0.5); o.h = 0.5 - crater * 0.3 + ring * 0.2;
  });

  g.putImageData(img, 0, 0);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;

  // normal map from the height field (Sobel). Canvas y points down; flipY makes +V up.
  const nCanvas = makeCanvas(SIZE);
  const ng = nCanvas.getContext('2d');
  const nImg = ng.createImageData(SIZE, SIZE);
  const nd = nImg.data;
  const strength = 6;
  for (let y = 0; y < SIZE; y++) {
    const y0 = Math.max(0, y - 1) * SIZE, y1 = y * SIZE, y2 = Math.min(SIZE - 1, y + 1) * SIZE;
    for (let x = 0; x < SIZE; x++) {
      const x0 = Math.max(0, x - 1), x2 = Math.min(SIZE - 1, x + 1);
      const dx = (H[y0 + x2] + 2 * H[y1 + x2] + H[y2 + x2]) - (H[y0 + x0] + 2 * H[y1 + x0] + H[y2 + x0]);
      const dy = (H[y2 + x0] + 2 * H[y2 + x] + H[y2 + x2]) - (H[y0 + x0] + 2 * H[y0 + x] + H[y0 + x2]);
      let nx = -dx * strength, ny = dy * strength, nz = 1;
      const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
      const i = (y1 + x) * 4;
      nd[i] = (nx * 0.5 + 0.5) * 255; nd[i + 1] = (ny * 0.5 + 0.5) * 255; nd[i + 2] = (nz * 0.5 + 0.5) * 255; nd[i + 3] = 255;
    }
  }
  ng.putImageData(nImg, 0, 0);
  const normalMap = new THREE.CanvasTexture(nCanvas);
  normalMap.colorSpace = THREE.NoColorSpace;
  return { map, normalMap };
}
