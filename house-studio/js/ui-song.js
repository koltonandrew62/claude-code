/* Warehouse — song arranger: pattern lanes, sections, loop range and filter automation */
(function () {
  'use strict';
  const HS = window.HS, h = HS.h, $ = HS.$;
  const UI = (HS.ui = HS.ui || {});
  const A = () => HS.app;
  const BW = 30;

  const fmtTime = (s) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
  function resize(arr, len) {
    for (const t of HS.TRACKS) { const a = arr.tracks[t]; arr.tracks[t] = Array.from({ length: len }, (_, i) => (a[i] == null ? -1 : a[i])); }
    arr.filt = Array.from({ length: len }, (_, i) => (arr.filt[i] == null ? null : arr.filt[i]));
    arr.sections = arr.sections.filter((s) => s.start < len).map((s) => Object.assign(s, { bars: Math.min(s.bars, len - s.start) }));
    arr.loop = [Math.min(arr.loop[0], len - 1), Math.min(Math.max(arr.loop[1], arr.loop[0] + 1), len)];
    arr.start = Math.min(arr.start, len - 1);
    arr.len = len;
  }

  UI.renderSong = function () {
    const app = A(), P = app.proj, arr = P.arr, el = $('#vSong');
    el.innerHTML = '';
    const secs = (arr.len * 16 * 15) / P.bpm;
    const ed = (fn) => app.edit(fn, 'song');
    const lenIn = h('input', { type: 'number', min: 4, max: 256, step: 4, value: arr.len, id: 'songLen', 'aria-label': 'Song length in bars' });
    lenIn.addEventListener('change', () => { const v = Math.max(4, Math.min(256, Math.round(+lenIn.value / 4) * 4 || 4)); ed(() => resize(arr, v)); });
    const bar = h('div', { class: 'ed-bar song-bar' },
      h('div', { class: 'ed-title' }, h('b', { text: 'Arrangement' }), h('span', { class: 'pill', text: arr.len + ' bars · ' + fmtTime(secs) })),
      h('label', { class: 'tb-f' }, h('span', { text: 'Length' }), lenIn, h('span', { class: 'unit', text: 'bars' })),
      h('button', { class: 'tb tog' + (P.loopOn ? ' on' : ''), 'aria-pressed': P.loopOn ? 'true' : 'false', 'data-hint': 'Loop the range marked on the ruler (drag across the ruler to set it)', onclick: () => ed(() => (P.loopOn = !P.loopOn)) },
        'Loop bars ' + (arr.loop[0] + 1) + '–' + arr.loop[1]),
      h('div', { class: 'tb-sp' }),
      h('button', { class: 'tb', 'data-hint': 'Mark the loop range as a named section (double-click a section to rename it, right-click to delete it)', onclick: () => ed(() => addSection(arr, arr.loop[0], arr.loop[1] - arr.loop[0])) }, 'Add section'),
      h('button', { class: 'tb', 'data-hint': 'Remove every clip and automation point', onclick: () => ed(() => { for (const t of HS.TRACKS) arr.tracks[t].fill(-1); arr.filt.fill(null); arr.sections = []; }) }, 'Clear song'));
    el.append(bar);

    const heads = h('div', { class: 'sg-heads' });
    const body = h('div', { class: 'sg-body', style: `--bw:${BW}px;--bars:${arr.len}` });
    const scroller = h('div', { class: 'sg-scroll' }, body);
    heads.append(h('div', { class: 'sg-h sec', text: 'Sections' }), h('div', { class: 'sg-h ruler', text: 'Bar' }));
    const secRow = h('div', { class: 'sg-row sec' });
    for (const s of arr.sections) {
      const btn = h('button', { class: 'sg-sec' + (P.loopOn && arr.loop[0] === s.start && arr.loop[1] === s.start + s.bars ? ' sel' : ''), style: `left:${s.start * BW}px;width:${s.bars * BW - 2}px`, 'data-hint': 'Click to loop ' + s.name + ' · double-click to rename · right-click to delete', text: s.name,
        onclick: () => { ed(() => { arr.loop = [s.start, s.start + s.bars]; arr.start = s.start; P.loopOn = true; }); if (app.playing() && P.mode === 'song') app.play(); } });
      btn.addEventListener('dblclick', (e) => { e.stopPropagation(); renameSection(btn, s); });
      btn.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); ed(() => (arr.sections = arr.sections.filter((x) => x !== s))); HS.toast('Removed section ' + s.name + ' (Undo brings it back)'); });
      secRow.append(btn);
    }
    secRow.setAttribute('data-hint', 'Double-click an empty spot to add an 8-bar section there');
    secRow.addEventListener('dblclick', (e) => {
      if (e.target !== secRow) return;
      const b0 = Math.max(0, Math.min(arr.len - 1, Math.floor((e.clientX - secRow.getBoundingClientRect().left) / BW)));
      const next = arr.sections.filter((x) => x.start > b0).reduce((m, x) => Math.min(m, x.start), arr.len);
      ed(() => addSection(arr, b0, Math.max(1, Math.min(8, next - b0))));
    });
    const ruler = h('div', { class: 'sg-row ruler', 'data-hint': 'Click to set the start position, drag to set the loop range' });
    for (let b = 0; b < arr.len; b++) ruler.append(h('span', { class: b % 4 === 0 ? 'mk' : '', text: b % 4 === 0 ? String(b + 1) : '' }));
    ruler.append(h('div', { class: 'sg-loop' + (P.loopOn ? ' on' : ''), style: `left:${arr.loop[0] * BW}px;width:${(arr.loop[1] - arr.loop[0]) * BW}px` }));
    ruler.append(h('div', { class: 'sg-start', style: `left:${arr.start * BW}px` }));
    body.append(secRow, ruler);
    const lanes = [];
    for (const tr of HS.TRACKS) {
      const brushes = h('div', { class: 'brush' });
      for (let i = 0; i < 8; i++) {
        brushes.append(h('button', { class: (arr.brush[tr] === i ? 'on' : '') + (HS.patHas(P, tr, i) ? ' has' : ''), 'aria-label': 'Paint pattern ' + HS.SLOTS[i], text: HS.SLOTS[i],
          onclick: () => { arr.brush[tr] = i; UI.renderSong(); } }));
      }
      heads.append(h('div', { class: 'sg-h lane', style: '--c:' + HS.COLORS[tr] }, h('b', { text: HS.TRACK_NAMES[tr] }), brushes));
      const lane = h('div', { class: 'sg-row lane', 'data-tr': tr, style: '--c:' + HS.COLORS[tr], 'data-hint': 'Click or drag to paint the chosen pattern; click a matching clip or right-click to erase' });
      const a = arr.tracks[tr];
      for (let b = 0; b < arr.len; b++) {
        const s = a[b], st = s >= 0 && a[b - 1] !== s, en = s >= 0 && a[b + 1] !== s;
        lane.append(h('div', { class: 'cl' + (s >= 0 ? ' f' : '') + (st ? ' st' : '') + (en ? ' en' : '') + (b % 4 === 0 ? ' b4' : ''), 'data-b': b }));
      }
      body.append(lane);
      lanes.push([lane, tr]);
    }
    /* FX lane: risers, impacts, downlifters */
    if (!arr.fx || arr.fx.length !== arr.len) arr.fx = Array.from({ length: arr.len }, (_, i) => (arr.fx && arr.fx[i]) || '');
    heads.append(h('div', { class: 'sg-h fxl', style: '--c:' + (HS.COLORS.fx || '#62e6c4') }, h('b', { text: 'FX' }), h('small', { text: 'Riser · Impact · Down' })));
    const fxl = h('div', { class: 'sg-row fxl', style: '--c:' + (HS.COLORS.fx || '#62e6c4'), 'data-hint': 'Click a bar to cycle riser → impact → downlifter → none; right-click clears' });
    const FXN = { R: 'Riser into the next bar', I: 'Impact on the downbeat', D: 'Downlifter' };
    for (let b = 0; b < arr.len; b++) {
      fxl.append(h('div', { class: 'cl' + (b % 4 === 0 ? ' b4' : ''), 'data-b': b }));
      const c = arr.fx[b];
      if (c) fxl.append(h('div', { class: 'fxm ' + c, style: `left:${b * BW}px`, 'data-l': c, title: FXN[c] + ' · bar ' + (b + 1) }));
    }
    const fxAt = (e) => Math.max(0, Math.min(arr.len - 1, Math.floor((e.clientX - fxl.getBoundingClientRect().left) / BW)));
    fxl.addEventListener('click', (e) => { const b = fxAt(e), nx = { '': 'R', R: 'I', I: 'D', D: '' }; app.edit(() => (arr.fx[b] = nx[arr.fx[b] || '']), 'song'); });
    fxl.addEventListener('contextmenu', (e) => { e.preventDefault(); const b = fxAt(e); if (arr.fx[b]) app.edit(() => (arr.fx[b] = ''), 'song'); });
    body.append(fxl);
    heads.append(h('div', { class: 'sg-h auto' }, h('b', { text: 'DJ filter' }), h('small', { text: 'HP ↑ · LP ↓' })));
    const auto = h('div', { class: 'sg-row auto', 'data-hint': 'Drag to draw master filter automation (up sweeps a high-pass, down a low-pass); right-click to erase' });
    const W = arr.len * BW, AH = 64;
    let pts = '', path = '';
    for (let b = 0; b < arr.len; b++) {
      const v = arr.filt[b];
      if (v == null) { if (pts) { path += `<polyline points="${pts}"/>`; pts = ''; } continue; }
      const nx = arr.filt[b + 1];
      pts += `${b * BW},${((1 - v) * AH).toFixed(1)} ${(b + 1) * BW},${((1 - (nx == null ? v : nx)) * AH).toFixed(1)} `;
    }
    if (pts) path += `<polyline points="${pts}"/>`;
    auto.innerHTML = `<svg width="${W}" height="${AH}" viewBox="0 0 ${W} ${AH}" aria-hidden="true"><line x1="0" x2="${W}" y1="${AH / 2}" y2="${AH / 2}" class="mid"/>${path}</svg>`;
    body.append(auto);
    body.append(h('div', { class: 'sg-ph', id: 'songPh' }));
    const sg = h('div', { class: 'sg' }, heads, scroller);
    if (!HS.TRACKS.some((t) => arr.tracks[t].some((x) => x >= 0)) && !arr.sections.length) {
      sg.append(h('div', { class: 'sg-empty' },
        h('b', { text: 'Your arrangement is empty' }),
        h('p', { text: 'Build patterns in the Pattern view first. Then pick a pattern letter on a track header and click or drag across the bars to paint clips.' }),
        h('p', { html: 'Drag the ruler to set a loop, use <kbd>Add section</kbd> to name parts of the song, and switch the transport to <kbd>Song</kbd> to hear it.' })));
    }
    el.append(sg);
    UI.song = { scroller, body, ph: body.querySelector('#songPh'), last: -1 };
    bindSong(ruler, auto, body);
    for (const [lane, tr] of lanes) buildClips(lane, tr);
    const ph = arr.start * BW - 60;
    scroller.scrollLeft = Math.max(0, ph);
  };

  function bindSong(ruler, auto, body) {
    const app = A(), P = app.proj, arr = P.arr;
    const barAt = (e, el) => Math.max(0, Math.min(arr.len - 1, Math.floor((e.clientX - el.getBoundingClientRect().left) / BW)));
    ruler.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      ruler.setPointerCapture(e.pointerId);
      const b0 = barAt(e, ruler);
      let b1 = b0;
      const lp = ruler.querySelector('.sg-loop');
      const mv = (ev) => { b1 = barAt(ev, ruler); if (b1 !== b0) { const a = Math.min(b0, b1), b = Math.max(b0, b1) + 1; lp.style.left = a * BW + 'px'; lp.style.width = (b - a) * BW + 'px'; lp.classList.add('on'); } };
      const up = () => {
        ruler.removeEventListener('pointermove', mv);
        ruler.removeEventListener('pointerup', up);
        if (b1 !== b0) app.edit(() => { arr.loop = [Math.min(b0, b1), Math.max(b0, b1) + 1]; P.loopOn = true; }, 'song');
        else { app.edit(() => (arr.start = b0), 'song'); if (app.playing() && P.mode === 'song') app.play(); }
      };
      ruler.addEventListener('pointermove', mv);
      ruler.addEventListener('pointerup', up);
    });
    body.addEventListener('contextmenu', (e) => { if (e.target.closest('.lane, .auto')) e.preventDefault(); });
    body.addEventListener('pointerdown', (e) => {
      const lane = e.target.closest('.sg-row.lane');
      if (!lane) return;
      e.preventDefault();
      const tr = lane.dataset.tr, a = arr.tracks[tr], brush = arr.brush[tr];
      const b0 = barAt(e, lane);
      const erase = e.button === 2 || a[b0] === brush;
      app.begin();
      lane.setPointerCapture(e.pointerId);
      const paint = (b) => {
        a[b] = erase ? -1 : brush;
        const cells = lane.children;
        for (let k = Math.max(0, b - 1); k <= Math.min(arr.len - 1, b + 1); k++) {
          const s = a[k], st = s >= 0 && a[k - 1] !== s, en = s >= 0 && a[k + 1] !== s;
          cells[k].className = 'cl' + (s >= 0 ? ' f' : '') + (st ? ' st' : '') + (en ? ' en' : '') + (k % 4 === 0 ? ' b4' : '');
        }
        buildClips(lane, tr);
      };
      paint(b0);
      let last = b0;
      const mv = (ev) => {
        const b = barAt(ev, lane);
        if (b === last) return;
        const d = b > last ? 1 : -1;
        for (let k = last + d; d > 0 ? k <= b : k >= b; k += d) paint(k);
        last = b;
      };
      const up = () => { lane.removeEventListener('pointermove', mv); lane.removeEventListener('pointerup', up); app.end(); UI.renderSong(); };
      lane.addEventListener('pointermove', mv);
      lane.addEventListener('pointerup', up);
    });
    auto.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      auto.setPointerCapture(e.pointerId);
      app.begin();
      const erase = e.button === 2 || e.altKey;
      const set = (ev) => {
        const r = auto.getBoundingClientRect(), b = barAt(ev, auto);
        arr.filt[b] = erase ? null : Math.round(Math.max(0, Math.min(1, 1 - (ev.clientY - r.top) / r.height)) * 100) / 100;
      };
      set(e);
      const mv = (ev) => { set(ev); redrawAuto(auto); };
      const up = () => { auto.removeEventListener('pointermove', mv); auto.removeEventListener('pointerup', up); app.end(); UI.renderSong(); };
      auto.addEventListener('pointermove', mv);
      auto.addEventListener('pointerup', up);
      redrawAuto(auto);
    });
  }
  /* sections: add over a range (trimming anything it overlaps) and rename in place */
  const SEC_NAMES = ['Intro', 'Groove', 'Build', 'Drop', 'Break', 'Build 2', 'Drop 2', 'Outro'];
  function addSection(arr, start, bars) {
    start = Math.max(0, Math.min(arr.len - 1, start));
    bars = Math.max(1, Math.min(arr.len - start, bars || 8));
    const end = start + bars, out = [];
    for (const x of arr.sections) {
      const x1 = x.start + x.bars;
      if (x1 <= start || x.start >= end) { out.push(x); continue; }
      if (x.start < start) out.push(Object.assign({}, x, { bars: start - x.start }));
      if (x1 > end) out.push(Object.assign({}, x, { start: end, bars: x1 - end }));
    }
    const used = new Set(out.map((x) => x.name));
    const name = SEC_NAMES.find((n) => !used.has(n)) || 'Section ' + (out.length + 1);
    out.push({ name, start, bars });
    arr.sections = out.sort((p, q) => p.start - q.start);
  }
  function renameSection(btn, sec) {
    const app = A();
    const inp = h('input', { class: 'sg-sec-in', value: sec.name, maxlength: 24, spellcheck: 'false', 'aria-label': 'Section name' });
    btn.textContent = '';
    btn.append(inp);
    inp.focus(); inp.select();
    let done = false;
    const commit = (keep) => {
      if (done) return;
      done = true;
      const v = inp.value.trim();
      if (keep && v && v !== sec.name) app.edit(() => (sec.name = v), 'song');
      else UI.renderSong();
    };
    inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') commit(true); else if (e.key === 'Escape') commit(false); });
    inp.addEventListener('blur', () => commit(true));
    inp.addEventListener('click', (e) => e.stopPropagation());
    inp.addEventListener('pointerdown', (e) => e.stopPropagation());
  }

  /* clip overlays: one block per run of the same pattern, with a miniature of its content */
  function buildClips(lane, tr) {
    const P = A().proj, a = P.arr.tracks[tr];
    lane.querySelectorAll('.clip').forEach((c) => c.remove());
    for (let b = 0; b < a.length; b++) {
      const s = a[b];
      if (s < 0 || a[b - 1] === s) continue;
      let e = b;
      while (e + 1 < a.length && a[e + 1] === s) e++;
      const cv = h('canvas', { class: 'cl-prev', 'aria-hidden': 'true' });
      const clip = h('div', { class: 'clip', style: `left:${b * BW}px;width:${(e - b + 1) * BW}px` },
        h('span', { class: 'clip-n', text: HS.SLOTS[s] }), cv);
      lane.append(clip);
      drawClip(cv, P, tr, s, (e - b + 1) * 16);
    }
  }
  function drawClip(cv, P, tr, slot, steps) {
    const w = cv.clientWidth, hh = cv.clientHeight;
    if (!w || !hh) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = Math.round(w * dpr); cv.height = Math.round(hh * dpr);
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = getComputedStyle(cv).color || '#ccc';
    const pat = HS.getPat(P, tr, slot);
    if (!pat) return;
    const len = pat.len || 16, sw = w / steps;
    if (tr === 'drums') {
      const ids = HS.DRUMS, rh = hh / ids.length;
      ids.forEach((id, r) => {
        const v = pat.d[id] && pat.d[id].v;
        if (!v) return;
        for (let st = 0; st < steps; st++) {
          const vel = v[st % len];
          if (!(vel > 0)) continue;
          g.globalAlpha = 0.35 + 0.65 * Math.min(1, vel / 127);
          g.fillRect(st * sw, r * rh + 0.5, Math.max(1, sw - 0.6), Math.max(1, rh - 1));
        }
      });
    } else {
      const ns = pat.n || [];
      if (!ns.length) return;
      let lo = 127, hi = 0;
      for (const n of ns) { lo = Math.min(lo, n.p); hi = Math.max(hi, n.p); }
      const span = Math.max(12, hi - lo + 1), nh = Math.max(1.5, Math.min(3, hh / span));
      for (let off = 0; off < steps; off += len) {
        for (const n of ns) {
          if (n.s + off >= steps) continue;
          g.globalAlpha = 0.45 + 0.55 * Math.min(1, (n.v || 100) / 127);
          const y = (hh - nh) * (1 - (n.p - lo + (span - (hi - lo + 1)) / 2) / (span - 1 || 1));
          g.fillRect((n.s + off) * sw, Math.max(0, Math.min(hh - nh, y)), Math.max(1, Math.min(n.l, steps - n.s - off) * sw - 0.6), nh);
        }
      }
    }
    g.globalAlpha = 1;
  }
  function redrawAuto(auto) {
    const arr = A().proj.arr, AH = 64, svg = auto.querySelector('svg');
    let pts = '', path = '';
    for (let b = 0; b < arr.len; b++) {
      const v = arr.filt[b];
      if (v == null) { if (pts) { path += `<polyline points="${pts}"/>`; pts = ''; } continue; }
      const nx = arr.filt[b + 1];
      pts += `${b * BW},${((1 - v) * AH).toFixed(1)} ${(b + 1) * BW},${((1 - (nx == null ? v : nx)) * AH).toFixed(1)} `;
    }
    if (pts) path += `<polyline points="${pts}"/>`;
    svg.innerHTML = `<line x1="0" x2="${arr.len * BW}" y1="${AH / 2}" y2="${AH / 2}" class="mid"/>${path}`;
  }

  UI.songPlayhead = function (g) {
    const s = UI.song;
    if (!s || !s.ph) return;
    if (g == null) { s.ph.style.display = 'none'; s.last = -1; return; }
    const x = (g / 16) * BW;
    s.ph.style.display = 'block';
    s.ph.style.transform = `translateX(${x}px)`;
    const bar = g >> 4;
    if (bar !== s.last) {
      s.last = bar;
      const sc = s.scroller, vx = x - sc.scrollLeft;
      if (vx > sc.clientWidth - 60 || vx < 0) sc.scrollLeft = Math.max(0, x - 80);
    }
  };
})();
