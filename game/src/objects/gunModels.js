// Procedural weapon models (O2). Contract: createGunModel(defId, materials, THREE?) -> THREE.Group.
// Gun space: metres, muzzle toward -Z, +Z toward the shooter, origin at the top of the pistol grip.
// Named anchors: muzzle, sight (eye point when aiming), magazine (detachable group), leftHand,
// rightHand, eject, bolt (moving part: carrier / pump / bolt-action bolt / pistol slide).
// Static parts are merged per material: <= 7 meshes + magazine + bolt per weapon.
import * as THREE from 'three';
import { GunBuilder } from './guns/builder.js';
import { buildRifle } from './guns/rifle.js';
import { buildSmg } from './guns/smg.js';
import { buildShotgun } from './guns/shotgun.js';
import { buildSniper } from './guns/sniper.js';
import { buildLmg } from './guns/lmg.js';
import { buildPistol } from './guns/pistol.js';
import { WEAPONS } from '../weapons/weaponDefs.js';

export const GUN_IDS = ['rifle', 'smg', 'shotgun', 'sniper', 'lmg', 'pistol'];
const BUILDERS = { rifle: buildRifle, smg: buildSmg, shotgun: buildShotgun, sniper: buildSniper, lmg: buildLmg, pistol: buildPistol };
/** Default optic per weapon when the WeaponDef does not specify one. */
export const DEFAULT_OPTICS = { rifle: 'reddot', smg: 'holo', shotgun: 'iron', sniper: 'scope8x', lmg: 'iron', pistol: 'iron' };
const OPTICS = new Set(['iron', 'reddot', 'holo', 'scope4x', 'scope8x']);
const ANCHORS = ['muzzle', 'sight', 'leftHand', 'rightHand', 'eject'];

/** Optic fitted to a weapon: WeaponDef.scope when valid, else the per-weapon default. */
export function opticFor(defId) {
  const s = WEAPONS?.[defId]?.scope;
  return OPTICS.has(s) ? s : DEFAULT_OPTICS[defId] || 'iron';
}

// ---------------------------------------------------------------- materials
const FALLBACK = {
  gun_metal: { color: 0x2a2c2e, roughness: 0.42, metalness: 0.75 },
  gun_polymer: { color: 0x2d2b27, roughness: 0.78, metalness: 0.0 },
  gun_wood: { color: 0x5b3a22, roughness: 0.6, metalness: 0.0 },
};
const matCache = new WeakMap();
const NO_LIB = {};

function libGet(lib, name) {
  try {
    if (lib?.names && !lib.names.includes(name)) return null;
    const m = lib?.get?.(name);
    return m && m.isMaterial ? m : null;
  } catch { return null; }
}
function base(lib, name) {
  return libGet(lib, name) || new THREE.MeshStandardMaterial({ name: `o2:${name}`, ...FALLBACK[name] });
}
function derive(src, name, p) {
  const m = src.clone();
  m.name = `o2:${name}`;
  for (const [k, v] of Object.entries(p)) {
    if (k === 'color') m.color?.set(v);
    else if (k in m) { m[k] = v; if (k === 'map') m.needsUpdate = true; }
  }
  return m;
}

/** Resolve the material slots used by the builders against a material library. */
export function gunMaterials(lib) {
  const key = lib && typeof lib === 'object' ? lib : NO_LIB;
  if (matCache.has(key)) return matCache.get(key);
  const metal = base(lib, 'gun_metal'), polymer = base(lib, 'gun_polymer'), wood = base(lib, 'gun_wood');
  const set = {
    metal, polymer, wood,
    steel: derive(metal, 'gun_steel', { color: 0x3a3b3c, roughness: 0.32, metalness: 0.9 }),
    rubber: derive(polymer, 'gun_rubber', { color: 0x1c1c1b, roughness: 0.92, metalness: 0 }),
    tan: derive(polymer, 'gun_polymer_fde', { color: 0x7d6b4f, roughness: 0.74, metalness: 0, map: null }),
    hull: new THREE.MeshStandardMaterial({ name: 'o2:shell_hull', color: 0x6b1e17, roughness: 0.55, metalness: 0 }),
    dark: new THREE.MeshStandardMaterial({ name: 'o2:gun_cavity', color: 0x080808, roughness: 0.95, metalness: 0.1 }),
    brass: new THREE.MeshStandardMaterial({ name: 'o2:brass', color: 0xb8893a, roughness: 0.35, metalness: 1 }),
    lens: new THREE.MeshPhysicalMaterial({
      name: 'o2:lens', color: 0x23343a, roughness: 0.04, metalness: 0.15, clearcoat: 1, clearcoatRoughness: 0.02,
      iridescence: 0.55, iridescenceIOR: 1.6, transparent: true, opacity: 0.38, depthWrite: false,
    }),
    glow: new THREE.MeshBasicMaterial({ name: 'o2:reticle', color: 0xff2a1a, toneMapped: false }),
    tritium: new THREE.MeshBasicMaterial({ name: 'o2:tritium', color: 0x7dff6a, toneMapped: false }),
  };
  if ('iridescenceThicknessMaximum' in set.lens) { set.lens.iridescenceThicknessMinimum = 220; set.lens.iridescenceThicknessMaximum = 420; }
  set.lens.userData.o2Lens = true;
  matCache.set(key, set);
  return set;
}

// ---------------------------------------------------------------- templates
const templates = new WeakMap(); // matSet -> Map(key -> Group)
const geoCache = new Map();      // key -> {static, mag, bolt, info}

function buildGeometry(defId, hi, optic) {
  const key = `${defId}|${hi ? 'fp' : 'world'}|${optic}`;
  if (geoCache.has(key)) return geoCache.get(key);
  const b = new GunBuilder(hi), mag = new GunBuilder(hi), bolt = new GunBuilder(hi);
  const info = (BUILDERS[defId] || buildRifle)(b, mag, bolt, optic);
  const shift = (parts, o) => { for (const p of parts) p.geometry.translate(-o[0], -o[1], -o[2]); return parts; };
  const entry = { static: b.build(), mag: shift(mag.build(), info.magOrigin), bolt: shift(bolt.build(), info.boltOrigin), info };
  for (const list of [entry.static, entry.mag, entry.bolt]) for (const p of list) { p.geometry.computeBoundingSphere(); p.geometry.computeBoundingBox(); }
  geoCache.set(key, entry);
  return entry;
}

function meshes(parent, parts, mats, hi) {
  // opaque first, lenses last so they blend over the tube interior
  const order = (m) => (m === 'lens' ? 2 : m === 'glow' || m === 'tritium' ? 1 : 0);
  for (const p of [...parts].sort((a, b) => order(a.mat) - order(b.mat))) {
    const mesh = new THREE.Mesh(p.geometry, mats[p.mat] || mats.metal);
    mesh.name = `${parent.name}:${p.mat}`;
    mesh.castShadow = !hi && p.mat !== 'lens' && p.mat !== 'glow';
    mesh.receiveShadow = !hi;
    if (p.mat === 'lens') mesh.renderOrder = 2;
    parent.add(mesh);
  }
}

function makeTemplate(defId, matSet, hi, optic) {
  const geo = buildGeometry(defId, hi, optic);
  const { info } = geo;
  const g = new THREE.Group();
  g.name = `gun:${defId}`;
  meshes(g, geo.static, matSet, hi);
  const magazine = new THREE.Group();
  magazine.name = 'magazine';
  magazine.position.fromArray(info.magOrigin);
  meshes(magazine, geo.mag, matSet, hi);
  if (info.magHidden) magazine.visible = false; // e.g. the shotgun's single loading shell
  g.add(magazine);
  const bolt = new THREE.Group();
  bolt.name = 'bolt';
  bolt.position.fromArray(info.boltOrigin);
  meshes(bolt, geo.bolt, matSet, hi);
  g.add(bolt);
  for (const name of ANCHORS) {
    if (!info[name]) continue;
    const a = new THREE.Object3D();
    a.name = name;
    a.position.fromArray(info[name]);
    // anchors riding on the bolt/pump (e.g. shotgun support hand) are re-parented
    if (info.onBolt?.includes(name)) { a.position.sub(bolt.position); bolt.add(a); } else g.add(a);
  }
  g.getObjectByName('eject')?.rotation.set(0, 0, 0);
  g.userData = {
    defId, optic, lod: hi ? 'fp' : 'world', length: info.length, boltTravel: info.boltTravel ?? 0.05, boltKind: info.boltKind || 'carrier',
    magRest: magazine.position.toArray(), boltRest: bolt.position.toArray(), sightAxis: info.sight.slice(),
    eyeRelief: info.eyeRelief ?? null, magKind: info.magKind || 'box', boltLift: info.boltLift ?? 0, drawCalls: geo.static.length + geo.mag.length + geo.bolt.length,
  };
  return g;
}

function instance(defId, materials, hi, opts) {
  const id = BUILDERS[defId] ? defId : 'rifle';
  const optic = OPTICS.has(opts?.optic) ? opts.optic : opticFor(id);
  const matSet = gunMaterials(materials);
  if (!templates.has(matSet)) templates.set(matSet, new Map());
  const map = templates.get(matSet);
  const key = `${id}|${hi}|${optic}`;
  if (!map.has(key)) map.set(key, makeTemplate(id, matSet, hi, optic));
  const g = map.get(key).clone(true);
  g.userData = structuredClone(map.get(key).userData);
  return g;
}

/**
 * First-person quality weapon model.
 * @param {string} defId rifle|smg|shotgun|sniper|lmg|pistol
 * @param {{get(name:string):THREE.Material}} materials material library (ctx.materials)
 * @param {object} [_THREE] accepted for contract compatibility (module import is used)
 * @param {{optic?:'iron'|'reddot'|'holo'|'scope4x'|'scope8x'}} [opts]
 */
export function createGunModel(defId, materials, _THREE, opts) {
  return instance(defId, materials, true, opts);
}

/** Cheaper LOD (fewer segments, no micro detail) for enemies' hands and dropped pickups. */
export function createWorldGunModel(defId, materials, opts) {
  return instance(defId, materials, false, opts);
}

/** Pre-build geometry so the first weapon switch does not hitch. */
export function warmGunModels(materials) {
  for (const id of GUN_IDS) { createGunModel(id, materials); createWorldGunModel(id, materials); }
}
