// Interactables + pickups (owned by O5).
//
// SIM  createInteractionSystem(): hold-to-interact objectives (hack/plant/rescue/use),
//      auto pickups, enemy drops and hold-to-swap dropped weapons. Headless-safe:
//      no DOM, no three.js, seeded ctx.rng only; all data lives in ctx.state.
// VIEW createPickupViewSystem(): reconciles procedural models with the state every
//      frame (laptop with live progress screen, demo charge, hostage, valve, lever,
//      flare, ignition console, door panel; ammo/med/armor/grenade/gun pickups).
//      Uses ctx.THREE (never imports three) so this module stays importable in Node.
import { distXZ, dirFromYawPitch, clamp } from '../core/math.js';
import { allocId } from '../core/state.js';
import { WEAPONS } from '../weapons/weaponDefs.js';
import {
  PICKUP_KINDS, PICKUP_RADIUS, PICKUP_HEIGHT, SWAP_RADIUS, SWAP_TIME, DROP_TTL, MAX_DROPPED_WEAPONS,
  ENEMY_WEAPON, makePickup, canCollect, applyPickup, rollEnemyDrops, reserveCap, createPickupModel,
} from './pickups.js';

export const INTERACT_RADIUS = { hack: 1.9, plant: 1.9, rescue: 2.2, use: 1.9 };
export const FACE_DOT = 0.42;        // ~65 degree cone to start an interaction
export const FACE_DOT_KEEP = 0.05;   // ~87 degrees: looking away past this cancels
export const RADIUS_SLACK = 0.6;     // metres of drift allowed once started
export const BIG_HIT = 20;           // damage in one hit that knocks you off the task
export const DRAIN_RATE = 0.5;       // progress per second lost after letting go
export const LOOK_DOT_WEAPON = 0.86; // aim cone (~30 deg) to target a dropped gun

/** Pure: which view model represents an interactable (explicit def.model wins). */
export function inferModel(def) {
  if (def.model) return def.model;
  const id = String(def.id || '').toLowerCase();
  switch (def.kind) {
    case 'hack': return 'laptop';
    case 'plant': return id.includes('jammer') ? 'jammer' : 'charge';
    case 'rescue': return 'hostage';
    default:
      if (id.includes('valve')) return 'valve';
      if (id.includes('lever')) return 'lever';
      if (id.includes('flare')) return 'flare';
      if (id.includes('ignition') || id.includes('boat') || id.includes('engine')) return 'ignition';
      return 'panel';
  }
}

/** Pure: build state.interactables from a LevelDef. markerFn(name) -> {x,y,z,yaw}|null */
export function buildInteractables(level, markerFn) {
  return (level?.interactables || []).map((d) => {
    const m = markerFn(d.marker) || null;
    const off = d.offset || { x: 0, y: 0, z: 0 };
    const kind = d.kind || 'use';
    return {
      id: d.id, kind,
      pos: { x: (m?.x ?? 0) + (off.x || 0), y: (m?.y || 0) + (off.y || 0), z: (m?.z ?? 0) + (off.z || 0) },
      yaw: d.yaw ?? m?.yaw ?? 0,
      radius: d.radius ?? INTERACT_RADIUS[kind] ?? 2,
      duration: Math.max(0.1, d.duration || 2),
      prompt: d.prompt || 'Interact',
      progress: 0, done: false, enabled: d.enabled !== false,
      model: inferModel({ ...d, kind }),
      ...(m ? {} : { missingMarker: true }),
    };
  });
}

/** Pure: build state.pickups entries from a LevelDef. */
export function buildLevelPickups(state, level, markerFn) {
  const out = [];
  for (const d of level?.pickups || []) {
    if (!PICKUP_KINDS.includes(d.kind)) continue;
    const m = markerFn(d.marker); if (!m) continue;
    const off = d.offset || {};
    const pos = { x: m.x + (off.x || 0), y: (m.y || 0) + (off.y || 0), z: m.z + (off.z || 0) };
    const opts = { ...d, yaw: d.yaw };
    if (d.kind === 'grenades') { opts.frag = d.frag ?? 2; opts.flash = d.flash ?? 1; }
    out.push(makePickup(allocId(state, 'pk'), d.kind, pos, opts, state.time?.tick || 0));
  }
  return out;
}

const fwdXZ = (yaw) => ({ x: -Math.sin(yaw), z: -Math.cos(yaw) });
function facingDot(p, target, d) {
  if (d < 0.45) return 1; // standing on top of it
  const f = fwdXZ(p.yaw);
  return ((target.x - p.pos.x) * f.x + (target.z - p.pos.z) * f.z) / d;
}

/** Pure: can the player swap to this dropped gun (i.e. not already carrying it)? */
export function canSwap(state, pk) {
  const p = state.player;
  return pk.kind === 'weapon' && p.alive !== false && !(p.slots || []).some((s) => s && s.defId === pk.weaponId);
}

function weaponLookDot(p, pk) {
  const eye = { x: p.pos.x, y: p.pos.y + (p.eyeHeight ?? 1.6), z: p.pos.z };
  const to = { x: pk.pos.x - eye.x, y: pk.pos.y + 0.05 - eye.y, z: pk.pos.z - eye.z };
  const l = Math.hypot(to.x, to.y, to.z) || 1;
  const look = dirFromYawPitch(p.yaw, p.pitch || 0);
  return (to.x * look.x + to.y * look.y + to.z * look.z) / l;
}

/**
 * Pure: best thing to interact with right now.
 * -> {type:'interactable'|'pickup', id, kind, prompt, ref, dist, dot} | null
 */
export function findTarget(state) {
  const p = state.player;
  if (!p || p.alive === false) return null;
  let best = null, bestScore = -Infinity;
  for (const it of state.interactables || []) {
    if (it.done || it.enabled === false) continue;
    if (Math.abs((it.pos.y || 0) - p.pos.y) > 2.2) continue;
    const d = distXZ(it.pos, p.pos);
    if (d > it.radius) continue;
    const dot = facingDot(p, it.pos, d);
    if (dot < FACE_DOT) continue;
    const score = 2 + dot - d * 0.15; // objectives outrank dropped guns
    if (score > bestScore) { bestScore = score; best = { type: 'interactable', id: it.id, kind: it.kind, prompt: it.prompt, ref: it, dist: d, dot }; }
  }
  for (const pk of state.pickups || []) {
    if (pk.kind !== 'weapon' || !canSwap(state, pk)) continue;
    if (Math.abs(pk.pos.y - p.pos.y) > PICKUP_HEIGHT) continue;
    const d = distXZ(pk.pos, p.pos);
    if (d > SWAP_RADIUS) continue;
    const dot = weaponLookDot(p, pk);
    if (dot < (d < 0.7 ? 0.55 : LOOK_DOT_WEAPON)) continue;
    const score = dot - d * 0.1;
    if (score > bestScore) { bestScore = score; best = { type: 'pickup', id: pk.id, kind: 'swap', prompt: pk.prompt, ref: pk, dist: d, dot }; }
  }
  return best;
}

function ensureInteraction(state) {
  if (!state.interaction || typeof state.interaction !== 'object') state.interaction = { lock: false };
  if (!Array.isArray(state.interactables)) state.interactables = [];
  if (!Array.isArray(state.pickups)) state.pickups = [];
  return state.interaction;
}

export function createInteractionSystem() {
  function cancel(ctx, reason) {
    const { state, events } = ctx; const p = state.player; const cur = p?.interacting;
    if (!cur) return;
    p.interacting = null;
    if (reason !== 'released') ensureInteraction(state).lock = true; // must let go and press again
    events.emit('interact:cancel', { id: cur.id, kind: cur.kind, reason });
  }

  function spawnPickup(ctx, kind, pos, opts = {}) {
    const { state, world } = ctx;
    if (!PICKUP_KINDS.includes(kind) || !pos) return null;
    ensureInteraction(state);
    const at = { x: pos.x, y: pos.y || 0, z: pos.z };
    if (opts.snap !== false && world?.groundHeight) {
      try {
        const gy = world.groundHeight(at.x, at.z, at.y + 0.6);
        if (Number.isFinite(gy) && gy <= at.y + 0.6 && gy > at.y - 4) at.y = gy;
      } catch { /* physics not ready */ }
    }
    const pk = makePickup(allocId(state, 'pk'), kind, at, opts, state.time?.tick || 0);
    state.pickups.push(pk);
    if (kind === 'weapon' && pk.dropped) {
      const guns = state.pickups.filter((x) => x.kind === 'weapon' && x.dropped);
      for (let i = 0; i < guns.length - MAX_DROPPED_WEAPONS; i++) state.pickups.splice(state.pickups.indexOf(guns[i]), 1);
    }
    return pk.id;
  }

  function onEnemyKilled(ctx, ev) {
    const { state, rng } = ctx;
    if (!ev || ev.noDrop || !state.player) return;
    const enemy = (state.enemies || []).find((e) => e.id === ev.id);
    const at = ev.position || enemy?.pos; if (!at) return;
    const weaponId = enemy?.weaponId || ENEMY_WEAPON[ev.type] || 'rifle';
    const drops = rollEnemyDrops(rng, ev.type, weaponId);
    drops.forEach((d, i) => {
      const a = rng.next() * Math.PI * 2, r = (d.kind === 'weapon' ? 0.55 : 0.25) + rng.next() * 0.45;
      spawnPickup(ctx, d.kind, { x: at.x + Math.cos(a) * r, y: at.y || 0, z: at.z + Math.sin(a) * r }, { ...d.opts, yaw: rng.next() * Math.PI * 2 + i });
    });
  }

  function doSwap(ctx, pk) {
    const { state, events, services } = ctx; const p = state.player;
    p.slots = p.slots || [];
    const before = p.slots.map((s) => (s ? { ...s } : null));
    const def = WEAPONS[pk.weaponId];
    if (services.weapons?.giveWeapon) {
      try { services.weapons.giveWeapon(pk.weaponId); } catch (err) { console.error('[interaction] giveWeapon failed', err); }
    }
    let idx = p.slots.findIndex((s) => s && s.defId === pk.weaponId);
    if (idx < 0) { // no weapons service (or it refused): swap the held slot ourselves
      idx = p.slots.length ? clamp(p.currentSlot || 0, 0, p.slots.length - 1) : 0;
      p.slots[idx] = { defId: pk.weaponId, ammo: 0, reserve: 0 };
    }
    const slot = p.slots[idx];
    slot.ammo = clamp(Math.round(pk.ammo || 0), 0, def?.magSize ?? 999);
    slot.reserve = clamp(Math.round(pk.reserve || 0), 0, reserveCap(pk.weaponId));
    const i = state.pickups.indexOf(pk); if (i >= 0) state.pickups.splice(i, 1);
    // whatever we let go of lands where the new gun was
    const after = new Set(p.slots.filter(Boolean).map((s) => s.defId));
    for (const b of before) {
      if (!b || after.has(b.defId) || !WEAPONS[b.defId]) continue;
      spawnPickup(ctx, 'weapon', { x: pk.pos.x + 0.25, y: pk.pos.y, z: pk.pos.z + 0.15 }, { weaponId: b.defId, ammo: b.ammo, reserve: b.reserve, dropped: true, yaw: (pk.yaw || 0) + 1.1, snap: false });
    }
    events.emit('pickup', { kind: 'weapon', amount: (pk.ammo || 0) + (pk.reserve || 0), weaponId: pk.weaponId, id: pk.id, position: { ...pk.pos } });
  }

  function updatePickups(ctx) {
    const { state, events } = ctx; const p = state.player; const tick = state.time?.tick || 0;
    for (let i = state.pickups.length - 1; i >= 0; i--) {
      const pk = state.pickups[i];
      if (pk.expireTick != null && tick >= pk.expireTick) { state.pickups.splice(i, 1); continue; }
      if (p.alive === false) continue;
      if (Math.abs(pk.pos.y - p.pos.y) > PICKUP_HEIGHT || distXZ(pk.pos, p.pos) > PICKUP_RADIUS) continue;
      const res = applyPickup(state, pk);
      if (!res) continue;
      if (res.consumed) state.pickups.splice(i, 1);
      const payload = { kind: res.kind, amount: res.amount, id: pk.id, position: { ...pk.pos } };
      if (res.weaponId) payload.weaponId = res.weaponId;
      if (res.kind === 'grenades') { payload.frag = res.frag; payload.flash = res.flash; }
      events.emit('pickup', payload);
    }
  }

  const sys = {
    name: 'interaction',
    init(ctx) {
      const { events } = ctx;
      ensureInteraction(ctx.state);
      ctx.services.interact = {
        setEnabled(id, v) {
          const it = ctx.state.interactables.find((i) => i.id === id); if (!it) return false;
          it.enabled = !!v;
          if (!v && ctx.state.player?.interacting?.id === id) cancel(ctx, 'disabled');
          return true;
        },
        get: (id) => ctx.state.interactables.find((i) => i.id === id) || null,
        isDone: (id) => !!ctx.state.interactables.find((i) => i.id === id)?.done,
        /** Debug/scripted: finish an interactable as if the player held it through. */
        complete(id) {
          const it = ctx.state.interactables.find((i) => i.id === id); if (!it || it.done) return false;
          if (ctx.state.player?.interacting?.id === id) ctx.state.player.interacting = null;
          it.done = true; it.progress = 1; it.completedTick = ctx.state.time?.tick || 0;
          ctx.events.emit('interact:complete', { id: it.id, kind: it.kind });
          return true;
        },
        reset(id) { const it = ctx.state.interactables.find((i) => i.id === id); if (it) { it.done = false; it.progress = 0; it.detonated = false; } return !!it; },
        target: () => findTarget(ctx.state),
      };
      ctx.services.pickups = {
        spawn: (kind, pos, opts = {}) => spawnPickup(ctx, kind, pos, opts),
        remove(id) { const i = ctx.state.pickups.findIndex((x) => x.id === id); if (i >= 0) ctx.state.pickups.splice(i, 1); return i >= 0; },
        list: () => ctx.state.pickups,
        canCollect: (pk) => canCollect(ctx.state, pk),
      };
      events.on('enemy:killed', (ev) => onEnemyKilled(ctx, ev));
      events.on('player:damaged', (ev) => {
        if (!ctx.state.player?.interacting) return;
        const src = String(ev?.source || '');
        if ((ev?.amount || 0) >= BIG_HIT || /explo|frag|grenade|barrel/.test(src)) cancel(ctx, 'hit');
      });
      events.on('flashbang', (ev) => { if ((ev?.intensity || 0) >= 0.5) cancel(ctx, 'flashed'); });
      events.on('player:died', () => cancel(ctx, 'dead'));
      events.on('explosion', (ev) => {
        const at = ev?.position; if (!at) return;
        for (const it of ctx.state.interactables || []) {
          if (it.kind === 'plant' && it.done && !it.detonated && Math.hypot(at.x - it.pos.x, (at.y || 0) - it.pos.y, at.z - it.pos.z) < 4) it.detonated = true;
        }
      });
    },
    onMissionLoad(ctx, mission, level) {
      const { state } = ctx;
      ensureInteraction(state).lock = false;
      const markerFn = (name) => ctx.services.level?.marker?.(name) || null;
      state.interactables = buildInteractables(level, markerFn);
      state.pickups = buildLevelPickups(state, level, markerFn);
      if (state.player) { state.player.interacting = null; state.player.nearbyInteractable = null; state.player.interactPrompt = null; }
    },
    onCheckpointRestore(ctx) {
      const { state } = ctx;
      ensureInteraction(state).lock = true; // the key may still be held from before the restart
      if (state.player) { state.player.interacting = null; state.player.nearbyInteractable = null; state.player.interactPrompt = null; }
    },
    update(ctx, dt) {
      const { state, input, events } = ctx; const p = state.player;
      if (!p) return;
      const I = ensureInteraction(state);
      updatePickups(ctx);
      const held = !!input?.isDown?.('interact');
      if (!held) I.lock = false;
      if (p.alive === false) { cancel(ctx, 'dead'); p.nearbyInteractable = null; p.interactPrompt = null; return; }

      const target = findTarget(state);
      p.nearbyInteractable = target ? target.id : null;
      p.interactPrompt = target ? { id: target.id, kind: target.kind, prompt: target.prompt, source: target.type, key: input?.keyFor?.('interact') || 'KeyF' } : null;

      if (!p.interacting && held && !I.lock && target) {
        const startAt = target.type === 'interactable' ? (target.ref.progress || 0) : 0;
        p.interacting = { id: target.id, progress: startAt, kind: target.kind, source: target.type };
        events.emit('interact:start', { id: target.id, kind: target.kind });
      }

      const cur = p.interacting;
      if (cur) {
        const isIt = cur.source !== 'pickup';
        const ref = isIt ? state.interactables.find((i) => i.id === cur.id) : state.pickups.find((x) => x.id === cur.id);
        let reason = null;
        if (!held) reason = 'released';
        else if (!ref || (isIt && (ref.done || ref.enabled === false)) || (!isIt && !canSwap(state, ref))) reason = 'invalid';
        else if (Math.abs((ref.pos.y || 0) - p.pos.y) > 2.4 || distXZ(ref.pos, p.pos) > (isIt ? ref.radius : SWAP_RADIUS) + RADIUS_SLACK) reason = 'moved';
        else if ((isIt ? facingDot(p, ref.pos, distXZ(ref.pos, p.pos)) : weaponLookDot(p, ref) + 0.35) < FACE_DOT_KEEP) reason = 'facing';
        else if (p.weaponState && p.weaponState.lastShotTick === state.time?.tick) reason = 'fired';
        if (reason) cancel(ctx, reason);
        else if (isIt) {
          ref.progress = Math.min(1, (ref.progress || 0) + dt / ref.duration);
          cur.progress = ref.progress;
          if (ref.progress >= 1 - 1e-9) {
            ref.progress = 1; ref.done = true; ref.completedTick = state.time?.tick || 0;
            p.interacting = null; I.lock = true;
            events.emit('interact:complete', { id: ref.id, kind: ref.kind });
          }
        } else {
          cur.progress = Math.min(1, cur.progress + dt / SWAP_TIME);
          if (cur.progress >= 1 - 1e-9) {
            p.interacting = null; I.lock = true;
            events.emit('interact:complete', { id: ref.id, kind: 'swap' });
            doSwap(ctx, ref);
          }
        }
      }
      // partial progress bleeds away once nobody is working on it
      for (const it of state.interactables) {
        if (it.done || !(it.progress > 0) || p.interacting?.id === it.id) continue;
        it.progress = Math.max(0, it.progress - DRAIN_RATE * dt);
      }
    },
  };
  return sys;
}

// ===========================================================================
// VIEW
// ===========================================================================

let imatCache = null;
function imats(THREE, lib) {
  if (imatCache) return imatCache;
  const std = (color, roughness = 0.7, metalness = 0, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });
  const fromLib = (name, fallback) => { try { return lib?.get?.(name) || fallback; } catch { return fallback; } };
  imatCache = {
    tableTop: std(0x55574f, 0.78, 0.35),
    frame: std(0x2a2c2e, 0.45, 0.75),
    shell: std(0x2c2e2b, 0.55, 0.25),
    rubber: std(0x151515, 0.95, 0),
    keys: std(0x0f1011, 0.8, 0.1),
    caseOd: std(0x3c4130, 0.6, 0.1),
    c4: std(0x5d5c40, 0.88, 0),
    label: std(0xbcaa7c, 0.9, 0),
    tape: std(0x1b1b1b, 0.55, 0),
    wireRed: std(0x9b1d16, 0.5, 0),
    wireBlack: std(0x101010, 0.5, 0),
    poly: std(0x202224, 0.7, 0.05),
    valveRed: std(0x8f2a1b, 0.55, 0.35),
    pipe: std(0x6e675b, 0.62, 0.7),
    rust: fromLib('rust', std(0x6a3d24, 0.9, 0.3)),
    concrete: fromLib('concrete', std(0x8a8a85, 0.95, 0)),
    yellow: std(0xb38a2b, 0.55, 0.3),
    grey: std(0x777b80, 0.5, 0.55),
    darkGrey: std(0x34373a, 0.6, 0.5),
    flareRed: std(0xa3261b, 0.5, 0.05),
    hair: std(0x1d1814, 0.9, 0),
    cloth: std(0x23211f, 0.95, 0),
    tie: std(0x0c0c0c, 0.4, 0),
  };
  return imatCache;
}
const led = (THREE, color) => new THREE.MeshStandardMaterial({ color: 0x1a0d0b, emissive: color, emissiveIntensity: 0, roughness: 0.3 });

const vgeo = new Map();
const G = (key, make) => { if (!vgeo.has(key)) vgeo.set(key, make()); return vgeo.get(key); };
function m(THREE, geometry, material, x = 0, y = 0, z = 0, parent = null) {
  const o = new THREE.Mesh(geometry, material); o.position.set(x, y, z); o.castShadow = true; o.receiveShadow = true;
  if (parent) parent.add(o); return o;
}
const tube = (THREE, pts, r) => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p))), 16, r, 5, false);

// ---- laptop with progress screen --------------------------------------------------------
const SCREEN_FILES = {
  intel_laptop: 'manifest_q3.db', hotel_intel: 'ledger_0922.xls', bunker_door: 'door_ctl.bin', radar_override: 'rdr_sched.cfg',
  comms_upload: 'wire_payload.pkg', embassy_server: 'srv_logs.tar', lobby_override: 'elev_ctl.cfg', core_override: 'core_auth.key', launch_abort: 'abort_seq.bin',
};
function drawScreen(g, W, H, it, blink) {
  const file = SCREEN_FILES[it.id] || `${String(it.id).replace(/[^a-z0-9_]/gi, '').slice(0, 14)}.dat`;
  const verb = /upload/i.test(it.prompt) ? 'push' : /override|abort|bypass/i.test(it.prompt) ? 'inject' : 'copy';
  g.fillStyle = '#070a0d'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#11181f'; g.fillRect(0, 0, W, 22);
  g.font = 'bold 14px "Consolas", "Courier New", monospace'; g.textBaseline = 'middle';
  g.fillStyle = '#d4a24c'; g.fillText('SIPHON 2.3', 8, 11);
  g.fillStyle = '#6f7a83'; g.textAlign = 'right'; g.fillText(it.done ? 'IDLE' : it.progress > 0 ? 'LINKED' : 'NO LINK', W - 8, 11); g.textAlign = 'left';
  const p = it.done ? 1 : it.progress || 0;
  const lines = [];
  if (p <= 0 && !it.done) { lines.push('> awaiting link' + (blink ? '_' : ' ')); lines.push(''); lines.push('  host locked'); }
  else {
    lines.push('> link ............ ok');
    if (p > 0.12 || it.done) lines.push('> auth bypass ..... ok');
    if (p > 0.3 || it.done) lines.push('> mount vol0 ...... ok');
    if (p > 0.45 || it.done) lines.push(`> ${verb} ${file}`);
    if (it.done) lines.push('> done. close link');
  }
  g.font = '13px "Consolas", "Courier New", monospace'; g.fillStyle = '#c9d6df';
  lines.forEach((t, i) => g.fillText(t, 10, 40 + i * 17));
  const by = H - 30, bw = W - 20;
  g.strokeStyle = '#56616a'; g.lineWidth = 1; g.strokeRect(10.5, by + 0.5, bw, 14);
  g.fillStyle = it.done ? '#7fb7d9' : '#d4a24c'; g.fillRect(12, by + 2, (bw - 3) * p, 11);
  g.fillStyle = '#c9d6df'; g.font = 'bold 12px "Consolas", monospace'; g.textAlign = 'right';
  g.fillText(it.done ? 'COMPLETE' : `${Math.floor(p * 100)}%`, W - 10, by - 9); g.textAlign = 'left';
}

function buildLaptop(THREE, it, M) {
  const root = new THREE.Group();
  // folding field table
  m(THREE, G('tbl_top', () => new THREE.BoxGeometry(0.92, 0.03, 0.6)), M.tableTop, 0, 0.735, 0, root);
  const leg = G('tbl_leg', () => new THREE.CylinderGeometry(0.013, 0.013, 0.72, 8));
  for (const [x, z] of [[-0.42, -0.26], [0.42, -0.26], [-0.42, 0.26], [0.42, 0.26]]) m(THREE, leg, M.frame, x, 0.36, z, root);
  const bar = G('tbl_bar', () => new THREE.BoxGeometry(0.84, 0.02, 0.02));
  m(THREE, bar, M.frame, 0, 0.16, -0.26, root); m(THREE, bar, M.frame, 0, 0.16, 0.26, root);
  // rugged laptop
  const lap = new THREE.Group(); lap.position.set(0.04, 0.75, 0.05); lap.rotation.y = -0.14; root.add(lap);
  m(THREE, G('lap_base', () => new THREE.BoxGeometry(0.34, 0.026, 0.245)), M.shell, 0, 0.013, 0, lap);
  m(THREE, G('lap_keys', () => new THREE.BoxGeometry(0.3, 0.003, 0.11)), M.keys, 0, 0.027, -0.025, lap);
  m(THREE, G('lap_pad', () => new THREE.BoxGeometry(0.08, 0.002, 0.05)), M.keys, 0, 0.027, 0.08, lap);
  const bump = G('lap_bump', () => new THREE.BoxGeometry(0.035, 0.03, 0.035));
  for (const [x, z] of [[-0.165, -0.115], [0.165, -0.115], [-0.165, 0.115], [0.165, 0.115]]) m(THREE, bump, M.rubber, x, 0.014, z, lap);
  const hinge = new THREE.Group(); hinge.position.set(0, 0.026, -0.118); hinge.rotation.x = -0.3; lap.add(hinge);
  m(THREE, G('lap_lid', () => new THREE.BoxGeometry(0.34, 0.235, 0.014)), M.shell, 0, 0.1175, -0.007, hinge);
  const W = 320, H = 200;
  let canvas = null, g2 = null, tex = null;
  if (typeof document !== 'undefined') {
    canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H; g2 = canvas.getContext('2d');
    tex = new THREE.CanvasTexture(canvas); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  }
  const screenMat = new THREE.MeshBasicMaterial({ map: tex, color: tex ? 0xffffff : 0x203040 });
  const screen = new THREE.Mesh(G('lap_screen', () => new THREE.PlaneGeometry(0.3, 0.1875)), screenMat);
  screen.position.set(0, 0.12, 0.0008); screen.userData.noHighlight = true; hinge.add(screen);
  // siphon dongle + cable
  const dev = new THREE.Group(); dev.position.set(0.3, 0.75, 0.02); dev.rotation.y = 0.4; root.add(dev);
  m(THREE, G('dev_box', () => new THREE.BoxGeometry(0.1, 0.034, 0.068)), M.poly, 0, 0.017, 0, dev);
  m(THREE, G('dev_ant', () => new THREE.CylinderGeometry(0.004, 0.005, 0.11, 6)), M.rubber, -0.035, 0.085, -0.02, dev);
  const devLed = m(THREE, G('dev_led', () => new THREE.BoxGeometry(0.008, 0.004, 0.004)), led(THREE, 0x47ff7a), 0.03, 0.03, 0.035, dev);
  devLed.userData.noHighlight = true;
  m(THREE, G('dev_cable', () => tube(THREE, [[0.205, 0.76, 0.0], [0.24, 0.752, 0.05], [0.27, 0.752, 0.04], [0.255, 0.767, 0.02]], 0.004)), M.rubber, 0, 0, 0, root);
  // hard case on the floor
  const cs = new THREE.Group(); cs.position.set(-0.7, 0, 0.18); cs.rotation.y = 0.35; root.add(cs);
  m(THREE, G('case_body', () => new THREE.BoxGeometry(0.52, 0.2, 0.36)), M.caseOd, 0, 0.1, 0, cs);
  m(THREE, G('case_seam', () => new THREE.BoxGeometry(0.53, 0.02, 0.37)), M.rubber, 0, 0.15, 0, cs);
  const latch = G('case_latch', () => new THREE.BoxGeometry(0.05, 0.04, 0.012));
  m(THREE, latch, M.rubber, -0.14, 0.15, 0.185, cs); m(THREE, latch, M.rubber, 0.14, 0.15, 0.185, cs);
  let lastKey = '';
  return {
    root,
    update(it, t) {
      const blink = Math.floor(t * 2) % 2 === 0;
      const key = `${it.done}|${Math.floor((it.progress || 0) * 100)}|${blink}`;
      if (g2 && key !== lastKey) { lastKey = key; drawScreen(g2, W, H, it, blink); tex.needsUpdate = true; }
      const working = !it.done && it.progress > 0;
      devLed.material.emissiveIntensity = it.done ? 1.6 : working ? (Math.floor(t * 8) % 2 ? 2.2 : 0.2) : 0;
    },
  };
}

// ---- demolition charge / jammer ------------------------------------------------------------
function buildCharge(THREE, it, M, jammer = false) {
  const root = new THREE.Group();
  const body = new THREE.Group(); root.add(body);
  body.rotation.y = 0.45;
  const ledMat = led(THREE, 0xff2a14);
  if (!jammer) {
    const brick = G('c4_brick', () => new THREE.BoxGeometry(0.28, 0.05, 0.075));
    m(THREE, brick, M.c4, 0, 0.025, -0.039, body); m(THREE, brick, M.c4, 0, 0.025, 0.039, body);
    const lab = G('c4_label', () => new THREE.BoxGeometry(0.11, 0.0505, 0.0755));
    m(THREE, lab, M.label, 0.04, 0.025, -0.039, body); m(THREE, lab, M.label, 0.04, 0.025, 0.039, body);
    const strap = G('c4_strap', () => new THREE.BoxGeometry(0.022, 0.054, 0.158));
    m(THREE, strap, M.tape, -0.085, 0.026, 0, body); m(THREE, strap, M.tape, 0.1, 0.026, 0, body);
    m(THREE, G('det_box', () => new THREE.BoxGeometry(0.065, 0.03, 0.05)), M.poly, -0.03, 0.065, 0, body);
    m(THREE, G('det_ant', () => new THREE.CylinderGeometry(0.0018, 0.0025, 0.13, 5)), M.rubber, -0.055, 0.145, -0.012, body);
    m(THREE, G('det_wr', () => tube(THREE, [[0.0, 0.07, 0.012], [0.04, 0.085, 0.02], [0.09, 0.06, 0.03], [0.12, 0.04, 0.04]], 0.0022)), M.wireRed, 0, 0, 0, body);
    m(THREE, G('det_wb', () => tube(THREE, [[0.0, 0.07, -0.012], [0.05, 0.09, -0.03], [0.1, 0.06, -0.04], [0.125, 0.04, -0.045]], 0.0022)), M.wireBlack, 0, 0, 0, body);
    m(THREE, G('det_led', () => new THREE.SphereGeometry(0.0055, 8, 6)), ledMat, -0.012, 0.082, 0.018, body).userData.noHighlight = true;
  } else {
    m(THREE, G('jam_box', () => new THREE.BoxGeometry(0.36, 0.15, 0.24)), M.caseOd, 0, 0.075, 0, body);
    m(THREE, G('jam_lid', () => new THREE.BoxGeometry(0.37, 0.018, 0.25)), M.rubber, 0, 0.152, 0, body);
    const ant = G('jam_ant', () => new THREE.CylinderGeometry(0.004, 0.007, 0.42, 6));
    for (const [x, z, r] of [[-0.13, -0.08, -0.08], [0, -0.09, 0], [0.13, -0.08, 0.08]]) { const a = m(THREE, ant, M.rubber, x, 0.37, z, body); a.rotation.z = r; }
    m(THREE, G('jam_panel', () => new THREE.BoxGeometry(0.12, 0.05, 0.004)), M.keys, 0.06, 0.09, 0.121, body);
    m(THREE, G('jam_led', () => new THREE.BoxGeometry(0.012, 0.012, 0.006)), ledMat, -0.1, 0.11, 0.121, body).userData.noHighlight = true;
  }
  return {
    root,
    update(it, t) {
      const shown = (it.done || it.progress > 0.08) && !it.detonated;
      root.visible = shown;
      if (!shown) return;
      body.position.y = it.done ? 0 : (1 - Math.min(1, it.progress * 2.5)) * 0.06; // settles as it is placed
      ledMat.emissiveIntensity = it.done ? ((t % 1) < 0.12 ? 5 : 0.15) : 0;
    },
  };
}

// ---- hostage --------------------------------------------------------------------------------
function buildHostage(THREE, it, M) {
  const vip = /ambassador|weiss/i.test(it.id);
  const jacket = new THREE.MeshStandardMaterial({ color: vip ? 0x34383e : 0x4a4032, roughness: 0.92 });
  const pants = new THREE.MeshStandardMaterial({ color: vip ? 0x24262a : 0x2f3238, roughness: 0.9 });
  const skin = new THREE.MeshStandardMaterial({ color: vip ? 0xd2ab90 : 0x9a6a4c, roughness: 0.7 });
  const root = new THREE.Group();
  const pelvis = new THREE.Group(); root.add(pelvis);
  m(THREE, G('h_hips', () => new THREE.CapsuleGeometry(0.13, 0.1, 4, 10).rotateZ(Math.PI / 2)), pants, 0, 0, 0, pelvis).scale.set(1, 1, 0.75);
  const torso = new THREE.Group(); torso.position.y = 0.06; pelvis.add(torso);
  m(THREE, G('h_torso', () => new THREE.CapsuleGeometry(0.15, 0.3, 4, 12)), jacket, 0, 0.25, 0, torso).scale.set(1.05, 1, 0.68);
  m(THREE, G('h_collar', () => new THREE.CylinderGeometry(0.06, 0.08, 0.06, 10)), jacket, 0, 0.5, 0, torso);
  const neck = new THREE.Group(); neck.position.y = 0.53; torso.add(neck);
  m(THREE, G('h_neck', () => new THREE.CylinderGeometry(0.045, 0.05, 0.08, 8)), skin, 0, 0.03, 0, neck);
  const head = m(THREE, G('h_head', () => new THREE.SphereGeometry(0.105, 16, 12)), skin, 0, 0.15, 0.01, neck); head.scale.set(0.92, 1.08, 1);
  m(THREE, G('h_hair', () => new THREE.SphereGeometry(0.11, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.55)), M.hair, 0, 0.165, -0.008, neck).scale.set(0.95, 1.05, 1.02);
  const blind = m(THREE, G('h_blind', () => new THREE.CylinderGeometry(0.104, 0.104, 0.035, 16, 1, true)), M.cloth, 0, 0.17, 0.012, neck);
  blind.scale.set(0.95, 1, 1.03);
  const limb = (len, r, key) => G(key, () => new THREE.CapsuleGeometry(r, len - 2 * r, 4, 8).translate(0, -len / 2, 0));
  const arms = [];
  for (const s of [-1, 1]) {
    const sh = new THREE.Group(); sh.position.set(0.2 * s, 0.44, 0); torso.add(sh);
    m(THREE, limb(0.3, 0.048, 'h_uarm'), jacket, 0, 0, 0, sh);
    const el = new THREE.Group(); el.position.y = -0.3; sh.add(el);
    m(THREE, limb(0.27, 0.04, 'h_farm'), jacket, 0, 0, 0, el);
    m(THREE, G('h_hand', () => new THREE.SphereGeometry(0.04, 8, 6)), skin, 0, -0.29, 0, el).scale.set(0.8, 1.1, 0.6);
    arms.push({ s, sh, el });
  }
  const legs = [];
  for (const s of [-1, 1]) {
    const hip = new THREE.Group(); hip.position.set(0.095 * s, -0.02, 0); pelvis.add(hip);
    m(THREE, limb(0.45, 0.07, 'h_thigh'), pants, 0, 0, 0, hip);
    const knee = new THREE.Group(); knee.position.y = -0.45; hip.add(knee);
    m(THREE, limb(0.44, 0.056, 'h_shin'), pants, 0, 0, 0, knee);
    const foot = m(THREE, G('h_foot', () => new THREE.BoxGeometry(0.1, 0.07, 0.24)), M.rubber, 0, -0.45, 0.06, knee);
    legs.push({ s, hip, knee, foot });
  }
  const tie = m(THREE, G('h_tie', () => new THREE.TorusGeometry(0.035, 0.007, 6, 14)), M.tie, 0, 0.13, -0.2, torso);
  tie.rotation.x = Math.PI / 2;
  // pose: 0 kneeling bound -> 1 standing free
  let doneAt = it.done ? -1e3 : null; // rebuilt after a restore: already on their feet
  const L = (a, b, k) => a + (b - a) * k;
  return {
    root,
    update(it, t, dt) {
      if (it.done && doneAt == null) doneAt = t;
      const k0 = doneAt == null ? 0 : clamp((t - doneAt) / 1.3, 0, 1);
      const k = k0 * k0 * (3 - 2 * k0);
      const breathe = Math.sin(t * 1.7) * 0.012;
      const look = !it.done && it.progress > 0 ? 0.35 : 0; // lifts the head when someone works the ties
      pelvis.position.y = L(0.55, 0.95, k);
      torso.rotation.x = L(0.28 + breathe, 0.04 + breathe * 0.5, k);
      neck.rotation.x = L(0.42 - look, 0.05, k);
      for (const g of legs) {
        g.hip.rotation.x = L(0, 0, k); g.hip.rotation.z = 0.04 * g.s;
        g.knee.rotation.x = L(Math.PI / 2, 0, k);
        g.foot.rotation.x = L(-Math.PI / 2 + 0.15, 0, k);
      }
      for (const a of arms) {
        a.sh.rotation.x = L(0.5, -0.06, k); a.sh.rotation.z = L(0.32 * a.s, 0.09 * a.s, k);
        a.el.rotation.x = L(0.55, -0.25, k); a.el.rotation.z = L(-0.55 * a.s, 0, k);
      }
      tie.visible = !it.done; blind.visible = k < 0.5;
    },
  };
}

// ---- valve, lever, flare, ignition console, door panel ------------------------------------
function buildValve(THREE, it, M) {
  const root = new THREE.Group();
  const pipe = G('v_pipe', () => new THREE.CylinderGeometry(0.11, 0.11, 2.6, 18).rotateZ(Math.PI / 2));
  m(THREE, pipe, M.pipe, 0, 0.42, 0, root);
  const flange = G('v_flange', () => new THREE.CylinderGeometry(0.17, 0.17, 0.035, 20).rotateZ(Math.PI / 2));
  for (const x of [-0.22, 0.22, -1.05, 1.05]) m(THREE, flange, M.pipe, x, 0.42, 0, root);
  const bolt = G('v_bolt', () => new THREE.CylinderGeometry(0.012, 0.012, 0.06, 6).rotateZ(Math.PI / 2));
  for (const x of [-0.22, 0.22]) for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; m(THREE, bolt, M.rust, x, 0.42 + Math.cos(a) * 0.14, Math.sin(a) * 0.14, root); }
  m(THREE, G('v_body', () => new THREE.SphereGeometry(0.17, 16, 12)), M.valveRed, 0, 0.42, 0, root).scale.set(1.15, 1, 0.9);
  m(THREE, G('v_bonnet', () => new THREE.CylinderGeometry(0.075, 0.1, 0.34, 14)), M.valveRed, 0, 0.72, 0, root);
  m(THREE, G('v_stem', () => new THREE.CylinderGeometry(0.018, 0.018, 0.3, 8)), M.pipe, 0, 0.98, 0, root);
  for (const x of [-0.85, 0.85]) {
    m(THREE, G('v_sup', () => new THREE.BoxGeometry(0.3, 0.31, 0.36)), M.concrete, x, 0.155, 0, root);
    m(THREE, G('v_saddle', () => new THREE.BoxGeometry(0.06, 0.04, 0.3)), M.rust, x, 0.33, 0, root);
  }
  const wheel = new THREE.Group(); wheel.position.y = 1.08; root.add(wheel);
  m(THREE, G('v_rim', () => new THREE.TorusGeometry(0.21, 0.018, 8, 28).rotateX(Math.PI / 2)), M.valveRed, 0, 0, 0, wheel);
  m(THREE, G('v_hub', () => new THREE.CylinderGeometry(0.035, 0.035, 0.05, 10)), M.valveRed, 0, 0, 0, wheel);
  const spoke = G('v_spoke', () => new THREE.CylinderGeometry(0.01, 0.01, 0.2, 6).rotateZ(Math.PI / 2).translate(0.1, 0, 0));
  for (let i = 0; i < 5; i++) { const s = m(THREE, spoke, M.valveRed, 0, 0, 0, wheel); s.rotation.y = (i / 5) * Math.PI * 2; }
  m(THREE, G('v_knob', () => new THREE.CylinderGeometry(0.014, 0.014, 0.09, 8)), M.rubber, 0.21, 0.05, 0, wheel);
  let ang = 0;
  return {
    root,
    update(it, t, dt) {
      const target = (it.done ? 1 : it.progress || 0) * Math.PI * 5; // two and a half turns to close
      ang += (target - ang) * Math.min(1, dt * 10);
      wheel.rotation.y = -ang;
    },
  };
}

function buildLever(THREE, it, M) {
  const root = new THREE.Group();
  m(THREE, G('lv_post', () => new THREE.BoxGeometry(0.1, 1.05, 0.1)), M.darkGrey, 0, 0.525, -0.05, root);
  m(THREE, G('lv_base', () => new THREE.BoxGeometry(0.3, 0.04, 0.3)), M.darkGrey, 0, 0.02, -0.05, root);
  m(THREE, G('lv_box', () => new THREE.BoxGeometry(0.42, 0.5, 0.2)), M.yellow, 0, 1.15, 0, root);
  m(THREE, G('lv_door', () => new THREE.BoxGeometry(0.38, 0.46, 0.012)), M.grey, 0, 1.15, 0.104, root);
  m(THREE, G('lv_slot', () => new THREE.BoxGeometry(0.03, 0.3, 0.02)), M.keys, 0.24, 1.15, 0.02, root);
  const lampMat = led(THREE, 0xff3a1e);
  const lampGo = led(THREE, 0x3cff6a);
  m(THREE, G('lv_lamp', () => new THREE.CylinderGeometry(0.022, 0.022, 0.02, 12).rotateX(Math.PI / 2)), lampMat, -0.1, 1.33, 0.115, root).userData.noHighlight = true;
  m(THREE, G('lv_lamp', () => new THREE.CylinderGeometry(0.022, 0.022, 0.02, 12).rotateX(Math.PI / 2)), lampGo, 0.0, 1.33, 0.115, root).userData.noHighlight = true;
  const pivot = new THREE.Group(); pivot.position.set(0.24, 1.15, 0.02); root.add(pivot);
  m(THREE, G('lv_hub', () => new THREE.CylinderGeometry(0.035, 0.035, 0.05, 12).rotateZ(Math.PI / 2)), M.darkGrey, 0.02, 0, 0, pivot);
  m(THREE, G('lv_arm', () => new THREE.CylinderGeometry(0.014, 0.014, 0.38, 8).translate(0, 0.19, 0)), M.grey, 0.045, 0, 0, pivot);
  m(THREE, G('lv_grip', () => new THREE.CylinderGeometry(0.022, 0.022, 0.11, 10).rotateZ(Math.PI / 2)), M.rubber, 0.08, 0.38, 0, pivot);
  let a = -0.75;
  return {
    root,
    update(it, t, dt) {
      const target = -0.75 + 1.9 * (it.done ? 1 : it.progress || 0);
      a += (target - a) * Math.min(1, dt * 12);
      pivot.rotation.x = a;
      lampMat.emissiveIntensity = it.done ? 0 : 1.4;
      lampGo.emissiveIntensity = it.done ? 1.8 : 0;
    },
  };
}

function buildFlare(THREE, it, M) {
  const root = new THREE.Group();
  const stick = new THREE.Group(); root.add(stick);
  m(THREE, G('fl_body', () => new THREE.CylinderGeometry(0.019, 0.019, 0.3, 12)), M.flareRed, 0, 0.15, 0, stick);
  m(THREE, G('fl_cap', () => new THREE.CylinderGeometry(0.021, 0.021, 0.05, 12)), M.rubber, 0, 0.325, 0, stick);
  m(THREE, G('fl_band', () => new THREE.CylinderGeometry(0.0195, 0.0195, 0.04, 12)), M.label, 0, 0.12, 0, stick);
  const flameMat = new THREE.MeshStandardMaterial({ color: 0x2a0503, emissive: 0xff3a1a, emissiveIntensity: 0, roughness: 0.6 });
  const head = m(THREE, G('fl_head', () => new THREE.SphereGeometry(0.024, 10, 8)), flameMat, 0, 0.31, 0, stick);
  head.userData.noHighlight = true; head.castShadow = false;
  // soft additive glow + rising smoke
  let glowTex = null;
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.35, 'rgba(255,255,255,0.35)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64); glowTex = new THREE.CanvasTexture(c);
  }
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xff3a1a, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, opacity: 0 }));
  glow.scale.setScalar(0.9); glow.userData.noHighlight = true; root.add(glow);
  const puffs = [];
  for (let i = 0; i < 9; i++) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0x8a4c46, transparent: true, depthWrite: false, opacity: 0 }));
    s.userData.noHighlight = true; s.userData.seed = i / 9; root.add(s); puffs.push(s);
  }
  // one light, created up front so the light count never changes mid-mission (no shader recompiles)
  const light = new THREE.PointLight(0xff3018, 0, 9, 2); light.position.set(0, 0.5, 0); root.add(light);
  return {
    root,
    update(it, t) {
      const lit = !!it.done;
      if (lit) { stick.rotation.set(0.18, 0, 0); stick.position.set(0, -0.06, 0); } else { stick.rotation.set(0, 0, Math.PI / 2); stick.position.set(0.15, 0.02, 0); }
      const flick = lit ? 0.75 + 0.25 * Math.sin(t * 31) * Math.sin(t * 17.3) + 0.1 * Math.sin(t * 5.1) : 0;
      flameMat.emissiveIntensity = lit ? 6 * flick : 0;
      glow.position.set(0, lit ? 0.3 : 0.05, lit ? 0.055 : 0); glow.material.opacity = lit ? 0.55 * flick : 0;
      light.intensity = lit ? 2.6 * flick : 0;
      for (const s of puffs) {
        const ph = (t * 0.22 + s.userData.seed) % 1;
        s.visible = lit;
        s.position.set(Math.sin(ph * 6 + s.userData.seed * 9) * 0.12 * ph + 0.2 * ph * ph, 0.35 + ph * 2.6, 0.05 + ph * 0.3);
        s.scale.setScalar(0.18 + ph * 1.1);
        s.material.opacity = lit ? 0.32 * Math.sin(ph * Math.PI) : 0;
      }
    },
  };
}

function buildIgnition(THREE, it, M) {
  const root = new THREE.Group();
  m(THREE, G('ig_ped', () => new THREE.BoxGeometry(0.5, 0.95, 0.38)), M.grey, 0, 0.475, 0, root);
  const top = m(THREE, G('ig_top', () => new THREE.BoxGeometry(0.54, 0.03, 0.42)), M.darkGrey, 0, 0.99, 0.02, root); top.rotation.x = 0.35;
  const panel = new THREE.Group(); panel.position.set(0, 1.0, 0.03); panel.rotation.x = 0.35; root.add(panel);
  const gaugeMats = [led(THREE, 0xffb050), led(THREE, 0xffb050)];
  for (const [i, x] of [[0, -0.14], [1, 0.0]]) {
    m(THREE, G('ig_bezel', () => new THREE.CylinderGeometry(0.05, 0.05, 0.02, 18)), M.frame, x, 0.02, -0.05, panel);
    m(THREE, G('ig_face', () => new THREE.CylinderGeometry(0.042, 0.042, 0.022, 18)), gaugeMats[i], x, 0.022, -0.05, panel).userData.noHighlight = true;
  }
  m(THREE, G('ig_key', () => new THREE.BoxGeometry(0.012, 0.04, 0.025)), M.grey, 0.15, 0.04, 0.06, panel);
  const throttle = new THREE.Group(); throttle.position.set(0.17, 0.02, -0.06); panel.add(throttle);
  m(THREE, G('ig_thr', () => new THREE.CylinderGeometry(0.012, 0.012, 0.16, 8).translate(0, 0.08, 0)), M.frame, 0, 0, 0, throttle);
  m(THREE, G('ig_knob', () => new THREE.SphereGeometry(0.025, 10, 8)), M.rubber, 0, 0.165, 0, throttle);
  const lampMat = led(THREE, 0x3cff6a);
  m(THREE, G('ig_lamp', () => new THREE.BoxGeometry(0.02, 0.01, 0.02)), lampMat, 0.0, 0.02, 0.08, panel).userData.noHighlight = true;
  return {
    root,
    update(it, t) {
      const p = it.done ? 1 : it.progress || 0;
      throttle.rotation.x = -0.5 + p * 0.6;
      const on = it.done ? 1.2 + 0.05 * Math.sin(t * 40) : p > 0.5 ? 0.4 : 0;
      for (const g of gaugeMats) g.emissiveIntensity = on;
      lampMat.emissiveIntensity = it.done ? 1.6 : 0;
    },
  };
}

function buildPanel(THREE, it, M) {
  const root = new THREE.Group();
  m(THREE, G('pn_post', () => new THREE.BoxGeometry(0.08, 1.1, 0.08)), M.darkGrey, 0, 0.55, -0.06, root);
  m(THREE, G('pn_box', () => new THREE.BoxGeometry(0.3, 0.38, 0.14)), M.grey, 0, 1.2, 0, root);
  m(THREE, G('pn_hood', () => new THREE.BoxGeometry(0.32, 0.03, 0.18)), M.darkGrey, 0, 1.4, 0.02, root);
  const btnMat = led(THREE, 0xff3a1e);
  const btn = m(THREE, G('pn_btn', () => new THREE.CylinderGeometry(0.04, 0.04, 0.03, 16).rotateX(Math.PI / 2)), btnMat, 0, 1.25, 0.08, root);
  btn.userData.noHighlight = true;
  const goMat = led(THREE, 0x3cff6a);
  m(THREE, G('pn_go', () => new THREE.CylinderGeometry(0.018, 0.018, 0.02, 12).rotateX(Math.PI / 2)), goMat, 0.09, 1.34, 0.075, root).userData.noHighlight = true;
  const key = G('pn_key', () => new THREE.BoxGeometry(0.03, 0.025, 0.012));
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) m(THREE, key, M.keys, -0.06 + c * 0.04, 1.14 - r * 0.035, 0.074, root);
  m(THREE, G('pn_conduit', () => new THREE.CylinderGeometry(0.018, 0.018, 1.0, 8)), M.frame, 0.1, 0.5, -0.03, root);
  return {
    root,
    update(it, t) {
      const p = it.done ? 1 : it.progress || 0;
      btn.position.z = 0.08 - (p > 0 && !it.done ? 0.012 : 0);
      btnMat.emissiveIntensity = it.done ? 0.1 : 0.9 + (p > 0 ? 0.6 * Math.sin(t * 12) : 0);
      goMat.emissiveIntensity = it.done ? 1.8 : 0;
    },
  };
}

const BUILDERS = {
  laptop: buildLaptop, charge: (T, it, M) => buildCharge(T, it, M, false), jammer: (T, it, M) => buildCharge(T, it, M, true),
  hostage: buildHostage, valve: buildValve, lever: buildLever, flare: buildFlare, ignition: buildIgnition, panel: buildPanel,
};

/** Clone highlightable materials so a soft emissive highlight never leaks into shared ones. */
function prepareHighlight(root) {
  const list = []; const clones = new Map();
  root.traverse((o) => {
    if (!o.isMesh || o.userData.noHighlight || !o.material || Array.isArray(o.material) || !o.material.emissive) return;
    let c = clones.get(o.material);
    if (!c) {
      c = o.material.clone(); clones.set(o.material, c);
      list.push({ mat: c, base: c.emissive.clone(), baseI: c.emissiveIntensity ?? 1 });
    }
    o.material = c;
  });
  return list;
}
function applyHighlight(list, k) {
  for (const h of list) {
    h.mat.emissive.setRGB(h.base.r * h.baseI + 0.2 * k, h.base.g * h.baseI + 0.135 * k, h.base.b * h.baseI + 0.05 * k);
    h.mat.emissiveIntensity = 1;
  }
}
function disposeEntry(e) { for (const h of e.hl || []) h.mat.dispose(); }

export function createPickupViewSystem() {
  let THREE = null, root = null, gunMod = null, M = null, time = 0;
  const ims = new Map(); // interactable id -> entry
  const pks = new Map(); // pickup id -> entry
  const dying = [];

  function clearAll() {
    for (const e of [...ims.values(), ...pks.values()]) { root?.remove(e.obj); disposeEntry(e); }
    for (const d of dying) root?.remove(d.obj);
    ims.clear(); pks.clear(); dying.length = 0;
  }
  function gunFactory(ctx) {
    if (!gunMod) return null;
    if (typeof gunMod.createWorldGunModel === 'function') return (id) => gunMod.createWorldGunModel(id, ctx.materials, THREE);
    if (typeof gunMod.createGunModel === 'function') return (id) => gunMod.createGunModel(id, ctx.materials, THREE);
    return () => null;
  }

  return {
    name: 'pickupView',
    init(ctx) {
      if (ctx.headless || !ctx.THREE || !ctx.scene) return;
      THREE = ctx.THREE;
      root = new THREE.Group(); root.name = 'interactables+pickups';
      ctx.scene.add(root);
      import('./gunModels.js').then((mod) => { gunMod = mod; }).catch(() => { gunMod = {}; });
    },
    onMissionLoad() { clearAll(); },
    onCheckpointRestore() { clearAll(); },
    frame(ctx, frameDt) {
      if (!THREE || !root) return;
      const { state } = ctx;
      if (root.parent !== ctx.scene) ctx.scene.add(root);
      if (!M) M = imats(THREE, ctx.materials);
      const dt = Math.min(0.1, frameDt || 0.016); time += dt;
      const p = state.player; const pp = p?.pos || { x: 0, y: 0, z: 0 };
      const inMission = !!state.missionId;
      root.visible = inMission;
      if (!inMission) return;

      // ---- interactables
      const seen = new Set();
      for (const it of state.interactables || []) {
        seen.add(it.id);
        let e = ims.get(it.id);
        if (!e) {
          const build = BUILDERS[it.model] || BUILDERS.panel;
          let built;
          try { built = build(THREE, it, M); } catch (err) { console.error('[pickupView] failed to build', it.model, err); built = { root: new THREE.Group(), update() {} }; }
          const obj = new THREE.Group(); obj.add(built.root);
          obj.position.set(it.pos.x, it.pos.y || 0, it.pos.z); obj.rotation.y = it.yaw || 0;
          e = { obj, built, hl: prepareHighlight(built.root), k: 0 };
          ims.set(it.id, e); root.add(obj);
        }
        const d = Math.hypot(it.pos.x - pp.x, it.pos.z - pp.z);
        e.obj.visible = d < 140;
        if (!e.obj.visible) continue;
        try { e.built.update(it, time, dt); } catch (err) { /* never let a model break the frame */ }
        const want = !it.done && it.enabled !== false ? (p?.interacting?.id === it.id ? 0.55 : p?.nearbyInteractable === it.id ? 1 : 0) : 0;
        e.k += (want - e.k) * Math.min(1, dt * 8);
        applyHighlight(e.hl, e.k * (0.8 + 0.2 * Math.sin(time * 3.2)));
      }
      for (const [id, e] of ims) if (!seen.has(id)) { root.remove(e.obj); disposeEntry(e); ims.delete(id); }

      // ---- pickups
      const seenP = new Set();
      const tick = state.time?.tick || 0;
      for (const pk of state.pickups || []) {
        seenP.add(pk.id);
        let e = pks.get(pk.id);
        if (!e) {
          if (pk.kind === 'weapon' && !gunMod) continue; // gun module still loading
          const model = createPickupModel(THREE, pk, ctx.materials, gunFactory(ctx));
          model.position.set(pk.pos.x, pk.pos.y || 0, pk.pos.z); model.rotation.y = pk.yaw || 0;
          e = { obj: model, inner: model.userData.inner, hl: prepareHighlight(model), k: 0, phase: (pk.yaw || 0) * 3.1, sig: `${pk.ammo}|${pk.reserve}` };
          pks.set(pk.id, e); root.add(model);
        }
        const d = Math.hypot(pk.pos.x - pp.x, pk.pos.z - pp.z);
        e.obj.visible = d < 90;
        if (!e.obj.visible) continue;
        const amp = pk.kind === 'weapon' ? 0.006 : 0.011;
        if (e.inner) e.inner.position.y = amp * (1 + Math.sin(time * 1.9 + e.phase));
        let s = 1;
        if (pk.expireTick != null) { const left = (pk.expireTick - tick) / 60; if (left < 1.5) s = Math.max(0.02, left / 1.5); }
        e.obj.scale.setScalar(s);
        let want = 0;
        if (pk.kind === 'weapon') want = p?.nearbyInteractable === pk.id ? 1 : d < 2.6 && canSwap(state, pk) ? 0.3 : 0;
        else if (d < 2.4 && canCollect(state, pk)) want = 0.7;
        e.k += (want - e.k) * Math.min(1, dt * 8);
        applyHighlight(e.hl, e.k * (0.75 + 0.25 * Math.sin(time * 3.6 + e.phase)));
      }
      for (const [id, e] of pks) if (!seenP.has(id)) { pks.delete(id); dying.push({ obj: e.obj, t: 0, e }); }
      for (let i = dying.length - 1; i >= 0; i--) {
        const d = dying[i]; d.t += dt;
        const k = 1 - d.t / 0.18;
        if (k <= 0) { root.remove(d.obj); disposeEntry(d.e); dying.splice(i, 1); continue; }
        d.obj.scale.setScalar(Math.max(0.01, k)); d.obj.position.y += dt * 0.8;
      }
    },
  };
}

// keep the drop timer visible to tools/tests that import from here
export { DROP_TTL };
