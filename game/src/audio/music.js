// Adaptive score: dark synth drones + pad + pulse + percussion layers, crossfaded
// by mood ('music' events / setMood) and pushed by combat intensity (0..1).
// View-only: created by the audio system once an AudioContext exists.

const MOODS = {
  none: { drone: 0, pad: 0, pulse: 0, perc: 0, bpm: 80, prog: 'dark', cutoff: 600, auto: 0.55 },
  stealth: { drone: 0.6, pad: 0.22, pulse: 0.14, perc: 0, bpm: 72, prog: 'dark', cutoff: 520, auto: 1 },
  tension: { drone: 0.62, pad: 0.34, pulse: 0.4, perc: 0.22, bpm: 84, prog: 'dark', cutoff: 800, auto: 1 },
  combat: { drone: 0.5, pad: 0.3, pulse: 0.68, perc: 0.78, bpm: 96, prog: 'dark', cutoff: 1500, auto: 1 },
  action: { drone: 0.5, pad: 0.36, pulse: 0.82, perc: 1, bpm: 104, prog: 'dark', cutoff: 2200, auto: 1 },
  somber: { drone: 0.36, pad: 0.6, pulse: 0, perc: 0, bpm: 60, prog: 'somber', cutoff: 700, auto: 0 },
  victory: { drone: 0.18, pad: 0.62, pulse: 0.28, perc: 0.3, bpm: 84, prog: 'victory', cutoff: 1400, auto: 0 },
};
export const MUSIC_MOODS = Object.keys(MOODS);

// chord voicings (MIDI), two bars each
const PROGS = {
  dark: [[50, 53, 57], [46, 50, 53], [43, 46, 50], [45, 49, 52]],     // Dm Bb Gm A
  somber: [[50, 53, 57], [46, 50, 53], [41, 45, 48], [48, 52, 55]],   // Dm Bb F C
  victory: [[50, 54, 57], [47, 50, 54], [43, 47, 50], [45, 49, 52]],  // D Bm G A
};
const PULSE_PAT = [1, 0, 0.6, 1, 0, 0.6, 1, 0, 1, 0, 0.6, 1, 0, 0.6, 0.8, 0.5];
const OCT = [0, 0, 12, 0, 0, 12, 0, 7, 0, 0, 12, 0, 3, 12, 7, 0];
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

export function createMusic(ac, out, getBuffer) {
  const master = ac.createGain(); master.gain.value = 0.9;
  const tone = ac.createBiquadFilter(); tone.type = 'lowpass'; tone.frequency.value = 900; tone.Q.value = 0.5;
  master.connect(out);
  tone.connect(master);
  const layer = (gain) => { const g = ac.createGain(); g.gain.value = 0; g.connect(tone); return { g, base: gain, level: 0 }; };
  const L = { drone: layer(0.2), pad: layer(0.075), pulse: layer(0.16), perc: layer(0.55) };
  L.perc.g.disconnect(); L.perc.g.connect(master); // drums bypass the tone filter

  // --- drone: detuned saws + sub on D, slow filter breathing
  const droneF = ac.createBiquadFilter(); droneF.type = 'lowpass'; droneF.frequency.value = 240; droneF.Q.value = 3;
  droneF.connect(L.drone.g);
  const oscs = [];
  const mk = (type, f, det, g) => { const o = ac.createOscillator(); o.type = type; o.frequency.value = f; o.detune.value = det; const gg = ac.createGain(); gg.gain.value = g; o.connect(gg); gg.connect(droneF); o.start(); oscs.push(o); return o; };
  mk('sawtooth', mtof(38), -7, 0.35); mk('sawtooth', mtof(38), 6, 0.35); mk('sawtooth', mtof(45), 3, 0.18); mk('sine', mtof(26), 0, 0.6);
  const lfo = ac.createOscillator(); lfo.frequency.value = 0.045; const lfoG = ac.createGain(); lfoG.gain.value = 140; lfo.connect(lfoG); lfoG.connect(droneF.frequency); lfo.start(); oscs.push(lfo);

  // --- pad: 3 voices x 2 detuned saws, chord glides at bar boundaries
  const padF = ac.createBiquadFilter(); padF.type = 'lowpass'; padF.frequency.value = 1100; padF.Q.value = 0.7; padF.connect(L.pad.g);
  const padLfo = ac.createOscillator(); padLfo.frequency.value = 0.07; const padLfoG = ac.createGain(); padLfoG.gain.value = 350; padLfo.connect(padLfoG); padLfoG.connect(padF.frequency); padLfo.start(); oscs.push(padLfo);
  const padVoices = [0, 1, 2].map((i) => [-9, 8].map((det) => { const o = ac.createOscillator(); o.type = i === 0 ? 'triangle' : 'sawtooth'; o.frequency.value = mtof(PROGS.dark[0][i]); o.detune.value = det; o.connect(padF); o.start(); oscs.push(o); return o; }));

  let mood = 'none', intensity = 0, step = 0, nextTime = 0, chordIdx = -1, stinger = 0;
  let duck = 1, lastCut = -1, lastDrone = -1;

  function targets() {
    const m = MOODS[mood] || MOODS.none;
    const k = intensity * m.auto;
    return {
      drone: Math.max(m.drone, k * 0.45),
      pad: Math.max(m.pad, k * 0.28),
      pulse: Math.max(m.pulse, k * 0.75),
      perc: Math.max(m.perc, k > 0.25 ? k * 0.95 : 0),
      bpm: m.bpm + (m.auto ? k * 14 : 0),
      cutoff: m.cutoff + k * 1600 * m.auto,
      prog: PROGS[m.prog] || PROGS.dark,
    };
  }

  function hit(name, t, gain, rate = 1) {
    const buf = getBuffer(name);
    if (!buf) return;
    const s = ac.createBufferSource(); s.buffer = buf; s.playbackRate.value = rate;
    const g = ac.createGain(); g.gain.value = gain; s.connect(g); g.connect(L.perc.g);
    s.onended = () => { try { g.disconnect(); } catch {} };
    s.start(t);
  }

  function pulseNote(t, midi, vel, len, cutoff) {
    const o = ac.createOscillator(); o.type = 'sawtooth'; o.frequency.value = mtof(midi);
    const o2 = ac.createOscillator(); o2.type = 'square'; o2.frequency.value = mtof(midi) * 0.5;
    const f = ac.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 6;
    f.frequency.setValueAtTime(cutoff * 1.8, t); f.frequency.exponentialRampToValueAtTime(Math.max(80, cutoff * 0.25), t + len);
    const g = ac.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vel, t + 0.005); g.gain.exponentialRampToValueAtTime(0.001, t + len);
    const g2 = ac.createGain(); g2.gain.value = 0.35;
    o.connect(f); o2.connect(g2); g2.connect(f); f.connect(g); g.connect(L.pulse.g);
    o.start(t); o2.start(t); o.stop(t + len + 0.02); o2.stop(t + len + 0.02);
    o.onended = () => { try { g.disconnect(); } catch {} };
  }

  function scheduleStep(t, tg, stepDur) {
    const s16 = step % 16, bar = Math.floor(step / 16);
    const prog = tg.prog;
    const ci = Math.floor(bar / 2) % prog.length;
    if (s16 === 0 && ci !== chordIdx) {
      chordIdx = ci;
      const ch = prog[ci];
      padVoices.forEach((pair, i) => pair.forEach((o) => o.frequency.setTargetAtTime(mtof(ch[i] + (i === 0 ? 0 : 0)), t, 0.35)));
    }
    const chord = prog[chordIdx < 0 ? 0 : chordIdx];
    // pulse (8ths normally, 16ths at high levels)
    const pl = L.pulse.level;
    if (pl > 0.03) {
      const sixteenths = pl > 0.6;
      const v = PULSE_PAT[s16];
      if (v > 0 && (sixteenths || s16 % 2 === 0)) pulseNote(t, chord[0] - 12 + OCT[s16], 0.32 * v, stepDur * (sixteenths ? 0.9 : 1.7), tg.cutoff);
    }
    // percussion layers gated by level
    const pc = L.perc.level;
    if (pc > 0.12) {
      if (s16 === 0 || (s16 === 10 && bar % 2 === 1)) hit('mus_taiko', t, 0.9, s16 === 0 ? 1 : 0.92);
      if (pc > 0.4) {
        if (s16 === 0 || s16 === 8 || (s16 === 11 && bar % 2 === 0)) hit('mus_kick', t, 0.8);
        if (s16 === 6 || s16 === 14) hit('mus_tom', t, 0.45, s16 === 6 ? 1 : 0.85);
      }
      if (pc > 0.6) {
        if (s16 === 4 || s16 === 12) hit('mus_snare', t, 0.38);
        if (s16 % 2 === 0) hit('mus_hat', t, s16 % 4 === 0 ? 0.22 : 0.13);
        else if (pc > 0.85) hit('mus_shaker', t, 0.1);
        if (bar % 4 === 3 && s16 >= 12) hit('mus_tom', t, 0.35 + 0.1 * (s16 - 12), 1.15 - 0.08 * (s16 - 12));
      }
    }
  }

  return {
    get mood() { return mood; },
    setMood(m) {
      if (!MOODS[m] || m === mood) return;
      const prev = mood; mood = m;
      const now = ac.currentTime;
      if ((m === 'combat' || m === 'action') && prev !== 'combat' && prev !== 'action' && now - stinger > 8) {
        stinger = now; hit('mus_boom', now + 0.02, 0.7);
      }
    },
    setDuck(v) { duck = v; },
    update(rawIntensity) {
      intensity = Math.max(0, Math.min(1, rawIntensity || 0));
      const now = ac.currentTime;
      const tg = targets();
      for (const k of ['drone', 'pad', 'pulse', 'perc']) {
        const want = tg[k];
        if (Math.abs(want - L[k].level) > 0.002) L[k].level += (want - L[k].level) * 0.02;
        else L[k].level = want;
        const g = L[k].level * L[k].base * duck;
        if (Math.abs(g - (L[k].set ?? -1)) > 0.0005) { L[k].g.gain.setTargetAtTime(g, now, 0.25); L[k].set = g; }
      }
      if (Math.abs(tg.cutoff - lastCut) > 10) { tone.frequency.setTargetAtTime(tg.cutoff, now, 0.8); lastCut = tg.cutoff; }
      const df = 200 + intensity * 260;
      if (Math.abs(df - lastDrone) > 4) { droneF.frequency.setTargetAtTime(df, now, 1.5); lastDrone = df; }
      const stepDur = 60 / tg.bpm / 4;
      if (nextTime < now - 0.25 || nextTime > now + 2) nextTime = now + 0.05;
      while (nextTime < now + 0.18) {
        scheduleStep(nextTime, tg, stepDur);
        nextTime += stepDur; step++;
      }
    },
    stop() { for (const o of oscs) { try { o.stop(); } catch {} } try { master.disconnect(); } catch {} },
  };
}
