/* Warehouse — pattern view: track rack, drum step sequencer, piano roll */
(function () {
  'use strict';
  const HS = window.HS, h = HS.h, $ = HS.$;
  const UI = (HS.ui = HS.ui || {});
  const A = () => HS.app;
  const SL = HS.SLOTS;

  /* ---------- track rack ---------- */
  UI.renderRack = function () {
    const app = A(), P = app.proj, st = app.st, el = $('#rack');
    el.innerHTML = '';
    for (const tr of HS.TRACKS) {
      const isD = tr === 'drums', chans = isD ? HS.DRUMS : [tr];
      const muted = chans.every((c) => P.mixer[c].mute), solo = chans.some((c) => P.mixer[c].solo);
      const sub = isD ? (HS.KITS[P.kitName] ? HS.KITS[P.kitName].name : 'Custom kit') : P.synths[tr].preset;
      const slots = h('div', { class: 'slots' });
      for (let i = 0; i < 8; i++) {
        slots.append(h('button', {
          class: 'slot' + (P.sel.slot[tr] === i ? ' on' : '') + (HS.patHas(P, tr, i) ? ' has' : ''), 'data-slot': i,
          'aria-label': HS.TRACK_NAMES[tr] + ' pattern ' + SL[i], 'data-hint': 'Pattern ' + SL[i] + ': click to play and edit it (in Song view it is placed by the arranger)', text: SL[i]
        }));
      }
      el.append(h('div', { class: 'trk' + (st.track === tr ? ' sel' : ''), style: '--c:' + HS.COLORS[tr], 'data-tr': tr },
        h('div', { class: 'trk-h' },
          h('span', { class: 'led', id: 'led-' + tr }),
          h('button', { class: 'trk-n', 'data-act': 'select', 'data-hint': 'Edit this track' }, h('b', { text: HS.TRACK_NAMES[tr] }), h('small', { text: sub })),
          h('button', { class: 'ms' + (muted ? ' on' : ''), 'data-act': 'mute', 'aria-pressed': muted ? 'true' : 'false', 'aria-label': 'Mute ' + HS.TRACK_NAMES[tr], text: 'M' }),
          h('button', { class: 'ms s' + (solo ? ' on' : ''), 'data-act': 'solo', 'aria-pressed': solo ? 'true' : 'false', 'aria-label': 'Solo ' + HS.TRACK_NAMES[tr], text: 'S' })),
        slots));
    }
  };
  UI.bindRack = function () {
    $('#rack').addEventListener('click', (e) => {
      const card = e.target.closest('.trk');
      if (!card) return;
      const app = A(), tr = card.dataset.tr, P = app.proj;
      const slotB = e.target.closest('.slot'), act = e.target.closest('[data-act]');
      if (slotB) {
        const i = +slotB.dataset.slot;
        app.edit(() => (P.sel.slot[tr] = i), 'pattern');
        app.selectTrack(tr);
        return;
      }
      if (act && (act.dataset.act === 'mute' || act.dataset.act === 'solo')) {
        const k = act.dataset.act, chans = tr === 'drums' ? HS.DRUMS : [tr];
        const on = k === 'mute' ? !chans.every((c) => P.mixer[c].mute) : !chans.some((c) => P.mixer[c].solo);
        app.edit(() => chans.forEach((c) => (P.mixer[c][k] = on)), 'mix');
        return;
      }
      app.selectTrack(tr);
    });
  };

  /* ---------- editor shell ---------- */
  UI.renderEditor = function () {
    const app = A(), st = app.st, bar = $('#edbar'), body = $('#edbody');
    if (UI.prRO) { UI.prRO.disconnect(); UI.prRO = null; }
    UI.pr = null; UI.dg = null;
    bar.innerHTML = '';
    body.innerHTML = '';
    body.style.setProperty('--c', HS.COLORS[st.track]);
    bar.style.setProperty('--c', HS.COLORS[st.track]);
    if (st.track === 'drums') renderDrums(bar, body);
    else renderPiano(bar, body);
    UI.updEmpty();
  };
  /* calm hint while the current pattern is still empty */
  UI.updEmpty = function () {
    const app = A(), st = app.st, body = $('#edbody');
    if (!body) return;
    const tr = st.track, slot = app.proj.sel.slot[tr] || 0, has = HS.patHas(app.proj, tr, slot);
    const cur = body.querySelector('.ed-empty');
    if (cur) cur.remove();
    if (has) return;
    const msg = tr === 'drums'
      ? ['Pattern ' + SL[slot] + ' is empty.', 'Click steps to place hits, drag up or down on a hit for velocity, right-click to erase. Play the A–; keys to audition voices, or load a beat from Browser → Beats.']
      : tr === 'vox' && !app.proj.synths.vox.sample
        ? ['No vocal loaded yet.', 'Pick a voice in Browser → Vocals or in the Vocal sampler panel, then click in the grid to draw notes.']
        : ['Pattern ' + SL[slot] + ' is empty.', 'Click in the grid to draw notes, drag a note’s end to change its length, right-click to delete. Or play the QWERTY keys with Record armed.'];
    body.prepend(h('div', { class: 'ed-empty', role: 'note' }, h('b', { text: msg[0] }), h('span', { text: msg[1] })));
  };
  const tbtn = (label, hint, fn, cls) => h('button', { class: 'tb' + (cls ? ' ' + cls : ''), 'data-hint': hint, onclick: fn }, label);
  const lenSeg = (len, fn) => HS.seg([[16, '1 bar'], [32, '2 bars'], [64, '4 bars']], len, fn, 'len');
  const patTitle = (tr, slot) => h('div', { class: 'ed-title' }, h('b', { text: HS.TRACK_NAMES[tr] }), h('span', { class: 'pill', text: 'Pattern ' + SL[slot] }));

  /* ---------- drum step sequencer ---------- */
  function setDrumLen(pat, len) {
    const old = pat.len;
    if (len > old) {
      for (const id of HS.DRUMS) {
        const L = pat.d[id];
        const empty = L.v.slice(old, len).every((v) => !v);
        if (empty) for (let i = old; i < len; i++) { L.v[i] = L.v[i % old]; L.p[i] = L.p[i % old]; L.r[i] = L.r[i % old]; }
      }
    }
    pat.len = len;
  }
  function renderDrums(bar, body) {
    const app = A(), P = app.proj, st = app.st, slot = P.sel.slot.drums, pat = P.drums.pats[slot], len = pat.len;
    const ed = (fn) => app.edit(fn, 'pattern');
    bar.append(
      patTitle('drums', slot),
      lenSeg(len, (v) => ed(() => setDrumLen(pat, v))),
      HS.seg([['step', 'Steps', 'Click to add or remove hits, Shift-click for an accent'], ['vel', 'Velocity', 'Drag inside a step to set how hard it hits'], ['prob', 'Chance', 'Drag inside a step to set how often it plays'], ['rat', 'Ratchet', 'Click a step to repeat it 1 to 4 times']], st.dmode, (v) => { st.dmode = v; app.saveUi(); UI.renderEditor(); }),
      h('div', { class: 'tb-sp' }),
      tbtn('Beats', 'Browse ' + (HS.GROOVES ? HS.GROOVES.length : '') + ' house beats and fills to start from', () => HS.browser && HS.browser.show('beat')),
      tbtn('Copy', 'Copy this drum pattern', () => { app.clip = { kind: 'drum', data: HS.clone(pat) }; HS.toast('Pattern ' + SL[slot] + ' copied'); }),
      tbtn('Paste', 'Paste the copied drum pattern here', () => { if (!app.clip || app.clip.kind !== 'drum') return HS.toast('Copy a drum pattern first'); ed(() => (P.drums.pats[slot] = HS.clone(app.clip.data))); }),
      tbtn(h('span', { html: HS.icon.left }), 'Shift all steps one step earlier', () => ed(() => rotate(pat, -1)), 'ic'),
      tbtn(h('span', { html: HS.icon.right }), 'Shift all steps one step later', () => ed(() => rotate(pat, 1)), 'ic'),
      tbtn('Humanize', 'Vary hi-hat, shaker and percussion velocities slightly', () => ed(() => humanize(pat))),
      tbtn('Clear', 'Clear every step in this pattern', () => ed(() => (P.drums.pats[slot] = HS.emptyDrum(len))))
    );
    const grid = h('div', { class: 'dg', style: '--n:' + len });
    const ruler = h('div', { class: 'dg-steps dg-ruler' });
    for (let i = 0; i < len; i++) ruler.append(h('span', { class: (i % 4 === 0 ? 'beat' : '') + (i % 16 === 0 ? ' barst' : ''), text: i % 4 === 0 ? String((i >> 2) + 1) : '·' }));
    grid.append(h('div', { class: 'dg-row dg-headrow' }, h('div', { class: 'dg-name dg-corner', text: '' }), ruler));
    const cells = {};
    for (const id of HS.DRUMS) {
      const m = P.mixer[id];
      const steps = h('div', { class: 'dg-steps', 'data-v': id });
      cells[id] = [];
      for (let i = 0; i < len; i++) {
        const c = h('div', { class: 'c' + ((i >> 2) % 2 ? ' alt' : '') + (i % 16 === 0 && i ? ' barst' : ''), 'data-i': i }, h('i'), h('em'));
        cells[id].push(c);
        steps.append(c);
      }
      grid.append(h('div', { class: 'dg-row' + (st.voice === id ? ' sel' : ''), 'data-v': id },
        h('div', { class: 'dg-name' },
          h('button', { class: 'dg-aud', 'data-hint': 'Play this sound and show its controls', text: HS.DRUM_SHORT[id] }),
          h('button', { class: 'ms' + (m.mute ? ' on' : ''), 'data-ms': 'mute', 'aria-label': 'Mute ' + HS.DRUM_NAMES[id], text: 'M' }),
          h('button', { class: 'ms s' + (m.solo ? ' on' : ''), 'data-ms': 'solo', 'aria-label': 'Solo ' + HS.DRUM_NAMES[id], text: 'S' })),
        steps));
    }
    body.append(h('div', { class: 'dg-wrap' }, grid));
    UI.dg = { cells, len, pat, last: -1 };
    for (const id of HS.DRUMS) for (let i = 0; i < len; i++) paintCell(id, i);
    bindDrumGrid(grid);
  }
  function paintCell(id, i) {
    const dg = UI.dg, L = dg.pat.d[id], c = dg.cells[id][i], v = L.v[i], mode = A().st.dmode;
    c.classList.toggle('on', v > 0);
    c.style.setProperty('--v', (v / 127).toFixed(3));
    c.style.setProperty('--p', (L.p[i] / 100).toFixed(3));
    let tag = '';
    if (v) {
      if (mode === 'prob') tag = L.p[i] + '%';
      else if (mode === 'rat') tag = L.r[i] + '×';
      else if (mode === 'vel') tag = String(v);
      else if (L.r[i] > 1) tag = L.r[i] + '×';
      else if (L.p[i] < 100) tag = L.p[i] + '%';
    }
    c.lastChild.textContent = tag;
    c.classList.toggle('acc', v >= 118);
    c.classList.toggle('chance', v > 0 && L.p[i] < 100);
  }
  function rotate(pat, d) {
    const n = pat.len;
    for (const id of HS.DRUMS) for (const k of ['v', 'p', 'r']) {
      const a = pat.d[id][k], seg = a.slice(0, n);
      for (let i = 0; i < n; i++) a[(i + d + n) % n] = seg[i];
    }
  }
  function humanize(pat) {
    for (const id of ['chh', 'ohh', 'ride', 'shk', 'perc', 'rim', 'tom']) {
      const a = pat.d[id].v;
      for (let i = 0; i < pat.len; i++) if (a[i]) a[i] = Math.max(20, Math.min(127, a[i] + Math.round((Math.random() - 0.5) * 26)));
    }
  }
  function bindDrumGrid(grid) {
    const app = A();
    grid.addEventListener('contextmenu', (e) => e.preventDefault());
    grid.addEventListener('click', (e) => {
      const row = e.target.closest('.dg-row');
      if (!row || !row.dataset.v) return;
      const id = row.dataset.v, P = app.proj;
      if (e.target.closest('.dg-aud')) { app.st.voice = id; app.saveUi(); app.audition(id); UI.renderEditor(); UI.renderDevice(); return; }
      const ms = e.target.closest('[data-ms]');
      if (ms) { const k = ms.dataset.ms; app.edit(() => (P.mixer[id][k] = !P.mixer[id][k]), 'mix'); }
    });
    grid.addEventListener('pointerdown', (e) => {
      const c = e.target.closest('.c');
      if (!c) return;
      e.preventDefault();
      const id = c.parentNode.dataset.v, mode = app.st.dmode, dg = UI.dg, L = () => dg.pat.d[id];
      app.begin();
      let paint = null;
      const apply = (cell, ev) => {
        const i = +cell.dataset.i, l = L(), r = cell.getBoundingClientRect();
        const yv = 1 - (ev.clientY - r.top) / r.height;
        if (ev.button === 2 || ev.buttons === 2) { l.v[i] = 0; }
        else if (mode === 'step') {
          if (paint == null) paint = l.v[i] > 0 ? 0 : ev.shiftKey ? 124 : 100;
          if ((l.v[i] > 0) !== (paint > 0) || (paint && l.v[i] !== paint && ev.shiftKey)) {
            l.v[i] = paint;
            if (!paint) { l.p[i] = 100; l.r[i] = 1; }
            else if (!app.playing()) app.audition(id, paint);
          }
        } else if (mode === 'vel') l.v[i] = Math.max(1, Math.min(127, Math.round(yv * 127)));
        else if (mode === 'prob') { if (l.v[i]) l.p[i] = Math.max(5, Math.min(100, Math.round(yv * 20) * 5)); }
        else if (mode === 'rat') { if (l.v[i] && paint == null) { paint = 1; l.r[i] = (l.r[i] % 4) + 1; } }
        paintCell(id, i);
      };
      apply(c, e);
      grid.setPointerCapture(e.pointerId);
      let lastCell = c;
      const mv = (ev) => {
        const t = document.elementFromPoint(ev.clientX, ev.clientY);
        const cell = t && t.closest && t.closest('.c');
        if (!cell || cell.parentNode.dataset.v !== id) return;
        if (cell === lastCell && mode === 'step') return;
        if (mode === 'rat' && cell === lastCell) return;
        if (mode === 'rat') paint = null;
        lastCell = cell;
        apply(cell, ev);
      };
      const up = () => {
        grid.removeEventListener('pointermove', mv);
        grid.removeEventListener('pointerup', up);
        grid.removeEventListener('pointercancel', up);
        app.end();
        UI.renderRack();
        UI.updEmpty();
      };
      grid.addEventListener('pointermove', mv);
      grid.addEventListener('pointerup', up);
      grid.addEventListener('pointercancel', up);
    });
  }
  UI.drumPlayhead = function (ps) {
    const dg = UI.dg;
    if (!dg || ps === dg.last) return;
    if (dg.last >= 0 && dg.last < dg.len) for (const id of HS.DRUMS) dg.cells[id][dg.last].classList.remove('ph');
    if (ps >= 0 && ps < dg.len) for (const id of HS.DRUMS) dg.cells[id][ps].classList.add('ph');
    dg.last = ps;
  };
  UI.paintCell = paintCell;

  /* ---------- piano roll ---------- */
  const LO = 24, HI = 96, RH = 13, KW = 54;
  const DRAW_LENS = [[1, '1/16'], [2, '1/8'], [3, '3/16'], [4, '1/4'], [8, '1/2'], [16, '1 bar']];
  function notePat() { const app = A(), tr = app.st.track; return app.proj.synths[tr].pats[app.proj.sel.slot[tr]]; }
  function setNoteLen(pat, len) {
    const old = pat.len;
    if (len > old && !pat.n.some((n) => n.s >= old)) {
      const add = [];
      for (let off = old; off < len; off += old) for (const n of pat.n) if (n.s + off < len) add.push(Object.assign({}, n, { s: n.s + off }));
      pat.n.push(...add);
    }
    if (len < old) pat.n = pat.n.filter((n) => n.s < len);
    pat.len = len;
  }
  function renderPiano(bar, body) {
    const app = A(), P = app.proj, st = app.st, tr = st.track, slot = P.sel.slot[tr], pat = notePat();
    const ed = (fn) => app.edit(fn, 'pattern');
    const selOr = () => (app.sel.size ? Array.from(app.sel) : pat.n);
    const ghostOpts = [['auto', 'Ghost: auto'], ['none', 'Ghost: off']].concat(HS.SYNTHS.filter((s) => s !== tr).map((s) => [s, 'Ghost: ' + HS.SYNTH_NAMES[s]]));
    bar.append(
      patTitle(tr, slot),
      lenSeg(pat.len, (v) => ed(() => setNoteLen(pat, v))),
      h('label', { class: 'tb-f', 'data-hint': 'Length of new notes' }, h('span', { text: 'Draw' }), HS.select(DRAW_LENS, st.nlen, (v) => { st.nlen = +v; app.saveUi(); })),
      h('label', { class: 'tb-f', 'data-hint': 'Click once to place a whole chord built on the clicked note' }, h('span', { text: 'Chord' }),
        HS.select(HS.CHORD_TOOL.map((c, i) => [i, c[0]]), st.chord, (v) => { st.chord = +v; app.saveUi(); })),
      h('button', { class: 'tb tog' + (st.snap ? ' on' : ''), 'aria-pressed': st.snap ? 'true' : 'false', 'data-hint': 'Keep new notes in the project key and scale', onclick: () => { st.snap = !st.snap; app.saveUi(); UI.renderEditor(); } }, 'Scale lock'),
      HS.select(ghostOpts, st.ghost, (v) => { st.ghost = v; app.saveUi(); drawGrid(); }, { class: 'tb-sel', 'aria-label': 'Ghost notes', 'data-hint': 'Show another track faintly behind these notes' }),
      h('div', { class: 'tb-sp' }),
      tbtn(h('span', { html: HS.icon.down }), 'Transpose selected (or all) notes down; Shift for an octave', (e) => ed(() => selOr().forEach((n) => (n.p = Math.max(LO, n.p - (e.shiftKey ? 12 : 1))))), 'ic'),
      tbtn(h('span', { html: HS.icon.up }), 'Transpose selected (or all) notes up; Shift for an octave', (e) => ed(() => selOr().forEach((n) => (n.p = Math.min(HI, n.p + (e.shiftKey ? 12 : 1))))), 'ic'),
      tbtn('Legato', 'Stretch each note up to the next one', () => ed(() => legato(pat))),
      tbtn('Copy', 'Copy this pattern (Ctrl+C copies selected notes)', () => { app.clip = { kind: 'notes', data: HS.clone(pat.n), len: pat.len }; HS.toast('Pattern ' + SL[slot] + ' copied'); }),
      tbtn('Paste', 'Paste copied notes into this pattern', () => app.pasteNotes(true)),
      tbtn('Clear', 'Remove every note in this pattern', () => { app.sel.clear(); ed(() => (pat.n = [])); })
    );
    const wrap = h('div', { class: 'pr' });
    wrap.innerHTML = '<div class="pr-scroll"><div class="pr-inner"><canvas class="pr-keys"></canvas><canvas class="pr-grid"></canvas><div class="pr-ph"></div><div class="pr-mq" hidden></div></div></div><div class="pr-velrow"><div class="pr-vlabel">Velocity</div><canvas class="pr-vel"></canvas></div>';
    body.append(wrap);
    const pr = (UI.pr = {
      wrap, tr, scroll: wrap.querySelector('.pr-scroll'), inner: wrap.querySelector('.pr-inner'),
      keys: wrap.querySelector('.pr-keys'), grid: wrap.querySelector('.pr-grid'), vel: wrap.querySelector('.pr-vel'),
      ph: wrap.querySelector('.pr-ph'), mq: wrap.querySelector('.pr-mq'), cw: 24, len: pat.len, lastPs: -2
    });
    layout(true);
    UI.prRO = new ResizeObserver(() => layout(false));
    UI.prRO.observe(pr.scroll);
    pr.scroll.addEventListener('scroll', drawVel);
    bindPiano(pr);
  }
  function legato(pat) {
    const by = pat.n.slice().sort((a, b) => a.s - b.s);
    for (const n of by) {
      const nx = by.find((m) => m.s > n.s);
      n.l = Math.max(1, (nx ? nx.s : pat.len) - n.s);
    }
  }
  function sizeCanvas(cv, w, hgt) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.style.width = w + 'px'; cv.style.height = hgt + 'px';
    cv.width = Math.round(w * dpr); cv.height = Math.round(hgt * dpr);
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    return g;
  }
  function layout(first) {
    const pr = UI.pr;
    if (!pr) return;
    const pat = notePat(), avail = pr.scroll.clientWidth - KW - 2;
    pr.len = pat.len;
    pr.cw = Math.max(16, Math.min(56, Math.floor(avail / pat.len)));
    const W = pat.len * pr.cw, H = (HI - LO + 1) * RH;
    pr.inner.style.width = KW + W + 'px';
    pr.inner.style.height = H + 'px';
    pr.gk = sizeCanvas(pr.keys, KW, H);
    pr.gg = sizeCanvas(pr.grid, W, H);
    pr.ph.style.height = H + 'px';
    const vw = Math.max(50, pr.scroll.clientWidth - KW);
    pr.gv = sizeCanvas(pr.vel, vw, 64);
    if (first) {
      const app = A(), ns = pat.n;
      const mid = ns.length ? ns.reduce((a, n) => a + n.p, 0) / ns.length : 12 * (app.st.oct[pr.tr] + 1) + 6;
      pr.scroll.scrollTop = Math.max(0, (HI - mid) * RH - pr.scroll.clientHeight / 2);
    }
    drawKeys(); drawGrid(); drawVel();
  }
  const css = () => {
    if (!UI._css) {
      const cs = getComputedStyle(document.documentElement), g = (k) => cs.getPropertyValue(k).trim();
      UI._css = { bg: g('--inset'), row: g('--pr-row'), rowOut: g('--pr-out'), root: g('--pr-root'), line: g('--line'), beat: g('--line2'), bar: g('--faint'), ink: g('--ink'), dim: g('--dim'), wk: g('--pr-wk'), bk: g('--pr-bk') };
    }
    return UI._css;
  };
  const isBlack = (m) => [1, 3, 6, 8, 10].includes(m % 12);
  function drawKeys() {
    const pr = UI.pr, g = pr.gk, C = css(), P = A().proj;
    g.clearRect(0, 0, KW, 9999);
    g.font = '600 10px "Inter Tight", system-ui, sans-serif';
    g.textBaseline = 'middle';
    for (let m = HI; m >= LO; m--) {
      const y = (HI - m) * RH, blk = isBlack(m);
      g.fillStyle = blk ? C.bk : C.wk;
      g.fillRect(0, y, blk ? KW - 16 : KW, RH - 1);
      if (blk) { g.fillStyle = C.wk; g.fillRect(KW - 16, y, 16, RH - 1); }
      if (HS.inScale(m, P.key, P.scale) && !blk) { g.fillStyle = 'rgba(0,0,0,.08)'; g.fillRect(KW - 4, y, 4, RH - 1); }
      if (m % 12 === 0) { g.fillStyle = '#16171a'; g.fillText(HS.noteName(m), 5, y + RH / 2 + 0.5); }
    }
  }
  function drawGrid() {
    const pr = UI.pr;
    if (!pr) return;
    const app = A(), P = app.proj, g = pr.gg, C = css(), cw = pr.cw, len = pr.len, W = len * cw;
    const pat = notePat(), col = HS.COLORS[pr.tr];
    for (let m = HI; m >= LO; m--) {
      const y = (HI - m) * RH, inS = HS.inScale(m, P.key, P.scale);
      g.fillStyle = (((m - P.key) % 12) + 12) % 12 === 0 ? C.root : inS ? C.row : C.rowOut;
      g.fillRect(0, y, W, RH);
      g.fillStyle = C.line;
      g.fillRect(0, y + RH - 1, W, 1);
    }
    for (let i = 0; i <= len; i++) {
      g.fillStyle = i % 16 === 0 ? C.bar : i % 4 === 0 ? C.beat : C.line;
      g.fillRect(i * cw - (i % 16 === 0 ? 1 : 0), 0, i % 16 === 0 ? 2 : 1, 9999);
    }
    let gt = app.st.ghost;
    if (gt === 'auto') gt = pr.tr === 'keys' ? 'bass' : 'keys';
    if (gt !== 'none' && gt !== pr.tr && P.synths[gt]) {
      const gp = P.synths[gt].pats[P.sel.slot[gt]];
      g.fillStyle = 'rgba(255,255,255,.07)';
      g.strokeStyle = 'rgba(255,255,255,.16)';
      for (const n of gp.n) {
        for (let off = 0; off < len; off += gp.len) {
          if (n.s + off >= len || n.p < LO || n.p > HI) continue;
          const x = (n.s + off) * cw, y = (HI - n.p) * RH;
          g.fillRect(x + 1, y + 1, n.l * cw - 2, RH - 3);
          g.strokeRect(x + 1.5, y + 1.5, n.l * cw - 3, RH - 4);
        }
      }
    }
    g.font = '600 9.5px "Inter Tight", system-ui, sans-serif';
    g.textBaseline = 'middle';
    for (const n of pat.n) {
      if (n.p < LO || n.p > HI) continue;
      const x = n.s * cw, y = (HI - n.p) * RH, w = Math.max(4, n.l * cw - 2), sel = app.sel.has(n);
      g.globalAlpha = 0.5 + 0.5 * (n.v / 127);
      g.fillStyle = col;
      roundRect(g, x + 1, y + 1, w, RH - 2, 3);
      g.fill();
      g.globalAlpha = 1;
      if (sel) { g.strokeStyle = '#f0a030'; g.lineWidth = 1.5; roundRect(g, x + 1.5, y + 1.5, w - 1, RH - 3, 3); g.stroke(); }
      if (n.sl) { g.fillStyle = '#111'; g.beginPath(); g.moveTo(x + 1, y + 1); g.lineTo(x + 7, y + RH / 2); g.lineTo(x + 1, y + RH - 1); g.fill(); }
      if (w > 30) { g.fillStyle = 'rgba(10,10,12,.82)'; g.fillText(HS.noteName(n.p), x + (n.sl ? 9 : 5), y + RH / 2 + 0.5); }
      g.fillStyle = 'rgba(0,0,0,.35)';
      g.fillRect(x + w - 2, y + 3, 1.5, RH - 6);
    }
  }
  function roundRect(g, x, y, w, hh, r) {
    g.beginPath();
    g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + hh, r); g.arcTo(x + w, y + hh, x, y + hh, r);
    g.arcTo(x, y + hh, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  function drawVel() {
    const pr = UI.pr;
    if (!pr) return;
    const app = A(), g = pr.gv, C = css(), cw = pr.cw, sx = pr.scroll.scrollLeft, W = parseFloat(pr.vel.style.width), H = 64;
    g.fillStyle = C.bg;
    g.fillRect(0, 0, W, H);
    for (let i = 0; i <= pr.len; i++) {
      const x = i * cw - sx;
      if (x < -2 || x > W + 2) continue;
      g.fillStyle = i % 16 === 0 ? C.bar : i % 4 === 0 ? C.beat : C.line;
      g.fillRect(x, 0, 1, H);
    }
    const col = HS.COLORS[pr.tr];
    for (const n of notePat().n) {
      const x = n.s * cw - sx + 3, hh = (n.v / 127) * (H - 8);
      if (x < -6 || x > W) continue;
      g.fillStyle = app.sel.has(n) ? '#f0a030' : col;
      g.fillRect(x, H - hh, 2, hh);
      g.fillRect(x - 2, H - hh - 1, 6, 3);
    }
  }
  function hitNote(pat, step, pitch) {
    for (let i = pat.n.length - 1; i >= 0; i--) { const n = pat.n[i]; if (n.p === pitch && step >= n.s && step < n.s + n.l) return n; }
    return null;
  }
  function bindPiano(pr) {
    const app = A();
    const local = (e) => { const r = pr.grid.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    pr.grid.addEventListener('contextmenu', (e) => e.preventDefault());
    pr.grid.addEventListener('dblclick', (e) => {
      const [x, y] = local(e), pat = notePat(), n = hitNote(pat, x / pr.cw, HI - Math.floor(y / RH));
      if (n) { app.sel.delete(n); app.edit(() => pat.n.splice(pat.n.indexOf(n), 1), 'notes'); }
    });
    pr.grid.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const P = app.proj, st = app.st, pat = notePat(), [x, y] = local(e);
      const sf = x / pr.cw, step = Math.floor(sf), pitch = HI - Math.floor(y / RH);
      if (pitch < LO || pitch > HI || step < 0 || step >= pat.len) return;
      const hit = hitNote(pat, sf, pitch);
      if (e.button === 2) { if (hit) { app.sel.delete(hit); app.edit(() => pat.n.splice(pat.n.indexOf(hit), 1), 'notes'); } return; }
      pr.grid.setPointerCapture(e.pointerId);
      app.begin();
      let mode, orig, lastP = pitch;
      if (hit && e.altKey) { hit.sl = !hit.sl; app.end(); drawGrid(); return; }
      if (hit) {
        if (!app.sel.has(hit)) { if (!e.shiftKey) app.sel.clear(); app.sel.add(hit); }
        else if (e.shiftKey) { app.sel.delete(hit); }
        mode = x > (hit.s + hit.l) * pr.cw - Math.min(8, pr.cw * 0.35) ? 'size' : 'move';
        app.preview(pr.tr, hit.p, hit.v);
      } else if (e.shiftKey) {
        mode = 'marquee';
        pr.mq.hidden = false;
      } else {
        app.sel.clear();
        let root = st.snap ? HS.snapScale(pitch, P.key, P.scale) : pitch;
        const q = HS.CHORD_TOOL[st.chord] ? HS.CHORD_TOOL[st.chord][1] : null;
        const ps = q == null ? [root] : HS.CHORDS[q].map((i) => root + i).filter((p) => p <= HI);
        const L = Math.min(st.nlen, pat.len - step);
        for (const p of ps) { const n = { p, s: step, l: L, v: 100, sl: false }; pat.n.push(n); app.sel.add(n); }
        mode = 'size';
        ps.forEach((p) => app.preview(pr.tr, p, 100));
      }
      orig = Array.from(app.sel).map((n) => ({ n, s: n.s, p: n.p, l: n.l }));
      const x0 = x, y0 = y;
      drawGrid(); drawVel();
      const mv = (ev) => {
        const [cx, cy] = local(ev);
        if (mode === 'marquee') {
          const l = Math.min(x0, cx), t = Math.min(y0, cy), w = Math.abs(cx - x0), hh = Math.abs(cy - y0);
          Object.assign(pr.mq.style, { left: KW + l + 'px', top: t + 'px', width: w + 'px', height: hh + 'px' });
          const s0 = l / pr.cw, s1 = (l + w) / pr.cw, p1 = HI - Math.floor(t / RH), p0 = HI - Math.floor((t + hh) / RH);
          app.sel.clear();
          for (const n of pat.n) if (n.p >= p0 && n.p <= p1 && n.s < s1 && n.s + n.l > s0) app.sel.add(n);
        } else if (mode === 'move') {
          const ds = Math.round((cx - x0) / pr.cw), dp = Math.round((y0 - cy) / RH);
          const minS = Math.min(...orig.map((o) => o.s)), maxE = Math.max(...orig.map((o) => o.s));
          const dsc = Math.max(-minS, Math.min(pat.len - 1 - maxE, ds));
          for (const o of orig) { o.n.s = o.s + dsc; o.n.p = Math.max(LO, Math.min(HI, o.p + dp)); }
          if (orig[0] && orig[0].n.p !== lastP) { lastP = orig[0].n.p; app.preview(pr.tr, lastP, orig[0].n.v); }
        } else if (mode === 'size') {
          const ds = Math.round((cx - x0) / pr.cw);
          for (const o of orig) o.n.l = Math.max(1, Math.min(pat.len - o.n.s, o.l + ds));
        }
        drawGrid(); drawVel();
      };
      const up = () => {
        pr.grid.removeEventListener('pointermove', mv);
        pr.grid.removeEventListener('pointerup', up);
        pr.grid.removeEventListener('pointercancel', up);
        pr.mq.hidden = true;
        app.end();
        UI.renderRack();
        UI.updEmpty();
        drawGrid(); drawVel();
      };
      pr.grid.addEventListener('pointermove', mv);
      pr.grid.addEventListener('pointerup', up);
      pr.grid.addEventListener('pointercancel', up);
    });
    pr.keys.addEventListener('pointerdown', (e) => {
      const r = pr.keys.getBoundingClientRect(), p = HI - Math.floor((e.clientY - r.top) / RH);
      if (p >= LO && p <= HI) app.preview(pr.tr, p, 100);
    });
    pr.vel.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      pr.vel.setPointerCapture(e.pointerId);
      app.begin();
      const set = (ev) => {
        const r = pr.vel.getBoundingClientRect(), step = Math.floor((ev.clientX - r.left + pr.scroll.scrollLeft) / pr.cw);
        const v = Math.max(1, Math.min(127, Math.round((1 - (ev.clientY - r.top - 4) / 56) * 127)));
        const pat = notePat();
        let ns = pat.n.filter((n) => n.s === step);
        if (ns.some((n) => app.sel.has(n))) ns = ns.filter((n) => app.sel.has(n));
        ns.forEach((n) => (n.v = v));
        drawGrid(); drawVel();
      };
      set(e);
      const up = () => { pr.vel.removeEventListener('pointermove', set); pr.vel.removeEventListener('pointerup', up); app.end(); };
      pr.vel.addEventListener('pointermove', set);
      pr.vel.addEventListener('pointerup', up);
    });
  }
  UI.prPlayhead = function (ps) {
    const pr = UI.pr;
    if (!pr || ps === pr.lastPs) return;
    pr.lastPs = ps;
    pr.ph.style.display = ps < 0 ? 'none' : 'block';
    if (ps >= 0) pr.ph.style.transform = `translateX(${KW + ps * pr.cw}px)`;
  };
  UI.redrawNotes = function () { if (UI.pr) { drawGrid(); drawVel(); } };
})();
