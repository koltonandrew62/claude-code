// STUB — owned by agent A5 (mission director).
import { distXZ } from '../core/math.js';
export function createMissionSystem() {
  let interacted = new Set();
  const sys = {
    name: 'mission',
    init(ctx) { ctx.events.on('interact:complete', (e) => interacted.add(e.id)); ctx.services.mission = { currentStep: () => ctx.mission?.steps[ctx.state.mission.stepIndex] }; },
    onMissionLoad(ctx, mission) { interacted = new Set(); sys.startStep(ctx, 0); },
    startStep(ctx, i) {
      const { state, mission } = ctx; state.mission.stepIndex = i; state.mission.stepTime = 0;
      const step = mission.steps[i]; if (!step) return;
      const m = step.marker ? ctx.services.level.marker(step.marker) : null;
      state.objectives.push({ id: step.id, text: step.objective, status: 'active', marker: m ? { x: m.x, y: (m.y || 0) + 1.5, z: m.z } : null });
      ctx.events.emit('objective:added', { id: step.id, text: step.objective });
      for (const a of step.onStart || []) if (a.type === 'spawn') ctx.services.ai.spawnGroup(a.group, a);
    },
    check(ctx, c) {
      const { state } = ctx;
      switch (c.type) {
        case 'reachMarker': { const m = ctx.services.level.marker(c.marker); return m && distXZ(m, state.player.pos) <= (c.radius || 4); }
        case 'interact': return interacted.has(c.id);
        case 'killAll': return ctx.services.ai.aliveCount(c.group) === 0;
        case 'timer': return state.mission.stepTime >= c.seconds;
        default: return false;
      }
    },
    update(ctx, dt) {
      const { state, mission } = ctx; if (!mission || state.mission.complete) return;
      state.mission.stepTime += dt;
      const step = mission.steps[state.mission.stepIndex]; if (!step) return;
      if (sys.check(ctx, step.complete)) {
        const o = state.objectives.find((x) => x.id === step.id); if (o) o.status = 'complete';
        ctx.events.emit('objective:completed', { id: step.id });
        if (state.mission.stepIndex + 1 >= mission.steps.length) ctx.services.game.completeMission();
        else sys.startStep(ctx, state.mission.stepIndex + 1);
      }
    },
  };
  return sys;
}
