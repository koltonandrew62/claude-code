// Drum synthesis for the Studio. Every sound is built from Web Audio nodes at the
// moment it is triggered, so the same code plays live (engine.ctx) and renders
// offline (OfflineAudioContext) for "Send to DJ".
//
// INSTRUMENTS lists the ten drum rows. Each has a set of VARIATIONS (a param
// object per variation); a KIT picks one variation per row. Rows can adjust any
// variation with tune (semitones), decay (multiplier) and tone (−1 dark .. +1 bright).

const noiseCache = new WeakMap();
const curveCache = new Map();

/** 2 s of white noise per context (shared by every noisy hit). */
function noise(ctx) {
  let b = noiseCache.get(ctx);
  if (!b) {
    const n = Math.round(ctx.sampleRate * 2);
    b = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = b.getChannelData(0);
    let seed = 22222;
    for (let i = 0; i < n; i++) { seed = (seed * 16807) % 2147483647; d[i] = seed / 1073741823.5 - 1; }
    noiseCache.set(ctx, b);
  }
  return b;
}

/** tanh soft-clip curve, cached by drive amount. */
function driveCurve(amount) {
  const k = Math.round(amount * 20) / 20;
  let c = curveCache.get(k);
  if (!c) {
    c = new Float32Array(1024);
    const g = 1 + k * 8;
    for (let i = 0; i < c.length; i++) { const x = i / 511.5 - 1; c[i] = Math.tanh(x * g) / Math.tanh(g); }
    curveCache.set(k, c);
  }
  return c;
}

const filt = (ctx, type, f, q = 0.7) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; };

function noiseSrc(ctx, t, dur) {
  const s = ctx.createBufferSource();
  s.buffer = noise(ctx);
  // Random start so consecutive hits are not sample-identical.
  s.start(t, Math.random() * 1.2, dur + 0.05);
  return s;
}

/** Percussive amplitude envelope: fast attack, exponential decay. Returns the gain node. */
function env(ctx, t, peak, decay, attack = 0.001) {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(Math.max(1e-4, peak * 1e-3), t + attack + decay);
  g.gain.linearRampToValueAtTime(0, t + attack + decay + 0.01);
  return g;
}

/** Tone control: lowpass that opens/closes with row tone and the variation's lp. */
function toneFilter(ctx, lp, tone) {
  return filt(ctx, 'lowpass', Math.min(20000, (lp || 16000) * Math.pow(2, tone * 1.6)), 0.5);
}

const METAL = [2, 3, 4.16, 5.43, 6.79, 8.21]; // classic analogue hat oscillator ratios

function metallic(ctx, t, dur, base, out) {
  const sum = ctx.createGain(); sum.gain.value = 0.18;
  for (const r of METAL) {
    const o = ctx.createOscillator(); o.type = 'square'; o.frequency.value = base * r;
    o.connect(sum); o.start(t); o.stop(t + dur + 0.05);
  }
  sum.connect(out);
}

// ------------------------------------------------------------------ voices
// voice(ctx, out, p, t, vel, m) — m = {tune: ratio, decay: mult, tone: -1..1, state}

const VOICES = {
  kick(ctx, out, p, t, vel, m) {
    const dec = p.dec * m.decay, f = p.f * m.tune;
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(f * p.pitch, t);
    o.frequency.exponentialRampToValueAtTime(f, t + p.pdec);
    if (p.drop) o.frequency.exponentialRampToValueAtTime(f * (1 - p.drop), t + p.pdec + dec);
    const a = ctx.createGain();
    a.gain.setValueAtTime(0, t);
    a.gain.linearRampToValueAtTime(vel, t + 0.0015);
    a.gain.setValueAtTime(vel, t + (p.hold || 0.01));
    a.gain.exponentialRampToValueAtTime(vel * 1e-3, t + dec);
    a.gain.linearRampToValueAtTime(0, t + dec + 0.01);
    const lp = toneFilter(ctx, p.lp, m.tone);
    let node = o.connect(a);
    if (p.drive) { const ws = ctx.createWaveShaper(); ws.curve = driveCurve(p.drive);  node = node.connect(ws); }
    node.connect(lp).connect(out);
    o.start(t); o.stop(t + dec + 0.05);
    if (p.click) { // beater transient: short bandpassed noise tick
      const n = noiseSrc(ctx, t, 0.02), bp = filt(ctx, 'bandpass', 3200 * Math.pow(2, m.tone), 0.8);
      n.connect(bp).connect(env(ctx, t, vel * p.click, 0.008)).connect(out);
    }
  },

  snare(ctx, out, p, t, vel, m) {
    const f = p.f * m.tune, bd = p.body * m.decay, nd = p.ndec * m.decay;
    for (const [ratio, lvl] of [[1, 1], [1.62, 0.55]]) {
      const o = ctx.createOscillator(); o.type = 'triangle';
      o.frequency.setValueAtTime(f * ratio * 1.5, t);
      o.frequency.exponentialRampToValueAtTime(f * ratio, t + 0.025);
      o.connect(env(ctx, t, vel * p.tone * lvl, bd)).connect(out);
      o.start(t); o.stop(t + bd + 0.05);
    }
    const n = noiseSrc(ctx, t, nd);
    const hp = filt(ctx, 'highpass', p.hp, 0.7), lp = toneFilter(ctx, p.lp, m.tone);
    n.connect(hp).connect(lp).connect(env(ctx, t, vel * p.snap, nd)).connect(out);
  },

  clap(ctx, out, p, t, vel, m) {
    const sp = p.spread, tail = p.dec * m.decay;
    const n = noiseSrc(ctx, t, sp * 4 + tail);
    const bp = filt(ctx, 'bandpass', p.f * m.tune * Math.pow(2, m.tone * 0.6), p.q);
    const hp = filt(ctx, 'highpass', 400);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    for (let k = 0; k < p.bursts; k++) { // the "flam" of several hands, then the room tail
      const s = t + k * sp;
      g.gain.setValueAtTime(vel, s);
      g.gain.exponentialRampToValueAtTime(vel * 0.15, s + sp * 0.9);
    }
    const s = t + p.bursts * sp;
    g.gain.setValueAtTime(vel * 0.9, s);
    g.gain.exponentialRampToValueAtTime(vel * 1e-3, s + tail);
    g.gain.linearRampToValueAtTime(0, s + tail + 0.01);
    n.connect(bp).connect(hp).connect(g).connect(out);
  },

  hat(ctx, out, p, t, vel, m) {
    const dec = p.dec * m.decay;
    const bp = filt(ctx, 'bandpass', p.bp * Math.pow(2, m.tone * 0.5), 0.9), hp = filt(ctx, 'highpass', p.hp, 0.7);
    const a = env(ctx, t, vel, dec, p.att || 0.0008);
    bp.connect(hp).connect(a).connect(out);
    if (p.metal) { const mg = ctx.createGain(); mg.gain.value = p.metal; mg.connect(bp); metallic(ctx, t, dec, 40 * m.tune * (p.base || 1), mg); }
    if (p.noise) { const n = noiseSrc(ctx, t, dec), ng = ctx.createGain(); ng.gain.value = p.noise; n.connect(ng).connect(bp); }
    // Open hats are choked by the next closed hat, like on a drum machine.
    if (p.open) m.state.openHat = a;
    else if (m.state.openHat) {
      const oh = m.state.openHat.gain; m.state.openHat = null;
      oh.cancelScheduledValues(t); oh.setTargetAtTime(0, t, 0.006);
    }
  },

  perc(ctx, out, p, t, vel, m) {
    const dec = p.dec * m.decay, lp = toneFilter(ctx, p.lp, m.tone);
    lp.connect(out);
    for (const [ratio, lvl] of p.partials) {
      const o = ctx.createOscillator(); o.type = p.wave || 'sine';
      const f = p.f * m.tune * ratio;
      o.frequency.setValueAtTime(f * (p.bend || 1), t);
      o.frequency.exponentialRampToValueAtTime(f, t + 0.02);
      const a = env(ctx, t, vel * lvl, dec);
      if (p.bp) { const b = filt(ctx, 'bandpass', p.bp * m.tune, 2.5); o.connect(b).connect(a); } else o.connect(a);
      a.connect(lp); o.start(t); o.stop(t + dec + 0.05);
    }
    if (p.slap) {
      const n = noiseSrc(ctx, t, 0.03), b = filt(ctx, 'bandpass', p.f * 6 * m.tune, 1.5);
      n.connect(b).connect(env(ctx, t, vel * p.slap, 0.02)).connect(lp);
    }
  },

  tom(ctx, out, p, t, vel, m) {
    const f = p.f * m.tune, dec = p.dec * m.decay;
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(f * p.pitch, t);
    o.frequency.exponentialRampToValueAtTime(f, t + p.pdec);
    const lp = toneFilter(ctx, p.lp, m.tone);
    o.connect(env(ctx, t, vel, dec, 0.002)).connect(lp).connect(out);
    o.start(t); o.stop(t + dec + 0.05);
    const n = noiseSrc(ctx, t, 0.05), b = filt(ctx, 'bandpass', f * 8, 1);
    n.connect(b).connect(env(ctx, t, vel * 0.25, 0.04)).connect(lp);
  },

  shaker(ctx, out, p, t, vel, m) {
    const dec = p.dec * m.decay;
    const n = noiseSrc(ctx, t, dec + 0.1);
    const bp = filt(ctx, 'bandpass', p.f * Math.pow(2, m.tone * 0.5), p.q || 1.2), hp = filt(ctx, 'highpass', 3000);
    n.connect(bp).connect(hp).connect(env(ctx, t, vel, dec, p.att)).connect(out);
    if (p.jingle) { // tambourine: metallic ring on top
      const g = ctx.createGain(); g.gain.value = p.jingle;
      const b2 = filt(ctx, 'highpass', 6000);
      b2.connect(env(ctx, t, vel, dec * 1.6, p.att)).connect(out);
      metallic(ctx, t, dec * 1.6, 60 * m.tune, g); g.connect(b2);
    }
  },

  cymbal(ctx, out, p, t, vel, m) {
    const dec = p.dec * m.decay;
    const hp = filt(ctx, 'highpass', p.hp * Math.pow(2, m.tone * 0.5), 0.6);
    const a = env(ctx, t, vel, dec, p.att || 0.002);
    hp.connect(a).connect(out);
    const mg = ctx.createGain(); mg.gain.value = p.metal; mg.connect(hp);
    metallic(ctx, t, dec, p.base * m.tune, mg);
    const n = noiseSrc(ctx, t, dec), ng = ctx.createGain(); ng.gain.value = p.noise; n.connect(ng).connect(hp);
    if (p.bell) {
      for (const r of [1, 2.76, 5.4]) {
        const o = ctx.createOscillator(); o.frequency.value = p.bell * r * m.tune;
        o.connect(env(ctx, t, vel * 0.12 / r, dec * 0.5)).connect(out); o.start(t); o.stop(t + dec);
      }
    }
  },
};

// ------------------------------------------------------------------ catalogue

// peak: level each rendered hit is normalised to, so every variation of a row sits
// at the same mix level and swapping sounds never jumps in volume.
export const INSTRUMENTS = [
  { id: 'kick', name: 'Kick', voice: 'kick', gm: 36, peak: 1 },
  { id: 'snare', name: 'Snare', voice: 'snare', gm: 38, peak: 0.8 },
  { id: 'clap', name: 'Clap', voice: 'clap', gm: 39, peak: 0.75 },
  { id: 'chh', name: 'Closed Hat', short: 'C.Hat', voice: 'hat', gm: 42, peak: 0.45 },
  { id: 'ohh', name: 'Open Hat', short: 'O.Hat', voice: 'hat', gm: 46, peak: 0.45 },
  { id: 'perc', name: 'Perc', voice: 'perc', gm: 47, peak: 0.6 },
  { id: 'rim', name: 'Rim', voice: 'perc', gm: 37, peak: 0.55 },
  { id: 'tom', name: 'Tom', voice: 'tom', gm: 45, peak: 0.75 },
  { id: 'shaker', name: 'Shaker', voice: 'shaker', gm: 70, peak: 0.4 },
  { id: 'crash', name: 'Cymbal', voice: 'cymbal', gm: 49, peak: 0.45 },
];

export const VARIATIONS = {
  kick: [
    { name: '909 Punch', f: 52, pitch: 5, pdec: 0.035, dec: 0.42, click: 0.55, drive: 0.35, lp: 9000 },
    { name: '808 Boom', f: 46, pitch: 3.2, pdec: 0.05, dec: 1.2, click: 0.2, drive: 0.15, drop: 0.08, hold: 0.05, lp: 5000 },
    { name: 'Deep Round', f: 50, pitch: 3.5, pdec: 0.045, dec: 0.55, click: 0.15, drive: 0.1, lp: 2400 },
    { name: 'Techno Thud', f: 48, pitch: 6, pdec: 0.03, dec: 0.5, click: 0.4, drive: 0.75, lp: 4500 },
    { name: 'Tight Disco', f: 60, pitch: 4, pdec: 0.03, dec: 0.25, click: 0.45, drive: 0.25, lp: 7000 },
    { name: 'Trap 808 Long', f: 43, pitch: 2.5, pdec: 0.07, dec: 2.0, click: 0.1, drive: 0.45, drop: 0.12, hold: 0.08, lp: 3500 },
    { name: 'Garage Knock', f: 56, pitch: 4.5, pdec: 0.028, dec: 0.32, click: 0.7, drive: 0.3, lp: 8000 },
    { name: 'Dusty Lo-fi', f: 54, pitch: 3, pdec: 0.04, dec: 0.38, click: 0.3, drive: 0.55, lp: 1500 },
    { name: 'Hard Clip', f: 50, pitch: 7, pdec: 0.025, dec: 0.36, click: 0.6, drive: 1, lp: 7000 },
  ],
  snare: [
    { name: '909 Snare', f: 190, tone: 0.6, body: 0.12, snap: 0.75, ndec: 0.2, hp: 1200, lp: 11000 },
    { name: '808 Snare', f: 175, tone: 0.75, body: 0.16, snap: 0.5, ndec: 0.16, hp: 1800, lp: 9000 },
    { name: 'Tight Crack', f: 230, tone: 0.45, body: 0.07, snap: 0.85, ndec: 0.11, hp: 2200, lp: 13000 },
    { name: 'Fat Body', f: 160, tone: 0.9, body: 0.2, snap: 0.55, ndec: 0.24, hp: 900, lp: 8000 },
    { name: 'Brush Soft', f: 200, tone: 0.25, body: 0.08, snap: 0.5, ndec: 0.28, hp: 2500, lp: 7000 },
    { name: 'Lo-fi Snare', f: 185, tone: 0.6, body: 0.12, snap: 0.65, ndec: 0.18, hp: 1000, lp: 3800 },
    { name: 'Trap Snap', f: 240, tone: 0.5, body: 0.09, snap: 0.9, ndec: 0.15, hp: 2600, lp: 14000 },
  ],
  clap: [
    { name: 'House Clap', f: 1200, q: 1.3, bursts: 3, spread: 0.011, dec: 0.22 },
    { name: '909 Clap', f: 1050, q: 1.1, bursts: 4, spread: 0.009, dec: 0.18 },
    { name: 'Big Room', f: 950, q: 0.9, bursts: 4, spread: 0.013, dec: 0.42 },
    { name: 'Tight Snap', f: 1600, q: 1.6, bursts: 2, spread: 0.007, dec: 0.1 },
    { name: 'Disco Hands', f: 1300, q: 1.2, bursts: 5, spread: 0.012, dec: 0.25 },
    { name: 'Lo-fi Clap', f: 900, q: 1.5, bursts: 3, spread: 0.012, dec: 0.2 },
    { name: 'Trap Clap', f: 1400, q: 1.0, bursts: 3, spread: 0.008, dec: 0.3 },
  ],
  chh: [
    { name: '909 Closed', metal: 0.5, noise: 0.7, bp: 10000, hp: 7500, dec: 0.045 },
    { name: '808 Closed', metal: 1, noise: 0.15, bp: 9000, hp: 6500, dec: 0.04 },
    { name: 'Crisp Tick', metal: 0.3, noise: 0.8, bp: 12000, hp: 9000, dec: 0.025 },
    { name: 'Deep Soft', metal: 0.4, noise: 0.6, bp: 8000, hp: 6000, dec: 0.06, att: 0.003 },
    { name: 'Techno Steel', metal: 1, noise: 0.4, bp: 10500, hp: 8000, dec: 0.05, base: 1.15 },
    { name: 'Disco Hat', metal: 0.2, noise: 0.9, bp: 9500, hp: 7000, dec: 0.07 },
    { name: 'Lo-fi Hat', metal: 0.5, noise: 0.5, bp: 6500, hp: 5000, dec: 0.05 },
  ],
  ohh: [
    { name: '909 Open', metal: 0.5, noise: 0.7, bp: 10000, hp: 7000, dec: 0.32, open: true },
    { name: '808 Open', metal: 1, noise: 0.15, bp: 9000, hp: 6500, dec: 0.38, open: true },
    { name: 'Short Open', metal: 0.4, noise: 0.7, bp: 11000, hp: 8000, dec: 0.16, open: true },
    { name: 'Sizzle', metal: 0.3, noise: 0.9, bp: 12000, hp: 8500, dec: 0.5, open: true },
    { name: 'Techno Open', metal: 1, noise: 0.4, bp: 10500, hp: 7500, dec: 0.28, base: 1.15, open: true },
    { name: 'Disco Open', metal: 0.2, noise: 0.9, bp: 9000, hp: 6500, dec: 0.42, att: 0.004, open: true },
    { name: 'Lo-fi Open', metal: 0.5, noise: 0.5, bp: 6500, hp: 4800, dec: 0.3, open: true },
  ],
  perc: [
    { name: 'Conga', f: 210, partials: [[1, 1], [2.3, 0.15]], dec: 0.22, bend: 1.4, slap: 0.2, lp: 6000 },
    { name: 'Bongo', f: 380, partials: [[1, 1], [2.1, 0.2]], dec: 0.13, bend: 1.3, slap: 0.25, lp: 8000 },
    { name: 'Cowbell', f: 540, partials: [[1, 0.6], [1.48, 0.6]], wave: 'square', bp: 800, dec: 0.28, lp: 6000 },
    { name: 'Clave', f: 2500, partials: [[1, 1]], dec: 0.05, lp: 12000 },
    { name: 'Woodblock', f: 900, partials: [[1, 1], [2.7, 0.3]], dec: 0.06, bend: 1.1, lp: 10000 },
    { name: 'Tribal Log', f: 150, partials: [[1, 1], [1.5, 0.3]], dec: 0.3, bend: 1.6, slap: 0.15, lp: 4000 },
    { name: 'Blip', f: 1200, partials: [[1, 1]], wave: 'triangle', dec: 0.07, bend: 2, lp: 9000 },
    { name: 'Metal Tick', f: 3100, partials: [[1, 0.6], [1.41, 0.5], [2.2, 0.3]], wave: 'square', bp: 4500, dec: 0.05, lp: 14000 },
  ],
  rim: [
    { name: '909 Rim', f: 1700, partials: [[1, 0.8], [0.27, 0.4]], wave: 'triangle', dec: 0.035, slap: 0.4, lp: 12000 },
    { name: '808 Rim', f: 1667, partials: [[1, 0.7], [0.273, 0.6]], wave: 'square', bp: 1700, dec: 0.03, lp: 9000 },
    { name: 'Side Stick', f: 1100, partials: [[1, 0.7], [2.4, 0.3]], dec: 0.05, slap: 0.5, lp: 10000 },
    { name: 'Snap', f: 2200, partials: [[1, 0.5]], dec: 0.025, slap: 0.8, lp: 14000 },
    { name: 'Lo-fi Rim', f: 1400, partials: [[1, 0.8], [0.3, 0.4]], wave: 'triangle', dec: 0.04, slap: 0.3, lp: 4000 },
  ],
  tom: [
    { name: 'Low Tom', f: 95, pitch: 1.6, pdec: 0.1, dec: 0.45 },
    { name: 'Mid Tom', f: 140, pitch: 1.5, pdec: 0.08, dec: 0.35 },
    { name: 'High Tom', f: 200, pitch: 1.4, pdec: 0.07, dec: 0.28 },
    { name: '808 Tom', f: 120, pitch: 1.3, pdec: 0.12, dec: 0.6, lp: 5000 },
    { name: 'Syn Tom', f: 160, pitch: 2.4, pdec: 0.15, dec: 0.4 },
    { name: 'Lo-fi Tom', f: 130, pitch: 1.5, pdec: 0.09, dec: 0.35, lp: 2200 },
  ],
  shaker: [
    { name: 'Shaker', f: 7000, dec: 0.07, att: 0.012 },
    { name: 'Long Shaker', f: 6500, dec: 0.12, att: 0.03 },
    { name: 'Tambourine', f: 8000, dec: 0.08, att: 0.003, jingle: 0.6 },
    { name: 'Cabasa', f: 9500, q: 2, dec: 0.05, att: 0.006 },
    { name: 'Soft Brush', f: 5000, dec: 0.1, att: 0.02 },
    { name: 'Lo-fi Shake', f: 4500, q: 1.5, dec: 0.08, att: 0.01 },
  ],
  crash: [
    { name: 'Crash', base: 52, metal: 0.6, noise: 0.6, hp: 4500, dec: 1.6 },
    { name: 'Ride', base: 64, metal: 0.8, noise: 0.25, hp: 5000, dec: 1.1, bell: 720 },
    { name: 'Ride Bell', base: 70, metal: 0.4, noise: 0.15, hp: 3000, dec: 0.7, bell: 900 },
    { name: 'Splash', base: 60, metal: 0.5, noise: 0.7, hp: 6000, dec: 0.6 },
    { name: 'Reverse-ish', base: 52, metal: 0.5, noise: 0.7, hp: 4000, dec: 0.9, att: 0.35 },
    { name: 'Lo-fi Crash', base: 48, metal: 0.6, noise: 0.5, hp: 3000, dec: 1.2 },
  ],
};

/** Kits pick one variation per row (indices into VARIATIONS[inst.id]). */
export const KITS = [
  { name: 'House', v: [0, 0, 0, 0, 0, 0, 0, 1, 0, 0] },
  { name: 'Tech House', v: [8, 2, 3, 2, 2, 7, 1, 4, 3, 1] },
  { name: 'Deep', v: [2, 4, 5, 3, 5, 0, 2, 0, 4, 2] },
  { name: 'Techno', v: [3, 2, 1, 4, 4, 7, 1, 4, 3, 1] },
  { name: 'Disco', v: [4, 3, 4, 5, 5, 2, 2, 1, 2, 0] },
  { name: '808 / Trap', v: [5, 6, 6, 1, 1, 6, 1, 3, 0, 3] },
  { name: 'Garage', v: [6, 2, 3, 2, 2, 4, 3, 2, 2, 1] },
  { name: 'Lo-fi', v: [7, 5, 5, 6, 6, 5, 4, 5, 5, 5] },
];

const STEP_VEL = [0, 0.42, 0.7, 1];

/** Grid velocity level 0..3 -> gain. */
export const velOf = v => STEP_VEL[v] || 0;
/** Gain 0..1 (e.g. MIDI velocity) -> nearest grid level 1..3. */
export const levelOf = g => (g > 0.85 ? 3 : g > 0.55 ? 2 : 1);

// ------------------------------------------------------------------ hit cache
// Synthesising a hit costs a handful of nodes for its whole life. Each distinct
// sound (row variation + tune/decay/tone at a sample rate) is therefore rendered
// once through an OfflineAudioContext with the very same voice code and then
// played back as a buffer. Until a sound's buffer is ready, hits synthesise live.

const RENDER_SECONDS = 4, SILENCE = 1e-4, CACHE_MAX = 240;
const hitCache = new Map(); // key -> {buffer: AudioBuffer|null, promise}

const variant = (rowIndex, row) => {
  const vars = VARIATIONS[INSTRUMENTS[rowIndex].id];
  return vars[((row.variation % vars.length) + vars.length) % vars.length];
};
const mods = (row, state) => ({ tune: Math.pow(2, (row.tune || 0) / 12), decay: Math.pow(2, row.decay || 0), tone: row.tone || 0, state });
const hitKey = (rowIndex, row, sr) =>
  `${rowIndex}|${row.variation}|${(+row.tune || 0).toFixed(2)}|${(+row.decay || 0).toFixed(2)}|${(+row.tone || 0).toFixed(2)}|${sr}`;

/** Render (or reuse) the buffer for a row's current sound. Resolves to the AudioBuffer. */
export function prepareDrum(rowIndex, row, sampleRate) {
  const key = hitKey(rowIndex, row, sampleRate);
  let c = hitCache.get(key);
  if (c) { hitCache.delete(key); hitCache.set(key, c); return c.promise; } // keep LRU order
  const p = variant(rowIndex, row), inst = INSTRUMENTS[rowIndex];
  const octx = new OfflineAudioContext(1, Math.round(sampleRate * RENDER_SECONDS), sampleRate);
  // Rendered without an open-hat choke so the buffer holds the full natural tail.
  VOICES[inst.voice](octx, octx.destination, p, 0, 1, mods(row, {}));
  c = { buffer: null };
  c.promise = octx.startRendering().then(full => {
    const d = full.getChannelData(0);
    let end = d.length, pk = 0;
    for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > pk) pk = a; }
    if (pk > 1e-4) { const k = inst.peak / pk; for (let i = 0; i < d.length; i++) d[i] *= k; }
    while (end > 1 && Math.abs(d[end - 1]) < SILENCE) end--;
    const buf = new AudioBuffer({ length: Math.max(1, end), sampleRate, numberOfChannels: 1 });
    buf.copyToChannel(d.subarray(0, end), 0);
    c.buffer = buf;
    return buf;
  }).catch(e => { hitCache.delete(key); throw e; });
  hitCache.set(key, c);
  if (hitCache.size > CACHE_MAX) hitCache.delete(hitCache.keys().next().value);
  return c.promise;
}

/**
 * Trigger one drum hit at ctx time t. row = project row {variation, tune, decay, tone};
 * out = the row's input node; state = per-graph scratch object (open-hat choke).
 */
export function playDrum(ctx, out, rowIndex, row, t, vel, state) {
  t = Math.max(t, ctx.currentTime);
  const inst = INSTRUMENTS[rowIndex];
  const c = hitCache.get(hitKey(rowIndex, row, ctx.sampleRate));
  if (!c?.buffer) {
    if (!c) prepareDrum(rowIndex, row, ctx.sampleRate).catch(e => console.warn('[studio] drum render failed', e));
    VOICES[inst.voice](ctx, out, variant(rowIndex, row), t, vel, mods(row, state));
    return;
  }
  const src = ctx.createBufferSource(), g = ctx.createGain();
  src.buffer = c.buffer; g.gain.value = vel;
  src.connect(g).connect(out);
  src.start(t);
  if (inst.id === 'ohh') state.openHat = g;
  else if (inst.id === 'chh' && state.openHat) {
    const oh = state.openHat.gain; state.openHat = null;
    oh.setTargetAtTime(0, t, 0.006);
  }
}

export const variationName = (rowIndex, v) => {
  const vars = VARIATIONS[INSTRUMENTS[rowIndex].id];
  return vars[((v % vars.length) + vars.length) % vars.length].name;
};
export const variationCount = rowIndex => VARIATIONS[INSTRUMENTS[rowIndex].id].length;
