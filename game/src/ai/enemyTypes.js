// Enemy archetypes, AI weapon profiles, difficulty scaling and group composition.
// Owned by A1 (enemy AI). Enemy type ids are contractual:
//   rifleman smg shotgunner heavy sniper officer
// Pure data + pure helpers: safe to import headless.

/**
 * hp/armor: armor is a 0..1 damage reduction on body hits (heads take half of it).
 * speed: run speed m/s. accuracy 0..1 (higher = tighter cone). reaction: seconds from
 * first sighting to first shot (scaled by difficulty). sight: max vision range (day, clear).
 * prefRange: distance the archetype likes to fight from. role: default combat tactic.
 */
export const ENEMY_TYPES = {
  rifleman: {
    id: 'rifleman', name: 'Rifleman', hp: 100, armor: 0, speed: 3.4, weaponId: 'rifle',
    accuracy: 0.4, reaction: 0.55, sight: 65, turnRate: 5.5, prefRange: 20, aggression: 0.5,
    patrolChance: 0.5, retreatAt: 0.3, role: 'cover', canFlank: true, grenades: true,
  },
  smg: {
    id: 'smg', name: 'Assaulter', hp: 90, armor: 0, speed: 4.1, weaponId: 'smg',
    accuracy: 0.32, reaction: 0.45, sight: 55, turnRate: 6.5, prefRange: 12, aggression: 0.75,
    patrolChance: 0.6, retreatAt: 0.25, role: 'cover', canFlank: true, grenades: true,
  },
  shotgunner: {
    id: 'shotgunner', name: 'Breacher', hp: 115, armor: 0.05, speed: 3.8, weaponId: 'shotgun',
    accuracy: 0.3, reaction: 0.5, sight: 45, turnRate: 6, prefRange: 7, aggression: 0.9,
    patrolChance: 0.4, retreatAt: 0.2, role: 'rush', canFlank: true, grenades: false,
  },
  heavy: {
    id: 'heavy', name: 'Gunner', hp: 240, armor: 0.35, speed: 2.5, weaponId: 'lmg',
    accuracy: 0.3, reaction: 0.75, sight: 60, turnRate: 3.5, prefRange: 14, aggression: 0.8,
    patrolChance: 0.2, retreatAt: 0.15, role: 'advance', canFlank: false, grenades: false,
  },
  sniper: {
    id: 'sniper', name: 'Marksman', hp: 80, armor: 0, speed: 3.0, weaponId: 'sniper',
    accuracy: 0.85, reaction: 0.9, sight: 130, turnRate: 3, prefRange: 60, aggression: 0.1,
    patrolChance: 0, retreatAt: 0.4, role: 'hold', canFlank: false, grenades: false,
  },
  officer: {
    id: 'officer', name: 'Officer', hp: 140, armor: 0.15, speed: 3.4, weaponId: 'pistol',
    accuracy: 0.45, reaction: 0.45, sight: 70, turnRate: 5.5, prefRange: 22, aggression: 0.35,
    patrolChance: 0.3, retreatAt: 0.4, role: 'command', canFlank: false, grenades: true, commandRadius: 40,
  },
};
export const ENEMY_TYPE_IDS = Object.keys(ENEMY_TYPES);

/** AI-side weapon handling. Damage is per bullet/pellet against the player before difficulty. */
export const AI_WEAPONS = {
  rifle: { damage: 10, rpm: 540, mag: 30, reload: 2.3, burst: [3, 5], pause: [0.45, 1.1], range: 95, spread: 1, pellets: 1, falloff: [40, 90], moveFire: true },
  smg: { damage: 8, rpm: 720, mag: 32, reload: 2.0, burst: [4, 8], pause: [0.4, 0.9], range: 45, spread: 1.25, pellets: 1, falloff: [15, 40], moveFire: true },
  shotgun: { damage: 6, rpm: 60, mag: 7, reload: 3.2, burst: [1, 1], pause: [0.85, 1.3], range: 24, spread: 1.1, pellets: 8, pelletSpread: 0.055, falloff: [6, 22], moveFire: true },
  lmg: { damage: 9, rpm: 620, mag: 100, reload: 5, burst: [6, 12], pause: [0.5, 1.0], range: 90, spread: 1.35, pellets: 1, falloff: [35, 80], moveFire: true },
  sniper: { damage: 62, rpm: 35, mag: 5, reload: 3, burst: [1, 1], pause: [2.2, 3.2], range: 220, spread: 0.5, pellets: 1, falloff: [150, 220], moveFire: false },
  pistol: { damage: 11, rpm: 260, mag: 15, reload: 1.7, burst: [1, 3], pause: [0.35, 0.8], range: 45, spread: 1.2, pellets: 1, falloff: [15, 40], moveFire: true },
};

/**
 * Difficulty scaling. spread multiplies the miss cone, reaction the reaction delay,
 * damage the damage dealt to the player, aggression push/flank willingness,
 * awareness the detection speed. telegraph = sniper aim time before the shot (s).
 */
export const DIFFICULTY = {
  recruit: { accuracy: 0.6, spread: 1.55, reaction: 1.45, damage: 0.55, aggression: 0.6, awareness: 0.7, telegraph: 2.4, campTime: 14, grenadeCd: 32, flankAfter: 12, firePause: 1.4, alertDelay: 1.4, evadeChance: 0.5, pushChance: 0.25, searchAfter: 9 },
  regular: { accuracy: 0.8, spread: 1.15, reaction: 1.0, damage: 0.85, aggression: 0.85, awareness: 1.0, telegraph: 1.8, campTime: 9, grenadeCd: 20, flankAfter: 8, firePause: 1.0, alertDelay: 1.0, evadeChance: 0.75, pushChance: 0.5, searchAfter: 11 },
  hardened: { accuracy: 0.95, spread: 0.95, reaction: 0.8, damage: 1.1, aggression: 1.0, awareness: 1.2, telegraph: 1.4, campTime: 7, grenadeCd: 15, flankAfter: 6, firePause: 0.85, alertDelay: 0.8, evadeChance: 0.9, pushChance: 0.7, searchAfter: 13 },
  veteran: { accuracy: 1.1, spread: 0.8, reaction: 0.65, damage: 1.4, aggression: 1.15, awareness: 1.4, telegraph: 1.1, campTime: 5, grenadeCd: 11, flankAfter: 5, firePause: 0.7, alertDelay: 0.6, evadeChance: 0.95, pushChance: 0.85, searchAfter: 15 },
};

export function difficultyOf(state) {
  return DIFFICULTY[state?.settings?.difficulty] || DIFFICULTY.regular;
}

/** Base miss-cone (radians, gaussian sigma) for a type + weapon before modifiers. */
export function baseSpread(type) {
  const t = ENEMY_TYPES[type] || ENEMY_TYPES.rifleman;
  const w = AI_WEAPONS[t.weaponId] || AI_WEAPONS.rifle;
  return (0.034 - 0.025 * t.accuracy) * w.spread;
}

const INDOOR = /(warehouse|control|safehouse|hotel|bunker|embassy|lobby|garage|core|barracks|launch|silo|metro)/;
const ELEVATED = /(crane|tower|ridge|radar|helipad|comms)/;

/**
 * Pick enemy types for a spawn group. Deterministic for a given rng state.
 * - 'roof' groups: alternating snipers and riflemen.
 * - elevated zones (crane/tower/ridge...) with 4+ get one sniper on the highest marker.
 * - 6+ get a heavy and an officer; 8+ outdoor groups also get a sniper.
 * - remaining slots: indoor groups lean SMG/shotgun, outdoor groups lean rifle.
 */
export function composeGroup(name, count, rng, markers = []) {
  const n = String(name || '').toLowerCase();
  const out = new Array(count).fill(null);
  if (count <= 0) return out;
  const byHeight = markers.slice(0, count).map((m, i) => ({ i, y: m?.y || 0 })).sort((a, b) => b.y - a.y || a.i - b.i).map((o) => o.i);
  while (byHeight.length < count) byHeight.push(byHeight.length);
  if (/roof/.test(n)) {
    for (let k = 0; k < count; k++) out[byHeight[k]] = k % 2 === 0 ? 'sniper' : 'rifleman';
    return out;
  }
  const indoor = INDOOR.test(n);
  let snipers = 0;
  if (ELEVATED.test(n) && count >= 4) snipers = 1;
  if (!indoor && count >= 8) snipers = Math.max(snipers, 1);
  let h = 0;
  for (; h < snipers; h++) out[byHeight[h]] = 'sniper';
  const free = () => { for (let k = 0; k < count; k++) if (!out[k]) return k; return -1; };
  if (count >= 6) {
    // heavy up front (first free), officer toward the back (last free)
    const f = free(); if (f >= 0) out[f] = 'heavy';
    for (let k = count - 1; k >= 0; k--) if (!out[k]) { out[k] = 'officer'; break; }
  }
  const weights = indoor ? [['rifleman', 0.35], ['smg', 0.37], ['shotgunner', 0.28]] : [['rifleman', 0.6], ['smg', 0.3], ['shotgunner', 0.1]];
  for (let k = 0; k < count; k++) {
    if (out[k]) continue;
    let r = rng ? rng.next() : (k * 0.37) % 1;
    let pick = weights[0][0];
    for (const [t, w] of weights) { if (r < w) { pick = t; break; } r -= w; }
    out[k] = pick;
  }
  return out;
}
