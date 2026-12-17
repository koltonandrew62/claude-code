// STUB — owned by agent O5 (interactables + pickups).
import { distXZ } from '../core/math.js';
export function createInteractionSystem() {
  return {
    name: 'interaction',
    init(ctx) { ctx.services.interact = { setEnabled(id, v) { const it = ctx.state.interactables.find((i) => i.id === id); if (it) it.enabled = v; } }; ctx.services.pickups = { spawn() {} }; },
    onMissionLoad(ctx, mission, level) {
      ctx.state.interactables = (level.interactables || []).map((d) => { const m = ctx.services.level.marker(d.marker) || { x: 0, y: 0, z: 0 }; return { id: d.id, kind: d.kind, pos: { x: m.x, y: m.y || 0, z: m.z }, radius: 2.2, duration: d.duration || 2, prompt: d.prompt || 'Interact', progress: 0, done: false, enabled: true }; });
    },
    update(ctx, dt) {
      const { state, input, events } = ctx; const p = state.player;
      p.nearbyInteractable = null;
      for (const it of state.interactables) {
        if (it.done || !it.enabled || distXZ(it.pos, p.pos) > it.radius) continue;
        p.nearbyInteractable = it.id;
        if (input.isDown('interact')) { it.progress += dt / it.duration; p.interacting = { id: it.id, progress: it.progress }; if (it.progress >= 1) { it.done = true; p.interacting = null; events.emit('interact:complete', { id: it.id, kind: it.kind }); } }
        else { it.progress = 0; p.interacting = null; }
      }
    },
  };
}
export function createPickupViewSystem() { return { name: 'pickupView', frame() {} }; }
