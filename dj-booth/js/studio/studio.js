// Afterhours Studio: drum machine + polyphonic keys + song chain + "Send to DJ".
//
// mountStudio(root, engine, library) -> {show(), hide()}
// Live sound goes to engine.inputs.studio (master + recorder). Bounces render the
// same project through an OfflineAudioContext (sequencer.renderSteps) and land in
// the library as WAV tracks.

import { h, clamp, setText, setClass, onFrame, fitCanvas, audioBufferToWav, debounce } from '../core/util.js';
import { bus, toast } from '../core/bus.js';
import { settings } from '../core/store.js';
import { knob, button, segmented } from '../core/controls.js';
import { midi, startMidi, noteName } from '../core/midi.js';
import { INSTRUMENTS, KITS, variationName, variationCount, levelOf } from './drums.js';
import { PRESETS, presetIndex } from './synth.js';
import { newProject, normalizeProject, applyKit, randomize, clonePattern, songSteps, PATTERN_NAMES, MAX_STEPS } from './project.js';
import { createGraph, Sequencer, renderSteps, bounceSteps, stepDur } from './sequencer.js';
import { GROOVES, grooveParts } from './grooves.js';
import { Arp, snap, chordFor, transposeNote, sameKey, keyName } from './fit.js';
import { CHOP_BASE } from './sampleinst.js';
import { mountSamplePanel } from './sampleui.js';
import { mountPlayAlong } from './playalong.js';

const STORE_KEY = 'afterhours.studio.project.v1';
const PAGE = 16;
// Computer keyboard (physical key codes so it works on any layout): one octave + a bit.
const KEYMAP = { KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5, KeyT: 6, KeyG: 7, KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11, KeyK: 12, KeyO: 13, KeyL: 14, KeyP: 15, Semicolon: 16 };
const KEY_LABEL = Object.fromEntries(Object.entries(KEYMAP).map(([c, s]) => [s, c === 'Semicolon' ? ';' : c.slice(3)]));
// Keys -> drum rows when the keyboard plays drums (by pitch class, C = kick).
const PC_TO_ROW = [0, 6, 1, 2, 7, 5, 3, 8, 4, 9, 4, 5];
const isTextField = el => el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

function loadSaved(bpm) {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) return normalizeProject(JSON.parse(raw), bpm);
  } catch (e) { console.warn('[studio] saved project ignored:', e.message); }
  return null;
}

async function saveFile(filename, blob) {
  const dl = window.claude?.use ? await Promise.race([window.claude.use('downloads').catch(() => null), new Promise(r => setTimeout(() => r(null), 10000))]) : undefined;
  if (dl) return dl.save({ filename, data: blob });
  if (dl === null) throw { code: 'unavailable' };
  // Plain web server: classic object-URL download.
  const url = URL.createObjectURL(blob), a = h('a', { href: url, download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** sampler (optional): the DJ sampler from fx/sampler.js, so its pads can become a sample instrument. */
export function mountStudio(root, engine, library, sampler = null) {
  const ctx = engine.ctx;
  const saved = loadSaved(settings.get('studioBpm'));
  let project = saved || newProject(settings.get('studioBpm'));
  if (!saved) project.synth.preset = PRESETS[presetIndex(settings.get('synthPreset'))].name;
  const graph = createGraph(ctx, engine.inputs.studio, project);
  const seq = new Sequencer(graph, () => project, info => arpClock(info));
  const arp = new Arp();
  const pat = () => project.patterns[project.current];

  let shown = false, page = 0, clipboard = null;
  let recArmed = false, takeOpen = false, target = 'synth', keysInMix = false;
  const undo = [];
  const pending = new Map();   // live input note -> recording in progress
  const sounding = new Map();  // live input note -> pitches it started (after scale lock / chords)
  const pitchCount = new Map(); // pitch -> how many held inputs sound it
  const lit = new Set();       // notes currently held (any source) for the piano display
  const kbHeld = new Map();    // key code -> note (computer keyboard)
  let lastVel = 0.8;

  const autosave = debounce(() => {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(project)); } catch (e) { /* storage full or blocked: keep working */ }
    settings.set('studioBpm', project.bpm);
    settings.set('synthPreset', project.synth.preset);
  }, 400);
  const changed = () => { graph.apply(project); autosave(); };
  const pushUndo = () => { undo.push({ i: project.current, p: clonePattern(pat()) }); if (undo.length > 60) undo.shift(); };

  // ================================================================== UI
  root.textContent = '';
  root.classList.add('studio');

  // ---------- transport bar
  const playBtn = button({ id: 'studio.play', label: 'Play', cls: 'st-play', color: 'var(--green)', onPress: () => togglePlay() });
  const stopBtn = button({ id: 'studio.stop', label: 'Stop', onPress: () => stop() });
  const recBtn = button({ id: 'studio.rec', label: 'Rec', cls: 'st-rec', color: 'var(--red)', title: 'Record what you play on the keys into the pattern', onPress: () => toggleRec() });
  const bpmVal = h('span', { class: 'st-bpm-val num', title: 'Drag or scroll to change tempo (Shift = fine)' });
  const bpmBox = h('div', { class: 'st-bpm' },
    button({ label: '−', cls: 'st-mini', title: 'Tempo −1', onPress: () => setBpm(project.bpm - 1) }).el,
    h('div', { class: 'st-bpm-read' }, bpmVal, h('span', { class: 'st-unit' }, 'BPM')),
    button({ label: '+', cls: 'st-mini', title: 'Tempo +1', onPress: () => setBpm(project.bpm + 1) }).el);
  dragNumber(bpmVal, d => setBpm(project.bpm + d), 1);
  const tapTimes = [];
  const tapBtn = button({ id: 'studio.tap', label: 'Tap', title: 'Tap tempo', onPress: () => {
    const t = performance.now();
    if (tapTimes.length && t - tapTimes[tapTimes.length - 1] > 2000) tapTimes.length = 0;
    tapTimes.push(t); if (tapTimes.length > 6) tapTimes.shift();
    if (tapTimes.length >= 3) setBpm(Math.round(60000 * (tapTimes.length - 1) / (t - tapTimes[0]) * 10) / 10);
  } });
  const syncBtn = button({ id: 'studio.sync', label: 'Sync DJ', mode: 'toggle', cls: 'outline', color: 'var(--accent)', title: 'Follow the DJ master tempo and start on its next bar',
    onToggle: on => { project.syncDj = on; changed(); } });
  const swingKnob = knob({ id: 'studio.swing', label: 'Swing', min: 0, max: 0.75, value: project.swing, def: 0, size: 'sm', color: 'var(--accent)',
    fmt: v => `${Math.round(50 + v * 33)}%`, onChange: v => { project.swing = v; changed(); } });
  const stepsSeg = segmented({ id: 'studio.steps', aria: 'Pattern length', options: [16, 32, 64].map(n => ({ value: n, label: String(n) })), value: pat().steps,
    onChange: n => { pushUndo(); pat().steps = n; page = 0; renderGrid(); renderRoll(); changed(); } });
  const patBtns = PATTERN_NAMES.map((name, i) => button({ id: `studio.pat${name}`, label: name, cls: 'st-pat', color: 'var(--accent)', title: `Pattern ${name}`, onPress: () => selectPattern(i) }));
  const editBtns = h('div', { class: 'st-group' },
    button({ label: 'Copy', title: 'Copy this pattern', onPress: () => { clipboard = clonePattern(pat()); toast(`Pattern ${PATTERN_NAMES[project.current]} copied`); } }).el,
    button({ label: 'Paste', title: 'Paste into this pattern', onPress: () => { if (!clipboard) return toast('Copy a pattern first'); pushUndo(); project.patterns[project.current] = clonePattern(clipboard); afterPatternEdit(); } }).el,
    button({ label: 'Clear', title: 'Clear drums of this pattern', onPress: () => { pushUndo(); pat().drums.forEach(r => r.fill(0)); afterPatternEdit(); } }).el,
    button({ id: 'studio.random', label: 'Random', title: 'Generate a tasteful random beat', onPress: () => { pushUndo(); randomize(pat()); afterPatternEdit(); } }).el,
    button({ label: 'Undo', title: 'Undo (Ctrl+Z)', onPress: () => doUndo() }).el);
  const masterKnob = knob({ id: 'studio.master', label: 'Out', min: 0, max: 1, value: project.master, def: 0.85, size: 'sm', fmt: v => `${Math.round(v * 100)}%`,
    onChange: v => { project.master = v; changed(); } });
  const cueBtn = button({ id: 'studio.cue', label: 'Cue', mode: 'toggle', cls: 'outline', color: 'var(--blue)', title: 'Hear the Studio in the headphones (cue bus)',
    onToggle: on => engine.mixer.setStudioCue?.(on) });
  const fileIn = h('input', { type: 'file', accept: '.json,application/json', class: 'sr-only', tabindex: '-1' });
  fileIn.onchange = () => loadProjectFile(fileIn.files[0]);
  const saveBtn = button({ label: 'Save', title: 'Save project (.json)', onPress: () => saveProject() });
  const loadBtn = button({ label: 'Load', title: 'Load a project file', onPress: () => fileIn.click() });
  const newBtn = button({ label: 'New', title: 'Start a new empty project', onPress: () => askNew() });
  const sendBtn = button({ id: 'studio.send', label: 'Send to DJ', cls: 'st-send', title: 'Render your beat and put it in the DJ library', onPress: () => openSend() });

  const transport = h('div', { class: 'st-bar st-transport' },
    h('div', { class: 'st-group' }, playBtn.el, stopBtn.el, recBtn.el),
    h('div', { class: 'st-group' }, bpmBox, tapBtn.el, syncBtn.el),
    h('div', { class: 'st-group' }, swingKnob.el),
    h('div', { class: 'st-group st-pats' }, h('span', { class: 'st-lbl' }, 'Pattern'), ...patBtns.map(b => b.el)),
    h('div', { class: 'st-group' }, h('span', { class: 'st-lbl' }, 'Steps'), stepsSeg.el),
    editBtns,
    h('div', { class: 'st-spacer' }),
    h('div', { class: 'st-group' }, masterKnob.el, cueBtn.el),
    sendBtn.el);

  // ---------- kit bar + drum grid
  const kitName = h('span', { class: 'st-kit-name' });
  const kitSeg = segmented({ id: 'studio.kit', aria: 'Drum kit', options: KITS.map((k, i) => ({ value: i, label: k.name, title: `${k.name} kit (key ${i + 1})` })), value: project.kit,
    onChange: i => setKit(i) });
  const pageSeg = segmented({ id: 'studio.page', aria: 'Step page', options: [0, 1, 2, 3].map(i => ({ value: i, label: `${i * 16 + 1}–${i * 16 + 16}` })), value: 0,
    onChange: i => { page = i; renderGrid(); } });
  const kitBar = h('div', { class: 'st-bar st-kitbar' },
    h('span', { class: 'st-lbl' }, 'Kit'),
    button({ label: '◀', cls: 'st-arrow', title: 'Previous kit', onPress: () => setKit((project.kit + KITS.length - 1) % KITS.length) }).el,
    kitName,
    button({ label: '▶', cls: 'st-arrow', title: 'Next kit', onPress: () => setKit((project.kit + 1) % KITS.length) }).el,
    kitSeg.el, h('div', { class: 'st-spacer' }), pageSeg.el);

  const head = h('div', { class: 'st-row st-head' }, h('div', { class: 'st-rowhead' },
    h('span', { class: 'st-lbl st-c-name' }, 'Sound'), h('span', { class: 'st-lbl st-c-var' }, 'Variation'),
    h('span', { class: 'st-lbl st-c-ms' }, 'M · S'), h('span', { class: 'st-lbl st-c-knobs' }, 'Vol · Pan · Tune · Decay · Tone')));
  const headCells = [];
  const headSteps = h('div', { class: 'st-steps' });
  for (let i = 0; i < PAGE; i++) { const c = h('span', { class: 'st-stepnum num' }); headCells.push(c); headSteps.append(c); }
  head.append(headSteps);

  const rowUi = INSTRUMENTS.map((inst, r) => {
    const R = project.rows[r];
    const name = h('button', { class: 'st-name', type: 'button', title: `Preview ${inst.name} (click)` }, inst.short || inst.name);
    name.addEventListener('pointerdown', e => { e.preventDefault(); graph.audition(project, r); flashRow(r); });
    const varName = h('span', { class: 'st-varname', title: 'Variation' });
    const stepVar = d => { R.variation = (R.variation + d + variationCount(r)) % variationCount(r); changed(); renderRow(r); graph.audition(project, r); flashRow(r); };
    const prev = button({ id: `studio.row${r + 1}.prev`, label: '◀', cls: 'st-arrow', title: 'Previous sound', onPress: () => stepVar(-1) });
    const next = button({ id: `studio.row${r + 1}.next`, label: '▶', cls: 'st-arrow', title: 'Next sound', onPress: () => stepVar(1) });
    const mute = button({ id: `studio.row${r + 1}.mute`, label: 'M', mode: 'toggle', cls: 'st-ms', color: 'var(--red)', title: 'Mute', onToggle: on => { R.mute = on; changed(); } });
    const solo = button({ id: `studio.row${r + 1}.solo`, label: 'S', mode: 'toggle', cls: 'st-ms', color: 'var(--yellow)', title: 'Solo', onToggle: on => { R.solo = on; changed(); } });
    const k = (key, label, min, max, def, fmt) => knob({ id: `studio.row${r + 1}.${key}`, label: '', aria: `${inst.name} ${label}`, min, max, value: R[key], def, size: 'sm', fmt: v => `${label} ${fmt(v)}`,
      onChange: v => { R[key] = v; changed(); } });
    const knobs = [
      k('vol', 'Vol', 0, 1, 0.8, v => `${Math.round(v * 100)}%`),
      k('pan', 'Pan', -1, 1, 0, v => (Math.abs(v) < 0.01 ? 'C' : `${v < 0 ? 'L' : 'R'}${Math.round(Math.abs(v) * 100)}`)),
      k('tune', 'Tune', -12, 12, 0, v => `${v > 0 ? '+' : ''}${v.toFixed(1)} st`),
      k('decay', 'Decay', -1, 1, 0, v => `×${Math.pow(2, v).toFixed(2)}`),
      k('tone', 'Tone', -1, 1, 0, v => `${v > 0 ? '+' : ''}${Math.round(v * 100)}`),
    ];
    // auditioning on release of a sound knob lets you hear tweaks immediately
    knobs.slice(2).forEach(kn => kn.el.addEventListener('pointerup', () => graph.audition(project, r)));
    const cells = [];
    const steps = h('div', { class: 'st-steps', dataset: { row: r } });
    for (let i = 0; i < PAGE; i++) { const c = h('span', { class: 'st-cell', dataset: { i } }); cells.push(c); steps.append(c); }
    const el = h('div', { class: 'st-row', dataset: { row: r } },
      h('div', { class: 'st-rowhead' }, name, h('div', { class: 'st-var' }, prev.el, varName, next.el), h('div', { class: 'st-c-ms' }, mute.el, solo.el),
        h('div', { class: 'st-c-knobs' }, ...knobs.map(x => x.el))),
      steps);
    return { el, name, varName, mute, solo, knobs, cells, steps };
  });
  const grid = h('div', { class: 'st-grid' }, head, ...rowUi.map(u => u.el));
  setupGridPainting();

  // ---------- keys / synth
  const presetSel = h('select', { class: 'st-select', 'aria-label': 'Synth preset' });
  const cats = [...new Set(PRESETS.map(p => p.cat))];
  for (const c of cats) {
    const og = h('optgroup', { label: c });
    PRESETS.forEach(p => { if (p.cat === c) og.append(h('option', { value: p.name }, p.name)); });
    presetSel.append(og);
  }
  presetSel.onchange = () => { setPreset(presetSel.value); presetSel.blur(); };
  const presetOrder = cats.flatMap(c => PRESETS.filter(p => p.cat === c).map(p => p.name));
  const stepPreset = d => setPreset(presetOrder[(presetOrder.indexOf(project.synth.preset) + d + presetOrder.length) % presetOrder.length]);
  const sk = (key, label, min, max, def, fmt) => knob({ id: `studio.synth.${key}`, label, min, max, value: project.synth[key] ?? def(), def: def(), size: 'sm', color: 'var(--accent)', fmt,
    onChange: v => { project.synth[key] = v; changed(); } });
  const pct = v => `${Math.round(v * 100)}%`, bip = v => `${v > 0 ? '+' : ''}${Math.round(v * 100)}`;
  const synthKnobs = {
    vol: sk('vol', 'Vol', 0, 1, () => 0.75, pct),
    cutoff: sk('cutoff', 'Cutoff', -1, 1, () => 0, bip),
    attack: sk('attack', 'Attack', -1, 1, () => 0, bip),
    release: sk('release', 'Release', -1, 1, () => 0, bip),
    chorus: sk('chorus', 'Chorus', 0, 1, () => graph.synth.preset.chorus || 0, pct),
    reverb: sk('reverb', 'Reverb', 0, 1, () => graph.synth.preset.reverb || 0, pct),
  };
  const modKnob = knob({ id: 'studio.mod', label: 'Mod', min: 0, max: 1, value: 0, def: 0, size: 'sm', fmt: pct, onChange: v => graph.synth.setMod(v) });
  const octVal = h('span', { class: 'st-oct-val num' });
  const octave = d => { project.synth.octave = clamp(project.synth.octave + d, -3, 3); changed(); renderKeys(); };
  const setSustain = on => { graph.synth.setSustain(on); graph.sampler.setSustain(on); };
  const susBtn = button({ id: 'studio.sustain', label: 'Sus', mode: 'toggle', cls: 'outline', color: 'var(--accent)', title: 'Sustain (or use your sustain pedal)', onToggle: on => setSustain(on) });
  const instSeg = segmented({ id: 'studio.inst', aria: 'Instrument', options: [{ value: 'synth', label: 'Synth', title: 'Play the synth presets' }, { value: 'sample', label: 'Sample', title: 'Play an uploaded or grabbed sound across the keys' }],
    value: project.inst, onChange: v => { graph.inst(project).allNotesOff(); chopPads.clear(); project.inst = v; changed(); renderInst(); } });
  const targetSeg = segmented({ id: 'studio.target', aria: 'Keys play', options: [{ value: 'synth', label: 'Synth', title: 'Keys play the synth' }, { value: 'drums', label: 'Drums', title: 'Keys play the drum rows (C = kick, D = snare, D# = clap, F# = hat …)' }],
    value: target, onChange: v => { target = v; renderKeys(); } });
  const mixBtn = button({ id: 'studio.keysInMix', label: 'Keys in Mix', mode: 'toggle', cls: 'outline', color: 'var(--accent)', title: 'Keep your MIDI keyboard playing the synth while the MIX view is open',
    onToggle: on => { keysInMix = on; } });
  const quantSeg = segmented({ id: 'studio.quantize', aria: 'Record quantize', options: [[0, 'Off'], [2, '1/8'], [1, '1/16'], [0.5, '1/32']].map(([v, l]) => ({ value: v, label: l, title: v ? `Snap recorded notes to ${l} notes` : 'Record exactly as played' })),
    value: project.fit.quant, onChange: v => { project.fit.quant = v; autosave(); } });
  const qStrength = knob({ id: 'studio.quantize.strength', label: '', aria: 'Quantize strength', min: 0, max: 1, value: project.fit.qStrength, def: 1, size: 'sm', fmt: v => `Strength ${Math.round(v * 100)}%`,
    onChange: v => { project.fit.qStrength = v; autosave(); } });
  const clearNotes = button({ label: 'Clear notes', title: 'Remove all notes from this pattern', onPress: () => { pushUndo(); pat().notes = []; renderRoll(); changed(); } });
  const midiLed = h('i', { class: 'st-led' });
  const midiText = h('span', { class: 'st-midi-text' });
  const bendBar = h('i', { class: 'st-bendbar' }), modBar = h('i', { class: 'st-modbar' });

  const synthGroup = h('div', { class: 'st-synth-group' },
    h('div', { class: 'st-bar' },
      button({ id: 'studio.preset.prev', label: '◀', cls: 'st-arrow', title: 'Previous preset ([)', onPress: () => stepPreset(-1) }).el,
      presetSel,
      button({ id: 'studio.preset.next', label: '▶', cls: 'st-arrow', title: 'Next preset (])', onPress: () => stepPreset(1) }).el),
    h('div', { class: 'st-knobrow' }, ...Object.values(synthKnobs).map(k => k.el), modKnob.el));
  const samplePanel = mountSamplePanel({
    ctx, engine, library, sampler, graph, get: () => project, changed: () => changed(), onInst: () => renderInst(),
    // slices start at C2: shift the on-screen keys down an octave so they reach them
    onMode: m => { if (m === 'chop' && project.synth.octave === 0) octave(-1); },
    dialog: (title, body, ok, onOk) => confirmBox(title, body, ok, onOk),
  });
  const synthPanel = h('div', { class: 'st-synth' },
    h('div', { class: 'st-bar' }, h('span', { class: 'st-lbl' }, 'Sound'), instSeg.el),
    synthGroup, samplePanel.el,
    h('div', { class: 'st-bar' },
      h('span', { class: 'st-lbl' }, 'Octave'),
      button({ label: '−', cls: 'st-mini', title: 'Octave down (Z)', onPress: () => octave(-1) }).el, octVal,
      button({ label: '+', cls: 'st-mini', title: 'Octave up (X)', onPress: () => octave(1) }).el,
      susBtn.el),
    h('div', { class: 'st-bar' }, h('span', { class: 'st-lbl' }, 'Keys play'), targetSeg.el, mixBtn.el),
    h('div', { class: 'st-midi', title: 'MIDI input' }, midiLed, midiText, h('span', { class: 'st-wheels', title: 'Pitch bend · mod wheel' }, bendBar, modBar)));

  // piano roll lane
  const roll = h('canvas', { class: 'st-roll-canvas', 'aria-label': 'Notes in this pattern. Click empty space to add a note, click a note to delete it.' });
  const rollHead = h('div', { class: 'st-playhead' });
  const rollInfo = h('span', { class: 'st-roll-info num' });
  const rollBox = h('div', { class: 'st-roll' }, roll, rollHead);
  const rollPanel = h('div', { class: 'st-rollpanel' },
    h('div', { class: 'st-bar' }, h('span', { class: 'st-lbl' }, 'Notes'), rollInfo, h('div', { class: 'st-spacer' }), h('span', { class: 'st-lbl' }, 'Rec quantize'), quantSeg.el, qStrength.el,
      button({ label: 'Undo', title: 'Undo (Ctrl+Z)', onPress: () => doUndo() }).el, clearNotes.el),
    rollBox);

  // on-screen piano
  const piano = h('div', { class: 'st-piano', 'aria-label': 'Piano keyboard' });
  const keyEls = new Map();
  const PIANO_LOW = 48, PIANO_OCT = 3;  // C3..B5 before octave shift
  buildPiano();

  const keysSection = h('div', { class: 'st-keys' }, synthPanel, h('div', { class: 'st-keys-right' }, rollPanel, piano));
  const help = h('p', { class: 'st-hint st-keyhint' },
    'Computer keys: A W S E D F T G Y H U J K play notes · Z / X octave · 1–8 kits · [ ] sounds · Space play · Ctrl+Z undo. ',
    'Click a sound name to hear it, ◀ ▶ to swap it. Right-click or scroll a step for softer hits.');
  synthPanel.append(help);

  // ---------- song chain + project
  const nameIn = h('input', { class: 'st-input', type: 'text', maxlength: '80', 'aria-label': 'Project name', value: project.name });
  nameIn.addEventListener('input', () => { project.name = nameIn.value.trim() || 'Untitled beat'; autosave(); });
  nameIn.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === 'Escape') nameIn.blur(); });
  const songList = h('div', { class: 'st-songlist' });
  const songInfo = h('span', { class: 'st-song-info num' });
  const songBtn = button({ id: 'studio.song', label: 'Song mode', mode: 'toggle', cls: 'outline', color: 'var(--accent)', title: 'Play the chain instead of looping one pattern',
    on: project.songMode, onToggle: on => { project.songMode = on; changed(); if (seq.playing) { stop(); play(); } } });
  const playAlong = mountPlayAlong({
    ctx, library, graph, get: () => project, changed: () => changed(), setBpm: b => setBpm(b), setKey: (k, fromBacking) => setKey(k, fromBacking),
    restart: () => { if (seq.playing && !seq.clockOnly) { stop(); play(); } }, loadGroove: i => loadGroove(i), fitNotes: () => fitNotes(), arpChanged: () => arpChanged(),
  });
  const songBody = h('div', { class: 'st-song-body' },
    h('div', { class: 'st-bar' }, songInfo, h('div', { class: 'st-spacer' }), songBtn.el),
    songList,
    button({ label: '+ Add pattern', cls: 'st-add', title: 'Append the current pattern to the song', onPress: () => {
      if (project.song.length >= 64) return; project.song.push({ p: project.current, n: 1 }); renderSong(); changed();
    } }).el,
    h('p', { class: 'st-hint' }, 'Tip: build A as your main groove, B as a variation, then chain them. "Send to DJ" can render the whole song.'),
    h('div', { class: 'st-project' },
      h('span', { class: 'st-lbl' }, 'Project'), nameIn,
      h('div', { class: 'st-group' }, newBtn.el, saveBtn.el, loadBtn.el, fileIn)));
  const tabSeg = segmented({ id: 'studio.sidetab', aria: 'Side panel', options: [{ value: 'play', label: 'Play along' }, { value: 'song', label: 'Song · Project' }], value: 'play',
    onChange: v => { playAlong.el.hidden = v !== 'play'; songBody.hidden = v !== 'song'; } });
  songBody.hidden = true;
  const songPanel = h('div', { class: 'st-song' }, tabSeg.el, playAlong.el, songBody);

  root.append(transport,
    h('div', { class: 'st-main' }, h('div', { class: 'st-drums' }, kitBar, grid), songPanel),
    keysSection);

  // ================================================================== behaviour

  function dragNumber(el, onDelta, step) {
    el.addEventListener('pointerdown', e => {
      e.preventDefault(); el.setPointerCapture(e.pointerId);
      let y = e.clientY, acc = 0;
      el.onpointermove = ev => { acc += (y - ev.clientY) / 4; y = ev.clientY; const n = Math.trunc(acc); if (n) { acc -= n; onDelta(n * (ev.shiftKey ? 0.1 : step)); } };
      el.onpointerup = el.onpointercancel = () => { el.onpointermove = null; };
    });
    el.addEventListener('wheel', e => { e.preventDefault(); onDelta(-Math.sign(e.deltaY) * (e.shiftKey ? 0.1 : step)); }, { passive: false });
  }

  function setBpm(b) {
    const v = Math.round(clamp(b, 60, 200) * 10) / 10;
    if (v === project.bpm) return;
    project.bpm = v; graph.setBackingRate(v); renderTransport(); renderSong(); playAlong.render(); autosave();
  }

  /** Set the Studio key. Parts follow it when "Follow key" is on. */
  function setKey(k, fromBacking) {
    const f = project.fit;
    if (!fromBacking) f.keyAuto = false;
    f.key = { pc: k.pc, scale: k.scale };
    if (f.followKey) project.patterns.forEach(P => {
      if (P.notes.length && P.key && !sameKey(P.key, f.key)) { P.notes.forEach(n => { n.n = clamp(transposeNote(n.n, P.key, f.key), 0, 127); }); P.key = { ...f.key }; }
    });
    changed(); playAlong.render(); renderRoll();
  }
  function fitNotes() {
    const P = pat(), f = project.fit;
    if (!P.notes.length) return toast('This pattern has no notes yet');
    pushUndo();
    if (P.key && !sameKey(P.key, f.key)) P.notes.forEach(n => { n.n = clamp(transposeNote(n.n, P.key, f.key), 0, 127); });
    else P.notes.forEach(n => { n.n = snap(n.n, f.key); });
    P.key = { ...f.key };
    renderRoll(); changed(); toast(`Notes fitted to ${keyName(f.key)}`, 'ok');
  }
  /** Copy a preset groove into the current pattern: drums + its main part, kit, tempo, key and sound. */
  function loadGroove(i) {
    const g = GROOVES[i]; if (!g) return;
    pushUndo();
    const parts = grooveParts(g), P = pat();
    P.steps = parts.steps; P.drums = parts.drums;
    P.notes = (g.main === 'bass' ? parts.bass : parts.chords).map(n => ({ ...n }));
    P.key = { ...g.key };
    applyKit(project, g.kit);
    project.swing = g.swing; project.inst = 'synth';
    project.synth.preset = g.main === 'bass' ? g.bassPreset : g.chordPreset; project.synth.chorus = null; project.synth.reverb = null; project.synth.octave = 0;
    setBpm(g.bpm);
    project.fit.key = { ...g.key };
    changed(); renderAll();
    toast(`${g.name} groove loaded into pattern ${PATTERN_NAMES[project.current]}`, 'ok');
  }

  function setKit(i) {
    applyKit(project, i); kitSeg.set(i, true);
    INSTRUMENTS.forEach((_, r) => renderRow(r));
    changed(); setText(kitName, KITS[i].name);
    if (!seq.playing) { // audition the kit: kick, hat, clap
      [[0, 0], [3, 0.13], [2, 0.26]].forEach(([r, d]) => setTimeout(() => graph.audition(project, r), d * 1000));
    }
  }

  function setPreset(name) {
    project.synth.preset = name; project.synth.chorus = null; project.synth.reverb = null;
    changed();
    synthKnobs.chorus.set(graph.synth.preset.chorus || 0, true);
    synthKnobs.reverb.set(graph.synth.preset.reverb || 0, true);
    presetSel.value = name;
    if (!lit.size) { // instant audition
      const bass = graph.synth.preset.cat === 'Bass';
      graph.synth.playNote(bass ? 48 : 60, 0.8, ctx.currentTime + 0.01, bass ? 0.3 : 0.45);
    }
  }

  function selectPattern(i) {
    project.current = i; page = 0;
    stepsSeg.set(pat().steps, true);
    renderTransport(); renderGrid(); renderRoll(); autosave();
  }

  function afterPatternEdit() { stepsSeg.set(pat().steps, true); renderGrid(); renderRoll(); renderTransport(); changed(); }

  function doUndo() {
    const u = undo.pop();
    if (!u) return toast('Nothing to undo');
    project.patterns[u.i] = u.p;
    if (u.i !== project.current) selectPattern(u.i); else afterPatternEdit();
  }

  function play() {
    engine.resume();
    if (seq.clockOnly) seq.stop();
    let at;
    const mt = project.syncDj && engine.masterTempo();
    if (mt) {
      setBpm(mt.bpm);
      const d = engine.decks[mt.deck], ph = d.state.playing ? d.getPhase() : null;
      if (ph != null) at = ctx.currentTime + (1 - ph) * (240 / mt.bpm);   // start on the DJ's next bar
      if (at != null && at - ctx.currentTime < 0.05) at += 240 / mt.bpm;   // too close to schedule in time: the bar after
    }
    seq.start(at);
  }
  /**
   * Keep a synced Studio on the DJ master's bar grid: compare the bar phase of the next step
   * to schedule with the master deck's phase at that time and slide the scheduler by at most
   * 2 ms a frame. Errors over 60 ms are left alone (the Studio was started off the grid, or the
   * DJ jumped): pressing play again re-aligns to the next bar.
   */
  function phaseLock(mt) {
    const d = engine.decks[mt.deck];
    if (!d?.state.playing || !(mt.bpm > 0)) return;
    const ph = d.getPhase();
    if (ph == null) return;
    const bar = 240 / mt.bpm, now = ctx.currentTime;
    let e = (seq.abs % 16) / 16 - (ph + (seq.next - now) / bar);
    e -= Math.round(e);
    const es = e * bar;   // seconds, + = Studio ahead
    if (Math.abs(es) > 0.0005 && Math.abs(es) < 0.06) seq.nudge(clamp(es * 0.15, -0.002, 0.002));
    seq.phaseError = es;
  }
  function stop() {
    seq.stop(); closeTake();
    if (recArmed) { recArmed = false; recBtn.setOn(false); }
  }
  function togglePlay() { if (seq.playing && !seq.clockOnly) stop(); else play(); }
  function toggleRec() {
    recArmed = !recArmed; recBtn.setOn(recArmed);
    if (recArmed && (!seq.playing || seq.clockOnly)) play();
    if (!recArmed) closeTake();
  }
  function closeTake() {
    takeOpen = false;
    for (const n of [...pending.keys()]) finishRecorded(n);
  }

  // ---------- grid painting (click / drag across steps, right-click or wheel for velocity)
  function setupGridPainting() {
    let paint = null;
    const cellAt = (x, y) => { const el = document.elementFromPoint(x, y); return el?.classList?.contains('st-cell') ? el : null; };
    const apply = c => {
      const r = +c.parentElement.dataset.row, s = page * PAGE + +c.dataset.i;
      if (s >= pat().steps || paint.done.has(c)) return;
      paint.done.add(c);
      pat().drums[r][s] = paint.v; renderCell(r, +c.dataset.i);
      if (paint.v && !seq.playing) graph.audition(project, r, 0.8);
    };
    grid.addEventListener('pointerdown', e => {
      const c = e.target.closest?.('.st-cell');
      if (!c || e.button !== 0) return;
      e.preventDefault(); grid.setPointerCapture(e.pointerId);
      const r = +c.parentElement.dataset.row, s = page * PAGE + +c.dataset.i;
      if (s >= pat().steps) return;
      pushUndo();
      paint = { v: pat().drums[r][s] ? 0 : 3, done: new Set() };
      apply(c);
    });
    grid.addEventListener('pointermove', e => { if (paint) { const c = cellAt(e.clientX, e.clientY); if (c) apply(c); } });
    const end = () => { if (paint) { paint = null; changed(); } };
    grid.addEventListener('pointerup', end); grid.addEventListener('pointercancel', end);
    const velStep = (c, d) => {
      const r = +c.parentElement.dataset.row, s = page * PAGE + +c.dataset.i, row = pat().drums[r];
      if (s >= pat().steps || !row[s]) return;
      row[s] = d ? clamp(row[s] + d, 1, 3) : (row[s] === 1 ? 3 : row[s] - 1);
      renderCell(r, +c.dataset.i); changed();
    };
    grid.addEventListener('contextmenu', e => { const c = e.target.closest?.('.st-cell'); if (c) { e.preventDefault(); velStep(c, 0); } });
    grid.addEventListener('wheel', e => { const c = e.target.closest?.('.st-cell'); if (c && pat().drums[+c.parentElement.dataset.row][page * PAGE + +c.dataset.i]) { e.preventDefault(); velStep(c, e.deltaY < 0 ? 1 : -1); } }, { passive: false });
  }

  function flashRow(r) { const n = rowUi[r].name; n.classList.remove('is-hit'); void n.offsetWidth; n.classList.add('is-hit'); }

  // ---------- note input (MIDI, keyboard, mouse all land here)
  // Drums mode + chopped sample: keys act as pads, slice 1, 2, 3 … from the first key of each
  // source (MIDI from C2, computer keys from A, on-screen piano from its lowest key).
  const chopPads = new Map();
  function chopPad(note, src) {
    const base = src === 'kb' ? 60 : src === 'mouse' ? PIANO_LOW : CHOP_BASE, n = Math.max(1, graph.sampler.slices.length);
    const mapped = CHOP_BASE + (((note - base) % n) + n) % n - project.synth.octave * 12; // fitPitches adds the octave back
    chopPads.set(note, mapped);
    return mapped;
  }
  /** Live input pitch -> the pitches to play (octave, scale lock, chords). */
  function fitPitches(note) {
    const f = project.fit;
    let n = note + project.synth.octave * 12;
    if (project.inst === 'sample' && project.sample.mode === 'chop') return [n];   // slices are keys, not pitches
    if (f.scaleLock || f.chord) n = snap(n, f.key);
    return f.chord ? chordFor(n, f.key, f.chord) : [n];
  }
  function noteOn(note, vel, src) {
    engine.resume();
    lastVel = vel;
    const chopKeys = project.inst === 'sample' && project.sample.mode === 'chop';
    // Chopped sample: keys are slice pads whichever target is selected (computer key A / the lowest
    // on-screen key / MIDI C2 = slice 1). Without this, SYNTH target sent raw pitches that only hit
    // slices when they happened to fall on C2 + n, so most computer keys played nothing.
    if (chopKeys && src !== 'roll') note = chopPad(note, src);
    else if (target === 'drums' && src !== 'roll') {
      const r = drumRowFor(note);
      graph.hit(project, r, Math.max(0.15, vel), ctx.currentTime + 0.003); flashRow(r);
      if (recArmed && seq.playing) recordDrum(r, vel);
      lit.add(note); renderLit();
      return;
    }
    lit.add(note); renderLit();
    const pitches = fitPitches(note), inst = graph.inst(project);
    if (project.fit.arp.on) {
      pitches.forEach(n => arp.press(n, vel, project.fit.arp.latch));
      arpChanged();
      return;
    }
    releaseInput(note);
    sounding.set(note, pitches);
    for (const n of pitches) { pitchCount.set(n, (pitchCount.get(n) || 0) + 1); inst.noteOn(n, vel); }
    if (recArmed && seq.playing && !seq.clockOnly) {
      const pos = seq.position();
      if (pos) {
        openTake(project.patterns[pos.pat]);
        pending.set(note, { ...pos, pitches, v: vel, t0: ctx.currentTime });
      }
    }
  }
  function releaseInput(note) {
    const ps = sounding.get(note); if (!ps) return;
    sounding.delete(note);
    const inst = graph.inst(project);
    for (const n of ps) {
      const c = (pitchCount.get(n) || 1) - 1;
      if (c <= 0) { pitchCount.delete(n); inst.noteOff(n); } else pitchCount.set(n, c);
    }
  }
  function noteOff(note) {
    if (chopPads.has(note)) { const m = chopPads.get(note); chopPads.delete(note); note = m; }
    else if (target === 'drums') { lit.delete(note); renderLit(); return; }
    lit.delete(note); renderLit();
    if (project.fit.arp.on) {
      fitPitches(note).forEach(n => arp.release(n));
      arpChanged();
      return;
    }
    releaseInput(note);
    finishRecorded(note);
  }
  /** First recorded event of a take: one undo step, and remember which key the part is in. */
  function openTake(P) {
    if (!takeOpen) { pushUndo(); takeOpen = true; }
    if (!P.notes.length || !P.key) P.key = { ...project.fit.key };
  }

  // ---------- arpeggiator, clocked by the sequencer (or by a silent clock while stopped)
  let arpStopTimer = 0;
  function arpChanged() {
    const A = project.fit.arp;
    if (!A.on) { arp.clear(); if (seq.clockOnly) seq.stop(); return; }
    const active = arp.active(A.latch);
    if (active && !seq.playing) { clearTimeout(arpStopTimer); seq.start(undefined, true); }
    if (!active && seq.clockOnly) { clearTimeout(arpStopTimer); arpStopTimer = setTimeout(() => { if (seq.clockOnly && !arp.active(project.fit.arp.latch)) seq.stop(); }, 400); }
  }
  function arpClock({ t, sd, abs, pat, step, clockOnly }) {
    const A = project.fit.arp;
    if (!A.on || !arp.active(A.latch)) return;
    const inst = graph.inst(project), rate = A.rate;
    for (let k = 0; k * rate < 1 || k === 0; k++) {
      if (rate >= 1 && abs % rate !== 0) return;
      const n = arp.next(A.mode, A.oct, A.latch), v = arp.velocity(A.latch);
      if (n == null) return;
      const len = rate * A.gate, at = t + k * rate * sd;
      inst.playNote(n, v, at, len * sd);
      if (recArmed && !clockOnly && pat != null) {
        const P = project.patterns[pat], s = step + k * rate;
        openTake(P);
        P.notes = P.notes.filter(x => !(x.n === n && Math.abs(x.s - s) < 1e-3));   // a looping take overwrites, not stacks
        P.notes.push({ s, l: len, n, v: Math.round(v * 100) / 100 });
        rollDirty = true;
      }
      if (rate >= 1) return;
    }
  }
  function drumRowFor(note) {
    const gm = INSTRUMENTS.findIndex(i => i.gm === note);
    return gm >= 0 ? gm : PC_TO_ROW[note % 12];
  }
  function recordDrum(r, vel) {
    const pos = seq.position(); if (!pos) return;
    const p = project.patterns[pos.pat];
    if (!takeOpen) { pushUndo(); takeOpen = true; }
    const s = Math.round(pos.step) % p.steps;
    p.drums[r][s] = levelOf(vel);
    if (pos.pat === project.current) renderGrid();
    autosave();
  }
  function finishRecorded(note) {
    const r = pending.get(note); if (!r) return;
    pending.delete(note);
    const p = project.patterns[r.pat], sd = stepDur(project.bpm), q = project.fit.quant, k = project.fit.qStrength;
    // stored notes are the pitches that sounded, so octave shift doesn't move recorded parts
    let s = r.step, l = Math.max(0.25, (ctx.currentTime - r.t0) / sd);
    if (q) { s += (Math.round(s / q) * q - s) * k; l = Math.max(q, Math.round(l / q) * q); }
    s = ((s % p.steps) + p.steps) % p.steps;
    for (const n of r.pitches) p.notes.push({ s: Math.min(s, p.steps - 0.01), l: Math.min(l, MAX_STEPS), n, v: Math.round(r.v * 100) / 100 });
    if (r.pat === project.current) renderRoll();
    autosave();
  }

  // MIDI keyboard
  const isMapped = m => Object.values(settings.get('midiMappings') || {}).some(x => x && x.type === (m.type === 'cc' ? 'cc' : 'note') && x.number === m.number && (x.channel == null || x.channel === m.channel));
  let midiFlash = 0;
  bus.on('midi:message', m => {
    if (!(shown || keysInMix)) return;
    if (m.type !== 'pitchbend' && m.type !== 'other' && isMapped(m)) return;  // DJ controls own mapped keys/knobs
    midiFlash = performance.now();
    // The keyboard plays at its real pitch: undo the on-screen octave shift the synth applies to live keys.
    const n = target === 'drums' ? m.number : m.number - project.synth.octave * 12;
    if (m.type === 'noteon') noteOn(n, Math.pow(m.value / 127, 0.8), 'midi');
    else if (m.type === 'noteoff') noteOff(n);
    else if (m.type === 'pitchbend') { graph.synth.setBend(m.value); graph.sampler.setBend(m.value); bendBar.style.setProperty('--v', m.value.toFixed(3)); }
    else if (m.type === 'cc' && m.number === 64) { const on = m.value >= 64; setSustain(on); susBtn.setOn(on); }
    else if (m.type === 'cc' && m.number === 1) { modKnob.set(m.value / 127); }
    else if (m.type === 'cc' && (m.number === 123 || m.number === 120)) { graph.synth.allNotesOff(); graph.sampler.allNotesOff(); arp.clear(); arpChanged(); sounding.clear(); pitchCount.clear(); lit.clear(); renderLit(); }
  });
  bus.on('midi:status', renderMidi);
  startMidi().catch(() => { });

  // Computer keyboard: capture phase so DJ shortcuts don't also fire while the studio is shown.
  window.addEventListener('keydown', e => {
    if (!shown || e.ctrlKey && e.code !== 'KeyZ' || e.metaKey && e.code !== 'KeyZ' || e.altKey || isTextField(e.target)) return;
    if (document.querySelector('dialog[open], .st-dialog:not([hidden])') && !root.contains(e.target)) return;
    const handled = handleKey(e);
    if (handled) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  window.addEventListener('keyup', e => {
    if (!kbHeld.has(e.code)) return;
    noteOff(kbHeld.get(e.code)); kbHeld.delete(e.code);
    e.stopImmediatePropagation();
  }, true);
  window.addEventListener('blur', () => { for (const n of kbHeld.values()) noteOff(n); kbHeld.clear(); });

  function handleKey(e) {
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') { doUndo(); return true; }
    if (sendDlg && !sendDlg.hidden) { if (e.key === 'Escape') closeSend(); return e.key === 'Escape'; }
    if (e.code in KEYMAP) {
      if (!e.repeat && !kbHeld.has(e.code)) { const n = 60 + KEYMAP[e.code]; kbHeld.set(e.code, n); noteOn(n, 0.8, 'kb'); }
      return true;
    }
    if (e.repeat) return ['Space', 'KeyZ', 'KeyX'].includes(e.code);
    if (e.code === 'KeyZ') { octave(-1); return true; }
    if (e.code === 'KeyX') { octave(1); return true; }
    if (e.code === 'Space') { togglePlay(); return true; }
    if (/^Digit[1-8]$/.test(e.code)) { setKit(+e.code.slice(5) - 1); return true; }
    if (e.code === 'BracketLeft') { stepPreset(-1); return true; }
    if (e.code === 'BracketRight') { stepPreset(1); return true; }
    return false;
  }

  // ---------- piano
  function buildPiano() {
    const whites = [];
    for (let n = PIANO_LOW; n < PIANO_LOW + PIANO_OCT * 12 + 1; n++) if (![1, 3, 6, 8, 10].includes(n % 12)) whites.push(n);
    const wW = 100 / whites.length;
    for (let n = PIANO_LOW; n < PIANO_LOW + PIANO_OCT * 12 + 1; n++) {
      const black = [1, 3, 6, 8, 10].includes(n % 12);
      const wi = whites.indexOf(black ? n - 1 : n);
      const el = h('div', { class: black ? 'st-key black' : 'st-key white', dataset: { note: n },
        style: black ? { left: `calc(${(wi + 1) * wW}% - ${wW * 0.3}%)`, width: `${wW * 0.6}%` } : { left: `${wi * wW}%`, width: `${wW}%` } },
        h('span', { class: 'st-key-lbl' }));
      keyEls.set(n, el); piano.append(el);
    }
    const ptrs = new Map();
    const keyAt = (x, y) => document.elementFromPoint(x, y)?.closest?.('.st-key');
    const vel = (k, e) => { // lower on the key = louder, like the travel of a real key
      const r = k.getBoundingClientRect(); return clamp(0.45 + 0.55 * (e.clientY - r.top) / r.height, 0.3, 1);
    };
    piano.addEventListener('pointerdown', e => {
      const k = e.target.closest('.st-key'); if (!k) return;
      e.preventDefault(); piano.setPointerCapture(e.pointerId);
      const n = +k.dataset.note; ptrs.set(e.pointerId, n); noteOn(n, vel(k, e), 'mouse');
    });
    piano.addEventListener('pointermove', e => {
      if (!ptrs.has(e.pointerId)) return;
      const k = keyAt(e.clientX, e.clientY); if (!k) return;
      const n = +k.dataset.note, old = ptrs.get(e.pointerId);
      if (n !== old) { noteOff(old); ptrs.set(e.pointerId, n); noteOn(n, vel(k, e), 'mouse'); }
    });
    const up = e => { if (ptrs.has(e.pointerId)) { noteOff(ptrs.get(e.pointerId)); ptrs.delete(e.pointerId); } };
    piano.addEventListener('pointerup', up); piano.addEventListener('pointercancel', up);
  }

  // ---------- piano roll canvas
  let rollRange = [48, 72];
  function renderRoll() {
    fitCanvas(roll);
    const g = roll.getContext('2d'), W = roll.width, H = roll.height, P = pat(), dpr = window.devicePixelRatio || 1;
    const ns = P.notes.map(n => n.n);
    let lo = Math.min(48, ...ns), hi = Math.max(72, ...ns.map(n => n + 1));
    if (hi - lo < 24) hi = lo + 24;
    rollRange = [lo, hi];
    const rowH = H / (hi - lo), colW = W / P.steps;
    g.clearRect(0, 0, W, H);
    for (let n = lo; n < hi; n++) {
      if ([1, 3, 6, 8, 10].includes(n % 12)) { g.fillStyle = '#0d0f12'; g.fillRect(0, H - (n - lo + 1) * rowH, W, rowH); }
      if (n % 12 === 0) { g.fillStyle = '#262930'; g.fillRect(0, H - (n - lo) * rowH - dpr * 0.5, W, dpr); }
    }
    for (let s = 0; s <= P.steps; s++) {
      g.fillStyle = s % 16 === 0 ? '#3a3f49' : s % 4 === 0 ? '#2a2e36' : '#16181c';
      g.fillRect(Math.round(s * colW), 0, s % 4 === 0 ? dpr : Math.max(1, dpr * 0.5), H);
    }
    for (const n of P.notes) {
      if (n.s >= P.steps) continue;
      const x = n.s * colW, y = H - (n.n - lo + 1) * rowH, w = Math.max(2 * dpr, Math.min(n.l, P.steps - n.s) * colW - dpr);
      g.globalAlpha = 0.45 + 0.55 * n.v;
      g.fillStyle = '#ff9f2e'; g.fillRect(x, y + dpr * 0.5, w, Math.max(dpr, rowH - dpr));
    }
    g.globalAlpha = 1;
    g.fillStyle = '#7e8491'; g.font = `${9 * dpr}px Inter, sans-serif`;
    for (let n = lo; n < hi; n++) if (n % 12 === 0) g.fillText(noteName(n), 3 * dpr, H - (n - lo) * rowH - 2 * dpr);
    setText(rollInfo, `${PATTERN_NAMES[project.current]} · ${P.notes.length} note${P.notes.length === 1 ? '' : 's'}`);
  }
  roll.addEventListener('pointerdown', e => {
    e.preventDefault();
    const r = roll.getBoundingClientRect(), P = pat();
    const s = (e.clientX - r.left) / r.width * P.steps;
    const note = rollRange[0] + Math.floor((1 - (e.clientY - r.top) / r.height) * (rollRange[1] - rollRange[0]));
    pushUndo();
    const hit = P.notes.findIndex(n => n.n === note && s >= n.s && s < n.s + Math.max(n.l, 0.5));
    if (hit >= 0) P.notes.splice(hit, 1);
    else {
      P.notes.push({ s: Math.floor(s), l: 1, n: note, v: lastVel });
      graph.synth.playNote(note, lastVel, ctx.currentTime + 0.005, 0.25);
    }
    renderRoll(); changed();
  });
  new ResizeObserver(() => { if (shown) renderRoll(); }).observe(rollBox);

  // ---------- song list
  function renderSong() {
    songList.textContent = '';
    project.song.forEach((e, i) => {
      const sel = h('select', { class: 'st-select st-song-pat', 'aria-label': `Song part ${i + 1} pattern` },
        ...PATTERN_NAMES.map((n, pi) => h('option', { value: pi }, `Pattern ${n}`)));
      sel.value = e.p;
      sel.onchange = () => { e.p = +sel.value; sel.blur(); renderSong(); changed(); };
      const cnt = h('span', { class: 'st-song-n num' }, `×${e.n}`);
      songList.append(h('div', { class: 'st-song-row', dataset: { i } },
        h('span', { class: 'st-song-idx num' }, String(i + 1).padStart(2, '0')), sel,
        button({ label: '−', cls: 'st-mini', title: 'Fewer repeats', onPress: () => { e.n = Math.max(1, e.n - 1); renderSong(); changed(); } }).el, cnt,
        button({ label: '+', cls: 'st-mini', title: 'More repeats', onPress: () => { e.n = Math.min(16, e.n + 1); renderSong(); changed(); } }).el,
        button({ label: '×', cls: 'st-mini', title: 'Remove', onPress: () => { if (project.song.length > 1) { project.song.splice(i, 1); renderSong(); changed(); } } }).el));
    });
    const steps = songSteps(project), secs = steps * stepDur(project.bpm);
    setText(songInfo, `${steps / 16} bars · ${Math.floor(secs / 60)}:${String(Math.round(secs % 60)).padStart(2, '0')}`);
  }

  // ---------- renderers
  function renderCell(r, i) {
    const s = page * PAGE + i, c = rowUi[r].cells[i], P = pat();
    c.dataset.v = s < P.steps ? P.drums[r][s] : 0;
    setClass(c, 'is-out', s >= P.steps);
  }
  function renderRow(r) {
    const R = project.rows[r], u = rowUi[r];
    setText(u.varName, variationName(r, R.variation));
    u.mute.setOn(R.mute); u.solo.setOn(R.solo);
    ['vol', 'pan', 'tune', 'decay', 'tone'].forEach((k, i) => u.knobs[i].set(R[k], true));
    for (let i = 0; i < PAGE; i++) renderCell(r, i);
  }
  function renderGrid() {
    const P = pat();
    pageSeg.el.hidden = P.steps <= PAGE;
    if (page * PAGE >= P.steps) page = 0;
    pageSeg.set(page, true);
    [...pageSeg.el.children].forEach((b, i) => { b.hidden = i * PAGE >= P.steps; });
    headCells.forEach((c, i) => { setText(c, String(page * PAGE + i + 1)); setClass(c, 'is-beat', i % 4 === 0); });
    INSTRUMENTS.forEach((_, r) => renderRow(r));
  }
  function renderTransport() {
    setText(bpmVal, project.bpm.toFixed(1));
    patBtns.forEach((b, i) => {
      b.setOn(i === project.current);
      const P = project.patterns[i];
      setClass(b.el, 'has-data', P.notes.length || P.drums.some(r => r.some(Boolean)));
    });
    syncBtn.setOn(project.syncDj);
    songBtn.setOn(project.songMode);
  }
  function renderKeys() {
    setText(octVal, `${project.synth.octave > 0 ? '+' : ''}${project.synth.octave}`);
    for (const [n, el] of keyEls) {
      const kb = n - 60;
      el.firstChild.textContent = KEY_LABEL[kb] ?? (n % 12 === 0 ? noteName(n + project.synth.octave * 12) : '');
      el.title = target === 'drums' ? INSTRUMENTS[drumRowFor(n)].name : noteName(n + project.synth.octave * 12);
    }
  }
  function renderInst() {
    instSeg.set(project.inst, true);
    synthGroup.hidden = project.inst !== 'synth';
    samplePanel.el.hidden = project.inst !== 'sample';
    synthPanel.classList.toggle('is-sample', project.inst === 'sample');
    if (project.inst === 'sample') samplePanel.render();
  }
  function renderLit() { for (const [n, el] of keyEls) setClass(el, 'is-down', lit.has(n)); }
  function renderMidi() {
    const names = (midi.inputs || []).map(i => i.name).filter(Boolean);
    setClass(midiLed, 'is-ok', midi.available && names.length);
    setClass(midiLed, 'is-off', !midi.available);
    setText(midiText, !midi.available ? (midi.reason || 'MIDI unavailable') : names.length ? `MIDI: ${names.join(', ')}` : 'MIDI ready — connect a keyboard (it appears here automatically)');
    midiText.title = midiText.textContent;
  }
  function renderAll() {
    setText(kitName, KITS[project.kit].name); kitSeg.set(project.kit, true);
    stepsSeg.set(pat().steps, true);
    swingKnob.set(project.swing, true); masterKnob.set(project.master, true);
    for (const k in synthKnobs) synthKnobs[k].set(project.synth[k] ?? (k === 'chorus' || k === 'reverb' ? graph.synth.preset[k] || 0 : 0), true);
    presetSel.value = project.synth.preset;
    nameIn.value = project.name;
    quantSeg.set(project.fit.quant, true); qStrength.set(project.fit.qStrength, true);
    renderInst(); playAlong.render();
    renderTransport(); renderGrid(); renderKeys(); renderSong(); renderMidi(); renderRoll();
  }

  // ---------- per-frame: playhead, DJ tempo follow, MIDI activity
  let shownIdx = -1, shownEntry = -2, rollDirty = false;
  function markColumn(i, on) {
    if (i < 0) return;
    setClass(headCells[i], 'is-now', on);
    for (const u of rowUi) setClass(u.cells[i], 'is-now', on);
  }
  onFrame(now => {
    if (project.syncDj) {
      // Follow the DJ tempo exactly: rounding to 0.1 BPM (and ignoring moves under 0.05) let the
      // Studio drift by up to a 16th note over 5 minutes against a deck at, say, 124.44 BPM.
      const mt = engine.masterTempo();
      if (mt && Math.abs(mt.bpm - project.bpm) > 1e-4) {
        const shown = project.bpm.toFixed(1);
        project.bpm = clamp(mt.bpm, 60, 200); graph.setBackingRate(project.bpm);
        if (project.bpm.toFixed(1) !== shown) { renderTransport(); autosave(); }
      }
      if (mt && seq.playing && !seq.clockOnly) phaseLock(mt);
    }
    if (!shown) return;
    if (rollDirty) { rollDirty = false; renderRoll(); }
    const cur = seq.playing && !seq.clockOnly ? seq.poll() : null;
    const step = cur && cur.pat === project.current ? cur.step : -1;
    setClass(playBtn.el, 'is-on', seq.playing);
    // follow the playhead across pages of long patterns
    if (step >= 0 && pat().steps > PAGE && Math.floor(step / PAGE) !== page) { page = Math.floor(step / PAGE); renderGrid(); }
    const idx = step >= 0 && Math.floor(step / PAGE) === page ? step % PAGE : -1;
    if (idx !== shownIdx) { markColumn(shownIdx, false); markColumn(idx, true); shownIdx = idx; }
    if (step >= 0) {
      const pos = seq.position();
      rollHead.style.transform = `translateX(${(pos ? pos.step : step) / pat().steps * rollBox.clientWidth}px)`;
    }
    setClass(rollHead, 'is-on', step >= 0);
    const entry = cur && project.songMode ? cur.entry : -1;
    if (entry !== shownEntry) { [...songList.children].forEach((r, i) => setClass(r, 'is-now', i === entry)); shownEntry = entry; }
    setClass(midiLed, 'is-act', now - midiFlash < 90);
    modBar.style.setProperty('--v', graph.synth.mod.toFixed(3));
  });

  // ================================================================== project files

  async function saveProject() {
    const name = (project.name || 'beat').replace(/[^\w\- ]+/g, '').trim() || 'beat';
    try { await saveFile(`${name}.afterhours.json`, new Blob([JSON.stringify(project, null, 1)], { type: 'application/json' })); toast('Project saved', 'ok'); }
    catch (e) { toast(e?.code === 'declined' ? 'Save cancelled' : 'Could not save the project here', e?.code === 'declined' ? 'info' : 'warn'); }
  }
  async function loadProjectFile(f) {
    fileIn.value = '';
    if (!f) return;
    try {
      project = normalizeProject(JSON.parse(await f.text()), project.bpm);
      undo.length = 0; graph.apply(project); renderAll(); autosave();
      samplePanel.restore(); playAlong.restore();
      toast(`Loaded "${project.name}"`, 'ok');
    } catch (e) { console.warn('[studio] project load failed', e); toast('That file is not an Afterhours Studio project (.json). Choose a project you saved with Save.', 'error'); }
  }
  function askNew() {
    confirmBox('Start a new project?', 'Your current beat is replaced. Save it first if you want to keep it.', 'New project', () => {
      stop(); project = newProject(project.bpm);
      project.patterns.forEach(p => { p.drums.forEach(r => r.fill(0)); p.notes = []; });
      undo.length = 0; graph.sampleBuffer = null; graph.setBacking(null); graph.apply(project); renderAll(); autosave();
    });
  }
  function confirmBox(title, text, okLabel, onOk) {
    const box = h('div', { class: 'st-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'st-dlg' }, h('h3', null, title), Array.isArray(text) ? h('div', { class: 'st-dlg-body' }, text) : h('p', null, text),
        h('div', { class: 'st-dlg-btns' },
          button({ label: 'Cancel', onPress: () => box.remove() }).el,
          button({ label: okLabel, cls: 'st-send', onPress: () => { box.remove(); onOk(); } }).el)));
    root.append(box);
  }

  // ================================================================== Send to DJ
  let sendDlg = null;
  const sendOpts = { bars: 16, dest: -1, title: '', backing: true };
  function openSend() {
    if (!library?.addBlob) { toast('The library is not available, so beats cannot be sent to the DJ right now', 'error'); return; }
    if (sendDlg) sendDlg.remove();
    const hasSong = project.song.length > 0;
    const title = h('input', { class: 'st-input', type: 'text', maxlength: '80', 'aria-label': 'Track title', value: sendOpts.title || `${project.name === 'Untitled beat' ? 'Studio beat' : project.name} ${Math.round(project.bpm)}` });
    const info = h('p', { class: 'st-dlg-info num' });
    const status = h('p', { class: 'st-dlg-status' });
    const upd = () => {
      const song = sendOpts.bars === 'song', steps = bounceSteps(project, sendOpts.bars, song), secs = steps * stepDur(project.bpm);
      setText(info, `${steps / 16} bars at ${project.bpm} BPM · ${Math.floor(secs / 60)}:${(secs % 60).toFixed(1).padStart(4, '0')} · WAV 44.1 kHz stereo`);
    };
    const lenSeg = segmented({ aria: 'Length', options: [4, 8, 16, 32, 64].map(b => ({ value: b, label: `${b} bars` })).concat(hasSong ? [{ value: 'song', label: 'Song' }] : []),
      value: sendOpts.bars, onChange: v => { sendOpts.bars = v; upd(); } });
    const hasBacking = !!graph.backing;
    const backSeg = segmented({ aria: 'Backing', options: [{ value: true, label: 'Include backing' }, { value: false, label: 'Only my parts' }], value: sendOpts.backing && hasBacking, onChange: v => { sendOpts.backing = v; } });
    const destSeg = segmented({ aria: 'Destination', options: [{ value: -1, label: 'Library only' }, ...[0, 1, 2, 3].map(d => ({ value: d, label: `+ Deck ${d + 1}` }))],
      value: sendOpts.dest, onChange: v => { sendOpts.dest = v; } });
    const go = button({ id: 'studio.send.go', label: 'Render & send', cls: 'st-send', onPress: async () => {
      go.el.disabled = true; status.textContent = 'Rendering…';
      sendOpts.title = title.value.trim();
      try {
        const res = await sendToDj({ title: sendOpts.title, bars: sendOpts.bars, deck: sendOpts.dest, backing: hasBacking && sendOpts.backing });
        status.textContent = `Added "${res.track.title}" to the library.`;
        setTimeout(closeSend, 500);
      } catch (e) {
        console.error('[studio] send failed', e);
        status.textContent = `Could not send: ${e.message || e}`; go.el.disabled = false;
      }
    } });
    sendDlg = h('div', { class: 'st-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Send to DJ' },
      h('div', { class: 'st-dlg' },
        h('h3', null, 'Send beat to the DJ'),
        h('label', { class: 'st-field' }, h('span', { class: 'st-lbl' }, 'Title'), title),
        h('div', { class: 'st-field' }, h('span', { class: 'st-lbl' }, 'Length'), lenSeg.el),
        hasBacking ? h('div', { class: 'st-field' }, h('span', { class: 'st-lbl' }, `Backing (${graph.backing.kind === 'groove' ? graph.backing.groove.name + ' groove' : graph.backing.title})`), backSeg.el) : null,
        h('div', { class: 'st-field' }, h('span', { class: 'st-lbl' }, 'Then'), destSeg.el),
        info, status,
        h('div', { class: 'st-dlg-btns' }, button({ label: 'Cancel', onPress: () => closeSend() }).el, go.el)));
    sendDlg.addEventListener('pointerdown', e => { if (e.target === sendDlg) closeSend(); });
    root.append(sendDlg); upd(); title.focus(); title.select();
  }
  function closeSend() { sendDlg?.remove(); sendDlg = null; }

  /**
   * Render the beat and add it to the library. bars: number | 'song'; deck: -1 (library only) or 0..3.
   * Resolves {track, buffer}. Exposed on the returned API too (used by tests / other panels).
   */
  async function sendToDj({ title, bars = 16, deck = -1, backing = false } = {}) {
    const song = bars === 'song';
    const snapshot = JSON.parse(JSON.stringify(project));
    // the offline render plays the very same sample AudioBuffer (and backing) as the live keys
    const buffer = await renderSteps(snapshot, bounceSteps(snapshot, bars, song), song, 44100, { sampleBuffer: graph.sampleBuffer, backing: backing ? graph.backing : null });
    const blob = audioBufferToWav(buffer);
    const genre = `Studio · ${KITS[snapshot.kit].name}`;
    const track = await library.addBlob(blob, {
      title: title || `Studio beat ${Math.round(snapshot.bpm)}`, artist: 'Me', genre, source: 'studio', bpm: snapshot.bpm,
      comment: `Made in Afterhours Studio · ${snapshot.bpm} BPM · ${song ? 'song' : `${bars} bars`}`,
    });
    bus.emit('studio:bounced', deck >= 0 ? { trackId: track.id, deck } : { trackId: track.id });
    if (deck >= 0) bus.emit('deck:load-request', { deck, trackId: track.id });
    toast(deck >= 0 ? `"${track.title}" sent to Deck ${deck + 1}` : `"${track.title}" added to Studio Beats`, 'ok');
    return { track, buffer };
  }

  // ================================================================== mount
  renderAll();
  samplePanel.restore(); playAlong.restore();
  setTimeout(() => graph.warmAll(project), 1500);
  // drop an audio file on the keys panel -> sample instrument
  keysSection.addEventListener('dragover', e => { if ([...(e.dataTransfer?.items || [])].some(i => i.kind === 'file')) { e.preventDefault(); e.stopPropagation(); keysSection.classList.add('is-drop'); } });
  keysSection.addEventListener('dragleave', () => keysSection.classList.remove('is-drop'));
  keysSection.addEventListener('drop', e => {
    const f = [...(e.dataTransfer?.files || [])].find(x => /^audio\//.test(x.type) || /\.(wav|mp3|m4a|aac|flac|ogg)$/i.test(x.name));
    keysSection.classList.remove('is-drop');
    if (!f) return;
    e.preventDefault(); e.stopPropagation();
    samplePanel.loadFile(f);
  });
  const api = {
    show() { if (shown) return; shown = true; renderAll(); },
    hide() {
      if (!shown) return; shown = false;
      for (const n of kbHeld.values()) noteOff(n);
      kbHeld.clear();
    },
    sendToDj, samplePanel, playAlong,
    get project() { return project; },
    sequencer: seq, graph,
  };
  bus.on('view', v => (v?.view === 'studio' ? api.show() : api.hide()));
  if (!root.hidden && root.offsetParent !== null) api.show();
  return api;
}
