// Player weapon handling as a sim system (O1): reads input, advances the pure weapon state
// machine (weaponLogic.stepWeapon), then turns its shots into raycasts and bus events.
// Headless-safe: no DOM, no three.js; randomness only through ctx.rng.
import { WEAPONS, WEAPON_IDS, MELEE } from './weaponDefs.js';
import {
  createWeaponInstance, createWeaponState, ensureWeaponState, stepWeapon, hitDamage,
  spreadDir, pelletDirections, penetrationDepth, findMeleeTarget, beginEquip, cancelReload,
  moveSpeedMultiplier,
} from './weaponLogic.js';
import { dirFromYawPitch } from '../core/math.js';

const DEFAULT_LOADOUT = { primary: 'rifle', secondary: 'pistol' };
const BARK_RANGE = 40;

const eyeOf = (p) => ({ x: p.pos.x, y: p.pos.y + (p.eyeHeight ?? 1.65), z: p.pos.z });
const pointAt = (o, d, t) => ({ x: o.x + d.x * t, y: o.y + d.y * t, z: o.z + d.z * t });

function insideAnyCollider(world, pt) {
  const cs = world?.colliders;
  if (!Array.isArray(cs)) return true; // unknown geometry: never penetrate
  for (const c of cs) {
    if (pt.x > c.min.x && pt.x < c.max.x && pt.y > c.min.y && pt.y < c.max.y && pt.z > c.min.z && pt.z < c.max.z) return true;
  }
  return false;
}

export function createWeaponSystem() {
  const system = {
    name: 'weapons',
    runsInCutscene: false,

    init(ctx) {
      const { state, events } = ctx;
      const player = () => state.player;

      const equip = (idx) => {
        const p = player();
        const ws = ensureWeaponState(p.weaponState || (p.weaponState = createWeaponState()));
        const def = WEAPONS[p.slots[idx]?.defId];
        if (!def) return;
        if (ws.phase === 'reloading') events.emit('weapon:reload:cancel', cancelReload(ws, WEAPONS[p.slots[p.currentSlot]?.defId]));
        p.currentSlot = idx;
        beginEquip(ws, def);
        p.ads = 0;
        events.emit('weapon:switched', { weaponId: def.id, slot: idx });
      };

      ctx.services.weapons = {
        defs: WEAPONS,
        ids: WEAPON_IDS,
        getDef: (id) => WEAPONS[id] || null,

        /** Replace both slots; raises the primary. Unknown ids fall back to rifle/pistol. */
        setLoadout(l = {}) {
          const p = player();
          const prim = l.primary === null ? null : (WEAPONS[l.primary] ? l.primary : DEFAULT_LOADOUT.primary);
          const sec = l.secondary === null ? null : (WEAPONS[l.secondary] ? l.secondary : DEFAULT_LOADOUT.secondary);
          p.slots = [prim, sec].filter(Boolean).map((id) => createWeaponInstance(id));
          if (!p.slots.length) p.slots = [createWeaponInstance(DEFAULT_LOADOUT.primary)];
          p.currentSlot = 0;
          if (l.grenades && p.grenades) Object.assign(p.grenades, l.grenades);
          p.weaponState = createWeaponState();
          equip(0);
        },

        /**
         * Give a weapon. Already carried: top its ammo up and draw it. Otherwise it fills an
         * empty slot, or replaces the carried weapon of the same role (primary/secondary),
         * or the one in hand. Returns the slot index (or -1 for an unknown id).
         */
        giveWeapon(id) {
          const def = WEAPONS[id];
          if (!def) return -1;
          const p = player();
          if (!Array.isArray(p.slots)) p.slots = [];
          let idx = p.slots.findIndex((s) => s?.defId === id);
          if (idx >= 0) {
            const s = p.slots[idx];
            s.reserve = Math.max(s.reserve, def.startReserve);
          } else if (p.slots.length < 2) {
            p.slots.push(createWeaponInstance(id));
            idx = p.slots.length - 1;
          } else {
            idx = p.slots.findIndex((s) => WEAPONS[s?.defId]?.slot === def.slot);
            if (idx < 0) idx = p.currentSlot;
            p.slots[idx] = createWeaponInstance(id);
          }
          equip(idx);
          return idx;
        },

        /** Reserve ammo to max for every carried weapon. */
        refillAmmo() {
          for (const s of player().slots || []) { const d = WEAPONS[s.defId]; if (d) s.reserve = d.reserveMax; }
        },

        /** Add a fraction of max reserve (ammo pickups). Returns rounds added. */
        addAmmo(fraction = 0.5, weaponId = null) {
          let added = 0;
          for (const s of player().slots || []) {
            const d = WEAPONS[s.defId];
            if (!d || (weaponId && s.defId !== weaponId)) continue;
            const before = s.reserve;
            s.reserve = Math.min(d.reserveMax, s.reserve + Math.ceil(d.reserveMax * fraction));
            added += s.reserve - before;
          }
          return added;
        },

        currentDef() {
          const p = player();
          return WEAPONS[p.slots?.[p.currentSlot]?.defId] || null;
        },

        /** Movement speed multiplier for the player controller (weight x ADS). */
        moveSpeedMult() {
          const p = player();
          return moveSpeedMultiplier(WEAPONS[p.slots?.[p.currentSlot]?.defId], p.ads || 0);
        },

        /** Current cone half-angle in degrees (crosshair size). */
        spread() { return player().weaponState?.spread ?? 0; },
      };
    },

    onMissionLoad(ctx, mission) {
      ctx.services.weapons.setLoadout(mission?.loadout || DEFAULT_LOADOUT);
    },

    onCheckpointRestore(ctx) {
      const p = ctx.state.player;
      if (!p.weaponState) p.weaponState = createWeaponState();
      ensureWeaponState(p.weaponState);
      p.weaponState.pitchRef = null;
      p.weaponState.yawRef = null;
      if (!p.slots?.length) ctx.services.weapons.setLoadout(ctx.mission?.loadout || DEFAULT_LOADOUT);
    },

    update(ctx, dt) {
      const { state, input } = ctx;
      const p = state.player;
      if (!p || !p.alive || !p.slots?.length) return;
      const ws = ensureWeaponState(p.weaponState || (p.weaponState = createWeaponState()));

      let switchTo = -1;
      if (input.pressed('weapon1')) switchTo = 0;
      else if (input.pressed('weapon2')) switchTo = 1;
      else if (input.pressed('swap') && p.slots.length > 1) {
        const base = ws.phase === 'switching' && ws.stage === 'out' && ws.switchTo >= 0 ? ws.switchTo : p.currentSlot;
        switchTo = (base + 1) % p.slots.length;
      }

      const inp = {
        fireDown: input.isDown('fire'),
        firePressed: input.pressed('fire'),
        adsDown: input.isDown('ads'),
        adsPressed: input.pressed('ads'),
        toggleAds: !!state.settings?.toggleAds,
        reloadPressed: input.pressed('reload'),
        meleePressed: input.pressed('melee'),
        switchTo,
        sprinting: !!p.sprinting,
        moveSpeed: p.moveSpeed || 0,
        grounded: p.grounded !== false,
        crouched: p.stance === 'crouch',
        busy: !!p.interacting,
      };
      const infinite = !!state.debug?.infiniteAmmo;
      const out = stepWeapon(p, inp, dt, ctx.rng, { infiniteAmmo: infinite, tick: state.time?.tick });

      for (const ev of out.events) handleEvent(ctx, ev);
      if (out.shots.length) {
        const def = WEAPONS[p.slots[p.currentSlot]?.defId];
        if (def) for (const shot of out.shots) fireShot(ctx, def, shot);
      }
    },
  };
  return system;
}

// ---------------------------------------------------------------------------------------
// event plumbing
// ---------------------------------------------------------------------------------------

function handleEvent(ctx, ev) {
  const { events } = ctx;
  switch (ev.type) {
    case 'switched': events.emit('weapon:switched', { weaponId: ev.weaponId, slot: ev.slot }); break;
    case 'reload:start':
      events.emit('weapon:reload:start', { weaponId: ev.weaponId, empty: ev.empty });
      maybeReloadBark(ctx);
      break;
    case 'reload:shell': events.emit('weapon:reload:shell', { weaponId: ev.weaponId, ammo: ev.ammo }); break;
    case 'reload:end': events.emit('weapon:reload:end', { weaponId: ev.weaponId, empty: ev.empty, interrupted: !!ev.interrupted }); break;
    case 'reload:cancel': events.emit('weapon:reload:cancel', { weaponId: ev.weaponId }); break;
    case 'empty': events.emit('weapon:empty', { weaponId: ev.weaponId }); break;
    case 'melee': resolveMelee(ctx, ev.weaponId); break;
    default: break;
  }
}

function maybeReloadBark(ctx) {
  const { state, events, rng } = ctx;
  const p = state.player;
  const ws = p.weaponState;
  const lines = ctx.campaign?.barks?.player?.reload;
  if (!Array.isArray(lines) || !lines.length || ws.barkCooldown > 0) return;
  const inFight = (state.enemies || []).some((e) => e.alive && (e.alert >= 0.6 || e.state === 'combat' || e.state === 'cover' || e.state === 'flank')
    && Math.hypot(e.pos.x - p.pos.x, e.pos.z - p.pos.z) < BARK_RANGE);
  if (!inFight) return;
  if (rng.next() < 0.45) {
    events.emit('bark', { speaker: 'player', line: lines[Math.floor(rng.next() * lines.length)], position: eyeOf(p), kind: 'reload' });
    ws.barkCooldown = 14;
  } else ws.barkCooldown = 4;
}

// ---------------------------------------------------------------------------------------
// shooting
// ---------------------------------------------------------------------------------------

/** One bullet path with up to one wall penetration. Returns [{hit, distance, mult}]. */
function traceBullet(ctx, origin, dir, def) {
  const { world } = ctx;
  const impacts = [];
  let o = origin, traveled = 0, mult = 1;
  for (let pass = 0; pass < 2; pass++) {
    const remaining = def.range - traveled;
    if (remaining <= 0) break;
    let hit = world.raycast(o, dir, remaining, { enemies: true, player: false });
    if (!hit?.hit && dir.y < -1e-4) {
      // the ground plane (y = 0) is walkable everywhere but not a collider; give it impacts
      const t = -o.y / dir.y;
      if (t > 0 && t <= remaining) {
        hit = { hit: true, distance: t, point: pointAt(o, dir, t), normal: { x: 0, y: 1, z: 0 }, type: 'world', id: 'ground', surface: ctx.level?.ground?.material || 'dirt', headshot: false };
      }
    }
    if (!hit?.hit) break;
    const distance = traveled + hit.distance;
    impacts.push({ hit, distance, mult });
    if (hit.type !== 'world' || hit.id === 'ground') break;
    const depth = penetrationDepth(def, hit.surface);
    if (depth < 0.03) break;
    const exit = pointAt(hit.point, dir, depth);
    if (insideAnyCollider(world, exit)) break;
    traveled = distance + depth;
    o = exit;
    mult *= def.penDamageMult ?? 0.6;
  }
  return impacts;
}

function fireShot(ctx, def, shot) {
  const { state, events, rng } = ctx;
  const p = state.player;
  const origin = eyeOf(p);
  const aim = dirFromYawPitch(shot.yaw, shot.pitch);
  const dirs = def.pellets > 1 ? pelletDirections(aim, def, shot.spread, shot.ads, rng) : [spreadDir(aim, shot.spread, rng)];
  if (state.stats) state.stats.shotsFired = (state.stats.shotsFired || 0) + 1;

  const worldHits = [];
  const enemyHits = new Map();
  let firstImpact = null;
  for (let i = 0; i < dirs.length; i++) {
    const impacts = traceBullet(ctx, origin, dirs[i], def);
    if (i === 0) firstImpact = impacts[impacts.length - 1] || null;
    for (const im of impacts) {
      const h = im.hit;
      if (h.type === 'enemy') {
        const dmg = hitDamage(def, im.distance, !!h.headshot, im.mult);
        const agg = enemyHits.get(h.id);
        if (agg) { agg.damage += dmg; agg.headshot = agg.headshot || !!h.headshot; agg.pellets++; }
        else enemyHits.set(h.id, { id: h.id, damage: dmg, headshot: !!h.headshot, point: h.point, normal: h.normal, pellets: 1, dir: dirs[i], penetrated: im.mult < 1 });
      } else {
        worldHits.push({ h, damage: hitDamage(def, im.distance, false, im.mult), penetrated: im.mult < 1 });
      }
    }
  }

  const center = dirs[0];
  const range = Math.min(def.range, 250);
  events.emit('weapon:fired', {
    weaponId: def.id, shooter: 'player', origin, dir: center,
    hitPoint: firstImpact ? firstImpact.hit.point : null,
    endPoint: firstImpact ? firstImpact.hit.point : pointAt(origin, center, range),
    ads: shot.ads > 0.5, adsBlend: shot.ads, suppressed: !!def.suppressed,
    tracer: !!shot.tracer, shotIndex: shot.shotIndex, pellets: dirs.length,
    sound: def.sound, shake: def.cameraShake,
  });

  for (const w of worldHits) {
    events.emit('hit', {
      attackerId: 'player', targetType: w.h.type === 'player' ? 'player' : 'world', targetId: w.h.id ?? null,
      point: w.h.point, normal: w.h.normal, surface: w.h.surface || 'concrete',
      damage: w.damage, headshot: false, weaponId: def.id, penetrated: w.penetrated,
    });
  }
  for (const e of enemyHits.values()) {
    events.emit('hit', {
      attackerId: 'player', targetType: 'enemy', targetId: e.id, point: e.point, normal: e.normal,
      surface: 'flesh', damage: e.damage, headshot: e.headshot, weaponId: def.id, pellets: e.pellets,
      fromDir: e.dir, penetrated: e.penetrated, distance: +Math.hypot(e.point.x - origin.x, e.point.y - origin.y, e.point.z - origin.z).toFixed(2),
    });
  }
  if (enemyHits.size && state.stats) state.stats.shotsHit = (state.stats.shotsHit || 0) + 1;
}

// ---------------------------------------------------------------------------------------
// melee
// ---------------------------------------------------------------------------------------

function resolveMelee(ctx, weaponId) {
  const { state, events, world } = ctx;
  const p = state.player;
  const m = WEAPONS[weaponId]?.melee || MELEE;
  const eye = eyeOf(p);
  const target = findMeleeTarget(p.pos, p.yaw, state.enemies, { range: m.range, coneDeg: m.coneDeg });
  if (target) {
    const chest = { x: target.pos.x, y: (target.pos.y || 0) + (target.stance === 'crouch' ? 0.8 : 1.25), z: target.pos.z };
    const clear = typeof world?.lineOfSight === 'function' ? world.lineOfSight(eye, chest) : true;
    if (clear) {
      const dx = chest.x - eye.x, dy = chest.y - eye.y, dz = chest.z - eye.z;
      const l = Math.hypot(dx, dy, dz) || 1;
      events.emit('hit', {
        attackerId: 'player', targetType: 'enemy', targetId: target.id, point: chest,
        normal: { x: -dx / l, y: -dy / l, z: -dz / l }, surface: 'flesh', fromDir: { x: dx / l, y: dy / l, z: dz / l },
        damage: m.damage, headshot: false, weaponId: 'melee', melee: true,
      });
      events.emit('weapon:melee', { hit: true, targetId: target.id, surface: 'flesh' });
      return;
    }
  }
  // whiff, or the butt-stroke lands on a wall: report the surface for audio
  const fwd = dirFromYawPitch(p.yaw, p.pitch);
  const r = world?.raycast ? world.raycast(eye, fwd, m.range, { enemies: false, player: false }) : null;
  events.emit('weapon:melee', { hit: false, surface: r?.hit ? r.surface : null, point: r?.hit ? r.point : null });
}
