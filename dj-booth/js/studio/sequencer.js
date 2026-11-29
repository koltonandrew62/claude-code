// Studio audio graph, live lookahead scheduler and offline renderer.
//
// createGraph() builds the same chain on any context:
//   drum rows (gain + pan) → drum bus ──────────┐
//   synth | sample instrument → inst vol ───────┼→ master → glue compressor → dest
//   backing (preset groove or a looped track) ──┘
// The Sequencer schedules with ctx.currentTime: a 25 ms timer fills a 100 ms
// horizon. renderSteps() walks the same step logic through an OfflineAudioContext.

import { playDrum, prepareDrum, velOf, variationCount, INSTRUMENTS, KITS } from './drums.js';
import { Synth } from './synth.js';
import { SampleInstrument } from './sampleinst.js';
import { songSteps } from './project.js';
import { grooveParts } from './grooves.js';

const LOOKAHEAD = 0.1, TICK_MS = 25;

/**
 * Backing description (resolved, playable):
 *   {kind:'groove', groove}                       — a preset groove from grooves.js
 *   {kind:'track', buffer, start, dur, bpm}       — a library track loop region (seconds)
 */
export function createGraph(ctx, dest, project, sampleBuffer = null) {
  const master = ctx.createGain();
  const comp = ctx.createDynamicsCompressor();
  // Gentle bus glue; it only catches peaks when many hits stack up.
  comp.threshold.value = -8; comp.ratio.value = 3; comp.knee.value = 6; comp.attack.value = 0.004; comp.release.value = 0.12;
  const trim = ctx.createGain(); trim.gain.value = 0.85;  // undo the compressor's automatic make-up gain
  master.connect(comp).connect(trim).connect(dest);
  const drumBus = ctx.createGain(); drumBus.connect(master);
  const rows = INSTRUMENTS.map(() => {
    const g = ctx.createGain(), pan = ctx.createStereoPanner();
    g.connect(pan).connect(drumBus);
    return { g, pan };
  });
  const audition = ctx.createGain(); audition.connect(drumBus);
  const instVol = ctx.createGain(); instVol.connect(master);
  const synth = new Synth(ctx, instVol);
  const sampler = new SampleInstrument(ctx, instVol);
  const backingBus = ctx.createGain(); backingBus.connect(master);
  const state = {}, bstate = {};
  let warmTimer = 0;
  // Render each row's current sound into the hit cache (debounced: knob drags change it continuously).
  const warm = p => { clearTimeout(warmTimer); warmTimer = setTimeout(() => p.rows.forEach((row, r) => prepareDrum(r, row, ctx.sampleRate).catch(() => { })), 120); };

  const graph = {
    ctx, synth, sampler, rows, master, sampleBuffer,
    backing: null, _bk: null,
    /** The instrument the keys and note lanes play. */
    inst(p) { return p.inst === 'sample' ? sampler : synth; },
    /** Push project mixer/synth values into the nodes (smoothed live, instant offline). */
    apply(p, instant) {
      const set = (param, v) => (instant ? (param.value = v) : param.setTargetAtTime(v, ctx.currentTime, 0.015));
      const solo = p.rows.some(r => r.solo);
      p.rows.forEach((r, i) => {
        const on = !r.mute && (!solo || r.solo);
        set(rows[i].g.gain, on ? r.vol * r.vol * 1.2 : 0);
        set(rows[i].pan.pan, r.pan);
      });
      set(instVol.gain, p.synth.vol * p.synth.vol * 2);
      set(master.gain, p.master);
      set(backingBus.gain, p.fit.backingLevel * p.fit.backingLevel * 1.1);
      if (synth.preset.name !== p.synth.preset) synth.setPreset(p.synth.preset);
      if (!(ctx instanceof OfflineAudioContext)) warm(p);
      synth.setParams({ cutoff: p.synth.cutoff, attack: p.synth.attack, release: p.synth.release, reverb: p.synth.reverb, chorus: p.synth.chorus, octave: 0 }); // the Studio applies octave shift to live keys itself
      sampler.set(graph.sampleBuffer, p.sample);
    },
    /** level is 0..1 (grid steps are converted with velOf). */
    hit(p, r, level, t) { playDrum(ctx, rows[r].g, r, p.rows[r], t, level, state); },
    /** Preview a row (ignores mute/solo) with its current volume and pan. */
    audition(p, r, vel = 0.9) {
      const row = p.rows[r];
      const g = ctx.createGain(); g.gain.value = row.vol * row.vol * 1.2;
      const pan = ctx.createStereoPanner(); pan.pan.value = row.pan;
      g.connect(pan).connect(audition);
      // Wait briefly for the cached render so a freshly picked sound previews at its mix level.
      const wait = new Promise(res => setTimeout(res, 60));
      Promise.race([prepareDrum(r, row, ctx.sampleRate).catch(() => { }), wait])
        .then(() => playDrum(ctx, g, r, row, ctx.currentTime + 0.003, vel, state));
      setTimeout(() => g.disconnect(), 5000);
    },
    /** Pre-render every variation of every row in the background so ◀ ▶ browsing is instant. */
    async warmAll(p) {
      for (let r = 0; r < p.rows.length; r++) {
        for (let v = 0; v < variationCount(r); v++) {
          await prepareDrum(r, { ...p.rows[r], variation: v }, ctx.sampleRate).catch(() => { });
          await new Promise(res => setTimeout(res, 0)); // stay out of the way of the UI
        }
      }
    },

    /** Set (or clear with null) the backing. Groove parts and their synths are prepared here. */
    setBacking(b) {
      graph.stopBackingTrack();
      graph.backing = b;
      if (b?.kind === 'groove') {
        const g = b.groove, parts = grooveParts(g);
        const kitRows = INSTRUMENTS.map((_, i) => ({ variation: KITS[g.kit].v[i], tune: 0, decay: 0, tone: 0 }));
        if (!graph._bass) { graph._bass = new Synth(ctx, backingBus); graph._chords = new Synth(ctx, backingBus); }
        graph._bass.setPreset(g.bassPreset); graph._chords.setPreset(g.chordPreset);
        graph._bk = { parts, kitRows };
        kitRows.forEach((row, r) => { if (parts.drums[r].some(Boolean)) prepareDrum(r, row, ctx.sampleRate).catch(() => { }); });
      } else graph._bk = null;
    },
    /** Schedule the backing groove's step `abs` (running 16th count since start). */
    backingStep(abs, t, sd, swing) {
      const bk = graph._bk; if (!bk) return;
      const st = abs % bk.parts.steps, t0 = t + ((st & 1) ? swing * sd * 0.66 : 0);
      bk.parts.drums.forEach((row, r) => { if (row[st]) playDrum(ctx, backingBus, r, bk.kitRows[r], t0, velOf(row[st]) * 0.9, bstate); });
      for (const n of bk.parts.bass) if (n.s === st) graph._bass.playNote(n.n, n.v, t0, n.l * sd * 0.95);
      for (const n of bk.parts.chords) if (n.s === st) graph._chords.playNote(n.n, n.v, t0, n.l * sd * 0.95);
    },
    /** Start the looped track backing at ctx time t, tempo-locked to bpm. */
    startBackingTrack(t, bpm) {
      const b = graph.backing; if (b?.kind !== 'track') return;
      graph.stopBackingTrack();
      const src = ctx.createBufferSource();
      src.buffer = b.buffer; src.loop = true;
      src.loopStart = b.start; src.loopEnd = b.start + b.dur;
      src.playbackRate.value = bpm / b.bpm;
      src.connect(backingBus); src.start(t, b.start);
      graph._trackSrc = src;
    },
    setBackingRate(bpm) { const s = graph._trackSrc, b = graph.backing; if (s && b?.bpm) s.playbackRate.setTargetAtTime(bpm / b.bpm, ctx.currentTime, 0.05); },
    stopBackingTrack() { try { graph._trackSrc?.stop(); } catch (e) { } graph._trackSrc = null; },
    panic() { synth.panic(); sampler.panic(); graph._bass?.panic(); graph._chords?.panic(); graph.stopBackingTrack(); },
  };
  graph.apply(project, true);
  return graph;
}

/** Seconds per 16th note. */
export const stepDur = bpm => 60 / bpm / 4;
/** Swing pushes every second 16th later: 0 = straight, 0.75 ≈ hard shuffle (MPC 75%). */
const swingOffset = (step, swing, sd) => ((step & 1) ? swing * sd * 0.66 : 0);

/** Schedule everything that starts inside one step of a pattern. */
function scheduleStep(graph, p, pat, step, t, sd) {
  const t0 = t + swingOffset(step, p.swing, sd), inst = graph.inst(p);
  for (let r = 0; r < pat.drums.length; r++) {
    const v = pat.drums[r][step];
    if (v) graph.hit(p, r, velOf(v), t0);
  }
  for (const n of pat.notes) {
    if (n.s >= step && n.s < step + 1) {
      const ts = n.s === step ? t0 : t + (n.s - step) * sd;
      inst.playNote(n.n, n.v, ts, n.l * sd);
    }
  }
}

/**
 * Walk a list of [patternIndex, repeats] entries step by step. Returns a cursor
 * with next() -> {pat, step} (wrapping to the start).
 */
function songCursor(p) {
  let e = 0, rep = 0, step = 0;
  return {
    next() {
      const entry = p.song[e % p.song.length];
      const out = { pat: entry.p, step };
      step++;
      if (step >= p.patterns[entry.p].steps) {
        step = 0; rep++;
        if (rep >= entry.n) { rep = 0; e = (e + 1) % p.song.length; }
      }
      return out;
    },
    get entry() { return e % p.song.length; },
  };
}

export class Sequencer {
  /**
   * getProject() returns the live project. onClock({t, sd, abs, pat, step, clockOnly}) is
   * called for every scheduled 16th (the arpeggiator hangs off it).
   */
  constructor(graph, getProject, onClock) {
    this.graph = graph; this.ctx = graph.ctx; this.get = getProject; this.onClock = onClock;
    this.playing = false; this.clockOnly = false;
    this.timer = 0;
    this.queue = [];      // steps scheduled but not yet heard: {time, pat, step}
    this.now = null;      // the step currently sounding
  }

  /** Start at ctx time `at` (defaults to now + a small safety margin). clockOnly: run the clock without the pattern. */
  start(at, clockOnly = false) {
    if (this.playing) return;
    const p = this.get();
    this.playing = true; this.clockOnly = clockOnly;
    this.next = Math.max(at ?? 0, this.ctx.currentTime + 0.04);
    this.step = 0; this.abs = 0; this.pat = p.current;
    this.cursor = p.songMode ? songCursor(p) : null;
    this.queue.length = 0;
    if (!clockOnly) this.graph.startBackingTrack(this.next, p.bpm);
    this.tick();
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  stop() {
    if (!this.playing) return;
    this.playing = false; this.clockOnly = false;
    clearInterval(this.timer);
    this.queue.length = 0; this.now = null;
    this.graph.panic();
  }

  tick() {
    const p = this.get(), horizon = this.ctx.currentTime + LOOKAHEAD;
    while (this.next < horizon) {
      const sd = stepDur(p.bpm);
      let pat = null, step = this.abs, entry = -1;
      if (!this.clockOnly) {
        if (this.cursor && p.songMode) {
          ({ pat, step } = this.cursor.next()); entry = this.cursor.entry;
        } else {
          // Pattern changes made while playing land on the next bar line.
          if (this.step % 16 === 0 && this.pat !== p.current) this.pat = p.current;
          pat = this.pat;
          if (this.step >= p.patterns[pat].steps) this.step = 0;
          step = this.step++;
        }
        scheduleStep(this.graph, p, p.patterns[pat], step, this.next, sd);
        this.graph.backingStep(this.abs, this.next, sd, p.swing);
        this.queue.push({ time: this.next, pat, step, entry, sd });
      }
      this.onClock?.({ t: this.next, sd, abs: this.abs, pat, step, clockOnly: this.clockOnly });
      this.abs++;
      this.next += sd;
    }
  }

  /** Call every frame: advances `now` to the step being heard. */
  poll() {
    const t = this.ctx.currentTime - (this.ctx.outputLatency || this.ctx.baseLatency || 0);
    while (this.queue.length && this.queue[0].time <= t) this.now = this.queue.shift();
    return this.now;
  }

  /**
   * Musical position (pattern, fractional step) of "now" as the player hears it,
   * for recording. Null when stopped.
   */
  position() {
    const cur = this.poll();
    if (!this.playing || this.clockOnly || !cur) return null;
    const t = this.ctx.currentTime - (this.ctx.outputLatency || this.ctx.baseLatency || 0);
    return { pat: cur.pat, step: cur.step + Math.min(0.999, Math.max(0, (t - cur.time) / cur.sd)) };
  }
}

/** Number of 16th steps a bounce covers. */
export const bounceSteps = (p, bars, song) => (song ? songSteps(p) : bars * 16);

/**
 * Render steps of the project (looping the current pattern, or the song) to an
 * AudioBuffer with the same synthesis code used live. opts: {sampleBuffer, backing}.
 */
export async function renderSteps(p, total, song, sampleRate = 44100, opts = {}) {
  const sd = stepDur(p.bpm);
  const length = Math.ceil(total * sd * sampleRate);
  // Pre-render every drum sound the bounce uses, so the render only plays buffers.
  await Promise.all(p.rows.map((row, r) => (p.patterns.some(P => P.drums[r].some(Boolean)) ? prepareDrum(r, row, sampleRate) : null)));
  const ctx = new OfflineAudioContext(2, length, sampleRate);
  const graph = createGraph(ctx, ctx.destination, p, opts.sampleBuffer || null);
  if (opts.backing) {
    graph.setBacking(opts.backing);
    if (graph._bk) await Promise.all(graph._bk.kitRows.map((row, r) => (graph._bk.parts.drums[r].some(Boolean) ? prepareDrum(r, row, sampleRate) : null)));
    graph.startBackingTrack(0, p.bpm);
  }
  const cursor = song ? songCursor(p) : null;
  let step = 0;
  for (let i = 0; i < total; i++) {
    let pat = p.current, s;
    if (cursor) ({ pat, step: s } = cursor.next());
    else { if (step >= p.patterns[pat].steps) step = 0; s = step++; }
    scheduleStep(graph, p, p.patterns[pat], s, i * sd, sd);
    graph.backingStep(i, i * sd, sd, p.swing);
  }
  const buf = await ctx.startRendering();
  // Peak-normalise to -1 dBFS (DJ tracks arrive at a predictable level; auto-gain does the rest)
  // and fade the last 4 ms so the file never ends on a click.
  let peak = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) for (const v of buf.getChannelData(c)) { const a = Math.abs(v); if (a > peak) peak = a; }
  const norm = peak > 1e-4 ? 0.891 / peak : 1, fade = Math.min(buf.length, Math.round(sampleRate * 0.004));
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < d.length; i++) d[i] *= norm;
    for (let i = 0; i < fade; i++) d[buf.length - 1 - i] *= i / fade;
  }
  return buf;
}
