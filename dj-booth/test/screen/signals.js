/* Test-only signal synthesis (drum patterns, chord progressions). Exposes window.SIG. */
(function () {
  'use strict';
  const SR = 44100;
  let seed = 12345;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 * 2 - 1; };
  function addKick(L, R, t, amp, long) {
    const s0 = Math.round(t * SR), n = Math.round((long ? 0.5 : 0.32) * SR);
    let ph = 0;
    for (let i = 0; i < n && s0 + i < L.length; i++) {
      if (s0 + i < 0) continue;
      const tt = i / SR;
      const f = 48 + 110 * Math.exp(-tt / 0.03);
      ph += 2 * Math.PI * f / SR;
      let v = Math.sin(ph) * Math.exp(-tt / (long ? 0.25 : 0.16));
      if (long) v = Math.tanh(v * 3) * 0.8;
      if (i < SR * 0.003) v += rnd() * 0.5 * (1 - i / (SR * 0.003));
      L[s0 + i] += v * amp; R[s0 + i] += v * amp;
    }
  }
  function addNoise(L, R, t, amp, decay, hp) {
    const s0 = Math.round(t * SR), n = Math.round(decay * 6 * SR);
    let prev = 0, lp = 0;
    for (let i = 0; i < n && s0 + i < L.length; i++) {
      if (s0 + i < 0) continue;
      const w = rnd();
      let v = hp ? w - prev : (lp = lp * 0.6 + w * 0.4);
      prev = w;
      v *= Math.exp(-i / SR / decay);
      L[s0 + i] += v * amp; R[s0 + i] += v * amp * 0.95;
    }
  }
  function addSnare(L, R, t, amp) {
    addNoise(L, R, t, amp * 0.7, 0.07, false);
    const s0 = Math.round(t * SR);
    for (let i = 0; i < SR * 0.15 && s0 + i < L.length; i++) {
      if (s0 + i < 0) continue;
      const v = Math.sin(2 * Math.PI * 190 * i / SR) * Math.exp(-i / SR / 0.05) * amp * 0.6;
      L[s0 + i] += v; R[s0 + i] += v;
    }
  }
  function addTone(L, R, t, dur, freq, amp, harm) {
    const s0 = Math.round(t * SR), n = Math.round(dur * SR);
    for (let i = 0; i < n && s0 + i < L.length; i++) {
      if (s0 + i < 0) continue;
      const env = Math.min(1, i / (SR * 0.02)) * Math.min(1, (n - i) / (SR * 0.05));
      let v = 0;
      for (let h = 1; h <= harm; h++) v += Math.sin(2 * Math.PI * freq * h * i / SR) / h;
      L[s0 + i] += v * amp * env; R[s0 + i] += v * amp * env;
    }
  }
  function buffer(secs) {
    return new AudioBuffer({ length: Math.round(secs * SR), sampleRate: SR, numberOfChannels: 2 });
  }
  /** style: 'house' | 'halftime' | 'hard' | 'dnb' */
  function drums(bpm, first, secs, style) {
    const b = buffer(secs), L = b.getChannelData(0), R = b.getChannelData(1), beat = 60 / bpm;
    seed = 777 + Math.round(bpm * 10);
    const nb = Math.ceil((secs - first) / beat) + 1;
    for (let k = 0; k < nb; k++) {
      const t = first + k * beat, inBar = k % 4;
      if (style === 'house' || style === 'hard') {
        addKick(L, R, t, inBar === 0 ? 0.9 : 0.8, style === 'hard');
        addNoise(L, R, t + beat / 2, 0.22, 0.06, true);                       // offbeat open hat
        for (const q of [0.25, 0.75]) addNoise(L, R, t + q * beat, 0.07, 0.015, true);
        if (inBar === 1 || inBar === 3) addSnare(L, R, t, 0.35);
        if (style === 'house') addTone(L, R, t + beat / 2, beat * 0.4, 55, 0.25, 3);   // offbeat bass
      } else if (style === 'halftime') {
        if (inBar === 0) addKick(L, R, t, 0.9);
        if (inBar === 2) addSnare(L, R, t, 0.6);
        addNoise(L, R, t, 0.12, 0.02, true);
        addNoise(L, R, t + beat / 2, 0.08, 0.02, true);
      } else if (style === 'dnb2') {                                          // kick 1 & 3, snare 2 & 4, quiet hats
        if (inBar === 0 || inBar === 2) addKick(L, R, t, 0.9);
        if (inBar === 1 || inBar === 3) addSnare(L, R, t, 0.7);
        addNoise(L, R, t + beat / 2, 0.05, 0.015, true);
      } else if (style === 'dnb') {
        if (inBar === 0) addKick(L, R, t, 0.9);
        if (inBar === 2) addKick(L, R, t + beat / 2, 0.8);
        if (inBar === 1 || inBar === 3) addSnare(L, R, t, 0.6);
        addNoise(L, R, t, 0.1, 0.02, true);
        addNoise(L, R, t + beat / 2, 0.1, 0.02, true);
      }
    }
    return b;
  }
  const NOTE = { C: 0, 'C#': 1, D: 2, 'D#': 3, E: 4, F: 5, 'F#': 6, G: 7, 'G#': 8, A: 9, 'A#': 10, B: 11 };
  const freq = (pc, oct) => 440 * Math.pow(2, (pc + 12 * (oct + 1) - 69) / 12);
  /** chords: [[root, 'maj'|'min'], …] — 2 s per chord, pad (3 octaves of chord tones) + bass root */
  function chords(list, secs) {
    const b = buffer(secs), L = b.getChannelData(0), R = b.getChannelData(1);
    const per = 2;
    for (let t = 0, i = 0; t < secs; t += per, i++) {
      const [root, q] = list[i % list.length];
      const pc = NOTE[root], third = q === 'min' ? 3 : 4;
      for (const iv of [0, third, 7]) addTone(L, R, t, per, freq((pc + iv) % 12, 4 + (pc + iv >= 12 ? 1 : 0)), 0.06, 4);
      addTone(L, R, t, per, freq((pc + third) % 12, 3 + (pc + third >= 12 ? 1 : 0)), 0.04, 3);
      addTone(L, R, t, per, freq(pc, 2), 0.12, 2);
    }
    return b;
  }
  function scale(buf, g) {
    const b = buffer(buf.duration);
    for (let c = 0; c < 2; c++) { const s = buf.getChannelData(c), d = b.getChannelData(c); for (let i = 0; i < s.length; i++) d[i] = s[i] * g; }
    return b;
  }
  /** custom(secs, fn(api)) with api = {L, R, kick(t), hat(t), snare(t), tone(t, dur, f, amp)} */
  function custom(secs, fn) {
    const b = buffer(secs), L = b.getChannelData(0), R = b.getChannelData(1);
    fn({ L, R, kick: (t, a = 0.9) => addKick(L, R, t, a), hat: (t, a = 0.25) => addNoise(L, R, t, a, 0.04, true),
      snare: (t, a = 0.5) => addSnare(L, R, t, a), tone: (t, d, f, a = 0.3, h = 1) => addTone(L, R, t, d, f, a, h) });
    return b;
  }
  function mix(a, b, ga = 1, gb = 1) {
    const out = buffer(Math.min(a.duration, b.duration));
    for (let c = 0; c < 2; c++) { const x = a.getChannelData(c), y = b.getChannelData(c), d = out.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] = x[i] * ga + y[i] * gb; }
    return out;
  }
  /** A small "song": intro (drums), groove (+bass +chords), breakdown (chords + riser, no kick), drop. */
  function song(bpm, first, bars, prog) {
    const beat = 60 / bpm, secs = first + bars * 4 * beat + 2;
    const b = buffer(secs), L = b.getChannelData(0), R = b.getChannelData(1);
    seed = 99 + Math.round(bpm);
    const brk = [Math.floor(bars * 0.5), Math.floor(bars * 0.5) + 8];
    for (let k = 0; k < bars * 4; k++) {
      const t = first + k * beat, bar = Math.floor(k / 4), inBar = k % 4;
      const inBreak = bar >= brk[0] && bar < brk[1];
      if (!inBreak) {
        addKick(L, R, t, 0.85);
        if (bar >= 4) addNoise(L, R, t + beat / 2, 0.2, 0.06, true);
        if (bar >= 8) { for (const q of [0.25, 0.75]) addNoise(L, R, t + q * beat, 0.06, 0.015, true); }
        if (bar >= 4 && (inBar === 1 || inBar === 3)) addSnare(L, R, t, 0.3);
      } else if (bar >= brk[1] - 2) {
        addNoise(L, R, t, 0.05 + 0.1 * ((k - (brk[1] - 2) * 4) / 8), beat * 0.4, true);   // riser
      }
      if (bar >= 8 && inBar === 0) {
        const [root, q] = prog[Math.floor(bar / 2) % prog.length];
        const pc = NOTE[root], third = q === 'min' ? 3 : 4;
        if (bar % 2 === 0) for (const iv of [0, third, 7]) addTone(L, R, t, beat * 8, freq((pc + iv) % 12, 4), inBreak ? 0.05 : 0.035, 3);
        if (!inBreak) for (let e = 0; e < 4; e++) addTone(L, R, t + (e + 0.5) * beat, beat * 0.45, freq(pc, 1), 0.22, 3);
      }
    }
    return b;
  }
  window.SIG = { drums, chords, scale, buffer, custom, mix, song, SR };
})();
