import { createEngine } from '../../js/engine/engine.js';
import { bus } from '../../js/core/bus.js';
import { settings } from '../../js/core/store.js';

const events = [];
['deck:cues', 'deck:played', 'recorder:state', 'toast'].forEach(ev => bus.on(ev, p => events.push({ ev, p })));

function makeBuffer(ctx, dur, fill, sr = ctx.sampleRate) {
  const n = Math.round(dur * sr), b = new AudioBuffer({ length: n, numberOfChannels: 2, sampleRate: sr });
  const L = b.getChannelData(0), R = b.getChannelData(1);
  fill(L, R, sr, n);
  return b;
}

const H = {
  events, settings,
  async init() {
    const E = await createEngine();
    await E.resume();
    window.E = E;
    await E.ctx.audioWorklet.addModule(new URL('./capture-processor.js', import.meta.url));
    return { sr: E.ctx.sampleRate, state: E.ctx.state };
  },
  /** 128 BPM-style click track over a quiet tone: clicks on beats, accent on downbeats. */
  clicks(bpm, dur, offset, tone = 220, sr) {
    return makeBuffer(E.ctx, dur, (L, R, sr, n) => {
      const beat = 60 / bpm;
      for (let i = 0; i < n; i++) {
        const t = i / sr;
        let v = 0.15 * Math.sin(2 * Math.PI * tone * t);
        const k = Math.floor((t - offset) / beat), tb = t - offset - k * beat;
        if (t >= offset && tb < 0.03) v += (k % 4 === 0 ? 0.8 : 0.5) * Math.sin(2 * Math.PI * 1500 * tb) * Math.exp(-tb * 150);
        L[i] = v; R[i] = v;
      }
    }, sr);
  },
  sine(freq, dur, amp = 0.5, sr) {
    return makeBuffer(E.ctx, dur, (L, R, sr, n) => { for (let i = 0; i < n; i++) L[i] = R[i] = amp * Math.sin(2 * Math.PI * freq * i / sr); }, sr);
  },
  /** Linear ramp 0..1 (position probe: value = position/duration). */
  ramp(dur) {
    return makeBuffer(E.ctx, dur, (L, R, sr, n) => { for (let i = 0; i < n; i++) L[i] = R[i] = i / n; });
  },
  /** Dominant frequency of a node's output (FFT peak, parabolic interpolation). */
  peakFreq(node) {
    const an = E.ctx.createAnalyser(); an.fftSize = 32768; an.smoothingTimeConstant = 0;
    node.connect(an);
    return new Promise(res => setTimeout(() => {
      const d = new Float32Array(an.frequencyBinCount); an.getFloatFrequencyData(d);
      let bi = 1; for (let i = 2; i < d.length - 1; i++) if (d[i] > d[bi]) bi = i;
      const a = d[bi - 1], b = d[bi], c = d[bi + 1], p = 0.5 * (a - c) / (a - 2 * b + c);
      node.disconnect(an);
      res({ freq: (bi + p) * E.ctx.sampleRate / an.fftSize, db: b });
    }, 900));
  },
  /** Capture `sec` seconds of a node's output; returns stats about it. */
  capture(node, sec) {
    const cap = new AudioWorkletNode(E.ctx, 'capture', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 2, channelCountMode: 'explicit' });
    node.connect(cap);
    return new Promise(res => {
      cap.port.onmessage = e => { node.disconnect(cap); res(e.data); };
      cap.port.postMessage({ n: Math.round(sec * E.ctx.sampleRate) });
    });
  },
  stats([L, R]) {
    let nonFinite = 0, peak = 0, maxStep = 0, maxStepAt = 0, rms = 0;
    for (let i = 0; i < L.length; i++) {
      const v = L[i], w = R[i];
      if (!Number.isFinite(v) || !Number.isFinite(w)) { nonFinite++; continue; }
      peak = Math.max(peak, Math.abs(v), Math.abs(w)); rms += v * v;
      if (i) { const s = Math.abs(v - L[i - 1]); if (s > maxStep) { maxStep = s; maxStepAt = i; } }
    }
    return { n: L.length, nonFinite, peak, maxStep, maxStepAt, rms: Math.sqrt(rms / L.length) };
  },
  wait: ms => new Promise(r => setTimeout(r, ms)),
};
window.H = H;
window.ready = true;
