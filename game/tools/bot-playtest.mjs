#!/usr/bin/env node
// BLACK MERIDIAN — automated headless playtest bot (agent B3).
//
//   node tools/bot-playtest.mjs [--missions all|m01_silent_tide,...] [--god] [--max-minutes 30]
//                               [--seed 1] [--step-budget 240] [--out .shots/playtest] [--no-html] [--quiet]
//
// Plays each mission through the input VIRTUAL layer only (setVirtual / tapVirtual / injectLook):
// steers toward the current objective, fights what it can see, holds interact at the active
// interactable, throws frags at clusters, unsticks itself (detour after 8 s, teleport after 30 s),
// and flags soft-locks: steps that do not complete although the bot is at the objective / the
// enemies are dead / the interactable is done. Writes .shots/playtest/report.json + summary.md
// (+ index.html via tools/playtest-report.mjs).
//
// Written against docs/CONTRACTS.md only (state.objectives[].marker, state.interactables,
// state.enemies, services.mission?.currentStep/skipStep, world.lineOfSight/raycast) so it keeps
// working while gameplay systems are rewritten. Importable: playMission(), runPlaytest().
import { createGame } from '../src/game.js';
import { createRng } from '../src/core/rng.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
export const DT = 1 / 60;

export const BOT_DEFAULTS = {
  seed: 1,
  god: false,
  maxMinutes: 30,          // sim minutes per mission
  maxTicks: null,          // overrides maxMinutes (tests)
  stepBudget: 240,         // sim seconds a step may take before it is investigated
  softLockGrace: 45,       // seconds a step may stay "should be complete" before it is a soft-lock
  detourAfter: 8,          // seconds without progress -> detour
  teleportAfter: 30,       // seconds without progress -> teleport toward the goal
  maxFailures: 30,         // deaths/fails before the mission is abandoned
  autoGodAfter: 4,         // deaths on the same step before the bot turns on god mode (to keep exploring)
  pathEvery: 30,           // ticks between path samples
  quiet: true,
};

// ---------- small math (kept local so the bot does not depend on module internals) ----------
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const wrap = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
const dXZ = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const yawTo = (a, b) => Math.atan2(-(b.x - a.x), -(b.z - a.z));
const dirYP = (yaw, pitch) => ({ x: -Math.sin(yaw) * Math.cos(pitch), y: Math.sin(pitch), z: -Math.cos(yaw) * Math.cos(pitch) });
const rotXZ = (v, a) => ({ x: v.x * Math.cos(a) - v.z * Math.sin(a), z: v.x * Math.sin(a) + v.z * Math.cos(a) });
const r1 = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : 0);
const r2 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : 0);
const P = (p) => ({ x: r1(p?.x), y: r1(p?.y), z: r1(p?.z) });
const MOVE_KEYS = ['forward', 'back', 'left', 'right', 'sprint'];

function condToString(c, depth = 0) {
  if (!c || typeof c !== 'object') return String(c);
  if (depth > 3) return '…';
  const extra = Object.entries(c).filter(([k]) => k !== 'type' && k !== 'of').map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`).join(',');
  if (Array.isArray(c.of)) return `${c.type}(${c.of.map((x) => condToString(x, depth + 1)).join(', ')})`;
  return extra ? `${c.type}(${extra})` : c.type;
}

/** Flatten a step condition to its leaves (for goal picking / soft-lock reasoning). */
function leaves(c, out = []) {
  if (!c || typeof c !== 'object') return out;
  if ((c.type === 'all' || c.type === 'any') && Array.isArray(c.of)) { for (const x of c.of) leaves(x, out); return out; }
  out.push(c);
  return out;
}
const WAIT_TYPES = new Set(['timer', 'survive', 'dialogueDone', 'flag']);
function waitSeconds(c) {
  let s = 0;
  for (const l of leaves(c)) if ((l.type === 'timer' || l.type === 'survive') && Number.isFinite(l.seconds)) s = Math.max(s, l.seconds);
  return s;
}


// ---------- navigation grid (2.5D heightfield over the static AABB colliders + A*) ----------
/**
 * Build a walkability grid from world.colliders. Each cell keeps the floor heights a standing
 * capsule fits on (ground 0 and block tops with >= 1.7 m head-room). Edges allow step-ups of
 * <= 0.46 m (stairs) and any drop. Rebuilt by the bot whenever the collider set changes.
 */
export function buildNavGrid(world, { cell = 0.5, inflate = 0.3, headroom = 1.7 } = {}) {
  const b = world.bounds || { min: { x: -200, z: -200 }, max: { x: 200, z: 200 } };
  let cs = cell;
  while (((b.max.x - b.min.x) / cs) * ((b.max.z - b.min.z) / cs) > 2.5e6) cs *= 2;
  const x0 = b.min.x, z0 = b.min.z;
  const nx = Math.max(1, Math.ceil((b.max.x - x0) / cs)), nz = Math.max(1, Math.ceil((b.max.z - z0) / cs));
  const iv = new Map();
  for (const c of world.colliders || []) {
    if (c.max.y <= 0.05 || c.min.y > 60) continue;
    const i0 = Math.max(0, Math.ceil((c.min.x - inflate - x0) / cs - 0.5)), i1 = Math.min(nx - 1, Math.floor((c.max.x + inflate - x0) / cs - 0.5));
    const k0 = Math.max(0, Math.ceil((c.min.z - inflate - z0) / cs - 0.5)), k1 = Math.min(nz - 1, Math.floor((c.max.z + inflate - z0) / cs - 0.5));
    if ((i1 - i0 + 1) * (k1 - k0 + 1) > 4e5) continue; // absurd collider: skip
    for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) {
      const idx = k * nx + i;
      let a = iv.get(idx); if (!a) iv.set(idx, (a = []));
      a.push(c.min.y, c.max.y);
    }
  }
  const floorsCache = new Map();
  const GROUND = [0];
  function floors(idx) {
    const a = iv.get(idx); if (!a) return GROUND;
    let f = floorsCache.get(idx); if (f) return f;
    const cands = [0]; for (let j = 1; j < a.length; j += 2) cands.push(a[j]);
    cands.sort((p, q) => p - q);
    f = [];
    for (const y of cands) {
      if (f.length && y - f[f.length - 1] < 0.05) continue;
      let ok = true;
      for (let j = 0; j < a.length; j += 2) if (a[j] < y + headroom && a[j + 1] > y + 0.05) { ok = false; break; }
      if (ok) f.push(y);
      if (f.length >= 4) break;
    }
    floorsCache.set(idx, f);
    return f;
  }
  const cellOf = (x, z) => ({ i: clamp(Math.floor((x - x0) / cs), 0, nx - 1), k: clamp(Math.floor((z - z0) / cs), 0, nz - 1) });
  const center = (i, k) => ({ x: x0 + (i + 0.5) * cs, z: z0 + (k + 0.5) * cs });

  /** A* from pos to within `accept` metres (XZ) of goal. Returns [{x,y,z}] waypoints or null. */
  function findPath(from, goal, accept = 1, maxExpand = 150000) {
    const s = cellOf(from.x, from.z);
    let start = null;
    for (let r = 0; r <= 3 && !start; r++) {
      for (let dk = -r; dk <= r && !start; dk++) for (let di = -r; di <= r && !start; di++) {
        if (Math.max(Math.abs(di), Math.abs(dk)) !== r) continue;
        const i = s.i + di, k = s.k + dk; if (i < 0 || k < 0 || i >= nx || k >= nz) continue;
        const fl = floors(k * nx + i);
        let best = -1, bd = Infinity;
        fl.forEach((y, fi) => { const d = Math.abs(y - (from.y || 0)); if (y <= (from.y || 0) + 0.5 && d < bd) { bd = d; best = fi; } });
        if (best >= 0) start = { i, k, fi: best };
      }
    }
    if (!start) return null;
    const gy = Number.isFinite(goal.y) ? goal.y : null;
    const gc = cellOf(goal.x, goal.z);
    const H = (i, k) => Math.hypot(i - gc.i, k - gc.k) * cs;
    const key = (i, k, fi) => (k * nx + i) * 4 + fi;
    const gScore = new Map(), came = new Map();
    const heap = []; // [f, key]
    const push = (f, kk) => { heap.push([f, kk]); let j = heap.length - 1; while (j > 0) { const pj = (j - 1) >> 1; if (heap[pj][0] <= heap[j][0]) break; [heap[pj], heap[j]] = [heap[j], heap[pj]]; j = pj; } };
    const pop = () => { const top = heap[0]; const last = heap.pop(); if (heap.length) { heap[0] = last; let j = 0; for (;;) { const l = 2 * j + 1, r = l + 1; let m = j; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === j) break; [heap[m], heap[j]] = [heap[j], heap[m]]; j = m; } } return top; };
    const sk = key(start.i, start.k, start.fi);
    gScore.set(sk, 0); push(H(start.i, start.k), sk);
    let found = null, n = 0, bestKey = sk, bestH = Infinity;
    while (heap.length && n++ < maxExpand) {
      const [, ck] = pop();
      const fi = ck & 3, idx = ck >> 2, i = idx % nx, k = (idx / nx) | 0;
      const y = floors(idx)[fi];
      const c = center(i, k);
      const hd = Math.hypot(c.x - goal.x, c.z - goal.z);
      if (hd < bestH) { bestH = hd; bestKey = ck; }
      if (hd <= accept && (gy === null || Math.abs(y - gy) < 1.6)) { found = ck; break; }
      const g = gScore.get(ck);
      for (let dk = -1; dk <= 1; dk++) for (let di = -1; di <= 1; di++) {
        if (!di && !dk) continue;
        const ni = i + di, nk = k + dk; if (ni < 0 || nk < 0 || ni >= nx || nk >= nz) continue;
        const nfl = floors(nk * nx + ni);
        for (let nfi = 0; nfi < nfl.length; nfi++) {
          const ny = nfl[nfi];
          if (ny - y > 0.46) continue;
          if (di && dk) { // no corner cutting
            const okA = floors(k * nx + ni).some((v) => v - y <= 0.46 && Math.abs(v - ny) < 0.6);
            const okB = floors(nk * nx + i).some((v) => v - y <= 0.46 && Math.abs(v - ny) < 0.6);
            if (!okA || !okB) continue;
          }
          const nkey = key(ni, nk, nfi);
          const ng = g + (di && dk ? 1.4142 : 1) * cs + (ny < y - 1 ? 2 : 0);
          if (ng < (gScore.get(nkey) ?? Infinity)) { gScore.set(nkey, ng); came.set(nkey, ck); push(ng + H(ni, nk), nkey); }
        }
      }
    }
    if (found === null) return null;
    const out = [];
    for (let ck = found; ck !== undefined; ck = came.get(ck)) {
      const idx = ck >> 2, i = idx % nx, k = (idx / nx) | 0;
      const c = center(i, k);
      out.push({ x: c.x, y: floors(idx)[ck & 3], z: c.z });
      if (ck === sk) break;
    }
    out.reverse();
    // thin straight runs
    const thin = [out[0]];
    for (let j = 1; j < out.length - 1; j++) {
      const a = thin[thin.length - 1], m = out[j], c = out[j + 1];
      const cr = (m.x - a.x) * (c.z - a.z) - (m.z - a.z) * (c.x - a.x);
      if (Math.abs(cr) > 1e-6 || Math.abs(m.y - a.y) > 0.01) thin.push(m);
    }
    if (out.length > 1) thin.push(out[out.length - 1]);
    return thin;
  }
  return { cell: cs, nx, nz, findPath, floors, cellOf, occupied: iv.size };
}
const colliderSig = (world) => { const cs = world.colliders || []; let h = cs.length; for (let j = 0; j < cs.length; j += Math.max(1, cs.length >> 6)) h = (h * 31 + Math.round(cs[j].min.x * 7 + cs[j].max.z * 13 + cs[j].max.y * 3)) | 0; return h; };

/** Compact top-down map of the loaded level (colliders, markers, interactables) for the report. */
export function levelMapFromGame(game) {
  const { ctx, world } = game;
  const lvl = ctx.level || {};
  let cols = (world.colliders || []).map((c) => [r1(c.min.x), r1(c.min.z), r1(c.max.x), r1(c.max.z), r1(c.max.y), r1(c.min.y)]);
  if (cols.length > 5000) cols = cols.sort((a, b) => (b[2] - b[0]) * (b[3] - b[1]) - (a[2] - a[0]) * (a[3] - a[1])).slice(0, 5000);
  const markers = {};
  for (const [k, m] of Object.entries(lvl.markers || {})) markers[k] = [r1(m.x), r1(m.y || 0), r1(m.z)];
  const b = world.bounds || lvl.bounds;
  return {
    id: lvl.id ?? null, name: lvl.name ?? null,
    bounds: b ? { min: P(b.min), max: P(b.max) } : null,
    colliders: cols,
    markers,
    interactables: (game.state.interactables || []).map((i) => ({ id: i.id, kind: i.kind, x: r1(i.pos?.x), z: r1(i.pos?.z) })),
  };
}

/**
 * The bot brain for one game/mission. Call tick() before each game.step(1) and after() after it.
 */
export function createBot(game, opts = {}) {
  const o = { ...BOT_DEFAULTS, ...opts };
  const { ctx, state, input, world } = game;
  const rng = createRng(((o.seed >>> 0) * 2654435761 + 12345) >>> 0);
  const sens = Number(state.settings?.sensitivity) || 1;
  const B = {
    T: 0, ticks: 0,
    goal: null, goalKey: null, goalAge: 99,
    bestDist: Infinity, lastProgressT: 0, stuckLogged: false,
    detourUntil: -1, detourDir: null, detourSide: rng.next() < 0.5 ? -1 : 1,
    steerDir: null, steerSide: 1,
    lastJumpT: -9, slowFor: 0, lastPos: null,
    visible: [], target: null, lastSeenT: -99, combatSince: null, pushUntil: -1, strafeSide: 1, strafeT: 0,
    kYaw: -0.0022 * sens, kPitch: -0.0022 * sens * (state.settings?.invertY ? -1 : 1),
    lastPx: 0, lastPy: 0, lastYaw: 0, lastPitch: 0, noLook: 0, lookFallback: false,
    fireHeld: false, firing: false, lastReloadT: -9, lastSwapT: -9, lastFragT: -20, fragPlan: null,
    lastDamage: null, cutsceneSince: null, vantage: null,
    grid: null, gridSig: null, path: null, wi: 0, pathKey: null, pathGoal: null, pathT: -99, pathStale: false, pathRetryT: -1,
  };
  const rec = {
    missionId: state.missionId, title: ctx.mission?.title ?? null, levelId: state.levelId, act: ctx.mission?.act ?? null,
    completed: false, outcome: 'running', abortReason: null,
    stepsTotal: ctx.mission?.steps?.length ?? 0, stepsReached: 0, stepsCompleted: 0,
    steps: (ctx.mission?.steps || []).map((s, i) => ({ index: i, id: s.id ?? `s${i}`, objective: s.objective ?? null, condition: condToString(s.complete), marker: s.marker ?? null, timeLimit: s.timeLimit ?? null, segments: [], time: 0, outcome: 'unreached', attempts: 0, deaths: 0, softLock: null })),
    stuckPoints: [], deaths: [], failures: [], softLocks: [], navTimeouts: [], noPath: [], noVantage: [], errors: [], warnings: [],
    stats: {}, god: !!o.god, autoGod: null, lookFallback: false,
    startPos: P(state.player.pos), maxDistFromStart: 0, distanceTravelled: 0,
    path: [],
  };
  const S = { index: -1, enterT: 0, budget: o.stepBudget, grace: o.softLockGrace, extended: false, satisfiedSince: null, softLocked: false, resolveStage: 0, resolveT: 0, deaths: 0 };
  let abort = null;

  // ---------- event taps ----------
  const offs = [];
  const on = (t, fn) => { const off = game.events.on(t, (p) => { try { fn(p || {}); } catch (e) { noteError('bot', e); } }); if (typeof off === 'function') offs.push(off); };
  on('player:damaged', (p) => { B.lastDamage = { source: p.source ?? null, T: B.T }; });
  on('player:died', () => {
    const p = state.player;
    let cause = B.lastDamage && B.T - B.lastDamage.T < 10 ? (B.lastDamage.source ?? 'unknown') : 'unknown';
    const en = typeof cause === 'string' ? (state.enemies || []).find((e) => e.id === cause) : null;
    if (en) cause = `${en.type}${en.group ? '/' + en.group : ''} (${en.id})`;
    rec.deaths.push({ ...P(p.pos), t: r1(B.T), step: state.mission?.stepIndex ?? 0, cause: typeof cause === 'object' ? JSON.stringify(cause) : String(cause) });
  });
  on('mission:failed', (p) => {
    rec.failures.push({ t: r1(B.T), step: state.mission?.stepIndex ?? 0, reason: p.reason ?? null, ...P(state.player.pos) });
  });
  on('checkpoint:restored', () => { resetNav(); S.satisfiedSince = null; S.enterT = B.T; S.extended = false; B.lastSeenT = -99; });

  function noteError(kind, err) {
    const message = String(err?.message ?? err).slice(0, 300);
    const hit = rec.errors.find((e) => e.message === message && e.kind === kind);
    if (hit) { hit.count++; return; }
    if (rec.errors.length >= 60) return;
    rec.errors.push({ kind, message, count: 1, t: r1(B.T), step: state.mission?.stepIndex ?? 0, stack: String(err?.stack ?? '').split('\n').slice(1, 5).map((s) => s.trim()).join(' | ') });
  }
  function noteWarning(msg) {
    const message = String(msg).slice(0, 240);
    const hit = rec.warnings.find((w) => w.message === message);
    if (hit) { hit.count++; return; }
    if (rec.warnings.length < 40) rec.warnings.push({ message, count: 1, t: r1(B.T) });
  }

  // ---------- perception helpers ----------
  const eye = () => { const p = state.player; return { x: p.pos.x, y: p.pos.y + (Number(p.eyeHeight) || 1.6), z: p.pos.z }; };
  const chest = (e) => ({ x: e.pos.x, y: e.pos.y + (e.stance === 'crouch' ? 0.85 : 1.25), z: e.pos.z });
  const alive = (group) => (state.enemies || []).filter((e) => e && e.alive && e.pos && (!group || e.group === group));
  const markerPos = (name) => { const m = name ? ctx.level?.markers?.[name] : null; return m ? { x: m.x, y: m.y || 0, z: m.z } : null; };
  function stepDef() {
    let s = null;
    try { s = ctx.services.mission?.currentStep?.(); } catch { s = null; }
    if (!s || typeof s !== 'object') s = ctx.mission?.steps?.[state.mission?.stepIndex] ?? null;
    return s;
  }
  function objectiveMarker(step) {
    const act = (state.objectives || []).filter((x) => x && x.status === 'active' && x.marker && Number.isFinite(x.marker.x));
    const mine = step && act.find((x) => x.id === step.id);
    const m = (mine || act[act.length - 1])?.marker;
    return m ? { x: m.x, y: (m.y || 0) > 1.4 ? m.y - 1.5 : m.y || 0, z: m.z } : null;
  }
  function interactable(id) { return (state.interactables || []).find((i) => i && i.id === id) || null; }

  /** Evaluate a leaf from the bot's point of view: {kind, pos, radius, done, ...}. */
  function evalLeaf(l, step) {
    const p = state.player;
    switch (l.type) {
      case 'reachMarker': {
        const pos = markerPos(l.marker) || objectiveMarker(step);
        const radius = Number(l.radius) || 4;
        return { kind: 'marker', pos, radius, done: pos ? dXZ(pos, p.pos) <= radius : null, key: `m:${l.marker}` };
      }
      case 'interact': {
        const it = interactable(l.id);
        const def = (ctx.level?.interactables || []).find((d) => d.id === l.id);
        const pos = it?.pos || markerPos(def?.marker);
        return { kind: 'interact', id: l.id, it, pos, radius: Number(it?.radius) || 2, enabled: it ? it.enabled !== false : false, done: it ? !!it.done : null, key: `i:${l.id}` };
      }
      case 'killAll': case 'killCount': {
        const list = alive(l.group);
        let best = null, bd = Infinity;
        for (const e of list) { const d = dXZ(e.pos, p.pos); if (d < bd) { bd = d; best = e; } }
        return { kind: 'kill', group: l.group ?? null, pos: best ? { ...best.pos } : null, radius: 10, done: list.length === 0, key: `k:${l.group ?? '*'}` };
      }
      default:
        return { kind: 'wait', type: l.type, flag: l.flag, pos: null, done: null, key: `w:${l.type}` };
    }
  }

  function pickGoal() {
    const step = stepDef();
    const p = state.player;
    if (step && step.complete) {
      const ls = leaves(step.complete).map((l) => evalLeaf(l, step));
      const open = ls.filter((g) => g.done !== true && g.kind !== 'wait');
      let g = null;
      if (step.complete.type === 'any') {
        g = open.filter((x) => x.pos).sort((a, b) => dXZ(a.pos, p.pos) - dXZ(b.pos, p.pos))[0] || null;
      } else g = open.find((x) => x.pos) || null;
      if (g) return g;
      // nothing actionable: maybe a flag set by an interactable near the objective
      const wpos = objectiveMarker(step) || markerPos(step.marker);
      if (wpos && ls.some((x) => x.kind === 'wait' && x.type === 'flag')) {
        const it = (state.interactables || []).filter((i) => i && !i.done && i.enabled !== false && i.pos && dXZ(i.pos, wpos) < 12).sort((a, b) => dXZ(a.pos, p.pos) - dXZ(b.pos, p.pos))[0];
        if (it) return { kind: 'interact', id: it.id, it, pos: it.pos, radius: Number(it.radius) || 2, enabled: true, done: false, key: `i:${it.id}`, speculative: true };
      }
      if (ls.some((x) => x.kind === 'kill')) {
        const any = alive().sort((a, b) => dXZ(a.pos, p.pos) - dXZ(b.pos, p.pos))[0];
        if (any && dXZ(any.pos, p.pos) < 60) return { kind: 'kill', group: null, pos: { ...any.pos }, radius: 10, done: false, key: 'k:*' };
      }
      return { kind: 'wait', pos: wpos, radius: 3, done: null, key: `w:${step.id}` };
    }
    // no step def: objective marker, then interactables, then enemies
    const om = objectiveMarker(null);
    if (om) return { kind: 'marker', pos: om, radius: 3, done: dXZ(om, p.pos) < 3, key: `o:${Math.round(om.x)},${Math.round(om.z)}` };
    const it = (state.interactables || []).filter((i) => i && !i.done && i.enabled !== false && i.pos).sort((a, b) => dXZ(a.pos, p.pos) - dXZ(b.pos, p.pos))[0];
    if (it) return { kind: 'interact', id: it.id, it, pos: it.pos, radius: Number(it.radius) || 2, enabled: true, done: false, key: `i:${it.id}` };
    const e = alive().sort((a, b) => dXZ(a.pos, p.pos) - dXZ(b.pos, p.pos))[0];
    if (e) return { kind: 'kill', group: null, pos: { ...e.pos }, radius: 10, done: false, key: 'k:*' };
    return { kind: 'wait', pos: null, radius: 3, done: null, key: 'w:none' };
  }

  /** Does the bot believe the current step's condition is met (so the director should advance)? */
  function conditionMetLocally() {
    const step = stepDef();
    if (!step?.complete) return false;
    const ls = leaves(step.complete).map((l) => evalLeaf(l, step));
    const ok = (g) => (g.kind === 'wait' ? atWaitSpot() : g.done === true);
    return step.complete.type === 'any' ? ls.some(ok) : ls.every(ok);
  }
  function atWaitSpot() {
    const step = stepDef();
    const pos = objectiveMarker(step) || markerPos(step?.marker);
    return !pos || dXZ(pos, state.player.pos) < 6;
  }

  // ---------- look control (closed loop over injectLook, adapts to sensitivity) ----------
  function observeLook() {
    const p = state.player;
    if (Math.abs(B.lastPx) > 2) {
      const obs = wrap(p.yaw - B.lastYaw);
      if (Math.abs(obs) < 1e-7) B.noLook++;
      else {
        B.noLook = 0;
        const k = obs / B.lastPx;
        if (Number.isFinite(k) && k < 0) B.kYaw = -clamp(Math.abs(B.kYaw) * 0.7 + Math.abs(k) * 0.3, 0.00005, 0.05);
      }
    }
    if (Math.abs(B.lastPy) > 2 && !B.firing) {
      const obs = p.pitch - B.lastPitch;
      const k = obs / B.lastPy;
      if (Number.isFinite(k) && Math.abs(k) > 1e-7) {
        const sgn = Math.sign(k) === Math.sign(B.kPitch) ? Math.sign(B.kPitch) : Math.sign(k);
        B.kPitch = sgn * clamp(Math.abs(B.kPitch) * 0.7 + Math.abs(k) * 0.3, 0.00005, 0.05);
      }
    }
    if (!B.lookFallback && B.noLook > 240) {
      B.lookFallback = rec.lookFallback = true;
      noteWarning('bot: injected look had no effect on player.yaw for 4 s — driving yaw/pitch directly (check player look input)');
    }
  }
  function lookAt(yawT, pitchT, gain = 0.45) {
    const p = state.player;
    const dy = wrap(yawT - p.yaw), dp = clamp(pitchT, -1.35, 1.35) - p.pitch;
    B.lastYaw = p.yaw; B.lastPitch = p.pitch;
    if (B.lookFallback) { p.yaw += dy * gain; p.pitch += dp * gain; B.lastPx = B.lastPy = 0; return; }
    let px = clamp((dy * gain) / B.kYaw, -900, 900), py = clamp((dp * gain) / B.kPitch, -900, 900);
    if (Math.abs(px) < 0.02) px = 0;
    if (Math.abs(py) < 0.02) py = 0;
    if (px || py) input.injectLook(px, py);
    B.lastPx = px; B.lastPy = py;
  }
  const lookAtPoint = (pt, gain) => { const e = eye(); lookAt(yawTo(e, pt), Math.atan2(pt.y - e.y, Math.hypot(pt.x - e.x, pt.z - e.z) || 1e-3), gain); };

  // ---------- movement ----------
  function setMove(dir, sprint = false) {
    const p = state.player;
    if (!dir) { for (const k of MOVE_KEYS) input.setVirtual(k, false); return; }
    const fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw), rx = Math.cos(p.yaw), rz = -Math.sin(p.yaw);
    const f = dir.x * fx + dir.z * fz, s = dir.x * rx + dir.z * rz;
    input.setVirtual('forward', f > 0.35);
    input.setVirtual('back', f < -0.35);
    input.setVirtual('right', s > 0.35);
    input.setVirtual('left', s < -0.35);
    input.setVirtual('sprint', !!sprint && f > 0.85);
  }
  function rayClear(dir, len) {
    const p = state.player;
    const side = { x: -dir.z * 0.3, z: dir.x * 0.3 };
    for (const h of [0.55, 1.3]) {
      for (const k of [0, 1, -1]) {
        const o2 = { x: p.pos.x + side.x * k, y: p.pos.y + h, z: p.pos.z + side.z * k };
        const r = world.raycast(o2, { x: dir.x, y: 0, z: dir.z }, len, { enemies: false, player: false });
        if (r.hit) return false;
      }
    }
    return true;
  }
  function steerToward(pos) {
    const p = state.player;
    const dx = pos.x - p.pos.x, dz = pos.z - p.pos.z, d = Math.hypot(dx, dz) || 1e-6;
    const base = { x: dx / d, z: dz / d };
    if (B.T < B.detourUntil && B.detourDir) return B.detourDir;
    if (B.ticks % 6 === 0 || !B.steerDir) {
      const len = Math.min(d, 2.4);
      if (rayClear(base, len)) B.steerDir = base;
      else {
        let found = null;
        outer: for (const deg of [25, 50, 75, 100, 130, 160]) {
          for (const side of [B.steerSide, -B.steerSide]) {
            const cand = rotXZ(base, (deg * Math.PI / 180) * side);
            if (rayClear(cand, 1.6)) { found = cand; B.steerSide = side; break outer; }
          }
        }
        B.steerDir = found || base;
      }
    }
    return B.steerDir;
  }

  function navDir(g, gp, accept) {
    const p = state.player;
    if (!B.grid || B.ticks % 60 === 0) {
      const sig = colliderSig(world);
      if (sig !== B.gridSig) {
        try { B.grid = buildNavGrid(world); } catch (e) { noteError('nav', e); B.grid = null; }
        B.gridSig = sig; B.path = null;
      }
    }
    if (!B.grid) return null;
    const need = !B.path || B.pathKey !== g.key || dXZ(B.pathGoal, gp) > 3 || B.T - B.pathT > 6 || B.pathStale;
    if (need && B.T >= B.pathRetryT) {
      const path = B.grid.findPath(p.pos, gp, accept);
      B.pathT = B.T; B.pathKey = g.key; B.pathGoal = { ...gp }; B.pathStale = false;
      if (path && path.length) { B.path = path; B.wi = 0; B.segFrom = { x: p.pos.x, z: p.pos.z }; }
      else {
        B.path = null; B.pathRetryT = B.T + 4;
        const step = state.mission?.stepIndex ?? 0;
        if (!rec.noPath.some((n) => n.goal === g.key && n.step === step) && rec.noPath.length < 100) rec.noPath.push({ step, goal: g.key, t: r1(B.T), ...P(p.pos), goalPos: P(gp) });
      }
    }
    const path = B.path; if (!path) return null;
    while (B.wi < path.length - 1 && dXZ(path[B.wi], p.pos) < 0.6) { B.wi++; B.segFrom = { x: p.pos.x, z: p.pos.z }; }
    if (B.ticks % 6 === 0) { // string-pull: skip to the farthest waypoint in a clear straight line
      for (let j = Math.min(path.length - 1, B.wi + 12); j > B.wi; j--) {
        const w = path[j], d = dXZ(w, p.pos);
        if (Math.abs(w.y - p.pos.y) > 0.5 || d < 0.05) continue;
        if (rayClear({ x: (w.x - p.pos.x) / d, z: (w.z - p.pos.z) / d }, d)) { B.wi = j; B.segFrom = { x: p.pos.x, z: p.pos.z }; break; }
      }
    }
    { // off the current segment (pushed, knocked back, teleported)? replan
      const a = B.segFrom || p.pos, b = path[B.wi];
      const vx = b.x - a.x, vz = b.z - a.z, L2 = vx * vx + vz * vz || 1e-6;
      const tt = clamp(((p.pos.x - a.x) * vx + (p.pos.z - a.z) * vz) / L2, 0, 1);
      if (Math.hypot(p.pos.x - (a.x + vx * tt), p.pos.z - (a.z + vz * tt)) > 2.5) B.pathStale = true;
    }
    const last = B.wi >= path.length - 1 && dXZ(path[B.wi], p.pos) < 0.6;
    const t = last ? gp : path[B.wi];
    const d = dXZ(t, p.pos) || 1e-6;
    return { x: (t.x - p.pos.x) / d, z: (t.z - p.pos.z) / d };
  }
  function progressDist(gp) {
    const p = state.player;
    if (!B.path || !gp) return gp ? dXZ(gp, p.pos) : 0;
    let r = dXZ(p.pos, B.path[B.wi]);
    for (let j = B.wi; j < B.path.length - 1; j++) r += dXZ(B.path[j], B.path[j + 1]);
    return r + dXZ(B.path[B.path.length - 1], gp);
  }

  function bodyFree(x, y, z) {
    for (const c of world.colliders || []) {
      if (x + 0.36 > c.min.x && x - 0.36 < c.max.x && z + 0.36 > c.min.z && z - 0.36 < c.max.z && y + 1.8 > c.min.y && y + 0.05 < c.max.y) return false;
    }
    return true;
  }
  /** A reachable-looking spot with line of sight to an enemy (rooftop snipers, enemies behind cover). */
  function findVantage(e) {
    const p = state.player; const c = chest(e);
    let best = null, bd = Infinity;
    for (const r of [10, 16, 24, 32]) {
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2;
        const x = e.pos.x + Math.cos(a) * r, z = e.pos.z + Math.sin(a) * r;
        const y = world.groundHeight ? world.groundHeight(x, z, p.pos.y + 0.5) : 0;
        if (Math.abs(y - p.pos.y) > 3 || !bodyFree(x, y, z)) continue;
        if (!world.lineOfSight({ x, y: y + 1.6, z }, c)) continue;
        const d = Math.hypot(x - p.pos.x, z - p.pos.z) + r * 0.3;
        if (d < bd) { bd = d; best = { x, y, z }; }
      }
      if (best) break;
    }
    return best;
  }

  function teleportToward(pos, stepLen = 4, kind = 'teleport') {
    const p = state.player;
    const from = P(p.pos);
    const d = dXZ(pos, p.pos);
    const dir = { x: (pos.x - p.pos.x) / (d || 1), z: (pos.z - p.pos.z) / (d || 1) };
    const fromY = Math.max(p.pos.y, pos.y || 0) + 1.2;
    const free = (x, y, z) => {
      for (const c of world.colliders || []) {
        if (x + 0.36 > c.min.x && x - 0.36 < c.max.x && z + 0.36 > c.min.z && z - 0.36 < c.max.z && y + 1.8 > c.min.y && y + 0.05 < c.max.y) return false;
      }
      return true;
    };
    const tries = [stepLen, stepLen * 1.5, stepLen * 2, stepLen * 0.6, stepLen * 3, d];
    for (const l of tries) {
      const L = Math.min(l, d);
      const x = p.pos.x + dir.x * L, z = p.pos.z + dir.z * L;
      const y = world.groundHeight ? world.groundHeight(x, z, fromY) : 0;
      if (free(x, y, z)) {
        p.pos = { x, y, z }; p.prevPos = { x, y, z };
        if (p.vel) { p.vel.x = 0; p.vel.y = 0; p.vel.z = 0; }
        addStuck(kind, from);
        return true;
      }
    }
    addStuck(kind + '-failed', from);
    return false;
  }
  function addStuck(kind, pos) {
    const step = state.mission?.stepIndex ?? 0;
    const near = rec.stuckPoints.find((s) => s.kind === kind && s.step === step && Math.hypot(s.x - pos.x, s.z - pos.z) < 3);
    if (near) { near.count++; return; }
    if (rec.stuckPoints.length < 400) rec.stuckPoints.push({ kind, ...pos, t: r1(B.T), step, goal: B.goal?.key ?? null, count: 1 });
  }
  function resetNav() {
    B.bestDist = Infinity; B.lastProgressT = B.T; B.detourUntil = -1; B.stuckLogged = false; B.goal = null; B.goalKey = null; B.target = null; B.fragPlan = null; B.path = null; B.pathRetryT = -1;
  }

  // ---------- combat ----------
  function perceive() {
    const p = state.player; const e0 = eye();
    const near = alive().map((e) => ({ e, d: dXZ(e.pos, p.pos) })).filter((x) => x.d < 85).sort((a, b) => a.d - b.d).slice(0, 8);
    B.visible = near.filter((x) => world.lineOfSight(e0, chest(x.e)));
    if (B.visible.length) {
      B.lastSeenT = B.T;
      const keep = B.target && B.visible.find((x) => x.e.id === B.target);
      B.target = keep ? keep.e.id : B.visible[0].e.id;
    } else if (B.T - B.lastSeenT > 1.5) B.target = null;
    // frag plan: a visible enemy with 2+ friends within 5 m, 8..30 m away
    const fr = Number(p.grenades?.frag) || 0;
    if (!B.fragPlan && fr > 0 && B.T - B.lastFragT > 12) {
      for (const { e, d } of B.visible) {
        if (d < 8 || d > 30) continue;
        const cl = alive().filter((x) => dXZ(x.pos, e.pos) < 5);
        if (cl.length >= 3) {
          const c = cl.reduce((a, x) => ({ x: a.x + x.pos.x / cl.length, y: a.y + x.pos.y / cl.length, z: a.z + x.pos.z / cl.length }), { x: 0, y: 0, z: 0 });
          B.fragPlan = { pos: c, until: B.T + 1.2, d };
          break;
        }
      }
    }
  }
  function weaponInfo() {
    const p = state.player;
    let def = null;
    try { def = ctx.services.weapons?.currentDef?.() ?? null; } catch { def = null; }
    const slot = p.slots?.[p.currentSlot] ?? null;
    return { def, slot, mode: def?.fireMode || 'auto', mag: Number(def?.magSize) || 30 };
  }
  function setFire(want, mode) {
    B.firing = want;
    if (!want) { input.setVirtual('fire', false); B.fireHeld = false; return; }
    if (mode === 'auto') { input.setVirtual('fire', true); B.fireHeld = true; return; }
    B.fireHeld = !B.fireHeld;
    input.setVirtual('fire', B.fireHeld);
  }

  // ---------- main per-tick decision ----------
  function tick() {
    if (state.mode !== 'playing') { input.clearVirtual?.(); return; }
    const p = state.player;
    observeLook();
    if ((o.god || rec.autoGod) && p.maxHp && p.hp < p.maxHp * 0.35) p.hp = p.maxHp;   // safety net if the player system ignores debug.god
    if (B.ticks % 6 === 0) perceive();
    B.goalAge++;
    if (!B.goal || B.goalAge >= 15) {
      const g = pickGoal();
      if (g.key !== B.goalKey) { B.goalKey = g.key; B.bestDist = Infinity; B.lastProgressT = B.T; B.stuckLogged = false; B.combatSince = null; }
      B.goal = g; B.goalAge = 0;
    }
    const g = B.goal;
    const gp = g.pos;
    const dist = gp ? dXZ(gp, p.pos) : 0;
    const w = weaponInfo();
    const tgt = B.target ? (state.enemies || []).find((e) => e.id === B.target && e.alive) : null;
    const tgtD = tgt ? dXZ(tgt.pos, p.pos) : Infinity;
    const hpRatio = p.maxHp ? p.hp / p.maxHp : 1;

    // ---- interact ----
    const it = g.kind === 'interact' ? interactable(g.id) : null;
    const inReach = !!it && it.enabled !== false && !it.done && (p.nearbyInteractable === it.id || p.interacting?.id === it.id || dXZ(it.pos, p.pos) <= Math.max(0.8, (Number(it.radius) || 2) * 0.7));
    const fightFirst = tgt && tgtD < 25 && !(o.god || rec.autoGod) && hpRatio < 0.6;
    const interacting = inReach && !fightFirst;
    input.setVirtual('interact', interacting);

    // ---- combat state ----
    let engaged = !!tgt && !interacting;
    if (engaged) {
      if (B.combatSince === null) B.combatSince = B.T;
      if (B.T - B.combatSince > 25 && g.kind !== 'kill') { B.pushUntil = B.T + 10; B.combatSince = null; }
    } else if (B.T - B.lastSeenT > 3) B.combatSince = null;
    const pushing = B.T < B.pushUntil;

    // ---- look ----
    let aimed = false;
    if (B.fragPlan && !interacting) {
      const fp = B.fragPlan; const e0 = eye();
      const d = dXZ(fp.pos, p.pos);
      lookAt(yawTo(e0, fp.pos), clamp(Math.atan2(fp.pos.y - e0.y, d) + 0.12 + d * 0.012, -0.2, 0.75), 0.6);
      if (Math.abs(wrap(yawTo(e0, fp.pos) - p.yaw)) < 0.06) { input.tapVirtual('frag'); B.lastFragT = B.T; B.fragPlan = null; rec._frags = (rec._frags || 0) + 1; }
      else if (B.T > fp.until) B.fragPlan = null;
    } else if (engaged) {
      const c = chest(tgt);
      lookAtPoint(c, 0.5);
      const e0 = eye();
      const ray = world.raycast(e0, dirYP(p.yaw, p.pitch), tgtD + 4, { enemies: true, player: false });
      aimed = ray.hit && ray.type === 'enemy';
      if (!aimed) {
        const want = { y: yawTo(e0, c), p: Math.atan2(c.y - e0.y, tgtD || 1) };
        aimed = Math.abs(wrap(want.y - p.yaw)) < Math.atan2(0.3, tgtD || 1) && Math.abs(want.p - p.pitch) < 0.06 && ray.distance >= tgtD - 0.5;
      }
    } else if (interacting) {
      lookAtPoint({ x: it.pos.x, y: (it.pos.y || 0) + 0.9, z: it.pos.z }, 0.35);
    } else if (gp && dist > 0.8 && B.lastMoveDir) {
      lookAt(Math.atan2(-B.lastMoveDir.x, -B.lastMoveDir.z), 0, 0.3);
    } else if (gp) {
      lookAt(yawTo(p.pos, gp), 0, 0.2);
    } else {
      // nothing to do: slow scan so enemies can be spotted
      lookAt(p.yaw + 0.02, 0, 1);
    }

    // ---- weapon ----
    const slot = w.slot;
    const ammo = Number(slot?.ammo), reserve = Number(slot?.reserve);
    setFire(engaged && aimed && ammo > 0, w.mode);
    input.setVirtual('ads', engaged && tgtD > 12);
    if (slot && ammo === 0 && reserve > 0 && B.T - B.lastReloadT > 1) { input.tapVirtual('reload'); B.lastReloadT = B.T; }
    else if (slot && !engaged && B.T - B.lastSeenT > 2 && ammo < w.mag * 0.35 && reserve > 0 && B.T - B.lastReloadT > 4) { input.tapVirtual('reload'); B.lastReloadT = B.T; }
    if (slot && ammo === 0 && !(reserve > 0) && B.T - B.lastSwapT > 2) {
      const other = (p.slots || []).find((s, i) => i !== p.currentSlot && s && (s.ammo > 0 || s.reserve > 0));
      if (other) { input.tapVirtual('swap'); B.lastSwapT = B.T; }
      else if (tgt && tgtD < 2.5) input.tapVirtual('melee');
    }

    // ---- movement ----
    let moveDir = null, sprint = false, holding = false;
    // kill goal but nothing visible for a while (elevated / covered enemies): walk to a vantage point
    let mg = g, mgp = gp;
    if (g.kind === 'kill' && gp && !tgt && B.T - B.lastSeenT > 3 && ((gp.y || 0) - p.pos.y > 1.5 || B.T - B.lastSeenT > 8)) {
      const e = alive(g.group).sort((a, b) => dXZ(a.pos, p.pos) - dXZ(b.pos, p.pos))[0];
      if (e && (!B.vantage || B.vantage.id !== e.id || B.T > B.vantage.until)) {
        const v = findVantage(e);
        B.vantage = { id: e.id, pos: v, until: B.T + 10 };
        if (!v) { const step = state.mission?.stepIndex ?? 0; if (!rec.noVantage.some((n) => n.enemy === e.id)) rec.noVantage.push({ step, enemy: e.id, group: e.group ?? null, t: r1(B.T), ...P(e.pos) }); }
      }
      if (B.vantage?.pos) { mgp = B.vantage.pos; mg = { ...g, kind: 'vantage', key: `v:${B.vantage.id}`, radius: 1 }; }
    } else if (tgt) B.vantage = null;
    if (interacting) holding = true;
    else if (engaged && !pushing && (g.kind === 'kill' || tgtD < 25)) {
      // stand and fight: strafe, close distance if far
      if (B.T - B.strafeT > 1.2) { B.strafeT = B.T; B.strafeSide = rng.next() < 0.5 ? -1 : 1; }
      const to = { x: (tgt.pos.x - p.pos.x) / (tgtD || 1), z: (tgt.pos.z - p.pos.z) / (tgtD || 1) };
      const perp = { x: -to.z * B.strafeSide, z: to.x * B.strafeSide };
      moveDir = tgtD > 30 ? to : perp;
      holding = true;
    } else if (mgp) {
      const gp = mgp, g = mg, dist = dXZ(mgp, p.pos);
      const arrive = g.kind === 'vantage' ? 0.8 : g.kind === 'kill' ? 6 : g.kind === 'interact' ? Math.max(0.6, (Number(it?.radius) || 2) * 0.5) : Math.max(0.8, Math.min((g.radius || 4) * 0.4, 2));
      if (dist > arrive) {
        const accept = g.kind === 'vantage' ? 0.7 : g.kind === 'kill' ? 5 : g.kind === 'interact' ? Math.max(1, (Number(it?.radius) || 2) * 0.6) : Math.max(0.8, Math.min((g.radius || 4) * 0.45, 2));
        moveDir = (B.T < B.detourUntil && B.detourDir) ? B.detourDir : (navDir(g, gp, accept) || steerToward(gp));
        sprint = !engaged && dist > 10;
      }
      else holding = true;
    } else holding = true;
    setMove(moveDir, sprint);
    B.lastMoveDir = moveDir || B.lastMoveDir;

    // ---- progress / unstick ----
    const prog = progressDist(gp);
    if (holding || !gp) { B.lastProgressT = B.T; B.bestDist = Math.min(B.bestDist, prog); B.stuckLogged = false; }
    else if (prog < B.bestDist - 0.75) { B.bestDist = prog; B.lastProgressT = B.T; B.stuckLogged = false; }
    const stuckFor = B.T - B.lastProgressT;
    const lp = B.lastPos || p.pos;
    const sp = Math.hypot(p.pos.x - lp.x, p.pos.z - lp.z) / DT;
    B.slowFor = moveDir && sp < 0.6 ? B.slowFor + DT : 0;
    if (moveDir && (B.slowFor > 0.4 || B.T < B.detourUntil) && B.T - B.lastJumpT > 1.1 && p.grounded !== false) { input.tapVirtual('jump'); B.lastJumpT = B.T; }
    if (gp && stuckFor > o.teleportAfter) {
      const tp = B.path ? B.path[Math.min(B.path.length - 1, B.wi + 6)] : gp;
      teleportToward(tp, B.path ? dXZ(tp, p.pos) : 4);
      B.pathStale = true;
      B.lastProgressT = B.T - (o.teleportAfter - 10); B.bestDist = Infinity;
    } else if (gp && stuckFor > o.detourAfter && B.T >= B.detourUntil) {
      if (!B.stuckLogged) { addStuck('stuck', P(p.pos)); B.stuckLogged = true; }
      B.detourSide = -B.detourSide;
      const base = { x: (gp.x - p.pos.x) / (dist || 1), z: (gp.z - p.pos.z) / (dist || 1) };
      B.detourDir = rotXZ(base, B.detourSide * (Math.PI / 180) * (70 + rng.next() * 60));
      B.detourUntil = B.T + 2 + rng.next() * 1.5;
      B.pathStale = true;
    }
  }

  // ---------- after each sim tick: bookkeeping, step tracking, soft-lock detection ----------
  function after() {
    B.T += DT; B.ticks++;
    const p = state.player;
    if (B.lastPos) rec.distanceTravelled += Math.min(5, Math.hypot(p.pos.x - B.lastPos.x, p.pos.z - B.lastPos.z));
    B.lastPos = { x: p.pos.x, y: p.pos.y, z: p.pos.z };
    rec.maxDistFromStart = Math.max(rec.maxDistFromStart, Math.hypot(p.pos.x - rec.startPos.x, p.pos.z - rec.startPos.z));
    if (B.ticks % o.pathEvery === 0 && (state.mode === 'playing' || state.mode === 'cutscene')) rec.path.push([r1(p.pos.x), r1(p.pos.z)]);

    // step tracking (bot clock — the game clock rewinds on checkpoint restore)
    const idx = state.mission?.stepIndex ?? 0;
    if (idx !== S.index) onStepChange(S.index, idx);
    const cur = rec.steps[idx];
    if (cur && (state.mode === 'playing' || state.mode === 'cutscene')) {
      cur.time += DT;
      const seg = cur.segments[cur.segments.length - 1];
      if (seg) seg[1] = r1(B.T);
    }
    rec.stepsReached = Math.max(rec.stepsReached, Math.min(rec.stepsTotal, idx + 1));

    // cutscene watchdog
    if (state.mode === 'cutscene') {
      if (B.cutsceneSince === null) B.cutsceneSince = B.T;
      if (B.T - B.cutsceneSince > 90 && !S.softLocked) softLock('cutscene-stuck', { cutsceneSeconds: r1(B.T - B.cutsceneSince) });
    } else B.cutsceneSince = null;

    if (state.mode !== 'playing') return;
    const elapsed = B.T - S.enterT;
    if (!S.softLocked) {
      const sid = ctx.mission?.steps?.[idx]?.id;
      const objDone = (state.objectives || []).some((x) => x && x.id === sid && x.status === 'complete');
      if (objDone) {
        // the director has marked the objective complete and is draining onComplete/outro lists
        if (S.satisfiedSince === null) S.satisfiedSince = B.T;
        if (B.T - S.satisfiedSince > Math.max(S.grace, 150)) softLock('objective-complete-but-step-not-advancing');
      } else if (conditionMetLocally()) { if (S.satisfiedSince === null) S.satisfiedSince = B.T; }
      else S.satisfiedSince = null;
      if (S.softLocked) { /* raised above */ } else if (!objDone && S.satisfiedSince !== null && B.T - S.satisfiedSince > S.grace) {
        const ls = leaves(stepDef()?.complete);
        softLock(ls.length && ls.every((l) => WAIT_TYPES.has(l.type)) ? `idle-at-objective (waiting on ${[...new Set(ls.map((l) => l.type))].join('/')})` : 'condition-met-but-step-stuck');
      }
      else if (!S.softLocked && !objDone && elapsed > S.budget) {
        const g = B.goal;
        const atGoal = !g?.pos || dXZ(g.pos, p.pos) < Math.max(5, g.radius || 0);
        if (!atGoal && !S.extended) {
          rec.navTimeouts.push({ step: idx, t: r1(B.T), goal: g?.key ?? null, ...P(p.pos), distToGoal: r1(g?.pos ? dXZ(g.pos, p.pos) : 0) });
          S.extended = true; S.budget += 90;
          if (g?.pos) teleportToward(g.pos, Math.max(4, dXZ(g.pos, p.pos) - 1.5), 'nav-timeout');
        } else softLock(atGoal ? 'budget-exceeded-at-objective' : 'budget-exceeded-unreachable');
      }
    } else if (B.T - S.resolveT > 10) resolve();
  }

  function onStepChange(from, to) {
    const now = r1(B.T);
    if (from >= 0 && rec.steps[from]) {
      const r = rec.steps[from];
      if (to > from) {
        r.outcome = S.softLocked ? (S.resolveStage >= 2 ? 'forced' : 'skipped') : 'complete';
        for (let i = from + 1; i < to; i++) if (rec.steps[i] && rec.steps[i].outcome === 'unreached') rec.steps[i].outcome = 'skipped';
      } else if (r.outcome === 'active') r.outcome = 'rewound';
    }
    const r = rec.steps[to];
    if (r) { r.attempts++; r.segments.push([now, now]); if (r.outcome !== 'complete') r.outcome = 'active'; }
    rec.stepsCompleted = rec.steps.filter((s) => s.outcome === 'complete').length;
    const def = ctx.mission?.steps?.[to];
    const timeLimit = Number(def?.timeLimit) || 0;
    const ws = waitSeconds(def?.complete);
    const hasWait = leaves(def?.complete).some((l) => WAIT_TYPES.has(l.type));
    Object.assign(S, {
      index: to, enterT: B.T, extended: false, satisfiedSince: null, softLocked: false, resolveStage: 0, resolveT: 0,
      budget: (timeLimit ? timeLimit + 30 : o.stepBudget) + ws,
      grace: o.softLockGrace + ws + (hasWait ? 45 : 0),
    });
    resetNav();
  }

  function softLock(reason, extra = {}) {
    const idx = state.mission?.stepIndex ?? 0;
    const def = ctx.mission?.steps?.[idx];
    const g = B.goal;
    const its = (state.interactables || []).filter((i) => i?.pos && dXZ(i.pos, state.player.pos) < 25).map((i) => ({ id: i.id, enabled: i.enabled !== false, done: !!i.done, progress: r2(i.progress) }));
    const entry = {
      step: idx, id: def?.id ?? null, objective: def?.objective ?? null, reason, t: r1(B.T), ...P(state.player.pos),
      stepSeconds: r1(B.T - S.enterT), condition: condToString(def?.complete), goal: g?.key ?? null,
      distToGoal: g?.pos ? r1(dXZ(g.pos, state.player.pos)) : null,
      enemiesAlive: alive().length,
      groupsAlive: Object.fromEntries(Object.entries(alive().reduce((a, e) => { a[e.group ?? '-'] = (a[e.group ?? '-'] || 0) + 1; return a; }, {}))),
      interactablesNear: its,
      flags: { ...(state.mission?.flags || {}) },
      objectiveStatus: (state.objectives || []).find((x) => x && x.id === def?.id)?.status ?? null,
      mode: state.mode, ...extra,
    };
    rec.softLocks.push(entry);
    if (rec.steps[idx]) rec.steps[idx].softLock = reason;
    S.softLocked = true; S.resolveStage = 0;
    resolve();
  }

  /** Escalation after a soft-lock: skipStep -> force the condition -> abandon. */
  function resolve() {
    const idx = state.mission?.stepIndex ?? 0;
    const entry = rec.softLocks[rec.softLocks.length - 1];
    S.resolveT = B.T;
    if (state.mode === 'cutscene') { try { ctx.services.game?.setMode?.('playing'); } catch (e) { noteError('bot', e); } }
    if (S.resolveStage === 0) {
      S.resolveStage = 1;
      const skip = ctx.services.mission?.skipStep;
      if (typeof skip === 'function') { try { skip(); if (entry) entry.resolution = 'skipStep'; return; } catch (e) { noteError('skipStep', e); } }
    }
    if (S.resolveStage <= 1) {
      S.resolveStage = 2;
      const def = ctx.mission?.steps?.[idx];
      for (const l of leaves(def?.complete)) {
        try {
          if (l.type === 'killAll' || l.type === 'killCount') ctx.services.ai?.killAll?.(l.group);
          else if (l.type === 'interact') {
            const it = interactable(l.id);
            if (it && !it.done) { it.done = true; it.progress = 1; game.events.emit('interact:complete', { id: it.id, kind: it.kind }); }
          } else if (l.type === 'flag') { state.mission.flags = state.mission.flags || {}; state.mission.flags[l.flag] = l.value ?? true; }
          else if (l.type === 'reachMarker') { const m = markerPos(l.marker); if (m) teleportToward(m, dXZ(m, state.player.pos), 'forced'); }
        } catch (e) { noteError('force', e); }
      }
      if (entry) entry.resolution = (entry.resolution ? entry.resolution + '+' : '') + 'forced';
      return;
    }
    if (entry) entry.resolution = (entry.resolution ? entry.resolution + '+' : '') + 'abandoned';
    abort = `blocked at step ${idx} (${ctx.mission?.steps?.[idx]?.id ?? '?'}): ${entry?.reason ?? 'soft-lock'}`;
  }

  function onDeathOrFail() {
    const idx = state.mission?.stepIndex ?? 0;
    if (rec.steps[idx]) rec.steps[idx].deaths++;
    S.deaths++;
    if (!o.god && !rec.autoGod && S.deaths >= o.autoGodAfter) {
      rec.autoGod = { step: idx, t: r1(B.T) };
      state.debug.god = true; state.debug.infiniteAmmo = true;
    }
    if (rec.failures.length + rec.deaths.length > o.maxFailures * 2 || rec.failures.length > o.maxFailures) abort = `death loop (${rec.failures.length} failures)`;
  }

  function finish() {
    for (const off of offs) { try { off(); } catch { /* ignore */ } }
    input.clearVirtual?.();
    const st = state.stats || {};
    rec.stats = {
      kills: st.kills ?? 0, headshots: st.headshots ?? 0, shotsFired: st.shotsFired ?? 0, shotsHit: st.shotsHit ?? 0,
      accuracy: r2(st.shotsFired ? st.shotsHit / st.shotsFired : 0), damageTaken: r1(st.damageTaken ?? 0),
      grenadesThrown: st.grenadesThrown ?? rec._frags ?? 0, fragsAttempted: rec._frags ?? 0,
      teleports: rec.stuckPoints.filter((s) => s.kind.startsWith('teleport') || s.kind === 'nav-timeout').reduce((a, s) => a + s.count, 0),
      stuckEpisodes: rec.stuckPoints.filter((s) => s.kind === 'stuck').reduce((a, s) => a + s.count, 0),
      interactions: (game.events.counts?.['interact:complete']) ?? null,
      checkpointsRestored: rec.failures.length,
    };
    delete rec._frags;
    rec.distanceTravelled = r1(rec.distanceTravelled);
    rec.maxDistFromStart = r1(rec.maxDistFromStart);
    for (const s of rec.steps) { s.time = r1(s.time); if (s.outcome === 'active') s.outcome = rec.completed ? 'complete' : 'incomplete'; }
    rec.stepsCompleted = rec.steps.filter((s) => s.outcome === 'complete').length;
    if (rec.path.length > 3000) { const k = Math.ceil(rec.path.length / 3000); rec.path = rec.path.filter((_, i) => i % k === 0); }
    return rec;
  }

  return {
    rec, opts: o, tick, after, onDeathOrFail, finish, noteError, noteWarning,
    get abort() { return abort; }, set abort(v) { abort = v; },
    get time() { return B.T; },
  };
}

/**
 * Play one mission headless. Returns the per-mission record.
 * opts: BOT_DEFAULTS + { game?: existing headless game }
 */
export async function playMission(missionId, opts = {}) {
  const o = { ...BOT_DEFAULTS, ...opts };
  const t0 = Date.now();
  const game = o.game || await createGame({ headless: true, seed: o.seed });
  const origErr = console.error, origWarn = console.warn;
  let bot = null;
  const early = { errors: [], warnings: [] };
  console.error = (...a) => { const msg = a.map((x) => (x instanceof Error ? x.message : typeof x === 'string' ? x : safeJson(x))).join(' '); if (bot) bot.noteError('console', { message: msg, stack: a.find((x) => x instanceof Error)?.stack }); else early.errors.push(msg); if (!o.quiet) origErr(...a); };
  console.warn = (...a) => { const msg = a.map((x) => (typeof x === 'string' ? x : safeJson(x))).join(' '); if (bot) bot.noteWarning(msg); else early.warnings.push(msg); if (!o.quiet) origWarn(...a); };
  let rec;
  try {
    try {
      game.loadMission(missionId);
    } catch (e) {
      return { missionId, completed: false, outcome: 'error', abortReason: `loadMission threw: ${e.message}`, errors: [{ kind: 'load', message: String(e.message), count: 1, stack: String(e.stack || '').split('\n').slice(1, 5).join(' | ') }], steps: [], stepsTotal: 0, stepsReached: 0, stepsCompleted: 0, simMinutes: 0, wallMs: Date.now() - t0, stuckPoints: [], deaths: [], failures: [], softLocks: [], navTimeouts: [], warnings: early.warnings.map((m) => ({ message: m, count: 1 })), path: [], stats: {} };
    }
    const level = levelMapFromGame(game);
    if (o.god) { game.state.debug.god = true; game.state.debug.infiniteAmmo = true; }
    game.startMission();
    bot = createBot(game, o);
    for (const m of early.errors) bot.noteError('console', { message: m });
    for (const m of early.warnings) bot.noteWarning(m);
    const { state } = game;
    const maxTicks = o.maxTicks ?? Math.round(o.maxMinutes * 60 * 60);
    let consecutiveThrows = 0;
    let ticks = 0;
    for (; ticks < maxTicks; ticks++) {
      const mode = state.mode;
      if (mode === 'debrief' || state.mission?.complete) { bot.rec.completed = true; break; }
      if (mode === 'briefing') game.startMission();
      else if (mode === 'paused') game.resume();
      else if (mode === 'dead') {
        bot.onDeathOrFail();
        if (bot.abort) break;
        game.restartFromCheckpoint();
        if (state.mode === 'dead') { bot.abort = 'restartFromCheckpoint did not leave the dead state'; break; }
      } else if (mode !== 'playing' && mode !== 'cutscene') { bot.abort = `unexpected mode "${mode}"`; break; }
      try { bot.tick(); } catch (e) { bot.noteError('bot', e); }
      try { game.step(1); consecutiveThrows = 0; } catch (e) {
        bot.noteError('sim', e);
        if (++consecutiveThrows > 120) { bot.abort = `sim threw every tick: ${e.message}`; break; }
      }
      try { bot.after(); } catch (e) { bot.noteError('bot', e); }
      if (bot.abort) break;
    }
    if (state.mode === 'debrief' || state.mission?.complete) bot.rec.completed = true;
    rec = bot.finish();
    rec.outcome = rec.completed ? 'complete' : bot.abort ? 'aborted' : 'timeout';
    rec.abortReason = bot.abort || (rec.completed ? null : `sim time limit reached (${r1(bot.time / 60)} min)`);
    rec.ticks = ticks;
    rec.simMinutes = r2(bot.time / 60);
    rec.wallMs = Date.now() - t0;
    rec.ticksPerSecond = Math.round(ticks / Math.max(0.001, rec.wallMs / 1000));
    rec.level = level;
    try {
      const tr = game.ctx.services.telemetry?.exportTrace?.();
      if (tr) rec.telemetry = { summary: tr.summary, steps: (tr.steps || []).slice(-60), deaths: (tr.deaths || []).slice(-60) };
    } catch (e) { bot.noteError('telemetry', e); }
  } finally {
    console.error = origErr; console.warn = origWarn;
  }
  return rec;
}
function safeJson(x) { try { return JSON.stringify(x); } catch { return String(x); } }

// ---------- report writing ----------
export function summaryMarkdown(report) {
  const L = [];
  const yes = (b) => (b ? 'yes' : '**NO**');
  L.push(`# BLACK MERIDIAN — bot playtest`, '');
  L.push(`Generated ${report.generatedAt} · seed ${report.options.seed} · god ${report.options.god ? 'on' : 'off'} · max ${report.options.maxMinutes} sim min/mission · step budget ${report.options.stepBudget} s`, '');
  const t = report.totals;
  L.push(`**${t.completed}/${t.missions} missions completed** · ${t.softLocks} soft-locks · ${t.stuck} stuck points · ${t.deaths} deaths · ${t.errors} distinct errors · ${t.simMinutes} sim min in ${(t.wallMs / 1000).toFixed(1)} s wall`, '');
  L.push('| mission | completed | outcome | sim min | steps | deaths | stuck | teleports | soft-locks | nav timeouts | errors |');
  L.push('|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const m of report.missions) {
    L.push(`| ${m.missionId} | ${yes(m.completed)} | ${m.outcome} | ${m.simMinutes ?? 0} | ${m.stepsReached ?? 0}/${m.stepsTotal ?? 0} | ${m.deaths?.length ?? 0} | ${m.stats?.stuckEpisodes ?? 0} | ${m.stats?.teleports ?? 0} | ${m.softLocks?.length ?? 0} | ${m.navTimeouts?.length ?? 0} | ${(m.errors || []).reduce((a, e) => a + 1, 0)} |`);
  }
  L.push('');
  for (const m of report.missions) {
    const issues = (m.softLocks?.length || 0) + (m.errors?.length || 0) + (m.navTimeouts?.length || 0) + (m.completed ? 0 : 1);
    L.push(`## ${m.missionId}${m.title ? ` — ${m.title}` : ''}`, '');
    if (m.abortReason) L.push(`- result: ${m.outcome} — ${m.abortReason}`);
    else L.push(`- result: ${m.outcome}`);
    if (m.stats) L.push(`- kills ${m.stats.kills} · accuracy ${Math.round((m.stats.accuracy || 0) * 100)}% · damage taken ${m.stats.damageTaken} · distance ${m.distanceTravelled} m${m.autoGod ? ` · auto-god enabled at step ${m.autoGod.step}` : ''}${m.lookFallback ? ' · LOOK INPUT FALLBACK' : ''}`);
    if (m.steps?.length) {
      L.push('', '| # | step | objective | condition | time s | outcome | deaths |', '|---:|---|---|---|---:|---|---:|');
      for (const s of m.steps) L.push(`| ${s.index} | ${s.id} | ${(s.objective || '').replace(/\|/g, '/')} | \`${(s.condition || '').replace(/\|/g, '/').slice(0, 80)}\` | ${s.time} | ${s.outcome}${s.softLock ? ` (${s.softLock})` : ''} | ${s.deaths} |`);
    }
    for (const s of m.softLocks || []) L.push(`- SOFT-LOCK step ${s.step} \`${s.id}\` (${s.reason}) at (${s.x}, ${s.z}) after ${s.stepSeconds}s — condition \`${s.condition}\`, goal ${s.goal}, dist ${s.distToGoal}, enemies alive ${s.enemiesAlive}, resolution ${s.resolution ?? '-'}`);
    for (const n of m.navTimeouts || []) L.push(`- NAV TIMEOUT step ${n.step} goal ${n.goal} at (${n.x}, ${n.z}), ${n.distToGoal} m away`);
    for (const e of m.errors || []) L.push(`- ERROR [${e.kind}] ×${e.count} step ${e.step ?? '-'}: ${e.message}${e.stack ? `\n  - ${e.stack}` : ''}`);
    for (const w of (m.warnings || []).slice(0, 8)) L.push(`- warning ×${w.count}: ${w.message}`);
    if (!issues) L.push('- no issues');
    L.push('');
  }
  return L.join('\n');
}

export async function runPlaytest(opts = {}) {
  const o = { ...BOT_DEFAULTS, out: path.join(ROOT, '.shots', 'playtest'), html: true, write: true, ...opts };
  const probe = await createGame({ headless: true, seed: o.seed });
  const all = probe.campaign.missions.map((m) => m.id);
  const ids = !o.missions || o.missions === 'all' ? all : String(o.missions).split(',').map((s) => s.trim()).filter(Boolean);
  const report = {
    version: 1, generatedAt: new Date().toISOString(),
    options: { seed: o.seed, god: !!o.god, maxMinutes: o.maxMinutes, stepBudget: o.stepBudget, missions: ids },
    missions: [], levels: {}, totals: {},
  };
  const log = (s) => { if (!o.silent) process.stdout.write(s); };
  for (const id of ids) {
    log(`[bot] ${id.padEnd(22)} `);
    let rec;
    if (!all.includes(id)) rec = { missionId: id, completed: false, outcome: 'error', abortReason: 'unknown mission id', steps: [], errors: [{ kind: 'load', message: 'unknown mission id', count: 1 }], softLocks: [], stuckPoints: [], deaths: [], failures: [], navTimeouts: [], warnings: [], path: [], stats: {} };
    else rec = await playMission(id, o);
    if (rec.level?.id) { report.levels[rec.level.id] = rec.level; rec.level = rec.level.id; }
    report.missions.push(rec);
    log(`${rec.completed ? 'COMPLETE' : rec.outcome.toUpperCase().padEnd(8)} ${String(rec.simMinutes ?? 0).padStart(6)} min  steps ${rec.stepsReached}/${rec.stepsTotal}  deaths ${rec.deaths?.length ?? 0}  stuck ${rec.stats?.stuckEpisodes ?? 0}  softlocks ${rec.softLocks?.length ?? 0}  errors ${rec.errors?.length ?? 0}  (${((rec.wallMs || 0) / 1000).toFixed(1)}s)${rec.abortReason && !rec.completed ? '  — ' + rec.abortReason : ''}\n`);
  }
  const ms = report.missions;
  report.totals = {
    missions: ms.length, completed: ms.filter((m) => m.completed).length,
    softLocks: ms.reduce((a, m) => a + (m.softLocks?.length || 0), 0),
    stuck: ms.reduce((a, m) => a + (m.stats?.stuckEpisodes || 0), 0),
    deaths: ms.reduce((a, m) => a + (m.deaths?.length || 0), 0),
    errors: ms.reduce((a, m) => a + (m.errors?.length || 0), 0),
    simMinutes: r2(ms.reduce((a, m) => a + (m.simMinutes || 0), 0)),
    wallMs: ms.reduce((a, m) => a + (m.wallMs || 0), 0),
  };
  if (o.write) {
    fs.mkdirSync(o.out, { recursive: true });
    fs.writeFileSync(path.join(o.out, 'report.json'), JSON.stringify(report));
    fs.writeFileSync(path.join(o.out, 'summary.md'), summaryMarkdown(report));
    if (o.html) {
      const { renderReportHtml } = await import('./playtest-report.mjs');
      fs.writeFileSync(path.join(o.out, 'index.html'), renderReportHtml(report));
    }
    log(`[bot] wrote ${path.relative(process.cwd(), o.out) || '.'}/report.json, summary.md${o.html ? ', index.html' : ''}\n`);
  }
  return report;
}

export function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = argv[i + 1]; i++; return v; };
    if (a === '--missions' || a === '-m') o.missions = val();
    else if (a.startsWith('--missions=')) o.missions = a.slice(11);
    else if (a === '--god') o.god = true;
    else if (a === '--max-minutes') o.maxMinutes = Number(val());
    else if (a === '--seed') o.seed = Number(val()) >>> 0;
    else if (a === '--step-budget') o.stepBudget = Number(val());
    else if (a === '--out') o.out = path.resolve(val());
    else if (a === '--no-html') o.html = false;
    else if (a === '--verbose') o.quiet = false;
    else if (a === '--quiet') o.silent = true;
    else if (a === '--help' || a === '-h') o.help = true;
  }
  return o;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) {
    console.log('usage: node tools/bot-playtest.mjs [--missions all|id,id] [--god] [--max-minutes 30] [--seed 1] [--step-budget 240] [--out dir] [--no-html] [--verbose] [--quiet]');
    process.exit(0);
  }
  runPlaytest(o).then((r) => { process.exit(0); }, (e) => { console.error(e); process.exit(1); });
}
