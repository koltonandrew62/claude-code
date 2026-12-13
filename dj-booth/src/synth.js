/* DJ Booth — synth.js
 * Synthesized EDM instruments for the Beat Lab, the sampler pads and the controller OSC section.
 * Every voice is a small Web Audio graph scheduled at an exact context time, so the same code runs
 * on the realtime AudioContext and inside OfflineAudioContext renders (any BaseAudioContext).
 *
 *   DJ.synth.play(ctx, dest, voice, time, opts)  → handle { end, stop(time) }   (schedule one hit)
 *   DJ.synth.length(voice, opts)                 → seconds until the hit is silent
 *   DJ.synth.renderOneShot(voice, opts)          → Promise<AudioBuffer>
 *   DJ.synth.renderBatch([{voice, opts}], {sampleRate}) → Promise<[{L, R, length}]>  (packed offline renders)
 *   DJ.synth.osc(ctx, dest, 'noise'|'siren'|'horn'|'laser', param0to1) → { stop(time), set(param0to1) }
 *   DJ.synth.VOICES   voice engines        DJ.synth.SOUNDS  named sounds = voice + params (what a track selects)
 *   DJ.synth.KITS     genre kits: { id: { name, voices: { track: { voice, params, sound } } } }
 * opts: note (MIDI), notes ([MIDI], chords), vel 0..1, dur (s, gate length), pitch (semitones), bpm,
 *       glideFrom (MIDI, slide from a previous note), plus voice specific params (see each voice).
 * Classic script; publishes DJ.synth only. No DOM access, nothing runs at load except definitions.
 */
(function () {
  'use strict';
  const DJ = (window.DJ = window.DJ || {});

  /* ================================================================== *
   * Small helpers
   * ================================================================== */
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
  const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const semi = (st) => Math.pow(2, num(st, 0) / 12);
  /** velocity → amplitude (perceptual curve; accent 1.0, normal 0.8 ≈ −3 dB, ghost 0.35 ≈ −14 dB) */
  const velGain = (v) => Math.pow(clamp(num(v, 1), 0, 1.25), 1.5);
  const noteF = (o, n) => mtof(n + num(o.pitch, 0));
  const notesOf = (o) => (Array.isArray(o.notes) && o.notes.length ? o.notes : [num(o.note, 57)]);

  /** xorshift32 PRNG — deterministic noise and oscillator phases so renders are reproducible */
  function xorshift(seed) {
    let s = (seed >>> 0) || 0x2545f491;
    return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  }
  const phaseRnd = xorshift(0x51ed270b);
  let noiseCursor = 0;

  /* AudioBuffers are not tied to a context, so noise is cached per sample rate and shared by
   * realtime and offline contexts. Mono noise for punchy centred sounds, stereo for wide ones. */
  const noiseCache = new Map();
  function noiseBuffer(ctx, stereo) {
    const key = ctx.sampleRate + (stereo ? 's' : 'm');
    let b = noiseCache.get(key);
    if (!b) {
      const len = Math.round(ctx.sampleRate * 2.5);
      b = ctx.createBuffer(stereo ? 2 : 1, len, ctx.sampleRate);
      for (let c = 0; c < b.numberOfChannels; c++) {
        const r = xorshift(0x9e3779b9 ^ ((c + 1) * 0x85ebca6b)), d = b.getChannelData(c);
        for (let i = 0; i < len; i++) d[i] = r() * 2 - 1;
      }
      noiseCache.set(key, b);
    }
    return b;
  }
  /* PeriodicWaves belong to a context */
  const waveCache = new WeakMap();
  function wave(ctx, name) {
    let m = waveCache.get(ctx);
    if (!m) waveCache.set(ctx, (m = {}));
    if (!m[name]) {
      // 'rise': −cos — an LFO that starts fully closed (−1) and opens towards +1 (wobble basses open on the beat)
      if (name === 'rise') m[name] = ctx.createPeriodicWave(new Float32Array([0, -1]), new Float32Array([0, 0]));
    }
    return m[name];
  }
  /* tanh saturation curves (normalised so a full-scale input stays full scale) */
  const curveCache = new Map();
  function driveCurve(k) {
    k = Math.round(k * 20) / 20;
    let c = curveCache.get(k);
    if (!c) {
      const n = 2048, norm = Math.tanh(k);
      c = new Float32Array(n);
      for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = Math.tanh(k * x) / norm; }
      curveCache.set(k, c);
    }
    return c;
  }

  /* node factories */
  function gain(ctx, v) { const g = ctx.createGain(); g.gain.value = v; return g; }
  function osc(ctx, type, f) {
    const o = ctx.createOscillator();
    if (typeof type === 'string') o.type = type; else o.setPeriodicWave(type);
    o.frequency.value = f;
    return o;
  }
  function filt(ctx, type, f, q, g) {
    const b = ctx.createBiquadFilter();
    b.type = type; b.frequency.value = clamp(f, 10, ctx.sampleRate / 2 - 100);
    if (q != null) b.Q.value = q;
    if (g != null) b.gain.value = g;
    return b;
  }
  function shaper(ctx, drive) {
    const ws = ctx.createWaveShaper();
    ws.curve = driveCurve(1 + Math.max(0, drive) * 4);
    ws.oversample = '2x';
    return ws;
  }
  function chain() {
    for (let i = 0; i < arguments.length - 1; i++) arguments[i].connect(arguments[i + 1]);
    return arguments[arguments.length - 1];
  }
  const nyq = (ctx, f) => clamp(f, 10, ctx.sampleRate / 2 - 200);

  /* ================================================================== *
   * Voice plumbing: every hit gets out (velocity) → choke (for mono/choke groups) → dest
   * ================================================================== */
  function begin(ctx, dest, t, o) {
    const out = gain(ctx, velGain(o.vel) * num(o.gain, 1));
    const choke = gain(ctx, 1);
    out.connect(choke); choke.connect(dest);
    return { ctx, t, o, out, choke, srcs: [], subs: [], end: t };
  }
  /** start/stop a source node and remember it so a choke can stop it early */
  function run(v, node, start, stop) {
    node.start(Math.max(0, start));
    node.stop(Math.max(start + 0.001, stop));
    v.srcs.push(node);
    if (stop > v.end) v.end = stop;
    return node;
  }
  function noiseSrc(v, t, dur, stereo) {
    const s = v.ctx.createBufferSource();
    s.buffer = noiseBuffer(v.ctx, stereo);
    s.loop = true;
    noiseCursor = (noiseCursor + 0.7548776662) % 1;
    s.start(Math.max(0, t), noiseCursor * 2.2);
    s.stop(t + dur);
    v.srcs.push(s);
    if (t + dur > v.end) v.end = t + dur;
    return s;
  }
  function handle(v) {
    let stopped = false;
    return {
      end: v.end,
      /** choke / release: fade out from `at` over `fade` s (default 10 ms: mono basses, open-hat choke; longer for pad release) */
      stop(at, fade) {
        if (stopped) return;
        const now = v.ctx.currentTime || 0;
        at = Math.max(num(at, now), v.t, now);
        if (at >= v.end) return;
        stopped = true;
        const f = clamp(num(fade, 0.01), 0.003, 2);
        const g = v.choke.gain;
        try {
          g.cancelScheduledValues(at);
          g.setValueAtTime(1, at);
          if (f > 0.03) g.setTargetAtTime(0, at, f / 4); else g.linearRampToValueAtTime(0, at + f);
        } catch (e) { /* param busy */ }
        for (const s of v.srcs) { try { s.stop(at + f + 0.005); } catch (e) { /* already stopped */ } }
        for (const h of v.subs) h.stop(at, f);
      },
    };
  }

  /* envelopes */
  /** attack to peak, then exponential fall reaching −60 dB `d` seconds after the peak */
  function envPerc(p, t, peak, a, d) {
    p.setValueAtTime(0, t);
    p.linearRampToValueAtTime(peak, t + a);
    p.setTargetAtTime(0, t + a, Math.max(0.0005, d / 6.9));
  }
  /** ADSR with note-off at t+dur; returns the time the release is inaudible */
  function envAdsr(p, t, peak, a, d, s, r, dur) {
    const off = t + Math.max(dur, a + 0.002);
    p.setValueAtTime(0, t);
    p.linearRampToValueAtTime(peak, t + a);
    if (s < 0.999) p.setTargetAtTime(peak * s, t + a, Math.max(0.001, d / 4));
    p.setTargetAtTime(0, off, Math.max(0.001, r / 6.9));
    return off + r;
  }
  /** filter envelope: jump to peak, glide to base */
  function envFilter(p, ctx, t, base, peak, dec) {
    p.setValueAtTime(nyq(ctx, peak), t);
    p.setTargetAtTime(nyq(ctx, base), t, Math.max(0.001, dec / 3));
  }
  /** oscillator frequency with optional glide from the previous note or a pitch "punch" at the start */
  function setFreq(param, t, f, o, punch, mul) {
    mul = mul || 1;
    if (o.glideFrom != null && isFinite(o.glideFrom)) {
      param.setValueAtTime(mtof(o.glideFrom + num(o.pitch, 0)) * mul, t);
      param.exponentialRampToValueAtTime(f, t + num(o.glide, 0.075));
    } else if (punch) {
      param.setValueAtTime(f * punch[0], t);
      param.setTargetAtTime(f, t, punch[1]);
    } else {
      param.setValueAtTime(f, t);
    }
  }
  /** oscillator stack for one note: layers = [[type, detuneCents, level, freqMul], ...] */
  function oscStack(v, f, t, stop, layers, o, punch, randPhase) {
    const ctx = v.ctx, sum = gain(ctx, 1);
    for (const [type, det, lvl, mul] of layers) {
      const s = osc(ctx, type, f * (mul || 1));
      s.detune.value = det || 0;
      setFreq(s.frequency, t, f * (mul || 1), o, punch, mul);
      const g = gain(ctx, lvl);
      s.connect(g); g.connect(sum);
      run(v, s, randPhase ? t - phaseRnd() / (f * (mul || 1)) : t, stop);
    }
    return sum;
  }
  /** slow vibrato that fades in after `delay` (cents) */
  function vibrato(v, t, stop, oscs, rate, cents, delay) {
    const ctx = v.ctx, lfo = osc(ctx, 'sine', rate), depth = gain(ctx, 0);
    depth.gain.setValueAtTime(0, t);
    depth.gain.setValueAtTime(0, t + delay);
    depth.gain.linearRampToValueAtTime(cents, t + delay + 0.3);
    lfo.connect(depth);
    for (const o of oscs) depth.connect(o.detune);
    run(v, lfo, t, stop);
  }

  /* ================================================================== *
   * VOICES
   * ================================================================== */
  const V = {};

  /* ---------------- drums ---------------- */
  /** Kick: sine with pitch + amp envelopes, click transient, optional EQ punch, saturation, rumble.
   *  params f0 (start Hz), f1 (end Hz; or `tuned` → note), pdec, hold, decay, click 0..1, drive, eq [f,dB,q], lp, rumble, drop */
  V.kick = {
    cat: 'drum', label: 'Kick',
    len: (o) => Math.max(0.004, num(o.hold, 0.03)) + num(o.decay, 0.45) + (o.rumble ? 0.6 : 0) + 0.05,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), p = semi(o.pitch);
      const hold = Math.max(0.004, num(o.hold, 0.03)), decay = num(o.decay, 0.45);
      const f1 = (o.tuned && o.note != null ? mtof(o.note) : num(o.f1, 50)) * p;
      const f0 = Math.max(f1 * 1.5, num(o.f0, 220) * p);
      const end = t + hold + decay + 0.04;
      const body = osc(ctx, 'sine', f0);
      body.frequency.setValueAtTime(f0, t);
      body.frequency.setTargetAtTime(f1, t, num(o.pdec, 0.035) / 3);
      if (o.drop) body.frequency.setTargetAtTime(f1 * (1 - o.drop), t + hold, decay / 2);
      const amp = gain(ctx, 0);
      amp.gain.setValueAtTime(0, t);
      amp.gain.linearRampToValueAtTime(1, t + 0.0012);
      amp.gain.setValueAtTime(1, t + hold);
      amp.gain.setTargetAtTime(0, t + hold, decay / 5);
      body.connect(amp);
      let node = amp;
      if (o.eq) { const pk = filt(ctx, 'peaking', o.eq[0] * p, o.eq[2] || 1, o.eq[1]); node.connect(pk); node = pk; }
      if (o.drive > 0) { const ws = shaper(ctx, o.drive); node.connect(ws); node = ws; }
      chain(node, filt(ctx, 'lowpass', num(o.lp, 9000), 0.6), gain(ctx, num(o.level, 0.9)), v.out);
      run(v, body, t, end);
      if (o.click > 0) {
        const c = o.click;
        const n = noiseSrc(v, t, 0.03, false);
        const ng = gain(ctx, 0); envPerc(ng.gain, t, 0.4 * c, 0.0004, 0.016);
        chain(n, filt(ctx, 'highpass', 1800 * p, 0.6), filt(ctx, 'lowpass', 9500, 0.6), ng, v.out);
        const b = osc(ctx, 'triangle', 2600 * p);
        b.frequency.setValueAtTime(2600 * p, t);
        b.frequency.exponentialRampToValueAtTime(650 * p, t + 0.012);
        const bg = gain(ctx, 0); envPerc(bg.gain, t, 0.28 * c, 0.0003, 0.012);
        chain(b, bg, v.out);
        run(v, b, t, t + 0.03);
      }
      if (o.rumble > 0) {
        // techno rumble: resonant low-passed noise, saturated into a growl that swells after the hit
        const r0 = t + 0.045, rl = 0.55;
        const n = noiseSrc(v, r0, rl, false);
        const g = gain(ctx, 0);
        g.gain.setValueAtTime(0, r0);
        g.gain.linearRampToValueAtTime(0.42 * o.rumble, r0 + 0.07);
        g.gain.setTargetAtTime(0, r0 + 0.09, 0.11);
        chain(n, filt(ctx, 'lowpass', 105 * p, 5), gain(ctx, 7), shaper(ctx, 2.2), filt(ctx, 'lowpass', 230 * p, 0.7), g, v.out);
      }
      return handle(v);
    },
  };

  /** Snare: two detuned triangle bodies + high-passed snappy noise. params tone, snappy, decay, body, crack, drive, clap */
  V.snare = {
    cat: 'drum', label: 'Snare',
    len: (o) => num(o.decay, 0.2) + (o.clap ? 0.25 : 0) + 0.06,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), p = semi(o.pitch), d = num(o.decay, 0.2), tone = num(o.tone, 190) * p;
      v.out.gain.value *= num(o.level, 0.78);
      let bus = v.out;
      if (o.drive > 0) { bus = gain(ctx, 1); chain(bus, shaper(ctx, o.drive), v.out); }
      for (const [mul, lvl] of [[1, 0.6], [1.62, 0.32]]) {
        const b = osc(ctx, 'triangle', tone * mul);
        b.frequency.setValueAtTime(tone * mul * 1.45, t);
        b.frequency.setTargetAtTime(tone * mul, t, 0.007);
        const g = gain(ctx, 0); envPerc(g.gain, t, lvl * num(o.body, 1), 0.0008, d * 0.55);
        chain(b, g, bus);
        run(v, b, t, t + d * 0.6 + 0.02);
      }
      const n = noiseSrc(v, t, d + 0.05, false);
      const ng = gain(ctx, 0); envPerc(ng.gain, t, 0.62 * num(o.snappy, 0.75), 0.0008, d);
      chain(n, filt(ctx, 'highpass', num(o.hp, 1400) * p, 0.7), filt(ctx, 'peaking', 5000 * p, 1, 5), filt(ctx, 'lowpass', 13000, 0.7), ng, bus);
      if (o.crack) {
        const c = noiseSrc(v, t, 0.02, false);
        const cg = gain(ctx, 0); envPerc(cg.gain, t, 0.9 * o.crack, 0.0003, 0.012);
        chain(c, filt(ctx, 'bandpass', 3600 * p, 1.4), cg, bus);
      }
      if (o.clap) v.subs.push(V.clap.play(ctx, bus, t + 0.002, { vel: 1, gain: o.clap * 0.7, tone: 1300, tail: 0.2, pitch: o.pitch }));
      return handle(v);
    },
  };

  /** Clap: three quick band-passed noise bursts then a decaying tail and a short diffuse "room". params tone, q, spread, tail, room, layers */
  V.clap = {
    cat: 'drum', label: 'Clap',
    len: (o) => 3 * num(o.spread, 0.0095) + num(o.tail, 0.22) * 1.5 * Math.max(1, num(o.room, 1) * 0.6) + 0.05,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), p = semi(o.pitch);
      const tone = num(o.tone, 1150) * p, sp = num(o.spread, 0.0095), tail = num(o.tail, 0.22);
      const layers = o.layers === 2 ? [[-0.35, 0.94], [0.35, 1.08]] : [[0, 1]];
      const tt = t + 3 * sp;
      for (const [pan, tm] of layers) {
        const n = noiseSrc(v, t, 3 * sp + tail * 1.3 + 0.02, true);
        const g = gain(ctx, 0);
        for (let i = 0; i < 3; i++) {
          const ti = t + i * sp + (pan > 0 ? 0.0013 : 0);
          g.gain.setValueAtTime(0.85, ti);
          g.gain.setTargetAtTime(0.04, ti + 0.0006, 0.0026);
        }
        g.gain.setValueAtTime(1, tt);
        g.gain.setTargetAtTime(0, tt + 0.0008, tail / 6.9);
        let node = chain(n, filt(ctx, 'bandpass', tone * tm, num(o.q, 1.3)), filt(ctx, 'highpass', 520 * p, 0.7), g, gain(ctx, layers.length > 1 ? 1.25 : 1.95));
        if (pan && ctx.createStereoPanner) { const sp2 = ctx.createStereoPanner(); sp2.pan.value = pan; node.connect(sp2); node = sp2; }
        node.connect(v.out);
      }
      const room = num(o.room, 1);
      if (room > 0) {
        const n2 = noiseSrc(v, tt, tail * 1.5 * Math.max(1, room * 0.6) + 0.02, true);
        const g2 = gain(ctx, 0); envPerc(g2.gain, tt, 0.42 * room, 0.012, tail * 1.4 * Math.max(1, room * 0.6));
        chain(n2, filt(ctx, 'bandpass', tone * 0.85, 0.7), filt(ctx, 'lowpass', 5200, 0.7), g2, v.out);
      }
      return handle(v);
    },
  };

  /* 808/909 style metallic source: six square oscillators at inharmonic ratios → band-pass → high-pass */
  const HAT_RATIOS = [2, 3, 4.16, 5.43, 6.79, 8.21];
  function metal(v, t, dur, fund, bpf, hpf, decay, attack, level, ratios) {
    const ctx = v.ctx, sum = gain(ctx, 1 / 3);
    for (const r of ratios || HAT_RATIOS) run(v, osc(ctx, 'square', fund * r), t, t + dur).connect(sum);
    const g = gain(ctx, 0); envPerc(g.gain, t, level, attack, decay);
    chain(sum, filt(ctx, 'bandpass', nyq(ctx, bpf), 0.8), filt(ctx, 'highpass', nyq(ctx, hpf), 0.7), g, v.out);
  }
  function sizzle(v, t, decay, level, hp) {
    const n = noiseSrc(v, t, decay + 0.02, true);
    const g = gain(v.ctx, 0); envPerc(g.gain, t, level, 0.0006, decay);
    chain(n, filt(v.ctx, 'highpass', nyq(v.ctx, hp), 0.7), g, v.out);
  }
  /** Closed hat. params decay, tone */
  V.chat = {
    cat: 'drum', label: 'Closed hat',
    len: (o) => num(o.decay, 0.05) + 0.03,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), p = semi(o.pitch) * num(o.tone, 1), d = num(o.decay, 0.05);
      metal(v, t, d + 0.03, 40 * p, 10000 * p, 7000 * p, d, 0.0005, 2.4);
      sizzle(v, t, d * 0.8, 0.22, 8500 * p);
      return handle(v);
    },
  };
  /** Open hat (choked by the closed hat in the sequencer). params decay, tone */
  V.ohat = {
    cat: 'drum', label: 'Open hat',
    len: (o) => num(o.decay, 0.34) + 0.04,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), p = semi(o.pitch) * num(o.tone, 1), d = num(o.decay, 0.34);
      metal(v, t, d + 0.04, 40 * p, 9800 * p, 6800 * p, d, 0.0015, 2.1);
      sizzle(v, t, d * 0.9, 0.2, 8000 * p);
      return handle(v);
    },
  };
  /** Ride: brighter metal cluster with a bell ping. params decay, tone */
  V.ride = {
    cat: 'drum', label: 'Ride',
    len: (o) => num(o.decay, 1.3) + 0.05,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), p = semi(o.pitch) * num(o.tone, 1), d = num(o.decay, 1.3);
      metal(v, t, d + 0.05, 61 * p, 8600 * p, 4800 * p, d, 0.001, 1.5, [2, 3.17, 4.16, 5.43, 6.79, 8.21]);
      for (const [f, l] of [[2960, 0.06], [4420, 0.04]]) {
        const b = osc(ctx, 'sine', f * p), g = gain(ctx, 0); envPerc(g.gain, t, l, 0.001, d * 0.6);
        chain(b, g, v.out); run(v, b, t, t + d * 0.6 + 0.02);
      }
      sizzle(v, t, d * 0.7, 0.07, 6000 * p);
      return handle(v);
    },
  };
  /** Crash: noisy wide metal with a slow decay. params decay, tone */
  V.crash = {
    cat: 'drum', label: 'Crash',
    len: (o) => num(o.decay, 1.9) + 0.05,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), p = semi(o.pitch) * num(o.tone, 1), d = num(o.decay, 1.9);
      metal(v, t, d + 0.05, 52 * p, 7600 * p, 4200 * p, d * 0.8, 0.002, 1.2, [2.03, 3.11, 4.47, 5.21, 6.93, 8.67]);
      const n = noiseSrc(v, t, d + 0.04, true);
      const g = gain(ctx, 0); envPerc(g.gain, t, 0.33, 0.003, d);
      chain(n, filt(ctx, 'highpass', 4300 * p, 0.6), filt(ctx, 'peaking', 7500 * p, 1, 4), g, v.out);
      return handle(v);
    },
  };
  /** Tom: pitched sine with a pitch drop + a little noise. params tone (Hz) or note, decay */
  V.tom = {
    cat: 'drum', label: 'Tom',
    len: (o) => num(o.decay, 0.38) + 0.05,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), f = (o.note != null && o.tuned ? mtof(o.note) : num(o.tone, 130)) * semi(o.pitch), d = num(o.decay, 0.38);
      const b = osc(ctx, 'sine', f);
      b.frequency.setValueAtTime(f * 1.7, t); b.frequency.setTargetAtTime(f, t, 0.018);
      const g = gain(ctx, 0); envPerc(g.gain, t, 0.8, 0.001, d);
      chain(b, g, shaper(ctx, 0.3), v.out); run(v, b, t, t + d + 0.03);
      const n = noiseSrc(v, t, 0.06, false), ng = gain(ctx, 0); envPerc(ng.gain, t, 0.22, 0.0005, 0.05);
      chain(n, filt(ctx, 'bandpass', f * 6, 1), ng, v.out);
      return handle(v);
    },
  };
  /** Rimshot: short resonant click. */
  V.rim = {
    cat: 'drum', label: 'Rim',
    len: () => 0.08,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), p = semi(o.pitch) * num(o.tone, 1);
      const sum = gain(ctx, 1);
      for (const [type, f, l] of [['triangle', 1720, 0.8], ['square', 480, 0.35]]) run(v, osc(ctx, type, f * p), t, t + 0.06).connect(gain(ctx, l)).connect(sum);
      const g = gain(ctx, 0); envPerc(g.gain, t, 1, 0.0003, 0.045);
      chain(sum, filt(ctx, 'bandpass', 1900 * p, 2.2), filt(ctx, 'highpass', 300, 0.7), g, gain(ctx, 1.15), v.out);
      const n = noiseSrc(v, t, 0.02, false), ng = gain(ctx, 0); envPerc(ng.gain, t, 0.5, 0.0002, 0.01);
      chain(n, filt(ctx, 'highpass', 3000, 0.7), ng, v.out);
      return handle(v);
    },
  };
  /** Shaker: soft-attack high-passed noise */
  V.shaker = {
    cat: 'drum', label: 'Shaker',
    len: (o) => num(o.decay, 0.09) + 0.03,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), p = semi(o.pitch), d = num(o.decay, 0.09);
      const n = noiseSrc(v, t, d + 0.02, true);
      const g = gain(ctx, 0); envPerc(g.gain, t, 0.75, 0.012, d);
      chain(n, filt(ctx, 'bandpass', 7200 * p, 0.9), filt(ctx, 'highpass', 4800 * p, 0.7), g, v.out);
      return handle(v);
    },
  };
  /** 808 cowbell: two square waves into a band-pass with a two-stage decay */
  V.cowbell = {
    cat: 'drum', label: 'Cowbell',
    len: () => 0.42,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), p = semi(o.pitch), sum = gain(ctx, 0.5);
      for (const f of [540, 800]) run(v, osc(ctx, 'square', f * p), t, t + 0.4).connect(sum);
      const g = gain(ctx, 0);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(1, t + 0.001);
      g.gain.setTargetAtTime(0.32, t + 0.001, 0.012); g.gain.setTargetAtTime(0, t + 0.04, 0.09);
      chain(sum, filt(ctx, 'bandpass', 2640 * p, 1.6), filt(ctx, 'highpass', 600, 0.7), g, gain(ctx, 1.6), v.out);
      return handle(v);
    },
  };
  /** Hand percussion. params kind: conga | bongo | clave | wood | squeak (club "bed squeak") */
  const PERC_KIND = {
    conga: { f: 210, drop: 1.25, d: 0.22, n: 0.18, wave: 'sine' },
    bongo: { f: 390, drop: 1.2, d: 0.14, n: 0.15, wave: 'sine' },
    clave: { f: 2450, drop: 1, d: 0.045, n: 0, wave: 'sine' },
    wood: { f: 920, drop: 1.05, d: 0.06, n: 0.05, wave: 'triangle' },
    squeak: { f: 1050, drop: 0.72, d: 0.13, n: 0, wave: 'triangle' },
  };
  V.perc = {
    cat: 'drum', label: 'Perc',
    len: (o) => (PERC_KIND[o.kind] || PERC_KIND.conga).d + 0.06,
    play(ctx, dest, t, o) {
      const k = PERC_KIND[o.kind] || PERC_KIND.conga, v = begin(ctx, dest, t, o);
      const f = k.f * semi(o.pitch) * num(o.tone, 1);
      const b = osc(ctx, k.wave, f);
      b.frequency.setValueAtTime(f * k.drop, t);
      if (o.kind === 'squeak') b.frequency.linearRampToValueAtTime(f, t + 0.1);
      else b.frequency.setTargetAtTime(f, t, 0.008);
      const g = gain(ctx, 0); envPerc(g.gain, t, 0.9, o.kind === 'squeak' ? 0.012 : 0.0006, k.d);
      chain(b, g, v.out); run(v, b, t, t + k.d + 0.03);
      if (k.n) {
        const n = noiseSrc(v, t, 0.04, false), ng = gain(ctx, 0); envPerc(ng.gain, t, k.n, 0.0004, 0.03);
        chain(n, filt(ctx, 'bandpass', f * 4, 1.2), ng, v.out);
      }
      return handle(v);
    },
  };

  /* ---------------- basses ---------------- */
  /** 808 bass: sine with a pitch punch (or glide from the previous note), long decay, saturation. params decay, drive, punch, lp */
  V.bass808 = {
    cat: 'bass', mono: true, label: '808',
    len: (o) => Math.min(num(o.dur, 0.5), num(o.decay, 1.8) * 1.1) + 0.12,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), dur = num(o.dur, 0.5), f = noteF(o, num(o.note, 33)), decay = num(o.decay, 1.8);
      const s = osc(ctx, 'sine', f);
      setFreq(s.frequency, t, f, o, [num(o.punch, 2.1), 0.011]);
      const amp = gain(ctx, 0);
      amp.gain.setValueAtTime(0, t);
      amp.gain.linearRampToValueAtTime(1, t + 0.003);
      amp.gain.setTargetAtTime(0, t + 0.003, decay / 6.9);
      amp.gain.setTargetAtTime(0, t + Math.max(0.01, dur), 0.022);
      chain(s, amp, shaper(ctx, num(o.drive, 0.7)), filt(ctx, 'lowpass', num(o.lp, 1500), 0.5), gain(ctx, num(o.level, 0.82)), v.out);
      run(v, s, t, t + Math.min(dur, decay * 1.1) + 0.11);
      return handle(v);
    },
  };
  /** Reese: two detuned saws (+ octave bite) through a low-pass, saturated, with a clean sub. params detune, cut, env, fdec, res, drive, sub, a, r, lfo */
  V.reese = {
    cat: 'bass', mono: true, label: 'Reese',
    len: (o) => num(o.dur, 0.5) + num(o.r, 0.08) + 0.03,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), dur = num(o.dur, 0.5), f = noteF(o, num(o.note, 33)), det = num(o.detune, 18);
      const stop = t + dur + num(o.r, 0.08) + 0.02;
      const saws = oscStack(v, f, t, stop, [['sawtooth', -det, 0.5], ['sawtooth', det, 0.5], ['sawtooth', det * 0.4, 0.2, 2]], o, null, true);
      const cut = num(o.cut, 650);
      const lp = filt(ctx, 'lowpass', cut, num(o.res, 1.2));
      envFilter(lp.frequency, ctx, t, cut, cut + num(o.env, 500), num(o.fdec, 0.25));
      if (o.lfo) {
        const l = osc(ctx, 'sine', o.lfo), lg = gain(ctx, num(o.lfoDepth, 700));
        chain(l, lg, lp.detune); run(v, l, t, stop);
      }
      const amp = gain(ctx, 0); envAdsr(amp.gain, t, 1, num(o.a, 0.006), 0.1, 1, num(o.r, 0.08), dur);
      chain(saws, lp, shaper(ctx, num(o.drive, 0.8)), gain(ctx, 0.55), amp);
      const sub = oscStack(v, f, t, stop, [['sine', 0, num(o.sub, 0.55)]], o);
      sub.connect(amp);
      chain(amp, gain(ctx, num(o.level, 0.85)), v.out);
      return handle(v);
    },
  };
  /** Sub: pure sine (+ a touch of 2nd harmonic for small speakers). params a, r */
  V.sub = {
    cat: 'bass', mono: true, label: 'Sub',
    len: (o) => num(o.dur, 0.5) + num(o.r, 0.06) + 0.02,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), dur = num(o.dur, 0.5), f = noteF(o, num(o.note, 33));
      const stop = t + dur + num(o.r, 0.06) + 0.01;
      const s = oscStack(v, f, t, stop, [['sine', 0, 0.9], ['sine', 0, num(o.harm, 0.12), 2]], o);
      const amp = gain(ctx, 0); envAdsr(amp.gain, t, 1, num(o.a, 0.008), 0.05, 1, num(o.r, 0.06), dur);
      chain(s, amp, shaper(ctx, num(o.drive, 0.2)), gain(ctx, num(o.level, 0.9)), v.out);
      return handle(v);
    },
  };
  /** House / offbeat bass: saw + square + sub through a resonant low-pass with a pluck envelope. params cut, cutEnd, res, fdec, decay, sustain, drive, saw, sq, subLvl */
  V.housebass = {
    cat: 'bass', mono: true, label: 'Pluck bass',
    len: (o) => num(o.dur, 0.25) + 0.06,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), dur = num(o.dur, 0.25), f = noteF(o, num(o.note, 33));
      const stop = t + dur + 0.05;
      const tone = oscStack(v, f, t, stop, [['sawtooth', -4, num(o.saw, 0.55)], ['square', 4, num(o.sq, 0.3)]], o);
      const lp = filt(ctx, 'lowpass', 300, num(o.res, 4));
      envFilter(lp.frequency, ctx, t, num(o.cutEnd, 280), num(o.cut, 2200), num(o.fdec, 0.14));
      const sub = oscStack(v, f, t, stop, [['sine', 0, num(o.subLvl, 0.6)]], o);
      const amp = gain(ctx, 0); envAdsr(amp.gain, t, 1, 0.003, num(o.decay, 0.16), num(o.sustain, 0.55), 0.035, dur);
      chain(tone, lp, amp);
      sub.connect(amp);
      chain(amp, shaper(ctx, num(o.drive, 0.35)), gain(ctx, num(o.level, 0.8)), v.out);
      return handle(v);
    },
  };
  /** Acid (303 style): saw/square into a resonant 24 dB low-pass with an accent-sensitive envelope and slides. params cut, env, res, fdec, drive, wave */
  V.acid = {
    cat: 'bass', mono: true, label: 'Acid',
    len: (o) => num(o.dur, 0.12) + 0.05,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), dur = num(o.dur, 0.12), f = noteF(o, num(o.note, 33));
      const acc = num(o.vel, 0.8) >= 0.95 ? 1.7 : 1;
      const stop = t + dur + 0.04;
      const s = oscStack(v, f, t, stop, [[o.wave || 'sawtooth', 0, 0.8]], Object.assign({}, o, { glide: 0.055 }));
      const cut = num(o.cut, 320), peak = cut + num(o.env, 2600) * acc;
      const lp1 = filt(ctx, 'lowpass', cut, num(o.res, 13)), lp2 = filt(ctx, 'lowpass', cut, 0.8);
      envFilter(lp1.frequency, ctx, t, cut, peak, num(o.fdec, 0.16) * (acc > 1 ? 0.8 : 1));
      envFilter(lp2.frequency, ctx, t, cut * 1.4, peak * 1.4, num(o.fdec, 0.16));
      const amp = gain(ctx, 0); envAdsr(amp.gain, t, acc > 1 ? 1 : 0.82, 0.002, 0.1, 0.92, 0.02, dur);
      chain(s, lp1, lp2, amp, shaper(ctx, num(o.drive, 1.2)), gain(ctx, num(o.level, 0.62)), v.out);
      return handle(v);
    },
  };
  /** Wobble: saw + square through a low-pass swept by a tempo-synced LFO that opens on the beat, + sub.
   *  params wob (beats per wobble), rate (Hz, overrides), cut, depth, res, drive */
  V.wobble = {
    cat: 'bass', mono: true, label: 'Wobble',
    len: (o) => num(o.dur, 0.5) + 0.06,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), dur = num(o.dur, 0.5), f = noteF(o, num(o.note, 33));
      const stop = t + dur + 0.05;
      const rate = num(o.rate, num(o.bpm, 140) / 60 / num(o.wob, 0.5));
      const tone = oscStack(v, f, t, stop, [['sawtooth', -9, 0.5], ['square', 9, 0.4], ['sawtooth', 0, 0.2, 2]], o, null, true);
      const cut = num(o.cut, 260), depth = num(o.depth, 2200);
      const lp = filt(ctx, 'lowpass', cut + depth / 2, num(o.res, 7));
      const lfo = osc(ctx, wave(ctx, 'rise'), rate), lg = gain(ctx, depth / 2);
      chain(lfo, lg, lp.frequency); run(v, lfo, t, stop);
      const amp = gain(ctx, 0); envAdsr(amp.gain, t, 1, 0.004, 0.1, 1, 0.04, dur);
      chain(tone, lp, shaper(ctx, num(o.drive, 1.4)), gain(ctx, 0.5), amp);
      oscStack(v, f, t, stop, [['sine', 0, num(o.sub, 0.55)]], o).connect(amp);
      chain(amp, gain(ctx, num(o.level, 0.85)), v.out);
      return handle(v);
    },
  };

  /* ---------------- chords / keys ---------------- */
  const SS_7 = [-1, -0.62, -0.31, 0, 0.29, 0.6, 0.97];
  const SS_5 = [-1, -0.45, 0, 0.47, 1];
  /** Supersaw (7 detuned saws per note, spread L/R) with filter envelope.
   *  params voices, detune, cut, env, fdec, res, a, d, s, r, level, wub (beats per sidechain pump) */
  V.supersaw = {
    cat: 'chord', label: 'Supersaw',
    len: (o) => num(o.dur, 0.5) + num(o.r, 0.3) + 0.03,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), notes = notesOf(o), dur = num(o.dur, 0.5), r = num(o.r, 0.3);
      const stop = t + dur + r + 0.02;
      const offs = (o.voices || (notes.length > 3 ? 5 : 7)) >= 7 ? SS_7 : SS_5, det = num(o.detune, 24);
      const per = num(o.level, 0.55) / Math.sqrt(offs.length * notes.length) * 1.2;
      const L = gain(ctx, 1), R = gain(ctx, 1);
      for (const n of notes) {
        const f = noteF(o, n);
        offs.forEach((d, i) => {
          const s = osc(ctx, 'sawtooth', f);
          s.detune.value = d * det;
          setFreq(s.frequency, t, f, o);
          const g = gain(ctx, per);
          s.connect(g);
          if (d === 0) { g.connect(L); g.connect(R); } else g.connect(i % 2 ? L : R);
          run(v, s, t - phaseRnd() / f, stop);
        });
      }
      const merger = ctx.createChannelMerger(2);
      const cut = num(o.cut, 3800), peak = cut + num(o.env, 5000), fdec = num(o.fdec, 0.35);
      [L, R].forEach((bus, ch) => {
        const lp = filt(ctx, 'lowpass', cut, num(o.res, 0.9));
        envFilter(lp.frequency, ctx, t, cut, peak, fdec);
        chain(bus, filt(ctx, 'highpass', 90, 0.7), lp);
        lp.connect(merger, 0, ch);
      });
      const amp = gain(ctx, 0);
      envAdsr(amp.gain, t, 1, num(o.a, 0.005), num(o.d, 0.4), num(o.s, 0.78), r, dur);
      merger.connect(amp);
      let node = amp;
      if (o.wub) {
        // future-bass style pump: duck at every pulse, swell back
        const pg = gain(ctx, 1), per2 = (60 / num(o.bpm, 150)) * o.wub;
        for (let x = t; x < t + dur + r; x += per2) {
          pg.gain.setValueAtTime(0.18, x);
          pg.gain.setTargetAtTime(1, x + 0.01, per2 / 3.2);
        }
        node.connect(pg); node = pg;
      }
      node.connect(v.out);
      return handle(v);
    },
  };
  /** Stab: short punchy chord (rave / dub stab) — 2 saws + square per note, fast filter envelope. params cut, env, fdec, decay, res */
  V.stab = {
    cat: 'chord', label: 'Stab',
    len: (o) => Math.min(num(o.dur, 0.25), num(o.decay, 0.3) * 1.3) + 0.1,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), notes = notesOf(o), dur = num(o.dur, 0.25), decay = num(o.decay, 0.3);
      const stop = t + Math.min(dur, decay * 1.3) + 0.09;
      const sum = gain(ctx, 0.55 / Math.sqrt(notes.length));
      for (const n of notes) oscStack(v, noteF(o, n), t, stop, [['sawtooth', -9, 0.5], ['sawtooth', 9, 0.5], ['square', 0, 0.3, 0.5]], o, null, true).connect(sum);
      const cut = num(o.cut, 900);
      const lp = filt(ctx, 'lowpass', cut, num(o.res, 1.5));
      envFilter(lp.frequency, ctx, t, cut, cut + num(o.env, 5500), num(o.fdec, 0.12));
      const amp = gain(ctx, 0);
      amp.gain.setValueAtTime(0, t); amp.gain.linearRampToValueAtTime(1, t + 0.002);
      amp.gain.setTargetAtTime(0, t + 0.002, decay / 6.9);
      amp.gain.setTargetAtTime(0, t + Math.max(0.01, dur), 0.02);
      chain(sum, lp, amp, shaper(ctx, num(o.drive, 0.4)), gain(ctx, num(o.level, 0.95)), v.out);
      return handle(v);
    },
  };
  /** Pluck: detuned saws with a snappy low-pass envelope and natural decay (chords or arp leads). params cut, env, fdec, decay, res */
  V.pluck = {
    cat: 'chord', label: 'Pluck',
    len: (o) => Math.min(num(o.dur, 0.25) + 0.12, num(o.decay, 0.45) * 1.2) + 0.05,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), notes = notesOf(o), dur = num(o.dur, 0.25), decay = num(o.decay, 0.45);
      const stop = t + Math.min(dur + 0.12, decay * 1.2) + 0.04;
      const L = gain(ctx, 0.6 / Math.sqrt(notes.length)), R = gain(ctx, 0.6 / Math.sqrt(notes.length));
      for (const n of notes) {
        const f = noteF(o, n);
        oscStack(v, f, t, stop, [['sawtooth', -7, 0.6], ['square', 0, 0.18, 0.5]], o, null, true).connect(L);
        oscStack(v, f, t, stop, [['sawtooth', 7, 0.6], ['square', 0, 0.18, 0.5]], o, null, true).connect(R);
      }
      const merger = ctx.createChannelMerger(2), cut = num(o.cut, 420), peak = cut + num(o.env, 5200);
      [L, R].forEach((bus, ch) => {
        const lp = filt(ctx, 'lowpass', cut, num(o.res, 1.6));
        envFilter(lp.frequency, ctx, t, cut, peak, num(o.fdec, 0.14));
        bus.connect(lp); lp.connect(merger, 0, ch);
      });
      const amp = gain(ctx, 0);
      amp.gain.setValueAtTime(0, t); amp.gain.linearRampToValueAtTime(1, t + 0.0015);
      amp.gain.setTargetAtTime(0, t + 0.0015, decay / 6.9);
      amp.gain.setTargetAtTime(0, t + dur + 0.1, 0.03);
      chain(merger, amp, gain(ctx, num(o.level, 1.55)), v.out);
      return handle(v);
    },
  };
  /** Piano-ish stab: additive partials with slight inharmonicity, faster decay for higher partials, hammer noise.
   *  params bright 0..1, decay, trem (Hz tremolo, electric-piano feel) */
  V.piano = {
    cat: 'chord', label: 'Piano',
    len: (o) => Math.min(num(o.dur, 0.3) + 0.25, num(o.decay, 1.6)) + 0.05,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), notes = notesOf(o), dur = num(o.dur, 0.3), decay = num(o.decay, 1.6), br = num(o.bright, 1);
      const stop = t + Math.min(dur + 0.25, decay) + 0.04;
      const sum = gain(ctx, 0.5 / Math.sqrt(notes.length));
      const amps = [1, 0.62 * br + 0.2, 0.45 * br + 0.08, 0.32 * br, 0.22 * br, 0.14 * br];
      for (const n of notes) {
        const f = noteF(o, n);
        amps.forEach((a, k) => {
          if (a <= 0.01) return;
          const h = k + 1, fk = f * h * Math.sqrt(1 + 0.00035 * h * h);
          if (fk > ctx.sampleRate / 2.2) return;
          const s = osc(ctx, 'sine', fk), g = gain(ctx, 0);
          envPerc(g.gain, t, a, 0.0015, decay / (1 + 0.55 * k));
          chain(s, g, sum); run(v, s, t, stop);
        });
      }
      const n = noiseSrc(v, t, 0.03, false), ng = gain(ctx, 0); envPerc(ng.gain, t, 0.12 * br, 0.0005, 0.02);
      chain(n, filt(ctx, 'bandpass', 2400, 1), ng, sum);
      const rel = gain(ctx, 1);
      rel.gain.setValueAtTime(1, t); rel.gain.setTargetAtTime(0, t + Math.max(0.02, dur), 0.07);
      let node = chain(sum, rel);
      if (o.trem) {
        const tg = gain(ctx, 0.82), l = osc(ctx, 'sine', o.trem), lg = gain(ctx, 0.18);
        chain(l, lg, tg.gain); run(v, l, t, stop);
        node = chain(node, tg);
      }
      chain(node, filt(ctx, 'lowpass', 3500 + 7000 * br, 0.6), gain(ctx, num(o.level, 0.7)), v.out);
      return handle(v);
    },
  };
  /** House organ (M1 style): drawbar sines with a percussive click and quick decay to sustain. params bass (true = organ bass) */
  V.organ = {
    cat: 'chord', label: 'Organ',
    len: (o) => num(o.dur, 0.3) + 0.08,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), notes = notesOf(o), dur = num(o.dur, 0.3);
      const stop = t + dur + 0.07;
      const bars = o.bass ? [[1, 1], [2, 0.5], [3, 0.25], [4, 0.2]] : [[0.5, 0.45], [1, 1], [1.5, 0.55], [2, 0.75], [3, 0.38], [4, 0.32]];
      const sum = gain(ctx, 0.42 / Math.sqrt(notes.length * bars.length) * 2);
      const perc = gain(ctx, 0);
      for (const n of notes) {
        const f = noteF(o, n);
        for (const [m, a] of bars) {
          if (f * m > ctx.sampleRate / 2.2) continue;
          const s = osc(ctx, 'sine', f * m);
          setFreq(s.frequency, t, f * m, o, null, m);
          const g = gain(ctx, a);
          chain(s, g, sum); run(v, s, t, stop);
        }
        // percussion: 3rd harmonic "click" that decays fast
        const pc = osc(ctx, 'sine', f * 3); chain(pc, perc); run(v, pc, t, t + 0.25);
      }
      envPerc(perc.gain, t, 0.35 / Math.sqrt(notes.length), 0.001, 0.2);
      const amp = gain(ctx, 0); envAdsr(amp.gain, t, 1, 0.003, 0.12, 0.72, 0.05, dur);
      sum.connect(amp); perc.connect(amp);
      chain(amp, shaper(ctx, o.bass ? 0.5 : 0.25), gain(ctx, num(o.level, o.bass ? 0.9 : 0.85)), v.out);
      return handle(v);
    },
  };

  /* ---------------- leads ---------------- */
  /** Lead: 2 detuned saws + square through a low-pass with envelope, delayed vibrato, glide, optional drive and pitch bend.
   *  params cut, env, fdec, res, drive, detune, sq, wave, a, d, s, r, bend (semitones from above), bendT */
  V.lead = {
    cat: 'lead', mono: true, label: 'Lead',
    len: (o) => num(o.dur, 0.25) + num(o.r, 0.15) + 0.03,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), dur = num(o.dur, 0.25), f = noteF(o, num(o.note, 69)), r = num(o.r, 0.15);
      const stop = t + dur + r + 0.02, det = num(o.detune, 8);
      const w = o.wave || 'sawtooth';
      const layers = [[w, -det, 0.5], [w, det, 0.5], ['square', 0, num(o.sq, 0.25), 0.5]];
      const oscs = [], sum = gain(ctx, 1);
      for (const [type, d, lvl, mul] of layers) {
        const s = osc(ctx, type, f * (mul || 1));
        s.detune.value = d;
        if (o.bend && o.glideFrom == null) {
          s.frequency.setValueAtTime(f * (mul || 1) * semi(o.bend), t);
          s.frequency.exponentialRampToValueAtTime(f * (mul || 1), t + num(o.bendT, 0.08));
        } else setFreq(s.frequency, t, f * (mul || 1), o, null, mul);
        const g = gain(ctx, lvl); chain(s, g, sum);
        run(v, s, t - phaseRnd() / f, stop);
        oscs.push(s);
      }
      vibrato(v, t, stop, oscs, 5.4, num(o.vib, 14), 0.22);
      const cut = num(o.cut, 3200);
      const lp = filt(ctx, 'lowpass', cut, num(o.res, 1.8));
      envFilter(lp.frequency, ctx, t, cut, cut + num(o.env, 3000), num(o.fdec, 0.22));
      const amp = gain(ctx, 0); envAdsr(amp.gain, t, 1, num(o.a, 0.004), num(o.d, 0.2), num(o.s, 0.75), r, dur);
      let node = chain(sum, lp, amp);
      if (o.drive > 0) node = chain(node, shaper(ctx, o.drive), filt(ctx, 'lowpass', 9000, 0.7));
      chain(node, gain(ctx, num(o.level, 0.5)), v.out);
      return handle(v);
    },
  };
  /** FM bell / marimba: sine carrier modulated by a sine at `ratio`, index decays fast. params ratio, index, decay */
  V.bell = {
    cat: 'lead', label: 'Bell',
    len: (o) => num(o.decay, 1.1) + 0.05,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), notes = notesOf(o), decay = num(o.decay, 1.1), ratio = num(o.ratio, 3.5);
      const stop = t + decay + 0.04;
      const sum = gain(ctx, 0.62 / Math.sqrt(notes.length));
      for (const n of notes) {
        const f = noteF(o, n);
        const car = osc(ctx, 'sine', f), mod = osc(ctx, 'sine', f * ratio), mg = gain(ctx, 0);
        mg.gain.setValueAtTime(f * num(o.index, 2.2), t);
        mg.gain.setTargetAtTime(f * 0.15, t, decay / 7);
        chain(mod, mg, car.frequency);
        const g = gain(ctx, 0); envPerc(g.gain, t, 1, 0.001, decay);
        chain(car, g, sum);
        run(v, car, t, stop); run(v, mod, t, stop);
        const h = osc(ctx, 'sine', f * 2), hg = gain(ctx, 0); envPerc(hg.gain, t, 0.12, 0.001, decay * 0.5);
        chain(h, hg, sum); run(v, h, t, stop);
      }
      const rel = gain(ctx, 1);
      if (o.dur != null) { rel.gain.setValueAtTime(1, t); rel.gain.setTargetAtTime(0, t + Math.max(0.05, o.dur + 0.15), 0.08); }
      chain(sum, rel, gain(ctx, num(o.level, 0.9)), v.out);
      return handle(v);
    },
  };
  /** Vox chop: saw + breath through three formant band-passes ("ah", "oh", "ee", "oo", "eh"). params vowel, drop, female */
  const VOWEL_GAIN = { ah: 0.72, oh: 0.7, ee: 1.25, oo: 0.95, eh: 0.88 };
  const FORMANTS = { ah: [800, 1150, 2900], oh: [450, 800, 2830], ee: [290, 2250, 3000], oo: [330, 760, 2500], eh: [560, 1820, 2550] };
  V.vox = {
    cat: 'lead', mono: true, label: 'Vox',
    len: (o) => num(o.dur, 0.25) + 0.08,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), dur = num(o.dur, 0.25), f = noteF(o, num(o.note, 64));
      const stop = t + dur + 0.07;
      const src = gain(ctx, 1), s = osc(ctx, 'sawtooth', f);
      if (o.drop) { s.frequency.setValueAtTime(f * 1.12, t); s.frequency.setTargetAtTime(f * 0.94, t + 0.04, dur / 2); }
      else setFreq(s.frequency, t, f, o, [1.03, 0.02]);
      chain(s, src); run(v, s, t, stop);
      vibrato(v, t, stop, [s], 5.2, 18, 0.12);
      const br = noiseSrc(v, t, dur + 0.06, false), bg = gain(ctx, 0.05);
      chain(br, bg, src);
      const fm = (FORMANTS[o.vowel] || FORMANTS.ah).map((x) => x * (o.female === false ? 1 : 1.12));
      const sum = gain(ctx, 1);
      fm.forEach((ff, i) => {
        const bp = filt(ctx, 'bandpass', ff, [7, 11, 14][i]);
        chain(src, bp, gain(ctx, [1.6, 1.1, 0.7][i]), sum);
      });
      const amp = gain(ctx, 0); envAdsr(amp.gain, t, 1, 0.008, 0.08, 0.85, 0.05, dur);
      chain(sum, filt(ctx, 'highpass', 160, 0.7), amp, shaper(ctx, 0.3), gain(ctx, num(o.level, 1) * (VOWEL_GAIN[o.vowel] || 0.75)), v.out);
      return handle(v);
    },
  };

  /* ---------------- FX ---------------- */
  /** Riser: wide noise through a rising band-pass + two detuned saws sweeping up 2–3 octaves, swelling to the end. params dur */
  V.riser = {
    cat: 'fx', label: 'Riser',
    len: (o) => num(o.dur, 4) + 0.12,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), dur = Math.max(0.2, num(o.dur, 4)), p = semi(o.pitch), end = t + dur;
      const n = noiseSrc(v, t, dur + 0.1, true);
      const bp = filt(ctx, 'bandpass', 350 * p, 2.2);
      bp.frequency.setValueAtTime(350 * p, t); bp.frequency.exponentialRampToValueAtTime(nyq(ctx, 9500 * p), end);
      const ng = gain(ctx, 0);
      ng.gain.setValueAtTime(0.001, t); ng.gain.exponentialRampToValueAtTime(1.2, end); ng.gain.linearRampToValueAtTime(0, end + 0.08);
      chain(n, bp, filt(ctx, 'highpass', 200, 0.7), ng, v.out);
      const sum = gain(ctx, 0.12);
      for (const d of [-14, 14]) {
        const s = osc(ctx, 'sawtooth', 110 * p);
        s.detune.value = d;
        s.frequency.setValueAtTime(110 * p, t); s.frequency.exponentialRampToValueAtTime(880 * p, end);
        chain(s, sum); run(v, s, t, end + 0.1);
      }
      const sg = gain(ctx, 0);
      sg.gain.setValueAtTime(0.001, t); sg.gain.exponentialRampToValueAtTime(1, end); sg.gain.linearRampToValueAtTime(0, end + 0.08);
      const lp = filt(ctx, 'lowpass', 600, 1.5);
      lp.frequency.setValueAtTime(600, t); lp.frequency.exponentialRampToValueAtTime(nyq(ctx, 8000), end);
      chain(sum, lp, sg, v.out);
      return handle(v);
    },
  };
  /** Downlifter: noise through a falling low-pass + a falling sine, decaying. params dur */
  V.downlifter = {
    cat: 'fx', label: 'Downlifter',
    len: (o) => num(o.dur, 2) + 0.05,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), dur = Math.max(0.2, num(o.dur, 2)), p = semi(o.pitch), end = t + dur;
      const n = noiseSrc(v, t, dur + 0.03, true), lp = filt(ctx, 'lowpass', 9000, 1.6);
      lp.frequency.setValueAtTime(nyq(ctx, 10000 * p), t); lp.frequency.exponentialRampToValueAtTime(180, end);
      const g = gain(ctx, 0); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.5, t + 0.012); g.gain.linearRampToValueAtTime(0, end);
      chain(n, lp, g, v.out);
      const s = osc(ctx, 'sine', 700 * p); s.frequency.setValueAtTime(700 * p, t); s.frequency.exponentialRampToValueAtTime(45, end);
      const sg = gain(ctx, 0); sg.gain.setValueAtTime(0, t); sg.gain.linearRampToValueAtTime(0.28, t + 0.01); sg.gain.linearRampToValueAtTime(0, end);
      chain(s, sg, v.out); run(v, s, t, end + 0.02);
      return handle(v);
    },
  };
  /** Impact / boom: deep falling sine, a crack of filtered noise and a dark reverberant tail. params boom (sub decay, s) */
  V.impact = {
    cat: 'fx', label: 'Impact',
    len: () => 3.2,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), p = semi(o.pitch);
      const s = osc(ctx, 'sine', 75 * p);
      s.frequency.setValueAtTime(95 * p, t); s.frequency.exponentialRampToValueAtTime(30 * p, t + 1.4);
      const sg = gain(ctx, 0); envPerc(sg.gain, t, 1, 0.002, clamp(num(o.boom, 2.6), 0.2, 2.6));   // boom: sub decay (s)
      chain(s, sg, shaper(ctx, 0.8), gain(ctx, 0.72), v.out); run(v, s, t, t + 2.8);
      const n = noiseSrc(v, t, 3, true), cg = gain(ctx, 0); envPerc(cg.gain, t, 0.42, 0.001, 0.35);
      chain(n, filt(ctx, 'lowpass', 3500 * p, 0.7), cg, v.out);
      const n2 = noiseSrc(v, t + 0.02, 3, true), lp = filt(ctx, 'lowpass', 1400 * p, 1);
      lp.frequency.setValueAtTime(1400 * p, t); lp.frequency.exponentialRampToValueAtTime(160, t + 2.5);
      const tg = gain(ctx, 0); envPerc(tg.gain, t + 0.02, 0.45, 0.03, 2.8);
      chain(n2, lp, tg, v.out);
      return handle(v);
    },
  };
  /** White-noise sweep: noise through a moving high-pass + resonant band-pass. params dur, dir (1 up, −1 down) */
  V.sweep = {
    cat: 'fx', label: 'Noise sweep',
    len: (o) => num(o.dur, 2) + 0.1,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), dur = Math.max(0.15, num(o.dur, 2)), up = num(o.dir, 1) >= 0, end = t + dur, p = semi(o.pitch);
      const [a, b] = up ? [180 * p, nyq(ctx, 11000 * p)] : [nyq(ctx, 11000 * p), 180 * p];
      const n = noiseSrc(v, t, dur + 0.08, true);
      const hp = filt(ctx, 'highpass', a * 0.7, 0.8), bp = filt(ctx, 'peaking', a, 3, 9);
      hp.frequency.setValueAtTime(a * 0.7, t); hp.frequency.exponentialRampToValueAtTime(b * 0.7, end);
      bp.frequency.setValueAtTime(a, t); bp.frequency.exponentialRampToValueAtTime(b, end);
      const g = gain(ctx, 0);
      if (up) { g.gain.setValueAtTime(0.01, t); g.gain.exponentialRampToValueAtTime(0.38, end - 0.02); g.gain.linearRampToValueAtTime(0, end + 0.06); }
      else { g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.38, t + 0.03); g.gain.linearRampToValueAtTime(0, end); }
      chain(n, hp, bp, g, v.out);
      return handle(v);
    },
  };
  /* air horn: detuned saw cluster through a nasal band-pass, driven hard, with a pitch scoop on each blast */
  function hornBlast(v, sum, t, d, f) {
    const ctx = v.ctx;
    for (const [m, det] of [[1, -6], [1, 7], [1.26, 3], [1.5, -4], [0.5, 0]]) {
      const s = osc(ctx, 'sawtooth', f * m);
      s.detune.value = det;
      s.frequency.setValueAtTime(f * m * 0.9, t);
      s.frequency.setTargetAtTime(f * m, t, 0.012);
      chain(s, sum); run(v, s, t, t + d + 0.05);
    }
  }
  function hornChain(v, sum) {
    const ctx = v.ctx;
    return chain(sum, filt(ctx, 'bandpass', 1500, 0.8), filt(ctx, 'peaking', 2900, 1.2, 6), shaper(ctx, 2.5), filt(ctx, 'lowpass', 7000, 0.7));
  }
  /** Air horn: the classic "da-da-da-daaa" blast pattern (single blast with `single`). params single, dur, tone */
  V.horn = {
    cat: 'fx', label: 'Air horn',
    len: (o) => (o.single ? num(o.dur, 0.6) : 1.15) + 0.06,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), f = 415 * semi(o.pitch) * num(o.tone, 1);
      const blasts = o.single ? [[0, num(o.dur, 0.6)]] : [[0, 0.1], [0.14, 0.1], [0.28, 0.1], [0.42, 0.68]];
      const env = gain(ctx, 0);
      for (const [s, d] of blasts) {
        const sum = gain(ctx, 0.16);
        hornBlast(v, sum, t + s, d, f);
        const g = gain(ctx, 0);
        g.gain.setValueAtTime(0, t + s); g.gain.linearRampToValueAtTime(1, t + s + 0.008);
        g.gain.setValueAtTime(1, t + s + d); g.gain.linearRampToValueAtTime(0, t + s + d + 0.035);
        chain(sum, g, env);
      }
      env.gain.value = 1;
      chain(hornChain(v, env), gain(ctx, num(o.level, 0.42)), v.out);
      return handle(v);
    },
  };
  /** Siren: square with a slow triangle pitch LFO ("wail"). params dur, rate, tone */
  V.siren = {
    cat: 'fx', label: 'Siren',
    len: (o) => num(o.dur, 2) + 0.1,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), dur = num(o.dur, 2), f = 760 * semi(o.pitch) * num(o.tone, 1), stop = t + dur + 0.08;
      const s = osc(ctx, 'square', f), l = osc(ctx, 'triangle', num(o.rate, 1.6)), lg = gain(ctx, f * 0.42);
      chain(l, lg, s.frequency); run(v, s, t, stop); run(v, l, t - 0.25 / num(o.rate, 1.6), stop);
      const g = gain(ctx, 0); envAdsr(g.gain, t, 1, 0.03, 0.1, 1, 0.08, dur);
      chain(s, filt(ctx, 'lowpass', 4200, 0.8), g, shaper(ctx, 0.6), gain(ctx, num(o.level, 0.22)), v.out);
      return handle(v);
    },
  };
  /** Laser: fast falling square "pew", repeated with decaying echoes. params count, len (s per pew), tone */
  V.laser = {
    cat: 'fx', label: 'Laser',
    len: (o) => num(o.count, 3) * num(o.gap, 0.12) + num(o.len, 0.18) + 0.05,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), p = semi(o.pitch) * num(o.tone, 1), n = Math.max(1, num(o.count, 3)), L = num(o.len, 0.18), gap = num(o.gap, 0.12);
      for (let i = 0; i < n; i++) {
        const ti = t + i * gap, lvl = Math.pow(0.55, i);
        const s = osc(ctx, 'square', 3200 * p), s2 = osc(ctx, 'sawtooth', 4800 * p);
        for (const [x, f0] of [[s, 3200], [s2, 4800]]) { x.frequency.setValueAtTime(f0 * p, ti); x.frequency.exponentialRampToValueAtTime(140 * p, ti + L); }
        const g = gain(ctx, 0); envPerc(g.gain, ti, lvl, 0.001, L);
        const m = gain(ctx, 0.5); s.connect(m); chain(s2, gain(ctx, 0.3), m);
        chain(m, filt(ctx, 'lowpass', 7000, 1), g, v.out);
        run(v, s, ti, ti + L + 0.02); run(v, s2, ti, ti + L + 0.02);
      }
      v.out.gain.value *= num(o.level, 0.6);
      return handle(v);
    },
  };
  /** Snare roll build-up: accelerating snare hits (1/4 → 1/8 → 1/16 → 1/32) rising in pitch and level. params dur, bpm, tone */
  V.snareroll = {
    cat: 'fx', label: 'Snare roll',
    len: (o) => num(o.dur, (60 / num(o.bpm, 128)) * 4) + 0.3,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), bpm = num(o.bpm, 128), beat = 60 / bpm;
      const dur = num(o.dur, beat * 4);
      // proportions of the roll for each subdivision (beats per hit)
      const segs = dur >= beat * 16 ? [[0.5, 1], [0.25, 0.5], [0.125, 0.25], [0.125, 0.125]] : dur >= beat * 4 ? [[0.5, 0.5], [0.25, 0.25], [0.25, 0.125]] : [[0.5, 0.25], [0.5, 0.125]];
      let x = t, segEnd = t;
      for (const [frac, step] of segs) {
        segEnd += dur * frac;
        while (x < segEnd - 1e-4) {
          const k = (x - t) / dur;
          v.subs.push(V.snare.play(ctx, v.out, x, { vel: 0.42 + 0.58 * k, pitch: num(o.pitch, 0) + k * 7, tone: num(o.tone, 200), snappy: 0.85, decay: 0.16, body: 0.8 }));
          x += step * beat;
        }
      }
      v.end = Math.max(v.end, t + dur + 0.25);
      return handle(v);
    },
  };
  /** Reverse cymbal: swelling metal noise that ends abruptly at t+dur. params dur */
  V.revcym = {
    cat: 'fx', label: 'Reverse cymbal',
    len: (o) => num(o.dur, 1.5) + 0.03,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), dur = Math.max(0.2, num(o.dur, 1.5)), p = semi(o.pitch), end = t + dur;
      const n = noiseSrc(v, t, dur + 0.02, true);
      const g = gain(ctx, 0);
      g.gain.setValueAtTime(0.0005, t); g.gain.exponentialRampToValueAtTime(0.42, end - 0.005); g.gain.linearRampToValueAtTime(0, end + 0.01);
      chain(n, filt(ctx, 'highpass', 3800 * p, 0.7), filt(ctx, 'peaking', 7400 * p, 1, 5), g, v.out);
      const sum = gain(ctx, 1 / 3);
      for (const r of [2.03, 3.11, 4.47, 5.21, 6.93, 8.67]) run(v, osc(ctx, 'square', 52 * p * r), t, end + 0.02).connect(sum);
      const mg = gain(ctx, 0);
      mg.gain.setValueAtTime(0.0005, t); mg.gain.exponentialRampToValueAtTime(0.5, end - 0.005); mg.gain.linearRampToValueAtTime(0, end + 0.01);
      chain(sum, filt(ctx, 'bandpass', 7600 * p, 0.8), filt(ctx, 'highpass', 4200 * p, 0.7), mg, v.out);
      return handle(v);
    },
  };
  /** Sub drop: long falling sine. params dur */
  V.subdrop = {
    cat: 'fx', label: 'Sub drop',
    len: (o) => num(o.dur, 1.8) + 0.05,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o), dur = num(o.dur, 1.8), p = semi(o.pitch);
      const s = osc(ctx, 'sine', 90 * p);
      s.frequency.setValueAtTime(110 * p, t); s.frequency.exponentialRampToValueAtTime(28 * p, t + dur);
      const g = gain(ctx, 0); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(1, t + 0.01); g.gain.setTargetAtTime(0, t + 0.05, dur / 4);
      chain(s, g, shaper(ctx, 0.6), gain(ctx, 0.85), v.out); run(v, s, t, t + dur + 0.03);
      return handle(v);
    },
  };
  /** Sample playback (dropped audio files). params buffer, root (MIDI the sample is at), gate */
  V.sample = {
    cat: 'user', label: 'Sample',
    len: (o) => (o.buffer ? Math.min(o.buffer.duration / sampleRate(o), o.gate && o.dur ? o.dur + 0.03 : 1e9) : 0) + 0.02,
    play(ctx, dest, t, o) {
      const v = begin(ctx, dest, t, o);
      if (!o.buffer) return handle(v);
      const s = ctx.createBufferSource();
      s.buffer = o.buffer;
      const rate = sampleRate(o);
      s.playbackRate.value = rate;
      const g = gain(ctx, num(o.level, 1));
      let stop = t + o.buffer.duration / rate + 0.01;
      if (o.gate && o.dur) { const off = t + o.dur; g.gain.setValueAtTime(num(o.level, 1), off); g.gain.linearRampToValueAtTime(0, off + 0.02); stop = Math.min(stop, off + 0.03); }
      chain(s, g, v.out); run(v, s, t, stop);
      return handle(v);
    },
  };
  function sampleRate(o) { return semi(num(o.pitch, 0) + (o.note != null && o.root != null ? o.note - o.root : 0)); }

  /* names other modules might use */
  const ALIAS = {
    hat: 'chat', hihat: 'chat', closedhat: 'chat', openhat: 'ohat', boom: 'impact', noise: 'sweep', whitenoise: 'sweep',
    chord: 'supersaw', bass: 'bass808', '808': 'bass808', fx: 'riser', zap: 'laser', clave: 'perc', conga: 'perc', snareRoll: 'snareroll',
    roll: 'snareroll', reverse: 'revcym', uplifter: 'riser', airhorn: 'horn', stabs: 'stab', keys: 'piano', saw: 'supersaw',
  };
  const ALIAS_PARAMS = { clave: { kind: 'clave' }, conga: { kind: 'conga' }, zap: { count: 1, len: 0.1 } };

  /* ================================================================== *
   * SOUNDS (voice + params, what a sequencer track selects) and KITS (genre sets)
   * ================================================================== */
  const SOUNDS = {};
  const S = (id, name, cat, voice, params) => { SOUNDS[id] = { id, name, cat, voice, params: params || {} }; };
  // kicks
  S('k909', '909 House', 'kick', 'kick', { f0: 230, f1: 52, pdec: 0.032, hold: 0.025, decay: 0.42, click: 0.7, drive: 0.35 });
  S('kdeep', 'Deep', 'kick', 'kick', { f0: 165, f1: 48, pdec: 0.045, hold: 0.03, decay: 0.5, click: 0.3, drive: 0.15, lp: 2600 });
  S('ktech', 'Tech Punch', 'kick', 'kick', { f0: 260, f1: 51, pdec: 0.028, hold: 0.02, decay: 0.34, click: 0.85, drive: 0.6, lp: 8000 });
  S('kbig', 'Big Room', 'kick', 'kick', { f0: 330, f1: 50, pdec: 0.05, hold: 0.06, decay: 0.62, click: 1, drive: 0.9, eq: [110, 4, 1.2], lp: 7500 });
  S('ktechno', 'Techno Rumble', 'kick', 'kick', { f0: 200, f1: 47, pdec: 0.04, hold: 0.02, decay: 0.36, click: 0.6, drive: 0.7, rumble: 0.85, lp: 6000, level: 0.78 });
  S('ktrance', 'Trance', 'kick', 'kick', { f0: 250, f1: 50, pdec: 0.04, hold: 0.04, decay: 0.48, click: 0.8, drive: 0.5 });
  S('kfuture', 'Punchy', 'kick', 'kick', { f0: 300, f1: 55, pdec: 0.03, hold: 0.025, decay: 0.32, click: 1, drive: 0.8, eq: [140, 3, 1] });
  S('ktrap', 'Trap Kick', 'kick', 'kick', { f0: 280, f1: 52, pdec: 0.025, hold: 0.015, decay: 0.3, click: 0.9, drive: 0.4 });
  S('kdnb', 'Breaks Kick', 'kick', 'kick', { f0: 240, f1: 58, pdec: 0.022, hold: 0.012, decay: 0.26, click: 1, drive: 0.5, lp: 10000 });
  S('khard', 'Hardstyle', 'kick', 'kick', { f0: 520, f1: 58, pdec: 0.028, hold: 0.1, decay: 0.42, click: 1, drive: 3.2, eq: [220, 6, 0.9], lp: 5200, tuned: true, drop: 0.08, level: 0.74 });
  S('kmoomba', 'Fat Kick', 'kick', 'kick', { f0: 200, f1: 46, pdec: 0.05, hold: 0.04, decay: 0.55, click: 0.5, drive: 0.6 });
  S('kgarage', 'Garage', 'kick', 'kick', { f0: 190, f1: 54, pdec: 0.03, hold: 0.02, decay: 0.3, click: 0.6, drive: 0.25 });
  S('k808', '808 Boom', 'kick', 'kick', { f0: 150, f1: 45, pdec: 0.04, hold: 0.03, decay: 1.1, click: 0.4, drive: 0.4, tuned: true });
  // claps & snares
  S('c909', 'Clap 909', 'clap', 'clap', { tone: 1150, q: 1.3, spread: 0.0095, tail: 0.2 });
  S('c808', 'Clap 808', 'clap', 'clap', { tone: 950, q: 1.1, spread: 0.011, tail: 0.26 });
  S('cbig', 'Big Clap', 'clap', 'clap', { tone: 1350, q: 0.9, spread: 0.008, tail: 0.32, room: 1.6, layers: 2 });
  S('csnap', 'Snap', 'clap', 'clap', { tone: 2300, q: 1.4, spread: 0.004, tail: 0.09, room: 0.4 });
  S('csoft', 'Soft Clap', 'clap', 'clap', { tone: 1000, q: 1, spread: 0.012, tail: 0.18, room: 0.8 });
  S('ctrap', 'Trap Clap', 'clap', 'clap', { tone: 1250, q: 1.1, spread: 0.0085, tail: 0.24, room: 1.2 });
  S('s909', 'Snare 909', 'snare', 'snare', { tone: 190, snappy: 0.75, decay: 0.2 });
  S('sbig', 'Big Snare', 'snare', 'snare', { tone: 200, snappy: 0.95, decay: 0.34, body: 1.2, drive: 0.6, clap: 0.5 });
  S('strap', 'Trap Snare', 'snare', 'snare', { tone: 215, snappy: 0.85, decay: 0.24, clap: 0.6, level: 0.62 });
  S('sdnb', 'DnB Snare', 'snare', 'snare', { tone: 235, snappy: 0.9, decay: 0.22, crack: 1, drive: 0.5 });
  S('srim', 'Rimshot', 'snare', 'rim', {});
  // hats & cymbals
  S('h909', 'Hat 909', 'hat', 'chat', { decay: 0.05, tone: 1 });
  S('h808', 'Hat 808', 'hat', 'chat', { decay: 0.06, tone: 0.85 });
  S('htight', 'Tight Hat', 'hat', 'chat', { decay: 0.028, tone: 1.1 });
  S('htrap', 'Trap Hat', 'hat', 'chat', { decay: 0.04, tone: 1.15 });
  S('o909', 'Open 909', 'ohat', 'ohat', { decay: 0.34 });
  S('o909s', 'Offbeat Hat', 'ohat', 'ohat', { decay: 0.18, tone: 1.05 });
  S('o808', 'Open 808', 'ohat', 'ohat', { decay: 0.46, tone: 0.85 });
  S('ride', 'Ride', 'ohat', 'ride', {});
  S('crash', 'Crash', 'ohat', 'crash', {});
  // percussion
  S('shaker', 'Shaker', 'perc', 'shaker', {});
  S('rim', 'Rim', 'perc', 'rim', {});
  S('clave', 'Clave', 'perc', 'perc', { kind: 'clave' });
  S('cowbell', 'Cowbell', 'perc', 'cowbell', {});
  S('conga', 'Conga', 'perc', 'perc', { kind: 'conga' });
  S('bongo', 'Bongo', 'perc', 'perc', { kind: 'bongo' });
  S('wood', 'Woodblock', 'perc', 'perc', { kind: 'wood' });
  S('squeak', 'Squeak', 'perc', 'perc', { kind: 'squeak' });
  S('tomlo', 'Tom Low', 'perc', 'tom', { tone: 95 });
  S('tommid', 'Tom Mid', 'perc', 'tom', { tone: 135 });
  S('tomhi', 'Tom High', 'perc', 'tom', { tone: 185 });
  // basses
  S('b808', '808', 'bass', 'bass808', { decay: 1.8, drive: 0.7 });
  S('b808d', '808 Distorted', 'bass', 'bass808', { decay: 2.2, drive: 1.8, lp: 2400, level: 0.72 });
  S('breese', 'Reese', 'bass', 'reese', { detune: 18, cut: 700, env: 400, drive: 0.9 });
  S('bsub', 'Sub', 'bass', 'sub', {});
  S('bhouse', 'House Bass', 'bass', 'housebass', { cut: 2200, cutEnd: 300, res: 5 });
  S('bdeep', 'Deep Bass', 'bass', 'housebass', { cut: 800, cutEnd: 170, res: 1.5, saw: 0.45, sq: 0, subLvl: 0.95, sustain: 0.8, drive: 0.15 });
  S('btech', 'Tech Bass', 'bass', 'housebass', { cut: 1700, cutEnd: 220, res: 8, drive: 1.2, decay: 0.12, sustain: 0.4 });
  S('btrance', 'Rolling Bass', 'bass', 'housebass', { cut: 1400, cutEnd: 260, res: 3, decay: 0.09, sustain: 0.5 });
  S('bacid', 'Acid 303', 'bass', 'acid', { cut: 320, env: 2600, res: 14, drive: 1.4 });
  S('bwobble', 'Wobble 1/8', 'bass', 'wobble', { wob: 0.5 });
  S('wob4', 'Wobble 1/4', 'bass', 'wobble', { wob: 1 });
  S('wob12', 'Wobble 1/8T', 'bass', 'wobble', { wob: 1 / 3 });
  S('wob16', 'Wobble 1/16', 'bass', 'wobble', { wob: 0.25 });
  S('bfuture', 'Future Bass', 'bass', 'wobble', { wob: 0.5, depth: 2600, cut: 320, res: 9, drive: 2, sub: 0.6 });
  S('borgan', 'Organ Bass', 'bass', 'organ', { bass: true });
  S('brev', 'Reverse Bass', 'bass', 'reese', { a: 0.13, r: 0.02, cut: 1100, env: 0, drive: 2.2, sub: 0.45, detune: 12 });
  // chords
  S('csaw', 'Supersaw', 'chord', 'supersaw', { cut: 3800, env: 5000, fdec: 0.35, s: 0.75, r: 0.3 });
  S('cpad', 'Pad', 'chord', 'supersaw', { a: 0.35, d: 1, s: 0.85, r: 0.9, cut: 1600, env: 600, fdec: 1, voices: 5, detune: 16, level: 0.55 });
  S('cfuture', 'Future Chords', 'chord', 'supersaw', { wub: 0.5, cut: 5000, env: 3000, detune: 30, a: 0.01, s: 0.9, r: 0.2 });
  S('cstab', 'Rave Stab', 'chord', 'stab', { cut: 900, env: 5500, fdec: 0.12, decay: 0.32 });
  S('cdub', 'Dub Stab', 'chord', 'stab', { cut: 600, env: 1800, fdec: 0.1, decay: 0.22, res: 3 });
  S('cpluck', 'Pluck', 'chord', 'pluck', { cut: 400, env: 5200, fdec: 0.14, decay: 0.45 });
  S('cpiano', 'House Piano', 'chord', 'piano', { bright: 1 });
  S('crhodes', 'Keys', 'chord', 'piano', { bright: 0.42, decay: 1.9, trem: 4.5, level: 0.85 });
  S('corgan', 'Organ', 'chord', 'organ', {});
  S('cmarimba', 'Marimba', 'chord', 'bell', { ratio: 4, index: 1.1, decay: 0.55 });
  // leads
  S('lsaw', 'Saw Lead', 'lead', 'lead', { cut: 3200, env: 3000, drive: 0.4 });
  S('lbigroom', 'Big Room Lead', 'lead', 'lead', { cut: 4200, env: 4500, drive: 1.6, detune: 14, sq: 0.6, fdec: 0.18 });
  S('lpluck', 'Arp Pluck', 'lead', 'pluck', { cut: 600, env: 6000, fdec: 0.1, decay: 0.3, level: 1.7 });
  S('lscreech', 'Screech', 'lead', 'lead', { cut: 5200, env: 2000, drive: 3, bend: 12, bendT: 0.06, detune: 20, level: 0.4 });
  S('lbounce', 'Bounce Lead', 'lead', 'lead', { cut: 2600, env: 4000, fdec: 0.08, bend: 5, bendT: 0.05, drive: 1.2, s: 0.6, r: 0.04 });
  S('lsquare', 'Square Lead', 'lead', 'lead', { wave: 'square', cut: 2800, env: 2500, sq: 0, level: 0.42 });
  S('lbell', 'Bell', 'lead', 'bell', {});
  S('lmarimba', 'Marimba', 'lead', 'bell', { ratio: 4, index: 1.2, decay: 0.45 });
  S('vox_ah', 'Vox Ah', 'lead', 'vox', { vowel: 'ah' });
  S('vox_oh', 'Vox Oh', 'lead', 'vox', { vowel: 'oh' });
  S('vox_ee', 'Vox Ee', 'lead', 'vox', { vowel: 'ee' });
  S('vox_eh', 'Vox Hey', 'lead', 'vox', { vowel: 'eh', drop: 1 });
  // fx
  S('riser', 'Riser', 'fx', 'riser', {});
  S('downlifter', 'Downlifter', 'fx', 'downlifter', {});
  S('impact', 'Impact', 'fx', 'impact', {});
  S('sweep', 'Sweep Up', 'fx', 'sweep', { dir: 1 });
  S('sweepdown', 'Sweep Down', 'fx', 'sweep', { dir: -1 });
  S('horn', 'Air Horn', 'fx', 'horn', {});
  S('siren', 'Siren', 'fx', 'siren', {});
  S('laser', 'Laser', 'fx', 'laser', {});
  S('snareroll', 'Snare Roll', 'fx', 'snareroll', {});
  S('crashfx', 'Crash', 'fx', 'crash', {});
  S('revcym', 'Reverse Cymbal', 'fx', 'revcym', {});
  S('subdrop', 'Sub Drop', 'fx', 'subdrop', {});
  S('zap', 'Zap', 'fx', 'laser', { count: 1, len: 0.1 });
  S('voxhey', 'Vox Hey', 'fx', 'vox', { vowel: 'eh', drop: 1, dur: 0.28 });

  /* Kits: track name → sound id per genre (expanded into { voice, params, sound } below) */
  const KIT_DEFS = {
    house: ['House', { kick: 'k909', clap: 'c909', snare: 's909', chat: 'h909', ohat: 'o909s', perc: 'shaker', bass: 'bhouse', chords: 'cpiano', lead: 'vox_ah', fx: 'riser' }],
    deephouse: ['Deep House', { kick: 'kdeep', clap: 'csoft', snare: 'srim', chat: 'h808', ohat: 'o808', perc: 'shaker', bass: 'bdeep', chords: 'crhodes', lead: 'vox_oh', fx: 'sweep' }],
    techhouse: ['Tech House', { kick: 'ktech', clap: 'c909', snare: 'csnap', chat: 'htight', ohat: 'o909s', perc: 'rim', bass: 'btech', chords: 'cdub', lead: 'vox_eh', fx: 'sweep' }],
    bigroom: ['Big Room', { kick: 'kbig', clap: 'cbig', snare: 'sbig', chat: 'h909', ohat: 'o909', perc: 'ride', bass: 'bsub', chords: 'csaw', lead: 'lbigroom', fx: 'riser' }],
    progressive: ['Progressive', { kick: 'k909', clap: 'c909', snare: 'sbig', chat: 'h909', ohat: 'o909s', perc: 'shaker', bass: 'btrance', chords: 'cpad', lead: 'lpluck', fx: 'riser' }],
    futurehouse: ['Future House', { kick: 'kfuture', clap: 'csnap', snare: 'sbig', chat: 'h909', ohat: 'o909s', perc: 'shaker', bass: 'bfuture', chords: 'cpluck', lead: 'vox_ee', fx: 'riser' }],
    techno: ['Techno', { kick: 'ktechno', clap: 'c808', snare: 'srim', chat: 'htight', ohat: 'o909', perc: 'ride', bass: 'bacid', chords: 'cdub', lead: 'lsquare', fx: 'sweep' }],
    trance: ['Trance', { kick: 'ktrance', clap: 'c909', snare: 'sbig', chat: 'h909', ohat: 'o909', perc: 'ride', bass: 'btrance', chords: 'csaw', lead: 'lpluck', fx: 'riser' }],
    dubstep: ['Dubstep', { kick: 'kfuture', clap: 'cbig', snare: 'sbig', chat: 'htight', ohat: 'o808', perc: 'crash', bass: 'bwobble', chords: 'cpad', lead: 'lsaw', fx: 'riser' }],
    trap: ['Trap', { kick: 'ktrap', clap: 'ctrap', snare: 'strap', chat: 'htrap', ohat: 'o808', perc: 'rim', bass: 'b808', chords: 'cpad', lead: 'lbell', fx: 'riser' }],
    futurebass: ['Future Bass', { kick: 'kfuture', clap: 'ctrap', snare: 'sbig', chat: 'htrap', ohat: 'o808', perc: 'csnap', bass: 'b808', chords: 'cfuture', lead: 'vox_ah', fx: 'riser' }],
    dnb: ['Drum & Bass', { kick: 'kdnb', clap: 'csnap', snare: 'sdnb', chat: 'htight', ohat: 'o909s', perc: 'ride', bass: 'breese', chords: 'cpad', lead: 'lpluck', fx: 'riser' }],
    hardstyle: ['Hardstyle', { kick: 'khard', clap: 'cbig', snare: 'sbig', chat: 'h909', ohat: 'o909', perc: 'crash', bass: 'brev', chords: 'csaw', lead: 'lscreech', fx: 'riser' }],
    moombahton: ['Moombahton', { kick: 'kmoomba', clap: 'c808', snare: 'sbig', chat: 'h808', ohat: 'o808', perc: 'conga', bass: 'breese', chords: 'cstab', lead: 'lsaw', fx: 'laser' }],
    ukgarage: ['UK Garage', { kick: 'kgarage', clap: 'c909', snare: 'csnap', chat: 'h909', ohat: 'o909s', perc: 'rim', bass: 'borgan', chords: 'corgan', lead: 'vox_eh', fx: 'sweep' }],
    jerseyclub: ['Jersey Club', { kick: 'ktrap', clap: 'c808', snare: 'strap', chat: 'h808', ohat: 'o808', perc: 'squeak', bass: 'b808', chords: 'cpluck', lead: 'vox_eh', fx: 'laser' }],
    melbourne: ['Melbourne Bounce', { kick: 'kfuture', clap: 'cbig', snare: 'sbig', chat: 'h909', ohat: 'o909s', perc: 'ride', bass: 'bsub', chords: 'cstab', lead: 'lbounce', fx: 'riser' }],
    afrohouse: ['Afro House', { kick: 'kdeep', clap: 'csnap', snare: 'srim', chat: 'htight', ohat: 'o808', perc: 'conga', bass: 'bsub', chords: 'cmarimba', lead: 'vox_oh', fx: 'sweep' }],
  };
  const KITS = {};
  for (const [id, [name, map]] of Object.entries(KIT_DEFS)) {
    const voices = {};
    for (const [trackName, sid] of Object.entries(map)) {
      const s = SOUNDS[sid];
      voices[trackName] = { voice: s.voice, params: Object.assign({}, s.params), sound: sid };
    }
    KITS[id] = { name, voices };
  }

  /* ================================================================== *
   * Public API
   * ================================================================== */
  function resolve(name) {
    if (V[name]) return { v: V[name], extra: null };
    if (ALIAS[name] && V[ALIAS[name]]) return { v: V[ALIAS[name]], extra: ALIAS_PARAMS[name] || null };
    if (SOUNDS[name]) return { v: V[SOUNDS[name].voice], extra: SOUNDS[name].params };
    return null;
  }
  function mergeOpts(r, opts) { return r.extra ? Object.assign({}, r.extra, opts || {}) : (opts || {}); }

  /** Schedule one hit. `voice` may be a voice name, an alias or a SOUNDS id. Never throws. */
  function play(ctx, dest, voice, time, opts) {
    const r = resolve(voice);
    if (!r || !ctx || !dest) return { end: time || 0, stop() {} };
    try {
      return r.v.play(ctx, dest, Math.max(0, num(time, ctx.currentTime)), mergeOpts(r, opts));
    } catch (e) {
      console.warn('[synth] ' + voice + ' failed', e);
      return { end: time || 0, stop() {} };
    }
  }
  function length(voice, opts) {
    const r = resolve(voice);
    if (!r) return 0.05;
    try { return Math.max(0.01, r.v.len(mergeOpts(r, opts))); } catch (e) { return 0.5; }
  }
  const defaultRate = () => (DJ.engine && DJ.engine.ctx && DJ.engine.ctx.sampleRate) || 48000;
  const OAC = () => window.OfflineAudioContext || window.webkitOfflineAudioContext;

  /** Render one hit to an AudioBuffer (stereo, at the engine's sample rate). */
  async function renderOneShot(voice, opts) {
    const Ctor = OAC();
    if (!Ctor) throw new Error('Offline audio rendering is not supported in this browser');
    const o = Object.assign({ vel: 1 }, opts || {});
    if (o.note == null && !o.notes) {
      const r = resolve(voice);
      const cat = r && r.v.cat;
      if (cat === 'bass') o.note = 33; else if (cat === 'chord') o.notes = [57, 60, 64]; else if (cat === 'lead') o.note = 69;
    }
    const sr = num(o.sampleRate, defaultRate());
    const len = Math.max(1, Math.ceil(length(voice, o) * sr));
    const oc = new Ctor(2, len, sr);
    play(oc, oc.destination, voice, 0, o);
    return oc.startRendering();
  }

  /** Render many hits efficiently: hits are packed back-to-back into a few short offline renders
   *  (few nodes per context keeps the render fast) and returned as zero-copy channel views. */
  async function renderBatch(items, opts) {
    const Ctor = OAC();
    if (!Ctor) throw new Error('Offline audio rendering is not supported in this browser');
    const sr = (opts && opts.sampleRate) || defaultRate();
    const gap = Math.ceil(0.01 * sr);
    const packs = [];
    let cur = null;
    items.forEach((it, i) => {
      const n = Math.max(1, Math.ceil(length(it.voice, it.opts) * sr));
      if (!cur || cur.items.length >= 24 || (cur.len + n > sr * 6 && cur.items.length)) packs.push((cur = { items: [], len: 0 }));
      cur.items.push({ i, off: cur.len, n });
      cur.len += n + gap;
    });
    const out = new Array(items.length);
    let next = 0;
    const worker = async () => {
      while (next < packs.length) {
        const pk = packs[next++];
        const oc = new Ctor(2, Math.max(1, pk.len), sr);
        for (const e of pk.items) { const it = items[e.i]; play(oc, oc.destination, it.voice, e.off / sr, it.opts); }
        const buf = await oc.startRendering();
        const L = buf.getChannelData(0), R = buf.getChannelData(1);
        for (const e of pk.items) out[e.i] = { L: L.subarray(e.off, e.off + e.n), R: R.subarray(e.off, e.off + e.n), length: e.n };
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, packs.length) }, worker));
    return out;
  }

  /** Sustained oscillator for the controller OSC section (hold to play, stop() releases).
   *  type: noise (resonant noise sweep) | siren | horn | laser (repeating zaps). param 0..1 = tone / speed. */
  function sustained(ctx, dest, type, param) {
    const t = ctx.currentTime + 0.005, p = clamp(num(param, 0.5), 0, 1);
    const v = { ctx, t, out: gain(ctx, 0), srcs: [], end: Infinity };
    v.out.connect(dest);
    let setter = () => {};
    const level = { noise: 0.55, siren: 0.24, horn: 0.4, laser: 0.3 }[type] || 0.4;
    v.out.gain.setValueAtTime(0, t);
    v.out.gain.linearRampToValueAtTime(level, t + 0.04);
    if (type === 'siren') {
      const s = osc(ctx, 'square', 500), l = osc(ctx, 'triangle', 1.4), lg = gain(ctx, 200);
      chain(l, lg, s.frequency);
      chain(s, filt(ctx, 'lowpass', 4500, 0.8), shaper(ctx, 0.6), v.out);
      s.start(t); l.start(t); v.srcs.push(s, l);
      setter = (x) => {
        const f = 420 + x * 900;
        s.frequency.setTargetAtTime(f, ctx.currentTime, 0.05);
        lg.gain.setTargetAtTime(f * 0.42, ctx.currentTime, 0.05);
        l.frequency.setTargetAtTime(0.8 + x * 4, ctx.currentTime, 0.05);
      };
    } else if (type === 'horn') {
      const sum = gain(ctx, 0.16), oscs = [];
      for (const [m, det] of [[1, -6], [1, 7], [1.26, 3], [1.5, -4], [0.5, 0]]) {
        const s = osc(ctx, 'sawtooth', 415 * m); s.detune.value = det;
        s.frequency.setValueAtTime(415 * m * 0.9, t); s.frequency.setTargetAtTime(415 * m, t, 0.012);
        chain(s, sum); s.start(t); v.srcs.push(s); oscs.push([s, m]);
      }
      chain(hornChain(v, sum), v.out);
      setter = (x) => { const f = 300 + x * 260; for (const [s, m] of oscs) s.frequency.setTargetAtTime(f * m, ctx.currentTime, 0.04); };
    } else if (type === 'laser') {
      // a falling saw LFO drives pitch and level: one "pew" per LFO cycle
      const s = osc(ctx, 'square', 1500), lfo = osc(ctx, 'sawtooth', 6), fd = gain(ctx, -1300), ad = gain(ctx, -0.5), amp = gain(ctx, 0.5);
      chain(lfo, fd, s.frequency); chain(lfo, ad, amp.gain);
      chain(s, filt(ctx, 'lowpass', 7000, 1), amp, v.out);
      s.start(t); lfo.start(t); v.srcs.push(s, lfo);
      setter = (x) => {
        const f = 900 + x * 2600;
        s.frequency.setTargetAtTime(f, ctx.currentTime, 0.03);
        fd.gain.setTargetAtTime(-f * 0.88, ctx.currentTime, 0.03);
        lfo.frequency.setTargetAtTime(3 + x * 11, ctx.currentTime, 0.03);
      };
    } else {
      // noise: resonant band-pass sweeping slowly around the chosen centre
      const n = ctx.createBufferSource(); n.buffer = noiseBuffer(ctx, true); n.loop = true;
      const bp = filt(ctx, 'bandpass', 1500, 2.6), l = osc(ctx, 'sine', 0.22), lg = gain(ctx, 1100);
      chain(l, lg, bp.detune);
      chain(n, filt(ctx, 'highpass', 90, 0.7), bp, gain(ctx, 3.2), v.out);
      n.start(t); l.start(t); v.srcs.push(n, l);
      setter = (x) => { bp.frequency.setTargetAtTime(250 * Math.pow(2, x * 5.3), ctx.currentTime, 0.05); l.frequency.setTargetAtTime(0.1 + x * 0.6, ctx.currentTime, 0.05); };
    }
    setter(p);
    let stopped = false;
    return {
      set(x) { if (!stopped) setter(clamp(num(x, 0.5), 0, 1)); },
      stop(time) {
        if (stopped) return;
        stopped = true;
        const at = Math.max(num(time, ctx.currentTime), ctx.currentTime);
        const g = v.out.gain;
        try { g.cancelScheduledValues(at); g.setValueAtTime(g.value, at); g.setTargetAtTime(0, at, 0.07); } catch (e) { /* */ }
        for (const s of v.srcs) { try { s.stop(at + 0.6); } catch (e) { /* */ } }
        setTimeout(() => { try { v.out.disconnect(); } catch (e) { /* */ } }, Math.max(0, (at - ctx.currentTime) * 1000) + 800);
      },
    };
  }

  /* music theory helpers shared with the Beat Lab */
  const SCALES = {
    minor: [0, 2, 3, 5, 7, 8, 10],
    major: [0, 2, 4, 5, 7, 9, 11],
    harmonic: [0, 2, 3, 5, 7, 8, 11],
    dorian: [0, 2, 3, 5, 7, 9, 10],
  };

  // SPEC name for the chord voice (non-enumerable so voice lists stay free of duplicates)
  Object.defineProperty(V, 'chord', { value: V.supersaw, enumerable: false });

  DJ.synth = {
    VOICES: V,
    SOUNDS,
    KITS,
    SCALES,
    ALIAS,
    play,
    length,
    renderOneShot,
    renderBatch,
    osc: sustained,
    mtof,
    velGain,
    noiseBuffer,
  };
})();
