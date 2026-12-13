/* Test-only stubs for the screen tests: a fake DJ.library (when library.js is absent) and a fake DJ.engine
 * (only when the real engine is absent). Never loaded by the app. Installed on DOMContentLoaded, before app.js boots. */
(function () {
  'use strict';
  document.addEventListener('DOMContentLoaded', function () {
    const DJ = window.DJ;
    if (!DJ) return;
    const T = (window.__T = window.__T || { bufs: {}, tracks: {}, calls: { loadToDeck: [], importFiles: [], jog: [], getWaveform: [] }, noWaveform: {} });

    if (!DJ.library) {
      DJ.library = {
        __stub: true,
        tracks: [],
        async init() {},
        async getAudioBuffer(id) { if (!T.bufs[id]) throw new Error('no audio ' + id); return T.bufs[id]; },
        async getWaveform(id) {
          T.calls.getWaveform.push(id);
          if (T.noWaveform[id] || !T.bufs[id]) return null;
          if (!T.wfCache) T.wfCache = {};
          return (T.wfCache[id] = T.wfCache[id] || DJ.analysis.waveformOf(T.bufs[id]));
        },
        async addBuffer(buf, meta) {
          const id = 'buf' + Object.keys(T.bufs).length;
          T.bufs[id] = buf;
          const t = (T.tracks[id] = Object.assign({ id, title: 'Render', artist: '', firstBeat: 0, hasAudio: true, duration: buf.duration, cues: [], loops: [] }, meta, { id }));
          DJ.library.tracks.push(t);
          return t;
        },
        async loadToDeck(id, n) { T.calls.loadToDeck.push([id, n]); const t = T.tracks[id]; if (t && DJ.engine) return DJ.engine.loadTrack(n, t); },
        async importFiles(files) {
          T.calls.importFiles.push(files.map((f) => f.name));
          const ctx = new OfflineAudioContext(2, 44100, 44100);
          const buf = await ctx.decodeAudioData(await files[0].arrayBuffer());
          const id = 'imp' + T.calls.importFiles.length;
          T.bufs[id] = buf;
          const t = (T.tracks[id] = { id, title: files[0].name.replace(/\.[^.]+$/, ''), artist: 'Imported', bpm: null, firstBeat: 0, key: null, hasAudio: true, duration: buf.duration });
          DJ.library.tracks.push(t);
          return [t];
        },
      };
    }

    if (DJ.engine) return;
    const now = () => performance.now() / 1000;
    const decks = {};
    for (const n of [1, 2, 3, 4]) decks[n] = { n, track: null, duration: 0, pos: 0, at: now(), playing: false, rate: 1, keylock: true, synced: false, master: false, hotcues: new Array(8).fill(null), loop: null, cuePoint: 0, slip: null };
    const pos = (d) => Math.max(0, Math.min(d.duration, d.playing ? d.pos + (now() - d.at) * d.rate : d.pos));
    const set = (k, v) => DJ.ctl.set(k, v, 'engine');
    const E = {
      __stub: true, ready: true, ctx: null,
      async init() {
        for (const n of [1, 2, 3, 4]) DJ.ctl.on('d' + n + '.needle', (v) => { const d = decks[n]; if (v >= 0 && d.track && (!d.playing || E.shiftFor(n))) E._seek(n, v * d.duration); });
      },
      async unlock() {},
      async loadTrack(n, track) {
        const buf = await DJ.library.getAudioBuffer(track.id);
        const d = decks[n];
        Object.assign(d, { track, duration: buf.duration, pos: track.cuePoint || track.firstBeat || 0, at: now(), playing: false, hotcues: (track.cues || new Array(8).fill(null)).slice(), cuePoint: track.cuePoint != null ? track.cuePoint : track.firstBeat || 0, loop: null, slip: null });
        set('d' + n + '.loaded', 1); set('d' + n + '.playing', 0);
        DJ.bus.emit('deck:loaded', { deck: n, track });
      },
      unload(n) { const d = decks[n]; d.track = null; d.duration = 0; d.playing = false; set('d' + n + '.loaded', 0); DJ.bus.emit('deck:unloaded', { deck: n }); },
      deckInfo(n) {
        const d = decks[n], bpm = d.track && d.track.bpm ? d.track.bpm : 0;
        return {
          track: d.track, loaded: !!d.track, duration: d.duration, playing: d.playing, position: pos(d), rate: d.rate,
          bpm: bpm * d.rate, trackBpm: bpm || null, firstBeat: d.track ? d.track.firstBeat || 0 : 0, keylock: d.keylock,
          loop: d.loop, cuePoint: d.cuePoint, hotcues: d.hotcues.map((c) => (c ? Object.assign({}, c) : null)), savedLoops: new Array(8).fill(null),
          slip: { active: !!d.slip, position: d.slip ? d.slip.pos + (now() - d.slip.at) * d.rate : pos(d) }, reverse: false, synced: d.synced, master: d.master, padmode: 0, padParam: 0,
        };
      },
      getPosition: (n) => pos(decks[n]),
      beatAt(n, t) { const d = decks[n]; return d.track && d.track.bpm ? ((t - (d.track.firstBeat || 0)) * d.track.bpm) / 60 : 0; },
      timeOfBeat(n, k) { const d = decks[n]; return d.track && d.track.bpm ? (d.track.firstBeat || 0) + (k * 60) / d.track.bpm : 0; },
      masterDeck: () => ([1, 2, 3, 4].find((n) => decks[n].master) || 0),
      masterBpm: () => 128,
      padState: () => ({ color: null, lit: false, blink: false }),
      meters: () => ({ master: [0, 0], ch: [0, 0, 0, 0], cue: 0 }),
      jog(n, revs) { T.calls.jog.push([n, revs]); const d = decks[n]; if (!d.playing) { d.pos = Math.max(0, Math.min(d.duration, d.pos + revs * 1.8)); d.at = now(); } },
      shiftFor: (n) => DJ.ctl.get(n % 2 ? 'L.shift' : 'R.shift') > 0,
      /* test helpers */
      _seek(n, t) { const d = decks[n]; d.pos = Math.max(0, Math.min(d.duration, t)); d.at = now(); },
      _set(n, patch) { const d = decks[n]; d.pos = pos(d); d.at = now(); Object.assign(d, patch); for (const [k, c] of [['playing', 'playing'], ['synced', 'sync_enabled'], ['master', 'master'], ['keylock', 'keylock']]) if (k in patch) set('d' + n + '.' + c, patch[k] ? 1 : 0); if ('loop' in patch) set('d' + n + '.loop_enabled', patch.loop && patch.loop.enabled ? 1 : 0); if ('slip' in patch) set('d' + n + '.slip_active', patch.slip ? 1 : 0); },
      _decks: decks,
    };
    DJ.engine = E;
  });
})();
