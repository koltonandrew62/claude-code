// First-person camera for BLACK MERIDIAN (agent M3): placement, feel and cinematics.
//
// Every frame the camera is rebuilt from the simulation (never stored in state):
//   eye      interpolated feet (prevPos -> pos by alpha) + smoothed eye height
//   look     player yaw / pitch (recoil is already applied to pitch by the weapons system)
//   layers   trauma shake (gradient noise), landing dip, damage flinch, head bob,
//            strafe/slide tilt, death fall, sprint/slide FOV, ADS FOV, FOV kicks
// Cinematics (cinematics.js) take over the camera while active and hand it back on the
// exact first-person pose, so there is never a pop.
//
// Settings honoured: fov (vertical degrees, per the settings schema), reduceMotion, cameraShake,
// headBob. Weapon adsFov values are in the same vertical degrees.
// Service: ctx.services.cameraFx = { addTrauma, kickFov, playCinematic, ... }.
// View-only system: it is never created in headless runs, and nothing here touches the DOM
// at import time.
import * as THREE from 'three';
import { createCinematicDirector, createNoise1D, clamp, clamp01 } from './cinematics.js';

const DEG = Math.PI / 180;
const damp = (a, b, lambda, dt) => a + (b - a) * (1 - Math.exp(-lambda * dt));

// trauma added by a single player shot, per weapon (shake = trauma^2)
const FIRE_TRAUMA = { rifle: 0.11, smg: 0.085, lmg: 0.12, pistol: 0.1, shotgun: 0.3, sniper: 0.3 };
const FIRE_CAP = { shotgun: 0.5, sniper: 0.5 };

/** Damped spring (semi-implicit Euler, sub-stepped). x is the offset, v its velocity. */
function spring(k, zeta) { return { x: 0, v: 0, k, c: 2 * zeta * Math.sqrt(k), w: Math.sqrt(k) }; }
function stepSpring(s, dt) {
  const n = Math.max(1, Math.ceil(dt / (1 / 120)));
  const h = dt / n;
  for (let i = 0; i < n; i++) { s.v += (-s.k * s.x - s.c * s.v) * h; s.x += s.v * h; }
  if (Math.abs(s.x) < 1e-6 && Math.abs(s.v) < 1e-5) { s.x = 0; s.v = 0; }
}
/** Velocity impulse that peaks at roughly `peak` (same units as x). */
function punch(s, peak) { s.v += peak * s.w * 1.75; }
function resetSpring(s) { s.x = 0; s.v = 0; }

export function createCameraFxSystem() {
  let ctxRef = null;
  let director = null;
  const unsubs = [];

  // ---- effect state (view-only, rebuilt on mission load / checkpoint restore)
  const fx = {
    time: 0,
    trauma: 0,
    eyeH: null,
    lastFeet: new THREE.Vector3(),
    haveFeet: false,
    sprint: 0,
    slide: 0,
    ads: 0,
    strafeRoll: 0,
    bobPhase: 0,
    bobWeight: 0,
    deathT: 0,
    kicks: [],                 // {amount, dur, t}
    pitch: spring(95, 0.55),   // flinch / landing nod (radians)
    yaw: spring(95, 0.6),
    roll: spring(80, 0.5),
    dropY: spring(150, 0.72),  // landing dip (metres)
  };
  const noise = [];
  const live = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), fov: 60 };
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const right = new THREE.Vector3(), feet = new THREE.Vector3();

  const settings = () => ctxRef?.state?.settings || {};
  const motionScale = () => (settings().reduceMotion ? 0.35 : 1);
  const shakeScale = () => clamp(Number(settings().cameraShake ?? 1), 0, 1) * (settings().reduceMotion ? 0.35 : 1);

  function resetFx() {
    fx.trauma = 0; fx.eyeH = null; fx.haveFeet = false; fx.sprint = 0; fx.slide = 0; fx.strafeRoll = 0;
    fx.bobWeight = 0; fx.deathT = 0; fx.kicks.length = 0;
    resetSpring(fx.pitch); resetSpring(fx.yaw); resetSpring(fx.roll); resetSpring(fx.dropY);
  }

  function addTrauma(amount, cap = 1) {
    const a = Number(amount);
    if (!(a > 0)) return;
    if (fx.trauma >= cap) return;
    fx.trauma = Math.min(cap, fx.trauma + a);
  }

  function kickFov(deg, seconds = 0.35) {
    const d = Number(deg), s = Math.max(0.05, Number(seconds) || 0.35);
    if (!Number.isFinite(d) || d === 0) return;
    if (fx.kicks.length > 12) fx.kicks.shift();
    fx.kicks.push({ amount: clamp(d, -25, 25), dur: s, t: 0 });
  }

  function kickValue(k) {
    const attack = Math.min(0.07, k.dur * 0.25);
    if (k.t < attack) return k.amount * (k.t / attack);
    const r = clamp01((k.t - attack) / (k.dur - attack));
    return k.amount * (1 - r) * (1 - r);
  }

  /** Player's yaw-relative frame for directional reactions. */
  function localDir(dir) {
    const p = ctxRef.state.player;
    const fx_ = -Math.sin(p.yaw), fz = -Math.cos(p.yaw);
    const rx = Math.cos(p.yaw), rz = -Math.sin(p.yaw);
    const l = Math.hypot(dir.x, dir.z) || 1;
    return { front: (dir.x * fx_ + dir.z * fz) / l, side: (dir.x * rx + dir.z * rz) / l };
  }

  // ---- event reactions
  function onExplosion(e) {
    if (!e?.position) return;
    const cam = ctxRef.camera;
    const from = cam ? cam.position : ctxRef.state.player.pos;
    const d = Math.hypot(e.position.x - from.x, (e.position.y || 0) - from.y, e.position.z - from.z);
    const r = Math.max(1, Number(e.radius) || 5);
    const reach = r * 4.5 + 14;
    const k = clamp01(1 - d / reach);
    if (k <= 0) return;
    addTrauma(Math.pow(k, 1.5) * 1.05);
    const m = motionScale();
    if (d < r * 2.5) {
      const near = clamp01(1 - d / (r * 2.5));
      if (!settings().reduceMotion) kickFov(5 * near, 0.65);
      // blast pushes the head away from the source
      const ld = localDir({ x: from.x - e.position.x, z: from.z - e.position.z });
      punch(fx.pitch, (2.5 * DEG + 2 * DEG * near) * m * (ld.front >= 0 ? 0.6 : 1));
      punch(fx.roll, -ld.side * 3.5 * DEG * near * m);
    }
  }

  function onDamaged(e) {
    const amount = Math.max(0, Number(e?.amount) || 0);
    addTrauma(clamp(0.14 + (amount / 60) * 0.45, 0.14, 0.55));
    const m = motionScale();
    const mag = clamp(1.4 + amount * 0.06, 1.4, 5) * DEG * m;
    const dir = e?.fromDir;
    if (dir && Number.isFinite(dir.x) && Number.isFinite(dir.z) && Math.hypot(dir.x, dir.z) > 1e-3) {
      const { front, side } = localDir(dir);
      // the hit knocks the head away from where it came from: roll and turn off the side,
      // nod back from the front, nod forward from behind
      punch(fx.roll, side * mag * 1.2);
      punch(fx.yaw, side * mag * 0.45);
      punch(fx.pitch, front * mag * 0.55);
    } else {
      punch(fx.pitch, mag * 0.4);
    }
  }

  function onLand(e) {
    const fs = clamp(Number(e?.fallSpeed) || 0, 0, 22);
    const m = motionScale();
    punch(fx.dropY, -Math.min(0.02 + fs * 0.011, 0.24) * m);
    punch(fx.pitch, -Math.min(0.25 + fs * 0.16, 3.2) * DEG * m);
    if (fs > 9) addTrauma((fs - 9) * 0.035);
  }

  function onJump() { punch(fx.pitch, 0.35 * DEG * motionScale()); }

  function onFired(e) {
    if (!e || e.shooter !== 'player') return;
    const id = e.weaponId;
    const ads = ctxRef.state.player.ads || 0;
    const t = (FIRE_TRAUMA[id] ?? 0.09) * (1 - 0.45 * ads) * (e.suppressed ? 0.8 : 1);
    addTrauma(t, FIRE_CAP[id] ?? 0.38);
    if ((id === 'shotgun' || id === 'sniper') && !settings().reduceMotion) kickFov(1.4 * (1 - 0.6 * ads), 0.22);
  }

  function onFlash(e) { addTrauma(0.22 * clamp01(Number(e?.intensity) || 0)); }

  // ---- first-person pose
  function computeFirstPerson(ctx, dt, alpha) {
    const p = ctx.state.player;
    const s = settings();
    const m = motionScale();
    const frozen = ctx.state.mode === 'paused';
    const edt = frozen ? 0 : dt;
    fx.time += edt;

    const a = clamp01(Number.isFinite(alpha) ? alpha : 1);
    const pp = p.prevPos || p.pos;
    feet.set(pp.x + (p.pos.x - pp.x) * a, (pp.y || 0) + ((p.pos.y || 0) - (pp.y || 0)) * a, pp.z + (p.pos.z - pp.z) * a);
    const teleported = !fx.haveFeet || feet.distanceToSquared(fx.lastFeet) > 16;
    fx.lastFeet.copy(feet); fx.haveFeet = true;

    const targetEye = Number.isFinite(p.eyeHeight) ? p.eyeHeight : 1.65;
    fx.eyeH = teleported || fx.eyeH == null ? targetEye : damp(fx.eyeH, targetEye, 22, edt);

    // blends
    const moving = (p.moveSpeed || 0) > 0.4 && p.grounded !== false;
    fx.sprint = damp(fx.sprint, p.sprinting && moving ? 1 : 0, 6, edt);
    fx.slide = damp(fx.slide, p.sliding ? 1 : 0, 9, edt);
    const ads = clamp01(Number(p.ads) || 0);
    fx.ads = ads;

    // springs
    stepSpring(fx.pitch, edt); stepSpring(fx.yaw, edt); stepSpring(fx.roll, edt); stepSpring(fx.dropY, edt);

    // head bob (distance-driven, fades in/out smoothly)
    const bobScale = clamp(Number(s.headBob ?? 1), 0, 1) * (s.reduceMotion ? 0 : 1);
    fx.bobWeight = damp(fx.bobWeight, moving && !p.sliding ? 1 : 0, 7, edt);
    fx.bobPhase += (edt * (p.moveSpeed || 0) / 1.45) * Math.PI;
    const bobAmp = (0.014 + 0.016 * fx.sprint) * clamp((p.moveSpeed || 0) / 4.5, 0, 1.3) * fx.bobWeight * bobScale * (1 - 0.8 * ads);
    const bobY = -bobAmp * (0.5 - 0.5 * Math.cos(2 * fx.bobPhase));
    const bobX = bobAmp * 0.55 * Math.sin(fx.bobPhase);
    const bobRoll = (bobAmp / 0.03) * 0.25 * DEG * Math.sin(fx.bobPhase);

    // strafe lean + slide tilt
    const rx = Math.cos(p.yaw), rz = -Math.sin(p.yaw);
    const lateral = p.vel ? p.vel.x * rx + p.vel.z * rz : 0;
    fx.strafeRoll = damp(fx.strafeRoll, -clamp(lateral / 6, -1, 1) * 0.7 * DEG * bobScale, 8, edt);
    const slideRoll = fx.slide * 4.5 * DEG * (s.reduceMotion ? 0.25 : 1);

    // trauma shake
    fx.trauma = Math.max(0, fx.trauma - edt * 0.9);
    const shake = fx.trauma * fx.trauma * shakeScale();
    let sp = 0, sy = 0, sr = 0, sx = 0, sv = 0;
    if (shake > 1e-5) {
      const t = fx.time * 15;
      const n = (i, o) => 0.72 * noise[i](t + o) + 0.28 * noise[i](t * 2.3 + o + 17.3);
      sp = n(0, 0) * 2.4 * DEG * shake;
      sy = n(1, 41) * 2.4 * DEG * shake;
      sr = n(2, 83) * 3.4 * DEG * shake;
      sx = n(3, 127) * 0.045 * shake;
      sv = n(4, 191) * 0.045 * shake;
    }

    // death: the view drops and rolls onto its side
    if (p.alive === false) fx.deathT += edt; else fx.deathT = 0;
    const death = fx.deathT > 0 ? 1 - Math.pow(1 - clamp01(fx.deathT / 1.15), 3) : 0;

    const eyeH = fx.eyeH + (0.3 - fx.eyeH) * death;
    right.set(rx, 0, rz);
    live.position.set(feet.x, feet.y + eyeH + bobY + fx.dropY.x + sv, feet.z)
      .addScaledVector(right, bobX + sx);

    const pitch = clamp(p.pitch + fx.pitch.x + sp - death * 0.22, -Math.PI / 2 + 0.01, Math.PI / 2 - 0.01);
    const yaw = p.yaw + fx.yaw.x + sy;
    const roll = fx.roll.x + sr + bobRoll + fx.strafeRoll + slideRoll + death * 1.05 * (s.reduceMotion ? 0.3 : 1);
    euler.set(pitch, yaw, roll, 'YXZ');
    live.quaternion.setFromEuler(euler);

    // FOV (vertical degrees)
    const base = clamp(Number(s.fov) || 70, 35, 110);
    const sprintAdd = s.reduceMotion ? 0 : 6 * fx.sprint;
    const slideAdd = s.reduceMotion ? 0 : 3 * fx.slide;
    const hip = base + sprintAdd + slideAdd;
    let adsH = null;
    try { adsH = Number(ctx.services.weapons?.currentDef?.()?.adsFov); } catch { adsH = null; }
    if (!Number.isFinite(adsH) || adsH <= 0) adsH = base * 0.8;
    adsH = Math.min(adsH, hip);
    const adsT = ads * ads * (3 - 2 * ads);
    let kick = 0;
    for (let i = fx.kicks.length - 1; i >= 0; i--) {
      const k = fx.kicks[i];
      k.t += edt;
      if (k.t >= k.dur) { fx.kicks.splice(i, 1); continue; }
      kick += kickValue(k);
    }
    kick = clamp(kick, -20, 20) * (1 - 0.7 * adsT) * (s.reduceMotion ? 0.25 : 1);
    live.fov = clamp(hip + (adsH - hip) * adsT + kick, 4, 120);
    return live;
  }

  const system = {
    name: 'cameraFx',
    runsInCutscene: false,

    init(ctx) {
      ctxRef = ctx;
      for (let i = 0; i < 5; i++) noise.push(createNoise1D(Math.random()));
      director = createCinematicDirector(ctx, { firstPerson: () => live });

      ctx.services.cameraFx = {
        /** Add camera trauma 0..1 (shake = trauma^2, decays ~1/s). */
        addTrauma: (amount) => addTrauma(amount),
        /** Additive FOV punch in degrees (vertical) that eases out over `seconds`. */
        kickFov: (deg, seconds) => kickFov(deg, seconds),
        /**
         * Play a camera move or a cut scene; onDone runs once when it ends (finished, skipped or
         * aborted). Queues if another is playing.
         *   one move: {shot:'flyIn'|'orbit'|'pan'|'dolly'|'track'|'closeup'|'static', marker, duration, ...}
         *   scene:    {shots:[{shot, marker, duration, fov?, from?, to?, lookAt?, focus?}, ...],
         *              actors:[{character, marker, pose?}]}   hard cuts, temporary figures, fades
         * The full format is documented at the top of cinematics.js.
         * Optional spec: from/to or markers:[a,b] (pan), radius/height/sweep (orbit), side (+1/-1),
         * fov (vertical deg lens), titleCard:false, actCard:false, returnCut:true.
         */
        playCinematic: (spec, onDone) => director.play(spec || {}, onDone),
        skipCinematic: () => director.skip(),
        /** Debug / tools: jump to `seconds` into the running scene. */
        seekCinematic: (seconds) => director.seek(seconds),
        get cinematicActive() { return director.active; },
        isCinematicActive: () => director.active,
        isCinematic: () => director.active,   // the viewmodel asks under this name
        currentCinematic: () => director.current,
        /** Show the mission title card now (debug, menus). */
        showMissionTitle: (mission, opts) => director.showMissionTitle(mission, opts),
        get trauma() { return fx.trauma; },
      };

      const on = (type, fn) => { const off = ctx.events.on(type, fn); unsubs.push(off); };
      on('explosion', onExplosion);
      on('player:damaged', onDamaged);
      on('player:land', onLand);
      on('player:jump', onJump);
      on('weapon:fired', onFired);
      on('flashbang', onFlash);
      on('mission:start', () => director.onMissionStart());
      on('mode:changed', (e) => director.onModeChanged(e));

      if (ctx.camera) { ctx.camera.rotation.order = 'YXZ'; }
    },

    onMissionLoad() { resetFx(); director?.onMissionLoad(); },
    onCheckpointRestore() { resetFx(); director?.onCheckpointRestore(); },

    frame(ctx, frameDt, alpha) {
      const cam = ctx.camera;
      const p = ctx.state?.player;
      if (!cam || !p || !p.pos) return;
      const dt = clamp(Number(frameDt) || 0, 0, 0.1);
      try {
        computeFirstPerson(ctx, dt, alpha);
      } catch (err) {
        // never leave the camera somewhere odd because one effect misbehaved
        console.error('[cameraFx] first-person pose failed', err);
        live.position.set(p.pos.x, (p.pos.y || 0) + 1.65, p.pos.z);
        live.quaternion.setFromEuler(euler.set(p.pitch || 0, p.yaw || 0, 0, 'YXZ'));
        live.fov = Number(settings().fov) || 70;
      }
      if (director.frame(clamp(Number(frameDt) || 0, 0, 0.25), cam, clamp(Number(frameDt) || 0, 0, 1))) return;
      cam.position.copy(live.position);
      cam.quaternion.copy(live.quaternion);
      director.setFov(cam, live.fov);
    },

    dispose() { while (unsubs.length) unsubs.pop()(); director?.dispose(); },
  };
  return system;
}
