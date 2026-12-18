// Cinematic direction for BLACK MERIDIAN (agent M3).
//
// ==============================================================================================
// SCENE FORMAT (for story writers)
// ==============================================================================================
// A mission action of type 'cinematic' plays either one camera move or a cut scene.
//
//   { type: 'cinematic', shot: 'flyIn', marker: 'crane', duration: 6 }        one move (as before)
//
//   { type: 'cinematic',
//     shots: [                                 played in order, hard cuts between them
//       { shot: 'flyIn',   marker: 'crane',        duration: 5 },
//       { shot: 'track',   marker: 'player_start', duration: 5 },
//       { shot: 'static',  marker: 'dock_gate',    duration: 4 },
//       { shot: 'closeup', marker: 'player_start', duration: 4, fov: 35 },
//     ],
//     actors: [                                temporary figures, removed when the scene ends
//       { character: 'okoro', marker: 'player_start', pose: 'kneel' },
//       { character: 'enemy', marker: 'sp_gate_1',    pose: 'idle' },
//       { character: 'enemy', marker: 'sp_gate_2',    pose: 'talk' },
//     ],
//     shot, marker, duration }                 optional mirror of shots[0] for older readers; ignored
//
// A scene lasts the sum of its shot durations (plus the act card when the mission opens an act).
// It opens from black, leaves through black into first person, runs letterboxed with the HUD and
// the weapon hidden, and can be skipped at any moment (Space / Enter / Esc / click). Lines that
// play over it go in a {type:'dialogue', channel:'cinematic', wait:false} action right after it.
//
// SHOTS  Every shot is composed around `marker`. If an actor stands on that marker the shot is
//        about the actor; if actors stand within 9 m of it the shot frames them as a group.
//   flyIn    high establishing sweep down toward the marker. As the LAST shot it lands in the
//            player's eyes without a cut; earlier in a scene it cuts away mid-descent.
//   orbit    slow arc around the marker with a push-in (radius?, height?, sweep? in degrees).
//   pan      high lateral move from the player (or `from`) to the marker (or `to`).
//   dolly    slow push in at eye level, straight at the subject.
//   track    lateral slide past the subject at eye level (side: -1 reverses the direction).
//   closeup  head and shoulders on a long lens. Give it the marker an actor stands on (or the
//            character id) and it finds the face; `fov` only changes how far back it stands.
//   static   locked-off frame, as on a tripod, with a little handheld breathing.
//
// SHOT FIELDS
//   marker    what the shot is about: a level marker name, or a character id from `actors`
//   duration  seconds; cuts read well between 3 and 7
//   fov       lens as vertical field of view in degrees, smaller = longer lens. Defaults:
//             closeup 24, dolly 33, static 34, track 36, orbit 31, pan 30, flyIn 34
//   from, to  marker names for where the camera starts / ends (dolly, track, pan; `from` alone
//             pins a static). Left out, the camera is placed automatically.
//   lookAt    aim the lens at something other than `marker`: a marker name, a character id,
//             'player' or {x,y,z}
//   focus     depth-of-field focus: a marker name or character id, or a distance in metres.
//             Defaults to whatever the lens is aimed at.
//
// ACTORS  Up to 8 per scene. Set dressing only: no AI, no collision, no damage.
//   character  'adair' | 'okoro' | 'brennan' | 'nakamura' | 'kade' | 'rhee' | 'farouk' | 'hale' |
//              'sault' (cast: fixed look and weapon) or 'enemy' / anything else (a Meridian
//              soldier in the level's camouflage). The squad wears a contrasting kit.
//   marker     where the figure stands. Two actors on one marker stand side by side. When a real
//              enemy already stands on the marker, that soldier plays the part.
//   pose       'idle' (default) | 'talk' | 'aim' | 'kneel' | 'dead'
//   Facing: a talker turns to the nearest figure and idle figures turn to a talker; otherwise
//   the marker's yaw is used; on a marker without yaw a figure faces its neighbour or the first
//   shot's marker; 'aim' covers outward, away from the group.
//
// The camera is never placed inside geometry: every position must have a clear line to its
// subject (world raycast). A blocked composition swings round the subject, then moves closer.
// Depth of field goes through ctx.gfx.setDof({enabled, focus, aperture, maxBlur}) when the
// renderer provides it, and is switched off again when the scene ends.
// ==============================================================================================
//
// MODULE MAP
//   buildShot(spec, env)          camera moves built from level markers and scene actors
//     flyIn  high establishing shot that sweeps down and settles into the player's eyes
//     orbit  slow push-in arc around a marker, finishing on the player's side
//     pan    lateral dolly between two markers (or from the player to a marker)
//     dolly / track / closeup / static   eye-level scene shots composed around a subject
//   createCinematicOverlay(ctx)   letterbox bars, fade-to-black, act card, mission title card
//   createStage(ctx)              temporary soldier figures (actors) for scenes
//   createCinematicDirector(ctx)  scenes (shot lists with hard cuts), queueing, 'cutscene' mode,
//                                 skip input, cinematic:* events, depth of field and the
//                                 hand-back to first person
//
// View-only module (imported by cameraFx). Nothing here touches the DOM at import time;
// the overlay builds its elements lazily the first time it is needed.
import * as THREE from 'three';
import { createSoldierRig, hashSeed } from './soldierRig.js';

const DEG = Math.PI / 180;
const UP = new THREE.Vector3(0, 1, 0);
const REF_ASPECT = 16 / 9;

// ---------------------------------------------------------------- math helpers
export const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
export const clamp01 = (x) => clamp(x, 0, 1);
export const sstep = (e0, e1, x) => { const t = clamp01((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };
export const ease = {
  linear: (t) => t,
  smoother: (t) => t * t * t * (t * (t * 6 - 15) + 10),
  inOutSine: (t) => 0.5 - 0.5 * Math.cos(Math.PI * t),
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  outCubic: (t) => 1 - Math.pow(1 - t, 3),
  outQuart: (t) => 1 - Math.pow(1 - t, 4),
};
// CatmullRomCurve3.getPointAt(1) can overshoot its point table by a float ulp; stay just inside.
const U = (u) => clamp(u, 0, 0.999999);
const wrapAngle = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };

/** Horizontal FOV on a reference aspect -> vertical FOV (three.js PerspectiveCamera.fov). */
export function vFovFromH(hDeg, aspect = REF_ASPECT) {
  return (2 * Math.atan(Math.tan((hDeg * DEG) / 2) / aspect)) / DEG;
}

/** 1D gradient noise (Perlin-style), roughly -1..1, smooth. Seed with any number. */
export function createNoise1D(seed = 1) {
  const g = new Float32Array(256);
  let s = (Math.abs(Math.floor(seed * 2147483646)) % 2147483646) + 1;
  for (let i = 0; i < 256; i++) { s = (s * 16807) % 2147483647; g[i] = (s / 2147483647) * 2 - 1; }
  return (x) => {
    const i = Math.floor(x), f = x - i;
    const a = g[i & 255] * f, b = g[(i + 1) & 255] * (f - 1);
    const u = f * f * f * (f * (f * 6 - 15) + 10);
    return (a + (b - a) * u) * 2;
  };
}

const _m = new THREE.Matrix4();
/** Camera orientation looking from `pos` at `target` (camera -Z toward target). */
export function lookQuat(pos, target, out = new THREE.Quaternion()) {
  if (pos.distanceToSquared(target) < 1e-8) return out;
  _m.lookAt(pos, target, UP);
  return out.setFromRotationMatrix(_m);
}

const _qRoll = new THREE.Quaternion();
const _zAxis = new THREE.Vector3(0, 0, 1);
function applyRoll(q, roll) {
  if (Math.abs(roll) < 1e-6) return q;
  _qRoll.setFromAxisAngle(_zAxis, roll);
  return q.multiply(_qRoll);
}

const vec = (m, dy = 0) => new THREE.Vector3(m.x, (m.y || 0) + dy, m.z);
const forwardFromYaw = (yaw) => new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
const rightFromYaw = (yaw) => new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));

// ---------------------------------------------------------------- shots
/**
 * Build a camera move.
 * @param {object} spec  {shot:'flyIn'|'orbit'|'pan'|'dolly'|'track'|'closeup'|'static', marker, duration, to?, from?,
 *                        lookAt?, focus?, radius?, height?, sweep?, side?, fov? (vertical lens), partial? (flyIn inside a scene)}
 * @param {object} env   {eye:Vector3, yaw, pitch, marker(name)->{x,y,z}|null, clearance?(origin, dir, maxDist)->free distance,
 *                        bounds?, actors?: [{character, marker, pos, yaw, head, chest, dead}]}
 * @returns {{kind, duration, endsAtEye, focusPoint?, focusDist?, dof, sample(t, live, out)}}
 *   live/out: {position:Vector3, quaternion:Quaternion, fov (vertical degrees)}
 */
export function buildShot(spec = {}, env) {
  const build = Object.prototype.hasOwnProperty.call(SHOTS, spec.shot) ? SHOTS[spec.shot] : buildFlyIn;
  const shot = build(spec, env);
  if (shot.dof === undefined) shot.dof = DOF.wide;
  // focus: a distance in metres, or something to hold sharp (defaults to the shot's own subject)
  if (Number.isFinite(spec.focus) && spec.focus > 0) { shot.focusDist = Number(spec.focus); shot.focusPoint = null; }
  else if (spec.focus) { const p = namedPoint(env, spec.focus, true); if (p) shot.focusPoint = p; }
  return shot;
}

function freeDistance(env, origin, dir, maxDist) {
  if (!env.clearance) return maxDist;
  try { const d = env.clearance(origin, dir, maxDist); return Number.isFinite(d) ? Math.min(d, maxDist) : maxDist; } catch { return maxDist; }
}

/** Keep establishing positions over the playable map (inset), so shots never show the world's edge. */
function keepInBounds(env, v, inset = 3) {
  const b = env.bounds;
  if (!b?.min || !b?.max) return v;
  const lo = (a) => (Number.isFinite(a) ? a + inset : -Infinity), hi = (a) => (Number.isFinite(a) ? a - inset : Infinity);
  if (hi(b.max.x) > lo(b.min.x)) v.x = clamp(v.x, lo(b.min.x), hi(b.max.x));
  if (hi(b.max.z) > lo(b.min.z)) v.z = clamp(v.z, lo(b.min.z), hi(b.max.z));
  return v;
}

function inBounds(env, v, inset = 0) {
  const b = env.bounds;
  if (!b?.min || !b?.max) return true;
  return v.x >= b.min.x + inset && v.x <= b.max.x - inset && v.z >= b.min.z + inset && v.z <= b.max.z - inset;
}

/** Horizontal distance from p to the bounds edge going along -dir (behind). */
function roomBehind(env, p, dir) {
  const b = env.bounds;
  if (!b?.min || !b?.max) return Infinity;
  let t = Infinity;
  const dx = -dir.x, dz = -dir.z;
  if (dx > 1e-6) t = Math.min(t, (b.max.x - p.x) / dx); else if (dx < -1e-6) t = Math.min(t, (b.min.x - p.x) / dx);
  if (dz > 1e-6) t = Math.min(t, (b.max.z - p.z) / dz); else if (dz < -1e-6) t = Math.min(t, (b.min.z - p.z) / dz);
  return Math.max(0, t);
}

function resolveMarker(env, name) {
  if (!name || typeof name !== 'string') return null;
  try { return env.marker?.(name) || null; } catch { return null; }
}

/** Heading (yaw convention) change rate along a curve, for banking into turns. */
function bankAt(curve, u, k, max) {
  const a = curve.getTangentAt(U(u - 0.012)), b = curve.getTangentAt(U(u + 0.012));
  if (Math.hypot(a.x, a.z) < 0.2 || Math.hypot(b.x, b.z) < 0.2) return 0;
  const ha = Math.atan2(-a.x, -a.z), hb = Math.atan2(-b.x, -b.z);
  return clamp(wrapAngle(hb - ha) / 0.024 * k, -max, max);
}

function buildFlyIn(spec, env) {
  const duration = Math.max(2.5, Number(spec.duration) || 6);
  const E = env.eye.clone();
  const F = forwardFromYaw(env.yaw), R = rightFromYaw(env.yaw);
  const m = resolveMarker(env, spec.marker);
  const M = m ? vec(m, 1.2) : E.clone().addScaledVector(F, 32).setY(E.y - 0.4);
  const toM = M.clone().sub(E); toM.y = 0;
  const d = clamp(toM.length(), 20, 90);

  // Plan the establishing position. Preferred: high and behind, on the side opposite the
  // point of interest so the sweep crosses it (parallax). When the player starts with their
  // back to the map edge, swing the start round to the side (or ahead) so the camera stays
  // over the playable area, then let the spline wrap round behind the head.
  const at = (theta, r, y) => E.clone().addScaledVector(F, Math.cos(theta) * r).addScaledVector(R, Math.sin(theta) * r).addScaledVector(UP, y);
  const r0 = Math.hypot(30 + d * 0.35, 18 + d * 0.2), y0 = 26 + d * 0.22;
  const r1 = Math.hypot(16 + d * 0.1, 9), y1 = 10.5;
  const prefer = spec.side === 1 || spec.side === -1 ? spec.side : (toM.dot(R) > 0 ? -1 : 1);
  const plan = (sgn) => {
    const t0 = [149, 125, 100, 75, 50].map((a) => a * sgn * DEG).find((t) => inBounds(env, at(t, r0, y0), 3));
    const t1 = [155, 135, 115, 95, 75, 55].map((a) => a * sgn * DEG).find((t) => inBounds(env, at(t, r1, y1), 2));
    const th0 = t0 ?? 149 * sgn * DEG, th1 = t1 ?? 155 * sgn * DEG;
    const p1 = at(th1, r1, y1), dir = p1.clone().sub(E), L = dir.length();
    const free = freeDistance(env, E, dir.normalize(), L) / L;
    const score = (t0 !== undefined ? 2 : 0) + (t1 !== undefined ? 1 : 0) + free - Math.abs(149 * DEG - Math.abs(th0)) * 0.3 + (sgn === prefer ? 0.08 : 0);
    return { sgn, th0, th1, score };
  };
  const best = spec.side === 1 || spec.side === -1 ? plan(spec.side) : [plan(prefer), plan(-prefer)].sort((a, b) => b.score - a.score)[0];
  const side = best.sgn;

  // How far behind the head can the final glide start without passing through a wall?
  const backDir = F.clone().negate().addScaledVector(R, side * 0.14).addScaledVector(UP, 0.18).normalize();
  const backFree = Math.min(freeDistance(env, E, backDir, 7), roomBehind(env, E, F));
  const lowBack = clamp(backFree * 0.75, 1.4, 5.5);

  const pts = [
    keepInBounds(env, at(best.th0, r0, y0)),
    keepInBounds(env, at(best.th1, r1, y1), 2),
    E.clone().addScaledVector(F, -lowBack).addScaledVector(R, side * lowBack * 0.14).addScaledVector(UP, lowBack * 0.2),
    E.clone().addScaledVector(F, -Math.min(0.8, lowBack * 0.4)).addScaledVector(UP, 0.06),
    E.clone(),
  ];
  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
  const aheadDist = 30;
  const endLook = E.clone().addScaledVector(F, aheadDist).addScaledVector(UP, Math.tan(env.pitch || 0) * aheadDist);
  const startFov = Number(spec.fov) || 34;
  const partial = !!spec.partial;   // a scene cuts away from the descent instead of landing in the eyes
  const target = new THREE.Vector3(), qLook = new THREE.Quaternion(), offset = new THREE.Vector3();

  return {
    kind: 'flyIn', duration, endsAtEye: !partial, focusPoint: M,
    sample(t, live, out) {
      const k = clamp01(t / duration);
      // partial: only the upper part of the sweep, still travelling when the cut comes
      const u = partial ? 0.46 * ease.inOutSine(k * 0.64) / ease.inOutSine(0.64) : ease.smoother(k);
      curve.getPointAt(U(u), out.position);
      // follow the live eye in case the player was nudged during the shot
      const w = sstep(0.5, 1, u);
      offset.copy(live.position).sub(E).multiplyScalar(w);
      out.position.add(offset);
      target.copy(M).lerp(endLook, partial ? 0 : sstep(0.12, 0.85, u)).add(offset);
      lookQuat(out.position, target, qLook);
      applyRoll(qLook, bankAt(curve, u, 0.05, 6 * DEG) * (1 - sstep(0.5, 0.9, u)));
      out.quaternion.copy(qLook).slerp(live.quaternion, sstep(0.58, 0.985, u));
      out.fov = THREE.MathUtils.lerp(startFov, live.fov, sstep(0.4, 1, u));
      out.settle = sstep(0.6, 1, u); // 0 = full cinematic, 1 = first person (handheld noise fades)
      return out;
    },
  };
}

function buildOrbit(spec, env) {
  const duration = Math.max(2, Number(spec.duration) || 6);
  const E = env.eye.clone();
  const m = resolveMarker(env, spec.marker);
  const C = m ? vec(m, 1.4) : E.clone();
  const radius = Number(spec.radius) || 13;
  const height = Number(spec.height) || 5;
  const sweep = (Number(spec.sweep) || 80) * DEG;
  // End roughly on the side the player stands, so the hand-back flight is short.
  const back = forwardFromYaw(env.yaw).negate();
  const aPlayer = Math.hypot(E.x - C.x, E.z - C.z) > 1 ? Math.atan2(E.x - C.x, E.z - C.z) : Math.atan2(back.x, back.z);
  const dir = spec.side === -1 ? -1 : 1;
  const a0 = aPlayer + dir * sweep, a1 = aPlayer + dir * sweep * 0.12;
  const N = 9;
  const arc = (rot) => {
    const out = [];
    for (let i = 0; i < N; i++) {
      const k = i / (N - 1);
      out.push({ a: a0 + (a1 - a0) * k + rot, r: radius * (1 - 0.14 * k), h: height + 1.6 * (1 - k) });
    }
    return out;
  };
  // Clutter between the lens and the subject: first rotate the arc to the clearest sector
  // (staying near the player's side), then lift the whole arc (one height, so the move stays
  // level and smooth), and only then pull individual points in.
  const clear = (sm, lift) => {
    const off = new THREE.Vector3(Math.sin(sm.a) * sm.r, sm.h + lift - 1.4, Math.cos(sm.a) * sm.r);
    const L = off.length();
    return freeDistance(env, C, off.normalize(), L) >= L - 0.4;
  };
  let samples = arc(0);
  if (env.clearance) {
    let bestScore = -Infinity;
    for (const deg of [0, 30, -30, 60, -60, 100, -100, 150, -150, 180]) {
      const cand = arc(deg * DEG);
      const score = cand.reduce((n, sm) => n + (clear(sm, 0) ? 1 : 0) + (clear(sm, 5) ? 0.5 : 0), 0)
        - Math.abs(deg) / 180 * 1.5
        - cand.reduce((n, sm) => n + (inBounds(env, new THREE.Vector3(C.x + Math.sin(sm.a) * sm.r, 0, C.z + Math.cos(sm.a) * sm.r), 1) ? 0 : 2), 0);
      if (score > bestScore + 1e-6) { bestScore = score; samples = cand; }
    }
  }
  let lift = 0;
  for (const l of [0, 3, 6, 10, 14]) { lift = l; if (samples.every((sm) => clear(sm, l))) break; }
  for (const sm of samples) {
    if (clear(sm, lift)) continue;
    const off = new THREE.Vector3(Math.sin(sm.a) * sm.r, sm.h + lift - 1.4, Math.cos(sm.a) * sm.r);
    const L = off.length();
    sm.r = Math.max(3, sm.r * (freeDistance(env, C, off.normalize(), L) / L) * 0.85);
  }
  for (let pass = 0; pass < 2; pass++) {
    const rs = samples.map((sm) => sm.r);
    for (let i = 1; i < N - 1; i++) samples[i].r = Math.min(rs[i], (rs[i - 1] + 2 * rs[i] + rs[i + 1]) / 4);
  }
  const pts = samples.map((sm) => keepInBounds(env, new THREE.Vector3(C.x + Math.sin(sm.a) * sm.r, C.y - 1.4 + sm.h + lift, C.z + Math.cos(sm.a) * sm.r), 1));
  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
  const lens = Number(spec.fov) || 31;
  const target = new THREE.Vector3();
  return {
    kind: 'orbit', duration, endsAtEye: false, focusPoint: C,
    sample(t, live, out) {
      const u = ease.inOutSine(clamp01(t / duration));
      curve.getPointAt(U(u), out.position);
      target.copy(C).addScaledVector(UP, -0.4 * u);
      lookQuat(out.position, target, out.quaternion);
      applyRoll(out.quaternion, -dir * 1.2 * DEG * Math.sin(Math.PI * u));
      out.fov = lens - 3 * u;
      out.settle = 0;
      return out;
    },
  };
}

function parsePanMarkers(spec) {
  if (Array.isArray(spec.markers) && spec.markers.length >= 2) return [spec.markers[0], spec.markers[spec.markers.length - 1]];
  if (spec.from || spec.to) return [spec.from || null, spec.to || spec.marker || null];
  if (typeof spec.marker === 'string' && /[>,|]/.test(spec.marker)) {
    const parts = spec.marker.split(/\s*[>,|]\s*/).filter(Boolean);
    if (parts.length >= 2) return [parts[0], parts[parts.length - 1]];
  }
  return [null, spec.marker || null];
}

function buildPan(spec, env) {
  const duration = Math.max(2, Number(spec.duration) || 6);
  const E = env.eye.clone();
  const [na, nb] = parsePanMarkers(spec);
  const ma = resolveMarker(env, na), mb = resolveMarker(env, nb);
  const A = ma ? vec(ma, 1.2) : E.clone().setY(E.y - 0.45);
  let B = mb ? vec(mb, 1.2) : A.clone().addScaledVector(forwardFromYaw(env.yaw), 40);
  const D = B.clone().sub(A); D.y = 0;
  let L = D.length();
  if (L < 4) { B = A.clone().addScaledVector(forwardFromYaw(env.yaw), 30); D.copy(B).sub(A); D.y = 0; L = D.length(); }
  D.normalize();
  const off = clamp(8 + L * 0.18, 8, 26);
  const h = clamp(5 + L * 0.06, 5, 14);
  let side = spec.side === 1 || spec.side === -1 ? spec.side : 1;
  const N = (s) => new THREE.Vector3(-D.z * s, 0, D.x * s);
  const mid = A.clone().lerp(B, 0.5);
  if (spec.side === undefined) {
    const free = (s) => freeDistance(env, mid, N(s).addScaledVector(UP, h / off).normalize(), Math.hypot(off, h));
    if (free(-1) > free(1) + 2) side = -1;
  }
  const n = N(side);
  const pts = [
    A.clone().addScaledVector(n, off).addScaledVector(UP, h).addScaledVector(D, -2),
    mid.clone().addScaledVector(n, off * 1.1).addScaledVector(UP, h * 1.06),
    B.clone().addScaledVector(n, off * 0.9).addScaledVector(UP, h * 0.88).addScaledVector(D, 1),
  ].map((v) => keepInBounds(env, v, 1));
  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
  const lens = Number(spec.fov) || 30;
  const target = new THREE.Vector3();
  return {
    kind: 'pan', duration, endsAtEye: false, focusPoint: B,
    sample(t, live, out) {
      const k = clamp01(t / duration);
      const u = ease.inOutSine(k);
      curve.getPointAt(U(u), out.position);
      // the look target leads the dolly slightly, like an operator anticipating the move
      target.copy(A).lerp(B, ease.inOutSine(clamp01(k * 1.08 - 0.02)));
      lookQuat(out.position, target, out.quaternion);
      out.fov = lens;
      out.settle = 0;
      return out;
    },
  };
}

// ---------------------------------------------------------------- scene shots
// dolly / track / closeup / static sit at eye level and are composed around a subject: an actor,
// a group of actors or a bare marker. They are meant to be cut together (format notes up top).
const DOWN = new THREE.Vector3(0, -1, 0);
const AZ_TRY = [0, 22, -22, 45, -45, 70, -70, 100, -100, 135, -135, 180];
const K_TRY = [1, 0.78, 0.6, 0.45];
const LENS = { dolly: 33, track: 36, closeup: 24, static: 34 };
const LETTERBOX_VISIBLE = 0.74;   // share of a 16:9 frame left between 2.39:1 bars
// Depth of field by shot size, in ctx.gfx.setDof units: aperture is the blur radius of the far
// background and maxBlur the largest radius near or far, both as a fraction of frame height.
// The high wide moves stay sharp front to back (null = depth of field off).
const DOF = {
  wide: null,
  mid: { aperture: 0.012, maxBlur: 0.008 },
  tight: { aperture: 0.024, maxBlur: 0.014 },
};
const azOf = (v) => Math.atan2(v.x, v.z);
const dirFromAz = (a) => new THREE.Vector3(Math.sin(a), 0, Math.cos(a));
/** Camera-right for a camera standing along n (subject -> camera) and looking back at the subject. */
const sideOf = (n) => new THREE.Vector3(n.z, 0, -n.x);

function findActor(env, name) {
  if (!name || typeof name !== 'string') return null;
  const list = env.actors || [];
  return list.find((a) => a.marker === name) || list.find((a) => a.character === name) || null;
}

/** World point for an actor (by marker or character id), a marker, 'player' or {x,y,z}. */
function namedPoint(env, ref, face = false) {
  if (!ref) return null;
  if (typeof ref === 'object') return Number.isFinite(ref.x) && Number.isFinite(ref.z) ? new THREE.Vector3(ref.x, ref.y || 0, ref.z) : null;
  if (ref === 'player') return env.eye.clone();
  const a = findActor(env, ref);
  if (a) return (face ? a.head : a.chest).clone();
  const m = resolveMarker(env, ref);
  return m ? vec(m, 1.3) : null;
}

/** What a shot is about: the actor on the marker, the figures around it, or the bare marker. */
function subjectFor(env, spec, face = false) {
  const one = (a) => ({ point: (face ? a.head : a.chest).clone(), actor: a, group: [a], spread: 0 });
  const actor = findActor(env, spec.marker);
  if (actor) return one(actor);
  const m = resolveMarker(env, spec.marker);
  if (!m) {
    const p = env.eye.clone().addScaledVector(forwardFromYaw(env.yaw), 9);
    p.y -= 0.3;
    return { point: p, actor: null, group: [], spread: 0 };
  }
  const flat = (a) => Math.hypot(a.pos.x - m.x, a.pos.z - m.z);
  const near = (env.actors || []).filter((a) => flat(a) < 9 && Math.abs(a.pos.y - (m.y || 0)) < 4).sort((a, b) => flat(a) - flat(b));
  if (near.length === 1 || (face && near.length)) return one(near.find((a) => !a.dead) || near[0]);
  if (near.length) {
    const standing = near.filter((a) => !a.dead);
    const group = standing.length >= 2 ? standing : near;
    const c = new THREE.Vector3();
    for (const a of group) c.add(a.chest);
    c.multiplyScalar(1 / group.length);
    const spread = group.reduce((r, a) => Math.max(r, Math.hypot(a.pos.x - c.x, a.pos.z - c.z)), 0);
    return { point: c, actor: null, group, spread };
  }
  return { point: vec(m, 1.3), actor: null, group: [], spread: 0 };
}

/** Compass direction (subject -> camera) a shot would like best. */
function preferredAz(env, sub) {
  const toEye = env.eye.clone().sub(sub.point); toEye.y = 0;
  const eyeAz = toEye.lengthSq() > 1 ? azOf(toEye) : azOf(forwardFromYaw(env.yaw).negate());
  if (sub.actor && !sub.actor.dead) {
    // three-quarter front of the figure, on the side nearer the player
    const front = azOf(forwardFromYaw(sub.actor.yaw));
    return front + (wrapAngle(eyeAz - front) < 0 ? -1 : 1) * 32 * DEG;
  }
  if (sub.group.length >= 2) {
    // two-shot: square on to the line between the figures, from the player's side
    const a = sub.group[0].pos, b = sub.group[sub.group.length - 1].pos;
    const line = Math.atan2(b.x - a.x, b.z - a.z);
    const n1 = line + Math.PI / 2, n2 = line - Math.PI / 2;
    return Math.abs(wrapAngle(n1 - eyeAz)) <= Math.abs(wrapAngle(n2 - eyeAz)) ? n1 : n2;
  }
  return eyeAz;
}

function liftOffGround(env, p, min = 0.4) {
  const free = freeDistance(env, p, DOWN, min);
  if (free < min) p.y += min - free;
  return p;
}

/** Camera position standing on a marker (from / to). */
function camAnchor(env, name) {
  const m = resolveMarker(env, name);
  return m ? liftOffGround(env, vec(m, 1.55)) : null;
}

/**
 * Camera placement with clearance. make(az, k) returns every point the lens will occupy for a
 * direction around the subject S and a distance scale k (1 = as composed). A candidate is taken
 * only if each point has an unbroken line to S (so it stands in open air, not inside a wall or
 * a container), lies inside the map and keeps clear of the figures. Candidates run from the
 * preferred direction outward, then closer. If nothing is clear the best one is pulled in along
 * its sight line until it is.
 * opts: {azTry (degrees off prefAz), kTry, ordered (azTry is already in order of preference)}
 */
function composeClear(env, S, prefAz, make, opts = {}) {
  const azTry = opts.azTry || AZ_TRY, kTry = opts.kTry || K_TRY;
  const d = new THREE.Vector3();
  const seen = (p) => {
    d.copy(p).sub(S);
    const L = d.length();
    if (L < 1e-3) return 1;
    return Math.min(1, freeDistance(env, S, d.multiplyScalar(1 / L), L + 0.4) / (L + 0.35));
  };
  const crowded = (p) => (env.actors || []).some((a) => Math.hypot(p.x - a.pos.x, p.z - a.pos.z) < 0.8 && p.y > a.pos.y - 0.3 && p.y < a.pos.y + 2.1);
  const cands = [];
  azTry.forEach((off, i) => kTry.forEach((k) => cands.push({ off, k, cost: (opts.ordered ? i * 0.1 : Math.abs(off) / 180 + i * 1e-4) + (1 - k) * 1.5 })));
  cands.sort((a, b) => a.cost - b.cost);
  let best = null;
  for (const c of cands) {
    const pts = make(prefAz + c.off * DEG, c.k);
    const fr = pts.map(seen);
    const bad = pts.some((p) => crowded(p) || !inBounds(env, p, 0.5));
    if (!bad && fr.every((f) => f >= 1)) return pts.map((p) => liftOffGround(env, p));
    const score = fr.reduce((n, f) => n + f, 0) / fr.length - c.cost * 0.3 - (bad ? 0.6 : 0);
    if (!best || score > best.score) best = { pts, fr, score };
  }
  best.pts.forEach((p, i) => { if (best.fr[i] < 1) p.sub(S).multiplyScalar(Math.max(0.12, best.fr[i] * 0.85)).add(S); });
  return best.pts.map((p) => liftOffGround(env, p));
}

/** Slow push in at eye level. */
function buildDolly(spec, env) {
  const duration = Math.max(1.5, Number(spec.duration) || 5);
  const sub = subjectFor(env, spec);
  const S = sub.point, figures = sub.group.length > 0;
  const d0 = sub.actor ? 5.4 : figures ? Math.max(7.5, sub.spread * 1.7 + 3.5) : 9.5, d1 = d0 * 0.56;
  const h0 = figures ? 0.35 : 0.7, h1 = figures ? 0.12 : 0.3;      // lens height over the subject point
  const pts = composeClear(env, S, preferredAz(env, sub), (az, k) => {
    const n = dirFromAz(az);
    return [S.clone().addScaledVector(n, d0 * k).addScaledVector(UP, h0), S.clone().addScaledVector(n, d1 * k).addScaledVector(UP, h1)];
  });
  const P0 = camAnchor(env, spec.from) || pts[0], P1 = camAnchor(env, spec.to) || pts[1];
  const look = namedPoint(env, spec.lookAt, true) || S;
  const lens = Number(spec.fov) || LENS.dolly;
  return {
    kind: 'dolly', duration, endsAtEye: false, focusPoint: look, dof: DOF.mid,
    sample(t, live, out) {
      const k = clamp01(t / duration);
      const u = 0.75 * k + 0.25 * ease.inOutSine(k);   // the push is already rolling at the cut
      out.position.lerpVectors(P0, P1, u);
      lookQuat(out.position, look, out.quaternion);
      out.fov = lens - 1.2 * u;
      out.settle = 0; out.drift = 0.8;
      return out;
    },
  };
}

/** Lateral slide past the subject at eye level. */
function buildTrack(spec, env) {
  const duration = Math.max(1.5, Number(spec.duration) || 5);
  const sub = subjectFor(env, spec);
  const S = sub.point, figures = sub.group.length > 0;
  const dist = sub.actor ? 5.8 : figures ? Math.max(8, sub.spread * 1.7 + 3.5) : 11;
  const travel = clamp(duration * 0.85, 2.5, 6);                    // metres of slide: a walking pace
  const h = figures ? 0.15 : 0.5;
  const way = spec.side === -1 ? -1 : 1;
  let P0 = camAnchor(env, spec.from), P1 = camAnchor(env, spec.to);
  if (!P0 || !P1) {
    const pts = composeClear(env, S, preferredAz(env, sub), (az, k) => {
      const n = dirFromAz(az), r = sideOf(n).multiplyScalar((way * travel * (0.4 + 0.6 * k)) / 2);
      const mid = S.clone().addScaledVector(n, dist * k).addScaledVector(UP, h);
      return [mid.clone().sub(r), mid, mid.clone().add(r)];
    });
    P0 = P0 || pts[0]; P1 = P1 || pts[2];
  }
  const look = namedPoint(env, spec.lookAt, true) || S;
  const slip = P1.clone().sub(P0).multiplyScalar(0.3);              // the subject drifts across frame instead of staying pinned
  const lens = Number(spec.fov) || LENS.track;
  const target = new THREE.Vector3();
  return {
    kind: 'track', duration, endsAtEye: false, focusPoint: look, dof: DOF.mid,
    sample(t, live, out) {
      const k = clamp01(t / duration);
      const u = 0.8 * k + 0.2 * ease.inOutSine(k);
      out.position.lerpVectors(P0, P1, u);
      lookQuat(out.position, target.copy(look).addScaledVector(slip, u - 0.5), out.quaternion);
      out.fov = lens;
      out.settle = 0; out.drift = 0.9;
      return out;
    },
  };
}

/** Head and shoulders at head height on a long lens. */
function buildCloseup(spec, env) {
  const duration = Math.max(1, Number(spec.duration) || 4);
  const sub = subjectFor(env, spec, true);
  const actor = sub.actor, S = sub.point;                           // the face, or the marker at chest height
  const lens = clamp(Number(spec.fov) || LENS.closeup, 10, 55);
  // the same head-and-shoulders frame whatever the lens: a longer lens just stands further back
  const frameH = (actor ? 0.7 : 1.6) / LETTERBOX_VISIBLE;
  const dist = clamp(frameH / 2 / Math.tan((lens * DEG) / 2), 1.15, 7);
  const elev = actor && actor.dead ? 52 * DEG : 0;                  // look down on a body
  let prefAz = preferredAz(env, sub), opts = {};
  if (actor && !actor.dead) {
    // stay on the face: three-quarter front first, never behind the head
    const front = azOf(forwardFromYaw(actor.yaw));
    const s = wrapAngle(prefAz - front) < 0 ? -1 : 1;
    prefAz = front;
    opts = { azTry: [30, 12, 50, -30, -12, -50, 75, -75, 100, -100].map((a) => a * s), kTry: [1, 0.85, 0.7], ordered: true };
  }
  const P = composeClear(env, S, prefAz, (az, k) => [
    S.clone().addScaledVector(dirFromAz(az), dist * k * Math.cos(elev)).addScaledVector(UP, dist * k * Math.sin(elev) - (elev ? 0 : 0.03)),
  ], opts)[0];
  const n = P.clone().sub(S).setY(0);
  if (n.lengthSq() < 1e-6) n.set(0, 0, 1); else n.normalize();
  const right = sideOf(n);
  const look = (namedPoint(env, spec.lookAt, true) || S).clone();
  // nose room: slide the frame toward where the figure is looking
  if (actor && !actor.dead && !spec.lookAt) look.addScaledVector(right, clamp(forwardFromYaw(actor.yaw).dot(right), -1, 1) * 0.09).addScaledVector(UP, -0.03);
  const creep = right.clone().multiplyScalar(0.12);                 // a sideways creep and a 4% push keep the frame alive
  const push = S.clone().sub(P).multiplyScalar(0.04);
  return {
    kind: 'closeup', duration, endsAtEye: false, focusPoint: S.clone(), dof: DOF.tight,
    sample(t, live, out) {
      const k = clamp01(t / duration);
      out.position.copy(P).addScaledVector(creep, k - 0.5).addScaledVector(push, k);
      lookQuat(out.position, look, out.quaternion);
      out.fov = lens - 0.5 * k;
      out.settle = 0; out.drift = 0.65;
      return out;
    },
  };
}

/** Locked-off frame; the director adds the handheld breathing. */
function buildStatic(spec, env) {
  const duration = Math.max(1, Number(spec.duration) || 4);
  const sub = subjectFor(env, spec);
  const S = sub.point, figures = sub.group.length > 0;
  const dist = sub.actor ? 4.4 : figures ? Math.max(6.8, sub.spread * 1.7 + 3) : 9;
  const h = figures ? -0.2 : 0.35;                                  // tripod just under chest height for figures
  const P = camAnchor(env, spec.from) || composeClear(env, S, preferredAz(env, sub), (az, k) => [
    S.clone().addScaledVector(dirFromAz(az), dist * k).addScaledVector(UP, h),
  ])[0];
  const look = (namedPoint(env, spec.lookAt, true) || S).clone();
  if (!spec.lookAt && sub.group.length < 2) {
    // rule of thirds: a lone subject sits off centre, with the open side where it faces
    const n = P.clone().sub(S).setY(0);
    if (n.lengthSq() > 1e-6) {
      const right = sideOf(n.normalize());
      const lead = sub.actor && !sub.actor.dead ? Math.sign(forwardFromYaw(sub.actor.yaw).dot(right)) || 1 : 1;
      look.addScaledVector(right, lead * P.distanceTo(S) * 0.1);
    }
  }
  const lens = Number(spec.fov) || LENS.static;
  return {
    kind: 'static', duration, endsAtEye: false, focusPoint: S.clone(), dof: DOF.mid,
    sample(t, live, out) {
      out.position.copy(P);
      lookQuat(out.position, look, out.quaternion);
      out.fov = lens;
      out.settle = 0; out.drift = 1.8;
      return out;
    },
  };
}

const SHOTS = { flyIn: buildFlyIn, orbit: buildOrbit, pan: buildPan, dolly: buildDolly, track: buildTrack, closeup: buildCloseup, static: buildStatic };

// ---------------------------------------------------------------- stage (scene actors)
const MAX_ACTORS = 8;
const LEVEL_BIOME = { harbor: 'urban', city: 'urban', facility: 'urban', town: 'arid', refinery: 'arid', mountain: 'alpine' };
const SQUAD_BIOME = { urban: 'arid', arid: 'urban', alpine: 'urban' };   // the squad reads against the opposition
const CAST = {
  adair: { type: 'rifleman', weaponId: 'rifle' },
  okoro: { type: 'rifleman', weaponId: 'rifle' },
  brennan: { type: 'heavy', weaponId: 'lmg' },
  nakamura: { type: 'smg', weaponId: 'smg' },
  kade: { type: 'sniper', weaponId: 'sniper' },
  rhee: { type: 'officer', weaponId: 'pistol' },
  farouk: { type: 'officer', weaponId: 'pistol', unarmed: true },
  hale: { type: 'officer', weaponId: 'pistol', unarmed: true },
  sault: { type: 'officer', weaponId: 'pistol', hostile: true },
};
const EXTRAS = ['rifleman', 'smg', 'rifleman', 'shotgunner'];
// pose -> the slice of enemy state the soldier rig animates from
const POSES = {
  idle: { stance: 'stand', state: 'patrol', alert: 0 },
  talk: { stance: 'stand', state: 'patrol', alert: 0 },
  aim: { stance: 'stand', state: 'combat', alert: 1, aiming: true },
  kneel: { stance: 'crouch', state: 'patrol', alert: 0.2 },
  dead: { dead: true },
};

/**
 * Temporary soldier figures for scenes. View-only: they never enter state.enemies.
 * actors[] records: {character, marker, pose, pos (feet), yaw, head, chest, dead, rig|null, live|null}
 */
export function createStage(ctx) {
  const actors = [];
  const q = new THREE.Quaternion(), eul = new THREE.Euler();

  function groundY(m) {
    const y = m.y || 0;
    if (!ctx.world?.raycast) return y;
    try {
      const r = ctx.world.raycast({ x: m.x, y: y + 1.2, z: m.z }, { x: 0, y: -1, z: 0 }, 4, { enemies: false, player: false });
      if (r && r.hit && Number.isFinite(r.distance) && r.distance > 0.6) return y + 1.2 - r.distance;
    } catch { /* stand on the marker */ }
    return y;
  }

  function facing(r, recs, hint) {
    if (r.dead) return (hashSeed(`${r.marker}:${r.index}`) % 628) / 100;
    const flat = (o) => Math.hypot(o.pos.x - r.pos.x, o.pos.z - r.pos.z);
    const others = recs.filter((o) => o !== r && flat(o) > 0.3);
    const nearest = (pred, max) => others.filter((o) => pred(o) && flat(o) < max).sort((a, b) => flat(a) - flat(b))[0] || null;
    const toward = (p) => Math.atan2(r.pos.x - p.x, r.pos.z - p.z);
    let o = null;
    if (r.pose === 'talk') o = nearest((x) => !x.dead, 10);
    else if (r.pose === 'idle') o = nearest((x) => x.pose === 'talk', 8);
    if (o) return toward(o.pos);
    if (r.markerYaw) return r.markerYaw;
    if (r.pose === 'aim') {
      const near = others.filter((x) => flat(x) < 10);
      if (near.length) {   // cover outward, away from the group
        const cx = near.reduce((n, x) => n + x.pos.x, 0) / near.length, cz = near.reduce((n, x) => n + x.pos.z, 0) / near.length;
        return Math.atan2(cx - r.pos.x, cz - r.pos.z);
      }
    } else {
      o = nearest(() => true, 6);
      if (o) return toward(o.pos);
    }
    if (hint && Math.hypot(hint.x - r.pos.x, hint.z - r.pos.z) > 3) return toward(hint);
    return r.markerYaw;
  }

  function measure(r) {
    r.rig.root.updateMatrixWorld(true);
    r.head.set(0, 0.1, 0).applyMatrix4(r.rig.bones.head.matrixWorld);
    r.chest.set(0, 0.12, 0).applyMatrix4(r.rig.bones.chest.matrixWorld);
  }

  function build(r, levelBiome) {
    const cast = CAST[r.character];
    const hostile = !cast || cast.hostile;
    const rig = createSoldierRig(THREE, ctx.materials, {
      type: cast ? cast.type : EXTRAS[r.index % EXTRAS.length],
      weaponId: cast ? cast.weaponId : undefined,
      biome: hostile ? levelBiome : SQUAD_BIOME[levelBiome] || 'urban',
      seed: hashSeed(cast ? `cast:${r.character}` : `extra:${r.marker}:${r.index}`),
    });
    if (cast?.unarmed && rig.gun) rig.gun.visible = false;
    rig.root.name = `actor:${r.character}`;
    rig.root.position.copy(r.pos);
    rig.root.rotation.set(0, r.yaw, 0);
    rig.yaw = r.yaw; rig.inited = true;
    ctx.scene.add(rig.root);
    r.rig = rig;
    const p = POSES[r.pose];
    r.e = r.dead
      ? { alive: false, yaw: r.yaw, anim: { deathKind: r.index % 2 ? 'back' : 'forward', deathTick: -1 } }
      : { alive: true, yaw: r.yaw, aimPitch: 0, stance: p.stance, state: p.state, alert: p.alert, anim: p.aiming ? { aiming: true } : {} };
    // settle into the pose before the first frame is seen (kneel, shoulder the weapon, fall)
    for (let i = 0; i < 24; i++) rig.update(0.1, r.e, ctx, { lod: 0, targetYaw: r.yaw, shots: 0, fresh: r.dead });
    measure(r);
  }

  function drop(r) { try { r.rig?.dispose(); } catch { /* already gone */ } r.rig = null; }

  const api = {
    actors,
    /** Build the figures for a scene. hint: {x, z} the scene's first point of interest. */
    spawn(list, hint = null) {
      api.clear();
      if (!Array.isArray(list) || !list.length || !ctx.scene || !ctx.materials || ctx.headless) return actors;
      const markers = ctx.level?.markers || {};
      const levelBiome = LEVEL_BIOME[ctx.level?.id] || 'urban';
      const recs = [];
      list.slice(0, MAX_ACTORS).forEach((a, index) => {
        const m = a && typeof a === 'object' && typeof a.marker === 'string' ? markers[a.marker] : null;
        if (!m) return;
        const pose = Object.prototype.hasOwnProperty.call(POSES, a.pose) ? a.pose : 'idle';
        const pos = new THREE.Vector3(m.x, groundY(m), m.z);
        const taken = recs.filter((r) => Math.hypot(r.pos.x - pos.x, r.pos.z - pos.z) < 0.8).length;
        if (taken) pos.addScaledVector(rightFromYaw(Number(m.yaw) || 0), 0.95 * taken);   // two on one mark: side by side
        recs.push({
          character: String(a.character || 'enemy').toLowerCase(), marker: a.marker, pose, pos, index,
          markerYaw: Number(m.yaw) || 0, dead: pose === 'dead', yaw: 0, phase: index * 1.7,
          head: new THREE.Vector3(), chest: new THREE.Vector3(), rig: null, live: null, e: null,
        });
      });
      for (const r of recs) r.yaw = facing(r, recs, hint);
      const enemies = (ctx.state?.enemies || []).filter((e) => e && e.alive !== false && e.pos);
      for (const r of recs) {
        // a real soldier already standing on the mark plays the part
        const live = !r.dead && !CAST[r.character]
          ? enemies.find((e) => Math.hypot(e.pos.x - r.pos.x, e.pos.z - r.pos.z) < 1.2 && Math.abs((e.pos.y || 0) - r.pos.y) < 2) : null;
        if (live) {
          r.live = live;
          r.pos.set(live.pos.x, live.pos.y || 0, live.pos.z);
          if (Number.isFinite(live.yaw)) r.yaw = live.yaw;
          const low = live.stance === 'crouch';
          r.chest.copy(r.pos).y += low ? 0.8 : 1.25;
          r.head.copy(r.pos).y += low ? 1.12 : 1.66;
          actors.push(r);
          continue;
        }
        try { build(r, levelBiome); actors.push(r); } catch (err) { drop(r); console.warn('[cinematics] could not stage actor', r.character, err); }
      }
      return actors;
    },
    /** Per-frame life: breathing, glances, and head movement for whoever is talking. */
    update(dt, clock = 0) {
      if (!(dt > 0)) return;
      for (const r of actors) {
        if (!r.rig || r.dead) continue;
        const talking = r.pose === 'talk';
        if (talking) { r.rig.anim.lookTargetYaw = Math.sin(clock * 0.7 + r.phase) * 0.1; r.rig.anim.lookTimer = 2; }
        r.rig.update(Math.min(dt, 0.1), r.e, ctx, { lod: 0, targetYaw: r.yaw, shots: 0 });
        if (talking) {
          const t = clock + r.phase;
          const beat = Math.max(0, Math.sin(t * 3.1)) * Math.max(0, Math.sin(t * 0.83 + 1.2));
          r.rig.bones.head.quaternion.multiply(q.setFromEuler(eul.set(beat * 0.09 + Math.sin(t * 6.4) * 0.012, Math.sin(t * 1.3) * 0.05, 0, 'XYZ')));
        }
      }
    },
    /** Remove figures standing within `radius` of a point (a camera about to land there). */
    removeNear(p, radius) {
      for (let i = actors.length - 1; i >= 0; i--) {
        const r = actors[i];
        if (!r.rig || Math.hypot(r.pos.x - p.x, r.pos.z - p.z) > radius) continue;
        drop(r);
        actors.splice(i, 1);
      }
    },
    clear() {
      for (const r of actors) drop(r);
      actors.length = 0;
    },
  };
  return api;
}

// ---------------------------------------------------------------- overlay (DOM)
const STYLE_ID = 'bm-cinematic-style';
const FONT_ID = 'bm-cinematic-fonts';
const COND = '"Barlow Condensed","Arial Narrow","Roboto Condensed",sans-serif';
const BODY = '"Barlow","Inter",system-ui,sans-serif';
const CSS = `
.bmc-root{position:fixed;inset:0;pointer-events:none;z-index:70;overflow:hidden;color:#e8e2d0;font-family:${BODY};-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
.bmc-bar{position:absolute;left:0;right:0;height:var(--bmc-bar,12.8vh);background:#000;transition:transform .9s cubic-bezier(.22,.61,.36,1);will-change:transform}
.bmc-top{top:0;transform:translateY(-101%)}
.bmc-bottom{bottom:0;transform:translateY(101%)}
.bmc-root.bars .bmc-top,.bmc-root.bars .bmc-bottom{transform:translateY(0)}
.bmc-fade{position:absolute;inset:0;background:#000;opacity:0;transition:opacity var(--bmc-fade,400ms) ease}
.bmc-skip{position:absolute;right:3.4vw;top:50%;transform:translateY(-50%);display:flex;align-items:center;gap:10px;font:500 12px/1 ${COND};letter-spacing:.16em;text-transform:uppercase;color:#8d8a80;opacity:0;transition:opacity .5s ease}
.bmc-skip.on{opacity:.9}
.bmc-key{border:1px solid rgba(232,226,208,.32);padding:5px 8px 4px;color:#e8e2d0;letter-spacing:.12em}
.bmc-act{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;opacity:0;transition:opacity 1.1s ease}
.bmc-act.on{opacity:1}
.bmc-act-label{font:500 14px/1 ${COND};letter-spacing:.62em;padding-left:.62em;text-transform:uppercase;color:#d4a24c}
.bmc-act-rule{width:72px;height:1px;background:rgba(232,226,208,.3);margin:24px 0 22px;transform:scaleX(0);transition:transform 1.5s cubic-bezier(.22,.61,.36,1) .3s}
.bmc-act.on .bmc-act-rule{transform:scaleX(1)}
.bmc-act-title{font:600 clamp(44px,6.2vw,104px)/.95 ${COND};text-transform:uppercase;letter-spacing:.09em;padding-left:.09em;color:#e8e2d0;transition:letter-spacing 5s cubic-bezier(.16,.7,.3,1),padding-left 5s cubic-bezier(.16,.7,.3,1)}
.bmc-act.on .bmc-act-title{letter-spacing:.14em;padding-left:.14em}
.bmc-act-summary{max-width:32em;margin-top:28px;padding:0 24px;font:italic 400 16px/1.6 ${BODY};color:#8d8a80;opacity:0;transition:opacity 1.4s ease 1.1s}
.bmc-act.on .bmc-act-summary{opacity:1}
.bmc-title{position:absolute;left:7vw;bottom:19vh;max-width:min(62vw,780px);opacity:0;transform:translateY(12px);transition:opacity 1.2s ease,transform 1.8s cubic-bezier(.16,.7,.3,1)}
.bmc-title.on{opacity:1;transform:translateY(0)}
.bmc-title.out{opacity:0;transform:translateY(0);transition:opacity 1s ease}
.bmc-title.quick{transition:opacity .3s ease}
.bmc-kicker{display:flex;align-items:center;gap:14px;font:500 13px/1 ${COND};letter-spacing:.3em;text-transform:uppercase;color:#8d8a80;margin:0 0 16px 2px}
.bmc-kicker b{color:#d4a24c;font-weight:600;letter-spacing:.14em}
.bmc-kicker i{display:block;width:38px;height:1px;background:rgba(212,162,76,.75)}
.bmc-name{font:600 clamp(44px,5.4vw,90px)/.9 ${COND};text-transform:uppercase;letter-spacing:.12em;color:#e8e2d0;text-shadow:0 2px 28px rgba(0,0,0,.6);transition:letter-spacing 3.6s cubic-bezier(.16,.7,.3,1);white-space:nowrap}
.bmc-title.on .bmc-name,.bmc-title.out .bmc-name{letter-spacing:.045em}
.bmc-rule{height:1px;width:100%;max-width:440px;background:linear-gradient(90deg,rgba(232,226,208,.5),rgba(232,226,208,0));margin:20px 0 14px;transform-origin:0 50%;transform:scaleX(0);transition:transform 1.4s cubic-bezier(.22,.61,.36,1) .5s}
.bmc-title.on .bmc-rule,.bmc-title.out .bmc-rule{transform:scaleX(1)}
.bmc-lines{font:400 16px/1.7 ${BODY};letter-spacing:.02em;color:#e8e2d0;text-shadow:0 1px 12px rgba(0,0,0,.8);font-variant-numeric:tabular-nums;margin-left:2px}
.bmc-line{min-height:1.7em;white-space:pre}
.bmc-line .dim{color:#a39f93}
.bmc-line.typing::after{content:"";display:inline-block;width:2px;height:.9em;margin-left:3px;vertical-align:-.08em;background:#d4a24c}
.bmc-title.ingame{bottom:24vh}
.bmc-title.ingame .bmc-name{font-size:clamp(34px,3.8vw,64px)}
@media (max-width:720px){.bmc-title{left:6vw}.bmc-lines{font-size:14px}}
`;

const isStub = (s) => typeof s !== 'string' || !s.trim() || /^stub\b/i.test(s.trim());

function findAct(campaign, mission) {
  const acts = campaign?.acts || [];
  return acts.find((a) => a?.missions?.includes?.(mission.id)) || acts.find((a) => a?.id === mission.act) || null;
}

/** {label:'Act I', title:'The Manifest', summary} from either the rich or the stub act shape. */
export function describeAct(act) {
  if (!act) return null;
  let label = act.label || (act.numeral ? `Act ${act.numeral}` : '');
  let title = act.title || act.name || '';
  const split = String(title).split(/\s+[—–-]\s+/);
  if (split.length >= 2 && /^act\b/i.test(split[0])) { label = label || split[0]; title = split.slice(1).join(' — '); }
  if (!label && act.id) label = `Act ${['', 'I', 'II', 'III', 'IV', 'V'][act.id] || act.id}`;
  return { label, title, summary: isStub(act.summary) ? '' : act.summary || act.tagline || '' };
}

/** True when `mission` opens its act (act.missions[0], else first campaign mission with that act). */
export function isFirstOfAct(campaign, mission) {
  if (!mission) return false;
  const act = findAct(campaign, mission);
  if (act?.missions?.length) return act.missions[0] === mission.id;
  const first = (campaign?.missions || []).find((m) => m.act === mission.act);
  return !!first && first.id === mission.id;
}

/** Text for the mission title card. Pure; tolerant of stub data. */
export function describeMission(ctx, mission) {
  const campaign = ctx.campaign || {};
  const missions = campaign.missions || [];
  const idx = missions.findIndex((m) => m.id === mission.id);
  const act = describeAct(findAct(campaign, mission));
  const level = ctx.levels?.[mission.levelId] || (ctx.level?.id === mission.levelId ? ctx.level : null);
  let location = mission.location;
  if (isStub(location) || location === mission.levelId) location = level?.name || '';
  const player = campaign.characters?.adair;
  const lines = [];
  if (!isStub(mission.dateline)) lines.push([{ text: mission.dateline }]);
  if (player?.name) lines.push(player.callsign ? [{ text: player.name }, { text: `   ${player.callsign}`, dim: true }] : [{ text: player.name }]);
  if (location) lines.push([{ text: location, dim: true }]);
  return {
    number: idx >= 0 ? String(idx + 1).padStart(2, '0') : '',
    actTitle: act?.title || '',
    title: mission.title || '',
    lines,
  };
}

export function createCinematicOverlay(ctx) {
  let root = null, top = null, bottom = null, fade = null, skip = null, actEl = null, titleEl = null;
  let title = null; // {lines, start, el lines, revealed}
  let titleTimers = [];
  let barsOn = false;
  const hasDom = () => typeof document !== 'undefined' && !ctx.headless;

  function ensure() {
    if (root || !hasDom()) return !!root;
    if (!document.getElementById(STYLE_ID)) {
      const st = document.createElement('style');
      st.id = STYLE_ID; st.textContent = CSS;
      document.head.appendChild(st);
    }
    const hasBarlow = [...document.querySelectorAll('link[href*="fonts.googleapis"]')].some((l) => /Barlow/.test(l.href));
    if (!hasBarlow && !document.getElementById(FONT_ID)) {
      const l = document.createElement('link');
      l.id = FONT_ID; l.rel = 'stylesheet';
      l.href = 'https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@500;600&family=Barlow:ital,wght@0,400;0,500;1,400&display=swap';
      document.head.appendChild(l);
    }
    root = document.createElement('div');
    root.className = 'bmc-root';
    root.style.pointerEvents = 'none'; // beats "#ui > *{pointer-events:auto}"
    root.setAttribute('aria-hidden', 'true');
    top = el('div', 'bmc-bar bmc-top');
    bottom = el('div', 'bmc-bar bmc-bottom');
    fade = el('div', 'bmc-fade');
    skip = el('div', 'bmc-skip');
    const key = el('span', 'bmc-key'); key.textContent = 'Space';
    const lab = el('span', ''); lab.textContent = 'Skip';
    skip.append(key, lab);
    bottom.appendChild(skip);
    actEl = el('div', 'bmc-act');
    titleEl = el('div', 'bmc-title');
    root.append(top, bottom, titleEl, fade, actEl);
    (ctx.uiRoot || document.body).appendChild(root);
    layout();
    return true;
  }
  function el(tag, cls) { const e = document.createElement(tag); if (cls) e.className = cls; return e; }

  let lastW = 0, lastH = 0;
  function layout() {
    if (!root || typeof window === 'undefined') return;
    const w = window.innerWidth, h = window.innerHeight;
    if (w === lastW && h === lastH) return;
    lastW = w; lastH = h;
    // 2.39:1 scope framing, never thinner than 8% of the screen
    const bar = Math.max(h * 0.08, (h - w / 2.39) / 2);
    root.style.setProperty('--bmc-bar', `${Math.round(bar)}px`);
  }

  function clearTitleTimers() { for (const t of titleTimers) clearTimeout(t); titleTimers = []; }

  const api = {
    get element() { return root; },
    setBars(on) {
      if (!ensure() || on === barsOn) return;
      barsOn = on;
      layout();
      root.classList.toggle('bars', on);
    },
    /** Fade-to-black layer: opacity 0..1 over ms. */
    setFade(opacity, ms = 400) {
      if (!ensure()) return;
      fade.style.setProperty('--bmc-fade', `${Math.max(0, ms)}ms`);
      fade.style.transitionDuration = `${Math.max(0, ms)}ms`;
      fade.style.opacity = String(clamp01(opacity));
    },
    setSkipHint(on, keyLabel) {
      if (!ensure()) return;
      if (keyLabel) skip.firstChild.textContent = keyLabel;
      skip.classList.toggle('on', !!on);
    },
    showAct(info) {
      if (!ensure() || !info) return;
      actEl.textContent = '';
      const lab = el('div', 'bmc-act-label'); lab.textContent = info.label || '';
      const rule = el('div', 'bmc-act-rule');
      const ttl = el('div', 'bmc-act-title'); ttl.textContent = info.title || '';
      actEl.append(lab, rule, ttl);
      if (info.summary) { const s = el('div', 'bmc-act-summary'); s.textContent = info.summary; actEl.appendChild(s); }
      actEl.classList.remove('on');
      void actEl.offsetWidth; // restart transitions
      actEl.classList.add('on');
    },
    hideAct() { if (actEl) actEl.classList.remove('on'); },
    /**
     * Mission title card. info from describeMission(). opts {ingame, hold (s)}.
     * Lines type on, driven by api.update(dt) so the reveal follows game frames.
     */
    showTitle(info, opts = {}) {
      if (!ensure() || !info) return;
      clearTitleTimers();
      titleEl.textContent = '';
      titleEl.className = 'bmc-title' + (opts.ingame ? ' ingame' : '');
      const kick = el('div', 'bmc-kicker');
      if (info.number) { const b = el('b', ''); b.textContent = info.number; kick.appendChild(b); }
      if (info.number && (info.actTitle || opts.kicker)) kick.appendChild(el('i', ''));
      const kt = opts.kicker || info.actTitle;
      if (kt) { const s = el('span', ''); s.textContent = kt; kick.appendChild(s); }
      const name = el('div', 'bmc-name'); name.textContent = info.title;
      const rule = el('div', 'bmc-rule');
      const lines = el('div', 'bmc-lines');
      const lineEls = info.lines.map(() => { const l = el('div', 'bmc-line'); lines.appendChild(l); return l; });
      titleEl.append(kick, name, rule, lines);
      void titleEl.offsetWidth;
      titleEl.classList.add('on');
      title = { info, lineEls, t: 0, shown: info.lines.map(() => -1), hold: opts.hold ?? 7.5, out: false };
    },
    hideTitle(quick = false) {
      if (!titleEl || !title) return;
      titleEl.classList.toggle('quick', !!quick);
      titleEl.classList.remove('on');
      titleEl.classList.add('out');
      const t = title; title = null;
      // finish any half-typed line so the fade-out reads cleanly
      t.lineEls.forEach((l, i) => { if (t.shown[i] >= 0) renderLine(l, t.info.lines[i], Infinity, false); });
      titleTimers.push(setTimeout(() => { if (!title && titleEl) titleEl.textContent = ''; }, quick ? 400 : 1200));
    },
    get titleVisible() { return !!title; },
    /** Per-frame: typewriter reveal and automatic fade-out. */
    update(dt) {
      if (root) layout();
      if (!title) return;
      title.t += dt;
      const t = title.t;
      const CHAR = 0.034, START = 1.25, GAP = 0.32;
      let at = START;
      for (let i = 0; i < title.info.lines.length; i++) {
        const segs = title.info.lines[i];
        const total = segs.reduce((n, s) => n + s.text.length, 0);
        const n = t < at ? -1 : Math.min(total, Math.floor((t - at) / CHAR));
        if (n !== title.shown[i]) {
          title.shown[i] = n;
          if (n >= 0) renderLine(title.lineEls[i], segs, n, n < total);
        }
        at += total * CHAR + GAP;
      }
      if (t >= Math.max(title.hold, at + 2.2)) api.hideTitle(false);
    },
    /** Instantly clear everything (mission reload, teardown). */
    reset() {
      clearTitleTimers();
      title = null;
      if (!root) return;
      barsOn = false;
      root.classList.remove('bars');
      api.setFade(0, 0);
      skip.classList.remove('on');
      actEl.classList.remove('on');
      titleEl.className = 'bmc-title';
      titleEl.textContent = '';
    },
  };

  function renderLine(lineEl, segs, n, typing) {
    lineEl.textContent = '';
    let left = n;
    for (const s of segs) {
      if (left <= 0) break;
      const part = s.text.slice(0, left);
      left -= part.length;
      if (s.dim) { const sp = document.createElement('span'); sp.className = 'dim'; sp.textContent = part; lineEl.appendChild(sp); }
      else lineEl.appendChild(document.createTextNode(part));
    }
    lineEl.classList.toggle('typing', !!typing);
  }

  return api;
}

// ---------------------------------------------------------------- director
const PRELUDE = 5.6;           // act card on black before an act's first establishing shot
const SKIP_FADE = 0.3;         // fade to black when the player skips
const SKIP_GUARD = 0.6;        // ignore skip input for the first moments (stray clicks)
const SCENE_FADE_IN = 0.9;     // a scene opens from black
const SCENE_FADE_OUT = 0.5;    // and leaves through black, the dip starting under the last shot

/**
 * Orchestrates cinematics. cameraFx owns the first-person pose and hands it in each frame.
 * hooks: { firstPerson() -> {position, quaternion, fov} (current FP pose, effects included) }
 */
export function createCinematicDirector(ctx, hooks = {}) {
  const overlay = createCinematicOverlay(ctx);
  const queue = [];
  let cur = null;
  let titleShownFor = null;
  let pendingTitle = null;     // {delay} — in-game title card when a mission has no intro cinematic
  let finishing = false;
  const noise = [createNoise1D(Math.random()), createNoise1D(Math.random()), createNoise1D(Math.random())];
  let clock = 0;
  const pose = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), fov: 50, settle: 0 };
  const retFrom = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), fov: 50 };
  const tmpQ = new THREE.Quaternion(), tmpE = new THREE.Euler(0, 0, 0, 'YXZ');
  const b0 = new THREE.Vector3(), b1 = new THREE.Vector3(), b2 = new THREE.Vector3(), b3 = new THREE.Vector3(), fwd = new THREE.Vector3();
  const sway = new THREE.Vector3();
  const stage = createStage(ctx);

  // ---- depth of field (optional renderer feature; always handed back switched off)
  let dofOn = false, dofShot = null;
  function focusLens(shot, camPos) {
    const g = ctx.gfx;
    if (!g || typeof g.setDof !== 'function') return;
    if (!shot || !shot.dof) { clearDof(); return; }
    if (shot === dofShot) return;              // set once per shot: the renderer follows `target` by itself
    dofShot = shot;
    const target = shot.focusDist > 0 ? null : shot.focusPoint || null;
    const focus = clamp(shot.focusDist > 0 ? shot.focusDist : target ? camPos.distanceTo(target) : 30, 0.3, 400);
    try { g.setDof({ enabled: true, focus, target, aperture: shot.dof.aperture, maxBlur: shot.dof.maxBlur }); dofOn = true; } catch { /* optional */ }
  }
  function clearDof() {
    dofShot = null;
    if (!dofOn) return;
    dofOn = false;
    try { ctx.gfx?.setDof?.({ enabled: false, target: null }); } catch { /* optional */ }
  }

  const settings = () => ctx.state?.settings || {};
  // the first-person weapon is hidden for the whole run of (possibly chained) shots
  let vmHidden = false, vmPrev = true;
  const hideViewmodel = () => { if (!vmHidden && ctx.vm?.scene) { vmPrev = ctx.vm.scene.visible; ctx.vm.scene.visible = false; vmHidden = true; } };
  const showViewmodel = () => { if (vmHidden) { if (ctx.vm?.scene) ctx.vm.scene.visible = vmPrev !== false; vmHidden = false; } };
  const mode = () => ctx.state?.mode;

  // ---- skip input (DOM, attached only while a cinematic owns the 'cutscene' mode)
  let detachInput = null;
  function attachInput() {
    if (detachInput || typeof window === 'undefined' || ctx.headless) return;
    const onKey = (e) => {
      if (e.repeat) return;
      if (e.code === 'Space' || e.code === 'Escape' || e.code === 'Enter') { if (e.code === 'Space') e.preventDefault(); api.skip(); }
    };
    const onDown = (e) => { if (e.button === 0) api.skip(); };
    // Esc while pointer-locked is swallowed by the browser (it only releases the lock), so
    // treat losing the lock mid-shot as the same request.
    const onLock = () => { if (typeof document !== 'undefined' && !document.pointerLockElement && cur?.wasLocked) api.skip(); };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousedown', onDown, true);
    if (typeof document !== 'undefined') document.addEventListener('pointerlockchange', onLock);
    detachInput = () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousedown', onDown, true);
      if (typeof document !== 'undefined') document.removeEventListener('pointerlockchange', onLock);
      detachInput = null;
    };
  }

  function envFor(live, actors = []) {
    tmpE.setFromQuaternion(live.quaternion, 'YXZ');
    const p = ctx.state?.player;
    return {
      eye: live.position.clone(),
      yaw: p ? p.yaw : tmpE.y,
      pitch: p ? p.pitch : tmpE.x,
      // read the table directly: names may also be character ids, which must not log "missing marker"
      marker: (name) => (ctx.level?.markers ? ctx.level.markers[name] || null : ctx.services?.level?.marker?.(name) || null),
      actors,
      bounds: ctx.level?.bounds || null,
      clearance: ctx.world?.raycast ? (o, d, max) => {
        const r = ctx.world.raycast({ x: o.x, y: o.y, z: o.z }, { x: d.x, y: d.y, z: d.z }, max, { enemies: false, player: false });
        return r && r.hit ? r.distance : max;
      } : null,
    };
  }

  function start(entry) {
    const live = hooks.firstPerson();
    const spec = entry.spec;
    // a scene is a list of shots cut together, optionally with actors; a bare spec is one move
    const list = Array.isArray(spec.shots) ? spec.shots.filter((s) => s && typeof s === 'object') : [];
    const wantsActors = Array.isArray(spec.actors) && spec.actors.length > 0;
    const specs = list.length ? list : [spec];
    entry.isScene = list.length > 0 || wantsActors;
    stage.clear();
    if (wantsActors) stage.spawn(spec.actors, (typeof specs[0].marker === 'string' && ctx.level?.markers?.[specs[0].marker]) || null);
    const env = envFor(live, stage.actors);
    entry.shots = specs.map((s, i) => buildShot(list.length ? { ...s, partial: i < specs.length - 1 } : s, env));
    entry.total = entry.shots.reduce((n, s) => n + s.duration, 0);
    entry.idx = 0; entry.elapsed = 0; entry.age = 0;
    entry.shot = entry.shots[0];
    // a fly-in that lands in the player's eyes must not pass through a figure standing there
    if (entry.shot.endsAtEye) stage.removeNear(live.position, 2.2);
    entry.t = 0;
    entry.phase = 'shot';
    entry.skipped = false;
    entry.wasLocked = !!ctx.input?.pointerLocked;
    const m = mode();
    entry.ownsMode = m === 'playing' || m === 'cutscene';
    if (m === 'playing') ctx.services?.game?.setMode?.('cutscene');
    hideViewmodel();

    // titles: the first cinematic of a mission carries the mission card (and the act card)
    const mission = ctx.mission;
    entry.title = null; entry.act = null;
    const wantTitle = entry.spec.titleCard !== false && entry.ownsMode && mission && titleShownFor !== mission.id;
    if (wantTitle) {
      titleShownFor = mission.id;
      pendingTitle = null;
      entry.title = describeMission(ctx, mission);
      if (entry.spec.actCard !== false && isFirstOfAct(ctx.campaign, mission)) entry.act = describeAct(findAct(ctx.campaign, mission));
    }
    cur = entry;
    if (entry.act) { entry.phase = 'prelude'; overlay.setFade(1, 0); }
    else if (entry.isScene) overlay.setFade(1, 0);   // scenes open from black (lifted on the first frames)
    overlay.setBars(true);
    if (entry.ownsMode) attachInput();
    ctx.events?.emit('cinematic:start', { shot: entry.shot.kind, marker: specs[0].marker || spec.marker || null, shots: entry.shots.length });
    // last-resort watchdog: nothing may hold the player in a cutscene forever
    const total = (entry.act ? PRELUDE : 0) + entry.total + 6;
    entry.watchdog = typeof setTimeout !== 'undefined' ? setTimeout(() => { if (cur === entry) finish(false); }, (total + 20) * 1000) : null;
  }

  function finish(skipped) {
    const entry = cur;
    if (!entry) return;
    finishing = true;
    cur = null;
    if (entry.watchdog) clearTimeout(entry.watchdog);
    stage.clear();
    clearDof();
    const chained = queue.length > 0;
    if (detachInput && !chained) detachInput();
    overlay.setSkipHint(false);
    overlay.hideAct();
    if (!chained) overlay.setBars(false);
    // a skipped opener still gets its title card, typed over the start of gameplay
    if (skipped && entry.title && !entry.titleShown) overlay.showTitle(entry.title, { ingame: true });
    if (entry.blackOut) overlay.setFade(0, 650);
    else overlay.setFade(0, 400);
    if (!chained) showViewmodel();
    if (entry.ownsMode && !chained && mode() === 'cutscene') {
      ctx.services?.game?.setMode?.('playing');
      // Escape releases pointer lock in the browser; with no lock the player cannot look,
      // so drop them on the pause menu (its Resume re-locks with a real click).
      const inp = ctx.input;
      if (entry.wasLocked && inp && !inp.pointerLocked && !inp.dragLook && mode() === 'playing') ctx.services?.game?.pause?.();
    }
    finishing = false;
    ctx.events?.emit('cinematic:end', { shot: entry.shot?.kind || entry.spec.shot, skipped: !!skipped });
    try { entry.onDone?.(); } catch (err) { console.error('[cameraFx] cinematic onDone threw', err); }
    if (!cur && queue.length) {
      const next = queue.shift();
      try { start(next); } catch (err) { startFailed(next, err); }
    }
  }

  /** A scene could not be built: leave nothing behind and give control back. */
  function startFailed(entry, err) {
    console.error('[cameraFx] could not start cinematic', err);
    const mine = cur === entry;
    abort(true);                 // clears the stage, the overlay, skip input and anything queued
    if (!mine) { try { entry.onDone?.(); } catch { /* reported by the caller */ } }
    if (mode() === 'cutscene') ctx.services?.game?.setMode?.('playing');
  }

  /** Hard cut to shot i of the current scene. */
  function cutTo(entry, i) {
    entry.idx = clamp(i, 0, entry.shots.length - 1);
    entry.shot = entry.shots[entry.idx];
    entry.elapsed = 0;
    for (let j = 0; j < entry.idx; j++) entry.elapsed += entry.shots[j].duration;
    entry.t = 0;
    if (entry.shot.endsAtEye) stage.removeNear(hooks.firstPerson().position, 2.2);
  }

  /** End the current shot; if another was queued, render its first frame right away (no pop). */
  function done(skipped, camera, live) {
    finish(skipped);
    return cur ? api.frame(0, camera) : api.applyLive(camera, live);
  }

  /** Abort without ceremony (mission reload / checkpoint restore / external mode change). */
  function abort(callDone) {
    const entry = cur;
    if (entry) {
      cur = null;
      if (entry.watchdog) clearTimeout(entry.watchdog);
    }
    showViewmodel();
    stage.clear();
    clearDof();
    const pending = queue.splice(0);
    if (detachInput) detachInput();
    overlay.setBars(false);
    overlay.setSkipHint(false);
    overlay.hideAct();
    overlay.setFade(0, 250);
    if (entry) ctx.events?.emit('cinematic:end', { shot: entry.shot?.kind || entry.spec.shot, aborted: true });
    if (callDone) {
      for (const e of [entry, ...pending]) { if (!e) continue; try { e.onDone?.(); } catch (err) { console.error('[cameraFx] cinematic onDone threw', err); } }
    }
  }

  /** Operator breathing: a slow wander of the aim and a centimetre or two of sway. */
  function handheld(p, amount) {
    if (!(amount > 0)) return;
    const t = clock * 0.55;
    tmpE.set(noise[0](t) * 0.0032 * amount, noise[1](t + 31.7) * 0.0042 * amount, noise[2](t * 0.8 + 77.1) * 0.0026 * amount, 'YXZ');
    p.quaternion.multiply(tmpQ.setFromEuler(tmpE));
    sway.set(noise[1](t * 0.7 + 12.3), noise[0](t * 0.6 + 55.1), 0).multiplyScalar(0.011 * amount).applyQuaternion(p.quaternion);
    p.position.add(sway);
  }

  function cubicBezier(t, p0, p1, p2, p3, out) {
    const it = 1 - t;
    return out.copy(p0).multiplyScalar(it * it * it)
      .addScaledVector(p1, 3 * it * it * t)
      .addScaledVector(p2, 3 * it * t * t)
      .addScaledVector(p3, t * t * t);
  }

  const api = {
    overlay,
    get active() { return !!cur; },
    /** shot/t/duration describe the shot on screen; index/count/sceneT/sceneDuration the whole scene. */
    get current() {
      if (!cur) return null;
      return {
        shot: cur.shot.kind, phase: cur.phase, t: cur.t, duration: cur.shot.duration,
        index: cur.idx, count: cur.shots.length, sceneT: cur.elapsed + (cur.phase === 'prelude' ? 0 : cur.t), sceneDuration: cur.total,
        actors: stage.actors.length,
      };
    },

    play(spec = {}, onDone) {
      const entry = { spec: { ...spec }, onDone: typeof onDone === 'function' ? onDone : null };
      if (cur) { queue.push(entry); return; }
      try { start(entry); } catch (err) { startFailed(entry, err); }
    },

    skip() {
      if (!cur || !cur.ownsMode || mode() === 'paused') return;
      if (cur.phase === 'skipping' || (cur.age ?? cur.t) < SKIP_GUARD) return;
      cur.phase = 'skipping';
      cur.skipT = 0;
      cur.skipped = true;
      cur.blackOut = true;
      overlay.setFade(1, SKIP_FADE * 1000);
      overlay.hideAct();
      overlay.setSkipHint(false);
    },

    abort,

    /** Debug / tools: jump to `seconds` into the running scene (the act card is dropped). */
    seek(seconds) {
      const e = cur;
      if (!e || (e.phase !== 'shot' && e.phase !== 'prelude')) return false;
      if (e.phase === 'prelude') { e.phase = 'shot'; e.actShown = e.actHidden = true; overlay.hideAct(); }
      e.lifted = true; e.fadingOut = false;
      overlay.setFade(0, 0);
      let t = clamp(Number(seconds) || 0, 0, Math.max(0, e.total - 0.05)), i = 0;
      while (i < e.shots.length - 1 && t >= e.shots[i].duration) { t -= e.shots[i].duration; i++; }
      cutTo(e, i);
      e.t = t;
      return true;
    },

    /** Called by cameraFx each frame with the FP pose. Returns true when it drove the camera. */
    frame(dt, camera, realDt = dt) {
      const real = clamp(Number(realDt) || 0, 0, 1);   // unclamped frame time: skipping must not crawl at low frame rates
      clock += dt;
      overlay.update(mode() === 'paused' ? 0 : dt);
      // in-game title card for missions that open without a cinematic
      if (pendingTitle && !cur && mode() === 'playing' && ctx.mission) {
        pendingTitle.delay -= dt;
        if (pendingTitle.delay <= 0) {
          pendingTitle = null;
          if (titleShownFor !== ctx.mission.id) {
            titleShownFor = ctx.mission.id;
            const info = describeMission(ctx, ctx.mission);
            const act = isFirstOfAct(ctx.campaign, ctx.mission) ? describeAct(findAct(ctx.campaign, ctx.mission)) : null;
            overlay.showTitle(info, { ingame: true, kicker: act ? [act.label, act.title].filter(Boolean).join('  ·  ') : undefined });
          }
        }
      }
      if (!cur) return false;
      const entry = cur;
      const live = hooks.firstPerson();
      // scenes are timed in real seconds (up to 1/4 s per frame) so slow machines don't stretch them
      const step = mode() === 'paused' ? 0 : Math.min(dt, 0.25);
      entry.t += step;
      entry.age = (entry.age || 0) + (mode() === 'paused' ? 0 : Math.max(step, real));
      try {
        stage.update(step, clock);
        const reduce = !!settings().reduceMotion;
        let settle = 0;
        if (entry.phase === 'prelude') {
          const t = entry.t;
          if (!entry.actShown && t >= 0.35) { entry.actShown = true; overlay.showAct(entry.act); }
          if (!entry.actHidden && t >= PRELUDE - 1.2) { entry.actHidden = true; overlay.hideAct(); }
          if (!entry.hinted && entry.ownsMode && t >= 1.2) { entry.hinted = true; overlay.setSkipHint(true); }
          if (!entry.lifted && t >= PRELUDE - 0.4) { entry.lifted = true; overlay.setFade(0, 1700); }
          entry.shot.sample(0, live, pose);
          if (t >= PRELUDE) { entry.phase = 'shot'; entry.t = 0; }
        } else if (entry.phase === 'shot') {
          // hard cuts; the overshoot carries into the next shot so the scene keeps its length
          while (entry.idx < entry.shots.length - 1 && entry.t >= entry.shot.duration) {
            const over = entry.t - entry.shot.duration;
            cutTo(entry, entry.idx + 1);
            entry.t = over;
          }
          const t = entry.t, dur = entry.shot.duration;
          const last = entry.idx === entry.shots.length - 1;
          const sceneT = entry.elapsed + t;
          pose.drift = 1;
          entry.shot.sample(Math.min(t, dur), live, pose);
          settle = pose.settle || 0;
          if (entry.isScene && !entry.lifted && sceneT >= 0.12) { entry.lifted = true; overlay.setFade(0, SCENE_FADE_IN * 1000); }
          if (entry.title && !entry.titleShown && sceneT >= 0.6) { entry.titleShown = true; overlay.showTitle(entry.title, {}); }
          if (entry.ownsMode && !entry.hinted && sceneT >= 1.0 && sceneT < entry.total - 1.2) { entry.hinted = true; overlay.setSkipHint(true); }
          if (last && entry.shot.endsAtEye && t >= dur - 1.0 && !queue.length) { overlay.setBars(false); overlay.setSkipHint(false); }
          // a scene leaves through black; the dip starts while the camera is still moving
          const viaBlack = entry.isScene && last && !entry.shot.endsAtEye;
          if (viaBlack && !entry.fadingOut && t >= dur - SCENE_FADE_OUT) { entry.fadingOut = true; overlay.setFade(1, SCENE_FADE_OUT * 1000 - 60); overlay.setSkipHint(false); }
          focusLens(entry.shot, pose.position);
          if (t >= dur) {
            if (entry.shot.endsAtEye || queue.length) { return done(false, camera, live); }
            if (viaBlack) { entry.blackOut = true; return done(false, camera, live); }
            clearDof();
            // hand back to first person: fly home if close, dip to black if far
            retFrom.position.copy(pose.position); retFrom.quaternion.copy(pose.quaternion); retFrom.fov = pose.fov;
            const dist = retFrom.position.distanceTo(live.position);
            overlay.setBars(false); overlay.setSkipHint(false);
            if (dist > 38 || entry.spec.returnCut) {
              entry.phase = 'cut'; entry.cutT = 0; entry.blackOut = true;
              overlay.setFade(1, 350);
            } else {
              entry.phase = 'return'; entry.retT = 0;
              entry.retDur = clamp(0.9 + dist / 30, 1.0, 2.2);
            }
          }
        } else if (entry.phase === 'return') {
          entry.retT += step;
          const u = ease.smoother(clamp01(entry.retT / entry.retDur));
          const dist = retFrom.position.distanceTo(live.position);
          fwd.set(0, 0, -1).applyQuaternion(live.quaternion); fwd.y = 0; fwd.normalize();
          b0.copy(retFrom.position);
          b1.copy(retFrom.position).lerp(live.position, 0.3).addScaledVector(UP, Math.min(dist * 0.1, 4));
          b3.copy(live.position);
          b2.copy(live.position).addScaledVector(fwd, -Math.min(dist * 0.22, 5)).addScaledVector(UP, Math.min(dist * 0.05, 1.5));
          cubicBezier(u, b0, b1, b2, b3, pose.position);
          pose.quaternion.copy(retFrom.quaternion).slerp(live.quaternion, sstep(0.15, 1, u));
          pose.fov = THREE.MathUtils.lerp(retFrom.fov, live.fov, sstep(0.1, 1, u));
          settle = u;
          if (entry.retT >= entry.retDur) { return done(false, camera, live); }
        } else if (entry.phase === 'cut') {
          entry.cutT += step;
          pose.position.copy(retFrom.position); pose.quaternion.copy(retFrom.quaternion); pose.fov = retFrom.fov;
          if (entry.cutT >= 0.38) { return done(false, camera, live); }
        } else if (entry.phase === 'skipping') {
          entry.skipT += Math.max(dt, real); // real time even if something paused the game
          if (entry.skipT >= SKIP_FADE + 0.05) { return done(true, camera, live); }
          // hold the last pose under the fade
        }
        if (entry.phase !== 'skipping') {
          if (!reduce) handheld(pose, (pose.drift ?? 1) * (1 - settle));
          camera.position.copy(pose.position);
          camera.quaternion.copy(pose.quaternion);
          api.setFov(camera, pose.fov);
        }
        return true;
      } catch (err) {
        console.error('[cameraFx] cinematic failed; returning control', err);
        abort(true);
        if (mode() === 'cutscene') ctx.services?.game?.setMode?.('playing');
        return api.applyLive(camera, live);
      }
    },

    applyLive(camera, live) {
      camera.position.copy(live.position);
      camera.quaternion.copy(live.quaternion);
      api.setFov(camera, live.fov);
      return true;
    },

    setFov(camera, fov) {
      if (Number.isFinite(fov) && Math.abs(camera.fov - fov) > 1e-3) { camera.fov = fov; camera.updateProjectionMatrix(); }
    },

    /** Mission (re)loaded: drop everything, titles become eligible again. */
    onMissionLoad() {
      abort(false);
      overlay.reset();
      titleShownFor = null;
      pendingTitle = null;
    },
    onCheckpointRestore() { abort(false); overlay.setBars(false); },

    /** mission:start — schedule an in-game title card if the mission opens without a cinematic. */
    onMissionStart() {
      const m = ctx.mission;
      if (!m || titleShownFor === m.id) return;
      const acts = [...(m.intro || []), ...(m.steps?.[0]?.onStart || [])];
      const hasCine = acts.some((a) => a && a.type === 'cinematic');
      pendingTitle = hasCine ? { delay: 10 } : { delay: 1.1 }; // safety net if an intro cinematic never arrives
    },

    /** Someone else moved the game out of 'cutscene' mid-shot. */
    onModeChanged(e) {
      if (!cur || finishing || !e) return;
      if (e.from === 'cutscene' && e.to !== 'paused' && e.to !== 'cutscene') abort(true);
    },

    /** Show the mission card on demand (debug / menus). */
    showMissionTitle(mission = ctx.mission, opts = {}) {
      if (!mission) return;
      overlay.showTitle(describeMission(ctx, mission), { ingame: opts.ingame !== false, ...opts });
    },

    dispose() { abort(false); if (overlay.element?.parentNode) overlay.element.parentNode.removeChild(overlay.element); },
  };
  return api;
}
