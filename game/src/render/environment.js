// Environment system for Black Meridian (owned by G2): sky, sun/moon lighting with
// player-following texel-snapped shadows, hemisphere fill, image-based lighting,
// distance fog, per-mission colour grade, horizon backdrops outside the playable
// bounds, the harbor sea, and weather (see weather.js).
//
// The look of a mission = timeOfDay base  x  weather modifier  x  per-mission art
// direction (MISSION_LOOKS). Everything built here is disposed on mission change.
// View-only: never imported by sim code, no DOM at module top level.
import * as THREE from 'three';
import { BM_NOISE_GLSL, BM_SKY_GLSL, createSkyUniforms, createSkyDome, applyLookToSky, buildEnvironmentMap, dirFromAngles, installAtmosphereChunks, setAtmosphere, ATMOS } from './sky.js';
import { createWeather } from './weather.js';

// =====================================================================================
// Look tables
// =====================================================================================

/** Base looks per time of day. Colours are sRGB hex; light intensities in three.js units. */
export const TIME_OF_DAY = {
  dawn: {
    isNight: false, sunAz: 100, sunEl: 7, sunColor: '#ffc29a', sunI: 2.0,
    zenith: '#4c6390', horizon: '#e8b49c', ground: '#3b3638', sunGlow: 1.3, sunDisc: 0.014, sunVis: 1,
    hemiSky: '#8a9bbb', hemiGround: '#4a3c38', hemiI: 1.0, envI: 0.85,
    fogColor: '#b9a3a3', fogDensity: 0.0055, haze: 0.75, stars: 0.04, milky: 0,
    cloudLit: '#ffd0b8', cloudDark: '#6e7088', cloudCover: 0.35, cloudSharp: 0.35, cloudScale: 0.9,
    moonColor: '#dfe8f5', moonBright: 1, moonDisc: 0, wind: [1.2, 0.5],
  },
  day: {
    isNight: false, sunAz: 150, sunEl: 55, sunColor: '#fff4e2', sunI: 3.6,
    zenith: '#2c5fa8', horizon: '#b4cde4', ground: '#5a554c', sunGlow: 1.0, sunDisc: 0.011, sunVis: 1,
    hemiSky: '#b3cdef', hemiGround: '#6e604c', hemiI: 0.8, envI: 1.0,
    fogColor: '#b6cbe0', fogDensity: 0.003, haze: 0.6, stars: 0, milky: 0,
    cloudLit: '#ffffff', cloudDark: '#9aa6b6', cloudCover: 0.28, cloudSharp: 0.3, cloudScale: 0.9,
    moonColor: '#dfe8f5', moonBright: 1, moonDisc: 0, wind: [1.5, 0.6],
  },
  dusk: {
    isNight: false, sunAz: 250, sunEl: 5, sunColor: '#ff9455', sunI: 2.1,
    zenith: '#263559', horizon: '#e38a5c', ground: '#3a2c28', sunGlow: 1.5, sunDisc: 0.016, sunVis: 1,
    hemiSky: '#7c84a6', hemiGround: '#573c2c', hemiI: 0.9, envI: 0.75,
    fogColor: '#a8806a', fogDensity: 0.0055, haze: 0.75, stars: 0.08, milky: 0,
    cloudLit: '#ffaf7a', cloudDark: '#4b4460', cloudCover: 0.35, cloudSharp: 0.35, cloudScale: 0.9,
    moonColor: '#dfe8f5', moonBright: 1, moonDisc: 0, wind: [1.5, -0.4],
  },
  night: {
    isNight: true, sunAz: 210, sunEl: 38, sunColor: '#a8bedf', sunI: 0.75,
    zenith: '#02060d', horizon: '#0e1825', ground: '#05070a', sunGlow: 0.25, sunDisc: 0, sunVis: 1,
    hemiSky: '#30425c', hemiGround: '#14110e', hemiI: 1.6, envI: 0.9,
    fogColor: '#0c1520', fogDensity: 0.011, haze: 0.8, stars: 1, milky: 1,
    cloudLit: '#33415a', cloudDark: '#080c14', cloudCover: 0.22, cloudSharp: 0.4, cloudScale: 0.9,
    moonColor: '#e4ecf8', moonBright: 2.6, moonDisc: 0.028, wind: [1.0, 0.4],
  },
};

const mixHex = (a, b, t) => '#' + new THREE.Color(a).lerp(new THREE.Color(b), t).getHexString();
const greyOf = (hex, k = 1) => { const c = new THREE.Color(hex); const l = (c.r * 0.3 + c.g * 0.59 + c.b * 0.11) * k; return '#' + new THREE.Color(l, l, l).getHexString(); };

/** Weather modifiers, applied on top of the time-of-day base. */
export const WEATHER_LOOKS = {
  clear: (L) => { L.wetness = 0; },
  rain: (L) => {
    L.cloudCover = 0.94; L.cloudSharp = 0.65; L.sunI *= 0.32; L.sunVis = 0.04; L.sunGlow *= 0.35;
    L.hemiI *= 1.25; L.fogMul = 1.5; L.fogAdd = 0.003; L.stars = 0; L.milky = 0;
    L.zenith = mixHex(L.zenith, greyOf(L.zenith, 1.2), 0.65); L.horizon = mixHex(L.horizon, greyOf(L.horizon), 0.55);
    L.cloudLit = mixHex(L.horizon, '#8d949c', 0.4); L.cloudDark = mixHex(L.zenith, '#2a2e34', 0.4);
    L.wetness = 0.75; L.wind = [3, 1.4]; L.rainAlpha = 0.3; L.moonDisc = 0;
  },
  storm: (L) => {
    WEATHER_LOOKS.rain(L);
    L.cloudCover = 0.99; L.sunI *= 0.7; L.fogMul = 1.7; L.fogAdd = 0.004; L.wetness = 1; L.wind = [7, 3]; L.rainAlpha = 0.36;
    L.cloudDark = mixHex(L.cloudDark, '#05070a', 0.4);
  },
  snow: (L) => {
    L.cloudCover = 0.9; L.cloudSharp = 0.6; L.sunI *= 0.42; L.sunVis = 0.15; L.hemiI *= 1.4;
    L.fogMul = 1.6; L.fogAdd = 0.005; L.stars *= 0.15; L.milky = 0; L.wind = [2.6, 1.1]; L.wetness = 0.12;
    L.cloudLit = mixHex(L.cloudLit, '#d8dee6', 0.5); L.cloudDark = mixHex(L.cloudDark, greyOf(L.cloudDark), 0.6);
  },
  sandstorm: (L) => {
    L.cloudCover = 0; L.fogDensity = 0.026; L.fogColor = '#b08250'; L.zenith = '#a3865e'; L.horizon = '#c49a66'; L.ground = '#8a6a44';
    L.sunI *= 0.55; L.sunVis = 0.3; L.sunDisc *= 2.6; L.sunGlow = 2.2; L.sunColor = mixHex(L.sunColor, '#ffd9a0', 0.5);
    L.hemiSky = '#c9a57a'; L.hemiGround = '#7a5a3a'; L.hemiI *= 1.3; L.haze = 1; L.wind = [9, 3]; L.stars = 0; L.milky = 0;
    L.maxHaze = 1; L.farHazeScale = 0.85; L.wetness = 0;
  },
  fog: (L) => {
    L.fogDensity = Math.max(0.022, L.fogDensity * 3); L.cloudCover = 0.7; L.sunI *= 0.55; L.sunVis = 0.35; L.haze = 1;
    L.hemiI *= 1.3; L.wind = [0.8, 0.35]; L.wetness = 0.3; L.farHazeScale = 0.75; L.maxHaze = 0.995;
  },
};

/**
 * Per-mission art direction (partial overrides applied after weather), including the
 * colour grade handed to the post stack (ctx.gfx.setGrade). Grade fields:
 * exposure, contrast, saturation (scalars, 1 = neutral); lift/gamma/gain ([r,g,b],
 * lift 0 = neutral, gamma/gain 1 = neutral); shadowTint/highlightTint ([r,g,b] split-tone
 * colours, mixed in by the post stack); vignette (0..1).
 */
export const MISSION_LOOKS = {
  m01_silent_tide: {
    zenith: '#030b12', horizon: '#0e2730', ground: '#04090b', fogColor: '#0b1f26', fogDensity: 0.0115,
    hemiSky: '#2a4f5a', hemiGround: '#3a2814', hemiI: 1.7, sunColor: '#a9c7d8', sunI: 0.8, moonColor: '#dce9f2',
    cloudLit: '#2c4650', cloudDark: '#071017', cloudCover: 0.32, glowColor: '#ff9a3c', glowAmount: 0.02, glowSpread: 0.85, glowFrom: 'land',
    accents: [{ from: 'land', spread: 70, n: 4, color: '#ff9a3c', intensity: 1.6, el: 3 }, { from: 'sea', spread: 40, n: 1, color: '#9fd0d8', intensity: 0.4, el: 6 }],
    grade: { exposure: 1.2, contrast: 1.12, saturation: 0.92, lift: [0.0, 0.012, 0.018], gamma: [1.0, 0.99, 0.97], gain: [1.05, 0.99, 0.92], shadowTint: [0.12, 0.36, 0.42], highlightTint: [1.0, 0.64, 0.3], vignette: 0.34 },
  },
  m02_ash_market: {
    fogColor: '#957a69', fogDensity: 0.0062, horizon: '#d98d62', zenith: '#1c2948', sunColor: '#ff9a5c', cloudCover: 0.22,
    hemiSky: '#6c7ca4', hemiGround: '#4e3a2e', haze: 0.6,
    smoke: 3, glowColor: '#ff7a3a', glowAmount: 0.04, glowSpread: 0.9,
    grade: { exposure: 1.05, contrast: 1.1, saturation: 0.9, lift: [0.004, 0.004, 0.008], gamma: [0.99, 1.0, 1.02], gain: [1.04, 0.99, 0.93], shadowTint: [0.22, 0.26, 0.4], highlightTint: [1.0, 0.76, 0.5], vignette: 0.3 },
  },
  m03_glass_desert: {
    sunEl: 48, precipColor: '#c99c64', sheetColor: '#c9a06c', sheetShade: '#7c5a38',
    grade: { exposure: 1.0, contrast: 1.06, saturation: 0.85, lift: [0.025, 0.015, 0.0], gamma: [0.97, 1.0, 1.06], gain: [1.06, 0.99, 0.86], shadowTint: [0.5, 0.36, 0.22], highlightTint: [1.0, 0.86, 0.62], vignette: 0.36 },
  },
  m04_sandglass: {
    sunAz: 260, sunEl: 6, horizon: '#f09a5a', zenith: '#22305a', fogColor: '#b07a58', fogDensity: 0.0045, cloudCover: 0.18,
    glowColor: '#ff8a3a', glowAmount: 0.015, glowSpread: 1,
    grade: { exposure: 1.05, contrast: 1.14, saturation: 1.0, lift: [0.0, 0.0, 0.012], gamma: [0.98, 1.0, 1.02], gain: [1.08, 0.98, 0.86], shadowTint: [0.22, 0.3, 0.5], highlightTint: [1.0, 0.68, 0.36], vignette: 0.3 },
  },
  m05_white_static: {
    zenith: '#6f7f92', horizon: '#b9c4cf', fogColor: '#aab6c2', sunColor: '#e6eefa', cloudLit: '#d9e0e8', cloudDark: '#7d8896',
    hemiSky: '#c4d2e2', hemiGround: '#8a96a4', precipColor: '#e8eef5',
    grade: { exposure: 0.8, contrast: 1.08, saturation: 0.74, lift: [0.0, 0.008, 0.02], gamma: [1.01, 1.0, 0.98], gain: [0.97, 1.0, 1.05], shadowTint: [0.3, 0.38, 0.5], highlightTint: [0.92, 0.96, 1.0], vignette: 0.28 },
  },
  m06_iron_ladder: {
    fogDensity: 0.008, zenith: '#03070e', horizon: '#18222e', fogColor: '#18222e', hemiSky: '#3a4f6a', hemiGround: '#2a3340', hemiI: 2.0, sunI: 0.9,
    cloudLit: '#3a4656', cloudDark: '#0c1118', precipColor: '#b9c6d6',
    grade: { exposure: 1.25, contrast: 1.1, saturation: 0.7, lift: [0.0, 0.01, 0.025], gamma: [1.02, 1.0, 0.97], gain: [0.94, 0.99, 1.08], shadowTint: [0.2, 0.3, 0.48], highlightTint: [0.85, 0.92, 1.0], vignette: 0.36 },
  },
  m07_riptide: {
    fogDensity: 0.008, zenith: '#05090d', horizon: '#121c22', fogColor: '#0e181e', hemiSky: '#2c434c', hemiGround: '#2c2016', hemiI: 1.9,
    cloudLit: '#28343a', cloudDark: '#05080b', glowColor: '#ff9a3c', glowAmount: 0.012, glowSpread: 0.85, glowFrom: 'land', precipColor: '#8ea6b4',
    accents: [{ from: 'land', spread: 70, n: 3, color: '#ff9a3c', intensity: 1.2, el: 3 }],
    grade: { exposure: 1.25, contrast: 1.15, saturation: 0.82, lift: [0.0, 0.012, 0.02], gamma: [1.0, 0.99, 0.97], gain: [1.02, 0.99, 0.95], shadowTint: [0.1, 0.3, 0.36], highlightTint: [0.9, 0.78, 0.6], vignette: 0.4 },
  },
  m08_embers: {
    zenith: '#05060a', horizon: '#2a1a14', fogColor: '#1c1411', fogDensity: 0.0095, hemiSky: '#3a3236', hemiGround: '#4a2410', hemiI: 1.7,
    cloudLit: '#4a2a1c', cloudDark: '#0c0a0a', cloudCover: 0.4, glowColor: '#ff6a24', glowAmount: 0.06, glowSpread: 0.6, fires: 6, smoke: 4,
    accents: [{ az: 30, spread: 120, n: 4, color: '#ff6a24', intensity: 2.2, el: 4 }],
    grade: { exposure: 1.2, contrast: 1.16, saturation: 0.95, lift: [0.012, 0.004, 0.0], gamma: [0.98, 1.0, 1.02], gain: [1.08, 0.97, 0.86], shadowTint: [0.24, 0.2, 0.3], highlightTint: [1.0, 0.56, 0.24], vignette: 0.38 },
  },
  m09_neon_rain: {
    fogDensity: 0.008, zenith: '#07090e', horizon: '#1d1c24', ground: '#0a0a0c', fogColor: '#1a1c22', hemiSky: '#343a4a', hemiGround: '#2a2224', hemiI: 1.8,
    cloudLit: '#3a2e32', cloudDark: '#121118', glowColor: '#c86a3e', glowAmount: 0.07, glowSpread: 0.15, precipColor: '#9fb3c6', rainAlpha: 0.34,
    accents: [
      { az: 15, n: 1, color: '#ff2a3a', intensity: 3.2, el: 4, w: 9, h: 3 }, { az: 100, n: 1, color: '#28d2ff', intensity: 3, el: 6, w: 7, h: 4 },
      { az: 190, n: 1, color: '#ff2a3a', intensity: 2.6, el: 3, w: 12, h: 2.5 }, { az: 285, n: 1, color: '#2ac8ff', intensity: 2.6, el: 5, w: 8, h: 3 },
      { az: 60, spread: 300, n: 6, color: '#ffa860', intensity: 0.8, el: 1, w: 18, h: 2 },
    ],
    grade: { exposure: 1.2, contrast: 1.14, saturation: 1.02, lift: [0.0, 0.008, 0.016], gamma: [1.0, 1.0, 0.98], gain: [1.03, 0.98, 1.0], shadowTint: [0.1, 0.32, 0.4], highlightTint: [1.0, 0.42, 0.42], vignette: 0.36 },
  },
  m10_glass_tower: {
    zenith: '#59657a', horizon: '#b4a6a6', fogColor: '#9a9aa0', cloudLit: '#b8b0b2', cloudDark: '#5c6270', hemiSky: '#a6aec0', hemiGround: '#5a5452',
    glowColor: '#ffb090', glowAmount: 0.02, glowSpread: 1, precipColor: '#b0bccb',
    accents: [{ az: 100, n: 1, color: '#ffc6a8', intensity: 1.5, el: 4, w: 30, h: 4 }],
    grade: { exposure: 1.05, contrast: 1.06, saturation: 0.8, lift: [0.0, 0.006, 0.014], gamma: [1.0, 1.0, 0.99], gain: [1.02, 0.99, 0.99], shadowTint: [0.24, 0.3, 0.42], highlightTint: [1.0, 0.82, 0.76], vignette: 0.3 },
  },
  m11_dawn_fence: {
    zenith: '#6a7896', horizon: '#e2b6a6', fogColor: '#c4aca8', sunColor: '#ffc6a0', hemiSky: '#b6b4c4', hemiGround: '#5e5450', sheetColor: '#d6c6c2', sheetShade: '#8f8488',
    grade: { exposure: 1.02, contrast: 1.04, saturation: 0.86, lift: [0.012, 0.006, 0.012], gamma: [0.99, 1.0, 1.0], gain: [1.04, 0.98, 0.96], shadowTint: [0.36, 0.36, 0.44], highlightTint: [1.0, 0.78, 0.72], vignette: 0.3 },
  },
  m12_black_meridian: {
    sunAz: 200, sunEl: 40, zenith: '#3667a8', horizon: '#c3d2de', fogColor: '#b9c6d0', fogDensity: 0.0032, cloudCover: 0.34,
    grade: { exposure: 1.0, contrast: 1.12, saturation: 0.84, lift: [0.0, 0.0, 0.008], gamma: [1.0, 1.0, 1.0], gain: [1.02, 1.0, 0.97], shadowTint: [0.3, 0.33, 0.38], highlightTint: [1.0, 0.94, 0.86], vignette: 0.3 },
  },
};

const DEFAULT_GRADE = { exposure: 1, contrast: 1.06, saturation: 0.95, lift: [0, 0, 0], gamma: [1, 1, 1], gain: [1, 1, 1], shadowTint: [0.3, 0.33, 0.4], highlightTint: [1, 0.92, 0.82], vignette: 0.3 };

/** Resolves the full look for a mission (pure; also handy for tools/tests). */
export function resolveLook(timeOfDay = 'day', weather = 'clear', missionId = null, levelId = null) {
  const L = { ...(TIME_OF_DAY[timeOfDay] || TIME_OF_DAY.day) };
  L.timeOfDay = timeOfDay; L.weather = weather; L.levelId = levelId;
  L.glowColor = '#000000'; L.glowAmount = 0; L.glowSpread = 1; L.accents = [];
  L.maxHaze = 0.94; L.farHazeScale = 0.3; L.wetness = 0;
  (WEATHER_LOOKS[weather] || WEATHER_LOOKS.clear)(L);
  const M = MISSION_LOOKS[missionId];
  if (M) Object.assign(L, M);
  // weather keeps priority over per-mission fog density for heavy weather
  if (weather === 'sandstorm' || weather === 'fog') L.fogDensity = Math.max(L.fogDensity, weather === 'sandstorm' ? 0.026 : 0.022);
  else L.fogDensity = L.fogDensity * (L.fogMul ?? 1) + (L.fogAdd ?? 0);
  L.grade = { ...DEFAULT_GRADE, ...(M?.grade || {}) };
  if (!M?.grade) {
    if (L.isNight) Object.assign(L.grade, { exposure: 1.2, saturation: 0.88, vignette: 0.36 });
    if (weather === 'sandstorm') Object.assign(L.grade, { saturation: 0.85, highlightTint: [1, 0.86, 0.62] });
  }
  return L;
}

// =====================================================================================
// Deterministic noise / random helpers (backdrops are art, keep them stable per level)
// =====================================================================================

function strHash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function mulberry(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function makeNoise(seed) {
  const h = (ix, iz) => { let n = (Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(seed, 1442695041)) | 0; n = Math.imul(n ^ (n >>> 13), 1274126177); n ^= n >>> 16; return (n >>> 0) / 4294967296; };
  const vn = (x, z) => {
    const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz;
    const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
    const a = h(ix, iz), b = h(ix + 1, iz), c = h(ix, iz + 1), d = h(ix + 1, iz + 1);
    return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
  };
  const fbm = (x, z, oct = 4) => { let s = 0, a = 0.5, f = 1; for (let i = 0; i < oct; i++) { s += a * vn(x * f, z * f); f *= 2.03; a *= 0.5; } return s / (1 - Math.pow(0.5, oct)); };
  const ridged = (x, z, oct = 5) => { let s = 0, a = 0.5, f = 1, w = 1; for (let i = 0; i < oct; i++) { let n = 1 - Math.abs(vn(x * f, z * f) * 2 - 1); n *= n; s += n * a * w; w = Math.min(1, n * 1.6); f *= 2.1; a *= 0.5; } return s; };
  return { vn, fbm, ridged };
}
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// =====================================================================================
// Backdrop shaders
// =====================================================================================

const BACKDROP_VERT = /* glsl */ `
attribute vec3 aCol;
attribute vec4 aFace;
varying vec3 vCol;
varying vec3 vN;
varying vec3 vW;
varying vec4 vFace;
void main(){
  mat4 m = modelMatrix;
  #ifdef USE_INSTANCING
  m = modelMatrix * instanceMatrix;
  #endif
  vec4 wp = m * vec4(position, 1.0);
  vW = wp.xyz;
  #ifdef UNLIT
  vN = vec3(0.0, 1.0, 0.0);
  #else
  vN = normalize(mat3(m) * normal);
  #endif
  vCol = aCol;
  #ifdef USE_INSTANCING_COLOR
  vCol *= instanceColor;
  #endif
  vFace = aFace;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const BACKDROP_FRAG = /* glsl */ `
uniform vec3 uLightDir;
uniform vec3 uLightCol;
uniform vec3 uAmbSky;
uniform vec3 uAmbGround;
uniform vec3 uFogCol;
uniform float uFogNear;
uniform float uFogFar;
uniform float uMaxHaze;
uniform float uFlash;
uniform vec3 uFlashCol;
uniform float uWinLight;
uniform float uWinLit;
uniform vec3 uTerrA;
uniform vec3 uTerrB;
uniform vec3 uTerrC;
uniform float uSnow;
uniform float uSnowLine;
uniform float uRockSlope;
uniform float uRipple;
varying vec3 vCol;
varying vec3 vN;
varying vec3 vW;
varying vec4 vFace;
${BM_NOISE_GLSL}
void main(){
  vec3 n = normalize(vN);
  vec3 alb = vCol;
  #ifdef TERRAIN
  float slope = 1.0 - clamp(n.y, 0.0, 1.0);
  float big = bmFbm(vW.xz * 0.0035, 4);
  float mid = bmFbm(vW.xz * 0.025 + 7.0, 3);
  float fine = bmNoise(vW.xz * 0.45);
  alb = mix(uTerrA, uTerrB, smoothstep(0.35, 0.65, big * 0.7 + mid * 0.45));
  alb *= 0.88 + 0.24 * fine;
  if (uRipple > 0.0) {
    float rip = sin(dot(vW.xz, vec2(0.83, 0.55)) * 1.7 + mid * 9.0);
    alb *= 1.0 + rip * 0.06 * uRipple;
  }
  float rock = smoothstep(uRockSlope, uRockSlope + 0.18, slope + (mid - 0.5) * 0.3);
  alb = mix(alb, uTerrC * (0.75 + 0.5 * mid), rock);
  float snow = uSnow * smoothstep(uSnowLine - 25.0, uSnowLine + 25.0, vW.y + (mid - 0.5) * 80.0) * (1.0 - rock * 0.8);
  alb = mix(alb, vec3(0.8, 0.84, 0.9), snow);
  #endif
  vec3 col;
  #ifdef UNLIT
  col = alb * uAmbSky;
  #else
  float ndl = max(dot(n, uLightDir), 0.0);
  vec3 amb = mix(uAmbGround, uAmbSky, n.y * 0.5 + 0.5);
  col = alb * (amb + uLightCol * ndl);
  #endif
  vec3 emis = vec3(0.0);
  #ifdef WINDOWS
  if (vFace.z > 0.5) {
    vec2 cs = vFace.z > 1.5 ? vec2(3.4, 3.0) : vec2(2.1, 3.6);
    vec2 g = vFace.xy / cs;
    vec2 cell = floor(g);
    vec2 f = fract(g);
    float win = step(0.2, f.x) * step(f.x, 0.8) * step(0.26, f.y) * step(f.y, 0.82) * step(0.5, cell.y);
    float h = bmHash12(cell + vFace.w * 113.0);
    float h2 = fract(h * 47.3);
    float lit = step(1.0 - uWinLit, h);
    float aa = clamp(max(fwidth(vFace.x) / cs.x, fwidth(vFace.y) / cs.y) * 1.6, 0.0, 1.0);
    float glassAmt = mix(win * 0.8, 0.42, aa);
    float litAmt = mix(win * lit, 0.36 * uWinLit, aa);
    col = mix(col, uAmbSky * 0.45 + uLightCol * 0.05, glassAmt);
    vec3 wc = mix(vec3(1.0, 0.66, 0.36), vec3(0.78, 0.88, 1.0), step(0.72, h2)) * (0.45 + h2);
    emis = wc * litAmt * uWinLight * 1.5;
  }
  #endif
  col += alb * uFlashCol * uFlash * 0.25;
  float d = distance(vW, cameraPosition);
  float dens = mix(uFogNear, uFogFar, smoothstep(30.0, 420.0, d));
  float fg = 1.0 - exp(-pow(dens * d, 2.0));
  col = mix(col, uFogCol, min(fg, uMaxHaze));
  col += emis * exp(-pow(uFogFar * d * 0.8, 2.0));
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const LIGHTS_VERT = /* glsl */ `
attribute vec3 aCol;
attribute vec4 aLight;
uniform float uTime;
uniform float uPxScale;
uniform float uFogFar;
uniform float uVis;
varying vec3 vC;
void main(){
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float d = max(-mv.z, 1.0);
  float ph = uTime * aLight.y + aLight.z;
  float I = 1.0;
  if (aLight.w > 2.5) I = step(fract(ph), 0.05) * 2.5;
  else if (aLight.w > 1.5) I = 0.72 + 0.28 * sin(ph * 6.2831) * sin(ph * 2.31 + 1.0);
  else if (aLight.w > 0.5) I = smoothstep(0.0, 0.06, fract(ph)) * (1.0 - smoothstep(0.4, 0.48, fract(ph)));
  float fogK = exp(-pow(uFogFar * d * 0.75, 2.0));
  vC = aCol * I * fogK * uVis;
  gl_PointSize = clamp(aLight.x * uPxScale / d, 1.5, 40.0);
  gl_Position = projectionMatrix * mv;
  if (I * fogK * uVis < 0.004) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`;
const LIGHTS_FRAG = /* glsl */ `
varying vec3 vC;
void main(){
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(q, q);
  float a = exp(-r2 * 6.0) * 0.55 + exp(-r2 * 38.0);
  gl_FragColor = vec4(vC * a, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const BILLBOARD_VERT = /* glsl */ `
uniform vec2 uLean;
varying vec2 vUv;
varying float vDist;
void main(){
  vUv = uv;
  vec3 p = position;
  vec4 wp = modelMatrix * vec4(p, 1.0);
  wp.xz += uLean * uv.y * uv.y;
  vDist = distance(wp.xyz, cameraPosition);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;
const FLAME_FRAG = /* glsl */ `
uniform float uTime;
uniform float uSeed;
uniform float uI;
uniform float uFogFar;
varying vec2 vUv;
varying float vDist;
${BM_NOISE_GLSL}
void main(){
  vec2 uv = vUv;
  float n = bmFbm(vec2(uv.x * 3.0 + uSeed, uv.y * 2.2 - uTime * 2.6), 4);
  float x = (uv.x - 0.5) * 2.0 + (n - 0.5) * 0.7 * uv.y;
  float width = mix(0.62, 0.04, pow(uv.y, 0.8));
  float body = 1.0 - smoothstep(width * 0.45, width, abs(x));
  body *= smoothstep(0.0, 0.07, uv.y) * (1.0 - smoothstep(0.45 + n * 0.45, 1.0, uv.y));
  float flick = 0.82 + 0.18 * sin(uTime * 17.0 + uSeed * 5.0) * sin(uTime * 6.3 + uSeed);
  float core = smoothstep(0.35, 0.95, body) * (1.0 - uv.y);
  vec3 col = mix(vec3(1.0, 0.3, 0.04), vec3(1.0, 0.82, 0.5), core);
  float fogK = exp(-pow(uFogFar * vDist * 0.7, 2.0));
  gl_FragColor = vec4(col * body * uI * flick * fogK, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;
const SMOKE_FRAG = /* glsl */ `
uniform float uTime;
uniform float uSeed;
uniform vec3 uSmokeCol;
uniform vec3 uFireCol;
uniform float uFire;
uniform vec3 uFogCol;
uniform float uFogFar;
uniform float uFogNear;
varying vec2 vUv;
varying float vDist;
${BM_NOISE_GLSL}
void main(){
  vec2 uv = vUv;
  float n = bmFbm(vec2(uv.x * 2.4 + uSeed, uv.y * 3.0 - uTime * 0.12), 5);
  float w = mix(0.22, 0.5, uv.y);
  float x = abs(uv.x - 0.5 + (n - 0.5) * 0.3);
  float shape = 1.0 - smoothstep(w * 0.4, w, x);
  shape *= smoothstep(0.0, 0.08, uv.y) * (1.0 - smoothstep(0.55, 1.0, uv.y));
  float a = shape * smoothstep(0.32, 0.7, n) * 0.85;
  vec3 col = uSmokeCol * (0.7 + 0.6 * n) + uFireCol * uFire * pow(1.0 - uv.y, 6.0);
  float dens = mix(uFogNear, uFogFar, smoothstep(30.0, 420.0, vDist));
  col = mix(col, uFogCol, min(1.0 - exp(-pow(dens * vDist, 2.0)), 0.9));
  gl_FragColor = vec4(col, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const SEA_VERT = /* glsl */ `
varying vec3 vW;
void main(){
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vW = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;
const SEA_FRAG = /* glsl */ `
uniform float uTime;
uniform vec3 uDeep;
uniform vec3 uAmbSky;
uniform float uChop;
uniform vec3 uLightDir;
uniform vec3 uLightRad;
uniform vec3 uFogCol;
uniform float uFogNear;
uniform float uFogFar;
varying vec3 vW;
${BM_NOISE_GLSL}
${BM_SKY_GLSL}
vec2 wv(vec2 p, vec2 d, float k, float a, float s, float t){ float ph = dot(p, d) * k + t * s; return d * (k * a * cos(ph)); }
vec2 seaGrad(vec2 p, float t){
  vec2 g = wv(p, vec2(0.958, 0.287), 0.35, 0.22, 1.1, t);
  g += wv(p, vec2(0.759, -0.651), 0.52, 0.14, 1.4, t);
  g += wv(p, vec2(-0.371, 0.928), 0.9, 0.07, 1.9, t);
  g += wv(p, vec2(0.217, 0.976), 1.7, 0.035, 2.6, t);
  g += wv(p, vec2(-0.949, -0.316), 3.1, 0.018, 3.4, t);
  vec2 q = p * 0.7 + vec2(t * 0.35, t * 0.21);
  float e = 0.18;
  float n0 = bmNoise(q);
  g += vec2(bmNoise(q + vec2(e, 0.0)) - n0, bmNoise(q + vec2(0.0, e)) - n0) / e * 0.09;
  vec2 q2 = p * 2.3 - vec2(t * 0.6, t * 0.4);
  float m0 = bmNoise(q2);
  g += vec2(bmNoise(q2 + vec2(e, 0.0)) - m0, bmNoise(q2 + vec2(0.0, e)) - m0) / e * 0.035;
  return g * uChop;
}
void main(){
  float d = distance(vW, cameraPosition);
  vec2 g = seaGrad(vW.xz, uTime) / (1.0 + d * 0.006);
  vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
  vec3 V = normalize(cameraPosition - vW);
  vec3 R = reflect(-V, n);
  R.y = max(R.y, 0.015);
  R = normalize(R);
  float fres = 0.02 + 0.98 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
  vec3 refl = bmSky(R, 0.0);
  vec3 body = uDeep * (uAmbSky * 2.2 + uLightRad * max(uLightDir.y, 0.0) * 0.12);
  vec3 col = mix(body, refl, fres);
  float sp = max(dot(R, uLightDir), 0.0);
  col += uLightRad * (pow(sp, 900.0) * 5.0 + pow(sp, 80.0) * 0.18) * smoothstep(-0.02, 0.05, uLightDir.y);
  col += uFlashCol * uFlash * fres * 0.6;
  float dens = mix(uFogNear, uFogFar, smoothstep(30.0, 420.0, d));
  col = mix(col, uFogCol, min(1.0 - exp(-pow(dens * d, 2.0)), 0.985));
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// =====================================================================================
// Geometry builder for merged backdrop structures (one draw call per category)
// =====================================================================================

class GeoBuilder {
  constructor() { this.p = []; this.n = []; this.c = []; this.f = []; this.i = []; }
  get count() { return this.p.length / 3; }
  v(x, y, z, nx, ny, nz, col, fu = 0, fv = 0, fk = 0, fs = 0) {
    this.p.push(x, y, z); this.n.push(nx, ny, nz); this.c.push(col.r, col.g, col.b); this.f.push(fu, fv, fk, fs);
    return this.p.length / 3 - 1;
  }
  /** Box standing on (x, y, z), size w (local x) h d (local z), rotated by yaw. kind: window pattern 0 none, 1 office, 2 residential. */
  box(x, y, z, w, h, d, yaw, col, kind = 0, seed = 0, topCol = null) {
    const cs = Math.cos(yaw), sn = Math.sin(yaw);
    const W = w / 2, D = d / 2;
    const tr = (lx, lz) => [x + lx * cs + lz * sn, z - lx * sn + lz * cs];
    const faces = [
      [[-W, D], [W, D], [0, 1], w], [[W, -D], [-W, -D], [0, -1], w],
      [[W, D], [W, -D], [1, 0], d], [[-W, -D], [-W, D], [-1, 0], d],
    ];
    for (const [a, b, nn, width] of faces) {
      const [ax, az] = tr(a[0], a[1]), [bx, bz] = tr(b[0], b[1]);
      const nx = nn[0] * cs + nn[1] * sn, nz = -nn[0] * sn + nn[1] * cs;
      const i0 = this.v(ax, y, az, nx, 0, nz, col, 0, 0, kind, seed);
      const i1 = this.v(bx, y, bz, nx, 0, nz, col, width, 0, kind, seed);
      const i2 = this.v(bx, y + h, bz, nx, 0, nz, col, width, h, kind, seed);
      const i3 = this.v(ax, y + h, az, nx, 0, nz, col, 0, h, kind, seed);
      this.i.push(i0, i1, i2, i0, i2, i3);
    }
    const tc = topCol || col;
    const c0 = tr(-W, D), c1 = tr(W, D), c2 = tr(W, -D), c3 = tr(-W, -D);
    const t0 = this.v(c0[0], y + h, c0[1], 0, 1, 0, tc), t1 = this.v(c1[0], y + h, c1[1], 0, 1, 0, tc);
    const t2 = this.v(c2[0], y + h, c2[1], 0, 1, 0, tc), t3 = this.v(c3[0], y + h, c3[1], 0, 1, 0, tc);
    this.i.push(t0, t1, t2, t0, t2, t3);
  }
  /** Truncated cone / cylinder standing on (x, y, z). */
  cyl(x, y, z, r0, r1, h, seg, col, cap = true, topCol = null) {
    const base = this.count;
    const slope = (r0 - r1) / h;
    for (let s = 0; s <= seg; s++) {
      const a = (s / seg) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      const nl = Math.hypot(1, slope);
      this.v(x + ca * r0, y, z + sa * r0, ca / nl, slope / nl, sa / nl, col);
      this.v(x + ca * r1, y + h, z + sa * r1, ca / nl, slope / nl, sa / nl, col);
    }
    for (let s = 0; s < seg; s++) {
      const a = base + s * 2;
      this.i.push(a, a + 1, a + 3, a, a + 3, a + 2);
    }
    if (cap && r1 > 0.01) {
      const tc = topCol || col;
      const ctr = this.v(x, y + h, z, 0, 1, 0, tc);
      const ring = this.count;
      for (let s = 0; s <= seg; s++) { const a = (s / seg) * Math.PI * 2; this.v(x + Math.cos(a) * r1, y + h, z + Math.sin(a) * r1, 0, 1, 0, tc); }
      for (let s = 0; s < seg; s++) this.i.push(ctr, ring + s + 1, ring + s);
    }
  }
  /** Extruded convex-ish footprint (points [[x,z],...] CCW from above) from y0 to y1. */
  prism(pts, y0, y1, col, topCol = null) {
    const nPts = pts.length;
    for (let k = 0; k < nPts; k++) {
      const a = pts[k], b = pts[(k + 1) % nPts];
      const ex = b[0] - a[0], ez = b[1] - a[1], el = Math.hypot(ex, ez) || 1;
      const nx = ez / el, nz = -ex / el;
      const i0 = this.v(a[0], y0, a[1], nx, 0, nz, col), i1 = this.v(b[0], y0, b[1], nx, 0, nz, col);
      const i2 = this.v(b[0], y1, b[1], nx, 0, nz, col), i3 = this.v(a[0], y1, a[1], nx, 0, nz, col);
      this.i.push(i0, i2, i1, i0, i3, i2);
    }
    const tc = topCol || col;
    const t0 = this.count;
    for (const p of pts) this.v(p[0], y1, p[1], 0, 1, 0, tc);
    for (let k = 1; k < nPts - 1; k++) this.i.push(t0, t0 + k + 1, t0 + k);
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('aCol', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('aFace', new THREE.Float32BufferAttribute(this.f, 4));
    g.setIndex(this.count > 65535 ? new THREE.Uint32BufferAttribute(this.i, 1) : new THREE.Uint16BufferAttribute(this.i, 1));
    g.computeBoundingSphere();
    return g;
  }
}

class LightBuilder {
  constructor() { this.p = []; this.c = []; this.l = []; }
  /** mode: 0 steady, 1 blink, 2 flicker, 3 strobe */
  add(x, y, z, color, size = 2, mode = 0, freq = 1, phase = 0, intensity = 1) {
    const c = new THREE.Color(color).multiplyScalar(intensity);
    this.p.push(x, y, z); this.c.push(c.r, c.g, c.b); this.l.push(size, freq, phase, mode);
  }
  get count() { return this.p.length / 3; }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('aCol', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('aLight', new THREE.Float32BufferAttribute(this.l, 4));
    g.computeBoundingSphere();
    return g;
  }
}

// =====================================================================================
// Quality tables
// =====================================================================================

const SHADOW_Q = { low: { size: 1024, half: 28 }, medium: { size: 2048, half: 32 }, high: { size: 2048, half: 36 }, ultra: { size: 4096, half: 42 } };
const TERRAIN_Q = { low: [96, 28], medium: [144, 36], high: [192, 44], ultra: [256, 56] };
const TREE_Q = { low: 0.4, medium: 0.7, high: 1, ultra: 1.35 };

const UP = new THREE.Vector3(0, 1, 0);

// =====================================================================================
// System
// =====================================================================================

// Height-fog falloff (per metre) and forward in-scatter strength per weather / time of day.
// Missions can override with look.fogFalloff / look.scatter.
const FOG_FALLOFF = { clear: 0.016, rain: 0.02, storm: 0.018, snow: 0.02, sandstorm: 0.011, fog: 0.05 };
const SCATTER = { clear: 0.55, rain: 0.22, storm: 0.15, snow: 0.35, sandstorm: 1.15, fog: 0.6 };
const SCATTER_TOD = { dawn: 1.7, dusk: 1.7, day: 1, night: 0.6 };

export function createEnvironmentSystem() {
  installAtmosphereChunks();
  let ctxRef = null;
  let fogBase = null;
  let root = null;               // everything owned per mission
  let built = false;
  let look = null;
  let trash = [];
  let envRT = null;
  let weather = null;
  let quality = 'high';
  let shadowsSetting = 'high';
  let time = 0;
  let shelterTimer = 0;
  let sheltered = false;
  let wetness = 0;
  let baseHemiI = 1;

  // lights (persist across missions; reconfigured per mission)
  let sun = null, hemi = null, flashLight = null;
  const sunDir = new THREE.Vector3(0, 1, 0);      // toward the sun/moon (lighting)
  const shadowDir = new THREE.Vector3(0, 1, 0);   // elevation-clamped for usable shadows
  const skyU = createSkyUniforms();
  const shared = {                               // shared by backdrop/sea/weather shaders
    uTime: { value: 0 },
    uLightDir: { value: new THREE.Vector3(0, 1, 0) },
    uLightCol: { value: new THREE.Color() },
    uLightRad: { value: new THREE.Color() },
    uAmbSky: { value: new THREE.Color() },
    uAmbGround: { value: new THREE.Color() },
    uFogCol: { value: new THREE.Color() },
    uFogNear: { value: 0.01 },
    uFogFar: { value: 0.003 },
    uFogDensity: { value: 0.01 },
    uMaxHaze: { value: 0.94 },
    uFlash: { value: 0 },
    uFlashCol: skyU.uFlashCol,
    uWinLight: { value: 1 },
    uWinLit: { value: 0.3 },
    uPxScale: { value: 600 },
    uVis: { value: 1 },
  };

  const billboards = [];   // meshes that face the camera around Y
  const bobbers = [];      // anchored ships
  const tmpV = new THREE.Vector3();
  const tmpC = new THREE.Vector3();
  const rayO = { x: 0, y: 0, z: 0 };
  const rayD = { x: 0, y: 1, z: 0 };
  const capPos = { x: 0, y: 0, z: 0 };
  const _right = new THREE.Vector3(), _upv = new THREE.Vector3();

  const track = (o) => { trash.push(o); return o; };

  function ensureLights(ctx) {
    if (sun) return;
    sun = new THREE.DirectionalLight(0xffffff, 1);
    sun.name = 'sun';
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.03;
    hemi = new THREE.HemisphereLight(0xbfd4ff, 0x3a3020, 1);
    hemi.name = 'hemi_fill';
    flashLight = new THREE.DirectionalLight(0xc9d4ff, 0);
    flashLight.name = 'lightning';
    flashLight.castShadow = false;
    flashLight.visible = false;
    ctx.scene.add(sun, sun.target, hemi, flashLight, flashLight.target);
  }

  function configureShadows() {
    if (!sun) return;
    const q = SHADOW_Q[quality] || SHADOW_Q.high;
    const enabled = shadowsSetting !== 'off';
    let size = q.size;
    if (shadowsSetting === 'low') size = Math.max(1024, size / 2);
    sun.castShadow = enabled;
    if (sun.shadow.mapSize.x !== size) {
      sun.shadow.mapSize.set(size, size);
      if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
    }
    const cam = sun.shadow.camera;
    cam.left = -q.half; cam.right = q.half; cam.top = q.half; cam.bottom = -q.half;
    cam.near = 1; cam.far = 420;
    cam.updateProjectionMatrix();
    sun.shadow.normalBias = 0.02 + (q.half * 2 / size) * 0.6;
  }

  /** Texel-snapped shadow frustum centred slightly ahead of the camera. */
  function followShadow(focus) {
    const q = SHADOW_Q[quality] || SHADOW_Q.high;
    const size = sun.shadow.mapSize.x || 2048;
    const texel = (q.half * 2) / size;
    _right.crossVectors(UP, shadowDir);
    if (_right.lengthSq() < 1e-6) _right.set(1, 0, 0);
    _right.normalize();
    _upv.crossVectors(shadowDir, _right);
    const cx = focus.dot(_right), cy = focus.dot(_upv), cz = focus.dot(shadowDir);
    const sx = Math.floor(cx / texel) * texel, sy = Math.floor(cy / texel) * texel;
    tmpC.copy(_right).multiplyScalar(sx).addScaledVector(_upv, sy).addScaledVector(shadowDir, cz);
    sun.target.position.copy(tmpC);
    sun.position.copy(tmpC).addScaledVector(shadowDir, 200);
    sun.target.updateMatrixWorld();
    sun.updateMatrixWorld();
  }

  function disposeMission(ctx) {
    weather?.dispose(); weather = null;
    if (root) { root.removeFromParent(); root = null; }
    for (const t of trash) t.dispose?.();
    trash = [];
    billboards.length = 0; bobbers.length = 0;
    fogBase = null;
    if (envRT) { if (ctx?.scene?.environment === envRT.texture) ctx.scene.environment = null; envRT.dispose(); envRT = null; }
    built = false;
  }

  function makeBackdropMaterial(defines = {}, extra = {}) {
    const m = new THREE.ShaderMaterial({
      name: 'bm_backdrop',
      defines,
      uniforms: {
        uLightDir: shared.uLightDir, uLightCol: shared.uLightCol, uAmbSky: shared.uAmbSky, uAmbGround: shared.uAmbGround,
        uFogCol: shared.uFogCol, uFogNear: shared.uFogNear, uFogFar: shared.uFogFar, uMaxHaze: shared.uMaxHaze,
        uFlash: shared.uFlash, uFlashCol: shared.uFlashCol, uWinLight: shared.uWinLight, uWinLit: shared.uWinLit,
        uTerrA: { value: new THREE.Color(extra.a ?? 0x888888) }, uTerrB: { value: new THREE.Color(extra.b ?? 0x666666) },
        uTerrC: { value: new THREE.Color(extra.c ?? 0x555555) }, uSnow: { value: extra.snow ?? 0 }, uSnowLine: { value: extra.snowLine ?? 0 },
        uRockSlope: { value: extra.rockSlope ?? 0.45 }, uRipple: { value: extra.ripple ?? 0 },
      },
      vertexShader: BACKDROP_VERT,
      fragmentShader: BACKDROP_FRAG,
      fog: false,
    });
    return track(m);
  }

  // ---------------------------------------------------------------------------------
  // build per mission
  // ---------------------------------------------------------------------------------

  function applyLook(ctx, L) {
    const scene = ctx.scene;
    // directions
    dirFromAngles(L.sunAz, L.sunEl, sunDir);
    dirFromAngles(L.sunAz, Math.max(L.sunEl, 14), shadowDir);
    skyU.uSunDir.value.copy(L.isNight ? dirFromAngles(L.sunAz + 140, -20) : sunDir);
    skyU.uMoonDir.value.copy(L.isNight ? sunDir : dirFromAngles(L.sunAz + 160, -30));
    if (L.isNight) skyU.uSunDir.value.copy(sunDir); // moon halo uses the "sun" glow path
    applyLookToSky(skyU, L);

    // lights
    sun.color.set(L.sunColor);
    sun.intensity = L.sunI;
    hemi.color.set(L.hemiSky);
    hemi.groundColor.set(L.hemiGround);
    hemi.intensity = baseHemiI = L.hemiI;
    configureShadows();

    // fog
    const fogCol = new THREE.Color(L.fogColor);
    scene.fog = new THREE.FogExp2(fogCol.getHex(), L.fogDensity);
    scene.background = fogCol.clone();
    shared.uFogCol.value.copy(fogCol);
    shared.uFogNear.value = L.fogDensity;
    shared.uFogDensity.value = L.fogDensity;
    shared.uFogFar.value = L.fogDensity * (L.farHazeScale ?? 0.3);
    shared.uMaxHaze.value = L.maxHaze ?? 0.94;

    // atmosphere for scene materials: height falloff + sun/moon in-scatter in the fog colour
    const w = L.weather || 'clear';
    const falloff = L.fogFalloff ?? (FOG_FALLOFF[w] ?? 0.016) * (L.isNight && w === 'clear' ? 1.6 : 1);
    const scatter = L.scatter ?? (SCATTER[w] ?? 0.5) * (SCATTER_TOD[L.timeOfDay] ?? 1);
    const sc = new THREE.Color(L.sunColor);
    const lum = (c) => c.r * 0.2126 + c.g * 0.7152 + c.b * 0.0722;
    sc.multiplyScalar((lum(fogCol) + 0.004) * 1.5 / Math.max(1e-3, lum(sc)));
    setAtmosphere({ falloff, base: fogBase ?? 0, minTerm: w === 'fog' || w === 'sandstorm' ? 0.4 : 0.22, sunDir, scatter: L.sunEl < -2 ? 0 : scatter, sunColor: sc });

    // backdrop lighting (mirrors three's Lambert scale so far geometry sits with near)
    shared.uLightDir.value.copy(sunDir);
    shared.uLightCol.value.set(L.sunColor).multiplyScalar(L.sunI / Math.PI);
    shared.uLightRad.value.set(L.sunColor).multiplyScalar(L.sunI);
    const skyAvg = new THREE.Color(L.horizon).lerp(new THREE.Color(L.zenith), 0.4).multiplyScalar(L.envI);
    shared.uAmbSky.value.copy(skyAvg).add(new THREE.Color(L.hemiSky).multiplyScalar(L.hemiI / Math.PI));
    shared.uAmbGround.value.set(L.ground).multiplyScalar(L.envI * 0.6).add(new THREE.Color(L.hemiGround).multiplyScalar(L.hemiI / Math.PI));
    shared.uWinLight.value = L.isNight ? 1 : L.timeOfDay === 'dusk' || L.timeOfDay === 'dawn' ? 0.45 : 0;
    shared.uWinLit.value = L.isNight ? 0.32 : 0.18;
    shared.uVis.value = L.isNight ? 1 : L.timeOfDay === 'day' ? (L.weather === 'clear' ? 0.25 : 0.5) : 0.75;
  }

  function build(ctx, mission, level) {
    const L = look;
    root = new THREE.Group();
    root.name = 'environment';
    ctx.scene.add(root);

    // sky dome
    const dome = createSkyDome(skyU);
    track(dome.geometry); track(dome.material);
    root.add(dome);

    // bounds
    const b = level?.bounds || { min: { x: -100, z: -100 }, max: { x: 100, z: 100 } };
    const cx = (b.min.x + b.max.x) / 2, cz = (b.min.z + b.max.z) / 2;
    const hx = Math.max(10, (b.max.x - b.min.x) / 2), hz = Math.max(10, (b.max.z - b.min.z) / 2);
    const edge = (th) => { const s = Math.abs(Math.sin(th)), c = Math.abs(Math.cos(th)); return Math.min(s > 1e-4 ? hx / s : 1e9, c > 1e-4 ? hz / c : 1e9); };
    const at = (th, dist) => ({ x: cx + Math.sin(th) * dist, z: cz + Math.cos(th) * dist });
    const maxR = 1280;
    const seed = strHash(`${level?.id || 'x'}:bm`);
    const rand = mulberry(seed);
    const N = makeNoise(seed & 0xffff);
    const B = { level, mission, L, cx, cz, hx, hz, edge, at, maxR, rand, N, ctx };

    // azimuth helpers relative to markers (sea side for the harbor, etc.)
    const mk = (name) => level?.markers?.[name];
    const angleTo = (m) => (m ? Math.atan2(m.x - cx, m.z - cz) : null);
    B.angleTo = angleTo; B.mk = mk;

    const geo = new GeoBuilder();
    const winGeo = new GeoBuilder();
    const lights = new LightBuilder();
    B.geo = geo; B.winGeo = winGeo; B.lights = lights;

    const id = level?.id || '';
    if (id === 'harbor') buildHarbor(B);
    else if (id === 'town') buildDesert(B, 'town');
    else if (id === 'refinery') buildDesert(B, 'refinery');
    else if (id === 'mountain') buildMountain(B);
    else if (id === 'city') buildCity(B);
    else if (id === 'facility') buildFacility(B);
    else buildGenericHills(B);

    if (geo.count) { const m = new THREE.Mesh(track(geo.build()), makeBackdropMaterial()); m.name = 'backdrop_structures'; finalizeStatic(m); root.add(m); }
    if (winGeo.count) { const m = new THREE.Mesh(track(winGeo.build()), makeBackdropMaterial({ WINDOWS: 1 })); m.name = 'backdrop_buildings'; finalizeStatic(m); root.add(m); }
    if (lights.count) {
      const lm = track(new THREE.ShaderMaterial({
        name: 'bm_backdrop_lights',
        uniforms: { uTime: shared.uTime, uPxScale: shared.uPxScale, uFogFar: shared.uFogFar, uVis: shared.uVis },
        vertexShader: LIGHTS_VERT, fragmentShader: LIGHTS_FRAG,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
      }));
      const pts = new THREE.Points(track(lights.build()), lm);
      pts.name = 'backdrop_lights';
      pts.frustumCulled = false;
      pts.renderOrder = 5;
      finalizeStatic(pts);
      root.add(pts);
    }

    // environment map (sky + motivated accents) for PBR reflections
    const accents = [];
    const landAz = B.landAngle != null ? B.landAngle : 0;
    for (const a of L.accents || []) {
      const baseAz = a.from === 'land' ? THREE.MathUtils.radToDeg(Math.PI + landAz) : a.from === 'sea' ? THREE.MathUtils.radToDeg(Math.PI + landAz + Math.PI) : a.az || 0;
      const n = a.n || 1;
      for (let k = 0; k < n; k++) {
        const az = n > 1 ? baseAz - (a.spread || 60) / 2 + ((a.spread || 60) * k) / (n - 1) : baseAz;
        accents.push({ azimuth: az, elevation: a.el ?? 3, width: a.w ?? 14, height: a.h ?? 3, color: a.color, intensity: a.intensity ?? 1 });
      }
    }
    // sky glow direction (world space, flattened) follows the same convention
    if (L.glowFrom === 'land' && B.landAngle != null) skyU.uGlowDir.value.set(Math.sin(B.landAngle), 0, Math.cos(B.landAngle));
    else if (B.glowAngle != null) skyU.uGlowDir.value.set(Math.sin(B.glowAngle), 0, Math.cos(B.glowAngle));
    else skyU.uGlowDir.value.set(1, 0, 0);
    envRT = buildEnvironmentMap(ctx.gfx?.renderer, skyU, accents);
    if (envRT) {
      ctx.scene.environment = envRT.texture;
      if ('environmentIntensity' in ctx.scene) ctx.scene.environmentIntensity = L.envI;
    }

    // weather
    const wType = mission?.weather || 'clear';
    if (wType !== 'clear') {
      weather = createWeather({ type: wType, look: L, quality, shared });
      root.add(weather.group);
    }
    built = true;
  }

  function finalizeStatic(o) {
    o.castShadow = false; o.receiveShadow = false;
    o.matrixAutoUpdate = false; o.updateMatrix();
  }

  // ---------------------------------------------------------------------------------
  // terrain ring hugging the bounds rectangle
  // ---------------------------------------------------------------------------------
  function terrainRing(B, { pad = 4, outer = B.maxR, heightFn, palette, power = 1.8, name = 'backdrop_terrain' }) {
    const [segs, rings] = TERRAIN_Q[quality] || TERRAIN_Q.high;
    const nv = (segs + 1) * (rings + 1);
    const pos = new Float32Array(nv * 3);
    let k = 0;
    for (let s = 0; s <= segs; s++) {
      const th = (s / segs) * Math.PI * 2;
      const e = B.edge(th);
      const inner = e + pad;
      const out = Math.max(Math.min(outer, B.maxR), inner + 150);
      const sn = Math.sin(th), cs = Math.cos(th);
      for (let r = 0; r <= rings; r++) {
        const t = r / rings;
        const d = inner + (out - inner) * Math.pow(t, power);
        const x = B.cx + sn * d, z = B.cz + cs * d;
        pos[k++] = x; pos[k++] = heightFn(x, z, d - e, th); pos[k++] = z;
      }
    }
    const idx = [];
    for (let s = 0; s < segs; s++) {
      for (let r = 0; r < rings; r++) {
        const a = s * (rings + 1) + r, b2 = (s + 1) * (rings + 1) + r;
        idx.push(a, a + 1, b2, a + 1, b2 + 1, b2);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    g.setAttribute('aCol', new THREE.BufferAttribute(new Float32Array(nv * 3).fill(1), 3));
    g.setAttribute('aFace', new THREE.BufferAttribute(new Float32Array(nv * 4), 4));
    track(g);
    const mesh = new THREE.Mesh(g, makeBackdropMaterial({ TERRAIN: 1 }, palette));
    mesh.name = name;
    finalizeStatic(mesh);
    mesh.receiveShadow = false;
    root.add(mesh);
    return mesh;
  }

  /** Terrain height at a world point for a given heightFn (for placing props on terrain). */
  function heightAt(B, heightFn, x, z) {
    const th = Math.atan2(x - B.cx, z - B.cz);
    const d = Math.hypot(x - B.cx, z - B.cz);
    return heightFn(x, z, d - B.edge(th), th);
  }

  // ---------------------------------------------------------------------------------
  // shared props
  // ---------------------------------------------------------------------------------
  const C = (hex) => new THREE.Color(hex);

  function pylonsLine(B, x0, z0, x1, z1, hFn, { count = 7, height = 28, col = C('#3c3f42'), wire = C('#1a1b1d') } = {}) {
    const g = B.geo;
    const yaw = Math.atan2(x1 - x0, z1 - z0);
    const tops = [];
    for (let i = 0; i < count; i++) {
      const t = i / (count - 1);
      const x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t;
      const y = hFn(x, z) - 0.5;
      // lattice mast read as tapered core + cross arms
      g.cyl(x, y, z, 1.4, 0.35, height, 4, col, false);
      g.box(x, y + height * 0.82, z, 9, 0.5, 0.6, yaw + Math.PI / 2, col);
      g.box(x, y + height * 0.64, z, 7, 0.45, 0.5, yaw + Math.PI / 2, col);
      tops.push([x, y + height * 0.82, z, yaw]);
    }
    // catenary cables (thin unlit ribbons so they hold up at distance)
    const lineGeo = new GeoBuilder();
    for (let i = 0; i < tops.length - 1; i++) {
      const [ax, ay, az, yw] = tops[i], [bx, by, bz] = tops[i + 1];
      for (const off of [-4, 0, 4]) {
        const ox = Math.cos(yw) * off, oz = -Math.sin(yw) * off;
        const span = Math.hypot(bx - ax, bz - az);
        const sag = span * 0.035;
        let prev = null;
        for (let s = 0; s <= 10; s++) {
          const t = s / 10;
          const p = [ax + ox + (bx - ax) * t, ay - 0.3 + (by - ay) * t - Math.sin(t * Math.PI) * sag, az + oz + (bz - az) * t];
          if (prev) {
            const base = lineGeo.count;
            lineGeo.v(prev[0], prev[1], prev[2], 0, 1, 0, wire); lineGeo.v(p[0], p[1], p[2], 0, 1, 0, wire);
            lineGeo.v(p[0], p[1] - 0.09, p[2], 0, 1, 0, wire); lineGeo.v(prev[0], prev[1] - 0.09, prev[2], 0, 1, 0, wire);
            lineGeo.i.push(base, base + 1, base + 2, base, base + 2, base + 3, base, base + 2, base + 1, base, base + 3, base + 2);
          }
          prev = p;
        }
      }
    }
    if (lineGeo.count) {
      const m = new THREE.Mesh(track(lineGeo.build()), makeBackdropMaterial({ UNLIT: 1 }));
      m.name = 'power_lines';
      finalizeStatic(m);
      root.add(m);
    }
  }

  function addFlame(x, y, z, w, h, intensity = 6, seed = Math.random() * 10) {
    const g = track(new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0));
    const m = track(new THREE.ShaderMaterial({
      name: 'bm_flame',
      uniforms: { uTime: shared.uTime, uSeed: { value: seed }, uI: { value: intensity }, uFogFar: shared.uFogFar, uLean: { value: new THREE.Vector2(look.wind[0] * 0.25, look.wind[1] * 0.25) } },
      vertexShader: BILLBOARD_VERT, fragmentShader: FLAME_FRAG,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide,
    }));
    const mesh = new THREE.Mesh(g, m);
    mesh.position.set(x, y, z); mesh.scale.set(w, h, 1);
    mesh.renderOrder = 6; mesh.frustumCulled = false;
    root.add(mesh); billboards.push(mesh);
    return mesh;
  }

  function addSmoke(x, y, z, w, h, { col = '#2a2624', fire = 0, seed = Math.random() * 10 } = {}) {
    const g = track(new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0));
    const m = track(new THREE.ShaderMaterial({
      name: 'bm_smoke',
      uniforms: {
        uTime: shared.uTime, uSeed: { value: seed }, uSmokeCol: { value: C(col) }, uFireCol: { value: C('#ff6a24').multiplyScalar(2) }, uFire: { value: fire },
        uFogCol: shared.uFogCol, uFogFar: shared.uFogFar, uFogNear: shared.uFogNear,
        uLean: { value: new THREE.Vector2(look.wind[0] * h * 0.05, look.wind[1] * h * 0.05) },
      },
      vertexShader: BILLBOARD_VERT, fragmentShader: SMOKE_FRAG,
      transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide,
    }));
    const mesh = new THREE.Mesh(g, m);
    mesh.position.set(x, y, z); mesh.scale.set(w, h, 1);
    mesh.renderOrder = 4; mesh.frustumCulled = false;
    root.add(mesh); billboards.push(mesh);
    return mesh;
  }

  function flareStack(B, x, y, z, h, { lights = true } = {}) {
    const g = B.geo;
    g.cyl(x, y, z, 1.6, 1.1, h, 10, C('#6d6a66'), true, C('#3a3836'));
    g.box(x, y + h * 0.5, z, 3.2, 0.5, 3.2, 0, C('#5a5652'));
    g.box(x, y + h - 2, z, 3.0, 0.5, 3.0, 0.3, C('#5a5652'));
    const fl = B.rand();
    addFlame(x, y + h - 0.3, z, 5 + fl * 3, 13 + fl * 7, 7, fl * 10);
    addSmoke(x, y + h + 8, z, 22, 80, { col: '#1e1b19', fire: 0.35, seed: fl * 30 });
    B.lights.add(x, y + h + 4, z, '#ff8a2a', 26, 2, 0.6 + fl, fl * 10, 1.6); // glow halo around the flame
    if (lights) B.lights.add(x, y + h * 0.5 + 0.6, z, '#ff2020', 2.2, 1, 0.75, fl * 4, 3);
  }

  function addStars(B, n) { /* the sky shader owns stars; kept for API symmetry */ return n; }

  // ---------------------------------------------------------------------------------
  // per-level backdrops
  // ---------------------------------------------------------------------------------

  function buildSea(B) {
    const L = B.L;
    const g = track(new THREE.PlaneGeometry(4200, 4200, 1, 1).rotateX(-Math.PI / 2));
    const deep = L.isNight ? C('#06141a') : L.timeOfDay === 'day' ? C('#14313a') : C('#10262e');
    const m = track(new THREE.ShaderMaterial({
      name: 'bm_sea',
      uniforms: {
        ...skyU, uDetail: { value: 0 },
        uTime: shared.uTime, uDeep: { value: deep }, uAmbSky: shared.uAmbSky,
        uChop: { value: L.weather === 'storm' ? 2.4 : L.weather === 'rain' ? 1.5 : 1.0 },
        uLightDir: shared.uLightDir, uLightRad: shared.uLightRad,
        uFogCol: shared.uFogCol, uFogNear: shared.uFogNear, uFogFar: shared.uFogFar,
      },
      vertexShader: SEA_VERT, fragmentShader: SEA_FRAG, fog: false,
    }));
    const sea = new THREE.Mesh(g, m);
    sea.name = 'sea';
    sea.position.set(B.cx, -0.9, B.cz);
    sea.renderOrder = -10;
    finalizeStatic(sea);
    root.add(sea);
  }

  function buildHarbor(B) {
    const { rand, N, L } = B;
    buildSea(B);
    const pierA = B.angleTo(B.mk('pier')) ?? B.angleTo(B.mk('extract'));
    const seaAngle = pierA != null ? pierA : Math.PI;
    const landAngle = seaAngle + Math.PI;
    B.landAngle = landAngle;
    const angDiff = (a, b2) => Math.abs(Math.atan2(Math.sin(a - b2), Math.cos(a - b2)));

    // near quay/land apron on the land side, dropping under the sea elsewhere
    const nearH = (x, z, d, th) => {
      const land = 1 - smooth(1.05, 1.45, angDiff(th, landAngle));
      const lift = -0.45 + N.fbm(x * 0.01, z * 0.01, 2) * 0.1;
      return d < 0 ? -0.45 : THREE.MathUtils.lerp(-6, lift, land) + smooth(220, 360, d) * land * 18 * N.fbm(x * 0.006, z * 0.006, 3);
    };
    terrainRing(B, { pad: -8, outer: 520, heightFn: nearH, power: 1.3, palette: { a: '#3a3a38', b: '#2e302e', c: '#46443e', rockSlope: 0.35 }, name: 'harbor_quay' });

    // far coastline across the bay: hills rising from the water with gaps of open sea
    const farH = (x, z, d, th) => {
      const open = smooth(0.35, 0.8, Math.cos(th - seaAngle)) * 70;
      return -14 + smooth(0, 120, d - 620) * (40 + 110 * N.fbm(x * 0.004, z * 0.004, 4)) - open;
    };
    terrainRing(B, { pad: 620, outer: B.maxR, heightFn: farH, power: 1.2, palette: { a: '#2d3330', b: '#232a26', c: '#3b3d3a', rockSlope: 0.4 }, name: 'harbor_far_shore' });

    // shore lights along the far waterline (towns, roads, a refinery)
    for (let s = 0; s < 360; s += 1.1) {
      const th = THREE.MathUtils.degToRad(s);
      if (Math.cos(th - seaAngle) > 0.55 && rand() < 0.8) continue;
      const e = B.edge(th);
      for (let d = 600; d < 760; d += 6) {
        const p = B.at(th, e + d);
        const h = farH(p.x, p.z, d, th);
        if (h > 0.5) {
          const cluster = N.vn(s * 0.12, 3.3) > 0.45 ? 4 : 1;
          for (let q = 0; q < cluster; q++) {
            const dd = d + rand() * 60, tt = th + (rand() - 0.5) * 0.01;
            const pp = B.at(tt, e + dd);
            const hh = Math.max(1, farH(pp.x, pp.z, dd, tt)) + 1.5 + rand() * 6;
            B.lights.add(pp.x, hh, pp.z, rand() < 0.7 ? '#ffb25a' : '#dfe8ff', 5 + rand() * 4, rand() < 0.1 ? 2 : 0, 0.3 + rand(), rand() * 10, 0.9 + rand() * 0.8);
          }
          break;
        }
      }
    }

    // land side industry: tanks, sheds, gantry cranes, a stack with obstruction lights
    const g = B.geo;
    for (let i = 0; i < 26; i++) {
      const th = landAngle + (rand() - 0.5) * 1.9;
      const e = B.edge(th);
      const p = B.at(th, e + 40 + rand() * 200);
      const k = rand();
      if (k < 0.35) {
        const r = 7 + rand() * 7;
        g.cyl(p.x, -0.2, p.z, r, r, 9 + rand() * 7, 18, C(rand() < 0.5 ? '#9a9890' : '#7d8078'), true, C('#5d5f5a'));
        B.lights.add(p.x + r, 6, p.z, '#ffb25a', 3, 0, 1, 0, 0.9);
      } else if (k < 0.8) {
        const w = 24 + rand() * 30, d = 14 + rand() * 18, h = 8 + rand() * 9;
        g.box(p.x, -0.2, p.z, w, h, d, th + (rand() - 0.5) * 0.2, C(rand() < 0.5 ? '#5e5a52' : '#4a5252'), 0, 0, C('#3a3c3a'));
        B.lights.add(p.x, h + 0.5, p.z, '#ffa040', 4, 0, 1, 0, 1.2);
      } else {
        // ship-to-shore crane silhouette
        const yaw = th;
        g.box(p.x, -0.2, p.z, 1.6, 34, 1.6, yaw, C('#8c3a26'));
        g.box(p.x + 12 * Math.cos(yaw), -0.2, p.z - 12 * Math.sin(yaw), 1.6, 34, 1.6, yaw, C('#8c3a26'));
        g.box(p.x + 6 * Math.cos(yaw) + Math.sin(yaw) * 14, 34, p.z - 6 * Math.sin(yaw) + Math.cos(yaw) * 14, 3, 2.4, 62, yaw, C('#8c3a26'));
        B.lights.add(p.x, 37, p.z, '#ff2a2a', 3, 1, 0.5, rand() * 3, 3);
      }
    }
    const stack = B.at(landAngle + 0.35, B.edge(landAngle + 0.35) + 260);
    g.cyl(stack.x, -0.2, stack.z, 4, 2.6, 78, 12, C('#7a7670'), true);
    for (const yy of [40, 78]) B.lights.add(stack.x, yy, stack.z, '#ff2a2a', 4, 1, 0.5, 0.2, 3);
    addSmoke(stack.x, 76, stack.z, 26, 90, { col: L.isNight ? '#1a2024' : '#8a8a88', seed: 3 });

    // street lighting along the land approach
    for (let i = 0; i < 70; i++) {
      const th = landAngle + (rand() - 0.5) * 2.2;
      const p = B.at(th, B.edge(th) + 15 + rand() * 260);
      B.lights.add(p.x, 8, p.z, '#ff9a3c', 4.5, 0, 1, 0, 1.1);
    }

    // anchored ships out in the roads
    for (let i = 0; i < 6; i++) {
      const th = seaAngle + (rand() - 0.5) * 2.0;
      const dist = B.edge(th) + 140 + rand() * 380;
      const p = B.at(th, dist);
      buildShip(B, p.x, p.z, rand() * Math.PI * 2, 0.7 + rand() * 0.7, i);
    }
    // breakwater heads with navigation lights
    const bwA = B.at(seaAngle - 0.5, B.edge(seaAngle - 0.5) + 110), bwB = B.at(seaAngle + 0.5, B.edge(seaAngle + 0.5) + 110);
    g.cyl(bwA.x, -1, bwA.z, 2, 1.6, 9, 10, C('#b8b2a4'));
    g.cyl(bwB.x, -1, bwB.z, 2, 1.6, 9, 10, C('#b8b2a4'));
    B.lights.add(bwA.x, 9.5, bwA.z, '#ff2a2a', 4, 1, 0.25, 0, 3);
    B.lights.add(bwB.x, 9.5, bwB.z, '#30ff6a', 4, 1, 0.25, 0.5, 3);
  }

  function buildShip(B, x, z, yaw, scale, i) {
    const g = new GeoBuilder();
    const rand = B.rand;
    const len = 120 * scale, beam = 20 * scale, fb = 9 * scale;
    const hullCol = C(['#3a2a26', '#232a30', '#2c3a2e', '#4a1f1c'][i % 4]);
    const L2 = len / 2, Bm = beam / 2;
    g.prism([[-Bm, -L2], [Bm, -L2], [Bm, L2 * 0.72], [0, L2], [-Bm, L2 * 0.72]].map(([px, pz]) => [px, pz]), -6, fb, hullCol, C('#4a4640'));
    // superstructure aft
    g.box(0, fb, -L2 + 12 * scale, beam * 0.9, 14 * scale, 12 * scale, 0, C('#d8d2c4'), 0, 0, C('#9a948a'));
    g.box(0, fb + 14 * scale, -L2 + 12 * scale, beam * 0.5, 4 * scale, 6 * scale, 0, C('#d8d2c4'));
    g.cyl(0, fb + 14 * scale, -L2 + 6 * scale, 1.6 * scale, 1.4 * scale, 8 * scale, 8, C('#2a2a2a'));
    // container stacks
    const colors = ['#8b2f23', '#1f4f7a', '#2f6a3a', '#b08a2a', '#5a5f66', '#7a3b1f'];
    for (let r = -L2 + 26 * scale; r < L2 * 0.62; r += 13 * scale) {
      const tiers = 1 + Math.floor(rand() * 3);
      for (let t = 0; t < tiers; t++) g.box((rand() - 0.5) * 2, fb + t * 2.6 * scale, r, beam * 0.86, 2.55 * scale, 12.2 * scale, 0, C(colors[Math.floor(rand() * colors.length)]));
    }
    g.cyl(0, fb, L2 * 0.8, 0.4, 0.3, 14 * scale, 6, C('#2a2a2a'));
    const m = new THREE.Mesh(track(g.build()), makeBackdropMaterial());
    m.name = 'anchored_ship';
    m.position.set(x, -0.9, z); m.rotation.y = yaw;
    m.castShadow = m.receiveShadow = false;
    m.userData.phase = rand() * 10; m.userData.baseY = -0.9;
    root.add(m); bobbers.push(m);
    // anchor + mast lights (world space)
    const cs = Math.cos(yaw), sn = Math.sin(yaw);
    const w = (lx, lz) => [x + lx * cs + lz * sn, z - lx * sn + lz * cs];
    const bow = w(0, L2 * 0.8), stern = w(0, -L2 + 12 * scale), mid = w(0, 0);
    B.lights.add(bow[0], fb + 14 * scale, bow[1], '#fff2dc', 3, 0, 1, 0, 1.6);
    B.lights.add(stern[0], fb + 20 * scale, stern[1], '#fff2dc', 3, 0, 1, 0, 1.6);
    for (let k = 0; k < 5; k++) { const p = w((rand() - 0.5) * beam * 0.8, -L2 + 8 * scale + rand() * 8 * scale); B.lights.add(p[0], fb + 3 + rand() * 10 * scale, p[1], '#ffd9a0', 1.6, 0, 1, 0, 1.0); }
    B.lights.add(mid[0], fb + 6, mid[1], '#ffcf90', 2.2, 0, 1, 0, 0.6);
  }

  function buildDesert(B, kind) {
    const { rand, N, L } = B;
    const duneH = (x, z, d) => {
      const near = smooth(0, 90, d);
      const dunes = N.ridged(x * 0.006, z * 0.009, 4) * 22 + N.fbm(x * 0.02, z * 0.02, 3) * 5;
      const far = smooth(260, 900, d) * (30 + 90 * N.fbm(x * 0.0025, z * 0.0025, 4));
      return -0.3 + near * dunes + far;
    };
    terrainRing(B, { pad: -8, heightFn: duneH, palette: { a: '#c9a272', b: '#b08658', c: '#8a6a4a', rockSlope: 0.5, ripple: 1 }, name: 'desert_dunes' });
    const hAt = (x, z) => heightAt(B, duneH, x, z);
    const g = B.geo;
    const night = L.isNight || L.timeOfDay === 'dusk';

    // power line marching off into the desert
    const th0 = rand() * Math.PI * 2;
    const pa = B.at(th0, B.edge(th0) + 30), pb = B.at(th0 + 0.25, B.edge(th0 + 0.25) + 620);
    pylonsLine(B, pa.x, pa.z, pb.x, pb.z, hAt, { count: 9, height: 26 });

    if (kind === 'refinery') {
      // flare stacks near the fence, tank farm, distillation columns, pipe racks
      const flareA = rand() * Math.PI * 2;
      B.glowAngle = flareA;
      for (let i = 0; i < 3; i++) {
        const th = flareA + (i - 1) * 0.35;
        const p = B.at(th, B.edge(th) + 70 + i * 55 + rand() * 30);
        flareStack(B, p.x, hAt(p.x, p.z) - 0.5, p.z, 46 + rand() * 24);
      }
      const farmA = flareA + Math.PI * 0.7;
      for (let i = 0; i < 16; i++) {
        const th = farmA + (rand() - 0.5) * 0.9;
        const p = B.at(th, B.edge(th) + 60 + rand() * 220);
        const r = 8 + rand() * 9;
        g.cyl(p.x, hAt(p.x, p.z) - 0.4, p.z, r, r, 10 + rand() * 8, 20, C(rand() < 0.6 ? '#d4cfc4' : '#b8b2a6'), true, C('#a49e92'));
        if (night) B.lights.add(p.x, 18, p.z, '#ffb25a', 3, 0, 1, 0, 0.8);
      }
      const colA = flareA - Math.PI * 0.6;
      for (let i = 0; i < 7; i++) {
        const th = colA + (rand() - 0.5) * 0.5;
        const p = B.at(th, B.edge(th) + 90 + rand() * 140);
        const h = 28 + rand() * 30;
        const y = hAt(p.x, p.z) - 0.4;
        g.cyl(p.x, y, p.z, 2.2 + rand(), 1.8, h, 12, C('#8e8a82'), true);
        g.box(p.x + 4, y, p.z, 3, h * 0.7, 3, rand(), C('#5a5650'));
        if (night) { B.lights.add(p.x, y + h + 1, p.z, '#ff2a2a', 2.5, 1, 0.6, rand() * 4, 3); for (let q = 0; q < 4; q++) B.lights.add(p.x + (rand() - 0.5) * 6, y + rand() * h, p.z + (rand() - 0.5) * 6, '#ffc27a', 1.6, 0, 1, 0, 1.0); }
      }
      // pipeline on stilts heading to the horizon
      const pth = flareA + Math.PI;
      const p0 = B.at(pth, B.edge(pth) + 10), p1 = B.at(pth + 0.05, B.edge(pth) + 1000);
      const segs = 40;
      for (let s = 0; s < segs; s++) {
        const t = s / segs, x = p0.x + (p1.x - p0.x) * t, z = p0.z + (p1.z - p0.z) * t;
        const yaw = Math.atan2(p1.x - p0.x, p1.z - p0.z);
        const y = hAt(x, z);
        g.box(x, y - 0.3, z, 0.6, 1.8, 0.6, yaw, C('#4a4640'));
        g.box(x, y + 1.5, z, 1.1, 1.1, (1000 / segs) + 0.5, yaw, C('#7a766e'));
      }
    } else {
      // Qasr Ilan outskirts: mud-brick houses, a minaret, a water tower; far refinery flares
      const clusters = 3;
      for (let c2 = 0; c2 < clusters; c2++) {
        const th = rand() * Math.PI * 2;
        const centre = B.at(th, B.edge(th) + 70 + rand() * 180);
        for (let i = 0; i < 22; i++) {
          const x = centre.x + (rand() - 0.5) * 120, z = centre.z + (rand() - 0.5) * 120;
          const d0 = Math.hypot(x - B.cx, z - B.cz), th2 = Math.atan2(x - B.cx, z - B.cz);
          if (d0 < B.edge(th2) + 20) continue;
          const w = 7 + rand() * 9, d = 7 + rand() * 9, h = 3.2 * (1 + Math.floor(rand() * 2.4));
          const tone = ['#cbb08a', '#bfa07a', '#d6c09a', '#a88e6c'][Math.floor(rand() * 4)];
          B.winGeo.box(x, hAt(x, z) - 0.5, z, w, h + 0.5, d, Math.floor(rand() * 4) * (Math.PI / 2) + (rand() - 0.5) * 0.15, C(tone), 2, rand() * 100, C(tone));
        }
        if (c2 === 0) {
          const y = hAt(centre.x, centre.z) - 0.5;
          g.cyl(centre.x, y, centre.z, 2.4, 1.9, 32, 10, C('#d8c8a6'));
          g.cyl(centre.x, y + 32, centre.z, 2.8, 2.8, 1.2, 10, C('#c4b494'));
          g.cyl(centre.x, y + 33.2, centre.z, 1.7, 0.05, 6, 10, C('#8a9a8a'));
          if (night) B.lights.add(centre.x, y + 33, centre.z, '#9fffb0', 2.5, 0, 1, 0, 1.4);
        }
        if (c2 === 1) {
          const y = hAt(centre.x, centre.z) - 0.5;
          for (const [ox, oz] of [[-3, -3], [3, -3], [3, 3], [-3, 3]]) g.box(centre.x + ox, y, centre.z + oz, 0.5, 18, 0.5, 0, C('#6a645a'));
          g.cyl(centre.x, y + 18, centre.z, 6, 6, 7, 14, C('#c8c2b4'), true, C('#a8a294'));
        }
      }
      // the refinery at Saba Fields burning on the horizon
      const flareA = rand() * Math.PI * 2;
      B.glowAngle = flareA;
      for (let i = 0; i < 3; i++) {
        const th = flareA + (i - 1) * 0.06;
        const p = B.at(th, 900 + i * 40);
        flareStack(B, p.x, hAt(p.x, p.z) - 0.5, p.z, 60, { lights: false });
      }
      // smoke columns over the town (Ash Market / Embers)
      for (let i = 0; i < (L.smoke || 0); i++) {
        const th = rand() * Math.PI * 2;
        const p = B.at(th, B.edge(th) + 60 + rand() * 260);
        addSmoke(p.x, hAt(p.x, p.z), p.z, 30 + rand() * 20, 120 + rand() * 80, { col: L.isNight ? '#191312' : '#4a423e', fire: L.fires ? 1 : 0, seed: rand() * 40 });
      }
      for (let i = 0; i < (L.fires || 0); i++) {
        const th = rand() * Math.PI * 2;
        const p = B.at(th, B.edge(th) + 30 + rand() * 220);
        const y = hAt(p.x, p.z);
        addFlame(p.x, y, p.z, 6 + rand() * 6, 5 + rand() * 6, 4, rand() * 10);
        B.lights.add(p.x, y + 3, p.z, '#ff7a2a', 18, 2, 0.8 + rand(), rand() * 10, 1.4);
      }
      if (night) {
        for (let i = 0; i < 60; i++) {
          const th = rand() * Math.PI * 2;
          const p = B.at(th, B.edge(th) + 50 + rand() * 600);
          B.lights.add(p.x, hAt(p.x, p.z) + 3 + rand() * 4, p.z, rand() < 0.7 ? '#ffb46a' : '#dfe6ff', 2.5, 0, 1, 0, 0.8);
        }
      }
    }
  }

  function buildMountain(B) {
    const { rand, N, L } = B;
    const mtnH = (x, z, d) => {
      const near = smooth(0, 70, d) * (6 + 26 * N.fbm(x * 0.012, z * 0.012, 3));
      const peaks = smooth(110, 650, d) * (90 + 420 * N.ridged(x * 0.0022, z * 0.0022, 5));
      return -0.3 + near + peaks;
    };
    terrainRing(B, { pad: -8, heightFn: mtnH, power: 1.6, palette: { a: '#e3e9f0', b: '#c5d0dc', c: '#3f444c', snow: 1, snowLine: -200, rockSlope: 0.5 }, name: 'mountain_peaks' });
    const hAt = (x, z) => heightAt(B, mtnH, x, z);

    // snow-laden conifers on the lower slopes
    const count = Math.floor(700 * (TREE_Q[quality] || 1));
    plantTrees(B, mtnH, count, 25, 320, { col: '#24352c', snowy: true });

    // cable car up to a summit station
    const cm = B.mk('cable_car');
    const th = cm ? Math.atan2(cm.x - B.cx, cm.z - B.cz) : rand() * Math.PI * 2;
    const a = B.at(th, B.edge(th) + 10), c2 = B.at(th + 0.08, B.edge(th) + 520);
    const g = B.geo;
    const topY = hAt(c2.x, c2.z);
    g.box(c2.x, topY - 2, c2.z, 18, 9, 12, th, C('#5a5e64'), 0, 0, C('#cfd6de'));
    if (L.isNight) for (let k = 0; k < 6; k++) B.lights.add(c2.x + (rand() - 0.5) * 14, topY + 3, c2.z + (rand() - 0.5) * 10, '#ffd59a', 2, 0, 1, 0, 1.2);
    B.lights.add(c2.x, topY + 9, c2.z, '#ff2a2a', 3, 1, 0.5, 0, 3);
    pylonsLine(B, a.x, a.z, c2.x, c2.z, (x, z) => hAt(x, z), { count: 6, height: 22, col: C('#4a4c50') });
    // relay mast on a neighbouring ridge
    const r = B.at(th + 1.4, B.edge(th + 1.4) + 380);
    const ry = hAt(r.x, r.z);
    radioMast(B, r.x, ry - 1, r.z, 46);
  }

  function radioMast(B, x, y, z, h) {
    const g = B.geo;
    const bands = 7;
    for (let i = 0; i < bands; i++) g.box(x, y + (h / bands) * i, z, 1.1 - i * 0.08, h / bands, 1.1 - i * 0.08, 0.4, C(i % 2 ? '#d8d4cc' : '#b8402e'));
    B.lights.add(x, y + h + 0.5, z, '#ff2020', 4, 1, 0.55, x * 0.01, 3.5);
    B.lights.add(x, y + h * 0.5, z, '#ff2020', 3, 1, 0.55, x * 0.01 + 0.1, 3);
  }

  function plantTrees(B, hFn, count, dMin, dMax, { col = '#26331f', snowy = false } = {}) {
    if (count <= 0) return;
    const cone = new THREE.ConeGeometry(1, 1, 7, 1).translate(0, 0.5, 0);
    const nv = cone.attributes.position.count;
    const colArr = new Float32Array(nv * 3);
    const base = C(col);
    const pos = cone.attributes.position;
    for (let i = 0; i < nv; i++) {
      // snow on the upper cone faces, darker trunk base
      const t = pos.getY(i);
      const c = snowy && t > 0.4 ? base.clone().lerp(C('#c8d2dc'), 0.55) : base;
      colArr[i * 3] = c.r; colArr[i * 3 + 1] = c.g; colArr[i * 3 + 2] = c.b;
    }
    cone.setAttribute('aCol', new THREE.BufferAttribute(colArr, 3));
    cone.setAttribute('aFace', new THREE.BufferAttribute(new Float32Array(nv * 4), 4));
    track(cone);
    const mesh = new THREE.InstancedMesh(cone, makeBackdropMaterial(), count);
    mesh.name = 'backdrop_trees';
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    const tint = new THREE.Color();
    let placed = 0;
    for (let tries = 0; tries < count * 4 && placed < count; tries++) {
      const th = B.rand() * Math.PI * 2;
      const d = dMin + Math.pow(B.rand(), 1.4) * (dMax - dMin);
      const e = B.edge(th);
      const x = B.cx + Math.sin(th) * (e + d), z = B.cz + Math.cos(th) * (e + d);
      if (B.N.fbm(x * 0.012, z * 0.012, 3) < 0.42) continue; // forest patches, clearings between
      const y = hFn(x, z, d, th);
      const h = 7 + B.rand() * 9, r = h * (0.24 + B.rand() * 0.08);
      p.set(x, y - 0.6, z); s.set(r, h, r); q.setFromAxisAngle(UP, B.rand() * 6.28);
      m4.compose(p, q, s);
      mesh.setMatrixAt(placed, m4);
      tint.setScalar(0.75 + B.rand() * 0.5);
      mesh.setColorAt(placed, tint);
      placed++;
    }
    mesh.count = placed;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.frustumCulled = false;
    finalizeStatic(mesh);
    root.add(mesh);
  }

  function buildCity(B) {
    const { rand, N, L } = B;
    const flat = () => -0.35;
    terrainRing(B, { pad: -8, heightFn: flat, power: 1.4, palette: { a: '#2a2b2e', b: '#323337', c: '#38383a', rockSlope: 2 }, name: 'city_ground' });
    const wg = B.winGeo;
    const tones = ['#5d5f63', '#6c6a66', '#4a4e54', '#7a756c', '#3e4248', '#8a8478', '#55504a'];
    const placeRow = (dMin, dMax, hMin, hMax, stepDeg, kindTall) => {
      for (let a = 0; a < 360; a += stepDeg * (0.7 + rand() * 0.6)) {
        const th = THREE.MathUtils.degToRad(a);
        const e = B.edge(th);
        const d = e + dMin + rand() * (dMax - dMin);
        const p = B.at(th, d);
        const tallBias = Math.pow(rand(), 2.2);
        const h = hMin + tallBias * (hMax - hMin);
        const w = 16 + rand() * 22, dd = 16 + rand() * 22;
        const yaw = Math.round(th / (Math.PI / 2)) * (Math.PI / 2) + (rand() - 0.5) * 0.12;
        const tone = C(tones[Math.floor(rand() * tones.length)]);
        const kind = h > 45 ? 1 : 2;
        wg.box(p.x, -0.1, p.z, w, h, dd, yaw, tone, kindTall ? 1 : kind, rand() * 1000, C('#2c2d30'));
        if (h > 30 && rand() < 0.5) wg.box(p.x, h - 0.1, p.z, w * 0.5, 3 + rand() * 4, dd * 0.5, yaw, tone.clone().multiplyScalar(0.8), 0, 0);
        if (h > 60) {
          B.lights.add(p.x, h + 2, p.z, '#ff1c1c', 4, 1, 0.5, (a * 0.37) % 1, 3.5);
          if (h > 140 && rand() < 0.5) B.lights.add(p.x, h + 4, p.z, '#ffffff', 5, 3, 0.8, rand(), 4);
        }
      }
    };
    placeRow(18, 70, 12, 42, 5, false);
    placeRow(110, 380, 24, 120, 4, false);
    placeRow(450, 950, 50, 240, 3.2, true);
    // landmark: a broadcast tower over the skyline
    const th = rand() * Math.PI * 2;
    const t = B.at(th, B.edge(th) + 700);
    const g = B.geo;
    g.cyl(t.x, -0.1, t.z, 9, 4, 250, 16, C('#8a8c90'));
    g.cyl(t.x, 190, t.z, 14, 14, 16, 20, C('#5a5e64'), true, C('#3a3c40'));
    g.cyl(t.x, 250, t.z, 1.2, 0.3, 60, 6, C('#9a9a9a'));
    for (const yy of [120, 206, 252, 309]) B.lights.add(t.x, yy, t.z, '#ff1c1c', 7, 1, 0.5, 0.25, 4);
    if (L.isNight) for (let k = 0; k < 18; k++) { const a = (k / 18) * Math.PI * 2; B.lights.add(t.x + Math.cos(a) * 14.2, 198, t.z + Math.sin(a) * 14.2, '#a8d8ff', 3, 0, 1, 0, 1.4); }
    // street lighting: sodium at the base of the near blocks
    for (let i = 0; i < 140; i++) {
      const a = rand() * Math.PI * 2;
      const p = B.at(a, B.edge(a) + 8 + rand() * 120);
      B.lights.add(p.x, 7.5, p.z, rand() < 0.75 ? '#ffa04a' : '#e6efff', 3.5, 0, 1, 0, L.isNight ? 1.3 : 0.4);
    }
    // signage glows (red/cyan) on near facades: motivated sources for the wet street reflections
    if (L.isNight || L.weather === 'rain') {
      for (let i = 0; i < 26; i++) {
        const a = rand() * Math.PI * 2;
        const p = B.at(a, B.edge(a) + 16 + rand() * 40);
        B.lights.add(p.x, 4 + rand() * 18, p.z, rand() < 0.5 ? '#ff2a3a' : '#28d2ff', 6 + rand() * 6, rand() < 0.15 ? 2 : 0, 2, rand() * 10, 1.6);
      }
    }
    B.glowAngle = th;
  }

  function buildFacility(B) {
    const { rand, N, L } = B;
    const hillH = (x, z, d) => -0.3 + smooth(0, 110, d) * (5 + 38 * N.fbm(x * 0.006, z * 0.006, 4)) + smooth(220, 850, d) * (70 + 170 * N.fbm(x * 0.0024, z * 0.0024, 4));
    terrainRing(B, { pad: -8, heightFn: hillH, power: 1.7, palette: { a: '#55613f', b: '#27341f', c: '#6a6660', rockSlope: 0.55 }, name: 'facility_hills' });
    const hAt = (x, z) => heightAt(B, hillH, x, z);
    plantTrees(B, hillH, Math.floor(1800 * (TREE_Q[quality] || 1)), 30, 700, { col: '#1f2c1c' });
    for (let i = 0; i < 3; i++) {
      const th = rand() * Math.PI * 2;
      const p = B.at(th, B.edge(th) + 120 + rand() * 300);
      radioMast(B, p.x, hAt(p.x, p.z) - 1, p.z, 70 + rand() * 50);
    }
    // perimeter floodlights just outside the fence line
    const night = L.isNight || L.timeOfDay !== 'day';
    for (let a = 0; a < 360; a += 4.5) {
      const th = THREE.MathUtils.degToRad(a + rand() * 2);
      const p = B.at(th, B.edge(th) + 6 + rand() * 4);
      B.lights.add(p.x, 9, p.z, '#e8efff', 4.5, 0, 1, 0, night ? 1.4 : 0.3);
    }
    const th0 = rand() * Math.PI * 2;
    const pa = B.at(th0, B.edge(th0) + 40), pb = B.at(th0 + 0.3, B.edge(th0) + 700);
    pylonsLine(B, pa.x, pa.z, pb.x, pb.z, hAt, { count: 9, height: 30 });
  }

  function buildGenericHills(B) {
    const { N } = B;
    const h = (x, z, d) => -0.2 + smooth(0, 120, d) * 20 * N.fbm(x * 0.006, z * 0.006, 4) + smooth(250, 900, d) * 120 * N.fbm(x * 0.002, z * 0.002, 4);
    terrainRing(B, { pad: -8, heightFn: h, palette: { a: '#6a6a5a', b: '#4a4c40', c: '#5a5854' } });
  }

  // ---------------------------------------------------------------------------------
  // system interface
  // ---------------------------------------------------------------------------------

  function readSettings(ctx) {
    const s = ctx.state?.settings || {};
    quality = SHADOW_Q[s.quality] ? s.quality : 'high';
    shadowsSetting = s.shadows || 'high';
  }

  function captionDirection(ctx, pos) {
    const cam = ctx.camera;
    if (!cam) return null;
    const dx = pos.x - cam.position.x, dz = pos.z - cam.position.z;
    // camera yaw: 0 looks -Z, +yaw turns left (rotation.order YXZ)
    const yaw = cam.rotation?.y ?? 0;
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const f = dx * fx + dz * fz, r = dx * rx + dz * rz;
    if (Math.abs(f) > Math.abs(r)) return f > 0 ? 'front' : 'behind';
    return r > 0 ? 'right' : 'left';
  }

  const system = {
    name: 'environment',

    init(ctx) {
      ctxRef = ctx;
      if (!ctx.scene) return;
      readSettings(ctx);
      ensureLights(ctx);
      ctx.events?.on?.('settings:changed', ({ key } = {}) => {
        if (key !== 'quality' && key !== 'shadows') return;
        const prevQ = quality;
        readSettings(ctx);
        configureShadows();
        weather?.setQuality(quality);
        if (key === 'quality' && prevQ !== quality && ctx.mission && ctx.level && built) {
          // terrain/tree density depends on quality: rebuild the backdrop once
          system.onMissionLoad(ctx, ctx.mission, ctx.level);
        }
      });
      ctx.services.environment = {
        get look() { return look; },
        get weather() { return ctx.mission?.weather || 'clear'; },
        get sheltered() { return sheltered; },
        get wetness() { return wetness; },
        get lightning() { return weather?.flash || 0; },
        sunDirection: () => sunDir.clone(),
        strike: () => weather?.strike(ctx.camera),
        resolveLook,
      };
    },

    onMissionLoad(ctx, mission, level) {
      if (!ctx.scene) return;
      ensureLights(ctx);
      disposeMission(ctx);
      readSettings(ctx);
      const tod = ctx.state?.timeOfDay || mission?.timeOfDay || level?.timeOfDay || 'day';
      const wType = mission?.weather || 'clear';
      look = resolveLook(tod, wType, mission?.id, level?.id);
      applyLook(ctx, look);
      try {
        build(ctx, mission, level);
      } catch (err) {
        console.error('[environment] backdrop build failed', err);
        built = !!root;
      }
      wetness = look.wetness || 0;
      ctx.materials?.setWetness?.(wetness);
      ctx.gfx?.setGrade?.({ ...look.grade });
      time = 0;
      sheltered = false;
      // first frame: place the shadow frustum at the player
      const p = ctx.state?.player?.pos;
      if (p) followShadow(tmpV.set(p.x, p.y + 1.6, p.z));
    },

    frame(ctx, dt) {
      if (!built || !ctx.camera) return;
      const cam = ctx.camera;
      const d = Math.min(0.1, Math.max(0, dt || 0));
      time += d;
      shared.uTime.value = time;
      skyU.uSkyTime.value = time;

      // pixel scale for point lights
      const h = ctx.gfx?.renderer?.domElement?.height || ctx.canvas?.height || 720;
      shared.uPxScale.value = h / (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov || 70) / 2));

      // height-fog reference follows the player's footing (slowly), so eye-level density
      // matches the tuned fog anywhere while roofs/masts thin out and drops thicken
      const footY = (ctx.state?.player?.pos?.y ?? cam.position.y - 1.6);
      fogBase = fogBase == null ? footY : fogBase + (footY - fogBase) * Math.min(1, d * 0.6);
      ATMOS.height.y = fogBase;

      // shadows follow the view, pushed forward so the map covers what the player sees
      if (sun.castShadow) {
        const yaw = cam.rotation.y;
        const q = SHADOW_Q[quality] || SHADOW_Q.high;
        tmpV.set(cam.position.x - Math.sin(yaw) * q.half * 0.45, cam.position.y, cam.position.z - Math.cos(yaw) * q.half * 0.45);
        followShadow(tmpV);
      }

      // weather
      if (weather) {
        shelterTimer -= d;
        if (shelterTimer <= 0 && ctx.world?.raycast) {
          shelterTimer = 0.25;
          rayO.x = cam.position.x; rayO.y = cam.position.y + 0.2; rayO.z = cam.position.z;
          try { sheltered = !!ctx.world.raycast(rayO, rayD, 40, { enemies: false, player: false })?.hit; } catch { sheltered = false; }
        }
        const groundY = ctx.state?.player?.pos?.y ?? 0;
        weather.frame(d, cam, {
          groundY,
          shelter: sheltered ? 0.12 : 1,
          onStrike: (info) => {
            const mode = ctx.state?.mode;
            if (mode === 'playing' || mode === 'cutscene') {
              ctx.events?.emit?.('weather:lightning', { position: { x: info.position.x, y: 300, z: info.position.z }, distance: info.distance, intensity: info.intensity });
            }
            flashLight.position.set(info.position.x, 400, info.position.z);
            flashLight.target.position.set(cam.position.x, 0, cam.position.z);
            flashLight.target.updateMatrixWorld();
          },
          onThunder: (info) => {
            const mode = ctx.state?.mode;
            if (mode !== 'playing' && mode !== 'cutscene') return;
            capPos.x = info.position.x; capPos.z = info.position.z;
            ctx.events?.emit?.('weather:thunder', { position: { x: capPos.x, y: 0, z: capPos.z }, distance: info.distance });
            ctx.events?.emit?.('caption', { text: '[Thunder]', kind: 'sfx', direction: info.distance < 500 ? captionDirection(ctx, capPos) : null });
          },
        });
        const f = weather.flash;
        shared.uFlash.value = f;
        skyU.uFlash.value = f * 1.4;
        flashLight.visible = f > 0.001;
        flashLight.intensity = f * 4.5;
        hemi.intensity = baseHemiI + f * 2.2;
      }

      // camera-facing billboards (flames, smoke columns)
      for (let i = 0; i < billboards.length; i++) {
        const m = billboards[i];
        m.rotation.y = Math.atan2(cam.position.x - m.position.x, cam.position.z - m.position.z);
      }
      // anchored ships ride the swell
      for (let i = 0; i < bobbers.length; i++) {
        const m = bobbers[i];
        const ph = m.userData.phase + time * 0.45;
        m.position.y = m.userData.baseY + Math.sin(ph) * 0.18;
        m.rotation.z = Math.sin(ph * 0.8) * 0.012;
        m.rotation.x = Math.sin(ph * 0.6 + 1) * 0.008;
      }
    },

    /** Debug helper: dispose everything (e.g. returning to a menu without a mission). */
    dispose() { disposeMission(ctxRef); },
  };
  return system;
}
