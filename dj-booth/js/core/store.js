// User settings, persisted to localStorage when it is available.

const KEY = 'afterhours.settings.v1';

export const DEFAULTS = {
  // layout
  deckCount: 4,               // 2 | 4
  view: 'mix',                // 'mix' | 'studio'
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
  midiMappings: {},           // { [controlId]: {type:'cc'|'note', channel, number} }
  showTips: true,
};

let state = { ...DEFAULTS };
try {
  const raw = localStorage.getItem(KEY);
  if (raw) state = { ...DEFAULTS, ...JSON.parse(raw) };
} catch (e) { /* storage unavailable: run with defaults */ }

const subs = new Map();
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { } };

export const settings = {
  get: k => state[k],
  all: () => ({ ...state }),
  set(k, v) {
    if (state[k] === v) return;
    state[k] = v; save();
    for (const key of [k, '*']) subs.get(key)?.forEach(fn => { try { fn(v, k); } catch (e) { console.error(e); } });
  },
  /** on('quantize', fn) or on('*', fn). fn(value, key). Returns unsubscribe. */
  on(k, fn) {
    if (!subs.has(k)) subs.set(k, new Set());
    subs.get(k).add(fn);
    return () => subs.get(k).delete(fn);
  },
  reset() { for (const k of Object.keys(DEFAULTS)) settings.set(k, DEFAULTS[k]); },
};
