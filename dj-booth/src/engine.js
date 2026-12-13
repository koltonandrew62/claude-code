/* DJ Booth — engine.js
 * The audio engine: AudioContext, the four deck DSPs (AudioWorklet → Blob worklet → ScriptProcessor),
 * deck behaviour (CDJ transport, hot cues, loops, rolls, slicer, saved loops, slip, censor, jog,
 * sync with phase lock), the 4-channel mixer (trim, LR4 isolator EQ, sound colour FX, PFL, fader +
 * crossfader curves), two 3-slot beat FX units, sampler, oscillator, mic, master limiter, cue /
 * booth / split outputs, meters and recording. See ../SPEC.md §4.1, §7, §8.
 * Publishes DJ.engine. Does nothing at load; everything happens in init().
 */
(function () {
  'use strict';
  const DJ = (window.DJ = window.DJ || {});
  const U = DJ.util;
  const ctl = DJ.ctl;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const params = (() => { try { return new URLSearchParams(location.search); } catch (e) { return new URLSearchParams(''); } })();
  const HOT_COLORS = DJ.HOTCUE_DEFAULT_COLORS || [0, 1, 3, 5, 7, 8, 10, 12];
  const MODE_COLORS = DJ.PAD_MODE_COLORS || ['#ff3b47', '#2ec8ec', '#a05cff', '#ffb22e', '#ff7a2f', '#3fd463', '#e04ce8', '#ffe14d'];
  const LOOP_MIN = 1 / 32, LOOP_MAX = 64;

  const E = (DJ.engine = {
    ready: false,
    mode: '',            // 'worklet' | 'blob' | 'script'
    modeDetail: '',      // 'module' | 'blob-url' | 'data-url' | 'script-processor'
    ctx: null,
    outputs: { master: '', cue: '', booth: '' },
    fxParams: { 1: [], 2: [] },
  });

  let ctx = null;        // AudioContext
  let G = null;          // master graph nodes
  const decks = {};      // n -> Deck
  const chans = {};      // c -> channel strip
  const units = { 1: [], 2: [] };   // FX unit instances (unit 1 may get a 'series' twin)
  let initPromise = null;
  let lastMasterBpm = 128;

  /* ================================================================== *
   * Small helpers
   * ================================================================== */
  const gainNode = (v = 1) => { const g = ctx.createGain(); g.gain.value = v; return g; };
  /* NB: for 'lowpass'/'highpass' Web Audio's Q is a resonance in dB (BW_DB = flat Butterworth);
   * for 'allpass'/'bandpass'/'peaking' it is a linear Q. */
  const BW_DB = -3.0103;
  const biquad = (type, f, q) => {
    const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f;
    b.Q.value = q != null ? q : (type === 'lowpass' || type === 'highpass' ? BW_DB : Math.SQRT1_2);
    return b;
  };
  const osc = (type, f) => { const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; return o; };
  /** Smoothly move an AudioParam (no zipper noise). */
  function setP(param, v, tc = 0.012) {
    if (!param || !isFinite(v)) return;
    try { param.setTargetAtTime(v, ctx.currentTime, tc); } catch (e) { param.value = v; }
  }
  function setNow(param, v) {
    if (!param || !isFinite(v)) return;
    try { param.cancelScheduledValues(ctx.currentTime); param.setValueAtTime(v, ctx.currentTime); } catch (e) { param.value = v; }
  }
  function shaper(fn, n = 4096) {
    const ws = ctx.createWaveShaper();
    const c = new Float32Array(n);
    for (let i = 0; i < n; i++) c[i] = fn((i / (n - 1)) * 2 - 1);
    ws.curve = c;
    return ws;
  }
  function safeDisconnect(node, dest) { try { if (dest) node.disconnect(dest); else node.disconnect(); } catch (e) { /* not connected */ } }
  const toast = (msg, kind) => { if (DJ.toast) DJ.toast(msg, kind ? { kind } : undefined); };
  const shiftFor = (n) => ctl.get(n % 2 === 1 ? 'L.shift' : 'R.shift') > 0;
  const quantizeOn = () => !!ctl.get('g.quantize');
  const colorHex = (c) => (typeof c === 'string' ? c : (DJ.PAD_COLORS || [])[c | 0] || '#ff3b47');

  /** Context time of the sample the listener hears right now (output latency compensated). */
  function audibleTime() {
    if (!ctx) return 0;
    try {
      if (ctx.getOutputTimestamp) {
        const ts = ctx.getOutputTimestamp();
        if (ts && ts.contextTime > 0 && ts.performanceTime > 0) {
          const t = ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
          if (t <= ctx.currentTime + 0.05) return t;
        }
      }
    } catch (e) { /* fall through */ }
    return ctx.currentTime - (ctx.baseLatency || 0) - (ctx.outputLatency || 0);
  }

  /* ================================================================== *
   * Audio building blocks
   * ================================================================== */
  /** Delay-line pitch shifter (two crossfaded, sawtooth-modulated delay taps). Works without worklets. */
  function makePitchShifter() {
    const input = gainNode(1), output = gainNode(1);
    const saw = osc('sawtooth', 0);
    const dir = gainNode(1);
    saw.connect(dir);
    const shift = shaper((x) => (x < 0 ? x + 1 : x - 1));            // saw delayed by half a period
    const win1 = shaper((x) => Math.cos((x * Math.PI) / 2));          // 0 at the wrap points
    const win2 = shaper((x) => Math.cos((x * Math.PI) / 2));
    dir.connect(shift); dir.connect(win1); shift.connect(win2);
    const d1 = ctx.createDelay(0.3), d2 = ctx.createDelay(0.3);
    const m1 = gainNode(0.05), m2 = gainNode(0.05);
    dir.connect(m1); m1.connect(d1.delayTime); shift.connect(m2); m2.connect(d2.delayTime);
    d1.delayTime.value = 0.055; d2.delayTime.value = 0.055;
    const g1 = gainNode(0), g2 = gainNode(0);
    win1.connect(g1.gain); win2.connect(g2.gain);
    input.connect(d1); input.connect(d2); d1.connect(g1); d2.connect(g2); g1.connect(output); g2.connect(output);
    saw.start();
    let cur = { r: 1, w: 0.1 };
    return {
      input, output,
      /** ratio: playback pitch ratio (2 = +12 st); w: window seconds (0.04..0.2) */
      set(ratio, w = 0.1) {
        if (Math.abs(ratio - cur.r) < 1e-4 && Math.abs(w - cur.w) < 1e-4) return;
        cur = { r: ratio, w };
        const f = Math.abs(1 - ratio) < 1e-3 ? 0 : Math.abs(1 - ratio) / w;
        setNow(saw.frequency, f);
        setNow(dir.gain, ratio > 1 ? -1 : 1);
        setNow(m1.gain, w / 2); setNow(m2.gain, w / 2);
        setNow(d1.delayTime, 0.005 + w / 2); setNow(d2.delayTime, 0.005 + w / 2);
      },
      dispose() { try { saw.stop(); } catch (e) { /* */ } safeDisconnect(input); safeDisconnect(output); },
    };
  }

  /** Generated stereo reverb impulse (decaying, darkening noise). */
  let reverbIR = null;
  function getReverbIR() {
    if (reverbIR) return reverbIR;
    const sr = ctx.sampleRate, len = Math.round(sr * 2.6);
    const b = ctx.createBuffer(2, len, sr);
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c);
      let lp = 0, seed = c ? 0x9e3779b9 : 0x7f4a7c15;
      for (let i = 0; i < len; i++) {
        seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;   // xorshift noise
        const n = ((seed >>> 0) / 4294967296) * 2 - 1;
        const t = i / sr;
        const k = 0.15 + 0.8 * Math.exp(-t * 2.2);                     // high frequencies die first
        lp += (n - lp) * k;
        const pre = t < 0.012 ? 0 : 1;
        d[i] = lp * Math.exp(-t * 2.4) * pre * 0.9;
      }
    }
    reverbIR = b;
    return b;
  }

  /* ================================================================== *
   * DSP transport: one per deck. Batches commands per task (atomic on the audio thread).
   * ================================================================== */
  class Voice {
    constructor(onReport) {
      this.queue = []; this.transfers = []; this.seq = 0; this.pending = false;
      if (E.mode === 'script') {
        this.dsp = new window.DeckDSP(ctx.sampleRate);
        this.dsp.report = onReport;
        this.node = ctx.createScriptProcessor(512, 1, 2);
        this.node.onaudioprocess = (e) => {
          const ob = e.outputBuffer;
          this.dsp.process(ob.getChannelData(0), ob.getChannelData(1), e.playbackTime);
        };
      } else {
        this.dsp = null;
        this.node = new AudioWorkletNode(ctx, 'deck-proc', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
        this.node.port.onmessage = (e) => onReport(e.data);
        this.node.onprocessorerror = () => toast('The audio engine stopped unexpectedly. Reload the page to restart it.', 'error');
      }
    }
    /** Queue a command; returns the batch sequence number it will be delivered in. */
    send(cmd, transfer) {
      this.queue.push(cmd);
      if (transfer) for (const t of transfer) this.transfers.push(t);
      if (!this.pending) { this.pending = true; queueMicrotask(() => this.flush()); }
      return this.seq + 1;
    }
    flush() {
      this.pending = false;
      if (!this.queue.length) return;
      const msg = { t: 'batch', seq: ++this.seq, cmds: this.queue };
      const tr = this.transfers;
      this.queue = []; this.transfers = [];
      if (this.dsp) this.dsp.handle(msg);
      else this.node.port.postMessage(msg, tr);
    }
  }

  /* ================================================================== *
   * Decks
   * ================================================================== */
  class Deck {
    constructor(n) {
      this.n = n;
      this.voice = new Voice((m) => onReport(this, m));
      this.track = null; this.duration = 0; this.loaded = false; this.playing = false;
      this.rep = { pos: 0, time: 0, rate: 0, ghost: 0, slip: false, playing: false, touched: false };
      this.minSeq = 0;              // reports older than this batch are stale
      this.bpm = 0;                 // track BPM (grid), 0 = unknown
      this.firstBeat = 0;
      this.tempoRate = 1;           // fader- or sync-derived speed ratio
      this.syncFactor = 1;          // slave beats per master beat (0.5 / 1 / 2)
      this.synced = false; this.master = false; this.syncToast = false;
      this.reverse = false; this.censor = false;
      this.loop = { in: null, out: null, enabled: false, beats: 4 };
      this.loopBeats = 4; this.pendingIn = null;
      this.cuePoint = 0;
      this.hotcues = new Array(8).fill(null);
      this.savedLoops = new Array(8).fill(null);
      this.padmode = 0; this.params = [0, 0, 0, 0, 0, 0, 0, 0];
      this.held = new Map();        // pad index -> {mode}
      this.roll = null; this.slicer = null; this.slicerDom = null; this.cueLoopPad = 0;
      this.cuePreview = false; this.hotPreview = 0; this.previewLatched = false;
      this.slipReasons = new Set();
      this.touch = false; this.btnBend = 0; this.jogBend = 0; this.sentBend = 0; this.corr = 0;
      this.loadToken = 0;
      this.posCache = { at: -1, v: 0 };
    }
  }

  /** Handle a report from the deck DSP. */
  function onReport(d, m) {
    if (!m || m.seq < d.minSeq) return;
    if (m.t === 'pos') {
      d.rep = m;
    } else if (m.t === 'ended') {
      d.rep = Object.assign({}, d.rep, { pos: m.pos, time: m.time, rate: 0, playing: false, slip: false });
      deckEnded(d, m.atStart);
    }
  }

  function deckEnded(d, atStart) {
    if (!d.playing) return;
    d.playing = false; d.cuePreview = false; d.hotPreview = 0;
    d.slipReasons.clear(); d.roll = null;
    if (!atStart) DJ.bus.emit('deck:ended', { deck: d.n });
    if (d.master) reassignMaster(d);
    updateStates(d);
  }

  /* ---------------- positions ---------------- */
  /** Interpolated playhead (seconds) at context time `at` (default: audible now). */
  function posOf(d, at) {
    if (!d.loaded) return 0;
    const r = d.rep;
    const t = at == null ? audibleTime() : at;
    const dt = clamp(t - r.time, -0.5, 0.5);
    let p = r.pos + dt * r.rate;
    const L = d.loop;
    if (L.enabled && L.out > L.in && r.rate) {
      const len = L.out - L.in;
      if (p >= L.out && r.pos < L.out + 1e-6) p = L.in + ((p - L.in) % len);
      else if (p < L.in && r.pos >= L.in - 1e-6) p = L.out - ((L.in - p) % len);
    }
    return clamp(p, 0, d.duration);
  }
  function curPos(d) {
    const now = performance.now(), c = d.posCache;
    if (c.rep === d.rep && Math.abs(now - c.at) < 2) return c.v;   // per-frame cache (padState is called 32×/frame)
    c.at = now; c.rep = d.rep; c.v = posOf(d);
    return c.v;
  }
  /** Playhead at the render clock (ctx.currentTime): where the DSP is now, ahead of what is heard. */
  const renderPos = (d) => posOf(d, ctx.currentTime);
  function ghostPos(d, at) {
    const r = d.rep;
    if (!r.slip) return at == null ? curPos(d) : posOf(d, at);
    return clamp(r.ghost + ((at == null ? audibleTime() : at) - r.time) * (d.playing ? d.tempoRate : 0), 0, d.duration);
  }
  /** Optimistic local update so getPosition() reflects a command before the DSP confirms it.
   *  Stamped with the render clock, the domain the DSP's own reports use, so the next report continues it. */
  function setRep(d, pos, rate) {
    d.rep = Object.assign({}, d.rep, { pos, time: ctx.currentTime, rate: rate == null ? d.rep.rate : rate });
    d.posCache.at = -1;
  }
  function post(d, cmd, affectsPos, transfer) {
    const seq = d.voice.send(cmd, transfer);
    if (affectsPos) d.minSeq = seq;
    return seq;
  }

  /* ---------------- beat grid ---------------- */
  const gridBpm = (d) => d.bpm || 120;
  const beatLen = (d) => 60 / gridBpm(d);
  const beatAtD = (d, t) => ((t - d.firstBeat) * gridBpm(d)) / 60;
  const timeOfBeatD = (d, k) => d.firstBeat + (k * 60) / gridBpm(d);
  const effBpm = (d) => (d.bpm ? d.bpm * d.tempoRate : 0);
  function quantizeIf(d, t) {
    if (!quantizeOn() || !d.bpm) return t;
    return clamp(timeOfBeatD(d, Math.round(beatAtD(d, t))), 0, d.duration);
  }
  /** Floor t onto the grid of `sizeBeats` (sub-beat sizes) or onto the beat (>= 1 beat). */
  function floorGrid(d, t, sizeBeats) {
    const step = sizeBeats < 1 ? sizeBeats : 1;
    const b = beatAtD(d, t);
    return timeOfBeatD(d, Math.floor(b / step + 1e-6) * step);
  }

  /* ---------------- transport ---------------- */
  function seek(d, sec, phase) {
    if (!d.loaded) return;
    sec = clamp(sec, 0, d.duration);
    if (phase && d.playing && quantizeOn() && d.bpm) {
      post(d, { t: 'seekPhase', target: sec, grid: d.firstBeat, beat: beatLen(d) }, true);
      const off = window.DeckDSP && window.DeckDSP.phaseOffset ? window.DeckDSP.phaseOffset(renderPos(d), sec, d.firstBeat, beatLen(d)) : 0;
      setRep(d, clamp(sec + off, 0, d.duration));
    } else {
      post(d, { t: 'seek', pos: sec }, true);
      setRep(d, sec);
    }
  }
  function seekRel(d, delta) {
    if (!d.loaded || !delta) return;
    post(d, { t: 'seekRel', d: delta }, true);
    setRep(d, clamp(renderPos(d) + delta, 0, d.duration));
  }
  function playTarget(d) { return (d.tempoRate + d.sentBend + d.corr) * (d.reverse || d.censor ? -1 : 1); }

  function setPlaying(d, on) {
    if (!d.loaded) on = false;
    if (on === d.playing) return;
    if (on) {
      const m = masterDeckObj();
      if (d.synced && m && m !== d) { matchTempo(d); if (m.playing) snapPhase(d, true); }
      d.playing = true;
      post(d, { t: 'play', on: true }, true);
      setRep(d, renderPos(d), playTarget(d));
      if (d.bpm && (!m || (!m.playing && m !== d))) setMaster(d.n);
      if (d.padmode === 6 && !d.loop.enabled) enterSlicerLoop(d);
    } else {
      if (d.slipReasons.size) { d.slipReasons.clear(); }
      d.playing = false;
      post(d, { t: 'play', on: false }, true);
      setRep(d, renderPos(d), 0);
      if (d.master) reassignMaster(d);
    }
    updateStates(d);
  }

  /* ---------------- slip ---------------- */
  function slipStart(d, reason, force) {
    if (!d.playing || !(force || ctl.get('d' + d.n + '.slip'))) return false;
    const first = d.slipReasons.size === 0;
    d.slipReasons.add(reason);
    if (first) { post(d, { t: 'slip', on: true }, true); const p = renderPos(d); d.rep = Object.assign({}, d.rep, { pos: p, slip: true, ghost: p, time: ctx.currentTime }); }
    return true;
  }
  function slipEnd(d, reason) {
    if (!d.slipReasons.has(reason)) return;
    d.slipReasons.delete(reason);
    if (d.slipReasons.size) return;
    const g = ghostPos(d, ctx.currentTime);
    post(d, { t: 'slip', on: false }, true);
    setRep(d, g, d.playing ? playTarget(d) : 0);
    d.rep = Object.assign({}, d.rep, { slip: false });
  }
  function slipCancel(d) {           // SLIP switched off while holding: stay where we are
    if (!d.slipReasons.size) return;
    d.slipReasons.clear();
    post(d, { t: 'slip', on: false, ret: false }, true);
  }

  /* ---------------- loops ---------------- */
  function sendLoop(d) {
    const L = d.loop;
    post(d, { t: 'loop', on: L.enabled, a: L.in == null ? 0 : L.in, b: L.out == null ? 0 : L.out }, true);
  }
  function enterLoop(d, a, b, beats, opts = {}) {
    if (!d.loaded) return;
    a = clamp(a, 0, d.duration); b = clamp(b, 0, d.duration);
    if (!(b > a + 0.001)) return;
    if (!opts.noSlip && !opts.keepSlip) slipStart(d, 'loop');
    d.loop = { in: a, out: b, enabled: true, beats: beats || (b - a) / beatLen(d) };
    sendLoop(d);
    if (opts.jump) seek(d, a, true);
    updateStates(d); emitPads(d);
  }
  function exitLoop(d) {
    if (!d.loop.enabled) return;
    d.loop.enabled = false;
    sendLoop(d);
    d.cueLoopPad = 0;
    slipEnd(d, 'loop');
    updateStates(d); emitPads(d);
  }
  function setLoopBeats(d, beats) {
    d.loopBeats = clamp(beats, LOOP_MIN, LOOP_MAX);
    ctl.set('d' + d.n + '.loop_beats', d.loopBeats, 'engine');
  }
  function resizeLoop(d, f) {
    if (d.loop.enabled && d.loop.out > d.loop.in) {
      const len = d.loop.out - d.loop.in;
      const nlen = clamp(len * f, LOOP_MIN * beatLen(d), LOOP_MAX * beatLen(d));
      if (Math.abs(nlen - len) < 1e-6) return;
      d.loop.out = d.loop.in + nlen;
      d.loop.beats = nlen / beatLen(d);
      setLoopBeats(d, d.loop.beats);
      sendLoop(d);
      const p = curPos(d);
      if (p >= d.loop.out) seekRel(d, -Math.floor((p - d.loop.in) / nlen) * nlen);   // whole loop lengths: keeps phase
      emitPads(d);
    } else setLoopBeats(d, d.loopBeats * f);
  }
  function beatJump(d, beats) {
    if (!d.loaded) return;
    const delta = beats * beatLen(d);
    if (d.loop.enabled) { d.loop.in += delta; d.loop.out += delta; sendLoop(d); }
    seekRel(d, clamp(curPos(d) + delta, 0, d.duration) - curPos(d));
  }

  /* ================================================================== *
   * Sync
   * ================================================================== */
  function masterDeckObj() { for (const n of DJ.DECKS) if (decks[n] && decks[n].master) return decks[n]; return null; }
  function setMaster(n) {
    for (const k of DJ.DECKS) {
      const d = decks[k]; if (!d) continue;
      const on = k === n;
      if (d.master !== on) { d.master = on; ctl.set('d' + k + '.master', on ? 1 : 0, 'engine'); }
    }
    const m = decks[n];
    if (m && m.bpm) lastMasterBpm = effBpm(m);
    for (const k of DJ.DECKS) { const d = decks[k]; if (d && d.synced && !d.master) { matchTempo(d); if (d.playing && m && m.playing) snapPhase(d); } }
  }
  /** The master stopped / unloaded: hand master to another playing deck (synced decks first). */
  function reassignMaster(old) {
    const cands = DJ.DECKS.map((k) => decks[k]).filter((d) => d && d !== old && d.loaded && d.playing && d.bpm);
    cands.sort((a, b) => (b.synced ? 1 : 0) - (a.synced ? 1 : 0));
    if (cands.length) setMaster(cands[0].n);
    else if (!old.loaded) setMaster(0);
  }
  /** Set this deck's tempo to follow the master (choosing half/double time). */
  function matchTempo(d) {
    const m = masterDeckObj();
    if (!m || m === d || !m.bpm || !d.bpm) return false;
    const M = effBpm(m);
    let best = 1, bestErr = Infinity;
    for (const f of [1, 0.5, 2]) {
      const r = (M * f) / d.bpm, err = Math.abs(Math.log(r));
      if (err < bestErr - 1e-9) { bestErr = err; best = f; }
    }
    d.syncFactor = best;
    setTempoRate(d, (M * best) / d.bpm, true);
    return true;
  }
  /** Phase error of a slave vs. the master, in slave track seconds, at context time T. */
  function phaseError(d, m, T) {
    const pm = posOf(m, T), ps = posOf(d, T);
    let e = beatAtD(d, ps) - beatAtD(m, pm) * d.syncFactor;
    e -= Math.round(e);
    return (e * 60) / d.bpm;
  }
  /** Snap a slave's beat phase onto the master (before starting, or immediately while playing). */
  function snapPhase(d, beforeStart) {
    const m = masterDeckObj();
    if (!m || m === d || !m.playing || !m.bpm || !d.bpm || !d.loaded) return;
    const T = beforeStart ? ctx.currentTime + 128 / ctx.sampleRate : audibleTime();
    const e = beforeStart ? (() => {
      let x = beatAtD(d, curPos(d)) - beatAtD(m, posOf(m, T)) * d.syncFactor;
      x -= Math.round(x);
      return (x * 60) / d.bpm;
    })() : phaseError(d, m, T);
    if (Math.abs(e) > 0.0003) seekRel(d, -e);
  }
  function enableSync(d) {
    if (!d.loaded) { d.synced = true; updateStates(d); return; }
    if (!d.bpm) { toast('Deck ' + d.n + ': this track has no BPM yet, so it cannot sync.', 'warn'); return; }
    d.synced = true; d.syncToast = false;
    const m = masterDeckObj();
    if (!m || m === d || (!m.playing && d.playing) || !m.loaded) setMaster(d.n);
    else { matchTempo(d); if (d.playing && m.playing) snapPhase(d); }
    updateStates(d);
  }
  function disableSync(d) {
    d.synced = false;
    if (d.corr) { d.corr = 0; post(d, { t: 'corr', v: 0 }); }
    updateStates(d);
  }
  function setTempoRate(d, r, fromSync) {
    r = clamp(r, 0.25, 4);
    if (Math.abs(r - d.tempoRate) < 1e-9) return;
    d.tempoRate = r;
    post(d, { t: 'rate', v: r });
    if (d.playing) setRep(d, renderPos(d), playTarget(d));
    updateStates(d);
    if (d.master) {
      if (d.bpm) lastMasterBpm = effBpm(d);
      for (const k of DJ.DECKS) { const s = decks[k]; if (s && s !== d && s.synced) matchTempo(s); }
    }
    if (!fromSync) DJ.bus.emit('deck:tempo', { deck: d.n, rate: r });
  }
  function faderRate(d) {
    const range = (DJ.TEMPO_RANGES || [6, 10, 16, 50])[ctl.get('d' + d.n + '.tempo_range') | 0] || 10;
    return 1 + ctl.get('d' + d.n + '.tempo') * range / 100;
  }
  function applyFader(d) {
    const m = masterDeckObj();
    if (d.synced && d.loaded && m && m !== d && m.bpm && d.bpm) {
      if (!d.syncToast) { d.syncToast = true; toast('Turn SYNC off to change this deck\'s tempo.'); }
      return;
    }
    setTempoRate(d, faderRate(d));
  }

  /* ================================================================== *
   * Loading
   * ================================================================== */
  const normCues = (arr, n = 8) => { const o = new Array(n).fill(null); if (Array.isArray(arr)) for (let i = 0; i < n; i++) o[i] = arr[i] && isFinite(arr[i].pos != null ? arr[i].pos : arr[i].in) ? Object.assign({}, arr[i]) : null; return o; };

  async function loadTrack(n, track) {
    const d = decks[n];
    if (!d) throw new Error('No deck ' + n);
    if (!track) throw new Error('No track');
    const title = String(track.title || 'This track');
    if (!track.hasAudio) {
      toast('"' + title + '" has no audio file yet. Link a file to it in the library first.', 'warn');
      throw new Error('Track has no audio');
    }
    if (!DJ.library || typeof DJ.library.getAudioBuffer !== 'function') {
      toast('The music library is not available, so the track cannot be loaded.', 'error');
      throw new Error('Library missing');
    }
    const token = ++d.loadToken;
    if (d.playing) setPlaying(d, false);
    let buf;
    try { buf = await DJ.library.getAudioBuffer(track.id); } catch (e) {
      if (token === d.loadToken) toast('Could not load "' + title + '": ' + ((e && e.message) || 'decode failed'), 'error');
      throw e;
    }
    if (token !== d.loadToken) return;                 // a newer load superseded this one
    if (!buf || !buf.length) { toast('Could not load "' + title + '".', 'error'); throw new Error('Empty audio'); }

    // reset deck
    releaseAllPads(d);
    d.slipReasons.clear(); d.roll = null; d.slicer = null; d.slicerDom = null; d.cueLoopPad = 0;
    d.cuePreview = false; d.hotPreview = 0; d.touch = false; d.censor = false; d.jogBend = 0; d.btnBend = 0; d.sentBend = 0; d.corr = 0;
    d.track = track; d.duration = buf.duration;
    d.bpm = track.bpm && isFinite(track.bpm) && track.bpm > 20 ? +track.bpm : 0;
    d.firstBeat = isFinite(track.firstBeat) ? +track.firstBeat : 0;
    d.hotcues = normCues(track.cues);
    d.savedLoops = normCues(track.loops);
    d.cuePoint = clamp(track.cuePoint != null && isFinite(track.cuePoint) ? +track.cuePoint : d.firstBeat, 0, d.duration);
    d.loop = { in: null, out: null, enabled: false, beats: d.loopBeats };
    d.pendingIn = null;
    d.loaded = true; d.playing = false;

    const ch0 = buf.getChannelData(0), ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
    if (E.mode === 'script') post(d, { t: 'load', L: ch0, R: ch1, sr: buf.sampleRate, pos: d.cuePoint }, true);
    else {
      const L = ch0.slice(), R = ch1 ? ch1.slice() : null;
      post(d, { t: 'load', L, R, sr: buf.sampleRate, pos: d.cuePoint }, true, R ? [L.buffer, R.buffer] : [L.buffer]);
    }
    post(d, { t: 'keylock', on: !!ctl.get('d' + n + '.keylock') });
    post(d, { t: 'reverse', on: d.reverse });
    post(d, { t: 'bend', v: 0 }); post(d, { t: 'corr', v: 0 });
    d.tempoRate = 0;                                    // force a send
    const m = masterDeckObj();
    if (d.synced && m && m !== d && m.bpm && d.bpm) matchTempo(d); else setTempoRate(d, faderRate(d));
    d.rep = { pos: d.cuePoint, time: audibleTime(), rate: 0, ghost: d.cuePoint, slip: false, playing: false, touched: false };
    if (d.master) setMaster(d.n);                       // slaves follow the new track's tempo
    applyAutogain(n);
    updateStates(d);
    ctl.set('d' + n + '.loaded', 1, 'engine');
    DJ.bus.emit('deck:loaded', { deck: n, track });
    emitPads(d);
  }

  function unload(n) {
    const d = decks[n];
    if (!d || !d.loaded) return;
    d.loadToken++;
    releaseAllPads(d);
    if (d.playing) setPlaying(d, false);
    post(d, { t: 'unload' }, true);
    d.loaded = false; d.track = null; d.duration = 0; d.bpm = 0; d.firstBeat = 0;
    d.hotcues = new Array(8).fill(null); d.savedLoops = new Array(8).fill(null); d.cuePoint = 0;
    d.loop = { in: null, out: null, enabled: false, beats: d.loopBeats };
    d.rep = { pos: 0, time: 0, rate: 0, ghost: 0, slip: false, playing: false, touched: false };
    if (d.master) { reassignMaster(d); if (d.master) setMaster(0); }
    ctl.set('d' + n + '.loaded', 0, 'engine');
    updateStates(d);
    DJ.bus.emit('deck:unloaded', { deck: n });
    emitPads(d);
  }

  /* ================================================================== *
   * Events to other modules
   * ================================================================== */
  function emitCues(d) {
    DJ.bus.emit('deck:cues', {
      deck: d.n, trackId: d.track ? d.track.id : null,
      cues: d.hotcues.map((c) => (c ? Object.assign({}, c) : null)),
      loops: d.savedLoops.map((c) => (c ? Object.assign({}, c) : null)),
      cuePoint: d.cuePoint,
    });
    emitPads(d);
  }
  const padsQueued = new Set();
  function emitPads(d) {
    if (padsQueued.has(d.n)) return;
    padsQueued.add(d.n);
    queueMicrotask(() => { padsQueued.delete(d.n); DJ.bus.emit('deck:pads', { deck: d.n }); });
  }
  const gridTimers = {};
  function emitGrid(d) {
    clearTimeout(gridTimers[d.n]);
    gridTimers[d.n] = setTimeout(() => DJ.bus.emit('deck:grid', { deck: d.n, trackId: d.track ? d.track.id : null, bpm: d.bpm, firstBeat: d.firstBeat }), 250);
  }

  /* ================================================================== *
   * Transport buttons (CDJ style)
   * ================================================================== */
  function playPress(d) {
    if (!d.loaded) return;
    if (shiftFor(d.n)) { seek(d, d.cuePoint); setPlaying(d, true); return; }     // stutter
    if (d.cuePreview || d.hotPreview) { d.previewLatched = true; return; }      // keep playing after release
    setPlaying(d, !d.playing);
  }
  function cuePress(d) {
    if (!d.loaded) return;
    if (shiftFor(d.n)) { seek(d, 0); return; }
    if (d.playing && !d.cuePreview && !d.hotPreview) {
      slipCancel(d);
      setPlaying(d, false); seek(d, d.cuePoint);
      return;
    }
    if (d.playing) return;
    const p = curPos(d);
    if (Math.abs(p - d.cuePoint) > 0.004) {
      const q = quantizeIf(d, p);
      d.cuePoint = q;
      if (Math.abs(q - p) > 1e-6) seek(d, q);
      emitCues(d);
    } else {
      d.cuePreview = true; d.previewLatched = false;
      setPlaying(d, true);
    }
    updateStates(d);
  }
  function cueRelease(d) {
    if (!d.cuePreview) return;
    d.cuePreview = false;
    if (!d.previewLatched) { setPlaying(d, false); seek(d, d.cuePoint); }
    d.previewLatched = false;
    updateStates(d);
  }

  /* ================================================================== *
   * Performance pads
   * ================================================================== */
  function padPress(d, i, vel) {
    const mode = d.padmode;
    d.held.set(i, { mode });
    switch (mode) {
      case 0: hotcuePress(d, i); break;
      case 1: rollPress(d, i); break;
      case 2: case 6: slicerPress(d, i, mode === 6); break;
      case 3: case 7: samplerPad(d, i, mode === 7 ? vel : 1); break;
      case 4: cueLoopPress(d, i); break;
      case 5: savedLoopPress(d, i); break;
      default: break;
    }
    emitPads(d);
  }
  function padRelease(d, i) {
    const h = d.held.get(i);
    if (!h) return;
    d.held.delete(i);
    if (h.mode === 0) hotcueRelease(d, i);
    else if (h.mode === 1) rollRelease(d, i);
    else if (h.mode === 2) slicerRelease(d, i);
    emitPads(d);
  }
  function releaseAllPads(d) { for (const i of [...d.held.keys()]) padRelease(d, i); }

  /* ---- hot cues ---- */
  function hotcuePress(d, i) {
    if (!d.loaded) return;
    if (shiftFor(d.n)) { if (d.hotcues[i - 1]) { d.hotcues[i - 1] = null; emitCues(d); } d.held.delete(i); return; }
    const c = d.hotcues[i - 1];
    if (!c) {
      d.hotcues[i - 1] = { pos: quantizeIf(d, curPos(d)), color: HOT_COLORS[i - 1], label: '' };
      d.held.delete(i);
      emitCues(d);
      return;
    }
    if (!d.playing) {                                    // preview while held
      seek(d, c.pos);
      d.hotPreview = i; d.previewLatched = false;
      setPlaying(d, true);
    } else {
      if (slipStart(d, 'hotcue')) d.held.get(i).slip = true;
      seek(d, c.pos, true);                              // phase-preserving when quantize is on
    }
  }
  function hotcueRelease(d, i) {
    if (d.hotPreview === i) {
      d.hotPreview = 0;
      if (!d.previewLatched) { const c = d.hotcues[i - 1]; setPlaying(d, false); if (c) seek(d, c.pos); }
      d.previewLatched = false;
      updateStates(d);
    } else slipEnd(d, 'hotcue');
  }

  /* ---- roll ---- */
  function rollPress(d, i) {
    if (!d.loaded || !d.playing) return;
    const size = clamp(DJ.ROLL_SIZES[i - 1] * Math.pow(2, d.params[1]), LOOP_MIN, 32);
    const p = curPos(d);
    const a = quantizeOn() && d.bpm ? floorGrid(d, p, size) : p;
    if (!d.roll) {
      d.roll = { pad: i, prev: Object.assign({}, d.loop) };
      slipStart(d, 'roll', true);
    } else d.roll.pad = i;
    d.loop = { in: a, out: a + size * beatLen(d), enabled: true, beats: size };
    sendLoop(d);
    updateStates(d);
  }
  function rollRelease(d, i) {
    if (!d.roll || d.roll.pad !== i) return;
    const other = [...d.held.entries()].filter(([, h]) => h.mode === 1).map(([k]) => k).pop();
    if (other) { rollPress(d, other); return; }
    const prev = d.roll.prev;
    d.roll = null;
    d.loop = Object.assign({}, prev);
    sendLoop(d);
    slipEnd(d, 'roll');
    updateStates(d);
  }

  /* ---- slicer ---- */
  function slicerDomainAt(d, t) {
    const beats = 8 * Math.pow(2, d.params[d.padmode === 6 ? 6 : 2]);
    const b = beatAtD(d, t);
    return { start: Math.floor(b / beats + 1e-6) * beats, beats };
  }
  function slicerPress(d, i, loopMode) {
    if (!d.loaded) return;
    const ref = loopMode ? curPos(d) : ghostPos(d);
    if (loopMode) { if (!d.slicerDom) d.slicerDom = slicerDomainAt(d, ref); }
    else if (!d.slicer) d.slicerDom = slicerDomainAt(d, ref);       // domain stays fixed while pads are held
    const dom = d.slicerDom, sl = dom.beats / 8;
    const cur = beatAtD(d, curPos(d));
    const off = ((cur % sl) + sl) % sl;                  // keep the position inside the slice
    const a = timeOfBeatD(d, dom.start + (i - 1) * sl);
    if (!d.playing) { seek(d, a); return; }
    if (loopMode) { seek(d, timeOfBeatD(d, dom.start + (i - 1) * sl + off)); return; }
    if (!d.slicer) { d.slicer = { pad: i, prev: Object.assign({}, d.loop) }; slipStart(d, 'slicer', true); } else d.slicer.pad = i;
    d.loop = { in: a, out: a + sl * beatLen(d), enabled: true, beats: sl };
    sendLoop(d);
    seek(d, timeOfBeatD(d, dom.start + (i - 1) * sl + off));
    updateStates(d);
  }
  function slicerRelease(d, i) {
    if (!d.slicer || d.slicer.pad !== i) return;
    const other = [...d.held.entries()].filter(([, h]) => h.mode === 2).map(([k]) => k).pop();
    if (other) { slicerPress(d, other, false); return; }
    d.loop = Object.assign({}, d.slicer.prev);
    d.slicer = null; d.slicerDom = null;
    sendLoop(d);
    slipEnd(d, 'slicer');
    updateStates(d);
  }
  function enterSlicerLoop(d) {
    if (!d.loaded) return;
    d.slicerDom = slicerDomainAt(d, curPos(d));
    const a = timeOfBeatD(d, d.slicerDom.start), b = timeOfBeatD(d, d.slicerDom.start + d.slicerDom.beats);
    d.loop = { in: a, out: b, enabled: true, beats: d.slicerDom.beats };
    sendLoop(d); updateStates(d);
  }

  /* ---- sampler pads ---- */
  let emptySlotToast = 0;
  function samplerPad(d, i, vel) {
    const slot = sampler.bank * 8 + (i - 1);
    if (shiftFor(d.n)) { sampler.stop(slot); return; }
    if (sampler.slots[slot]) sampler.play(slot, vel);
    else if (performance.now() - emptySlotToast > 4000) { emptySlotToast = performance.now(); toast('Sampler pad ' + i + ' (bank ' + (sampler.bank + 1) + ') is empty.'); }
  }

  /* ---- cue loop ---- */
  function cueLoopPress(d, i) {
    if (!d.loaded) return;
    if (shiftFor(d.n)) { if (d.hotcues[i - 1]) { d.hotcues[i - 1] = null; emitCues(d); } return; }
    let c = d.hotcues[i - 1];
    if (!c) { c = d.hotcues[i - 1] = { pos: quantizeIf(d, curPos(d)), color: HOT_COLORS[i - 1], label: '' }; emitCues(d); }
    if (d.loop.enabled && d.cueLoopPad === i) { exitLoop(d); return; }
    enterLoop(d, c.pos, c.pos + d.loopBeats * beatLen(d), d.loopBeats);
    seek(d, c.pos, true);
    d.cueLoopPad = i;
  }

  /* ---- saved loops ---- */
  function savedLoopPress(d, i) {
    if (!d.loaded) return;
    if (shiftFor(d.n)) { if (d.savedLoops[i - 1]) { d.savedLoops[i - 1] = null; emitCues(d); } return; }
    const s = d.savedLoops[i - 1];
    const L = d.loop;
    if (!s) {
      if (L.in != null && L.out > L.in && (L.enabled || d.pendingIn == null)) {
        d.savedLoops[i - 1] = { in: L.in, out: L.out, color: HOT_COLORS[i - 1] };
        emitCues(d);
      } else toast('Set a loop first, then press an empty pad to save it.');
      return;
    }
    if (L.enabled && Math.abs(L.in - s.in) < 1e-4 && Math.abs(L.out - s.out) < 1e-4) { exitLoop(d); return; }
    enterLoop(d, s.in, s.out, (s.out - s.in) / beatLen(d));
    const p = curPos(d);
    if (p < s.in || p >= s.out) seek(d, s.in, true);
  }

  /* ---- pad modes / parameter ---- */
  const PARAM_RANGE = [[0, 0], [-3, 3], [-1, 2], [0, 3], [-3, 3], [0, 0], [-1, 2], [0, 3]];
  function setPadMode(d, mode) {
    mode = clamp(mode | 0, 0, 7);
    if (mode === d.padmode) return;
    releaseAllPads(d);
    if (d.padmode === 6 && d.loop.enabled) exitLoop(d);
    d.padmode = mode; d.slicerDom = null;
    if (mode === 3 || mode === 7) d.params[mode] = sampler.bank;
    if (mode === 4) d.params[4] = Math.round(Math.log2(d.loopBeats / 4));
    ctl.set('d' + d.n + '.pad_param', d.params[mode], 'engine');
    if (mode === 6 && d.playing) enterSlicerLoop(d);
    emitPads(d);
  }
  function changeParam(d, delta) {
    const m = d.padmode, [lo, hi] = PARAM_RANGE[m];
    if (m === 3 || m === 7) {
      sampler.bank = clamp(sampler.bank + delta, 0, 3);
      for (const k of DJ.DECKS) { const x = decks[k]; if (x && (x.padmode === 3 || x.padmode === 7)) { x.params[x.padmode] = sampler.bank; ctl.set('d' + k + '.pad_param', sampler.bank, 'engine'); emitPads(x); } }
      return;
    }
    if (m === 4) { setLoopBeats(d, d.loopBeats * (delta > 0 ? 2 : 0.5)); d.params[4] = Math.round(Math.log2(d.loopBeats / 4)); }
    else d.params[m] = clamp(d.params[m] + delta, lo, hi);
    if (m === 6 && d.loop.enabled) enterSlicerLoop(d);
    if (m === 2) d.slicerDom = null;
    ctl.set('d' + d.n + '.pad_param', d.params[m], 'engine');
    emitPads(d);
  }

  const OFF = Object.freeze({ color: null, lit: false, blink: false });
  /** Pad LED state for the current mode. Cheap: called per frame per pad. */
  function padState(n, i) {
    const d = decks[n];
    if (!d) return OFF;
    const mode = d.padmode;
    switch (mode) {
      case 0: {
        const c = d.hotcues[i - 1];
        return c && d.loaded ? { color: colorHex(c.color), lit: true, blink: d.hotPreview === i } : OFF;
      }
      case 1:
        return { color: d.loaded ? MODE_COLORS[1] : null, lit: !!(d.roll && d.roll.pad === i), blink: false };
      case 2: case 6: {
        if (!d.loaded) return OFF;
        const dom = d.slicerDom || slicerDomainAt(d, mode === 2 ? ghostPos(d) : curPos(d));
        const sl = dom.beats / 8;
        const idx = Math.floor((beatAtD(d, curPos(d)) - dom.start) / sl + 1e-6);
        return { color: MODE_COLORS[mode], lit: idx === i - 1, blink: !!(d.slicer && d.slicer.pad === i) };
      }
      case 3: case 7: {
        const slot = sampler.bank * 8 + i - 1;
        if (!sampler.slots[slot]) return OFF;
        return { color: MODE_COLORS[mode], lit: sampler.isPlaying(slot), blink: false };
      }
      case 4: {
        const c = d.hotcues[i - 1];
        if (!c || !d.loaded) return OFF;
        return { color: colorHex(c.color), lit: d.loop.enabled && d.cueLoopPad === i, blink: false };
      }
      case 5: {
        if (!d.loaded) return OFF;
        const s = d.savedLoops[i - 1], L = d.loop;
        if (!s) return L.enabled ? { color: MODE_COLORS[5], lit: false, blink: true } : OFF;
        const active = L.enabled && Math.abs(L.in - s.in) < 1e-4 && Math.abs(L.out - s.out) < 1e-4;
        return { color: colorHex(s.color), lit: active, blink: false };
      }
      default: return OFF;
    }
  }

  /* ================================================================== *
   * Jog wheel
   * ================================================================== */
  function jog(n, delta) {
    const d = decks[n];
    if (!d || !d.loaded || !delta || !isFinite(delta)) return;
    const k = 'd' + n + '.';
    if (ctl.get(k + 'grid_slide') > 0) {                // slide the grid (1 rev = half a beat)
      d.firstBeat += delta * beatLen(d) * 0.5;
      emitGrid(d); updateStates(d);
      return;
    }
    if (ctl.get(k + 'grid_adjust') > 0) {               // stretch the grid around the playhead
      if (!d.bpm) d.bpm = 120;
      const p = curPos(d), b = beatAtD(d, p);
      d.bpm = clamp(d.bpm + delta * 2, 40, 250);
      d.firstBeat = p - (b * 60) / d.bpm;
      if (d.synced && !d.master) matchTempo(d);
      if (d.master) for (const x of DJ.DECKS) { const s = decks[x]; if (s && s !== d && s.synced) matchTempo(s); }
      emitGrid(d); updateStates(d);
      return;
    }
    if (shiftFor(n)) { seekRel(d, delta * 1.8 * 20); return; }        // fast search
    if (d.touch && ctl.get(k + 'vinyl')) { post(d, { t: 'scratch', d: delta }); return; }
    if (d.playing) { d.jogBend = clamp(d.jogBend + delta * 3, -0.6, 0.6); return; }   // pitch bend
    seekRel(d, delta * 1.8);                            // fine search while paused
  }

  /* ================================================================== *
   * Mixer: channel strips
   * input select → autogain → TRIM → LR4 isolator → COLOR FX → (PFL tap) → fader → x-fader → FX routing
   * ================================================================== */
  function buildChannel(c) {
    const ch = { c };
    ch.deckIn = gainNode(1); ch.blIn = gainNode(0);
    ch.sum = gainNode(1); ch.autogain = gainNode(1); ch.trim = gainNode(1);
    ch.deckIn.connect(ch.sum); ch.blIn.connect(ch.sum);
    ch.sum.connect(ch.autogain); ch.autogain.connect(ch.trim);
    // 3-band Linkwitz-Riley (24 dB/oct) isolator, crossovers 250 Hz / 3.2 kHz; allpass keeps the sum flat
    const F1 = 250, F2 = 3200;
    const lp1a = biquad('lowpass', F1), lp1b = biquad('lowpass', F1), ap2 = biquad('allpass', F2);
    const hp1a = biquad('highpass', F1), hp1b = biquad('highpass', F1);
    const lp2a = biquad('lowpass', F2), lp2b = biquad('lowpass', F2), hp2a = biquad('highpass', F2), hp2b = biquad('highpass', F2);
    ch.low = gainNode(1); ch.mid = gainNode(1); ch.hi = gainNode(1); ch.eqOut = gainNode(1);
    ch.trim.connect(lp1a); lp1a.connect(lp1b); lp1b.connect(ap2); ap2.connect(ch.low);
    ch.trim.connect(hp1a); hp1a.connect(hp1b);
    hp1b.connect(lp2a); lp2a.connect(lp2b); lp2b.connect(ch.mid);
    hp1b.connect(hp2a); hp2a.connect(hp2b); hp2b.connect(ch.hi);
    ch.low.connect(ch.eqOut); ch.mid.connect(ch.eqOut); ch.hi.connect(ch.eqOut);
    // colour FX
    ch.color = buildColorFx();
    ch.eqOut.connect(ch.color.input);
    ch.pfl = gainNode(0);
    ch.color.output.connect(ch.pfl);
    ch.fader = gainNode(1); ch.xf = gainNode(1); ch.route = gainNode(1);
    ch.color.output.connect(ch.fader); ch.fader.connect(ch.xf); ch.xf.connect(ch.route);
    ch.meter = makeMeter(ch.fader);
    ch.dest = null;
    return ch;
  }
  /** knob 0 = kill, 0.5 = 0 dB, 1 = +6 dB */
  function eqGain(v) {
    if (v <= 0.004) return 0;
    if (v < 0.5) return U.dbToGain(-40 * Math.pow(1 - v / 0.5, 1.4));
    return U.dbToGain(12 * (v - 0.5));
  }
  /** TRIM: −∞ … 0 dB at centre … +9 dB */
  function trimGain(v) { return v < 0.5 ? Math.pow(v / 0.5, 2.2) : U.dbToGain(18 * (v - 0.5)); }
  function faderGain(v) { const c = ctl.get('mix.fader_curve'); return v <= 0 ? 0 : Math.pow(v, 0.35 + c * 2.65); }
  /** crossfader gain for one side; x = distance travelled towards the other side (0..1) */
  function xfGain(x) {
    const c = ctl.get('mix.xf_curve');
    const s = 1 + c * c * 49;                     // 1 = constant power … 50 = sharp cut
    const y = clamp((1 - x) * s, 0, 1);
    return Math.sin((y * Math.PI) / 2);
  }
  function applyChannel(c) {
    const ch = chans[c]; if (!ch) return;
    const k = 'ch' + c + '.';
    setP(ch.trim.gain, trimGain(ctl.get(k + 'trim')));
    setP(ch.hi.gain, eqGain(ctl.get(k + 'hi')));
    setP(ch.mid.gain, eqGain(ctl.get(k + 'mid')));
    setP(ch.low.gain, eqGain(ctl.get(k + 'low')));
    setP(ch.pfl.gain, ctl.get(k + 'pfl') ? 1 : 0);
    setP(ch.fader.gain, faderGain(ctl.get(k + 'fader')), 0.006);
    applyXf(c);
    applyColor(c);
  }
  function applyXf(c) {
    const ch = chans[c]; if (!ch) return;
    const a = ctl.get('ch' + c + '.xf_assign') | 0, x = ctl.get('mix.xfader');
    setP(ch.xf.gain, a === 1 ? 1 : a === 0 ? xfGain(x) : xfGain(1 - x), 0.004);
  }
  function applyInputs() {
    let anyBl = false;
    for (const c of DJ.CHANNELS) {
      const ch = chans[c]; if (!ch) continue;
      const bl = (ctl.get('ch' + c + '.input') | 0) === 1;
      anyBl = anyBl || bl;
      setP(ch.deckIn.gain, bl ? 0 : 1, 0.01);
      setP(ch.blIn.gain, bl ? 1 : 0, 0.01);
      applyAutogain(c);
    }
    if (G) setP(G.blDirect.gain, anyBl ? 0 : 1, 0.01);
  }
  function applyAutogain(c) {
    const ch = chans[c], d = decks[c];
    if (!ch) return;
    const bl = (ctl.get('ch' + c + '.input') | 0) === 1;
    const db = !bl && d && d.track && ctl.get('g.autogain') && isFinite(d.track.gainDb) ? clamp(+d.track.gainDb, -18, 12) : 0;
    setP(ch.autogain.gain, U.dbToGain(db), 0.05);
  }
  /** Channel → master / FX unit 1 / FX unit 2 / unit 1 then 2 (series). */
  function applyRouting(c) {
    const ch = chans[c]; if (!ch || !G) return;
    const f1 = !!ctl.get('ch' + c + '.fx1'), f2 = !!ctl.get('ch' + c + '.fx2');
    let dest = G.masterSum;
    if (f1 && f2) dest = seriesUnit().input;
    else if (f1) dest = units[1][0].input;
    else if (f2) dest = units[2][0].input;
    if (ch.dest === dest) return;
    safeDisconnect(ch.route);
    ch.route.connect(dest);
    ch.dest = dest;
  }

  /* ================================================================== *
   * Sound colour FX (per channel): FILTER / ECHO / JET / PITCH
   * ================================================================== */
  function buildColorFx() {
    const X = { input: gainNode(1), output: gainNode(1) };
    X.lp = biquad('lowpass', 22000); X.hp = biquad('highpass', 10);
    X.input.connect(X.lp); X.lp.connect(X.hp);
    X.dry = gainNode(1); X.hp.connect(X.dry); X.dry.connect(X.output);
    // echo: delay with a filter in the feedback loop
    X.echoSend = gainNode(0); X.echoDelay = ctx.createDelay(4); X.echoFilt = biquad('lowpass', 20000, 1);
    X.echoFb = gainNode(0); X.echoWet = gainNode(0);
    X.hp.connect(X.echoSend); X.echoSend.connect(X.echoDelay); X.echoDelay.connect(X.echoFilt);
    X.echoFilt.connect(X.echoFb); X.echoFb.connect(X.echoDelay); X.echoFilt.connect(X.echoWet); X.echoWet.connect(X.output);
    // jet: swept short delay summed with dry (comb)
    X.jetSend = gainNode(0); X.jetDelay = ctx.createDelay(0.05); X.jetDelay.delayTime.value = 0.004;
    X.jetLfo = osc('triangle', 0.25); X.jetDepth = gainNode(0.003); X.jetWet = gainNode(0); X.jetFb = gainNode(0);
    X.jetLfo.connect(X.jetDepth); X.jetDepth.connect(X.jetDelay.delayTime); X.jetLfo.start();
    X.hp.connect(X.jetSend); X.jetSend.connect(X.jetDelay); X.jetDelay.connect(X.jetWet); X.jetWet.connect(X.output);
    X.jetDelay.connect(X.jetFb); X.jetFb.connect(X.jetDelay);
    // pitch
    X.pitchSend = gainNode(0); X.ps = makePitchShifter(); X.pitchWet = gainNode(0);
    X.hp.connect(X.pitchSend); X.pitchSend.connect(X.ps.input); X.ps.output.connect(X.pitchWet); X.pitchWet.connect(X.output);
    X.state = '';
    return X;
  }
  function applyColor(c) {
    const ch = chans[c]; if (!ch) return;
    const X = ch.color;
    const v = ctl.get('ch' + c + '.color'), type = ctl.get('mix.color_fx') | 0, p = ctl.get('mix.color_param');
    const off = v - 0.5, active = Math.abs(off) > 0.02;
    const amt = active ? (Math.abs(off) - 0.02) / 0.48 : 0, left = off < 0;
    const beat = 60 / E.masterBpm();
    // FILTER (0..3 = ECHO, JET, PITCH, FILTER)
    if (type === 3 && active) {
      const q = BW_DB + p * 15 * Math.min(1, amt * 4);      // resonance (dB) grows with COLOR PARAMETER
      if (left) { setP(X.lp.frequency, 20000 * Math.pow(80 / 20000, amt), 0.02); setP(X.lp.Q, q); setP(X.hp.frequency, 10); setP(X.hp.Q, BW_DB); }
      else { setP(X.hp.frequency, 20 * Math.pow(8000 / 20, amt), 0.02); setP(X.hp.Q, q); setP(X.lp.frequency, 22000); setP(X.lp.Q, BW_DB); }
    } else {
      setP(X.lp.frequency, 22000); setP(X.lp.Q, BW_DB); setP(X.hp.frequency, 10); setP(X.hp.Q, BW_DB);
    }
    // ECHO: beat-synced, LPF in the loop on the left, HPF on the right; amount = feedback + wet
    if (type === 0 && active) {
      setP(X.echoDelay.delayTime, clamp(beat * 0.75, 0.05, 3.9), 0.05);
      X.echoFilt.type = left ? 'lowpass' : 'highpass';
      setP(X.echoFilt.frequency, left ? 18000 * Math.pow(500 / 18000, amt) : 30 * Math.pow(4000 / 30, amt), 0.03);
      setP(X.echoSend.gain, 1, 0.01);
      setP(X.echoFb.gain, clamp(amt * (0.45 + 0.45 * p), 0, 0.9));
      setP(X.echoWet.gain, clamp(0.25 + amt * 1.1, 0, 1));
    } else {
      setP(X.echoSend.gain, 0, 0.01);
      setP(X.echoFb.gain, Math.min(X.echoFb.gain.value, 0.45), 0.08);     // tail rings out, then fades
    }
    // JET: flanger, left = slow deep sweep, right = fast bright sweep
    if (type === 1 && active) {
      setP(X.jetLfo.frequency, 1 / (beat * (left ? 8 : 2)), 0.05);
      setP(X.jetDelay.delayTime, 0.0035 + p * 0.004, 0.05);
      setP(X.jetDepth.gain, 0.0012 + 0.0022 * amt);
      setP(X.jetSend.gain, 1, 0.01);
      setP(X.jetFb.gain, (left ? -1 : 1) * clamp(amt * 0.75, 0, 0.75));
      setP(X.jetWet.gain, clamp(0.3 + amt, 0, 1));
    } else { setP(X.jetSend.gain, 0, 0.01); setP(X.jetWet.gain, 0, 0.03); setP(X.jetFb.gain, 0, 0.03); }
    // PITCH: ±12 semitones
    if (type === 2 && active) {
      const st = (left ? -1 : 1) * amt * 12;
      X.ps.set(Math.pow(2, st / 12), 0.05 + p * 0.09);
      const wet = clamp(amt * 10, 0, 1);
      setP(X.pitchSend.gain, 1, 0.01); setP(X.pitchWet.gain, wet, 0.02); setP(X.dry.gain, 1 - wet, 0.02);
    } else {
      setP(X.pitchSend.gain, 0, 0.01); setP(X.pitchWet.gain, 0, 0.02); setP(X.dry.gain, 1, 0.02);
    }
  }

  /* ================================================================== *
   * Beat FX units (3 slots each, in series)
   * ================================================================== */
  /** One effect instance. kind: 'send' (dry stays, tails ring out), 'mix' (dry/wet crossfade), 'full' (100 % wet). */
  function makeEffect(type) {
    const input = gainNode(1), output = gainNode(1);
    const oscs = [], extra = [];
    const fx = { type, input, output, kind: 'mix', T: 0.5, lvl: 0.5, setTiming() {}, setLevel() {}, onStart() {} };
    switch (type) {
      case 'ECHO': {
        fx.kind = 'send';
        const d = ctx.createDelay(8), lp = biquad('lowpass', 7000), hp = biquad('highpass', 120), fb = gainNode(0.5);
        input.connect(d); d.connect(lp); lp.connect(hp); hp.connect(fb); fb.connect(d); hp.connect(output);
        fx.setTiming = (T) => setP(d.delayTime, clamp(T, 0.01, 7.9), 0.05);
        fx.setLevel = (l) => setP(fb.gain, 0.35 + 0.45 * l);
        break;
      }
      case 'PING PONG': {
        fx.kind = 'send';
        const mono = gainNode(1); mono.channelCount = 1; mono.channelCountMode = 'explicit'; mono.channelInterpretation = 'speakers';
        const dl = ctx.createDelay(8), dr = ctx.createDelay(8), fb = gainNode(0.55), lp = biquad('lowpass', 8000);
        const merge = ctx.createChannelMerger(2);
        input.connect(mono); mono.connect(dl); dl.connect(merge, 0, 0); dl.connect(dr); dr.connect(merge, 0, 1);
        dr.connect(lp); lp.connect(fb); fb.connect(dl); merge.connect(output);
        fx.setTiming = (T) => { const t = clamp(T, 0.01, 7.9); setP(dl.delayTime, t, 0.05); setP(dr.delayTime, t, 0.05); };
        fx.setLevel = (l) => setP(fb.gain, 0.35 + 0.45 * l);
        break;
      }
      case 'REVERB': {
        fx.kind = 'send';
        const hp = biquad('highpass', 180), conv = ctx.createConvolver(), pre = ctx.createDelay(0.5), tone = biquad('lowpass', 9000);
        conv.buffer = getReverbIR();
        input.connect(hp); hp.connect(pre); pre.connect(conv); conv.connect(tone); tone.connect(output);
        fx.setTiming = (T) => setP(pre.delayTime, clamp(T * 0.08, 0, 0.12), 0.05);
        fx.setLevel = (l) => setP(tone.frequency, 4000 + 9000 * l);
        break;
      }
      case 'DELAY': {
        fx.kind = 'send';
        const d = ctx.createDelay(8), fb = gainNode(0.2);
        input.connect(d); d.connect(output); d.connect(fb); fb.connect(d);
        fx.setTiming = (T) => setP(d.delayTime, clamp(T, 0.01, 7.9), 0.05);
        fx.setLevel = (l) => setP(fb.gain, 0.1 + 0.25 * l);
        break;
      }
      case 'FLANGER': {
        const d = ctx.createDelay(0.05), lfo = osc('triangle', 0.25), depth = gainNode(0.0035), fb = gainNode(0.55), wet = gainNode(0.75), norm = gainNode(0.6);
        d.delayTime.value = 0.0065;
        lfo.connect(depth); depth.connect(d.delayTime); oscs.push(lfo);
        input.connect(norm); input.connect(d); d.connect(fb); fb.connect(d); d.connect(wet); wet.connect(norm); norm.connect(output);
        fx.setTiming = (T) => setP(lfo.frequency, 1 / clamp(T, 0.05, 64), 0.05);
        fx.setLevel = (l) => setP(fb.gain, 0.3 + 0.5 * l);
        break;
      }
      case 'PHASER': {
        const lfo = osc('sine', 0.25), depth = gainNode(2400), norm = gainNode(0.5);
        lfo.connect(depth); oscs.push(lfo);
        let prev = input;
        for (let i = 0; i < 6; i++) { const ap = biquad('allpass', 600 + i * 180, 0.6); depth.connect(ap.detune); prev.connect(ap); prev = ap; }
        input.connect(norm); prev.connect(norm); norm.connect(output);
        fx.setTiming = (T) => setP(lfo.frequency, 1 / clamp(T, 0.05, 64), 0.05);
        fx.setLevel = (l) => setP(depth.gain, 1200 + 2400 * l);
        break;
      }
      case 'FILTER LFO': {
        const f = biquad('lowpass', 1400, 8), lfo = osc('sine', 0.25), depth = gainNode(3000);
        lfo.connect(depth); depth.connect(f.detune); oscs.push(lfo);
        input.connect(f); f.connect(output);
        fx.setTiming = (T) => setP(lfo.frequency, 1 / clamp(T, 0.05, 64), 0.05);
        fx.setLevel = (l) => { setP(f.Q, 3 + 12 * l); setP(depth.gain, 1800 + 2400 * l); };
        break;
      }
      case 'HPF': {
        fx.kind = 'full';
        const f = biquad('highpass', 20, 6), f2 = biquad('highpass', 20);
        input.connect(f); f.connect(f2); f2.connect(output);
        fx.setLevel = (l) => { const hz = 20 * Math.pow(400, l); setP(f.frequency, hz, 0.03); setP(f2.frequency, hz, 0.03); };
        break;
      }
      case 'LPF': {
        fx.kind = 'full';
        const f = biquad('lowpass', 20000, 6), f2 = biquad('lowpass', 20000);
        input.connect(f); f.connect(f2); f2.connect(output);
        fx.setLevel = (l) => { const hz = 20000 * Math.pow(1 / 200, l); setP(f.frequency, hz, 0.03); setP(f2.frequency, hz, 0.03); };
        break;
      }
      case 'TRANS': {
        fx.kind = 'full';
        const gate = gainNode(1), amp = gainNode(0.5), smooth = biquad('lowpass', 400);
        input.connect(gate); gate.connect(output);
        let lfo = null;
        const restart = () => {                          // phase-aligned to the master beat grid
          if (lfo) { try { lfo.stop(); } catch (e) { /* */ } safeDisconnect(lfo); }
          lfo = osc('square', 1 / fx.T);
          lfo.connect(smooth); smooth.connect(amp); amp.connect(gate.gain);
          const now = ctx.currentTime, nb = E.nextBeatTime(1);
          let st = now + 0.005;
          if (nb) st = nb - Math.floor((nb - now - 0.005) / fx.T) * fx.T;
          lfo.start(Math.max(now, st));
          oscs[0] = lfo;
        };
        fx.setTiming = (T) => { const changed = Math.abs(T - fx.T) / fx.T > 0.02 || !lfo; fx.T = clamp(T, 0.02, 32); if (changed) restart(); else setP(lfo.frequency, 1 / fx.T, 0.02); };
        fx.setLevel = (l) => { setP(gate.gain, 1 - l / 2); setP(amp.gain, l / 2); };
        fx.onStart = () => restart();
        break;
      }
      case 'BITCRUSH': {
        const drive = gainNode(1), ws = ctx.createWaveShaper(), post = gainNode(0.9), lp = biquad('lowpass', 12000);
        input.connect(drive); drive.connect(ws); ws.connect(lp); lp.connect(post); post.connect(output);
        let bits = 0;
        fx.setLevel = (l) => {
          const b = Math.round(12 - l * 9);
          if (b !== bits) {
            bits = b;
            const steps = Math.pow(2, b - 1), n = 8192, c = new Float32Array(n);
            for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = Math.round(x * steps) / steps; }
            ws.curve = c;
          }
          setP(drive.gain, 1 + l * 1.5); setP(lp.frequency, 12000 - l * 8000);
        };
        break;
      }
      case 'SPIRAL': {
        fx.kind = 'send';
        const d = ctx.createDelay(8), ps = makePitchShifter(), fb = gainNode(0.6), hp = biquad('highpass', 150);
        ps.set(Math.pow(2, 2 / 12), 0.07);
        input.connect(d); d.connect(output); d.connect(ps.input); ps.output.connect(hp); hp.connect(fb); fb.connect(d);
        extra.push(ps);
        fx.setTiming = (T) => setP(d.delayTime, clamp(T, 0.02, 7.9), 0.05);
        fx.setLevel = (l) => setP(fb.gain, 0.45 + 0.4 * l);
        break;
      }
      default: input.connect(output);
    }
    for (const o of oscs) if (o) o.start();
    fx.dispose = () => {
      for (const o of oscs) { try { o.stop(); } catch (e) { /* */ } }
      for (const x of extra) x.dispose();
      safeDisconnect(input); safeDisconnect(output);
    };
    return fx;
  }

  class FxSlot {
    constructor(u, s, unitIn) {
      this.u = u; this.s = s;
      this.in = unitIn; this.out = gainNode(1);
      this.dry = gainNode(1); this.in.connect(this.dry); this.dry.connect(this.out);
      this.cur = null;
      this.update();
    }
    update() {
      const k = 'fx' + this.u + '.', s = this.s;
      const type = (DJ.FX_TYPES || [])[ctl.get(k + 'type' + s) | 0] || 'ECHO';
      if (!this.cur || this.cur.fx.type !== type) this.setType(type);
      const on = !!ctl.get(k + 'on' + s), lvl = ctl.get(k + 'lvl' + s);
      const c = this.cur, fx = c.fx;
      fx.setTiming(fxTime(this.u)); fx.setLevel(lvl);
      if (on && !c.on) fx.onStart();
      c.on = on;
      if (fx.kind === 'send') { setP(this.dry.gain, 1); setP(c.send.gain, on ? 1 : 0, 0.008); setP(c.wet.gain, 0.15 + 0.85 * lvl, 0.02); }
      else if (fx.kind === 'full') { setP(this.dry.gain, on ? 0 : 1, 0.01); setP(c.send.gain, on ? 1 : 0, 0.01); setP(c.wet.gain, on ? 1 : 0, 0.01); }
      else { setP(this.dry.gain, on ? 1 - lvl : 1, 0.015); setP(c.send.gain, on ? 1 : 0, 0.01); setP(c.wet.gain, on ? lvl : 0, 0.015); }
    }
    setType(type) {
      const old = this.cur;
      if (old) {                                     // let echo/reverb tails ring out, then free them
        setP(old.send.gain, 0, 0.008);
        if (old.fx.kind !== 'send' || !old.on) setP(old.wet.gain, 0, 0.02);
        setTimeout(() => { safeDisconnect(old.send); safeDisconnect(old.wet); old.fx.dispose(); }, old.fx.kind === 'send' ? 9000 : 400);
      }
      const fx = makeEffect(type);
      const send = gainNode(0), wet = gainNode(0);
      this.in.connect(send); send.connect(fx.input); fx.output.connect(wet); wet.connect(this.out);
      this.cur = { fx, send, wet, on: false };
    }
  }
  class FxUnit {
    constructor(u) {
      this.u = u;
      this.input = gainNode(1);
      this.slots = [];
      let node = this.input;
      for (let s = 1; s <= 3; s++) { const slot = new FxSlot(u, s, node); this.slots.push(slot); node = slot.out; }
      this.output = node;
    }
    update() { for (const s of this.slots) s.update(); }
  }
  /** Unit 1's twin for channels assigned to both units (unit 1 → unit 2 in series). */
  function seriesUnit() {
    if (!units[1][1]) { const u = new FxUnit(1); u.output.connect(units[2][0].input); units[1][1] = u; }
    return units[1][1];
  }
  function fxBpm(u) { const b = ctl.get('fx' + u + '.bpm'); return b > 0 ? b : E.masterBpm(); }
  function fxTime(u) { return ((DJ.FX_BEATS || [])[ctl.get('fx' + u + '.beats') | 0] || 1) * 60 / fxBpm(u); }
  function applyFx(u) {
    for (const inst of units[u]) if (inst) inst.update();
    E.fxParams[u] = [1, 2, 3].map((s) => ({
      type: (DJ.FX_TYPES || [])[ctl.get('fx' + u + '.type' + s) | 0],
      on: !!ctl.get('fx' + u + '.on' + s), level: ctl.get('fx' + u + '.lvl' + s),
      beats: (DJ.FX_BEAT_LABELS || [])[ctl.get('fx' + u + '.beats') | 0], bpm: fxBpm(u),
    }));
  }
  const taps = { 1: [], 2: [] };
  function tap(u) {
    if (shiftFor(u === 1 ? 1 : 2)) { taps[u] = []; ctl.set('fx' + u + '.bpm', 0, 'engine'); applyFx(u); return; }
    const now = performance.now(), t = taps[u];
    if (t.length && now - t[t.length - 1] > 2000) t.length = 0;
    t.push(now);
    if (t.length > 5) t.shift();
    if (t.length >= 2) {
      const iv = (t[t.length - 1] - t[0]) / (t.length - 1);
      const bpm = clamp(60000 / iv, 50, 220);
      ctl.set('fx' + u + '.bpm', Math.round(bpm * 10) / 10, 'engine');
      applyFx(u);
    }
  }

  /* ================================================================== *
   * Master section, headphones (cue), booth, outputs
   * ================================================================== */
  function makeMeter(src, stereo) {
    if (stereo) {
      const sp = ctx.createChannelSplitter(2);
      src.connect(sp);
      const a = ctx.createAnalyser(), b = ctx.createAnalyser();
      a.fftSize = b.fftSize = 1024;
      sp.connect(a, 0); sp.connect(b, 1);
      return { an: [a, b], buf: new Float32Array(1024), v: [0, 0], t: 0 };
    }
    const a = ctx.createAnalyser(); a.fftSize = 1024;
    src.connect(a);
    return { an: [a], buf: new Float32Array(1024), v: [0], t: 0 };
  }
  function buildMaster() {
    G = {};
    G.masterSum = gainNode(1);
    G.limOn = gainNode(1); G.limOff = gainNode(0);
    G.limiter = ctx.createDynamicsCompressor();
    G.limiter.threshold.value = -1.5; G.limiter.knee.value = 0; G.limiter.ratio.value = 20;
    G.limiter.attack.value = 0.002; G.limiter.release.value = 0.12;
    G.postLim = gainNode(1);
    G.masterSum.connect(G.limOn); G.limOn.connect(G.limiter); G.limiter.connect(G.postLim);
    G.masterSum.connect(G.limOff); G.limOff.connect(G.postLim);
    G.masterGain = gainNode(1); G.masterOut = gainNode(1);
    G.postLim.connect(G.masterGain); G.masterGain.connect(G.masterOut);
    // main output (normal stereo, or split-cue: master mono left + cue mono right)
    G.mainNormal = gainNode(1); G.masterOut.connect(G.mainNormal); G.mainNormal.connect(ctx.destination);
    const mono = () => { const g = gainNode(1); g.channelCount = 1; g.channelCountMode = 'explicit'; g.channelInterpretation = 'speakers'; return g; };
    G.splitM = mono(); G.splitC = mono(); G.splitMerge = ctx.createChannelMerger(2); G.splitGain = gainNode(0);
    G.masterOut.connect(G.splitM); G.splitM.connect(G.splitMerge, 0, 0);
    G.splitC.connect(G.splitMerge, 0, 1); G.splitMerge.connect(G.splitGain); G.splitGain.connect(ctx.destination);
    // headphones
    G.cueSum = gainNode(1); G.masterCue = gainNode(0); G.hpCue = gainNode(1); G.hpMaster = gainNode(0);
    G.hpLevel = gainNode(0.7); G.hpOut = gainNode(1);
    G.postLim.connect(G.masterCue); G.masterCue.connect(G.cueSum);
    G.cueSum.connect(G.hpCue); G.postLim.connect(G.hpMaster);
    G.hpCue.connect(G.hpLevel); G.hpMaster.connect(G.hpLevel); G.hpLevel.connect(G.hpOut);
    G.hpOut.connect(G.splitC);
    // booth
    G.boothGain = gainNode(0.7); G.postLim.connect(G.boothGain);
    // sampler, oscillator, beat lab
    G.samplerBus = gainNode(1); G.samplerVol = gainNode(0.8); G.samplerCue = gainNode(0);
    G.samplerBus.connect(G.samplerVol); G.samplerVol.connect(G.masterSum);
    G.samplerBus.connect(G.samplerCue); G.samplerCue.connect(G.cueSum);
    G.oscBus = gainNode(1); G.oscVol = gainNode(0.6); G.oscBus.connect(G.oscVol); G.oscVol.connect(G.masterSum);
    G.blIn = gainNode(1); G.blDirect = gainNode(1); G.blIn.connect(G.blDirect); G.blDirect.connect(G.masterSum);
    G.meterMaster = makeMeter(G.masterOut, true);
    G.meterCue = makeMeter(G.hpOut);
    G.ext = { master: null, cue: null, booth: null };   // {dest, el} for setSinkId outputs
  }
  function applyMaster() {
    if (!G) return;
    const lim = !!ctl.get('mix.limiter');
    setP(G.limOn.gain, lim ? 1 : 0, 0.01); setP(G.limOff.gain, lim ? 0 : 1, 0.01);
    const mv = ctl.get('mix.master');
    setP(G.masterGain.gain, mv <= 0 ? 0 : 1.12 * mv * mv, 0.01);
    const bv = ctl.get('mix.booth');
    setP(G.boothGain.gain, bv <= 0 ? 0 : 1.12 * bv * bv, 0.01);
    const hm = ctl.get('mix.hp_mix');
    setP(G.hpCue.gain, Math.cos((hm * Math.PI) / 2)); setP(G.hpMaster.gain, Math.sin((hm * Math.PI) / 2));
    const hl = ctl.get('mix.hp_level');
    setP(G.hpLevel.gain, hl <= 0 ? 0 : 1.2 * hl * hl);
    setP(G.masterCue.gain, ctl.get('mix.master_cue') ? 1 : 0);
    setP(G.samplerVol.gain, Math.pow(ctl.get('mix.sampler_vol'), 2) * 1.2);
    setP(G.samplerCue.gain, ctl.get('mix.sampler_cue') ? 1 : 0);
    setP(G.oscVol.gain, Math.pow(ctl.get('mix.osc_vol'), 2) * 1.1);
    applySplit();
  }
  function applySplit() {
    const split = !!ctl.get('mix.split_cue') && !E.outputs.cue && !G.ext.master;
    setP(G.mainNormal.gain, split ? 0 : 1, 0.01);
    setP(G.splitGain.gain, split ? 1 : 0, 0.01);
  }

  const canSink = () => typeof HTMLMediaElement !== 'undefined' && typeof HTMLMediaElement.prototype.setSinkId === 'function';
  async function listOutputs() {
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return [];
      const list = await navigator.mediaDevices.enumerateDevices();
      let i = 0;
      return list.filter((x) => x.kind === 'audiooutput').map((x) => ({ deviceId: x.deviceId, label: x.label || (x.deviceId === 'default' ? 'System default' : 'Audio output ' + (++i)) }));
    } catch (e) { return []; }
  }
  /** Route master / cue (headphones) / booth to an output device. '' = default (master) or off (cue, booth). */
  async function setOutput(kind, deviceId) {
    if (!ctx || !G || !['master', 'cue', 'booth'].includes(kind)) return false;
    deviceId = deviceId || '';
    try {
      if (kind === 'master' && typeof ctx.setSinkId === 'function') {
        await ctx.setSinkId(deviceId);
        if (G.ext.master) { dropExt('master'); setP(G.mainNormal.gain, 1); }
      } else if (!deviceId) {
        dropExt(kind);
      } else {
        if (!canSink()) throw Object.assign(new Error('This browser cannot choose audio outputs.'), { name: 'NotSupportedError' });
        let x = G.ext[kind];
        if (!x) {
          const dest = ctx.createMediaStreamDestination();
          const el = new Audio(); el.autoplay = true; el.srcObject = dest.stream;
          x = G.ext[kind] = { dest, el, src: kind === 'master' ? G.masterOut : kind === 'cue' ? G.hpOut : G.boothGain };
          x.src.connect(dest);
          if (kind === 'master') safeDisconnect(G.mainNormal, ctx.destination);
        }
        await x.el.setSinkId(deviceId);
        await x.el.play().catch(() => { /* resumes on the next gesture */ });
      }
      E.outputs[kind] = deviceId;
      U.store.set('engine.outputs', E.outputs);
      applySplit();
      return true;
    } catch (e) {
      const why = e && e.name === 'NotAllowedError' ? 'permission was refused' : e && e.name === 'NotFoundError' ? 'that device is not connected' : (e && e.message) || 'not supported here';
      toast('Could not switch the ' + (kind === 'cue' ? 'headphone' : kind) + ' output: ' + why + '.', 'warn');
      return false;
    }
  }
  function dropExt(kind) {
    const x = G.ext[kind];
    if (!x) return;
    safeDisconnect(x.src, x.dest);
    try { x.el.pause(); x.el.srcObject = null; } catch (e) { /* */ }
    G.ext[kind] = null;
    if (kind === 'master') { try { G.mainNormal.connect(ctx.destination); } catch (e) { /* */ } }
  }

  /* ================================================================== *
   * Sampler (32 slots, 4 banks × 8)
   * ================================================================== */
  const sampler = {
    bank: 0,
    slots: new Array(32).fill(null),
    voices: new Array(32).fill(null),
    load(slot, buffer, name) {
      slot |= 0;
      if (slot < 0 || slot > 31) return;
      this.stop(slot);
      this.slots[slot] = buffer ? { name: String(name || 'Sample ' + (slot + 1)), buffer } : null;
      for (const n of DJ.DECKS) if (decks[n]) emitPads(decks[n]);
    },
    play(slot, velocity = 1) {
      const s = this.slots[slot | 0];
      if (!s || !ctx) return;
      this.stop(slot, 0.004);
      const src = ctx.createBufferSource(), g = gainNode(clamp(velocity, 0.05, 1));
      src.buffer = s.buffer; src.connect(g); g.connect(G.samplerBus);
      const v = { src, g };
      src.onended = () => { if (this.voices[slot] === v) { this.voices[slot] = null; padsChanged(); } safeDisconnect(g); };
      this.voices[slot] = v;
      src.start();
      padsChanged();
    },
    stop(slot, fade = 0.02) {
      const v = this.voices[slot | 0];
      if (!v) return;
      this.voices[slot | 0] = null;
      try { v.g.gain.setTargetAtTime(0, ctx.currentTime, fade / 3); v.src.stop(ctx.currentTime + fade); } catch (e) { /* */ }
      padsChanged();
    },
    isPlaying(slot) { return !!this.voices[slot | 0]; },
  };
  function padsChanged() { for (const n of DJ.DECKS) { const d = decks[n]; if (d && (d.padmode === 3 || d.padmode === 7)) emitPads(d); } }

  /** Default sampler sounds, rendered lazily after app:ready (never blocks init). */
  async function fillDefaultSamples() {
    const S = DJ.synth;
    if (!S || typeof S.renderOneShot !== 'function') return;
    const banks = [
      [['horn', 'Air horn'], ['siren', 'Siren'], ['riser', 'Riser'], ['impact', 'Impact'], ['laser', 'Laser'], ['vox', 'Vox'], ['snareroll', 'Snare roll'], ['sweep', 'Sweep']],
      [['kick', 'Kick'], ['snare', 'Snare'], ['clap', 'Clap'], ['chat', 'Closed hat'], ['ohat', 'Open hat'], ['tom', 'Tom'], ['perc', 'Perc'], ['crash', 'Crash']],
    ];
    for (let b = 0; b < banks.length; b++) {
      for (let i = 0; i < 8; i++) {
        const slot = b * 8 + i, [voice, name] = banks[b][i];
        if (sampler.slots[slot]) continue;
        if (S.VOICES && !S.VOICES[voice]) continue;
        try {
          const bpm = E.masterBpm(), bar = (4 * 60) / bpm;          // build-ups last one bar at the current tempo
          const opts = voice === 'snareroll' ? { bpm } : voice === 'riser' ? { dur: bar } : voice === 'sweep' ? { dur: bar, dir: 1 } : {};
          const buf = await S.renderOneShot(voice, opts);
          if (buf && !sampler.slots[slot]) sampler.load(slot, buf, name);
        } catch (e) { console.warn('[engine] sampler default', voice, e); }
        await new Promise((r) => setTimeout(r, 0));
      }
    }
  }

  /* ================================================================== *
   * Oscillator section (hold buttons)
   * ================================================================== */
  const oscVoices = {};
  function fallbackOsc(type, p) {          // used only when DJ.synth is absent
    const t = ctx.currentTime, out = gainNode(0), nodes = [];
    out.connect(G.oscBus);
    out.gain.setTargetAtTime(0.5, t, 0.01);
    if (type === 'noise') {
      const b = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate), dd = b.getChannelData(0);
      for (let i = 0; i < dd.length; i++) dd[i] = Math.random() * 2 - 1;
      const s = ctx.createBufferSource(); s.buffer = b; s.loop = true;
      const f = biquad('bandpass', 400 + p * 3000, 2); f.frequency.setTargetAtTime(6000 + p * 6000, t, 1.5);
      s.connect(f); f.connect(out); s.start(); nodes.push(s);
    } else {
      const o = osc(type === 'horn' ? 'sawtooth' : 'square', type === 'horn' ? 220 + p * 220 : 600 + p * 900);
      if (type === 'siren') { const l = osc('sine', 0.6 + p * 2), d = gainNode(300); l.connect(d); d.connect(o.frequency); l.start(); nodes.push(l); }
      if (type === 'laser') { const l = osc('sawtooth', 6 + p * 10), d = gainNode(-900); l.connect(d); d.connect(o.frequency); l.start(); nodes.push(l); }
      const f = biquad('lowpass', 3000); o.connect(f); f.connect(out); o.start(); nodes.push(o);
    }
    return { stop(time) { const tt = time || ctx.currentTime; out.gain.setTargetAtTime(0, tt, 0.05); for (const n of nodes) { try { n.stop(tt + 0.3); } catch (e) { /* */ } } } };
  }
  function oscPress(type, on) {
    if (!ctx || !G) return;
    if (on) {
      if (oscVoices[type]) return;
      const p = ctl.get('mix.osc_param');
      try {
        oscVoices[type] = DJ.synth && typeof DJ.synth.osc === 'function' ? DJ.synth.osc(ctx, G.oscBus, type, p) : fallbackOsc(type, p);
      } catch (e) { console.warn('[engine] osc', e); oscVoices[type] = fallbackOsc(type, p); }
    } else if (oscVoices[type]) {
      try { oscVoices[type].stop(ctx.currentTime); } catch (e) { /* */ }
      oscVoices[type] = null;
    }
  }

  /* ================================================================== *
   * Microphone
   * ================================================================== */
  const mic = { stream: null, src: null, low: null, hi: null, gain: null, busy: false };
  async function micOn(on) {
    if (!on) {
      if (mic.stream) mic.stream.getTracks().forEach((t) => t.stop());
      if (mic.src) safeDisconnect(mic.src);
      if (mic.gain) safeDisconnect(mic.gain);
      mic.stream = mic.src = null;
      return;
    }
    if (mic.stream || mic.busy) return;
    const fail = (why) => { ctl.set('mix.mic_on', 0, 'engine'); toast(why, 'warn'); };
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      fail(DJ.env && DJ.env.sandboxed ? 'The microphone is not available in this view. Open the local version of the DJ booth to use a mic.' : 'This browser does not give access to a microphone here.');
      return;
    }
    mic.busy = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      if (!ctl.get('mix.mic_on')) { stream.getTracks().forEach((t) => t.stop()); return; }
      mic.stream = stream;
      mic.src = ctx.createMediaStreamSource(stream);
      if (!mic.gain) {
        mic.low = biquad('lowshelf', 200, 0.7); mic.hi = biquad('highshelf', 4000, 0.7); mic.gain = gainNode(0);
        mic.low.connect(mic.hi); mic.hi.connect(mic.gain);
      }
      mic.src.connect(mic.low); mic.gain.connect(G.masterSum);
      applyMic();
    } catch (e) {
      const n = e && e.name;
      fail(n === 'NotAllowedError' || n === 'SecurityError' ? 'Microphone permission was refused. Allow the microphone for this page in your browser to use MIC.'
        : n === 'NotFoundError' || n === 'OverconstrainedError' ? 'No microphone was found. Plug one in and press MIC again.'
          : n === 'NotReadableError' ? 'The microphone is busy in another app.' : 'The microphone could not be opened here.');
    } finally { mic.busy = false; }
  }
  function applyMic() {
    if (!mic.gain) return;
    const lv = ctl.get('mix.mic_level');
    setP(mic.gain.gain, ctl.get('mix.mic_on') ? 1.5 * lv * lv : 0, 0.02);
    setP(mic.low.gain, (ctl.get('mix.mic_low') - 0.5) * 24);
    setP(mic.hi.gain, (ctl.get('mix.mic_hi') - 0.5) * 24);
  }

  /* ================================================================== *
   * Recording (MediaRecorder on the master output)
   * ================================================================== */
  const rec = { mr: null, dest: null, chunks: [], t0: 0, mime: '', done: null };
  function recMime() {
    if (typeof MediaRecorder === 'undefined') return null;
    for (const m of ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']) { try { if (MediaRecorder.isTypeSupported(m)) return m; } catch (e) { /* */ } }
    return '';
  }
  function startRecording() {
    if (!ctx || rec.mr) return;
    const mime = recMime();
    if (mime === null) { toast('Recording is not supported in this browser.', 'warn'); return; }
    try {
      if (!rec.dest) rec.dest = ctx.createMediaStreamDestination();
      G.masterOut.connect(rec.dest);
      const mr = new MediaRecorder(rec.dest.stream, Object.assign(mime ? { mimeType: mime } : {}, { audioBitsPerSecond: 192000 }));
      rec.chunks = []; rec.mime = mr.mimeType || mime || 'audio/webm';
      mr.ondataavailable = (e) => { if (e.data && e.data.size) rec.chunks.push(e.data); };
      mr.onstop = () => {
        safeDisconnect(G.masterOut, rec.dest);
        const blob = new Blob(rec.chunks, { type: rec.mime.split(';')[0] });
        const seconds = (performance.now() - rec.t0) / 1000;
        rec.mr = null; rec.chunks = [];
        ctl.set('mix.recording', 0, 'engine');
        DJ.bus.emit('rec:done', { blob, mime: rec.mime, seconds });
        if (rec.done) { const r = rec.done; rec.done = null; r(blob); }
      };
      mr.onerror = () => { toast('Recording stopped because of an error.', 'error'); try { mr.stop(); } catch (e) { /* */ } };
      mr.start(1000);
      rec.mr = mr; rec.t0 = performance.now();
      ctl.set('mix.recording', 1, 'engine');
      if (ctx.state !== 'running') ctx.resume().catch(() => { /* */ });
    } catch (e) {
      ctl.set('mix.recording', 0, 'engine');
      toast('Recording could not start: ' + ((e && e.message) || 'unsupported'), 'error');
    }
  }
  function stopRecording() {
    if (!rec.mr) return Promise.resolve(null);
    return new Promise((res) => { rec.done = res; try { rec.mr.stop(); } catch (e) { res(null); } });
  }

  /* ================================================================== *
   * Meters (peak with fall-off)
   * ================================================================== */
  function readMeter(m, now) {
    const dt = m.t ? Math.min(0.25, (now - m.t) / 1000) : 0;
    m.t = now;
    const fall = Math.pow(10, -dt * 1.2);            // ≈ 24 dB per second
    for (let k = 0; k < m.an.length; k++) {
      m.an[k].getFloatTimeDomainData(m.buf);
      let pk = 0;
      for (let i = 0; i < m.buf.length; i++) { const a = m.buf[i] < 0 ? -m.buf[i] : m.buf[i]; if (a > pk) pk = a; }
      if (!(pk < 4)) pk = pk !== pk ? 0 : 4;           // NaN / runaway guard
      m.v[k] = Math.max(pk, m.v[k] * fall);
    }
    return m.v;
  }
  let meterCache = null, meterAt = 0;
  function meters() {
    const now = performance.now();
    if (meterCache && now - meterAt < 4) return meterCache;
    meterAt = now;
    if (!G) return { master: [0, 0], ch: [0, 0, 0, 0], cue: 0 };
    const mm = readMeter(G.meterMaster, now);
    meterCache = {
      master: [mm[0], mm[1]],
      ch: DJ.CHANNELS.map((c) => (chans[c] ? readMeter(chans[c].meter, now)[0] : 0)),
      cue: readMeter(G.meterCue, now)[0],
    };
    return meterCache;
  }

  /* ================================================================== *
   * Loop buttons
   * ================================================================== */
  function loopInPress(d) {
    if (!d.loaded) return;
    const p = curPos(d);
    if (shiftFor(d.n)) { const a = quantizeIf(d, p); setLoopBeats(d, 4); enterLoop(d, a, a + 4 * beatLen(d), 4); return; }
    if (d.loop.enabled) exitLoop(d);
    d.pendingIn = quantizeIf(d, p);
    d.loop = { in: d.pendingIn, out: null, enabled: false, beats: d.loopBeats };
    updateStates(d); emitPads(d);
  }
  function loopOutPress(d) {
    if (!d.loaded) return;
    const a = d.loop.enabled ? d.loop.in : d.pendingIn;
    if (a == null) return;
    const p = curPos(d);
    let b = quantizeIf(d, p);
    if (b <= a + 0.01) b = a + (d.bpm && quantizeOn() ? beatLen(d) : Math.max(0.05, p - a));
    const beats = (b - a) / beatLen(d);
    d.pendingIn = null;
    if (d.loop.enabled) { d.loop.out = b; d.loop.beats = beats; sendLoop(d); updateStates(d); emitPads(d); }
    else enterLoop(d, a, b, beats);
  }
  function reloopPress(d) {
    if (!d.loaded) return;
    if (d.loop.enabled) { exitLoop(d); return; }
    const L = d.loop;
    if (L.in == null || !(L.out > L.in)) return;
    const p = curPos(d);
    enterLoop(d, L.in, L.out, L.beats);
    if (p < L.in || p >= L.out) seek(d, L.in, true);
  }
  function autoloopPress(d) {
    if (!d.loaded) return;
    if (d.loop.enabled) { exitLoop(d); return; }
    const beats = d.loopBeats, p = curPos(d);
    const a = quantizeOn() && d.bpm ? floorGrid(d, p, beats) : p;
    enterLoop(d, a, a + beats * beatLen(d), beats);
  }

  /* ================================================================== *
   * State controls (LEDs / displays) and the 20 ms housekeeping tick
   * ================================================================== */
  function updateStates(d) {
    const k = 'd' + d.n + '.';
    const set = (key, v) => ctl.set(k + key, v, 'engine');
    set('loaded', d.loaded ? 1 : 0);
    set('playing', d.playing ? 1 : 0);
    set('play_led', !d.loaded ? 0 : d.playing ? 1 : 2);
    const atCue = d.loaded && Math.abs(curPos(d) - d.cuePoint) < 0.01;
    set('cue_led', !d.loaded ? 0 : d.playing ? (d.cuePreview ? 1 : 0) : atCue ? 1 : 2);
    set('sync_enabled', d.synced ? 1 : 0);
    set('master', d.master ? 1 : 0);
    set('rate', Math.round(d.tempoRate * 1e5) / 1e5);
    set('bpm', d.bpm ? Math.round(effBpm(d) * 100) / 100 : 0);
    set('loop_enabled', d.loop.enabled ? 1 : 0);
    set('loop_beats', d.loopBeats);
    set('slip_active', d.slipReasons.size || (d.playing && d.rep.slip) ? 1 : 0);
    set('pad_param', d.params[d.padmode]);
  }

  let lastTick = 0, lastFxBpm = 0, samplerWasPlaying = '';
  function tick() {
    if (!ctx) return;
    const now = performance.now();
    const dt = lastTick ? Math.min(0.2, (now - lastTick) / 1000) : 0.02;
    lastTick = now;
    const m = masterDeckObj();
    for (const n of DJ.DECKS) {
      const d = decks[n];
      if (!d || !d.loaded) continue;
      // jog pitch bend decays; bend buttons hold
      d.jogBend *= Math.exp(-dt / 0.1);
      if (Math.abs(d.jogBend) < 1e-4) d.jogBend = 0;
      const bend = d.btnBend + d.jogBend;
      if (Math.abs(bend - d.sentBend) > 1e-4 || (bend === 0 && d.sentBend !== 0)) { d.sentBend = bend; post(d, { t: 'bend', v: bend }); }
      // continuous phase lock for synced slaves (small rate corrections, snap if far out)
      const L = d.loop, loopLen = L.enabled ? (L.out - L.in) / beatLen(d) : 0;
      const loopOk = !L.enabled || Math.abs(loopLen - Math.round(loopLen)) < 0.01 || loopLen < 1;
      if (d.synced && m && m !== d && d.playing && m.playing && d.bpm && m.bpm && !d.touch && !m.touch &&
        !d.rep.touched && !d.censor && !d.reverse && Math.abs(bend) < 1e-3 && loopOk && !d.cuePreview) {
        const e = phaseError(d, m, audibleTime());
        let corr = 0;
        if (Math.abs(e) > 0.08) { if (!d.lastSnap || now - d.lastSnap > 600) { seekRel(d, -e); d.lastSnap = now; } }
        else if (Math.abs(e) > 0.0002) corr = clamp(-e / 0.25, -0.04, 0.04);
        if (Math.abs(corr - d.corr) > 1e-4 || (corr === 0 && d.corr !== 0)) { d.corr = corr; post(d, { t: 'corr', v: corr }); }
      } else if (d.corr) { d.corr = 0; post(d, { t: 'corr', v: 0 }); }
      // slicer domain follows the (ghost) playhead while no pad is held
      if (d.padmode === 2 && !d.slicer) d.slicerDom = null;
      updateStates(d);
    }
    const mb = E.masterBpm();
    if (Math.abs(mb - lastFxBpm) > 0.01) {
      lastFxBpm = mb;
      applyFx(1); applyFx(2);
      for (const c of DJ.CHANNELS) applyColor(c);
    }
    const sp = sampler.voices.map((v) => (v ? 1 : 0)).join('');
    if (sp !== samplerWasPlaying) { samplerWasPlaying = sp; padsChanged(); }
  }

  /* ================================================================== *
   * Control wiring
   * ================================================================== */
  function wire() {
    const userSrc = (src) => src !== 'engine' && src !== 'restore';
    for (const n of DJ.DECKS) {
      const d = decks[n], k = 'd' + n + '.';
      const on = (key, fn) => ctl.on(k + key, fn);
      on('play', (v) => { if (v > 0) playPress(d); });
      on('cue', (v) => { if (v > 0) cuePress(d); else cueRelease(d); });
      on('sync', (v) => {
        if (v <= 0) return;
        if (shiftFor(n)) {
          if (!d.loaded) return;
          if (!d.synced) enableSync(d);
          if (d.synced) setMaster(n);
          updateStates(d);
        } else if (d.synced) disableSync(d); else enableSync(d);
      });
      on('tempo', () => applyFader(d));
      on('tempo_range', () => { const m = masterDeckObj(); if (!(d.synced && m && m !== d)) setTempoRate(d, faderRate(d)); });
      on('keylock', (v, prev, src) => {
        if (userSrc(src) && shiftFor(n)) {          // SHIFT + KEY LOCK = tempo range
          ctl.set(k + 'keylock', prev, 'engine');
          ctl.set(k + 'tempo_range', ((ctl.get(k + 'tempo_range') | 0) + 1) % (DJ.TEMPO_RANGES || [0, 0, 0, 0]).length, 'engine');
          return;
        }
        post(d, { t: 'keylock', on: !!v });
      });
      on('slip', (v) => { if (!v && !['roll', 'slicer', 'censor'].some((r) => d.slipReasons.has(r))) slipCancel(d); });
      on('vinyl', (v) => { if (!v && d.touch) { d.touch = false; post(d, { t: 'touch', on: false }, true); slipEnd(d, 'scratch'); } });
      on('censor', (v) => {
        if (v > 0) {
          if (shiftFor(n)) { d.censorShift = true; ctl.toggle(k + 'reverse', 'engine'); return; }
          if (!d.loaded || !d.playing) return;
          d.censor = true;
          slipStart(d, 'censor', true);
          post(d, { t: 'reverse', on: !d.reverse }, true);
          setRep(d, renderPos(d), playTarget(d));
        } else {
          if (d.censorShift) { d.censorShift = false; return; }
          if (!d.censor) return;
          d.censor = false;
          post(d, { t: 'reverse', on: d.reverse }, true);
          slipEnd(d, 'censor');
          if (d.playing) setRep(d, renderPos(d), playTarget(d));
        }
      });
      on('reverse', (v) => {
        d.reverse = !!v;
        if (!d.censor) post(d, { t: 'reverse', on: d.reverse }, true);
        if (d.playing) setRep(d, renderPos(d), playTarget(d));
        if (d.reverse) slipStart(d, 'reverse'); else slipEnd(d, 'reverse');
      });
      on('jog_touch', (v) => {
        if (v > 0) {
          if (!d.loaded || !ctl.get(k + 'vinyl') || d.touch) return;
          d.touch = true;
          slipStart(d, 'scratch');
          post(d, { t: 'touch', on: true }, true);
        } else {
          if (!d.touch) return;
          d.touch = false;
          post(d, { t: 'touch', on: false }, true);
          slipEnd(d, 'scratch');
        }
      });
      const bendBtn = () => { d.btnBend = (ctl.get(k + 'bend_up') > 0 ? 0.04 : 0) - (ctl.get(k + 'bend_down') > 0 ? 0.04 : 0); };
      on('bend_up', bendBtn); on('bend_down', bendBtn);
      for (let p = 1; p <= 8; p++) on('pad' + p, (v) => { if (v > 0) padPress(d, p, v); else padRelease(d, p); });
      for (let m = 1; m <= 4; m++) on('mode' + m, (v) => { if (v > 0) ctl.set(k + 'padmode', shiftFor(n) ? m + 3 : m - 1, 'engine'); });
      on('padmode', (v) => setPadMode(d, v));
      on('pad_prev', (v) => { if (v > 0) changeParam(d, -1); });
      on('pad_next', (v) => { if (v > 0) changeParam(d, 1); });
      on('loop_in', (v) => { if (v > 0) loopInPress(d); });
      on('loop_out', (v) => { if (v > 0) loopOutPress(d); });
      on('reloop', (v) => { if (v > 0) reloopPress(d); });
      on('autoloop', (v) => { if (v > 0) autoloopPress(d); });
      on('loop_halve', (v) => { if (v > 0) { if (shiftFor(n)) beatJump(d, -d.loopBeats); else resizeLoop(d, 0.5); } });
      on('loop_double', (v) => { if (v > 0) { if (shiftFor(n)) beatJump(d, d.loopBeats); else resizeLoop(d, 2); } });
      on('beatjump_back', (v) => { if (v > 0) beatJump(d, -d.loopBeats); });
      on('beatjump_fwd', (v) => { if (v > 0) beatJump(d, d.loopBeats); });
      on('needle', (v) => { if (v >= 0 && d.loaded && (!d.playing || shiftFor(n))) seek(d, v * d.duration); });
    }
    for (const c of DJ.CHANNELS) {
      const k = 'ch' + c + '.';
      const ch = chans[c];
      ctl.on(k + 'trim', (v) => setP(ch.trim.gain, trimGain(v)));
      ctl.on(k + 'hi', (v) => setP(ch.hi.gain, eqGain(v)));
      ctl.on(k + 'mid', (v) => setP(ch.mid.gain, eqGain(v)));
      ctl.on(k + 'low', (v) => setP(ch.low.gain, eqGain(v)));
      ctl.on(k + 'color', () => applyColor(c));
      ctl.on(k + 'pfl', (v) => setP(ch.pfl.gain, v ? 1 : 0));
      ctl.on(k + 'fader', (v) => setP(ch.fader.gain, faderGain(v), 0.006));
      ctl.on(k + 'xf_assign', () => applyXf(c));
      ctl.on(k + 'input', applyInputs);
      ctl.on(k + 'fx1', () => applyRouting(c));
      ctl.on(k + 'fx2', () => applyRouting(c));
    }
    ctl.on('mix.xfader', () => DJ.CHANNELS.forEach(applyXf));
    ctl.on('mix.xf_curve', () => DJ.CHANNELS.forEach(applyXf));
    ctl.on('mix.fader_curve', () => DJ.CHANNELS.forEach((c) => setP(chans[c].fader.gain, faderGain(ctl.get('ch' + c + '.fader')))));
    ctl.on('mix.color_fx', () => DJ.CHANNELS.forEach(applyColor));
    ctl.on('mix.color_param', () => DJ.CHANNELS.forEach(applyColor));
    ['echo', 'jet', 'pitch', 'filter'].forEach((name, i) => ctl.on('mix.color_' + name, (v) => { if (v > 0) ctl.set('mix.color_fx', i, 'engine'); }));
    for (const key of ['mix.master', 'mix.booth', 'mix.hp_mix', 'mix.hp_level', 'mix.master_cue', 'mix.split_cue', 'mix.sampler_vol', 'mix.sampler_cue', 'mix.osc_vol', 'mix.limiter']) ctl.on(key, applyMaster);
    for (const t of ['noise', 'siren', 'horn', 'laser']) ctl.on('mix.osc_' + t, (v) => oscPress(t, v > 0));
    ctl.on('mix.osc_param', (v) => { for (const k in oscVoices) { const o = oscVoices[k]; if (o && typeof o.set === 'function') { try { o.set(v); } catch (e) { /* */ } } } });
    ctl.on('mix.mic_on', (v) => { micOn(!!v); applyMic(); });
    for (const key of ['mix.mic_level', 'mix.mic_hi', 'mix.mic_low']) ctl.on(key, applyMic);
    ctl.on('mix.rec', (v) => { if (v > 0) { if (rec.mr) stopRecording(); else startRecording(); } });
    for (const u of [1, 2]) {
      for (let s = 1; s <= 3; s++) {
        const onKey = 'fx' + u + '.on' + s, typeKey = 'fx' + u + '.type' + s;
        ctl.on(onKey, (v, prev, src) => {
          if (userSrc(src) && shiftFor(u === 1 ? 1 : 2)) {   // SHIFT + ON = next effect type
            ctl.set(onKey, prev, 'engine');
            ctl.set(typeKey, ((ctl.get(typeKey) | 0) + 1) % DJ.FX_TYPES.length, 'engine');
            return;
          }
          applyFx(u);
        });
        ctl.on('fx' + u + '.lvl' + s, () => applyFx(u));
        ctl.on(typeKey, () => applyFx(u));
      }
      ctl.on('fx' + u + '.beats', () => applyFx(u));
      ctl.on('fx' + u + '.tap', (v) => { if (v > 0) tap(u); });
    }
    ctl.on('g.autogain', () => DJ.CHANNELS.forEach(applyAutogain));
    DJ.bus.on('library:changed', syncTracksFromLibrary);
  }

  /** The library changed: pick up new loudness analysis, and a beat grid that arrived after loading. */
  function syncTracksFromLibrary() {
    const list = DJ.library && Array.isArray(DJ.library.tracks) ? DJ.library.tracks : null;
    for (const n of DJ.DECKS) {
      const d = decks[n];
      if (!d || !d.track) continue;
      const t = list && list.find((x) => x && x.id === d.track.id);
      if (!t) continue;
      d.track = t;
      if (!d.bpm && t.bpm > 20) {
        d.bpm = +t.bpm; d.firstBeat = isFinite(t.firstBeat) ? +t.firstBeat : 0;
        const m = masterDeckObj();
        if (d.synced && m && m !== d) matchTempo(d);
        updateStates(d); emitPads(d);
      }
    }
    DJ.CHANNELS.forEach(applyAutogain);
  }

  /* ================================================================== *
   * Init
   * ================================================================== */
  function dspUrl() {
    const s = document.querySelector('script[src*="deck-dsp.js"]');
    return s && s.src ? s.src : new URL('src/deck-dsp.js', document.baseURI).href;
  }
  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timed out')), ms))]);
  async function loadDsp() {
    const forceSP = params.get('sp') === '1', forceBlob = params.get('wl') === 'blob';
    const hasWorklet = !!(ctx.audioWorklet && typeof AudioWorkletNode === 'function');
    if (!forceSP && hasWorklet) {
      if (!forceBlob && !(DJ.env && DJ.env.file)) {
        try { await withTimeout(ctx.audioWorklet.addModule(dspUrl()), 6000); E.mode = 'worklet'; E.modeDetail = 'module'; return; }
        catch (e) { console.info('[engine] worklet module unavailable, using the inline worklet', e && e.message); }
      }
      if (window.DeckDSP && typeof window.DeckDSP.processorSource === 'function') {
        const src = window.DeckDSP.toString() + window.DeckDSP.processorSource();
        let url = '';
        try {                                       // inline module as a blob: URL
          url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
          await withTimeout(ctx.audioWorklet.addModule(url), 6000);
          E.mode = 'blob'; E.modeDetail = 'blob-url';
          return;
        } catch (e) { console.info('[engine] blob worklet unavailable', e && e.message); }
        finally { if (url) setTimeout(() => URL.revokeObjectURL(url), 1000); }
        try {                                       // file:// refuses blob:null modules but accepts data: URLs
          await withTimeout(ctx.audioWorklet.addModule('data:text/javascript;charset=utf-8,' + encodeURIComponent(src)), 6000);
          E.mode = 'blob'; E.modeDetail = 'data-url';
          return;
        } catch (e) { console.info('[engine] inline worklet unavailable, using ScriptProcessor', e && e.message); }
      }
    }
    if (window.DeckDSP && typeof ctx.createScriptProcessor === 'function') { E.mode = 'script'; E.modeDetail = 'script-processor'; return; }
    throw new Error('No playback engine is available in this browser.');
  }

  async function init() {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) { toast('This browser does not support Web Audio, so the DJ booth cannot play sound.', 'error'); throw new Error('Web Audio unsupported'); }
      try { ctx = new AC({ latencyHint: 'interactive' }); } catch (e) { ctx = new AC(); }
      E.ctx = ctx;
      try { await loadDsp(); } catch (e) { toast(e.message, 'error'); throw e; }
      buildMaster();
      for (const c of DJ.CHANNELS) {
        const ch = (chans[c] = buildChannel(c));
        ch.pfl.connect(G.cueSum);
        G.blIn.connect(ch.blIn);
      }
      units[1] = [new FxUnit(1)]; units[2] = [new FxUnit(2)];
      units[1][0].output.connect(G.masterSum); units[2][0].output.connect(G.masterSum);
      for (const n of DJ.DECKS) {
        const d = (decks[n] = new Deck(n));
        d.voice.node.connect(chans[n].deckIn);
        d.padmode = clamp(ctl.get('d' + n + '.padmode') | 0, 0, 7);
        d.loopBeats = clamp(ctl.get('d' + n + '.loop_beats') || 4, LOOP_MIN, LOOP_MAX);
        d.reverse = !!ctl.get('d' + n + '.reverse');
        post(d, { t: 'keylock', on: !!ctl.get('d' + n + '.keylock') });
        updateStates(d);
      }
      for (const c of DJ.CHANNELS) { applyChannel(c); applyRouting(c); }
      applyInputs(); applyMaster(); applyFx(1); applyFx(2);
      wire();
      setInterval(tick, 20);
      DJ.bus.on('app:ready', () => setTimeout(() => { fillDefaultSamples().catch(() => { /* optional */ }); }, 300));
      DJ.bus.on('audio:unlocked', restoreOutputs);
      E.ready = true;
    })();
    return initPromise;
  }
  let outputsRestored = false;
  async function restoreOutputs() {
    if (outputsRestored) return;
    outputsRestored = true;
    const saved = U.store.get('engine.outputs', null);
    if (!saved) return;
    const avail = await listOutputs();
    for (const kind of ['master', 'cue', 'booth']) {
      if (saved[kind] && avail.some((o) => o.deviceId === saved[kind])) await setOutput(kind, saved[kind]);
    }
  }

  /* ================================================================== *
   * Public API
   * ================================================================== */
  Object.assign(E, {
    init,
    unlock() {
      return (initPromise || Promise.resolve()).then(async () => {
        if (ctx && ctx.state !== 'running') await ctx.resume();
        if (G) for (const k of ['master', 'cue', 'booth']) if (G.ext[k]) G.ext[k].el.play().catch(() => { /* */ });
      });
    },
    loadTrack,
    unload,
    deckInfo(n) {
      const d = decks[n];
      if (!d) return null;
      const L = d.loop;
      return {
        track: d.track, loaded: d.loaded, duration: d.duration, playing: d.playing, position: curPos(d),
        rate: d.tempoRate, speed: d.loaded ? d.rep.rate : 0, bpm: effBpm(d), trackBpm: d.bpm || null, firstBeat: d.firstBeat,
        keylock: !!ctl.get('d' + n + '.keylock'), keylockActive: !!d.rep.ws,
        loop: L.in != null ? { in: L.in, out: L.out, enabled: L.enabled, beats: L.beats } : null,
        loopBeats: d.loopBeats, cuePoint: d.cuePoint,
        hotcues: d.hotcues.map((c) => (c ? Object.assign({}, c) : null)),
        savedLoops: d.savedLoops.map((c) => (c ? Object.assign({}, c) : null)),
        slip: { active: !!(d.slipReasons.size || (d.playing && d.rep.slip)), position: ghostPos(d) },
        reverse: d.reverse || d.censor, synced: d.synced, master: d.master,
        padmode: d.padmode, padParam: d.params[d.padmode],
      };
    },
    /** Playhead in seconds as heard now (latency compensated). Extra: pass a context time to evaluate at that time. */
    getPosition(n, atContextTime) { const d = decks[n]; return d ? (atContextTime == null ? curPos(d) : posOf(d, atContextTime)) : 0; },
    beatAt(n, t) { const d = decks[n]; return d ? beatAtD(d, t) : 0; },
    timeOfBeat(n, k) { const d = decks[n]; return d ? timeOfBeatD(d, k) : 0; },
    masterDeck() { const m = masterDeckObj(); return m ? m.n : 0; },
    masterBpm() {
      const m = masterDeckObj();
      if (m && m.loaded && m.bpm) return (lastMasterBpm = effBpm(m));
      for (const n of DJ.DECKS) { const d = decks[n]; if (d && d.playing && d.bpm) return (lastMasterBpm = effBpm(d)); }
      return lastMasterBpm || 128;
    },
    nextBeatTime(division = 1) {
      if (!ctx) return null;
      const m = masterDeckObj();
      const d = m && m.playing && m.bpm ? m : DJ.DECKS.map((k) => decks[k]).find((x) => x && x.playing && x.bpm);
      if (!d) return null;
      const rate = d.rep.rate > 0 ? d.rep.rate : d.tempoRate;
      if (!(rate > 0)) return null;
      const div = division > 0 ? division : 1;
      const T0 = audibleTime(), p = posOf(d, T0);
      const k = Math.ceil(beatAtD(d, p) / div - 1e-9) * div;
      let t = T0 + (timeOfBeatD(d, k) - p) / rate;
      const per = (div * 60) / effBpm(d);
      while (t < ctx.currentTime + 0.01) t += per;
      return t;
    },
    padState,
    meters,
    jog,
    shiftFor,
    getInput(name) { return name === 'beatlab' && G ? G.blIn : null; },
    sampler,
    startRecording,
    stopRecording,
    listOutputs,
    setOutput,
    latency() { return ctx ? (ctx.baseLatency || 0) + (ctx.outputLatency || 0) : 0; },
    /** Extra: a deck's raw node graph entry, for diagnostics/tests. */
    _debug: { decks, chans, units, get G() { return G; } },
  });
})();
