// Pickups (owned by O5): pure simulation rules for ammo, health, armor, grenades
// and dropped weapons, plus the procedural VIEW models for them.
//
// Sim half (headless-safe): no DOM, no three.js import, seeded rng only. The
// interaction system (interactables.js) owns the state arrays and calls these.
// View half: model builders take THREE as an argument and are only called by
// createPickupViewSystem() when a renderer exists.
import { WEAPONS } from '../weapons/weaponDefs.js';

export const PICKUP_KINDS = ['ammo', 'health', 'armor', 'grenades', 'weapon'];
export const PICKUP_RADIUS = 1.3;        // auto-pickup reach (XZ metres)
export const PICKUP_HEIGHT = 1.6;        // max vertical offset feet <-> pickup
export const SWAP_RADIUS = 2.0;          // hold-to-swap reach for dropped weapons
export const SWAP_TIME = 0.5;            // seconds of holding interact to swap
export const DROP_TTL = 90;              // seconds before an enemy drop despawns
export const MAX_DROPPED_WEAPONS = 10;   // oldest dropped guns despawn beyond this
export const ARMOR_MAX = 100;
export const HEALTH_AMOUNT = 35;
export const ARMOR_AMOUNT = 50;
export const GRENADE_MAX = { frag: 4, flash: 3 };

/** Ammo families: weapons that share a calibre share ammo pickups. */
export const AMMO_FAMILY = { rifle: '556', lmg: '556', smg: '9mm', pistol: '9mm', shotgun: '12ga', sniper: '338' };
export const FAMILY_LABEL = { '556': '5.56 MM', '9mm': '9 MM', '12ga': '12 GA', '338': '.338 LM', any: '5.56 MM' };
/** Fallback weapon per enemy type when the enemy record is already gone. */
export const ENEMY_WEAPON = { rifleman: 'rifle', smg: 'smg', shotgunner: 'shotgun', heavy: 'lmg', sniper: 'sniper', officer: 'pistol' };

/** Drop chances per enemy type (rolled in a fixed order with the seeded rng). */
export const DROP_TABLE = {
  default: { weapon: 1, ammo: 0.55, health: 0.1, armor: 0.05, grenades: 0.08 },
  heavy: { weapon: 1, ammo: 0.7, health: 0.15, armor: 0.3, grenades: 0.1 },
  officer: { weapon: 1, ammo: 0.5, health: 0.25, armor: 0.1, grenades: 0.25 },
  sniper: { weapon: 1, ammo: 0.6, health: 0.1, armor: 0.03, grenades: 0.05 },
};

export const familyOf = (weaponId) => (weaponId ? AMMO_FAMILY[weaponId] || weaponId : null);
export const weaponDef = (id) => (id && WEAPONS[id]) || null;
export const reserveCap = (defId) => weaponDef(defId)?.reserveMax ?? 300;

const hashStr = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; };
/** Deterministic pseudo-random yaw from a string (no rng consumption). */
export const yawFromString = (s) => (hashStr(String(s)) % 6283) / 1000;

/**
 * Build a pickup record (plain JSON, lives in state.pickups).
 * opts: {weaponId, family, amount, ammo, reserve, frag, flash, ttl (s), yaw, dropped, prompt}
 */
export function makePickup(id, kind, pos, opts = {}, tick = 0) {
  const pk = { id, kind, pos: { x: pos.x, y: pos.y || 0, z: pos.z }, yaw: opts.yaw ?? yawFromString(id), spawnTick: tick };
  if (kind === 'weapon') {
    const def = weaponDef(opts.weaponId) || WEAPONS.rifle;
    pk.weaponId = def.id;
    pk.ammo = Math.max(0, Math.round(opts.ammo ?? def.magSize));
    pk.reserve = Math.max(0, Math.round(opts.reserve ?? def.magSize));
    pk.prompt = opts.prompt || `Swap for the ${def.name}`;
  } else if (kind === 'ammo') {
    pk.family = opts.family ?? (opts.weaponId ? familyOf(opts.weaponId) : null); // null = universal ammo can
    if (opts.weaponId) pk.weaponId = opts.weaponId;
    if (opts.amount != null) pk.amount = Math.round(opts.amount);
  } else if (kind === 'grenades') {
    pk.frag = Math.round(opts.frag ?? 1);
    pk.flash = Math.round(opts.flash ?? 1);
  } else if (opts.amount != null) {
    pk.amount = opts.amount;
  }
  const ttl = opts.ttl ?? (opts.dropped ? DROP_TTL : null);
  if (ttl != null) pk.expireTick = tick + Math.round(ttl * 60);
  if (opts.dropped) pk.dropped = true;
  return pk;
}

/** Slots an ammo pickup feeds (universal cans feed every slot). */
function ammoSlots(p, pk) {
  const slots = p.slots || [];
  if (!pk.family) return slots.filter(Boolean);
  return slots.filter((s) => s && familyOf(s.defId) === pk.family);
}

/** Pure: would the player take this pickup right now (auto-pickup)? */
export function canCollect(state, pk) {
  const p = state.player;
  if (!p || p.alive === false || !pk) return false;
  switch (pk.kind) {
    case 'health': return p.hp < (p.maxHp ?? 100);
    case 'armor': return (p.armor || 0) < ARMOR_MAX;
    case 'grenades': {
      const g = p.grenades || {};
      return ((pk.frag || 0) > 0 && (g.frag || 0) < GRENADE_MAX.frag) || ((pk.flash || 0) > 0 && (g.flash || 0) < GRENADE_MAX.flash);
    }
    case 'ammo': return ammoSlots(p, pk).some((s) => (s.reserve || 0) < reserveCap(s.defId));
    case 'weapon': {
      if ((pk.ammo || 0) + (pk.reserve || 0) <= 0) return false;
      return (p.slots || []).some((s) => s && s.defId === pk.weaponId && (s.reserve || 0) < reserveCap(s.defId));
    }
    default: return false;
  }
}

/** Ammo a universal can gives one slot. */
const canRounds = (defId) => { const d = weaponDef(defId); return d ? Math.max(d.magSize * 2, Math.ceil(d.reserveMax * 0.5)) : 60; };
/** Ammo a family magazine drop gives when it carries no explicit amount. */
const dropRounds = (defId) => { const d = weaponDef(defId); return d ? Math.max(2, Math.min(60, d.magSize)) : 30; };

/**
 * Pure-ish: apply a pickup to the player. Mutates state.player (and pk for
 * partially drained weapons). Returns {consumed, amount, kind, weaponId?} or null.
 */
export function applyPickup(state, pk) {
  if (!canCollect(state, pk)) return null;
  const p = state.player;
  switch (pk.kind) {
    case 'health': {
      const amt = Math.min(pk.amount ?? HEALTH_AMOUNT, (p.maxHp ?? 100) - p.hp);
      p.hp += amt;
      return { consumed: true, kind: 'health', amount: Math.round(amt) };
    }
    case 'armor': {
      const amt = Math.min(pk.amount ?? ARMOR_AMOUNT, ARMOR_MAX - (p.armor || 0));
      p.armor = (p.armor || 0) + amt;
      return { consumed: true, kind: 'armor', amount: Math.round(amt) };
    }
    case 'grenades': {
      p.grenades = p.grenades || { frag: 0, flash: 0 };
      const f = Math.max(0, Math.min(pk.frag || 0, GRENADE_MAX.frag - (p.grenades.frag || 0)));
      const fl = Math.max(0, Math.min(pk.flash || 0, GRENADE_MAX.flash - (p.grenades.flash || 0)));
      p.grenades.frag = (p.grenades.frag || 0) + f;
      p.grenades.flash = (p.grenades.flash || 0) + fl;
      return { consumed: true, kind: 'grenades', amount: f + fl, frag: f, flash: fl };
    }
    case 'ammo': {
      let total = 0; let firstId = null;
      for (const s of ammoSlots(p, pk)) {
        const cap = reserveCap(s.defId);
        const give = pk.family ? (pk.amount ?? dropRounds(pk.weaponId || s.defId)) : (pk.amount ?? canRounds(s.defId));
        const add = Math.max(0, Math.min(give, cap - (s.reserve || 0)));
        if (add > 0 && !firstId) firstId = s.defId;
        s.reserve = (s.reserve || 0) + add; total += add;
      }
      return { consumed: true, kind: 'ammo', amount: total, weaponId: pk.weaponId || firstId || undefined };
    }
    case 'weapon': {
      const s = p.slots.find((x) => x && x.defId === pk.weaponId);
      const want = reserveCap(s.defId) - (s.reserve || 0);
      let take = Math.min(want, (pk.ammo || 0) + (pk.reserve || 0));
      s.reserve = (s.reserve || 0) + take;
      const fromReserve = Math.min(pk.reserve || 0, take); pk.reserve -= fromReserve; take -= fromReserve;
      pk.ammo = Math.max(0, (pk.ammo || 0) - take);
      const amount = fromReserve + take;
      return { consumed: pk.ammo + pk.reserve <= 0, kind: 'ammo', amount, weaponId: pk.weaponId };
    }
    default: return null;
  }
}

/**
 * Roll the drops for a killed enemy. Always consumes rng in the same order so
 * runs replay identically. Returns [{kind, opts}] with opts for makePickup
 * (positions are filled in by the caller).
 */
export function rollEnemyDrops(rng, enemyType, weaponId) {
  const t = DROP_TABLE[enemyType] || DROP_TABLE.default;
  const def = weaponDef(weaponId);
  const out = [];
  const rWeapon = rng.next(), rAmmo = rng.next(), rHealth = rng.next(), rArmor = rng.next(), rGren = rng.next();
  const rFill = rng.next(), rRes = rng.next(), rFlash = rng.next();
  if (def && rWeapon < t.weapon) {
    out.push({ kind: 'weapon', opts: { weaponId: def.id, ammo: Math.max(1, Math.round(def.magSize * (0.35 + 0.65 * rFill))), reserve: Math.round(def.magSize * rRes), dropped: true } });
  }
  if (def && rAmmo < t.ammo) {
    out.push({ kind: 'ammo', opts: { weaponId: def.id, family: familyOf(def.id), amount: Math.max(2, Math.round(dropRounds(def.id) * (0.6 + 0.4 * rFill))), dropped: true } });
  }
  if (rHealth < t.health) out.push({ kind: 'health', opts: { amount: 25, dropped: true } });
  if (rArmor < t.armor) out.push({ kind: 'armor', opts: { amount: 35, dropped: true } });
  if (rGren < t.grenades) out.push({ kind: 'grenades', opts: { frag: 1, flash: rFlash < 0.4 ? 1 : 0, dropped: true } });
  return out;
}

// ---------------------------------------------------------------------------
// VIEW: procedural pickup models. Origin at the ground, front toward +Z.
// ---------------------------------------------------------------------------

let pickupMats = null;
function mats(THREE) {
  if (pickupMats) return pickupMats;
  const std = (color, roughness = 0.7, metalness = 0, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });
  pickupMats = {
    od: std(0x4b5132, 0.62, 0.35),          // olive drab paint on steel
    odDark: std(0x353a25, 0.7, 0.3),
    steel: std(0x5d6064, 0.42, 0.85),
    blackened: std(0x1d1e20, 0.5, 0.6),
    polymer: std(0x232425, 0.78, 0.05),
    coyote: std(0x7c6a4c, 0.92, 0),           // nylon
    ranger: std(0x4a4f3c, 0.92, 0),
    patch: std(0xd9d6cc, 0.85, 0),
    stripe: std(0x9b2f22, 0.8, 0),
    ceramic: std(0x3b3d3c, 0.85, 0.05),
    label: std(0xc8b98d, 0.9, 0),
    cardboard: std(0x8d6f48, 0.95, 0),
    brass: std(0xb0893d, 0.35, 0.9),
    red: std(0x8a1f19, 0.6, 0.05),
    grenadeBody: std(0x3f4630, 0.55, 0.3),
  };
  return pickupMats;
}

const geoCache = new Map();
function geo(key, make) { if (!geoCache.has(key)) geoCache.set(key, make()); return geoCache.get(key); }

let stencilCache = new Map();
function stencilTexture(THREE, text, sub) {
  const key = `${text}|${sub}`;
  if (stencilCache.has(key)) return stencilCache.get(key);
  let tex = null;
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas'); c.width = 256; c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = '#4b5132'; g.fillRect(0, 0, 256, 128);
    // worn paint: blotches + scratches
    for (let i = 0; i < 60; i++) { g.fillStyle = `rgba(${Math.random() < 0.5 ? '30,32,20' : '110,112,90'},${0.08 + Math.random() * 0.1})`; g.fillRect(Math.random() * 256, Math.random() * 128, 2 + Math.random() * 18, 1 + Math.random() * 4); }
    g.fillStyle = 'rgba(226,214,170,0.88)';
    g.font = 'bold 30px "Arial Narrow", Arial, sans-serif'; g.textAlign = 'center';
    g.fillText(text, 128, 56);
    g.font = '18px "Arial Narrow", Arial, sans-serif'; g.fillText(sub, 128, 86);
    tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  }
  stencilCache.set(key, tex);
  return tex;
}

const mesh = (THREE, geometry, material, x = 0, y = 0, z = 0) => {
  const m = new THREE.Mesh(geometry, material); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; return m;
};

/** M2-style ammo can. */
function buildAmmoCan(THREE, family) {
  const M = mats(THREE); const g = new THREE.Group();
  const L = 0.3, H = 0.18, W = 0.15;
  g.add(mesh(THREE, geo('can_body', () => new THREE.BoxGeometry(L, H, W)), M.od, 0, H / 2, 0));
  g.add(mesh(THREE, geo('can_lid', () => new THREE.BoxGeometry(L + 0.012, 0.03, W + 0.012)), M.odDark, 0, H + 0.006, 0));
  // carry handle folded flat + hinge rods
  g.add(mesh(THREE, geo('can_handle', () => new THREE.BoxGeometry(0.12, 0.012, 0.024)), M.blackened, 0, H + 0.028, 0));
  g.add(mesh(THREE, geo('can_latch', () => new THREE.BoxGeometry(0.05, 0.07, 0.014)), M.odDark, L / 2 + 0.004, H - 0.02, 0).rotateY(Math.PI / 2));
  // pressed ribs on the long sides
  const rib = geo('can_rib', () => new THREE.BoxGeometry(0.012, H * 0.7, 0.006));
  for (const sx of [-0.09, 0.09]) for (const sz of [-1, 1]) g.add(mesh(THREE, rib, M.odDark, sx, H * 0.45, sz * (W / 2 + 0.002)));
  const tex = stencilTexture(THREE, `CTG ${FAMILY_LABEL[family || 'any'] || '5.56 MM'}`, family ? 'LINKED  M27' : '840 RDS  BALL');
  if (tex) {
    const lab = new THREE.Mesh(geo('can_label', () => new THREE.PlaneGeometry(0.2, 0.1)), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7, metalness: 0.2 }));
    lab.position.set(0, H * 0.48, W / 2 + 0.0045); g.add(lab);
  }
  return g;
}

/** Two loose magazines (rifle/SMG) or a box of shells/cartridges. */
function buildMagDrop(THREE, family) {
  const M = mats(THREE); const g = new THREE.Group();
  if (family === '12ga' || family === '338') {
    const box = mesh(THREE, geo('shellbox', () => new THREE.BoxGeometry(0.11, 0.06, 0.08)), M.cardboard, 0, 0.03, 0);
    g.add(box);
    const shell = geo(family === '12ga' ? 'shell12' : 'cart338', () => (family === '12ga' ? new THREE.CylinderGeometry(0.0105, 0.0105, 0.07, 10) : new THREE.CylinderGeometry(0.0075, 0.0075, 0.09, 8)));
    const smat = family === '12ga' ? M.red : M.brass;
    for (let i = 0; i < 3; i++) { const s = mesh(THREE, shell, smat, 0.09 + i * 0.025, 0.011, -0.02 + i * 0.03); s.rotation.z = Math.PI / 2; s.rotation.y = 0.3 * i; g.add(s); }
    return g;
  }
  const long = family === '556';
  const magGeo = geo(long ? 'mag556' : 'mag9', () => new THREE.BoxGeometry(long ? 0.07 : 0.032, 0.026, long ? 0.2 : 0.17));
  const a = mesh(THREE, magGeo, long ? M.polymer : M.blackened, 0, 0.013, 0); a.rotation.y = 0.2; g.add(a);
  const b = mesh(THREE, magGeo, long ? M.polymer : M.blackened, 0.06, 0.013, 0.03); b.rotation.y = -0.45; g.add(b);
  const top = geo('magtop', () => new THREE.BoxGeometry(0.012, 0.012, 0.02));
  g.add(mesh(THREE, top, M.brass, 0, 0.02, -0.09).rotateY(0.2));
  return g;
}

/** IFAK pouch with a cross patch (white cross on olive; no protected emblems). */
function buildMedkit(THREE) {
  const M = mats(THREE); const g = new THREE.Group();
  const body = mesh(THREE, geo('ifak', () => { const b = new THREE.BoxGeometry(0.22, 0.12, 0.13, 2, 2, 2); return b; }), M.ranger, 0, 0.06, 0);
  g.add(body);
  g.add(mesh(THREE, geo('ifak_lid', () => new THREE.BoxGeometry(0.225, 0.02, 0.135)), M.odDark, 0, 0.12, 0));
  g.add(mesh(THREE, geo('ifak_strap', () => new THREE.BoxGeometry(0.03, 0.124, 0.137)), M.coyote, -0.07, 0.061, 0));
  g.add(mesh(THREE, geo('ifak_strap', () => new THREE.BoxGeometry(0.03, 0.124, 0.137)), M.coyote, 0.07, 0.061, 0));
  g.add(mesh(THREE, geo('ifak_tab', () => new THREE.BoxGeometry(0.05, 0.008, 0.03)), M.stripe, 0, 0.132, 0.06));
  const cv = geo('cross_v', () => new THREE.BoxGeometry(0.018, 0.06, 0.003));
  const ch = geo('cross_h', () => new THREE.BoxGeometry(0.06, 0.018, 0.003));
  g.add(mesh(THREE, cv, M.patch, 0, 0.065, 0.0665));
  g.add(mesh(THREE, ch, M.patch, 0, 0.065, 0.0665));
  return g;
}

/** Ballistic plate in a cover, shooter's cut, lying slightly propped. */
function buildArmorPlate(THREE) {
  const M = mats(THREE); const g = new THREE.Group();
  const plateGeo = geo('plate', () => {
    const s = new THREE.Shape(); const w = 0.125, h = 0.16, c = 0.045;
    s.moveTo(-w, -h); s.lineTo(w, -h); s.lineTo(w, h - c); s.lineTo(w - c, h); s.lineTo(-w + c, h); s.lineTo(-w, h - c); s.lineTo(-w, -h);
    const e = new THREE.ExtrudeGeometry(s, { depth: 0.02, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.006, bevelSegments: 2 });
    e.center(); return e;
  });
  const plate = mesh(THREE, plateGeo, M.ceramic, 0, 0.022, 0);
  plate.rotation.x = -Math.PI / 2 + 0.08; g.add(plate);
  const tag = mesh(THREE, geo('plate_tag', () => new THREE.BoxGeometry(0.09, 0.003, 0.05)), M.label, 0.02, 0.04, 0.03);
  tag.rotation.x = 0.08; g.add(tag);
  // second plate under it, offset — they come in pairs
  const p2 = mesh(THREE, plateGeo, M.coyote, -0.03, 0.006, -0.04); p2.rotation.x = -Math.PI / 2; p2.rotation.z = 0.35; g.add(p2);
  return g;
}

function buildFrag(THREE) {
  const M = mats(THREE); const g = new THREE.Group();
  const body = mesh(THREE, geo('frag_body', () => new THREE.SphereGeometry(0.032, 14, 10)), M.grenadeBody); body.scale.set(1, 1.18, 1); g.add(body);
  g.add(mesh(THREE, geo('frag_fuse', () => new THREE.CylinderGeometry(0.012, 0.014, 0.025, 10)), M.steel, 0, 0.045, 0));
  const spoon = mesh(THREE, geo('frag_spoon', () => new THREE.BoxGeometry(0.012, 0.06, 0.006)), M.steel, 0, 0.025, 0.034); spoon.rotation.x = 0.12; g.add(spoon);
  g.add(mesh(THREE, geo('frag_ring', () => new THREE.TorusGeometry(0.012, 0.0022, 6, 14)), M.steel, 0.02, 0.05, 0).rotateY(Math.PI / 2));
  return g;
}

function buildGrenadePouch(THREE, pk) {
  const M = mats(THREE); const g = new THREE.Group();
  const pouch = mesh(THREE, geo('gpouch', () => new THREE.BoxGeometry(0.18, 0.09, 0.08)), M.coyote, 0, 0.045, 0); g.add(pouch);
  g.add(mesh(THREE, geo('gpouch_flap', () => new THREE.BoxGeometry(0.185, 0.012, 0.085)), M.ranger, 0, 0.095, 0));
  const f1 = buildFrag(THREE); f1.rotation.z = Math.PI / 2 - 0.2; f1.position.set(0.13, 0.033, 0.03); g.add(f1);
  if ((pk?.frag || 0) > 1) { const f2 = buildFrag(THREE); f2.rotation.x = Math.PI / 2; f2.position.set(-0.05, 0.035, 0.1); g.add(f2); }
  if ((pk?.flash || 0) > 0) {
    const fb = mesh(THREE, geo('flash_body', () => new THREE.CylinderGeometry(0.022, 0.022, 0.11, 12)), M.steel, -0.13, 0.024, 0.02);
    fb.rotation.z = Math.PI / 2; fb.rotation.y = 0.4; g.add(fb);
  }
  return g;
}

/** Fallback dropped gun when no gun model module is available. */
function buildSimpleGun(THREE, weaponId) {
  const M = mats(THREE); const g = new THREE.Group();
  const def = weaponDef(weaponId);
  const len = { pistol: 0.2, smg: 0.55, shotgun: 0.95, sniper: 1.15, lmg: 1.0 }[def?.id] ?? 0.85;
  g.add(mesh(THREE, new THREE.BoxGeometry(0.05, 0.07, len * 0.55), M.blackened, 0, 0, -len * 0.1));
  g.add(mesh(THREE, new THREE.CylinderGeometry(0.011, 0.011, len * 0.45, 8).rotateX(Math.PI / 2), M.steel, 0, 0.012, -len * 0.55));
  g.add(mesh(THREE, new THREE.BoxGeometry(0.035, 0.12, 0.05), M.polymer, 0, -0.07, 0.04));
  if (def?.id !== 'pistol') g.add(mesh(THREE, new THREE.BoxGeometry(0.04, 0.08, 0.22), M.polymer, 0, -0.01, len * 0.28));
  return g;
}

/**
 * View: build the model for a pickup record. `gunFactory(defId)` (optional)
 * returns a THREE.Object3D for weapons. Returns a Group with origin on the ground.
 */
export function createPickupModel(THREE, pk, materials, gunFactory) {
  let inner;
  switch (pk.kind) {
    case 'ammo': inner = pk.family ? buildMagDrop(THREE, pk.family) : buildAmmoCan(THREE, null); break;
    case 'health': inner = buildMedkit(THREE); break;
    case 'armor': inner = buildArmorPlate(THREE); break;
    case 'grenades': inner = buildGrenadePouch(THREE, pk); break;
    case 'weapon': {
      let gun = null;
      try { gun = gunFactory?.(pk.weaponId) || null; } catch (err) { gun = null; }
      if (!gun) gun = buildSimpleGun(THREE, pk.weaponId);
      gun.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
      // lay it on its left side, then rest the lowest point on the ground
      const holder = new THREE.Group();
      gun.rotation.z = Math.PI / 2;
      holder.add(gun);
      holder.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(holder);
      if (Number.isFinite(box.min.y)) { gun.position.y -= box.min.y - 0.004; gun.position.x -= (box.min.x + box.max.x) / 2; gun.position.z -= (box.min.z + box.max.z) / 2; }
      inner = holder;
      break;
    }
    default: inner = buildAmmoCan(THREE, null);
  }
  const g = new THREE.Group();
  g.add(inner);
  g.userData.inner = inner;
  return g;
}
