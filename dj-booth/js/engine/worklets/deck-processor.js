// Afterhours deck playback processor (AudioWorklet).
//
// Holds a track's PCM and renders it at any signed speed. The playback position
// `pos` (in source samples) is the single clock for everything: the direct
// resampler, the time-stretcher, loops, slip and position reports all derive
// from it, so the deck can never drift away from what the main thread thinks.
//
// Render paths
//   direct  : 4-point Hermite resampling at `rate` (vinyl behaviour; scratch,
//             reverse, brake and spinback always use this path).
//   stretch : WSOLA time-stretch with resampled grains, used while key lock is
//             on or a key shift is set. Time advances at `rate`, pitch is
//             scaled by `pitchStep()` independently.
// Every discontinuity (seek, loop toggle, slip return, reverse, path switch) is
// covered by a crossfade from a snapshot of the old path's next few
// milliseconds ("tail") into the new one: equal-power for jumps (unrelated
// audio), equal-gain for loop toggles and path switches (the same audio, where
// an equal-power fade would bump the level by up to 3 dB). Loop wraps are sample-accurate and
// click-free thanks to a short seam crossfade before the loop-out point.
//
// Messages in (all positions/durations in seconds of source audio):
//   {type:'load', L, R?, sr, seq}  {type:'unload'}
//   {type:'play', on, tseq}        {type:'speed', tempo, keylock, shift}
//   {type:'dir', reverse}          {type:'seek', pos, keepGhost, seq}
//   {type:'loop', active, in, out, seq}   {type:'slip', hold, ret, seq}
//   {type:'scratch', on}  {type:'scratchMove', sec}  {type:'nudge', sec}
//   {type:'brake', sec, tseq}  {type:'spin', tseq}
// Messages out:
//   {type:'pos', seq, pos, ghost, t, playing, rate}   every ~16 ms
//   {type:'stopped', tseq, reason:'end'|'start'|'brake'|'spin'}

const FADE_SEC = 0.004;          // play / pause amplitude ramp
const XF_SEC = 0.006;            // crossfade on jumps and path switches
const SEAM_SEC = 0.004;          // loop seam crossfade
const TAU_TEMPO = 0.012;         // smoothing of tempo changes
const TAU_MOTOR = 0.09;          // platter spin-up after a scratch / brake cancel
const TAU_FOLLOW = 0.018;        // scratch: how fast the platter catches the hand
const TAU_SCRATCH = 0.004;       // scratch: rate smoothing
const MAX_SCRATCH_RATE = 12;
const NUDGE_TAU = 0.06;          // nudges are spread over roughly this long
const NUDGE_MAX = 0.1;           // and never bend the speed more than 10 %
const SPIN_RATE = -3.2;          // spinback initial speed
const SPIN_TAU = 0.28;
const SPIN_SEC = 1.1;
const GRAIN_SEC = 0.045;         // WSOLA grain (50 % overlap)
const SEARCH_SEC = 0.010;        // WSOLA cross-correlation search radius
const REPORT_SEC = 0.016;

const NORMAL = 0, BRAKE = 1, SPIN = 2;

class DeckProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const sr = sampleRate;
    // Fault-injection hooks for the .dev test pages only (the app never sets processorOptions.testHooks).
    this.testHooks = !!options?.processorOptions?.testHooks;
    this.crash = false; this.hang = false;
    this.L = null; this.R = null; this.N = 0;
    this.srcSR = sr; this.srcRatio = 1;

    // transport / motion
    this.pos = 0; this.ghost = 0;
    this.playing = false; this.frozen = true; this.amp = 0; this.ampStep = 1 / (FADE_SEC * sr);
    this.tempo = 1; this.dir = 1; this.keylock = false; this.shift = 1;
    this.rate = 0;
    this.kTempo = coef(TAU_TEMPO, sr); this.kMotor = coef(TAU_MOTOR, sr); this.kScratch = coef(TAU_SCRATCH, sr);
    this.k = this.kTempo;
    this.scratching = false; this.scratchTarget = 0;
    this.motion = NORMAL; this.motionT = 0; this.motionLen = 0; this.motionRate0 = 0;
    this.nudgeLeft = 0;
    this.pendingJump = null;       // jump requested while fading out: applied once silent

    // loop
    this.loopOn = false; this.loopIn = 0; this.loopOut = 0; this.loopLen = 0; this.seam = 0;
    this.slipHold = false;

    // jump crossfade
    const xn = Math.round(XF_SEC * sr);
    this.xfLen = xn; this.xfPos = xn;
    this.tailL = new Float32Array(xn); this.tailR = new Float32Array(xn);
    this.tmpL = new Float32Array(xn); this.tmpR = new Float32Array(xn);
    this.xfPowIn = new Float32Array(xn); this.xfPowOut = new Float32Array(xn);
    this.xfLinIn = new Float32Array(xn); this.xfLinOut = new Float32Array(xn);
    for (let i = 0; i < xn; i++) {
      const u = (i + 0.5) / xn, a = u * Math.PI / 2;
      this.xfPowIn[i] = Math.sin(a); this.xfPowOut[i] = Math.cos(a);
      this.xfLinIn[i] = u; this.xfLinOut[i] = 1 - u;
    }
    this.xfIn = this.xfPowIn; this.xfOut = this.xfPowOut;

    // WSOLA
    const G = 2 * Math.round(GRAIN_SEC * sr / 2), H = G / 2;
    this.G = G; this.H = H;
    this.win = new Float32Array(G);
    for (let i = 0; i < G; i++) this.win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / G); // periodic Hann: sums to 1 at 50 %
    this.olaL = new Float32Array(G); this.olaR = new Float32Array(G);
    this.readyL = new Float32Array(H); this.readyR = new Float32Array(H);
    this.readyIdx = H; this.prevG = 0; this.stretchOn = false;
    this.refStride = 8; this.ref = new Float32Array(Math.ceil(H / this.refStride));

    // reporting
    this.seq = 0; this.tseq = 0;
    this.reportEvery = Math.max(1, Math.round(REPORT_SEC * sr / 128)); this.blocks = 0;
    this.sL = 0; this.sR = 0; // current sample (avoids allocating per read)

    this.port.onmessage = e => this.onMessage(e.data);
  }

  // ---------------------------------------------------------------- messages

  onMessage(m) {
    if (!m || typeof m !== 'object' || !validMessage(m)) return;
    switch (m.type) {
      case 'test:crash': if (this.testHooks) this.crash = true; break;
      case 'test:hang': if (this.testHooks) this.hang = true; break;
      case 'load': {
        this.L = m.L; this.R = m.R instanceof Float32Array && m.R.length === m.L.length ? m.R : m.L; this.N = this.L.length;
        this.srcSR = m.sr; this.srcRatio = m.sr / sampleRate;
        this.pos = 0; this.ghost = 0; this.rate = 0;
        this.playing = false; this.frozen = true; this.amp = 0;
        this.scratching = false; this.motion = NORMAL; this.nudgeLeft = 0; this.pendingJump = null;
        this.loopOn = false; this.slipHold = false; this.stretchOn = false; this.xfPos = this.xfLen;
        this.seq = m.seq;
        break;
      }
      case 'unload':
        this.L = this.R = null; this.N = 0;
        this.playing = false; this.frozen = true; this.amp = 0; this.rate = 0; this.loopOn = false;
        break;
      case 'play':
        this.tseq = m.tseq;
        if (m.on) {
          if (this.motion !== NORMAL) { this.motion = NORMAL; this.k = this.kMotor; }
          this.playing = true;
          if (this.frozen) { this.frozen = false; this.rate = this.dir * this.tempo; this.k = this.kTempo; }
        } else {
          this.playing = false; this.motion = NORMAL;
        }
        break;
      case 'speed':
        this.tempo = m.tempo; this.keylock = !!m.keylock; this.shift = Math.pow(2, (m.shift || 0) / 12);
        break;
      case 'dir': {
        const d = m.reverse ? -1 : 1;
        if (d === this.dir) break;
        this.dir = d;
        // Direction flips are instant (like a CDJ), crossfaded instead of slewed through zero.
        if (!this.frozen && this.playing && !this.scratching && this.motion === NORMAL) {
          this.captureTail(); this.rate = -this.rate;
        }
        break;
      }
      case 'seek':
        this.seq = m.seq;
        this.requestJump(m.pos * this.srcSR, !!m.keepGhost);
        break;
      case 'loop': {
        this.seq = m.seq;
        if (!this.frozen) this.captureTail(true);
        const a = m.in * this.srcSR, b = m.out * this.srcSR;
        this.loopOn = !!m.active && b - a >= 2;
        if (this.loopOn) {
          this.loopIn = a; this.loopOut = b; this.loopLen = b - a;
          this.seam = Math.min(SEAM_SEC * this.srcSR, this.loopLen / 4);
          if (this.pos >= this.loopOut && this.pos >= this.loopIn) {
            this.pos = this.loopIn + (this.pos - this.loopIn) % this.loopLen;
            if (this.stretchOn) this.stretchInit(this.pos);
          }
        }
        break;
      }
      case 'slip':
        this.seq = m.seq;
        if (m.hold && !this.slipHold) { this.slipHold = true; this.ghost = this.pos; }
        else if (!m.hold && this.slipHold) {
          this.slipHold = false;
          if (m.ret) this.requestJump(this.ghost, false);
        }
        break;
      case 'scratch':
        if (m.on && !this.scratching) {
          this.scratching = true; this.scratchTarget = this.pos; this.motion = NORMAL; this.nudgeLeft = 0;
          if (this.frozen) { this.frozen = false; this.rate = 0; }
        } else if (!m.on && this.scratching) {
          this.scratching = false; this.k = this.kMotor;
        }
        break;
      case 'scratchMove':
        if (this.scratching) this.scratchTarget = clampN(this.scratchTarget + m.sec * this.srcSR, 0, this.N);
        break;
      case 'nudge':
        if (this.playing && !this.frozen) this.nudgeLeft += m.sec * this.srcSR;
        break;
      case 'brake':
      case 'spin':
        this.tseq = m.tseq;
        if (!this.playing || this.frozen) break;
        this.motion = m.type === 'brake' ? BRAKE : SPIN;
        this.motionT = 0;
        this.motionLen = Math.max(1, (m.type === 'brake' ? m.sec : SPIN_SEC) * sampleRate);
        this.motionRate0 = m.type === 'brake' ? this.rate : SPIN_RATE * Math.max(0.5, Math.abs(this.tempo));
        break;
    }
  }

  /** Jumps while the deck is fading out wait until it is silent, so the fade plays the old audio. */
  requestJump(p, keepGhost) {
    p = clampN(p, 0, this.N);
    if (!this.frozen && !this.playing && !this.scratching) { this.pendingJump = { p, keepGhost }; return; }
    this.jump(p, keepGhost);
  }

  jump(p, keepGhost) {
    if (!this.frozen) this.captureTail();
    if (this.scratching) this.scratchTarget += p - this.pos;
    this.pos = p;
    if (!keepGhost) this.ghost = p;
    if (this.stretchOn) this.stretchInit(p);
  }

  // ------------------------------------------------------------ sample reads

  /** Map a position that ran past an active loop's out point back into the loop. */
  map(x) {
    return this.loopOn && x >= this.loopOut ? this.loopIn + (x - this.loopIn) % this.loopLen : x;
  }

  /** Hermite-interpolated stereo read at raw source position x into sL/sR. */
  readRaw(x) {
    const L = this.L, R = this.R, N = this.N;
    const i = Math.floor(x), f = x - i;
    let a0, a1, a2, a3, b0, b1, b2, b3;
    if (i >= 1 && i < N - 2) {
      a0 = L[i - 1]; a1 = L[i]; a2 = L[i + 1]; a3 = L[i + 2];
      b0 = R[i - 1]; b1 = R[i]; b2 = R[i + 1]; b3 = R[i + 2];
    } else {
      if (i < -2 || i >= N + 1) { this.sL = 0; this.sR = 0; return; }
      const g = (d, j) => (j >= 0 && j < N ? d[j] : 0);
      a0 = g(L, i - 1); a1 = g(L, i); a2 = g(L, i + 1); a3 = g(L, i + 2);
      b0 = g(R, i - 1); b1 = g(R, i); b2 = g(R, i + 1); b3 = g(R, i + 2);
    }
    this.sL = hermite(a0, a1, a2, a3, f);
    this.sR = hermite(b0, b1, b2, b3, f);
  }

  /** Stereo read with loop mapping and the loop seam crossfade. */
  read(x) {
    x = this.map(x);
    if (this.loopOn && x >= this.loopOut - this.seam && x >= this.loopIn) {
      // Blend into the audio just before loop-in so that reaching loop-out lands exactly on loop-in.
      const t = (x - (this.loopOut - this.seam)) / this.seam;
      this.readRaw(x - this.loopLen);
      const bl = this.sL, br = this.sR;
      this.readRaw(x);
      this.sL += (bl - this.sL) * t; this.sR += (br - this.sR) * t;
      return;
    }
    this.readRaw(x);
  }

  /** Cheap mono read (nearest sample) used by the WSOLA similarity search. */
  mono(x) {
    const i = Math.floor(this.map(x));
    return i >= 0 && i < this.N ? this.L[i] + this.R[i] : 0;
  }

  // ------------------------------------------------------------- WSOLA path

  pitchStep() {
    return (this.keylock ? this.shift : Math.abs(this.rate) * this.shift) * this.srcRatio;
  }

  /** Start the stretcher at p with a pre-rolled half grain so output begins at full level. */
  stretchInit(p) {
    this.olaL.fill(0); this.olaR.fill(0);
    const step = this.pitchStep();
    this.prevG = p - this.H * step;
    this.addGrain(this.prevG, step);
    this.shiftOla();
    this.readyIdx = this.H;
  }

  addGrain(g, step) {
    const G = this.G, w = this.win, oL = this.olaL, oR = this.olaR;
    for (let i = 0; i < G; i++) {
      this.read(g + i * step);
      oL[i] += w[i] * this.sL; oR[i] += w[i] * this.sR;
    }
  }

  shiftOla() {
    const H = this.H;
    this.olaL.copyWithin(0, H); this.olaR.copyWithin(0, H);
    this.olaL.fill(0, H); this.olaR.fill(0, H);
  }

  makeGrain() {
    const step = this.pitchStep(), H = this.H;
    const best = this.search(this.pos, this.prevG + H * step, step);
    this.addGrain(best, step);
    this.readyL.set(this.olaL.subarray(0, H)); this.readyR.set(this.olaR.subarray(0, H));
    this.shiftOla();
    this.readyIdx = 0;
    this.prevG = best;
  }

  /**
   * Find the grain start near `target` whose opening best matches the natural
   * continuation of the previous grain (normalised cross-correlation, mono,
   * decimated; coarse pass, a sample-accurate refinement, then a parabolic
   * sub-sample step).
   * Candidates sit on the natural continuation's own sample grid (same fractional
   * part), and the peak is refined below one sample: aligning a fractional target
   * to whole samples left phase errors of up to half a sample at every grain
   * boundary, which held a pure tone at ~35 dB SNR at ±8 % key lock.
   */
  search(target, nat, step) {
    const ref = this.ref, M = ref.length, ds = this.refStride * step;
    let refE = 0;
    for (let j = 0; j < M; j++) { const v = this.mono(nat + j * ds); ref[j] = v; refE += v * v; }
    if (refE < 1e-9) return target; // silence: nothing to align to
    const base = nat + Math.round(target - nat);
    const S = Math.round(SEARCH_SEC * this.srcSR);
    let best = 0, bestS = this.similarity(base, ds) + 1e-6; // slight preference for the exact target
    for (let d = -S; d <= S; d += 6) {
      if (d === 0) continue;
      const s = this.similarity(base + d, ds);
      if (s > bestS) { bestS = s; best = d; }
    }
    const coarse = best;
    for (let d = coarse - 5; d <= coarse + 5; d++) {
      if (d === coarse) continue;
      const s = this.similarity(base + d, ds);
      if (s > bestS) { bestS = s; best = d; }
    }
    // Parabolic interpolation of the similarity peak (full-rate, short window for precision).
    const a = this.simFine(base + best - 1, nat), b = this.simFine(base + best, nat), c = this.simFine(base + best + 1, nat);
    const den = a - 2 * b + c;
    let frac = den < 0 ? 0.5 * (a - c) / den : 0;
    frac = frac > 0.5 ? 0.5 : frac < -0.5 ? -0.5 : frac;
    return base + best + frac;
  }

  /** Full-rate normalised correlation of the candidate at c with the natural continuation at nat (Hermite reads). */
  simFine(c, nat) {
    const n = this.H >> 2;
    let xy = 0, yy = 1e-12;
    for (let j = 0; j < n; j++) {
      this.read(nat + j); const r = this.sL + this.sR;
      this.read(c + j); const v = this.sL + this.sR;
      xy += r * v; yy += v * v;
    }
    return xy / Math.sqrt(yy);
  }

  similarity(c, ds) {
    const ref = this.ref, M = ref.length;
    let xy = 0, yy = 1e-9;
    for (let j = 0; j < M; j++) { const v = this.mono(c + j * ds); xy += ref[j] * v; yy += v * v; }
    return xy / Math.sqrt(yy);
  }

  // ------------------------------------------------------------- rendering

  /**
   * Snapshot what the current path would play next, mixed with any crossfade still in progress.
   * `same`: the new path continues the same audio (equal-gain fade) rather than jumping elsewhere.
   */
  captureTail(same = false) {
    const n = this.xfLen, tL = this.tmpL, tR = this.tmpR;
    if (this.stretchOn) {
      const left = this.H - this.readyIdx;
      for (let k = 0; k < n; k++) {
        if (k < left) { tL[k] = this.readyL[this.readyIdx + k]; tR[k] = this.readyR[this.readyIdx + k]; }
        else { const j = k - left; tL[k] = j < this.G ? this.olaL[j] : 0; tR[k] = j < this.G ? this.olaR[j] : 0; }
      }
    } else {
      const adv = this.rate * this.srcRatio;
      for (let k = 0; k < n; k++) { this.read(this.pos + k * adv); tL[k] = this.sL; tR[k] = this.sR; }
    }
    for (let k = 0, p = this.xfPos; k < n && p < n; k++, p++) {
      tL[k] = tL[k] * this.xfIn[p] + this.tailL[p] * this.xfOut[p];
      tR[k] = tR[k] * this.xfIn[p] + this.tailR[p] * this.xfOut[p];
    }
    this.tailL.set(tL); this.tailR.set(tR);
    this.xfPos = 0;
    this.xfIn = same ? this.xfLinIn : this.xfPowIn; this.xfOut = same ? this.xfLinOut : this.xfPowOut;
  }

  /** Pick direct or stretch path for this block; switching is crossfaded. */
  choosePath() {
    const want = (this.keylock || this.shift !== 1) && !this.scratching &&
      this.motion === NORMAL && this.rate > 0.05;
    if (want === this.stretchOn) return;
    if (!this.frozen && this.amp > 0) this.captureTail(true);
    this.stretchOn = want;
    if (want) this.stretchInit(this.pos);
  }

  stopMotion(reason) {
    this.playing = false; this.motion = NORMAL;
    this.port.postMessage({ type: 'stopped', tseq: this.tseq, reason });
  }

  /** Advance the speed model by one output sample. */
  stepRate() {
    if (this.scratching) {
      let want = (this.scratchTarget - this.pos) / (this.srcRatio * TAU_FOLLOW * sampleRate);
      want = want > MAX_SCRATCH_RATE ? MAX_SCRATCH_RATE : want < -MAX_SCRATCH_RATE ? -MAX_SCRATCH_RATE : want;
      this.rate += (want - this.rate) * this.kScratch;
    } else if (this.motion === BRAKE) {
      this.motionT++;
      this.rate = this.motionRate0 * (1 - this.motionT / this.motionLen);
      if (this.motionT >= this.motionLen) { this.rate = 0; this.stopMotion('brake'); }
    } else if (this.motion === SPIN) {
      this.motionT++;
      this.rate = this.motionRate0 * Math.exp(-this.motionT / (SPIN_TAU * sampleRate));
      if (this.motionT >= this.motionLen) { this.rate = 0; this.stopMotion('spin'); }
    } else if (this.playing) {
      let target = this.dir * this.tempo;
      if (this.nudgeLeft !== 0) {
        let nr = this.nudgeLeft / (this.srcRatio * NUDGE_TAU * sampleRate);
        nr = nr > NUDGE_MAX ? NUDGE_MAX : nr < -NUDGE_MAX ? -NUDGE_MAX : nr;
        this.nudgeLeft -= nr * this.srcRatio;
        if (Math.abs(this.nudgeLeft) < 0.5) this.nudgeLeft = 0;
        target += nr;
      }
      this.rate += (target - this.rate) * this.k;
      if (this.k !== this.kTempo && Math.abs(target - this.rate) < 0.003) this.k = this.kTempo;
    }
  }

  /** Render one sample of the current path into sL/sR and advance the clock. */
  step() {
    this.stepRate();
    if (this.stretchOn) {
      if (this.readyIdx >= this.H) this.makeGrain();
      this.sL = this.readyL[this.readyIdx]; this.sR = this.readyR[this.readyIdx]; this.readyIdx++;
    } else {
      this.read(this.pos);
    }

    const prev = this.pos;
    this.pos += this.rate * this.srcRatio;
    if (this.loopOn) {
      if (this.pos >= this.loopOut && prev >= this.loopIn) this.pos = this.loopIn + (this.pos - this.loopIn) % this.loopLen;
      else if (this.pos < this.loopIn && prev >= this.loopIn && prev < this.loopOut) this.pos += this.loopLen;
    }
    if (this.pos >= this.N) {
      this.pos = this.N;
      if (this.scratching) this.rate = Math.min(this.rate, 0);
      else if (this.playing) this.stopMotion('end');
    } else if (this.pos < 0) {
      this.pos = 0;
      if (this.scratching) this.rate = Math.max(this.rate, 0);
      else if (this.playing) this.stopMotion('start');
    }

    if (this.slipHold) {
      if (this.playing) this.ghost = Math.min(this.N, this.ghost + this.tempo * this.srcRatio);
    } else {
      this.ghost = this.pos;
    }
  }

  process(_inputs, outputs) {
    const out = outputs[0], oL = out[0], oR = out[1] || out[0], n = oL.length;
    if (this.crash) throw new Error('test: forced processor crash');
    if (this.hang) { oL.fill(0); if (oR !== oL) oR.fill(0); return true; }
    if (!this.L) { oL.fill(0); if (oR !== oL) oR.fill(0); this.report(n); return true; }

    this.choosePath();
    const xfIn = this.xfIn, xfOut = this.xfOut, xfLen = this.xfLen;
    for (let i = 0; i < n; i++) {
      if (this.frozen) { oL[i] = 0; oR[i] = 0; continue; }
      this.step();
      let l = this.sL, r = this.sR;
      if (this.xfPos < xfLen) {
        const p = this.xfPos++;
        l = l * xfIn[p] + this.tailL[p] * xfOut[p];
        r = r * xfIn[p] + this.tailR[p] * xfOut[p];
      }
      const target = this.playing || this.scratching ? 1 : 0;
      if (this.amp !== target) {
        this.amp = target > this.amp ? Math.min(1, this.amp + this.ampStep) : Math.max(0, this.amp - this.ampStep);
        if (this.amp === 0 && !this.playing && !this.scratching) {
          this.frozen = true; this.rate = 0; this.nudgeLeft = 0; this.xfPos = xfLen;
          if (this.pendingJump) { this.jump(this.pendingJump.p, this.pendingJump.keepGhost); this.pendingJump = null; }
        }
      }
      oL[i] = l * this.amp; oR[i] = r * this.amp;
    }

    // Defensive: a non-finite value must never reach the mixer (it would silence the whole graph).
    let bad = !Number.isFinite(this.pos) || !Number.isFinite(this.rate);
    if (!bad) { let acc = 0; for (let i = 0; i < n; i++) acc += oL[i] + oR[i]; bad = !Number.isFinite(acc); }
    if (bad) {
      this.pos = Number.isFinite(this.pos) ? this.pos : 0; this.rate = 0;
      this.olaL.fill(0); this.olaR.fill(0); this.xfPos = xfLen;
      oL.fill(0); if (oR !== oL) oR.fill(0);
    }
    this.report(n);
    return true;
  }

  report(n) {
    if (++this.blocks < this.reportEvery) return;
    this.blocks = 0;
    const s = this.srcSR;
    this.port.postMessage({
      type: 'pos', seq: this.seq, pos: this.pos / s, ghost: this.ghost / s,
      t: currentTime + n / sampleRate, playing: this.playing, rate: this.frozen ? 0 : this.rate,
    });
  }
}

const fin = x => typeof x === 'number' && Number.isFinite(x);
/** Drop any message whose numbers are not finite (they would poison the play head). */
function validMessage(m) {
  switch (m.type) {
    case 'load': return m.L instanceof Float32Array && m.L.length > 1 && fin(m.sr) && m.sr >= 3000 && m.sr <= 768000;
    case 'speed': return fin(m.tempo) && m.tempo > 0 && m.tempo < 8 && (m.shift == null || fin(m.shift));
    case 'seek': return fin(m.pos);
    case 'loop': return !m.active || (fin(m.in) && fin(m.out));
    case 'scratchMove': case 'nudge': return fin(m.sec);
    case 'brake': return fin(m.sec) && m.sec > 0;
    default: return typeof m.type === 'string';
  }
}

function coef(tau, sr) { return 1 - Math.exp(-1 / (tau * sr)); }
function clampN(x, a, b) { return x < a ? a : x > b ? b : x; }
function hermite(xm1, x0, x1, x2, t) {
  const c1 = 0.5 * (x1 - xm1);
  const c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2;
  const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
  return ((c3 * t + c2) * t + c1) * t + x0;
}

registerProcessor('deck-processor', DeckProcessor);

// ------------------------------------------------------------------ master safety
// Last stage before the speakers: replaces non-finite samples with silence, removes DC
// (one-pole high-pass at ~4 Hz) and, if the output sits pinned at full scale for a second
// (runaway feedback, a stuck DC offset), pulls the level back 9 dB until it calms down.
// With the master limiter on it is also the true brickwall: a 1.5 ms look-ahead peak limiter
// (sliding minimum of the required gain, release smoothing, then a box filter as long as the
// look-ahead, which provably reaches the needed gain before the peak leaves the delay line).
// The DynamicsCompressor in front of it does the musical limiting; on its own it let
// transients through at up to +3 dBFS (four loud decks + echo), which clipped the DAC.
// Reports {type:'safety', nan, peak, pinned, guard, limit /*lowest brickwall gain*/} ~10x a second.

const PIN_LEVEL = 0.995, PIN_SEC = 1.0, CALM_SEC = 3.0, GUARD_DOWN = 0.355; // -9 dB
const LIMIT_CEIL = 0.9661;       // -0.3 dBFS
const LIMIT_LOOKAHEAD_SEC = 0.0015, LIMIT_RELEASE_SEC = 0.06;

class MasterSafety extends AudioWorkletProcessor {
  constructor() {
    super();
    this.x1 = [0, 0]; this.y1 = [0, 0];
    this.R = 1 - 2 * Math.PI * 4 / sampleRate;
    this.Rfast = 1 - 2 * Math.PI * 150 / sampleRate;   // on digital silence: let the blocker's tail die in ~1 ms
    this.nan = 0; this.peak = 0; this.pinnedSamples = 0; this.calmSamples = 0;
    this.guard = 1; this.guardTarget = 1; this.guardStep = 1 / (0.05 * sampleRate);
    this.blocks = 0; this.reportEvery = Math.max(1, Math.round(0.1 * sampleRate / 128));
    this.bypassDc = false;
    // brickwall (state kept even while off so switching it on mid-song is seamless; the delay is constant)
    const D = this.D = Math.max(1, Math.round(LIMIT_LOOKAHEAD_SEC * sampleRate));
    this.limitOn = true;
    this.dlL = new Float32Array(D + 1); this.dlR = new Float32Array(D + 1); this.dw = 0;
    this.qC = D + 2; this.qv = new Float32Array(this.qC); this.qi = new Float64Array(this.qC); this.qh = 0; this.qt = 0;
    this.box = new Float32Array(D).fill(1); this.boxI = 0;
    this.gRel = 1; this.relK = 1 - Math.exp(-1 / (LIMIT_RELEASE_SEC * sampleRate));
    this.n = 0; this.limitMin = 1;
    this.port.onmessage = e => {
      const m = e.data;
      if (m?.type === 'reset') { this.guardTarget = 1; this.pinnedSamples = 0; this.x1 = [0, 0]; this.y1 = [0, 0]; }
      else if (m?.type === 'limit') this.limitOn = !!m.on;
    };
  }

  /** Look-ahead brickwall over the (already DC-blocked) block in oL/oR, in place. */
  brickwall(oL, oR, n) {
    const D = this.D, dlL = this.dlL, dlR = this.dlR, qv = this.qv, qi = this.qi, C = this.qC, box = this.box;
    const on = this.limitOn, relK = this.relK;
    let dw = this.dw, qh = this.qh, qt = this.qt, boxI = this.boxI, gRel = this.gRel, k = this.n, gMin = this.limitMin;
    let sum = 0; for (let j = 0; j < D; j++) sum += box[j];   // exact each block: no float drift
    for (let i = 0; i < n; i++, k++) {
      const xl = oL[i], xr = oR ? oR[i] : xl;
      const a = Math.max(xl < 0 ? -xl : xl, xr < 0 ? -xr : xr);
      const req = on && a > LIMIT_CEIL ? LIMIT_CEIL / a : 1;
      while (qt > qh && qv[(qt - 1) % C] >= req) qt--;
      qv[qt % C] = req; qi[qt % C] = k; qt++;
      while (qi[qh % C] < k - D) qh++;
      const wmin = qv[qh % C];
      gRel = wmin < gRel ? wmin : gRel + (wmin - gRel) * relK;
      if (gRel > 0.999999) gRel = 1;   // exactly transparent once released
      sum += gRel - box[boxI]; box[boxI] = gRel; boxI = boxI + 1 === D ? 0 : boxI + 1;
      let g = sum / D; if (g > 1) g = 1;
      if (g < gMin) gMin = g;
      // delay line: write now, read the sample from D samples ago
      const r = dw + 1 === D + 1 ? 0 : dw + 1;
      dlL[dw] = xl; dlR[dw] = xr;
      const yl = dlL[r] * g, yr = dlR[r] * g;
      dw = r;
      oL[i] = yl; if (oR) oR[i] = yr;
    }
    if (qh > 1e9) { const sh = qh - (qh % C); qh -= sh; qt -= sh; }
    this.dw = dw; this.qh = qh; this.qt = qt; this.boxI = boxI; this.gRel = gRel < 1e-6 ? 1e-6 : gRel; this.n = k; this.limitMin = gMin;
  }

  process(inputs, outputs) {
    const inp = inputs[0], out = outputs[0], n = out[0].length;
    let blockPeak = 0, pinned = true;
    for (let c = 0; c < out.length; c++) {
      const o = out[c], x = inp[c] || inp[0];
      if (!x) { o.fill(0); pinned = false; continue; }
      let x1 = this.x1[c], y1 = this.y1[c];
      if (!Number.isFinite(x1) || !Number.isFinite(y1)) { x1 = 0; y1 = 0; }
      const R = this.R, Rf = this.Rfast;
      for (let i = 0; i < n; i++) {
        let v = x[i];
        if (!Number.isFinite(v)) { v = 0; this.nan++; }
        const a = Math.abs(v);
        let y = v - x1 + (a < 1e-9 ? Rf : R) * y1;
        if (y < 1e-20 && y > -1e-20) y = 0;   // no denormals
        x1 = v; y1 = y;
        if (a > blockPeak) blockPeak = a;
        if (a < PIN_LEVEL) pinned = false;
        o[i] = y;
      }
      this.x1[c] = x1; this.y1[c] = y1;
    }
    if (!inp.length) pinned = false;
    this.brickwall(out[0], out.length > 1 ? out[1] : null, n);
    // Over-level guard.
    if (pinned) { this.pinnedSamples += n; this.calmSamples = 0; } else { this.pinnedSamples = Math.max(0, this.pinnedSamples - n); this.calmSamples += n; }
    if (this.pinnedSamples > PIN_SEC * sampleRate) this.guardTarget = GUARD_DOWN;
    else if (this.guardTarget < 1 && this.calmSamples > CALM_SEC * sampleRate) this.guardTarget = 1;
    if (this.guard !== this.guardTarget || this.guard !== 1) {
      for (let c = 0; c < out.length; c++) {
        const o = out[c];
        let g = this.guard;
        for (let i = 0; i < n; i++) {
          g = g < this.guardTarget ? Math.min(this.guardTarget, g + this.guardStep * 0.1) : Math.max(this.guardTarget, g - this.guardStep);
          o[i] *= g;
        }
        if (c === out.length - 1) this.guard = g;
      }
    }
    if (blockPeak > this.peak) this.peak = blockPeak;
    if (++this.blocks >= this.reportEvery) {
      this.blocks = 0;
      this.port.postMessage({ type: 'safety', nan: this.nan, peak: this.peak, pinned: this.pinnedSamples / sampleRate, guard: this.guard, limit: this.limitMin });
      this.nan = 0; this.peak = 0; this.limitMin = 1;
    }
    return true;
  }
}

registerProcessor('master-safety', MasterSafety);
