// Afterhours boot + app wiring. Creates the engine, opens the library, mounts every panel,
// and owns the cross-cutting behaviour no single panel should: track loading, cue/history
// persistence, view and deck-count switching, the keyboard map, MIDI learn and OS file drops.
//
// Panels written by other modules are imported dynamically and every mount is guarded:
// a module that fails to load or throws is logged and reported with a toast, and the rest
// of the app keeps working.

import { bus, toast } from './core/bus.js';
import { settings } from './core/store.js';
import { registry } from './core/controls.js';
import { startMidi } from './core/midi.js';
import { clamp, h } from './core/util.js';
import { createEngine } from './engine/engine.js';
import { installSafety, setDiagnosticsSource, armBootWatchdog, isSafeMode, readSession, applySession, startSessionSnapshots } from './core/safety.js';
import { mountOverlays } from './ui/overlays.js';
import { mountTopbar } from './ui/topbar.js';
import { mountDeck } from './ui/deck.js';
import { mountWaves } from './ui/waveform.js';

const app = document.getElementById('app');
const $id = id => document.getElementById(id);
const SESSION_KEY = 'afterhours.session.v1';   // which tracks were on the decks
const LAYOUT_KEY = 'afterhours.layout.v1';     // browser splitter height

const readJson = key => { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { return null; } };
const writeJson = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } };

/** Import an optional module; failures are logged and toasted, never thrown. */
async function load(path, what) {
  try {
    return await import(path);
  } catch (e) {
    console.error(`[boot] ${what} (${path}) failed to load`, e);
    toast(`${what} failed to load. The rest of Afterhours still works.`, 'error');
    return null;
  }
}

/** Run a mount/create step; failures are logged and toasted. Returns the result or null. */
async function step(what, fn) {
  try {
    return await fn();
  } catch (e) {
    console.error(`[boot] ${what} failed`, e);
    toast(`${what} failed: ${e?.message || e}`, 'error');
    return null;
  }
}

// "ResizeObserver loop completed with undelivered notifications" is a benign browser warning (a canvas resized
// inside an observer callback). Stop it before the safety net reports it to the user as "Something went wrong".
window.addEventListener('error', e => { if (/ResizeObserver loop/.test(e?.message || '')) e.stopImmediatePropagation(); }, true);
installSafety();   // global error handlers + log ring buffer, before anything else can fail
const SAFE = isSafeMode();   // #safe: no session restore, no MIDI mappings
let bootDone = () => {};

const ctx = {
  engine: null, library: null, colorFx: null, beatFx: null, sampler: null,
  browser: null, studio: null, decks: [], waves: null, overlays: null,
  focused: 0,
};
// Read-only handle for diagnostics and the end-to-end tests (not used by the app itself).
try { Object.defineProperty(window, '__afterhours', { value: ctx, configurable: true }); } catch (e) { /* frozen window */ }

async function boot() {
  bootDone = armBootWatchdog(15000);
  setDiagnosticsSource(() => ctx);
  ctx.overlays = mountOverlays($id('overlays'));
  applyLayout();

  try {
    ctx.engine = await createEngine();
  } catch (e) {
    console.error('[boot] audio engine failed', e);
    bootDone();
    ctx.overlays.fatal('Audio could not start', `${e?.message || e}. Afterhours needs a browser with Web Audio and AudioWorklet support (a current Chrome, Edge, Firefox or Safari).`);
    return;
  }
  const engine = ctx.engine;
  window.addEventListener('pointerdown', resumeAudio, true);
  window.addEventListener('keydown', resumeAudio, true);

  const [libMod, colorMod, beatMod, samplerMod] = await Promise.all([
    load('./analysis/library.js', 'Music library'),
    load('./fx/colorfx.js', 'Color FX'),
    load('./fx/beatfx.js', 'Beat FX'),
    load('./fx/sampler.js', 'Sampler'),
  ]);
  if (libMod) ctx.library = await step('Opening the library', () => libMod.openLibrary());
  if (colorMod) ctx.colorFx = await step('Color FX', () => colorMod.createColorFx(engine));
  if (beatMod) ctx.beatFx = await step('Beat FX', () => beatMod.createBeatFx(engine));
  if (samplerMod) ctx.sampler = await step('Sampler', () => samplerMod.createSampler(engine));
  const library = ctx.library;

  // Panels. Ours first (static imports), then the dynamically loaded ones.
  await step('Top bar', () => mountTopbar($id('topbar'), engine, ctx.overlays, { midiLearn, keymap: KEYMAP }));
  ctx.waves = await step('Waveforms', () => mountWaves($id('waves'), engine));
  ctx.decks = await Promise.all(engine.decks.map((d, i) => step(`Deck ${i + 1}`, () =>
    mountDeck($id(`deck-${i}`), d, engine, library, { sampler: ctx.sampler, onFocus: focusDeck }))));
  focusDeck(0);

  const [mixerMod, fxMod, sampPanelMod, browserMod, studioMod] = await Promise.all([
    load('./ui/mixer.js', 'Mixer'),
    load('./ui/fxpanel.js', 'Beat FX panel'),
    load('./ui/samplerpanel.js', 'Sampler panel'),
    load('./ui/browser.js', 'Library browser'),
    load('./studio/studio.js', 'Studio'),
  ]);
  if (mixerMod) await step('Mixer', () => mixerMod.mountMixer($id('mixer'), engine, ctx.colorFx));
  if (fxMod && ctx.beatFx) await step('Beat FX panel', () => fxMod.mountFxPanel($id('beatfx'), ctx.beatFx, engine));
  if (sampPanelMod && ctx.sampler) await step('Sampler panel', () => sampPanelMod.mountSampler($id('sampler'), ctx.sampler));
  if (browserMod && library) ctx.browser = await step('Library browser', () => browserMod.mountBrowser($id('browser'), library, engine));
  if (studioMod) ctx.studio = await step('Studio', () => studioMod.mountStudio($id('studio'), engine, library, ctx.sampler));
  if (!library) $id('browser').append(h('div', { class: 'panel-missing' }, 'The music library is unavailable in this browser.'));

  wireEvents();
  setView(settings.get('view') === 'studio' ? 'studio' : 'mix');
  applyDeckCount();
  startMidi();
  ctx.overlays.firstRunHint();
  settings.on('showTips', v => { if (v) ctx.overlays.firstRunHint(); }); // turned back on in Settings
  bootDone();
  if (SAFE) toast('Safe mode: your last session and MIDI mappings were not loaded. Remove #safe from the address to leave it.', 'warn');

  if (library) await step('Loading tracks', () => restoreDecks(library));
  // Only after the restore, so a half-restored state never overwrites it. In safe mode the saved
  // session is kept until something is loaded.
  if (SAFE) bus.once('deck:loaded', () => startSessionSnapshots(() => ctx)); else startSessionSnapshots(() => ctx);
}

// ------------------------------------------------------------------ audio unlock

function resumeAudio() {
  const e = ctx.engine;
  if (e && e.ctx.state !== 'running') e.resume().catch(err => console.warn('[audio] resume failed', err));
}

// ------------------------------------------------------------------ loading tracks

const loadSeq = [0, 0, 0, 0];

async function loadTrack(deckIndex, trackId) {
  const { engine, library } = ctx;
  const deck = engine?.decks[deckIndex];
  if (!deck || !library) return false;
  if (deck.state.playing && settings.get('loadLock')) {
    toast(`Deck ${deckIndex + 1} is playing. Stop it first, or turn off Load lock in Settings.`, 'warn');
    return false;
  }
  const track = library.get(trackId);
  if (!track) { toast('That track is no longer in the library.', 'warn'); return false; }
  const token = ++loadSeq[deckIndex];
  bus.emit('deck:loading', { deck: deckIndex, trackId, title: track.title });
  try {
    const { track: t, buffer, analysis } = await library.prepare(trackId, engine.ctx);
    if (token !== loadSeq[deckIndex]) return false; // a newer load for this deck won
    await deck.load(buffer, t, analysis);
    bus.emit('deck:loaded', { deck: deckIndex, track: t, analysis });
    saveSession();
    return true;
  } catch (e) {
    if (token !== loadSeq[deckIndex]) return false;
    console.error(`[load] deck ${deckIndex + 1}`, e);
    bus.emit('deck:load-failed', { deck: deckIndex, trackId, error: e });
    toast(e?.code === 'locked' ? e.message : `Could not load "${track.title}": ${e?.message || 'the file could not be decoded'}`, e?.code === 'locked' ? 'warn' : 'error');
    return false;
  }
}

function saveSession() {
  writeJson(SESSION_KEY, { decks: ctx.engine.decks.map(d => d.state.trackId || null) });
}

/** Put back what was on the decks last time; on the very first run load the first two demo tracks. */
async function restoreDecks(library) {
  const snap = SAFE ? null : readSession();
  if (snap) { await applySession(snap, { engine: ctx.engine, library, loadTrack }); return; }
  const session = readJson(SESSION_KEY);
  if (SAFE && session) return;
  if (!session) {
    if (window.innerWidth < 700) settings.set('deckCount', 2); // phones start with two roomy decks
    await library.addDemoTracks();
    const demos = library.tracks().filter(t => t.source === 'demo');
    if (!demos.length) return; // nothing to put on the decks yet; try again next start
    await Promise.all([0, 1].map(i => demos[i] && loadTrack(i, demos[i].id)));
    saveSession();
    return;
  }
  await Promise.all((session.decks || []).map((id, i) => id && library.get(id) && loadTrack(i, id)));
}

// ------------------------------------------------------------------ events

function wireEvents() {
  const { library } = ctx;
  bus.on('deck:load-request', ({ deck, trackId }) => { loadTrack(deck, trackId); });
  bus.on('deck:unloaded', () => saveSession());
  bus.on('view', ({ view }) => setView(view));

  // History and play counts: the library listens for deck:played itself.
  if (library) {
    bus.on('deck:cues', ({ trackId, cues, cuePoint, loops }) => {
      if (trackId && library.get(trackId)) library.updateTrack(trackId, { cues, cuePoint, loops }).catch(e => console.error('[cues] save failed', e));
    });
  }

  settings.on('deckCount', applyDeckCount);
  settings.on('view', v => { if (app.dataset.view !== v) setView(v); });
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', releaseHeldKeys);
  bus.on('midi:message', onMidi);
  settings.on('midiMappings', indexMappings);
  indexMappings();

  // OS files dropped anywhere that no panel handled go to the library.
  window.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.target.closest?.('#browser, .deck[data-deck], .wave-lane')) return; // those panels handle their own drops
    addFiles(e.dataTransfer.files);
  });
  bus.on('deck:files-dropped', ({ deck, files }) => addFiles(files, deck));
}

const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');

async function addFiles(files, deck) {
  const { library } = ctx;
  if (!library || !files?.length) return;
  const audio = [...files].filter(f => /^audio\//.test(f.type) || /\.(mp3|m4a|aac|mp4|wav|aiff?|flac|ogg|opus|webm)$/i.test(f.name));
  if (!audio.length) { toast('Those files are not audio files Afterhours can play.', 'warn'); return; }
  toast(`Adding ${audio.length} track${audio.length > 1 ? 's' : ''}…`);
  try {
    const added = await library.addFiles(audio);
    if (deck != null && added?.[0]) loadTrack(deck, added[0].id);
  } catch (e) {
    console.error('[library] addFiles failed', e);
    toast(`Could not add files: ${e?.message || e}`, 'error');
  }
}

// ------------------------------------------------------------------ view / layout

function setView(view) {
  view = view === 'studio' ? 'studio' : 'mix';
  app.dataset.view = view;
  settings.set('view', view);
  const studioEl = $id('studio');
  studioEl.hidden = view !== 'studio';
  if (ctx.studio) { try { view === 'studio' ? ctx.studio.show() : ctx.studio.hide(); } catch (e) { console.error('[studio] show/hide', e); } }
}

function applyDeckCount() {
  const n = settings.get('deckCount') === 2 ? 2 : 4;
  app.dataset.decks = String(n);
  if (ctx.focused >= n) focusDeck(0);
}

function focusDeck(i) {
  ctx.focused = i;
  ctx.decks.forEach((d, k) => d?.setFocused(k === i));
}

/** Resizable browser: a splitter row between the FX bar and the browser. */
function applyLayout() {
  const browser = $id('browser');
  const split = h('div', { class: 'splitter', role: 'separator', 'aria-orientation': 'horizontal', 'aria-label': 'Resize library', title: 'Drag to resize the library (double-click to reset)' });
  browser.before(split);
  const saved = readJson(LAYOUT_KEY);
  const setH = px => {
    const max = Math.max(220, window.innerHeight - 360);
    const v = Math.round(clamp(px, 220, max));
    app.style.setProperty('--browser-h', v + 'px');
    return v;
  };
  if (saved?.browserH) setH(saved.browserH);
  split.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault(); split.setPointerCapture(e.pointerId);
    const y0 = e.clientY, h0 = browser.getBoundingClientRect().height;
    split.classList.add('is-drag');
    split.onpointermove = ev => setH(h0 + (y0 - ev.clientY));
    split.onpointerup = split.onpointercancel = () => {
      split.onpointermove = null; split.classList.remove('is-drag');
      writeJson(LAYOUT_KEY, { browserH: browser.getBoundingClientRect().height });
    };
  });
  split.addEventListener('dblclick', () => { app.style.removeProperty('--browser-h'); writeJson(LAYOUT_KEY, null); });
}

// ------------------------------------------------------------------ keyboard

const deckCount = () => (settings.get('deckCount') === 2 ? 2 : 4);
const fDeck = () => ctx.engine.decks[ctx.focused];
const held = new Map(); // e.code -> release fn, so key-up always releases what key-down pressed
let taps = [];

function tapTempo() {
  const now = performance.now();
  taps = taps.filter(t => now - t < 2500);
  taps.push(now);
  if (taps.length < 4) { toast(`Tap tempo: keep tapping (${taps.length}/4)`); return; }
  const bpm = 60000 * (taps.length - 1) / (taps[taps.length - 1] - taps[0]);
  const d = fDeck(), s = d.state;
  if (!s.loaded || !s.baseBpm) { toast(`Tapped ${bpm.toFixed(1)} BPM`); return; }
  const pct = clamp((bpm / s.baseBpm - 1) * 100, -s.tempoRange, s.tempoRange);
  d.setTempo(pct);
  toast(`Tapped ${bpm.toFixed(1)} BPM: deck ${ctx.focused + 1} tempo ${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`);
}

/** The keyboard map. `help` rows feed the shortcuts overlay; `down`/`up` act. */
const KEYMAP = [
  { keys: 'Space', help: 'Play / pause deck 1', code: 'Space', down: () => ctx.engine.decks[0].togglePlay() },
  { keys: 'A S D F', help: 'Play / pause deck 1–4', codes: ['KeyA', 'KeyS', 'KeyD', 'KeyF'], down: i => i < deckCount() && ctx.engine.decks[i].togglePlay() },
  { keys: 'Q W E R', help: 'Cue deck 1–4 (hold to preview)', codes: ['KeyQ', 'KeyW', 'KeyE', 'KeyR'],
    down: i => { if (i >= deckCount()) return; const d = ctx.engine.decks[i]; d.cueDown(); return () => d.cueUp(); } },
  { keys: '1 – 8', help: 'Hot cue on the focused deck (set / jump)', codes: ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8'],
    down: (i, e) => { const d = fDeck(); if (e.shiftKey) { d.deleteHotCue(i); return; } d.hotCue(i); return () => d.hotCueUp(i); } },
  { keys: 'Shift + 1 – 8', help: 'Delete hot cue on the focused deck' },
  { keys: '← →', help: 'Beat jump on the focused deck', codes: ['ArrowLeft', 'ArrowRight'], plain: true,
    down: i => fDeck().beatJump((i ? 1 : -1) * (ctx.decks[ctx.focused]?.jumpSize() || settings.get('beatJumpSize'))) },
  { keys: 'Shift + ← →', help: 'Load the selected track to deck 1 / 2', codes: ['ArrowLeft', 'ArrowRight'], shift: true,
    down: i => { const id = ctx.browser?.selectedId(); if (id) loadTrack(i, id); else toast('Select a track in the library first.'); } },
  { keys: '↑ ↓', help: 'Move the library selection', codes: ['ArrowUp', 'ArrowDown'], down: i => ctx.browser?.moveSelection(i ? 1 : -1) },
  { keys: 'Enter', help: 'Load the selected track to the focused deck', code: 'Enter', plain: true,
    down: () => { const id = ctx.browser?.selectedId(); if (id) loadTrack(ctx.focused, id); } },
  { keys: '`', help: 'Focus the next deck', code: 'Backquote', down: () => focusDeck((ctx.focused + 1) % deckCount()) },
  { keys: 'L', help: 'Beat loop on the focused deck (auto loop size)', code: 'KeyL', down: () => fDeck().beatLoop(ctx.decks[ctx.focused]?.loopSize() || 4) },
  { keys: '[ ]', help: 'Halve / double the loop', codes: ['BracketLeft', 'BracketRight'], down: i => (i ? fDeck().loopDouble() : fDeck().loopHalve()) },
  { keys: 'G', help: 'Sync the focused deck', code: 'KeyG', down: () => { const d = fDeck(); d.setSync(!d.state.sync); } },
  { keys: 'K', help: 'Key lock on the focused deck', code: 'KeyK', down: () => { const d = fDeck(); d.setKeylock(!d.state.keylock); } },
  { keys: 'T', help: 'Tap tempo (sets the focused deck to the tapped BPM)', code: 'KeyT', down: () => tapTempo() },
  { keys: 'Z X', help: 'Crossfader hard left / right (hold)', codes: ['KeyZ', 'KeyX'],
    down: i => { const m = ctx.engine.mixer, x0 = m.crossfader; m.setCrossfader(i ? 1 : 0); return () => m.setCrossfader(x0); } },
  { keys: 'Ctrl/⌘ + F', help: 'Search the library', code: 'KeyF', mod: true, down: () => ctx.browser?.focusSearch() },
  { keys: 'M', help: 'Switch between MIX and STUDIO', code: 'KeyM', global: true, down: () => bus.emit('view', { view: app.dataset.view === 'mix' ? 'studio' : 'mix' }) },
  { keys: '?', help: 'Show these shortcuts', key: '?', global: true, down: () => ctx.overlays.openShortcuts(KEYMAP) },
  { keys: ',', help: 'Settings', code: 'Comma', global: true, down: () => ctx.overlays.openSettings() },
  { keys: 'Esc', help: 'Close dialogs / leave MIDI learn', code: 'Escape', global: true, down: () => { if (learn.on) midiLearn.set(false); } },
];

function typingInField(e) {
  const t = e.target;
  return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
}

function matchKey(e) {
  const mod = e.ctrlKey || e.metaKey;
  for (const k of KEYMAP) {
    if (!k.down) continue;
    if (k.key) { if (e.key === k.key && !mod) return [k, 0]; continue; }
    if (!!k.mod !== mod || e.altKey) continue;
    const idx = k.code ? (e.code === k.code ? 0 : -1) : k.codes.indexOf(e.code);
    if (idx < 0) continue;
    if (k.shift && !e.shiftKey) continue;
    if (k.plain && e.shiftKey) continue;
    return [k, idx];
  }
  return null;
}

function onKeyDown(e) {
  if (!ctx.engine || e.defaultPrevented || typingInField(e) || ctx.overlays.isOpen()) return;
  const m = matchKey(e);
  if (!m) return;
  const [k, i] = m;
  if (!k.global && app.dataset.view !== 'mix') return;
  e.preventDefault();
  if (e.repeat || held.has(e.code)) return;
  const release = k.down(i, e);
  if (typeof release === 'function') held.set(e.code, release);
}

function onKeyUp(e) {
  const release = held.get(e.code);
  if (release) { held.delete(e.code); release(); }
}

function releaseHeldKeys() { for (const r of held.values()) r(); held.clear(); }

// ------------------------------------------------------------------ MIDI learn + mappings

const learn = { on: false, target: null };
let mapIndex = new Map(); // "cc:0:7" -> [controlId]
const msgKey = (type, ch, num) => `${type === 'cc' ? 'cc' : 'note'}:${ch}:${num}`;

function indexMappings() {
  mapIndex = new Map();
  const maps = SAFE ? {} : settings.get('midiMappings') || {};
  for (const [id, m] of Object.entries(maps)) {
    const k = msgKey(m.type, m.channel, m.number);
    if (!mapIndex.has(k)) mapIndex.set(k, []);
    mapIndex.get(k).push(id);
  }
  document.querySelectorAll('[data-ctl].has-midi').forEach(el => el.classList.remove('has-midi'));
  for (const id of Object.keys(maps)) registry.get(id)?.el.classList.add('has-midi');
}

/** Topbar's MIDI LEARN button drives this. While on, clicking a control picks it as the target. */
const midiLearn = {
  get on() { return learn.on; },
  set(on) {
    learn.on = !!on;
    document.body.classList.toggle('midi-learn', learn.on);
    pickTarget(null);
    if (learn.on) {
      startMidi();
      toast('MIDI learn: click a control, then move a knob or press a pad on your controller. Esc to finish.');
      indexMappings();
    }
    bus.emit('midi:learn', { on: learn.on });
  },
};

function pickTarget(id) {
  learn.target?.el.classList.remove('learn-target');
  learn.target = id ? registry.get(id) || null : null;
  learn.target?.el.classList.add('learn-target');
}

// Capture-phase click interception while learning so the control under the pointer is not operated.
window.addEventListener('pointerdown', e => {
  if (!learn.on) return;
  const el = e.target.closest?.('[data-ctl]');
  if (!el || el.closest('#topbar .tb-learn')) return;
  e.preventDefault(); e.stopPropagation();
  pickTarget(el.dataset.ctl);
}, true);

function onMidi(m) {
  if (m.type !== 'cc' && m.type !== 'noteon' && m.type !== 'noteoff') return;
  if (learn.on) {
    if (!learn.target || m.type === 'noteoff') return;
    const type = m.type === 'cc' ? 'cc' : 'note';
    const maps = { ...(settings.get('midiMappings') || {}) };
    for (const [id, x] of Object.entries(maps)) if (msgKey(x.type, x.channel, x.number) === msgKey(type, m.channel, m.number)) delete maps[id];
    maps[learn.target.id] = { type, channel: m.channel, number: m.number };
    settings.set('midiMappings', maps);
    toast(`${learn.target.label || learn.target.id} ← ${type === 'cc' ? 'CC' : 'Note'} ${m.number} (ch ${m.channel + 1})`, 'ok');
    pickTarget(null);
    return;
  }
  const ids = mapIndex.get(msgKey(m.type, m.channel, m.number));
  if (!ids) return;
  for (const id of ids) {
    const c = registry.get(id);
    if (!c) continue;
    if (m.type === 'cc') {
      if (c.kind === 'button') m.value >= 64 ? c.press() : c.release();
      else c.setNorm?.(m.value / 127);
    } else if (c.kind === 'button') {
      m.type === 'noteon' ? c.press() : c.release();
    } else if (m.type === 'noteon') {
      if (c.kind === 'select') c.press?.(); else c.reset?.();
    }
  }
}

boot().catch(e => {
  console.error('[boot] fatal', e);
  bootDone();
  ctx.overlays?.fatal('Afterhours failed to start', String(e?.message || e));
});
