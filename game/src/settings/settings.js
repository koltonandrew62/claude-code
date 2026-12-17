// Settings service (owned by S1): validated get/set over ctx.state.settings,
// quality-preset cascade, key rebinding with conflict handling, migration of
// saved data, persistence and 'settings:changed' events.
//
// Headless-safe: no DOM. Persists through core/persist.js unless ctx.headless.
//
// Quality presets
//   Every preset-driven key (PRESET_KEYS) whose value differs from the current
//   preset is listed in state.settings.customized. Selecting a new preset applies
//   its values to every preset key the player has NOT customised; customised keys
//   keep their value (and drop off the list if they happen to match the new
//   preset). customized.length > 0 is the "custom" indicator. To discard
//   customisations use applyPreset(name, { keepCustom: false }) or reset('graphics').
//
// Bindings
//   state.settings.bindings is null (all defaults) or a sparse map
//   { action: [code|null, ...] } holding only actions that differ from
//   DEFAULT_BINDINGS. Slots keep their position (null = empty slot); input gets
//   compacted arrays via ctx.input.setBindings. A code belongs to one action.
//   rebind() conflict policy (opts.policy):
//     'swap'   (default) the other action receives the slot's previous code
//              (or loses the key when the slot was empty),
//     'clear'  the other action simply loses the key,
//     'reject' nothing changes; returns { ok: false, reason: 'conflict', conflict }
//              so the UI can ask "F is used by Interact. Replace?" and retry.
//   Escape can only be bound to pause; OS/browser keys (Meta, F5, F11, F12,
//   ContextMenu) cannot be bound.
//
// Events: 'settings:changed' { key, value } once per changed key, emitted after
// the whole change (including cascades) is written. Extra fields: source
// ('preset'|'reset'|'restore') on cascades, actions on key 'bindings'. Setting a
// key to its current value emits nothing.
import {
  SETTINGS_SCHEMA, SETTINGS_CATEGORIES, SETTINGS_VERSION, QUALITY_PRESETS, PRESET_KEYS, BINDING_SLOTS,
  defaultSettings, schemaEntry, schemaFor, coerceValue, formatValue,
} from './schema.js';
import { DEFAULT_BINDINGS, ACTIONS } from '../core/input.js';
import { savePersisted } from '../core/persist.js';

export { QUALITY_PRESETS, PRESET_KEYS, BINDING_SLOTS };

/** Codes the browser/OS keeps for itself; binding them would break the game or the page. */
export const RESERVED_CODES = Object.freeze(['MetaLeft', 'MetaRight', 'OSLeft', 'OSRight', 'ContextMenu', 'F5', 'F11', 'F12']);

const CODE_RE = /^[A-Za-z][A-Za-z0-9]{0,31}$/;
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const same = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 1e-9 : JSON.stringify(a) === JSON.stringify(b));

// ------------------------------------------------------------------ bindings (pure)

export function isValidCode(code) {
  return typeof code === 'string' && CODE_RE.test(code);
}

/** True when `code` may not be bound to `action` (Escape is pause-only). */
export function isReservedCode(code, action) {
  if (code === 'Escape') return action !== 'pause';
  return RESERVED_CODES.includes(code);
}

function trimSlots(slots) {
  const out = [...slots];
  while (out.length && !out[out.length - 1]) out.pop();
  return out.map((c) => c || null);
}

function padSlots(slots, n = BINDING_SLOTS) {
  const out = [...slots];
  while (out.length < n) out.push(null);
  return out;
}

function cleanSlots(raw, action) {
  const seen = new Set();
  const out = raw.slice(0, BINDING_SLOTS).map((c) => {
    if (!isValidCode(c) || isReservedCode(c, action) || seen.has(c)) return null;
    seen.add(c);
    return c;
  });
  return trimSlots(out);
}

/** Every action -> slot array (trailing empties trimmed, inner empties null). */
export function effectiveBindings(bindings) {
  const out = {};
  for (const a of ACTIONS) {
    const v = bindings && Array.isArray(bindings[a]) ? bindings[a] : DEFAULT_BINDINGS[a];
    out[a] = trimSlots(v || []);
  }
  return out;
}

/** Sparse map of actions that differ from DEFAULT_BINDINGS, or null when none do. */
export function normalizeBindings(eff) {
  const out = {};
  for (const a of ACTIONS) {
    const slots = trimSlots(eff[a] || []);
    if (!same(slots, DEFAULT_BINDINGS[a] || [])) out[a] = slots;
  }
  return Object.keys(out).length ? out : null;
}

/** Full action -> codes[] map with empty slots removed, ready for input.setBindings. */
export function compactBindings(bindings) {
  const eff = effectiveBindings(bindings);
  const out = {};
  for (const a of ACTIONS) out[a] = eff[a].filter(Boolean);
  return out;
}

/**
 * Clean a saved bindings map: drops unknown actions, invalid/reserved codes and
 * duplicates. When two actions claim one code, the player's customised action
 * keeps it and the default one loses it.
 */
export function sanitizeBindings(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const eff = effectiveBindings(null);
  const custom = [];
  for (const a of ACTIONS) {
    if (!Object.prototype.hasOwnProperty.call(raw, a) || !Array.isArray(raw[a])) continue;
    eff[a] = cleanSlots(raw[a], a);
    custom.push(a);
  }
  const owner = new Set();
  for (const a of [...custom, ...ACTIONS.filter((x) => !custom.includes(x))]) {
    eff[a] = trimSlots(eff[a].map((c) => {
      if (!c || owner.has(c)) return null;
      owner.add(c);
      return c;
    }));
  }
  return normalizeBindings(eff);
}

const NAMED_CODES = {
  Space: 'Space', Enter: 'Enter', Tab: 'Tab', Escape: 'Esc', Backspace: 'Backspace', CapsLock: 'Caps Lock',
  ShiftLeft: 'Left Shift', ShiftRight: 'Right Shift', ControlLeft: 'Left Ctrl', ControlRight: 'Right Ctrl',
  AltLeft: 'Left Alt', AltRight: 'Right Alt', MetaLeft: 'Left Meta', MetaRight: 'Right Meta', ContextMenu: 'Menu',
  ArrowUp: 'Up Arrow', ArrowDown: 'Down Arrow', ArrowLeft: 'Left Arrow', ArrowRight: 'Right Arrow',
  Insert: 'Insert', Delete: 'Delete', Home: 'Home', End: 'End', PageUp: 'Page Up', PageDown: 'Page Down',
  PrintScreen: 'Print Screen', ScrollLock: 'Scroll Lock', Pause: 'Pause', NumLock: 'Num Lock',
  Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', IntlBackslash: '\\',
  Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
  NumpadAdd: 'Num +', NumpadSubtract: 'Num -', NumpadMultiply: 'Num *', NumpadDivide: 'Num /',
  NumpadDecimal: 'Num .', NumpadEnter: 'Num Enter', NumpadEqual: 'Num =',
  WheelUp: 'Wheel Up', WheelDown: 'Wheel Down',
};
// DOM button index -> conventional name (left = Mouse 1, right = Mouse 2, middle = Mouse 3).
const MOUSE_NAMES = ['Mouse 1', 'Mouse 3', 'Mouse 2', 'Mouse 4', 'Mouse 5'];
const LAYOUT_CODE = /^(Key[A-Z]|Digit\d|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|IntlBackslash|Semicolon|Quote|Comma|Period|Slash)$/;

/**
 * Human label for an input code: 'KeyF' -> 'F', 'Mouse0' -> 'Mouse 1',
 * 'ShiftLeft' -> 'Left Shift', 'Digit1' -> '1', '' -> 'Unbound'.
 * `layout` (optional) is a Map-like code -> character table such as the one from
 * navigator.keyboard.getLayoutMap(), so AZERTY players see their own keys.
 */
export function bindingLabel(code, layout = null) {
  if (!code) return 'Unbound';
  if (layout && LAYOUT_CODE.test(code)) {
    try { const ch = layout.get?.(code); if (typeof ch === 'string' && ch.trim()) return ch.toUpperCase(); } catch {}
  }
  if (NAMED_CODES[code]) return NAMED_CODES[code];
  let m;
  if ((m = /^Key([A-Z])$/.exec(code))) return m[1];
  if ((m = /^Digit(\d)$/.exec(code))) return m[1];
  if ((m = /^Numpad(\d)$/.exec(code))) return `Num ${m[1]}`;
  if ((m = /^F(\d{1,2})$/.exec(code))) return `F${m[1]}`;
  if ((m = /^Mouse(\d+)$/.exec(code))) { const i = Number(m[1]); return MOUSE_NAMES[i] || `Mouse ${i + 1}`; }
  return code.replace(/([a-z])([A-Z0-9])/g, '$1 $2');
}

// ------------------------------------------------------------------ presets / migration (pure)

/** Preset keys whose value differs from the settings' current quality preset. */
export function computeCustomized(settings) {
  const preset = QUALITY_PRESETS[settings.quality];
  if (!preset) return [];
  return PRESET_KEYS.filter((k) => !same(settings[k], preset[k]));
}

/**
 * Bring any saved settings object up to the current schema: unknown keys are
 * dropped, missing or invalid ones take their default, ranges are clamped,
 * bindings sanitised and the customized list recomputed. Never throws.
 */
export function migrateSettings(saved) {
  const out = defaultSettings();
  const src = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  for (const row of SETTINGS_SCHEMA) {
    if (row.type === 'keybind' || !Object.prototype.hasOwnProperty.call(src, row.key)) continue;
    const c = coerceValue(row, src[row.key]);
    if (c.ok) out[row.key] = c.value;
  }
  out.bindings = sanitizeBindings(src.bindings);
  out.customized = computeCustomized(out);
  return out;
}

function replaceContents(target, source) {
  for (const k of Object.keys(target)) if (!(k in source)) delete target[k];
  Object.assign(target, source);
  return target;
}

// ------------------------------------------------------------------ service

export function createSettingsService(ctx) {
  if (!ctx.state.settings || typeof ctx.state.settings !== 'object') ctx.state.settings = defaultSettings();
  const S = () => ctx.state.settings;
  const warn = (msg) => console.warn(`[settings] ${msg}`);
  let layout = null;
  let committed = null;

  const emit = (c) => ctx.events?.emit?.('settings:changed', { key: c.key, value: c.value, ...c.extra });
  const applyInput = () => ctx.input?.setBindings?.(compactBindings(S().bindings));

  function persist() {
    committed = clone(S());
    if (!ctx.headless) savePersisted(ctx.state);
  }

  // Writes are staged into `ch`, then flush() persists once and emits in order.
  function write(key, value, ch, extra) {
    if (same(S()[key], value)) return false;
    S()[key] = value;
    ch.push({ key, value, extra });
    return true;
  }

  function updateCustomized(ch) {
    const next = computeCustomized(S());
    write('customized', next, ch);
  }

  function writeBindings(next, ch, actions) {
    const norm = next ? normalizeBindings(effectiveBindings(next)) : null;
    if (same(S().bindings ?? null, norm)) return false;
    S().bindings = norm;
    ch.push({ key: 'bindings', value: norm, extra: { actions: actions || ACTIONS.slice() } });
    return true;
  }

  function flush(ch) {
    if (!ch.length) return;
    if (ch.some((c) => c.key === 'bindings')) applyInput();
    persist();
    for (const c of ch) emit(c);
  }

  function applyQuality(name, ch, { keepCustom = true } = {}) {
    const row = schemaEntry('quality');
    const c = coerceValue(row, name);
    if (!c.ok) { warn(c.reason); return false; }
    const keep = keepCustom ? computeCustomized(S()) : [];
    write('quality', c.value, ch);
    const preset = QUALITY_PRESETS[c.value];
    for (const k of PRESET_KEYS) if (!keep.includes(k)) write(k, preset[k], ch, { source: 'preset' });
    updateCustomized(ch);
    return true;
  }

  function setActionCodes(action, value, ch) {
    let codes;
    if (value === null || value === undefined) codes = [...(DEFAULT_BINDINGS[action] || [])];
    else if (typeof value === 'string') codes = value ? [value] : [];
    else if (Array.isArray(value)) codes = value.slice(0, BINDING_SLOTS);
    else { warn(`bind:${action} expects a code, an array of codes or null`); return false; }
    for (const c of codes) {
      if (c === null || c === '') continue;
      if (!isValidCode(c)) { warn(`"${c}" is not a valid input code`); return false; }
      if (isReservedCode(c, action)) { warn(`${c} is reserved and cannot be bound to ${action}`); return false; }
    }
    const eff = effectiveBindings(S().bindings);
    const mine = cleanSlots(codes, action);
    const touched = [action];
    for (const a of ACTIONS) {
      if (a === action) continue;
      if (eff[a].some((c) => c && mine.includes(c))) {
        eff[a] = trimSlots(eff[a].map((c) => (c && mine.includes(c) ? null : c)));
        touched.push(a);
      }
    }
    eff[action] = mine;
    writeBindings(eff, ch, touched);
    return true;
  }

  // Applies one key into `ch`; returns false when the key/value is rejected.
  function apply(key, value, ch) {
    if (key === 'quality') return applyQuality(value, ch);
    if (key === 'customized') { updateCustomized(ch); return true; } // derived; kept for setMany(savedObject)
    if (key === 'bindings') {
      if (value !== null && (typeof value !== 'object' || Array.isArray(value))) { warn('bindings expects null or { action: [codes] }'); return false; }
      writeBindings(sanitizeBindings(value), ch);
      return true;
    }
    if (typeof key === 'string' && key.startsWith('bind:')) {
      const action = key.slice(5);
      if (!ACTIONS.includes(action)) { warn(`unknown action "${action}"`); return false; }
      return setActionCodes(action, value, ch);
    }
    const row = schemaEntry(key);
    if (!row) { warn(`unknown setting "${key}" ignored`); return false; }
    const c = coerceValue(row, value);
    if (!c.ok) { warn(c.reason); return false; }
    write(key, c.value, ch);
    if (PRESET_KEYS.includes(key)) updateCustomized(ch);
    return true;
  }

  function conflictsFor(eff, code, exceptAction) {
    const out = [];
    for (const a of ACTIONS) {
      if (a === exceptAction) continue;
      eff[a].forEach((c, slot) => { if (c === code) out.push({ action: a, slot }); });
    }
    return out;
  }

  const svc = {
    version: SETTINGS_VERSION,
    schema: SETTINGS_SCHEMA,
    categories: SETTINGS_CATEGORIES,
    presets: QUALITY_PRESETS,
    presetKeys: PRESET_KEYS,
    bindingSlots: BINDING_SLOTS,

    /** Current value. 'bind:<action>' returns that action's codes (null = empty slot). */
    get(key) {
      if (typeof key === 'string' && key.startsWith('bind:')) {
        const action = key.slice(5);
        if (!ACTIONS.includes(action)) { warn(`unknown action "${action}"`); return undefined; }
        return [...effectiveBindings(S().bindings)[action]];
      }
      if (key === 'customized') return [...(S().customized || [])];
      if (key === 'bindings') return S().bindings ?? null;
      if (!schemaEntry(key)) { warn(`unknown setting "${key}"`); return undefined; }
      return S()[key];
    },

    /** Validate, coerce/clamp, store, persist and announce. Returns false if rejected. */
    set(key, value) {
      const ch = [];
      const ok = apply(key, value, ch);
      flush(ch);
      return ok;
    },

    /**
     * Apply many keys at once (e.g. a cloud save). Quality goes first so explicit
     * graphics values in the same object win over the preset. One save at the end.
     */
    setMany(obj) {
      const result = { applied: [], rejected: [] };
      if (!obj || typeof obj !== 'object') { warn('setMany expects an object'); return result; }
      const keys = Object.keys(obj);
      const rank = (k) => (k === 'quality' ? 0 : k === 'bindings' ? 2 : k.startsWith('bind:') ? 3 : k === 'customized' ? 4 : 1);
      keys.sort((a, b) => rank(a) - rank(b));
      const ch = [];
      for (const k of keys) (apply(k, obj[k], ch) ? result.applied : result.rejected).push(k);
      flush(ch);
      return result;
    },

    /** Restore defaults for one category ('gameplay'|'controls'|'graphics'|'audio'|'accessibility') or everything. */
    reset(category) {
      if (category !== undefined && category !== null && !SETTINGS_CATEGORIES.some((c) => c.id === category)) {
        warn(`unknown category "${category}"`);
        return false;
      }
      const ch = [];
      for (const row of SETTINGS_SCHEMA) {
        if (row.type === 'keybind' || (category && row.category !== category)) continue;
        write(row.key, row.default, ch, { source: 'reset' });
      }
      if (!category || category === 'controls') writeBindings(null, ch);
      updateCustomized(ch);
      flush(ch);
      return true;
    },

    /** Select a quality preset. keepCustom=false also overwrites customised graphics keys. */
    applyPreset(name, { keepCustom = true } = {}) {
      const ch = [];
      const ok = applyQuality(name, ch, { keepCustom });
      flush(ch);
      return ok;
    },

    /** { quality, custom, customized, label } for the preset selector ('High' or 'Custom'). */
    presetState() {
      const quality = S().quality;
      const customized = computeCustomized(S());
      const base = schemaEntry('quality').options.find((o) => o.value === quality)?.label || quality;
      return { quality, custom: customized.length > 0, customized, label: customized.length ? 'Custom' : base, base };
    },

    // ---------------------------------------------------------------- bindings
    /**
     * Bind `code` to `action` in `slotIndex` (0 primary, 1 secondary, 2 tertiary).
     * Returns { ok, changed?, reason?, conflict?, conflictSlot?, swapped?, policy }.
     */
    rebind(action, code, slotIndex = 0, { policy = 'swap' } = {}) {
      if (!ACTIONS.includes(action)) { warn(`unknown action "${action}"`); return { ok: false, reason: 'unknown-action' }; }
      if (!isValidCode(code)) return { ok: false, reason: 'invalid-code' };
      if (isReservedCode(code, action)) return { ok: false, reason: 'reserved' };
      if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= BINDING_SLOTS) return { ok: false, reason: 'invalid-slot' };
      if (!['swap', 'clear', 'reject'].includes(policy)) policy = 'swap';
      const eff = effectiveBindings(S().bindings);
      for (const a of ACTIONS) eff[a] = padSlots(eff[a]);
      const mine = eff[action];
      if (mine[slotIndex] === code) return { ok: true, changed: false, policy };
      const conflicts = conflictsFor(eff, code, action);
      if (conflicts.length && policy === 'reject') {
        return { ok: false, reason: 'conflict', conflict: conflicts[0].action, conflictSlot: conflicts[0].slot, policy };
      }
      const previous = mine[slotIndex] || null;
      const own = mine.indexOf(code);
      if (own >= 0) mine[own] = previous; // moving between this action's own slots swaps them
      mine[slotIndex] = code;
      let swapped = null;
      const touched = [action];
      conflicts.forEach((c, i) => {
        const give = policy === 'swap' && i === 0 && own < 0 && previous && !isReservedCode(previous, c.action) ? previous : null;
        eff[c.action][c.slot] = give;
        if (i === 0) swapped = give;
        touched.push(c.action);
      });
      const ch = [];
      writeBindings(eff, ch, touched);
      flush(ch);
      const res = { ok: true, changed: true, policy };
      if (conflicts.length) Object.assign(res, { conflict: conflicts[0].action, conflictSlot: conflicts[0].slot, swapped });
      return res;
    },

    /** Empty one slot of an action, or all of its slots when slotIndex is omitted. */
    clearBinding(action, slotIndex) {
      if (!ACTIONS.includes(action)) { warn(`unknown action "${action}"`); return { ok: false, reason: 'unknown-action' }; }
      const eff = effectiveBindings(S().bindings);
      if (slotIndex === undefined || slotIndex === null) eff[action] = [];
      else if (Number.isInteger(slotIndex) && slotIndex >= 0 && slotIndex < BINDING_SLOTS) {
        const slots = padSlots(eff[action]);
        slots[slotIndex] = null;
        eff[action] = trimSlots(slots);
      } else return { ok: false, reason: 'invalid-slot' };
      const ch = [];
      const changed = writeBindings(eff, ch, [action]);
      flush(ch);
      return { ok: true, changed };
    },

    /**
     * Restore default bindings for every action, or for one action. A single
     * action reclaims its default keys from whichever actions had taken them.
     */
    resetBindings(action) {
      const ch = [];
      if (action === undefined || action === null) {
        writeBindings(null, ch);
        flush(ch);
        return { ok: true, cleared: [] };
      }
      if (!ACTIONS.includes(action)) { warn(`unknown action "${action}"`); return { ok: false, reason: 'unknown-action' }; }
      const eff = effectiveBindings(S().bindings);
      const defaults = DEFAULT_BINDINGS[action] || [];
      const cleared = [];
      for (const a of ACTIONS) {
        if (a === action) continue;
        eff[a] = trimSlots(eff[a].map((c) => {
          if (c && defaults.includes(c)) { cleared.push({ action: a, code: c }); return null; }
          return c;
        }));
      }
      eff[action] = [...defaults];
      writeBindings(eff, ch, [action, ...new Set(cleared.map((c) => c.action))]);
      flush(ch);
      return { ok: true, cleared };
    },

    /** Action/slot currently using `code` (ignoring exceptAction), or null. */
    findConflict(code, exceptAction) {
      const c = conflictsFor(effectiveBindings(S().bindings), code, exceptAction)[0];
      return c || null;
    },

    /** An action's slots padded to bindingSlots (null = empty), for the controls table. */
    bindingsFor(action) {
      if (!ACTIONS.includes(action)) return padSlots([]);
      return padSlots(effectiveBindings(S().bindings)[action]);
    },

    /** Human label for a code ('Mouse 1', 'Left Shift', 'F'), using the keyboard layout when known. */
    bindingLabel(code) { return bindingLabel(code, layout); },

    /** Label of the first key bound to an action, for prompts like "Hold [F] to plant". */
    keyLabel(action) {
      const first = (effectiveBindings(S().bindings)[action] || []).find(Boolean);
      return bindingLabel(first || '', layout);
    },

    /** Visible actions that have no key at all (for a warning in the controls menu). */
    unboundActions() {
      const eff = effectiveBindings(S().bindings);
      return ACTIONS.filter((a) => !eff[a].some(Boolean) && !schemaEntry(`bind:${a}`)?.hidden);
    },

    /** Feed navigator.keyboard.getLayoutMap() (or any Map code -> char) so labels match the player's layout. */
    setKeyboardLayout(map) { layout = map && typeof map.get === 'function' ? map : null; },

    // ---------------------------------------------------------------- helpers
    entry: (key) => schemaEntry(key),
    rows: (category, opts) => schemaFor(category, opts),
    /** Display string for a key's value (current value when omitted). */
    format(key, value) {
      const row = schemaEntry(key);
      if (!row) return '';
      const v = value === undefined ? svc.get(key) : value;
      if (row.type === 'keybind') return (Array.isArray(v) ? v : []).filter(Boolean).map((c) => bindingLabel(c, layout)).join(' / ') || 'Unbound';
      return formatValue(row, v);
    },
    isDefault(key) {
      const row = schemaEntry(key);
      if (!row) return false;
      if (row.type === 'keybind') return same(svc.get(key), trimSlots(row.default));
      return same(S()[key], row.default);
    },
    defaults: () => defaultSettings(),
    /** Deep copy of the current settings (for cloud saves / debug). */
    snapshot: () => clone(S()),
    migrate: (saved) => migrateSettings(saved),
  };

  // ---- construction: clean whatever was loaded into state.settings ----
  replaceContents(S(), migrateSettings(S()));
  committed = clone(S());
  applyInput();

  // A checkpoint restore replaces the whole state, settings included. Settings are
  // player preferences, not mission state, so put back what the player last chose.
  ctx.events?.on?.('checkpoint:restored', () => {
    const cur = S();
    const ch = [];
    for (const k of Object.keys(committed)) if (!same(cur[k], committed[k])) ch.push({ key: k, value: clone(committed[k]), extra: { source: 'restore' } });
    if (!ch.length) return;
    replaceContents(cur, clone(committed));
    for (const c of ch) c.value = cur[c.key];
    if (ch.some((c) => c.key === 'bindings')) applyInput();
    for (const c of ch) emit(c);
  });

  return svc;
}
