// Offline time-stretch for the play-along track backing.
//
// The backing used to loop the track region with playbackRate = studioBpm / trackBpm,
// so any tempo difference changed its pitch (and the key the Studio locks to). Here the
// region is pre-rendered at the Studio tempo with the same WSOLA method the deck
// worklet uses for key lock (45 ms Hann grains at 50 % overlap, normalised
// cross-correlation search with a sub-sample refinement), resampled to the context
// rate in the same pass. The loop seam is crossfaded into the audio just before the
// loop start, so the wrap is continuous whatever the region begins and ends on.

const GRAIN_SEC = 0.045, SEARCH_SEC = 0.010, SEAM_SEC = 0.006, REF_STRIDE = 8;

/**
 * Render `dur` seconds of `buffer` from `start` at `ratio` × the original tempo (pitch kept),
 * at `outRate`. Returns {channels: Float32Array[], length} for a seamless loop of
 * round(dur / ratio * outRate) samples.
 */
export function stretchLoop(buffer, start, dur, ratio, outRate) {
  const it = stretchSteps(buffer, start, dur, ratio, outRate);
  for (;;) { const r = it.next(); if (r.done) return r.value; }
}

/** Same as stretchLoop(), in slices of about `sliceMs` so the UI keeps running. */
export async function stretchLoopAsync(buffer, start, dur, ratio, outRate, sliceMs = 8) {
  const it = stretchSteps(buffer, start, dur, ratio, outRate);
  for (;;) {
    const t0 = performance.now();
    let r;
    do { r = it.next(); } while (!r.done && performance.now() - t0 < sliceMs);
    if (r.done) return r.value;
    await new Promise(res => setTimeout(res, 0));
  }
}

function* stretchSteps(buffer, start, dur, ratio, outRate) {
  const srcSR = buffer.sampleRate, N = buffer.length;
  const chans = [buffer.getChannelData(0), buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : buffer.getChannelData(0)];
  const L = chans[0], R = chans[1];
  const step = srcSR / outRate;              // source samples per output sample at the original pitch
  const adv = ratio * step;                  // source samples of musical time per output sample
  const loopN = Math.max(1, Math.round(dur / ratio * outRate));
  const seamN = Math.min(Math.round(SEAM_SEC * outRate), loopN >> 2);
  const total = loopN + seamN;               // seamN samples of pre-roll before the loop start
  const G = 2 * Math.round(GRAIN_SEC * outRate / 2), H = G / 2;
  const win = new Float32Array(G);
  for (let i = 0; i < G; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / G);
  const outL = new Float32Array(total + G), outR = new Float32Array(total + G);
  const M = Math.ceil(H / REF_STRIDE), ref = new Float32Array(M), ds = REF_STRIDE * step;
  const S = Math.round(SEARCH_SEC * srcSR);
  // Work on a padded copy of just the region (fast, monomorphic reads; the mono sum feeds the search).
  const pad = Math.ceil((S + G * 2 + 16) * Math.max(1, step)) + seamN * Math.ceil(adv) + 8;
  const r0 = Math.floor(start * srcSR) - pad, rn = Math.ceil(dur * srcSR) + 2 * pad;
  const A = new Float32Array(rn), B = new Float32Array(rn), Mo = new Float32Array(rn);
  for (let i = 0; i < rn; i++) { const j = r0 + i; if (j >= 0 && j < N) { A[i] = L[j]; B[i] = R[j]; Mo[i] = L[j] + R[j]; } }
  let sL = 0, sR = 0;
  const read = x => {
    x -= r0;
    const i = Math.floor(x), f = x - i;
    if (i < 1 || i >= rn - 2) { sL = 0; sR = 0; return; }
    let a0 = A[i - 1], a1 = A[i], a2 = A[i + 1], a3 = A[i + 2];
    sL = ((((0.5 * (a3 - a0) + 1.5 * (a1 - a2)) * f + (a0 - 2.5 * a1 + 2 * a2 - 0.5 * a3)) * f + 0.5 * (a2 - a0)) * f) + a1;
    a0 = B[i - 1]; a1 = B[i]; a2 = B[i + 1]; a3 = B[i + 2];
    sR = ((((0.5 * (a3 - a0) + 1.5 * (a1 - a2)) * f + (a0 - 2.5 * a1 + 2 * a2 - 0.5 * a3)) * f + 0.5 * (a2 - a0)) * f) + a1;
  };
  const sim = c => {
    let xy = 0, yy = 1e-9; c -= r0;
    for (let j = 0; j < M; j++) { const k = Math.floor(c + j * ds); const v = k >= 0 && k < rn ? Mo[k] : 0; xy += ref[j] * v; yy += v * v; }
    return xy / Math.sqrt(yy);
  };
  const simFine = (c, nat) => {
    let xy = 0, yy = 1e-12;
    for (let j = 0, n = H >> 2; j < n; j++) { read(nat + j * step); const r = sL + sR; read(c + j * step); const v = sL + sR; xy += r * v; yy += v * v; }
    return xy / Math.sqrt(yy);
  };
  const search = (target, nat) => {
    let refE = 0;
    for (let j = 0; j < M; j++) { const k = Math.floor(nat - r0 + j * ds); const v = k >= 0 && k < rn ? Mo[k] : 0; ref[j] = v; refE += v * v; }
    if (refE < 1e-9) return target;
    const base = nat + Math.round(target - nat);
    let best = 0, bestS = sim(base) + 1e-6;
    for (let d = -S; d <= S; d += 6) { if (d) { const s = sim(base + d); if (s > bestS) { bestS = s; best = d; } } }
    const coarse = best;
    for (let d = coarse - 5; d <= coarse + 5; d++) { if (d !== coarse) { const s = sim(base + d); if (s > bestS) { bestS = s; best = d; } } }
    const a = simFine(base + best - 1, nat), b = simFine(base + best, nat), c = simFine(base + best + 1, nat), den = a - 2 * b + c;
    let fr = den < 0 ? 0.5 * (a - c) / den : 0; fr = fr > 0.5 ? 0.5 : fr < -0.5 ? -0.5 : fr;
    return base + best + fr;
  };
  const addGrain = (g, o) => {   // grain read from source position g, written at output index o
    for (let i = 0; i < G; i++) { const k = o + i; if (k < 0 || k >= outL.length) continue; read(g + i * step); const w = win[i]; outL[k] += w * sL; outR[k] += w * sR; }
  };

  const src0 = (start * srcSR) - seamN * adv;   // musical position of output sample 0
  if (Math.abs(ratio - 1) < 1e-6) {
    // Same tempo: a straight (resampled) copy.
    for (let k = 0; k < total; k++) { read(src0 + k * step); outL[k] = sL; outR[k] = sR; }
  } else {
    // Grain m covers output [m*H - H, m*H + H); its source start is aligned near the musical time.
    let prevG = src0 - H * step;
    addGrain(prevG, -H);
    for (let o = 0; o < total; o += H) {
      const target = src0 + o * adv, nat = prevG + H * step;
      const g = ratio === 1 ? target : search(target, nat);
      addGrain(g, o);
      prevG = g;
      if ((o / H & 15) === 15) yield;
    }
  }
  // Seam: the last seamN samples blend into the pre-roll, which runs straight into sample 0.
  const out = [new Float32Array(loopN), new Float32Array(loopN)];
  for (const [c, src] of [[0, outL], [1, outR]]) {
    const d = out[c];
    for (let i = 0; i < loopN; i++) d[i] = src[seamN + i];
    for (let i = 0; i < seamN; i++) {
      const w = (i + 0.5) / seamN, k = loopN - seamN + i;
      d[k] = d[k] * (1 - w) + src[i] * w;
    }
  }
  return { channels: out, length: loopN };
}
