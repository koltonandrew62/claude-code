// Custom keyboard shortcuts: bind any key combo to any registry control (knob, fader, button, switch).
//
//   installKeybinds({registry, settings}) -> {uninstall()}
//     keydown/keyup on window in the CAPTURE phase, so a custom bind runs before (and replaces) the
//     built-in shortcuts in main.js. Text fields, open dialogs and the editor's "press a key" box are ignored.
//   friendlyName(id) -> "Deck 1 · Reverb", "Ch 2 · Volume", "Pads · Row 1 Col 1" ...
//   keybindEditor({saveFile, reopen}) -> Node     the editor used by Settings → Keyboard shortcuts
//   customBindRows() -> [{combo, keys, label}]   for the shortcuts overlay
//
// Stored in settings.keyMappings: { combo: {id, action:'press'|'toggle'|'up'|'down'|'set', step 0..1, value 0..1} }
// combo = modifiers in the order Ctrl+Alt+Shift+Meta, then KeyboardEvent.code (e.g. "Shift+ArrowUp", "BracketLeft").

import { registry as defaultRegistry } from '../core/controls.js';
import { settings as defaultSettings } from '../core/store.js';
import { toast } from '../core/bus.js';
import { h } from '../core/util.js';

let REG = defaultRegistry, SET = defaultSettings;
const MODS = ['Ctrl', 'Alt', 'Shift', 'Meta'];
const MOD_CODES = /^(Control|Alt|Shift|Meta|OS)(Left|Right)?$|^CapsLock$|^Fn/;

/** KeyboardEvent → combo string, or '' for a lone modifier. */
export function comboOf(e) {
  if (!e.code || MOD_CODES.test(e.code)) return '';
  return [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Meta', e.code].filter(Boolean).join('+');
}

const KEY_NAMES = { BracketLeft: '[', BracketRight: ']', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Backquote: '`', Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Semicolon: ';', Quote: "'", Minus: '-', Equal: '=', Space: 'Space', Enter: 'Enter', Escape: 'Esc', Backspace: '⌫', Tab: 'Tab' };
/** "Shift+BracketLeft" → ["Shift", "["] */
export function comboKeys(combo) {
  return String(combo).split('+').map(p => KEY_NAMES[p] || p.replace(/^Key(?=[A-Z]$)/, '').replace(/^Digit(?=\d$)/, '').replace(/^Numpad/, 'Num '));
}
export const comboLabel = combo => comboKeys(combo).join(' + ');

// The built-in shortcuts (mirrors KEYMAP in main.js) so the editor can warn about what a bind replaces.
const BUILTIN = (() => {
  const m = {};
  const add = (codes, help, mods = ['']) => [].concat(codes).forEach(c => mods.forEach(p => { m[p + c] = help; }));
  add('Space', 'Play / pause deck 1');
  add(['KeyA', 'KeyS', 'KeyD', 'KeyF'], 'Play / pause deck 1–4');
  add(['KeyQ', 'KeyW', 'KeyE', 'KeyR'], 'Cue deck 1–4');
  for (let i = 1; i <= 8; i++) { add(`Digit${i}`, 'Hot cue on the focused deck'); add(`Digit${i}`, 'Delete hot cue', ['Shift+']); }
  add(['ArrowLeft', 'ArrowRight'], 'Beat jump');
  add(['ArrowLeft', 'ArrowRight'], 'Load the selected track to deck 1 / 2', ['Shift+']);
  add(['ArrowUp', 'ArrowDown'], 'Move the library selection', ['', 'Shift+']);
  add('Enter', 'Load the selected track');
  add('Backquote', 'Focus the next deck');
  add('KeyL', 'Beat loop');
  add(['BracketLeft', 'BracketRight'], 'Halve / double the loop');
  add('KeyG', 'Sync'); add('KeyK', 'Key lock'); add('KeyT', 'Tap tempo');
  add(['KeyZ', 'KeyX'], 'Crossfader hard left / right');
  add('KeyF', 'Search the library', ['Ctrl+', 'Meta+']);
  add('KeyM', 'Switch MIX / STUDIO');
  add('Slash', 'Show shortcuts', ['Shift+']);
  add('Comma', 'Settings');
  add('Escape', 'Close dialogs');
  return m;
})();
export const builtinFor = combo => BUILTIN[combo] || '';

// ------------------------------------------------------------------ friendly names

const FX_NAMES = { reverb: 'Reverb', echo: 'Echo', filter: 'Filter', flanger: 'Flanger', phaser: 'Phaser', crush: 'Bit crush', gate: 'Gate', pitch: 'Pitch' };
const DECK_NAMES = {
  play: 'Play / Pause', cue: 'Cue', sync: 'Sync', master: 'Master', tempo: 'Tempo', temporeset: 'Tempo reset', temporange: 'Tempo range',
  keylock: 'Key lock', keyup: 'Key up', keydown: 'Key down', keymatch: 'Key match', loopin: 'Loop in', loopout: 'Loop out', reloop: 'Reloop',
  loophalve: 'Loop ½', loopdouble: 'Loop ×2', autoloop: 'Auto loop', jumpback: 'Beat jump back', jumpfwd: 'Beat jump forward',
  callprev: 'Previous cue', callnext: 'Next cue', searchback: 'Search back', searchfwd: 'Search forward', trackprev: 'Previous track',
  tracknext: 'Next track', vinyl: 'Vinyl mode', slip: 'Slip', quantize: 'Quantize', reverse: 'Reverse', censor: 'Censor', brake: 'Brake',
  benddown: 'Pitch bend −', bendup: 'Pitch bend +', padmode: 'Pad mode', tapestop: 'Tape stop', filter: 'Filter',
};
const CH_NAMES = { fader: 'Volume', color: 'Color', trim: 'Trim', cue: 'Headphone cue', xf: 'Crossfader side', 'eq.high': 'EQ High', 'eq.mid': 'EQ Mid', 'eq.low': 'EQ Low', 'kill.high': 'Kill High', 'kill.mid': 'Kill Mid', 'kill.low': 'Kill Low' };
const MIXER_NAMES = { master: 'Master · Volume', xfader: 'Crossfader', xfcurve: 'Crossfader curve', eqmode: 'EQ mode', cueMix: 'Headphone mix', cueLevel: 'Headphone level', splitCue: 'Split cue' };
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

export function friendlyName(id) {
  id = String(id || '');
  let m;
  if ((m = /^deck(\d)\.fx\.(\w+)(\.on)?$/.exec(id))) return `Deck ${m[1]} · ${FX_NAMES[m[2]] || cap(m[2])}${m[3] ? ' on/off' : ''}`;
  if ((m = /^deck(\d)\.stem\.(\w+)$/.exec(id))) return `Deck ${m[1]} · ${m[2] === 'mode' ? 'Stem mode' : cap(m[2]) + ' stem'}`;
  if ((m = /^deck(\d)\.pad(\d+)$/.exec(id))) return `Deck ${m[1]} · Pad ${m[2]}`;
  if ((m = /^deck(\d)\.slice(\d+)$/.exec(id))) return `Deck ${m[1]} · Slice ${m[2]}`;
  if ((m = /^deck(\d)\.slicer$/.exec(id))) return `Deck ${m[1]} · Slicer`;
  if ((m = /^deck(\d)\.remix$/.exec(id))) return `Deck ${m[1]} · Remix rack`;
  if ((m = /^deck(\d)\.(.+)$/.exec(id))) return `Deck ${m[1]} · ${DECK_NAMES[m[2]] || cap(m[2])}`;
  if ((m = /^mixer\.ch(\d)\.(.+)$/.exec(id))) return `Ch ${m[1]} · ${CH_NAMES[m[2]] || cap(m[2])}`;
  if ((m = /^mixer\.colorfx\.(\w+)$/.exec(id))) return `Color FX · ${cap(m[1])}`;
  if ((m = /^mixer\.(\w+)$/.exec(id)) && MIXER_NAMES[m[1]]) return MIXER_NAMES[m[1]];
  if ((m = /^pads\.r(\d+)c(\d+)$/.exec(id))) return `Pads · Row ${m[1]} Col ${m[2]}`;
  if ((m = /^pads\.col(\d+)\.vol$/.exec(id))) return `Pads · Column ${m[1]} volume`;
  if (id === 'pads.stopall') return 'Pads · Stop all';
  if (id === 'pads.master') return 'Pads · Volume';
  if ((m = /^pads\.fx\.(\w+)$/.exec(id))) return `Pads · ${cap(m[1])}`;
  if ((m = /^sampler\.pad(\d+)$/.exec(id))) return `Sampler · Pad ${m[1]}`;
  if ((m = /^sampler\.(\w+)$/.exec(id))) return `Sampler · ${{ padVolume: 'Pad volume', volume: 'Volume' }[m[1]] || cap(m[1])}`;
  if ((m = /^fx\.(.+)$/.exec(id))) return `Beat FX · ${{ 'beat.down': 'Beat −', 'beat.up': 'Beat +', on: 'On', level: 'Level', target: 'Channel' }[m[1]] || cap(m[1])}`;
  if ((m = /^studio\.(.+)$/.exec(id))) { const c = REG.get(id); return `Studio · ${c?.label || cap(m[1].replace(/\./g, ' '))}`; }
  if ((m = /^app\.(.+)$/.exec(id))) return `App · ${{ view: 'View', rec: 'Record', decks: 'Deck count', automix: 'AutoMix', 'automix.bars': 'AutoMix length', 'automix.big': 'AutoMix (big button)', skill: 'Skill level' }[m[1]] || cap(m[1].replace(/\./g, ' '))}`;
  return REG.get(id)?.label || id;
}

/** Every bindable id: what is mounted now plus the stable ids of panels that may not be mounted in this tier. */
export function allControlIds() {
  const ids = new Set(REG.keys());
  for (let n = 1; n <= 4; n++) {
    for (const f of Object.keys(FX_NAMES)) { ids.add(`deck${n}.fx.${f}`); ids.add(`deck${n}.fx.${f}.on`); }
    for (const s of ['vocal', 'melody', 'bass', 'drums', 'mode']) ids.add(`deck${n}.stem.${s}`);
    ids.add(`deck${n}.tapestop`); ids.add(`deck${n}.slicer`);
    for (let k = 1; k <= 8; k++) ids.add(`deck${n}.slice${k}`);
  }
  return [...ids].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

// ------------------------------------------------------------------ acting on a control

/** Registry control, or a thin adapter onto the deck FX engine when the remix rack is not mounted (lower tiers). */
function control(id) {
  const c = REG.get(id);
  if (c && (c.el?.isConnected ?? true)) return c;
  const m = /^deck(\d)\.fx\.(\w+)(\.on)?$/.exec(id);
  const fx = m && (window.__afterhours?.deckFx || window.__afterhours?.engine?.deckFx)?.decks?.[m[1] - 1];
  if (fx && !m[3]) {
    const bip = m[2] === 'filter' || m[2] === 'pitch'; // bipolar −1..1 (pitch: ±12 semitones)
    return { kind: 'knob', label: friendlyName(id), getNorm: () => { const v = fx.get(m[2]) || 0; return bip ? (v + 1) / 2 : v; }, setNorm: t => fx.set(m[2], bip ? t * 2 - 1 : t) };
  }
  if (fx && m[3]) return { kind: 'button', mode: 'toggle', getNorm: () => (fx.isOn(m[2]) ? 1 : 0), press: () => fx.setOn(m[2], !fx.isOn(m[2])), release: () => {} };
  return c || null;
}

let hudEl = null, hudT = 0;
function hud(text) {
  if (!hudEl) { hudEl = h('div', { class: 'kb-hud', role: 'status', 'aria-live': 'polite' }); document.body.append(hudEl); }
  hudEl.textContent = text; hudEl.classList.add('is-on');
  clearTimeout(hudT); hudT = setTimeout(() => hudEl.classList.remove('is-on'), 900);
}
const pct = c => `${Math.round((c.getNorm?.() ?? 0) * 100)}%`;

function stepControl(c, id, dir, step) {
  if (c.kind === 'button') { if (dir > 0 ? !c.getNorm?.() : c.getNorm?.()) { c.press(); c.release(); } }
  else if (c.kind === 'select') { c.press?.(); }
  else c.setNorm(Math.min(1, Math.max(0, (c.getNorm?.() ?? 0) + dir * step)));
  hud(`${friendlyName(id)} ${c.kind === 'button' ? (c.getNorm?.() ? 'on' : 'off') : pct(c)}`);
}

// ------------------------------------------------------------------ install

let installed = null;
let capturing = false;   // the editor's "press a key" box owns the keyboard

const typing = e => { const t = e.target; return !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)); };

export function installKeybinds({ registry, settings } = {}) {
  if (registry) REG = registry;
  if (settings) SET = settings;
  installed?.uninstall();
  const held = new Map(); // code -> {stop()}

  const onDown = e => {
    if (capturing || typing(e) || document.querySelector('.dlg-back')) return;
    const combo = comboOf(e);
    const map = combo && (SET.get('keyMappings') || {})[combo];
    if (!map) return;
    const c = control(map.id);
    if (!c) { e.preventDefault(); e.stopImmediatePropagation(); if (!e.repeat) toast(`${friendlyName(map.id)} is not on screen in this layout.`); return; }
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.repeat || held.has(e.code)) return;
    const { action, step = 0.05, value = 0.5 } = map;
    if (action === 'up' || action === 'down') {
      const dir = action === 'up' ? 1 : -1;
      stepControl(c, map.id, dir, step);
      // Repeats by elapsed time (320 ms delay, then 1 step / 60 ms), so a busy main thread doesn't slow the turn.
      const t0 = performance.now();
      let n = 0;
      const tick = () => { const due = Math.floor((performance.now() - t0 - 320) / 60) + 1; for (; n < Math.min(due, n + 8); n++) stepControl(c, map.id, dir, step); };
      const iv = setInterval(tick, 30);
      held.set(e.code, { stop: () => { tick(); clearInterval(iv); } });
    } else if (action === 'set') {
      if (c.kind === 'button') { if ((value > 0.5) !== !!c.getNorm?.()) { c.press(); c.release(); } } else c.setNorm(value);
      hud(`${friendlyName(map.id)} → ${c.kind === 'button' ? (value > 0.5 ? 'on' : 'off') : pct(c)}`);
    } else if (action === 'toggle') {
      if (c.kind === 'button' && c.mode === 'momentary') { if (c._kbLatched) { c.release(); c._kbLatched = false; } else { c.press(); c._kbLatched = true; } }
      else if (c.kind === 'button' || c.kind === 'select') { c.press(); c.release?.(); }
      else { const v = c.getNorm?.() ?? 0; if (v > 0.01) { c._kbPrev = v; c.setNorm(0); } else c.setNorm(c._kbPrev || value || 1); }
      hud(`${friendlyName(map.id)} ${c.kind === 'button' ? (c.getNorm?.() ? 'on' : 'off') : pct(c)}`);
    } else { // press
      if (c.kind === 'button') { c.press(); held.set(e.code, { stop: () => c.release() }); }
      else if (c.kind === 'select') c.press?.();
      else { c.reset ? c.reset() : c.setNorm(value); hud(`${friendlyName(map.id)} reset`); }
    }
  };
  const onUp = e => {
    const hd = held.get(e.code);
    if (hd) { held.delete(e.code); hd.stop(); e.stopImmediatePropagation(); }
  };
  const releaseAll = () => { for (const hd of held.values()) hd.stop(); held.clear(); };
  window.addEventListener('keydown', onDown, true);
  window.addEventListener('keyup', onUp, true);
  window.addEventListener('blur', releaseAll);
  installed = { uninstall() { releaseAll(); window.removeEventListener('keydown', onDown, true); window.removeEventListener('keyup', onUp, true); window.removeEventListener('blur', releaseAll); installed = null; } };
  return installed;
}

// ------------------------------------------------------------------ presets + overlay rows

export const PRESETS = [
  { name: 'Reverb up / down on [ and ]', binds: { BracketRight: { id: 'deck1.fx.reverb', action: 'up', step: 0.05 }, BracketLeft: { id: 'deck1.fx.reverb', action: 'down', step: 0.05 } } },
  { name: 'Channel 1 volume up / down on Shift + ↑ / ↓', binds: { 'Shift+ArrowUp': { id: 'mixer.ch1.fader', action: 'up', step: 0.05 }, 'Shift+ArrowDown': { id: 'mixer.ch1.fader', action: 'down', step: 0.05 } } },
  { name: 'Ch 1 color left / right on Shift + ← / →', binds: { 'Shift+ArrowRight': { id: 'mixer.ch1.color', action: 'up', step: 0.05 }, 'Shift+ArrowLeft': { id: 'mixer.ch1.color', action: 'down', step: 0.05 } } },
];

const ACTIONS = [
  { value: 'up', label: 'Turn up' }, { value: 'down', label: 'Turn down' }, { value: 'set', label: 'Set to' },
  { value: 'toggle', label: 'Toggle' }, { value: 'press', label: 'Press (hold)' },
];
const actionText = m => ({ up: `up ${Math.round(m.step * 100)}%`, down: `down ${Math.round(m.step * 100)}%`, set: `set to ${Math.round(m.value * 100)}%`, toggle: 'toggle', press: 'press' }[m.action] || m.action);

export function customBindRows() {
  const maps = SET.get('keyMappings') || {};
  return Object.entries(maps).map(([combo, m]) => ({ combo, keys: comboKeys(combo), label: `${friendlyName(m.id)} · ${actionText(m)}` }));
}

function addBinds(binds) {
  const maps = { ...(SET.get('keyMappings') || {}) };
  for (const [combo, m] of Object.entries(binds)) maps[combo] = { value: 0.5, ...m };
  SET.set('keyMappings', maps);
}

// ------------------------------------------------------------------ editor

let draft = null; // {combo, id, action, step, value, editing} survives closing the dialog for "pick on screen"

/**
 * The Settings → Keyboard shortcuts editor. `saveFile(name, blob)` exports JSON; `reopen()` re-opens
 * Settings at this section after the user picked a control on screen (the dialog is closed while picking).
 */
export function keybindEditor({ saveFile, reopen, close } = {}) {
  const wrap = h('div', { class: 'kb-editor' });
  const render = () => {
    const maps = SET.get('keyMappings') || {};
    const combos = Object.keys(maps).sort();
    const list = combos.length
      ? h('ul', { class: 'kb-list' }, combos.map(combo => {
        const m = maps[combo];
        const warn = builtinFor(combo);
        return h('li', { class: 'kb-item', dataset: { combo } },
          h('span', { class: 'kb-keys' }, comboKeys(combo).map(k => h('kbd', null, k))),
          h('span', { class: 'kb-what' }, friendlyName(m.id), h('small', null, `${actionText(m)}${warn ? ` · replaces “${warn}”` : ''}`)),
          h('span', { class: 'kb-btns' },
            h('button', { type: 'button', class: 'ctl-btn sm', onclick: () => { draft = { ...m, combo, editing: combo }; render(); } }, 'Edit'),
            h('button', { type: 'button', class: 'ctl-btn sm', 'aria-label': `Delete ${comboLabel(combo)}`, onclick: () => { const n = { ...maps }; delete n[combo]; SET.set('keyMappings', n); render(); } }, 'Delete')));
      }))
      : h('p', { class: 'set-hint' }, 'No custom shortcuts yet. Add one below, or try a ready-made set.');
    const presets = h('div', { class: 'kb-presets' }, h('span', { class: 'kb-sub' }, 'Quick add:'),
      PRESETS.map(p => h('button', { type: 'button', class: 'ctl-btn sm kb-preset', onclick: () => { addBinds(p.binds); toast(`Added: ${p.name}`, 'ok'); render(); } }, p.name)));
    let resetArm = false;
    const resetBtn = h('button', { type: 'button', class: 'ctl-btn sm', disabled: !combos.length, onclick: () => {
      if (!resetArm) { resetArm = true; resetBtn.textContent = 'Click again to remove all'; resetBtn.classList.add('is-danger'); setTimeout(() => { resetArm = false; resetBtn.textContent = 'Reset all'; resetBtn.classList.remove('is-danger'); }, 3000); return; }
      SET.set('keyMappings', {}); render();
    } }, 'Reset all');
    const fileIn = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: async () => {
      const f = fileIn.files?.[0]; fileIn.value = '';
      if (!f) return;
      try {
        const obj = JSON.parse(await f.text());
        const src = obj?.keyMappings || obj;
        const before = Object.keys(SET.get('keyMappings') || {}).length;
        SET.set('keyMappings', { ...(SET.get('keyMappings') || {}), ...src });
        const n = Object.keys(SET.get('keyMappings') || {}).length;
        toast(`Imported shortcuts (${Math.max(0, n - before)} new, ${n} in total).`, 'ok');
        render();
      } catch (e) { toast('That file is not an Afterhours shortcuts file.', 'error'); }
    } });
    const tools = h('div', { class: 'kb-tools' },
      h('button', { type: 'button', class: 'ctl-btn sm primary kb-add', onclick: () => { draft = { combo: '', id: '', action: 'up', step: 0.05, value: 0.5 }; render(); } }, 'Add shortcut'),
      h('button', { type: 'button', class: 'ctl-btn sm', disabled: !combos.length, onclick: () => saveFile?.('afterhours-shortcuts.json', new Blob([JSON.stringify({ app: 'afterhours', keyMappings: SET.get('keyMappings') || {} }, null, 2)], { type: 'application/json' })) }, 'Export'),
      h('button', { type: 'button', class: 'ctl-btn sm', onclick: () => fileIn.click() }, 'Import…'), fileIn, resetBtn);
    wrap.replaceChildren(list, draft ? form() : tools, draft ? null : presets);
  };

  const form = () => {
    const d = draft;
    const maps = SET.get('keyMappings') || {};
    const keyBox = h('button', { type: 'button', class: `kb-capture${d.combo ? ' has-combo' : ''}`, 'aria-label': 'Press the keys for this shortcut' },
      d.combo ? comboKeys(d.combo).map(k => h('kbd', null, k)) : 'Click here, then press keys');
    keyBox.addEventListener('focus', () => { capturing = true; keyBox.classList.add('is-listening'); if (!d.combo) keyBox.textContent = 'Press a key combo…'; });
    keyBox.addEventListener('blur', () => { capturing = false; keyBox.classList.remove('is-listening'); });
    keyBox.addEventListener('keydown', e => {
      if (e.key === 'Tab') return;
      const combo = comboOf(e);
      e.preventDefault(); e.stopPropagation();
      if (!combo) return;
      if (combo === 'Escape' && !d.combo) { keyBox.blur(); return; }
      d.combo = combo; capturing = false; render();
    });
    const conflicts = [];
    if (d.combo) {
      if (builtinFor(d.combo)) conflicts.push(`Replaces the built-in shortcut “${builtinFor(d.combo)}”.`);
      if (maps[d.combo] && d.combo !== d.editing) conflicts.push(`Replaces your shortcut for ${friendlyName(maps[d.combo].id)}.`);
    }
    // control picker: on-screen learn or searchable list
    const search = h('input', { class: 'inp kb-search', type: 'search', placeholder: 'Search controls: reverb, ch 1 volume, pad…', value: '', 'aria-label': 'Search controls' });
    const results = h('div', { class: 'kb-results', role: 'listbox' });
    const ids = allControlIds().map(id => [id, friendlyName(id)]);
    const fill = () => {
      const q = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const hits = ids.filter(([id, n]) => q.every(w => (n + ' ' + id).toLowerCase().replace(/·/g, '').includes(w))).slice(0, 60);
      results.replaceChildren(...hits.map(([id, n]) => h('button', { type: 'button', role: 'option', class: `kb-opt${id === d.id ? ' is-on' : ''}`, onclick: () => { d.id = id; render(); } }, n, h('small', null, id))));
    };
    search.addEventListener('input', fill);
    fill();
    const pick = h('button', { type: 'button', class: 'ctl-btn sm kb-pick', onclick: () => startPick(reopen, close) }, 'Pick on screen');
    const act = h('select', { class: 'inp kb-action', 'aria-label': 'Action', onchange: () => { d.action = act.value; render(); } }, ACTIONS.map(a => h('option', { value: a.value, selected: a.value === d.action }, a.label)));
    const num = (key, label) => {
      const inp = h('input', { class: 'inp num kb-num', type: 'number', min: 1, max: 100, step: 1, value: Math.round(d[key] * 100), 'aria-label': label,
        onchange: () => { const v = Number(inp.value); if (Number.isFinite(v)) d[key] = Math.min(1, Math.max(0.01, v / 100)); } });
      return h('label', { class: 'kb-numrow' }, label, inp, '%');
    };
    const save = h('button', { type: 'button', class: 'ctl-btn sm primary kb-save', disabled: !(d.combo && d.id), onclick: () => {
      const n = { ...maps };
      if (d.editing && d.editing !== d.combo) delete n[d.editing];
      n[d.combo] = { id: d.id, action: d.action, step: d.step, value: d.value };
      SET.set('keyMappings', n);
      toast(`${comboLabel(d.combo)} → ${friendlyName(d.id)}`, 'ok');
      draft = null; render();
    } }, d.editing ? 'Save changes' : 'Save shortcut');
    const cancel = h('button', { type: 'button', class: 'ctl-btn sm', onclick: () => { draft = null; render(); } }, 'Cancel');
    return h('div', { class: 'kb-form' },
      h('div', { class: 'kb-step' }, h('b', null, '1. Keys'), keyBox),
      conflicts.length ? h('p', { class: 'kb-warn', role: 'alert' }, conflicts.join(' ')) : null,
      h('div', { class: 'kb-step' }, h('b', null, '2. Control'),
        h('span', { class: 'kb-chosen' }, d.id ? friendlyName(d.id) : 'Nothing chosen yet'), pick),
      h('div', { class: 'kb-pickrow' }, search, results),
      h('div', { class: 'kb-step' }, h('b', null, '3. Action'), act,
        d.action === 'up' || d.action === 'down' ? num('step', 'Step') : null,
        d.action === 'set' || d.action === 'toggle' ? num('value', 'Value') : null),
      h('div', { class: 'kb-tools' }, save, cancel));
  };
  render();
  return wrap;
}

/** "Pick on screen": close the dialog, wait for a click on any [data-ctl], then reopen the editor with it. */
function startPick(reopen, close) {
  close?.();
  document.body.classList.add('kb-picking');
  const bar = h('div', { class: 'kb-pickbar', role: 'status' }, 'Click the control you want this shortcut to move. ', h('kbd', null, 'Esc'), ' cancels.');
  document.body.append(bar);
  const done = id => {
    window.removeEventListener('pointerdown', onPick, true);
    setTimeout(() => window.removeEventListener('click', swallow, true), 400);
    window.removeEventListener('keydown', onKey, true);
    document.body.classList.remove('kb-picking');
    document.querySelectorAll('.kb-hover').forEach(e => e.classList.remove('kb-hover'));
    window.removeEventListener('pointerover', onOver, true);
    bar.remove();
    if (id && draft) draft.id = id;
    setTimeout(() => reopen?.(), 0);
  };
  const onPick = e => {
    const el = e.target.closest?.('[data-ctl]');
    e.preventDefault(); e.stopPropagation();
    if (!el) { if (!bar.contains(e.target)) toast('That is not a control. Click a knob, fader or button.'); return; }
    done(el.dataset.ctl);
  };
  const swallow = e => { e.preventDefault(); e.stopPropagation(); };
  const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); done(null); } };
  const onOver = e => { document.querySelectorAll('.kb-hover').forEach(x => x.classList.remove('kb-hover')); e.target.closest?.('[data-ctl]')?.classList.add('kb-hover'); };
  setTimeout(() => {
    window.addEventListener('pointerdown', onPick, true);
    window.addEventListener('click', swallow, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerover', onOver, true);
  }, 0);
}
