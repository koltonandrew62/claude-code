// Track analysis: tempo + beat grid, musical key, loudness and 3-band waveform envelopes.
// Runs as a (module) Web Worker. The same module is imported on the main thread as a fallback when
// workers are unavailable, so it has no imports and no DOM access.
//
// Message in:  {id, mono: Float32Array, side: Float32Array|null, sampleRate, hintBpm?}
// Message out: {id, ok: true, analysis} | {id, ok: false, error}

const WAVE_RATE = 150;          // waveform frames per second
const ONSET_HOP = 128;          // samples per onset frame (~2.9 ms at 44.1 kHz)
const CHUNK = 1 << 16;          // samples processed per filter block
const LOUDNESS_TARGET = -10;    // dB (LUFS-ish) the auto gain aims for
const KEY_RATE = 11025;         // approximate sample rate for chroma analysis
const KEY_FFT = 4096;

// ---------------------------------------------------------------- filters

/** RBJ biquad, transposed direct form II, state kept between blocks. */
class Biquad {
  constructor(type, f0, sr, q = Math.SQRT1_2, gainDb = 0) {
    const w = 2 * Math.PI * Math.min(f0, sr * 0.49) / sr, c = Math.cos(w), s = Math.sin(w), al = s / (2 * q);
    let b0, b1, b2, a0, a1, a2;
    if (type === 'lp') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = b0; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
    else if (type === 'hp') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = b0; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
    else { // high shelf
      const A = Math.pow(10, gainDb / 40), r = 2 * Math.sqrt(A) * al;
      b0 = A * ((A + 1) + (A - 1) * c + r); b1 = -2 * A * ((A - 1) + (A + 1) * c); b2 = A * ((A + 1) + (A - 1) * c - r);
      a0 = (A + 1) - (A - 1) * c + r; a1 = 2 * ((A - 1) - (A + 1) * c); a2 = (A + 1) - (A - 1) * c - r;
    }
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0;
    this.z1 = 0; this.z2 = 0;
  }
  run(x, y, n) {
    const { b0, b1, b2, a1, a2 } = this;
    let z1 = this.z1, z2 = this.z2;
    for (let i = 0; i < n; i++) {
      const v = x[i], o = b0 * v + z1;
      z1 = b1 * v - a1 * o + z2; z2 = b2 * v - a2 * o; y[i] = o;
    }
    this.z1 = z1; this.z2 = z2;
  }
}

// ---------------------------------------------------------------- FFT (radix-2, in place)

const twiddles = new Map();
function fft(re, im, inverse = false) {
  const n = re.length;
  let tw = twiddles.get(n);
  if (!tw) {
    tw = { cos: new Float64Array(n >> 1), sin: new Float64Array(n >> 1) };
    for (let i = 0; i < n >> 1; i++) { tw.cos[i] = Math.cos(2 * Math.PI * i / n); tw.sin[i] = Math.sin(2 * Math.PI * i / n); }
    twiddles.set(n, tw);
  }
  for (let i = 1, j = 0; i < n; i++) { // bit reversal
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  const sgn = inverse ? 1 : -1;
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0, t = 0; k < half; k++, t += step) {
        const wr = tw.cos[t], wi = sgn * tw.sin[t], a = start + k, b = a + half;
        const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
      }
    }
  }
}
const nextPow2 = n => 1 << Math.ceil(Math.log2(Math.max(2, n)));

// ---------------------------------------------------------------- key

const PC_MAJOR = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const PC_MINOR = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];
// Krumhansl-Kessler and Temperley (Kostka-Payne) profiles, each normalised and averaged. The blend is
// less prone than either alone to the dominant/relative confusions typical of loop-based dance music.
const KK_MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MIN = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const TP_MAJ = [0.748, 0.060, 0.488, 0.082, 0.670, 0.460, 0.096, 0.715, 0.104, 0.366, 0.057, 0.400];
const TP_MIN = [0.712, 0.084, 0.474, 0.618, 0.049, 0.460, 0.105, 0.747, 0.404, 0.067, 0.133, 0.330];
const blend = (a, b) => {
  const sa = a.reduce((x, y) => x + y), sb = b.reduce((x, y) => x + y);
  return a.map((v, i) => v / sa + b[i] / sb);
};
const PROFILE_MAJ = blend(KK_MAJ, TP_MAJ), PROFILE_MIN = blend(KK_MIN, TP_MIN);

/** Camelot wheel position for a key. index = pitch class (C=0) + 12 for minor. */
export function keyFromIndex(index) {
  const minor = index >= 12, pc = index % 12;
  const major = minor ? (pc + 3) % 12 : pc;               // relative major shares the Camelot number
  const num = ((major * 7) % 12 + 7) % 12 + 1;             // C major = 8B, each fifth up = +1
  return { camelot: `${num}${minor ? 'A' : 'B'}`, name: `${(minor ? PC_MINOR : PC_MAJOR)[pc]} ${minor ? 'min' : 'maj'}`, index };
}

function pearson(a, b, rot) {
  let ma = 0, mb = 0;
  for (let i = 0; i < 12; i++) { ma += a[i]; mb += b[i]; }
  ma /= 12; mb /= 12;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < 12; i++) {
    const x = a[(i + rot) % 12] - ma, y = b[i] - mb;
    num += x * y; da += x * x; db += y * y;
  }
  return num / Math.sqrt(da * db || 1);
}

/** Chroma (FFT 4096 on ~11 kHz mono, 55-1760 Hz, spectral peaks only) correlated against key profiles. */
function detectKey(ds, sr) {
  const n = KEY_FFT, re = new Float64Array(n), im = new Float64Array(n), win = new Float64Array(n);
  for (let i = 0; i < n; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n);
  // Bin -> (pitch class, weight) map, triangular in log-frequency so near-quartertone bins count little.
  const kMin = Math.ceil(55 * n / sr), kMax = Math.min(n / 2 - 2, Math.floor(1760 * n / sr));
  const binPc = new Int8Array(kMax + 1), binW = new Float32Array(kMax + 1);
  for (let k = kMin; k <= kMax; k++) {
    const f = k * sr / n, midi = 69 + 12 * Math.log2(f / 440), near = Math.round(midi);
    binPc[k] = ((near % 12) + 12) % 12;
    binW[k] = Math.max(0, 1 - 2 * Math.abs(midi - near)) * (f < 110 ? 0.7 : 1);
  }
  const chroma = new Float64Array(12), frame = new Float64Array(12), mag = new Float64Array(kMax + 2);
  let frames = 0;
  for (let off = 0; off + n <= ds.length; off += n >> 1) {
    let energy = 0;
    for (let i = 0; i < n; i++) { const v = ds[off + i]; re[i] = v * win[i]; im[i] = 0; energy += v * v; }
    if (energy / n < 1e-7) continue; // silence
    fft(re, im);
    let mean = 0;
    for (let k = 1; k <= kMax + 1; k++) mag[k] = Math.hypot(re[k], im[k]);
    for (let k = kMin - 1; k <= kMax + 1; k++) mean += mag[k];
    mean /= (kMax - kMin + 3);
    frame.fill(0);
    let fmax = 0;
    // Magnitude of a spectral peak sitting exactly at fractional bin x (0 when no peak is there). Low bins
    // are ~3 Hz apart, so anything looser would let a bass note "explain away" an unrelated chord tone.
    const peakAt = x => {
      let best = 0;
      for (const i of [Math.floor(x), Math.ceil(x)]) {
        if (i > 1 && mag[i] >= mag[i - 1] && mag[i] >= mag[i + 1] && mag[i] > best) best = mag[i];
      }
      return best;
    };
    for (let k = kMin; k <= kMax; k++) {
      let m = mag[k];
      if (!(m > mean && m >= mag[k - 1] && m >= mag[k + 1])) continue;
      // The 3rd partial of a lower note adds a fifth that isn't in the harmony: if a strong peak sits where
      // its fundamental would be, count this one as mostly overtone.
      if (k >= 6 && peakAt(k / 3) > 1.5 * m) m *= 0.25;
      frame[binPc[k]] += m * binW[k];
    }
    for (let i = 0; i < 12; i++) if (frame[i] > fmax) fmax = frame[i];
    if (fmax <= 0) continue;
    for (let i = 0; i < 12; i++) chroma[i] += frame[i] / fmax; // every frame weighs the same
    frames++;
  }
  if (frames < 4) return null;
  let best = -2, bestIdx = 0;
  for (let pc = 0; pc < 12; pc++) {
    const maj = pearson(chroma, PROFILE_MAJ, pc), min = pearson(chroma, PROFILE_MIN, pc);
    if (maj > best) { best = maj; bestIdx = pc; }
    if (min > best) { best = min; bestIdx = pc + 12; }
  }
  return best > 0.2 ? keyFromIndex(bestIdx) : null;
}

// ---------------------------------------------------------------- tempo

/** Linear interpolation into an array at a fractional index. */
const at = (a, x) => { const i = x | 0, f = x - i; return a[i] + (a[i + 1] - a[i]) * f; };

/** Comb-scored autocorrelation of the onset envelope (centre 4 minutes). Returns {bpm, score[]}. */
function coarseTempo(on, R) {
  const N = Math.min(on.length, Math.round(240 * R)), o0 = (on.length - N) >> 1;
  const size = nextPow2(2 * N), re = new Float64Array(size), im = new Float64Array(size);
  let mean = 0;
  for (let i = 0; i < N; i++) mean += on[o0 + i];
  mean /= N;
  for (let i = 0; i < N; i++) re[i] = on[o0 + i] - mean;
  fft(re, im);
  for (let i = 0; i < size; i++) { re[i] = re[i] * re[i] + im[i] * im[i]; im[i] = 0; }
  fft(re, im, true);
  const maxLag = Math.min(N - 2, Math.ceil(16 * 60 * R / 70) + 2), ac = new Float64Array(maxLag + 2);
  const a0 = re[0] / N || 1;
  for (let l = 0; l <= maxLag + 1; l++) ac[l] = re[l] / (N - l) / a0;
  let best = -Infinity, bpm = 0;
  for (let c = 70; c <= 180; c += 0.02) {
    const P = 60 * R / c;
    let s = 0;
    for (let m = 1; m <= 16; m++) { const l = m * P; if (l >= maxLag) break; s += at(ac, l); }
    // Mild log-normal prior around 130 BPM resolves octave ambiguity toward DJ tempos.
    const d = Math.log2(c / 130);
    s *= Math.exp(-0.5 * d * d / 0.8);
    if (s > best) { best = s; bpm = c; }
  }
  return bpm;
}

/** Harmonic DFT magnitude of the onset envelope at a tempo: sharp, precise peak at the true BPM. */
function tempoSalience(on, R, bpm, H = 4) {
  const w = 2 * Math.PI * bpm / 60 / R;
  let total = 0;
  for (let h = 1; h <= H; h++) {
    const cr = Math.cos(h * w), ci = -Math.sin(h * w);
    let pr = 1, pi = 0, zr = 0, zi = 0;
    for (let n = 0; n < on.length; n++) {
      const v = on[n];
      zr += v * pr; zi += v * pi;
      const t = pr * cr - pi * ci; pi = pr * ci + pi * cr; pr = t;
    }
    total += Math.hypot(zr, zi);
  }
  return total;
}

/**
 * The comb can't tell a tempo from related metrical levels (x1/2, x2/3, x3/2 ...) when off-beats are strong.
 * Pick among them by beat contrast: how much stronger the beat strength is on the best-phase grid than on average
 * (central 60 s, so a coarse tempo doesn't drift). Faster wins near-ties via the same prior.
 */
function chooseMetricalLevel(strength, R, c0) {
  const N = Math.min(strength.length, Math.round(60 * R)), o0 = (strength.length - N) >> 1;
  const sm = strength.subarray(o0, o0 + N);
  let mean = 0;
  for (let i = 0; i < N; i++) mean += sm[i];
  mean = mean / N || 1;
  let best = c0, bestS = -1;
  for (const r of [0.5, 2 / 3, 0.75, 1, 4 / 3, 1.5, 2]) {
    const c = c0 * r;
    if (c < 70 || c > 185) continue;
    const P = 60 * R / c;
    let top = 0;
    for (let p = 0; p < P; p += 0.5) {
      let s = 0, k = 0;
      for (let t = p; t < N - 2; t += P, k++) s += at(sm, t);
      if (k && s / k > top) top = s / k;
    }
    const d = Math.log2(c / 130);
    const score = (top / mean) * Math.exp(-0.5 * d * d / 0.8);
    if (score > bestS) { bestS = score; best = c; }
  }
  return best;
}

function refineTempo(on, R, bpm) {
  let best = bpm, bestS = -1;
  const scan = (centre, span, step) => {
    for (let c = centre - span; c <= centre + span + 1e-9; c += step) {
      const s = tempoSalience(on, R, c);
      if (s > bestS) { bestS = s; best = c; }
    }
  };
  scan(bpm, 0.3, 0.01);
  scan(best, 0.012, 0.001);
  return { bpm: best, salience: bestS };
}

// ---------------------------------------------------------------- main

/**
 * Analyse a mono signal. `pause` (optional) is awaited between blocks so the main-thread fallback
 * stays responsive.
 */
export async function analyzeSignal(mono, sampleRate, opts = {}) {
  const sr = sampleRate, n = mono.length, pause = opts.pause;
  const duration = n / sr;
  // --- one pass over the samples: band envelopes, onset energies, loudness blocks, decimation for key
  const lpLo = [new Biquad('lp', 200, sr), new Biquad('lp', 200, sr)];
  const hpHi = [new Biquad('hp', 2500, sr), new Biquad('hp', 2500, sr)];
  const midHp = new Biquad('hp', 200, sr), midLp = new Biquad('lp', 2500, sr);
  const kHp = new Biquad('hp', 38.14, sr, 0.5003), kShelf = new Biquad('shelf', 1681.97, sr, 0.7072, 4.0);
  // Loudness sums channel powers: L^2 + R^2 = 2(M^2 + S^2), so with the side signal (L-R)/2 a stereo track
  // measures right even when it is wide. Without it (mono source) the mid signal is the only channel.
  const side = opts.side || null, sHp = new Biquad('hp', 38.14, sr, 0.5003), sShelf = new Biquad('shelf', 1681.97, sr, 0.7072, 4.0);
  const S = side ? new Float32Array(CHUNK) : null;
  const dsFactor = Math.max(1, Math.round(sr / KEY_RATE)), dsRate = sr / dsFactor;
  const dsLp = [new Biquad('lp', dsRate * 0.42, sr), new Biquad('lp', dsRate * 0.42, sr)];

  const waveFrames = Math.max(1, Math.ceil(duration * WAVE_RATE));
  const wPeak = new Float32Array(waveFrames), wLow = new Float32Array(waveFrames),
    wMid = new Float32Array(waveFrames), wHigh = new Float32Array(waveFrames);
  const onFrames = Math.ceil(n / ONSET_HOP) + 1;
  const eLo = new Float32Array(onFrames), eMid = new Float32Array(onFrames), eHi = new Float32Array(onFrames);
  const blockLen = Math.round(sr * 0.1), blocks = new Float32Array(Math.ceil(n / blockLen) + 1);
  const ds = new Float32Array(Math.ceil(n / dsFactor) + 1);

  const A = new Float32Array(CHUNK), B = new Float32Array(CHUNK), Lo = new Float32Array(CHUNK),
    Mi = new Float32Array(CHUNK), Hi = new Float32Array(CHUNK), K = new Float32Array(CHUNK);
  let wf = 0, wEnd = Math.round(sr / WAVE_RATE), dsN = 0;
  for (let start = 0, chunkNo = 0; start < n; start += CHUNK, chunkNo++) {
    const len = Math.min(CHUNK, n - start), x = mono.subarray(start, start + len);
    lpLo[0].run(x, A, len); lpLo[1].run(A, Lo, len);
    hpHi[0].run(x, A, len); hpHi[1].run(A, Hi, len);
    midHp.run(x, A, len); midLp.run(A, Mi, len);
    kHp.run(x, A, len); kShelf.run(A, K, len);
    if (side) { sHp.run(side.subarray(start, start + len), A, len); sShelf.run(A, S, len); }
    dsLp[0].run(x, A, len); dsLp[1].run(A, B, len);
    let pk = wPeak[wf], lo = wLow[wf], mi = wMid[wf], hi = wHigh[wf];
    for (let i = 0; i < len; i++) {
      const g = start + i;
      if (g >= wEnd) {
        wPeak[wf] = pk; wLow[wf] = lo; wMid[wf] = mi; wHigh[wf] = hi;
        if (wf < waveFrames - 1) wf++;
        wEnd = Math.round((wf + 1) * sr / WAVE_RATE);
        pk = lo = mi = hi = 0;
      }
      const v = x[i], l = Lo[i], m = Mi[i], hh = Hi[i];
      const av = v < 0 ? -v : v, al = l < 0 ? -l : l, am = m < 0 ? -m : m, ah = hh < 0 ? -hh : hh;
      if (av > pk) pk = av; if (al > lo) lo = al; if (am > mi) mi = am; if (ah > hi) hi = ah;
      const f = g >> 7; // ONSET_HOP = 128
      eLo[f] += l * l; eMid[f] += m * m; eHi[f] += hh * hh;
      blocks[(g / blockLen) | 0] += side ? 2 * (K[i] * K[i] + S[i] * S[i]) : K[i] * K[i];
      if (g % dsFactor === 0) ds[dsN++] = B[i];
    }
    wPeak[wf] = pk; wLow[wf] = lo; wMid[wf] = mi; wHigh[wf] = hi;
    if (pause && chunkNo % 24 === 23) await pause();
  }

  // --- loudness: K-weighted, 400 ms blocks (from 100 ms sub-blocks), absolute + relative gating
  const nb = Math.floor(n / blockLen), pow400 = [];
  for (let i = 0; i + 3 < nb; i++) pow400.push((blocks[i] + blocks[i + 1] + blocks[i + 2] + blocks[i + 3]) / (4 * blockLen));
  const lufs = p => -0.691 + 10 * Math.log10(p + 1e-20);
  let gated = pow400.filter(p => lufs(p) > -70);
  let loudnessDb = -70;
  if (gated.length) {
    const rel = lufs(gated.reduce((a, b) => a + b, 0) / gated.length) - 10;
    gated = gated.filter(p => lufs(p) > rel);
    if (gated.length) loudnessDb = lufs(gated.reduce((a, b) => a + b, 0) / gated.length);
  }
  const gainDb = Math.max(-12, Math.min(12, LOUDNESS_TARGET - loudnessDb));
  if (pause) await pause();

  // --- key
  const key = detectKey(ds.subarray(0, dsN), dsRate);
  if (pause) await pause();

  // --- onset envelope: log-compressed band energies, half-wave rectified flux, low band weighted most
  const R = sr / ONSET_HOP, F = Math.min(onFrames - 1, Math.ceil(n / ONSET_HOP));
  const on = new Float32Array(F);
  const bands = [[eLo, 1.0], [eMid, 0.6], [eHi, 0.45]];
  for (const [e, weight] of bands) {
    let mean = 0;
    for (let i = 0; i < F; i++) mean += e[i];
    mean = mean / F || 1e-12;
    const flux = new Float32Array(F);
    let prev = 0, fsum = 0;
    for (let i = 0; i < F; i++) {
      const c = Math.log1p(e[i] / (mean * 0.05));
      const d = c - prev; prev = c;
      if (d > 0) { flux[i] = d; fsum += d; }
    }
    const norm = weight / (fsum / F || 1);
    for (let i = 0; i < F; i++) on[i] += flux[i] * norm;
  }

  let bpm = 0, beatOffset = 0, bpmConfidence = 0;
  const peakMax = wPeak.reduce((a, b) => (b > a ? b : a), 0);
  if (F > R * 4 && peakMax > 1e-4) {
    // Beat-strength envelope: linear (not log) full-band energy flux makes the kick dominate, so off-beat
    // bass lines and hats can't pass for the beat; a little log flux keeps kick-less music workable.
    let sum = 0;
    for (let i = 0; i < F; i++) sum += on[i];
    const sm = new Float32Array(F), lin = new Float32Array(F);
    let linSum = 0;
    for (let i = 1; i < F; i++) {
      const d = (eLo[i] + eMid[i] + eHi[i]) - (eLo[i - 1] + eMid[i - 1] + eHi[i - 1]);
      if (d > 0) { lin[i] = d; linSum += d; }
    }
    const kl = F / (linSum || 1), ko = 0.25 / (sum / F || 1);
    for (let i = 1; i < F - 1; i++) {
      sm[i] = 0.25 * (lin[i - 1] * kl + on[i - 1] * ko) + 0.5 * (lin[i] * kl + on[i] * ko) + 0.25 * (lin[i + 1] * kl + on[i + 1] * ko);
    }

    let coarse = chooseMetricalLevel(sm, R, coarseTempo(on, R));
    if (pause) await pause();
    // Tag/producer BPM resolves octave errors (e.g. 87 vs 174) but never overrides the measurement.
    const hint = +opts.hintBpm;
    if (hint > 40 && hint < 250) {
      let bestR = 1, bestErr = Infinity;
      for (const r of [0.5, 2 / 3, 0.75, 1, 4 / 3, 1.5, 2]) {
        const err = Math.abs(coarse * r / hint - 1);
        if (err < bestErr) { bestErr = err; bestR = r; }
      }
      if (bestErr < 0.03) coarse *= bestR;
    }
    while (coarse < 85) coarse *= 2;
    while (coarse > 175) coarse /= 2;
    const zm = new Float32Array(F), mean = sum / F;
    for (let i = 0; i < F; i++) zm[i] = on[i] - mean;
    const fine = refineTempo(zm, R, coarse);
    bpm = fine.bpm;
    bpmConfidence = Math.max(0, Math.min(1, fine.salience / (4 * sum) / 0.15));
    const r = Math.round(bpm);
    bpm = Math.abs(bpm - r) < 0.05 ? r : Math.round(bpm * 100) / 100;
    if (pause) await pause();

    // --- beat phase: the offset maximising beat strength along the grid
    const P = 60 * R / bpm;
    let bestP = 0, bestS = -1;
    for (let p = 0; p < P; p += 0.25) {
      let s = 0;
      for (let t = p; t < F - 2; t += P) s += at(sm, t);
      if (s > bestS) { bestS = s; bestP = p; }
    }
    // Energy flux finds the right beat but peaks while a long kick (or a sidechained bass) is still building
    // up. Pull the grid onto the attack itself: the strongest log-flux alignment up to 150 ms (at most
    // 0.35 beat, so never the previous off-beat) earlier.
    const early = Math.round(Math.min(0.15 * R, 0.35 * P)), late = Math.round(0.01 * R);
    let attackP = bestP, attackS = -1;
    for (let p = bestP - early; p <= bestP + late; p += 0.25) {
      let s = 0;
      for (let t = ((p % P) + P) % P; t < F - 2; t += P) s += at(on, t);
      if (s > attackS * 1.02) { attackS = s; attackP = p; } // ties go to the earlier candidate
    }
    const beat = 60 / bpm, t0 = attackP * ONSET_HOP / sr;

    // --- downbeat: which of the 4 beat phases carries the most low-band energy (+ the first audible beat)
    let firstAudible = 0;
    for (let i = 0; i < waveFrames; i++) if (wPeak[i] > peakMax * 0.03) { firstAudible = i / WAVE_RATE; break; }
    const kFirst = Math.round((firstAudible - t0) / beat);
    const score = [0, 0, 0, 0], win = Math.round(0.08 * R);
    for (let k = 0; ; k++) {
      const f = Math.round((t0 + k * beat) * R);
      if (f + win >= F) break;
      let s = 0;
      for (let j = Math.max(0, f - 2); j < f + win; j++) s += eLo[j];
      score[k % 4] += s;
    }
    const fa = ((kFirst % 4) + 4) % 4;
    if (Math.abs(firstAudible - (t0 + kFirst * beat)) < 0.15 * beat) score[fa] *= 1.2;
    const down = score.indexOf(Math.max(...score));
    // First downbeat at or after the start of the music (so auto-cue lands on bar 1).
    const bar = 4 * beat;
    let d = t0 + down * beat;
    d -= Math.floor((d - (firstAudible - 0.25 * beat)) / bar) * bar;
    if (d < 0 && d > -0.03) d = 0; // a downbeat right at the start (decoder padding can put it a hair early)
    while (d < 0) d += bar;
    beatOffset = Math.round(d * 10000) / 10000;
  }

  // --- waveform envelopes -> Uint8 (sqrt for visual punch). Bands share a floor so quiet bands stay quiet.
  const toU8 = (arr, ref) => {
    const out = new Uint8Array(arr.length), k = 1 / (ref || 1);
    for (let i = 0; i < arr.length; i++) out[i] = Math.min(255, Math.round(Math.sqrt(arr[i] * k) * 255));
    return out;
  };
  const maxOf = a => a.reduce((m, v) => (v > m ? v : m), 0);
  const ref = b => Math.max(maxOf(b), peakMax * 0.25);
  const wave = { rate: WAVE_RATE, peak: toU8(wPeak, peakMax), low: toU8(wLow, ref(wLow)), mid: toU8(wMid, ref(wMid)), high: toU8(wHigh, ref(wHigh)) };

  return {
    version: 1, duration, sampleRate: sr, bpm, beatOffset, bpmConfidence: Math.round(bpmConfidence * 100) / 100,
    key, loudnessDb: Math.round(loudnessDb * 10) / 10, gainDb: Math.round(gainDb * 10) / 10, wave,
  };
}

// ---------------------------------------------------------------- worker entry

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = async ({ data }) => {
    const { id, mono, side, sampleRate, hintBpm } = data;
    try {
      const analysis = await analyzeSignal(mono, sampleRate, { side, hintBpm });
      const w = analysis.wave;
      self.postMessage({ id, ok: true, analysis }, [w.peak.buffer, w.low.buffer, w.mid.buffer, w.high.buffer]);
    } catch (e) {
      self.postMessage({ id, ok: false, error: String(e && e.message || e) });
    }
  };
}
