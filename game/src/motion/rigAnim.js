// Procedural soldier animation (M2). Pure maths on the bone hierarchy built by soldierRig.js.
// Layers, blended by weights every frame: idle (breathing, weight shift, look-around),
// gait (walk/run/strafe with planted feet via two-bone leg IK), weapon handling (low ready,
// port arms, aim, reload, recoil) driven by two-bone arm IK onto the gun's hand anchors,
// crouch/kneel, hit flinch, turn-in-place footwork and keyed deaths that land on the ground.
// Conventions: root space = feet origin, -Z forward, +Y up. Limb bones hang along -Y.
// Bone local +X rotation = flexion forward (arms/thighs), knee flexion = -X on the shin.
import * as THREE from 'three';

const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const damp = (a, b, rate, dt) => a + (b - a) * (1 - Math.exp(-rate * dt));
const smooth = (t) => t * t * (3 - 2 * t);
const wrapAngle = (a) => { a = (a + Math.PI) % TAU; if (a < 0) a += TAU; return a - Math.PI; };
const fract = (x) => x - Math.floor(x);

// scratch objects (module-level, never exported)
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3();
const _vS = new THREE.Vector3(), _vT = new THREE.Vector3(), _vP = new THREE.Vector3(), _vE = new THREE.Vector3();
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion(), _qInv = new THREE.Quaternion();
const _qUpper = new THREE.Quaternion(), _qLower = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _e = new THREE.Euler();
const _gunPos = new THREE.Vector3(), _gunQ = new THREE.Quaternion();
const _xAxis = new THREE.Vector3(), _yAxis = new THREE.Vector3(), _zAxis = new THREE.Vector3();

/** Fire interval per weapon (seconds) for anim.firing-driven recoil when no weapon:fired events arrive. */
const FIRE_INTERVAL = { rifle: 0.1, smg: 0.075, lmg: 0.085, shotgun: 0.85, sniper: 1.5, pistol: 0.3 };
const KICK_SCALE = { rifle: 1, smg: 0.75, lmg: 1.1, shotgun: 1.8, sniper: 2.0, pistol: 0.8 };
const RELOAD_TIME = { rifle: 2.4, smg: 2.1, lmg: 4.5, shotgun: 3.2, sniper: 3.0, pistol: 1.7 };

export function eulerQ(x, y, z, order = 'XYZ', out = new THREE.Quaternion()) {
  _e.set(x, y, z, order);
  return out.setFromEuler(_e);
}

/**
 * Analytic two-bone IK in the parent space of the upper bone.
 * Upper bone rest direction is -Y. Writes upper (parent space) and lower (upper-local) quaternions.
 * @param {number} sign +1 for legs (hinge +X when the pole is forward), -1 for arms (pole behind)
 */
export function solveTwoBone(S, T, pole, a, b, sign, outUpper, outLowerLocal) {
  _v1.subVectors(T, S);
  let d = _v1.length();
  if (d < 1e-5) { _v1.set(0, -1, 0); d = 1e-5; } else _v1.multiplyScalar(1 / d);
  d = clamp(d, Math.abs(a - b) + 1e-3, a + b - 1e-4);
  // pole component perpendicular to the reach direction
  _v2.copy(pole).addScaledVector(_v1, -pole.dot(_v1));
  if (_v2.lengthSq() < 1e-8) _v2.set(0, 0, -1).addScaledVector(_v1, -_v1.z);
  _v2.normalize();
  const cosA = clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1);
  const sinA = Math.sqrt(1 - cosA * cosA);
  _vE.copy(S).addScaledVector(_v1, a * cosA).addScaledVector(_v2, a * sinA); // elbow / knee
  _v3.copy(S).addScaledVector(_v1, d); // reachable end
  _xAxis.crossVectors(_v1, _v2).multiplyScalar(sign).normalize(); // hinge
  // upper
  _yAxis.subVectors(S, _vE).normalize();
  _zAxis.crossVectors(_xAxis, _yAxis);
  _m.makeBasis(_xAxis, _yAxis, _zAxis);
  outUpper.setFromRotationMatrix(_m);
  // lower (parent space) then to upper-local
  _yAxis.subVectors(_vE, _v3).normalize();
  _zAxis.crossVectors(_xAxis, _yAxis);
  _m.makeBasis(_xAxis, _yAxis, _zAxis);
  _q3.setFromRotationMatrix(_m);
  outLowerLocal.copy(outUpper).invert().multiply(_q3);
  return _q3; // lower in parent space (scratch; copy if needed)
}

export function createAnimState(seed = 1) {
  const r = (n) => fract(Math.sin(seed * 12.9898 + n * 78.233) * 43758.5453);
  return {
    seed, t: r(1) * 100, phase: r(2), speed: 0, moveX: 0, moveZ: -1, gaitW: 0, runW: 0,
    aimW: 0, crouchW: 0, relaxW: 1, reloadW: 0, reloadT: 0, reloading: false,
    kick: 0, kickVel: 0, fireTimer: 0, lastEventShot: -10,
    flinch: 0, flinchVel: 0, flinchX: 0, flinchZ: 1, lastHitTick: -1,
    lookYaw: 0, lookPitch: 0, lookTargetYaw: 0, lookTimer: 1 + r(3) * 3,
    plantYaw: null, stepT: -1, stepFrom: 0,
    lastPos: null, deathStart: -1, deathKind: null, deathT: 0, snapshot: null, mirror: r(4) > 0.5,
    gunDropped: false, lodAcc: 0, shift: r(5) * TAU, breath: r(6) * TAU,
  };
}

export function resetAnimState(st) {
  Object.assign(st, createAnimState(st.seed));
}

// ------------------------------------------------------------------ death key poses
// hipsPos in root space; eulers are bone-local (hips uses 'YXZ').
const DEATH = {
  forward: [
    { hipsPos: [0, 0.55, -0.12], hips: [-0.35, 0.1, 0], spine: [-0.35, 0, 0.05], chest: [-0.25, 0, 0], neck: [-0.2, 0, 0], head: [-0.25, 0.2, 0],
      uaL: [0.3, 0, -0.15], uaR: [0.5, 0, 0.15], faL: [0.6, 0, 0], faR: [0.9, 0, 0], hL: [0.2, 0, 0], hR: [0.2, 0, 0],
      thL: [0.85, 0, -0.05], shL: [-1.9, 0, 0], thR: [0.7, 0, 0.08], shR: [-1.6, 0, 0], ftL: [0.5, 0, 0], ftR: [0.4, 0, 0] },
    { hipsPos: [0, 0.16, -0.62], hips: [-1.48, 0.15, 0.08], spine: [0.05, 0, 0.1], chest: [0.06, 0.05, 0], neck: [0.15, 0.2, 0], head: [0.1, 1.05, 0],
      uaL: [-0.25, 0, -0.55], uaR: [2.4, 0, 0.5], faL: [0.25, 0, 0], faR: [0.3, 0, 0], hL: [0.3, 0, 0], hR: [-0.2, 0, 0],
      thL: [0.02, 0, -0.15], shL: [-0.2, 0, 0], thR: [0.12, 0, 0.55], shR: [-0.45, 0, 0], ftL: [-1.2, 0, 0], ftR: [-0.9, 0, 0] },
  ],
  back: [
    { hipsPos: [0, 0.78, 0.22], hips: [0.25, -0.1, 0], spine: [0.2, 0, 0], chest: [0.15, 0, 0], neck: [0.2, 0, 0], head: [0.3, 0, 0],
      uaL: [0.6, 0, -0.6], uaR: [0.3, 0, 0.7], faL: [0.8, 0, 0], faR: [0.6, 0, 0], hL: [0, 0, 0], hR: [0, 0, 0],
      thL: [0.55, 0, -0.05], shL: [-0.9, 0, 0], thR: [0.1, 0, 0.05], shR: [-0.4, 0, 0], ftL: [0.2, 0, 0], ftR: [0, 0, 0] },
    { hipsPos: [0, 0.19, 0.55], hips: [1.5, -0.15, -0.05], spine: [-0.15, 0, 0], chest: [-0.1, 0, 0], neck: [-0.1, 0, 0], head: [-0.05, -0.7, 0],
      uaL: [-0.2, 0, -1.2], uaR: [0.6, 0, 1.0], faL: [0.6, 0, 0], faR: [1.3, 0, 0], hL: [0.2, 0, 0], hR: [0.4, 0, 0],
      thL: [-0.1, 0, -0.12], shL: [-0.15, 0, 0], thR: [0.25, 0, 0.2], shR: [-0.7, 0, 0], ftL: [-0.6, 0, 0.1], ftR: [-0.4, 0, -0.2] },
  ],
  spin: [
    { hipsPos: [0.1, 0.65, 0.05], hips: [-0.2, 1.6, 0.2], spine: [0, 0, 0.2], chest: [-0.1, 0, 0], neck: [0, 0, 0], head: [-0.2, 0.3, 0],
      uaL: [0.2, 0, -0.9], uaR: [0.6, 0, 0.4], faL: [0.5, 0, 0], faR: [0.9, 0, 0], hL: [0, 0, 0], hR: [0, 0, 0],
      thL: [0.6, 0, -0.1], shL: [-1.1, 0, 0], thR: [0.2, 0, 0.1], shR: [-0.5, 0, 0], ftL: [0.3, 0, 0], ftR: [0, 0, 0] },
    { hipsPos: [0.35, 0.23, 0.2], hips: [-0.15, 2.8, 1.45], spine: [0, 0, 0.1], chest: [-0.2, 0, 0], neck: [0, 0, -0.3], head: [0, 0.2, -0.35],
      uaL: [1.4, 0, 0.3], uaR: [0.8, 0, 0.3], faL: [1.0, 0, 0], faR: [0.6, 0, 0], hL: [0.3, 0, 0], hR: [0.2, 0, 0],
      thL: [0.9, 0, 0.12], shL: [-1.4, 0, 0], thR: [0.3, 0, 0.05], shR: [-0.4, 0, 0], ftL: [-0.3, 0, 0], ftR: [-0.5, 0, 0] },
  ],
};
const BONE_KEYS = ['hips', 'spine', 'chest', 'neck', 'head', 'uaL', 'uaR', 'faL', 'faR', 'hL', 'hR', 'thL', 'thR', 'shL', 'shR', 'ftL', 'ftR'];
const MIRROR = { uaL: 'uaR', uaR: 'uaL', faL: 'faR', faR: 'faL', hL: 'hR', hR: 'hL', thL: 'thR', thR: 'thL', shL: 'shR', shR: 'shL', ftL: 'ftR', ftR: 'ftL' };
const DEATH_Q = new Map(); // kind|mirror -> [ {key: Quaternion, hipsPos: Vector3} x2 ]

function deathKeys(kind, mirror) {
  const k = `${kind}|${mirror ? 1 : 0}`;
  if (DEATH_Q.has(k)) return DEATH_Q.get(k);
  const keys = DEATH[kind].map((pose) => {
    const out = { hipsPos: new THREE.Vector3(...pose.hipsPos), q: {} };
    if (mirror) out.hipsPos.x *= -1;
    for (const name of BONE_KEYS) {
      const src = mirror && MIRROR[name] ? MIRROR[name] : name;
      const [x, y, z] = pose[src];
      out.q[name] = eulerQ(x, mirror ? -y : y, mirror ? -z : z, name === 'hips' ? 'YXZ' : 'XYZ');
    }
    return out;
  });
  DEATH_Q.set(k, keys);
  return keys;
}

/** Pick a death animation from the AI's deathKind and the last hit direction (local). */
export function resolveDeathKind(kind, st) {
  const k = String(kind || 'normal').toLowerCase();
  if (k.includes('spin') || k.includes('twist')) return 'spin';
  if (k.includes('forward') || k.includes('crumple') || k.includes('front') || k.includes('slump')) return 'forward';
  if (k.includes('back') || k.includes('blast') || k.includes('explos') || k.includes('head')) return 'back';
  // 'normal' / unknown: hit pushing backward -> fall back; pushed forward -> crumple; else seeded
  if (st.flinchZ > 0.45) return 'back';
  if (st.flinchZ < -0.45) return 'forward';
  const r = fract(st.seed * 0.618034);
  return r < 0.45 ? 'forward' : r < 0.8 ? 'back' : 'spin';
}

// ------------------------------------------------------------------ main entry
/**
 * Animate one soldier rig.
 * @param rig   object from createSoldierRig (bones, dims, gun info)
 * @param st    anim state from createAnimState
 * @param dt    frame delta (s)
 * @param e     enemy state (contract §State enemies)
 * @param info  { tick, lod: 0|1|2, targetYaw, rigYaw, shots: n weapon:fired events since last frame }
 */
export function animateRig(rig, st, dt, e, info) {
  const B = rig.bones;
  const anim = e.anim || {};
  st.t += dt;

  if (e.alive === false) { animateDeath(rig, st, dt, e, info); return; }
  if (st.deathStart >= 0) restoreAlive(rig, st);

  // ---------------- inputs and weights
  const lowLod = info.lod >= 1;
  const speed = st.speed;
  const weaponId = rig.weaponId;
  const pistol = rig.pistol;
  const alert = clamp(e.alert ?? 0, 0, 1);
  const combat = e.state === 'combat' || e.state === 'cover' || e.state === 'flank' || e.state === 'alert' || e.state === 'search';
  const aiming = !!anim.aiming || !!anim.firing;
  st.aimW = damp(st.aimW, aiming ? 1 : 0, aiming ? 9 : 5, dt);
  const gaitTarget = clamp(speed / 0.5, 0, 1);
  st.gaitW = damp(st.gaitW, gaitTarget, 8, dt);
  st.runW = damp(st.runW, clamp((speed - 2.4) / 1.4, 0, 1), 5, dt);
  st.crouchW = damp(st.crouchW, e.stance === 'crouch' || e.stance === 'prone' ? 1 : 0, 6, dt);
  st.relaxW = damp(st.relaxW, !combat && alert < 0.35 && !aiming ? 1 : 0, 3, dt);
  // reload progress
  if (anim.reloading && !st.reloading) { st.reloading = true; st.reloadT = 0; }
  if (!anim.reloading) st.reloading = false;
  if (st.reloading) st.reloadT += dt / (RELOAD_TIME[weaponId] || 2.4);
  st.reloadW = damp(st.reloadW, st.reloading ? 1 : 0, 8, dt);
  const reloadP = clamp(st.reloadT, 0, 0.98);

  // recoil: event-driven shots, else fire-flag pulses
  const kickScale = KICK_SCALE[weaponId] ?? 1;
  if (info.shots > 0) { st.kickVel += 9 * kickScale; st.lastEventShot = st.t; }
  else if (anim.firing && st.t - st.lastEventShot > 0.6) {
    st.fireTimer -= dt;
    if (st.fireTimer <= 0) { st.fireTimer = (FIRE_INTERVAL[weaponId] || 0.1) * (0.85 + 0.3 * fract(st.t * 7.13)); st.kickVel += 9 * kickScale; }
  } else st.fireTimer = 0;
  // critically-damped-ish spring
  st.kickVel += (-st.kick * 420 - st.kickVel * 32) * dt;
  st.kick = clamp(st.kick + st.kickVel * dt, -0.5, 2.5);
  // hit flinch
  if ((anim.hitTick ?? -1) >= 0 && anim.hitTick !== st.lastHitTick) {
    if (st.lastHitTick !== -1 || info.tick - anim.hitTick < 30) {
      setHitDir(st, anim.hitDir, info.rigYaw);
      st.flinchVel += 14;
    }
    st.lastHitTick = anim.hitTick;
  }
  st.flinchVel += (-st.flinch * 160 - st.flinchVel * 15) * dt;
  st.flinch = clamp(st.flinch + st.flinchVel * dt, -0.6, 1.5);

  // look-around while relaxed
  st.lookTimer -= dt;
  if (st.lookTimer <= 0) {
    const r = fract(Math.sin(st.t * 3.1 + st.seed) * 9871.3);
    st.lookTimer = 2 + r * 4;
    st.lookTargetYaw = (r - 0.5) * 1.3 * (1 - alert * 0.7);
  }
  const lookAmt = (1 - st.aimW) * (1 - st.gaitW * 0.6);
  st.lookYaw = damp(st.lookYaw, st.lookTargetYaw * lookAmt, 2.5, dt);
  const aimPitch = clamp(e.aimPitch ?? 0, -1.1, 1.1);
  const yawErr = clamp(wrapAngle((info.targetYaw ?? 0) - (info.rigYaw ?? 0)), -0.6, 0.6);

  // ---------------- gait phase
  const gw = st.gaitW, rw = st.runW, cw = st.crouchW;
  const cycle = lerp(1.38, 2.6, rw) * lerp(1, 0.78, cw);
  if (speed > 0.02) st.phase = fract(st.phase + (speed * dt) / cycle);
  const ph = st.phase;
  const duty = lerp(0.62, 0.38, rw);
  const lift = lerp(0.1, 0.19, rw) * lerp(1, 0.75, cw);

  // ---------------- hips
  const D = rig.dims;
  const breathe = Math.sin(st.t * TAU / 3.8 + st.breath);
  const shiftS = Math.sin(st.t * TAU / 7.5 + st.shift) * (1 - gw);
  const bob = gw * (lerp(0.028, 0.05, rw) * Math.cos(ph * TAU * 2) - lerp(0.01, 0.07, rw));
  const sway = gw * lerp(0.022, 0.012, rw) * Math.sin(ph * TAU);
  const kneel = cw * (1 - gw);
  const hipsY = D.hipY - 0.03 * (1 - gw) - cw * lerp(0.36, 0.28, gw) + bob + 0.006 * breathe;
  const hipsX = sway + shiftS * 0.028 * (1 - cw) + st.flinch * st.flinchX * 0.03;
  const hipsZ = st.flinch * st.flinchZ * 0.03 + kneel * 0.04;
  B.hips.position.set(hipsX, hipsY, hipsZ);
  const lean = gw * lerp(0.05, 0.2, rw) * Math.max(0, -st.moveZ) + cw * 0.22;
  const hipTwist = gw * lerp(0.1, 0.16, rw) * Math.sin(ph * TAU) * (1 - st.aimW * 0.5) - st.aimW * 0.22;
  const hipRoll = -sway * 2.2 - shiftS * 0.04;
  B.hips.quaternion.copy(eulerQ(-lean * 0.5, hipTwist, hipRoll, 'YXZ', _q1));

  // ---------------- spine / chest / head
  const spineX = -lean * 0.4 + 0.012 * breathe + st.flinch * st.flinchZ * 0.18;
  const spineZ = -hipRoll * 0.6 - st.flinch * st.flinchX * 0.18;
  const spineY = -hipTwist * 0.5 + yawErr * 0.35;
  B.spine.quaternion.copy(eulerQ(spineX, spineY, spineZ, 'XYZ', _q1));
  const leanBefore = -lean * 0.5 + spineX;
  const idleChestX = -lean * 0.15 + 0.018 * breathe - st.relaxW * 0.03;
  const chestX = lerp(idleChestX, aimPitch - leanBefore, st.aimW) - 0.04 * st.kick + st.flinch * st.flinchZ * 0.12;
  const chestY = -hipTwist * 0.5 + yawErr * 0.45 + st.aimW * 0.0 - st.reloadW * 0.12;
  B.chest.quaternion.copy(eulerQ(chestX, chestY, -spineZ * 0.3, 'XYZ', _q1));
  const headPitch = (1 - st.aimW) * (aimPitch * 0.55 + (lean + cw * 0.22) * 0.6) - st.aimW * 0.1 - st.reloadW * 0.35 + st.flinch * st.flinchZ * 0.3;
  const headYaw = st.lookYaw + yawErr * 0.3 + st.aimW * 0.06 + st.reloadW * 0.25;
  B.neck.quaternion.copy(eulerQ(headPitch * 0.4, headYaw * 0.4, 0, 'XYZ', _q1));
  B.head.quaternion.copy(eulerQ(headPitch * 0.6, headYaw * 0.6, -st.aimW * 0.14 - st.flinch * st.flinchX * 0.2, 'XYZ', _q1));

  // ---------------- legs
  legIK(rig, st, dt, info, { gw, rw, cw, kneel, ph, duty, cycle, lift });

  // ---------------- weapon + arms
  if (!st.gunDropped) gunAndArms(rig, st, dt, e, { pistol, reloadP, relaxW: st.relaxW, aimW: st.aimW, runW: rw * gw, gw, ph, lowLod, breathe });
}

function setHitDir(st, hitDir, rigYaw) {
  if (!hitDir || !Number.isFinite(hitDir.x)) { st.flinchX = 0; st.flinchZ = 1; return; }
  // world -> root local (rotate by -yaw)
  const c = Math.cos(-rigYaw), s = Math.sin(-rigYaw);
  let x = hitDir.x * c + hitDir.z * s, z = -hitDir.x * s + hitDir.z * c;
  const l = Math.hypot(x, z) || 1; x /= l; z /= l;
  st.flinchX = x; st.flinchZ = z;
}

// ------------------------------------------------------------------ legs
const _footT = [new THREE.Vector3(), new THREE.Vector3()];
const _footQ = [new THREE.Quaternion(), new THREE.Quaternion()];
function legIK(rig, st, dt, info, p) {
  const B = rig.bones, D = rig.dims;
  const { gw, rw, cw, kneel, ph, duty, cycle, lift } = p;
  const rigYaw = info.rigYaw ?? 0;
  // turn-in-place: feet stay planted in world while the body turns, then step to catch up
  if (st.plantYaw === null || gw > 0.25 || info.lod >= 2) { st.plantYaw = rigYaw; st.stepT = -1; }
  let diff = wrapAngle(st.plantYaw - rigYaw);
  if (st.stepT < 0 && Math.abs(diff) > 0.42) { st.stepT = 0; st.stepFrom = diff; }
  let stepL = 0, stepR = 0, offL = diff, offR = diff;
  if (st.stepT >= 0) {
    st.stepT += dt / 0.42;
    const lead = st.stepFrom > 0 ? 0 : 1; // lead with the foot on the turning side
    const sub = (t0) => clamp((st.stepT - t0) / 0.6, 0, 1);
    const sA = sub(0), sB = sub(0.4);
    const a = lead === 0 ? sA : sB, b = lead === 0 ? sB : sA;
    offL = st.stepFrom * (1 - smooth(a)); offR = st.stepFrom * (1 - smooth(b));
    stepL = Math.sin(Math.PI * a) * 0.07; stepR = Math.sin(Math.PI * b) * 0.07;
    if (st.stepT >= 1.4) { st.plantYaw = rigYaw; st.stepT = -1; offL = offR = 0; }
  }
  const aimW = st.aimW;
  for (let i = 0; i < 2; i++) {
    const side = i === 0 ? -1 : 1;
    // idle stance (bladed when aiming, kneeling when crouched still)
    let ix = side * lerp(0.115, 0.14, aimW), iz = i === 0 ? lerp(-0.03, -0.16, aimW) : lerp(0.05, 0.13, aimW);
    let iy = D.ankleY, pitch = 0, yaw = side < 0 ? lerp(0.08, 0.2, aimW) : lerp(-0.12, -0.5, aimW);
    if (kneel > 0) {
      ix = lerp(ix, side * 0.15, kneel);
      iz = lerp(iz, i === 0 ? -0.3 : 0.36, kneel);
      if (i === 1) { iy = lerp(iy, 0.19, kneel); pitch = -0.6 * kneel; }
    }
    // planted turn offset
    const off = i === 0 ? offL : offR;
    if (off !== 0) { const c = Math.cos(off), s = Math.sin(off); const nx = ix * c + iz * s; iz = -ix * s + iz * c; ix = nx; yaw += off; }
    iy += i === 0 ? stepL : stepR;
    // gait target
    const fp = fract(ph + i * 0.5);
    let along, y = 0, gp;
    const half = cycle * duty * 0.5;
    if (fp < duty) { const s = fp / duty; along = half * (1 - 2 * s); gp = lerp(0.22, -0.35, s) * (s < 0.15 ? 1 : s > 0.75 ? 1 : 0.25); }
    else { const s = (fp - duty) / (1 - duty); along = -half + 2 * half * smooth(s); y = lift * Math.sin(Math.PI * s); gp = lerp(-0.5, 0.25, s); }
    const gx = side * lerp(0.11, 0.09, rw) + st.moveX * along;
    const gz = st.moveZ * along;
    _footT[i].set(lerp(ix, gx, gw), lerp(iy, D.ankleY + y, gw), lerp(iz, gz, gw));
    const fPitch = lerp(pitch, gp * Math.max(0.3, Math.abs(st.moveZ)), gw);
    eulerQ(fPitch, lerp(yaw, side * -0.06, gw), 0, 'YXZ', _footQ[i]);
  }
  // root -> hips space
  _qInv.copy(B.hips.quaternion).invert();
  for (let i = 0; i < 2; i++) {
    const th = i === 0 ? B.thL : B.thR, sh = i === 0 ? B.shL : B.shR, ft = i === 0 ? B.ftL : B.ftR;
    _vT.copy(_footT[i]).sub(B.hips.position).applyQuaternion(_qInv);
    _vS.copy(th.position);
    // knee pole: forward and slightly out, in root space, brought into hips space
    _vP.set((i === 0 ? -0.18 : 0.18) * (1 + kneel), -0.1 * kneel, -1).applyQuaternion(_qInv);
    const lowerParent = solveTwoBone(_vS, _vT, _vP, D.thigh, D.shin, 1, _qUpper, _qLower);
    th.quaternion.copy(_qUpper);
    sh.quaternion.copy(_qLower);
    // foot: desired root-space orientation -> shin local
    _q2.copy(B.hips.quaternion).multiply(lowerParent).invert(); // (hips*lower)^-1
    ft.quaternion.copy(_q2).multiply(_footQ[i]);
  }
}

// ------------------------------------------------------------------ gun + arms
const POSES = {
  // right-hand (grip) position in chest space, gun euler (x pitch, y yaw, z roll)
  aim: { p: [0.11, 0.2, -0.24], r: [0, 0.06, 0] },
  low: { p: [0.13, 0.04, -0.21], r: [-0.55, 0.38, 0.15] },
  port: { p: [0.1, 0.1, -0.2], r: [0.32, 0.72, 0.35] },
  hang: { p: [0.19, -0.1, -0.1], r: [-1.05, 0.22, 0.1] },
  reload: { p: [0.1, 0.08, -0.25], r: [0.18, 0.32, 0.6] },
  pAim: { p: [0.04, 0.23, -0.44], r: [0, 0.02, 0] },
  pLow: { p: [0.07, 0.07, -0.3], r: [-0.75, 0.12, 0] },
  pHang: { p: [0.23, -0.2, -0.02], r: [-1.45, 0, 0.05] },
};
const POSE_Q = {};
for (const [k, v] of Object.entries(POSES)) POSE_Q[k] = { p: new THREE.Vector3(...v.p), q: eulerQ(v.r[0], v.r[1], v.r[2], 'YXZ', new THREE.Quaternion()) };

function blendPose(name, w) {
  if (w <= 0) return;
  const P = POSE_Q[name];
  _gunPos.lerp(P.p, w);
  _gunQ.slerp(P.q, w);
}

const _lt = new THREE.Vector3(), _rt = new THREE.Vector3();
function gunAndArms(rig, st, dt, e, p) {
  const B = rig.bones, D = rig.dims, gun = rig.gun;
  const { pistol, reloadP, relaxW, aimW, runW, gw, ph } = p;
  // gun pose in chest space
  if (pistol) {
    _gunPos.copy(POSE_Q.pLow.p); _gunQ.copy(POSE_Q.pLow.q);
    blendPose('pHang', relaxW);
    blendPose('pAim', aimW);
  } else {
    _gunPos.copy(POSE_Q.low.p); _gunQ.copy(POSE_Q.low.q);
    blendPose('hang', relaxW * (1 - runW));
    blendPose('port', runW * (1 - aimW));
    blendPose('aim', aimW);
    blendPose('reload', st.reloadW);
  }
  // carry sway with gait and breathing
  const sw = Math.sin(ph * Math.PI * 2);
  _gunPos.x += gw * 0.012 * sw * (1 - aimW);
  _gunPos.y += gw * 0.01 * Math.cos(ph * Math.PI * 4) * (1 - aimW) + 0.003 * p.breathe;
  // recoil (along gun +Z and muzzle climb)
  const k = st.kick;
  _v4.set(0, 0, 0.03 * k).applyQuaternion(_gunQ);
  _gunPos.add(_v4);
  _gunQ.multiply(eulerQ(0.07 * k, 0.012 * k * Math.sin(st.t * 37), 0, 'XYZ', _q1));
  // place the gun so its right-hand anchor lands on the grip target
  _v4.copy(rig.gunInfo.rightHand).applyQuaternion(_gunQ);
  gun.position.copy(_gunPos).sub(_v4);
  gun.quaternion.copy(_gunQ);
  if (rig.gunInfo.magazine && rig.gunInfo.magNode) {
    // magazine drops out and comes back during reload
    const m = st.reloading ? (reloadP > 0.18 && reloadP < 0.55 ? 1 : 0) : 0;
    rig.gunInfo.magNode.visible = m === 0;
  }

  // ---- right hand target: grip
  _rt.copy(_gunPos);
  // ---- left hand target
  _lt.copy(rig.gunInfo.leftHand).applyQuaternion(_gunQ).add(gun.position);
  if (pistol) {
    // support hand cups the grip when aiming, else swings free
    _lt.copy(rig.gunInfo.rightHand).applyQuaternion(_gunQ).add(gun.position).add(_v3.set(-0.045, -0.015, 0.015));
    const free = 1 - aimW;
    if (free > 0) {
      const swing = gw * Math.sin(ph * Math.PI * 2) * lerp(0.16, 0.3, runW);
      _v3.set(D.shoulderL.x - 0.03, D.shoulderL.y - 0.5 + Math.abs(swing) * 0.15 + runW * 0.22, D.shoulderL.z + swing - runW * 0.12);
      _lt.lerp(_v3, free);
    }
  } else {
    if (st.reloadW > 0.01) {
      const pouch = _v3.set(-0.07, 0.03, -0.2);
      const mag = _v2.copy(rig.gunInfo.magazine || rig.gunInfo.leftHand).applyQuaternion(_gunQ).add(gun.position);
      const rack = _v1.set(-0.03, 0.06, 0.0).applyQuaternion(_gunQ).add(gun.position);
      const r = reloadP;
      let tgt;
      if (r < 0.18) tgt = _vE.copy(_lt).lerp(mag, smooth(r / 0.18));
      else if (r < 0.38) tgt = _vE.copy(mag).lerp(pouch, smooth((r - 0.18) / 0.2));
      else if (r < 0.58) tgt = _vE.copy(pouch).lerp(mag, smooth((r - 0.38) / 0.2));
      else if (r < 0.72) tgt = _vE.copy(mag).lerp(rack, smooth((r - 0.58) / 0.14));
      else if (r < 0.82) tgt = _vE.copy(rack);
      else tgt = _vE.copy(rack).lerp(_lt, smooth((r - 0.82) / 0.16));
      _lt.lerp(tgt, st.reloadW);
    }
    // relaxed patrol: support hand leaves the handguard and swings when walking
    const free = relaxW * gw * (1 - runW) * (1 - st.reloadW);
    if (free > 0.001) {
      const swing = Math.sin(ph * Math.PI * 2) * 0.17;
      _v3.set(D.shoulderL.x - 0.04, D.shoulderL.y - 0.5 + Math.abs(swing) * 0.12, D.shoulderL.z + swing - 0.03);
      _lt.lerp(_v3, free);
    }
  }
  // keep left target reachable: slide back along the gun if needed
  const reach = (D.upperArm + D.forearm + D.hand * 0.5) * 0.985;
  for (let i = 0; i < 4 && _lt.distanceTo(D.shoulderL) > reach; i++) _lt.add(_v4.set(0, 0, 0.05).applyQuaternion(_gunQ));
  // hand target is the palm, so back off along the forearm by half a hand length
  armIK(B.uaR, B.faR, B.hR, D.shoulderR, _rt, rig, 1, aimW, pistol);
  armIK(B.uaL, B.faL, B.hL, D.shoulderL, _lt, rig, -1, aimW, pistol);
}

function armIK(ua, fa, hand, S, T, rig, side, aimW, pistol) {
  const D = rig.dims;
  // elbows: down/out/back; right elbow lifts out when shouldering a long gun
  _vP.set(side * lerp(0.55, pistol ? 0.35 : 1.0, side > 0 ? aimW : 0), lerp(-1, -0.55, aimW * (side > 0 ? 1 : 0.3)), 0.35);
  // target the wrist, not the palm: pull back along (T - S)
  _v4.subVectors(T, S);
  const d = _v4.length() || 1;
  _vT.copy(T).addScaledVector(_v4, -Math.min(D.hand * 0.5, d * 0.2) / d);
  solveTwoBone(S, _vT, _vP, D.upperArm, D.forearm, -1, _qUpper, _qLower);
  ua.quaternion.copy(_qUpper);
  fa.quaternion.copy(_qLower);
  hand.quaternion.copy(eulerQ(0.25, 0, side * 0.15, 'XYZ', _q1));
}

// ------------------------------------------------------------------ death
function animateDeath(rig, st, dt, e, info) {
  const B = rig.bones;
  const anim = e.anim || {};
  if (st.deathStart < 0) {
    // capture the live pose at the moment of death
    const age = anim.deathTick >= 0 ? Math.max(0, (info.tick - anim.deathTick) / 60) : 0;
    st.deathStart = 1;
    st.deathT = info.fresh ? 5 : Math.min(age, 0.2);
    if (anim.hitDir) setHitDir(st, anim.hitDir, info.rigYaw ?? 0);
    st.deathKind = resolveDeathKind(anim.deathKind, st);
    st.snapshot = { hipsPos: B.hips.position.clone(), q: {} };
    for (const k of BONE_KEYS) st.snapshot.q[k] = B[k].quaternion.clone();
    dropGun(rig, st);
  }
  st.deathT += dt;
  const keys = deathKeys(st.deathKind, st.mirror);
  const T = 0.62, u = clamp(st.deathT / T, 0, 1), split = 0.36;
  let A, Bk, w, posA, posB;
  if (u < split) { A = st.snapshot.q; Bk = keys[0].q; w = smooth(u / split); posA = st.snapshot.hipsPos; posB = keys[0].hipsPos; }
  else { A = keys[0].q; Bk = keys[1].q; const s = (u - split) / (1 - split); w = s * s * (1.6 - 0.6 * s); posA = keys[0].hipsPos; posB = keys[1].hipsPos; }
  w = clamp(w, 0, 1);
  for (const k of BONE_KEYS) B[k].quaternion.slerpQuaternions(A[k], Bk[k], w);
  B.hips.position.lerpVectors(posA, posB, w);
  if (st.deathKind === 'back' && rig.look?.backpack && u >= split) { B.hips.position.y += 0.07 * w; B.hips.quaternion.multiply(eulerQ(-0.12 * w, 0, 0, 'XYZ', _q1)); }
  // settle bounce after impact
  const after = st.deathT - T;
  if (after > 0 && after < 0.5) {
    const b = Math.sin(after * 22) * Math.exp(-after * 9) * 0.02;
    B.hips.position.y += Math.abs(b);
    B.chest.quaternion.multiply(eulerQ(b * 2, 0, 0, 'XYZ', _q1));
  }
  // dropped weapon falls to the ground and comes to rest
  if (rig.drop) {
    const d = rig.drop;
    d.t += dt;
    const f = clamp(d.t / 0.55, 0, 1);
    rig.gun.position.lerpVectors(d.from, d.to, f * f);
    rig.gun.quaternion.slerpQuaternions(d.qFrom, d.qTo, smooth(f));
  }
}

function dropGun(rig, st) {
  const gun = rig.gun;
  if (!gun || st.gunDropped) return;
  st.gunDropped = true;
  // chest-space -> root space
  rig.root.updateMatrixWorld(true);
  _m.copy(rig.root.matrixWorld).invert().multiply(gun.matrixWorld);
  const from = new THREE.Vector3(), qFrom = new THREE.Quaternion(), sc = new THREE.Vector3();
  _m.decompose(from, qFrom, sc);
  rig.root.add(gun);
  gun.position.copy(from); gun.quaternion.copy(qFrom);
  const side = st.mirror ? -1 : 1;
  const to = new THREE.Vector3(from.x + side * 0.35, 0.035, from.z - 0.25);
  const qTo = eulerQ(0, Math.atan2(-side, -1) * 0.6 + 0.4 * side, side * Math.PI / 2, 'YXZ', new THREE.Quaternion());
  rig.drop = { t: 0, from, to, qFrom, qTo };
}

function restoreAlive(rig, st) {
  // checkpoint restore brought this soldier back: re-arm and stand up
  const seed = st.seed;
  if (rig.gun && rig.gun.parent !== rig.bones.chest) rig.bones.chest.add(rig.gun);
  rig.drop = null;
  Object.assign(st, createAnimState(seed));
}

/** Measure ground speed/direction from the interpolated root position (robust to missing vel). */
export function trackMotion(st, x, z, rigYaw, dt, e) {
  if (!st.lastPos) { st.lastPos = { x, z }; return; }
  let dx = x - st.lastPos.x, dz = z - st.lastPos.z;
  st.lastPos.x = x; st.lastPos.z = z;
  if (dt <= 0) return;
  let sp = Math.hypot(dx, dz) / dt;
  if (sp > 14) { sp = 0; dx = dz = 0; } // teleport
  // prefer sim velocity when the AI provides it
  const v = e?.vel;
  if (v && (Math.abs(v.x) + Math.abs(v.z)) > 0.01) { dx = v.x; dz = v.z; sp = Math.hypot(v.x, v.z); }
  else if (sp < 0.05 && (e?.anim?.move ?? 0) > 0.05) { sp = 0; }
  st.speed = damp(st.speed, sp, 10, dt);
  if (sp > 0.1) {
    const c = Math.cos(-rigYaw), s = Math.sin(-rigYaw);
    const lx = dx * c + dz * s, lz = -dx * s + dz * c;
    const l = Math.hypot(lx, lz) || 1;
    st.moveX = damp(st.moveX, lx / l, 8, dt);
    st.moveZ = damp(st.moveZ, lz / l, 8, dt);
    const n = Math.hypot(st.moveX, st.moveZ) || 1;
    if (n < 0.5) { st.moveX /= n; st.moveZ /= n; }
  }
}

export const _internal = { wrapAngle, damp, DEATH, POSES };
