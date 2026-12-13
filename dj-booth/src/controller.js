/* DJ Booth — controller.js
 * The on-screen hardware: a four-channel performance DJ controller (SPEC §4.8 + §9).
 *
 * The chassis is built once at a fixed design size (1440 × 760 px) from absolutely placed parts and
 * scaled to the container width (CSS transform; ResizeObserver). On narrow screens a small focus bar
 * zooms to one deck or the mixer.
 *
 * Rules this file follows:
 *  - Widgets only WRITE input controls (DJ.ctl) and READ states / engine data for LEDs and displays.
 *    No DJ behaviour lives here (the engine/library/easy modules implement it).
 *  - Deck widgets resolve their control through the side's layer ('L.deck' ∈ {1,3}, 'R.deck' ∈ {2,4})
 *    and re-bind their LEDs immediately when the layer changes.
 *  - One requestAnimationFrame loop. It never reads layout; it only writes DOM that changed.
 *    Control-driven visuals are marked dirty from a single DJ.ctl.onAny listener and drawn in the loop.
 *
 * Publishes DJ.ui = { init(el), widgets: Map<id, Widget>, flash(id), highlight(id|null), setFocus(mode), … }.
 */
(function () {
  'use strict';
  const DJ = (window.DJ = window.DJ || {});

  /* ------------------------------------------------------------------ *
   * Design constants
   * ------------------------------------------------------------------ */
  const DW = 1440, DH = 760;                 // chassis design size
  const DECK_W = 508, MIX_W = 424;           // left deck | mixer | right deck
  const MIX_X = DECK_W, RD_X = DECK_W + MIX_W;
  const SEC_PER_REV = 1.8;                   // one platter revolution = 1.8 s of audio
  const TOUCH_R = 0.72;                      // jog: inside this radius fraction = top touch
  const BLINK_HALF_MS = 250;                 // shared LED blink clock (2 Hz)
  const PAD_POLL_MS = 33;                    // pad LEDs ~30 Hz
  const INFO_POLL_MS = 600;                  // deckInfo / master BPM refresh
  const NARROW_W = 900;                      // below this container width the focus bar appears
  const MAX_SCALE = 1.25;
  const FOCUS = { all: [0, DW], left: [0, DECK_W], mixer: [MIX_X, MIX_W], right: [RD_X, DECK_W] };
  const FOCUS_LABELS = [['all', 'Full'], ['left', 'Deck 1/3'], ['mixer', 'Mixer'], ['right', 'Deck 2/4']];
  const CH_ORDER = [3, 1, 2, 4];             // mixer strips left → right, as on the hardware
  const METER_DB = [-36, -30, -26, -22, -18, -15, -12, -10, -8, -6, -4, -3, -2, -1, 0]; // LED thresholds
  const KNOB_COARSE = 1 / 220, KNOB_FINE = 1 / 1400; // normalized change per client px
  const ENC_STEP_PX = 12;                    // encoder: px of drag per detent

  /* ------------------------------------------------------------------ *
   * Module state
   * ------------------------------------------------------------------ */
  const widgets = new Map();
  const renderables = new Set();             // { keys(), render(), side? }
  const deps = new Map();                    // control key -> Set<renderable>
  const dirty = new Set();
  const meters = [];                         // { on, get(m), c }
  const sides = { L: null, R: null };
  let host = null, viewport = null, stage = null, bar = null, hlRing = null, hlId = null, hlPrevFocus = null;
  let scale = 1, focus = 'all', narrow = false, inited = false, raf = 0, onScreen = true;
  let blinkPh = -1, lastPadPoll = 0, padsDue = true, lastInfoPoll = 0, masterBpm = 0;
  const warned = new Set();

  /* ------------------------------------------------------------------ *
   * Small helpers
   * ------------------------------------------------------------------ */
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const meta = (k) => (DJ.ctl && DJ.ctl.meta(k)) || { label: k, help: '' };
  const helpMode = () => DJ.ctl.has('g.help') && DJ.ctl.get('g.help') > 0;
  const deckOf = (side) => (side === 'L' ? (DJ.ctl.get('L.deck') === 3 ? 3 : 1) : (DJ.ctl.get('R.deck') === 4 ? 4 : 2));
  const dkey = (side, suffix) => 'd' + deckOf(side) + '.' + suffix;
  const shiftHeld = (side) => DJ.ctl.get(side + '.shift') > 0;
  const sideTag = (side) => (side === 'L' ? 'DECK 1/3' : 'DECK 2/4');
  const fmtBeats = (b) => (!(b > 0) ? '--' : b < 1 ? '1/' + Math.round(1 / b) : String(+b.toFixed(2)));

  /** Call an optional engine method; never throws, warns once per method. */
  function eng(fn, a, b) {
    const E = DJ.engine;
    if (!E || typeof E[fn] !== 'function') return undefined;
    try { return E[fn](a, b); } catch (e) {
      if (!warned.has(fn)) { warned.add(fn); console.warn('[controller] engine.' + fn + ' failed', e); }
      return undefined;
    }
  }

  function h(tag, cls, parent, attrs) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (attrs) for (const k in attrs) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'text') n.textContent = v; else n.setAttribute(k, v === true ? '' : v);
    }
    if (parent) parent.appendChild(n);
    return n;
  }
  function place(n, x, y, w, hh) {
    const s = n.style;
    s.left = x + 'px'; s.top = y + 'px';
    if (w != null) s.width = w + 'px';
    if (hh != null) s.height = hh + 'px';
    return n;
  }
  /** Silkscreen print (static, trusted text). cls: 'cx-l' / 'cx-r' align, 'cx-shift-print', 'cx-title'… */
  function silk(parent, text, x, y, w, cls, html) {
    const s = h('span', 'cx-silk' + (cls ? ' ' + cls : ''), parent, { 'aria-hidden': 'true' });
    if (html) s.innerHTML = text; else s.textContent = text;
    return place(s, x, y, w);
  }

  /* static inline SVG (printing / icons) */
  const ICON = {
    play: '<svg class="cx-ico" viewBox="0 0 38 16" aria-hidden="true"><path d="M2 1v14l11.5-7z"/><path d="M21 1h4.2v14H21zM29 1h4.2v14H29z"/></svg>',
    left: '<svg class="cx-ico" viewBox="0 0 10 10" aria-hidden="true"><path d="M7.5 1.2v7.6L2 5z"/></svg>',
    right: '<svg class="cx-ico" viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 1.2v7.6L8 5z"/></svg>',
    phones: '<svg class="cx-ico" viewBox="0 0 16 14" aria-hidden="true"><path d="M8 1a7 7 0 0 0-7 7v4.2c0 .8.6 1.3 1.3 1.3H4.6V8.6H2.6V8a5.4 5.4 0 0 1 10.8 0v.6h-2v4.9h2.3c.7 0 1.3-.5 1.3-1.3V8a7 7 0 0 0-7-7z"/></svg>',
  };
  const tri = (dir) => '<svg class="cx-tri" viewBox="0 0 10 10" aria-hidden="true"><path d="' + (dir < 0 ? 'M8 1.5v7L2 5z' : 'M2 1.5v7L8 5z') + '"/></svg>';

  /* knob scale: 11 printed ticks over 270° (viewBox 100) */
  const KNOB_TICKS = (() => {
    let d = '';
    for (let i = 0; i <= 10; i++) {
      const a = ((-135 + i * 27) * Math.PI) / 180;
      const s = Math.sin(a), c = -Math.cos(a);
      d += 'M' + (50 + s * 46.5).toFixed(2) + ' ' + (50 + c * 46.5).toFixed(2) + 'L' + (50 + s * 50).toFixed(2) + ' ' + (50 + c * 50).toFixed(2);
    }
    return d;
  })();
  const KNOB_SVG = '<svg class="cx-knob-svg" viewBox="0 0 100 100" aria-hidden="true"><path class="cx-ticks" d="' + KNOB_TICKS + '"/>' +
    '<circle class="cx-arc-bg" cx="50" cy="50" r="42" pathLength="360" transform="rotate(135 50 50)"/>' +
    '<circle class="cx-arc-val" cx="50" cy="50" r="42" pathLength="360" transform="rotate(135 50 50)"/></svg>' +
    '<div class="cx-knob-rot"><div class="cx-knob-cap"><i class="cx-knob-ind"></i></div></div>';

  /* ------------------------------------------------------------------ *
   * Dependency tracking: control key -> visuals to redraw
   * ------------------------------------------------------------------ */
  function track(r) {
    renderables.add(r);
    bindDeps(r);
    dirty.add(r);
    return r;
  }
  function bindDeps(r) {
    if (r._keys) for (const k of r._keys) { const s = deps.get(k); if (s) s.delete(r); }
    r._keys = (r.keys ? r.keys() : []).filter((k) => k && DJ.ctl.has(k));
    for (const k of r._keys) { let s = deps.get(k); if (!s) deps.set(k, (s = new Set())); s.add(r); }
  }
  function onCtlChange(key) {
    const s = deps.get(key);
    if (s) for (const r of s) dirty.add(r);
    if (key === 'L.deck' || key === 'R.deck') relayer(key[0]);
  }
  /** A side switched deck layer: re-bind every deck-dependent visual and refresh displays at once. */
  function relayer(side) {
    const sd = sides[side];
    if (!sd) return;
    for (const r of renderables) if (r.side === side) { bindDeps(r); dirty.add(r); }
    sd.root.style.setProperty('--dc', 'var(--deck' + deckOf(side) + ')');
    for (const p of sd.pads) p.sig = '';
    sd.lastAng = sd.lastProg = sd.lastNx = sd.lastRing = -1; sd.lastT = '';
    refreshInfo(sd);
    padsDue = true;
  }

  /* ------------------------------------------------------------------ *
   * Input plumbing (pointer, wheel, keyboard)
   * ------------------------------------------------------------------ */
  /** Per-pointer drag tracking with capture; multi-touch: every pointer is independent. */
  function pointerDrag(el, hnd) {
    const act = new Map();
    el.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (helpMode()) return;                     // help mode: EASY shows the tip, the control is not operated
      e.preventDefault();                         // no focus steal, no text selection, no compat mouse events
      try { el.setPointerCapture(e.pointerId); } catch (_) { /* synthetic events */ }
      const p = { x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, moved: 0 };
      act.set(e.pointerId, p);
      if (hnd.down) hnd.down(e, p, act.size);
    });
    el.addEventListener('pointermove', (e) => {
      const p = act.get(e.pointerId);
      if (!p) return;
      const m = Math.hypot(e.clientX - p.x0, e.clientY - p.y0);
      if (m > p.moved) p.moved = m;
      if (hnd.move) hnd.move(e, p);
      p.x = e.clientX; p.y = e.clientY;
    });
    const end = (e) => {
      const p = act.get(e.pointerId);
      if (!p) return;
      act.delete(e.pointerId);
      if (hnd.up) hnd.up(e, p, act.size);
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('lostpointercapture', end);
  }
  /** Double-click / double-tap detection that works for mouse, touch and pen alike.
   *  Only a quick tap (no drag) followed by a second press counts, so two fast separate drags never reset.
   *  Call isDouble() on pointerdown and tapEnd() on pointerup. */
  function isDouble(st, e) {
    const now = performance.now();
    const d = st.tapT > 0 && now - st.tapT < 340 && Math.hypot(e.clientX - st.x, e.clientY - st.y) < 16;
    st.tapT = 0; st.downT = d ? 0 : now; st.x = e.clientX; st.y = e.clientY;
    return d;
  }
  function tapEnd(st, p) {
    st.tapT = st.downT && p.moved < 5 && performance.now() - st.downT < 280 ? st.downT : 0;
  }
  function onWheel(el, fn) {
    el.addEventListener('wheel', (e) => {
      if (helpMode()) return;
      e.preventDefault();
      const k = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 300 : 1;
      const dy = e.deltaY * k, dx = e.deltaX * k;
      const d = Math.abs(dy) >= Math.abs(dx) ? dy : dx;   // SHIFT+wheel arrives as deltaX in most browsers
      if (d) fn(d, e);
    }, { passive: false });
  }
  /** Space / Enter = press while held. */
  function keyButton(el, w) {
    let kb = false;
    el.addEventListener('keydown', (e) => {
      if ((e.key !== ' ' && e.key !== 'Enter') || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault(); e.stopPropagation();
      if (!e.repeat && !kb) { kb = true; w.press(1); }
    });
    const up = (e) => {
      if (e && e.key !== ' ' && e.key !== 'Enter') return;
      if (e) { e.preventDefault(); e.stopPropagation(); }
      if (kb) { kb = false; w.release(); }
    };
    el.addEventListener('keyup', up);
    el.addEventListener('blur', () => up(null));
  }
  /** Arrow / Page / Home / End keys for continuous controls. fn(delta|'min'|'max'|'reset', fine) */
  function keySlider(el, fn, opt) {
    el.addEventListener('keydown', (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const fine = e.shiftKey;
      let a = null;
      switch (e.key) {
        case 'ArrowUp': a = opt && opt.upIsMinus ? -1 : 1; break;
        case 'ArrowDown': a = opt && opt.upIsMinus ? 1 : -1; break;
        case 'ArrowRight': a = 1; break;
        case 'ArrowLeft': a = -1; break;
        case 'PageUp': a = 5; break;
        case 'PageDown': a = -5; break;
        case 'Home': a = 'min'; break;
        case 'End': a = 'max'; break;
        case 'Delete': case 'Backspace': a = 'reset'; break;
        default: return;
      }
      if (helpMode()) return;
      e.preventDefault(); e.stopPropagation();
      fn(a, fine);
    });
  }
  /** Pointer pressure → velocity when the device reports a real value. */
  function velocityOf(e) {
    if (!e || e.pointerType === 'mouse') return 1;
    const p = e.pressure;
    if (p > 0 && p < 1 && p !== 0.5) return clamp(0.12 + p * 1.05, 0.08, 1);
    return 1;
  }
  function cycleEnum(k) {
    const m = DJ.ctl.meta(k);
    if (!m) return;
    const v = DJ.ctl.get(k);
    DJ.ctl.set(k, v >= m.max ? m.min : v + 1, 'ui');
  }

  function register(w) {
    w.el.setAttribute('data-widget', w.id);
    w.el.setAttribute('aria-label', w.label);
    widgets.set(w.id, w);
    return w;
  }
  /** Normalised setter for a continuous control (knob/fader) with optional centre detent. */
  function setN(key, v, detent) {
    v = clamp(v, 0, 1);
    if (detent && Math.abs(v - 0.5) < 0.013) v = 0.5;
    DJ.ctl.setNorm(key, v, 'ui');
  }

  /* ------------------------------------------------------------------ *
   * Widget factories
   * ------------------------------------------------------------------ */
  /**
   * Button.  o = { id, parent, x, y, w, h, shape, cls, face, faceHtml, shiftText, shiftHtml, print,
   *   key: string|fn, mode: 'momentary'|'toggle'|'cycle'|'set'|'custom', value, onPress, onRelease,
   *   led(): 0|1|2, ledKeys(): string[], ledColor(): css, color, side, velocity, label, help, kind }
   */
  function makeButton(o) {
    const b = h('div', 'cx-btn cx-btn-' + (o.shape || 'rect') + (o.cls ? ' ' + o.cls : ''), o.parent, { role: 'button', tabindex: '0' });
    place(b, o.x, o.y, o.w, o.h);
    b.style.setProperty('--led', o.color || 'var(--led-white)');
    if (o.face != null) {
      const f = h('span', 'cx-btn-face', b);
      if (o.faceHtml) f.innerHTML = o.face; else f.textContent = o.face;
    }
    if (o.shiftText) silk(o.parent, o.shiftText, o.x - 14, o.y + o.h + 3, o.w + 28, 'cx-shift-print', o.shiftHtml);
    if (o.print) silk(o.parent, o.print, o.x - 14, o.y - 12, o.w + 28);
    const keyOf = typeof o.key === 'function' ? o.key : () => o.key;
    const mode = o.mode || 'momentary';
    let held = null, count = 0, down = false;
    const w = {
      id: o.id, el: b, kind: o.kind || 'button', label: o.label, help: o.help, control: keyOf,
      press(vel) {
        vel = vel > 0 ? Math.min(1, vel) : 1;
        if (!down) { down = true; b.classList.add('cx-down'); }
        if (mode === 'momentary') { if (held) return; held = keyOf(); DJ.ctl.press(held, vel, 'ui'); }
        else if (mode === 'toggle') DJ.ctl.toggle(keyOf(), 'ui');
        else if (mode === 'cycle') cycleEnum(keyOf());
        else if (mode === 'set') DJ.ctl.set(keyOf(), o.value, 'ui');
        else if (mode === 'custom' && o.onPress) o.onPress(vel);
      },
      release() {
        if (down) { down = false; b.classList.remove('cx-down'); }
        if (mode === 'momentary') { if (held) { const k = held; held = null; DJ.ctl.release(k, 'ui'); } }
        else if (mode === 'custom' && o.onRelease) o.onRelease();
      },
      setNorm(v) { if (v >= 0.5) w.press(v); else w.release(); },
      nudge(d) { if (d) { w.press(1); w.release(); } },
    };
    pointerDrag(b, {
      down(e) { if (++count === 1) w.press(o.velocity ? velocityOf(e) : 1); },
      up() { if (count > 0 && --count === 0) w.release(); },
    });
    keyButton(b, w);
    register(w);
    if (o.led) {
      let lv = -1, lc = null, lp = null;
      track({
        side: o.side,
        keys: o.ledKeys || (() => []),
        render() {
          const v = o.led();
          if (v !== lv) { lv = v; b.classList.toggle('cx-on', v === 1); b.classList.toggle('cx-bl', v === 2); }
          if (o.ledColor) { const c = o.ledColor(); if (c !== lc) { lc = c; b.style.setProperty('--led', c); } }
          if (o.pressedState) { const p = o.pressedState() ? 'true' : 'false'; if (p !== lp) { lp = p; b.setAttribute('aria-pressed', p); } }
        },
      });
    }
    return w;
  }

  /** Rotary knob.  o = { id, parent, x, y, size, key, side, center, print, label, help, cls } */
  function makeKnob(o) {
    const k = h('div', 'cx-knob' + (o.center ? ' cx-knob-c' : '') + (o.cls ? ' ' + o.cls : ''), o.parent,
      { role: 'slider', tabindex: '0', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-orientation': 'vertical' });
    place(k, o.x, o.y, o.size, o.size);
    k.innerHTML = KNOB_SVG;
    const arc = k.querySelector('.cx-arc-val'), rot = k.querySelector('.cx-knob-rot');
    if (o.print) silk(o.parent, o.print, o.x - 16, o.y + o.size - 1, o.size + 32, o.printCls);
    const keyOf = typeof o.key === 'function' ? o.key : () => o.key;
    const w = {
      id: o.id, el: k, kind: 'knob', label: o.label, help: o.help, control: keyOf,
      press() { /* knobs have no push */ }, release() {},
      setNorm(v) { setN(keyOf(), v, false); },
      nudge(d) { setN(keyOf(), DJ.ctl.norm(keyOf()) + d, false); },
    };
    const dt = {};
    pointerDrag(k, {
      down(e, p) {
        if (isDouble(dt, e)) { DJ.ctl.reset(keyOf(), 'ui'); p.skip = true; return; }
        p.raw = DJ.ctl.norm(keyOf());
        k.classList.add('cx-grab');
      },
      move(e, p) {
        if (p.skip) return;
        const dx = e.clientX - p.x, dy = e.clientY - p.y;
        p.raw = clamp(p.raw + (dx - dy) * (e.shiftKey ? KNOB_FINE : KNOB_COARSE), 0, 1);
        setN(keyOf(), p.raw, o.center);
      },
      up(e, p) { k.classList.remove('cx-grab'); tapEnd(dt, p); },
    });
    onWheel(k, (d, e) => {
      const key = keyOf(), v0 = DJ.ctl.norm(key);
      let v = v0 - (d / 100) * (e.shiftKey ? 0.008 : 0.04);
      if (o.center && (v0 - 0.5) * (v - 0.5) < 0) v = 0.5;   // stop on the centre detent
      setN(key, v, o.center);
    });
    keySlider(k, (a, fine) => {
      const key = keyOf();
      if (a === 'min') return setN(key, 0);
      if (a === 'max') return setN(key, 1);
      if (a === 'reset') return DJ.ctl.reset(key, 'ui');
      setN(key, DJ.ctl.norm(key) + a * (fine ? 0.005 : 0.02), false);
    });
    register(w);
    let last = -1;
    track({
      side: o.side,
      keys: () => [keyOf()],
      render() {
        const v = DJ.ctl.norm(keyOf());
        if (v === last) return;
        last = v;
        rot.style.transform = 'rotate(' + ((v - 0.5) * 270).toFixed(1) + 'deg)';
        if (o.center) {
          const d = (v - 0.5) * 270;
          arc.style.strokeDasharray = Math.abs(d).toFixed(2) + ' 400';
          arc.style.strokeDashoffset = (-(135 + Math.min(0, d))).toFixed(2);
        } else arc.style.strokeDasharray = (v * 270).toFixed(2) + ' 400';
        k.setAttribute('aria-valuenow', String(Math.round(v * 100)));
      },
    });
    return w;
  }

  /**
   * Fader.  o = { id, parent, x, y, w, h, key, side, dir:'v'|'h', invert (top = min), capW, capH,
   *   detent, centerLed, kind, cls, valueText(v) }
   */
  function makeFader(o) {
    const f = h('div', 'cx-fader cx-fader-' + o.dir + (o.cls ? ' ' + o.cls : ''), o.parent,
      { role: 'slider', tabindex: '0', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-orientation': o.dir === 'v' ? 'vertical' : 'horizontal' });
    place(f, o.x, o.y, o.w, o.h);
    f.style.setProperty('--cap', (o.dir === 'v' ? o.capH : o.capW) + 'px');
    h('div', 'cx-fader-scale', f);
    h('div', 'cx-fader-slot', f);
    let led = null;
    if (o.centerLed) led = h('i', 'cx-fader-led', f);
    const cap = h('div', 'cx-fader-cap', f);
    cap.style.width = o.capW + 'px'; cap.style.height = o.capH + 'px';
    if (o.dir === 'v') cap.style.left = ((o.w - o.capW) / 2) + 'px'; else cap.style.top = ((o.h - o.capH) / 2) + 'px';
    const len = o.dir === 'v' ? o.h : o.w, capLen = o.dir === 'v' ? o.capH : o.capW, travel = len - capLen;
    const posOf = (v) => (o.dir === 'v' ? (o.invert ? v : 1 - v) : v) * travel;
    const vOfPos = (pos) => { const t = clamp(pos / travel, 0, 1); return o.dir === 'v' && !o.invert ? 1 - t : t; };
    const sign = o.dir === 'v' ? (o.invert ? 1 : -1) : 1;      // value change for +px along the axis
    const keyOf = typeof o.key === 'function' ? o.key : () => o.key;
    const w = {
      id: o.id, el: f, kind: o.kind || 'fader', label: o.label, help: o.help, control: keyOf,
      press() {}, release() {},
      setNorm(v) { setN(keyOf(), v, false); },
      nudge(d) { setN(keyOf(), DJ.ctl.norm(keyOf()) + d, false); },
    };
    const dt = {};
    pointerDrag(f, {
      down(e, p) {
        if (isDouble(dt, e)) { DJ.ctl.reset(keyOf(), 'ui'); p.skip = true; return; }
        const r = f.getBoundingClientRect();                       // layout read on interaction only
        p.k = (o.dir === 'v' ? r.height / o.h : r.width / o.w) || 1; // client px per design px
        const along = (o.dir === 'v' ? e.clientY - r.top : e.clientX - r.left) / p.k;
        const v0 = DJ.ctl.norm(keyOf()), c0 = posOf(v0);
        if (along < c0 - 3 || along > c0 + capLen + 3) {            // clicked the track: jump there
          p.raw = vOfPos(along - capLen / 2);
          setN(keyOf(), p.raw, o.detent);
        } else p.raw = v0;
        f.classList.add('cx-grab');
      },
      move(e, p) {
        if (p.skip) return;
        const dA = (o.dir === 'v' ? e.clientY - p.y : e.clientX - p.x) / p.k;
        p.raw += (sign * dA / travel) * (e.shiftKey ? 0.2 : 1);
        setN(keyOf(), p.raw, o.detent);
        if (p.raw < -0.25) p.raw = -0.25; else if (p.raw > 1.25) p.raw = 1.25;
      },
      up(e, p) { f.classList.remove('cx-grab'); tapEnd(dt, p); },
    });
    onWheel(f, (d, e) => {
      const key = keyOf(), v0 = DJ.ctl.norm(key);
      let v = v0 + sign * (d / 100) * (e.shiftKey ? 0.006 : 0.03) * (o.dir === 'v' ? 1 : -1);
      if (o.detent && (v0 - 0.5) * (v - 0.5) < 0) v = 0.5;
      setN(key, v, o.detent);
    });
    keySlider(f, (a, fine) => {
      const key = keyOf();
      if (a === 'min') return setN(key, 0);
      if (a === 'max') return setN(key, 1);
      if (a === 'reset') return DJ.ctl.reset(key, 'ui');
      setN(key, DJ.ctl.norm(key) + a * (fine ? 0.004 : 0.02), o.detent);
    }, { upIsMinus: !!o.invert });
    register(w);
    let last = -1, lastLed = null;
    track({
      side: o.side,
      keys: () => [keyOf()],
      render() {
        const v = DJ.ctl.norm(keyOf());
        if (v === last) return;
        last = v;
        const pos = posOf(v).toFixed(2);
        cap.style.transform = o.dir === 'v' ? 'translateY(' + pos + 'px)' : 'translateX(' + pos + 'px)';
        f.setAttribute('aria-valuenow', String(Math.round(v * 100)));
        if (o.valueText) f.setAttribute('aria-valuetext', o.valueText(v));
        if (led) { const on = Math.abs(v - 0.5) < 0.0005; if (on !== lastLed) { lastLed = on; led.classList.toggle('cx-on', on); } }
      },
    });
    return w;
  }

  /**
   * Endless rotary encoder with optional push.  o = { id, parent, x, y, size, keyOf, onStep(n),
   *   dragDown (+1|-1 step sign for dragging down), wheelDown (sign for wheel down), push:{id,key,label,help},
   *   setNorm(v), valueText(), keys(), label, help, print }
   */
  function makeEncoder(o) {
    const e = h('div', 'cx-enc' + (o.cls ? ' ' + o.cls : ''), o.parent, { role: 'spinbutton', tabindex: '0' });
    place(e, o.x, o.y, o.size, o.size);
    e.innerHTML = '<div class="cx-enc-ticks"></div><div class="cx-enc-rot"><div class="cx-enc-cap"><i class="cx-knob-ind"></i></div></div>';
    const rot = e.querySelector('.cx-enc-rot');
    if (o.print) silk(o.parent, o.print, o.x - 16, o.y + o.size + 1, o.size + 32);
    let ang = 0;
    const step = (n) => {
      if (!n) return;
      ang += n * 15;
      rot.style.transform = 'rotate(' + ang + 'deg)';
      o.onStep(n);
    };
    let push = null;
    if (o.push) {
      let held = false;
      const capEl = e.querySelector('.cx-enc-cap');
      push = {
        id: o.push.id, el: capEl, kind: 'button', label: o.push.label, help: o.push.help, control: () => o.push.key,
        press(vel) { if (held) return; held = true; e.classList.add('cx-down'); DJ.ctl.press(o.push.key, vel > 0 ? vel : 1, 'ui'); },
        release() { if (!held) return; held = false; e.classList.remove('cx-down'); DJ.ctl.release(o.push.key, 'ui'); },
        setNorm(v) { if (v >= 0.5) push.press(1); else push.release(); },
        nudge(d) { if (d) { push.press(1); push.release(); } },
      };
      register(push);
    }
    const w = {
      id: o.id, el: e, kind: 'encoder', label: o.label, help: o.help, control: o.keyOf,
      press(v) { if (push) push.press(v); }, release() { if (push) push.release(); },
      setNorm: o.setNorm || (() => {}),
      nudge(d) { step(Math.abs(d) >= 1 ? Math.round(d) : Math.sign(d)); },
    };
    pointerDrag(e, {
      down(ev, p) { p.acc = 0; p.steps = 0; e.classList.add('cx-grab'); },
      move(ev, p) {
        p.acc += (ev.clientY - p.y) * o.dragDown + (ev.clientX - p.x) * (o.dragRight || 1);
        while (p.acc >= ENC_STEP_PX) { p.acc -= ENC_STEP_PX; step(1); p.steps++; }
        while (p.acc <= -ENC_STEP_PX) { p.acc += ENC_STEP_PX; step(-1); p.steps++; }
      },
      up(ev, p) {
        e.classList.remove('cx-grab');
        // a tap without turning = push
        if (push && !p.steps && p.moved < 6 && ev.type === 'pointerup') { push.press(1); setTimeout(() => push.release(), 110); }
      },
    });
    let wacc = 0;
    onWheel(e, (d) => {
      d *= o.wheelDown;
      if (Math.abs(d) >= 50) { wacc = 0; step(Math.sign(d) * clamp(Math.round(Math.abs(d) / 100), 1, 4)); return; }
      wacc += d;                                    // trackpads: accumulate small deltas
      if (Math.abs(wacc) >= 50) { step(Math.sign(wacc)); wacc = 0; }
    });
    e.addEventListener('keydown', (ev) => {
      if (ev.altKey || ev.ctrlKey || ev.metaKey || helpMode()) return;
      let n = 0;
      if (ev.key === 'ArrowUp' || ev.key === 'ArrowRight') n = o.upStep || 1;
      else if (ev.key === 'ArrowDown' || ev.key === 'ArrowLeft') n = -(o.upStep || 1);
      else if ((ev.key === 'Enter' || ev.key === ' ') && push) { ev.preventDefault(); ev.stopPropagation(); if (!ev.repeat) { push.press(1); push.release(); } return; }
      if (!n) return;
      ev.preventDefault(); ev.stopPropagation();
      step(n);
    });
    register(w);
    if (o.valueText) {
      let lt = null;
      track({ keys: o.keys || (() => []), render() { const t = o.valueText(); if (t !== lt) { lt = t; e.setAttribute('aria-valuetext', t); } } });
    }
    return w;
  }

  /** Slide switch with n positions.  o = { id, parent, x, y, w, h, key, labels[], printLabels[] } */
  function makeSwitch(o) {
    const n = o.labels.length;
    const s = h('div', 'cx-switch cx-switch-' + n, o.parent, { role: 'slider', tabindex: '0', 'aria-valuemin': '0', 'aria-valuemax': String(n - 1) });
    place(s, o.x, o.y, o.w, o.h);
    h('div', 'cx-switch-slot', s);
    const nub = h('div', 'cx-switch-nub', s);
    const nubW = Math.round(o.w / n) + (n === 2 ? 2 : 1);
    nub.style.width = nubW + 'px';
    const keyOf = () => o.key;
    const setIdx = (i) => DJ.ctl.set(o.key, clamp(i, 0, n - 1), 'ui');
    const idxAt = (clientX) => { const r = s.getBoundingClientRect(); return clamp(Math.round(((clientX - r.left) / (r.width || 1)) * (n - 1)), 0, n - 1); };
    const w = {
      id: o.id, el: s, kind: 'switch', label: o.label, help: o.help, control: keyOf,
      press() { const v = DJ.ctl.get(o.key); setIdx(v >= n - 1 ? 0 : v + 1); }, release() {},
      setNorm(v) { setIdx(Math.round(clamp(v, 0, 1) * (n - 1))); },
      nudge(d) { if (d) setIdx(DJ.ctl.get(o.key) + Math.sign(d)); },
    };
    pointerDrag(s, {
      down(e, p) { if (n === 2) setIdx(1 - DJ.ctl.get(o.key)); else setIdx(idxAt(e.clientX)); p.dragging = n !== 2; },
      move(e, p) { if (p.moved > 6) { p.dragging = true; setIdx(idxAt(e.clientX)); } },
    });
    keySlider(s, (a) => {
      if (a === 'min') return setIdx(0);
      if (a === 'max') return setIdx(n - 1);
      if (a === 'reset') return DJ.ctl.reset(o.key, 'ui');
      setIdx(DJ.ctl.get(o.key) + Math.sign(a));
    });
    register(w);
    let last = -1;
    track({
      keys: () => [o.key],
      render() {
        const v = DJ.ctl.get(o.key);
        if (v === last) return;
        last = v;
        nub.style.transform = 'translateX(' + ((v * (o.w - nubW)) / (n - 1)).toFixed(1) + 'px)';
        s.setAttribute('aria-valuenow', String(v));
        s.setAttribute('aria-valuetext', o.labels[v] || '');
      },
    });
    return w;
  }

  /* ------------------------------------------------------------------ *
   * Deck section (left: decks 1/3 + FX1, right: decks 2/4 + FX2)
   * ------------------------------------------------------------------ */
  function buildDeck(side) {
    const x0 = side === 'L' ? 0 : RD_X;
    const u = side === 'L' ? 1 : 2;                   // beat FX unit on this side
    const root = h('div', 'cx-deck cx-deck-' + side, stage);
    place(root, x0, 0, DECK_W, DH);
    const sd = (sides[side] = {
      side, root, u, pads: [], info: { duration: 0, cuePoint: null }, localAng: 0,
      lastAng: -1, lastProg: -1, lastNx: -1, lastRing: -1, lastWarn: false, lastT: '', lastCue: null,
    });
    root.style.setProperty('--dc', 'var(--deck' + deckOf(side) + ')');
    const D = (s) => () => dkey(side, s);
    const dl = (s) => meta('d1.' + s);
    const lbl = (base) => base + ' (' + sideTag(side) + ')';
    const get = (s) => DJ.ctl.get(dkey(side, s));
    const dk = (...ss) => () => ss.map((s) => dkey(side, s));

    /* decorative beds */
    place(h('div', 'cx-bed cx-bed-fx', root), 10, 12, 488, 104);
    place(h('div', 'cx-bed cx-bed-pads', root), 120, 500, 380, 246);
    place(h('div', 'cx-jogwell', root), 122, 186, 320, 320);

    /* ---- FX unit ---- */
    const fxX = side === 'L' ? 184 : 16, lcdX = side === 'L' ? 16 : 336;
    const lcd = h('div', 'cx-lcd cx-fxlcd', root, { 'aria-hidden': 'true' });
    place(lcd, lcdX, 20, 156, 80);
    const head = h('div', 'cx-fxl-head', lcd);
    h('b', null, head, { text: 'BEAT FX ' + u });
    const beatsEl = h('span', 'cx-fxl-beats', head);
    const rows = [];
    for (let s = 1; s <= 3; s++) {
      const r = h('div', 'cx-fxl-row', lcd);
      h('i', null, r, { text: String(s) });
      const name = h('span', 'cx-fxl-name', r);
      const barO = h('u', 'cx-fxl-bar', r);
      const barI = h('s', null, barO);
      rows.push({ r, name, barI, last: '' });
    }
    const foot = h('div', 'cx-fxl-foot', lcd);
    const chEl = h('span', 'cx-fxl-ch', foot), bpmEl = h('span', 'cx-fxl-bpm', foot);
    const fxRender = {
      keys: () => {
        const k = ['fx' + u + '.beats', 'fx' + u + '.bpm'];
        for (let s = 1; s <= 3; s++) k.push('fx' + u + '.type' + s, 'fx' + u + '.on' + s, 'fx' + u + '.lvl' + s);
        for (const c of DJ.CHANNELS) k.push('ch' + c + '.fx' + u);
        return k;
      },
      render() {
        const g = (k) => DJ.ctl.get('fx' + u + '.' + k);
        beatsEl.textContent = (DJ.FX_BEAT_LABELS[g('beats')] || '1') + ' BEAT';
        rows.forEach((row, i) => {
          const s = i + 1, nm = DJ.FX_TYPES[g('type' + s)] || '---';
          if (nm !== row.last) { row.last = nm; row.name.textContent = nm; }
          row.r.classList.toggle('cx-on', g('on' + s) > 0);
          row.barI.style.transform = 'scaleX(' + DJ.ctl.norm('fx' + u + '.lvl' + s).toFixed(3) + ')';
        });
        const chs = DJ.CHANNELS.filter((c) => DJ.ctl.get('ch' + c + '.fx' + u) > 0);
        chEl.textContent = chs.length ? 'CH ' + chs.join(' ') : 'NO CH';
        const tap = g('bpm');
        bpmEl.textContent = tap > 0 ? 'TAP ' + tap.toFixed(1) : (masterBpm > 0 ? masterBpm.toFixed(1) : '---.-') + ' BPM';
      },
    };
    track(fxRender);
    sd.fxRender = fxRender;

    for (let s = 1; s <= 3; s++) {
      const cx = fxX + (s - 1) * 60;
      silk(root, String(s), cx - 1, 20, 10, 'cx-l cx-dim');
      const km = meta('fx' + u + '.lvl' + s);
      makeKnob({ id: side + '.fx_lvl' + s, parent: root, x: cx + 8, y: 22, size: 44, key: 'fx' + u + '.lvl' + s, label: km.label, help: km.help, cls: 'cx-knob-fx' });
      const om = meta('fx' + u + '.on' + s);
      makeButton({
        id: side + '.fx_on' + s, parent: root, x: cx + 6, y: 74, w: 48, h: 20, face: 'ON', shiftText: 'TYPE', mode: 'toggle',
        key: 'fx' + u + '.on' + s, color: 'var(--accent)', label: om.label, help: om.help,
        led: () => (DJ.ctl.get('fx' + u + '.on' + s) > 0 ? 1 : 0), ledKeys: () => ['fx' + u + '.on' + s],
        pressedState: () => DJ.ctl.get('fx' + u + '.on' + s) > 0,
      });
    }
    const bm = meta('fx' + u + '.beats');
    makeEncoder({
      id: side + '.fx_beats', parent: root, x: fxX + 188, y: 22, size: 44, label: 'BEATS (FX ' + u + ')', help: bm.help,
      keyOf: () => 'fx' + u + '.beats', dragDown: -1, wheelDown: -1,
      onStep(n) { const k = 'fx' + u + '.beats'; DJ.ctl.set(k, clamp(DJ.ctl.get(k) + n, 0, DJ.FX_BEATS.length - 1), 'ui'); },
      setNorm(v) { DJ.ctl.setNorm('fx' + u + '.beats', v, 'ui'); },
      keys: () => ['fx' + u + '.beats'], valueText: () => (DJ.FX_BEAT_LABELS[DJ.ctl.get('fx' + u + '.beats')] || '') + ' beat',
    });
    silk(root, 'BEATS', fxX + 180, 79, 60);
    const tm = meta('fx' + u + '.tap');
    makeButton({
      id: side + '.fx_tap', parent: root, x: fxX + 254, y: 74, w: 48, h: 20, face: 'TAP', shiftText: 'AUTO BPM',
      key: 'fx' + u + '.tap', label: tm.label + ' (FX ' + u + ')', help: tm.help,
      led: () => (DJ.ctl.get('fx' + u + '.tap') > 0 || DJ.ctl.get('fx' + u + '.bpm') > 0 ? 1 : 0),
      ledKeys: () => ['fx' + u + '.tap', 'fx' + u + '.bpm'],
    });
    sd.beatLed = place(h('i', 'cx-led cx-beatled', root), fxX + 274, 34, 8, 8);
    silk(root, 'BEAT', fxX + 254, 46, 48, 'cx-dim');
    silk(root, 'FX ' + u, fxX + 254, 22, 48, 'cx-title');

    /* ---- function button row ---- */
    const rowDefs = [
      { s: 'vinyl', face: 'VINYL', mode: 'toggle', color: 'var(--led-white)', led: () => (get('vinyl') ? 1 : 0), keys: dk('vinyl') },
      { s: 'slip', face: 'SLIP', mode: 'toggle', color: 'var(--accent)', led: () => (get('slip_active') ? 2 : get('slip') ? 1 : 0), keys: dk('slip', 'slip_active') },
      { s: 'censor', face: 'CENSOR', shift: 'REVERSE', color: 'var(--accent)', led: () => (get('censor') > 0 || get('reverse') > 0 ? 1 : 0), keys: dk('censor', 'reverse') },
      { s: 'grid_adjust', face: 'GRID ADJUST', color: 'var(--led-white)', led: () => (get('grid_adjust') > 0 ? 1 : 0), keys: dk('grid_adjust') },
      { s: 'grid_slide', face: 'GRID SLIDE', color: 'var(--led-white)', led: () => (get('grid_slide') > 0 ? 1 : 0), keys: dk('grid_slide') },
      { s: 'keylock', face: 'KEY LOCK', shift: 'TEMPO RANGE', color: 'var(--led-cue)', led: () => (get('keylock') ? 1 : 0), keys: dk('keylock'),
        mode: 'custom', onPress: () => (shiftHeld(side) ? cycleEnum(dkey(side, 'tempo_range')) : DJ.ctl.toggle(dkey(side, 'keylock'), 'ui')) },
      { s: 'tempo_range', face: 'TEMPO RANGE', mode: 'cycle', color: 'var(--led-white)' },
    ];
    rowDefs.forEach((r, i) => {
      const m = dl(r.s);
      makeButton({
        id: side + '.' + r.s, parent: root, x: 16 + i * 69, y: 124, w: 62, h: 26, face: r.face, shiftText: r.shift,
        mode: r.mode || 'momentary', onPress: r.onPress, key: D(r.s), side, color: r.color, label: lbl(m.label), help: m.help,
        led: r.led, ledKeys: r.keys, pressedState: r.mode === 'toggle' || r.s === 'keylock' ? () => get(r.s) > 0 : null,
      });
    });

    /* ---- needle search strip ---- */
    silk(root, 'NEEDLE SEARCH', 16, 174, 112, 'cx-r');
    buildNeedle(sd, 140, 168, 288, 22);

    /* ---- loop section ---- */
    const loopLcd = h('div', 'cx-lcd cx-looplcd', root, { 'aria-hidden': 'true' });
    place(loopLcd, 16, 200, 106, 34);
    const loopTag = h('span', 'cx-loop-tag', loopLcd, { text: 'LOOP' });
    const loopNum = h('b', 'cx-loop-num', loopLcd);
    h('small', 'cx-loop-unit', loopLcd, { text: 'BEAT' });
    track({
      side, keys: dk('loop_beats', 'loop_enabled'),
      render() { loopNum.textContent = fmtBeats(get('loop_beats')); loopTag.classList.toggle('cx-on', get('loop_enabled') > 0); },
    });
    const loopOn = () => (get('loop_enabled') > 0 ? 1 : 0);
    const loopBtns = [
      ['loop_in', 'LOOP IN', 16, 248, '4 BEAT', loopOn, 'var(--led-play)'],
      ['loop_out', 'LOOP OUT', 72, 248, null, loopOn, 'var(--led-play)'],
      ['reloop', 'RELOOP/EXIT', 16, 294, null, loopOn, 'var(--led-play)'],
      ['autoloop', 'AUTO LOOP', 72, 294, null, loopOn, 'var(--led-play)'],
      ['loop_halve', '1/2X', 16, 340, tri(-1) + ' JUMP', null, null],
      ['loop_double', '2X', 72, 340, 'JUMP ' + tri(1), null, null],
    ];
    for (const [s, face, x, y, shift, led, col] of loopBtns) {
      const m = dl(s);
      makeButton({
        id: side + '.' + s, parent: root, x, y, w: 50, h: 26, face, shiftText: shift, shiftHtml: true, key: D(s), side,
        color: col, label: lbl(m.label), help: m.help, led, ledKeys: led ? dk('loop_enabled') : null, cls: 'cx-btn-sm',
      });
    }
    silk(root, 'DECK', 16, 392, 106, 'cx-title');
    const layers = side === 'L' ? [1, 3] : [2, 4];
    layers.forEach((n, i) => {
      makeButton({
        id: side + '.deck' + n, parent: root, x: 16 + i * 56, y: 406, w: 50, h: 40, face: '<small>DECK</small><b>' + n + '</b>', faceHtml: true,
        mode: 'set', key: side + '.deck', value: n, color: 'var(--deck' + n + ')', cls: 'cx-btn-layer',
        label: 'DECK ' + n, help: 'Make the ' + (side === 'L' ? 'left' : 'right') + ' side of the controller play deck ' + n + '. The other deck keeps playing.',
        led: () => (deckOf(side) === n ? 1 : 0), ledKeys: () => [side + '.deck'], pressedState: () => deckOf(side) === n,
      });
    });

    /* ---- jog wheel ---- */
    buildJog(sd, 134, 198, 296);

    /* ---- tempo column ---- */
    const sm = dl('sync');
    makeButton({
      id: side + '.sync', parent: root, x: 440, y: 200, w: 52, h: 26, face: 'SYNC', shiftText: 'MASTER', key: D('sync'), side,
      color: 'var(--led-sync)', label: lbl(sm.label), help: sm.help, led: () => (get('sync_enabled') > 0 ? 1 : 0), ledKeys: dk('sync_enabled'),
    });
    /* MASTER LED sits in front of the blue "MASTER" shift print (lit while this deck is the tempo master) */
    const mLed = place(h('i', 'cx-led cx-masterled', root, { 'aria-hidden': 'true' }), 445, 231, 5, 5);
    track({ side, keys: dk('master'), render() { mLed.classList.toggle('cx-on', get('master') > 0); } });
    const rng = h('div', 'cx-lcd cx-rnglcd', root, { 'aria-hidden': 'true' });
    place(rng, 440, 246, 52, 16);
    track({ side, keys: dk('tempo_range'), render() { rng.textContent = '±' + (DJ.TEMPO_RANGES[get('tempo_range')] || 10) + '%'; } });
    const tmM = dl('tempo');
    makeFader({
      id: side + '.tempo', parent: root, x: 440, y: 270, w: 52, h: 226, key: D('tempo'), side, dir: 'v', invert: true,
      capW: 44, capH: 20, detent: true, centerLed: true, cls: 'cx-fader-tempo', label: lbl(tmM.label), help: tmM.help,
      valueText: (v) => { const p = (v * 2 - 1) * (DJ.TEMPO_RANGES[get('tempo_range')] || 10); return (p >= 0 ? '+' : '') + p.toFixed(2) + '%'; },
    });
    silk(root, '−', 494, 275, 12, 'cx-l cx-sign');
    silk(root, '+', 494, 477, 12, 'cx-l cx-sign');

    /* ---- transport ---- */
    const shm = meta(side + '.shift');
    makeButton({
      id: side + '.shift', parent: root, x: 24, y: 508, w: 80, h: 26, face: 'SHIFT', key: side + '.shift', color: 'var(--led-white)',
      label: 'SHIFT (' + sideTag(side) + ')', help: shm.help, led: () => (shiftHeld(side) ? 1 : 0), ledKeys: () => [side + '.shift'],
    });
    const cm = dl('cue'), pm = dl('play');
    makeButton({
      id: side + '.cue', parent: root, x: 24, y: 548, w: 80, h: 80, shape: 'round', face: 'CUE', key: D('cue'), side,
      color: 'var(--led-cue)', label: lbl(cm.label), help: cm.help, led: () => clamp(get('cue_led') | 0, 0, 2), ledKeys: dk('cue_led'),
    });
    makeButton({
      id: side + '.play', parent: root, x: 24, y: 648, w: 80, h: 80, shape: 'round', face: ICON.play, faceHtml: true, key: D('play'), side,
      color: 'var(--led-play)', label: lbl(pm.label), help: pm.help, led: () => clamp(get('play_led') | 0, 0, 2), ledKeys: dk('play_led'),
    });

    /* ---- pad mode buttons ---- */
    const modeNames = ['HOT CUE', 'ROLL', 'SLICER', 'SAMPLER'];
    modeNames.forEach((nm, i) => {
      const m = i + 1, mm = dl('mode' + m);
      makeButton({
        id: side + '.mode' + m, parent: root, x: 128 + i * 74, y: 508, w: 68, h: 26, face: nm, shiftText: DJ.PAD_MODES[i + 4],
        key: D('mode' + m), side, label: lbl(mm.label), help: mm.help, cls: 'cx-btn-mode',
        led: () => { const pmd = get('padmode'); return pmd === i || pmd === i + 4 ? 1 : 0; },
        ledColor: () => (get('padmode') === i + 4 ? DJ.PAD_MODE_COLORS[i + 4] : DJ.PAD_MODE_COLORS[i]),
        ledKeys: dk('padmode'),
      });
    });
    const pp = dl('pad_prev'), pn = dl('pad_next');
    makeButton({ id: side + '.pad_prev', parent: root, x: 428, y: 508, w: 28, h: 26, face: ICON.left, faceHtml: true, key: D('pad_prev'), side, label: lbl(pp.label), help: pp.help });
    makeButton({ id: side + '.pad_next', parent: root, x: 464, y: 508, w: 28, h: 26, face: ICON.right, faceHtml: true, key: D('pad_next'), side, label: lbl(pn.label), help: pn.help });
    silk(root, 'PARAMETER', 420, 538, 80, 'cx-dim');

    /* ---- performance pads ---- */
    for (let i = 1; i <= 8; i++) {
      const c = (i - 1) % 4, r = (i - 1) >> 2;
      const m = dl('pad' + i);
      const w = makeButton({
        id: side + '.pad' + i, parent: root, x: 128 + c * 93, y: 554 + r * 94, w: 85, h: 86, shape: 'pad', key: D('pad' + i), side,
        velocity: true, kind: 'pad', label: lbl(m.label), help: m.help,
      });
      sd.pads.push({ el: w.el, sig: '' });
    }

    /* ---- screws + drop target ---- */
    const sx = side === 'L' ? [12, 488] : [8, 484];
    for (const [x, y, r] of [[sx[0], 744, 20], [sx[1], 744, 70]]) { const s = place(h('i', 'cx-screw', root), x, y); s.style.setProperty('--r', r + 'deg'); }
    sd.drop = h('div', 'cx-drop', root, { 'aria-hidden': 'true' });
    sd.dropLbl = h('span', null, sd.drop);
    wireDrop(sd);

    /* SHIFT held: brighten the blue SHIFT-layer print on this side */
    track({ keys: () => [side + '.shift'], render() { root.classList.toggle('cx-shifted', shiftHeld(side)); } });
    return sd;
  }

  /* ---- needle search touch strip ---- */
  function buildNeedle(sd, x, y, w, hh) {
    const side = sd.side;
    const s = h('div', 'cx-needle', sd.root, { role: 'slider', tabindex: '0', 'aria-valuemin': '0', 'aria-valuemax': '100' });
    place(s, x, y, w, hh);
    const fill = h('div', 'cx-needle-fill', s);
    const pos = h('div', 'cx-needle-pos', s);
    const touchEl = h('div', 'cx-needle-touch', s);
    sd.needleFill = fill; sd.needlePos = pos; sd.needleW = w;
    let touchKey = null;
    const setTouch = (v) => {
      if (!touchKey) touchKey = dkey(side, 'needle');
      v = clamp(v, 0, 1);
      DJ.ctl.set(touchKey, v, 'ui');
      touchEl.style.transform = 'translateX(' + (v * w).toFixed(1) + 'px)';
      s.classList.add('cx-touch');
    };
    const end = () => { if (touchKey) { const k = touchKey; touchKey = null; DJ.ctl.set(k, -1, 'ui'); } s.classList.remove('cx-touch'); };
    const m = meta('d1.needle');
    const wd = {
      id: side + '.needle', el: s, kind: 'strip', label: m.label + ' (' + sideTag(side) + ')', help: m.help,
      control: () => dkey(side, 'needle'),
      press() {}, release: end, setNorm: setTouch, nudge() {},
    };
    let r = null, count = 0;
    pointerDrag(s, {
      down(e) { count++; r = s.getBoundingClientRect(); setTouch((e.clientX - r.left) / (r.width || 1)); },
      move(e) { if (r) setTouch((e.clientX - r.left) / (r.width || 1)); },
      up() { if (--count <= 0) { count = 0; end(); } },
    });
    register(wd);
  }

  /* ---- jog wheel ---- */
  function buildJog(sd, x, y, size) {
    const side = sd.side;
    const j = h('div', 'cx-jog', sd.root, { role: 'button', tabindex: '0', 'aria-roledescription': 'jog wheel' });
    place(j, x, y, size, size);
    j.innerHTML =
      '<div class="cx-jog-glow"></div><div class="cx-jog-led"></div><div class="cx-jog-side"></div>' +
      '<div class="cx-jog-plate"></div><div class="cx-jog-rot"><i class="cx-jog-mark"></i><i class="cx-jog-dimple"></i></div>' +
      '<div class="cx-jog-disp"><svg viewBox="0 0 100 100" aria-hidden="true">' +
      '<circle class="cx-jd-track" cx="50" cy="50" r="46"/>' +
      '<circle class="cx-jd-elapsed" cx="50" cy="50" r="46" pathLength="1000" transform="rotate(-90 50 50)"/>' +
      '<g class="cx-jd-cue"><path d="M50 1.5v8"/></g></svg>' +
      '<div class="cx-jd"><div class="cx-jd-deck">DECK <b></b></div><div class="cx-jd-bpm"></div>' +
      '<div class="cx-jd-sub"><span class="cx-jd-pct"></span><span class="cx-jd-rng"></span></div>' +
      '<div class="cx-jd-time"></div><div class="cx-jd-ind"><span>VINYL</span><span>SLIP</span><span>SYNC</span></div></div></div>';
    sd.jogEl = j;
    sd.jogRot = j.querySelector('.cx-jog-rot');
    sd.jdElapsed = j.querySelector('.cx-jd-elapsed');
    sd.jdCue = j.querySelector('.cx-jd-cue');
    sd.jdTime = j.querySelector('.cx-jd-time');
    const deckN = j.querySelector('.cx-jd-deck b'), bpmEl = j.querySelector('.cx-jd-bpm');
    const pctEl = j.querySelector('.cx-jd-pct'), rngEl = j.querySelector('.cx-jd-rng');
    const [indV, indS, indY] = j.querySelectorAll('.cx-jd-ind span');
    const get = (s) => DJ.ctl.get(dkey(side, s));

    /* control-driven parts of the on-jog display */
    track({
      side,
      keys: () => ['bpm', 'rate', 'vinyl', 'slip', 'slip_active', 'sync_enabled', 'master', 'loaded', 'jog_touch', 'tempo_range', 'tempo'].map((s) => dkey(side, s)),
      render() {
        const n = deckOf(side), loaded = get('loaded') > 0;
        deckN.textContent = String(n);
        bpmEl.textContent = loaded ? DJ.util.fmtBpm(get('bpm')) : '---.-';
        const rate = get('rate');
        const pct = loaded && rate ? (rate - 1) * 100 : get('tempo') * (DJ.TEMPO_RANGES[get('tempo_range')] || 10);
        pctEl.textContent = (pct >= 0 ? '+' : '−') + Math.abs(pct).toFixed(2) + '%';
        rngEl.textContent = '±' + (DJ.TEMPO_RANGES[get('tempo_range')] || 10);
        indV.classList.toggle('cx-on', get('vinyl') > 0);
        indS.classList.toggle('cx-on', get('slip') > 0);
        indS.classList.toggle('cx-warn', get('slip_active') > 0);
        indY.classList.toggle('cx-on', get('sync_enabled') > 0);
        indY.classList.toggle('cx-master', get('master') > 0);
        j.classList.toggle('cx-touch', get('jog_touch') > 0);
        j.classList.toggle('cx-empty', !loaded);
      },
    });

    let touchKey = null, touches = 0;
    const jm = meta('d1.jog_touch');
    const w = {
      id: side + '.jog', el: j, kind: 'jog', label: 'JOG WHEEL (' + sideTag(side) + ')',
      help: 'Vinyl mode: touch the top and turn to scratch; turn the outer edge to bend the pitch and nudge the beats. While paused it searches; with SHIFT it searches fast. ' + jm.help,
      control: () => dkey(side, 'jog_touch'),
      press(vel) { if (touchKey) return; touchKey = dkey(side, 'jog_touch'); DJ.ctl.press(touchKey, vel > 0 ? vel : 1, 'ui'); },
      release() { if (!touchKey) return; const k = touchKey; touchKey = null; DJ.ctl.release(k, 'ui'); },
      /* MIDI relative value: 64 = still; 1..63 = clockwise ticks, 65..127 = counter-clockwise */
      setNorm(v) { const t = Math.round(clamp(v, 0, 1) * 127); const d = t === 0 || t === 64 ? 0 : t < 64 ? t : t - 128; if (d) w.nudge(d); },
      /* revolutions (+ = clockwise); integer values of 1+ are treated as MIDI ticks of 1/128 revolution */
      nudge(d) { if (!d) return; jogTurn(sd, Number.isInteger(d) && Math.abs(d) >= 1 ? d / 128 : d); },
    };
    pointerDrag(j, {
      down(e, p) {
        const r = j.getBoundingClientRect();
        p.cx = r.left + r.width / 2; p.cy = r.top + r.height / 2; p.R = r.width / 2 || 1;
        p.a = Math.atan2(e.clientY - p.cy, e.clientX - p.cx);
        p.touch = Math.hypot(e.clientX - p.cx, e.clientY - p.cy) / p.R <= TOUCH_R;
        if (p.touch) { if (++touches === 1) w.press(1); }
        else j.classList.add('cx-sidegrab');
      },
      move(e, p) {
        const dx = e.clientX - p.cx, dy = e.clientY - p.cy;
        const a = Math.atan2(dy, dx);
        let da = a - p.a;
        if (da > Math.PI) da -= 2 * Math.PI; else if (da < -Math.PI) da += 2 * Math.PI;
        p.a = a;
        if (Math.hypot(dx, dy) < p.R * 0.08) return;   // too close to the centre: angle is unreliable
        jogTurn(sd, da / (2 * Math.PI));                 // screen y points down: increasing angle = clockwise
      },
      up(e, p) {
        if (p.touch) { if (touches > 0 && --touches === 0) w.release(); }
        else j.classList.remove('cx-sidegrab');
      },
    });
    onWheel(j, (d) => jogTurn(sd, (-d / 100) * 0.03)); // wheel = pitch bend on the platter side
    j.addEventListener('keydown', (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey || helpMode()) return;
      let rv = 0;
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') rv = e.shiftKey ? 1 / 256 : 1 / 48;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') rv = e.shiftKey ? -1 / 256 : -1 / 48;
      else if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (!e.repeat) w.press(1); return; }
      if (!rv) return;
      e.preventDefault(); e.stopPropagation();
      jogTurn(sd, rv);
    });
    j.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); w.release(); } });
    register(w);
  }
  function jogTurn(sd, revs) {
    if (!revs || !isFinite(revs)) return;
    const n = deckOf(sd.side);
    eng('jog', n, revs);
    if (!(DJ.ctl.get('d' + n + '.loaded') > 0)) sd.localAng += revs * 360;   // empty deck: platter follows the hand
  }

  /* ---- drag & drop: library rows and audio files onto a deck half ---- */
  function wireDrop(sd) {
    let depth = 0;
    const accept = (e) => {
      const t = e.dataTransfer && e.dataTransfer.types;
      if (!t) return false;
      for (let i = 0; i < t.length; i++) if (t[i] === 'text/x-dj-track' || t[i] === 'Files') return true;
      return false;
    };
    const clear = () => { depth = 0; sd.root.classList.remove('cx-dropping'); };
    sd.root.addEventListener('dragenter', (e) => {
      if (!accept(e)) return;
      e.preventDefault();
      if (depth++ === 0) { sd.dropLbl.textContent = 'Load to deck ' + deckOf(sd.side); sd.root.classList.add('cx-dropping'); }
    });
    sd.root.addEventListener('dragover', (e) => { if (!accept(e)) return; e.preventDefault(); try { e.dataTransfer.dropEffect = 'copy'; } catch (_) { /* readonly */ } });
    sd.root.addEventListener('dragleave', (e) => { if (!accept(e)) return; if (--depth <= 0) clear(); });
    sd.root.addEventListener('drop', (e) => {
      if (!accept(e)) return;
      e.preventDefault();
      e.stopPropagation();                         // keep app.js's drop-anywhere import from also running
      clear();
      document.body.classList.remove('dj-dragging');
      handleDrop(e.dataTransfer, deckOf(sd.side));
    });
  }
  async function handleDrop(dt, n) {
    const L = DJ.library;
    const id = dt.getData('text/x-dj-track');
    if (id) {
      if (!L || typeof L.loadToDeck !== 'function') { DJ.toast('The music library is not available.', { kind: 'warn' }); return; }
      try { await L.loadToDeck(id, n); } catch (e) { DJ.toast('Could not load the track: ' + ((e && e.message) || e), { kind: 'error' }); }
      return;
    }
    const files = [...(dt.files || [])];
    if (!files.length) return;
    if (!L || typeof L.importFiles !== 'function') { DJ.toast('The music library is not available.', { kind: 'warn' }); return; }
    const audio = files.filter((f) => /^audio\//.test(f.type) || /\.(mp3|wav|m4a|aac|flac|ogg|opus|aiff?)$/i.test(f.name));
    try {
      if (!audio.length) { await L.importFiles(files); return; }   // e.g. a CSV track list
      const tracks = await L.importFiles(audio);
      const t = tracks && tracks.find((x) => x && x.hasAudio !== false) || (tracks && tracks[0]);
      if (t && typeof L.loadToDeck === 'function') await L.loadToDeck(t.id, n);
    } catch (e) { DJ.toast('Could not load that file: ' + ((e && e.message) || e), { kind: 'error' }); }
  }

  /* ------------------------------------------------------------------ *
   * Mixer
   * ------------------------------------------------------------------ */
  function buildMixer() {
    const m = h('div', 'cx-mixer', stage);
    place(m, MIX_X, 0, MIX_W, DH);
    place(h('div', 'cx-mixer-plate', m), 2, 8, MIX_W - 4, DH - 16);
    const SX = (i) => 12 + i * 68;            // strip i left edge (strip width 68)
    const tg = (k) => DJ.ctl.get(k) > 0;
    const btnM = (id, key, x, y, w, hh, face, extra) => {
      const mm = meta(key);
      return makeButton(Object.assign({ id, parent: m, x, y, w, h: hh, face, key, label: mm.label, help: mm.help }, extra || {}));
    };
    const tog = (id, key, x, y, w, hh, face, color, extra) => btnM(id, key, x, y, w, hh, face, Object.assign({
      mode: 'toggle', color, led: () => (tg(key) ? 1 : 0), ledKeys: () => [key], pressedState: () => tg(key),
    }, extra || {}));
    const knobM = (id, key, x, y, size, print, center, extra) => {
      const mm = meta(key);
      return makeKnob(Object.assign({ id, parent: m, x, y, size, key, print, center, label: mm.label, help: mm.help }, extra || {}));
    };

    /* row A: LOAD buttons over their strips */
    CH_ORDER.forEach((ch, i) => {
      const mm = meta('d' + ch + '.load');
      makeButton({
        id: 'd' + ch + '.load', parent: m, x: SX(i) + 7, y: 18, w: 54, h: 24, face: 'LOAD <b>' + ch + '</b>', faceHtml: true,
        key: 'd' + ch + '.load', label: 'LOAD DECK ' + ch, help: mm.help, cls: 'cx-btn-load', color: 'var(--deck' + ch + ')',
      });
    });

    /* row B1: MIC | OSC knobs */
    place(h('div', 'cx-sep', m), 146, 52, 1, 40);
    silk(m, 'MIC', 12, 50, 30, 'cx-title cx-l');
    tog('mix.mic_on', 'mix.mic_on', 14, 66, 34, 20, 'ON', 'var(--accent)');
    knobM('mix.mic_level', 'mix.mic_level', 54, 52, 32, 'LEVEL');
    knobM('mix.mic_hi', 'mix.mic_hi', 88, 56, 26, 'HI', true);
    knobM('mix.mic_low', 'mix.mic_low', 116, 56, 26, 'LOW', true);
    silk(m, 'OSC SAMPLER', 152, 50, 70, 'cx-title cx-l');
    knobM('mix.osc_vol', 'mix.osc_vol', 186, 56, 32, 'VOLUME');
    knobM('mix.osc_param', 'mix.osc_param', 236, 56, 32, 'PARAMETER', true);

    /* row B2: oscillator buttons (hold) */
    [['mix.osc_noise', 'NOISE'], ['mix.osc_siren', 'SIREN'], ['mix.osc_horn', 'HORN'], ['mix.osc_laser', 'LASER']].forEach(([k, face], i) => {
      btnM(k, k, SX(i) + 9, 100, 50, 20, face, { color: 'var(--led-white)', led: () => (DJ.ctl.get(k) > 0 ? 1 : 0), ledKeys: () => [k], cls: 'cx-btn-sm' });
    });

    /* row C: sound colour FX selectors */
    silk(m, 'SOUND COLOR FX', 12, 126, 272, 'cx-title');
    [['mix.color_echo', 'ECHO'], ['mix.color_jet', 'JET'], ['mix.color_pitch', 'PITCH'], ['mix.color_filter', 'FILTER']].forEach(([k, face], i) => {
      btnM(k, k, SX(i) + 7, 138, 54, 22, face, {
        color: '#2ec8ec', led: () => (DJ.ctl.get('mix.color_fx') === i ? 1 : 0), ledKeys: () => ['mix.color_fx'],
        pressedState: () => DJ.ctl.get('mix.color_fx') === i,
      });
    });

    /* channel strips (3 1 2 4) */
    CH_ORDER.forEach((ch, i) => {
      const x = SX(i), c = (k) => 'ch' + ch + '.' + k;
      const cl = (k) => 'CH ' + ch + ' ' + meta(c(k)).label.replace(/^CH /, '');
      const ch2 = (k) => ({ label: cl(k), help: meta(c(k)).help });
      if (i) place(h('div', 'cx-stripline', m), x, 170, 1, 494);
      /* input switch */
      silk(m, 'DECK', x + 1, 171, 18, 'cx-tiny cx-r');
      silk(m, 'LAB', x + 49, 171, 18, 'cx-tiny cx-l');
      makeSwitch(Object.assign({ id: c('input'), parent: m, x: x + 21, y: 170, w: 26, h: 12, key: c('input'), labels: DJ.INPUTS }, ch2('input')));
      /* knobs */
      makeKnob(Object.assign({ id: c('trim'), parent: m, x: x + 14, y: 188, size: 40, key: c('trim'), print: 'TRIM', center: true }, ch2('trim')));
      makeKnob(Object.assign({ id: c('hi'), parent: m, x: x + 14, y: 236, size: 40, key: c('hi'), print: 'HI', center: true }, ch2('hi')));
      makeKnob(Object.assign({ id: c('mid'), parent: m, x: x + 14, y: 284, size: 40, key: c('mid'), print: 'MID', center: true }, ch2('mid')));
      makeKnob(Object.assign({ id: c('low'), parent: m, x: x + 14, y: 332, size: 40, key: c('low'), print: 'LOW', center: true }, ch2('low')));
      makeKnob(Object.assign({ id: c('color'), parent: m, x: x + 14, y: 380, size: 40, key: c('color'), print: 'COLOR', center: true, cls: 'cx-knob-color' }, ch2('color')));
      /* FX assign */
      for (const u of [1, 2]) {
        const k = c('fx' + u);
        makeButton(Object.assign({
          id: k, parent: m, x: x + 6 + (u - 1) * 30, y: 434, w: 26, h: 16, face: 'FX' + u, key: k, mode: 'toggle', cls: 'cx-btn-xs',
          color: u === 1 ? 'var(--accent)' : '#ff9a2e', led: () => (tg(k) ? 1 : 0), ledKeys: () => [k], pressedState: () => tg(k),
        }, ch2('fx' + u)));
      }
      /* headphone cue */
      const pk = c('pfl');
      makeButton(Object.assign({
        id: pk, parent: m, x: x + 10, y: 458, w: 48, h: 22, face: ICON.phones + '<b>' + ch + '</b>', faceHtml: true, key: pk, mode: 'toggle',
        color: 'var(--led-cue)', led: () => (tg(pk) ? 1 : 0), ledKeys: () => [pk], pressedState: () => tg(pk), cls: 'cx-btn-pfl',
      }, ch2('pfl')));
      /* channel fader + level meter */
      makeFader(Object.assign({ id: c('fader'), parent: m, x: x + 8, y: 488, w: 40, h: 176, key: c('fader'), dir: 'v', capW: 34, capH: 20, cls: 'cx-fader-ch' }, ch2('fader')));
      buildMeter(m, x + 52, 494, 7, 164, (mt) => (mt.ch ? mt.ch[ch - 1] : 0));
      /* crossfader assign */
      makeSwitch(Object.assign({ id: c('xf_assign'), parent: m, x: x + 13, y: 674, w: 42, h: 12, key: c('xf_assign'), labels: DJ.XF_ASSIGN }, ch2('xf_assign')));
      silk(m, 'A', x + 7, 688, 12, 'cx-tiny cx-l');
      silk(m, 'THRU', x + 22, 688, 24, 'cx-tiny');
      silk(m, 'B', x + 50, 688, 12, 'cx-tiny cx-r');
    });
    silk(m, 'X-FADER ASSIGN', 12, 662, 272, 'cx-tiny cx-dim');

    /* front: crossfader + curves */
    knobM('mix.xf_curve', 'mix.xf_curve', 14, 704, 30, 'X-F CURVE', false, { printCls: 'cx-tiny' });
    makeFader({ id: 'mix.xfader', parent: m, x: 54, y: 702, w: 188, h: 38, key: 'mix.xfader', dir: 'h', capW: 22, capH: 36, kind: 'xfader', cls: 'cx-fader-x', label: meta('mix.xfader').label, help: meta('mix.xfader').help });
    silk(m, 'A', 46, 742, 12, 'cx-tiny');
    silk(m, 'CROSSFADER', 98, 742, 100, 'cx-tiny cx-dim');
    silk(m, 'B', 238, 742, 12, 'cx-tiny');
    knobM('mix.fader_curve', 'mix.fader_curve', 252, 704, 30, 'CH CURVE', false, { printCls: 'cx-tiny' });

    /* master column */
    const MX = 292;
    const bm = meta('lib.browse'), pm = meta('lib.press');
    makeEncoder({
      id: 'lib.browse', parent: m, x: MX + 34, y: 10, size: 52, label: bm.label, help: bm.help + ' ' + pm.help, cls: 'cx-enc-browse',
      keyOf: () => 'lib.browse', dragDown: 1, dragRight: 1, wheelDown: 1, upStep: -1,
      onStep(n) { const s = Math.sign(n); for (let k = Math.abs(n); k > 0; k--) DJ.ctl.set('lib.browse', s, 'ui'); },
      /* MIDI relative value: 64 = still; 1..63 = down, 65..127 = up */
      setNorm(v) { const t = Math.round(clamp(v, 0, 1) * 127); const d = t === 0 || t === 64 ? 0 : t < 64 ? t : t - 128; for (let k = Math.abs(d); k > 0; k--) DJ.ctl.set('lib.browse', Math.sign(d), 'ui'); },
      push: { id: 'lib.press', key: 'lib.press', label: pm.label, help: pm.help },
    });
    silk(m, 'BROWSE', MX, 22, 32, 'cx-tiny cx-l');
    silk(m, 'PUSH', MX + 88, 22, 32, 'cx-tiny cx-r');
    btnM('lib.back', 'lib.back', MX + 4, 70, 52, 22, 'BACK', { cls: 'cx-btn-sm' });
    btnM('lib.prepare', 'lib.prepare', MX + 64, 70, 52, 22, 'LOAD<br>PREPARE', { faceHtml: true, cls: 'cx-btn-sm cx-btn-2l' });
    place(h('div', 'cx-hsep', m), MX + 4, 100, 112, 1);
    silk(m, 'SAMPLER', MX + 4, 104, 112, 'cx-title cx-l');
    knobM('mix.sampler_vol', 'mix.sampler_vol', MX + 6, 116, 32, 'VOLUME');
    tog('mix.sampler_cue', 'mix.sampler_cue', MX + 56, 122, 56, 20, ICON.phones + ' CUE', 'var(--led-cue)', { faceHtml: true, cls: 'cx-btn-sm cx-btn-pfl' });
    knobM('mix.color_param', 'mix.color_param', MX + 42, 160, 36, 'COLOR PARAMETER', true, { cls: 'cx-knob-color' });
    place(h('div', 'cx-hsep', m), MX + 4, 210, 112, 1);
    knobM('mix.master', 'mix.master', MX + 4, 218, 44, 'MASTER');
    knobM('mix.booth', 'mix.booth', MX + 72, 222, 38, 'BOOTH');
    /* master meter with dB print */
    const mtX = MX + 58;
    buildMeter(m, mtX, 278, 8, 168, (mt) => (mt.master ? mt.master[0] : 0));
    buildMeter(m, mtX + 12, 278, 8, 168, (mt) => (mt.master ? mt.master[1] : 0));
    silk(m, 'L', mtX - 1, 448, 10, 'cx-tiny');
    silk(m, 'R', mtX + 11, 448, 10, 'cx-tiny');
    const dbPrint = [[0, '0'], [2, '-2'], [4, '-4'], [6, '-8'], [8, '-12'], [10, '-18'], [12, '-26'], [14, '-36']];
    for (const [i, t] of dbPrint) silk(m, t, mtX - 28, 278 + i * 11.2 - 1, 24, 'cx-tiny cx-r');
    silk(m, 'MASTER', mtX + 26, 356, 30, 'cx-tiny cx-l cx-vert');
    place(h('div', 'cx-hsep', m), MX + 4, 466, 112, 1);
    silk(m, 'HEADPHONES', MX + 4, 470, 112, 'cx-title');
    knobM('mix.hp_mix', 'mix.hp_mix', MX + 10, 484, 36, 'MIX');
    knobM('mix.hp_level', 'mix.hp_level', MX + 72, 484, 36, 'LEVEL');
    tog('mix.master_cue', 'mix.master_cue', MX + 4, 534, 52, 20, 'MASTER CUE', 'var(--led-cue)', { cls: 'cx-btn-sm' });
    tog('mix.split_cue', 'mix.split_cue', MX + 64, 534, 52, 20, 'SPLIT CUE', 'var(--led-cue)', { cls: 'cx-btn-sm' });
    /* product print */
    const logo = h('div', 'cx-logo', m, { 'aria-hidden': 'true' });
    place(logo, MX, 588, 120, 60);
    logo.innerHTML = '<span>DJ <b>booth</b></span><small>4-CHANNEL PERFORMANCE CONTROLLER</small>';
    /* front buttons */
    tog('g.quantize', 'g.quantize', MX + 4, 676, 52, 22, 'QUANTIZE', 'var(--accent)', { cls: 'cx-btn-sm' });
    btnM('mix.rec', 'mix.rec', MX + 64, 676, 52, 22, 'REC', {
      cls: 'cx-btn-sm cx-btn-rec', color: 'var(--accent)', led: () => (DJ.ctl.get('mix.recording') > 0 ? 2 : 0), ledKeys: () => ['mix.recording'],
    });
    tog('mix.limiter', 'mix.limiter', MX + 4, 712, 52, 22, 'LIMITER', 'var(--led-play)', { cls: 'cx-btn-sm' });
    const recLcd = h('div', 'cx-lcd cx-reclcd', m, { 'aria-hidden': 'true' });
    place(recLcd, MX + 64, 712, 52, 22);
    const recTxt = h('span', null, recLcd, { text: 'REC' });
    track({ keys: () => ['mix.recording'], render() { const on = DJ.ctl.get('mix.recording') > 0; recLcd.classList.toggle('cx-on', on); recTxt.textContent = on ? '● REC' : 'STANDBY'; } });

    for (const [x, y] of [[8, 744], [MIX_W - 18, 744]]) place(h('i', 'cx-screw', m), x, y);
  }

  /** 15-LED level meter. Lit LEDs are a clipped copy of the unlit stack: one style write per level change. */
  function buildMeter(parent, x, y, w, hh, get) {
    const mt = h('div', 'cx-meter', parent, { 'aria-hidden': 'true' });
    place(mt, x, y, w, hh);
    const off = h('div', 'cx-meter-off', mt), on = h('div', 'cx-meter-on', mt);
    for (let i = 0; i < 15; i++) { h('i', null, off); h('i', null, on); }
    meters.push({ on, get, c: -1 });
  }
  function ledCount(peak) {
    if (!(peak > 0)) return 0;
    const db = 20 * Math.log10(peak);
    let c = 0;
    while (c < 15 && db >= METER_DB[c]) c++;
    return c;
  }

  /* ------------------------------------------------------------------ *
   * Per-frame work (one rAF loop; no layout reads; DOM writes only on change)
   * ------------------------------------------------------------------ */
  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (!onScreen || document.hidden || (DJ.view && DJ.view !== 'booth')) return;
    const ph = Math.floor(now / BLINK_HALF_MS) & 1;
    if (ph !== blinkPh) { blinkPh = ph; stage.classList.toggle('cx-ph', ph === 1); }
    if (dirty.size) {
      const list = [...dirty];
      dirty.clear();
      for (const r of list) { try { r.render(); } catch (e) { console.error('[controller] render failed', e); } }
    }
    if (!DJ.engine) return;
    if (now - lastInfoPoll > INFO_POLL_MS) {
      lastInfoPoll = now;
      refreshInfo(sides.L); refreshInfo(sides.R);
      const mb = eng('masterBpm');
      const v = typeof mb === 'number' && isFinite(mb) ? Math.round(mb * 10) / 10 : 0;
      if (v !== masterBpm) { masterBpm = v; dirty.add(sides.L.fxRender); dirty.add(sides.R.fxRender); }
    }
    const mt = eng('meters');
    if (mt) for (const m of meters) {
      const c = ledCount(m.get(mt));
      if (c !== m.c) { m.c = c; m.on.style.clipPath = 'inset(' + (((15 - c) / 15) * 100).toFixed(3) + '% 0 0 0)'; }
    }
    deckFrame(sides.L, now);
    deckFrame(sides.R, now);
    beatLeds(now);
    if (padsDue || now - lastPadPoll >= PAD_POLL_MS) { lastPadPoll = now; padsDue = false; pollPads(sides.L); pollPads(sides.R); }
  }

  function refreshInfo(sd) {
    if (!sd) return;
    const n = deckOf(sd.side);
    const inf = DJ.ctl.get('d' + n + '.loaded') > 0 ? eng('deckInfo', n) : null;
    const dur = inf && isFinite(inf.duration) && inf.duration > 0 ? inf.duration : 0;
    const cue = inf && typeof inf.cuePoint === 'number' && isFinite(inf.cuePoint) ? inf.cuePoint : null;
    sd.info = { duration: dur, cuePoint: cue };
    const key = dur && cue != null ? Math.round((cue / dur) * 3600) / 10 : null;
    if (key !== sd.lastCue) {
      sd.lastCue = key;
      if (sd.jdCue) {
        sd.jdCue.style.display = key == null ? 'none' : '';
        if (key != null) sd.jdCue.setAttribute('transform', 'rotate(' + key + ' 50 50)');
      }
    }
  }

  function deckFrame(sd, now) {
    const n = deckOf(sd.side);
    const loaded = DJ.ctl.get('d' + n + '.loaded') > 0;
    const dur = sd.info.duration;
    let pos = 0;
    if (loaded) { const p = eng('getPosition', n); if (typeof p === 'number' && isFinite(p)) pos = p; }
    /* platter marker: one revolution per 1.8 s of audio */
    let ang = loaded ? (pos / SEC_PER_REV) * 360 : sd.localAng;
    ang = ((ang % 360) + 360) % 360;
    if (Math.abs(ang - sd.lastAng) > 0.05) { sd.lastAng = ang; sd.jogRot.style.transform = 'rotate(' + ang.toFixed(2) + 'deg)'; }
    /* elapsed ring + needle position */
    const prog = loaded && dur > 0 ? clamp(pos / dur, 0, 1) : 0;
    const pk = Math.round(prog * 1000);
    if (pk !== sd.lastProg) {
      sd.lastProg = pk;
      sd.jdElapsed.style.strokeDasharray = pk + ' 1000';
      sd.needleFill.style.transform = 'scaleX(' + (pk / 1000).toFixed(3) + ')';
    }
    const nx = Math.round(prog * sd.needleW * 2) / 2;
    if (nx !== sd.lastNx) { sd.lastNx = nx; sd.needlePos.style.transform = 'translateX(' + nx + 'px)'; }
    /* remaining time */
    const rem = loaded && dur > 0 ? Math.max(0, dur - pos) : NaN;
    const t = loaded && dur > 0 ? '-' + DJ.util.fmtTime(rem) : '--:--.-';
    if (t !== sd.lastT) { sd.lastT = t; sd.jdTime.textContent = t; }
    /* LED ring: 0 off, 1 dim (loaded), 2 lit (playing), 3 beat flash off-phase (last 30 s) */
    const playing = DJ.ctl.get('d' + n + '.playing') > 0;
    let ring = !loaded ? 0 : playing ? 2 : 1;
    const warn = loaded && playing && dur > 0 && rem < 30;
    if (warn) {
      const b = eng('beatAt', n, pos);
      const phase = typeof b === 'number' && isFinite(b) ? b - Math.floor(b) : (now / 500) % 1;
      if (phase >= 0.5) ring = 3;
    }
    if (ring !== sd.lastRing) { sd.lastRing = ring; sd.jogEl.setAttribute('data-ring', String(ring)); }
    if (warn !== sd.lastWarn) { sd.lastWarn = warn; sd.jogEl.classList.toggle('cx-endwarn', warn); }
  }

  /** FX "BEAT" LEDs flash on the master deck's beats. */
  function beatLeds() {
    let on = false;
    const m = eng('masterDeck');
    if (m && DJ.ctl.get('d' + m + '.playing') > 0) {
      const b = eng('beatAt', m, eng('getPosition', m));
      if (typeof b === 'number' && isFinite(b)) on = b - Math.floor(b) < 0.18;
    }
    for (const s of ['L', 'R']) {
      const sd = sides[s];
      if (sd.beatOn !== on) { sd.beatOn = on; sd.beatLed.classList.toggle('cx-on', on); }
    }
  }

  function pollPads(sd) {
    const n = deckOf(sd.side);
    for (let i = 0; i < 8; i++) {
      const st = eng('padState', n, i + 1);
      const col = st && typeof st.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(st.color) ? st.color : null;
      const lit = !!(st && st.lit), bl = !!(st && st.blink);
      const sig = (col || '-') + (lit ? 1 : 0) + (bl ? 1 : 0);
      const p = sd.pads[i];
      if (sig === p.sig) continue;
      p.sig = sig;
      if (col) p.el.style.setProperty('--pc', col);
      p.el.classList.toggle('cx-pad-lit', !!col && lit && !bl);
      p.el.classList.toggle('cx-pad-dim', !!col && !lit && !bl);
      p.el.classList.toggle('cx-pad-bl', !!col && bl);
    }
  }

  /* ------------------------------------------------------------------ *
   * Scaling + focus (narrow screens)
   * ------------------------------------------------------------------ */
  function layout() {
    if (!viewport) return;
    const w = viewport.clientWidth;
    if (!w) return;                                   // hidden view
    const wasNarrow = narrow;
    narrow = w < NARROW_W;
    if (narrow !== wasNarrow || bar.hidden === narrow) bar.hidden = !narrow;
    const mode = narrow ? focus : 'all';
    const [rx, rw] = FOCUS[mode];
    let s = w / rw;
    s = Math.min(s, mode === 'all' ? MAX_SCALE : 1.5);
    const offX = mode === 'all' ? Math.max(0, (w - DW * s) / 2) : -rx * s;
    scale = s;
    stage.style.transform = 'translate(' + offX.toFixed(2) + 'px,0) scale(' + s.toFixed(5) + ')';
    viewport.style.height = Math.ceil(DH * s) + 'px';
    host.classList.toggle('cx-narrow', narrow);
    host.setAttribute('data-focus', mode);
    // composited layers keep their first raster scale: drop and restore will-change so they stay crisp
    stage.classList.add('cx-reraster');
    requestAnimationFrame(() => requestAnimationFrame(() => stage.classList.remove('cx-reraster')));
  }
  function setFocus(mode, persist) {
    if (!FOCUS[mode]) mode = 'all';
    focus = mode;
    if (persist !== false) { DJ.util.store.set('cx.focus', mode); hlPrevFocus = null; } // the user's own pick wins over a tour restore
    if (bar) for (const b of bar.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.focus === mode));
    layout();
  }
  function regionOf(r) {
    const cx = r.x + r.w / 2;
    return cx < MIX_X ? 'left' : cx < RD_X ? 'mixer' : 'right';
  }
  /** Design-space rectangle of an element inside the stage (offset* ignore transforms). */
  function designRect(el) {
    let x = 0, y = 0, n = el;
    while (n && n !== stage) { x += n.offsetLeft; y += n.offsetTop; n = n.offsetParent; }
    return { x, y, w: el.offsetWidth, h: el.offsetHeight };
  }

  /* ------------------------------------------------------------------ *
   * Public helpers for the tour / help
   * ------------------------------------------------------------------ */
  function flash(id) {
    const w = widgets.get(id);
    if (!w || !w.el || typeof w.el.animate !== 'function') return;
    w.el.animate([
      { outline: '2px solid rgba(255,255,255,.95)', outlineOffset: '2px' },
      { outline: '2px solid rgba(255,255,255,0)', outlineOffset: '9px' },
    ], { duration: 520, easing: 'ease-out' });
  }
  function highlight(id) {
    if (hlRing) { hlRing.remove(); hlRing = null; hlId = null; }
    const w = id && stage ? widgets.get(id) : null;
    if (!w) {
      // tour finished: give the user back the zoom they had chosen
      if (hlPrevFocus) { const f = hlPrevFocus; hlPrevFocus = null; if (focus !== f) setFocus(f, false); }
      return;
    }
    const r = designRect(w.el);
    if (narrow) {                                     // phones: zoom to the part of the controller being shown
      const reg = regionOf(r);
      if (reg !== focus) { if (!hlPrevFocus) hlPrevFocus = focus; setFocus(reg, false); }
    }
    const pad = 7, round = w.kind === 'jog' || w.kind === 'knob' || w.kind === 'encoder' || w.el.classList.contains('cx-btn-round');
    hlRing = h('div', 'cx-hl' + (round ? ' cx-hl-round' : ''), stage, { 'aria-hidden': 'true' });
    place(hlRing, r.x - pad, r.y - pad, r.w + pad * 2, r.h + pad * 2);
    hlId = id;
    try { w.el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: DJ.env && DJ.env.reducedMotion ? 'auto' : 'smooth' }); } catch (_) { /* old browsers */ }
  }

  /* ------------------------------------------------------------------ *
   * init
   * ------------------------------------------------------------------ */
  function init(el) {
    if (inited || !el) return;
    inited = true;
    host = el;
    host.classList.add('cx-root');
    host.textContent = '';

    bar = h('div', 'cx-focusbar', host, { role: 'group', 'aria-label': 'Controller zoom' });
    for (const [mode, text] of FOCUS_LABELS) {
      const b = h('button', null, bar, { type: 'button', text, 'data-focus': mode, 'aria-pressed': 'false' });
      b.addEventListener('click', () => setFocus(mode));
    }
    bar.hidden = true;
    viewport = h('div', 'cx-viewport', host);
    stage = h('div', 'cx-stage', viewport);
    stage.style.setProperty('--dc', 'var(--deck1)');
    stage.addEventListener('contextmenu', (e) => e.preventDefault()); // long-press on touch
    stage.addEventListener('dragstart', (e) => e.preventDefault());
    for (const [x, y] of [[12, 12], [DW - 22, 12]]) place(h('i', 'cx-screw', stage), x, y);

    buildDeck('L');
    buildMixer();
    buildDeck('R');

    DJ.ctl.onAny(onCtlChange);
    if (DJ.bus) {
      const deckEvt = (d) => {
        const n = d && d.deck;
        for (const s of ['L', 'R']) if (sides[s] && deckOf(s) === n) { refreshInfo(sides[s]); sides[s].lastProg = -1; sides[s].lastT = ''; }
        padsDue = true;
      };
      DJ.bus.on('deck:loaded', deckEvt);
      DJ.bus.on('deck:unloaded', deckEvt);
      DJ.bus.on('deck:cues', deckEvt);
      DJ.bus.on('deck:pads', () => { padsDue = true; });
      DJ.bus.on('view', () => requestAnimationFrame(layout));
    }

    focus = DJ.util.store.get('cx.focus', 'all');
    if (!FOCUS[focus]) focus = 'all';
    setFocus(focus, false);
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => layout()).observe(viewport);
    else window.addEventListener('resize', layout);
    if (typeof IntersectionObserver === 'function') {
      new IntersectionObserver((en) => { onScreen = en.some((x) => x.isIntersecting); }, { rootMargin: '80px' }).observe(viewport);
    }
    layout();
    raf = requestAnimationFrame(frame);
    DJ.ui.ready = true;
    DJ.bus && DJ.bus.emit('ui:ready');
  }

  DJ.ui = {
    init,
    widgets,
    flash,
    highlight,
    /** 'all' | 'left' | 'mixer' | 'right' — zoom used on narrow screens */
    setFocus: (mode) => setFocus(mode),
    get focus() { return focus; },
    get scale() { return scale; },
    get highlighted() { return hlId; },
    /** ids of all widgets, in build order */
    ids: () => [...widgets.keys()],
    ready: false,
  };
})();
