// Weather effects for Black Meridian: rain streaks, ground splashes, snow, blowing
// sand grit, dust sheets, low ground fog banks and lightning bolts.
// Owned by G2 (environment). View-only. Everything is GPU-animated around the camera
// (wrap-around boxes in the vertex shader), so the CPU cost per frame is a handful of
// uniform writes. No per-frame allocations.
import * as THREE from 'three';
import { BM_NOISE_GLSL } from './sky.js';

/** Max particles per quality level (rain/snow quads). */
export const PRECIP_COUNTS = { low: 3000, medium: 6500, high: 11000, ultra: 16000 };
const SPLASH_COUNTS = { low: 120, medium: 260, high: 420, ultra: 640 };
const SHEET_COUNTS = { low: 14, medium: 22, high: 30, ultra: 40 };

/** Weather presets. Values are multiplied by the mission look where relevant. */
export const WEATHER_TYPES = {
  clear: {},
  rain: { precip: 'rain', amount: 0.62, splashes: 0.7 },
  storm: { precip: 'rain', amount: 1.0, splashes: 1.0, lightning: true },
  snow: { precip: 'snow', amount: 0.85 },
  sandstorm: { precip: 'grit', amount: 0.7, sheets: 'dust' },
  fog: { sheets: 'fog' },
};

// ---------------------------------------------------------------------------------
// shared particle shader pieces

const PRECIP_VERT = /* glsl */ `
attribute vec4 aSeed;
attribute vec2 aCorner;
uniform float uTime;
uniform vec3 uBox;
uniform vec3 uVel;
uniform float uVelVar;
uniform float uLen;
uniform float uWidth;
uniform float uDrift;
uniform float uShelter;
uniform float uFlake;
varying vec2 vUv;
varying float vFade;
varying float vDist;
void main(){
  float idx = aSeed.w;
  vec3 vel = uVel * (1.0 + (fract(idx * 13.7) - 0.5) * uVelVar);
  vec3 p = aSeed.xyz * uBox + vel * uTime;
  p.x += sin(uTime * 0.9 + idx * 40.0) * uDrift;
  p.z += cos(uTime * 0.7 + idx * 23.0) * uDrift;
  vec3 base = cameraPosition - uBox * 0.5;
  p = base + mod(p - base, uBox);
  vec3 rel = (p - cameraPosition) / (uBox * 0.5);
  float edge = max(max(abs(rel.x), abs(rel.y)), abs(rel.z));
  float d = length(p - cameraPosition);
  vDist = d;
  vFade = (1.0 - smoothstep(0.6, 1.0, edge)) * smoothstep(0.35, 1.3, d) * uShelter;
  vec3 wp;
  if (uFlake > 0.5) {
    vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    float s = uWidth * (0.55 + 0.9 * fract(idx * 7.31));
    wp = p + (right * aCorner.x + up * aCorner.y) * s;
  } else {
    vec3 dir = normalize(vel);
    vec3 toCam = normalize(cameraPosition - p);
    vec3 side = normalize(cross(dir, toCam) + vec3(1e-4, 0.0, 0.0));
    float w = uWidth * (1.0 + d * 0.035); // keep distant streaks above a pixel
    wp = p + dir * aCorner.y * uLen * (0.7 + 0.6 * fract(idx * 3.7)) + side * aCorner.x * w;
  }
  vUv = aCorner + 0.5;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
  if (vFade <= 0.002) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`;

const PRECIP_FRAG = /* glsl */ `
uniform vec3 uTint;
uniform float uAlpha;
uniform float uFlake;
uniform float uFlash;
uniform vec3 uFlashCol;
uniform vec3 uFogCol;
uniform float uFogDensity;
varying vec2 vUv;
varying float vFade;
varying float vDist;
void main(){
  float a;
  if (uFlake > 0.5) {
    float r = length(vUv - 0.5) * 2.0;
    a = smoothstep(1.0, 0.25, r);
  } else {
    a = (1.0 - abs(vUv.x * 2.0 - 1.0)) * smoothstep(0.0, 0.35, vUv.y) * smoothstep(1.0, 0.55, vUv.y);
  }
  float fogK = exp(-pow(uFogDensity * vDist * 0.6, 2.0));
  vec3 col = mix(uFogCol, uTint, fogK) + uFlashCol * uFlash * 0.9;
  gl_FragColor = vec4(col, a * uAlpha * vFade);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const SPLASH_VERT = /* glsl */ `
attribute vec4 aSeed;
attribute vec2 aCorner;
uniform float uTime;
uniform float uGroundY;
uniform float uRadius;
uniform float uLife;
uniform float uShelter;
varying vec2 vUv;
varying float vAge;
varying float vFade;
${BM_NOISE_GLSL}
void main(){
  float tt = (uTime + aSeed.w * uLife) / uLife;
  float cyc = floor(tt);
  float age = fract(tt);
  vec2 h = vec2(bmHash12(aSeed.xy * 311.0 + cyc * 1.37), bmHash12(aSeed.yz * 173.0 + cyc * 2.11));
  vec2 cell = floor(cameraPosition.xz / 4.0) * 4.0;
  vec2 xz = cell + (h * 2.0 - 1.0) * uRadius;
  float s = 0.06 + age * 0.2 * (0.7 + 0.6 * aSeed.z);
  vec3 wp = vec3(xz.x + aCorner.x * s * 2.0, uGroundY + 0.025, xz.y + aCorner.y * s * 2.0);
  float d = length(wp.xz - cameraPosition.xz);
  vFade = (1.0 - smoothstep(uRadius * 0.6, uRadius, d)) * uShelter;
  vAge = age;
  vUv = aCorner * 2.0;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const SPLASH_FRAG = /* glsl */ `
uniform vec3 uTint;
uniform float uAlpha;
uniform float uFlash;
uniform vec3 uFlashCol;
varying vec2 vUv;
varying float vAge;
varying float vFade;
void main(){
  float d = length(vUv);
  float ring = smoothstep(0.16, 0.0, abs(d - 0.82)) * (1.0 - vAge) * (1.0 - vAge);
  float dot0 = smoothstep(0.35, 0.0, d) * (1.0 - smoothstep(0.0, 0.25, vAge));
  float a = (ring + dot0 * 0.8) * uAlpha * vFade;
  gl_FragColor = vec4(uTint + uFlashCol * uFlash, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const SHEET_VERT = /* glsl */ `
attribute vec4 aSeed;
attribute vec2 aCorner;
uniform float uTime;
uniform vec3 uBox;
uniform vec2 uWind;
uniform vec2 uSize;
uniform float uBaseY;
uniform float uNear;
varying vec2 vUv;
varying float vFade;
varying float vDist;
varying vec4 vSeed;
void main(){
  vec3 p = vec3(aSeed.x * uBox.x, 0.0, aSeed.z * uBox.z) + vec3(uWind.x, 0.0, uWind.y) * uTime * (0.8 + 0.4 * aSeed.w);
  vec2 base = cameraPosition.xz - uBox.xz * 0.5;
  p.xz = base + mod(p.xz - base, uBox.xz);
  p.y = uBaseY + (aSeed.y - 0.5) * uBox.y;
  vec3 toCam = cameraPosition - p; toCam.y = 0.0;
  float dist = length(toCam);
  vec3 fwd = toCam / max(dist, 0.001);
  vec3 right = vec3(fwd.z, 0.0, -fwd.x);
  float sc = 0.7 + 0.6 * aSeed.w;
  vec3 wp = p + right * aCorner.x * uSize.x * sc + vec3(0.0, 1.0, 0.0) * (aCorner.y + 0.5) * uSize.y * sc;
  vec2 rel = (p.xz - cameraPosition.xz) / (uBox.xz * 0.5);
  float edge = max(abs(rel.x), abs(rel.y));
  vFade = (1.0 - smoothstep(0.55, 1.0, edge)) * smoothstep(uNear, uNear * 3.0, dist);
  vDist = dist;
  vUv = aCorner + 0.5;
  vSeed = aSeed;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const SHEET_FRAG = /* glsl */ `
uniform float uTime;
uniform vec3 uTint;
uniform vec3 uShade;
uniform float uOpacity;
uniform float uFlash;
uniform vec3 uFlashCol;
varying vec2 vUv;
varying float vFade;
varying float vDist;
varying vec4 vSeed;
${BM_NOISE_GLSL}
void main(){
  vec2 q = vUv * vec2(3.2, 1.4) + vSeed.xz * 19.0 + vec2(-uTime * 0.11, uTime * 0.025);
  float n = bmFbm(q, 4);
  float n2 = bmNoise(q * 2.7 + vec2(uTime * 0.2, 0.0));
  float shape = smoothstep(0.0, 0.28, vUv.x) * smoothstep(1.0, 0.72, vUv.x) * smoothstep(0.0, 0.22, vUv.y) * smoothstep(1.0, 0.4, vUv.y);
  float dens = smoothstep(0.32, 0.78, n * 0.8 + n2 * 0.3) * shape;
  vec3 col = mix(uShade, uTint, clamp(n * 1.2 + vUv.y * 0.3, 0.0, 1.0)) + uFlashCol * uFlash * 0.6;
  gl_FragColor = vec4(col, dens * uOpacity * vFade);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** Builds an indexed quad soup with per-quad random seeds. */
function quadSoup(count, seedFn) {
  const seeds = new Float32Array(count * 16);
  const corners = new Float32Array(count * 8);
  const index = new (count * 4 > 65535 ? Uint32Array : Uint16Array)(count * 6);
  const cx = [-0.5, 0.5, 0.5, -0.5], cy = [-0.5, -0.5, 0.5, 0.5];
  const s = [0, 0, 0, 0];
  for (let i = 0; i < count; i++) {
    seedFn(i, s);
    for (let k = 0; k < 4; k++) {
      const v = i * 4 + k;
      seeds[v * 4] = s[0]; seeds[v * 4 + 1] = s[1]; seeds[v * 4 + 2] = s[2]; seeds[v * 4 + 3] = s[3];
      corners[v * 2] = cx[k]; corners[v * 2 + 1] = cy[k];
    }
    const o = i * 6, b = i * 4;
    index[o] = b; index[o + 1] = b + 1; index[o + 2] = b + 2; index[o + 3] = b; index[o + 4] = b + 2; index[o + 5] = b + 3;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
  g.setAttribute('aCorner', new THREE.BufferAttribute(corners, 2));
  // positions are generated in the vertex shader; a dummy attribute keeps three happy
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 12), 3));
  g.setIndex(new THREE.BufferAttribute(index, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
  return g;
}

function makeMesh(geometry, material, order) {
  const m = new THREE.Mesh(geometry, material);
  m.frustumCulled = false;
  m.renderOrder = order;
  m.castShadow = m.receiveShadow = false;
  m.matrixAutoUpdate = false;
  return m;
}

// ---------------------------------------------------------------------------------
// lightning bolt geometry (built once per mission, reused by every strike)

function buildBoltGeometry(rand) {
  const pos = [];
  const idx = [];
  const addSeg = (a, b, w) => {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len * w * 0.5, ny = dx / len * w * 0.5;
    const base = pos.length / 3;
    pos.push(a[0] + nx, a[1] + ny, 0, a[0] - nx, a[1] - ny, 0, b[0] - nx, b[1] - ny, 0, b[0] + nx, b[1] + ny, 0);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  const walk = (start, end, width, depth) => {
    let pts = [start, end];
    for (let it = 0; it < 6; it++) {
      const next = [pts[0]];
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        next.push([(a[0] + b[0]) / 2 + (rand() - 0.5) * len * 0.45, (a[1] + b[1]) / 2 + (rand() - 0.5) * len * 0.12], b);
      }
      pts = next;
    }
    for (let i = 1; i < pts.length; i++) {
      addSeg(pts[i - 1], pts[i], width);
      if (depth < 2 && rand() < (depth === 0 ? 0.07 : 0.03)) {
        const p = pts[i];
        const l = (0.12 + rand() * 0.25) * (depth === 0 ? 1 : 0.5);
        walk(p, [p[0] + (rand() - 0.5) * l * 1.4, p[1] - l], width * 0.45, depth + 1);
      }
    }
  };
  walk([0, 1], [(rand() - 0.5) * 0.35, 0], 0.006, 0);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

// ---------------------------------------------------------------------------------

/**
 * @param {object} o
 * @param {string} o.type weather id (WEATHER_TYPES key)
 * @param {object} o.look resolved mission look (environment.js)
 * @param {string} o.quality 'low'|'medium'|'high'|'ultra'
 * @param {object} o.shared shared uniforms {uFlash, uFlashCol, uFogCol, uFogDensity}
 */
export function createWeather({ type = 'clear', look, quality = 'high', shared }) {
  const cfg = WEATHER_TYPES[type] || {};
  const group = new THREE.Group();
  group.name = 'weather';
  const trash = [];
  const time = { value: 0 };
  const shelter = { value: 1 };
  const groundY = { value: 0 };
  const wind = look?.wind || [1, 0];
  let precip = null, splash = null, sheets = null;
  let precipMax = 0, splashMax = 0, sheetMax = 0;

  // ----- precipitation (rain / snow / grit) -----
  if (cfg.precip) {
    precipMax = PRECIP_COUNTS.ultra;
    const geo = quadSoup(precipMax, (i, s) => { s[0] = Math.random(); s[1] = Math.random(); s[2] = Math.random(); s[3] = Math.random(); });
    const flake = cfg.precip === 'snow';
    const grit = cfg.precip === 'grit';
    const box = flake ? new THREE.Vector3(42, 26, 42) : grit ? new THREE.Vector3(36, 14, 36) : new THREE.Vector3(34, 22, 34);
    const vel = flake ? new THREE.Vector3(wind[0] * 0.55, -1.15, wind[1] * 0.55)
      : grit ? new THREE.Vector3(wind[0] * 2.2, -0.6, wind[1] * 2.2)
        : new THREE.Vector3(wind[0] * 0.55, -9.5, wind[1] * 0.55);
    const mat = new THREE.ShaderMaterial({
      name: `bm_precip_${cfg.precip}`,
      uniforms: {
        uTime: time, uShelter: shelter,
        uBox: { value: box }, uVel: { value: vel },
        uVelVar: { value: flake ? 0.45 : 0.25 },
        uLen: { value: flake ? 0 : grit ? 0.9 : 0.62 },
        uWidth: { value: flake ? 0.05 : grit ? 0.018 : 0.011 },
        uDrift: { value: flake ? 0.55 : 0 },
        uFlake: { value: flake ? 1 : 0 },
        uTint: { value: new THREE.Color(look?.precipColor ?? (flake ? 0xdfe7f0 : grit ? 0xc79a62 : 0x9eb2c4)) },
        uAlpha: { value: flake ? 0.9 : grit ? 0.38 : (look?.rainAlpha ?? 0.32) },
        uFlash: shared.uFlash, uFlashCol: shared.uFlashCol, uFogCol: shared.uFogCol, uFogDensity: shared.uFogDensity,
      },
      vertexShader: PRECIP_VERT, fragmentShader: PRECIP_FRAG,
      transparent: true, depthWrite: false, fog: false,
      blending: THREE.NormalBlending,
    });
    precip = makeMesh(geo, mat, 20);
    precip.name = 'precipitation';
    group.add(precip);
    trash.push(geo, mat);
  }

  // ----- rain splashes -----
  if (cfg.splashes) {
    splashMax = SPLASH_COUNTS.ultra;
    const geo = quadSoup(splashMax, (i, s) => { s[0] = Math.random(); s[1] = Math.random(); s[2] = Math.random(); s[3] = Math.random(); });
    const mat = new THREE.ShaderMaterial({
      name: 'bm_splash',
      uniforms: {
        uTime: time, uShelter: shelter, uGroundY: groundY,
        uRadius: { value: 13 }, uLife: { value: 0.38 },
        uTint: { value: new THREE.Color(look?.precipColor ?? 0xa8b8c8).multiplyScalar(1.1) },
        uAlpha: { value: 0.55 * cfg.splashes },
        uFlash: shared.uFlash, uFlashCol: shared.uFlashCol,
      },
      vertexShader: SPLASH_VERT, fragmentShader: SPLASH_FRAG,
      transparent: true, depthWrite: false, fog: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    splash = makeMesh(geo, mat, 19);
    splash.name = 'splashes';
    group.add(splash);
    trash.push(geo, mat);
  }

  // ----- dust sheets / ground fog banks -----
  if (cfg.sheets) {
    sheetMax = SHEET_COUNTS.ultra;
    const dust = cfg.sheets === 'dust';
    const geo = quadSoup(sheetMax, (i, s) => { s[0] = Math.random(); s[1] = Math.random(); s[2] = Math.random(); s[3] = Math.random(); });
    const tint = new THREE.Color(look?.sheetColor ?? (dust ? 0xc49a66 : 0xc8c0bc));
    const shade = new THREE.Color(look?.sheetShade ?? (dust ? 0x7a5a3a : 0x8f8a8c));
    const mat = new THREE.ShaderMaterial({
      name: `bm_sheet_${cfg.sheets}`,
      uniforms: {
        uTime: time,
        uBox: { value: dust ? new THREE.Vector3(110, 6, 110) : new THREE.Vector3(120, 1.2, 120) },
        uWind: { value: new THREE.Vector2(wind[0] * (dust ? 1.6 : 0.35), wind[1] * (dust ? 1.6 : 0.35)) },
        uSize: { value: dust ? new THREE.Vector2(34, 16) : new THREE.Vector2(42, 5.5) },
        uBaseY: { value: dust ? -3 : -1.2 },
        uNear: { value: dust ? 3 : 5 },
        uTint: { value: tint }, uShade: { value: shade },
        uOpacity: { value: dust ? 0.5 : 0.42 },
        uFlash: shared.uFlash, uFlashCol: shared.uFlashCol,
      },
      vertexShader: SHEET_VERT, fragmentShader: SHEET_FRAG,
      transparent: true, depthWrite: false, fog: false,
    });
    sheets = makeMesh(geo, mat, 18);
    sheets.name = dust ? 'dust_sheets' : 'fog_banks';
    sheets.userData.dust = dust;
    group.add(sheets);
    trash.push(geo, mat);
  }

  // ----- lightning -----
  let bolts = null;
  const lightning = { next: 4 + Math.random() * 6, t: -1, keys: null, flash: 0, bolt: null, pos: new THREE.Vector3(), distance: 0, thunderAt: -1, struck: false };
  if (cfg.lightning) {
    bolts = [];
    const boltMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xd8dcff).multiplyScalar(9), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide });
    trash.push(boltMat);
    for (let i = 0; i < 4; i++) {
      let seed = (i + 1) * 9301;
      const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      const g = buildBoltGeometry(rand);
      const m = new THREE.Mesh(g, boltMat);
      m.visible = false; m.frustumCulled = false; m.renderOrder = -900;
      group.add(m);
      bolts.push(m);
      trash.push(g);
    }
    lightning.mat = boltMat;
  }

  function applyQuality(q) {
    const qq = PRECIP_COUNTS[q] ? q : 'high';
    if (precip) precip.geometry.setDrawRange(0, Math.floor(PRECIP_COUNTS[qq] * (cfg.amount ?? 1)) * 6);
    if (splash) splash.geometry.setDrawRange(0, Math.floor(SPLASH_COUNTS[qq] * (cfg.splashes ?? 1)) * 6);
    if (sheets) sheets.geometry.setDrawRange(0, SHEET_COUNTS[qq] * 6);
  }
  applyQuality(quality);

  function startStrike(camera) {
    const keys = [];
    let t = 0;
    const pulses = 2 + Math.floor(Math.random() * 3);
    for (let i = 0; i < pulses; i++) {
      const v = i === 0 ? 0.8 + Math.random() * 0.2 : 0.35 + Math.random() * 0.65;
      keys.push([t, v]);
      t += 0.04 + Math.random() * 0.05;
      keys.push([t, v * 0.15]);
      t += 0.03 + Math.random() * 0.09;
    }
    keys.push([t + 0.35, 0]);
    lightning.keys = keys;
    lightning.t = 0;
    const az = Math.random() * Math.PI * 2;
    const dist = 260 + Math.random() * 700;
    lightning.distance = dist;
    lightning.pos.set(camera.position.x + Math.sin(az) * dist, 0, camera.position.z + Math.cos(az) * dist);
    lightning.struck = true;
    // thunder: speed of sound, with a floor so close strikes still read as two beats
    lightning.thunderAt = Math.max(0.35, dist / 343);
    if (bolts && dist < 820) {
      const b = bolts[Math.floor(Math.random() * bolts.length)];
      const h = 330 + Math.random() * 140;
      b.scale.set(h, h, h);
      b.position.copy(lightning.pos);
      b.position.y = -20;
      b.lookAt(camera.position.x, b.position.y, camera.position.z);
      b.updateMatrix();
      b.visible = true;
      lightning.bolt = b;
    }
    lightning.next = 5 + Math.random() * 14;
  }

  return {
    group,
    type,
    config: cfg,
    get flash() { return lightning.flash; },
    /** World position of the last strike (for directional flash lighting). */
    get strikePosition() { return lightning.pos; },
    setQuality: applyQuality,
    /**
     * @param {number} dt
     * @param {THREE.Camera} camera
     * @param {object} o {groundY, shelter (0..1 target), onStrike(info), onThunder(info)}
     */
    frame(dt, camera, o) {
      time.value += dt;
      groundY.value = o.groundY ?? 0;
      shelter.value += ((o.shelter ?? 1) - shelter.value) * Math.min(1, dt * 4);
      if (!cfg.lightning) return;
      lightning.next -= dt;
      if (lightning.next <= 0 && lightning.t < 0) startStrike(camera);
      if (lightning.t >= 0) {
        if (lightning.struck) { lightning.struck = false; o.onStrike?.({ position: lightning.pos, distance: lightning.distance, intensity: lightning.keys[0][1] }); }
        lightning.t += dt;
        const k = lightning.keys;
        let v = 0;
        for (let i = 1; i < k.length; i++) {
          if (lightning.t <= k[i][0]) { const a = k[i - 1], b = k[i]; v = a[1] + (b[1] - a[1]) * ((lightning.t - a[0]) / Math.max(1e-4, b[0] - a[0])); break; }
        }
        // far strikes light the clouds, not the ground
        const near = THREE.MathUtils.clamp(1.25 - lightning.distance / 900, 0.25, 1);
        lightning.flash = v * near;
        if (lightning.mat) lightning.mat.opacity = Math.min(1, v * 1.6);
        if (lightning.thunderAt >= 0 && lightning.t >= lightning.thunderAt) {
          o.onThunder?.({ position: lightning.pos, distance: lightning.distance });
          lightning.thunderAt = -1;
        }
        if (lightning.t > k[k.length - 1][0] && lightning.thunderAt < 0) {
          lightning.t = -1; lightning.flash = 0;
          if (lightning.bolt) { lightning.bolt.visible = false; lightning.bolt = null; }
        }
      }
    },
    /** Forces a strike now (debug / scripted beats). */
    strike(camera) { if (cfg.lightning && camera) startStrike(camera); },
    dispose() {
      group.removeFromParent();
      for (const t of trash) t.dispose?.();
      trash.length = 0;
    },
  };
}
