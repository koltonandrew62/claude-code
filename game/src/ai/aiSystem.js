// STUB — owned by agent A1 (enemy AI).
import { ENEMY_TYPES } from './enemyTypes.js';
import { allocId } from '../core/state.js';
export function createAISystem() {
  return {
    name: 'ai',
    init(ctx) {
      const { state, events } = ctx;
      const spawnEnemy = (type, pos, yaw = 0, group = null) => {
        const t = ENEMY_TYPES[type] || ENEMY_TYPES.rifleman; const id = allocId(state, 'en');
        state.enemies.push({ id, type, group, pos: { ...pos }, prevPos: { ...pos }, vel: { x: 0, y: 0, z: 0 }, yaw, aimPitch: 0, hp: t.hp, maxHp: t.hp, armor: t.armor, alive: true, state: 'idle', stance: 'stand', weaponId: t.weaponId, alert: 0, anim: { move: 0, aiming: false, firing: false, reloading: false, hitTick: -1, hitDir: null, deathTick: -1, deathKind: 'normal' } });
        events.emit('enemy:spawned', { id, type, group }); return id;
      };
      ctx.services.ai = {
        spawnEnemy,
        spawnGroup(group, opts = {}) { const ms = ctx.services.level.markersWithPrefix(`sp_${group}_`).slice(0, opts.count ?? 99); return ms.map((m) => spawnEnemy(opts.enemyType || 'rifleman', { x: m.x, y: m.y || 0, z: m.z }, m.yaw || 0, group)); },
        aliveCount(group) { return state.enemies.filter((e) => e.alive && (!group || e.group === group)).length; },
        alertAll(group) { for (const e of state.enemies) if (!group || e.group === group) e.alert = 1; },
        killAll(group) { for (const e of state.enemies) if (e.alive && (!group || e.group === group)) { e.alive = false; e.hp = 0; } },
      };
      events.on('hit', (h) => {
        if (h.targetType !== 'enemy') return; const e = state.enemies.find((x) => x.id === h.targetId); if (!e || !e.alive) return;
        e.hp -= h.damage * (1 - e.armor); e.anim.hitTick = state.time.tick; e.alert = 1;
        events.emit('enemy:damaged', { id: e.id, damage: h.damage, headshot: h.headshot, hp: e.hp });
        if (e.hp <= 0) { e.alive = false; e.state = 'dead'; e.anim.deathTick = state.time.tick; state.stats.kills++; if (h.headshot) state.stats.headshots++; events.emit('enemy:killed', { id: e.id, type: e.type, group: e.group, headshot: h.headshot, by: h.attackerId, position: { ...e.pos }, weaponId: h.weaponId }); }
      });
    },
    update(ctx) { for (const e of ctx.state.enemies) e.prevPos = { ...e.pos }; },
  };
}
