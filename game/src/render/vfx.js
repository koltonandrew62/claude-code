// STUB — owned by agent G4 (particles, tracers, muzzle flashes, impacts, explosions, decals).
export function createVfxSystem() { return { name: 'vfx', init(ctx) { ctx.services.vfx = { impact() {}, explosion() {}, tracer() {}, muzzleFlash() {} }; }, frame() {} }; }
