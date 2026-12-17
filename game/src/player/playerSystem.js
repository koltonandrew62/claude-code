// Player controller (owned by agent A4): first-person movement with acceleration and
// friction curves, sprint / crouch / ADS speeds, air control, jump with coyote time and
// input buffering, smooth stance + eye height, sprint-slide, step-up with eye smoothing,
// footsteps by distance and surface, landing events, mouse look, health / armor /
// regeneration / death, and a debug noclip. Sim-only: no DOM, no three.js.
//
// Transient controller data lives in state.player.ctl (plain JSON) so checkpoints,
// snapshots and replays resume bit-identically.
import { clamp, damp, lerp } from '../core/math.js';
import { PLAYER_RADIUS, STAND_HEIGHT, CROUCH_HEIGHT, STEP_HEIGHT } from '../physics/world.js';

/** Movement tuning (metres, seconds). Exported for tests, debug overlay and docs. */
export const MOVE = {
  walk: 4.2, sprint: 6.6, crouch: 2.2, adsWalk: 2.6, adsCrouch: 1.8,
  strafeMul: 0.92, backMul: 0.82,
  // ground: |dv| shrinks at (A + K*|dv|) m/s² -> ~0.15 s to full walk speed, ~0.12 s to stop
  groundAccel: 12, groundAccelK: 10,
  groundDecel: 16, groundDecelK: 12,
  // air: keeps momentum, limited steering
  airAccel: 5, airAccelK: 1.2, airDrag: 0.25,
  gravity: 19, fallGravityMul: 1.25, terminalVelocity: 55,
  jumpHeight: 1.0, coyoteTime: 0.12, jumpBuffer: 0.14,
  airStepHeight: 0.3,
  hardLandingSpeed: 9, hardLandingKeep: 0.55,
  eyeStand: 1.65, eyeCrouch: 1.05, eyeSlide: 0.88, eyeLambda: 13, stepSmoothLambda: 16,
  slideMinSpeed: 5.2, slideBoost: 1.8, slideMaxSpeed: 8.6, slideFriction: 2.2, slideFrictionK: 1.5,
  slideEndSpeed: 2.9, slideMaxTime: 1.05, slideCooldown: 0.45, slideSteer: 4,
  stride: { walk: 1.65, sprint: 2.15, crouch: 1.05, ads: 1.3 },
  lookScale: 0.0022, pitchLimit: 1.5,
  regenDelay: 4.5, regenRate: 60,
  noclipSpeed: 10, noclipFast: 28,
};

/** Incoming damage multiplier per difficulty. */
export const DIFFICULTY_DAMAGE = { recruit: 0.5, regular: 1, hardened: 1.5, veteran: 2.2 };

export const JUMP_VELOCITY = Math.sqrt(2 * MOVE.gravity * MOVE.jumpHeight);

const NO_DAMAGE_MODES = new Set(['cutscene', 'debrief', 'credits']);

function freshCtl(p) {
  return {
    coyote: 0, jumpBuf: 0, air: 0, stepAcc: 0, foot: 0,
    slideT: 0, slideCd: 0, wantCrouch: p?.stance === 'crouch',
    eyeBase: p?.stance === 'crouch' ? MOVE.eyeCrouch : MOVE.eyeStand, eyeOff: 0,
    sinceDmg: 999,
  };
}
function ctlOf(p) {
  if (!p.ctl || typeof p.ctl !== 'object') p.ctl = freshCtl(p);
  return p.ctl;
}
const heightOf = (p) => (p.stance === 'crouch' ? CROUCH_HEIGHT : STAND_HEIGHT);

/** Approach (vx, vz) toward (tx, tz) by at most `step` (m/s). */
function approach(v, tx, tz, step) {
  const dx = tx - v.x, dz = tz - v.z, d = Math.hypot(dx, dz);
  if (d <= step || d < 1e-9) { v.x = tx; v.z = tz; } else { v.x += (dx / d) * step; v.z += (dz / d) * step; }
}

export function createPlayerSystem() {
  let ctxRef = null;

  // ---------------------------------------------------------------- health
  function applyDamage(ctx, raw, { source = null, fromDir = null, kind = 'hit' } = {}) {
    const { state, events } = ctx;
    const p = state.player;
    if (!p || !p.alive || !(raw > 0) || !Number.isFinite(raw)) return 0;
    if (state.debug?.god) return 0;
    if (NO_DAMAGE_MODES.has(state.mode)) return 0;
    const mult = DIFFICULTY_DAMAGE[state.settings?.difficulty] ?? 1;
    const amount = raw * mult;
    let rest = amount;
    if (p.armor > 0) { const a = Math.min(p.armor, rest); p.armor -= a; rest -= a; }
    p.hp = Math.max(0, p.hp - rest);
    const c = ctlOf(p);
    c.sinceDmg = 0;
    p.lastDamageTick = state.time?.tick ?? 0;
    if (state.stats) state.stats.damageTaken = (state.stats.damageTaken || 0) + amount;
    events.emit('player:damaged', { amount, hp: p.hp, armor: p.armor, fromDir, source, kind });
    if (p.hp <= 0) die(ctx, source, kind);
    return amount;
  }

  /** Death: 'player:died' fires exactly once per life (alive flips false first). */
  function die(ctx, source, kind) {
    const p = ctx.state.player;
    if (!p.alive) return;
    p.alive = false; p.hp = 0;
    p.sprinting = false; p.sliding = false;
    p.vel = { x: 0, y: 0, z: 0 };
    ctx.events.emit('player:died', { source, kind });
  }

  function dirFromPlayer(p, to) {
    if (!to) return null;
    const dx = to.x - p.pos.x, dy = to.y - (p.pos.y + 1.0), dz = to.z - p.pos.z;
    const l = Math.hypot(dx, dy, dz);
    return l > 1e-6 ? { x: dx / l, y: dy / l, z: dz / l } : null;
  }

  function onHit(payload) {
    const ctx = ctxRef;
    if (!ctx || !payload || payload.targetType !== 'player') return;
    const p = ctx.state.player;
    let fromDir = null;
    const enemy = payload.attackerId != null ? ctx.state.enemies?.find((e) => e.id === payload.attackerId) : null;
    if (enemy?.pos) fromDir = dirFromPlayer(p, { x: enemy.pos.x, y: enemy.pos.y + 1.5, z: enemy.pos.z });
    else if (payload.origin) fromDir = dirFromPlayer(p, payload.origin);
    else if (payload.normal) { const n = payload.normal, l = Math.hypot(n.x, n.y, n.z) || 1; fromDir = { x: n.x / l, y: n.y / l, z: n.z / l }; }
    applyDamage(ctx, +payload.damage || 0, { source: payload.attackerId ?? payload.weaponId ?? null, fromDir, kind: payload.headshot ? 'headshot' : 'hit' });
  }

  function onExplosion(payload) {
    const ctx = ctxRef;
    if (!ctx || !payload?.position) return;
    const p = ctx.state.player;
    if (!p?.alive) return;
    const radius = +payload.radius || 0, damage = +payload.damage || 0;
    if (!(radius > 0) || !(damage > 0)) return;
    const ep = payload.position;
    const chest = { x: p.pos.x, y: p.pos.y + Math.min(1.0, p.eyeHeight * 0.62), z: p.pos.z };
    const d = Math.max(0, Math.hypot(ep.x - chest.x, ep.y - chest.y, ep.z - chest.z) - PLAYER_RADIUS * 0.5);
    if (d >= radius) return;
    const inner = radius * 0.15;
    const falloff = d <= inner ? 1 : clamp(1 - (d - inner) / (radius - inner), 0, 1);
    const amount = damage * falloff;
    if (amount <= 0.01) return;
    // cover: blocked only if no line of sight to feet, chest or head
    const origin = { x: ep.x, y: ep.y + 0.15, z: ep.z };
    const world = ctx.world;
    if (world?.lineOfSight) {
      const targets = [chest, { x: p.pos.x, y: p.pos.y + p.eyeHeight, z: p.pos.z }, { x: p.pos.x, y: p.pos.y + 0.3, z: p.pos.z }];
      if (!targets.some((t) => world.lineOfSight(origin, t))) return;
    }
    applyDamage(ctx, amount, { source: payload.source ?? 'explosion', fromDir: dirFromPlayer(p, ep), kind: 'explosion' });
  }

  // ---------------------------------------------------------------- stance
  function setStance(ctx, p, stance) {
    if (p.stance === stance) return;
    p.stance = stance;
    ctx.events.emit('player:stance', { stance });
  }
  function canStand(ctx, p) {
    return ctx.world?.capsuleFits ? ctx.world.capsuleFits(p.pos, PLAYER_RADIUS, STAND_HEIGHT) : true;
  }
  function endSlide(ctx, p, c) {
    if (!p.sliding) return;
    p.sliding = false;
    c.slideCd = MOVE.slideCooldown;
    ctx.events.emit('player:slide:end', {});
  }

  function surfaceUnder(ctx, p) {
    const w = ctx.world;
    if (w?.surfaceAt) return w.surfaceAt(p.pos.x, p.pos.y, p.pos.z, PLAYER_RADIUS * 0.5);
    const r = w?.raycast?.({ x: p.pos.x, y: p.pos.y + 0.2, z: p.pos.z }, { x: 0, y: -1, z: 0 }, 0.6, { enemies: false });
    return r?.hit ? r.surface : 'concrete';
  }

  function resetForLoad(ctx) {
    const p = ctx.state.player;
    if (!p) return;
    if (!p.vel) p.vel = { x: 0, y: 0, z: 0 };
    ctx.world?.setGroundSurface?.(ctx.level?.ground?.material || ctx.level?.ground?.surface || 'concrete');
    const old = p.ctl;
    p.ctl = freshCtl(p);
    if (old && typeof old === 'object') { p.ctl.sinceDmg = old.sinceDmg ?? 999; p.ctl.wantCrouch = !!old.wantCrouch && p.stance === 'crouch'; }
    p.eyeHeight = p.ctl.eyeBase;
  }

  // ---------------------------------------------------------------- look
  function look(ctx, p) {
    const lk = ctx.input?.consumeLook?.() || { x: 0, y: 0 };
    const lx = +lk.x || 0, ly = +lk.y || 0;
    if (!lx && !ly) return;
    const st = ctx.state.settings || {};
    const ads = clamp(+p.ads || 0, 0, 1);
    const sens = (st.sensitivity ?? 1) * lerp(1, st.adsSensitivity ?? 1, ads) * MOVE.lookScale;
    p.yaw -= lx * sens;
    p.pitch = clamp(p.pitch - ly * sens * (st.invertY ? -1 : 1), -MOVE.pitchLimit, MOVE.pitchLimit);
  }

  // ---------------------------------------------------------------- noclip
  function noclip(ctx, p, c, dt) {
    const { input } = ctx;
    const f = (input.isDown('forward') ? 1 : 0) - (input.isDown('back') ? 1 : 0);
    const s = (input.isDown('right') ? 1 : 0) - (input.isDown('left') ? 1 : 0);
    const u = (input.isDown('jump') ? 1 : 0) - (input.isDown('crouch') ? 1 : 0);
    const cp = Math.cos(p.pitch), sp = Math.sin(p.pitch), sy = Math.sin(p.yaw), cy = Math.cos(p.yaw);
    let wx = -sy * cp * f + cy * s, wy = sp * f + u, wz = -cy * cp * f - sy * s;
    const l = Math.hypot(wx, wy, wz);
    const speed = input.isDown('sprint') ? MOVE.noclipFast : MOVE.noclipSpeed;
    if (l > 1e-6) { wx = (wx / l) * speed; wy = (wy / l) * speed; wz = (wz / l) * speed; } else { wx = wy = wz = 0; }
    const k = 1 - Math.exp(-12 * dt);
    p.vel.x += (wx - p.vel.x) * k; p.vel.y += (wy - p.vel.y) * k; p.vel.z += (wz - p.vel.z) * k;
    p.pos = { x: p.pos.x + p.vel.x * dt, y: p.pos.y + p.vel.y * dt, z: p.pos.z + p.vel.z * dt };
    p.grounded = false; p.sprinting = false;
    if (p.sliding) endSlide(ctx, p, c);
    if (p.stance !== 'stand') setStance(ctx, p, 'stand');
    c.wantCrouch = false; c.air = 0; c.coyote = 0;
    c.eyeBase = damp(c.eyeBase, MOVE.eyeStand, MOVE.eyeLambda, dt); c.eyeOff = 0;
    p.eyeHeight = c.eyeBase;
    p.moveSpeed = Math.hypot(p.vel.x, p.vel.z);
  }

  // ---------------------------------------------------------------- tick
  function update(ctx, dt) {
    const { state, input, world, events } = ctx;
    const p = state.player;
    if (!p) return;
    if (!p.vel) p.vel = { x: 0, y: 0, z: 0 };
    p.prevPos = { x: p.pos.x, y: p.pos.y, z: p.pos.z };
    if (!p.alive) return;
    const c = ctlOf(p);
    const settings = state.settings || {};

    look(ctx, p);
    c.sinceDmg += dt;
    if (c.sinceDmg >= MOVE.regenDelay && p.hp < p.maxHp) p.hp = Math.min(p.maxHp, p.hp + MOVE.regenRate * dt);
    if (state.debug?.noclip) { noclip(ctx, p, c, dt); return; }

    // ---- intents
    const f = (input.isDown('forward') ? 1 : 0) - (input.isDown('back') ? 1 : 0);
    const s = (input.isDown('right') ? 1 : 0) - (input.isDown('left') ? 1 : 0);
    const hasMove = f !== 0 || s !== 0;
    const v = p.vel;
    let hSpeed = Math.hypot(v.x, v.z);
    c.slideCd = Math.max(0, c.slideCd - dt);
    if (input.pressed('jump')) c.jumpBuf = MOVE.jumpBuffer;

    // ---- crouch / slide input
    const toggle = settings.toggleCrouch !== false;
    const crouchPressed = input.pressed('crouch');
    const canSlide = !p.sliding && p.sprinting && p.grounded && hSpeed >= MOVE.slideMinSpeed && c.slideCd <= 0;
    let slideStart = false;
    if (toggle) {
      if (crouchPressed) {
        if (p.sliding) { endSlide(ctx, p, c); c.wantCrouch = false; }
        else if (canSlide) { slideStart = true; c.wantCrouch = true; }
        else c.wantCrouch = !c.wantCrouch;
      }
    } else {
      if (crouchPressed && canSlide) slideStart = true;
      c.wantCrouch = input.isDown('crouch');
      if (p.sliding && !c.wantCrouch) endSlide(ctx, p, c);
    }
    // pressing sprint while crouched / sliding stands up to sprint
    if (input.pressed('sprint') && f > 0 && !slideStart) {
      if (p.sliding) endSlide(ctx, p, c);
      c.wantCrouch = false;
    }

    // ---- stance resolution (head clearance before standing)
    const wantLow = c.wantCrouch || p.sliding || slideStart;
    if (wantLow && p.stance !== 'crouch') setStance(ctx, p, 'crouch');
    else if (!wantLow && p.stance === 'crouch' && canStand(ctx, p)) setStance(ctx, p, 'stand');

    // ---- sprint (never while ADS, firing, crouched or sliding)
    const adsBlock = (+p.ads || 0) > 0.1 || input.isDown('ads') || input.isDown('fire');
    p.sprinting = input.isDown('sprint') && f > 0 && p.stance === 'stand' && !p.sliding && !slideStart && !adsBlock && (p.grounded || p.sprinting);

    // ---- wish direction & target speed
    const ads = clamp(+p.ads || 0, 0, 1);
    let target;
    if (p.stance === 'crouch') target = lerp(MOVE.crouch, MOVE.adsCrouch, ads);
    else if (p.sprinting) target = MOVE.sprint;
    else target = lerp(MOVE.walk, MOVE.adsWalk, ads);
    let mob = 1;
    try { const def = ctx.services?.weapons?.currentDef?.(); if (def && typeof def.mobility === 'number' && def.mobility >= 0.5 && def.mobility <= 1.2) mob = def.mobility; } catch { /* weapons not ready */ }
    target *= mob;
    let wx = 0, wz = 0;
    if (hasMove) {
      const l = Math.hypot(f, s), lf = f / l, ls = s / l;
      const dirMul = lf >= 0 ? lf * lf + ls * ls * MOVE.strafeMul : lf * lf * MOVE.backMul + ls * ls * MOVE.strafeMul;
      target *= dirMul;
      const sy = Math.sin(p.yaw), cy = Math.cos(p.yaw);
      // forward = (-sin yaw, -cos yaw), right = (cos yaw, -sin yaw)
      wx = -sy * lf + cy * ls; wz = -cy * lf - sy * ls;
    }

    // ---- slide start
    if (slideStart) {
      const dx = hSpeed > 0.1 ? v.x / hSpeed : wx, dz = hSpeed > 0.1 ? v.z / hSpeed : wz;
      const sp = Math.min(Math.max(hSpeed, MOVE.sprint) + MOVE.slideBoost, MOVE.slideMaxSpeed);
      v.x = dx * sp; v.z = dz * sp; hSpeed = sp;
      p.sliding = true; p.sprinting = false; c.slideT = 0;
      events.emit('player:slide:start', { speed: sp, surface: surfaceUnder(ctx, p) });
    }

    // ---- horizontal velocity
    if (p.sliding) {
      c.slideT += dt;
      let ns = Math.max(0, hSpeed - (MOVE.slideFriction + MOVE.slideFrictionK * hSpeed) * dt);
      if (hasMove) { v.x += wx * MOVE.slideSteer * dt; v.z += wz * MOVE.slideSteer * dt; }
      const h = Math.hypot(v.x, v.z) || 1;
      v.x = (v.x / h) * ns; v.z = (v.z / h) * ns;
      if (ns < MOVE.slideEndSpeed || c.slideT > MOVE.slideMaxTime || !p.grounded) {
        endSlide(ctx, p, c);
        if (!toggle && !input.isDown('crouch')) c.wantCrouch = false;
      }
    } else if (p.grounded) {
      const tx = wx * target, tz = wz * target;
      const dv = Math.hypot(tx - v.x, tz - v.z);
      const rate = hasMove ? MOVE.groundAccel + MOVE.groundAccelK * dv : MOVE.groundDecel + MOVE.groundDecelK * dv;
      approach(v, tx, tz, rate * dt);
    } else if (hasMove) {
      const airTarget = Math.max(target, Math.min(hSpeed, MOVE.slideMaxSpeed));
      const tx = wx * airTarget, tz = wz * airTarget;
      const dv = Math.hypot(tx - v.x, tz - v.z);
      approach(v, tx, tz, (MOVE.airAccel + MOVE.airAccelK * dv) * dt);
    } else if (hSpeed > 0) {
      const ns = Math.max(0, hSpeed - MOVE.airDrag * dt);
      v.x *= ns / hSpeed; v.z *= ns / hSpeed;
    }

    // ---- jump (coyote time + buffered input)
    c.coyote = p.grounded ? MOVE.coyoteTime : Math.max(0, c.coyote - dt);
    let jumped = false;
    if (c.jumpBuf > 0 && (p.grounded || c.coyote > 0)) {
      if (p.sliding) endSlide(ctx, p, c);
      let ok = true;
      if (p.stance === 'crouch') {
        if (canStand(ctx, p)) { c.wantCrouch = false; setStance(ctx, p, 'stand'); } else ok = false;
      }
      if (ok) {
        v.y = JUMP_VELOCITY;
        p.grounded = false; c.coyote = 0; c.jumpBuf = 0; c.air = 0;
        jumped = true;
        events.emit('player:jump', {});
      }
    }
    c.jumpBuf = Math.max(0, c.jumpBuf - dt);

    // ---- vertical integration (exact for constant acceleration)
    let dy = 0;
    if (!p.grounded) {
      const g = MOVE.gravity * (v.y < 0 ? MOVE.fallGravityMul : 1);
      dy = v.y * dt - 0.5 * g * dt * dt;
      v.y = Math.max(v.y - g * dt, -MOVE.terminalVelocity);
    } else v.y = 0;
    const impactSpeed = Math.max(0, -v.y);

    // ---- collide & slide
    const wasGrounded = p.grounded && !jumped;
    const height = heightOf(p);
    const res = world.moveCapsule(p.pos, PLAYER_RADIUS, height, { x: v.x * dt, y: dy, z: v.z * dt }, {
      stepHeight: wasGrounded ? STEP_HEIGHT : MOVE.airStepHeight,
      snapDown: wasGrounded && v.y <= 0 ? STEP_HEIGHT + 0.05 : 0,
    });
    p.pos = res.pos;
    if (res.hitWall) {
      const ns = res.normals && res.normals.length ? res.normals : res.wallNormal ? [res.wallNormal] : [];
      for (let pass = 0; pass < 2; pass++) {
        for (const n of ns) { const d = v.x * n.x + v.z * n.z; if (d < 0) { v.x -= n.x * d; v.z -= n.z * d; } }
      }
    }
    if (res.hitCeiling && v.y > 0) v.y = 0;
    if (res.stepped > 0) c.eyeOff -= res.stepped;
    if (res.snapped > 0) c.eyeOff += res.snapped;
    c.eyeOff = clamp(damp(c.eyeOff, 0, MOVE.stepSmoothLambda, dt), -0.6, 0.6);

    const landed = res.grounded && !p.grounded;
    if (res.grounded) { if (v.y < 0) v.y = 0; } else c.air += dt;
    p.grounded = !!res.grounded;
    if (landed) {
      if (c.air > 0.08 || impactSpeed > 2) {
        if (impactSpeed > MOVE.hardLandingSpeed) { v.x *= MOVE.hardLandingKeep; v.z *= MOVE.hardLandingKeep; }
        events.emit('player:land', { fallSpeed: impactSpeed, surface: surfaceUnder(ctx, p), airTime: c.air });
      }
      c.air = 0;
    }
    if (p.grounded) c.air = 0;

    // ---- eye height (smooth stance changes, never through a low ceiling)
    const eyeTarget = p.sliding ? MOVE.eyeSlide : p.stance === 'crouch' ? MOVE.eyeCrouch : MOVE.eyeStand;
    c.eyeBase = damp(c.eyeBase, eyeTarget, p.sliding ? MOVE.eyeLambda * 1.3 : MOVE.eyeLambda, dt);
    if (p.stance === 'crouch' && c.eyeBase > MOVE.eyeCrouch + 0.02 && world.capsuleFits && !world.capsuleFits(p.pos, 0.2, c.eyeBase + 0.12)) c.eyeBase = CROUCH_HEIGHT - 0.1;
    p.eyeHeight = c.eyeBase + c.eyeOff;

    // ---- footsteps by distance travelled
    p.moveSpeed = Math.hypot(v.x, v.z);
    const crouched = p.stance === 'crouch';
    const stride = crouched ? MOVE.stride.crouch : p.sprinting ? MOVE.stride.sprint : ads > 0.5 ? MOVE.stride.ads : MOVE.stride.walk;
    if (p.grounded && !p.sliding && p.moveSpeed > 0.6) {
      c.stepAcc += Math.hypot(p.pos.x - p.prevPos.x, p.pos.z - p.prevPos.z);
      if (c.stepAcc >= stride) {
        c.stepAcc -= stride;
        if (c.stepAcc > stride) c.stepAcc = 0;
        c.foot = c.foot ? 0 : 1;
        events.emit('player:footstep', {
          surface: surfaceUnder(ctx, p), sprinting: p.sprinting, crouched, speed: p.moveSpeed,
          foot: c.foot ? 'right' : 'left', position: { x: p.pos.x, y: p.pos.y, z: p.pos.z },
        });
      }
    } else if (p.grounded && p.moveSpeed <= 0.6) c.stepAcc = stride * 0.6; // first step comes quickly
  }

  return {
    name: 'player',
    runsInCutscene: false,
    init(ctx) {
      ctxRef = ctx;
      ctx.events.on('hit', onHit);
      ctx.events.on('explosion', onExplosion);
      ctx.services.player = {
        /** Apply damage (difficulty-scaled, armor first). opts: {source, fromDir, fromPos, kind} */
        damage(amount, opts = {}) {
          const p = ctx.state.player;
          const fromDir = opts.fromDir ?? (opts.fromPos ? dirFromPlayer(p, opts.fromPos) : null);
          return applyDamage(ctx, amount, { source: opts.source ?? null, fromDir, kind: opts.kind || 'scripted' });
        },
        heal(amount) { const p = ctx.state.player; if (!p.alive) return 0; const before = p.hp; p.hp = Math.min(p.maxHp, p.hp + (amount ?? p.maxHp)); return p.hp - before; },
        addArmor(amount, max = 100) { const p = ctx.state.player; const before = p.armor || 0; p.armor = Math.min(max, before + amount); return p.armor - before; },
        kill(source = 'scripted') { if (ctx.state.debug?.god) return; die(ctx, source, 'scripted'); },
        canStand() { return canStand(ctx, ctx.state.player); },
        /** Teleport (no interpolation smear). */
        teleport(pos, yaw) {
          const p = ctx.state.player;
          p.pos = { x: pos.x, y: pos.y ?? 0, z: pos.z }; p.prevPos = { ...p.pos };
          if (typeof yaw === 'number') p.yaw = yaw;
          p.vel = { x: 0, y: 0, z: 0 };
          const c = ctlOf(p); c.air = 0; c.eyeOff = 0;
        },
        tuning: MOVE,
      };
    },
    onMissionLoad(ctx) {
      resetForLoad(ctx);
      const p = ctx.state.player;
      const w = ctx.world;
      // never start inside geometry: lift onto whatever the spawn overlaps
      if (w?.capsuleFits && !w.capsuleFits(p.pos, PLAYER_RADIUS, STAND_HEIGHT) && w.groundHeight) {
        const y = w.groundHeight(p.pos.x, p.pos.z, p.pos.y + STEP_HEIGHT);
        if (w.capsuleFits({ x: p.pos.x, y, z: p.pos.z }, PLAYER_RADIUS, STAND_HEIGHT)) { p.pos.y = y; p.prevPos = { ...p.pos }; }
      }
    },
    onCheckpointRestore(ctx) {
      const p = ctx.state.player;
      ctx.world?.setGroundSurface?.(ctx.level?.ground?.material || 'concrete');
      if (p && (!p.ctl || typeof p.ctl !== 'object')) resetForLoad(ctx);
    },
    update,
  };
}
