// Shared UI control primitives: knob, fader, button. Every panel builds with these
// so interaction (drag, wheel, keys, double-click reset, MIDI learn) is identical
// everywhere. Styles live in css/tokens.css (.ctl-*).
//
// Any control created with an `id` is put in `registry`, which MIDI learn and
// keyboard mapping use:
//   registry.get(id) -> {id, kind:'knob'|'fader'|'button', label, el,
//                        setNorm(0..1) (knob/fader/select), press()/release() (button), getNorm()}
// set()/setNorm() ignore NaN / Infinity / non-numbers (a bad MIDI value or a bug elsewhere
// cannot push NaN into the audio graph through a control's onChange).

import { clamp } from './util.js';

const finite = x => typeof x === 'number' && Number.isFinite(x);

export const registry = new Map();
const reg = (id, entry) => { if (id) { entry.id = id; registry.set(id, entry); entry.el.dataset.ctl = id; } };

const ARC = 270, R = 15, C = 2 * Math.PI * R, ARCLEN = C * ARC / 360;
const SVGNS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs) => { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };

/**
 * knob({id, label, min=-1, max=1, value, def=value, bipolar=(min<0<max), size:'sm'|'md'|'lg',
 *       color, fmt: v => string (tooltip/readout), onChange: v => {}})
 * Drag up/down (Shift = fine), mouse wheel, arrow keys, double-click resets to def.
 * Bipolar knobs have a centre detent.
 */
export function knob(o = {}) {
  const min = o.min ?? -1, max = o.max ?? 1, def = o.def ?? o.value ?? (min < 0 && max > 0 ? 0 : min);
  const bipolar = o.bipolar ?? (min < 0 && max > 0);
  let v = o.value ?? def;
  const el = document.createElement('div');
  el.className = `ctl-knob size-${o.size || 'md'}${o.cls ? ' ' + o.cls : ''}`;
  el.tabIndex = 0; el.setAttribute('role', 'slider');
  el.setAttribute('aria-label', o.aria || o.label || 'knob');
  el.setAttribute('aria-valuemin', min); el.setAttribute('aria-valuemax', max);
  if (o.color) el.style.setProperty('--knob-color', o.color);
  const s = svg('svg', { viewBox: '0 0 40 40', 'aria-hidden': 'true' });
  const trk = svg('circle', { cx: 20, cy: 20, r: R, class: 'trk', transform: 'rotate(135 20 20)', 'stroke-dasharray': `${ARCLEN} ${C}` });
  const arc = svg('circle', { cx: 20, cy: 20, r: R, class: 'arc', transform: 'rotate(135 20 20)' });
  const cap = svg('circle', { cx: 20, cy: 20, r: 11, class: 'cap' });
  const ptr = svg('line', { x1: 20, y1: 11, x2: 20, y2: 16, class: 'ptr' });
  s.append(trk, arc, cap, ptr); el.append(s);
  if (o.label) { const l = document.createElement('span'); l.className = 'ctl-label'; l.textContent = o.label; el.append(l); }

  const norm = x => (x - min) / (max - min);
  const render = () => {
    const t = norm(v), z = bipolar ? norm(0) : 0, a = Math.min(t, z), b = Math.max(t, z);
    arc.setAttribute('stroke-dasharray', `${Math.max(0.001, (b - a) * ARCLEN)} ${C}`);
    arc.setAttribute('stroke-dashoffset', `${-a * ARCLEN}`);
    ptr.setAttribute('transform', `rotate(${-135 + t * ARC} 20 20)`);
    el.setAttribute('aria-valuenow', v.toFixed(3));
    el.title = (o.label ? o.label + ': ' : '') + (o.fmt ? o.fmt(v) : v.toFixed(2));
    el.classList.toggle('is-off-center', bipolar && Math.abs(v) > 1e-3);
  };
  const set = (x, silent) => {
    if (!finite(x)) return;
    x = clamp(x, min, max);
    if (bipolar && Math.abs(x) < (max - min) * 0.012) x = 0; // centre detent
    if (x === v && !silent) { render(); return; }
    v = x; render(); if (!silent) o.onChange?.(v);
  };
  el.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault(); el.focus(); el.setPointerCapture(e.pointerId);
    let y = e.clientY;
    el.onpointermove = ev => { const dy = y - ev.clientY; y = ev.clientY; set(v + dy / 180 * (max - min) * (ev.shiftKey ? 0.2 : 1)); };
    el.onpointerup = el.onpointercancel = () => { el.onpointermove = null; };
  });
  el.addEventListener('wheel', e => { e.preventDefault(); set(v - Math.sign(e.deltaY) * (max - min) / (e.shiftKey ? 200 : 50)); }, { passive: false });
  el.addEventListener('dblclick', () => set(def));
  el.addEventListener('keydown', e => {
    const d = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
    if (d) { e.preventDefault(); set(v + d * (max - min) / (e.shiftKey ? 200 : 40)); }
  });
  render();
  const api = { el, kind: 'knob', label: o.label, set, get: () => v, setNorm: t => finite(t) && set(min + clamp(t, 0, 1) * (max - min)), getNorm: () => norm(v), reset: () => set(def) };
  reg(o.id, api);
  return api;
}

/**
 * fader({id, label, orient:'v'|'h', min=0, max=1, value, def, invert=false (v: top = max unless invert),
 *        onChange, fmt, cls})
 * Click on the rail jumps there; drag the cap moves relatively. Double-click resets.
 * Size it with CSS (.ctl-fader.v has a default height; override per panel).
 */
export function fader(o = {}) {
  const min = o.min ?? 0, max = o.max ?? 1, def = o.def ?? o.value ?? min, orient = o.orient || 'v';
  let v = o.value ?? def;
  const el = document.createElement('div');
  el.className = `ctl-fader ${orient}${o.cls ? ' ' + o.cls : ''}`;
  el.tabIndex = 0; el.setAttribute('role', 'slider');
  el.setAttribute('aria-label', o.aria || o.label || 'fader');
  el.setAttribute('aria-orientation', orient === 'v' ? 'vertical' : 'horizontal');
  el.setAttribute('aria-valuemin', min); el.setAttribute('aria-valuemax', max);
  const rail = document.createElement('div'); rail.className = 'rail';
  const capEl = document.createElement('div'); capEl.className = 'cap';
  el.append(rail, capEl);
  if (o.ticks) { const t = document.createElement('div'); t.className = 'ticks'; el.append(t); }
  // t = 0..1 along the fader's visual axis (left->right, bottom->top; invert flips)
  const toT = x => { let t = (x - min) / (max - min); return o.invert ? 1 - t : t; };
  const fromT = t => min + (o.invert ? 1 - t : t) * (max - min);
  const render = () => {
    el.style.setProperty('--t', toT(v).toFixed(4));
    el.setAttribute('aria-valuenow', v.toFixed(3));
    el.title = (o.label ? o.label + ': ' : '') + (o.fmt ? o.fmt(v) : v.toFixed(2));
  };
  const set = (x, silent) => { if (!finite(x)) return; x = clamp(x, min, max); if (x === v && !silent) return render(); v = x; render(); if (!silent) o.onChange?.(v); };
  const tAt = e => {
    const r = el.getBoundingClientRect(), capPx = orient === 'v' ? capEl.offsetHeight : capEl.offsetWidth;
    const scale = orient === 'v' ? r.height / (el.offsetHeight || r.height) : r.width / (el.offsetWidth || r.width);
    const c = capPx * scale;
    return orient === 'v' ? 1 - (e.clientY - r.top - c / 2) / (r.height - c) : (e.clientX - r.left - c / 2) / (r.width - c);
  };
  el.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault(); el.focus(); el.setPointerCapture(e.pointerId);
    const onCap = e.target === capEl;
    let last = tAt(e);
    if (!onCap) set(fromT(clamp(last, 0, 1)));
    el.onpointermove = ev => {
      const t = tAt(ev), f = ev.shiftKey ? 0.2 : 1;
      set(fromT(clamp(toT(v) + (t - last) * f, 0, 1))); last = t;
    };
    el.onpointerup = el.onpointercancel = () => { el.onpointermove = null; };
  });
  el.addEventListener('wheel', e => { e.preventDefault(); set(fromT(clamp(toT(v) - Math.sign(e.deltaY) / (e.shiftKey ? 200 : 40), 0, 1))); }, { passive: false });
  el.addEventListener('dblclick', () => set(def));
  el.addEventListener('keydown', e => {
    const d = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
    if (d) { e.preventDefault(); set(fromT(clamp(toT(v) + d / (e.shiftKey ? 400 : 50), 0, 1))); }
  });
  render();
  const api = { el, kind: 'fader', label: o.label, set, get: () => v, setNorm: t => finite(t) && set(fromT(o.invert ? 1 - clamp(t, 0, 1) : clamp(t, 0, 1))), getNorm: () => (v - min) / (max - min), reset: () => set(def) };
  reg(o.id, api);
  return api;
}

/**
 * button({id, label, html (trusted static markup only), title, mode:'trigger'|'toggle'|'momentary',
 *         color (lit colour), on=false, cls, onPress, onRelease, onToggle: on => {}})
 * trigger: onPress on press. toggle: flips state, onToggle(on). momentary: onPress on down, onRelease on up.
 * Space/Enter work from the keyboard.
 */
export function button(o = {}) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = `ctl-btn${o.cls ? ' ' + o.cls : ''}`;
  if (o.html) el.innerHTML = o.html; else el.textContent = o.label ?? '';
  if (o.title || o.label) el.title = o.title || o.label;
  if (o.aria) el.setAttribute('aria-label', o.aria);
  if (o.color) el.style.setProperty('--lit', o.color);
  const mode = o.mode || 'trigger';
  let on = !!o.on, down = false;
  const setOn = b => { on = !!b; el.classList.toggle('is-on', on); el.setAttribute('aria-pressed', mode === 'trigger' ? 'false' : String(on)); };
  const press = () => {
    if (down) return; down = true; el.classList.add('is-down');
    if (mode === 'toggle') { setOn(!on); o.onToggle?.(on); }
    o.onPress?.();
  };
  const release = () => {
    if (!down) return; down = false; el.classList.remove('is-down');
    o.onRelease?.();
  };
  el.addEventListener('pointerdown', e => { if (e.button !== 0) return; e.preventDefault(); el.setPointerCapture(e.pointerId); press(); });
  el.addEventListener('pointerup', release);
  el.addEventListener('pointercancel', release);
  el.addEventListener('lostpointercapture', release);
  el.addEventListener('keydown', e => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); press(); } });
  el.addEventListener('keyup', e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); release(); } });
  el.addEventListener('click', e => e.preventDefault());
  setOn(on);
  const api = { el, kind: 'button', mode, label: o.label, press, release, setOn, isOn: () => on, setNorm: t => (finite(t) ? (t > 0.5 ? press() : release()) : undefined), getNorm: () => (on ? 1 : 0) };
  reg(o.id, api);
  return api;
}

/** segmented({id, options:[{value,label}], value, onChange}) — one-of-N switch (e.g. pad modes). */
export function segmented(o) {
  const el = document.createElement('div');
  el.className = `ctl-seg${o.cls ? ' ' + o.cls : ''}`;
  el.setAttribute('role', 'radiogroup');
  if (o.aria) el.setAttribute('aria-label', o.aria);
  let v = o.value;
  const btns = o.options.map(opt => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = opt.label; b.title = opt.title || opt.label;
    b.setAttribute('role', 'radio');
    b.onclick = () => set(opt.value);
    el.append(b);
    return [opt.value, b];
  });
  const render = () => btns.forEach(([val, b]) => { b.classList.toggle('is-on', val === v); b.setAttribute('aria-checked', String(val === v)); });
  const values = o.options.map(opt => opt.value);
  const set = (x, silent) => {
    if (x === undefined || (typeof x === 'number' && !Number.isFinite(x))) return;   // guards NaN / Infinity
    const ch = x !== v; v = x; render(); if (ch && !silent) o.onChange?.(v);
  };
  render();
  const n = values.length;
  const api = {
    el, kind: 'select', label: o.label || o.aria, set, get: () => v,
    /** 0..1 → option index (so a MIDI CC can step through the options). */
    setNorm: t => { if (!finite(t) || !n) return; set(values[Math.min(n - 1, Math.floor(clamp(t, 0, 1) * n))]); },
    getNorm: () => (n > 1 ? Math.max(0, values.indexOf(v)) / (n - 1) : 0),
    /** Note / button press: next option. */
    press: () => { if (n) set(values[(Math.max(0, values.indexOf(v)) + 1) % n]); },
    release: () => {},
  };
  reg(o.id, api);
  return api;
}

/** Level meter. meter({stereo=false, segments=24}); api.set(levelL 0..1, levelR) — call every frame. */
export function meter(o = {}) {
  const el = document.createElement('div');
  el.className = `ctl-meter${o.stereo ? ' stereo' : ''}${o.cls ? ' ' + o.cls : ''}`;
  const bars = (o.stereo ? [0, 1] : [0]).map(() => { const b = document.createElement('i'); el.append(b); return b; });
  const held = [0, 0];
  const set = (a, b = a) => {
    [a, b].slice(0, bars.length).forEach((x, i) => {
      held[i] = Math.max(clamp(x, 0, 1), held[i] - 0.025);
      const s = held[i].toFixed(3);
      if (bars[i]._l !== s) { bars[i]._l = s; bars[i].style.setProperty('--l', s); }
    });
  };
  return { el, set };
}

/** dBFS (-inf..+3) -> meter position 0..1 (scale used by every meter). */
export const meterPos = db => clamp((db + 48) / 51, 0, 1);
