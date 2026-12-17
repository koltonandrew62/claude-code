// STUB — owned by agent O1. Player weapon handling (fire, reload, swap, ADS) as a sim system.
import { WEAPONS } from './weaponDefs.js';
import { createWeaponInstance, damageAtDistance } from './weaponLogic.js';
import { dirFromYawPitch } from '../core/math.js';
export function createWeaponSystem() {
  return {
    name: 'weapons',
    init(ctx) {
      ctx.services.weapons = {
        setLoadout(l) { const p = ctx.state.player; p.slots = [createWeaponInstance(l.primary), createWeaponInstance(l.secondary)]; p.currentSlot = 0; Object.assign(p.grenades, l.grenades || {}); },
        giveWeapon(id) { const p = ctx.state.player; p.slots[p.currentSlot] = createWeaponInstance(id); },
        refillAmmo() { for (const s of ctx.state.player.slots) s.reserve = WEAPONS[s.defId].reserveMax; },
        currentDef() { const p = ctx.state.player; return WEAPONS[p.slots[p.currentSlot]?.defId]; },
      };
    },
    onMissionLoad(ctx, mission) { ctx.services.weapons.setLoadout(mission.loadout || { primary: 'rifle', secondary: 'pistol' }); },
    update(ctx, dt) {
      const { state, input, events, world } = ctx; const p = state.player; const ws = p.weaponState;
      const slot = p.slots[p.currentSlot]; if (!slot || !p.alive) return; const def = WEAPONS[slot.defId];
      ws.cooldown = Math.max(0, ws.cooldown - dt);
      p.ads += ((input.isDown('ads') ? 1 : 0) - p.ads) * Math.min(1, dt / def.adsTime);
      if (ws.phase === 'reloading') { ws.timer -= dt; if (ws.timer <= 0) { const n = Math.min(def.magSize - slot.ammo, slot.reserve); slot.ammo += n; slot.reserve -= n; ws.phase = 'idle'; events.emit('weapon:reload:end', { weaponId: def.id }); } return; }
      if (input.pressed('weapon1') || input.pressed('weapon2') || input.pressed('swap')) {
        const next = input.pressed('weapon1') ? 0 : input.pressed('weapon2') ? 1 : 1 - p.currentSlot;
        if (next !== p.currentSlot && p.slots[next]) { p.currentSlot = next; ws.phase = 'idle'; events.emit('weapon:switched', { weaponId: p.slots[next].defId }); return; }
      }
      if ((input.pressed('reload') || slot.ammo === 0) && slot.ammo < def.magSize && slot.reserve > 0) { ws.phase = 'reloading'; ws.timer = ws.phaseDuration = slot.ammo ? def.reloadTime : def.reloadEmptyTime; events.emit('weapon:reload:start', { weaponId: def.id, empty: !slot.ammo }); return; }
      const wants = def.fireMode === 'auto' ? input.isDown('fire') : input.pressed('fire');
      if (wants && ws.cooldown <= 0 && slot.ammo > 0) {
        slot.ammo--; ws.cooldown = 60 / def.rpm; state.stats.shotsFired++; ws.lastShotTick = state.time.tick;
        const origin = { x: p.pos.x, y: p.pos.y + p.eyeHeight, z: p.pos.z };
        const dir = dirFromYawPitch(p.yaw, p.pitch);
        const hit = world.raycast(origin, dir, def.range, { enemies: true });
        events.emit('weapon:fired', { weaponId: def.id, shooter: 'player', origin, dir, hitPoint: hit.point, ads: p.ads > 0.5 });
        if (hit.hit) {
          const dmg = hit.type === 'enemy' ? damageAtDistance(def, hit.distance, hit.headshot) : 0;
          events.emit('hit', { attackerId: 'player', targetType: hit.type, targetId: hit.id, point: hit.point, normal: hit.normal, surface: hit.surface, damage: dmg, headshot: hit.headshot, weaponId: def.id });
          if (hit.type === 'enemy') state.stats.shotsHit++;
        }
        p.pitch += def.recoil.vertical * 0.006;
      }
    },
  };
}
