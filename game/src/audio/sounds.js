// Procedural sound recipes. Every sound in Black Meridian is synthesised here
// (no audio files). `renderSound(name, variant, sr)` returns [Float32Array] (mono)
// or [L, R] (stereo). Pure module: safe to import in Node.
import { createSynth, hashStr, TAU } from './dsp.js';

// ---------------------------------------------------------------- gunshots
// crack: supersonic/muzzle transient, body: band-limited blast, thump: low sine
// punch, tail: lowpassed decay + outdoor slap, mech: action clatter.
export const GUN_PROFILES = {
  rifle: { crack: 1.0, crackHz: 3600, body: 1.0, bodyHz: 1500, bodyTau: 0.045, thump: 1.0, thump0: 120, thump1: 48, thumpTau: 0.075, tail: 0.55, tailTau: 0.24, mech: 0.22, mechHz: 5200, dur: 0.95, drive: 1.6, supersonic: true },
  smg: { crack: 0.7, crackHz: 4300, body: 0.85, bodyHz: 1900, bodyTau: 0.03, thump: 0.65, thump0: 150, thump1: 62, thumpTau: 0.05, tail: 0.38, tailTau: 0.16, mech: 0.38, mechHz: 6200, dur: 0.6, drive: 1.5, supersonic: false },
  shotgun: { crack: 0.85, crackHz: 2500, body: 1.15, bodyHz: 850, bodyTau: 0.085, thump: 1.35, thump0: 100, thump1: 38, thumpTau: 0.13, tail: 0.75, tailTau: 0.36, mech: 0.08, mechHz: 4000, dur: 1.35, drive: 2.0, supersonic: false },
  sniper: { crack: 1.35, crackHz: 3100, body: 1.05, bodyHz: 1100, bodyTau: 0.065, thump: 1.4, thump0: 95, thump1: 36, thumpTau: 0.13, tail: 0.9, tailTau: 0.55, mech: 0.08, mechHz: 4500, dur: 1.9, drive: 2.1, supersonic: true },
  lmg: { crack: 1.05, crackHz: 3300, body: 1.05, bodyHz: 1250, bodyTau: 0.05, thump: 1.1, thump0: 110, thump1: 44, thumpTau: 0.085, tail: 0.6, tailTau: 0.27, mech: 0.3, mechHz: 4800, dur: 1.05, drive: 1.8, supersonic: true },
  pistol: { crack: 0.95, crackHz: 4600, body: 0.75, bodyHz: 2100, bodyTau: 0.027, thump: 0.55, thump0: 170, thump1: 75, thumpTau: 0.045, tail: 0.32, tailTau: 0.14, mech: 0.32, mechHz: 6800, dur: 0.55, drive: 1.5, supersonic: false },
};

function gunChannel(S, p, mode, shared) {
  const dur = mode === 'far' ? 2.6 : (mode === 'sup' ? 0.55 : p.dur);
  const a = S.buf(dur);
  if (mode === 'far') {
    S.tone(a, { f0: p.thump0 * 0.6, f1: p.thump1 * 0.8, glide: 0.06, attack: 0.004, tau: p.thumpTau * 1.8, gain: p.thump });
    S.burst(a, { dur: 0.5, attack: 0.002, tau: p.bodyTau * 2, type: 'lp', f: 900, q: 0.6, to: 300, sweepTau: 0.1, gain: p.body * 1.4, color: 'pink' });
    if (p.supersonic) S.burst(a, { dur: 0.01, attack: 0.0002, tau: 0.0015, type: 'bp', f: 2600, q: 0.8, gain: 0.35 });
    const tail = S.buf(1.2);
    S.brown(tail); S.filter(tail, 'lp', 420, 0.6); S.env(tail, 0, 0.02, p.tailTau * 1.4);
    S.mix(a, tail, p.tail * 1.6, 0.01);
    const head = a.slice(0, S.len(0.25));
    const taps = [];
    let t = S.rand(0.22, 0.4), g = 0.42;
    for (let i = 0; i < 4; i++) { taps.push({ at: t, gain: g, lp: 380 - i * 50 }); t += S.rand(0.18, 0.42); g *= 0.62; }
    S.echoes(a, head, taps);
    S.softclip(a, 1.3); S.normalize(a, 0.9); S.fade(a, 0.001, 0.2);
    return a;
  }
  const sup = mode === 'sup';
  // crack: shared between channels so the transient stays centred
  if (shared.crack) S.mix(a, shared.crack, 1);
  // body: band-limited blast sweeping down = the "boom" character
  S.burst(a, { dur: 0.4, attack: 0.0003, tau: sup ? 0.025 : p.bodyTau, type: 'bp', f: sup ? 650 : p.bodyHz, q: 0.9, to: (sup ? 650 : p.bodyHz) * 0.45, sweepTau: 0.05, gain: (sup ? 0.7 : p.body) * 2.6 });
  S.burst(a, { dur: 0.4, attack: 0.0006, tau: (sup ? 0.02 : p.bodyTau) * 1.7, type: 'lp', f: sup ? 900 : 520, q: 0.8, gain: (sup ? 0.5 : p.body) * 1.6 });
  // tail: lowpassed decay
  const tdur = Math.max(0.1, dur - 0.01);
  S.burst(a, { at: 0.004, dur: tdur, attack: 0.004, tau: sup ? 0.05 : p.tailTau, type: 'lp', f: 2600, q: 0.6, to: 320, sweepTau: 0.25, gain: (sup ? 0.12 : p.tail) * 0.9, color: 'pink' });
  if (!sup) {
    // outdoor slap: a couple of early reflections off nearby surfaces
    const head = a.slice(0, S.len(0.03));
    S.echoes(a, head, [
      { at: S.rand(0.035, 0.07), gain: 0.22, lp: 1700 },
      { at: S.rand(0.09, 0.16), gain: 0.13, lp: 1100 },
      { at: S.rand(0.18, 0.3), gain: 0.07, lp: 700 },
    ]);
  }
  if (shared.low) S.mix(a, shared.low, 1);
  if (shared.mech) S.mix(a, shared.mech, 1);
  S.softclip(a, sup ? 1.2 : p.drive);
  return a;
}

function gunshot(S, id, mode, stereo) {
  const p = GUN_PROFILES[id] || GUN_PROFILES.rifle;
  const sup = mode === 'sup';
  const shared = {};
  if (mode !== 'far') {
    const crack = S.buf(0.04);
    const nw = S.len(0.0006);
    if (!sup) for (let i = 0; i < nw; i++) crack[i] += (1 - 2 * i / nw) * p.crack * 0.9;
    S.burst(crack, { dur: 0.04, attack: 0.0001, tau: sup ? 0.0015 : 0.0028, type: 'hp', f: sup ? 1800 : p.crackHz, q: 0.7, gain: (sup ? 0.12 : p.crack) * 1.3 });
    shared.crack = crack;
    const low = S.buf(0.5);
    S.tone(low, { f0: p.thump0, f1: p.thump1, glide: 0.022, attack: 0.0012, tau: p.thumpTau, gain: (sup ? 0.4 : p.thump) * 0.95 });
    shared.low = low;
    const mech = S.buf(0.12);
    const mg = p.mech * (sup ? 3.2 : 1);
    const mt = S.rand(0.01, 0.02);
    S.burst(mech, { at: mt, dur: 0.03, attack: 0.0002, tau: 0.003, type: 'hp', f: p.mechHz, q: 0.8, gain: mg });
    S.ring(mech, [3100, 4700, 6900], { at: mt, tau: 0.022, gain: mg * 0.25 });
    if (sup) S.burst(mech, { at: mt + 0.035, dur: 0.03, attack: 0.0002, tau: 0.004, type: 'bp', f: 3800, q: 1.2, gain: mg * 0.6 });
    shared.mech = mech;
  }
  if (!stereo) { const a = gunChannel(S, p, mode, shared); S.normalize(a, 0.92); S.fade(a, 0.0001, 0.05); return [a]; }
  const L = gunChannel(S, p, mode, shared), R = gunChannel(S, p, mode, shared);
  let m = 0;
  for (let i = 0; i < L.length; i++) m = Math.max(m, Math.abs(L[i]), Math.abs(R[i]));
  const k = 0.92 / Math.max(1e-6, m);
  for (let i = 0; i < L.length; i++) { L[i] *= k; R[i] *= k; }
  S.fade(L, 0.0001, 0.05); S.fade(R, 0.0001, 0.05);
  return [L, R];
}

// ---------------------------------------------------------------- impacts
const IMPACT = {
  concrete: (S, a) => { S.burst(a, { dur: 0.05, tau: 0.008, type: 'bp', f: 2600, q: 0.8, gain: 1.4 }); S.grains(a, { at: 0.004, dur: 0.09, count: 26, tau: 0.0012, f: 3400, q: 0.7, decay: 0.03, gain: 0.7 }); S.burst(a, { dur: 0.08, tau: 0.014, type: 'lp', f: 700, gain: 0.9 }); },
  asphalt: (S, a) => { S.burst(a, { dur: 0.05, tau: 0.007, type: 'bp', f: 2000, q: 0.8, gain: 1.2 }); S.grains(a, { at: 0.004, dur: 0.07, count: 18, tau: 0.001, f: 2800, decay: 0.025, gain: 0.6 }); S.burst(a, { dur: 0.08, tau: 0.016, type: 'lp', f: 520, gain: 1 }); },
  tile: (S, a) => { S.burst(a, { dur: 0.04, tau: 0.005, type: 'bp', f: 3400, q: 1, gain: 1.4 }); S.ring(a, [2300, 3900], { tau: 0.02, gain: 0.25 }); S.grains(a, { at: 0.003, dur: 0.12, count: 14, tau: 0.001, f: 5200, decay: 0.04, gain: 0.5 }); },
  metal: (S, a) => { S.burst(a, { dur: 0.03, tau: 0.003, type: 'hp', f: 3000, gain: 1.1 }); const b = S.rand(0.9, 1.15); S.ring(a, [1850 * b, 3270 * b, 4710 * b, 6930 * b, 2510 * b], { tau: S.rand(0.08, 0.16), gain: 0.85 }); S.burst(a, { dur: 0.06, tau: 0.01, type: 'lp', f: 900, gain: 0.5 }); },
  wood: (S, a) => { S.burst(a, { dur: 0.06, tau: 0.012, type: 'bp', f: 750, q: 1.4, gain: 2 }); S.burst(a, { dur: 0.04, tau: 0.006, type: 'bp', f: 1900, q: 1, gain: 0.8 }); S.tone(a, { f0: 420 * S.rand(0.85, 1.2), tau: 0.03, gain: 0.35 }); S.grains(a, { at: 0.005, dur: 0.08, count: 8, tau: 0.0015, f: 2600, gain: 0.35 }); },
  dirt: (S, a) => { S.burst(a, { dur: 0.1, tau: 0.02, type: 'lp', f: 700, gain: 1.6 }); S.grains(a, { at: 0.006, dur: 0.16, count: 40, tau: 0.0008, f: 3200, q: 0.6, decay: 0.05, gain: 0.55 }); },
  sand: (S, a) => { S.burst(a, { dur: 0.1, tau: 0.018, type: 'lp', f: 650, gain: 1.3 }); S.grains(a, { at: 0.004, dur: 0.25, count: 90, tau: 0.0006, f: 4200, q: 0.5, decay: 0.08, gain: 0.6 }); },
  snow: (S, a) => { S.burst(a, { dur: 0.1, tau: 0.025, type: 'lp', f: 520, gain: 1.4 }); S.grains(a, { at: 0.004, dur: 0.12, count: 30, tau: 0.0012, f: 1800, q: 0.7, decay: 0.04, gain: 0.35 }); },
  grass: (S, a) => { S.burst(a, { dur: 0.1, tau: 0.02, type: 'lp', f: 600, gain: 1.4 }); S.burst(a, { dur: 0.12, attack: 0.005, tau: 0.03, type: 'bp', f: 3600, q: 0.6, gain: 0.35 }); },
  glass: (S, a) => { S.burst(a, { dur: 0.03, tau: 0.003, type: 'hp', f: 4000, gain: 1.2 }); for (let i = 0; i < 9; i++) S.ring(a, [S.rand(3500, 9500)], { at: S.rand(0.004, 0.35) * S.rand(0.2, 1), tau: S.rand(0.02, 0.07), gain: S.rand(0.2, 0.5) }); S.grains(a, { at: 0.005, dur: 0.3, count: 60, tau: 0.0007, f: 6500, q: 0.7, decay: 0.09, gain: 0.5 }); },
  water: (S, a) => { S.burst(a, { dur: 0.25, attack: 0.002, tau: 0.06, type: 'bp', f: 2800, q: 0.7, to: 700, sweepTau: 0.06, gain: 1.6 }); for (let i = 0; i < 5; i++) S.tone(a, { f0: S.rand(500, 900), f1: S.rand(1200, 2200), glide: 0.02, at: S.rand(0.02, 0.2), attack: 0.002, tau: 0.018, gain: 0.25 }); },
  flesh: (S, a) => { S.burst(a, { dur: 0.1, tau: 0.028, type: 'lp', f: 600, gain: 1.8 }); S.tone(a, { f0: 160, f1: 90, glide: 0.02, tau: 0.04, gain: 0.6 }); S.burst(a, { dur: 0.05, attack: 0.002, tau: 0.012, type: 'bp', f: 1500, q: 0.9, gain: 0.4 }); },
};
export const SURFACES = Object.keys(IMPACT);

// footstep surface params: hard heel click, thud weight, crunch grains, ring
const STEP = {
  concrete: { click: 2400, clickG: 0.9, thud: 1, crunch: 6, crunchF: 4200, scuff: 0.35 },
  asphalt: { click: 1900, clickG: 0.8, thud: 1, crunch: 8, crunchF: 3600, scuff: 0.4 },
  tile: { click: 3200, clickG: 1.1, thud: 0.8, crunch: 2, crunchF: 5000, scuff: 0.25 },
  metal: { click: 2600, clickG: 0.6, thud: 1.2, crunch: 0, scuff: 0.2, ring: [340, 820, 1310, 2150] },
  wood: { click: 1200, clickG: 0.7, thud: 1.1, crunch: 0, scuff: 0.2, knock: 380 },
  sand: { click: 0, clickG: 0, thud: 0.7, crunch: 80, crunchF: 3800, crunchDur: 0.16, scuff: 0.5 },
  dirt: { click: 900, clickG: 0.3, thud: 1, crunch: 30, crunchF: 2600, crunchDur: 0.1, scuff: 0.35 },
  snow: { click: 0, clickG: 0, thud: 0.8, crunch: 110, crunchF: 2200, crunchDur: 0.2, scuff: 0.15, squeak: true },
  grass: { click: 0, clickG: 0, thud: 0.8, crunch: 14, crunchF: 3000, crunchDur: 0.12, scuff: 0.6, swish: true },
  glass: { click: 3000, clickG: 0.8, thud: 0.9, crunch: 40, crunchF: 6500, crunchDur: 0.12, scuff: 0.2, tinkle: true },
  water: { click: 0, clickG: 0, thud: 0.6, crunch: 0, scuff: 0, splash: true },
  flesh: { click: 0, clickG: 0, thud: 1, crunch: 0, scuff: 0.2 },
};

function footstep(S, s) {
  const a = S.buf(0.32);
  const toe = S.rand(0.045, 0.075);
  for (const [at, g] of [[0, 1], [toe, 0.55]]) {
    S.burst(a, { at, dur: 0.1, attack: 0.002, tau: 0.018, type: 'lp', f: 260, q: 0.9, gain: s.thud * g * 2.2 });
    if (s.clickG) S.burst(a, { at, dur: 0.03, attack: 0.0005, tau: 0.005, type: 'bp', f: s.click * S.rand(0.85, 1.2), q: 1.1, gain: s.clickG * g * 1.4 });
    if (s.crunch) S.grains(a, { at: at + 0.002, dur: s.crunchDur || 0.06, count: Math.round(s.crunch * g), tau: 0.0008, f: s.crunchF, q: 0.6, decay: (s.crunchDur || 0.06) * 0.5, gain: 0.75 * g });
    if (s.ring) S.ring(a, s.ring.map((f) => f * S.rand(0.92, 1.08)), { at, tau: 0.07, gain: 0.28 * g });
    if (s.knock) S.burst(a, { at, dur: 0.08, attack: 0.001, tau: 0.03, type: 'bp', f: s.knock * S.rand(0.85, 1.15), q: 3, gain: 1.6 * g });
    if (s.squeak) S.burst(a, { at: at + 0.01, dur: 0.12, attack: 0.02, tau: 0.04, type: 'bp', f: 1400, q: 4, gain: 0.25 * g });
    if (s.tinkle) S.ring(a, [S.rand(4000, 8000), S.rand(5000, 9000)], { at: at + 0.01, tau: 0.03, gain: 0.25 * g });
    if (s.splash) S.burst(a, { at, dur: 0.22, attack: 0.008, tau: 0.06, type: 'bp', f: 2200, q: 0.7, to: 700, sweepTau: 0.08, gain: 1.4 * g });
  }
  if (s.scuff) S.burst(a, { at: 0.01, dur: 0.2, attack: 0.02, tau: 0.04, type: 'bp', f: 4800, q: 0.5, gain: s.scuff * 0.5 });
  if (s.swish) S.burst(a, { dur: 0.22, attack: 0.03, tau: 0.05, type: 'bp', f: 3200, q: 0.6, gain: 0.45 });
  S.normalize(a, 0.85); S.fade(a, 0.0005, 0.03);
  return [a];
}

// ---------------------------------------------------------------- foley helpers
const click = (S, a, at, f = 3500, g = 1, tau = 0.004) => { S.burst(a, { at, dur: 0.03, attack: 0.0002, tau, type: 'bp', f: f * S.rand(0.9, 1.1), q: 1.3, gain: g * 1.6 }); S.ring(a, [f * 0.9, f * 1.47], { at, tau: tau * 4, gain: g * 0.18 }); };
const scrape = (S, a, at, dur, f0 = 2500, f1 = 4500, g = 0.5) => { S.burst(a, { at, dur, attack: dur * 0.3, tau: dur * 0.35, type: 'bp', f: f0, q: 1.5, to: f1, gain: g }); S.grains(a, { at, dur, count: Math.round(dur * 300), tau: 0.0007, f: (f0 + f1) / 2, q: 0.9, gain: g * 0.5 }); };
const clunk = (S, a, at, f = 180, g = 1) => { S.burst(a, { at, dur: 0.08, attack: 0.001, tau: 0.02, type: 'lp', f: 500, gain: g * 1.4 }); S.tone(a, { f0: f * 1.4, f1: f, glide: 0.01, at, tau: 0.03, gain: g * 0.5 }); };
const cloth = (S, a, at, dur, g = 0.5) => { S.burst(a, { at, dur, attack: dur * 0.35, tau: dur * 0.3, type: 'bp', f: 2200, q: 0.5, gain: g, color: 'pink' }); };
const blip = (S, a, at, f, dur, g = 0.5, shape = 'sine') => S.tone(a, { f0: f, at, attack: 0.003, hold: dur, tau: 0.012, gain: g, shape, end: dur + 0.08 });

function mono(dur, fn, peak = 0.85) { return (S) => { const a = S.buf(dur); fn(S, a); S.normalize(a, peak); S.fade(a, 0.0005, 0.02); return [a]; }; }

// ---------------------------------------------------------------- recipes
// { dur?, variants, stereo?, gen(S, v) }
export const RECIPES = {};
const def = (name, variants, gen, rate = 1) => { RECIPES[name] = { variants, gen, rate }; };

for (const id of Object.keys(GUN_PROFILES)) {
  def(`gun_${id}`, 3, (S) => gunshot(S, id, 'near', true));
  def(`gun_${id}_npc`, 3, (S) => gunshot(S, id, 'near', false));
  def(`gun_${id}_sup`, 2, (S) => gunshot(S, id, 'sup', true));
  def(`gun_${id}_far`, 2, (S) => gunshot(S, id, 'far', false), 0.5);
}
for (const s of SURFACES) {
  def(`impact_${s}`, 4, mono(s === 'glass' || s === 'water' ? 0.45 : 0.22, (S, a) => IMPACT[s](S, a)));
  def(`step_${s}`, 5, (S) => footstep(S, STEP[s] || STEP.concrete));
}

// bullets passing the player
def('snap', 3, mono(0.12, (S, a) => {
  const n = S.len(0.0004); for (let i = 0; i < n; i++) a[i] += 1 - 2 * i / n;
  S.burst(a, { dur: 0.04, attack: 0.0001, tau: 0.003, type: 'hp', f: 3000, gain: 1.3 });
  S.burst(a, { at: 0.002, dur: 0.1, attack: 0.002, tau: 0.02, type: 'bp', f: 5200, q: 1.5, to: 2600, gain: 0.35 });
}, 0.95));
def('whiz', 3, mono(0.32, (S, a) => {
  const l = S.buf(0.3); S.white(l); S.filter(l, 'bp', 3800, 4, 1100); S.filter(l, 'bp', 3800, 2, 1100); S.bell(l, 0, 0.28, 0.6); S.mix(a, l, 2);
  S.tone(a, { f0: 1900, f1: 700, glide: 0.12, attack: 0.12, tau: 0.04, gain: 0.08 });
}, 0.8));

// explosions
function explosion(S, far) {
  const ch = [0, 1].map(() => {
    const a = S.buf(far ? 4.5 : 4);
    S.tone(a, { f0: far ? 55 : 80, f1: far ? 26 : 28, glide: 0.25, attack: 0.006, tau: far ? 0.9 : 0.55, gain: 1.4 });
    S.burst(a, { dur: 1.2, attack: 0.0006, tau: far ? 0.25 : 0.16, type: 'lp', f: far ? 1200 : 9000, q: 0.6, to: far ? 180 : 250, sweepTau: far ? 0.3 : 0.35, gain: far ? 1.2 : 2.2 });
    if (!far) S.burst(a, { dur: 0.05, attack: 0.0001, tau: 0.006, type: 'hp', f: 1500, gain: 1.3 });
    if (!far) S.grains(a, { at: 0.03, dur: 1.4, count: 380, tau: 0.0012, f: 3600, q: 0.5, decay: 0.45, gain: 1.1, minGain: 0.05 });
    const tail = S.buf(far ? 4.2 : 3.6); S.brown(tail); S.filter(tail, 'lp', far ? 220 : 340, 0.7); S.env(tail, 0, 0.05, far ? 1.4 : 1.1);
    S.mix(a, tail, far ? 1.6 : 1.4, 0.01);
    if (far) { const head = a.slice(0, S.len(0.4)); S.echoes(a, head, [{ at: S.rand(0.5, 0.8), gain: 0.4, lp: 260 }, { at: S.rand(1.2, 1.7), gain: 0.22, lp: 200 }]); }
    S.softclip(a, far ? 1.5 : 2.3);
    return a;
  });
  let m = 0; for (const c of ch) for (let i = 0; i < c.length; i++) m = Math.max(m, Math.abs(c[i]));
  for (const c of ch) { for (let i = 0; i < c.length; i++) c[i] *= 0.95 / m; S.fade(c, 0.0001, 0.5); }
  return ch;
}
def('explosion', 2, (S) => explosion(S, false), 0.5);
def('explosion_far', 2, (S) => explosion(S, true), 0.5);
def('debris', 3, mono(2.2, (S, a) => {
  S.grains(a, { dur: 1.8, count: 70, tau: 0.002, f: 2600, q: 0.6, decay: 0.6, gain: 1 });
  for (let i = 0; i < 10; i++) { const t = S.rand(0.05, 1.6); S.ring(a, [S.rand(1500, 4500), S.rand(3000, 7000)], { at: t, tau: 0.03, gain: S.rand(0.1, 0.35) * Math.exp(-t) }); clunk(S, a, S.rand(0.1, 1.2), S.rand(90, 200), S.rand(0.2, 0.6)); }
}));
def('flash_pop', 2, mono(1.4, (S, a) => {
  const n = S.len(0.0005); for (let i = 0; i < n; i++) a[i] += 1 - 2 * i / n;
  S.burst(a, { dur: 0.3, attack: 0.0001, tau: 0.035, type: 'hp', f: 900, gain: 2.2 });
  S.tone(a, { f0: 140, f1: 50, glide: 0.04, attack: 0.001, tau: 0.09, gain: 1 });
  S.burst(a, { at: 0.004, dur: 1.3, attack: 0.01, tau: 0.35, type: 'lp', f: 1800, q: 0.6, to: 250, sweepTau: 0.3, gain: 0.6, color: 'pink' });
  S.softclip(a, 2.4);
}, 0.95));
def('grenade_bounce', 4, mono(0.3, (S, a) => {
  const b = S.rand(0.85, 1.2);
  S.burst(a, { dur: 0.04, tau: 0.008, type: 'lp', f: 600, gain: 1 });
  S.ring(a, [1380 * b, 2710 * b, 4290 * b, 6100 * b], { tau: 0.05, gain: 0.9 });
}));
def('grenade_pin', 1, mono(0.5, (S, a) => { click(S, a, 0, 4200, 0.8); S.ring(a, [5200, 7800], { at: 0.06, tau: 0.12, gain: 0.35 }); click(S, a, 0.16, 2600, 0.6); }));
def('throw', 2, mono(0.45, (S, a) => { S.burst(a, { dur: 0.42, attack: 0.15, tau: 0.08, type: 'bp', f: 600, q: 1.2, to: 1600, gain: 1 }); cloth(S, a, 0, 0.25, 0.4); }));

// weapon handling foley
def('mag_out', 3, mono(0.4, (S, a) => { click(S, a, 0, 3000, 1); scrape(S, a, 0.02, 0.12, 2200, 3600, 0.6); clunk(S, a, 0.12, 220, 0.4); }));
def('mag_in', 3, mono(0.4, (S, a) => { scrape(S, a, 0, 0.08, 3600, 2200, 0.5); clunk(S, a, 0.085, 200, 0.9); click(S, a, 0.09, 2600, 1.1); click(S, a, 0.11, 3900, 0.6); }));
def('mag_pouch', 2, mono(0.4, (S, a) => { cloth(S, a, 0, 0.3, 0.7); click(S, a, 0.18, 1800, 0.25); }));
def('bolt_pull', 2, mono(0.5, (S, a) => { click(S, a, 0, 2800, 0.7); scrape(S, a, 0.01, 0.07, 1800, 3800, 0.6); click(S, a, 0.08, 3300, 1.2); scrape(S, a, 0.17, 0.05, 3800, 1800, 0.5); click(S, a, 0.22, 2500, 1.4); clunk(S, a, 0.22, 240, 0.6); }));
def('bolt_rack', 2, mono(0.7, (S, a) => { click(S, a, 0, 2200, 1); scrape(S, a, 0.06, 0.1, 1500, 3200, 0.7); click(S, a, 0.17, 3000, 0.8); scrape(S, a, 0.3, 0.1, 3200, 1500, 0.7); click(S, a, 0.41, 2600, 1.2); clunk(S, a, 0.46, 200, 0.7); click(S, a, 0.47, 3500, 0.7); }));
def('pump', 2, mono(0.45, (S, a) => { scrape(S, a, 0, 0.07, 1400, 2600, 0.8); clunk(S, a, 0.07, 170, 1); click(S, a, 0.075, 2200, 1.2); scrape(S, a, 0.16, 0.06, 2600, 1400, 0.8); clunk(S, a, 0.22, 190, 1); click(S, a, 0.225, 2800, 1.3); }));
def('shell_insert', 3, mono(0.25, (S, a) => { scrape(S, a, 0, 0.05, 1600, 2400, 0.4); click(S, a, 0.05, 1500, 1); clunk(S, a, 0.05, 260, 0.5); click(S, a, 0.07, 2900, 0.5); }));
def('slide_release', 2, mono(0.3, (S, a) => { click(S, a, 0, 3600, 0.6); scrape(S, a, 0.01, 0.025, 3800, 2400, 0.4); click(S, a, 0.035, 2900, 1.4); clunk(S, a, 0.035, 280, 0.5); }));
def('cover_open', 1, mono(0.45, (S, a) => { click(S, a, 0, 2000, 1); S.ring(a, [620, 1490, 2380], { at: 0.01, tau: 0.08, gain: 0.3 }); scrape(S, a, 0.05, 0.12, 900, 2200, 0.4); }));
def('cover_close', 1, mono(0.4, (S, a) => { clunk(S, a, 0, 140, 1.2); click(S, a, 0.005, 1800, 1.3); S.ring(a, [540, 1310, 2260], { at: 0.005, tau: 0.1, gain: 0.3 }); }));
def('belt', 2, mono(0.5, (S, a) => { for (let i = 0; i < 7; i++) S.ring(a, [S.rand(3500, 6000)], { at: 0.03 + i * 0.05 + S.rand(0, 0.02), tau: 0.02, gain: 0.4 }); cloth(S, a, 0, 0.4, 0.3); }));
def('dry_fire', 2, mono(0.2, (S, a) => { click(S, a, 0, 3600, 1.2, 0.003); click(S, a, 0.012, 2200, 0.5, 0.003); }));
def('weapon_raise', 3, mono(0.5, (S, a) => { cloth(S, a, 0, 0.35, 0.7); click(S, a, S.rand(0.15, 0.25), 2600, 0.6); clunk(S, a, 0.3, 200, 0.3); }));
def('casing', 4, mono(0.5, (S, a) => { let t = 0, g = 1; for (let i = 0; i < 3; i++) { S.ring(a, [S.rand(3900, 4500), S.rand(6500, 7100), S.rand(9000, 9600)], { at: t, tau: 0.035, gain: g }); t += S.rand(0.06, 0.12) * g; g *= 0.5; } }, 0.6));
def('shell_casing', 3, mono(0.4, (S, a) => { let t = 0, g = 1; for (let i = 0; i < 3; i++) { S.burst(a, { at: t, dur: 0.03, tau: 0.006, type: 'bp', f: 1300, q: 2, gain: g * 1.4 }); S.ring(a, [2400, 3700], { at: t, tau: 0.02, gain: g * 0.3 }); t += S.rand(0.07, 0.12); g *= 0.5; } }, 0.6));
def('melee_swing', 2, mono(0.35, (S, a) => { S.burst(a, { dur: 0.3, attack: 0.12, tau: 0.05, type: 'bp', f: 500, q: 1.1, to: 1500, gain: 1.2 }); cloth(S, a, 0, 0.2, 0.4); }));
def('melee_hit', 2, mono(0.3, (S, a) => { S.burst(a, { dur: 0.12, tau: 0.03, type: 'lp', f: 500, gain: 2 }); S.tone(a, { f0: 140, f1: 70, glide: 0.02, tau: 0.05, gain: 0.8 }); S.burst(a, { dur: 0.04, tau: 0.006, type: 'bp', f: 2400, gain: 0.6 }); S.softclip(a, 2); }));

// player body
def('jump', 2, mono(0.35, (S, a) => { cloth(S, a, 0, 0.25, 0.8); for (let i = 0; i < 3; i++) click(S, a, S.rand(0.02, 0.2), S.rand(2500, 4500), 0.25); }));
def('land', 3, mono(0.45, (S, a) => { S.burst(a, { dur: 0.2, attack: 0.002, tau: 0.04, type: 'lp', f: 300, gain: 2.2 }); S.tone(a, { f0: 90, f1: 55, glide: 0.03, tau: 0.06, gain: 0.9 }); cloth(S, a, 0.01, 0.2, 0.5); for (let i = 0; i < 4; i++) click(S, a, S.rand(0.02, 0.18), S.rand(2000, 5000), 0.3); }));
def('gear_rattle', 4, mono(0.3, (S, a) => { for (let i = 0; i < 5; i++) click(S, a, S.rand(0, 0.2), S.rand(1800, 5000), S.rand(0.2, 0.5)); cloth(S, a, 0, 0.25, 0.4); }));
def('body_hit', 3, mono(0.35, (S, a) => { S.burst(a, { dur: 0.15, tau: 0.035, type: 'lp', f: 450, gain: 2.2 }); S.tone(a, { f0: 110, f1: 60, glide: 0.03, tau: 0.06, gain: 1 }); S.burst(a, { dur: 0.03, tau: 0.004, type: 'hp', f: 2500, gain: 0.6 }); S.softclip(a, 1.8); }));
def('heartbeat', 1, mono(0.6, (S, a) => {
  for (const [at, g] of [[0, 1], [0.27, 0.7]]) { S.tone(a, { f0: 70, f1: 48, glide: 0.03, at, attack: 0.008, tau: 0.07, gain: g }); S.burst(a, { at, dur: 0.12, attack: 0.006, tau: 0.03, type: 'lp', f: 160, gain: g * 0.8 }); }
}, 0.9));
def('breath_in', 3, mono(1.0, (S, a) => { const l = S.buf(0.9); S.pink(l); S.filter(l, 'bp', 1300, 1.2); S.filter(l, 'lp', 3000); S.bell(l, 0, S.rand(0.6, 0.85), 0.7); S.mix(a, l, 2); }, 0.7), 0.5);
def('breath_out', 3, mono(1.2, (S, a) => { const l = S.buf(1.1); S.pink(l); S.filter(l, 'bp', 900, 1.4); S.filter(l, 'lp', 2200); S.bell(l, 0, S.rand(0.8, 1.05), 0.25); S.mix(a, l, 2); }, 0.7), 0.5);

// pickups and interaction
def('pickup_ammo', 2, mono(0.45, (S, a) => { cloth(S, a, 0, 0.18, 0.5); for (let i = 0; i < 6; i++) S.ring(a, [S.rand(3000, 5200)], { at: 0.06 + i * 0.035 + S.rand(0, 0.015), tau: 0.02, gain: 0.5 }); click(S, a, 0.3, 2600, 0.8); }));
def('pickup_health', 1, mono(0.7, (S, a) => { S.grains(a, { dur: 0.3, count: 160, tau: 0.0009, f: 2600, q: 0.5, gain: 0.9 }); blip(S, a, 0.32, 587, 0.08, 0.12); blip(S, a, 0.4, 880, 0.14, 0.12); }));
def('pickup_armor', 1, mono(0.6, (S, a) => { clunk(S, a, 0, 150, 1.2); S.grains(a, { at: 0.12, dur: 0.25, count: 120, tau: 0.0009, f: 2400, q: 0.5, gain: 0.7 }); }));
def('pickup_weapon', 1, mono(0.6, (S, a) => { cloth(S, a, 0, 0.25, 0.6); click(S, a, 0.2, 2400, 1); clunk(S, a, 0.2, 210, 0.6); click(S, a, 0.36, 3200, 0.8); }));
def('pickup_grenades', 1, mono(0.45, (S, a) => { S.ring(a, [1500, 2900, 4400], { at: 0, tau: 0.05, gain: 0.7 }); S.ring(a, [1600, 3100, 4600], { at: 0.12, tau: 0.05, gain: 0.6 }); cloth(S, a, 0, 0.2, 0.3); }));
def('int_beep', 1, mono(0.15, (S, a) => blip(S, a, 0, 1480, 0.05, 0.6, 'tri'), 0.6));
def('int_tick_hack', 3, mono(0.12, (S, a) => { for (let i = 0; i < 3; i++) blip(S, a, i * 0.025, S.rand(1800, 3600), 0.012, 0.4, 'square'); }, 0.45));
def('int_tick_plant', 1, mono(0.1, (S, a) => blip(S, a, 0, 1950, 0.04, 0.6, 'tri'), 0.55));
def('int_tick_use', 2, mono(0.1, (S, a) => { click(S, a, 0, 2200, 1); clunk(S, a, 0, 250, 0.3); }, 0.6));
def('int_tick_rescue', 2, mono(0.25, (S, a) => cloth(S, a, 0, 0.2, 1), 0.5));
def('int_done_hack', 1, mono(0.45, (S, a) => { blip(S, a, 0, 1175, 0.06, 0.5, 'tri'); blip(S, a, 0.09, 1480, 0.06, 0.5, 'tri'); blip(S, a, 0.18, 1760, 0.14, 0.5, 'tri'); }, 0.6));
def('int_done_plant', 1, mono(0.8, (S, a) => { blip(S, a, 0, 1950, 0.05, 0.6, 'tri'); blip(S, a, 0.12, 1950, 0.05, 0.6, 'tri'); blip(S, a, 0.24, 2320, 0.35, 0.6, 'tri'); }, 0.65));
def('int_done_use', 1, mono(0.5, (S, a) => { clunk(S, a, 0, 120, 1.4); click(S, a, 0, 1600, 1); S.ring(a, [480, 1120, 1890], { at: 0.01, tau: 0.15, gain: 0.25 }); }));
def('int_cancel', 1, mono(0.25, (S, a) => { blip(S, a, 0, 880, 0.05, 0.5, 'tri'); blip(S, a, 0.07, 620, 0.08, 0.5, 'tri'); }, 0.5));

// UI
def('ui_hover', 2, mono(0.08, (S, a) => { S.burst(a, { dur: 0.02, tau: 0.0025, type: 'bp', f: 4200, q: 1.5, gain: 1 }); S.tone(a, { f0: 2350, tau: 0.012, gain: 0.25 }); }, 0.35));
def('ui_confirm', 1, mono(0.5, (S, a) => { S.tone(a, { f0: 130, f1: 62, glide: 0.03, attack: 0.002, tau: 0.07, gain: 1 }); click(S, a, 0, 3000, 0.7); blip(S, a, 0.01, 880, 0.04, 0.22, 'tri'); blip(S, a, 0.06, 1320, 0.09, 0.2, 'tri'); }, 0.6));
def('ui_back', 1, mono(0.35, (S, a) => { click(S, a, 0, 2400, 0.5); blip(S, a, 0, 740, 0.04, 0.25, 'tri'); blip(S, a, 0.05, 494, 0.08, 0.25, 'tri'); }, 0.5));
def('ui_objective', 1, mono(1.2, (S, a) => { S.tone(a, { f0: 587, at: 0, attack: 0.01, tau: 0.4, gain: 0.5, shape: 'tri' }); S.tone(a, { f0: 880, at: 0.14, attack: 0.01, tau: 0.5, gain: 0.45, shape: 'tri' }); S.tone(a, { f0: 73, at: 0, attack: 0.01, tau: 0.3, gain: 0.6 }); }, 0.5));
def('ui_objective_done', 1, mono(1.6, (S, a) => { [587, 740, 880, 1175].forEach((f, i) => S.tone(a, { f0: f, at: i * 0.09, attack: 0.008, tau: 0.6, gain: 0.35, shape: 'tri' })); S.tone(a, { f0: 73, attack: 0.01, tau: 0.5, gain: 0.7 }); }, 0.55));
def('ui_fail', 1, mono(1.6, (S, a) => { S.tone(a, { f0: 220, f1: 196, glide: 0.4, attack: 0.01, tau: 0.6, gain: 0.4, shape: 'saw' }); S.filter(a, 'lp', 900); S.tone(a, { f0: 55, attack: 0.01, tau: 0.8, gain: 0.8 }); }, 0.55));
def('hitmarker', 3, mono(0.08, (S, a) => { S.burst(a, { dur: 0.02, tau: 0.002, type: 'bp', f: 3200, q: 1.2, gain: 1 }); S.tone(a, { f0: 1650 * S.rand(0.97, 1.03), tau: 0.01, gain: 0.35 }); }, 0.6));
def('hitmarker_head', 2, mono(0.25, (S, a) => { S.burst(a, { dur: 0.02, tau: 0.002, type: 'hp', f: 3500, gain: 1 }); S.ring(a, [3150, 5040, 7300], { tau: 0.06, gain: 0.8 }); }, 0.7));
def('kill_confirm', 2, mono(0.25, (S, a) => { S.tone(a, { f0: 140, f1: 80, glide: 0.02, attack: 0.002, tau: 0.05, gain: 1 }); S.burst(a, { dur: 0.03, tau: 0.004, type: 'bp', f: 2200, gain: 0.5 }); }, 0.6));

// radio
def('radio_chirp_in', 2, mono(0.3, (S, a) => { S.burst(a, { dur: 0.08, attack: 0.001, tau: 0.03, type: 'bp', f: 2200, q: 0.8, gain: 0.8 }); blip(S, a, 0.06, 1240, 0.05, 0.45, 'square'); blip(S, a, 0.12, 1650, 0.06, 0.45, 'square'); S.filter(a, 'bp', 1800, 0.6); }, 0.6));
def('radio_chirp_out', 2, mono(0.35, (S, a) => { blip(S, a, 0, 1650, 0.05, 0.4, 'square'); S.burst(a, { at: 0.05, dur: 0.22, attack: 0.002, tau: 0.07, type: 'bp', f: 2600, q: 0.7, gain: 1 }); S.filter(a, 'bp', 1900, 0.6); }, 0.55));
def('radio_static', 3, mono(0.5, (S, a) => { const l = S.buf(0.45); S.white(l); S.filter(l, 'bp', 2400, 0.6); for (let i = 0; i < l.length; i += 256) { const g = S.r() < 0.3 ? 0.2 : 1; for (let k = 0; k < 256 && i + k < l.length; k++) l[i + k] *= g; } S.bell(l, 0, 0.45, 0.15); S.mix(a, l, 1); S.grains(a, { dur: 0.4, count: 30, tau: 0.001, f: 3000, gain: 0.6 }); }, 0.5));

// weather / ambience one-shots
def('thunder', 2, (S, v) => {
  const ch = [0, 1].map(() => {
    const a = S.buf(7);
    if (v === 0) S.burst(a, { dur: 0.4, attack: 0.002, tau: 0.08, type: 'hp', f: 600, gain: 0.9 });
    const rum = S.buf(6.8); S.brown(rum); S.filter(rum, 'lp', 380, 0.6, 120, 2.5);
    const env = new Float32Array(rum.length);
    let t = 0;
    while (t < 5.5) { const s = Math.floor(t * S.sr), g = S.rand(0.4, 1) * Math.exp(-t / 2.5), d = S.rand(0.3, 1.2) * S.sr; for (let k = 0; k < d && s + k < env.length; k++) env[s + k] = Math.max(env[s + k], g * Math.sin(Math.PI * k / d)); t += S.rand(0.25, 0.9); }
    for (let i = 0; i < rum.length; i++) rum[i] *= env[i];
    S.mix(a, rum, 2.4, v === 0 ? 0.04 : 0.2);
    S.softclip(a, 1.4);
    return a;
  });
  let m = 0; for (const c of ch) for (let i = 0; i < c.length; i++) m = Math.max(m, Math.abs(c[i]));
  for (const c of ch) { for (let i = 0; i < c.length; i++) c[i] *= 0.9 / m; S.fade(c, 0.001, 1); }
  return ch;
});
def('amb_lap', 4, mono(1.6, (S, a) => { const l = S.buf(1.5); S.brown(l); S.filter(l, 'bp', S.rand(350, 650), 1.2, S.rand(200, 300)); S.bell(l, 0, S.rand(0.8, 1.4), S.rand(0.2, 0.4)); S.mix(a, l, 3); S.grains(a, { at: 0.1, dur: 0.8, count: 25, tau: 0.002, f: 1800, gain: 0.25 }); }, 0.7), 0.5);
def('amb_creak', 3, mono(1.2, (S, a) => {
  const dur = S.rand(0.5, 1.0); let t = 0; const f0 = S.rand(25, 60), f1 = f0 * S.rand(0.6, 1.8);
  while (t < dur) { const f = f0 + (f1 - f0) * t / dur; S.burst(a, { at: t, dur: 0.02, attack: 0.0003, tau: 0.002, type: 'bp', f: S.rand(700, 1300), q: 4, gain: Math.sin(Math.PI * t / dur) }); t += 1 / f; }
}, 0.5));
def('amb_clink', 4, mono(1.2, (S, a) => { const b = S.rand(0.8, 1.3); S.ring(a, [910 * b, 2430 * b, 3720 * b], { tau: 0.3, gain: 1 }); if (S.r() < 0.5) S.ring(a, [910 * b, 2430 * b], { at: S.rand(0.15, 0.4), tau: 0.25, gain: 0.5 }); }, 0.5));
def('amb_horn', 2, mono(5.5, (S, a) => { const f = S.rand(88, 104); for (const [m, g] of [[1, 1], [1.5, 0.6], [2, 0.3]]) S.tone(a, { f0: f * m, attack: 0.35, hold: 3.2, tau: 0.6, gain: g, shape: 'saw' }); S.filter(a, 'lp', 700, 0.8); S.filter(a, 'lp', 900, 0.7); }, 0.8), 0.5);
def('amb_gull', 3, mono(0.8, (S, a) => { for (let i = 0; i < 3; i++) S.tone(a, { f0: 2400, f1: 1500, glide: 0.08, at: i * 0.18, attack: 0.02, hold: 0.06, tau: 0.04, gain: 0.5, shape: 'tri', end: 0.2 }); S.filter(a, 'bp', 1900, 1); }, 0.5));
def('amb_cricket', 3, mono(1.0, (S, a) => { const f = S.rand(4200, 4800); for (let i = 0; i < 3; i++) for (let k = 0; k < 4; k++) blip(S, a, i * 0.28 + k * 0.03, f, 0.012, 0.6); }, 0.4));
def('amb_dog', 2, mono(1.4, (S, a) => { for (let i = 0; i < 2 + Math.floor(S.r() * 2); i++) { const at = i * S.rand(0.3, 0.45); S.tone(a, { f0: S.rand(500, 650), f1: 380, glide: 0.04, at, attack: 0.005, hold: 0.06, tau: 0.04, gain: 0.7, shape: 'saw', end: 0.18 }); } S.filter(a, 'bp', 900, 1.3); S.filter(a, 'lp', 1400); }, 0.55), 0.5);
def('amb_siren', 2, (S, v) => {
  const a = S.buf(9); let ph = 0;
  for (let i = 0; i < a.length; i++) {
    const t = i / S.sr;
    const f = v === 0 ? 760 + 300 * Math.sin(TAU * t / 4.2 - Math.PI / 2) : (Math.floor(t / 0.6) % 2 ? 950 : 740);
    ph += f / S.sr; ph -= Math.floor(ph);
    a[i] = (Math.sin(TAU * ph) + 0.3 * Math.sin(2 * TAU * ph)) * Math.min(1, t / 1.5, (9 - t) / 2);
  }
  S.filter(a, 'lp', 1600); S.normalize(a, 0.7); return [a];
});
def('amb_carpass', 3, mono(5, (S, a) => { const l = S.buf(4.8); S.pink(l); S.filter(l, 'bp', 400, 0.6, 250); S.filter(l, 'lp', 1500); S.bell(l, 0, 4.8, S.rand(0.4, 0.6)); S.mix(a, l, 2); const h = S.buf(4.8); S.white(h); S.filter(h, 'bp', 2500, 0.8); S.bell(h, 1.2, 2.6, 0.5); S.mix(a, h, 0.4); }, 0.7), 0.5);
def('amb_gunfire_far', 3, (S) => gunshot(S, S.pick(['rifle', 'lmg', 'rifle']), 'far', false), 0.5);
def('amb_metal_knock', 3, mono(1.2, (S, a) => { clunk(S, a, 0, S.rand(80, 140), 1); S.ring(a, [S.rand(200, 400), S.rand(700, 1100), S.rand(1500, 2200)], { tau: 0.35, gain: 0.5 }); }, 0.6), 0.5);
def('amb_steam', 2, mono(2.4, (S, a) => { const l = S.buf(2.2); S.white(l); S.filter(l, 'hp', 2500); S.filter(l, 'lp', 7000); S.bell(l, 0, 2.2, 0.15); S.mix(a, l, 1); }, 0.45), 0.5);
def('amb_pa', 1, mono(2.2, (S, a) => { [[784, 0], [659, 0.32], [523, 0.64]].forEach(([f, t]) => S.tone(a, { f0: f, at: t, attack: 0.01, hold: 0.22, tau: 0.25, gain: 0.5, shape: 'tri' })); S.filter(a, 'bp', 1200, 0.7); }, 0.45));
def('amb_ice', 2, mono(1.5, (S, a) => { S.burst(a, { dur: 0.1, tau: 0.02, type: 'bp', f: 1800, gain: 1 }); S.ring(a, [S.rand(400, 700), S.rand(1200, 1600)], { tau: 0.4, gain: 0.3 }); S.grains(a, { at: 0.05, dur: 0.8, count: 30, tau: 0.002, f: 2500, decay: 0.3, gain: 0.4 }); }, 0.5), 0.5);
def('amb_heli', 1, mono(6, (S, a) => { const l = S.buf(6); S.brown(l); S.filter(l, 'lp', 300); for (let i = 0; i < l.length; i++) { const t = i / S.sr; l[i] *= (0.55 + 0.45 * Math.pow(Math.max(0, Math.sin(TAU * 11 * t)), 6)) * Math.sin(Math.PI * t / 6); } S.mix(a, l, 2); }, 0.7), 0.5);

// music one-shots (drums)
def('mus_kick', 1, mono(0.5, (S, a) => { S.tone(a, { f0: 140, f1: 44, glide: 0.03, attack: 0.001, tau: 0.16, gain: 1 }); S.burst(a, { dur: 0.02, tau: 0.003, type: 'bp', f: 2500, gain: 0.25 }); S.softclip(a, 2); }, 0.9), 0.5);
def('mus_taiko', 2, mono(1.4, (S, a) => { S.tone(a, { f0: 110, f1: 62, glide: 0.05, attack: 0.002, tau: 0.32, gain: 1 }); S.burst(a, { dur: 0.6, attack: 0.001, tau: 0.08, type: 'lp', f: 900, to: 200, sweepTau: 0.08, gain: 1.4 }); S.burst(a, { dur: 0.03, tau: 0.004, type: 'bp', f: 1800, gain: 0.4 }); S.softclip(a, 1.6); }, 0.9), 0.5);
def('mus_tom', 2, mono(0.8, (S, a) => { S.tone(a, { f0: 200, f1: 120, glide: 0.04, attack: 0.002, tau: 0.18, gain: 1 }); S.burst(a, { dur: 0.3, tau: 0.04, type: 'lp', f: 1200, gain: 0.7 }); S.softclip(a, 1.4); }, 0.8), 0.5);
def('mus_snare', 2, mono(0.5, (S, a) => { S.burst(a, { dur: 0.45, attack: 0.001, tau: 0.09, type: 'bp', f: 2200, q: 0.5, gain: 1.4 }); S.tone(a, { f0: 230, f1: 180, glide: 0.02, tau: 0.05, gain: 0.6 }); S.filter(a, 'hp', 160); }, 0.75));
def('mus_hat', 3, mono(0.12, (S, a) => { S.burst(a, { dur: 0.1, attack: 0.0005, tau: 0.018, type: 'hp', f: 7000, gain: 1 }); }, 0.5));
def('mus_shaker', 2, mono(0.15, (S, a) => { S.burst(a, { dur: 0.12, attack: 0.02, tau: 0.03, type: 'bp', f: 6000, q: 0.8, gain: 1 }); }, 0.45));
def('mus_boom', 1, (S) => {
  const ch = [0, 1].map(() => { const a = S.buf(5); S.tone(a, { f0: 90, f1: 30, glide: 0.2, attack: 0.003, tau: 1.1, gain: 1 }); S.burst(a, { dur: 4.5, attack: 0.002, tau: 0.9, type: 'lp', f: 2400, q: 0.6, to: 150, sweepTau: 0.4, gain: 1.2, color: 'pink' }); S.softclip(a, 1.6); return a; });
  let m = 0; for (const c of ch) for (let i = 0; i < c.length; i++) m = Math.max(m, Math.abs(c[i]));
  for (const c of ch) { for (let i = 0; i < c.length; i++) c[i] *= 0.9 / m; S.fade(c, 0.001, 0.8); }
  return ch;
});

// loops (ambience beds)
const loop = (dur, fn) => (S) => [0, 1].map(() => { const a = S.buf(dur + 0.5); fn(S, a); S.normalize(a, 0.8); return S.loopify(a, 0.5); });
def('loop_pink', 1, loop(8, (S, a) => S.pink(a)), 0.5);
def('loop_brown', 1, loop(8, (S, a) => S.brown(a)), 0.5);
def('loop_rain', 1, loop(6, (S, a) => {
  S.pink(a, 0.5); S.filter(a, 'hp', 900); S.filter(a, 'lp', 9000);
  S.grains(a, { dur: 6.2, count: 2600, tau: 0.0006, f: 4200, q: 0.5, gain: 0.9, minGain: 0.05 });
  S.grains(a, { dur: 6.2, count: 400, tau: 0.002, f: 1600, q: 1, gain: 0.6, minGain: 0.1 });
}));
def('loop_hiss', 1, loop(3, (S, a) => { S.white(a); S.filter(a, 'bp', 2400, 0.6); }), 0.5);



for (const n of ['debris', 'heartbeat', 'thunder', 'amb_creak', 'amb_siren', 'mus_boom', 'loop_rain']) RECIPES[n].rate = 0.5;

/** Render a recipe. Returns array of channels (Float32Array) or null for unknown names. */
export function renderSound(name, variant, sr) {
  const r = RECIPES[name];
  if (!r) return null;
  const v = ((variant | 0) % r.variants + r.variants) % r.variants;
  const S = createSynth(sr, hashStr(name) + v * 7919);
  return r.gen(S, v);
}

/** Preferred render rate multiplier (0.5 = half rate for bass-heavy / long sounds, saves memory). */
export function recipeRate(name) { return RECIPES[name]?.rate || 1; }
