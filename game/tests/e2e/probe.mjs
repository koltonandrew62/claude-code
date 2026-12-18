// In-page probes for the browser suites. Every exported function here is passed
// to page.evaluate(), which serialises its source: they must stay self-contained
// (no imports, no outer variables) and only touch window.__GAME__ / the DOM.

/** Installs window.__E2E__: per-frame draw-call capture, event counters, frame waits, sampling. */
export function installProbe() {
  const game = window.__GAME__;
  if (!game) return { ok: false, reason: 'window.__GAME__ missing: ' + (document.getElementById('boot-status')?.textContent || 'no boot status') };
  if (window.__E2E__) return { ok: true, reused: true, hooked: window.__E2E__.hooked };
  const ctx = game.ctx;
  const E = { frame: { calls: 0, triangles: 0, n: 0 }, maxCalls: 0, events: {}, hooked: false };
  window.__E2E__ = E;

  // Draw calls: three.js resets renderer.info on every render() call (scene, viewmodel,
  // post passes), so wrap the whole gfx.render and accumulate one frame's worth.
  const gfx = ctx.gfx;
  const r = gfx && gfx.renderer;
  if (gfx && typeof gfx.render === 'function' && r && r.info) {
    const orig = gfx.render;
    gfx.render = function (...args) {
      const prev = r.info.autoReset;
      r.info.autoReset = false;
      r.info.reset();
      try { return orig.apply(this, args); } finally {
        E.frame = { calls: r.info.render.calls, triangles: r.info.render.triangles, n: E.frame.n + 1 };
        if (E.frame.calls > E.maxCalls) E.maxCalls = E.frame.calls;
        r.info.autoReset = prev;
      }
    };
    E.hooked = true;
  }

  game.events.on('*', (p, type) => {
    E.events[type] = (E.events[type] || 0) + 1;
    if (type === 'weapon:fired' && p && p.shooter === 'player') E.events['weapon:fired(player)'] = (E.events['weapon:fired(player)'] || 0) + 1;
  });
  E.reset = () => { E.events = {}; E.maxCalls = 0; };

  /** Resolve after the game has rendered n more frames (or timeout). */
  E.frames = (n = 1, timeoutMs = 8000) => new Promise((resolve) => {
    const stats = game.loop.stats;
    const start = stats.frames;
    const t0 = performance.now();
    const tick = () => {
      if (stats.frames >= start + n) return resolve({ ok: true, ms: performance.now() - t0 });
      if (performance.now() - t0 > timeoutMs) return resolve({ ok: false, ms: performance.now() - t0 });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  /** Sample game.loop.stats once per rendered frame for `ms` wall milliseconds. */
  E.sample = (ms) => new Promise((resolve) => {
    const stats = game.loop.stats;
    let last = stats.frames;
    const rows = [];
    const t0 = performance.now();
    const dropped0 = stats.droppedTicks;
    const tick = () => {
      if (stats.frames !== last) {
        last = stats.frames;
        rows.push([stats.frameMs, stats.updateMs, stats.renderMs, E.frame.calls, E.frame.triangles]);
      }
      if (performance.now() - t0 >= ms) return resolve({ rows, wallMs: performance.now() - t0, droppedTicks: stats.droppedTicks - dropped0 });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  /** Cinematics run on frame time, so stepping the sim does not end them: skip via cameraFx, else wait. */
  E.leaveCutscene = async (maxMs = 20000) => {
    const t0 = performance.now();
    let skips = 0, lastSkip = -1e9;
    while (game.state.mode === 'cutscene' && performance.now() - t0 < maxMs) {
      await E.frames(1, 5000);
      const now = performance.now();
      const skip = ctx.services.cameraFx?.skipCinematic;
      if (typeof skip === 'function' && now - t0 > 800 && now - lastSkip > 700 && skips < 6) { try { skip(); } catch {} skips++; lastSkip = now; }
    }
    return { ms: Math.round(performance.now() - t0), skips, mode: game.state.mode };
  };

  E.rendererInfo = () => {
    const out = {};
    try {
      const rr = ctx.gfx?.renderer;
      if (rr) {
        out.geometries = rr.info.memory.geometries;
        out.textures = rr.info.memory.textures;
        out.programs = rr.info.programs ? rr.info.programs.length : null;
        out.pixelRatio = rr.getPixelRatio();
        const gl = rr.getContext();
        out.drawingBuffer = `${gl.drawingBufferWidth}x${gl.drawingBufferHeight}`;
        out.shadows = !!rr.shadowMap?.enabled;
      }
    } catch (e) { out.error = String(e && e.message || e); }
    try { if (performance.memory) out.jsHeapMB = Math.round(performance.memory.usedJSHeapSize / 1048576); } catch {}
    return out;
  };

  E.glString = () => {
    try {
      const gl = ctx.gfx.renderer.getContext();
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    } catch (e) { return 'unknown'; }
  };
  return { ok: true, hooked: E.hooked, gl: E.glString(), running: !!game.loop.running };
}

/**
 * Lists visible clickable UI elements and tags each with data-e2e-idx so Node can
 * click it with a trusted Playwright click. Returns game mode + candidates.
 */
export function scanUi() {
  const game = window.__GAME__;
  document.querySelectorAll('[data-e2e-idx]').forEach((el) => el.removeAttribute('data-e2e-idx'));
  const visible = (el) => {
    if (!el.getClientRects().length) return false;
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    }
    return true;
  };
  const sel = '[data-action], button, [role="button"], [data-m], [data-mission], [data-mission-id]';
  const items = [];
  let i = 0;
  for (const el of document.querySelectorAll(sel)) {
    if (el.id === 'game' || !visible(el)) continue;
    el.setAttribute('data-e2e-idx', String(i));
    items.push({
      idx: i++,
      action: el.getAttribute('data-action') || null,
      mission: el.getAttribute('data-mission') || el.getAttribute('data-mission-id') || el.getAttribute('data-m') || el.getAttribute('data-id') || null,
      id: el.id || null,
      text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60),
      disabled: !!(el.disabled || el.getAttribute('aria-disabled') === 'true' || el.classList.contains('locked') || el.classList.contains('disabled')),
    });
  }
  const screens = [...new Set([...document.querySelectorAll('[data-screen]')].filter(visible).map((el) => el.getAttribute('data-screen')))];
  return { mode: game?.state.mode ?? null, missionId: game?.state.missionId ?? null, screens, items };
}

/**
 * Drives the player with the virtual input layer for script.seconds of SIM time,
 * stepping the simulation tick by tick and yielding a real rendered frame every
 * `chunkTicks`. Returns observations; assertions are made in Node.
 */
export async function driveMission({ script, chunkTicks = 15, frameTimeoutMs = 8000, nonFiniteSrc }) {
  const game = window.__GAME__;
  const E = window.__E2E__;
  const st = game.state;
  const input = game.input;
  const res = { resumed: 0, framesRendered: 0, frameStalls: 0, endedEarly: null, cutsceneTicks: 0 };
  const p0 = { ...st.player.pos };
  const yaw0 = st.player.yaw;
  const shots0 = st.stats.shotsFired || 0;
  const gren0 = st.stats.grenadesThrown || 0;
  let maxAds = 0, maxDist = 0, minHp = st.player.hp;
  const total = Math.round(script.seconds * 60);
  let held = new Set();
  let skipFrames = false;
  const tickBefore = st.time.tick;
  const t0 = performance.now();
  for (let t = 0; t < total; t++) {
    if (st.mode === 'paused') { game.resume(); res.resumed++; }
    if (st.mode !== 'playing' && st.mode !== 'cutscene') { res.endedEarly = { atSec: +(t / 60).toFixed(2), mode: st.mode, reason: st.mission?.failReason || null }; break; }
    if (st.mode === 'cutscene') res.cutsceneTicks++;
    const sec = t / 60;
    const want = new Set(script.holds.filter((h) => sec >= h.from && sec < h.to).map((h) => h.a));
    for (const a of held) if (!want.has(a)) input.setVirtual(a, false);
    for (const a of want) if (!held.has(a)) input.setVirtual(a, true);
    held = want;
    for (const tp of script.taps) if (Math.round(tp.at * 60) === t) input.tapVirtual(tp.a);
    for (const l of script.look) if (sec >= l.from && sec < l.to) input.injectLook(l.dx, l.dy);
    game.step(1);
    const p = st.player;
    maxAds = Math.max(maxAds, Number(p.ads) || 0);
    if (Number.isFinite(p.hp)) minHp = Math.min(minHp, p.hp);
    const d = Math.hypot((p.pos?.x ?? NaN) - p0.x, (p.pos?.z ?? NaN) - p0.z);
    if (Number.isFinite(d)) maxDist = Math.max(maxDist, d);
    if ((t + 1) % chunkTicks === 0 && !skipFrames) {
      const f = await E.frames(1, frameTimeoutMs);
      if (f.ok) res.framesRendered++; else { res.frameStalls++; if (res.frameStalls >= 2) skipFrames = true; }
    }
  }
  input.clearVirtual();
  if (!skipFrames) { const f = await E.frames(2, frameTimeoutMs); if (f.ok) res.framesRendered += 2; else res.frameStalls++; }
  const findNonFinite = (0, eval)('(' + nonFiniteSrc + ')');
  const p = st.player;
  res.driveMs = Math.round(performance.now() - t0);
  res.tick = { before: tickBefore, after: st.time.tick };
  res.pos = p.pos ? { x: p.pos.x, y: p.pos.y, z: p.pos.z } : null;
  res.posFinite = !!p.pos && [p.pos.x, p.pos.y, p.pos.z].every(Number.isFinite);
  res.nonFinite = findNonFinite(st, 20);
  res.objectives = (st.objectives || []).map((o) => ({ id: o.id, text: o.text, status: o.status }));
  res.mode = st.mode;
  res.observations = {
    moved: +maxDist.toFixed(2),
    yawDelta: +Math.abs((p.yaw || 0) - yaw0).toFixed(3),
    maxAds: +maxAds.toFixed(2),
    minHp,
    playerShots: Math.max(E.events['weapon:fired(player)'] || 0, (st.stats.shotsFired || 0) - shots0),
    reloads: E.events['weapon:reload:start'] || 0,
    grenades: Math.max(E.events['grenade:thrown'] || 0, (st.stats.grenadesThrown || 0) - gren0),
    enemies: (st.enemies || []).length,
    enemiesAlive: (st.enemies || []).filter((e) => e.alive).length,
  };
  res.events = { ...E.events };
  res.callsMax = E.hooked ? E.maxCalls : (game.ctx.gfx?.renderer?.info?.render?.calls ?? null);
  res.lastFrame = { ...E.frame };
  res.fps = game.loop.stats.fps;
  return res;
}
