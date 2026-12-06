// Track generator: free, original, full-length, DJ-ready tracks made with the
// Studio's own drum and synth engines (drums.js, synth.js, grooves.js, fit.js).
//
// generateTracks({genre, bpm, key, minutes, count, seed}, onProgress, signal)
//   -> [{blob (WAV), title, artist, genre, bpm, key (Camelot), duration}]
//
// Every track is planned as one global, seeded event list (drum hits, notes, riser
// segments, filter/pump automation) on an exact sample grid, then rendered in
// 16-bar chunks through OfflineAudioContexts (a few in parallel). Each chunk
// renders with a tail and is overlap-added at its exact sample offset, so the
// stitched result equals one long render. The mix is then mastered in JS:
// BS.1770 loudness to about -10 LUFS and a look-ahead limiter with a -1 dBTP ceiling.
//
// Arrangement (bars): intro (drums only, kick from bar 1) | build (riser) | main |
// breakdown (16) | drop | outro (drums-led). Long tracks get 32-bar intro/outro;
// short ones (< 112 bars) 16. Every 8-bar phrase changes hats/perc layers, fills
// and filter movement.

import { prepareDrum, KITS, VARIATIONS } from './drums.js';
import { Synth, PRESETS, presetIndex } from './synth.js';
import { GROOVES } from './grooves.js';
import { SCALES, snap, chordFor } from './fit.js';
import { audioBufferToWav } from '../core/util.js';

const SR = 44100;
const ARTIST = 'Afterhours Generator';
const R = { kick: 0, snare: 1, clap: 2, chh: 3, ohh: 4, perc: 5, rim: 6, tom: 7, shaker: 8, crash: 9 };

// ------------------------------------------------------------------ genres

const g = name => GROOVES.find(x => x.name === name);
const FOUR = 'x...x...x...x...';
const HATS44 = ['..x...x...x...x.', '2121212121212121', '2.1.2.1.2.1.2.12', '..2...2...2.2.2.', '1.2.1.2.1.2.1.2.'];

function fromGroove(id, label, name, extra = {}) {
  const G = g(name);
  return {
    id, label, bpm: G.bpm, kit: G.kit, swing: G.swing, steps: G.steps || 16,
    drums: G.drums, bassR: G.bass, chordR: G.chords.map(([s, l]) => [s, l]).filter((c, i, a) => a.findIndex(d => d[0] === c[0]) === i),
    bass: G.bassPreset, chord: G.chordPreset, ...extra,
  };
}

const DEF = [
  fromGroove('house', 'House', 'House', { pump: 0.55, lead: 'Pluck', pad: 'Strings', leadStyle: 'motif', hats: HATS44 }),
  fromGroove('deep-house', 'Deep House', 'Deep House', { pump: 0.5, lead: 'Keys', pad: 'Warm Pad', leadStyle: 'motif', hats: ['..2...2...2...2...2...2...2...22', '2.1.2.1.2.1.2.1.2.1.2.1.2.1.2.12'] }),
  fromGroove('tech-house', 'Tech House', 'Tech House', { pump: 0.45, lead: 'Pluck', pad: 'Warm Pad', leadStyle: 'arp', hats: HATS44 }),
  fromGroove('techno', 'Techno', 'Techno', { progs: [[0, 0, 0, 3], [0, 0, 5, 0], [0, 0, 0, 6]], pump: 0.4, lead: 'Acid 303', pad: 'Warm Pad', leadStyle: 'arp', chord: 'Pluck', hats: ['..x...x...x...x.', '2121212121212121', 'x.x.x.x.x.x.x.x.'] }),
  {
    id: 'progressive', label: 'Progressive', bpm: 126, kit: 0, swing: 0, steps: 16, pump: 0.6,
    drums: { kick: FOUR, clap: '....x.......x...', chh: '..x...x...x...x.', ohh: '..2...2...2...2.', shaker: '2121212121212121', rim: '.......1.......1' },
    bassR: [[2, 1, 0], [3, 1, 0], [6, 1, 0], [7, 1, 0], [10, 1, 0], [11, 1, 0], [14, 1, 0], [15, 1, 0]],
    chordR: [[0, 8], [8, 8]], bass: 'House Bass', chord: 'Strings', lead: 'Pluck', pad: 'Warm Pad', leadStyle: 'arp', hats: HATS44,
  },
  {
    id: 'future-house', label: 'Future House', bpm: 126, kit: 1, swing: 0.05, steps: 16, pump: 0.6,
    drums: { kick: FOUR, clap: '....x.......x...', chh: '..x...x...x...x.', ohh: '..2...2...2...2.', shaker: '1.1.1.1.1.1.1.11', perc: '.......1......1.' },
    bassR: [[0, 1, 0], [2, 1, 12], [3, 1, 0], [6, 1, 12], [7, 1, 0], [10, 1, 12], [11, 1, 7], [14, 1, 12]],
    chordR: [[3, 1], [6, 1], [11, 1]], bass: 'Reese Bass', chord: 'Chord Stab', lead: 'Lead', pad: 'Warm Pad', leadStyle: 'motif', hats: HATS44,
  },
  {
    id: 'big-room', label: 'Big Room', bpm: 128, kit: 3, swing: 0, steps: 16, pump: 0.65,
    drums: { kick: FOUR, clap: '....x.......x...', chh: '..x...x...x...x.', ohh: '..3...3...3...3.', shaker: '2121212121212121', crash: '' },
    bassR: [[2, 1, 0], [6, 1, 0], [10, 1, 0], [14, 1, 0]],
    chordR: [[0, 4], [4, 4], [8, 4], [12, 4]], bass: 'House Bass', chord: 'Supersaw', lead: 'Supersaw', pad: 'Strings', leadStyle: 'motif', hats: HATS44,
  },
  fromGroove('afro-house', 'Afro House', 'Afro House', { pump: 0.4, lead: 'Bell', pad: 'Warm Pad', leadStyle: 'motif', hats: ['..2...2...2...2.', '2.1.2.1.2.1.2.1.'] }),
  fromGroove('uk-garage', 'UK Garage', 'UK Garage', { pump: 0.35, lead: 'Pluck', pad: 'Strings', leadStyle: 'motif', hats: ['..2...2...2...2.', '.1.1.1.1.1.1.1.1', '2.2.2.2.2.2.2.22'] }),
  fromGroove('drum-and-bass', 'Drum & Bass', 'Drum & Bass', { pump: 0, lead: 'Pluck', pad: 'Warm Pad', leadStyle: 'arp', hats: ['2.2.2.2.2.2.2.2.2.2.2.2.2.2.2.2.', '2121212121212121212121212121212.'] }),
  fromGroove('trap', 'Trap', 'Trap', { pump: 0, lead: 'Bell', pad: 'Warm Pad', leadStyle: 'motif', hats: ['2.2.2.2.2.2.2121212.2.2.2.2.2111', '2.2.2.2.2.2.2.2.2.2.2.2.2.2.2.2.', '2.2.2.2.212121212.2.2.2.2.2.2.2.'] }),
  fromGroove('lo-fi', 'Lo-fi', 'Lo-fi', { pump: 0, lead: 'Keys', pad: 'Warm Pad', leadStyle: 'motif', chord: 'Grand Piano', hats: ['2.1.2.1.2.1.2.1.', '2...2...2...2.1.'] }),
];

/** Genre ids, labels and default tempos. */
export const GENRES = DEF.map(d => ({ id: d.id, label: d.label, bpm: d.bpm }));

// ------------------------------------------------------------------ helpers

function rng(seed) {
  let a = (seed >>> 0) || 0x9e3779b9;
  const f = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  f.int = n => Math.floor(f() * n);
  f.pick = arr => arr[Math.floor(f() * arr.length)];
  f.chance = p => f() < p;
  return f;
}
const hashStr = s => { let x = 2166136261; for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 16777619) >>> 0; } return x; };
const parseRow = s => [...(s || '')].map(c => (c === 'x' ? 3 : c >= '1' && c <= '3' ? +c : 0));
const VEL = [0, 0.42, 0.7, 1];
const abortErr = () => new DOMException('Generation cancelled', 'AbortError');

/** Camelot ("8A") -> {pc, scale}; index form = pc + 12 for minor. */
export function camelotToKey(c) {
  const m = /^\s*(\d{1,2})\s*([AaBb])\s*$/.exec(String(c || ''));
  if (!m || +m[1] < 1 || +m[1] > 12) return null;
  const major = (((+m[1] - 8) * 7) % 12 + 12) % 12;
  const minor = m[2].toUpperCase() === 'A';
  return { pc: minor ? (major + 9) % 12 : major, scale: minor ? 'minor' : 'major', camelot: `${+m[1]}${minor ? 'A' : 'B'}` };
}

const ADJ = ['Velvet', 'Neon', 'Hollow', 'Amber', 'Silent', 'Midnight', 'Copper', 'Glass', 'Lunar', 'Static', 'Liquid', 'Cobalt', 'Distant', 'Golden', 'Faded', 'Electric', 'Paper', 'Crimson', 'Hidden', 'Silver', 'Quiet', 'Restless', 'Violet', 'Frozen', 'Burning', 'Indigo', 'Analog', 'Phantom', 'Solar', 'Drifting', 'Wired', 'Saffron', 'Low', 'Tidal', 'Ivory', 'Magnetic', 'Slow', 'Opal', 'Iron', 'Hazy'];
const NOUN = ['Harbour', 'Circuit', 'Orchard', 'Signal', 'Lantern', 'Meridian', 'Canyon', 'Atrium', 'Reservoir', 'Monolith', 'Tramline', 'Lagoon', 'Prism', 'Archive', 'Satellite', 'Terrace', 'Compass', 'Undertow', 'Foundry', 'Pavilion', 'Glacier', 'Corridor', 'Quarry', 'Halcyon', 'Mirage', 'Basilica', 'Rooftop', 'Ember', 'Cascade', 'Parallax', 'Ferry', 'Spire', 'Outpost', 'Driftwood', 'Vapour', 'Kiln', 'Aqueduct', 'Nocturne', 'Beacon', 'Tundra'];
const title = r => `${r.pick(ADJ)} ${r.pick(NOUN)}`;

// ------------------------------------------------------------------ arrangement

function sections(totalBars) {
  const big = totalBars >= 112;
  const I = big ? 32 : 16, O = I, B = totalBars >= 96 ? 16 : 8, build = 8;
  const rest = totalBars - I - O - B - build;
  const main = Math.max(8, Math.floor(rest / 16) * 8), drop = rest - main;
  const list = [['intro', I], ['build', build], ['main', main], ['breakdown', B], ['drop', drop], ['outro', O]];
  let bar = 0;
  return list.map(([type, bars]) => { const s = { type, start: bar, bars }; bar += bars; return s; });
}

const PROG_MINOR = [[0, 0, 5, 6], [0, 3, 0, 4], [0, 5, 0, 4], [0, 6, 0, 5], [0, 0, 3, 4], [0, 3, 0, 6]];
const PROG_MAJOR = [[0, 3, 4, 0], [0, 5, 3, 4], [0, 4, 5, 3], [0, 3, 0, 4], [0, 1, 3, 4]];

/**
 * Build the whole track as events in seconds. Returns {events, autom, len, ...}.
 * Events: {k:'d', t, r, v} drum | {k:'n', t, i, n, v, d} note (i = bass|chord|lead|pad) | {k:'rise', t, d, a0, a1, f0, f1} | {k:'boom', t}
 */
function plan(G, opts, r) {
  const bpm = opts.bpm, sd = 60 / bpm / 4, barSec = 16 * sd;
  const totalBars = Math.max(64, Math.round(opts.minutes * bpm / 4 / 8) * 8);
  const secs = sections(totalBars);
  const key = opts.keyObj, sc = SCALES[key.scale];
  const prog = r.pick(G.progs && key.scale === 'minor' ? G.progs : key.scale === 'minor' ? PROG_MINOR : PROG_MAJOR);
  const chordBars = G.id === 'deep-house' || G.id === 'lo-fi' || G.id === 'drum-and-bass' ? 2 : 1;
  const bassBase = (key.pc >= 8 ? 36 : 48) + key.pc;      // bass presets play an octave down (r: 0.5)
  const chordBase = 60 + key.pc - (key.pc >= 7 ? 12 : 0);
  const tonicPedal = 48 + key.pc - (key.pc >= 7 ? 12 : 0);   // pads hold the tonic underneath every chord (pedal point)
  const chordAt = bar => {
    const deg = prog[Math.floor(bar / chordBars) % prog.length];
    const rootRel = sc[deg % sc.length];
    const tri = chordFor(chordBase + rootRel, key, 3);
    // voice-lead into 55..71
    const v = tri.map(n => { while (n > 71) n -= 12; while (n < 55) n += 12; return n; }).sort((a, b) => a - b);
    return { deg, bassRoot: bassBase + rootRel - (rootRel >= 7 ? 12 : 0), notes: v, top: tri.map(n => n + 12) };
  };
  const steps = G.steps;
  const base = {};
  for (const id in R) base[id] = parseRow(G.drums[id]);
  const hatAlts = (G.hats || [G.drums.chh || '']).map(parseRow);
  const swingT = s => ((s & 1) ? G.swing * sd * 0.66 : 0);
  const ev = [];
  const drum = (bar, s, row, v) => { if (v > 0) ev.push({ k: 'd', t: bar * barSec + s * sd + swingT(s), r: row, v }); };
  const note = (bar, s, inst, n, v, l) => ev.push({ k: 'n', t: bar * barSec + s * sd + swingT(Math.round(s)), i: inst, n, v, d: l * sd * 0.95 });
  const rowAt = (row, bar, s) => (row.length ? row[(bar * 16 + s) % Math.max(steps, row.length)] || 0 : 0);

  // Lead motif: seeded 16-step rhythm over chord tones / scale.
  const motif = [];
  { const density = G.leadStyle === 'motif' ? 0.42 : 1;
    for (let s = 0; s < 16; s++) if (s === 0 || r.chance(density)) motif.push({ s, deg: r.int(5), l: 1 + (r.chance(0.3) ? 1 : 0) }); }
  const motifB = motif.map(m => ({ ...m, deg: r.chance(0.35) ? r.int(5) : m.deg }));
  const leadNote = (ch, deg, octUp) => { const pool = [...ch.top, ch.top[0] + 12, ch.top[1] + 12]; let n = snap(pool[deg % pool.length] + (octUp ? 12 : 0), key); while (n > 84) n -= 12; return n; };

  // Filter automation points [time, value]: chord LPF, bass HPF.
  const chordCut = [], bassHp = [];
  const kickTimes = [];

  for (const S of secs) {
    const phrases = S.bars / 8;
    for (let b = 0; b < S.bars; b++) {
      const bar = S.start + b, p = Math.floor(b / 8), inPh = b % 8;
      const ph = r; // seeded per bar order
      const lastBar = inPh === 7, phraseStart = inPh === 0;
      if (phraseStart) S['v' + p] = { hat: ph.int(hatAlts.length), perc: ph.chance(0.6), shaker: ph.chance(0.7), rim: ph.chance(0.5), fill: ph.pick(['snare', 'tom', 'hat', 'kickdrop', 'clap']), motifB: ph.chance(0.5), leadOct: ph.chance(0.3) };
      const V = S['v' + p];
      const ch = chordAt(bar);
      const level = S.type === 'intro' ? (p + 1) / phrases : S.type === 'outro' ? 1 - p / phrases : 1;
      const full = S.type === 'main' || S.type === 'drop';
      // --- which layers
      const L = {
        kick: S.type !== 'breakdown' || (b >= S.bars - 8 && b < S.bars - 4 && G.pump > 0 ? false : false),
        clap: (S.type === 'intro' ? level > 0.3 : S.type === 'outro' ? level > 0.3 : S.type !== 'breakdown'),
        hat: S.type === 'intro' ? true : S.type === 'outro' ? level > 0.2 : S.type !== 'breakdown' || b >= S.bars - 4,
        ohh: (S.type === 'intro' ? level > 0.55 : S.type === 'outro' ? level > 0.5 : full || S.type === 'build'),
        shaker: (S.type === 'intro' ? level > 0.55 : S.type === 'outro' ? level > 0.6 : full) && V.shaker,
        perc: (S.type === 'intro' ? level > 0.8 : S.type === 'outro' ? level > 0.7 : full) && V.perc,
        rim: (S.type === 'intro' ? level > 0.8 : full) && V.rim,
        bass: S.type === 'build' ? true : full || (S.type === 'outro' && p === 0),
        chords: S.type === 'build' ? b >= 4 : full || S.type === 'breakdown',
        lead: S.type === 'drop' || (S.type === 'breakdown' && b >= S.bars / 2) || (S.type === 'main' && p >= 1 && p === Math.floor(S.bars / 8) - 1),
        pad: S.type === 'breakdown' || (S.type === 'drop' && p === 0) || (S.type === 'intro' && p === phrases - 1 && phrases > 2),
      };
      if (S.type === 'build' || S.type === 'breakdown') if (lastBar) L.kick = false;  // the classic gap before the drop
      const fillBar = lastBar && S.type !== 'breakdown' && !(S.type === 'outro' && p === phrases - 1);
      for (let s = 0; s < 16; s++) {
        const fillZone = fillBar && s >= 12;
        if (L.kick && !(fillZone && V.fill === 'kickdrop' && s >= 12)) { const v = rowAt(base.kick, bar, s); if (v) { drum(bar, s, R.kick, VEL[v]); if (G.pump) kickTimes.push(bar * barSec + s * sd); } }
        if (L.clap) { drum(bar, s, R.clap, VEL[rowAt(base.clap, bar, s)] * 0.95); drum(bar, s, R.snare, VEL[rowAt(base.snare, bar, s)] * 0.9); }
        if (L.hat) drum(bar, s, R.chh, VEL[rowAt(hatAlts[V.hat], bar, s)] * (S.type === 'intro' && level < 0.3 ? 0.7 : 0.85));
        if (L.ohh) drum(bar, s, R.ohh, VEL[rowAt(base.ohh, bar, s)] * 0.75);
        if (L.shaker) drum(bar, s, R.shaker, VEL[rowAt(base.shaker, bar, s)] * 0.7);
        if (L.perc) drum(bar, s, R.perc, VEL[rowAt(base.perc, bar, s)] * 0.8);
        if (L.rim) drum(bar, s, R.rim, VEL[rowAt(base.rim, bar, s)] * 0.75);
        if (full && base.tom.length) drum(bar, s, R.tom, VEL[rowAt(base.tom, bar, s)] * 0.6);
        if (fillZone) {
          if (V.fill === 'snare') drum(bar, s, R.snare, 0.4 + (s - 12) * 0.15);
          else if (V.fill === 'tom') drum(bar, s, R.tom, [0.8, 0.6, 0.85, 0.7][s - 12]);
          else if (V.fill === 'hat') drum(bar, s, R.ohh, s % 2 ? 0.6 : 0.4);
          else if (V.fill === 'clap' && s % 2 === 0) drum(bar, s, R.clap, 0.6);
        }
      }
      // crash on phrase starts of full sections / outro start
      if (phraseStart && (full || (S.type === 'outro' && p === 0) || (S.type === 'build' && b === 0))) drum(bar, 0, R.crash, b === 0 ? 0.9 : 0.6);
      if (S.type === 'drop' && b === 0) ev.push({ k: 'boom', t: bar * barSec, n: bassBase - 12 });
      // snare roll + riser on the last 8 bars of build and breakdown
      if ((S.type === 'build' || S.type === 'breakdown') && b >= S.bars - 8) {
        const k = b - (S.bars - 8);
        ev.push({ k: 'rise', t: bar * barSec, d: barSec, a0: (k / 8) ** 2, a1: ((k + 1) / 8) ** 2, f0: 300 * Math.pow(30, k / 8), f1: 300 * Math.pow(30, (k + 1) / 8) });
        if (k >= 4 && !lastBar) {
          const div = k >= 6 ? 1 : k >= 5 ? 2 : 4;
          for (let s = 0; s < 16; s += div) drum(bar, s, G.drums.snare ? R.snare : R.clap, 0.25 + 0.6 * ((k - 4) * 16 + s) / 48);
        }
        if (lastBar) for (let s = 0; s < 8; s++) drum(bar, s, G.drums.snare ? R.snare : R.clap, 0.85);
      }
      // --- bass
      if (L.bass && !(lastBar && (S.type === 'build'))) {
        for (const [s, l, off] of G.bassR) {
          if (s >= 16 && steps === 16) continue;
          const bs = steps === 32 ? s - (bar % 2) * 16 : s; if (bs < 0 || bs >= 16) continue;
          const o = off === 12 || off === 7 || off === 0 || off === 19 ? off : (r.chance(0.5) ? 0 : off);
          note(bar, bs, 'bass', snap(ch.bassRoot + o, key), 0.85, l);
        }
      }
      // --- chords
      if (L.chords) {
        if (S.type === 'breakdown' && b < S.bars - 8) {
          if (inPh % chordBars === 0) for (const n of [...ch.notes, tonicPedal]) note(bar, 0, 'pad2', n, 0.6, 16 * chordBars);
        } else for (const [s, l] of G.chordR) {
          const cs = steps === 32 ? s - (bar % 2) * 16 : s; if (cs < 0 || cs >= 16) continue;
          for (const n of ch.notes) note(bar, cs, 'chord', n, 0.7, l);
        }
      }
      // --- pad
      if (L.pad && inPh % chordBars === 0) for (const n of [...ch.notes.map(n => n - 12 * (n > 64 ? 1 : 0)), tonicPedal]) note(bar, 0, 'pad', n, 0.55, 16 * chordBars);
      // --- lead
      if (L.lead) {
        if (G.leadStyle === 'arp') {
          const pool = [...ch.notes, ch.notes[0] + 12, ch.notes[1] + 12];
          for (let s = 0; s < 16; s++) if (s % (V.motifB ? 1 : 2) === 0 || r.chance(0.2)) note(bar, s, 'lead', snap(pool[(s + inPh) % pool.length], key), s % 4 === 0 ? 0.85 : 0.6, 0.7);
        } else for (const m of (V.motifB && inPh % 2 ? motifB : motif)) note(bar, m.s, 'lead', leadNote(ch, m.deg, V.leadOct), 0.75, m.l);
      }
      // --- automation (bar resolution, linear ramps)
      const t0 = bar * barSec;
      let cut;
      if (S.type === 'build') cut = 400 * Math.pow(12, (b + 1) / S.bars);
      else if (S.type === 'breakdown') cut = b < S.bars - 8 ? 1400 : 700 * Math.pow(7, (b - S.bars + 9) / 8);
      else if (S.type === 'main') cut = 1800 + 3000 * ((p % 2 ? 8 - inPh : inPh) / 8);
      else cut = 9000;
      chordCut.push([t0 + barSec, Math.min(14000, cut)]);
      bassHp.push([t0 + barSec, S.type === 'build' ? 20 + 140 * (b / S.bars) : S.type === 'outro' ? 20 + 100 * (b / 8) : 20]);
    }
  }
  ev.sort((a, b) => a.t - b.t);
  const len = Math.round(totalBars * barSec * SR);
  return { ev, secs, totalBars, barSec, len, chordCut, bassHp, kickTimes, pump: G.pump || 0, beat: 4 * sd };
}

// ------------------------------------------------------------------ rendering
// Every distinct note/chord (preset, pitches, length, velocity) is rendered once through the
// Studio Synth in a small OfflineAudioContext (reverb and chorus included), like drums.js does
// for hits. The track is then mixed in JS at exact sample positions: fast and sample-exact.

const PRESET = name => { const p = PRESETS[presetIndex(name)]; const { chord, ...rest } = p; return rest; };

async function renderNote(preset, notes, vel, dur, params) {
  const p = PRESET(preset);
  const len = Math.round(SR * (dur + p.amp.r * 1.6 + 0.12));
  const ctx = new OfflineAudioContext(2, len, SR);
  const s = new Synth(ctx, ctx.destination);
  s.setPreset(p);
  s.setParams({ cutoff: 0, attack: 0, release: 0, reverb: null, chorus: null, octave: 0, ...params, reverb: 0 }); // reverb: one shared send per track
  for (const n of notes) s.playNote(n, vel, 0.0, dur);
  const b = await ctx.startRendering();
  const L = b.getChannelData(0), Rr = b.getChannelData(1);
  let end = L.length; while (end > 1 && Math.abs(L[end - 1]) < 1e-4 && Math.abs(Rr[end - 1]) < 1e-4) end--;
  return [L.slice(0, end), Rr.slice(0, end)];
}

const INST = {
  bass: (G) => [G.bass, { reverb: 0 }, 1.0],
  chord: (G) => [G.chord, {}, 0.8],
  lead: (G) => [G.lead, {}, 0.55],
  pad: (G) => [G.pad, { reverb: 0.5 }, 0.6],
  pad2: (G) => [G.pad, { reverb: 0.5 }, 0.65],
};
const BUS = { bass: 'bass', chord: 'chord', pad2: 'chord', lead: 'music', pad: 'music' };
const ROW_GAIN = [1.15, 0.75, 0.8, 0.55, 0.55, 0.6, 0.55, 0.7, 0.5, 0.45];
const ROW_PAN = [0, 0, 0, 0.2, -0.15, -0.3, 0.3, 0.1, -0.25, 0];

/** Group simultaneous notes of an instrument into one render job (a chord renders as one buffer). */
function noteJobs(P, G) {
  const groups = new Map();
  for (const e of P.ev) if (e.k === 'n') {
    const gk = `${e.i}|${Math.round(e.t * SR)}`;
    let x = groups.get(gk); if (!x) { x = { i: e.i, t: e.t, notes: [], v: e.v, d: e.d }; groups.set(gk, x); }
    x.notes.push(e.n);
  }
  const jobs = new Map(), hits = [];
  for (const x of groups.values()) {
    const key = `${x.i}|${x.notes.sort((a, b) => a - b).join(',')}|${x.v.toFixed(2)}|${x.d.toFixed(3)}`;
    if (!jobs.has(key)) { const [preset, params, gain] = INST[x.i](G); const send = params.reverb ?? PRESET(preset).reverb ?? 0; jobs.set(key, { preset, params, gain, send, notes: x.notes, v: x.v, d: x.d, buf: null }); }
    hits.push({ t: x.t, bus: BUS[x.i], key });
  }
  return { jobs, hits };
}

function addAt(dst, src, at, gain) {
  const n = Math.min(src.length, dst.length - at);
  for (let i = Math.max(0, -at); i < n; i++) dst[at + i] += src[i] * gain;
}

/** Piecewise-linear automation lookup over [[t, v]...] (sorted). */
function curve(pts, def) {
  let j = 0;
  return t => {
    while (j < pts.length && pts[j][0] <= t) j++;
    if (j === 0) return pts.length ? pts[0][1] : def;
    if (j >= pts.length) return pts[pts.length - 1][1];
    const [ta, va] = pts[j - 1], [tb, vb] = pts[j];
    return va + (vb - va) * (t - ta) / (tb - ta);
  };
}

/** RBJ biquad (lowpass/highpass) with coefficients re-computed every 64 samples from freqAt(t). In place. */
function sweepFilter(chs, type, freqAt, q) {
  for (const x of chs) {
    const f = curve(freqAt.pts, freqAt.def);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0, b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
    for (let i = 0; i < x.length; i++) {
      if ((i & 63) === 0) {
        const fr = Math.min(SR * 0.45, Math.max(10, f(i / SR))), w = 2 * Math.PI * fr / SR, c = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al;
        if (type === 'lp') { b0 = (1 - c) / 2 / a0; b1 = (1 - c) / a0; b2 = b0; } else { b0 = (1 + c) / 2 / a0; b1 = -(1 + c) / a0; b2 = b0; }
        a1 = -2 * c / a0; a2 = (1 - al) / a0;
      }
      const v = x[i], o = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = v; y2 = y1; y1 = o; x[i] = o;
    }
  }
}

function synthFx(P, fx, key) {
  let s = 777;
  for (const e of P.ev) {
    const at = Math.round(e.t * SR);
    if (e.k === 'rise') {
      const n = Math.round(e.d * SR); let y1 = 0, y2 = 0;
      for (let i = 0; i < n && at + i < fx[0].length; i++) {
        const u = i / n, f = e.f0 * Math.pow(e.f1 / e.f0, u), a = (e.a0 + (e.a1 - e.a0) * u) * 0.45;
        const w = 2 * Math.PI * f / SR, r = Math.exp(-w / 3.6);           // 2-pole resonator, Q ~ 1.8
        s = (s * 16807) % 2147483647; const nz = s / 1073741823.5 - 1;
        const y = nz * (1 - r) * 2 + 2 * r * Math.cos(w) * y1 - r * r * y2; y2 = y1; y1 = y;
        fx[0][at + i] += y * a; fx[1][at + i] += y * a * 0.92;
      }
    } else if (e.k === 'boom') {
      const f = 440 * Math.pow(2, (e.n - 69) / 12), n = Math.round(1.8 * SR); let ph = 0;
      for (let i = 0; i < n && at + i < fx[0].length; i++) {
        const t = i / SR, fr = f * (1 + Math.exp(-t / 0.05)), env = Math.min(1, i / 220) * Math.exp(-t / 0.35) * 0.6;
        ph += 2 * Math.PI * fr / SR; const v = Math.sin(ph) * env; fx[0][at + i] += v; fx[1][at + i] += v;
      }
    }
  }
}

function reverb(inp, out, level) {
  const combs = [1557, 1617, 1491, 1422, 1277, 1356], aps = [556, 441, 341], fb = 0.84, damp = 0.25;
  for (let c = 0; c < 2; c++) {
    const x = inp[c], o = out[c], n = x.length, spread = c ? 23 : 0;
    const cb = combs.map(d => ({ b: new Float32Array(d + spread), i: 0, s: 0 }));
    const ab = aps.map(d => ({ b: new Float32Array(d + spread), i: 0 }));
    for (let i = 0; i < n; i++) {
      const v = x[i] * 0.06; let acc = 0;
      for (const C of cb) { const y = C.b[C.i]; C.s = y * (1 - damp) + C.s * damp; C.b[C.i] = v + C.s * fb; if (++C.i >= C.b.length) C.i = 0; acc += y; }
      for (const A of ab) { const y = A.b[A.i]; const z = -acc + y; A.b[A.i] = acc + y * 0.5; if (++A.i >= A.b.length) A.i = 0; acc = z; }
      o[i] += acc * level;
    }
  }
}

async function renderTrack(G, P, kitRows, report, signal) {
  const len = P.len, mk = () => [new Float32Array(len), new Float32Array(len)];
  const drums = mk(), bass = mk(), chord = mk(), music = mk(), fx = mk();
  const buses = { bass, chord, music };
  // 1. drum hits (cached buffers from drums.js)
  const hitBufs = await Promise.all(kitRows.map((row, i) => prepareDrum(i, row, SR)));
  const hitData = hitBufs.map(b => b.getChannelData(0));
  const nextChh = []; let lastChh = Infinity;
  const dEv = P.ev.filter(e => e.k === 'd');
  for (let j = dEv.length - 1; j >= 0; j--) { nextChh[j] = lastChh; if (dEv[j].r === R.chh) lastChh = dEv[j].t; }
  dEv.forEach((e, j) => {
    const at = Math.round(e.t * SR), d = hitData[e.r], gn = e.v * ROW_GAIN[e.r], pan = ROW_PAN[e.r];
    const gl = gn * Math.cos((pan + 1) * Math.PI / 4) * Math.SQRT2, gr = gn * Math.sin((pan + 1) * Math.PI / 4) * Math.SQRT2;
    let n = d.length;
    const choke = e.r === R.ohh && nextChh[j] < Infinity ? Math.round(nextChh[j] * SR) - at : Infinity;
    if (choke < n) n = Math.min(n, choke + 300);
    for (let i = 0; i < n && at + i < len; i++) {
      const k = i > choke ? Math.exp(-(i - choke) / 60) : 1, v = d[i] * k;
      drums[0][at + i] += v * gl; drums[1][at + i] += v * gr;
    }
  });
  report(0.1, 'Drums');
  // 2. notes: render each distinct note/chord once, then place copies
  const { jobs, hits } = noteJobs(P, G);
  const list = [...jobs.values()];
  // Serially: parallel OfflineAudioContexts contend badly in Chromium (6 at once ~15x slower than one by one).
  for (let i = 0; i < list.length; i++) {
    if (signal?.aborted) throw abortErr();
    const j = list[i];
    j.buf = await renderNote(j.preset, j.notes, j.v, j.d, j.params);
    report(0.1 + 0.55 * (i + 1) / list.length, `Synths ${i + 1}/${list.length}`);
  }
  const wet = mk();
  for (const h of hits) {
    const j = jobs.get(h.key), at = Math.round(h.t * SR), b = buses[h.bus];
    addAt(b[0], j.buf[0], at, j.gain); addAt(b[1], j.buf[1], at, j.gain);
    if (j.send > 0) { addAt(wet[0], j.buf[0], at, j.gain * j.send); addAt(wet[1], j.buf[1], at, j.gain * j.send); }
  }
  // One shared reverb over the send (a small Schroeder/Freeverb-style room in JS: an offline
  // ConvolverNode over a whole track is far too slow in Chromium).
  report(0.66, 'Reverb');
  reverb(wet, music, 0.55);
  if (signal?.aborted) throw abortErr();
  report(0.7, 'Filters');
  await new Promise(res => setTimeout(res, 0));
  // 3. bus processing: chord LPF sweep, bass HPF, sidechain pump, fx
  sweepFilter(chord, 'lp', { pts: P.chordCut, def: 9000 }, 1.0);
  sweepFilter(bass, 'hp', { pts: P.bassHp, def: 20 }, 0.7);
  synthFx(P, fx);
  const duck = new Float32Array(len).fill(1);
  if (P.pump) {
    const a = Math.round(0.006 * SR), rel = Math.round(P.beat * 0.7 * SR), depth = P.pump;
    for (const kt of P.kickTimes) {
      const at = Math.round(kt * SR);
      for (let i = 0; i < a + rel && at + i < len; i++) {
        const g = i < a ? 1 - depth * i / a : 1 - depth * (1 - (i - a) / rel);
        if (g < duck[at + i]) duck[at + i] = g;
      }
    }
  }
  const out = mk();
  for (let c = 0; c < 2; c++) {
    const o = out[c], D = drums[c], B = bass[c], C = chord[c], M = music[c], F = fx[c];
    for (let i = 0; i < len; i++) o[i] = D[i] + (B[i] + C[i] + M[i]) * duck[i] + F[i];
  }
  return out;
}

// ------------------------------------------------------------------ mastering

function biquadRun(x, y, b0, b1, b2, a1, a2) {
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) { const v = x[i], o = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = v; y2 = y1; y1 = o; y[i] = o; }
}
/** Integrated loudness (ITU BS.1770-4, gated), LUFS. */
export function lufs(chs, sr) {
  const K1 = Math.tan(Math.PI * 1681.974450955533 / sr), Q1 = 0.7071752369554196, Vh = Math.pow(10, 3.999843853973347 / 20), Vb = Math.pow(Vh, 0.4996667741545416);
  const a01 = 1 + K1 / Q1 + K1 * K1;
  const s = [(Vh + Vb * K1 / Q1 + K1 * K1) / a01, 2 * (K1 * K1 - Vh) / a01, (Vh - Vb * K1 / Q1 + K1 * K1) / a01, 2 * (K1 * K1 - 1) / a01, (1 - K1 / Q1 + K1 * K1) / a01];
  const K2 = Math.tan(Math.PI * 38.13547087602444 / sr), Q2 = 0.5003270373238773, a02 = 1 + K2 / Q2 + K2 * K2;
  const h = [1, -2, 1, 2 * (K2 * K2 - 1) / a02, (1 - K2 / Q2 + K2 * K2) / a02];
  const n = chs[0].length, step = Math.round(sr * 0.1), sub = new Float64Array(Math.ceil(n / step));
  const A = new Float32Array(n), B = new Float32Array(n);
  for (const x of chs) {
    biquadRun(x, A, ...s); biquadRun(A, B, ...h);
    for (let i = 0; i < n; i++) sub[(i / step) | 0] += B[i] * B[i];
  }
  const blocks = [];
  for (let i = 0; i + 3 < sub.length; i++) blocks.push((sub[i] + sub[i + 1] + sub[i + 2] + sub[i + 3]) / (4 * step));
  const L = p => -0.691 + 10 * Math.log10(p + 1e-20);
  let gated = blocks.filter(p => L(p) > -70); if (!gated.length) return -70;
  const rel = L(gated.reduce((a, b) => a + b, 0) / gated.length) - 10;
  gated = gated.filter(p => L(p) > rel);
  return L(gated.reduce((a, b) => a + b, 0) / gated.length);
}

/** 4x-oversampled true peak (windowed-sinc interpolation), linear. */
export function truePeak(chs) {
  const taps = 8, ph = [0.25, 0.5, 0.75].map(f => {
    const w = []; for (let k = -3; k <= 4; k++) { const x = k - f, sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x), win = 0.5 + 0.5 * Math.cos(Math.PI * x / 4.5); w.push(sinc * win); } return w;
  });
  let pk = 0;
  for (const d of chs) {
    for (let i = 0; i < d.length; i++) { const a = d[i] < 0 ? -d[i] : d[i]; if (a > pk) pk = a; }
    for (let i = 3; i < d.length - 5; i++) {
      if (Math.abs(d[i]) < pk * 0.5 && Math.abs(d[i + 1]) < pk * 0.5) continue;
      for (const w of ph) { let v = 0; for (let k = 0; k < taps; k++) v += w[k] * d[i - 3 + k]; if (v < 0) v = -v; if (v > pk) pk = v; }
    }
  }
  return pk;
}

/** Look-ahead peak limiter in place: gain <= ceiling/|x| everywhere, smooth attack over W samples, release. */
function limit(chs, ceiling, sr) {
  const n = chs[0].length, W = Math.round(sr * 0.0015), rel = 1 - Math.exp(-1 / (sr * 0.08));
  const r = new Float32Array(n);
  for (let i = 0; i < n; i++) { let a = 0; for (const d of chs) { const v = d[i] < 0 ? -d[i] : d[i]; if (v > a) a = v; } r[i] = a > ceiling ? ceiling / a : 1; }
  // forward sliding min over [i, i+W) with a monotonic deque
  const m = new Float32Array(n), dq = new Int32Array(n); let h = 0, t = 0;
  for (let i = n - 1; i >= 0; i--) {
    while (t > h && r[dq[t - 1]] >= r[i]) t--;
    dq[t++] = i;
    while (dq[h] >= i + W) h++;
    m[i] = r[dq[h]];
  }
  // box average over [i-W+1, i] (<= r[i]), then release smoothing
  let acc = 0, gprev = 1;
  for (let i = 0; i < n; i++) {
    acc += m[i]; if (i >= W) acc -= m[i - W];
    const s = i >= W - 1 ? acc / W : Math.min(1, acc / (i + 1));
    const gg = Math.min(s, gprev + (1 - gprev) * rel); gprev = gg;
    for (const d of chs) d[i] *= gg;
  }
}

async function master(buf, targetLufs = -10, tpDb = -1) {
  const chs = [buf.getChannelData(0), buf.getChannelData(1)];
  const orig = chs.map(c => c.slice());
  const ceiling = Math.pow(10, (tpDb - 0.5) / 20);
  let gain = Math.pow(10, (targetLufs - lufs(orig, SR)) / 20), measured = -70;
  for (let it = 0; it < 3; it++) {
    for (let c = 0; c < 2; c++) { const o = orig[c], d = chs[c]; for (let i = 0; i < d.length; i++) d[i] = o[i] * gain; }
    limit(chs, ceiling, SR);
    await new Promise(res => setTimeout(res, 0));
    measured = lufs(chs, SR);
    if (Math.abs(measured - targetLufs) < 0.25) break;
    gain *= Math.pow(10, Math.max(-3, Math.min(6, 1.6 * (targetLufs - measured))) / 20);  // overshoot: the limiter eats part of each step
  }
  let tp = truePeak(chs);
  const tpMax = Math.pow(10, tpDb / 20);
  if (tp > tpMax) { const k = tpMax / tp * 0.999; for (const d of chs) for (let i = 0; i < d.length; i++) d[i] *= k; tp *= k; measured += 20 * Math.log10(k); }
  // 5 ms fade at the very end only (the start must stay sample-exact on the downbeat)
  const fade = Math.round(SR * 0.005);
  for (const d of chs) for (let i = 0; i < fade; i++) d[d.length - 1 - i] *= i / fade;
  return { lufs: measured, truePeakDb: 20 * Math.log10(tp) };
}

// ------------------------------------------------------------------ public API

/**
 * Generate `count` tracks. opts: {genre (id or label), bpm, key (Camelot e.g. '8A', or 'auto'), minutes, count, seed}.
 * onProgress(0..1, label); signal: AbortSignal. Resolves to an array of track objects.
 */
export const _debug = { plan, renderTrack, renderNote, truePeak, lufs, DEF, KITS };
export async function generateTracks(opts = {}, onProgress = () => { }, signal = null) {
  const G = DEF.find(d => d.id === opts.genre || d.label === opts.genre || d.label.toLowerCase() === String(opts.genre || '').toLowerCase()) || DEF[0];
  const count = Math.max(1, Math.min(20, opts.count | 0 || 1));
  const minutes = Math.max(1, Math.min(12, +opts.minutes || 4));
  const seed0 = Number.isFinite(+opts.seed) && opts.seed !== '' && opts.seed != null ? (+opts.seed >>> 0) : (Math.random() * 2 ** 32) >>> 0;
  const out = [];
  const report = (x, label) => { try { onProgress(Math.max(0, Math.min(1, x)), label); } catch (e) { } };
  for (let k = 0; k < count; k++) {
    if (signal?.aborted) throw abortErr();
    const seed = (seed0 + Math.imul(k, 0x9e3779b1)) >>> 0;
    const r = rng(seed ^ hashStr(G.id));
    const bpm = Math.max(60, Math.min(200, +opts.bpm || G.bpm));
    let keyObj = camelotToKey(opts.key);
    if (!keyObj) keyObj = camelotToKey(`${1 + r.int(12)}${G.id === 'lo-fi' && r.chance(0.5) ? 'B' : 'A'}`);
    const name = title(r);
    const lbl = `${name} (${k + 1}/${count})`;
    report(k / count, `Composing ${lbl}`);
    const P = plan(G, { bpm, minutes, keyObj }, r);
    const kitRows = KITS[G.kit].v.map(v => ({ variation: v, tune: 0, decay: 0, tone: 0 }));
    // Nudge the kick onto the tonic when it is close (within ±3 st), so its harmonics agree with the key.
    { const f = VARIATIONS.kick[kitRows[0].variation].f, st = 12 * Math.log2(f / 440) + 69;
      let d = (((keyObj.pc - st) % 12) + 12) % 12; if (d > 6) d -= 12; if (Math.abs(d) <= 3) kitRows[0].tune = Math.round(d * 100) / 100; }
    await Promise.all(kitRows.map((row, i) => prepareDrum(i, row, SR)));
    const mix = await renderTrack(G, P, kitRows, (x, l) => report((k + 0.85 * x) / count, `${lbl}: ${l}`), signal);
    if (signal?.aborted) throw abortErr();
    report((k + 0.88) / count, `Mastering ${lbl}`);
    const buf = new AudioBuffer({ length: P.len, numberOfChannels: 2, sampleRate: SR });
    buf.copyToChannel(mix[0], 0); buf.copyToChannel(mix[1], 1);
    const m = await master(buf);
    if (signal?.aborted) throw abortErr();
    const blob = audioBufferToWav(buf);
    out.push({
      blob, title: name, artist: ARTIST, genre: G.label, bpm, key: keyObj.camelot, duration: P.len / SR,
      seed, bars: P.totalBars, sections: P.secs.map(s => ({ type: s.type, bar: s.start, bars: s.bars })), loudness: Math.round(m.lufs * 10) / 10, truePeakDb: Math.round(m.truePeakDb * 100) / 100,
      ...(opts.keepBuffer ? { buffer: buf } : {}),
    });
    report((k + 1) / count, `Done ${lbl}`);
  }
  return out;
}
