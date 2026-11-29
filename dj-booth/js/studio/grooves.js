// Built-in preset grooves: a drum pattern plus bass and chord parts, with the kit,
// tempo and key each genre is usually played at. They can be loaded into a
// pattern slot or played as backing (see studio.js / sequencer.js).
//
// Drum strings: one char per 16th ('.' off, '1'-'3' velocity, 'x' = 3).
// bass: [step, length, semitones above the tonic], played around octave 2.
// chords: [step, length, [semitones above the tonic]], played around middle C.

import { INSTRUMENTS } from './drums.js';
import { MAX_STEPS } from './project.js';

const m7 = [0, 3, 7, 10], iv = [5, 8, 12, 15], VI = [-4, 0, 3, 7], VII = [-2, 2, 5, 8], m9 = [0, 3, 7, 10, 14];
const M7 = [0, 4, 7, 11], IV7 = [5, 9, 12, 16], ii7 = [2, 5, 9, 12];

export const GROOVES = [
  { name: 'House', kit: 0, bpm: 124, key: { pc: 9, scale: 'minor' }, swing: 0.1, bassPreset: 'House Bass', chordPreset: 'Chord Stab', main: 'chords',
    drums: { kick: 'x...x...x...x...', clap: '....x.......x...', chh: '2.1.2.1.2.1.2.12', ohh: '..x...x...x...x.', shaker: '1111211111112111' },
    bass: [[2, 1, 0], [6, 1, 0], [10, 1, 0], [14, 1, 3]], chords: [[3, 1, m7], [6, 2, m7], [11, 2, m7]] },
  { name: 'Deep House', kit: 2, bpm: 120, key: { pc: 2, scale: 'minor' }, swing: 0.2, bassPreset: 'Sub Bass', chordPreset: 'Keys', main: 'chords', steps: 32,
    drums: { kick: 'x...x...x...x...x...x...x...x...', clap: '....x.......x.......x.......x...', chh: '..2...2...2...2...2...2...2...22', ohh: '..........x...............x.....', shaker: '1.1.1.1.1.1.1.1.1.1.1.1.1.1.1.11', rim: '...1.....1.......1.....1....1...' },
    bass: [[0, 3, 0], [6, 2, 0], [10, 2, 7], [16, 3, 5], [22, 2, 5], [26, 2, 3]], chords: [[0, 6, m9], [10, 4, m9], [16, 6, iv], [26, 4, iv]] },
  { name: 'Tech House', kit: 1, bpm: 126, key: { pc: 4, scale: 'minor' }, swing: 0.15, bassPreset: 'House Bass', chordPreset: 'Pluck', main: 'bass',
    drums: { kick: 'x...x...x...x...', clap: '....x.......x...', chh: '2121212121212121', ohh: '..x...x...x...x.', perc: '...1..2....1.2..', rim: '..1.....1..1....' },
    bass: [[2, 1, 0], [3, 1, 0], [6, 1, 12], [7, 1, 0], [10, 1, 0], [11, 1, 3], [14, 1, 0]], chords: [[3, 1, [0, 7]], [11, 1, [0, 7]]] },
  { name: 'Techno', kit: 3, bpm: 132, key: { pc: 7, scale: 'minor' }, swing: 0, bassPreset: 'Reese Bass', chordPreset: 'Chord Stab', main: 'bass',
    drums: { kick: 'x...x...x...x...', clap: '....x.......x...', chh: '..x...x...x...x.', ohh: '..3...3...3...3.', perc: '1..1..1...1..1..', tom: '..............1.', shaker: '2121212121212121' },
    bass: [[2, 0.5, 0], [3, 0.5, 0], [6, 0.5, 0], [7, 0.5, 12], [10, 0.5, 0], [11, 0.5, 0], [14, 0.5, 1], [15, 0.5, 0]], chords: [[0, 1, m7], [7, 1, m7]] },
  { name: 'Disco', kit: 4, bpm: 118, key: { pc: 5, scale: 'major' }, swing: 0.1, bassPreset: 'House Bass', chordPreset: 'Strings', main: 'bass',
    drums: { kick: 'x...x...x...x...', snare: '....x.......x...', chh: '1.1.1.1.1.1.1.1.', ohh: '..x...x...x...x.', perc: '..1...1...1...1.', shaker: '1111111111111111' },
    bass: [[0, 1, 0], [2, 1, 12], [4, 1, 0], [6, 1, 12], [8, 1, 5], [10, 1, 17], [12, 1, 7], [14, 1, 19]], chords: [[0, 4, M7], [8, 4, IV7]] },
  { name: 'Afro House', kit: 2, bpm: 120, key: { pc: 9, scale: 'minor' }, swing: 0.1, bassPreset: 'Sub Bass', chordPreset: 'Bell', main: 'chords',
    drums: { kick: 'x...x...x...x...', clap: '........x.......', chh: '..2...2...2...2.', perc: '1..2..1.2..1.2..', rim: '..1..1....1..1..', tom: '...2......2...1.', shaker: '2121212121212121' },
    bass: [[0, 2, 0], [3, 1, 0], [8, 2, 7], [11, 1, 5]], chords: [[0, 1, [12, 15]], [3, 1, [10, 15]], [6, 1, [12, 19]], [10, 1, [7, 12]], [13, 1, [10, 15]]] },
  { name: 'UK Garage', kit: 6, bpm: 132, key: { pc: 0, scale: 'minor' }, swing: 0.55, bassPreset: 'Reese Bass', chordPreset: 'Organ', main: 'chords',
    drums: { kick: 'x.....x...x.....', snare: '....x.......x...', chh: '..2...2...2...2.', shaker: '.1.1.1.1.1.1.1.1', rim: '...1.....1..1...' },
    bass: [[0, 2, 0], [6, 1, 0], [10, 2, 3], [14, 2, 5]], chords: [[2, 2, m7], [7, 1, m7], [11, 2, iv]] },
  { name: 'Hip-Hop', kit: 7, bpm: 90, key: { pc: 2, scale: 'minor' }, swing: 0.4, bassPreset: 'Sub Bass', chordPreset: 'Keys', main: 'chords',
    drums: { kick: 'x......x..x.....', snare: '....x.......x...', chh: '2.2.2.2.2.2.2.2.', ohh: '..............1.', rim: '.......1........' },
    bass: [[0, 3, 0], [7, 1, 0], [10, 3, -2]], chords: [[0, 8, m9], [8, 8, VI]] },
  { name: 'Trap', kit: 5, bpm: 140, key: { pc: 1, scale: 'minor' }, swing: 0, bassPreset: 'Sub Bass', chordPreset: 'Bell', main: 'bass', steps: 32,
    drums: { kick: 'x.........x.....x......x..x.....', snare: '........x...............x.......', chh: '2.2.2.2.2.2.2121212.2.2.2.2.2111', ohh: '..............................1.', clap: '........x...............x.......' },
    bass: [[0, 6, 0], [10, 4, 0], [16, 6, -4], [23, 3, -4], [26, 4, -2]], chords: [[0, 2, [12, 15, 19]], [8, 2, [12, 15, 19]], [16, 2, [8, 12, 15]], [24, 2, [10, 14, 17]]] },
  { name: 'Lo-fi', kit: 7, bpm: 84, key: { pc: 5, scale: 'major' }, swing: 0.5, bassPreset: 'Sub Bass', chordPreset: 'Keys', main: 'chords',
    drums: { kick: 'x.......x.x.....', snare: '....x.......x...', chh: '2.1.2.1.2.1.2.1.', shaker: '...1.......1....' },
    bass: [[0, 4, 2], [8, 4, 7]], chords: [[0, 8, ii7], [8, 8, [7, 11, 14, 17]]] },
  { name: 'Drum & Bass', kit: 3, bpm: 174, key: { pc: 5, scale: 'minor' }, swing: 0, bassPreset: 'Reese Bass', chordPreset: 'Warm Pad', main: 'bass', steps: 32,
    drums: { kick: 'x.........x.......x.......x.....', snare: '....x.......x.......x.......x...', chh: '2.2.2.2.2.2.2.2.2.2.2.2.2.2.2.2.', ohh: '..............x...............x.', shaker: '1111111111111111111111111111111.' },
    bass: [[0, 6, 0], [10, 2, 0], [12, 4, 3], [16, 6, -2], [26, 2, -4], [28, 4, -2]], chords: [[0, 16, m7], [16, 16, VI]] },
  { name: 'Afro Tech', kit: 1, bpm: 124, key: { pc: 11, scale: 'dorian' }, swing: 0.1, bassPreset: 'Acid 303', chordPreset: 'Pluck', main: 'bass',
    drums: { kick: 'x...x...x...x...', clap: '....x.......x...', perc: '..1.2..1..2.1..2', rim: '1..1..1...1..1..', chh: '2121212121212121', ohh: '..x...x...x...x.' },
    bass: [[0, 1, 0], [3, 1, 0], [6, 1, 9], [8, 1, 0], [11, 1, 7], [14, 1, 10]], chords: [[3, 1, [0, 7, 14]], [11, 1, [0, 7, 14]]] },
];

const tonicBass = pc => 36 + pc - (pc >= 8 ? 12 : 0);
const tonicChord = pc => 60 + pc - (pc >= 7 ? 12 : 0);

/** Expanded groove: drum grid + absolute bass/chord notes. */
export function grooveParts(g) {
  const steps = g.steps || 16;
  const drums = INSTRUMENTS.map(inst => {
    const row = new Array(MAX_STEPS).fill(0), s = g.drums[inst.id] || '';
    for (let i = 0; i < steps && i < s.length; i++) { const c = s[i]; row[i] = c === 'x' ? 3 : c >= '1' && c <= '3' ? +c : 0; }
    return row;
  });
  const bass = g.bass.map(([s, l, n]) => ({ s, l, n: tonicBass(g.key.pc) + n, v: 0.85 }));
  const chords = g.chords.flatMap(([s, l, ns]) => ns.map(n => ({ s, l, n: tonicChord(g.key.pc) + n, v: 0.7 })));
  return { steps, drums, bass, chords };
}
