// Beat FX unit: twelve tempo-synced effects that insert on one channel or on the
// master. Every time constant is derived from the master tempo (engine.masterTempo(),
// 120 BPM without one) and the selected beat value; LFOs and gates are phase-locked
// to the master deck's beat grid.
//
// Insert point (one per possible target, created up front):
//   beatIn ─ direct ───────────────────────────────────────→ beatOut
//   beatIn ─ send → fxIn → procSend → [processor] → procWet → fxOut → ret → beatOut
//
// direct is exactly 1 while the unit is off, so an idle insert is transparent.
// Echo / reverb style processors keep their wet open after OFF so tails ring out;
// insert style processors (filter, trans, roll...) crossfade back to dry.

import { clamp } from '../core/util.js';
import { glide, cycleLatency, reverbIR, softClipCurve, PitchShifter, Crusher } from './colorfx.js';

export const BEAT_STEPS = [1 / 16, 1 / 8, 1 / 4, 1 / 2, 3 / 4, 1, 2, 4, 8, 16];
const FRACTIONS = { 0.0625: '1/16', 0.125: '1/8', 0.25: '1/4', 0.5: '1/2', 0.75: '3/4' };
export const beatName = b => FRACTIONS[b] || String(b);
const mod = (a, n) => ((a % n) + n) % n;
const XF = 0.008;  // crossfade time constant for engage / disengage

/**
 * Beat clock: where we are in the master deck's beat grid, in beats, at ctx time.
 * Falls back to a free-running clock at the unit's tempo when no deck leads.
 */
export class Clock {
  constructor(engine) { this.engine = engine; this.t0 = engine.ctx.currentTime; }
  bpm() { return this.engine.masterTempo()?.bpm || 120; }
  beatSec() { return 60 / this.bpm(); }
  /** Position in beats at ctx.currentTime (master grid when it is playing forwards). */
  beats() {
    const m = this.engine.masterTempo(), ctx = this.engine.ctx;
    const d = m && this.engine.decks[m.deck];
    if (d && d.state.playing && d.state.baseBpm > 0 && d.state.rate > 0) {
      return (d.state.position - d.state.beatOffset) / (60 / d.state.baseBpm);
    }
    return (ctx.currentTime - this.t0) / this.beatSec();
  }
  /** ctx time of the next multiple of `grid` beats (now, if we are within 5 ms of one). */
  next(grid) {
    const now = this.engine.ctx.currentTime, p = this.beats(), bs = this.beatSec();
    const dt = (mod(-p, grid)) * bs;
    return dt < 0.005 || grid - dt / bs < 0.005 / bs ? now : now + dt;
  }
}

/**
 * A control signal that loops one cycle of `shape(x, periodSec)` (x 0..1) every
 * `periodBeats`, phase-locked to the beat clock. Resynced when tempo or period change.
 */
class SyncedLfo {
  constructor(ctx, clock, shape) {
    this.ctx = ctx; this.clock = clock; this.shape = shape;
    this.out = ctx.createGain();
    this.src = null; this.key = '';
  }
  sync(periodBeats, force = false) {
    const ctx = this.ctx, bs = this.clock.beatSec(), period = periodBeats * bs;
    const key = `${periodBeats}|${bs.toFixed(5)}`;
    if (!force && key === this.key && this.src) return;
    this.key = key;
    const n = Math.max(256, Math.min(ctx.sampleRate, Math.round(period * ctx.sampleRate)));
    const buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = this.shape(i / n, period);
    const src = ctx.createBufferSource();
    src.buffer = buf; src.loop = true; src.playbackRate.value = buf.duration / period;
    src.connect(this.out);
    const t = ctx.currentTime + 0.01;
    const cyc = mod((this.clock.beats() + 0.01 / bs) / periodBeats, 1);
    src.start(t, cyc * buf.duration);
    if (this.src) { const old = this.src; old.stop(t); old.onended = () => old.disconnect(); }
    this.src = src;
  }
  stop() { if (this.src) { try { this.src.stop(); } catch (e) { /* stopped */ } this.src = null; this.key = ''; } }
}

const sine01 = x => 0.5 - 0.5 * Math.cos(2 * Math.PI * x);
const tri01 = x => (x < 0.5 ? 2 * x : 2 - 2 * x);
/** 50 % gate with 1.5 ms edges (no clicks), open on the beat. */
const gate01 = (x, period) => {
  const e = Math.min(0.1, 0.0015 / period);
  if (x < e) return x / e;
  if (x < 0.5) return 1;
  if (x < 0.5 + e) return 1 - (x - 0.5) / e;
  return 0;
};

/**
 * Feedback delay line whose repeats land exactly every `setTime` seconds. Chromium
 * makes a DelayNode that sits in a cycle one render quantum (q) longer than its
 * delayTime (measured: first repeat and loop period both T + q), so it is set to T − q.
 *   input → sum → delay(T − q) → [taps]   ·   fb → sum
 */
function delayLoop(ctx, maxSec) {
  const q = cycleLatency(ctx);
  const input = ctx.createGain(), sum = ctx.createGain(), delay = ctx.createDelay(maxSec), fb = ctx.createGain();
  input.connect(sum).connect(delay); fb.connect(sum);
  return {
    input, delay, fb, q,
    setTime(t, tau = 0.03) { glide(delay.delayTime, Math.max(q, t - q), ctx, tau); },
  };
}

/**
 * Processor definitions. build(ctx, clock) returns
 *   {input, output, setTime(beats, beatSec), setLevel(l), engage?(on), tick?(), dispose()}
 * and the definition says how the insert mixes when ON:
 *   dry(l) direct gain, wet(l) processor output gain, tail (s) kept alive after OFF/replace,
 *   listen: keep feeding the processor while OFF (roll needs the recent past).
 */
const ROLL_SEAM = 0.005;   // roll loop seam crossfade (s)

const TYPES = {
  echo: {
    tail: 14, dry: () => 1, wet: l => l,
    build(ctx) {
      const input = ctx.createGain(), L = delayLoop(ctx, 20), hp = ctx.createBiquadFilter(), lp = ctx.createBiquadFilter();
      hp.type = 'highpass'; hp.frequency.value = 180; lp.type = 'lowpass'; lp.frequency.value = 5500;
      input.connect(L.input); L.delay.connect(hp).connect(lp); lp.connect(L.fb);
      return {
        input, output: lp,
        setTime(b, bs) { L.setTime(clamp(b * bs, 0.01, 19)); },
        setLevel(l) { glide(L.fb.gain, 0.42 + 0.28 * l, ctx, 0.05); },
        dispose() { input.disconnect(); lp.disconnect(); L.fb.disconnect(); },
      };
    },
  },

  pingpong: {
    // Left repeats at T, 3T, 5T…, right at 2T, 4T…, each one `fb` quieter. Built as two
    // independent single-delay loops of period 2T (a cycle with two DelayNodes does not
    // keep exact time in Chromium), fed by plain pre-delays of T and 2T.
    tail: 14, dry: () => 1, wet: l => l,
    build(ctx) {
      const input = ctx.createGain(), mono = ctx.createGain(), tone = ctx.createBiquadFilter();
      mono.channelCount = 1; mono.channelCountMode = 'explicit';
      tone.type = 'lowpass'; tone.frequency.value = 6500;
      const preL = ctx.createDelay(20), preR = ctx.createDelay(20), inR = ctx.createGain();
      const L = delayLoop(ctx, 40), R = delayLoop(ctx, 40), merge = ctx.createChannelMerger(2), out = ctx.createGain();
      input.connect(mono).connect(tone);
      tone.connect(preL); tone.connect(inR).connect(preR);
      preL.connect(L.input); L.delay.connect(L.fb); preL.connect(merge, 0, 0); L.delay.connect(merge, 0, 0);
      preR.connect(R.input); R.delay.connect(R.fb); R.delay.connect(merge, 0, 1); preR.connect(merge, 0, 1);
      merge.connect(out);
      return {
        input, output: out,
        setTime(b, bs) {
          const t = clamp(b * bs, 0.01, 9.5);
          glide(preL.delayTime, t - L.q, ctx, 0.03); glide(preR.delayTime, 2 * t - L.q, ctx, 0.03);
          L.setTime(2 * t); R.setTime(2 * t);
        },
        setLevel(l) {
          const fb = 0.4 + 0.3 * l;
          glide(inR.gain, fb, ctx, 0.05); glide(L.fb.gain, fb * fb, ctx, 0.05); glide(R.fb.gain, fb * fb, ctx, 0.05);
        },
        dispose() { input.disconnect(); out.disconnect(); L.fb.disconnect(); R.fb.disconnect(); },
      };
    },
  },

  delay: {
    tail: 8, dry: () => 1, wet: l => l,
    build(ctx) {
      const input = ctx.createGain(), L = delayLoop(ctx, 20);
      L.fb.gain.value = 0.18;
      input.connect(L.input); L.delay.connect(L.fb);
      return {
        input, output: L.delay,
        setTime(b, bs) { L.setTime(clamp(b * bs, 0.01, 19)); },
        setLevel() {},
        dispose() { input.disconnect(); L.delay.disconnect(); L.fb.disconnect(); },
      };
    },
  },

  reverb: {
    tail: 9, dry: () => 1, wet: l => 1.4 * l,
    build(ctx) {
      // The beat value sets the decay; a new size builds a second tank and crossfades.
      const input = ctx.createGain(), hp = ctx.createBiquadFilter(), out = ctx.createGain();
      hp.type = 'highpass'; hp.frequency.value = 220;
      input.connect(hp);
      let tank = null, size = 0, timer = 0;
      const build = sec => {
        const conv = ctx.createConvolver(), feed = ctx.createGain();
        conv.buffer = reverbIR(ctx, sec, { bright: 0.55, predelay: 0.02 });
        feed.gain.value = 0;
        hp.connect(feed).connect(conv).connect(out);
        glide(feed.gain, 1, ctx, 0.02);
        if (tank) {
          const old = tank; glide(old.feed.gain, 0, ctx, 0.02, true);
          setTimeout(() => { old.feed.disconnect(); old.conv.disconnect(); }, (old.sec + 0.5) * 1000);
        }
        tank = { conv, feed, sec };
      };
      return {
        input, output: out,
        setTime(b, bs) {
          const sec = Math.round(clamp(b * bs * 2, 0.7, 8) * 10) / 10;
          if (sec === size) return;
          size = sec;
          clearTimeout(timer);
          if (!tank) build(sec); else timer = setTimeout(() => build(sec), 120);
        },
        setLevel() {},
        dispose() { clearTimeout(timer); input.disconnect(); out.disconnect(); },
      };
    },
  },

  flanger: {
    // Feed-forward comb (a feedback loop would pick up the cycle's 128-sample latency
    // and smear the comb): two swept taps, the second inverted for deeper "jet" notches.
    tail: 0.1, dry: l => 1 - 0.5 * l, wet: l => 0.5 * l + 0.05,
    build(ctx, clock) {
      const input = ctx.createGain(), d1 = ctx.createDelay(0.05), d2 = ctx.createDelay(0.05), depth = ctx.createGain();
      const t2 = ctx.createGain(), out = ctx.createGain();
      const lfo = new SyncedLfo(ctx, clock, tri01);
      d1.delayTime.value = 0.0006; d2.delayTime.value = 0.0012; depth.gain.value = 0.006;
      lfo.out.connect(depth); depth.connect(d1.delayTime); depth.connect(d2.delayTime);
      input.connect(d1).connect(out); input.connect(d2).connect(t2).connect(out);
      t2.gain.value = -0.35;
      let beats = 1;
      return {
        input, output: out,
        setTime(b) { beats = b; lfo.sync(b); },
        setLevel(l) { glide(t2.gain, -0.2 - 0.3 * l, ctx, 0.05); },
        engage(on) { if (on) lfo.sync(beats, true); },
        tick() { lfo.sync(beats); },
        dispose() { lfo.stop(); input.disconnect(); out.disconnect(); },
      };
    },
  },

  phaser: {
    tail: 0.1, dry: l => 1 - 0.5 * l, wet: l => 0.5 * l + 0.05,
    build(ctx, clock) {
      // 8 all-pass stages swept exponentially (LFO → detune) give four moving notches
      // against the dry; no feedback loop, for the same reason as the flanger.
      const input = ctx.createGain(), sweep = ctx.createGain();
      const lfo = new SyncedLfo(ctx, clock, sine01);
      sweep.gain.value = 4200;
      lfo.out.connect(sweep);
      let prev = input;
      for (let i = 0; i < 8; i++) {
        const ap = ctx.createBiquadFilter();
        ap.type = 'allpass'; ap.frequency.value = 320; ap.Q.value = 0.6; ap.detune.value = -600;
        sweep.connect(ap.detune);
        prev.connect(ap); prev = ap;
      }
      let beats = 1;
      return {
        input, output: prev,
        setTime(b) { beats = b; lfo.sync(b); },
        setLevel() {},
        engage(on) { if (on) lfo.sync(beats, true); },
        tick() { lfo.sync(beats); },
        dispose() { lfo.stop(); input.disconnect(); prev.disconnect(); },
      };
    },
  },

  filter: {
    tail: 0.1, dry: l => 1 - l, wet: l => l,
    build(ctx, clock) {
      const input = ctx.createGain(), f1 = ctx.createBiquadFilter(), f2 = ctx.createBiquadFilter(), sweep = ctx.createGain();
      const lfo = new SyncedLfo(ctx, clock, sine01);
      f1.type = f2.type = 'lowpass'; f1.frequency.value = f2.frequency.value = 260;
      f1.Q.value = 5; f2.Q.value = 0.7;
      sweep.gain.value = 5600;  // 260 Hz … ~6.4 kHz
      lfo.out.connect(sweep); sweep.connect(f1.detune); sweep.connect(f2.detune);
      input.connect(f1).connect(f2);
      let beats = 1;
      return {
        input, output: f2,
        setTime(b) { beats = b; lfo.sync(b); },
        setLevel() {},
        engage(on) { if (on) lfo.sync(beats, true); },
        tick() { lfo.sync(beats); },
        dispose() { lfo.stop(); input.disconnect(); f2.disconnect(); },
      };
    },
  },

  trans: {
    tail: 0.05, dry: () => 0, wet: () => 1,
    build(ctx, clock) {
      const input = ctx.createGain(), gate = ctx.createGain(), depth = ctx.createGain();
      const lfo = new SyncedLfo(ctx, clock, gate01);
      lfo.out.connect(depth).connect(gate.gain);
      input.connect(gate);
      let beats = 1;
      return {
        input, output: gate,
        setTime(b) { beats = b; lfo.sync(b); },
        // gain = (1 − depth) + depth · gate
        setLevel(l) { glide(gate.gain, 1 - l, ctx, 0.01); glide(depth.gain, l, ctx, 0.01); },
        engage(on) { if (on) lfo.sync(beats, true); },
        tick() { lfo.sync(beats); },
        dispose() { lfo.stop(); input.disconnect(); gate.disconnect(); },
      };
    },
  },

  roll: {
    // The delay line always holds the last `beats` of audio. Engaging (on the grid)
    // closes its input and feeds it back at unity: that slice repeats exactly.
    tail: 0.05, dry: () => 0, wet: () => 1, listen: true,
    build(ctx, clock) {
      const input = ctx.createGain(), inGate = ctx.createGain(), L = delayLoop(ctx, 20), out = ctx.createGain();
      L.fb.gain.value = 0;
      input.connect(inGate).connect(L.input); L.delay.connect(L.fb); L.delay.connect(out);
      let beats = 1, len = 0.5, engaged = false;
      const exactLen = (b, bs) => Math.round(clamp(b * bs, 0.005, 19) * ctx.sampleRate) / ctx.sampleRate;
      return {
        input, output: out,
        setTime(b, bs) {
          beats = b; len = exactLen(b, bs);
          const at = engaged ? clock.next(Math.min(b, 0.25)) : ctx.currentTime;
          L.delay.delayTime.cancelScheduledValues(at);
          L.delay.delayTime.setValueAtTime(len - L.q, at);
        },
        setLevel() {},
        engage(on) {
          const at = on ? clock.next(Math.min(beats, 0.25)) : ctx.currentTime;
          engaged = on;
          for (const [p, v] of [[inGate.gain, on ? 0 : 1], [L.fb.gain, on ? 1 : 0]]) {
            p.cancelScheduledValues(at);
            if (on) {
              // Close the input and open the feedback with a short complementary ramp: the slice
              // written meanwhile is a crossfade from the live audio into the slice start, so the
              // loop seam is continuous (a hard switch clicked on every repeat: 2nd-difference
              // 0.2 on a 110/220 Hz tone vs 0.0002 clean).
              p.setValueAtTime(1 - v, at);
              p.linearRampToValueAtTime(v, at + ROLL_SEAM);
            } else {
              // re-arm after the dry has faded back in, so the loop never audibly refills
              p.setValueAtTime(v, at + 0.06);
            }
          }
          return at;
        },
        dispose() { input.disconnect(); out.disconnect(); L.fb.disconnect(); },
      };
    },
  },

  spiral: {
    // Echo whose feedback path runs through a pitch shifter: each repeat climbs.
    tail: 10, dry: () => 1, wet: l => l,
    build(ctx) {
      const input = ctx.createGain(), L = delayLoop(ctx, 20), ps = new PitchShifter(ctx, { window: 0.04 });
      const hp = ctx.createBiquadFilter(), sat = ctx.createWaveShaper();
      hp.type = 'highpass'; hp.frequency.value = 160; sat.curve = softClipCurve(1.3);
      ps.setSemis(2.5, 0.001);
      input.connect(L.input); L.delay.connect(ps.input); ps.output.connect(hp).connect(sat); sat.connect(L.fb);
      return {
        input, output: sat,
        setTime(b, bs) { L.setTime(clamp(b * bs - ps.latency, 0.008, 19)); },
        setLevel(l) { glide(L.fb.gain, 0.55 + 0.25 * l, ctx, 0.05); },
        dispose() { ps.dispose(); input.disconnect(); sat.disconnect(); L.fb.disconnect(); },
      };
    },
  },

  crush: {
    // Crushed and clean alternate every half cycle, so the grit pumps with the beat.
    tail: 0.05, dry: () => 0, wet: () => 1,
    build(ctx, clock) {
      const input = ctx.createGain(), cr = new Crusher(ctx), wg = ctx.createGain(), dg = ctx.createGain(), inv = ctx.createGain();
      const lfo = new SyncedLfo(ctx, clock, gate01), out = ctx.createGain();
      wg.gain.value = 0; dg.gain.value = 1; inv.gain.value = -1;
      lfo.out.connect(wg.gain); lfo.out.connect(inv).connect(dg.gain);
      input.connect(cr.input); cr.output.connect(wg).connect(out);
      input.connect(dg).connect(out);
      let beats = 1;
      return {
        input, output: out,
        setTime(b) { beats = b; lfo.sync(b); },
        setLevel(l) { cr.set(2 + Math.round(22 * l * l), 11 - 7 * l); },
        engage(on) { if (on) lfo.sync(beats, true); },
        tick() { lfo.sync(beats); },
        dispose() { lfo.stop(); cr.dispose(); input.disconnect(); out.disconnect(); },
      };
    },
  },

  pitch: {
    // Engaging glides the pitch up over the beat value (a synced build); level = interval.
    tail: 0.1, dry: () => 0, wet: () => 1,
    build(ctx) {
      const ps = new PitchShifter(ctx);
      let len = 0.5, level = 0.5, on = false;
      return {
        input: ps.input, output: ps.output,
        setTime(b, bs) { len = b * bs; },
        setLevel(l) { level = l; if (on) ps.setSemis(12 * l, 0.05); },
        engage(down) {
          on = down;
          if (down) { ps.setSemis(0, 0.001); ps.rampSemis(12 * level, len); } else setTimeout(() => { if (!on) ps.setSemis(0, 0.001); }, 80);
        },
        dispose() { ps.dispose(); },
      };
    },
  },
};

/** One insert point; wires itself in place of the straight beatIn → beatOut link. */
class Insert {
  constructor(ctx, inNode, outNode, fxIn, fxOut) {
    this.ctx = ctx;
    this.direct = ctx.createGain(); this.send = ctx.createGain(); this.ret = ctx.createGain();
    this.send.gain.value = 0; this.ret.gain.value = 0;
    inNode.disconnect(outNode);
    inNode.connect(this.direct).connect(outNode);
    inNode.connect(this.send).connect(fxIn);
    fxOut.connect(this.ret).connect(outNode);
  }
  attach(on) { glide(this.send.gain, on ? 1 : 0, this.ctx, XF, true); glide(this.ret.gain, on ? 1 : 0, this.ctx, XF, true); }
  dry(v) { glide(this.direct.gain, v, this.ctx, XF, v === 1 || v === 0); }
}

export function createBeatFx(engine) {
  const ctx = engine.ctx, clock = new Clock(engine);
  const fxIn = ctx.createGain(), fxOut = ctx.createGain();
  const mx = engine.mixer;
  const inserts = {
    master: new Insert(ctx, mx.masterIn, mx.masterOut, fxIn, fxOut),
  };
  mx.channels.forEach((c, i) => { inserts[i] = new Insert(ctx, c.beatIn, c.beatOut, fxIn, fxOut); });

  let proc = null;  // {def, node, send, wet}
  // Fade a processor in only once its (re)started LFO is running (SyncedLfo starts 10 ms ahead).
  const LFO_START = () => ctx.currentTime + 0.012;
  let lastBpm = 0;

  const unit = {
    types: Object.keys(TYPES),
    beatSteps: BEAT_STEPS,
    type: 'echo', beats: 1, target: 'master', level: 0.6, on: false,

    bpm: () => clock.bpm(),
    /** e.g. "1/2 · 234 ms" */
    paramLabel() { return `${beatName(unit.beats)} · ${Math.round(unit.beats * clock.beatSec() * 1000)} ms`; },

    setType(t) {
      if (!TYPES[t] || (t === unit.type && proc)) return;
      unit.type = t;
      install();
    },
    setBeats(b) {
      b = +b || 1;
      // snap to the nearest step (log distance)
      unit.beats = BEAT_STEPS.reduce((a, s) => (Math.abs(Math.log(s / b)) < Math.abs(Math.log(a / b)) ? s : a), BEAT_STEPS[0]);
      proc?.node.setTime(unit.beats, clock.beatSec());
    },
    /** dir −1 | +1: previous / next beat value. */
    stepBeats(dir) {
      const i = BEAT_STEPS.indexOf(unit.beats);
      unit.setBeats(BEAT_STEPS[clamp(i + Math.sign(dir), 0, BEAT_STEPS.length - 1)]);
    },
    setTarget(t) {
      t = t === 'master' || t == null ? 'master' : clamp(Math.round(+t), 0, 3);
      if (t === unit.target) return;
      const old = inserts[unit.target];
      old.attach(false); old.dry(1);
      unit.target = t;
      inserts[t].attach(true);
      applyMix();
    },
    setLevel(l) {
      unit.level = clamp(+l || 0, 0, 1);
      proc.node.setLevel(unit.level);
      applyMix();
    },
    setOn(b) {
      b = !!b;
      if (b === unit.on) return;
      unit.on = b;
      if (b) proc.node.setTime(unit.beats, clock.beatSec());
      const at = proc.node.engage?.(b);
      applyMix(b ? at ?? LFO_START() : at);
    },
    setOnMomentary(down) { unit.setOn(down); },
  };

  /** Apply dry/send/wet for the current state; `at` delays an engage to a grid point. */
  function applyMix(at) {
    const { def, send, wet } = proc, l = unit.level, on = unit.on, ins = inserts[unit.target];
    const go = () => {
      ins.dry(on ? def.dry(l) : 1);
      glide(send.gain, on || def.listen ? 1 : 0, ctx, XF, true);
      if (on || def.tail < 1) glide(wet.gain, on ? def.wet(l) : 0, ctx, XF, !on);
    };
    if (at && at > ctx.currentTime + 0.002) {
      // schedule the crossfade to start right on the grid point
      const t = at - 0.002;
      const sched = (p, v, exact) => { p.cancelScheduledValues(t); p.setTargetAtTime(v, t, XF); if (exact) p.setValueAtTime(v, t + XF * 9); };
      sched(ins.direct.gain, on ? def.dry(l) : 1, true);
      sched(send.gain, 1, true);
      sched(wet.gain, on ? def.wet(l) : 0, !on);
    } else go();
  }

  function install() {
    const old = proc;
    if (old) {
      if (unit.on) old.node.engage?.(false);
      glide(old.send.gain, 0, ctx, XF, true);
      if (old.def.tail < 1) glide(old.wet.gain, 0, ctx, XF, true);
      setTimeout(() => { old.node.dispose(); old.send.disconnect(); old.wet.disconnect(); }, (old.def.tail + 0.3) * 1000);
    }
    const def = TYPES[unit.type], node = def.build(ctx, clock);
    const send = ctx.createGain(), wet = ctx.createGain();
    send.gain.value = 0; wet.gain.value = 0;
    fxIn.connect(send).connect(node.input);
    node.output.connect(wet).connect(fxOut);
    proc = { def, node, send, wet };
    node.setTime(unit.beats, clock.beatSec());
    node.setLevel(unit.level);
    const at = unit.on ? node.engage?.(true) ?? LFO_START() : undefined;
    applyMix(at);
  }

  inserts.master.attach(true);
  install();

  // Follow the master tempo: delay times and LFO rates track BPM changes.
  setInterval(() => {
    const bpm = clock.bpm();
    if (Math.abs(bpm - lastBpm) > 0.01) { lastBpm = bpm; proc.node.setTime(unit.beats, clock.beatSec()); }
    if (unit.on) proc.node.tick?.();
  }, 150);

  return unit;
}
