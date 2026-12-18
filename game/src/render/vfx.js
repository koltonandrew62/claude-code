// VFX system (owned by G4): muzzle flashes, tracers, surface impacts, blood, explosions,
// fires, decals and ambient airborne particles.
//
// Architecture
//  - Two GPU particle pools (vfx/particles.js): "soft" (premultiplied alpha: smoke, dust,
//    debris, blood, water) and "glow" (additive: fire, sparks, flashes, tracers, embers).
//    Particles are simulated analytically in the vertex shader; spawning is the only CPU work.
//  - Decals (vfx/decals.js): one lit InstancedMesh with ring-buffered holes/blood/scorch.
//  - Debris (vfx/debris.js): a small CPU pool of tumbling lit chunks for explosions.
//  - Player muzzle flash (vfx/muzzle.js) lives in the viewmodel scene.
//  - Ambient motes/embers/sand (vfx/ambient.js) wrap around the camera in the shader.
//  - A fixed set of PointLights is created once and only their intensity changes, so
//    lit materials never recompile mid-fight.
//
// Service: ctx.services.vfx = { impact, explosion, tracer, muzzleFlash, blood, decal,
//   fire, stopFires, flash, dust, clear, stats }
import * as THREE from 'three';
import { createParticleAtlas, createDecalAtlas, TILE, DECAL } from './vfx/atlas.js';
import { ParticlePool, createParticleUniforms } from './vfx/particles.js';
import { DecalPool, holeDecalFor } from './vfx/decals.js';
import { DebrisPool } from './vfx/debris.js';
import { ViewmodelFlash } from './vfx/muzzle.js';
import { AmbientParticles, AMBIENT_PRESETS } from './vfx/ambient.js';

export const VFX_QUALITY_SCALE = Object.freeze({ low: 0.4, medium: 0.7, high: 1, ultra: 1.35 });

const SOFT_CAPACITY = 4096;
const GLOW_CAPACITY = 4096;
const MAX_EMITTERS = 8;
const EXPLOSIVE_WEAPONS = new Set(['frag', 'flash', 'explosion', 'barrel', 'generic', 'set_piece', 'rocket', 'c4', 'charge']);
const TRACER_EVERY = { rifle: 3, smg: 3, lmg: 2, sniper: 1, shotgun: 0, pistol: 0 };

// --- small helpers (no allocations) -----------------------------------------
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const _d = { x: 0, y: 0, z: 0 };
function randDir(out = _d) {
  let x, y, z, l;
  do { x = Math.random() * 2 - 1; y = Math.random() * 2 - 1; z = Math.random() * 2 - 1; l = x * x + y * y + z * z; } while (l > 1 || l < 1e-4);
  l = Math.sqrt(l); out.x = x / l; out.y = y / l; out.z = z / l;
  return out;
}
/** Direction inside a cone around n (spread 0 = exactly n, 1 = very wide). */
const _c = { x: 0, y: 0, z: 0 };
function cone(n, spread, out = _c) {
  randDir(_d);
  let x = n.x + _d.x * spread, y = n.y + _d.y * spread, z = n.z + _d.z * spread;
  const l = Math.hypot(x, y, z) || 1;
  out.x = x / l; out.y = y / l; out.z = z / l;
  return out;
}

function lin(hex, mul = 1) { const c = new THREE.Color(hex); return [c.r * mul, c.g * mul, c.b * mul]; }

// surface palettes (linear). dust = airborne powder, bits = chips/clods/splinters
const PAL = {
  concrete: { dust: lin(0xa29d93), bits: lin(0x6f6b64) },
  asphalt: { dust: lin(0x6b6762), bits: lin(0x2f2e2c) },
  tile: { dust: lin(0xd2cdc3), bits: lin(0xb9b3a8) },
  wood: { dust: lin(0x93795a), bits: lin(0xb48d60) },
  sand: { dust: lin(0xc8a878), bits: lin(0x9e8056) },
  dirt: { dust: lin(0x85715a), bits: lin(0x4e3f2e) },
  grass: { dust: lin(0x7a7355), bits: lin(0x4c4a2f) },
  snow: { dust: lin(0xeef3f8), bits: lin(0xdfe7ef) },
  water: { dust: lin(0xd4dfe4), bits: lin(0xc3d3da) },
  glass: { dust: lin(0xdbe6ea), bits: lin(0xcfe4ea) },
  metal: { dust: lin(0x8c8b88), bits: lin(0x55575a) },
};
const BLOOD = lin(0x4a0907);
const BLOOD_DROP = lin(0x5c0b08);

function surfaceGroup(s) {
  switch (s) {
    case 'metal': return 'metal';
    case 'wood': return 'wood';
    case 'sand': case 'dirt': case 'grass': return 'soil';
    case 'snow': return 'snow';
    case 'water': return 'water';
    case 'glass': return 'glass';
    case 'flesh': return 'flesh';
    default: return 'masonry';
  }
}

class PulseLight {
  constructor(scene, color, distance, name) {
    this.light = new THREE.PointLight(color, 0, distance, 2);
    this.light.name = name;
    this.light.castShadow = false;
    this.base = new THREE.Color(color);
    scene.add(this.light);
    this.t = 1; this.dur = 1; this.peak = 0; this.flicker = 0;
  }
  pulse(x, y, z, peak, dur, color, flicker = 0) {
    this.light.position.set(x, y, z);
    this.peak = peak; this.dur = dur; this.t = 0; this.flicker = flicker;
    this.light.color.setRGB(color ? color[0] : this.base.r, color ? color[1] : this.base.g, color ? color[2] : this.base.b);
  }
  get level() { return this.t >= 1 ? 0 : this.peak * (1 - this.t) * (1 - this.t); }
  update(dt) {
    if (this.t >= 1) { if (this.light.intensity !== 0) this.light.intensity = 0; return; }
    this.t = Math.min(1, this.t + dt / this.dur);
    const k = 1 - this.t;
    this.light.intensity = this.peak * k * k * (1 + this.flicker * (Math.random() - 0.5));
  }
  kill() { this.t = 1; this.light.intensity = 0; }
}

export function createVfxSystem() {
  let ctx = null;
  let uniforms = null, soft = null, glow = null, decals = null, debris = null, vmFlash = null, ambient = null;
  let muzzleLight = null, flashLight = null, fireLight = null;
  let time = 0, q = 1, ambientTimer = 0;
  let playerShots = 0, lastPlayerTick = -1;
  const enemyShots = Object.create(null);
  const enemyTick = Object.create(null);
  const emitters = [];
  for (let i = 0; i < MAX_EMITTERS; i++) emitters.push({ active: false, x: 0, y: 0, z: 0, scale: 1, end: 0, accF: 0, accS: 0, accE: 0, accG: 0, born: 0 });
  let groundDust = PAL.concrete;
  let ambientPresetName = 'none';
  const tmpV = new THREE.Vector3();
  const muzzleWorld = { x: 0, y: 0, z: 0 };
  const UP = { x: 0, y: 1, z: 0 };
  const stats = { spawned: 0, decals: 0, explosions: 0, impacts: 0 };

  // ---------------------------------------------------------------------------
  // utilities
  const camPos = () => ctx.camera.position;
  function distToCam(p) { const c = camPos(); return Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z); }
  function cnt(n, scale = q) { const v = n * scale; const f = Math.floor(v); return f + (Math.random() < v - f ? 1 : 0); }
  function groundAt(x, z, fromY) {
    try { return ctx.world?.groundHeight?.(x, z, fromY) ?? 0; } catch { return 0; }
  }
  function setC(p, c, m, a, c1, m1, a1) {
    p.r0 = c[0] * m; p.g0 = c[1] * m; p.b0 = c[2] * m; p.a0 = a;
    p.r1 = c1[0] * m1; p.g1 = c1[1] * m1; p.b1 = c1[2] * m1; p.a1 = a1;
  }
  function at(p, pt, n, off) { p.x = pt.x + (n ? n.x * off : 0); p.y = pt.y + (n ? n.y * off : 0); p.z = pt.z + (n ? n.z * off : 0); }
  function vel(p, d, s) { p.vx = d.x * s; p.vy = d.y * s; p.vz = d.z * s; }
  function emit(pool) { pool.emit(); stats.spawned++; }

  function computeMuzzleWorld() {
    const e = ctx.camera.matrixWorld.elements;
    const ads = ctx.state.player?.ads || 0;
    const rx = 0.11 * (1 - ads), uy = -0.09 + 0.045 * ads, fz = 0.8;
    muzzleWorld.x = e[12] + e[0] * rx + e[4] * uy - e[8] * fz;
    muzzleWorld.y = e[13] + e[1] * rx + e[5] * uy - e[9] * fz;
    muzzleWorld.z = e[14] + e[2] * rx + e[6] * uy - e[10] * fz;
    return muzzleWorld;
  }

  // ---------------------------------------------------------------------------
  // effects
  function hitFlash(pt, n, size, col, mul, life = 0.05) {
    const p = glow.begin();
    at(p, pt, n, 0.05); p.life = life; p.size0 = size; p.size1 = size * 1.3; p.tile = TILE.GLOW; p.rot = rand(0, 6.28);
    setC(p, col, mul, 1, col, mul * 0.5, 0.6); p.fadeIn = 0.01;
    emit(glow);
  }

  function sparks(pt, n, count, speedMin, speedMax, spread, floor, hot = 1) {
    for (let i = 0; i < count; i++) {
      const p = glow.begin();
      at(p, pt, n, 0.03);
      vel(p, cone(n, spread), rand(speedMin, speedMax));
      p.life = rand(0.18, 0.55) * (hot > 1 ? 1.6 : 1); p.size0 = p.size1 = rand(0.008, 0.015) * (hot > 1 ? 1.6 : 1);
      p.mode = 2; p.stretch = 0.028; p.tile = TILE.STREAK; p.drag = 1.4; p.grav = 1; p.floor = floor;
      p.r0 = 1 * 9; p.g0 = 0.78 * 9; p.b0 = 0.45 * 9; p.a0 = 1; p.r1 = 1 * 4; p.g1 = 0.3 * 4; p.b1 = 0.06 * 4; p.a1 = 1;
      p.fadeIn = 0.01;
      emit(glow);
    }
  }

  function puff(pt, n, tile, col, alpha, size0, size1, life, speed, drag, grav, wind = 0.5, delay = 0) {
    const p = soft.begin();
    at(p, pt, n, 0.04);
    cone(n || UP, 0.45);
    p.vx = _c.x * speed; p.vy = _c.y * speed; p.vz = _c.z * speed;
    p.life = life; p.size0 = size0; p.size1 = size1; p.tile = tile; p.drag = drag; p.grav = grav; p.wind = wind;
    p.rot = rand(0, 6.28); p.spin = rand(-0.8, 0.8); p.delay = delay;
    setC(p, col, 1, alpha, col, 1.08, 0); p.fadeIn = 0.04;
    emit(soft);
  }

  function bits(pt, n, count, col, sizeMin, sizeMax, speedMin, speedMax, spread, floor, stretched = false) {
    for (let i = 0; i < count; i++) {
      const p = soft.begin();
      at(p, pt, n, 0.03);
      vel(p, cone(n, spread), rand(speedMin, speedMax));
      p.life = rand(0.6, 1.15); p.size0 = p.size1 = rand(sizeMin, sizeMax);
      p.tile = TILE.CHIP; p.grav = 1; p.drag = 0.45; p.floor = floor; p.spin = rand(-16, 16); p.rot = rand(0, 6.28);
      if (stretched) { p.mode = 2; p.stretch = 0.03; }
      const s = rand(0.8, 1.15);
      setC(p, col, s, 1, col, s, 1); p.fadeIn = 0.01;
      emit(soft);
    }
  }

  function impact(point, normal, surface = 'concrete', opts = undefined) {
    if (!soft || !point) return;
    const n = normal && (normal.x || normal.y || normal.z) ? normal : UP;
    const dist = distToCam(point);
    if (dist > 240) return;
    const lod = dist < 25 ? 1 : dist < 70 ? 0.6 : 0.35;
    const k = q * lod;
    const grp = surfaceGroup(surface);
    const pal = PAL[surface] || PAL[grp] || PAL.concrete;
    const floor = groundAt(point.x, point.z, point.y + 0.05);
    stats.impacts++;
    switch (grp) {
      case 'metal': {
        hitFlash(point, n, 0.32, [1, 0.8, 0.55], 6, 0.06);
        const p = glow.begin(); at(p, point, n, 0.06); p.life = 0.06; p.size0 = 0.22; p.size1 = 0.3; p.tile = TILE.GLINT; p.rot = rand(0, 6.28);
        setC(p, [1, 0.85, 0.6], 5, 1, [1, 0.6, 0.3], 3, 0.5); emit(glow);
        sparks(point, n, cnt(14, k), 4, 13, 1.0, floor);
        puff(point, n, TILE.MIST, pal.dust, 0.28, 0.05, 0.5, 0.7, 1.4, 4, -0.02);
        bits(point, n, cnt(3, k), pal.bits, 0.008, 0.016, 2, 5, 0.9, floor);
        break;
      }
      case 'wood': {
        hitFlash(point, n, 0.14, [1, 0.7, 0.4], 1.5, 0.04);
        bits(point, n, cnt(9, k), pal.bits, 0.01, 0.02, 3, 7, 0.85, floor, true);
        puff(point, n, TILE.MIST, pal.dust, 0.5, 0.05, 0.45, 0.4, 3.5, 5, -0.02);
        for (let i = 0, c = cnt(2, k); i < c; i++) puff(point, n, TILE.DUST, pal.dust, 0.38, 0.12, rand(0.7, 1.0), rand(1.1, 1.8), rand(0.6, 1.2), 2.6, -0.03, 0.6);
        break;
      }
      case 'soil': {
        for (let i = 0, c = Math.max(1, cnt(3, k)); i < c; i++) {
          const p = soft.begin(); at(p, point, n, 0.03);
          cone(n, 0.5); p.vx = _c.x * rand(2.5, 5) + (Math.random() - 0.5); p.vy = _c.y * rand(2.5, 5) + rand(1, 2.5); p.vz = _c.z * rand(2.5, 5) + (Math.random() - 0.5);
          p.life = rand(0.55, 0.95); p.size0 = rand(0.14, 0.24); p.size1 = rand(0.6, 1.0); p.tile = TILE.SPECKS; p.grav = 0.8; p.drag = 1.2;
          p.rot = rand(0, 6.28); p.spin = rand(-1, 1); setC(p, pal.bits, 1, 0.95, pal.bits, 1.1, 0.5); p.fadeIn = 0.02; emit(soft);
        }
        puff(point, n, TILE.MIST, pal.dust, 0.6, 0.1, 0.75, 0.6, 4, 4.5, -0.02);
        for (let i = 0, c = cnt(2, k); i < c; i++) puff(point, n, TILE.DUST, pal.dust, 0.42, 0.3, rand(1.3, 2.0), rand(1.6, 2.8), rand(0.6, 1.2), 2, -0.03, 0.8, 0.05);
        bits(point, n, cnt(6, k), pal.bits, 0.02, 0.05, 2.5, 6, 0.7, floor);
        break;
      }
      case 'snow': {
        puff(point, n, TILE.MIST, pal.dust, 0.75, 0.1, 0.8, 0.55, 3.5, 4.5, -0.01);
        for (let i = 0, c = cnt(3, k); i < c; i++) puff(point, n, TILE.DUST, pal.dust, 0.62, 0.2, rand(1.1, 1.6), rand(1.6, 2.4), rand(0.8, 1.6), 2.2, -0.01, 0.8, 0.03);
        bits(point, n, cnt(5, k), pal.bits, 0.02, 0.045, 2, 5, 0.7, floor);
        for (let i = 0, c = cnt(4, k); i < c; i++) {
          const p = glow.begin(); at(p, point, n, 0.05); vel(p, cone(n, 1), rand(0.5, 1.8));
          p.life = rand(0.2, 0.45); p.size0 = p.size1 = rand(0.04, 0.07); p.tile = TILE.GLINT; p.drag = 2; p.grav = 0.2; p.rot = rand(0, 6.28);
          setC(p, [0.9, 0.95, 1], 2.5, 1, [0.9, 0.95, 1], 2, 0.4); emit(glow);
        }
        break;
      }
      case 'water': {
        const wp = { x: point.x, y: point.y, z: point.z };
        for (let i = 0, c = cnt(14, k); i < c; i++) {
          const p = soft.begin(); at(p, wp, UP, 0.02);
          p.vx = (Math.random() - 0.5) * 2.2; p.vy = rand(2.5, 6.5); p.vz = (Math.random() - 0.5) * 2.2;
          p.life = rand(0.5, 0.9); p.size0 = p.size1 = rand(0.018, 0.032); p.mode = 2; p.stretch = 0.03; p.tile = TILE.STREAK;
          p.grav = 1; p.drag = 0.3; p.floor = point.y - 0.02; setC(p, pal.dust, 1.2, 0.85, pal.dust, 1.2, 0.6); p.fadeIn = 0.01; emit(soft);
        }
        { const p = soft.begin(); at(p, wp, UP, 0.1); p.vy = 2.6; p.life = 0.55; p.size0 = 0.2; p.size1 = 0.9; p.tile = TILE.SPRAY; p.grav = 0.7; p.drag = 1;
          p.rot = rand(0, 6.28); setC(p, pal.dust, 1.2, 0.7, pal.dust, 1.2, 0); emit(soft); }
        puff(wp, UP, TILE.MIST, pal.dust, 0.25, 0.25, 1.2, 1.0, 0.8, 2.5, -0.01);
        { const p = soft.begin(); at(p, wp, UP, 0.0); p.life = 0.9; p.size0 = 0.1; p.size1 = 1.7; p.mode = 1; p.tile = TILE.RING; p.rot = rand(0, 6.28);
          setC(p, pal.dust, 1.3, 0.55, pal.dust, 1.3, 0); p.fadeIn = 0.02; emit(soft); }
        break;
      }
      case 'glass': {
        hitFlash(point, n, 0.12, [0.9, 0.95, 1], 2, 0.04);
        for (let i = 0, c = cnt(9, k); i < c; i++) {
          const p = soft.begin(); at(p, point, n, 0.02);
          // glass mostly falls out the far side as well as back toward the shooter
          const side = Math.random() < 0.5 ? 1 : -1;
          const nn = { x: n.x * side, y: n.y * side, z: n.z * side };
          vel(p, cone(nn, 0.8), rand(1.5, 4.5)); p.life = rand(0.6, 1.1); p.size0 = p.size1 = rand(0.012, 0.03);
          p.mode = 2; p.stretch = 0.02; p.tile = TILE.CHIP; p.grav = 1; p.drag = 0.3; p.floor = floor;
          setC(p, pal.bits, 1.3, 0.75, pal.bits, 1.3, 0.75); emit(soft);
        }
        for (let i = 0, c = cnt(5, k); i < c; i++) {
          const p = glow.begin(); at(p, point, n, 0.03); vel(p, cone(n, 1.2), rand(0.8, 3)); p.grav = 0.8; p.drag = 0.8;
          p.life = rand(0.15, 0.4); p.size0 = p.size1 = rand(0.06, 0.12); p.tile = TILE.GLINT; p.rot = rand(0, 6.28); p.spin = rand(-4, 4);
          setC(p, [1, 1, 1], 3, 1, [0.9, 0.95, 1], 2, 0.5); emit(glow);
        }
        puff(point, n, TILE.MIST, pal.dust, 0.2, 0.05, 0.4, 0.5, 1.2, 4, -0.01);
        break;
      }
      case 'flesh':
        blood(point, normal ? { x: -normal.x, y: -normal.y, z: -normal.z } : null, opts);
        return;
      default: { // masonry: concrete, asphalt, tile, brick, plaster...
        hitFlash(point, n, 0.2, [1, 0.72, 0.42], 2.4, 0.045);
        puff(point, n, TILE.MIST, pal.dust, 0.7, 0.06, rand(0.5, 0.7), rand(0.35, 0.6), rand(2.5, 4.5), 5, -0.02);
        for (let i = 0, c = Math.max(1, cnt(2, k)); i < c; i++) puff(point, n, TILE.DUST, pal.dust, 0.42, 0.15, rand(0.9, 1.4), rand(1.4, 2.4), rand(0.8, 1.6), 2.5, -0.03, 0.6, 0.03);
        bits(point, n, cnt(7, k), pal.bits, 0.015, 0.04, 3, 7, 0.9, floor);
        bits(point, n, cnt(4, k), pal.bits, 0.006, 0.01, 4, 9, 0.7, floor, true);
        if (Math.random() < 0.3) sparks(point, n, cnt(3, k), 5, 11, 0.7, floor);
      }
    }
    if (opts?.decal !== false) {
      const dd = holeDecalFor(surface);
      if (dd && dist < 120) {
        decals.place('hole', dd.tile, point, n, dd.size * rand(0.85, 1.15), { tint: dd.tint, roughness: dd.rough });
        stats.decals++;
      }
    }
  }

  function blood(point, dir, opts = undefined) {
    if (!soft || !point) return;
    const d = dir && (dir.x || dir.y || dir.z) ? dir : randDir({ x: 0, y: 0, z: 0 });
    const dist = distToCam(point);
    if (dist > 160) return;
    const k = q * (dist < 30 ? 1 : 0.6);
    const head = !!opts?.headshot;
    const big = head ? 1.35 : 1;
    for (let i = 0, c = 2 + (head ? 1 : 0); i < c; i++) {
      const p = soft.begin(); at(p, point, null, 0);
      cone(d, 0.5); const s = rand(0.8, 1.9);
      p.vx = _c.x * s; p.vy = _c.y * s + 0.2; p.vz = _c.z * s;
      p.life = rand(0.32, 0.58); p.size0 = rand(0.07, 0.11) * big; p.size1 = rand(0.45, 0.7) * big; p.tile = TILE.MIST;
      p.drag = 5; p.grav = 0.06; p.rot = rand(0, 6.28); p.spin = rand(-1, 1); p.fadeIn = 0.03;
      setC(p, BLOOD, 1, 0.78, BLOOD, 0.8, 0); emit(soft);
    }
    { const p = soft.begin(); at(p, point, null, 0); p.vx = -d.x * 0.8; p.vy = -d.y * 0.8; p.vz = -d.z * 0.8;
      p.life = 0.24; p.size0 = 0.05; p.size1 = 0.3 * big; p.tile = TILE.MIST; p.drag = 6; p.rot = rand(0, 6.28);
      setC(p, BLOOD, 1, 0.5, BLOOD, 1, 0); emit(soft); }
    const floor = groundAt(point.x, point.z, point.y);
    for (let i = 0, c = cnt(7 * big, k); i < c; i++) {
      const p = soft.begin(); at(p, point, null, 0);
      vel(p, cone(d, 0.65), rand(2, 5.5)); p.life = rand(0.35, 0.7); p.size0 = p.size1 = rand(0.006, 0.012);
      p.mode = 2; p.stretch = 0.02; p.tile = TILE.STREAK; p.grav = 1; p.drag = 0.4; p.floor = floor;
      setC(p, BLOOD_DROP, 1, 0.92, BLOOD_DROP, 0.8, 0.9); p.fadeIn = 0.01; emit(soft);
    }
    // splatter on whatever is behind the target
    if (opts?.decal !== false && Math.random() < 0.6 && ctx.world?.raycast) {
      try {
        const r = ctx.world.raycast(point, d, 3.2, { enemies: false, player: false });
        if (r?.hit && r.point && r.normal && r.surface !== 'water') {
          decals.place('blood', Math.random() < 0.5 ? DECAL.BLOOD0 : DECAL.BLOOD1, r.point, r.normal, rand(0.35, 0.75) * big, { roughness: 0.35, alpha: 0.9 });
        } else if (point.y - floor < 2.2 && Math.random() < 0.5) {
          const gp = { x: point.x + d.x * rand(0.3, 1.1), y: floor, z: point.z + d.z * rand(0.3, 1.1) };
          decals.place('blood', DECAL.BLOOD1, gp, UP, rand(0.3, 0.6), { roughness: 0.35, alpha: 0.85 });
        }
      } catch { /* physics not ready */ }
    }
  }

  function tracer(from, to, opts = undefined) {
    if (!glow || !from || !to) return;
    const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
    const len = Math.hypot(dx, dy, dz);
    if (len < 2) return;
    const speed = opts?.speed ?? 430;
    const p = glow.begin();
    p.x = from.x; p.y = from.y; p.z = from.z;
    p.vx = dx / len * speed; p.vy = dy / len * speed; p.vz = dz / len * speed;
    p.life = len / speed; p.size0 = p.size1 = opts?.width ?? 0.03;
    p.mode = 2; p.stretch = (opts?.length ?? 5.5) / speed; p.tile = TILE.STREAK;
    const m = opts?.intensity ?? 7;
    const col = opts?.color ?? [1, 0.72, 0.42];
    setC(p, col, m, opts?.alpha ?? 1, col, m, opts?.alpha ?? 1); p.fadeIn = 0.0001; p.fadeOut = false;
    emit(glow);
  }

  /**
   * World-space muzzle flash. For the player also drives the viewmodel flash.
   * @param {{x,y,z}} position @param {{x,y,z}} dir
   * @param {{player?:boolean, weaponId?:string, suppressed?:boolean, scale?:number, light?:boolean}} [opts]
   */
  function muzzleFlash(position, dir, opts = undefined) {
    if (!glow) return;
    const suppressed = !!opts?.suppressed;
    const s = (opts?.scale ?? 1) * (suppressed ? 0.35 : 1);
    if (opts?.player) {
      vmFlash?.fire(opts.weaponId, suppressed);
      const mw = position || computeMuzzleWorld();
      if (!suppressed) muzzleLight.pulse(mw.x, mw.y + 0.1, mw.z, rand(16, 24) * s, 0.06, null, 0.3);
      // faint barrel smoke that drifts in the world
      const p = soft.begin(); p.x = mw.x; p.y = mw.y; p.z = mw.z;
      if (dir) { p.vx = dir.x * 1.2; p.vy = dir.y * 1.2 + 0.25; p.vz = dir.z * 1.2; }
      p.life = rand(0.7, 1.1); p.size0 = 0.06; p.size1 = 0.45; p.tile = TILE.SMOKE1; p.drag = 3; p.grav = -0.05; p.wind = 0.7;
      p.rot = rand(0, 6.28); p.spin = rand(-0.6, 0.6); setC(p, PAL.metal.dust, 1, suppressed ? 0.07 : 0.11, PAL.metal.dust, 1, 0); p.fadeIn = 0.1;
      emit(soft);
      return;
    }
    if (!position) return;
    const d = dir || UP;
    const x = position.x + d.x * 0.55, y = position.y + d.y * 0.55, z = position.z + d.z * 0.55;
    let p = glow.begin(); p.x = x; p.y = y; p.z = z; p.life = 0.055; p.size0 = 0.5 * s; p.size1 = 0.62 * s; p.tile = TILE.STAR; p.rot = rand(0, 6.28);
    setC(p, [1, 0.78, 0.45], 6, 1, [1, 0.6, 0.3], 4, 0.6); p.fadeIn = 0.01; emit(glow);
    p = glow.begin(); p.x = x; p.y = y; p.z = z; p.life = 0.07; p.size0 = 1.1 * s; p.size1 = 1.3 * s; p.tile = TILE.GLOW;
    setC(p, [1, 0.6, 0.25], 2.2, 0.9, [1, 0.5, 0.2], 1.5, 0); p.fadeIn = 0.01; emit(glow);
    // short forward tongue
    p = glow.begin(); p.x = x; p.y = y; p.z = z; p.vx = d.x * 9; p.vy = d.y * 9; p.vz = d.z * 9; p.life = 0.045; p.size0 = p.size1 = 0.09 * s;
    p.mode = 2; p.stretch = 0.035; p.tile = TILE.STREAK; setC(p, [1, 0.7, 0.35], 6, 1, [1, 0.5, 0.2], 4, 1); emit(glow);
    p = soft.begin(); p.x = x; p.y = y; p.z = z; p.vx = d.x * 1.5; p.vy = d.y * 1.5 + 0.2; p.vz = d.z * 1.5;
    p.life = rand(0.7, 1.0); p.size0 = 0.1; p.size1 = 0.6; p.tile = TILE.SMOKE2; p.drag = 3; p.grav = -0.04; p.wind = 0.7; p.rot = rand(0, 6.28);
    setC(p, PAL.metal.dust, 1, 0.16 * (suppressed ? 0.5 : 1), PAL.metal.dust, 1, 0); p.fadeIn = 0.08; emit(soft);
    if (opts?.light !== false && !suppressed && flashLight.level < 8) {
      flashLight.pulse(x, y + 0.1, z, rand(14, 20), 0.07, [1, 0.66, 0.35], 0.3);
    }
  }

  function explosion(pos, radius = 6, opts = undefined) {
    if (!soft || !pos) return;
    const r = clamp(radius || 6, 0.5, 40);
    const S = clamp(r / 6, 0.35, 3);
    const sq = Math.sqrt(S);
    const dist = distToCam(pos);
    const lod = dist < 60 ? 1 : dist < 140 ? 0.6 : 0.35;
    const k = q * lod;
    const ground = groundAt(pos.x, pos.z, pos.y + 0.5);
    const nearGround = pos.y - ground < r * 0.7;
    const cx = pos.x, cy = Math.max(pos.y, ground) + 0.3 * S, cz = pos.z;
    stats.explosions++;
    let p;

    // flash + afterglow
    p = glow.begin(); p.x = cx; p.y = cy + 0.4 * S; p.z = cz; p.life = 0.16; p.size0 = 3 * S; p.size1 = 7.5 * S; p.tile = TILE.GLOW;
    setC(p, [1, 0.86, 0.62], 10, 1, [1, 0.55, 0.22], 4, 0); p.fadeIn = 0.01; emit(glow);
    p = glow.begin(); p.x = cx; p.y = cy + 0.6 * S; p.z = cz; p.life = 0.5; p.size0 = 3.5 * S; p.size1 = 5.5 * S; p.tile = TILE.GLOW;
    setC(p, [1, 0.5, 0.17], 2.6, 0.85, [0.9, 0.3, 0.08], 1.2, 0); p.fadeIn = 0.02; emit(glow);

    // fireball
    for (let i = 0, c = Math.max(6, cnt(20 * sq, k)); i < c; i++) {
      p = glow.begin(); randDir(); _d.y = Math.abs(_d.y) * 0.9 + 0.15;
      p.x = cx + _d.x * 0.4 * S; p.y = cy + _d.y * 0.3 * S; p.z = cz + _d.z * 0.4 * S;
      vel(p, _d, rand(3, 9) * S); p.drag = 4.5; p.grav = -0.35; p.life = rand(0.45, 1.0) * (0.85 + 0.15 * S);
      p.size0 = rand(1.0, 1.6) * S; p.size1 = rand(2.4, 3.6) * S; p.tile = Math.random() < 0.5 ? TILE.FLAME0 : TILE.FLAME1;
      p.rot = rand(0, 6.28); p.spin = rand(-1.2, 1.2); p.delay = rand(0, 0.05); p.fadeIn = 0.03;
      setC(p, [1, 0.7, 0.36], rand(5, 8), 1, [0.6, 0.12, 0.025], 1.4, 0); emit(glow);
    }

    // smoke body
    for (let i = 0, c = Math.max(5, cnt(18 * Math.pow(S, 0.6), k)); i < c; i++) {
      p = soft.begin(); randDir(); _d.y = Math.abs(_d.y) * 0.6 + 0.25;
      const off = rand(0.2, 0.8) * r * 0.35;
      p.x = cx + _d.x * off; p.y = cy + _d.y * off; p.z = cz + _d.z * off;
      p.vx = _d.x * rand(2, 6) * S; p.vy = _d.y * rand(2, 6) * S + rand(1.5, 3); p.vz = _d.z * rand(2, 6) * S;
      p.drag = 1.3; p.grav = -0.16; p.wind = 1; p.life = rand(4, 7) * (0.8 + 0.2 * S);
      p.size0 = rand(1.4, 2.2) * S; p.size1 = rand(5, 7.5) * S; p.tile = TILE.SMOKE0 + ((Math.random() * 3) | 0);
      p.rot = rand(0, 6.28); p.spin = rand(-0.25, 0.25); p.delay = rand(0.04, 0.3); p.fadeIn = 0.06;
      setC(p, [0.06, 0.054, 0.048], 1, rand(0.7, 0.9), [0.2, 0.19, 0.18], 1, 0.25); emit(soft);
    }
    // rolling column that keeps feeding for a second or two
    for (let i = 0, c = Math.max(3, cnt(10 * sq, k)); i < c; i++) {
      p = soft.begin();
      p.x = cx + rand(-0.5, 0.5) * S; p.y = cy + rand(0, 0.6) * S; p.z = cz + rand(-0.5, 0.5) * S;
      p.vx = rand(-0.6, 0.6); p.vy = rand(2.5, 4.5) * sq; p.vz = rand(-0.6, 0.6);
      p.drag = 0.7; p.grav = -0.1; p.wind = 1.2; p.life = rand(5, 8); p.delay = 0.25 + (i / c) * rand(1.2, 2.0);
      p.size0 = 2 * S; p.size1 = rand(6, 9) * S; p.tile = TILE.SMOKE0 + ((Math.random() * 3) | 0);
      p.rot = rand(0, 6.28); p.spin = rand(-0.2, 0.2); p.fadeIn = 0.08;
      setC(p, [0.085, 0.08, 0.075], 1, 0.6, [0.25, 0.24, 0.23], 1, 0.12); emit(soft);
    }

    // sparks
    for (let i = 0, c = cnt(40 * S, k); i < c; i++) {
      p = glow.begin(); randDir(); _d.y = Math.abs(_d.y) * 0.9 + 0.05;
      p.x = cx; p.y = cy; p.z = cz; vel(p, _d, rand(8, 24) * sq);
      p.mode = 2; p.tile = TILE.STREAK; p.stretch = 0.03; p.size0 = p.size1 = rand(0.015, 0.03);
      p.drag = 0.9; p.grav = 1; p.life = rand(0.5, 1.5); p.floor = ground;
      setC(p, [1, 0.75, 0.4], 10, 1, [1, 0.3, 0.05], 4, 1); p.fadeIn = 0.01; emit(glow);
    }
    // lingering embers
    for (let i = 0, c = cnt(14 * S, k); i < c; i++) {
      p = glow.begin(); randDir();
      p.x = cx + _d.x * 0.5 * S; p.y = cy + 0.5 * S; p.z = cz + _d.z * 0.5 * S;
      const s = rand(2, 6); p.vx = _d.x * s; p.vy = Math.abs(_d.y) * s + 2; p.vz = _d.z * s;
      p.drag = 1.2; p.grav = -0.06; p.wind = 1; p.life = rand(1.5, 3.5); p.size0 = 0.07; p.size1 = 0.03; p.tile = TILE.GLOW;
      setC(p, [1, 0.55, 0.18], 5, 1, [1, 0.3, 0.05], 3, 0.3); p.fadeIn = 0.05; emit(glow);
    }
    // dark debris specks
    for (let i = 0, c = cnt(28 * S, k); i < c; i++) {
      p = soft.begin(); randDir(); _d.y = Math.abs(_d.y) * 0.8 + 0.2;
      p.x = cx; p.y = cy; p.z = cz; vel(p, _d, rand(5, 15) * sq);
      p.size0 = p.size1 = rand(0.04, 0.12) * sq; p.tile = TILE.CHIP; p.grav = 1; p.drag = 0.25; p.life = rand(1.2, 2.4);
      p.spin = rand(-12, 12); p.rot = rand(0, 6.28); p.floor = ground;
      setC(p, [0.06, 0.055, 0.05], 1, 1, [0.06, 0.055, 0.05], 1, 1); p.fadeIn = 0.01; emit(soft);
    }

    if (nearGround) {
      const dust = groundDust.dust;
      for (let i = 0, c = Math.max(4, cnt(14 * sq, k)); i < c; i++) {
        p = soft.begin();
        const a = (i / c) * Math.PI * 2 + rand(-0.2, 0.2), ca = Math.cos(a), sa = Math.sin(a);
        p.x = cx + ca * 0.6 * S; p.y = ground + 0.35 * S; p.z = cz + sa * 0.6 * S;
        const s = rand(7, 13) * sq; p.vx = ca * s; p.vy = rand(0.3, 1.0); p.vz = sa * s;
        p.drag = 2.6; p.grav = -0.03; p.wind = 0.6; p.life = rand(1.8, 3.2); p.size0 = 1.2 * S; p.size1 = rand(3.5, 5) * S;
        p.tile = TILE.DUST; p.rot = rand(0, 6.28); p.spin = rand(-0.3, 0.3); p.fadeIn = 0.05;
        setC(p, dust, 1, 0.55, dust, 1.1, 0); emit(soft);
      }
      p = soft.begin(); p.x = cx; p.y = ground + 0.05; p.z = cz; p.mode = 1; p.tile = TILE.RING; p.life = 0.45;
      p.size0 = 0.5 * S; p.size1 = r * 2.8; p.rot = rand(0, 6.28); setC(p, dust, 1.4, 0.5, dust, 1.4, 0); p.fadeIn = 0.02; emit(soft);
      decals.place('scorch', Math.random() < 0.5 ? DECAL.SCORCH0 : DECAL.SCORCH1, { x: cx, y: ground, z: cz }, UP, r * 0.8 * rand(0.9, 1.15), { alpha: 0.95, roughness: 1 });
    }

    // tumbling chunks
    const chunkCol = groundDust.bits;
    for (let i = 0, c = cnt(9 * S, k); i < c; i++) {
      randDir(); _d.y = Math.abs(_d.y) * 0.8 + 0.3;
      const s = rand(6, 14) * sq;
      const tone = rand(0.6, 1.1);
      debris.spawn(cx + _d.x * 0.3, cy + 0.2, cz + _d.z * 0.3, _d.x * s, _d.y * s, _d.z * s, rand(0.06, 0.16) * sq, ground,
        i % 3 === 0 ? [0.05 * tone, 0.045 * tone, 0.04 * tone] : [chunkCol[0] * tone, chunkCol[1] * tone, chunkCol[2] * tone],
        i < 3 && q >= 1 ? 1 : 0);
    }

    flashLight.pulse(cx, cy + 1, cz, 520 * S * S, 0.6, [1, 0.6, 0.28], 0.25);
    if (opts?.persistent) fire({ x: pos.x, y: ground, z: pos.z }, { scale: clamp(r * 0.28, 0.8, 3) });
  }

  function flashPop(pos) {
    if (!glow || !pos) return;
    let p = glow.begin(); p.x = pos.x; p.y = pos.y + 0.2; p.z = pos.z; p.life = 0.12; p.size0 = 2; p.size1 = 9; p.tile = TILE.GLOW;
    setC(p, [1, 0.98, 0.95], 14, 1, [1, 0.95, 0.9], 4, 0); p.fadeIn = 0.01; emit(glow);
    p = glow.begin(); p.x = pos.x; p.y = pos.y + 0.2; p.z = pos.z; p.life = 0.06; p.size0 = 1.2; p.size1 = 1.6; p.tile = TILE.GLINT; p.rot = rand(0, 6.28);
    setC(p, [1, 1, 1], 12, 1, [1, 1, 1], 8, 0.5); emit(glow);
    for (let i = 0, c = cnt(16); i < c; i++) {
      p = glow.begin(); randDir(); p.x = pos.x; p.y = pos.y + 0.15; p.z = pos.z; vel(p, _d, rand(4, 10));
      p.mode = 2; p.tile = TILE.STREAK; p.stretch = 0.025; p.size0 = p.size1 = 0.012; p.drag = 2; p.grav = 0.6; p.life = rand(0.2, 0.45);
      setC(p, [1, 0.95, 0.85], 8, 1, [1, 0.8, 0.5], 4, 1); emit(glow);
    }
    for (let i = 0, c = Math.max(2, cnt(5)); i < c; i++) puff({ x: pos.x, y: pos.y + 0.2, z: pos.z }, UP, TILE.SMOKE0 + (i % 3), [0.55, 0.55, 0.55], 0.45, 0.4, rand(2, 3), rand(2, 3.2), rand(0.6, 1.5), 1.5, -0.05, 0.8);
    flashLight.pulse(pos.x, pos.y + 0.6, pos.z, 900, 0.2, [1, 0.97, 0.92], 0);
  }

  function dust(pos, scale = 1, surface = undefined) {
    if (!soft || !pos) return;
    const pal = PAL[surface] || groundDust;
    const pt = { x: pos.x, y: pos.y + 0.03, z: pos.z };
    for (let i = 0, c = Math.max(1, cnt(2)); i < c; i++) puff(pt, UP, TILE.DUST, pal.dust, 0.35, 0.08 * scale, rand(0.45, 0.65) * scale, rand(0.7, 1.1), rand(0.4, 0.9), 3, -0.02, 0.6);
    bits(pt, UP, cnt(3), pal.bits, 0.01, 0.025, 1, 2.5, 0.9, pos.y);
  }

  /** Long-burning fire + smoke column at pos. opts {scale=1, duration=Infinity} */
  function fire(pos, opts = undefined) {
    if (!pos) return -1;
    let slot = emitters.findIndex((e) => !e.active);
    if (slot < 0) { let oldest = 0; for (let i = 1; i < emitters.length; i++) if (emitters[i].born < emitters[oldest].born) oldest = i; slot = oldest; }
    const e = emitters[slot];
    e.active = true; e.x = pos.x; e.y = pos.y; e.z = pos.z; e.scale = opts?.scale ?? 1;
    e.end = time + (opts?.duration ?? Infinity); e.accF = e.accS = e.accE = e.accG = 0; e.born = time;
    return slot;
  }
  function stopFires() { for (const e of emitters) e.active = false; fireLight?.kill(); }

  function updateEmitters(dt) {
    let best = -1, bestD = 1e9;
    for (let i = 0; i < emitters.length; i++) {
      const e = emitters[i];
      if (!e.active) continue;
      if (time > e.end) { e.active = false; continue; }
      const d = distToCam(e);
      if (d < bestD) { bestD = d; best = i; }
      if (dt <= 0) continue;
      const lod = d < 40 ? 1 : d < 120 ? 0.5 : 0.2;
      const rate = q * lod, s = e.scale;
      e.accF += dt * 24 * rate * Math.sqrt(s);
      while (e.accF >= 1) {
        e.accF -= 1;
        const p = glow.begin(); const a = rand(0, 6.28), rr = Math.sqrt(Math.random()) * 0.55 * s;
        p.x = e.x + Math.cos(a) * rr; p.y = e.y + 0.1; p.z = e.z + Math.sin(a) * rr;
        p.vx = rand(-0.3, 0.3); p.vy = rand(1.2, 2.6) * Math.sqrt(s); p.vz = rand(-0.3, 0.3);
        p.drag = 1.2; p.grav = -0.3; p.wind = 0.6; p.life = rand(0.6, 1.2);
        p.size0 = rand(0.7, 1.1) * s; p.size1 = rand(0.2, 0.35) * s; p.tile = Math.random() < 0.5 ? TILE.FLAME0 : TILE.FLAME1;
        p.rot = rand(-0.4, 0.4); p.spin = rand(-0.8, 0.8); p.fadeIn = 0.08;
        setC(p, [1, 0.62, 0.26], rand(4, 6), 0.9, [0.8, 0.16, 0.03], 2, 0); emit(glow);
      }
      e.accS += dt * 4.5 * rate * Math.sqrt(s);
      while (e.accS >= 1) {
        e.accS -= 1;
        const p = soft.begin();
        p.x = e.x + rand(-0.3, 0.3) * s; p.y = e.y + 1.1 * s; p.z = e.z + rand(-0.3, 0.3) * s;
        p.vx = rand(-0.3, 0.3); p.vy = rand(1.6, 2.6) * Math.sqrt(s); p.vz = rand(-0.3, 0.3);
        p.drag = 0.6; p.grav = -0.1; p.wind = 1.2; p.life = rand(6, 9);
        p.size0 = 1.1 * s; p.size1 = rand(4.5, 6.5) * s; p.tile = TILE.SMOKE0 + ((Math.random() * 3) | 0);
        p.rot = rand(0, 6.28); p.spin = rand(-0.2, 0.2); p.fadeIn = 0.06;
        setC(p, [0.04, 0.036, 0.032], 1, 0.82, [0.16, 0.15, 0.14], 1, 0.15); emit(soft);
      }
      e.accE += dt * 7 * rate;
      while (e.accE >= 1) {
        e.accE -= 1;
        const p = glow.begin();
        p.x = e.x + rand(-0.5, 0.5) * s; p.y = e.y + 0.5 * s; p.z = e.z + rand(-0.5, 0.5) * s;
        p.vx = rand(-1, 1); p.vy = rand(2, 4.5); p.vz = rand(-1, 1); p.drag = 0.8; p.grav = -0.08; p.wind = 1;
        p.life = rand(1.8, 3.5); p.size0 = 0.05; p.size1 = 0.025; p.tile = TILE.GLOW;
        setC(p, [1, 0.5, 0.15], 5, 1, [1, 0.3, 0.05], 3, 0.3); p.fadeIn = 0.05; emit(glow);
      }
      e.accG += dt * 6;
      while (e.accG >= 1) {
        e.accG -= 1;
        const p = glow.begin(); p.x = e.x; p.y = e.y + 0.6 * s; p.z = e.z; p.life = 0.45; p.size0 = 3 * s; p.size1 = 3.4 * s; p.tile = TILE.GLOW;
        setC(p, [1, 0.45, 0.12], 1.1, 0.45, [1, 0.4, 0.1], 1.1, 0.45); p.fadeIn = 0.3; emit(glow);
      }
    }
    const L = fireLight.light;
    if (best >= 0 && bestD < 90) {
      const e = emitters[best];
      L.position.set(e.x, e.y + 1.3 * e.scale, e.z);
      const f = 0.8 + 0.1 * Math.sin(time * 13.1) + 0.07 * Math.sin(time * 23.7 + 1.3) + 0.08 * (Math.random() - 0.5);
      L.intensity = 34 * e.scale * e.scale * f;
    } else if (L.intensity !== 0) L.intensity = 0;
  }

  function decal(point, normal, kind = 'concrete', opts = undefined) {
    if (!decals || !point) return -1;
    const n = normal || UP;
    if (kind === 'blood') return decals.place('blood', Math.random() < 0.5 ? DECAL.BLOOD0 : DECAL.BLOOD1, point, n, opts?.size ?? 0.6, { roughness: 0.35, alpha: 0.9 });
    if (kind === 'scorch') return decals.place('scorch', Math.random() < 0.5 ? DECAL.SCORCH0 : DECAL.SCORCH1, point, n, opts?.size ?? 3, { roughness: 1, alpha: 0.95 });
    const dd = holeDecalFor(kind);
    if (!dd) return -1;
    return decals.place('hole', dd.tile, point, n, opts?.size ?? dd.size, { tint: dd.tint, roughness: dd.rough });
  }

  function clearAll() {
    if (!uniforms) return;
    uniforms.uClear.value = time;
    soft.reset(); glow.reset();
    decals.clear(); debris.clear();
    stopFires();
    muzzleLight.kill(); flashLight.kill();
  }

  // ---------------------------------------------------------------------------
  // event wiring
  function onFired(e) {
    if (!e) return;
    const tick = ctx.state.time?.tick ?? 0;
    const hitPoint = e.hitPoint;
    if (e.shooter === 'player') {
      if (tick === lastPlayerTick) return; // shotgun pellets / burst on one tick
      lastPlayerTick = tick;
      playerShots++;
      const mw = computeMuzzleWorld();
      muzzleFlash(mw, e.dir, { player: true, weaponId: e.weaponId, suppressed: e.suppressed });
      const every = TRACER_EVERY[e.weaponId] ?? 3;
      if (every > 0 && !e.suppressed && playerShots % every === 0) {
        const to = hitPoint || (e.origin && e.dir ? { x: e.origin.x + e.dir.x * 300, y: e.origin.y + e.dir.y * 300, z: e.origin.z + e.dir.z * 300 } : null);
        if (to) tracer(mw, to, e.weaponId === 'sniper' ? { width: 0.02, intensity: 4, length: 9 } : undefined);
      }
      return;
    }
    if (!e.origin) return;
    const id = String(e.shooter ?? 'enemy');
    if (enemyTick[id] === tick) return;
    enemyTick[id] = tick;
    enemyShots[id] = (enemyShots[id] || 0) + 1;
    if (distToCam(e.origin) > 260) return;
    muzzleFlash(e.origin, e.dir, { weaponId: e.weaponId, suppressed: e.suppressed, scale: e.weaponId === 'shotgun' ? 1.3 : 1 });
    if (!e.suppressed && e.dir && enemyShots[id] % 2 === 0 && e.weaponId !== 'shotgun') {
      const o = e.origin, d = e.dir;
      const from = { x: o.x + d.x * 0.6, y: o.y + d.y * 0.6, z: o.z + d.z * 0.6 };
      const to = hitPoint || { x: o.x + d.x * 160, y: o.y + d.y * 160, z: o.z + d.z * 160 };
      tracer(from, to);
    }
  }

  function onHit(e) {
    if (!e?.point) return;
    if (e.explosive || EXPLOSIVE_WEAPONS.has(e.weaponId)) return; // the blast itself covers it
    if (e.targetType === 'player') return;                         // camera/HUD handle the player's own hits
    if (e.targetType === 'enemy' || e.surface === 'flesh') {
      const n = e.normal;
      blood(e.point, n ? { x: -n.x, y: -n.y, z: -n.z } : null, { headshot: e.headshot });
      return;
    }
    impact(e.point, e.normal, e.surface || 'concrete');
  }

  function onExplosion(e) {
    if (!e?.position) return;
    explosion(e.position, e.radius ?? 6, { persistent: !!e.persistent || e.source === 'set_piece' });
  }

  function applyQuality() {
    q = VFX_QUALITY_SCALE[ctx.state.settings?.quality] ?? 1;
    ambient?.setPreset(AMBIENT_PRESETS[ambientPresetName], q);
  }

  function pickAmbient(mission, level) {
    const w = mission?.weather || 'clear';
    const tod = ctx.state.timeOfDay || mission?.timeOfDay || 'day';
    const lvl = level?.id;
    if (w === 'sandstorm') return 'sandstorm';
    if (lvl === 'town' && tod === 'night') return 'embers';
    if (w === 'fog') return 'fogMotes';
    if (w === 'snow') return tod === 'night' ? 'none' : 'snowGlitter';
    if (w === 'rain' || w === 'storm') return 'none';
    return tod === 'night' ? 'none' : 'motes';
  }

  function windFor(mission) {
    const w = mission?.weather;
    const u = uniforms.uWind.value;
    if (w === 'sandstorm') u.set(5.5, 0, 2);
    else if (w === 'storm') u.set(3.2, 0, 1.2);
    else if (w === 'snow') u.set(1.4, 0, 0.6);
    else if (w === 'rain') u.set(1.1, 0, 0.5);
    else u.set(0.7, 0, 0.3);
  }

  // ambient light estimate for lit particles (re-scanned every couple of seconds)
  let aR = 0, aG = 0, aB = 0;
  const scan = (o) => {
    if (!o.isLight || o === muzzleLight?.light || o === flashLight?.light || o === fireLight?.light) return;
    const i = o.intensity;
    if (o.isHemisphereLight) { aR += (o.color.r * 0.65 + o.groundColor.r * 0.35) * i; aG += (o.color.g * 0.65 + o.groundColor.g * 0.35) * i; aB += (o.color.b * 0.65 + o.groundColor.b * 0.35) * i; }
    else if (o.isAmbientLight) { aR += o.color.r * i; aG += o.color.g * i; aB += o.color.b * i; }
    else if (o.isDirectionalLight) { aR += o.color.r * i * 0.5; aG += o.color.g * i * 0.5; aB += o.color.b * i * 0.5; }
  };
  function estimateAmbient() {
    aR = aG = aB = 0;
    ctx.scene.traverseVisible(scan);
    const env = ctx.scene.environment ? 0.35 * (ctx.scene.environmentIntensity ?? 1) : 0;
    const k = 1 / Math.PI;
    const set = (c) => c.setRGB(clamp(aR * k + env, 0.07, 1.6), clamp(aG * k + env, 0.07, 1.6), clamp(aB * k + env, 0.07, 1.6));
    set(uniforms.uAmbient.value);
    set(ambient.uniforms.uAmbient.value);
  }

  function ensureAttached() {
    const add = (parent, o) => { if (o && o.parent !== parent) parent.add(o); };
    add(ctx.scene, soft.mesh); add(ctx.scene, glow.mesh); add(ctx.scene, decals.mesh); add(ctx.scene, debris.mesh); add(ctx.scene, ambient.mesh);
    add(ctx.scene, muzzleLight.light); add(ctx.scene, flashLight.light); add(ctx.scene, fireLight.light);
    if (ctx.vm?.scene) { add(ctx.vm.scene, vmFlash.group); add(ctx.vm.scene, vmFlash.light); }
  }

  // ---------------------------------------------------------------------------
  const service = {
    impact, explosion, tracer, muzzleFlash, blood, decal, fire, stopFires,
    flash: flashPop, dust, clear: clearAll,
    stats: () => ({ ...stats, soft: soft?.highWater ?? 0, glow: glow?.highWater ?? 0, fires: emitters.filter((e) => e.active).length, quality: q }),
  };

  return {
    name: 'vfx',
    init(c) {
      ctx = c;
      ctx.services.vfx = service;
      if (ctx.headless || !ctx.scene) return;
      const atlas = createParticleAtlas();
      const decalTex = createDecalAtlas();
      uniforms = createParticleUniforms(atlas);
      soft = new ParticlePool({ capacity: SOFT_CAPACITY, uniforms, additive: false, renderOrder: 10, name: 'vfx_soft' });
      glow = new ParticlePool({ capacity: GLOW_CAPACITY, uniforms, additive: true, renderOrder: 11, name: 'vfx_glow' });
      decals = new DecalPool({ map: decalTex.map, normalMap: decalTex.normalMap, holes: 256, blood: 64, scorch: 32 });
      debris = new DebrisPool({ capacity: 72 });
      ambient = new AmbientParticles(900);
      vmFlash = new ViewmodelFlash(atlas);
      muzzleLight = new PulseLight(ctx.scene, 0xffa860, 10, 'vfx_muzzle_light');
      flashLight = new PulseLight(ctx.scene, 0xff9a4a, 34, 'vfx_flash_light');
      fireLight = new PulseLight(ctx.scene, 0xff7a2e, 24, 'vfx_fire_light');
      ensureAttached();
      applyQuality();

      const ev = ctx.events;
      ev.on('weapon:fired', onFired);
      ev.on('hit', onHit);
      ev.on('explosion', onExplosion);
      ev.on('flashbang', (e) => e?.position && flashPop(e.position));
      ev.on('grenade:bounce', (e) => e?.position && dust(e.position, 0.8));
      ev.on('settings:changed', (e) => { if (!e || e.key === 'quality' || e.key == null) applyQuality(); });
      ev.on('checkpoint:restored', () => { if (uniforms) { uniforms.uClear.value = time; soft.reset(); glow.reset(); debris.clear(); } });
    },

    onMissionLoad(c, mission, level) {
      if (!uniforms) return;
      clearAll();
      ensureAttached();
      const gm = level?.ground?.material;
      groundDust = PAL[gm] || (gm === 'asphalt' ? PAL.asphalt : PAL.concrete);
      if (mission?.weather === 'snow') groundDust = PAL.snow;
      ambientPresetName = pickAmbient(mission, level);
      windFor(mission);
      applyQuality();
      ambientTimer = 0.25; // rescan once the environment has finished building lights
      playerShots = 0; lastPlayerTick = -1;
      for (const k in enemyShots) delete enemyShots[k];
      for (const k in enemyTick) delete enemyTick[k];
    },

    frame(c, frameDt) {
      if (!uniforms) return;
      const paused = ctx.state.mode === 'paused';
      const dt = paused ? 0 : clamp(Number.isFinite(frameDt) ? frameDt : 1 / 60, 0, 0.1);
      time += dt;
      uniforms.uTime.value = time;
      soft.now = glow.now = time;
      ambient.uniforms.uTime.value = time;

      const cam = ctx.camera;
      const h = ctx.gfx?.renderer?.domElement?.height || ctx.canvas?.height || 720;
      uniforms.uPxScale.value = (2 * Math.tan((cam.fov * Math.PI) / 360)) / Math.max(1, h);

      const envWind = ctx.services.environment?.wind;
      if (envWind && Number.isFinite(envWind.x)) uniforms.uWind.value.set(envWind.x, envWind.y || 0, envWind.z || 0);

      ambientTimer -= dt;
      if (ambientTimer <= 0) { ambientTimer = 2; estimateAmbient(); }

      muzzleLight.update(dt);
      flashLight.update(dt);
      updateEmitters(dt);
      debris.update(dt, (x, y, z, s) => {
        const p = soft.begin(); p.x = x; p.y = y; p.z = z; p.life = rand(0.8, 1.4); p.size0 = 0.15; p.size1 = 0.9 * s + 0.3;
        p.tile = TILE.SMOKE1; p.drag = 2; p.grav = -0.06; p.wind = 1; p.rot = rand(0, 6.28); p.fadeIn = 0.1;
        setC(p, [0.06, 0.055, 0.05], 1, 0.35 * s, [0.15, 0.14, 0.13], 1, 0); emit(soft);
      });

      // hot lights tint nearby smoke/dust (fireball glow inside its own smoke)
      const hp = uniforms.uHotPos.value, hc = uniforms.uHotCol.value;
      const fl = flashLight.light, fr = fireLight.light;
      hp[0].set(fl.position.x, fl.position.y, fl.position.z, fl.intensity * 0.02);
      hc[0].copy(fl.color);
      hp[1].set(fr.position.x, fr.position.y, fr.position.z, fr.intensity * 0.05);
      hc[1].copy(fr.color);

      // viewmodel flash follows the gun
      if (vmFlash.t < 1) {
        let mz = null;
        try { mz = ctx.services.viewmodel?.getMuzzle?.() || null; } catch { mz = null; }
        vmFlash.update(dt > 0 ? dt : 0, mz, ctx.vm?.camera);
      } else vmFlash.update(0, null, null);

      soft.flush(); glow.flush(); decals.flush();
    },
  };
}
