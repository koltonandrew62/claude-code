// Mix recorder: captures the post-limiter master with MediaRecorder as audio/webm (Opus).
// Emits `recorder:state` {state, elapsed} on start, every second while recording, and on stop.

import { bus } from '../core/bus.js';

const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm'];
const BITRATE = 256000;

export class Recorder {
  constructor(ctx, source) {
    this.ctx = ctx;
    this.source = source;
    this.state = 'idle';
    this._dest = null;
    this._rec = null;
    this._chunks = [];
    this._t0 = 0;
    this._elapsed = 0;
    this._timer = 0;
    this.mimeType = typeof MediaRecorder === 'undefined' ? null
      : MIME_CANDIDATES.find(t => MediaRecorder.isTypeSupported(t)) || null;
    this.supported = !!this.mimeType;
  }

  /** Seconds recorded so far (or the length of the last recording once stopped). */
  get elapsed() {
    return this.state === 'recording' ? (performance.now() - this._t0) / 1000 : this._elapsed;
  }

  start() {
    if (this.state === 'recording') return;
    if (!this.supported) throw new Error('Recording is not supported in this browser');
    this._dest = this.ctx.createMediaStreamDestination();
    this.source.connect(this._dest);
    this._chunks = [];
    this._rec = new MediaRecorder(this._dest.stream, { mimeType: this.mimeType, audioBitsPerSecond: BITRATE });
    this._rec.ondataavailable = e => { if (e.data && e.data.size) this._chunks.push(e.data); };
    this._rec.start(1000);
    this._t0 = performance.now();
    this.state = 'recording';
    this._emit();
    this._timer = setInterval(() => this._emit(), 1000);
  }

  /** Stop and resolve with the recording as an audio/webm Blob. */
  stop() {
    if (this.state !== 'recording') return Promise.reject(new Error('Not recording'));
    const rec = this._rec;
    this._elapsed = this.elapsed;
    clearInterval(this._timer);
    return new Promise((resolve, reject) => {
      rec.onstop = () => {
        try { this.source.disconnect(this._dest); } catch (e) { /* graph already torn down */ }
        this._dest = null; this._rec = null;
        this.state = 'idle';
        this._emit();
        resolve(new Blob(this._chunks, { type: 'audio/webm' }));
        this._chunks = [];
      };
      rec.onerror = e => { this.state = 'idle'; this._emit(); reject(e.error || new Error('Recorder failed')); };
      rec.stop();
    });
  }

  _emit() { bus.emit('recorder:state', { state: this.state, elapsed: this.elapsed }); }
}
