/* Test-only fake DJ.library for the easy tests, installed only when src/library.js is missing.
 * Never loaded by the app. Registers on DOMContentLoaded, i.e. before app.js boots. */
(function () {
  'use strict';
  document.addEventListener('DOMContentLoaded', function () {
    const DJ = window.DJ;
    if (!DJ || DJ.library) return;
    const bufs = {};
    const L = {
      __stub: true,
      tracks: [],
      crates: [],
      queue: [],
      async init() {},
      mount(el) { if (el) el.textContent = ''; },
      async addBuffer(buf, meta) {
        const id = 'tr' + (L.tracks.length + 1);
        bufs[id] = buf;
        const t = Object.assign({ id, title: 'Render', artist: '', firstBeat: 0, hasAudio: true, duration: buf.duration, cues: [], loops: [], addedAt: Date.now(), plays: 0 }, meta, { id });
        L.tracks.push(t);
        DJ.bus.emit('library:changed');
        return t;
      },
      async getAudioBuffer(id) { if (!bufs[id]) throw new Error('no audio ' + id); return bufs[id]; },
      async getWaveform(id) { return bufs[id] && DJ.analysis ? DJ.analysis.waveformOf(bufs[id]) : null; },
      async update(id, patch) { const t = L.tracks.find((x) => x.id === id); if (t) Object.assign(t, patch); return t; },
      async remove(id) { const i = L.tracks.findIndex((x) => x.id === id); if (i >= 0) L.tracks.splice(i, 1); },
      selected() { return L.tracks[0] || null; },
      select() {},
      enqueue(id) { L.queue.push(id); DJ.bus.emit('library:queue'); return true; },
      dequeue() { while (L.queue.length) { const t = L.tracks.find((x) => x.id === L.queue.shift()); if (t && t.hasAudio) { DJ.bus.emit('library:queue'); return t; } } return null; },
      peekQueue() { return L.tracks.find((x) => x.id === L.queue[0]) || null; },
      suggest(n) { return L.tracks.slice(0, n || 8); },
      async loadToDeck(id, n) { const t = L.tracks.find((x) => x.id === id); if (t && DJ.engine) await DJ.engine.loadTrack(n, t); return t || null; },
    };
    DJ.library = L;
  });
})();
