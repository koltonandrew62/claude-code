// First-person viewmodel (M1): arms + current gun in the viewmodel scene (ctx.vm), driven
// by layered spring-damper animation. Everything here is VIEW code: it reads ctx.state and
// events, never writes simulation state. Uses Math.random only for cosmetic variation.
//
// Layering (camera space, metres / radians, gun origin = top of the pistol grip):
//   base     hip pose <-> ADS pose (sight anchor on the vm camera's centre line), by player.ads
//   pose     sprint / crouch / interact / airborne targets through a critically damped spring
//   proc     reload, bolt, pump, melee, throw, equip choreography (keyed, then lightly sprung)
//   sway     look-velocity lag (critically damped), idle breathing, movement figure-8 bob
//   impulses recoil (per shot), landing dip, jump, mag-seat bumps (damped springs)
// Hands are placed on the gun's rightHand / leftHand anchors and arms are solved with IK.
import { createGunModel } from '../objects/gunModels.js';
import { createArms } from './arms.js';

const FIXED = 1 / 60;
const TAU = Math.PI * 2;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const ease = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
const easeOut = (t) => 1 - (1 - clamp(t, 0, 1)) ** 3;
const easeIn = (t) => clamp(t, 0, 1) ** 2;
const wrap = (a) => { while (a > Math.PI) a -= TAU; while (a < -Math.PI) a += TAU; return a; };

/** N-dimensional damped spring (zeta 1 = critically damped). Stable for any frame time. */
export class Spring {
  constructor(n, freq, zeta = 1) {
    this.n = n; this.x = new Float64Array(n); this.v = new Float64Array(n); this.t = new Float64Array(n);
    this.w = TAU * freq; this.zeta = zeta;
  }
  step(dt) {
    if (!(dt > 0)) return;
    const steps = Math.min(64, Math.max(1, Math.ceil(dt * 240))), h = dt / steps, w = this.w, c = 2 * this.zeta * w, k = w * w;
    for (let s = 0; s < steps; s++) for (let i = 0; i < this.n; i++) {
      this.v[i] += (k * (this.t[i] - this.x[i]) - c * this.v[i]) * h;
      this.x[i] += this.v[i] * h;
    }
  }
  kick(i, dv) { this.v[i] += dv; }
  setTarget(arr) { for (let i = 0; i < this.n; i++) this.t[i] = arr[i] || 0; }
  reset() { this.x.fill(0); this.v.fill(0); this.t.fill(0); }
}

// --------------------------------------------------------------------- tuning tables
// hip: [px, py, pz, rx, ry, rz] of the grip origin in camera space: low and right, level (no roll),
// muzzle yawed slightly in toward the crosshair, far enough out that the stock never reaches the
// near plane. grip/support = gripped radius (m); rise = height of the forend axis above the gun's
// leftHand anchor (which marks the underside of the forend); relief = ADS eye relief.
const PROFILES = {
  rifle: { hip: [0.14, -0.195, -0.5, 0.03, 0.07, 0.0], grip: 0.017, support: 0.024, rise: 0.032, relief: 0.11, kick: 1.0, reload: 'mag', sprint: 'rifle' },
  smg: { hip: [0.13, -0.19, -0.46, 0.03, 0.06, 0.0], grip: 0.016, support: 0.022, rise: 0.04, relief: 0.12, kick: 0.62, reload: 'mag', sprint: 'rifle' },
  shotgun: { hip: [0.135, -0.155, -0.48, 0.03, 0.06, 0.0], grip: 0.017, support: 0.0245, rise: 0.026, relief: 0.13, kick: 2.0, reload: 'shell', action: 'pump', sprint: 'rifle' },
  sniper: { hip: [0.135, -0.195, -0.5, 0.03, 0.06, 0.0], grip: 0.017, support: 0.024, rise: 0.028, relief: 0.075, kick: 2.2, reload: 'mag', action: 'bolt', sprint: 'rifle' },
  lmg: { hip: [0.14, -0.19, -0.5, 0.03, 0.06, 0.0], grip: 0.018, support: 0.026, rise: 0.027, relief: 0.12, kick: 0.85, reload: 'lmg', sprint: 'rifle' },
  pistol: { hip: [0.1, -0.115, -0.47, 0.03, 0.07, 0.0], grip: 0.016, support: 0.016, relief: 0.2, kick: 0.9, reload: 'mag', pistol: true, sprint: 'pistol' },
};
const DEFAULT_PROFILE = PROFILES.rifle;
const RELIEF_BY_SCOPE = { iron: 0.11, reddot: 0.16, holo: 0.15, scope4x: 0.085, scope8x: 0.075 };

/** Largest recoil offset applied to the gun per axis [x, y, z (m), pitch, yaw, roll (rad)]. */
const RECOIL_MAX = [0.03, 0.03, 0.075, 0.26, 0.12, 0.14];
const P0 = [0, 0, 0, 0, 0, 0];
const POSE = {
  sprintRifle: [-0.03, -0.055, 0.035, -0.34, 0.62, 0.45],
  sprintPistol: [-0.02, -0.07, 0.05, -0.8, 0.25, 0.12],
  crouch: [-0.008, -0.012, 0.012, 0.02, 0.0, -0.065],
  interact: [0.03, -0.17, 0.07, -0.7, 0.18, -0.3],
  air: [0.0, 0.006, 0.0, 0.05, 0.0, 0.0],
  lowered: [0.03, -0.24, 0.07, -0.85, 0.12, -0.4],
  tilt: [-0.035, 0.022, 0.012, 0.14, 0.24, -0.55],
  tiltSeat: [-0.03, 0.034, 0.0, 0.2, 0.22, -0.48],
  charge: [-0.005, 0.02, 0.015, 0.06, -0.08, 0.28],
  lmgTilt: [-0.025, 0.035, 0.03, 0.12, 0.18, -0.3],
  lmgSeat: [-0.02, 0.045, 0.02, 0.16, 0.16, -0.26],
  shellTilt: [-0.04, 0.03, 0.01, 0.12, 0.16, -0.95],
  shellPush: [-0.038, 0.033, 0.0, 0.14, 0.17, -0.92],
  boltCant: [-0.01, 0.012, 0.02, 0.04, -0.06, 0.22],
  meleeWind: [0.05, 0.0, 0.05, 0.06, -0.38, 0.28],
  meleeStrike: [-0.13, 0.035, -0.13, -0.06, 0.58, -0.6],
  throwDip: [0.06, -0.13, 0.05, -0.5, -0.12, -0.4],
};

// Reload choreography: [t, leftHandLocation, gunPose]. Locations resolve per gun.
const SEQ = {
  magTac: { keys: [[0, 'grip', P0], [0.12, 'grip', POSE.tilt], [0.24, 'magGrab', POSE.tilt], [0.3, 'magGrab', POSE.tilt], [0.44, 'pouch', POSE.tilt], [0.5, 'pouch', POSE.tilt], [0.64, 'magBelow', POSE.tilt], [0.74, 'magGrab', POSE.tiltSeat], [0.8, 'magGrab', POSE.tilt], [0.94, 'grip', P0], [1, 'grip', P0]], follow: [0.3, 0.74], bumps: [0.74] },
  magEmpty: { keys: [[0, 'grip', P0], [0.1, 'grip', POSE.tilt], [0.3, 'pouch', POSE.tilt], [0.38, 'pouch', POSE.tilt], [0.56, 'magBelow', POSE.tilt], [0.64, 'magGrab', POSE.tiltSeat], [0.68, 'magGrab', POSE.tilt], [0.78, 'charge', POSE.charge], [0.83, 'chargePulled', POSE.charge], [0.86, 'chargePulled', POSE.charge], [0.96, 'grip', P0], [1, 'grip', P0]], drop: 0.1, follow: [0.38, 0.64], bumps: [0.64, 0.86], charge: [0.78, 0.86] },
  boltEmpty: { keys: [[0, 'grip', P0], [0.1, 'grip', POSE.tilt], [0.3, 'pouch', POSE.tilt], [0.38, 'pouch', POSE.tilt], [0.56, 'magBelow', POSE.tilt], [0.64, 'magGrab', POSE.tiltSeat], [0.7, 'grip', P0], [1, 'grip', P0]], drop: 0.1, follow: [0.38, 0.64], bumps: [0.64], bolt: [0.7, 0.98] },
  lmg: { keys: [[0, 'grip', P0], [0.08, 'grip', POSE.lmgTilt], [0.16, 'cover', POSE.lmgTilt], [0.22, 'coverUp', POSE.lmgTilt], [0.3, 'magGrab', POSE.lmgTilt], [0.36, 'magGrab', POSE.lmgTilt], [0.48, 'pouch', POSE.lmgTilt], [0.54, 'pouch', POSE.lmgTilt], [0.68, 'magBelow', POSE.lmgTilt], [0.76, 'magGrab', POSE.lmgSeat], [0.8, 'magGrab', POSE.lmgTilt], [0.86, 'coverUp', POSE.lmgTilt], [0.9, 'cover', POSE.lmgSeat], [0.97, 'grip', P0], [1, 'grip', P0]], follow: [0.36, 0.76], bumps: [0.76, 0.9], cover: [0.2, 0.88] },
};

function sampleKeys(keys, t) {
  if (t <= keys[0][0]) return [0, 0, 0];
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i][0], b = keys[i + 1][0];
    if (t <= b) return [i, i + 1, ease((t - a) / Math.max(1e-6, b - a))];
  }
  const n = keys.length - 1; return [n, n, 0];
}
const lerp6 = (out, a, b, u, w = 1) => { for (let i = 0; i < 6; i++) out[i] += (a[i] + (b[i] - a[i]) * u) * w; return out; };

// time-of-day palettes (fallbacks when the environment hasn't provided lights)
const PALETTE = {
  night: { sky: 0x33445a, ground: 0x15130f, hemi: 0.4, key: 0xa9bcd8, keyI: 0.55, rim: 0x5c9db0, rimI: 0.55, fill: 0x3c4a5a, fillI: 0.12, env: 0.35 },
  dusk: { sky: 0xbfa58c, ground: 0x3a2d22, hemi: 0.75, key: 0xffb070, keyI: 1.8, rim: 0xffc48a, rimI: 0.8, fill: 0x6a6a80, fillI: 0.2, env: 0.7 },
  dawn: { sky: 0xd6b7b4, ground: 0x3a3434, hemi: 0.75, key: 0xffc8a8, keyI: 1.6, rim: 0xffd6c4, rimI: 0.75, fill: 0x8090a8, fillI: 0.22, env: 0.75 },
  day: { sky: 0xc6d6e8, ground: 0x5a4a38, hemi: 1.0, key: 0xfff2dc, keyI: 2.6, rim: 0xffffff, rimI: 0.7, fill: 0x9aa8b8, fillI: 0.3, env: 1.0 },
};

export function createViewmodelSystem() {
  let THREE = null, ctx0 = null;
  let rig = null, gunHolder = null, arms = null;
  const models = new Map();       // defId -> model record
  let cur = null;                 // displayed model record
  let curId = null;
  let swap = null;                // { stage:'lower'|'raise', t, dur, next }
  const pose = new Spring(6, 4.2, 1);
  const proc = new Spring(6, 13, 1);
  const sway = new Spring(6, 5.5, 1);
  const recoil = new Spring(6, 11, 0.62);
  const jolt = new Spring(6, 6.5, 0.55);
  const bobAmp = new Spring(1, 2.6, 1);
  let bobPhase = 0, time = 0, lastYaw = null, lastPitch = null;
  let reloadInfo = null, lastReloadEvent = null, reloadBumpsDone = new Set();
  let boltT = -1, boltDur = 0.9, pumpT = -1, meleeT = -1, throwT = -1;
  let flashT = 0, flashPeak = 0;
  let prevPhase = 'idle', prevGrounded = true;
  let lights = null, sceneLights = { dir: null, hemi: null, points: [] }, scanTimer = 0, occTimer = 0, keyVis = 1, practicalI = 0;
  let shadowsOn = null;
  const mats = new Map();         // source material -> vm clone
  let V = null;                   // scratch vectors (created in init)

  // ------------------------------------------------------------------ models
  function profileFor(id) { return PROFILES[id] || DEFAULT_PROFILE; }

  function buildModel(ctx, id) {
    let gun = null;
    try { gun = createGunModel(id, ctx.materials, THREE); } catch (err) { console.warn('[viewmodel] createGunModel failed', id, err); }
    if (!gun) {
      gun = new THREE.Group();
      gun.add(new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.08, 0.5), new THREE.MeshStandardMaterial({ color: 0x2a2b2c, roughness: 0.5, metalness: 0.6 })));
    }
    // isolate materials from the main scene (different light rigs -> separate programs)
    gun.traverse((o) => {
      if (!o.isMesh) return;
      const swapMat = (m) => {
        if (!m) return m;
        if (!mats.has(m)) {
          const c = m.clone();
          for (const k of ['onBeforeCompile', 'customProgramCacheKey']) if (Object.prototype.hasOwnProperty.call(m, k)) c[k] = m[k];
          mats.set(m, c);
        }
        return mats.get(m);
      };
      o.material = Array.isArray(o.material) ? o.material.map(swapMat) : swapMat(o.material);
      o.frustumCulled = false;
    });
    gun.position.set(0, 0, 0); gun.quaternion.identity(); gun.scale.setScalar(1);
    gun.updateMatrixWorld(true);
    const local = (name, fallback) => {
      const o = gun.getObjectByName(name);
      if (!o) return { obj: null, pos: new THREE.Vector3(...fallback) };
      return { obj: o, pos: o.getWorldPosition(new THREE.Vector3()) };
    };
    const rec = {
      id, gun, prof: profileFor(id),
      muzzle: local('muzzle', [0, 0.02, -0.55]),
      sight: local('sight', [0, 0.075, 0.0]),
      mag: local('magazine', [0, -0.08, -0.07]),
      right: local('rightHand', [0, -0.045, 0.02]),
      left: local('leftHand', [0, -0.03, -0.26]),
      eject: local('eject', [0.03, 0.03, -0.03]),
      bolt: local('bolt', [0.0, 0.05, 0.16]),
      cover: local('cover', [0, 0.07, -0.02]),
    };
    for (const k of ['mag', 'bolt', 'cover']) {
      const a = rec[k];
      if (a.obj) {
        a.restPos = a.obj.position.clone(); a.restQuat = a.obj.quaternion.clone();
        // gun-space -> parent-space rotation for offsets
        const pq = a.obj.parent ? a.obj.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
        a.toParent = pq.invert();
      }
    }
    if (!gun.getObjectByName('muzzle')) { const m = new THREE.Object3D(); m.name = 'muzzle'; m.position.copy(rec.muzzle.pos); gun.add(m); rec.muzzle.obj = m; }
    rec.gunMeshes = []; gun.traverse((o) => { if (o.isMesh) rec.gunMeshes.push(o); });
    return rec;
  }

  function getModel(ctx, id) {
    if (!models.has(id)) models.set(id, buildModel(ctx, id));
    return models.get(id);
  }

  function show(ctx, id) {
    if (cur) gunHolder.remove(cur.gun);
    cur = id ? getModel(ctx, id) : null;
    curId = id;
    if (cur) { gunHolder.add(cur.gun); applyShadows(ctx, true); resetParts(cur); }
  }

  function resetParts(rec) {
    for (const k of ['mag', 'bolt', 'cover']) { const a = rec[k]; if (a.obj && a.restPos) { a.obj.position.copy(a.restPos); a.obj.quaternion.copy(a.restQuat); a.obj.visible = true; } }
  }

  // ------------------------------------------------------------------ hand locations (gun space)
  function handFrames(rec) {
    if (rec.frames) return rec.frames;
    const q = (x, y, z) => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
    const v = (x, y, z) => new THREE.Vector3(x, y, z);
    const a = v(0, 0.96, -0.28).normalize();
    const rGrip = q(v(1, 0, 0), a, v(1, 0, 0).cross(a));
    // mirrored left hand cupping the handguard from below: local X -> gun +Y, Y (index) -> gun -Z,
    // Z (wrist) -> gun -X; then swung so the wrist trails back toward the shooter and drops below
    // the bore, which lets the forearm come up from the bottom of the screen under the gun.
    const lSupport = q(v(0, 1, 0), v(0, 0, -1), v(-1, 0, 0))
      .premultiply(new THREE.Quaternion().setFromAxisAngle(v(0, 1, 0), 0.62))
      .premultiply(new THREE.Quaternion().setFromAxisAngle(v(0, 0, 1), 0.3));
    const lPistol = q(v(1, 0, 0), a, v(1, 0, 0).cross(a));
    // vertical grab (magazine / shell): palm on the left, wrist behind
    const lGrab = q(v(1, 0, 0), v(0, 1, 0), v(0, 0, 1)).multiply(new THREE.Quaternion().setFromAxisAngle(v(0, 1, 0), 0.35));
    // pinch from above (charging handle, slide, cover)
    const lPinch = q(v(0, -1, 0), v(0, 0, -1), v(1, 0, 0)).premultiply(new THREE.Quaternion().setFromAxisAngle(v(0, 0, 1), 0.5));
    const P = rec.prof;
    const magBase = rec.mag.pos.clone().add(v(-0.004, -0.045, 0.006));
    const chargeP = rec.bolt.obj ? rec.bolt.pos.clone().add(v(-0.03, 0.02, 0.0)) : rec.sight.pos.clone().add(v(-0.03, -0.0, 0.14));
    const leftGrip = P.pistol
      ? { pos: rec.right.pos.clone().add(v(-0.006, -0.012, 0.006)), quat: lPistol, radius: P.grip + 0.019, open: 0, thumb: 'along' }
      : { pos: rec.left.pos.clone().add(v(0, P.rise || 0, 0)), quat: lSupport, radius: P.support, open: 0, thumb: 'support' };
    const f = {
      rightGrip: { pos: rec.right.pos.clone(), quat: rGrip, radius: P.grip, open: 0, thumb: 'wrap', trigger: 1 },
      rightBolt: { pos: rec.bolt.obj ? rec.bolt.pos.clone().add(v(0.03, 0.0, 0.01)) : rec.right.pos.clone().add(v(0.045, 0.07, 0.02)), quat: rGrip.clone().premultiply(new THREE.Quaternion().setFromAxisAngle(v(0, 0, 1), 0.5)), radius: 0.01, open: 0.35, thumb: 'up' },
      grip: leftGrip,
      magGrab: { pos: magBase, quat: lGrab, radius: 0.022, open: 0.05, thumb: 'along' },
      magBelow: { pos: magBase.clone().add(v(-0.01, -0.09, 0.02)), quat: lGrab, radius: 0.022, open: 0.05, thumb: 'along' },
      pouch: { pos: magBase.clone().add(v(-0.17, -0.34, 0.2)), quat: lGrab, radius: 0.022, open: 0.1, thumb: 'along' },
      charge: { pos: chargeP, quat: lPinch, radius: 0.012, open: 0.35, thumb: 'up' },
      chargePulled: { pos: chargeP.clone().add(v(0, 0, P.pistol ? 0.035 : 0.075)), quat: lPinch, radius: 0.012, open: 0.3, thumb: 'up' },
      cover: { pos: rec.cover.pos.clone().add(v(-0.02, 0.03, 0.0)), quat: lPinch, radius: 0.02, open: 0.5, thumb: 'up' },
      coverUp: { pos: rec.cover.pos.clone().add(v(-0.02, 0.1, 0.03)), quat: lPinch, radius: 0.02, open: 0.6, thumb: 'up' },
      port: { pos: rec.right.pos.clone().add(v(-0.005, -0.04, -0.1)), quat: lGrab, radius: 0.012, open: 0.3, thumb: 'up' },
      portBelow: { pos: rec.right.pos.clone().add(v(-0.03, -0.13, -0.06)), quat: lGrab, radius: 0.012, open: 0.3, thumb: 'up' },
    };
    rec.frames = f;
    return f;
  }

  // blended hand target accumulator
  function blendFrame(out, a, b, u) {
    out.pos.copy(a.pos).lerp(b.pos, u);
    out.quat.copy(a.quat).slerp(b.quat, u);
    out.radius = a.radius + (b.radius - a.radius) * u;
    out.open = (a.open || 0) + ((b.open || 0) - (a.open || 0)) * u;
    out.trigger = (a.trigger || 0) * (1 - u) + (b.trigger || 0) * u;
    out.thumb = u < 0.5 ? a.thumb : b.thumb;
    return out;
  }

  // ------------------------------------------------------------------ lighting
  function createLights(ctx) {
    const L = {};
    L.hemi = new THREE.HemisphereLight(0x33445a, 0x15130f, 0.4);
    L.key = new THREE.DirectionalLight(0xa9bcd8, 0.55);
    L.keyTarget = new THREE.Object3D(); L.keyTarget.position.set(0.08, -0.1, -0.32);
    L.key.target = L.keyTarget;
    L.key.shadow.mapSize.set(1024, 1024);
    Object.assign(L.key.shadow.camera, { left: -0.4, right: 0.4, top: 0.4, bottom: -0.4, near: 0.05, far: 4 });
    L.key.shadow.bias = -0.0004; L.key.shadow.normalBias = 0.004; L.key.shadow.radius = 3;
    L.rim = new THREE.DirectionalLight(0x5c9db0, 0.55); L.rim.position.set(-0.6, 0.7, -1.4); L.rim.target = L.keyTarget;
    L.fill = new THREE.DirectionalLight(0x3c4a5a, 0.12); L.fill.position.set(-0.3, -0.25, 0.6); L.fill.target = L.keyTarget;
    L.practical = new THREE.PointLight(0xffa040, 0, 3, 2);
    L.flash = new THREE.PointLight(0xffb468, 0, 2.5, 2);
    rig.add(L.hemi, L.key, L.keyTarget, L.rim, L.fill, L.practical, L.flash);
    return L;
  }

  function scanSceneLights(ctx) {
    const out = { dir: null, hemi: null, points: [] };
    if (!ctx.scene) return out;
    let best = -1;
    ctx.scene.traverse((o) => {
      if (!o.isLight) return;
      if (o.isDirectionalLight) { const s = o.intensity + (o.castShadow ? 100 : 0); if (s > best) { best = s; out.dir = o; } }
      else if (o.isHemisphereLight) { if (!out.hemi) out.hemi = o; }
      else if ((o.isPointLight || o.isSpotLight) && out.points.length < 96) out.points.push(o);
    });
    return out;
  }

  function updateLights(ctx, dt, mainQInv, eye) {
    const L = lights, tod = ctx.state.timeOfDay || 'night';
    const pal = PALETTE[tod] || PALETTE.night;
    scanTimer -= dt;
    if (scanTimer <= 0) { sceneLights = scanSceneLights(ctx); scanTimer = 2.5; }
    const { dir, hemi } = sceneLights;
    const fog = ctx.scene?.fog?.color;
    // hemisphere: world up expressed in camera space
    L.hemi.position.set(0, 1, 0).applyQuaternion(mainQInv);
    if (hemi) { L.hemi.color.copy(hemi.color); L.hemi.groundColor.copy(hemi.groundColor); L.hemi.intensity = hemi.intensity * 0.85; }
    else { L.hemi.color.setHex(pal.sky); L.hemi.groundColor.setHex(pal.ground); L.hemi.intensity = pal.hemi; }
    if (fog) L.hemi.color.lerp(fog, 0.25);
    // key: the main scene's sun/moon direction, occluded when the player stands in shadow
    if (dir && dir.visible !== false) {
      V.a.setFromMatrixPosition(dir.matrixWorld);
      V.b.setFromMatrixPosition(dir.target.matrixWorld);
      V.c.subVectors(V.a, V.b).normalize();
      occTimer -= dt;
      if (occTimer <= 0 && ctx.world?.raycast && eye) {
        occTimer = 0.12;
        try {
          const hit = ctx.world.raycast({ x: eye.x, y: eye.y, z: eye.z }, { x: V.c.x, y: V.c.y, z: V.c.z }, 120, { enemies: false });
          L.keyOccluded = !!hit?.hit;
        } catch { L.keyOccluded = false; }
      }
      keyVis += ((L.keyOccluded ? 0.12 : 1) - keyVis) * (1 - Math.exp(-5 * dt));
      L.key.color.copy(dir.color);
      L.key.intensity = Math.max(0.05, dir.intensity * 0.9) * keyVis;
      V.c.applyQuaternion(mainQInv);
    } else {
      V.c.set(0.45, 0.8, 0.25).normalize();
      L.key.color.setHex(pal.key); L.key.intensity = pal.keyI;
    }
    L.key.position.copy(L.keyTarget.position).addScaledVector(V.c, 2);
    L.rim.color.setHex(pal.rim); L.rim.intensity = pal.rimI;
    if (fog) L.rim.color.lerp(fog, 0.2);
    L.fill.color.setHex(pal.fill); L.fill.intensity = pal.fillI;
    // practical: the strongest nearby lamp
    let bestS = 0, best = null;
    if (eye) for (const pl of sceneLights.points) {
      if (!pl.visible || pl.intensity <= 0 || !pl.parent) continue;
      V.a.setFromMatrixPosition(pl.matrixWorld);
      const d2 = V.a.distanceToSquared(eye);
      const d = Math.sqrt(d2);
      if (pl.distance > 0 && d > pl.distance) continue;
      const fall = pl.distance > 0 ? (1 - d / pl.distance) ** 2 : 1;
      const s = pl.intensity * fall / Math.max(1, d2);
      if (s > bestS) { bestS = s; best = pl; }
    }
    let targetI = 0;
    if (best) {
      V.a.setFromMatrixPosition(best.matrixWorld).sub(eye).applyQuaternion(mainQInv).normalize();
      V.b.copy(L.keyTarget.position).addScaledVector(V.a, 0.9);
      L.practical.position.lerp(V.b, 1 - Math.exp(-6 * dt));
      L.practical.color.lerp(best.color, 1 - Math.exp(-6 * dt));
      targetI = Math.min(3, bestS * 0.9);
    }
    practicalI += (targetI - practicalI) * (1 - Math.exp(-4 * dt));
    L.practical.intensity = practicalI;
    // environment map for reflections, rotated so it stays world-aligned while looking around
    const vmScene = ctx.vm.scene;
    if (vmScene.environment !== (ctx.scene?.environment || null)) vmScene.environment = ctx.scene?.environment || null;
    if ('environmentIntensity' in vmScene) vmScene.environmentIntensity = (ctx.scene?.environmentIntensity ?? 1) * (ctx.scene?.environment ? 1 : pal.env);
    if (vmScene.environmentRotation) vmScene.environmentRotation.setFromQuaternion(mainQInv);
    // muzzle flash
    if (flashT > 0) {
      flashT -= dt;
      const k = Math.max(0, flashT / 0.06);
      L.flash.intensity = flashPeak * k * k;
      if (cur?.muzzle.obj) { cur.muzzle.obj.getWorldPosition(V.a); rig.worldToLocal(V.a); L.flash.position.copy(V.a).add(V.b.set(0.02, 0.03, 0.06)); }
    } else L.flash.intensity = 0;
  }

  function applyShadows(ctx, force) {
    const s = ctx.state.settings || {};
    const on = s.shadows !== 'off' && s.quality !== 'low';
    if (!force && on === shadowsOn) return;
    shadowsOn = on;
    if (lights) lights.key.castShadow = on;
    arms?.setShadows(on);
    for (const rec of models.values()) for (const m of rec.gunMeshes) { m.castShadow = on; m.receiveShadow = on; }
  }

  // ------------------------------------------------------------------ events
  function onFired(ctx, e) {
    if (e?.shooter !== 'player') return;
    const p = ctx.state.player, def = currentDef(ctx);
    const prof = cur?.prof || DEFAULT_PROFILE;
    const s = ctx.state.settings || {};
    const ads = clamp(p.ads || 0, 0, 1);
    const k = (def?.recoil?.vertical ?? 1) * prof.kick * (1 - 0.45 * ads) * (s.reduceMotion ? 0.6 : 1);
    const r = () => Math.random() * 2 - 1;
    recoil.kick(2, 4.6 * k);                       // back
    recoil.kick(1, 0.5 * k);                       // up
    recoil.kick(3, 8.5 * k * (1 - 0.35 * ads));    // muzzle climb
    recoil.kick(4, r() * 2.2 * k * (def?.recoil?.horizontal ?? 0.5));
    recoil.kick(5, r() * 4 * k * (s.reduceMotion ? 0.3 : 1));
    flashT = 0.06; flashPeak = e.suppressed ? 0.6 : (ctx.state.timeOfDay === 'day' ? 2 : 4);
    const action = prof.action || (def?.fireMode === 'bolt' ? 'bolt' : def?.fireMode === 'pump' ? 'pump' : null);
    const slot = p.slots?.[p.currentSlot];
    if (action === 'bolt' && (slot?.ammo ?? 1) > 0) { boltT = -0.18; boltDur = clamp((60 / (def?.rpm || 45)) * 0.8, 0.6, 1.1); }
    if (action === 'pump' && (slot?.ammo ?? 1) > 0) pumpT = -0.1;
  }

  function currentDef(ctx) {
    try { return ctx.services.weapons?.currentDef?.() || null; } catch { return null; }
  }

  // ------------------------------------------------------------------ main pose evaluation
  const tmp6 = new Float64Array(6);
  function computeProc(ctx, out, frames, Lh, Rh, frameDt, alpha) {
    const p = ctx.state.player, ws = p.weaponState || {};
    out.fill(0);
    blendFrame(Lh, frames.grip, frames.grip, 0);
    blendFrame(Rh, frames.rightGrip, frames.rightGrip, 0);
    let shell = false, magMode = 'rest', magFollow = 0, chargeW = 0, coverW = 0, boltU = -1;

    // reload
    if (ws.phase === 'reloading' && ws.phaseDuration > 0) {
      const dur = ws.phaseDuration;
      const t = clamp(1 - (ws.timer - alpha * FIXED) / dur, 0, 1);
      if (!reloadInfo) {
        const slot = p.slots?.[p.currentSlot];
        const def = currentDef(ctx);
        const empty = lastReloadEvent ? !!lastReloadEvent.empty : (slot?.ammo ?? 1) === 0;
        reloadInfo = { empty, shells: clamp((def?.magSize ?? 7) - (slot?.ammo ?? 0), 1, 8), dur, dropT0: -1 };
        reloadBumpsDone = new Set();
        lastReloadEvent = null;
      }
      const prof = cur.prof;
      if (prof.reload === 'shell') {
        const n = reloadInfo.shells + (reloadInfo.empty ? 1 : 0);
        const a = 0.1, b = 0.92;
        if (t < a) { const u = ease(t / a); blendFrame(Lh, frames.grip, frames.pouch, u); lerp6(out, P0, POSE.shellTilt, u); }
        else if (t > b) { const u = ease((t - b) / (1 - b)); blendFrame(Lh, frames.pouch, frames.grip, u); lerp6(out, POSE.shellTilt, P0, u); }
        else {
          const cyc = ((t - a) / (b - a)) * n, i = Math.floor(cyc), u = cyc - i;
          const isPump = reloadInfo.empty && i === n - 1;
          if (isPump) {    // chamber: hand back to the fore-end and rack it
            const g = { ...frames.grip, pos: frames.grip.pos.clone().add(V.d.set(0, 0, 0.08 * Math.sin(Math.PI * clamp((u - 0.35) / 0.5, 0, 1)))) };
            blendFrame(Lh, frames.pouch, g, ease(u / 0.35));
            lerp6(out, POSE.shellTilt, P0, ease(u / 0.5));
            if (u > 0.4 && u < 0.85) pumpPart(clamp((u - 0.35) / 0.5, 0, 1));
          } else {
            const ks = [[0, 'pouch'], [0.42, 'portBelow'], [0.6, 'port'], [0.72, 'port'], [1, 'pouch']];
            const [i0, i1, w] = sampleKeys(ks.map((k) => [k[0]]), u);
            blendFrame(Lh, frames[ks[i0][1]], frames[ks[i1][1]], w);
            const push = u > 0.6 && u < 0.72 ? Math.sin(Math.PI * (u - 0.6) / 0.12) : 0;
            lerp6(out, POSE.shellTilt, POSE.shellPush, push);
            shell = u < 0.66;
            if (u > 0.6 && !reloadBumpsDone.has(i)) { reloadBumpsDone.add(i); jolt.kick(1, 0.06); jolt.kick(3, 0.25); }
          }
        }
      } else {
        const seq = prof.reload === 'lmg' ? SEQ.lmg : reloadInfo.empty ? (prof.action === 'bolt' ? SEQ.boltEmpty : SEQ.magEmpty) : SEQ.magTac;
        const [i0, i1, u] = sampleKeys(seq.keys, t);
        const k0 = seq.keys[i0], k1 = seq.keys[i1];
        blendFrame(Lh, frames[k0[1]], frames[k1[1]], u);
        lerp6(out, k0[2], k1[2], u);
        if (seq.drop !== undefined && t >= seq.drop && t < seq.follow[0]) magMode = 'drop';
        if (t >= seq.follow[0] && t < seq.follow[1]) { magMode = 'follow'; magFollow = 1; }
        for (const bt of seq.bumps || []) if (t >= bt && !reloadBumpsDone.has(bt)) { reloadBumpsDone.add(bt); jolt.kick(1, 0.09); jolt.kick(3, 0.5); jolt.kick(2, -0.08); }
        if (seq.charge && t >= seq.charge[0] && t <= seq.charge[1]) chargeW = Math.sin(Math.PI * clamp((t - seq.charge[0]) / (seq.charge[1] - seq.charge[0]), 0, 1));
        if (seq.cover) coverW = clamp(Math.min((t - seq.cover[0]) / 0.06, (seq.cover[1] - t) / 0.04), 0, 1);
        if (seq.bolt && t >= seq.bolt[0]) boltU = clamp((t - seq.bolt[0]) / (seq.bolt[1] - seq.bolt[0]), 0, 1);
        if (magMode === 'drop') { if (reloadInfo.dropT0 < 0) reloadInfo.dropT0 = time; }
      }
    } else if (reloadInfo) { reloadInfo = null; }

    // bolt cycle (sniper) after a shot, or at the end of an empty reload
    if (boltT >= 0 && boltT < boltDur) boltU = boltT / boltDur;
    if (boltU >= 0 && boltU <= 1) {
      const b = boltU;
      const reach = ease(b / 0.2) * (1 - ease((b - 0.85) / 0.15));
      blendFrame(Rh, frames.rightGrip, frames.rightBolt, reach);
      const lift = ease((b - 0.18) / 0.12) * (1 - ease((b - 0.7) / 0.12));
      const pull = ease((b - 0.32) / 0.18) * (1 - ease((b - 0.52) / 0.16));
      Rh.pos.y += 0.022 * lift; Rh.pos.z += 0.085 * pull;
      boltPart(lift, pull);
      lerp6(out, P0, POSE.boltCant, Math.sin(Math.PI * b));
      if (b > 0.68 && b < 0.7) jolt.kick(3, 0.2);
    } else if (cur.bolt.obj && !chargeW && cur.prof.action === 'bolt') boltPart(0, 0);

    if (chargeW > 0) { chargePart(chargeW); } else if (cur.prof.action !== 'bolt' && cur.prof.action !== 'pump') chargePart(0);

    // pump after a shot (shotgun)
    if (pumpT >= 0 && pumpT < 0.42) {
      const u = pumpT / 0.42, s = Math.sin(Math.PI * u);
      Lh.pos.z += 0.085 * s;
      pumpPart(u);
      out[3] += 0.03 * s; out[2] += 0.006 * s;
    }

    // melee swipe
    if (meleeT >= 0 && meleeT < 0.52) {
      const ks = [[0, P0], [0.13, POSE.meleeWind], [0.27, POSE.meleeStrike], [0.52, P0]];
      const [i0, i1, u] = sampleKeys(ks, meleeT);
      lerp6(out, ks[i0][1], ks[i1][1], u);
    }

    // grenade throw follow-through: gun dips, left hand leaves the gun
    let throwW = 0;
    if (throwT >= 0 && throwT < 0.75) {
      const ks = [[0, P0], [0.12, POSE.throwDip], [0.55, POSE.throwDip], [0.75, P0]];
      const [i0, i1, u] = sampleKeys(ks, throwT);
      lerp6(out, ks[i0][1], ks[i1][1], u);
      throwW = ease(throwT / 0.06) * (1 - ease((throwT - 0.5) / 0.25));
    }

    // magazine part
    if (cur.mag.obj && cur.mag.restPos) {
      const m = cur.mag;
      if (magMode === 'drop') {
        const s = time - (reloadInfo?.dropT0 ?? time);
        V.d.set(-0.01 * s, -4.9 * s * s - 0.05 * s, 0.02 * s);
        m.obj.position.copy(m.restPos).add(V.d.applyQuaternion(m.toParent));
        m.obj.quaternion.copy(m.restQuat);
        m.obj.rotateX(s * 1.5); m.obj.rotateZ(-s * 0.8);
        m.obj.visible = s < 0.45;
      } else if (magMode === 'follow') {
        V.d.copy(Lh.pos).sub(frames.magGrab.pos).multiplyScalar(magFollow);
        m.obj.position.copy(m.restPos).add(V.d.applyQuaternion(m.toParent));
        m.obj.quaternion.copy(m.restQuat);
        m.obj.visible = true;
      } else { m.obj.position.copy(m.restPos); m.obj.quaternion.copy(m.restQuat); m.obj.visible = true; }
    }
    if (cur.cover.obj && cur.cover.restQuat) { cur.cover.obj.quaternion.copy(cur.cover.restQuat); cur.cover.obj.rotateX(-1.1 * ease(coverW)); }
    if (arms) arms.shell.visible = shell;
    return throwW;
  }
  function boltPart(lift, pull) {
    const b = cur.bolt; if (!b.obj || !b.restPos) return;
    b.obj.position.copy(b.restPos).add(V.d.set(0, 0, 0.085 * pull).applyQuaternion(b.toParent));
    b.obj.quaternion.copy(b.restQuat); b.obj.rotateZ(-1.0 * lift);
  }
  function chargePart(w) {
    const b = cur.bolt; if (!b.obj || !b.restPos) return;
    b.obj.position.copy(b.restPos).add(V.d.set(0, 0, (cur.prof.pistol ? 0.035 : 0.075) * w).applyQuaternion(b.toParent));
    b.obj.quaternion.copy(b.restQuat);
  }
  function pumpPart(u) {
    const b = cur.bolt; if (!b.obj || !b.restPos) return;
    b.obj.position.copy(b.restPos).add(V.d.set(0, 0, 0.085 * Math.sin(Math.PI * clamp(u, 0, 1))).applyQuaternion(b.toParent));
  }

  // ------------------------------------------------------------------ system
  return {
    name: 'viewmodel',

    init(ctx) {
      THREE = ctx.THREE; ctx0 = ctx;
      if (!THREE || !ctx.vm) return;
      V = { a: new THREE.Vector3(), b: new THREE.Vector3(), c: new THREE.Vector3(), d: new THREE.Vector3(), q: new THREE.Quaternion(), qi: new THREE.Quaternion(), e: new THREE.Euler(), m: new THREE.Matrix4(), m2: new THREE.Matrix4(), eye: new THREE.Vector3(), up: new THREE.Vector3(),
        sR: new THREE.Vector3(), sL: new THREE.Vector3(), pR: new THREE.Vector3(), pL: new THREE.Vector3(), w: new THREE.Vector3() };
      V.rec = new Float64Array(6);
      V.Lh = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), radius: 0.02, open: 0, trigger: 0, thumb: 'along' };
      V.Rh = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), radius: 0.017, open: 0, trigger: 1, thumb: 'wrap' };
      V.Tq = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 0, 1)));
      const cam = ctx.vm.camera;
      if (!cam.parent) ctx.vm.scene.add(cam);
      rig = new THREE.Group(); rig.name = 'viewmodelRig';
      cam.add(rig);
      gunHolder = new THREE.Group(); gunHolder.name = 'vmGun'; gunHolder.matrixAutoUpdate = false;
      rig.add(gunHolder);
      try { arms = createArms(THREE); rig.add(arms.group); } catch (err) { console.warn('[viewmodel] arms failed', err); arms = null; }
      lights = createLights(ctx);
      rig.visible = false;

      const ev = ctx.events;
      ev.on('weapon:fired', (e) => onFired(ctx, e));
      ev.on('weapon:reload:start', (e) => { lastReloadEvent = e || {}; });
      ev.on('weapon:melee', () => { meleeT = 0; });
      ev.on('grenade:thrown', (e) => { if (!e || e.owner === undefined || e.owner === 'player') throwT = 0; });
      ev.on('player:land', (e) => {
        const f = clamp((e?.fallSpeed ?? 4) / 8, 0.15, 1.4) * (ctx.state.settings?.reduceMotion ? 0.4 : 1);
        jolt.kick(1, -1.1 * f); jolt.kick(3, -2.4 * f); jolt.kick(2, 0.2 * f);
      });
      ev.on('player:jump', () => { jolt.kick(1, -0.25); jolt.kick(3, 0.6); });
      ev.on('settings:changed', (e) => { if (e?.key === 'shadows' || e?.key === 'quality') applyShadows(ctx, true); });
      ev.on('weapon:switched', () => { /* model change is detected per frame from state */ });

      ctx.services.viewmodel = {
        /** Muzzle point: position in vm-scene coords, worldPosition = matching point in the main scene. */
        getMuzzle(out = {}) { return anchorPoint(ctx, 'muzzle', out); },
        getEject(out = {}) { return anchorPoint(ctx, 'eject', out); },
        get visible() { return !!rig?.visible; },
      };
      applyShadows(ctx, true);
    },

    onMissionLoad(ctx) { resetAll(ctx); },
    onCheckpointRestore(ctx) { resetAll(ctx); },

    frame(ctx, frameDt = 1 / 60, alpha = 0) {
      if (!rig) return;
      const dt = clamp(frameDt || 0, 0, 0.1);
      time += dt;
      const st = ctx.state, p = st.player, s = st.settings || {};
      let hidden = (st.mode !== 'playing' && st.mode !== 'cutscene') || !p.alive;
      try { if (ctx.services.cameraFx?.isCinematicActive?.()) hidden = true; } catch { /* optional */ }
      const wantId = p.slots?.[p.currentSlot]?.defId || null;
      if (!wantId) hidden = true;
      rig.visible = !hidden;
      if (hidden) { lastYaw = null; if (wantId !== curId && !swap) show(ctx, wantId); return; }

      // ---- equip / swap
      const ws = p.weaponState || {};
      if (wantId !== curId) {
        if (!cur) { show(ctx, wantId); swap = { stage: 'raise', t: 0, dur: 0.45 }; }
        else if (!swap || swap.stage === 'raise') swap = { stage: 'lower', t: swap ? Math.max(0, (1 - swap.t / swap.dur) * 0.18) : 0, dur: 0.18 };
      }
      let lowerW = 0;
      if (swap) {
        swap.t += dt;
        if (swap.stage === 'lower') {
          lowerW = easeIn(swap.t / swap.dur);
          if (swap.t >= swap.dur) {
            show(ctx, wantId);
            const def = currentDef(ctx);
            swap = { stage: 'raise', t: 0, dur: clamp((def?.equipTime ?? 0.5) - 0.18, 0.25, 1.2) };
            lowerW = 1;
          }
        } else {
          lowerW = 1 - easeOut(swap.t / swap.dur);
          if (swap.t >= swap.dur) swap = null;
        }
      } else if (ws.phase === 'switching' && ws.phaseDuration > 0) {
        lowerW = easeIn(clamp((1 - ws.timer / ws.phaseDuration) * 2, 0, 1));
      }
      if (!cur) return;

      const prof = cur.prof;
      const def = currentDef(ctx);
      const frames = handFrames(cur);
      const ads = clamp(p.ads || 0, 0, 1);
      const reduce = s.reduceMotion ? 0.3 : 1;
      const bobScale = (s.headBob ?? 1) * reduce;

      // ---- timers
      if (boltT >= -0.5 && boltT < boltDur + 1) { boltT += dt; if (boltT >= boltDur) boltT = -1; }
      if (pumpT >= -0.5 && pumpT !== -1) { pumpT += dt; if (pumpT >= 0.42) pumpT = -1; }
      if (meleeT >= 0) { meleeT += dt; if (meleeT >= 0.52) meleeT = -1; }
      if (throwT >= 0) { throwT += dt; if (throwT >= 0.75) throwT = -1; }

      // ---- pose layer (sprint / crouch / interact / air)
      tmp6.fill(0);
      const sprinting = (p.sprinting || ws.phase === 'sprinting') && p.moveSpeed > 1 && ws.phase !== 'reloading';
      if (sprinting) lerp6(tmp6, P0, prof.sprint === 'pistol' ? POSE.sprintPistol : POSE.sprintRifle, 1, 1 - ads);
      if (p.stance === 'crouch') lerp6(tmp6, P0, POSE.crouch, 1, 1 - ads * 0.8);
      if (p.interacting) lerp6(tmp6, P0, POSE.interact, 1);
      if (!p.grounded) lerp6(tmp6, P0, POSE.air, 1, 1 - ads);
      if (reduce < 1) { tmp6[5] *= 0.5; }
      pose.setTarget(tmp6); pose.step(dt);
      if (p.grounded && !prevGrounded && !ctx.events.counts?.['player:land']) { jolt.kick(1, -0.3); jolt.kick(3, -0.8); }
      prevGrounded = !!p.grounded;

      // ---- look sway (lag from yaw/pitch velocity)
      if (lastYaw === null) { lastYaw = p.yaw; lastPitch = p.pitch; }
      const yawVel = clamp(wrap(p.yaw - lastYaw) / Math.max(dt, 1e-3), -7, 7);
      const pitchVel = clamp((p.pitch - lastPitch) / Math.max(dt, 1e-3), -7, 7);
      lastYaw = p.yaw; lastPitch = p.pitch;
      const swayK = (1 - 0.86 * ads) * reduce;
      tmp6[0] = yawVel * 0.0055 * swayK; tmp6[1] = -pitchVel * 0.004 * swayK; tmp6[2] = 0;
      tmp6[3] = -pitchVel * 0.022 * swayK; tmp6[4] = -yawVel * 0.026 * swayK; tmp6[5] = yawVel * 0.032 * swayK;
      sway.setTarget(tmp6); sway.step(dt);

      // ---- movement bob (figure-8) + breathing
      const speed = p.grounded ? (p.moveSpeed || 0) : 0;
      bobAmp.t[0] = clamp(speed / 4.2, 0, 1.6); bobAmp.step(dt);
      const amp = Math.max(0, bobAmp.x[0]) * bobScale * (1 - 0.82 * ads);
      bobPhase += TAU * (speed * 0.48) * 0.5 * dt;
      const sprintMul = sprinting ? 1.6 : 1;
      const bx = Math.sin(bobPhase), by = Math.sin(bobPhase * 2);   // lemniscate (figure-8)
      const breathK = (1 - 0.72 * ads) * reduce * (1 - clamp(amp, 0, 1) * 0.6);
      const br1 = Math.sin(time * 1.25), br2 = Math.sin(time * 0.62 + 1.3);

      // ---- procedural choreography
      const throwW = computeProc(ctx, tmp6, frames, V.Lh, V.Rh, dt, alpha);
      lerp6(tmp6, P0, POSE.lowered, 1, lowerW);
      proc.setTarget(tmp6); proc.step(dt);
      recoil.step(dt); jolt.step(dt);

      // ---- assemble gun transform (camera space)
      const relief = RELIEF_BY_SCOPE[def?.scope] ?? prof.relief;
      const hip = prof.hip;
      const e = ads * ads * (3 - 2 * ads);
      const adsPx = -cur.sight.pos.x, adsPy = -cur.sight.pos.y, adsPz = -relief - cur.sight.pos.z;
      const adsK = 1 - 0.75 * e;   // additive layers fade while aiming
      const J = jolt.x, S = sway.x, Pz = pose.x, Pr = proc.x;
      // recoil is bounded so sustained fire can push the gun back but never into the lens
      const R = V.rec; for (let i = 0; i < 6; i++) R[i] = clamp(recoil.x[i], -RECOIL_MAX[i], RECOIL_MAX[i]);
      const recPitch = clamp((ws.recoil?.pitch || 0) * 0.25, -0.08, 0.08);
      const px = hip[0] + (adsPx - hip[0]) * e + Pz[0] + Pr[0] + S[0] + (bx * 0.011 * sprintMul) * amp + br2 * 0.0012 * breathK + R[0] + J[0];
      const py = hip[1] + (adsPy - hip[1]) * e + Pz[1] + Pr[1] + S[1] + (by * 0.0065 * sprintMul) * amp + br1 * 0.0022 * breathK + R[1] * adsK + J[1];
      // never closer than a hand's width inside the aimed position, whatever the layers add up to
      const pz = Math.min(hip[2] + (adsPz - hip[2]) * e + Pz[2] + Pr[2] + S[2] + R[2] * (1 - 0.35 * e) + J[2], Math.max(hip[2], adsPz) + 0.085);
      const rx = hip[3] * (1 - e) + Pz[3] + Pr[3] + S[3] + by * 0.008 * amp + Math.sin(time * 1.25 + 0.6) * 0.006 * breathK + R[3] * (1 - 0.4 * e) + J[3] * adsK + recPitch * adsK;
      const ry = hip[4] * (1 - e) + Pz[4] + Pr[4] + S[4] + bx * 0.012 * sprintMul * amp + Math.sin(time * 0.5) * 0.004 * breathK + R[4] * adsK + J[4];
      const rz = hip[5] * (1 - e) + Pz[5] + Pr[5] + S[5] + bx * 0.02 * sprintMul * amp * reduce + R[5] * adsK + J[5];
      V.e.set(rx, ry, rz, 'YXZ');
      V.q.setFromEuler(V.e);
      V.a.set(px, py, pz);
      V.m.compose(V.a, V.q, V.b.set(1, 1, 1));
      gunHolder.matrix.copy(V.m);
      gunHolder.matrixWorldNeedsUpdate = true;

      // ---- hands + arms
      if (arms) {
        const R_ = V.Rh, L_ = V.Lh;
        arms.right.setGrip(R_.radius, { open: R_.open, trigger: R_.trigger, thumb: R_.thumb });
        V.m2.compose(R_.pos, R_.quat, V.b.set(1, 1, 1)).premultiply(V.m);
        arms.setHandMatrix(arms.right, V.m2);
        if (throwW > 0) {
          // follow-through arc in camera space, blended from the gun-space support grip
          const u = clamp(throwT / 0.5, 0, 1);
          V.w.set(-0.2 + 0.16 * u, 0.06 - 0.12 * u - 0.25 * easeIn((u - 0.6) / 0.4), -0.18 - 0.32 * Math.sin(Math.PI * Math.min(1, u * 0.8)));
          V.m2.compose(L_.pos, L_.quat, V.b.set(1, 1, 1)).premultiply(V.m);
          V.a.setFromMatrixPosition(V.m2).lerp(V.w, throwW);
          V.qi.setFromRotationMatrix(V.m2).slerp(V.Tq, throwW);
          V.m2.compose(V.a, V.qi, V.b.set(1, 1, 1));
          arms.left.setGrip(0.03, { open: Math.max(L_.open, throwW * (0.4 + 0.6 * u)), thumb: 'along' });
        } else {
          V.m2.compose(L_.pos, L_.quat, V.b.set(1, 1, 1)).premultiply(V.m);
          arms.left.setGrip(L_.radius, { open: L_.open, trigger: 0, thumb: L_.thumb });
        }
        arms.setHandMatrix(arms.left, V.m2);
        // shoulders ride with the body: crouch/sprint/landing move them a little
        V.sR.set(0.21 + Pz[0] * 0.3, -0.31 + J[1] * 0.5 + Pz[1] * 0.3, 0.05);
        V.sL.set(-0.12 + Pz[0] * 0.3, -0.42 + J[1] * 0.5 + Pz[1] * 0.3, -0.1 - 0.04 * e);
        V.pR.set(0.75, -1, 0.15);
        V.pL.set(-0.55 + 0.35 * e, -1, 0.05);
        arms.solve(V.sR, V.pR, V.sL, V.pL);
      }

      // ---- lighting
      if (ctx.camera) {
        ctx.camera.getWorldQuaternion(V.qi); V.qi.invert();
        ctx.camera.getWorldPosition(V.eye);
        updateLights(ctx, dt, V.qi, V.eye);
      }
      applyShadows(ctx, false);
      prevPhase = ws.phase;
    },
  };

  function resetAll(ctx) {
    for (const sp of [pose, proc, sway, recoil, jolt, bobAmp]) sp.reset();
    reloadInfo = null; lastReloadEvent = null; boltT = -1; pumpT = -1; meleeT = -1; throwT = -1; flashT = 0;
    lastYaw = null; keyVis = 1; practicalI = 0; scanTimer = 0; occTimer = 0;
    if (cur) resetParts(cur);
    swap = cur ? { stage: 'raise', t: 0, dur: 0.5 } : null;
    const id = ctx.state.player.slots?.[ctx.state.player.currentSlot]?.defId || null;
    if (rig && id !== curId) { show(ctx, id); swap = { stage: 'raise', t: 0, dur: 0.5 }; }
  }

  function anchorPoint(ctx, name, out) {
    out.position = out.position || new THREE.Vector3();
    out.worldPosition = out.worldPosition || new THREE.Vector3();
    const obj = cur?.[name === 'muzzle' ? 'muzzle' : 'eject']?.obj || cur?.gun.getObjectByName(name);
    if (!obj || !rig) {
      // fallback: a point ahead of the main camera
      if (ctx.camera) { ctx.camera.updateMatrixWorld(); out.worldPosition.set(0.1, -0.1, -0.6).applyMatrix4(ctx.camera.matrixWorld); }
      out.position.set(0.1, -0.1, -0.6);
      return out;
    }
    rig.updateMatrixWorld(true);
    obj.getWorldPosition(out.position);
    // project through the vm camera, unproject through the main camera at the same view depth
    const vmc = ctx.vm.camera, mc = ctx.camera;
    V.a.copy(out.position).applyMatrix4(vmc.matrixWorldInverse);
    const zv = Math.min(-0.05, V.a.z);
    const tv = Math.tan((vmc.fov * Math.PI) / 360), tm = Math.tan(((mc?.fov ?? vmc.fov) * Math.PI) / 360);
    const nx = V.a.x / (-zv * tv * vmc.aspect), ny = V.a.y / (-zv * tv);
    if (mc) {
      mc.updateMatrixWorld();
      out.worldPosition.set(nx * -zv * tm * mc.aspect, ny * -zv * tm, zv).applyMatrix4(mc.matrixWorld);
    } else out.worldPosition.copy(out.position);
    return out;
  }
}
