/* Warehouse — app shell: state, undo, transport bar, views, keyboard + MIDI, meters, export */
(function () {
  'use strict';
  const HS = window.HS, h = HS.h, $ = HS.$, $$ = HS.$$, F = HS.fmt;
  const UI = (HS.ui = HS.ui || {});
  const LS_P = 'warehouse.project.v2', LS_U = 'warehouse.ui.v2';

  /* ---------- state ---------- */
  const app = (HS.app = {
    proj: null,
    st: null,
    sel: new Set(),
    clip: null,
    ctx: null,
    engine: null,
    tp: null,
    rec: false,
    undoS: [],
    redoS: [],
    voxBuf: null
  });
  const UI_DEF = {
    track: 'drums', voice: 'kick', dmode: 'step', nlen: 2, chord: 0, snap: true, ghost: '',
    oct: { bass: 2, keys: 4, pad: 4, lead: 5, vox: 4 }, view: 'pattern', side: 'device', left: 'tracks', crewOpen: ''
  };

  function loadJSON(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function saveJSON(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }

  /* ---------- persistence ---------- */
  let saveT = null;
  function dirty() {
    clearTimeout(saveT);
    saveT = setTimeout(() => {
      if (!saveJSON(LS_P, app.proj)) {
        /* very large imported vocal: keep the project without the audio */
        const P = JSON.parse(JSON.stringify(app.proj));
        if (P.synths.vox && P.synths.vox.sample) delete P.synths.vox.sample.data;
        saveJSON(LS_P, P);
      }
    }, 700);
  }
  app.saveUi = () => saveJSON(LS_U, app.st);

  /* ---------- undo ---------- */
  const snap = () => JSON.stringify(app.proj);
  let grp = null, depth = 0;
  function pushUndo(before) {
    app.undoS.push(before);
    if (app.undoS.length > 80) app.undoS.shift();
    app.redoS.length = 0;
    updUndo();
    dirty();
  }
  app.begin = () => { if (depth++ === 0) grp = snap(); };
  app.end = () => {
    if (depth === 0) return;
    if (--depth > 0) return;
    const now = snap();
    if (grp !== null && now !== grp) { pushUndo(grp); UI.renderRack(); }
    grp = null;
  };
  app.edit = function (fn, what) {
    const before = depth ? null : snap();
    const r = fn();
    if (before !== null && snap() !== before) pushUndo(before);
    refresh(what);
    return r;
  };
  /* external edits (AI crew): one undo step, full refresh */
  app.transact = function (label, fn) {
    const before = snap();
    let r;
    try { r = fn(app.proj); } catch (e) { app.proj = JSON.parse(before); setProject(app.proj, true); throw e; }
    HS.normalize(app.proj);
    const changed = snap() !== before;
    if (changed) pushUndo(before);
    afterLoad();
    return { changed, result: r };
  };
  function refresh(what) {
    if (app.engine) app.engine.sync();
    switch (what) {
      case 'pattern': UI.renderEditor(); UI.renderRack(); if (app.st.view === 'song') UI.renderSong(); break;
      case 'notes': UI.redrawNotes(); UI.renderRack(); if (UI.updEmpty) UI.updEmpty(); break;
      case 'device': UI.renderDevice(); UI.renderRack(); loadVox(); if (UI.updEmpty && app.st.view === 'pattern') UI.updEmpty(); break;
      case 'mix': UI.renderRack(); if (app.st.view === 'mixer') UI.renderMixer(); if (app.st.track === 'drums' && app.st.view === 'pattern') UI.renderEditor(); break;
      case 'song': UI.renderSong(); break;
      case 'top': renderTop(); break;
      default: renderAll();
    }
    if (app.st.left === 'browser' && HS.browser && (what === 'device' || what === 'pattern')) HS.browser.render();
  }
  function undo() {
    if (!app.undoS.length) return HS.toast('Nothing to undo');
    app.redoS.push(snap());
    app.proj = JSON.parse(app.undoS.pop());
    afterLoad();
    updUndo();
    dirty();
  }
  function redo() {
    if (!app.redoS.length) return HS.toast('Nothing to redo');
    app.undoS.push(snap());
    app.proj = JSON.parse(app.redoS.pop());
    afterLoad();
    updUndo();
    dirty();
  }
  app.undo = undo;
  function updUndo() {
    const u = $('#bUndo'), r = $('#bRedo');
    if (u) u.disabled = !app.undoS.length;
    if (r) r.disabled = !app.redoS.length;
  }
  function afterLoad() {
    if (app.engine) { app.engine.proj = app.proj; app.engine.sync(); }
    app.sel.clear();
    loadVox();
    renderAll();
  }
  function setProject(P, keepUndo) {
    if (!keepUndo) { app.undoS.push(snap()); app.redoS.length = 0; }
    app.proj = HS.normalize(P);
    if (app.tp && app.tp.playing) stop();
    afterLoad();
    updUndo();
    dirty();
  }
  app.setProject = setProject;

  /* ---------- vocal sample ---------- */
  let voxKey = '';
  function loadVox() {
    const S = app.proj.synths.vox;
    if (!S || typeof HS.voxBuffer !== 'function') return;
    const k = HS.voxKey ? HS.voxKey(S.sample) : '';
    if (k === voxKey && app.voxBuf) { if (app.engine && app.engine.setVox) app.engine.setVox(app.voxBuf); return; }
    voxKey = k;
    HS.voxBuffer(app.proj).then((b) => {
      app.voxBuf = b;
      if (app.engine && app.engine.setVox) app.engine.setVox(b);
      if (UI.drawVox) UI.drawVox();
    }).catch((e) => { console.warn('vocal sample', e); });
  }
  app.loadVox = loadVox;

  /* ---------- audio ---------- */
  function ensureAudio() {
    if (app.ctx) { if (app.ctx.state === 'suspended') app.ctx.resume(); return true; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) { HS.toast('This browser has no Web Audio support', 'err'); return false; }
    try { app.ctx = new AC({ latencyHint: 'interactive' }); } catch (e) { app.ctx = new AC(); }
    app.engine = new HS.Engine(app.ctx, app.proj, false);
    app.tp = new HS.Transport(app);
    voxKey = '';
    loadVox();
    const lat = ((app.ctx.baseLatency || 0) + (app.ctx.outputLatency || 0)) * 1000;
    $('#stAudio').textContent = (app.ctx.sampleRate / 1000).toFixed(1) + ' kHz' + (lat ? ' · ' + Math.round(lat) + ' ms' : '');
    initMidi();
    watchCapacity();
    return true;
  }
  app.ensureAudio = ensureAudio;
  app.playing = () => !!(app.tp && app.tp.playing);
  function play(fromG) {
    if (!ensureAudio()) return;
    app.tp.stop();
    app.tp.play(fromG);
    resetLoud();
    updTransport();
  }
  function stop() {
    if (app.tp) app.tp.stop();
    releaseAll();
    updTransport();
    UI.drumPlayhead && UI.drumPlayhead(-1);
    UI.prPlayhead && UI.prPlayhead(-1);
    UI.songPlayhead && UI.songPlayhead(null);
    $('#pos').textContent = app.proj.mode === 'song' ? (app.proj.arr.start + 1) + '.1.1' : '1.1.1';
  }
  app.play = () => play();
  app.stop = stop;
  function toggle() { if (app.playing()) stop(); else play(); }
  app.audition = function (id, vel) {
    if (!ensureAudio()) return;
    app.engine.drum(id, app.ctx.currentTime + 0.005, vel || 108);
  };
  app.preview = function (tr, p, v, dur) {
    if (!ensureAudio()) return;
    const t = app.ctx.currentTime + 0.005;
    app.engine.note(tr, p, t, t + (dur || 0.28), v || 100, false);
  };

  /* ---------- top bar ---------- */
  function renderTop() {
    const P = app.proj;
    $('#bpm').value = P.bpm;
    $('#swing').value = P.swing;
    $('#key').value = String(P.key);
    $('#scale').value = P.scale;
    $('#projName').value = P.name || 'Untitled';
    renderTag();
    const ms = $('#modeSw');
    ms.innerHTML = '';
    ms.append(HS.seg([['pattern', 'Pattern', 'Loop the selected pattern of each track'], ['song', 'Song', 'Play the arrangement from the Song view']], P.mode, (v) => {
      const was = app.playing();
      app.edit(() => (P.mode = v), 'top');
      if (was) play();
    }));
    updTransport();
  }
  function renderTag() {
    const P = app.proj;
    $('#tplTag').textContent = HS.NOTE_NAMES[P.key] + ' ' + P.scale + ' · ' + P.bpm + ' BPM · ' + P.arr.len + ' bars';
  }
  function updTransport() {
    const P = app.proj, pl = app.playing();
    const bp = $('#bPlay');
    bp.innerHTML = pl ? HS.icon.pause : HS.icon.play;
    bp.classList.toggle('on', pl);
    bp.setAttribute('aria-label', pl ? 'Stop' : 'Play');
    const tog = (el, on) => { el.classList.toggle('on', !!on); el.setAttribute('aria-pressed', on ? 'true' : 'false'); };
    tog($('#bLoop'), P.loopOn);
    tog($('#bMetro'), P.metro);
    tog($('#bRec'), app.rec);
  }
  function bindTop() {
    $('#bHome').innerHTML = HS.icon.home;
    $('#bStop').innerHTML = HS.icon.stop;
    $('#bRec').innerHTML = HS.icon.rec;
    $('#bLoop').innerHTML = HS.icon.loop;
    $('#bMetro').innerHTML = HS.icon.metro;
    $('#bUndo').innerHTML = HS.icon.undo;
    $('#bRedo').innerHTML = HS.icon.redo;
    $('#bHelp').innerHTML = HS.icon.help;
    $('#bPlay').onclick = toggle;
    $('#bStop').onclick = stop;
    $('#bHome').onclick = () => { const was = app.playing(); app.edit(() => (app.proj.arr.start = 0), 'song'); if (was) play(); else stop(); };
    $('#bRec').onclick = () => { app.rec = !app.rec; updTransport(); HS.toast(app.rec ? 'Recording armed: play the keyboard while the pattern runs' : 'Recording off'); };
    $('#bLoop').onclick = () => app.edit(() => (app.proj.loopOn = !app.proj.loopOn), 'top');
    $('#bMetro').onclick = () => app.edit(() => (app.proj.metro = !app.proj.metro), 'top');
    $('#bUndo').onclick = undo;
    $('#bRedo').onclick = redo;
    $('#bNew').onclick = newDialog;
    $('#bOpen').onclick = () => $('#fileIn').click();
    $('#bSave').onclick = saveProject;
    $('#bExport').onclick = exportDialog;
    $('#bHelp').onclick = helpDialog;
    $('#bCrew').onclick = () => showSide('crew');
    /* key + scale */
    const key = $('#key'), scale = $('#scale');
    HS.NOTE_NAMES.forEach((n, i) => key.append(h('option', { value: i, text: n })));
    Object.keys(HS.SCALES).forEach((s) => scale.append(h('option', { value: s, text: s })));
    key.onchange = () => app.edit(() => (app.proj.key = +key.value), 'pattern');
    scale.onchange = () => app.edit(() => (app.proj.scale = scale.value), 'pattern');
    /* numeric LCD fields: type, wheel, or drag vertically */
    const num = (el, min, max, apply) => {
      const set = (v) => { v = Math.round(Math.min(max, Math.max(min, v))); el.value = v; apply(v); };
      el.addEventListener('change', () => { app.begin(); set(+el.value || min); app.end(); });
      el.addEventListener('wheel', (e) => { e.preventDefault(); app.begin(); set(+el.value - Math.sign(e.deltaY)); app.end(); }, { passive: false });
      el.addEventListener('pointerdown', (e) => {
        if (document.activeElement === el) return;
        e.preventDefault();
        const y0 = e.clientY, v0 = +el.value;
        let moved = false;
        app.begin();
        const mv = (ev) => { const d = Math.round((y0 - ev.clientY) / 4); if (d) moved = true; set(v0 + d); };
        const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); app.end(); if (!moved) { el.focus(); el.select(); } };
        window.addEventListener('pointermove', mv);
        window.addEventListener('pointerup', up);
      });
    };
    num($('#bpm'), 60, 200, (v) => { app.proj.bpm = v; if (app.engine) app.engine.sync(); renderTag(); });
    num($('#swing'), 50, 75, (v) => { app.proj.swing = v; });
    $('#projName').addEventListener('change', (e) => app.edit(() => (app.proj.name = e.target.value.trim() || 'Untitled'), 'none'));
    $('#fileIn').addEventListener('change', openProject);
    /* views + side tabs */
    $$('.views [data-view]').forEach((b) => (b.onclick = () => showView(b.dataset.view)));
    $$('.side-tabs [data-side]').forEach((b) => (b.onclick = () => showSide(b.dataset.side)));
    $$('.left-tabs [data-left]').forEach((b) => (b.onclick = () => showLeft(b.dataset.left)));
    /* tap tempo: average of the last few intervals, resets after 2 s */
    let taps = [];
    $('#bTap').onclick = () => {
      const t = performance.now();
      if (taps.length && t - taps[taps.length - 1] > 2000) taps = [];
      taps.push(t);
      if (taps.length > 6) taps.shift();
      if (taps.length < 3) { HS.toast('Tap ' + (3 - taps.length) + ' more'); return; }
      let sum = 0;
      for (let i = 1; i < taps.length; i++) sum += taps[i] - taps[i - 1];
      const bpm = Math.round(Math.min(200, Math.max(60, 60000 / (sum / (taps.length - 1)))));
      if (bpm !== app.proj.bpm) app.edit(() => (app.proj.bpm = bpm), 'top');
    };
  }

  /* ---------- views ---------- */
  function showView(v) {
    app.st.view = v;
    app.saveUi();
    $$('.views [data-view]').forEach((b) => b.setAttribute('aria-selected', b.dataset.view === v ? 'true' : 'false'));
    $('#vPattern').hidden = v !== 'pattern';
    $('#vSong').hidden = v !== 'song';
    $('#vMixer').hidden = v !== 'mixer';
    if (v === 'pattern') UI.renderEditor();
    else if (v === 'song') UI.renderSong();
    else UI.renderMixer();
  }
  function showSide(s) {
    app.st.side = s;
    app.saveUi();
    $$('.side-tabs [data-side]').forEach((b) => b.setAttribute('aria-selected', b.dataset.side === s ? 'true' : 'false'));
    $('#device').hidden = s !== 'device';
    $('#crew').hidden = s !== 'crew';
    $('#bCrew').classList.toggle('on', s === 'crew');
    if (s === 'device') UI.renderDevice();
    else if (HS.crew) HS.crew.render();
  }
  function showLeft(l) {
    app.st.left = l;
    app.saveUi();
    $$('.left-tabs [data-left]').forEach((b) => b.setAttribute('aria-selected', b.dataset.left === l ? 'true' : 'false'));
    $('#rack').hidden = l !== 'tracks';
    $('#browser').hidden = l !== 'browser';
    if (l === 'browser' && HS.browser) HS.browser.render();
  }
  app.showSide = showSide;
  app.showView = showView;
  app.showLeft = showLeft;
  app.newProject = function (opts) {
    if (app.playing()) stop();
    setProject(HS.newProject(opts));
    app.st.view = 'pattern'; app.st.track = 'drums'; app.st.voice = 'kick'; app.st.side = 'device';
    app.saveUi();
    renderAll();
    HS.toast('New project “' + app.proj.name + '”: start with a beat', 'ok');
  };
  function renderAll() {
    renderTop();
    UI.renderRack();
    showLeft(app.st.left || 'tracks');
    showView(app.st.view);
    showSide(app.st.side);
    updUndo();
  }
  app.renderAll = renderAll;
  app.selectTrack = function (tr) {
    if (app.st.track !== tr) app.sel.clear();
    app.st.track = tr;
    app.saveUi();
    UI.renderRack();
    if (app.st.view !== 'pattern') showView('pattern');
    else UI.renderEditor();
    if (app.st.side === 'device') UI.renderDevice();
  };
  app.pasteNotes = function (whole) {
    const c = app.clip;
    if (!c || c.kind !== 'notes') return HS.toast('Copy some notes first');
    const tr = app.st.track;
    if (tr === 'drums') return HS.toast('Select a synth or vocal track to paste notes');
    const P = app.proj, pat = P.synths[tr].pats[P.sel.slot[tr]];
    app.edit(() => {
      if (whole && c.len) pat.len = Math.max(pat.len, c.len);
      const add = HS.clone(c.data);
      if (whole) pat.n = add;
      else pat.n = pat.n.concat(add);
      app.sel.clear();
      add.forEach((n) => app.sel.add(n));
    }, 'pattern');
  };

  /* ---------- live keyboard + recording ---------- */
  const KEYS = 'awsedftgyhujkolp;';
  const held = new Map();
  function noteOn(id, p, vel) {
    if (!ensureAudio()) return;
    const tr = app.st.track, E = app.engine, t = app.ctx.currentTime + 0.003;
    if (tr === 'drums') {
      const d = typeof p === 'string' ? p : HS.DRUMS[p];
      E.drum(d, t, vel);
      if (app.rec && app.playing()) recDrum(d, vel);
      return;
    }
    let v = null;
    const inst = E.inst && E.inst[tr];
    if (inst && inst.start) { try { v = inst.start(p, t, vel, false); } catch (e) { v = null; } }
    else E.note(tr, p, t, t + 0.4, vel, false);
    held.set(id, { v, p, tr, g: app.rec && app.playing() ? recStep() : null, vel });
  }
  function noteOff(id) {
    const n = held.get(id);
    if (!n) return;
    held.delete(id);
    const t = app.ctx.currentTime + 0.002;
    if (n.v && n.v.release) n.v.release(t);
    if (n.g != null) recNote(n);
  }
  function releaseAll() { for (const id of Array.from(held.keys())) noteOff(id); }
  /* nearest step of the selected track's own pattern */
  function recStep() {
    const cur = app.tp.current();
    if (!cur) return null;
    const P = app.proj, tr = app.st.track;
    const sd = 15 / P.bpm, ahead = (app.ctx.currentTime - cur.t) / sd;
    const ps = cur.pos[tr];
    if (ps == null || ps < 0) return null;
    return { ps: ps + (ahead > 0.5 ? 1 : 0), at: app.ctx.currentTime, g: cur.g };
  }
  function recDrum(id, vel) {
    const s = recStep();
    if (!s) return;
    const P = app.proj, pat = P.drums.pats[P.sel.slot.drums], ps = s.ps % pat.len;
    app.edit(() => { pat.d[id].v[ps] = vel > 110 ? 124 : 100; pat.d[id].p[ps] = 100; }, 'none');
    if (app.st.view === 'pattern') UI.renderEditor();
  }
  function recNote(n) {
    const P = app.proj, pat = P.synths[n.tr].pats[P.sel.slot[n.tr]], sd = 15 / P.bpm;
    const s = n.g.ps % pat.len, l = Math.max(1, Math.round((app.ctx.currentTime - n.g.at) / sd));
    app.edit(() => {
      pat.n = pat.n.filter((x) => !(x.s === s && x.p === n.p));
      pat.n.push({ s, l: Math.min(l, pat.len - s), p: n.p, v: n.vel });
    }, 'none');
    if (app.st.view === 'pattern' && app.st.track === n.tr) UI.redrawNotes();
    UI.renderRack();
  }
  function isField(el) { return el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)); }
  function bindKeys() {
    document.addEventListener('keydown', (e) => {
      if (!$('#modal').hidden) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && (e.key === 'z' || e.key === 'Z')) { if (isField(e.target) && e.target.type !== 'number') return; e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
      if (mod && (e.key === 'y' || e.key === 'Y')) { e.preventDefault(); redo(); return; }
      if (mod && (e.key === 's' || e.key === 'S')) { e.preventDefault(); saveProject(); return; }
      if (isField(e.target) || mod || e.altKey) return;
      if (e.code === 'Space') { e.preventDefault(); toggle(); return; }
      if (e.repeat) { if (KEYS.includes(e.key.toLowerCase())) e.preventDefault(); return; }
      const k = e.key.toLowerCase();
      const tr = app.st.track;
      if (k === 'r' && !e.shiftKey) { $('#bRec').click(); return; }
      if (/^[1-8]$/.test(k)) { app.edit(() => (app.proj.sel.slot[tr] = +k - 1), 'pattern'); if (app.st.view !== 'pattern') showView('pattern'); return; }
      if ((k === 'z' || k === 'x') && tr !== 'drums') {
        app.st.oct[tr] = Math.max(0, Math.min(7, app.st.oct[tr] + (k === 'z' ? -1 : 1)));
        app.saveUi();
        HS.toast(HS.SYNTH_NAMES[tr] + ' keyboard octave ' + app.st.oct[tr]);
        return;
      }
      const i = KEYS.indexOf(k);
      if (i < 0) return;
      e.preventDefault();
      if (held.has('k' + k)) return;
      if (tr === 'drums') { const di = 'asdfghjkl;'.indexOf(k); if (di >= 0) noteOn('k' + k, HS.DRUMS[di], e.shiftKey ? 124 : 100); return; }
      noteOn('k' + k, 12 * (app.st.oct[tr] + 1) + i, e.shiftKey ? 124 : 100);
    });
    document.addEventListener('keyup', (e) => {
      const k = e.key.toLowerCase();
      if (held.has('k' + k)) noteOff('k' + k);
    });
    window.addEventListener('blur', releaseAll);
  }
  /* MIDI controllers (where the browser allows it) */
  let midiTried = false;
  function initMidi() {
    if (midiTried || !navigator.requestMIDIAccess) return;
    midiTried = true;
    navigator.requestMIDIAccess().then((acc) => {
      const hook = () => {
        const names = [];
        acc.inputs.forEach((inp) => {
          names.push(inp.name);
          inp.onmidimessage = (m) => {
            const [s, d1, d2] = m.data, cmd = s & 0xf0;
            if (cmd === 0x90 && d2 > 0) noteOn('m' + d1, app.st.track === 'drums' ? HS.DRUMS[(d1 - 36 + 120) % HS.DRUMS.length] : d1, d2);
            else if (cmd === 0x80 || (cmd === 0x90 && d2 === 0)) noteOff('m' + d1);
          };
        });
        $('#stMidi').textContent = names.length ? 'MIDI · ' + names[0] + (names.length > 1 ? ' +' + (names.length - 1) : '') : '';
      };
      hook();
      acc.onstatechange = hook;
    }).catch(() => {});
  }

  /* ---------- meters, loudness, spectrum, playheads ---------- */
  const tdBuf = new Float32Array(1024), chBuf = new Float32Array(512), kBufL = new Float32Array(2048), kBufR = new Float32Array(2048);
  let specBins = null, lastG = -1, holdM = { l: 0, r: 0 }, specCol = '', specColT = 0;
  const chHold = {}, ledUntil = {}, corrR = new Float32Array(1024);
  const peakDb = (an, buf) => { an.getFloatTimeDomainData(buf); let pk = 0, s = 0; for (let i = 0; i < buf.length; i++) { const a = Math.abs(buf[i]); if (a > pk) pk = a; s += buf[i] * buf[i]; } return [20 * Math.log10(pk || 1e-9), 10 * Math.log10(s / buf.length || 1e-12)]; };
  /* BS.1770-style loudness from the K-weighted taps: 100 ms slices, 400 ms momentary, 3 s short-term, gated integrated */
  const L = { slices: [], acc: 0, n: 0, sliceT: 0, blocks: [], st: [], peak: -Infinity, corr: 1, lastT: 0 };
  function resetLoud() { L.slices = []; L.acc = 0; L.n = 0; L.blocks = []; L.st = []; L.peak = -Infinity; L.sliceT = 0; }
  const lufs = (ms) => (ms > 0 ? -0.691 + 10 * Math.log10(ms) : -Infinity);
  const mean = (a, n) => { const k = Math.min(n, a.length); if (!k) return 0; let s = 0; for (let i = a.length - k; i < a.length; i++) s += a[i]; return s / k; };
  function loudness(M, now) {
    const dt = L.lastT ? now - L.lastT : 0;
    L.lastT = now;
    if (!(dt > 0) || dt > 0.25) return;
    const sr = app.ctx.sampleRate, n = Math.min(2048, Math.round(dt * sr));
    M.kL.getFloatTimeDomainData(kBufL); M.kR.getFloatTimeDomainData(kBufR);
    let s = 0;
    for (let i = 2048 - n; i < 2048; i++) s += kBufL[i] * kBufL[i] + kBufR[i] * kBufR[i];
    L.acc += s; L.n += n;
    L.sliceT += dt;
    while (L.sliceT >= 0.1) {
      L.sliceT -= 0.1;
      L.slices.push(L.n ? L.acc / L.n : 0); L.acc = 0; L.n = 0;
      if (L.slices.length > 30) L.slices.shift();
      if (app.playing()) {
        const m = mean(L.slices, 4);
        if (lufs(m) > -70) L.blocks.push(m);
        if (L.blocks.length > 36000) L.blocks.shift();
        if (L.slices.length >= 30) { const st = lufs(mean(L.slices, 30)); if (st > -70) L.st.push(st); }
      }
    }
  }
  function integrated() {
    if (!L.blocks.length) return -Infinity;
    const ug = L.blocks.reduce((a, b) => a + b, 0) / L.blocks.length, gate = lufs(ug) - 10;
    let s = 0, k = 0;
    for (const b of L.blocks) if (lufs(b) > gate) { s += b; k++; }
    return k ? lufs(s / k) : -Infinity;
  }
  function lra() {
    if (L.st.length < 20) return null;
    const abs = L.st.filter((v) => v > -70);
    const ig = 10 * Math.log10(abs.reduce((a, v) => a + Math.pow(10, v / 10), 0) / abs.length) - 20;
    const g = abs.filter((v) => v > ig).sort((a, b) => a - b);
    if (g.length < 10) return null;
    return g[Math.floor(g.length * 0.95) - 1] - g[Math.floor(g.length * 0.1)];
  }
  const fmtL = (v) => (isFinite(v) && v > -70 ? v.toFixed(1) : '—');
  const fmtClock = (s) => Math.floor(s / 60) + ':' + (s % 60).toFixed(3).padStart(6, '0');
  /* load meter: audio render capacity where the browser reports it, else main-thread work per frame */
  let cpuEma = 0, audioLoad = -1, lastFt = 0, cpuShown = 0;
  function watchCapacity() {
    try {
      const rc = app.ctx && app.ctx.renderCapacity;
      if (!rc) return;
      rc.addEventListener('update', (e) => (audioLoad = e.averageLoad));
      rc.start({ updateInterval: 0.5 });
    } catch (e) { /* not supported */ }
  }
  app.watchCapacity = watchCapacity;
  let clockStopped = '';
  function frame() {
    requestAnimationFrame(frame);
    const t0 = performance.now();
    const E = app.engine;
    if (!E || !app.ctx) return;
    const now = app.ctx.currentTime, P = app.proj;
    /* transport position + playheads */
    const cur = app.playing() && app.tp.current();
    if (cur && cur.g !== lastG) {
      lastG = cur.g;
      const g = cur.g;
      $('#pos').textContent = (cur.mode === 'song' ? (g >> 4) + 1 : ((g >> 4) % 4) + 1) + '.' + (((g & 15) >> 2) + 1) + '.' + ((g & 3) + 1);
      $('#clock').textContent = fmtClock((g * 15) / P.bpm);
      clockStopped = '';
      const tr = app.st.track;
      if (app.st.view === 'pattern') {
        if (tr === 'drums') UI.drumPlayhead(cur.pos.drums);
        else UI.prPlayhead(cur.pos[tr]);
      } else if (app.st.view === 'song') UI.songPlayhead(cur.mode === 'song' ? g : null);
      for (const t of HS.TRACKS) if (cur.pos.hit && cur.pos.hit[t]) ledUntil[t] = now + 0.09;
    } else if (!cur) {
      const key = P.mode + P.arr.start + ':' + P.bpm;
      if (clockStopped !== key) {
        clockStopped = key; lastG = -1;
        const g0 = P.mode === 'song' ? P.arr.start * 16 : 0;
        $('#pos').textContent = (P.mode === 'song' ? P.arr.start + 1 : 1) + '.1.1';
        $('#clock').textContent = fmtClock((g0 * 15) / P.bpm);
      }
    }
    for (const t of HS.TRACKS) {
      const led = document.getElementById('led-' + t);
      if (led) led.classList.toggle('on', (ledUntil[t] || 0) > now);
    }
    /* master meters + loudness */
    const M = E.M;
    if (M && M.aL) {
      const [pl] = peakDb(M.aL, tdBuf), [pr] = peakDb(M.aR, tdBuf);
      const lp = HS.meterPos(pl), rp = HS.meterPos(pr);
      holdM.l = Math.max(lp, holdM.l - 0.006); holdM.r = Math.max(rp, holdM.r - 0.006);
      const tm = $('#topMeter');
      tm.children[0].style.setProperty('--v', lp.toFixed(3));
      tm.children[1].style.setProperty('--v', rp.toFixed(3));
      tm.classList.toggle('clip', pl > -0.1 || pr > -0.1);
      if (app.playing()) L.peak = Math.max(L.peak, pl, pr);
      if (M.kL) loudness(M, now);
      const st = lufs(mean(L.slices, 30));
      $('#lufs').textContent = (st > -70 ? st.toFixed(1) : '−∞') + ' LUFS';
      if (UI.mx && UI.mx.meters && UI.mx.meters.master && app.st.view === 'mixer') UI.mx.meters.master.meter(lp, rp, Math.max(holdM.l, holdM.r));
    }
    if (M && M.ana) drawSpec(M.ana);
    /* channel meters + analyzer */
    if (app.st.view === 'mixer' && UI.mx && UI.mx.meters) {
      for (const id of HS.CHANNELS) {
        const m = UI.mx.meters[id], ch = E.ch[id];
        if (!m || !ch || !ch.ana) continue;
        const p = HS.meterPos(peakDb(ch.ana, chBuf)[0]);
        chHold[id] = Math.max(p, (chHold[id] || 0) - 0.006);
        m.meter(p, p, chHold[id]);
      }
      const gr = $('#grText');
      if (gr && M.lim) gr.textContent = 'GR ' + Math.abs((M.lim.reduction || 0) + (M.comp ? M.comp.reduction || 0 : 0)).toFixed(1) + ' dB';
      if (UI.mx.an && UI.drawAnalyzer) {
        UI.drawAnalyzer(M, app.ctx.sampleRate);
        /* correlation from the same buffers the goniometer read */
        let lr = 0, ll = 0, rr = 0;
        M.aL.getFloatTimeDomainData(tdBuf);
        const bR = corrR; M.aR.getFloatTimeDomainData(bR);
        for (let i = 0; i < 1024; i++) { lr += tdBuf[i] * bR[i]; ll += tdBuf[i] * tdBuf[i]; rr += bR[i] * bR[i]; }
        const c = ll > 1e-9 && rr > 1e-9 ? lr / Math.sqrt(ll * rr) : 1;
        L.corr += (c - L.corr) * 0.08;
        UI.mx.an.corr.style.setProperty('--v', ((L.corr + 1) / 2).toFixed(3));
        if (!UI.mx.an.t || t0 - UI.mx.an.t > 120) {
          UI.mx.an.t = t0;
          const I = integrated(), R = lra();
          $('#luM').textContent = fmtL(lufs(mean(L.slices, 4)));
          $('#luS').textContent = fmtL(lufs(mean(L.slices, 30)));
          $('#luI').textContent = fmtL(I);
          $('#luR').textContent = R == null ? '—' : R.toFixed(1);
          $('#luP').textContent = isFinite(L.peak) ? L.peak.toFixed(1) : '—';
          $('#luC').textContent = isFinite(L.peak) && isFinite(I) ? (L.peak - I).toFixed(1) : '—';
        }
      }
    }
    /* load */
    const work = performance.now() - t0, dt = lastFt ? t0 - lastFt : 16.7;
    lastFt = t0;
    if (dt > 0 && dt < 500) cpuEma += (Math.min(1, work / dt) - cpuEma) * 0.05;
    if (t0 - cpuShown > 400) {
      cpuShown = t0;
      const load = Math.max(audioLoad >= 0 ? audioLoad : 0, cpuEma), pct = Math.round(load * 100);
      const cpu = $('#cpu');
      cpu.style.setProperty('--v', Math.min(1, load).toFixed(3));
      cpu.classList.toggle('hot', load > 0.7);
      cpu.lastElementChild.textContent = 'CPU ' + pct + '%';
      $('#stCpu').textContent = (audioLoad >= 0 ? 'DSP ' + Math.round(audioLoad * 100) + '% · ' : '') + 'UI ' + Math.round(cpuEma * 100) + '%';
    }
  }
  function drawSpec(an) {
    const cv = $('#topSpec');
    const w = cv.clientWidth, hh = cv.clientHeight;
    if (!w) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(hh * dpr); }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, hh);
    if (!specBins || specBins.length !== an.frequencyBinCount) specBins = new Uint8Array(an.frequencyBinCount);
    an.getByteFrequencyData(specBins);
    const t = performance.now();
    if (!specCol || t - specColT > 2000) { specCol = getComputedStyle(cv).color || '#8d9199'; specColT = t; }
    const sr = app.ctx.sampleRate, N = specBins.length, bars = Math.floor(w / 2);
    g.fillStyle = specCol;
    for (let i = 0; i < bars; i++) {
      const f0 = 30 * Math.pow(16000 / 30, i / bars), f1 = 30 * Math.pow(16000 / 30, (i + 1) / bars);
      const b0 = Math.floor((f0 / (sr / 2)) * N), b1 = Math.max(b0 + 1, Math.floor((f1 / (sr / 2)) * N));
      let m = 0;
      for (let b = b0; b < b1 && b < N; b++) m = Math.max(m, specBins[b]);
      const v = Math.pow(m / 255, 1.6);
      g.globalAlpha = 0.35 + 0.65 * v;
      g.fillRect(i * 2, hh - v * hh, 1, v * hh);
    }
    g.globalAlpha = 1;
  }

  /* ---------- hints ---------- */
  function bindHints() {
    const tip = $('#hint'), msg = $('#stMsg');
    let tm = null, cur = null;
    document.addEventListener('pointerover', (e) => {
      const el = e.target.closest && e.target.closest('[data-hint]');
      if (el === cur) return;
      cur = el;
      clearTimeout(tm);
      tip.hidden = true;
      if (!el) { msg.textContent = app.playing() ? 'Playing' : 'Ready'; return; }
      msg.textContent = el.dataset.hint;
      tm = setTimeout(() => {
        if (!cur || !cur.isConnected) return;
        tip.textContent = cur.dataset.hint;
        tip.hidden = false;
        const r = cur.getBoundingClientRect(), tw = tip.offsetWidth, th = tip.offsetHeight;
        let x = Math.min(window.innerWidth - tw - 8, Math.max(8, r.left + r.width / 2 - tw / 2));
        let y = r.bottom + 8;
        if (y + th > window.innerHeight - 8) y = r.top - th - 8;
        tip.style.left = x + 'px';
        tip.style.top = y + 'px';
      }, 550);
    });
    document.addEventListener('pointerdown', () => { clearTimeout(tm); tip.hidden = true; }, true);
  }

  /* ---------- dialogs ---------- */
  function newDialog() {
    const P = app.proj;
    const row = (label, el, hint) => h('div', { class: 'np-row', 'data-hint': hint || '' }, h('label', {}, h('span', { text: label }), el));
    const name = h('input', { type: 'text', value: 'Untitled', maxlength: 80, spellcheck: 'false', 'aria-label': 'Project name' });
    const bpm = h('input', { type: 'number', min: 60, max: 200, step: 1, value: P.bpm || 124, 'aria-label': 'Tempo' });
    const key = h('select', { 'aria-label': 'Key' });
    HS.NOTE_NAMES.forEach((n, i) => key.append(h('option', { value: i, text: n })));
    key.value = String(P.key);
    const scale = h('select', { 'aria-label': 'Scale' });
    Object.keys(HS.SCALES).forEach((sc) => scale.append(h('option', { value: sc, text: sc })));
    scale.value = P.scale;
    const swing = h('input', { type: 'number', min: 50, max: 75, step: 1, value: 54, 'aria-label': 'Swing' });
    const bars = h('select', { 'aria-label': 'Song length' });
    [16, 32, 48, 64, 96, 128].forEach((n) => bars.append(h('option', { value: n, text: n + ' bars' })));
    bars.value = '64';
    let close;
    const form = h('form', { class: 'np-form' },
      row('Name', name),
      h('div', { class: 'np-grid' },
        row('Tempo (BPM)', bpm, 'House usually sits between 118 and 130 BPM'),
        row('Swing %', swing, '50 is straight; 54 to 58 gives a classic house shuffle'),
        row('Key', key), row('Scale', scale, 'The piano roll highlights and locks to this scale'),
        row('Length', bars, 'You can change the song length later in the Song view')),
      h('p', { class: 'note', text: 'Everything starts empty: blank patterns, an empty arrangement, plain Init sounds and no vocal sample. Your current project stays in Undo.' }),
      h('div', { class: 'np-actions' },
        h('button', { type: 'button', class: 'tb', text: 'Cancel', onclick: () => close() }),
        h('button', { type: 'submit', class: 'tb pri', text: 'Create project' })));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      close();
      app.newProject({ name: name.value.trim() || 'Untitled', bpm: +bpm.value, swing: +swing.value, key: +key.value, scale: scale.value, bars: +bars.value });
    });
    close = HS.dialog('New project', form);
    setTimeout(() => { name.focus(); name.select(); }, 30);
  }
  function fileBase() { return (app.proj.name || 'warehouse').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'warehouse'; }
  async function saveProject() {
    const blob = new Blob([JSON.stringify(app.proj)], { type: 'application/json' });
    try {
      const nm = await HS.saveFile(fileBase() + '.warehouse.json', blob);
      if (nm) HS.toast('Saved ' + nm, 'ok');
    } catch (e) { HS.toast(e.message || 'Could not save', 'err'); }
  }
  function openProject(e) {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    f.text().then((t) => {
      const P = JSON.parse(t);
      if (!P || !P.drums || !P.synths) throw new Error('Not a Warehouse project');
      setProject(P);
      HS.toast('Opened ' + f.name, 'ok');
    }).catch((err) => HS.toast('Could not open: ' + (err.message || err), 'err'));
  }
  function helpDialog() {
    const rows = [
      ['Space', 'Play / stop'], ['A W S E D F T G Y H U J K', 'Play notes on the selected track (drums: A S D F G H J K L ;)'],
      ['Shift + key', 'Accent (louder) note'], ['Z / X', 'Keyboard octave down / up'], ['1 – 8', 'Select pattern A–H on the selected track'],
      ['R', 'Arm recording, then play along while the pattern runs'], ['Ctrl+Z / Ctrl+Shift+Z', 'Undo / redo'], ['Ctrl+S', 'Save project file'],
      ['Piano roll: drag', 'Draw a note; drag a note to move it, its right edge to resize'], ['Piano roll: Shift-drag', 'Select several notes'],
      ['Piano roll: Alt-click', 'Toggle a slide (glide) into the note'], ['Right-click / double-click', 'Delete a note or step'],
      ['Song: drag a lane', 'Paint the brush pattern into bars; right-drag erases'], ['Song: ruler', 'Click to set the start, drag to set the loop']
    ];
    const grid = h('dl', { class: 'help-grid' });
    rows.forEach(([k, v]) => grid.append(h('dt', {}, ...k.split(' / ').flatMap((p, i) => (i ? [' / ', h('kbd', { text: p })] : [h('kbd', { text: p })]))), h('dd', { text: v })));
    HS.dialog('Warehouse — quick guide', h('div', {},
      h('p', { class: 'note', text: 'Build loops in the Pattern view (8 patterns per track; start a drum pattern from scratch or from Browser → Beats), arrange them in Song, balance in Mixer, then Export a WAV. The AI Crew panel has eight Claude agents: five studio agents that write and arrange, and three tech agents for the sound board, sound design and mastering. Every AI change is one Undo step.' }),
      grid), { wide: true });
  }

  /* ---------- export ---------- */
  function exportDialog() {
    const P = app.proj;
    let kind = 'song';
    const opts = [
      ['song', 'Full song', 'The whole arrangement (' + P.arr.len + ' bars) as a mastered stereo WAV'],
      ['loop', 'Loop range', 'Bars ' + (P.arr.loop[0] + 1) + '–' + P.arr.loop[1] + ' of the song'],
      ['pattern', 'Pattern loop', 'The selected patterns, 4 times round, as a WAV'],
      ['stems', 'Stems', 'One WAV per instrument group (drums, bass, keys, pad, lead, vocal, FX) in a zip'],
      ['midi', 'MIDI', 'Notes and drums as a Standard MIDI File, one track per instrument']
    ];
    const grid = h('div', { class: 'ex-grid' });
    opts.forEach(([k, b, s]) => grid.append(h('label', { class: 'ex-opt' },
      h('input', { type: 'radio', name: 'exk', value: k, checked: k === kind, onchange: () => (kind = k) }), h('b', { text: b }), h('span', { text: s }))));
    const bits = HS.select([[24, '24-bit WAV'], [16, '16-bit WAV (dithered)']], 24, () => {}, { 'aria-label': 'Bit depth' });
    const rate = HS.select([[44100, '44.1 kHz'], [48000, '48 kHz']], 44100, () => {}, { 'aria-label': 'Sample rate' });
    const bar = h('i', { style: 'width:0%' }), prog = h('div', { class: 'prog', hidden: true }, bar);
    const out = h('p', { class: 'note' });
    const go = h('button', { class: 'primary', text: 'Export' });
    go.onclick = async () => {
      go.disabled = true;
      prog.hidden = false;
      out.textContent = 'Rendering…';
      try { await runExport(kind, +bits.value, +rate.value, (f) => (bar.style.width = (f * 100).toFixed(1) + '%'), out); }
      catch (e) { console.error(e); out.textContent = 'Export failed: ' + (e.message || e); }
      go.disabled = false;
    };
    HS.dialog('Export', h('div', {}, grid, h('div', { class: 'row form' }, h('label', {}, h('span', { text: 'Format' }), bits), h('label', {}, h('span', { text: 'Rate' }), rate)), prog, out, h('div', { class: 'row' }, go)), { wide: true });
  }
  async function toU8(blob) { return new Uint8Array(await blob.arrayBuffer()); }
  async function runExport(kind, bits, sr, onP, out) {
    const P = JSON.parse(JSON.stringify(app.proj)), base = fileBase();
    const songOpt = { mode: 'song', from: 0, bars: P.arr.len, sr };
    let name, blob, stats = '';
    if (kind === 'midi') {
      blob = P.mode === 'song' ? HS.encodeMIDI(P, 'song', 0, P.arr.len) : HS.encodeMIDI(P, 'pattern', 0, 4);
      name = base + '.mid';
      onP(1);
    } else if (kind === 'stems') {
      const groups = [['drums', HS.DRUMS], ['bass', ['bass']], ['keys', ['keys']], ['pad', ['pad']], ['lead', ['lead']], ['vocal', ['vox']], ['fx', ['fx']]].filter((g) => g[1].every((c) => P.mixer[c]));
      const files = [];
      for (let i = 0; i < groups.length; i++) {
        const Q = JSON.parse(JSON.stringify(P));
        for (const c of HS.CHANNELS) { Q.mixer[c].solo = groups[i][1].includes(c); if (Q.mixer[c].solo) Q.mixer[c].mute = false; }
        out.textContent = 'Rendering stem ' + (i + 1) + ' of ' + groups.length + ': ' + groups[i][0] + '…';
        const buf = await HS.render(Q, songOpt, (f) => onP((i + f) / groups.length));
        files.push({ name: base + '-' + groups[i][0] + '.wav', data: await toU8(HS.encodeWAV(buf, bits)) });
      }
      blob = HS.zip(files);
      name = base + '-stems.zip';
    } else {
      let opt = songOpt;
      if (kind === 'loop') opt = { mode: 'song', from: P.arr.loop[0], bars: P.arr.loop[1] - P.arr.loop[0], sr };
      if (kind === 'pattern') {
        const len = Math.max(...HS.TRACKS.map((t) => HS.getPat(P, t, P.sel.slot[t]).len));
        opt = { mode: 'pattern', bars: Math.max(1, Math.ceil(len / 16)) * 4, sr, tail: 2.5 };
      }
      const buf = await HS.render(P, opt, onP);
      const a = HS.analyze(buf);
      stats = ' · peak ' + F.db(a.peak) + ' dBFS · RMS ' + F.db(a.rms) + ' dB · ' + a.secs.toFixed(1) + ' s';
      blob = HS.encodeWAV(buf, bits);
      name = base + (kind === 'pattern' ? '-loop' : kind === 'loop' ? '-section' : '') + '.wav';
    }
    const saved = await HS.saveFile(name, blob);
    out.textContent = saved ? 'Saved ' + saved + stats : 'Download was cancelled' + stats;
    if (saved) HS.toast('Exported ' + saved, 'ok');
  }

  /* ---------- boot ---------- */
  function boot() {
    let P = loadJSON(LS_P);
    try { P = P ? HS.normalize(P) : null; } catch (e) { P = null; }
    app.proj = P || HS.newProject();
    const st = loadJSON(LS_U) || {};
    app.st = Object.assign({}, UI_DEF, st, { oct: Object.assign({}, UI_DEF.oct, st.oct) });
    if (!HS.TRACKS.includes(app.st.track)) app.st.track = 'drums';
    if (!HS.DRUMS.includes(app.st.voice)) app.st.voice = 'kick';
    bindTop();
    UI.bindRack();
    bindKeys();
    bindHints();
    if (HS.crew) HS.crew.init();
    renderAll();
    loadVox();
    /* audio starts on the first gesture (browser autoplay rules) */
    const wake = () => { ensureAudio(); window.removeEventListener('pointerdown', wake, true); window.removeEventListener('keydown', wake, true); };
    window.addEventListener('pointerdown', wake, true);
    window.addEventListener('keydown', wake, true);
    requestAnimationFrame(frame);
    $('#stAudio').textContent = 'Audio starts on first click';
    window.addEventListener('beforeunload', () => saveJSON(LS_P, app.proj));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
