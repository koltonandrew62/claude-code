// Settings screen (S2). openSettings(ctx, container, { onClose }) renders the full-screen
// tabbed options page inside `container`, driven by ctx.services.settings.schema.
// Every change is applied live through services.settings.set. Works from the main menu
// and the pause menu; all window listeners are removed on close (or if the container
// is torn down underneath us).
import { ACTIONS, DEFAULT_BINDINGS } from '../core/input.js';

const TABS = [
  { id: 'gameplay', label: 'Gameplay' },
  { id: 'controls', label: 'Controls' },
  { id: 'graphics', label: 'Graphics' },
  { id: 'audio', label: 'Audio' },
  { id: 'accessibility', label: 'Accessibility' },
];

// Presentation data for the contractual keys (docs/CONTRACTS.md §Settings keys). Schema
// fields from S1 always win; this only fills gaps (labels, descriptions, grouping) and
// lets the page show keys the schema does not list yet.
const META = {
  sensitivity: { cat: 'gameplay', group: 'Aiming', label: 'Look sensitivity', type: 'range', min: 0.1, max: 3, step: 0.05, def: 1, desc: 'How far the view turns for a given mouse movement. Lower values favour precise long-range aim.' },
  adsSensitivity: { cat: 'gameplay', group: 'Aiming', label: 'Aiming sensitivity', type: 'range', min: 0.2, max: 1.5, step: 0.05, def: 0.8, desc: 'Look sensitivity while aiming down sights, relative to your normal look sensitivity.' },
  invertY: { cat: 'gameplay', group: 'Aiming', label: 'Invert vertical look', type: 'toggle', def: false, desc: 'Pushing the mouse forward looks down instead of up.' },
  toggleAds: { cat: 'gameplay', group: 'Aiming', label: 'Toggle aim', type: 'toggle', def: false, desc: 'On: press once to raise your sights and again to lower them. Off: hold to aim.' },
  fov: { cat: 'gameplay', group: 'View', label: 'Field of view', type: 'range', min: 60, max: 100, step: 1, def: 78, desc: 'How much of the world fits on screen. Wider views show more of the fight but make distant targets smaller.' },
  toggleCrouch: { cat: 'gameplay', group: 'Movement', label: 'Toggle crouch', type: 'toggle', def: true, desc: 'On: press once to crouch and again to stand. Off: hold to stay low.' },
  difficulty: { cat: 'gameplay', group: 'Campaign', label: 'Difficulty', type: 'select', options: ['recruit', 'regular', 'hardened', 'veteran'], def: 'regular', desc: 'Sets enemy accuracy, the damage you take and how fast the enemy reacts. Recruit is forgiving. Veteran punishes every second spent in the open.' },

  quality: { cat: 'graphics', group: 'Preset', label: 'Quality preset', type: 'select', options: ['low', 'medium', 'high', 'ultra'], def: 'high', desc: 'Applies a matched set of the options below. Changing any of them afterwards marks the preset as custom.' },
  renderScale: { cat: 'graphics', group: 'Display', label: 'Render resolution', type: 'range', min: 0.5, max: 1, step: 0.05, def: 1, desc: 'Resolution the 3D scene is drawn at, relative to the window. Lower values raise frame rate at the cost of sharpness.' },
  brightness: { cat: 'graphics', group: 'Display', label: 'Brightness', type: 'range', min: 0.7, max: 1.4, step: 0.05, def: 1, desc: 'Overall image brightness. Raise it until dark interiors are readable without washing out the night sky.' },
  showFps: { cat: 'graphics', group: 'Display', label: 'Show frame rate', type: 'toggle', def: false, desc: 'Shows a frame counter in the corner of the screen.' },
  shadows: { cat: 'graphics', group: 'Detail', label: 'Shadows', type: 'select', options: ['off', 'low', 'high'], def: 'high', desc: 'Shadow detail from the sun and practical lights. Shadows have the largest effect on performance.' },
  antialias: { cat: 'graphics', group: 'Detail', label: 'Anti-aliasing', type: 'select', options: ['off', 'fxaa', 'smaa'], def: 'smaa', desc: 'Smooths jagged edges. FXAA is the cheapest. SMAA is sharper and keeps thin cables and railings stable.' },
  bloom: { cat: 'graphics', group: 'Post-processing', label: 'Bloom', type: 'toggle', def: true, desc: 'Bright lights and muzzle flashes bleed softly into the surrounding image.' },
  filmGrain: { cat: 'graphics', group: 'Post-processing', label: 'Film grain', type: 'toggle', def: true, desc: 'A fine grain over the image for a filmic finish.' },
  vignette: { cat: 'graphics', group: 'Post-processing', label: 'Vignette', type: 'toggle', def: true, desc: 'Gently darkens the edges of the frame.' },

  masterVolume: { cat: 'audio', group: 'Volume', label: 'Master volume', type: 'range', min: 0, max: 1, step: 0.05, def: 0.8, desc: 'Overall volume of everything the game plays.' },
  musicVolume: { cat: 'audio', group: 'Volume', label: 'Music', type: 'range', min: 0, max: 1, step: 0.05, def: 0.55, desc: 'Score and combat stingers.' },
  sfxVolume: { cat: 'audio', group: 'Volume', label: 'Effects', type: 'range', min: 0, max: 1, step: 0.05, def: 0.9, desc: 'Weapons, explosions, footsteps and the world around you.' },
  dialogueVolume: { cat: 'audio', group: 'Volume', label: 'Dialogue', type: 'range', min: 0, max: 1, step: 0.05, def: 1, desc: 'Radio traffic and spoken lines from your squad and the enemy.' },
  voiceOver: { cat: 'audio', group: 'Voice', label: 'Voice-over', type: 'toggle', def: true, desc: 'Plays spoken dialogue. Turn it off to follow the story through subtitles only.' },

  subtitles: { cat: 'accessibility', group: 'Subtitles', label: 'Subtitles', type: 'toggle', def: true, desc: 'Shows spoken dialogue and radio traffic as text.' },
  subtitleSize: { cat: 'accessibility', group: 'Subtitles', label: 'Text size', type: 'select', options: ['small', 'medium', 'large', 'xl'], def: 'medium', dependsOn: 'subtitles', desc: 'Size of subtitle and caption text.' },
  subtitleBackground: { cat: 'accessibility', group: 'Subtitles', label: 'Background opacity', type: 'range', min: 0, max: 1, step: 0.05, def: 0.6, dependsOn: 'subtitles', desc: 'Darkness of the panel behind subtitles. Raise it if text is hard to read over bright scenes.' },
  speakerNames: { cat: 'accessibility', group: 'Subtitles', label: 'Speaker names', type: 'toggle', def: true, dependsOn: 'subtitles', desc: 'Prefixes each line with the name or callsign of whoever is talking.' },
  speakerColors: { cat: 'accessibility', group: 'Subtitles', label: 'Speaker colors', type: 'toggle', def: true, dependsOn: 'subtitles', desc: 'Gives each speaker a consistent text color so you can follow overlapping radio traffic.' },
  soundCaptions: { cat: 'accessibility', group: 'Subtitles', label: 'Sound captions', type: 'toggle', def: true, desc: 'Describes important sounds, such as gunfire and footsteps, and the direction they come from.' },
  colorblind: { cat: 'accessibility', group: 'Visual', label: 'Color vision', type: 'select', options: ['off', 'protanopia', 'deuteranopia', 'tritanopia'], def: 'off', desc: 'Adjusts HUD, marker and caption colors for red-green or blue-yellow color vision deficiency.' },
  crosshair: { cat: 'accessibility', group: 'Visual', label: 'Crosshair', type: 'select', options: ['cross', 'dot', 'off'], def: 'cross', desc: 'Style of the aiming reticle shown when you are not aiming down sights.' },
  hudScale: { cat: 'accessibility', group: 'Visual', label: 'HUD scale', type: 'range', min: 0.75, max: 1.25, step: 0.05, def: 1, desc: 'Size of the heads-up display.' },
  reduceMotion: { cat: 'accessibility', group: 'Motion', label: 'Reduce motion', type: 'toggle', def: false, desc: 'Cuts menu animation and non-essential camera movement.' },
  cameraShake: { cat: 'accessibility', group: 'Motion', label: 'Camera shake', type: 'range', min: 0, max: 1, step: 0.05, def: 1, desc: 'Strength of camera shake from explosions, impacts and heavy weapons.' },
  headBob: { cat: 'accessibility', group: 'Motion', label: 'Head bob', type: 'range', min: 0, max: 1, step: 0.05, def: 1, desc: 'How much the view moves with your stride when walking and sprinting.' },
};

const OPTION_LABELS = { off: 'Off', on: 'On', fxaa: 'FXAA', smaa: 'SMAA', taa: 'TAA', msaa: 'MSAA', xl: 'Extra large' };

const ACTION_INFO = {
  forward: ['Movement', 'Move forward', 'Walk forward. Hold sprint to run.'],
  back: ['Movement', 'Move backward', 'Step back while keeping your aim.'],
  left: ['Movement', 'Move left', 'Strafe left.'],
  right: ['Movement', 'Move right', 'Strafe right.'],
  jump: ['Movement', 'Jump', 'Jump over low obstacles and gaps.'],
  crouch: ['Movement', 'Crouch', 'Drop to a crouch to use low cover and steady your aim.'],
  sprint: ['Movement', 'Sprint', 'Run at full speed. You cannot fire while sprinting.'],
  fire: ['Combat', 'Fire', 'Fire your equipped weapon.'],
  ads: ['Combat', 'Aim down sights', 'Raise your sights for accurate fire. Hold or toggle, set under Gameplay.'],
  reload: ['Combat', 'Reload', 'Reload your equipped weapon.'],
  melee: ['Combat', 'Melee', 'Close-quarters strike.'],
  frag: ['Combat', 'Throw frag grenade', 'Throw a fragmentation grenade.'],
  tactical: ['Combat', 'Throw flashbang', 'Throw a flashbang to blind enemies around a corner.'],
  weapon1: ['Weapons', 'Primary weapon', 'Switch to your primary weapon.'],
  weapon2: ['Weapons', 'Secondary weapon', 'Switch to your sidearm.'],
  swap: ['Weapons', 'Swap weapon', 'Cycle between your weapons.'],
  interact: ['Interface', 'Interact', 'Use doors, terminals, charges and pickups.'],
  objectives: ['Interface', 'Objectives', 'Show your current objectives.'],
  pause: ['Interface', 'Pause', 'Open the pause menu.'],
};
const HIDDEN_ACTIONS = new Set(['debug']);

// Fallback quality presets, only used when the settings service exposes none.
const FALLBACK_PRESETS = {
  low: { renderScale: 0.75, shadows: 'off', antialias: 'off', bloom: false },
  medium: { renderScale: 0.85, shadows: 'low', antialias: 'fxaa', bloom: true },
  high: { renderScale: 1, shadows: 'high', antialias: 'smaa', bloom: true },
  ultra: { renderScale: 1, shadows: 'high', antialias: 'smaa', bloom: true },
};

const KEY_NAMES = {
  Space: 'Space', Escape: 'Esc', Tab: 'Tab', Enter: 'Enter', Backspace: 'Backspace', CapsLock: 'Caps Lock',
  ShiftLeft: 'Left Shift', ShiftRight: 'Right Shift', ControlLeft: 'Left Ctrl', ControlRight: 'Right Ctrl',
  AltLeft: 'Left Alt', AltRight: 'Right Alt', MetaLeft: 'Left Meta', MetaRight: 'Right Meta',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
  Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Insert: 'Insert', Delete: 'Delete',
  Home: 'Home', End: 'End', PageUp: 'Page Up', PageDown: 'Page Down', ContextMenu: 'Menu',
  Mouse0: 'Left mouse', Mouse1: 'Middle mouse', Mouse2: 'Right mouse', Mouse3: 'Mouse 4', Mouse4: 'Mouse 5',
  WheelUp: 'Wheel up', WheelDown: 'Wheel down',
  NumpadAdd: 'Num +', NumpadSubtract: 'Num -', NumpadMultiply: 'Num *', NumpadDivide: 'Num /', NumpadEnter: 'Num Enter', NumpadDecimal: 'Num .',
};

let active = null; // the open instance, if any

/** True while a settings page is open (menus can use this to ignore their own hotkeys). */
export function isSettingsOpen() { return !!active; }
/** Close the open settings page, if any (runs its onClose). */
export function closeSettings() { active?.close(); }

export function keyLabel(code, svc) {
  if (!code) return '';
  try { const l = svc?.bindingLabel?.(code); if (l) return String(l); } catch { /* fall through */ }
  if (KEY_NAMES[code]) return KEY_NAMES[code];
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Numpad\d$/.test(code)) return 'Num ' + code.slice(6);
  if (/^F\d{1,2}$/.test(code)) return code;
  if (/^Mouse\d+$/.test(code)) return 'Mouse ' + (Number(code.slice(5)) + 1);
  return code.replace(/([a-z])([A-Z])/g, '$1 $2');
}

export function openSettings(ctx, container, { onClose, tab } = {}) {
  if (!container || typeof document === 'undefined') return null;
  active?.destroy();

  const svc = ctx?.services?.settings || null;
  const play = (name) => { try { ctx?.services?.audio?.play?.(name); } catch { /* audio optional */ } };
  let lastHoverSound = 0;
  const hoverSound = () => { const t = performance.now(); if (t - lastHoverSound > 45) { lastHoverSound = t; play('ui_hover'); } };
  const get = (k) => { try { return svc?.get ? svc.get(k) : ctx?.state?.settings?.[k]; } catch { return undefined; } };
  const set = (k, v) => {
    try {
      if (svc?.set) svc.set(k, v);
      else if (ctx?.state?.settings) { ctx.state.settings[k] = v; ctx.events?.emit?.('settings:changed', { key: k, value: v }); }
    } catch (err) { console.warn(`[settings] could not set ${k}`, err); }
  };

  const entries = buildEntries(svc, get);
  const tabs = Array.isArray(svc?.categories) && svc.categories.length
    ? svc.categories.map((c) => ({ id: c.id, label: c.label || humanize(c.id) }))
    : [...TABS];
  for (const e of entries) if (!tabs.some((t) => t.id === e.category)) tabs.push({ id: e.category, label: humanize(e.category) });
  const bindEntries = entries.filter((e) => e.type === 'keybind');
  const bindActions = bindEntries.length
    ? bindEntries.map((e) => ({ action: e.action || e.key.replace(/^(bind|binding|key)[._:-]?/i, ''), entry: e }))
    : ACTIONS.filter((a) => !HIDDEN_ACTIONS.has(a)).map((action) => ({ action, entry: null }));
  const perActionKeys = bindEntries.some((e) => e.key.startsWith('bind:'));
  const SLOT_NAMES = ['Primary', 'Secondary', 'Tertiary'];
  const slotCount = (entry) => Math.max(1, Math.min(3, Number(entry?.slots ?? svc?.bindingSlots ?? 2) || 2));

  // ---------- skeleton ----------
  const prevFocus = document.activeElement;
  const root = h('div', { id: 'bm-settings', class: 'bms', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Settings' });
  if (get('reduceMotion')) root.classList.add('is-calm');
  const tabList = h('div', { class: 'bms-tablist', role: 'tablist', 'aria-label': 'Settings categories' });
  const prevKey = h('span', { class: 'bms-key bms-tabkey', 'aria-hidden': 'true', text: 'Q' });
  const nextKey = h('span', { class: 'bms-key bms-tabkey', 'aria-hidden': 'true', text: 'E' });
  prevKey.addEventListener('click', () => switchTab(tabIndex - 1));
  nextKey.addEventListener('click', () => switchTab(tabIndex + 1));
  const head = h('header', { class: 'bms-head' },
    h('div', { class: 'bms-titlebar' },
      h('h1', { class: 'bms-title', text: 'Settings' }),
      h('p', { class: 'bms-applied' }, h('span', { class: 'bms-dot', 'aria-hidden': 'true' }), 'Changes apply immediately')),
    h('div', { class: 'bms-tabs' }, prevKey, tabList, nextKey));
  const list = h('div', { class: 'bms-list', role: 'tabpanel' });
  const infoCat = h('p', { class: 'bms-info-cat' });
  const infoTitle = h('h2', { class: 'bms-info-title' });
  const infoDesc = h('p', { class: 'bms-info-desc' });
  const infoOpt = h('p', { class: 'bms-info-opt' });
  const infoMeta = h('dl', { class: 'bms-info-meta' });
  const infoHints = h('div', { class: 'bms-info-hints' });
  const info = h('aside', { class: 'bms-info', 'aria-live': 'polite' }, h('div', { class: 'bms-info-inner' }, infoCat, infoTitle, infoDesc, infoOpt, infoMeta, infoHints));
  const body = h('main', { class: 'bms-body' }, h('div', { class: 'bms-listwrap' }, list), info);
  const notice = h('p', { class: 'bms-notice', role: 'status' });
  const resetBtn = h('button', { class: 'bms-btn', type: 'button', 'data-foot': '' }, 'Reset to defaults');
  const backBtn = h('button', { class: 'bms-btn bms-btn-primary', type: 'button', 'data-foot': '' }, h('span', { class: 'bms-key', 'aria-hidden': 'true', text: 'Esc' }), 'Back');
  const foot = h('footer', { class: 'bms-foot' },
    h('div', { class: 'bms-foot-hints', 'aria-hidden': 'true' },
      hint(['Up', 'Down'], 'Select'), hint(['Left', 'Right'], 'Change'), hint(['Q', 'E'], 'Category')),
    notice,
    h('div', { class: 'bms-actions' }, resetBtn, backBtn));
  root.append(head, body, foot);
  resetBtn.addEventListener('click', () => confirmReset('tab'));
  backBtn.addEventListener('click', () => close());
  resetBtn.addEventListener('pointerenter', hoverSound);
  backBtn.addEventListener('pointerenter', hoverSound);

  const tabButtons = tabs.map((t, i) => {
    const b = h('button', { class: 'bms-tab', type: 'button', role: 'tab', id: `bms-tab-${t.id}`, text: t.label });
    b.addEventListener('click', () => { if (i !== tabIndex) switchTab(i); });
    b.addEventListener('pointerenter', () => { if (i !== tabIndex) hoverSound(); });
    tabList.append(b);
    return b;
  });

  // ---------- state ----------
  let tabIndex = Math.max(0, tabs.findIndex((t) => t.id === tab));
  let ctrls = [];
  let lines = [];       // focus stops, top to bottom: { els: [focusable...], ctrl }
  let activeCtrl = null;
  let swallowUntil = 0; // eat the click that follows a mouse-button binding
  let lastEdited = null;
  let capture = null;   // { ctrl, slot, pending }
  let dropdown = null;  // { ctrl, hi }
  let dialog = null;    // { el, buttons }
  let closed = false;
  let noticeTimer = 0;
  let refreshQueued = false;
  const removers = [];
  const on = (target, type, fn, opts) => { target.addEventListener(type, fn, opts); removers.push(() => target.removeEventListener(type, fn, opts)); };

  // ---------- settings helpers ----------
  const valueOf = (e) => { const v = get(e.key); return v === undefined ? e.default : v; };
  function apply(e, v) {
    lastEdited = e.key;
    if (e.key === 'quality' && typeof svc?.applyPreset === 'function') {
      // Picking a preset in the menu applies all of it, discarding per-option tweaks.
      try { svc.applyPreset(v, { keepCustom: false }); } catch (err) { console.warn('[settings] applyPreset failed', err); set(e.key, v); }
    } else {
      set(e.key, v);
      if (e.key === 'quality') applyPresetFallback(v);
    }
    refreshAll();
    lastEdited = null;
  }
  function presets() {
    if (svc && svc.presets !== undefined) return svc.presets || null;
    return FALLBACK_PRESETS;
  }
  function presetFor(name) {
    const p = presets();
    if (!p) return null;
    if (Array.isArray(p)) { const f = p.find((x) => x?.value === name || x?.id === name); return f?.values || f?.settings || null; }
    const v = p[name];
    return v && typeof v === 'object' ? (v.values && typeof v.values === 'object' ? v.values : v) : null;
  }
  function applyPresetFallback(name) {
    const p = presetFor(name);
    if (!p) return;
    for (const [k, v] of Object.entries(p)) if (k !== 'quality' && get(k) !== undefined && !same(get(k), v)) set(k, v);
  }
  function presetInfo() {
    try { const st = svc?.presetState?.(); if (st && typeof st === 'object') return st; } catch { /* fall through */ }
    return null;
  }
  function qualityIsCustom() {
    const st = presetInfo();
    if (st) return !!st.custom;
    const p = presetFor(get('quality'));
    if (!p) return false;
    return Object.entries(p).some(([k, v]) => k !== 'quality' && get(k) !== undefined && !same(get(k), v));
  }
  function bindingsNow() {
    const stored = get('bindings');
    const base = stored && typeof stored === 'object' ? { ...DEFAULT_BINDINGS, ...stored } : (ctx?.input?.bindings || DEFAULT_BINDINGS);
    const out = {};
    for (const [a, codes] of Object.entries(base)) out[a] = Array.isArray(codes) ? [...codes] : [];
    if (perActionKeys) {
      // services.settings keeps slot positions ('bind:<action>' -> [code|null, ...])
      for (const { action } of bindActions) { const v = get(`bind:${action}`); if (Array.isArray(v)) out[action] = [...v]; }
    }
    return out;
  }
  const writeBindings = (map) => set('bindings', map);
  const actionLabel = (a) => {
    const e = bindActions.find((b) => b.action === a)?.entry;
    return e?.label || ACTION_INFO[a]?.[1] || humanize(a);
  };
  const label = (code) => keyLabel(code, svc);

  // ---------- rows ----------
  function rowShell(e, cls = '') {
    const name = h('span', { class: 'bms-label', text: e.label });
    const tag = h('span', { class: 'bms-tag' });
    const row = h('div', { class: `bms-row ${cls}`.trim(), 'data-key': e.key }, h('div', { class: 'bms-row-head' }, name, tag));
    return { row, tag };
  }
  function makeNav(row, role) {
    row.tabIndex = 0;
    row.setAttribute('data-nav', '');
    if (role) row.setAttribute('role', role);
  }

  function rangeCtrl(e) {
    const { row, tag } = rowShell(e, 'bms-row-range');
    makeNav(row, 'slider');
    row.setAttribute('aria-label', e.label);
    row.setAttribute('aria-valuemin', e.min);
    row.setAttribute('aria-valuemax', e.max);
    const fill = h('span', { class: 'bms-fill' });
    const mark = h('span', { class: 'bms-mark', title: 'Default' });
    const thumb = h('span', { class: 'bms-thumb' });
    const track = h('span', { class: 'bms-track' }, fill, mark, thumb);
    const hit = h('span', { class: 'bms-hit' }, track);
    const out = h('span', { class: 'bms-val' });
    row.append(h('div', { class: 'bms-ctl bms-range' }, hit, out));
    const span = e.max - e.min || 1;
    const ratio = (v) => clamp01((Number(v) - e.min) / span);
    if (typeof e.default === 'number') mark.style.left = `${ratio(e.default) * 100}%`; else mark.hidden = true;
    let dragging = false;
    const fromX = (x) => { const r = track.getBoundingClientRect(); return e.min + clamp01((x - r.left) / (r.width || 1)) * span; };
    const commit = (raw, sound) => {
      const v = snap(e, raw);
      if (!same(v, valueOf(e))) { apply(e, v); if (sound) hoverSound(); }
    };
    hit.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || capture || dialog) return;
      ev.preventDefault();
      dragging = true;
      try { hit.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
      row.focus({ preventScroll: true });
      setActive(ctrl);
      row.classList.add('is-drag');
      root.classList.add('is-dragging');
      commit(fromX(ev.clientX));
    });
    hit.addEventListener('pointermove', (ev) => { if (dragging) commit(fromX(ev.clientX)); });
    const end = () => { if (!dragging) return; dragging = false; row.classList.remove('is-drag'); root.classList.remove('is-dragging'); play('ui_confirm'); };
    hit.addEventListener('pointerup', end);
    hit.addEventListener('pointercancel', end);
    hit.addEventListener('lostpointercapture', end);
    let last;
    const ctrl = {
      e, row, tag, kind: 'range', navs: [row],
      adjust(dir, big) { const v = Number(valueOf(e)); commit((Number.isFinite(v) ? v : e.min) + dir * e.step * (big ? 10 : 1), true); },
      edge(dir) { commit(dir < 0 ? e.min : e.max, true); },
      activate() {},
      refresh(flash) {
        const v = valueOf(e);
        const p = ratio(v) * 100;
        fill.style.width = `${p}%`;
        thumb.style.left = `${p}%`;
        out.textContent = fmtRange(e, v);
        row.setAttribute('aria-valuenow', v);
        row.setAttribute('aria-valuetext', fmtRange(e, v));
        if (flash && last !== undefined && !same(last, v)) pulse(row);
        last = v;
      },
      current: () => fmtRange(e, valueOf(e)),
      defaultText: () => (e.default === undefined ? null : fmtRange(e, e.default)),
      hints: [[['Left', 'Right'], 'Adjust'], [['Shift'], 'Larger steps'], [['Home', 'End'], 'Min / max']],
    };
    return ctrl;
  }

  function choiceCtrl(e, options, isToggle) {
    const { row, tag } = rowShell(e, isToggle ? 'bms-row-toggle' : 'bms-row-seg');
    makeNav(row, 'radiogroup');
    row.setAttribute('aria-label', e.label);
    const seg = h('div', { class: 'bms-ctl bms-seg' });
    seg.style.setProperty('--n', options.length);
    const cells = options.map((o, i) => {
      const b = h('button', { class: 'bms-cell', type: 'button', tabindex: '-1', role: 'radio', text: o.label });
      b.addEventListener('click', () => { if (capture || dialog) return; row.focus({ preventScroll: true }); setActive(ctrl); choose(i); });
      seg.append(b);
      return b;
    });
    row.append(seg);
    const idx = () => options.findIndex((o) => same(o.value, valueOf(e)));
    const choose = (i) => {
      i = Math.max(0, Math.min(options.length - 1, i));
      if (i === idx() && !(e.key === 'quality' && qualityIsCustom())) return;
      apply(e, options[i].value);
      play('ui_confirm');
    };
    let last;
    const ctrl = {
      e, row, tag, kind: isToggle ? 'toggle' : 'select', navs: [row],
      adjust(dir) { const i = idx(); choose(i < 0 ? 0 : i + dir); },
      edge(dir) { choose(dir < 0 ? 0 : options.length - 1); },
      activate() { const i = idx(); choose(i < 0 ? 0 : (i + 1) % options.length); },
      refresh(flash) {
        const i = idx();
        cells.forEach((c, j) => { c.classList.toggle('is-on', j === i); c.setAttribute('aria-checked', String(j === i)); });
        if (e.key === 'quality') {
          const custom = qualityIsCustom();
          row.classList.toggle('is-custom', custom);
          tag.textContent = custom ? 'Custom' : '';
        }
        const v = valueOf(e);
        if (flash && last !== undefined && !same(last, v)) pulse(row);
        last = v;
      },
      current: () => (e.key === 'quality' && qualityIsCustom() ? `Custom, based on ${options[idx()]?.label ?? 'preset'}` : options[idx()]?.label ?? String(valueOf(e))),
      defaultText: () => options.find((o) => same(o.value, e.default))?.label ?? null,
      hints: isToggle ? [[['Enter'], 'Switch'], [['Left', 'Right'], 'Off / on']] : [[['Left', 'Right'], 'Change'], [['Enter'], 'Next option']],
    };
    return ctrl;
  }

  function dropCtrl(e, options) {
    const { row, tag } = rowShell(e, 'bms-row-dd');
    makeNav(row, 'button');
    row.setAttribute('aria-haspopup', 'listbox');
    row.setAttribute('aria-label', e.label);
    const text = h('span', { class: 'bms-dd-text' });
    const face = h('div', { class: 'bms-dd-face' }, text, h('span', { class: 'bms-chev', 'aria-hidden': 'true' }));
    const listEl = h('div', { class: 'bms-dd-list', role: 'listbox', hidden: true });
    const opts = options.map((o, i) => {
      const b = h('div', { class: 'bms-dd-opt', role: 'option', text: o.label });
      b.addEventListener('pointerenter', () => { if (dropdown?.ctrl === ctrl) { dropdown.hi = i; paint(); hoverSound(); } });
      b.addEventListener('click', (ev) => { ev.stopPropagation(); choose(i); closeDropdown(); });
      listEl.append(b);
      return b;
    });
    const box = h('div', { class: 'bms-ctl bms-dd' }, face);
    row.append(box);
    face.addEventListener('click', () => {
      if (capture || dialog) return;
      row.focus({ preventScroll: true }); setActive(ctrl);
      if (dropdown?.ctrl === ctrl) closeDropdown(); else open();
    });
    const idx = () => options.findIndex((o) => same(o.value, valueOf(e)));
    const choose = (i) => { i = Math.max(0, Math.min(options.length - 1, i)); if (i !== idx()) { apply(e, options[i].value); play('ui_confirm'); } };
    const paint = () => opts.forEach((o, j) => {
      o.classList.toggle('is-hi', dropdown?.ctrl === ctrl && j === dropdown.hi);
      o.classList.toggle('is-on', j === idx());
      o.setAttribute('aria-selected', String(j === idx()));
    });
    function open() {
      closeDropdown();
      dropdown = { ctrl, hi: Math.max(0, idx()) };
      // The list lives on the root (fixed) so the scrolling column cannot clip it.
      const r = face.getBoundingClientRect();
      const need = options.length * 44 + 2;
      const vh = window.innerHeight || 720;
      const up = r.bottom + need > vh - 72 && r.top - need > 24;
      listEl.style.left = `${r.left}px`;
      listEl.style.width = `${r.width}px`;
      listEl.style.top = `${up ? r.top - need : r.bottom - 1}px`;
      listEl.classList.toggle('is-up', up);
      listEl.hidden = false;
      root.append(listEl);
      row.classList.add('is-open');
      row.setAttribute('aria-expanded', 'true');
      paint();
      play('ui_confirm');
    }
    let last;
    const ctrl = {
      e, row, tag, kind: 'dropdown', navs: [row],
      open,
      owns: (el) => box.contains(el) || listEl.contains(el),
      close() { listEl.hidden = true; listEl.remove(); row.classList.remove('is-open'); row.setAttribute('aria-expanded', 'false'); },
      move(dir) { dropdown.hi = Math.max(0, Math.min(options.length - 1, dropdown.hi + dir)); paint(); hoverSound(); },
      edgeHi(dir) { dropdown.hi = dir < 0 ? 0 : options.length - 1; paint(); },
      pick() { choose(dropdown.hi); },
      adjust(dir) { const i = idx(); choose(i < 0 ? 0 : i + dir); },
      edge(dir) { choose(dir < 0 ? 0 : options.length - 1); },
      activate() { open(); },
      refresh(flash) {
        const v = valueOf(e);
        text.textContent = options[idx()]?.label ?? String(v ?? '');
        paint();
        if (flash && last !== undefined && !same(last, v)) pulse(row);
        last = v;
      },
      current: () => options[idx()]?.label ?? String(valueOf(e)),
      defaultText: () => options.find((o) => same(o.value, e.default))?.label ?? null,
      hints: [[['Enter'], 'Open list'], [['Left', 'Right'], 'Change']],
    };
    return ctrl;
  }

  function bindCtrl({ action, entry }) {
    const info = ACTION_INFO[action] || [];
    const name = entry?.label || info[1] || humanize(action);
    const note = h('span', { class: 'bms-note' });
    const row = h('div', { class: 'bms-row bms-row-bind', 'data-action': action },
      h('div', { class: 'bms-row-head' }, h('span', { class: 'bms-label', text: name }), note));
    const n = slotCount(entry);
    const slots = Array.from({ length: n }, (_, i) => {
      const b = h('button', { class: 'bms-slot', type: 'button', 'data-nav': '', 'data-slot': String(i), 'aria-label': `${name}, ${SLOT_NAMES[i].toLowerCase()} binding` });
      b.addEventListener('click', () => { if (!dialog && !capture) startCapture(ctrl, i); });
      return b;
    });
    const box = h('div', { class: 'bms-ctl bms-slots' }, ...slots);
    box.style.setProperty('--n', n);
    row.append(box);
    const ctrl = {
      e: { key: action, label: name, description: entry?.description || info[2] || '', group: entry?.group || info[0] || 'Bindings' },
      row, kind: 'keybind', action, navs: slots, slots,
      adjust() {}, edge() {}, activate() {},
      refresh(_flash, map, owners) {
        const codes = map[action] || [];
        const clashes = new Set();
        slots.forEach((b, i) => {
          if (capture?.ctrl === ctrl && capture.slot === i) return;
          const c = codes[i];
          b.textContent = c ? label(c) : 'Unbound';
          b.classList.toggle('is-empty', !c);
          const others = c ? (owners.get(c) || []).filter((a) => a !== action) : [];
          others.forEach((a) => clashes.add(a));
          b.classList.toggle('is-conflict', others.length > 0);
        });
        note.textContent = clashes.size ? `Also bound to ${[...clashes].map(actionLabel).join(', ')}` : '';
        row.classList.toggle('has-conflict', clashes.size > 0);
      },
      current: () => (bindingsNow()[action] || []).filter(Boolean).map(label).join(' / ') || 'Unbound',
      defaultText: () => (entry?.default || DEFAULT_BINDINGS[action] || []).filter(Boolean).map(label).join(' / ') || null,
      hints: [[['Enter'], 'Rebind'], [['Delete'], 'Clear slot'], [['Esc'], 'Cancel while listening']],
    };
    return ctrl;
  }

  function makeCtrl(e) {
    if (e.type === 'range') return rangeCtrl(e);
    if (e.type === 'toggle') return choiceCtrl(e, [{ value: false, label: 'Off' }, { value: true, label: 'On' }], true);
    const opts = e.options || [];
    const chars = opts.reduce((n, o) => n + String(o.label).length, 0);
    return opts.length <= 4 && chars <= 30 ? choiceCtrl(e, opts, false) : dropCtrl(e, opts);
  }

  // ---------- tab rendering ----------
  function renderTab(i, focusFirst) {
    closeDropdown();
    endCapture();
    tabIndex = (i + tabs.length) % tabs.length;
    tabButtons.forEach((b, j) => {
      b.classList.toggle('is-on', j === tabIndex);
      b.setAttribute('aria-selected', String(j === tabIndex));
      b.tabIndex = j === tabIndex ? 0 : -1;
    });
    list.setAttribute('aria-labelledby', tabButtons[tabIndex].id);
    list.textContent = '';
    ctrls = [];
    lines = [];
    activeCtrl = null;
    const cat = tabs[tabIndex].id;
    const own = entries.filter((e) => e.category === cat && e.type !== 'keybind');
    let group;
    for (const e of grouped(own)) {
      if (e.group !== group) { group = e.group; if (group) list.append(groupHead(group)); }
      const c = makeCtrl(e);
      list.append(c.row);
      ctrls.push(c);
      lines.push({ els: c.navs, ctrl: c });
    }
    if (cat === 'controls') {
      let bgroup;
      bindActions.forEach((b, j) => {
        const c = bindCtrl(b);
        if (j === 0) {
          const rb = h('button', { class: 'bms-link', type: 'button', text: 'Reset bindings' });
          rb.addEventListener('click', () => confirmReset('bindings'));
          rb.addEventListener('pointerenter', hoverSound);
          list.append(h('div', { class: 'bms-group bms-group-bind' },
            h('span', { class: 'bms-group-label', text: 'Key bindings' }),
            h('span', { class: 'bms-colhead', 'aria-hidden': 'true' }, ...SLOT_NAMES.slice(0, slotCount(b.entry)).map((t) => h('span', { text: t }))),
            rb));
          lines.push({ els: [rb], ctrl: null });
        }
        if (c.e.group !== bgroup) { bgroup = c.e.group; list.append(groupHead(bgroup, 'bms-group-sub')); }
        list.append(c.row);
        ctrls.push(c);
        lines.push({ els: c.navs, ctrl: c });
      });
    }
    if (!ctrls.length) list.append(h('p', { class: 'bms-empty', text: 'No options in this category yet.' }));
    ctrls.forEach((c, j) => { c.index = j; wireRow(c); });
    refreshAll(false);
    list.scrollTop = 0;
    list.classList.remove('is-enter');
    void list.offsetWidth;
    list.classList.add('is-enter');
    if (ctrls[0]) setActive(ctrls[0], true);
    else showInfo(null);
    if (focusFirst) ctrls[0]?.navs[0]?.focus({ preventScroll: true });
  }
  function switchTab(i, focusTo) {
    if (dialog) return;
    renderTab(i, false);
    play('ui_confirm');
    if (focusTo === 'tab') tabButtons[tabIndex].focus({ preventScroll: true });
    else if (focusTo === 'list') (lines[0]?.els[0] || tabButtons[tabIndex]).focus({ preventScroll: true });
  }
  function groupHead(text, cls = '') {
    return h('div', { class: `bms-group ${cls}`.trim() }, h('span', { class: 'bms-group-label', text }));
  }
  function wireRow(c) {
    c.row.addEventListener('pointerover', (ev) => {
      if (capture || dropdown || dialog || root.classList.contains('is-dragging')) return;
      const nav = ev.target.closest?.('[data-nav]');
      const target = nav && c.row.contains(nav) ? nav : (c.navs.includes(c.row) ? c.row : null);
      if (target && document.activeElement !== target) target.focus({ preventScroll: true });
      setActive(c);
    });
  }
  function setActive(c, silent) {
    if (!c || c === activeCtrl) return;
    activeCtrl?.row.classList.remove('is-active');
    activeCtrl = c;
    c.row.classList.add('is-active');
    showInfo(c);
    if (!silent) hoverSound();
  }
  function showInfo(c) {
    infoMeta.textContent = '';
    infoHints.textContent = '';
    if (!c) { infoCat.textContent = tabs[tabIndex].label; infoTitle.textContent = ''; infoDesc.textContent = ''; infoOpt.textContent = ''; return; }
    infoCat.textContent = c.e.group ? `${tabs[tabIndex].label} / ${c.e.group}` : tabs[tabIndex].label;
    infoTitle.textContent = c.e.label;
    infoDesc.textContent = c.e.description || '';
    const opt = c.e.options?.find((o) => same(o.value, valueOf(c.e)));
    infoOpt.textContent = opt?.description ? `${opt.label}: ${opt.description}` : '';
    const meta = [['Current', c.current()]];
    const d = c.defaultText();
    if (d != null) meta.push(['Default', d]);
    if (c.e.key === 'quality') {
      const st = presetInfo();
      const changed = (st?.customized || []).map(labelFor);
      if (changed.length) meta.push(['Changed', changed.join(', ')]);
    }
    if (c.e.requiresRestart) meta.push(['Applies', 'After restart']);
    if (c.e.dependsOn && !get(c.e.dependsOn)) meta.push(['Requires', `${labelFor(c.e.dependsOn)} on`]);
    for (const [k, v] of meta) infoMeta.append(h('dt', { text: k }), h('dd', { text: v }));
    for (const [keys, text] of c.hints || []) infoHints.append(hint(keys, text));
  }
  const labelFor = (key) => entries.find((e) => e.key === key)?.label || META[key]?.label || humanize(key);

  function refreshAll(flash = true) {
    const map = bindingsNow();
    const owners = new Map();
    for (const { action } of bindActions) for (const c of map[action] || []) { if (!c) continue; if (!owners.has(c)) owners.set(c, []); owners.get(c).push(action); }
    for (const c of ctrls) {
      c.refresh(flash && c.e.key !== lastEdited, map, owners);
      if (c.e.dependsOn) c.row.classList.toggle('is-dim', !get(c.e.dependsOn));
    }
    root.classList.toggle('is-calm', !!get('reduceMotion'));
    if (activeCtrl) showInfo(activeCtrl);
  }
  function queueRefresh() {
    if (refreshQueued || closed) return;
    refreshQueued = true;
    queueMicrotask(() => { refreshQueued = false; if (!closed) refreshAll(); });
  }

  // ---------- key binding capture ----------
  function startCapture(c, slot) {
    closeDropdown();
    endCapture();
    capture = { ctrl: c, slot, pending: null };
    const b = c.slots[slot];
    b.classList.add('is-listening');
    b.textContent = 'Press a key';
    root.classList.add('is-capturing');
    setActive(c, true);
    b.focus({ preventScroll: true });
    say('Press a key or mouse button. Esc cancels.', 'info', 0);
    play('ui_confirm');
  }
  function endCapture() {
    if (!capture) return;
    const b = capture.ctrl.slots[capture.slot];
    b.classList.remove('is-listening', 'is-pending');
    root.classList.remove('is-capturing');
    capture = null;
    refreshAll(false);
  }
  function commitCapture(code) {
    swallowUntil = performance.now() + 450;
    const { ctrl, slot, pending } = capture;
    const action = ctrl.action;
    const force = !!pending && pending.code === code;
    let res;
    if (typeof svc?.rebind === 'function') {
      // Ask first ('reject'); a second press of the same key confirms and swaps.
      try { res = svc.rebind(action, code, slot, { policy: force ? 'swap' : 'reject' }) || {}; } catch (err) { console.warn('[settings] rebind failed', err); res = { ok: false }; }
    } else res = localRebind(action, code, slot);
    const other = conflictName(res.conflict, action);
    if (res.ok === false) {
      const b = ctrl.slots[slot];
      if (other && (!res.reason || res.reason === 'conflict')) {
        capture.pending = { code, other };
        b.classList.add('is-pending');
        b.textContent = label(code);
        say(`${label(code)} is already used by ${actionLabel(other)}. Press ${label(code)} again to swap, or Esc to cancel.`, 'warn', 0);
      } else {
        capture.pending = null;
        b.classList.remove('is-pending');
        b.textContent = 'Press a key';
        const why = res.reason === 'reserved'
          ? (code === 'Escape' ? 'Esc is reserved for Pause.' : `${label(code)} is reserved by the system.`)
          : `${label(code)} cannot be bound.`;
        say(`${why} Try another key.`, 'warn', 0);
      }
      play('ui_back');
      return;
    }
    endCapture();
    play('ui_confirm');
    if (other) {
      const map = bindingsNow();
      if ((map[other] || []).includes(code)) say(`${label(code)} is also bound to ${actionLabel(other)}.`, 'warn');
      else if (res.swapped) say(`${actionLabel(action)} set to ${label(code)}. ${actionLabel(other)} now uses ${label(res.swapped)}.`, 'info');
      else say(`${actionLabel(action)} set to ${label(code)}. ${actionLabel(other)} no longer uses it.`, 'info');
    } else say(`${actionLabel(action)} set to ${label(code)}.`, 'info');
  }
  function localRebind(action, code, slot) {
    const map = bindingsNow();
    let conflict = null;
    for (const [a, codes] of Object.entries(map)) {
      if (a !== action && codes.includes(code)) { conflict = a; map[a] = codes.filter((c) => c !== code); }
    }
    placeCode(map, action, slot, code);
    writeBindings(map);
    return { ok: true, conflict };
  }
  function placeCode(map, action, slot, code) {
    const arr = [...(map[action] || [])];
    const at = arr.indexOf(code);
    if (at !== -1 && at !== slot) arr[at] = arr[slot]; // swap within the action
    arr[slot] = code;
    map[action] = arr.filter(Boolean);
  }
  function clearSlot(c, slot) {
    const map = bindingsNow();
    const arr = [...(map[c.action] || [])];
    const gone = arr[slot];
    if (!gone) return;
    let done = false;
    if (typeof svc?.clearBinding === 'function') {
      try { done = svc.clearBinding(c.action, slot)?.ok !== false; } catch (err) { console.warn('[settings] clearBinding failed', err); }
    }
    if (!done) { arr.splice(slot, 1); map[c.action] = arr.filter(Boolean); writeBindings(map); }
    refreshAll(false);
    play('ui_back');
    say(`${label(gone)} removed from ${actionLabel(c.action)}.`, 'info');
  }

  // ---------- dropdown ----------
  function closeDropdown() {
    if (!dropdown) return;
    dropdown.ctrl.close();
    dropdown = null;
  }

  // ---------- reset + confirm dialog ----------
  function confirmReset(scope) {
    if (dialog) return;
    closeDropdown();
    endCapture();
    const t = tabs[tabIndex];
    const isBind = scope === 'bindings';
    const title = isBind ? 'Reset key bindings?' : `Reset ${t.label.toLowerCase()} settings?`;
    const text = isBind
      ? 'Every action returns to its default keys. Your other control options are kept.'
      : t.id === 'controls'
        ? 'Key bindings and control options return to their defaults. Other categories are not affected.'
        : `Every ${t.label.toLowerCase()} option returns to its default value. Other categories are not affected.`;
    const cancel = h('button', { class: 'bms-btn', type: 'button', text: 'Cancel' });
    const ok = h('button', { class: 'bms-btn bms-btn-danger', type: 'button', text: 'Reset' });
    const box = h('div', { class: 'bms-dialog', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'bms-dlg-t', 'aria-describedby': 'bms-dlg-d' },
      h('h3', { class: 'bms-dialog-title', id: 'bms-dlg-t', text: title }),
      h('p', { class: 'bms-dialog-text', id: 'bms-dlg-d', text }),
      h('div', { class: 'bms-dialog-actions' }, cancel, ok));
    const el = h('div', { class: 'bms-modal' }, box);
    el.addEventListener('pointerdown', (ev) => { if (ev.target === el) closeDialog(); });
    cancel.addEventListener('click', () => closeDialog());
    ok.addEventListener('click', () => { closeDialog(true); doReset(scope); });
    for (const b of [cancel, ok]) b.addEventListener('pointerenter', () => { b.focus({ preventScroll: true }); hoverSound(); });
    root.append(el);
    dialog = { el, buttons: [cancel, ok], returnFocus: document.activeElement };
    root.classList.add('has-dialog');
    cancel.focus({ preventScroll: true });
    play('ui_confirm');
  }
  function closeDialog(silent) {
    if (!dialog) return;
    const { el, returnFocus } = dialog;
    dialog = null;
    el.remove();
    root.classList.remove('has-dialog');
    if (!silent) play('ui_back');
    if (returnFocus && root.contains(returnFocus)) returnFocus.focus({ preventScroll: true });
  }
  function doReset(scope) {
    const t = tabs[tabIndex];
    if (scope !== 'bindings' && typeof svc?.reset === 'function' && Array.isArray(svc.categories)) {
      try { svc.reset(t.id); } catch (err) { console.warn('[settings] reset failed', err); }
    } else if (scope !== 'bindings') {
      const own = entries.filter((e) => e.category === t.id && e.type !== 'keybind' && e.default !== undefined);
      // quality first so its preset cannot overwrite the per-option defaults that follow
      own.sort((a, b) => (b.key === 'quality') - (a.key === 'quality'));
      for (const e of own) if (!same(get(e.key), e.default)) set(e.key, clone(e.default));
    }
    if (scope === 'bindings' || (t.id === 'controls' && !Array.isArray(svc?.categories))) {
      try { if (typeof svc?.resetBindings === 'function') svc.resetBindings(); else set('bindings', null); } catch (err) { console.warn('[settings] resetBindings failed', err); }
    }
    refreshAll(true);
    play('ui_confirm');
    say(scope === 'bindings' ? 'Key bindings restored to defaults.' : `${t.label} settings restored to defaults.`, 'info');
  }

  // ---------- notices ----------
  function say(text, kind = 'info', ttl = 4500) {
    clearTimeout(noticeTimer);
    notice.textContent = text;
    notice.className = `bms-notice is-${kind} is-shown`;
    if (ttl) noticeTimer = setTimeout(() => { notice.classList.remove('is-shown'); }, ttl);
  }

  // ---------- keyboard ----------
  const lineOf = (el) => lines.findIndex((l) => l.els.includes(el));
  function focusNav(el) {
    if (!el) return;
    el.focus({ preventScroll: true });
    if (list.contains(el)) el.scrollIntoView?.({ block: 'nearest' });
    const l = lines[lineOf(el)];
    if (l?.ctrl) setActive(l.ctrl);
    else hoverSound();
  }
  function moveLine(from, dir) {
    const li = lineOf(from);
    const col = Math.max(0, lines[li].els.indexOf(from));
    const j = li + dir;
    if (j < 0) { tabButtons[tabIndex].focus({ preventScroll: true }); hoverSound(); return; }
    if (j >= lines.length) { resetBtn.focus({ preventScroll: true }); hoverSound(); return; }
    const els = lines[j].els;
    focusNav(els[Math.min(col, els.length - 1)]);
  }
  function trapTab(ev) {
    const scope = dialog ? dialog.el : root;
    const items = [...scope.querySelectorAll('button:not([tabindex="-1"]):not([disabled]), [tabindex="0"]')].filter((x) => x.offsetParent !== null || x === document.activeElement);
    if (!items.length) return;
    const i = items.indexOf(document.activeElement);
    if (ev.shiftKey && (i <= 0)) { ev.preventDefault(); items[items.length - 1].focus(); }
    else if (!ev.shiftKey && (i === -1 || i === items.length - 1)) { ev.preventDefault(); items[0].focus(); }
  }

  function onKeyDown(ev) {
    if (closed) return;
    if (!root.isConnected) { destroy(); return; }
    ev.stopPropagation();
    root.classList.add('is-kb');
    const code = ev.code;
    if (capture) {
      ev.preventDefault();
      if (ev.repeat) return;
      if (code === 'Escape') { endCapture(); play('ui_back'); say('Binding unchanged.', 'info'); return; }
      if (code) commitCapture(code);
      return;
    }
    if (dialog) {
      if (code === 'Escape') { ev.preventDefault(); closeDialog(); }
      else if (code === 'Tab') trapTab(ev);
      else if (code === 'ArrowLeft' || code === 'ArrowRight') {
        ev.preventDefault();
        const i = dialog.buttons.indexOf(document.activeElement);
        dialog.buttons[(i + (code === 'ArrowLeft' ? -1 : 1) + 2) % 2].focus();
        hoverSound();
      }
      return;
    }
    if (dropdown) {
      const d = dropdown.ctrl;
      if (code === 'ArrowDown' || code === 'ArrowUp') { ev.preventDefault(); d.move(code === 'ArrowDown' ? 1 : -1); }
      else if (code === 'Home' || code === 'End') { ev.preventDefault(); d.edgeHi(code === 'Home' ? -1 : 1); }
      else if (code === 'Enter' || code === 'NumpadEnter' || code === 'Space') { ev.preventDefault(); d.pick(); closeDropdown(); }
      else if (code === 'Escape' || code === 'Tab') { ev.preventDefault(); closeDropdown(); play('ui_back'); }
      return;
    }
    if (code === 'Escape') { ev.preventDefault(); close(); return; }
    if (code === 'Tab') { trapTab(ev); return; }
    if (code === 'KeyQ' || code === 'PageUp' || code === 'KeyE' || code === 'PageDown') {
      ev.preventDefault();
      const onTabs = tabButtons.includes(document.activeElement);
      switchTab(tabIndex + (code === 'KeyQ' || code === 'PageUp' ? -1 : 1), onTabs ? 'tab' : 'list');
      return;
    }

    const focus = document.activeElement;
    const tabI = tabButtons.indexOf(focus);
    if (tabI !== -1) {
      if (code === 'ArrowLeft' || code === 'ArrowRight') { ev.preventDefault(); switchTab(tabIndex + (code === 'ArrowLeft' ? -1 : 1), 'tab'); }
      else if (code === 'ArrowDown') { ev.preventDefault(); focusNav(lines[0]?.els[0] || resetBtn); }
      return;
    }
    if (focus === resetBtn || focus === backBtn) {
      if (code === 'ArrowLeft' || code === 'ArrowRight') { ev.preventDefault(); (focus === resetBtn ? backBtn : resetBtn).focus(); hoverSound(); }
      else if (code === 'ArrowUp') { ev.preventDefault(); focusNav(lines.at(-1)?.els[0] || tabButtons[tabIndex]); }
      return;
    }
    const li = lineOf(focus);
    if (li === -1) {
      if (code.startsWith('Arrow')) { ev.preventDefault(); focusNav(lines[0]?.els[0] || backBtn); }
      return;
    }
    const line = lines[li];
    const c = line.ctrl;
    switch (code) {
      case 'ArrowUp': case 'ArrowDown': ev.preventDefault(); moveLine(focus, code === 'ArrowDown' ? 1 : -1); break;
      case 'ArrowLeft': case 'ArrowRight': {
        ev.preventDefault();
        const dir = code === 'ArrowLeft' ? -1 : 1;
        if (line.els.length > 1) { const n = line.els[line.els.indexOf(focus) + dir]; if (n) { n.focus({ preventScroll: true }); hoverSound(); } }
        else c?.adjust(dir, ev.shiftKey);
        break;
      }
      case 'Home': case 'End': ev.preventDefault(); c?.edge(code === 'Home' ? -1 : 1); break;
      case 'Enter': case 'NumpadEnter': case 'Space':
        if (c && c.kind !== 'keybind') { ev.preventDefault(); c.activate(); }
        break;
      case 'Delete': case 'Backspace':
        if (c?.kind === 'keybind') { ev.preventDefault(); clearSlot(c, Math.max(0, line.els.indexOf(focus))); }
        break;
      default: break;
    }
  }
  function onPointerDown(ev) {
    if (closed) return;
    if (!root.isConnected) { destroy(); return; }
    if (capture) {
      // Any mouse button binds while listening; the click that started listening has already landed.
      ev.preventDefault(); ev.stopPropagation();
      commitCapture(`Mouse${ev.button}`);
      return;
    }
    if (dropdown && !dropdown.ctrl.owns(ev.target)) closeDropdown();
  }
  function onClick(ev) {
    if (performance.now() < swallowUntil) { ev.preventDefault(); ev.stopPropagation(); swallowUntil = 0; }
  }
  function onWheel(ev) {
    if (!capture || closed) return;
    ev.preventDefault(); ev.stopPropagation();
    commitCapture(ev.deltaY < 0 ? 'WheelUp' : 'WheelDown');
  }
  function onPointerMove() { if (root.classList.contains('is-kb')) root.classList.remove('is-kb'); }

  // ---------- lifecycle ----------
  function destroy() {
    if (closed) return;
    closed = true;
    clearTimeout(noticeTimer);
    while (removers.length) removers.pop()();
    if (active === inst) active = null;
    const restore = prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function' ? prevFocus : null;
    if (!root.isConnected || root.classList.contains('is-calm')) root.remove();
    else {
      root.classList.add('is-leaving');
      root.style.pointerEvents = 'none';
      setTimeout(() => root.remove(), 140);
    }
    try { restore?.focus({ preventScroll: true }); } catch { /* ignore */ }
  }
  function close() {
    if (closed) return;
    play('ui_back');
    destroy();
    try { onClose?.(); } catch (err) { console.error('[settings] onClose failed', err); }
  }
  const inst = { close, destroy, root };

  on(window, 'keydown', onKeyDown, true);
  on(window, 'pointerdown', onPointerDown, true);
  on(window, 'wheel', onWheel, { capture: true, passive: false });
  on(window, 'pointermove', onPointerMove, { passive: true });
  on(window, 'click', onClick, true);
  on(window, 'resize', () => closeDropdown());
  list.addEventListener('scroll', () => { if (dropdown) closeDropdown(); }, { passive: true });
  root.addEventListener('contextmenu', (ev) => ev.preventDefault());
  const off = ctx?.events?.on?.('settings:changed', queueRefresh);
  if (typeof off === 'function') removers.push(off);

  container.append(root);
  active = inst;
  renderTab(tabIndex, false);
  // Keyboard users land on the first option; mouse users see no focus ring until they press a key.
  (lines[0]?.els[0] || backBtn).focus({ preventScroll: true });
  return inst;
}

// ---------- pure helpers ----------
function buildEntries(svc, get) {
  const raw = Array.isArray(svc?.schema) ? svc.schema : [];
  const out = [];
  const seen = new Set();
  for (const s of raw) {
    if (!s || !s.key || s.hidden || seen.has(s.key)) continue;
    const e = normalize(s);
    if (e) { out.push(e); seen.add(s.key); }
  }
  for (const [key, m] of Object.entries(META)) {
    if (seen.has(key) || get(key) === undefined) continue;
    const e = normalize({ key, default: m.def });
    if (e) out.push(e);
  }
  return out;
}

function normalize(s) {
  const m = META[s.key] || {};
  const type = s.type || m.type;
  if (!['range', 'toggle', 'select', 'keybind'].includes(type)) return null;
  const e = {
    key: s.key,
    category: s.category || m.cat || 'gameplay',
    label: s.label || m.label || humanize(s.key),
    description: s.description || s.desc || m.desc || '',
    type,
    default: s.default !== undefined ? s.default : m.def,
    group: s.group || s.section || m.group || null,
    unit: s.unit ?? m.unit,
    format: s.format,
    slots: s.slots,
    requiresRestart: !!s.requiresRestart,
    dependsOn: s.dependsOn || m.dependsOn || null,
    action: s.action,
  };
  if (type === 'range') {
    e.min = finite(s.min, m.min, 0);
    e.max = finite(s.max, m.max, 1);
    e.step = finite(s.step, m.step, (e.max - e.min) / 100) || 0.01;
  }
  if (type === 'select') {
    e.options = (s.options || m.options || []).map((o) => (o && typeof o === 'object'
      ? { value: o.value, label: o.label ?? optionLabel(o.value), description: o.description || '' }
      : { value: o, label: optionLabel(o) }));
  }
  return e;
}

function grouped(list) {
  const order = [];
  const by = new Map();
  for (const e of list) {
    const g = e.group || '';
    if (!by.has(g)) { by.set(g, []); order.push(g); }
    by.get(g).push(e);
  }
  if (by.has('') && order.length > 1) {
    order.splice(order.indexOf(''), 1);
    order.unshift('');
    for (const e of by.get('')) e.group = 'General';
  }
  return order.flatMap((g) => by.get(g));
}

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c);
  return el;
}

function hint(keys, text) {
  const GLYPH = { Up: '\u2191', Down: '\u2193', Left: '\u2190', Right: '\u2192' };
  return h('span', { class: 'bms-hint' }, ...keys.map((k) => h('span', { class: 'bms-key', text: GLYPH[k] || k })), h('span', { class: 'bms-hint-text', text }));
}

function pulse(row) {
  row.classList.remove('is-updated');
  void row.offsetWidth;
  row.classList.add('is-updated');
}

function fmtRange(e, v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '--';
  switch (e.format) {
    case 'percent': return `${Math.round(n * 100)}%`;
    case 'degrees': return `${Math.round(n)}\u00b0`;
    case 'multiplier': return `${n.toFixed(2)}\u00d7`;
    case 'decimal': return n.toFixed(2);
    default: break;
  }
  const unit = e.unit;
  if (unit === '%' || (unit == null && e.min >= 0 && e.max <= 1.5 && e.step < 1 && !/sensitivity/i.test(e.key))) return `${Math.round(n * 100)}%`;
  if (unit === 'deg' || unit === '\u00b0' || (unit == null && e.key === 'fov')) return `${Math.round(n)}\u00b0`;
  const d = Math.min(2, decimals(e.step));
  const s = n.toFixed(d);
  return unit ? `${s}${unit === 'x' || unit === '\u00d7' ? '\u00d7' : ` ${unit}`}` : s;
}

function snap(e, v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return e.min;
  const stepped = e.min + Math.round((n - e.min) / e.step) * e.step;
  const c = Math.min(e.max, Math.max(e.min, stepped));
  return Number(c.toFixed(decimals(e.step) + 1));
}

function decimals(step) {
  const s = String(step);
  if (s.includes('e-')) return Number(s.split('e-')[1]) || 0;
  const i = s.indexOf('.');
  return i < 0 ? 0 : s.length - i - 1;
}

function conflictName(c, self) {
  if (!c) return null;
  const a = typeof c === 'string' ? c : Array.isArray(c) ? c.find((x) => x !== self) : c.action || c.with || c.other || null;
  return a && a !== self ? a : null;
}

function same(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-6;
  return a === b;
}
const clone = (v) => (v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v);
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x || 0);
const finite = (...xs) => { for (const x of xs) if (typeof x === 'number' && Number.isFinite(x)) return x; return 0; };
const optionLabel = (v) => (OPTION_LABELS[v] ?? (typeof v === 'string' && v ? v[0].toUpperCase() + v.slice(1) : String(v)));
const humanize = (k) => String(k).replace(/([a-z])([A-Z0-9])/g, '$1 $2').replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase()).replace(/ ([A-Z])/g, (_, c) => ` ${c.toLowerCase()}`);
