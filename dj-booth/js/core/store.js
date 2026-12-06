// User settings, persisted to localStorage when it is available.
//
// Hardened: every value is validated against SCHEMA on load and on set (bad values are
// clamped or replaced by the default; unknown keys are rejected), the stored blob carries a
// schema version with migrations, and storage that throws (private mode, quota full,
// disabled) never breaks the app: settings keep working in memory and we warn once.

const KEY = 'afterhours.settings.v1';
export const SCHEMA_VERSION = 2;

export const DEFAULTS = {
  // layout
  deckCount: 4,               // 2 | 4
  view: 'mix',                // 'mix' | 'studio' | 'pads'
  skill: 'pro',               // deck tier: 'noob' | 'starter' | 'pro' | 'best'
  tutorialsDone: {},          // { [tier]: true } once that tier's tutorial is finished or skipped
  automixBars: 16,            // AutoMix transition length in bars
  edmPack: '',                // last EDM pad pack id ('' = first pack)
  // waveforms
  waveformStyle: 'rgb',       // 'rgb' (3-band blended) | '3band' (stacked lows/mids/highs) | 'blue'
  waveformZoom: 8,            // beats visible either side of the playhead... total visible = 2 * zoom beats
  showPhaseMeter: true,
  keyNotation: 'camelot',     // 'camelot' | 'musical'
  // playback
  keylockDefault: true,
  quantize: true,
  quantizeBeats: 1,           // 1/4, 1/2, 1, 4 ...
  syncMode: 'beat',           // 'beat' (tempo + phase) | 'tempo'
  tempoRange: 10,             // 6 | 10 | 16 | 50 (percent)
  jogMode: 'vinyl',           // 'vinyl' (touching the top scratches) | 'cdj' (always nudges)
  loadLock: true,             // refuse to load onto a playing deck
  beatJumpSize: 4,            // beats
  autoCue: true,              // put the cue point at the first beat on load
  // mixer
  eqMode: 'eq',               // 'eq' (-26..+6 dB) | 'isolator' (full kill)
  xfCurve: 'smooth',          // 'smooth' | 'linear' | 'sharp' | 'cut'
  chFaderCurve: 'log',        // 'log' | 'linear'
  autoGain: true,
  masterLimiter: true,
  cueMix: 0.5,                // 0 = cue only, 1 = master only (headphones)
  splitCue: false,            // headphones: cue in left ear, master in right
  // studio
  studioBpm: 124,
  synthPreset: 'Keys',
  // misc
  midiMappings: {},
  keyMappings: {},            // { 'Shift+KeyR': {id: controlId, action:'press'|'up'|'down'|'set'|'toggle', step, value} }           // { [controlId]: {type:'cc'|'note', channel, number} }
  showTips: true,
};

// Allowed values. enum: one of; num: finite, clamped; bool; str: string up to max chars; map: validator.
const SCHEMA = {
  deckCount: { enum: [2, 4] },
  view: { enum: ['mix', 'studio', 'pads'] },
  skill: { enum: ['noob', 'starter', 'pro', 'best'] },
  tutorialsDone: { map: v => validFlags(v, ['noob', 'starter', 'pro', 'best', 'edmpad', 'studio']) },
  automixBars: { enum: [4, 8, 16, 32] },
  edmPack: { str: 40 },
  waveformStyle: { enum: ['rgb', '3band', 'blue'] },
  waveformZoom: { enum: [2, 4, 8, 16, 32] },
  showPhaseMeter: { bool: true },
  keyNotation: { enum: ['camelot', 'musical'] },
  keylockDefault: { bool: true },
  quantize: { bool: true },
  quantizeBeats: { enum: [0.125, 0.25, 0.5, 1, 2, 4] },
  syncMode: { enum: ['beat', 'tempo'] },
  tempoRange: { enum: [6, 10, 16, 50] },
  jogMode: { enum: ['vinyl', 'cdj'] },
  loadLock: { bool: true },
  beatJumpSize: { enum: [1, 2, 4, 8, 16, 32] },
  autoCue: { bool: true },
  eqMode: { enum: ['eq', 'isolator'] },
  xfCurve: { enum: ['smooth', 'linear', 'sharp', 'cut'] },
  chFaderCurve: { enum: ['log', 'linear'] },
  autoGain: { bool: true },
  masterLimiter: { bool: true },
  cueMix: { num: [0, 1] },
  splitCue: { bool: true },
  studioBpm: { num: [40, 300] },
  synthPreset: { str: 40 },
  midiMappings: { map: v => validMappings(v) },
  keyMappings: { map: v => validKeyMappings(v) },
  showTips: { bool: true },
};

const MAX_MAPPINGS = 512;

const KEY_ACTIONS = ['press', 'up', 'down', 'set', 'toggle'];
const COMBO_RE = /^(Ctrl\+)?(Alt\+)?(Shift\+)?(Meta\+)?[A-Za-z0-9]{1,20}$/;

/** {combo: {id, action, step 0..1, value 0..1}} for user keyboard shortcuts; drops anything malformed. */
export function validKeyMappings(v) {
  const out = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  let n = 0;
  for (const [combo, m] of Object.entries(v)) {
    if (n >= 256) break;
    if (typeof combo !== 'string' || !COMBO_RE.test(combo) || !m || typeof m !== 'object') continue;
    if (typeof m.id !== 'string' || !m.id || m.id.length > 80 || /[\u0000-\u001f]/.test(m.id)) continue;
    if (!KEY_ACTIONS.includes(m.action)) continue;
    const step = Number(m.step), value = Number(m.value);
    out[combo] = { id: m.id, action: m.action, step: Number.isFinite(step) ? Math.min(1, Math.max(0.001, step)) : 0.05, value: Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.5 };
    n++;
  }
  return out;
}

/** {key: true} restricted to the allowed keys; anything else is dropped. */
export function validFlags(v, keys) {
  const out = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const k of keys) if (v[k] === true) out[k] = true;
  return out;
}

/** {id: {type:'cc'|'note', channel 0-15, number 0-127}}: drops anything malformed. */
export function validMappings(v) {
  const out = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  let n = 0;
  for (const [id, m] of Object.entries(v)) {
    if (n >= MAX_MAPPINGS) break;
    if (typeof id !== 'string' || !id || id.length > 80 || /[\u0000-\u001f]/.test(id)) continue;
    if (!m || typeof m !== 'object') continue;
    const type = m.type === 'cc' ? 'cc' : m.type === 'note' ? 'note' : null;
    const ch = Number(m.channel), num = Number(m.number);
    if (!type || !Number.isInteger(ch) || ch < 0 || ch > 15 || !Number.isInteger(num) || num < 0 || num > 127) continue;
    out[id] = { type, channel: ch, number: num };
    n++;
  }
  return out;
}

/** Validate one value. Returns {ok, value}; ok=false means "use the default / reject". */
export function validate(k, v) {
  const s = SCHEMA[k];
  if (!s) return { ok: false, value: undefined };
  if (s.enum) {
    let x = v;
    if (typeof DEFAULTS[k] === 'number' && typeof v === 'string' && v.trim() !== '') x = Number(v);
    return s.enum.includes(x) ? { ok: true, value: x } : { ok: false, value: DEFAULTS[k] };
  }
  if (s.bool) {
    if (typeof v === 'boolean') return { ok: true, value: v };
    if (v === 0 || v === 1 || v === 'true' || v === 'false') return { ok: true, value: v === 1 || v === 'true' };
    return { ok: false, value: DEFAULTS[k] };
  }
  if (s.num) {
    const x = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
    if (typeof x !== 'number' || !Number.isFinite(x)) return { ok: false, value: DEFAULTS[k] };
    return { ok: true, value: Math.min(s.num[1], Math.max(s.num[0], x)) };
  }
  if (s.str) return typeof v === 'string' && v.length <= s.str ? { ok: true, value: v } : { ok: false, value: DEFAULTS[k] };
  if (s.map) return { ok: true, value: s.map(v) };
  return { ok: false, value: DEFAULTS[k] };
}

// ------------------------------------------------------------------ storage (never throws)

let storageOk = true, warned = false;
const warn = msg => {
  if (warned) return;
  warned = true;
  console.warn('[settings]', msg);
  // bus is imported lazily so this module stays dependency-light and loads first.
  // Delayed: this can run before the toast UI is mounted (the module loads first).
  import('./bus.js').then(({ toast }) => setTimeout(() => toast('Settings cannot be saved in this browser right now (storage is full or blocked). They will last until you close the page.', 'warn'), 2500)).catch(() => {});
};
function readRaw() {
  try { return localStorage.getItem(KEY); } catch (e) { storageOk = false; warn('localStorage unavailable: ' + e.message); return null; }
}
function writeRaw(s) {
  try { localStorage.setItem(KEY, s); storageOk = true; return true; } catch (e) { storageOk = false; warn('could not save settings: ' + e.message); return false; }
}

/** Old blobs → current shape. v1 had no version field (a flat settings object). */
function migrate(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  let ver = Number.isInteger(obj.__v) ? obj.__v : 1;
  let data = ver >= 2 ? obj.data : obj;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  if (ver < 2) {
    // v1 → v2: tempoRange was stored as a string by an early settings dialog; deckCount as '2'/'4'.
    data = { ...data };
    ver = 2;
  }
  return data;
}

function loadState() {
  const st = { ...DEFAULTS, midiMappings: {} };
  const raw = readRaw();
  if (!raw) return st;
  let parsed;
  try { parsed = JSON.parse(raw); } catch (e) { console.warn('[settings] stored settings were corrupt; using defaults'); return st; }
  const data = migrate(parsed);
  for (const k of Object.keys(DEFAULTS)) {
    if (!(k in data)) continue;
    const r = validate(k, data[k]);
    st[k] = r.ok ? r.value : DEFAULTS[k];
    if (!r.ok) console.warn(`[settings] ${k}: ignored invalid stored value`, data[k]);
  }
  return st;
}

let state = loadState();
const subs = new Map();
const save = () => writeRaw(JSON.stringify({ __v: SCHEMA_VERSION, data: state }));

export const settings = {
  get: k => state[k],
  all: () => ({ ...state }),
  /** Validated set. Unknown keys and invalid values are rejected (returns false). */
  set(k, v) {
    if (!Object.prototype.hasOwnProperty.call(DEFAULTS, k)) { console.warn(`[settings] unknown key "${k}" rejected`); return false; }
    const r = validate(k, v);
    if (!r.ok) { console.warn(`[settings] invalid value for ${k} rejected`, v); return false; }
    v = r.value;
    if (state[k] === v) return true;
    state[k] = v; save();
    for (const key of [k, '*']) subs.get(key)?.forEach(fn => { try { fn(v, k); } catch (e) { console.error(e); } });
    return true;
  },
  /** on('quantize', fn) or on('*', fn). fn(value, key). Returns unsubscribe. */
  on(k, fn) {
    if (!subs.has(k)) subs.set(k, new Set());
    subs.get(k).add(fn);
    return () => subs.get(k).delete(fn);
  },
  reset() { for (const k of Object.keys(DEFAULTS)) settings.set(k, (k === 'midiMappings' || k === 'keyMappings' || k === 'tutorialsDone') ? {} : DEFAULTS[k]); },
  /** false while localStorage refuses writes (settings live in memory only). */
  get persistent() { return storageOk; },
  /** Remove the stored blob (used by "Start fresh"). In-memory values are left alone. */
  clearStored() { try { localStorage.removeItem(KEY); } catch (e) { /* ignore */ } },
  KEY,
};
