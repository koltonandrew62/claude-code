/* Warehouse — music theory, sound presets, kits and genre templates */
(function () {
  'use strict';
  const HS = (window.HS = window.HS || {});

  /* ---------- tracks & channels ---------- */
  HS.DRUMS = ['kick', 'clap', 'snare', 'chh', 'ohh', 'shk', 'rim', 'perc'];
  HS.DRUM_NAMES = { kick: 'Kick', clap: 'Clap', snare: 'Snare', chh: 'Closed hat', ohh: 'Open hat', shk: 'Shaker', rim: 'Rim', perc: 'Conga' };
  HS.DRUM_SHORT = { kick: 'Kick', clap: 'Clap', snare: 'Snare', chh: 'C.Hat', ohh: 'O.Hat', shk: 'Shaker', rim: 'Rim', perc: 'Conga' };
  HS.SYNTHS = ['bass', 'keys', 'pad', 'lead', 'vox'];
  HS.SYNTH_NAMES = { bass: 'Bass', keys: 'Keys', pad: 'Pad', lead: 'Lead', vox: 'Vocal' };
  HS.TRACKS = ['drums'].concat(HS.SYNTHS);
  HS.TRACK_NAMES = Object.assign({ drums: 'Drums' }, HS.SYNTH_NAMES);
  HS.CHANNELS = HS.DRUMS.concat(HS.SYNTHS, ['fx']);
  HS.COLORS = { drums: '#c8664b', bass: '#9fbf4a', keys: '#4aa3c8', pad: '#8a78c8', lead: '#c86a98', vox: '#d0a948', fx: '#4fb59c' };
  HS.chColor = (id) => (HS.DRUMS.includes(id) ? HS.COLORS.drums : HS.COLORS[id]);
  HS.chName = (id) => (id === 'fx' ? 'FX' : HS.DRUM_NAMES[id] || HS.SYNTH_NAMES[id] || id);
  HS.FX_NAMES = { R: 'Riser', I: 'Impact', D: 'Downlifter' };
  HS.SLOTS = 'ABCDEFGH';

  /* ---------- theory ---------- */
  const PC = { C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11 };
  HS.NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  HS.noteName = (m) => HS.NOTE_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
  HS.parseNote = (s) => {
    const m = /^([A-G][#b]?)(-?\d)$/.exec(s);
    return PC[m[1]] + (parseInt(m[2], 10) + 1) * 12;
  };
  HS.SCALES = {
    minor: [0, 2, 3, 5, 7, 8, 10],
    major: [0, 2, 4, 5, 7, 9, 11],
    dorian: [0, 2, 3, 5, 7, 9, 10],
    phrygian: [0, 1, 3, 5, 7, 8, 10],
    mixolydian: [0, 2, 4, 5, 7, 9, 10],
    'harmonic minor': [0, 2, 3, 5, 7, 8, 11],
    'minor pentatonic': [0, 3, 5, 7, 10],
    'major pentatonic': [0, 2, 4, 7, 9],
    chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
  };
  HS.inScale = (m, key, scale) => (HS.SCALES[scale] || HS.SCALES.chromatic).includes((((m - key) % 12) + 12) % 12);
  HS.snapScale = (m, key, scale) => {
    for (let d = 0; d < 12; d++) {
      if (HS.inScale(m - d, key, scale)) return m - d;
      if (HS.inScale(m + d, key, scale)) return m + d;
    }
    return m;
  };
  HS.CHORDS = {
    '': [0, 4, 7], m: [0, 3, 7], '7': [0, 4, 7, 10], maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10], m9: [0, 3, 7, 10, 14],
    maj9: [0, 4, 7, 11, 14], '9': [0, 4, 7, 10, 14], m11: [0, 3, 7, 10, 14, 17], add9: [0, 4, 7, 14], madd9: [0, 3, 7, 14],
    sus2: [0, 2, 7], sus4: [0, 5, 7], '7sus4': [0, 5, 7, 10], '6': [0, 4, 7, 9], m6: [0, 3, 7, 9], '69': [0, 4, 7, 9, 14],
    dim: [0, 3, 6], m7b5: [0, 3, 6, 10]
  };
  HS.CHORD_TOOL = [
    ['Single note', null], ['Major', ''], ['Minor', 'm'], ['Major 7', 'maj7'], ['Minor 7', 'm7'], ['Dominant 7', '7'],
    ['Minor 9', 'm9'], ['Major 9', 'maj9'], ['Minor 11', 'm11'], ['Add 9', 'add9'], ['6/9', '69'], ['Sus 2', 'sus2'], ['Sus 4', 'sus4']
  ];
  /* voice a chord near `center`, leading smoothly from the previous voicing */
  HS.voiceChord = function (name, center, prev) {
    const m = /^([A-G][#b]?)(.*)$/.exec(name);
    const root = PC[m[1]];
    let pcs = (HS.CHORDS[m[2]] || HS.CHORDS['']).map((i) => root + i);
    if (pcs.length >= 5) pcs = pcs.slice(1); // bass carries the root
    const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
    const target = prev ? avg(prev) : center;
    let best = null, bs = 1e9;
    for (let inv = 0; inv < pcs.length; inv++) {
      const t = pcs.slice(inv).concat(pcs.slice(0, inv).map((x) => x + 12));
      for (let o = 1; o < 8; o++) {
        const notes = t.map((x) => x + 12 * o).sort((a, b) => a - b);
        const c = avg(notes);
        const s = Math.abs(c - target) + 0.6 * Math.abs(c - center) + (notes[notes.length - 1] - notes[0]) * 0.06;
        if (s < bs) { bs = s; best = notes; }
      }
    }
    return best;
  };

  /* ---------- tempo divisions ---------- */
  HS.LFO_DIVS = [
    { n: '4 bars', b: 16 }, { n: '2 bars', b: 8 }, { n: '1 bar', b: 4 }, { n: '1/2', b: 2 },
    { n: '1/4', b: 1 }, { n: '1/8', b: 0.5 }, { n: '1/16', b: 0.25 }
  ];
  HS.DELAY_DIVS = [
    { n: '1/4', b: 1 }, { n: '1/8 dot', b: 0.75 }, { n: '1/8', b: 0.5 }, { n: '1/4 trip', b: 2 / 3 },
    { n: '1/8 trip', b: 1 / 3 }, { n: '1/16', b: 0.25 }
  ];

  /* ---------- synth presets ---------- */
  HS.SYNTH_DEF = {
    mono: 0, glide: 0.06, w1: 'sawtooth', o1: 0, uni: 1, spread: 12, width: 0.5, w2: 'square', semi: 0, fine: 0, mix2: 0,
    sub: 0, fmr: 1, fmi: 2, fmd: 0.5, ftype: 'lowpass', slope: 12, cut: 2400, res: 1, fenv: 1.5, fa: 0.003, fd: 0.3, fs: 0.2,
    kt: 0.3, a: 0.003, d: 0.4, s: 0.7, r: 0.3, lfoW: 'sine', lfoR: 2, lfoD: 0, vel: 0.6, chorus: 0, drive: 0, level: 0.8
  };
  HS.PRESETS = {
    bass: {
      'Deep sub': { mono: 1, glide: 0.04, w1: 'sine', w2: 'triangle', semi: 12, mix2: 0.28, cut: 900, res: 0.8, fenv: 1, fd: 0.2, fs: 0.3, kt: 0, a: 0.003, d: 0.4, s: 0.85, r: 0.08, drive: 0.18, vel: 0.4, level: 0.95 },
      'Organ bass': { mono: 1, glide: 0.03, w1: 'organ', sub: 0.45, cut: 1600, res: 0.7, fenv: 1.2, fd: 0.16, fs: 0.4, kt: 0.2, a: 0.002, d: 0.3, s: 0.55, r: 0.09, drive: 0.22, vel: 0.5, level: 0.85 },
      'Acid line': { mono: 1, glide: 0.075, w1: 'sawtooth', cut: 330, res: 13, slope: 24, fenv: 3.4, fd: 0.24, fs: 0, kt: 0.25, a: 0.002, d: 0.35, s: 0.55, r: 0.05, vel: 0.75, drive: 0.5, lfoR: 0, lfoD: 700, level: 0.6 },
      'Rolling sub': { mono: 1, glide: 0.02, w1: 'sawtooth', sub: 0.75, cut: 380, res: 2, fenv: 2.4, fd: 0.11, fs: 0.05, kt: 0.1, a: 0.002, d: 0.16, s: 0.35, r: 0.06, drive: 0.3, vel: 0.5, level: 0.85 },
      'Reese': { mono: 1, glide: 0.05, w1: 'sawtooth', uni: 2, spread: 16, width: 0.3, w2: 'sawtooth', fine: -11, mix2: 0.7, sub: 0.55, cut: 620, res: 1.6, fenv: 0.7, fd: 0.4, fs: 0.5, a: 0.004, d: 0.6, s: 0.9, r: 0.14, lfoR: 2, lfoD: 280, drive: 0.25, level: 0.7 },
      'Grimy roller': { mono: 1, glide: 0.03, w1: 'sawtooth', w2: 'square', fine: 7, mix2: 0.5, sub: 0.6, slope: 24, cut: 480, res: 4, fenv: 2.2, fd: 0.12, fs: 0.1, kt: 0.2, a: 0.002, d: 0.2, s: 0.5, r: 0.06, drive: 0.55, vel: 0.5, level: 0.7 },
      'Funk bass': { mono: 1, glide: 0.05, w1: 'pulse', w2: 'sawtooth', mix2: 0.3, sub: 0.4, cut: 700, res: 3, fenv: 2.6, fd: 0.14, fs: 0.15, kt: 0.3, a: 0.002, d: 0.22, s: 0.45, r: 0.07, drive: 0.2, vel: 0.7, level: 0.8 }
    },
    keys: {
      'Deep e-piano': { w1: 'fm', fmr: 1, fmi: 2.4, fmd: 0.7, w2: 'sine', semi: 12, mix2: 0.12, cut: 3400, res: 0.5, fenv: 0.5, fd: 0.6, fs: 0.4, kt: 0.2, a: 0.003, d: 1.4, s: 0.3, r: 0.5, chorus: 0.5, vel: 0.7, level: 0.85 },
      'House piano': { w1: 'fm', fmr: 1, fmi: 4.2, fmd: 0.3, w2: 'organ', semi: 12, mix2: 0.22, cut: 5600, res: 0.4, fenv: 0.9, fd: 0.35, fs: 0.2, a: 0.002, d: 1, s: 0.22, r: 0.35, chorus: 0.2, drive: 0.12, vel: 0.6, level: 0.8 },
      'Chord stab': { w1: 'sawtooth', uni: 3, spread: 14, width: 0.6, w2: 'square', semi: 12, mix2: 0.3, cut: 820, res: 3.2, fenv: 2.8, fd: 0.17, fs: 0, a: 0.002, d: 0.24, s: 0, r: 0.14, chorus: 0.3, drive: 0.2, level: 0.75 },
      'Organ stab': { w1: 'organ', w2: 'organ', semi: 12, mix2: 0.45, cut: 4200, res: 0.6, fenv: 0.4, fd: 0.2, fs: 0.6, a: 0.002, d: 0.2, s: 0.75, r: 0.08, chorus: 0.35, drive: 0.15, level: 0.65 },
      'Dub chord': { w1: 'sawtooth', uni: 2, spread: 10, width: 0.5, w2: 'square', mix2: 0.4, cut: 560, res: 4.5, fenv: 2.6, fd: 0.3, fs: 0.05, a: 0.002, d: 0.35, s: 0.08, r: 0.45, chorus: 0.4, drive: 0.15, level: 0.8 },
      'Big piano': { w1: 'fm', fmr: 1, fmi: 5.2, fmd: 0.4, uni: 2, spread: 6, width: 0.7, w2: 'sawtooth', semi: 12, fine: 4, mix2: 0.12, cut: 7000, res: 0.4, fenv: 1, fd: 0.5, fs: 0.25, a: 0.002, d: 1.4, s: 0.18, r: 0.45, chorus: 0.25, drive: 0.1, vel: 0.75, level: 0.75 }
    },
    pad: {
      'Warm pad': { w1: 'sawtooth', uni: 4, spread: 18, width: 0.9, w2: 'sawtooth', fine: 7, mix2: 0.4, cut: 1300, res: 0.8, fenv: 0.7, fa: 0.9, fd: 1.6, fs: 0.5, kt: 0.2, a: 1.1, d: 1.5, s: 0.85, r: 2.2, lfoR: 1, lfoD: 260, chorus: 0.6, level: 0.7 },
      'Airy strings': { w1: 'sawtooth', uni: 3, spread: 22, width: 0.95, w2: 'pulse', semi: 12, mix2: 0.3, cut: 2600, res: 0.6, fenv: 0.4, fa: 0.5, fd: 1, fs: 0.7, a: 0.6, d: 1, s: 0.9, r: 1.6, lfoR: 2, lfoD: 120, chorus: 0.7, level: 0.65 },
      'Dark pad': { w1: 'square', uni: 2, spread: 10, width: 0.8, w2: 'sawtooth', semi: -12, mix2: 0.45, cut: 640, res: 1.6, fenv: 0.5, fa: 1.2, fd: 2, fs: 0.6, a: 1.5, d: 2, s: 0.9, r: 2.6, lfoR: 0, lfoD: 420, chorus: 0.5, level: 0.7 },
      'Supersaw pad': { w1: 'sawtooth', uni: 7, spread: 28, width: 1, w2: 'sawtooth', semi: 12, mix2: 0.25, cut: 2400, res: 0.6, fenv: 0.6, fa: 0.6, fd: 1.4, fs: 0.6, a: 0.45, d: 1, s: 0.9, r: 1.4, lfoR: 2, lfoD: 150, chorus: 0.5, level: 0.65 },
      'Disco strings': { w1: 'sawtooth', uni: 4, spread: 16, width: 0.9, w2: 'pulse', mix2: 0.3, cut: 3200, res: 0.5, fenv: 0.3, fa: 0.3, fd: 0.8, fs: 0.8, a: 0.18, d: 0.8, s: 0.85, r: 0.6, lfoR: 3, lfoD: 60, chorus: 0.8, level: 0.6 }
    },
    lead: {
      'Soft pluck': { w1: 'sawtooth', uni: 2, spread: 9, width: 0.5, w2: 'square', semi: 12, mix2: 0.25, cut: 1100, res: 2.4, fenv: 3, fd: 0.16, fs: 0, kt: 0.4, a: 0.002, d: 0.28, s: 0, r: 0.22, chorus: 0.35, level: 0.75 },
      'Hollow vox': { w1: 'sawtooth', w2: 'pulse', mix2: 0.5, ftype: 'bandpass', cut: 1100, res: 4.5, fenv: 1, fd: 0.3, fs: 0.3, kt: 0.5, a: 0.006, d: 0.35, s: 0.5, r: 0.22, lfoR: 4, lfoD: 150, chorus: 0.5, level: 0.9 },
      'Bell': { w1: 'fm', fmr: 3.5, fmi: 2.6, fmd: 0.45, cut: 9000, res: 0.4, fenv: 0, a: 0.002, d: 1.1, s: 0, r: 0.9, chorus: 0.3, vel: 0.7, level: 0.7 },
      'Saw lead': { mono: 1, glide: 0.06, w1: 'sawtooth', uni: 3, spread: 12, width: 0.4, w2: 'sawtooth', semi: 12, mix2: 0.3, cut: 2400, res: 1.5, fenv: 1.2, fd: 0.3, fs: 0.5, a: 0.004, d: 0.3, s: 0.8, r: 0.18, chorus: 0.25, level: 0.6 },
      'Supersaw': { w1: 'sawtooth', uni: 7, spread: 24, width: 0.9, w2: 'sawtooth', semi: 12, mix2: 0.3, cut: 3800, res: 0.8, fenv: 1.2, fd: 0.3, fs: 0.6, a: 0.004, d: 0.4, s: 0.8, r: 0.25, chorus: 0.3, level: 0.45 },
      'Festival pluck': { w1: 'sawtooth', uni: 5, spread: 18, width: 0.8, w2: 'square', semi: 12, mix2: 0.3, cut: 900, res: 2, fenv: 3.6, fd: 0.14, fs: 0, kt: 0.4, a: 0.002, d: 0.3, s: 0, r: 0.3, chorus: 0.35, drive: 0.1, level: 0.6 }
    }
  };
  HS.presetParams = (name) => {
    for (const cat in HS.PRESETS) if (HS.PRESETS[cat][name]) return Object.assign({}, HS.SYNTH_DEF, HS.PRESETS[cat][name]);
    return Object.assign({}, HS.SYNTH_DEF);
  };

  /* ---------- vocal sampler ---------- */
  HS.VOX_DEF = {
    mode: 'pitch', slices: 8, start: 0, len: 1, root: 60, tune: 0, a: 0.005, d: 0.3, s: 1, r: 0.08, cut: 12000, res: 0.7,
    hold: 1, rev: 0, mono: 1, glide: 0.04, vel: 0.5, drive: 0, stretch: 0, level: 0.9
  };
  HS.VOX_PRESETS = {
    'Pitched chop': { mode: 'pitch', hold: 1, a: 0.004, r: 0.06, mono: 1, glide: 0.03 },
    'Chop cycle': { mode: 'cycle', slices: 8, hold: 0, mono: 1, a: 0.002, r: 0.04 },
    'Slice kit': { mode: 'slice', slices: 8, hold: 0, mono: 0, a: 0.002, r: 0.03 },
    'Reverse swell': { mode: 'pitch', rev: 1, hold: 1, mono: 0, a: 0.25, r: 0.3, cut: 7000 },
    'Lo-fi chop': { mode: 'cycle', slices: 6, hold: 0, mono: 1, cut: 2600, res: 2, drive: 0.45 },
    'Vocal hold': { mode: 'pitch', stretch: 0.6, hold: 1, a: 0.03, s: 1, r: 0.4, mono: 1, glide: 0.08 },
    'Stutter': { mode: 'slice', slices: 16, len: 0.5, hold: 1, a: 0.001, d: 0.06, s: 0.4, r: 0.02, mono: 1 }
  };
  HS.voxPresetParams = (name) => Object.assign({}, HS.VOX_DEF, HS.VOX_PRESETS[name] || {});
  HS.VOX_KINDS = [
    { id: 'ohyeah', name: '"Oh yeah" (gen)' },
    { id: 'ahh', name: 'Ahh choir (gen)' },
    { id: 'hey', name: '"Hey!" shout (gen)' },
    { id: 'ooh', name: 'Ooh-ee-ooh (gen)' },
    { id: 'whoa', name: '"Whoa" (gen)' }
  ];
  HS.voxKindName = (id) => (HS.VOX_KINDS.find((k) => k.id === id) || HS.VOX_KINDS[0]).name;
  HS.genSample = (kind) => ({ src: 'gen', kind: kind || 'ohyeah', name: HS.voxKindName(kind || 'ohyeah') });

  /* ---------- drum kits (all synthesized) ---------- */
  const K = (tune, dec, tone, snap, drive) => ({ tune, dec, tone, snap, drive });
  HS.KITS = {
    club: { name: 'Club 909-style', v: { kick: K(0, 0.5, 0.55, 0.45, 0.28), clap: K(0, 0.45, 0.5, 0.5, 0.1), snare: K(0, 0.4, 0.5, 0.6, 0.15), chh: K(0, 0.22, 0.55, 0.45, 0), ohh: K(0, 0.5, 0.55, 0.45, 0), shk: K(0, 0.35, 0.5, 0.5, 0), rim: K(0, 0.4, 0.5, 0.5, 0.1), perc: K(2, 0.4, 0.5, 0.3, 0) } },
    deep: { name: 'Deep & round', v: { kick: K(-1, 0.62, 0.35, 0.18, 0.12), clap: K(-1, 0.5, 0.35, 0.55, 0), snare: K(0, 0.35, 0.4, 0.5, 0), chh: K(0, 0.25, 0.35, 0.5, 0), ohh: K(0, 0.42, 0.4, 0.5, 0), shk: K(0, 0.3, 0.35, 0.6, 0), rim: K(0, 0.35, 0.45, 0.4, 0), perc: K(0, 0.5, 0.5, 0.25, 0) } },
    tech: { name: 'Tech punch', v: { kick: K(1, 0.42, 0.7, 0.6, 0.45), clap: K(1, 0.38, 0.6, 0.4, 0.2), snare: K(2, 0.3, 0.6, 0.7, 0.2), chh: K(1, 0.18, 0.65, 0.4, 0), ohh: K(1, 0.4, 0.65, 0.4, 0), shk: K(0, 0.28, 0.6, 0.5, 0), rim: K(2, 0.3, 0.6, 0.6, 0.2), perc: K(4, 0.35, 0.6, 0.4, 0.1) } },
    raw: { name: 'Raw & dusty', v: { kick: K(-2, 0.85, 0.3, 0.1, 0.2), clap: K(0, 0.55, 0.45, 0.6, 0.25), snare: K(-1, 0.45, 0.45, 0.5, 0.25), chh: K(-1, 0.3, 0.4, 0.55, 0.1), ohh: K(-1, 0.6, 0.4, 0.55, 0.1), shk: K(0, 0.4, 0.4, 0.5, 0), rim: K(0, 0.45, 0.4, 0.5, 0.2), perc: K(0, 0.5, 0.4, 0.3, 0.1) } }
  };

  /* ---------- pattern builders ---------- */
  const clone = (o) => JSON.parse(JSON.stringify(o));
  HS.clone = clone;
  HS.MAXLEN = 64;
  HS.emptyDrum = (len) => {
    const d = {};
    for (const id of HS.DRUMS) d[id] = { v: new Array(64).fill(0), p: new Array(64).fill(100), r: new Array(64).fill(1) };
    return { len: len || 16, d };
  };
  HS.emptyNotes = (len) => ({ len: len || 16, n: [] });
  const VCH = { '.': 0, '-': 0, g: 38, o: 70, x: 100, X: 124 };
  const fill = (arr, str, len, map) => {
    const s = str.replace(/[\s|]/g, '');
    for (let i = 0; i < len; i++) arr[i] = map(s[i % s.length]);
  };
  function D(len, rows, prob, rat) {
    const P = HS.emptyDrum(len);
    for (const id in rows) fill(P.d[id].v, rows[id], len, (c) => VCH[c] || 0);
    if (prob) for (const id in prob) fill(P.d[id].p, prob[id], len, (c) => (c === '.' ? 100 : +c * 10));
    if (rat) for (const id in rat) fill(P.d[id].r, rat[id], len, (c) => (c === '.' ? 1 : +c));
    return P;
  }
  function N(len, str) {
    const n = [];
    str.trim().split(/\s+/).forEach((tok) => {
      const a = tok.split(':');
      const o = { p: HS.parseNote(a[2]), s: +a[0], l: +a[1], v: 100, sl: false };
      for (const f of a.slice(3)) { if (f === '~') o.sl = true; else if (f === '!') o.v = 124; else o.v = +f; }
      n.push(o);
    });
    return { len, n };
  }
  const perBar = (r, i) => (Array.isArray(r[0][0]) ? r[i % r.length] : r);
  function BL(roots, rhythm) {
    const n = [];
    roots.forEach((r, bi) => {
      const root = HS.parseNote(r);
      perBar(rhythm, bi).forEach((x) => n.push({ p: root + x[2], s: bi * 16 + x[0], l: x[1], v: x[3] || 100, sl: x[4] === '~' }));
    });
    return { len: roots.length * 16, n };
  }
  function CR(prog, rhythm, center) {
    let prev = null;
    const n = [];
    prog.forEach((c, bi) => {
      if (!c) return;
      const notes = HS.voiceChord(c, center, prev);
      prev = notes;
      perBar(rhythm, bi).forEach((x) => notes.forEach((p) => n.push({ p, s: bi * 16 + x[0], l: x[1], v: x[2] || 96, sl: false })));
    });
    return { len: prog.length * 16, n };
  }
  /* arpeggiate a progression: `order` indexes into the voiced chord stacked over two octaves */
  function ARP(prog, center, order, rate, vel) {
    let prev = null;
    const n = [];
    rate = rate || 2;
    prog.forEach((c, bi) => {
      const notes = HS.voiceChord(c, center, prev);
      prev = notes;
      const ext = notes.concat(notes.map((x) => x + 12));
      for (let k = 0, st = 0; st < 16; k++, st += rate) {
        const o = order[k % order.length];
        if (o == null || o < 0) continue;
        n.push({ p: ext[o % ext.length], s: bi * 16 + st, l: Math.max(1, rate - (rate > 1 ? 1 : 0)), v: (vel || 92) + (st % 4 === 0 ? 8 : 0), sl: false });
      }
    });
    return { len: prog.length * 16, n };
  }

  /* ---------- genre templates ---------- */
  HS.TEMPLATES = [
    {
      id: 'festival', name: 'Festival Tech House', bpm: 128, swing: 54, key: 5, scale: 'minor', kit: 'tech',
      desc: 'Grimy rolling bass, chopped vocal hooks, big claps, risers and impacts for the main stage.',
      presets: { bass: 'Grimy roller', keys: 'Organ stab', pad: 'Dark pad', lead: 'Festival pluck', vox: 'Chop cycle' }, voxKind: 'ohyeah',
      build() {
        const r1 = [[2, 1, 0, 114], [3, 1, 0, 80], [6, 1, 0, 114], [7, 1, 12, 92], [10, 1, 0, 114], [11, 1, 0, 80], [14, 1, 0, 114], [15, 1, 12, 94]];
        const r2 = [[2, 1, 0, 114], [3, 1, 0, 80], [6, 1, 0, 114], [7, 1, 12, 92], [10, 1, 0, 114], [12, 1, 3, 98], [13, 1, 5, 102], [14, 1, 7, 112]];
        const brk = ['Fm9', 'Dbmaj7', 'Ebadd9', 'Cm7'];
        return {
          drums: [
            D(16, { kick: 'x...x...x...x...', clap: '....x.......x...', snare: '....g.......g..g', chh: '.gxg.gxg.gxg.gxg', ohh: '..x...x...x...x.', shk: 'gogogogogogogogo', rim: '...o..o....o..o.', perc: '..........o..g..' }, { chh: '.8.9.8.9.8.9.8.7', perc: '..........7..5..' }, { chh: '...............2' }),
            D(16, { kick: 'x...x...x...x...', chh: '.gxg.gxg.gxg.gxg', ohh: '..x...x...x...x.' }),
            D(16, { clap: '....x.......x...', shk: 'gogogogogogogogo', ohh: '..o.......o.....', rim: '...o..o....o..o.', perc: '..........o..g..' }),
            D(16, { kick: 'x...x...x...x...', clap: '....x.......x...', chh: '.gxg.gxg.gxg....', snare: '........xoxoxxXX' }, null, { snare: '............2234' }),
            D(16, { kick: 'x...x...x...x...', clap: 'x...x...x...x...', snare: 'o.o.o.o.o.o.o.o.', chh: '.gxg.gxg.gxg.gxg' }),
            D(16, { kick: 'x...x...x...x...', clap: 'x...x...x...x...', snare: 'oooooooxxxxxXXXX' }, null, { snare: '............2222' })
          ],
          bass: [BL(['F1', 'F1'], [r1, r2]), BL(['F1'], [[2, 2, 0, 110], [6, 2, 0, 104], [10, 2, 0, 110], [14, 2, 0, 104]])],
          keys: [CR(['Fm7', 'Fm7'], [[[3, 1, 104], [10, 1, 92]], [[3, 1, 104], [8, 1, 90], [14, 1, 96]]], 62), CR(brk, [[0, 14, 84]], 62)],
          pad: [CR(brk, [[0, 16, 78]], 58)],
          lead: [N(32, '0:1:C5 2:1:C5 3:2:G#4 6:1:A#4 8:2:C5 11:1:D#5 12:2:C5 14:2:A#4 16:1:C5 18:1:C5 19:2:G#4 22:1:A#4 24:3:F4 28:2:G4')],
          vox: [
            N(16, '0:1:F4 3:1:F4 6:1:G#4 8:1:F4 10:2:C5 14:1:D#4'),
            N(32, '0:2:F4 3:1:F4 6:2:G#4 10:1:A#4 12:2:C5 16:2:F4 19:1:D#4 22:2:C#4 26:3:C4')
          ]
        };
      },
      sections: [
        ['Intro', 8, { drums: 'B', pad: 'A' }, [0.3, 0.5]],
        ['Groove', 16, { drums: 'AAAAAAAAAAAAAAAD', bass: 'A', keys: 'A', vox: '--------AAAAAAAA' }],
        ['Break', 8, { drums: 'C', keys: 'B', pad: 'A', vox: 'B' }, null, 'D'],
        ['Build', 8, { drums: 'BBBBEEEF', bass: 'B', pad: 'A', vox: 'A' }, [0.5, 0.78], '......RR'],
        ['Drop', 16, { drums: 'AAAAAAAAAAAAAAAD', bass: 'A', keys: 'A', lead: 'A', vox: 'A' }, null, 'I'],
        ['Outro', 8, { drums: 'B', bass: 'B' }, [0.5, 0.3], 'D']
      ]
    },
    {
      id: 'melodic', name: 'Melodic Vocal House', bpm: 124, swing: 52, key: 2, scale: 'minor', kit: 'deep',
      desc: 'Arpeggiated plucks, airy strings, a rolling sub and a soaring held vocal line.',
      presets: { bass: 'Rolling sub', keys: 'Big piano', pad: 'Airy strings', lead: 'Soft pluck', vox: 'Vocal hold' }, voxKind: 'ahh',
      build() {
        const prog = ['Dm9', 'Bbmaj7', 'Fadd9', 'C6'];
        const roll = [[2, 1, 0, 108], [3, 1, 0, 80], [6, 1, 0, 108], [7, 1, 12, 86], [10, 1, 0, 108], [11, 1, 0, 80], [14, 1, 0, 108], [15, 1, 12, 86]];
        return {
          drums: [
            D(16, { kick: 'x...x...x...x...', clap: '....x.......x...', chh: 'g.g.g.g.g.g.g.g.', ohh: '..x...x...x...x.', shk: 'gogogogogogogogo', rim: '......o......o..' }, { shk: '.9.9.9.9.9.9.9.8' }),
            D(16, { kick: 'x...x...x...x...', shk: 'gogogogogogogogo', ohh: '..o...o...o...o.' }),
            D(16, { shk: 'gogogogogogogogo', perc: '...o.....o..o...', rim: '......o......o..' }),
            D(16, { kick: 'x...x...x...x...', clap: '....x.......x...', shk: 'gogogogogogo....', snare: '........g.o.xxXX' }, null, { snare: '............2222' }),
            D(16, { kick: 'x...x...x...x...', clap: 'x...x...x...x...', shk: 'gogogogogogogogo', ohh: '..x...x...x...x.' }),
            D(16, { kick: 'x...x...x...x...', snare: 'o.o.o.o.xoxoxxXX', clap: 'x...x...x...x...' }, null, { snare: '............2222' })
          ],
          bass: [BL(['D2', 'A#1', 'F1', 'C2'], roll), BL(['D2', 'A#1', 'F1', 'C2'], [[0, 8, 0, 100], [8, 6, 0, 96]])],
          keys: [CR(prog, [[0, 3, 96], [6, 2, 84], [10, 3, 90]], 64), CR(prog, [[0, 15, 82]], 64)],
          pad: [CR(prog, [[0, 16, 78]], 60)],
          lead: [ARP(prog, 72, [0, 2, 1, 3, 2, 4, 3, 5], 2, 88)],
          vox: [N(64, '0:6:A4 6:2:G4 8:8:F4 16:6:D5 22:2:C5 24:8:A4 32:6:A4 38:2:G4 40:6:F4 46:2:E4 48:12:D4')]
        };
      },
      sections: [
        ['Intro', 8, { drums: 'B', pad: 'A', lead: 'A' }, [0.25, 0.5]],
        ['Groove', 16, { drums: 'AAAAAAAAAAAAAAAD', bass: 'A', lead: 'A', keys: 'A' }],
        ['Break', 8, { drums: 'C', keys: 'B', pad: 'A', vox: 'A' }, null, 'D'],
        ['Build', 8, { drums: 'BBBBEEEF', lead: 'A', pad: 'A', vox: 'A', bass: 'B' }, [0.5, 0.76], '......RR'],
        ['Drop', 16, { drums: 'AAAAAAAAAAAAAAAD', bass: 'A', keys: 'A', pad: 'A', lead: 'A', vox: 'A' }, null, 'I'],
        ['Outro', 8, { drums: 'B', lead: 'A', pad: 'A' }, [0.5, 0.25], 'D']
      ]
    },
    {
      id: 'dance', name: 'Dance-Pop House', bpm: 123, swing: 55, key: 6, scale: 'minor', kit: 'club',
      desc: 'Funky octave bass, syncopated piano, disco strings and a pitched vocal hook for the radio.',
      presets: { bass: 'Funk bass', keys: 'House piano', pad: 'Disco strings', lead: 'Supersaw', vox: 'Pitched chop' }, voxKind: 'ohyeah',
      build() {
        const prog = ['F#m7', 'Dmaj7', 'Aadd9', 'E'];
        const pr = [[0, 2, 104], [3, 2, 92], [6, 2, 98], [10, 1, 90], [12, 2, 100], [14, 2, 88]];
        return {
          drums: [
            D(16, { kick: 'x...x...x...x...', clap: '....x.......x...', chh: 'x.x.x.x.x.x.x.x.', ohh: '..x...x...x...x.', shk: 'g.g.g.g.g.g.g.g.', perc: '...o..o....o.o..' }),
            D(16, { kick: 'x...x...x...x...', chh: 'x.x.x.x.x.x.x.x.', ohh: '..x...x...x...x.' }),
            D(16, { clap: '....x.......x...', shk: 'g.g.g.g.g.g.g.g.', perc: 'x..o..x...o.x...' }),
            D(16, { kick: 'x...x...x...x...', clap: '....x.......x...', chh: 'x.x.x.x.x.x.....', snare: '........xoxoXxXX', perc: '..........o.o.oo' }),
            D(16, { kick: 'x...x...x...x...', clap: 'x...x...x...x...', chh: 'x.x.x.x.x.x.x.x.', snare: '....o.......o.o.' }),
            D(16, { kick: 'x...x...x...x...', clap: 'x...x...x...x...', snare: 'o.o.o.o.xxxxXXXX' }, null, { snare: '............2222' })
          ],
          bass: [
            BL(['F#1', 'D2', 'A1', 'E1'], [[0, 2, 0, 110], [2, 1, 12, 88], [4, 2, 0, 104], [6, 1, 12, 90], [8, 2, 0, 108], [10, 1, 12, 88], [11, 1, 10, 84], [12, 2, 0, 104], [14, 1, 12, 94]]),
            BL(['F#1', 'D2', 'A1', 'E1'], [[2, 2, 0, 100], [6, 2, 0, 96], [10, 2, 0, 100], [14, 2, 0, 96]])
          ],
          keys: [CR(prog, [pr, pr, pr, [[0, 2, 104], [3, 2, 92], [6, 4, 100], [12, 1, 90], [14, 2, 96]]], 66), CR(prog, [[0, 15, 86]], 66)],
          pad: [CR(prog, [[0, 16, 78]], 64)],
          lead: [N(64, '0:2:C#6 3:1:B5 4:2:A5 8:2:F#5 12:4:A5 16:2:A5 19:1:B5 20:4:F#5 28:2:E5 32:2:C#6 35:1:B5 36:2:A5 40:2:F#5 44:4:A5 48:2:B5 51:1:A5 52:6:G#5')],
          vox: [N(32, '0:2:C#5 2:2:C#5 4:1:B4 6:2:A4 10:2:F#4 14:2:A4 16:3:C#5 20:2:E5 22:2:C#5 26:4:B4')]
        };
      },
      sections: [
        ['Intro', 8, { drums: 'B', bass: 'B', pad: 'A' }, [0.3, 0.5]],
        ['Verse', 16, { drums: 'AAAAAAAAAAAAAAAD', bass: 'A', keys: 'A', vox: '--------A' }],
        ['Pre', 8, { drums: 'EEEEEEEF', keys: 'B', pad: 'A', vox: 'A' }, [0.5, 0.72], '......RR'],
        ['Chorus', 16, { drums: 'AAAAAAAAAAAAAAAD', bass: 'A', keys: 'A', pad: 'A', lead: 'A', vox: 'A' }, null, 'I'],
        ['Break', 8, { drums: 'C', keys: 'B', pad: 'A', vox: 'A' }, null, 'D'],
        ['Outro', 8, { drums: 'B', bass: 'B', keys: 'A' }, [0.5, 0.3]]
      ]
    },
    {
      id: 'bigroom', name: 'Big Room', bpm: 128, swing: 50, key: 4, scale: 'minor', kit: 'tech',
      desc: 'A long snare-roll build, supersaw stabs, shouted vocal hits and a huge impact on the drop.',
      presets: { bass: 'Deep sub', keys: 'Chord stab', pad: 'Supersaw pad', lead: 'Supersaw', vox: 'Pitched chop' }, voxKind: 'hey',
      build() {
        const prog = ['Em', 'Cmaj7', 'G', 'D'];
        return {
          drums: [
            D(16, { kick: 'x...x...x...x...', clap: '....x.......x...', snare: '....o.......o...', ohh: '..x...x...x...x.', chh: 'g.g.g.g.g.g.g.g.' }),
            D(16, { kick: 'x...x...x...x...', ohh: '..o...o...o...o.' }),
            D(16, { clap: '....x.......x...', chh: 'g.g.g.g.g.g.g.g.' }),
            D(16, { kick: 'x...x...x...x...', clap: '....x.......x...', snare: '........xxxxXXXX' }, null, { snare: '........22224444' }),
            D(16, { kick: 'x...x...x...x...', snare: 'x...x...x...x...' }),
            D(16, { kick: 'x...x...x...x...', snare: 'x.x.x.x.x.x.x.x.' }),
            D(16, { snare: 'xxxxxxxxxxxxXXXX' }, null, { snare: '2222222244444444' })
          ],
          bass: [BL(['E2', 'E2', 'C2', 'D2'], [[2, 2, 0, 112], [6, 2, 0, 108], [10, 2, 0, 112], [14, 2, 0, 108]])],
          keys: [CR(prog, [[2, 1, 100], [6, 1, 96], [10, 1, 100], [14, 1, 96]], 64)],
          pad: [CR(prog, [[0, 16, 80]], 62)],
          lead: [
            N(32, '0:1:E5 1:1:E5 3:1:E5 4:2:G5 6:1:E5 8:2:D5 10:1:E5 12:2:B4 14:2:D5 16:1:E5 17:1:E5 19:1:E5 20:2:G5 22:1:A5 24:2:B5 26:1:A5 28:2:G5 30:2:F#5'),
            N(64, '0:8:E5 8:8:G5 16:8:E5 24:8:D5 32:8:E5 40:8:G5 48:8:B5 56:8:A5')
          ],
          vox: [N(16, '0:2:C4 8:2:C4'), N(16, '12:3:C4')]
        };
      },
      sections: [
        ['Intro', 8, { drums: 'B', bass: 'A' }, [0.3, 0.5]],
        ['Breakdown', 16, { drums: '--------CCCCCCCC', pad: 'A', lead: 'B' }, [0.5, 0.5], 'D'],
        ['Build', 8, { drums: 'EEEFFFGG', pad: 'A', lead: 'B', vox: '---B---B' }, [0.5, 0.82], '.....RRR'],
        ['Drop', 16, { drums: 'AAAAAAAAAAAAAAAD', bass: 'A', keys: 'A', lead: 'A', vox: 'A' }, null, 'I.......I'],
        ['Break', 8, { drums: 'C', pad: 'A', keys: 'A' }, null, 'D'],
        ['Outro', 8, { drums: 'B', bass: 'A' }, [0.5, 0.3]]
      ]
    },
    {
      id: 'deep', name: 'Deep House', bpm: 122, swing: 56, key: 9, scale: 'minor', kit: 'deep',
      desc: 'Warm e-piano chords, a rounded sub, shuffled shakers and congas.',
      presets: { bass: 'Deep sub', keys: 'Deep e-piano', pad: 'Warm pad', lead: 'Soft pluck', vox: 'Pitched chop' }, voxKind: 'ooh',
      build() {
        const prog = ['Am9', 'Fmaj9', 'G69', 'Em7'];
        const kr = [[0, 3, 100], [6, 2, 86], [10, 4, 92]];
        return {
          drums: [
            D(16, { kick: 'x...x...x...x...', clap: '....x.......x...', ohh: '..x...x...x...x.', shk: 'goxogoxogoxogoxo', rim: '...o.....o....g.', perc: '.......o..o...g.' }, { perc: '..............6.' }),
            D(16, { kick: 'x...x...x...x...', ohh: '..x...x...x...x.', shk: 'goxogoxogoxogoxo' }),
            D(16, { clap: '............x...', ohh: '..o.......o.....', shk: 'goxogoxogoxogoxo', rim: '...o.....o....g.', perc: '.......o..o...g.' }),
            D(16, { kick: 'x...x...x...x...', clap: '....x.......x...', ohh: '..x...x...x.....', shk: 'goxogoxogoxogoxo', snare: '........g.o.xxXX', perc: '.......o..o.....' }, null, { snare: '..............22' })
          ],
          bass: [
            BL(['A1', 'F1', 'G1', 'E1'], [[0, 3, 0, 104], [3, 2, 0, 92], [6, 2, 12, 96], [10, 3, 0, 104], [14, 2, 7, 90]]),
            BL(['A1', 'F1', 'G1', 'E1'], [[2, 2, 0, 100], [6, 2, 0, 96], [10, 2, 0, 100], [14, 2, 0, 96]])
          ],
          keys: [CR(prog, [kr, kr, kr, [[0, 3, 100], [6, 2, 86], [10, 2, 90], [13, 3, 94]]], 64), CR(prog, [[0, 15, 84]], 64)],
          pad: [CR(prog, [[0, 16, 80]], 60)],
          lead: [N(64, '0:2:E5 3:1:G5 4:2:A5 8:2:G5 11:3:E5 16:2:D5 19:1:E5 20:4:C5 26:2:D5 32:2:E5 35:1:G5 36:2:A5 40:2:C6 43:3:B5 48:2:A5 51:1:G5 52:4:E5 60:2:D5')],
          vox: [N(32, '4:2:E4 8:4:C4 14:1:D4 20:2:D4 24:6:E4')]
        };
      },
      sections: [
        ['Intro', 8, { drums: 'B', pad: 'A' }, [0.22, 0.5]],
        ['Groove', 16, { drums: 'AAAAAAAAAAAAAAAD', bass: 'A', keys: 'A', vox: '--------AAAAAAAA' }],
        ['Break', 8, { drums: 'C', keys: 'B', pad: 'A', lead: 'A' }, null, 'D'],
        ['Build', 8, { drums: 'BBBBBBBD', bass: 'B', keys: 'A', pad: 'A', vox: 'A' }, [0.5, 0.74], '.......R'],
        ['Drop', 16, { drums: 'AAAAAAAAAAAAAAAD', bass: 'A', keys: 'A', pad: 'A', lead: 'A', vox: 'A' }, null, 'I'],
        ['Outro', 8, { drums: 'B', keys: 'B' }, [0.5, 0.25]]
      ]
    },
    {
      id: 'tech', name: 'Tech House', bpm: 126, swing: 54, key: 7, scale: 'minor', kit: 'tech',
      desc: 'Rolling sub bass, dub stabs, busy hats with chance and ratchets.',
      presets: { bass: 'Rolling sub', keys: 'Dub chord', pad: 'Dark pad', lead: 'Hollow vox', vox: 'Stutter' }, voxKind: 'hey',
      build() {
        const r1 = [[2, 1, 0, 112], [3, 1, 0, 78], [6, 1, 0, 112], [7, 1, 12, 92], [10, 1, 0, 112], [11, 1, 0, 78], [14, 1, 0, 112], [15, 1, 10, 92]];
        const r2 = [[2, 1, 0, 112], [3, 1, 0, 78], [6, 1, 0, 112], [7, 1, 12, 92], [10, 1, 0, 112], [12, 1, 3, 96], [14, 1, 5, 110], [15, 1, 7, 100]];
        const brk = ['Gm9', 'Ebmaj7', 'Cm9', 'Dm7'];
        return {
          drums: [
            D(16, { kick: 'x...x...x...x...', clap: '....x.......x...', snare: '....g.......g..g', chh: 'xgxgxgxgxgxgxgxx', ohh: '..x...x...x...x.', rim: '..o..o....o.....', perc: '......o.......o.' }, { chh: '.8.8.8.8.8.8.8.7', perc: '......7.......5.' }, { chh: '...............2' }),
            D(16, { kick: 'x...x...x...x...', chh: 'xgxgxgxgxgxgxgxg', ohh: '..x...x...x...x.' }),
            D(16, { clap: '....x.......x...', chh: 'xgxgxgxgxgxgxgxg', ohh: '..o...o...o...o.', rim: '..o..o....o.....', perc: '......o.......o.' }),
            D(16, { kick: 'x...x...x...x...', clap: '....x.......x...', chh: 'xgxgxgxgxgxgxgxg', ohh: '..x...x.........', snare: '........xoxoxxXX' }, null, { snare: '............2234' })
          ],
          bass: [BL(['G1', 'G1'], [r1, r2]), BL(['G1'], [[2, 2, 0, 110], [6, 2, 0, 104], [10, 2, 0, 110], [14, 2, 0, 104]])],
          keys: [CR(['Gm9', 'Gm9'], [[[3, 1, 104], [10, 1, 92]], [[3, 1, 104], [8, 1, 90], [14, 1, 96]]], 62), CR(brk, [[0, 14, 84]], 62)],
          pad: [CR(brk, [[0, 16, 78]], 58)],
          lead: [N(32, '0:1:D5 2:1:F5 3:2:G5 7:1:F5 10:2:D5 16:1:D5 18:1:F5 19:1:G5 20:2:A#5 23:1:A5 26:3:G5')],
          vox: [N(16, '0:1:C4 1:1:C4 6:1:C4 10:1:C#4 11:1:C#4 14:1:C4')]
        };
      },
      sections: [
        ['Intro', 8, { drums: 'B' }, [0.3, 0.5]],
        ['Groove', 16, { drums: 'AAAAAAAD', bass: 'A', keys: 'A', vox: '---A' }],
        ['Break', 8, { drums: 'C', pad: 'A', keys: 'B' }, null, 'D'],
        ['Build', 8, { drums: 'BBBBBBBD', bass: 'B', pad: 'A', vox: '----AAAA' }, [0.5, 0.76], '......RR'],
        ['Drop', 16, { drums: 'AAAAAAAD', bass: 'A', keys: 'A', lead: 'A', vox: '-A-A' }, null, 'I'],
        ['Outro', 8, { drums: 'B', bass: 'B' }, [0.5, 0.3]]
      ]
    },
    {
      id: 'chicago', name: 'Chicago Piano', bpm: 120, swing: 52, key: 0, scale: 'major', kit: 'club',
      desc: 'Syncopated piano stabs, octave organ bass and a bell hook.',
      presets: { bass: 'Organ bass', keys: 'House piano', pad: 'Airy strings', lead: 'Bell' },
      build() {
        const prog = ['Am7', 'Fmaj7', 'C', 'G'];
        const pr = [[0, 2, 104], [3, 2, 92], [6, 2, 98], [10, 1, 90], [12, 2, 100], [14, 2, 88]];
        return {
          drums: [
            D(16, { kick: 'x...x...x...x...', clap: '....x.......x...', snare: '....o.......o...', chh: 'x.xgx.xgx.xgx.xg', ohh: '..x...x...x...x.' }),
            D(16, { kick: 'x...x...x...x...', chh: 'x.xgx.xgx.xgx.xg', ohh: '..x...x...x...x.' }),
            D(16, { clap: '....x.......x...', chh: 'x.xgx.xgx.xgx.xg', ohh: '..o...o...o...o.', perc: 'x..o..x...o.x...' }),
            D(16, { kick: 'x...x...x...x...', clap: '....x.......x...', chh: 'x.xgx.xgx.xg....', snare: '....o...xoxoXxXX', perc: '..........o.o.oo' })
          ],
          bass: [
            BL(['A1', 'F1', 'C2', 'G1'], [[0, 2, 0, 110], [2, 1, 12, 90], [4, 2, 0, 104], [6, 1, 12, 90], [8, 2, 0, 108], [10, 1, 12, 90], [12, 2, 0, 104], [14, 1, 12, 92]]),
            BL(['A1', 'F1', 'C2', 'G1'], [[2, 2, 0, 100], [6, 2, 0, 96], [10, 2, 0, 100], [14, 2, 0, 96]])
          ],
          keys: [CR(prog, [pr, pr, pr, [[0, 2, 104], [3, 2, 92], [6, 4, 100], [12, 1, 90], [14, 2, 96]]], 67), CR(prog, [[0, 15, 86]], 67)],
          pad: [CR(prog, [[0, 16, 78]], 64)],
          lead: [N(64, '0:2:E5 2:2:D5 4:4:C5 10:2:G4 12:4:A4 16:2:C5 18:2:A4 20:4:G4 28:2:E4 32:2:E5 34:2:D5 36:4:C5 42:2:D5 44:4:E5 48:2:D5 50:2:C5 52:6:G4')]
        };
      },
      sections: [
        ['Intro', 8, { drums: 'B', bass: 'B' }, [0.3, 0.5]],
        ['Piano', 16, { drums: 'AAAAAAAD', bass: 'A', keys: 'A' }],
        ['Break', 8, { drums: 'C', keys: 'B', pad: 'A' }],
        ['Build', 8, { drums: 'BBBBBBBD', keys: 'A', pad: 'A' }, [0.5, 0.72]],
        ['Anthem', 16, { drums: 'AAAAAAAD', bass: 'A', keys: 'A', pad: 'A', lead: 'A' }],
        ['Outro', 8, { drums: 'B', bass: 'A' }, [0.5, 0.3]]
      ]
    },
    {
      id: 'acid', name: 'Acid House', bpm: 124, swing: 52, key: 9, scale: 'minor', kit: 'raw',
      desc: 'A squelchy acid line with slides and accents over a raw kit.',
      presets: { bass: 'Acid line', keys: 'Dub chord', pad: 'Dark pad', lead: 'Saw lead' },
      build() {
        return {
          drums: [
            D(16, { kick: 'x...x...x...x...', clap: '....x.......x...', chh: 'xgogxgogxgogxgog', ohh: '..x...x...x...x.', rim: '.......o......o.' }),
            D(16, { kick: 'x...x...x...x...', chh: 'xgogxgogxgogxgog' }),
            D(16, { clap: '....x.......x...', chh: 'xgogxgogxgogxgog', ohh: '..x...x...x...x.', rim: '.......o......o.' }),
            D(16, { kick: 'x...x...x...x...', clap: '....x.......x...', chh: 'xgogxgogxgog....', snare: 'g.g.o.o.x.x.xxXX' }, null, { snare: '............2233' })
          ],
          bass: [
            N(16, '0:1:A1:! 1:1:A1 2:1:A2 3:1:A1:~ 4:1:C2 5:1:A1 6:1:D#2:! 7:1:E2:~ 8:1:A1 10:1:G2:! 11:1:A2:~ 12:1:A1 13:1:C2 14:1:A2:! 15:1:G2:~'),
            N(32, '0:1:A1:! 2:1:A1 3:1:C2:~ 4:1:A1 6:1:A2:! 8:1:A1 9:1:G1 10:1:A1:~ 12:1:E2:! 13:1:D2:~ 14:1:C2 16:1:A1:! 17:1:A1 18:1:A2 19:1:G2:~ 20:1:E2 22:1:A1:! 24:1:C2 25:1:D2:~ 26:1:D#2 27:1:E2:~ 28:1:A1:! 30:1:G2 31:1:A2:~')
          ],
          keys: [CR(['Am7', 'Am7'], [[[0, 1, 100], [3, 1, 80]], [[6, 1, 92]]], 62)],
          pad: [CR(['Am', 'Am', 'F', 'G'], [[0, 16, 76]], 57)],
          lead: []
        };
      },
      sections: [
        ['Intro', 8, { drums: 'B', bass: 'B' }, [0.2, 0.5]],
        ['Acid', 16, { drums: 'AAAAAAAD', bass: 'A' }],
        ['Break', 8, { drums: 'C', pad: 'A', keys: 'A' }],
        ['Build', 8, { drums: 'BBBBBBBD', bass: 'B', pad: 'A' }, [0.5, 0.75]],
        ['Peak', 16, { drums: 'AAAAAAAD', bass: 'B', keys: 'A', pad: 'A' }],
        ['Outro', 8, { drums: 'B', bass: 'A' }, [0.5, 0.25]]
      ]
    },
    {
      id: 'garage', name: 'UK Garage', bpm: 132, swing: 64, key: 0, scale: 'minor', kit: 'club',
      desc: 'Shuffled two-step drums, a Reese bass and minor-ninth e-piano.',
      presets: { bass: 'Reese', keys: 'Deep e-piano', pad: 'Warm pad', lead: 'Hollow vox', vox: 'Chop cycle' }, voxKind: 'ooh',
      build() {
        const prog = ['Cm9', 'Abmaj7', 'Fm9', 'G7sus4'];
        return {
          drums: [
            D(32, { kick: 'x.........x.....x......x..x.....', snare: '....x.......x.......x.......x...', clap: '....x.......x.......x.......x...', chh: 'x.gxx.g.x.gxx.g.', shk: 'g.g.g.g.g.g.g.g.', rim: '...g......g....g...g......g..g..' }),
            D(32, { kick: 'x.........x.....x......x..x.....', chh: 'x.gxx.g.x.gxx.g.' }),
            D(16, { snare: '....x.......x...', clap: '....x.......x...', chh: 'x.gxx.g.x.gxx.g.', shk: 'g.g.g.g.g.g.g.g.', rim: '...g......g....g' }),
            D(16, { kick: 'x.........x.....', snare: '....x.......xoxx', clap: '....x.......x...', chh: 'x.gxx.g.x.gxx.g.' }, null, { snare: '.............23.' })
          ],
          bass: [
            BL(['C2', 'G#1', 'F1', 'G1'], [[0, 3, 0, 110], [5, 1, 0, 86], [6, 2, 12, 100], [10, 2, 0, 104], [13, 3, 7, 94]]),
            BL(['C2', 'G#1', 'F1', 'G1'], [[0, 6, 0, 100], [8, 6, 0, 100]])
          ],
          keys: [CR(prog, [[0, 3, 100], [6, 1, 84], [7, 2, 92], [11, 3, 96]], 64), CR(prog, [[0, 15, 84]], 64)],
          pad: [CR(prog, [[0, 16, 78]], 60)],
          lead: [N(32, '0:1:G5 1:1:G5 3:2:D#5 6:1:F5 8:2:G5 11:1:A#5 12:2:G5 16:1:C6 18:2:A#5 22:1:G5 24:3:F5 28:2:D#5')],
          vox: [N(16, '0:1:G4 3:1:D#4 6:2:F4 10:1:G4 12:2:A#4')]
        };
      },
      sections: [
        ['Intro', 8, { drums: 'B', pad: 'A' }, [0.3, 0.5]],
        ['Verse', 16, { drums: 'AAAAAAAD', bass: 'A', keys: 'A' }],
        ['Break', 8, { drums: 'C', keys: 'B', pad: 'A', lead: 'A' }],
        ['Build', 8, { drums: 'BBBBBBBD', bass: 'B', pad: 'A' }, [0.5, 0.74]],
        ['Drop', 16, { drums: 'AAAAAAAD', bass: 'A', keys: 'A', lead: 'A', vox: 'A' }, null, 'I'],
        ['Outro', 8, { drums: 'B', keys: 'B' }, [0.5, 0.28]]
      ]
    },
    {
      id: 'empty', name: 'Empty project', bpm: 124, swing: 54, key: 9, scale: 'minor', kit: 'club',
      desc: 'A four-to-the-floor kick and blank patterns to start from scratch.',
      presets: { bass: 'Deep sub', keys: 'Chord stab', pad: 'Warm pad', lead: 'Soft pluck' },
      build() { return { drums: [D(16, { kick: 'x...x...x...x...' })], bass: [], keys: [], pad: [], lead: [], vox: [] }; },
      sections: [['Loop', 16, { drums: 'A' }]]
    }
  ];

  /* ---------- mixer & project defaults ---------- */
  HS.defaultMixer = function (over) {
    const base = { vol: -10, pan: 0, lc: 20, lo: 0, mid: 0, hi: 0, rev: 0, del: 0, sc: 0, mute: false, solo: false };
    const def = {
      kick: { vol: -10 }, clap: { vol: -14, rev: 0.22 }, snare: { vol: -16, rev: 0.15 }, chh: { vol: -20, lc: 300, pan: 0.12 },
      ohh: { vol: -19, lc: 300, pan: -0.1, sc: 0.25 }, shk: { vol: -21, lc: 400, pan: 0.25, rev: 0.1 },
      rim: { vol: -18, pan: -0.25, rev: 0.15, del: 0.12 }, perc: { vol: -17, pan: 0.3, rev: 0.15, del: 0.08 },
      bass: { vol: -13, sc: 0.85 }, keys: { vol: -15, lc: 160, rev: 0.22, del: 0.12, sc: 0.55 },
      pad: { vol: -16, lc: 220, rev: 0.35, sc: 0.75 }, lead: { vol: -13, lc: 250, rev: 0.28, del: 0.22, sc: 0.4 },
      vox: { vol: -12, lc: 180, rev: 0.25, del: 0.18, sc: 0.35 }, fx: { vol: -14, rev: 0.3, sc: 0 }
    };
    const m = {};
    for (const id of HS.CHANNELS) m[id] = Object.assign({}, base, def[id], over && over[id]);
    m.master = { vol: 0, filter: 0.5, glue: 0.35, drive: 0.2, ceil: -0.3 };
    return m;
  };
  HS.defaultFx = () => ({ revSize: 0.55, revDamp: 0.5, revPre: 0.02, revRet: -4, delDiv: 1, delFb: 0.38, delTone: 0.55, delRet: -7 });

  function buildArr(T) {
    const len = T.sections.reduce((a, s) => a + s[1], 0);
    const arr = { len, tracks: {}, filt: new Array(len).fill(null), fx: new Array(len).fill(''), sections: [], loop: [0, Math.min(8, len)], start: 0, brush: {} };
    HS.TRACKS.forEach((t) => { arr.tracks[t] = new Array(len).fill(-1); arr.brush[t] = 0; });
    let b = 0;
    for (const [name, bars, map, auto, fx] of T.sections) {
      if (fx) for (let i = 0; i < Math.min(bars, fx.length); i++) arr.fx[b + i] = /^[RID]$/.test(fx[i]) ? fx[i] : '';
      arr.sections.push({ name, start: b, bars });
      for (const t of HS.TRACKS) {
        const s = map[t];
        if (!s) continue;
        for (let i = 0; i < bars; i++) { const c = s[i % s.length]; arr.tracks[t][b + i] = c === '-' ? -1 : c.charCodeAt(0) - 65; }
      }
      if (auto) for (let i = 0; i < bars; i++) arr.filt[b + i] = +(auto[0] + (auto[1] - auto[0]) * (bars > 1 ? i / (bars - 1) : 0)).toFixed(3);
      b += bars;
    }
    return arr;
  }
  HS.buildArrangement = (tid) => buildArr(HS.TEMPLATES.find((t) => t.id === tid) || HS.TEMPLATES[0]);

  HS.newProject = function (tid) {
    const T = HS.TEMPLATES.find((t) => t.id === tid) || HS.TEMPLATES[0];
    const built = T.build();
    const P = {
      v: 1, name: T.id === 'empty' ? 'Untitled' : T.name + ' sketch', tpl: T.id, bpm: T.bpm, swing: T.swing, key: T.key, scale: T.scale,
      kitName: T.kit, kit: clone(HS.KITS[T.kit].v), drums: { pats: [] }, synths: {}, mixer: HS.defaultMixer(), fx: HS.defaultFx(),
      sc: { depth: 0.72, rel: 0.2, src: 'kick' }, arr: buildArr(T), sel: { slot: {} }, mode: 'pattern', loopOn: false, metro: false
    };
    for (let i = 0; i < 8; i++) P.drums.pats.push(built.drums[i] ? clone(built.drums[i]) : HS.emptyDrum(16));
    for (const s of HS.SYNTHS) {
      const pats = [];
      for (let i = 0; i < 8; i++) pats.push(built[s] && built[s][i] ? clone(built[s][i]) : HS.emptyNotes(16));
      if (s === 'vox') {
        const pr = T.presets.vox || 'Pitched chop';
        P.synths.vox = { preset: pr, p: HS.voxPresetParams(pr), pats, sample: HS.genSample(T.voxKind || 'ohyeah') };
      } else P.synths[s] = { preset: T.presets[s], p: HS.presetParams(T.presets[s]), pats };
    }
    HS.TRACKS.forEach((t) => (P.sel.slot[t] = 0));
    return P;
  };

  /* repair projects loaded from storage or files */
  HS.normalize = function (P) {
    const D0 = HS.newProject('empty');
    if (!P || typeof P !== 'object' || !P.drums || !P.synths) return HS.newProject(HS.TEMPLATES[0].id);
    for (const k of ['bpm', 'swing', 'key', 'scale', 'kitName', 'mode', 'loopOn', 'metro', 'name']) if (P[k] == null) P[k] = D0[k];
    P.bpm = Math.min(200, Math.max(60, +P.bpm || 124));
    P.kit = Object.assign(clone(HS.KITS.club.v), P.kit || {});
    P.mixer = P.mixer || {};
    const dm = HS.defaultMixer();
    for (const id in dm) P.mixer[id] = Object.assign({}, dm[id], P.mixer[id]);
    P.fx = Object.assign(HS.defaultFx(), P.fx);
    P.sc = Object.assign({ depth: 0.72, rel: 0.2, src: 'kick' }, P.sc);
    P.drums.pats = P.drums.pats || [];
    for (let i = 0; i < 8; i++) {
      const p = P.drums.pats[i] || HS.emptyDrum(16);
      for (const id of HS.DRUMS) if (!p.d[id]) p.d[id] = HS.emptyDrum(16).d[id];
      P.drums.pats[i] = p;
    }
    for (const s of HS.SYNTHS) {
      const S = (P.synths[s] = P.synths[s] || { preset: s === 'vox' ? 'Pitched chop' : 'Init', pats: [] });
      S.p = Object.assign({}, s === 'vox' ? HS.VOX_DEF : HS.SYNTH_DEF, S.p);
      S.pats = S.pats || [];
      for (let i = 0; i < 8; i++) S.pats[i] = S.pats[i] || HS.emptyNotes(16);
      if (s === 'vox') {
        const sm = S.sample;
        const ok = sm && typeof sm === 'object' && (sm.src === 'gen' ? HS.VOX_KINDS.some((k) => k.id === sm.kind) : typeof sm.data === 'string' && sm.data.length > 64);
        if (!ok) S.sample = HS.genSample('ohyeah');
        else if (!S.sample.name) S.sample.name = S.sample.src === 'gen' ? HS.voxKindName(S.sample.kind) : 'Sample';
      }
    }
    const A0 = P.arr || D0.arr;
    A0.len = Math.max(4, Math.min(256, A0.len || 16));
    A0.tracks = A0.tracks || {};
    A0.brush = A0.brush || {};
    for (const t of HS.TRACKS) {
      const a = A0.tracks[t] || [];
      A0.tracks[t] = Array.from({ length: A0.len }, (_, i) => (a[i] == null ? -1 : a[i]));
      if (A0.brush[t] == null) A0.brush[t] = 0;
    }
    A0.filt = Array.from({ length: A0.len }, (_, i) => (A0.filt && A0.filt[i] != null ? A0.filt[i] : null));
    A0.fx = Array.from({ length: A0.len }, (_, i) => (A0.fx && /^[RID]$/.test(A0.fx[i]) ? A0.fx[i] : ''));
    A0.sections = A0.sections || [];
    A0.loop = A0.loop || [0, Math.min(8, A0.len)];
    A0.start = A0.start || 0;
    P.arr = A0;
    P.sel = P.sel || { slot: {} };
    P.sel.slot = P.sel.slot || {};
    for (const t of HS.TRACKS) if (P.sel.slot[t] == null) P.sel.slot[t] = 0;
    return P;
  };

  HS.getPat = (P, tr, slot) => (tr === 'drums' ? P.drums.pats[slot] : P.synths[tr].pats[slot]);
  HS.patHas = (P, tr, slot) => {
    const p = HS.getPat(P, tr, slot);
    if (!p) return false;
    if (tr !== 'drums') return p.n.length > 0;
    return HS.DRUMS.some((id) => p.d[id].v.slice(0, p.len).some((v) => v > 0));
  };
})();
