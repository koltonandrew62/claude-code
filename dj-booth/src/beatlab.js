/* DJ Booth — beatlab.js — the Beat Lab ("EDM pad").
 * A groovebox: 18 genre presets with 4 live variations each (intro / groove / build / drop), a 10-track
 * step sequencer (velocity, ratchets, per-step notes from the preset scale, chord progressions, swing),
 * 4×4 velocity pads with DRUMS / BASS / CHORDS / FX banks, keyboard play, note repeat and REC, user
 * patterns (localStorage), custom pad samples (drop a file on a pad), and an offline renderer that turns
 * a pattern into a DJ-ready track (intro → groove → build → drop → outro) for Send to deck / Export.
 *
 * Audio: voices come from DJ.synth and play on DJ.engine.ctx (own AudioContext only if the engine is
 * missing). Lookahead scheduler: 25 ms timer (blob worker, so background tabs keep time), 120 ms ahead.
 * DJ.beatlab.output (GainNode) → DJ.engine.getInput('beatlab').
 * Offline renders: every distinct hit is rendered once (DJ.synth.renderBatch), then mixed and processed in
 * JS (sidechain duck, filter sweeps, reverb, ping-pong delay, look-ahead limiter → peak −1 dBFS). The
 * realtime reverb uses the impulse response of the same JS reverb, so loops sound the same live and rendered.
 * See ../SPEC.md §4.6 and §12. Publishes DJ.beatlab only; does nothing at load except define data.
 */
(function () {
  'use strict';
  const DJ = (window.DJ = window.DJ || {});
  const U = DJ.util;
  const h = U.h;
  const clamp = U.clamp;
  const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);

  const LOOKAHEAD = 0.12;       // seconds scheduled ahead
  const TICK_MS = 25;           // scheduler timer
  const TAIL = 2.2;             // seconds of reverb/decay rendered after the last bar
  const DUCK_DOWN = 0.003, DUCK_HOLD = 0.025, DUCK_REL = 0.16;   // sidechain shape (release in beats, as time constant)
  const DLY_FB = 0.38, DLY_BEATS = 0.75, DLY_LP_HZ = 3800;        // ping-pong delay (dotted 1/8)
  const VAR_IDS = ['A', 'B', 'C', 'D'];
  const VAR_NAMES = { A: 'INTRO', B: 'GROOVE', C: 'BUILD', D: 'DROP' };

  /* ================================================================== *
   * 1. Music theory
   * ================================================================== */
  const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  const SCALES = { minor: [0, 2, 3, 5, 7, 8, 10], major: [0, 2, 4, 5, 7, 9, 11], harmonic: [0, 2, 3, 5, 7, 8, 11], dorian: [0, 2, 3, 5, 7, 9, 10] };
  /* chord stacks in scale degrees ('9' is rootless: 3-5-7-9 with the root added below) */
  const CHORD_DEGS = { triad: [0, 2, 4], '7': [0, 2, 4, 6], '9': [2, 4, 6, 8], sus2: [0, 1, 4], sus4: [0, 3, 4] };
  const CHORD_SPREAD = { supersaw: true, piano: true };   // add the root an octave below for these voices
  const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];

  /* note spelling follows the key signature (Db major → Gb, Bb; F# minor → C#, G#) */
  const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  const FLAT_MAJOR = new Set([5, 10, 3, 8, 1, 6]), FLAT_MINOR = new Set([2, 7, 0, 5, 10, 3]);
  function keyOf(sng) {
    const c = U.parseCamelot(sng.key) || { pc: 9, minor: true };
    const scale = SCALES[sng.scale] || (c.minor ? SCALES.minor : SCALES.major);
    const names = (c.minor ? FLAT_MINOR : FLAT_MAJOR).has(c.pc) ? FLAT_NAMES : SHARP_NAMES;
    return { pc: c.pc, minor: c.minor, scale, names, name: names[c.pc] + (c.minor ? 'm' : '') };
  }
  /** scale degree (0 = tonic, 7 = octave, may be negative) → MIDI, tonic is the first note ≥ low with the key's pitch class */
  function degMidi(deg, k, low) {
    const base = low + ((((k.pc - low) % 12) + 12) % 12);
    const n = k.scale.length, o = Math.floor(deg / n), i = ((deg % n) + n) % n;
    return base + 12 * o + k.scale[i];
  }
  const noteName = (m, k) => ((k && k.names) || NOTE_NAMES)[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
  /** diatonic chord on `deg`, folded into one octave above `low` (close voicing → smooth voice leading) */
  function chordNotes(deg, k, type, low, spread) {
    const set = new Set();
    for (const d of CHORD_DEGS[type] || CHORD_DEGS.triad) {
      let m = degMidi(deg + d, k, low);
      while (m < low) m += 12;
      while (m >= low + 12) m -= 12;
      set.add(m);
    }
    const notes = [...set].sort((a, b) => a - b);
    if (spread || type === '9') {
      let r = degMidi(deg, k, low - 12);
      while (r >= low) r -= 12;
      notes.unshift(r);
    }
    return notes;
  }
  function chordQuality(deg, k) {
    const r = degMidi(deg, k, 48);
    const third = degMidi(deg + 2, k, 48) - r, fifth = degMidi(deg + 4, k, 48) - r, sev = degMidi(deg + 6, k, 48) - r;
    return { third, fifth, sev, minor: third === 3, dim: third === 3 && fifth === 6, aug: third === 4 && fifth === 8 };
  }
  function chordName(deg, k, type) {
    const r = degMidi(deg, k, 48) % 12, q = chordQuality(deg, k), root = (k.names || NOTE_NAMES)[r];
    if (type === 'sus2' || type === 'sus4') return root + type;
    if (type === '7' || type === '9') {
      if (q.dim) return root + 'm7b5';
      const ext = type;
      if (q.minor) return root + 'm' + ext;
      return root + (q.sev === 11 ? 'maj' + ext : ext);
    }
    return root + (q.dim ? 'dim' : q.aug ? 'aug' : q.minor ? 'm' : '');
  }
  function roman(deg, k) {
    const q = chordQuality(deg, k);
    let s = ROMAN[((deg % 7) + 7) % 7];
    if (q.minor) s = s.toLowerCase();
    return s + (q.dim ? '°' : '');
  }

  /* ================================================================== *
   * 2. Tracks
   * ================================================================== */
  const TRACKS = [
    { id: 'kick', name: 'Kick', cats: ['kick'], color: '#ff3b47', vol: 0.92, def: 'k909' },
    { id: 'clap', name: 'Clap', cats: ['clap', 'snare'], color: '#ff7a2f', vol: 0.62, rev: 0.12, def: 'c909' },
    { id: 'snare', name: 'Snare', cats: ['snare', 'clap'], color: '#ffb22e', vol: 0.58, rev: 0.1, def: 's909' },
    { id: 'chat', name: 'Closed hat', short: 'C.Hat', cats: ['hat'], color: '#ffe14d', vol: 0.42, pan: 0.12, def: 'h909' },
    { id: 'ohat', name: 'Open hat', short: 'O.Hat', cats: ['ohat'], color: '#a5e23a', vol: 0.38, pan: -0.1, def: 'o909' },
    { id: 'perc', name: 'Perc', cats: ['perc', 'ohat'], color: '#27d3a6', vol: 0.48, pan: -0.22, rev: 0.12, def: 'shaker' },
    { id: 'bass', name: 'Bass', cats: ['bass'], color: '#2ec8ec', vol: 0.72, mel: true, mono: true, reg: 28, duck: true, def: 'bhouse' },
    { id: 'chords', name: 'Chords', cats: ['chord'], color: '#5f5cff', vol: 0.46, mel: true, chord: true, reg: 55, duck: true, rev: 0.22, def: 'csaw' },
    { id: 'lead', name: 'Lead', cats: ['lead', 'chord'], color: '#a05cff', vol: 0.42, mel: true, mono: true, reg: 64, duck: true, rev: 0.2, dly: 0.18, def: 'lsaw' },
    { id: 'fx', name: 'FX', cats: ['fx'], color: '#e04ce8', vol: 0.5, rev: 0.25, def: 'riser' },
  ];
  const TI = {};
  TRACKS.forEach((t, i) => { TI[t.id] = i; });

  /* ================================================================== *
   * 3. Pattern notation + presets
   *    D('x... X...')  drums: X accent, x on, o soft, g ghost, 2/3/4 ratchet, . rest
   *    P('c..b', {c:'conga'}) percussion with per-step sounds (uppercase = accent)
   *    M('0 _ . 4! ~2 -1? 0@wob16')  melodic scale degrees relative to the progression chord:
   *        _ tie (longer note), ! accent, ? soft, ~ glide in, @sound per-step sound
   *    F('riser:16 . . .') FX one-shots with their length in steps
   * ================================================================== */
  const DSL_ERRORS = [];
  const VELS = { X: 1, x: 0.8, o: 0.55, g: 0.35 };
  const checkLen = (arr, src) => { if (arr.length !== 16 && arr.length !== 32) DSL_ERRORS.push(arr.length + ': ' + src); return arr; };
  function D(str) {
    const out = [];
    for (const c of str.replace(/[\s|]/g, '')) {
      if (VELS[c]) out.push({ v: VELS[c] });
      else if (c >= '2' && c <= '4') out.push({ v: 0.72, r: +c });
      else out.push(null);
    }
    return checkLen(out, str);
  }
  function P(str, map) {
    const out = [];
    for (const c of str.replace(/[\s|]/g, '')) {
      const lc = c.toLowerCase();
      out.push(map[lc] ? { v: c === lc ? 0.75 : 1, s: map[lc] } : null);
    }
    return checkLen(out, str);
  }
  function M(str) {
    const out = [];
    let last = null;
    for (const tok of str.trim().split(/[\s|]+/)) {
      if (tok === '_') { out.push(null); if (last) last.l++; continue; }
      const m = /^(~?)(-?\d+)([!?]?)(?:@(\w+))?$/.exec(tok);
      if (!m) { out.push(null); last = null; continue; }
      const st = { v: m[3] === '!' ? 1 : m[3] === '?' ? 0.55 : 0.8, n: +m[2], l: 1 };
      if (m[1]) st.g = 1;
      if (m[4]) st.s = m[4];
      out.push(st);
      last = st;
    }
    return checkLen(out, str);
  }
  function F(str) {
    const out = [];
    for (const tok of str.trim().split(/\s+/)) {
      const m = /^(\w+):(\d+)$/.exec(tok);
      out.push(m ? { v: 0.9, s: m[1], l: +m[2] } : null);
    }
    while (out.length < 16) out.push(null);
    return out;
  }
  const cloneStep = (s) => (s ? Object.assign({}, s) : null);
  function to32(arr) {
    const a = (arr || []).slice(0, 32).map(cloneStep);
    if (a.length <= 16) { while (a.length < 16) a.push(null); return a.concat(a.map(cloneStep)); }
    while (a.length < 32) a.push(null);
    return a;
  }

  const K4 = 'X... x... x... x...';
  const CLAP24 = '.... X... .... X...';
  const OFF8 = '..x. ..x. ..x. ..x.';
  const OFFBASS = '. . 0 _ . . 0 _ . . 0 _ . . 0 _';
  const HOLD16 = '0 _ _ _ _ _ _ _ _ _ _ _ _ _ _ _';
  const HOLD32 = HOLD16 + ' ' + HOLD16;
  const CONGAS = { c: 'conga', b: 'bongo', t: 'tomhi' };

  const PRESET_DEFS = [
    {
      id: 'house', name: 'Warehouse', genre: 'House', bpm: 124, key: '8A', kit: 'house', swing: 54, prog: [0, 5, 2, 6], chordType: '7', sidechain: 0.45,
      mix: { chords: { vol: 0.42, rev: 0.25 }, lead: { vol: 0.34, dly: 0.25 } },
      vars: {
        A: { kick: D(K4), chat: D('g.x. g.x. g.x. g.xg'), perc: D('o.ox o.ox o.ox o.ox') },
        B: { kick: D(K4), clap: D(CLAP24), chat: D('g.x. g.x. g.x. g.xg'), ohat: D(OFF8), perc: D('o.ox o.ox o.ox o.ox'),
          bass: M('. . 0 _ . . 0 _ . . 0 _ . . 4 _'), chords: M('0 _ _ . . . . . . . 0 _ . . . .') },
        C: { kick: D(K4), clap: D(CLAP24), snare: D('o.o. o.o. x.x. X.XX'), chat: D('x.x. x.x. x.x. x.x.'), ohat: D(OFF8), chords: M(HOLD16), fx: F('riser:16') },
        D: { kick: D(K4), clap: D(CLAP24), chat: D('g.x. g.x. g.xg g.x.'), ohat: D(OFF8), perc: D('o.ox o.ox o.ox o.ox'),
          bass: M('. . 0 _ . . 0 _ . . 0 _ . 0? 4 _'), chords: M('0 _ . 0 . . 0 _ . . 0 . . 0 _ .'), lead: M('. . . . . . 4 . . . . . 2 _ . .') },
      },
    },
    {
      id: 'deephouse', name: 'Late Night', genre: 'Deep House', bpm: 120, key: '5A', kit: 'deephouse', swing: 57, prog: [0, 3], chordType: '9', sidechain: 0.35,
      mix: { chords: { vol: 0.5, rev: 0.3 }, lead: { vol: 0.3, rev: 0.35, dly: 0.3 }, kick: { vol: 0.86 } },
      vars: {
        A: { kick: D(K4), chat: D('..o. ..o. ..o. ..o.'), perc: D('o.o. o.oo o.o. o.oo') },
        B: { kick: D(K4), clap: D('.... x... .... x..g'), snare: D('...o ..o. .o.. ..o.'), chat: D('..o. ..o. ..o. ..o.'), perc: D('o.o. o.oo o.o. o.oo'),
          bass: M('0 _ _ . . . 0? . . . 0 _ . . 4 .'), chords: M('. . . . . . 0 _ _ _ . . . . . .') },
        C: { kick: D(K4), clap: D(CLAP24), snare: D('o.o. o.o. o.o. x.xx'), chat: D('x.x. x.x. x.x. x.x.'), chords: M(HOLD16), fx: F('sweep:16') },
        D: { kick: D(K4), clap: D('.... x... .... x..g'), snare: D('...o ..o. .o.. ..o.'), chat: D('g.o. g.o. g.o. g.oo'), ohat: D(OFF8), perc: D('o.o. o.oo o.o. o.oo'),
          bass: M('0 _ _ . . . 0 . . 0 _ . . 4 2 .'), chords: M('0 _ _ . . . . . . . 0 _ _ . . .'), lead: M('. . . . . . . . 4 _ _ . . . . .') },
      },
    },
    {
      id: 'techhouse', name: 'Rolling Tech', genre: 'Tech House', bpm: 126, key: '4A', kit: 'techhouse', swing: 55, prog: [0], chordType: 'triad', sidechain: 0.4,
      mix: { chords: { vol: 0.32, dly: 0.35, rev: 0.2 }, perc: { vol: 0.45 }, lead: { vol: 0.36, rev: 0.25 } },
      vars: {
        A: { kick: D(K4), chat: D('g.x. g.xg g.x. g.xg'), perc: D('...x ..x. .x.. ..x.') },
        B: { kick: D(K4), clap: D(CLAP24), chat: D('g.x. g.xg g.x. g.xg'), ohat: D(OFF8), perc: D('...x ..x. .x.. ..x.'), bass: M('. . 0 0? . . 0 . . . 0 0? . . 0 7?') },
        C: { kick: D(K4), clap: D(CLAP24), snare: D('.... x... .x.. x.xx'), chat: D('x.x. x.x. x.x. x.x.'), ohat: D(OFF8), perc: D('x.x. x.x. x.x. xxxx'), fx: F('sweep:16') },
        D: { kick: D(K4), clap: D(CLAP24), snare: D('.... .... .... ..g.'), chat: D('g.x. g.xg g.x. g.xg'), ohat: D(OFF8), perc: D('...x ..x. .x.. ..x.'),
          bass: M('. . 0 0? . . 0 . . 7? 0 0? . . 0 3'), chords: M('. . . . . . 0 . . . . . . . . .'), lead: M('. . . . . . . . . . . . 0 . . .') },
      },
    },
    {
      id: 'bigroom', name: 'Main Stage', genre: 'Big Room', bpm: 128, key: '9A', kit: 'bigroom', swing: 50, prog: [0, 0, 5, 6], chordType: 'triad', sidechain: 0.75,
      mix: { chords: { vol: 0.4, rev: 0.25 }, lead: { vol: 0.5, rev: 0.2, dly: 0.12 }, bass: { vol: 0.42 }, perc: { vol: 0.3 } },
      vars: {
        A: { kick: D(K4), chat: D('o.x. o.x. o.x. o.x.'), perc: D(OFF8) },
        B: { kick: D(K4), clap: D(CLAP24), chat: D('o.x. o.x. o.x. o.x.'), ohat: D(OFF8), bass: M(OFFBASS), chords: M('. . 0 . . . 0 . . . 0 . . . 0 .') },
        C: { clap: D(CLAP24), snare: D('x.x. x.x. x.x. x.x.'), chords: M(HOLD16), lead: M('0 . 0 . 0 . 0 . 0 . 0 . 0 . 0 .'), fx: F('riser:16') },
        D: { kick: D(K4), clap: D(CLAP24), chat: D('x.x. x.x. x.x. x.xx'), ohat: D(OFF8), bass: M(OFFBASS),
          chords: M('. . 0 . . . 0 . . . 0 . . . 0 .'), lead: M('0! . . 0 . . 0 . 4 . . 4 . . 2 _') },
      },
    },
    {
      id: 'progressive', name: 'Horizon', genre: 'Progressive', bpm: 128, key: '6B', scale: 'major', kit: 'progressive', swing: 50, prog: [5, 3, 0, 4], chordType: 'triad', sidechain: 0.55,
      mix: { chords: { vol: 0.45, rev: 0.3 }, lead: { vol: 0.4, rev: 0.25, dly: 0.3 } },
      vars: {
        A: { kick: D(K4), chat: D('..x. ..x. ..x. ..x.'), perc: D('oxox oxox oxox oxox') },
        B: { kick: D(K4), clap: D(CLAP24), chat: D('..x. ..x. ..x. ..x.'), ohat: D(OFF8), perc: D('oxox oxox oxox oxox'), bass: M(OFFBASS), lead: M('0? 2? 4? 7? 4? 2? 0? 2? 4? 7? 4? 2? 0? 2? 4? 2?') },
        C: { kick: D(K4), snare: D('x... x... x.x. x.x.'), chords: M(HOLD16), lead: M('0 2 4 7 4 2 0 2 4 7 4 2 0 2 4 7'), fx: F('riser:16') },
        D: { kick: D(K4), clap: D(CLAP24), chat: D('x.x. x.x. x.x. x.x.'), ohat: D(OFF8), perc: D('oxox oxox oxox oxox'), bass: M('. 0 0 . . 0 0 . . 0 0 . . 0 4 .'), chords: M(HOLD16), lead: M('0 2 4 7 4 2 0 2 4 7 4 2 0 2 4 7') },
      },
    },
    {
      id: 'futurehouse', name: 'Future Bounce', genre: 'Future House', bpm: 126, key: '6A', kit: 'futurehouse', swing: 52, prog: [0, 5, 3, 4], chordType: 'triad', sidechain: 0.6,
      mix: { chords: { vol: 0.42, rev: 0.22, dly: 0.15 }, lead: { vol: 0.34, rev: 0.25, dly: 0.25 }, bass: { vol: 0.62 } },
      vars: {
        A: { kick: D(K4), chat: D('x.x. x.xx x.x. x.x.'), perc: D('oxox oxox oxox oxox') },
        B: { kick: D(K4), clap: D(CLAP24), chat: D('x.x. x.xx x.x. x.x.'), ohat: D(OFF8), bass: M('0 . . 0 . . 7 . . 0 . . 0 _ 7 .'), chords: M('. . 0 . . 0 . . 0 . . . 0 . . .') },
        C: { clap: D(CLAP24), snare: D('x.x. x.x. xxxx XXXX'), chat: D('x.x. x.x. x.x. x.x.'), chords: M('0 . 0 . 0 . 0 . 0 . 0 . 0 0 0 0'), fx: F('riser:16') },
        D: { kick: D(K4), clap: D(CLAP24), chat: D('x.x. x.xx x.x. x.x.'), ohat: D(OFF8), perc: D('oxox oxox oxox oxox'),
          bass: M('0! . . 0 . . 7 . . 0 . . 0 _ 7 .'), chords: M('. . 0 . . 0 . . 0 . . . 0 . . .'), lead: M('. . . . 4 . . . . . 2 . 0 _ . .') },
      },
    },
    {
      id: 'techno', name: 'Acid Warehouse', genre: 'Techno', bpm: 132, key: '10A', kit: 'techno', swing: 50, prog: [0], chordType: 'triad', sidechain: 0.25,
      mix: { bass: { vol: 0.55, dly: 0.12 }, chords: { vol: 0.3, dly: 0.4, rev: 0.25 }, perc: { vol: 0.3 }, chat: { vol: 0.36 } },
      vars: {
        A: { kick: D(K4), chat: D('x.xX x.xX x.xX x.xX'), perc: D(OFF8) },
        B: { kick: D(K4), clap: D(CLAP24), chat: D('x.xX x.xX x.xX x.xX'), ohat: D(OFF8), bass: M('0! 0 7 0 . 0 ~3 0 0! . 7 0 ~2 0 ~5 0') },
        C: { kick: D(K4), clap: D(CLAP24), snare: D('..x. .x.x ..x. x.xx'), chat: D('xxxx xxxx xxxx xxxx'), bass: M('0! 0 7 0 . 0 ~3 0 0! . 7 0 ~2 0 ~5 0'), fx: F('sweep:16') },
        D: { kick: D(K4), clap: D(CLAP24), chat: D('x.xX x.xX x.xX x.xX'), ohat: D(OFF8), perc: D(OFF8), bass: M('0! 0 7 0 . 0 ~3 0 0! . 7 0 ~2 0 ~5 0'), chords: M('. . . . . . 0 . . . . . . . 0 .') },
      },
    },
    {
      id: 'trance', name: 'Euphoria', genre: 'Trance', bpm: 138, key: '3A', kit: 'trance', swing: 50, prog: [0, 5, 2, 6], chordType: 'triad', sidechain: 0.6,
      mix: { chords: { vol: 0.42, rev: 0.3 }, lead: { vol: 0.42, rev: 0.25, dly: 0.3 }, bass: { vol: 0.6 } },
      vars: {
        A: { kick: D(K4), chat: D('..x. ..x. ..x. ..x.'), perc: D('..o. ..o. ..o. ..o.') },
        B: { kick: D(K4), clap: D(CLAP24), chat: D('x.x. x.x. x.x. x.x.'), ohat: D(OFF8), bass: M('. 0 0 0 . 0 0 0 . 0 0 0 . 0 0 0'), lead: M('0? 4? 7? 4? 2? 4? 7? 4? 0? 4? 7? 4? 2? 4? 7? 9?') },
        C: { snare: D('x... x... x.x. xxxx'), clap: D(CLAP24), chat: D('x.x. x.x. x.x. x.x.'), chords: M(HOLD16), lead: M('0 4 7 4 2 4 7 4 0 4 7 4 2 4 7 9'), fx: F('riser:16') },
        D: { kick: D(K4), clap: D(CLAP24), chat: D('x.x. x.x. x.x. x.x.'), ohat: D(OFF8), perc: D('..o. ..o. ..o. ..o.'),
          bass: M('. 0 0 0 . 0 0 0 . 0 0 0 . 0 0 0'), chords: M('0 0 . 0 0 . 0 . 0 0 . 0 0 . 0 .'), lead: M('7 . 4 . 2 . 4 . 7 . 9 . 7 _ 4 .') },
      },
    },
    {
      id: 'dubstep', name: 'Half-Time Wobble', genre: 'Dubstep', bpm: 140, key: '7A', kit: 'dubstep', swing: 50, len: 32, prog: [0, 0, 5, 6], chordType: 'triad', sidechain: 0.3,
      mix: { bass: { vol: 0.7 }, chords: { vol: 0.32, rev: 0.35 }, snare: { vol: 0.72 }, perc: { vol: 0.3 } },
      vars: {
        A: { kick: D('X... .... .... .... .... .... .... ....'), chat: D('x.x. x.x. x.x. x.x. x.x. x.x. x.x. x.x.'), chords: M(HOLD32) },
        B: { kick: D('X... .... .... .... X... .... ..x. ....'), snare: D('.... .... X... .... .... .... X... ....'), chat: D('x.x. x.x. x.x. x.xx x.x. x.x. x.x. x.x.'), chords: M(HOLD32),
          bass: M('0@wob4 _ _ _ _ _ _ _ . . . . . . . . 0@bwobble _ _ _ . . . . 3@bwobble _ _ _ . . . .') },
        C: { snare: D('x... x... x... x... x.x. x.x. xxxx XXXX'), chat: D('x.x. x.x. x.x. x.x. xxxx xxxx xxxx xxxx'), chords: M(HOLD32), fx: F('riser:32') },
        D: { kick: D('X... .... .... .... X... .... ..X. ....'), snare: D('.... .... X... .... .... .... X... ...g'), chat: D('x.x. x.xx x.x. x.x. x.x. x.xx x.x. xxxx'),
          ohat: D('.... ..x. .... .... .... ..x. .... ....'),
          bass: M('0@bwobble _ _ _ _ _ _ _ 0@wob16 _ _ _ . . 0@wob4 _ 3@wob12 _ _ _ _ _ 0@wob16 _ _ _ . . -2@bwobble _ _ _') },
      },
    },
    {
      id: 'trap', name: 'Night Drive', genre: 'Trap', bpm: 140, key: '11A', kit: 'trap', swing: 50, len: 32, prog: [0, 0, 5, 5], chordType: 'triad', sidechain: 0.15,
      mix: { bass: { vol: 0.78 }, chords: { vol: 0.3, rev: 0.35 }, lead: { vol: 0.32, rev: 0.3, dly: 0.25 }, chat: { vol: 0.36 } },
      vars: {
        A: { chat: D('x.x. x.x. x.x. x.x. x.x. x.x. x.x. x.x.'), chords: M(HOLD32), lead: M('7 . . 4 . . 2 . . . 0 . . . . . 7 . . 4 . . 9 . . . 7 _ _ . . .') },
        B: { kick: D('X... .... ..x. .... .... ..x. x... ....'), snare: D('.... .... X... .... .... .... X... ....'), chat: D('x.x. x.x. 3.x. x.x. x.x. 2.x. x.4. x.x.'), chords: M(HOLD32),
          bass: M('0 _ _ _ _ _ _ _ _ _ 0 _ _ _ _ _ . . . . . . ~-2 _ 0 _ _ _ _ _ _ _') },
        C: { snare: D('x... x... x... x... x.x. x.x. xxxx XXXX'), chat: D('3.3. 3.3. 3.3. 3.3. 4.4. 4.4. 4444 4444'), chords: M(HOLD32), fx: F('riser:32') },
        D: { kick: D('X... .... ..x. .... .... ..x. x... ...x'), snare: D('.... .... X... .... .... .... X... ....'), clap: D('.... .... X... .... .... .... X... ....'),
          chat: D('x.x. x.x. 3.x. x.x. x.x. 2.x. x.4. x.x.'), ohat: D('.... .... .... ..x. .... .... .... ....'),
          bass: M('0 _ _ _ _ _ _ _ _ _ 0 _ _ _ _ _ . . . . . . ~-2 _ 0 _ _ _ _ _ _ 4'), lead: M('7 . . 4 . . 2 . . . 0 . 2 . 4 . 7 . . 4 . . 9 . . . 7 _ _ . . .') },
      },
    },
    {
      id: 'futurebass', name: 'Sunrise Chords', genre: 'Future Bass', bpm: 150, key: '3B', scale: 'major', kit: 'futurebass', swing: 50, len: 32, prog: [3, 4, 2, 5], chordType: '7', sidechain: 0.55,
      mix: { chords: { vol: 0.46, rev: 0.3 }, lead: { vol: 0.34, rev: 0.3, dly: 0.3 }, bass: { vol: 0.66 } },
      vars: {
        A: { chat: D('x.x. x.x. x.x. x.x. x.x. x.x. x.x. x.x.'), chords: M(HOLD32), lead: M('4 . 2 . 4 . 7 _ . . . . . . . . 4 . 2 . 0 . 2 _ . . . . . . . .') },
        B: { kick: D('X... .... .... .... X... .... ..x. ....'), snare: D('.... .... X... .... .... .... X... ....'), chat: D('x.x. x.x. x.x. 3.x. x.x. x.x. x.x. 4.x.'), chords: M(HOLD32),
          bass: M('0 _ _ _ _ _ _ _ . . . . . . . . 0 _ _ _ _ _ _ _ . . 0 _ _ _ _ _') },
        C: { snare: D('x... x... x... x... x.x. x.x. xxxx XXXX'), chords: M('0 . 0 . 0 . 0 . 0 . 0 . 0 . 0 . 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0'), fx: F('riser:32') },
        D: { kick: D('X... .... .... .... X... .... ..x. ....'), snare: D('.... .... X... .... .... .... X... ....'), clap: D('.... .... X... .... .... .... X... ....'),
          chat: D('x.x. x.x. x.x. 3.x. x.x. x.x. x.x. 4.x.'), bass: M('0 _ _ _ _ _ _ _ . . . . . . . . 0 _ _ _ _ _ _ _ . . 0 _ _ _ _ _'),
          chords: M('0 _ _ . 0 _ . 0 _ _ . 0 _ . 0 . 0 _ _ . 0 _ . 0 _ _ . 0 . 0 . 0'), lead: M('4 . 2 . 4 . 7 _ . . 4 . 2 . 0 . 4 . 2 . 4 . 9 _ . . 7 . 4 . 2 .') },
      },
    },
    {
      id: 'dnb', name: 'Liquid Roller', genre: 'Drum & Bass', bpm: 174, key: '1A', kit: 'dnb', swing: 50, len: 32, prog: [0, 0, 5, 3], chordType: '7', sidechain: 0.3,
      mix: { bass: { vol: 0.62 }, chords: { vol: 0.36, rev: 0.35 }, lead: { vol: 0.32, rev: 0.3, dly: 0.3 }, perc: { vol: 0.28 } },
      vars: {
        A: { chat: D('x.x. x.x. x.x. x.x. x.x. x.x. x.x. x.x.'), perc: D('x.x. x.x. x.x. x.x. x.x. x.x. x.x. x.x.'), chords: M(HOLD32) },
        B: { kick: D('X... .... ..x. .... X... .... .... ..x.'), snare: D('.... X... .... X..g .... X... .g.. X...'), chat: D('x.x. x.xx x.x. x.x. x.x. x.xx x.x. x.xg'), chords: M(HOLD32),
          bass: M('0 _ _ _ _ _ _ _ _ _ _ _ 0 _ _ _ -2 _ _ _ _ _ _ _ 2 _ _ _ 1 _ _ _') },
        C: { snare: D('x... x... x... x... x.x. x.x. xxxx XXXX'), chat: D('x.x. x.x. x.x. x.x. x.x. x.x. x.x. x.x.'), chords: M(HOLD32), fx: F('riser:32') },
        D: { kick: D('X... .... ..x. .... X... .... .... ..x.'), snare: D('.... X... .... X..g .... X... .g.. X...'), chat: D('x.x. x.xx x.x. x.x. x.x. x.xx x.x. x.xg'),
          ohat: D('.... .... .... .... .... .... ..x. ....'), perc: D('x.x. x.x. x.x. x.x. x.x. x.x. x.x. x.x.'),
          bass: M('0 _ _ _ _ _ _ _ _ _ _ _ 0 _ _ _ -2 _ _ _ _ _ _ _ 2 _ _ _ 1 _ _ _'), chords: M(HOLD32), lead: M('7 . 4 . . 7 . 4 . . 9 . 7 . 4 . 7 . 4 . . 7 . 4 . . 2 . 4 _ _ .') },
      },
    },
    {
      id: 'hardstyle', name: 'Raw Euphoria', genre: 'Hardstyle', bpm: 150, key: '12A', kit: 'hardstyle', swing: 50, prog: [0, 5, 2, 6], chordType: 'triad', sidechain: 0.6,
      mix: { kick: { vol: 0.9 }, bass: { vol: 0.55 }, chords: { vol: 0.42, rev: 0.3 }, lead: { vol: 0.4, rev: 0.25, dly: 0.2 } },
      vars: {
        A: { kick: D(K4), chat: D('..x. ..x. ..x. ..x.') },
        B: { kick: D(K4), clap: D(CLAP24), chat: D('x.x. x.x. x.x. x.x.'), ohat: D(OFF8), bass: M(OFFBASS) },
        C: { snare: D('x.x. x.x. xxxx XXXX'), chords: M(HOLD16), lead: M('0 _ _ _ _ _ _ _ 0 _ _ _ _ _ _ _'), fx: F('riser:16') },
        D: { kick: D(K4), clap: D(CLAP24), chat: D('x.x. x.x. x.x. x.x.'), ohat: D(OFF8), bass: M(OFFBASS), chords: M('0 _ _ _ _ _ _ _ 0 _ _ _ _ _ _ _'), lead: M('0 . 0 . 4 _ 2 . 0 . 7 _ 6 . 4 .') },
      },
    },
    {
      id: 'moombahton', name: 'Dembow Heat', genre: 'Moombahton', bpm: 108, key: '2A', kit: 'moombahton', swing: 50, prog: [0, 0, 5, 6], chordType: 'triad', sidechain: 0.35,
      mix: { snare: { vol: 0.56 }, perc: { vol: 0.45 }, chords: { vol: 0.36, rev: 0.2 }, lead: { vol: 0.36, dly: 0.25 } },
      vars: {
        A: { kick: D(K4), chat: D('x.x. x.x. x.x. x.x.'), perc: P('..c. .b.. c..c .b..', CONGAS) },
        B: { kick: D(K4), snare: D('...x ..x. ...x ..x.'), chat: D('x.x. x.x. x.x. x.x.'), perc: P('..c. .b.. c..c .b..', CONGAS), bass: M('0 _ _ _ _ _ _ _ 0 _ _ 2 _ _ _ _') },
        C: { kick: D(K4), snare: D('x.x. x.x. xxxx XXXX'), chat: D('x.x. x.x. x.x. x.x.'), chords: M(HOLD16), fx: F('laser:4 . . . . . . . laser:4 . . . . . . .') },
        D: { kick: D(K4), snare: D('...x ..x. ...x ..x.'), clap: D('.... x... .... x...'), chat: D('x.x. x.xx x.x. x.x.'), ohat: D('.... .... .... ..x.'), perc: P('..c. .b.. c..c .b.t', CONGAS),
          bass: M('0 _ _ _ _ _ _ _ 0 _ _ 2 _ _ _ _'), chords: M('. . . 0 . . 0 . . . . 0 . . 0 .'), lead: M('7 . . 7 . . 4 . 6 . . 6 . . 4 .') },
      },
    },
    {
      id: 'ukgarage', name: 'Two Step', genre: 'UK Garage', bpm: 132, key: '5A', kit: 'ukgarage', swing: 62, prog: [0, 3], chordType: '9', sidechain: 0.4,
      mix: { chords: { vol: 0.4, rev: 0.25 }, bass: { vol: 0.7 }, lead: { vol: 0.34, rev: 0.25, dly: 0.25 }, perc: { vol: 0.42 } },
      vars: {
        A: { kick: D('X... .... ..x. ....'), chat: D('x.x. x.xx x.x. x.x.'), perc: D('...x .... ..x. .x..') },
        B: { kick: D('X... .... ..x. ....'), clap: D(CLAP24), chat: D('x.x. x.xx x.x. x.x.'), ohat: D(OFF8), perc: D('...x .... ..x. .x..'),
          bass: M('0 _ . 0 . . . 0 _ . 4 . . 7? . .'), chords: M('. . . 0 . . 0 . . . . 0 . . . .') },
        C: { kick: D('X... .... ..x. ....'), clap: D(CLAP24), snare: D('.... ..x. .x.. x.xx'), chat: D('x.x. x.x. x.x. x.x.'), chords: M(HOLD16), fx: F('sweep:16') },
        D: { kick: D('X... ...g ..x. ....'), clap: D(CLAP24), snare: D('.... .... .... ...g'), chat: D('x.x. x.xx x.x. x.xx'), ohat: D(OFF8), perc: D('...x .... ..x. .x..'),
          bass: M('0 _ . 0 . . 4 _ . 0 . . 7? . 4 .'), chords: M('. . . 0 . . 0 . . . . 0 . . . .'), lead: M('. . . . . . . . . . 2 . 0 . . .') },
      },
    },
    {
      id: 'jerseyclub', name: 'Bed Squeak', genre: 'Jersey Club', bpm: 140, key: '8A', kit: 'jerseyclub', swing: 50, prog: [0, 5], chordType: 'triad', sidechain: 0.3,
      mix: { perc: { vol: 0.4 }, chords: { vol: 0.34, rev: 0.2 }, lead: { vol: 0.4, rev: 0.2, dly: 0.2 }, bass: { vol: 0.65 } },
      vars: {
        A: { kick: D('X... .... X... ....'), chat: D('x.x. x.x. x.x. x.x.'), perc: D('..x. ..x. ..x. ..x.') },
        B: { kick: D('X... x... x..x ..x.'), clap: D(CLAP24), chat: D('x.x. x.x. x.x. x.x.'), perc: D('..x. ..x. ..x. ..x.'), bass: M('0 _ _ . 0 _ _ . 0 _ _ 0 _ _ 0 _') },
        C: { kick: D('X... x... x.x. xxxx'), snare: D('x.x. x.x. xxxx XXXX'), chat: D('x.x. x.x. x.x. x.x.'), fx: F('laser:4 . . . . . . . laser:4 . . . laser:2 . laser:2 .') },
        D: { kick: D('X... x... x..x ..x.'), clap: D('.... X... .... X.x.'), chat: D('x.x. x.x. x.x. x.x.'), perc: D('..x. ..x. ..x. ..x.'), bass: M('0 _ _ . 0 _ _ . 0 _ _ 0 _ _ 0 _'),
          chords: M('0 . . 0 . . 0 . . . 0 . . . . .'), lead: M('. . 0 . . . . . . . 0 . . . . .') },
      },
    },
    {
      id: 'melbourne', name: 'Bounce Town', genre: 'Melbourne Bounce', bpm: 128, key: '10A', kit: 'melbourne', swing: 50, prog: [0, 0, 5, 6], chordType: 'triad', sidechain: 0.65,
      mix: { lead: { vol: 0.46, rev: 0.15 }, chords: { vol: 0.34 }, bass: { vol: 0.75 } },
      vars: {
        A: { kick: D(K4), chat: D('x.x. x.x. x.x. x.x.'), ohat: D(OFF8) },
        B: { kick: D(K4), clap: D(CLAP24), chat: D('x.x. x.x. x.x. x.x.'), ohat: D(OFF8), bass: M(OFFBASS), lead: M('. . 0 . . . 0 . . . 0 . . . 7 .') },
        C: { clap: D(CLAP24), snare: D('x.x. x.x. xxxx XXXX'), lead: M('0 . 0 . 0 . 0 . 0 0 0 0 0 0 0 0'), fx: F('riser:16') },
        D: { kick: D(K4), clap: D(CLAP24), chat: D('x.x. x.x. x.x. x.xx'), ohat: D(OFF8), bass: M(OFFBASS), lead: M('. . 0 . . . 0 . . 7 0 . . . 7 .'), chords: M('0 . . . . . . . . . . . . . . .') },
      },
    },
    {
      id: 'afrohouse', name: 'Sunset Ritual', genre: 'Afro House', bpm: 122, key: '11A', kit: 'afrohouse', swing: 56, prog: [0, 3], chordType: '7', sidechain: 0.35,
      mix: { perc: { vol: 0.5 }, chords: { vol: 0.4, rev: 0.25, dly: 0.15 }, lead: { vol: 0.3, rev: 0.35, dly: 0.2 } },
      vars: {
        A: { kick: D(K4), chat: D('x.x. x.xx x.x. x.xx'), perc: P('c..b ..c. .b.c ..t.', CONGAS) },
        B: { kick: D(K4), clap: D('.... x... .... x...'), snare: D('x..x ..x. ..x. x...'), chat: D('x.x. x.xx x.x. x.xx'), ohat: D(OFF8), perc: P('c..b ..c. .b.c ..t.', CONGAS),
          bass: M('0 _ . . . . 0 . . 2 . . 4 . . .') },
        C: { kick: D(K4), snare: D('x..x ..x. ..x. x...'), chat: D('x.x. x.x. x.x. x.x.'), perc: P('t.t. m.m. l.l. tmlm', { t: 'tomhi', m: 'tommid', l: 'tomlo' }), chords: M(HOLD16), fx: F('sweep:16') },
        D: { kick: D(K4), clap: D('.... x... .... x...'), snare: D('x..x ..x. ..x. x...'), chat: D('x.x. x.xx x.x. x.xx'), ohat: D(OFF8), perc: P('c..b ..c. .b.c ..t.', CONGAS),
          bass: M('0 _ . . . . 0 . . 2 . . 4 . . .'), chords: M('. . 0 . . 0 . . 0 . . . 0 . 0 .'), lead: M('0 _ _ . . . 2 _ _ . 4 _ _ . . .') },
      },
    },
  ];

  const GENRE_COLORS = ['#ff3b47', '#3a8bff', '#ffb22e', '#ff7a2f', '#27d3a6', '#a05cff', '#9aa3ad', '#2ec8ec', '#3fd463',
    '#e04ce8', '#ff4fa3', '#ffe14d', '#ff3b47', '#ffa98a', '#5f5cff', '#a5e23a', '#2ec8ec', '#ffb22e'];
  const PRESETS = PRESET_DEFS.map((def, i) => {
    const p = Object.assign({ swing: 50, len: 16, prog: [0], chordType: 'triad', sidechain: 0.5, mix: {} }, def);
    const c = U.parseCamelot(p.key);
    p.scale = p.scale || (c && !c.minor ? 'major' : 'minor');
    p.color = GENRE_COLORS[i % GENRE_COLORS.length];
    p.vars = {};
    for (const vid of VAR_IDS) {
      const src = def.vars[vid] || {};
      const v = {};
      for (const T of TRACKS) v[T.id] = to32(src[T.id]);
      p.vars[vid] = v;
    }
    p.tracks = p.vars.D;
    return p;
  });
  const presetById = (id) => PRESETS.find((p) => p.id === id) || null;

  /* genre-aware randomize: progression pools */
  const PROG_POOL = {
    minor: [[0, 5, 2, 6], [0, 5, 6, 4], [0, 3, 4, 0], [0, 6, 5, 6], [0, 3, 5, 4], [0, 5, 3, 4], [0, 0, 5, 6], [0, 2, 5, 6], [0, 3], [0, 5]],
    major: [[0, 4, 5, 3], [5, 3, 0, 4], [3, 4, 2, 5], [0, 5, 3, 4], [3, 4, 0, 5], [0, 3, 4, 3]],
  };

  /* ================================================================== *
   * 4. Song state (the pattern being edited), undo/redo, user samples
   * ================================================================== */
  const userSamples = new Map();   // pad key ('DRUMS:12') → { name, buffer }
  const cloneSong = (s) => JSON.parse(JSON.stringify(s));

  function songFromPreset(p) {
    const kits = (DJ.synth && DJ.synth.KITS) || {};
    const kit = (kits[p.kit] || kits.house || { voices: {} }).voices;
    return {
      v: 1, preset: p.id, name: p.name, genre: p.genre, bpm: p.bpm, key: p.key, scale: p.scale, swing: p.swing, len: p.len,
      prog: p.prog.slice(), chordType: p.chordType, sidechain: p.sidechain, kit: p.kit, cur: 'D',
      tracks: TRACKS.map((T) => {
        const m = p.mix[T.id] || {};
        return {
          id: T.id, sound: (kit[T.id] && kit[T.id].sound) || T.def, vol: num(m.vol, T.vol), pan: num(m.pan, T.pan || 0), pitch: 0,
          rev: num(m.rev, T.rev || 0), dly: num(m.dly, T.dly || 0), mute: false, solo: false,
        };
      }),
      vars: cloneSong(p.vars),
    };
  }
  /** validate a song from storage; returns a clean song or null */
  function sanitizeSong(o) {
    try {
      if (!o || typeof o !== 'object' || !o.vars || !Array.isArray(o.tracks)) return null;
      const base = songFromPreset(presetById(o.preset) || PRESETS[0]);
      const s = Object.assign(base, {
        preset: String(o.preset || base.preset), name: String(o.name || base.name).slice(0, 60), genre: String(o.genre || base.genre).slice(0, 40),
        bpm: clamp(num(+o.bpm, base.bpm), 60, 200), key: U.parseCamelot(o.key) ? o.key : base.key, scale: SCALES[o.scale] ? o.scale : base.scale,
        swing: clamp(num(+o.swing, 50), 50, 75), len: o.len === 32 ? 32 : 16, chordType: CHORD_DEGS[o.chordType] ? o.chordType : 'triad',
        sidechain: clamp(num(+o.sidechain, 0.5), 0, 0.95), cur: VAR_IDS.includes(o.cur) ? o.cur : 'D',
        prog: Array.isArray(o.prog) && o.prog.length ? o.prog.slice(0, 8).map((d) => clamp(Math.round(num(+d, 0)), -7, 14)) : [0],
      });
      s.tracks = TRACKS.map((T, i) => {
        const t = o.tracks[i] || {}, b = base.tracks[i];
        const snd = typeof t.sound === 'string' && (t.sound.startsWith('user:') || (DJ.synth && DJ.synth.SOUNDS[t.sound])) ? t.sound : b.sound;
        return {
          id: T.id, sound: snd, vol: clamp(num(+t.vol, b.vol), 0, 1), pan: clamp(num(+t.pan, b.pan), -1, 1), pitch: clamp(Math.round(num(+t.pitch, 0)), -24, 24),
          rev: clamp(num(+t.rev, b.rev), 0, 1), dly: clamp(num(+t.dly, b.dly), 0, 1), mute: !!t.mute, solo: !!t.solo,
        };
      });
      s.vars = {};
      for (const vid of VAR_IDS) {
        s.vars[vid] = {};
        for (const T of TRACKS) {
          const arr = o.vars[vid] && Array.isArray(o.vars[vid][T.id]) ? o.vars[vid][T.id] : [];
          s.vars[vid][T.id] = to32(arr.map((st) => {
            if (!st || typeof st !== 'object') return null;
            const c = { v: clamp(num(+st.v, 0.8), 0.05, 1) };
            if (st.n != null) c.n = clamp(Math.round(num(+st.n, 0)), -14, 21);
            if (st.l != null) c.l = clamp(Math.round(num(+st.l, 1)), 1, 64);
            if (st.r) c.r = clamp(Math.round(+st.r), 1, 4);
            if (st.g) c.g = 1;
            if (typeof st.s === 'string' && (st.s.startsWith('user:') || (DJ.synth && DJ.synth.SOUNDS[st.s]))) c.s = st.s;
            return c;
          }));
        }
      }
      return s;
    } catch (e) { return null; }
  }

  let song = null;
  const hist = { undo: [], redo: [] };
  const saveSession = U.debounce(() => { if (song) U.store.set('beatlab.session', song); }, 500);
  /** apply an edit with undo support. fn mutates `song`; opts.render = what to refresh */
  function edit(fn, opts) {
    hist.undo.push(JSON.stringify(song));
    if (hist.undo.length > 120) hist.undo.shift();
    hist.redo.length = 0;
    fn();
    changed(opts);
  }
  function changed(opts) {
    saveSession();
    if (S.seq) { S.seq.s = song; S.seq.refresh(); }   // undo/redo replace the song object
    applyMixer();
    if (ui.root) renderAll(opts);
    DJ.bus.emit('beatlab:state', stateInfo());
  }
  function undo() {
    if (!hist.undo.length) { toast('Nothing to undo'); return; }
    hist.redo.push(JSON.stringify(song));
    song = sanitizeSong(JSON.parse(hist.undo.pop())) || song;
    changed();
  }
  function redo() {
    if (!hist.redo.length) { toast('Nothing to redo'); return; }
    hist.undo.push(JSON.stringify(song));
    song = sanitizeSong(JSON.parse(hist.redo.pop())) || song;
    changed();
  }
  const toast = (m, kind) => { if (DJ.toast) DJ.toast(m, kind ? { kind } : undefined); };

  function soundDef(id) {
    if (!id) return null;
    if (id.startsWith('user:')) {
      const u = userSamples.get(id.slice(5));
      return u ? { voice: 'sample', params: { buffer: u.buffer, sampleKey: id, level: 1 }, name: u.name, user: true } : null;
    }
    const s = DJ.synth && DJ.synth.SOUNDS[id];
    return s ? { voice: s.voice, params: s.params, name: s.name, cat: s.cat } : null;
  }
  const soundName = (id) => { const d = soundDef(id); return d ? d.name : '—'; };

  /* ================================================================== *
   * 5. Sequencer core — shared by the realtime scheduler and the offline renderer
   * ================================================================== */
  class SeqRun {
    constructor(sng, skip) { this.s = sng; this.skip = skip || null; this.last = {}; this.refresh(); }
    refresh() { this.k = keyOf(this.s); }
    /** events of global step gs (unswung start time t, step length sd) for variation vid; mask = {trackId:true} or null */
    step(gs, t, sd, vid, mask) {
      const sng = this.s, k = this.k, len = sng.len, si = gs % len, bar = Math.floor(gs / 16);
      const pd = sng.prog.length ? sng.prog[bar % sng.prog.length] : 0;
      const tt = t + (gs % 2 ? ((sng.swing - 50) / 50) * sd : 0);
      const vars = sng.vars[vid] || sng.vars.D;
      const solo = sng.tracks.some((x) => x.solo);
      const out = [];
      for (let ti = 0; ti < TRACKS.length; ti++) {
        const T = TRACKS[ti], tr = sng.tracks[ti];
        if (mask && !mask[T.id]) continue;
        if (tr.mute || (solo && !tr.solo)) continue;
        const st = vars[T.id][si];
        if (!st) continue;
        if (this.skip && this.skip.has(ti + ':' + gs)) { this.skip.delete(ti + ':' + gs); continue; }
        const sid = st.s || tr.sound;
        const snd = soundDef(sid) || soundDef(T.def);
        if (!snd) continue;
        const o = Object.assign({}, snd.params, { bpm: sng.bpm });
        let deg = null;
        if (T.mel) {
          deg = (st.n || 0) + pd;
          const l = Math.max(1, st.l || 1);
          const nx = vars[T.id][(si + l) % len];
          o.dur = l * sd * (nx && nx.g ? 1.04 : T.chord ? 0.96 : 0.9);   // legato into a slide
          if (T.chord) o.notes = chordNotes(deg, k, sng.chordType, T.reg, CHORD_SPREAD[snd.voice]).map((m) => m + tr.pitch);
          else o.note = degMidi(deg, k, T.reg) + tr.pitch;
          if (T.mono) {
            if (st.g && this.last[ti] != null) o.glideFrom = this.last[ti];
            this.last[ti] = o.note;
          }
          if (snd.user) { o.root = degMidi(0, k, T.reg); o.gate = true; if (T.chord) o.note = o.notes[1] || o.notes[0]; }
        } else {
          o.pitch = tr.pitch;
          if (T.id === 'kick') o.note = degMidi(0, k, 33);   // tuned kicks (hardstyle, 808) follow the key
          if (T.id === 'fx') o.dur = Math.max(1, st.l || 16) * sd;
        }
        const reps = st.r || 1;
        for (let r = 0; r < reps; r++) out.push({ ti, t: tt + (r * sd) / reps, voice: snd.voice, o, vel: st.v * (r ? 0.82 : 1), deg, sid });
      }
      return out;
    }
  }

  /* ================================================================== *
   * 6. DSP shared by realtime and offline (JS reverb + its impulse response, one-pole, biquad, limiter)
   * ================================================================== */
  const FV_COMB = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617], FV_AP = [556, 441, 341, 225], FV_SPREAD = 23;
  const FV = { room: 0.72, damp: 0.42, fixed: 0.015, wet: 0.55 };
  /** Freeverb (Jezar's Schroeder–Moorer design), mono in → stereo out, processed block-wise */
  function Freeverb(sr) {
    const sc = sr / 44100;
    const mk = (n) => ({ b: new Float32Array(Math.max(1, Math.round(n * sc))), i: 0, s: 0 });
    const cl = FV_COMB.map(mk), cr = FV_COMB.map((n) => mk(n + FV_SPREAD)), al = FV_AP.map(mk), ar = FV_AP.map((n) => mk(n + FV_SPREAD));
    const fb = FV.room * 0.28 + 0.7, d1 = FV.damp * 0.4, d2 = 1 - d1;
    let tl = new Float32Array(4096), tr = new Float32Array(4096);
    function combs(list, inp, out, n) {
      for (const c of list) {
        const b = c.b, L = b.length;
        let i = c.i, s = c.s;
        for (let k = 0; k < n; k++) {
          const y = b[i];
          s = y * d2 + s * d1 + 1e-20 - 1e-20;
          b[i] = inp[k] * FV.fixed + s * fb;
          out[k] += y;
          if (++i >= L) i = 0;
        }
        c.i = i; c.s = s;
      }
    }
    function aps(list, buf, n) {
      for (const a of list) {
        const b = a.b, L = b.length;
        let i = a.i;
        for (let k = 0; k < n; k++) {
          const bo = b[i], x = buf[k];
          buf[k] = bo - x;
          b[i] = x + bo * 0.5;
          if (++i >= L) i = 0;
        }
        a.i = i;
      }
    }
    return {
      /** adds the wet signal of mono `inp` (n samples) into oL/oR */
      process(inp, oL, oR, n) {
        if (tl.length < n) { tl = new Float32Array(n); tr = new Float32Array(n); }
        tl.fill(0, 0, n); tr.fill(0, 0, n);
        combs(cl, inp, tl, n); combs(cr, inp, tr, n);
        aps(al, tl, n); aps(ar, tr, n);
        for (let k = 0; k < n; k++) { oL[k] += tl[k] * FV.wet; oR[k] += tr[k] * FV.wet; }
      },
    };
  }
  const irCache = new Map();
  /** the reverb's impulse response → used by the realtime ConvolverNode so live and rendered loops match */
  function reverbIR(ctx) {
    const sr = ctx.sampleRate;
    if (irCache.has(sr)) return irCache.get(sr);
    const len = Math.round(sr * 2.6), rv = Freeverb(sr), buf = ctx.createBuffer(2, len, sr);
    const L = buf.getChannelData(0), R = buf.getChannelData(1), inp = new Float32Array(2048);
    for (let b0 = 0; b0 < len; b0 += 2048) {
      const n = Math.min(2048, len - b0);
      inp.fill(0);
      if (b0 === 0) inp[0] = 1;
      rv.process(inp, L.subarray(b0, b0 + n), R.subarray(b0, b0 + n), n);
    }
    // gentle fade so the truncated tail never clicks
    const fade = Math.round(sr * 0.3);
    for (let i = 0; i < fade; i++) { const g = i / fade; L[len - 1 - i] *= g; R[len - 1 - i] *= g; }
    irCache.set(sr, buf);
    return buf;
  }
  const onePoleCoef = (hz, sr) => 1 - Math.exp((-2 * Math.PI * hz) / sr);
  /** RBJ biquad (stereo, direct form I) with per-sub-block coefficient updates for automation */
  function Biquad(type) {
    let b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
    const z = new Float64Array(8);   // x1,x2,y1,y2 per channel
    return {
      set(f, q, sr) {
        const w = (2 * Math.PI * clamp(f, 10, sr * 0.49)) / sr, cs = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al;
        if (type === 'lowpass') { b0 = (1 - cs) / 2 / a0; b1 = (1 - cs) / a0; b2 = b0; }
        else { b0 = (1 + cs) / 2 / a0; b1 = -(1 + cs) / a0; b2 = b0; }
        a1 = (-2 * cs) / a0; a2 = (1 - al) / a0;
      },
      run(L, R, from, to) {
        for (let c = 0; c < 2; c++) {
          const d = c ? R : L, o = c * 4;
          let x1 = z[o], x2 = z[o + 1], y1 = z[o + 2], y2 = z[o + 3];
          for (let i = from; i < to; i++) {
            const x = d[i], y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
            x2 = x1; x1 = x; y2 = y1; y1 = y; d[i] = y;
          }
          z[o] = x1; z[o + 1] = x2; z[o + 2] = y1 + 1e-20 - 1e-20; z[o + 3] = y2;
        }
      },
      reset() { z.fill(0); },
    };
  }
  /** look-ahead peak limiter (≈4 dB on the hottest transients) + normalisation to `ceiling`.
   *  Async: yields to the event loop about every 1 M samples so a long render never blocks the UI (> 50 ms). */
  async function limitAndNormalize(L, R, sr, ceiling) {
    const N = L.length, SLICE = 1 << 20;
    let peak = 0;
    for (let i = 0; i < N; i++) {
      const a = Math.abs(L[i]), b = Math.abs(R[i]); if (a > peak) peak = a; if (b > peak) peak = b;
      if ((i & (SLICE - 1)) === SLICE - 1) await yieldNow();
    }
    if (peak < 1e-6) return 0;
    const thr = peak * 0.63, BS = 64, nb = Math.ceil(N / BS), SLICE_B = SLICE / BS;
    const need = new Float32Array(nb + 1).fill(1);
    for (let b = 0; b < nb; b++) {
      let p = 0;
      const e = Math.min(N, (b + 1) * BS);
      for (let i = b * BS; i < e; i++) { const a = Math.abs(L[i]), c = Math.abs(R[i]); if (a > p) p = a; if (c > p) p = c; }
      need[b] = p > thr ? thr / p : 1;
      if (b % SLICE_B === SLICE_B - 1) await yieldNow();
    }
    const rel = 1 - Math.exp(-BS / (0.08 * sr));
    const env = new Float32Array(nb + 1);
    let g = 1;
    for (let b = 0; b < nb; b++) {
      const want = Math.min(need[b], need[b + 1]);   // one block of look-ahead
      g = want < g ? want : g + (1 - g) * rel;
      if (g > want) g = want;
      env[b] = g;
    }
    let prev = env[0], p2 = 0;
    for (let b = 0; b < nb; b++) {
      const s = b * BS, e = Math.min(N, s + BS), g1 = env[b], step = (g1 - prev) / BS;
      let gg = prev;
      for (let i = s; i < e; i++) {
        gg += step;
        L[i] *= gg; R[i] *= gg;
        const a = Math.abs(L[i]), c = Math.abs(R[i]);
        if (a > p2) p2 = a; if (c > p2) p2 = c;
      }
      prev = g1;
      if (b % SLICE_B === SLICE_B - 1) await yieldNow();
    }
    const k = ceiling / p2;
    for (let i = 0; i < N; i++) {
      L[i] *= k; R[i] *= k;
      if ((i & (SLICE - 1)) === SLICE - 1) await yieldNow();
    }
    return peak;
  }

  /* ================================================================== *
   * 7. Offline renderer
   * ================================================================== */
  const yieldNow = () => new Promise((r) => { try { const ch = new MessageChannel(); ch.port1.onmessage = () => r(); ch.port2.postMessage(0); } catch (e) { setTimeout(r, 0); } });
  const renderRate = () => (DJ.engine && DJ.engine.ctx && DJ.engine.ctx.sampleRate) || (AU.ctx && AU.ctx.sampleRate) || 48000;

  function planLoop(sng, bars, vid) {
    return { bars: Array.from({ length: bars }, () => ({ v: vid, mask: null })), extra: [], lp: null, hp: null, loop: true };
  }
  /** DJ-friendly arrangement in 8-bar phrases: intro (light drums) → groove (+bass) → build (snare roll,
   *  riser, filter up) → drop (full) → outro (groove, then drums only). Beat 1 of bar 1 is at time 0. */
  function planArrangement(sng, bars) {
    const sd = 60 / sng.bpm / 4, bar = sd * 16, beat = sd * 4;
    const intro = bars >= 64 ? 16 : 8, groove = bars >= 48 ? 8 : 0, build = 8, outro = bars >= 64 ? 16 : 8;
    const drop = Math.max(8, bars - intro - groove - build - outro);
    const all = {}; for (const T of TRACKS) all[T.id] = true;
    const without = (...ids) => { const m = Object.assign({}, all); for (const id of ids) delete m[id]; return m; };
    const only = (...ids) => { const m = {}; for (const id of ids) m[id] = true; return m; };
    const LIGHT = only('kick', 'chat', 'perc', 'fx');
    const DRUMS = only('kick', 'clap', 'snare', 'chat', 'ohat', 'perc');
    const NOFX = without('fx');
    const out = [];
    const S0 = { groove: intro, build: intro + groove, drop: intro + groove + build, outro: intro + groove + build + drop };
    for (let b = 0; b < bars; b++) {
      if (b < intro) out.push({ v: 'A', mask: intro >= 16 && b < 8 ? LIGHT : null });
      else if (b < S0.build) out.push({ v: 'B', mask: null });
      else if (b < S0.drop) {
        const last = b === S0.drop - 1;
        // the riser/roll of the arrangement replace the pattern's own FX; the last 8th before the drop is silent
        out.push({ v: 'C', mask: NOFX, maskAt: last ? (s) => (s >= 14 ? only('fx') : NOFX) : null });
      } else if (b < S0.outro) out.push({ v: 'D', mask: null });
      else {
        const k = b - S0.outro;
        out.push(k < outro / 2 ? { v: 'B', mask: null } : { v: 'A', mask: k >= outro - 8 && outro >= 16 ? DRUMS : null });
      }
    }
    const fxI = TI.fx, tBuild = S0.build * bar, tDrop = S0.drop * bar;
    const ex = (t, voice, o, vel, vol, duck) => ({ ti: fxI, t, voice, o: Object.assign({ bpm: sng.bpm }, o || {}), vel, vol, duck });
    const extra = [
      ex(tBuild, 'riser', { dur: build * bar }, 0.9, 0.5),
      ex(tDrop - 4 * bar, 'snareroll', { dur: 4 * bar - 2 * sd, tone: 205 }, 0.85, 0.55),
      ex(tDrop - 2 * beat, 'revcym', { dur: 2 * beat }, 0.8, 0.42),
      ex(tDrop, 'impact', { boom: 1.1 }, 0.9, 0.55, true),   // short sub boom, sidechained, so the drop's kicks stay clear
      ex(tDrop, 'crash', {}, 0.85, 0.42),
      ex(S0.outro * bar, 'downlifter', { dur: 2 * bar }, 0.8, 0.4),
    ];
    for (let b = 8; b < drop; b += 8) extra.push(ex(tDrop + b * bar, 'crash', {}, 0.75, 0.36));
    if (groove) extra.push(ex(S0.groove * bar - 2 * bar, 'sweep', { dur: 2 * bar }, 0.7, 0.35));
    extra.push(ex(intro >= 16 ? 8 * bar : 0, 'crash', {}, 0.6, 0.3));
    const tHp = tDrop - 4 * bar;
    return {
      bars: out, extra, loop: false,
      sections: { intro, groove, build, drop, outro },
      lp: (t) => (t >= tBuild && t < tDrop ? 320 * Math.pow(16000 / 320, (t - tBuild) / (tDrop - tBuild)) : null),
      hp: (t) => (t >= tHp && t < tDrop ? 20 * Math.pow(320 / 20, (t - tHp) / (tDrop - tHp)) : null),
    };
  }

  function hitKey(ev) {
    return ev.voice + '|' + JSON.stringify(ev.o, (k, v) => (k === 'buffer' ? undefined : k === 'bpm' && ev.voice !== 'wobble' && ev.voice !== 'snareroll' && ev.voice !== 'supersaw' ? undefined : v));
  }

  /** Render `sng` to { buffer, bpm, key }. opts: bars, arrange (bars ≥ 32), variation (loop), onProgress(0..1) */
  async function renderSong(sng, opts) {
    const synth = DJ.synth;
    if (!synth || !synth.renderBatch) throw new Error('The synth engine is not loaded');
    const bars = clamp(Math.round(num(opts.bars, 8)), 1, 256);
    const sr = renderRate(), sd = 60 / sng.bpm / 4, barDur = sd * 16;
    const plan = opts.arrange && bars >= 32 ? planArrangement(sng, bars) : planLoop(sng, bars, opts.variation || sng.cur);
    const prog = opts.onProgress || (() => {});
    // 1. events
    const seq = new SeqRun(sng);
    const evs = [];
    for (let b = 0; b < bars; b++) {
      const pb = plan.bars[b];
      for (let s = 0; s < 16; s++) {
        const gs = b * 16 + s;
        for (const ev of seq.step(gs, gs * sd, sd, pb.v, pb.maskAt ? pb.maskAt(s) : pb.mask)) evs.push(ev);
      }
    }
    for (const x of plan.extra) evs.push(x);
    evs.sort((a, b) => a.t - b.t);
    // 2. chokes: mono tracks cut their previous note; the closed hat (and a new open hat) cut the open hat
    const lastMono = {};
    let lastOh = null;
    for (const ev of evs) {
      const T = TRACKS[ev.ti];
      if (T.mono) { const p = lastMono[ev.ti]; if (p && ev.t > p.t) p.cut = Math.min(p.cut || Infinity, ev.t); lastMono[ev.ti] = ev; }
      if (T.id === 'ohat') { if (lastOh && ev.t > lastOh.t) lastOh.cut = Math.min(lastOh.cut || Infinity, ev.t); lastOh = ev; }
      if (T.id === 'chat' && lastOh && ev.t > lastOh.t) lastOh.cut = Math.min(lastOh.cut || Infinity, ev.t);
    }
    // 3. render every distinct hit once
    const keyMap = new Map(), items = [];
    for (const ev of evs) {
      const key = hitKey(ev);
      let idx = keyMap.get(key);
      if (idx == null) { idx = items.length; keyMap.set(key, idx); items.push({ voice: ev.voice, opts: Object.assign({}, ev.o, { vel: 1 }) }); }
      ev.hit = idx;
    }
    prog(0.05);
    const hits = await synth.renderBatch(items, { sampleRate: sr });
    prog(0.35);
    // 4. per-event mix parameters (velocity, volume, StereoPanner-equivalent pan law, sends, choke fade)
    const solo = sng.tracks.some((x) => x.solo);
    const fadeN = Math.round(0.01 * sr);
    const kicks = [];
    for (const ev of evs) {
      const T = TRACKS[ev.ti], tr = sng.tracks[ev.ti], H = hits[ev.hit];
      const g = synth.velGain(ev.vel) * num(ev.vol, tr.vol) * (solo && !tr.solo && ev.vol == null ? 0 : 1);
      const p = clamp(tr.pan, -1, 1);
      if (p <= 0) { const x = (p + 1) * Math.PI / 2; ev.LL = g; ev.RL = g * Math.cos(x); ev.LR = 0; ev.RR = g * Math.sin(x); }
      else { const x = p * Math.PI / 2; ev.LL = g * Math.cos(x); ev.RL = 0; ev.LR = g * Math.sin(x); ev.RR = g; }
      ev.rv = 0.5 * tr.rev; ev.dv = 0.5 * tr.dly;
      ev.grp = T.duck || ev.duck ? 1 : 0;
      ev.s0 = Math.round(ev.t * sr);
      ev.s1 = ev.s0 + (H ? H.length : 0);
      ev.f0 = Infinity;
      if (ev.cut && isFinite(ev.cut)) { const c = Math.round(ev.cut * sr); if (c < ev.s1) { ev.f0 = c; ev.s1 = Math.min(ev.s1, c + fadeN); } }
      if (T.id === 'kick') kicks.push(ev.t);
    }
    // 5. stream: mix → duck → music low-pass → + reverb + delay → master high-pass
    const bodyN = Math.round(bars * barDur * sr), tailN = Math.round(TAIL * sr), totN = bodyN + tailN;
    const outLen = plan.loop ? bodyN : totN;
    const C = window.AudioBuffer;
    const outBuf = C ? new C({ length: outLen, numberOfChannels: 2, sampleRate: sr }) : new (window.OfflineAudioContext)(2, 1, sr).createBuffer(2, outLen, sr);
    const OL = plan.loop ? new Float32Array(totN) : outBuf.getChannelData(0);
    const OR = plan.loop ? new Float32Array(totN) : outBuf.getChannelData(1);
    const BS = 2048;
    const dl = new Float32Array(BS), dr = new Float32Array(BS), ml = new Float32Array(BS), mr = new Float32Array(BS), rs = new Float32Array(BS), ds = new Float32Array(BS);
    const rv = Freeverb(sr);
    const dN = Math.max(128, Math.round(DLY_BEATS * (60 / sng.bpm) * sr));
    const dbl = new Float32Array(dN), dbr = new Float32Array(dN);
    let dpos = 0, lpl = 0, lpr = 0;
    const dc = onePoleCoef(DLY_LP_HZ, sr);
    const duckD = clamp(sng.sidechain, 0, 0.95), beatS = 60 / sng.bpm;
    const duckEv = [];
    if (duckD > 0.001) for (const t of kicks) { duckEv.push({ s: Math.round(t * sr), tg: 1 - duckD, c: onePoleCoef(1 / (2 * Math.PI * DUCK_DOWN), sr) }); duckEv.push({ s: Math.round((t + DUCK_HOLD) * sr), tg: 1, c: onePoleCoef(1 / (2 * Math.PI * beatS * DUCK_REL), sr) }); }
    duckEv.sort((a, b) => a.s - b.s);
    let dk = 0, dg = 1, dtg = 1, dco = 0;
    const lpF = Biquad('lowpass'), hpF = Biquad('highpass');
    let lpOn = false, hpOn = false;
    let ai = 0;
    const active = [];
    for (let b0 = 0, blk = 0; b0 < totN; b0 += BS, blk++) {
      const n = Math.min(BS, totN - b0), b1 = b0 + n;
      dl.fill(0); dr.fill(0); ml.fill(0); mr.fill(0); rs.fill(0); ds.fill(0);
      while (ai < evs.length && evs[ai].s0 < b1) active.push(evs[ai++]);
      for (let k = active.length - 1; k >= 0; k--) {
        const e = active[k], H = hits[e.hit];
        if (H) {
          const from = Math.max(b0, e.s0), to = Math.min(b1, e.s1), HL = H.L, HR = H.R;
          const tl = e.grp ? ml : dl, tr = e.grp ? mr : dr;
          const LL = e.LL, RL = e.RL, LR = e.LR, RR = e.RR, rvA = e.rv, dvA = e.dv, f0 = e.f0;
          for (let i = from; i < to; i++) {
            const j = i - e.s0;
            let x = HL[j], y = HR[j];
            if (i >= f0) { const f = 1 - (i - f0) / fadeN; x *= f; y *= f; }
            const lo = x * LL + y * RL, ro = x * LR + y * RR, q = i - b0;
            tl[q] += lo; tr[q] += ro;
            if (rvA) rs[q] += (lo + ro) * rvA;
            if (dvA) ds[q] += (lo + ro) * dvA;
          }
        }
        if (e.s1 <= b1) { active[k] = active[active.length - 1]; active.pop(); }
      }
      // sidechain duck on the music group
      for (let q = 0; q < n; q++) {
        const s = b0 + q;
        while (dk < duckEv.length && duckEv[dk].s <= s) { dtg = duckEv[dk].tg; dco = duckEv[dk].c; dk++; }
        if (dg !== dtg) { dg += (dtg - dg) * dco; if (Math.abs(dg - dtg) < 1e-5) dg = dtg; }
        ml[q] *= dg; mr[q] *= dg;
      }
      // build filter sweep on the music group
      if (plan.lp) {
        for (let q = 0; q < n; q += 64) {
          const f = plan.lp((b0 + q) / sr), e = Math.min(n, q + 64);
          if (f && f < 18500) { if (!lpOn) { lpF.reset(); lpOn = true; } lpF.set(f, 1.1, sr); lpF.run(ml, mr, q, e); } else lpOn = false;
        }
      }
      // sum + reverb + ping-pong delay
      for (let q = 0; q < n; q++) { dl[q] += ml[q]; dr[q] += mr[q]; }
      rv.process(rs, dl, dr, n);
      for (let q = 0; q < n; q++) {
        const yl = dbl[dpos], yr = dbr[dpos];
        lpl += (yl - lpl) * dc; lpr += (yr - lpr) * dc;
        dbl[dpos] = ds[q] + lpr * DLY_FB;
        dbr[dpos] = lpl * DLY_FB;
        dl[q] += yl; dr[q] += yr;
        if (++dpos >= dN) dpos = 0;
      }
      if (plan.hp) {
        for (let q = 0; q < n; q += 64) {
          const f = plan.hp((b0 + q) / sr), e = Math.min(n, q + 64);
          if (f && f > 21) { if (!hpOn) { hpF.reset(); hpOn = true; } hpF.set(f, 0.8, sr); hpF.run(dl, dr, q, e); } else hpOn = false;
        }
      }
      OL.set(dl.subarray(0, n), b0); OR.set(dr.subarray(0, n), b0);
      if ((blk & 31) === 31) { prog(0.35 + 0.55 * (b1 / totN)); await yieldNow(); }
    }
    // 6. loops wrap their tail onto the start (seamless); tracks fade the tail out
    let L = OL, R = OR;
    if (plan.loop) {
      for (let i = 0; i < tailN; i++) { OL[i % bodyN] += OL[bodyN + i]; OR[i % bodyN] += OR[bodyN + i]; }
      L = outBuf.getChannelData(0); R = outBuf.getChannelData(1);
      L.set(OL.subarray(0, bodyN)); R.set(OR.subarray(0, bodyN));
    } else {
      const f = Math.round(0.4 * sr);
      for (let i = 0; i < f; i++) { const g = i / f; L[totN - 1 - i] *= g; R[totN - 1 - i] *= g; }
    }
    await limitAndNormalize(L, R, sr, Math.pow(10, -1 / 20));
    prog(1);
    return { buffer: outBuf, bpm: sng.bpm, key: sng.key, sections: plan.sections || null, events: evs.length, hits: items.length };
  }

  /* ================================================================== *
   * 8. Realtime audio: bus, scheduler, pads
   * ================================================================== */
  const AU = { ctx: null, own: false, bus: null, toEngine: false };
  const prefs = Object.assign({ bank: 'DRUMS', repeat: 0, vol: 0.85, sendBars: 16, sendMode: 'loop', deck: 1, track: 0 }, U.store.get('beatlab.prefs', {}) || {});
  const savePrefs = U.debounce(() => U.store.set('beatlab.prefs', { bank: prefs.bank, repeat: prefs.repeat, vol: prefs.vol, sendBars: prefs.sendBars, sendMode: prefs.sendMode, deck: prefs.deck, track: prefs.track }), 400);
  let SOFTCLIP = null;
  function softClipCurve() {
    if (SOFTCLIP) return SOFTCLIP;
    const n = 4096, c = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = ((i / (n - 1)) * 2 - 1) * 2, a = Math.abs(x);   // input domain ±2 (pre-gain 0.5)
      const y = a < 0.75 ? a : 0.75 + 0.25 * Math.tanh((a - 0.75) / 0.25);
      c[i] = (Math.sign(x) * y) / 2;
    }
    return (SOFTCLIP = c);
  }

  function ensureAudio() {
    if (AU.ctx) return AU.ctx;
    const eng = DJ.engine;
    let ctx = eng && eng.ctx;
    if (!ctx) {
      const C = window.AudioContext || window.webkitAudioContext;
      if (!C) return null;
      try { ctx = new C({ latencyHint: 'interactive' }); } catch (e) { return null; }
      AU.own = true;
    }
    AU.ctx = ctx;
    try { AU.bus = buildBus(ctx); } catch (e) { console.error('[beatlab] audio bus failed', e); AU.ctx = null; return null; }
    let dest = null;
    try { dest = eng && eng.getInput && eng.getInput('beatlab'); } catch (e) { dest = null; }
    try { AU.bus.out.connect(dest || ctx.destination); AU.toEngine = !!dest; } catch (e) { AU.bus.out.connect(ctx.destination); AU.toEngine = false; }
    applyMixer();
    return ctx;
  }
  function resumeAudio() {
    const c = ensureAudio();
    if (c && c.state !== 'running') {
      if (!AU.own && DJ.engine && DJ.engine.unlock) { try { Promise.resolve(DJ.engine.unlock()).catch(() => {}); } catch (e) { /* */ } }
      try { c.resume().catch(() => {}); } catch (e) { /* */ }
    }
    return c;
  }
  function buildBus(ctx) {
    const g = (v) => { const n = ctx.createGain(); n.gain.value = v; return n; };
    const mono = (n) => { n.channelCount = 1; n.channelCountMode = 'explicit'; n.channelInterpretation = 'speakers'; return n; };
    const B = {};
    B.out = g(prefs.vol);
    B.mix = g(1);
    B.hp = ctx.createBiquadFilter(); B.hp.type = 'highpass'; B.hp.frequency.value = 10; B.hp.Q.value = 0.8;
    B.lp = ctx.createBiquadFilter(); B.lp.type = 'lowpass'; B.lp.frequency.value = Math.min(22000, ctx.sampleRate / 2 - 100); B.lp.Q.value = 0.8;
    const pre = g(0.5), clip = ctx.createWaveShaper(), post = g(2);
    clip.curve = softClipCurve();
    B.mix.connect(B.hp); B.hp.connect(B.lp); B.lp.connect(pre); pre.connect(clip); clip.connect(post); post.connect(B.out);
    B.drums = g(1); B.drums.connect(B.mix);
    B.duck = g(1); B.duck.connect(B.mix);
    B.revIn = mono(g(1));
    const conv = ctx.createConvolver(); conv.normalize = false; conv.buffer = reverbIR(ctx);
    B.revIn.connect(conv); conv.connect(B.mix);
    // ping-pong delay, same topology as the offline one
    B.dlyIn = mono(g(1));
    const dL = ctx.createDelay(3), dR = ctx.createDelay(3), fbL = g(DLY_FB), fbR = g(DLY_FB), merger = ctx.createChannelMerger(2);
    const c = onePoleCoef(DLY_LP_HZ, ctx.sampleRate);
    const pole = () => { try { return ctx.createIIRFilter([c], [1, -(1 - c)]); } catch (e) { const b = ctx.createBiquadFilter(); b.type = 'lowpass'; b.frequency.value = DLY_LP_HZ; b.Q.value = 0.5; return b; } };
    const lpL = pole(), lpR = pole();
    B.dlyIn.connect(dL); dL.connect(lpL); lpL.connect(fbL); fbL.connect(dR); dR.connect(lpR); lpR.connect(fbR); fbR.connect(dL);
    dL.connect(merger, 0, 0); dR.connect(merger, 0, 1); merger.connect(B.mix);
    B.dL = dL; B.dR = dR;
    B.tracks = TRACKS.map((T) => {
      const seq = g(1), vol = g(1), pan = ctx.createStereoPanner ? ctx.createStereoPanner() : g(1), rev = g(0), dly = g(0);
      seq.connect(vol); vol.connect(pan); pan.connect(T.duck ? B.duck : B.drums);
      pan.connect(rev); rev.connect(B.revIn); pan.connect(dly); dly.connect(B.dlyIn);
      return { seq, vol, pan, rev, dly };
    });
    B.analyser = ctx.createAnalyser(); B.analyser.fftSize = 512; B.out.connect(B.analyser);
    B.meterBuf = new Float32Array(512);
    return B;
  }
  /** push song mixer settings (volume, pan, sends, mute/solo, delay time, filter knob) into the realtime graph */
  function applyMixer() {
    const B = AU.bus;
    if (!B || !song) return;
    const t = AU.ctx.currentTime, solo = song.tracks.some((x) => x.solo);
    song.tracks.forEach((tr, i) => {
      const n = B.tracks[i];
      n.seq.gain.setTargetAtTime(tr.mute || (solo && !tr.solo) ? 0 : 1, t, 0.01);
      n.vol.gain.setTargetAtTime(tr.vol, t, 0.02);
      if (n.pan.pan) n.pan.pan.setTargetAtTime(tr.pan, t, 0.02);
      n.rev.gain.setTargetAtTime(tr.rev, t, 0.02);
      n.dly.gain.setTargetAtTime(tr.dly, t, 0.02);
    });
    const dt = DLY_BEATS * (60 / song.bpm);
    B.dL.delayTime.setTargetAtTime(dt, t, 0.05); B.dR.delayTime.setTargetAtTime(dt, t, 0.05);
    B.out.gain.setTargetAtTime(prefs.vol, t, 0.02);
    applyFilter();
  }
  let filterVal = 0;   // −1 (low-pass) … 0 (off) … +1 (high-pass)
  function applyFilter() {
    const B = AU.bus;
    if (!B) return;
    const t = AU.ctx.currentTime, nyq = AU.ctx.sampleRate / 2 - 100, v = filterVal;
    const lp = v < -0.02 ? 20000 * Math.pow(180 / 20000, Math.min(1, -v)) : nyq;
    const hp = v > 0.02 ? 20 * Math.pow(5000 / 20, Math.min(1, v)) : 10;
    B.lp.frequency.setTargetAtTime(Math.min(lp, nyq), t, 0.03); B.hp.frequency.setTargetAtTime(hp, t, 0.03);
    B.lp.Q.setTargetAtTime(Math.abs(v) > 0.02 ? 2.2 : 0.7, t, 0.05); B.hp.Q.setTargetAtTime(Math.abs(v) > 0.02 ? 2.2 : 0.7, t, 0.05);
  }

  /* worker-driven timer keeps scheduling steady even when the tab is in the background */
  function makeTimer(fn) {
    let w = null, id = null;
    try {
      const src = 'var id=null;onmessage=function(e){if(e.data==="start"){if(id===null)id=setInterval(function(){postMessage(0)},' + TICK_MS + ');}else{clearInterval(id);id=null;}};';
      const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
      w = new Worker(url);
      w.onmessage = fn;
      w.onerror = (e) => { if (e && e.preventDefault) e.preventDefault(); w = null; if (S.running) { id = setInterval(fn, TICK_MS); } };
    } catch (e) { w = null; }
    return {
      start() { if (w) w.postMessage('start'); else if (id === null) id = setInterval(fn, TICK_MS); },
      stop() { if (w) w.postMessage('stop'); if (id !== null) { clearInterval(id); id = null; } },
    };
  }

  const S = {
    playing: false, running: false, nextT: 0, gs: 0, seq: null, timer: null, skip: new Set(),
    mono: {}, ohat: null, live: [], uiq: [], flashq: [], pendingVar: null, pendingSong: null, startAt: 0,
    rec: false, recSnap: false, sync: false, realign: false, lastSyncCheck: 0,
    held: new Map(),   // pad index → { hnd, t0, pd, vel, rep, recStep }
  };
  const stepDur = () => 60 / song.bpm / 4;
  const outLatency = () => (AU.ctx ? (AU.ctx.outputLatency || AU.ctx.baseLatency || 0) : 0);

  function startTimer() {
    if (!S.timer) S.timer = makeTimer(tick);
    if (!S.running) { S.running = true; S.timer.start(); }
  }
  function stopTimerIfIdle() {
    if (!S.playing && !anyRepeat() && S.running) { S.running = false; S.timer.stop(); }
  }
  const anyRepeat = () => { for (const v of S.held.values()) if (v.rep) return true; return false; };

  function play() {
    if (S.playing) return;
    const ctx = resumeAudio();
    if (!ctx || !DJ.synth) { toast('Audio is not available in this browser.', 'error'); return; }
    let t0 = ctx.currentTime + 0.08;
    if (S.sync && syncBpm()) {
      const nb = engineNext(4);
      if (nb && nb > ctx.currentTime + 0.02) t0 = nb;
    }
    S.seq = new SeqRun(song, S.skip);
    S.nextT = t0; S.startAt = t0; S.gs = 0; S.playing = true; S.uiq.length = 0; S.realign = false;
    startTimer();
    tick();
    renderTransport();
    DJ.bus.emit('beatlab:state', stateInfo());
  }
  function stop() {
    if (!S.playing) return;
    S.playing = false;
    const ctx = AU.ctx, now = ctx ? ctx.currentTime : 0;
    for (const hd of S.live) if (hd.end > now) hd.stop(now, 0.03);
    S.live.length = 0; S.mono = {}; S.ohat = null; S.uiq.length = 0; S.flashq.length = 0; S.skip.clear();
    if (S.pendingVar) { song.cur = S.pendingVar; S.pendingVar = null; }
    if (S.pendingSong) { applySong(S.pendingSong); S.pendingSong = null; }
    if (AU.bus) { const g = AU.bus.duck.gain; g.cancelScheduledValues(now); g.setTargetAtTime(1, now, 0.02); }
    if (S.rec) { S.rec = false; }
    stopTimerIfIdle();
    showStep(-1);
    renderTransport(); renderVars();
    DJ.bus.emit('beatlab:state', stateInfo());
  }

  function tick() {
    const ctx = AU.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    if (S.playing) {
      if (S.sync) syncTick(now);
      const sd = stepDur();
      if (S.nextT < now - 0.3) {   // fell far behind (suspended context / throttled tab): skip ahead without a burst
        const skip = Math.ceil((now - S.nextT) / sd);
        S.nextT += skip * sd; S.gs += skip;
      }
      while (S.nextT < now + LOOKAHEAD) {
        if (S.gs % 16 === 0) applyPending();
        scheduleStep(S.gs, S.nextT, stepDur());
        S.nextT += stepDur();
        S.gs++;
      }
    }
    // UI queues are drained by the animation loop; keep them short while the Beat Lab is hidden
    while (S.uiq.length > 1 && S.uiq[0].t < now - 0.5) S.uiq.shift();
    if (S.flashq.length > 64) S.flashq = S.flashq.filter((f) => f.t > now - 0.5);
    // note repeat for held pads
    for (const [idx, hd] of S.held) {
      if (!hd.rep) continue;
      while (hd.rep.next < now + LOOKAHEAD) {
        const t = hd.rep.next;
        triggerPad(idx, hd.vel, t, true);
        hd.rep.next += hd.rep.iv;
      }
    }
    if (!S.playing) stopTimerIfIdle();
  }
  function applyPending() {
    if (S.pendingSong) { applySong(S.pendingSong); S.pendingSong = null; renderAll(); }
    if (S.pendingVar) { song.cur = S.pendingVar; S.pendingVar = null; S.seq.last = {}; saveSession(); renderVars(); renderGrid(); renderLCD(); DJ.bus.emit('beatlab:state', stateInfo()); }
  }
  function scheduleStep(gs, t, sd) {
    const evs = S.seq.step(gs, t, sd, song.cur, null);
    for (const ev of evs) {
      fire(ev, false);
      const pi = padForEvent(ev);
      if (pi >= 0) S.flashq.push({ t: ev.t, idx: pi });
    }
    S.uiq.push({ t, si: gs % song.len, gs });
  }
  /** play one event through its track's chain (pads bypass mute/solo) */
  function fire(ev, fromPad) {
    const B = AU.bus, T = TRACKS[ev.ti], tn = B.tracks[ev.ti];
    const hnd = DJ.synth.play(AU.ctx, fromPad ? tn.vol : tn.seq, ev.voice, ev.t, Object.assign({}, ev.o, { vel: ev.vel }));
    if (T.mono) { const p = S.mono[ev.ti]; if (p && p !== hnd) p.stop(ev.t); S.mono[ev.ti] = hnd; }
    if (T.id === 'ohat') { if (S.ohat) S.ohat.stop(ev.t); S.ohat = hnd; }
    if (T.id === 'chat' && S.ohat) { S.ohat.stop(ev.t); S.ohat = null; }
    if (T.id === 'kick') duckAt(ev.t);
    S.live.push(hnd);
    if (S.live.length > 256) { const now = AU.ctx.currentTime; S.live = S.live.filter((x) => x.end > now); }
    return hnd;
  }
  function duckAt(t) {
    const d = clamp(song.sidechain, 0, 0.95);
    if (d <= 0.001 || !AU.bus) return;
    const g = AU.bus.duck.gain, beat = 60 / song.bpm;
    g.setTargetAtTime(1 - d, t, DUCK_DOWN);
    g.setTargetAtTime(1, t + DUCK_HOLD, beat * DUCK_REL);
  }

  /* ---------- sync to the decks ---------- */
  const engineOk = () => DJ.engine && typeof DJ.engine.masterBpm === 'function';
  function engineNext(div) { try { const v = DJ.engine.nextBeatTime(div); return typeof v === 'number' && isFinite(v) ? v : null; } catch (e) { return null; } }
  /** follow the master deck tempo; returns true when a deck is driving the tempo */
  function syncBpm() {
    if (!engineOk()) return false;
    let driving = false, mb = 0;
    try { driving = !!(DJ.engine.masterDeck && DJ.engine.masterDeck()) || engineNext(1) != null; } catch (e) { driving = false; }
    if (!driving) return false;   // no deck loaded / playing: keep our own tempo (masterBpm() has a 128 fallback)
    try { mb = DJ.engine.masterBpm(); } catch (e) { mb = 0; }
    if (mb > 40 && mb < 250 && Math.abs(mb - song.bpm) > 0.004) { song.bpm = Math.round(mb * 100) / 100; applyMixer(); saveSession(); renderTempo(); renderLCD(); }
    return true;
  }
  function syncTick(now) {
    if (now - S.lastSyncCheck < 0.1) return;
    S.lastSyncCheck = now;
    if (!syncBpm()) return;
    const sd = stepDur(), spb = sd * 4;
    if (S.realign) {
      // snap our bar grid onto the master deck's next bar (enabled while already playing)
      S.realign = false;
      const tb = engineNext(4);
      if (tb) {
        let k = Math.round((tb - S.nextT) / sd);
        if (k < 0) k += 16 * Math.ceil(-k / 16);
        S.nextT += tb - (S.nextT + k * sd);
        S.gs += ((16 - ((S.gs + k) % 16)) % 16);
        while (S.nextT < now) { S.nextT += sd; S.gs++; }   // never schedule into the past
      }
      return;
    }
    const nb = engineNext(1);
    if (!nb) return;
    const k = (4 - (S.gs % 4)) % 4, ours = S.nextT + k * sd;
    let diff = nb - ours;
    diff -= Math.round(diff / spb) * spb;
    if (Math.abs(diff) > 0.0015 && Math.abs(diff) < spb * 0.45) S.nextT += clamp(diff * 0.35, -0.006, 0.006);
  }
  function setSync(on) {
    S.sync = !!on;
    if (S.sync) {
      if (!engineOk()) { toast('Sync needs the DJ decks.', 'warn'); S.sync = false; }
      else {
        const driving = syncBpm();
        if (!driving) toast('Beat Lab follows the decks once a deck is playing.');
        if (S.playing && driving) S.realign = true;
      }
    }
    renderTempo(); renderLCD();
    DJ.bus.emit('beatlab:state', stateInfo());
  }

  /* ---------- tempo ---------- */
  function setBpm(b, fromUser) {
    b = Math.round(clamp(num(+b, song.bpm), 60, 200) * 100) / 100;
    if (fromUser && S.sync) { S.sync = false; toast('Sync to decks is off — you changed the tempo.'); }
    if (b === song.bpm) return;
    song.bpm = b;
    applyMixer(); saveSession(); renderTempo(); renderLCD();
    DJ.bus.emit('beatlab:state', stateInfo());
  }
  const taps = [];
  function tapTempo() {
    const t = performance.now() / 1000;
    if (taps.length && t - taps[taps.length - 1] > 2) taps.length = 0;
    taps.push(t);
    if (taps.length > 8) taps.shift();
    if (taps.length >= 3) {
      const iv = (taps[taps.length - 1] - taps[0]) / (taps.length - 1);
      setBpm(60 / iv, true);
    }
  }

  /* ---------- variations, presets ---------- */
  function selectVar(v) {
    if (!VAR_IDS.includes(v)) return;
    if (copyMode) { pasteVar(v); return; }
    if (S.playing) { S.pendingVar = v === song.cur ? null : v; renderVars(); return; }
    song.cur = v; S.pendingVar = null;
    saveSession(); renderVars(); renderGrid(); renderLCD();
    DJ.bus.emit('beatlab:state', stateInfo());
  }
  function applySong(ns) {
    song = ns;
    if (S.seq) { S.seq.s = song; S.seq.last = {}; S.seq.refresh(); }
    applyMixer(); saveSession();
    DJ.bus.emit('beatlab:state', stateInfo());
  }
  function loadPreset(id, opts) {
    const p = presetById(id);
    if (!p) return;
    const ns = songFromPreset(p);
    if (S.sync && syncBpm()) ns.bpm = song.bpm;
    hist.undo.push(JSON.stringify(song)); hist.redo.length = 0;
    if (S.playing && !(opts && opts.now)) { S.pendingSong = ns; renderPresets(); toast(p.genre + ' starts on the next bar'); return; }
    applySong(ns);
    renderAll();
  }

  /* ---------- pads ---------- */
  const PAD_CODES = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyZ', 'KeyX', 'KeyC', 'KeyV'];
  const PAD_KEYS = ['1', '2', '3', '4', 'Q', 'W', 'E', 'R', 'A', 'S', 'D', 'F', 'Z', 'X', 'C', 'V'];
  const BANKS = ['DRUMS', 'BASS', 'CHORDS', 'FX'];
  /* DOM order: top row first. DRUMS: MPC style, kick bottom-left */
  const DRUM_PADS = [
    { s: 'conga', l: 'Conga', c: '#27d3a6' }, { s: 'clave', l: 'Clave', c: '#27d3a6' }, { s: 'ride', l: 'Ride', c: '#a5e23a' }, { s: 'crash', l: 'Crash', c: '#a5e23a' },
    { s: 'tomlo', l: 'Tom Low', c: '#3a8bff' }, { s: 'tommid', l: 'Tom Mid', c: '#3a8bff' }, { s: 'tomhi', l: 'Tom High', c: '#3a8bff' }, { s: 'cowbell', l: 'Cowbell', c: '#27d3a6' },
    { t: 'ohat', l: 'Open Hat', c: '#a5e23a' }, { t: 'perc', l: 'Perc', c: '#27d3a6' }, { s: 'rim', l: 'Rim', c: '#ffb22e' }, { s: 'shaker', l: 'Shaker', c: '#ffe14d' },
    { t: 'kick', l: 'Kick', c: '#ff3b47' }, { t: 'clap', l: 'Clap', c: '#ff7a2f' }, { t: 'snare', l: 'Snare', c: '#ffb22e' }, { t: 'chat', l: 'Closed Hat', c: '#ffe14d' },
  ];
  const FX_PADS = [
    { s: 'snareroll', l: 'Snare Roll', beats: 4 }, { s: 'vox_ah', l: 'Vox Ah', beats: 1 }, { s: 'vox_oh', l: 'Vox Oh', beats: 1 }, { s: 'voxhey', l: 'Vox Hey', beats: 0.5 },
    { s: 'horn', l: 'Air Horn' }, { s: 'siren', l: 'Siren', beats: 4 }, { s: 'laser', l: 'Laser' }, { s: 'zap', l: 'Zap' },
    { s: 'sweep', l: 'Sweep Up', beats: 4 }, { s: 'sweepdown', l: 'Sweep Down', beats: 4 }, { s: 'revcym', l: 'Rev Cymbal', beats: 4 }, { s: 'subdrop', l: 'Sub Drop' },
    { s: 'riser', l: 'Riser', beats: 8 }, { s: 'downlifter', l: 'Down\u00adlifter', beats: 4 }, { s: 'impact', l: 'Impact' }, { s: 'crashfx', l: 'Crash' },
  ];
  const FX_COLORS = ['#ff4fa3', '#e04ce8', '#ffb22e', '#2ec8ec'];
  /** pad index → degree for BASS/CHORDS (bottom-left = 0, rising left→right, bottom→top) */
  const padDeg = (i) => (3 - Math.floor(i / 4)) * 4 + (i % 4);

  /** everything needed to play pad i of the current bank */
  function padDesc(i, bank) {
    bank = bank || prefs.bank;
    const k = keyOf(song), user = userSamples.get(bank + ':' + i);
    if (bank === 'DRUMS') {
      const d = DRUM_PADS[i];
      const ti = d.t ? TI[d.t] : TI.perc;
      const tr = song.tracks[ti];
      let snd = d.t ? soundDef(tr.sound) : soundDef(d.s);
      if (user && !d.t) snd = { voice: 'sample', params: { buffer: user.buffer, sampleKey: 'user:' + bank + ':' + i }, name: user.name, user: true };
      const o = Object.assign({}, snd ? snd.params : {}, { bpm: song.bpm, pitch: d.t ? tr.pitch : 0 });
      if (d.t === 'kick') o.note = degMidi(0, k, 33);
      // track pads (kick, clap, …) play their track's sound — a dropped sample becomes that sound; the others play fixed sounds
      return {
        bank, i, ti, voice: snd ? snd.voice : 'kick', o, label: d.t ? d.l : user ? user.name : d.l, sub: d.t ? soundName(tr.sound) : '', color: d.c,
        user: d.t ? String(tr.sound).startsWith('user:') : !!user, rec: d.t ? { ti, s: null } : { ti, s: user ? 'user:' + bank + ':' + i : d.s },
      };
    }
    if (bank === 'BASS') {
      const deg = padDeg(i), ti = TI.bass, tr = song.tracks[ti];
      const snd = user ? { voice: 'sample', params: { buffer: user.buffer, root: degMidi(0, k, TRACKS[ti].reg), gate: true }, user: true } : soundDef(tr.sound) || soundDef('bsub');
      const note = degMidi(deg, k, TRACKS[ti].reg) + tr.pitch;
      return { bank, i, ti, voice: snd.voice, o: Object.assign({}, snd.params, { bpm: song.bpm, note, dur: 8 }), gate: 0.06, label: user ? user.name : noteName(note, k), sub: deg % 7 === 0 ? 'ROOT' : roman(deg, k), color: deg % 7 === 0 ? '#3a8bff' : '#2ec8ec', deg, rec: { ti, n: deg } };
    }
    if (bank === 'CHORDS') {
      const d = padDeg(i), seventh = d >= 8, deg = seventh ? d - 8 : d, type = seventh ? (song.chordType === '9' ? '9' : '7') : 'triad';
      const ti = TI.chords, tr = song.tracks[ti];
      const snd = user ? { voice: 'sample', params: { buffer: user.buffer, root: degMidi(0, k, TRACKS[ti].reg), gate: true }, user: true } : soundDef(tr.sound) || soundDef('csaw');
      const notes = chordNotes(deg, k, type, TRACKS[ti].reg, CHORD_SPREAD[snd.voice]).map((m) => m + tr.pitch);
      return { bank, i, ti, voice: snd.voice, o: Object.assign({}, snd.params, { bpm: song.bpm, notes, note: degMidi(deg, k, TRACKS[ti].reg) + tr.pitch, dur: 8 }), gate: 0.18, label: user ? user.name : chordName(deg, k, type), sub: roman(deg, k) + (seventh ? '7' : ''), color: seventh ? '#a05cff' : '#5f5cff', deg, rec: { ti, n: deg } };
    }
    const f = FX_PADS[i], ti = TI.fx, beat = 60 / song.bpm;
    const snd = user ? { voice: 'sample', params: { buffer: user.buffer }, user: true } : soundDef(f.s);
    const o = Object.assign({}, snd ? snd.params : {}, { bpm: song.bpm });
    if (f.beats) o.dur = f.beats * beat;
    if (snd && snd.voice === 'vox') o.note = degMidi(0, k, 64);
    return { bank, i, ti, voice: snd ? snd.voice : 'impact', o, label: user ? user.name : f.l, sub: '', color: FX_COLORS[Math.floor(i / 4)], rec: { ti, s: user ? 'user:' + bank + ':' + i : f.s, l: Math.round((f.beats || 1) * 4) } };
  }
  /** which pad of the visible bank lights for a sequencer event */
  function padForEvent(ev) {
    const T = TRACKS[ev.ti], bank = prefs.bank;
    if (bank === 'DRUMS') {
      if (T.mel || T.id === 'fx') return -1;
      if (ev.sid && T.id === 'perc') { const j = DRUM_PADS.findIndex((d) => d.s === ev.sid); if (j >= 0) return j; }
      return DRUM_PADS.findIndex((d) => d.t === T.id);
    }
    if (bank === 'BASS' && T.id === 'bass' && ev.deg != null) { for (let i = 0; i < 16; i++) if (padDeg(i) === ev.deg) return i; return -1; }
    if (bank === 'CHORDS' && T.id === 'chords' && ev.deg != null) { const d = ((ev.deg % 7) + 7) % 7; for (let i = 0; i < 16; i++) if (padDeg(i) === d) return i; return -1; }
    if (bank === 'FX' && T.id === 'fx') return FX_PADS.findIndex((f) => f.s === ev.sid);
    return -1;
  }

  function triggerPad(i, vel, t, isRepeat) {
    const pd = padDesc(i);
    const hnd = fire({ ti: pd.ti, t, voice: pd.voice, o: pd.o, vel }, true);
    S.flashq.push({ t, idx: i });
    const rec = S.rec && S.playing ? recordHit(pd, vel, t, !!isRepeat) : null;
    return { hnd, pd, rec };
  }
  function padDown(i, vel) {
    const ctx = resumeAudio();
    if (!ctx || !DJ.synth) { toast('Audio is not available in this browser.', 'error'); return; }
    if (S.held.has(i)) padUp(i);
    const t = ctx.currentTime + 0.004;
    const { hnd, pd, rec } = triggerPad(i, vel, t, false);
    const hd = { hnd, t0: t, pd, vel, rep: null, recStep: rec && TRACKS[pd.ti].mel ? rec : null };
    const rate = [0, 2, 1, 0.5][prefs.repeat] || 0;
    if (rate && pd.bank !== 'FX' && !pd.gate) {
      const iv = rate * stepDur();
      let next = t + iv;
      if (S.playing) {
        // lock repeats to the running grid
        const q = Math.max(1, Math.round(rate));
        const base = S.nextT - (rate >= 1 ? (S.gs % q) * stepDur() : 0);
        next = base - Math.floor((base - t) / iv) * iv;
        while (next <= t + 0.01) next += iv;
      }
      hd.rep = { iv, next };
      startTimer();
    }
    S.held.set(i, hd);
    lightPad(i, true);
  }
  function padUp(i) {
    const hd = S.held.get(i);
    if (!hd) return;
    S.held.delete(i);
    const ctx = AU.ctx, now = ctx ? ctx.currentTime : 0;
    if (hd.pd.gate && hd.hnd) hd.hnd.stop(now, hd.pd.gate);
    if (hd.recStep) { hd.recStep.l = clamp(Math.round((now - hd.t0) / stepDur()), 1, 32); saveSession(); renderGridRow(hd.pd.ti); }
    stopTimerIfIdle();
    lightPad(i, false);
  }
  function releaseAllPads() { for (const i of [...S.held.keys()]) padUp(i); }

  /** REC: write a live hit into the pattern on the nearest step of what the player heard */
  function recordHit(pd, vel, t, exact) {
    const sd = stepDur(), len = song.len;
    const heard = exact ? t : t - outLatency();
    const gsF = S.gs - (S.nextT - heard) / sd;
    const gq = Math.round(gsF), si = ((gq % len) + len) % len;
    const bar = Math.floor(gq / 16), pdg = song.prog.length ? song.prog[((bar % song.prog.length) + song.prog.length) % song.prog.length] : 0;
    if (!S.recSnap) { hist.undo.push(JSON.stringify(song)); hist.redo.length = 0; S.recSnap = true; }
    const T = TRACKS[pd.rec.ti];
    const st = { v: Math.round(clamp(vel, 0.1, 1) * 100) / 100 };
    if (T.mel) { st.n = pd.rec.n - pdg; st.l = 1; }
    if (pd.rec.s) st.s = pd.rec.s;
    if (pd.rec.l) st.l = pd.rec.l;
    song.vars[song.cur][T.id][si] = st;
    if (gq >= S.gs) S.skip.add(pd.rec.ti + ':' + gq);   // not scheduled yet: the live hit already sounded
    saveSession();
    renderCell(pd.rec.ti, si);
    return st;
  }

  /* ================================================================== *
   * 9. Pattern tools: clear, randomize, copy, steps
   * ================================================================== */
  let copyMode = false;
  function clearVar() {
    edit(() => { for (const T of TRACKS) song.vars[song.cur][T.id] = to32([]); });
    toast('Pattern ' + song.cur + ' cleared');
  }
  function clearTrack(ti) {
    edit(() => { song.vars[song.cur][TRACKS[ti].id] = to32([]); });
  }
  function pasteVar(target) {
    copyMode = false;
    const src = song.cur;
    if (target !== src) {
      edit(() => { song.vars[target] = cloneSong(song.vars[src]); });
      toast('Copied ' + src + ' → ' + target);
    }
    renderVars(); renderTools();
  }
  const rnd = () => Math.random();
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  /** genre-aware randomize of the current variation: rhythms and contours stay true to the preset's style */
  function randomize() {
    const p = presetById(song.preset) || PRESETS[0];
    edit(() => {
      const V = song.vars[song.cur], ref = p.vars.D, refB = p.vars.B, len = song.len;
      const on = (arr, i) => !!(arr && arr[i]);
      // kick: keep a four-on-the-floor; otherwise mutate the reference groove
      const four = [0, 4, 8, 12].every((i) => on(ref.kick, i));
      V.kick = to32([]).map((_, i) => {
        if (four) return i % 4 === 0 ? { v: i % 16 === 0 ? 1 : 0.8 } : rnd() < (i % 16 === 14 || i % 16 === 15 ? 0.1 : 0.02) ? { v: 0.55 } : null;
        let src = on(ref.kick, i) || on(refB.kick, i);
        if (src && i % 16 && rnd() < 0.25) src = false;
        if (!src && i % 2 === 0 && rnd() < 0.08) src = true;
        return src || i % 16 === 0 ? { v: i % 16 === 0 ? 1 : 0.8 } : null;
      });
      // backbeat: keep the preset's clap/snare positions, add ghosts
      for (const id of ['clap', 'snare']) {
        V[id] = to32([]).map((_, i) => (on(ref[id], i) ? { v: ref[id][i].v } : rnd() < 0.07 ? { v: 0.35 } : null));
      }
      // hats: density from the preset, random accents, ratchet rolls where the genre uses them
      const rolls = ref.chat.some((s) => s && s.r);
      const dens = ref.chat.filter(Boolean).length / 32;
      V.chat = to32([]).map((_, i) => {
        const base = on(ref.chat, i) ? 0.85 : dens * 0.5;
        if (rnd() >= base) return null;
        const st = { v: i % 4 === 2 ? 0.8 : pick([0.35, 0.55, 0.8]) };
        if (rolls && rnd() < 0.14) st.r = pick([2, 3, 4]);
        return st;
      });
      V.ohat = to32([]).map((_, i) => (on(ref.ohat, i) ? (rnd() < 0.9 ? { v: 0.8 } : null) : rnd() < 0.04 ? { v: 0.55 } : null));
      const pdens = Math.max(0.12, (ref.perc.filter(Boolean).length + refB.perc.filter(Boolean).length) / 64);
      const psnd = ref.perc.filter((s) => s && s.s).map((s) => s.s);
      V.perc = to32([]).map((_, i) => (rnd() < pdens * (i % 2 ? 1.2 : 0.7) ? (psnd.length ? { v: pick([0.55, 0.75, 1]), s: pick(psnd) } : { v: pick([0.55, 0.8]) }) : null));
      // bass: keep the reference rhythm, new chord tones
      const bassRef = ref.bass.some(Boolean) ? ref.bass : refB.bass;
      V.bass = bassRef.map((s, i) => (s ? Object.assign({}, s, { n: i % 8 === 0 ? 0 : pick([0, 0, 0, 7, 4, 2, -3, 5]), g: s.g && rnd() < 0.7 ? 1 : undefined }) : null)).map((s) => (s && rnd() < 0.08 ? null : s));
      // chords: reference rhythm (or a stab pattern)
      const chRef = ref.chords.some(Boolean) ? ref.chords : p.vars.C.chords;
      V.chords = chRef.map((s) => (s ? Object.assign({}, s) : null));
      // lead: random walk over chord tones on the reference rhythm (or offbeat 8ths)
      const ldRef = ref.lead.some(Boolean) ? ref.lead : to32(M('. . 0 . . . 0 . . . 0 . . . 0 .'));
      let n = pick([0, 2, 4, 7]);
      V.lead = ldRef.map((s) => {
        if (!s) return null;
        n = clamp(n + pick([-2, -1, 0, 1, 2, 2, -2, 3]), -2, 9);
        if (rnd() < 0.5) n = [0, 2, 4, 7, 9].reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a));
        return Object.assign({}, s, { n });
      });
      // progression from the genre's pool
      if (rnd() < 0.6) song.prog = pick(PROG_POOL[keyOf(song).minor ? 'minor' : 'major']).slice();
      if (len === 16) for (const T of TRACKS) V[T.id] = to32(V[T.id].slice(0, 16));
    });
    toast('New ' + song.genre + ' groove on ' + song.cur);
  }
  /** tap on a drum step: off → on → accent → off (melodic tracks open the note editor) */
  function cycleStep(ti, si) {
    const arr = song.vars[song.cur][TRACKS[ti].id], st = arr[si];
    let next;
    if (!st) next = { v: 0.8 };
    else if (st.v < 0.95) next = Object.assign({}, st, { v: 1 });
    else next = null;
    setStep(ti, si, next);
    return next;
  }
  function setStep(ti, si, st, noUndo) {
    const f = () => {
      const arr = song.vars[song.cur][TRACKS[ti].id];
      arr[si] = st;
      if (song.len === 16) arr[si + 16] = cloneStep(st);
    };
    if (noUndo) { f(); saveSession(); renderCell(ti, si); } else { edit(f, { cells: [[ti, si]] }); }
  }
  function setLen(len) {
    if (len === song.len) return;
    edit(() => {
      if (len === 32) {
        for (const vid of VAR_IDS) for (const T of TRACKS) {
          const a = song.vars[vid][T.id];
          if (!a.slice(16).some(Boolean)) for (let i = 0; i < 16; i++) a[16 + i] = cloneStep(a[i]);
        }
      }
      song.len = len;
    });
  }

  /* ================================================================== *
   * 10. Send to deck / export / save / load / custom samples
   * ================================================================== */
  let busy = false;
  async function renderForOutput() {
    const bars = prefs.sendBars, arrange = prefs.sendMode === 'arrange' && bars >= 32;
    return renderSong(cloneSong(song), { bars, arrange, variation: song.cur, onProgress: (p) => setBusy(p) });
  }
  function outputTitle() {
    const bars = prefs.sendBars, arrange = prefs.sendMode === 'arrange' && bars >= 32;
    return song.name + (arrange ? ' (' + bars + '-bar mix)' : ' ' + song.cur + ' ' + VAR_NAMES[song.cur].toLowerCase() + ' loop');
  }
  async function sendToDeck(deck) {
    if (busy) return;
    if (!DJ.library || typeof DJ.library.addBuffer !== 'function') { toast('The music library is not available, so the beat cannot go to a deck. Use Export instead.', 'warn'); return; }
    busy = true; setBusy(0);
    try {
      const r = await renderForOutput();
      const t = await DJ.library.addBuffer(r.buffer, { title: outputTitle(), artist: 'Beat Lab', genre: song.genre, source: 'beatlab', bpm: r.bpm, firstBeat: 0, key: r.key });
      if (DJ.library.loadToDeck) await DJ.library.loadToDeck(t.id, deck);
      else if (DJ.engine && DJ.engine.loadTrack) await DJ.engine.loadTrack(deck, t);
      prefs.deck = deck; savePrefs();
      toast('Sent "' + outputTitle() + '" to deck ' + deck, 'ok');
    } catch (e) {
      console.error('[beatlab] send failed', e);
      toast('Could not send to the deck: ' + (e && e.message ? e.message : e), 'error');
    } finally { busy = false; setBusy(null); }
  }
  const safeName = (s) => String(s || 'beat').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'beat';
  async function exportAudio() {
    if (busy) return;
    busy = true; setBusy(0);
    let r;
    try { r = await renderForOutput(); } catch (e) { busy = false; setBusy(null); toast('Render failed: ' + e.message, 'error'); return; }
    busy = false; setBusy(null);
    const base = safeName(song.name) + '-' + Math.round(song.bpm) + 'bpm-' + safeName(song.key);
    const secs = r.buffer.duration;
    const body = h('div', null,
      h('p', { text: outputTitle() + ' · ' + U.fmtTime(secs, false) + ' · ' + U.fmtBpm(r.bpm) + ' BPM · key ' + r.key }),
      h('p', { class: 'dj-note', text: 'WAV keeps full quality. Where WAV files can\'t be saved, the beat is recorded in real time to a .webm file instead.' }));
    const status = h('p', { class: 'bl-export-status', role: 'status' });
    const webmRow = h('div', { class: 'bl-export-webm' });
    body.append(status, webmRow);
    let state = 'idle', webm = null, closeFn = null;
    const saveWebm = async () => {
      const res2 = await DJ.saveFile(webm, base + '.webm');
      if ((res2 === 'saved' || res2 === 'downloaded') && closeFn) closeFn();
    };
    const m = DJ.modal.open({
      title: 'Export beat', body,
      onClose: () => { state = 'closed'; },
      actions: [
        { label: 'Close' },
        {
          label: 'Save WAV', primary: true, keepOpen: true,
          onClick: async (close) => {
            closeFn = close;
            if (state === 'recording') return;
            const res = await DJ.saveFile(DJ.util.encodeWav(r.buffer), base + '.wav');
            if (res === 'rejected_extension') {
              if (webm) { saveWebm(); return; }
              state = 'recording';
              status.textContent = 'WAV files are not accepted here — recording ' + U.fmtTime(secs, false) + ' in real time to .webm…';
              webm = await recordWebm(r.buffer, (p) => { if (state === 'recording') status.textContent = 'Recording .webm… ' + Math.round(p * 100) + '%'; }, () => state === 'closed');
              if (state === 'closed') return;
              state = 'idle';
              if (!webm) { status.textContent = 'Recording is not available in this browser.'; return; }
              status.textContent = 'Recorded ' + Math.round(webm.size / 1024) + ' KB.';
              // saving needs a fresh click (the recording took longer than the browser's click allowance)
              webmRow.textContent = '';
              webmRow.append(h('button', { class: 'dj-btn dj-btn-primary', type: 'button', text: 'Save .webm', onclick: saveWebm }));
            } else if (res === 'saved' || res === 'downloaded') close();
          },
        },
      ],
    });
    closeFn = m.close;
  }
  /** play a rendered buffer silently into a MediaRecorder (real time) and return the .webm blob */
  async function recordWebm(buffer, onProgress, cancelled) {
    const ctx = resumeAudio();
    if (!ctx || !window.MediaRecorder || !ctx.createMediaStreamDestination) return null;
    const dest = ctx.createMediaStreamDestination();
    const src = ctx.createBufferSource();
    src.buffer = buffer; src.connect(dest);
    const mime = ['audio/webm;codecs=opus', 'audio/webm'].find((m) => { try { return MediaRecorder.isTypeSupported(m); } catch (e) { return false; } }) || '';
    let rec;
    try { rec = new MediaRecorder(dest.stream, mime ? { mimeType: mime, audioBitsPerSecond: 192000 } : undefined); } catch (e) { return null; }
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    const done = new Promise((res) => { rec.onstop = res; });
    rec.start(250);
    const t0 = ctx.currentTime + 0.05;
    src.start(t0);
    let iv = 0;
    await new Promise((res) => {
      src.onended = res;
      iv = setInterval(() => {
        if (cancelled && cancelled()) { try { src.stop(); } catch (e) { res(); } return; }
        if (onProgress) onProgress(clamp((ctx.currentTime - t0) / buffer.duration, 0, 1));
      }, 250);
    });
    clearInterval(iv);
    await U.sleep(200);
    try { rec.stop(); } catch (e) { /* already inactive */ }
    await done;
    try { src.disconnect(); } catch (e) { /* */ }
    if (cancelled && cancelled()) return null;
    return new Blob(chunks, { type: 'audio/webm' });
  }

  const PATTERN_KEY = 'beatlab.patterns';
  function userPatterns() { const a = U.store.get(PATTERN_KEY, []); return Array.isArray(a) ? a : []; }
  function savePatternDialog() {
    const input = h('input', { class: 'dj-input', type: 'text', maxlength: 60, value: song.name, 'aria-label': 'Pattern name' });
    const body = h('div', null, h('label', { class: 'dj-label', text: 'Name' }), input,
      h('p', { class: 'dj-note', text: 'Saves all four variations, the sounds, mixer and tempo in this browser.' }));
    const doSave = (close) => {
      const name = input.value.trim().slice(0, 60) || song.name;
      const list = userPatterns();
      const existing = list.findIndex((x) => x.name === name);
      const entry = { id: existing >= 0 ? list[existing].id : U.uid('pat'), name, savedAt: Date.now(), song: Object.assign(cloneSong(song), { name }) };
      if (existing >= 0) list[existing] = entry; else list.unshift(entry);
      if (list.length > 60) list.length = 60;
      if (!U.store.set(PATTERN_KEY, list)) { toast('Could not save — browser storage is full or blocked.', 'error'); return false; }
      song.name = name; saveSession(); renderLCD();
      toast('Saved "' + name + '"', 'ok');
      close();
      return true;
    };
    const m = DJ.modal.open({ title: 'Save pattern', body, actions: [{ label: 'Cancel' }, { label: 'Save', primary: true, keepOpen: true, onClick: doSave }] });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSave(m.close); } });
    setTimeout(() => { input.focus(); input.select(); }, 40);
  }
  function loadPatternDialog() {
    const list = userPatterns();
    const box = h('div', { class: 'bl-patlist' });
    const draw = () => {
      box.textContent = '';
      const items = userPatterns();
      if (!items.length) { box.append(h('p', { class: 'dj-note', text: 'No saved patterns yet. Make a beat and press SAVE.' })); return; }
      for (const it of items) {
        const s = it.song || {};
        box.append(h('div', { class: 'bl-patrow' },
          h('div', { class: 'bl-patinfo' }, h('b', { text: it.name }), h('span', { text: [s.genre, s.bpm ? U.fmtBpm(+s.bpm) + ' BPM' : '', s.key, new Date(it.savedAt || 0).toLocaleDateString()].filter(Boolean).join(' · ') })),
          h('button', { class: 'dj-btn dj-btn-small dj-btn-primary', type: 'button', text: 'Load', onclick: () => {
            const ns = sanitizeSong(it.song);
            if (!ns) { toast('That pattern could not be read.', 'error'); return; }
            hist.undo.push(JSON.stringify(song)); hist.redo.length = 0;
            if (S.playing) { S.pendingSong = ns; toast('"' + it.name + '" starts on the next bar'); } else { applySong(ns); renderAll(); }
            DJ.modal.closeAll();
          } }),
          h('button', { class: 'dj-btn dj-btn-small', type: 'button', text: 'Delete', 'aria-label': 'Delete ' + it.name, onclick: () => {
            U.store.set(PATTERN_KEY, userPatterns().filter((x) => x.id !== it.id)); draw();
          } })));
      }
    };
    draw();
    DJ.modal.open({ title: 'My patterns' + (list.length ? ' (' + list.length + ')' : ''), body: box, wide: false });
  }

  /* custom pad samples, persisted in IndexedDB as the original file */
  const IDB = {
    db: null,
    open() {
      if (this.p) return this.p;
      this.p = new Promise((res) => {
        try {
          const rq = indexedDB.open('djbooth-beatlab', 1);
          rq.onupgradeneeded = () => { rq.result.createObjectStore('samples'); };
          rq.onsuccess = () => { this.db = rq.result; res(this.db); };
          rq.onerror = () => res(null);
          rq.onblocked = () => res(null);
        } catch (e) { res(null); }
      });
      return this.p;
    },
    async put(key, val) { const db = await this.open(); if (!db) return; try { db.transaction('samples', 'readwrite').objectStore('samples').put(val, key); } catch (e) { /* quota */ } },
    async del(key) { const db = await this.open(); if (!db) return; try { db.transaction('samples', 'readwrite').objectStore('samples').delete(key); } catch (e) { /* */ } },
    async all() {
      const db = await this.open();
      if (!db) return [];
      return new Promise((res) => {
        try {
          const out = [], rq = db.transaction('samples').objectStore('samples').openCursor();
          rq.onsuccess = () => { const c = rq.result; if (c) { out.push([c.key, c.value]); c.continue(); } else res(out); };
          rq.onerror = () => res(out);
        } catch (e) { res([]); }
      });
    },
  };
  async function decodeFile(blob) {
    const ab = await blob.arrayBuffer();
    const C = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const ctx = AU.ctx || (C ? new C(2, 1, renderRate()) : null);
    if (!ctx) throw new Error('no audio decoder');
    const buf = await ctx.decodeAudioData(ab);
    // keep at most 12 s, trim leading silence so hits are tight
    const sr = buf.sampleRate, d0 = buf.getChannelData(0);
    let start = 0;
    while (start < d0.length && start < sr * 0.5 && Math.abs(d0[start]) < 0.003) start++;
    const len = Math.min(buf.length - start, Math.round(sr * 12));
    if (start === 0 && len === buf.length) return buf;
    const out = new AudioBuffer({ length: Math.max(1, len), numberOfChannels: buf.numberOfChannels, sampleRate: sr });
    for (let c = 0; c < buf.numberOfChannels; c++) out.getChannelData(c).set(buf.getChannelData(c).subarray(start, start + len));
    return out;
  }
  async function assignSample(bank, i, file, quiet) {
    try {
      const buffer = await decodeFile(file);
      const name = String(file.name || 'Sample').replace(/\.[a-z0-9]+$/i, '').slice(0, 24);
      const key = bank + ':' + i;
      userSamples.set(key, { name, buffer });
      if (bank === 'DRUMS' && DRUM_PADS[i].t) {
        const ti = TI[DRUM_PADS[i].t];
        if (quiet) { if (song.tracks[ti].sound === 'user:' + key) { /* restored */ } }
        else edit(() => { song.tracks[ti].sound = 'user:' + key; });
      }
      if (!quiet) {
        IDB.put(key, { name, blob: file });
        toast((DRUM_PADS[i] && bank === 'DRUMS' && DRUM_PADS[i].t ? TRACKS[TI[DRUM_PADS[i].t]].name + ' now plays ' : 'Pad now plays ') + name, 'ok');
      }
      renderPads(); renderGridHeaders(); renderInspector();
    } catch (e) {
      if (!quiet) toast('That file could not be decoded as audio.', 'error');
    }
  }
  function clearSample(bank, i) {
    const key = bank + ':' + i;
    userSamples.delete(key);
    IDB.del(key);
    if (bank === 'DRUMS' && DRUM_PADS[i].t) {
      const ti = TI[DRUM_PADS[i].t];
      if (song.tracks[ti].sound === 'user:' + key) {
        const kit = DJ.synth && DJ.synth.KITS[song.kit];
        edit(() => { song.tracks[ti].sound = (kit && kit.voices[TRACKS[ti].id] && kit.voices[TRACKS[ti].id].sound) || TRACKS[ti].def; });
      }
    }
    renderPads();
  }
  async function restoreSamples() {
    const rows = await IDB.all();
    for (const [key, val] of rows) {
      const [bank, idx] = String(key).split(':');
      if (!BANKS.includes(bank) || !(val && val.blob)) continue;
      const file = val.blob;
      try { file.name = file.name || val.name; } catch (e) { /* read-only */ }
      await assignSample(bank, +idx, Object.assign(file, {}), true).catch(() => {});
      const u = userSamples.get(key); if (u && val.name) u.name = val.name;
    }
    if (rows.length) { renderPads(); renderGridHeaders(); }
  }

  /* ================================================================== *
   * 11. UI
   * ================================================================== */
  const ui = { root: null };
  const SVGNS = 'http://www.w3.org/2000/svg';
  const svg = (tag, attrs) => { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
  function arcPath(cx, cy, r, a0, a1) {
    const p = (a) => [cx + r * Math.cos(((a - 90) * Math.PI) / 180), cy + r * Math.sin(((a - 90) * Math.PI) / 180)];
    const [x0, y0] = p(a0), [x1, y1] = p(a1);
    return 'M' + x0.toFixed(2) + ' ' + y0.toFixed(2) + 'A' + r + ' ' + r + ' 0 ' + (Math.abs(a1 - a0) > 180 ? 1 : 0) + ' ' + (a1 > a0 ? 1 : 0) + ' ' + x1.toFixed(2) + ' ' + y1.toFixed(2);
  }
  /** hardware knob: drag up/down (Shift = fine), wheel, arrow keys, double-click resets */
  function knob(o) {
    const wrap = h('div', { class: 'bl-kwrap' + (o.cls ? ' ' + o.cls : '') });
    const el = h('div', { class: 'bl-knob', role: 'slider', tabindex: 0, 'aria-label': o.label, 'aria-valuemin': o.min, 'aria-valuemax': o.max });
    const s = svg('svg', { viewBox: '0 0 48 48', class: 'bl-knob-svg', 'aria-hidden': 'true' });
    s.append(svg('path', { d: arcPath(24, 24, 21, -135, 135), class: 'bl-arc-bg' }));
    const arc = svg('path', { d: '', class: 'bl-arc' });
    s.append(arc);
    const cap = h('div', { class: 'bl-knob-cap' }, h('i', { class: 'bl-knob-ind' }));
    el.append(s, cap);
    const val = h('div', { class: 'bl-kval' });
    wrap.append(el, h('div', { class: 'bl-klab', text: o.label }), val);
    let v = o.value;
    const range = o.max - o.min;
    const center = o.bipolar ? (o.min + o.max) / 2 : o.min;
    function render() {
      const t = (v - o.min) / range, a = -135 + 270 * t, ac = -135 + 270 * ((center - o.min) / range);
      cap.style.transform = 'rotate(' + a + 'deg)';
      arc.setAttribute('d', Math.abs(a - ac) < 0.5 ? '' : arcPath(24, 24, 21, Math.min(a, ac), Math.max(a, ac)));
      const txt = o.fmt ? o.fmt(v) : String(Math.round(v * 100) / 100);
      val.textContent = txt;
      el.setAttribute('aria-valuenow', String(Math.round(v * 1000) / 1000));
      el.setAttribute('aria-valuetext', txt);
    }
    function set(x, final) {
      x = clamp(x, o.min, o.max);
      if (o.step) x = Math.round(x / o.step) * o.step;
      if (x === v && !final) return;
      v = x; render();
      if (o.onInput) o.onInput(v, !!final);
    }
    let drag = null;
    el.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      e.preventDefault();
      el.focus({ preventScroll: true });
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* */ }
      drag = { y: e.clientY, x: e.clientX, v };
      el.classList.add('bl-grab');
    });
    el.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const d = (drag.y - e.clientY) + (e.clientX - drag.x) * 0.5;
      set(drag.v + (d / (e.shiftKey ? 900 : 170)) * range);
    });
    const end = () => { if (drag) { drag = null; el.classList.remove('bl-grab'); if (o.onInput) o.onInput(v, true); } };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('lostpointercapture', end);
    el.addEventListener('wheel', (e) => { e.preventDefault(); set(v + (e.deltaY < 0 ? 1 : -1) * (o.step || range / 50) * (e.shiftKey ? 0.25 : 1), true); }, { passive: false });
    el.addEventListener('dblclick', () => set(o.def != null ? o.def : center, true));
    el.addEventListener('keydown', (e) => {
      const st = o.step || range / 50;
      const m = { ArrowUp: st, ArrowRight: st, ArrowDown: -st, ArrowLeft: -st, PageUp: st * 5, PageDown: -st * 5 }[e.key];
      if (m != null) { e.preventDefault(); e.stopPropagation(); set(v + m, true); }
      else if (e.key === 'Home') { e.preventDefault(); set(o.min, true); }
      else if (e.key === 'End') { e.preventDefault(); set(o.max, true); }
    });
    render();
    return { el: wrap, set(x) { v = clamp(x, o.min, o.max); render(); }, get: () => v };
  }
  function rbtn(label, opts) {
    opts = opts || {};
    const b = h('button', { class: 'bl-btn' + (opts.cls ? ' ' + opts.cls : ''), type: 'button', 'aria-label': opts.aria || null, title: opts.title || null },
      opts.led === false ? null : h('i', { class: 'bl-led', 'aria-hidden': 'true' }), h('span', { class: 'bl-btn-t', text: label }));
    if (opts.onclick) b.addEventListener('click', opts.onclick);
    if (opts.press != null) b.setAttribute('aria-pressed', 'false');
    return b;
  }
  const setOn = (el, on, attr) => { if (!el) return; el.classList.toggle('bl-on', !!on); if (attr !== false && el.hasAttribute('aria-pressed')) el.setAttribute('aria-pressed', on ? 'true' : 'false'); };

  function build(el) {
    el.textContent = '';
    const R = h('div', { class: 'bl-root' });
    ui.root = R;
    const chassis = h('div', { class: 'bl-chassis' });
    R.append(chassis);

    /* ---------- header: brand, LCD, transport, tempo, knobs, routing ---------- */
    const head = h('header', { class: 'bl-head' });
    ui.lcd = {
      name: h('b', { class: 'bl-lcd-name' }), genre: h('span', { class: 'bl-lcd-genre' }),
      bpm: h('b', { class: 'bl-lcd-bpm' }), key: h('b', { class: 'bl-lcd-v bl-lcd-key' }), vari: h('b', { class: 'bl-lcd-v' }), pos: h('b', { class: 'bl-lcd-v bl-lcd-pos' }),
      swing: h('b', { class: 'bl-lcd-v' }), prog: h('span', { class: 'bl-lcd-prog' }),
      sync: h('span', { class: 'bl-lcd-tag', text: 'SYNC' }), rec: h('span', { class: 'bl-lcd-tag bl-tag-rec', text: 'REC' }), play: h('span', { class: 'bl-lcd-tag bl-tag-play', text: '▶' }),
      meter: h('div', { class: 'bl-meter', 'aria-hidden': 'true' }),
    };
    for (let i = 0; i < 14; i++) ui.lcd.meter.append(h('i'));
    const L = ui.lcd;
    const lcd = h('div', { class: 'bl-lcd', role: 'group', 'aria-label': 'Display' },
      h('div', { class: 'bl-lcd-top' }, L.play, L.name, L.genre, h('span', { class: 'bl-lcd-sp' }), L.sync, L.rec),
      h('div', { class: 'bl-lcd-main' },
        h('div', { class: 'bl-lcd-cell bl-lcd-big' }, L.bpm, h('small', { text: 'BPM' })),
        h('div', { class: 'bl-lcd-cell' }, h('small', { text: 'KEY' }), L.key),
        h('div', { class: 'bl-lcd-cell' }, h('small', { text: 'PATTERN' }), L.vari),
        h('div', { class: 'bl-lcd-cell' }, h('small', { text: 'BAR.BEAT' }), L.pos),
        h('div', { class: 'bl-lcd-cell bl-lcd-sw' }, h('small', { text: 'SWING' }), L.swing)),
      (ui.map = h('canvas', { class: 'bl-lcd-map', 'aria-hidden': 'true' })),
      h('div', { class: 'bl-lcd-foot' }, L.prog, L.meter));
    if (window.ResizeObserver) { try { new ResizeObserver(() => queueMap()).observe(ui.map); } catch (e) { /* */ } }
    const brand = h('div', { class: 'bl-brand' }, h('b', { text: 'BEAT LAB' }), h('span', { text: 'EDM PAD · STEP SEQUENCER' }));

    ui.play = rbtn('PLAY', { cls: 'bl-play bl-big', aria: 'Play', onclick: () => { if (S.playing) stop(); else play(); } });
    ui.play.setAttribute('aria-pressed', 'false');
    ui.stopB = rbtn('STOP', { cls: 'bl-stop bl-big', aria: 'Stop', led: false, onclick: () => stop() });
    ui.recB = rbtn('REC', { cls: 'bl-rec bl-big', aria: 'Record pads into the pattern', onclick: () => toggleRec() });
    ui.recB.setAttribute('aria-pressed', 'false');
    const transport = h('div', { class: 'bl-group bl-transport' }, h('div', { class: 'bl-silk', text: 'TRANSPORT' }), h('div', { class: 'bl-row' }, ui.play, ui.stopB, ui.recB));

    ui.bpmOut = h('button', { class: 'bl-bpm', type: 'button', 'aria-label': 'Tempo in BPM. Drag up or down, or click to type.' });
    wireBpmDrag(ui.bpmOut);
    ui.tap = rbtn('TAP', { led: false, onclick: () => tapTempo() });
    ui.syncB = rbtn('SYNC', { cls: 'bl-sync', aria: 'Sync to decks', title: 'Follow the master deck tempo and start on its next bar', onclick: () => setSync(!S.sync) });
    ui.syncB.setAttribute('aria-pressed', 'false');
    const nudge = (d) => rbtn(d > 0 ? '+' : '−', { led: false, cls: 'bl-nudge', aria: d > 0 ? 'Tempo up' : 'Tempo down', onclick: (e) => setBpm(song.bpm + d * (e.shiftKey ? 0.1 : 1), true) });
    const tempo = h('div', { class: 'bl-group bl-tempo' }, h('div', { class: 'bl-silk', text: 'TEMPO' }), h('div', { class: 'bl-row' }, nudge(-1), ui.bpmOut, nudge(1), ui.tap, ui.syncB));

    ui.kSwing = knob({ label: 'SWING', min: 50, max: 75, step: 1, value: 50, def: 50, fmt: (v) => Math.round(v) + '%', onInput: (v, fin) => { song.swing = v; renderLCD(); if (fin) saveSession(); } });
    ui.kFilter = knob({ label: 'FILTER', min: -1, max: 1, step: 0.01, value: 0, def: 0, bipolar: true, cls: 'bl-k-filter', fmt: (v) => (Math.abs(v) < 0.02 ? 'OFF' : v < 0 ? 'LPF ' + Math.round(-v * 100) : 'HPF ' + Math.round(v * 100)), onInput: (v) => { filterVal = v; applyFilter(); } });
    ui.kVol = knob({ label: 'VOLUME', min: 0, max: 1, step: 0.01, value: prefs.vol, def: 0.85, fmt: (v) => (v <= 0.001 ? '−∞' : (20 * Math.log10(v)).toFixed(1) + ' dB'), onInput: (v, fin) => { prefs.vol = v; if (AU.bus) AU.bus.out.gain.setTargetAtTime(v, AU.ctx.currentTime, 0.02); if (fin) savePrefs(); } });
    const knobs = h('div', { class: 'bl-group bl-knobs' }, h('div', { class: 'bl-silk', text: 'MASTER' }), h('div', { class: 'bl-row' }, ui.kSwing.el, ui.kFilter.el, ui.kVol.el));

    ui.len16 = rbtn('16', { cls: 'bl-seg', aria: '16 steps', onclick: () => setLen(16) });
    ui.len32 = rbtn('32', { cls: 'bl-seg', aria: '32 steps', onclick: () => setLen(32) });
    ui.len16.setAttribute('aria-pressed', 'false'); ui.len32.setAttribute('aria-pressed', 'false');
    ui.output = h('select', { class: 'bl-select', 'aria-label': 'Beat Lab output' });
    ui.output.addEventListener('change', () => setOutput(ui.output.value));
    const routing = h('div', { class: 'bl-group bl-routing' },
      h('div', { class: 'bl-silk', text: 'STEPS · OUTPUT' }),
      h('div', { class: 'bl-row' }, h('div', { class: 'bl-segs', role: 'group', 'aria-label': 'Pattern length' }, ui.len16, ui.len32), ui.output));

    head.append(h('div', { class: 'bl-head-l' }, brand, lcd), h('div', { class: 'bl-head-r' }, transport, tempo, knobs, routing));
    chassis.append(head);

    /* ---------- presets ---------- */
    ui.cards = h('div', { class: 'bl-cards', role: 'list' });
    for (const p of PRESETS) {
      const c = h('button', { class: 'bl-card', type: 'button', role: 'listitem', 'data-id': p.id, style: '--c:' + p.color, 'aria-label': p.genre + ' preset, ' + p.bpm + ' BPM, key ' + p.key },
        h('i', { class: 'bl-card-led', 'aria-hidden': 'true' }), h('b', { text: p.genre }), h('span', { text: p.bpm + ' BPM · ' + p.key + ' · ' + p.name }));
      c.addEventListener('click', () => loadPreset(p.id));
      ui.cards.append(c);
    }
    chassis.append(h('section', { class: 'bl-presets', 'aria-label': 'Genre presets' },
      h('div', { class: 'bl-sec-head' }, h('b', { class: 'bl-silk', text: 'PRESETS' }), h('span', { class: 'bl-hint', text: 'One click loads a full beat · A–D switch live on the next bar' }),
        h('span', { class: 'bl-sp' }), rbtn('MY PATTERNS', { led: false, cls: 'bl-small', onclick: loadPatternDialog }), rbtn('SAVE', { led: false, cls: 'bl-small', onclick: savePatternDialog })),
      ui.cards));

    /* ---------- body: sequencer + pads ---------- */
    const body = h('div', { class: 'bl-body' });
    const seq = h('section', { class: 'bl-seq', 'aria-label': 'Step sequencer' });
    ui.vars = {};
    const varRow = h('div', { class: 'bl-vars', role: 'group', 'aria-label': 'Pattern variations' });
    for (const v of VAR_IDS) {
      const b = h('button', { class: 'bl-var', type: 'button', 'aria-pressed': 'false', 'aria-label': 'Variation ' + v + ' ' + VAR_NAMES[v] }, h('i', { class: 'bl-led' }), h('b', { text: v }), h('span', { text: VAR_NAMES[v] }));
      b.addEventListener('click', () => selectVar(v));
      ui.vars[v] = b; varRow.append(b);
    }
    ui.progBox = h('div', { class: 'bl-prog', role: 'group', 'aria-label': 'Chord progression' });
    ui.tools = {
      clear: rbtn('CLEAR', { led: false, cls: 'bl-small', onclick: clearVar }),
      rand: rbtn('RANDOM', { led: false, cls: 'bl-small', title: 'Genre-aware random groove', onclick: randomize }),
      copy: rbtn('COPY', { cls: 'bl-small', title: 'Copy this variation to another (press COPY, then the target A–D)', onclick: () => { copyMode = !copyMode; renderVars(); renderTools(); if (copyMode) toast('Pick the variation to copy ' + song.cur + ' to'); } }),
      undo: rbtn('UNDO', { led: false, cls: 'bl-small', onclick: undo }),
      redo: rbtn('REDO', { led: false, cls: 'bl-small', onclick: redo }),
    };
    ui.tools.copy.setAttribute('aria-pressed', 'false');
    seq.append(h('div', { class: 'bl-seqbar' },
      h('div', { class: 'bl-seqgrp' }, h('div', { class: 'bl-silk', text: 'VARIATION' }), varRow),
      h('div', { class: 'bl-seqgrp bl-proggrp' }, h('div', { class: 'bl-silk', text: 'CHORD PROGRESSION' }), ui.progBox),
      h('div', { class: 'bl-seqgrp' }, h('div', { class: 'bl-silk', text: 'PATTERN' }), h('div', { class: 'bl-row' }, ui.tools.clear, ui.tools.rand, ui.tools.copy, ui.tools.undo, ui.tools.redo))));
    ui.gridWrap = h('div', { class: 'bl-gridwrap' });
    ui.grid = h('div', { class: 'bl-grid', role: 'grid', 'aria-label': 'Steps' });
    ui.gridWrap.append(ui.grid);
    seq.append(ui.gridWrap);
    ui.insp = h('div', { class: 'bl-insp', 'aria-label': 'Track settings' });
    seq.append(ui.insp);
    wireGrid();

    const pads = h('section', { class: 'bl-padsec', 'aria-label': 'Pads' });
    ui.banks = {};
    const bankRow = h('div', { class: 'bl-banks', role: 'group', 'aria-label': 'Pad bank' });
    for (const b of BANKS) {
      const btn = rbtn(b, { cls: 'bl-bank', onclick: () => { prefs.bank = b; savePrefs(); renderPads(); } });
      btn.setAttribute('aria-pressed', 'false');
      ui.banks[b] = btn; bankRow.append(btn);
    }
    ui.padGrid = h('div', { class: 'bl-pads' });
    ui.pads = [];
    for (let i = 0; i < 16; i++) {
      const p = h('button', { class: 'bl-pad', type: 'button', 'data-i': i }, h('b', { class: 'bl-pad-l' }), h('span', { class: 'bl-pad-s' }), h('kbd', { class: 'bl-pad-k', text: PAD_KEYS[i] }));
      ui.pads.push(p); ui.padGrid.append(p);
    }
    wirePads();
    ui.reps = [];
    const repRow = h('div', { class: 'bl-segs', role: 'group', 'aria-label': 'Note repeat' });
    ['OFF', '1/8', '1/16', '1/32'].forEach((l, i) => {
      const b = rbtn(l, { cls: 'bl-seg', aria: 'Note repeat ' + l, onclick: () => { prefs.repeat = i; savePrefs(); renderPads(); } });
      b.setAttribute('aria-pressed', 'false');
      ui.reps.push(b); repRow.append(b);
    });
    pads.append(h('div', { class: 'bl-silk', text: 'PAD BANK' }), bankRow, ui.padGrid,
      h('div', { class: 'bl-padfoot' }, h('div', { class: 'bl-silk', text: 'NOTE REPEAT' }), repRow),
      h('p', { class: 'bl-hint bl-padhint', text: 'Keys 1–4 · Q–R · A–F · Z–V (Shift = accent). Hit harder near the top of a pad. Drop an audio file on a pad to use your own sound.' }));
    body.append(seq, pads);
    chassis.append(body);

    /* ---------- footer: render / send / export ---------- */
    ui.barsSel = h('select', { class: 'bl-select', 'aria-label': 'Length to render' });
    for (const b of [4, 8, 16, 32, 64]) ui.barsSel.append(h('option', { value: b, text: b + ' bars' }));
    ui.barsSel.addEventListener('change', () => { prefs.sendBars = +ui.barsSel.value; savePrefs(); renderFoot(); });
    ui.modeLoop = rbtn('LOOP', { cls: 'bl-seg', onclick: () => { prefs.sendMode = 'loop'; savePrefs(); renderFoot(); } });
    ui.modeArr = rbtn('ARRANGE', { cls: 'bl-seg', title: 'Intro → groove → build → drop → outro from variations A–D (32+ bars)', onclick: () => { prefs.sendMode = 'arrange'; if (prefs.sendBars < 32) prefs.sendBars = 64; savePrefs(); renderFoot(); } });
    ui.modeLoop.setAttribute('aria-pressed', 'false'); ui.modeArr.setAttribute('aria-pressed', 'false');
    ui.decks = [1, 2, 3, 4].map((d) => rbtn(String(d), { cls: 'bl-deckbtn', aria: 'Send to deck ' + d, led: false, onclick: () => sendToDeck(d) }));
    ui.exportB = rbtn('EXPORT', { led: false, cls: 'bl-export', onclick: exportAudio });
    ui.busy = h('div', { class: 'bl-busy', role: 'status', 'aria-live': 'polite' });
    chassis.append(h('footer', { class: 'bl-foot' },
      h('div', { class: 'bl-group' }, h('div', { class: 'bl-silk', text: 'RENDER' }), h('div', { class: 'bl-row' }, ui.barsSel, h('div', { class: 'bl-segs', role: 'group', 'aria-label': 'Render mode' }, ui.modeLoop, ui.modeArr))),
      h('div', { class: 'bl-group' }, h('div', { class: 'bl-silk', text: 'SEND TO DECK' }), h('div', { class: 'bl-row bl-decks' }, ...ui.decks)),
      h('div', { class: 'bl-group' }, h('div', { class: 'bl-silk', text: 'FILE' }), h('div', { class: 'bl-row' }, ui.exportB)),
      ui.busy));

    ui.pop = null;
    el.append(R);
    renderAll();
  }

  /* BPM readout: drag vertically, wheel, or click to type */
  function wireBpmDrag(b) {
    let d = null;
    b.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      d = { y: e.clientY, v: song.bpm, moved: false };
      try { b.setPointerCapture(e.pointerId); } catch (err) { /* */ }
    });
    b.addEventListener('pointermove', (e) => {
      if (!d) return;
      const dy = d.y - e.clientY;
      if (Math.abs(dy) > 3) d.moved = true;
      if (d.moved) setBpm(d.v + dy / (e.shiftKey ? 40 : 6), true);
    });
    const up = () => {
      if (!d) return;
      const moved = d.moved;
      d = null;
      if (!moved) editBpm();
    };
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', () => { d = null; });
    b.addEventListener('wheel', (e) => { e.preventDefault(); setBpm(song.bpm + (e.deltaY < 0 ? 1 : -1) * (e.shiftKey ? 0.1 : 1), true); }, { passive: false });
    b.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); setBpm(song.bpm + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 0.1 : 1), true); }
    });
  }
  function editBpm() {
    const input = h('input', { class: 'bl-bpm-in', type: 'number', min: 60, max: 200, step: 0.1, value: String(song.bpm), 'aria-label': 'Tempo in BPM' });
    ui.bpmOut.replaceWith(input);
    input.focus(); input.select();
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      if (ok && input.value) setBpm(+input.value, true);
      input.replaceWith(ui.bpmOut);
      renderTempo();
    };
    input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); });
    input.addEventListener('blur', () => finish(true));
  }

  function toggleRec() {
    S.rec = !S.rec;
    S.recSnap = false;
    if (S.rec && !S.playing) { play(); toast('Recording — play the pads, hits land on the nearest step'); }
    renderTransport();
  }

  /* output routing: Direct / mixer channel N (chN.input = BEAT LAB) */
  function currentOutput() {
    if (!DJ.ctl || !DJ.ctl.has || !DJ.ctl.has('ch1.input')) return 'direct';
    for (const c of [3, 4, 1, 2]) if (DJ.ctl.get('ch' + c + '.input') === 1) return 'ch' + c;
    return 'direct';
  }
  function setOutput(v) {
    if (!DJ.ctl || !DJ.ctl.has || !DJ.ctl.has('ch1.input')) return;
    const target = /^ch[1-4]$/.test(v) ? +v.slice(2) : 0;
    for (const c of [1, 2, 3, 4]) {
      const want = c === target ? 1 : 0;
      if (want === 1 || DJ.ctl.get('ch' + c + '.input') === 1) DJ.ctl.set('ch' + c + '.input', want, 'beatlab');
    }
    renderOutput();
    toast(target ? 'Beat Lab plays through mixer channel ' + target + ' — use its fader, EQ and FX.' : 'Beat Lab goes straight to the master output.');
  }

  /* ---------- grid ---------- */
  function wireGrid() {
    let paint = null;
    const cellOf = (e) => { const c = e.target.closest && e.target.closest('.bl-step'); return c && ui.grid.contains(c) ? c : null; };
    let touch = null;   // touch: act on release so a swipe can scroll the grid
    /** a press on a step: drums cycle off → on → accent, melodic tracks add a note or open the note editor */
    const press = (c, e, drag) => {
      const ti = +c.dataset.t, si = +c.dataset.s, T = TRACKS[ti];
      selectTrack(ti);
      if (T.mel || e.shiftKey || e.altKey) {
        const st = song.vars[song.cur][T.id][si];
        if (T.mel && !st) {
          const last = ui.lastNote[ti] || { n: 0, l: T.chord ? 4 : 2 };
          setStep(ti, si, { v: 0.8, n: last.n, l: last.l });
          if (!S.playing) previewStep(ti, si);
        } else openStepEditor(ti, si, c);
        return;
      }
      const orig = cloneStep(song.vars[song.cur][T.id][si]);
      const ns = cycleStep(ti, si);
      if (ns && !S.playing) previewStep(ti, si);
      if (drag) drag(ti, si, ns, orig);
    };
    ui.grid.addEventListener('pointerdown', (e) => {
      const c = cellOf(e);
      if (!c || e.button > 0) return;
      if (e.pointerType === 'touch') {
        if (touch) clearTimeout(touch.timer);
        touch = { c, id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
        touch.timer = setTimeout(() => {
          if (!touch || touch.moved) return;
          const t = touch;
          touch = null;
          selectTrack(+t.c.dataset.t);
          openStepEditor(+t.c.dataset.t, +t.c.dataset.s, t.c);
        }, 520);
        return;
      }
      e.preventDefault();
      press(c, e, (ti, si, ns, orig) => { paintStart(e, c, ti, si, ns, orig); });
    });
    const paintStart = (e, c, ti, si, ns, orig) => {
      paint = { ti, state: ns, done: new Set([si]), id: e.pointerId, si, cell: c };
      // press and hold (no drag) → step editor for velocity, ratchets and per-step sound
      paint.timer = setTimeout(() => {
        if (!paint || paint.done.size !== 1) return;
        const p = paint;
        paint = null;
        setStep(p.ti, p.si, orig || { v: 0.8 }, true);
        openStepEditor(p.ti, p.si, p.cell);
      }, 520);
      try { ui.grid.setPointerCapture(e.pointerId); } catch (err) { /* */ }
    };
    ui.grid.addEventListener('pointermove', (e) => {
      if (touch && e.pointerId === touch.id && (Math.abs(e.clientX - touch.x) > 8 || Math.abs(e.clientY - touch.y) > 8)) { touch.moved = true; clearTimeout(touch.timer); }
      if (!paint || e.pointerId !== paint.id) return;
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const c = el && el.closest && el.closest('.bl-step');
      if (!c || !ui.grid.contains(c) || +c.dataset.t !== paint.ti) return;
      const si = +c.dataset.s;
      if (paint.done.has(si)) return;
      paint.done.add(si);
      setStep(paint.ti, si, paint.state ? Object.assign({}, paint.state) : null, true);
    });
    const end = (e) => {
      if (touch && e && e.pointerId === touch.id) {
        clearTimeout(touch.timer);
        const t = touch;
        touch = null;
        if (e.type === 'pointerup' && !t.moved && t.c.isConnected) press(t.c, e, null);
        return;
      }
      if (!paint || (e && e.pointerId !== paint.id)) return;
      clearTimeout(paint.timer);
      paint = null;
    };
    ui.grid.addEventListener('pointerup', end);
    ui.grid.addEventListener('pointercancel', end);
    ui.grid.addEventListener('contextmenu', (e) => {
      const c = cellOf(e);
      if (!c) return;
      e.preventDefault();
      if (touch) { clearTimeout(touch.timer); touch = null; }
      selectTrack(+c.dataset.t);
      openStepEditor(+c.dataset.t, +c.dataset.s, c);
    });
    ui.grid.addEventListener('keydown', (e) => {
      const c = cellOf(e);
      if (!c) return;
      const ti = +c.dataset.t, si = +c.dataset.s;
      const mv = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[e.key];
      if (mv) {
        e.preventDefault(); e.stopPropagation();
        const nt = clamp(ti + mv[0], 0, TRACKS.length - 1), ns = clamp(si + mv[1], 0, song.len - 1);
        const n = ui.cells[nt] && ui.cells[nt][ns];
        if (n) n.focus();
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault(); e.stopPropagation();
        if (TRACKS[ti].mel || e.shiftKey) openStepEditor(ti, si, c); else cycleStep(ti, si);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault(); e.stopPropagation(); setStep(ti, si, null);
      }
    });
  }
  ui.lastNote = {};
  function previewStep(ti, si) {
    const ctx = resumeAudio();
    if (!ctx) return;
    const run = new SeqRun(song);
    const evs = run.step(si, ctx.currentTime + 0.01, stepDur(), song.cur, { [TRACKS[ti].id]: true });
    for (const ev of evs) { if (ev.o.dur) ev.o = Object.assign({}, ev.o, { dur: Math.min(ev.o.dur, 0.6) }); fire(ev, true); }
  }
  function selectTrack(ti) {
    if (prefs.track === ti) return;
    prefs.track = ti; savePrefs();
    renderGridHeaders(); renderInspector();
  }
  function buildGrid() {
    const g = ui.grid, len = song.len;
    g.textContent = '';
    g.style.setProperty('--steps', len);
    g.classList.toggle('bl-g32', len === 32);
    ui.cells = []; ui.heads = []; ui.leds = [];
    const ledRow = h('div', { class: 'bl-ledrow', role: 'row' }, h('div', { class: 'bl-corner', role: 'columnheader' }, h('span', { class: 'bl-silk', text: 'TRACK' })));
    for (let s = 0; s < len; s++) {
      const l = h('div', { class: 'bl-stepled' + (s % 4 === 0 ? ' bl-beat' : ''), role: 'columnheader', 'aria-label': 'Step ' + (s + 1) }, h('i'), h('span', { text: s % 4 === 0 ? String(s / 4 + 1) : '' }));
      ui.leds.push(l); ledRow.append(l);
    }
    g.append(ledRow);
    TRACKS.forEach((T, ti) => {
      const row = h('div', { class: 'bl-trow', role: 'row', style: '--c:' + T.color });
      const name = h('button', { class: 'bl-tname', type: 'button', 'aria-label': T.name + ' track settings' }, h('i', { class: 'bl-tdot' }), h('span', { class: 'bl-tn' }, h('b', { text: T.short || T.name }), h('small')));
      name.addEventListener('click', () => { prefs.track = ti; savePrefs(); renderGridHeaders(); renderInspector(); });
      const sel = h('select', { class: 'bl-tsel', 'aria-label': T.name + ' sound' });
      sel.addEventListener('change', () => edit(() => { song.tracks[ti].sound = sel.value; }));
      const mute = h('button', { class: 'bl-ms bl-m', type: 'button', text: 'M', 'aria-label': 'Mute ' + T.name, 'aria-pressed': 'false' });
      const solo = h('button', { class: 'bl-ms bl-s', type: 'button', text: 'S', 'aria-label': 'Solo ' + T.name, 'aria-pressed': 'false' });
      mute.addEventListener('click', () => edit(() => { song.tracks[ti].mute = !song.tracks[ti].mute; }, { light: true }));
      solo.addEventListener('click', () => edit(() => { song.tracks[ti].solo = !song.tracks[ti].solo; }, { light: true }));
      const head = h('div', { class: 'bl-thead', role: 'rowheader' }, name, sel, mute, solo);
      ui.heads.push({ head, name, sel, mute, solo, sub: name.querySelector('small') });
      row.append(head);
      const cells = [];
      for (let s = 0; s < len; s++) {
        const c = h('button', { class: 'bl-step' + (s % 4 === 0 ? ' bl-beat' : '') + (Math.floor(s / 4) % 2 ? ' bl-odd' : ''), type: 'button', role: 'gridcell', 'data-t': ti, 'data-s': s, tabindex: ti === 0 && s === 0 ? 0 : -1 }, h('span', { class: 'bl-step-t' }));
        cells.push(c); row.append(c);
      }
      ui.cells.push(cells);
      g.append(row);
    });
    ui.gridLen = len;
    ui.nowCol = -1;
  }
  function renderGrid() {
    if (!ui.root) return;
    if (ui.gridLen !== song.len) buildGrid();
    for (let ti = 0; ti < TRACKS.length; ti++) renderGridRow(ti);
    renderGridHeaders();
  }
  function renderGridRow(ti) { for (let s = 0; s < song.len; s++) renderCell(ti, s); }
  /* pattern overview on the LCD (monochrome, like a groovebox display) */
  let mapQueued = false;
  function queueMap() {
    if (mapQueued || !ui.map) return;
    mapQueued = true;
    requestAnimationFrame(() => { mapQueued = false; drawMap(); });
  }
  function drawMap() {
    const c = ui.map;
    if (!c || !c.isConnected || !song) return;
    const w = c.clientWidth, ht = c.clientHeight;
    if (!w || !ht) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1), W = Math.round(w * dpr), H = Math.round(ht * dpr);
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    const g = c.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, ht);
    const len = song.len, cw = w / len, rh = ht / TRACKS.length, V = song.vars[song.cur];
    g.fillStyle = 'rgba(111, 160, 200, 0.07)';
    for (let s = 0; s < len; s += 8) g.fillRect(s * cw, 0, cw * 4, ht);
    const col = S.playing ? ui.nowCol : -1;
    if (col >= 0) { g.fillStyle = 'rgba(212, 235, 255, 0.18)'; g.fillRect(col * cw, 0, cw, ht); }
    TRACKS.forEach((T, ti) => {
      const arr = V[T.id], y = ti * rh + Math.min(1, rh * 0.12), hh = Math.max(1, rh - Math.min(2, rh * 0.25));
      for (let s = 0; s < len; s++) {
        const st = arr[s];
        if (!st) continue;
        const l = T.mel ? Math.max(1, Math.min(len - s, st.l || 1)) : 1;
        g.globalAlpha = (st.v >= 0.95 ? 1 : st.v < 0.6 ? 0.42 : 0.72) * (s === col ? 1 : 0.85);
        g.fillStyle = s === col ? '#ffffff' : '#9fd3ff';
        g.fillRect(s * cw + 0.75, y, Math.max(1, l * cw - 1.5), hh);
      }
    });
    g.globalAlpha = 1;
  }
  function renderCell(ti, si) {
    if (!ui.cells || !ui.cells[ti] || si >= song.len) return;
    queueMap();
    const c = ui.cells[ti][si], T = TRACKS[ti], arr = song.vars[song.cur][T.id], st = arr[si];
    // tie: covered by a longer melodic note
    let tie = false;
    if (!st && T.mel) for (let b = 1; b <= 16 && si - b >= 0; b++) { const p = arr[si - b]; if (p) { tie = (p.l || 1) > b; break; } }
    c.classList.toggle('bl-on', !!st);
    c.classList.toggle('bl-acc', !!st && st.v >= 0.95);
    c.classList.toggle('bl-soft', !!st && st.v < 0.6);
    c.classList.toggle('bl-tie', tie);
    c.classList.toggle('bl-glide', !!(st && st.g));
    let label = '';
    if (st) {
      if (T.mel) {
        const k = keyOf(song), d = (st.n || 0) + (song.prog.length ? song.prog[Math.floor(si / 16) % song.prog.length] : 0);
        label = T.chord ? chordName(d, k, song.chordType).replace('m7b5', 'ø7').replace('maj', 'Δ') : noteName(degMidi(d, k, T.reg) + song.tracks[ti].pitch, k).replace(/-?\d+$/, '');
      } else if (st.r > 1) label = '×' + st.r;
      else if (st.s && st.s !== song.tracks[ti].sound) label = '•';
    }
    c.firstChild.textContent = label;
    const desc = st ? (st.v >= 0.95 ? 'accent' : st.v < 0.6 ? 'soft' : 'on') + (label && label !== '•' ? ' ' + label : '') : tie ? 'held' : 'off';
    c.setAttribute('aria-label', T.name + ' step ' + (si + 1) + ', ' + desc);
    c.setAttribute('aria-pressed', st ? 'true' : 'false');
  }
  function renderGridHeaders() {
    if (!ui.heads) return;
    const solo = song.tracks.some((x) => x.solo);
    TRACKS.forEach((T, ti) => {
      const hd = ui.heads[ti], tr = song.tracks[ti];
      hd.sub.textContent = soundName(tr.sound);
      fillSoundSelect(hd.sel, T, tr.sound);
      setOn(hd.mute, tr.mute); setOn(hd.solo, tr.solo);
      hd.head.parentNode.classList.toggle('bl-muted', tr.mute || (solo && !tr.solo));
      hd.head.classList.toggle('bl-sel', prefs.track === ti);
    });
  }
  function fillSoundSelect(sel, T, cur) {
    const sig = T.id + '|' + cur + '|' + userSamples.size;
    if (sel.dataset.sig === sig) return;
    sel.dataset.sig = sig;
    sel.textContent = '';
    const SND = (DJ.synth && DJ.synth.SOUNDS) || {};
    const CAT_NAMES = { kick: 'Kicks', clap: 'Claps', snare: 'Snares', hat: 'Hats', ohat: 'Open hats & cymbals', perc: 'Percussion', bass: 'Basses', chord: 'Chords & keys', lead: 'Leads & vox', fx: 'FX' };
    for (const cat of T.cats) {
      const og = h('optgroup', { label: CAT_NAMES[cat] || cat });
      for (const s of Object.values(SND)) if (s.cat === cat) og.append(h('option', { value: s.id, text: s.name }));
      sel.append(og);
    }
    if (userSamples.size) {
      const og = h('optgroup', { label: 'Your samples' });
      for (const [key, u] of userSamples) og.append(h('option', { value: 'user:' + key, text: u.name }));
      sel.append(og);
    }
    sel.value = cur;
    if (sel.value !== cur) { sel.append(h('option', { value: cur, text: soundName(cur) })); sel.value = cur; }
  }
  function showStep(si) {
    if (!ui.cells) return;
    if (ui.nowCol === si) return;
    const prev = ui.nowCol;
    if (prev >= 0 && prev < ui.gridLen) {
      for (const row of ui.cells) row[prev] && row[prev].classList.remove('bl-now');
      ui.leds[prev] && ui.leds[prev].classList.remove('bl-on');
    }
    ui.nowCol = si;
    queueMap();
    if (si >= 0 && si < ui.gridLen) {
      for (const row of ui.cells) row[si] && row[si].classList.add('bl-now');
      ui.leds[si] && ui.leds[si].classList.add('bl-on');
    }
  }

  /* ---------- step editor popover ---------- */
  function closePop() { if (ui.pop) { ui.pop.remove(); ui.pop = null; document.removeEventListener('pointerdown', popOutside, true); } }
  function popOutside(e) { if (ui.pop && !ui.pop.contains(e.target)) closePop(); }
  function openStepEditor(ti, si, anchor) {
    closePop();
    const T = TRACKS[ti], arr = song.vars[song.cur][T.id];
    let st = arr[si] ? Object.assign({}, arr[si]) : (T.mel ? { v: 0.8, n: (ui.lastNote[ti] || {}).n || 0, l: (ui.lastNote[ti] || {}).l || (T.chord ? 4 : 2) } : { v: 0.8 });
    const k = keyOf(song), bar = Math.floor(si / 16), pd = song.prog.length ? song.prog[bar % song.prog.length] : 0;
    const commit = () => {
      setStep(ti, si, Object.assign({}, st));
      if (T.mel) ui.lastNote[ti] = { n: st.n || 0, l: st.l || 1 };
      draw();
    };
    const pop = h('div', { class: 'bl-pop', role: 'dialog', 'aria-label': T.name + ' step ' + (si + 1), style: '--c:' + T.color });
    const draw = () => {
      pop.textContent = '';
      pop.append(h('div', { class: 'bl-pop-head' }, h('i', { class: 'bl-tdot' }), h('b', { text: T.name + ' · step ' + (si + 1) }),
        h('button', { class: 'bl-pop-x', type: 'button', 'aria-label': 'Close', text: '×', onclick: closePop })));
      const velRow = h('div', { class: 'bl-pop-row' }, h('span', { class: 'bl-silk', text: 'VELOCITY' }));
      for (const [l, v] of [['SOFT', 0.55], ['ON', 0.8], ['ACCENT', 1]]) {
        const b = rbtn(l, { cls: 'bl-small', led: false, onclick: () => { st.v = v; commit(); } });
        setOn(b, Math.abs(st.v - v) < 0.13 || (v === 0.55 && st.v < 0.6));
        velRow.append(b);
      }
      pop.append(velRow);
      if (T.mel) {
        const barChord = chordName(pd, k, song.chordType);
        pop.append(h('div', { class: 'bl-pop-note', text: T.chord
          ? 'Bar ' + (bar + 1) + ' of the progression is ' + barChord + '. Pick the chord this step plays; it moves with the progression.'
          : 'Bar ' + (bar + 1) + ' plays over ' + barChord + ' (outlined notes fit the chord). Notes move with the progression.' }));
        const notes = h('div', { class: 'bl-pop-notes' + (T.chord ? ' bl-pop-chords' : ''), role: 'group', 'aria-label': T.chord ? 'Chord' : 'Note' });
        const cur = st.n || 0;
        const add = (n, lab, sub, cls) => {
          const sel = T.chord ? ((cur % 7) + 7) % 7 === n : cur === n;
          const b = h('button', { class: 'bl-nbtn' + cls + (sel ? ' bl-on' : ''), type: 'button', 'aria-pressed': sel ? 'true' : 'false', 'aria-label': lab + (sub ? ' ' + sub : '') }, h('b', { text: lab }), sub ? h('small', { text: sub }) : null);
          b.addEventListener('click', () => { st.n = n; commit(); previewStep(ti, si); });
          notes.append(b);
        };
        if (T.chord) {
          for (let n = 0; n < 7; n++) add(n, chordName(n + pd, k, song.chordType), roman(n + pd, k), ((n + pd) % 7 + 7) % 7 === 0 ? ' bl-root' : '');
        } else {
          // scale keyboard: one row per octave (high on top), 7 scale degrees per row
          for (let o = 1; o >= -1; o--) for (let dg = 0; dg < 7; dg++) {
            const n = o * 7 + dg, d = n + pd;
            const tone = [0, 2, 4].includes(((n % 7) + 7) % 7);
            add(n, noteName(degMidi(d, k, T.reg) + song.tracks[ti].pitch, k), '', (((d % 7) + 7) % 7 === 0 ? ' bl-root' : '') + (tone ? ' bl-ct' : ''));
          }
        }
        pop.append(notes);
        const lenRow = h('div', { class: 'bl-pop-row' }, h('span', { class: 'bl-silk', text: 'LENGTH' }),
          rbtn('−', { cls: 'bl-small', led: false, aria: 'Shorter', onclick: () => { st.l = Math.max(1, (st.l || 1) - 1); commit(); } }),
          h('b', { class: 'bl-pop-len', text: (st.l || 1) + (st.l === 1 ? ' step' : ' steps') }),
          rbtn('+', { cls: 'bl-small', led: false, aria: 'Longer', onclick: () => { st.l = Math.min(32, (st.l || 1) + 1); commit(); } }));
        if (T.mono) {
          const gb = rbtn('GLIDE', { cls: 'bl-small', title: 'Slide into this note from the previous one', onclick: () => { st.g = st.g ? undefined : 1; commit(); } });
          gb.setAttribute('aria-pressed', 'false');
          setOn(gb, !!st.g);
          lenRow.append(gb);
        }
        pop.append(lenRow);
      } else {
        const rr = h('div', { class: 'bl-pop-row' }, h('span', { class: 'bl-silk', text: 'RATCHET' }));
        for (const r of [1, 2, 3, 4]) {
          const b = rbtn(r === 1 ? '1×' : r + '×', { cls: 'bl-small', led: false, aria: r + ' hits in this step', onclick: () => { st.r = r > 1 ? r : undefined; commit(); } });
          setOn(b, (st.r || 1) === r);
          rr.append(b);
        }
        pop.append(rr);
        const sel = h('select', { class: 'bl-select', 'aria-label': 'Sound for this step' });
        sel.append(h('option', { value: '', text: 'Track sound (' + soundName(song.tracks[ti].sound) + ')' }));
        const SND = (DJ.synth && DJ.synth.SOUNDS) || {};
        for (const cat of T.cats) for (const s of Object.values(SND)) if (s.cat === cat) sel.append(h('option', { value: s.id, text: s.name }));
        for (const [key, u] of userSamples) sel.append(h('option', { value: 'user:' + key, text: u.name }));
        sel.value = st.s || '';
        sel.addEventListener('change', () => { st.s = sel.value || undefined; commit(); previewStep(ti, si); });
        pop.append(h('div', { class: 'bl-pop-row' }, h('span', { class: 'bl-silk', text: 'SOUND' }), sel));
        if (T.id === 'fx') {
          pop.append(h('div', { class: 'bl-pop-row' }, h('span', { class: 'bl-silk', text: 'LENGTH' }),
            rbtn('−', { cls: 'bl-small', led: false, aria: 'Shorter', onclick: () => { st.l = Math.max(1, (st.l || 16) - 4); commit(); } }),
            h('b', { class: 'bl-pop-len', text: (st.l || 16) + ' steps' }),
            rbtn('+', { cls: 'bl-small', led: false, aria: 'Longer', onclick: () => { st.l = Math.min(64, (st.l || 16) + 4); commit(); } })));
        }
      }
      pop.append(h('div', { class: 'bl-pop-row bl-pop-actions' },
        rbtn('DELETE', { cls: 'bl-small', led: false, onclick: () => { setStep(ti, si, null); closePop(); } }),
        rbtn('DONE', { cls: 'bl-small bl-primary', led: false, onclick: closePop })));
    };
    if (!arr[si]) commit(); else draw();
    ui.root.append(pop);
    ui.pop = pop;
    // position next to the cell, clamped to the viewport
    const r = anchor.getBoundingClientRect(), pr = pop.getBoundingClientRect(), vw = document.documentElement.clientWidth, vh = window.innerHeight;
    let x = r.left + r.width / 2 - pr.width / 2, y = r.bottom + 8;
    if (y + pr.height > vh - 8) y = Math.max(8, r.top - pr.height - 8);
    x = clamp(x, 8, Math.max(8, vw - pr.width - 8));
    pop.style.left = x + 'px'; pop.style.top = y + 'px';
    setTimeout(() => document.addEventListener('pointerdown', popOutside, true), 0);
    const f = pop.querySelector('.bl-nbtn.bl-on') || pop.querySelector('.bl-pop-row .bl-on') || pop.querySelector('.bl-pop-actions .bl-primary');
    if (f) f.focus({ preventScroll: true });
  }

  /* ---------- inspector (selected track) ---------- */
  const coarse = () => { try { return window.matchMedia('(pointer: coarse)').matches; } catch (e) { return false; } };
  function renderInspector() {
    if (!ui.insp) return;
    const ti = clamp(prefs.track | 0, 0, TRACKS.length - 1), T = TRACKS[ti], tr = song.tracks[ti];
    const box = ui.insp;
    box.textContent = '';
    box.style.setProperty('--c', T.color);
    const sel = h('select', { class: 'bl-select', 'aria-label': T.name + ' sound' });
    fillSoundSelect(sel, T, tr.sound);
    sel.addEventListener('change', () => edit(() => { song.tracks[ti].sound = sel.value; }));
    const upd = (key, fin) => (v, final) => { song.tracks[ti][key] = v; applyMixer(); if (final) { saveSession(); if (fin) fin(); } };
    const mute = rbtn('MUTE', { cls: 'bl-small bl-mute', onclick: () => edit(() => { tr.mute = !tr.mute; }) });
    const solo = rbtn('SOLO', { cls: 'bl-small bl-solo', onclick: () => edit(() => { tr.solo = !tr.solo; }) });
    mute.setAttribute('aria-pressed', 'false'); solo.setAttribute('aria-pressed', 'false');
    setOn(mute, tr.mute); setOn(solo, tr.solo);
    const pitchK = knob({
      label: 'PITCH', min: T.mel ? -24 : -12, max: T.mel ? 24 : 12, step: T.mel ? 12 : 1, value: tr.pitch, def: 0, bipolar: true,
      fmt: (v) => (T.mel ? (v === 0 ? '0 oct' : (v > 0 ? '+' : '') + v / 12 + ' oct') : (v > 0 ? '+' : '') + v + ' st'),
      onInput: (v, fin) => { tr.pitch = v; if (fin) { saveSession(); renderGridRow(ti); renderPads(); } },
    });
    box.append(
      h('div', { class: 'bl-insp-id' }, h('i', { class: 'bl-tdot' }), h('b', { text: T.name }), sel),
      h('div', { class: 'bl-insp-knobs' },
        knob({ label: 'LEVEL', min: 0, max: 1, step: 0.01, value: tr.vol, def: T.vol, fmt: (v) => Math.round(v * 100) + '%', onInput: upd('vol') }).el,
        knob({ label: 'PAN', min: -1, max: 1, step: 0.01, value: tr.pan, def: 0, bipolar: true, fmt: (v) => (Math.abs(v) < 0.01 ? 'C' : (v < 0 ? 'L' : 'R') + Math.round(Math.abs(v) * 100)), onInput: upd('pan') }).el,
        pitchK.el,
        knob({ label: 'REVERB', min: 0, max: 1, step: 0.01, value: tr.rev, def: T.rev || 0, fmt: (v) => Math.round(v * 100) + '%', onInput: upd('rev') }).el,
        knob({ label: 'DELAY', min: 0, max: 1, step: 0.01, value: tr.dly, def: T.dly || 0, fmt: (v) => Math.round(v * 100) + '%', onInput: upd('dly') }).el),
      h('div', { class: 'bl-insp-btns' }, mute, solo, rbtn('CLEAR TRACK', { cls: 'bl-small', led: false, onclick: () => clearTrack(ti) })),
      h('p', { class: 'bl-hint bl-insp-hint', text: T.mel ? 'Tap an empty step to add a note, tap a note to change it. Notes come from the ' + keyOf(song).name + ' scale.' : (coarse() ? 'Tap: on → accent → off. Hold a step for ratchets and per-step sounds. Swipe to scroll.' : 'Click: on → accent → off. Drag to paint. Hold or right-click a step for ratchets and per-step sounds.') }));
    if (ti === TI.kick) {
      box.querySelector('.bl-insp-knobs').append(knob({ label: 'SIDECHAIN', min: 0, max: 0.95, step: 0.01, value: song.sidechain, def: 0.5, fmt: (v) => Math.round(v * 100) + '%', onInput: (v, fin) => { song.sidechain = v; if (fin) saveSession(); } }).el);
    }
  }

  /* ---------- progression ---------- */
  function renderProg() {
    if (!ui.progBox) return;
    const k = keyOf(song), box = ui.progBox;
    box.textContent = '';
    song.prog.forEach((d, i) => {
      const sel = h('select', { class: 'bl-progsel', 'aria-label': 'Chord for bar ' + (i + 1) + ' of the progression' });
      for (let x = 0; x < 7; x++) sel.append(h('option', { value: x, text: roman(x, k) + '  ' + chordName(x, k, 'triad') }));
      sel.value = String(((d % 7) + 7) % 7);
      sel.addEventListener('change', () => edit(() => { song.prog[i] = +sel.value; }));
      box.append(sel);
    });
    const minus = rbtn('−', { cls: 'bl-small', led: false, aria: 'Shorter progression', onclick: () => { if (song.prog.length > 1) edit(() => { song.prog.length = song.prog.length > 4 ? 4 : song.prog.length > 2 ? 2 : 1; }); } });
    const plus = rbtn('+', { cls: 'bl-small', led: false, aria: 'Longer progression', onclick: () => { if (song.prog.length < 8) edit(() => { const n = song.prog.length * 2 > 8 ? 8 : song.prog.length * 2; while (song.prog.length < n) song.prog.push(song.prog[song.prog.length % Math.max(1, n / 2)] || 0); }); } });
    box.append(minus, plus);
  }

  /* ---------- pads ---------- */
  function wirePads() {
    const g = ui.padGrid;
    const down = new Map();   // pointerId → pad
    g.addEventListener('pointerdown', (e) => {
      const p = e.target.closest('.bl-pad');
      if (!p || e.button > 0) return;
      e.preventDefault();
      try { p.setPointerCapture(e.pointerId); } catch (err) { /* */ }
      const i = +p.dataset.i, r = p.getBoundingClientRect();
      let vel;
      if (e.pointerType !== 'mouse' && e.pressure > 0 && e.pressure !== 0.5) vel = 0.35 + 0.65 * clamp(e.pressure, 0, 1);
      else vel = 0.5 + 0.5 * clamp(1 - (e.clientY - r.top) / r.height, 0, 1);   // hit nearer the top = harder
      if (e.shiftKey) vel = 1;
      down.set(e.pointerId, i);
      padDown(i, Math.round(vel * 100) / 100);
    });
    const up = (e) => { const i = down.get(e.pointerId); if (i == null) return; down.delete(e.pointerId); padUp(i); };
    g.addEventListener('pointerup', up);
    g.addEventListener('pointercancel', up);
    g.addEventListener('lostpointercapture', up);
    g.addEventListener('keydown', (e) => { const p = e.target.closest('.bl-pad'); if (p && (e.key === 'Enter' || e.key === ' ') && !e.repeat) { e.preventDefault(); e.stopPropagation(); padDown(+p.dataset.i, 0.85); } });
    g.addEventListener('keyup', (e) => { const p = e.target.closest('.bl-pad'); if (p && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.stopPropagation(); padUp(+p.dataset.i); } });
    g.addEventListener('contextmenu', (e) => {
      const p = e.target.closest('.bl-pad');
      if (!p) return;
      e.preventDefault();
      const i = +p.dataset.i, key = prefs.bank + ':' + i;
      if (userSamples.has(key)) {
        DJ.modal.open({ title: 'Pad sample', body: 'This pad plays "' + userSamples.get(key).name + '". Remove it and go back to the built-in sound?', actions: [{ label: 'Keep' }, { label: 'Remove sample', primary: true, onClick: () => clearSample(prefs.bank, i) }] });
      }
    });
    // drop an audio file on a pad → replace its sound
    const hasFiles = (e) => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
    g.addEventListener('dragover', (e) => {
      const p = e.target.closest('.bl-pad');
      if (!p || !hasFiles(e)) return;
      e.preventDefault(); e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
      for (const x of ui.pads) x.classList.toggle('bl-drop', x === p);
    });
    g.addEventListener('dragleave', (e) => { if (!g.contains(e.relatedTarget)) for (const x of ui.pads) x.classList.remove('bl-drop'); });
    g.addEventListener('drop', (e) => {
      const p = e.target.closest('.bl-pad');
      for (const x of ui.pads) x.classList.remove('bl-drop');
      if (!p || !hasFiles(e)) return;
      e.preventDefault(); e.stopPropagation();
      const f = [...e.dataTransfer.files].find((x) => /^audio\//.test(x.type) || /\.(mp3|wav|m4a|aac|flac|ogg|opus|aiff?|webm)$/i.test(x.name));
      if (!f) { toast('Drop an audio file (wav, mp3, …) on a pad.', 'warn'); return; }
      if (f.size > 40 * 1024 * 1024) { toast('That file is too big for a pad sample (max 40 MB).', 'warn'); return; }
      assignSample(prefs.bank, +p.dataset.i, f, false);
    });
  }
  function renderPads() {
    if (!ui.pads) return;
    for (const b of BANKS) setOn(ui.banks[b], prefs.bank === b);
    ui.reps.forEach((b, i) => setOn(b, prefs.repeat === i));
    ui.padGrid.dataset.bank = prefs.bank;
    for (let i = 0; i < 16; i++) {
      const pd = padDesc(i), p = ui.pads[i];
      p.style.setProperty('--pc', pd.color);
      p.querySelector('.bl-pad-l').textContent = pd.label;
      p.querySelector('.bl-pad-s').textContent = pd.sub || '';
      p.classList.toggle('bl-user', !!(pd.user || (pd.bank !== 'DRUMS' && userSamples.has(pd.bank + ':' + i))));
      p.setAttribute('aria-label', pd.label + (pd.sub ? ' ' + pd.sub : '') + ' pad, key ' + PAD_KEYS[i]);
    }
  }
  const padLitUntil = new Float64Array(16);
  function lightPad(i, on) {
    const p = ui.pads && ui.pads[i];
    if (!p) return;
    p.classList.toggle('bl-hit', !!on || S.held.has(i));
  }

  /* ---------- render helpers ---------- */
  function renderLCD() {
    if (!ui.lcd) return;
    const L = ui.lcd, k = keyOf(song);
    L.name.textContent = song.name;
    L.genre.textContent = song.genre;
    L.bpm.textContent = U.fmtBpm(song.bpm);
    L.key.textContent = song.key + ' ' + k.name;
    L.vari.textContent = song.cur + ' ' + VAR_NAMES[song.cur] + (S.pendingVar ? ' → ' + S.pendingVar : '');
    L.swing.textContent = Math.round(song.swing) + '%';
    L.prog.textContent = 'PROG ' + song.prog.map((d) => roman(d, k)).join(' – ') + '  ·  ' + song.prog.map((d) => chordName(d, k, song.chordType)).join(' ');
    L.sync.classList.toggle('bl-on', S.sync);
    L.rec.classList.toggle('bl-on', S.rec);
    L.play.classList.toggle('bl-on', S.playing);
    if (!S.playing) L.pos.textContent = '1.1';
  }
  function renderTransport() {
    if (!ui.play) return;
    setOn(ui.play, S.playing);
    ui.play.querySelector('.bl-btn-t').textContent = S.playing ? 'PAUSE' : 'PLAY';
    ui.play.setAttribute('aria-label', S.playing ? 'Stop' : 'Play');
    setOn(ui.recB, S.rec);
    renderLCD();
  }
  function renderTempo() {
    if (!ui.bpmOut) return;
    ui.bpmOut.textContent = U.fmtBpm(song.bpm);
    setOn(ui.syncB, S.sync);
    ui.bpmOut.classList.toggle('bl-synced', S.sync);
  }
  function renderVars() {
    if (!ui.vars) return;
    for (const v of VAR_IDS) {
      const b = ui.vars[v];
      setOn(b, song.cur === v);
      b.classList.toggle('bl-pending', S.pendingVar === v);
      b.classList.toggle('bl-target', copyMode && v !== song.cur);
      b.classList.toggle('bl-empty', !TRACKS.some((T) => song.vars[v][T.id].some(Boolean)));
    }
    renderLCD();
  }
  function renderTools() {
    if (!ui.tools) return;
    setOn(ui.tools.copy, copyMode);
  }
  function renderPresets() {
    if (!ui.cards) return;
    for (const c of ui.cards.children) {
      c.classList.toggle('bl-on', c.dataset.id === song.preset);
      c.classList.toggle('bl-pending', !!(S.pendingSong && S.pendingSong.preset === c.dataset.id));
      c.setAttribute('aria-current', c.dataset.id === song.preset ? 'true' : 'false');
    }
  }
  function renderOutput() {
    if (!ui.output) return;
    const cur = currentOutput(), sel = ui.output;
    const opts = [['direct', 'Direct to master'], ['ch3', 'Mixer channel 3'], ['ch4', 'Mixer channel 4']];
    if (cur === 'ch1' || cur === 'ch2') opts.push([cur, 'Mixer channel ' + cur.slice(2)]);
    const sig = opts.map((o) => o[0]).join();
    if (sel.dataset.sig !== sig) {
      sel.dataset.sig = sig; sel.textContent = '';
      for (const [v, l] of opts) sel.append(h('option', { value: v, text: l }));
    }
    sel.value = cur;
    sel.disabled = !(DJ.ctl && DJ.ctl.has && DJ.ctl.has('ch1.input'));
  }
  function renderFoot() {
    if (!ui.barsSel) return;
    ui.barsSel.value = String(prefs.sendBars);
    const arrOK = prefs.sendBars >= 32;
    setOn(ui.modeLoop, prefs.sendMode !== 'arrange' || !arrOK);
    setOn(ui.modeArr, prefs.sendMode === 'arrange' && arrOK);
    ui.decks.forEach((b, i) => b.classList.toggle('bl-last', prefs.deck === i + 1));
  }
  function setBusy(p) {
    if (!ui.busy) return;
    if (p == null) { ui.busy.textContent = ''; ui.root.classList.remove('bl-isbusy'); return; }
    ui.root.classList.add('bl-isbusy');
    ui.busy.textContent = 'Rendering ' + Math.round(p * 100) + '%';
  }
  function renderAll() {
    if (!ui.root) return;
    renderLCD(); renderTransport(); renderTempo(); renderVars(); renderTools(); renderPresets(); renderProg();
    if (ui.kSwing) ui.kSwing.set(song.swing);
    renderOutput(); renderFoot(); renderGrid(); renderInspector(); renderPads();
  }

  /* ---------- animation loop (only while the Beat Lab is visible) ---------- */
  let raf = 0;
  const visible = () => DJ.view === 'beat-lab' && ui.root && ui.root.isConnected;
  function startLoop() { if (!raf && visible()) raf = requestAnimationFrame(frame); }
  function frame() {
    raf = 0;
    if (!visible()) return;
    const ctx = AU.ctx;
    if (ctx) {
      const at = ctx.currentTime - outLatency();
      let q = null;
      while (S.uiq.length && S.uiq[0].t <= at) q = S.uiq.shift();
      if (q && S.playing) {
        showStep(q.si);
        const bar = Math.floor(q.gs / 16) + 1, beat = Math.floor((q.gs % 16) / 4) + 1;
        ui.lcd.pos.textContent = bar + '.' + beat;
      }
      const nowP = performance.now();
      for (let k = S.flashq.length - 1; k >= 0; k--) {
        const f = S.flashq[k];
        if (f.t <= at) { padLitUntil[f.idx] = nowP + 110; S.flashq.splice(k, 1); }
      }
      if (S.flashq.length > 200) S.flashq.splice(0, S.flashq.length - 200);
      for (let i = 0; i < 16; i++) {
        const lit = padLitUntil[i] > nowP || S.held.has(i);
        const p = ui.pads[i];
        if (p.classList.contains('bl-hit') !== lit) p.classList.toggle('bl-hit', lit);
      }
      if (AU.bus) {
        const a = AU.bus.analyser, buf = AU.bus.meterBuf;
        a.getFloatTimeDomainData(buf);
        let pk = 0;
        for (let i = 0; i < buf.length; i++) { const x = Math.abs(buf[i]); if (x > pk) pk = x; }
        const db = pk > 0 ? 20 * Math.log10(pk) : -96;
        ui.meterLvl = Math.max(db, (ui.meterLvl || -96) - 1.2);
        const lit = clamp(Math.round((ui.meterLvl + 42) / 3), 0, 14);
        if (lit !== ui.meterLit) {
          ui.meterLit = lit;
          const segs = ui.lcd.meter.children;
          for (let i = 0; i < segs.length; i++) segs[i].classList.toggle('bl-on', i < lit);
        }
      }
    }
    raf = requestAnimationFrame(frame);
  }

  /* ---------- keyboard: pads on 1-4 / Q-R / A-F / Z-V while the Beat Lab is visible ---------- */
  const typing = (e) => { const t = e.target; return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)); };
  const modalOpen = () => !!document.querySelector('#modal-root .dj-modal-wrap');
  function onKeyDown(e) {
    if (!visible() || typing(e) || modalOpen()) return;
    if (e.key === 'Escape' && (ui.pop || copyMode)) { closePop(); if (copyMode) { copyMode = false; renderVars(); renderTools(); } return; }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'z' || e.key === 'Z' || e.key === 'y')) {
      e.preventDefault(); e.stopPropagation();
      if (e.key === 'y' || e.shiftKey) redo(); else undo();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const i = PAD_CODES.indexOf(e.code);
    if (i >= 0) {
      e.preventDefault(); e.stopPropagation();
      if (!e.repeat) padDown(i, e.shiftKey ? 1 : 0.85);
      return;
    }
    if (e.code === 'Space' && !(e.target && e.target.closest && e.target.closest('button,[role=slider]'))) {
      e.preventDefault(); e.stopPropagation();
      if (!e.repeat) { if (S.playing) stop(); else play(); }
    }
  }
  function onKeyUp(e) {
    const i = PAD_CODES.indexOf(e.code);
    if (i >= 0 && S.held.has(i)) { e.stopPropagation(); padUp(i); }
  }

  function stateInfo() {
    return { playing: S.playing, bpm: song ? song.bpm : 0, preset: song ? song.preset : null, variation: song ? song.cur : null, sync: S.sync, rec: S.rec, key: song ? song.key : null };
  }

  /* ================================================================== *
   * 12. init + public API
   * ================================================================== */
  let inited = false;
  function init(el) {
    if (inited) return;
    inited = true;
    song = sanitizeSong(U.store.get('beatlab.session', null)) || songFromPreset(presetById('house'));
    // the realtime graph exists as soon as the engine has a context (DJ.beatlab.output is then ready)
    if (DJ.engine && DJ.engine.ctx) ensureAudio();
    if (!DJ.synth) console.warn('[beatlab] synth.js is missing — the Beat Lab cannot make sound');
    if (el) {
      try { build(el); } catch (e) { console.error('[beatlab] UI failed', e); }
    }
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', releaseAllPads);
    window.addEventListener('pagehide', () => { if (song) U.store.set('beatlab.session', song); });
    DJ.bus.on('view', (d) => {
      if (d && d.name === 'beat-lab') { renderOutput(); startLoop(); }
      else { releaseAllPads(); closePop(); }
    });
    if (DJ.ctl && DJ.ctl.on) for (const c of [1, 2, 3, 4]) if (DJ.ctl.has('ch' + c + '.input')) DJ.ctl.on('ch' + c + '.input', () => renderOutput());
    DJ.bus.on('audio:unlocked', () => { if (!AU.ctx && DJ.engine && DJ.engine.ctx) ensureAudio(); });
    startLoop();
    restoreSamples().catch(() => {});
  }

  DJ.beatlab = {
    init,
    PRESETS,
    TRACKS,
    VAR_NAMES,
    play,
    stop,
    get playing() { return S.playing; },
    get bpm() { return song ? song.bpm : 0; },
    set bpm(v) { if (song) setBpm(v, true); },
    get output() { if (!AU.bus && DJ.engine && DJ.engine.ctx) ensureAudio(); return AU.bus ? AU.bus.out : null; },
    get song() { return song; },
    get variation() { return song ? song.cur : null; },
    setVariation: selectVar,
    loadPreset: (id) => loadPreset(id, { now: !S.playing }),
    setSync,
    get sync() { return S.sync; },
    /** render a preset (demo tracks): 64 bars → arranged DJ track; < 32 bars → loop of the DROP */
    renderPreset(id, opts) {
      const p = presetById(id);
      if (!p) return Promise.reject(new Error('Unknown Beat Lab preset: ' + id));
      const bars = num(opts && opts.bars, 64);
      return renderSong(songFromPreset(p), { bars, arrange: bars >= 32 && !(opts && opts.loop), variation: (opts && opts.variation) || 'D', onProgress: opts && opts.onProgress });
    },
    /** render the current pattern; resolves an AudioBuffer (opts.arrange for a full arrangement) */
    renderPattern(opts) {
      const bars = num(opts && opts.bars, 8);
      if (!song) song = songFromPreset(presetById('house'));
      return renderSong(cloneSong(song), { bars, arrange: !!(opts && opts.arrange) && bars >= 32, variation: song.cur }).then((r) => r.buffer);
    },
    pad: { down: padDown, up: padUp },
    sendToDeck,
    // dev / test hooks
    _debug: { DSL_ERRORS, S, AU, keyOf, degMidi, chordNotes, chordName, renderSong, songFromPreset, presetById, SeqRun },
  };
})();
