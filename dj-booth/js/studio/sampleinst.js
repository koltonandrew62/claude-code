// Sample instrument: plays an AudioBuffer from the keys, either PITCHED (chromatic
// playbackRate around a root key, trim/loop/reverse, ADSR) or CHOP (the trimmed
// region cut into slices on the beat grid or at transients, one slice per key
// from C2). Same interface as Synth for the parts the sequencer and keys use,
// and the same class renders offline with the very same AudioBuffer.
//
// Also: sample sources stored for reloads (IndexedDB 'afterhours-studio').

export const CHOP_BASE = 36; // C2 = slice 1
const MAX_VOICES = 16;

export const defaultSample = () => ({
  ref: null, name: '', mode: 'pitched', root: 48, start: 0, end: 1, loop: false, reverse: false,
  a: 0.002, d: 0.3, s: 1, r: 0.12, vol: 0.8, slices: 16, sliceBy: 'grid', grid: null,
});

/** Slice boundaries (seconds, inside [t0, t1]) for a buffer region. */
export function computeSlices(buffer, t0, t1, n, by, grid) {
  const len = t1 - t0;
  if (by === 'transient') {
    const sr = buffer.sampleRate, hop = 512, ch = buffer.getChannelData(0), ch2 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch;
    const a = Math.floor(t0 * sr), b = Math.floor(t1 * sr), frames = Math.floor((b - a) / hop);
    const env = new Float32Array(frames);
    for (let f = 0; f < frames; f++) {
      let e = 0;
      for (let i = a + f * hop, j = 0; j < hop; i++, j++) { const x = ch[i] + ch2[i]; e += x * x; }
      env[f] = Math.log10(1e-6 + e);
    }
    const flux = [];
    for (let f = 1; f < frames; f++) flux.push({ f, v: Math.max(0, env[f] - env[f - 1]) });
    const minGap = Math.max(2, Math.floor(frames / n / 2));
    const picked = [];
    for (const c of flux.sort((x, y) => y.v - x.v)) {
      if (picked.length >= n - 1) break;
      if (c.f < minGap || c.v <= 0.05) continue;
      if (picked.every(p => Math.abs(p - c.f) >= minGap)) picked.push(c.f);
    }
    const starts = [0, ...picked.sort((x, y) => x - y).map(f => (f * hop) / sr)];
    return starts.map((s, i) => ({ start: t0 + s, end: i + 1 < starts.length ? t0 + starts[i + 1] : t1 }));
  }
  // Beat grid: if the source has a known grid, slice on its beats; else equal parts (loops).
  let step = len / n;
  if (grid && grid.bpm > 0) {
    const beat = 60 / grid.bpm, beats = Math.max(1, Math.round(len / beat));
    step = beat * Math.max(1, beats / n);
    const first = grid.offset != null ? t0 + (((grid.offset - t0) % beat) + beat) % beat : t0;
    const o = first - t0 > beat / 2 ? first - beat : first;
    const out = [];
    for (let i = 0; i < n; i++) {
      const s = Math.max(t0, o + i * step), e = Math.min(t1, o + (i + 1) * step);
      if (e - s > 0.005) out.push({ start: s, end: e });
    }
    return out.length ? out : [{ start: t0, end: t1 }];
  }
  return Array.from({ length: n }, (_, i) => ({ start: t0 + i * step, end: t0 + (i + 1) * step }));
}

function reversed(buffer) {
  const out = new AudioBuffer({ length: buffer.length, sampleRate: buffer.sampleRate, numberOfChannels: buffer.numberOfChannels });
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const s = buffer.getChannelData(c), d = out.getChannelData(c), n = s.length;
    for (let i = 0; i < n; i++) d[i] = s[n - 1 - i];
  }
  return out;
}
const revCache = new WeakMap();

export class SampleInstrument {
  constructor(ctx, out) {
    this.ctx = ctx;
    this.out = ctx.createGain();
    this.out.connect(out);
    this.buffer = null; this.cfg = defaultSample(); this.slices = [];
    this.voices = []; this.held = new Map(); this.sustained = new Set(); this.sustain = false;
    this.bend = 0; this.mod = 0;
  }

  /** buffer: AudioBuffer|null; cfg: project.sample. Recomputes slices. */
  set(buffer, cfg) {
    this.buffer = buffer; this.cfg = cfg;
    this.out.gain.value = cfg.vol * cfg.vol * 1.6;
    this.slices = buffer ? computeSlices(buffer, cfg.start * buffer.duration, cfg.end * buffer.duration, cfg.slices, cfg.sliceBy, cfg.grid) : [];
  }

  _src(note) {
    const c = this.cfg, b = this.buffer, ctx = this.ctx;
    if (!b) return null;
    const src = ctx.createBufferSource();
    const D = b.duration, t0 = c.start * D, t1 = c.end * D;
    if (c.mode === 'chop') {
      const sl = this.slices[note - CHOP_BASE];
      if (!sl) return null;
      src.buffer = b;
      return { src, offset: sl.start, dur: sl.end - sl.start, oneShot: true };
    }
    if (c.reverse) {
      let rb = revCache.get(b); if (!rb) { rb = reversed(b); revCache.set(b, rb); }
      src.buffer = rb;
    } else src.buffer = b;
    const off = c.reverse ? D - t1 : t0;
    src.playbackRate.value = Math.pow(2, (note - c.root) / 12);
    src.detune.value = this.bend;
    if (c.loop) { src.loop = true; src.loopStart = off; src.loopEnd = off + (t1 - t0); }
    return { src, offset: off, dur: t1 - t0, rate: src.playbackRate.value };
  }

  _voice(note, vel, t) {
    this.voices = this.voices.filter(x => x.end > t);
    while (this.voices.length >= MAX_VOICES) this._stop(this.voices.shift(), t, 0.005);
    const s = this._src(note);
    if (!s) return null;
    const c = this.cfg, g = this.ctx.createGain(), lvl = 0.3 + 0.7 * vel;
    const a = s.oneShot ? 0.002 : Math.max(0.002, c.a);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(lvl, t + a);
    if (!s.oneShot) g.gain.setTargetAtTime(lvl * c.s, t + a, Math.max(0.01, c.d) / 3);
    s.src.connect(g).connect(this.out);
    if (s.oneShot) {
      // chop slices: play the whole slice with a tiny fade-out at its end
      const len = s.dur;
      s.src.start(t, s.offset, len + 0.01);
      g.gain.setValueAtTime(lvl, t + Math.max(a, len - 0.006));
      g.gain.linearRampToValueAtTime(0, t + len);
    } else {
      s.src.start(t, s.offset);
      if (!this.cfg.loop) {
        const playEnd = t + s.dur / s.rate;
        g.gain.setValueAtTime(lvl * (c.s >= 0.999 ? 1 : c.s), Math.max(t + a, playEnd - 0.006));
        g.gain.linearRampToValueAtTime(0, playEnd);
        s.src.stop(playEnd + 0.01);
      }
    }
    const v = { note, src: s.src, g, end: s.oneShot ? t + s.dur + 0.02 : (this.cfg.loop ? Infinity : t + s.dur / s.rate + 0.02), oneShot: !!s.oneShot };
    s.src.onended = () => { const i = this.voices.indexOf(v); if (i >= 0) this.voices.splice(i, 1); g.disconnect(); };
    this.voices.push(v);
    return v;
  }

  _stop(v, t, tau) {
    const g = v.g.gain;
    if (g.cancelAndHoldAtTime) g.cancelAndHoldAtTime(t); else g.cancelScheduledValues(t);
    g.setTargetAtTime(0, t, tau);
    const end = t + tau * 6 + 0.02;
    if (end < v.end) { v.end = end; try { v.src.stop(end); } catch (e) { } }
  }

  _release(v, t) { if (v && !v.oneShot) this._stop(v, t, Math.max(0.005, this.cfg.r) / 4); }

  playNote(note, vel, t, dur) {
    if (this.cfg.mode === 'chop') this.voices.filter(x => x.note === note && x.end > t).forEach(x => this._stop(x, t, 0.004)); // retrigger chokes
    const v = this._voice(note, vel, t);
    if (v) this._release(v, t + Math.max(0.02, dur));
  }

  noteOn(note, vel = 0.8) {
    const t = this.ctx.currentTime;
    if (this.held.has(note)) this._release(this.held.get(note), t);
    if (this.cfg.mode === 'chop') this.voices.filter(x => x.note === note).forEach(x => this._stop(x, t, 0.004));
    this.sustained.delete(note);
    const v = this._voice(note, vel, t);
    if (v) this.held.set(note, v);
  }
  noteOff(note) {
    if (!this.held.has(note)) return;
    if (this.sustain) { this.sustained.add(note); return; }
    this._release(this.held.get(note), this.ctx.currentTime); this.held.delete(note);
  }
  setSustain(on) {
    this.sustain = on;
    if (on) return;
    for (const n of this.sustained) { this._release(this.held.get(n), this.ctx.currentTime); this.held.delete(n); }
    this.sustained.clear();
  }
  setBend(v) { this.bend = v * 200; for (const x of this.voices) if (!x.oneShot) x.src.detune.setTargetAtTime(this.bend, this.ctx.currentTime, 0.005); }
  setMod(v) { this.mod = v; }
  allNotesOff() { const t = this.ctx.currentTime; this.sustained.clear(); this.sustain = false; for (const v of this.held.values()) this._release(v, t); this.held.clear(); }
  panic() { const t = this.ctx.currentTime; this.held.clear(); this.sustained.clear(); [...this.voices].forEach(v => this._stop(v, t, 0.004)); }
}

// ------------------------------------------------------------------ uploaded sample storage

const DB = 'afterhours-studio', STORE = 'samples', KEEP = 8;
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    try {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    } catch (e) { rej(e); }
  });
  return dbp;
}
const tx = async (mode, fn) => {
  const d = await db();
  return new Promise((res, rej) => { const t = d.transaction(STORE, mode), s = t.objectStore(STORE), r = fn(s); t.oncomplete = () => res(r?.result); t.onerror = () => rej(t.error); });
};

/** Store an uploaded file; resolves true when it will survive a reload. Keeps the newest KEEP. */
export async function storeSample(id, blob, name) {
  try {
    await tx('readwrite', s => s.put({ blob, name, at: Date.now() }, id));
    const keys = await tx('readonly', s => s.getAllKeys()), all = await tx('readonly', s => s.getAll());
    const old = keys.map((k, i) => [k, all[i].at]).sort((a, b) => b[1] - a[1]).slice(KEEP);
    if (old.length) await tx('readwrite', s => { old.forEach(([k]) => s.delete(k)); });
    return true;
  } catch (e) { return false; }
}
export async function loadSample(id) {
  try { return (await tx('readonly', s => s.get(id)))?.blob || null; } catch (e) { return null; }
}
