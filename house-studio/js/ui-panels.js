/* Warehouse — instrument device panel and mixing console */
(function () {
  'use strict';
  const HS = window.HS, h = HS.h, $ = HS.$, F = HS.fmt;
  const UI = (HS.ui = HS.ui || {});
  const A = () => HS.app;
  const sync = () => { const app = A(); if (app.engine) app.engine.sync(); };
  /* knob bound to obj[key] with undo grouping */
  const kb = (obj, key, spec, after) => {
    const app = A();
    return HS.knob(Object.assign({}, spec, {
      value: obj[key],
      set: (v) => { obj[key] = v; sync(); if (after) after(v); },
      onStart: () => app.begin(),
      onEnd: () => app.end()
    })).el;
  };
  const sec = (title, ...kids) => h('section', { class: 'dv-sec' }, h('h3', { text: title }), h('div', { class: 'kgrid' }, ...kids));

  /* ---------- synth parameter specs ---------- */
  const S = {
    o1: { label: 'Octave', min: -3, max: 2, step: 1, def: 0, fmt: F.st, center: 0 },
    uni: { label: 'Unison', min: 1, max: 7, step: 1, def: 1, fmt: F.int },
    spread: { label: 'Detune', min: 0, max: 50, def: 12, fmt: (v) => v.toFixed(0) + 'ct' },
    width: { label: 'Width', min: 0, max: 1, def: 0.5, fmt: F.pct },
    semi: { label: 'Semi', min: -24, max: 24, step: 1, def: 0, fmt: F.st, center: 0 },
    fine: { label: 'Fine', min: -50, max: 50, def: 0, fmt: (v) => v.toFixed(0) + 'ct', center: 0 },
    mix2: { label: 'Osc 2', min: 0, max: 1, def: 0, fmt: F.pct },
    sub: { label: 'Sub', min: 0, max: 1, def: 0, fmt: F.pct },
    fmr: { label: 'FM ratio', min: 0.5, max: 8, step: 0.5, def: 1, fmt: (v) => v.toFixed(1) },
    fmi: { label: 'FM depth', min: 0, max: 8, def: 2, fmt: (v) => v.toFixed(1) },
    fmd: { label: 'FM decay', min: 0.02, max: 3, curve: 'exp', def: 0.5, fmt: F.sec },
    cut: { label: 'Cutoff', min: 30, max: 18000, curve: 'exp', def: 2400, fmt: F.hz },
    res: { label: 'Reso', min: 0.1, max: 20, curve: 'exp', def: 1, fmt: (v) => v.toFixed(1) },
    fenv: { label: 'Env amt', min: -4, max: 8, def: 1.5, center: 0, fmt: (v) => (v > 0 ? '+' : '') + v.toFixed(1) },
    kt: { label: 'Key track', min: 0, max: 1, def: 0.3, fmt: F.pct },
    drive: { label: 'Drive', min: 0, max: 1, def: 0, fmt: F.pct },
    fa: { label: 'Attack', min: 0.001, max: 4, curve: 'exp', def: 0.003, fmt: F.sec },
    fd: { label: 'Decay', min: 0.01, max: 5, curve: 'exp', def: 0.3, fmt: F.sec },
    fs: { label: 'Sustain', min: 0, max: 1, def: 0.2, fmt: F.pct },
    a: { label: 'Attack', min: 0.001, max: 5, curve: 'exp', def: 0.003, fmt: F.sec },
    d: { label: 'Decay', min: 0.01, max: 5, curve: 'exp', def: 0.4, fmt: F.sec },
    s: { label: 'Sustain', min: 0, max: 1, def: 0.7, fmt: F.pct },
    r: { label: 'Release', min: 0.01, max: 6, curve: 'exp', def: 0.3, fmt: F.sec },
    lfoR: { label: 'Rate', min: 0, max: 6, step: 1, def: 2, fmt: (i) => HS.LFO_DIVS[Math.round(i)].n },
    lfoD: { label: 'Depth', min: 0, max: 2400, def: 0, fmt: (v) => Math.round(v) + 'ct' },
    glide: { label: 'Glide', min: 0.005, max: 0.5, curve: 'exp', def: 0.06, fmt: F.sec },
    vel: { label: 'Velocity', min: 0, max: 1, def: 0.6, fmt: F.pct },
    chorus: { label: 'Chorus', min: 0, max: 1, def: 0, fmt: F.pct },
    level: { label: 'Level', min: 0, max: 1.2, def: 0.8, fmt: F.pct }
  };
  const WAVES = [['sawtooth', 'Saw'], ['square', 'Square'], ['triangle', 'Triangle'], ['sine', 'Sine'], ['pulse', 'Pulse 25%'], ['organ', 'Organ'], ['fm', 'FM e-piano']];
  const WAVES2 = WAVES.filter((w) => w[0] !== 'fm');

  UI.renderDevice = function () {
    const el = $('#device');
    el.innerHTML = '';
    const tr = A().st.track;
    el.style.setProperty('--c', HS.COLORS[tr]);
    if (tr === 'drums') drumDevice(el);
    else synthDevice(el, tr);
    el.append(channelSection(tr === 'drums' ? A().st.voice : tr));
  };

  function channelSection(id) {
    const app = A(), m = app.proj.mixer[id];
    const eq = h('canvas', { class: 'dv-eq', 'aria-label': 'Channel EQ curve', 'data-hint': 'Drag the points: Low cut sideways, Low / Mid / High up and down. Double-click a point to reset it' });
    const redraw = () => drawEq(eq, m);
    const ek = (key, spec) => kb(m, key, Object.assign({ small: true }, spec), redraw);
    const el = h('section', { class: 'dv-sec ch' }, h('h3', { text: 'Channel · ' + HS.chName(id) }),
      h('div', { class: 'eq-wrap' }, eq),
      h('div', { class: 'kgrid eq-k' },
        ek('lc', { label: 'Low cut', min: 20, max: 1000, curve: 'exp', def: 20, fmt: (v) => (v < 21 ? 'Off' : F.hz(v)) }),
        ek('lo', { label: 'Low', min: -12, max: 12, def: 0, center: 0, fmt: F.st }),
        ek('mid', { label: 'Mid', min: -12, max: 12, def: 0, center: 0, fmt: F.st }),
        ek('hi', { label: 'High', min: -12, max: 12, def: 0, center: 0, fmt: F.st })),
      h('div', { class: 'kgrid' },
        kb(m, 'vol', { label: 'Level', min: -40, max: 6, def: -12, fmt: F.db }, () => UI.syncMixer && UI.syncMixer()),
        kb(m, 'pan', { label: 'Pan', min: -1, max: 1, def: 0, center: 0, fmt: F.pan }),
        kb(m, 'rev', { label: 'Reverb', min: 0, max: 1, def: 0, fmt: F.pct }),
        kb(m, 'del', { label: 'Delay', min: 0, max: 1, def: 0, fmt: F.pct }),
        kb(m, 'sc', { label: 'Pump', min: 0, max: 1, def: 0, fmt: F.pct, hint: 'Sidechain pump: how much this channel ducks under the kick' })));
    bindEq(eq, m, () => { UI.renderDevice(); if (app.st.view === 'mixer') UI.renderMixer(); });
    requestAnimationFrame(redraw);
    return el;
  }

  /* ---------- channel EQ display: real biquad responses, draggable band points ---------- */
  const EQ = { lo: 120, mid: 1400, hi: 7500, fMin: 20, fMax: 20000, gMax: 15 };
  let eqCtx = null, eqNodes = null;
  function eqFilters() {
    if (!eqNodes) {
      try { eqCtx = new OfflineAudioContext(1, 128, 48000); } catch (e) { return null; }
      const mk = (type, f, q) => { const b = eqCtx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; };
      eqNodes = { lc: mk('highpass', 20, 0.7), lo: mk('lowshelf', EQ.lo, 0.7), mid: mk('peaking', EQ.mid, 0.8), hi: mk('highshelf', EQ.hi, 0.7) };
    }
    return eqNodes;
  }
  const fx2x = (f, w) => (Math.log(f / EQ.fMin) / Math.log(EQ.fMax / EQ.fMin)) * w;
  const x2f = (x, w) => EQ.fMin * Math.pow(EQ.fMax / EQ.fMin, Math.max(0, Math.min(1, x / w)));
  const g2y = (g, hh) => hh / 2 - (g / EQ.gMax) * (hh / 2 - 6);
  const y2g = (y, hh) => -((y - hh / 2) / (hh / 2 - 6)) * EQ.gMax;
  function eqPoints(m, w, hh) {
    return [
      { k: 'lc', x: fx2x(Math.max(20, m.lc || 20), w), y: g2y(0, hh) },
      { k: 'lo', x: fx2x(EQ.lo, w), y: g2y(m.lo || 0, hh) },
      { k: 'mid', x: fx2x(EQ.mid, w), y: g2y(m.mid || 0, hh) },
      { k: 'hi', x: fx2x(EQ.hi, w), y: g2y(m.hi || 0, hh) }
    ];
  }
  function drawEq(cv, m, active) {
    const w = cv.clientWidth, hh = cv.clientHeight;
    if (!w || !hh) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(hh * dpr); }
    const g = cv.getContext('2d'), cs = getComputedStyle(cv);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, hh);
    /* grid: decades and ±6/12 dB */
    g.strokeStyle = 'rgba(255,255,255,0.05)'; g.lineWidth = 1;
    g.fillStyle = 'rgba(255,255,255,0.28)'; g.font = '9px "JetBrains Mono", monospace';
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      const x = Math.round(fx2x(f, w)) + 0.5;
      g.beginPath(); g.moveTo(x, 0); g.lineTo(x, hh); g.stroke();
      if (f === 100 || f === 1000 || f === 10000) g.fillText(f >= 1000 ? f / 1000 + 'k' : String(f), x + 2, hh - 3);
    }
    for (const db of [-12, -6, 0, 6, 12]) {
      const y = Math.round(g2y(db, hh)) + 0.5;
      g.strokeStyle = db === 0 ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.05)';
      g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke();
    }
    const N = Math.max(64, Math.floor(w)), fr = new Float32Array(N);
    for (let i = 0; i < N; i++) fr[i] = x2f((i / (N - 1)) * w, w);
    const total = new Float32Array(N).fill(1), mag = new Float32Array(N), ph = new Float32Array(N);
    const nodes = eqFilters();
    if (nodes) {
      nodes.lc.frequency.value = Math.max(20, m.lc || 20);
      nodes.lo.gain.value = m.lo || 0; nodes.mid.gain.value = m.mid || 0; nodes.hi.gain.value = m.hi || 0;
      for (const k of ['lc', 'lo', 'mid', 'hi']) {
        if (k === 'lc' && (m.lc || 20) < 21) continue;
        nodes[k].getFrequencyResponse(fr, mag, ph);
        for (let i = 0; i < N; i++) total[i] *= mag[i];
      }
    }
    const col = cs.color || '#d0a948';
    g.beginPath();
    for (let i = 0; i < N; i++) {
      const db = 20 * Math.log10(Math.max(1e-6, total[i])), y = Math.max(1, Math.min(hh - 1, g2y(db, hh)));
      if (i) g.lineTo((i / (N - 1)) * w, y); else g.moveTo(0, y);
    }
    g.strokeStyle = col; g.lineWidth = 1.5; g.stroke();
    g.lineTo(w, g2y(0, hh)); g.lineTo(0, g2y(0, hh)); g.closePath();
    g.globalAlpha = 0.12; g.fillStyle = col; g.fill(); g.globalAlpha = 1;
    for (const p of eqPoints(m, w, hh)) {
      g.beginPath(); g.arc(p.x, p.y, p.k === active ? 5 : 3.5, 0, Math.PI * 2);
      g.fillStyle = p.k === active ? col : '#121315'; g.fill();
      g.strokeStyle = col; g.lineWidth = 1.25; g.stroke();
    }
  }
  function bindEq(cv, m, done) {
    const app = A();
    const hit = (e) => {
      const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      let best = null, bd = 14;
      for (const p of eqPoints(m, r.width, r.height)) { const d = Math.hypot(p.x - x, p.y - y); if (d < bd) { bd = d; best = p.k; } }
      return best;
    };
    cv.addEventListener('pointermove', (e) => { if (!cv.hasPointerCapture(e.pointerId)) { const k = hit(e); cv.style.cursor = k ? (k === 'lc' ? 'ew-resize' : 'ns-resize') : ''; } });
    cv.addEventListener('dblclick', (e) => {
      const k = hit(e);
      if (!k) return;
      app.edit(() => (m[k] = k === 'lc' ? 20 : 0), 'device');
      if (app.st.view === 'mixer') UI.renderMixer();
    });
    cv.addEventListener('pointerdown', (e) => {
      const k = hit(e);
      if (!k) return;
      e.preventDefault();
      cv.setPointerCapture(e.pointerId);
      app.begin();
      const mv = (ev) => {
        const r = cv.getBoundingClientRect();
        if (k === 'lc') { const f = x2f(ev.clientX - r.left, r.width); m.lc = Math.round(Math.max(20, Math.min(1000, f))); }
        else m[k] = Math.round(Math.max(-12, Math.min(12, y2g(ev.clientY - r.top, r.height))) * 2) / 2;
        sync();
        drawEq(cv, m, k);
      };
      const up = () => { cv.removeEventListener('pointermove', mv); cv.removeEventListener('pointerup', up); app.end(); done(); };
      cv.addEventListener('pointermove', mv);
      cv.addEventListener('pointerup', up);
      mv(e);
    });
  }

  /* ---------- drums ---------- */
  const DL = { kick: ['Punch', 'Click'], clap: ['Tone', 'Spread'], snare: ['Tone', 'Snap'], chh: ['Tone', 'Noise'], ohh: ['Tone', 'Noise'], shk: ['Tone', 'Attack'], rim: ['Tone', 'Click'], perc: ['Tone', 'Slap'], ride: ['Tone', 'Wash'], tom: ['Tone', 'Stick'] };
  function drumDevice(el) {
    const app = A(), P = app.proj, st = app.st, id = st.voice, k = P.kit[id];
    const kitSel = HS.select([['', 'Custom kit']].concat(Object.keys(HS.KITS).map((key) => [key, HS.KITS[key].name])), HS.KITS[P.kitName] ? P.kitName : '', (v) => {
      if (!v) return;
      app.edit(() => { P.kitName = v; P.kit = HS.clone(HS.KITS[v].v); }, 'device');
      app.audition(st.voice);
    }, { 'aria-label': 'Drum kit', class: 'dv-preset' });
    el.append(h('div', { class: 'dv-h' }, h('span', { class: 'dv-dot' }), h('h2', { text: 'Drum machine' }), kitSel));
    const tabs = h('div', { class: 'vtabs' });
    for (const v of HS.DRUMS) tabs.append(h('button', { class: v === id ? 'on' : '', text: HS.DRUM_SHORT[v], onclick: () => { st.voice = v; app.saveUi(); app.audition(v); UI.renderDevice(); UI.renderEditor(); } }));
    el.append(tabs);
    const cv = h('canvas', { class: 'dv-wave', 'aria-label': 'Waveform of ' + HS.DRUM_NAMES[id] });
    el.append(h('div', { class: 'dv-vis' }, cv, h('button', { class: 'dv-play', 'aria-label': 'Play ' + HS.DRUM_NAMES[id], html: HS.icon.audition, onclick: () => app.audition(id) })));
    const custom = () => { if (P.kitName) { P.kitName = ''; kitSel.value = ''; } redraw(); };
    let tm = null;
    const redraw = () => { clearTimeout(tm); tm = setTimeout(() => drawHit(cv, id), 90); };
    el.append(sec(HS.DRUM_NAMES[id],
      kb(k, 'tune', { label: 'Tune', min: -12, max: 12, step: 0.5, def: 0, center: 0, fmt: (v) => (v > 0 ? '+' : '') + v }, custom),
      kb(k, 'dec', { label: 'Decay', min: 0, max: 1, def: 0.5, fmt: F.pct }, custom),
      kb(k, 'tone', { label: DL[id][0], min: 0, max: 1, def: 0.5, fmt: F.pct }, custom),
      kb(k, 'snap', { label: DL[id][1], min: 0, max: 1, def: 0.4, fmt: F.pct }, custom),
      kb(k, 'drive', { label: 'Drive', min: 0, max: 1, def: 0, fmt: F.pct }, custom)));
    requestAnimationFrame(() => drawHit(cv, id));
  }
  async function drawHit(cv, id) {
    if (!cv.isConnected) return;
    const w = cv.clientWidth, hh = cv.clientHeight;
    if (!w) return;
    let buf;
    try { buf = await HS.renderHit(A().proj, id); } catch (e) { return; }
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = w * dpr; cv.height = hh * dpr;
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const d = buf.getChannelData(0);
    let pk = 0;
    for (let i = 0; i < d.length; i++) pk = Math.max(pk, Math.abs(d[i]));
    const sc = pk > 0 ? 0.92 / pk : 1, mid = hh / 2, per = d.length / w;
    g.fillStyle = getComputedStyle(cv).color;
    for (let x = 0; x < w; x++) {
      let mn = 0, mx = 0;
      for (let i = Math.floor(x * per), e = Math.floor((x + 1) * per); i < e; i++) { if (d[i] < mn) mn = d[i]; if (d[i] > mx) mx = d[i]; }
      g.fillRect(x, mid - mx * sc * mid, 1, Math.max(1, (mx - mn) * sc * mid));
    }
  }

  /* ---------- synths ---------- */
  /* ---------- vocal sampler ---------- */
  const VS = {
    start: { label: 'Start', min: 0, max: 0.98, def: 0, fmt: F.pct, hint: 'Where the played region starts in the sample' },
    len: { label: 'Length', min: 0.02, max: 1, def: 1, fmt: F.pct, hint: 'How much of the sample the region covers' },
    slices: { label: 'Slices', min: 1, max: 16, step: 1, def: 8, fmt: F.int, hint: 'Number of chops in Slice and Cycle modes' },
    root: { label: 'Root', min: 24, max: 96, step: 1, def: 60, fmt: (v) => HS.noteName(Math.round(v)), hint: 'The key that plays the sample at its original pitch' },
    tune: { label: 'Tune', min: -24, max: 24, def: 0, center: 0, fmt: (v) => (v > 0 ? '+' : '') + v.toFixed(1) + 'st' },
    a: { label: 'Attack', min: 0.001, max: 2, curve: 'exp', def: 0.005, fmt: F.sec },
    d: { label: 'Decay', min: 0.01, max: 4, curve: 'exp', def: 0.3, fmt: F.sec },
    s: { label: 'Sustain', min: 0, max: 1, def: 1, fmt: F.pct },
    r: { label: 'Release', min: 0.01, max: 4, curve: 'exp', def: 0.08, fmt: F.sec },
    vel: S.vel, cut: { label: 'Cutoff', min: 100, max: 18000, curve: 'exp', def: 12000, fmt: F.hz }, res: S.res, drive: S.drive,
    glide: { label: 'Glide', min: 0, max: 0.5, def: 0.04, fmt: F.sec }, level: S.level
  };
  let rec = null;
  function voxDevice(el) {
    const app = A(), P = app.proj, S0 = P.synths.vox, p = S0.p;
    const presets = HS.VOX_PRESETS ? Object.keys(HS.VOX_PRESETS) : [];
    const presetSel = HS.select([['', 'Custom']].concat(presets.map((n) => [n, n])), presets.includes(S0.preset) ? S0.preset : '', (v) => {
      if (!v) return;
      app.edit(() => { S0.preset = v; S0.p = HS.voxPresetParams(v); }, 'device');
      app.preview('vox', S0.p.root, 100, 0.6);
    }, { 'aria-label': 'Vocal preset', class: 'dv-preset' });
    el.append(h('div', { class: 'dv-h' }, h('span', { class: 'dv-dot' }), h('h2', { text: 'Vocal sampler' }), presetSel));
    const sm = S0.sample || {};
    /* voice library: free spoken clips grouped by voice, then the formant-synth phrases */
    const lib = HS.VOX_LIB || [], kinds = HS.VOX_KINDS || [];
    const curV = sm.src === 'lib' ? 'lib:' + sm.id : sm.src === 'gen' ? 'gen:' + sm.kind : '';
    const order = lib.map((e) => 'lib:' + e.id).concat(kinds.map((k) => 'gen:' + k.id));
    const groups = (HS.VOX_LIB_VOICES || []).map((v) => ({ group: v, items: lib.filter((e) => e.voice === v).map((e) => ['lib:' + e.id, e.name + (e.tags[0] === 'vowel' ? '  · vowel' : e.tags[0] === 'count' ? '  · count' : '')]) }));
    if (kinds.length) groups.push({ group: 'Synth vox (formant)', items: kinds.map((k) => ['gen:' + k.id, k.name.replace(/ \(gen\)$/, '')]) });
    const pick = (v) => {
      if (!v) return;
      const ns = v.startsWith('lib:') ? HS.libSample(v.slice(4)) : HS.genSample ? HS.genSample(v.slice(4)) : { src: 'gen', kind: v.slice(4), name: v.slice(4) };
      if (!ns) return;
      app.edit(() => (S0.sample = ns), 'device');
      HS.voxBuffer(app.proj).then((b) => { if (b) setTimeout(() => app.preview('vox', S0.p.root, 105, Math.min(2, b.duration + 0.1)), 20); });
    };
    const ph = curV ? null : sm.src === 'file' || sm.src === 'mic' ? 'Your audio (choose to replace)' : 'Choose a voice…';
    const genSel = HS.select((ph ? [['', ph]] : []).concat(groups), curV, pick, { 'aria-label': 'Voice library', class: 'tb-sel vx-lib', style: 'flex:1 1 auto;min-width:0', 'data-hint': 'Free vocal library: spoken club phrases and one-shots in six voices. Choosing one loads it and plays it' });
    const step = (d) => {
      const i = order.indexOf(curV), n = order.length;
      if (n) pick(order[i < 0 ? (d > 0 ? 0 : n - 1) : (i + d + n) % n]);
    };
    const prevB = h('button', { class: 'tb vx-step', style: 'flex:0 0 26px;padding:0', 'aria-label': 'Previous voice', 'data-hint': 'Previous clip in the library', text: '‹', onclick: () => step(-1) });
    const nextB = h('button', { class: 'tb vx-step', style: 'flex:0 0 26px;padding:0', 'aria-label': 'Next voice', 'data-hint': 'Next clip in the library', text: '›', onclick: () => step(1) });
    const fileIn = $('#audioIn');
    fileIn.onchange = async () => {
      const f = fileIn.files && fileIn.files[0];
      fileIn.value = '';
      if (!f) return;
      if (typeof HS.importSample !== 'function') return HS.toast('Sample import is still loading', 'err');
      HS.toast('Importing ' + f.name + '…');
      try {
        const r = await HS.importSample(await f.arrayBuffer(), f.name.replace(/\.[^.]+$/, ''), 'file');
        app.edit(() => { S0.sample = r.sample; }, 'device');
        HS.toast('Loaded ' + r.sample.name + ' (' + r.buf.duration.toFixed(1) + ' s)', 'ok');
      } catch (e) { HS.toast('Could not read that audio file', 'err'); }
    };
    const recB = h('button', { class: 'tb' + (rec ? ' rec-on' : ''), text: rec ? 'Stop recording' : 'Record mic', 'data-hint': 'Record up to 8 seconds from your microphone', onclick: () => toggleRec() });
    el.append(h('div', { class: 'vx-src vx-libRow', style: 'flex-wrap:nowrap' }, prevB, genSel, nextB));
    el.append(h('div', { class: 'vx-src' },
      h('button', { class: 'tb', text: 'Load file…', 'data-hint': 'Load a WAV, MP3 or other audio file as the vocal (trimmed to 8 s)', onclick: () => fileIn.click() }), recB,
      S0.sample ? h('button', { class: 'tb', text: 'Clear', 'data-hint': 'Unload the sample; the vocal track goes silent', onclick: () => app.edit(() => (S0.sample = null), 'device') }) : null));
    const srcName = { lib: 'Library', gen: 'Synth vox', mic: 'Mic', file: 'File' };
    el.append(h('div', { class: 'vx-name' + (S0.sample ? '' : ' empty'), text: S0.sample ? (srcName[sm.src] || 'Sample') + ' · ' + (sm.name || 'vocal').replace(/ \(gen\)$/, '') : 'Empty sampler' }));
    const cv = h('canvas', { class: 'vx-wave', 'aria-label': 'Vocal sample waveform' });
    el.append(h('div', { class: 'dv-vis vx' }, cv, h('button', { class: 'dv-play', 'aria-label': 'Play the vocal', html: HS.icon.audition, onclick: () => app.preview('vox', p.root, 110, p.mode === 'pitch' ? 1.6 : 0.5) })));
    const redraw = () => UI.drawVox && UI.drawVox();
    const vk = (key, after) => kb(p, key, VS[key], () => { if (!/ \(edited\)$/.test(S0.preset) && S0.preset) S0.preset += ' (edited)'; redraw(); if (after) after(); });
    el.append(h('div', { class: 'dv-row' },
      HS.seg([['pitch', 'Pitch', 'Notes re-pitch the region like an instrument'], ['slice', 'Slice', 'Each key plays one chop, chromatically up from the root'], ['cycle', 'Cycle', 'Each note plays the next chop, at the note pitch']], p.mode, (v) => app.edit(() => (p.mode = v), 'device')),
      HS.seg([[1, 'Gate', 'Sample plays while the note is held'], [0, 'One-shot', 'Each note plays its whole region or chop']], p.hold, (v) => app.edit(() => (p.hold = +v), 'device'))));
    el.append(h('div', { class: 'dv-row' },
      HS.seg([[0, 'Forward'], [1, 'Reverse']], p.rev, (v) => app.edit(() => (p.rev = +v), 'device')),
      HS.seg([[0, 'Poly'], [1, 'Mono']], p.mono, (v) => app.edit(() => (p.mono = +v), 'device'))));
    el.append(sec('Sample', vk('start'), vk('len'), vk('slices'), vk('root'), vk('tune')));
    el.append(sec('Envelope', vk('a'), vk('d'), vk('s'), vk('r'), vk('vel')));
    el.append(sec('Tone', vk('cut'), vk('res'), vk('drive'), vk('glide'), vk('level')));
    requestAnimationFrame(redraw);
  }
  UI.drawVox = function () {
    const cv = document.querySelector('#device .vx-wave');
    if (!cv || !cv.isConnected) return;
    const app = A(), p = app.proj.synths.vox.p, sample = app.proj.synths.vox.sample;
    if (!sample) return drawVoxBuf(cv, p, null, true);
    HS.voxBuffer(app.proj).then((buf) => { if (cv.isConnected && app.proj.synths.vox.sample === sample) drawVoxBuf(cv, p, buf, false); });
  };
  function drawVoxBuf(cv, p, buf, empty) {
    const w = cv.clientWidth, hh = cv.clientHeight;
    if (!w) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = w * dpr; cv.height = hh * dpr;
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, hh);
    const col = getComputedStyle(cv).color, mid = hh / 2;
    if (empty) {
      g.fillStyle = col; g.globalAlpha = 0.18; g.fillRect(0, mid, w, 1);
      g.globalAlpha = 0.9; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = '600 12px Inter, system-ui, sans-serif';
      g.fillText('No sample loaded', w / 2, mid - 10);
      g.globalAlpha = 0.55; g.font = '11px Inter, system-ui, sans-serif';
      g.fillText('Pick a voice from the library, load a file or record', w / 2, mid + 9);
      g.globalAlpha = 1;
      return;
    }
    if (!buf || typeof HS.voxPeaks !== 'function') { g.fillStyle = col; g.globalAlpha = 0.4; g.fillRect(0, mid, w, 1); return; }
    const pk = HS.voxPeaks(buf, w);
    let mx = 0;
    for (let i = 0; i < pk.length; i++) mx = Math.max(mx, pk[i]);
    const sc = mx > 0 ? 0.9 / mx : 1;
    const x0 = p.start * w, x1 = Math.min(w, (p.start + p.len) * w);
    for (let x = 0; x < w; x++) {
      const v = pk[p.rev ? w - 1 - x : x] * sc * mid;
      g.fillStyle = col;
      g.globalAlpha = x >= x0 && x <= x1 ? 1 : 0.25;
      g.fillRect(x, mid - v, 1, Math.max(1, v * 2));
    }
    g.globalAlpha = 1;
    g.fillStyle = 'rgba(255,255,255,.08)';
    g.fillRect(x0, 0, x1 - x0, hh);
    g.fillStyle = col;
    g.fillRect(x0, 0, 2, hh); g.fillRect(x1 - 2, 0, 2, hh);
    if (p.mode !== 'pitch') {
      g.globalAlpha = 0.55;
      for (let i = 1; i < p.slices; i++) g.fillRect(x0 + ((x1 - x0) * i) / p.slices, 0, 1, hh);
      g.globalAlpha = 1;
    }
  }
  async function toggleRec() {
    const app = A();
    if (rec) { rec.stop(); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) return HS.toast('Recording is not available in this browser. Use Load file instead.', 'err');
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }); }
    catch (e) { return HS.toast('Microphone is blocked here. Open Warehouse in its own browser tab, or use Load file.', 'err'); }
    const chunks = [];
    const mr = new MediaRecorder(stream);
    rec = mr;
    mr.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    const auto = setTimeout(() => { if (mr.state === 'recording') mr.stop(); }, 8000);
    mr.onstop = async () => {
      clearTimeout(auto);
      stream.getTracks().forEach((t) => t.stop());
      rec = null;
      UI.renderDevice();
      try {
        const ab = await new Blob(chunks, { type: mr.mimeType || 'audio/webm' }).arrayBuffer();
        const r = await HS.importSample(ab, 'Mic take ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), 'mic');
        app.edit(() => (app.proj.synths.vox.sample = r.sample), 'device');
        HS.toast('Recorded ' + r.buf.duration.toFixed(1) + ' s', 'ok');
      } catch (e) { HS.toast('Could not use that recording', 'err'); }
    };
    mr.start();
    HS.toast('Recording… click Stop recording when done (max 8 s)');
    UI.renderDevice();
  }

  function synthDevice(el, tr) {
    const app = A(), P = app.proj, S0 = P.synths[tr], p = S0.p;
    if (tr === 'vox') return voxDevice(el);
    const presetSel = HS.select(Object.keys(HS.PRESETS).map((cat) => ({ group: HS.SYNTH_NAMES[cat] + ' sounds', items: Object.keys(HS.PRESETS[cat]).map((n) => [n, n]) })).concat([{ group: 'Other', items: [['Init', 'Init (blank)']] }]),
      S0.preset, (v) => { app.edit(() => { S0.preset = v; S0.p = HS.presetParams(v); }, 'device'); app.preview(tr, 12 * (app.st.oct[tr] + 1), 100, 0.5); },
      { 'aria-label': HS.SYNTH_NAMES[tr] + ' preset', class: 'dv-preset' });
    el.append(h('div', { class: 'dv-h' }, h('span', { class: 'dv-dot' }), h('h2', { text: HS.SYNTH_NAMES[tr] + ' synth' }), presetSel));
    const fc = h('canvas', { class: 'dv-filter', 'aria-label': 'Filter response' }), ec = h('canvas', { class: 'dv-env', 'aria-label': 'Amp envelope' });
    el.append(h('div', { class: 'dv-vis two' }, fc, ec));
    const vis = () => { drawFilter(fc, p); drawEnv(ec, p); };
    const k = (key, after) => kb(p, key, S[key], () => { vis(); if (after) after(); });
    const wsel = (key, list) => h('label', { class: 'kselect' }, HS.select(list, p[key], (v) => app.edit(() => (p[key] = v), 'device'), { 'aria-label': key === 'w1' ? 'Oscillator 1 wave' : key === 'w2' ? 'Oscillator 2 wave' : 'LFO shape' }), h('span', { text: key === 'lfoW' ? 'Shape' : key === 'w1' ? 'Osc 1' : 'Osc 2' }));
    el.append(sec('Oscillators', wsel('w1', WAVES), k('o1'), k('uni'), k('spread'), k('width'), wsel('w2', WAVES2), k('semi'), k('fine'), k('mix2'), k('sub')));
    if (p.w1 === 'fm') el.append(sec('FM', k('fmr'), k('fmi'), k('fmd')));
    el.append(h('section', { class: 'dv-sec' }, h('h3', { text: 'Filter' }),
      h('div', { class: 'dv-row' },
        HS.seg([['lowpass', 'Low-pass'], ['bandpass', 'Band'], ['highpass', 'High-pass']], p.ftype, (v) => app.edit(() => (p.ftype = v), 'device')),
        HS.seg([[12, '12 dB'], [24, '24 dB']], p.slope, (v) => app.edit(() => (p.slope = v), 'device'))),
      h('div', { class: 'kgrid' }, k('cut'), k('res'), k('fenv'), k('kt'), k('drive'))));
    el.append(sec('Filter envelope', k('fa'), k('fd'), k('fs')));
    el.append(sec('Amp envelope', k('a'), k('d'), k('s'), k('r')));
    el.append(sec('LFO → cutoff', wsel('lfoW', [['sine', 'Sine'], ['triangle', 'Triangle'], ['square', 'Square'], ['sawtooth', 'Saw']]), k('lfoR'), k('lfoD')));
    el.append(h('section', { class: 'dv-sec' }, h('h3', { text: 'Voice' }),
      h('div', { class: 'dv-row' }, HS.seg([[0, 'Poly'], [1, 'Mono']], p.mono, (v) => app.edit(() => (p.mono = v), 'device'))),
      h('div', { class: 'kgrid' }, k('glide'), k('vel'), k('chorus'), k('level'))));
    requestAnimationFrame(vis);
  }

  let fctx = null, fnode = null;
  function drawFilter(cv, p) {
    const w = cv.clientWidth, hh = cv.clientHeight;
    if (!w) return;
    if (!fctx) { fctx = new OfflineAudioContext(1, 128, 44100); fnode = fctx.createBiquadFilter(); }
    const N = 160, fr = new Float32Array(N), mag = new Float32Array(N), ph = new Float32Array(N);
    for (let i = 0; i < N; i++) fr[i] = 20 * Math.pow(1000, i / (N - 1));
    fnode.type = p.ftype; fnode.frequency.value = Math.min(20000, p.cut); fnode.Q.value = p.res;
    fnode.getFrequencyResponse(fr, mag, ph);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = w * dpr; cv.height = hh * dpr;
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const col = getComputedStyle(cv).color, y = (db) => hh * 0.42 - (db / 30) * hh * 0.55;
    g.strokeStyle = 'rgba(255,255,255,.08)';
    for (const f of [100, 1000, 10000]) { const x = (Math.log(f / 20) / Math.log(1000)) * w; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, hh); g.stroke(); }
    g.beginPath(); g.moveTo(0, y(0)); g.lineTo(w, y(0)); g.stroke();
    g.beginPath();
    for (let i = 0; i < N; i++) {
      let db = 20 * Math.log10(Math.max(1e-6, mag[i]));
      if (p.slope === 24) db *= 2;
      const X = (i / (N - 1)) * w, Y = Math.min(hh - 1, Math.max(1, y(db)));
      if (i) g.lineTo(X, Y); else g.moveTo(X, Y);
    }
    g.strokeStyle = col; g.lineWidth = 2; g.stroke();
    g.lineTo(w, hh); g.lineTo(0, hh); g.closePath();
    g.globalAlpha = 0.14; g.fillStyle = col; g.fill(); g.globalAlpha = 1;
    g.fillStyle = 'rgba(236,235,230,.75)';
    g.font = '600 11px "Inter Tight", system-ui, sans-serif';
    g.fillText(F.hz(p.cut) + ' Hz', 6, 14);
  }
  function drawEnv(cv, p) {
    const w = cv.clientWidth, hh = cv.clientHeight;
    if (!w) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = w * dpr; cv.height = hh * dpr;
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const tot = p.a + p.d + 0.6 + p.r, sx = (w - 8) / tot, top = 10, bot = hh - 6, Y = (v) => bot - v * (bot - top);
    const col = getComputedStyle(cv).color;
    g.beginPath();
    g.moveTo(4, bot);
    g.lineTo(4 + p.a * sx, Y(1));
    const x1 = 4 + p.a * sx;
    for (let i = 1; i <= 24; i++) { const t = (i / 24) * p.d; g.lineTo(x1 + t * sx, Y(p.s + (1 - p.s) * Math.exp((-3 * t) / Math.max(0.01, p.d)))); }
    const x2 = x1 + p.d * sx, x3 = x2 + 0.6 * sx;
    g.lineTo(x3, Y(p.s));
    for (let i = 1; i <= 24; i++) { const t = (i / 24) * p.r; g.lineTo(x3 + t * sx, Y(p.s * Math.exp((-3 * t) / Math.max(0.01, p.r)))); }
    g.strokeStyle = col; g.lineWidth = 2; g.stroke();
    g.lineTo(x3 + p.r * sx, bot); g.closePath();
    g.globalAlpha = 0.14; g.fillStyle = col; g.fill(); g.globalAlpha = 1;
    g.fillStyle = 'rgba(236,235,230,.75)';
    g.font = '600 11px "Inter Tight", system-ui, sans-serif';
    g.fillText('Amp', 6, 14);
  }

  /* ---------- mixer ---------- */
  UI.renderMixer = function () {
    const app = A(), P = app.proj, el = $('#vMixer');
    el.innerHTML = '';
    const row = h('div', { class: 'mx' });
    UI.mx = { meters: {}, faders: {}, hold: {} };
    for (const id of HS.CHANNELS) row.append(strip(id));
    const fx = P.fx, ms = P.mixer.master;
    const ret = (key, name, color, knobs) => {
      const f = HS.fader({ label: name + ' return', value: fx[key], set: (v) => { fx[key] = v; sync(); dbT.textContent = F.db(v); }, onStart: () => app.begin(), onEnd: () => app.end() });
      const dbT = h('div', { class: 'st-db', text: F.db(fx[key]) });
      UI.mx.meters[name] = f;
      return h('div', { class: 'strip ret', style: '--c:' + color }, h('div', { class: 'st-name', text: name }), h('div', { class: 'st-knobs' }, ...knobs), f.el, dbT);
    };
    row.append(h('div', { class: 'mx-div' }));
    row.append(ret('revRet', 'Reverb', '#7fd8c8', [
      kb(fx, 'revSize', { label: 'Size', min: 0, max: 1, def: 0.55, fmt: F.pct, small: true }),
      kb(fx, 'revDamp', { label: 'Damp', min: 0, max: 1, def: 0.5, fmt: F.pct, small: true }),
      kb(fx, 'revPre', { label: 'Pre-dly', min: 0, max: 0.2, def: 0.02, fmt: F.sec, small: true })]));
    row.append(ret('delRet', 'Delay', '#7fd8c8', [
      kb(fx, 'delDiv', { label: 'Time', min: 0, max: HS.DELAY_DIVS.length - 1, step: 1, def: 1, fmt: (i) => HS.DELAY_DIVS[Math.round(i)].n, small: true }),
      kb(fx, 'delFb', { label: 'Feedback', min: 0, max: 0.9, def: 0.38, fmt: F.pct, small: true }),
      kb(fx, 'delTone', { label: 'Tone', min: 0, max: 1, def: 0.55, fmt: F.pct, small: true })]));
    const sc = P.sc;
    const pump = h('canvas', { class: 'pump', 'aria-label': 'Sidechain pump shape' });
    const drawPump = () => {
      const w = pump.clientWidth, hh = pump.clientHeight;
      if (!w) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      pump.width = w * dpr; pump.height = hh * dpr;
      const g = pump.getContext('2d');
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.beginPath();
      for (let x = 0; x <= w; x++) {
        const t = ((x / w) * 2 % 1) * (60 / P.bpm), fl = 1 - sc.depth;
        const v = t < 0.014 ? fl : 1 - (1 - fl) * Math.exp(-(t - 0.014) / (Math.max(0.03, sc.rel) * 0.36));
        const y = 4 + (1 - v) * (hh - 8);
        if (x) g.lineTo(x, y); else g.moveTo(x, y);
      }
      g.strokeStyle = getComputedStyle(pump).color; g.lineWidth = 2; g.stroke();
    };
    row.append(h('div', { class: 'strip ret util', style: '--c:#ff6a4d' }, h('div', { class: 'st-name', text: 'Pump' }),
      h('div', { class: 'st-knobs one' },
        kb(sc, 'depth', { label: 'Depth', min: 0, max: 1, def: 0.72, fmt: F.pct }, drawPump),
        kb(sc, 'rel', { label: 'Release', min: 0.03, max: 0.6, curve: 'exp', def: 0.2, fmt: F.sec }, drawPump)),
      pump,
      HS.seg([['kick', 'Kick'], ['quarter', '1/4']], sc.src, (v) => app.edit(() => (sc.src = v), 'mix'), 'vert'),
      h('p', { class: 'st-note', text: 'Ducks each channel by its Pump amount whenever the kick pattern fires, even when the kick is muted.' })));
    const filtFmt = (x) => { if (x > 0.48 && x < 0.52) return 'Open'; const [lp, hp] = HS.djFilter(x); return x < 0.5 ? 'LP ' + F.hz(lp) : 'HP ' + F.hz(hp); };
    const mf = HS.fader({ label: 'Master volume', value: ms.vol, set: (v) => { ms.vol = v; sync(); mdb.textContent = F.db(v); }, onStart: () => app.begin(), onEnd: () => app.end() });
    const mdb = h('div', { class: 'st-db', text: F.db(ms.vol) });
    UI.mx.meters.master = mf;
    row.append(h('div', { class: 'strip master', style: '--c:#ecebe6' }, h('div', { class: 'st-name', text: 'Master' }),
      h('div', { class: 'st-knobs' },
        kb(ms, 'filter', { label: 'DJ filter', min: 0, max: 1, def: 0.5, center: 0.5, fmt: filtFmt, small: true, hint: 'Left sweeps a low-pass, right a high-pass; Song automation overrides it' }),
        kb(ms, 'glue', { label: 'Glue', min: 0, max: 1, def: 0.35, fmt: F.pct, small: true, hint: 'Bus compression that glues the mix together' }),
        kb(ms, 'drive', { label: 'Warmth', min: 0, max: 1, def: 0.2, fmt: F.pct, small: true, hint: 'Tape-style saturation before the limiter' }),
        kb(ms, 'ceil', { label: 'Ceiling', min: -3, max: 0, def: -0.3, fmt: (v) => v.toFixed(1) + 'dB', small: true, hint: 'Limiter output ceiling' })),
      h('div', { class: 'gr', id: 'grText', text: 'GR 0.0 dB' }), mf.el, mdb));
    /* analyzer: goniometer, spectrum, loudness */
    const lu = (id, label, hint) => h('div', { class: 'lu', 'data-hint': hint }, h('span', { text: label }), h('b', { id, text: '—' }));
    const corr = h('div', { class: 'corr', 'data-hint': 'Phase correlation: +1 mono, 0 wide, below 0 out of phase' }, h('i'));
    UI.mx.an = { gonio: h('canvas', { class: 'gonio', 'aria-label': 'Goniometer (stereo field)' }), spec: h('canvas', { class: 'an-spec', 'aria-label': 'Master spectrum' }), corr };
    row.append(h('div', { class: 'strip analyzer', style: '--c:#8d9199' }, h('div', { class: 'st-name', text: 'Analyzer' }),
      UI.mx.an.gonio, UI.mx.an.spec,
      h('div', { class: 'lu-grid' },
        lu('luM', 'Momentary', 'K-weighted loudness over the last 400 ms (LUFS)'),
        lu('luS', 'Short-term', 'K-weighted loudness over the last 3 s (LUFS)'),
        lu('luI', 'Integrated', 'Gated loudness since you pressed play (LUFS)'),
        lu('luR', 'Range', 'Loudness range: spread of short-term loudness while playing (LU)'),
        lu('luP', 'Peak', 'Highest sample peak since play (dBFS)'),
        lu('luC', 'PLR', 'Peak to loudness ratio: peak minus integrated loudness (dB)')),
      h('div', { class: 'corr-l' }, h('span', { text: '−1' }), h('span', { text: 'Correlation' }), h('span', { text: '+1' })), corr));
    el.append(row);
    requestAnimationFrame(drawPump);
  };
  function strip(id) {
    const app = A(), P = app.proj, m = P.mixer[id];
    const dbT = h('div', { class: 'st-db', text: F.db(m.vol) });
    const f = HS.fader({ label: HS.chName(id) + ' volume', value: m.vol, set: (v) => { m.vol = v; sync(); dbT.textContent = F.db(v); }, onStart: () => app.begin(), onEnd: () => app.end() });
    UI.mx.meters[id] = f;
    UI.mx.faders[id] = f;
    const b = (k, t) => h('button', { class: 'ms' + (k === 'solo' ? ' s' : '') + (m[k] ? ' on' : ''), 'aria-pressed': m[k] ? 'true' : 'false', 'aria-label': (k === 'mute' ? 'Mute ' : 'Solo ') + HS.chName(id), text: t, onclick: () => app.edit(() => (m[k] = !m[k]), 'mix') });
    const sm = (key, spec) => kb(m, key, Object.assign({ small: true }, spec));
    return h('div', { class: 'strip', style: '--c:' + HS.chColor(id) },
      h('div', { class: 'st-name', text: HS.DRUM_SHORT[id] || HS.chName(id) }),
      h('div', { class: 'st-knobs' },
        sm('hi', { label: 'High', min: -12, max: 12, def: 0, center: 0, fmt: F.st }),
        sm('lc', { label: 'Low cut', min: 20, max: 1000, curve: 'exp', def: 20, fmt: (v) => (v < 21 ? 'Off' : F.hz(v)) }),
        sm('mid', { label: 'Mid', min: -12, max: 12, def: 0, center: 0, fmt: F.st }),
        sm('rev', { label: 'Reverb', min: 0, max: 1, def: 0, fmt: F.pct }),
        sm('lo', { label: 'Low', min: -12, max: 12, def: 0, center: 0, fmt: F.st }),
        sm('del', { label: 'Delay', min: 0, max: 1, def: 0, fmt: F.pct }),
        sm('pan', { label: 'Pan', min: -1, max: 1, def: 0, center: 0, fmt: F.pan }),
        sm('sc', { label: 'Pump', min: 0, max: 1, def: 0, fmt: F.pct, hint: 'Sidechain pump amount for this channel' })),
      h('div', { class: 'st-btns' }, b('mute', 'M'), b('solo', 'S')),
      f.el, dbT);
  }
  /* analyzer drawing, fed each frame by the app's meter loop */
  const gBufL = new Float32Array(1024), gBufR = new Float32Array(1024);
  let anBins = null;
  UI.drawAnalyzer = function (M, sr) {
    const an = UI.mx && UI.mx.an;
    if (!an || !M || !M.aL) return;
    const fit = (cv) => {
      const w = cv.clientWidth, hh = cv.clientHeight;
      if (!w || !hh) return null;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(hh * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(hh * dpr); }
      const g = cv.getContext('2d');
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      return [g, w, hh];
    };
    /* goniometer with persistence */
    const go = fit(an.gonio);
    if (go) {
      const [g, w, hh] = go, cx = w / 2, cy = hh / 2, r = Math.min(w, hh) / 2 - 6;
      g.fillStyle = 'rgba(14,15,16,0.32)'; g.fillRect(0, 0, w, hh);
      g.strokeStyle = 'rgba(255,255,255,0.07)'; g.lineWidth = 1;
      g.beginPath(); g.moveTo(cx, cy - r); g.lineTo(cx, cy + r); g.moveTo(cx - r, cy); g.lineTo(cx + r, cy);
      g.moveTo(cx - r * 0.707, cy - r * 0.707); g.lineTo(cx + r * 0.707, cy + r * 0.707);
      g.moveTo(cx + r * 0.707, cy - r * 0.707); g.lineTo(cx - r * 0.707, cy + r * 0.707); g.stroke();
      g.fillStyle = 'rgba(255,255,255,0.3)'; g.font = '9px "JetBrains Mono", monospace';
      g.fillText('M', cx + 3, 10); g.fillText('L', cx - r * 0.707 - 2, cy - r * 0.707 + 10); g.fillText('R', cx + r * 0.707 - 6, cy - r * 0.707 + 10);
      M.aL.getFloatTimeDomainData(gBufL); M.aR.getFloatTimeDomainData(gBufR);
      g.fillStyle = getComputedStyle(an.gonio).color || '#5fd35f';
      g.globalAlpha = 0.55;
      const k = r * 0.9;
      for (let i = 0; i < 1024; i += 2) {
        const l = gBufL[i], rr = gBufR[i];
        const x = cx + (rr - l) * 0.707 * k, y = cy - (l + rr) * 0.707 * k;
        g.fillRect(x, y, 1.2, 1.2);
      }
      g.globalAlpha = 1;
    }
    /* spectrum */
    const sp = fit(an.spec);
    if (sp && M.ana) {
      const [g, w, hh] = sp;
      g.clearRect(0, 0, w, hh);
      if (!anBins || anBins.length !== M.ana.frequencyBinCount) anBins = new Float32Array(M.ana.frequencyBinCount);
      M.ana.getFloatFrequencyData(anBins);
      g.strokeStyle = 'rgba(255,255,255,0.06)';
      g.fillStyle = 'rgba(255,255,255,0.28)'; g.font = '9px "JetBrains Mono", monospace';
      for (const f of [100, 1000, 10000]) { const x = Math.round((Math.log(f / 20) / Math.log(1000)) * w) + 0.5; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, hh); g.stroke(); g.fillText(f >= 1000 ? f / 1000 + 'k' : '100', x + 2, hh - 2); }
      const N = anBins.length, col = getComputedStyle(an.spec).color || '#d7d9dd';
      g.beginPath();
      for (let x = 0; x <= w; x++) {
        const f = 20 * Math.pow(1000, x / w), b = Math.min(N - 1, Math.round((f / (sr / 2)) * N));
        /* +3 dB/oct tilt so a balanced mix reads flat */
        const db = anBins[b] + 3 * Math.log2(f / 1000);
        const y = hh - Math.max(0, Math.min(1, (db + 90) / 80)) * hh;
        if (x) g.lineTo(x, y); else g.moveTo(x, y);
      }
      g.strokeStyle = col; g.lineWidth = 1.25; g.stroke();
      g.lineTo(w, hh); g.lineTo(0, hh); g.closePath();
      g.globalAlpha = 0.1; g.fillStyle = col; g.fill(); g.globalAlpha = 1;
    }
  };
  UI.syncMixer = function () {
    if (!UI.mx || A().st.view !== 'mixer') return;
    const P = A().proj;
    for (const id of HS.CHANNELS) if (UI.mx.faders[id]) UI.mx.faders[id].set(P.mixer[id].vol);
  };
})();
