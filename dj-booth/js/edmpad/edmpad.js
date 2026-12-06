// EDM pad: Launchpad-style 8×6 performance grid in the PADS view (#app[data-view="pads"]).
// mountEdmPad(rootEl, engine, {library, sampler}) -> {show(), hide(), destroy()}
//
// Input: mouse / multi-touch, computer keyboard (rows 1-8, Q-I, A-K, Z-, play the top 4 rows; only while
// the PADS view is shown and focus is not in a text field), MIDI notes (Launchpad drum layout: note 36 =
// bottom-left pad, +1 per column, +8 per row upwards, so 36..83 cover the grid). Every control is in the
// registry: pads.r{row}c{col} (1-based), pads.stopall, pads.col{c}.vol, pads.col{c}.mute, pads.master,
// pads.fx.filter, pads.fx.reverb, pads.fx.build, pads.fx.drop, pads.quantize, pads.rec.

import { knob, button, segmented, registry } from '../core/controls.js';
import { bus, toast } from '../core/bus.js';
import { settings } from '../core/store.js';
import { onFrame } from '../core/util.js';
import { COLS, ROWS, loadIndex, decodePack, keyName, shiftCamelot } from './packs.js';
import { createPadEngine, encodeWav } from './padengine.js';

const KEY_ROWS = [
  ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8'],
  ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI'],
  ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK'],
  ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma'],
];
const KEY_LABEL = c => (c.startsWith('Digit') ? c.slice(5) : c === 'Comma' ? ',' : c.slice(3));
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

export function mountEdmPad(rootEl, engine, { library, sampler } = {}) {
  void sampler;
  const pe = createPadEngine(engine);
  const indexUrl = new URL(window.__edmIndexUrl || '../../audio/edm/index.json', import.meta.url);
  let packs = [], base = indexUrl, pack = null, loadSeq = 0, visible = false;
  let bufs = new Map(), lastTake = null;
  const app = document.getElementById('app');

  // ---------------------------------------------------------------- DOM
  const root = el('div', 'edm');
  root.setAttribute('aria-label', 'EDM pad');
  const top = el('div', 'edm-top');
  const packSel = el('select', 'edm-pack'); packSel.setAttribute('aria-label', 'Sample pack');
  const packInfo = el('div', 'edm-packinfo');
  const status = el('div', 'edm-status');
  const tempo = el('div', 'edm-tempo');
  const bpmVal = el('span', 'edm-bpm', '—'), bpmSrc = el('span', 'edm-bpmsrc', '');
  const beatDots = el('span', 'edm-beats'); const dots = [0, 1, 2, 3].map(() => beatDots.appendChild(el('i')));
  const bpmDown = button({ label: '−', title: 'Tempo −1 BPM', cls: 'edm-sm', onPress: () => pe.setManualBpm(pe.manualBpm - 1) });
  const bpmUp = button({ label: '+', title: 'Tempo +1 BPM', cls: 'edm-sm', onPress: () => pe.setManualBpm(pe.manualBpm + 1) });
  let taps = [];
  const tapBtn = button({ label: 'TAP', title: 'Tap the tempo', cls: 'edm-sm', onPress: () => {
    const t = performance.now(); taps = taps.filter(x => t - x < 2500); taps.push(t);
    if (taps.length >= 3) { const d = (taps[taps.length - 1] - taps[0]) / (taps.length - 1); pe.setManualBpm(60000 / d); }
  } });
  const followBtn = button({ id: 'pads.follow', label: 'FOLLOW DJ', title: 'Follow the DJ master tempo and downbeats while a deck plays', mode: 'toggle', on: true, cls: 'edm-sm', onToggle: on => { pe.follow = on; } });
  tempo.append(bpmVal, bpmSrc, beatDots, bpmDown.el, tapBtn.el, bpmUp.el, followBtn.el);
  const quant = segmented({ id: 'pads.quantize', aria: 'Launch quantize', label: 'Quantize', value: 'bar', cls: 'edm-seg',
    options: [{ value: 'bar', label: 'BAR', title: 'Launch on the next bar' }, { value: 'beat', label: 'BEAT', title: 'Launch on the next beat' }, { value: 'off', label: 'OFF', title: 'Launch immediately' }],
    onChange: v => { pe.quantize = v; } });
  const stopAll = button({ id: 'pads.stopall', label: 'STOP ALL', title: 'Stop every pad (on the next beat)', cls: 'edm-stop', onPress: () => pe.stopAll() });
  const masterK = knob({ id: 'pads.master', label: 'MASTER', min: 0, max: 1, value: 0.8, def: 0.8, size: 'md', fmt: v => `${Math.round(v * 100)}%`, onChange: v => pe.setMaster(v) });
  const qWrap = el('div', 'edm-group'); qWrap.append(el('span', 'edm-lbl', 'QUANTIZE'), quant.el);
  const keyBox = el('div', 'edm-group edm-keybox');
  const keyVal = el('span', 'edm-keyval', '');
  const keyDown = button({ id: 'pads.key.down', label: '♭', title: 'Transpose down a semitone', cls: 'edm-sm', onPress: () => pe.setTranspose(pe.transpose - 1) });
  const keyUp = button({ id: 'pads.key.up', label: '♯', title: 'Transpose up a semitone', cls: 'edm-sm', onPress: () => pe.setTranspose(pe.transpose + 1) });
  keyBox.append(el('span', 'edm-lbl', 'KEY'), keyDown.el, keyVal, keyUp.el);
  const showKey = () => { const s = pe.transpose, k = pack?.key ? shiftCamelot(pack.key, s) : ''; keyVal.textContent = `${k || '—'}${s ? ` (${s > 0 ? '+' : ''}${s})` : ''}`; keyVal.title = k ? keyName(k) : ''; };
  pe.onChange(showKey);
  top.append(packSel, packInfo, tempo, keyBox, qWrap, stopAll.el, masterK.el);

  // FX + record strip
  const fx = el('div', 'edm-fx');
  const filterK = knob({ id: 'pads.fx.filter', label: 'FILTER', min: -1, max: 1, value: 0, size: 'md', color: '#29c5d6',
    fmt: v => (Math.abs(v) < 0.01 ? 'Off' : v < 0 ? `Low-pass ${Math.round(-v * 100)}%` : `High-pass ${Math.round(v * 100)}%`), onChange: v => pe.setFilter(v) });
  const reverbK = knob({ id: 'pads.fx.reverb', label: 'REVERB', min: 0, max: 1, value: 0, size: 'md', color: '#9b6bff', fmt: v => `${Math.round(v * 100)}%`, onChange: v => pe.setReverb(v) });
  const buildB = button({ id: 'pads.fx.build', label: 'BUILD', title: 'Hold: riser, filter and echo build-up', mode: 'momentary', cls: 'edm-build', color: '#ff9f2e', onPress: () => pe.build(true), onRelease: () => pe.build(false) });
  const buildLen = segmented({ aria: 'Build length', value: 4, cls: 'edm-seg', options: [{ value: 4, label: '4 BARS' }, { value: 8, label: '8 BARS' }], onChange: v => { pe.buildBars = v; } });
  const dropB = button({ id: 'pads.fx.drop', label: 'DROP', title: 'One beat of silence, then everything hits on the downbeat', cls: 'edm-drop', color: '#ff4d6d', onPress: () => pe.drop() });
  const recBars = segmented({ aria: 'Record length', value: 8, cls: 'edm-seg', options: [4, 8, 16, 32].map(b => ({ value: b, label: String(b) })) });
  const recB = button({ id: 'pads.rec', label: '● REC', title: 'Record the pads for the chosen number of bars (starts on the next bar)', cls: 'edm-rec', onPress: () => startRec() });
  const sendB = button({ label: 'SEND TO DJ', title: 'Add the recording to your library', cls: 'edm-send', onPress: () => sendToDj() });
  sendB.el.disabled = true;
  const recInfo = el('span', 'edm-recinfo', '');
  const g1 = el('div', 'edm-group'); g1.append(filterK.el, reverbK.el);
  const g2 = el('div', 'edm-group'); g2.append(buildB.el, buildLen.el, dropB.el);
  const g3 = el('div', 'edm-group edm-recgrp'); g3.append(el('span', 'edm-lbl', 'BARS'), recBars.el, recB.el, sendB.el, recInfo);
  fx.append(g1, g2, g3);

  // grid
  const grid = el('div', 'edm-grid');
  grid.setAttribute('role', 'grid');
  const heads = [], colVol = [], colMute = [];
  for (let c = 0; c < COLS; c++) {
    const h = el('div', 'edm-head'); const name = el('span', 'edm-colname', `Col ${c + 1}`);
    const vk = knob({ id: `pads.col${c + 1}.vol`, label: '', aria: `Column ${c + 1} volume`, min: 0, max: 1, value: 0.85, def: 0.85, size: 'sm', fmt: v => `${Math.round(v * 100)}%`, onChange: v => pe.setColVolume(c, v) });
    const mb = button({ id: `pads.col${c + 1}.mute`, label: 'M', title: `Mute column ${c + 1}`, mode: 'toggle', cls: 'edm-mute', onToggle: on => pe.setColMute(c, on) });
    h.append(name, vk.el, mb.el); grid.append(h);
    heads.push({ h, name }); colVol.push(vk); colMute.push(mb);
  }
  const pads = [];
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    const i = r * COLS + c;
    const b = button({ id: `pads.r${r + 1}c${c + 1}`, label: '', aria: `Pad row ${r + 1} column ${c + 1}`, cls: 'edm-pad', onPress: () => hit(i) });
    const lbl = el('span', 'edm-padname'); const k = el('span', 'edm-padkey', r < KEY_ROWS.length ? KEY_LABEL(KEY_ROWS[r][c]) : '');
    const ring = el('span', 'edm-ring');
    b.el.append(ring, lbl, k);
    grid.append(b.el); pads.push({ b, lbl, state: '' });
  }
  root.append(top, fx, grid, status);
  rootEl.append(root);

  function hit(i) {
    if (!pack) return;
    const cell = pack.cells[i];
    if (!cell) return;
    if (!bufs.get(i)) { status.textContent = `${cell.name} is still loading…`; return; }
    pe.trigger(i);
    pads[i].b.el.classList.remove('is-hit'); void pads[i].b.el.offsetWidth; pads[i].b.el.classList.add('is-hit');
  }

  // ---------------------------------------------------------------- packs
  function fillPads() {
    pads.forEach(({ b, lbl }, i) => {
      const cell = pack?.cells[i], col = pack?.cols[i % COLS];
      b.el.style.setProperty('--pc', col?.color || '#555');
      b.el.classList.toggle('is-empty', !cell);
      b.el.classList.toggle('is-shot', cell?.type === 'oneshot');
      b.el.classList.add('is-loading');
      lbl.textContent = cell ? cell.name : '';
      b.el.title = cell ? `${cell.name} · ${cell.type === 'loop' ? `${cell.bars || '?'}-bar loop` : 'one-shot'}` : '';
    });
    heads.forEach(({ h, name }, c) => { const col = pack?.cols[c]; name.textContent = col?.name || ''; h.style.setProperty('--pc', col?.color || '#555'); });
    packInfo.textContent = '';
    if (pack) {
      packInfo.append(el('b', null, pack.genre || 'EDM'), el('span', null, ` ${pack.bpm} BPM`), el('span', 'edm-key', pack.key ? ` · ${pack.key} (${keyName(pack.key)})` : ''));
    }
  }
  async function selectPack(id) {
    const p = packs.find(x => x.id === id) || packs[0];
    if (!p) return;
    const seq = ++loadSeq;
    pack = p; bufs = new Map(); packSel.value = p.id;
    try { settings.set('edmPack', p.id); } catch { /* storage may throw */ }
    pe.setPack(p, bufs); fillPads();
    let n = 0; const total = p.cells.filter(Boolean).length;
    status.textContent = `Loading ${p.name}…`;
    const failed = await decodePack(p, base, engine.ctx, (cell, buf) => {
      if (seq !== loadSeq) return;
      n++;
      if (buf) bufs.set(cell.index, buf);
      pads[cell.index].b.el.classList.remove('is-loading');
      pads[cell.index].b.el.classList.toggle('is-broken', !buf);
      status.textContent = n < total ? `Loading ${p.name}… ${n}/${total}` : '';
      pe.cellLoaded();
    }, () => seq === loadSeq);
    if (seq === loadSeq && failed) status.textContent = `${failed} sound${failed > 1 ? 's' : ''} could not be loaded.`;
  }
  packSel.addEventListener('change', () => selectPack(packSel.value));
  (async () => {
    const r = await loadIndex(indexUrl);
    packs = r.packs; base = r.base;
    packSel.textContent = '';
    for (const p of packs) { const o = el('option', null, `${p.name}${p.genre ? ' · ' + p.genre : ''}`); o.value = p.id; packSel.append(o); }
    if (!packs.length) { status.textContent = 'No sample packs found (audio/edm/index.json).'; return; }
    selectPack(settings.get('edmPack'));
  })();

  // ---------------------------------------------------------------- record + send
  function startRec() {
    if (pe.recording) { pe.recording.cancel(); recInfo.textContent = 'Recording cancelled'; return; }
    const bars = recBars.get();
    pe.record(bars, take => {
      lastTake = take; sendB.el.disabled = false;
      recInfo.textContent = `Recorded ${bars} bars · ${(take.length / take.sampleRate).toFixed(2)} s`;
    });
  }
  async function sendToDj() {
    if (!lastTake || !library?.addBlob) return;
    sendB.el.disabled = true;
    try {
      const wav = encodeWav(lastTake);
      const t = await library.addBlob(wav, { title: `Pad jam ${pack?.name || ''} ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`.replace(/\s+/g, ' '),
        artist: 'Me', genre: 'EDM Pad', source: 'studio', bpm: lastTake.bpm, key: pack?.key || undefined, duration: lastTake.length / lastTake.sampleRate });
      toast('Pad recording added to your library', 'ok');
      recInfo.textContent = 'Sent to the library';
      bus.emit('edmpad:sent', { trackId: t?.id });
      lastTake = null;
    } catch (e) {
      toast(`Could not add the recording: ${e?.message || e}`, 'error'); sendB.el.disabled = false;
    }
  }

  // ---------------------------------------------------------------- keyboard + MIDI
  const isText = t => t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
  const held = new Set();
  function onKey(e) {
    if (!visible || e.ctrlKey || e.metaKey || e.altKey || isText(e.target)) return;
    for (let r = 0; r < KEY_ROWS.length; r++) {
      const c = KEY_ROWS[r].indexOf(e.code);
      if (c < 0) continue;
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.type === 'keydown' && !e.repeat && !held.has(e.code)) { held.add(e.code); hit(r * COLS + c); pads[r * COLS + c].b.el.classList.add('is-down'); }
      if (e.type === 'keyup') { held.delete(e.code); pads[r * COLS + c].b.el.classList.remove('is-down'); }
      return;
    }
    if (e.code === 'Space' && e.type === 'keydown' && e.shiftKey) { e.preventDefault(); e.stopImmediatePropagation(); pe.stopAll(); }
  }
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', onKey, true);
  const offMidi = bus.on('midi:message', m => {
    if (!visible || m.type !== 'noteon' || m.number < 36 || m.number > 83) return;
    const k = m.number - 36, r = ROWS - 1 - Math.floor(k / COLS), c = k % COLS;
    hit(r * COLS + c);
  });

  // ---------------------------------------------------------------- render loop
  const offFrame = onFrame(() => {
    if (!visible) return;
    const ctxT = engine.ctx.currentTime;
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      const st = pe.isQueued(i) ? (pe.isPlaying(i) ? 'stopping' : 'queued') : pe.isPlaying(i) ? 'playing' : pe.isShot(i) ? 'shot' : '';
      if (st !== p.state) { p.state = st; p.b.el.dataset.state = st; }
      if (st === 'playing' || st === 'stopping') { const v = pe.progress(i).toFixed(3); if (p._p !== v) { p._p = v; p.b.el.style.setProperty('--p', v); } }
    }
    const bpm = pe.bpm.toFixed(2);
    if (bpmVal.textContent !== bpm) bpmVal.textContent = bpm;
    const src = pe.locked ? `DECK ${pe.lockedDeck + 1}` : 'PADS';
    if (bpmSrc.textContent !== src) { bpmSrc.textContent = src; bpmSrc.classList.toggle('is-locked', pe.locked); }
    const b = pe.beat(); dots.forEach((d, k) => d.classList.toggle('is-on', pe.anchor !== null && k === b.beat && b.phase < 0.5));
    root.classList.toggle('is-building', pe.building);
    const r = pe.recording;
    if (r) { const left = r.start - ctxT; recInfo.textContent = left > 0 ? `Recording starts in ${left.toFixed(1)} s` : `Recording… ${Math.min(r.bars, Math.floor((ctxT - r.start) / (240 / pe.bpm)) + 1)}/${r.bars} bars`; }
    recB.el.classList.toggle('is-on', !!r);
    void ctxT;
  });

  // ---------------------------------------------------------------- view
  const isShown = () => app ? app.dataset.view === 'pads' : !rootEl.hidden;
  const sync = () => { visible = isShown() && !rootEl.hidden; root.classList.toggle('is-visible', visible); };
  const mo = app ? new MutationObserver(sync) : null;
  mo?.observe(app, { attributes: true, attributeFilter: ['data-view'] });
  mo?.observe(rootEl, { attributes: true, attributeFilter: ['hidden'] });
  sync();

  const api = {
    show() { rootEl.hidden = false; visible = true; },
    hide() { visible = false; held.clear(); },
    destroy() {
      offFrame(); offMidi(); mo?.disconnect();
      window.removeEventListener('keydown', onKey, true); window.removeEventListener('keyup', onKey, true);
      for (const id of [...registry.keys()]) if (id.startsWith('pads.')) registry.delete(id);
      pe.destroy(); root.remove();
    },
    // for tests and the tutorial
    padEngine: pe, get pack() { return pack; }, get loaded() { return bufs.size; },
    selectPack, get lastTake() { return lastTake; }, sendToDj,
  };
  return api;
}
