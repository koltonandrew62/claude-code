// Sound Color FX: one effect type shared by all four channels, each channel's
// COLOR knob (-1..1) drives it. The knob at centre is a true bypass: the dry path
// is exactly unity and every wet path is exactly silent.
//
// Per channel:   colorIn ─ dry ──────────────────────────→ colorOut
//                colorIn ─ send → [type processor] → ret ─→ colorOut
//
// Insert types (filter, crush, pitch) crossfade dry → wet in the first few percent
// of the knob travel. Send types (dub echo, space, noise) keep the dry at unity
// and only add; their tails ring out after the knob returns to centre.
//
// This module also exports the small DSP building blocks the Beat FX and the
// sampler reuse (pitch shifter, crusher, reverb IR, noise, curves).

import { clamp } from '../core/util.js';

// ----------------------------------------------------------------- shared DSP

/**
 * Move an AudioParam smoothly to v. setTargetAtTime only approaches its target, so
 * when `exact` is set the param is pinned to v once the glide has settled; this is
 * what makes "knob at centre" bit-transparent.
 */
export function glide(param, v, ctx, tau = 0.012, exact = false) {
  const t = ctx.currentTime;
  param.cancelScheduledValues(t);
  param.setTargetAtTime(v, t, tau);
  if (exact) param.setValueAtTime(v, t + tau * 9);
}

/**
 * Extra delay Chromium gives a DelayNode that is part of a cycle (one render quantum).
 * Feedback loops subtract it from their delayTime so repeats stay on the beat.
 */
export const cycleLatency = ctx => 128 / ctx.sampleRate;

const noiseCache = new WeakMap();
/** 2 s of stereo white noise (cached per context). */
export function noiseBuffer(ctx) {
  let b = noiseCache.get(ctx);
  if (!b) {
    b = ctx.createBuffer(2, ctx.sampleRate * 2, ctx.sampleRate);
    for (let c = 0; c < 2; c++) { const d = b.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
    noiseCache.set(ctx, b);
  }
  return b;
}

/**
 * Stereo reverb impulse: exponentially decaying noise whose high end dies faster
 * than its body (a one-pole lowpass that closes over time), with a soft onset and
 * a few early reflections. `seconds` is the RT60-ish length, `bright` 0..1.
 */
export function reverbIR(ctx, seconds = 3, { bright = 0.5, predelay = 0.012 } = {}) {
  const sr = ctx.sampleRate, n = Math.round(sr * (seconds + predelay)), pre = Math.round(sr * predelay);
  const b = ctx.createBuffer(2, n, sr);
  const fall = Math.exp(-Math.log(1000) / (seconds * sr));  // per-sample decay: -60 dB at `seconds`
  const damp0 = 0.08 + 0.85 * bright, dampStep = (0.6 + 0.3 * bright) / (seconds * sr), onsetN = 0.008 * sr;
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c);
    let lp = 0, env = 1;
    for (let i = pre, j = 0; i < n; i++, j++) {
      const damp = clamp(damp0 - j * dampStep, 0.03, 0.95);
      lp += damp * ((Math.random() * 2 - 1) - lp);
      d[i] = lp * env * (j < onsetN ? j / onsetN : 1);
      env *= fall;
    }
    // sparse early reflections, different per side for width
    for (let r = 0; r < 6; r++) {
      const at = pre + Math.round(sr * (0.007 + r * 0.011 + Math.random() * 0.006));
      if (at < n) d[at] += (Math.random() < 0.5 ? -1 : 1) * 0.5 * Math.pow(0.75, r);
    }
    // normalise energy so different lengths sit at similar loudness
    let e = 0; for (let i = 0; i < n; i++) e += d[i] * d[i];
    const g = 0.35 / Math.sqrt(e / sr * 2 + 1e-9);
    for (let i = 0; i < n; i++) d[i] *= g;
  }
  return b;
}

/**
 * tanh soft-clip curve for a WaveShaper. Unity gain for small signals (so it is safe
 * inside feedback loops); `drive` sets how early it bends. Input ±1 maps to ±tanh(drive)/drive.
 */
export function softClipCurve(drive = 1.5, n = 2048) {
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; c[i] = Math.tanh(drive * x) / drive; }
  return c;
}

/** Staircase curve that quantises to `bits` bits. */
function bitCurve(bits) {
  const n = 16384, q = Math.pow(2, bits - 1), c = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; c[i] = Math.round(x * q) / q; }
  return c;
}

/**
 * Delay-line pitch shifter: two taps whose delay times sweep in opposite saw ramps,
 * each faded by a Hann window, half a cycle apart (the windows sum to one). All four
 * control signals come from one looping 4-channel buffer, so they can never drift
 * apart. Latency ≈ 32 ms. setSemis() is smoothed; ±24 semitones.
 */
export class PitchShifter {
  constructor(ctx, { window = 0.06 } = {}) {
    this.ctx = ctx; this.W = window;
    const base = 0.002;
    this.latency = base + window / 2;
    this.input = ctx.createGain(); this.output = ctx.createGain();
    const L = ctx.sampleRate, drv = ctx.createBuffer(4, L, ctx.sampleRate);
    for (let i = 0; i < L; i++) {
      const a = i / L, b = (a + 0.5) % 1;
      drv.getChannelData(0)[i] = a - 0.5; drv.getChannelData(1)[i] = Math.sin(Math.PI * a) ** 2;
      drv.getChannelData(2)[i] = b - 0.5; drv.getChannelData(3)[i] = Math.sin(Math.PI * b) ** 2;
    }
    this.src = ctx.createBufferSource();
    this.src.buffer = drv; this.src.loop = true; this.src.playbackRate.value = 0;
    const split = ctx.createChannelSplitter(4);
    this.src.connect(split);
    this.dir = [];
    for (let k = 0; k < 2; k++) {
      const d = ctx.createDelay(0.2), w = ctx.createGain(), dir = ctx.createGain();
      d.delayTime.value = this.latency; w.gain.value = 0; dir.gain.value = window;
      split.connect(dir, k * 2).connect(d.delayTime);
      split.connect(w.gain, k * 2 + 1);
      this.input.connect(d).connect(w).connect(this.output);
      this.dir.push(dir);
    }
    this._sign = 1;
    this.src.start();
  }
  /** Pitch ratio r = 1 − d'(t): up-shifts sweep the delay down, down-shifts sweep it up. */
  setSemis(semis, tau = 0.02, at = this.ctx.currentTime) {
    const r = Math.pow(2, clamp(semis, -24, 24) / 12), sign = r >= 1 ? -1 : 1;
    if (sign !== this._sign) { this._sign = sign; this.dir.forEach(d => d.gain.setValueAtTime(sign * this.W, at)); }
    const p = Math.abs(r - 1) / this.W;
    this.src.playbackRate.cancelScheduledValues(at);
    this.src.playbackRate.setTargetAtTime(p, at, tau);
  }
  /** Glide the shift to `semis` over `seconds` (used by the PITCH beat FX build). */
  rampSemis(semis, seconds) {
    const t = this.ctx.currentTime, r = Math.pow(2, clamp(semis, -24, 24) / 12), sign = r >= 1 ? -1 : 1;
    if (sign !== this._sign) { this._sign = sign; this.dir.forEach(d => d.gain.setValueAtTime(sign * this.W, t)); }
    const pr = this.src.playbackRate;
    pr.cancelScheduledValues(t); pr.setValueAtTime(pr.value, t);
    pr.linearRampToValueAtTime(Math.abs(r - 1) / this.W, t + Math.max(0.01, seconds));
  }
  dispose() { try { this.src.stop(); } catch (e) { /* not started */ } this.input.disconnect(); this.output.disconnect(); }
}

/**
 * Sample-rate and bit-depth reduction without a worklet: multiply the signal by an
 * exact impulse train (one 1 every N samples, a looping N-sample buffer driving a
 * gain), then convolve with an N-sample box. That is precisely a sample-and-hold at
 * sr/N. A staircase WaveShaper then quantises the amplitude.
 */
export class Crusher {
  constructor(ctx) {
    this.ctx = ctx;
    this.input = ctx.createGain(); this.output = ctx.createGain();
    this.sampler = ctx.createGain(); this.sampler.gain.value = 0;
    this.hold = ctx.createConvolver(); this.hold.normalize = false;
    this.shaper = ctx.createWaveShaper();
    this.input.connect(this.sampler).connect(this.hold).connect(this.shaper).connect(this.output);
    this._n = 0; this._bits = 0; this._src = null;
    this.set(1, 16);
  }
  /** n: hold length in samples (1 = no rate reduction), bits: 2..16. */
  set(n, bits) {
    n = clamp(Math.round(n), 1, 64); bits = clamp(Math.round(bits), 2, 16);
    const ctx = this.ctx;
    if (n !== this._n) {
      this._n = n;
      const imp = ctx.createBuffer(1, n, ctx.sampleRate); imp.getChannelData(0)[0] = 1;
      const box = ctx.createBuffer(1, n, ctx.sampleRate); box.getChannelData(0).fill(1);
      const src = ctx.createBufferSource(); src.buffer = imp; src.loop = true;
      src.connect(this.sampler.gain);
      const t = ctx.currentTime + 0.005;
      src.start(t);
      if (this._src) this._src.stop(t);
      this._src = src;
      this.hold.buffer = box;
    }
    if (bits !== this._bits) { this._bits = bits; this.shaper.curve = bits >= 16 ? null : bitCurve(bits); }
  }
  dispose() { try { this._src?.stop(); } catch (e) { /* stopped */ } this.input.disconnect(); this.output.disconnect(); }
}

// ------------------------------------------------------------ colour FX types

const sgn = v => (v < 0 ? -1 : 1);
const insertMix = (a, edge) => clamp(a / edge, 0, 1);

/**
 * Each type: build(ctx, unit) -> {input, output, apply(v), tick?(beatSec), dispose(), tail}
 * plus mix(v) -> {dry, send, ret} gains. `tail` (s) keeps a replaced processor alive so
 * its echoes/reverb ring out instead of being cut.
 */
const TYPES = {
  filter: {
    tail: 0.05,
    mix: v => { const w = insertMix(Math.abs(v), 0.04); return { dry: 1 - w, send: 1, ret: w }; },
    build(ctx) {
      const input = ctx.createGain(), lp = ctx.createBiquadFilter(), hp = ctx.createBiquadFilter();
      lp.type = 'lowpass'; hp.type = 'highpass';
      lp.frequency.value = 20000; hp.frequency.value = 10; lp.Q.value = hp.Q.value = 0.7;
      input.connect(lp).connect(hp);
      return {
        input, output: hp,
        apply(v) {
          const a = Math.abs(v), q = 0.7 + 7 * Math.pow(a, 1.6);
          glide(lp.frequency, v < 0 ? 20000 * Math.pow(40 / 20000, Math.pow(a, 0.85)) : 20000, ctx);
          glide(hp.frequency, v > 0 ? 10 * Math.pow(9000 / 10, Math.pow(a, 0.75)) : 10, ctx);
          glide(lp.Q, v < 0 ? q : 0.7, ctx); glide(hp.Q, v > 0 ? q : 0.7, ctx);
        },
        dispose() { input.disconnect(); hp.disconnect(); },
      };
    },
  },

  dubecho: {
    tail: 12,
    mix: v => ({ dry: 1, send: Math.pow(Math.abs(v), 1.3), ret: 1 }),
    build(ctx) {
      const input = ctx.createGain(), sum = ctx.createGain(), delay = ctx.createDelay(4), q = cycleLatency(ctx);
      const hp = ctx.createBiquadFilter(), lp = ctx.createBiquadFilter(), sat = ctx.createWaveShaper(), fb = ctx.createGain();
      hp.type = 'highpass'; hp.frequency.value = 280; lp.type = 'lowpass'; lp.frequency.value = 2600; lp.Q.value = 1.2;
      sat.curve = softClipCurve(1.6);
      fb.gain.value = 0.55;
      input.connect(sum).connect(delay).connect(hp).connect(lp).connect(sat);
      sat.connect(fb).connect(sum);
      let beats = 0.75, beatSec = 0.5, fbMax = 0.55;
      // slow glide: changing the time warbles the repeats like a tape echo instead of jumping
      const setTime = () => glide(delay.delayTime, clamp(beats * beatSec, 0.02, 3.9) - q, ctx, 0.12);
      return {
        input, output: sat,
        apply(v) {
          const a = Math.abs(v);
          // Turning up feeds more back; returning to centre lets the tail decay naturally.
          fbMax = a > 0.02 ? 0.5 + 0.38 * a : 0.55;
          glide(fb.gain, fbMax, ctx, 0.08);
          if (a > 0.02) {
            const b = v > 0 ? 0.75 : 0.5;
            if (b !== beats) { beats = b; setTime(); }
          }
        },
        tick(bs) { if (Math.abs(bs - beatSec) > 1e-4) { beatSec = bs; setTime(); } },
        dispose() { input.disconnect(); sat.disconnect(); fb.disconnect(); },
      };
    },
  },

  space: {
    tail: 6,
    mix: v => { const a = Math.abs(v); return { dry: 1 - 0.2 * a, send: 1.3 * Math.pow(a, 1.2), ret: 1 }; },
    build(ctx) {
      const input = ctx.createGain(), tone = ctx.createBiquadFilter(), pre = ctx.createDelay(0.1), conv = ctx.createConvolver();
      tone.type = 'highpass'; tone.frequency.value = 350;
      pre.delayTime.value = 0.025;
      conv.buffer = reverbIR(ctx, 3.6, { bright: 0.6 });
      input.connect(tone).connect(pre).connect(conv);
      let side = 1;
      return {
        input, output: conv,
        apply(v) {
          // positive: airy hall (lows removed before the tank); negative: dark, warm space
          if (Math.abs(v) > 0.02 && sgn(v) !== side) {
            side = sgn(v);
            tone.type = side > 0 ? 'highpass' : 'lowpass';
            tone.frequency.value = side > 0 ? 350 : 2200;
          }
        },
        dispose() { input.disconnect(); conv.disconnect(); },
      };
    },
  },

  noise: {
    tail: 0.1,
    mix: () => ({ dry: 1, send: 0, ret: 1 }),
    build(ctx) {
      const input = ctx.createGain(), src = ctx.createBufferSource(), amt = ctx.createGain();
      const f1 = ctx.createBiquadFilter(), f2 = ctx.createBiquadFilter();
      src.buffer = noiseBuffer(ctx); src.loop = true;
      amt.gain.value = 0; f1.type = f2.type = 'highpass'; f1.frequency.value = f2.frequency.value = 8000;
      f1.Q.value = f2.Q.value = 2;
      src.connect(f1).connect(f2).connect(amt);
      src.start();
      return {
        input, output: amt,
        apply(v) {
          const a = Math.abs(v);
          glide(amt.gain, 0.22 * Math.pow(a, 1.1), ctx, 0.012, a === 0);
          if (a > 0.005) {
            const type = v > 0 ? 'highpass' : 'lowpass';
            if (f1.type !== type) { f1.type = f2.type = type; }
            // highpass: thin hiss that opens down into a full wash; lowpass: rumble rising up
            const f = v > 0 ? 12000 * Math.pow(500 / 12000, a) : 150 * Math.pow(7000 / 150, a);
            glide(f1.frequency, f, ctx); glide(f2.frequency, f, ctx);
          }
        },
        dispose() { try { src.stop(); } catch (e) { /* stopped */ } amt.disconnect(); },
      };
    },
  },

  crush: {
    tail: 0.05,
    mix: v => { const w = insertMix(Math.abs(v), 0.06); return { dry: 1 - w, send: 1, ret: w }; },
    build(ctx) {
      const cr = new Crusher(ctx), lift = ctx.createGain();
      cr.output.connect(lift);
      return {
        input: cr.input, output: lift,
        apply(v) {
          const a = Math.abs(v);
          // positive: sample-rate + bit reduction; negative: bit depth only (grit, keeps the highs)
          if (v > 0) cr.set(1 + Math.pow(a, 1.4) * 30, 14 - 8 * a);
          else cr.set(1, 12 - 9 * Math.pow(a, 0.8));
          glide(lift.gain, 1 - 0.15 * a, ctx);
        },
        dispose() { cr.dispose(); lift.disconnect(); },
      };
    },
  },

  pitch: {
    tail: 0.1,
    mix: v => { const w = insertMix(Math.abs(v), 0.08); return { dry: 1 - w, send: 1, ret: w }; },
    build(ctx) {
      const ps = new PitchShifter(ctx);
      return {
        input: ps.input, output: ps.output,
        apply(v) { if (Math.abs(v) > 0.001) ps.setSemis(12 * v * Math.abs(v) ** 0.15); },
        dispose() { ps.dispose(); },
      };
    },
  },
};

class ColorChannel {
  constructor(ctx, ch) {
    this.ctx = ctx; this.ch = ch; this.v = 0;
    this.dry = ctx.createGain();
    ch.colorIn.disconnect(ch.colorOut);
    ch.colorIn.connect(this.dry).connect(ch.colorOut);
    this.proc = null;
  }

  setType(type, beatSec) {
    const ctx = this.ctx, old = this.proc;
    if (old) {
      // Stop feeding the old processor; let it ring out for its tail, then free it.
      glide(old.send.gain, 0, ctx, 0.01, true);
      if (old.def.tail < 1) glide(old.ret.gain, 0, ctx, 0.01, true);
      setTimeout(() => { old.node.dispose(); old.send.disconnect(); old.ret.disconnect(); }, (old.def.tail + 0.2) * 1000);
    }
    const def = TYPES[type], node = def.build(ctx);
    const send = ctx.createGain(), ret = ctx.createGain();
    send.gain.value = 0; ret.gain.value = 0;
    this.ch.colorIn.connect(send).connect(node.input);
    node.output.connect(ret).connect(this.ch.colorOut);
    node.tick?.(beatSec);
    this.proc = { def, node, send, ret };
    this.set(this.v);
  }

  set(v) {
    this.v = v;
    const { def, node, send, ret } = this.proc, m = def.mix(v), off = v === 0;
    node.apply(v);
    glide(this.dry.gain, m.dry, this.ctx, 0.01, off);
    glide(send.gain, m.send, this.ctx, 0.01, off);
    glide(ret.gain, m.ret, this.ctx, 0.01, off);
  }

  tick(beatSec) { this.proc?.node.tick?.(beatSec); }
}

export function createColorFx(engine) {
  const ctx = engine.ctx;
  const beatSec = () => 60 / (engine.masterTempo()?.bpm || 120);
  const chans = engine.mixer.channels.map(ch => new ColorChannel(ctx, ch));
  const fx = {
    types: Object.keys(TYPES),
    type: 'filter',
    setType(t) {
      if (!TYPES[t] || (t === fx.type && chans[0].proc)) return;
      fx.type = t;
      const bs = beatSec();
      chans.forEach(c => c.setType(t, bs));
    },
    /** Channel ch's COLOR knob, −1..1. */
    set(ch, v) {
      const c = chans[ch];
      if (!c) return;
      v = clamp(+v || 0, -1, 1);
      if (Math.abs(v) < 0.004) v = 0;  // centre detent
      c.set(v);
    },
    get(ch) { return chans[ch]?.v ?? 0; },
  };
  chans.forEach(c => c.setType(fx.type, beatSec()));
  // Tempo-synced types (dub echo) follow the master BPM.
  setInterval(() => { const bs = beatSec(); chans.forEach(c => c.tick(bs)); }, 200);
  return fx;
}
