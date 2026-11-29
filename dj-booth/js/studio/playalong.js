// Studio PLAY ALONG panel: pick a backing (my beat / preset groove / a library
// track loop), see its tempo and key, and shape what you play to it: scale lock,
// diatonic chords, arpeggiator, record quantize and transposing parts to the key.

import { h, clamp, setText } from '../core/util.js';
import { toast } from '../core/bus.js';
import { knob, button, segmented } from '../core/controls.js';
import { GROOVES } from './grooves.js';
import { NOTE_NAMES, SCALES, SCALE_LABELS, keyName, keyFromAnalysis } from './fit.js';

/**
 * env: {ctx, library, graph, get: () => project, changed(), setBpm(b), setKey(key, fromBacking),
 *       restart(), loadGroove(i), fitNotes()}
 */
export function mountPlayAlong(env) {
  const { ctx, library, graph } = env;
  const F = () => env.get().fit;
  const sel = (aria, opts, onChange) => {
    const s = h('select', { class: 'st-select', 'aria-label': aria }, ...opts.map(([v, l]) => h('option', { value: v }, l)));
    s.onchange = () => { onChange(s.value); s.blur(); };
    return s;
  };

  // ---------- backing
  const kindSeg = segmented({ id: 'studio.backing', aria: 'Backing', options: [
    { value: 'beat', label: 'My beat', title: 'Play along to your own pattern or song' },
    { value: 'groove', label: 'Groove', title: 'A built-in genre groove (drums, bass, chords)' },
    { value: 'track', label: 'Track', title: 'Loop bars of a track from your library' }],
  value: F().backing.kind, onChange: v => {
    if (v === 'beat') setBacking({ kind: 'beat' });
    else if (v === 'groove') setBacking({ kind: 'groove', i: +grooveSel.value || 0 });
    else {
      const id = trackSel.value || (library?.tracks?.()[0]?.id);
      if (!id) { toast('Your library is empty', 'info'); kindSeg.set(F().backing.kind, true); return; }
      setBacking({ kind: 'track', trackId: id, bar: 33, bars: 8 });
    }
  } });
  const grooveSel = sel('Preset groove', GROOVES.map((g, i) => [i, `${g.name} · ${g.bpm}`]), v => { if (F().backing.kind === 'groove') setBacking({ kind: 'groove', i: +v }); });
  const loadGroove = button({ id: 'studio.groove.load', label: 'Load to pattern', title: 'Copy this groove into the current pattern (drums + its main part)', onPress: () => env.loadGroove(+grooveSel.value) });
  const grooveRow = h('div', { class: 'st-bar' }, grooveSel, loadGroove.el);

  const trackSel = h('select', { class: 'st-select', 'aria-label': 'Backing track' });
  trackSel.onchange = () => { trackSel.blur(); const b = F().backing; if (b.kind === 'track') setBacking({ ...b, trackId: trackSel.value }); };
  const barVal = h('span', { class: 'st-oct-val num' });
  const moveBar = d => { const b = F().backing; if (b.kind === 'track') setBacking({ ...b, bar: clamp(b.bar + d, 1, 400) }); };
  const barsSeg = segmented({ id: 'studio.backing.bars', aria: 'Loop length', options: [4, 8, 16].map(n => ({ value: n, label: `${n}` })), value: 8,
    onChange: n => { const b = F().backing; if (b.kind === 'track') setBacking({ ...b, bars: n }); } });
  const trackRow = h('div', { class: 'st-pa-track' }, trackSel,
    h('div', { class: 'st-bar' }, h('span', { class: 'st-lbl' }, 'Bar'),
      button({ label: '−8', cls: 'st-mini', onPress: () => moveBar(-8) }).el, barVal, button({ label: '+8', cls: 'st-mini', onPress: () => moveBar(8) }).el,
      h('span', { class: 'st-lbl' }, 'Loop'), barsSeg.el));

  const readBpm = h('span', { class: 'st-pa-bpm num' }), readKey = h('span', { class: 'st-pa-key' }), readSrc = h('span', { class: 'st-pa-src' });
  const level = knob({ id: 'studio.backing.level', label: 'Level', min: 0, max: 1, value: F().backingLevel, def: 0.75, size: 'sm', fmt: v => `${Math.round(v * 100)}%`,
    onChange: v => { F().backingLevel = v; env.changed(); } });

  // ---------- key + fit
  const tonicSel = sel('Key', NOTE_NAMES.map((n, i) => [i, n]), v => env.setKey({ ...F().key, pc: +v }, false));
  const scaleSel = sel('Scale', Object.keys(SCALES).map(k => [k, SCALE_LABELS[k]]), v => env.setKey({ ...F().key, scale: v }, false));
  const autoBtn = button({ id: 'studio.key.auto', label: 'Auto', mode: 'toggle', cls: 'outline', color: 'var(--accent)', title: 'Take the key from the backing', onToggle: on => { F().keyAuto = on; env.changed(); if (on) applyBackingKey(); } });
  const lockBtn = button({ id: 'studio.scalelock', label: 'Scale lock', mode: 'toggle', cls: 'outline', color: 'var(--accent)', title: 'Wrong notes snap to the nearest note of the key', onToggle: on => { F().scaleLock = on; env.changed(); } });
  const chordSeg = segmented({ id: 'studio.chord', aria: 'Chord mode', options: [{ value: 0, label: 'Single' }, { value: 3, label: 'Chord', title: 'One key plays the diatonic triad' }, { value: 4, label: '7th', title: 'One key plays the diatonic 7th chord' }],
    value: F().chord, onChange: v => { F().chord = v; env.changed(); } });

  // ---------- arp
  const A = () => F().arp;
  const arpBtn = button({ id: 'studio.arp', label: 'Arp', mode: 'toggle', cls: 'outline', color: 'var(--accent)', title: 'Arpeggiate held notes in time with the beat', onToggle: on => { A().on = on; env.changed(); env.arpChanged(); } });
  const arpMode = sel('Arp mode', [['up', 'Up'], ['down', 'Down'], ['updown', 'Up-down'], ['random', 'Random'], ['played', 'As played']], v => { A().mode = v; env.changed(); });
  const rateSeg = segmented({ id: 'studio.arp.rate', aria: 'Arp rate', options: [[4, '1/4'], [2, '1/8'], [1, '1/16'], [0.5, '1/32']].map(([v, l]) => ({ value: v, label: l })), value: A().rate,
    onChange: v => { A().rate = v; env.changed(); } });
  const octSeg = segmented({ id: 'studio.arp.oct', aria: 'Arp octaves', options: [1, 2, 3].map(n => ({ value: n, label: `${n} oct` })), value: A().oct, onChange: v => { A().oct = v; env.changed(); } });
  const gate = knob({ id: 'studio.arp.gate', label: 'Gate', min: 0.05, max: 1, value: A().gate, def: 0.6, size: 'sm', fmt: v => `${Math.round(v * 100)}%`, onChange: v => { A().gate = v; env.changed(); } });
  const latchBtn = button({ id: 'studio.arp.latch', label: 'Latch', mode: 'toggle', cls: 'outline', color: 'var(--accent)', title: 'Keep arpeggiating after you let go', onToggle: on => { A().latch = on; env.changed(); env.arpChanged(); } });

  const followBtn = button({ id: 'studio.followkey', label: 'Follow key', mode: 'toggle', cls: 'outline', color: 'var(--accent)', title: 'When the key changes, re-pitch recorded parts to the new key', onToggle: on => { F().followKey = on; env.changed(); } });
  const fitBtn = button({ id: 'studio.fitnotes', label: 'Fit notes to key', title: 'Re-pitch this pattern\'s notes into the current key', onPress: () => env.fitNotes() });

  const el = h('div', { class: 'st-pa' },
    h('div', { class: 'st-pa-head' },
      h('div', { class: 'st-pa-read', title: 'Press Play: the backing loops in time with your pattern, and the Studio tempo follows it.' },
        h('div', null, readBpm, h('span', { class: 'st-unit' }, ' BPM')), readKey, readSrc),
      level.el),
    h('div', { class: 'st-bar' }, h('span', { class: 'st-lbl' }, 'Backing'), kindSeg.el),
    grooveRow, trackRow,
    h('div', { class: 'st-pa-sec' }, h('span', { class: 'st-lbl' }, 'Key'), tonicSel, scaleSel, autoBtn.el),
    h('div', { class: 'st-bar' }, lockBtn.el, chordSeg.el),
    h('div', { class: 'st-pa-sec' }, arpBtn.el, arpMode, latchBtn.el),
    h('div', { class: 'st-bar' }, rateSeg.el),
    h('div', { class: 'st-bar' }, octSeg.el, gate.el),
    h('div', { class: 'st-pa-sec' }, followBtn.el, fitBtn.el));

  // ---------- backing resolution
  let resolving = 0;
  async function setBacking(b) {
    const p = env.get(); p.fit.backing = b;
    const my = ++resolving;
    if (b.kind === 'beat') graph.setBacking(null);
    else if (b.kind === 'groove') {
      const g = GROOVES[b.i] || GROOVES[0];
      graph.setBacking({ kind: 'groove', groove: g });
      env.setBpm(g.bpm);
    } else {
      setText(readSrc, 'Loading track…');
      try {
        const r = await library.prepare(b.trackId, ctx);
        if (my !== resolving) return;
        const bpm = r.analysis?.bpm || r.track.bpm || 120, barDur = 240 / bpm, off = r.analysis?.beatOffset || 0;
        const maxBar = Math.max(1, Math.floor((r.buffer.duration - off) / barDur) - b.bars + 1);
        b.bar = clamp(b.bar, 1, maxBar);
        graph.setBacking({ kind: 'track', buffer: r.buffer, start: off + (b.bar - 1) * barDur, dur: b.bars * barDur, bpm, key: keyFromAnalysis(r.analysis?.key), title: r.track.title });
        env.setBpm(Math.round(bpm * 100) / 100);
      } catch (e) {
        toast(e.message || 'Could not load the backing track', 'error');
        p.fit.backing = { kind: 'beat' }; graph.setBacking(null);
      }
    }
    applyBackingKey();
    env.changed(); env.restart(); render();
  }
  function backingKey() {
    const bk = graph.backing;
    if (bk?.kind === 'groove') return bk.groove.key;
    if (bk?.kind === 'track') return bk.key;
    return null;
  }
  function applyBackingKey() { const k = backingKey(); if (k && F().keyAuto) env.setKey(k, true); }

  function render() {
    const f = F(), p = env.get(), bk = graph.backing;
    kindSeg.set(f.backing.kind, true);
    grooveRow.hidden = f.backing.kind !== 'groove' && f.backing.kind !== 'beat';
    loadGroove.el.hidden = false;
    trackRow.hidden = f.backing.kind !== 'track';
    if (f.backing.kind === 'groove') grooveSel.value = f.backing.i;
    // the library list is refreshed whenever the panel renders (tracks come and go)
    const tracks = library?.tracks?.() || [];
    if (trackSel.options.length !== tracks.length) {
      trackSel.textContent = '';
      tracks.forEach(t => trackSel.append(h('option', { value: t.id }, `${t.title}${t.bpm ? ` · ${(+t.bpm).toFixed(0)}` : ''}`)));
    }
    if (f.backing.kind === 'track') { trackSel.value = f.backing.trackId; barsSeg.set(f.backing.bars, true); setText(barVal, String(f.backing.bar)); }
    setText(readBpm, p.bpm.toFixed(1));
    setText(readKey, keyName(f.key));
    setText(readSrc, bk?.kind === 'groove' ? `Groove: ${bk.groove.name}` : bk?.kind === 'track' ? `Track: ${bk.title}` : 'Backing: my beat');
    tonicSel.value = f.key.pc; scaleSel.value = f.key.scale;
    autoBtn.setOn(f.keyAuto); lockBtn.setOn(f.scaleLock); chordSeg.set(f.chord, true);
    arpBtn.setOn(f.arp.on); arpMode.value = f.arp.mode; rateSeg.set(f.arp.rate, true); octSeg.set(f.arp.oct, true); gate.set(f.arp.gate, true); latchBtn.setOn(f.arp.latch);
    followBtn.setOn(f.followKey); level.set(f.backingLevel, true);
  }

  /** Re-resolve the saved backing (startup / project load). */
  function restore() { const b = F().backing; if (b.kind === 'beat') { graph.setBacking(null); render(); } else setBacking(b); }

  return { el, render, restore, setBacking };
}
