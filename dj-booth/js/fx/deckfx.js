// Per-deck remix FX rack: 8 effects + quick stems + tape stop + slicer, inserted in each
// mixer channel between TRIM and EQ (channel.fxIn … channel.fxOut).
//
// Effects (fixed names, keybind / MIDI-able): reverb, echo, filter, flanger, phaser, crush,
// gate, pitch. set(name, v): filter and pitch are bipolar −1..1 (0 = off), the rest 0..1.
// Amount 0 (or off) is a true bypass: an idle effect is removed from the signal path
// altogether once its tail has rung out, so fxIn → fxOut is a plain wire again
// (bit-transparent). Effects are built lazily, so an untouched rack costs no CPU.
//
// Each slot:  in ─ dry ─────────────────→ out
//             in ─ send → [processor] → ret ─→ out
// Insert effects crossfade dry → wet over the first few percent of the knob; send effects
// (reverb, echo) keep the dry at unity and their tails ring out after the knob is closed.
// Order in the chain: stems → filter → crush → gate → pitch → flanger → phaser → echo → reverb.
// Tempo-synced effects (echo, flanger, phaser, gate) follow the deck's current BPM.

import { clamp } from '../core/util.js';
import { glide, cycleLatency, softClipCurve, PitchShifter, Crusher } from './colorfx.js';
import { createStemSplit, STEMS } from './stems.js';

export const DECK_FX = ['reverb', 'echo', 'filter', 'flanger', 'phaser', 'crush', 'gate', 'pitch'];
export const BIPOLAR = new Set(['filter', 'pitch']);
export const FX_LABELS = { reverb: 'Reverb', echo: 'Echo', filter: 'Filter', flanger: 'Flanger', phaser: 'Phaser', crush: 'Crush', gate: 'Gate', pitch: 'Pitch' };
const ORDER = ['stems', 'filter', 'crush', 'gate', 'pitch', 'flanger', 'phaser', 'echo', 'reverb'];
const TICK_MS = 120;
const XF_TAU = 0.012;     // dry/wet crossfade time constant (≈ 50 ms to settle: click-free)

/** Biquad with k-rate params: modulated / gliding coefficients are then computed once per
 *  128-sample block instead of per sample (a-rate biquad automation cost ~25% of a core for 4 decks). */
function bq(ctx, type, f, q = 0.7) {
  const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q;
  for (const p of [b.frequency, b.Q, b.gain, b.detune]) { try { p.automationRate = 'k-rate'; } catch (e) { /* older engines */ } }
  return b;
}
const off = (...n) => n.forEach(x => { try { x.disconnect(); } catch (e) { /* */ } });

// ------------------------------------------------------------------ processors
// build(ctx, unit) -> {input, output, apply(v), tick?(bpm), dispose()} ; kind 'insert'|'send';
// mix(v) -> wet 0..1 for inserts (dry = 1 − wet·dryDuck); tail seconds after release.

const DEFS = {
  reverb: {
    // Algorithmic stereo reverb (cheap enough for 4 decks): pre-delay → band-limit → two
    // Schroeder all-pass diffusers → 6 parallel damped feedback combs (lowpass in each loop)
    // → different all-pass phase networks per side for width. A convolver sounded similar
    // but cost ~25% of a core per deck in measurements, so it is not used here.
    kind: 'send', tail: 5,
    build(ctx) {
      const input = ctx.createGain(), output = ctx.createGain(), nodes = [];
      const k = (n) => { nodes.push(n); return n; };
      const pre = k(ctx.createDelay(0.2)); pre.delayTime.value = 0.024;               // pre-delay
      const hp = k(bq(ctx, 'highpass', 200)), lp = k(bq(ctx, 'lowpass', 9000, 0.5));
      input.connect(pre).connect(hp).connect(lp);
      // Schroeder all-pass: v = x + g·v(n−D);  y = −g·x + v(n−D)
      const allpass = (src, D, g) => {
        const v = k(ctx.createGain()), d = k(ctx.createDelay(0.1)), fb = k(ctx.createGain()), ff = k(ctx.createGain()), y = k(ctx.createGain());
        d.delayTime.value = D; fb.gain.value = g; ff.gain.value = -g;
        src.connect(v); v.connect(d); d.connect(fb).connect(v); d.connect(y); src.connect(ff).connect(y);
        return y;
      };
      const mono = k(ctx.createGain()); mono.channelCount = 1; mono.channelCountMode = 'explicit';  // tank runs mono (half the CPU)
      lp.connect(mono);
      const diff = allpass(allpass(mono, 0.0077, 0.6), 0.0119, 0.6);
      const sum = k(ctx.createGain());
      const COMBS = [0.0297, 0.0371, 0.0411, 0.0437, 0.0313, 0.0479];
      const combs = COMBS.map(D => {
        const d = k(ctx.createDelay(0.2)), damp = k(bq(ctx, 'lowpass', 5000, -3.0103)), fb = k(ctx.createGain()); // Q in dB: Butterworth (no peak > 1), else the loop runs away
        d.delayTime.value = D - cycleLatency(ctx);
        diff.connect(d); d.connect(damp).connect(fb).connect(d); d.connect(sum);
        return { D, fb, damp };
      });
      // width: each side through its own all-pass phase network
      const merge = k(ctx.createChannelMerger(2));
      [[310, 1700, 5200], [520, 2300, 7100]].forEach((fs, side) => {
        let prev = sum;
        for (const f of fs) { const ap = k(bq(ctx, 'allpass', f, 0.5)); prev.connect(ap); prev = ap; }
        prev.connect(merge, 0, side);
      });
      merge.connect(output);
      return {
        input, output,
        apply(v) {
          const rt = 1.1 + 2.6 * v;                       // decay time (s): bigger knob = bigger room
          let e = 0;
          for (const c of combs) {
            const g = Math.pow(10, -3 * c.D / rt); e += 1 / (1 - g * g * 0.6);
            glide(c.fb.gain, g, ctx, 0.05); glide(c.damp.frequency, 6500 - 3500 * v, ctx, 0.05);
          }
          glide(output.gain, 1.1 * Math.pow(v, 1.1) / Math.sqrt(e), ctx, 0.03);
        },
        dispose() { off(input, output, ...nodes); },
      };
    },
  },
  echo: {
    kind: 'send', tail: 6,
    build(ctx) {
      const input = ctx.createGain(), output = ctx.createGain();
      const d = ctx.createDelay(4), hp = bq(ctx, 'highpass', 280), lp = bq(ctx, 'lowpass', 3800);
      const sat = ctx.createWaveShaper(); sat.curve = softClipCurve(1.2); sat.oversample = 'none';
      const fb = ctx.createGain(); fb.gain.value = 0.4;
      input.connect(d); d.connect(hp).connect(lp).connect(sat).connect(fb).connect(d);
      d.connect(output);
      let beats = 0.75;
      return {
        input, output,
        apply(v) { glide(output.gain, Math.min(1, v * 1.5) * 0.85, ctx, 0.03); glide(fb.gain, 0.22 + 0.5 * v, ctx, 0.05); },
        tick(bpm) { glide(d.delayTime, Math.max(0.01, beats * 60 / bpm - cycleLatency(ctx)), ctx, 0.06); },
        dispose() { off(input, d, hp, lp, sat, fb, output); },
      };
    },
  },
  filter: {
    kind: 'insert', tail: 0.1, mix: v => clamp(Math.abs(v) / 0.04, 0, 1),
    build(ctx) {
      const input = ctx.createGain(), output = ctx.createGain();
      const nyq = ctx.sampleRate / 2 - 200;
      const lp = bq(ctx, 'lowpass', nyq, 0), hp = bq(ctx, 'highpass', 10, 0);
      input.connect(hp).connect(lp).connect(output);
      return {
        input, output,
        apply(v) {
          const a = Math.abs(v), q = 1 + 7 * a;   // resonance in dB rises with the sweep
          if (v < 0) { glide(lp.frequency, Math.min(nyq, 20000 * Math.pow(180 / 20000, a)), ctx, 0.02); glide(hp.frequency, 10, ctx, 0.02); }
          else { glide(hp.frequency, 18 * Math.pow(7000 / 18, a), ctx, 0.02); glide(lp.frequency, nyq, ctx, 0.02); }
          glide(lp.Q, v < 0 ? q : 0, ctx, 0.03); glide(hp.Q, v > 0 ? q : 0, ctx, 0.03);
        },
        dispose() { off(input, hp, lp, output); },
      };
    },
  },
  crush: {
    kind: 'insert', tail: 0.1, mix: v => clamp(v / 0.05, 0, 1),
    build(ctx) {
      const c = new Crusher(ctx), output = ctx.createGain();
      const lp = bq(ctx, 'lowpass', 16000, 0); c.output.connect(lp).connect(output);
      let last = '';
      return {
        input: c.input, output,
        apply(v) {
          const n = Math.round(1 + v * v * 22), bits = Math.round(16 - v * 11), k = n + '|' + bits;
          if (k !== last) { last = k; c.set(n, bits); }
        },
        dispose() { c.dispose(); off(lp, output); },
      };
    },
  },
  gate: {
    kind: 'insert', tail: 0.1, mix: v => clamp(v / 0.04, 0, 1),
    build(ctx, unit) {
      const input = ctx.createGain(), output = ctx.createGain(), depth = ctx.createGain();
      input.connect(output);
      // one beat = 1 s of buffer holding four 1/16 pulses with soft (raised-cosine) edges
      const sr = ctx.sampleRate, buf = ctx.createBuffer(1, sr, sr), d = buf.getChannelData(0);
      const pulse = sr / 4, open = pulse * 0.55, edge = Math.round(sr * 0.012);
      for (let i = 0; i < sr; i++) {
        const p = i % pulse;
        let g = p < open ? 1 : 0;
        if (p < edge) g = 0.5 - 0.5 * Math.cos(Math.PI * p / edge);
        else if (p >= open && p < open + edge) g = 0.5 + 0.5 * Math.cos(Math.PI * (p - open) / edge);
        d[i] = g;
      }
      let src = null, rate = 2, phase = 0, lastT = ctx.currentTime;
      const start = (offset, at) => {
        const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.playbackRate.value = rate;
        s.connect(depth); s.start(at, clamp(offset, 0, 0.9999));
        if (src) { try { src.stop(at); } catch (e) { /* */ } }
        src = s; phase = offset; lastT = at;
      };
      depth.connect(output.gain);
      const deckBeat = () => {
        const dk = unit.deck, s = dk?.state;
        if (!s?.loaded || !(s.baseBpm > 0)) return null;
        const b = 60 / s.baseBpm, x = (s.position - s.beatOffset) / b;
        return x - Math.floor(x);
      };
      start(deckBeat() ?? 0, ctx.currentTime);
      return {
        input, output,
        apply(v) { glide(output.gain, 1 - v, ctx, 0.01); glide(depth.gain, v, ctx, 0.01); },
        tick(bpm) {
          const now = ctx.currentTime;
          phase = (phase + (now - lastT) * rate) % 1; lastT = now;
          const want = bpm / 60;
          if (Math.abs(want - rate) > 1e-4) { rate = want; src.playbackRate.setValueAtTime(rate, now); }
          // keep the pulses locked to the deck's beat grid (re-phase after seeks, pauses, nudges)
          const db = unit.deck?.state.playing ? deckBeat() : null;
          if (db != null) {
            let err = db - phase; err -= Math.round(err);
            if (Math.abs(err) > 0.04) start(db + rate * 0.01, now + 0.01);
          }
        },
        dispose() { try { src?.stop(); } catch (e) { /* */ } off(input, depth, output); },
      };
    },
  },
  pitch: {
    kind: 'insert', tail: 0.15, mix: v => (Math.round(v * 12) === 0 ? 0 : 1),
    build(ctx) {
      const p = new PitchShifter(ctx, { window: 0.05 });
      return { input: p.input, output: p.output, apply(v) { p.setSemis(Math.round(clamp(v, -1, 1) * 12), 0.03); }, dispose() { p.dispose(); } };
    },
  },
  flanger: {
    kind: 'insert', tail: 0.2, mix: v => clamp(v / 0.05, 0, 1) * 0.5, dryDuck: 1,
    build(ctx) {
      const input = ctx.createGain(), output = ctx.createGain();
      const d = ctx.createDelay(0.05); d.delayTime.value = 0.0042;
      const lfo = ctx.createOscillator(), depth = ctx.createGain(), fb = ctx.createGain();
      lfo.frequency.value = 0.25; depth.gain.value = 0.0014; fb.gain.value = 0.4;
      lfo.connect(depth).connect(d.delayTime); lfo.start();
      input.connect(d).connect(output); d.connect(fb).connect(d);
      return {
        input, output,
        apply(v) { glide(fb.gain, 0.15 + 0.6 * v, ctx, 0.05); glide(depth.gain, 0.0006 + 0.0012 * v, ctx, 0.05); },
        tick(bpm) { glide(lfo.frequency, bpm / 60 / 8, ctx, 0.1); },   // one sweep per 8 beats
        dispose() { try { lfo.stop(); } catch (e) { /* */ } off(input, d, lfo, depth, fb, output); },
      };
    },
  },
  phaser: {
    kind: 'insert', tail: 0.1, mix: v => clamp(v / 0.05, 0, 1) * 0.5, dryDuck: 1,
    build(ctx) {
      const input = ctx.createGain(), output = ctx.createGain();
      const lfo = ctx.createOscillator(), depth = ctx.createGain();
      lfo.frequency.value = 0.5; depth.gain.value = 400; lfo.start(); lfo.connect(depth);
      const stages = [];
      let prev = input;
      for (let i = 0; i < 6; i++) {
        const ap = bq(ctx, 'allpass', 700 + i * 90, 0.6);
        depth.connect(ap.frequency); prev.connect(ap); prev = ap; stages.push(ap);
      }
      prev.connect(output);
      return {
        input, output,
        apply(v) { glide(depth.gain, 250 + 450 * v, ctx, 0.05); },
        tick(bpm) { glide(lfo.frequency, bpm / 60 / 4, ctx, 0.1); },   // one sweep per 4 beats
        dispose() { try { lfo.stop(); } catch (e) { /* */ } off(input, lfo, depth, ...stages, output); },
      };
    },
  },
};

// ------------------------------------------------------------------ slot

class Slot {
  constructor(unit, name, def) {
    this.unit = unit; this.name = name; this.def = def; this.ctx = unit.ctx;
    const ctx = this.ctx;
    this.input = ctx.createGain(); this.output = ctx.createGain();
    this.dry = ctx.createGain(); this.send = ctx.createGain(); this.ret = ctx.createGain();
    this.send.gain.value = 0; this.ret.gain.value = 0;
    if (def.kind === 'insert') this.send.gain.value = 1;
    else this.ret.gain.value = 1;
    this.proc = def.build(ctx, unit);
    this.input.connect(this.dry).connect(this.output);
    this.input.connect(this.send).connect(this.proc.input);
    this.proc.output.connect(this.ret).connect(this.output);
    this.proc.tick?.(unit.bpm());
    this.live = false;
  }
  /** v = effective amount (0 when off). Exact unity dry / exact zero wet when v is 0. */
  apply(v) {
    const ctx = this.ctx, def = this.def;
    if (v !== 0) this.proc.apply(v);
    if (def.kind === 'insert') {
      const w = v === 0 ? 0 : def.mix(v);
      glide(this.ret.gain, w, ctx, XF_TAU, true);
      glide(this.dry.gain, 1 - w * (def.dryDuck ?? 1), ctx, XF_TAU, true);
    } else {
      glide(this.send.gain, v === 0 ? 0 : 1, ctx, XF_TAU, true);
    }
  }
  dispose() { this.proc.dispose(); off(this.input, this.dry, this.send, this.ret, this.output); }
}

// ------------------------------------------------------------------ one deck

class DeckUnit {
  constructor(rack, i) {
    this.rack = rack; this.index = i; this.ctx = rack.ctx;
    this.channel = rack.engine.mixer.channels[i];
    this.names = DECK_FX.slice();
    this._amt = {}; this._on = {}; this._slots = {}; this._kill = {};
    for (const n of DECK_FX) { this._amt[n] = 0; this._on[n] = true; }
    this._stemLv = { vocal: 1, melody: 1, bass: 1, drums: 1 };
    this._solo = null; this._mode = 'full';
    const unit = this;
    this.stems = {
      set(stem, v) { if (!STEMS.includes(stem) || !Number.isFinite(+v)) return; unit._stemLv[stem] = clamp(+v, 0, 1); unit._mode = 'custom'; unit._applyStems(); },
      get(stem) { return unit._stemLv[stem]; },
      solo(stem) { unit._solo = STEMS.includes(stem) ? stem : null; unit._applyStems(); },
      get soloed() { return unit._solo; },
      mode(m) {
        if (m === undefined) return unit._mode;
        if (!['full', 'acapella', 'instrumental'].includes(m)) return unit._mode;
        unit._mode = m; unit._solo = null;
        const lv = m === 'acapella' ? { vocal: 1, melody: 0, bass: 0, drums: 0 } : m === 'instrumental' ? { vocal: 0, melody: 1, bass: 1, drums: 1 } : { vocal: 1, melody: 1, bass: 1, drums: 1 };
        Object.assign(unit._stemLv, lv);
        unit._applyStems();
        rackEmit(unit, 'stems');
        return m;
      },
      levels: () => ({ ...unit._stemLv }),
    };
    this.slicer = makeSlicer(this);
  }
  get deck() { return this.rack.engine.decks[this.index]; }
  bpm() { const b = this.deck?.state?.bpm; return b > 20 && b < 400 ? b : 120; }

  set(name, v) {
    if (!DECK_FX.includes(name)) return;
    v = Number(v); if (!Number.isFinite(v)) return;
    v = BIPOLAR.has(name) ? clamp(v, -1, 1) : clamp(v, 0, 1);
    if (Math.abs(v) < 1e-4) v = 0;
    this._amt[name] = v;
    this._update(name);
    rackEmit(this, name);
  }
  get(name) { return this._amt[name] ?? 0; }
  setOn(name, on) { if (!DECK_FX.includes(name)) return; this._on[name] = !!on; this._update(name); rackEmit(this, name); }
  isOn(name) { return !!this._on[name]; }
  /** Effective amount actually applied (0 when switched off). */
  effective(name) { return this._on[name] ? this._amt[name] : 0; }
  /** Names of effects currently in the signal path (including ringing tails). */
  get liveSlots() { return ORDER.filter(n => this._slots[n]); }

  tapeStop(seconds) {
    const d = this.deck; if (!d?.state.loaded) return;
    if (d.state.playing) d.brake(Number.isFinite(seconds) ? seconds : clamp(2 * 60 / this.bpm(), 0.4, 2));
    else d.play();
  }

  /** Reset everything (amounts 0, on, stems full). */
  reset() { for (const n of DECK_FX) { this._amt[n] = 0; this._on[n] = true; this._update(n); } this.stems.mode('full'); }

  _update(name) {
    const v = this.effective(name);
    let s = this._slots[name];
    if (v !== 0) {
      clearTimeout(this._kill[name]); this._kill[name] = 0;
      if (!s) { s = this._slots[name] = new Slot(this, name, DEFS[name]); this._rewire(); }
      s.apply(v);
    } else if (s) {
      s.apply(0);
      if (!this._kill[name]) this._kill[name] = setTimeout(() => this._retire(name), (DEFS[name].tail + 0.15) * 1000);
    }
  }

  _retire(name) {
    this._kill[name] = 0;
    const s = this._slots[name];
    if (!s) return;
    if (name === 'stems' ? !this._stemsIdle() : this.effective(name) !== 0) return;
    delete this._slots[name];
    this._rewire();
    s.dispose();
  }

  _stemsIdle() { return !this._solo && STEMS.every(s => this._stemLv[s] >= 0.999); }

  _applyStems() {
    const idle = this._stemsIdle();
    let s = this._slots.stems;
    if (!idle) {
      clearTimeout(this._kill.stems); this._kill.stems = 0;
      if (!s) { s = this._slots.stems = makeStemSlot(this); this._rewire(); }
      for (const st of STEMS) s.split.setLevel(st, this._solo ? (st === this._solo ? 1 : 0) : this._stemLv[st]);
      glide(s.wet.gain, 1, this.ctx, XF_TAU, true); glide(s.dry.gain, 0, this.ctx, XF_TAU, true);
    } else if (s) {
      for (const st of STEMS) s.split.setLevel(st, 1);
      glide(s.wet.gain, 0, this.ctx, XF_TAU, true); glide(s.dry.gain, 1, this.ctx, XF_TAU, true);
      if (!this._kill.stems) this._kill.stems = setTimeout(() => this._retire('stems'), 250);
    }
  }

  /** fxIn → live slots in ORDER → fxOut. Called in one task, so the swap is sample-aligned. */
  _rewire() {
    const ch = this.channel;
    off(ch.fxIn);
    for (const n of ORDER) { const s = this._slots[n]; if (s) off(s.output); }
    let prev = ch.fxIn;
    for (const n of ORDER) { const s = this._slots[n]; if (s) { prev.connect(s.input); prev = s.output; } }
    prev.connect(ch.fxOut);
  }

  tick() {
    const bpm = this.bpm();
    for (const n of ORDER) this._slots[n]?.proc?.tick?.(bpm);
  }

  dispose() {
    for (const n of Object.keys(this._slots)) { clearTimeout(this._kill[n]); this._slots[n].dispose(); }
    this._slots = {};
    this._rewire();
  }
}

function makeStemSlot(unit) {
  const ctx = unit.ctx, input = ctx.createGain(), output = ctx.createGain();
  const dry = ctx.createGain(), wet = ctx.createGain(); wet.gain.value = 0;
  const split = createStemSplit(ctx);
  input.connect(dry).connect(output);
  input.connect(split.input); split.output.connect(wet).connect(output);
  return { input, output, dry, wet, split, proc: null, dispose() { split.dispose(); off(input, dry, wet, output); } };
}

// ------------------------------------------------------------------ slicer
// arm(beats 1|2|4) picks the slice window size; trigger(slot 0..7, down) plays slice `slot`
// of the current window (the N-beat block the playhead is in) as a held mini-loop. The deck
// runs a slip ghost meanwhile, so on release playback continues where it would have been.

function makeSlicer(unit) {
  let beats = 0, held = [], winStart = 0;
  const api = {
    get active() { return beats > 0; },
    get beats() { return beats; },
    get held() { return held.slice(); },
    arm(b) {
      b = Number(b);
      if (![1, 2, 4, 8].includes(b)) { api.disarm(); return; }
      beats = b; rackEmit(unit, 'slicer');
    },
    disarm() { while (held.length) api.trigger(held[held.length - 1], false); beats = 0; rackEmit(unit, 'slicer'); },
    /** Window [start, end) and slice length in seconds, or null without a loaded deck. */
    window() {
      const d = unit.deck, s = d?.state;
      if (!s?.loaded || !beats) return null;
      const bl = s.baseBpm > 0 ? 60 / s.baseBpm : 0.5, o = s.baseBpm > 0 ? s.beatOffset : 0, w = bl * beats;
      const pos = held.length ? null : s.position;
      if (pos != null) winStart = o + Math.floor((pos - o) / w) * w;
      return { start: winStart, end: winStart + w, len: w / 8 };
    },
    trigger(slot, down) {
      slot = Math.round(Number(slot));
      const d = unit.deck;
      if (!d?.sliceHold || !(slot >= 0 && slot < 8)) return;
      if (down) {
        if (!beats || !d.state.loaded) return;
        const w = api.window(); if (!w) return;
        held = held.filter(x => x !== slot).concat(slot);
        const a = Math.max(0, w.start + slot * w.len);
        d.sliceHold(a, a + w.len);
      } else {
        if (!held.includes(slot)) return;
        held = held.filter(x => x !== slot);
        if (held.length) {
          const w = api.window(), k = held[held.length - 1], a = Math.max(0, w.start + k * w.len);
          d.sliceHold(a, a + w.len);
        } else d.sliceRelease();
      }
      rackEmit(unit, 'slicer');
    },
  };
  return api;
}

// ------------------------------------------------------------------ rack

function rackEmit(unit, what) { for (const fn of unit.rack._subs) { try { fn(unit.index, what); } catch (e) { console.error('[deckfx]', e); } } }

export function createDeckFx(engine) {
  const rack = { engine, ctx: engine.ctx, _subs: new Set() };
  rack.decks = engine.mixer.channels.map((_, i) => new DeckUnit(rack, i));
  // EQ rebuilds (NaN guard) only touch fxOut's outputs, so our insert survives them.
  const timer = setInterval(() => { for (const u of rack.decks) { try { u.tick(); } catch (e) { console.error('[deckfx] tick', e); } } }, TICK_MS);
  rack.names = DECK_FX.slice();
  /** Subscribe to changes: fn(deckIndex, what) where what is an effect name, 'stems' or 'slicer'. */
  rack.onChange = fn => { rack._subs.add(fn); return () => rack._subs.delete(fn); };
  rack.snapshot = () => rack.decks.map(u => ({ amt: { ...u._amt }, on: { ...u._on }, stems: { ...u._stemLv }, mode: u._mode }));
  rack.restore = snap => {
    if (!Array.isArray(snap)) return;
    snap.forEach((x, i) => {
      const u = rack.decks[i]; if (!u || !x) return;
      for (const n of DECK_FX) { if (x.on && n in x.on) u.setOn(n, x.on[n]); if (x.amt && n in x.amt) u.set(n, x.amt[n]); }
      if (x.mode === 'acapella' || x.mode === 'instrumental') u.stems.mode(x.mode);
      else if (x.stems) for (const s of STEMS) if (s in x.stems) u.stems.set(s, x.stems[s]);
    });
  };
  rack.dispose = () => { clearInterval(timer); rack.decks.forEach(u => u.dispose()); };
  engine.deckFx = rack;
  return rack;
}
