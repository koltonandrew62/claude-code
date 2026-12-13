/* DJ Booth — analysis.js (SCREEN module, SPEC §4.2)
 * Track analysis: tempo + beat grid (first downbeat), musical key (Camelot), loudness for auto gain, and the
 * 3-band waveform (150 points per second) that the screen draws.
 *
 *   DJ.analysis.analyze(audioBuffer, {onProgress, id}) → Promise<{ bpm, firstBeat, key, keyName, gainDb, waveform, … }>
 *   DJ.analysis.waveformOf(audioBuffer)               → Waveform (synchronous, main thread)
 *   DJ.analysis.waveformAsync(audioBuffer)            → Promise<Waveform> (worker; extra)
 *
 * Pipeline: the main thread downmixes to mono and decimates to ~22 kHz (in time slices) while taking the
 * full-rate peaks; the rest runs in a blob Worker (falls back to time-sliced main-thread work when workers are
 * unavailable). The DSP core below is self-contained: it is serialised into the worker with toString().
 */
(function () {
  'use strict';
  const DJ = (window.DJ = window.DJ || {});

  /* ======================================================================================== *
   * DSP core — shared by the worker and the main-thread fallback. No outside references.
   * Long loops are generators that yield a progress number (0..1) now and then, so the
   * main-thread driver can slice the work; the worker simply runs them to the end.
   * ======================================================================================== */
  function makeCore() {
    'use strict';
    const WF_RATE = 150;              // waveform points per second (SPEC §6)
    const TARGET_LOUDNESS = -9;       // LUFS-ish reference the auto gain aims for
    const YIELD_MASK = 0x3ffff;       // yield about every 262k inner iterations

    /* ---------- filters (RBJ cookbook biquads, transposed direct form II inlined in the loops) ---------- */
    function biquad(type, f0, Q, sr, gainDb) {
      const w = (2 * Math.PI * Math.min(f0, sr * 0.45)) / sr, cw = Math.cos(w), sw = Math.sin(w), al = sw / (2 * Q);
      let b0, b1, b2, a0, a1, a2;
      if (type === 'lp') { b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; }
      else if (type === 'hp') { b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; }
      else { // high shelf
        const A = Math.pow(10, gainDb / 40), sq = 2 * Math.sqrt(A) * al;
        b0 = A * (A + 1 + (A - 1) * cw + sq); b1 = -2 * A * (A - 1 + (A + 1) * cw); b2 = A * (A + 1 + (A - 1) * cw - sq);
        a0 = A + 1 - (A - 1) * cw + sq; a1 = 2 * (A - 1 - (A + 1) * cw); a2 = A + 1 - (A - 1) * cw - sq;
      }
      return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
    }

    /* ---------- main band pass over the decimated mono signal ----------
     * One loop does: 3-band split for the waveform (low <200, mid 200–2500, high >2500 Hz), per-hop band
     * energies for onset detection, K-weighted 400 ms block energies for loudness and the ~11 kHz signal
     * for the chromagram. opts: {wf, onset, loud, key} booleans. */
    function* bandPass(mono, R, W, opts) {
      const N = mono.length;
      const cLo = biquad('lp', 200, Math.SQRT1_2, R), cHi = biquad('hp', 2500, Math.SQRT1_2, R);
      const cM1 = biquad('lp', 2500, Math.SQRT1_2, R), cM2 = biquad('hp', 200, Math.SQRT1_2, R);
      const cK1 = biquad('shelf', 1681.97, 0.7072, R, 4), cK2 = biquad('hp', 38.13, 0.5003, R);
      const lo0 = cLo[0], lo1 = cLo[1], lo2 = cLo[2], lo3 = cLo[3], lo4 = cLo[4];
      const hi0 = cHi[0], hi1 = cHi[1], hi2 = cHi[2], hi3 = cHi[3], hi4 = cHi[4];
      const m10 = cM1[0], m11 = cM1[1], m12 = cM1[2], m13 = cM1[3], m14 = cM1[4];
      const m20 = cM2[0], m21 = cM2[1], m22 = cM2[2], m23 = cM2[3], m24 = cM2[4];
      const k10 = cK1[0], k11 = cK1[1], k12 = cK1[2], k13 = cK1[3], k14 = cK1[4];
      const k20 = cK2[0], k21 = cK2[1], k22 = cK2[2], k23 = cK2[3], k24 = cK2[4];
      let zl1 = 0, zl2 = 0, zh1 = 0, zh2 = 0, za1 = 0, za2 = 0, zb1 = 0, zb2 = 0, zk1 = 0, zk2 = 0, zj1 = 0, zj2 = 0;

      const wantWf = !!opts.wf, wantOn = !!opts.onset, wantLoud = !!opts.loud, wantKey = !!opts.key;
      const wLo = wantWf ? new Float32Array(W) : null, wMid = wantWf ? new Float32Array(W) : null, wHi = wantWf ? new Float32Array(W) : null;
      const hop = Math.max(32, Math.round(R * 0.0029));
      const H = Math.ceil(N / hop);
      const eLo = wantOn ? new Float32Array(H) : null, eMid = wantOn ? new Float32Array(H) : null, eHi = wantOn ? new Float32Array(H) : null;
      const blockLen = Math.round(R * 0.4);
      const blocks = wantLoud ? new Float64Array(Math.ceil(N / blockLen)) : null;
      const keySig = wantKey ? new Float32Array(N >> 1) : null;

      let wi = 0, wEnd = W > 0 ? Math.floor(R / WF_RATE) : N, wCount = 0, sLo = 0, sMid = 0, sHi = 0;
      let hi = 0, hCount = 0, hLo = 0, hMid = 0, hHi = 0;
      let bi = 0, bCount = 0, bSum = 0;
      let kPrev = 0;

      for (let n = 0; n < N; n++) {
        const x = mono[n];
        // low band
        const yl = lo0 * x + zl1; zl1 = lo1 * x - lo3 * yl + zl2; zl2 = lo2 * x - lo4 * yl;
        // high band
        const yh = hi0 * x + zh1; zh1 = hi1 * x - hi3 * yh + zh2; zh2 = hi2 * x - hi4 * yh;
        // mid band = HP200(LP2500(x)); LP2500 also feeds the chromagram
        const ya = m10 * x + za1; za1 = m11 * x - m13 * ya + za2; za2 = m12 * x - m14 * ya;
        const ym = m20 * ya + zb1; zb1 = m21 * ya - m23 * ym + zb2; zb2 = m22 * ya - m24 * ym;
        const ql = yl * yl, qm = ym * ym, qh = yh * yh;
        if (wantWf) {
          sLo += ql; sMid += qm; sHi += qh; wCount++;
          if (n + 1 >= wEnd) {
            if (wi < W) {
              const inv = 1 / wCount;
              wLo[wi] = Math.sqrt(sLo * inv); wMid[wi] = Math.sqrt(sMid * inv); wHi[wi] = Math.sqrt(sHi * inv);
            }
            wi++; sLo = sMid = sHi = 0; wCount = 0;
            wEnd = Math.floor(((wi + 1) * R) / WF_RATE);
          }
        }
        if (wantOn) {
          hLo += ql; hMid += qm; hHi += qh;
          if (++hCount === hop) { eLo[hi] = hLo / hop; eMid[hi] = hMid / hop; eHi[hi] = hHi / hop; hi++; hLo = hMid = hHi = 0; hCount = 0; }
        }
        if (wantLoud) {
          const yk = k10 * x + zk1; zk1 = k11 * x - k13 * yk + zk2; zk2 = k12 * x - k14 * yk;
          const yj = k20 * yk + zj1; zj1 = k21 * yk - k23 * yj + zj2; zj2 = k22 * yk - k24 * yj;
          bSum += yj * yj;
          if (++bCount === blockLen) { blocks[bi++] = bSum / blockLen; bSum = 0; bCount = 0; }
        }
        if (wantKey) { if (n & 1) keySig[n >> 1] = (ya + kPrev) * 0.5; else kPrev = ya; }
        if ((n & YIELD_MASK) === 0) yield n / N;
      }
      if (wantWf && wCount && wi < W) { const inv = 1 / wCount; wLo[wi] = Math.sqrt(sLo * inv); wMid[wi] = Math.sqrt(sMid * inv); wHi[wi] = Math.sqrt(sHi * inv); wi++; }
      if (wantWf) for (let i = Math.max(1, wi); i < W; i++) { wLo[i] = wLo[i - 1] * 0.5; wMid[i] = wMid[i - 1] * 0.5; wHi[i] = wHi[i - 1] * 0.5; }
      if (wantOn && hCount && hi < H) { eLo[hi] = hLo / hCount; eMid[hi] = hMid / hCount; eHi[hi] = hHi / hCount; }
      if (wantLoud && bCount > blockLen * 0.5) blocks[bi++] = bSum / bCount;
      return { wLo, wMid, wHi, eLo, eMid, eHi, hop, fr: R / hop, blocks: blocks ? blocks.subarray(0, bi) : null, keySig, keyRate: R / 2 };
    }

    /** Pack float arrays into the SPEC Waveform: linear amplitude × 255; band RMS × √2 (a full-scale sine = 255). */
    function packWaveform(peaks, bands, W) {
      const q = (v) => { v *= 255; return v >= 255 ? 255 : v <= 0 ? 0 : (v + 0.5) | 0; };
      const peak = new Uint8Array(W), low = new Uint8Array(W), mid = new Uint8Array(W), high = new Uint8Array(W);
      const s = Math.SQRT2;
      for (let i = 0; i < W; i++) {
        peak[i] = q(peaks[i]);
        low[i] = q(bands.wLo[i] * s); mid[i] = q(bands.wMid[i] * s); high[i] = q(bands.wHi[i] * s);
      }
      return { rate: WF_RATE, length: W, peak, low, mid, high };
    }

    /* ---------- onset strength ---------- */
    /** Log-compressed band energy flux (half-wave rectified). Energy over a 2-hop window, floor at 1% of the band mean. */
    function bandFlux(e) {
      const H = e.length, out = new Float32Array(H);
      let mean = 0;
      for (let i = 0; i < H; i++) mean += e[i];
      mean /= Math.max(1, H);
      const eps = mean * 0.01 + 1e-12;
      let prev = Math.log(eps);                       // silence before the start: an onset at frame 0 counts
      for (let i = 0; i < H; i++) {
        const c = Math.log(eps + e[i] + (i ? e[i - 1] : 0));
        const d = c - prev;
        out[i] = d > 0 ? d : 0;
        prev = c;
      }
      return out;
    }
    function gaussBlur(x, sigma) {
      if (sigma <= 0.3) return x;
      const r = Math.ceil(sigma * 3), k = new Float32Array(2 * r + 1);
      let s = 0;
      for (let i = -r; i <= r; i++) { k[i + r] = Math.exp((-0.5 * i * i) / (sigma * sigma)); s += k[i + r]; }
      for (let i = 0; i < k.length; i++) k[i] /= s;
      const N = x.length, y = new Float32Array(N);
      for (let n = 0; n < N; n++) {
        const v = x[n];
        if (!v) continue;
        const a = Math.max(0, n - r), b = Math.min(N - 1, n + r);
        for (let m = a; m <= b; m++) y[m] += v * k[m - n + r];
      }
      return y;
    }
    /** Remove slow level changes: subtract a moving mean (±half window) and half-wave rectify. */
    function detrend(x, half) {
      const N = x.length, y = new Float32Array(N);
      let s = 0, a = 0, b = -1;
      for (let n = 0; n < N; n++) {
        const lo = Math.max(0, n - half), hi = Math.min(N - 1, n + half);
        while (b < hi) s += x[++b];
        while (a < lo) s -= x[a++];
        const v = x[n] - s / (b - a + 1);
        y[n] = v > 0 ? v : 0;
      }
      return y;
    }

    /* ---------- tempo ---------- */
    function* autocorr(x, tMin, tMax) {
      const N = x.length;
      let mean = 0;
      for (let i = 0; i < N; i++) mean += x[i];
      mean /= N;
      const z = new Float32Array(N);
      let e0 = 0;
      for (let i = 0; i < N; i++) { z[i] = x[i] - mean; e0 += z[i] * z[i]; }
      e0 /= N;
      const r = new Float32Array(tMax + 2);
      for (let t = tMin; t <= tMax + 1; t++) {
        let s = 0;
        const L = N - t;
        for (let i = 0; i < L; i++) s += z[i] * z[i + t];
        r[t] = L > 0 && e0 > 0 ? s / L / e0 : 0;
        if ((t & 15) === 0) yield (t - tMin) / (tMax - tMin + 1);
      }
      return r;
    }
    const interp = (a, x) => { const i = Math.floor(x), f = x - i; return i < 0 || i + 1 >= a.length ? 0 : a[i] * (1 - f) + a[i + 1] * f; };
    /** Parabolic peak offset (−0.5..0.5) from three samples. */
    const parab = (a, b, c) => { const d = a - 2 * b + c; return d < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / d)) : 0; };
    /** Dance-music tempo prior: log-normal around 128 BPM (σ ≈ 0.55 octave), gentle preference for 85..180. */
    const prior = (bpm) => { const o = Math.log2(bpm / 128) / 0.55; return Math.exp(-0.5 * o * o) * (bpm >= 85 && bpm <= 180 ? 1 : 0.7); };

    /** Phase histogram ("comb fold"): onset strength folded modulo period P (frames) into K bins. */
    function fold(env, start, end, P, K, offset) {
      const h = new Float64Array(K);
      const step = K / P;
      let ph = (((start - (offset || 0)) % P) + P) % P * step;
      for (let n = start; n < end; n++) {
        const v = env[n];
        if (v) { const i = ph | 0, f = ph - i; h[i] += v * (1 - f); h[i + 1 === K ? 0 : i + 1] += v * f; }
        ph += step;
        if (ph >= K) ph -= K;
      }
      return h;
    }
    function histPeak(h) {
      const K = h.length;
      let best = -1, bi = 0;
      const s = new Float64Array(K);
      for (let i = 0; i < K; i++) s[i] = 0.25 * h[(i - 1 + K) % K] + 0.5 * h[i] + 0.25 * h[(i + 1) % K];
      for (let i = 0; i < K; i++) if (s[i] > best) { best = s[i]; bi = i; }
      const off = parab(s[(bi - 1 + K) % K], s[bi], s[(bi + 1) % K]);
      return { value: best, pos: bi + off, smooth: s };
    }
    /** Scan relative period offsets d ∈ [d0-range, d0+range] (step) with fold() and return the best period. */
    function scanPeriod(env, start, end, P0, center, range, step, K) {
      let best = -1, bestD = center;
      const vals = [];
      for (let d = center - range; d <= center + range + 1e-12; d += step) {
        const v = histPeak(fold(env, start, end, P0 * (1 + d), K)).value;
        vals.push([d, v]);
        if (v > best) { best = v; bestD = d; }
      }
      // parabolic refinement on the scan grid
      const i = vals.findIndex((p) => p[0] === bestD);
      if (i > 0 && i < vals.length - 1) bestD += parab(vals[i - 1][1], vals[i][1], vals[i + 1][1]) * step;
      return { d: bestD, score: best };
    }
    /** Window [start,end) of `len` frames with the most onset energy (the main groove / drop). */
    function busiest(env, len) {
      const N = env.length;
      if (len >= N) return [0, N];
      const stepF = Math.max(1, Math.floor(len / 8));
      let s = 0;
      for (let i = 0; i < len; i++) s += env[i];
      let best = s, bs = 0;
      for (let a = 0; a + len < N; a++) {
        s += env[a + len] - env[a];
        if ((a + 1) % stepF === 0 && s > best) { best = s; bs = a + 1; }
      }
      return [bs, bs + len];
    }
    /** Share of onset mass on the beat + half-beat grid of period P (best phase). Separates 3:2 tempo confusions. */
    function gridFit(env, P, tol) {
      const K = Math.max(12, Math.round(P)), h = fold(env, 0, env.length, P, K);
      let tot = 0;
      for (let i = 0; i < K; i++) tot += h[i];
      if (tot <= 0) return 0;
      const tb = Math.max(1, Math.round(tol * K / P));
      const win = (c) => { let s = 0; for (let d = -tb; d <= tb; d++) s += h[(((c + d) % K) + K) % K]; return s; };
      let best = 0;
      for (let i = 0; i < K; i++) { const m = win(i) + win(i + Math.round(K / 2)); if (m > best) best = m; }
      return best / tot;
    }
    const maxNear = (x, c, r) => { let m = 0; const a = Math.max(0, Math.round(c) - r), b = Math.min(x.length - 1, Math.round(c) + r); for (let i = a; i <= b; i++) if (x[i] > m) m = x[i]; return m; };

    function* tempo(bands, duration) {
      const fr = bands.fr, H = bands.eLo.length;
      const fLo = bandFlux(bands.eLo), fMid = bandFlux(bands.eMid), fHi = bandFlux(bands.eHi);
      const all = new Float32Array(H), beat = new Float32Array(H), mh = new Float32Array(H);
      for (let i = 0; i < H; i++) {
        all[i] = fLo[i] + fMid[i] + fHi[i];
        beat[i] = fLo[i] + 0.8 * fMid[i] + 0.4 * fHi[i];
        mh[i] = fMid[i] + fHi[i];
      }
      yield 0.05;
      const none = { bpm: null, firstBeat: 0, confidence: 0, cueHint: 0 };
      if (duration < 3 || H < fr * 3) return none;

      /* 1. coarse tempo: autocorrelation of the detrended onset envelope, weighted by the prior */
      const od = detrend(all, Math.round(fr * 0.5));
      const tMin = Math.floor((fr * 60) / 205), tMax = Math.min(H - 2, Math.ceil((fr * 60) / 58));
      if (tMax <= tMin + 4) return none;
      const acG = autocorr(od, tMin, tMax);
      let st = acG.next();
      while (!st.done) { yield 0.05 + 0.35 * st.value; st = acG.next(); }
      const r = st.value;
      let bestB = 0, bestS = -Infinity;
      for (let b = 60; b <= 200.0001; b += 0.05) {
        const L = (fr * 60) / b;
        // max of the interpolated ACF within ±0.5 frame: frame quantisation must not hide a peak
        const v = Math.max(interp(r, L - 0.5), interp(r, L), interp(r, L + 0.5));
        const s = v * prior(b);
        if (s > bestS) { bestS = s; bestB = b; }
      }
      // sub-frame peak lag
      const lagAt = (b) => {
        const L = (fr * 60) / b;
        let ti = Math.round(L);
        for (let t = Math.max(tMin + 1, Math.round(L) - 2); t <= Math.min(tMax, Math.round(L) + 2); t++) if (r[t] > r[ti]) ti = t;
        ti = Math.max(tMin + 1, Math.min(tMax, ti));
        return ti + parab(r[ti - 1], r[ti], r[ti + 1]);
      };
      const strength = (b) => { const L = (fr * 60) / b; return Math.max(interp(r, L - 0.5), interp(r, L), interp(r, L + 0.5)); };
      const confidence = Math.max(0, Math.min(1, strength(bestB) * 2));
      if (strength(bestB) < 0.02) return Object.assign(none, { confidence });
      let b0 = (fr * 60) / lagAt(bestB);
      yield 0.45;

      /* 2. metrical decisions for dance music. Each candidate is first refined on the busiest 45 s (a fold at an
       *    unrefined period smears over a long excerpt), then judged there:
       *    a) 3:2 confusions (e.g. 116 for a 174 drum & bass groove): share of onsets on the beat/half-beat grid;
       *    b) half/double: < 85 → double (70 → 140); 85..100 → double when snares/hats sit between the beats. */
      const env6 = gaussBlur(beat, 6), envG = gaussBlur(beat, 2);
      yield 0.5;
      const w1 = busiest(beat, Math.round(fr * 45));
      const tolF = Math.max(2, Math.round(fr * 0.012));
      const refine1 = (b) => { const P = (fr * 60) / b; const r1 = scanPeriod(env6, w1[0], w1[1], P, 0, 0.008, 0.0004, Math.max(12, Math.round(P / 2))); return P * (1 + r1.d); };
      const fitOn = (env, P) => gridFit(env.subarray(w1[0], w1[1]), P, tolF);
      let Pc = refine1(b0);
      {
        const base = fitOn(envG, Pc);
        let bestP = Pc, bestV = base * Math.pow(prior(b0), 0.25);
        for (const b of [b0 * 1.5, b0 / 1.5]) {
          if (b < 60 || b > 205) continue;
          const P = refine1(b), g = fitOn(envG, P);
          const v = g * Math.pow(prior((fr * 60) / P), 0.25);
          if (g > base * 1.15 && v > bestV) { bestV = v; bestP = P; }
        }
        Pc = bestP;
      }
      yield 0.6;
      let bc = (fr * 60) / Pc;
      if (bc < 85 && bc * 2 <= 205) Pc = refine1(bc * 2);                       // 70 → 140, 64 → 128
      else if (bc >= 85 && bc < 100 && bc * 2 <= 205) {
        // 87 vs 174: double when snares/hats sit between the beats (the half-time feel of a fast track)
        const K = Math.max(12, Math.round(Pc));
        const ph = histPeak(fold(beat, w1[0], w1[1], Pc, K, w1[0])).pos;
        const hm = histPeak(fold(mh, w1[0], w1[1], Pc, K, w1[0])).smooth;
        const at = (bin) => { const i = ((Math.round(bin) % K) + K) % K; return Math.max(hm[(i - 1 + K) % K], hm[i], hm[(i + 1) % K]); };
        const ratio = at(ph + K / 2) / Math.max(1e-9, at(ph));
        if (ratio >= 0.7) Pc = refine1(bc * 2);
      } else if (bc > 185) {
        const alt = [bc / 2, (bc * 2) / 3].filter((b) => b >= 60);
        let bb = bc, bs = strength(bc) * prior(bc) * 0.6;
        for (const b of alt) { const v = strength(b) * prior(b); if (v > bs) { bs = v; bb = b; } }
        if (bb !== bc) Pc = refine1(bb);
      }
      yield 0.65;

      /* 3. precise tempo: hierarchical comb-fold scan (whole-grid alignment is extremely tempo sensitive) */
      const P0 = Pc;
      const env3 = gaussBlur(beat, 3), env1 = gaussBlur(beat, 1);
      yield 0.7;
      const c1 = (w1[0] + w1[1]) / 2;
      const len2 = Math.round(fr * 150);
      const w2 = [0, H];
      if (len2 < H) { w2[0] = Math.max(0, Math.min(H - len2, Math.round(c1 - len2 / 2))); w2[1] = w2[0] + len2; }
      const s1 = { d: 0 };
      const s2 = scanPeriod(env3, w2[0], w2[1], P0, s1.d, 0.0012, 0.0001, Math.max(12, Math.round(P0)));
      yield 0.8;
      const s3 = scanPeriod(env1, 0, H, P0, s2.d, 0.00015, 0.00001, Math.max(12, Math.round(P0)));
      yield 0.9;
      let bpm = (fr * 60) / (P0 * (1 + s3.d));
      // round to 0.01; snap to an integer when within 0.03 and the integer grid fits about as well
      bpm = Math.round(bpm * 100) / 100;
      const Kf = Math.max(12, Math.round(P0));
      const scoreAt = (b) => histPeak(fold(env1, 0, H, (fr * 60) / b, Kf)).value;
      const ib = Math.round(bpm);
      if (Math.abs(bpm - ib) <= 0.03 + 1e-9 && ib !== bpm) { if (scoreAt(ib) >= 0.92 * scoreAt(bpm)) bpm = ib; }

      /* 4. phase: best fold bin of the beat envelope at the final period */
      const P = (fr * 60) / bpm, K = Math.max(12, Math.round(P));
      const hp = histPeak(fold(env1, 0, H, P, K));
      const phase = hp.pos * (P / K);                 // frame offset of beat 0
      const hop = bands.hop, R = fr * hop;
      const frameToSec = (f) => ((f + 0.55) * hop) / R; // onset lands ~half a hop into its frame
      const beatSec = 60 / bpm;
      const t0 = frameToSec(phase);

      /* 5. downbeat (which beat of the bar is "1"):
       *    a) entries: new parts come in on the 1 — jumps of bar-window energy (4 beats from k vs the 4 before),
       *       local maxima only, capped (the start of the track counts as an entry from silence);
       *    b) otherwise the strongest low-band onsets every 4 beats;
       *    c) otherwise the first strong beat of the track. */
      const kMax = Math.floor((duration - t0) / beatSec);
      const kMin = t0 - beatSec >= -0.02 ? -1 : 0;    // a beat right at 0 may have folded to the end of the period
      const nK = kMax - kMin + 1;
      const lowS = [0, 0, 0, 0], strengths = new Float64Array(nK), beatE = new Float64Array(nK);
      const cum = new Float64Array(H + 1);
      for (let i = 0; i < H; i++) cum[i + 1] = cum[i] + bands.eLo[i] + bands.eMid[i] + bands.eHi[i];
      const eSum = (a, b) => { a = Math.max(0, Math.min(H, Math.round(a))); b = Math.max(0, Math.min(H, Math.round(b))); return b > a ? cum[b] - cum[a] : 0; };
      for (let k = kMin; k <= kMax; k++) {
        const f = phase + k * P, i = k - kMin;
        lowS[k & 3] += maxNear(fLo, f, 2);
        strengths[i] = maxNear(beat, f, 2);
        beatE[i] = eSum(f - 0.1 * P, f + 0.9 * P);
      }
      const meanE = beatE.reduce((a, v) => a + v, 0) / Math.max(1, nK), epsE = meanE * 1e-3 + 1e-12;
      const J = new Float64Array(nK);
      for (let i = 0; i < nK; i++) {
        let now = 0, before = 0;
        for (let q = 0; q < 4; q++) { now += i + q < nK ? beatE[i + q] : 0; before += i - 1 - q >= 0 ? beatE[i - 1 - q] : 0; }
        J[i] = Math.min(3, Math.max(0, Math.log((now + epsE) / (before + epsE))));
      }
      const entry = [0, 0, 0, 0];
      for (let i = 0; i < nK; i++) {
        if (J[i] < 0.15) continue;
        let isMax = true;
        for (let d = -2; d <= 2 && isMax; d++) if (d && i + d >= 0 && i + d < nK && J[i + d] > J[i]) isMax = false;
        if (isMax) entry[(i + kMin) & 3] += J[i];
      }
      const sorted = Array.from(strengths).sort((a, b) => a - b);
      const p75 = sorted.length ? sorted[Math.floor(sorted.length * 0.75)] : 0;
      let firstStrong = 0;
      for (let i = 0; i < nK; i++) if (strengths[i] >= 0.35 * p75 && strengths[i] > 0) { firstStrong = i + kMin; break; }
      const rank = (arr) => [0, 1, 2, 3].sort((a, b) => arr[b] - arr[a]);
      const eo = rank(entry), lo = rank(lowS);
      let j;
      if (entry[eo[0]] >= 0.5 && entry[eo[0]] > 1.25 * entry[eo[1]]) j = eo[0];
      else if (lowS[lo[0]] > 1.12 * lowS[lo[1]]) j = lo[0];
      else j = firstStrong & 3;
      const bar = beatSec * 4;
      let fb = t0 + j * beatSec;
      fb -= Math.floor((fb + 0.015) / bar) * bar;      // first downbeat at/after 0 (tiny negatives → 0)
      if (fb < 0) fb = 0;
      let cue = t0 + firstStrong * beatSec;
      if (((firstStrong - j) & 3) !== 0) cue = t0 + (firstStrong + ((j - firstStrong) & 3)) * beatSec;
      yield 1;
      return { bpm, firstBeat: Math.round(fb * 10000) / 10000, confidence, cueHint: Math.max(0, Math.round(cue * 1000) / 1000) };
    }

    /* ---------- key: chromagram + key profiles ---------- */
    function fftTables(N) {
      const rev = new Uint32Array(N), bits = Math.log2(N) | 0;
      for (let i = 0; i < N; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
      const cos = new Float64Array(N / 2), sin = new Float64Array(N / 2);
      for (let i = 0; i < N / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / N); sin[i] = -Math.sin((2 * Math.PI * i) / N); }
      return { rev, cos, sin };
    }
    function fft(re, im, T) {
      const N = re.length, rev = T.rev;
      for (let i = 0; i < N; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
      for (let size = 2; size <= N; size <<= 1) {
        const half = size >> 1, tstep = N / size;
        for (let i = 0; i < N; i += size) {
          for (let j = 0, k = 0; j < half; j++, k += tstep) {
            const a = i + j, b = a + half;
            const wr = T.cos[k], wi = T.sin[k];
            const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
            re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
          }
        }
      }
    }
    // Krumhansl–Kessler probe-tone profiles (C major / C minor)
    const KK_MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
    const KK_MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
    function pearson(a, b, rot) {
      let ma = 0, mb = 0;
      for (let i = 0; i < 12; i++) { ma += a[i]; mb += b[i]; }
      ma /= 12; mb /= 12;
      let num = 0, da = 0, db = 0;
      for (let i = 0; i < 12; i++) {
        const x = a[(i + rot) % 12] - ma, y = b[i] - mb;
        num += x * y; da += x * x; db += y * y;
      }
      return da && db ? num / Math.sqrt(da * db) : 0;
    }
    function* key(sig, sr) {
      const N = 8192;
      if (!sig || sig.length < N) return null;
      const T = fftTables(N), win = new Float64Array(N);
      for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
      // semitone filterbank A1 (55 Hz, MIDI 33) .. A6 (1760 Hz, MIDI 93): triangular weights over ±1 semitone
      const semis = [];
      for (let m = 33; m <= 93; m++) {
        const fc = 440 * Math.pow(2, (m - 69) / 12), lo = fc * Math.pow(2, -1 / 12), hi = fc * Math.pow(2, 1 / 12);
        const bins = [], wts = [];
        for (let k = Math.max(1, Math.floor((lo * N) / sr)); k <= Math.ceil((hi * N) / sr) && k < N / 2; k++) {
          const d = Math.abs(12 * Math.log2(((k * sr) / N) / fc));
          if (d < 1) { bins.push(k); wts.push(1 - d); }
        }
        semis.push({ pc: m % 12, bins, wts });
      }
      const frames = Math.floor((sig.length - N) / (N / 2)) + 1;
      const use = Math.min(frames, 240);
      const re = new Float64Array(N), im = new Float64Array(N);
      const rows = [], energies = [];
      for (let f = 0; f < use; f++) {
        const start = Math.floor((f * (frames - 1)) / Math.max(1, use - 1)) * (N / 2);
        let e = 0;
        for (let i = 0; i < N; i++) { const v = sig[start + i]; re[i] = v * win[i]; im[i] = 0; e += v * v; }
        fft(re, im, T);
        const row = new Float64Array(semis.length);
        for (let s = 0; s < semis.length; s++) {
          const S = semis[s];
          let acc = 0;
          for (let q = 0; q < S.bins.length; q++) { const k = S.bins[q]; acc += S.wts[q] * Math.sqrt(re[k] * re[k] + im[k] * im[k]); }
          row[s] = acc;
        }
        rows.push(row); energies.push(e);
        if ((f & 7) === 0) yield f / use;
      }
      const se = energies.slice().sort((a, b) => a - b), med = se[Math.floor(se.length / 2)] || 0;
      const chroma = new Float64Array(12);
      let used = 0;
      for (let f = 0; f < rows.length; f++) {
        if (energies[f] < med * 0.05 || energies[f] <= 1e-9) continue;
        const row = rows[f];
        let mx = 0;
        for (let s = 0; s < row.length; s++) if (row[s] > mx) mx = row[s];
        if (mx <= 0) continue;
        for (let s = 0; s < row.length; s++) chroma[semis[s].pc] += Math.log(1 + (9 * row[s]) / mx);
        used++;
      }
      if (!used) return null;
      let best = -2, second = -2, pc = 0, minor = false;
      for (let t = 0; t < 12; t++) {
        for (const mode of [0, 1]) {
          const c = pearson(chroma, mode ? KK_MIN : KK_MAJ, t);
          if (c > best) { second = best; best = c; pc = t; minor = !!mode; } else if (c > second) second = c;
        }
      }
      return { pc, minor, confidence: Math.max(0, best - second), chroma: Array.from(chroma) };
    }

    /* ---------- loudness ---------- */
    function loudness(blocks, channels) {
      if (!blocks || !blocks.length) return null;
      const b = Array.from(blocks).filter((v) => v > 1e-9).sort((x, y) => y - x);
      if (!b.length) return null;
      const top = b.slice(0, Math.max(1, Math.ceil(b.length / 2)));
      const mean = top.reduce((s, v) => s + v, 0) / top.length;
      return -0.691 + 10 * Math.log10(mean) + (channels >= 2 ? 3.01 : 0);
    }

    /* ---------- jobs ---------- */
    function* waveformGen(job) {
      const g = bandPass(job.mono, job.R, job.W, { wf: true });
      let s = g.next();
      while (!s.done) { yield s.value; s = g.next(); }
      return { waveform: packWaveform(job.peaks, s.value, job.W) };
    }
    function* analyzeGen(job) {
      const g = bandPass(job.mono, job.R, job.W, { wf: true, onset: true, loud: true, key: true });
      let s = g.next();
      while (!s.done) { yield 0.4 * s.value; s = g.next(); }
      const bands = s.value;
      const waveform = packWaveform(job.peaks, bands, job.W);
      yield 0.42;
      const tg = tempo(bands, job.duration);
      s = tg.next();
      while (!s.done) { yield 0.42 + 0.33 * s.value; s = tg.next(); }
      const tm = s.value;
      const kg = key(bands.keySig, bands.keyRate);
      s = kg.next();
      while (!s.done) { yield 0.75 + 0.23 * s.value; s = kg.next(); }
      const k = s.value;
      const lu = loudness(bands.blocks, job.channels);
      const gainDb = lu == null ? 0 : Math.max(-12, Math.min(12, Math.round((TARGET_LOUDNESS - lu) * 10) / 10));
      yield 1;
      return {
        bpm: tm.bpm, firstBeat: tm.firstBeat, bpmConfidence: Math.round(tm.confidence * 100) / 100, cueHint: tm.cueHint,
        keyPc: k ? k.pc : null, keyMinor: k ? k.minor : null, keyConfidence: k ? Math.round(k.confidence * 1000) / 1000 : 0,
        loudness: lu == null ? null : Math.round(lu * 10) / 10, gainDb, waveform,
      };
    }
    return { analyzeGen, waveformGen, WF_RATE };
  }

  /** Worker entry: runs the generators to completion, posting throttled progress. */
  function workerMain(core) {
    self.onmessage = function (e) {
      const job = e.data;
      try {
        const gen = job.kind === 'waveform' ? core.waveformGen(job) : core.analyzeGen(job);
        let s = gen.next(), last = -1;
        while (!s.done) {
          if (typeof s.value === 'number' && s.value - last >= 0.02) { last = s.value; self.postMessage({ id: job.id, type: 'progress', p: s.value }); }
          s = gen.next();
        }
        const res = s.value, w = res.waveform;
        self.postMessage({ id: job.id, type: 'done', result: res }, [w.peak.buffer, w.low.buffer, w.mid.buffer, w.high.buffer]);
      } catch (err) {
        self.postMessage({ id: job.id, type: 'error', message: String((err && err.message) || err) });
      }
    };
  }

  /* ======================================================================================== *
   * Main thread
   * ======================================================================================== */
  const core = makeCore();
  const WF_RATE = core.WF_RATE;
  const SLICE_MS = 12;

  /** Yield to the event loop without timer clamping (MessageChannel is not throttled like setTimeout). */
  const yieldNow = (() => {
    let ch = null, queue = [];
    try {
      ch = new MessageChannel();
      ch.port1.onmessage = () => { const q = queue; queue = []; q.forEach((f) => f()); };
    } catch (e) { ch = null; }
    return () => new Promise((res) => { if (ch) { queue.push(res); if (queue.length === 1) ch.port2.postMessage(0); } else setTimeout(res, 0); });
  })();

  /** Run a generator in time slices on the main thread. */
  async function runSliced(gen, onP) {
    let t0 = performance.now(), s = gen.next();
    while (!s.done) {
      if (typeof s.value === 'number' && onP) onP(s.value);
      if (performance.now() - t0 > SLICE_MS) { await yieldNow(); t0 = performance.now(); }
      s = gen.next();
    }
    return s.value;
  }
  function runSync(gen) { let s = gen.next(); while (!s.done) s = gen.next(); return s.value; }

  function checkBuffer(buf) {
    if (!buf || typeof buf.getChannelData !== 'function' || !(buf.sampleRate > 0)) throw new Error('Not an audio buffer');
  }

  /** Downmix + decimate to ~22 kHz and collect full-rate peaks per waveform point (generator). */
  function* prepGen(buf) {
    const sr = buf.sampleRate, len = buf.length, C = Math.max(1, buf.numberOfChannels || 1);
    const D = Math.max(1, Math.round(sr / 22050)), R = sr / D;
    const M = Math.floor(len / D), W = Math.max(1, Math.ceil((len * WF_RATE) / sr));
    const mono = new Float32Array(Math.max(1, M)), peaks = new Float32Array(W);
    const chs = [];
    for (let c = 0; c < C; c++) chs.push(buf.getChannelData(c));
    const g = 1 / C;
    const CHUNK = 1 << 18;
    let m = 0, acc = 0, cnt = 0, wi = 0, wEnd = Math.floor(sr / WF_RATE), pk = 0;
    const invD = 1 / D;
    for (let a = 0; a < len; a += CHUNK) {
      const b = Math.min(len, a + CHUNK);
      for (let i = a; i < b; i++) {
        let v;
        if (C === 2) v = (chs[0][i] + chs[1][i]) * 0.5;
        else if (C === 1) v = chs[0][i];
        else { v = 0; for (let c = 0; c < C; c++) v += chs[c][i]; v *= g; }
        const av = v < 0 ? -v : v;
        if (av > pk) pk = av;
        if (i + 1 >= wEnd) { if (wi < W) peaks[wi] = pk; wi++; pk = 0; wEnd = Math.floor(((wi + 1) * sr) / WF_RATE); }
        acc += v;
        if (++cnt === D) { if (m < M) mono[m++] = acc * invD; acc = 0; cnt = 0; }
      }
      yield b / len;
    }
    if (wi < W) peaks[wi] = pk;
    return { mono, peaks, R, W, duration: len / sr, channels: C };
  }

  /* ---------- worker pool (one worker, priority queue: waveform jobs first) ---------- */
  let worker = null, workerBroken = false, busy = null, seq = 0;
  const queue = [];
  function getWorker() {
    if (worker || workerBroken) return worker;
    try {
      if (typeof Worker !== 'function' || typeof Blob !== 'function' || !window.URL || !URL.createObjectURL) throw new Error('no workers');
      const src = "'use strict';\n(" + workerMain.toString() + ')((' + makeCore.toString() + ')());\n';
      const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
      worker = new Worker(url);
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      worker.onmessage = onWorkerMessage;
      worker.onerror = (e) => {
        if (e && e.preventDefault) e.preventDefault();
        console.warn('[analysis] worker failed, using the main thread', e && e.message);
        workerBroken = true;
        try { worker.terminate(); } catch (x) { /* ignore */ }
        worker = null;
        const pending = (busy ? [busy] : []).concat(queue.splice(0));
        busy = null;
        pending.forEach((j) => j.fallback());
      };
    } catch (e) {
      workerBroken = true; worker = null;
    }
    return worker;
  }
  function onWorkerMessage(e) {
    const m = e.data, j = busy;
    if (!j || m.id !== j.id) return;
    if (m.type === 'progress') { j.onP(m.p); return; }
    busy = null;
    if (m.type === 'done') j.resolve(m.result); else j.reject(new Error(m.message || 'analysis failed'));
    pump();
  }
  function pump() {
    if (busy || !queue.length) return;
    const w = getWorker();
    if (!w) { queue.splice(0).forEach((j) => j.fallback()); return; }
    busy = queue.shift();
    const p = busy.payload;
    busy.payload = null;
    try { w.postMessage(p, [p.mono.buffer, p.peaks.buffer]); } catch (err) { const j = busy; busy = null; j.fallback(); pump(); }
  }
  /** Run a job (kind 'analyze' | 'waveform') in the worker; resolve with the core result. */
  function runJob(kind, prep, onP, priority, mainFallback) {
    return new Promise((resolve, reject) => {
      const job = {
        id: ++seq, onP, resolve, reject,
        payload: Object.assign({ id: 0, kind }, prep),
        fallback: () => { mainFallback().then(resolve, reject); },
      };
      job.payload.id = job.id;
      if (priority) queue.unshift(job); else queue.push(job);
      pump();
    });
  }

  function finish(res, prep) {
    const U = DJ.util || {};
    const hasKey = res.keyPc != null;
    return {
      bpm: res.bpm != null && isFinite(res.bpm) ? res.bpm : null,
      firstBeat: isFinite(res.firstBeat) ? res.firstBeat : 0,
      key: hasKey && U.camelot ? U.camelot(res.keyPc, res.keyMinor) : null,
      keyName: hasKey && U.pitchName ? U.pitchName(res.keyPc, res.keyMinor) : null,
      gainDb: isFinite(res.gainDb) ? res.gainDb : 0,
      waveform: res.waveform,
      // extras
      bpmConfidence: res.bpmConfidence || 0,
      keyConfidence: res.keyConfidence || 0,
      loudness: res.loudness,
      cueHint: res.cueHint || 0,
      duration: prep.duration,
    };
  }

  /**
   * Analyse a decoded track. opts.onProgress(p 0..1); opts.id (optional track id → emits 'analysis:progress').
   * Resolves { bpm|null, firstBeat, key|null, keyName|null, gainDb, waveform, bpmConfidence, keyConfidence, loudness, cueHint, duration }.
   */
  async function analyze(buffer, opts) {
    opts = opts || {};
    checkBuffer(buffer);
    let lastP = -1;
    const report = (p) => {
      p = Math.max(0, Math.min(1, p));
      if (p - lastP < 0.01 && p < 1) return;
      lastP = p;
      if (typeof opts.onProgress === 'function') { try { opts.onProgress(p); } catch (e) { console.error(e); } }
      if (opts.id != null && DJ.bus) DJ.bus.emit('analysis:progress', { id: opts.id, p });
    };
    report(0);
    const PREP = 0.15;
    const prep = await runSliced(prepGen(buffer), (p) => report(PREP * p));
    const onMain = async () => {
      // the prepared arrays were transferred to the dead worker: prepare again from the buffer
      const pr = prep.mono.length ? prep : await runSliced(prepGen(buffer));
      return runSliced(core.analyzeGen(pr), (p) => report(PREP + (1 - PREP) * p));
    };
    let res;
    if (!workerBroken && !analysis.forceMainThread) res = await runJob('analyze', prep, (p) => report(PREP + (1 - PREP) * p), false, onMain);
    else res = await onMain();
    report(1);
    return finish(res, prep);
  }

  /** Waveform only, synchronously on the main thread (for re-renders and fallbacks). */
  function waveformOf(buffer) {
    checkBuffer(buffer);
    const prep = runSync(prepGen(buffer));
    return runSync(core.waveformGen(prep)).waveform;
  }

  /** Waveform only, in the worker (priority over queued analyses). Extra API. */
  async function waveformAsync(buffer) {
    checkBuffer(buffer);
    const prep = await runSliced(prepGen(buffer));
    const onMain = async () => {
      const pr = prep.mono.length ? prep : runSync(prepGen(buffer));
      return runSliced(core.waveformGen(pr));
    };
    const res = !workerBroken && !analysis.forceMainThread ? await runJob('waveform', prep, () => {}, true, onMain) : await onMain();
    return res.waveform;
  }

  const analysis = {
    analyze,
    waveformOf,
    waveformAsync,
    WF_RATE,
    /** true when analysis runs in a Worker (false after a failure or when unsupported) */
    get usesWorker() { return !workerBroken && !analysis.forceMainThread && !!getWorker(); },
    /** tests: force the time-sliced main-thread path */
    forceMainThread: false,
  };
  DJ.analysis = analysis;
})();
