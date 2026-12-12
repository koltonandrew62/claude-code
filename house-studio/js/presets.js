/* Warehouse — music theory, sound presets, drum kits and the project model */
(function () {
  'use strict';
  const HS = (window.HS = window.HS || {});

  /* ---------- tracks & channels ---------- */
  HS.DRUMS = ['kick', 'clap', 'snare', 'chh', 'ohh', 'ride', 'shk', 'rim', 'perc', 'tom'];
  HS.DRUM_NAMES = { kick: 'Kick', clap: 'Clap', snare: 'Snare', chh: 'Closed hat', ohh: 'Open hat', ride: 'Ride', shk: 'Shaker', rim: 'Rim', perc: 'Conga', tom: 'Tom' };
  HS.DRUM_SHORT = { kick: 'Kick', clap: 'Clap', snare: 'Snare', chh: 'C.Hat', ohh: 'O.Hat', ride: 'Ride', shk: 'Shaker', rim: 'Rim', perc: 'Conga', tom: 'Tom' };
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
    club: { name: 'Club 909-style', v: { kick: K(0, 0.5, 0.55, 0.45, 0.28), clap: K(0, 0.45, 0.5, 0.5, 0.1), snare: K(0, 0.4, 0.5, 0.6, 0.15), chh: K(0, 0.22, 0.55, 0.45, 0), ohh: K(0, 0.5, 0.55, 0.45, 0), ride: K(0, 0.55, 0.5, 0.4, 0), shk: K(0, 0.35, 0.5, 0.5, 0), rim: K(0, 0.4, 0.5, 0.5, 0.1), perc: K(2, 0.4, 0.5, 0.3, 0), tom: K(0, 0.5, 0.5, 0.4, 0.1) } },
    deep: { name: 'Deep & round', v: { kick: K(-1, 0.62, 0.35, 0.18, 0.12), clap: K(-1, 0.5, 0.35, 0.55, 0), snare: K(0, 0.35, 0.4, 0.5, 0), chh: K(0, 0.25, 0.35, 0.5, 0), ohh: K(0, 0.42, 0.4, 0.5, 0), ride: K(-1, 0.65, 0.35, 0.3, 0), shk: K(0, 0.3, 0.35, 0.6, 0), rim: K(0, 0.35, 0.45, 0.4, 0), perc: K(0, 0.5, 0.5, 0.25, 0), tom: K(-2, 0.6, 0.35, 0.3, 0) } },
    tech: { name: 'Tech punch', v: { kick: K(1, 0.42, 0.7, 0.6, 0.45), clap: K(1, 0.38, 0.6, 0.4, 0.2), snare: K(2, 0.3, 0.6, 0.7, 0.2), chh: K(1, 0.18, 0.65, 0.4, 0), ohh: K(1, 0.4, 0.65, 0.4, 0), ride: K(1, 0.5, 0.65, 0.5, 0), shk: K(0, 0.28, 0.6, 0.5, 0), rim: K(2, 0.3, 0.6, 0.6, 0.2), perc: K(4, 0.35, 0.6, 0.4, 0.1), tom: K(2, 0.4, 0.6, 0.5, 0.15) } },
    raw: { name: 'Raw & dusty', v: { kick: K(-2, 0.85, 0.3, 0.1, 0.2), clap: K(0, 0.55, 0.45, 0.6, 0.25), snare: K(-1, 0.45, 0.45, 0.5, 0.25), chh: K(-1, 0.3, 0.4, 0.55, 0.1), ohh: K(-1, 0.6, 0.4, 0.55, 0.1), ride: K(-1, 0.7, 0.4, 0.5, 0.1), shk: K(0, 0.4, 0.4, 0.5, 0), rim: K(0, 0.45, 0.4, 0.5, 0.2), perc: K(0, 0.5, 0.4, 0.3, 0.1), tom: K(-2, 0.55, 0.4, 0.4, 0.2) } },
    garage: { name: 'Garage crisp', v: { kick: K(0, 0.45, 0.6, 0.55, 0.25), clap: K(1, 0.35, 0.6, 0.45, 0.1), snare: K(3, 0.32, 0.7, 0.75, 0.2), chh: K(2, 0.14, 0.7, 0.5, 0), ohh: K(2, 0.35, 0.7, 0.5, 0), ride: K(2, 0.5, 0.7, 0.45, 0), shk: K(1, 0.22, 0.65, 0.4, 0), rim: K(3, 0.3, 0.6, 0.6, 0.1), perc: K(3, 0.35, 0.6, 0.35, 0), tom: K(1, 0.45, 0.55, 0.4, 0.1) } },
    afro: { name: 'Organic afro', v: { kick: K(-1, 0.55, 0.4, 0.25, 0.12), clap: K(-1, 0.5, 0.4, 0.6, 0), snare: K(-2, 0.4, 0.4, 0.5, 0), chh: K(-1, 0.2, 0.4, 0.5, 0), ohh: K(-1, 0.4, 0.4, 0.5, 0), ride: K(-2, 0.6, 0.35, 0.35, 0), shk: K(0, 0.32, 0.45, 0.6, 0), rim: K(-2, 0.45, 0.35, 0.35, 0), perc: K(0, 0.55, 0.45, 0.35, 0), tom: K(-3, 0.65, 0.4, 0.35, 0.05) } },
    festival: { name: 'Festival stomp', v: { kick: K(-1, 0.65, 0.7, 0.65, 0.6), clap: K(0, 0.55, 0.55, 0.55, 0.3), snare: K(0, 0.5, 0.6, 0.75, 0.3), chh: K(1, 0.2, 0.65, 0.5, 0.05), ohh: K(1, 0.55, 0.6, 0.5, 0.05), ride: K(1, 0.6, 0.6, 0.5, 0), shk: K(0, 0.3, 0.6, 0.5, 0), rim: K(1, 0.35, 0.55, 0.55, 0.15), perc: K(2, 0.4, 0.55, 0.35, 0.1), tom: K(-1, 0.6, 0.55, 0.55, 0.25) } },
    bass: { name: 'Bass house grit', v: { kick: K(0, 0.48, 0.65, 0.6, 0.55), clap: K(0, 0.4, 0.55, 0.45, 0.25), snare: K(1, 0.32, 0.6, 0.7, 0.3), chh: K(1, 0.16, 0.6, 0.45, 0.1), ohh: K(1, 0.38, 0.6, 0.45, 0.1), ride: K(1, 0.5, 0.6, 0.45, 0.05), shk: K(0, 0.26, 0.55, 0.5, 0), rim: K(2, 0.3, 0.6, 0.65, 0.3), perc: K(2, 0.35, 0.55, 0.45, 0.2), tom: K(0, 0.45, 0.55, 0.5, 0.3) } },
    disco: { name: 'Disco room', v: { kick: K(-1, 0.45, 0.45, 0.35, 0.15), clap: K(0, 0.5, 0.45, 0.55, 0.05), snare: K(-1, 0.45, 0.45, 0.55, 0.1), chh: K(0, 0.26, 0.45, 0.55, 0), ohh: K(0, 0.55, 0.5, 0.55, 0), ride: K(-1, 0.65, 0.45, 0.4, 0), shk: K(0, 0.38, 0.45, 0.55, 0), rim: K(0, 0.4, 0.45, 0.5, 0.05), perc: K(1, 0.5, 0.5, 0.3, 0), tom: K(-2, 0.6, 0.45, 0.35, 0.05) } },
    minimal: { name: 'Micro minimal', v: { kick: K(1, 0.35, 0.6, 0.5, 0.2), clap: K(2, 0.3, 0.6, 0.35, 0), snare: K(3, 0.22, 0.6, 0.5, 0), chh: K(2, 0.1, 0.7, 0.35, 0), ohh: K(2, 0.28, 0.7, 0.35, 0), ride: K(2, 0.45, 0.7, 0.4, 0), shk: K(2, 0.18, 0.7, 0.35, 0), rim: K(4, 0.2, 0.75, 0.7, 0), perc: K(5, 0.25, 0.65, 0.45, 0), tom: K(3, 0.3, 0.6, 0.5, 0) } }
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

  /* ---------- mixer & project defaults ---------- */
  HS.defaultMixer = function (over) {
    const base = { vol: -10, pan: 0, lc: 20, lo: 0, mid: 0, hi: 0, rev: 0, del: 0, sc: 0, mute: false, solo: false };
    const def = {
      kick: { vol: -10 }, clap: { vol: -14, rev: 0.22 }, snare: { vol: -16, rev: 0.15 }, chh: { vol: -20, lc: 300, pan: 0.12 },
      ohh: { vol: -19, lc: 300, pan: -0.1, sc: 0.25 }, ride: { vol: -19, lc: 400, pan: -0.18, rev: 0.12, sc: 0.2 }, shk: { vol: -21, lc: 400, pan: 0.25, rev: 0.1 },
      rim: { vol: -18, pan: -0.25, rev: 0.15, del: 0.12 }, perc: { vol: -17, pan: 0.3, rev: 0.15, del: 0.08 }, tom: { vol: -18, pan: 0.15, rev: 0.18 },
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

  /* ---------- blank project: every song starts from nothing ---------- */
  HS.blankArr = function (len) {
    len = Math.max(4, Math.min(256, len || 32));
    const arr = { len, tracks: {}, filt: new Array(len).fill(null), fx: new Array(len).fill(''), sections: [], loop: [0, Math.min(8, len)], start: 0, brush: {} };
    HS.TRACKS.forEach((t) => { arr.tracks[t] = new Array(len).fill(-1); arr.brush[t] = 0; });
    return arr;
  };
  HS.PROJECT_DEF = { name: 'Untitled', bpm: 124, swing: 54, key: 9, scale: 'minor', bars: 32 };
  HS.newProject = function (opts) {
    const o = Object.assign({}, HS.PROJECT_DEF, typeof opts === 'object' && opts ? opts : {});
    const P = {
      v: 2, name: String(o.name || 'Untitled').slice(0, 80), bpm: Math.min(200, Math.max(60, Math.round(+o.bpm) || 124)),
      swing: Math.min(75, Math.max(50, Math.round(+o.swing) || 54)), key: ((+o.key % 12) + 12) % 12, scale: HS.SCALES[o.scale] ? o.scale : 'minor',
      kitName: 'club', kit: clone(HS.KITS.club.v), drums: { pats: [] }, synths: {}, mixer: HS.defaultMixer(), fx: HS.defaultFx(),
      sc: { depth: 0.72, rel: 0.2, src: 'kick' }, arr: HS.blankArr(o.bars), sel: { slot: {} }, mode: 'pattern', loopOn: false, metro: false
    };
    for (let i = 0; i < 8; i++) P.drums.pats.push(HS.emptyDrum(16));
    for (const s of HS.SYNTHS) {
      const pats = [];
      for (let i = 0; i < 8; i++) pats.push(HS.emptyNotes(16));
      if (s === 'vox') P.synths.vox = { preset: '', p: Object.assign({}, HS.VOX_DEF), pats, sample: null };
      else P.synths[s] = { preset: 'Init', p: Object.assign({}, HS.SYNTH_DEF, s === 'bass' ? { mono: 1 } : {}), pats };
    }
    HS.TRACKS.forEach((t) => (P.sel.slot[t] = 0));
    return P;
  };

  /* repair projects loaded from storage or files */
  HS.normalize = function (P) {
    const D0 = HS.newProject();
    if (!P || typeof P !== 'object' || !P.drums || !P.synths) return D0;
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
        const ok = sm && typeof sm === 'object' && (sm.src === 'gen' ? HS.VOX_KINDS.some((k) => k.id === sm.kind)
          : sm.src === 'lib' ? typeof sm.id === 'string' && (!HS.VOX_LIB || HS.VOX_LIB.some((v) => v.id === sm.id))
          : typeof sm.data === 'string' && sm.data.length > 64);
        if (!ok) S.sample = null;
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
