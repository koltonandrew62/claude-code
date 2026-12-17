// Achievements (B2). Pure, headless-safe: tracks progress from game events,
// persists counters through a Storage-alike, and emits 'achievement:unlocked'.
// Nothing here touches the DOM or the simulation state; it only reads ctx.state.

export const ACHIEVEMENT_STORAGE_KEY = 'bm:achievements';

const MISSIONS = [
  ['m01_silent_tide', 'Silent Tide', 'Slack Water', 'Complete Silent Tide. Port Varna-Kel never heard the boat.'],
  ['m02_ash_market', 'Ash Market', 'Burnt Ledger', 'Complete Ash Market. The stalls burn; the names survive.'],
  ['m03_glass_desert', 'Glass Desert', 'Through the Storm', 'Complete Glass Desert. Walk out of Saba Fields with the sand at your back.'],
  ['m04_sandglass', 'Sandglass', 'Last Grain', 'Complete Sandglass. The clock ran out on someone else.'],
  ['m05_white_static', 'White Static', 'Clear Channel', 'Complete White Static. Kharzan Pass stops listening.'],
  ['m06_iron_ladder', 'Iron Ladder', 'Top Rung', 'Complete Iron Ladder. Every rung, in the dark, in the snow.'],
  ['m07_riptide', 'Riptide', 'Undertow', 'Complete Riptide. Back to the harbor, against the current.'],
  ['m08_embers', 'Embers', 'Banked Fire', 'Complete Embers. Qasr Ilan burns low and you walk out of it.'],
  ['m09_neon_rain', 'Neon Rain', 'Wet Signal', 'Complete Neon Rain. Novagrad, washed down to the wiring.'],
  ['m10_glass_tower', 'Glass Tower', 'Floor by Floor', 'Complete Glass Tower. Forty storeys of bad news, delivered.'],
  ['m11_dawn_fence', 'Dawn Fence', 'First Light', 'Complete Dawn Fence. Through the wire before the sun clears the ridge.'],
  ['m12_black_meridian', 'Black Meridian', 'Line Cut', 'Complete Black Meridian. Sault runs out of map.'],
];

export const MISSION_IDS = MISSIONS.map((m) => m[0]);

/**
 * Definitions. `target` marks counter achievements (shown with a progress bar).
 * category: 'campaign' | 'combat' | 'mastery'
 */
export const ACHIEVEMENTS = Object.freeze([
  ...MISSIONS.map(([missionId, missionTitle, title, description], i) => ({
    id: `complete_${missionId}`, title, description, category: 'campaign', missionId, missionTitle, order: i + 1,
  })),
  { id: 'campaign_complete', title: 'End of the Line', description: 'Finish every mission in the campaign.', category: 'campaign', target: MISSIONS.length },
  { id: 'campaign_veteran', title: 'Hard Service', description: 'Complete all twelve missions on Veteran.', category: 'campaign', target: MISSIONS.length },
  { id: 'no_death_mission', title: 'Clean Sheet', description: 'Complete a mission without going down once.', category: 'mastery' },
  { id: 'no_damage_mission', title: 'Not a Scratch', description: 'Complete a mission without taking a single hit.', category: 'mastery' },
  { id: 'accuracy_90', title: 'Every Round Counts', description: 'Finish a mission with 90% accuracy or better (10+ shots).', category: 'mastery' },
  { id: 'codex_complete', title: 'Full Dossier', description: 'Unlock every codex entry.', category: 'mastery' },
  { id: 'kills_100', title: 'Hundred Count', description: 'Neutralize 100 hostiles.', category: 'combat', target: 100 },
  { id: 'kills_500', title: 'Long War', description: 'Neutralize 500 hostiles.', category: 'combat', target: 500 },
  { id: 'headshots_50', title: 'Cold Bore', description: 'Land 50 headshot kills.', category: 'combat', target: 50 },
  { id: 'melee_10', title: 'Arm\'s Length', description: 'Take down 10 hostiles in melee.', category: 'combat', target: 10 },
  { id: 'grenade_triple', title: 'Three for One', description: 'Kill three hostiles with a single frag grenade.', category: 'combat' },
  { id: 'barrel_kill', title: 'Volatile Cargo', description: 'Kill a hostile with an explosive barrel.', category: 'combat' },
  { id: 'long_shot', title: 'Sparrow\'s Eye', description: 'Drop a hostile from more than 100 metres.', category: 'combat' },
]);

const DEF_BY_ID = new Map(ACHIEVEMENTS.map((a) => [a.id, a]));

// Tuning
const ACCURACY_MIN_SHOTS = 10;
const LONG_SHOT_METRES = 100;
const BLAST_WINDOW_TICKS = 6;     // kills from one explosion land within a few ticks
const MELEE_WINDOW_TICKS = 3;     // kill credited to melee if a melee hit just landed
const BARREL_WINDOW_TICKS = 4;

const isFrag = (w) => /frag|grenade/i.test(String(w || ''));
const isBarrel = (w) => /barrel/i.test(String(w || ''));
const isMeleeWeapon = (w) => /melee|knife|bayonet/i.test(String(w || ''));
const isExplosive = (w) => isFrag(w) || isBarrel(w) || /explos|blast|c4|charge/i.test(String(w || ''));

/** Kill credited to the player? Enemies use their own ids as attacker. */
export function isPlayerKill(p) {
  const by = p?.by;
  if (by == null || by === '') return true;
  return /player|adair/i.test(String(by));
}

function freshData() {
  return {
    v: 1,
    unlocked: {},                         // id -> timestamp (ms)
    counters: { kills: 0, headshots: 0, melee: 0 },
    completed: [],                        // mission ids
    veteran: [],                          // mission ids completed on veteran
    codex: [],                            // codex entry ids seen (via event)
  };
}

function sanitize(d) {
  const f = freshData();
  if (!d || typeof d !== 'object') return f;
  const arr = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  const n = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
  if (d.unlocked && typeof d.unlocked === 'object') {
    for (const [k, v] of Object.entries(d.unlocked)) if (DEF_BY_ID.has(k)) f.unlocked[k] = typeof v === 'number' ? v : 0;
  }
  const c = d.counters || {};
  f.counters = { kills: n(c.kills), headshots: n(c.headshots), melee: n(c.melee) };
  f.completed = arr(d.completed);
  f.veteran = arr(d.veteran);
  f.codex = arr(d.codex);
  return f;
}

/**
 * @param {object} opts
 * @param {object} [opts.events]    EventBus to listen to and emit on
 * @param {object} [opts.storage]   Storage-alike (getItem/setItem); omit for in-memory
 * @param {object} [opts.campaign]  CAMPAIGN (missions + codex)
 * @param {Function} [opts.getState] () => ctx.state (difficulty, player position, tick, progress)
 * @param {Function} [opts.getDifficulty] () => difficulty the mission was started on
 * @param {Function} [opts.now]     () => ms timestamp
 */
export function createAchievementTracker(opts = {}) {
  const { events = null, storage = null, campaign = null } = opts;
  const getState = typeof opts.getState === 'function' ? opts.getState : () => null;
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  let data = freshData();
  let localTick = 0;
  const offs = [];

  // transient (not persisted): per-explosion kill grouping, recent melee/barrel
  let blast = { tick: -1e9, frags: 0 };
  let lastMeleeHitTick = -1e9;
  let lastBarrelTick = -1e9;

  function load() {
    try {
      const raw = storage?.getItem?.(ACHIEVEMENT_STORAGE_KEY);
      if (raw) data = sanitize(JSON.parse(raw));
    } catch { data = freshData(); }
  }
  function save() {
    try { storage?.setItem?.(ACHIEVEMENT_STORAGE_KEY, JSON.stringify(data)); } catch {}
  }

  const tick = () => {
    try {
      const t = getState()?.time?.tick;
      return typeof t === 'number' ? t : localTick;
    } catch { return localTick; }
  };

  const missionIds = () => {
    const ids = campaign?.missions?.map?.((m) => m.id).filter(Boolean);
    return ids?.length ? ids : MISSION_IDS;
  };

  function completedSet() {
    const set = new Set(data.completed);
    try { for (const k of Object.keys(getState()?.progress?.completed || {})) set.add(k); } catch {}
    return set;
  }

  function codexStatus() {
    const entries = Array.isArray(campaign?.codex) ? campaign.codex.filter((e) => e && e.id) : [];
    if (!entries.length) return { have: 0, total: 0 };
    const done = completedSet();
    const seen = new Set(data.codex);
    let have = 0;
    for (const e of entries) if (seen.has(e.id) || !e.unlockAfter || done.has(e.unlockAfter)) have++;
    return { have, total: entries.length };
  }

  /** Current {value, target} for counter achievements, or null. */
  function progressOf(id) {
    switch (id) {
      case 'kills_100': return { value: data.counters.kills, target: 100 };
      case 'kills_500': return { value: data.counters.kills, target: 500 };
      case 'headshots_50': return { value: data.counters.headshots, target: 50 };
      case 'melee_10': return { value: data.counters.melee, target: 10 };
      case 'campaign_complete': {
        const ids = missionIds(); const done = completedSet();
        return { value: ids.filter((m) => done.has(m)).length, target: ids.length };
      }
      case 'campaign_veteran': {
        const ids = missionIds(); const vet = new Set(data.veteran);
        return { value: ids.filter((m) => vet.has(m)).length, target: ids.length };
      }
      case 'codex_complete': {
        const { have, total } = codexStatus();
        return total ? { value: have, target: total } : null;
      }
      default: return null;
    }
  }

  function unlock(id, { silent = false } = {}) {
    const def = DEF_BY_ID.get(id);
    if (!def || data.unlocked[id] != null) return false;
    data.unlocked[id] = now();
    save();
    if (!silent) { try { events?.emit?.('achievement:unlocked', { id, title: def.title }); } catch {} }
    return true;
  }

  /** Unlock every counter/derived achievement whose target is now met. */
  function checkThresholds(o) {
    for (const id of ['kills_100', 'kills_500', 'headshots_50', 'melee_10', 'campaign_complete', 'campaign_veteran', 'codex_complete']) {
      if (data.unlocked[id] != null) continue;
      const p = progressOf(id);
      if (p && p.target > 0 && p.value >= p.target) unlock(id, o);
    }
  }

  function difficulty() {
    try {
      if (typeof opts.getDifficulty === 'function') return String(opts.getDifficulty() || 'regular');
      return String(getState()?.settings?.difficulty || 'regular');
    } catch { return 'regular'; }
  }

  // event handlers -----------------------------------------------------------
  function onKill(p = {}) {
    if (!isPlayerKill(p)) return;
    const t = tick();
    const w = p.weaponId;
    data.counters.kills++;
    if (p.headshot) data.counters.headshots++;

    const barrel = isBarrel(w) || isBarrel(p.by) || (t - lastBarrelTick <= BARREL_WINDOW_TICKS && !isFrag(w) && (w == null || isExplosive(w)));
    if (barrel) unlock('barrel_kill');

    if (isFrag(w) && !barrel) {
      if (t - blast.tick > BLAST_WINDOW_TICKS) blast = { tick: t, frags: 0 };
      blast.frags++;
      if (blast.frags >= 3) unlock('grenade_triple');
    }

    if (isMeleeWeapon(w) || (!isExplosive(w) && t - lastMeleeHitTick <= MELEE_WINDOW_TICKS)) data.counters.melee++;

    if (!isExplosive(w) && !isMeleeWeapon(w)) {
      try {
        const a = getState()?.player?.pos; const b = p.position;
        if (a && b) {
          const d = Math.hypot((a.x || 0) - (b.x || 0), (a.y || 0) - (b.y || 0), (a.z || 0) - (b.z || 0));
          if (d > LONG_SHOT_METRES) unlock('long_shot');
        }
      } catch {}
    }
    save();
    checkThresholds();
  }

  function onMissionComplete(p = {}) {
    const id = p.missionId;
    if (!id) return;
    const s = p.stats || {};
    if (!data.completed.includes(id)) data.completed.push(id);
    if (difficulty() === 'veteran' && !data.veteran.includes(id)) data.veteran.push(id);
    save();
    unlock(`complete_${id}`);
    if ((s.deaths ?? 0) === 0) unlock('no_death_mission');
    if (s.damageTaken === 0) unlock('no_damage_mission');
    const fired = s.shotsFired || 0;
    if (fired >= ACCURACY_MIN_SHOTS && (s.shotsHit || 0) / fired >= 0.9) unlock('accuracy_90');
    checkThresholds();
  }

  const handlers = {
    'enemy:killed': onKill,
    'weapon:melee': (p) => { if (p?.hit) lastMeleeHitTick = tick(); },
    'explosion': (p) => { if (isBarrel(p?.source)) lastBarrelTick = tick(); },
    'mission:complete': onMissionComplete,
    'codex:unlocked': (p) => {
      if (p?.id && !data.codex.includes(p.id)) { data.codex.push(p.id); save(); }
      checkThresholds();
    },
  };

  /** Feed an event by hand (tests, replays). */
  function handle(type, payload) {
    try { localTick++; handlers[type]?.(payload || {}); } catch {}
  }

  function attach(bus = events) {
    if (!bus?.on) return;
    for (const [type, fn] of Object.entries(handlers)) {
      offs.push(bus.on(type, (p) => { try { fn(p || {}); } catch {} }));
    }
  }
  function detach() { while (offs.length) { try { offs.pop()?.(); } catch {} } }

  function list() {
    return ACHIEVEMENTS.map((def) => {
      const at = data.unlocked[def.id];
      const p = progressOf(def.id);
      const entry = {
        id: def.id, title: def.title, description: def.description, category: def.category,
        unlocked: at != null, unlockedAt: at ?? null,
      };
      if (def.missionId) entry.missionId = def.missionId;
      if (p) {
        entry.count = Math.min(p.value, p.target);
        entry.target = p.target;
        entry.progress = p.target ? Math.min(1, p.value / p.target) : 0;
      }
      return entry;
    });
  }

  /** Union-merge another save (cloud) into this one. */
  function importState(other) {
    try {
      const o = sanitize(other);
      for (const [k, v] of Object.entries(o.unlocked)) if (data.unlocked[k] == null) data.unlocked[k] = v;
      for (const k of ['kills', 'headshots', 'melee']) data.counters[k] = Math.max(data.counters[k], o.counters[k]);
      for (const k of ['completed', 'veteran', 'codex']) data[k] = [...new Set([...data[k], ...o[k]])];
      save();
      return true;
    } catch { return false; }
  }

  load();

  return {
    list,
    unlocked: () => list().filter((a) => a.unlocked),
    get: (id) => list().find((a) => a.id === id) || null,
    progress: (id) => progressOf(id),
    isUnlocked: (id) => data.unlocked[id] != null,
    handle, attach, detach, unlock,
    /** Re-check derived achievements against saved progress without announcing them. */
    reconcile() {
      try {
        for (const m of completedSet()) if (DEF_BY_ID.has(`complete_${m}`)) unlock(`complete_${m}`, { silent: true });
        checkThresholds({ silent: true });
      } catch {}
    },
    exportState: () => JSON.parse(JSON.stringify(data)),
    importState,
    reset() { data = freshData(); save(); },
    total: ACHIEVEMENTS.length,
  };
}
