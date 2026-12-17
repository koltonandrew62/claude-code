// STUB — owned by agent O1. Pure helpers (no DOM, no three).
import { WEAPONS } from './weaponDefs.js';
export function createWeaponInstance(defId) { const d = WEAPONS[defId]; return { defId, ammo: d.magSize, reserve: Math.round(d.reserveMax * 0.6) }; }
export function damageAtDistance(def, dist, headshot) {
  const d = def.damage; let dmg = d.base;
  if (dist > d.falloffStart) dmg = Math.max(d.minDamage, d.base - (d.base - d.minDamage) * Math.min(1, (dist - d.falloffStart) / (d.falloffEnd - d.falloffStart)));
  return headshot ? dmg * d.headMult : dmg;
}
