// STUB — owned by agent A3 (HUD).
export function createHudSystem() {
  let el;
  return {
    name: 'hud',
    init(ctx) { el = document.createElement('div'); el.id = 'hud'; ctx.uiRoot.appendChild(el); },
    frame(ctx) {
      const s = ctx.state; el.style.display = s.mode === 'playing' ? 'block' : 'none'; if (s.mode !== 'playing') return;
      const p = s.player, w = p.slots[p.currentSlot], obj = s.objectives.filter((o) => o.status === 'active').map((o) => o.text).join(' / ');
      el.textContent = `HP ${Math.round(p.hp)}  |  ${w ? `${w.defId} ${w.ammo}/${w.reserve}` : ''}  |  ${obj}`;
    },
  };
}
