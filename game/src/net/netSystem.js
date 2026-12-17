// STUB — owned by agent B2 (backend client, achievements, leaderboards).
// Sim-safe: no DOM at import time; network only when !ctx.headless.
export function createNetSystem() {
  return {
    name: 'net',
    init(ctx) {
      ctx.services.backend = { online: false, submitRun: async () => null, getLeaderboard: async () => [], saveCloud: async () => null, loadCloud: async () => null };
      ctx.services.achievements = { list: () => [], unlocked: () => [] };
    },
  };
}
