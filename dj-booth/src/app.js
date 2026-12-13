/* DJ Booth — app.js: bootstrap. Loaded last. Every module is optional here so a missing or
 * failing module never blanks the page (each init is isolated in try/catch). */
(function () {
  'use strict';
  const DJ = window.DJ;
  const U = DJ.util;
  const $ = (id) => document.getElementById(id);

  /* ---------- views (hash routing: #booth, #beat-lab) ---------- */
  const VIEWS = { booth: 'view-booth', 'beat-lab': 'view-beatlab' };
  DJ.view = 'booth';
  DJ.setView = (name) => {
    if (!VIEWS[name]) name = 'booth';
    if (location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
    applyView(name);
  };
  function applyView(name) {
    if (!VIEWS[name]) name = 'booth';
    DJ.view = name;
    for (const [n, id] of Object.entries(VIEWS)) { const el = $(id); if (el) el.hidden = n !== name; }
    $('tab-booth').toggleAttribute('aria-current', name === 'booth');
    $('tab-beatlab').toggleAttribute('aria-current', name === 'beat-lab');
    if (name === 'booth') $('tab-booth').setAttribute('aria-current', 'page');
    if (name === 'beat-lab') $('tab-beatlab').setAttribute('aria-current', 'page');
    DJ.bus.emit('view', { name });
    window.dispatchEvent(new Event('resize'));
  }
  window.addEventListener('hashchange', () => applyView(location.hash.slice(1)));

  /* ---------- helpers ---------- */
  /** a macrotask boundary, so each module's init runs in its own task (no single long boot task) */
  const yieldTask = () => new Promise((r) => { try { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); } catch (e) { setTimeout(r, 0); } });
  async function step(label, fn) {
    try { await fn(); return true; } catch (e) { console.error('[boot] ' + label + ' failed', e); return false; } finally { await yieldTask(); }
  }

  /* ---------- persistence of control positions ---------- */
  function persistControls() {
    const saved = U.store.get('controls', null);
    if (saved) DJ.ctl.restore(saved);
    const save = U.debounce(() => U.store.set('controls', DJ.ctl.snapshot()), 600);
    DJ.ctl.onAny((key) => { const m = DJ.ctl.meta(key); if (m && m.persist) save(); });
  }

  /* ---------- files: picker + drop anywhere ---------- */
  function wireFiles() {
    const input = $('file-input');
    const pick = () => { input.value = ''; input.click(); };
    DJ.pickFiles = pick;
    $('tb-import').addEventListener('click', pick);
    input.addEventListener('change', () => {
      const files = [...(input.files || [])];
      if (files.length && DJ.library) DJ.library.importFiles(files).catch((e) => DJ.toast('Import failed: ' + e.message, { kind: 'error' }));
    });
    let depth = 0;
    window.addEventListener('dragenter', (e) => { if (hasFiles(e)) { depth++; document.body.classList.add('dj-dragging'); } });
    window.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) document.body.classList.remove('dj-dragging'); });
    window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
    window.addEventListener('drop', (e) => {
      depth = 0; document.body.classList.remove('dj-dragging');
      if (!hasFiles(e)) return;
      e.preventDefault();
      const files = [...e.dataTransfer.files].filter((f) => /^audio\//.test(f.type) || /\.(mp3|wav|m4a|aac|flac|ogg|opus|aiff?|csv|txt)$/i.test(f.name));
      if (!files.length || !DJ.library) return;
      DJ.library.importFiles(files).catch((err) => DJ.toast('Import failed: ' + err.message, { kind: 'error' }));
    });
  }
  const hasFiles = (e) => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');

  /* ---------- demo content so the booth opens ready to play ---------- */
  async function ensureDemoTracks() {
    if (!DJ.library || !DJ.engine) return;
    const withAudio = DJ.library.tracks.filter((t) => t.hasAudio);
    let demos = withAudio.filter((t) => t.source === 'demo');
    if (!withAudio.length && DJ.beatlab && DJ.beatlab.renderPreset) {
      const specs = [
        { preset: 'house', title: 'Warehouse Groove', bars: 64 },
        { preset: 'bigroom', title: 'Main Stage Drop', bars: 64 },
      ];
      demos = [];
      for (const s of specs) {
        await step('demo ' + s.preset, async () => {
          const r = await DJ.beatlab.renderPreset(s.preset, { bars: s.bars });
          const t = await DJ.library.addBuffer(r.buffer, {
            title: s.title, artist: 'Beat Lab demo', source: 'demo', bpm: r.bpm, firstBeat: 0, key: r.key || null,
          });
          demos.push(t);
        });
      }
    }
    // load decks 1 & 2 if empty
    const pool = withAudio.length ? withAudio : demos;
    for (const [deck, t] of [[1, pool[0]], [2, pool[1] || pool[0]]]) {
      if (t && !DJ.ctl.get('d' + deck + '.loaded')) await step('load deck ' + deck, () => DJ.engine.loadTrack(deck, t));
    }
  }

  /* ---------- boot ---------- */
  async function boot() {
    applyView(location.hash.slice(1) || 'booth');
    persistControls();
    wireFiles();
    if (DJ.engine) await step('engine', () => DJ.engine.init());
    if (DJ.library) await step('library', () => DJ.library.init());
    if (DJ.spotify) await step('spotify', () => DJ.spotify.init());
    if (DJ.screen) await step('screen', () => DJ.screen.init($('screen')));
    if (DJ.library && DJ.library.mount) await step('browser', () => DJ.library.mount($('browser')));
    if (DJ.ui) await step('controller', () => DJ.ui.init($('controller')));
    if (DJ.beatlab) await step('beatlab', () => DJ.beatlab.init($('beatlab')));
    if (DJ.easy) await step('easy', () => DJ.easy.init());
    DJ.bus.emit('app:ready');
    document.documentElement.classList.add('dj-ready');
    await step('demo', ensureDemoTracks);
    DJ.bus.emit('app:demo-ready');
  }
  DJ.ready = new Promise((res) => {
    const go = () => boot().then(res, (e) => { console.error('[boot]', e); res(); });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go();
  });
})();
