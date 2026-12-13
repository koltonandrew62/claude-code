/* DJ Booth — deck-dsp.js
 * DeckDSP: the playback DSP of one deck (pure JS: no DOM, no outside identifiers, so that
 * DeckDSP.toString() is a complete, self-contained source for the Blob worklet fallback).
 *
 * Runs in three hosts (chosen by engine.js):
 *   1. AudioWorklet  – this file loaded with audioWorklet.addModule(); registers 'deck-proc'.
 *   2. Blob worklet  – DeckDSP.toString() + DeckDSP.processorSource() as a blob: module (file://).
 *   3. ScriptProcessor fallback – loaded as a normal <script>; engine drives globalThis.DeckDSP.
 *
 * Features: signed rate playback with 4-point Hermite interpolation, smoothed rate changes,
 * vinyl scratch (position follower driven by jog deltas, 1 rev = 1.8 s, "record held" after
 * ~30 ms without motion), WSOLA time-stretch for key lock, sample-accurate loops with a tiny
 * crossfade, slip ghost playhead, reverse, de-clicked play/pause/jumps, position reports
 * every ~20 ms stamped with the context time of the block they describe.
 *
 * Messages in (all times in track seconds): see DeckDSP#_cmd. Reports out via this.report(msg):
 *   {t:'pos', seq, time, pos, ghost, slip, playing, touched, rate, ws, loop}
 *   {t:'ended', seq, pos, atStart}
 */
(function () {
  'use strict';

  class DeckDSP {
    constructor(sampleRate) {
      const sr = (this.sr = sampleRate || 48000);
      this.L = null; this.R = null; this.len = 0; this.tsr = sr; this.ratio = 1;
      this.pos = 0;                 // playhead in source samples (fractional)
      this.playing = false;
      this.tempo = 1;               // tempo ratio (fader / sync), >= 0
      this.bend = 0;                // pitch bend offset (jog / bend buttons)
      this.corr = 0;                // sync phase-lock correction offset
      this.reverse = false;
      this.rate = 0;                // smoothed signed speed, track seconds per second
      this.keylock = false;
      // scratch: the playhead follows a target position moved by the jog wheel
      this.touched = false; this.target = 0; this.jogAge = 1e9; this.release = 0; this.motion = 1;
      this.heldN = Math.round(sr * 0.03);       // no jog motion for 30 ms = record held
      this.lagN = sr * 0.012;                   // follower lag (smooths jog event jitter)
      // loop + slip
      this.loopOn = false; this.loopA = 0; this.loopB = 0;
      this.slip = false; this.ghost = 0;
      // de-click: main gain ramps in, old read heads ("tails") fade out
      this.amp = 0; this.xfN = Math.max(32, Math.round(sr * 0.004)); this.tails = [];
      // one-pole smoothing coefficients
      this.kRate = 1 - Math.exp(-1 / (0.010 * sr));
      this.kScratch = 1 - Math.exp(-1 / (0.003 * sr));
      this.kRelease = 1 - Math.exp(-1 / (0.045 * sr));
      this.kMotion = 1 - Math.exp(-1 / (0.002 * sr));
      // WSOLA (key lock): hop hs output samples, grains of 2*hs with sin²/cos² crossfade
      this.hs = Math.max(256, Math.round(sr * 0.02));
      this.fade = new Float32Array(this.hs);
      for (let j = 0; j < this.hs; j++) { const s = Math.sin((Math.PI / 2) * (j / this.hs)); this.fade[j] = s * s; }
      this.ws = false; this.wsJ = 0; this.gPrev = 0; this.gCur = 0; this.tol = 0; this.corrN = 0;
      // reporting
      this.seq = 0; this.repN = Math.round(sr * 0.02); this.repCount = 0; this.forceRep = true;
      this.endMsg = null;
      this.report = null;
    }

    /* ---------------- interpolation ---------------- */
    /** 4-point, 3rd-order Hermite (Catmull-Rom) read of b at fractional index x; 0 outside. */
    static herm(b, len, x) {
      const i = Math.floor(x);
      const f = x - i;
      let xm1, x0, x1, x2;
      if (i >= 1 && i + 2 < len) { xm1 = b[i - 1]; x0 = b[i]; x1 = b[i + 1]; x2 = b[i + 2]; }
      else {
        if (i < -2 || i > len) return 0;
        xm1 = i - 1 >= 0 && i - 1 < len ? b[i - 1] : 0;
        x0 = i >= 0 && i < len ? b[i] : 0;
        x1 = i + 1 >= 0 && i + 1 < len ? b[i + 1] : 0;
        x2 = i + 2 >= 0 && i + 2 < len ? b[i + 2] : 0;
      }
      const c1 = 0.5 * (x1 - xm1);
      const c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2;
      const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
      return ((c3 * f + c2) * f + c1) * f + x0;
    }

    /** Offset (−beat/2, beat/2] to add to `target` so it has the same beat phase as `p`. */
    static phaseOffset(p, target, grid, beat) {
      let off = ((p - grid) - (target - grid)) % beat;
      if (off < 0) off += beat;
      if (off > beat / 2) off -= beat;
      return off;
    }

    /* ---------------- messages ---------------- */
    handle(m) {
      if (!m) return;
      if (m.t === 'batch') {
        for (let i = 0; i < m.cmds.length; i++) this._cmd(m.cmds[i]);
        if (m.seq) this.seq = m.seq;
      } else this._cmd(m);
      this.forceRep = true;
    }

    _cmd(c) {
      const tsr = this.tsr;
      switch (c.t) {
        case 'load': this._load(c); break;
        case 'unload': this.L = this.R = null; this.len = 0; this.playing = false; this.touched = false; this.tails.length = 0; this.ws = false; this.loopOn = false; this.slip = false; break;
        case 'play': this._setPlay(!!c.on); break;
        case 'rate': this.tempo = Math.max(0, +c.v || 0); break;
        case 'bend': this.bend = +c.v || 0; break;
        case 'corr': this.corr = +c.v || 0; break;
        case 'reverse': this.reverse = !!c.on; break;
        case 'keylock': this.keylock = !!c.on; break;
        case 'seek': this._jump(c.pos * tsr); break;
        case 'seekRel': this._jump(this.pos + c.d * tsr); break;
        case 'seekPhase': {
          // jump near target keeping the beat phase (sample exact): for an on-grid cue this keeps the
          // playhead's offset from its beat; for an off-grid cue it lands within half a beat of it
          this._jump((c.target + DeckDSP.phaseOffset(this.pos / tsr, c.target, c.grid, c.beat)) * tsr);
          break;
        }
        case 'touch': this._touch(!!c.on); break;
        case 'scratch':
          if (this.touched) {
            this.target += c.d * 1.8 * tsr;           // 1 revolution = 1.8 s of audio
            if (this.target < 0) this.target = 0; else if (this.target > this.len - 1) this.target = this.len - 1;
            this.jogAge = 0;
          }
          break;
        case 'loop': {
          this.loopOn = !!c.on;
          if (c.a != null && c.b != null) { this.loopA = c.a * tsr; this.loopB = c.b * tsr; }
          const n = this.loopB - this.loopA;
          // just past the loop end (e.g. LOOP OUT pressed a few ms late): wrap right away
          if (this.loopOn && n > 0 && this.pos >= this.loopB && this.pos < this.loopB + n) this._jump(this.pos - n);
          break;
        }
        case 'slip':
          if (c.on) { if (!this.slip) { this.slip = true; this.ghost = this.pos; } }
          else if (this.slip) {
            this.slip = false;
            if (c.ret !== false) {
              this._jump(this.ghost);
              // the ghost ran at play speed: resume at full speed right away (no catch-up lag)
              if (this.playing && !this.touched) { this.rate = this._playTarget(); this.release = 0; }
            }
          }
          break;
        default: break;
      }
    }

    _load(m) {
      this.L = m.L || null; this.R = m.R || null; this.len = this.L ? this.L.length : 0;
      this.tsr = m.sr || this.sr; this.ratio = this.tsr / this.sr;
      this.tol = Math.round(this.tsr * 0.009); this.corrN = Math.round(this.tsr * 0.01);
      this.pos = Math.max(0, Math.min(this.len, (m.pos || 0) * this.tsr));
      this.playing = false; this.touched = false; this.rate = 0; this.amp = 0; this.motion = 1;
      this.tails.length = 0; this.ws = false; this.loopOn = false; this.slip = false; this.ghost = this.pos;
      this.bend = 0; this.corr = 0; this.endMsg = null; this.release = 0;
    }

    _playTarget() { return (this.tempo + this.bend + this.corr) * (this.reverse ? -1 : 1); }

    _setPlay(on) {
      if (on === this.playing || !this.L) { if (!this.L) this.playing = false; return; }
      if (on) {
        this.playing = true;
        if (!this.touched) { this.rate = this._playTarget(); this.amp = 0; this.motion = 1; }
      } else {
        if (!this.touched) { this._fadeOutHead(); this.rate = 0; }
        this.playing = false;
        if (this.slip) { this.slip = false; }   // a paused deck holds no ghost
      }
    }

    _touch(on) {
      if (on === this.touched || !this.L) return;
      if (on) {
        if (this.ws) this._stopWs();
        this.touched = true;
        this.target = this.pos;
        this.jogAge = this.heldN + 1;              // hand on the record: it stops (smoothly)
        if (!this.playing) { this.rate = 0; this.motion = 0; this.amp = 1; }
      } else {
        this.touched = false;
        if (this.playing) this.release = Math.round(this.sr * 0.25);   // motor brings it back up to speed
        else { this._fadeOutHead(); this.rate = 0; }
      }
    }

    /** The read head the listener currently hears: [position, step per output sample]. */
    _audible() {
      if (this.ws) {
        const j = this.wsJ;
        return j < this.hs / 2 ? [this.gPrev + (this.hs + j) * this.ratio, this.ratio] : [this.gCur + j * this.ratio, this.ratio];
      }
      return [this.pos, this.rate * this.ratio];
    }

    _tail(p, step, g0) {
      if (g0 < 1e-4) return;
      if (this.tails.length >= 4) this.tails.shift();
      this.tails.push({ p, step, n: this.xfN, g0 });
    }

    /** Let the current head fade out (pause / jump / mode switch) and silence the main head. */
    _fadeOutHead() {
      if (this.L && (this.playing || this.touched)) {
        const a = this._audible();
        this._tail(a[0], a[1], this.amp * this.motion);
      }
      this.amp = 0;
      this.ws = false;
    }

    _jump(np) {
      if (!this.L) { this.pos = Math.max(0, np); return; }
      np = Math.max(0, Math.min(this.len, np));
      if (this.playing || this.touched) {
        const a = this._audible();
        this._tail(a[0], a[1], this.amp * this.motion);
        this.amp = 0;
      }
      this.pos = np;
      if (this.touched) this.target = np;
      if (this.ws) { this.gPrev = np - this.hs * this.ratio; this.gCur = np; this.wsJ = 0; }
      if (np < this.len) this.endMsg = null;
    }

    _startWs() {
      // continuation of the "previous grain" is exactly the direct read → seamless switch
      this.gPrev = this.pos - this.hs * this.ratio; this.gCur = this.pos; this.wsJ = 0; this.ws = true;
    }

    _stopWs() {
      const a = this._audible();
      this._tail(a[0], a[1], this.amp * this.motion);
      this.ws = false; this.amp = 0;
    }

    /** WSOLA: best grain start near `nominal` whose waveform continues the outgoing grain at `ref`. */
    _search(nominal, ref) {
      const L = this.L, R = this.R || this.L, len = this.len, M = this.corrN, tol = this.tol;
      const r0 = Math.round(ref), c0 = Math.round(nominal);
      if (r0 < 0 || r0 + M >= len || c0 - tol - 4 < 0 || c0 + tol + M + 4 >= len) return nominal;
      let best = c0, bs = -Infinity;
      for (let k = -tol; k <= tol; k += 3) {           // coarse pass (decimated)
        const c = c0 + k;
        let s = 0, e = 1e-9;
        for (let i = 0; i < M; i += 4) { const x = L[c + i] + R[c + i]; s += (L[r0 + i] + R[r0 + i]) * x; e += x * x; }
        const sc = s / Math.sqrt(e);
        if (sc > bs) { bs = sc; best = c; }
      }
      const lo = best - 2, hi = best + 2;              // fine pass
      bs = -Infinity;
      let fine = best;
      for (let c = lo; c <= hi; c++) {
        let s = 0, e = 1e-9;
        for (let i = 0; i < M; i += 2) { const x = L[c + i] + R[c + i]; s += (L[r0 + i] + R[r0 + i]) * x; e += x * x; }
        const sc = s / Math.sqrt(e);
        if (sc > bs) { bs = sc; fine = c; }
      }
      return fine + (nominal - c0);
    }

    _report(time) {
      this.forceRep = false; this.repCount = 0;
      if (!this.report) return;
      const tsr = this.tsr;
      this.report({
        t: 'pos', seq: this.seq, time, pos: this.pos / tsr, ghost: this.ghost / tsr, slip: this.slip,
        playing: this.playing, touched: this.touched, rate: (this.playing || this.touched) ? this.rate : 0,
        ws: this.ws, loop: this.loopOn,
      });
    }

    _end(atStart) {
      this.playing = false; this.rate = 0; this.amp = 0; this.ws = false; this.slip = false;
      this.endMsg = { t: 'ended', atStart: !!atStart };
    }

    /* ---------------- audio ---------------- */
    process(outL, outR, time) {
      const n = outL.length;
      if (this.forceRep || this.repCount >= this.repN) this._report(time);
      this.repCount += n;
      const L = this.L;
      if (!L || (!this.playing && !this.touched && !this.tails.length)) {
        outL.fill(0); if (outR !== outL) outR.fill(0);
        return;
      }
      const R = this.R || L, mono = R === L, len = this.len, ratio = this.ratio;
      const hs = this.hs, fade = this.fade, xfN = this.xfN, herm = DeckDSP.herm;

      // key lock decision (once per block)
      const loopShort = this.loopOn && (this.loopB - this.loopA) < 4 * hs * ratio;
      const wantWs = this.keylock && this.playing && !this.touched && this.release === 0 && !loopShort &&
        this.rate > 0 && Math.abs(this.rate - 1) > 0.001 && Math.abs(this._playTarget() - 1) > 0.001;
      if (wantWs !== this.ws) { if (wantWs) this._startWs(); else this._stopWs(); }

      for (let i = 0; i < n; i++) {
        let yl = 0, yr = 0;
        if (this.playing || this.touched) {
          /* ---- speed ---- */
          let tgt, k;
          if (this.touched) {
            if (++this.jogAge > this.heldN) { this.target = this.pos; tgt = 0; }
            else {
              tgt = (this.target - this.pos) / (this.lagN * ratio);
              if (tgt > 12) tgt = 12; else if (tgt < -12) tgt = -12;
            }
            k = this.kScratch;
            const r = this.rate < 0 ? -this.rate : this.rate;
            const mt = r * 40 > 1 ? 1 : r * 40;             // stationary record is silent
            this.motion += (mt - this.motion) * this.kMotion;
          } else {
            tgt = (this.tempo + this.bend + this.corr) * (this.reverse ? -1 : 1);
            if (this.release > 0) { this.release--; k = this.kRelease; } else k = this.kRate;
            if (this.motion < 1) this.motion += (1 - this.motion) * this.kMotion;
          }
          this.rate += (tgt - this.rate) * k;

          /* ---- read ---- */
          const g = this.amp * this.motion;
          if (this.amp < 1) { this.amp += 1 / xfN; if (this.amp > 1) this.amp = 1; }
          if (this.ws) {
            const j = this.wsJ, a = fade[j], b = 1 - a;
            const p1 = this.gPrev + (hs + j) * ratio, p2 = this.gCur + j * ratio;
            yl = (herm(L, len, p1) * b + herm(L, len, p2) * a) * g;
            yr = mono ? yl : (herm(R, len, p1) * b + herm(R, len, p2) * a) * g;
            if (++this.wsJ >= hs) {
              this.wsJ = 0;
              const ref = this.gCur + hs * ratio;
              this.gPrev = this.gCur;
              this.gCur = this._search(this.pos, ref);
            }
          } else {
            yl = herm(L, len, this.pos) * g;
            yr = mono ? yl : herm(R, len, this.pos) * g;
          }

          /* ---- advance ---- */
          const prev = this.pos;
          this.pos = prev + this.rate * ratio;
          if (this.loopOn) {
            const A = this.loopA, B = this.loopB;
            if (B > A) {
              if (this.pos >= B && prev < B) this._jump(this.pos - (B - A));
              else if (this.pos < A && prev >= A) this._jump(this.pos + (B - A));
            }
          }
          if (this.pos >= len) {
            if (this.touched) { this.pos = len - 1; this.target = Math.min(this.target, len - 1); }
            else { this.pos = len; this._end(false); }
          } else if (this.pos < 0) {
            this.pos = 0;
            if (this.touched) this.target = Math.max(this.target, 0);
            else if (this.playing) this._end(true);
          }
          if (this.slip && this.playing) {
            this.ghost += this.tempo * ratio;
            if (this.ghost > len) this.ghost = len;
          }
        }
        /* ---- fading tails ---- */
        for (let t = this.tails.length - 1; t >= 0; t--) {
          const tl = this.tails[t];
          const g = tl.g0 * (tl.n / xfN);
          const vl = herm(L, len, tl.p) * g;
          yl += vl; yr += mono ? vl : herm(R, len, tl.p) * g;
          tl.p += tl.step;
          if (--tl.n <= 0) this.tails.splice(t, 1);
        }
        outL[i] = yl;
        if (outR !== outL) outR[i] = yr;
      }
      if (this.endMsg) {
        const m = this.endMsg; this.endMsg = null;
        m.seq = this.seq; m.pos = this.pos / this.tsr; m.time = time;
        if (this.report) this.report(m);
        this.forceRep = true;
      }
    }

    /* ---------------- hosts ---------------- */
    /** Registers the 'deck-proc' AudioWorkletProcessor (call inside an AudioWorkletGlobalScope). */
    static defineProcessor(DSP) {
      class DeckProcessor extends AudioWorkletProcessor {
        constructor() {
          super();
          this.dsp = new DSP(sampleRate);
          this.dsp.report = (m) => this.port.postMessage(m);
          this.port.onmessage = (e) => this.dsp.handle(e.data);
        }
        process(inputs, outputs) {
          const o = outputs[0];
          if (o && o[0]) this.dsp.process(o[0], o[1] || o[0], currentTime);
          return true;
        }
      }
      registerProcessor('deck-proc', DeckProcessor);
    }

    /** Source appended to DeckDSP.toString() to build the Blob worklet module. */
    static processorSource() { return '\n;DeckDSP.defineProcessor(DeckDSP);\n'; }
  }

  if (typeof registerProcessor === 'function') DeckDSP.defineProcessor(DeckDSP);
  else globalThis.DeckDSP = DeckDSP;
})();
