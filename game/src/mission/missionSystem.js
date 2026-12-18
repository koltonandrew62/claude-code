// Mission director (agent A5).
//
// Plays a campaign MissionDef (docs/CONTRACTS.md §MissionDef): runs `intro` on
// 'mission:start', walks the steps, runs Action lists as resumable queues, evaluates
// Conditions every tick, maintains state.objectives, paces dialogue, drives waves and
// checkpoints.
//
// SIM system: headless-safe, no DOM, no randomness at all (fully deterministic), and ALL
// runtime state lives in ctx.state.mission (plain JSON). A checkpoint snapshot taken in
// the middle of a dialogue, a wait or a wave therefore resumes exactly where it was;
// onCheckpointRestore only re-announces the line being spoken and the music mood.
//
// RULES FOR STORY WRITERS
// - Mandatory steps run strictly in order. A step's onStart runs when it begins, its
//   `complete` condition is checked every tick while it is active, onComplete runs after.
//   A step with no `complete` condition completes when its onStart list has drained.
// - Optional steps (optional:true) run ALONGSIDE the next mandatory step: when a group
//   [opt..., mandatory] begins, every optional step and the mandatory step start together
//   (onStart lists in step order). An optional step completes on its own condition
//   (its onComplete runs); when the mandatory step completes first, every still-active
//   optional step before it is SKIPPED (status 'skipped', event 'objective:skipped', no
//   onComplete). If both finish on the same tick the optional counts as completed.
//   timeLimit / failIf on an optional step fail only that objective (its optional
//   `onFail` list runs), never the mission. Trailing optional steps with no mandatory
//   step after them are played as mandatory.
// - failIf / timeLimit on a mandatory step -> services.game.failMission(failReason).
//   Completion is checked before failure on the same tick (player-friendly). timeLimit
//   counts only while mode==='playing' (cinematics don't eat the clock).
// - Action lists are queues (state.mission.queues). `dialogue` and `wait` block their own
//   list; everything else is immediate; lists of different steps run concurrently.
// - Dialogue has ONE voice channel for the whole mission: a dialogue action waits until
//   no other list is speaking, then holds the channel until its last line ends, so lines
//   never overlap or interleave. `wait:false` plays the lines in the background (their
//   own queue) and the list continues at once. Default line duration =
//   clamp(1.4 + 0.055 * chars, 2, 9) s; per-line `duration` overrides it.
// - wave {group, count, interval, enemyType?, batch=1, maxAlive=10, alert=true, persist}:
//   `count` enemies IN TOTAL, `batch` of them every `interval` seconds (first batch
//   immediately), never more than `maxAlive` of the group alive at once; spawns cycle
//   through the group's sp_<group>_N markers that are >= 15 m from the player. A wave
//   started by a step's onStart belongs to that step: it stops when the step ends (and
//   doesn't start if the step already ended) unless persist:true. enemyType may be an
//   array (cycled); default is a rifleman-heavy mix.
// - killAll(group?) = no enemy of the group alive AND no pending wave spawns AND no
//   not-yet-run spawn/wave action for that group in any queue (so "dialogue, then spawn"
//   followed by killAll doesn't complete before the spawn happens).
// - killCount counts 'enemy:killed' events since the step started (optionally by group).
// - `objective` action rewrites the objective of the step whose list it is in (if that
//   step is still active), otherwise the current mandatory step. Optional `marker` moves
//   the waypoint, optional `id` targets a specific step.
// - The mission completes on {type:'complete'}, or after the last mandatory step
//   completes and its onComplete list has drained.
// - Missing markers / spawn groups / interactables: warn once and skip gracefully (a
//   `complete` condition that can't ever be met counts as met; a failIf counts as false).
import { distXZ, clamp } from '../core/math.js';

const EPS = 1e-6;
export const DEFAULT_REACH_RADIUS = 4;
export const REACH_Y_TOLERANCE = 3;
export const OBJECTIVE_MARKER_LIFT = 1.5;
export const WAVE_MIN_SPAWN_DIST = 15;
export const WAVE_DEFAULT_MAX_ALIVE = 10;
const WAVE_MIX = ['rifleman', 'rifleman', 'smg', 'rifleman', 'shotgunner', 'smg', 'rifleman', 'heavy'];

export const ACTION_TYPES = ['dialogue', 'wait', 'spawn', 'wave', 'objective', 'setFlag', 'checkpoint', 'music',
  'cinematic', 'explosion', 'alert', 'enableInteract', 'giveAmmo', 'giveWeapon', 'caption', 'shake', 'complete', 'fail'];
export const CONDITION_TYPES = ['reachMarker', 'killAll', 'killCount', 'interact', 'flag', 'timer', 'survive',
  'dialogueDone', 'all', 'any'];

/** Default on-screen/voice duration of a dialogue line (seconds). */
export function dialogueDuration(text) {
  return clamp(1.4 + 0.055 * String(text ?? '').length, 2, 9);
}

const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));

/** Fresh runtime block for state.mission (keeps the contractual fields). */
export function createMissionRuntime() {
  return {
    stepIndex: 0, stepTime: 0, flags: {}, checkpointStep: 0, complete: false, failed: false, failReason: null,
    actionQueue: [],          // legacy field from createInitialState (unused)
    started: false,           // intro + first step group launched
    clock: 0,                 // director seconds (advances while playing or in cutscene)
    active: [],               // [{i, head, time, playTime, killBase:{total, byGroup}, startQ}]
    queues: [],               // [{id, kind, step, actions, index, waitUntil, dlg, done}]
    nextQueueId: 1,
    speaker: null,            // id of the queue holding the voice channel
    waves: [],                // [{id, group, remaining, interval, batch, maxAlive, enemyType, alert, owner, next, spawned}]
    nextWaveId: 1,
    spawned: {},              // group -> enemies spawned by the director
    kills: { total: 0, byGroup: {} },
    interacted: {},           // id -> true (from 'interact:complete')
    music: null,              // last mood (re-announced after checkpoint restore)
    finishing: false,         // last mandatory step done; complete when finishQueue drains
    finishQueue: null,
  };
}

export function createMissionSystem() {
  const warned = new Set();
  const warnOnce = (key, msg) => {
    if (warned.has(key)) return;
    warned.add(key);
    console.warn(`[mission] ${msg}`);
  };

  const M = (ctx) => ctx.state.mission;
  const halted = (m) => !m || m.complete || m.failed;
  const stepsOf = (ctx) => ctx.mission?.steps || [];
  const headRec = (m) => m.active.find((r) => r.head) || null;
  const queueAlive = (m, id) => m.queues.some((q) => q.id === id && !q.done);
  const objectiveOf = (ctx, id) => ctx.state.objectives.find((o) => o.id === id) || null;

  // ---------------------------------------------------------------- level lookups
  function markerOf(ctx, name) {
    if (!name) return null;
    const table = ctx.level?.markers;
    const mk = table ? table[name] : ctx.services.level?.marker?.(name);
    if (!mk) { warnOnce(`marker:${name}`, `missing marker "${name}" in level ${ctx.level?.id ?? '?'} - skipped`); return null; }
    return mk;
  }
  function groupMarkers(ctx, group) {
    const prefix = `sp_${group}_`;
    const table = ctx.level?.markers;
    if (table) return Object.keys(table).filter((k) => k.startsWith(prefix)).sort().map((k) => ({ name: k, ...table[k] }));
    return ctx.services.level?.markersWithPrefix?.(prefix) || [];
  }
  function aliveCount(ctx, group) {
    const ai = ctx.services.ai;
    if (ai?.aliveCount) return ai.aliveCount(group);
    return ctx.state.enemies.filter((e) => e.alive && (!group || e.group === group)).length;
  }

  // ---------------------------------------------------------------- queues
  function enqueue(ctx, actions, kind, step = null) {
    const m = M(ctx);
    if (actions && !Array.isArray(actions)) actions = [actions];
    if (!actions || !actions.length) return null;
    const q = { id: m.nextQueueId++, kind, step, actions: clone(actions), index: 0, waitUntil: 0, dlg: null, done: false };
    m.queues.push(q);
    return q;
  }

  function releaseVoice(m, q) { if (m.speaker === q.id) m.speaker = null; }

  function processQueues(ctx) {
    const m = M(ctx);
    for (let i = 0; i < m.queues.length && !halted(m); i++) runQueue(ctx, m.queues[i]);
    if (m.queues.some((q) => q.done)) m.queues = m.queues.filter((q) => !q.done);
  }

  function runQueue(ctx, q) {
    const m = M(ctx);
    for (let guard = 0; guard < 1000; guard++) {
      if (q.done || halted(m)) return;
      if (q.dlg && !stepDialogue(ctx, q)) return;
      if (m.clock + EPS < q.waitUntil) return;
      if (q.index >= q.actions.length) { q.done = true; releaseVoice(m, q); return; }
      const a = q.actions[q.index++];   // advance BEFORE running: a checkpoint snapshot resumes after it
      execAction(ctx, a, q);
    }
    warnOnce(`loop:${q.kind}`, `action list "${q.kind}" ran 1000 actions in one tick - deferred`);
  }

  function hasPending(q, pred) {
    for (let k = q.index; k < q.actions.length; k++) if (pred(q.actions[k])) return true;
    return false;
  }
  const dialoguePending = (m) => m.queues.some((q) => !q.done && (q.dlg || hasPending(q, (a) => a?.type === 'dialogue')));

  // ---------------------------------------------------------------- dialogue
  function normLines(a) {
    const raw = Array.isArray(a.lines) ? a.lines : a.text ? [{ speaker: a.speaker, text: a.text, duration: a.duration }] : [];
    const channel = a.channel || 'radio';
    return raw.filter(Boolean).map((l) => {
      const line = typeof l === 'string' ? { text: l } : l;
      const text = String(line.text ?? '');
      return {
        speaker: line.speaker ?? a.speaker ?? null,
        text,
        duration: +line.duration > 0 ? +line.duration : dialogueDuration(text),
        channel: line.channel || channel,
      };
    });
  }

  function emitLine(ctx, L) {
    ctx.events.emit('dialogue', { speaker: L.speaker, text: L.text, duration: L.duration, channel: L.channel });
  }

  /** Advance a queue's dialogue. Returns true once all its lines are finished. */
  function stepDialogue(ctx, q) {
    const m = M(ctx);
    const d = q.dlg;
    if (d.line >= 0 && m.clock + EPS < d.until) return false;          // line still playing
    if (d.line + 1 >= d.lines.length) { q.dlg = null; releaseVoice(m, q); return true; }
    if (m.speaker != null && m.speaker !== q.id) {                        // someone else is talking
      const holder = m.queues.find((o) => o.id === m.speaker);
      if (holder && !holder.done && holder.dlg) return false;
      m.speaker = null;                                                   // stale lock
    }
    m.speaker = q.id;
    d.line++;
    const L = d.lines[d.line];
    d.until = m.clock + L.duration;
    emitLine(ctx, L);
    return false;
  }

  // ---------------------------------------------------------------- actions
  function ownerStepRec(m, q) {
    return q && q.step != null ? m.active.find((r) => r.i === q.step) || null : null;
  }

  function execAction(ctx, a, q) {
    const m = M(ctx);
    const sv = ctx.services;
    if (!a || typeof a !== 'object') { warnOnce(`action:${a}`, `invalid action ${JSON.stringify(a)} - skipped`); return; }
    switch (a.type) {
      case 'dialogue': {
        const lines = normLines(a);
        if (!lines.length) { warnOnce(`dlg-empty:${q.kind}:${q.step}`, 'dialogue action without lines - skipped'); return; }
        if (a.wait === false) { enqueue(ctx, [{ ...a, wait: true }], 'dialogue', q.step); return; }
        q.dlg = { lines, line: -1, until: 0 };
        return;
      }
      case 'wait': q.waitUntil = m.clock + Math.max(0, +a.seconds || 0); return;
      case 'spawn': spawnAction(ctx, a); return;
      case 'wave': startWave(ctx, a, q); return;
      case 'objective': rewriteObjective(ctx, a, q); return;
      case 'setFlag':
        if (!a.flag) { warnOnce('setFlag:none', 'setFlag without flag - skipped'); return; }
        m.flags[a.flag] = a.value === undefined ? true : a.value;
        return;
      case 'checkpoint': {
        const head = headRec(m);
        m.checkpointStep = m.stepIndex;
        const id = a.id || (head ? stepsOf(ctx)[head.i]?.id : null) || q.kind;
        sv.game?.saveCheckpoint?.(id);
        return;
      }
      case 'music':
        m.music = a.mood || 'none';
        ctx.events.emit('music', { mood: m.music });
        return;
      case 'cinematic': {
        const mk = a.marker ? markerOf(ctx, a.marker) : null;
        sv.cameraFx?.playCinematic?.({ ...a, shot: a.shot || 'pan', marker: a.marker ?? null, pos: mk ? { x: mk.x, y: mk.y || 0, z: mk.z, yaw: mk.yaw || 0 } : null, duration: +a.duration || (Array.isArray(a.shots) ? a.shots.reduce((t, x) => t + (+x.duration || 3), 0) : 4) }, () => {});
        return;
      }
      case 'explosion': {
        const mk = markerOf(ctx, a.marker);
        if (!mk) return;
        const pos = { x: mk.x, y: mk.y || 0, z: mk.z };
        const radius = +a.radius > 0 ? +a.radius : 6;
        if (sv.throwables?.spawnExplosion) sv.throwables.spawnExplosion(pos, { radius, damage: 0, source: 'set_piece', persistent: true });
        else ctx.events.emit('explosion', { position: pos, radius, damage: 0, source: 'set_piece' });
        return;
      }
      case 'alert':
        if (a.group && !groupMarkers(ctx, a.group).length && !m.spawned[a.group]) warnOnce(`group:${a.group}`, `alert: unknown group "${a.group}"`);
        sv.ai?.alertAll?.(a.group || undefined);
        return;
      case 'enableInteract':
        if (!sv.interact?.setEnabled) { warnOnce('svc:interact', 'services.interact missing - enableInteract skipped'); return; }
        sv.interact.setEnabled(a.id, a.enabled !== false);
        return;
      case 'giveAmmo': sv.weapons?.refillAmmo?.(); return;
      case 'giveWeapon':
        if (!a.weapon) { warnOnce('giveWeapon:none', 'giveWeapon without weapon - skipped'); return; }
        sv.weapons?.giveWeapon?.(a.weapon);
        return;
      case 'caption':
        ctx.events.emit('caption', { text: String(a.text ?? ''), kind: a.kind || 'sfx', direction: a.direction ?? null });
        return;
      case 'shake': sv.cameraFx?.addTrauma?.(clamp(a.amount ?? 0.5, 0, 1)); return;
      case 'complete': sv.game?.completeMission?.(); return;
      case 'fail': sv.game?.failMission?.(a.reason || 'Mission failed'); return;
      default:
        warnOnce(`action:${a.type}`, `unknown action type "${a.type}" - skipped`);
    }
  }

  function spawnAction(ctx, a) {
    const m = M(ctx);
    const g = a.group;
    if (!g) { warnOnce('spawn:nogroup', 'spawn without group - skipped'); return; }
    if (!groupMarkers(ctx, g).length) { warnOnce(`group:${g}`, `no spawn markers sp_${g}_* in level ${ctx.level?.id ?? '?'} - spawn skipped`); return; }
    const ai = ctx.services.ai;
    if (!ai?.spawnGroup) { warnOnce('svc:ai', 'services.ai missing - spawn skipped'); return; }
    const opts = { count: a.count, enemyType: a.enemyType, alert: !!a.alert };
    const ids = ai.spawnGroup(g, opts) || [];
    m.spawned[g] = (m.spawned[g] || 0) + ids.length;
  }

  // ---------------------------------------------------------------- waves
  function startWave(ctx, a, q) {
    const m = M(ctx);
    const g = a.group;
    if (!g) { warnOnce('wave:nogroup', 'wave without group - skipped'); return; }
    const ms = groupMarkers(ctx, g);
    if (!ms.length) { warnOnce(`group:${g}`, `no spawn markers sp_${g}_* in level ${ctx.level?.id ?? '?'} - wave skipped`); return; }
    let owner = null;
    if (!a.persist && q.kind === 'onStart' && q.step != null) {
      if (!m.active.some((r) => r.i === q.step)) return;   // its step already ended
      owner = q.step;
    }
    const w = {
      id: m.nextWaveId++, group: g,
      remaining: Math.max(0, Math.round(a.count ?? ms.length)),
      interval: Math.max(0.1, +a.interval || 5),
      batch: Math.max(1, Math.round(a.batch ?? 1)),
      maxAlive: Math.max(1, a.maxAlive ?? WAVE_DEFAULT_MAX_ALIVE),
      enemyType: a.enemyType ?? null,
      alert: a.alert !== false,
      owner, next: m.clock, spawned: 0,
    };
    if (w.remaining <= 0) return;
    m.waves.push(w);
    pumpWave(ctx, w);
  }

  function pumpWave(ctx, w) {
    const m = M(ctx);
    if (w.remaining <= 0 || m.clock + EPS < w.next) return;
    const room = w.maxAlive - aliveCount(ctx, w.group);
    if (room <= 0) { w.next = m.clock + Math.min(1, w.interval); return; }
    const n = Math.min(w.batch, w.remaining, room);
    let spawned = 0;
    for (let k = 0; k < n; k++) spawned += spawnWaveEnemy(ctx, w);
    w.remaining = spawned ? w.remaining - n : 0;   // a group that can't spawn never blocks killAll
    w.next = m.clock + w.interval;
  }

  function spawnWaveEnemy(ctx, w) {
    const m = M(ctx);
    const ai = ctx.services.ai;
    const ms = groupMarkers(ctx, w.group);
    if (!ms.length || !ai) return 0;
    const p = ctx.state.player.pos;
    const far = ms.filter((mk) => distXZ(mk, p) >= WAVE_MIN_SPAWN_DIST);
    const pool = far.length ? far : ms;
    const mk = pool[w.spawned % pool.length];
    const type = Array.isArray(w.enemyType) ? w.enemyType[w.spawned % w.enemyType.length] : w.enemyType || WAVE_MIX[w.spawned % WAVE_MIX.length];
    w.spawned++;
    let ids = [];
    if (ai.spawnEnemy) {
      const id = ai.spawnEnemy(type, { x: mk.x, y: mk.y || 0, z: mk.z }, mk.yaw || 0, w.group);
      if (id != null) ids = [id];
    } else if (ai.spawnGroup) ids = ai.spawnGroup(w.group, { count: 1, enemyType: type, alert: w.alert }) || [];
    m.spawned[w.group] = (m.spawned[w.group] || 0) + ids.length;
    if (w.alert && ids.length) ai.alertAll?.(w.group);
    return ids.length;
  }

  function updateWaves(ctx) {
    const m = M(ctx);
    for (const w of m.waves) pumpWave(ctx, w);
    if (m.waves.some((w) => w.remaining <= 0)) m.waves = m.waves.filter((w) => w.remaining > 0);
  }

  // ---------------------------------------------------------------- objectives
  function impliedMarker(step) {
    const c = step.complete;
    return c?.type === 'reachMarker' ? c.marker : null;
  }

  function objectivePos(ctx, step) {
    const name = step.marker !== undefined ? step.marker : impliedMarker(step);
    if (name) {
      const mk = markerOf(ctx, name);
      return mk ? { x: mk.x, y: (mk.y || 0) + OBJECTIVE_MARKER_LIFT, z: mk.z } : null;
    }
    if (step.marker === undefined && step.complete?.type === 'interact') {
      const it = ctx.state.interactables?.find((i) => i.id === step.complete.id);
      if (it?.pos) return { x: it.pos.x, y: (it.pos.y || 0) + OBJECTIVE_MARKER_LIFT, z: it.pos.z };
    }
    return null;
  }

  function addObjective(ctx, step, rec) {
    const o = { id: step.id, text: step.objective ?? step.id, status: 'active', marker: objectivePos(ctx, step), optional: !rec.head && !!step.optional };
    if (step.timeLimit > 0) { o.timeLeft = step.timeLimit; o.timer = 'limit'; }
    const list = ctx.state.objectives;
    const k = list.findIndex((x) => x.id === step.id);
    if (k >= 0) list[k] = o; else list.push(o);
    ctx.events.emit('objective:added', { id: o.id, text: o.text, optional: o.optional });
  }

  function rewriteObjective(ctx, a, q) {
    const m = M(ctx);
    const steps = stepsOf(ctx);
    let rec = a.id ? m.active.find((r) => steps[r.i]?.id === a.id) : ownerStepRec(m, q);
    rec = rec || headRec(m);
    const o = rec ? objectiveOf(ctx, steps[rec.i]?.id) : null;
    if (!o) { warnOnce(`objective:${a.id ?? q.kind}`, 'objective action with no active step - skipped'); return; }
    if (a.text != null) o.text = String(a.text);
    if (a.marker !== undefined) {
      const mk = a.marker ? markerOf(ctx, a.marker) : null;
      o.marker = mk ? { x: mk.x, y: (mk.y || 0) + OBJECTIVE_MARKER_LIFT, z: mk.z } : null;
    }
    ctx.events.emit('objective:updated', { id: o.id, text: o.text });
  }

  function surviveSeconds(c) {
    if (!c) return 0;
    if (c.type === 'survive') return +c.seconds || 0;
    if (c.type === 'all') for (const x of c.of || []) { const s = surviveSeconds(x); if (s) return s; }
    return 0;
  }

  function refreshObjectiveTimers(ctx) {
    const m = M(ctx);
    const steps = stepsOf(ctx);
    for (const rec of m.active) {
      const step = steps[rec.i];
      const o = step && objectiveOf(ctx, step.id);
      if (!o) continue;
      if (step.timeLimit > 0) { o.timeLeft = Math.max(0, step.timeLimit - rec.playTime); o.timer = 'limit'; continue; }
      const s = surviveSeconds(step.complete);
      if (s) { o.timeLeft = Math.max(0, s - rec.time); o.timer = 'survive'; }
    }
  }

  // ---------------------------------------------------------------- steps
  function startStep(ctx, i, head) {
    const m = M(ctx);
    const step = stepsOf(ctx)[i];
    const rec = { i, head, time: 0, playTime: 0, killBase: clone(m.kills), startQ: null };
    m.active.push(rec);
    if (head) { m.stepIndex = i; m.stepTime = 0; }
    addObjective(ctx, step, rec);
    const q = enqueue(ctx, step.onStart, 'onStart', i);
    rec.startQ = q ? q.id : null;
  }

  /** Start steps from index `from`: its optional steps plus the next mandatory one. */
  function startGroup(ctx, from, lastQ) {
    const m = M(ctx);
    const steps = stepsOf(ctx);
    if (from >= steps.length) { m.finishing = true; m.finishQueue = lastQ ?? null; return; }
    let j = from;
    while (j < steps.length && steps[j].optional) j++;
    if (j >= steps.length) { startStep(ctx, from, true); return; }   // trailing optional = mandatory
    for (let k = from; k < j; k++) startStep(ctx, k, false);
    startStep(ctx, j, true);
  }

  /** End a step with status 'complete' | 'skipped' | 'failed'. Returns the queue it started. */
  function endStep(ctx, rec, status) {
    const m = M(ctx);
    const step = stepsOf(ctx)[rec.i];
    m.active = m.active.filter((r) => r !== rec);
    if (m.waves.some((w) => w.owner === rec.i)) m.waves = m.waves.filter((w) => w.owner !== rec.i);
    const o = objectiveOf(ctx, step.id);
    if (o) { o.status = status; delete o.timeLeft; delete o.timer; }
    const evt = status === 'complete' ? 'objective:completed' : status === 'failed' ? 'objective:failed' : 'objective:skipped';
    ctx.events.emit(evt, { id: step.id, text: o?.text ?? step.objective, optional: !!o?.optional });
    if (status === 'complete') return enqueue(ctx, step.onComplete, 'onComplete', rec.i);
    if (status === 'failed') return enqueue(ctx, step.onFail, 'onFail', rec.i);
    return null;
  }

  function completeHead(ctx, rec) {
    const m = M(ctx);
    const q = endStep(ctx, rec, 'complete');
    for (const r of [...m.active]) if (!r.head && r.i < rec.i) endStep(ctx, r, 'skipped');
    startGroup(ctx, rec.i + 1, q ? q.id : null);
  }

  function isStepComplete(ctx, step, rec) {
    if (!step.complete) return rec.startQ == null || !queueAlive(M(ctx), rec.startQ);
    return evalCond(ctx, step.complete, rec, step, true);
  }

  function failReasonFor(ctx, step, rec) {
    if (step.timeLimit > 0 && rec.playTime + EPS >= step.timeLimit) return step.failReason || 'Out of time';
    if (step.failIf && evalCond(ctx, step.failIf, rec, step, false)) return step.failReason || 'Mission failed';
    return null;
  }

  function evaluateSteps(ctx) {
    const m = M(ctx);
    const steps = stepsOf(ctx);
    // optional side steps first, so finishing both on one tick counts the optional as done
    const recs = [...m.active].sort((a, b) => (a.head - b.head) || (a.i - b.i));
    for (const rec of recs) {
      if (halted(m)) return;
      if (!m.active.includes(rec)) continue;
      const step = steps[rec.i];
      if (!step) { m.active = m.active.filter((r) => r !== rec); continue; }
      if (isStepComplete(ctx, step, rec)) {
        if (rec.head) completeHead(ctx, rec); else endStep(ctx, rec, 'complete');
        continue;
      }
      const reason = failReasonFor(ctx, step, rec);
      if (!reason) continue;
      endStep(ctx, rec, 'failed');
      if (rec.head) { ctx.services.game?.failMission?.(reason); return; }
    }
  }

  // ---------------------------------------------------------------- conditions
  function killAllDone(ctx, group) {
    const m = M(ctx);
    if (m.waves.some((w) => w.remaining > 0 && (!group || w.group === group))) return false;
    const spawnsLater = (a) => (a?.type === 'spawn' || a?.type === 'wave') && (!group || a.group === group);
    if (m.queues.some((q) => !q.done && hasPending(q, spawnsLater))) return false;
    return aliveCount(ctx, group || undefined) === 0;
  }

  function interactDone(ctx, id, fallback) {
    const m = M(ctx);
    if (m.interacted[id]) return true;
    const it = ctx.state.interactables?.find((i) => i.id === id);
    if (it) return !!it.done;
    if ((ctx.level?.interactables || []).some((d) => d.id === id)) return false;   // defined, not live yet
    warnOnce(`interact:${id}`, `missing interactable "${id}" in level ${ctx.level?.id ?? '?'} - condition skipped`);
    return fallback;
  }

  function flagMatches(m, c) {
    const want = c.value === undefined ? true : c.value;
    const cur = m.flags[c.flag];
    if (want === true) return !!cur;
    if (want === false) return !cur;
    return cur === want;
  }

  /** fallback = result for conditions that can never be evaluated (missing marker etc.). */
  function evalCond(ctx, c, rec, step, fallback) {
    const m = M(ctx);
    if (!c || typeof c !== 'object') return fallback;
    switch (c.type) {
      case 'reachMarker': {
        const mk = markerOf(ctx, c.marker ?? step?.marker);
        if (!mk) return fallback;
        const p = ctx.state.player.pos;
        return distXZ(p, mk) <= (c.radius ?? DEFAULT_REACH_RADIUS) && Math.abs((p.y || 0) - (mk.y || 0)) <= (c.yTolerance ?? REACH_Y_TOLERANCE);
      }
      case 'killAll': return killAllDone(ctx, c.group);
      case 'killCount': {
        const base = rec?.killBase || { total: 0, byGroup: {} };
        const n = c.group ? (m.kills.byGroup[c.group] || 0) - (base.byGroup[c.group] || 0) : m.kills.total - base.total;
        return n >= (c.count ?? 1);
      }
      case 'interact': return interactDone(ctx, c.id, fallback);
      case 'flag': return flagMatches(m, c);
      case 'timer':
      case 'survive': return (rec?.time ?? 0) + EPS >= (+c.seconds || 0);
      case 'dialogueDone': return !dialoguePending(m);
      case 'all': return (c.of || []).every((x) => evalCond(ctx, x, rec, step, fallback));
      case 'any': return (c.of || []).some((x) => evalCond(ctx, x, rec, step, fallback));
      default:
        warnOnce(`cond:${c.type}`, `unknown condition type "${c.type}"`);
        return fallback;
    }
  }

  // ---------------------------------------------------------------- lifecycle
  function begin(ctx) {
    const m = M(ctx);
    if (!ctx.mission || !m?.queues || m.started || halted(m)) return;
    m.started = true;
    const intro = enqueue(ctx, ctx.mission.intro, 'intro', null);
    startGroup(ctx, 0, intro ? intro.id : null);
    processQueues(ctx);
    checkFinish(ctx);
  }

  function checkFinish(ctx) {
    const m = M(ctx);
    if (!m.finishing || halted(m)) return;
    if (m.finishQueue != null && queueAlive(m, m.finishQueue)) return;
    m.finishing = false;
    ctx.services.game?.completeMission?.();
  }

  function teleportPlayer(ctx, mk) {
    const p = ctx.state.player;
    p.pos = { x: mk.x, y: mk.y || 0, z: mk.z };
    p.prevPos = { ...p.pos };
    if (p.vel) p.vel = { x: 0, y: 0, z: 0 };
  }

  const sys = {
    name: 'mission',
    runsInCutscene: true,

    init(ctx) {
      const { events } = ctx;
      events.on('mission:start', (e) => {
        if (ctx.mission && (!e?.missionId || e.missionId === ctx.mission.id)) begin(ctx);
      });
      events.on('enemy:killed', (e) => {
        const m = M(ctx);
        if (!m?.kills) return;
        m.kills.total++;
        if (e?.group) m.kills.byGroup[e.group] = (m.kills.byGroup[e.group] || 0) + 1;
      });
      events.on('interact:complete', (e) => {
        const m = M(ctx);
        if (m?.interacted && e?.id) m.interacted[e.id] = true;
      });

      ctx.services.mission = {
        /** Current mandatory StepDef (or null). */
        currentStep: () => {
          const m = M(ctx);
          const r = m?.active ? headRec(m) : null;
          return r ? stepsOf(ctx)[r.i] || null : null;
        },
        /** All active StepDefs (mandatory + optional side steps). */
        activeSteps: () => (M(ctx)?.active || []).map((r) => stepsOf(ctx)[r.i]).filter(Boolean),
        /** Debug: complete the current mandatory step and teleport to the next step's marker. */
        skipStep: () => {
          const m = M(ctx);
          if (!ctx.mission || !m?.active || halted(m)) return false;
          if (!m.started) begin(ctx);
          const rec = headRec(m);
          if (!rec) return false;
          completeHead(ctx, rec);
          processQueues(ctx);
          const next = headRec(m);
          const step = next && stepsOf(ctx)[next.i];
          const name = step && (step.marker !== undefined ? step.marker : impliedMarker(step));
          const mk = name ? markerOf(ctx, name) : null;
          if (mk) teleportPlayer(ctx, mk);
          checkFinish(ctx);
          return true;
        },
        /** Run an Action list now (its own queue; immediate actions happen synchronously). */
        runActions: (list) => {
          const m = M(ctx);
          if (!m?.queues) return null;
          const q = enqueue(ctx, list, 'run', null);
          if (!halted(m)) processQueues(ctx);
          return q ? q.id : null;
        },
        isDialoguePlaying: () => {
          const m = M(ctx);
          return !!m?.queues && dialoguePending(m);
        },
        getFlag: (flag) => M(ctx)?.flags?.[flag],
        setFlag: (flag, value = true) => { const m = M(ctx); if (m?.flags) m.flags[flag] = value; },
      };
    },

    onMissionLoad(ctx) {
      warned.clear();
      const m = Object.assign(M(ctx) || (ctx.state.mission = {}), createMissionRuntime());
      ctx.state.objectives = [];
      return m;
    },

    onCheckpointRestore(ctx) {
      const m = M(ctx);
      if (!m?.queues) return;
      // The HUD/audio lost the line that was playing: say it again from the top.
      for (const q of m.queues) {
        if (q.done || !q.dlg || q.dlg.line < 0) continue;
        const L = q.dlg.lines[q.dlg.line];
        q.dlg.until = m.clock + L.duration;
        emitLine(ctx, L);
      }
      if (m.music) ctx.events.emit('music', { mood: m.music });
    },

    update(ctx, dt) {
      const m = M(ctx);
      if (!ctx.mission || !m?.queues || halted(m)) return;
      if (!m.started) { begin(ctx); if (halted(m)) return; }   // e.g. restored to the pre-start checkpoint
      m.clock += dt;
      const playing = ctx.state.mode === 'playing';
      for (const r of m.active) { r.time += dt; if (playing) r.playTime += dt; }
      const head = headRec(m);
      m.stepTime = head ? head.time : m.stepTime + dt;
      updateWaves(ctx);
      processQueues(ctx);
      if (halted(m)) return;
      evaluateSteps(ctx);
      if (halted(m)) return;
      processQueues(ctx);
      if (halted(m)) return;
      refreshObjectiveTimers(ctx);
      checkFinish(ctx);
    },
  };
  return sys;
}

/**
 * Static check of a MissionDef against its LevelDef. Returns a list of human-readable
 * problems (empty = fine). `characters` (optional) = CAMPAIGN.characters for speaker ids.
 */
export function validateMission(mission, level, { characters } = {}) {
  const problems = [];
  const id = mission?.id ?? '?';
  const markers = level?.markers || {};
  const interactables = new Set((level?.interactables || []).map((i) => i.id));
  const hasGroup = (g) => Object.keys(markers).some((k) => k.startsWith(`sp_${g}_`));
  const flagsSet = new Set();
  const flagsRead = [];
  const say = (where, msg) => problems.push(`${id} ${where}: ${msg}`);

  const checkAction = (a, where) => {
    if (!a || !ACTION_TYPES.includes(a.type)) return say(where, `unknown action type "${a?.type}"`);
    switch (a.type) {
      case 'dialogue': {
        const lines = Array.isArray(a.lines) ? a.lines : [];
        if (!lines.length) say(where, 'dialogue without lines');
        lines.forEach((l, k) => {
          if (!l?.text) say(`${where}.lines[${k}]`, 'line without text');
          if (characters && l?.speaker && !characters[l.speaker]) say(`${where}.lines[${k}]`, `unknown speaker "${l.speaker}"`);
        });
        if (a.channel && !['radio', 'local', 'cinematic'].includes(a.channel)) say(where, `bad channel "${a.channel}"`);
        break;
      }
      case 'wait': if (!(a.seconds >= 0)) say(where, 'wait without seconds'); break;
      case 'spawn': case 'wave':
        if (!hasGroup(a.group)) say(where, `no spawn markers for group "${a.group}"`);
        if (a.type === 'wave' && !(a.interval > 0)) say(where, 'wave without interval');
        break;
      case 'explosion': if (!markers[a.marker]) say(where, `missing marker "${a.marker}"`); break;
      case 'cinematic': if (a.marker && !markers[a.marker]) say(where, `missing marker "${a.marker}"`); break;
      case 'enableInteract': if (!interactables.has(a.id)) say(where, `missing interactable "${a.id}"`); break;
      case 'setFlag': if (!a.flag) say(where, 'setFlag without flag'); else flagsSet.add(a.flag); break;
      case 'giveWeapon': if (!a.weapon) say(where, 'giveWeapon without weapon'); break;
      default: break;
    }
  };
  const checkList = (list, where) => {
    if (list == null) return;
    if (!Array.isArray(list)) return say(where, 'action list is not an array');
    list.forEach((a, k) => checkAction(a, `${where}[${k}]`));
  };
  const checkCond = (c, where, step) => {
    if (!c || !CONDITION_TYPES.includes(c.type)) return say(where, `unknown condition type "${c?.type}"`);
    switch (c.type) {
      case 'reachMarker': { const n = c.marker ?? step?.marker; if (!markers[n]) say(where, `missing marker "${n}"`); break; }
      case 'interact': if (!interactables.has(c.id)) say(where, `missing interactable "${c.id}"`); break;
      case 'killAll': case 'killCount': if (c.group && !hasGroup(c.group)) say(where, `no spawn markers for group "${c.group}"`); break;
      case 'timer': case 'survive': if (!(c.seconds > 0)) say(where, `${c.type} without seconds`); break;
      case 'flag': if (!c.flag) say(where, 'flag condition without flag'); else flagsRead.push([c.flag, where]); break;
      case 'all': case 'any':
        if (!Array.isArray(c.of) || !c.of.length) say(where, `${c.type} without "of"`);
        (c.of || []).forEach((x, k) => checkCond(x, `${where}.of[${k}]`, step));
        break;
      default: break;
    }
  };

  checkList(mission?.intro, 'intro');
  const ids = new Set();
  (mission?.steps || []).forEach((s, i) => {
    const w = `steps[${i}](${s?.id})`;
    if (!s?.id) say(w, 'step without id');
    else if (ids.has(s.id)) say(w, `duplicate step id "${s.id}"`);
    ids.add(s?.id);
    if (s?.marker && !markers[s.marker]) say(w, `missing marker "${s.marker}"`);
    checkList(s?.onStart, `${w}.onStart`);
    checkList(s?.onComplete, `${w}.onComplete`);
    checkList(s?.onFail, `${w}.onFail`);
    if (s?.complete) checkCond(s.complete, `${w}.complete`, s);
    if (s?.failIf) checkCond(s.failIf, `${w}.failIf`, s);
  });
  // warning only: flags may also be set from code via services.mission.setFlag / runActions
  for (const [flag, where] of flagsRead) if (!flagsSet.has(flag)) say(where, `warning: flag "${flag}" is never set by a setFlag action`);
  return problems;
}
