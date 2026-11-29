// FX sampler: 2 banks × 8 pads. Bank A holds club one-shots (horn, siren, rewind,
// impact, riser, laser, "hey", clap roll), bank B house tools (chord stabs, organ,
// loops, bass, sweep, snare build). All of them are synthesised at startup with
// OfflineAudioContext, in parallel, so nothing ships as a sample file.
// Any pad can be replaced by a user's audio file.
//
// pad source → pad gain (volume) → sampler gain (master volume) → engine.inputs.sampler

import { clamp, HOTCUE_COLORS } from '../core/util.js';
import { toast } from '../core/bus.js';
import { noiseBuffer, reverbIR, softClipCurve } from './colorfx.js';
import { Clock } from './beatfx.js';

const MODES = ['oneshot', 'gate', 'loop'];
const BAR128 = 4 * 60 / 128;  // one bar at 128 BPM
const FADE = 0.006;           // stop / release fade

// ------------------------------------------------------------ synthesis kit

const midi = n => 440 * Math.pow(2, (n - 69) / 12);

/** A small node toolbox bound to one OfflineAudioContext. */
function kit(oc) {
  const k = {
    oc,
    gain(v = 1) { const g = oc.createGain(); g.gain.value = v; return g; },
    osc(type, freq, detune = 0) { const o = oc.createOscillator(); o.type = type; o.frequency.value = freq; o.detune.value = detune; return o; },
    filter(type, freq, q = 0.7, gain = 0) {
      const f = oc.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q; f.gain.value = gain; return f;
    },
    noise() { const s = oc.createBufferSource(); s.buffer = noiseBuffer(oc); s.loop = true; return s; },
    shaper(drive) { const w = oc.createWaveShaper(); w.curve = softClipCurve(drive); w.oversample = '2x'; return w; },
    pan(p) { const s = oc.createStereoPanner(); s.pan.value = p; return s; },
    /** Reverb send: returns the input node of a convolver feeding `dest`. */
    verb(dest, sec, send, bright = 0.5) {
      const c = oc.createConvolver(), g = k.gain(send);
      c.buffer = reverbIR(oc, sec, { bright }); g.connect(c).connect(dest); return g;
    },
    /** Percussive envelope on a GainNode's gain: attack then exponential decay. */
    hit(param, t, peak, attack, decay) {
      param.setValueAtTime(0, t);
      param.linearRampToValueAtTime(peak, t + attack);
      param.setTargetAtTime(0, t + attack, decay / 4.6);
    },
    /** One noise burst through a band filter into dest (claps, shakers, snares). */
    burst(dest, t, { type = 'bandpass', freq = 1200, q = 1, peak = 1, attack = 0.001, decay = 0.05 }) {
      const n = k.noise(), f = k.filter(type, freq, q), g = k.gain(0);
      n.connect(f).connect(g).connect(dest);
      k.hit(g.gain, t, peak, attack, decay);
      n.start(t, Math.random() * 1.5); n.stop(t + attack + decay * 1.6 + 0.02);
    },
    clap(dest, t, v = 1, freq = 1150) {
      for (let i = 0; i < 3; i++) k.burst(dest, t + i * 0.009, { freq, q: 1.4, peak: v * (0.8 + 0.1 * i), decay: 0.012 });
      k.burst(dest, t + 0.027, { freq: freq * 0.95, q: 1.1, peak: v, decay: 0.11 });
    },
    snare(dest, t, v = 1, tone = 190) {
      const o = k.osc('triangle', tone * 1.6), g = k.gain(0);
      o.frequency.setValueAtTime(tone * 1.6, t); o.frequency.exponentialRampToValueAtTime(tone, t + 0.03);
      o.connect(g).connect(dest); k.hit(g.gain, t, 0.7 * v, 0.001, 0.07); o.start(t); o.stop(t + 0.15);
      k.burst(dest, t, { type: 'highpass', freq: 1800, q: 0.5, peak: 0.55 * v, decay: 0.12 });
      k.burst(dest, t, { freq: 4500, q: 0.8, peak: 0.3 * v, decay: 0.06 });
    },
  };
  return k;
}

async function render(sr, seconds, build) {
  const oc = new OfflineAudioContext(2, Math.ceil(seconds * sr), sr);
  const out = oc.createGain();
  out.connect(oc.destination);
  build(kit(oc), out, oc);
  const buf = await oc.startRendering();
  normalise(buf, 0.89);
  return buf;
}

/** Scale to the given peak and remove any DC offset. */
function normalise(buf, peak) {
  let p = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    let dc = 0; for (let i = 0; i < d.length; i++) dc += d[i];
    dc /= d.length;
    for (let i = 0; i < d.length; i++) { d[i] -= dc; const a = Math.abs(d[i]); if (a > p) p = a; }
  }
  if (p < 1e-6) return;
  const g = peak / p;
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] *= g; }
}

/** Chord stab: detuned saw pairs (wide stereo) through an enveloped resonant lowpass. */
function stab(notes, { cutoff = 5200, decay = 0.55, square = 0.25 } = {}) {
  return (k, out) => {
    const f = k.filter('lowpass', cutoff, 3.2), amp = k.gain(0), hp = k.filter('highpass', 140);
    notes.forEach((n, i) => {
      const fr = midi(n);
      [[-9, -0.6], [8, 0.6]].forEach(([dt, p]) => { const o = k.osc('sawtooth', fr, dt + (i % 2 ? 3 : -3)); o.connect(k.pan(p)).connect(f); o.start(0); o.stop(1.6); });
      const sq = k.osc('square', fr / 2); sq.connect(k.gain(square)).connect(f); sq.start(0); sq.stop(1.6);
    });
    f.frequency.setValueAtTime(cutoff, 0); f.frequency.setTargetAtTime(380, 0.005, 0.11);
    k.hit(amp.gain, 0, 0.22, 0.003, decay);
    f.connect(hp).connect(amp).connect(out);
    amp.connect(k.verb(out, 1.4, 0.22, 0.45));
  };
}

/** Definitions: name, colour index, default mode, tempo (BPM the sound is cut to) and the builder. */
const BUILTIN = [
  [ // ---------------------------------------------------------------- bank A
    { name: 'Air Horn', color: 6, len: 2.1, build(k, out) {
      // stacked detuned saws, scooped into pitch, driven, then shaped by two formant peaks
      const f0 = 466, bend = k.oc.createConstantSource(), mix = k.gain(0.12), amp = k.gain(0);
      [[-14, 1], [-6, 1], [0, 1], [7, 1], [15, 1], [-1200, 0.45], [1202, 0.18]].forEach(([dt, g]) => {
        const o = k.osc('sawtooth', f0, dt); bend.connect(o.detune); o.connect(k.gain(g)).connect(mix); o.start(0); o.stop(2.1);
      });
      const blasts = [[0, 0.15], [0.19, 0.34], [0.4, 1.55]];
      for (const [a, b] of blasts) {
        bend.offset.setValueAtTime(-220, a); bend.offset.linearRampToValueAtTime(0, a + 0.045); bend.offset.linearRampToValueAtTime(-35, b);
        amp.gain.setValueAtTime(0, a); amp.gain.linearRampToValueAtTime(1, a + 0.012);
        amp.gain.setValueAtTime(1, b - 0.03); amp.gain.linearRampToValueAtTime(0, b + (b > 1 ? 0.12 : 0.02));
      }
      bend.start(0);
      const chainEnd = k.filter('lowpass', 6800, 0.7);
      mix.connect(k.shaper(3)).connect(k.filter('highpass', 280, 0.7))
        .connect(k.filter('peaking', 1150, 1.6, 9)).connect(k.filter('peaking', 2700, 2.2, 6))
        .connect(chainEnd).connect(amp).connect(out);
      amp.connect(k.verb(out, 1.6, 0.25, 0.5));
    } },
    { name: 'Siren', color: 5, len: 3.4, build(k, out) {
      // dub siren: square + saw swept by an accelerating triangle LFO, into a tape echo
      const dur = 2.8, n = 2048, curve = new Float32Array(n);
      let ph = 0;
      for (let i = 0; i < n; i++) {
        const t = i / n * dur, rate = 1.6 + 3.2 * (t / dur);
        ph += rate * dur / n;
        const tri = 1 - 4 * Math.abs((ph % 1) - 0.5);
        curve[i] = 480 * Math.pow(1.9, (tri + 1) / 2);
      }
      const sq = k.osc('square', 600), saw = k.osc('sawtooth', 600, 6), mix = k.gain(0.4), amp = k.gain(0);
      sq.frequency.setValueCurveAtTime(curve, 0, dur); saw.frequency.setValueCurveAtTime(curve, 0, dur);
      sq.connect(mix); saw.connect(mix);
      amp.gain.setValueAtTime(0, 0); amp.gain.linearRampToValueAtTime(1, 0.03);
      amp.gain.setValueAtTime(1, dur - 0.25); amp.gain.linearRampToValueAtTime(0, dur);
      const lp = k.filter('lowpass', 3800, 1);
      mix.connect(lp).connect(k.shaper(1.5)).connect(amp).connect(out);
      const d = k.oc.createDelay(1), fb = k.gain(0.42), tone = k.filter('bandpass', 1500, 0.6);
      d.delayTime.value = BAR128 * 3 / 16;  // dotted 1/8 at 128
      amp.connect(d); d.connect(tone).connect(fb).connect(d); tone.connect(k.pan(0.5)).connect(k.gain(0.5)).connect(out);
      sq.start(0); saw.start(0); sq.stop(dur); saw.stop(dur);
    } },
    { name: 'Rewind', color: 3, render: sr => renderRewind(sr) },
    { name: 'Impact', color: 5, len: 3.6, build(k, out) {
      // sub drop + noise crack + low thump, into a dark hall
      const sub = k.osc('sine', 130), sg = k.gain(0);
      sub.frequency.setValueAtTime(130, 0); sub.frequency.exponentialRampToValueAtTime(34, 1.3);
      k.hit(sg.gain, 0, 1, 0.002, 2.6);
      sub.connect(k.shaper(1.8)).connect(sg).connect(out);
      const body = k.osc('triangle', 70), bg = k.gain(0);
      body.frequency.setValueAtTime(220, 0); body.frequency.exponentialRampToValueAtTime(55, 0.08);
      k.hit(bg.gain, 0, 0.7, 0.001, 0.25); body.connect(bg).connect(out);
      const crack = k.gain(1); crack.connect(out);
      k.burst(crack, 0, { type: 'lowpass', freq: 3200, q: 0.6, peak: 0.9, decay: 0.45 });
      k.burst(crack, 0, { type: 'highpass', freq: 5000, q: 0.5, peak: 0.35, decay: 0.08 });
      const v = k.verb(out, 3, 0.5, 0.25); crack.connect(v); sg.connect(k.gain(0.3)).connect(v);
      [sub, body].forEach(o => { o.start(0); o.stop(3.6); });
    } },
    { name: 'Riser 8', color: 0, len: 8 * BAR128, bpm: 128, build(k, out) {
      // 8 bars: resonant noise sweep + rising detuned saws, swelling into the drop
      const T = 8 * BAR128, n = k.noise(), bp = k.filter('bandpass', 300, 3.5), hp = k.filter('highpass', 120), ng = k.gain(0);
      bp.frequency.setValueAtTime(260, 0); bp.frequency.exponentialRampToValueAtTime(9500, T);
      hp.frequency.setValueAtTime(120, 0); hp.frequency.exponentialRampToValueAtTime(2500, T);
      ng.gain.setValueAtTime(0.02, 0); ng.gain.exponentialRampToValueAtTime(1, T - 0.02); ng.gain.linearRampToValueAtTime(0, T);
      n.connect(bp).connect(hp).connect(ng).connect(out); n.start(0); n.stop(T);
      const tg = k.gain(0), lp = k.filter('lowpass', 400, 4);
      lp.frequency.setValueAtTime(400, 0); lp.frequency.exponentialRampToValueAtTime(7000, T);
      [[-12, -0.7], [12, 0.7], [0, 0]].forEach(([dt, p]) => {
        const o = k.osc('sawtooth', 110, dt); o.frequency.setValueAtTime(110, 0); o.frequency.exponentialRampToValueAtTime(880, T);
        o.connect(k.pan(p)).connect(lp); o.start(0); o.stop(T);
      });
      tg.gain.setValueAtTime(0.001, 0); tg.gain.exponentialRampToValueAtTime(0.28, T - 0.02); tg.gain.linearRampToValueAtTime(0, T);
      lp.connect(tg).connect(out);
      ng.connect(k.verb(out, 2.2, 0.25, 0.7));
    } },
    { name: 'Laser', color: 4, len: 1.6, build(k, out) {
      const o = k.osc('square', 3200), fm = k.osc('sine', 47), fmg = k.gain(300), g = k.gain(0);
      o.frequency.setValueAtTime(3400, 0); o.frequency.exponentialRampToValueAtTime(110, 0.22);
      fm.connect(fmg).connect(o.frequency);
      k.hit(g.gain, 0, 1, 0.001, 0.25);
      const lp = k.filter('lowpass', 7000, 2);
      o.connect(lp).connect(k.shaper(1.4)).connect(g).connect(out);
      // ping-pong echoes at a dotted 1/8 of 128 BPM
      const dl = k.oc.createDelay(1), dr = k.oc.createDelay(1), fb = k.gain(0.5), m = k.oc.createChannelMerger(2);
      dl.delayTime.value = dr.delayTime.value = BAR128 * 3 / 16;
      g.connect(dl); dl.connect(dr); dr.connect(fb).connect(dl);
      dl.connect(m, 0, 0); dr.connect(m, 0, 1); m.connect(k.gain(0.6)).connect(out);
      [o, fm].forEach(x => { x.start(0); x.stop(0.4); });
    } },
    { name: 'Hey!', color: 7, len: 0.9, build(k, out) {
      // a small crowd shout: three glottal-saw voices through an "eh→ey" formant bank, aspirated onset
      const formants = [[640, 420, 8, 1], [1750, 2250, 14, 0.55], [2600, 2950, 16, 0.32], [3500, 3600, 18, 0.16]];
      const bank = k.gain(1), sum = k.gain(1);
      for (const [fa, fb, q, g] of formants) {
        const f = k.filter('bandpass', fa, q);
        f.frequency.setValueAtTime(fa, 0.06); f.frequency.linearRampToValueAtTime(fb, 0.32);
        bank.connect(f).connect(k.gain(g * 3)).connect(sum);
      }
      [[205, 0, -0.35], [232, 0.012, 0.35], [184, 0.02, 0]].forEach(([f0, d, p]) => {
        const o = k.osc('sawtooth', f0), vib = k.osc('sine', 5.5), vg = k.gain(f0 * 0.01), vamp = k.gain(0), pn = k.pan(p);
        o.frequency.setValueAtTime(f0 * 1.08, d); o.frequency.linearRampToValueAtTime(f0 * 1.1, d + 0.1); o.frequency.linearRampToValueAtTime(f0 * 0.9, d + 0.42);
        vib.connect(vg).connect(o.frequency);
        vamp.gain.setValueAtTime(0, d + 0.05); vamp.gain.linearRampToValueAtTime(0.6, d + 0.09);
        vamp.gain.setTargetAtTime(0.45, d + 0.1, 0.1); vamp.gain.setTargetAtTime(0, d + 0.34, 0.035);
        o.connect(vamp).connect(pn).connect(bank);
        [o, vib].forEach(x => { x.start(d); x.stop(d + 0.7); });
        const n = k.noise(), ng = k.gain(0);
        k.hit(ng.gain, d, 0.35, 0.01, 0.07);
        n.connect(k.filter('highpass', 900)).connect(ng).connect(k.pan(p)).connect(bank); n.start(d); n.stop(d + 0.2);
      });
      const hp = k.filter('highpass', 160);
      sum.connect(hp).connect(k.shaper(1.6)).connect(out);
      hp.connect(k.verb(out, 0.8, 0.2, 0.6));
    } },
    { name: 'Clap Roll', color: 1, len: 2 * BAR128 + 0.4, bpm: 128, build(k, out) {
      // 2 bars: 1/8 → 1/16 → 1/32, crescendo and brightening
      const b = BAR128 / 4, times = [];
      for (let i = 0; i < 8; i++) times.push(i * b / 2);
      for (let i = 0; i < 8; i++) times.push(4 * b + i * b / 4);
      for (let i = 0; i < 16; i++) times.push(6 * b + i * b / 8);
      const T = 8 * b, bus = k.gain(1), tone = k.filter('highpass', 300);
      times.forEach(t => k.clap(bus, t, 0.35 + 0.65 * Math.pow(t / T, 1.4), 1000 + 900 * t / T));
      tone.frequency.setValueAtTime(300, 0); tone.frequency.exponentialRampToValueAtTime(1100, T);
      bus.connect(tone).connect(out); tone.connect(k.verb(out, 1.1, 0.3, 0.6));
    } },
  ],
  [ // ---------------------------------------------------------------- bank B
    { name: 'Stab Am9', color: 2, len: 1.6, build: stab([57, 60, 64, 67, 71]) },
    { name: 'Stab Fm9', color: 2, len: 1.6, build: stab([53, 56, 60, 63, 67], { cutoff: 4600 }) },
    { name: 'Organ Cm7', color: 3, len: 1.4, build(k, out) {
      // drawbar organ (16' 8' 5⅓' 4' 2⅔' 2') with key click, short percussive release
      const bus = k.gain(0), drawbars = [[0.5, 0.6], [1, 1], [1.5, 0.55], [2, 0.7], [3, 0.3], [4, 0.35]];
      [48, 55, 58, 63].forEach(n => {
        drawbars.forEach(([r, g]) => { const o = k.osc('sine', midi(n) * r); o.connect(k.gain(g * 0.12)).connect(bus); o.start(0); o.stop(1.4); });
      });
      bus.gain.setValueAtTime(0, 0); bus.gain.linearRampToValueAtTime(1, 0.004); bus.gain.setTargetAtTime(0.55, 0.01, 0.15); bus.gain.setTargetAtTime(0, 0.55, 0.06);
      const click = k.gain(1); click.connect(out); k.burst(click, 0, { type: 'highpass', freq: 2500, peak: 0.25, decay: 0.012 });
      // rotary-ish wobble for width
      const l = k.oc.createDelay(0.02), r = k.oc.createDelay(0.02), lfo = k.osc('sine', 6.2), lg = k.gain(0.0012), m = k.oc.createChannelMerger(2);
      l.delayTime.value = r.delayTime.value = 0.004; lfo.connect(lg); lg.connect(l.delayTime); lg.connect(k.gain(-1)).connect(r.delayTime);
      const tone = k.filter('lowpass', 5200, 0.7);
      bus.connect(k.shaper(1.3)).connect(tone); tone.connect(l).connect(m, 0, 0); tone.connect(r).connect(m, 0, 1);
      m.connect(out); m.connect(k.verb(out, 1.2, 0.15)); lfo.start(0); lfo.stop(1.4);
    } },
    { name: 'Shaker Loop', color: 7, len: 4 * BAR128, bpm: 128, mode: 'loop', build(k, out) {
      const s = BAR128 / 16, acc = [0.55, 0.28, 0.9, 0.35];
      for (let i = 0; i < 64; i++) {
        const t = i * s + (i % 2 ? s * 0.12 : 0);           // ~56 % swing
        const v = acc[i % 4] * (0.88 + 0.12 * Math.sin(i * 1.7));
        k.burst(out, t, { type: 'bandpass', freq: 8200 + (i % 4) * 400, q: 0.9, peak: v, attack: 0.004, decay: i % 4 === 2 ? 0.07 : 0.04 });
      }
    } },
    { name: 'Perc Loop', color: 1, len: 4 * BAR128, bpm: 128, mode: 'loop', build(k, out) {
      const s = BAR128 / 16, bus = k.gain(1);
      const conga = (t, f, v, p) => {
        const o = k.osc('sine', f * 1.5), g = k.gain(0), pn = k.pan(p);
        o.frequency.setValueAtTime(f * 1.5, t); o.frequency.exponentialRampToValueAtTime(f, t + 0.02);
        k.hit(g.gain, t, v, 0.001, 0.16); o.connect(g).connect(pn).connect(bus); o.start(t); o.stop(t + 0.3);
        k.burst(pn, t, { freq: f * 6, q: 2, peak: v * 0.25, decay: 0.01 });
      };
      const rim = (t, v) => {
        const o = k.osc('triangle', 1650), g = k.gain(0); k.hit(g.gain, t, v * 0.6, 0.0005, 0.025);
        o.connect(g).connect(k.pan(0.25)).connect(bus); o.start(t); o.stop(t + 0.06);
        k.burst(bus, t, { freq: 3200, q: 3, peak: v * 0.4, decay: 0.02 });
      };
      const pat = { conga: [0, 3, 6, 10, 11, 14], hi: [2, 7, 12, 15], rim: [4, 9, 13] };
      for (let bar = 0; bar < 4; bar++) {
        const o = bar * BAR128, alt = bar % 2 === 1;
        pat.conga.forEach(i => conga(o + i * s, 196, i % 4 ? 0.6 : 0.9, -0.3));
        pat.hi.forEach(i => conga(o + i * s, 294, 0.55, 0.35));
        pat.rim.forEach(i => rim(o + i * s, 0.8));
        if (alt) { conga(o + 15 * s, 330, 0.5, 0.5); rim(o + 1 * s, 0.4); }
        if (bar === 3) [12, 13, 14, 15].forEach(i => conga(o + i * s + s * 0.5, 262, 0.4, 0));
      }
      bus.connect(out); bus.connect(k.verb(out, 0.9, 0.15, 0.4));
    } },
    { name: 'Bass Hit', color: 0, len: 1.6, build(k, out) {
      const f = midi(33), sub = k.osc('sine', f * 2), saw = k.osc('sawtooth', f, 8), amp = k.gain(0), lp = k.filter('lowpass', 1600, 5);
      sub.frequency.setValueAtTime(f * 2.2, 0); sub.frequency.exponentialRampToValueAtTime(f, 0.06);
      lp.frequency.setValueAtTime(1800, 0); lp.frequency.setTargetAtTime(160, 0.01, 0.12);
      sub.connect(k.gain(0.9)).connect(amp); saw.connect(lp).connect(k.gain(0.45)).connect(amp);
      k.hit(amp.gain, 0, 1, 0.002, 1.3);
      amp.connect(k.shaper(2)).connect(out);
      [sub, saw].forEach(o => { o.start(0); o.stop(1.6); });
    } },
    { name: 'Sweep Down', color: 4, len: 2 * BAR128 + 1, bpm: 128, build(k, out) {
      const T = 2 * BAR128, n = k.noise(), bp = k.filter('bandpass', 9000, 2.2), g = k.gain(0);
      bp.frequency.setValueAtTime(9000, 0); bp.frequency.exponentialRampToValueAtTime(140, T);
      g.gain.setValueAtTime(0, 0); g.gain.linearRampToValueAtTime(1, 0.05); g.gain.exponentialRampToValueAtTime(0.02, T); g.gain.linearRampToValueAtTime(0, T + 0.1);
      n.connect(bp).connect(g).connect(out); n.start(0); n.stop(T + 0.2);
      g.connect(k.verb(out, 2.4, 0.4, 0.4));
    } },
    { name: 'Snare Build', color: 5, len: 4 * BAR128 + 0.3, bpm: 128, build(k, out) {
      // 4 bars: 1/4 → 1/8 → 1/16 → 1/32, rising tone and level
      const b = BAR128 / 4, bus = k.gain(1), T = 16 * b, hp = k.filter('highpass', 120);
      [1, 2, 4, 8].forEach((div, bar) => {
        for (let i = 0; i < 4 * div; i++) {
          const t = bar * 4 * b + i * b / div, x = t / T;
          k.snare(bus, t, 0.3 + 0.7 * Math.pow(x, 1.3), 180 * Math.pow(2, x * 7 / 12));
        }
      });
      hp.frequency.setValueAtTime(120, 0); hp.frequency.exponentialRampToValueAtTime(900, T);
      bus.connect(hp).connect(out); hp.connect(k.verb(out, 1.3, 0.25, 0.6));
    } },
  ],
];

/**
 * Tape rewind: render a short busy groove, reverse it, then play it back with a
 * fast-rising speed curve and a tape-stop style fade.
 */
async function renderRewind(sr) {
  const groove = await render(sr, 2, (k, out) => {
    const b = 60 / 124;
    for (let i = 0; i < 4; i++) {
      const t = i * b, o = k.osc('sine', 150), g = k.gain(0);
      o.frequency.setValueAtTime(160, t); o.frequency.exponentialRampToValueAtTime(48, t + 0.1);
      k.hit(g.gain, t, 1, 0.001, 0.3); o.connect(g).connect(out); o.start(t); o.stop(t + 0.4);
      k.burst(out, t + b / 2, { type: 'highpass', freq: 7000, peak: 0.5, decay: 0.05 });
    }
    stab([57, 60, 64, 67])(k, out);
  });
  for (let c = 0; c < 2; c++) groove.getChannelData(c).reverse();
  return render(sr, 1.7, (k, out, oc) => {
    const s = oc.createBufferSource(), g = k.gain(0), bp = k.filter('bandpass', 1500, 0.5);
    s.buffer = groove; s.loop = true;
    s.playbackRate.setValueAtTime(0.7, 0); s.playbackRate.exponentialRampToValueAtTime(5.5, 1.25);
    s.playbackRate.exponentialRampToValueAtTime(0.4, 1.6);
    g.gain.setValueAtTime(0, 0); g.gain.linearRampToValueAtTime(1, 0.04);
    g.gain.setValueAtTime(1, 1.25); g.gain.exponentialRampToValueAtTime(0.001, 1.62);
    bp.frequency.setValueAtTime(800, 0); bp.frequency.exponentialRampToValueAtTime(3500, 1.25);
    s.connect(bp).connect(g).connect(out); s.start(0); s.stop(1.7);
  });
}

// ---------------------------------------------------------------- sampler

class Slot {
  constructor(sampler, def) {
    this._s = sampler;
    this.gain = sampler.ctx.createGain();
    this.gain.connect(sampler.out);
    this.name = def?.name || 'Empty';
    this.color = HOTCUE_COLORS[def?.color ?? 0];
    this.mode = def?.mode || 'oneshot';
    this.bpm = def?.bpm || null;    // tempo the sound was cut to (null: not tempo-based)
    this.buffer = null;
    this.user = false;
    this.playing = false;
    this._src = null;
    this._vol = 0.8;
    this.gain.gain.value = this._vol;
  }
  get loaded() { return !!this.buffer; }
  get volume() { return this._vol; }
  set volume(v) {
    this._vol = clamp(+v || 0, 0, 1);
    this.gain.gain.setTargetAtTime(this._vol, this._s.ctx.currentTime, 0.01);
  }
}

export function createSampler(engine) {
  const ctx = engine.ctx, clock = new Clock(engine);
  const out = ctx.createGain();
  out.connect(engine.inputs.sampler);
  const base = { ctx, out };
  const banks = BUILTIN.map(bank => bank.map(def => new Slot(base, def)));
  let bank = 0;

  const slotAt = (i, b = bank) => banks[b]?.[i] || null;

  function stopSlot(s, at = ctx.currentTime) {
    const src = s._src;
    if (!src) return;
    s._src = null; s.playing = false;
    src._env.gain.cancelScheduledValues(at);
    src._env.gain.setTargetAtTime(0, at, FADE / 3);
    src.stop(at + FADE * 3);
  }

  function startSlot(s) {
    const src = ctx.createBufferSource(), env = ctx.createGain();
    src.buffer = s.buffer;
    src.loop = s.mode === 'loop';
    const master = engine.masterTempo();
    // Tempo-based sounds (loops, risers, rolls) follow the master tempo when sync is on.
    if (sampler.syncToTempo && s.bpm && master) src.playbackRate.value = clamp(master.bpm / s.bpm, 0.5, 2);
    // Loops start on the next beat of the playing master so they land in time.
    const at = s.mode === 'loop' && master && engine.decks[master.deck].state.playing ? clock.next(1) : ctx.currentTime;
    env.gain.value = 1;
    src.connect(env).connect(s.gain);
    src._env = env;
    src.onended = () => { env.disconnect(); if (s._src === src) { s._src = null; s.playing = false; } };
    src.start(at);
    s._src = src; s.playing = true;
  }

  const sampler = {
    ctx,
    banks,
    modes: MODES,
    get bank() { return bank; },
    setBank(i) { bank = clamp(Math.round(+i) || 0, 0, banks.length - 1); },
    /** The 8 slots of the current bank. */
    get slots() { return banks[bank]; },
    syncToTempo: true,
    volume: 1,
    /** Resolves once the built-in sounds are rendered. */
    ready: null,

    trigger(i, b) {
      const s = slotAt(i, b);
      if (!s?.loaded) return;
      if (s.mode === 'loop' && s.playing) { stopSlot(s); return; }  // loop pads toggle
      if (s.playing) stopSlot(s);
      startSlot(s);
    },
    release(i, b) {
      const s = slotAt(i, b);
      if (s && s.mode === 'gate') stopSlot(s);
    },
    stopAll() { banks.flat().forEach(s => stopSlot(s)); },
    setVolume(v) { sampler.volume = clamp(+v || 0, 0, 1); out.gain.setTargetAtTime(sampler.volume ** 2, ctx.currentTime, 0.01); },
    setSlotVolume(i, v, b) { const s = slotAt(i, b); if (s) s.volume = v; },
    setMode(i, mode, b) {
      const s = slotAt(i, b);
      if (!s || !MODES.includes(mode)) return;
      if (s.playing) stopSlot(s);
      s.mode = mode;
    },
    /** Step a pad through oneshot → gate → loop. */
    cycleMode(i, b) { const s = slotAt(i, b); if (s) sampler.setMode(i, MODES[(MODES.indexOf(s.mode) + 1) % MODES.length], b); },

    loadBuffer(i, buffer, name, b = bank) {
      const s = slotAt(i, b);
      if (!s || !buffer) return;
      stopSlot(s);
      s.buffer = buffer; s.name = String(name || 'Sample').slice(0, 32); s.bpm = null; s.user = true;
    },
    async loadFile(i, file, b = bank) {
      try {
        const buf = await ctx.decodeAudioData(await file.arrayBuffer());
        sampler.loadBuffer(i, buf, file.name.replace(/\.[^.]+$/, ''), b);
        return true;
      } catch (e) {
        toast(`Could not load "${file.name}" into the sampler: the file is not audio this browser can decode.`, 'error');
        return false;
      }
    },
  };
  sampler.setVolume(1);

  // Render every built-in sound. Graph building runs on the main thread, so each sound
  // is set up in its own task (keeps the UI responsive at startup); the renders
  // themselves then run in parallel. A pad is playable as soon as its sound exists.
  const sr = ctx.sampleRate, yieldTask = () => new Promise(r => setTimeout(r, 0));
  sampler.ready = (async () => {
    const jobs = [];
    for (const [bi, defs] of BUILTIN.entries()) {
      for (const [i, def] of defs.entries()) {
        await yieldTask();
        jobs.push((def.render ? def.render(sr) : render(sr, def.len, def.build)).then(buf => {
          const s = banks[bi][i];
          if (!s.user) s.buffer = buf;
        }, e => console.error(`[sampler] could not render "${def.name}"`, e)));
      }
    }
    await Promise.all(jobs);
  })();
  return sampler;
}
