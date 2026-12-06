// Beat FX unit, mounted into #beatfx.
//
//   [ type list ] [ display: TYPE · 1/2 · 234 ms · BPM · beat lamps ] [ ◀ BEAT ▶ ] [ CH 1 2 3 4 MST ] [ LEVEL ] [ ON ]
//
// ON toggles on a short press; held longer than HOLD_MS it acts as hold-to-engage
// (the effect switches off again on release), like the momentary paddle on club mixers.

import { knob, button, segmented } from '../core/controls.js';
import { h, setText, setClass, onFrame } from '../core/util.js';
import { beatName } from '../fx/beatfx.js';

const HOLD_MS = 350;
const TYPE_LABELS = {
  echo: 'Echo', pingpong: 'Ping Pong', delay: 'Delay', reverb: 'Reverb', flanger: 'Flanger', phaser: 'Phaser',
  filter: 'Filter', trans: 'Trans', roll: 'Roll', spiral: 'Spiral', crush: 'Crush', pitch: 'Pitch',
};
const LEVEL_LABEL = { filter: 'Depth', flanger: 'Depth', phaser: 'Depth', trans: 'Depth', crush: 'Depth', pitch: 'Depth' };

export function mountFxPanel(root, beatFx, engine) {
  root.classList.add('bfx');

  // ---- type list: a small "screen" list, wheel/arrow keys step through it
  const list = h('div', { class: 'bfx-types', role: 'listbox', 'aria-label': 'Beat FX type', tabIndex: 0 });
  const typeItems = beatFx.types.map(t => {
    const it = h('div', { class: 'bfx-type', role: 'option', dataset: { type: t } }, TYPE_LABELS[t] || t);
    list.append(it);
    return it;
  });
  const selectType = t => {
    if (!beatFx.types.includes(t)) return;
    beatFx.setType(t);
    renderStatic();
  };
  const stepType = d => {
    const i = beatFx.types.indexOf(beatFx.type);
    selectType(beatFx.types[(i + d + beatFx.types.length) % beatFx.types.length]);
  };
  list.addEventListener('click', e => { const it = e.target.closest('.bfx-type'); if (it) selectType(it.dataset.type); });
  list.addEventListener('keydown', e => {
    const d = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (d) { e.preventDefault(); e.stopPropagation(); stepType(d); }
  });

  // ---- display
  const dType = h('span', { class: 'bfx-dtype' });
  const dParam = h('span', { class: 'bfx-dparam num' });
  const dBpm = h('span', { class: 'bfx-dbpm num' });
  const dSrc = h('span', { class: 'bfx-dsrc' });
  const lamps = [0, 1, 2, 3].map(() => h('i'));
  const display = h('div', { class: 'bfx-display' },
    h('div', { class: 'bfx-dline' }, dType, h('span', { class: 'bfx-lamps', 'aria-hidden': 'true' }, lamps)),
    h('div', { class: 'bfx-dline' }, dParam),
    h('div', { class: 'bfx-dline bfx-dfoot' }, dSrc, dBpm));

  // ---- beat value
  const stepBeats = d => { beatFx.stepBeats(d); renderStatic(); };
  const beatDown = button({ id: 'fx.beat.down', html: '&#9664;', aria: 'Beat value down', title: 'Shorter beat value', cls: 'bfx-arrow', onPress: () => stepBeats(-1) });
  const beatUp = button({ id: 'fx.beat.up', html: '&#9654;', aria: 'Beat value up', title: 'Longer beat value', cls: 'bfx-arrow', onPress: () => stepBeats(1) });
  const beatVal = h('span', { class: 'bfx-beatval num' });

  // ---- target channel
  const target = segmented({ id: 'fx.target', aria: 'Beat FX channel', cls: 'bfx-target', value: beatFx.target,
    options: [0, 1, 2, 3].map(i => ({ value: i, label: String(i + 1), title: `Channel ${i + 1}` }))
      .concat({ value: 'master', label: 'Mst', title: 'Master output' }),
    onChange: v => { beatFx.setTarget(v); renderStatic(); } });

  // ---- level / depth
  const levelLabel = h('span', { class: 'ctl-label' });
  const level = knob({ id: 'fx.level', min: 0, max: 1, value: beatFx.level ?? 0.5, def: 0.5, size: 'md', aria: 'Beat FX level / depth',
    color: 'var(--accent)', fmt: v => `${Math.round(v * 100)} %`, onChange: v => beatFx.setLevel(v) });
  level.el.append(levelLabel);

  // ---- ON: tap = toggle, hold = momentary
  let pressAt = 0, engagedByPress = false;
  const on = button({ id: 'fx.on', label: 'On', mode: 'momentary', cls: 'bfx-on', title: 'Beat FX on/off (hold to engage momentarily)',
    onPress: () => {
      pressAt = performance.now();
      engagedByPress = !beatFx.on;
      if (engagedByPress) beatFx.setOnMomentary(true); else beatFx.setOn(false);
    },
    onRelease: () => {
      if (engagedByPress && performance.now() - pressAt > HOLD_MS) beatFx.setOnMomentary(false);
      else if (engagedByPress) beatFx.setOn(true);   // short tap: latch on
      engagedByPress = false;
    } });

  // Skill tiers (app.css): starter gets the type list, level and ON; pro the beat value and channel.
  for (const c of [beatDown, beatUp, target]) c.el.dataset.tier = 'pro';
  for (const c of [level, on]) c.el.dataset.tier = 'starter';
  root.replaceChildren(
    h('div', { class: 'bfx-head' }, h('span', { class: 'bfx-title' }, 'Beat FX'), h('span', { class: 'bfx-spacer' }),
      h('span', { class: 'ctl-label', dataset: { tier: 'pro' } }, 'Ch'), target.el),
    h('div', { class: 'bfx-body' },
      list,
      h('div', { class: 'bfx-mid' }, display,
        h('div', { class: 'bfx-beatrow' }, beatDown.el, h('div', { class: 'bfx-beatbox' }, h('span', { class: 'ctl-label' }, 'Beat'), beatVal), beatUp.el)),
      h('div', { class: 'bfx-right' }, level.el, on.el)),
  );

  // Text that only changes on user action (type, beats, target) — not per frame.
  function renderStatic() {
    typeItems.forEach(it => setClass(it, 'is-on', it.dataset.type === beatFx.type));
    const cur = typeItems[beatFx.types.indexOf(beatFx.type)];
    if (cur) {   // keep the selected type visible inside the scrolling list
      const top = cur.offsetTop, bottom = top + cur.offsetHeight;
      if (top < list.scrollTop) list.scrollTop = top;
      else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
    }
    setText(dType, TYPE_LABELS[beatFx.type] || beatFx.type);
    setText(beatVal, beatName(beatFx.beats));
    setText(levelLabel, LEVEL_LABEL[beatFx.type] || 'Level');
    target.set(beatFx.target, true);
  }
  renderStatic();

  // Per frame: tempo-dependent readouts, beat lamps from the master deck, ON lamp.
  let lastBeat = -1, lastOn = null;
  const app = document.getElementById('app');
  onFrame(() => {
    if (app?.dataset.view === 'studio') return;   // from app state, not layout (no per-frame reflow)
    setText(dParam, beatFx.paramLabel());
    const mt = engine.masterTempo();
    setText(dBpm, beatFx.bpm().toFixed(1));
    setText(dSrc, mt ? `Deck ${mt.deck + 1}` : 'No master');
    let beat = -1;
    if (mt) {
      const s = engine.decks[mt.deck].state;
      if (s.baseBpm > 0 && s.playing) beat = Math.floor((s.position - s.beatOffset) / (60 / s.baseBpm)) & 3;
    }
    if (beat !== lastBeat) { lastBeat = beat; lamps.forEach((l, i) => setClass(l, 'is-on', i === beat)); }
    if (beatFx.on !== lastOn) { lastOn = beatFx.on; on.setOn(lastOn); setClass(root, 'is-active', lastOn); }
  });

  return { selectType, stepType, stepBeats };
}
