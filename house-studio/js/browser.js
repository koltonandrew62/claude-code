/* Warehouse — sound browser: synth sounds, vocal library and playback modes, drum kits */
(function () {
  'use strict';
  const HS = window.HS, h = HS.h, $ = HS.$;
  const A = () => HS.app;

  const CATS = [['all', 'All'], ['syn', 'Synths'], ['vox', 'Vocals'], ['kit', 'Kits']];
  const W = { sawtooth: 'SAW', square: 'SQR', sine: 'SIN', triangle: 'TRI', pulse: 'PLS', fm: 'FM', organ: 'ORG', supersaw: 'SSW', noise: 'NSE' };
  const st = { cat: 'all', q: '' };

  /* every loadable thing as a flat list of entries */
  function entries() {
    const P = A().proj, out = [];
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
    for (const key of Object.keys(HS.KITS)) {
      out.push({ cat: 'kit', grp: 'Drum kits', tr: 'drums', name: HS.KITS[key].name, tag: '8 PCS', c: HS.COLORS.drums,
        on: P.kitName === key, hint: 'Load all eight drum voices', load: () => loadKit(key) });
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
        if (e.grp !== grp) { grp = e.grp; box.append(h('div', { class: 'br-grp', text: grp })); }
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

  HS.browser = { render, entries };
})();
