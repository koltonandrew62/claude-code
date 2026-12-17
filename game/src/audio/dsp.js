// Pure offline DSP toolkit used to pre-render every sound in the game into
// Float32Arrays (no DOM, no AudioContext — runs in Node too). The audio system
// wraps the results into AudioBuffers once, so playback is just buffer sources.

export const TAU = Math.PI * 2;

export function hashStr(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export function rng32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const C = new Float64Array(5);
function coefs(type, f, q, sr, out = C) {
  const w = TAU * Math.max(10, Math.min(f, sr * 0.45)) / sr;
  const cs = Math.cos(w), sn = Math.sin(w), al = sn / (2 * q);
  let b0, b1, b2;
  if (type === 'lp') { b0 = (1 - cs) / 2; b1 = 1 - cs; b2 = b0; }
  else if (type === 'hp') { b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = b0; }
  else { b0 = al; b1 = 0; b2 = -al; } // 'bp' constant 0 dB peak
  const a0 = 1 + al;
  out[0] = b0 / a0; out[1] = b1 / a0; out[2] = b2 / a0; out[3] = (-2 * cs) / a0; out[4] = (1 - al) / a0;
  return out;
}

/**
 * Creates a synth toolkit bound to a sample rate and seeded RNG.
 * All "layer" helpers mutate and return the passed Float32Array.
 */
export function createSynth(sr, seed = 1) {
  const r = rng32(seed);
  const S = {
    sr, r,
    rand: (a = 0, b = 1) => a + (b - a) * r(),
    pick: (arr) => arr[Math.floor(r() * arr.length) % arr.length],
    len: (sec) => Math.max(1, Math.ceil(sec * sr)),
    buf: (sec) => new Float32Array(S.len(sec)),

    white(a, gain = 1) { for (let i = 0; i < a.length; i++) a[i] = (r() * 2 - 1) * gain; return a; },
    pink(a, gain = 1) {
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < a.length; i++) {
        const w = r() * 2 - 1;
        b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
        b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
        a[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11 * gain; b6 = w * 0.115926;
      }
      return a;
    },
    brown(a, gain = 1) {
      let last = 0;
      for (let i = 0; i < a.length; i++) { last = (last + 0.02 * (r() * 2 - 1)) / 1.02; a[i] = last * 3.5 * gain; }
      return a;
    },

    /** Biquad filter. f may sweep to `to` (exponential approach with time-constant `tau`, or log-linear over the buffer). */
    filter(a, type, f, q = 0.707, to = null, tau = 0) {
      let z1 = 0, z2 = 0;
      const c = coefs(type, f, q, sr, new Float64Array(5));
      const n = a.length, sweep = to != null && to !== f;
      for (let i = 0; i < n; i++) {
        if (sweep && (i & 15) === 0) {
          const t = i / sr;
          const ff = tau > 0 ? to + (f - to) * Math.exp(-t / tau) : f * Math.pow(to / f, i / n);
          coefs(type, ff, q, sr, c);
        }
        const x = a[i];
        const y = c[0] * x + z1;
        z1 = c[1] * x - c[3] * y + z2;
        z2 = c[2] * x - c[4] * y;
        a[i] = y;
      }
      return a;
    },
    /** Multiply by an attack/hold/exponential-decay envelope starting at `at` seconds. */
    env(a, at = 0, attack = 0.001, tau = 0.1, hold = 0) {
      const s0 = Math.floor(at * sr), sa = Math.max(1, attack * sr), sh = hold * sr;
      for (let i = 0; i < a.length; i++) {
        const k = i - s0;
        let e;
        if (k < 0) e = 0;
        else if (k < sa) e = k / sa;
        else if (k < sa + sh) e = 1;
        else e = Math.exp(-(k - sa - sh) / (tau * sr));
        a[i] *= e;
      }
      return a;
    },
    /** Smooth bell (raised-cosine) envelope between `at` and `at+dur`. */
    bell(a, at, dur, skew = 0.5) {
      const s0 = at * sr, n = dur * sr, peak = n * skew;
      for (let i = 0; i < a.length; i++) {
        const k = i - s0;
        let e = 0;
        if (k >= 0 && k < n) e = k < peak ? 0.5 - 0.5 * Math.cos(Math.PI * k / peak) : 0.5 + 0.5 * Math.cos(Math.PI * (k - peak) / (n - peak));
        a[i] *= e;
      }
      return a;
    },
    /** Add a sine whose frequency glides f0 -> f1 (time-constant glide), with AD envelope. */
    tone(a, { f0, f1 = f0, glide = 0.05, at = 0, attack = 0.002, tau = 0.1, hold = 0, gain = 1, shape = 'sine', end = Infinity }) {
      const s0 = Math.floor(at * sr), sa = Math.max(1, attack * sr), sh = hold * sr;
      let ph = 0;
      const life = s0 + sa + sh + Math.ceil(tau * sr * 9.3); // envelope below -80 dB after this
      const e1 = Math.min(a.length, life, end === Infinity ? a.length : s0 + Math.floor(end * sr));
      for (let i = Math.max(0, s0); i < e1; i++) {
        const k = i - s0, t = k / sr;
        const f = f1 + (f0 - f1) * Math.exp(-t / Math.max(1e-4, glide));
        ph += f / sr; ph -= Math.floor(ph);
        let w;
        if (shape === 'sine') w = Math.sin(TAU * ph);
        else if (shape === 'tri') w = 1 - 4 * Math.abs(ph - 0.5);
        else if (shape === 'saw') w = 2 * ph - 1;
        else w = ph < 0.5 ? 0.8 : -0.8; // square
        const e = k < sa ? k / sa : (k < sa + sh ? 1 : Math.exp(-(k - sa - sh) / (tau * sr)));
        a[i] += w * e * gain;
      }
      return a;
    },
    /** Inharmonic decaying partials (metal rings, glass, brass). */
    ring(a, freqs, { at = 0, tau = 0.1, gain = 1, spread = 0.03 } = {}) {
      for (let j = 0; j < freqs.length; j++) {
        const f = freqs[j] * (1 + (r() * 2 - 1) * spread);
        S.tone(a, { f0: f, at, attack: 0.0004, tau: tau * (1 - j * 0.12) , gain: gain / (1 + j * 0.6) });
      }
      return a;
    },
    /** A short filtered noise burst (click, scrape, crunch) added into `a`. */
    burst(a, { at = 0, dur = 0.05, attack = 0.0005, tau = 0.01, type = 'bp', f = 2000, q = 1, to = null, sweepTau = 0, gain = 1, color = 'white' }) {
      const n = S.len(Math.min(dur, a.length / sr - at));
      if (n <= 1) return a;
      const l = new Float32Array(n);
      if (color === 'pink') S.pink(l); else if (color === 'brown') S.brown(l); else S.white(l);
      if (type) S.filter(l, type, f, q, to, sweepTau);
      S.env(l, 0, attack, tau);
      S.mix(a, l, gain, at);
      return a;
    },
    /** Sparse random grains (debris, crunch, crackle, rain). */
    grains(a, { at = 0, dur = 0.2, count = 20, tau = 0.002, gain = 1, decay = 0, f = 3000, q = 0.8, type = 'bp', minGain = 0.2 }) {
      const n = S.len(dur + 0.05);
      const l = new Float32Array(n);
      const gl = Math.max(1, Math.floor(tau * sr * 6));
      for (let g = 0; g < count; g++) {
        const t = decay > 0 ? -Math.log(1 - r() * (1 - Math.exp(-dur / decay))) * decay : r() * dur;
        const s = Math.floor(t * sr);
        const amp = (minGain + (1 - minGain) * r()) * (r() < 0.5 ? -1 : 1);
        for (let k = 0; k < gl && s + k < n; k++) l[s + k] += (r() * 2 - 1) * amp * Math.exp(-k / (tau * sr));
      }
      if (type) S.filter(l, type, f, q);
      S.mix(a, l, gain, at);
      return a;
    },
    mix(dst, src, gain = 1, at = 0) {
      const o = Math.floor(at * sr);
      for (let i = 0; i < src.length && i + o < dst.length; i++) if (i + o >= 0) dst[i + o] += src[i] * gain;
      return dst;
    },
    /** Add delayed, filtered copies (slapback/echo). */
    echoes(a, src, taps) {
      for (const t of taps) {
        const c = Float32Array.from(src);
        if (t.lp) S.filter(c, 'lp', t.lp, 0.7);
        if (t.hp) S.filter(c, 'hp', t.hp, 0.7);
        S.mix(a, c, t.gain, t.at);
      }
      return a;
    },
    softclip(a, drive = 1) { const k = Math.tanh(drive); for (let i = 0; i < a.length; i++) a[i] = Math.tanh(a[i] * drive) / k; return a; },
    normalize(a, peak = 0.9) {
      let m = 0;
      for (let i = 0; i < a.length; i++) { const v = Math.abs(a[i]); if (v > m) m = v; }
      if (m > 1e-9) { const k = peak / m; for (let i = 0; i < a.length; i++) a[i] *= k; }
      return a;
    },
    fade(a, inSec = 0.0005, outSec = 0.02) {
      const ni = Math.floor(inSec * sr), no = Math.min(a.length, Math.floor(outSec * sr));
      for (let i = 0; i < ni && i < a.length; i++) a[i] *= i / ni;
      for (let i = 0; i < no; i++) a[a.length - 1 - i] *= i / no;
      return a;
    },
    /** Make a buffer loop seamlessly by crossfading its tail into its head. */
    loopify(a, xf = 0.25) {
      const n = Math.floor(xf * sr), L = a.length - n;
      const out = new Float32Array(L);
      for (let i = 0; i < L; i++) out[i] = a[i];
      for (let i = 0; i < n; i++) { const t = i / n; out[i] = a[i] * Math.sqrt(t) + a[L + i] * Math.sqrt(1 - t); }
      return out;
    },
  };
  return S;
}

/** Stereo impulse response for a ConvolverNode: early reflections + frequency-dependent diffuse decay. */
export function impulseResponse(sr, { decay = 1.5, predelay = 0.01, early = [], damp = 4000, dampEnd = 600, density = 1, seed = 7, gain = 1, lowCut = 120 } = {}) {
  const S = createSynth(sr, seed);
  const len = S.len(decay * 2.2 + predelay + 0.1);
  const ch = [0, 1].map(() => {
    const a = new Float32Array(len);
    const d = new Float32Array(len);
    S.white(d);
    S.filter(d, 'lp', damp, 0.6, dampEnd, decay * 0.6);
    S.filter(d, 'hp', lowCut, 0.7);
    const p0 = Math.floor(predelay * sr);
    for (let i = p0; i < len; i++) {
      const t = (i - p0) / sr;
      const att = Math.min(1, t / 0.012);
      a[i] = d[i] * Math.exp(-t * 6.9 / decay) * att * density;
    }
    for (const e of early) {
      const s = Math.floor((e.at + (S.r() - 0.5) * 0.004) * sr);
      for (let k = 0; k < 64 && s + k < len; k++) a[s + k] += (S.r() * 2 - 1) * e.gain * Math.exp(-k / 10);
    }
    return a;
  });
  const n = ch.map((c) => { let m = 0; for (let i = 0; i < c.length; i++) m += c[i] * c[i]; return Math.sqrt(m); });
  const k = gain / Math.max(1e-6, Math.max(n[0], n[1])) * 6;
  for (const c of ch) for (let i = 0; i < c.length; i++) c[i] *= k;
  return ch;
}
