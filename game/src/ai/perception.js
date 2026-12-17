// Enemy perception helpers (owned by A1): vision cone + range + line of sight, lighting
// and weather modifiers. Pure functions over plain state; headless-safe.
import { wrapAngle, yawTo } from '../core/math.js';

export const LIGHT = { day: 1, dawn: 0.8, dusk: 0.75, night: 0.5 };
export const WEATHER_VIS = { clear: 1, rain: 0.85, storm: 0.7, snow: 0.8, sandstorm: 0.55, fog: 0.6 };
export const WEATHER_HEARING = { clear: 1, rain: 0.8, storm: 0.6, snow: 0.95, sandstorm: 0.65, fog: 1 };

/** Vision range multiplier from time of day and weather. */
export function visionFactor(timeOfDay, weather) {
  return (LIGHT[timeOfDay] ?? 1) * (WEATHER_VIS[weather] ?? 1);
}

export function enemyEye(e) {
  return { x: e.pos.x, y: e.pos.y + (e.stance === 'crouch' ? 1.0 : 1.62), z: e.pos.z };
}

/** Player head and chest points (feet pos + stance). */
export function playerPoints(p) {
  const crouch = p.stance === 'crouch';
  const eye = p.eyeHeight ?? (crouch ? 1.0 : 1.65);
  return {
    head: { x: p.pos.x, y: p.pos.y + eye, z: p.pos.z },
    chest: { x: p.pos.x, y: p.pos.y + (crouch ? 0.72 : 1.2), z: p.pos.z },
  };
}

/** Absolute horizontal angle between an enemy's facing and a target point. */
export function angleTo(e, target) {
  return Math.abs(wrapAngle(yawTo(e.pos, target) - e.yaw));
}

/**
 * One sight test of the player by enemy e.
 * opts: { range, central (half angle rad), peripheral (half angle rad) }
 * returns { visible, zone:'central'|'peripheral'|null, dist, inCone }
 */
export function sightTest(world, e, p, opts) {
  const eye = enemyEye(e);
  const pts = playerPoints(p);
  const dist = Math.hypot(pts.chest.x - eye.x, pts.chest.y - eye.y, pts.chest.z - eye.z);
  const res = { visible: false, zone: null, dist, inCone: false };
  if (!p.alive || dist > opts.range) return res;
  const ang = angleTo(e, p.pos);
  let zone = ang <= opts.central ? 'central' : ang <= opts.peripheral ? 'peripheral' : null;
  if (dist < 2.2) zone = 'central'; // too close to miss (hearing/feeling)
  if (!zone) return res;
  res.inCone = true;
  if (world.lineOfSight(eye, pts.head) || world.lineOfSight(eye, pts.chest)) { res.visible = true; res.zone = zone; }
  return res;
}

/** Closest distance from point c to the segment o + d*t, t in [0, L]. */
export function segmentPointDist(o, d, L, c) {
  const vx = c.x - o.x, vy = c.y - o.y, vz = c.z - o.z;
  let t = vx * d.x + vy * d.y + vz * d.z;
  t = Math.max(0, Math.min(L, t));
  return Math.hypot(o.x + d.x * t - c.x, o.y + d.y * t - c.y, o.z + d.z * t - c.z);
}
