/* DJ Booth — screen.js (SCREEN module, SPEC §4.7 + §10)
 * The "laptop screen" above the controller: big scrolling 3-band waveforms with beat grid, cues and loops,
 * a beat-match (phase) meter between the two active decks, and a panel per deck with track info, key, BPM,
 * times, state badges, phrase counter and a full-track overview you can click to jump.
 *
 *   DJ.screen.init(el)          build into #screen
 *   DJ.screen.setZoom(seconds)  seconds of audio across the big waveforms (also zoomIn/zoomOut/zoom)
 *   DJ.screen.seek(n, seconds)  jump deck n (overview / keyboard use it)
 *
 * Rendering: one requestAnimationFrame loop. Big waveforms are pre-rendered into 512 px ImageData tiles per
 * deck (lazy, LRU) and blitted each frame; only overlays (grid, cues, loop, playhead) are drawn per frame.
 * Nothing redraws unless its signature (position in device pixels, zoom, state) changed. No layout reads in
 * the loop: sizes come from ResizeObserver.
 */
(function () {
  'use strict';
  const DJ = (window.DJ = window.DJ || {});

  const ZOOMS = [2, 3, 4, 6, 8, 12, 16, 24, 32];       // seconds visible across the big waveform
  const TILE_W = 512;                                   // device px per waveform tile
  const MAX_TILES = 24;                                 // per deck
  const TILE_BUDGET_MS = 6;                             // tile rendering per frame
  const PHRASE_BARS = 8;                                // 32-beat phrases
  const DECK_ORDER = [3, 1, 2, 4];                      // left side decks, then right side

  const sideOf = (n) => (n % 2 ? 'L' : 'R');
  const ctlHas = (k) => !!(DJ.ctl && DJ.ctl.has && DJ.ctl.has(k));
  const ctl = (k) => (ctlHas(k) ? DJ.ctl.get(k) : 0);
  const U = () => DJ.util;

  let root = null, wavesEl = null, matchEl = null;
  let inited = false, visible = true, raf = 0;
  let dpr = 1;
  let zoom = 8;
  let view4 = false, layerL = 1, layerR = 2;
  let colors = null;
  const D = {};                                         // per deck state
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(onResize) : null;
  const sized = new Map();                              // element → {w, h} css px
  const M = { canvas: null, ctx: null, w: 0, h: 0, sig: '', off: null, read: null, dbpm: null, chipL: null, chipR: null, state: null };
  const zoomLabel = { el: null };

  /* ====================================================================== *
   * Helpers
   * ====================================================================== */
  function readColors() {
    const cs = getComputedStyle(document.documentElement);
    const v = (name, def) => (cs.getPropertyValue(name).trim() || def);
    const rgb = (hex) => {
      const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
      if (!m) return [255, 255, 255];
      let s = m[1];
      if (s.length === 3) s = s.split('').map((c) => c + c).join('');
      return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
    };
    colors = {
      low: rgb(v('--wf-low', '#2f6bff')), mid: rgb(v('--wf-mid', '#ffb02e')), high: rgb(v('--wf-high', '#f2f5ff')),
      deck: [0, v('--deck1', '#3a8bff'), v('--deck2', '#ff3b47'), v('--deck3', '#3fd463'), v('--deck4', '#b26bff')],
      cue: v('--led-cue', '#ff9a2e'), ok: v('--ok', '#3fd463'), accent: v('--accent', '#ff3b47'),
      font: v('--font-cond', 'Arial Narrow, sans-serif'),
    };
  }
  function cueColor(c) {
    if (c == null) return '#ff3b47';
    if (typeof c === 'string' && /^#[0-9a-f]{3,8}$/i.test(c)) return c;
    const pal = DJ.PAD_COLORS || [];
    return pal[((+c % pal.length) + pal.length) % pal.length] || '#ff3b47';
  }
  const fmtT = (s, tenths) => (U() ? U().fmtTime(s, tenths) : (Math.round(s * 10) / 10).toFixed(1));
  function setText(el, cache, key, s) { if (cache[key] !== s) { cache[key] = s; el.textContent = s; } }
  function setCls(el, cls, on) { if (el.classList.contains(cls) !== !!on) el.classList.toggle(cls, !!on); }

  /** Engine accessors — every call guarded so a missing/failing engine never breaks the screen. */
  function engineInfo(n) {
    const e = DJ.engine;
    if (!e || typeof e.deckInfo !== 'function') return null;
    try { return e.deckInfo(n) || null; } catch (err) { return null; }
  }
  function enginePos(n, inf) {
    const e = DJ.engine;
    if (e && typeof e.getPosition === 'function') { try { const p = e.getPosition(n); if (isFinite(p)) return p; } catch (err) { /* fall through */ } }
    return inf && isFinite(inf.position) ? inf.position : 0;
  }
  /** Grid + tempo facts of a deck from engine info (live grid edits included). */
  function gridOf(inf) {
    const t = inf && inf.track;
    const bpm = inf && inf.trackBpm > 0 ? inf.trackBpm : t && t.bpm > 0 ? +t.bpm : 0;
    const firstBeat = inf && isFinite(inf.firstBeat) ? inf.firstBeat : t && isFinite(t.firstBeat) ? +t.firstBeat : 0;
    const rate = inf && inf.rate > 0.05 ? inf.rate : 1;
    const eff = inf && inf.bpm > 0 ? inf.bpm : bpm * rate;
    return { bpm, firstBeat, rate, eff };
  }

  /* ====================================================================== *
   * DOM
   * ====================================================================== */
  function build(el) {
    const h = DJ.util.h;
    root = h('div', { class: 'sc-root sc-v2' });
    wavesEl = h('div', { class: 'sc-waves', role: 'group', 'aria-label': 'Scrolling waveforms' });

    // beat match strip + tools
    M.canvas = h('canvas', { class: 'sc-mcanvas', 'aria-hidden': 'true' });
    M.chipL = h('span', { class: 'sc-mchip' });
    M.chipR = h('span', { class: 'sc-mchip' });
    M.off = h('span', { class: 'sc-moff', text: '—' });
    M.dbpm = h('span', { class: 'sc-mdbpm' });
    M.state = h('span', { class: 'sc-mstate' });
    zoomLabel.el = h('span', { class: 'sc-zoomv', 'aria-live': 'polite' });
    const zBtn = (txt, label, fn) => h('button', { class: 'sc-tool', type: 'button', 'aria-label': label, title: label, text: txt, onclick: fn });
    const v4 = h('button', { class: 'sc-tool sc-v4btn', type: 'button', 'aria-pressed': 'false', title: 'Show all four decks', text: '4 DECKS', onclick: () => { if (ctlHas('g.view4')) DJ.ctl.toggle('g.view4', 'screen'); } });
    matchEl = h('div', { class: 'sc-match' },
      h('div', { class: 'sc-mlabel' }, M.chipL, h('span', { class: 'sc-mtitle', text: 'PHASE' }), M.chipR),
      h('div', { class: 'sc-mmeter', title: 'Beat match: how far apart the beats of the two active decks are. Green and centred = in time.' }, M.canvas),
      h('div', { class: 'sc-mright' },
        h('div', { class: 'sc-mread' }, M.off, M.state, M.dbpm),
        h('div', { class: 'sc-tools' },
          zBtn('−', 'Zoom out', () => stepZoom(1)), zoomLabel.el, zBtn('+', 'Zoom in', () => stepZoom(-1)), v4)));
    M.ctx = M.canvas.getContext('2d');
    observe(M.canvas.parentNode, () => { const s = sized.get(M.canvas.parentNode); M.w = s.w; M.h = s.h; sizeCanvas(M.canvas, s.w, s.h); M.sig = ''; });

    for (const n of DECK_ORDER) {
      const d = (D[n] = makeDeck(n));
      buildRow(d);
      buildPanel(d);
    }
    // waveform rows: left-side decks, the match strip, right-side decks
    wavesEl.append(D[3].row, D[1].row, matchEl, D[2].row, D[4].row);
    root.append(wavesEl);
    for (const n of DECK_ORDER) root.append(D[n].panel);
    el.textContent = '';
    el.append(root);
  }

  function makeDeck(n) {
    return {
      n, side: sideOf(n), track: null, trackId: null, wf: null, wfToken: 0, wfState: 'none', norm: 1, analyzing: -1,
      txt: {}, sig: { wave: '', ov: '', badges: '' }, tiles: new Map(), tileKey: '', tilePool: [],
      ovBase: null, ovKey: '', hover: -1, wave: { w: 0, h: 0 }, ov: { w: 0, h: 0 }, aria: -1, phraseBar: null,
      drag: null, pointers: new Map(), pinch: null, lastInfo: null,
    };
  }

  function buildRow(d) {
    const h = DJ.util.h, n = d.n;
    d.waveCanvas = h('canvas', { class: 'sc-wave', 'aria-hidden': 'true' });
    d.waveCtx = d.waveCanvas.getContext('2d');
    d.row = h('div', { class: 'sc-wrow', 'data-deck': n, title: 'Drag to nudge (playing) or move (paused). Ctrl + wheel or pinch to zoom.' },
      d.waveCanvas,
      h('div', { class: 'sc-wtag', text: String(n) }),
      d.wEmpty = h('div', { class: 'sc-wempty' }, h('b', { text: 'DECK ' + n }), h('span', { text: 'Drop a song here or press LOAD' })));
    d.row.style.setProperty('--dc', 'var(--deck' + n + ')');   // (custom properties need setProperty)
    observe(d.row, () => { const s = sized.get(d.row); d.wave.w = s.w; d.wave.h = s.h; sizeCanvas(d.waveCanvas, s.w, s.h); d.sig.wave = ''; });
    wireWave(d);
    wireDrop(d, d.row);
  }

  function buildPanel(d) {
    const h = DJ.util.h, n = d.n;
    const led = (cls, label, help) => h('span', { class: 'sc-led sc-led-' + cls, title: help, text: label });
    d.el = {
      badge: h('button', { class: 'sc-badge', type: 'button', text: String(n), 'aria-label': 'Deck ' + n + ' — make it the active deck on the ' + (d.side === 'L' ? 'left' : 'right'), onclick: () => selectLayer(n) }),
      title: h('div', { class: 'sc-title' }), artist: h('div', { class: 'sc-artist' }),
      keyV: h('div', { class: 'sc-key-v' }), keyN: h('div', { class: 'sc-key-n' }),
      bpmV: h('div', { class: 'sc-bpm-v' }), pitch: h('div', { class: 'sc-pitch' }),
      remain: h('div', { class: 'sc-remain' }), elapsed: h('div', { class: 'sc-elapsed' }),
      sync: led('sync', 'SYNC', 'Sync is on: tempo and beats follow the master deck.'),
      master: led('master', 'MASTER', 'This deck is the tempo master.'),
      keylock: led('keylock', 'KEY LOCK', 'Key lock: the key stays the same when the tempo changes.'),
      slip: led('slip', 'SLIP', 'Slip mode: the track keeps running underneath while you scratch, loop or jump.'),
      q: led('q', 'Q', 'Quantize: cues, loops and jumps snap to the beat.'),
      loop: led('loop', 'LOOP', 'A loop is playing.'),
      bar: h('div', { class: 'sc-bar' }), lamps: [], segs: [], toPhrase: h('div', { class: 'sc-tophrase' }),
      key: null, bpm: null, time: null,
    };
    const E = d.el;
    for (let i = 0; i < 4; i++) E.lamps.push(h('i', { class: 'sc-lamp' }));
    for (let i = 0; i < PHRASE_BARS; i++) E.segs.push(h('i', { class: 'sc-seg' }));
    E.key = h('div', { class: 'sc-key', title: 'Key (Camelot wheel). Green: mixes well with the other active deck.' }, E.keyV, E.keyN);
    E.bpm = h('div', { class: 'sc-bpm', title: 'Tempo (BPM) and pitch change' }, E.bpmV, E.pitch);
    E.time = h('div', { class: 'sc-time', title: 'Time remaining / elapsed' }, E.remain, E.elapsed);
    const head = h('div', { class: 'sc-head' }, E.badge, h('div', { class: 'sc-meta' }, E.title, E.artist), E.key, E.bpm, E.time);
    const phrase = h('div', { class: 'sc-phrase', title: 'Bar.beat, the 8-bar (32-beat) phrase and bars left until the next phrase' },
      h('div', { class: 'sc-lamps' }, ...E.lamps), E.bar, h('div', { class: 'sc-segs' }, ...E.segs), E.toPhrase);
    const sub = h('div', { class: 'sc-sub' }, h('div', { class: 'sc-leds' }, E.sync, E.master, E.keylock, E.slip, E.q, E.loop), phrase);
    d.ovCanvas = h('canvas', { class: 'sc-ovc', tabindex: '0', role: 'slider', 'aria-label': 'Deck ' + n + ' track position', 'aria-valuemin': '0', 'aria-valuemax': '0', 'aria-valuenow': '0' });
    d.ovCtx = d.ovCanvas.getContext('2d');
    const ov = h('div', { class: 'sc-ov' }, d.ovCanvas);
    d.pEmpty = h('div', { class: 'sc-pempty' },
      h('div', { class: 'sc-pempty-n', text: String(n) }),
      h('div', { class: 'sc-pempty-t' }, h('b', { text: 'Deck ' + n + ' is empty' }), h('span', { text: 'Drop a song here or press LOAD ' + n })));
    d.panel = h('section', { class: 'sc-deck', 'data-deck': n, 'aria-label': 'Deck ' + n }, head, sub, ov, d.pEmpty);
    d.panel.style.setProperty('--dc', 'var(--deck' + n + ')');
    observe(ov, () => { const s = sized.get(ov); d.ov.w = s.w; d.ov.h = s.h; sizeCanvas(d.ovCanvas, s.w, s.h); d.ovKey = ''; d.sig.ov = ''; });
    wireOverview(d);
    wireDrop(d, d.panel);
  }

  /* ---------------- sizing ---------------- */
  function observe(el, fn) { el.__scResize = fn; if (ro) ro.observe(el); else { sized.set(el, { w: el.clientWidth, h: el.clientHeight }); fn(); } }
  function onResize(entries) {
    for (const en of entries) {
      const el = en.target, r = en.contentRect;
      const w = Math.round(r.width), h = Math.round(r.height);
      const old = sized.get(el);
      if (old && old.w === w && old.h === h) continue;
      sized.set(el, { w, h });
      if (el.__scResize) el.__scResize();
    }
    kick();
  }
  function sizeCanvas(c, w, h) {
    const W = Math.max(1, Math.round(w * dpr)), H = Math.max(1, Math.round(h * dpr));
    if (c.width !== W) c.width = W;
    if (c.height !== H) c.height = H;
  }
  function updateDpr() {
    const nd = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    if (nd === dpr) return;
    dpr = nd;
    for (const [el] of sized) if (el.__scResize) el.__scResize();
  }

  /* ====================================================================== *
   * Layer / view state
   * ====================================================================== */
  function readLayout() {
    view4 = !!ctl('g.view4');
    layerL = ctl('L.deck') === 3 ? 3 : 1;
    layerR = ctl('R.deck') === 4 ? 4 : 2;
    root.classList.toggle('sc-v4', view4);
    root.classList.toggle('sc-v2', !view4);
    for (const n of DECK_ORDER) {
      const d = D[n], active = n === layerL || n === layerR, show = view4 || active;
      d.row.hidden = !show; d.panel.hidden = !show;
      setCls(d.panel, 'sc-active', active); setCls(d.row, 'sc-active', active);
      setCls(d.panel, 'sc-al', n === layerL); setCls(d.panel, 'sc-ar', n === layerR);
    }
    const b = matchEl.querySelector('.sc-v4btn');
    if (b) b.setAttribute('aria-pressed', String(view4));
    M.chipL.textContent = String(layerL); M.chipL.style.setProperty('--dc', 'var(--deck' + layerL + ')');
    M.chipR.textContent = String(layerR); M.chipR.style.setProperty('--dc', 'var(--deck' + layerR + ')');
    M.sig = '';
    for (const n of DECK_ORDER) { D[n].sig.wave = ''; D[n].sig.ov = ''; D[n].txt = {}; }
    kick();
  }
  function selectLayer(n) {
    if (!ctlHas('L.deck')) return;
    if (n % 2) DJ.ctl.set('L.deck', n, 'screen'); else DJ.ctl.set('R.deck', n, 'screen');
  }
  const visibleDecks = () => (view4 ? DECK_ORDER : [layerL, layerR]);

  /* ====================================================================== *
   * Zoom
   * ====================================================================== */
  function setZoom(sec) {
    sec = +sec;
    if (!isFinite(sec) || sec <= 0) return;
    zoom = Math.max(ZOOMS[0] / 2, Math.min(ZOOMS[ZOOMS.length - 1] * 2, sec));
    if (U()) U().store.set('screen.zoom', zoom);
    zoomLabel.el && (zoomLabel.el.textContent = (zoom < 10 ? zoom.toFixed(zoom % 1 ? 1 : 0) : Math.round(zoom)) + ' s');
    for (const n of DECK_ORDER) D[n] && (D[n].sig.wave = '');
    kick();
  }
  function stepZoom(dir) {
    let i = ZOOMS.findIndex((z) => z >= zoom - 1e-6);
    if (i < 0) i = ZOOMS.length - 1;
    if (ZOOMS[i] !== zoom && dir < 0) { setZoom(ZOOMS[Math.max(0, i - 1)]); return; }
    setZoom(ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, i + dir))]);
  }

  /* ====================================================================== *
   * Seeking
   * ====================================================================== */
  /** Jump deck n to `sec`. Uses engine.seek when present; otherwise the needle-search control (with the side's
   *  SHIFT held for that instant while playing — the needle is locked during playback otherwise). */
  function seek(n, sec) {
    const inf = engineInfo(n);
    if (!inf || !inf.loaded || !(inf.duration > 0)) return false;
    sec = Math.max(0, Math.min(inf.duration, sec));
    const e = DJ.engine;
    if (e && typeof e.seek === 'function') { e.seek(n, sec); kick(); return true; }
    const key = 'd' + n + '.needle';
    if (!ctlHas(key)) return false;
    const sh = sideOf(n) + '.shift', hold = inf.playing && ctlHas(sh) && !(ctl(sh) > 0);
    if (hold) DJ.ctl.set(sh, 1, 'screen');
    DJ.ctl.set(key, sec / inf.duration, 'screen');
    if (hold) DJ.ctl.set(sh, 0, 'screen');
    kick();
    return true;
  }
  function releaseNeedle(n) { const k = 'd' + n + '.needle'; if (ctlHas(k) && ctl(k) >= 0) DJ.ctl.set(k, -1, 'screen'); }

  /* ====================================================================== *
   * Pointer + keyboard wiring
   * ====================================================================== */
  function wireOverview(d) {
    const c = d.ovCanvas;
    let down = false;
    const frac = (e) => { const s = sized.get(c.parentNode) || { w: 1 }; const r = c.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, s.w))); };
    c.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      const inf = engineInfo(d.n);
      if (!inf || !inf.loaded) return;
      down = true;
      try { c.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ }
      seek(d.n, frac(e) * inf.duration);
      e.preventDefault();
    });
    c.addEventListener('pointermove', (e) => {
      const f = frac(e);
      d.hover = e.pointerType === 'mouse' || down ? f : -1;
      if (down) { const inf = engineInfo(d.n); if (inf && inf.loaded) seek(d.n, f * inf.duration); }
      kick();
    });
    const up = (e) => { if (!down) return; down = false; releaseNeedle(d.n); try { c.releasePointerCapture(e.pointerId); } catch (x) { /* ignore */ } };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('pointerleave', () => { if (!down) { d.hover = -1; kick(); } });
    c.addEventListener('keydown', (e) => {
      const inf = engineInfo(d.n);
      if (!inf || !inf.loaded) return;
      const p = enginePos(d.n, inf), step = e.shiftKey ? 30 : 5;
      let to = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') to = p + step;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') to = p - step;
      else if (e.key === 'Home') to = 0;
      else if (e.key === 'End') to = inf.duration - 1;
      if (to == null) return;
      e.preventDefault(); e.stopPropagation();
      seek(d.n, to); releaseNeedle(d.n);
    });
  }

  function wireWave(d) {
    const c = d.waveCanvas;
    const pinchDist = () => { const p = [...d.pointers.values()]; return Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y); };
    c.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      d.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { c.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ }
      if (d.pointers.size === 2) { d.drag = null; d.pinch = { dist: pinchDist(), zoom }; }
      else if (d.pointers.size === 1) d.drag = { x: e.clientX };
      e.preventDefault();
    });
    c.addEventListener('pointermove', (e) => {
      const p = d.pointers.get(e.pointerId);
      if (!p) return;
      p.x = e.clientX; p.y = e.clientY;
      if (d.pinch && d.pointers.size >= 2) {
        const dist = pinchDist();
        if (dist > 10) setZoom(d.pinch.zoom * (d.pinch.dist / dist));
        return;
      }
      if (!d.drag) return;
      const dx = e.clientX - d.drag.x;
      d.drag.x = e.clientX;
      if (!dx) return;
      const inf = engineInfo(d.n);
      if (!inf || !inf.loaded || !DJ.engine || typeof DJ.engine.jog !== 'function') return;
      const g = gridOf(inf), w = d.wave.w || 1;
      // css px → seconds of track (the waveform shows `zoom` seconds of real time); drag right = earlier
      const dSec = (-dx * zoom * g.rate) / w;
      try { DJ.engine.jog(d.n, dSec / 1.8); } catch (x) { /* ignore */ }   // engine: 1 revolution = 1.8 s
      kick();
    });
    const up = (e) => {
      d.pointers.delete(e.pointerId);
      if (d.pointers.size < 2) d.pinch = null;
      if (!d.pointers.size) d.drag = null;
      else if (d.pointers.size === 1 && !d.drag) { const p = [...d.pointers.values()][0]; d.drag = { x: p.x }; }
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;               // plain wheel scrolls the page
      e.preventDefault();
      setZoom(zoom * Math.pow(1.0018, e.deltaY * (e.deltaMode === 1 ? 33 : 1)));
    }, { passive: false });
  }

  /** Drop target: library rows ('text/x-dj-track') and audio files load onto deck n. */
  function wireDrop(d, el) {
    const accepts = (e) => {
      const t = e.dataTransfer && e.dataTransfer.types ? [...e.dataTransfer.types] : [];
      return t.includes('text/x-dj-track') || t.includes('Files');
    };
    let depth = 0;
    el.addEventListener('dragenter', (e) => { if (!accepts(e)) return; depth++; setDrop(d, true); e.preventDefault(); });
    el.addEventListener('dragover', (e) => { if (!accepts(e)) return; e.preventDefault(); try { e.dataTransfer.dropEffect = 'copy'; } catch (x) { /* ignore */ } setDrop(d, true); });
    el.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) setDrop(d, false); });
    el.addEventListener('drop', (e) => {
      if (!accepts(e)) return;
      e.preventDefault();
      e.stopPropagation();                                  // app.js would also import the files
      depth = 0; setDrop(d, false);
      document.body.classList.remove('dj-dragging');
      try { window.dispatchEvent(new Event('dragleave')); } catch (x) { /* resets app.js's drag counter */ }
      const lib = DJ.library;
      const id = e.dataTransfer.getData('text/x-dj-track');
      if (id) {
        if (lib && typeof lib.loadToDeck === 'function') Promise.resolve(lib.loadToDeck(id, d.n)).catch((err) => console.warn('[screen] load failed', err));
        else DJ.toast && DJ.toast('The music library is not available.', { kind: 'warn' });
        return;
      }
      const files = [...(e.dataTransfer.files || [])].filter((f) => /^audio\//.test(f.type) || /\.(mp3|wav|m4a|aac|flac|ogg|opus|aiff?|webm)$/i.test(f.name));
      if (!files.length) { DJ.toast && DJ.toast('Drop an audio file (MP3, WAV, AAC, FLAC, OGG…) to load it.', { kind: 'warn' }); return; }
      if (!lib || typeof lib.importFiles !== 'function') { DJ.toast && DJ.toast('The music library is not available.', { kind: 'warn' }); return; }
      d.importing = true; kick();
      Promise.resolve(lib.importFiles([files[0]]))
        .then((tracks) => {
          const t = Array.isArray(tracks) ? tracks.find((x) => x && x.hasAudio !== false) || tracks[0] : null;
          if (t && typeof lib.loadToDeck === 'function') return lib.loadToDeck(t.id, d.n);
          return null;
        })
        .catch((err) => DJ.toast && DJ.toast('Could not load that file: ' + ((err && err.message) || 'unknown error'), { kind: 'error' }))
        .finally(() => { d.importing = false; kick(); });
    });
  }
  function setDrop(d, on) { setCls(d.panel, 'sc-drop', on); setCls(d.row, 'sc-drop', on); }

  /* ====================================================================== *
   * Track + waveform loading
   * ====================================================================== */
  function onLoaded(n, track) {
    const d = D[n];
    if (!d) return;
    d.track = track || null;
    d.trackId = track ? track.id : null;
    d.wf = null; d.wfState = 'loading'; d.norm = 1;
    clearTiles(d); d.ovKey = '';
    d.sig.wave = d.sig.ov = ''; d.txt = {};
    const token = ++d.wfToken;
    fetchWaveform(d, track, token);
    kick();
  }
  function onUnloaded(n) {
    const d = D[n];
    if (!d) return;
    d.wfToken++;
    d.track = null; d.trackId = null; d.wf = null; d.wfState = 'none';
    clearTiles(d); d.ovKey = '';
    d.sig.wave = d.sig.ov = ''; d.txt = {};
    kick();
  }
  async function fetchWaveform(d, track, token) {
    let wf = null;
    const lib = DJ.library;
    try { if (track && lib && typeof lib.getWaveform === 'function') wf = await lib.getWaveform(track.id); } catch (e) { wf = null; }
    if (token !== d.wfToken) return;
    if (!validWf(wf)) {
      // fallback: compute it from the decoded audio
      let buf = null;
      try {
        const e = DJ.engine;
        if (e && typeof e.getBuffer === 'function') buf = e.getBuffer(d.n);
        if (!buf && track && lib && typeof lib.getAudioBuffer === 'function') buf = await lib.getAudioBuffer(track.id);
      } catch (e) { buf = null; }
      if (token !== d.wfToken) return;
      if (buf && DJ.analysis) {
        try {
          wf = typeof DJ.analysis.waveformAsync === 'function' ? await DJ.analysis.waveformAsync(buf) : DJ.analysis.waveformOf(buf);
        } catch (e) { console.warn('[screen] waveform failed', e); wf = null; }
      }
    }
    if (token !== d.wfToken) return;
    if (validWf(wf)) setWaveform(d, wf); else { d.wfState = 'missing'; kick(); }
  }
  const validWf = (w) => !!(w && w.length > 0 && w.peak && w.low && w.mid && w.high && w.peak.length >= w.length);
  function setWaveform(d, wf) {
    d.wf = wf; d.wfState = 'ready';
    // display normalisation: the 99.5th percentile of the peaks reaches ~96% of the height (quiet tracks up to ×4)
    const hist = new Uint32Array(256);
    for (let i = 0; i < wf.length; i++) hist[wf.peak[i]]++;
    let acc = 0, p = 255;
    const target = wf.length * 0.005;
    for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= target) { p = v; break; } }
    d.norm = Math.min(4, 0.96 / Math.max(0.05, p / 255));
    clearTiles(d); d.ovKey = '';
    d.sig.wave = d.sig.ov = '';
    kick();
  }

  /* ====================================================================== *
   * Waveform rendering (ImageData, per column, mirrored, 3 bands layered low → mid → high)
   * ====================================================================== */
  /** Band amplitudes at a column covering [p0, p1) waveform points → into out[4] (peak, low, mid, high) 0..1. */
  function sample(wf, p0, p1, out) {
    const L = wf.length;
    if (p1 - p0 >= 1) {
      let a = Math.max(0, Math.floor(p0)), b = Math.min(L, Math.ceil(p1));
      let pk = 0, lo = 0, mi = 0, hi = 0;
      for (let i = a; i < b; i++) {
        if (wf.peak[i] > pk) pk = wf.peak[i];
        if (wf.low[i] > lo) lo = wf.low[i];
        if (wf.mid[i] > mi) mi = wf.mid[i];
        if (wf.high[i] > hi) hi = wf.high[i];
      }
      out[0] = pk / 255; out[1] = lo / 255; out[2] = mi / 255; out[3] = hi / 255;
    } else {
      const x = (p0 + p1) / 2 - 0.5, i = Math.floor(x), f = x - i;
      const g = (arr) => { const v0 = i >= 0 && i < L ? arr[i] : 0, v1 = i + 1 >= 0 && i + 1 < L ? arr[i + 1] : 0; return (v0 + (v1 - v0) * f) / 255; };
      out[0] = g(wf.peak); out[1] = g(wf.low); out[2] = g(wf.mid); out[3] = g(wf.high);
    }
  }
  const BAND_GAIN = [1, 1.05, 1.35, 1.9];                // display emphasis: peak, low, mid, high
  const shape = (v, norm, k) => { const x = v * norm * BAND_GAIN[k]; return x <= 0 ? 0 : x >= 1 ? 1 : Math.pow(x, 0.82); };

  /** Pre-shaded row colours per layer for a canvas of height H (centre brighter, edges darker). */
  function layerShades(H, mirrored) {
    const C = colors, layers = [
      [C.low[0] * 0.28, C.low[1] * 0.3, C.low[2] * 0.45],   // peak envelope (dim blue)
      C.low, C.mid, C.high,
    ];
    return layers.map((rgb) => {
      const out = new Uint32Array(H);
      for (let y = 0; y < H; y++) {
        const t = mirrored ? Math.abs((y + 0.5) / H - 0.5) * 2 : 1 - (y + 0.5) / H;   // 0 centre/bottom … 1 edge/top
        const s = 1.08 - 0.3 * t;
        const r = Math.min(255, rgb[0] * s) | 0, g = Math.min(255, rgb[1] * s) | 0, b = Math.min(255, rgb[2] * s) | 0;
        out[y] = ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
      }
      return out;
    });
  }
  /** Blend packed colour c over pixel i with coverage a (0..1). */
  function blendPx(px, i, c, a) {
    if (a <= 0.004) return;
    if (a >= 0.996) { px[i] = c; return; }
    const o = px[i], oa = (o >>> 24) / 255;
    const r = c & 255, g = (c >>> 8) & 255, b = (c >>> 16) & 255;
    const or = o & 255, og = (o >>> 8) & 255, ob = (o >>> 16) & 255;
    const na = a + oa * (1 - a);
    const k = na > 0 ? 1 / na : 0;
    const R = ((r * a + or * oa * (1 - a)) * k) | 0, G = ((g * a + og * oa * (1 - a)) * k) | 0, B = ((b * a + ob * oa * (1 - a)) * k) | 0;
    px[i] = ((((na * 255) | 0) << 24) | (B << 16) | (G << 8) | R) >>> 0;
  }
  /** Fill a vertical run [y0f, y1f) (fractional, antialiased ends) in column x with a shaded layer. */
  function fillRun(px, W, H, x, y0f, y1f, shade) {
    if (y1f - y0f <= 0.01) return;
    const y0 = Math.max(0, Math.ceil(y0f)), y1 = Math.min(H, Math.floor(y1f));
    for (let y = y0; y < y1; y++) px[y * W + x] = shade[y];
    const top = y0 - 1;
    if (top >= 0 && top < H) blendPx(px, top * W + x, shade[top], Math.min(1, y0 - y0f));
    if (y1 >= 0 && y1 < H && y1 >= y0) blendPx(px, y1 * W + x, shade[y1], Math.min(1, y1f - y1));
  }

  /* ---------------- big waveform tiles ---------------- */
  function clearTiles(d) {
    for (const t of d.tiles.values()) d.tilePool.push(t.canvas);
    d.tiles.clear();
    d.tileKey = '';
  }
  function getTile(d, ti, S, H, budget) {
    const t = d.tiles.get(ti);
    if (t) { t.used = performance.now(); return t.canvas; }
    if (performance.now() > budget.until) return null;
    const c = d.tilePool.pop() || document.createElement('canvas');
    if (c.width !== TILE_W) c.width = TILE_W;
    if (c.height !== H) c.height = H;
    renderTile(d, c, ti, S, H);
    d.tiles.set(ti, { canvas: c, used: performance.now() });
    if (d.tiles.size > MAX_TILES) {
      let oldK = null, oldT = Infinity;
      for (const [k, v] of d.tiles) if (v.used < oldT) { oldT = v.used; oldK = k; }
      if (oldK != null) { d.tilePool.push(d.tiles.get(oldK).canvas); d.tiles.delete(oldK); }
    }
    return c;
  }
  function renderTile(d, canvas, ti, S, H) {
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(TILE_W, H);
    const px = new Uint32Array(img.data.buffer);
    const wf = d.wf, rate = wf.rate || 150, norm = d.norm;
    if (!d.shadeH || d.shadeH !== H) { d.shades = layerShades(H, true); d.shadeH = H; }
    const sh = d.shades, mid = H / 2, A = H / 2 - 1;
    const v = [0, 0, 0, 0];
    const dur = wf.length / rate;
    for (let x = 0; x < TILE_W; x++) {
      const t0 = (ti * TILE_W + x) / S, t1 = t0 + 1 / S;
      if (t1 <= 0 || t0 >= dur) continue;
      sample(wf, t0 * rate, t1 * rate, v);
      for (let k = 0; k < 4; k++) {
        const hh = shape(v[k], norm, k) * A;
        if (hh > 0.05) fillRun(px, TILE_W, H, x, mid - hh, mid + hh, sh[k]);
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  /* ---------------- overview base ---------------- */
  function renderOverviewBase(d, W, H) {
    if (!d.ovBase) d.ovBase = document.createElement('canvas');
    const c = d.ovBase;
    if (c.width !== W) c.width = W;
    if (c.height !== H) c.height = H;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, W, H);
    const wf = d.wf;
    if (!wf) return;
    const img = ctx.createImageData(W, H), px = new Uint32Array(img.data.buffer);
    const sh = layerShades(H, false), L = wf.length, v = [0, 0, 0, 0];
    const top = Math.round(3 * dpr), base = H - Math.round(5 * dpr), A = base - top;
    for (let x = 0; x < W; x++) {
      sample(wf, (x / W) * L, ((x + 1) / W) * L, v);
      for (let k = 0; k < 4; k++) {
        const hh = shape(v[k], d.norm, k) * A;
        if (hh > 0.05) fillRun(px, W, H, x, base - hh, base, sh[k]);
      }
    }
    ctx.putImageData(img, 0, 0);
    // time ruler: minute ticks (30 s ticks smaller)
    const dur = L / (wf.rate || 150);
    ctx.fillStyle = 'rgba(255,255,255,0.28)';
    for (let s = 30; s < dur; s += 30) {
      const x = Math.round((s / dur) * W), big = s % 60 === 0;
      ctx.fillRect(x, H - (big ? 4 : 2) * dpr, Math.max(1, dpr), (big ? 4 : 2) * dpr);
    }
  }

  /* ====================================================================== *
   * Per-frame drawing
   * ====================================================================== */
  function drawWave(d, inf, pos, now) {
    const c = d.waveCanvas, ctx = d.waveCtx, W = c.width, H = c.height;
    if (W < 4 || H < 4) return;
    const loaded = !!(inf && inf.loaded && inf.duration > 0);
    const g = gridOf(inf);
    const Sreal = W / zoom;                                  // device px per second of real time
    const S = Sreal / g.rate;                                // device px per second of track
    const cx = Math.round(W / 2);
    const cues = loaded ? (inf.hotcues || []) : [];
    const lp = loaded ? inf.loop : null;
    const slip = loaded && inf.slip && inf.slip.active ? inf.slip.position : null;
    const sigCues = cues.map((q) => (q ? q.pos.toFixed(3) + q.color : '-')).join(',');
    const sig = [loaded ? d.trackId : '', d.wfState, Math.round(pos * S * 4), W, H, zoom, g.rate.toFixed(4), g.bpm, g.firstBeat.toFixed(4),
      sigCues, lp ? lp.in + ':' + lp.out + ':' + lp.enabled : '', slip == null ? '' : Math.round(slip * S), inf ? inf.cuePoint : '', d.tilesPending ? now : ''].join('|');
    if (sig === d.sig.wave) return;
    d.sig.wave = sig;
    ctx.clearRect(0, 0, W, H);
    // centre line
    ctx.fillStyle = 'rgba(255,255,255,0.07)';
    ctx.fillRect(0, Math.floor(H / 2), W, Math.max(1, Math.round(dpr / 2)));
    if (!loaded) return;

    // --- waveform tiles (rendered at a quantised rate; stretched by the remainder for smooth pitch changes)
    d.tilesPending = false;
    if (d.wf) {
      const rq = Math.max(0.25, Math.round(g.rate * 25) / 25);
      const Sq = Sreal / rq, stretch = S / Sq;
      const key = d.trackId + '|' + Sq.toFixed(4) + '|' + H + '|' + d.norm;
      if (key !== d.tileKey) { clearTiles(d); d.tileKey = key; }
      const x0 = pos * Sq - cx / stretch, x1 = pos * Sq + (W - cx) / stretch;
      const tA = Math.floor(x0 / TILE_W), tB = Math.floor(x1 / TILE_W);
      ctx.imageSmoothingEnabled = Math.abs(stretch - 1) > 1e-4;
      for (let ti = tA; ti <= tB; ti++) {
        if ((ti + 1) * TILE_W / Sq <= 0 || (ti * TILE_W) / Sq >= inf.duration) continue;
        const tile = getTile(d, ti, Sq, H, frameBudget);
        if (!tile) { d.tilesPending = true; continue; }
        let dx = cx + (ti * TILE_W - pos * Sq) * stretch;
        if (!ctx.imageSmoothingEnabled) dx = Math.round(dx);
        ctx.drawImage(tile, dx, 0, TILE_W * stretch, H);
      }
      // prefetch the tile ahead while there is budget left
      if (!d.tilesPending) getTile(d, tB + 1, Sq, H, frameBudget);
    }
    const X = (t) => cx + (t - pos) * S;

    // --- track start / end
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    const xs = X(0), xe = X(inf.duration);
    if (xs > 0) ctx.fillRect(0, 0, Math.min(W, xs), H);
    if (xe < W) { ctx.fillRect(Math.max(0, xe), 0, W - Math.max(0, xe), H); ctx.fillStyle = colors.accent; ctx.fillRect(Math.round(xe), 0, Math.max(1, dpr), H); }

    // --- loop region
    if (lp && lp.in != null && lp.out != null && lp.out > lp.in) {
      const a = X(lp.in), b = X(lp.out);
      if (b > 0 && a < W) {
        ctx.fillStyle = lp.enabled ? 'rgba(255,154,46,0.22)' : 'rgba(160,170,180,0.12)';
        ctx.fillRect(a, 0, b - a, H);
        ctx.fillStyle = lp.enabled ? colors.cue : 'rgba(180,190,200,0.6)';
        ctx.fillRect(Math.round(a), 0, Math.max(1, Math.round(dpr * 1.5)), H);
        ctx.fillRect(Math.round(b) - Math.max(1, Math.round(dpr * 1.5)), 0, Math.max(1, Math.round(dpr * 1.5)), H);
      }
    }

    // --- beat grid
    if (g.bpm > 0) {
      const spb = 60 / g.bpm, pxBeat = spb * S;
      const kA = Math.ceil((pos - cx / S - g.firstBeat) / spb), kB = Math.floor((pos + (W - cx) / S - g.firstBeat) / spb);
      const barPx = pxBeat * 4;
      const labelEvery = barPx > 34 * dpr ? 1 : barPx > 17 * dpr ? 2 : barPx > 8 * dpr ? 4 : 8;
      const tick = Math.round(5 * dpr), lw = Math.max(1, Math.round(dpr));
      ctx.font = '600 ' + Math.round(10 * dpr) + 'px ' + colors.font;
      ctx.textBaseline = 'top';
      if (kB - kA < 2000) {
        for (let k = kA; k <= kB; k++) {
          const x = Math.round(X(g.firstBeat + k * spb));
          const isBar = ((k % 4) + 4) % 4 === 0;
          if (!isBar && pxBeat < 5 * dpr) continue;
          if (isBar) {
            const bar = Math.floor(k / 4), phrase = ((bar % PHRASE_BARS) + PHRASE_BARS) % PHRASE_BARS === 0;
            ctx.fillStyle = phrase ? 'rgba(255,59,71,0.75)' : 'rgba(255,255,255,0.36)';
            ctx.fillRect(x, 0, lw, H);
            if (((bar % labelEvery) + labelEvery) % labelEvery === 0) {
              const label = String(bar + 1);
              ctx.fillStyle = 'rgba(0,0,0,0.6)';
              const tw = ctx.measureText(label).width;
              ctx.fillRect(x + lw, 0, tw + 5 * dpr, 12 * dpr);
              ctx.fillStyle = phrase ? '#ff6b73' : 'rgba(255,255,255,0.78)';
              ctx.fillText(label, x + lw + 2.5 * dpr, 1 * dpr);
            }
          } else {
            ctx.fillStyle = 'rgba(255,255,255,0.13)';
            ctx.fillRect(x, 0, lw, H);
            ctx.fillStyle = 'rgba(255,255,255,0.5)';
            ctx.fillRect(x, 0, lw, tick); ctx.fillRect(x, H - tick, lw, tick);
          }
        }
      }
    }

    // --- memory cue (orange triangle at the bottom)
    if (inf.cuePoint != null && isFinite(inf.cuePoint)) {
      const x = X(inf.cuePoint);
      if (x > -10 && x < W + 10) {
        const s = 6 * dpr;
        ctx.fillStyle = colors.cue;
        ctx.beginPath(); ctx.moveTo(x - s, H); ctx.lineTo(x + s, H); ctx.lineTo(x, H - s * 1.2); ctx.closePath(); ctx.fill();
      }
    }

    // --- hot cue flags
    ctx.font = '700 ' + Math.round(10 * dpr) + 'px ' + colors.font;
    ctx.textBaseline = 'middle';
    for (let i = 0; i < cues.length; i++) {
      const q = cues[i];
      if (!q || !isFinite(q.pos)) continue;
      const x = Math.round(X(q.pos));
      if (x < -20 * dpr || x > W + 2) continue;
      const col = cueColor(q.color), fw = 14 * dpr, fh = 13 * dpr, top = 13 * dpr;
      ctx.fillStyle = col;
      ctx.globalAlpha = 0.85;
      ctx.fillRect(x, top, Math.max(1, Math.round(dpr * 1.5)), H - top);
      ctx.globalAlpha = 1;
      ctx.fillRect(x, top, fw, fh);
      ctx.fillStyle = '#0b0c0e';
      ctx.textAlign = 'center';
      ctx.fillText(String(i + 1), x + fw / 2, top + fh / 2 + 0.5 * dpr);
      ctx.textAlign = 'start';
    }

    // --- slip ghost
    if (slip != null) {
      const x = Math.round(X(slip));
      if (x >= 0 && x <= W) {
        ctx.fillStyle = 'rgba(63,224,122,0.9)';
        for (let y = 0; y < H; y += 6 * dpr) ctx.fillRect(x, y, Math.max(1, Math.round(dpr * 1.5)), 3 * dpr);
        ctx.font = '700 ' + Math.round(9 * dpr) + 'px ' + colors.font;
        ctx.textBaseline = 'bottom';
        ctx.fillText('SLIP', x + 3 * dpr, H - 2 * dpr);
      }
    }

    // --- playhead (centre)
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.fillRect(cx - Math.round(2 * dpr), 0, Math.round(4 * dpr) + 1, H);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(cx - Math.round(dpr / 2), 0, Math.max(1, Math.round(dpr * 1.5)), H);
    const tr = 5 * dpr;
    ctx.fillStyle = colors.accent;
    ctx.beginPath(); ctx.moveTo(cx - tr, 0); ctx.lineTo(cx + tr + dpr / 2, 0); ctx.lineTo(cx + dpr / 4, tr); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(cx - tr, H); ctx.lineTo(cx + tr + dpr / 2, H); ctx.lineTo(cx + dpr / 4, H - tr); ctx.closePath(); ctx.fill();
  }

  function drawOverview(d, inf, pos) {
    const c = d.ovCanvas, ctx = d.ovCtx, W = c.width, H = c.height;
    if (W < 4 || H < 4) return;
    const loaded = !!(inf && inf.loaded && inf.duration > 0);
    const dur = loaded ? inf.duration : 0;
    const key = (loaded ? d.trackId : '') + '|' + d.wfState + '|' + W + '|' + H + '|' + d.norm;
    if (key !== d.ovKey) { d.ovKey = key; if (loaded && d.wf) renderOverviewBase(d, W, H); else if (d.ovBase) d.ovBase.getContext('2d').clearRect(0, 0, d.ovBase.width, d.ovBase.height); d.sig.ov = ''; }
    const px = loaded ? Math.round((pos / dur) * W) : -1;
    const cues = loaded ? inf.hotcues || [] : [];
    const lp = loaded ? inf.loop : null;
    const slip = loaded && inf.slip && inf.slip.active ? Math.round((inf.slip.position / dur) * W) : -1;
    const remainWarn = loaded && dur - pos < 30 && inf.playing ? Math.floor(performance.now() / 500) % 2 : 0;
    const hov = d.hover >= 0 && loaded ? Math.round(d.hover * W) : -1;
    const sig = [key, px, cues.map((q) => (q ? q.pos.toFixed(2) + q.color : '-')).join(','), lp ? lp.in + ':' + lp.out + ':' + lp.enabled : '', slip, inf ? inf.cuePoint : '', remainWarn, hov].join('|');
    if (sig === d.sig.ov) return;
    d.sig.ov = sig;
    ctx.clearRect(0, 0, W, H);
    if (!loaded) return;
    if (d.ovBase && d.wf) ctx.drawImage(d.ovBase, 0, 0);
    else {
      ctx.fillStyle = 'rgba(255,255,255,0.05)';
      ctx.fillRect(0, H / 2, W, Math.max(1, dpr));
    }
    // played part dimmed
    ctx.fillStyle = 'rgba(7,8,9,0.62)';
    ctx.fillRect(0, 0, Math.max(0, px), H);
    // end-of-track warning
    if (remainWarn) { ctx.fillStyle = 'rgba(255,59,71,0.18)'; ctx.fillRect(Math.round(((dur - 30) / dur) * W), 0, W, H); }
    // loop
    if (lp && lp.in != null && lp.out > lp.in) {
      const a = Math.round((lp.in / dur) * W), b = Math.max(a + Math.round(2 * dpr), Math.round((lp.out / dur) * W));
      ctx.fillStyle = lp.enabled ? 'rgba(255,154,46,0.45)' : 'rgba(170,180,190,0.25)';
      ctx.fillRect(a, 0, b - a, H);
    }
    // memory cue
    if (inf.cuePoint != null && isFinite(inf.cuePoint)) {
      const x = (inf.cuePoint / dur) * W, s = 4 * dpr;
      ctx.fillStyle = colors.cue;
      ctx.beginPath(); ctx.moveTo(x - s, H); ctx.lineTo(x + s, H); ctx.lineTo(x, H - s * 1.3); ctx.closePath(); ctx.fill();
    }
    // hot cues
    for (const q of cues) {
      if (!q || !isFinite(q.pos)) continue;
      const x = Math.round((q.pos / dur) * W), col = cueColor(q.color);
      ctx.fillStyle = col;
      ctx.globalAlpha = 0.8; ctx.fillRect(x, 0, Math.max(1, dpr), H); ctx.globalAlpha = 1;
      ctx.beginPath(); ctx.moveTo(x - 4 * dpr, 0); ctx.lineTo(x + 4 * dpr + 1, 0); ctx.lineTo(x + dpr / 2, 5 * dpr); ctx.closePath(); ctx.fill();
    }
    // slip ghost
    if (slip >= 0) { ctx.fillStyle = 'rgba(63,224,122,0.95)'; ctx.fillRect(slip, 0, Math.max(1, dpr), H); }
    // hover position
    if (hov >= 0) {
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.fillRect(hov, 0, Math.max(1, dpr), H);
      const label = fmtT(d.hover * dur, false);
      ctx.font = '600 ' + Math.round(11 * dpr) + 'px ' + colors.font;
      ctx.textBaseline = 'top';
      const tw = ctx.measureText(label).width + 8 * dpr;
      const lx = Math.min(W - tw, Math.max(0, hov + 4 * dpr));
      ctx.fillStyle = 'rgba(0,0,0,0.78)'; ctx.fillRect(lx, 2 * dpr, tw, 14 * dpr);
      ctx.fillStyle = '#fff'; ctx.fillText(label, lx + 4 * dpr, 3.5 * dpr);
    }
    // playhead
    ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(px - Math.round(dpr * 1.5), 0, Math.round(dpr * 3) + 1, H);
    ctx.fillStyle = '#ffffff'; ctx.fillRect(px - Math.round(dpr / 2), 0, Math.max(2, Math.round(dpr * 1.5)), H);
  }

  /* ---------------- text + badges ---------------- */
  function otherKeyFor(n) { return sideOf(n) === 'L' ? layerR : layerL; }
  /** Camelot key as heard: shifted by the pitch when key lock is off. */
  function effectiveKey(inf) {
    const t = inf && inf.track;
    const k = t && t.key ? String(t.key) : null;
    if (!k || !U()) return { key: k, name: t && t.keyName ? t.keyName : '', shift: 0 };
    const P = U().parseCamelot(k);
    if (!P) return { key: k, name: t.keyName || '', shift: 0 };
    let shift = 0;
    const rate = inf.rate > 0.05 ? inf.rate : 1;
    if (!inf.keylock && Math.abs(rate - 1) > 0.001) shift = Math.round(12 * Math.log2(rate));
    if (!shift) return { key: k, name: t.keyName || P.name, shift: 0 };
    return { key: U().camelot(P.pc + shift, P.minor), name: U().pitchName(P.pc + shift, P.minor), shift };
  }

  function updateText(d, inf, pos, now, keyInfo) {
    const E = d.el, T = d.txt;
    const loaded = !!(inf && inf.loaded);
    setCls(d.panel, 'sc-loaded', loaded); setCls(d.row, 'sc-loaded', loaded);
    setCls(d.panel, 'sc-playing', loaded && inf.playing);
    if (!loaded) {
      setText(E.title, T, 'title', ''); setText(E.artist, T, 'artist', '');
      setText(E.keyV, T, 'keyV', ''); setText(E.keyN, T, 'keyN', '');
      setText(E.bpmV, T, 'bpmV', ''); setText(E.pitch, T, 'pitch', '');
      setText(E.remain, T, 'remain', ''); setText(E.elapsed, T, 'elapsed', '');
      setText(E.bar, T, 'bar', ''); setText(E.toPhrase, T, 'toPhrase', '');
      const msg = d.importing ? 'Importing…' : 'Drop a song here or press LOAD ' + d.n;
      const sp = d.pEmpty.querySelector('span');
      if (sp) setText(sp, T, 'emptyMsg', msg);
      return;
    }
    const t = inf.track || {};
    const g = gridOf(inf);
    setText(E.title, T, 'title', String(t.title || t.fileName || 'Untitled'));
    let artist = String(t.artist || '');
    if (d.analyzing >= 0 && d.analyzing < 1 && !(g.bpm > 0)) artist = 'Analysing… ' + Math.round(d.analyzing * 100) + '%';
    else if (d.wfState === 'loading' && !artist) artist = 'Loading waveform…';
    setText(E.artist, T, 'artist', artist);
    // key
    setText(E.keyV, T, 'keyV', keyInfo.key || '—');
    setText(E.keyN, T, 'keyN', keyInfo.key ? (keyInfo.name || '') + (keyInfo.shift ? (keyInfo.shift > 0 ? ' +' : ' ') + keyInfo.shift : '') : 'KEY');
    // bpm + pitch
    setText(E.bpmV, T, 'bpmV', g.bpm > 0 ? g.eff.toFixed(g.eff >= 100 ? 1 : 2) : '---.-');
    const pct = (g.rate - 1) * 100;
    const range = ctlHas('d' + d.n + '.tempo_range') ? (DJ.TEMPO_RANGES || [6, 10, 16, 50])[ctl('d' + d.n + '.tempo_range')] : null;
    setText(E.pitch, T, 'pitch', (pct >= 0 ? '+' : '−') + Math.abs(pct).toFixed(2) + '%' + (range ? '  ±' + range : ''));
    // times
    const dur = inf.duration || 0, rem = Math.max(0, dur - pos);
    setText(E.remain, T, 'remain', '−' + fmtT(rem, true));
    setText(E.elapsed, T, 'elapsed', fmtT(Math.max(0, pos), true) + ' / ' + fmtT(dur, false));
    setCls(E.time, 'sc-warn', rem < 30 && dur > 0);
    setCls(E.time, 'sc-blink', rem < 15 && inf.playing && Math.floor(now / 400) % 2 === 0);
    // key compatibility with the other active deck
    let compat = 0;
    const other = otherKeyFor(d.n), oinf = other !== d.n ? D[other] && D[other].lastInfo : null;
    if (keyInfo.key && oinf && oinf.loaded && U()) { const ok = effectiveKey(oinf).key; if (ok) compat = U().keyCompat(keyInfo.key, ok); }
    setCls(E.key, 'sc-compat', compat >= 2);
    setCls(E.key, 'sc-energy', compat === 1);
    // phrase counter
    if (g.bpm > 0) {
      const beat = ((pos - g.firstBeat) * g.bpm) / 60;
      const k = Math.floor(beat + 1e-6), bar = Math.floor(k / 4), inBar = k - bar * 4;
      const inPhrase = ((bar % PHRASE_BARS) + PHRASE_BARS) % PHRASE_BARS, left = PHRASE_BARS - inPhrase;
      setText(E.bar, T, 'bar', (bar + 1) + '.' + (inBar + 1));
      setText(E.toPhrase, T, 'toPhrase', left + (left === 1 ? ' bar' : ' bars') + ' to phrase');
      const sigP = inPhrase + ':' + inBar;
      if (d.phraseBar !== sigP) {
        d.phraseBar = sigP;
        E.segs.forEach((s, i) => { setCls(s, 'on', i < inPhrase); setCls(s, 'cur', i === inPhrase); });
        E.lamps.forEach((l, i) => setCls(l, 'on', i === inBar));
      }
      setCls(d.panel, 'sc-hasgrid', true);
    } else {
      setText(E.bar, T, 'bar', '--.-'); setText(E.toPhrase, T, 'toPhrase', 'no beat grid');
      if (d.phraseBar !== null) { d.phraseBar = null; E.segs.forEach((s) => { setCls(s, 'on', false); setCls(s, 'cur', false); }); E.lamps.forEach((l) => setCls(l, 'on', false)); }
      setCls(d.panel, 'sc-hasgrid', false);
    }
    // aria position (once per second)
    const sec = Math.floor(pos);
    if (sec !== d.aria) {
      d.aria = sec;
      d.ovCanvas.setAttribute('aria-valuemax', String(Math.round(dur)));
      d.ovCanvas.setAttribute('aria-valuenow', String(sec));
      d.ovCanvas.setAttribute('aria-valuetext', fmtT(pos, false) + ' of ' + fmtT(dur, false));
    }
  }

  function updateBadges(d, inf) {
    const n = d.n, E = d.el;
    const sync = ctl('d' + n + '.sync_enabled') || (inf && inf.synced);
    const master = ctl('d' + n + '.master') || (inf && inf.master);
    const keylock = ctlHas('d' + n + '.keylock') ? ctl('d' + n + '.keylock') : inf && inf.keylock;
    const slip = ctl('d' + n + '.slip'), slipAct = ctl('d' + n + '.slip_active') || (inf && inf.slip && inf.slip.active);
    const q = ctl('g.quantize');
    const loop = ctl('d' + n + '.loop_enabled') || (inf && inf.loop && inf.loop.enabled);
    const lb = inf && inf.loop && inf.loop.enabled && inf.loop.beats ? inf.loop.beats : ctl('d' + n + '.loop_beats');
    const sig = [sync, master, keylock, slip, slipAct, q, loop, lb].map((x) => +x || 0).join(',');
    if (sig === d.sig.badges) return;
    d.sig.badges = sig;
    setCls(E.sync, 'on', sync); setCls(E.master, 'on', master); setCls(E.keylock, 'on', keylock);
    setCls(E.slip, 'on', slip); setCls(E.slip, 'act', slipAct); setCls(E.q, 'on', q); setCls(E.loop, 'on', loop);
    E.loop.textContent = loop ? 'LOOP ' + fmtBeats(lb) : 'LOOP';
  }
  function fmtBeats(b) {
    if (!(b > 0)) return '';
    if (b >= 1) return String(Math.round(b));
    return '1/' + Math.round(1 / b);
  }

  /* ---------------- beat match meter ---------------- */
  function drawMatch() {
    const c = M.canvas, ctx = M.ctx, W = c.width, H = c.height;
    if (W < 4 || H < 4) return;
    const a = D[layerL] && D[layerL].lastInfo, b = D[layerR] && D[layerR].lastInfo;
    let off = null, dbpm = null, playing = false;
    if (a && b && a.loaded && b.loaded) {
      const ga = gridOf(a), gb = gridOf(b);
      if (ga.bpm > 0 && gb.bpm > 0) {
        let f = 1, best = Infinity;
        for (const k of [0.5, 1, 2]) { const e = Math.abs((ga.eff * k) / gb.eff - 1); if (e < best) { best = e; f = k; } }
        const pa = ((D[layerL].lastPos - ga.firstBeat) * ga.bpm) / 60, pb = ((D[layerR].lastPos - gb.firstBeat) * gb.bpm) / 60;
        let o = pa * f - pb;
        o -= Math.round(o);
        off = o; dbpm = ga.eff * f - gb.eff;
        playing = !!(a.playing && b.playing);
      }
    }
    const sig = off == null ? 'none|' + W + 'x' + H : [Math.round(off * 400), dbpm.toFixed(2), playing, W, H].join('|');
    if (sig === M.sig) return;
    M.sig = sig;
    ctx.clearRect(0, 0, W, H);
    // 33 LED segments: ±½ beat, 1/32 beat each; taller marks every ¼ beat
    const segs = 33, gap = Math.max(1, Math.round(dpr)), sw = (W - gap * (segs - 1)) / segs, mid = (segs - 1) / 2;
    const col = off == null ? null : matchColor(Math.abs(off));
    const litTo = off == null ? null : Math.round(off * 2 * mid);
    for (let i = 0; i < segs; i++) {
      const x = i * (sw + gap), rel = i - mid, quarter = rel % 8 === 0;
      let fill = quarter ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.085)';
      if (rel === 0) fill = 'rgba(255,255,255,0.42)';
      const lit = litTo != null && ((litTo >= 0 && rel >= 0 && rel <= litTo) || (litTo < 0 && rel <= 0 && rel >= litTo));
      if (lit) fill = col;
      ctx.globalAlpha = lit && !playing ? 0.55 : 1;
      ctx.fillStyle = fill;
      const hh = rel === 0 ? H : Math.round(H * (quarter ? 0.86 : 0.58));
      ctx.fillRect(Math.round(x), Math.round((H - hh) / 2), Math.max(1, Math.round(sw)), hh);
    }
    ctx.globalAlpha = 1;
    if (off == null) {
      setText(M.off, M, '_off', '—'); M.off.style.color = '';
      setText(M.state, M, '_state', 'Load two tracks');
      setText(M.dbpm, M, '_dbpm', '');
      return;
    }
    setText(M.off, M, '_off', (off >= 0 ? '+' : '−') + Math.abs(off).toFixed(2));
    M.off.style.color = col;
    const locked = Math.abs(off) < 0.02 && Math.abs(dbpm) < 0.05;
    setText(M.state, M, '_state', locked ? (playing ? 'IN SYNC' : 'ALIGNED') : off > 0 ? 'beat · ' + layerL + ' ahead' : 'beat · ' + layerR + ' ahead');
    setCls(M.state, 'sc-lock', locked && playing);
    setText(M.dbpm, M, '_dbpm', 'ΔBPM ' + (dbpm >= 0 ? '+' : '−') + Math.abs(dbpm).toFixed(2));
    setCls(M.dbpm, 'sc-ok', Math.abs(dbpm) < 0.05);
  }
  /** red (≥ 0.25 beat) → amber → green (aligned) */
  function matchColor(a) {
    const t = Math.max(0, Math.min(1, (a - 0.015) / 0.235));
    const hue = 130 * (1 - t);
    return 'hsl(' + hue.toFixed(0) + ', 82%, ' + (50 + 6 * (1 - t)).toFixed(0) + '%)';
  }

  /* ====================================================================== *
   * Frame loop
   * ====================================================================== */
  const frameBudget = { until: 0 };
  function frame(now) {
    raf = 0;
    if (!visible || !inited) return;
    updateDpr();
    frameBudget.until = performance.now() + TILE_BUDGET_MS;
    const vis = visibleDecks();
    for (const n of DECK_ORDER) D[n].lastInfo = null;
    // gather first (key compatibility and the phase meter need the other deck's info)
    for (const n of vis) {
      const d = D[n], inf = engineInfo(n);
      d.lastInfo = inf;
      d.lastPos = inf && inf.loaded ? enginePos(n, inf) : 0;
      if (inf && inf.loaded && inf.track && d.trackId !== inf.track.id) onLoaded(n, inf.track);   // loaded before init / missed event
      if (inf && !inf.loaded && d.trackId) onUnloaded(n);
    }
    for (const n of vis) {
      const d = D[n], inf = d.lastInfo, pos = d.lastPos;
      updateText(d, inf, pos, now, effectiveKey(inf));
      updateBadges(d, inf);
      drawWave(d, inf, pos, now);
      drawOverview(d, inf, pos);
    }
    drawMatch();
    // Keep polling while visible: positions also move without events (jog search, needle, sync nudges).
    // Every draw is skipped unless its signature changed, so an idle frame costs a few property reads.
    schedule();
  }
  function schedule() { if (!raf && visible && inited) raf = requestAnimationFrame(frame); }
  function kick() { schedule(); }

  /* ====================================================================== *
   * Init
   * ====================================================================== */
  function init(el) {
    if (inited) return;
    el = el || document.getElementById('screen');
    if (!el || !DJ.util) return;
    dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    readColors();
    const narrow = (window.innerWidth || 1024) < 640;
    zoom = +(DJ.util.store.get('screen.zoom', narrow ? 6 : 8)) || 8;
    build(el);
    inited = true;
    setZoom(zoom);
    readLayout();

    // controls that change the layout / badges
    if (DJ.ctl && DJ.ctl.on) {
      for (const k of ['g.view4', 'L.deck', 'R.deck']) if (ctlHas(k)) DJ.ctl.on(k, readLayout);
      const badgeKeys = ['g.quantize'];
      for (const n of DECK_ORDER) for (const s of ['sync_enabled', 'master', 'keylock', 'slip', 'slip_active', 'loop_enabled', 'loop_beats', 'playing', 'loaded', 'tempo_range', 'rate', 'bpm']) badgeKeys.push('d' + n + '.' + s);
      for (const k of badgeKeys) if (ctlHas(k)) DJ.ctl.on(k, kick);
    }
    if (DJ.bus) {
      DJ.bus.on('deck:loaded', (e) => { if (e && D[e.deck]) onLoaded(e.deck, e.track); });
      DJ.bus.on('deck:unloaded', (e) => { if (e && D[e.deck]) onUnloaded(e.deck); });
      for (const ev of ['deck:cues', 'deck:grid', 'deck:pads', 'deck:tempo', 'audio:unlocked']) DJ.bus.on(ev, kick);
      DJ.bus.on('library:changed', () => {
        for (const n of DECK_ORDER) {
          const d = D[n];
          d.txt = {};
          if (d.trackId && (d.wfState === 'missing' || d.wfState === 'none')) { d.wfState = 'loading'; fetchWaveform(d, d.track, ++d.wfToken); }
        }
        kick();
      });
      DJ.bus.on('analysis:progress', (e) => {
        if (!e) return;
        for (const n of DECK_ORDER) if (D[n].trackId === e.id) { D[n].analyzing = e.p; if (e.p >= 1) { D[n].analyzing = -1; D[n].txt = {}; } }
        kick();
      });
      DJ.bus.on('view', (e) => { visible = !e || e.name === 'booth'; if (visible) kick(); });
    }
    document.addEventListener('visibilitychange', () => { if (!document.hidden) kick(); });
    window.addEventListener('resize', kick);
    if (DJ.view && DJ.view !== 'booth') visible = false;
    // pick up decks that were loaded before the screen existed
    for (const n of DECK_ORDER) { const inf = engineInfo(n); if (inf && inf.loaded && inf.track) onLoaded(n, inf.track); }
    kick();
  }

  DJ.screen = {
    init,
    setZoom,
    zoomIn: () => stepZoom(-1),
    zoomOut: () => stepZoom(1),
    get zoom() { return zoom; },
    seek,
    /** force a full redraw (e.g. after changing CSS colours) */
    redraw() { if (!inited) return; readColors(); for (const n of DECK_ORDER) { clearTiles(D[n]); D[n].ovKey = ''; D[n].sig = { wave: '', ov: '', badges: '' }; D[n].txt = {}; } M.sig = ''; kick(); },
    /** diagnostics for tests */
    _debug: { D, M, get dpr() { return dpr; } },
  };
})();
