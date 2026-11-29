// Studio project model: rows (drum voices), 8 patterns (A–H), a song chain and the
// synth settings. Plain JSON so it autosaves to localStorage and saves/loads as a file.

import { INSTRUMENTS, KITS, variationCount } from './drums.js';
import { PRESETS } from './synth.js';
import { defaultSample } from './sampleinst.js';
import { SCALES } from './fit.js';

export const MAX_STEPS = 64;
export const PATTERN_NAMES = 'ABCDEFGH'.split('');
const ROWS = INSTRUMENTS.length;

// key: the key the pattern's notes were written in ({pc, scale}), so they can follow key changes.
const emptyPattern = () => ({ steps: 16, drums: Array.from({ length: ROWS }, () => new Array(MAX_STEPS).fill(0)), notes: [], key: null });

/** A pattern from step strings, e.g. {kick: 'x...x...'} — '1'/'2'/'3' or 'x' (=3) set velocity. */
function patternFrom(rows) {
  const p = emptyPattern();
  INSTRUMENTS.forEach((inst, r) => {
    const s = rows[inst.id];
    if (s) for (let i = 0; i < 16; i++) { const c = s[i]; p.drums[r][i] = c === 'x' ? 3 : c >= '1' && c <= '3' ? +c : 0; }
  });
  return p;
}

export function newProject(bpm = 124) {
  const patterns = PATTERN_NAMES.map(emptyPattern);
  // A starter groove so pressing play does something musical straight away.
  patterns[0] = patternFrom({
    kick: 'x...x...x...x...', clap: '....x.......x...', chh: '2.1.2.1.2.1.2.11', ohh: '..x...x...x...x.', shaker: '1111211111112111',
  });
  // Am9 house-keys stabs on the off-beats.
  patterns[0].notes = [[3, 1.5], [6, 2], [11, 3]].flatMap(([s, l]) => [57, 60, 64, 67, 71].map(n => ({ s, l, n, v: 0.75 })));
  patterns[0].key = { pc: 9, scale: 'minor' };
  patterns[1] = patternFrom({
    kick: 'x...x...x...x...', clap: '....x.......x...', chh: '2121212121212121', ohh: '..x...x...x...x.', perc: '...1..2....1.2..', rim: '..1.....1..1....',
  });
  return {
    version: 1, name: 'Untitled beat', bpm, swing: 0, kit: 0,
    rows: INSTRUMENTS.map((_, i) => ({ variation: KITS[0].v[i], vol: 0.8, pan: 0, mute: false, solo: false, tune: 0, decay: 0, tone: 0 })),
    patterns, current: 0,
    song: [{ p: 0, n: 2 }, { p: 1, n: 2 }], songMode: false,
    synth: { preset: PRESETS[0].name, vol: 0.75, cutoff: 0, attack: 0, release: 0, reverb: null, chorus: null, octave: 0 },
    master: 0.85, syncDj: false,
    inst: 'synth', sample: defaultSample(),
    fit: defaultFit(),
  };
}

export const defaultFit = () => ({
  backing: { kind: 'beat' }, backingLevel: 0.75,      // backing: {kind:'beat'} | {kind:'groove', i} | {kind:'track', trackId, bar, bars}
  key: { pc: 9, scale: 'minor' }, keyAuto: true,      // keyAuto: follow the backing's key
  scaleLock: false, chord: 0,                          // chord: 0 off, 3 triad, 4 seventh
  arp: { on: false, mode: 'up', rate: 1, oct: 1, gate: 0.6, latch: false }, // rate in 16ths (4 = 1/4 … 0.5 = 1/32)
  quant: 1, qStrength: 1,                              // record quantize grid in 16ths (0 = off)
  followKey: false,                                    // re-pitch recorded parts when the key changes
});

/** Validate/repair a loaded project (old saves, hand-edited files). Throws on garbage. */
export function normalizeProject(raw, fallbackBpm) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.patterns)) throw new Error('Not an Afterhours Studio project');
  const p = newProject(fallbackBpm);
  const num = (v, a, b, d) => (Number.isFinite(+v) ? Math.min(b, Math.max(a, +v)) : d);
  p.name = typeof raw.name === 'string' ? raw.name.slice(0, 80) : p.name;
  p.bpm = num(raw.bpm, 60, 200, p.bpm);
  p.swing = num(raw.swing, 0, 0.75, 0);
  p.kit = num(raw.kit, 0, KITS.length - 1, 0) | 0;
  if (Array.isArray(raw.rows)) p.rows = p.rows.map((d, i) => {
    const r = raw.rows[i] || {};
    return {
      variation: (num(r.variation, 0, variationCount(i) - 1, d.variation) | 0), vol: num(r.vol, 0, 1, d.vol), pan: num(r.pan, -1, 1, 0),
      mute: !!r.mute, solo: !!r.solo, tune: num(r.tune, -12, 12, 0), decay: num(r.decay, -1, 1, 0), tone: num(r.tone, -1, 1, 0),
    };
  });
  p.patterns = PATTERN_NAMES.map((_, i) => {
    const r = raw.patterns[i];
    const e = emptyPattern();
    if (!r) return e;
    e.steps = [16, 32, 64].includes(r.steps) ? r.steps : 16;
    if (Array.isArray(r.drums)) e.drums = e.drums.map((row, ri) => row.map((_, s) => num(r.drums[ri]?.[s], 0, 3, 0) | 0));
    if (r.key && SCALES[r.key.scale] && Number.isInteger(r.key.pc)) e.key = { pc: r.key.pc % 12, scale: r.key.scale };
    if (Array.isArray(r.notes)) e.notes = r.notes.filter(n => n && Number.isFinite(n.s) && Number.isFinite(n.n))
      .slice(0, 2000).map(n => ({ s: num(n.s, 0, MAX_STEPS, 0), l: num(n.l, 0.05, MAX_STEPS, 1), n: num(n.n, 0, 127, 60) | 0, v: num(n.v, 0.05, 1, 0.8) }));
    return e;
  });
  p.current = num(raw.current, 0, 7, 0) | 0;
  if (Array.isArray(raw.song) && raw.song.length) p.song = raw.song.slice(0, 64).map(e => ({ p: num(e?.p, 0, 7, 0) | 0, n: num(e?.n, 1, 16, 1) | 0 }));
  p.songMode = !!raw.songMode;
  if (raw.synth && typeof raw.synth === 'object') {
    const s = raw.synth;
    p.synth = {
      preset: PRESETS.some(x => x.name === s.preset) ? s.preset : p.synth.preset, vol: num(s.vol, 0, 1, 0.75),
      cutoff: num(s.cutoff, -1, 1, 0), attack: num(s.attack, -1, 1, 0), release: num(s.release, -1, 1, 0),
      reverb: s.reverb == null ? null : num(s.reverb, 0, 1, 0), chorus: s.chorus == null ? null : num(s.chorus, 0, 1, 0),
      octave: num(s.octave, -3, 3, 0) | 0,
    };
  }
  p.master = num(raw.master, 0, 1, 0.85);
  p.syncDj = !!raw.syncDj;
  p.inst = raw.inst === 'sample' ? 'sample' : 'synth';
  if (raw.sample && typeof raw.sample === 'object') {
    const s = raw.sample, d = p.sample;
    const ref = s.ref && typeof s.ref === 'object' && ['blob', 'track'].includes(s.ref.kind) ? {
      kind: s.ref.kind, id: String(s.ref.id || ''), trackId: String(s.ref.trackId || ''), start: num(s.ref.start, 0, 1e5, 0), dur: s.ref.dur == null ? null : num(s.ref.dur, 0.01, 1e4, 1),
    } : null;
    p.sample = {
      ref, name: typeof s.name === 'string' ? s.name.slice(0, 80) : '', mode: s.mode === 'chop' ? 'chop' : 'pitched', root: num(s.root, 0, 127, 48) | 0,
      start: num(s.start, 0, 1, 0), end: num(s.end, 0, 1, 1), loop: !!s.loop, reverse: !!s.reverse,
      a: num(s.a, 0.001, 4, d.a), d: num(s.d, 0.01, 4, d.d), s: num(s.s, 0, 1, d.s), r: num(s.r, 0.005, 6, d.r), vol: num(s.vol, 0, 1, d.vol),
      slices: [8, 16, 32].includes(s.slices) ? s.slices : 16, sliceBy: s.sliceBy === 'transient' ? 'transient' : 'grid',
      grid: s.grid && Number.isFinite(s.grid.bpm) ? { bpm: num(s.grid.bpm, 40, 250, 120), offset: num(s.grid.offset, -100, 1e5, 0) } : null,
    };
    if (p.sample.end - p.sample.start < 0.001) { p.sample.start = 0; p.sample.end = 1; }
  }
  if (raw.fit && typeof raw.fit === 'object') {
    const f = raw.fit, d = p.fit, b = f.backing || {};
    p.fit = {
      backing: b.kind === 'groove' ? { kind: 'groove', i: num(b.i, 0, 63, 0) | 0 } : b.kind === 'track' && b.trackId ? { kind: 'track', trackId: String(b.trackId), bar: num(b.bar, 1, 999, 1) | 0, bars: [1, 2, 4, 8, 16].includes(b.bars) ? b.bars : 8 } : { kind: 'beat' },
      backingLevel: num(f.backingLevel, 0, 1, d.backingLevel),
      key: f.key && SCALES[f.key.scale] ? { pc: num(f.key.pc, 0, 11, 9) | 0, scale: f.key.scale } : d.key, keyAuto: f.keyAuto !== false,
      scaleLock: !!f.scaleLock, chord: [0, 3, 4].includes(f.chord) ? f.chord : 0,
      arp: {
        on: !!f.arp?.on, mode: ['up', 'down', 'updown', 'random', 'played'].includes(f.arp?.mode) ? f.arp.mode : 'up',
        rate: [4, 2, 1, 0.5].includes(f.arp?.rate) ? f.arp.rate : 1, oct: num(f.arp?.oct, 1, 3, 1) | 0, gate: num(f.arp?.gate, 0.05, 1, 0.6), latch: !!f.arp?.latch,
      },
      quant: [0, 2, 1, 0.5].includes(f.quant) ? f.quant : 1, qStrength: num(f.qStrength, 0, 1, 1), followKey: !!f.followKey,
    };
  }
  return p;
}

/** Apply a kit: every row jumps to the kit's variation and its tweaks reset. */
export function applyKit(project, k) {
  project.kit = k;
  project.rows.forEach((r, i) => { r.variation = KITS[k].v[i]; r.tune = 0; r.decay = 0; r.tone = 0; });
}

/** Total steps of the song chain. */
export const songSteps = p => p.song.reduce((a, e) => a + p.patterns[e.p].steps * e.n, 0);

/**
 * "Tasteful" random pattern: genre-aware probabilities per row, kick keeps a
 * four-on-the-floor or broken anchor, accents land on strong steps.
 */
export function randomize(pattern, rng = Math.random) {
  const P = {
    kick: [0.95, 0, 0.05, 0.08, 0.95, 0, 0.1, 0.12, 0.95, 0, 0.05, 0.15, 0.95, 0, 0.12, 0.2],
    snare: [0, 0, 0, 0, 0.15, 0, 0, 0.08, 0, 0, 0, 0.05, 0.15, 0, 0.1, 0.12],
    clap: [0, 0, 0, 0, 0.9, 0, 0, 0, 0, 0, 0, 0, 0.9, 0, 0, 0.1],
    chh: [0.5, 0.4, 0.8, 0.4, 0.5, 0.4, 0.8, 0.4, 0.5, 0.4, 0.8, 0.4, 0.5, 0.4, 0.8, 0.5],
    ohh: [0, 0, 0.85, 0, 0, 0, 0.85, 0, 0, 0, 0.85, 0, 0, 0, 0.85, 0.05],
    perc: [0.05, 0.1, 0.05, 0.25, 0.05, 0.1, 0.05, 0.3, 0.05, 0.15, 0.25, 0.1, 0.05, 0.2, 0.1, 0.25],
    rim: [0, 0.1, 0, 0.2, 0, 0, 0.15, 0, 0, 0.2, 0, 0.15, 0, 0, 0.1, 0.1],
    tom: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.08, 0.1, 0.12],
    shaker: [0.6, 0.5, 0.6, 0.5, 0.6, 0.5, 0.6, 0.5, 0.6, 0.5, 0.6, 0.5, 0.6, 0.5, 0.6, 0.5],
    crash: [0.15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
  const density = 0.6 + rng() * 0.6;
  INSTRUMENTS.forEach((inst, r) => {
    const row = pattern.drums[r];
    for (let s = 0; s < pattern.steps; s++) {
      const prob = P[inst.id][s % 16] * (inst.id === 'kick' || inst.id === 'clap' ? 1 : density);
      row[s] = rng() < prob ? (s % 4 === 0 ? 3 : s % 2 === 0 ? 2 + (rng() < 0.4) : 1 + (rng() < 0.5)) : 0;
    }
    for (let s = pattern.steps; s < MAX_STEPS; s++) row[s] = 0;
  });
}

export const clonePattern = p => JSON.parse(JSON.stringify(p));
