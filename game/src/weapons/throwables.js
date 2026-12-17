// STUB — owned by agent O4 (grenades, explosives, explosive barrels).
export const THROWABLES = { frag: { fuse: 3, radius: 7, damage: 160 }, flash: { fuse: 1.6, radius: 12, damage: 0 } };
export function createThrowableSystem() {
  return { name: 'throwables', init(ctx) { ctx.services.throwables = { throw() {}, spawnExplosion(pos, opts = {}) { ctx.events.emit('explosion', { position: pos, radius: opts.radius || 6, damage: opts.damage || 120, source: opts.source || 'world' }); } }; }, update() {} };
}
export function createThrowableViewSystem() { return { name: 'throwablesView', frame() {} }; }
