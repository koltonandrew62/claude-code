// One playback deck: transport, CDJ-style cue logic, hot cues, loops, slip, sync,
// key lock / key shift, jog behaviour. Audio runs in worklets/deck-processor.js;
// this class owns the musical logic and keeps `state` current for the UI.
//
// Positions are in seconds of the track. `state.position` is extrapolated from
// the worklet's ~16 ms reports with ctx.currentTime, so reading it every frame
// is smooth and cheap.

import { bus, toast } from '../core/bus.js';
import { settings } from '../core/store.js';
import { clamp, dbToGain, HOTCUE_COLORS } from '../core/util.js';
import { num, numOrNull, MAX_TRACK_SEC, MAX_TRACK_BYTES } from './guard.js';

export const TEMPO_RANGES = [6, 10, 16, 50];
const SEC_PER_REV = 1.8;          // 33⅓ rpm platter: one revolution = 1.8 s of audio
const NUDGE_SEC_PER_REV = 0.15;   // jog wheel edge while playing
const BEND_DEPTH = 0.05;          // pitchBend(±1) = ±5 %
const AT_CUE_EPS = 0.01;
const MIN_LOOP_BEATS = 1 / 32, MAX_LOOP_BEATS = 64;
const SYNC_JUMP_SEC = 0.06;       // phase errors above this are fixed with a jump, below with a gentle bend
const SYNC_SETTLE_SEC = 0.5;      // just after a synced start: errors above SYNC_SETTLE_JUMP jump instead
const SYNC_SETTLE_JUMP = 0.004;   //   (two decks' start messages can reach the audio thread a few ms apart)
const SYNC_GAIN = 1 / 0.4;        // proportional phase correction: ~0.4 s to settle
const SYNC_MAX_TRIM = 0.02;
const SYNC_DEADBAND = 0.0005;
const SLIP_FORCED = new Set(['censor', 'roll', 'slice']);  // these always slip, whatever the SLIP button says

const emptyCues = () => Array(8).fill(null);
const posMod = (a, b) => ((a % b) + b) % b;

/** Camelot "8A" → pitch class of the relative major tonic (so relative keys compare equal). */
function camelotPc(camelot) {
  const m = /^(\d{1,2})([AB])$/i.exec(camelot || '');
  if (!m) return null;
  return posMod(7 * (Number(m[1]) - 8), 12);
}

/** Refuse buffers the worklet cannot play or that would eat the machine's memory. */
function checkBuffer(b) {
  const bad = msg => Object.assign(new Error(msg), { code: 'bad-audio' });
  if (!b || typeof b.getChannelData !== 'function' || !(b.length > 0) || !(b.numberOfChannels > 0)) throw bad('The file contains no audio.');
  if (!Number.isFinite(b.sampleRate) || b.sampleRate < 3000 || b.sampleRate > 768000) throw bad(`Unsupported sample rate (${b.sampleRate}).`);
  const bytes = b.length * Math.min(2, b.numberOfChannels) * 4;
  if (b.duration > MAX_TRACK_SEC || bytes > MAX_TRACK_BYTES) {
    throw Object.assign(new Error(`This track is too long to load (${Math.round(b.duration / 60)} min, ${Math.round(bytes / 1048576)} MB decoded). Afterhours plays tracks up to about 20 minutes.`), { code: 'too-big' });
  }
}

function cleanCue(c, dur, i) {
  if (!c || typeof c !== 'object' || !Number.isFinite(c.time) || c.time < 0 || c.time > dur) return null;
  return { time: c.time, color: typeof c.color === 'string' ? c.color.slice(0, 32) : HOTCUE_COLORS[i], label: String(c.label ?? '').slice(0, 40) };
}

export class Deck {
  constructor(engine, index) {
    this.engine = engine;
    this.index = index;
    const ctx = this.ctx = engine.ctx;

    this.gain = ctx.createGain();
    this.node = null;
    // Decoded audio lives in the worklet only. For library tracks a rebuild re-decodes through
    // engine.library.prepare(); only buffers the library cannot give back (test pages, unknown ids)
    // keep a main-thread copy in _pcm so a crashed worklet can still be rebuilt.
    this._pcm = null;
    this._pcmBytes = 0;        // size of the PCM handed to the worklet (diagnostics)
    this._loadSeq = 0;         // bumped by load/unload so a slow re-decode cannot land on another track
    this._redecoding = null;   // Promise while a rebuild waits for the library to decode again
    this._lastReport = 0;      // performance.now() of the last position report (dead-worklet watchdog)
    this._rebuilds = 0;
    this._makeNode();
    this.output = this.gain;
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.output.connect(this.analyser);

    this._rep = { pos: 0, ghost: 0, t: 0, rate: 0, playing: false };
    this._seq = 0;          // position-changing commands, echoed by the worklet so stale reports are ignored
    this._tseq = 0;         // transport commands, so a stale "stopped" cannot pause a restarted deck
    this._holds = new Set();
    this._slipSent = false;
    this._loops = [];
    this._played = false;
    this._preview = null;   // 'cue' | hot cue slot while previewing from pause
    this._latched = false;  // PLAY pressed during a preview: keep playing on release
    this._motion = null;    // 'brake' | 'spin' while ramping down
    this._censor = false;
    this._rolls = [];
    this._rollSaved = null;
    this._rollIn = 0;
    this._scratching = false;
    this._syncTrim = 0;
    this._syncMult = 1;
    this._syncQuietUntil = 0;
    this._syncSettleUntil = 0;
    this._lastSpeed = '';
    this._gainDb = 0;

    const deck = this, rep = this._rep;
    this.state = {
      loaded: false, trackId: null, title: '', artist: '', duration: 0,
      get position() { return deck._extrapolate(); },
      playing: false,
      get rate() { return rep.rate; },
      tempoPct: 0, tempoRange: TEMPO_RANGES.includes(settings.get('tempoRange')) ? settings.get('tempoRange') : 10,
      keylock: !!settings.get('keylockDefault'), keyShift: 0,
      baseBpm: 0, bpm: 0, beatOffset: 0, key: null,
      cuePoint: 0, cues: emptyCues(),
      loop: null, loopBeats: null,
      slip: false,
      get slipPosition() { return deck._slipPosition(); },
      reverse: false, vinyl: settings.get('jogMode') === 'vinyl', quantize: !!settings.get('quantize'),
      sync: false, master: false, cueDown: false, pitchBend: 0, trackGainDb: 0,
    };

    settings.on('quantize', v => { this.state.quantize = !!v; });
    settings.on('jogMode', v => this.setVinyl(v === 'vinyl'));
    settings.on('keylockDefault', v => this.setKeylock(v));
    settings.on('tempoRange', v => this.setTempoRange(v));
    settings.on('autoGain', () => this._applyGain());
    settings.on('syncMode', () => this._syncTick());
    this._sendSpeed();
  }

  // ------------------------------------------------------------ internals

  _post(msg, transfer) {
    try { this.node.port.postMessage(msg, transfer || []); } catch (e) { console.error(`[deck ${this.index + 1}] post ${msg?.type} failed`, e); }
  }

  /** Create (or re-create) this deck's worklet node and wire it into the deck's gain. */
  _makeNode() {
    const opts = { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] };
    if (this.engine.testHooks) opts.processorOptions = { testHooks: true };
    const node = new AudioWorkletNode(this.ctx, 'deck-processor', opts);
    node.connect(this.gain);
    node.port.onmessage = e => { if (this.node === node) this._onMessage(e.data); };
    node.onprocessorerror = e => {
      if (this.node !== node) return;
      console.error(`[deck ${this.index + 1}] worklet processorerror`, e?.message || e);
      this.rebuild('processorerror');
    };
    this.node = node;
    this._lastReport = performance.now();
  }

  /**
   * Replace a crashed or silent worklet: new processor, PCM reloaded, position, tempo, key lock,
   * key shift, direction and loop restored; cues are main-thread state and stay as they were.
   * Other decks are not touched. Resolves true when the deck is back.
   */
  rebuild(reason = 'manual') {
    const s = this.state, old = this.node;
    if (this._redecoding) return this._redecoding;   // already coming back
    const wasPlaying = s.playing;
    // Carry on where the music would be now (keeps the deck in time with the others); for a worklet
    // that died silently this skips the gap, like a CDJ that drops out for a moment.
    let pos = 0;
    if (s.loaded) { try { pos = this._extrapolate(); } catch (e) { pos = this._rep.pos; } if (!Number.isFinite(pos)) pos = 0; }
    this._rebuilds++;
    console.warn(`[deck ${this.index + 1}] rebuilding playback worklet (${reason}); pos ${pos.toFixed(3)}s, playing ${wasPlaying}`);
    try { old.port.onmessage = null; old.onprocessorerror = null; old.disconnect(); } catch (e) { /* already gone */ }
    try { old.port.close(); } catch (e) { /* closed */ }
    try { this._makeNode(); } catch (e) {
      console.error(`[deck ${this.index + 1}] could not rebuild the worklet`, e);
      toast(`Deck ${this.index + 1} playback failed and could not restart. Reload the page.`, 'error');
      return false;
    }
    this._seq = 0; this._tseq = 0;
    this._slipSent = false; this._holds.clear(); this._scratching = false; this._motion = null;
    this._rolls = []; this._rollSaved = null; this._censor = false;
    this._lastSpeed = ''; this._sendSpeed();
    if (s.loaded && this._pcm) {
      this._restoreAfterRebuild(this._pcm, pos, wasPlaying);
    } else if (s.loaded && this._libraryTrack(s.trackId)) {
      // Re-decode from the library. Until it is back, ignore the empty node's reports (seq 0) so the
      // play head keeps extrapolating where the music would be, then resume there.
      this._seq = 1;
      const seq = this._loadSeq, lib = this.engine.library, t0 = this.ctx.currentTime;
      this._redecoding = (async () => {
        try {
          const { buffer } = await lib.prepare(s.trackId, this.ctx);
          if (seq !== this._loadSeq || !s.loaded) return false;   // another track was loaded meanwhile
          let p = pos;
          try { p = this._extrapolate(); } catch (e) { /* keep pos */ }
          if (!Number.isFinite(p)) p = pos;
          this._restoreAfterRebuild(buffer, p, s.playing);
          console.info(`[deck ${this.index + 1}] PCM re-decoded for rebuild in ${((this.ctx.currentTime - t0) * 1000).toFixed(0)} ms`);
          this._finishRebuild(reason, p, s.playing);
          return true;
        } catch (e) {
          console.error(`[deck ${this.index + 1}] could not re-decode the track for a rebuild`, e);
          if (seq === this._loadSeq) {
            toast(`Deck ${this.index + 1} playback failed and the track could not be reloaded. Load it again.`, 'error');
            if (s.playing) { s.playing = false; this._setStopped(); }
          }
          return false;
        } finally { this._redecoding = null; }
      })();
      return this._redecoding;
    }
    this._finishRebuild(reason, pos, wasPlaying);
    return true;
  }

  /** Library track this deck can re-decode on a rebuild, or null. */
  _libraryTrack(id) {
    const lib = this.engine.library;
    if (id == null || !lib || typeof lib.prepare !== 'function') return null;
    try { return lib.get?.(id) || null; } catch (e) { return null; }
  }

  _restoreAfterRebuild(buffer, pos, playing) {
    const s = this.state;
    this._postPcm(buffer);
    this._lastSpeed = '';
    this._sendSpeed();
    if (s.reverse) this._post({ type: 'dir', reverse: true });
    this._post({ type: 'seek', pos, keepGhost: false, seq: ++this._seq });
    this._optimistic(pos);
    if (s.loop?.active) { this._sendLoop(); if (s.slip) this._hold('loop', true); }
    if (playing) { this._preview = null; this._latched = false; s.cueDown = false; this._post({ type: 'play', on: true, tseq: ++this._tseq }); }
  }

  _finishRebuild(reason, pos, playing) {
    const s = this.state;
    bus.emit('deck:rebuilt', { deck: this.index, reason, position: pos, playing });
    toast(`Deck ${this.index + 1} audio glitched and was restarted${s.loaded ? ' at the same spot' : ''}.`, 'warn');
  }

  /** Watchdog (called by the engine ~4x a second): a playing deck must keep reporting. */
  _checkAlive(now) {
    if (!this.state.playing || this.ctx.state !== 'running') { this._lastReport = Math.max(this._lastReport, now - 1000); return; }
    if (now - this._lastReport > 2000) this.rebuild('no position reports for 2 s');
  }

  _postPcm(buffer) {
    const chans = [buffer.getChannelData(0).slice()];
    if (buffer.numberOfChannels > 1) chans.push(buffer.getChannelData(1).slice());
    this._pcmBytes = chans.reduce((a, c) => a + c.byteLength, 0);
    this._post({ type: 'load', L: chans[0], R: chans[1] || null, sr: buffer.sampleRate, seq: ++this._seq }, chans.map(c => c.buffer));
  }

  _onMessage(m) {
    if (!m || typeof m !== 'object') return;
    if (m.type === 'pos') {
      this._lastReport = performance.now();
      if (m.seq < this._seq || this._redecoding) return;   // stale, or an empty node waiting for its PCM
      if (!Number.isFinite(m.pos) || !Number.isFinite(m.t)) return;
      const r = this._rep;
      r.pos = m.pos; r.ghost = m.ghost; r.t = m.t; r.rate = m.rate; r.playing = m.playing;
      this._syncTick();
    } else if (m.type === 'stopped') {
      if (m.tseq !== this._tseq) return;
      this._motion = null;
      if (this.state.playing) this._setStopped();
    }
  }

  _extrapolate() {
    const s = this.state, r = this._rep;
    if (!s.loaded) return 0;
    let p = r.pos + (r.rate ? (this.ctx.currentTime - r.t) * r.rate : 0);
    const l = s.loop;
    if (l && l.active && p >= l.out && r.pos < l.out) p = l.in + posMod(p - l.in, l.out - l.in);
    return clamp(p, 0, s.duration);
  }

  _slipPosition() {
    if (!this._slipSent) return this._extrapolate();
    const r = this._rep;
    const adv = this.state.playing ? (this.ctx.currentTime - r.t) * this._tempoRatio() : 0;
    return clamp(r.ghost + adv, 0, this.state.duration);
  }

  /** Set the reported position immediately so the UI does not show the old one for a frame. */
  _optimistic(pos) {
    const r = this._rep;
    r.pos = pos; r.ghost = pos; r.t = this.ctx.currentTime;
  }

  _tempoRatio() { return 1 + this.state.tempoPct / 100; }
  get beatLen() { return this.state.baseBpm > 0 ? 60 / this.state.baseBpm : 0; }
  get hasGrid() { return this.state.baseBpm > 0; }

  /** Nearest grid point (settings.quantizeBeats) when quantize is on and the track has a grid. */
  _snap(t) {
    if (!this.state.quantize || !this.hasGrid) return t;
    const q = this.beatLen * (settings.get('quantizeBeats') || 1), o = this.state.beatOffset;
    return o + Math.round((t - o) / q) * q;
  }

  /** Loop start: the current beat, or the next one if we are just ahead of it. */
  _loopStart(t) {
    if (!this.state.quantize || !this.hasGrid) return t;
    const b = this.beatLen, o = this.state.beatOffset, k = (t - o) / b, f = Math.floor(k);
    return o + (k - f > 0.875 ? f + 1 : f) * b;
  }

  _sendSpeed() {
    const s = this.state;
    const tempo = this._tempoRatio() * (1 + s.pitchBend * BEND_DEPTH) * (1 + this._syncTrim);
    if (!Number.isFinite(tempo) || tempo <= 0) { console.warn(`[deck ${this.index + 1}] ignored a bad tempo`, tempo); return; }
    const key = `${tempo}|${s.keylock}|${s.keyShift}`;
    if (key === this._lastSpeed) return;
    this._lastSpeed = key;
    this._post({ type: 'speed', tempo, keylock: s.keylock, shift: s.keyShift });
  }

  _seek(t, keepGhost = false) {
    const s = this.state;
    if (!Number.isFinite(t)) return;
    t = clamp(t, 0, s.duration);
    const l = s.loop;
    if (l && l.active && (t < l.in || t >= l.out)) this._deactivateLoop(false);
    this._post({ type: 'seek', pos: t, keepGhost, seq: ++this._seq });
    const r = this._rep;
    r.pos = t; r.t = this.ctx.currentTime;
    if (!keepGhost) r.ghost = t;
  }

  _sendLoop() {
    const l = this.state.loop;
    const active = !!(l && l.active && l.out != null);
    this._post({ type: 'loop', active, in: active ? l.in : 0, out: active ? l.out : 0, seq: ++this._seq });
    if (active && this._rep.pos >= l.out) this._optimistic(l.in + posMod(this._rep.pos - l.in, l.out - l.in));
  }

  /** Slip holds: while any reason is active the worklet runs a ghost position. */
  _hold(reason, on, ret = true) {
    if (on) {
      if (!this.state.slip && !SLIP_FORCED.has(reason)) return;
      this._holds.add(reason);
    } else {
      this._holds.delete(reason);
    }
    this._updateSlip(ret);
  }

  _updateSlip(ret) {
    const want = this._holds.size > 0;
    if (want === this._slipSent) return;
    const target = this._slipPosition();
    this._slipSent = want;
    this._post({ type: 'slip', hold: want, ret, seq: ++this._seq });
    if (!want && ret) this._optimistic(target);
  }

  _setPlaying(on) {
    this.state.playing = on;
    this._motion = null;
    this._post({ type: 'play', on, tseq: ++this._tseq });
  }

  _setStopped() {
    this.state.playing = false;
    this._preview = null; this._latched = false; this.state.cueDown = false;
    this.engine._deckStopped(this);
  }

  _emitCues() {
    const s = this.state;
    bus.emit('deck:cues', { deck: this.index, trackId: s.trackId, cues: s.cues.slice(), cuePoint: s.cuePoint, loops: this._loops.slice() });
  }

  _applyGain() {
    const db = settings.get('autoGain') ? this._gainDb : 0;
    this.state.trackGainDb = db;
    this.gain.gain.setTargetAtTime(dbToGain(db), this.ctx.currentTime, 0.02);
  }

  /** Start audible playback as a real "play" (master election, history). */
  _commitPlay() {
    this.engine._deckPlayed(this);
    if (!this._played) {
      this._played = true;
      bus.emit('deck:played', { deck: this.index, trackId: this.state.trackId });
    }
  }

  // ---------------------------------------------------------------- loading

  /**
   * Load a decoded track. Rejects with code 'locked' while playing if settings.loadLock is on.
   * Stops the current track, restores cues/memory cue, positions at the cue point.
   */
  async load(buffer, track = {}, analysis = null) {
    const s = this.state;
    if (s.playing && settings.get('loadLock')) {
      throw Object.assign(new Error(`Deck ${this.index + 1} is playing. Stop it first (load lock is on).`), { code: 'locked' });
    }
    checkBuffer(buffer);
    track = track && typeof track === 'object' ? track : {};
    this._resetPerformance();
    if (s.playing) this._setPlaying(false);
    s.playing = false;

    if (buffer.sampleRate !== this.ctx.sampleRate) {
      // The worklet resamples (srcRatio); just note it so a diagnostics dump shows it.
      console.info(`[deck ${this.index + 1}] track at ${buffer.sampleRate} Hz on a ${this.ctx.sampleRate} Hz context: resampling`);
    }
    this._loadSeq++;
    // Keep a main-thread copy only when the library cannot decode this track again for a rebuild.
    this._pcm = this._libraryTrack(track.id) ? null : buffer;
    this._postPcm(buffer);

    const bpm = num(analysis?.bpm || track.bpm, 20, 400, 0);
    const dur = buffer.duration;
    Object.assign(s, {
      loaded: true, trackId: track.id ?? null, title: String(track.title || ''), artist: String(track.artist || ''),
      duration: dur, baseBpm: bpm, beatOffset: num(analysis?.beatOffset, -60, dur, 0),
      key: analysis?.key || track.key || null, keyShift: 0, loop: null, loopBeats: null,
      cues: Array.from({ length: 8 }, (_, i) => cleanCue(track.cues && track.cues[i], dur, i)),
    });
    s.bpm = bpm * this._tempoRatio();
    s.cuePoint = num(track.cuePoint ?? (settings.get('autoCue') && bpm ? s.beatOffset : 0), 0, dur, 0);
    this._loops = Array.isArray(track.loops) ? track.loops.slice() : [];
    this._played = false;
    this._gainDb = num(analysis?.gainDb ?? track.gainDb, -24, 24, 0);
    this._applyGain();
    this._lastSpeed = '';
    this._sendSpeed();
    this._seek(s.cuePoint);
    this._rep.rate = 0;
    this.engine._deckLoaded(this);
  }

  unload() {
    const s = this.state;
    if (!s.loaded) return;
    this._resetPerformance();
    if (s.playing) this._setPlaying(false);
    this._post({ type: 'unload' });
    this._loadSeq++;
    this._pcm = null;   // release the decoded audio (the worklet drops its copy on 'unload')
    this._pcmBytes = 0;
    Object.assign(s, {
      loaded: false, trackId: null, title: '', artist: '', duration: 0, playing: false,
      baseBpm: 0, bpm: 0, beatOffset: 0, key: null, cuePoint: 0, cues: emptyCues(),
      loop: null, loopBeats: null, keyShift: 0, sync: false, trackGainDb: 0,
    });
    this._loops = [];
    this._rep.pos = 0; this._rep.rate = 0;
    this._lastSpeed = '';
    this._sendSpeed();
    this.engine._deckUnloaded(this);
    bus.emit('deck:unloaded', { deck: this.index });
  }

  /** Release every momentary performance action (used when the track changes). */
  _resetPerformance() {
    this._preview = null; this._latched = false; this.state.cueDown = false;
    this._rolls = []; this._rollSaved = null; this._censor = false;
    if (this._scratching) { this._scratching = false; this._post({ type: 'scratch', on: false }); }
    this._holds.clear(); this._updateSlip(false);
    this.state.pitchBend = 0; this._syncTrim = 0;
    if (this.state.reverse) { this.state.reverse = false; this._post({ type: 'dir', reverse: false }); }
    this._post({ type: 'loop', active: false, in: 0, out: 0, seq: ++this._seq });
  }

  // -------------------------------------------------------------- transport

  play() {
    const s = this.state;
    if (!s.loaded) return;
    if (this._preview != null) { this._latched = true; this._commitPlay(); return; }
    if (s.playing && !this._motion) return;
    if (!s.playing) this._alignToMaster();
    this._setPlaying(true);
    this._commitPlay();
  }

  pause() {
    const s = this.state;
    if (!s.playing) return;
    this._setPlaying(false);
    this._setStopped();
  }

  togglePlay() { if (this.state.playing && !this._motion) this.pause(); else this.play(); }

  /** CDJ cue: playing → back to cue and stop; paused at cue → preview while held; paused elsewhere → set cue. */
  cueDown() {
    const s = this.state;
    if (!s.loaded) return;
    if (s.playing && this._preview == null) {
      this.pause();
      this._seek(s.cuePoint);
      return;
    }
    if (s.playing) return;
    if (Math.abs(this._extrapolate() - s.cuePoint) < AT_CUE_EPS) {
      s.cueDown = true;
      this._preview = 'cue'; this._latched = false;
      this._alignToMaster();
      this._setPlaying(true);
    } else {
      this.setCue();
      this._seek(s.cuePoint);
    }
  }

  cueUp() {
    const s = this.state;
    if (!s.cueDown) return;
    s.cueDown = false;
    if (this._preview !== 'cue') return;
    this._preview = null;
    if (this._latched) { this._latched = false; return; }
    this.pause();
    this._seek(s.cuePoint);
  }

  /** Set the memory cue (quantized). Defaults to the current position. */
  setCue(time) {
    const s = this.state;
    if (!s.loaded) return;
    if (time != null && numOrNull(time) == null) return;
    s.cuePoint = clamp(this._snap(time ?? this._extrapolate()), 0, s.duration);
    this._emitCues();
  }

  seek(sec) { sec = numOrNull(sec); if (this.state.loaded && sec != null) this._seek(sec); }
  seekRel(sec) { sec = numOrNull(sec); if (this.state.loaded && sec != null) this._seek(this._extrapolate() + sec); }

  brake(seconds = 0.8) { this._rampStop('brake', num(seconds, 0.05, 10, 0.8)); }
  spinback() { this._rampStop('spin'); }

  _rampStop(kind, seconds) {
    const s = this.state;
    if (!s.playing || this._motion) return;
    if (this._preview != null) { this._preview = null; this._latched = false; s.cueDown = false; }
    this._motion = kind;
    this._post({ type: kind, sec: seconds, tseq: ++this._tseq });
  }

  // ------------------------------------------------------------------ tempo

  /** Tempo fader in percent. Moving it on a synced (non-master) deck releases sync. */
  setTempo(pct) {
    const s = this.state;
    pct = numOrNull(pct);
    if (pct == null) return;
    if (s.sync && !s.master) this.setSync(false);
    this._applyTempo(clamp(pct, -s.tempoRange, s.tempoRange));
    this.engine._tempoChanged(this);
  }

  _applyTempo(pct) {
    const s = this.state;
    if (!Number.isFinite(pct)) return;
    s.tempoPct = pct;
    s.bpm = s.baseBpm * this._tempoRatio();
    this._sendSpeed();
  }

  setTempoRange(r) {
    const s = this.state;
    r = Number(r);
    if (!TEMPO_RANGES.includes(r)) return;
    s.tempoRange = r;
    if (Math.abs(s.tempoPct) > r) { this._applyTempo(clamp(s.tempoPct, -r, r)); this.engine._tempoChanged(this); }
  }

  setKeylock(b) { this.state.keylock = !!b; this._sendSpeed(); }
  setKeyShift(semis) { this.state.keyShift = Math.round(num(semis, -6, 6, 0)); this._sendSpeed(); }

  /** Shift (with key lock) to the nearest transposition that matches the master deck's key. */
  matchKey() {
    const s = this.state, m = this.engine._master;
    if (!s.loaded || !m || m === this) return;
    const a = camelotPc(s.key?.camelot), b = camelotPc(m.state.key?.camelot);
    if (a == null || b == null) { toast('Key match needs a key on both decks', 'warn'); return; }
    const ms = m.state;
    const masterSemis = ms.keyShift + (ms.keylock ? 0 : 12 * Math.log2(m._tempoRatio()));
    let d = Math.round(posMod(b + masterSemis - a, 12));
    if (d > 6) d -= 12;
    this.setKeylock(true);
    this.setKeyShift(d);
  }

  pitchBend(amount) { this.state.pitchBend = num(amount, -1, 1, 0); this._sendSpeed(); }

  // ------------------------------------------------------------------- sync

  setSync(b) {
    const s = this.state;
    b = !!b;
    if (b === s.sync) return;
    if (b && s.loaded && !this.hasGrid) { toast(`Deck ${this.index + 1}: no beat grid to sync`, 'warn'); return; }
    s.sync = b;
    if (!b) { this._syncTrim = 0; this._sendSpeed(); return; }
    const m = this.engine._master;
    if (!m) { this.engine._setMaster(this); return; }
    if (m === this) return;
    this._matchTempo();
    if (s.playing) this._alignToMaster();
  }

  setMaster(b) {
    if (b) this.engine._setMaster(this);
    else if (this.engine._master === this) this.engine._setMaster(null);
  }

  /** Tempo-match to the master, picking half / double tempo when that is closer. */
  _matchTempo() {
    const s = this.state, m = this.engine._master;
    if (!s.sync || !m || m === this || !this.hasGrid || !m.hasGrid || !m.state.loaded) return;
    const mb = m.state.bpm;
    let best = 1;
    for (const k of [0.5, 2]) if (Math.abs(Math.log(mb * k / s.baseBpm)) < Math.abs(Math.log(mb * best / s.baseBpm))) best = k;
    this._syncMult = best;
    const pct = (mb * best / s.baseBpm - 1) * 100;
    if (Math.abs(pct) > s.tempoRange) s.tempoRange = TEMPO_RANGES.find(r => r >= Math.abs(pct)) ?? 50;
    this._applyTempo(clamp(pct, -s.tempoRange, s.tempoRange));
  }

  /** Phase error against the master in seconds of this track (positive = ahead), or null. */
  _phaseError() {
    const m = this.engine._master, s = this.state;
    if (!m || m === this || !this.hasGrid || !m.hasGrid || !m.state.loaded) return null;
    const pa = (this._extrapolate() - s.beatOffset) / this.beatLen;
    const pm = (m._extrapolate() - m.state.beatOffset) / m.beatLen;
    const wrap = x => x - Math.round(x);
    const e = this._syncMult >= 1 ? wrap(pa - this._syncMult * pm) : wrap(2 * pa - pm) / 2;
    return e * this.beatLen;
  }

  /** On play / sync engage: start exactly in phase with a playing master. */
  _alignToMaster() {
    const s = this.state, m = this.engine._master;
    if (!s.sync || settings.get('syncMode') !== 'beat' || !m || m === this || !m.state.playing) return;
    this._syncSettleUntil = this.ctx.currentTime + SYNC_SETTLE_SEC;
    const e = this._phaseError();
    if (e != null && Math.abs(e) > 0.0005) this._seek(this._extrapolate() - e, false);
  }

  /** Runs on every position report: keeps a synced deck phase-locked with small tempo trims. */
  _syncTick() {
    const s = this.state, m = this.engine._master;
    let trim = 0;
    const active = s.sync && s.playing && !this._motion && settings.get('syncMode') === 'beat' &&
      m && m !== this && m.state.playing && !this._scratching && !s.pitchBend && !this._holds.size &&
      !s.reverse && !this._censor && this.ctx.currentTime > this._syncQuietUntil &&
      m._rep.playing && this._rep.playing;  // both worklets have actually started (no stale pre-start reports)
    if (active) {
      const e = this._phaseError();
      if (e != null) {
        const eTime = e / this._tempoRatio();
        const jumpAt = this.ctx.currentTime < this._syncSettleUntil ? SYNC_SETTLE_JUMP : SYNC_JUMP_SEC;
        if (Math.abs(eTime) > jumpAt) {
          this._seek(this._extrapolate() - e, false);
          this._syncQuietUntil = this.ctx.currentTime + 0.1;
        } else if (Math.abs(eTime) > SYNC_DEADBAND) {
          trim = clamp(-eTime * SYNC_GAIN, -SYNC_MAX_TRIM, SYNC_MAX_TRIM);
        }
      }
    }
    if (Math.abs(trim - this._syncTrim) > 1e-5 || (trim === 0 && this._syncTrim !== 0)) {
      this._syncTrim = trim;
      this._sendSpeed();
    }
  }

  // ---------------------------------------------------------------- toggles

  setQuantize(b) { this.state.quantize = !!b; }

  setSlip(b) {
    const s = this.state;
    s.slip = !!b;
    if (s.slip) {
      if (s.loop?.active) this._hold('loop', true);
      if (s.reverse) this._hold('reverse', true);
    } else {
      for (const r of [...this._holds]) if (!SLIP_FORCED.has(r)) this._holds.delete(r);
      this._updateSlip(false);
    }
  }

  setReverse(b) {
    const s = this.state;
    b = !!b;
    if (b === s.reverse) return;
    s.reverse = b;
    if (b) this._hold('reverse', true);
    this._post({ type: 'dir', reverse: s.reverse !== this._censor });
    if (!b) this._hold('reverse', false);
  }

  setVinyl(b) {
    this.state.vinyl = !!b;
    if (!b && this._scratching) this.jogTouch(false);
  }

  // -------------------------------------------------------------- hot cues

  hotCue(slot) {
    const s = this.state;
    if (!s.loaded || !Number.isInteger(slot) || slot < 0 || slot > 7) return;
    const c = s.cues[slot];
    if (!c) {
      const cues = s.cues.slice();
      cues[slot] = { time: clamp(this._snap(this._extrapolate()), 0, s.duration), color: HOTCUE_COLORS[slot], label: '' };
      s.cues = cues;
      this._emitCues();
      return;
    }
    if (s.playing && this._preview == null) {
      let t = c.time;
      if (s.quantize && this.hasGrid) {
        // Keep the beat phase: land at the cue plus wherever we are inside the current beat.
        const q = this.beatLen, off = posMod(this._extrapolate() - c.time, q);
        t = c.time + (off > q * 0.875 ? off - q : off);
      }
      this._seek(t);
      return;
    }
    if (s.playing) return; // another preview is held
    this._seek(c.time);
    this._preview = slot; this._latched = false;
    this._alignToMaster();
    this._setPlaying(true);
  }

  hotCueUp(slot) {
    if (this._preview !== slot) return;
    this._preview = null;
    if (this._latched) { this._latched = false; return; }
    const c = this.state.cues[slot];
    this.pause();
    if (c) this._seek(c.time);
  }

  deleteHotCue(slot) {
    const s = this.state;
    if (!Number.isInteger(slot) || !s.cues[slot]) return;
    const cues = s.cues.slice(); cues[slot] = null; s.cues = cues;
    this._emitCues();
  }

  setHotCueColor(slot, color) { if (typeof color === 'string' && color.length < 33) this._editCue(slot, { color }); }
  setHotCueLabel(slot, text) { this._editCue(slot, { label: String(text ?? '').slice(0, 40) }); }

  _editCue(slot, patch) {
    const s = this.state, c = Number.isInteger(slot) ? s.cues[slot] : null;
    if (!c) return;
    const cues = s.cues.slice(); cues[slot] = { ...c, ...patch }; s.cues = cues;
    this._emitCues();
  }

  // ------------------------------------------------------------------ loops

  _setLoop(inT, outT, beats) {
    const s = this.state;
    const wasActive = !!s.loop?.active;
    s.loop = { in: inT, out: outT, active: true };
    s.loopBeats = beats;
    if (!wasActive) this._hold('loop', true);
    this._sendLoop();
  }

  _deactivateLoop(ret = true) {
    const s = this.state;
    if (!s.loop?.active) return;
    s.loop = { ...s.loop, active: false };
    this._sendLoop();
    this._hold('loop', false, ret);
  }

  loopIn() {
    const s = this.state;
    if (!s.loaded) return;
    const t = this._snap(this._extrapolate());
    if (s.loop?.active) {
      if (t < s.loop.out - 0.01) this._setLoop(t, s.loop.out, null);
      return;
    }
    s.loop = { in: t, out: null, active: false };
    s.loopBeats = null;
  }

  loopOut() {
    const s = this.state;
    if (!s.loaded || !s.loop) return;
    if (s.loop.active) { this.exitLoop(); return; }
    const inT = s.loop.in, pos = this._extrapolate();
    let out = this._snap(pos);
    if (s.quantize && this.hasGrid && out <= inT) out = inT + this.beatLen * (settings.get('quantizeBeats') || 1);
    if (out - inT < 0.01) return;
    const beats = this.hasGrid ? (out - inT) / this.beatLen : 0;
    this._setLoop(inT, out, this.hasGrid && Math.abs(beats - Math.round(beats)) < 1e-3 && Math.round(beats) > 0 ? Math.round(beats) : null);
  }

  reloop() {
    const s = this.state, l = s.loop;
    if (!s.loaded || !l || l.out == null) return;
    if (l.active) { this.exitLoop(); return; }
    this._setLoop(l.in, l.out, s.loopBeats);
    this._seek(l.in, true);
  }

  exitLoop() { this._deactivateLoop(true); }

  beatLoop(beats) {
    const s = this.state;
    beats = numOrNull(beats);
    if (!s.loaded || beats == null) return;
    beats = clamp(beats, MIN_LOOP_BEATS, MAX_LOOP_BEATS);
    const len = beats * (this.beatLen || 0.5);  // no grid: assume 120 BPM
    if (s.loop?.active) {
      if (s.loopBeats === beats) { this.exitLoop(); return; }
      if (s.loopBeats != null) { this._setLoop(s.loop.in, s.loop.in + len, beats); return; }
    }
    let inT = this._loopStart(this._extrapolate());
    // Near the end of the track, move the loop back by whole beats so it keeps its full length
    // (like a CDJ) instead of being cut short while still claiming `beats`.
    const bl = this.beatLen || 0.5;
    if (inT + len > s.duration) inT = Math.max(0, inT - Math.ceil((inT + len - s.duration) / bl - 1e-6) * bl);
    const out = Math.min(inT + len, s.duration);
    this._setLoop(inT, out, out - inT >= len - 1e-3 ? beats : null);
  }

  _resizeLoop(f) {
    const s = this.state, l = s.loop;
    if (!l || l.out == null) return;
    const len = l.out - l.in, min = MIN_LOOP_BEATS * (this.beatLen || 0.5);
    const nl = f < 1 ? Math.max(min, len * f) : Math.min(len * f, s.duration - l.in);
    if (nl === len) return;
    s.loop = { ...l, out: l.in + nl };
    if (s.loopBeats != null) s.loopBeats = clamp(s.loopBeats * nl / len, MIN_LOOP_BEATS, MAX_LOOP_BEATS);
    if (l.active) this._sendLoop();
  }

  loopHalve() { this._resizeLoop(0.5); }
  loopDouble() { this._resizeLoop(2); }

  loopMove(beats) {
    const s = this.state, l = s.loop;
    beats = numOrNull(beats, -1024, 1024);
    if (!s.loaded || !l || l.out == null || beats == null) return;
    const d = beats * (this.beatLen || 0.5);
    if (l.in + d < 0 || l.out + d > s.duration) return;
    const pos = this._extrapolate();
    s.loop = { ...l, in: l.in + d, out: l.out + d };
    if (l.active) {
      this._sendLoop();
      this._seek(clamp(pos + d, s.loop.in, s.loop.out - 1e-4), true);
    }
  }

  /** Momentary loop with slip: on release playback continues where it would have been. */
  loopRoll(beats, down) {
    const s = this.state;
    beats = numOrNull(beats);
    if (!s.loaded || beats == null) return;
    beats = clamp(beats, MIN_LOOP_BEATS, MAX_LOOP_BEATS);
    if (down) {
      if (!this._rolls.length) {
        // The roll replaces any loop; a previous loop survives as an inactive one (RELOOP brings it back).
        this._rollSaved = s.loop ? { ...s.loop, active: false } : null;
        this._rollIn = this._loopStart(this._extrapolate());
        this._hold('roll', true);
        this._holds.delete('loop');
      }
      this._rolls = this._rolls.filter(b => b !== beats).concat(beats);
    } else {
      if (!this._rolls.includes(beats)) return;
      this._rolls = this._rolls.filter(b => b !== beats);
    }
    if (this._rolls.length) {
      const b = this._rolls[this._rolls.length - 1];
      s.loop = { in: this._rollIn, out: Math.min(this._rollIn + b * (this.beatLen || 0.5), s.duration), active: true };
      s.loopBeats = b;
      this._sendLoop();
      return;
    }
    s.loop = this._rollSaved; s.loopBeats = null; this._rollSaved = null;
    this._sendLoop();
    this._hold('roll', false);
  }

  /**
   * Slicer (js/fx/deckfx.js): play [inT, outT) as a held mini-loop from its start while the
   * deck runs a slip ghost. Calling again while held moves to another slice; sliceRelease()
   * returns to where playback would have been. Any loop/roll in place comes back afterwards.
   */
  sliceHold(inT, outT) {
    const s = this.state;
    if (!s.loaded || !Number.isFinite(inT) || !Number.isFinite(outT) || this._rolls.length) return;
    inT = clamp(inT, 0, s.duration); outT = clamp(outT, inT + 0.01, s.duration);
    if (!(outT > inT)) return;
    if (!this._holds.has('slice')) {
      this._sliceSaved = s.loop ? { ...s.loop, active: false } : null;
      this._hold('slice', true);
      this._holds.delete('loop');
    }
    s.loop = { in: inT, out: outT, active: true };
    s.loopBeats = null;
    this._sendLoop();
    this._seek(inT, true);
  }

  sliceRelease() {
    if (!this._holds.has('slice')) return;
    const s = this.state;
    s.loop = this._sliceSaved; s.loopBeats = null; this._sliceSaved = null;
    this._sendLoop();
    this._hold('slice', false);
  }

  /** Jump by ±beats keeping the phase. Inside an active loop this moves the loop. */
  beatJump(beats) {
    const s = this.state;
    beats = numOrNull(beats, -1024, 1024);
    if (!s.loaded || beats == null) return;
    if (s.loop?.active) { this.loopMove(beats); return; }
    let t = this._extrapolate() + beats * (this.beatLen || 0.5);
    if (!s.playing) t = this._snap(t);
    this._seek(t);
  }

  // ------------------------------------------------------- jog & momentary

  censor(down) {
    if (!this.state.loaded || down === this._censor) return;
    this._censor = !!down;
    if (down) this._hold('censor', true);
    this._post({ type: 'dir', reverse: this.state.reverse !== this._censor });
    if (!down) this._hold('censor', false);
  }

  jogTouch(down) {
    const s = this.state;
    if (!s.loaded) return;
    if (down && s.vinyl && !this._scratching) {
      this._scratching = true;
      this._hold('scratch', true);
      this._post({ type: 'scratch', on: true });
    } else if (!down && this._scratching) {
      this._scratching = false;
      this._post({ type: 'scratch', on: false });
      this._hold('scratch', false);
      this._syncQuietUntil = this.ctx.currentTime + 0.3;
    }
  }

  /** Jog rotation in revolutions (+ = forward). Scratch when touched in vinyl mode, else nudge / search. */
  jogMove(deltaRev) {
    const s = this.state;
    deltaRev = num(deltaRev, -50, 50, 0);
    if (!s.loaded || !deltaRev) return;
    if (this._scratching) this._post({ type: 'scratchMove', sec: deltaRev * SEC_PER_REV });
    else if (s.playing) this.nudge(deltaRev * NUDGE_SEC_PER_REV);
    else this.seekRel(deltaRev * SEC_PER_REV);
  }

  /** Move the playhead by `sec`: a short tempo bend while playing, a plain seek while paused. */
  nudge(sec) {
    sec = num(sec, -5, 5, 0);
    if (!this.state.loaded || !sec) return;
    if (this.state.playing) {
      this._post({ type: 'nudge', sec });
      this._syncQuietUntil = this.ctx.currentTime + 0.5;
    } else {
      this.seekRel(sec);
    }
  }

  // ------------------------------------------------------- session snapshot

  /** Plain JSON-safe summary of this deck for crash/reload recovery. */
  snapshot() {
    const s = this.state;
    if (!s.loaded) return null;
    const l = s.loop && s.loop.out != null ? { in: s.loop.in, out: s.loop.out, active: !!s.loop.active } : null;
    return {
      trackId: s.trackId, position: this._extrapolate(), playing: s.playing,
      tempoPct: s.tempoPct, tempoRange: s.tempoRange, keylock: s.keylock, keyShift: s.keyShift,
      loop: l, loopBeats: s.loopBeats, sync: s.sync, master: s.master, slip: s.slip, quantize: s.quantize,
    };
  }

  /** Re-apply a snapshot() to the loaded track (paused). Sync/master are applied by the engine. */
  restoreState(snap) {
    const s = this.state;
    if (!s.loaded || !snap || snap.trackId !== s.trackId) return false;
    if (s.playing) this.pause();
    this.setTempoRange(snap.tempoRange);
    this._applyTempo(num(snap.tempoPct, -s.tempoRange, s.tempoRange, 0));
    this.setKeylock(!!snap.keylock);
    this.setKeyShift(snap.keyShift);
    this.setQuantize(snap.quantize !== false);
    this.setSlip(!!snap.slip);
    const l = snap.loop;
    if (l && Number.isFinite(l.in) && Number.isFinite(l.out) && l.out - l.in >= 0.01 && l.in >= 0 && l.out <= s.duration) {
      if (l.active) this._setLoop(l.in, l.out, Number.isFinite(snap.loopBeats) ? snap.loopBeats : null);
      else { s.loop = { in: l.in, out: l.out, active: false }; s.loopBeats = Number.isFinite(snap.loopBeats) ? snap.loopBeats : null; }
    }
    this._seek(num(snap.position, 0, s.duration, s.cuePoint));
    return true;
  }

  /** 0..1 position inside the current bar (4 beats), or null without a beat grid. */
  getPhase() {
    if (!this.state.loaded || !this.hasGrid) return null;
    return posMod((this._extrapolate() - this.state.beatOffset) / (this.beatLen * 4), 1);
  }
}
