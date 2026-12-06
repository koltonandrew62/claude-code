// Remix rack for one deck: 8 FX knobs (each with an on/off button), quick stems (4 level
// knobs + Acapella / Instrumental), Tape stop, and slicer arming. Every control is a
// core/controls.js control with a stable registry id (MIDI learn / custom keybinds):
//   deck{N}.fx.{name}  deck{N}.fx.{name}.on  deck{N}.stem.{stem}  deck{N}.stem.mode  deck{N}.tapestop
//   deck{N}.slicer (segmented: off|1|2|4 beats), deck{N}.slice1..8 (momentary slice pads, shown while armed)
//
// mountDeckFx(rootEl, deckFx, deckIndex, engine) -> {el, destroy()}

import { knob, button, segmented, registry } from '../core/controls.js';
import { DECK_COLORS } from '../core/util.js';
import { DECK_FX, BIPOLAR, FX_LABELS } from '../fx/deckfx.js';
import { STEMS, STEM_LABELS } from '../fx/stems.js';

const SHORT = { reverb: 'REVERB', echo: 'ECHO', filter: 'FILTER', flanger: 'FLANGE', phaser: 'PHASER', crush: 'CRUSH', gate: 'GATE', pitch: 'PITCH' };
const STEM_SHORT = { vocal: 'VOX', melody: 'MEL', bass: 'BASS', drums: 'DRUM' };
const TIPS = {
  reverb: 'Stereo hall reverb with pre-delay and damping (tail rings out)',
  echo: 'Tempo-synced echo (3/4 beat) with filtered feedback',
  filter: 'Filter: left = low-pass, right = high-pass, centre = off',
  flanger: 'Tempo-synced flanger (one sweep per 8 beats)',
  phaser: 'Tempo-synced phaser (one sweep per 4 beats)',
  crush: 'Bit crusher / sample-rate reducer',
  gate: 'Tempo-synced 1/16 trance gate',
  pitch: 'Pitch shift ±12 semitones (left = down, right = up)',
};

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

export function mountDeckFx(rootEl, deckFx, deckIndex, engine) {
  deckFx = deckFx || engine?.deckFx;
  const unit = deckFx?.decks?.[deckIndex];
  if (!rootEl || !unit) return { el: null, destroy() {} };
  const N = deckIndex + 1, P = `deck${N}`;
  const color = DECK_COLORS[deckIndex] || 'var(--accent)';
  const ids = [];
  const track = c => { if (c?.id) ids.push(c.id); return c; };

  const box = el('div', 'remix-rack');
  box.dataset.deck = String(N);
  box.style.setProperty('--rx-color', `var(--deck-${N}, ${color})`);
  box.setAttribute('aria-label', `Deck ${N} remix effects`);

  // ---- FX row
  const fxRow = el('div', 'rx-row rx-fx');
  const ctl = {};
  for (const name of DECK_FX) {
    const cell = el('div', 'rx-cell');
    cell.dataset.fx = name;
    cell.title = TIPS[name];
    const bip = BIPOLAR.has(name);
    const k = track(knob({
      id: `${P}.fx.${name}`, label: SHORT[name], aria: `Deck ${N} ${FX_LABELS[name]}`,
      min: bip ? -1 : 0, max: 1, value: unit.get(name), def: 0, size: 'sm', color,
      fmt: name === 'pitch' ? v => `${Math.round(v * 12) > 0 ? '+' : ''}${Math.round(v * 12)} st`
        : name === 'filter' ? v => (v === 0 ? 'off' : v < 0 ? `LP ${Math.round(-v * 100)}%` : `HP ${Math.round(v * 100)}%`)
        : v => `${Math.round(v * 100)}%`,
      onChange: v => unit.set(name, v),
    }));
    const b = track(button({
      id: `${P}.fx.${name}.on`, label: 'ON', mode: 'toggle', on: unit.isOn(name), cls: 'rx-on',
      title: `${FX_LABELS[name]} on/off`, color, onToggle: on => unit.setOn(name, on),
    }));
    ctl[name] = { k, b, cell };
    cell.append(k.el, b.el);
    fxRow.append(cell);
  }

  // ---- stems + tape stop + slicer row
  const row2 = el('div', 'rx-row rx-stems');
  const tag = el('span', 'rx-tag', 'QUICK STEMS');
  tag.title = 'Quick stems: crossover + mid/side bands, not AI separation. Vocal = centre 150 Hz–5 kHz, Melody = stereo sides 150 Hz–5 kHz, Bass = below 150 Hz, Drums = above 5 kHz.';
  row2.append(tag);
  const stemK = {};
  for (const s of STEMS) {
    const k = track(knob({
      id: `${P}.stem.${s}`, label: STEM_SHORT[s], aria: `Deck ${N} quick stem ${STEM_LABELS[s]}`,
      min: 0, max: 1, value: unit.stems.get(s), def: 1, size: 'sm', color,
      fmt: v => `${STEM_LABELS[s]}: ${Math.round(v * 100)}%`,
      onChange: v => unit.stems.set(s, v),
    }));
    k.el.classList.add('rx-stem');
    stemK[s] = k;
    row2.append(k.el);
  }
  const mode = track(segmented({
    id: `${P}.stem.mode`, aria: `Deck ${N} stem mode`, cls: 'rx-mode',
    options: [{ value: 'full', label: 'FULL' }, { value: 'acapella', label: 'ACAPELLA' }, { value: 'instrumental', label: 'INST' }],
    value: ['acapella', 'instrumental'].includes(unit.stems.mode()) ? unit.stems.mode() : 'full',
    onChange: v => unit.stems.mode(v),
  }));
  const tape = track(button({
    id: `${P}.tapestop`, label: 'TAPE STOP', mode: 'trigger', cls: 'rx-tape',
    title: 'Tape stop: slows the deck to a halt (press again to start)', onPress: () => unit.tapeStop(),
  }));
  const slice = track(segmented({
    id: `${P}.slicer`, aria: `Deck ${N} slicer`, cls: 'rx-slicer',
    options: [{ value: 0, label: 'SLICE OFF' }, { value: 1, label: '1' }, { value: 2, label: '2' }, { value: 4, label: '4' }],
    value: unit.slicer.beats || 0,
    onChange: v => (Number(v) ? unit.slicer.arm(Number(v)) : unit.slicer.disarm()),
  }));
  slice.el.title = 'Slicer: chops the current 1/2/4 beats into 8 slices played from the performance pads (slip-style return)';
  row2.append(mode.el, slice.el, tape.el);

  // ---- slice pads (shown while the slicer is armed): momentary, slip-style return on release
  const row3 = el('div', 'rx-row rx-slices');
  const slicePads = [];
  for (let i = 0; i < 8; i++) {
    const b = track(button({
      id: `${P}.slice${i + 1}`, label: String(i + 1), mode: 'momentary', cls: 'rx-slice', color,
      title: `Slice ${i + 1} (hold)`, onPress: () => unit.slicer.trigger(i, true), onRelease: () => unit.slicer.trigger(i, false),
    }));
    slicePads.push(b); row3.append(b.el);
  }
  box.append(fxRow, row2, row3);
  rootEl.append(box);

  // ---- reflect external changes (keybinds, MIDI, session restore)
  const sync = (i, what) => {
    if (i !== deckIndex) return;
    if (ctl[what]) {
      if (Math.abs(ctl[what].k.get() - unit.get(what)) > 1e-6) ctl[what].k.set(unit.get(what), true);
      ctl[what].b.setOn(unit.isOn(what));
      ctl[what].cell.classList.toggle('is-active', unit.effective(what) !== 0);
      ctl[what].cell.classList.toggle('is-off', !unit.isOn(what));
    } else if (what === 'stems') {
      const m = unit.stems.mode();
      mode.set?.(m === 'acapella' || m === 'instrumental' ? m : 'full', true);
      for (const s of STEMS) if (Math.abs(stemK[s].get() - unit.stems.get(s)) > 1e-6) stemK[s].set(unit.stems.get(s), true);
    } else if (what === 'slicer') {
      slice.set?.(unit.slicer.beats || 0, true);
      box.classList.toggle('is-slicing', unit.slicer.active);
      const h = unit.slicer.held;
      slicePads.forEach((b, k) => b.el.classList.toggle('is-playing', h[h.length - 1] === k));
    }
    if (STEMS.includes(what) || what === 'stems') box.classList.toggle('stems-on', unit.stems.mode() !== 'full');
  };
  const offSub = deckFx.onChange?.(sync);
  for (const n of DECK_FX) sync(deckIndex, n);
  sync(deckIndex, 'slicer');

  return {
    el: box,
    destroy() {
      offSub?.();
      for (const id of ids) if (registry.get(id)?.el && box.contains(registry.get(id).el)) registry.delete(id);
      box.remove();
    },
  };
}
