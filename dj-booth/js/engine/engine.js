// Audio engine: one AudioContext, four decks, the mixer, the recorder and the
// shared inputs for the sampler and the Studio. Also owns tempo-master election
// for beat sync.
//
//   decks[i].output → mixer.channels[i] → masterBus ┐
//   inputs.sampler ───────────────────────────────→ masterBus → mixer master → speakers / recorder
//   inputs.studio  ───────────────────────────────→ masterBus (+ cue bus when studio cue is on)

import { Deck } from './deck.js';
import { Mixer } from './mixer.js';
import { Recorder } from './recorder.js';
import { onFrame } from '../core/util.js';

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
  constructor(ctx) {
    this.ctx = ctx;
    this.masterBus = ctx.createGain();
    this.inputs = { sampler: ctx.createGain(), studio: ctx.createGain() };
    this.mixer = new Mixer(ctx, this.masterBus);
    this.inputs.sampler.connect(this.masterBus);
    this.inputs.studio.connect(this.masterBus);
    this.inputs.studio.connect(this.mixer.studioCue);
    this._master = null;
    this.decks = [0, 1, 2, 3].map(i => new Deck(this, i));
    this.decks.forEach((d, i) => d.output.connect(this.mixer.channels[i].input));
    this.recorder = new Recorder(ctx, this.mixer.output);
  }

  /** Call from any user gesture: browsers only start audio after one. */
  resume() {
    this.mixer.resume();
    return this.ctx.state === 'running' ? Promise.resolve() : this.ctx.resume();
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

export async function createEngine() {
  const ctx = new AudioContext({ latencyHint: 'interactive' });
  await loadWorklet(ctx);
  return new Engine(ctx);
}
