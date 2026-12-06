// Main-thread front end for track analysis.
// analyze(audioBuffer, {hintBpm, priority}) -> Promise<Analysis>. At most two analyses run at once.
//
// Robustness:
// - Worker loading falls back URL -> Blob URL of the same source -> main thread in small slices.
// - Each job has a timeout. A worker that crashes or times out is terminated and replaced, and the job
//   is retried once on a fresh worker; a second failure rejects (the library marks the track).
// - Workers post {ready:true} when they start, which separates "could not load" (degrade the loading
//   mode) from "crashed on this job" (restart and retry).

const CONCURRENCY = 2;
const config = {
  workerUrl: new URL('./analysis-worker.js', import.meta.url),
  timeoutMs: 30000,        // base budget per job ...
  timeoutPerMinute: 4000,  // ... plus this per minute of audio (a 2-hour mix needs longer than a single)
};

let mode = 'url';           // 'url' | 'blob' | 'main'
let blobUrl = null;
const idle = [];            // started workers waiting for a job
let running = 0;
const queue = [];
let seq = 0;

/** Override the worker URL / timeouts (used by the test harness to simulate hung or crashing workers). */
export function configureAnalyzer(opts = {}) {
  if (opts.workerUrl) { config.workerUrl = new URL(opts.workerUrl, location.href); mode = 'url'; blobUrl = null; }
  if (opts.timeoutMs > 0) config.timeoutMs = opts.timeoutMs;
  if (opts.timeoutPerMinute >= 0) config.timeoutPerMinute = opts.timeoutPerMinute;
  for (const w of idle.splice(0)) w.terminate();
}

/**
 * Mid (L+R)/2 and side (L-R)/2 in fresh, transferable buffers: never transfer an AudioBuffer's own channel
 * memory. Side is null for mono sources; extra channels beyond two are folded into the mid signal.
 */
function midSide(buf) {
  const n = buf.length, ch = buf.numberOfChannels, mid = new Float32Array(n);
  if (ch === 1) { mid.set(buf.getChannelData(0)); return { mid, side: null }; }
  const L = buf.getChannelData(0), R = buf.getChannelData(1), side = new Float32Array(n);
  for (let i = 0; i < n; i++) { mid[i] = 0.5 * (L[i] + R[i]); side[i] = 0.5 * (L[i] - R[i]); }
  for (let c = 2; c < ch; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < n; i++) mid[i] += 0.5 * d[i];
  }
  return { mid, side };
}

/** Start a worker and wait for its ready handshake. Resolves null when this loading mode doesn't work. */
function startWorker(url) {
  return new Promise(resolve => {
    let w;
    try { w = new Worker(url, { type: 'module' }); } catch (e) { resolve(null); return; }
    const finish = ok => {
      clearTimeout(timer); w.removeEventListener('message', onMsg); w.removeEventListener('error', onErr);
      if (!ok) w.terminate();
      resolve(ok ? w : null);
    };
    const onMsg = ({ data }) => { if (data && data.ready) finish(true); };
    const onErr = e => { e.preventDefault?.(); finish(false); };
    const timer = setTimeout(() => finish(false), 10000);
    w.addEventListener('message', onMsg);
    w.addEventListener('error', onErr);
  });
}

async function spawnWorker() {
  if (mode === 'url') {
    const w = await startWorker(config.workerUrl);
    if (w) return w;
    mode = 'blob';
  }
  if (mode === 'blob') {
    try {
      if (!blobUrl) {
        const src = await (await fetch(config.workerUrl)).text();
        blobUrl = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
      }
      const w = await startWorker(blobUrl);
      if (w) return w;
    } catch (e) { /* fall through to the main thread */ }
    mode = 'main';
  }
  return null;
}

/** Run one job on a started worker. Rejects with {crashed:true} on a worker error or timeout. */
function runInWorker(worker, job, scale = 1) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    const budget = (config.timeoutMs + config.timeoutPerMinute * (job.buffer.duration / 60)) * scale;
    const finish = () => { clearTimeout(timer); worker.removeEventListener('message', onMsg); worker.removeEventListener('error', onErr); };
    const timer = setTimeout(() => { finish(); reject(Object.assign(new Error('analysis timed out'), { crashed: true })); }, budget);
    const onMsg = ({ data }) => {
      if (!data || data.id !== id) return;
      finish();
      data.ok ? resolve(data.analysis) : reject(new Error(data.error || 'analysis failed'));
    };
    const onErr = e => { e.preventDefault?.(); finish(); reject(Object.assign(new Error(e.message || 'analysis worker crashed'), { crashed: true })); };
    worker.addEventListener('message', onMsg);
    worker.addEventListener('error', onErr);
    try {
      const { mid, side } = midSide(job.buffer);
      worker.postMessage({ id, mono: mid, side, sampleRate: job.buffer.sampleRate, hintBpm: job.hintBpm },
        side ? [mid.buffer, side.buffer] : [mid.buffer]);
    } catch (e) { finish(); reject(e); }
  });
}

let mainModule = null;
async function runOnMainThread(job) {
  mainModule ||= await import(config.workerUrl.href);
  const pause = () => new Promise(r => setTimeout(r, 0));
  const { mid, side } = midSide(job.buffer);
  return mainModule.analyzeSignal(mid, job.buffer.sampleRate, { side, hintBpm: job.hintBpm, pause });
}

async function execute(job) {
  let crashes = 0;
  while (mode !== 'main') {
    const worker = idle.pop() || await spawnWorker();
    if (!worker) break; // loading degraded all the way to the main thread
    try {
      const res = await runInWorker(worker, job, crashes ? 4 : 1);   // a busy/slow machine is not a hung worker: the retry gets 4x the time
      idle.push(worker);
      return res;
    } catch (e) {
      if (!e.crashed) { idle.push(worker); throw e; }
      // Crashed or hung: this worker is unusable. Replace it and retry the job once.
      worker.terminate();
      if (++crashes > 1) throw e;
    }
  }
  return runOnMainThread(job);
}

function pump() {
  while (running < CONCURRENCY && queue.length) {
    const job = queue.shift();
    running++;
    execute(job).then(job.resolve, job.reject).finally(() => { running--; pump(); });
  }
}

/**
 * Analyse a decoded track: BPM, beat grid, key, loudness, waveform. See the contract's Analysis shape.
 * opts.hintBpm (from tags) only helps choose the tempo octave. opts.priority jumps the queue (a track the
 * user is loading right now must not wait behind background analysis).
 */
export function analyze(audioBuffer, opts = {}) {
  return new Promise((resolve, reject) => {
    const job = { buffer: audioBuffer, hintBpm: opts.hintBpm || 0, resolve, reject };
    if (opts.priority) queue.unshift(job); else queue.push(job);
    pump();
  });
}

/** Number of analyses waiting or in progress (for a "analysing n tracks" indicator). */
export const pending = () => running + queue.length;
