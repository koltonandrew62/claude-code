// Fixed-timestep game loop: simulation runs at a constant rate (default 60 Hz),
// rendering runs once per animation frame with an interpolation alpha.
// `step(n)` advances the simulation deterministically without rendering (tests).
export function createLoop({ fixedDt = 1 / 60, maxSubSteps = 6, update, render, now }) {
  const clock = now || (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const raf = typeof requestAnimationFrame !== 'undefined' ? requestAnimationFrame : (fn) => setTimeout(() => fn(clock()), 16);
  const caf = typeof cancelAnimationFrame !== 'undefined' ? cancelAnimationFrame : clearTimeout;
  let running = false, handle = 0, last = 0, acc = 0;
  const stats = { fps: 0, frameMs: 0, updateMs: 0, renderMs: 0, ticks: 0, frames: 0, droppedTicks: 0 };
  let fpsAcc = 0, fpsFrames = 0;

  function frame(t) {
    if (!running) return;
    handle = raf(frame);
    let dt = (t - last) / 1000;
    last = t;
    if (!(dt > 0)) dt = 0;
    if (dt > 0.25) dt = 0.25;           // tab was hidden: don't spiral
    acc += dt * api.timeScale;
    const u0 = clock();
    let n = 0;
    while (acc >= fixedDt && n < maxSubSteps) { update(fixedDt); acc -= fixedDt; n++; stats.ticks++; }
    if (n === maxSubSteps && acc >= fixedDt) { stats.droppedTicks += Math.floor(acc / fixedDt); acc = 0; }
    const u1 = clock();
    render(acc / fixedDt, dt);
    const r1 = clock();
    stats.updateMs = u1 - u0;
    stats.renderMs = r1 - u1;
    stats.frameMs = dt * 1000;
    stats.frames++;
    fpsAcc += dt; fpsFrames++;
    if (fpsAcc >= 0.5) { stats.fps = Math.round(fpsFrames / fpsAcc); fpsAcc = 0; fpsFrames = 0; }
  }

  const api = {
    fixedDt,
    stats,
    /** Simulation speed multiplier (debug slow motion). Rendering is unaffected. */
    timeScale: 1,
    get running() { return running; },
    start() { if (running) return; running = true; last = clock(); acc = 0; handle = raf(frame); },
    stop() { running = false; caf(handle); },
    /** Advance the simulation n fixed ticks synchronously (no rendering). */
    step(n = 1) { for (let i = 0; i < n; i++) { update(fixedDt); stats.ticks++; } },
  };
  return api;
}
