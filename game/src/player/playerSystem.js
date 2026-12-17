// STUB — owned by agent A4 (player controller & physics).
import { rightFromYaw, clamp } from '../core/math.js';
import { PLAYER_RADIUS, STAND_HEIGHT, CROUCH_HEIGHT } from '../physics/world.js';
export function createPlayerSystem() {
  return {
    name: 'player',
    update(ctx, dt) {
      const { state, input, world, events } = ctx;
      const p = state.player;
      p.prevPos = { ...p.pos };
      if (!p.alive) return;
      const look = input.consumeLook();
      const sens = 0.0022 * state.settings.sensitivity;
      p.yaw -= look.x * sens;
      p.pitch = clamp(p.pitch - look.y * sens * (state.settings.invertY ? -1 : 1), -1.45, 1.45);
      const f = (input.isDown('forward') ? 1 : 0) - (input.isDown('back') ? 1 : 0);
      const s = (input.isDown('right') ? 1 : 0) - (input.isDown('left') ? 1 : 0);
      const fwd = { x: -Math.sin(p.yaw), z: -Math.cos(p.yaw) }, rt = rightFromYaw(p.yaw);
      p.sprinting = input.isDown('sprint') && f > 0;
      const speed = p.sprinting ? 6.4 : 4.2;
      let mx = fwd.x * f + rt.x * s, mz = fwd.z * f + rt.z * s;
      const l = Math.hypot(mx, mz) || 1; mx /= l; mz /= l;
      if (!f && !s) { mx = 0; mz = 0; }
      p.vel.x = mx * speed; p.vel.z = mz * speed;
      if (p.grounded && input.pressed('jump')) { p.vel.y = 5.2; events.emit('player:jump', {}); }
      p.vel.y -= 18 * dt;
      const h = p.stance === 'crouch' ? CROUCH_HEIGHT : STAND_HEIGHT;
      const r = world.moveCapsule(p.pos, PLAYER_RADIUS, h, { x: p.vel.x * dt, y: p.vel.y * dt, z: p.vel.z * dt });
      p.pos = r.pos; if (r.grounded && p.vel.y < 0) p.vel.y = 0; p.grounded = r.grounded;
      p.moveSpeed = Math.hypot(p.vel.x, p.vel.z);
      p.eyeHeight = h - 0.15;
    },
  };
}
