// Weapon definitions (O1). Ids are contractual: rifle smg shotgun sniper lmg pistol.
//
// Units used throughout the weapons code:
//   angles in DEGREES (spread cones are half-angles, recoil is degrees of camera kick per shot),
//   times in SECONDS, distances in METRES, rates in rounds-per-minute.
//
// Fields read by other systems (see docs/CONTRACTS.md): id, name, slot, fireMode, rpm, magSize,
// reloadTime, reloadEmptyTime, adsTime, adsFov, scope, sound, recoil{vertical, horizontal,
// recovery}, equipTime, pellets. Everything else is O1-internal tuning but stable to read
// (e.g. moveMult / adsMoveMult for the player controller, model / manufacturer for UI).

/** Shared melee tuning (V). Per-weapon `melee` overrides merge over this. */
export const MELEE = {
  damage: 135,        // one hit on line infantry, two on heavies
  range: 1.6,         // metres from the player's centre to the target's surface
  coneDeg: 50,        // half-angle in front of the player
  duration: 0.55,     // whole swing (phase 'meleeing')
  impactAt: 0.14,     // seconds into the swing when the hit resolves
  cooldown: 0.85,     // from swing start to the next allowed swing
};

/** How much of a weapon's penetration value survives each surface (metres per point). */
export const SURFACE_PENETRATION = {
  glass: 4, wood: 1.6, grass: 2, snow: 1.2, tile: 1, metal: 0.6, dirt: 0.3, sand: 0.25,
  concrete: 0.4, asphalt: 0.3, water: 0, flesh: 0,
};

// Defaults every weapon inherits. Individual defs override what makes them distinct.
const BASE = {
  slot: 'primary',
  fireMode: 'auto',
  burstCount: 3,          // only for fireMode 'burst'
  burstDelay: 0.22,       // extra pause after a burst
  rpm: 600,
  pellets: 1,
  pelletSpread: 0,        // deg, shotgun pattern radius
  adsPelletMult: 0.8,     // pattern tightening when aimed
  magSize: 30,
  reserveMax: 210,
  startReserve: 120,      // reserve granted by setLoadout
  chamberPlusOne: false,  // tactical reload keeps a round in the chamber (mag + 1)
  reloadKind: 'mag',      // 'mag' | 'shell'
  reloadTime: 2.1,        // tactical (rounds left)
  reloadEmptyTime: 2.6,   // empty (includes charging handle / bolt)
  reloadStartTime: 0,     // 'shell' only: lift to the loading port
  shellTime: 0,           // 'shell' only: per shell
  reloadEndTime: 0,       // 'shell' only: back to ready
  reloadEndEmptyTime: 0,  // 'shell' only: back to ready + rack the action
  autoReload: true,       // reload by itself after the mag runs dry
  adsTime: 0.22,
  adsOutMult: 0.75,       // leaving ADS is a little faster than entering
  adsFov: 55,
  scope: 'iron',
  sound: 'rifle',
  damage: { base: 30, headMult: 2, minDamage: 18, falloffStart: 30, falloffEnd: 60 },
  headshotLethal: false,  // headshots always kill (sniper)
  hipSpread: 3,           // deg
  adsSpread: 0.3,         // deg
  moveSpread: 1.5,        // deg added at walking speed (4.2 m/s)
  adsMoveSpreadMult: 0.35,// fraction of moveSpread that survives ADS
  airSpread: 4,           // deg added while airborne
  sprintSpread: 3,        // deg added in the sprint->fire window
  crouchMult: 0.8,
  bloomPerShot: 0.2,      // deg
  bloomMax: 2,            // deg
  bloomRecovery: 6,       // deg/s
  adsBloomMult: 0.35,
  recoil: {
    vertical: 0.6,        // deg per shot
    horizontal: 0.25,     // deg amplitude of the horizontal pattern
    recovery: 9,          // 1/s exponential return toward the origin once firing stops
    recoverFraction: 0.7, // how much of the kick is given back (the rest is "climb")
    firstShotMult: 1.3,
    ramp: 0.35,           // vertical grows by this fraction over rampShots
    rampShots: 8,
    drift: 0.55,          // horizontal S-curve frequency (radians per shot)
    bias: 0.2,            // constant horizontal lean (+ = right), in units of horizontal
    jitter: 0.12,         // deg of seeded noise
    adsMult: 0.8,
    crouchMult: 0.85,
  },
  cameraShake: 0.08,      // suggested cameraFx trauma per shot (0..1)
  range: 300,
  penetration: 0.2,       // penetration points (see SURFACE_PENETRATION)
  penDamageMult: 0.6,
  tracerEvery: 3,         // 0 = never
  equipTime: 0.5,
  holsterTime: 0.3,
  sprintToFire: 0.2,
  moveMult: 1,            // movement speed multiplier while this weapon is held
  adsMoveMult: 0.6,       // further multiplier at full ADS
  suppressed: false,
  melee: null,
};

function def(over) {
  return {
    ...BASE, ...over,
    mobility: over.mobility ?? over.moveMult ?? BASE.moveMult, // read by the player controller (A4)
    damage: { ...BASE.damage, ...(over.damage || {}) },
    recoil: { ...BASE.recoil, ...(over.recoil || {}) },
    melee: { ...MELEE, ...(over.melee || {}) },
  };
}

export const WEAPONS = {
  rifle: def({
    id: 'rifle', name: 'VK-12 Carbine', model: 'VK-12', manufacturer: 'Varkov Arms', kind: 'Carbine',
    slot: 'primary', fireMode: 'auto', rpm: 750,
    magSize: 30, reserveMax: 240, startReserve: 150, chamberPlusOne: true,
    reloadTime: 2.05, reloadEmptyTime: 2.6,
    adsTime: 0.22, adsFov: 55, scope: 'reddot', sound: 'rifle',
    damage: { base: 32, headMult: 2.0, minDamage: 22, falloffStart: 28, falloffEnd: 65 },
    hipSpread: 2.6, adsSpread: 0.1, moveSpread: 1.6, airSpread: 4, sprintSpread: 3,
    bloomPerShot: 0.22, bloomMax: 2.2, bloomRecovery: 6,
    recoil: { vertical: 0.48, horizontal: 0.24, recovery: 9, recoverFraction: 0.7, firstShotMult: 1.5, ramp: 0.4, drift: 0.5, bias: 0.25, jitter: 0.12, adsMult: 0.8 },
    cameraShake: 0.07, range: 400, penetration: 0.25, tracerEvery: 3,
    equipTime: 0.55, holsterTime: 0.3, sprintToFire: 0.2, moveMult: 1, adsMoveMult: 0.62,
  }),
  smg: def({
    id: 'smg', name: 'K9 Stinger', model: 'K9', manufacturer: 'Kessel Defence', kind: 'Submachine gun',
    slot: 'primary', fireMode: 'auto', rpm: 920,
    magSize: 32, reserveMax: 288, startReserve: 192, chamberPlusOne: true,
    reloadTime: 1.75, reloadEmptyTime: 2.2,
    adsTime: 0.17, adsFov: 62, scope: 'holo', sound: 'smg',
    damage: { base: 25, headMult: 1.8, minDamage: 13, falloffStart: 12, falloffEnd: 35 },
    hipSpread: 2.1, adsSpread: 0.35, moveSpread: 0.6, adsMoveSpreadMult: 0.5, airSpread: 2.8, sprintSpread: 2,
    bloomPerShot: 0.14, bloomMax: 2.6, bloomRecovery: 7,
    recoil: { vertical: 0.36, horizontal: 0.3, recovery: 11, recoverFraction: 0.75, firstShotMult: 1.2, ramp: 0.3, drift: 0.85, bias: -0.15, jitter: 0.2, adsMult: 0.85 },
    cameraShake: 0.05, range: 220, penetration: 0.12, tracerEvery: 4,
    equipTime: 0.4, holsterTime: 0.25, sprintToFire: 0.12, moveMult: 1.06, adsMoveMult: 0.78,
  }),
  shotgun: def({
    id: 'shotgun', name: 'M3 Breacher', model: 'M3', manufacturer: 'Halvorsen', kind: 'Pump shotgun',
    slot: 'primary', fireMode: 'pump', rpm: 72, pellets: 8, pelletSpread: 4.2, adsPelletMult: 0.78,
    magSize: 7, reserveMax: 42, startReserve: 28,
    reloadKind: 'shell', reloadTime: 0.52, reloadEmptyTime: 0.52,
    reloadStartTime: 0.4, shellTime: 0.52, reloadEndTime: 0.36, reloadEndEmptyTime: 0.72,
    adsTime: 0.24, adsFov: 64, scope: 'iron', sound: 'shotgun',
    damage: { base: 17, headMult: 1.4, minDamage: 3, falloffStart: 6, falloffEnd: 22 },
    hipSpread: 1.0, adsSpread: 0.5, moveSpread: 0.6, airSpread: 2, sprintSpread: 1,
    bloomPerShot: 0, bloomMax: 0, bloomRecovery: 10,
    recoil: { vertical: 3.4, horizontal: 0.9, recovery: 7, recoverFraction: 0.8, firstShotMult: 1, ramp: 0, drift: 1.7, bias: 0.1, jitter: 0.35, adsMult: 0.85 },
    cameraShake: 0.35, range: 60, penetration: 0.05, tracerEvery: 0,
    equipTime: 0.6, holsterTime: 0.32, sprintToFire: 0.18, moveMult: 0.97, adsMoveMult: 0.7,
  }),
  sniper: def({
    id: 'sniper', name: 'R-90 Longbow', model: 'R-90', manufacturer: 'Rendell & Price', kind: 'Bolt-action rifle',
    slot: 'primary', fireMode: 'bolt', rpm: 42,
    magSize: 5, reserveMax: 30, startReserve: 20,
    reloadTime: 2.6, reloadEmptyTime: 3.3,
    adsTime: 0.36, adsFov: 10, scope: 'scope8x', sound: 'sniper',
    damage: { base: 125, headMult: 4, minDamage: 100, falloffStart: 90, falloffEnd: 250 },
    headshotLethal: true,
    hipSpread: 6.5, adsSpread: 0, moveSpread: 3, adsMoveSpreadMult: 0.3, airSpread: 8, sprintSpread: 4,
    bloomPerShot: 0, bloomMax: 0, bloomRecovery: 10,
    recoil: { vertical: 3.8, horizontal: 0.8, recovery: 5, recoverFraction: 0.85, firstShotMult: 1, ramp: 0, drift: 2.1, bias: 0.3, jitter: 0.3, adsMult: 0.9 },
    cameraShake: 0.3, range: 800, penetration: 0.6, penDamageMult: 0.75, tracerEvery: 1,
    equipTime: 0.75, holsterTime: 0.4, sprintToFire: 0.32, moveMult: 0.92, adsMoveMult: 0.42,
  }),
  lmg: def({
    id: 'lmg', name: 'H60 Anvil', model: 'H60', manufacturer: 'Hartwell Ordnance', kind: 'Light machine gun',
    slot: 'primary', fireMode: 'auto', rpm: 680,
    magSize: 100, reserveMax: 300, startReserve: 200,
    reloadTime: 5.4, reloadEmptyTime: 6.2,
    adsTime: 0.42, adsFov: 58, scope: 'iron', sound: 'lmg',
    damage: { base: 34, headMult: 1.9, minDamage: 24, falloffStart: 32, falloffEnd: 75 },
    hipSpread: 3.6, adsSpread: 0.28, moveSpread: 2.6, airSpread: 5, sprintSpread: 3.5,
    bloomPerShot: 0.12, bloomMax: 3, bloomRecovery: 4.5,
    recoil: { vertical: 0.42, horizontal: 0.32, recovery: 6, recoverFraction: 0.65, firstShotMult: 1.2, ramp: 0.5, rampShots: 14, drift: 0.32, bias: 0.35, jitter: 0.14, adsMult: 0.75 },
    cameraShake: 0.09, range: 400, penetration: 0.45, tracerEvery: 2,
    equipTime: 0.9, holsterTime: 0.5, sprintToFire: 0.34, moveMult: 0.88, adsMoveMult: 0.45,
  }),
  pistol: def({
    id: 'pistol', name: 'P17 Warden', model: 'P17', manufacturer: 'Kessel Defence', kind: 'Sidearm',
    slot: 'secondary', fireMode: 'semi', rpm: 450,
    magSize: 15, reserveMax: 90, startReserve: 60, chamberPlusOne: true,
    reloadTime: 1.45, reloadEmptyTime: 1.85,
    adsTime: 0.15, adsFov: 66, scope: 'iron', sound: 'pistol',
    damage: { base: 28, headMult: 2.2, minDamage: 16, falloffStart: 15, falloffEnd: 40 },
    hipSpread: 1.5, adsSpread: 0.25, moveSpread: 0.5, adsMoveSpreadMult: 0.5, airSpread: 2, sprintSpread: 1.2,
    bloomPerShot: 0.35, bloomMax: 2, bloomRecovery: 8,
    recoil: { vertical: 1.1, horizontal: 0.35, recovery: 12, recoverFraction: 0.85, firstShotMult: 1, ramp: 0.2, rampShots: 5, drift: 1.3, bias: 0.1, jitter: 0.2, adsMult: 0.85 },
    cameraShake: 0.06, range: 150, penetration: 0.1, tracerEvery: 0,
    equipTime: 0.32, holsterTime: 0.2, sprintToFire: 0.08, moveMult: 1.08, adsMoveMult: 0.8,
    melee: { duration: 0.48, cooldown: 0.75 },
  }),
};

export const WEAPON_IDS = Object.keys(WEAPONS);

/** Lookup that returns null (never throws) for unknown ids. */
export function getWeaponDef(id) {
  return WEAPONS[id] || null;
}
