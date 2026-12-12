/* Warehouse — browser: house beats and fills, drum kits, synth sounds, vocal library and playback modes */
(function () {
  'use strict';
  const HS = window.HS, h = HS.h, $ = HS.$;
  const A = () => HS.app;

  const CATS = [['all', 'All'], ['beat', 'Beats'], ['kit', 'Kits'], ['syn', 'Synths'], ['vox', 'Vocals']];
  const W = { sawtooth: 'SAW', square: 'SQR', sine: 'SIN', triangle: 'TRI', pulse: 'PLS', fm: 'FM', organ: 'ORG', supersaw: 'SSW', noise: 'NSE' };
  const st = { cat: 'all', q: '', beat: null };

  /* every loadable thing as a flat list of entries */
  function entries() {
    const P = A().proj, out = [], live = liveBeat();
    for (const g of HS.GROOVES || []) {
      const bars = g.len / 16;
      out.push({ cat: 'beat', pre: 'Beats', grp: g.grp, tr: 'drums', name: g.name, tag: (g.grp === 'Fills & builds' ? '' : g.bpm + ' · ') + bars + (bars > 1 ? ' BARS' : ' BAR'), c: HS.COLORS.drums,
        on: live === g.id, hint: g.d + (g.grp === 'Fills & builds' ? ' ' : ' ' + g.bpm + ' BPM, ' + g.swing + '% swing. ') + 'Loads into an empty drum pattern and plays.', load: () => loadBeat(g) });
    }
    for (const key of Object.keys(HS.KITS)) {
      out.push({ cat: 'kit', grp: 'Drum kits', tr: 'drums', name: HS.KITS[key].name, tag: HS.DRUMS.length + ' PCS', c: HS.COLORS.drums,
        on: P.kitName === key, hint: 'Load all ten drum voices', load: () => loadKit(key) });
    }
    for (const tr of ['bass', 'keys', 'pad', 'lead']) {
      const list = (HS.PRESETS && HS.PRESETS[tr]) || {};
      for (const n of Object.keys(list)) {
        const p = list[n], tags = [W[p.w1] || (p.w1 || '').slice(0, 3).toUpperCase()];
        if (p.uni > 1) tags.push('×' + p.uni);
        if (p.mono) tags.push('MONO');
        out.push({ cat: 'syn', grp: HS.SYNTH_NAMES[tr], tr, name: n, tag: tags.join(' '), c: HS.COLORS[tr],
          on: P.synths[tr] && P.synths[tr].preset === n, hint: 'Load onto ' + HS.SYNTH_NAMES[tr] + ' and preview', load: () => loadSynth(tr, n) });
      }
    }
    const VS = P.synths.vox && P.synths.vox.sample;
    const GRP = { phrase: 'Vocal phrases', shout: 'Vocal shouts', vowel: 'Vocal vowels', count: 'Vocal counts' };
    const ORD = ['phrase', 'shout', 'vowel', 'count'];
    const lib = (HS.VOX_LIB || []).slice().sort((x, y) => {
      const tx = ORD.indexOf((x.tags && x.tags[0]) || 'phrase'), ty = ORD.indexOf((y.tags && y.tags[0]) || 'phrase');
      return tx - ty || x.name.localeCompare(y.name) || (x.voice || '').localeCompare(y.voice || '');
    });
    for (const v of lib) {
      const t = (v.tags && v.tags[0]) || 'phrase', short = (v.voice || '').replace(/^Voice\s*/, '').replace(/[()]/g, '').trim();
      out.push({ cat: 'vox', grp: GRP[t] || 'Vocal library', tr: 'vox', name: v.name, tag: short, c: HS.COLORS.vox,
        on: !!(VS && VS.src === 'lib' && VS.id === v.id), hint: 'Free vocal sample (' + (v.voice || 'voice') + '): loads into the vocal sampler and plays', load: () => loadLib(v.id) });
    }
    for (const k of HS.VOX_KINDS || []) {
      out.push({ cat: 'vox', grp: 'Synth vox (formant)', tr: 'vox', name: k.name.replace(/ \(gen\)$/, ''), tag: 'SYN', c: HS.COLORS.vox,
        on: !!(VS && VS.src === 'gen' && VS.kind === k.id), hint: 'Formant-synthesized phrase, loads into the vocal sampler', load: () => loadPhrase(k.id) });
    }
    if (VS && (VS.src === 'file' || VS.src === 'mic')) out.push({ cat: 'vox', grp: 'Your audio', tr: 'vox', name: VS.name || 'Imported audio', tag: VS.src === 'mic' ? 'MIC' : 'FILE', c: HS.COLORS.vox, on: true, hint: 'Your loaded audio', load: () => A().selectTrack('vox') });
    if (HS.VOX_PRESETS) {
      for (const n of Object.keys(HS.VOX_PRESETS)) {
        const p = HS.VOX_PRESETS[n];
        out.push({ cat: 'vox', grp: 'Sampler playback modes', tr: 'vox', name: n, tag: (p.mode || 'pitch').toUpperCase() + (p.slices ? ' /' + p.slices : ''), c: HS.COLORS.vox,
          on: P.synths.vox && P.synths.vox.preset === n, hint: 'How the vocal sampler plays the sample: pitched, sliced or cycled', load: () => loadVoxPreset(n) });
      }
    }
    return out;
  }

  function focusTrack(tr) {
    const app = A();
    if (app.st.track !== tr) app.selectTrack(tr);
    if (app.st.side !== 'device') app.showSide('device');
  }
  function loadSynth(tr, n) {
    const app = A(), S = app.proj.synths[tr];
    app.edit(() => { S.preset = n; S.p = HS.presetParams(n); }, 'device');
    focusTrack(tr);
    app.preview(tr, 12 * ((app.st.oct[tr] || 4) + 1), 100, tr === 'pad' ? 1.2 : 0.5);
  }
  function loadVoxPreset(n) {
    const app = A(), S = app.proj.synths.vox;
    app.edit(() => { S.preset = n; S.p = HS.voxPresetParams(n); }, 'device');
    focusTrack('vox');
    app.preview('vox', 12 * ((app.st.oct.vox || 4) + 1), 100, 0.7);
  }
  function loadPhrase(kind) {
    const app = A(), S = app.proj.synths.vox;
    app.edit(() => { S.sample = HS.genSample(kind); }, 'device');
    focusTrack('vox');
    setTimeout(() => app.preview('vox', 12 * ((app.st.oct.vox || 4) + 1), 100, 0.9), 120);
  }
  function loadLib(id) {
    const app = A(), S = app.proj.synths.vox, v = (HS.VOX_LIB || []).find((x) => x.id === id);
    if (!v) return;
    app.edit(() => { S.sample = HS.libSample ? HS.libSample(id) : { src: 'lib', id, name: v.name }; if (!S.preset) { S.preset = 'Pitched chop'; S.p = HS.voxPresetParams('Pitched chop'); } }, 'device');
    focusTrack('vox');
    setTimeout(() => app.preview('vox', 12 * ((app.st.oct.vox || 4) + 1), 100, 1.2), 160);
  }
  /* the beat the browser loaded last, if it is still on screen and unedited */
  function liveBeat() {
    const P = A().proj, b = st.beat;
    if (!b || P.sel.slot.drums !== b.slot) return '';
    return JSON.stringify(P.drums.pats[b.slot]) === b.json ? b.id : '';
  }
  /* a beat goes into the current drum pattern if it is empty (or holds the beat loaded just before),
     otherwise into the first empty pattern; with all eight full it replaces the current one (undoable) */
  function loadBeat(g) {
    const app = A(), P = app.proj, cur = P.sel.slot.drums;
    let slot = cur, replaced = false;
    if (!liveBeat() && HS.patHas(P, 'drums', cur)) {
      const free = [0, 1, 2, 3, 4, 5, 6, 7].find((i) => !HS.patHas(P, 'drums', i));
      if (free != null) slot = free; else replaced = true;
    }
    const stopped = !app.playing();
    app.edit(() => {
      P.drums.pats[slot] = HS.grooveToPattern(g);
      P.sel.slot.drums = slot;
      if (stopped) P.mode = 'pattern';
    }, stopped ? 'all' : 'pattern');
    st.beat = { id: g.id, slot, json: JSON.stringify(P.drums.pats[slot]) };
    if (app.st.track !== 'drums') app.selectTrack('drums');
    else if (app.st.view !== 'pattern') app.showView('pattern');
    if (stopped) app.play();
    const msg = '“' + g.name + '” in drum pattern ' + HS.SLOTS[slot] + (replaced ? ' (replaced it; Ctrl+Z undoes)' : '');
    const sw = g.grp !== 'Fills & builds' && Math.abs(P.swing - g.swing) >= 4 ? { label: 'Use ' + g.swing + '% swing', fn: () => A().edit(() => (A().proj.swing = g.swing), 'top') } : null;
    HS.toast(msg, '', sw);
  }
  function loadKit(key) {
    const app = A(), P = app.proj;
    app.edit(() => { P.kitName = key; P.kit = HS.clone(HS.KITS[key].v); }, 'device');
    focusTrack('drums');
    app.audition('kick', 110);
    setTimeout(() => app.audition('clap', 100), 260);
  }

  function render() {
    const el = $('#browser');
    if (!el) return;
    const keep = document.activeElement && document.activeElement.classList.contains('br-search');
    el.innerHTML = '';
    const search = h('input', { class: 'br-search', type: 'search', placeholder: 'Search sounds', value: st.q, 'aria-label': 'Search sounds', spellcheck: 'false' });
    search.addEventListener('input', () => { st.q = search.value; list(); });
    search.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); const f = el.querySelector('.br-item'); if (f) f.focus(); }
      if (e.key === 'Escape') { search.value = st.q = ''; list(); }
    });
    const cats = h('div', { class: 'br-cats', role: 'tablist', 'aria-label': 'Category' });
    for (const [id, name] of CATS) {
      cats.append(h('button', { class: 'br-cat', role: 'tab', 'aria-selected': st.cat === id ? 'true' : 'false', text: name,
        onclick: () => { st.cat = id; render(); } }));
    }
    const box = h('div', { class: 'br-list', role: 'listbox', 'aria-label': 'Sounds' });
    const count = h('span', { class: 'br-count' });
    el.append(h('div', { class: 'br-head' }, search), cats, box,
      h('div', { class: 'br-foot' }, count, h('span', { text: 'Click to load · ↑↓ Enter' })));
    function list() {
      box.innerHTML = '';
      const q = st.q.trim().toLowerCase();
      let grp = '', n = 0;
      for (const e of entries()) {
        if (st.cat !== 'all' && e.cat !== st.cat) continue;
        if (q && !(e.name + ' ' + e.grp + ' ' + e.tag).toLowerCase().includes(q)) continue;
        if (e.grp !== grp) { grp = e.grp; box.append(h('div', { class: 'br-grp', text: st.cat === 'all' && e.pre ? e.pre + ' · ' + grp : grp })); }
        const it = h('button', { class: 'br-item' + (e.on ? ' on' : ''), role: 'option', 'aria-selected': e.on ? 'true' : 'false', style: '--c:' + e.c, 'data-hint': e.hint },
          h('i', { class: 'br-ic' }), h('span', { class: 'br-n', text: e.name }), h('span', { class: 'br-tag', text: e.tag }));
        it.addEventListener('click', (ev) => {
          const top = box.scrollTop, kbd = ev.detail === 0;
          e.load();
          render();
          const nb = $('#browser .br-list');
          if (nb) nb.scrollTop = top;
          if (kbd) { const f = Array.from(document.querySelectorAll('#browser .br-item')).find((x) => x.querySelector('.br-n').textContent === e.name); if (f) f.focus(); }
        });
        it.addEventListener('keydown', (ev) => {
          const items = Array.from(box.querySelectorAll('.br-item')), i = items.indexOf(it);
          if (ev.key === 'ArrowDown' && items[i + 1]) { ev.preventDefault(); items[i + 1].focus(); }
          else if (ev.key === 'ArrowUp') { ev.preventDefault(); (items[i - 1] || search).focus(); }
        });
        box.append(it);
        n++;
      }
      if (!n) box.append(h('p', { class: 'br-empty', text: 'Nothing matches “' + st.q + '”.' }));
      count.textContent = n + (n === 1 ? ' item' : ' items');
    }
    list();
    if (keep) { search.focus(); search.setSelectionRange(search.value.length, search.value.length); }
  }

  /* open the browser on one category (e.g. from the drum editor's Beats button) */
  function show(cat) { st.cat = cat; st.q = ''; A().showLeft('browser'); render(); }
  HS.browser = { render, entries, show };
})();
