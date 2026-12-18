// Procedural, tileable PBR texture synthesis for Black Meridian (owned by G3).
//
// Pure module: no DOM, no three.js. Every generator is deterministic (seeded hash
// noise, never Math.random) and returns typed arrays that materials.js wraps in
// THREE.DataTextures:
//   { size, albedo: Uint8Array RGBA (sRGB), normal: Uint8Array RGBA (tangent space,
//     OpenGL +Y), orm: Uint8Array RGBA (R=AO, G=roughness, B=metalness, A=water
//     pooling mask used by the wetness shader), emissive?: Uint8Array RGBA (sRGB) }
// Rows run bottom-up (row 0 = v 0), matching DataTexture with flipY=false.
// Tileability: every noise uses integer lattice periods across the tile, all drawing
// helpers wrap, so the texture repeats seamlessly with RepeatWrapping.

const TAU = Math.PI * 2;

// ------------------------------------------------------------------ hashing / rng
function mix32(a) {
  a = Math.imul(a ^ (a >>> 16), 0x7feb352d);
  a = Math.imul(a ^ (a >>> 15), 0x846ca68b);
  return (a ^ (a >>> 16)) >>> 0;
}
/** Deterministic hash of two ints + seed -> [0,1). */
export function hash2(x, y, seed = 0) {
  return mix32(Math.imul(x | 0, 0x27d4eb2d) ^ mix32((y | 0) + Math.imul(seed | 0, 0x9e3779b9))) / 4294967296;
}
/** Seeded PRNG (mulberry32) -> function returning [0,1). */
export function seededRandom(seed) {
  let s = (seed >>> 0) || 0x1234567;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------ small math
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const lerp = (a, b, t) => a + (b - a) * t;
function ss(a, b, x) { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); }
const fract = (x) => x - Math.floor(x);
/** 0xRRGGBB -> [r,g,b] in 0..1 (sRGB authoring space). */
export function hex(h) { return [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255]; }

// ------------------------------------------------------------------ noise fields
/** Add one octave of tileable gradient noise (periods px, py cells per tile). */
function addGradientOctave(out, N, px, py, amp, seed) {
  const gx = new Float32Array(px * py), gy = new Float32Array(px * py);
  for (let j = 0; j < py; j++) for (let i = 0; i < px; i++) {
    const a = hash2(i, j, seed) * TAU; gx[j * px + i] = Math.cos(a); gy[j * px + i] = Math.sin(a);
  }
  const ox = hash2(7, 11, seed + 3), oy = hash2(13, 5, seed + 9);
  const c0 = new Int32Array(N), c1 = new Int32Array(N), fxA = new Float32Array(N), sxA = new Float32Array(N);
  for (let x = 0; x < N; x++) {
    const f = (x * px) / N + ox; const i = Math.floor(f); const fx = f - i;
    c0[x] = i % px; c1[x] = (i + 1) % px; fxA[x] = fx; sxA[x] = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  }
  for (let y = 0; y < N; y++) {
    const f = (y * py) / N + oy; const j = Math.floor(f); const fy = f - j;
    const r0 = (j % py) * px, r1 = ((j + 1) % py) * px;
    const sy = fy * fy * fy * (fy * (fy * 6 - 15) + 10); const fy1 = fy - 1;
    const row = y * N;
    for (let x = 0; x < N; x++) {
      const fx = fxA[x], fx1 = fx - 1, a0 = c0[x], a1 = c1[x];
      const n00 = gx[r0 + a0] * fx + gy[r0 + a0] * fy;
      const n10 = gx[r0 + a1] * fx1 + gy[r0 + a1] * fy;
      const n01 = gx[r1 + a0] * fx + gy[r1 + a0] * fy1;
      const n11 = gx[r1 + a1] * fx1 + gy[r1 + a1] * fy1;
      const sx = sxA[x];
      const nx0 = n00 + sx * (n10 - n00), nx1 = n01 + sx * (n11 - n01);
      out[row + x] += amp * (nx0 + sy * (nx1 - nx0));
    }
  }
}

/**
 * Tileable fractal noise. fx/fy = base lattice periods (integers), returns values
 * roughly in [0,1] centred on 0.5.
 */
export function fbm(N, fx, fy, octaves = 5, gain = 0.5, seed = 1, lacunarity = 2) {
  const out = new Float32Array(N * N);
  let amp = 1, sum = 0, px = fx, py = fy;
  for (let o = 0; o < octaves; o++) {
    if (o > 0 && (px > N / 1.5 || py > N / 1.5)) break; // finer than a texel: skip
    const qx = Math.max(1, Math.min(N >> 1, Math.round(px))), qy = Math.max(1, Math.min(N >> 1, Math.round(py)));
    addGradientOctave(out, N, qx, qy, amp, seed * 131 + o * 17);
    sum += amp; amp *= gain; px *= lacunarity; py *= lacunarity;
  }
  const k = 0.5 / (0.62 * sum);
  for (let i = 0; i < out.length; i++) out[i] = 0.5 + out[i] * k;
  return out;
}

/** Stretch a field to exactly [0,1]. */
export function normalize(f) {
  let mn = Infinity, mx = -Infinity;
  for (let i = 0; i < f.length; i++) { const v = f[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
  const k = mx > mn ? 1 / (mx - mn) : 0;
  for (let i = 0; i < f.length; i++) f[i] = (f[i] - mn) * k;
  return f;
}

/**
 * Tileable cellular (Worley) noise with cx*cy jittered feature points.
 * Returns f1/f2 distances in cell units and a stable random id per nearest cell.
 */
export function worley(N, cx, cy, seed = 1, jitter = 0.9) {
  const n = cx * cy;
  const ptx = new Float32Array(n), pty = new Float32Array(n), pid = new Float32Array(n);
  for (let j = 0; j < cy; j++) for (let i = 0; i < cx; i++) {
    const k = j * cx + i;
    ptx[k] = 0.5 + (hash2(i, j, seed) - 0.5) * jitter;
    pty[k] = 0.5 + (hash2(i, j, seed + 77) - 0.5) * jitter;
    pid[k] = hash2(i, j, seed + 191);
  }
  const f1 = new Float32Array(N * N), f2 = new Float32Array(N * N), id = new Float32Array(N * N);
  const cell = new Int32Array(N * N);
  const colU = new Float32Array(N), colC = new Int32Array(N);
  for (let x = 0; x < N; x++) { colU[x] = (x * cx) / N; colC[x] = Math.floor(colU[x]); }
  const wx = new Int32Array(cx + 2); for (let k = -1; k <= cx; k++) wx[k + 1] = (k + cx) % cx;
  for (let y = 0; y < N; y++) {
    const v = (y * cy) / N; const cj = Math.floor(v);
    const rb0 = ((cj - 1 + cy) % cy) * cx, rb1 = (cj % cy) * cx, rb2 = ((cj + 1) % cy) * cx;
    const dy0 = cj - 1 - v, dy1 = cj - v, dy2 = cj + 1 - v;
    for (let x = 0; x < N; x++) {
      const u = colU[x]; const ci = colC[x];
      let d1 = 1e9, d2 = 1e9, best = 0;
      for (let di = -1; di <= 1; di++) {
        const ii = ci + di; const wi = wx[ii + 1]; const bx = ii - u;
        let k = rb0 + wi; let dx = bx + ptx[k], dy = dy0 + pty[k]; let d = dx * dx + dy * dy;
        if (d < d1) { d2 = d1; d1 = d; best = k; } else if (d < d2) d2 = d;
        k = rb1 + wi; dx = bx + ptx[k]; dy = dy1 + pty[k]; d = dx * dx + dy * dy;
        if (d < d1) { d2 = d1; d1 = d; best = k; } else if (d < d2) d2 = d;
        k = rb2 + wi; dx = bx + ptx[k]; dy = dy2 + pty[k]; d = dx * dx + dy * dy;
        if (d < d1) { d2 = d1; d1 = d; best = k; } else if (d < d2) d2 = d;
      }
      const p = y * N + x;
      f1[p] = Math.sqrt(d1); f2[p] = Math.sqrt(d2); id[p] = pid[best]; cell[p] = best;
    }
  }
  return { f1, f2, id, cell };
}

/**
 * Worley noise looked up through a domain warp (wu/wv fields, amp in UV units) so
 * cell edges meander like real fractures instead of straight segments.
 */
export function worleyWarped(N, cx, cy, seed, jitter, wu, wv, amp) {
  const n = cx * cy;
  const ptx = new Float32Array(n), pty = new Float32Array(n), pid = new Float32Array(n);
  for (let j = 0; j < cy; j++) for (let i = 0; i < cx; i++) {
    const k = j * cx + i;
    ptx[k] = 0.5 + (hash2(i, j, seed) - 0.5) * jitter; pty[k] = 0.5 + (hash2(i, j, seed + 77) - 0.5) * jitter; pid[k] = hash2(i, j, seed + 191);
  }
  const f1 = new Float32Array(N * N), f2 = new Float32Array(N * N), id = new Float32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const p = y * N + x;
    const u = (x / N + (wu[p] - 0.5) * amp) * cx, v = (y / N + (wv[p] - 0.5) * amp) * cy;
    const ci = Math.floor(u), cj = Math.floor(v);
    let d1 = 1e9, d2 = 1e9, best = 0;
    for (let dj = -1; dj <= 1; dj++) {
      const jj = cj + dj; const wj = ((jj % cy) + cy) % cy;
      for (let di = -1; di <= 1; di++) {
        const ii = ci + di; const k = wj * cx + (((ii % cx) + cx) % cx);
        const dx = ii + ptx[k] - u, dy = jj + pty[k] - v; const d = dx * dx + dy * dy;
        if (d < d1) { d2 = d1; d1 = d; best = k; } else if (d < d2) d2 = d;
      }
    }
    f1[p] = Math.sqrt(d1); f2[p] = Math.sqrt(d2); id[p] = pid[best];
  }
  return { f1, f2, id };
}

/** Separable wrap-around box blur (passes=2..3 approximates gaussian). */
export function blur(src, N, radius, passes = 2) {
  let a = Float32Array.from(src), b = new Float32Array(N * N);
  const r = Math.min(N / 2 - 1, Math.max(1, Math.round(radius))); const inv = 1 / (2 * r + 1); const m = N - 1;
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < N; y++) { // horizontal
      const row = y * N; let acc = 0;
      for (let k = -r; k <= r; k++) acc += a[row + (k & m)];
      for (let x = 0; x < N; x++) {
        b[row + x] = acc * inv;
        acc += a[row + ((x + r + 1) & m)] - a[row + ((x - r) & m)];
      }
    }
    for (let x = 0; x < N; x++) { // vertical
      let acc = 0;
      for (let k = -r; k <= r; k++) acc += b[(k & m) * N + x];
      for (let y = 0; y < N; y++) {
        a[y * N + x] = acc * inv;
        acc += b[((y + r + 1) & m) * N + x] - b[((y - r) & m) * N + x];
      }
    }
  }
  return a;
}

/** Bilinear wrap sample of a field at uv (0..1, any range). */
export function sample(f, N, u, v) {
  const x = fract(u) * N - 0.5, y = fract(v) * N - 0.5;
  const x0 = Math.floor(x), y0 = Math.floor(y), tx = x - x0, ty = y - y0;
  const xa = (x0 + N) % N, xb = (x0 + 1 + N) % N, ya = (y0 + N) % N, yb = (y0 + 1 + N) % N;
  const a = f[ya * N + xa], b = f[ya * N + xb], c = f[yb * N + xa], d = f[yb * N + xb];
  return lerp(lerp(a, b, tx), lerp(c, d, tx), ty);
}

// ------------------------------------------------------------------ drawing helpers
/** Stamp a soft round brush along a segment (pixel coords, wraps). mode 'max'|'set'|'add'. */
export function stampLine(f, N, x0, y0, x1, y1, radius, value, mode = 'max') {
  const len = Math.hypot(x1 - x0, y1 - y0); const steps = Math.max(1, Math.ceil(len / Math.max(0.5, radius * 0.5)));
  for (let s = 0; s <= steps; s++) {
    const t = s / steps; stampDisc(f, N, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, radius, typeof value === 'function' ? value(t) : value, mode);
  }
}
export function stampDisc(f, N, cx, cy, radius, value, mode = 'max') {
  const r = radius + 0.75; const xa = Math.floor(cx - r), xb = Math.ceil(cx + r), ya = Math.floor(cy - r), yb = Math.ceil(cy + r);
  for (let y = ya; y <= yb; y++) {
    const wy = ((y % N) + N) % N;
    for (let x = xa; x <= xb; x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      const cov = clamp01(radius + 0.5 - d); if (cov <= 0) continue;
      const p = wy * N + (((x % N) + N) % N); const v = value * cov;
      if (mode === 'max') { if (v > f[p]) f[p] = v; } else if (mode === 'add') f[p] += v; else f[p] = lerp(f[p], value, cov);
    }
  }
}

// 5x7 bitmap font for stencils, stamps and screen glyphs (row 0 = top, bit 4 = left).
const FONT = {
  A: [14, 17, 17, 31, 17, 17, 17], B: [30, 17, 17, 30, 17, 17, 30], C: [14, 17, 16, 16, 16, 17, 14],
  D: [28, 18, 17, 17, 17, 18, 28], E: [31, 16, 16, 30, 16, 16, 31], F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 23, 17, 17, 15], H: [17, 17, 17, 31, 17, 17, 17], I: [14, 4, 4, 4, 4, 4, 14],
  J: [7, 2, 2, 2, 2, 18, 12], K: [17, 18, 20, 24, 20, 18, 17], L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17], N: [17, 17, 25, 21, 19, 17, 17], O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16], Q: [14, 17, 17, 17, 21, 18, 13], R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30], T: [31, 4, 4, 4, 4, 4, 4], U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4], W: [17, 17, 17, 21, 21, 21, 10], X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 17, 10, 4, 4, 4], Z: [31, 1, 2, 4, 8, 16, 31],
  0: [14, 17, 19, 21, 25, 17, 14], 1: [4, 12, 4, 4, 4, 4, 14], 2: [14, 17, 1, 2, 4, 8, 31],
  3: [31, 2, 4, 2, 1, 17, 14], 4: [2, 6, 10, 18, 31, 2, 2], 5: [31, 16, 30, 1, 1, 17, 14],
  6: [6, 8, 16, 30, 17, 17, 14], 7: [31, 1, 2, 4, 8, 8, 8], 8: [14, 17, 17, 14, 17, 17, 14],
  9: [14, 17, 17, 15, 1, 2, 12], '-': [0, 0, 0, 31, 0, 0, 0], '.': [0, 0, 0, 0, 0, 12, 12],
  ':': [0, 12, 12, 0, 12, 12, 0], '/': [0, 1, 2, 4, 8, 16, 0], '%': [24, 25, 2, 4, 8, 19, 3],
  '>': [8, 4, 2, 1, 2, 4, 8], '[': [14, 8, 8, 8, 8, 8, 14], ']': [14, 2, 2, 2, 2, 2, 14],
  '+': [0, 4, 4, 31, 4, 4, 0], '#': [10, 10, 31, 10, 31, 10, 10], '=': [0, 0, 31, 0, 31, 0, 0], ' ': [0, 0, 0, 0, 0, 0, 0],
};
/** Width in pixels of text at a given pixel scale (6 columns per glyph incl. spacing). */
export const textWidth = (text, scale) => text.length * 6 * scale - scale;
/**
 * Draw text into a mask field. (x, yTop) are image coords with y down from the top of
 * the tile; rows are flipped into texture space. stencil=true adds stencil bridges.
 */
export function drawText(f, N, text, x, yTop, scale, value = 1, { stencil = false, sx = scale } = {}) {
  let cx = x;
  for (const ch of String(text).toUpperCase()) {
    const g = FONT[ch] || FONT[' '];
    for (let r = 0; r < 7; r++) {
      if (stencil && (r === 3) && (ch === 'O' || ch === '0' || ch === 'D' || ch === 'Q')) continue; // stencil bridge
      for (let c = 0; c < 5; c++) {
        if (!((g[r] >> (4 - c)) & 1)) continue;
        for (let yy = 0; yy < scale; yy++) for (let xx = 0; xx < sx; xx++) {
          const px = Math.floor(cx + c * sx + xx), py = Math.floor(yTop + r * scale + yy);
          const row = N - 1 - (((py % N) + N) % N);
          const p = row * N + (((px % N) + N) % N);
          if (value > f[p]) f[p] = value;
        }
      }
    }
    cx += 6 * sx;
  }
}

// ------------------------------------------------------------------ surface builder
/** Working surface: authoring channels as float arrays. */
function surface(N) {
  const n = N * N;
  return {
    N, r: new Float32Array(n), g: new Float32Array(n), b: new Float32Array(n),
    a: null, h: new Float32Array(n), rough: new Float32Array(n).fill(0.8), metal: new Float32Array(n),
    ao: new Float32Array(n).fill(1), wet: null, er: null, eg: null, eb: null,
  };
}
const tmp = [0, 0, 0];
function lerp3(o, a, b, t) { o[0] = a[0] + (b[0] - a[0]) * t; o[1] = a[1] + (b[1] - a[1]) * t; o[2] = a[2] + (b[2] - a[2]) * t; return o; }
function scale3(o, a, k) { o[0] = a[0] * k; o[1] = a[1] * k; o[2] = a[2] * k; return o; }
function setRGB(S, i, c, k = 1) { S.r[i] = c[0] * k; S.g[i] = c[1] * k; S.b[i] = c[2] * k; }
function mixRGB(S, i, c, t) { if (t <= 0) return; if (t > 1) t = 1; S.r[i] += (c[0] - S.r[i]) * t; S.g[i] += (c[1] - S.g[i]) * t; S.b[i] += (c[2] - S.b[i]) * t; }
function mulRGB(S, i, k) { S.r[i] *= k; S.g[i] *= k; S.b[i] *= k; }

const H_3a2617 = hex(0x3a2617);
const H_2c2a28 = hex(0x2c2a28);
const H_5d5f5e = hex(0x5d5f5e);
const H_24201b = hex(0x24201b);
const H_3d362c = hex(0x3d362c);
const H_b8b2a6 = hex(0xb8b2a6);
const H_8c877e = hex(0x8c877e);

const to8 = (v) => (v <= 0 ? 0 : v >= 1 ? 255 : (v * 255 + 0.5) | 0);

/**
 * Convert a working surface to packed texture data.
 * opts: normal (strength), cavity (AO strength from height), cavityRadius (px @1024),
 * bakeAO (fraction of AO multiplied into albedo), puddles (compute water pooling mask).
 */
function finalize(S, opts = {}) {
  const { N } = S; const n = N * N; const res = N / 1024;
  const strength = (opts.normal ?? 1) * 6;
  const H = S.h;
  // ambient occlusion from cavities (height below local average)
  if ((opts.cavity ?? 1) > 0) {
    const avg = blur(H, N, Math.max(1, (opts.cavityRadius ?? 6) * res), 2);
    const k = opts.cavity ?? 1;
    for (let i = 0; i < n; i++) S.ao[i] *= clamp01(1 - k * Math.max(0, avg[i] - H[i]) * 2.2);
  }
  const bake = opts.bakeAO ?? 0.45;
  const albedo = new Uint8Array(n * 4), normal = new Uint8Array(n * 4), orm = new Uint8Array(n * 4);
  // water pooling mask: low areas + broad low-frequency puddle zones
  let pool = null;
  if (opts.puddles) {
    const broad = fbm(N, 3, 3, 3, 0.5, 4242);
    const low = blur(H, N, 24 * res, 2);
    pool = new Float32Array(n);
    for (let i = 0; i < n; i++) pool[i] = clamp01((broad[i] - 0.5) * 2.4 + 0.42 + (low[i] - H[i]) * 3);
  }
  for (let y = 0; y < N; y++) {
    const ym = ((y - 1 + N) % N) * N, y0 = y * N, yp = ((y + 1) % N) * N;
    for (let x = 0; x < N; x++) {
      const xm = (x - 1 + N) % N, xp = (x + 1) % N; const i = y0 + x; const o = i * 4;
      const dx = (H[ym + xp] + 2 * H[y0 + xp] + H[yp + xp]) - (H[ym + xm] + 2 * H[y0 + xm] + H[yp + xm]);
      const dy = (H[yp + xm] + 2 * H[yp + x] + H[yp + xp]) - (H[ym + xm] + 2 * H[ym + x] + H[ym + xp]);
      let nx = -dx * strength * res * 0.125, ny = -dy * strength * res * 0.125, nz = 1;
      // keep per-pixel slope sane regardless of resolution
      const il = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz); nx *= il; ny *= il; nz *= il;
      normal[o] = to8(nx * 0.5 + 0.5); normal[o + 1] = to8(ny * 0.5 + 0.5); normal[o + 2] = to8(nz * 0.5 + 0.5); normal[o + 3] = 255;
      const ao = S.ao[i]; const ak = 1 - bake * (1 - ao);
      albedo[o] = to8(S.r[i] * ak); albedo[o + 1] = to8(S.g[i] * ak); albedo[o + 2] = to8(S.b[i] * ak);
      albedo[o + 3] = S.a ? to8(S.a[i]) : 255;
      orm[o] = to8(ao); orm[o + 1] = to8(S.rough[i]); orm[o + 2] = to8(S.metal[i]);
      orm[o + 3] = to8(pool ? pool[i] : (S.wet ? S.wet[i] : 0));
    }
  }
  const out = { size: N, albedo, normal, orm };
  if (S.er) {
    const em = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) { const o = i * 4; em[o] = to8(S.er[i]); em[o + 1] = to8(S.eg[i]); em[o + 2] = to8(S.eb[i]); em[o + 3] = 255; }
    out.emissive = em;
  }
  return out;
}

// ------------------------------------------------------------------ shared sub-patterns
/** Crack mask from cellular edges: thin, irregular, only where mask noise allows. */
function crackField(N, cells, seed, width, coverage) {
  const wu = fbm(N, 4, 4, 4, 0.55, seed + 3), wv = fbm(N, 4, 4, 4, 0.55, seed + 4);
  const w = worleyWarped(N, cells, cells, seed, 0.95, wu, wv, 1.4 / cells);
  const m = fbm(N, 3, 3, 4, 0.5, seed + 1);
  const wob = fbm(N, 16, 16, 3, 0.5, seed + 2);
  const out = new Float32Array(N * N);
  const pxw = cells / N; // cell units per pixel
  for (let i = 0; i < out.length; i++) {
    const e = w.f2[i] - w.f1[i];
    const wd = (width * (0.5 + wob[i] * 1.0)) * pxw;
    const line = 1 - ss(0, wd + pxw, e);
    // coverage fades along the edge so cracks end in tapering tails, not junction stars
    const cov = ss(1 - coverage, 1 - coverage + 0.12, m[i] + (wob[i] - 0.5) * 0.25);
    out[i] = line * cov * cov;
  }
  return out;
}

/** Plain/basket weave: per-pixel thread height and per-thread tone. */
function weave(N, threads, seed, { basket = 1, flat = 0 } = {}) {
  const h = new Float32Array(N * N), tone = new Float32Array(N * N), dir = new Float32Array(N * N);
  const T = threads;
  for (let y = 0; y < N; y++) {
    const fv = (y * T) / N; const j = Math.floor(fv); const ty = fv - j;
    for (let x = 0; x < N; x++) {
      const fu = (x * T) / N; const i = Math.floor(fu); const tx = fu - i;
      const over = (Math.floor(i / basket) + Math.floor(j / basket)) & 1;
      const i0 = y * N + x;
      // warp runs along v (profile across u), weft along u (profile across v)
      const pw = Math.sin(Math.PI * tx), pf = Math.sin(Math.PI * ty);
      const shapeW = flat ? Math.min(1, pw * (1 + flat * 3)) : pw, shapeF = flat ? Math.min(1, pf * (1 + flat * 3)) : pf;
      // along-thread arch: thread dips where it passes under
      const archW = 0.55 + 0.45 * Math.sin(Math.PI * ((ty + (j % basket)) / basket));
      const archF = 0.55 + 0.45 * Math.sin(Math.PI * ((tx + (i % basket)) / basket));
      if (over) { h[i0] = shapeW * archW; tone[i0] = hash2(i, 0, seed); dir[i0] = 0; } else { h[i0] = shapeF * archF; tone[i0] = hash2(0, j, seed + 5); dir[i0] = 1; }
    }
  }
  return { h, tone, dir };
}

/** Random scratches into a mask (seeded). */
function scratches(N, count, seed, { minLen = 0.02, maxLen = 0.15, width = 0.7, angle = null, spread = Math.PI } = {}) {
  const f = new Float32Array(N * N); const rnd = seededRandom(seed);
  for (let s = 0; s < count; s++) {
    const x = rnd() * N, y = rnd() * N; const len = lerp(minLen, maxLen, rnd() * rnd()) * N;
    const a = angle == null ? rnd() * TAU : angle + (rnd() - 0.5) * spread;
    const bend = (rnd() - 0.5) * 0.3; const w = width * (0.6 + rnd() * 0.8) * (N / 1024) + 0.25;
    let px = x, py = y, ang = a; const segs = 4;
    for (let k = 0; k < segs; k++) {
      const nx = px + Math.cos(ang) * len / segs, ny = py + Math.sin(ang) * len / segs;
      stampLine(f, N, px, py, nx, ny, w, 0.5 + rnd() * 0.5); px = nx; py = ny; ang += bend;
    }
  }
  return f;
}

// ------------------------------------------------------------------ recipes
// Each recipe: (N, params) -> finalize(...) output. Keep heavy fields few per recipe.

function concrete(N, p) {
  const seed = p.seed;
  const S = surface(N);
  const base = fbm(N, 4, 4, 6, 0.5, seed);
  const fine = fbm(N, 48, 48, 3, 0.55, seed + 1);
  const stain = fbm(N, 2, 2, 5, 0.55, seed + 2);
  const streak = fbm(N, 28, 2, 4, 0.5, seed + 3);
  const pores = worley(N, 72, 72, seed + 4, 1);
  const cracks = crackField(N, 5, seed + 5, 0.9, 0.45);
  const c0 = hex(p.base), cStain = hex(p.stain), cStreak = hex(p.streak), cRust = hex(0x6b3f24);
  const ties = [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]];
  const tieR = 0.0105, inv = 1 / N;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x; const u = x * inv, v = y * inv;
    const tone = (base[i] - 0.5) * 0.26 + (fine[i] - 0.5) * 0.16;
    setRGB(S, i, c0, 1 + tone);
    const st = ss(0.56, 0.78, stain[i]); mixRGB(S, i, cStain, st * 0.55);
    const sk = ss(0.6, 0.82, streak[i]) * ss(0.35, 0.6, base[i]); mixRGB(S, i, cStreak, sk * 0.35);
    // pores (only some cells have a void)
    const pid = pores.id[i]; let pore = 0;
    if (pid > 0.8) { const r = 0.08 + 0.6 * (pid - 0.8); pore = ss(r, r * 0.4, pores.f1[i]) * ss(0.35, 0.55, fine[i] + base[i] * 0.3); }
    // formwork tie holes + rust bleed below them
    let tie = 0, bleed = 0;
    for (const [tu, tv] of ties) {
      const du = u - tu, dv = v - tv; const d = Math.hypot(du, dv);
      tie = Math.max(tie, ss(tieR, tieR * 0.55, d));
      if (dv < 0 && dv > -0.09 && Math.abs(du) < 0.012) bleed = Math.max(bleed, (1 - Math.abs(du) / 0.012) * (1 + dv / 0.09) * ss(0.4, 0.7, streak[i]));
      const ring = ss(tieR * 2.2, tieR, d) * (1 - tie); mulRGB(S, i, 1 - ring * 0.08);
    }
    mixRGB(S, i, cRust, bleed * 0.45);
    // formwork panel seam (grout line between pours)
    const seam = Math.max(ss(0.0016, 0.0004, Math.min(u, 1 - u)), ss(0.0016, 0.0004, Math.min(v, 1 - v)));
    const cr = cracks[i];
    mulRGB(S, i, 1 - pore * 0.45 - cr * 0.5 - tie * 0.65 - seam * 0.25);
    S.h[i] = 0.5 + (base[i] - 0.5) * 0.12 + (fine[i] - 0.5) * 0.22 - pore * 0.5 - cr * 0.45 - tie * 0.9 - seam * 0.3;
    S.rough[i] = 0.9 + (fine[i] - 0.5) * 0.12 - st * 0.07 + pore * 0.05;
  }
  return finalize(S, { normal: 1.1, cavity: 1.2, puddles: true });
}

function brick(N, p) {
  const seed = p.seed; const S = surface(N);
  const COLS = 8, ROWS = 24;
  const n1 = fbm(N, 32, 32, 4, 0.55, seed);
  const n2 = fbm(N, 6, 6, 5, 0.5, seed + 1);
  const edgeN = fbm(N, 64, 64, 2, 0.5, seed + 2);
  const sooty = fbm(N, 3, 3, 4, 0.5, seed + 3);
  const pal = [0x8a4a36, 0x7b3f2e, 0x95553c, 0x6e3a2c, 0x9c6447, 0x834832].map(hex);
  const cMortar = hex(0x9b958a), cBurnt = hex(0x3e2a22), cEfflo = hex(0xd8d2c4), cChip = hex(0xa8735a);
  const mortar = 0.0028, inv = 1 / N;
  for (let y = 0; y < N; y++) {
    const fv = y * inv * ROWS; const row = Math.floor(fv); const ly = fv - row;
    for (let x = 0; x < N; x++) {
      const i = y * N + x;
      const off = (row & 1) ? 0.5 : 0;
      const fu = x * inv * COLS + off; const col = Math.floor(fu); const lx = fu - col;
      const bid = hash2(((col % COLS) + COLS) % COLS, row, seed);
      const dx = Math.min(lx, 1 - lx) / COLS, dy = Math.min(ly, 1 - ly) / ROWS;
      const edge = Math.min(dx, dy) + (edgeN[i] - 0.5) * 0.0026;
      const cc = pal[Math.floor(bid * pal.length)];
      const isM = edge < mortar;
      if (isM) {
        setRGB(S, i, cMortar, 0.9 + (n1[i] - 0.5) * 0.3);
        S.h[i] = 0.18 + (n1[i] - 0.5) * 0.1; S.rough[i] = 0.95;
      } else {
        const v = 0.92 + (n1[i] - 0.5) * 0.28 + (n2[i] - 0.5) * 0.12 + (hash2(col, row, seed + 3) - 0.5) * 0.1;
        setRGB(S, i, cc, v);
        if (bid < 0.07) mixRGB(S, i, cBurnt, 0.7);
        // chipped arris
        const chip = edge < mortar + 0.0035 && edgeN[i] > 0.62 ? 1 : 0;
        if (chip) mixRGB(S, i, cChip, 0.6);
        const bevel = ss(mortar, mortar + 0.0028, edge);
        S.h[i] = 0.45 + 0.4 * bevel + (n1[i] - 0.5) * 0.12 - chip * 0.25; S.rough[i] = 0.86 + (n1[i] - 0.5) * 0.1;
      }
      // efflorescence near joints, soot/grime overall
      const ef = ss(0.66, 0.82, n2[i]) * (1 - ss(mortar, mortar + 0.01, edge)) * 0.5;
      mixRGB(S, i, cEfflo, ef);
      mulRGB(S, i, 1 - ss(0.5, 0.85, sooty[i]) * 0.3);
    }
  }
  return finalize(S, { normal: 1.6, cavity: 1.4, puddles: true, cavityRadius: 4 });
}

function plaster(N, p) {
  const seed = p.seed; const S = surface(N);
  const mott = fbm(N, 4, 4, 6, 0.55, seed);
  const trowel = fbm(N, 3, 14, 4, 0.5, seed + 1);
  const fine = fbm(N, 64, 64, 2, 0.5, seed + 2);
  const chipN = fbm(N, 5, 5, 6, 0.55, seed + 3);
  const grime = fbm(N, 20, 2, 4, 0.5, seed + 4);
  const cracks = crackField(N, 4, seed + 5, 0.7, 0.4);
  const c0 = hex(p.base), cUnder = hex(p.under ?? 0x8c7e6a), cGrime = hex(0x6d6253);
  for (let i = 0; i < N * N; i++) {
    setRGB(S, i, c0, 1 + (mott[i] - 0.5) * 0.18 + (fine[i] - 0.5) * 0.06 + (trowel[i] - 0.5) * 0.06);
    mixRGB(S, i, cGrime, ss(0.6, 0.85, grime[i]) * 0.35);
    const chip = ss(0.705, 0.715, chipN[i]); const lip = ss(0.69, 0.705, chipN[i]) * (1 - chip);
    if (chip > 0) mixRGB(S, i, scale3(tmp, cUnder, 1 + (fine[i] - 0.5) * 0.4), chip);
    mulRGB(S, i, 1 - cracks[i] * 0.45 - lip * 0.08);
    S.h[i] = 0.6 + (trowel[i] - 0.5) * 0.18 + (fine[i] - 0.5) * 0.08 - chip * 0.4 - cracks[i] * 0.35 + (fine[i] - 0.5) * chip * 0.3;
    S.rough[i] = 0.88 + (fine[i] - 0.5) * 0.1 + chip * 0.05;
  }
  return finalize(S, { normal: 1.0, cavity: 1.0, puddles: true });
}

function metalBrushed(N, p) {
  const seed = p.seed; const S = surface(N);
  const brush = fbm(N, 2, 192, 3, 0.6, seed);
  const smudge = fbm(N, 4, 4, 5, 0.5, seed + 1);
  const scr = scratches(N, Math.round(70 * (N / 1024) + 40), seed + 2, { width: 0.5, maxLen: 0.12 });
  const c0 = hex(p.base ?? 0xaeb3b6);
  for (let i = 0; i < N * N; i++) {
    setRGB(S, i, c0, 0.95 + (brush[i] - 0.5) * 0.12 + (smudge[i] - 0.5) * 0.1 + scr[i] * 0.08);
    S.h[i] = (brush[i] - 0.5) * 0.08 - scr[i] * 0.15;
    S.rough[i] = 0.34 + (brush[i] - 0.5) * 0.14 + ss(0.55, 0.8, smudge[i]) * 0.14 - scr[i] * 0.08;
    S.metal[i] = 1;
  }
  return finalize(S, { normal: 0.6, cavity: 0, bakeAO: 0 });
}

function metalPainted(N, p) {
  const seed = p.seed; const S = surface(N);
  const wear = fbm(N, 8, 8, 6, 0.55, seed);
  const fade = fbm(N, 2, 2, 4, 0.5, seed + 1);
  const grime = fbm(N, 16, 3, 4, 0.5, seed + 2);
  const fine = fbm(N, 96, 96, 2, 0.5, seed + 3);
  const scr = scratches(N, Math.round(160 * (N / 1024) + 60), seed + 4, { width: 0.8, angle: 0.1, spread: 1.2 });
  const paint = hex(p.base ?? 0x4d5547), primer = hex(0x7a3b25), bare = hex(0xa3a7a9), rust = hex(0x5e3420), dirt = hex(0x3b352c);
  for (let i = 0; i < N * N; i++) {
    const w = wear[i] + (fine[i] - 0.5) * 0.08;
    const toPrimer = ss(0.68, 0.69, w), toBare = ss(0.74, 0.75, w);
    const sc = scr[i];
    setRGB(S, i, paint, 1 + (fade[i] - 0.5) * 0.25 + (fine[i] - 0.5) * 0.04);
    mixRGB(S, i, dirt, ss(0.55, 0.85, grime[i]) * 0.4);
    mixRGB(S, i, primer, Math.max(toPrimer, sc * 0.6));
    mixRGB(S, i, bare, Math.max(toBare, sc > 0.75 ? 1 : 0));
    if (toBare > 0.5 && fine[i] > 0.6) mixRGB(S, i, rust, 0.6);
    const m = Math.max(toBare, sc > 0.75 ? 1 : 0);
    S.metal[i] = m * (fine[i] > 0.6 ? 0.3 : 1);
    S.rough[i] = lerp(0.52 + (fade[i] - 0.5) * 0.15 + ss(0.55, 0.85, grime[i]) * 0.2, 0.38, m);
    S.h[i] = 0.6 - toPrimer * 0.15 - toBare * 0.1 - sc * 0.08 + (fine[i] - 0.5) * 0.03;
  }
  return finalize(S, { normal: 1.0, cavity: 0.6, puddles: true });
}

function rust(N, p) {
  const seed = p.seed; const S = surface(N);
  const a = fbm(N, 5, 5, 7, 0.58, seed);
  const b = fbm(N, 14, 14, 4, 0.55, seed + 1);
  const flakes = worley(N, 22, 22, seed + 2, 1);
  const pits = worley(N, 110, 110, seed + 3, 1);
  const pal = [hex(0x3a2216), hex(0x6e3519), hex(0x9a4f24), hex(0xb07a40), hex(0x4f4842)];
  for (let i = 0; i < N * N; i++) {
    const t = a[i];
    if (t < 0.45) lerp3(tmp, pal[0], pal[1], ss(0.25, 0.45, t)); else lerp3(tmp, pal[1], pal[2], ss(0.45, 0.7, t));
    setRGB(S, i, tmp, 0.9 + (b[i] - 0.5) * 0.4);
    mixRGB(S, i, pal[3], ss(0.68, 0.85, b[i]) * 0.5);
    const metalLeft = ss(0.7, 0.75, 1 - a[i]) * 0.8; mixRGB(S, i, pal[4], metalLeft);
    const flakeEdge = ss(0.08, 0.0, flakes.f2[i] - flakes.f1[i]);
    const pit = pits.id[i] > 0.6 ? ss(0.35, 0.1, pits.f1[i]) : 0;
    mulRGB(S, i, 1 - pit * 0.35 - flakeEdge * 0.3);
    S.h[i] = flakes.id[i] * 0.35 + (b[i] - 0.5) * 0.3 - flakeEdge * 0.2 - pit * 0.35;
    S.rough[i] = 0.88 + (b[i] - 0.5) * 0.12 - metalLeft * 0.3;
    S.metal[i] = metalLeft * 0.6;
  }
  return finalize(S, { normal: 1.3, cavity: 1.0, puddles: true });
}

function corrugated(N, p) {
  const seed = p.seed; const S = surface(N);
  const RIBS = 16;
  const spangle = worley(N, 36, 36, seed, 1);
  const streak = fbm(N, 48, 3, 4, 0.5, seed + 1);
  const patch = fbm(N, 3, 3, 5, 0.55, seed + 2);
  const fine = fbm(N, 64, 64, 2, 0.5, seed + 3);
  const zinc = hex(0x9ea3a3), white = hex(0xc9c8bf), rustC = hex(0x7a4325), rustD = hex(0x4a2c1c);
  const inv = 1 / N;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x; const u = x * inv, v = y * inv;
    const prof = 0.5 + 0.5 * Math.cos(TAU * RIBS * u); // 1 = crest
    setRGB(S, i, zinc, 0.88 + (spangle.id[i] - 0.5) * 0.12 + (fine[i] - 0.5) * 0.06);
    const wr = ss(0.6, 0.8, patch[i]) * 0.5; mixRGB(S, i, white, wr);
    const valley = 1 - prof;
    const rs = ss(0.55, 0.78, streak[i]) * (0.35 + 0.65 * valley) * ss(0.35, 0.6, patch[i]);
    const rp = ss(0.7, 0.8, 1 - patch[i]);
    mixRGB(S, i, rustC, Math.max(rs, rp));
    mixRGB(S, i, rustD, rp * ss(0.5, 0.8, fine[i]) * 0.6);
    // fixing screws on every second crest, two rows per tile
    let screw = 0;
    const rib = Math.round(u * RIBS); if (rib % 2 === 0) {
      for (const sv of [0.12, 0.62]) {
        const d = Math.hypot((u - rib / RIBS) * 1, v - sv) * N / 1024;
        screw = Math.max(screw, ss(0.0065, 0.004, d)); const halo = ss(0.02, 0.004, d) * (1 - screw);
        mixRGB(S, i, rustC, halo * 0.5);
      }
    }
    mixRGB(S, i, H_5d5f5e, screw);
    const rustAmt = Math.max(rs, rp);
    S.h[i] = prof * 1.0 + screw * 0.15 - rp * 0.03 + (fine[i] - 0.5) * 0.02;
    S.metal[i] = lerp(0.85, 0.1, rustAmt) * (1 - wr * 0.5);
    S.rough[i] = lerp(0.42 + (spangle.id[i] - 0.5) * 0.1, 0.85, Math.max(rustAmt, wr));
  }
  return finalize(S, { normal: 2.2, cavity: 0.3, puddles: false, bakeAO: 0.2 });
}

function asphalt(N, p) {
  const seed = p.seed; const S = surface(N);
  const agg = worley(N, 96, 96, seed, 1);
  const tone = fbm(N, 4, 4, 6, 0.55, seed + 1);
  const fine = fbm(N, 128, 128, 2, 0.5, seed + 2);
  const wornN = fbm(N, 6, 6, 4, 0.5, seed + 3);
  const oil = fbm(N, 3, 3, 5, 0.55, seed + 4);
  const cracks = crackField(N, 4, seed + 5, 1.1, 0.5);
  const alligator = crackField(N, 14, seed + 6, 0.8, 0.22);
  const binder = hex(p.base ?? 0x2d2d2f), cPatch = hex(0x1f1f21), cSeal = hex(0x121213), cDust = hex(0x6f6a60);
  const rnd = seededRandom(seed + 7); const patches = [];
  for (let k = 0; k < 2; k++) patches.push([rnd(), rnd(), 0.12 + rnd() * 0.22, 0.08 + rnd() * 0.18]);
  const inv = 1 / N;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x; const u = x * inv, v = y * inv;
    setRGB(S, i, binder, 1 + (tone[i] - 0.5) * 0.35 + (fine[i] - 0.5) * 0.25);
    // aggregate stones exposed where the binder wore away
    const sid = agg.id[i]; const r = 0.28 + sid * 0.22; const stone = ss(r, r * 0.7, agg.f1[i]) * ss(0.3, 0.6, wornN[i] + sid * 0.2);
    if (stone > 0) { const g = 0.28 + hash2(agg.cell[i], 3, seed) * 0.3; const warm = hash2(agg.cell[i], 9, seed) * 0.05; mixRGB(S, i, [g + warm, g + warm * 0.5, g - warm * 0.3], stone * 0.85); }
    // saw-cut patches of newer asphalt
    let inPatch = 0, patchEdge = 0;
    for (const [pu, pv, pw, ph] of patches) {
      const du = Math.abs(fract(u - pu + 0.5) - 0.5), dv = Math.abs(fract(v - pv + 0.5) - 0.5);
      if (du < pw / 2 && dv < ph / 2) { inPatch = 1; const e = Math.min(pw / 2 - du, ph / 2 - dv); patchEdge = Math.max(patchEdge, ss(0.003, 0.0, e)); }
    }
    if (inPatch) { mixRGB(S, i, cPatch, 0.75); }
    const crack = inPatch ? 0 : Math.max(cracks[i], alligator[i] * ss(0.55, 0.7, wornN[i]));
    const seal = inPatch ? 0 : ss(0.2, 0.6, cracks[i]) * ss(0.55, 0.65, oil[i]);
    mixRGB(S, i, cSeal, Math.max(crack * 0.9, seal * 0.9, patchEdge * 0.8));
    const oilS = ss(0.68, 0.8, oil[i]); mulRGB(S, i, 1 - oilS * 0.35);
    mixRGB(S, i, cDust, ss(0.62, 0.85, tone[i]) * 0.18);
    S.h[i] = 0.4 + stone * 0.35 * (inPatch ? 0.3 : 1) + (fine[i] - 0.5) * 0.25 - crack * 0.6 + seal * 0.1 + patchEdge * 0.15;
    S.rough[i] = 0.9 - stone * 0.08 - oilS * 0.4 - seal * 0.35 + (fine[i] - 0.5) * 0.06;
  }
  return finalize(S, { normal: 1.1, cavity: 1.2, puddles: true, cavityRadius: 5 });
}

function sand(N, p) {
  const seed = p.seed; const S = surface(N);
  const warp = fbm(N, 3, 3, 4, 0.5, seed);
  const amp = fbm(N, 2, 2, 3, 0.5, seed + 1);
  const dune = fbm(N, 2, 2, 4, 0.5, seed + 2);
  const fine = fbm(N, 96, 96, 2, 0.5, seed + 3);
  const base = hex(p.base ?? 0xc6a676), crest = hex(p.crest ?? 0xd9bf91), trough = hex(p.trough ?? 0xa98b5f);
  const inv = 1 / N;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x; const u = x * inv, v = y * inv;
    const ph = fract(u * 3 + v * 16 + warp[i] * 3.2);
    const rip = ph < 0.72 ? ss(0, 0.72, ph) : 1 - ss(0.72, 1, ph); // long stoss, steep lee
    const a = ss(0.25, 0.65, amp[i]);
    const h = rip * a;
    setRGB(S, i, base, 1 + (dune[i] - 0.5) * 0.12);
    mixRGB(S, i, crest, h * 0.5); mixRGB(S, i, trough, (1 - rip) * a * 0.35);
    const g = hash2(x, y, seed + 5);
    mulRGB(S, i, 0.94 + g * 0.12);
    if (g > 0.985 - (1 - rip) * a * 0.03) mixRGB(S, i, [0.25, 0.22, 0.2], 0.7); // heavy-mineral grains in troughs
    S.h[i] = h * 0.55 + (dune[i] - 0.5) * 0.6 + (fine[i] - 0.5) * 0.06 + g * 0.03;
    S.rough[i] = 0.93 + g * 0.05;
  }
  return finalize(S, { normal: 1.2, cavity: 0.4, puddles: false, bakeAO: 0.25 });
}

function dirt(N, p) {
  const seed = p.seed; const S = surface(N);
  const clump = fbm(N, 6, 6, 6, 0.55, seed);
  const tone = fbm(N, 3, 3, 4, 0.5, seed + 1);
  const peb = worley(N, 34, 34, seed + 2, 1);
  const fine = fbm(N, 96, 96, 2, 0.5, seed + 3);
  const cracks = crackField(N, 7, seed + 4, 0.9, 0.3);
  const c0 = hex(p.base ?? 0x5d4834), c1 = hex(p.alt ?? 0x75604a), cDamp = hex(0x3a2d21);
  for (let i = 0; i < N * N; i++) {
    setRGB(S, i, c0, 1 + (fine[i] - 0.5) * 0.25);
    mixRGB(S, i, c1, ss(0.45, 0.7, clump[i]) * 0.7);
    const damp = ss(0.6, 0.75, 1 - tone[i]); mixRGB(S, i, cDamp, damp * 0.5);
    const pid = peb.id[i]; let pb = 0;
    if (pid > 0.6) { const r = 0.14 + (pid - 0.6) * 0.5; const d = peb.f1[i] / r; if (d < 1) { pb = Math.sqrt(1 - d * d); const g = 0.28 + hash2(peb.cell[i], 1, seed) * 0.2; mixRGB(S, i, [g * 1.05, g * 0.95, g * 0.84], ss(0, 0.25, pb) * 0.8); } }
    mulRGB(S, i, 1 - cracks[i] * 0.4);
    S.h[i] = clump[i] * 0.5 + pb * 0.45 + (fine[i] - 0.5) * 0.15 - cracks[i] * 0.3;
    S.rough[i] = 0.94 - damp * 0.2 - pb * 0.15;
  }
  return finalize(S, { normal: 1.3, cavity: 1.0, puddles: true });
}

function snow(N, p) {
  const seed = p.seed; const S = surface(N);
  const sast = fbm(N, 2, 6, 6, 0.5, seed);
  const crust = fbm(N, 24, 24, 3, 0.5, seed + 1);
  const big = fbm(N, 2, 2, 3, 0.5, seed + 2);
  const white = hex(0xf2f5f8), shadow = hex(0xc4d1df), dirty = hex(0xb9b6ad);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x;
    const ridge = 1 - Math.abs(sast[i] * 2 - 1);
    const h = ridge * ridge * 0.6 + big[i] * 0.4 + (crust[i] - 0.5) * 0.12;
    setRGB(S, i, white);
    mixRGB(S, i, shadow, ss(0.55, 0.2, h) * 0.6);
    mixRGB(S, i, dirty, ss(0.72, 0.9, 1 - big[i]) * 0.25);
    const g = hash2(x, y, seed + 9);
    const sparkle = g > 0.9965 ? 1 : 0;
    S.h[i] = h + sparkle * 0.08 * (hash2(y, x, seed) - 0.3);
    S.rough[i] = sparkle ? 0.06 : 0.72 + (crust[i] - 0.5) * 0.15;
    if (sparkle) setRGB(S, i, [1, 1, 1]);
  }
  return finalize(S, { normal: 0.9, cavity: 0.5, bakeAO: 0.2 });
}

function rock(N, p) {
  const seed = p.seed; const S = surface(N);
  const warp = fbm(N, 3, 3, 4, 0.5, seed);
  const det = fbm(N, 8, 8, 6, 0.55, seed + 1);
  const frac = worleyWarped(N, 5, 5, seed + 2, 0.95, warp, det, 0.25);
  const fracMask = fbm(N, 3, 3, 3, 0.5, seed + 5);
  const lich = worley(N, 48, 48, seed + 3, 1);
  const lichM = fbm(N, 4, 4, 4, 0.5, seed + 4);
  const pal = [0x6c6862, 0x8a857c, 0x56524c, 0x7d6b56].map(hex);
  const cL1 = hex(0x9a9b62), cL2 = hex(0xa9ada0);
  const inv = 1 / N;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x; const v = y * inv;
    const strata = 0.5 + 0.5 * Math.sin(TAU * (v * 5 + warp[i] * 1.6));
    const ridged = 1 - Math.abs(det[i] * 2 - 1);
    const t = strata * 0.6 + det[i] * 0.4;
    if (t < 0.5) lerp3(tmp, pal[2], pal[0], t * 2); else lerp3(tmp, pal[0], pal[1], (t - 0.5) * 2);
    setRGB(S, i, tmp, 0.95 + (hash2(x, y, seed) - 0.5) * 0.08);
    mixRGB(S, i, pal[3], ss(0.6, 0.85, warp[i]) * 0.45);
    const fr = (1 - ss(0, 0.03 + det[i] * 0.03, frac.f2[i] - frac.f1[i])) * ss(0.38, 0.55, fracMask[i]);
    const lm = ss(0.62, 0.75, lichM[i]) * (lich.id[i] > 0.7 ? ss(0.4, 0.2, lich.f1[i]) : 0) * 0.7;
    mixRGB(S, i, lich.id[i] > 0.8 ? cL1 : cL2, lm * 0.8);
    mulRGB(S, i, 1 - fr * 0.55);
    S.h[i] = ridged * 0.45 + strata * 0.25 + frac.id[i] * 0.2 - fr * 0.6 + lm * 0.04;
    S.rough[i] = 0.84 + (det[i] - 0.5) * 0.12 - fr * 0.05;
  }
  return finalize(S, { normal: 1.8, cavity: 1.3, puddles: true, cavityRadius: 8 });
}

function grass(N, p) {
  const seed = p.seed; const S = surface(N);
  const dry = fbm(N, 3, 3, 4, 0.5, seed);
  const soilN = fbm(N, 32, 32, 3, 0.5, seed + 1);
  const soil = hex(0x3a3021);
  for (let i = 0; i < N * N; i++) { setRGB(S, i, soil, 0.8 + soilN[i] * 0.4); S.h[i] = 0; S.rough[i] = 0.95; }
  const greens = [0x4b6a2a, 0x5d7a32, 0x3d5824, 0x6b7f38, 0x55702e].map(hex);
  const drys = [0x8a8650, 0x9b8f5c, 0x7a7444].map(hex);
  const rnd = seededRandom(seed + 2);
  const count = Math.round(N * N / 9);
  const sc = N / 1024;
  for (let b = 0; b < count; b++) {
    const x0 = rnd() * N, y0 = rnd() * N;
    const d = dry[(Math.floor(y0) * N + Math.floor(x0)) % (N * N)];
    const pal = rnd() < ss(0.45, 0.75, d) ? drys : greens; const c = pal[Math.floor(rnd() * pal.length)];
    const ang = rnd() * TAU; const len = (10 + rnd() * 18) * sc + 2; const layer = rnd();
    const ex = Math.cos(ang), ey = Math.sin(ang); const steps = Math.ceil(len);
    const bright = 0.75 + rnd() * 0.4;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps; const px = Math.floor(x0 + ex * len * t + Math.sin(t * 3) * 1.5 * sc), py = Math.floor(y0 + ey * len * t);
      const i = (((py % N) + N) % N) * N + (((px % N) + N) % N);
      const hh = 0.2 + layer * 0.5 + t * 0.3;
      if (hh < S.h[i]) continue;
      S.h[i] = hh; setRGB(S, i, c, bright * (0.55 + 0.55 * t)); S.rough[i] = 0.7 + layer * 0.15;
      if (t < 0.5 && sc >= 1) { const j = (((py % N) + N) % N) * N + (((px + 1) % N + N) % N); if (hh >= S.h[j]) { S.h[j] = hh * 0.98; setRGB(S, j, c, bright * (0.5 + 0.5 * t)); } }
    }
  }
  return finalize(S, { normal: 1.2, cavity: 1.6, cavityRadius: 3, puddles: true, bakeAO: 0.55 });
}

function woodPlanks(N, p) {
  const seed = p.seed; const S = surface(N);
  const PLANKS = p.planks ?? 8;
  const grain = fbm(N, 2, 64, 4, 0.55, seed);
  const warp = fbm(N, 3, 12, 4, 0.5, seed + 1);
  const weather = fbm(N, 4, 4, 5, 0.5, seed + 2);
  const fine = fbm(N, 16, 256, 2, 0.5, seed + 3);
  const pal = (p.palette ?? [0x8a6a48, 0x6f5236, 0x9e7c55, 0x7d5d3d]).map(hex);
  const cGrey = hex(p.grey ?? 0x8a8378), cGap = hex(0x1d1510);
  const inv = 1 / N;
  for (let y = 0; y < N; y++) {
    const fv = y * inv * PLANKS; const pk = Math.floor(fv); const ly = fv - pk;
    const joint = hash2(pk, 0, seed + 4); // butt joint position along u
    for (let x = 0; x < N; x++) {
      const i = y * N + x; const u = x * inv;
      const seg = fract(u - joint) < 0.5 ? 0 : 1; const sid = hash2(pk, seg, seed + 5);
      const c = pal[Math.floor(sid * pal.length)];
      const rings = 0.5 + 0.5 * Math.sin(TAU * (ly * 3.5 + sid * 7 + warp[i] * 2.2 + grain[i] * 0.6) * 2);
      setRGB(S, i, c, 0.82 + rings * 0.22 + (fine[i] - 0.5) * 0.2);
      // knot
      const ku = fract(joint + 0.25 + sid * 0.4 + seg * 0.5), kv = 0.5;
      const du = (fract(u - ku + 0.5) - 0.5) * PLANKS * 0.35, dv = ly - kv;
      const kd = Math.hypot(du, dv);
      if (sid > 0.45) { const k = ss(0.16, 0.05, kd); mixRGB(S, i, H_3a2617, k * 0.85); mulRGB(S, i, 1 - ss(0.3, 0.12, kd) * 0.15 * Math.sin(kd * 60)); }
      mixRGB(S, i, cGrey, ss(0.5, 0.8, weather[i]) * 0.45);
      const gap = ss(0.035, 0.012, Math.min(ly, 1 - ly));
      const jd = Math.min(Math.abs(fract(u - joint + 0.5) - 0.5), Math.abs(fract(u - joint) - 0.5));
      const jgap = ss(0.0035, 0.0012, jd);
      // nails near joints
      const nail = Math.max(ss(0.006, 0.003, Math.hypot((fract(u - joint + 0.5) - 0.5 - 0.012), (ly - 0.3) / PLANKS)), ss(0.006, 0.003, Math.hypot((fract(u - joint + 0.5) - 0.5 - 0.012), (ly - 0.7) / PLANKS)));
      mixRGB(S, i, cGap, Math.max(gap, jgap) * 0.9); mixRGB(S, i, H_2c2a28, nail);
      S.h[i] = 0.6 + (fine[i] - 0.5) * 0.15 + (grain[i] - 0.5) * 0.15 - Math.max(gap, jgap) * 0.6 - nail * 0.1 + ly * (1 - ly) * 0.3;
      S.rough[i] = 0.72 + (fine[i] - 0.5) * 0.15 + ss(0.5, 0.8, weather[i]) * 0.12;
    }
  }
  return finalize(S, { normal: 1.3, cavity: 1.0, puddles: true });
}

function plywood(N, p) {
  const seed = p.seed; const S = surface(N);
  const warp = fbm(N, 2, 6, 5, 0.55, seed);
  const fine = fbm(N, 24, 192, 2, 0.5, seed + 1);
  const stain = fbm(N, 3, 3, 5, 0.55, seed + 2);
  const c0 = hex(0xc4a57a), c1 = hex(0xa98758), cPatch = hex(0xd2b88e), cWater = hex(0x8a6e4c), cInk = hex(0x2f3a4a);
  const ink = new Float32Array(N * N);
  const sc = Math.max(1, Math.round(N / 300));
  drawText(ink, N, 'EXT GRADE 18MM', Math.round(N * 0.12), Math.round(N * 0.3), sc);
  drawText(ink, N, 'GW-0381 PS1', Math.round(N * 0.12), Math.round(N * 0.3 + 10 * sc), sc);
  const inkN = fbm(N, 32, 32, 2, 0.5, seed + 3);
  const rnd = seededRandom(seed + 4); const patches = [];
  for (let k = 0; k < 4; k++) patches.push([rnd(), rnd(), 0.025 + rnd() * 0.015]);
  const inv = 1 / N;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x; const u = x * inv, v = y * inv;
    const half = u < 0.5 ? 0 : 1;
    const t = 0.5 + 0.5 * Math.sin(TAU * (u * 2 * 5 + warp[i] * 3.5 + half * 0.37));
    setRGB(S, i, c0, 1); mixRGB(S, i, c1, ss(0.6, 0.95, t) * 0.7); mulRGB(S, i, 0.95 + (fine[i] - 0.5) * 0.18);
    let ptch = 0, pEdge = 0;
    for (const [pu, pv, pr] of patches) { const du = (fract(u - pu + 0.5) - 0.5) / (pr * 0.45), dv = (fract(v - pv + 0.5) - 0.5) / pr; const d = Math.abs(du) + du * du * 0.4 + Math.abs(dv) * 0.3 + dv * dv; if (d < 1) { ptch = 1; pEdge = Math.max(pEdge, ss(0.85, 1, d)); } }
    mixRGB(S, i, cPatch, ptch * 0.6); mulRGB(S, i, 1 - pEdge * 0.35);
    mixRGB(S, i, cWater, ss(0.66, 0.8, stain[i]) * 0.4);
    mixRGB(S, i, cInk, ink[i] * ss(0.35, 0.55, inkN[i]) * 0.75);
    const seam = Math.max(ss(0.0018, 0.0006, Math.min(u, 1 - u)), ss(0.0018, 0.0006, Math.abs(u - 0.5)), ss(0.0018, 0.0006, Math.min(v, 1 - v)));
    // screws along the seams
    const sd = Math.min(Math.min(u, 1 - u), Math.abs(u - 0.5)); const sv = fract(v * 8);
    const screw = ss(0.0045, 0.0025, Math.hypot(sd - 0.012, (sv - 0.5) / 8));
    mixRGB(S, i, H_24201b, Math.max(seam, screw * 0.8));
    S.h[i] = 0.5 + (fine[i] - 0.5) * 0.12 + t * 0.04 - seam * 0.5 - screw * 0.2 - pEdge * 0.1;
    S.rough[i] = 0.78 + (fine[i] - 0.5) * 0.1;
  }
  return finalize(S, { normal: 0.9, cavity: 0.7, puddles: true });
}

/** Cloth base used by fabric, camo, uniforms, sandbag, tarp. */
function cloth(N, p, colorAt) {
  const seed = p.seed; const S = surface(N);
  const W = weave(N, p.threads ?? Math.round(N / 6), seed, { basket: p.basket ?? 1, flat: p.flat ?? 0 });
  const dirtN = fbm(N, 4, 4, 5, 0.55, seed + 1);
  const fuzz = fbm(N, 128, 128, 2, 0.5, seed + 2);
  const cDirt = hex(p.dirt ?? 0x4a4234);
  const inv = 1 / N;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x;
    const c = colorAt(x * inv, y * inv, i);
    const sh = 0.82 + W.h[i] * 0.2 + (W.tone[i] - 0.5) * (p.threadVar ?? 0.08) + (fuzz[i] - 0.5) * 0.06;
    setRGB(S, i, c, sh);
    mixRGB(S, i, cDirt, ss(0.58, 0.85, dirtN[i]) * (p.dirtAmt ?? 0.3));
    S.h[i] = W.h[i] * 0.6 + (fuzz[i] - 0.5) * 0.1;
    S.rough[i] = (p.rough ?? 0.9) + (fuzz[i] - 0.5) * 0.08 - W.h[i] * (p.sheen ?? 0.05);
  }
  return S;
}

function fabric(N, p) {
  const base = hex(p.base ?? 0x6b6656); const tone = fbm(N, 6, 6, 4, 0.5, p.seed + 9);
  const S = cloth(N, { ...p, threads: Math.round(N / 8) }, (u, v, i) => scale3(tmp, base, 0.92 + tone[i] * 0.16));
  return finalize(S, { normal: 0.9, cavity: 0.6, cavityRadius: 2, bakeAO: 0.3 });
}

function camoWoodland(N, p) {
  const seed = p.seed;
  const l1 = fbm(N, 3, 5, 5, 0.55, seed + 11), l2 = fbm(N, 4, 6, 5, 0.55, seed + 12), l3 = fbm(N, 5, 8, 4, 0.55, seed + 13);
  const edge = fbm(N, 48, 48, 2, 0.5, seed + 14);
  const [k, g, b, d] = [0x8b8462, 0x4c5835, 0x5a4530, 0x23231f].map(hex);
  const S = cloth(N, { ...p, threads: Math.round(N / 5), dirtAmt: 0.2 }, (u, v, i) => {
    const e = (edge[i] - 0.5) * 0.05;
    if (l3[i] + e > 0.66) return d;
    if (l2[i] + e > 0.56) return b;
    if (l1[i] + e > 0.5) return g;
    return k;
  });
  return finalize(S, { normal: 0.8, cavity: 0.5, cavityRadius: 2, bakeAO: 0.3 });
}

function camoDigital(N, p) {
  const seed = p.seed; const B = 48; // pixel blocks per tile
  const l1 = fbm(N, 2, 4, 5, 0.55, seed + 21), l2 = fbm(N, 3, 6, 4, 0.55, seed + 22), l3 = fbm(N, 4, 3, 4, 0.55, seed + 23);
  const [a, b, c, d] = [0x4f5458, 0x34383b, 0x5f5b52, 0x1c1d1f].map(hex);
  const q = (u, v) => { const bx = Math.floor(u * B), by = Math.floor(v * B); return (Math.floor((by + 0.5) / B * N) * N + Math.floor((bx + 0.5) / B * N)); };
  const S = cloth(N, { ...p, threads: Math.round(N / 5), dirtAmt: 0.15, dirt: 0x55524a }, (u, v) => {
    const j = q(u, v);
    if (l3[j] > 0.64) return d;
    if (l1[j] > 0.55) return b;
    if (l2[j] > 0.57) return c;
    return a;
  });
  return finalize(S, { normal: 0.8, cavity: 0.5, cavityRadius: 2, bakeAO: 0.3 });
}

function camoArid(N, p) {
  const seed = p.seed;
  const s1 = fbm(N, 2, 9, 5, 0.6, seed + 31), s2 = fbm(N, 3, 11, 5, 0.6, seed + 32), rag = fbm(N, 64, 16, 2, 0.5, seed + 33);
  const [tan, brn, olv] = [0xb39a6d, 0x7a5d3c, 0x6c6a46].map(hex);
  const S = cloth(N, { ...p, threads: Math.round(N / 4), dirtAmt: 0.25, dirt: 0x6a5a42 }, (u, v, i) => {
    const r = (rag[i] - 0.5) * 0.08;
    if (s1[i] + r > 0.6) return brn;
    if (s2[i] + r > 0.58) return olv;
    return tan;
  });
  return finalize(S, { normal: 0.8, cavity: 0.5, cavityRadius: 2, puddles: true, bakeAO: 0.3 });
}

function sandbag(N, p) {
  const base = hex(0xae9c74); const tone = fbm(N, 5, 5, 4, 0.5, p.seed + 9);
  const S = cloth(N, { ...p, threads: Math.round(N / 14), flat: 0.6, rough: 0.82, sheen: 0.12, threadVar: 0.12, dirtAmt: 0.45, dirt: 0x5b4c36 }, (u, v, i) => scale3(tmp, base, 0.9 + tone[i] * 0.2));
  return finalize(S, { normal: 1.2, cavity: 0.8, cavityRadius: 3, puddles: true, bakeAO: 0.35 });
}

function tarp(N, p) {
  const seed = p.seed;
  const crease = fbm(N, 3, 5, 5, 0.55, seed + 1); const fade = fbm(N, 2, 2, 4, 0.5, seed + 2);
  const base = hex(p.base ?? 0x4e5536); const inv = 1 / N; const GRID = 24;
  const S = cloth(N, { ...p, threads: Math.round(N / 4), rough: 0.62, sheen: 0.1, dirtAmt: 0.35 }, (u, v, i) => scale3(tmp, base, 0.92 + fade[i] * 0.18));
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x; const u = x * inv, v = y * inv;
    const gu = Math.abs(fract(u * GRID + 0.5) - 0.5), gv = Math.abs(fract(v * GRID + 0.5) - 0.5);
    const rip = Math.max(ss(0.06, 0.02, gu), ss(0.06, 0.02, gv));
    const cr = 1 - Math.abs(crease[i] * 2 - 1); const crL = Math.pow(cr, 10);
    S.h[i] = S.h[i] * 0.4 + rip * 0.3 + crL * 0.8 + crease[i] * 0.5;
    mulRGB(S, i, 1 - rip * 0.06 + crL * 0.12);
    S.rough[i] += crL * 0.15;
  }
  return finalize(S, { normal: 1.0, cavity: 0.6, puddles: true, bakeAO: 0.3 });
}

const CONTAINER_CODES = {
  container_red: ['GWKU 301847 2', '45G1', 'MAX GROSS 32500 KG', 'TARE 3850 KG', null],
  container_blue: ['TRSU 558204 6', '45G1', 'MAX GROSS 30480 KG', 'TARE 3740 KG', 'KESTREL'],
  container_green: ['MRDU 472915 0', '22G1', 'MAX GROSS 30480 KG', 'TARE 2210 KG', null],
  container_yellow: ['SKLU 209733 4', '45G1', 'MAX GROSS 32500 KG', 'TARE 3900 KG', 'ORMAZ LINES'],
};
function container(N, p) {
  const seed = p.seed; const S = surface(N); const RIBS = 22;
  const fade = fbm(N, 3, 2, 5, 0.55, seed);
  const streak = fbm(N, 64, 3, 4, 0.5, seed + 1);
  const wear = fbm(N, 12, 12, 5, 0.55, seed + 2);
  const dent = fbm(N, 6, 3, 3, 0.5, seed + 3);
  const fine = fbm(N, 96, 96, 2, 0.5, seed + 4);
  const paint = hex(p.base), light = p.textDark ? hex(0x1c1c1a) : hex(0xe6e3da);
  const faded = paint.map((c) => lerp(c, 0.72, 0.35)); const rustC = hex(0x6a3520), rustL = hex(0x9a5a2c), dirt = hex(0x4a4032);
  // stencils (image coords from tile top; container side sits in v 0..0.43 when UV
  // runs 6 m per repeat from the base, so text goes in the upper visible band)
  const text = new Float32Array(N * N);
  const codes = CONTAINER_CODES[p.name] || CONTAINER_CODES.container_red;
  const sc = Math.max(1, Math.round(N / 340)); const yTop = Math.round(N * 0.62);
  const cxr = Math.round(N * 0.95 - textWidth(codes[0], sc));
  drawText(text, N, codes[0], cxr, yTop, sc, 1, { stencil: true });
  drawText(text, N, codes[1], cxr, yTop + 10 * sc, sc, 1, { stencil: true });
  drawText(text, N, codes[2], Math.round(N * 0.05), Math.round(N * 0.88), Math.max(1, Math.round(sc * 0.7)), 0.9);
  drawText(text, N, codes[3], Math.round(N * 0.05), Math.round(N * 0.88) + 9 * Math.max(1, Math.round(sc * 0.7)), Math.max(1, Math.round(sc * 0.7)), 0.9);
  if (codes[4]) { const big = Math.max(1, Math.round(N / 130)); drawText(text, N, codes[4], Math.round(N * 0.04), Math.round(N * 0.66), big, 1, { stencil: true, sx: Math.round(big * 1.15) }); }
  const inv = 1 / N;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x; const u = x * inv, v = y * inv;
    const ph = fract(u * RIBS);
    // trapezoid profile: flat outer face, slanted webs, flat inner face
    const prof = ph < 0.12 ? ph / 0.12 : ph < 0.5 ? 1 : ph < 0.62 ? 1 - (ph - 0.5) / 0.12 : 0;
    const slope = (ph < 0.12 || (ph >= 0.5 && ph < 0.62)) ? 1 : 0;
    setRGB(S, i, paint, 1 + (fine[i] - 0.5) * 0.05);
    mixRGB(S, i, faded, ss(0.45, 0.8, fade[i]) * 0.8);
    const t = text[i] * ss(0.28, 0.42, wear[i] + (fine[i] - 0.5) * 0.3);
    mixRGB(S, i, light, t * 0.92);
    const chipT = ss(0.73, 0.75, wear[i] + slope * 0.08 + (fine[i] - 0.5) * 0.1);
    const rs = ss(0.6, 0.82, streak[i]) * ss(0.45, 0.65, wear[i]) * (0.4 + 0.6 * (1 - prof));
    mixRGB(S, i, rustC, Math.max(chipT, rs * 0.75));
    mixRGB(S, i, rustL, chipT * ss(0.5, 0.8, fine[i]) * 0.5);
    const grime = ss(0.09, 0.0, v) + ss(0.92, 1, v) * 0.5; mixRGB(S, i, dirt, grime * 0.55);
    S.h[i] = prof * 0.9 + (dent[i] - 0.5) * 0.25 - chipT * 0.04 + t * 0.01;
    S.rough[i] = 0.55 + ss(0.45, 0.8, fade[i]) * 0.2 + chipT * 0.25 + rs * 0.15 - t * 0.05;
    S.metal[i] = chipT * 0.2;
  }
  return finalize(S, { normal: 2.0, cavity: 0.5, puddles: false, bakeAO: 0.25 });
}

function gunMetal(N, p) {
  const seed = p.seed; const S = surface(N);
  const mott = fbm(N, 12, 12, 4, 0.55, seed); const fine = fbm(N, 192, 192, 2, 0.5, seed + 1);
  const scr = scratches(N, Math.round(40 * N / 1024 + 20), seed + 2, { width: 0.5, maxLen: 0.25, angle: 0, spread: 0.4 });
  const c0 = hex(p.base ?? 0x2c2e30), worn = hex(0x6e7275);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x; const g = hash2(x, y, seed);
    setRGB(S, i, c0, 0.92 + (mott[i] - 0.5) * 0.18 + (g - 0.5) * 0.1);
    mixRGB(S, i, worn, scr[i] * 0.6);
    S.h[i] = (fine[i] - 0.5) * 0.2 + g * 0.05 - scr[i] * 0.1;
    S.rough[i] = 0.46 + (mott[i] - 0.5) * 0.12 + (g - 0.5) * 0.08 - scr[i] * 0.12;
    S.metal[i] = 0.75 + scr[i] * 0.25;
  }
  return finalize(S, { normal: 0.6, cavity: 0, bakeAO: 0 });
}

function gunPolymer(N, p) {
  const seed = p.seed; const S = surface(N);
  const st = worley(N, 150, 150, seed, 1); const mott = fbm(N, 8, 8, 4, 0.5, seed + 1);
  const c0 = hex(p.base ?? 0x1e1f20);
  for (let i = 0; i < N * N; i++) {
    const bump = ss(0.55, 0.05, st.f1[i]) * (0.6 + st.id[i] * 0.4);
    setRGB(S, i, c0, 0.95 + bump * 0.12 + (mott[i] - 0.5) * 0.1);
    S.h[i] = bump * 0.5; S.rough[i] = 0.78 - bump * 0.12 + (mott[i] - 0.5) * 0.06;
  }
  return finalize(S, { normal: 1.4, cavity: 0.4, cavityRadius: 2, bakeAO: 0.2 });
}

function gunWood(N, p) {
  const seed = p.seed; const S = surface(N);
  const warp = fbm(N, 2, 8, 5, 0.55, seed); const curl = fbm(N, 24, 2, 3, 0.5, seed + 1);
  const fine = fbm(N, 8, 256, 2, 0.5, seed + 2); const dents = worley(N, 10, 10, seed + 3, 1);
  const dark = hex(0x3d2214), mid = hex(0x6a3b20), lite = hex(0x8a5530);
  const inv = 1 / N;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x; const v = y * inv;
    const r = 0.5 + 0.5 * Math.sin(TAU * (v * 14 + warp[i] * 2.0 + fine[i] * 0.3));
    setRGB(S, i, mid); mixRGB(S, i, dark, ss(0.5, 1.0, r) * 0.45); mixRGB(S, i, lite, ss(0.55, 0.8, curl[i]) * 0.35 * (1 - r));
    const pore = hash2(Math.floor(x / 6), y, seed) > 0.985 ? 1 : 0; mulRGB(S, i, 0.95 + (fine[i] - 0.5) * 0.15 - pore * 0.3);
    const dn = dents.id[i] > 0.8 ? ss(0.18, 0.05, dents.f1[i]) : 0;
    S.h[i] = (fine[i] - 0.5) * 0.15 + r * 0.05 - pore * 0.1 - dn * 0.2;
    S.rough[i] = 0.42 + (fine[i] - 0.5) * 0.1 + pore * 0.2 + dn * 0.1;
  }
  return finalize(S, { normal: 0.7, cavity: 0.3, bakeAO: 0.2 });
}

function skin(N, p) {
  const seed = p.seed; const S = surface(N);
  const mott = fbm(N, 6, 6, 5, 0.55, seed); const red = fbm(N, 3, 3, 4, 0.5, seed + 1);
  const pores = worley(N, 180, 180, seed + 2, 1); const fine = fbm(N, 64, 64, 3, 0.5, seed + 3);
  const c0 = hex(p.base ?? 0xa07a64), cRed = hex(0xae6a58), cDark = hex(0x8a6450);
  for (let i = 0; i < N * N; i++) {
    setRGB(S, i, c0, 1 + (fine[i] - 0.5) * 0.05);
    mixRGB(S, i, cRed, ss(0.5, 0.8, red[i]) * 0.35); mixRGB(S, i, cDark, ss(0.6, 0.85, mott[i]) * 0.3);
    const pore = pores.id[i] > 0.35 ? ss(0.3, 0.08, pores.f1[i]) : 0;
    mulRGB(S, i, 1 - pore * 0.06);
    S.h[i] = (fine[i] - 0.5) * 0.15 - pore * 0.2; S.rough[i] = 0.52 + (mott[i] - 0.5) * 0.12 + pore * 0.1;
  }
  return finalize(S, { normal: 0.35, cavity: 0.3, cavityRadius: 2, bakeAO: 0.1 });
}

function hazard(N, p) {
  const seed = p.seed; const S = surface(N);
  const wear = fbm(N, 8, 8, 5, 0.55, seed); const grime = fbm(N, 4, 4, 4, 0.5, seed + 1);
  const scr = scratches(N, Math.round(60 * N / 1024 + 30), seed + 2, { width: 0.7 });
  const yel = hex(0xd9a62a), blk = hex(0x1b1a18), bare = hex(0x6d6f70);
  S.er = new Float32Array(N * N); S.eg = new Float32Array(N * N); S.eb = new Float32Array(N * N);
  const inv = 1 / N;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x; const u = x * inv, v = y * inv;
    const s = fract((u + v) * 5); const stripe = ss(0.49, 0.5, s) - ss(0.99, 1.0, s) + ss(0.0, 0.01, s) - 1 + 1; // anti-aliased-ish
    const isY = s < 0.5 ? 1 : 0; void stripe;
    setRGB(S, i, isY ? yel : blk, 0.95 + (grime[i] - 0.5) * 0.12);
    const chip = Math.max(ss(0.72, 0.74, wear[i]), scr[i] > 0.6 ? 1 : 0);
    mixRGB(S, i, bare, chip); mixRGB(S, i, H_3d362c, ss(0.6, 0.85, grime[i]) * 0.35);
    const e = isY * (1 - chip) * (1 - ss(0.6, 0.85, grime[i]) * 0.4);
    S.er[i] = yel[0] * e; S.eg[i] = yel[1] * e; S.eb[i] = yel[2] * e;
    S.h[i] = 0.5 - chip * 0.15; S.rough[i] = 0.5 + chip * 0.1 + ss(0.6, 0.85, grime[i]) * 0.3; S.metal[i] = chip * 0.8;
  }
  return finalize(S, { normal: 0.8, cavity: 0.3, puddles: true });
}

const SCREEN_LINES = [
  'UPLINK      SECURE', 'NODE 07     ACTIVE', 'GRID 38S MB 4412 9180', 'TRK 0412    HDG 271',
  'PWR BUS A   NOMINAL', 'PWR BUS B   NOMINAL', 'COOLANT     61C', 'RELAY LNT-7 ACK',
  'QUEUE       14/64', 'SYNC        00:02:17', 'AUTH        LEVEL 3', '>  AWAIT HANDSHAKE',
];
function screen(N, p) {
  const seed = p.seed; const S = surface(N);
  const fg = hex(p.fg ?? 0xd8a24a), fg2 = hex(p.fg2 ?? 0x7fb8a0), bg = hex(0x06090a);
  const txt = new Float32Array(N * N), gfx = new Float32Array(N * N), inv2 = new Float32Array(N * N);
  const sc = Math.max(1, Math.round(N / 300)); const lh = 10 * sc; const m = Math.round(N * 0.04);
  // header bar (inverted)
  for (let y = m; y < m + lh + 2 * sc; y++) for (let x = m; x < N - m; x++) inv2[(N - 1 - y) * N + x] = 1;
  const head = new Float32Array(N * N); drawText(head, N, 'MERIDIAN C2 // TACNET', m + 3 * sc, m + 2 * sc, sc);
  drawText(head, N, 'CH 4', N - m - textWidth('CH 4', sc) - 3 * sc, m + 2 * sc, sc);
  let ty = m + lh * 2;
  for (const line of SCREEN_LINES) { if (ty > N - m - lh * 2) break; drawText(txt, N, line, m, ty, sc); ty += lh; }
  // radar scope (right half): rings, sweep, blips
  const cx = N * 0.74, cy = N * 0.42, R = N * 0.19;
  const rnd = seededRandom(seed + 3);
  const blips = Array.from({ length: 6 }, () => [rnd() * TAU, 0.2 + rnd() * 0.75]);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const iy = N - 1 - y; const dx = x - cx, dy = iy - cy; const d = Math.hypot(dx, dy) / R;
    if (d > 1.02) continue;
    const i = y * N + x; let g = 0;
    for (const rr of [0.33, 0.66, 1]) g = Math.max(g, 1 - ss(0, 2.2 / R * 1.2, Math.abs(d - rr)));
    g = Math.max(g, (1 - ss(0, 1.4 / R, Math.abs(dx) / R)) * 0.5, (1 - ss(0, 1.4 / R, Math.abs(dy) / R)) * 0.5);
    const a = Math.atan2(dy, dx); const sw = fract((a - 0.9) / TAU);
    if (d < 1) g = Math.max(g, Math.pow(1 - sw, 6) * 0.55);
    for (const [ba, bd] of blips) { const bx = Math.cos(ba) * bd, by = Math.sin(ba) * bd; const bdist = Math.hypot(dx / R - bx, dy / R - by); g = Math.max(g, ss(0.035, 0.015, bdist)); }
    gfx[i] = g;
  }
  // bar graph + waveform (bottom band)
  const by0 = Math.round(N * 0.72), bh = Math.round(N * 0.18);
  for (let k = 0; k < 12; k++) {
    const hgt = Math.round(bh * (0.25 + 0.7 * hash2(k, 1, seed))); const x0 = Math.round(N * 0.56 + k * N * 0.032);
    for (let y = by0 + bh - hgt; y < by0 + bh; y++) for (let x = x0; x < x0 + N * 0.022; x++) gfx[(N - 1 - y) * N + Math.floor(x)] = 0.8;
  }
  let prevY = null;
  for (let x = m; x < N * 0.5; x++) {
    const t = (x - m) / (N * 0.5 - m); const wy = by0 + bh * 0.5 + Math.sin(t * 34) * bh * 0.18 * (0.6 + 0.4 * Math.sin(t * 7)) + (hash2(x, 2, seed) - 0.5) * bh * 0.08;
    if (prevY != null) stampLine(gfx, N, x - 1, N - 1 - prevY, x, N - 1 - wy, 0.8 * sc, 0.9);
    prevY = wy;
  }
  S.er = new Float32Array(N * N); S.eg = new Float32Array(N * N); S.eb = new Float32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x; const scan = ((N - 1 - y) % (2 * sc)) < sc ? 1 : 0.72;
    let r = bg[0], g = bg[1], b = bg[2];
    const t = txt[i], gr = gfx[i], hb = inv2[i] * (1 - head[i]);
    r += fg[0] * t + fg2[0] * gr + fg[0] * hb * 0.85; g += fg[1] * t + fg2[1] * gr + fg[1] * hb * 0.85; b += fg[2] * t + fg2[2] * gr + fg[2] * hb * 0.85;
    const vig = 1 - 0.35 * Math.pow(Math.hypot(x / N - 0.5, y / N - 0.5) * 1.5, 2);
    S.er[i] = r * scan * vig; S.eg[i] = g * scan * vig; S.eb[i] = b * scan * vig;
    setRGB(S, i, [0.02, 0.025, 0.028]); S.h[i] = 0; S.rough[i] = 0.18;
  }
  return finalize(S, { normal: 0, cavity: 0, bakeAO: 0 });
}

function lightPanel(N, p) {
  const S = surface(N); const C = 32; const inv = 1 / N;
  S.er = new Float32Array(N * N); S.eg = new Float32Array(N * N); S.eb = new Float32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x; const fu = fract(x * inv * C), fv = fract(y * inv * C);
    const pyr = 1 - Math.max(Math.abs(fu - 0.5), Math.abs(fv - 0.5)) * 2;
    const e = 0.82 + pyr * 0.18;
    setRGB(S, i, [0.92, 0.91, 0.88]); S.er[i] = e; S.eg[i] = e * 0.97; S.eb[i] = e * 0.92;
    S.h[i] = pyr * 0.3; S.rough[i] = 0.35;
  }
  return finalize(S, { normal: 0.5, cavity: 0, bakeAO: 0 });
}

function water(N, p) {
  const seed = p.seed; const S = surface(N);
  const ripple = fbm(N, 16, 16, 4, 0.5, seed);
  const waves = [[3, 1, 1], [-2, 3, 0.8], [5, -2, 0.45], [1, 6, 0.35], [-7, 4, 0.22], [9, 5, 0.15], [-4, -11, 0.1]];
  const ph = waves.map((_, k) => hash2(k, 3, seed) * TAU);
  const inv = 1 / N; const c0 = hex(p.base ?? 0x123038);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x; const u = x * inv, v = y * inv;
    let h = 0; for (let k = 0; k < waves.length; k++) { const [a, b, amp] = waves[k]; h += amp * Math.sin(TAU * (a * u + b * v) + ph[k]); }
    S.h[i] = h * 0.06 + (ripple[i] - 0.5) * 0.12;
    setRGB(S, i, c0, 0.95 + (ripple[i] - 0.5) * 0.1); S.rough[i] = 0.05 + (ripple[i] - 0.5) * 0.03;
  }
  return finalize(S, { normal: 1.0, cavity: 0, bakeAO: 0 });
}

function tile(N, p) {
  const seed = p.seed; const S = surface(N); const T = 4; const grout = 0.006;
  const wav = fbm(N, 4, 4, 3, 0.5, seed); const dirtN = fbm(N, 3, 3, 5, 0.55, seed + 1);
  const fine = fbm(N, 64, 64, 2, 0.5, seed + 2); const crack = crackField(N, 3, seed + 3, 0.6, 1);
  const c0 = hex(p.base ?? 0xd6d1c4), cG = hex(p.grout ?? 0x8a857b), cDirt = hex(0x5f574b);
  const inv = 1 / N;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x; const fu = x * inv * T, fv = y * inv * T; const tx = Math.floor(fu), tyy = Math.floor(fv);
    const lx = fu - tx, ly = fv - tyy; const e = Math.min(lx, 1 - lx, ly, 1 - ly) / T;
    const tid = hash2(tx, tyy, seed);
    const isG = e < grout / 2;
    if (isG) { setRGB(S, i, cG, 0.85 + (fine[i] - 0.5) * 0.3); mixRGB(S, i, cDirt, ss(0.4, 0.8, dirtN[i]) * 0.6); S.h[i] = 0.1; S.rough[i] = 0.92; continue; }
    setRGB(S, i, c0, 0.97 + (tid - 0.5) * 0.06 + (wav[i] - 0.5) * 0.03);
    const cracked = tid > 0.9 ? crack[i] : 0;
    const chip = tid < 0.06 && lx < 0.12 && ly < 0.12 && (lx + ly) < 0.12 + (fine[i] - 0.5) * 0.04 ? 1 : 0;
    mulRGB(S, i, 1 - cracked * 0.5); mixRGB(S, i, H_b8b2a6, chip);
    mixRGB(S, i, cDirt, ss(0.62, 0.9, dirtN[i]) * 0.2);
    const bev = ss(grout / 2, grout / 2 + 0.004, e);
    S.h[i] = 0.3 + bev * 0.5 + (wav[i] - 0.5) * 0.05 - cracked * 0.3 - chip * 0.3;
    S.rough[i] = chip ? 0.8 : 0.14 + (fine[i] - 0.5) * 0.05 + ss(0.62, 0.9, dirtN[i]) * 0.3 + cracked * 0.4;
  }
  return finalize(S, { normal: 1.2, cavity: 0.8, cavityRadius: 3 });
}

function carpet(N, p) {
  const seed = p.seed; const S = surface(N);
  const wearN = fbm(N, 3, 3, 4, 0.5, seed); const stain = fbm(N, 4, 4, 5, 0.55, seed + 1); const tuft = fbm(N, 160, 160, 2, 0.5, seed + 2);
  const c0 = hex(p.base ?? 0x3a4049), c1 = hex(p.alt ?? 0x4a505a), cStain = hex(0x2c2a26);
  const inv = 1 / N; const P = 16;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x; const fu = fract(x * inv * P), fv = fract(y * inv * P);
    const dia = Math.abs(fu - 0.5) + Math.abs(fv - 0.5) < 0.18 ? 1 : 0;
    const g = hash2(x, y, seed + 4);
    setRGB(S, i, dia ? c1 : c0, 0.85 + g * 0.25 + (tuft[i] - 0.5) * 0.2);
    const worn = ss(0.55, 0.8, wearN[i]); mulRGB(S, i, 1 + worn * 0.12); mixRGB(S, i, cStain, ss(0.7, 0.82, stain[i]) * 0.45);
    S.h[i] = g * 0.25 + tuft[i] * 0.4 - worn * 0.1; S.rough[i] = 0.97;
  }
  return finalize(S, { normal: 0.8, cavity: 0.6, cavityRadius: 2, bakeAO: 0.3 });
}

function marble(N, p) {
  const seed = p.seed; const S = surface(N); const T = 2;
  const w1 = fbm(N, 3, 3, 6, 0.55, seed), w2 = fbm(N, 5, 5, 5, 0.55, seed + 1), cloud = fbm(N, 4, 4, 5, 0.5, seed + 2);
  const c0 = hex(p.base ?? 0xe6e2da), cV = hex(0x77726c), cG = hex(0xb4a07a), cCloud = hex(0xc9c6c0);
  const inv = 1 / N;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x; const fu = x * inv * T, fv = y * inv * T; const sx = Math.floor(fu), sy = Math.floor(fv); const lx = fu - sx, ly = fv - sy;
    const sid = hash2(sx, sy, seed); const ang = sid * Math.PI; const ca = Math.cos(ang), sa = Math.sin(ang);
    const t = (lx * ca + ly * sa) * 3 + w1[i] * 2.6 + sid * 5;
    const rv = 1 - Math.abs(Math.sin(t * Math.PI));
    const vein = Math.pow(rv, 22) * 0.85 + Math.pow(rv, 5) * 0.22;
    const t2 = (lx * sa - ly * ca) * 5 + w2[i] * 3;
    const vein2 = Math.pow(1 - Math.abs(Math.sin(t2 * Math.PI)), 28) * 0.6;
    setRGB(S, i, c0); mixRGB(S, i, cCloud, ss(0.45, 0.75, cloud[i]) * 0.5);
    mixRGB(S, i, cV, vein * 0.7); mixRGB(S, i, cG, vein2 * 0.6);
    const e = Math.min(lx, 1 - lx, ly, 1 - ly) / T; const seam = ss(0.0012, 0.0004, e);
    mixRGB(S, i, H_8c877e, seam);
    S.h[i] = 0.5 - seam * 0.5 - vein * 0.02; S.rough[i] = 0.1 + vein * 0.08 + seam * 0.6 + (cloud[i] - 0.5) * 0.04;
  }
  return finalize(S, { normal: 0.5, cavity: 0.3, bakeAO: 0.1 });
}

function glass(N, p) {
  const seed = p.seed; const S = surface(N); S.a = new Float32Array(N * N);
  const dust = fbm(N, 3, 3, 5, 0.55, seed); const smear = fbm(N, 6, 18, 4, 0.5, seed + 1); const spots = worley(N, 24, 24, seed + 2, 1);
  const c0 = hex(0x9fb2b4), cDust = hex(0x8d8578);
  for (let i = 0; i < N * N; i++) {
    const d = ss(0.5, 0.85, dust[i]); const sm = ss(0.6, 0.8, smear[i]) * 0.5; const sp = spots.id[i] > 0.85 ? ss(0.25, 0.08, spots.f1[i]) : 0;
    setRGB(S, i, c0); mixRGB(S, i, cDust, Math.max(d, sp) * 0.8);
    S.a[i] = 0.16 + d * 0.35 + sp * 0.3 + sm * 0.08;
    S.rough[i] = 0.04 + d * 0.35 + sm * 0.12 + sp * 0.3; S.h[i] = sm * 0.05;
  }
  return finalize(S, { normal: 0.2, cavity: 0, bakeAO: 0 });
}

function diamondPlate(N, p) {
  const seed = p.seed; const S = surface(N); const C = 16;
  const wear = fbm(N, 6, 6, 5, 0.55, seed); const grime = fbm(N, 4, 4, 4, 0.5, seed + 1);
  const c0 = hex(0x8d9295), cDirt = hex(0x3c3830), cRust = hex(0x6a3a22);
  const inv = 1 / N;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x; const fu = x * inv * C, fv = y * inv * C; const cx = Math.floor(fu), cy = Math.floor(fv);
    let lx = fu - cx - 0.5, ly = fv - cy - 0.5; const flip = (cx + cy) & 1;
    // raised lozenges alternating orientation
    const ax = flip ? lx + ly : lx - ly, ay = flip ? lx - ly : lx + ly;
    const d = Math.pow(Math.abs(ax) / 0.55, 2) + Math.pow(Math.abs(ay) / 0.14, 2);
    const boss = ss(1, 0.6, d);
    setRGB(S, i, c0, 0.9 + boss * 0.1 + (wear[i] - 0.5) * 0.1);
    const dirt = ss(0.5, 0.8, grime[i]) * (1 - boss); mixRGB(S, i, cDirt, dirt * 0.7); mixRGB(S, i, cRust, ss(0.75, 0.85, 1 - wear[i]) * (1 - boss) * 0.6);
    S.h[i] = boss * 0.8; S.metal[i] = 0.95 - dirt * 0.6; S.rough[i] = 0.42 - boss * 0.12 + dirt * 0.4;
  }
  return finalize(S, { normal: 1.6, cavity: 0.4, puddles: true });
}

function cobble(N, p) {
  const seed = p.seed; const S = surface(N);
  const w = worley(N, 10, 10, seed, 0.75); const det = fbm(N, 24, 24, 4, 0.55, seed + 1); const moss = fbm(N, 5, 5, 4, 0.5, seed + 2);
  const cJ = hex(0x4a4238), cMoss = hex(0x4d5530);
  for (let i = 0; i < N * N; i++) {
    const e = w.f2[i] - w.f1[i]; const stone = ss(0.05, 0.16, e); const g = 0.4 + w.id[i] * 0.22;
    setRGB(S, i, [g * 1.04, g, g * 0.94], 0.9 + (det[i] - 0.5) * 0.3);
    mixRGB(S, i, cJ, 1 - stone); mixRGB(S, i, cMoss, (1 - stone) * ss(0.55, 0.75, moss[i]) * 0.7);
    S.h[i] = Math.sqrt(stone) * 0.8 + (det[i] - 0.5) * 0.15; S.rough[i] = 0.78 + (det[i] - 0.5) * 0.12 + (1 - stone) * 0.15;
  }
  return finalize(S, { normal: 1.8, cavity: 1.2, puddles: true });
}

function gravel(N, p) {
  const seed = p.seed; const S = surface(N);
  const w = worley(N, 56, 56, seed, 1); const w2 = worley(N, 120, 120, seed + 1, 1); const tone = fbm(N, 4, 4, 4, 0.5, seed + 2);
  for (let i = 0; i < N * N; i++) {
    const s1 = ss(0.08, 0.3, w.f2[i] - w.f1[i]); const s2 = ss(0.08, 0.3, w2.f2[i] - w2.f1[i]);
    const big = s1 > 0.05; const g = 0.36 + (big ? w.id[i] : w2.id[i]) * 0.28;
    setRGB(S, i, [g * 1.02, g, g * 0.95], 0.85 + (tone[i] - 0.5) * 0.2);
    mulRGB(S, i, 0.55 + 0.45 * Math.max(s1, s2 * 0.7));
    S.h[i] = Math.max(Math.sqrt(s1) * 0.8, Math.sqrt(s2) * 0.45); S.rough[i] = 0.86;
  }
  return finalize(S, { normal: 1.5, cavity: 1.2, cavityRadius: 3, puddles: true });
}

function ceilingTile(N, p) {
  const seed = p.seed; const S = surface(N); const T = 2;
  const fiss = worley(N, 80, 80, seed, 1); const stain = fbm(N, 3, 3, 5, 0.55, seed + 1);
  const c0 = hex(0xd9d6cc), cGrid = hex(0xbfbcb4), cStain = hex(0xa4927a);
  const inv = 1 / N;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x; const lx = fract(x * inv * T), ly = fract(y * inv * T); const e = Math.min(lx, 1 - lx, ly, 1 - ly) / T;
    const grid = ss(0.0075, 0.006, e);
    const fis = fiss.id[i] > 0.5 ? ss(0.22, 0.08, fiss.f1[i]) : 0;
    setRGB(S, i, c0, 1 - fis * 0.15); mixRGB(S, i, cStain, ss(0.68, 0.82, stain[i]) * 0.5 * (1 - grid)); mixRGB(S, i, cGrid, grid);
    S.h[i] = 0.6 - fis * 0.2 - ss(0.011, 0.0075, e) * 0.3 + grid * 0.35; S.rough[i] = grid ? 0.5 : 0.95; S.metal[i] = grid * 0.6;
  }
  return finalize(S, { normal: 0.9, cavity: 0.6, cavityRadius: 3 });
}

// ------------------------------------------------------------------ registry
/** recipe name -> [generator, params]. Params may include base colours and seed. */
export const RECIPES = {
  concrete: [concrete, { seed: 101, base: 0x8b8984, stain: 0x6b6152, streak: 0x5f5d58 }],
  concrete_dark: [concrete, { seed: 113, base: 0x5c5b58, stain: 0x3f3a33, streak: 0x34332f }],
  brick: [brick, { seed: 127 }],
  plaster: [plaster, { seed: 131, base: 0xcfc5b2, under: 0x8e7f68 }],
  metal: [metalBrushed, { seed: 137 }],
  metal_painted: [metalPainted, { seed: 139, base: 0x4d5547 }],
  rust: [rust, { seed: 149 }],
  corrugated: [corrugated, { seed: 151 }],
  asphalt: [asphalt, { seed: 157 }],
  sand: [sand, { seed: 163 }],
  dirt: [dirt, { seed: 167 }],
  snow: [snow, { seed: 173 }],
  rock: [rock, { seed: 179 }],
  grass: [grass, { seed: 181 }],
  wood: [woodPlanks, { seed: 191 }],
  plywood: [plywood, { seed: 193 }],
  glass: [glass, { seed: 197 }],
  fabric: [fabric, { seed: 199 }],
  camo: [camoArid, { seed: 211 }],
  sandbag: [sandbag, { seed: 223 }],
  tarp: [tarp, { seed: 227 }],
  container_red: [container, { seed: 229, base: 0x8a2c22, name: 'container_red' }],
  container_blue: [container, { seed: 233, base: 0x2b4e74, name: 'container_blue' }],
  container_green: [container, { seed: 239, base: 0x3d5a3a, name: 'container_green' }],
  container_yellow: [container, { seed: 241, base: 0xbf9230, name: 'container_yellow', textDark: true }],
  gun_metal: [gunMetal, { seed: 251 }],
  gun_polymer: [gunPolymer, { seed: 257 }],
  gun_wood: [gunWood, { seed: 263 }],
  skin: [skin, { seed: 269 }],
  uniform_enemy: [camoDigital, { seed: 271 }],
  uniform_player: [camoWoodland, { seed: 277 }],
  emissive_warning: [hazard, { seed: 281 }],
  emissive_screen: [screen, { seed: 283 }],
  emissive_light: [lightPanel, { seed: 293 }],
  water: [water, { seed: 307 }],
  tile: [tile, { seed: 311 }],
  carpet: [carpet, { seed: 313 }],
  marble: [marble, { seed: 317 }],
  // extras (not in the contractual list, available to level/prop art)
  diamond_plate: [diamondPlate, { seed: 331 }],
  cobblestone: [cobble, { seed: 337 }],
  gravel: [gravel, { seed: 347 }],
  ceiling_tile: [ceilingTile, { seed: 349 }],
  wood_dark: [woodPlanks, { seed: 353, palette: [0x5a4129, 0x4a3420, 0x634a30, 0x52391f], grey: 0x5d5850 }],
  metal_painted_grey: [metalPainted, { seed: 359, base: 0x5b5f61 }],
  plaster_white: [plaster, { seed: 367, base: 0xdedad0, under: 0x9a9182 }],
  tarp_blue: [tarp, { seed: 373, base: 0x2f5378 }],
};

/** Generate packed texture data for a recipe at size N (power of two). */
export function generateTextureSet(name, size = 1024) {
  const r = RECIPES[name];
  if (!r) throw new Error(`[textures] unknown recipe "${name}"`);
  const [fn, params] = r;
  return fn(size, { ...params });
}

// ------------------------------------------------------------------ worker entry
// materials.js may run this module as a module Worker so full-resolution synthesis
// never blocks the render thread. Message: {id, name, size} -> {id, name, size, set}.
// Only active inside a dedicated worker scope; a no-op for normal imports.
if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof window === 'undefined' && typeof WorkerGlobalScope !== 'undefined') {
  self.onmessage = (e) => {
    const { id, name, size } = e.data || {};
    try {
      const set = generateTextureSet(name, size);
      const transfer = [set.albedo.buffer, set.normal.buffer, set.orm.buffer];
      if (set.emissive) transfer.push(set.emissive.buffer);
      self.postMessage({ id, name, size, set }, transfer);
    } catch (err) {
      self.postMessage({ id, name, size, error: String(err?.message || err) });
    }
  };
}
