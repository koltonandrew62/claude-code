// Game assembly: builds the shared context, registers systems in a fixed order,
// runs the fixed-step loop, loads missions, and exposes a debug/test API.
// Works headless (Node tests) — then no renderer, DOM, audio or view systems exist.
import { EventBus } from './core/events.js';
import { createRng } from './core/rng.js';
import { createLoop } from './core/loop.js';
import { createInput } from './core/input.js';
import { createInitialState, createPlayerState, snapshot, restore, hashState, StateTracker } from './core/state.js';
import { createWorld } from './physics/world.js';
import { loadPersisted, savePersisted, registerHot } from './core/persist.js';
import { CAMPAIGN } from './story/campaign.js';
import { LEVELS } from './world/levels.js';
import { buildLevelColliders } from './world/levelBuilder.js';
// simulation systems (headless-safe)
import { createPlayerSystem } from './player/playerSystem.js';
import { createWeaponSystem } from './weapons/weaponSystem.js';
import { createThrowableSystem } from './weapons/throwables.js';
import { createInteractionSystem } from './objects/interactables.js';
import { createAISystem } from './ai/aiSystem.js';
import { createMissionSystem } from './mission/missionSystem.js';
import { createSettingsService } from './settings/settings.js';
import { createNetSystem } from './net/netSystem.js';
import { createTelemetrySystem } from './net/telemetry.js';

export const FIXED_DT = 1 / 60;

/**
 * @param {object} opts
 * @param {boolean} [opts.headless] no rendering/DOM (tests)
 * @param {HTMLCanvasElement} [opts.canvas]
 * @param {HTMLElement} [opts.uiRoot]
 * @param {number} [opts.seed]
 */
export async function createGame(opts = {}) {
  const headless = !!opts.headless;
  const state = createInitialState(opts.seed ?? 1337);
  const persisted = headless ? null : loadPersisted();
  if (persisted?.progress) Object.assign(state.progress, persisted.progress);
  if (persisted?.settings) Object.assign(state.settings, persisted.settings);

  const events = new EventBus();
  const rng = createRng(state.seed);
  const input = createInput({ target: opts.canvas || null });
  const world = createWorld();
  world.bindState(state);
  const tracker = new StateTracker({ every: 30 });

  const ctx = {
    headless,
    state, events, rng, input, world, tracker,
    campaign: CAMPAIGN,
    levels: LEVELS,
    mission: null,          // current MissionDef
    level: null,            // current LevelDef
    services: {},           // cross-system APIs, see docs/CONTRACTS.md
    // view-only (filled below when not headless)
    THREE: null, canvas: opts.canvas || null, uiRoot: opts.uiRoot || null,
    gfx: null, scene: null, camera: null, vm: null, materials: null,
  };

  // ---- level helpers (service) ----
  ctx.services.level = {
    marker(name) {
      const m = ctx.level?.markers?.[name];
      if (!m) { console.warn(`[level] missing marker "${name}" in level ${ctx.level?.id}`); return null; }
      return m;
    },
    markersWithPrefix(prefix) {
      const ms = ctx.level?.markers || {};
      return Object.keys(ms).filter((k) => k.startsWith(prefix)).sort().map((k) => ({ name: k, ...ms[k] }));
    },
  };

  ctx.services.settings = createSettingsService(ctx);

  // ---- systems ----
  const simSystems = [
    createPlayerSystem(),
    createWeaponSystem(),
    createThrowableSystem(),
    createInteractionSystem(),
    createAISystem(),
    createMissionSystem(),
    createNetSystem(),
    createTelemetrySystem(),
  ];
  let viewSystems = [];

  if (!headless) {
    const THREE = await import('three');
    ctx.THREE = THREE;
    const { createRenderer } = await import('./render/renderer.js');
    const { createMaterialLibrary } = await import('./render/materials.js');
    const { createEnvironmentSystem } = await import('./render/environment.js');
    const { createVfxSystem } = await import('./render/vfx.js');
    const { createLevelViewSystem } = await import('./world/levelBuilder.js');
    const { createThrowableViewSystem } = await import('./weapons/throwables.js');
    const { createPickupViewSystem } = await import('./objects/interactables.js');
    const { createEnemyViewSystem } = await import('./motion/soldierRig.js');
    const { createCameraFxSystem } = await import('./motion/cameraFx.js');
    const { createViewmodelSystem } = await import('./motion/viewmodel.js');
    const { createAudioSystem } = await import('./audio/audio.js');
    const { createHudSystem } = await import('./ui/hud.js');
    const { createMenuSystem } = await import('./ui/menus.js');
    const { createDebugOverlaySystem } = await import('./debug/overlay.js');
    const { createCaptionsSystem } = await import('./ui/captions.js');

    ctx.scene = new THREE.Scene();
    ctx.camera = new THREE.PerspectiveCamera(state.settings.fov, 16 / 9, 0.05, 1500);
    ctx.camera.rotation.order = 'YXZ';
    ctx.scene.add(ctx.camera);
    ctx.vm = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(54, 16 / 9, 0.01, 10) };
    ctx.gfx = createRenderer(ctx.canvas, state.settings, ctx);
    ctx.materials = createMaterialLibrary(ctx.gfx.renderer);

    viewSystems = [
      createEnvironmentSystem(),
      createLevelViewSystem(),
      createEnemyViewSystem(),
      createThrowableViewSystem(),
      createPickupViewSystem(),
      createCameraFxSystem(),
      createViewmodelSystem(),
      createVfxSystem(),
      createAudioSystem(),
      createHudSystem(),
      createCaptionsSystem(),
      createMenuSystem(),
      createDebugOverlaySystem(),
    ];
    input.attach();
  }

  const allSystems = () => [...simSystems, ...viewSystems];

  // ---- game API ----
  let checkpoint = null;
  let checkpointRng = 0;

  function setMode(mode) {
    const from = state.mode;
    if (from === mode) return;
    state.mode = mode;
    tracker.mark(state.time.tick, 'mode', { from, to: mode });
    events.emit('mode:changed', { from, to: mode });
  }

  function resetMissionState() {
    const keep = { settings: state.settings, progress: state.progress, debug: state.debug, seed: state.seed, nextId: state.nextId };
    const fresh = createInitialState(state.seed);
    restore(state, { ...fresh, ...keep, mode: state.mode });
    state.player = createPlayerState();
  }

  function loadMission(missionId) {
    const mission = CAMPAIGN.missions.find((m) => m.id === missionId);
    if (!mission) throw new Error(`Unknown mission ${missionId}`);
    const level = LEVELS[mission.levelId];
    if (!level) throw new Error(`Mission ${missionId} references unknown level ${mission.levelId}`);
    resetMissionState();
    rng.setState(state.seed);
    events.clearHistory();
    tracker.clear();
    state.missionId = mission.id;
    state.levelId = level.id;
    state.timeOfDay = mission.timeOfDay || level.timeOfDay || 'day';
    ctx.mission = mission;
    ctx.level = level;
    world.clear();
    world.setBounds(level.bounds);
    world.addColliders(buildLevelColliders(level));
    world.setGroundSurface?.(level.ground?.material || level.ground?.surface || 'dirt');
    const start = ctx.services.level.marker(mission.playerStart || 'player_start') || { x: 0, y: 0, z: 0, yaw: 0 };
    state.player.pos = { x: start.x, y: start.y || 0, z: start.z };
    state.player.prevPos = { ...state.player.pos };
    state.player.yaw = start.yaw || 0;
    for (const s of allSystems()) s.onMissionLoad?.(ctx, mission, level);
    checkpoint = snapshot(state);
    checkpointRng = rng.getState();
    tracker.mark(state.time.tick, 'mission:loaded', { missionId });
    events.emit('mission:loaded', { missionId, levelId: level.id });
    setMode('briefing');
    return mission;
  }

  function startMission() {
    if (!ctx.mission) return;
    setMode('playing');
    events.emit('mission:start', { missionId: ctx.mission.id });
    if (!headless) input.requestPointerLock();
  }

  function saveCheckpoint(id = 'auto') {
    checkpoint = snapshot(state);
    checkpointRng = rng.getState();
    tracker.mark(state.time.tick, 'checkpoint', { id });
    events.emit('checkpoint:saved', { id });
  }

  function restartFromCheckpoint() {
    if (!checkpoint) return;
    const deaths = state.stats.deaths;
    const keep = { settings: state.settings, progress: state.progress, debug: state.debug };
    restore(state, checkpoint);
    rng.setState(checkpointRng);
    Object.assign(state, keep);
    state.stats.deaths = deaths;
    world.clear();
    world.addColliders(buildLevelColliders(ctx.level));
    for (const s of allSystems()) s.onCheckpointRestore?.(ctx);
    tracker.mark(state.time.tick, 'checkpoint:restored', {});
    events.emit('checkpoint:restored', {});
    setMode('playing');
    if (!headless) input.requestPointerLock();
  }

  function completeMission() {
    const id = ctx.mission?.id;
    if (!id) return;
    state.mission.complete = true;
    const idx = CAMPAIGN.missions.findIndex((m) => m.id === id);
    state.progress.completed[id] = { time: state.time.missionTime, kills: state.stats.kills, accuracy: state.stats.shotsFired ? state.stats.shotsHit / state.stats.shotsFired : 0 };
    state.progress.unlocked = Math.max(state.progress.unlocked, Math.min(CAMPAIGN.missions.length, idx + 2));
    if (!headless) { savePersisted(state); input.exitPointerLock(); }
    events.emit('mission:complete', { missionId: id, stats: { ...state.stats } });
    setMode('debrief');
  }

  function failMission(reason = 'KIA') {
    state.mission.failed = true;
    state.mission.failReason = reason;
    if (!headless) input.exitPointerLock();
    events.emit('mission:failed', { missionId: ctx.mission?.id, reason });
    setMode('dead');
  }

  function pause() { if (state.mode === 'playing') { setMode('paused'); events.emit('game:pause', {}); if (!headless) input.exitPointerLock(); } }
  function resume() { if (state.mode === 'paused') { setMode('playing'); events.emit('game:resume', {}); if (!headless) input.requestPointerLock(); } }

  ctx.services.game = { setMode, loadMission, startMission, saveCheckpoint, restartFromCheckpoint, completeMission, failMission, pause, resume };

  // player death -> fail state (mission system may also listen)
  events.on('player:died', () => { state.stats.deaths++; failMission('KIA'); });

  // ---- loop ----
  function update(dt) {
    events.tick = state.time.tick;
    input.beginTick();
    if (state.mode === 'playing' && input.pressed('pause')) { pause(); return; }
    if (state.mode !== 'playing' && state.mode !== 'cutscene') return;
    state.time.tick++;
    state.time.simTime += dt;
    state.time.missionTime += dt;
    state.stats.missionTime = state.time.missionTime;
    for (const s of simSystems) {
      if (state.mode === 'cutscene' && !s.runsInCutscene) continue;
      s.update?.(ctx, dt);
    }
    tracker.sample(state);
  }

  function render(alpha, frameDt) {
    for (const s of viewSystems) s.frame?.(ctx, frameDt, alpha);
    ctx.gfx?.render(ctx.scene, ctx.camera, ctx.vm.scene, ctx.vm.camera);
  }

  const loop = createLoop({ fixedDt: FIXED_DT, update, render });
  ctx.loop = loop;

  for (const s of allSystems()) s.init?.(ctx);

  if (!headless) {
    // losing pointer lock while playing (Esc) pauses the game
    document.addEventListener('pointerlockchange', () => {
      if (!document.pointerLockElement && state.mode === 'playing' && !input.dragLook) pause();
    });
    const onResize = () => ctx.gfx.resize(window.innerWidth, window.innerHeight);
    window.addEventListener('resize', onResize);
    onResize();
    registerHot(() => state);
  }

  const game = {
    ctx, state, events, input, world, tracker, loop,
    campaign: CAMPAIGN,
    start: () => loop.start(),
    stop: () => loop.stop(),
    /** Advance n fixed ticks (tests). Renders nothing. */
    step: (n = 1) => loop.step(n),
    ...ctx.services.game,
    snapshot: () => snapshot(state),
    restore: (snap) => restore(state, snap),
    /** Restore an arbitrary snapshot (debug tools): rebuilds the world and re-syncs every system. */
    restoreSnapshot(snap) {
      if (!snap || !ctx.level) return;
      const keep = { settings: state.settings, progress: state.progress, debug: state.debug };
      const mode = state.mode;
      restore(state, snap);
      Object.assign(state, keep);
      state.mode = mode;
      world.clear();
      world.setBounds(ctx.level.bounds);
      world.addColliders(buildLevelColliders(ctx.level));
      for (const s of allSystems()) s.onCheckpointRestore?.(ctx);
      tracker.mark(state.time.tick, 'checkpoint:restored', { id: 'debug' });
      events.emit('checkpoint:restored', { id: 'debug' });
    },
    hash: () => hashState(state),
    get checkpoint() { return checkpoint; },
    saveSettings: () => savePersisted(state),
  };
  ctx.game = game;
  return game;
}
