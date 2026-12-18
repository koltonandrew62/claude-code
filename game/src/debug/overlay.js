// Debug overlay & state inspector (Q1).
//
// Toggle: F3 or backquote (whatever input binds to 'debug'), via a window keydown
// listener so it works in every mode, paused and menu included. The source of truth
// is `state.debug.overlay`, so tools can open it with `game.state.debug.overlay = true`.
//
// Zero cost while hidden: the DOM and stylesheet are built lazily on first show and
// frame() returns after one flag check. While visible, text refreshes at 8 Hz, the
// perf sparkline every frame, the tracker timeline at 2 Hz.
//
// Sibling systems are optional: every service is reached with optional chaining and
// a missing one only disables its button.
import { hashState, diffState } from '../core/state.js';
import {
  enemyBreakdown, fmtByState, fmtVec, fmtCount, currentStep, spawnGroupsFromMarkers,
  filterEvents, summarizePayload, safeStringify, buildTrace, summarizeDiff,
} from './inspect.js';
import { DEBUG_CSS } from './overlayStyle.js';

const SPARK_N = 120;            // frames of history in the perf sparkline
const TEXT_INTERVAL = 1 / 8;    // s between text refreshes
const SLOW_INTERVAL = 0.5;      // s between timeline / spawn-list refreshes
const EVENT_ROWS = 12;
const PANEL_W = 350;            // inner width in CSS px (panel 372 - padding - border)
const TOGGLES = [['god', 'God mode'], ['infiniteAmmo', 'Inf. ammo'], ['noclip', 'Noclip'], ['unlockAll', 'Unlock all']];

const C = { text: '#e8e2d0', dim: '#8d8a80', amber: '#d4a24c', danger: '#c8452f', friendly: '#7fb7d9' };

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

const f1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : '-');
const f2 = (v) => (Number.isFinite(v) ? v.toFixed(2) : '-');
const deg = (r) => (Number.isFinite(r) ? Math.round((r * 180) / Math.PI) : 0);

export function createDebugOverlaySystem() {
  let ctx = null;
  let ui = null;                 // DOM refs, built on first show
  let visible = false;
  let textClock = 0, slowClock = 0;
  let debugRef = null;           // last-seen state.debug (survives checkpoint restores)
  let savedSnap = null;          // { state, rng, tick, hash, missionId }
  let filterText = '';
  let lastEvRef = null, lastEvSig = '';
  let spawnSig = null;
  const spark = { frame: new Float32Array(SPARK_N), upd: new Float32Array(SPARK_N), rnd: new Float32Array(SPARK_N), i: 0 };
  const gfx = { ok: false, calls: 0, tris: 0, points: 0, lines: 0, geo: 0, tex: 0, prog: 0 };
  let info = null, infoPrevAutoReset = true;

  // ---------------------------------------------------------------- helpers
  const mark = (label, data) => ctx?.tracker?.mark?.(ctx.state.time.tick, label, data);
  const say = (el, text, cls = '') => { if (!el) return; el.textContent = text; el.className = 'bmd-status ' + cls; };
  const debugFlags = () => ctx.state.debug || (ctx.state.debug = {});
  const setOverlay = (v) => { debugFlags().overlay = v === undefined ? !debugFlags().overlay : !!v; return debugFlags().overlay; };
  const canScale = () => !!ctx?.loop && ('timeScale' in ctx.loop || typeof ctx.loop.setTimeScale === 'function');

  function onKey(e) {
    if (e.repeat || !ctx) return;
    const codes = ctx.input?.bindings?.debug || ['F3', 'Backquote'];
    if (!codes.includes(e.code)) return;
    const t = e.target;
    if (e.code !== 'F3' && t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    e.preventDefault();
    setOverlay();
  }

  // --------------------------------------------------------------- actions
  function toggleFlag(key) {
    const d = debugFlags();
    d[key] = !d[key];
    mark('debug:' + key, { on: d[key] });
    refreshText();
  }

  function skipStep() {
    const fn = ctx.services?.mission?.skipStep;
    if (typeof fn !== 'function') return say(ui.cheatStatus, 'mission.skipStep() not available', 'warn');
    const from = currentStep(ctx)?.id ?? ctx.state.mission?.stepIndex;
    fn();
    mark('debug:skipStep', { from });
    say(ui.cheatStatus, `skipped ${from}`, 'ok');
  }

  function killAll() {
    const ai = ctx.services?.ai;
    if (typeof ai?.killAll !== 'function') return say(ui.cheatStatus, 'ai.killAll() not available', 'warn');
    const n = enemyBreakdown(ctx.state.enemies).alive;
    ai.killAll();
    mark('debug:killAll', { count: n });
    say(ui.cheatStatus, `killed ${n}`, 'ok');
  }

  function objectiveTarget() {
    const s = ctx.state;
    const obj = (s.objectives || []).find((o) => o && o.status === 'active' && o.marker);
    if (obj) return { x: obj.marker.x, y: obj.marker.y || 0, z: obj.marker.z, label: obj.id };
    const step = currentStep(ctx);
    const m = step?.marker && ctx.level?.markers?.[step.marker];
    if (m) return { x: m.x, y: m.y || 0, z: m.z, label: step.marker };
    return null;
  }

  function teleportToObjective() {
    const t = objectiveTarget();
    if (!t) return say(ui.cheatStatus, 'no objective marker', 'warn');
    const p = ctx.state.player;
    // Land 1.5 m short of the marker on the approach side, so we don't spawn inside the objective prop.
    const dx = p.pos.x - t.x, dz = p.pos.z - t.z, d = Math.hypot(dx, dz);
    const k = d > 0.01 ? 1.5 / d : 0;
    const x = t.x + dx * k, z = t.z + dz * k;
    const gy = ctx.world?.groundHeight?.(x, z, t.y + 2);
    const y = Number.isFinite(gy) ? gy : t.y;
    p.pos = { x, y, z };
    p.prevPos = { x, y, z };
    if (p.vel) p.vel = { x: 0, y: 0, z: 0 };
    if (d > 0.01) { p.yaw = Math.atan2(-(t.x - x), -(t.z - z)); p.pitch = 0; }
    mark('debug:teleport', { to: t.label, pos: [+x.toFixed(2), +y.toFixed(2), +z.toFixed(2)] });
    say(ui.cheatStatus, `teleported to ${t.label}`, 'ok');
  }

  function spawnSelected() {
    const group = ui.spawnSel.value;
    const ai = ctx.services?.ai;
    if (!group) return say(ui.cheatStatus, 'no spawn group selected', 'warn');
    if (typeof ai?.spawnGroup !== 'function') return say(ui.cheatStatus, 'ai.spawnGroup() not available', 'warn');
    const alert = ui.spawnAlert.checked;
    const ids = ai.spawnGroup(group, { alert }) || [];
    if (alert) ai.alertAll?.(group);
    mark('debug:spawn', { group, count: ids.length, alert });
    say(ui.cheatStatus, `spawned ${ids.length} in ${group}${alert ? ' (alerted)' : ''}`, 'ok');
  }

  function saveSnapshot() {
    const g = ctx.game;
    if (!g?.snapshot) return;
    const s = ctx.state;
    savedSnap = { state: g.snapshot(), rng: ctx.rng?.getState?.(), tick: s.time.tick, hash: hashState(s), missionId: s.missionId };
    mark('debug:snapshot', { hash: savedSnap.hash });
    say(ui.snapStatus, `saved tick ${savedSnap.tick}  hash ${savedSnap.hash}`, 'ok');
  }

  function restoreSnapshot() {
    const g = ctx.game, s = ctx.state;
    if (!savedSnap || !g) return;
    if (savedSnap.missionId !== s.missionId) {
      return say(ui.snapStatus, `snapshot is from ${savedSnap.missionId ?? 'the menu'}; load that mission first`, 'warn');
    }
    // Restore the simulation, not the session: keep mode, cheats, settings and progress.
    const keep = { mode: s.mode, debug: { ...s.debug }, settings: s.settings, progress: s.progress };
    if (typeof g.restoreSnapshot === 'function') g.restoreSnapshot(savedSnap.state);
    else g.restore(savedSnap.state);
    Object.assign(s, keep);
    if (savedSnap.rng !== undefined) ctx.rng?.setState?.(savedSnap.rng);
    if (typeof g.restoreSnapshot !== 'function') ctx.events?.emit?.('checkpoint:restored', { id: 'debug' });
    mark('debug:restore', { tick: savedSnap.tick, hash: savedSnap.hash });
    const now = hashState(s);
    say(ui.snapStatus, `restored tick ${savedSnap.tick}  hash ${now}${now === savedSnap.hash ? '' : ' (differs: mode/cheats kept)'}`, 'ok');
  }

  function diffSnapshot() {
    if (!savedSnap || !ctx.game?.snapshot) return;
    const d = summarizeDiff(diffState(savedSnap.state, ctx.game.snapshot()), 6);
    say(ui.snapStatus, `${d.total} paths differ since tick ${savedSnap.tick}` + d.top.map((r) => `\n  ${r.path}  ${r.n}`).join(''), d.total ? '' : 'ok');
  }

  function setTimeScale(v) {
    if (!canScale()) return say(ui.timeStatus, 'time scale needs loop.timeScale (integrator)', 'warn');
    if (typeof ctx.loop.setTimeScale === 'function') ctx.loop.setTimeScale(v); else ctx.loop.timeScale = v;
    mark('debug:timeScale', { scale: v });
    refreshText();
  }

  /** Advance n sim ticks. While paused the mode is flipped to 'playing' for each tick only. */
  function debugStep(n = 1) {
    const g = ctx?.game, s = ctx?.state;
    if (!g?.step || !s) return null;
    if (s.mode === 'paused') {
      for (let i = 0; i < n; i++) {
        s.mode = 'playing';
        g.step(1);
        if (s.mode !== 'playing') break; // the tick itself changed mode (death, completion)
        s.mode = 'paused';
      }
    } else {
      g.step(n);
    }
    return { tick: s.time.tick, hash: hashState(s) };
  }

  function stepButton(n) {
    const r = debugStep(n);
    if (r) say(ui.timeStatus, `tick ${r.tick}  hash ${r.hash}`, 'ok');
    refreshText();
  }

  function traceJson() {
    const s = ctx.state;
    let telemetry = null;
    try { telemetry = ctx.services?.telemetry?.exportTrace?.() ?? null; } catch { telemetry = null; }
    const trace = buildTrace({
      state: s, tracker: ctx.tracker, events: ctx.events,
      snapshot: ctx.game?.snapshot?.(), hash: hashState(s),
      extra: {
        rngState: ctx.rng?.getState?.() ?? null,
        loop: { ...(ctx.loop?.stats || {}), timeScale: ctx.loop?.timeScale ?? 1 },
        renderer: gfx.ok ? { calls: gfx.calls, triangles: gfx.tris, geometries: gfx.geo, textures: gfx.tex, programs: gfx.prog } : null,
        savedSnapshot: savedSnap ? { tick: savedSnap.tick, hash: savedSnap.hash } : null,
        telemetry,
      },
    });
    return safeStringify(trace);
  }

  function copyTrace() {
    let json;
    try { json = traceJson(); } catch (err) { return say(ui.exportStatus, 'export failed: ' + (err?.message || err), 'bad'); }
    const kb = (json.length / 1024).toFixed(1);
    const fallback = (why) => {
      ui.exportArea.style.display = 'block';
      ui.exportArea.value = json;
      ui.exportArea.focus();
      ui.exportArea.select();
      say(ui.exportStatus, `clipboard ${why}: trace below (${kb} KB), copy it by hand`, 'warn');
    };
    const clip = typeof navigator !== 'undefined' ? navigator.clipboard : null;
    if (!clip?.writeText) return fallback('unavailable');
    try {
      clip.writeText(json).then(() => {
        ui.exportArea.style.display = 'none';
        say(ui.exportStatus, `copied ${kb} KB  tick ${ctx.state.time.tick}  hash ${hashState(ctx.state)}`, 'ok');
      }, () => fallback('refused'));
    } catch { fallback('refused'); }
  }

  function downloadTrace() {
    let json;
    try { json = traceJson(); } catch (err) { return say(ui.exportStatus, 'export failed: ' + (err?.message || err), 'bad'); }
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const a = h('a', { href: url, download: `bm-trace-${ctx.state.missionId || 'menu'}-t${ctx.state.time.tick}.json` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    say(ui.exportStatus, `saved ${(json.length / 1024).toFixed(1)} KB`, 'ok');
  }

  // --------------------------------------------------------------- build UI
  function buildUi() {
    if (!document.getElementById('bm-debug-style')) document.head.append(h('style', { id: 'bm-debug-style', text: DEBUG_CSS }));
    const r = {};
    const btn = (label, fn, title) => h('button', { type: 'button', text: label, title, onclick: (e) => { e.currentTarget.blur(); fn(e); } });
    const kv = (rows) => h('div', { class: 'bmd-kv' }, rows.flatMap(([label, key]) => [h('span', { text: label }), (r[key] = h('span', { text: '-' }))]));
    const section = (title, ...kids) => {
      const tog = h('i', { text: '-' });
      const head = h('h4', {}, title, tog);
      const sec = h('section', { class: 'bmd-sec' }, head, ...kids);
      head.addEventListener('click', () => { tog.textContent = sec.classList.toggle('collapsed') ? '+' : '-'; });
      return sec;
    };
    const canvas = (cssH) => {
      const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
      const cv = h('canvas', { width: Math.round(PANEL_W * dpr), height: Math.round(cssH * dpr) });
      cv.style.height = cssH + 'px';
      return cv;
    };
    // Keep typing in text fields away from the game's window-level key handlers.
    const isolate = (el) => {
      for (const type of ['keydown', 'keyup']) {
        el.addEventListener(type, (e) => {
          if (e.code === 'F3') return;
          if (type === 'keydown' && e.code === 'Escape') el.blur();
          e.stopPropagation();
        });
      }
      return el;
    };

    r.fps = h('span', { text: '0' });
    r.mode = h('span', { class: 'bmd-mode' });
    r.hint = h('div', { class: 'bmd-hint' });

    r.perfLine = h('div', { class: 'bmd-line' });
    r.spark = canvas(44);
    r.gfxLine = h('div', { class: 'bmd-line' });
    r.loopLine = h('div', { class: 'bmd-line dim' });

    r.hashLine = h('div', { class: 'bmd-line' });
    r.timeline = canvas(26);
    r.markers = h('div', {});

    r.filter = isolate(h('input', { type: 'text', class: 'grow', placeholder: 'filter: enemy, weapon, -footstep', spellcheck: false }));
    r.filter.addEventListener('input', () => { filterText = r.filter.value; lastEvSig = ''; refreshEvents(); });
    r.evCount = h('span', { class: 'dim' });
    r.events = h('div', { class: 'bmd-events' });

    r.toggles = {};
    const toggleBtns = TOGGLES.map(([key, label]) => (r.toggles[key] = btn(label, () => toggleFlag(key), `state.debug.${key}`)));
    r.skipBtn = btn('Skip step', skipStep, 'services.mission.skipStep()');
    r.killBtn = btn('Kill all', killAll, 'services.ai.killAll()');
    r.tpBtn = btn('To objective', teleportToObjective, 'Teleport near the active objective marker');
    r.cheatStatus = h('div', { class: 'bmd-status' });

    r.spawnSel = h('select', { class: 'grow' });
    r.spawnAlert = h('input', { type: 'checkbox' });
    r.spawnBtn = btn('Spawn', spawnSelected, 'services.ai.spawnGroup(group, {alert})');

    r.saveBtn = btn('Save', saveSnapshot, 'game.snapshot()');
    r.restoreBtn = btn('Restore', restoreSnapshot, 'game.restore(snapshot), keeps mode, cheats and settings');
    r.diffBtn = btn('Diff', diffSnapshot, 'diffState(snapshot, now)');
    r.snapStatus = h('div', { class: 'bmd-status' });

    r.slowBtn = btn('0.25x', () => setTimeScale(0.25), 'loop.timeScale = 0.25');
    r.normalBtn = btn('1x', () => setTimeScale(1), 'loop.timeScale = 1');
    r.step1Btn = btn('Step 1', () => stepButton(1), 'Advance one 60 Hz tick (paused only)');
    r.step10Btn = btn('Step 10', () => stepButton(10), 'Advance ten ticks (paused only)');
    r.timeStatus = h('div', { class: 'bmd-status' });

    r.copyBtn = btn('Copy trace', copyTrace, 'tracker + event history + snapshot as JSON');
    r.dlBtn = btn('Download', downloadTrace, 'Save the trace as a .json file');
    r.exportStatus = h('div', { class: 'bmd-status' });
    r.exportArea = isolate(h('textarea', { readOnly: true, spellcheck: false }));
    r.exportArea.style.display = 'none';

    const body = h('div', { class: 'bmd-body' },
      section('PERFORMANCE', r.perfLine, r.spark, r.gfxLine, r.loopLine),
      section('STATE', kv([
        ['mode', 'sMode'], ['mission', 'sMission'], ['step', 'sStep'], ['objective', 'sObjective'],
        ['position', 'sPos'], ['look', 'sLook'], ['health', 'sHealth'], ['weapon', 'sWeapon'],
        ['movement', 'sMove'], ['grenades', 'sNades'], ['enemies', 'sEnemies'], ['by state', 'sStates'],
        ['world', 'sWorld'], ['stats', 'sStats'],
      ])),
      section('TRACE', r.hashLine, r.timeline, r.markers),
      section('EVENTS', h('div', { class: 'bmd-row' }, r.filter, r.evCount), r.events),
      section('CHEATS',
        h('div', { class: 'bmd-grid' }, toggleBtns, r.skipBtn, r.killBtn, r.tpBtn),
        h('div', { class: 'bmd-row' }, r.spawnSel, h('label', {}, r.spawnAlert, 'alert'), r.spawnBtn),
        r.cheatStatus),
      section('SNAPSHOT', h('div', { class: 'bmd-grid' }, r.saveBtn, r.restoreBtn, r.diffBtn), r.snapStatus),
      section('TIME', h('div', { class: 'bmd-row' }, r.slowBtn, r.normalBtn, r.step1Btn, r.step10Btn), r.timeStatus),
      section('EXPORT', h('div', { class: 'bmd-row' }, r.copyBtn, r.dlBtn), r.exportStatus, r.exportArea),
    );

    r.root = h('div', { id: 'bm-debug', role: 'region', 'aria-label': 'Debug state inspector' },
      h('div', { class: 'bmd-head' },
        h('span', { class: 'bmd-title', text: 'STATE INSPECTOR' }), r.mode,
        h('span', { class: 'bmd-fps' }, r.fps, h('small', { text: 'fps' }))),
      r.hint, body);
    r.sparkCtx = r.spark.getContext('2d');
    r.tlCtx = r.timeline.getContext('2d');
    (ctx.uiRoot || document.body).appendChild(r.root);
    return r;
  }

  function setVisible(v) {
    visible = v;
    if (v) {
      if (!ui) ui = buildUi();
      ui.root.style.display = 'flex';
      textClock = TEXT_INTERVAL; slowClock = SLOW_INTERVAL;
      lastEvSig = ''; spawnSig = null;
    } else {
      if (ui) {
        if (ui.root.contains(document.activeElement)) document.activeElement.blur();
        ui.root.style.display = 'none';
      }
      releaseRendererInfo();
    }
  }

  // ------------------------------------------------------------ sampling
  // renderer.info resets on every render() call by default, so with post passes and the
  // viewmodel pass it would only show the last pass. While visible we own the reset and
  // read whole-frame totals; the original autoReset comes back when hidden.
  function sampleRendererInfo() {
    const i = ctx.gfx?.renderer?.info;
    if (!i) { gfx.ok = false; return; }
    if (i !== info) {
      releaseRendererInfo();
      info = i; infoPrevAutoReset = i.autoReset !== false;
      i.autoReset = false; i.reset?.();
      return;
    }
    const r = i.render || {};
    gfx.ok = true;
    gfx.calls = r.calls ?? r.drawCalls ?? 0;
    gfx.tris = r.triangles ?? 0;
    gfx.points = r.points ?? 0;
    gfx.lines = r.lines ?? 0;
    gfx.geo = i.memory?.geometries ?? 0;
    gfx.tex = i.memory?.textures ?? 0;
    gfx.prog = i.programs?.length ?? 0;
    i.reset?.();
  }
  function releaseRendererInfo() {
    if (info) { info.autoReset = infoPrevAutoReset; info = null; }
  }

  function pushSpark() {
    const s = ctx.loop?.stats;
    if (!s) return;
    const k = spark.i % SPARK_N;
    spark.frame[k] = s.frameMs || 0; spark.upd[k] = s.updateMs || 0; spark.rnd[k] = s.renderMs || 0;
    spark.i++;
  }

  function drawSpark() {
    const cv = ui.spark, g = ui.sparkCtx, W = cv.width, H = cv.height;
    const dpr = W / PANEL_W;
    g.clearRect(0, 0, W, H);
    let peak = 0;
    for (let k = 0; k < SPARK_N; k++) peak = Math.max(peak, spark.frame[k], spark.upd[k] + spark.rnd[k]);
    // 34..100 ms scale: hitches beyond 100 ms clip at the top instead of flattening the graph.
    const max = Math.min(100, Math.max(34, Math.ceil(peak / 16.67) * 16.67));
    const y = (ms) => H - 1 - (Math.min(ms, max) / max) * (H - 3);
    g.lineWidth = 1;
    g.strokeStyle = 'rgba(232,226,208,.13)';
    g.fillStyle = C.dim;
    g.font = `${Math.round(9 * dpr)}px ui-monospace, monospace`;
    g.beginPath();
    for (const ms of [16.67, 33.33]) {
      if (ms >= max) continue;
      const yy = Math.round(y(ms)) + 0.5;
      g.moveTo(0, yy); g.lineTo(W, yy);
    }
    g.stroke();
    let lastLabelY = Infinity;
    for (const ms of [16.67, 33.33]) {
      const yy = y(ms) - 2 * dpr;
      if (ms >= max || lastLabelY - yy < 10 * dpr) continue;
      g.fillText(ms === 16.67 ? '60 fps' : '30 fps', 3 * dpr, yy);
      lastLabelY = yy;
    }
    const bw = W / SPARK_N;
    for (let n = 0; n < SPARK_N; n++) {
      const k = (spark.i + n) % SPARK_N;
      const x = n * bw, u = spark.upd[k], rn = spark.rnd[k];
      const yu = y(u), yr = y(u + rn);
      g.fillStyle = 'rgba(127,183,217,.6)'; g.fillRect(x, yu, Math.max(1, bw - dpr), H - yu);
      g.fillStyle = 'rgba(232,226,208,.22)'; g.fillRect(x, yr, Math.max(1, bw - dpr), yu - yr);
    }
    g.strokeStyle = C.amber;
    g.lineWidth = Math.max(1, dpr);
    g.beginPath();
    for (let n = 0; n < SPARK_N; n++) {
      const k = (spark.i + n) % SPARK_N;
      const x = n * bw + bw / 2, yy = y(spark.frame[k]);
      if (n === 0) g.moveTo(x, yy); else g.lineTo(x, yy);
    }
    g.stroke();
  }

  const markerColor = (label = '') => (label.startsWith('debug') ? C.danger : label.startsWith('checkpoint') ? C.friendly
    : label.startsWith('mission') ? C.amber : label === 'mode' ? C.dim : C.text);

  function drawTimeline() {
    const cv = ui.timeline, g = ui.tlCtx, W = cv.width, H = cv.height;
    const dpr = W / PANEL_W;
    g.clearRect(0, 0, W, H);
    const tr = ctx.tracker, samples = tr?.samples || [], markers = tr?.markers || [];
    const tick = ctx.state.time.tick;
    const t0 = Math.min(samples[0]?.tick ?? tick, markers[0]?.tick ?? tick, tick);
    const span = Math.max(60, tick - t0);
    const x = (t) => 1 + ((t - t0) / span) * (W - 2);
    if (samples.length > 1) {
      // health trace
      g.beginPath();
      g.moveTo(x(samples[0].tick), H);
      for (const s of samples) g.lineTo(x(s.tick), H - (Math.max(0, Math.min(100, s.hp)) / 100) * H * 0.62);
      g.lineTo(x(samples[samples.length - 1].tick), H);
      g.closePath();
      g.fillStyle = 'rgba(127,183,217,.16)';
      g.fill();
      // enemies alive
      let maxE = 1;
      for (const s of samples) maxE = Math.max(maxE, s.enemiesAlive || 0);
      g.beginPath();
      samples.forEach((s, n) => { const yy = H - 1 - ((s.enemiesAlive || 0) / maxE) * H * 0.62; if (n) g.lineTo(x(s.tick), yy); else g.moveTo(x(s.tick), yy); });
      g.strokeStyle = 'rgba(200,69,47,.7)'; g.lineWidth = dpr; g.stroke();
    }
    for (const m of markers) {
      g.fillStyle = markerColor(m.label);
      g.fillRect(Math.round(x(m.tick)), 0, Math.max(1, Math.round(dpr)), Math.round(H * 0.42));
    }
    g.fillStyle = C.text;
    g.fillRect(W - Math.max(1, Math.round(dpr)), 0, Math.max(1, Math.round(dpr)), H);
  }

  function fmtMarker(m) {
    const d = m.data;
    const detail = m.label === 'mode' && d ? `${d.from} > ${d.to}` : summarizePayload(d, 40);
    return `${String(m.tick).padStart(6)} ${m.label} ${detail}`;
  }

  // ------------------------------------------------------------- refresh
  function setText(el, text, cls) {
    if (el.textContent !== text) el.textContent = text;
    if (cls !== undefined && el.className !== cls) el.className = cls;
  }

  function refreshText() {
    if (!ui) return;
    const s = ctx.state, p = s.player || {}, ls = ctx.loop?.stats || {}, r = ui;
    const fps = ls.fps || 0;
    setText(r.fps, String(fps), fps && fps < 30 ? 'bad' : fps && fps < 50 ? 'warn' : '');
    setText(r.mode, s.mode);
    const locked = typeof document !== 'undefined' && !!document.pointerLockElement;
    setText(r.hint, s.mode === 'playing' && locked ? 'Esc frees the cursor (pauses). Step and restore work while paused.'
      : 'F3 or ` toggles. Hover a button for the call it makes.');

    // performance
    setText(r.perfLine, `frame ${f1(ls.frameMs)}  update ${f2(ls.updateMs)}  render ${f2(ls.renderMs)} ms`);
    setText(r.gfxLine, gfx.ok
      ? `calls ${gfx.calls}  tris ${fmtCount(gfx.tris)}  geo ${gfx.geo}  tex ${gfx.tex}  prog ${gfx.prog}`
      : 'renderer.info unavailable', gfx.ok && gfx.calls > 1500 ? 'bmd-line warn' : 'bmd-line');
    const heap = globalThis.performance?.memory?.usedJSHeapSize;
    setText(r.loopLine, `ticks ${ls.ticks ?? 0}  dropped ${ls.droppedTicks ?? 0}  scale ${ctx.loop?.timeScale ?? 1}x` + (heap ? `  heap ${(heap / 1048576).toFixed(0)} MB` : ''));

    // state
    const step = currentStep(ctx);
    const steps = ctx.mission?.steps?.length ?? 0;
    const m = s.mission || {};
    setText(r.sMode, `${s.mode}  tick ${s.time?.tick ?? 0}  ${f1(s.time?.missionTime)} s`);
    setText(r.sMission, s.missionId ? `${s.missionId}  ${s.levelId || ''}  ${s.timeOfDay || ''}` : '-');
    setText(r.sStep, steps ? `${(m.stepIndex ?? 0) + 1}/${steps}  ${step?.id ?? '-'}  ${f1(m.stepTime)} s${m.complete ? '  complete' : m.failed ? '  failed' : ''}` : '-');
    const obj = (s.objectives || []).find((o) => o?.status === 'active');
    setText(r.sObjective, obj?.text || step?.objective || '-');
    r.sObjective.title = r.sObjective.textContent;
    setText(r.sPos, fmtVec(p.pos));
    setText(r.sLook, `yaw ${deg(p.yaw)}  pitch ${deg(p.pitch)}  ads ${f2(p.ads)}`);
    const hpCls = !p.alive ? 'bad' : p.hp < 30 ? 'bad' : p.hp < 60 ? 'warn' : '';
    setText(r.sHealth, `${Math.round(p.hp ?? 0)}/${p.maxHp ?? 100}  armor ${Math.round(p.armor ?? 0)}${p.alive === false ? '  dead' : ''}${s.debug?.god ? '  god' : ''}`, hpCls);
    const slot = p.slots?.[p.currentSlot ?? 0];
    const ws = p.weaponState || {};
    setText(r.sWeapon, slot ? `${slot.defId}  ${slot.ammo}/${slot.reserve}  ${ws.phase || '-'}${s.debug?.infiniteAmmo ? '  inf' : ''}` : 'none');
    setText(r.sMove, `${p.stance || '-'}${p.sprinting ? ' sprint' : ''}${p.sliding ? ' slide' : ''}${p.grounded === false ? ' air' : ''}  ${f1(p.moveSpeed)} m/s${s.debug?.noclip ? '  noclip' : ''}`);
    setText(r.sNades, `frag ${p.grenades?.frag ?? 0}  flash ${p.grenades?.flash ?? 0}${p.interacting ? `  using ${p.interacting.id} ${Math.round((p.interacting.progress || 0) * 100)}%` : ''}`);
    const eb = enemyBreakdown(s.enemies);
    setText(r.sEnemies, `${eb.alive} alive / ${eb.total}  (${eb.dead} dead)`);
    setText(r.sStates, fmtByState(eb.byState));
    setText(r.sWorld, `proj ${s.projectiles?.length ?? 0}  pickups ${s.pickups?.length ?? 0}  interact ${s.interactables?.length ?? 0}`);
    const st = s.stats || {};
    setText(r.sStats, `kills ${st.kills ?? 0}  hs ${st.headshots ?? 0}  hits ${st.shotsHit ?? 0}/${st.shotsFired ?? 0}  deaths ${st.deaths ?? 0}`);

    // trace
    const tr = ctx.tracker;
    setText(r.hashLine, `hash ${hashState(s)}  samples ${tr?.samples?.length ?? 0}  markers ${tr?.markers?.length ?? 0}`);

    // controls
    for (const [key] of TOGGLES) r.toggles[key].classList.toggle('on', !!s.debug?.[key]);
    r.skipBtn.disabled = typeof ctx.services?.mission?.skipStep !== 'function' || !s.missionId;
    r.killBtn.disabled = typeof ctx.services?.ai?.killAll !== 'function' || !eb.alive;
    r.tpBtn.disabled = !s.missionId || !objectiveTarget();
    r.spawnBtn.disabled = typeof ctx.services?.ai?.spawnGroup !== 'function' || !r.spawnSel.value || !s.missionId;
    r.saveBtn.disabled = !s.missionId;
    r.restoreBtn.disabled = r.diffBtn.disabled = !savedSnap;
    const scalable = canScale(), scale = ctx.loop?.timeScale ?? 1;
    r.slowBtn.disabled = r.normalBtn.disabled = !scalable;
    r.slowBtn.classList.toggle('on', scalable && scale !== 1);
    r.normalBtn.classList.toggle('on', scalable && scale === 1);
    if (!scalable) { r.slowBtn.title = r.normalBtn.title = 'Needs loop.timeScale support in src/core/loop.js'; }
    r.step1Btn.disabled = r.step10Btn.disabled = s.mode !== 'paused';
  }

  function refreshMarkers() {
    const markers = ctx.tracker?.markers || [];
    const last = markers.slice(-4);
    const text = last.map(fmtMarker).join('\n');
    if (ui.markers.dataset.sig === text) return;
    ui.markers.dataset.sig = text;
    ui.markers.replaceChildren(...last.map((m) => {
      const line = h('div', { class: 'bmd-line', text: fmtMarker(m) });
      line.style.color = markerColor(m.label);
      return line;
    }));
  }

  function refreshEvents() {
    if (!ui) return;
    const hist = ctx.events?.history || [];
    const last = hist[hist.length - 1];
    const sig = `${hist.length}|${filterText}`;
    if (sig === lastEvSig && last === lastEvRef) return;
    lastEvSig = sig; lastEvRef = last;
    const rows = filterEvents(hist, filterText, EVENT_ROWS);
    const frag = document.createDocumentFragment();
    for (const e of rows) {
      const t = e.type;
      const cat = t.startsWith('enemy') ? ' c-enemy' : t.startsWith('player') ? ' c-player'
        : /^(mission|objective|checkpoint|dialogue)/.test(t) ? ' c-mission' : '';
      const line = h('div', { class: 'bmd-ev' + cat },
        h('span', { class: 'dim', text: String(e.tick).padStart(6) + ' ' }), h('b', { text: t }), ' ' + summarizePayload(e.payload, 64));
      let full = '';
      try { full = safeStringify(e.payload); } catch { full = ''; }
      line.title = full.length > 600 ? full.slice(0, 599) + '…' : full;
      frag.append(line);
    }
    ui.events.replaceChildren(frag);
    if (!rows.length) ui.events.append(h('div', { class: 'dim', text: hist.length ? 'no events match the filter' : 'no events yet' }));
    setText(ui.evCount, `${rows.length}/${hist.length}`);
  }

  function refreshSpawnGroups() {
    const sig = ctx.level?.id ?? '';
    if (sig === spawnSig) return;
    spawnSig = sig;
    const prev = ui.spawnSel.value;
    const groups = spawnGroupsFromMarkers(ctx.services?.level?.markersWithPrefix?.('sp_') || []);
    ui.spawnSel.replaceChildren(...groups.map((g) => h('option', { value: g.group, text: `${g.group}  (${g.count} markers)` })));
    if (!groups.length) ui.spawnSel.append(h('option', { value: '', text: 'no sp_ markers' }));
    else if (groups.some((g) => g.group === prev)) ui.spawnSel.value = prev;
  }

  // ------------------------------------------------------------- public API
  const api = {
    get state() { return ctx?.state; },
    get events() { return ctx?.events; },
    get tracker() { return ctx?.tracker; },
    get game() { return ctx?.game; },
    /** Deep copy of the full state. */
    snapshot: () => (ctx?.game?.snapshot ? ctx.game.snapshot() : JSON.parse(safeStringify(ctx.state))),
    /** hashState of the live state (same hash the tracker samples). */
    hash: () => hashState(ctx.state),
    /** Advance n sim ticks; works while paused. Returns {tick, hash}. */
    step: (n = 1) => debugStep(n),
    /** Dotted paths that differ between two snapshots (b defaults to now). */
    diff: (a, b) => diffState(a, b ?? api.snapshot()),
    /** Full trace object (tracker, events, snapshot) as exported by the Copy button. */
    trace: () => JSON.parse(traceJson()),
    /** Show/hide the overlay; no argument toggles. */
    toggle: (v) => setOverlay(v),
    saveSnapshot: () => { saveSnapshot(); return savedSnap ? { tick: savedSnap.tick, hash: savedSnap.hash } : null; },
    restoreSnapshot: () => { restoreSnapshot(); return hashState(ctx.state); },
  };

  return {
    name: 'debug',
    api,
    init(c) {
      ctx = c;
      if (typeof window === 'undefined') return;
      window.addEventListener('keydown', onKey);
      window.__BM_DEBUG__ = api;
    },
    onMissionLoad() {
      spawnSig = null; lastEvSig = ''; lastEvRef = null;
      if (ui) { say(ui.cheatStatus, ''); say(ui.timeStatus, ''); }
    },
    onCheckpointRestore(c) {
      // Checkpoint snapshots carry the debug flags from when they were taken; keep the live ones.
      if (debugRef && debugRef !== c.state.debug) c.state.debug = { ...(c.state.debug || {}), ...debugRef };
    },
    frame(c, frameDt = 0) {
      debugRef = c.state.debug;
      const want = !!debugRef?.overlay;
      if (want !== visible) setVisible(want);
      if (!visible) return;
      sampleRendererInfo();
      pushSpark();
      drawSpark();
      textClock += frameDt;
      slowClock += frameDt;
      if (slowClock >= SLOW_INTERVAL) { slowClock = 0; refreshSpawnGroups(); drawTimeline(); refreshMarkers(); }
      if (textClock >= TEXT_INTERVAL) { textClock = 0; refreshText(); refreshEvents(); }
    },
  };
}
