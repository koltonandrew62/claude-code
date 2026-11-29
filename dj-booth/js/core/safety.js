// App resilience: the part of Afterhours that keeps it running when something else breaks.
//
//   installSafety()            global 'error' / 'unhandledrejection' handlers (log, toast once per
//                              unique error, rate-limited, never rethrow) + a 200-line log ring buffer
//   logLines()                 the ring buffer (array of strings)
//   diagnostics(extra?)        a text report (environment, audio, decks, settings, last 200 log lines)
//   copyDiagnostics()          copies it to the clipboard (also bus 'diagnostics:copy'); resolves true/false
//   isSafeMode()               true when the URL hash is exactly #safe
//   armBootWatchdog(ms)        shows a recoverable error screen if boot has not finished; returns done()
//   startFresh()               clears session + settings + layout (never the library) and reloads
//   readSession()              last session snapshot, validated (null if absent / corrupt / partial)
//   startSessionSnapshots(get) snapshot every 5 s and on pagehide; get() returns {engine}
//   applySession(snap, {engine, loadTrack, library})  restore: tracks, paused positions, tempo,
//                              key lock, loops, sync/master, mixer + FX controls, view, deck count
//
// Bus: 'diagnostics:copy' (in), 'session:restored' {decks} (out), 'safety:error' {message, count} (out).

import { bus, toast } from './bus.js';
import { settings } from './store.js';
import { registry } from './controls.js';

export const SESSION_KEY = 'afterhours.session.v2';
const OLD_SESSION_KEY = 'afterhours.session.v1';
const LAYOUT_KEY = 'afterhours.layout.v1';
const SNAPSHOT_MS = 5000;
const LOG_MAX = 200;

// ------------------------------------------------------------------ log ring buffer

const ring = [];
const t0 = Date.now();
function push(level, args) {
  let line;
  try {
    line = args.map(a => (a instanceof Error ? `${a.name}: ${a.message}${a.stack ? '\n    ' + String(a.stack).split('\n').slice(1, 4).join('\n    ') : ''}`
      : typeof a === 'string' ? a : safeJson(a))).join(' ');
  } catch (e) { line = '[unprintable]'; }
  if (line.length > 2000) line = line.slice(0, 2000) + '…';
  ring.push(`${((Date.now() - t0) / 1000).toFixed(1).padStart(7)}s ${level.padEnd(5)} ${line}`);
  if (ring.length > LOG_MAX) ring.splice(0, ring.length - LOG_MAX);
}
function safeJson(a) {
  try { const s = JSON.stringify(a); return s === undefined ? String(a) : s.length > 400 ? s.slice(0, 400) + '…' : s; } catch (e) { return String(a); }
}
export const logLines = () => ring.slice();
export const log = (...args) => push('info', args);

// ------------------------------------------------------------------ error handling

const seen = new Map();          // message -> count
let lastToast = 0, reporting = false;
const TOAST_GAP_MS = 4000;

/** Report an error without throwing: logged always, toasted once per unique message (rate-limited). */
export function reportError(err, where = 'error') {
  if (reporting) return;   // a toast handler that throws must not loop back here
  reporting = true;
  try { report(err, where); } finally { reporting = false; }
}
function report(err, where) {
  const msg = String(err?.message || err?.reason?.message || err || 'Unknown error').slice(0, 300);
  const key = `${where}:${msg}`;
  const count = (seen.get(key) || 0) + 1;
  seen.set(key, count);
  if (seen.size > 500) seen.delete(seen.keys().next().value);
  bus.emit('safety:error', { message: msg, where, count });
  const now = Date.now();
  if (count === 1 && now - lastToast > TOAST_GAP_MS) {
    lastToast = now;
    toast(`Something went wrong (${msg.slice(0, 90)}). Afterhours is still running; Settings › Copy diagnostics has details.`, 'error');
  }
}

let installed = false;
export function installSafety() {
  if (installed) return;
  installed = true;
  // Mirror the console into the ring buffer (originals still print).
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    const orig = console[level]?.bind(console);
    if (!orig) continue;
    console[level] = (...args) => {
      push(level, args);
      // The bus isolates handlers and logs "[bus] <event>" errors: surface those to the user once too.
      if (level === 'error' && typeof args[0] === 'string' && args[0].startsWith('[bus]')) {
        try { reportError(args[1] || args[0], args[0]); } catch (e) { /* never recurse */ }
      }
      try { orig(...args); } catch (e) { /* console gone */ }
    };
  }
  window.addEventListener('error', e => {
    if (e.target && e.target !== window && !e.error) {   // resource load failure (img/script): log only
      push('warn', [`resource failed: ${e.target.src || e.target.href || e.target.tagName}`]);
      return;
    }
    // Benign browser notice (a resize callback caused another layout); not an app error.
    if (/ResizeObserver loop/.test(e.message || '')) { push('warn', [e.message]); e.preventDefault(); return; }
    push('error', [`uncaught: ${e.message} @ ${e.filename || '?'}:${e.lineno || 0}`, e.error || '']);
    reportError(e.error || e.message, 'uncaught');
    e.preventDefault();   // keep going (the default only prints)
  }, true);
  window.addEventListener('unhandledrejection', e => {
    push('error', ['unhandled rejection:', e.reason]);
    reportError(e.reason, 'promise');
    e.preventDefault();
  });
  bus.on('diagnostics:copy', () => { copyDiagnostics(); });
  push('info', [`Afterhours start ${new Date().toISOString()} ${navigator.userAgent}${isSafeMode() ? ' SAFE MODE' : ''}`]);
}

// ------------------------------------------------------------------ diagnostics

let diagSource = () => ({});
/** main.js registers a function returning {engine, library, ...} for the diagnostics report. */
export function setDiagnosticsSource(fn) { diagSource = typeof fn === 'function' ? fn : diagSource; }

// Console / support handle: afterhours.copyDiagnostics(), afterhours.diagnostics(), afterhours.app (engine, library…).
if (typeof window !== 'undefined') {
  window.afterhours = { diagnostics: () => diagnostics(), copyDiagnostics: () => copyDiagnostics(), logLines: () => logLines(), get app() { return diagSource(); } };
}

export function diagnostics(extra = {}) {
  const L = [];
  const add = (k, v) => L.push(`${k}: ${v}`);
  L.push('Afterhours diagnostics');
  add('time', new Date().toISOString());
  add('url', location.href.replace(/[?].*$/, ''));
  add('agent', navigator.userAgent);
  add('screen', `${innerWidth}x${innerHeight} @${devicePixelRatio}`);
  add('safe mode', isSafeMode());
  add('settings persistent', settings.persistent);
  try {
    const src = { ...diagSource(), ...extra };
    const e = src.engine;
    if (e) {
      add('audio', `${e.ctx.state} (watch: ${e.audioState}) ${e.ctx.sampleRate} Hz, base latency ${((e.ctx.baseLatency || 0) * 1000).toFixed(1)} ms, output latency ${((e.ctx.outputLatency || 0) * 1000).toFixed(1)} ms`);
      add('decoded audio', `${(e.decodedBytes() / 1048576).toFixed(1)} MB`);
      const sf = e.mixer.safety;
      if (sf) add('master safety', `${sf.active ? 'on' : 'bypassed'}, peak ${sf.peak?.toFixed?.(3)}, guard ${sf.guard?.toFixed?.(2)}`);
      e.decks.forEach(d => {
        const s = d.state;
        add(`deck ${d.index + 1}`, s.loaded ? `"${s.title}" ${s.position.toFixed(2)}/${s.duration.toFixed(1)}s ${s.playing ? 'PLAY' : 'pause'} ${s.bpm.toFixed(2)} BPM (${s.tempoPct.toFixed(2)}%) kl:${s.keylock} sync:${s.sync} master:${s.master} rebuilds:${d._rebuilds}` : 'empty');
      });
    }
    if (src.library?.tracks) add('library', `${src.library.tracks().length} tracks`);
  } catch (err) { add('diagnostics error', err.message); }
  try { const st = settings.all(); st.midiMappings = `${Object.keys(st.midiMappings || {}).length} mappings`; add('settings', JSON.stringify(st)); } catch (e) { /* ignore */ }
  const errs = [...seen.entries()].map(([k, n]) => `  ${n}x ${k}`);
  if (errs.length) { L.push('errors:'); L.push(...errs.slice(-30)); }
  L.push(`log (last ${ring.length}):`);
  L.push(...ring);
  return L.join('\n');
}

/** Copy the diagnostics report. Resolves true when it reached the clipboard. */
export async function copyDiagnostics() {
  const text = diagnostics();
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch (e) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;left:-9999px;top:0';
      document.body.append(ta); ta.select();
      ok = document.execCommand('copy');
      ta.remove();
    } catch (e2) { ok = false; }
  }
  window.__lastDiagnostics = text;   // also reachable from the console if the clipboard is blocked
  toast(ok ? 'Diagnostics copied to the clipboard.' : 'Could not copy diagnostics (clipboard blocked). They are in the console as __lastDiagnostics.', ok ? 'ok' : 'warn');
  return ok;
}

// ------------------------------------------------------------------ safe mode / fresh start

export const isSafeMode = () => location.hash === '#safe';

/** Clear session, settings and layout (not the library, crates, prepare list or Studio projects) and reload. */
export function startFresh() {
  for (const k of [SESSION_KEY, OLD_SESSION_KEY, LAYOUT_KEY]) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } }
  settings.clearStored();
  try { sessionStorage.setItem('afterhours.fresh', '1'); } catch (e) { /* ignore */ }
  location.hash = '';
  location.reload();
}

// ------------------------------------------------------------------ boot watchdog

/** Call at the start of boot; call the returned done() when the app is usable. */
export function armBootWatchdog(ms = 15000) {
  let finished = false;
  const timer = setTimeout(() => { if (!finished) showBootError(); }, ms);
  return () => { finished = true; clearTimeout(timer); document.getElementById('boot-watchdog')?.remove(); };
}

function showBootError() {
  if (document.getElementById('boot-watchdog')) return;
  console.error('[boot] did not finish within the time limit');
  const wrap = document.createElement('div');
  wrap.id = 'boot-watchdog';
  wrap.setAttribute('role', 'alertdialog');
  wrap.setAttribute('aria-label', 'Afterhours is taking too long to start');
  wrap.style.cssText = 'position:fixed;inset:0;z-index:99999;display:grid;place-items:center;background:rgba(8,9,12,.92);color:#e8eaf0;font:14px/1.5 Inter,system-ui,sans-serif';
  const box = document.createElement('div');
  box.style.cssText = 'max-width:440px;padding:28px 32px;border:1px solid #2a2f3a;border-radius:12px;background:#12151c;box-shadow:0 20px 60px #000a';
  const h = document.createElement('h2'); h.textContent = 'Afterhours is taking too long to start'; h.style.cssText = 'margin:0 0 8px;font-size:18px';
  const p = document.createElement('p'); p.style.cssText = 'margin:0 0 20px;color:#a4abb8';
  p.textContent = 'Something got stuck while loading. Reload to try again. If that keeps happening, start fresh: this clears your settings and the last session, but keeps your music library.';
  const row = document.createElement('div'); row.style.cssText = 'display:flex;gap:10px;flex-wrap:wrap';
  const btn = (label, fn, primary) => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
    b.style.cssText = `padding:9px 16px;border-radius:8px;border:1px solid ${primary ? '#3b8cff' : '#3a404d'};background:${primary ? '#3b8cff' : 'transparent'};color:${primary ? '#fff' : '#e8eaf0'};font:inherit;font-weight:600;cursor:pointer`;
    b.addEventListener('click', fn); return b;
  };
  row.append(btn('Reload', () => location.reload(), true), btn('Start fresh (keeps your library)', () => startFresh()),
    btn('Copy diagnostics', () => copyDiagnostics()), btn('Keep waiting', () => wrap.remove()));
  box.append(h, p, row); wrap.append(box);
  document.body.append(wrap);
}

// ------------------------------------------------------------------ session snapshot

const fin = x => typeof x === 'number' && Number.isFinite(x);
const isBool = x => typeof x === 'boolean';

function validDeck(d) {
  if (d === null) return true;
  if (!d || typeof d !== 'object') return false;
  if (typeof d.trackId !== 'string' || !d.trackId || d.trackId.length > 200) return false;
  if (!fin(d.position) || d.position < 0 || !fin(d.tempoPct) || !fin(d.tempoRange) || !fin(d.keyShift)) return false;
  if (!isBool(d.playing) || !isBool(d.keylock) || !isBool(d.sync) || !isBool(d.master)) return false;
  if (d.loop != null && (typeof d.loop !== 'object' || !fin(d.loop.in) || !fin(d.loop.out) || d.loop.out <= d.loop.in)) return false;
  return true;
}

/** Validate a parsed snapshot. Anything partial or odd -> null. */
export function validSession(s) {
  if (!s || typeof s !== 'object' || s.v !== 1 || !fin(s.at)) return null;
  if (!Array.isArray(s.decks) || s.decks.length !== 4 || !s.decks.every(validDeck)) return null;
  if (s.controls != null && (typeof s.controls !== 'object' || Array.isArray(s.controls))) return null;
  if (s.deckCount !== 2 && s.deckCount !== 4) return null;
  if (s.view !== 'mix' && s.view !== 'studio') return null;
  return s;
}

/** The last session, or null. A corrupt / partial one is removed so it cannot trip the next boot either. */
export function readSession() {
  let raw = null;
  try { raw = localStorage.getItem(SESSION_KEY); } catch (e) { return null; }
  if (!raw) return null;
  let s = null;
  try { s = validSession(JSON.parse(raw)); } catch (e) { s = null; }
  if (!s) {
    console.warn('[session] discarded a corrupt or partial session snapshot');
    try { localStorage.removeItem(SESSION_KEY); } catch (e) { /* ignore */ }
  }
  return s;
}

/** Registry controls worth keeping: mixer, FX and sampler knobs/faders/selects/toggles (deck + studio state is restored elsewhere). */
function controlState() {
  const out = {};
  for (const [id, c] of registry) {
    if (/^(deck\d|studio)/.test(id)) continue;
    try {
      if ((c.kind === 'knob' || c.kind === 'fader') && fin(c.get?.())) out[id] = c.get();
      else if (c.kind === 'select' && c.get && ['string', 'number', 'boolean'].includes(typeof c.get())) out[id] = c.get();
      else if (c.kind === 'button' && c.mode === 'toggle' && c.isOn) out[id] = c.isOn();
    } catch (e) { /* skip */ }
  }
  return out;
}

export function makeSnapshot(engine) {
  return {
    v: 1, at: Date.now(),
    deckCount: settings.get('deckCount') === 2 ? 2 : 4,
    view: settings.get('view') === 'studio' ? 'studio' : 'mix',
    decks: engine.snapshot().map(d => (d && d.trackId ? d : null)),
    controls: controlState(),
  };
}

let snapTimer = 0, storageWarned = false;
export function saveSnapshot(engine) {
  if (!engine) return false;
  try {
    const s = makeSnapshot(engine);
    localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    return true;
  } catch (e) {
    if (!storageWarned) { storageWarned = true; console.warn('[session] could not save the session snapshot', e?.message); }
    return false;
  }
}

/** Snapshot every 5 s and when the page is hidden / closed. get() -> {engine}. */
export function startSessionSnapshots(get) {
  const snap = () => { try { saveSnapshot(get()?.engine); } catch (e) { console.warn('[session] snapshot failed', e); } };
  clearInterval(snapTimer);
  snapTimer = setInterval(snap, SNAPSHOT_MS);
  window.addEventListener('pagehide', snap);
  document.addEventListener('visibilitychange', () => { if (document.hidden) snap(); });
  return snap;
}

/** Re-apply registry control values (mixer, FX). Unknown ids are skipped. */
function applyControls(controls) {
  let n = 0;
  for (const [id, v] of Object.entries(controls || {})) {
    const c = registry.get(id);
    if (!c) continue;
    try {
      if ((c.kind === 'knob' || c.kind === 'fader') && fin(v)) { c.set(v); n++; }
      else if (c.kind === 'select' && v != null) { c.set(v); n++; }
      else if (c.kind === 'button' && c.mode === 'toggle' && isBool(v) && c.isOn() !== v) { c.press(); c.release(); n++; }
    } catch (e) { console.warn(`[session] could not restore ${id}`, e); }
  }
  return n;
}

/**
 * Restore a validated snapshot. ctx: {engine, library, loadTrack(deck, trackId) -> Promise<bool>}.
 * Decks come back paused at their saved positions. Resolves the number of decks restored.
 */
export async function applySession(snap, { engine, library, loadTrack }) {
  if (!snap) return 0;
  try { settings.set('deckCount', snap.deckCount); } catch (e) { /* ignore */ }
  if (settings.get('view') !== snap.view) bus.emit('view', { view: snap.view });
  const results = await Promise.all(snap.decks.map(async (d, i) => {
    if (!d || !library?.get(d.trackId)) return false;
    try {
      const ok = await loadTrack(i, d.trackId);
      if (!ok) return false;
      return engine.decks[i].restoreState(d);
    } catch (e) { console.warn(`[session] deck ${i + 1} not restored`, e); return false; }
  }));
  try { engine.restoreSync(snap.decks); } catch (e) { console.warn('[session] sync restore', e); }
  const nControls = applyControls(snap.controls);
  const n = results.filter(Boolean).length;
  console.info(`[session] restored ${n} deck(s), ${nControls} control(s)`);
  if (n || nControls) {
    toast('Restored your last session', 'ok');
    bus.emit('session:restored', { decks: n, controls: nControls });
  }
  return n;
}
