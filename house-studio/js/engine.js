/* Warehouse — audio engine: drum synthesis, poly/mono synths, mixer, returns, master chain */
(function () {
  'use strict';
  const HS = window.HS;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const dbToGain = (db) => (db <= -60 ? 0 : Math.pow(10, db / 20));
  HS.mtof = mtof;
  HS.dbToGain = dbToGain;
  HS.clamp = clamp;

  /* ---------- waveshaper curves ---------- */
  const cache = {};
  function driveCurve(amt) {
    const key = 'd' + Math.round(amt * 100);
    if (cache[key]) return cache[key];
    const n = 2048, c = new Float32Array(n), d = 1 + amt * 8, norm = Math.pow(d, 0.5);
    for (let i = 0; i < n; i++) { const u = (i / (n - 1)) * 4 - 2; c[i] = Math.tanh(d * u) / norm; }
    return (cache[key] = c);
  }
  function satCurve() {
    if (cache.sat) return cache.sat;
    const n = 4096, c = new Float32Array(n);
    for (let i = 0; i < n; i++) { const u = (i / (n - 1)) * 8 - 4; c[i] = Math.tanh(u); }
    return (cache.sat = c);
  }
  function clipCurve() {
    if (cache.clip) return cache.clip;
    const n = 4096, c = new Float32Array(n), k = 0.86;
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1, a = Math.abs(x);
      c[i] = a < k ? x : Math.sign(x) * (k + (1 - k) * Math.tanh((a - k) / (1 - k)));
    }
    return (cache.clip = c);
  }

  /* block-rate filter params: envelopes and LFOs do not need per-sample coefficient updates */
  function kRate(b) {
    for (const k of ['frequency', 'Q', 'gain', 'detune']) { try { b[k].automationRate = 'k-rate'; } catch (e) { /* older browsers */ } }
    return b;
  }

  /* DJ-style filter: 0 = low-pass closed, .5 = open, 1 = high-pass closed */
  HS.djFilter = function (x) {
    let lp = 20000, hp = 10, q = 0.7;
    if (x < 0.48) { lp = 60 * Math.pow(20000 / 60, x / 0.48); q = 1.3; }
    else if (x > 0.52) { hp = 10 * Math.pow(9000 / 10, (x - 0.52) / 0.48); q = 1.3; }
    return [lp, hp, q];
  };

  class Engine {
    constructor(ctx, proj, offline) {
      this.ctx = ctx;
      this.proj = proj;
      this.offline = !!offline;
      this.live = new Set();
      this.noise = this.makeNoise();
      this.waves = this.makeWaves();
      this.oh = null;
      this.autoOn = false;
      this.buildMaster();
      this.buildReturns();
      this.ch = {};
      for (const id of HS.CHANNELS) this.ch[id] = this.makeChannel(id);
      this.inst = {};
      for (const id of HS.SYNTHS) this.inst[id] = id === 'vox' ? new Sampler(this, id) : new Synth(this, id);
      this.irKey = '';
      this.voxKey = '';
      this.sync();
    }
    get bpm() { return this.proj.bpm; }

    /* ---------- helpers ---------- */
    bq(type, f, q) { const b = this.ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; kRate(b); return b; }
    gain(v) { const g = this.ctx.createGain(); g.gain.value = v; return g; }
    set(param, v) {
      if (param._v === v) return;
      param._v = v;
      if (this.offline) param.value = v;
      else param.setTargetAtTime(v, this.ctx.currentTime, 0.012);
    }
    track(src) {
      if (this.offline) return src;
      this.live.add(src);
      src.addEventListener('ended', () => this.live.delete(src));
      return src;
    }
    osc(type, f, t, dur) {
      const o = this.ctx.createOscillator();
      o.type = type;
      o.frequency.setValueAtTime(f, t);
      o.start(t);
      o.stop(t + dur);
      return this.track(o);
    }
    noiseSrc(t, dur) {
      const s = this.ctx.createBufferSource();
      s.buffer = this.noise;
      s.loop = true;
      s.start(t, Math.random() * 1.5);
      s.stop(t + dur);
      return this.track(s);
    }
    env(g, t, v, att, dec) {
      const G = g.gain;
      G.setValueAtTime(0, t);
      G.linearRampToValueAtTime(v, t + att);
      G.exponentialRampToValueAtTime(0.0006, t + att + dec);
      G.linearRampToValueAtTime(0, t + att + dec + 0.01);
    }
    makeNoise() {
      const c = this.ctx, len = Math.floor(c.sampleRate * 2), b = c.createBuffer(1, len, c.sampleRate), d = b.getChannelData(0);
      let s = 22222;
      for (let i = 0; i < len; i++) { s = (s * 16807) % 2147483647; d[i] = s / 1073741823.5 - 1; }
      return b;
    }
    makeWaves() {
      const c = this.ctx;
      const mk = (amps, cos) => {
        const re = new Float32Array(amps.length), im = new Float32Array(amps.length);
        amps.forEach((a, i) => { if (cos) re[i] = a; else im[i] = a; });
        return c.createPeriodicWave(re, im);
      };
      const pulse = [0];
      for (let n = 1; n < 48; n++) pulse.push((2 / (n * Math.PI)) * Math.sin(n * Math.PI * 0.25));
      return { organ: mk([0, 1, 0.75, 0.45, 0.5, 0, 0.28, 0, 0.22]), pulse: mk(pulse, true) };
    }

    /* ---------- master, returns, channels ---------- */
    buildMaster() {
      const c = this.ctx, M = (this.M = {});
      M.in = this.gain(1);
      M.hp = this.bq('highpass', 10, 0.7);
      M.lp = this.bq('lowpass', 20000, 0.7);
      M.comp = c.createDynamicsCompressor();
      M.comp.attack.value = 0.012; M.comp.release.value = 0.18; M.comp.knee.value = 8;
      M.makeup = this.gain(1);
      M.satIn = this.gain(1);
      M.sat = c.createWaveShaper(); M.sat.oversample = '2x';
      M.satOut = this.gain(1);
      M.lim = c.createDynamicsCompressor();
      M.lim.threshold.value = -4; M.lim.knee.value = 0; M.lim.ratio.value = 20; M.lim.attack.value = 0.002; M.lim.release.value = 0.07;
      M.limGain = this.gain(1);
      M.clip = c.createWaveShaper(); M.clip.curve = clipCurve(); M.clip.oversample = 'none';
      M.out = this.gain(1);
      [M.in, M.hp, M.lp, M.comp, M.makeup, M.satIn, M.sat, M.satOut, M.lim, M.limGain, M.clip, M.out].reduce((a, b) => (a.connect(b), b));
      M.out.connect(c.destination);
      if (!this.offline) {
        M.ana = c.createAnalyser(); M.ana.fftSize = 4096; M.ana.smoothingTimeConstant = 0.78;
        M.out.connect(M.ana);
        M.split = c.createChannelSplitter(2);
        M.out.connect(M.split);
        M.aL = c.createAnalyser(); M.aR = c.createAnalyser();
        M.aL.fftSize = M.aR.fftSize = 1024;
        M.split.connect(M.aL, 0); M.split.connect(M.aR, 1);
        /* K-weighting (BS.1770 pre-filter + RLB high-pass) feeding the loudness meters */
        M.kSh = c.createBiquadFilter(); M.kSh.type = 'highshelf'; M.kSh.frequency.value = 1681; M.kSh.gain.value = 4;
        M.kHp = c.createBiquadFilter(); M.kHp.type = 'highpass'; M.kHp.frequency.value = 38; M.kHp.Q.value = 0.5;
        M.kSplit = c.createChannelSplitter(2);
        M.kL = c.createAnalyser(); M.kR = c.createAnalyser();
        M.kL.fftSize = M.kR.fftSize = 2048;
        M.out.connect(M.kSh); M.kSh.connect(M.kHp); M.kHp.connect(M.kSplit);
        M.kSplit.connect(M.kL, 0); M.kSplit.connect(M.kR, 1);
        this.metro = this.gain(0.5);
        this.metro.connect(c.destination);
      }
    }
    buildReturns() {
      const c = this.ctx, M = this.M;
      const R = (this.R = {});
      R.in = this.gain(1);
      R.pre = c.createDelay(1);
      R.hp = this.bq('highpass', 220, 0.7);
      R.conv = c.createConvolver();
      R.lp = this.bq('lowpass', 9000, 0.5);
      R.ret = this.gain(0.5);
      [R.in, R.pre, R.hp, R.conv, R.lp, R.ret].reduce((a, b) => (a.connect(b), b));
      R.ret.connect(M.in);
      const D = (this.D = {});
      D.in = this.gain(1);
      D.mono = this.gain(1); D.mono.channelCount = 1; D.mono.channelCountMode = 'explicit';
      D.hp0 = this.bq('highpass', 260, 0.7);
      D.l = c.createDelay(4); D.r = c.createDelay(4);
      D.g1 = this.gain(0.4); D.g2 = this.gain(0.4);
      D.hp = this.bq('highpass', 300, 0.6); D.lp = this.bq('lowpass', 5000, 0.6);
      D.merge = c.createChannelMerger(2);
      D.ret = this.gain(0.4);
      D.in.connect(D.mono).connect(D.hp0).connect(D.l);
      D.l.connect(D.g1).connect(D.r);
      D.r.connect(D.hp).connect(D.lp).connect(D.g2).connect(D.l);
      D.l.connect(D.merge, 0, 0); D.r.connect(D.merge, 0, 1);
      D.merge.connect(D.ret).connect(M.in);
      if (!this.offline) {
        R.ana = c.createAnalyser(); R.ana.fftSize = 512; R.ret.connect(R.ana);
        D.ana = c.createAnalyser(); D.ana.fftSize = 512; D.ret.connect(D.ana);
      }
    }
    makeChannel(id) {
      const c = this.ctx, ch = { id, driveAmt: -1 };
      ch.in = this.gain(1);
      ch.pre = this.gain(1);
      ch.drive = c.createWaveShaper();
      ch.lc = this.bq('highpass', 20, 0.7);
      ch.lo = this.bq('lowshelf', 120, 0.7);
      ch.mid = this.bq('peaking', 1400, 0.8);
      ch.hi = this.bq('highshelf', 7500, 0.7);
      ch.duck = this.gain(1);
      ch.pan = c.createStereoPanner();
      ch.fader = this.gain(1);
      ch.mute = this.gain(1);
      [ch.in, ch.pre, ch.drive, ch.lc, ch.lo, ch.mid, ch.hi, ch.duck, ch.pan, ch.fader, ch.mute].reduce((a, b) => (a.connect(b), b));
      ch.mute.connect(this.M.in);
      ch.sRev = this.gain(0); ch.sDel = this.gain(0);
      ch.mute.connect(ch.sRev).connect(this.R.in);
      ch.mute.connect(ch.sDel).connect(this.D.in);
      if (!this.offline) { ch.ana = c.createAnalyser(); ch.ana.fftSize = 512; ch.mute.connect(ch.ana); }
      return ch;
    }

    buildIR(size, damp) {
      const c = this.ctx, sr = c.sampleRate, secs = 0.7 + size * 4.3, len = Math.floor(sr * secs);
      const buf = c.createBuffer(2, len, sr);
      for (let k = 0; k < 2; k++) {
        const d = buf.getChannelData(k);
        let s = 1234 + k * 777, lp = 0;
        for (let i = 0; i < len; i++) {
          s = (s * 16807) % 2147483647;
          const w = s / 1073741823.5 - 1, t = i / sr;
          const coef = 0.95 - 0.88 * damp * Math.min(1, t / secs * 1.6);
          lp += coef * (w - lp);
          d[i] = lp * Math.exp((-6.9 * t) / secs) * (t < 0.004 ? t / 0.004 : 1);
        }
        for (let e = 0; e < 14; e++) {
          s = (s * 16807) % 2147483647;
          const pos = Math.floor((0.004 + (s / 2147483647) * 0.07) * sr);
          if (pos < len) d[pos] += (0.6 - e * 0.035) * (e % 2 ? -1 : 1);
        }
      }
      return buf;
    }

    /* push project values into the audio graph */
    sync() {
      const P = this.proj, M = this.M, R = this.R, D = this.D;
      const anySolo = HS.CHANNELS.some((id) => P.mixer[id].solo);
      for (const id of HS.CHANNELS) {
        const m = P.mixer[id], ch = this.ch[id];
        this.set(ch.fader.gain, dbToGain(m.vol));
        this.set(ch.pan.pan, m.pan);
        this.set(ch.lc.frequency, m.lc);
        this.set(ch.lo.gain, m.lo);
        this.set(ch.mid.gain, m.mid);
        this.set(ch.hi.gain, m.hi);
        this.set(ch.sRev.gain, m.rev);
        this.set(ch.sDel.gain, m.del);
        this.set(ch.mute.gain, !m.mute && (!anySolo || m.solo) ? 1 : 0);
        const amt = HS.DRUMS.includes(id) ? P.kit[id].drive : P.synths[id] ? P.synths[id].p.drive || 0 : 0;
        if (Math.abs(amt - ch.driveAmt) > 0.004) {
          ch.driveAmt = amt;
          if (amt < 0.01) { ch.drive.curve = null; this.set(ch.pre.gain, 1); }
          else { ch.drive.curve = driveCurve(amt); this.set(ch.pre.gain, 0.5); }
        }
      }
      const ms = P.mixer.master;
      this.set(M.out.gain, dbToGain(ms.vol));
      this.set(M.comp.threshold, -4 - ms.glue * 22);
      this.set(M.comp.ratio, 1.5 + ms.glue * 3);
      this.set(M.makeup.gain, dbToGain(ms.glue * 4));
      if (ms.drive < 0.01) { if (M.sat.curve) M.sat.curve = null; this.set(M.satIn.gain, 1); this.set(M.satOut.gain, 1); }
      else { if (!M.sat.curve) M.sat.curve = satCurve(); this.set(M.satIn.gain, 0.25 * (1 + ms.drive * 3)); this.set(M.satOut.gain, 1 / (1 + ms.drive * 1.2)); }
      this.set(M.limGain.gain, dbToGain(4 + ms.ceil));
      if (!this.autoOn) this.applyFilter(ms.filter);
      const fx = P.fx;
      this.set(R.ret.gain, dbToGain(fx.revRet));
      this.set(R.pre.delayTime, fx.revPre);
      this.set(R.lp.frequency, 16000 * Math.pow(1500 / 16000, fx.revDamp));
      const irKey = fx.revSize.toFixed(2) + '/' + fx.revDamp.toFixed(2);
      if (irKey !== this.irKey) {
        this.irKey = irKey;
        if (this.offline || !R.conv.buffer) R.conv.buffer = this.buildIR(fx.revSize, fx.revDamp);
        else { clearTimeout(this._irT); this._irT = setTimeout(() => (R.conv.buffer = this.buildIR(fx.revSize, fx.revDamp)), 160); }
      }
      const dt = (60 / P.bpm) * HS.DELAY_DIVS[fx.delDiv].b;
      this.set(D.l.delayTime, dt);
      this.set(D.r.delayTime, dt);
      this.set(D.g1.gain, fx.delFb);
      this.set(D.g2.gain, fx.delFb);
      this.set(D.lp.frequency, 1200 * Math.pow(12000 / 1200, fx.delTone));
      this.set(D.ret.gain, dbToGain(fx.delRet));
      for (const id of HS.SYNTHS) this.inst[id].sync();
      const vs = P.synths.vox && P.synths.vox.sample;
      if (vs) {
        const k = HS.voxKey(vs);
        if (k !== this.voxKey) {
          this.voxKey = k;
          HS.voxBuffer(P).then((b) => { if (this.voxKey === k && b) this.setVox(b); });
        }
      } else if (this.voxKey) {
        /* sample removed: the vocal track goes silent */
        this.voxKey = '';
        this.setVox(null);
      }
    }
    /* the vocal sampler plays from this buffer */
    setVox(buf) {
      /* ignore a buffer decoded for a sample that is no longer selected */
      if (buf && buf._vk != null && this.voxKey && buf._vk !== this.voxKey) return;
      if (this.inst.vox) this.inst.vox.setBuffer(buf || null);
    }
    applyFilter(x, t) {
      const [lp, hp, q] = HS.djFilter(x), M = this.M;
      if (t != null) {
        M.lp.frequency.setTargetAtTime(lp, t, 0.03); M.hp.frequency.setTargetAtTime(hp, t, 0.03);
        M.lp.Q.setTargetAtTime(q, t, 0.03); M.hp.Q.setTargetAtTime(q, t, 0.03);
        M.lp.frequency._v = M.hp.frequency._v = M.lp.Q._v = M.hp.Q._v = undefined;
      } else {
        this.set(M.lp.frequency, lp); this.set(M.hp.frequency, hp); this.set(M.lp.Q, q); this.set(M.hp.Q, q);
      }
    }
    autoFilter(x, t) {
      if (x == null) {
        if (this.autoOn) { this.autoOn = false; this.applyFilter(this.proj.mixer.master.filter, t); }
        return;
      }
      this.autoOn = true;
      this.applyFilter(x, t);
    }

    /* ---------- sidechain pump ---------- */
    duck(t) {
      const P = this.proj, depth = P.sc.depth, rel = Math.max(0.03, P.sc.rel);
      for (const id of HS.CHANNELS) {
        const a = P.mixer[id].sc;
        if (!a) continue;
        const g = this.ch[id].duck.gain;
        g.setTargetAtTime(Math.max(0.02, 1 - depth * a), t, 0.0025);
        g.setTargetAtTime(1, t + 0.014, rel * 0.36);
      }
    }

    /* ---------- drums ---------- */
    drum(id, t, vel, out) {
      const k = this.proj.kit[id], v = clamp(vel / 127, 0, 1);
      out = out || this.ch[id].in;
      this[id](t, v, k, out);
    }
    kick(t, v, k, out) {
      const c = this.ctx, base = 50 * Math.pow(2, k.tune / 12), dec = 0.2 + k.dec * 0.9;
      const o = this.osc('sine', base * (3 + k.tone * 5), t, dec + 0.06);
      o.frequency.exponentialRampToValueAtTime(base * 1.5, t + 0.012 + 0.02 * (1 - k.tone));
      o.frequency.exponentialRampToValueAtTime(base, t + 0.07 + 0.06 * k.tone);
      const g = c.createGain(), G = g.gain;
      G.setValueAtTime(0, t);
      G.linearRampToValueAtTime(v, t + 0.0015);
      G.setValueAtTime(v, t + 0.02 + dec * 0.14);
      G.exponentialRampToValueAtTime(0.0008, t + dec);
      G.linearRampToValueAtTime(0, t + dec + 0.02);
      o.connect(g).connect(out);
      if (k.snap > 0.01) {
        const n = this.noiseSrc(t, 0.03), hp = this.bq('highpass', 2200, 0.7), ng = c.createGain();
        this.env(ng, t, v * k.snap * 0.8, 0.0005, 0.012);
        n.connect(hp).connect(ng).connect(out);
        const b = this.osc('triangle', 1800, t, 0.02), bg = c.createGain();
        this.env(bg, t, v * k.snap * 0.25, 0.0005, 0.006);
        b.connect(bg).connect(out);
      }
    }
    clap(t, v, k, out) {
      const c = this.ctx, sp = 0.006 + k.snap * 0.01, dec = 0.12 + k.dec * 0.45, tn = Math.pow(2, k.tune / 12);
      const n = this.noiseSrc(t, dec + sp * 3 + 0.08);
      const hp = this.bq('highpass', 650 * tn, 0.7), bp = this.bq('bandpass', (950 + k.tone * 1000) * tn, 1.1);
      const g = c.createGain(), G = g.gain;
      G.setValueAtTime(0, t);
      for (let i = 0; i < 3; i++) {
        const tb = t + i * sp;
        G.setValueAtTime(v * (i === 0 ? 1.6 : 2), tb);
        G.exponentialRampToValueAtTime(v * 0.2, tb + sp * 0.9);
      }
      const tt = t + 3 * sp;
      G.setValueAtTime(v * 1.7, tt);
      G.exponentialRampToValueAtTime(0.001, tt + dec);
      G.linearRampToValueAtTime(0, tt + dec + 0.01);
      n.connect(hp).connect(bp).connect(g).connect(out);
    }
    snare(t, v, k, out) {
      const c = this.ctx, f = 185 * Math.pow(2, k.tune / 12), dec = 0.1 + k.dec * 0.35;
      const o = this.osc('triangle', f * 1.3, t, 0.3);
      o.frequency.exponentialRampToValueAtTime(f, t + 0.04);
      const og = c.createGain();
      this.env(og, t, v * (1 - k.snap * 0.45), 0.001, 0.09 + k.dec * 0.06);
      o.connect(og).connect(out);
      const o2 = this.osc('sine', f * 1.86, t, 0.2), og2 = c.createGain();
      this.env(og2, t, v * 0.35, 0.001, 0.05);
      o2.connect(og2).connect(out);
      const n = this.noiseSrc(t, dec + 0.05), hp = this.bq('highpass', 1400, 0.7), lp = this.bq('lowpass', 4000 + k.tone * 7000, 0.7), ng = c.createGain();
      this.env(ng, t, v * (0.5 + 0.7 * k.snap), 0.001, dec);
      n.connect(hp).connect(lp).connect(ng).connect(out);
    }
    metalBuf(base) {
      const key = Math.round(base * 10);
      this.metalCache = this.metalCache || {};
      if (this.metalCache[key]) return this.metalCache[key];
      const c = this.ctx, sr = c.sampleRate, len = Math.floor(sr * 1.05), b = c.createBuffer(1, len, sr), d = b.getChannelData(0);
      const fr = [1, 1.483, 1.8, 2.546, 2.63, 3.897].map((r) => (base * r) / sr), ph = [0.1, 0.7, 0.33, 0.52, 0.9, 0.21];
      for (let i = 0; i < len; i++) {
        let x = 0;
        for (let j = 0; j < 6; j++) x += ((ph[j] + i * fr[j]) % 1) < 0.5 ? 1 : -1;
        d[i] = x / 6;
      }
      return (this.metalCache[key] = b);
    }
    metal(t, v, k, dec, out) {
      const c = this.ctx, base = 205.3 * Math.pow(2, k.tune / 12) * (1 + k.tone * 0.35);
      const mix = c.createBufferSource();
      mix.buffer = this.metalBuf(base);
      mix.start(t);
      mix.stop(t + dec + 0.05);
      this.track(mix);
      const bp = this.bq('bandpass', 9000 + k.tone * 2500, 0.7), hp = this.bq('highpass', 6500 + k.tone * 2500, 0.7);
      const n = this.noiseSrc(t, dec + 0.05), nh = this.bq('highpass', 8000, 0.7), ng = this.gain(0.3 + k.snap * 1.2);
      const g = c.createGain();
      this.env(g, t, v * 1.4, 0.0008, dec);
      mix.connect(bp).connect(hp);
      n.connect(nh).connect(ng).connect(hp);
      hp.connect(g).connect(out);
      return g;
    }
    chh(t, v, k, out) {
      if (this.oh && this.oh.end > t) { this.oh.choke.gain.setTargetAtTime(0, t, 0.006); this.oh = null; }
      this.metal(t, v, k, 0.03 + k.dec * 0.12, out);
    }
    ohh(t, v, k, out) {
      if (this.oh && this.oh.end > t) this.oh.choke.gain.setTargetAtTime(0, t, 0.006);
      const choke = this.gain(1), dec = 0.15 + k.dec * 0.75;
      this.metal(t, v, k, dec, choke);
      choke.connect(out);
      this.oh = { choke, end: t + dec };
    }
    shk(t, v, k, out) {
      const c = this.ctx, dec = 0.04 + k.dec * 0.17, tn = Math.pow(2, k.tune / 12);
      const n = this.noiseSrc(t, dec + 0.06), bp = this.bq('bandpass', (5200 + k.tone * 3600) * tn, 1.4), hp = this.bq('highpass', 3000, 0.7);
      const g = c.createGain();
      this.env(g, t, v * 1.6, 0.006 + k.snap * 0.016, dec);
      n.connect(bp).connect(hp).connect(g).connect(out);
    }
    rim(t, v, k, out) {
      const c = this.ctx, tn = Math.pow(2, k.tune / 12), dec = 0.015 + k.dec * 0.05;
      const g = c.createGain(), hp = this.bq('highpass', 280, 0.7);
      this.env(g, t, v, 0.0005, dec);
      this.osc('triangle', 1650 * tn * (0.85 + k.tone * 0.3), t, dec + 0.03).connect(g);
      const o2 = this.osc('sine', 480 * tn, t, dec + 0.03), g2 = this.gain(0.7);
      o2.connect(g2).connect(g);
      g.connect(hp).connect(out);
      if (k.snap > 0.05) {
        const n = this.noiseSrc(t, 0.02), nb = this.bq('bandpass', 3500, 1.5), ng = c.createGain();
        this.env(ng, t, v * k.snap, 0.0005, 0.008);
        n.connect(nb).connect(ng).connect(out);
      }
    }
    perc(t, v, k, out) {
      const c = this.ctx, f = 240 * Math.pow(2, k.tune / 12) * (0.8 + k.tone * 0.5), dec = 0.1 + k.dec * 0.4;
      const o = this.osc('sine', f * 1.5, t, dec + 0.05);
      o.frequency.exponentialRampToValueAtTime(f, t + 0.018);
      const g = c.createGain();
      this.env(g, t, v, 0.001, dec);
      o.connect(g).connect(out);
      const o2 = this.osc('sine', f * 2.4, t, 0.08), g2 = c.createGain();
      this.env(g2, t, v * 0.18 * (0.5 + k.tone), 0.001, 0.03);
      o2.connect(g2).connect(out);
      if (k.snap > 0.05) {
        const n = this.noiseSrc(t, 0.03), nb = this.bq('bandpass', 2200, 1.2), ng = c.createGain();
        this.env(ng, t, v * k.snap * 0.9, 0.0005, 0.012);
        n.connect(nb).connect(ng).connect(out);
      }
    }

    /* ride: looped metallic partials for the shimmer, a bell ping on top and a noisy wash */
    ride(t, v, k, out) {
      const c = this.ctx, tn = Math.pow(2, k.tune / 12), dec = 0.35 + k.dec * 1.5;
      const src = c.createBufferSource();
      src.buffer = this.metalBuf(Math.round(330 * tn * (1 + k.tone * 0.25)));
      src.loop = true;
      src.start(t);
      src.stop(t + dec + 0.06);
      this.track(src);
      const bp = this.bq('bandpass', 4200 + k.tone * 3600, 0.8), hp = this.bq('highpass', 2600, 0.7), g = c.createGain();
      this.env(g, t, v * 1.6, 0.001, dec);
      src.connect(bp).connect(hp).connect(g).connect(out);
      const b = this.osc('sine', 2950 * tn * (0.9 + k.tone * 0.2), t, 0.25 + k.dec * 0.45), bg = c.createGain();
      this.env(bg, t, v * 0.2, 0.0008, 0.2 + k.dec * 0.4);
      b.connect(bg).connect(out);
      const n = this.noiseSrc(t, dec * 0.6 + 0.05), nh = this.bq('highpass', 7600, 0.7), ng = c.createGain();
      this.env(ng, t, v * (0.1 + k.snap * 0.5), 0.002, dec * 0.55);
      n.connect(nh).connect(ng).connect(out);
    }
    /* tom: pitched body that drops into its note, plus a stick attack */
    tom(t, v, k, out) {
      const c = this.ctx, f = 105 * Math.pow(2, k.tune / 12) * (0.8 + k.tone * 0.5), dec = 0.14 + k.dec * 0.55;
      const o = this.osc('sine', f * 1.7, t, dec + 0.06);
      o.frequency.exponentialRampToValueAtTime(f, t + 0.05);
      const g = c.createGain();
      this.env(g, t, v, 0.001, dec);
      o.connect(g).connect(out);
      const o2 = this.osc('triangle', f * 2.75, t, 0.09), g2 = c.createGain();
      this.env(g2, t, v * 0.16 * (0.4 + k.tone), 0.001, 0.05);
      o2.connect(g2).connect(out);
      if (k.snap > 0.05) {
        const n = this.noiseSrc(t, 0.05), nb = this.bq('bandpass', 1600 + k.tone * 1400, 0.9), ng = c.createGain();
        this.env(ng, t, v * k.snap * 0.7, 0.0005, 0.03);
        n.connect(nb).connect(ng).connect(out);
      }
    }

    note(tr, pitch, t, te, vel, slide) {
      const s = this.inst[tr];
      s.start(pitch, t, vel, slide).release(te);
    }

    /* ---------- transition FX on the 'fx' channel ---------- */
    fxHit(type, t, barSec) {
      const c = this.ctx, out = this.ch.fx.in, L = Math.max(0.25, barSec || 2);
      const expTo = (prm, v0, v1, t0, t1) => { prm.setValueAtTime(v0, t0); prm.exponentialRampToValueAtTime(v1, t1); };
      if (type === 'R') {
        /* riser: sweeping noise plus a detuned saw climb, peaking into the next downbeat */
        const n = this.noiseSrc(t, L + 0.06), hp = this.bq('highpass', 180, 0.7), bp = this.bq('bandpass', 350, 1.4), g = c.createGain();
        expTo(bp.frequency, 350, 9500, t, t + L);
        expTo(hp.frequency, 180, 1800, t, t + L);
        expTo(g.gain, 0.012, 1.0, t, t + L * 0.98);
        g.gain.linearRampToValueAtTime(0, t + L + 0.03);
        n.connect(hp).connect(bp).connect(g).connect(out);
        const lp = this.bq('lowpass', 500, 2), tg = c.createGain();
        expTo(lp.frequency, 500, 7000, t, t + L);
        expTo(tg.gain, 0.004, 0.15, t, t + L * 0.98);
        tg.gain.linearRampToValueAtTime(0, t + L + 0.03);
        for (const det of [-14, 0, 14]) {
          const o = this.osc('sawtooth', 110, t, L + 0.06);
          o.detune.value = det;
          o.frequency.exponentialRampToValueAtTime(880, t + L);
          o.connect(lp);
        }
        lp.connect(tg).connect(out);
      } else if (type === 'I') {
        /* impact: pitched sub boom, low thump and a long noise crash */
        const o = this.osc('sine', 120, t, 2.2), og = c.createGain();
        o.frequency.exponentialRampToValueAtTime(42, t + 0.4);
        og.gain.setValueAtTime(0, t);
        og.gain.linearRampToValueAtTime(1.0, t + 0.004);
        og.gain.setTargetAtTime(0, t + 0.08, 0.5);
        o.connect(og).connect(out);
        const th = this.noiseSrc(t, 0.4), tl = this.bq('lowpass', 320, 0.9), tg = c.createGain();
        this.env(tg, t, 1.4, 0.002, 0.28);
        th.connect(tl).connect(tg).connect(out);
        const cr = this.noiseSrc(t, 2.4), ch = this.bq('highpass', 2400, 0.7), cl = this.bq('lowpass', 11000, 0.7), cg = c.createGain();
        expTo(cl.frequency, 11000, 3500, t, t + 2.2);
        cg.gain.setValueAtTime(0, t);
        cg.gain.linearRampToValueAtTime(0.6, t + 0.003);
        cg.gain.setTargetAtTime(0, t + 0.02, 0.55);
        cr.connect(ch).connect(cl).connect(cg).connect(out);
      } else if (type === 'D') {
        /* downlifter: falling noise sweep and a dropping tone */
        const n = this.noiseSrc(t, L + 0.06), bp = this.bq('bandpass', 8000, 1.2), g = c.createGain();
        expTo(bp.frequency, 8000, 240, t, t + L);
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(1.0, t + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0005, t + L);
        g.gain.linearRampToValueAtTime(0, t + L + 0.03);
        n.connect(bp).connect(g).connect(out);
        const o = this.osc('sine', 1400, t, L + 0.06), og = c.createGain();
        o.frequency.exponentialRampToValueAtTime(70, t + L);
        og.gain.setValueAtTime(0, t);
        og.gain.linearRampToValueAtTime(0.3, t + 0.01);
        og.gain.exponentialRampToValueAtTime(0.0005, t + L);
        o.connect(og).connect(out);
      }
    }
    click(t, acc) {
      if (!this.metro) return;
      const o = this.osc('sine', acc ? 1760 : 1320, t, 0.06), g = this.ctx.createGain();
      this.env(g, t, acc ? 0.5 : 0.32, 0.001, 0.035);
      o.connect(g).connect(this.metro);
    }

    /* silence everything that is sounding or scheduled */
    stopAll() {
      if (this.offline) return;
      const now = this.ctx.currentTime;
      for (const id of HS.CHANNELS) {
        const G = this.ch[id].in.gain;
        G.cancelScheduledValues(now);
        G.setTargetAtTime(0, now, 0.004);
        G.setValueAtTime(1, now + 0.045);
        const dg = this.ch[id].duck.gain;
        dg.cancelScheduledValues(now);
        dg.setTargetAtTime(1, now, 0.02);
      }
      this.live.forEach((s) => { try { s.stop(now + 0.04); } catch (e) { /* already stopped */ } });
      this.live.clear();
      this.oh = null;
      for (const id of HS.SYNTHS) { this.inst[id].last = null; if (this.inst[id].reset) this.inst[id].reset(); }
      this.autoOn = false;
      const [lp, hp, q] = HS.djFilter(this.proj.mixer.master.filter);
      for (const [prm, val] of [[this.M.lp.frequency, lp], [this.M.hp.frequency, hp], [this.M.lp.Q, q], [this.M.hp.Q, q]]) {
        prm.cancelScheduledValues(now);
        prm.setTargetAtTime(val, now, 0.02);
        prm._v = val;
      }
    }
  }

  /* ---------- subtractive / FM synth with unison, sub, filter env, LFO and chorus ---------- */
  class Synth {
    constructor(E, id) {
      this.E = E; this.id = id;
      const c = E.ctx, dest = E.ch[id].in;
      this.out = E.gain(0.8);
      this.dry = E.gain(1);
      this.wet = E.gain(0);
      this.out.connect(this.dry).connect(dest);
      const mono = E.gain(1);
      mono.channelCount = 1; mono.channelCountMode = 'explicit';
      this.out.connect(mono);
      const merger = c.createChannelMerger(2);
      [0, 1].forEach((i) => {
        const d = c.createDelay(0.05);
        d.delayTime.value = i ? 0.017 : 0.011;
        const l = c.createOscillator(), lg = E.gain(0.0022);
        l.frequency.value = i ? 0.53 : 0.71;
        l.connect(lg).connect(d.delayTime);
        l.start(0);
        mono.connect(d);
        d.connect(merger, 0, i);
      });
      merger.connect(this.wet).connect(dest);
      this.lfo = c.createOscillator();
      this.lfoG = E.gain(0);
      this.lfo.connect(this.lfoG);
      this.lfo.start(0);
      this.last = null;
    }
    get p() { return this.E.proj.synths[this.id].p; }
    sync() {
      const p = this.p, E = this.E;
      E.set(this.out.gain, p.level);
      E.set(this.wet.gain, p.chorus * 0.85);
      E.set(this.dry.gain, 1 - p.chorus * 0.35);
      if (this.lfo.type !== p.lfoW) this.lfo.type = p.lfoW;
      E.set(this.lfo.frequency, E.bpm / 60 / HS.LFO_DIVS[p.lfoR].b);
      E.set(this.lfoG.gain, p.lfoD);
    }
    start(pitch, t, vel, slide) {
      const E = this.E, c = E.ctx, p = this.p;
      const vn = clamp(vel / 127, 0, 1), va = 1 - p.vel + p.vel * vn;
      let from = null, legato = false;
      if (p.mono && this.last) {
        const L = this.last;
        legato = L.end > t - 0.002 || !!slide;
        if (legato) from = L.pitch;
        if (L.stopAt > t) L.cut(t);
      }
      const f = mtof(pitch + p.o1 * 12), f0 = from != null ? mtof(from + p.o1 * 12) : f;
      const gl = legato && p.glide > 0 ? p.glide : 0;
      const mix = E.gain(1), srcs = [], pans = {};
      const panTo = (pan) => {
        if (!pan) return mix;
        const key = pan < 0 ? 'l' : 'r';
        if (!pans[key]) { pans[key] = c.createStereoPanner(); pans[key].pan.value = (pan < 0 ? -1 : 1) * p.width * 0.85; pans[key].connect(mix); }
        return pans[key];
      };
      const setF = (prm, ratio) => {
        if (gl > 0) { prm.setValueAtTime(f0 * ratio, t); prm.setTargetAtTime(f * ratio, t, gl / 3); }
        else prm.setValueAtTime(f * ratio, t);
      };
      const add = (type, ratio, det, gv, pan) => {
        const o = c.createOscillator();
        if (type === 'fm') {
          const mod = c.createOscillator(), mg = c.createGain(), idx = f * p.fmi * (0.35 + 0.65 * va);
          setF(mod.frequency, ratio * p.fmr);
          mg.gain.setValueAtTime(idx, t);
          mg.gain.setTargetAtTime(idx * 0.12, t + 0.004, Math.max(0.02, p.fmd) / 2.5);
          mod.connect(mg).connect(o.frequency);
          srcs.push(mod);
        } else if (type === 'organ' || type === 'pulse') o.setPeriodicWave(E.waves[type]);
        else o.type = type;
        setF(o.frequency, ratio);
        if (det) o.detune.value = det;
        o.connect(E.gain(gv)).connect(panTo(pan));
        srcs.push(o);
      };
      const n = Math.max(1, Math.round(p.uni));
      for (let i = 0; i < n; i++) {
        const u = n > 1 ? (i / (n - 1)) * 2 - 1 : 0;
        add(p.w1, 1, u * p.spread, 0.5 / Math.sqrt(n), u * p.width);
      }
      if (p.mix2 > 0.001) add(p.w2, Math.pow(2, p.semi / 12), p.fine, 0.5 * p.mix2, 0);
      if (p.sub > 0.001) add('sine', 0.5, 0, 0.55 * p.sub, 0);

      const flt = kRate(c.createBiquadFilter());
      flt.type = p.ftype; flt.Q.value = p.res;
      const filters = [flt];
      if (p.slope === 24) { const f2 = kRate(c.createBiquadFilter()); f2.type = p.ftype; f2.Q.value = p.ftype === 'lowpass' ? 0.7 : p.res * 0.5; filters.push(f2); }
      const useLfo = p.lfoD > 0.5;
      const kt = Math.pow(2, (p.kt * (pitch - 60)) / 12);
      const base = clamp(p.cut * kt, 25, 18000);
      const envMul = Math.pow(2, p.fenv * (0.45 + 0.55 * va));
      const peak = clamp(base * envMul, 25, 19000), sus = clamp(base * Math.pow(envMul, p.fs), 25, 19000);
      for (const F of filters) {
        const fr = F.frequency;
        if (legato) fr.setValueAtTime(sus, t);
        else {
          fr.setValueAtTime(base, t);
          fr.exponentialRampToValueAtTime(peak, t + Math.max(0.002, p.fa));
          fr.setTargetAtTime(sus, t + Math.max(0.002, p.fa), Math.max(0.01, p.fd) / 3);
        }
        if (useLfo) this.lfoG.connect(F.detune);
      }
      const amp = c.createGain(), A = amp.gain, pk = va * 0.5;
      const at = legato ? 0.004 : Math.max(0.002, p.a);
      A.setValueAtTime(0, t);
      A.linearRampToValueAtTime(legato ? pk * Math.max(p.s, 0.35) : pk, t + at);
      A.setTargetAtTime(pk * p.s, t + at, Math.max(0.01, p.d) / 3);
      const cut = E.gain(1);
      let node = mix;
      for (const F of filters) node = node.connect(F);
      node.connect(amp).connect(cut).connect(this.out);
      srcs.forEach((o) => { o.start(t); E.track(o); });

      const lfoG = this.lfoG;
      srcs[0].addEventListener('ended', () => {
        if (useLfo) for (const F of filters) { try { lfoG.disconnect(F.detune); } catch (e) { /* gone */ } }
        cut.disconnect();
      });
      const v = {
        pitch, end: Infinity, stopAt: Infinity,
        stop(ts) { if (ts < v.stopAt) { v.stopAt = ts; srcs.forEach((o) => { try { o.stop(ts); } catch (e) { /* ok */ } }); } },
        cut(tc) { cut.gain.setTargetAtTime(0, tc, 0.004); v.stop(tc + 0.05); },
        release: (te) => {
          te = Math.max(te, t + at + 0.005);
          const r = Math.max(0.01, p.r);
          A.setTargetAtTime(0, te, r / 3);
          for (const F of filters) F.frequency.setTargetAtTime(base, te, r / 3);
          v.end = te;
          v.stop(te + r * 1.7 + 0.05);
          return v;
        }
      };
      if (p.mono) this.last = v;
      return v;
    }
  }

  /* ---------- vocal sampler: pitched, sliced or cycled chops with ADSR, filter, glide and time-stretch ---------- */
  class Sampler {
    constructor(E, id) {
      this.E = E; this.id = id;
      this.flt = E.bq('lowpass', 12000, 0.7);
      this.out = E.gain(0.9);
      this.flt.connect(this.out).connect(E.ch[id].in);
      this.buf = null; this.rbuf = null; this.last = null; this.cyc = 0;
    }
    get p() { return this.E.proj.synths[this.id].p; }
    sync() {
      const p = this.p, E = this.E;
      E.set(this.out.gain, p.level);
      E.set(this.flt.frequency, clamp(p.cut, 40, 20000));
      E.set(this.flt.Q, clamp(p.res, 0.1, 20));
    }
    reset() { this.last = null; this.cyc = 0; }
    setBuffer(b) { this.buf = b; this.rbuf = null; }
    reversed() {
      if (this.rbuf || !this.buf) return this.rbuf;
      const b = this.buf, n = b.length, r = new AudioBuffer({ length: n, sampleRate: b.sampleRate, numberOfChannels: 1 });
      const src = b.getChannelData(0), d = r.getChannelData(0);
      for (let i = 0; i < n; i++) d[i] = src[n - 1 - i];
      return (this.rbuf = r);
    }
    start(pitch, t, vel, slide) {
      const E = this.E, c = E.ctx, p = this.p, buf = this.buf;
      const dummy = { pitch, rate: 1, end: t, stopAt: t, stop() {}, cut() {}, release() { return dummy; } };
      if (!buf) return dummy;
      const D = buf.duration, vn = clamp(vel / 127, 0, 1), va = 1 - p.vel + p.vel * vn;
      const r0 = clamp(p.start, 0, 0.99) * D;
      const r1 = Math.max(r0 + 0.01, clamp(p.start + p.len, 0.01, 1) * D);
      let a = r0, b = Math.min(D, r1), semis = pitch - p.root + p.tune;
      if (p.mode === 'slice' || p.mode === 'cycle') {
        const n = Math.max(1, Math.round(p.slices)), w = (b - a) / n;
        let k;
        if (p.mode === 'slice') { k = (((pitch - p.root) % n) + n) % n; semis = p.tune; }
        else { k = this.cyc % n; this.cyc++; }
        a = a + k * w; b = a + w;
      }
      if (p.rev) { const a2 = D - b; b = D - a; a = Math.max(0, a2); }
      const sb = p.rev ? this.reversed() : buf;
      const rate = Math.pow(2, semis / 12);
      let fromRate = null;
      if (p.mono && this.last) {
        const L = this.last;
        if ((L.end > t - 0.002 || slide) && p.glide > 0) fromRate = L.rate;
        if (L.stopAt > t) L.cut(t);
      }
      const gl = Math.max(0.001, p.glide);
      const rateAt = (tt) => (fromRate == null ? rate : rate + (fromRate - rate) * Math.exp(-Math.max(0, tt - t) / (gl / 3)));
      const amp = c.createGain(), A = amp.gain, pk = va * 0.9, at = Math.max(0.001, p.a);
      A.setValueAtTime(0, t);
      A.linearRampToValueAtTime(pk, t + at);
      A.setTargetAtTime(pk * p.s, t + at, Math.max(0.01, p.d) / 3);
      const cut = E.gain(1);
      amp.connect(cut).connect(this.flt);
      const srcs = [];
      const natural = (b - a) / rate;
      const granular = p.mode === 'pitch' && p.hold && p.stretch > 0.01;
      let lastSrc = null, gEnd = t;
      const sp = 1 - clamp(p.stretch, 0, 1) * 0.9;
      const GL = 0.09, HOP = GL / 2;
      /* granular time-stretch: grains at the note pitch, reading forward slowly, freezing at the region end */
      const grains = (until) => {
        while (gEnd < until) {
          const tg = gEnd, rg = rateAt(tg), span = GL * rg;
          let pos = a + (tg - t) * sp;
          if (pos > b - span) pos = Math.max(a, b - span);
          pos = clamp(pos + (Math.random() - 0.5) * 0.008, 0, Math.max(0, D - span));
          const s = c.createBufferSource(), w = c.createGain();
          s.buffer = sb;
          s.playbackRate.value = rg;
          w.gain.setValueAtTime(0, tg);
          w.gain.linearRampToValueAtTime(1, tg + GL / 2);
          w.gain.linearRampToValueAtTime(0, tg + GL);
          s.connect(w).connect(amp);
          s.start(tg, pos, span);
          E.track(s);
          srcs.push(s);
          lastSrc = s;
          gEnd += HOP;
        }
      };
      if (granular) grains(t + Math.max(0.6, Math.min(1.5, natural)));
      else {
        const s = c.createBufferSource();
        s.buffer = sb;
        if (fromRate != null) { s.playbackRate.setValueAtTime(fromRate, t); s.playbackRate.setTargetAtTime(rate, t, gl / 3); }
        else s.playbackRate.setValueAtTime(rate, t);
        s.connect(amp);
        s.start(t, a, b - a);
        E.track(s);
        srcs.push(s);
        lastSrc = s;
        if (!p.hold) A.setTargetAtTime(0, Math.max(t + at, t + natural - 0.014), 0.004);
      }
      const done = () => { try { cut.disconnect(); } catch (e) { /* gone */ } };
      let endSrc = null;
      const watchEnd = () => { if (endSrc) endSrc.onended = null; endSrc = lastSrc; if (endSrc) endSrc.onended = done; };
      watchEnd();
      const v = {
        pitch, rate, end: Infinity, stopAt: granular ? Infinity : t + natural + 0.05,
        stop(ts) { if (ts < v.stopAt) { v.stopAt = ts; srcs.forEach((o) => { try { o.stop(ts); } catch (e) { /* ok */ } }); } },
        cut(tc) { cut.gain.setTargetAtTime(0, tc, 0.004); v.stop(tc + 0.05); },
        release: (te) => {
          te = Math.max(te, t + at + 0.005);
          v.end = te;
          if (!p.hold) return v;
          const r = Math.max(0.01, p.r), tEnd = te + r * 1.7 + 0.05;
          A.setTargetAtTime(0, te, r / 3);
          if (granular) { grains(tEnd); watchEnd(); }
          v.stop(tEnd);
          return v;
        }
      };
      if (p.mono) this.last = v;
      return v;
    }
  }

  HS.Engine = Engine;
  HS.Synth = Synth;
  HS.Sampler = Sampler;

  /* render one drum hit offline for the device waveform */
  HS.renderHit = function (P, id) {
    const sr = 22050, len = Math.floor(sr * 0.9);
    const oc = new OfflineAudioContext(1, len, sr);
    const E = Object.create(Engine.prototype);
    E.ctx = oc; E.proj = P; E.offline = true; E.live = new Set(); E.noise = E.makeNoise(); E.oh = null;
    const out = oc.createGain();
    out.connect(oc.destination);
    E.drum(id, 0.005, 112, out);
    return oc.startRendering();
  };

  /* ---------- generated vocals: formant-synthesised sung phrases (root around C4) ---------- */
  const VOWELS = {
    a: [[800, 80], [1150, 90], [2900, 120], [3900, 130], [4950, 140]],
    E: [[580, 70], [1800, 100], [2550, 120], [3600, 150], [4950, 200]],
    e: [[400, 60], [2000, 100], [2800, 120], [3600, 150], [4950, 200]],
    i: [[290, 60], [2250, 90], [3000, 100], [3900, 120], [4950, 120]],
    o: [[450, 70], [800, 80], [2830, 100], [3800, 130], [4950, 135]],
    O: [[620, 80], [980, 90], [2700, 120], [3700, 130], [4950, 140]],
    u: [[325, 50], [700, 60], [2700, 170], [3800, 180], [4950, 200]]
  };
  /* keyframes: [time, midi, vowel, amp, breath, voiced] — everything glides linearly between frames */
  const PHRASES = {
    ohyeah: { dur: 1.95, voices: [[0, 0, 1, 0]], k: [
      [0, 60, 'o', 0, 0.35, 1], [0.07, 60, 'o', 1, 0.1, 1], [0.42, 60, 'o', 0.9, 0.05, 1], [0.5, 60.5, 'u', 0.55, 0.05, 1],
      [0.56, 62, 'i', 0.5, 0.08, 1], [0.66, 62, 'E', 1, 0.06, 1], [0.98, 61.6, 'E', 0.95, 0.05, 1], [1.2, 60, 'a', 0.9, 0.05, 1],
      [1.6, 60, 'a', 0.75, 0.06, 1], [1.82, 59.7, 'a', 0, 0.2, 1], [1.95, 59.7, 'a', 0, 0, 1]] },
    ahh: { dur: 2.5, voices: [[0, 0, 1, 0], [0.09, 1.7, 0.8, 0.012], [-0.11, 3.1, 0.8, 0.021], [-12, 0.6, 0.3, 0.006]], k: [
      [0, 60, 'a', 0, 0.5, 1], [0.18, 60, 'a', 0.8, 0.12, 1], [0.4, 60, 'a', 1, 0.06, 1], [2.0, 60, 'a', 0.95, 0.06, 1],
      [2.35, 59.8, 'a', 0, 0.15, 1], [2.5, 59.8, 'a', 0, 0, 1]] },
    hey: { dur: 1.5, voices: [[0, 0, 1, 0], [0.15, 2.2, 0.7, 0.011], [-0.2, 4.1, 0.6, 0.019]], k: [
      [0, 64, 'E', 0, 0, 0], [0.015, 64, 'E', 0.7, 1, 0], [0.07, 64, 'E', 1, 0.12, 1], [0.2, 63, 'E', 1, 0.07, 1], [0.3, 61.5, 'i', 0.8, 0.07, 1],
      [0.4, 60.5, 'i', 0, 0.2, 1], [0.7, 62, 'E', 0, 0, 0], [0.715, 62, 'E', 0.7, 1, 0], [0.77, 62, 'E', 1, 0.12, 1], [0.9, 61, 'E', 1, 0.07, 1],
      [1.02, 59.5, 'i', 0.8, 0.07, 1], [1.14, 58, 'i', 0, 0.2, 1], [1.5, 58, 'i', 0, 0, 1]], bursts: [[0.012, 0.05, 3200, 0.5], [0.712, 0.05, 3000, 0.5]] },
    ooh: { dur: 1.85, voices: [[0, 0, 1, 0], [0.08, 2.5, 0.6, 0.015]], k: [
      [0, 60, 'u', 0, 0.3, 1], [0.08, 60, 'u', 1, 0.08, 1], [0.42, 60, 'u', 0.9, 0.06, 1], [0.55, 63, 'i', 0.95, 0.06, 1], [0.95, 63, 'i', 0.9, 0.06, 1],
      [1.08, 60, 'u', 0.95, 0.06, 1], [1.6, 60, 'u', 0.8, 0.06, 1], [1.8, 59.8, 'u', 0, 0.15, 1], [1.85, 59.8, 'u', 0, 0, 1]] },
    whoa: { dur: 1.9, voices: [[0, 0, 1, 0], [-0.1, 1.9, 0.65, 0.014]], k: [
      [0, 63, 'u', 0, 0.3, 1], [0.1, 63, 'u', 0.8, 0.1, 1], [0.25, 62.5, 'o', 1, 0.06, 1], [0.5, 61, 'O', 1, 0.05, 1], [1.3, 60, 'a', 0.9, 0.05, 1],
      [1.7, 59.6, 'a', 0.6, 0.06, 1], [1.88, 59, 'a', 0, 0.2, 1], [1.9, 59, 'a', 0, 0, 1]] }
  };
  function synthVoice(ph, sr, out, det, vph, gain, delay) {
    const K = ph.k, n = out.length, nf = 5;
    const y1 = new Float64Array(nf), y2 = new Float64Array(nf), A = new Float64Array(nf), B = new Float64Array(nf), C = new Float64Array(nf);
    let seg = 0, phase = Math.random(), gPrev = 0, seed = 1 + Math.floor(Math.random() * 99999), drift = 0, hp = 0, hpx = 0;
    const d0 = Math.floor(delay * sr);
    for (let i = 0; i + d0 < n; i++) {
      const t = i / sr;
      while (seg < K.length - 2 && t >= K[seg + 1][0]) seg++;
      const k0 = K[seg], k1 = K[Math.min(seg + 1, K.length - 1)];
      const u = k1[0] > k0[0] ? clamp((t - k0[0]) / (k1[0] - k0[0]), 0, 1) : 0;
      const lerp = (j) => k0[j] + (k1[j] - k0[j]) * u;
      if ((i & 15) === 0) {
        const v0 = VOWELS[k0[2]], v1 = VOWELS[k1[2]];
        for (let f = 0; f < nf; f++) {
          const fr = Math.exp(Math.log(v0[f][0]) + (Math.log(v1[f][0]) - Math.log(v0[f][0])) * u) * 1.06;
          const bw = v0[f][1] + (v1[f][1] - v0[f][1]) * u;
          C[f] = -Math.exp((-2 * Math.PI * bw) / sr);
          B[f] = 2 * Math.exp((-Math.PI * bw) / sr) * Math.cos((2 * Math.PI * fr) / sr);
          A[f] = 1 - B[f] - C[f];
        }
        drift += ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.02 - drift * 0.01;
      }
      const vibAmt = clamp((t - 0.22) / 0.4, 0, 1);
      const midi = lerp(1) + det + drift + 0.2 * vibAmt * Math.sin(2 * Math.PI * 5.3 * t + vph);
      phase += mtof(midi) / sr;
      if (phase >= 1) phase -= 1;
      const Tp = 0.42, Tn = 0.16;
      const g = phase < Tp ? 0.5 * (1 - Math.cos((Math.PI * phase) / Tp)) : phase < Tp + Tn ? Math.cos((Math.PI / 2) * ((phase - Tp) / Tn)) : 0;
      const dg = (g - gPrev) * sr / 600;
      gPrev = g;
      seed = (seed * 16807) % 2147483647;
      const nz = seed / 1073741823.5 - 1;
      const amp = lerp(3), br = lerp(4), vo = lerp(5);
      let x = amp * (vo * dg + br * nz * (0.35 + 0.65 * g) * 0.5);
      for (let f = 0; f < nf; f++) { const yy = A[f] * x + B[f] * y1[f] + C[f] * y2[f]; y2[f] = y1[f]; y1[f] = yy; x = yy; }
      hp = 0.995 * (hp + x - hpx); hpx = x;
      out[i + d0] += hp * gain;
    }
  }
  HS.makeVox = function (kind, sr) {
    sr = sr || 44100;
    const ph = PHRASES[kind] || PHRASES.ohyeah, n = Math.floor(ph.dur * sr);
    const out = new Float32Array(n);
    for (const [det, vph, g, dl] of ph.voices) synthVoice(ph, sr, out, det, vph, g, dl);
    for (const [bt, bd, bf, ba] of ph.bursts || []) {
      /* consonant bursts: short band-limited noise puffs */
      let s1 = 0, s2 = 0, seed = 777;
      const w = (2 * Math.PI * bf) / sr, rr = 0.93, b1 = 2 * rr * Math.cos(w), b2 = -rr * rr;
      const i0 = Math.floor(bt * sr), len = Math.floor(bd * sr);
      for (let i = 0; i < len && i0 + i < n; i++) {
        seed = (seed * 16807) % 2147483647;
        const x = seed / 1073741823.5 - 1, y = x * (1 - rr) + b1 * s1 + b2 * s2;
        s2 = s1; s1 = y;
        out[i0 + i] += y * ba * Math.exp((-i / len) * 4) * 4;
      }
    }
    let pk = 0;
    for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(out[i]));
    const norm = pk > 0 ? 0.89 / pk : 1, fo = Math.floor(sr * 0.01);
    for (let i = 0; i < n; i++) out[i] *= norm * (i < 64 ? i / 64 : 1) * (i > n - fo ? (n - i) / fo : 1);
    const buf = new AudioBuffer({ length: n, sampleRate: sr, numberOfChannels: 1 });
    buf.copyToChannel(out, 0);
    return buf;
  };

  /* ---------- sample storage: base64 16-bit mono WAV inside the project ---------- */
  const VCACHE = new Map();
  HS.voxKey = (s) => (!s ? '' : s.src === 'gen' ? 'gen:' + s.kind : s.src === 'lib' ? 'lib:' + s.id : 'dat:' + (s.data || '').length + ':' + (s.data || '').slice(60, 120) + (s.data || '').slice(-60));
  function b64ToBytes(b64) {
    const bin = atob(b64), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }
  function bytesToB64(u) {
    let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function wavToBuffer(u) {
    const dv = new DataView(u.buffer, u.byteOffset, u.byteLength);
    const tag = (o) => String.fromCharCode(u[o], u[o + 1], u[o + 2], u[o + 3]);
    if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a WAV file');
    let o = 12, nc = 1, sr = 44100, bits = 16, data = null;
    while (o + 8 <= u.length) {
      const id = tag(o), sz = dv.getUint32(o + 4, true);
      if (id === 'fmt ') { nc = dv.getUint16(o + 10, true); sr = dv.getUint32(o + 12, true); bits = dv.getUint16(o + 22, true); }
      else if (id === 'data') { data = [o + 8, Math.min(sz, u.length - o - 8)]; break; }
      o += 8 + sz + (sz & 1);
    }
    if (!data || bits !== 16) throw new Error('Unsupported WAV');
    const frames = Math.floor(data[1] / (2 * nc)), out = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
      let v = 0;
      for (let ch = 0; ch < nc; ch++) v += dv.getInt16(data[0] + (i * nc + ch) * 2, true);
      out[i] = v / nc / 32768;
    }
    const buf = new AudioBuffer({ length: Math.max(1, frames), sampleRate: sr, numberOfChannels: 1 });
    buf.copyToChannel(out, 0);
    return buf;
  }
  function monoWav(f32, sr) {
    const n = f32.length, ab = new ArrayBuffer(44 + n * 2), dv = new DataView(ab);
    const ws = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    ws(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); ws(8, 'WAVE'); ws(12, 'fmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, sr, true);
    dv.setUint32(28, sr * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    ws(36, 'data'); dv.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) { const v = clamp(f32[i], -1, 1); dv.setInt16(44 + i * 2, v < 0 ? v * 32768 : v * 32767, true); }
    return new Uint8Array(ab);
  }
  const cachePut = (k, b) => { if (b) b._vk = k; VCACHE.delete(k); VCACHE.set(k, b); while (VCACHE.size > 24) VCACHE.delete(VCACHE.keys().next().value); };
  /* library clips are MP3: decode once, drop the encoder's leading silence, keep mono */
  let decCtx = null;
  const VPEND = new Map();
  async function decodeLib(id) {
    const e = HS.libEntry && HS.libEntry(id);
    if (!e) throw new Error('Unknown library clip ' + id);
    if (!decCtx) decCtx = new OfflineAudioContext(1, 1, 48000);
    const bytes = b64ToBytes(e.data);
    const dec = await decCtx.decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    const d = dec.getChannelData(0), sr = dec.sampleRate, thr = Math.pow(10, -50 / 20);
    let i0 = 0;
    while (i0 < d.length && Math.abs(d[i0]) < thr) i0++;
    i0 = Math.max(0, i0 - Math.floor(sr * 0.002));
    let i1 = d.length - 1;
    while (i1 > i0 && Math.abs(d[i1]) < thr) i1--;
    const n = Math.max(1, i1 + 1 - i0), out = new Float32Array(n), fi = Math.min(n, Math.floor(sr * 0.002));
    out.set(d.subarray(i0, i0 + n));
    for (let i = 0; i < fi; i++) out[i] *= i / fi;
    const buf = new AudioBuffer({ length: n, sampleRate: sr, numberOfChannels: 1 });
    buf.copyToChannel(out, 0);
    return buf;
  }
  HS.voxBuffer = function (P) {
    const s = P && P.synths && P.synths.vox && P.synths.vox.sample;
    if (!s) return Promise.resolve(null);
    const key = HS.voxKey(s);
    if (VCACHE.has(key)) return Promise.resolve(VCACHE.get(key));
    if (VPEND.has(key)) return VPEND.get(key);
    if (s.src === 'lib') {
      const pr = decodeLib(s.id)
        .then((buf) => { cachePut(key, buf); return buf; })
        .catch((e) => { console.warn('Library vocal could not be decoded', e); return null; })
        .finally(() => VPEND.delete(key));
      VPEND.set(key, pr);
      return pr;
    }
    let buf = null;
    try { buf = s.src === 'gen' ? HS.makeVox(s.kind) : wavToBuffer(b64ToBytes(s.data)); }
    catch (e) { console.warn('Vocal sample could not be read, using the generated one', e); buf = HS.makeVox('ohyeah'); }
    cachePut(key, buf);
    return Promise.resolve(buf);
  };
  /* decode any audio file or recording: mono, trimmed, at most 8 s, 32 kHz, normalised, stored as base64 WAV */
  HS.importSample = async function (arrayBuffer, name, src) {
    const tmp = new OfflineAudioContext(1, 1, 44100);
    const dec = await tmp.decodeAudioData(arrayBuffer.slice(0));
    const nc = dec.numberOfChannels, n = dec.length, m = new Float32Array(n);
    for (let ch = 0; ch < nc; ch++) { const d = dec.getChannelData(ch); for (let i = 0; i < n; i++) m[i] += d[i] / nc; }
    let pk = 0;
    for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(m[i]));
    if (pk < 0.0005) throw new Error('The audio is silent.');
    const thr = Math.max(0.002, pk * 0.02);
    let i0 = 0, i1 = n - 1;
    while (i0 < n && Math.abs(m[i0]) < thr) i0++;
    while (i1 > i0 && Math.abs(m[i1]) < thr) i1--;
    i0 = Math.max(0, i0 - Math.floor(dec.sampleRate * 0.01));
    i1 = Math.min(n, i1 + Math.floor(dec.sampleRate * 0.06));
    i1 = Math.min(i1, i0 + Math.floor(dec.sampleRate * 8));
    const len = Math.max(1, i1 - i0);
    if (len < dec.sampleRate * 0.03) throw new Error('The audio is too short.');
    const SR = 32000, outLen = Math.max(1, Math.ceil((len * SR) / dec.sampleRate));
    const oc = new OfflineAudioContext(1, outLen, SR);
    const b = oc.createBuffer(1, len, dec.sampleRate);
    b.copyToChannel(m.subarray(i0, i0 + len), 0);
    const bs = oc.createBufferSource();
    bs.buffer = b;
    bs.connect(oc.destination);
    bs.start(0);
    const r = await oc.startRendering();
    const d = r.getChannelData(0);
    let p2 = 0;
    for (let i = 0; i < d.length; i++) p2 = Math.max(p2, Math.abs(d[i]));
    const g = p2 > 0 ? 0.89 / p2 : 1, fi = Math.floor(SR * 0.003), fo = Math.floor(SR * 0.01);
    for (let i = 0; i < d.length; i++) d[i] *= g * (i < fi ? i / fi : 1) * (i > d.length - fo ? (d.length - i) / fo : 1);
    const sample = { src: src || 'file', name: name || 'Sample', data: bytesToB64(monoWav(d, SR)) };
    const buf = new AudioBuffer({ length: d.length, sampleRate: SR, numberOfChannels: 1 });
    buf.copyToChannel(d, 0);
    cachePut(HS.voxKey(sample), buf);
    return { sample, buf };
  };
  HS.voxPeaks = function (buf, n) {
    const out = new Float32Array(n);
    if (!buf) return out;
    const d = buf.getChannelData(0), step = d.length / n;
    for (let k = 0; k < n; k++) {
      let mx = 0;
      const a = Math.floor(k * step), b = Math.min(d.length, Math.floor((k + 1) * step) + 1);
      for (let i = a; i < b; i++) { const v = Math.abs(d[i]); if (v > mx) mx = v; }
      out[k] = mx;
    }
    return out;
  };
})();
