// Four-channel DJ mixer: trim, 3-band EQ / isolator, colour-FX and beat-FX insert
// points, channel faders, crossfader, master limiter, headphone cue.
//
// Channel:  input → trim → fxIn … fxOut (deck remix FX) → EQ (eq | isolator, crossfaded) → colorIn … colorOut
//           → fader → crossfader → beatIn … beatOut → master bus
//           colorOut → cue send → cue bus,   colorOut → pre-fader level meters
// Master:   master bus → masterIn … masterOut → master level → limiter|bypass → output
//           output → destination (normal) | split-cue merger, recorder tap, meters
// Phones:   (cue bus · cueMix) + (output · 1 − cueMix) → cue level → second device (setSinkId)

import { settings } from '../core/store.js';
import { clamp, dbToGain, gainToDb } from '../core/util.js';
import { bus, toast } from '../core/bus.js';
import { num } from './guard.js';

const TAU = 0.006;                         // de-zipper for gain moves
const EQ_FREQ = { low: 150, mid: 1000, high: 5000 };
const EQ_CUT_DB = 26, EQ_BOOST_DB = 6;
const XOVER_LOW = 250, XOVER_HIGH = 2500;  // isolator crossover points
// Web Audio reads lowpass/highpass Q as resonance in dB (allpass Q is linear), so a
// Butterworth section (Q = 1/√2) is −3.01 dB there.
const BUTTERWORTH_Q_DB = 20 * Math.log10(Math.SQRT1_2);
const BUTTERWORTH_Q = Math.SQRT1_2;
const METER_FFT = 1024;                    // ~21 ms at 48 kHz: covers one animation frame
// Chrome's DynamicsCompressor adds automatic make-up gain; with the settings below it
// lifts everything under the threshold by about this much. Undo it so the limiter is
// level-neutral until it actually limits (measured in .dev tests).
const LIMITER_MAKEUP_DB = 0.86;
const MASTER_HEADROOM = dbToGain(-3);  // see setMasterLevel

const BANDS = ['low', 'mid', 'high'];

function setGain(param, v, ctx, tau = TAU) {
  if (!Number.isFinite(v)) { console.warn('[mixer] dropped a non-finite gain'); return; }
  param.setTargetAtTime(v, ctx.currentTime, tau);
}

/** True if an analyser's current block holds a NaN / Infinity (reuses buf). */
function analyserBad(an, buf) {
  an.getFloatTimeDomainData(buf);
  for (let i = 0; i < buf.length; i++) if (!Number.isFinite(buf[i])) return true;
  return false;
}

/** Stereo peak reader: reuses its buffers, so it is cheap to call every frame. */
class PeakMeter {
  constructor(ctx, source) {
    this.split = ctx.createChannelSplitter(2);
    this.an = [ctx.createAnalyser(), ctx.createAnalyser()];
    this.buf = new Float32Array(METER_FFT);
    this.out = { l: -120, r: -120 };
    source.connect(this.split);
    this.an.forEach((a, i) => { a.fftSize = METER_FFT; this.split.connect(a, i); });
  }
  read() {
    for (let c = 0; c < 2; c++) {
      this.an[c].getFloatTimeDomainData(this.buf);
      let p = 0;
      for (let i = 0; i < this.buf.length; i++) { const v = Math.abs(this.buf[i]); if (v > p) p = v; }
      this.out[c ? 'r' : 'l'] = gainToDb(p);
    }
    return this.out;
  }
}

function biquad(ctx, type, freq, q, gain) {
  const f = ctx.createBiquadFilter();
  f.type = type; f.frequency.value = freq;
  if (q != null) f.Q.value = q;
  if (gain != null) f.gain.value = gain;
  return f;
}

function chain(...nodes) { for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]); return nodes; }

/** Knob −1..1 → isolator band gain: quadratic taper to a full kill, up to +6 dB. */
const isoGain = v => (v < 0 ? (1 + v) * (1 + v) : dbToGain(EQ_BOOST_DB * v));
/** Knob −1..1 → EQ shelf/peak gain in dB. */
const eqDb = v => (v < 0 ? EQ_CUT_DB * v : EQ_BOOST_DB * v);

/** Crossfader: gain for the A side at position x (B side uses 1 − x). */
function xfGain(x, curve) {
  switch (curve) {
    case 'linear': return 1 - x;
    case 'sharp': return x <= 0.5 ? 1 : Math.cos((x - 0.5) * Math.PI);  // both sides full in the middle
    case 'cut': return clamp((1 - x) / 0.04, 0, 1);                     // scratch cut-in at the very edge
    default: return Math.cos(x * Math.PI / 2);                            // 'smooth': constant power
  }
}

/** Channel fader 0..1 → gain. 'log' is an audio taper (v² = 40·log10 v dB). */
const faderGain = (v, curve) => (curve === 'linear' ? v : v * v);

class Channel {
  constructor(ctx, index, mixer) {
    this.ctx = ctx; this.index = index; this.mixer = mixer;
    this.cue = false;
    this._fader = 1; this._assign = index % 2 ? 'B' : 'A';
    this._eq = { low: 0, mid: 0, high: 0 };

    this.input = ctx.createGain();           // trim
    // Per-deck remix FX insert (js/fx/deckfx.js rewires fxIn → … → fxOut); straight through by default.
    this.fxIn = ctx.createGain(); this.fxOut = ctx.createGain();
    this.input.connect(this.fxIn); this.fxIn.connect(this.fxOut);
    this.colorIn = ctx.createGain(); this.colorOut = ctx.createGain();
    this.fader = ctx.createGain(); this.xf = ctx.createGain();
    this.beatIn = ctx.createGain(); this.beatOut = ctx.createGain();
    this.cueSend = ctx.createGain(); this.cueSend.gain.value = 0;

    this._buildEq();
    this.colorIn.connect(this.colorOut);     // colour FX inserts here
    chain(this.colorOut, this.fader, this.xf, this.beatIn);
    this.beatIn.connect(this.beatOut);       // beat FX inserts here
    this.beatOut.connect(mixer.bus);
    this.colorOut.connect(this.cueSend).connect(mixer.cueBus);
    this.meter = new PeakMeter(ctx, this.colorOut);

    this.applyEqMode(true);
    this.applyFader();
    this.applyXf();
  }

  /** EQ + isolator between input (trim) and colorIn. Rebuilt in place if a filter goes NaN. */
  _buildEq() {
    const ctx = this.ctx;
    // Classic EQ: shelving / peaking filters, transparent at 0.
    this.eqNodes = {
      low: biquad(ctx, 'lowshelf', EQ_FREQ.low, null, 0),
      mid: biquad(ctx, 'peaking', EQ_FREQ.mid, 0.7, 0),
      high: biquad(ctx, 'highshelf', EQ_FREQ.high, null, 0),
    };
    this.eqOut = ctx.createGain();
    chain(this.fxOut, this.eqNodes.low, this.eqNodes.mid, this.eqNodes.high, this.eqOut, this.colorIn);

    // Isolator: 3-way Linkwitz-Riley (LR4) split, flat when summed. The low band gets the
    // matching all-pass of the upper crossover so all three bands stay phase-aligned.
    const lr4 = (type, f) => [biquad(ctx, type, f, BUTTERWORTH_Q_DB), biquad(ctx, type, f, BUTTERWORTH_Q_DB)];
    const lowLp = lr4('lowpass', XOVER_LOW), lowAp = biquad(ctx, 'allpass', XOVER_HIGH, BUTTERWORTH_Q);
    const upHp = lr4('highpass', XOVER_LOW), midLp = lr4('lowpass', XOVER_HIGH), hiHp = lr4('highpass', XOVER_HIGH);
    this.isoGains = { low: ctx.createGain(), mid: ctx.createGain(), high: ctx.createGain() };
    this.isoOut = ctx.createGain();
    chain(this.fxOut, ...lowLp, lowAp, this.isoGains.low, this.isoOut);
    chain(this.fxOut, ...upHp);
    chain(upHp[1], ...midLp, this.isoGains.mid, this.isoOut);
    chain(upHp[1], ...hiHp, this.isoGains.high, this.isoOut);
    this.isoOut.connect(this.colorIn);
    this._eqAll = [...Object.values(this.eqNodes), this.eqOut, ...lowLp, lowAp, ...upHp, ...midLp, ...hiHp, ...Object.values(this.isoGains), this.isoOut];
  }

  /** Throw away the EQ / isolator filters (their state may hold NaN) and build fresh ones. */
  rebuildEq() {
    try { this.fxOut.disconnect(); } catch (e) { /* none */ }
    for (const n of this._eqAll) { try { n.disconnect(); } catch (e) { /* none */ } }
    this._buildEq();
    for (const b of BANDS) this.setEq(b, this._eq[b]);
    this.applyEqMode(true);
  }

  /** True if this channel's pre-fader signal currently contains NaN / Infinity. */
  hasBadSamples() { return analyserBad(this.meter.an[0], this.meter.buf) || analyserBad(this.meter.an[1], this.meter.buf); }

  setTrim(db) { setGain(this.input.gain, dbToGain(num(db, -12, 12, 0)), this.ctx); }

  setEq(band, v) {
    if (!BANDS.includes(band)) return;
    v = num(v, -1, 1, 0);
    this._eq[band] = v;
    // Both chains track the knobs so a live mode switch is seamless.
    this.eqNodes[band].gain.setTargetAtTime(eqDb(v), this.ctx.currentTime, TAU);
    setGain(this.isoGains[band].gain, isoGain(v), this.ctx);
  }

  applyEqMode(instant) {
    const iso = settings.get('eqMode') === 'isolator';
    if (instant) { this.eqOut.gain.value = iso ? 0 : 1; this.isoOut.gain.value = iso ? 1 : 0; return; }
    setGain(this.eqOut.gain, iso ? 0 : 1, this.ctx, 0.01);
    setGain(this.isoOut.gain, iso ? 1 : 0, this.ctx, 0.01);
  }

  setFader(v) { this._fader = num(v, 0, 1, this._fader); this.applyFader(); }
  applyFader() { setGain(this.fader.gain, faderGain(this._fader, settings.get('chFaderCurve')), this.ctx); }

  setXfAssign(a) {
    if (a !== 'A' && a !== 'B' && a !== 'THRU') return;
    this._assign = a; this.applyXf();
  }
  get xfAssign() { return this._assign; }
  applyXf() {
    const x = this.mixer._xf, curve = settings.get('xfCurve');
    const g = this._assign === 'THRU' ? 1 : xfGain(this._assign === 'A' ? x : 1 - x, curve);
    setGain(this.xf.gain, g, this.ctx, curve === 'cut' ? 0.002 : TAU);
  }

  setCue(on) { this.cue = !!on; setGain(this.cueSend.gain, this.cue ? 1 : 0, this.ctx); }

  /** Pre-fader peak level in dBFS (post EQ and colour FX). Reuses one object. */
  level() { return this.meter.read(); }
}

export class Mixer {
  constructor(ctx, masterBus) {
    this.ctx = ctx;
    this.bus = masterBus;
    this.cueBus = ctx.createGain();
    this._xf = 0.5;
    this.channels = [0, 1, 2, 3].map(i => new Channel(ctx, i, this));

    // master section
    this.masterIn = ctx.createGain(); this.masterOut = ctx.createGain();
    this.masterGain = ctx.createGain();
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -1.5; this.limiter.knee.value = 0; this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.001; this.limiter.release.value = 0.12;
    this.limitOn = ctx.createGain(); this.limitOff = ctx.createGain();
    this.limiterTrim = ctx.createGain(); this.limiterTrim.gain.value = dbToGain(-LIMITER_MAKEUP_DB);
    this.output = ctx.createGain();          // post-limiter master: recorder and meters tap here
    masterBus.connect(this.masterIn);
    this.masterIn.connect(this.masterOut);   // master beat FX inserts here
    this.masterOut.connect(this.masterGain);
    // Master safety (NaN scrub, DC blocker, over-level guard) right before the output tap.
    this.safety = { nan: 0, peak: 0, pinned: 0, guard: 1, active: false };
    this.safetyNode = this._makeSafety();
    chain(this.masterGain, this.limiter, this.limiterTrim, this.limitOn, this.safetyNode, this.output);
    chain(this.masterGain, this.limitOff, this.safetyNode);
    this._nanRun = 0; this._guardWarned = false;
    this.masterMeter = new PeakMeter(ctx, this.output);

    // main output: normal stereo master, or split cue (cue mono left, master mono right)
    this.destNormal = ctx.createGain(); this.destSplit = ctx.createGain();
    const mono = () => Object.assign(ctx.createGain(), { channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
    this.splitCue = mono(); this.splitMaster = mono();
    const merger = ctx.createChannelMerger(2);
    this.output.connect(this.destNormal).connect(ctx.destination);
    this.cueBus.connect(this.splitCue).connect(merger, 0, 0);
    this.output.connect(this.splitMaster).connect(merger, 0, 1);
    merger.connect(this.destSplit).connect(ctx.destination);

    // headphone mix for a second output device
    this.hpCue = ctx.createGain(); this.hpMaster = ctx.createGain(); this.hpLevel = ctx.createGain();
    this.cueBus.connect(this.hpCue).connect(this.hpLevel);
    this.output.connect(this.hpMaster).connect(this.hpLevel);
    this.studioCue = ctx.createGain(); this.studioCue.gain.value = 0;
    this.studioCue.connect(this.cueBus);

    this.cueOutputSupported = typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype;
    this.headphones = { deviceId: null, split: false, supported: this.cueOutputSupported };
    this._hp = null;  // {ctx, dest} while a cue device is open
    this._cueLevel = 0.8;
    this._masterLevel = 1;

    this.applyLimiter(true);
    this.applyCueRouting(true);
    this.setMasterLevel(this._masterLevel);

    settings.on('eqMode', () => this.channels.forEach(c => c.applyEqMode(false)));
    settings.on('chFaderCurve', () => this.channels.forEach(c => c.applyFader()));
    settings.on('xfCurve', () => this.channels.forEach(c => c.applyXf()));
    settings.on('masterLimiter', () => this.applyLimiter(false));
    settings.on('cueMix', () => this.applyCueRouting(false));
    settings.on('splitCue', () => this.applyCueRouting(false));
  }

  setCrossfader(x) { this._xf = num(x, 0, 1, this._xf); this.channels.forEach(c => c.applyXf()); }
  get crossfader() { return this._xf; }

  /** 0..1, audio taper, unity at 1. */
  // The master bus keeps 3 dB of summing headroom, like a club mixer's master at 0 dB, so two
  // loud tracks overlapping in a blend don't drive the limiter on every beat.
  setMasterLevel(v) { this._masterLevel = num(v, 0, 1, this._masterLevel ?? 1); setGain(this.masterGain.gain, this._masterLevel ** 2 * MASTER_HEADROOM, this.ctx); }
  get masterLevelValue() { return this._masterLevel; }

  /** Headphone blend: 0 = cue only … 1 = master only. Persisted in settings. */
  setCueMix(v) { settings.set('cueMix', num(v, 0, 1, 0.5)); this.applyCueRouting(false); }
  setCueLevel(v) { this._cueLevel = num(v, 0, 1, this._cueLevel); this.applyCueRouting(false); }

  // ------------------------------------------------------------ master safety

  _makeSafety() {
    try {
      const node = new AudioWorkletNode(this.ctx, 'master-safety', {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit',
      });
      node.port.onmessage = e => this._onSafety(e.data);
      node.onprocessorerror = () => this._safetyFailed();
      this.safety.active = true;
      return node;
    } catch (e) {
      console.warn('[mixer] master safety unavailable, using a plain gain', e);
      return this.ctx.createGain();
    }
  }

  /** The safety processor itself died: swap a plain gain in so the master keeps playing. */
  _safetyFailed() {
    console.error('[mixer] master safety processor failed; bypassing it');
    const old = this.safetyNode, g = this.ctx.createGain();
    try { this.limitOn.disconnect(); this.limitOff.disconnect(); old.disconnect(); } catch (e) { /* gone */ }
    this.limitOn.connect(g); this.limitOff.connect(g); g.connect(this.output);
    this.safetyNode = g; this.safety.active = false;
  }

  _onSafety(m) {
    if (!m || m.type !== 'safety') return;
    const s = this.safety;
    s.nan = m.nan; s.peak = m.peak; s.pinned = m.pinned; s.guard = m.guard;
    s.limitDb = Number.isFinite(m.limit) && m.limit > 0 ? -20 * Math.log10(m.limit) : 0;
    // NaN in the mix: the safety stage turns it into silence, then we find and rebuild the source.
    if (m.nan > 0) {
      if (++this._nanRun === 3) this.recoverNaN();
    } else this._nanRun = 0;
    if (m.guard < 0.99 && !this._guardWarned) {
      this._guardWarned = true;
      console.warn('[mixer] output pinned at full scale: over-level guard engaged');
      toast('The master output was stuck at full level, so Afterhours turned it down. Check feedback FX and gains.', 'warn');
      bus.emit('audio:guard', { engaged: true });
    } else if (m.guard >= 0.99 && this._guardWarned) {
      this._guardWarned = false;
      bus.emit('audio:guard', { engaged: false });
    }
  }

  /** Rebuild whatever is producing NaN: channel EQs that show it, else the master limiter. */
  recoverNaN() {
    const bad = this.channels.filter(c => c.hasBadSamples());
    bad.forEach(c => c.rebuildEq());
    if (!bad.length) this._rebuildLimiter();
    console.warn(`[mixer] NaN in the master: rebuilt ${bad.length ? bad.map(c => `ch${c.index + 1} EQ`).join(', ') : 'the limiter'}`);
    toast('A glitch produced invalid audio. Afterhours reset the affected part of the mixer.', 'warn');
    bus.emit('audio:recovered', { what: bad.length ? bad.map(c => `ch${c.index + 1}`) : ['limiter'] });
    this._nanRun = 0;
  }

  _rebuildLimiter() {
    const old = this.limiter, l = this.ctx.createDynamicsCompressor();
    for (const k of ['threshold', 'knee', 'ratio', 'attack', 'release']) l[k].value = old[k].value;
    try { this.masterGain.disconnect(old); old.disconnect(); } catch (e) { /* gone */ }
    this.masterGain.connect(l); l.connect(this.limiterTrim);
    this.limiter = l;
  }
  setSplitCue(b) { settings.set('splitCue', !!b); this.applyCueRouting(false); }
  /** Route the Studio's output into the cue bus too (studio monitor). */
  setStudioCue(b) { setGain(this.studioCue.gain, b ? 1 : 0, this.ctx); }

  applyLimiter(instant) {
    const on = !!settings.get('masterLimiter');
    try { this.safetyNode.port?.postMessage({ type: 'limit', on }); } catch (e) { /* plain-gain fallback */ }
    if (instant) { this.limitOn.gain.value = on ? 1 : 0; this.limitOff.gain.value = on ? 0 : 1; return; }
    setGain(this.limitOn.gain, on ? 1 : 0, this.ctx, 0.01);
    setGain(this.limitOff.gain, on ? 0 : 1, this.ctx, 0.01);
  }

  applyCueRouting(instant) {
    const split = !!settings.get('splitCue'), mix = clamp(settings.get('cueMix') ?? 0.5, 0, 1);
    const lvl = this._cueLevel ** 2;
    this.headphones.split = split;
    const set = (p, v) => (instant ? (p.value = v) : setGain(p, v, this.ctx, 0.01));
    set(this.destNormal.gain, split ? 0 : 1);
    set(this.destSplit.gain, split ? 1 : 0);
    set(this.splitCue.gain, lvl);
    set(this.hpCue.gain, Math.cos(mix * Math.PI / 2));
    set(this.hpMaster.gain, Math.sin(mix * Math.PI / 2));
    set(this.hpLevel.gain, lvl);
  }

  /** Post-limiter master peak in dBFS. */
  masterLevel() { return this.masterMeter.read(); }
  /** Current limiter gain reduction in dB (≥ 0). */
  limiterReduction() { return settings.get('masterLimiter') ? Math.abs(this.limiter.reduction) + (this.safety.limitDb || 0) : 0; }

  /** Available audio outputs for the cue device picker. */
  async listOutputs() {
    try {
      const devs = await navigator.mediaDevices.enumerateDevices();
      return devs.filter(d => d.kind === 'audiooutput')
        .map((d, i) => ({ deviceId: d.deviceId, label: d.label || (d.deviceId === 'default' ? 'System default' : `Output ${i + 1}`) }));
    } catch (e) { return []; }
  }

  /**
   * Send the headphone mix to a second output device (falsy id closes it).
   * Resolves true on success; failures toast and leave the master untouched.
   */
  async setCueDevice(deviceId) {
    if (!deviceId) { this._closeHp(); return true; }
    if (!this.cueOutputSupported) { toast('This browser cannot pick a separate headphone output. Use split cue instead.', 'warn'); return false; }
    try {
      if (!this._hp) {
        const dest = this.ctx.createMediaStreamDestination();
        this.hpLevel.connect(dest);
        const hctx = new AudioContext({ latencyHint: 'interactive' });
        hctx.createMediaStreamSource(dest.stream).connect(hctx.destination);
        this._hp = { ctx: hctx, dest };
      }
      await this._hp.ctx.setSinkId(deviceId);
      await this._hp.ctx.resume();
      this.headphones.deviceId = deviceId;
      return true;
    } catch (e) {
      this._closeHp();
      toast(`Could not open that headphone output (${e.message || e.name}). Master output is unaffected.`, 'error');
      return false;
    }
  }

  _closeHp() {
    if (!this._hp) return;
    try { this.hpLevel.disconnect(this._hp.dest); } catch (e) { /* already disconnected */ }
    this._hp.ctx.close().catch(() => {});
    this._hp = null;
    this.headphones.deviceId = null;
  }

  /** Resume the headphone context too (called from engine.resume on user gestures). */
  resume() { return this._hp?.ctx.resume(); }
}
