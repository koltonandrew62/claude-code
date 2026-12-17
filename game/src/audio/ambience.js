// Ambience beds per level + weather: looping filtered noise layers with slow
// modulation, plus randomly scheduled spatial one-shots around the listener.
// View-only; created by the audio system with an AudioContext.

// Loop layers: { buf, type, f, q, gain, lfo:[rate, depth] (filter), amp:[rate, depth] (gain), rate }
// One-shots: { name, every:[min,max] s, dist:[min,max] m, vol, up?: metres above listener, when?: fn(env) }
const LEVELS = {
  harbor: {
    loops: [
      { buf: 'loop_brown', type: 'lowpass', f: 420, q: 0.6, gain: 0.32, amp: [0.11, 0.35] },
      { buf: 'loop_pink', type: 'bandpass', f: 520, q: 0.5, gain: 0.08, lfo: [0.05, 220], amp: [0.07, 0.5] },
      { buf: 'loop_pink', type: 'bandpass', f: 1900, q: 1.2, gain: 0.018, rate: 0.9, amp: [0.23, 0.6] },
    ],
    shots: [
      { name: 'amb_lap', every: [0.9, 2.6], dist: [5, 18], vol: 0.55, up: -1.5 },
      { name: 'amb_creak', every: [4, 11], dist: [10, 40], vol: 0.35, up: 6 },
      { name: 'amb_clink', every: [3, 9], dist: [10, 35], vol: 0.25, up: 10 },
      { name: 'amb_horn', every: [40, 85], dist: [350, 650], vol: 1.0 },
      { name: 'amb_gull', every: [12, 30], dist: [30, 80], vol: 0.25, up: 15, when: (e) => e.timeOfDay === 'day' || e.timeOfDay === 'dawn' },
      { name: 'amb_metal_knock', every: [14, 30], dist: [20, 60], vol: 0.25 },
    ],
  },
  town: {
    loops: [
      { buf: 'loop_pink', type: 'bandpass', f: 700, q: 0.5, gain: 0.07, lfo: [0.06, 250], amp: [0.09, 0.5] },
      { buf: 'loop_brown', type: 'lowpass', f: 160, q: 0.7, gain: 0.08 },
    ],
    shots: [
      { name: 'amb_dog', every: [18, 45], dist: [60, 160], vol: 0.35 },
      { name: 'amb_cricket', every: [1.5, 4], dist: [8, 25], vol: 0.12, when: (e) => e.timeOfDay === 'night' || e.timeOfDay === 'dusk' },
      { name: 'amb_gunfire_far', every: [14, 38], dist: [250, 600], vol: 0.8, burst: [1, 5] },
      { name: 'amb_metal_knock', every: [20, 45], dist: [20, 60], vol: 0.2 },
      { name: 'amb_heli', every: [60, 120], dist: [250, 500], vol: 0.6, up: 80 },
    ],
  },
  refinery: {
    loops: [
      { buf: 'loop_pink', type: 'bandpass', f: 600, q: 0.4, gain: 0.18, lfo: [0.04, 320], amp: [0.06, 0.6] },
      { buf: 'loop_brown', type: 'lowpass', f: 180, q: 0.8, gain: 0.14, amp: [0.3, 0.15] },
      { buf: 'loop_pink', type: 'highpass', f: 3500, q: 0.5, gain: 0.025, amp: [0.13, 0.7] },
    ],
    shots: [
      { name: 'amb_metal_knock', every: [6, 16], dist: [15, 50], vol: 0.35 },
      { name: 'amb_steam', every: [10, 25], dist: [15, 45], vol: 0.3 },
      { name: 'amb_gunfire_far', every: [30, 70], dist: [350, 700], vol: 0.6, burst: [1, 4] },
    ],
  },
  mountain: {
    loops: [
      { buf: 'loop_pink', type: 'bandpass', f: 850, q: 3.5, gain: 0.09, lfo: [0.07, 420], amp: [0.05, 0.7] },
      { buf: 'loop_pink', type: 'bandpass', f: 400, q: 0.5, gain: 0.16, lfo: [0.03, 150], amp: [0.08, 0.55], rate: 0.8 },
      { buf: 'loop_brown', type: 'lowpass', f: 140, q: 0.7, gain: 0.08 },
    ],
    shots: [
      { name: 'amb_creak', every: [8, 20], dist: [20, 60], vol: 0.3, up: 12 },
      { name: 'amb_ice', every: [20, 50], dist: [60, 200], vol: 0.35 },
      { name: 'amb_clink', every: [9, 22], dist: [15, 40], vol: 0.2, up: 8 },
    ],
  },
  city: {
    loops: [
      { buf: 'loop_brown', type: 'lowpass', f: 240, q: 0.6, gain: 0.2, amp: [0.05, 0.3] },
      { buf: 'loop_pink', type: 'bandpass', f: 900, q: 0.5, gain: 0.04, amp: [0.09, 0.5] },
    ],
    shots: [
      { name: 'amb_carpass', every: [5, 13], dist: [40, 120], vol: 0.55, move: 70 },
      { name: 'amb_siren', every: [28, 60], dist: [250, 600], vol: 0.6 },
      { name: 'amb_dog', every: [40, 90], dist: [80, 200], vol: 0.2 },
      { name: 'amb_heli', every: [45, 90], dist: [200, 400], vol: 0.6, up: 120 },
      { name: 'amb_metal_knock', every: [18, 40], dist: [15, 50], vol: 0.15 },
    ],
  },
  facility: {
    loops: [
      { buf: 'loop_pink', type: 'bandpass', f: 280, q: 0.8, gain: 0.08 },
      { buf: 'loop_brown', type: 'lowpass', f: 120, q: 1.2, gain: 0.07 },
    ],
    hum: [50, 100, 150, 250],
    shots: [
      { name: 'amb_steam', every: [9, 22], dist: [10, 40], vol: 0.3 },
      { name: 'amb_metal_knock', every: [7, 18], dist: [10, 45], vol: 0.35 },
      { name: 'amb_pa', every: [45, 90], dist: [40, 90], vol: 0.35, up: 10 },
    ],
  },
};

const WEATHER = {
  rain: { loops: [{ buf: 'loop_rain', type: 'highpass', f: 400, q: 0.5, gain: 0.3 }, { buf: 'loop_brown', type: 'lowpass', f: 300, q: 0.6, gain: 0.07 }] },
  storm: {
    loops: [{ buf: 'loop_rain', type: 'highpass', f: 300, q: 0.5, gain: 0.42, amp: [0.07, 0.3] }, { buf: 'loop_pink', type: 'bandpass', f: 500, q: 0.6, gain: 0.2, lfo: [0.08, 300], amp: [0.1, 0.6] }],
    thunder: [12, 32],
  },
  snow: { loops: [{ buf: 'loop_pink', type: 'lowpass', f: 900, q: 0.5, gain: 0.08, amp: [0.04, 0.6] }], muffle: 0.85 },
  sandstorm: { loops: [{ buf: 'loop_pink', type: 'bandpass', f: 1300, q: 0.5, gain: 0.3, lfo: [0.09, 600], amp: [0.12, 0.45] }, { buf: 'loop_brown', type: 'lowpass', f: 220, q: 0.7, gain: 0.2, amp: [0.07, 0.4] }, { buf: 'loop_pink', type: 'highpass', f: 5000, q: 0.5, gain: 0.05, amp: [0.2, 0.6] }] },
  fog: { muffle: 0.7 },
  clear: {},
};

export const AMBIENT_LEVELS = Object.keys(LEVELS);

export function createAmbience(ac, out, deps) {
  // deps: { getBuffer(name), playAt(name, pos, opts), listenerPos(), thunder(dist) }
  const bed = ac.createGain(); bed.gain.value = 0; bed.connect(out);
  let nodes = [], timers = [], env = null, thunderAt = 0, alarm = null;

  function startLoop(l) {
    const buf = deps.getBuffer(l.buf);
    if (!buf) return;
    const s = ac.createBufferSource(); s.buffer = buf; s.loop = true; s.playbackRate.value = l.rate || 1;
    const f = ac.createBiquadFilter(); f.type = l.type || 'lowpass'; f.frequency.value = l.f; f.Q.value = l.q ?? 0.7;
    const g = ac.createGain(); g.gain.value = l.gain;
    s.connect(f); f.connect(g); g.connect(bed);
    const extra = [s, f, g];
    if (l.lfo) { const o = ac.createOscillator(); o.frequency.value = l.lfo[0] * (0.8 + Math.random() * 0.4); const og = ac.createGain(); og.gain.value = l.lfo[1]; o.connect(og); og.connect(f.frequency); o.start(); extra.push(o, og); }
    if (l.amp) {
      // two incommensurate LFOs on gain = gusts without obvious periodicity
      for (const mul of [1, 2.71]) { const o = ac.createOscillator(); o.frequency.value = l.amp[0] * mul * (0.85 + Math.random() * 0.3); const og = ac.createGain(); og.gain.value = l.gain * l.amp[1] * (mul === 1 ? 0.7 : 0.3); o.connect(og); og.connect(g.gain); o.start(); extra.push(o, og); }
    }
    s.start(ac.currentTime + Math.random() * 0.05, Math.random() * buf.duration * 0.9);
    nodes.push(...extra);
  }

  function startHum(freqs) {
    const g = ac.createGain(); g.gain.value = 0.035; g.connect(bed); nodes.push(g);
    freqs.forEach((f, i) => { const o = ac.createOscillator(); o.type = i === 0 ? 'sine' : 'triangle'; o.frequency.value = f; const og = ac.createGain(); og.gain.value = 1 / (1 + i * 1.5); o.connect(og); og.connect(g); o.start(); nodes.push(o, og); });
  }

  function schedule(shot) {
    const wait = shot.every[0] + Math.random() * (shot.every[1] - shot.every[0]);
    const id = setTimeout(() => {
      timers = timers.filter((t) => t !== id);
      if (!env) return;
      if (!shot.when || shot.when(env)) fire(shot);
      schedule(shot);
    }, wait * 1000);
    timers.push(id);
  }

  function fire(shot) {
    const lp = deps.listenerPos();
    const ang = Math.random() * Math.PI * 2;
    const d = shot.dist[0] + Math.random() * (shot.dist[1] - shot.dist[0]);
    const pos = { x: lp.x + Math.cos(ang) * d, y: lp.y + (shot.up || 0), z: lp.z + Math.sin(ang) * d };
    const vol = shot.vol * (env?.muffle ?? 1);
    if (shot.burst) {
      const n = shot.burst[0] + Math.floor(Math.random() * (shot.burst[1] - shot.burst[0] + 1));
      for (let i = 0; i < n; i++) deps.playAt(shot.name, pos, { volume: vol * (0.7 + Math.random() * 0.3), delay: i * (0.09 + Math.random() * 0.12), ambient: true });
    } else if (shot.move) {
      deps.playAt(shot.name, pos, { volume: vol, ambient: true, move: { x: -Math.sin(ang) * shot.move, z: Math.cos(ang) * shot.move } });
    } else deps.playAt(shot.name, pos, { volume: vol, ambient: true });
  }

  return {
    get env() { return env; },
    start(levelId, weather, timeOfDay) {
      this.stop(true);
      const L = LEVELS[levelId] || LEVELS.town;
      const W = WEATHER[weather] || WEATHER.clear;
      env = { levelId, weather, timeOfDay, muffle: W.muffle ?? 1 };
      for (const l of [...(L.loops || []), ...(W.loops || [])]) startLoop(l);
      if (L.hum) startHum(L.hum);
      for (const s of L.shots || []) schedule(s);
      thunderAt = W.thunder ? ac.currentTime + W.thunder[0] + Math.random() * (W.thunder[1] - W.thunder[0]) : 0;
      env.thunderRange = W.thunder || null;
      const now = ac.currentTime;
      bed.gain.cancelScheduledValues(now); bed.gain.setValueAtTime(0, now); bed.gain.linearRampToValueAtTime(env.muffle, now + 2.5);
    },
    stop(fast = false) {
      const now = ac.currentTime;
      for (const t of timers) clearTimeout(t);
      timers = [];
      this.setAlarm(false);
      const old = nodes; nodes = [];
      bed.gain.cancelScheduledValues(now);
      bed.gain.setTargetAtTime(0, now, fast ? 0.05 : 0.6);
      setTimeout(() => { for (const n of old) { try { n.stop?.(); } catch {} try { n.disconnect(); } catch {} } }, fast ? 250 : 2500);
      env = null;
    },
    update() {
      if (env?.thunderRange && thunderAt && ac.currentTime > thunderAt) {
        deps.thunder(200 + Math.random() * 1400);
        thunderAt = ac.currentTime + env.thunderRange[0] + Math.random() * (env.thunderRange[1] - env.thunderRange[0]);
      }
    },
    /** Facility / alert klaxon: two-tone square through a band filter. */
    setAlarm(on) {
      if (on && !alarm) {
        const o = ac.createOscillator(); o.type = 'square'; o.frequency.value = 440;
        const lfo = ac.createOscillator(); lfo.type = 'square'; lfo.frequency.value = 0.9;
        const lg = ac.createGain(); lg.gain.value = 80; lfo.connect(lg); lg.connect(o.frequency);
        const f = ac.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 900; f.Q.value = 1.4;
        const g = ac.createGain(); g.gain.value = 0;
        g.gain.setTargetAtTime(0.045, ac.currentTime, 0.5);
        o.connect(f); f.connect(g); g.connect(out);
        o.start(); lfo.start();
        alarm = { o, lfo, g, nodes: [o, lfo, lg, f, g] };
      } else if (!on && alarm) {
        const a = alarm; alarm = null;
        a.g.gain.setTargetAtTime(0, ac.currentTime, 0.4);
        setTimeout(() => { for (const n of a.nodes) { try { n.stop?.(); } catch {} try { n.disconnect(); } catch {} } }, 2000);
      }
    },
    get alarmOn() { return !!alarm; },
  };
}
