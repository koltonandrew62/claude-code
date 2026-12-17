// Plain-object vector helpers for simulation code ({x,y,z}); no three.js needed,
// so pure modules stay testable in Node.
//
// Orientation convention (same as three.js cameras):
//   yaw = 0 looks down -Z; positive yaw turns LEFT (counter-clockwise seen from above).
//   pitch = 0 is level; positive pitch looks UP.
export const v3 = (x = 0, y = 0, z = 0) => ({ x, y, z });
export const copy = (a) => ({ x: a.x, y: a.y, z: a.z });
export const set = (o, a) => { o.x = a.x; o.y = a.y; o.z = a.z; return o; };
export const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
export const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
export const scale = (a, s) => ({ x: a.x * s, y: a.y * s, z: a.z * s });
export const addScaled = (a, b, s) => ({ x: a.x + b.x * s, y: a.y + b.y * s, z: a.z + b.z * s });
export const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
export const cross = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
export const len = (a) => Math.hypot(a.x, a.y, a.z);
export const lenXZ = (a) => Math.hypot(a.x, a.z);
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
export const distXZ = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
export const norm = (a) => { const l = len(a) || 1; return { x: a.x / l, y: a.y / l, z: a.z / l }; };
export const lerp = (a, b, t) => a + (b - a) * t;
export const lerpV = (a, b, t) => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t) });
export const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
export const smoothstep = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
export const damp = (a, b, lambda, dt) => lerp(a, b, 1 - Math.exp(-lambda * dt));
export const wrapAngle = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };

/** Unit forward vector for a yaw/pitch pair (see convention above). */
export const dirFromYawPitch = (yaw, pitch = 0) => ({
  x: -Math.sin(yaw) * Math.cos(pitch),
  y: Math.sin(pitch),
  z: -Math.cos(yaw) * Math.cos(pitch),
});
/** Yaw that faces from a toward b on the XZ plane. */
export const yawTo = (a, b) => Math.atan2(-(b.x - a.x), -(b.z - a.z));
/** Right vector (XZ) for a yaw. */
export const rightFromYaw = (yaw) => ({ x: Math.cos(yaw), y: 0, z: -Math.sin(yaw) });

/** AABB helpers: {min:{x,y,z}, max:{x,y,z}} */
export const aabb = (min, max, extra = {}) => ({ min, max, ...extra });
export const aabbFromCenter = (c, half, extra = {}) => ({
  min: { x: c.x - half.x, y: c.y - half.y, z: c.z - half.z },
  max: { x: c.x + half.x, y: c.y + half.y, z: c.z + half.z },
  ...extra,
});
export const aabbOverlap = (a, b) =>
  a.min.x < b.max.x && a.max.x > b.min.x && a.min.y < b.max.y && a.max.y > b.min.y && a.min.z < b.max.z && a.max.z > b.min.z;
