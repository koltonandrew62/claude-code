// Polyphonic synth for the Studio keys. One Synth per AudioContext (live and
// offline renders use the same class, so a bounce sounds like what you played).
//
//   voices → synth.input → dry ───────────────┐
//                        → chorus (2 modulated delays, L/R) → out
//                        → reverb send → convolver ─┘
// Pitch bend and the mod wheel are applied per voice as k-rate detune moves (a-rate
// modulation inputs would force per-sample filter maths); the vibrato/tremolo LFO is
// only patched into voices while the mod wheel is up.

export const PRESETS = [
  { name: 'Keys', cat: 'Keys', osc: [{ w: 'sine' }, { w: 'triangle', r: 2, g: 0.18 }, { w: 'sine', r: 7, g: 0.22, dec: 0.12 }, { w: 'sine', r: 14, g: 0.06, dec: 0.05 }],
    filter: { f: 4200, q: 0.5, env: 1800, kt: 0.4, d: 0.6, s: 0.3 }, amp: { a: 0.004, d: 2.2, s: 0.22, r: 0.45 }, chorus: 0.55, reverb: 0.22, mod: 'tremolo', gain: 0.55 },
  { name: 'Grand Piano', cat: 'Keys', osc: [{ w: 'piano' }, { w: 'piano', r: 1, det: 4, g: 0.6 }, { w: 'sine', r: 3.003, g: 0.08, dec: 0.4 }],
    filter: { f: 1800, q: 0.4, env: 5000, kt: 0.7, d: 0.9, s: 0.15, vel: 1 }, amp: { a: 0.002, d: 3.2, s: 0.0, r: 0.55 }, reverb: 0.28, mod: 'vibrato', gain: 0.32 },
  { name: 'Organ', cat: 'Keys', osc: [{ w: 'organ' }], filter: { f: 6000, q: 0.4, env: 0, kt: 0.2, d: 0.1, s: 1 },
    amp: { a: 0.006, d: 0.1, s: 1, r: 0.07 }, chorus: 0.75, reverb: 0.2, mod: 'vibrato', gain: 0.38 },
  { name: 'Warm Pad', cat: 'Pads', osc: [{ w: 'sawtooth', det: -12 }, { w: 'sawtooth', det: 12 }, { w: 'sawtooth', r: 0.5, g: 0.5 }, { w: 'triangle', r: 2, g: 0.25 }],
    filter: { f: 900, q: 0.8, env: 900, kt: 0.3, a: 0.9, d: 1.5, s: 0.6 }, amp: { a: 0.7, d: 1.2, s: 0.85, r: 1.6 }, chorus: 0.8, reverb: 0.55, mod: 'filter', gain: 0.26 },
  { name: 'Strings', cat: 'Pads', osc: [{ w: 'sawtooth', det: -8 }, { w: 'sawtooth', det: 7 }, { w: 'sawtooth', r: 2, det: 3, g: 0.35 }],
    filter: { f: 2600, q: 0.6, env: 800, kt: 0.5, a: 0.4, d: 1, s: 0.8 }, amp: { a: 0.28, d: 0.6, s: 0.9, r: 0.9 }, chorus: 0.7, reverb: 0.45, mod: 'vibrato', gain: 0.28 },
  { name: 'Pluck', cat: 'Synth', osc: [{ w: 'sawtooth' }, { w: 'square', r: 1, det: 6, g: 0.5 }],
    filter: { f: 350, q: 2, env: 5200, kt: 0.5, d: 0.17, s: 0, vel: 0.8 }, amp: { a: 0.002, d: 0.38, s: 0, r: 0.25 }, reverb: 0.32, chorus: 0.3, mod: 'filter', gain: 0.34 },
  { name: 'House Bass', cat: 'Bass', osc: [{ w: 'sawtooth', r: 0.5 }, { w: 'square', r: 0.5, det: 5, g: 0.6 }, { w: 'sine', r: 0.25, g: 0.6 }],
    filter: { f: 260, q: 4, env: 1600, kt: 0.3, d: 0.16, s: 0.15, vel: 0.6 }, amp: { a: 0.003, d: 0.5, s: 0.7, r: 0.07 }, mod: 'filter', gain: 0.3 },
  { name: 'Sub Bass', cat: 'Bass', osc: [{ w: 'sine', r: 0.5 }, { w: 'triangle', r: 0.5, g: 0.25 }],
    filter: { f: 900, q: 0.5, env: 0, kt: 0, d: 0.1, s: 1 }, amp: { a: 0.006, d: 0.3, s: 0.95, r: 0.09 }, mod: 'vibrato', gain: 0.4 },
  { name: 'Reese Bass', cat: 'Bass', osc: [{ w: 'sawtooth', r: 0.5, det: -14 }, { w: 'sawtooth', r: 0.5, det: 14 }, { w: 'sine', r: 0.25, g: 0.5 }],
    filter: { f: 600, q: 1.5, env: 400, kt: 0.2, d: 0.5, s: 0.6 }, amp: { a: 0.01, d: 0.4, s: 0.9, r: 0.12 }, chorus: 0.2, mod: 'filter', gain: 0.32 },
  { name: 'Acid 303', cat: 'Bass', osc: [{ w: 'sawtooth', r: 0.5 }],
    filter: { f: 220, q: 16, env: 3600, kt: 0.4, d: 0.22, s: 0.05, vel: 1.2 }, amp: { a: 0.002, d: 0.3, s: 0.8, r: 0.05 }, mod: 'filter', gain: 0.4 },
  { name: 'Lead', cat: 'Synth', osc: [{ w: 'sawtooth', det: -7 }, { w: 'sawtooth', det: 7 }, { w: 'square', r: 2, g: 0.2 }],
    filter: { f: 2200, q: 1.5, env: 2600, kt: 0.5, d: 0.3, s: 0.5 }, amp: { a: 0.005, d: 0.3, s: 0.85, r: 0.25 }, reverb: 0.25, chorus: 0.3, mod: 'vibrato', gain: 0.28 },
  { name: 'Supersaw', cat: 'Synth', osc: [{ w: 'sawtooth', det: -24 }, { w: 'sawtooth', det: -10 }, { w: 'sawtooth' }, { w: 'sawtooth', det: 10 }, { w: 'sawtooth', det: 24 }, { w: 'sawtooth', r: 0.5, g: 0.4 }],
    filter: { f: 3000, q: 0.7, env: 2500, kt: 0.4, d: 0.5, s: 0.6 }, amp: { a: 0.01, d: 0.4, s: 0.85, r: 0.4 }, reverb: 0.35, chorus: 0.4, mod: 'filter', gain: 0.18 },
  { name: 'Chord Stab', cat: 'Synth', chord: [0, 3, 7, 10], osc: [{ w: 'sawtooth', det: -9 }, { w: 'sawtooth', det: 9 }, { w: 'square', r: 0.5, g: 0.3 }],
    filter: { f: 500, q: 2.5, env: 4200, kt: 0.3, d: 0.2, s: 0.05, vel: 0.7 }, amp: { a: 0.002, d: 0.32, s: 0, r: 0.2 }, reverb: 0.4, chorus: 0.35, mod: 'filter', gain: 0.18 },
  { name: 'Major Stab', cat: 'Synth', chord: [0, 4, 7, 11], osc: [{ w: 'organ' }, { w: 'sawtooth', det: 8, g: 0.5 }],
    filter: { f: 700, q: 1.5, env: 3500, kt: 0.3, d: 0.25, s: 0.1 }, amp: { a: 0.002, d: 0.4, s: 0, r: 0.25 }, reverb: 0.45, chorus: 0.5, mod: 'filter', gain: 0.2 },
  { name: 'Bell', cat: 'Keys', osc: [{ w: 'sine' }, { w: 'sine', r: 3.5, g: 0.4, dec: 0.6 }, { w: 'sine', r: 7.1, g: 0.15, dec: 0.25 }],
    filter: { f: 8000, q: 0.3, env: 0, kt: 0, d: 0.1, s: 1 }, amp: { a: 0.002, d: 2.5, s: 0, r: 1.2 }, reverb: 0.45, chorus: 0.2, mod: 'vibrato', gain: 0.4 },
];

export const presetIndex = name => Math.max(0, PRESETS.findIndex(p => p.name === name));

const MAX_VOICES = 16;
const VOICE_GAIN = 0.5; // headroom: a 3-note chord at full velocity peaks around -6 dBFS
const waveCache = new WeakMap();

/** Custom periodic waves (harmonic amplitude tables) for piano and organ timbres. */
function periodic(ctx, kind) {
  let m = waveCache.get(ctx);
  if (!m) { m = {}; waveCache.set(ctx, m); }
  if (!m[kind]) {
    const n = 32, re = new Float32Array(n), im = new Float32Array(n);
    if (kind === 'piano') for (let k = 1; k < n; k++) im[k] = Math.pow(k, -1.45) * (k % 7 === 0 ? 0.3 : 1);
    else { // organ drawbars 8' 4' 2 2/3' 2' 1 3/5' 1'  (+ 16' via r: 0.5 elsewhere)
      const bars = { 1: 1, 2: 0.75, 3: 0.55, 4: 0.45, 5: 0.15, 6: 0.3, 8: 0.25 };
      for (const k in bars) im[k] = bars[k];
    }
    m[kind] = ctx.createPeriodicWave(re, im);
  }
  return m[kind];
}

/** Stereo reverb impulse: exponentially decaying noise, slightly different per side. */
function impulse(ctx, seconds = 2.4) {
  const n = Math.round(ctx.sampleRate * seconds), b = ctx.createBuffer(2, n, ctx.sampleRate);
  let seed = 9001;
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c);
    for (let i = 0; i < n; i++) {
      seed = (seed * 16807) % 2147483647;
      const t = i / n;
      d[i] = (seed / 1073741823.5 - 1) * Math.pow(1 - t, 3.2) * (i < 200 ? i / 200 : 1);
    }
  }
  return b;
}

export class Synth {
  constructor(ctx, out) {
    this.ctx = ctx;
    this.input = ctx.createGain();
    this.out = ctx.createGain();
    this.dry = ctx.createGain();
    this.input.connect(this.dry).connect(this.out);
    // chorus: two short delays swept by slow LFOs, panned apart
    this.chorusSend = ctx.createGain(); this.chorusSend.gain.value = 0;
    this.input.connect(this.chorusSend);
    const merger = ctx.createChannelMerger(2);
    [[0.011, 0.31, 0], [0.017, 0.43, 1]].forEach(([base, rate, side]) => {
      const d = ctx.createDelay(0.05); d.delayTime.value = base;
      const lfo = ctx.createOscillator(); lfo.frequency.value = rate;
      const depth = ctx.createGain(); depth.gain.value = 0.0028;
      lfo.connect(depth).connect(d.delayTime); lfo.start();
      this.chorusSend.connect(d).connect(merger, 0, side);
    });
    merger.connect(this.out);
    // reverb
    this.reverbSend = ctx.createGain(); this.reverbSend.gain.value = 0;
    this.conv = ctx.createConvolver(); this.conv.buffer = impulse(ctx);
    const rvRet = ctx.createGain(); rvRet.gain.value = 0.55;
    this.input.connect(this.reverbSend).connect(this.conv).connect(rvRet).connect(this.out);
    this.bend = 0;  // cents
    this.cutoffMod = 0; // cents
    this.vib = ctx.createOscillator(); this.vib.frequency.value = 5.6; this.vib.start();
    this.vibDepth = ctx.createGain(); this.vibDepth.gain.value = 0;
    this.vib.connect(this.vibDepth);
    this.trem = ctx.createGain(); this.trem.gain.value = 0;  // tremolo depth feeds voice amp gain
    this.vib.connect(this.trem);
    this.out.connect(out);

    this.voices = [];           // active voices, oldest first
    this.held = new Map();      // live key -> voices
    this.sustained = new Set(); // keys released while the pedal is down
    this.sustain = false;
    this.mod = 0;
    this.params = { cutoff: 0, attack: 0, release: 0, reverb: null, chorus: null, octave: 0 };
    this.setPreset(PRESETS[0]);
  }

  setPreset(p) {
    this.preset = typeof p === 'string' ? PRESETS[presetIndex(p)] : p;
    this._applySends();
    this.setMod(this.mod);
  }

  /** User macro tweaks on top of the preset: cutoff/attack/release −1..1, reverb/chorus 0..1|null. */
  setParams(patch) { Object.assign(this.params, patch); this._applySends(); }

  _applySends() {
    const p = this.preset, t = this.ctx.currentTime;
    this.reverbSend.gain.setTargetAtTime(this.params.reverb ?? p.reverb ?? 0, t, 0.02);
    this.chorusSend.gain.setTargetAtTime((this.params.chorus ?? p.chorus ?? 0) * 0.8, t, 0.02);
  }

  /** Pitch bend −1..1 → ±2 semitones. */
  setBend(v, t = this.ctx.currentTime) {
    this.bend = v * 200;
    for (const vc of this.voices) vc.oscs.forEach((o, i) => o.detune.setTargetAtTime(vc.det[i] + this.bend, t, 0.005));
  }

  /** Mod wheel 0..1: vibrato, tremolo or filter opening depending on the preset. */
  setMod(v, t = this.ctx.currentTime) {
    this.mod = v;
    const kind = this.preset.mod;
    this.vibDepth.gain.setTargetAtTime(kind === 'vibrato' ? v * 28 : 0, t, 0.02);
    this.trem.gain.setTargetAtTime(kind === 'tremolo' ? v * 0.45 : 0, t, 0.02);
    this.cutoffMod = kind === 'filter' ? v * 3600 : 0;
    for (const vc of this.voices) { vc.filter.detune.setTargetAtTime(this.cutoffMod, t, 0.02); this._patchLfo(vc); }
  }

  /** Connect the LFO to a voice only while it is needed. */
  _patchLfo(vc) {
    const want = this.mod > 0.01 && (this.preset.mod === 'vibrato' || this.preset.mod === 'tremolo');
    if (want === !!vc.lfo) return;
    vc.lfo = want;
    if (want) { this.trem.connect(vc.vca.gain); vc.oscs.forEach(o => this.vibDepth.connect(o.detune)); }
    else this._unpatch(vc);
  }
  _unpatch(vc) {
    try { this.trem.disconnect(vc.vca.gain); } catch (e) { }
    for (const o of vc.oscs) try { this.vibDepth.disconnect(o.detune); } catch (e) { }
  }

  // ------------------------------------------------------------ voices

  _voice(note, vel, t) {
    const ctx = this.ctx, p = this.preset, P = this.params;
    // Offline renders schedule everything up front, so drop voices that have ended by t
    // before counting; then steal the oldest still-sounding voice.
    this.voices = this.voices.filter(x => x.end > t);
    while (this.voices.length >= MAX_VOICES) this._kill(this.voices.shift(), t);
    const f0 = 440 * Math.pow(2, (note - 69) / 12);
    const fl = p.filter, am = p.amp;
    const atk = am.a * Math.pow(4, P.attack), rel = am.r * Math.pow(4, P.release);
    const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.Q.value = fl.q;
    // Block-rate envelope: per-sample coefficient updates are the costliest part of a voice.
    try { filter.frequency.automationRate = 'k-rate'; filter.detune.automationRate = 'k-rate'; } catch (e) { /* older engines */ }
    const base = Math.min(18000, fl.f * Math.pow(2, P.cutoff * 2.5) * Math.pow(f0 / 261.6, fl.kt || 0));
    const peak = Math.min(18000, base + fl.env * (1 + (vel - 0.7) * (fl.vel || 0.3)));
    filter.frequency.setValueAtTime(base, t);
    if (fl.env) {
      filter.frequency.linearRampToValueAtTime(peak, t + (fl.a || 0.003));
      filter.frequency.setTargetAtTime(base + (peak - base) * fl.s, t + (fl.a || 0.003), fl.d / 3);
    }
    filter.detune.value = this.cutoffMod;
    const amp = ctx.createGain();
    const lvl = p.gain * VOICE_GAIN * (0.25 + 0.75 * vel);
    amp.gain.setValueAtTime(0, t);
    amp.gain.linearRampToValueAtTime(lvl, t + atk);
    amp.gain.setTargetAtTime(lvl * am.s, t + atk, am.d / 3);
    const vca = ctx.createGain(); vca.gain.value = 1;
    filter.connect(amp).connect(vca).connect(this.input);
    const oscs = [], det = [];
    for (const o of p.osc) {
      const osc = ctx.createOscillator();
      if (o.w === 'piano' || o.w === 'organ') osc.setPeriodicWave(periodic(ctx, o.w)); else osc.type = o.w;
      osc.frequency.value = f0 * (o.r || 1);
      det.push(o.det || 0);
      osc.detune.value = (o.det || 0) + this.bend;
      const g = ctx.createGain(), gl = o.g ?? 1;
      if (o.dec) { g.gain.setValueAtTime(gl, t); g.gain.setTargetAtTime(0, t, o.dec / 3); } else g.gain.value = gl;
      osc.connect(g).connect(filter);
      osc.start(t);
      oscs.push(osc);
    }
    const v = { note, t, amp, filter, vca, oscs, det, rel, end: Infinity, lfo: false };
    oscs[0].onended = () => this._disconnect(v);
    this._patchLfo(v);
    this.voices.push(v);
    return v;
  }

  _release(v, t) {
    if (v.end !== Infinity) return;
    const g = v.amp.gain;
    if (g.cancelAndHoldAtTime) g.cancelAndHoldAtTime(t); else g.cancelScheduledValues(t);
    g.setTargetAtTime(0, t, v.rel / 4);
    v.end = t + v.rel * 1.6 + 0.05;
    for (const o of v.oscs) o.stop(v.end);
  }

  _kill(v, t) { // voice stealing: very short fade so it does not click
    const g = v.amp.gain;
    if (g.cancelAndHoldAtTime) g.cancelAndHoldAtTime(t); else g.cancelScheduledValues(t);
    g.setTargetAtTime(0, t, 0.004);
    v.end = t + 0.03;
    for (const o of v.oscs) { try { o.stop(v.end); } catch (e) { /* already stopped */ } }
  }

  _disconnect(v) {
    const i = this.voices.indexOf(v);
    if (i >= 0) this.voices.splice(i, 1);
    if (v.lfo) this._unpatch(v);
    v.vca.disconnect();
  }

  _notes(note) { return (this.preset.chord || [0]).map(i => note + i); }

  /** Scheduled note (sequencer / offline render). */
  playNote(note, vel, t, dur) {
    for (const n of this._notes(note)) this._release(this._voice(n, vel, t), t + Math.max(0.02, dur));
  }

  // live playing (MIDI, on-screen and computer keys); params.octave shifts live keys only
  noteOn(note, vel = 0.8) {
    const t = this.ctx.currentTime;
    if (this.held.has(note)) this.held.get(note).forEach(v => this._release(v, t));
    this.sustained.delete(note);
    this.held.set(note, this._notes(note + this.params.octave * 12).map(n => this._voice(n, vel, t)));
  }

  noteOff(note) {
    if (!this.held.has(note)) return;
    if (this.sustain) { this.sustained.add(note); return; }
    const t = this.ctx.currentTime;
    this.held.get(note).forEach(v => this._release(v, t));
    this.held.delete(note);
  }

  setSustain(on) {
    this.sustain = on;
    if (on) return;
    for (const n of this.sustained) {
      const vs = this.held.get(n);
      if (vs) { vs.forEach(v => this._release(v, this.ctx.currentTime)); this.held.delete(n); }
    }
    this.sustained.clear();
  }

  allNotesOff() {
    const t = this.ctx.currentTime;
    this.sustained.clear(); this.sustain = false;
    for (const vs of this.held.values()) vs.forEach(v => this._release(v, t));
    this.held.clear();
  }

  /** Stop every voice now (transport stop / panic). */
  panic() { const t = this.ctx.currentTime; this.held.clear(); this.sustained.clear(); [...this.voices].forEach(v => this._kill(v, t)); }
}
