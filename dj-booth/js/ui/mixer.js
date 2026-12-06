// Four-channel club mixer panel, mounted into #mixer, in the order of a club mixer:
//
//   [ legend ][ CH1 ][ CH2 ][ CH3 ][ CH4 ]  [ MASTER: level · meter · limit ]
//   [ Trim   ]  each channel, top to bottom:   [                              ]
//   [ Hi     ]  trim, hi, mid, low, colour,    [ PHONES: mix · level · split  ]
//   [ Mid    ]  cue, fader beside its meter,   [                              ]
//   [ Low    ]  crossfader assign              [                              ]
//   [ Color  ]
//   [ sound colour FX selectors ..................................... ]
//   [ A ════════════ crossfader ════════════ B · curve ]
//
// Isolator mode adds kill lamps beside HI/MID/LOW.
// The UI is the source of truth for knob positions: every control pushes its value
// into engine.mixer on change, and MIDI learn drives the same controls via the registry.
// In 2-deck mode (#app[data-decks="2"]) channels 3/4 are hidden by CSS and not metered.

import { knob, fader, button, segmented, meterPos } from '../core/controls.js';
import { h, setText, setClass, onFrame, DECK_COLORS } from '../core/util.js';
import { settings } from '../core/store.js';
import { ICONS } from './icons.js';

const BANDS = [['high', 'Hi'], ['mid', 'Mid'], ['low', 'Low']];
const COLOR_FX_LABELS = { filter: 'Filter', dubecho: 'Dub Echo', space: 'Space', noise: 'Noise', crush: 'Crush', pitch: 'Pitch' };
const XF_CURVES = ['smooth', 'linear', 'sharp', 'cut'];
const PEAK_HOLD_MS = 1200;
const LIMIT_LIGHT_DB = 1.5;     // gain reduction above this lights the LIMIT lamp (brief sub-dB catches are normal)

const icon = name => { const e = h('span', { class: 'mx-ico' }); e.innerHTML = ICONS[name]; return e; };
const signed = (v, d = 1) => `${v > 0 ? '+' : ''}${v.toFixed(d)}`;
const levelDb = g => (g > 1e-4 ? `${signed(40 * Math.log10(g))} dB` : '-inf');   // audio taper: gain = v²

/** EQ knob readout in the current mode (matches engine/mixer.js tapers). */
function eqFmt(v) {
  if (settings.get('eqMode') === 'isolator') {
    if (v <= -0.999) return 'kill';
    return v < 0 ? `${(40 * Math.log10(1 + v)).toFixed(1)} dB` : `${signed(6 * v)} dB`;
  }
  return `${signed(v < 0 ? 26 * v : 6 * v)} dB`;
}

/**
 * Stereo (or mono) bar meter with a peak-hold tick and clip lamp. Uses the shared
 * .ctl-meter look; set() is allocation-free and only writes CSS vars when they change.
 */
function peakMeter(stereo) {
  const el = h('div', { class: `ctl-meter mx-meter${stereo ? ' stereo' : ''}`, 'aria-hidden': 'true' });
  const bars = (stereo ? [0, 1] : [0]).map(() => {
    const pk = h('b');
    const bar = h('i', null, pk);
    el.append(bar);
    return { bar, l: 0, p: 0, pt: 0, ls: '', ps: '' };
  });
  const clip = h('span', { class: 'mx-clip' });
  el.append(clip);
  let clipUntil = 0;
  const write = (x, v) => {
    x.l = Math.max(v, x.l - 0.03);
    if (v >= x.p) { x.p = v; x.pt = performance.now(); }
    else if (performance.now() - x.pt > PEAK_HOLD_MS) x.p = Math.max(x.l, x.p - 0.012);
    const ls = x.l.toFixed(3), ps = x.p.toFixed(3);
    if (ls !== x.ls) { x.ls = ls; x.bar.style.setProperty('--l', ls); }
    if (ps !== x.ps) { x.ps = ps; x.bar.style.setProperty('--p', ps); }
  };
  return {
    el,
    /** levels in dBFS */
    set(dbL, dbR = dbL) {
      write(bars[0], meterPos(dbL));
      if (bars[1]) write(bars[1], meterPos(dbR));
      if (Math.max(dbL, dbR) >= -0.1) clipUntil = performance.now() + 800;
      setClass(clip, 'is-on', performance.now() < clipUntil);
    },
  };
}

function channelStrip(i, ch, colorFx) {
  const n = i + 1, id = k => `mixer.ch${n}.${k}`;
  const strip = h('div', { class: 'mx-ch', dataset: { ch: i }, style: { cssText: `--deck: ${DECK_COLORS[i]}` } });

  const trim = knob({ id: id('trim'), label: 'Trim', min: -12, max: 12, value: 0, size: 'sm',
    fmt: v => `${signed(v)} dB`, onChange: v => ch.setTrim(v) });

  const bandRows = BANDS.map(([band, label]) => {
    let killed = false;
    const apply = () => ch.setEq(band, killed ? -1 : k.get());
    const k = knob({ id: id(`eq.${band}`), label, size: 'sm', fmt: eqFmt, onChange: apply });
    const kill = button({ id: id(`kill.${band}`), mode: 'toggle', cls: 'mx-kill', title: `Kill ${label} (channel ${n})`,
      aria: `Kill ${label} channel ${n}`, color: 'var(--red)', onToggle: on => { killed = on; apply(); } });
    return h('div', { class: 'mx-band' }, k.el, kill.el);
  });

  const color = colorFx ? knob({ id: id('color'), label: 'Color', size: 'sm', color: 'var(--accent)',
    fmt: v => (v === 0 ? 'off' : `${signed(v * 100, 0)} %`), onChange: v => colorFx.set(i, v) }) : null;

  const cue = button({ id: id('cue'), html: `${ICONS.phones}<span class="ico-t">Cue</span>`, mode: 'toggle', cls: 'mx-cue ico-btn', color: DECK_COLORS[i],
    aria: `Headphone cue, channel ${n}`, title: `Headphone cue, channel ${n}`, onToggle: on => ch.setCue(on) });
  cue.label = 'Cue';

  const meter = peakMeter(true);
  const fad = fader({ id: id('fader'), label: `Channel ${n}`, value: 1, def: 1, ticks: true, cls: 'mx-chfader',
    fmt: levelDb, onChange: v => ch.setFader(v) });

  const assign = segmented({ id: id('xf'), aria: `Crossfader assign, channel ${n}`, cls: 'mx-assign', value: ch.xfAssign,
    options: [{ value: 'A', label: 'A', title: 'Crossfader side A' }, { value: 'THRU', label: 'Thru', title: 'Bypass the crossfader' },
      { value: 'B', label: 'B', title: 'Crossfader side B' }],
    onChange: v => ch.setXfAssign(v) });

  // club order, top to bottom; the legend column on the left prints the knob names once.
  // data-tier = the lowest skill tier that shows the row (see app.css): noob gets the filter (colour)
  // knob and the volume fader, starter adds the 3-band EQ, pro everything.
  strip.append(
    h('div', { class: 'mx-ch-head num' }, String(n)),
    h('div', { class: 'mx-row mx-r-trim', dataset: { tier: 'pro' } }, trim.el),
    ...bandRows.map((r, k) => h('div', { class: `mx-row mx-r-${BANDS[k][0]}`, dataset: { tier: 'starter' } }, r)),
    h('div', { class: 'mx-row mx-r-color' }, color ? color.el : []),
    cue.el,
    h('div', { class: 'mx-faderrow' }, meter.el, fad.el),
    assign.el,
  );
  cue.el.dataset.tier = 'pro'; assign.el.dataset.tier = 'pro'; trim.el.dataset.tier = 'pro';
  bandRows.forEach(r => { r.querySelector('.ctl-knob').dataset.tier = 'starter'; r.querySelector('.mx-kill').dataset.tier = 'pro'; });
  if (color) color.el.dataset.tier = 'noob';
  fad.el.dataset.tier = 'noob';
  return { el: strip, meter, ch };
}

/** Master + headphones column. */
function masterSection(mixer) {
  const lvl = knob({ id: 'mixer.master', label: 'Master', min: 0, max: 1, value: 1, def: 1, size: 'md', fmt: levelDb,
    onChange: v => mixer.setMasterLevel(v) });
  const meter = peakMeter(true);
  const limit = h('span', { class: 'mx-lamp', title: 'Master limiter is reducing gain' }, 'Limit');

  const eqMode = segmented({ id: 'mixer.eqmode', aria: 'EQ mode', cls: 'mx-eqmode', value: settings.get('eqMode'),
    options: [{ value: 'eq', label: 'EQ', title: 'Classic EQ (−26 / +6 dB)' }, { value: 'isolator', label: 'Iso', title: 'Isolator with full kill' }],
    onChange: v => settings.set('eqMode', v) });

  const cueMix = knob({ id: 'mixer.cueMix', label: 'Mix', aria: 'Headphone mix, cue to master', min: 0, max: 1, value: settings.get('cueMix') ?? 0.5, def: 0.5,
    bipolar: false, size: 'sm', fmt: v => `${Math.round((1 - v) * 100)} % cue`, onChange: v => mixer.setCueMix(v) });
  const cueLevel = knob({ id: 'mixer.cueLevel', label: 'Level', aria: 'Headphone level', min: 0, max: 1, value: 0.8, def: 0.8, size: 'sm', fmt: levelDb,
    onChange: v => mixer.setCueLevel(v) });
  mixer.setCueLevel(0.8);
  const split = button({ id: 'mixer.splitCue', label: 'Split', mode: 'toggle', on: !!settings.get('splitCue'), cls: 'mx-split',
    title: 'Split cue: cue in the left ear, master in the right (on the main output)', onToggle: on => mixer.setSplitCue(on) });

  const phones = h('div', { class: 'mx-phones' },
    h('span', { class: 'ctl-label mx-sec mx-sec-ico' }, icon('phones'), 'Phones'),
    h('div', { class: 'mx-pair' }, cueMix.el, cueLevel.el),
    split.el);

  if (mixer.cueOutputSupported) phones.append(outputPicker(mixer));

  const offs = [
    settings.on('splitCue', v => split.setOn(!!v)),
    settings.on('cueMix', v => cueMix.set(v, true)),
    settings.on('eqMode', v => eqMode.set(v, true)),
  ];

  eqMode.el.dataset.tier = 'pro'; phones.dataset.tier = 'pro'; limit.dataset.tier = 'starter';
  for (const c of [cueMix, cueLevel, split]) c.el.dataset.tier = 'pro';
  lvl.el.dataset.tier = 'noob';
  const el = h('div', { class: 'mx-master' },
    h('div', { class: 'mx-ch-head' }, 'Master'),
    eqMode.el,
    lvl.el,
    h('div', { class: 'mx-mstmeter' }, meter.el, h('div', { class: 'mx-scale num', 'aria-hidden': 'true' },
      ...['0', '-6', '-12', '-24', '-48'].map(s => h('span', null, s)))),
    limit,
    phones);
  return { el, meter, limit, offs };
}

/** Headphone output device picker (only where AudioContext.setSinkId exists). */
function outputPicker(mixer) {
  const sel = h('select', { class: 'mx-out', 'aria-label': 'Headphone output device', title: 'Send the headphone mix to another output device' },
    h('option', { value: '' }, 'Out: off'));
  let listed = false;
  const fill = async () => {
    const outs = await mixer.listOutputs();
    const cur = sel.value;
    sel.replaceChildren(h('option', { value: '' }, 'Out: off'),
      ...outs.map(o => h('option', { value: o.deviceId }, o.label)));
    sel.value = outs.some(o => o.deviceId === cur) ? cur : '';
    listed = true;
  };
  sel.addEventListener('pointerdown', () => { if (!listed) fill(); });
  sel.addEventListener('focus', () => { if (!listed) fill(); });
  navigator.mediaDevices?.addEventListener?.('devicechange', () => { listed = false; });
  sel.addEventListener('change', async () => {
    const ok = await mixer.setCueDevice(sel.value || null);
    if (!ok) sel.value = '';
  });
  return sel;
}

function colorFxSelector(colorFx) {
  const btns = colorFx.types.map(t => {
    const b = button({ id: `mixer.colorfx.${t}`, label: COLOR_FX_LABELS[t] || t, cls: 'mx-cfx',
      title: `Sound colour FX: ${COLOR_FX_LABELS[t] || t}`, onPress: () => { colorFx.setType(t); render(); } });
    return [t, b];
  });
  const render = () => btns.forEach(([t, b]) => b.setOn(colorFx.type === t));
  render();
  btns.forEach(([, b]) => { b.el.dataset.tier = 'pro'; });
  return h('div', { class: 'mx-cfxrow', role: 'group', 'aria-label': 'Sound colour FX type', dataset: { tier: 'pro' } },
    h('span', { class: 'ctl-label mx-sec' }, 'Color FX'), ...btns.map(([, b]) => b.el));
}

function crossfaderSection(mixer) {
  const xf = fader({ id: 'mixer.xfader', label: 'Crossfader', orient: 'h', value: 0.5, def: 0.5, cls: 'mx-xfader',
    fmt: v => (Math.abs(v - 0.5) < 0.005 ? 'centre' : v < 0.5 ? `A ${Math.round((0.5 - v) * 200)} %` : `B ${Math.round((v - 0.5) * 200)} %`),
    onChange: v => mixer.setCrossfader(v) });
  const curve = button({ id: 'mixer.xfcurve', cls: 'mx-curve', title: 'Crossfader curve (click to change)',
    onPress: () => settings.set('xfCurve', XF_CURVES[(XF_CURVES.indexOf(settings.get('xfCurve')) + 1) % XF_CURVES.length]) });
  xf.el.dataset.tier = 'noob'; curve.el.dataset.tier = 'pro';
  const showCurve = v => { curve.el.textContent = v || 'smooth'; };
  showCurve(settings.get('xfCurve'));
  const off = settings.on('xfCurve', showCurve);
  return { el: h('div', { class: 'mx-xfrow' }, h('span', { class: 'mx-xfside' }, 'A'), xf.el, h('span', { class: 'mx-xfside' }, 'B'), curve.el), off };
}

export function mountMixer(root, engine, colorFx) {
  const mixer = engine.mixer;
  root.classList.add('mx');
  const strips = mixer.channels.map((ch, i) => channelStrip(i, ch, colorFx));
  const master = masterSection(mixer);
  const xf = crossfaderSection(mixer);

  // Legend rows carry the same tiers as the knob rows they name. Noob reads "Filter" (the colour knob
  // is the filter there); the other tiers read "Color".
  const legend = h('div', { class: 'mx-legend', 'aria-hidden': 'true' },
    h('span', { class: 'mx-ch-head' }, ''),
    h('span', { class: 'mx-row mx-r-trim', dataset: { tier: 'pro' } }, 'Trim'),
    ...BANDS.map(([band, t]) => h('span', { class: `mx-row mx-r-${band}`, dataset: { tier: 'starter' } }, t)),
    h('span', { class: 'mx-row mx-r-color' }, h('span', { class: 'mx-lg-color' }, 'Color'), h('span', { class: 'mx-lg-filter' }, 'Filter')));
  root.replaceChildren(
    h('div', { class: 'mx-body' }, h('div', { class: 'mx-chs' }, legend, ...strips.map(s => s.el)), master.el),
    ...(colorFx ? [colorFxSelector(colorFx)] : []),
    xf.el,
  );
  root.classList.toggle('is-iso', settings.get('eqMode') === 'isolator');
  // Size tiers + knob row height from the mixer's size (only on resize; container queries would
  // re-resolve styles on every meter update).
  new ResizeObserver(es => {
    const r = es[es.length - 1].contentRect;
    if (!r.width || !r.height) return;
    const H = r.height + 12;   // border-box height, as the old container formula used
    root.style.setProperty('--kr-fit', `${Math.round(Math.min(40, Math.max(19, (H - 250) * 0.2)))}px`);
    root.classList.toggle('mh330', H <= 330);
    for (const t of [360, 330, 250]) root.classList.toggle(`mw${t}`, r.width + 14 <= t);
  }).observe(root);
  const offMode = settings.on('eqMode', v => root.classList.toggle('is-iso', v === 'isolator'));

  // Visibility from the app's own state, never from layout (offsetParent forces a reflow per frame).
  const app = document.getElementById('app');
  const update = () => {
    if (app && app.dataset.view === 'studio') return;   // hidden: skip analyser reads
    const visible = app?.dataset.decks === '2' ? 2 : 4;
    for (let i = 0; i < visible; i++) {
      const lv = strips[i].ch.level();
      strips[i].meter.set(lv.l, lv.r);
    }
    const m = mixer.masterLevel();
    master.meter.set(m.l, m.r);
    setClass(master.limit, 'is-on', mixer.limiterReduction() > LIMIT_LIGHT_DB);
  };
  const offFrame = onFrame(update);

  return {
    update,
    destroy() { offFrame(); offMode(); xf.off(); master.offs.forEach(f => f()); root.replaceChildren(); },
  };
}
