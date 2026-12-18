// The single source of truth for the game. Everything the simulation knows lives
// in this plain, JSON-serialisable object, so it can be snapshotted, diffed,
// restored (checkpoints), hashed (determinism checks) and shown in the debug overlay.
// Views (three.js objects, audio nodes, DOM) are NEVER stored here.

export const STATE_VERSION = 1;

import { defaultSettings } from '../settings/schema.js';

export const DEFAULT_SETTINGS = defaultSettings();

export function createPlayerState() {
  return {
    pos: { x: 0, y: 0, z: 0 },      // feet position
    prevPos: { x: 0, y: 0, z: 0 },  // previous tick (for render interpolation)
    vel: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    eyeHeight: 1.65,                // current (smoothed) eye height above feet
    stance: 'stand',                // 'stand' | 'crouch'
    sprinting: false,
    sliding: false,
    grounded: true,
    moveSpeed: 0,                   // current horizontal speed m/s (for anims/audio)
    ads: 0,                         // 0 = hip, 1 = fully aimed (blended by weapons system)
    hp: 100,
    maxHp: 100,
    armor: 0,
    alive: true,
    lastDamageTick: -9999,
    slots: [],                      // [{ defId, ammo, reserve }] primary=0, secondary=1
    currentSlot: 0,
    weaponState: {                  // owned by the weapons system
      phase: 'idle',                // 'idle'|'firing'|'reloading'|'switching'|'sprinting'|'meleeing'
      timer: 0,                     // seconds remaining in current phase
      phaseDuration: 0,             // total length of current phase (for anim progress)
      cooldown: 0,
      bloom: 0,
      recoil: { pitch: 0, yaw: 0 },
      burstLeft: 0,
      shotIndex: 0,
      lastShotTick: -9999,
    },
    grenades: { frag: 2, flash: 2 },
    interacting: null,              // { id, progress 0..1 } while holding interact
    nearbyInteractable: null,       // id of the interactable in reach (for HUD prompt)
  };
}

export function createInitialState(seed = 1) {
  return {
    version: STATE_VERSION,
    seed,
    mode: 'menu',                   // 'menu'|'briefing'|'playing'|'paused'|'cutscene'|'dead'|'debrief'|'credits'
    time: { tick: 0, simTime: 0, missionTime: 0 },
    missionId: null,
    levelId: null,
    timeOfDay: 'night',
    player: createPlayerState(),
    enemies: [],                    // see docs/CONTRACTS.md "Enemy state"
    projectiles: [],                // live grenades etc. (owned by throwables system)
    pickups: [],                    // live pickups { id, kind, pos, weaponId?, amount?, taken }
    interactables: [],              // { id, kind, pos, radius, duration, prompt, progress, done, enabled }
    objectives: [],                 // { id, text, status:'active'|'complete'|'failed', marker:{x,y,z}|null }
    mission: { stepIndex: 0, stepTime: 0, flags: {}, checkpointStep: 0, complete: false, failed: false, failReason: null, actionQueue: [] },
    stats: { kills: 0, headshots: 0, shotsFired: 0, shotsHit: 0, damageTaken: 0, deaths: 0, grenadesThrown: 0, missionTime: 0 },
    settings: defaultSettings(),
    progress: { unlocked: 1, completed: {} },  // campaign progress, persisted
    debug: { god: false, infiniteAmmo: false, noclip: false, overlay: false, unlockAll: false },
    nextId: 1,
  };
}

/** Allocate a unique id inside the state (deterministic). */
export function allocId(state, prefix = 'e') {
  return `${prefix}${state.nextId++}`;
}

export function snapshot(state) {
  return JSON.parse(JSON.stringify(state));
}

/** Replace the contents of `target` with a snapshot, keeping the same object identity. */
export function restore(target, snap) {
  const copy = JSON.parse(JSON.stringify(snap));
  for (const k of Object.keys(target)) if (!(k in copy)) delete target[k];
  Object.assign(target, copy);
  return target;
}

/** Fast FNV-1a hash of the simulation-relevant parts of the state (determinism checks). */
export function hashState(state) {
  const p = state.player;
  const parts = [
    state.time.tick, state.mode, state.missionId,
    p.pos.x.toFixed(3), p.pos.y.toFixed(3), p.pos.z.toFixed(3), p.hp.toFixed(2),
    p.yaw.toFixed(4), p.pitch.toFixed(4),
    ...state.enemies.map((e) => `${e.id}:${e.pos.x.toFixed(2)},${e.pos.z.toFixed(2)}:${Math.round(e.hp)}:${e.state}`),
    ...state.objectives.map((o) => `${o.id}:${o.status}`),
    state.mission.stepIndex,
  ];
  let h = 0x811c9dc5;
  const str = parts.join('|');
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Shallow structural diff between two snapshots: list of dotted paths that changed. */
export function diffState(a, b, path = '', out = [], depth = 0) {
  if (depth > 6) return out;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    if (a !== b) out.push(path || '(root)');
    return out;
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) diffState(a[k], b[k], path ? `${path}.${k}` : k, out, depth + 1);
  return out;
}

/**
 * StateTracker: records a compact timeline of the run for testing and debugging.
 * - every `every` ticks it stores {tick, hash, mode, hp, pos, enemiesAlive, step}
 * - mode transitions and selected events are recorded as markers
 */
export class StateTracker {
  constructor({ every = 30, max = 2000 } = {}) {
    this.every = every;
    this.max = max;
    this.samples = [];
    this.markers = [];
  }
  sample(state) {
    if (state.time.tick % this.every !== 0) return;
    this.samples.push({
      tick: state.time.tick,
      hash: hashState(state),
      mode: state.mode,
      hp: Math.round(state.player.hp),
      pos: [+state.player.pos.x.toFixed(2), +state.player.pos.y.toFixed(2), +state.player.pos.z.toFixed(2)],
      enemiesAlive: state.enemies.filter((e) => e.alive).length,
      step: state.mission.stepIndex,
    });
    if (this.samples.length > this.max) this.samples.shift();
  }
  mark(tick, label, data) {
    this.markers.push({ tick, label, data });
    if (this.markers.length > this.max) this.markers.shift();
  }
  export() { return { samples: this.samples, markers: this.markers }; }
  clear() { this.samples.length = 0; this.markers.length = 0; }
}
