// Small shared helpers. No dependencies.

export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const lerp = (a, b, t) => a + (b - a) * t;
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export const dbToGain = db => Math.pow(10, db / 20);
export const gainToDb = g => (g > 1e-6 ? 20 * Math.log10(g) : -120);

// Hot cue / deck colours used everywhere so the palette stays consistent.
export const HOTCUE_COLORS = ['#3ddc84', '#29c5d6', '#3b8cff', '#9b6bff', '#ff4fa3', '#ff4d4d', '#ff9f2e', '#e8d33a'];
export const DECK_COLORS = ['#3b8cff', '#ff9f2e', '#3ddc84', '#d45cff'];

/**
 * h('div', {class: 'x', style: {left: '2px'}, dataset: {k: 1}, onclick: fn, 'aria-label': 'y'}, child, 'text', [more])
 * Strings become text nodes (never parsed as HTML). null/false children are skipped.
 */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') {
        // Object.assign ignores custom properties, so set "--x" keys explicitly.
        for (const [p, val] of Object.entries(v)) {
          if (p.startsWith('--')) el.style.setProperty(p, val); else el.style[p] = val;
        }
      }
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'text') el.textContent = v;
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    }
  }
  const add = c => {
    if (c == null || c === false) return;
    if (Array.isArray(c)) c.forEach(add);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  };
  children.forEach(add);
  return el;
}

/** 83.4 -> "01:23.4"; with tenths=false -> "1:23". Negative clamps to 0. */
export function fmtTime(sec, tenths = true) {
  sec = Math.max(0, sec || 0);
  const m = Math.floor(sec / 60), s = sec - m * 60;
  if (!tenths) return `${m}:${String(Math.floor(s)).padStart(2, '0')}`;
  const t = Math.floor(s * 10) / 10;
  return `${String(m).padStart(2, '0')}:${t < 10 ? '0' : ''}${t.toFixed(1)}`;
}

/** Set textContent only when it changes (cheap to call every frame). */
export function setText(el, s) {
  if (el._t !== s) { el._t = s; el.textContent = s; }
}
/** Toggle a class only when it changes. */
export function setClass(el, cls, on) {
  on = !!on;
  const key = '_c_' + cls;
  if (el[key] !== on) { el[key] = on; el.classList.toggle(cls, on); }
}

export function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

/** One shared requestAnimationFrame loop. Returns an unsubscribe function. fn(nowMs) */
const frameFns = new Set();
let frameRunning = false;
export function onFrame(fn) {
  frameFns.add(fn);
  if (!frameRunning) {
    frameRunning = true;
    const tick = t => {
      for (const f of frameFns) { try { f(t); } catch (e) { console.error(e); } }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  return () => frameFns.delete(fn);
}

/** Size a canvas's backing store to its CSS size * devicePixelRatio. Returns true if it changed. */
export function fitCanvas(c) {
  const d = window.devicePixelRatio || 1, r = c.getBoundingClientRect();
  const w = Math.max(1, Math.round(r.width * d)), hh = Math.max(1, Math.round(r.height * d));
  if (c.width !== w || c.height !== hh) { c.width = w; c.height = hh; return true; }
  return false;
}

/** Stable id for a File: name + size + lastModified, hashed (FNV-1a) to a short string. */
export function fileId(file) {
  const s = `${file.name}|${file.size}|${file.lastModified || 0}`;
  let x = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 0x01000193) >>> 0; }
  return 't' + x.toString(36) + file.size.toString(36);
}

/** Encode an AudioBuffer as a 16-bit PCM WAV Blob. */
export function audioBufferToWav(buf) {
  const ch = buf.numberOfChannels, sr = buf.sampleRate, n = buf.length;
  const out = new DataView(new ArrayBuffer(44 + n * ch * 2));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); out.setUint32(4, 36 + n * ch * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, ch, true);
  out.setUint32(24, sr, true); out.setUint32(28, sr * ch * 2, true); out.setUint16(32, ch * 2, true);
  out.setUint16(34, 16, true); w(36, 'data'); out.setUint32(40, n * ch * 2, true);
  const data = [...Array(ch)].map((_, c) => buf.getChannelData(c));
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) {
    const v = clamp(data[c][i], -1, 1); out.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true); o += 2;
  }
  return new Blob([out], { type: 'audio/wav' });
}
