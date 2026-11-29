// "Fit to beat" helpers: keys and scales, scale lock, diatonic chords, key
// transposition of recorded parts, and the arpeggiator's note order.

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const SCALES = {
  minor: [0, 2, 3, 5, 7, 8, 10],
  major: [0, 2, 4, 5, 7, 9, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  pentMinor: [0, 3, 5, 7, 10],
  pentMajor: [0, 2, 4, 7, 9],
};
export const SCALE_LABELS = { minor: 'Minor', major: 'Major', dorian: 'Dorian', pentMinor: 'Pent. minor', pentMajor: 'Pent. major' };
// Chords and degree mapping use the 7-note parent of the pentatonics.
const PARENT = { pentMinor: 'minor', pentMajor: 'major' };
const heptatonic = scale => SCALES[PARENT[scale] || scale];
const mod12 = n => ((n % 12) + 12) % 12;

export const keyName = k => `${NOTE_NAMES[k.pc]} ${SCALE_LABELS[k.scale] || k.scale}`;
export const sameKey = (a, b) => !!a && !!b && a.pc === b.pc && a.scale === b.scale;

/** Library analysis key {index 0-23: 0-11 major tonic, 12-23 minor tonic} -> {pc, scale}. */
export const keyFromAnalysis = k => (k && Number.isFinite(k.index) ? { pc: k.index % 12, scale: k.index >= 12 ? 'minor' : 'major' } : null);

/** Nearest note in the key's scale (ties resolve upwards). */
export function snap(note, key) {
  const rel = mod12(note - key.pc);
  let best = 99;
  for (const s of SCALES[key.scale]) for (const c of [s - 12, s, s + 12]) {
    const d = c - rel;
    if (Math.abs(d) < Math.abs(best) || (Math.abs(d) === Math.abs(best) && d > best)) best = d;
  }
  return note + best;
}

/** Diatonic chord (triad or 7th) built on `note` (snapped into the key first). */
export function chordFor(note, key, size = 3) {
  const n = snap(note, key), sc = heptatonic(key.scale);
  const rel = mod12(n - key.pc), deg = sc.indexOf(rel);
  if (deg < 0) return [n];
  const root = n - rel;
  return Array.from({ length: size }, (_, k) => { const i = deg + 2 * k; return root + sc[i % 7] + 12 * Math.floor(i / 7); });
}

/**
 * Move notes from one key to another: shift by the nearest tonic distance, and if
 * the modes differ, move each scale degree to the same degree of the new scale.
 */
export function transposeNote(n, from, to) {
  let shift = mod12(to.pc - from.pc); if (shift > 6) shift -= 12;
  const fs = heptatonic(from.scale), ts = heptatonic(to.scale);
  const rel = mod12(n - from.pc), deg = fs.indexOf(rel);
  const target = deg >= 0 ? ts[deg] : rel;
  return n - rel + target + shift;
}

/** Arpeggiator note order over the held notes. */
export class Arp {
  constructor() { this.held = []; this.latched = []; this.i = 0; this.dir = 1; }
  /** order: notes in the order played; the pool the arp walks. */
  pool(latch) { return (this.held.length ? this.held : latch ? this.latched : []).map(x => x.n); }
  press(n, v, latch) {
    if (latch && !this.held.length) this.latched = [];    // a fresh chord replaces the latched one
    if (!this.held.some(x => x.n === n)) this.held.push({ n, v });
    if (latch) this.latched = this.held.slice();
  }
  release(n) { this.held = this.held.filter(x => x.n !== n); }
  clear() { this.held = []; this.latched = []; this.i = 0; }
  active(latch) { return this.pool(latch).length > 0; }
  velocity(latch) { const p = this.held.length ? this.held : this.latched; return p.length ? p[p.length - 1].v : 0.8; }
  /** Next note to play, or null. mode: up | down | updown | random | played. */
  next(mode, octaves, latch) {
    const base = this.pool(latch);
    if (!base.length) return null;
    const sorted = mode === 'played' ? base : [...base].sort((a, b) => a - b);
    const seq = [];
    for (let o = 0; o < octaves; o++) for (const n of sorted) seq.push(n + 12 * o);
    const L = seq.length;
    if (mode === 'random') return seq[Math.floor(Math.random() * L)];
    if (mode === 'down') { const n = seq[L - 1 - (this.i % L)]; this.i++; return n; }
    if (mode === 'updown' && L > 1) {
      const period = 2 * L - 2, k = this.i % period; this.i++;
      return seq[k < L ? k : period - k];
    }
    const n = seq[this.i % L]; this.i++; return n;
  }
}
