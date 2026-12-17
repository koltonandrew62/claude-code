// STUB — owned by agent A6 (debug overlay / state inspector, toggled with F3).
export function createDebugOverlaySystem() {
  let el, visible = false;
  return {
    name: 'debug',
    init(ctx) { el = document.createElement('pre'); el.id = 'debug-overlay'; el.style.display = 'none'; ctx.uiRoot.appendChild(el); },
    frame(ctx) {
      if (ctx.input.pressed('debug') || (ctx._debugKey && (ctx._debugKey = false))) {}
      if (visible !== !!ctx.state.debug.overlay) { visible = !!ctx.state.debug.overlay; el.style.display = visible ? 'block' : 'none'; }
      if (visible) el.textContent = JSON.stringify({ fps: ctx.loop.stats.fps, mode: ctx.state.mode, tick: ctx.state.time.tick, pos: ctx.state.player.pos }, null, 1);
    },
  };
}
