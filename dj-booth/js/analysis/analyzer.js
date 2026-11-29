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

/** Mono mix in a fresh (transferable) buffer: never transfer an AudioBuffer's own channel memory. */
function monoOf(buf) {
  const n = buf.length, ch = buf.numberOfChannels, out = new Float32Array(n);
  if (ch === 1) { out.set(buf.getChannelData(0)); return out; }
  const k = 1 / ch;
  for (let c = 0; c < ch; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < n; i++) out[i] += d[i] * k;
  }
  return out;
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
    const mono = monoOf(job.buffer);
    worker.postMessage({ id, mono, sampleRate: job.buffer.sampleRate, channels: job.buffer.numberOfChannels, hintBpm: job.hintBpm }, [mono.buffer]);
  });
}

let mainModule = null;
async function runOnMainThread(job) {
  mainModule ||= await import(WORKER_URL.href);
  const pause = () => new Promise(r => setTimeout(r, 0));
  return mainModule.analyzeSignal(monoOf(job.buffer), job.buffer.sampleRate,
    { channels: job.buffer.numberOfChannels, hintBpm: job.hintBpm, pause });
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
