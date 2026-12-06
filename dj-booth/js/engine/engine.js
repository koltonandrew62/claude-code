// Audio engine: one AudioContext, four decks, the mixer, the recorder and the
// shared inputs for the sampler and the Studio. Also owns tempo-master election
// for beat sync.
//
//   decks[i].output → mixer.channels[i] → masterBus ┐
//   inputs.sampler / inputs.pads ───────────────────────────────→ masterBus → mixer master → speakers / recorder
//   inputs.studio  ───────────────────────────────→ masterBus (+ cue bus when studio cue is on)

import { Deck } from './deck.js';
import { Mixer } from './mixer.js';
import { Recorder } from './recorder.js';
import { onFrame } from '../core/util.js';
import { bus, toast } from '../core/bus.js';

async function loadWorklet(ctx) {
  if (!ctx.audioWorklet) throw new Error('This browser has no AudioWorklet support, which Afterhours needs for playback.');
  const url = new URL('./worklets/deck-processor.js', import.meta.url);
  try {
    await ctx.audioWorklet.addModule(url);
  } catch (err) {
    // Some sandboxed frames refuse worklet modules by URL but accept a Blob of the same source.
    let blobUrl = null;
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      blobUrl = URL.createObjectURL(new Blob([await res.text()], { type: 'text/javascript' }));
      await ctx.audioWorklet.addModule(blobUrl);
    } catch (fallbackErr) {
      throw new Error(`Could not load the playback worklet (${err.message}; Blob fallback: ${fallbackErr.message})`);
    } finally {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    }
  }
}

class Engine {
  constructor(ctx, opts = {}) {
    this.ctx = ctx;
    this.testHooks = !!opts.testHooks;
    this.masterBus = ctx.createGain();
    this.inputs = { sampler: ctx.createGain(), studio: ctx.createGain(), pads: ctx.createGain() };
    this.mixer = new Mixer(ctx, this.masterBus);
    this.inputs.sampler.connect(this.masterBus);
    this.inputs.pads.connect(this.masterBus);       // EDM pad (js/edmpad), pre master beat FX like the sampler
    this.inputs.studio.connect(this.masterBus);
    this.inputs.studio.connect(this.mixer.studioCue);
    this._master = null;
    this.library = null;   // set by setLibrary(): lets a rebuilt deck re-decode its track instead of keeping a PCM copy
    if (opts.library) this.setLibrary(opts.library);
    this.decks = [0, 1, 2, 3].map(i => new Deck(this, i));
    this.decks.forEach((d, i) => d.output.connect(this.mixer.channels[i].input));
    this.recorder = new Recorder(ctx, this.mixer.output);
    this._watchAudioState();
    this._offLib = bus.on('library:ready', e => { if (!this.library && e?.library) this.setLibrary(e.library); });
  }

  /** Call from any user gesture: browsers only start audio after one. */
  resume() {
    try { this.mixer.resume()?.catch?.(() => {}); } catch (e) { /* headphone context */ }
    if (this.ctx.state === 'closed') return Promise.reject(new Error('The audio context was closed. Reload the page.'));
    return this.ctx.state === 'running' ? Promise.resolve() : this.ctx.resume();
  }

  /** 'running' | 'suspended' | 'interrupted' | 'closed' | 'stalled' (clock not moving while "running"). */
  get audioState() { return this._audioState; }

  // ------------------------------------------------------------ resilience

  /**
   * Audio state watch: emits bus 'audio:state' {state, reason?} on every change; while the
   * context is not running, the next user gesture resumes it (a banner/toast asks for one).
   * Also: output device changes, a stalled clock, and the per-deck dead-worklet watchdog.
   */
  _watchAudioState() {
    const ctx = this.ctx;
    this._audioState = ctx.state;
    this._wasRunning = ctx.state === 'running';
    const emit = (state, reason) => {
      if (state === this._audioState && !reason) return;
      const prev = this._audioState;
      this._audioState = state;
      bus.emit('audio:state', { state, reason: reason || '' });
      if (state === 'running') {
        if (prev !== 'running' && this._wasRunning && this._pausedToast) toast('Audio resumed.', 'ok');
        this._wasRunning = true; this._pausedToast = false;
      } else if (state !== 'closed' && this._wasRunning && !this._pausedToast) {
        this._pausedToast = true;
        toast('Audio paused: click anywhere to resume.', 'warn');
      } else if (state === 'closed') {
        toast('Audio stopped and cannot restart. Reload the page.', 'error');
      }
    };
    this._emitAudioState = emit;
    setTimeout(() => bus.emit('audio:state', { state: ctx.state, reason: 'initial' }), 0);
    ctx.addEventListener('statechange', () => emit(ctx.state));

    // Next gesture after an interruption resumes (main.js also resumes on gestures; this covers .dev pages too).
    const gesture = () => { if (ctx.state !== 'running' && ctx.state !== 'closed') this.resume().catch(err => console.warn('[audio] resume failed', err)); };
    if (typeof window !== 'undefined') {
      for (const ev of ['pointerdown', 'keydown', 'touchend']) window.addEventListener(ev, gesture, true);
      // Returning to the tab: try right away (allowed once the page has had a gesture).
      document.addEventListener('visibilitychange', () => { if (!document.hidden) gesture(); });
    }

    // Output device unplugged / changed.
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : null;
    if (md?.addEventListener) {
      md.addEventListener('devicechange', () => this._onDeviceChange());
    }

    // Watchdog: dead decks, stalled clock. setInterval keeps running when rAF does not (hidden tab).
    let lastT = ctx.currentTime, still = 0;
    this._watchdog = setInterval(() => {
      const now = performance.now();
      for (const d of this.decks || []) { try { d._checkAlive(now); } catch (e) { console.error('[watchdog] deck', e); } }
      if (ctx.state === 'running') {
        if (ctx.currentTime === lastT) { if (++still === 8) { emit('stalled', 'The audio clock stopped moving'); this._kick(); } }
        else { if (still >= 8) emit('running'); still = 0; }
      } else still = 0;
      lastT = ctx.currentTime;
    }, 250);
  }

  /** A "running" context whose clock froze (driver hiccup): suspend + resume usually unsticks it. */
  async _kick() {
    try { await this.ctx.suspend(); await this.ctx.resume(); } catch (e) { console.warn('[audio] kick failed', e); }
  }

  async _onDeviceChange() {
    console.info('[audio] output devices changed');
    const hp = this.mixer.headphones;
    if (hp.deviceId) {
      const outs = await this.mixer.listOutputs();
      if (!outs.some(o => o.deviceId === hp.deviceId)) {
        this.mixer.setCueDevice(null);
        toast('The headphone output was disconnected. Cue is back on the main output (split cue).', 'warn');
      }
    }
    if (this.ctx.state !== 'running' && this.ctx.state !== 'closed') {
      this.ctx.resume().catch(() => {});
    }
    bus.emit('audio:state', { state: this.ctx.state, reason: 'devicechange' });
  }

  /** Session snapshot of every deck (null for empty decks). */
  snapshot() { return this.decks.map(d => d.snapshot()); }

  /** After restoreState() on each deck: put back the tempo master and sync flags. */
  restoreSync(snaps) {
    if (!Array.isArray(snaps)) return;
    const m = snaps.findIndex((x, i) => x?.master && this.decks[i]?.state.loaded);
    if (m >= 0) this.decks[m].setMaster(true);
    snaps.forEach((x, i) => { const d = this.decks[i]; if (x?.sync && d?.state.loaded && d.hasGrid) d.setSync(true); });
  }

  /**
   * The library decks re-decode from when their worklet has to be rebuilt. Without it each deck
   * keeps a second, main-thread copy of its PCM. library.js announces itself on the bus
   * ('library:ready'), so the app needs no extra wiring.
   */
  setLibrary(library) {
    this.library = library && typeof library.prepare === 'function' ? library : null;
  }

  /** Decoded PCM held for the decks, in bytes: the worklets' copies plus any main-thread fallback copies. */
  decodedBytes() {
    return (this.decks || []).reduce((a, d) => a + (d.state.loaded ? d._pcmBytes : 0) +
      (d._pcm ? d._pcm.length * Math.min(2, d._pcm.numberOfChannels) * 4 : 0), 0);
  }

  /** {bpm, deck} of the current tempo master, or null. */
  masterTempo() {
    const m = this._master;
    return m && m.state.loaded && m.state.bpm > 0 ? { bpm: m.state.bpm, deck: m.index } : null;
  }

  /** Per-frame hook (shared rAF loop): fn(nowMs, engine). Returns an unsubscribe function. */
  on(fn) { return onFrame(t => fn(t, this)); }

  // ---------------------------------------------------- master election (used by Deck)

  _setMaster(deck) {
    if (deck === this._master) return;
    this._master = deck;
    for (const d of this.decks) d.state.master = d === deck;
    this._followMaster();
  }

  _followMaster() {
    for (const d of this.decks) if (d !== this._master && d.state.sync) d._matchTempo();
  }

  /** The first deck to play with sync off becomes master; so does any deck when nobody leads. */
  _deckPlayed(deck) {
    const m = this._master;
    if (!m || !m.state.loaded) this._setMaster(deck);
    else if (m !== deck && !m.state.playing && !deck.state.sync) this._setMaster(deck);
  }

  /** A stopping master hands over to another playing deck (sync off preferred). */
  _deckStopped(deck) {
    if (this._master !== deck) return;
    const others = this.decks.filter(d => d !== deck && d.state.playing);
    const next = others.find(d => !d.state.sync) || others[0];
    if (next) this._setMaster(next);
  }

  _deckLoaded(deck) {
    if (deck === this._master) this._followMaster();
    else deck._matchTempo();
  }

  _deckUnloaded(deck) {
    if (this._master !== deck) return;
    const loaded = this.decks.filter(d => d !== deck && d.state.loaded);
    this._setMaster(loaded.find(d => d.state.playing) || loaded[0] || null);
  }

  _tempoChanged(deck) { if (deck === this._master) this._followMaster(); }
}

/**
 * opts.testHooks: let .dev pages inject worklet faults (never set by the app).
 * opts.sampleRate: optional context rate; an unsupported rate falls back to the device default.
 */
export async function createEngine(opts = {}) {
  let ctx;
  try {
    ctx = new AudioContext({ latencyHint: 'interactive', ...(opts.sampleRate ? { sampleRate: opts.sampleRate } : {}) });
  } catch (e) {
    console.warn('[audio] context options refused, using defaults', e);
    ctx = new AudioContext();
  }
  await loadWorklet(ctx);
  return new Engine(ctx, opts);
}
