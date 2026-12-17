// Enemy AI system (owned by A1). Simulation only: headless-safe, seeded ctx.rng only.
// Persistent per-enemy data lives in state.enemies[i] (contract fields + e.ai); group /
// squad data in state.ai (created on mission load). Nav grid + path cache are derived
// caches rebuilt in onMissionLoad / onCheckpointRestore.
//
// Behaviour summary
//  idle/patrol near spawn -> 'alert' (investigate a noise or a glimpse) -> 'combat'
//  combat tactics: cover (hide/peek cycles, burst fire, suppressive fire at last known
//  position), rush (shotgunners), advance (heavies), hold + aim telegraph (snipers),
//  command (officers buff and alert their group), flank (alternative route when the
//  player camps), push (player reloading), evade (player frag nearby), retreat (low hp),
//  grenades at campers (rate limited per group), 'search' when contact is lost.
import { ENEMY_TYPES, AI_WEAPONS, difficultyOf, baseSpread, composeGroup } from './enemyTypes.js';
import { NavGrid } from './navGrid.js';
import { visionFactor, WEATHER_HEARING, enemyEye, playerPoints, sightTest, segmentPointDist } from './perception.js';
import { allocId } from '../core/state.js';
import { clamp, wrapAngle, yawTo, distXZ } from '../core/math.js';
import * as PHYS from '../physics/world.js';
import * as WD from '../weapons/weaponDefs.js';

const ENEMY_R = PHYS.ENEMY_RADIUS ?? 0.35;
const STAND_H = PHYS.STAND_HEIGHT ?? 1.8;
const CROUCH_H = PHYS.CROUCH_HEIGHT ?? 1.15;
const GRAVITY = 18;
const PERCEPT_EVERY = 4;          // ticks between sight checks per enemy (staggered)
const THINK_EVERY = 12;           // ticks between tactical decisions per enemy (staggered)
const MAX_PATHS_PER_TICK = 4;     // time-sliced pathfinding budget
const MAX_COVER_SEARCHES_PER_TICK = 2;
const PATH_NODE_CAP = 7000;
const COMBAT_STATES = new Set(['combat', 'cover', 'flank']);
const BARK_CD = { spotted: 5, lost: 8, reloading: 7, grenade: 3, hurt: 2.5, flank: 7, suppress: 8, allyDown: 4, idle: 25, alerted: 6, search: 10, retreat: 6 };

const len2 = (x, z) => Math.hypot(x, z);
const v = (p) => ({ x: p.x, y: p.y, z: p.z });

export function createAISystem() {
  let nav = null;
  const pathCache = new Map();
  let explosionTick = -1;
  let coverBudget = 0;

  // ---------------------------------------------------------------- helpers
  function meta(state) {
    if (!state.ai || typeof state.ai !== 'object') {
      state.ai = {
        groups: {}, pathCursor: 0, barkGlobal: 0, barkCat: {}, barkLast: {},
        player: { campPos: null, campSince: 0, fireTick: -9999, suppressed: false, reloadUntil: -1 },
        grenadeGlobal: 0,
      };
    }
    return state.ai;
  }
  function grp(state, g) {
    const A = meta(state); const k = g ?? '_';
    if (!A.groups[k]) A.groups[k] = { lastKnown: null, lastSeenTick: -99999, alertTick: -1, grenadeCd: 0, flankCd: 0, buffUntil: -1, commandCd: 0, spawnCursor: 0, idleBarkTick: 0, officerDownTick: -1, lostBarked: false };
    return A.groups[k];
  }
  const typeOf = (e) => ENEMY_TYPES[e.type] || ENEMY_TYPES.rifleman;
  const weaponOf = (e) => AI_WEAPONS[e.weaponId] || AI_WEAPONS[typeOf(e).weaponId] || AI_WEAPONS.rifle;
  const isStunned = (state, e) => {
    const s = e.stunnedUntil;
    if (s == null || !(s > 0)) return false;
    if (s > state.time.tick) return true;
    // tolerate seconds-based values written by other systems
    return s > state.time.simTime && s - state.time.simTime < 10;
  };
  const heightOf = (e) => (e.stance === 'crouch' ? CROUCH_H : STAND_H);

  function buildNav(ctx) {
    const b = ctx.world.bounds || { min: { x: -100, y: -10, z: -100 }, max: { x: 100, y: 50, z: 100 } };
    nav = new NavGrid(ctx.world.colliders || [], b, { radius: ENEMY_R + 0.05 });
    pathCache.clear();
  }

  function bark(ctx, e, cat, chance = 1, force = false) {
    const lines = ctx.campaign?.barks?.enemy?.[cat];
    if (!lines || !lines.length || !e) return false;
    const { state, rng } = ctx; const A = meta(state); const tick = state.time.tick;
    if (!force && tick < A.barkGlobal) return false;
    if (tick < (A.barkCat[cat] || 0)) return false;
    if (tick < (e.ai?.nextBark || 0)) return false;
    if (chance < 1 && !rng.chance(chance)) return false;
    let idx = Math.floor(rng.next() * lines.length);
    if (lines.length > 1 && idx === A.barkLast[cat]) idx = (idx + 1) % lines.length;
    A.barkLast[cat] = idx;
    A.barkGlobal = tick + 66;
    A.barkCat[cat] = tick + Math.round((BARK_CD[cat] ?? 5) * 60);
    if (e.ai) e.ai.nextBark = tick + 210;
    ctx.events.emit('bark', { speaker: 'enemy', line: lines[idx], position: { x: e.pos.x, y: e.pos.y + 1.6, z: e.pos.z }, id: e.id, category: cat });
    return true;
  }

  function requestPath(e, goal, force = false) {
    const ai = e.ai;
    if (!goal) { ai.goal = null; ai.path = null; ai.pathReq = false; return; }
    if (!force && ai.goal && distXZ(ai.goal, goal) < 0.9 && (ai.path || ai.pathReq)) return;
    ai.goal = { x: goal.x, y: goal.y ?? 0, z: goal.z };
    ai.pathReq = true;
  }

  function computePath(ctx, e) {
    const ai = e.ai; ai.pathReq = false;
    if (!ai.goal) { ai.path = null; return; }
    if (!nav) { ai.path = [v(ai.goal)]; ai.pathIdx = 0; return; }
    const tick = ctx.state.time.tick;
    const sc = nav.cellAt(e.pos.x, e.pos.z), gc = nav.cellAt(ai.goal.x, ai.goal.z);
    if (sc >= 0 && sc === gc) { ai.path = [v(ai.goal)]; ai.pathIdx = 0; return; }
    if (sc >= 0 && Math.abs((nav.floor[sc] ?? 0) - e.pos.y) < 0.6 && nav.walkLine(e.pos.x, e.pos.z, ai.goal.x, ai.goal.z)) { ai.path = [v(ai.goal)]; ai.pathIdx = 0; return; }
    const key = ai.avoid ? null : `${sc}:${gc}`;
    const hit = key && pathCache.get(key);
    if (hit && tick - hit.tick < 150) { ai.path = hit.points.map(v); ai.pathIdx = 0; return; }
    const r = nav.findPath(e.pos, ai.goal, { maxNodes: PATH_NODE_CAP, avoid: ai.avoid || null });
    ai.avoid = null;
    if (!r || !r.points.length) { ai.path = null; ai.pathFail = (ai.pathFail || 0) + 1; return; }
    ai.pathFail = 0;
    ai.path = r.points.map((p) => ({ x: +p.x.toFixed(3), y: +p.y.toFixed(3), z: +p.z.toFixed(3) }));
    ai.pathIdx = 0;
    if (key) {
      pathCache.set(key, { tick, points: ai.path });
      if (pathCache.size > 96) pathCache.delete(pathCache.keys().next().value);
    }
  }

  function processPathRequests(ctx) {
    const { state } = ctx; const A = meta(state); const list = state.enemies; const n = list.length;
    if (!n) return;
    let done = 0;
    for (let k = 0; k < n && done < MAX_PATHS_PER_TICK; k++) {
      const idx = (A.pathCursor + k) % n; const e = list[idx];
      if (!e.alive || !e.ai?.pathReq) continue;
      computePath(ctx, e); done++;
      A.pathCursor = (idx + 1) % n;
    }
  }

  function nearestPoint(e, x, z, maxR = 4) {
    if (!nav) return { x, y: e.pos.y, z };
    const c = nav.cellAt(e.pos.x, e.pos.z);
    const comp = c >= 0 && nav.walkable(c) ? nav.comp[c] : -1;
    const i = nav.nearestWalkable(x, z, maxR, comp);
    return i >= 0 ? nav.cellPos(i) : null;
  }

  // ---------------------------------------------------------------- spawning
  function makeEnemy(ctx, type, pos, yaw, group) {
    const { state, rng } = ctx;
    const tId = ENEMY_TYPES[type] ? type : 'rifleman'; const T = ENEMY_TYPES[tId];
    const W = AI_WEAPONS[T.weaponId] || AI_WEAPONS.rifle;
    const id = allocId(state, 'en');
    const p = { x: pos.x, y: pos.y || 0, z: pos.z };
    return {
      id, type: tId, group: group ?? null, pos: { ...p }, prevPos: { ...p }, vel: { x: 0, y: 0, z: 0 },
      yaw: yaw || 0, aimPitch: 0, hp: T.hp, maxHp: T.hp, armor: T.armor, alive: true,
      state: 'idle', stance: 'stand', weaponId: T.weaponId, alert: 0, stunnedUntil: 0,
      anim: { move: 0, aiming: false, firing: false, reloading: false, hitTick: -1, hitDir: null, deathTick: -1, deathKind: 'normal', throwTick: -1, telegraph: 0 },
      ai: {
        home: { ...p }, homeYaw: yaw || 0, patrol: rng.chance(T.patrolChance), wanderT: rng.range(1, 5), lookPhase: rng.range(0, 6.28),
        goal: null, path: null, pathIdx: 0, pathReq: false, avoid: null, stuckT: 0, speedMul: 0.4,
        lastKnown: null, lastSeenTick: -99999, seeing: false, seeZone: null, trackT: 0, reactT: 0,
        ammo: W.mag, reloadT: 0, burstLeft: 0, shotCd: 0, burstCd: rng.range(0.2, 0.8), fireFlash: 0,
        tactic: null, tacticT: 0, cover: null, phase: null, phaseT: 0, peeks: 0, retreated: false,
        suppression: 0, flinchT: 0, nextBark: 0, investigate: null, searchT: 0, pendingAlert: null,
        thinkNow: false, telegraph: 0, telegraphing: false, evadedProj: null, wantFire: false, suppressFire: false,
      },
    };
  }

  function spawnEnemy(ctx, type, pos, yaw = 0, group = null, opts = {}) {
    const { state, events } = ctx;
    meta(state);
    const e = makeEnemy(ctx, type, pos, yaw, group);
    state.enemies.push(e);
    events.emit('enemy:spawned', { id: e.id, type: e.type, group: e.group });
    if (opts.alert) enterCombat(ctx, e, v(state.player.pos), 0.4, false);
    return e.id;
  }

  // ---------------------------------------------------------------- alert flow
  function enterCombat(ctx, e, knownPos, reactMul = 1, fromSight = false) {
    const { state, events } = ctx; const T = typeOf(e); const D = difficultyOf(state); const tick = state.time.tick;
    const was = e.state;
    if (knownPos) e.ai.lastKnown = v(knownPos);
    e.alert = 1;
    e.ai.pendingAlert = null;
    if (COMBAT_STATES.has(was)) return;
    e.state = 'combat';
    e.ai.tactic = null; e.ai.thinkNow = true; e.ai.searchT = 0;
    e.ai.reactT = Math.max(e.ai.reactT, T.reaction * D.reaction * reactMul);
    const g = grp(state, e.group);
    if (knownPos && (fromSight || !g.lastKnown)) { g.lastKnown = v(knownPos); }
    if (fromSight) g.lastSeenTick = tick;
    g.lostBarked = false;
    if (g.alertTick < 0) g.alertTick = tick;
    events.emit('enemy:alerted', { id: e.id, group: e.group, position: v(e.pos), type: e.type });
    if (fromSight) bark(ctx, e, 'spotted');
    else bark(ctx, e, 'alerted', 0.5);
    propagate(ctx, e, knownPos);
  }

  function propagate(ctx, src, knownPos) {
    const { state, world } = ctx; const D = difficultyOf(state); const tick = state.time.tick;
    const officer = src.type === 'officer';
    const g = grp(state, src.group);
    const hasOfficer = state.enemies.some((o) => o.alive && o.type === 'officer' && o.group === src.group && o.group != null);
    const radius = officer ? (typeOf(src).commandRadius || 40) : 24;
    if (officer) g.buffUntil = tick + 20 * 60;
    for (const o of state.enemies) {
      if (!o.alive || o === src || COMBAT_STATES.has(o.state) || o.ai.pendingAlert) continue;
      const d = distXZ(o.pos, src.pos);
      const sameGroup = o.group != null && o.group === src.group;
      if (!(sameGroup && d < 60) && d > radius) continue;
      if (!sameGroup && d > 12 && !world.lineOfSight(enemyEye(o), enemyEye(src))) continue;
      let delay = ctx.rng.range(0.45, 1.25) * D.alertDelay * (officer || hasOfficer ? 0.5 : 1) + d * 0.015;
      o.ai.pendingAlert = { tick: tick + Math.round(delay * 60), pos: knownPos ? v(knownPos) : v(src.pos) };
    }
  }

  function becomeAlert(ctx, e, pos, level = 0.55) {
    if (COMBAT_STATES.has(e.state)) return;
    e.alert = Math.max(e.alert, level);
    const target = nearestPoint(e, pos.x, pos.z, 6) || v(pos);
    e.ai.investigate = v(target);
    if (e.state !== 'alert') {
      e.state = 'alert'; e.ai.phase = 'go'; e.ai.phaseT = 0;
      bark(ctx, e, 'alerted', 0.6);
    }
    requestPath(e, target, true);
  }

  // ---------------------------------------------------------------- perception
  function perceive(ctx, e, dtP) {
    const { state, world } = ctx; const p = state.player; const T = typeOf(e); const D = difficultyOf(state); const tick = state.time.tick;
    const ai = e.ai; const A = meta(state);
    const combat = COMBAT_STATES.has(e.state);
    const vis = visionFactor(state.timeOfDay, ctx.mission?.weather);
    let range = T.sight * vis * (combat ? 1.25 : 1);
    if (tick - A.player.fireTick < 30 && !A.player.suppressed) range = Math.max(range, T.sight * 1.1);
    if (p.stance === 'crouch' && !combat) range *= 0.72;
    const searching = e.state === 'search' || e.state === 'alert';
    const res = sightTest(world, e, p, {
      range,
      central: combat ? 1.3 : searching ? 1.1 : 0.9,
      peripheral: combat ? 2.0 : searching ? 1.8 : 1.55,
    });
    const wasSeeing = ai.seeing;
    ai.seeing = res.visible; ai.seeZone = res.zone;
    if (!res.visible) { ai.trackT = Math.max(0, ai.trackT - dtP * 2.5); return; }
    ai.lastKnown = v(p.pos); ai.lastSeenTick = tick;
    if (combat) {
      const g = grp(state, e.group); g.lastKnown = v(p.pos); g.lastSeenTick = tick;
      if (!wasSeeing) {
        const buff = g.buffUntil > tick ? 0.8 : 1;
        const recent = ai.trackT > 0.1 ? 0.35 : 0.6;
        ai.reactT = Math.max(ai.reactT, T.reaction * D.reaction * recent * buff * (res.zone === 'peripheral' ? 1.35 : 1));
      }
      ai.trackT += dtP;
      return;
    }
    // detection meter
    const f = clamp(1 - res.dist / Math.max(1, range), 0, 1);
    let rate = 0.35 + 3.2 * f * f;
    if (res.zone === 'peripheral') rate *= 0.35;
    rate *= p.sprinting ? 1.5 : (p.moveSpeed || 0) > 0.5 ? 1.1 : 0.8;
    if (p.stance === 'crouch') rate *= 0.6;
    rate *= D.awareness * (searching ? 1.7 : 1);
    if (tick - A.player.fireTick < 30) rate *= 2;
    if (res.dist < 4) rate = Math.max(rate, 5);
    e.alert = Math.min(1, e.alert + rate * dtP);
    if (e.alert >= 1) enterCombat(ctx, e, p.pos, res.zone === 'peripheral' ? 1.3 : 1, true);
    else if (e.alert >= 0.45 && e.state !== 'alert') becomeAlert(ctx, e, p.pos, e.alert);
    else if (e.state === 'alert') { ai.investigate = v(p.pos); }
  }

  // ---------------------------------------------------------------- cover
  function findCover(ctx, e, opts = {}) {
    if (!nav) return null;
    const { state, world } = ctx; const T = typeOf(e); const ai = e.ai;
    const threat = ai.lastKnown || state.player.pos;
    const threatEye = { x: threat.x, y: threat.y + 1.55, z: threat.z };
    const threatChest = { x: threat.x, y: threat.y + 1.15, z: threat.z };
    const sc = nav.cellAt(e.pos.x, e.pos.z);
    const comp = sc >= 0 && nav.walkable(sc) ? nav.comp[sc] : -1;
    const W = weaponOf(e);
    const pref = Math.min(T.prefRange * (opts.retreat ? 1.7 : 1), W.range * 0.8);
    const R = opts.retreat ? 20 : opts.advance ? 16 : 13;
    const cells = nav.coverCells(e.pos.x, e.pos.z, R, comp);
    const myD = distXZ(e.pos, threat);
    const pre = [];
    for (const c of cells) {
      const cx = nav.cx(c), cz = nav.cz(c);
      const dT = Math.hypot(cx - threat.x, cz - threat.z);
      if (dT < 5) continue;
      const dMe = Math.hypot(cx - e.pos.x, cz - e.pos.z);
      // obstacle must be roughly between cell and threat: the next cell toward the threat is blocked
      const tx = (threat.x - cx) / (dT || 1), tz = (threat.z - cz) / (dT || 1);
      const nb = nav.cellAt(cx + tx * nav.cs, cz + tz * nav.cs);
      const nb2 = nav.cellAt(cx + tx * nav.cs * 1.8, cz + tz * nav.cs * 1.8);
      if (nav.obstruction(c, nb) < 0.9 && nav.obstruction(c, nb2) < 0.9) continue;
      let claimed = false;
      for (const o of state.enemies) if (o !== e && o.alive && o.ai?.cover && Math.hypot(o.ai.cover.x - cx, o.ai.cover.z - cz) < 2.2) { claimed = true; break; }
      if (claimed) continue;
      let s = -dMe * 0.55 - Math.abs(dT - pref) * 0.45;
      if (opts.retreat) s += (dT - myD) * 0.8;
      if (opts.advance) s -= Math.max(0, dT - myD) * 1.5;
      if (ai.cover && Math.hypot(ai.cover.x - cx, ai.cover.z - cz) < 1.5) s -= 8; // move on
      pre.push({ c, s, cx, cz });
    }
    pre.sort((a, b) => b.s - a.s || a.c - b.c);
    let best = null;
    for (let k = 0; k < pre.length && k < 14; k++) {
      const { c, cx, cz } = pre[k]; let { s } = pre[k];
      const fy = nav.floor[c];
      if (world.lineOfSight(threatEye, { x: cx, y: fy + 1.0, z: cz })) continue; // not hidden when crouched
      let peek = null;
      if (world.lineOfSight({ x: cx, y: fy + 1.62, z: cz }, threatChest)) peek = { x: cx, y: fy, z: cz, mode: 'stand' };
      else {
        const dT = Math.hypot(threat.x - cx, threat.z - cz) || 1;
        const px = -(threat.z - cz) / dT, pz = (threat.x - cx) / dT;
        for (const side of [1, -1]) {
          for (const off of [0.9, 1.6]) {
            const qx = cx + px * off * side, qz = cz + pz * off * side;
            const qc = nav.cellAt(qx, qz);
            if (qc < 0 || !nav.walkable(qc) || Math.abs(nav.floor[qc] - fy) > 0.5) continue;
            if (world.lineOfSight({ x: qx, y: nav.floor[qc] + 1.62, z: qz }, threatChest)) { peek = { x: qx, y: nav.floor[qc], z: qz, mode: 'step' }; break; }
          }
          if (peek) break;
        }
      }
      s += peek ? 5 : (opts.retreat ? 0 : -4);
      if (nav.cover[c] === 2) s += 0.5;
      if (!best || s > best.s) best = { s, cover: { x: cx, y: fy, z: cz, peek } };
    }
    return best ? best.cover : null;
  }

  // ---------------------------------------------------------------- tactics
  function setTactic(e, t, seconds = 0) { e.ai.tactic = t; e.ai.tacticT = seconds; e.ai.phase = null; e.ai.phaseT = 0; e.ai.peeks = 0; }

  function startSearch(ctx, e) {
    const g = grp(ctx.state, e.group);
    e.state = 'search'; e.alert = Math.max(0.6, e.alert * 0.8);
    e.ai.tactic = null; e.ai.cover = null; e.ai.telegraph = 0;
    e.ai.searchT = ctx.rng.range(14, 24); e.ai.phase = 'go'; e.ai.phaseT = 0;
    if (!g.lostBarked) { g.lostBarked = bark(ctx, e, 'lost'); }
    if (typeOf(e).role === 'hold') { requestPath(e, null); return; }
    const lk = e.ai.lastKnown || g.lastKnown || e.ai.home;
    const r = ctx.rng.range(1, 5), a = ctx.rng.range(0, Math.PI * 2);
    const pt = nearestPoint(e, lk.x + Math.cos(a) * r, lk.z + Math.sin(a) * r, 6);
    if (pt) requestPath(e, pt, true);
  }

  function combatThink(ctx, e) {
    const { state, rng } = ctx; const T = typeOf(e); const D = difficultyOf(state); const tick = state.time.tick;
    const ai = e.ai; const p = state.player; const g = grp(state, e.group); const A = meta(state);
    const lk = ai.lastKnown || g.lastKnown || v(p.pos);
    if (!ai.lastKnown) ai.lastKnown = v(lk);
    const dist = distXZ(e.pos, lk);
    const sinceSeen = (tick - Math.max(g.lastSeenTick, ai.lastSeenTick)) / 60;
    if (!p.alive) { if (ai.tactic !== 'hold') setTactic(e, 'hold'); requestPath(e, null); return; }
    if (sinceSeen > D.searchAfter && ai.tactic !== 'flank') { startSearch(ctx, e); return; }
    if (ai.tactic === 'evade' && ai.tacticT > 0) return;
    if (ai.tactic === 'flank' && ai.tacticT > 0 && !ai.seeing) return;

    // retreat when badly hurt (once)
    if (!ai.retreated && e.hp < e.maxHp * T.retreatAt) {
      ai.retreated = true;
      if (coverBudget > 0) {
        coverBudget--;
        const c = findCover(ctx, e, { retreat: true });
        if (c) { ai.cover = c; setTactic(e, 'cover'); ai.phase = 'move'; requestPath(e, c, true); e.state = 'cover'; bark(ctx, e, 'retreat'); return; }
      }
    }
    // push while the player reloads
    if (tick < A.player.reloadUntil && dist < 24 && T.role !== 'hold' && T.role !== 'advance' && ai.tactic !== 'push' &&
      e.hp > e.maxHp * 0.4 && (tick - ai.lastSeenTick) < 300 && rng.chance(T.aggression * D.pushChance)) {
      setTactic(e, 'push', 2.6); e.state = 'combat'; ai.cover = null;
      const dx = e.pos.x - lk.x, dz = e.pos.z - lk.z, L = len2(dx, dz) || 1;
      const pt = nearestPoint(e, lk.x + (dx / L) * 4.5, lk.z + (dz / L) * 4.5, 4);
      if (pt) requestPath(e, pt, true);
      bark(ctx, e, 'flank', 0.6);
      return;
    }
    if (ai.tactic === 'push' && ai.tacticT > 0) return;

    switch (T.role) {
      case 'hold': { // sniper: hold the perch, fall back when rushed
        e.state = 'combat';
        if (dist < 12 && !ai.retreated) {
          ai.retreated = true;
          const c = coverBudget-- > 0 ? findCover(ctx, e, { retreat: true }) : null;
          if (c) { ai.cover = c; setTactic(e, 'cover'); ai.phase = 'move'; requestPath(e, c, true); e.state = 'cover'; bark(ctx, e, 'retreat'); return; }
        }
        if (ai.tactic !== 'cover') { setTactic(e, 'hold'); requestPath(e, null); }
        return;
      }
      case 'advance': { // heavy: steady advance, stop at a comfortable range
        if (e.hp < e.maxHp * 0.3 && ai.tactic === 'cover') return;
        setTactic(e, 'advance'); e.state = 'combat';
        if (dist > T.prefRange) {
          const dx = e.pos.x - lk.x, dz = e.pos.z - lk.z, L = len2(dx, dz) || 1;
          const pt = nearestPoint(e, lk.x + (dx / L) * T.prefRange * 0.8, lk.z + (dz / L) * T.prefRange * 0.8, 5);
          if (pt) requestPath(e, pt);
        } else requestPath(e, null);
        return;
      }
      case 'rush': {
        if (dist < 16 && ai.tactic !== 'cover') {
          setTactic(e, 'rush'); e.state = 'combat';
          if (dist > 4) requestPath(e, nearestPoint(e, lk.x, lk.z, 4) || lk); else requestPath(e, null);
          return;
        }
        break;
      }
      default: break;
    }
    // cover-based tactic (riflemen, smg, officers, shotgunners at range)
    const needCover = !ai.cover || ai.tactic !== 'cover' || ai.coverBad || ai.peeks >= (T.role === 'rush' || T.aggression > 0.7 ? 2 : 4);
    if (needCover) {
      if (coverBudget <= 0) { ai.thinkNow = true; return; }
      coverBudget--;
      const advance = ai.peeks >= 2 && T.aggression * D.aggression > 0.55;
      const c = findCover(ctx, e, { advance });
      ai.coverBad = false;
      if (c) { ai.cover = c; setTactic(e, 'cover'); ai.phase = 'move'; requestPath(e, c, true); e.state = 'cover'; return; }
      ai.cover = null;
      setTactic(e, 'engage', 3); e.state = 'combat';
      // no cover: sidestep to a fresh spot at preferred range
      const a = rng.range(-1, 1); const dx = e.pos.x - lk.x, dz = e.pos.z - lk.z, L = len2(dx, dz) || 1;
      const want = clamp(T.prefRange, 6, 30);
      const bx = lk.x + (dx / L) * want, bz = lk.z + (dz / L) * want;
      const pt = nearestPoint(e, bx + (-dz / L) * a * 4, bz + (dx / L) * a * 4, 5);
      if (pt) requestPath(e, pt);
    }
  }

  // Squad-level director: flanking, grenades, officer commands, idle chatter.
  function director(ctx) {
    const { state, rng } = ctx; const D = difficultyOf(state); const tick = state.time.tick; const A = meta(state); const p = state.player;
    const campT = A.player.campPos ? (tick - A.player.campSince) / 60 : 0;
    const byGroup = new Map();
    for (const e of state.enemies) { if (!e.alive) continue; const k = e.group ?? '_'; if (!byGroup.has(k)) byGroup.set(k, []); byGroup.get(k).push(e); }
    for (const [k, members] of byGroup) {
      const g = grp(state, k === '_' ? null : k);
      const fighting = members.filter((e) => COMBAT_STATES.has(e.state));
      if (!fighting.length) {
        if (members.length >= 2 && tick >= g.idleBarkTick && members.every((e) => e.state === 'idle' || e.state === 'patrol')) {
          const e = members[Math.floor(rng.next() * members.length)];
          const near = members.some((o) => o !== e && distXZ(o.pos, e.pos) < 10);
          if (near) bark(ctx, e, 'idle');
          g.idleBarkTick = tick + Math.round(rng.range(25, 50) * 60);
        }
        continue;
      }
      if (!p.alive) continue;
      const sinceSeen = (tick - g.lastSeenTick) / 60;
      const lk = g.lastKnown || v(p.pos);
      // officer command: buff + order
      const officer = fighting.find((e) => e.type === 'officer' && !isStunned(state, e));
      if (officer && tick >= g.commandCd) {
        g.buffUntil = tick + 20 * 60; g.commandCd = tick + 15 * 60;
        if (sinceSeen > 3) { g.flankCd = Math.min(g.flankCd, tick); bark(ctx, officer, 'flank', 1); } else bark(ctx, officer, 'suppress', 0.7);
      }
      // flank a camping player who keeps out of sight
      const flankAfter = D.flankAfter * (officer ? 0.7 : 1);
      if (sinceSeen > flankAfter * 0.5 && campT > flankAfter && tick >= g.flankCd && sinceSeen < D.searchAfter + 4 && !fighting.some((e) => e.ai.tactic === 'flank')) {
        const cands = fighting.filter((e) => typeOf(e).canFlank && e.hp > e.maxHp * 0.5 && !isStunned(state, e) && e.ai.tactic !== 'push');
        if (cands.length) {
          const e = cands[Math.floor(rng.next() * cands.length)];
          const dx = e.pos.x - lk.x, dz = e.pos.z - lk.z, L = len2(dx, dz) || 1;
          const ux = dx / L, uz = dz / L;
          let pt = null;
          for (const side of rng.chance(0.5) ? [1, -1] : [-1, 1]) {
            pt = nearestPoint(e, lk.x + ux * 7 + -uz * 12 * side, lk.z + uz * 7 + ux * 12 * side, 6);
            if (pt) break;
          }
          if (pt) {
            setTactic(e, 'flank', 18); e.state = 'flank'; e.ai.cover = null;
            e.ai.avoid = { x: (e.pos.x + lk.x) / 2, z: (e.pos.z + lk.z) / 2, r: Math.max(4, L * 0.35), cost: 6 };
            requestPath(e, pt, true);
            bark(ctx, e, 'flank');
          }
          g.flankCd = tick + Math.round(rng.range(14, 20) * 60);
        }
      }
      // grenade a camper
      if (campT > D.campTime && tick >= g.grenadeCd && tick >= A.grenadeGlobal && sinceSeen < 12) {
        let best = null, bestS = Infinity;
        for (const e of fighting) {
          if (!typeOf(e).grenades || isStunned(state, e) || e.ai.reloadT > 0) continue;
          const d = distXZ(e.pos, lk);
          if (d < 7 || d > 28) continue;
          const s = Math.abs(d - 15);
          if (s < bestS) { bestS = s; best = e; }
        }
        if (best) {
          throwGrenade(ctx, best, lk);
          g.grenadeCd = tick + Math.round(D.grenadeCd * rng.range(0.85, 1.2) * 60);
          A.grenadeGlobal = tick + 6 * 60;
        }
      }
    }
  }

  function throwGrenade(ctx, e, target) {
    const { state } = ctx;
    const origin = { x: e.pos.x, y: e.pos.y + 1.65, z: e.pos.z };
    const dx = target.x - origin.x, dz = target.z - origin.z, dy = (target.y || 0) + 0.3 - origin.y;
    const d = Math.hypot(dx, dz) || 1;
    // ballistic lob for an assumed 15 m/s throw (gravity 9.81); fall back to 40 degrees
    const sp = 15, gr = 9.81; const s2 = sp * sp;
    const disc = s2 * s2 - gr * (gr * d * d + 2 * dy * s2);
    let ang = disc >= 0 ? Math.atan((s2 - Math.sqrt(disc)) / (gr * d)) : Math.PI * 0.22;
    ang = clamp(ang, 0.15, 1.1);
    const dir = { x: (dx / d) * Math.cos(ang), y: Math.sin(ang), z: (dz / d) * Math.cos(ang) };
    e.yaw = yawTo(e.pos, target);
    e.anim.throwTick = state.time.tick;
    try { ctx.services.throwables?.throw?.('frag', origin, dir, e.id, { target: v(target), speed: sp }); } catch (err) { /* defensive */ }
    bark(ctx, e, 'grenade', 1, true);
  }

  // ---------------------------------------------------------------- firing
  function startReload(ctx, e) {
    const W = weaponOf(e); const ai = e.ai;
    if (ai.reloadT > 0) return;
    ai.reloadT = W.reload * ctx.rng.range(1.0, 1.2); ai.burstLeft = 0; ai.telegraph = 0;
    e.anim.reloading = true;
    bark(ctx, e, 'reloading', 0.45);
  }

  function friendlyInLine(state, e, origin, dir, L) {
    for (const o of state.enemies) {
      if (o === e || !o.alive) continue;
      const c = { x: o.pos.x, y: o.pos.y + 1.1, z: o.pos.z };
      const dd = distXZ(o.pos, origin);
      if (dd > L || dd < 0.3) continue;
      if (segmentPointDist(origin, dir, L, c) < 0.65) return true;
    }
    return false;
  }

  function gauss(rng) { return clamp(rng.gaussian(), -3, 3); }

  function perturb(rng, d, sigma) {
    // perpendicular basis
    const ux = -d.z, uz = d.x; const ul = Math.hypot(ux, uz) || 1;
    const ax = ux / ul, az = uz / ul; // horizontal right
    const bx = -d.y * az, by = d.z * ax - d.x * az, bz = d.y * ax; // up-ish
    const a = gauss(rng) * sigma, b = gauss(rng) * sigma * 0.8;
    const x = d.x + ax * a + bx * b, y = d.y + by * b, z = d.z + az * a + bz * b;
    const l = Math.hypot(x, y, z) || 1;
    return { x: x / l, y: y / l, z: z / l };
  }

  function fireShot(ctx, e, aimPoint, suppress) {
    const { state, world, events, rng } = ctx; const T = typeOf(e); const D = difficultyOf(state); const W = weaponOf(e);
    const ai = e.ai; const p = state.player; const tick = state.time.tick; const g = grp(state, e.group);
    const eye = enemyEye(e);
    const yawDir = { x: -Math.sin(e.yaw), z: -Math.cos(e.yaw) };
    const origin = { x: eye.x + yawDir.x * 0.45, y: eye.y - 0.12, z: eye.z + yawDir.z * 0.45 };
    let dx = aimPoint.x - origin.x, dy = aimPoint.y - origin.y, dz = aimPoint.z - origin.z;
    const L = Math.hypot(dx, dy, dz) || 1; dx /= L; dy /= L; dz /= L;
    const base = { x: dx, y: dy, z: dz };
    if (friendlyInLine(state, e, origin, base, Math.min(L, W.range))) { ai.burstLeft = 0; ai.burstCd = 0.5; ai.blockedShots = (ai.blockedShots || 0) + 1; if (ai.blockedShots > 2) { ai.coverBad = true; ai.thinkNow = true; ai.blockedShots = 0; } return; }
    // accuracy model
    const track = clamp(ai.trackT / 2.2, 0, 1);
    let sigma = baseSpread(e.type) * D.spread * (3.2 + (1 - 3.2) * track);
    const pSpeed = p.moveSpeed ?? Math.hypot(p.vel?.x || 0, p.vel?.z || 0);
    sigma *= 1 + clamp(pSpeed / 6.4, 0, 1.3) * 0.8;
    if (p.sliding) sigma *= 1.3;
    if (p.stance === 'crouch') sigma *= 1.2;
    if (len2(e.vel.x, e.vel.z) > 0.6) sigma *= T.role === 'advance' ? 1.25 : 1.6;
    if (ai.flinchT > 0) sigma *= 1.8;
    sigma *= 1 + ai.suppression * 0.8;
    sigma *= 1 + L / 90;
    if (g.buffUntil > tick) sigma *= 0.88;
    if (suppress) sigma = Math.max(sigma, 0.03) * 2.2;
    if (T.role === 'hold' && !suppress) sigma *= 0.35; // telegraphed sniper shot
    if (ai.shotsThisEngagement === 0 && !suppress && D.damage < 1) sigma *= 1.8; // opening shot rarely lands on lower difficulties
    ai.shotsThisEngagement = (ai.shotsThisEngagement || 0) + 1;
    const dir = perturb(rng, base, sigma);
    let dmg = 0, playerHit = null; const worldHits = [];
    for (let k = 0; k < (W.pellets || 1); k++) {
      const d = k === 0 ? dir : perturb(rng, dir, W.pelletSpread || 0.05);
      const r = world.raycast(origin, d, W.range, { player: true, enemies: false, ignoreEnemyId: e.id });
      if (!r.hit) continue;
      if (r.type === 'player') {
        const fall = W.falloff ? clamp((r.distance - W.falloff[0]) / Math.max(1, W.falloff[1] - W.falloff[0]), 0, 1) : 0;
        dmg += W.damage * (1 - 0.45 * fall);
        if (!playerHit) playerHit = r;
      } else if (worldHits.length < 2) worldHits.push(r);
    }
    const hitPoint = playerHit?.point || worldHits[0]?.point || null;
    events.emit('weapon:fired', { weaponId: e.weaponId, shooter: e.id, origin, dir, hitPoint, ads: false, suppressed: false });
    if (playerHit && dmg > 0) {
      events.emit('hit', {
        attackerId: e.id, targetType: 'player', targetId: 'player', damage: +(dmg * D.damage).toFixed(2),
        point: playerHit.point, normal: playerHit.normal, surface: 'flesh', headshot: false, weaponId: e.weaponId,
        fromDir: { x: dir.x, y: dir.y, z: dir.z }, origin,
      });
    }
    for (const r of worldHits) events.emit('hit', { attackerId: e.id, targetType: r.type === 'enemy' ? 'world' : 'world', targetId: r.id, point: r.point, normal: r.normal, surface: r.surface, damage: 0, headshot: false, weaponId: e.weaponId });
    ai.ammo--; ai.fireFlash = 0.09;
    e.anim.firing = true;
  }

  function weaponTick(ctx, e, dt, aimPoint, suppress) {
    const { rng, state } = ctx; const D = difficultyOf(state); const W = weaponOf(e); const ai = e.ai;
    if (ai.reloadT > 0) {
      ai.reloadT -= dt;
      if (ai.reloadT <= 0) { ai.reloadT = 0; ai.ammo = W.mag; e.anim.reloading = false; }
      return;
    }
    if (ai.ammo <= 0) { startReload(ctx, e); return; }
    if (ai.burstCd > 0) ai.burstCd -= dt;
    if (ai.shotCd > 0) ai.shotCd -= dt;
    if (!aimPoint) { if (ai.burstLeft > 0) ai.burstLeft = 0; return; }
    if (ai.shotCd > 0) return;
    if (ai.burstLeft <= 0) {
      if (ai.burstCd > 0) return;
      ai.burstLeft = rng.int(W.burst[0], W.burst[1]);
      if (suppress) ai.burstLeft = Math.max(1, Math.round(ai.burstLeft * 0.7));
    }
    fireShot(ctx, e, aimPoint, suppress);
    ai.burstLeft--;
    ai.shotCd = 60 / W.rpm;
    if (ai.burstLeft <= 0) ai.burstCd = rng.range(W.pause[0], W.pause[1]) * D.firePause * (suppress ? 1.3 : 1);
  }

  // ---------------------------------------------------------------- movement
  function moveEnemy(ctx, e, dt, speed, faceMove) {
    const { state, world } = ctx; const ai = e.ai;
    let wx = 0, wz = 0;
    if (ai.path && ai.pathIdx < ai.path.length) {
      let wp = ai.path[ai.pathIdx];
      let d = distXZ(e.pos, wp);
      while (d < 0.35 && ai.pathIdx < ai.path.length - 1) { ai.pathIdx++; wp = ai.path[ai.pathIdx]; d = distXZ(e.pos, wp); }
      if (d < 0.3 && ai.pathIdx >= ai.path.length - 1) { ai.path = null; ai.pathIdx = 0; }
      else { wx = (wp.x - e.pos.x) / (d || 1); wz = (wp.z - e.pos.z) / (d || 1); const slow = clamp(d / 0.9, 0.35, 1); wx *= speed * slow; wz *= speed * slow; }
    }
    // separation
    for (const o of state.enemies) {
      if (o === e || !o.alive) continue;
      const dx = e.pos.x - o.pos.x, dz = e.pos.z - o.pos.z; const d2 = dx * dx + dz * dz;
      if (d2 > 1.3 * 1.3 || d2 < 1e-6) continue;
      const d = Math.sqrt(d2); const push = (1.3 - d) / 1.3 * 2.2;
      wx += (dx / d) * push; wz += (dz / d) * push;
    }
    const k = 1 - Math.exp(-10 * dt);
    e.vel.x += (wx - e.vel.x) * k; e.vel.z += (wz - e.vel.z) * k;
    if (Math.abs(e.vel.x) < 1e-3) e.vel.x = 0; if (Math.abs(e.vel.z) < 1e-3) e.vel.z = 0;
    let mx = e.vel.x * dt, mz = e.vel.z * dt;
    if (nav && (mx || mz)) {
      const a = nav.cellAt(e.pos.x, e.pos.z), b = nav.cellAt(e.pos.x + mx * 3, e.pos.z + mz * 3);
      if (a >= 0 && b >= 0 && a !== b && nav.walkable(a) && !nav.canStep(a, b)) {
        // slide along whichever axis stays walkable
        const bx = nav.cellAt(e.pos.x + mx * 3, e.pos.z), bz = nav.cellAt(e.pos.x, e.pos.z + mz * 3);
        const okx = bx === a || (bx >= 0 && nav.canStep(a, bx)), okz = bz === a || (bz >= 0 && nav.canStep(a, bz));
        if (!okx) { mx = 0; e.vel.x = 0; } if (!okz) { mz = 0; e.vel.z = 0; }
        if (okx && okz) { mx = 0; mz = 0; e.vel.x = 0; e.vel.z = 0; }
      }
    }
    e.vel.y = (e.vel.y || 0) - GRAVITY * dt;
    const r = world.moveCapsule(e.pos, ENEMY_R, heightOf(e), { x: mx, y: e.vel.y * dt, z: mz });
    const moved = Math.hypot(r.pos.x - e.pos.x, r.pos.z - e.pos.z);
    e.pos = { x: r.pos.x, y: r.pos.y, z: r.pos.z };
    if (r.grounded && e.vel.y < 0) e.vel.y = 0;
    const sp = len2(e.vel.x, e.vel.z);
    if (faceMove && sp > 0.4) turnTo(e, Math.atan2(-e.vel.x, -e.vel.z), typeOf(e).turnRate * 0.8, dt);
    // stuck detection
    if (ai.path && speed > 0.5) {
      if (moved < speed * dt * 0.2) ai.stuckT += dt; else ai.stuckT = Math.max(0, ai.stuckT - dt);
      if (ai.stuckT > 1.0) { ai.stuckT = 0; if (ai.goal) { ai.pathReq = true; } ai.thinkNow = true; }
    }
    return sp;
  }

  function turnTo(e, yaw, rate, dt) {
    const d = wrapAngle(yaw - e.yaw);
    const m = rate * dt;
    e.yaw = wrapAngle(e.yaw + clamp(d, -m, m));
  }

  // ---------------------------------------------------------------- per-enemy update
  function updateEnemy(ctx, e, idx, dt) {
    const { state, rng } = ctx; const T = typeOf(e); const D = difficultyOf(state); const tick = state.time.tick; const ai = e.ai; const p = state.player;
    const g = grp(state, e.group);
    // timers
    if (ai.flinchT > 0) ai.flinchT -= dt;
    if (ai.tacticT > 0) ai.tacticT -= dt;
    if (ai.reactT > 0) ai.reactT -= dt * (g.buffUntil > tick ? 1.25 : 1);
    if (ai.fireFlash > 0) ai.fireFlash -= dt;
    ai.suppression = Math.max(0, ai.suppression - dt * 0.45);
    e.anim.firing = ai.fireFlash > 0;

    // flashbanged: stagger, no perception, no fire
    if (isStunned(state, e)) {
      e.anim.aiming = false; e.stance = 'stand'; ai.telegraph = 0; ai.burstLeft = 0; ai.seeing = false;
      e.anim.telegraph = 0;
      turnTo(e, e.yaw + Math.sin(tick * 0.13 + idx) * 0.8, 1.5, dt);
      const saved = ai.path; ai.path = null;
      const sp = moveEnemy(ctx, e, dt, 0, false); ai.path = saved;
      e.anim.move = clamp(sp / (T.speed * 1.2), 0, 1);
      if (ai.reloadT > 0) weaponTick(ctx, e, dt, null, false);
      return;
    }
    if (ai.pendingAlert && tick >= ai.pendingAlert.tick) enterCombat(ctx, e, ai.pendingAlert.pos, 0.85, false);

    if ((tick + idx) % PERCEPT_EVERY === 0) perceive(ctx, e, PERCEPT_EVERY / 60);

    let speedMul = 0, aimPoint = null, suppress = false, face = null, faceMove = true;
    const combat = COMBAT_STATES.has(e.state);

    if (combat) {
      if (ai.thinkNow || (tick + idx * 5) % THINK_EVERY === 0) { ai.thinkNow = false; combatThink(ctx, e); }
    }
    // recompute after think (may switch to search)
    const st = e.state;
    if (COMBAT_STATES.has(st)) {
      const lk = ai.lastKnown || g.lastKnown || p.pos;
      const pts = playerPoints(p);
      const canFire = ai.seeing && ai.reactT <= 0 && p.alive;
      const W = weaponOf(e);
      const dist = distXZ(e.pos, p.pos);
      const sinceSeen = (tick - ai.lastSeenTick) / 60;
      const lkChest = { x: lk.x, y: (lk.y || 0) + 1.1, z: lk.z };
      const suppressOk = !ai.seeing && sinceSeen < 4.5 && sinceSeen > 0.4 && T.role !== 'hold' && distXZ(e.pos, lk) < W.range * 0.85;
      face = ai.seeing ? p.pos : lk;
      e.stance = 'stand';
      switch (ai.tactic) {
        case 'cover': {
          const c = ai.cover;
          if (!c) { ai.thinkNow = true; break; }
          const atCover = distXZ(e.pos, c) < 0.6 || (c.peek && distXZ(e.pos, c.peek) < 0.6 && ai.phase === 'peek');
          if (ai.phase === 'move') {
            speedMul = 1;
            if (!ai.path && !ai.pathReq && distXZ(e.pos, c) > 0.6) requestPath(e, c, true);
            if (distXZ(e.pos, c) < 0.6) { ai.phase = 'hide'; ai.phaseT = rng.range(0.6, 1.6); requestPath(e, null); }
            if (canFire && W.moveFire && dist < W.range * 0.6) aimPoint = pts.chest;
            faceMove = !ai.seeing;
          } else if (ai.phase === 'hide') {
            e.stance = 'crouch'; ai.phaseT -= dt;
            if (ai.ammo < weaponOf(e).mag * 0.4 && ai.reloadT <= 0) startReload(ctx, e);
            if (ai.seeing && dist > 3) { ai.coverBad = true; ai.thinkNow = true; if (canFire) aimPoint = pts.chest; }
            if (ai.phaseT <= 0 && ai.reloadT <= 0) {
              if (ai.suppression > 0.6 && rng.chance(0.6)) ai.phaseT = rng.range(0.5, 1.2);
              else {
                ai.phase = 'peek'; ai.phaseT = rng.range(1.4, 2.8); ai.peeks++;
                if (c.peek && c.peek.mode === 'step') requestPath(e, c.peek, true);
              }
            }
          } else if (ai.phase === 'peek') {
            ai.phaseT -= dt;
            if (c.peek && c.peek.mode === 'step' && distXZ(e.pos, c.peek) > 0.4) speedMul = 0.7;
            if (canFire) aimPoint = pts.chest;
            else if (suppressOk) { aimPoint = { x: lkChest.x + rng.range(-0.6, 0.6), y: lkChest.y + rng.range(-0.3, 0.5), z: lkChest.z + rng.range(-0.6, 0.6) }; suppress = true; }
            if (suppress && ai.burstLeft <= 0 && ai.burstCd <= 0) bark(ctx, e, 'suppress', 0.25);
            if (ai.phaseT <= 0 || ai.ammo <= 0) {
              ai.phase = 'hide'; ai.phaseT = rng.range(0.8, 2.2) + ai.suppression * 1.5;
              if (distXZ(e.pos, c) > 0.5) requestPath(e, c, true);
            }
          } else { ai.phase = 'move'; }
          if (!atCover && ai.phase !== 'move' && distXZ(e.pos, c) > 1.2 && !ai.path && !ai.pathReq) requestPath(e, ai.phase === 'peek' && c.peek ? c.peek : c, true);
          if (ai.phase !== 'move') speedMul = Math.max(speedMul, ai.path ? 0.7 : 0);
          e.state = 'cover';
          break;
        }
        case 'hold': {
          speedMul = 0;
          if (ai.seeing && ai.reactT <= 0 && p.alive && ai.reloadT <= 0) {
            if (!ai.telegraphing) { ai.telegraphing = true; ctx.events.emit('enemy:telegraph', { id: e.id, duration: D.telegraph, position: enemyEye(e) }); }
            ai.telegraph = Math.min(1, ai.telegraph + dt / D.telegraph);
            if (ai.telegraph >= 1 && ai.burstCd <= 0 && ai.shotCd <= 0) { aimPoint = pts.chest; ai.telegraph = 0; ai.telegraphing = false; }
          } else {
            ai.telegraph = Math.max(0, ai.telegraph - dt * 1.5); ai.telegraphing = ai.telegraph > 0 && ai.telegraphing;
            if (!ai.seeing && ai.burstCd <= 0 && ai.reloadT <= 0 && ai.ammo < weaponOf(e).mag) startReload(ctx, e);
          }
          e.stance = ai.seeing || ai.telegraph > 0 ? 'stand' : (rng.chance(0.002) ? 'stand' : e.stance);
          break;
        }
        case 'advance': speedMul = 0.62; if (canFire) aimPoint = pts.chest; else if (suppressOk) { aimPoint = lkChest; suppress = true; } faceMove = false; break;
        case 'rush': speedMul = 1.05; if (canFire && dist < W.range) aimPoint = pts.chest; faceMove = !ai.seeing; break;
        case 'push': speedMul = 1.0; if (canFire) aimPoint = pts.chest; faceMove = !ai.seeing; break;
        case 'flank': {
          e.state = 'flank'; speedMul = 1.1; faceMove = true;
          if (canFire) { aimPoint = pts.chest; speedMul = 0.3; faceMove = false; if (ai.tacticT > 3) ai.tacticT = 3; }
          if (!ai.path && !ai.pathReq && !ai.seeing) { // arrived: close in toward last known
            if (ai.tacticT > 6) { const pt = nearestPoint(e, lk.x, lk.z, 4); if (pt && distXZ(pt, e.pos) > 4) requestPath(e, pt, true); else ai.tacticT = 0; }
          }
          if (ai.tacticT <= 0) { setTactic(e, null); ai.thinkNow = true; e.state = 'combat'; }
          break;
        }
        case 'evade': speedMul = 1.15; faceMove = true; if (ai.tacticT <= 0) { setTactic(e, null); ai.thinkNow = true; } break;
        case 'engage': default:
          speedMul = ai.path ? 0.8 : 0;
          if (canFire) aimPoint = pts.chest; else if (suppressOk) { aimPoint = lkChest; suppress = true; }
          if (ai.tacticT <= 0 && ai.tactic === 'engage') ai.thinkNow = true;
          break;
      }
      if (aimPoint && dist > W.range && !suppress) aimPoint = null;
      if (T.role === 'rush' && aimPoint && dist > 22) aimPoint = null;
      e.anim.aiming = !!aimPoint || ai.seeing || ai.telegraph > 0;
    } else if (st === 'search') {
      ai.searchT -= dt; speedMul = 0.55; e.stance = 'stand';
      if (!ai.path && !ai.pathReq) {
        if (ai.phase === 'go') { ai.phase = 'look'; ai.phaseT = rng.range(2, 4); }
        else if (ai.phase === 'look') {
          ai.phaseT -= dt;
          face = { x: e.pos.x - Math.sin(e.yaw + Math.sin(tick * 0.03 + idx) * 1.2), z: e.pos.z - Math.cos(e.yaw + Math.sin(tick * 0.03 + idx) * 1.2) };
          if (ai.phaseT <= 0 && T.role !== 'hold') {
            const lk = ai.lastKnown || e.ai.home; const r = rng.range(3, 9), a = rng.range(0, Math.PI * 2);
            const pt = nearestPoint(e, lk.x + Math.cos(a) * r, lk.z + Math.sin(a) * r, 5);
            if (pt) requestPath(e, pt, true); ai.phase = 'go';
            bark(ctx, e, 'search', 0.3);
          }
        }
      }
      e.anim.aiming = true;
      if (ai.searchT <= 0) {
        e.state = ai.patrol ? 'patrol' : 'idle'; e.alert = 0.35; setTactic(e, null); ai.cover = null;
        requestPath(e, ai.home, true); g.lastKnown = null;
      }
    } else if (st === 'alert') {
      speedMul = 0.5; e.anim.aiming = true;
      const inv = ai.investigate;
      if (inv) face = ai.path ? null : inv;
      if (!ai.path && !ai.pathReq) {
        if (ai.phase === 'go') { ai.phase = 'look'; ai.phaseT = rng.range(3, 6); bark(ctx, e, 'search', 0.3); }
        else { ai.phaseT -= dt; face = { x: e.pos.x - Math.sin(e.yaw + Math.sin(tick * 0.025 + idx) * 1.4), z: e.pos.z - Math.cos(e.yaw + Math.sin(tick * 0.025 + idx) * 1.4) }; }
      }
      e.alert = Math.max(0, e.alert - dt * 0.02);
      if (ai.phase === 'look' && ai.phaseT <= 0) { e.state = ai.patrol ? 'patrol' : 'idle'; e.alert = Math.min(e.alert, 0.3); ai.investigate = null; requestPath(e, ai.home, true); }
    } else { // idle / patrol
      e.alert = Math.max(0, e.alert - dt * 0.04);
      e.anim.aiming = false;
      if (ai.patrol && T.role !== 'hold') {
        e.state = 'patrol'; speedMul = 0.42;
        if (!ai.path && !ai.pathReq) {
          ai.wanderT -= dt;
          if (ai.wanderT <= 0) {
            const r = rng.range(2.5, 9), a = rng.range(0, Math.PI * 2);
            const pt = nearestPoint(e, ai.home.x + Math.cos(a) * r, ai.home.z + Math.sin(a) * r, 3);
            if (pt) requestPath(e, pt, true);
            ai.wanderT = rng.range(3, 8);
          } else face = { x: e.pos.x - Math.sin(e.yaw + Math.sin(tick * 0.01 + ai.lookPhase) * 0.02), z: e.pos.z - Math.cos(e.yaw) };
        }
      } else {
        e.state = 'idle'; speedMul = ai.path ? 0.42 : 0;
        if (!ai.path) { const y = ai.homeYaw + Math.sin(state.time.simTime * 0.25 + ai.lookPhase) * 0.55; turnTo(e, y, 0.8, dt); }
      }
    }

    // grenade evasion overrides movement target
    const sp = moveEnemy(ctx, e, dt, T.speed * speedMul * (e.stance === 'crouch' ? 0.5 : 1), faceMove && !face);
    if (face) {
      const fy = yawTo(e.pos, face);
      turnTo(e, fy, T.turnRate * (ai.seeing ? 1.4 : 1), dt);
    }
    // aim pitch for rigs
    const tgt = aimPoint || (COMBAT_STATES.has(e.state) && face ? { x: face.x, y: (face.y || 0) + 1.1, z: face.z } : null);
    if (tgt) { const eye = enemyEye(e); const hd = distXZ(eye, tgt) || 1; e.aimPitch = clamp(Math.atan2(tgt.y - eye.y, hd), -1.2, 1.2); }
    else e.aimPitch *= 0.9;
    // only shoot roughly where we face
    if (aimPoint && Math.abs(wrapAngle(yawTo(e.pos, aimPoint) - e.yaw)) > 0.35) aimPoint = null;
    weaponTick(ctx, e, dt, aimPoint, suppress);
    if (!aimPoint && !ai.seeing && ai.reloadT <= 0 && ai.ammo < weaponOf(e).mag * 0.5 && COMBAT_STATES.has(e.state) && ai.phase !== 'peek' && (tick - ai.lastSeenTick) > 90) startReload(ctx, e);
    e.anim.move = clamp(sp / (T.speed * 1.1), 0, 1);
    e.anim.telegraph = +ai.telegraph.toFixed(3);
    if (!ai.seeing && ai.trackT <= 0) ai.shotsThisEngagement = 0;
  }

  // ---------------------------------------------------------------- damage
  function kill(ctx, e, info) {
    const { state, events } = ctx; const tick = state.time.tick;
    e.alive = false; e.hp = 0; e.state = 'dead'; e.vel = { x: 0, y: 0, z: 0 };
    e.anim.deathTick = tick; e.anim.deathKind = info.kind || (info.headshot ? 'headshot' : 'normal');
    e.anim.firing = false; e.anim.aiming = false; e.anim.reloading = false; e.anim.move = 0; e.anim.telegraph = 0;
    e.ai.path = null; e.ai.cover = null; e.ai.pathReq = false;
    const byEnemy = typeof info.by === 'string' && state.enemies.some((o) => o.id === info.by);
    if (!info.silent && !byEnemy) { state.stats.kills++; if (info.headshot) state.stats.headshots++; }
    events.emit('enemy:killed', { id: e.id, type: e.type, group: e.group, headshot: !!info.headshot, by: info.by ?? null, position: v(e.pos), weaponId: info.weaponId ?? null, deathKind: e.anim.deathKind });
    if (info.silent) return;
    const g = grp(state, e.group);
    if (e.type === 'officer') { g.buffUntil = -1; g.officerDownTick = tick; }
    let barked = false;
    for (const o of state.enemies) {
      if (!o.alive) continue;
      const d = distXZ(o.pos, e.pos);
      if (d > 28 && !(o.group != null && o.group === e.group && d < 45)) continue;
      o.ai.suppression = Math.min(1, o.ai.suppression + 0.3);
      if (e.type === 'officer' && o.group === e.group) o.ai.reactT += 0.4;
      if (!barked && d < 25) barked = bark(ctx, o, 'allyDown', 0.85);
      if (info.by === 'player' || info.by == null) {
        const pp = state.player.pos;
        const j = Math.min(6, distXZ(o.pos, pp) * 0.15);
        enterCombat(ctx, o, { x: pp.x + ctx.rng.range(-j, j), y: pp.y, z: pp.z + ctx.rng.range(-j, j) }, 0.8, false);
      }
    }
  }

  function applyDamage(ctx, e, amount, info) {
    const { state, events } = ctx; const tick = state.time.tick;
    if (!e.alive || !(amount > 0)) return;
    let dmg = amount;
    const armor = clamp(e.armor || 0, 0, 0.9);
    if (!info.raw) dmg *= info.headshot ? 1 - armor * 0.5 : 1 - armor;
    e.hp -= dmg;
    e.anim.hitTick = tick;
    if (info.dir) { const l = Math.hypot(info.dir.x, info.dir.z) || 1; e.anim.hitDir = { x: +(info.dir.x / l).toFixed(3), y: 0, z: +(info.dir.z / l).toFixed(3) }; }
    e.ai.flinchT = 0.28; e.ai.suppression = Math.min(1, e.ai.suppression + 0.35); e.ai.telegraph *= 0.3;
    events.emit('enemy:damaged', { id: e.id, damage: +dmg.toFixed(2), headshot: !!info.headshot, hp: Math.max(0, +e.hp.toFixed(2)) });
    if (e.hp <= 0) { kill(ctx, e, info); return; }
    const byEnemy = typeof info.by === 'string' && state.enemies.some((o) => o.id === info.by);
    if (!byEnemy) {
      const pp = state.player.pos;
      if (!COMBAT_STATES.has(e.state)) enterCombat(ctx, e, pp, 0.6, false);
      else e.ai.lastKnown = v(pp);
      e.ai.reactT = Math.min(e.ai.reactT, 0.35);
      if (!e.ai.seeing) turnTo(e, yawTo(e.pos, pp), 2.5, 0.25);
      if (e.ai.tactic !== 'advance' && e.ai.tactic !== 'hold' && !(e.ai.tactic === 'cover' && e.ai.phase === 'hide')) e.ai.thinkNow = true;
      if (e.ai.tactic === 'cover' && e.ai.phase === 'peek') { e.ai.phase = 'hide'; e.ai.phaseT = ctx.rng.range(0.8, 1.6); if (e.ai.cover) requestPath(e, e.ai.cover, true); }
    }
    bark(ctx, e, 'hurt', 0.55);
  }

  // ---------------------------------------------------------------- system
  const system = {
    name: 'ai',
    init(ctx) {
      const { state, events } = ctx;
      meta(state);
      const svc = {
        spawnEnemy: (type, pos, yaw = 0, group = null, opts = {}) => spawnEnemy(ctx, type, pos, yaw, group, opts),
        spawnGroup(group, opts = {}) {
          const ms = ctx.services.level?.markersWithPrefix?.(`sp_${group}_`) || [];
          if (!ms.length) return [];
          const g = grp(state, group);
          const count = Math.max(0, opts.count ?? ms.length);
          const ordered = [];
          for (let k = 0; k < count; k++) ordered.push(ms[(g.spawnCursor + k) % ms.length]);
          const types = opts.enemyType ? ordered.map(() => opts.enemyType) : composeGroup(group, count, ctx.rng, ordered);
          const ids = [];
          for (let k = 0; k < count; k++) {
            const m = ordered[k];
            let pos = { x: m.x, y: m.y || 0, z: m.z };
            const reuse = g.spawnCursor + k >= ms.length;
            if (reuse || state.enemies.some((o) => o.alive && distXZ(o.pos, pos) < 0.8)) {
              const a = ctx.rng.range(0, Math.PI * 2);
              const cand = { x: pos.x + Math.cos(a) * 1.4, y: pos.y, z: pos.z + Math.sin(a) * 1.4 };
              const ci = nav ? nav.nearestWalkable(cand.x, cand.z, 2.5, -1, pos.y) : -1;
              if (ci >= 0) pos = { x: nav.cx(ci), y: nav.floor[ci], z: nav.cz(ci) };
            }
            ids.push(spawnEnemy(ctx, types[k], pos, m.yaw || 0, group, { alert: !!opts.alert }));
          }
          g.spawnCursor = (g.spawnCursor + count) % ms.length;
          return ids;
        },
        aliveCount(group) { return state.enemies.filter((e) => e.alive && (group == null || e.group === group)).length; },
        alertAll(group) {
          for (const e of state.enemies) if (e.alive && (group == null || e.group === group)) enterCombat(ctx, e, v(state.player.pos), 0.6, false);
        },
        killAll(group) {
          for (const e of state.enemies) if (e.alive && (group == null || e.group === group)) kill(ctx, e, { by: null, silent: true, kind: 'normal' });
        },
        /** Debug / tests: the current nav grid (derived cache). */
        navGrid: () => nav,
        /** Make enemies within radius aware of a noise at pos (mission scripting hook). */
        noise(pos, radius = 30) { hear(ctx, pos, radius, true); },
      };
      ctx.services.ai = svc;

      events.on('hit', (h) => {
        if (!h || h.targetType !== 'enemy') return;
        const e = state.enemies.find((x) => x.id === h.targetId);
        if (!e || !e.alive) return;
        const wid = String(h.weaponId || '');
        if (explosionTick === state.time.tick && (h.explosive || /frag|explos|barrel|grenade/.test(wid))) return; // already applied by 'explosion'
        let dir = h.fromDir || null;
        if (!dir && h.attackerId === 'player') dir = { x: e.pos.x - state.player.pos.x, y: 0, z: e.pos.z - state.player.pos.z };
        const kind = wid === 'melee' || h.melee ? 'melee' : h.headshot ? 'headshot' : /frag|explos|barrel|grenade/.test(wid) ? 'explosion' : 'normal';
        applyDamage(ctx, e, h.damage || 0, { headshot: !!h.headshot, by: h.attackerId ?? 'player', weaponId: h.weaponId, dir, kind });
      });

      events.on('explosion', (x) => {
        if (!x?.position) return;
        explosionTick = state.time.tick;
        const radius = x.radius || 6, dmg0 = x.damage ?? 120; const c = x.position;
        const from = { x: c.x, y: (c.y || 0) + 0.35, z: c.z };
        for (const e of state.enemies) {
          if (!e.alive) continue;
          const chest = { x: e.pos.x, y: e.pos.y + 1.0, z: e.pos.z };
          const d = Math.hypot(chest.x - from.x, chest.y - from.y, chest.z - from.z);
          if (d > radius) continue;
          const los = ctx.world.lineOfSight(from, chest) || ctx.world.lineOfSight(from, { x: e.pos.x, y: e.pos.y + 1.6, z: e.pos.z });
          const fall = Math.pow(clamp(1 - d / radius, 0, 1), 1.3);
          const dmg = dmg0 * fall * (los ? 1 : 0.15) * (1 - clamp(e.armor || 0, 0, 0.9) * 0.5);
          if (dmg >= 1) applyDamage(ctx, e, dmg, { raw: true, by: x.source ?? null, weaponId: 'explosion', kind: 'explosion', dir: { x: chest.x - from.x, y: 0, z: chest.z - from.z } });
        }
        hear(ctx, c, Math.min(90, radius * 10), x.source === 'player');
      });

      events.on('flashbang', (f) => {
        if (!f?.position) return;
        const tick = state.time.tick; const c = f.position;
        for (const e of state.enemies) {
          if (!e.alive) continue;
          const eye = enemyEye(e);
          const d = Math.hypot(eye.x - c.x, eye.y - (c.y || 0), eye.z - c.z);
          if (d > 14) continue;
          if (!ctx.world.lineOfSight({ x: c.x, y: (c.y || 0) + 0.2, z: c.z }, eye)) continue;
          const facing = 1 - clamp(Math.abs(wrapAngle(yawTo(e.pos, c) - e.yaw)) / Math.PI, 0, 1);
          const secs = (1.2 + 3.3 * clamp(1 - d / 14, 0, 1)) * (0.45 + 0.55 * facing);
          const until = tick + Math.round(secs * 60);
          if (!(e.stunnedUntil > until)) e.stunnedUntil = until;
          e.ai.telegraph = 0; e.ai.trackT = 0;
          if (!COMBAT_STATES.has(e.state)) enterCombat(ctx, e, v(state.player.pos), 1, false);
        }
      });

      events.on('weapon:fired', (w) => {
        if (!w || w.shooter !== 'player') return;
        const A = meta(state); const tick = state.time.tick;
        A.player.fireTick = tick; A.player.suppressed = !!w.suppressed;
        const loud = w.suppressed ? 14 : (/sniper|shotgun|lmg/.test(String(w.weaponId)) ? 90 : 72);
        const o = w.origin || state.player.pos;
        hear(ctx, o, loud, true);
        // near misses suppress and reveal the shooter
        if (w.dir) {
          const L = w.hitPoint ? Math.hypot(w.hitPoint.x - o.x, w.hitPoint.y - o.y, w.hitPoint.z - o.z) : 150;
          for (const e of state.enemies) {
            if (!e.alive) continue;
            const c = { x: e.pos.x, y: e.pos.y + 1.1, z: e.pos.z };
            if (segmentPointDist(o, w.dir, L + 1, c) < 1.6) {
              e.ai.suppression = Math.min(1, e.ai.suppression + 0.35);
              enterCombat(ctx, e, v(state.player.pos), 0.7, false);
            }
          }
        }
      });

      events.on('player:footstep', (s) => {
        const hearMul = WEATHER_HEARING[ctx.mission?.weather] ?? 1;
        const r = (s?.sprinting ? 13 : s?.crouched ? 2.5 : 6) * hearMul;
        const p = state.player.pos;
        for (const e of state.enemies) {
          if (!e.alive || COMBAT_STATES.has(e.state)) continue;
          const d = distXZ(e.pos, p);
          if (d > r) continue;
          e.alert = Math.min(0.95, e.alert + (s?.sprinting ? 0.3 : 0.15) * (1 - d / r + 0.3));
          if (e.alert >= 0.45) becomeAlert(ctx, e, { x: p.x + ctx.rng.range(-2, 2), y: p.y, z: p.z + ctx.rng.range(-2, 2) }, e.alert);
        }
      });

      events.on('weapon:reload:start', (r) => {
        if (r?.shooter && r.shooter !== 'player') return;
        const A = meta(state);
        const t = WD.WEAPONS?.[r?.weaponId]?.[r?.empty ? 'reloadEmptyTime' : 'reloadTime'] ?? 2;
        A.player.reloadUntil = state.time.tick + Math.round(t * 60);
      });
      events.on('weapon:reload:end', () => { meta(state).player.reloadUntil = -1; });
    },

    onMissionLoad(ctx) {
      delete ctx.state.ai;
      meta(ctx.state);
      buildNav(ctx);
    },

    onCheckpointRestore(ctx) {
      meta(ctx.state);
      buildNav(ctx);
    },

    update(ctx, dt) {
      const { state } = ctx;
      const A = meta(state);
      if (!nav) buildNav(ctx);
      const tick = state.time.tick; const p = state.player;
      // player camping tracker
      if (!A.player.campPos || distXZ(A.player.campPos, p.pos) > 2.5) { A.player.campPos = v(p.pos); A.player.campSince = tick; }
      coverBudget = MAX_COVER_SEARCHES_PER_TICK;
      processPathRequests(ctx);
      if (tick % 6 === 0) evadeGrenades(ctx);
      const list = state.enemies;
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        e.prevPos = { x: e.pos.x, y: e.pos.y, z: e.pos.z };
        if (!e.alive) continue;
        if (!e.ai) Object.assign(e, { ai: makeEnemy(ctx, e.type, e.pos, e.yaw, e.group).ai });
        updateEnemy(ctx, e, i, dt);
      }
      if (tick % 15 === 0) director(ctx);
    },
  };

  function hear(ctx, pos, radius, fromPlayer) {
    const { state, rng } = ctx;
    const hearMul = WEATHER_HEARING[ctx.mission?.weather] ?? 1;
    const R = radius * hearMul;
    for (const e of state.enemies) {
      if (!e.alive) continue;
      const d = distXZ(e.pos, pos);
      if (d > R) continue;
      const near = d < R * 0.4;
      const err = (d / R) * 5;
      const guess = { x: pos.x + rng.range(-err, err), y: pos.y || 0, z: pos.z + rng.range(-err, err) };
      if (COMBAT_STATES.has(e.state)) { if (!e.ai.seeing && fromPlayer) e.ai.lastKnown = guess; continue; }
      if ((near || e.state === 'alert' || e.state === 'search') && fromPlayer) {
        if (!e.ai.pendingAlert) e.ai.pendingAlert = { tick: state.time.tick + Math.round(rng.range(0.25, 0.6) * 60), pos: guess };
      } else becomeAlert(ctx, e, guess, 0.6);
    }
  }

  function evadeGrenades(ctx) {
    const { state, rng } = ctx; const D = difficultyOf(state);
    const projs = state.projectiles || [];
    for (const pr of projs) {
      const pos = pr?.pos || pr?.position; if (!pos) continue;
      const type = pr.type || pr.kind; if (type && type !== 'frag') continue;
      const owner = pr.owner ?? pr.ownerId;
      if (owner && owner !== 'player') continue;
      for (const e of state.enemies) {
        if (!e.alive || isStunned(state, e) || e.ai.evadedProj === pr.id) continue;
        const d = distXZ(e.pos, pos);
        if (d > 6.5 || Math.abs((pos.y || 0) - e.pos.y) > 3) continue;
        e.ai.evadedProj = pr.id ?? true;
        if (!rng.chance(D.evadeChance)) continue;
        const dx = e.pos.x - pos.x, dz = e.pos.z - pos.z, L = len2(dx, dz) || 1;
        const pt = nearestPoint(e, e.pos.x + (dx / L) * 7.5, e.pos.z + (dz / L) * 7.5, 4);
        if (!pt) continue;
        if (!COMBAT_STATES.has(e.state)) { e.state = 'combat'; e.alert = 1; }
        setTactic(e, 'evade', 2.4); e.ai.cover = null;
        requestPath(e, pt, true); computePath(ctx, e);
        bark(ctx, e, 'grenade', 1, true);
      }
    }
  }

  return system;
}
