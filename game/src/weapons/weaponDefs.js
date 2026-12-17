// STUB — owned by agent O1. Weapon IDs are contractual: rifle smg shotgun sniper lmg pistol.
const base = { pellets: 1, fireMode: 'auto', rpm: 600, damage: { base: 30, headMult: 2, minDamage: 18, falloffStart: 30, falloffEnd: 60 }, magSize: 30, reserveMax: 210, reloadTime: 2.1, reloadEmptyTime: 2.6, adsTime: 0.22, adsFov: 55, hipSpread: 3, adsSpread: 0.3, range: 300, equipTime: 0.5, recoil: { vertical: 1, horizontal: 0.4, recovery: 8 }, scope: 'iron', sound: 'rifle', tracerEvery: 3 };
export const WEAPONS = {
  rifle: { ...base, id: 'rifle', name: 'VK-12 Carbine', slot: 'primary' },
  smg: { ...base, id: 'smg', name: 'K9 Stinger', slot: 'primary', rpm: 850, magSize: 32, damage: { ...base.damage, base: 24 }, sound: 'smg' },
  shotgun: { ...base, id: 'shotgun', name: 'M3 Breacher', slot: 'primary', fireMode: 'pump', rpm: 70, pellets: 8, magSize: 7, reserveMax: 42, damage: { ...base.damage, base: 14 }, sound: 'shotgun' },
  sniper: { ...base, id: 'sniper', name: 'R-90 Longbow', slot: 'primary', fireMode: 'bolt', rpm: 45, magSize: 5, reserveMax: 30, damage: { ...base.damage, base: 110 }, adsFov: 18, scope: 'scope8x', sound: 'sniper' },
  lmg: { ...base, id: 'lmg', name: 'H60 Anvil', slot: 'primary', rpm: 700, magSize: 100, reserveMax: 300, reloadTime: 5, sound: 'lmg' },
  pistol: { ...base, id: 'pistol', name: 'P17 Warden', slot: 'secondary', fireMode: 'semi', rpm: 400, magSize: 15, reserveMax: 90, damage: { ...base.damage, base: 26 }, sound: 'pistol' },
};
export const WEAPON_IDS = Object.keys(WEAPONS);
