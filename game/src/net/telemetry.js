// Telemetry & gameplay analytics (agent B3). SIM system: headless-safe, no DOM,
// no Math.random, never mutates ctx.state. It listens to the event bus, keeps a
// bounded in-memory ring buffer of analytics events plus per-step aggregates, and
// batches them to ctx.services.backend?.telemetry?.(events) every 30 s of mission
// time and when a mission ends. Exposes ctx.services.telemetry:
//   track(type, data)  record a custom analytics event
//   flush()            send pending events to the backend (no-op offline) -> count sent
//   exportTrace()      JSON-safe trace {meta, events, steps, deaths, summary}
//   summary()          per-mission aggregates (also inside exportTrace)
//   steps()            step records [{index, id, start, end, duration, damage, shots, hits, kills, deaths, outcome}]
//   clear()            drop everything (tests)

export const TELEMETRY_VERSION = 1;
export const TELEMETRY_DEFAULTS = {
  maxEvents: 4000,      // ring buffer of recorded events
  maxPending: 1000,     // events waiting for flush (oldest dropped when offline for long)
  maxSteps: 400,        // step records kept
  flushEvery: 30,       // seconds of mission time between automatic flushes
  fpsEvery: 5,          // seconds between fps samples (browser only)
};

const r2 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : 0);
const r1 = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : 0);
const posOf = (p) => (p ? { x: r1(p.x), y: r1(p.y), z: r1(p.z) } : null);

export function createTelemetrySystem(opts = {}) {
  const cfg = { ...TELEMETRY_DEFAULTS, ...opts };
  let ctx = null;
  let events = [];       // ring buffer
  let pending = [];      // not yet flushed
  let stepRecords = [];
  let deaths = [];
  let dropped = 0;
  let seq = 0;
  let sessionId = null;
  let cur = null;        // current step accumulator
  let lastDamage = null; // {source, amount, tick}
  let lastFlushT = 0, lastFpsT = 0;
  let missionMeta = null;
  let flushing = false;
  let sent = 0;

  const st = () => ctx?.state;
  const missionTime = () => st()?.time?.missionTime ?? 0;
  const stepIndex = () => st()?.mission?.stepIndex ?? 0;

  function stepDef(i) { return ctx?.mission?.steps?.[i] || null; }

  function record(type, data = {}) {
    const s = st();
    const ev = {
      seq: seq++, type,
      tick: s?.time?.tick ?? 0,
      t: r2(missionTime()),
      mission: s?.missionId ?? null,
      step: stepIndex(),
      ...data,
    };
    events.push(ev);
    if (events.length > cfg.maxEvents) { events.shift(); dropped++; }
    pending.push(ev);
    if (pending.length > cfg.maxPending) pending.shift();
    return ev;
  }

  function openStep(i) {
    const def = stepDef(i);
    cur = { index: i, id: def?.id ?? `step${i}`, objective: def?.objective ?? null, start: r2(missionTime()), end: null, duration: null, damage: 0, shots: 0, hits: 0, kills: 0, deaths: 0, interactions: 0, pickups: 0, restores: 0, outcome: 'active' };
    record('step_start', { index: i, id: cur.id });
  }

  function closeStep(outcome) {
    if (!cur) return;
    cur.end = r2(missionTime());
    cur.duration = r2(cur.end - cur.start);
    cur.damage = r1(cur.damage);
    cur.outcome = outcome;
    stepRecords.push(cur);
    if (stepRecords.length > cfg.maxSteps) stepRecords.shift();
    record(outcome === 'complete' ? 'step_complete' : 'step_end', { index: cur.index, id: cur.id, duration: cur.duration, damage: cur.damage, shots: cur.shots, hits: cur.hits, kills: cur.kills, deaths: cur.deaths, outcome });
    cur = null;
  }

  /** Detect step changes by polling state (robust to any mission-director implementation). */
  function syncStep() {
    const s = st(); if (!s || !missionMeta) return;
    const i = stepIndex();
    if (!cur) { openStep(i); return; }
    if (i !== cur.index) {
      closeStep(i > cur.index ? 'complete' : 'rewound');
      openStep(i);
    }
  }

  function flush() {
    const batch = pending;
    if (!batch.length) return 0;
    const sink = ctx?.services?.backend?.telemetry;
    if (typeof sink !== 'function' || flushing) return 0;
    pending = [];
    const meta = { session: sessionId, version: TELEMETRY_VERSION };
    try {
      flushing = true;
      const res = sink(batch.map((e) => ({ ...e, session: meta.session })));
      if (res && typeof res.then === 'function') {
        res.then(() => { flushing = false; }, () => { flushing = false; requeue(batch); });
      } else flushing = false;
    } catch {
      flushing = false; requeue(batch); return 0;
    }
    sent += batch.length;
    return batch.length;
  }
  function requeue(batch) {
    pending = batch.concat(pending);
    if (pending.length > cfg.maxPending) pending.splice(0, pending.length - cfg.maxPending);
  }

  function summary() {
    const s = st();
    const counts = {};
    for (const e of events) counts[e.type] = (counts[e.type] || 0) + 1;
    return {
      mission: missionMeta?.missionId ?? s?.missionId ?? null,
      outcome: missionMeta?.outcome ?? null,
      time: r2(missionTime()),
      stepsCompleted: stepRecords.filter((r) => r.outcome === 'complete').length,
      deaths: deaths.length,
      shots: s?.stats?.shotsFired ?? 0,
      hits: s?.stats?.shotsHit ?? 0,
      kills: s?.stats?.kills ?? 0,
      damageTaken: r1(s?.stats?.damageTaken ?? 0),
      counts,
      buffered: events.length,
      pending: pending.length,
      dropped, sent,
    };
  }

  function exportTrace() {
    const s = st();
    return JSON.parse(JSON.stringify({
      meta: { version: TELEMETRY_VERSION, session: sessionId, seed: s?.seed ?? null, mission: s?.missionId ?? null, level: s?.levelId ?? null, difficulty: s?.settings?.difficulty ?? null, headless: !!ctx?.headless },
      events,
      steps: cur ? [...stepRecords, { ...cur, outcome: 'active', duration: r2(missionTime() - cur.start) }] : stepRecords,
      deaths,
      summary: summary(),
    }));
  }

  function clear() {
    events = []; pending = []; stepRecords = []; deaths = []; dropped = 0; cur = null; lastDamage = null; missionMeta = null;
  }

  const sys = {
    name: 'telemetry',
    runsInCutscene: true,
    init(c) {
      ctx = c;
      const s = c.state;
      sessionId = (!c.headless && globalThis.crypto?.randomUUID) ? globalThis.crypto.randomUUID() : `seed-${s?.seed ?? 0}`;
      c.services.telemetry = {
        track: (type, data) => record(String(type), data && typeof data === 'object' ? data : { value: data }),
        flush, exportTrace, summary, clear,
        steps: () => exportTrace().steps,
        get buffered() { return events.length; },
        get pending() { return pending.length; },
      };
      const on = (type, fn) => c.events?.on?.(type, (p) => { try { fn(p || {}); } catch { /* telemetry must never break the game */ } });

      on('mission:loaded', (p) => {
        cur = null; deaths = []; stepRecords = []; lastDamage = null; lastFlushT = 0; lastFpsT = 0;
        missionMeta = { missionId: p.missionId, outcome: null };
      });
      on('mission:start', (p) => {
        missionMeta = missionMeta || { missionId: p.missionId, outcome: null };
        record('mission_start', { missionId: p.missionId, level: st()?.levelId, difficulty: st()?.settings?.difficulty ?? null });
        syncStep();
      });
      on('mission:complete', (p) => {
        syncStep();
        closeStep('complete');
        if (missionMeta) missionMeta.outcome = 'complete';
        const s = st();
        record('mission_complete', { missionId: p.missionId, time: r2(s?.time?.missionTime), kills: s?.stats?.kills ?? 0, deaths: s?.stats?.deaths ?? 0, accuracy: r2(s?.stats?.shotsFired ? s.stats.shotsHit / s.stats.shotsFired : 0) });
        flush();
      });
      on('mission:failed', (p) => {
        if (missionMeta) missionMeta.outcome = 'failed';
        record('mission_fail', { missionId: p.missionId, reason: p.reason ?? null, pos: posOf(st()?.player?.pos) });
        flush();
      });
      on('player:damaged', (p) => {
        const amt = Number(p.amount) || 0;
        if (cur) cur.damage += amt;
        lastDamage = { source: p.source ?? null, amount: amt, tick: st()?.time?.tick ?? 0 };
      });
      on('player:died', () => {
        const s = st();
        const recent = lastDamage && (s?.time?.tick ?? 0) - lastDamage.tick < 600;
        const d = { pos: posOf(s?.player?.pos), cause: recent ? (lastDamage.source ?? 'unknown') : 'unknown', step: stepIndex(), t: r2(missionTime()) };
        deaths.push(d);
        if (deaths.length > 200) deaths.shift();
        if (cur) cur.deaths++;
        record('death', { pos: d.pos, cause: d.cause });
      });
      on('weapon:fired', (p) => { if (p.shooter === 'player' && cur) cur.shots++; });
      on('hit', (p) => { if (p.attackerId === 'player' && (p.targetType === 'enemy') && cur) cur.hits++; });
      on('enemy:killed', (p) => { if (cur) cur.kills++; if (p.by === 'player' && p.headshot) record('headshot_kill', { enemy: p.type, weapon: p.weaponId ?? null }); });
      on('interact:complete', (p) => { if (cur) cur.interactions++; record('interact', { id: p.id, kind: p.kind, pos: posOf(st()?.player?.pos) }); });
      on('pickup', (p) => { if (cur) cur.pickups++; record('pickup', { kind: p.kind, amount: p.amount ?? null, weaponId: p.weaponId ?? null }); });
      on('checkpoint:saved', (p) => record('checkpoint', { id: p.id ?? null }));
      on('checkpoint:restored', () => {
        if (cur) cur.restores++;
        record('checkpoint_restored', { pos: posOf(st()?.player?.pos) });
      });
      on('grenade:thrown', (p) => { if (p.owner === 'player') record('grenade', { kind: p.type }); });
      on('achievement:unlocked', (p) => record('achievement', { id: p.id }));
    },
    onMissionLoad() { /* reset handled on mission:loaded (emitted after onMissionLoad) */ },
    onCheckpointRestore() {
      // State was replaced: stepIndex may have moved back. Re-sync without crediting a completion.
      const i = stepIndex();
      if (cur && i !== cur.index) { closeStep('rewound'); openStep(i); }
    },
    update(c) {
      ctx = c;
      syncStep();
      const t = missionTime();
      if (t - lastFlushT >= cfg.flushEvery) { lastFlushT = t; flush(); }
      if (!c.headless && c.loop?.stats && t - lastFpsT >= cfg.fpsEvery) {
        lastFpsT = t;
        const ls = c.loop.stats;
        record('fps', { fps: ls.fps ?? 0, frameMs: r1(ls.frameMs), updateMs: r2(ls.updateMs), renderMs: r2(ls.renderMs), dropped: ls.droppedTicks ?? 0 });
      }
    },
  };
  return sys;
}
