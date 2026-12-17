// Net system (B2): registers ctx.services.backend and ctx.services.achievements.
// Sim-safe: no DOM at import time; network only when !ctx.headless and a backend
// URL is configured (?backend=http://host:port or localStorage['bm:backend']).
// Nothing in here throws into the game loop.
import { createBackendClient, createMemoryStorage, defaultStorage } from './backend.js';
import { createAchievementTracker } from './achievements.js';

const RETRY_INTERVAL_MS = 30000;

/** Merge a remote progress blob into local progress. Only ever moves forward. */
export function mergeProgress(local, remote) {
  const out = { unlocked: 1, completed: {}, ...(local && typeof local === 'object' ? local : {}) };
  out.completed = { ...(out.completed || {}) };
  try {
    if (!remote || typeof remote !== 'object') return out;
    if (typeof remote.unlocked === 'number' && Number.isFinite(remote.unlocked)) out.unlocked = Math.max(out.unlocked || 1, remote.unlocked);
    for (const [id, r] of Object.entries(remote.completed || {})) {
      if (!r || typeof r !== 'object') continue;
      const l = out.completed[id];
      if (!l) { out.completed[id] = { ...r }; continue; }
      const faster = typeof r.time === 'number' && (typeof l.time !== 'number' || r.time < l.time);
      if (faster) out.completed[id] = { ...l, ...r };
    }
  } catch {}
  return out;
}

/**
 * @param {object} [opts]
 * @param {string|null} [opts.baseUrl]  force a server (else discovered)
 * @param {Function} [opts.fetchImpl]
 * @param {object} [opts.storage]       Storage-alike (default: localStorage in browser, memory headless)
 * @param {number} [opts.timeoutMs]
 * @param {boolean} [opts.autoStart=true] ping/profile/drain in the background at init
 */
export function createNetSystem(opts = {}) {
  let client = null;
  let tracker = null;
  let retryTimer = null;
  let windowOff = null;
  let startedMissionDifficulty = null;

  function difficultyOf(ctx) {
    try {
      return String(startedMissionDifficulty || ctx.services?.settings?.get?.('difficulty') || ctx.state?.settings?.difficulty || 'regular');
    } catch { return 'regular'; }
  }

  function cloudPayload(ctx) {
    const s = ctx.state || {};
    return {
      version: 1,
      progress: s.progress || null,
      settings: s.settings || null,
      achievements: tracker?.exportState?.() ?? null,
      callsign: client?.callsign ?? null,
      savedAt: Date.now(),
    };
  }

  function buildRun(ctx, payload) {
    const st = payload?.stats || ctx.state?.stats || {};
    let hash = null;
    try { hash = ctx.game?.hash?.() ?? null; } catch {}
    const time = typeof st.missionTime === 'number' ? st.missionTime : (ctx.state?.time?.missionTime || 0);
    return {
      missionId: payload?.missionId || ctx.mission?.id || ctx.state?.missionId,
      difficulty: difficultyOf(ctx),
      time: Math.round(time * 1000) / 1000,
      kills: st.kills || 0,
      headshots: st.headshots || 0,
      accuracy: st.shotsFired ? Math.round((st.shotsHit / st.shotsFired) * 1000) / 1000 : 0,
      deaths: st.deaths || 0,
      hash,
    };
  }

  /** Pull the cloud save and merge it forward into local progress + achievements. */
  async function syncCloud(ctx) {
    try {
      const remote = await client.loadCloud();
      if (!remote || typeof remote !== 'object') return false;
      if (remote.progress && ctx.state) {
        const merged = mergeProgress(ctx.state.progress, remote.progress);
        ctx.state.progress = Object.assign(ctx.state.progress || {}, merged);
      }
      if (remote.achievements) { tracker.importState(remote.achievements); tracker.reconcile(); }
      return true;
    } catch { return false; }
  }

  function startBackground(ctx) {
    if (!client.configured || ctx.headless) return;
    const kick = () => { client.start().then((ok) => { if (ok) syncCloud(ctx); }).catch(() => {}); };
    kick();
    try {
      retryTimer = setInterval(() => {
        try { if (!client.online) client.ping().catch(() => {}); else if (client.queueLength()) client.flush().catch(() => {}); } catch {}
      }, RETRY_INTERVAL_MS);
      retryTimer?.unref?.();
    } catch {}
    try {
      const w = globalThis.window;
      if (w?.addEventListener) {
        const onOnline = () => kick();
        const onOffline = () => client.markOffline();
        w.addEventListener('online', onOnline);
        w.addEventListener('offline', onOffline);
        windowOff = () => { w.removeEventListener('online', onOnline); w.removeEventListener('offline', onOffline); };
      }
    } catch {}
  }

  return {
    name: 'net',

    init(ctx) {
      const headless = !!ctx.headless;
      const storage = opts.storage || (headless ? createMemoryStorage() : defaultStorage());
      const clientOpts = { storage, events: ctx.events, timeoutMs: opts.timeoutMs };
      if (headless) clientOpts.baseUrl = null;                    // never touch the network headless
      else if ('baseUrl' in opts) clientOpts.baseUrl = opts.baseUrl;
      if (opts.fetchImpl) clientOpts.fetchImpl = opts.fetchImpl;
      if (opts.sleep) clientOpts.sleep = opts.sleep;
      if (opts.retries != null) clientOpts.retries = opts.retries;
      client = createBackendClient(clientOpts);

      tracker = createAchievementTracker({ events: ctx.events, storage, campaign: ctx.campaign, getState: () => ctx.state, getDifficulty: () => difficultyOf(ctx) });
      tracker.attach(ctx.events);
      tracker.reconcile();

      ctx.services.backend = {
        get online() { return client.online; },
        get configured() { return client.configured; },
        get baseUrl() { return client.baseUrl; },
        get callsign() { return client.callsign; },
        setCallsign: (v) => client.setCallsign(v),
        submitRun: (run) => client.submitRun(run),
        getLeaderboard: (missionId, difficulty) => client.getLeaderboard(missionId, difficulty),
        leaderboard: (missionId, difficulty) => client.leaderboard(missionId, difficulty),
        personalBests: (missionId, difficulty) => client.personalBests(missionId, difficulty),
        saveCloud: (data) => client.saveCloud(data ?? cloudPayload(ctx)),
        loadCloud: () => client.loadCloud(),
        syncCloud: () => syncCloud(ctx),
        telemetry: (evs) => client.telemetry(evs),
        getStats: (missionId) => client.getStats(missionId),
        flush: () => client.flush(),
        queueLength: () => client.queueLength(),
        lastRun: null,
      };

      ctx.services.achievements = {
        list: () => { try { return tracker.list(); } catch { return []; } },
        unlocked: () => { try { return tracker.unlocked(); } catch { return []; } },
        get: (id) => { try { return tracker.get(id); } catch { return null; } },
        progress: (id) => { try { return tracker.progress(id); } catch { return null; } },
        total: tracker.total,
        /** test/debug hook: feed a synthetic event */
        handle: (type, payload) => tracker.handle(type, payload),
      };

      ctx.events?.on?.('mission:start', () => { startedMissionDifficulty = null; try { startedMissionDifficulty = difficultyOf(ctx); } catch {} });

      ctx.events?.on?.('mission:complete', (payload) => {
        try {
          const run = buildRun(ctx, payload);
          startedMissionDifficulty = null;
          ctx.services.backend.lastRun = { ...run, result: null };
          client.submitRun(run).then((res) => {
            if (ctx.services.backend.lastRun) ctx.services.backend.lastRun.result = res;
            try { ctx.events?.emit?.('backend:run', { run, result: res }); } catch {}
          }).catch(() => {});
          client.saveCloud(cloudPayload(ctx)).catch(() => {});
        } catch {}
      });

      if (opts.autoStart !== false) startBackground(ctx);
    },

    onMissionLoad() { startedMissionDifficulty = null; },

    dispose() {
      try { if (retryTimer) clearInterval(retryTimer); } catch {}
      retryTimer = null;
      try { windowOff?.(); } catch {}
      try { tracker?.detach(); } catch {}
    },
  };
}
