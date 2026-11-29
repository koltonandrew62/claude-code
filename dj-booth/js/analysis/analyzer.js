// Main-thread front end for track analysis.
// analyze(audioBuffer, {hintBpm}) -> Promise<Analysis>. At most two analyses run at once (one worker each).
// Worker loading falls back from URL -> Blob URL of the same source -> main thread in small slices.

const WORKER_URL = new URL('./analysis-worker.js', import.meta.url);
const CONCURRENCY = 2;

let mode = 'url';           // 'url' | 'blob' | 'main'
let blobUrl = null;
const idle = [];            // workers ready for a job
let workerCount = 0;
let running = 0;
const queue = [];
let seq = 0;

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

async function spawnWorker() {
  if (mode === 'url') {
    try { return new Worker(WORKER_URL, { type: 'module' }); } catch (e) { mode = 'blob'; }
  }
  if (mode === 'blob') {
    try {
      if (!blobUrl) {
        const src = await (await fetch(WORKER_URL)).text();
        blobUrl = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
      }
      return new Worker(blobUrl, { type: 'module' });
    } catch (e) { mode = 'main'; }
  }
  return null;
}

/** Run one job in a worker. Resolves with the analysis; rejects {load:true} when the worker failed to start. */
function runInWorker(worker, job) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    const done = () => { worker.removeEventListener('message', onMsg); worker.removeEventListener('error', onErr); };
    const onMsg = ({ data }) => {
      if (data.id !== id) return;
      done();
      data.ok ? resolve(data.analysis) : reject(new Error(data.error));
    };
    const onErr = e => { e.preventDefault?.(); done(); reject(Object.assign(new Error(e.message || 'worker failed'), { load: true })); };
    worker.addEventListener('message', onMsg);
    worker.addEventListener('error', onErr);
    const { mid, side } = midSide(job.buffer);
    worker.postMessage({ id, mono: mid, side, sampleRate: job.buffer.sampleRate, hintBpm: job.hintBpm },
      side ? [mid.buffer, side.buffer] : [mid.buffer]);
  });
}

let mainModule = null;
async function runOnMainThread(job) {
  mainModule ||= await import(WORKER_URL.href);
  const pause = () => new Promise(r => setTimeout(r, 0));
  const { mid, side } = midSide(job.buffer);
  return mainModule.analyzeSignal(mid, job.buffer.sampleRate, { side, hintBpm: job.hintBpm, pause });
}

async function execute(job) {
  while (mode !== 'main') {
    let worker = idle.pop();
    if (!worker && workerCount < CONCURRENCY) {
      worker = await spawnWorker();
      if (!worker) break;
      workerCount++;
    }
    if (!worker) break; // cannot happen with running <= CONCURRENCY, but stay safe
    try {
      const res = await runInWorker(worker, job);
      idle.push(worker);
      return res;
    } catch (e) {
      if (!e.load) { idle.push(worker); throw e; }
      // The worker never came up (or crashed): drop it and degrade one step.
      worker.terminate(); workerCount--;
      if (mode === 'url') mode = 'blob'; else mode = 'main';
      for (const w of idle.splice(0)) { w.terminate(); workerCount--; }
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
