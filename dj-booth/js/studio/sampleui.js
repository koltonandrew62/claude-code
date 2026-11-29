// Studio SAMPLE instrument panel: sources (upload / drop, library track, last bounce,
// grab bars from a DJ deck), waveform with trim handles and numbered chop slices,
// PITCHED / CHOP settings and ADSR. The sample reference is saved in the project;
// uploaded audio is kept in IndexedDB so it survives a reload.

import { h, clamp, fitCanvas, fileId, audioBufferToWav } from '../core/util.js';
import { toast } from '../core/bus.js';
import { knob, button, segmented } from '../core/controls.js';
import { noteName } from '../core/midi.js';
import { CHOP_BASE, storeSample, loadSample } from './sampleinst.js';

/** Copy [t0, t0+dur] seconds of a buffer into a new AudioBuffer. */
function sliceBuffer(buf, t0, dur) {
  const sr = buf.sampleRate, a = clamp(Math.round(t0 * sr), 0, buf.length - 1), n = clamp(Math.round(dur * sr), 1, buf.length - a);
  const out = new AudioBuffer({ length: n, sampleRate: sr, numberOfChannels: buf.numberOfChannels });
  for (let c = 0; c < buf.numberOfChannels; c++) out.copyToChannel(buf.getChannelData(c).subarray(a, a + n), c);
  return out;
}

/**
 * env: {ctx, engine, library, graph, get: () => project, changed(), dialog(title, body, okLabel, onOk)}
 * Returns {el, render(), restore(), loadFile(file), useBuffer(buffer, patch)}.
 */
export function mountSamplePanel(env) {
  const { ctx, engine, library, graph } = env;
  const S = () => env.get().sample;
  let peaks = null, drag = null;

  // ---------- sources
  const fileIn = h('input', { type: 'file', accept: 'audio/*,.wav,.mp3,.m4a,.aac,.flac,.ogg', class: 'sr-only', tabindex: '-1' });
  fileIn.onchange = () => { const f = fileIn.files[0]; fileIn.value = ''; if (f) loadFile(f); };
  const nameEl = h('span', { class: 'st-sample-name' });
  const deckSeg = segmented({ id: 'studio.sample.deck', aria: 'Deck to grab from', options: [0, 1, 2, 3].map(d => ({ value: d, label: String(d + 1), title: `Deck ${d + 1}` })), value: 0 });
  const barsSeg = segmented({ id: 'studio.sample.bars', aria: 'Bars to grab', options: [1, 2, 4, 8].map(b => ({ value: b, label: `${b}`, title: `${b} bar${b > 1 ? 's' : ''}` })), value: 2 });

  // ---------- waveform
  const wave = h('canvas', { class: 'st-wave-canvas', 'aria-label': 'Sample waveform: drag the edges to trim, click a slice to hear it' });
  const waveBox = h('div', { class: 'st-wave' }, wave, nameEl, h('span', { class: 'st-wave-empty' }, 'Upload or drop a sound, pick a library track, or grab bars from a deck'));

  // ---------- settings
  const modeSeg = segmented({ id: 'studio.sample.mode', aria: 'Sample mode', options: [{ value: 'pitched', label: 'Pitched', title: 'Play the sound chromatically across the keys' }, { value: 'chop', label: 'Chop', title: 'Cut it into slices, one per key from C2' }],
    value: S().mode, onChange: v => { S().mode = v; env.changed(); render(); env.onMode?.(v); } });
  const rootVal = h('span', { class: 'st-oct-val num st-root' });
  const setRoot = d => { S().root = clamp(S().root + d, 24, 96); env.changed(); render(); };
  const loopBtn = button({ id: 'studio.sample.loop', label: 'Loop', mode: 'toggle', cls: 'outline', color: 'var(--accent)', onToggle: on => { S().loop = on; env.changed(); } });
  const revBtn = button({ id: 'studio.sample.reverse', label: 'Rev', mode: 'toggle', cls: 'outline', color: 'var(--accent)', title: 'Reverse', onToggle: on => { S().reverse = on; env.changed(); } });
  const slicesSeg = segmented({ id: 'studio.sample.slices', aria: 'Slices', options: [8, 16, 32].map(n => ({ value: n, label: String(n) })), value: S().slices,
    onChange: v => { S().slices = v; env.changed(); render(); } });
  const bySeg = segmented({ id: 'studio.sample.by', aria: 'Slice by', options: [{ value: 'grid', label: 'Grid', title: 'Slice on the beat grid' }, { value: 'transient', label: 'Hits', title: 'Slice at transients (drum hits)' }],
    value: S().sliceBy, onChange: v => { S().sliceBy = v; env.changed(); render(); } });
  const sk = (key, label, min, max, fmt) => knob({ id: `studio.sample.${key}`, label, min, max, value: S()[key], def: S()[key], size: 'sm', color: 'var(--accent)', fmt, onChange: v => { S()[key] = v; env.changed(); } });
  const ms = v => (v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} s`);
  const knobs = { a: sk('a', 'Att', 0.001, 2, ms), d: sk('d', 'Dec', 0.01, 3, ms), s: sk('s', 'Sus', 0, 1, v => `${Math.round(v * 100)}%`), r: sk('r', 'Rel', 0.005, 4, ms), vol: sk('vol', 'Level', 0, 1, v => `${Math.round(v * 100)}%`) };

  const pitchedRow = h('div', { class: 'st-bar st-sample-pitched' }, h('span', { class: 'st-lbl' }, 'Root'),
    button({ label: '−', cls: 'st-mini', title: 'Root key down', onPress: () => setRoot(-1) }).el, rootVal,
    button({ label: '+', cls: 'st-mini', title: 'Root key up', onPress: () => setRoot(1) }).el, loopBtn.el, revBtn.el);
  const chopRow = h('div', { class: 'st-bar st-sample-chop' }, h('span', { class: 'st-lbl' }, 'Slices'), slicesSeg.el, bySeg.el);

  const el = h('div', { class: 'st-sample' },
    h('div', { class: 'st-bar' },
      button({ id: 'studio.sample.upload', label: 'Upload', title: 'Load an audio file (or drop one on the keys panel)', onPress: () => fileIn.click() }).el,
      button({ id: 'studio.sample.library', label: 'Library…', title: 'Use bars of a track from your library', onPress: () => pickFromLibrary() }).el,
      button({ id: 'studio.sample.bounce', label: 'Last beat', title: 'Use your most recent Send to DJ render', onPress: () => useLastBounce() }).el,
      env.sampler ? button({ id: 'studio.sample.pad', label: 'Pad…', title: 'Use a sound from the DJ sampler pads', onPress: () => pickPad() }).el : null, fileIn),
    h('div', { class: 'st-bar' }, h('span', { class: 'st-lbl' }, 'Deck'), deckSeg.el, h('span', { class: 'st-lbl' }, 'Bars'), barsSeg.el,
      button({ id: 'studio.sample.grab', label: 'Grab', title: 'Take bars from the current position of that DJ deck', onPress: () => grabFromDeck(deckSeg.get(), barsSeg.get()) }).el),
    waveBox,
    h('div', { class: 'st-bar' }, modeSeg.el),
    pitchedRow, chopRow,
    h('div', { class: 'st-knobrow' }, ...Object.values(knobs).map(k => k.el)));

  // ---------- loading
  async function decode(blob) { return ctx.decodeAudioData(await blob.arrayBuffer()); }

  function useBuffer(buffer, patch) {
    graph.sampleBuffer = buffer; peaks = null;
    const p = env.get();
    Object.assign(p.sample, { start: 0, end: 1, ...patch });
    p.inst = 'sample';
    env.changed(); env.onInst?.(); render();
  }

  async function loadFile(f) {
    if (!f) return;
    let buffer;
    try { buffer = await decode(f); } catch (e) { toast(`Can't read "${f.name}" as audio`, 'error'); return; }
    if (buffer.duration > 60) { buffer = sliceBuffer(buffer, 0, 60); toast('Long file: using its first 60 seconds', 'info'); }
    const id = 'u' + fileId(f);
    const kept = await storeSample(id, f, f.name);
    if (!kept) toast('Sample storage is unavailable here: re-load this sound after a reload', 'warn');
    useBuffer(buffer, { ref: { kind: 'blob', id }, name: f.name.replace(/\.[^.]+$/, ''), grid: null, sliceBy: 'transient' });
    toast(`Sample "${S().name}" on the keys`, 'ok');
  }

  /** Library track region -> sample. bar is 1-based; bars null = whole track (max 60 s). */
  async function useTrack(trackId, bar, bars, label) {
    if (!library?.prepare) { toast('The library is not available', 'error'); return; }
    let r;
    try { r = await library.prepare(trackId, ctx); } catch (e) { toast(e.message || 'Could not load that track', 'error'); return; }
    const { buffer, analysis, track } = r, bpm = analysis?.bpm || 120, off = analysis?.beatOffset || 0;
    let start = 0, dur = Math.min(60, buffer.duration);
    if (bars) {
      const barDur = 240 / bpm;
      start = clamp(off + (bar - 1) * barDur, 0, Math.max(0, buffer.duration - barDur));
      dur = Math.min(bars * barDur, buffer.duration - start);
    }
    const ref = { kind: 'track', trackId, start, dur };
    useBuffer(sliceBuffer(buffer, start, dur), { ref, name: label || `${track.title}${bars ? ` · bar ${bar} · ${bars} bar${bars > 1 ? 's' : ''}` : ''}`, grid: { bpm, offset: off - start }, sliceBy: 'grid' });
    toast(`"${track.title}" is on the keys`, 'ok');
  }

  async function grabFromDeck(d, bars) {
    const deck = engine.decks[d], st = deck?.state;
    if (!st?.loaded || !st.trackId) { toast(`Deck ${d + 1} has no track loaded`, 'warn'); return; }
    let r;
    try { r = await library.prepare(st.trackId, ctx); } catch (e) { toast(e.message || 'Could not read the deck track', 'error'); return; }
    const bpm = r.analysis?.bpm || st.baseBpm || 120, off = r.analysis?.beatOffset ?? st.beatOffset ?? 0, beat = 60 / bpm;
    // start on the beat at (or just before) the deck's current position
    const start = clamp(off + Math.floor((st.position - off) / beat + 0.001) * beat, 0, Math.max(0, r.buffer.duration - beat));
    const dur = Math.min(bars * 4 * beat, r.buffer.duration - start);
    useBuffer(sliceBuffer(r.buffer, start, dur), { ref: { kind: 'track', trackId: st.trackId, start, dur }, name: `${st.title || r.track.title} · Deck ${d + 1} · ${bars} bar${bars > 1 ? 's' : ''}`, grid: { bpm, offset: 0 }, sliceBy: 'grid' });
    toast(`Grabbed ${bars} bar${bars > 1 ? 's' : ''} from Deck ${d + 1}`, 'ok');
  }

  function useLastBounce() {
    const last = (library?.tracks?.() || []).filter(t => t.source === 'studio').sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))[0];
    if (!last) { toast('Send a beat to the DJ first, then it can go on the keys', 'info'); return; }
    useTrack(last.id, 1, null, `${last.title} (my beat)`);
  }

  function pickFromLibrary() {
    const all = (library?.tracks?.() || []).slice().sort((a, b) => String(a.title).localeCompare(String(b.title)));
    if (!all.length) { toast('Your library is empty', 'info'); return; }
    const sel = h('select', { class: 'st-select', size: '8', 'aria-label': 'Track' },
      ...all.map(t => h('option', { value: t.id }, `${t.title}${t.artist ? ' — ' + t.artist : ''}${t.bpm ? ` · ${(+t.bpm).toFixed(0)}` : ''}`)));
    sel.value = all[0].id;
    const barIn = h('input', { class: 'st-input', type: 'number', min: '1', max: '400', value: '33', 'aria-label': 'Start bar' });
    const lenSeg = segmented({ aria: 'Bars', options: [1, 2, 4, 8].map(b => ({ value: b, label: `${b} bar${b > 1 ? 's' : ''}` })), value: 4 });
    env.dialog('Use a library track on the keys', [
      h('div', { class: 'st-field' }, h('span', { class: 'st-lbl' }, 'Track'), sel),
      h('div', { class: 'st-field st-field-row' }, h('label', { class: 'st-field' }, h('span', { class: 'st-lbl' }, 'From bar'), barIn), h('div', { class: 'st-field' }, h('span', { class: 'st-lbl' }, 'Length'), lenSeg.el)),
    ], 'Use', () => useTrack(sel.value, Math.max(1, Math.round(+barIn.value || 1)), lenSeg.get()));
  }

  function pickPad() {
    const sm = env.sampler, prev = sm.bank, list = [];
    for (const b of [0, 1]) { try { sm.setBank(b); } catch (e) { continue; } sm.slots.forEach((sl, i) => { if (sl?.buffer) list.push({ b, i, name: sl.name, buffer: sl.buffer }); }); }
    try { sm.setBank(prev); } catch (e) { }
    if (!list.length) { toast('No sampler pads are loaded', 'info'); return; }
    const sel = h('select', { class: 'st-select', size: '8', 'aria-label': 'Pad' }, ...list.map((x, k) => h('option', { value: k }, `${'AB'[x.b]}${x.i + 1} · ${x.name}`)));
    sel.value = '0';
    env.dialog('Use a sampler pad on the keys', [h('div', { class: 'st-field' }, h('span', { class: 'st-lbl' }, 'Pad'), sel)], 'Use', async () => {
      const x = list[+sel.value]; if (!x) return;
      const id = `pad-${x.b}-${x.i}-${Date.now().toString(36)}`;
      const kept = await storeSample(id, audioBufferToWav(x.buffer), x.name);
      if (!kept) toast('Sample storage is unavailable here: re-load this sound after a reload', 'warn');
      useBuffer(x.buffer, { ref: { kind: 'blob', id }, name: `Pad ${'AB'[x.b]}${x.i + 1} · ${x.name}`, grid: null, sliceBy: 'transient' });
    });
  }

  /** Reload the project's sample after startup / project load. */
  async function restore() {
    const ref = S().ref;
    graph.sampleBuffer = null; peaks = null;
    if (!ref) { render(); return; }
    try {
      if (ref.kind === 'blob') {
        const blob = await loadSample(ref.id);
        if (!blob) throw new Error('not stored');
        let b = await decode(blob);
        if (b.duration > 60) b = sliceBuffer(b, 0, 60);
        graph.sampleBuffer = b;
      } else {
        const r = await library.prepare(ref.trackId, ctx);
        graph.sampleBuffer = ref.dur ? sliceBuffer(r.buffer, ref.start, ref.dur) : (r.buffer.duration > 60 ? sliceBuffer(r.buffer, 0, 60) : r.buffer);
      }
      env.changed();
    } catch (e) {
      toast(`Sample "${S().name || 'sample'}" needs to be loaded again`, 'warn');
    }
    render();
  }

  // ---------- waveform drawing + interaction
  function computePeaks(b, n) {
    const d = b.getChannelData(0), out = new Float32Array(n * 2), per = b.length / n;
    for (let i = 0; i < n; i++) {
      let lo = 1, hi = -1;
      const a = Math.floor(i * per), e = Math.min(b.length, Math.floor((i + 1) * per));
      for (let j = a; j < e; j += 4) { const v = d[j]; if (v < lo) lo = v; if (v > hi) hi = v; }
      out[i * 2] = lo; out[i * 2 + 1] = hi;
    }
    return out;
  }
  function render() {
    const s = S(), b = graph.sampleBuffer;
    nameEl.textContent = b ? `${s.name || 'Sample'} · ${b.duration.toFixed(2)} s` : (s.ref ? `${s.name || 'Sample'} (not loaded)` : 'No sample loaded');
    nameEl.title = nameEl.textContent;
    modeSeg.set(s.mode, true); slicesSeg.set(s.slices, true); bySeg.set(s.sliceBy, true);
    loopBtn.setOn(s.loop); revBtn.setOn(s.reverse);
    rootVal.textContent = noteName(s.root);
    for (const k in knobs) knobs[k].set(s[k], true);
    pitchedRow.hidden = s.mode !== 'pitched'; chopRow.hidden = s.mode !== 'chop';
    waveBox.classList.toggle('is-empty', !b);
    fitCanvas(wave);
    const g = wave.getContext('2d'), W = wave.width, H = wave.height, dpr = window.devicePixelRatio || 1;
    g.clearRect(0, 0, W, H);
    if (!b || W < 4) return;
    if (!peaks || peaks.length !== W * 2) peaks = computePeaks(b, W);
    const x0 = s.start * W, x1 = s.end * W;
    g.fillStyle = '#7e8491';
    for (let x = 0; x < W; x++) {
      const lo = peaks[x * 2], hi = peaks[x * 2 + 1];
      g.globalAlpha = x >= x0 && x <= x1 ? 1 : 0.3;
      g.fillRect(x, (1 - hi) * H / 2, 1, Math.max(1, (hi - lo) * H / 2));
    }
    g.globalAlpha = 1;
    if (s.mode === 'chop') {
      const D = b.duration;
      graph.sampler.slices.forEach((sl, i) => {
        const a = sl.start / D * W, e = sl.end / D * W;
        g.fillStyle = i % 2 ? 'rgba(255,159,46,.10)' : 'rgba(255,159,46,.20)';
        g.fillRect(a, 0, e - a, H);
        g.fillStyle = '#ff9f2e'; g.fillRect(a, 0, dpr, H);
        g.font = `${9 * dpr}px "JetBrains Mono", monospace`; g.fillText(String(i + 1), a + 2 * dpr, 10 * dpr);
      });
    }
    g.fillStyle = '#eef0f4';
    g.fillRect(x0, 0, 2 * dpr, H); g.fillRect(x1 - 2 * dpr, 0, 2 * dpr, H);
  }
  const fracAt = e => { const r = wave.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1); };
  wave.addEventListener('pointerdown', e => {
    const b = graph.sampleBuffer; if (!b) return;
    e.preventDefault();
    const f = fracAt(e), s = S(), px = 6 / wave.getBoundingClientRect().width;
    if (Math.abs(f - s.start) < px * 1.5) drag = 'start';
    else if (Math.abs(f - s.end) < px * 1.5) drag = 'end';
    if (drag) { wave.setPointerCapture(e.pointerId); return; }
    if (s.mode === 'chop') {
      const t = f * b.duration, i = graph.sampler.slices.findIndex(sl => t >= sl.start && t < sl.end);
      if (i >= 0) graph.sampler.playNote(CHOP_BASE + i, 0.9, ctx.currentTime + 0.005, 1);
    } else graph.sampler.playNote(s.root, 0.9, ctx.currentTime + 0.005, 0.8);
  });
  wave.addEventListener('pointermove', e => {
    if (!drag) { const s = S(), f = fracAt(e), px = 6 / (wave.getBoundingClientRect().width || 1); wave.style.cursor = graph.sampleBuffer && (Math.abs(f - s.start) < px * 1.5 || Math.abs(f - s.end) < px * 1.5) ? 'ew-resize' : 'pointer'; return; }
    const s = S(), f = fracAt(e);
    if (drag === 'start') s.start = Math.min(f, s.end - 0.01); else s.end = Math.max(f, s.start + 0.01);
    graph.sampler.set(graph.sampleBuffer, s); render();
  });
  const endDrag = () => { if (drag) { drag = null; env.changed(); render(); } };
  wave.addEventListener('pointerup', endDrag); wave.addEventListener('pointercancel', endDrag);
  new ResizeObserver(() => { peaks = null; render(); }).observe(waveBox);

  return { el, render, restore, loadFile, useBuffer, useTrack, grabFromDeck };
}
