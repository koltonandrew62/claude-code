/* DJ Booth — core.js
 * Shared namespace, event bus, control registry (every knob/button/fader of the booth),
 * constants, utilities and shared UI helpers (toast, modal, saveFile).
 * Classic script (no modules) so the app also runs from file://. Loaded first.
 * See ../SPEC.md for the full contract.
 */
(function () {
  'use strict';
  const DJ = (window.DJ = window.DJ || {});
  DJ.version = '1.0.0';

  /* ------------------------------------------------------------------ *
   * Event bus
   * ------------------------------------------------------------------ */
  const handlers = new Map();
  DJ.bus = {
    on(evt, fn) {
      if (!handlers.has(evt)) handlers.set(evt, new Set());
      handlers.get(evt).add(fn);
      return () => handlers.get(evt) && handlers.get(evt).delete(fn);
    },
    once(evt, fn) {
      const off = DJ.bus.on(evt, (d) => { off(); fn(d); });
      return off;
    },
    emit(evt, data) {
      const hs = handlers.get(evt);
      if (!hs) return;
      for (const fn of [...hs]) {
        try { fn(data); } catch (e) { console.error('[bus]', evt, e); }
      }
    },
  };

  /* ------------------------------------------------------------------ *
   * Constants
   * ------------------------------------------------------------------ */
  DJ.DECKS = [1, 2, 3, 4];
  DJ.CHANNELS = [1, 2, 3, 4];
  DJ.FX_TYPES = ['ECHO', 'PING PONG', 'REVERB', 'DELAY', 'FLANGER', 'PHASER', 'FILTER LFO', 'HPF', 'LPF', 'TRANS', 'BITCRUSH', 'SPIRAL'];
  DJ.FX_BEATS = [0.125, 0.25, 0.5, 0.75, 1, 2, 4, 8, 16];
  DJ.FX_BEAT_LABELS = ['1/8', '1/4', '1/2', '3/4', '1', '2', '4', '8', '16'];
  DJ.COLOR_FX = ['ECHO', 'JET', 'PITCH', 'FILTER'];
  DJ.PAD_MODES = ['HOT CUE', 'ROLL', 'SLICER', 'SAMPLER', 'CUE LOOP', 'SAVED LOOP', 'SLICER LOOP', 'VELOCITY SAMPLER'];
  DJ.ROLL_SIZES = [1 / 32, 1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2, 4]; // beats, pads 1..8 at param 0
  DJ.LOOP_SIZES = [1 / 32, 1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2, 4, 8, 16, 32, 64]; // beats
  DJ.TEMPO_RANGES = [6, 10, 16, 50]; // ± percent
  DJ.XF_ASSIGN = ['A', 'THRU', 'B'];
  DJ.INPUTS = ['DECK', 'BEAT LAB'];
  DJ.AUTOMIX_STYLES = ['BLEND', 'EQ SWAP', 'ECHO OUT', 'FILTER', 'CUT'];
  DJ.AUTOMIX_BEATS = [8, 16, 32, 64];
  /* 16 hot cue / pad colours (index 0..15) */
  DJ.PAD_COLORS = ['#ff3b47', '#ff7a2f', '#ffb22e', '#ffe14d', '#a5e23a', '#3fd463', '#27d3a6', '#2ec8ec',
    '#3a8bff', '#5f5cff', '#a05cff', '#e04ce8', '#ff4fa3', '#ffffff', '#9aa3ad', '#ffa98a'];
  /* default colour per hot cue slot (index into PAD_COLORS) */
  DJ.HOTCUE_DEFAULT_COLORS = [0, 1, 3, 5, 7, 8, 10, 12];
  /* Pad-mode LED base colours (used when a pad has no own colour) */
  DJ.PAD_MODE_COLORS = ['#ff3b47', '#2ec8ec', '#a05cff', '#ffb22e', '#ff7a2f', '#3fd463', '#e04ce8', '#ffe14d'];

  /* Camelot wheel. Index = pitch class (C=0 … B=11). */
  const CAMELOT_MAJOR = ['8B', '3B', '10B', '5B', '12B', '7B', '2B', '9B', '4B', '11B', '6B', '1B'];
  const CAMELOT_MINOR = ['5A', '12A', '7A', '2A', '9A', '4A', '11A', '6A', '1A', '8A', '3A', '10A'];
  const PITCH_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

  /* ------------------------------------------------------------------ *
   * Utilities
   * ------------------------------------------------------------------ */
  const U = (DJ.util = {});
  U.clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  U.lerp = (a, b, t) => a + (b - a) * t;
  U.dbToGain = (db) => (db <= -96 ? 0 : Math.pow(10, db / 20));
  U.gainToDb = (g) => (g <= 0.0000158 ? -96 : 20 * Math.log10(g));
  U.uid = (p = 'id') => p + '_' + Date.now().toString(36) + '_' + Math.floor(Math.random() * 1e9).toString(36);
  U.esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  U.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  U.nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
  U.debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  U.throttle = (fn, ms) => { let last = 0, t; return (...a) => { const now = performance.now(); clearTimeout(t); if (now - last >= ms) { last = now; fn(...a); } else t = setTimeout(() => { last = performance.now(); fn(...a); }, ms - (now - last)); }; };
  /** 83.4 -> "1:23.4" ; negative -> "-1:23" ; showTenths default true */
  U.fmtTime = (sec, showTenths = true) => {
    if (!isFinite(sec)) return '--:--';
    const neg = sec < 0; sec = Math.abs(sec);
    const m = Math.floor(sec / 60), s = Math.floor(sec % 60), t = Math.floor((sec * 10) % 10);
    return (neg ? '-' : '') + m + ':' + String(s).padStart(2, '0') + (showTenths ? '.' + t : '');
  };
  U.fmtBpm = (b) => (b && isFinite(b) ? b.toFixed(b >= 100 ? 1 : 2) : '---');
  /** lowercased, accents/punctuation/feat./remix-noise stripped, for fuzzy matching */
  U.normText = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/\((feat|ft|with)[^)]*\)|\[(feat|ft|with)[^\]]*\]|\b(feat|ft)\.? .*$/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
  U.pitchName = (pc, minor) => PITCH_NAMES[((pc % 12) + 12) % 12] + (minor ? 'm' : '');
  U.camelot = (pc, minor) => (minor ? CAMELOT_MINOR : CAMELOT_MAJOR)[((pc % 12) + 12) % 12];
  /** '8A' -> {num:8, letter:'A', minor:true, pc:9, name:'Am'} or null */
  U.parseCamelot = (c) => {
    const m = /^(\d{1,2})([AB])$/i.exec(String(c || '').trim());
    if (!m) return null;
    const num = +m[1], letter = m[2].toUpperCase(), minor = letter === 'A';
    const pc = (minor ? CAMELOT_MINOR : CAMELOT_MAJOR).indexOf(num + letter);
    return { num, letter, minor, pc, name: U.pitchName(pc, minor) };
  };
  /** Harmonic compatibility 0..3: 3 same key, 2 adjacent (±1 same letter / relative major-minor), 1 energy (+2 / diagonal), 0 clash */
  U.keyCompat = (a, b) => {
    const A = U.parseCamelot(a), B = U.parseCamelot(b);
    if (!A || !B) return 0;
    const d = (((B.num - A.num) % 12) + 12) % 12; // 0..11
    if (d === 0 && A.letter === B.letter) return 3;
    if (A.letter === B.letter && (d === 1 || d === 11)) return 2;
    if (d === 0) return 2;
    if (A.letter === B.letter && (d === 2 || d === 7)) return 1;
    if (A.letter !== B.letter && ((A.letter === 'A' && d === 1) || (A.letter === 'B' && d === 11))) return 1;
    return 0;
  };
  /** % tempo difference between two BPMs considering half/double time. */
  U.bpmDiff = (a, b) => {
    if (!a || !b) return Infinity;
    let best = Infinity;
    for (const f of [0.5, 1, 2]) best = Math.min(best, Math.abs((b * f) / a - 1) * 100);
    return best;
  };
  /** localStorage with prefix, never throws */
  U.store = {
    get(k, def) { try { const v = localStorage.getItem('djb.' + k); return v == null ? def : JSON.parse(v); } catch (e) { return def; } },
    set(k, v) { try { localStorage.setItem('djb.' + k, JSON.stringify(v)); return true; } catch (e) { return false; } },
    del(k) { try { localStorage.removeItem('djb.' + k); } catch (e) { /* ignore */ } },
  };
  /** Create element: h('div', {class:'x', onclick:fn, text:'hi'}, child1, child2) */
  U.h = (tag, attrs, ...kids) => {
    const el = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'html') el.innerHTML = v; // trusted, static markup only
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(String(k)));
    return el;
  };

  /* ------------------------------------------------------------------ *
   * Environment
   * ------------------------------------------------------------------ */
  let framed = false;
  try { framed = window.top !== window; } catch (e) { framed = true; }
  DJ.env = {
    framed,
    file: location.protocol === 'file:',
    loopback: /^(127\.0\.0\.1|\[::1\])$/.test(location.hostname),
    /* Inside the claude.ai artifact viewer outside network calls are blocked by CSP. */
    sandboxed: framed && location.protocol !== 'file:' && !/^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname),
    touch: matchMedia('(pointer: coarse)').matches,
    reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
    mac: /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent),
  };

  /* Platform capabilities (claude.ai artifact runtime). Resolves null when absent. */
  const capCache = new Map();
  DJ.cap = (name, timeoutMs = 4000) => {
    if (capCache.has(name)) return capCache.get(name);
    const p = new Promise((resolve) => {
      try {
        if (!window.claude || typeof window.claude.use !== 'function') return resolve(null);
        const t = setTimeout(() => resolve(null), timeoutMs);
        Promise.resolve(window.claude.use(name)).then((v) => { clearTimeout(t); resolve(v || null); }, () => { clearTimeout(t); resolve(null); });
      } catch (e) { resolve(null); }
    });
    capCache.set(name, p);
    return p;
  };

  /* ------------------------------------------------------------------ *
   * Control registry
   * Types:
   *   button  – momentary; value = velocity (0 released, >0 pressed). Every set() notifies.
   *   impulse – relative step (e.g. +1/-1 browse detent). Every set() notifies. Value not kept meaningful.
   *   toggle  – 0/1 latched state; UI calls toggle().
   *   knob    – continuous min..max (default 0..1).
   *   enum    – integer index into meta.options.
   *   value   – any number (e.g. side deck layer 1|3).
   *   state   – output written by the engine/modules for LEDs & displays. UI only reads.
   * ------------------------------------------------------------------ */
  const defs = new Map();
  const vals = new Map();
  const keyListeners = new Map();
  const anyListeners = new Set();
  const warned = new Set();

  function define(key, meta) {
    const m = Object.assign({ type: 'value', min: -Infinity, max: Infinity, def: 0, label: key, help: '' }, meta);
    if (m.type === 'button' || m.type === 'toggle' || m.type === 'knob') { if (meta.min == null) m.min = 0; if (meta.max == null) m.max = 1; }
    if (m.type === 'enum') { m.min = 0; m.max = m.options.length - 1; }
    m.key = key;
    defs.set(key, m);
    if (!vals.has(key)) vals.set(key, m.def);
    return m;
  }
  function warnUnknown(key) { if (!warned.has(key)) { warned.add(key); console.warn('[ctl] unknown control', key); } }
  function notify(key, v, prev, src) {
    const ls = keyListeners.get(key);
    if (ls) for (const fn of [...ls]) { try { fn(v, prev, src); } catch (e) { console.error('[ctl]', key, e); } }
    for (const fn of [...anyListeners]) { try { fn(key, v, prev, src); } catch (e) { console.error('[ctl:any]', key, e); } }
  }
  DJ.ctl = {
    define,
    has: (key) => defs.has(key),
    meta: (key) => defs.get(key),
    keys: (prefix = '') => [...defs.keys()].filter((k) => k.startsWith(prefix)),
    get(key) {
      if (!defs.has(key)) { warnUnknown(key); return 0; }
      return vals.get(key);
    },
    set(key, v, src) {
      const m = defs.get(key);
      if (!m) { warnUnknown(key); return; }
      v = +v;
      if (!isFinite(v)) return;
      if (m.type === 'enum' || m.type === 'toggle') v = Math.round(v);
      v = U.clamp(v, m.min, m.max);
      const prev = vals.get(key);
      if (prev === v && m.type !== 'button' && m.type !== 'impulse') return;
      vals.set(key, v);
      notify(key, v, prev, src);
    },
    toggle(key, src) { DJ.ctl.set(key, DJ.ctl.get(key) ? 0 : 1, src); },
    press(key, vel = 1, src) { DJ.ctl.set(key, vel > 0 ? vel : 1, src); },
    release(key, src) { DJ.ctl.set(key, 0, src); },
    reset(key, src) { const m = defs.get(key); if (m) DJ.ctl.set(key, m.def, src); },
    /** normalized 0..1 (knob/enum/toggle); for unbounded returns raw */
    norm(key) {
      const m = defs.get(key); if (!m) return 0;
      if (!isFinite(m.min) || !isFinite(m.max) || m.max === m.min) return vals.get(key);
      return (vals.get(key) - m.min) / (m.max - m.min);
    },
    setNorm(key, v01, src) {
      const m = defs.get(key); if (!m) { warnUnknown(key); return; }
      DJ.ctl.set(key, m.min + U.clamp(v01, 0, 1) * (m.max - m.min), src);
    },
    on(key, fn) {
      if (!keyListeners.has(key)) keyListeners.set(key, new Set());
      keyListeners.get(key).add(fn);
      return () => keyListeners.get(key).delete(fn);
    },
    onAny(fn) { anyListeners.add(fn); return () => anyListeners.delete(fn); },
    /** snapshot of all non-state, non-button values (for persistence) */
    snapshot() {
      const o = {};
      for (const [k, m] of defs) if (m.persist) o[k] = vals.get(k);
      return o;
    },
    restore(o) { for (const k in o || {}) if (defs.has(k)) DJ.ctl.set(k, o[k], 'restore'); },
  };

  /* ---- Control definitions (the complete list; see SPEC.md §5) ---- */
  const B = (label, help, x) => Object.assign({ type: 'button', label, help }, x);
  const I = (label, help, x) => Object.assign({ type: 'impulse', label, help, def: 0 }, x);
  const T = (label, def, help, x) => Object.assign({ type: 'toggle', label, def, help, persist: true }, x);
  const K = (label, def, help, x) => Object.assign({ type: 'knob', label, def, help, persist: true }, x);
  const E = (label, options, def, help, x) => Object.assign({ type: 'enum', label, options, def, help, persist: true }, x);
  const S = (label, def, help, x) => Object.assign({ type: 'state', label, def, help }, x);
  const V = (label, def, help, x) => Object.assign({ type: 'value', label, def, help }, x);

  for (const n of DJ.DECKS) {
    const d = (k, m) => define('d' + n + '.' + k, m);
    d('play', B('PLAY/PAUSE', 'Start or pause the track. SHIFT: stutter — jump back to the cue point and keep playing.'));
    d('cue', B('CUE', 'Paused: set the cue point here (or hold to preview from it). Playing: jump back to the cue point and stop. SHIFT: jump to the track start.'));
    d('sync', B('SYNC', 'Match this deck\'s tempo and beats to the master deck. Press again to turn sync off. SHIFT: make this deck the tempo master.'));
    d('tempo', K('TEMPO', 0, 'Tempo fader. Pull down to speed up, push up to slow down (like turntables). Double-click resets to 0%.', { min: -1, max: 1 }));
    d('tempo_range', E('TEMPO RANGE', DJ.TEMPO_RANGES.map((r) => '±' + r + '%'), 1, 'How far the tempo fader can change the speed.'));
    d('keylock', T('KEY LOCK', 1, 'Keep the musical key the same when you change tempo (master tempo).'));
    d('slip', T('SLIP', 0, 'Slip mode: while you scratch, loop or jump, the track keeps running silently underneath and picks back up where it would have been.'));
    d('vinyl', T('VINYL', 1, 'Vinyl mode: touching the top of the jog wheel holds and scratches the record. Off: the jog only bends the pitch.'));
    d('censor', B('CENSOR', 'Hold to play the track backwards; it resumes in time when released. SHIFT: reverse play on/off.'));
    d('reverse', T('REVERSE', 0, 'Reverse playback.', { persist: false }));
    d('jog_touch', B('JOG', 'Top of the jog wheel touched (scratch / hold).'));
    d('bend_up', B('BEND +', 'Temporarily speed up to nudge the beats forward.'));
    d('bend_down', B('BEND −', 'Temporarily slow down to nudge the beats back.'));
    for (let p = 1; p <= 8; p++) d('pad' + p, B('PAD ' + p, 'Performance pad ' + p + ' — what it does depends on the pad mode.'));
    for (let m = 1; m <= 4; m++) d('mode' + m, B(DJ.PAD_MODES[m - 1], 'Pad mode: ' + DJ.PAD_MODES[m - 1] + '. SHIFT: ' + DJ.PAD_MODES[m + 3] + '.'));
    d('padmode', E('PAD MODE', DJ.PAD_MODES, 0, 'Current performance pad mode.'));
    d('pad_prev', B('PARAMETER ◄', 'Pad parameter down (smaller roll sizes, previous sampler bank, shorter slicer).'));
    d('pad_next', B('PARAMETER ►', 'Pad parameter up (bigger roll sizes, next sampler bank, longer slicer).'));
    d('pad_param', S('PARAM', 0, 'Pad parameter page (mode dependent).'));
    d('loop_in', B('LOOP IN', 'Set the loop start. SHIFT: 4-beat loop from here.'));
    d('loop_out', B('LOOP OUT', 'Set the loop end and start looping.'));
    d('reloop', B('RELOOP/EXIT', 'Leave the loop, or jump back into the last loop.'));
    d('loop_halve', B('LOOP 1/2X', 'Halve the loop length. SHIFT: beat jump back.'));
    d('loop_double', B('LOOP 2X', 'Double the loop length. SHIFT: beat jump forward.'));
    d('autoloop', B('AUTO LOOP', 'Start a loop of the selected beat length on the beat, or exit the loop.'));
    d('beatjump_back', B('JUMP ◄', 'Jump back by the loop length in beats.'));
    d('beatjump_fwd', B('JUMP ►', 'Jump forward by the loop length in beats.'));
    d('needle', V('NEEDLE SEARCH', -1, 'Touch strip: jump to a point in the track (while paused, or with SHIFT while playing). -1 = not touched.', { min: -1, max: 1 }));
    d('load', B('LOAD', 'Load the selected library track onto this deck.'));
    d('grid_adjust', B('GRID ADJUST', 'Hold and turn the jog wheel to stretch the beat grid (fix the BPM).'));
    d('grid_slide', B('GRID SLIDE', 'Hold and turn the jog wheel to slide the beat grid onto the beat.'));
    // states written by the engine
    d('loaded', S('LOADED', 0, 'A track is loaded.'));
    d('playing', S('PLAYING', 0, 'The deck is playing.'));
    d('play_led', S('PLAY LED', 0, '0 off, 1 on, 2 blinking.'));
    d('cue_led', S('CUE LED', 0, '0 off, 1 on, 2 blinking.'));
    d('sync_enabled', S('SYNC ON', 0, 'Sync is on.'));
    d('master', S('MASTER', 0, 'This deck is the tempo master.'));
    d('rate', S('RATE', 1, 'Current speed ratio (1 = original).'));
    d('bpm', S('BPM', 0, 'Current BPM.'));
    d('loop_enabled', S('LOOP', 0, 'A loop is active.'));
    d('loop_beats', S('LOOP BEATS', 4, 'Current auto-loop length in beats.'));
    d('slip_active', S('SLIP ACTIVE', 0, 'Slip is currently holding a ghost position.'));
  }
  define('L.shift', B('SHIFT', 'Hold for the second function of the left deck\'s buttons (printed below them).'));
  define('R.shift', B('SHIFT', 'Hold for the second function of the right deck\'s buttons (printed below them).'));
  define('L.deck', V('DECK 1/3', 1, 'Which deck the left side controls.', { min: 1, max: 3, persist: true }));
  define('R.deck', V('DECK 2/4', 2, 'Which deck the right side controls.', { min: 2, max: 4, persist: true }));

  for (const c of DJ.CHANNELS) {
    const ch = (k, m) => define('ch' + c + '.' + k, m);
    ch('input', E('INPUT', DJ.INPUTS, 0, 'Channel source: the deck, or the Beat Lab drum machine.'));
    ch('trim', K('TRIM', 0.5, 'Input gain. Set so the channel meter peaks in the orange.'));
    ch('hi', K('HI', 0.5, 'High EQ (hats, vocals air). Full left kills it.'));
    ch('mid', K('MID', 0.5, 'Mid EQ (vocals, synths). Full left kills it.'));
    ch('low', K('LOW', 0.5, 'Low EQ (kick and bass). Cut the bass of one track while you bring in the other.'));
    ch('color', K('COLOR', 0.5, 'Sound colour FX amount (Echo, Jet, Pitch or Filter). Centre is off; left and right sweep different ways.'));
    ch('pfl', T('CUE', 0, 'Send this channel to your headphones so you can prepare it before the crowd hears it.'));
    ch('fader', K('CH FADER', 0.85, 'Channel volume.'));
    ch('xf_assign', E('X-FADER ASSIGN', DJ.XF_ASSIGN, c === 1 || c === 3 ? 0 : 2, 'Which side of the crossfader this channel sits on (THRU bypasses it).'));
    ch('fx1', T('FX1', c === 1 ? 1 : 0, 'Route this channel through FX unit 1.'));
    ch('fx2', T('FX2', c === 2 ? 1 : 0, 'Route this channel through FX unit 2.'));
  }

  define('mix.xfader', K('CROSSFADER', 0.5, 'Blend between the A side (left) and B side (right).'));
  define('mix.xf_curve', K('X-FADER CURVE', 0.3, 'Left: smooth long blend. Right: sharp cut for scratching.'));
  define('mix.fader_curve', K('CH FADER CURVE', 0.5, 'How quickly channel faders come up.'));
  define('mix.master', K('MASTER LEVEL', 0.8, 'Main output volume.'));
  define('mix.booth', K('BOOTH LEVEL', 0.7, 'Booth monitor output volume (choose a booth output in Settings).'));
  define('mix.hp_mix', K('HEADPHONES MIX', 0.3, 'Left: hear only the cued channels. Right: hear the master mix.'));
  define('mix.hp_level', K('HEADPHONES LEVEL', 0.7, 'Headphone volume.'));
  define('mix.master_cue', T('MASTER CUE', 0, 'Send the master mix to your headphones.'));
  define('mix.split_cue', T('SPLIT CUE', 0, 'One-output mode: master in the left ear, cue in the right ear. Use when you only have one pair of outputs.'));
  define('mix.color_fx', E('SOUND COLOR FX', DJ.COLOR_FX, 3, 'Which effect the COLOR knobs control.'));
  define('mix.color_param', K('COLOR PARAMETER', 0.5, 'Adjusts the selected sound colour effect (resonance / feedback / depth).'));
  define('mix.color_echo', B('ECHO', 'Sound colour FX: echo.'));
  define('mix.color_jet', B('JET', 'Sound colour FX: jet flanger.'));
  define('mix.color_pitch', B('PITCH', 'Sound colour FX: pitch shift.'));
  define('mix.color_filter', B('FILTER', 'Sound colour FX: filter (left low-pass, right high-pass).'));
  define('mix.sampler_vol', K('SAMPLER VOLUME', 0.8, 'Volume of the sampler pads.'));
  define('mix.sampler_cue', T('SAMPLER CUE', 0, 'Hear the sampler in your headphones.'));
  define('mix.osc_noise', B('NOISE', 'Oscillator: white-noise sweep. Hold to sustain.'));
  define('mix.osc_siren', B('SIREN', 'Oscillator: siren. Hold to sustain.'));
  define('mix.osc_horn', B('HORN', 'Oscillator: air horn. Hold to sustain.'));
  define('mix.osc_laser', B('LASER', 'Oscillator: laser zap. Hold to sustain.'));
  define('mix.osc_vol', K('OSC VOLUME', 0.6, 'Oscillator volume.'));
  define('mix.osc_param', K('OSC PARAMETER', 0.5, 'Oscillator tone / pitch.'));
  define('mix.mic_on', T('MIC', 0, 'Microphone on (asks for microphone permission).', { persist: false }));
  define('mix.mic_level', K('MIC LEVEL', 0.6, 'Microphone volume.'));
  define('mix.mic_hi', K('MIC HI', 0.5, 'Microphone treble.'));
  define('mix.mic_low', K('MIC LOW', 0.5, 'Microphone bass.'));
  define('mix.rec', B('REC', 'Record your mix. Press again to stop and save.'));
  define('mix.recording', S('RECORDING', 0, 'Recording in progress.'));
  define('mix.limiter', T('LIMITER', 1, 'Master limiter so the mix never clips.'));

  for (const u of [1, 2]) {
    const fx = (k, m) => define('fx' + u + '.' + k, m);
    const deft = u === 1 ? [0, 2, 6] : [4, 5, 9];
    for (let s = 1; s <= 3; s++) {
      fx('on' + s, T('FX ' + u + '-' + s + ' ON', 0, 'Turn effect ' + s + ' of FX unit ' + u + ' on/off. SHIFT: choose the next effect type.', { persist: false }));
      fx('lvl' + s, K('FX ' + u + '-' + s, 0.5, 'Depth / amount of effect ' + s + '.'));
      fx('type' + s, E('FX TYPE', DJ.FX_TYPES, deft[s - 1], 'Effect type of slot ' + s + '.'));
    }
    fx('beats', E('BEATS', DJ.FX_BEAT_LABELS, 4, 'Effect timing in beats (echo length, LFO speed, gate rate).'));
    fx('tap', B('TAP', 'Tap the tempo for the effects. Hold SHIFT and tap to go back to the master deck tempo.'));
    fx('bpm', S('FX BPM', 0, 'Tempo the effects follow (0 = master deck).'));
  }

  define('lib.browse', I('BROWSE', 'Turn to move through the library.'));
  define('lib.press', B('BROWSE PUSH', 'Push: switch between the folders and the track list.'));
  define('lib.back', B('BACK', 'Back to the folder list. SHIFT: toggle a bigger library view.'));
  define('lib.prepare', B('LOAD PREPARE', 'Add the selected track to the automix queue.'));

  define('g.quantize', T('QUANTIZE', 1, 'Snap cues, loops and jumps to the beat so they always land in time.'));
  define('g.easy', T('EASY MODE', 1, 'Easy mode: auto sync, key lock and auto gain on every load, plus next-track suggestions.'));
  define('g.autogain', T('AUTO GAIN', 1, 'Match loudness between tracks automatically.'));
  define('g.help', T('HELP', 0, 'Help mode: hover or tap any control to see what it does.', { persist: false }));
  define('g.view4', T('4 DECKS', 0, 'Show all four decks on the screen.'));

  define('auto.on', T('AUTOMIX', 0, 'Automix: plays the queue and does the transitions for you.', { persist: false }));
  define('auto.mixnow', B('MIX NOW', 'Start a transition to the other deck right now.'));
  define('auto.style', E('TRANSITION', DJ.AUTOMIX_STYLES, 1, 'How automix blends tracks.'));
  define('auto.beats', E('TRANSITION LENGTH', DJ.AUTOMIX_BEATS.map((b) => b + ' beats'), 2, 'Length of an automix transition.'));
  define('auto.active', S('MIXING', 0, 'A transition is running.'));

  /* ------------------------------------------------------------------ *
   * Shared UI: toast, modal, saveFile
   * ------------------------------------------------------------------ */
  DJ.toast = (msg, opts = {}) => {
    const root = document.getElementById('toasts');
    if (!root) { console.log('[toast]', msg); return; }
    const kind = opts.kind || 'info';
    const el = U.h('div', { class: 'dj-toast dj-toast-' + kind, role: kind === 'error' ? 'alert' : 'status' });
    el.textContent = String(msg);
    root.append(el);
    requestAnimationFrame(() => el.classList.add('in'));
    const ms = opts.ms || (kind === 'error' ? 6000 : 3500);
    setTimeout(() => { el.classList.remove('in'); setTimeout(() => el.remove(), 300); }, ms);
  };

  let modalStack = [];
  DJ.modal = {
    /** open({title, body: Node|string(text), actions:[{label, primary, onClick(close)}], wide, onClose}) */
    open(o) {
      const root = document.getElementById('modal-root') || document.body;
      const close = () => {
        wrap.remove();
        modalStack = modalStack.filter((x) => x !== api);
        document.removeEventListener('keydown', onKey, true);
        if (o.onClose) try { o.onClose(); } catch (e) { console.error(e); }
      };
      const onKey = (e) => { if (e.key === 'Escape' && modalStack[modalStack.length - 1] === api) { e.stopPropagation(); close(); } };
      const body = typeof o.body === 'string' ? U.h('p', { text: o.body }) : o.body;
      const acts = U.h('div', { class: 'dj-modal-actions' },
        ...(o.actions || [{ label: 'Close', primary: true }]).map((a) => U.h('button', {
          class: 'dj-btn' + (a.primary ? ' dj-btn-primary' : ''), type: 'button', text: a.label,
          onclick: () => { const r = a.onClick ? a.onClick(close) : undefined; if (r !== false && !a.keepOpen) close(); },
        })));
      const box = U.h('div', { class: 'dj-modal' + (o.wide ? ' dj-modal-wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': o.title || 'Dialog' },
        U.h('div', { class: 'dj-modal-head' }, U.h('h2', { text: o.title || '' }),
          U.h('button', { class: 'dj-icon-btn', type: 'button', 'aria-label': 'Close', text: '×', onclick: close })),
        U.h('div', { class: 'dj-modal-body' }, body), acts);
      const wrap = U.h('div', { class: 'dj-modal-wrap', onpointerdown: (e) => { if (e.target === wrap) close(); } }, box);
      root.append(wrap);
      document.addEventListener('keydown', onKey, true);
      const f = box.querySelector('input,select,textarea,button.dj-btn-primary'); if (f) setTimeout(() => f.focus(), 30);
      const api = { close, el: box };
      modalStack.push(api);
      return api;
    },
    closeAll() { [...modalStack].forEach((m) => m.close()); },
  };

  /** Save a generated file. Call from a click/key handler.
   *  Inside the claude.ai artifact viewer it uses the `downloads` capability (allowed extensions there
   *  include webm, mp3, json, csv, txt — NOT wav); elsewhere a normal browser download.
   *  Resolves a status string: 'saved' | 'downloaded' | 'declined' | 'rejected_extension' | 'unavailable' | 'failed'.
   *  It shows its own toast for every outcome except 'rejected_extension' (caller should offer another format). */
  DJ.saveFile = async (blob, filename) => {
    if (DJ.env.framed) {
      const dl = await DJ.cap('downloads', 1500);
      if (dl && typeof dl.save === 'function') {
        try {
          await dl.save({ filename, data: blob });
          DJ.toast('Saved ' + filename, { kind: 'ok' });
          return 'saved';
        } catch (e) {
          const code = (e && e.code) || 'unavailable';
          if (code === 'declined') { DJ.toast('Save cancelled'); return 'declined'; }
          if (code === 'rejected_extension' || code === 'extension_not_enabled') return 'rejected_extension';
          if (code === 'rate_limited') { DJ.toast('A save is already waiting for your answer.'); return 'declined'; }
          console.warn('downloads capability failed', e);
          if (DJ.env.sandboxed) { DJ.toast('Saving files is not available in this view.', { kind: 'warn' }); return 'unavailable'; }
        }
      } else if (DJ.env.sandboxed) {
        DJ.toast('Saving files is not available in this view. Open the local version to save.', { kind: 'warn' });
        return 'unavailable';
      }
    }
    try {
      const url = URL.createObjectURL(blob);
      const a = U.h('a', { href: url, download: filename, style: { display: 'none' } });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      return 'downloaded';
    } catch (e) {
      DJ.toast('This browser blocked the download.', { kind: 'error' });
      return 'failed';
    }
  };

  const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
  /** Encode an AudioBuffer as 16-bit PCM WAV Blob. */
  DJ.util.encodeWav = (buf) => {
    const ch = Math.min(2, buf.numberOfChannels), len = buf.length, sr = buf.sampleRate;
    const out = new DataView(new ArrayBuffer(44 + len * ch * 2));
    const ws = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
    ws(0, 'RIFF'); out.setUint32(4, 36 + len * ch * 2, true); ws(8, 'WAVE'); ws(12, 'fmt ');
    out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, ch, true); out.setUint32(24, sr, true);
    out.setUint32(28, sr * ch * 2, true); out.setUint16(32, ch * 2, true); out.setUint16(34, 16, true); ws(36, 'data');
    out.setUint32(40, len * ch * 2, true);
    const data = []; for (let c = 0; c < ch; c++) data.push(buf.getChannelData(c));
    if (LITTLE_ENDIAN) {
      // fast path: write the interleaved samples through an Int16Array view (≈8× faster than DataView calls)
      const pcm = new Int16Array(out.buffer, 44, len * ch);
      const L = data[0], R = ch > 1 ? data[1] : null;
      for (let i = 0, o = 0; i < len; i++) {
        let s = L[i]; s = s > 1 ? 1 : s < -1 ? -1 : s; pcm[o++] = s < 0 ? s * 0x8000 : s * 0x7fff;
        if (R) { s = R[i]; s = s > 1 ? 1 : s < -1 ? -1 : s; pcm[o++] = s < 0 ? s * 0x8000 : s * 0x7fff; }
      }
    } else {
      let o = 44;
      for (let i = 0; i < len; i++) for (let c = 0; c < ch; c++) { const s = Math.max(-1, Math.min(1, data[c][i])); out.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true); o += 2; }
    }
    return new Blob([out], { type: 'audio/wav' });
  };

  /* ------------------------------------------------------------------ *
   * Audio unlock: browsers start audio only after a user gesture.
   * ------------------------------------------------------------------ */
  let unlocked = false;
  const unlock = () => {
    if (unlocked) return;
    if (DJ.engine && typeof DJ.engine.unlock === 'function') {
      unlocked = true;
      Promise.resolve(DJ.engine.unlock()).then(() => DJ.bus.emit('audio:unlocked'), (e) => { unlocked = false; console.warn('unlock failed', e); });
    }
  };
  DJ.unlockAudio = unlock;
  for (const ev of ['pointerdown', 'keydown', 'touchend']) window.addEventListener(ev, unlock, { capture: true, passive: true });
})();
