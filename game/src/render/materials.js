// Procedural PBR material library (owned by G3).
//
// createMaterialLibrary(renderer, options?) -> { names, get(name), setWetness(v), dispose(), ... }
// - Every material is built from tileable textures synthesised in ./textures.js
//   (albedo sRGB, tangent-space normal, packed ORM: R=AO G=roughness B=metalness A=pooling).
// - get(name) is lazy and cached. The first call synthesises a small preview set
//   synchronously (a few ms) so nothing ever renders flat, then queues the
//   full-resolution set (512 on low/medium, 1024 on high/ultra) on a module Worker
//   pool, falling back to idle-time main-thread slices if workers are unavailable.
//   Textures are swapped in place when ready; no recompiles.
// - setWetness(0..1) drives one shared shader uniform: porous outdoor materials
//   darken, lose roughness, and upward-facing cavities collect flat mirror puddles.
// - UV_SCALE gives metres per texture repeat so level art can map world-space UVs
//   (see applyWorldUVs below).
import * as THREE from 'three';
import { RECIPES, generateTextureSet } from './textures.js';

export const MATERIAL_NAMES = ['concrete', 'concrete_dark', 'brick', 'plaster', 'metal', 'metal_painted', 'rust', 'corrugated', 'asphalt', 'sand', 'dirt', 'snow', 'rock', 'grass', 'wood', 'plywood', 'glass', 'fabric', 'camo', 'sandbag', 'tarp', 'container_red', 'container_blue', 'container_green', 'container_yellow', 'gun_metal', 'gun_polymer', 'gun_wood', 'skin', 'uniform_enemy', 'uniform_player', 'emissive_warning', 'emissive_screen', 'emissive_light', 'water', 'tile', 'carpet', 'marble'];

/** Additional materials available to level/prop art (not contractual). */
export const EXTRA_MATERIAL_NAMES = ['diamond_plate', 'cobblestone', 'gravel', 'ceiling_tile', 'wood_dark', 'metal_painted_grey', 'plaster_white', 'tarp_blue'];

/** Metres covered by one texture repeat (world-space UV mapping). */
export const UV_SCALE = {
  concrete: 2.4, concrete_dark: 2.4, brick: 1.8, plaster: 2.0, metal: 1.5, metal_painted: 2.0,
  rust: 1.5, corrugated: 1.2, asphalt: 4.0, sand: 4.0, dirt: 3.0, snow: 4.0, rock: 3.0, grass: 2.0,
  wood: 1.2, plywood: 2.44, glass: 2.0, fabric: 0.5, camo: 1.0, sandbag: 0.6, tarp: 1.5,
  container_red: 6.0, container_blue: 6.0, container_green: 6.0, container_yellow: 6.0,
  gun_metal: 0.25, gun_polymer: 0.15, gun_wood: 0.4, skin: 0.3, uniform_enemy: 0.8, uniform_player: 0.8,
  emissive_warning: 1.0, emissive_screen: 0.6, emissive_light: 1.0, water: 8.0, tile: 1.2, carpet: 2.0,
  marble: 2.4, diamond_plate: 1.0, cobblestone: 2.0, gravel: 2.0, ceiling_tile: 1.2, wood_dark: 1.2,
  metal_painted_grey: 2.0, plaster_white: 2.0, tarp_blue: 1.5,
};

/** Physics/audio/VFX surface for a material name (contract surfaces). */
export const SURFACE_OF = {
  concrete: 'concrete', concrete_dark: 'concrete', brick: 'concrete', plaster: 'concrete', metal: 'metal',
  metal_painted: 'metal', rust: 'metal', corrugated: 'metal', asphalt: 'asphalt', sand: 'sand', dirt: 'dirt',
  snow: 'snow', rock: 'concrete', grass: 'grass', wood: 'wood', plywood: 'wood', glass: 'glass',
  fabric: 'dirt', camo: 'dirt', sandbag: 'sand', tarp: 'dirt', container_red: 'metal', container_blue: 'metal',
  container_green: 'metal', container_yellow: 'metal', gun_metal: 'metal', gun_polymer: 'metal',
  gun_wood: 'wood', skin: 'flesh', uniform_enemy: 'flesh', uniform_player: 'flesh', emissive_warning: 'metal',
  emissive_screen: 'glass', emissive_light: 'glass', water: 'water', tile: 'tile', carpet: 'wood',
  marble: 'tile', diamond_plate: 'metal', cobblestone: 'concrete', gravel: 'dirt', ceiling_tile: 'concrete',
  wood_dark: 'wood', metal_painted_grey: 'metal', plaster_white: 'concrete', tarp_blue: 'dirt',
};
export function surfaceForMaterial(name) { return SURFACE_OF[name] || 'concrete'; }

// Per-material shading parameters on top of the textures.
//   wet: porosity for the wetness shader (0 = unaffected, e.g. indoor / already wet)
//   ns: normalScale, env: envMapIntensity, emissive: [hex, intensity]
const DEFS = {
  concrete: { wet: 1 }, concrete_dark: { wet: 1 }, brick: { wet: 1 }, plaster: { wet: 0.9 },
  metal: { wet: 0.35, ns: 0.6 }, metal_painted: { wet: 0.6 }, rust: { wet: 0.8 }, corrugated: { wet: 0.5, ns: 1.2 },
  asphalt: { wet: 1 }, sand: { wet: 0.8, macro: 0.8 }, dirt: { wet: 1 }, snow: { wet: 0, env: 0.8, macro: 0.45 }, rock: { wet: 1, ns: 1.2 },
  grass: { wet: 0.6 }, wood: { wet: 0.9 }, plywood: { wet: 0.8 }, fabric: { wet: 0.7 }, camo: { wet: 0.7 },
  sandbag: { wet: 0.9 }, tarp: { wet: 0.5 }, container_red: { wet: 0.5 }, container_blue: { wet: 0.5 },
  container_green: { wet: 0.5 }, container_yellow: { wet: 0.5 }, gun_metal: { ns: 0.6 }, gun_polymer: {},
  gun_wood: {}, skin: { ns: 0.5 }, uniform_enemy: { wet: 0.6 }, uniform_player: { wet: 0.6 },
  emissive_warning: { wet: 0.4, emissive: [0xffffff, 0.55] }, emissive_screen: { emissive: [0xffffff, 1.6], env: 1.2 },
  emissive_light: { emissive: [0xfff0d8, 4.0], ao: false }, water: { kind: 'water', ns: 0.9, env: 1.0 },
  tile: { env: 1.0 }, carpet: {}, marble: { env: 1.0 }, glass: { kind: 'glass' },
  diamond_plate: { wet: 0.6, ns: 1.0 }, cobblestone: { wet: 1 }, gravel: { wet: 1 }, ceiling_tile: {},
  wood_dark: { wet: 0.9 }, metal_painted_grey: { wet: 0.6 }, plaster_white: { wet: 0.9 }, tarp_blue: { wet: 0.5 },
};

const PREVIEW_SIZE = 256;
const QUALITY_SIZE = { low: 512, medium: 512, high: 1024, ultra: 1024 };

function readPersistedQuality() {
  try {
    const raw = globalThis.localStorage?.getItem('black-meridian:v1');
    if (raw) return JSON.parse(raw)?.settings?.quality ?? null;
  } catch { /* storage unavailable */ }
  return null;
}

// ------------------------------------------------------------------ shader patches
// World-space macro variation: two octaves of 3D value noise (metres-scale and
// tens-of-metres scale) modulate albedo, roughness and puddle placement so tiled
// textures stop repeating visibly across big walls and yards. World position comes
// from the final view-space position, so it is correct for instanced and merged
// geometry alike. Not used on view-model / character materials (they move).
const MACRO_GLSL = /* glsl */ `
varying vec3 vBmWorld;
uniform float bmMacroAmt;
float bmHash3( vec3 p ) { p = fract( p * 0.3183099 + 0.1 ); p *= 17.0; return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) ); }
float bmNoise3( vec3 x ) {
  vec3 i = floor( x ); vec3 f = fract( x ); f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( mix( bmHash3( i ), bmHash3( i + vec3( 1.0, 0.0, 0.0 ) ), f.x ), mix( bmHash3( i + vec3( 0.0, 1.0, 0.0 ) ), bmHash3( i + vec3( 1.0, 1.0, 0.0 ) ), f.x ), f.y ),
              mix( mix( bmHash3( i + vec3( 0.0, 0.0, 1.0 ) ), bmHash3( i + vec3( 1.0, 0.0, 1.0 ) ), f.x ), mix( bmHash3( i + vec3( 0.0, 1.0, 1.0 ) ), bmHash3( i + vec3( 1.0, 1.0, 1.0 ) ), f.x ), f.y ), f.z );
}`;

function surfaceChunks({ macro, wet }) {
  const pars = ['#include <common>', MACRO_GLSL, wet ? 'uniform float bmWet;\nuniform float bmPorosity;' : ''].join('\n');
  const mapF = `#include <map_fragment>
      float bmN1 = bmNoise3( vBmWorld * vec3( 0.29, 0.22, 0.29 ) );
      float bmN2 = bmNoise3( vBmWorld * vec3( 0.047, 0.035, 0.047 ) + 11.3 );
      float bmMacro = ( ( bmN1 - 0.5 ) * 0.45 + ( bmN2 - 0.5 ) * 0.9 ) * bmMacroAmt;
      diffuseColor.rgb *= clamp( 1.0 + bmMacro * vec3( 0.36, 0.33, 0.29 ), 0.5, 1.5 );`;
  let rough = `#include <roughnessmap_fragment>
      roughnessFactor = clamp( roughnessFactor * ( 1.0 + bmMacro * 0.35 ), 0.02, 1.0 );`;
  let normal = '#include <normal_fragment_maps>';
  if (wet) {
    rough += `
      float bmW = clamp( bmWet * bmPorosity, 0.0, 1.0 );
      #ifdef USE_ROUGHNESSMAP
        vec4 bmOrm = texture2D( roughnessMap, vRoughnessMapUv );
      #else
        vec4 bmOrm = vec4( 1.0, 1.0, 0.0, 0.5 );
      #endif
      float bmPool = smoothstep( 0.55, 0.9, bmOrm.a + ( 1.0 - bmOrm.r ) * 0.5 + bmW * 0.45 - 0.25 + ( bmN2 - 0.5 ) * 0.7 + ( bmN1 - 0.5 ) * 0.2 ) * smoothstep( 0.3, 0.85, bmW );
      diffuseColor.rgb *= mix( 1.0, 0.5, bmW );
      roughnessFactor = mix( roughnessFactor, roughnessFactor * 0.38, bmW );`;
    normal += `
      if ( bmPool > 0.0 ) {
        vec3 bmUp = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );
        float bmP = bmPool * smoothstep( 0.8, 0.97, dot( nonPerturbedNormal, bmUp ) );
        normal = normalize( mix( normal, nonPerturbedNormal, bmP * 0.92 ) );
        roughnessFactor = mix( roughnessFactor, 0.035, bmP );
        diffuseColor.rgb *= mix( 1.0, 0.78, bmP );
      }`;
  }
  return { pars, mapF, rough, normal };
}

/** onBeforeCompile for world surfaces (macro variation, optional rain wetness). */
function surfacePatch(uniforms, wet) {
  const chunk = surfaceChunks({ macro: true, wet });
  return (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBmWorld;')
      .replace('#include <project_vertex>', '#include <project_vertex>\n\tvBmWorld = ( vec4( mvPosition.xyz, 0.0 ) * viewMatrix ).xyz + cameraPosition;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', chunk.pars)
      .replace('#include <map_fragment>', chunk.mapF)
      .replace('#include <roughnessmap_fragment>', chunk.rough)
      .replace('#include <normal_fragment_maps>', chunk.normal);
  };
}

// materials that move with characters / the view model: no world-space variation
const NO_MACRO = new Set(['gun_metal', 'gun_polymer', 'gun_wood', 'skin', 'uniform_enemy', 'uniform_player', 'emissive_screen', 'emissive_light', 'glass', 'water']);

const WATER_NORMAL = THREE.ShaderChunk.normal_fragment_maps.replace(
  'vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;',
  `vec3 mapN = normalize(
      ( texture2D( normalMap, vNormalMapUv + bmTime * vec2( 0.011, 0.006 ) ).xyz * 2.0 - 1.0 ) +
      ( texture2D( normalMap, vNormalMapUv * 1.618 + vec2( 0.37, 0.19 ) + bmTime * vec2( -0.008, 0.012 ) ).xyz * 2.0 - 1.0 ) * vec3( 1.0, 1.0, 0.6 ) );`,
);

// ------------------------------------------------------------------ helpers
/**
 * Rewrite UVs of any axis-aligned geometry (BoxGeometry, PlaneGeometry...) from vertex
 * positions so one texture repeat spans `metres`. `offset` (world position of the
 * mesh) keeps neighbouring blocks continuous. Returns the geometry.
 */
export function applyWorldUVs(geometry, metres = 1, offset = { x: 0, y: 0, z: 0 }) {
  const pos = geometry.attributes.position, nrm = geometry.attributes.normal;
  if (!pos || !nrm) return geometry;
  let uv = geometry.attributes.uv;
  if (!uv || uv.count !== pos.count) { uv = new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2); geometry.setAttribute('uv', uv); }
  const k = 1 / (metres || 1); const ox = offset.x || 0, oy = offset.y || 0, oz = offset.z || 0;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) + ox, y = pos.getY(i) + oy, z = pos.getZ(i) + oz;
    const nx = nrm.getX(i), ny = nrm.getY(i), nz = nrm.getZ(i);
    const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
    let u, v;
    if (ay >= ax && ay >= az) { u = x; v = ny > 0 ? -z : z; } else if (ax >= az) { u = nx > 0 ? -z : z; v = y; } else { u = nz > 0 ? x : -x; v = y; }
    uv.setXY(i, u * k, v * k);
  }
  uv.needsUpdate = true;
  return geometry;
}

// ------------------------------------------------------------------ library
/**
 * @param {THREE.WebGLRenderer} renderer
 * @param {{quality?: 'low'|'medium'|'high'|'ultra', size?: number, workers?: number|false}} [options]
 */
export function createMaterialLibrary(renderer, options = {}) {
  const caps = renderer?.capabilities;
  const maxAniso = Math.max(1, caps?.getMaxAnisotropy?.() ?? 1);
  const maxTex = caps?.maxTextureSize ?? 4096;
  let quality = options.quality || readPersistedQuality() || 'high';
  const sizeFor = (q) => Math.min(maxTex, options.size || QUALITY_SIZE[q] || 1024);
  let targetSize = sizeFor(quality);
  const anisoFor = (q) => (q === 'low' ? Math.min(4, maxAniso) : q === 'medium' ? Math.min(8, maxAniso) : maxAniso);
  let aniso = anisoFor(quality);

  const entries = new Map(); // name -> { name, recipe, def, material, size, wanted, textures:Set }
  const aliases = new Map(); // unknown name -> fallback material
  const wetU = { value: 0 };
  const timeU = { value: 0 };
  let wetness = 0;
  let disposed = false;
  const waiters = [];

  // ---------- textures
  function makeTex(data, size, srgb) {
    const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true; t.anisotropy = aniso; t.flipY = false; t.unpackAlignment = 4;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.needsUpdate = true;
    return t;
  }

  function applySet(entry, set) {
    if (disposed) return;
    const m = entry.material; const old = entry.textures;
    const map = makeTex(set.albedo, set.size, true), nrm = makeTex(set.normal, set.size, false), orm = makeTex(set.orm, set.size, false);
    const fresh = new Set([map, nrm, orm]);
    const first = !m.map;
    m.map = map; m.normalMap = nrm; m.roughnessMap = orm;
    if (entry.def.kind !== 'water') m.metalnessMap = orm;
    if (entry.def.ao !== false && entry.def.kind !== 'water' && entry.def.kind !== 'glass') m.aoMap = orm;
    if (set.emissive) { const em = makeTex(set.emissive, set.size, true); m.emissiveMap = em; fresh.add(em); }
    if (first) m.needsUpdate = true;
    if (entry.variants) for (const v of entry.variants) syncVariant(v, m);
    entry.textures = fresh; entry.size = set.size;
    for (const t of old) t.dispose();
  }

  const MAP_SLOTS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap'];
  function syncVariant(v, base) {
    let changed = false;
    for (const k of MAP_SLOTS) if (v[k] !== base[k]) { if (!v[k] !== !base[k]) changed = true; v[k] = base[k]; }
    if (changed) v.needsUpdate = true;
  }

  // ---------- material construction
  function buildMaterial(name, def) {
    let m;
    const common = { roughness: 1, metalness: 1 };
    if (def.kind === 'glass') {
      m = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 1, metalness: 0, transparent: true, opacity: 1, ior: 1.5, specularIntensity: 1, envMapIntensity: 1.3, side: THREE.DoubleSide, depthWrite: false });
    } else if (def.kind === 'water') {
      m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0, envMapIntensity: def.env ?? 1 });
    } else {
      m = new THREE.MeshStandardMaterial({ color: 0xffffff, ...common });
      if (def.env != null) m.envMapIntensity = def.env;
    }
    m.name = `bm:${name}`;
    const ns = def.ns ?? 1; m.normalScale = new THREE.Vector2(ns, ns);
    if (def.emissive) { m.emissive = new THREE.Color(def.emissive[0]); m.emissiveIntensity = def.emissive[1]; }
    m.userData.bmName = name; m.userData.uvScale = UV_SCALE[name] ?? 2;
    m.userData.surface = surfaceForMaterial(name);
    if (!NO_MACRO.has(name) && def.kind !== 'water' && def.kind !== 'glass') {
      const porosity = { value: def.wet || 0 };
      const macroAmt = { value: def.macro ?? 1 };
      const wet = def.wet > 0;
      m.onBeforeCompile = surfacePatch(wet ? { bmWet: wetU, bmPorosity: porosity, bmMacroAmt: macroAmt } : { bmMacroAmt: macroAmt }, wet);
      m.customProgramCacheKey = () => (wet ? 'bm-surf-v2-wet' : 'bm-surf-v2');
      m.userData.porosity = porosity;
      m.userData.macro = macroAmt;
    } else if (def.kind === 'water') {
      m.onBeforeCompile = (shader) => {
        shader.uniforms.bmTime = timeU;
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform float bmTime;')
          .replace('#include <normal_fragment_maps>', WATER_NORMAL);
      };
      m.customProgramCacheKey = () => 'bm-water-v1';
      m.onBeforeRender = () => { timeU.value = (globalThis.performance?.now?.() ?? Date.now()) / 1000; };
    }
    return m;
  }

  // ---------- generation scheduling (worker pool with main-thread fallback)
  let pool = null; let poolBroken = options.workers === false;
  let jobSeq = 0; const jobs = new Map(); // id -> {name, size}
  const fallbackQueue = [];
  let fallbackScheduled = false;

  function initPool() {
    if (pool || poolBroken) return pool;
    try {
      if (typeof Worker === 'undefined') { poolBroken = true; return null; }
      const hc = globalThis.navigator?.hardwareConcurrency || 4;
      const count = Math.max(1, Math.min(options.workers || 3, hc - 1));
      const url = new URL('./textures.js', import.meta.url);
      pool = [];
      for (let i = 0; i < count; i++) {
        const w = new Worker(url, { type: 'module', name: `bm-textures-${i}` });
        w.busy = 0;
        w.onmessage = (e) => onResult(w, e.data);
        w.onerror = (e) => { e.preventDefault?.(); failPool(`worker error: ${e.message || 'load failed'}`); };
        pool.push(w);
      }
    } catch (err) { failPool(String(err?.message || err)); }
    return pool;
  }

  function failPool(reason) {
    if (poolBroken) return;
    poolBroken = true;
    console.warn(`[materials] texture workers unavailable (${reason}); generating on the main thread`);
    if (pool) for (const w of pool) { try { w.terminate(); } catch {} }
    pool = null;
    for (const [id, job] of jobs) { jobs.delete(id); queueFallback(job.name, job.size); }
  }

  function onResult(w, msg) {
    w.busy = Math.max(0, w.busy - 1);
    const job = jobs.get(msg.id); jobs.delete(msg.id);
    if (!job) return;
    const entry = entries.get(job.name);
    if (msg.error) { console.warn(`[materials] ${job.name}: ${msg.error}`); if (entry) entry.pending = false; settle(); return; }
    if (entry && entry.wanted === msg.size) { applySet(entry, msg.set); entry.pending = false; }
    settle();
  }

  function queueFallback(name, size) {
    fallbackQueue.push({ name, size });
    if (fallbackScheduled) return;
    fallbackScheduled = true;
    const run = () => {
      fallbackScheduled = false;
      const job = fallbackQueue.shift();
      if (job && !disposed) {
        const entry = entries.get(job.name);
        if (entry && entry.wanted === job.size) {
          try { applySet(entry, generateTextureSet(entry.recipe, job.size)); } catch (err) { console.warn(`[materials] ${job.name}:`, err); }
          entry.pending = false;
        }
        settle();
      }
      if (fallbackQueue.length) { fallbackScheduled = true; schedule(run); }
    };
    schedule(run);
  }
  const schedule = (fn) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 400 }) : setTimeout(fn, 30));

  function requestFull(entry) {
    if (entry.size === entry.wanted) return;
    entry.pending = true;
    if (initPool()) {
      const id = ++jobSeq; jobs.set(id, { name: entry.name, size: entry.wanted });
      let w = pool[0]; for (const c of pool) if (c.busy < w.busy) w = c;
      w.busy++;
      w.postMessage({ id, name: entry.recipe, size: entry.wanted });
    } else {
      queueFallback(entry.name, entry.wanted);
    }
  }

  function settle() {
    if (waiters.length === 0) return;
    if ([...entries.values()].some((e) => e.pending)) return;
    for (const r of waiters.splice(0)) r();
  }

  // ---------- public API
  function get(name) {
    let entry = entries.get(name);
    if (entry) return entry.material;
    if (aliases.has(name)) return aliases.get(name);
    let recipe = name;
    if (!RECIPES[name]) {
      console.warn(`[materials] unknown material "${name}", using concrete`);
      if (name !== 'concrete') { const m = get('concrete'); aliases.set(name, m); return m; }
    }
    const def = DEFS[name] || {};
    const material = buildMaterial(name, def);
    entry = { name, recipe, def, material, size: 0, wanted: targetSize, textures: new Set(), pending: false };
    entries.set(name, entry);
    // immediate low-res preview (cheap) so the surface is never flat
    const pv = Math.min(PREVIEW_SIZE, targetSize);
    try { applySet(entry, generateTextureSet(recipe, pv)); } catch (err) { console.warn(`[materials] preview ${name} failed`, err); }
    requestFull(entry);
    return material;
  }

  /**
   * A tinted copy of a library material (same textures, wetness and macro variation,
   * kept in sync when full-resolution textures arrive). `props` are material fields
   * (roughness, metalness multipliers, side, polygonOffset...). Caller disposes it.
   */
  function variant(name, color, props = {}) {
    const base = get(name);
    const entry = entries.get(name) || entries.get('concrete');
    const v = base.clone();
    v.onBeforeCompile = base.onBeforeCompile;
    v.customProgramCacheKey = base.customProgramCacheKey;
    v.onBeforeRender = base.onBeforeRender;
    v.name = `${base.name}~${typeof color === 'number' ? color.toString(16) : color}`;
    if (color != null) v.color.set(color);
    for (const [k, val] of Object.entries(props)) { if (v[k] && v[k].isColor) v[k].set(val); else v[k] = val; }
    if (entry) {
      (entry.variants ||= new Set()).add(v);
      v.addEventListener('dispose', () => entry.variants?.delete(v));
    }
    return v;
  }

  function setWetness(v) {
    wetness = Math.max(0, Math.min(1, Number(v) || 0));
    wetU.value = wetness;
  }

  function setQuality(q) {
    if (!QUALITY_SIZE[q]) return;
    quality = q; const s = sizeFor(q); aniso = anisoFor(q);
    if (s === targetSize) { for (const e of entries.values()) for (const t of e.textures) { t.anisotropy = aniso; t.needsUpdate = true; } return; }
    targetSize = s;
    for (const e of entries.values()) { e.wanted = s; requestFull(e); }
  }

  /** Start generating materials ahead of use (e.g. during the briefing). */
  function prewarm(names = []) { for (const n of names) if (n) get(n); return ready(); }

  /** Resolves once every requested material has its full-resolution textures. */
  function ready() {
    if (![...entries.values()].some((e) => e.pending)) return Promise.resolve();
    return new Promise((r) => waiters.push(r));
  }

  function dispose() {
    disposed = true;
    if (pool) for (const w of pool) { try { w.terminate(); } catch {} }
    pool = null; jobs.clear(); fallbackQueue.length = 0;
    for (const e of entries.values()) {
      for (const t of e.textures) t.dispose();
      e.material.dispose();
    }
    entries.clear(); aliases.clear();
    for (const r of waiters.splice(0)) r();
  }

  return {
    names: MATERIAL_NAMES,
    extraNames: EXTRA_MATERIAL_NAMES,
    uvScale: UV_SCALE,
    get,
    variant,
    has: (name) => !!RECIPES[name],
    setWetness,
    get wetness() { return wetness; },
    setQuality,
    get quality() { return quality; },
    prewarm,
    ready,
    surfaceOf: surfaceForMaterial,
    applyWorldUVs,
    stats: () => ({ size: targetSize, materials: entries.size, pending: [...entries.values()].filter((e) => e.pending).length, workers: pool ? pool.length : 0 }),
    dispose,
  };
}
