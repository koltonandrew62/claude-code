/* Warehouse — UI widgets: DOM helper, knobs, faders, segmented controls, toasts, dialogs */
(function () {
  'use strict';
  const HS = window.HS;

  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  function h(tag, attrs) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const k in attrs) {
        const v = attrs[k];
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k === 'html') el.innerHTML = v;
        else if (k === 'style') el.style.cssText = v;
        else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    for (let i = 2; i < arguments.length; i++) {
      const kids = [].concat(arguments[i]);
      for (const c of kids) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(c));
    }
    return el;
  }
  HS.$ = $; HS.$$ = $$; HS.h = h;

  /* formatting */
  HS.fmt = {
    pct: (v) => Math.round(v * 100) + '%',
    hz: (v) => (v >= 1000 ? (v / 1000).toFixed(v >= 10000 ? 0 : 1) + 'k' : Math.round(v) + ''),
    sec: (v) => (v >= 1 ? v.toFixed(2) + 's' : Math.round(v * 1000) + 'ms'),
    db: (v) => (v <= -60 ? '−∞' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1)),
    sdb: (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1) + 'dB',
    pan: (v) => (Math.abs(v) < 0.02 ? 'C' : (v < 0 ? 'L' : 'R') + Math.round(Math.abs(v) * 100)),
    st: (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(Math.round(v)),
    int: (v) => String(Math.round(v))
  };

  /* ---------- knob ---------- */
  const R = 16, CX = 22, CY = 22, A0 = -135, A1 = 135;
  const pt = (deg) => { const a = (deg * Math.PI) / 180; return [CX + R * Math.sin(a), CY - R * Math.cos(a)]; };
  const arc = (n0, n1) => {
    const d0 = A0 + (A1 - A0) * n0, d1 = A0 + (A1 - A0) * n1;
    if (d1 - d0 < 0.5) return '';
    const [x0, y0] = pt(d0), [x1, y1] = pt(d1);
    return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${R} ${R} 0 ${d1 - d0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  };
  const TRACK = arc(0, 1);
  /* o: {label, min, max, value, def, step, curve:'exp', fmt, center, get, set, onStart, onEnd, hint, small} */
  HS.knob = function (o) {
    const min = o.min, max = o.max, exp = o.curve === 'exp';
    const toN = (v) => (exp ? Math.log(v / min) / Math.log(max / min) : (v - min) / (max - min));
    const fromN = (n) => {
      n = n < 0 ? 0 : n > 1 ? 1 : n;
      let v = exp ? min * Math.pow(max / min, n) : min + n * (max - min);
      if (o.step) v = Math.round(v / o.step) * o.step;
      return +v.toFixed(5);
    };
    const fmt = o.fmt || ((v) => v.toFixed(2));
    const el = h('div', { class: 'knob' + (o.small ? ' sm' : ''), tabindex: 0, role: 'slider', 'aria-label': o.label, 'data-hint': o.hint || o.label + ': drag up or down, Shift for fine, double-click to reset' });
    el.innerHTML = `<svg viewBox="0 0 44 44" aria-hidden="true"><path class="k-tr" d="${TRACK}"/><path class="k-arc"/><circle class="k-cap" cx="22" cy="22" r="11.5"/><line class="k-ind" x1="22" y1="22" x2="22" y2="13"/></svg><span class="k-v"></span><span class="k-l"></span>`;
    el.querySelector('.k-l').textContent = o.label;
    const arcEl = el.querySelector('.k-arc'), ind = el.querySelector('.k-ind'), vEl = el.querySelector('.k-v');
    let val = o.value;
    const c0 = o.center != null ? toN(o.center) : null;
    const draw = () => {
      const n = Math.min(1, Math.max(0, toN(val)));
      arcEl.setAttribute('d', c0 != null ? arc(Math.min(c0, n), Math.max(c0, n)) : arc(0, n));
      ind.setAttribute('transform', `rotate(${A0 + (A1 - A0) * n} 22 22)`);
      vEl.textContent = fmt(val);
      el.setAttribute('aria-valuetext', fmt(val));
    };
    const setV = (v) => { if (v === val) return; val = v; draw(); o.set(v); };
    draw();
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      el.focus();
      el.setPointerCapture(e.pointerId);
      const y0 = e.clientY, n0 = toN(val);
      el.classList.add('drag');
      if (o.onStart) o.onStart();
      const mv = (ev) => setV(fromN(n0 + (y0 - ev.clientY) / (ev.shiftKey ? 900 : 200)));
      const up = () => {
        el.removeEventListener('pointermove', mv);
        el.removeEventListener('pointerup', up);
        el.removeEventListener('pointercancel', up);
        el.classList.remove('drag');
        if (o.onEnd) o.onEnd();
      };
      el.addEventListener('pointermove', mv);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
    });
    el.addEventListener('dblclick', () => { if (o.def == null) return; if (o.onStart) o.onStart(); setV(o.def); if (o.onEnd) o.onEnd(); });
    let wt = null;
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (!wt && o.onStart) o.onStart();
      const stepN = o.step ? Math.max(o.step / (max - min), 0.002) : e.shiftKey ? 0.004 : 0.02;
      setV(fromN(toN(val) - Math.sign(e.deltaY) * stepN));
      clearTimeout(wt);
      wt = setTimeout(() => { wt = null; if (o.onEnd) o.onEnd(); }, 350);
    }, { passive: false });
    el.addEventListener('keydown', (e) => {
      const stepN = o.step ? o.step / (max - min) : e.shiftKey ? 0.005 : 0.03;
      let n = null;
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') n = toN(val) + stepN;
      else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') n = toN(val) - stepN;
      else if (e.key === 'Home') n = 0;
      else if (e.key === 'End') n = 1;
      if (n == null) return;
      e.preventDefault();
      e.stopPropagation();
      if (o.onStart) o.onStart();
      setV(fromN(n));
      if (o.onEnd) o.onEnd();
    });
    return { el, set(v) { val = v; draw(); } };
  };

  /* ---------- fader (dB) with meter ---------- */
  const G6 = Math.pow(HS.dbToGain(6), 0.25);
  const dbToPos = (db) => (db <= -60 ? 0 : Math.pow(HS.dbToGain(db), 0.25) / G6);
  const posToDb = (p) => { if (p <= 0.012) return -60; const g = Math.pow(p * G6, 4); return Math.max(-60, Math.min(6, 20 * Math.log10(g))); };
  HS.meterPos = (db) => (db <= -60 ? 0 : Math.min(1, Math.pow(HS.dbToGain(db), 0.25) / G6));
  HS.fader = function (o) {
    const el = h('div', { class: 'fader', tabindex: 0, role: 'slider', 'aria-label': o.label, 'data-hint': o.label + ': drag, Shift for fine, double-click for 0 dB' });
    el.innerHTML = '<div class="f-scale"></div><div class="f-slot"></div><div class="f-meter"><i class="mL"></i><i class="mR"></i><b class="pk"></b></div><div class="f-cap"></div>';
    const scale = el.querySelector('.f-scale');
    for (const d of [6, 0, -6, -12, -24, -40]) scale.append(h('span', { style: `bottom:${(dbToPos(d) * 100).toFixed(1)}%`, text: d > 0 ? '+' + d : d === 0 ? '0' : '−' + -d }));
    const cap = el.querySelector('.f-cap');
    let val = o.value;
    const draw = () => { cap.style.bottom = `calc(${(dbToPos(val) * 100).toFixed(2)}% - 9px)`; if (o.onDraw) o.onDraw(val); };
    const setV = (v) => { v = Math.round(v * 10) / 10; if (v === val) return; val = v; draw(); o.set(v); };
    draw();
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      el.focus();
      el.setPointerCapture(e.pointerId);
      const rect = el.getBoundingClientRect();
      if (o.onStart) o.onStart();
      if (!e.target.classList.contains('f-cap')) setV(posToDb(1 - (e.clientY - rect.top - 9) / (rect.height - 18)));
      const pStart = dbToPos(val), yS = e.clientY;
      const mv = (ev) => setV(posToDb(pStart + (yS - ev.clientY) / ((rect.height - 18) * (ev.shiftKey ? 4 : 1))));
      const up = () => { el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); if (o.onEnd) o.onEnd(); };
      el.addEventListener('pointermove', mv);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
    });
    el.addEventListener('dblclick', () => { if (o.onStart) o.onStart(); setV(0); if (o.onEnd) o.onEnd(); });
    el.addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowUp' ? 0.5 : e.key === 'ArrowDown' ? -0.5 : 0;
      if (!d) return;
      e.preventDefault(); e.stopPropagation();
      if (o.onStart) o.onStart();
      setV(Math.max(-60, Math.min(6, val + d * (e.shiftKey ? 0.2 : 1))));
      if (o.onEnd) o.onEnd();
    });
    const mL = el.querySelector('.mL'), mR = el.querySelector('.mR'), pk = el.querySelector('.pk');
    return {
      el,
      set(v) { val = v; draw(); },
      meter(l, r, hold) {
        mL.style.transform = `scaleY(${l.toFixed(3)})`;
        mR.style.transform = `scaleY(${(r == null ? l : r).toFixed(3)})`;
        pk.style.bottom = (hold * 100).toFixed(1) + '%';
        pk.classList.toggle('clip', hold > 0.995);
      }
    };
  };

  /* ---------- segmented control ---------- */
  HS.seg = function (opts, value, onChange, cls) {
    const el = h('div', { class: 'seg' + (cls ? ' ' + cls : ''), role: 'radiogroup' });
    for (const [v, label, hint] of opts) {
      el.append(h('button', {
        class: v === value ? 'on' : '', role: 'radio', 'aria-checked': v === value ? 'true' : 'false', 'data-hint': hint || null, text: label,
        onclick: () => { if (v !== value) onChange(v); }
      }));
    }
    return el;
  };
  HS.select = function (opts, value, onChange, attrs) {
    const el = h('select', attrs || {});
    for (const o of opts) {
      if (o.group) {
        const g = h('optgroup', { label: o.group });
        for (const [v, l] of o.items) g.append(h('option', { value: v, text: l, selected: String(v) === String(value) }));
        el.append(g);
      } else el.append(h('option', { value: o[0], text: o[1], selected: String(o[0]) === String(value) }));
    }
    el.addEventListener('change', () => onChange(el.value));
    return el;
  };

  /* ---------- toasts & dialogs ---------- */
  /* act: optional { label, fn } shown as a button; such toasts stay up longer */
  HS.toast = function (msg, kind, act) {
    const box = $('#toasts');
    const t = h('div', { class: 'toast' + (kind ? ' ' + kind : '') + (act ? ' act' : ''), role: 'status' }, h('span', { text: msg }));
    if (act) t.append(h('button', { class: 'toast-btn', text: act.label, onclick: () => { act.fn(); t.remove(); } }));
    box.append(t);
    const life = act ? 6000 : 2600;
    setTimeout(() => t.classList.add('out'), life);
    setTimeout(() => t.remove(), life + 400);
  };
  HS.dialog = function (title, body, opts) {
    const root = $('#modal');
    root.innerHTML = '';
    const close = () => { root.hidden = true; root.innerHTML = ''; document.removeEventListener('keydown', esc, true); if (opts && opts.onClose) opts.onClose(); };
    const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    const card = h('div', { class: 'dlg' + (opts && opts.wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'dlg-h' }, h('h2', { text: title }), h('button', { class: 'ib', 'aria-label': 'Close', html: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>', onclick: close })),
      body);
    root.append(card);
    root.hidden = false;
    root.onclick = (e) => { if (e.target === root) close(); };
    document.addEventListener('keydown', esc, true);
    const f = card.querySelector('button.primary, input, select');
    if (f) setTimeout(() => f.focus(), 30);
    return close;
  };

  HS.icon = {
    play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z" class="fill"/></svg>',
    pause: '<svg viewBox="0 0 24 24"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" class="fill"/></svg>',
    stop: '<svg viewBox="0 0 24 24"><rect x="6.5" y="6.5" width="11" height="11" rx="1" class="fill"/></svg>',
    rec: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="5.5" class="fill"/></svg>',
    home: '<svg viewBox="0 0 24 24"><path d="M7 6v12M18 6l-8 6 8 6z" class="fill"/></svg>',
    loop: '<svg viewBox="0 0 24 24"><path d="M5 11V9a3 3 0 013-3h10l-3-3M19 13v2a3 3 0 01-3 3H6l3 3"/></svg>',
    metro: '<svg viewBox="0 0 24 24"><path d="M9 3h6l4 18H5zM12 16l5-9"/></svg>',
    undo: '<svg viewBox="0 0 24 24"><path d="M9 14L4 9l5-5M4 9h11a5 5 0 010 10h-4"/></svg>',
    redo: '<svg viewBox="0 0 24 24"><path d="M15 14l5-5-5-5M20 9H9a5 5 0 000 10h4"/></svg>',
    menu: '<svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
    help: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 114 2c-1 .6-1.5 1.2-1.5 2.5M12 17v.5"/></svg>',
    left: '<svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>',
    right: '<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>',
    up: '<svg viewBox="0 0 24 24"><path d="M6 15l6-6 6 6"/></svg>',
    down: '<svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>',
    audition: '<svg viewBox="0 0 24 24"><path d="M5 9v6h4l5 4V5L9 9zM17 9a4 4 0 010 6"/></svg>'
  };
})();
