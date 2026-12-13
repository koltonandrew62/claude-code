/* Test-only stub of DJ.engine for the controller tests. Installed on DOMContentLoaded only when
 * the real engine module is absent (its <script> 404s). Never loaded by the app itself. */
(function () {
  'use strict';
  document.addEventListener('DOMContentLoaded', function () {
    const DJ = window.DJ;
    if (!DJ || DJ.engine) return;
    const decks = {
      1: { dur: 312.4, pos: 74.2, rate: 1.0, bpm: 124, playing: false, at: 0, firstBeat: 0.12 },
      2: { dur: 268.9, pos: 251.0, rate: 1.0, bpm: 128, playing: false, at: 0, firstBeat: 0.05 },
      3: { dur: 0, pos: 0, rate: 1, bpm: 0, playing: false, at: 0, firstBeat: 0 },
      4: { dur: 201.5, pos: 12.0, rate: 1.0, bpm: 126, playing: false, at: 0, firstBeat: 0 },
    };
    const now = () => performance.now() / 1000;
    const pos = (n) => { const d = decks[n]; return d.playing ? d.pos + (now() - d.at) * d.rate : d.pos; };
    const pads = {};
    const stub = {
      __stub: true,
      ready: true,
      calls: { jog: [], padState: 0, meters: 0 },
      level: 0.6,
      async init() {},
      async unlock() {},
      setDeck(n, patch) {
        const d = decks[n];
        d.pos = pos(n); d.at = now();
        Object.assign(d, patch);
      },
      setPad(n, i, st) { pads[n + ':' + i] = st; DJ.bus.emit('deck:pads', { deck: n }); },
      deckInfo(n) {
        const d = decks[n];
        return { track: d.dur ? { id: 't' + n, title: 'Track ' + n } : null, loaded: !!d.dur, duration: d.dur, playing: d.playing,
          position: pos(n), rate: d.rate, bpm: d.bpm, trackBpm: d.bpm, firstBeat: d.firstBeat, cuePoint: d.dur ? 32.25 : null };
      },
      getPosition: (n) => pos(n),
      beatAt(n, t) { const d = decks[n]; return d.bpm ? ((t - d.firstBeat) * d.bpm) / 60 : 0; },
      masterDeck: () => 1,
      masterBpm: () => 124,
      padState(n, i) { stub.calls.padState++; return pads[n + ':' + i] || { color: null, lit: false, blink: false }; },
      meters() {
        stub.calls.meters++;
        const t = now(), L = stub.level;
        const w = (k) => Math.max(0, L * (0.72 + 0.28 * Math.abs(Math.sin(t * 7.1 + k))));
        return { master: [w(0), w(1.3)], ch: [decks[1].playing ? w(2) : 0, decks[2].playing ? w(3) : 0, 0, 0], cue: 0 };
      },
      jog(n, d) { stub.calls.jog.push([n, d]); },
      shiftFor: (n) => DJ.ctl.get(n % 2 ? 'L.shift' : 'R.shift') > 0,
    };
    DJ.engine = stub;
  });
})();
