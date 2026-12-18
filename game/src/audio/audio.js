// A2 — Audio system (VIEW). Procedural WebAudio: every sound is synthesised in
// sounds.js and pre-rendered into AudioBuffers after unlock (idle-time queue,
// on-demand fallback). Graph:
//   sources -> [panner] -> bus(sfx|ambience|music|dialogue) -> world -> muffle(LPF) -> master -> limiter -> out
//   sources -> reverb send -> convolver(outdoor|indoor, generated IR per level) -> sfx bus
//   ui / tinnitus -> master (never muffled)
// Never throws when AudioContext / speechSynthesis is unavailable.
import { renderSound, recipeRate, RECIPES, GUN_PROFILES, SURFACES } from './sounds.js';
import { impulseResponse } from './dsp.js';
import { createMusic, MUSIC_MOODS } from './music.js';
import { createAmbience } from './ambience.js';
import { createVoice } from './voice.js';
import * as weaponDefs from '../weapons/weaponDefs.js';

// Outdoor acoustic "space" per level: early reflections = slap off nearby structures.
const SPACES = {
  harbor: { decay: 2.0, predelay: 0.02, damp: 3800, dampEnd: 500, early: [{ at: 0.05, gain: 0.5 }, { at: 0.11, gain: 0.35 }, { at: 0.2, gain: 0.25 }, { at: 0.34, gain: 0.14 }] },
  town: { decay: 1.7, predelay: 0.012, damp: 4500, dampEnd: 700, early: [{ at: 0.03, gain: 0.55 }, { at: 0.07, gain: 0.4 }, { at: 0.12, gain: 0.3 }, { at: 0.18, gain: 0.2 }] },
  refinery: { decay: 2.6, predelay: 0.03, damp: 2600, dampEnd: 380, early: [{ at: 0.09, gain: 0.35 }, { at: 0.24, gain: 0.25 }, { at: 0.5, gain: 0.14 }] },
  mountain: { decay: 3.6, predelay: 0.04, damp: 2300, dampEnd: 320, early: [{ at: 0.32, gain: 0.45 }, { at: 0.78, gain: 0.3 }, { at: 1.35, gain: 0.18 }, { at: 1.9, gain: 0.1 }] },
  city: { decay: 2.3, predelay: 0.01, damp: 5000, dampEnd: 650, early: [{ at: 0.025, gain: 0.6 }, { at: 0.055, gain: 0.45 }, { at: 0.09, gain: 0.38 }, { at: 0.14, gain: 0.3 }, { at: 0.22, gain: 0.2 }] },
  facility: { decay: 2.1, predelay: 0.015, damp: 5200, dampEnd: 900, early: [{ at: 0.03, gain: 0.5 }, { at: 0.06, gain: 0.45 }, { at: 0.1, gain: 0.35 }, { at: 0.15, gain: 0.25 }] },
};
const INDOOR = { decay: 1.15, predelay: 0.006, damp: 6500, dampEnd: 1200, density: 1.3, early: [{ at: 0.012, gain: 0.7 }, { at: 0.021, gain: 0.6 }, { at: 0.033, gain: 0.5 }, { at: 0.047, gain: 0.4 }, { at: 0.064, gain: 0.3 }] };

const MOOD_CAPTIONS = { stealth: 'Low, uneasy music', tension: 'Tense music', combat: 'Combat music swells', action: 'Driving percussion', somber: 'Somber music', victory: 'Music resolves' };
const AMBIENT_CAPTIONS = { amb_horn: 'Ship horn in the distance', amb_siren: 'Distant siren', amb_heli: 'Helicopter passing', amb_gunfire_far: 'Distant gunfire', amb_pa: 'PA chime' };
const UI_ALIASES = { hover: 'ui_hover', confirm: 'ui_confirm', back: 'ui_back', select: 'ui_confirm', cancel: 'ui_back', objective: 'ui_objective' };

// playback defaults by name prefix: bus, vol, ref (panner refDistance), send (reverb), max concurrent
function metaFor(name) {
  if (name.startsWith('gun_')) return name.endsWith('_far') ? { bus: 'sfx', vol: 1, ref: 40, send: 0.35, max: 10 } : { bus: 'sfx', vol: 1, ref: 9, send: 0.55, max: 14 };
  if (name.startsWith('impact_')) return { bus: 'sfx', vol: 0.5, ref: 2.5, send: 0.12, max: 8 };
  if (name.startsWith('step_')) return { bus: 'sfx', vol: 0.45, ref: 1.6, send: 0.04, max: 6 };
  if (name.startsWith('explosion')) return { bus: 'sfx', vol: 1.25, ref: 22, send: 0.8, max: 4 };
  if (name.startsWith('ui_') || name.startsWith('hitmarker') || name === 'kill_confirm') return { bus: 'ui', vol: 0.55, max: 4 };
  if (name.startsWith('radio_')) return { bus: 'dialogue', vol: 0.4, max: 3 };
  if (name.startsWith('amb_') || name === 'thunder') return { bus: 'ambience', vol: 0.7, ref: 12, send: 0.25, max: 6 };
  if (name.startsWith('int_')) return { bus: 'sfx', vol: 0.4, max: 3 };
  if (name === 'snap' || name === 'whiz') return { bus: 'sfx', vol: 0.9, ref: 1.2, send: 0.05, max: 4 };
  if (name === 'debris') return { bus: 'sfx', vol: 0.55, ref: 8, send: 0.3, max: 3 };
  if (name === 'flash_pop') return { bus: 'sfx', vol: 1.3, ref: 14, send: 0.7, max: 2 };
  return { bus: 'sfx', vol: 0.7, ref: 3, send: 0.1, max: 6 };
}

let active = null;
/** Module-level helper for UI code: playUi('hover'|'confirm'|'back'). No-op until the audio system exists. */
export function playUi(name) { try { active?.playUi(name); } catch {} }

export function createAudioSystem() {
  let ctx = null, ac = null, ready = false, failed = false;
  let N = {}; // nodes
  let music = null, amb = null, voice = null;
  const buffers = new Map(); // name -> AudioBuffer[]
  const lastVariant = new Map();
  let live = [], sweepAt = 0; // playing voices (watchdog in case onended never fires)
  const activeCount = new Map();
  let totalVoices = 0;
  const queue = []; const queued = new Set();
  const lis = { x: 0, y: 1.6, z: 0, fx: 0, fy: 0, fz: -1 };
  const capAt = {};
  let intensity = 0, lastCombatAt = -99, missionMood = null, moodOverride = null;
  let reloadNodes = [], interactTick = -1, interactKind = 'use';
  let hb = { next: 0, breath: 0, inhale: true };
  let flash = null, concussion = null, indoorMix = 0, indoorCheckAt = 0, alarmUntil = 0;
  let lastStepSurface = 'concrete', stepSide = 1;
  const enemySteps = new Map();
  let pendingLevel = null, lastBark = 0, impactsThisFrame = 0, lastHitmarker = 0, lastBounce = 0, lastSnap = 0, lastDry = 0;
  let duckLevel = 1, radioHiss = null;
  const muffleState = { cut: 20000, world: 1 };
  const settings = () => ctx?.state?.settings || {};
  const now = () => ac ? ac.currentTime : 0;

  // ------------------------------------------------------------ context + graph
  function ensureContext() {
    if (ac || failed) return ac;
    try {
      const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!AC) { failed = true; return null; }
      ac = new AC({ latencyHint: 'interactive' });
      buildGraph();
      ready = true;
    } catch (err) {
      console.warn('[audio] WebAudio unavailable:', err?.message || err);
      ac = null; failed = true; ready = false;
    }
    return ac;
  }

  function gain(v = 1) { const g = ac.createGain(); g.gain.value = v; return g; }

  function buildGraph() {
    N.limiter = ac.createDynamicsCompressor();
    N.limiter.threshold.value = -6; N.limiter.knee.value = 4; N.limiter.ratio.value = 14; N.limiter.attack.value = 0.002; N.limiter.release.value = 0.18;
    N.master = gain(1); N.master.connect(N.limiter); N.limiter.connect(ac.destination);
    // glue compressor on the world mix: big sounds push ambience down a touch
    N.glue = ac.createDynamicsCompressor();
    N.glue.threshold.value = -18; N.glue.knee.value = 10; N.glue.ratio.value = 3; N.glue.attack.value = 0.004; N.glue.release.value = 0.35;
    N.muffle = ac.createBiquadFilter(); N.muffle.type = 'lowpass'; N.muffle.frequency.value = 20000; N.muffle.Q.value = 0.6;
    N.world = gain(1);
    N.world.connect(N.glue); N.glue.connect(N.muffle); N.muffle.connect(N.master);
    N.sfx = gain(1); N.sfx.connect(N.world);
    N.ambDuck = gain(1); N.ambience = gain(1); N.ambience.connect(N.ambDuck); N.ambDuck.connect(N.world);
    N.musicDuck = gain(1); N.music = gain(1); N.music.connect(N.musicDuck); N.musicDuck.connect(N.world);
    N.dialogue = gain(1); N.dialogue.connect(N.world);
    N.ui = gain(1); N.ui.connect(N.master);
    N.ring = gain(1); N.ring.connect(N.master);
    // reverb: two convolvers (level outdoor space / generic indoor room), crossfaded by a roof check
    N.send = gain(1);
    N.convOut = ac.createConvolver(); N.convIn = ac.createConvolver();
    N.revOut = gain(1); N.revIn = gain(0);
    N.send.connect(N.convOut); N.send.connect(N.convIn);
    N.convOut.connect(N.revOut); N.convIn.connect(N.revIn);
    N.revOut.connect(N.sfx); N.revIn.connect(N.sfx);
    setSpace('town');
    try { N.convIn.buffer = irBuffer(INDOOR, 11); } catch {}
    applyVolumes();
    music = createMusic(ac, N.music, (n) => getBuffer(n));
    amb = createAmbience(ac, N.ambience, {
      getBuffer: (n) => getBuffer(n),
      playAt: (n, pos, o) => { playAt(n, pos, o); if (AMBIENT_CAPTIONS[n]) caption('amb_' + n, AMBIENT_CAPTIONS[n], pos, 30); },
      listenerPos: () => lis,
      thunder: (d) => thunder(d),
    });
  }

  function irBuffer(space, seed) {
    const ch = impulseResponse(ac.sampleRate, { ...space, seed });
    const b = ac.createBuffer(2, ch[0].length, ac.sampleRate);
    b.getChannelData(0).set(ch[0]); b.getChannelData(1).set(ch[1]);
    return b;
  }

  function setSpace(levelId) {
    if (!ac) return;
    try { N.convOut.buffer = irBuffer(SPACES[levelId] || SPACES.town, 3 + levelId.length); } catch (e) { console.warn('[audio] reverb', e); }
  }

  function applyVolumes() {
    if (!ac) return;
    const s = settings();
    const t = now();
    const v = (k, d) => { const x = Number(s[k]); return Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : d; };
    const master = v('masterVolume', 0.8), mus = v('musicVolume', 0.55), sfx = v('sfxVolume', 0.9), dlg = v('dialogueVolume', 1);
    N.master.gain.setTargetAtTime(master, t, 0.03);
    N.music.gain.setTargetAtTime(mus * 0.75, t, 0.05);
    N.sfx.gain.setTargetAtTime(sfx, t, 0.03);
    N.ambience.gain.setTargetAtTime(sfx * 0.85, t, 0.05);
    N.dialogue.gain.setTargetAtTime(dlg, t, 0.03);
    N.ui.gain.setTargetAtTime(sfx * 0.9, t, 0.03);
    N.ring.gain.setTargetAtTime(sfx, t, 0.03);
  }

  // ------------------------------------------------------------ buffers
  function makeBuffer(name, v) {
    const rate = recipeRate(name);
    const sr = Math.max(8000, Math.round(ac.sampleRate * rate));
    const ch = renderSound(name, v, sr);
    if (!ch) return null;
    const b = ac.createBuffer(ch.length, ch[0].length, sr);
    for (let i = 0; i < ch.length; i++) b.getChannelData(i).set(ch[i]);
    return b;
  }

  function getBuffer(name, variant) {
    if (!ac) return null;
    const r = RECIPES[name];
    if (!r) return null;
    let arr = buffers.get(name);
    if (!arr) { arr = new Array(r.variants); buffers.set(name, arr); }
    let v = variant;
    if (v == null) {
      v = Math.floor(Math.random() * r.variants);
      if (r.variants > 1 && v === lastVariant.get(name)) v = (v + 1) % r.variants;
      lastVariant.set(name, v);
    }
    if (!arr[v]) { try { arr[v] = makeBuffer(name, v); } catch (e) { console.warn('[audio] render failed', name, e); return null; } }
    return arr[v];
  }

  function prewarm(names, front = false) {
    for (const n of names) {
      const r = RECIPES[n];
      if (!r) continue;
      for (let v = 0; v < r.variants; v++) {
        const key = n + '#' + v;
        if (queued.has(key)) continue;
        queued.add(key);
        if (front) queue.unshift([n, v]); else queue.push([n, v]);
      }
    }
  }

  function pumpQueue(budgetMs) {
    if (!queue.length) return;
    const t0 = performance.now();
    while (queue.length && performance.now() - t0 < budgetMs) {
      const [n, v] = queue.shift();
      const arr = buffers.get(n);
      if (arr?.[v]) continue;
      getBuffer(n, v);
    }
  }

  function basePrewarm() {
    prewarm(['ui_hover', 'ui_confirm', 'ui_back'], true);
    prewarm(['mus_taiko', 'mus_kick', 'mus_tom', 'mus_snare', 'mus_hat', 'mus_shaker', 'mus_boom', 'ui_objective', 'ui_objective_done', 'ui_fail', 'radio_chirp_in', 'radio_chirp_out', 'radio_static', 'loop_hiss']);
    const guns = Object.keys(GUN_PROFILES);
    prewarm(guns.map((g) => `gun_${g}`));
    prewarm(guns.map((g) => `gun_${g}_npc`));
    prewarm(['hitmarker', 'hitmarker_head', 'kill_confirm', 'snap', 'whiz', 'dry_fire', 'mag_out', 'mag_in', 'mag_pouch', 'bolt_pull', 'casing', 'shell_casing', 'body_hit', 'weapon_raise']);
    prewarm(['impact_concrete', 'impact_metal', 'impact_wood', 'impact_dirt', 'impact_flesh', 'impact_asphalt', 'impact_sand', 'impact_glass']);
    prewarm(['step_concrete', 'step_asphalt', 'step_metal', 'step_dirt', 'gear_rattle', 'jump', 'land']);
    prewarm(['explosion', 'debris', 'flash_pop', 'grenade_bounce', 'grenade_pin', 'throw', 'pump', 'bolt_rack', 'shell_insert', 'slide_release', 'cover_open', 'cover_close', 'belt', 'melee_swing', 'melee_hit']);
    prewarm(guns.map((g) => `gun_${g}_far`).concat(guns.map((g) => `gun_${g}_sup`)));
    prewarm(['heartbeat', 'breath_in', 'breath_out', 'pickup_ammo', 'pickup_health', 'pickup_armor', 'pickup_weapon', 'pickup_grenades', 'int_beep', 'int_tick_hack', 'int_tick_plant', 'int_tick_use', 'int_tick_rescue', 'int_done_hack', 'int_done_plant', 'int_done_use', 'int_cancel', 'explosion_far']);
    prewarm(SURFACES.map((s) => `impact_${s}`).concat(SURFACES.map((s) => `step_${s}`)));
  }

  function levelPrewarm(levelId, weather) {
    const loops = ['loop_pink', 'loop_brown'];
    if (weather === 'rain' || weather === 'storm') loops.push('loop_rain');
    prewarm(loops, true);
    const per = {
      harbor: ['amb_lap', 'amb_creak', 'amb_clink', 'amb_horn', 'amb_gull', 'amb_metal_knock', 'step_wood', 'step_water', 'impact_water'],
      town: ['amb_dog', 'amb_cricket', 'amb_gunfire_far', 'amb_metal_knock', 'amb_heli', 'step_sand', 'step_tile'],
      refinery: ['amb_metal_knock', 'amb_steam', 'amb_gunfire_far', 'step_sand', 'impact_sand'],
      mountain: ['amb_creak', 'amb_ice', 'amb_clink', 'step_snow', 'impact_snow'],
      city: ['amb_carpass', 'amb_siren', 'amb_dog', 'amb_heli', 'amb_metal_knock', 'step_asphalt', 'step_glass', 'impact_glass'],
      facility: ['amb_steam', 'amb_metal_knock', 'amb_pa', 'step_metal', 'step_tile'],
    };
    prewarm(per[levelId] || []);
    if (weather === 'storm' || weather === 'rain') prewarm(['thunder']);
  }

  // ------------------------------------------------------------ playback
  function setPannerPos(p, pos) {
    if (p.positionX) { p.positionX.value = pos.x; p.positionY.value = pos.y; p.positionZ.value = pos.z; }
    else p.setPosition?.(pos.x, pos.y, pos.z);
  }

  function makePanner(pos, ref = 3, rolloff = 1) {
    const p = ac.createPanner();
    const q = settings().quality;
    p.panningModel = (q === 'high' || q === 'ultra') ? 'HRTF' : 'equalpower';
    p.distanceModel = 'inverse'; p.refDistance = ref; p.maxDistance = 10000; p.rolloffFactor = rolloff;
    setPannerPos(p, pos);
    return p;
  }

  const dist = (p) => p ? Math.hypot(p.x - lis.x, (p.y ?? lis.y) - lis.y, p.z - lis.z) : 0;
  const air = (d) => Math.max(900, Math.min(20000, 20000 * Math.exp(-d / 140)));

  /**
   * Core player. opts: { position, volume, rate, delay, lowpass, send, ref, rolloff, pan, bus, variant, ambient, move, out }
   * Returns the source node (or null).
   */
  function playSound(name, opts = {}) {
    if (!ready || !ac) return null;
    const m = metaFor(name);
    const cnt = activeCount.get(name) || 0;
    if (cnt >= (opts.max ?? m.max) || totalVoices > 72) return null;
    const buf = getBuffer(name, opts.variant);
    if (!buf) return null;
    try {
      const src = ac.createBufferSource(); src.buffer = buf;
      const rate = opts.rate ?? 1;
      if (rate !== 1) src.playbackRate.value = rate;
      const nodes = [src];
      let node = src;
      if (opts.lowpass && opts.lowpass < 19000) { const f = ac.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = opts.lowpass; f.Q.value = 0.5; node.connect(f); node = f; nodes.push(f); }
      const g = gain((opts.volume ?? 1) * m.vol); node.connect(g); node = g; nodes.push(g);
      const t = now() + Math.max(0, opts.delay || 0);
      if (opts.position) {
        const p = makePanner(opts.position, opts.ref ?? m.ref ?? 3, opts.rolloff ?? 1);
        node.connect(p); node = p; nodes.push(p);
        if (opts.move && p.positionX) {
          const d = buf.duration / rate;
          p.positionX.setValueAtTime(opts.position.x - opts.move.x / 2, t); p.positionX.linearRampToValueAtTime(opts.position.x + opts.move.x / 2, t + d);
          p.positionZ.setValueAtTime(opts.position.z - opts.move.z / 2, t); p.positionZ.linearRampToValueAtTime(opts.position.z + opts.move.z / 2, t + d);
        }
      } else if (opts.pan && ac.createStereoPanner) {
        const sp = ac.createStereoPanner(); sp.pan.value = Math.max(-1, Math.min(1, opts.pan)); node.connect(sp); node = sp; nodes.push(sp);
      }
      const bus = opts.out || N[opts.bus || m.bus] || N.sfx;
      node.connect(bus);
      const send = opts.send ?? m.send ?? 0;
      if (send > 0) { const sg = gain(send); node.connect(sg); sg.connect(N.send); nodes.push(sg); }
      activeCount.set(name, cnt + 1); totalVoices++;
      const rec = { name, nodes, end: t + buf.duration / rate + 0.5, done: false };
      const finish = () => {
        if (rec.done) return;
        rec.done = true;
        activeCount.set(name, Math.max(0, (activeCount.get(name) || 1) - 1)); totalVoices = Math.max(0, totalVoices - 1);
        for (const n of nodes) { try { n.disconnect(); } catch {} }
      };
      rec.finish = finish;
      src.onended = finish;
      live.push(rec);
      src.start(t);
      return src;
    } catch (e) {
      console.warn('[audio] play failed', name, e?.message || e);
      return null;
    }
  }
  const playAt = (name, pos, opts = {}) => playSound(name, { ...opts, position: pos });

  // ------------------------------------------------------------ captions
  function directionOf(pos) {
    if (!pos) return null;
    const dx = pos.x - lis.x, dz = pos.z - lis.z;
    const fl = Math.hypot(lis.fx, lis.fz) || 1;
    const fx = lis.fx / fl, fz = lis.fz / fl;
    const front = dx * fx + dz * fz, side = dx * -fz + dz * fx;
    const a = Math.atan2(side, front) * 180 / Math.PI;
    if (Math.abs(a) <= 45) return 'front';
    if (Math.abs(a) >= 135) return 'behind';
    return a > 0 ? 'right' : 'left';
  }

  function caption(key, text, pos, cooldown = 3, kind = 'sfx') {
    if (!ctx || !settings().soundCaptions) return;
    const t = performance.now() / 1000;
    if (capAt[key] && t - capAt[key] < cooldown) return;
    capAt[key] = t;
    ctx.events.emit('caption', { text, kind, direction: pos ? directionOf(pos) : null });
  }

  // ------------------------------------------------------------ weapons
  function weaponDef(id) {
    try { const d = ctx.services.weapons?.currentDef?.(); if (d && d.id === id) return d; } catch {}
    return weaponDefs.WEAPONS?.[id] || weaponDefs.default?.[id] || null;
  }
  function gunSound(id) {
    const d = weaponDef(id);
    const s = d?.sound || id;
    if (GUN_PROFILES[s]) return s;
    if (GUN_PROFILES[id]) return id;
    return 'rifle';
  }

  function onFired(e) {
    if (!e) return;
    const snd = gunSound(e.weaponId);
    if (e.shooter === 'player') {
      const def = weaponDef(e.weaponId);
      playSound(e.suppressed ? `gun_${snd}_sup` : `gun_${snd}`, { volume: 0.82, rate: 0.97 + Math.random() * 0.06, send: e.suppressed ? 0.2 : 0.5 });
      const mode = def?.fireMode;
      if (mode === 'bolt') playSound('bolt_rack', { delay: 0.38, volume: 0.5, max: 1 });
      else if (mode === 'pump') playSound('pump', { delay: 0.26, volume: 0.6, max: 1 });
      if (Math.random() < (mode === 'auto' ? 0.35 : 0.8)) playSound(snd === 'shotgun' ? 'shell_casing' : 'casing', { delay: (mode === 'pump' ? 0.55 : 0.32) + Math.random() * 0.25, volume: 0.16, pan: 0.35 + Math.random() * 0.3, max: 3 });
      bump(0.03);
      return;
    }
    const pos = e.origin;
    if (!pos) return;
    const d = dist(pos);
    const far = d > 95;
    const name = e.suppressed ? `gun_${snd}_sup` : (far ? `gun_${snd}_far` : `gun_${snd}_npc`);
    playAt(name, pos, { delay: Math.min(d / 343, 1.4), lowpass: air(d), volume: e.suppressed ? 0.5 : 1, rate: 0.96 + Math.random() * 0.08 });
    if (d > 4) {
      const txt = d > 130 ? 'Distant gunfire' : snd === 'sniper' ? 'Sniper shot' : snd === 'lmg' ? 'Machine-gun fire' : snd === 'shotgun' ? 'Shotgun blast' : 'Gunfire';
      caption('gunfire', txt, pos, 2.5);
    }
    bulletPass(e, snd);
    if (d < 70) bump(0.06 * (1 - d / 90));
  }

  function bulletPass(e, snd) {
    const o = e.origin, dir = e.dir;
    if (!o || !dir) return;
    const dl = Math.hypot(dir.x, dir.y, dir.z) || 1;
    const dx = dir.x / dl, dy = dir.y / dl, dz = dir.z / dl;
    const len = e.hitPoint ? Math.hypot(e.hitPoint.x - o.x, e.hitPoint.y - o.y, e.hitPoint.z - o.z) : 400;
    const vx = lis.x - o.x, vy = lis.y - o.y, vz = lis.z - o.z;
    const t = vx * dx + vy * dy + vz * dz;
    if (t < 4 || t > len + 1.5) return;
    const cx = o.x + dx * t, cy = o.y + dy * t, cz = o.z + dz * t;
    const dd = Math.hypot(lis.x - cx, lis.y - cy, lis.z - cz);
    if (dd > 3.5) return;
    const tn = performance.now();
    if (tn - lastSnap < 50) return;
    lastSnap = tn;
    const k = Math.pow(1 - dd / 3.5, 0.7);
    const supersonic = GUN_PROFILES[snd]?.supersonic && !e.suppressed;
    const pos = { x: cx + dx * 1.5, y: cy, z: cz + dz * 1.5 };
    playAt(supersonic ? 'snap' : 'whiz', pos, { delay: t / 850, volume: 0.5 + 0.6 * k, ref: 1.2 });
    if (supersonic && dd < 1.8) playAt('whiz', pos, { delay: t / 850 + 0.01, volume: 0.35 * k });
    caption('snap', 'Rounds snapping past', o, 6);
    bump(0.12 * k);
  }

  const RELOAD = {
    rifle: { n: [['mag_out', 0.16], ['mag_pouch', 0.36], ['mag_in', 0.6]], e: [['bolt_pull', 0.84]] },
    smg: { n: [['mag_out', 0.15], ['mag_pouch', 0.34], ['mag_in', 0.58]], e: [['bolt_pull', 0.82]] },
    pistol: { n: [['mag_out', 0.15], ['mag_pouch', 0.35], ['mag_in', 0.62]], e: [['slide_release', 0.85]] },
    sniper: { n: [['bolt_rack', 0.06, 0.6], ['mag_out', 0.3], ['mag_in', 0.6]], e: [] },
    lmg: { n: [['cover_open', 0.08], ['mag_out', 0.25], ['mag_pouch', 0.38], ['mag_in', 0.52], ['belt', 0.64], ['cover_close', 0.8]], e: [['bolt_pull', 0.92]] },
  };

  function cancelReload() { for (const s of reloadNodes) { try { s.stop(); } catch {} } reloadNodes = []; }

  function onReloadStart(e) {
    cancelReload();
    const def = weaponDef(e?.weaponId);
    const snd = gunSound(e?.weaponId);
    const T = Math.max(0.4, Number(e?.empty ? (def?.reloadEmptyTime || def?.reloadTime) : def?.reloadTime) || 2);
    const push = (s) => { if (s) reloadNodes.push(s); };
    push(playSound('weapon_raise', { volume: 0.25, max: 2 }));
    if (snd === 'shotgun') {
      const slot = ctx.state.player?.slots?.[ctx.state.player.currentSlot];
      const need = Math.max(1, (def?.magSize || 7) - (slot?.ammo ?? 0));
      const n = Math.max(1, Math.min(need, Math.floor((T * 0.8) / 0.32)));
      for (let i = 0; i < n; i++) push(playSound('shell_insert', { delay: T * 0.12 + i * (T * 0.72 / n), volume: 0.7, max: 12 }));
      if (e?.empty) push(playSound('pump', { delay: T * 0.88, volume: 0.65, max: 2 }));
      return;
    }
    const tl = RELOAD[snd] || RELOAD.rifle;
    for (const [n, f, vol] of [...tl.n, ...(e?.empty ? tl.e : [])]) push(playSound(n, { delay: T * f, volume: vol ?? 0.7, max: 3 }));
  }

  // ------------------------------------------------------------ events: world
  function onHit(e) {
    if (!e || e.explosive || !e.point) return;
    if (e.targetType === 'player') return;
    if (impactsThisFrame > 5) return;
    impactsThisFrame++;
    const d = dist(e.point);
    if (e.targetType === 'enemy') {
      playAt('impact_flesh', e.point, { volume: 0.55, lowpass: air(d) });
      if (e.attackerId === 'player') {
        const tn = performance.now();
        if (tn - lastHitmarker > 45 || e.headshot) { lastHitmarker = tn; playSound(e.headshot ? 'hitmarker_head' : 'hitmarker', { volume: e.headshot ? 0.6 : 0.5 }); }
      }
      return;
    }
    let s = String(e.surface || 'concrete');
    if (!RECIPES['impact_' + s]) s = 'concrete';
    playAt('impact_' + s, e.point, { volume: e.attackerId === 'player' ? 0.5 : 0.75, lowpass: air(d), rate: 0.94 + Math.random() * 0.12 });
    if (e.attackerId !== 'player' && d < 5) bump(0.08);
  }

  function explosion(e) {
    const pos = e?.position;
    if (!pos) return;
    const radius = e.radius || 6;
    const d = dist(pos);
    const far = d > 120;
    const delay = Math.min(d / 343, 1.6);
    playAt(far ? 'explosion_far' : 'explosion', pos, { delay, lowpass: air(d * 0.6), ref: 22 });
    if (!far) playAt('debris', pos, { delay: delay + 0.12, volume: 0.6 });
    if (d < radius * 3) {
      const k = 1 - d / (radius * 3);
      concussion = { t: now() + delay, dur: 0.8 + 2.2 * k, k };
      if (d < radius * 1.4) tinnitus(0.35 * k, 1.5 + 2 * k);
    }
    caption('explosion', far ? 'Distant explosion' : 'Explosion', pos, 1);
    bump(d < 70 ? 0.35 : 0.1);
  }

  function tinnitus(k, dur) {
    if (!ac || k <= 0.01) return;
    const t = now();
    const g = gain(0); g.connect(N.ring);
    const f0 = 3400 + Math.random() * 900;
    const oscs = [[f0, 1], [f0 * 2.03, 0.25], [f0 * 0.5, 0.15]].map(([f, a]) => { const o = ac.createOscillator(); o.frequency.value = f; const og = gain(a); o.connect(og); og.connect(g); o.start(t); o.stop(t + dur + 0.6); return o; });
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.09 * k, t + 0.04);
    g.gain.setValueAtTime(0.09 * k, t + dur * 0.25); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    oscs[0].onended = () => { try { g.disconnect(); } catch {} };
  }

  function onFlash(e) {
    const pos = e?.position;
    if (pos) playAt('flash_pop', pos, { delay: Math.min(dist(pos) / 343, 1) });
    const k = Math.max(0, Math.min(1, Number(e?.intensity) || 0));
    if (k > 0.05) {
      const dur = 1.5 + 6.5 * k;
      flash = { t: now(), dur, k };
      tinnitus(k, dur);
      caption('flash', 'Flashbang — ears ringing', null, 2);
    } else if (pos) caption('flash', 'Flashbang', pos, 2);
    bump(0.2);
  }

  function thunder(distance) {
    const d = Math.max(50, Number(distance) || 600 + Math.random() * 900);
    const ang = Math.random() * Math.PI * 2;
    const pos = { x: lis.x + Math.cos(ang) * Math.min(d, 400), y: lis.y + 150, z: lis.z + Math.sin(ang) * Math.min(d, 400) };
    playSound('thunder', { variant: d < 700 ? 0 : 1, position: pos, ref: 400, rolloff: 0.4, delay: Math.min(d / 343, 5), volume: d < 700 ? 1.2 : 0.9, lowpass: Math.max(1500, 9000 - d * 4), send: 0.2 });
    caption('thunder', 'Thunder', null, 8);
  }

  // ------------------------------------------------------------ dialogue
  function setDuck(on) {
    duckLevel = on ? 0.42 : 1;
    if (!ac) return;
    music?.setDuck(duckLevel);
    N.ambDuck.gain.setTargetAtTime(on ? 0.72 : 1, now(), 0.25);
  }

  function hiss(on) {
    if (!ac) return;
    if (on && !radioHiss) {
      const b = getBuffer('loop_hiss'); if (!b) return;
      const s = ac.createBufferSource(); s.buffer = b; s.loop = true;
      const g = gain(0); s.connect(g); g.connect(N.dialogue); s.start();
      g.gain.setTargetAtTime(0.018, now(), 0.08);
      radioHiss = { s, g };
    } else if (!on && radioHiss) {
      const h = radioHiss; radioHiss = null;
      h.g.gain.setTargetAtTime(0, now(), 0.06);
      try { h.s.stop(now() + 0.4); } catch {}
    }
  }

  function onDialogue(d) {
    if (!d || !d.text) return;
    const radio = d.channel === 'radio';
    const dur = Number(d.duration) || Math.max(2, Math.min(9, 1.4 + 0.055 * String(d.text).length));
    if (radio) { playSound('radio_chirp_in', { volume: 0.5 }); playSound('radio_static', { volume: 0.35, delay: 0.02 }); caption('radio', 'Radio static', null, 15); }
    const s = settings();
    const vo = s.voiceOver !== false && voice?.available;
    const chirpOut = () => { if (radio) { playSound('radio_chirp_out', { volume: 0.45 }); hiss(false); } };
    if (vo) {
      if (voice.queueLength() >= 2) voice.cancel();
      if (radio) hiss(true);
      const vol = Math.max(0, Math.min(1, (s.masterVolume ?? 0.8) * (s.dialogueVolume ?? 1) * 1.15));
      const okSpeak = voice.speak(d.speaker, d.text, { duration: dur, delay: radio ? 170 : 0, volume: vol, onEnd: chirpOut });
      if (!okSpeak) setTimeout(chirpOut, dur * 1000);
    } else if (radio) setTimeout(chirpOut, Math.max(800, dur * 1000 - 200));
  }

  function onBark(b) {
    if (!b?.line || !voice?.available || settings().voiceOver === false) return;
    if (voice.speaking) return;
    const t = performance.now();
    if (t - lastBark < 3500) return;
    let id = b.speaker === 'player' ? 'adair' : b.speaker;
    let vol = 0.8;
    if (b.position) { const d = dist(b.position); if (d > 38) return; vol = Math.max(0.15, 1 - d / 40) * 0.85; }
    if (id !== 'enemy' && id !== 'adair' && !ctx.campaign?.characters?.[id]) id = 'enemy';
    lastBark = t;
    const s = settings();
    voice.speak(id, b.line, { variance: id === 'enemy' ? 0.3 : 0.08, volume: vol * (s.masterVolume ?? 0.8) * (s.dialogueVolume ?? 1), duration: 2.5 });
  }

  // ------------------------------------------------------------ mood
  function effectiveMood() {
    const m = ctx?.state?.mode;
    if (moodOverride) return moodOverride;
    if (m === 'menu' || m === 'credits') return 'somber';
    if (m === 'briefing') return 'stealth';
    if (m === 'dead') return 'somber';
    if (m === 'debrief') return ctx.state.mission?.complete ? 'victory' : 'somber';
    return missionMood || 'stealth';
  }
  function setMood(mood) {
    if (!MUSIC_MOODS.includes(mood)) return;
    missionMood = mood;
    if (music && ctx?.state?.mode === 'playing' && MOOD_CAPTIONS[mood] && music.mood !== mood) caption('music', MOOD_CAPTIONS[mood], null, 10, 'music');
  }
  function bump(k) { intensity = Math.min(1, intensity + k); lastCombatAt = performance.now() / 1000; }

  // ------------------------------------------------------------ level
  function startLevel() {
    if (!ac || !ctx?.level) { pendingLevel = true; return; }
    pendingLevel = false;
    const levelId = ctx.level.id;
    const weather = ctx.mission?.weather || 'clear';
    setSpace(levelId);
    levelPrewarm(levelId, weather);
    amb.start(levelId, weather, ctx.state.timeOfDay || ctx.mission?.timeOfDay);
  }

  // ------------------------------------------------------------ unlock
  function unlock() {
    const fresh = !ac;
    if (!ensureContext()) return false;
    try { if (ac.state !== 'running') ac.resume()?.catch?.(() => {}); } catch {}
    if (fresh) { basePrewarm(); if (ctx?.level) startLevel(); }
    else if (pendingLevel && ctx?.level) startLevel();
    return true;
  }

  // ------------------------------------------------------------ public service
  const service = {
    unlock,
    play(name, opts = {}) {
      if (!name) return null;
      let n = UI_ALIASES[name] || name;
      if (!RECIPES[n] && RECIPES['ui_' + n]) n = 'ui_' + n;
      if (!RECIPES[n]) return null;
      if (!ac && n.startsWith('ui_')) return null;
      return playSound(n, opts);
    },
    playUi(name) { return service.play(UI_ALIASES[name] || ('ui_' + name)); },
    setMood,
    speak(speakerId, text) {
      if (settings().voiceOver === false) return false;
      return voice?.speak(speakerId, text, { volume: (settings().masterVolume ?? 0.8) * (settings().dialogueVolume ?? 1) }) || false;
    },
    stopSpeech() { voice?.cancel(); hiss(false); },
    setIntensity(k) { intensity = Math.max(0, Math.min(1, Number(k) || 0)); },
    get context() { return ac; },
    get unlocked() { return !!ac && ac.state === 'running'; },
    stats() { return { ready, state: ac?.state || 'none', voices: totalVoices, buffers: buffers.size, queue: queue.length, intensity, mood: music?.mood, ambience: amb?.env }; },
    sounds: () => Object.keys(RECIPES),
  };

  // ------------------------------------------------------------ per-frame
  function updateListener() {
    const cam = ctx.camera;
    if (cam?.matrixWorld) {
      try { cam.updateMatrixWorld?.(); } catch {}
      const e = cam.matrixWorld.elements;
      lis.x = e[12]; lis.y = e[13]; lis.z = e[14];
      lis.fx = -e[8]; lis.fy = -e[9]; lis.fz = -e[10];
      const ux = e[4], uy = e[5], uz = e[6];
      const L = ac.listener;
      if (L.positionX) {
        L.positionX.value = lis.x; L.positionY.value = lis.y; L.positionZ.value = lis.z;
        L.forwardX.value = lis.fx; L.forwardY.value = lis.fy; L.forwardZ.value = lis.fz;
        L.upX.value = ux; L.upY.value = uy; L.upZ.value = uz;
      } else {
        L.setPosition?.(lis.x, lis.y, lis.z);
        L.setOrientation?.(lis.fx, lis.fy, lis.fz, ux, uy, uz);
      }
    } else if (ctx.state?.player?.pos) {
      const p = ctx.state.player.pos; lis.x = p.x; lis.y = p.y + 1.6; lis.z = p.z;
    }
  }

  function updateMuffle(t, mode) {
    let cut = 20000, world = 1;
    if (flash) {
      const p = (t - flash.t) / flash.dur;
      if (p >= 1) flash = null;
      else { const lo = 220 + (1 - flash.k) * 1800; cut = Math.min(cut, lo * Math.pow(20000 / lo, p * p)); world = Math.min(world, 1 - 0.55 * flash.k * (1 - p)); }
    }
    if (concussion) {
      const p = (t - concussion.t) / concussion.dur;
      if (p >= 1) concussion = null;
      else if (p >= 0) { const lo = 300 + (1 - concussion.k) * 3000; cut = Math.min(cut, lo * Math.pow(20000 / lo, p)); }
    }
    const pl = ctx.state.player;
    if (mode === 'playing' && pl?.alive !== false && pl?.maxHp) {
      const f = pl.hp / pl.maxHp;
      if (f < 0.3) cut = Math.min(cut, 2500 + 15000 * (f / 0.3));
    }
    if (mode === 'paused') { cut = Math.min(cut, 650); world = Math.min(world, 0.55); }
    if (mode === 'dead') { cut = Math.min(cut, 420); world = Math.min(world, 0.7); }
    if (mode === 'menu') { cut = Math.min(cut, 2400); world = Math.min(world, 0.6); }
    if (Math.abs(cut - muffleState.cut) > 5) { N.muffle.frequency.setTargetAtTime(cut, t, cut < muffleState.cut ? 0.015 : 0.12); muffleState.cut = cut; }
    if (Math.abs(world - muffleState.world) > 0.003) { N.world.gain.setTargetAtTime(world, t, 0.08); muffleState.world = world; }
  }

  function updateHealth(t, mode) {
    const pl = ctx.state.player;
    if (mode !== 'playing' || !pl || pl.alive === false || !pl.maxHp) return;
    const f = pl.hp / pl.maxHp;
    if (f >= 0.3) { hb.next = 0; return; }
    const sev = 1 - f / 0.3;
    if (!hb.next || t >= hb.next) {
      playSound('heartbeat', { volume: 0.35 + 0.45 * sev, max: 2 });
      hb.next = t + 60 / (72 + 48 * sev);
      if (sev > 0.4) caption('heart', 'Heartbeat pounding', null, 20);
    }
    if (!hb.breath || t >= hb.breath) {
      playSound(hb.inhale ? 'breath_in' : 'breath_out', { volume: 0.18 + 0.22 * sev, max: 2 });
      hb.breath = t + (hb.inhale ? 0.95 : 1.25) - 0.3 * sev;
      hb.inhale = !hb.inhale;
    }
  }

  function updateInteract() {
    const it = ctx.state.player?.interacting;
    if (!it) { interactTick = -1; return; }
    const step = Math.floor((it.progress || 0) * 10);
    if (step > interactTick && interactTick >= 0) {
      const k = interactKind;
      playSound(k === 'hack' ? 'int_tick_hack' : k === 'plant' ? 'int_tick_plant' : k === 'rescue' ? 'int_tick_rescue' : 'int_tick_use', { volume: 0.7 });
    }
    interactTick = step;
  }

  function updateIndoor(t) {
    if (t < indoorCheckAt) return;
    indoorCheckAt = t + 0.4;
    let indoor = 0;
    try {
      const h = ctx.world?.raycast?.({ x: lis.x, y: lis.y, z: lis.z }, { x: 0, y: 1, z: 0 }, 14, { enemies: false });
      if (h?.hit) indoor = 1;
    } catch {}
    if (ctx.level?.id === 'facility' && indoor) indoor = 1;
    indoorMix = indoor;
    N.revOut.gain.setTargetAtTime(1 - indoorMix * 0.8, t, 0.3);
    N.revIn.gain.setTargetAtTime(indoorMix * 1.1, t, 0.3);
  }

  function updateEnemySteps(t) {
    const list = ctx.state.enemies;
    if (!Array.isArray(list) || !list.length) return;
    const surf = (() => { const g = ctx.level?.ground?.material; return RECIPES['step_' + g] ? g : 'dirt'; })();
    let n = 0;
    for (const en of list) {
      if (!en?.alive || !en.pos) continue;
      const d = dist({ x: en.pos.x, y: en.pos.y + 1.6, z: en.pos.z });
      if (d > 20) { enemySteps.delete(en.id); continue; }
      const mv = en.anim?.move ?? Math.min(1, Math.hypot(en.vel?.x || 0, en.vel?.z || 0) / 4);
      if (mv < 0.2) continue;
      if (++n > 5) break;
      const next = enemySteps.get(en.id) || 0;
      if (t >= next) {
        playAt('step_' + surf, en.pos, { volume: 0.25 + 0.35 * mv, ref: 2, rate: 0.92 + Math.random() * 0.12, lowpass: 9000 });
        enemySteps.set(en.id, t + 0.62 - 0.26 * mv + Math.random() * 0.05);
      }
    }
  }

  // ------------------------------------------------------------ system
  const system = {
    name: 'audio',
    init(c) {
      ctx = c;
      active = service;
      c.services.audio = service;
      voice = createVoice({
        getCharacter: (id) => c.campaign?.characters?.[id] || c.campaign?.characters?.enemy,
        onStart: () => setDuck(true),
        onEnd: () => setDuck(false),
      });
      const on = (type, fn) => c.events.on(type, (p) => { try { fn(p || {}); } catch (err) { console.warn(`[audio] ${type}`, err); } });
      on('settings:changed', (p) => { applyVolumes(); if (p.key === 'voiceOver' && !p.value) { voice.cancel(); hiss(false); } });
      on('weapon:fired', onFired);
      on('weapon:reload:start', onReloadStart);
      on('weapon:switched', () => { cancelReload(); playSound('weapon_raise', { volume: 0.4 }); });
      on('weapon:empty', () => { const t = performance.now(); if (t - lastDry > 140) { lastDry = t; playSound('dry_fire', { volume: 0.7 }); } });
      on('weapon:melee', (p) => { playSound('melee_swing', { volume: 0.6 }); if (p.hit) playSound('melee_hit', { delay: 0.07, volume: 0.8 }); });
      on('hit', onHit);
      on('enemy:killed', (p) => { if (p.by === 'player') playSound('kill_confirm', { delay: 0.04, volume: p.headshot ? 0.55 : 0.45 }); bump(0.2); });
      on('enemy:alerted', () => { bump(0.12); if (ctx.level?.id === 'facility') alarmUntil = performance.now() / 1000 + 25; });
      on('player:damaged', (p) => {
        let pan = 0;
        if (p.fromDir) { const fl = Math.hypot(lis.fx, lis.fz) || 1; pan = Math.max(-0.6, Math.min(0.6, ((p.fromDir.x || 0) * -lis.fz / fl + (p.fromDir.z || 0) * lis.fx / fl) * 0.6)); }
        playSound('body_hit', { volume: Math.min(1, 0.35 + (p.amount || 10) / 40), pan });
        bump(0.25);
      });
      on('player:died', () => { playSound('body_hit', { volume: 1 }); voice.cancel(); hiss(false); });
      on('player:footstep', (p) => {
        let s = String(p.surface || lastStepSurface);
        if (!RECIPES['step_' + s]) s = 'concrete';
        lastStepSurface = s; stepSide = -stepSide;
        const vol = p.crouched ? 0.28 : p.sprinting ? 0.75 : 0.5;
        playSound('step_' + s, { volume: vol, pan: 0.12 * stepSide, rate: 0.94 + Math.random() * 0.12, lowpass: p.crouched ? 5000 : 0 });
        if (p.sprinting && Math.random() < 0.4) playSound('gear_rattle', { volume: 0.2, pan: -0.1 * stepSide });
      });
      on('player:jump', () => playSound('jump', { volume: 0.45 }));
      on('player:land', (p) => {
        const k = Math.max(0.2, Math.min(1, (Math.abs(p.fallSpeed) || 4) / 10));
        playSound('land', { volume: 0.25 + 0.6 * k });
        playSound('step_' + lastStepSurface, { volume: 0.4 + 0.4 * k, rate: 0.85 });
      });
      on('grenade:thrown', (p) => { if (p.owner === 'player' || p.owner == null) { playSound('grenade_pin', { volume: 0.6 }); playSound('throw', { delay: 0.22, volume: 0.6 }); } });
      on('grenade:bounce', (p) => { const t = performance.now(); if (t - lastBounce < 70 || !p.position) return; lastBounce = t; playAt('grenade_bounce', p.position, { volume: 0.7, ref: 3 }); if (dist(p.position) < 12) caption('bounce', 'Grenade clatters nearby', p.position, 3); });
      on('explosion', explosion);
      on('flashbang', onFlash);
      on('pickup', (p) => { const n = 'pickup_' + (p.kind || 'ammo'); playSound(RECIPES[n] ? n : 'pickup_ammo', { volume: 0.7 }); });
      on('interact:start', (p) => {
        interactKind = p.kind || ctx.state.interactables?.find?.((i) => i.id === p.id)?.kind || 'use';
        interactTick = 0;
        playSound('int_beep', { volume: 0.6 });
      });
      on('interact:cancel', () => { interactTick = -1; playSound('int_cancel', { volume: 0.6 }); });
      on('interact:complete', (p) => {
        interactTick = -1;
        const k = p.kind || interactKind;
        playSound(k === 'hack' || k === 'rescue' ? 'int_done_hack' : k === 'plant' ? 'int_done_plant' : 'int_done_use', { volume: 0.75 });
      });
      on('objective:added', () => playSound('ui_objective', { volume: 0.6, delay: 0.15 }));
      on('objective:completed', () => playSound('ui_objective_done', { volume: 0.7 }));
      on('objective:failed', () => playSound('ui_fail', { volume: 0.7 }));
      on('music', (p) => setMood(p.mood));
      on('dialogue', onDialogue);
      on('bark', onBark);
      on('weather:lightning', (p) => {
        const d = p.distance ?? (p.position ? dist(p.position) : undefined);
        thunder(d);
      });
      on('mission:loaded', () => {
        voice.cancel(); hiss(false); cancelReload();
        missionMood = null; moodOverride = null; intensity = 0; flash = null; concussion = null; enemySteps.clear(); alarmUntil = 0;
        if (ac) startLevel(); else pendingLevel = true;
      });
      on('mission:start', () => { if (!missionMood) missionMood = 'stealth'; });
      on('mission:complete', () => { missionMood = 'victory'; voice.cancel(); });
      on('checkpoint:restored', () => { intensity = 0; flash = null; concussion = null; voice.cancel(); hiss(false); cancelReload(); });
      on('mode:changed', (p) => {
        if (p.to === 'paused' || p.to === 'menu' || p.to === 'dead' || p.to === 'debrief') { voice.cancel(); hiss(false); }
      });

      // unlock on the first user gesture (browsers require one to start audio)
      if (typeof window !== 'undefined' && window.addEventListener) {
        const gesture = () => {
          if (unlock() && ac?.state !== 'suspended') {
            window.removeEventListener('pointerdown', gesture, true);
            window.removeEventListener('keydown', gesture, true);
            window.removeEventListener('touchstart', gesture, true);
          }
        };
        window.addEventListener('pointerdown', gesture, true);
        window.addEventListener('keydown', gesture, true);
        window.addEventListener('touchstart', gesture, true);
      }
    },
    onMissionLoad() { enemySteps.clear(); },
    onCheckpointRestore() { enemySteps.clear(); },
    frame(c, frameDt) {
      impactsThisFrame = 0;
      if (!ready || !ac) return;
      if (ac.state === 'suspended') return;
      const t = now();
      const mode = c.state.mode;
      try {
        updateListener();
        pumpQueue(mode === 'playing' ? 3 : 12);
        // combat intensity decays after a few quiet seconds
        const wall = performance.now() / 1000;
        const dt = Math.min(0.1, frameDt || 0.016);
        if (wall - lastCombatAt > 4) intensity = Math.max(0, intensity - dt * 0.07);
        music.setMood(effectiveMood());
        music.update(mode === 'playing' || mode === 'cutscene' ? intensity : 0);
        amb.update();
        amb.setAlarm(c.level?.id === 'facility' && mode === 'playing' && (wall < alarmUntil || missionMood === 'action'));
        updateMuffle(t, mode);
        if (mode === 'playing') { updateHealth(t, mode); updateInteract(); updateEnemySteps(t); }
        updateIndoor(t);
        if (t > sweepAt) { sweepAt = t + 1; live = live.filter((r) => { if (!r.done && t > r.end) r.finish(); return !r.done; }); }
      } catch (err) {
        if (!system._warned) { system._warned = true; console.warn('[audio] frame error', err); }
      }
    },
  };
  return system;
}
