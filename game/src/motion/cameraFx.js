// STUB — owned by agent M3 (camera placement, shake, FOV, cinematics).
export function createCameraFxSystem() {
  return {
    name: 'cameraFx',
    init(ctx) { ctx.services.cameraFx = { addTrauma() {}, kickFov() {}, playCinematic(opts, done) { done?.(); } }; },
    frame(ctx, dt, alpha) {
      const p = ctx.state.player, cam = ctx.camera;
      cam.position.set(p.prevPos.x + (p.pos.x - p.prevPos.x) * alpha, p.prevPos.y + (p.pos.y - p.prevPos.y) * alpha + p.eyeHeight, p.prevPos.z + (p.pos.z - p.prevPos.z) * alpha);
      cam.rotation.set(p.pitch, p.yaw, 0, 'YXZ');
      const fov = ctx.state.settings.fov + (55 - ctx.state.settings.fov) * p.ads * 0.4;
      if (Math.abs(cam.fov - fov) > 0.01) { cam.fov = fov; cam.updateProjectionMatrix(); }
    },
  };
}
