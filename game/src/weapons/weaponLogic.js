// Pure weapon handling (O1): fire timing, recoil, spread, damage, reload, ADS, switching,
// sprint-to-fire and melee. No DOM, no three.js, no world access; randomness only through
// an injected seeded rng ({ next() }). The sim system (weaponSystem.js) feeds input in and
// turns the returned shots/events into raycasts and bus events, so everything here is
// unit-testable (tests/weapons.test.js).
//
// Conventions: angles in DEGREES unless the name says otherwise; player yaw/pitch in
// radians (+yaw turns left, +pitch looks up). Recoil "yaw" in degrees is +right.
import { WEAPONS, MELEE, SURFACE_PENETRATION } from './weaponDefs.js';

const DEG = Math.PI / 180;
const TAU = Math.PI * 2;
export const FIRE_BUFFER = 0.12;      // semi/bolt/pump: a click this early still fires when ready
export const KICK_DECAY = 9;          // ws.kick (visual impulse 1 -> 0) per second
export const RECOVERY_DELAY = 0.06;   // after the fire interval, before recoil/bloom recover
export const SHOT_RESET = 0.16;       // after the fire interval, before the spray pattern restarts
export const WALK_SPEED = 4.2;        // m/s used to normalise moveSpread
export const PITCH_LIMIT = 1.45;      // matches the player controller clamp
export const ENEMY_RADIUS = 0.35;

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const lerp = (a, b, t) => a + (b - a) * t;

export function getDef(defOrId) {
  if (!defOrId) return null;
  return typeof defOrId === 'string' ? (WEAPONS[defOrId] || null) : defOrId;
}

// ---------------------------------------------------------------------------------------
// instances & state
// ---------------------------------------------------------------------------------------

/** A carried weapon: {defId, ammo, reserve}. Unknown ids return null. */
export function createWeaponInstance(defId, opts = {}) {
  const d = WEAPONS[defId];
  if (!d) return null;
  return {
    defId,
    ammo: opts.ammo ?? d.magSize,
    reserve: opts.reserve ?? d.startReserve ?? Math.round(d.reserveMax * 0.6),
  };
}

/** Full weapon state (superset of the contractual state.player.weaponState). JSON-safe. */
export function createWeaponState() {
  return {
    phase: 'idle',          // idle|firing|cycling|reloading|switching|sprinting|meleeing
    stage: null,            // switching: 'out'|'in'; reloading: 'mag'|'start'|'shell'|'end'
    timer: 0,
    phaseDuration: 0,
    cooldown: 0,
    bloom: 0,
    spread: 0,              // current cone half-angle in degrees (HUD crosshair)
    recoil: { pitch: 0, yaw: 0 }, // recoverable camera offset in radians (same sign as applied)
    burstLeft: 0,
    shotIndex: 0,           // shots in the current spray (drives the recoil pattern)
    roundCount: 0,          // total rounds fired (tracer cadence)
    lastShotTick: -9999,
    sinceShot: 99,
    fireBuffer: 0,
    dryFired: false,
    sprintBlock: 0,         // seconds until the weapon can fire after a sprint
    meleeCooldown: 0,
    switchTo: -1,
    reloadEmpty: false,
    reloadInterrupt: false,
    adsToggled: false,
    kick: 0,                // 0..1 visual impulse for viewmodel/camera, 1 on each shot
    barkCooldown: 0,
    pitchRef: null,
    yawRef: null,
  };
}

/** Fill any missing fields (old snapshots, the bare state.js default). Mutates and returns ws. */
export function ensureWeaponState(ws) {
  const d = createWeaponState();
  for (const k of Object.keys(d)) if (!(k in ws) || ws[k] === undefined) ws[k] = d[k];
  if (!ws.recoil || typeof ws.recoil !== 'object') ws.recoil = { pitch: 0, yaw: 0 };
  return ws;
}

export const fireInterval = (def) => 60 / Math.max(1, def.rpm);

// ---------------------------------------------------------------------------------------
// damage
// ---------------------------------------------------------------------------------------

/** Damage of one projectile/pellet at a distance (linear falloff between start and end). */
export function damageAtDistance(def, dist, headshot = false) {
  const d = def.damage;
  let dmg = d.base;
  if (dist > d.falloffStart) {
    const span = Math.max(1e-6, d.falloffEnd - d.falloffStart);
    const t = Math.min(1, (dist - d.falloffStart) / span);
    dmg = Math.max(d.minDamage, d.base - (d.base - d.minDamage) * t);
  }
  return headshot ? dmg * d.headMult : dmg;
}

/** Final damage for a bullet hit, including penetration loss and lethal headshots. */
export function hitDamage(def, dist, headshot, mult = 1) {
  let dmg = damageAtDistance(def, dist, headshot) * mult;
  if (headshot && def.headshotLethal) dmg = Math.max(dmg, 1000);
  return dmg;
}

/** Metres of a surface this weapon can punch through. */
export function penetrationDepth(def, surface) {
  const k = SURFACE_PENETRATION[surface] ?? 0.4;
  return Math.max(0, (def.penetration || 0) * k);
}

// ---------------------------------------------------------------------------------------
// spread & bloom
// ---------------------------------------------------------------------------------------

/**
 * Cone half-angle (degrees) for the next shot.
 * s: { ads 0..1, moveSpeed m/s, grounded, crouched, sprinting, sprintBlock s, bloom deg }
 */
export function computeSpread(def, s = {}) {
  const a = clamp(s.ads ?? 0, 0, 1);
  let sp = lerp(def.hipSpread, def.adsSpread, a * a);
  const mv = clamp((s.moveSpeed ?? 0) / WALK_SPEED, 0, 1.6);
  sp += def.moveSpread * mv * lerp(1, def.adsMoveSpreadMult, a);
  if (s.grounded === false) sp += def.airSpread * lerp(1, 0.5, a);
  if (s.sprinting) sp += def.sprintSpread;
  else if ((s.sprintBlock ?? 0) > 0) sp += def.sprintSpread * clamp(s.sprintBlock / Math.max(1e-3, def.sprintToFire), 0, 1);
  sp += (s.bloom ?? 0) * lerp(1, def.adsBloomMult, a);
  if (s.crouched && s.grounded !== false) sp *= def.crouchMult;
  return Math.max(0, sp);
}

export const addBloom = (bloom, def) => Math.min(def.bloomMax, bloom + def.bloomPerShot);
export const recoverBloom = (bloom, def, dt) => Math.max(0, bloom - def.bloomRecovery * dt);

function basis(dir) {
  const up = Math.abs(dir.y) > 0.99 ? { x: 0, y: 0, z: 1 } : { x: 0, y: 1, z: 0 };
  // right = dir x up
  let rx = dir.y * up.z - dir.z * up.y, ry = dir.z * up.x - dir.x * up.z, rz = dir.x * up.y - dir.y * up.x;
  const rl = Math.hypot(rx, ry, rz) || 1; rx /= rl; ry /= rl; rz /= rl;
  // up2 = right x dir
  const ux = ry * dir.z - rz * dir.y, uy = rz * dir.x - rx * dir.z, uz = rx * dir.y - ry * dir.x;
  return { r: { x: rx, y: ry, z: rz }, u: { x: ux, y: uy, z: uz } };
}

/** Offset a unit direction by tangent-plane amounts (a right, b up) and renormalise. */
export function offsetDir(dir, a, b) {
  const { r, u } = basis(dir);
  const x = dir.x + r.x * a + u.x * b, y = dir.y + r.y * a + u.y * b, z = dir.z + r.z * a + u.z * b;
  const l = Math.hypot(x, y, z) || 1;
  return { x: x / l, y: y / l, z: z / l };
}

/** Angle between two unit vectors in degrees. */
export const angleBetweenDeg = (a, b) => Math.acos(clamp(a.x * b.x + a.y * b.y + a.z * b.z, -1, 1)) / DEG;

/** Random direction inside a cone (slightly centre-weighted). Always consumes 2 rng draws. */
export function spreadDir(dir, spreadDeg, rng) {
  const theta = rng.next() * TAU;
  const u = rng.next();
  if (!(spreadDeg > 0)) return { x: dir.x, y: dir.y, z: dir.z };
  const r = Math.tan(spreadDeg * DEG) * Math.pow(u, 0.7);
  return offsetDir(dir, Math.cos(theta) * r, Math.sin(theta) * r);
}

/**
 * Shotgun pattern: one centre pellet plus a ring at alternating radii, rotated randomly per
 * shot with small per-pellet jitter. The whole pattern is first offset by the weapon spread.
 */
export function pelletDirections(dir, def, spreadDeg, ads, rng) {
  const n = Math.max(1, def.pellets | 0);
  const center = spreadDir(dir, spreadDeg, rng);
  const radius = Math.tan(def.pelletSpread * lerp(1, def.adsPelletMult, clamp(ads, 0, 1)) * DEG);
  const rot = rng.next() * TAU;
  const out = [];
  for (let i = 0; i < n; i++) {
    let a = 0, b = 0;
    if (i > 0) {
      const ring = n - 1;
      const ang = rot + ((i - 1) / ring) * TAU;
      const rr = radius * (i % 2 ? 1 : 0.62);
      a = Math.cos(ang) * rr; b = Math.sin(ang) * rr;
    }
    a += (rng.next() * 2 - 1) * radius * 0.16;
    b += (rng.next() * 2 - 1) * radius * 0.16;
    out.push(offsetDir(center, a, b));
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// recoil
// ---------------------------------------------------------------------------------------

function phaseFromId(id) {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return ((h >>> 0) / 4294967296) * TAU;
}

/** The learnable, deterministic part of the recoil for shot i of a spray (degrees). */
export function recoilPattern(def, i) {
  const r = def.recoil;
  const ramp = 1 + (r.ramp || 0) * Math.min(i, r.rampShots || 1) / Math.max(1, r.rampShots || 1);
  const pitch = r.vertical * (i === 0 ? (r.firstShotMult ?? 1) : 1) * ramp;
  const yaw = r.horizontal * ((r.bias || 0) + Math.sin(i * (r.drift || 0) + phaseFromId(def.id || '')));
  return { pitch, yaw };
}

/** Pattern + seeded jitter, scaled for ADS/crouch. Degrees; pitch + = up, yaw + = right. */
export function recoilKick(def, shotIndex, rng, { ads = 0, crouched = false } = {}) {
  const r = def.recoil;
  const base = recoilPattern(def, shotIndex);
  const jp = rng ? (rng.next() * 2 - 1) * r.jitter * 0.5 : 0;
  const jy = rng ? (rng.next() * 2 - 1) * r.jitter : 0;
  const m = lerp(1, r.adsMult ?? 1, clamp(ads, 0, 1)) * (crouched ? (r.crouchMult ?? 1) : 1);
  return { pitch: Math.max(r.vertical * 0.25, base.pitch + jp) * m, yaw: (base.yaw + jy) * m };
}

/** Apply a kick to the player's view and bank the recoverable part in ws.recoil (radians). */
export function applyRecoil(p, ws, def, kick) {
  const before = p.pitch;
  p.pitch = clamp(p.pitch + kick.pitch * DEG, -PITCH_LIMIT, PITCH_LIMIT);
  const dp = p.pitch - before;
  const dy = -kick.yaw * DEG; // +right recoil turns the view right = negative yaw
  p.yaw += dy;
  const f = def.recoil.recoverFraction ?? 0.7;
  ws.recoil.pitch += dp * f;
  ws.recoil.yaw += dy * f;
  return { pitch: dp, yaw: dy };
}

/** Exponential recovery of the banked offset. Returns the radians to remove from the view. */
export function recoverRecoil(rec, def, dt) {
  const k = 1 - Math.exp(-(def.recoil.recovery || 0) * dt);
  const dp = rec.pitch * k, dy = rec.yaw * k;
  rec.pitch -= dp; rec.yaw -= dy;
  if (Math.abs(rec.pitch) < 1e-7) rec.pitch = 0;
  if (Math.abs(rec.yaw) < 1e-7) rec.yaw = 0;
  return { pitch: dp, yaw: dy };
}

/** The player pulling against the recoil spends the banked recovery (no over-correction). */
export function consumeCounterAim(rec, dPitch, dYaw) {
  if (rec.pitch > 0 && dPitch < 0) rec.pitch = Math.max(0, rec.pitch + dPitch);
  else if (rec.pitch < 0 && dPitch > 0) rec.pitch = Math.min(0, rec.pitch + dPitch);
  if (rec.yaw > 0 && dYaw < 0) rec.yaw = Math.max(0, rec.yaw + dYaw);
  else if (rec.yaw < 0 && dYaw > 0) rec.yaw = Math.min(0, rec.yaw + dYaw);
}

// ---------------------------------------------------------------------------------------
// ADS, movement
// ---------------------------------------------------------------------------------------

/** Linear blend: 0 -> 1 takes def.adsTime; 1 -> 0 takes adsTime * adsOutMult. */
export function stepAds(ads, target, def, dt) {
  const inT = Math.max(1e-3, def.adsTime), outT = Math.max(1e-3, def.adsTime * (def.adsOutMult ?? 0.75));
  if (target > ads) return Math.min(target, ads + dt / inT);
  if (target < ads) return Math.max(target, ads - dt / outT);
  return ads;
}

/** Movement speed multiplier for the player controller (weapon weight x ADS). */
export function moveSpeedMultiplier(def, ads = 0) {
  if (!def) return 1;
  return def.moveMult * lerp(1, def.adsMoveMult, clamp(ads, 0, 1));
}

// ---------------------------------------------------------------------------------------
// reload
// ---------------------------------------------------------------------------------------

/** Rounds the weapon holds after a reload (closed-bolt tactical reloads keep one chambered). */
export const magCapacity = (def, ammoBefore) => def.magSize + (def.chamberPlusOne && ammoBefore > 0 ? 1 : 0);

export function canReload(def, slot, infinite = false) {
  if (!def || !slot) return false;
  return slot.ammo < def.magSize && (infinite || slot.reserve > 0);
}

/** Time of a full reload from this state (shell weapons: whole sequence to a full tube). */
export function reloadDuration(def, ammo, reserve = Infinity) {
  if (def.reloadKind === 'shell') {
    const shells = Math.min(def.magSize - ammo, reserve);
    return def.reloadStartTime + shells * def.shellTime + (ammo === 0 ? def.reloadEndEmptyTime : def.reloadEndTime);
  }
  return ammo === 0 ? def.reloadEmptyTime : def.reloadTime;
}

function setPhase(ws, phase, stage, dur) {
  ws.phase = phase; ws.stage = stage; ws.timer = dur; ws.phaseDuration = dur;
}
function toIdle(ws) { setPhase(ws, 'idle', null, 0); }
function toStage(ws, stage, dur) { ws.stage = stage; ws.timer += dur; ws.phaseDuration = dur; }

export function startReload(ws, def, slot) {
  ws.reloadEmpty = slot.ammo === 0;
  ws.reloadInterrupt = false;
  ws.burstLeft = 0;
  if (def.reloadKind === 'shell') setPhase(ws, 'reloading', 'start', def.reloadStartTime);
  else setPhase(ws, 'reloading', 'mag', ws.reloadEmpty ? def.reloadEmptyTime : def.reloadTime);
  return { type: 'reload:start', weaponId: def.id, empty: ws.reloadEmpty };
}

/** Advance a reload. Mag reloads commit at the end; shell reloads add one per shellTime. */
export function stepReload(ws, def, slot, dt, infinite = false) {
  const evs = [];
  ws.timer -= dt;
  let guard = 0;
  while (ws.phase === 'reloading' && ws.timer <= 1e-9 && guard++ < 64) {
    if (ws.stage === 'mag') {
      const need = Math.max(0, magCapacity(def, slot.ammo) - slot.ammo);
      const n = infinite ? need : Math.min(need, slot.reserve);
      slot.ammo += n;
      if (!infinite) slot.reserve -= n;
      const empty = ws.reloadEmpty;
      toIdle(ws);
      evs.push({ type: 'reload:end', weaponId: def.id, empty });
    } else if (ws.stage === 'start') {
      const nothingToLoad = slot.ammo >= def.magSize || (!infinite && slot.reserve <= 0);
      if ((ws.reloadInterrupt && slot.ammo > 0) || nothingToLoad) toStage(ws, 'end', ws.reloadEmpty ? def.reloadEndEmptyTime : def.reloadEndTime);
      else toStage(ws, 'shell', def.shellTime);
    } else if (ws.stage === 'shell') {
      slot.ammo += 1;
      if (!infinite) slot.reserve -= 1;
      evs.push({ type: 'reload:shell', weaponId: def.id, ammo: slot.ammo });
      const done = slot.ammo >= def.magSize || (!infinite && slot.reserve <= 0) || ws.reloadInterrupt;
      if (done) toStage(ws, 'end', ws.reloadEmpty ? def.reloadEndEmptyTime : def.reloadEndTime);
      else toStage(ws, 'shell', def.shellTime);
    } else { // 'end'
      const interrupted = ws.reloadInterrupt, empty = ws.reloadEmpty;
      toIdle(ws);
      ws.reloadInterrupt = false;
      if (interrupted) ws.fireBuffer = FIRE_BUFFER; // the shot that interrupted goes off as soon as we're ready
      evs.push({ type: 'reload:end', weaponId: def.id, empty, interrupted });
    }
  }
  return evs;
}

export function cancelReload(ws, def) {
  ws.reloadInterrupt = false;
  toIdle(ws);
  return { type: 'reload:cancel', weaponId: def?.id };
}

// ---------------------------------------------------------------------------------------
// switching
// ---------------------------------------------------------------------------------------

export function beginSwitch(ws, fromDef, toSlot) {
  setPhase(ws, 'switching', 'out', fromDef.holsterTime);
  ws.switchTo = toSlot;
  ws.burstLeft = 0;
  ws.adsToggled = false;
}

/** Raise a weapon (loadout start, pickup, second half of a switch). */
export function beginEquip(ws, def) {
  setPhase(ws, 'switching', 'in', def.equipTime);
  ws.switchTo = -1;
  ws.cooldown = 0;
  ws.bloom = 0;
  ws.shotIndex = 0;
  ws.burstLeft = 0;
  ws.reloadInterrupt = false;
}

// ---------------------------------------------------------------------------------------
// melee
// ---------------------------------------------------------------------------------------

/**
 * Nearest living enemy in front of `feet` (player feet position) within range of its surface.
 * opts: { range, coneDeg, radius, maxDy }
 */
export function findMeleeTarget(feet, yaw, enemies, opts = {}) {
  const range = opts.range ?? MELEE.range;
  const cosCone = Math.cos((opts.coneDeg ?? MELEE.coneDeg) * DEG);
  const radius = opts.radius ?? ENEMY_RADIUS;
  const maxDy = opts.maxDy ?? 1.2;
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  let best = null, bestD = Infinity;
  for (const e of enemies || []) {
    if (!e || !e.alive || !e.pos) continue;
    const dx = e.pos.x - feet.x, dz = e.pos.z - feet.z;
    if (Math.abs((e.pos.y || 0) - (feet.y || 0)) > maxDy) continue;
    const d = Math.hypot(dx, dz);
    if (d - radius > range) continue;
    if (d > 1e-3 && (dx * fx + dz * fz) / d < cosCone) continue;
    if (d < bestD) { bestD = d; best = e; }
  }
  return best;
}

// ---------------------------------------------------------------------------------------
// the per-tick state machine
// ---------------------------------------------------------------------------------------

/**
 * Advance the player's weapon by one sim tick.
 * p   — player-like object: { slots, currentSlot, weaponState, ads, pitch, yaw, sprinting,
 *        moveSpeed, grounded, stance, alive }. Mutated (ammo, ads, pitch/yaw recoil, state).
 * inp — { fireDown, firePressed, adsDown, adsPressed, toggleAds, reloadPressed, meleePressed,
 *        switchTo (slot index or -1), sprinting?, moveSpeed?, grounded?, crouched?, busy? }
 * rng — seeded { next() } (spread/recoil jitter)
 * opts — { infiniteAmmo, tick }
 * Returns { shots:[{yaw, pitch, spread, shotIndex, ads, tracer}], events:[{type, ...}] }.
 * Event types: switched, reload:start, reload:shell, reload:end, reload:cancel, empty, melee.
 * Each shot's yaw/pitch is the aim BEFORE that shot's recoil was applied.
 */
export function stepWeapon(p, inp = {}, dt = 1 / 60, rng = null, opts = {}) {
  const out = { shots: [], events: [] };
  const ws = ensureWeaponState(p.weaponState || (p.weaponState = createWeaponState()));
  let slot = p.slots?.[p.currentSlot];
  let def = getDef(slot?.defId);
  if (!slot || !def) { ws.pitchRef = p.pitch; ws.yawRef = p.yaw; return out; }

  const infinite = !!opts.infiniteAmmo;
  const sprinting = !!(inp.sprinting ?? p.sprinting);
  const grounded = inp.grounded ?? (p.grounded !== false);
  const crouched = inp.crouched ?? (p.stance === 'crouch');
  const moveSpeed = inp.moveSpeed ?? p.moveSpeed ?? 0;
  const busy = !!inp.busy || p.alive === false;
  const switchReq = Number.isInteger(inp.switchTo) && inp.switchTo >= 0 && p.slots[inp.switchTo] ? inp.switchTo : -1;

  // 1. the player's own mouse movement since last tick spends banked recoil recovery
  if (ws.pitchRef !== null && ws.yawRef !== null) consumeCounterAim(ws.recoil, p.pitch - ws.pitchRef, p.yaw - ws.yawRef);

  // 2. timers
  ws.cooldown = Math.max(-dt, ws.cooldown - dt);
  ws.sinceShot += dt;
  ws.meleeCooldown = Math.max(0, ws.meleeCooldown - dt);
  ws.fireBuffer = Math.max(0, ws.fireBuffer - dt);
  ws.kick = Math.max(0, ws.kick - dt * KICK_DECAY);
  ws.barkCooldown = Math.max(0, ws.barkCooldown - dt);
  if (inp.firePressed) ws.fireBuffer = FIRE_BUFFER;
  if (!inp.fireDown && !inp.firePressed) ws.dryFired = false;

  // 3. sprint
  if (sprinting) { ws.sprintBlock = def.sprintToFire; ws.adsToggled = false; }
  else ws.sprintBlock = Math.max(0, ws.sprintBlock - dt);

  // 4. advance the current phase
  switch (ws.phase) {
    case 'switching': {
      if (ws.stage === 'out' && switchReq >= 0) {
        if (switchReq === p.currentSlot) { // changed our mind: raise the same weapon back up
          const lowered = clamp((ws.phaseDuration - ws.timer) / Math.max(1e-3, ws.phaseDuration), 0, 1);
          setPhase(ws, 'switching', 'in', def.equipTime * lowered);
          ws.phaseDuration = def.equipTime;
          ws.switchTo = -1;
        } else ws.switchTo = switchReq;
      }
      ws.timer -= dt;
      if (ws.timer <= 1e-9 && ws.stage === 'out') {
        const carry = ws.timer;
        if (ws.switchTo >= 0 && p.slots[ws.switchTo]) p.currentSlot = ws.switchTo;
        slot = p.slots[p.currentSlot];
        def = getDef(slot.defId) || def;
        beginEquip(ws, def);
        ws.timer += carry;
        out.events.push({ type: 'switched', weaponId: slot.defId, slot: p.currentSlot });
      }
      if (ws.timer <= 1e-9 && ws.stage === 'in') toIdle(ws);
      break;
    }
    case 'reloading':
      out.events.push(...stepReload(ws, def, slot, dt, infinite));
      break;
    case 'meleeing': {
      const before = ws.phaseDuration - ws.timer;
      ws.timer -= dt;
      const after = ws.phaseDuration - ws.timer;
      const at = def.melee?.impactAt ?? MELEE.impactAt;
      if (before < at && after >= at) out.events.push({ type: 'melee', weaponId: def.id });
      if (ws.timer <= 1e-9) toIdle(ws);
      break;
    }
    case 'firing':
    case 'cycling':
      ws.timer -= dt;
      if (ws.timer <= 1e-9) toIdle(ws);
      break;
    case 'sprinting':
      if (!sprinting) toIdle(ws);
      break;
    default:
      break;
  }

  // 5. requests: switch > melee > reload
  const phase = ws.phase;
  const free = phase !== 'switching' && phase !== 'meleeing';
  const canSwitch = free || (phase === 'switching' && ws.stage === 'in');
  if (switchReq >= 0 && switchReq !== p.currentSlot && canSwitch) {
    if (phase === 'reloading') out.events.push(cancelReload(ws, def));
    beginSwitch(ws, def, switchReq);
  } else if (inp.meleePressed && ws.meleeCooldown <= 0 && free && !busy) {
    if (phase === 'reloading') out.events.push(cancelReload(ws, def));
    const m = def.melee || MELEE;
    setPhase(ws, 'meleeing', null, m.duration);
    ws.meleeCooldown = m.cooldown;
    ws.adsToggled = false;
    ws.burstLeft = 0;
  } else if (free && phase !== 'reloading' && !busy) {
    const manual = inp.reloadPressed && canReload(def, slot, infinite);
    const auto = def.autoReload && slot.ammo === 0 && (infinite || slot.reserve > 0)
      && (phase === 'idle' || phase === 'sprinting') && ws.cooldown <= 1e-9 && ws.burstLeft <= 0;
    if (manual || auto) out.events.push(startReload(ws, def, slot));
  }
  // a click during a shell reload finishes the current shell, then goes to ready
  if (ws.phase === 'reloading' && def.reloadKind === 'shell' && inp.firePressed && slot.ammo > 0) ws.reloadInterrupt = true;

  // 6. ADS
  if (inp.toggleAds && inp.adsPressed) ws.adsToggled = !ws.adsToggled;
  const adsWanted = inp.toggleAds ? ws.adsToggled : !!inp.adsDown;
  const canAds = !sprinting && !busy && ws.phase !== 'switching' && ws.phase !== 'meleeing';
  p.ads = stepAds(p.ads || 0, canAds && adsWanted ? 1 : 0, def, dt);

  // 7. fire
  const interval = fireInterval(def);
  const ready = (ws.phase === 'idle' || ws.phase === 'firing' || ws.phase === 'sprinting')
    && ws.cooldown <= 1e-9 && ws.sprintBlock <= 0 && !sprinting && !busy;
  let wants;
  if (def.fireMode === 'auto') wants = !!inp.fireDown || ws.fireBuffer > 0;
  else if (def.fireMode === 'burst') {
    if (ws.burstLeft <= 0 && ws.fireBuffer > 0 && ready) ws.burstLeft = def.burstCount || 3;
    wants = ws.burstLeft > 0;
  } else wants = ws.fireBuffer > 0;

  if (wants && ready) {
    if (slot.ammo <= 0 && !infinite) {
      if (!ws.dryFired) { out.events.push({ type: 'empty', weaponId: def.id }); ws.dryFired = true; }
      ws.fireBuffer = 0;
      ws.burstLeft = 0;
      if (canReload(def, slot, infinite) && ws.phase !== 'reloading') out.events.push(startReload(ws, def, slot));
    } else {
      if (ws.sinceShot > interval + SHOT_RESET) ws.shotIndex = 0;
      const spread = computeSpread(def, { ads: p.ads, moveSpeed, grounded, crouched, bloom: ws.bloom });
      const tracer = def.tracerEvery > 0 && ws.roundCount % def.tracerEvery === 0;
      out.shots.push({ yaw: p.yaw, pitch: p.pitch, spread, shotIndex: ws.shotIndex, ads: p.ads, tracer });
      if (!infinite) slot.ammo -= 1;
      // keep the sub-tick remainder while the trigger is held so the real RPM matches the def
      const continuous = ws.sinceShot <= interval + dt * 1.5;
      ws.cooldown = (continuous ? Math.min(0, ws.cooldown) : 0) + interval;
      if (def.fireMode === 'burst') { ws.burstLeft -= 1; if (ws.burstLeft <= 0) ws.cooldown += def.burstDelay || 0; }
      ws.fireBuffer = 0;
      setPhase(ws, def.fireMode === 'bolt' || def.fireMode === 'pump' ? 'cycling' : 'firing', null, ws.cooldown);
      applyRecoil(p, ws, def, recoilKick(def, ws.shotIndex, rng, { ads: p.ads, crouched }));
      ws.bloom = addBloom(ws.bloom, def);
      ws.kick = 1;
      ws.shotIndex += 1;
      ws.roundCount += 1;
      ws.sinceShot = 0;
      if (opts.tick !== undefined) ws.lastShotTick = opts.tick;
    }
  }

  // 8. recovery toward the origin once the trigger is quiet
  if (ws.sinceShot > interval + RECOVERY_DELAY) {
    const r = recoverRecoil(ws.recoil, def, dt);
    p.pitch = clamp(p.pitch - r.pitch, -PITCH_LIMIT, PITCH_LIMIT);
    p.yaw -= r.yaw;
    ws.bloom = recoverBloom(ws.bloom, def, dt);
    if (ws.sinceShot > interval + SHOT_RESET) ws.shotIndex = 0;
  }

  // 9. cosmetic sprint phase + HUD spread
  if (ws.phase === 'idle' && sprinting) setPhase(ws, 'sprinting', null, 0);
  ws.spread = computeSpread(def, { ads: p.ads, moveSpeed, grounded, crouched, sprinting, sprintBlock: ws.sprintBlock, bloom: ws.bloom });

  ws.pitchRef = p.pitch;
  ws.yawRef = p.yaw;
  return out;
}
