// One pro deck panel: header (track, key, BPM, time, MASTER/SYNC), overview waveform with
// cue/loop markers and click-to-seek, jog wheel, CDJ-style transport, tempo fader, key,
// sync, loop / beat-jump sections and 8 performance pads with five modes.
//
// The panel reads deck.state every frame and writes the DOM through setText/setClass, so
// nothing is rebuilt while playing. Controls are core/controls.js primitives with ids like
// deck1.play so MIDI learn can map them.

import { bus, toast } from '../core/bus.js';
import { settings } from '../core/store.js';
import { button, fader, segmented } from '../core/controls.js';
import { h, onFrame, setText, setClass, fmtTime, fitCanvas, clamp, HOTCUE_COLORS } from '../core/util.js';
import { openMenu } from './overlays.js';
import { drawWave } from './waveform.js';
import { ICONS, iconLabel } from './icons.js';

const TRACK_MIME = 'application/x-afterhours-track';
const SEC_PER_REV = 1.8;              // must match the engine's platter (33⅓ rpm)
const RANGES = [6, 10, 16, 50];
const JUMP_SIZES = [0.5, 1, 2, 4, 8, 16, 32, 64];
const LOOP_SIZES = [1 / 32, 1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2, 4, 8, 16, 32, 64];
const PAD_LOOPS = [1 / 4, 1 / 2, 1, 2, 4, 8, 16, 32];
const PAD_JUMPS = [-1, -2, -4, -8, 1, 2, 4, 8];
const PAD_ROLLS = [1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2, 4, 8];
const PAD_MODES = [
  { value: 'hotcue', label: 'Cues', title: 'Hot cues (Shift + pad deletes, right-click edits)' },
  { value: 'loop', label: 'Loop', title: 'Beat loops' }, { value: 'jump', label: 'Jump', title: 'Beat jumps' },
  { value: 'roll', label: 'Roll', title: 'Loop rolls (hold)' }, { value: 'sampler', label: 'Sampler', title: 'Sampler pads (current bank)' },
  { value: 'slicer', label: 'Slicer', title: 'Slicer: the current 1, 2 or 4 beats cut into 8 slices; hold a pad to play its slice (Best)' },
];
const SLICER_BEATS = [{ value: 1, label: '1', title: 'Slice 1 beat' }, { value: 2, label: '2', title: 'Slice 2 beats' }, { value: 4, label: '4', title: 'Slice 4 beats' }];
const SLICE_COLOR = '#ff5ca8';
const PROG_R = 48, PROG_C = +(2 * Math.PI * PROG_R).toFixed(2);   // platter position ring (SVG units)
const SVGNS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs, ...kids) => { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); e.append(...kids); return e; };
const PLAY_KEYS = ['A or Space', 'S', 'D', 'F'];
const CUE_KEYS = ['Q', 'W', 'E', 'R'];
/** Tooltip text with its keyboard shortcut; overlays.js renders the [keys] part as key caps. */
export const tip = (text, keys) => (keys ? `${text} [${keys}]` : text);

export const fmtBeats = b => (b < 1 ? `1/${Math.round(1 / b)}` : String(b));

// ------------------------------------------------------------------ keys

const CAMELOT_MUSICAL = {
  '1A': 'A♭m', '1B': 'B', '2A': 'E♭m', '2B': 'F♯', '3A': 'B♭m', '3B': 'D♭', '4A': 'Fm', '4B': 'A♭',
  '5A': 'Cm', '5B': 'E♭', '6A': 'Gm', '6B': 'B♭', '7A': 'Dm', '7B': 'F', '8A': 'Am', '8B': 'C',
  '9A': 'Em', '9B': 'G', '10A': 'Bm', '10B': 'D', '11A': 'F♯m', '11B': 'A', '12A': 'D♭m', '12B': 'E',
};

/** Camelot code after shifting by `semis` semitones (each semitone = 7 steps round the wheel). */
export function shiftCamelot(camelot, semis) {
  const m = /^(\d{1,2})([AB])$/.exec(camelot || '');
  if (!m) return null;
  return `${((Number(m[1]) - 1 + 7 * (semis || 0)) % 12 + 12) % 12 + 1}${m[2]}`;
}

/** Display text for a Camelot code in the chosen notation. */
export const keyLabel = camelot => (camelot ? (settings.get('keyNotation') === 'musical' ? CAMELOT_MUSICAL[camelot] || camelot : camelot) : '');

/** 'same' | 'compatible' | 'clash' between two Camelot codes. */
export function keyRelation(a, b) {
  if (!a || !b) return null;
  if (a === b) return 'same';
  const pa = /^(\d+)([AB])$/.exec(a), pb = /^(\d+)([AB])$/.exec(b);
  const na = Number(pa[1]), nb = Number(pb[1]);
  if (pa[2] === pb[2] && ((na - nb + 12) % 12 === 1 || (nb - na + 12) % 12 === 1)) return 'compatible';
  if (na === nb) return 'compatible';
  return 'clash';
}

const deckKey = s => (s.key?.camelot ? shiftCamelot(s.key.camelot, s.keyShift) : null);

// ------------------------------------------------------------------ drops

/** Make `el` accept library rows (track id) and OS audio files for deck `index`. */
export function acceptDrops(el, index) {
  const isOurs = e => { const t = e.dataTransfer?.types || []; return t.includes(TRACK_MIME) || t.includes('Files'); };
  el.addEventListener('dragover', e => {
    if (!isOurs(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    el.classList.add('is-drop');
  });
  el.addEventListener('dragleave', e => { if (!el.contains(e.relatedTarget)) el.classList.remove('is-drop'); });
  el.addEventListener('drop', e => {
    el.classList.remove('is-drop');
    if (!isOurs(e)) return;
    e.preventDefault();
    const id = e.dataTransfer.getData(TRACK_MIME);
    if (id) bus.emit('deck:load-request', { deck: index, trackId: id });
    else if (e.dataTransfer.files?.length) bus.emit('deck:files-dropped', { deck: index, files: [...e.dataTransfer.files] });
  });
}

/** Whether deck `i` is on screen, without touching layout (reading offsetWidth per frame forces reflow). */
const appEl = document.getElementById('app');
export const deckVisible = i => appEl.dataset.view !== 'studio' && (i < 2 || appEl.dataset.decks !== '2');

// Size tiers for deck.css (classes .ch<N> = content height <= N px, .cw<N> = width <= N px) and the
// platter diameter that fits. A ResizeObserver only runs when a deck changes size; CSS container queries
// would re-resolve the whole deck's styles on every per-frame text update.
const H_TIERS = [300, 236, 196, 172, 150], W_TIERS = [640, 520, 470, 460];
/** The skill tier the layout is showing (missing = pro). */
export const skillOf = () => appEl.dataset.skill || 'pro';
const skillWatchers = new Set();
new MutationObserver(() => skillWatchers.forEach(f => f())).observe(appEl, { attributes: true, attributeFilter: ['data-skill', 'data-decks'] });

function watchSize(root, body) {
  let w = 0, hgt = 0, bw = 0, bh = 0;
  const apply = () => {
    if (!w || !hgt) return;
    for (const t of H_TIERS) root.classList.toggle(`ch${t}`, hgt <= t);
    for (const t of W_TIERS) root.classList.toggle(`cw${t}`, w <= t);
    // Platter: as big as the deck body allows once the side columns have their room.
    const two = appEl.dataset.decks === '2', skill = skillOf();
    let jog;
    if (skill === 'noob') jog = clamp(Math.min(bh - 6, bw - 2 * 84 - 36), 120, 440);          // CUE/PLAY | platter | SYNC
    else if (skill === 'starter') jog = clamp(Math.min(bh - 6, bw - 120 - 112 - 36), 100, 380); // loop+transport | platter | tempo
    else if (two) jog = clamp(Math.min(bh - 70, bw - 330), 96, 330);
    else jog = clamp(Math.min(bh - 2, bw * 0.3), 52, 150);
    root.style.setProperty('--jog-fit', `${Math.round(jog)}px`);
  };
  new ResizeObserver(es => {
    for (const e of es) {
      const r = e.contentRect;
      if (e.target === root) { w = r.width; hgt = r.height; } else { bw = r.width; bh = r.height; }
    }
    apply();
  }).observe(root);
  // The body's height does not depend on the platter (it is the flex remainder), so measuring it is stable.
  new ResizeObserver(es => { const r = es[es.length - 1].contentRect; bw = r.width; bh = r.height; apply(); }).observe(body);
  skillWatchers.add(apply);
}

/** Minimum skill tier that shows an element (#app[data-skill] hides the tiers above it; see app.css). */
const tier = (t, ...els) => { for (const e of els) (e.el || e).dataset.tier = t; };

// Shift state for pads (Shift + pad = delete hot cue), shared by all decks.
let shiftHeld = false;
window.addEventListener('keydown', e => { if (e.key === 'Shift') shiftHeld = true; });
window.addEventListener('keyup', e => { if (e.key === 'Shift') shiftHeld = false; });
window.addEventListener('blur', () => { shiftHeld = false; });

// ------------------------------------------------------------------ the panel

export function mountDeck(root, deck, engine, library, opts = {}) {
  const i = deck.index, n = i + 1, s = deck.state, id = k => `deck${n}.${k}`;
  let sampler = opts.sampler || null;
  let analysis = null, track = null, loading = null; // loading: {title} while a load is in flight
  let jump = settings.get('beatJumpSize') || 4, autoLoop = 4, padMode = 'hotcue';

  root.replaceChildren();
  root.style.setProperty('--dc', `var(--deck-${n})`);
  root.addEventListener('pointerdown', () => opts.onFocus?.(i), true);
  acceptDrops(root, i);

  // ---------------------------------------------------------------- header
  // Read like a player's screen: who/what on the left, the numbers that matter on the right.
  const art = h('div', { class: 'd-art' });
  const title = h('div', { class: 'd-title' }), artist = h('div', { class: 'd-artist' });
  const flagMaster = h('span', { class: 'd-flag is-master' }, 'Master'), flagSync = h('span', { class: 'd-flag is-sync' }, 'Sync');
  const keyEl = h('span', { class: 'd-key num', title: 'Key. Green: same or compatible key with the tempo master' });
  const bpmVal = h('span', { class: 'd-bpm-val num' }), bpmSub = h('span', { class: 'd-bpm-sub num' });
  const remain = h('span', { class: 'd-remain num' }), elapsed = h('span', { class: 'd-elapsed num' });
  const head = h('header', { class: 'd-head' },
    h('span', { class: 'd-num num' }, String(n)), art,
    h('div', { class: 'd-meta' }, title, artist),
    h('div', { class: 'd-flags' }, flagMaster, flagSync),
    keyEl,
    h('div', { class: 'd-bpm', title: 'Effective BPM and tempo' }, bpmVal, bpmSub),
    h('div', { class: 'd-time', title: 'Remaining and elapsed time' }, remain, elapsed));

  // ---------------------------------------------------------------- overview
  const ovCanvas = h('canvas', { class: 'd-ov-cv', 'aria-label': `Deck ${n} track overview: click to jump` });
  const ov = h('div', { class: 'd-ov' }, ovCanvas);
  const ovBase = document.createElement('canvas');
  let ovDirty = true, ovSig = NaN;
  new ResizeObserver(() => { ovDirty = true; }).observe(ov);
  settings.on('waveformStyle', () => { ovDirty = true; });
  ovCanvas.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !s.loaded) return;
    e.preventDefault(); ovCanvas.setPointerCapture(e.pointerId);
    const seekTo = ev => { const r = ovCanvas.getBoundingClientRect(); deck.seek(clamp((ev.clientX - r.left) / r.width, 0, 1) * s.duration); };
    seekTo(e);
    ovCanvas.onpointermove = seekTo;
    ovCanvas.onpointerup = ovCanvas.onpointercancel = () => { ovCanvas.onpointermove = null; };
  });

  // ---------------------------------------------------------------- layout (club media player order)
  //   [ hot cue / pad row (A–H under the screen) ......................................... ]
  //   [ LOOP: in · out · reloop ] [ jog mode · slip · quantize ] [ range · master tempo  | T ]
  //   [ beat loop · beat jump   ] [        jog wheel          ] [ beat sync · master    | E ]
  //   [ cue/loop call · search  ] [ direction · censor · brake] [ key shift             | M ]
  //   [ CUE        PLAY / PAUSE ] [                           ] [ reset · bend          | P ]
  const tbtn = (key, label, title, fn, cls = '') => button({ id: id(key), label, title, cls, onPress: fn });
  const ibtn = (key, icon, title, fn, cls = '', mode) => button({ id: id(key), html: ICONS[icon], aria: title.replace(/ \[.*\]$/, ''), title, cls: `ico-btn ${cls}`, mode, onPress: fn });

  // transport (bottom left, the biggest buttons)
  const cueBtn = button({ id: id('cue'), label: 'Cue', cls: 'd-cue', mode: 'momentary', title: tip('Cue: hold to preview from the cue point', CUE_KEYS[i]), onPress: () => deck.cueDown(), onRelease: () => deck.cueUp() });
  const playBtn = button({ id: id('play'), cls: 'd-play', html: ICONS.playPause, aria: `Deck ${n} play / pause`, title: tip('Play / pause', PLAY_KEYS[i]), onPress: () => deck.togglePlay() });
  playBtn.label = 'Play';
  const trans = h('div', { class: 'd-trans' }, cueBtn.el, playBtn.el);

  // loop section
  const loopIn = tbtn('loopin', 'In', 'Loop in', () => deck.loopIn());
  const loopOut = tbtn('loopout', 'Out', 'Loop out', () => deck.loopOut());
  const reloop = tbtn('reloop', 'Reloop', 'Reloop / exit', () => (s.loop?.active ? deck.exitLoop() : deck.reloop()), 'd-reloop');
  const halve = tbtn('loophalve', '½', tip('Halve the loop (or the auto loop size)', '['), () => { if (s.loop?.active) deck.loopHalve(); else stepLoopSize(-1); }, 'sq');
  const dbl = tbtn('loopdouble', '×2', tip('Double the loop (or the auto loop size)', ']'), () => { if (s.loop?.active) deck.loopDouble(); else stepLoopSize(1); }, 'sq');
  const autoBtn = tbtn('autoloop', '4', tip('Auto beat loop on / off. Scroll to change the size', 'L'), () => deck.beatLoop(autoLoop), 'd-autoloop outline');
  autoBtn.el.addEventListener('wheel', e => { e.preventDefault(); stepLoopSize(e.deltaY < 0 ? 1 : -1); }, { passive: false });
  const stepLoopSize = d => { autoLoop = LOOP_SIZES[clamp(LOOP_SIZES.indexOf(autoLoop) + d, 0, LOOP_SIZES.length - 1)]; };

  // beat jump
  const jBack = ibtn('jumpback', 'jumpBack', tip('Beat jump back', '←'), () => deck.beatJump(-jump), 'sq');
  const jFwd = ibtn('jumpfwd', 'jumpFwd', tip('Beat jump forward', '→'), () => deck.beatJump(jump), 'sq');
  const jSize = button({ label: '4', cls: 'd-jumpsize', title: 'Beat jump size: click for bigger, Shift-click or scroll for smaller',
    onPress: () => stepJump(shiftHeld ? -1 : 1) });
  jSize.el.addEventListener('wheel', e => { e.preventDefault(); stepJump(e.deltaY < 0 ? 1 : -1); }, { passive: false });
  const stepJump = d => { jump = JUMP_SIZES[(JUMP_SIZES.indexOf(jump) + d + JUMP_SIZES.length) % JUMP_SIZES.length] ?? 4; };

  // cue / loop call (previous / next stored cue point) and track search
  const callCue = dir => {
    if (!s.loaded) return;
    const pts = [s.cuePoint, ...s.cues.filter(Boolean).map(c => c.time)].filter(t => t != null).sort((a, b) => a - b);
    const pos = s.position, eps = 0.06;
    const t = dir < 0 ? pts.reverse().find(x => x < pos - eps) : pts.find(x => x > pos + eps);
    if (t == null) { toast(dir < 0 ? 'No cue point before this one.' : 'No cue point after this one.'); return; }
    deck.seek(t);
  };
  const callPrev = ibtn('callprev', 'callPrev', 'Cue / loop call: previous cue point', () => callCue(-1), 'sq');
  const callNext = ibtn('callnext', 'callNext', 'Cue / loop call: next cue point', () => callCue(1), 'sq');
  let searchTimer = 0;
  const searchHold = dir => { clearInterval(searchTimer); if (!s.loaded) return; deck.seekRel(dir * 0.5); searchTimer = setInterval(() => deck.seekRel(dir * 0.6), 60); };
  const searchStop = () => { clearInterval(searchTimer); searchTimer = 0; };
  const sBack = button({ id: id('searchback'), html: ICONS.searchBack, cls: 'ico-btn sq', mode: 'momentary', aria: 'Search backward', title: 'Search backward (hold)', onPress: () => searchHold(-1), onRelease: searchStop });
  const sFwd = button({ id: id('searchfwd'), html: ICONS.searchFwd, cls: 'ico-btn sq', mode: 'momentary', aria: 'Search forward', title: 'Search forward (hold)', onPress: () => searchHold(1), onRelease: searchStop });
  const trackSearch = dir => {
    // Like a CDJ: back goes to the start of the track first; pressed again near the start it loads the previous one.
    if (dir < 0 && s.loaded && s.position > 1.5) { deck.seek(0); return; }
    const list = library?.tracks?.() || [];
    const k = list.findIndex(t => t.id === s.trackId);
    const next = dir < 0 ? (k > 0 ? list[k - 1] : null) : (list[k + 1] || (k < 0 ? list[0] : null));
    if (next) bus.emit('deck:load-request', { deck: i, trackId: next.id });
    else if (dir < 0) { if (s.loaded) deck.seek(0); }
    else toast('That was the last track in the library.');
  };
  const tPrev = ibtn('trackprev', 'trackPrev', 'Track search: back to the start, press again for the previous track', () => trackSearch(-1), 'sq');
  const tNext = ibtn('tracknext', 'trackNext', 'Track search: load the next track in the library', () => trackSearch(1), 'sq');

  const cap = t => h('span', { class: 'grp-cap' }, t);
  const gLoop = h('div', { class: 'grp g-loop', dataset: { tier: 'pro' } }, cap('Loop'), loopIn.el, loopOut.el, reloop.el);
  const gBloop = h('div', { class: 'grp g-bloop', dataset: { tier: 'starter' } }, cap('Beat'), halve.el, autoBtn.el, dbl.el, h('i', { class: 'grp-gap', dataset: { tier: 'pro' } }), jBack.el, jSize.el, jFwd.el);
  const gCall = h('div', { class: 'grp g-call', dataset: { tier: 'pro' } }, cap('Call'), callPrev.el, callNext.el, h('i', { class: 'grp-gap' }), tPrev.el, sBack.el, sFwd.el, tNext.el);
  const colL = h('div', { class: 'd-colL' }, gLoop, gBloop, gCall, trans);

  // ---------------------------------------------------------------- platter
  // Layers, bottom to top: metal rim with ticks · track-position ring (SVG arc in the deck colour) ·
  // the record (grooves, artwork centre label and a cue mark) which is the only thing that rotates ·
  // a fixed light reflection · spindle. Rotation is a compositor transform; the ring is one SVG attribute.
  const label = h('div', { class: 'jog-label' }, h('span', { class: 'jog-label-n num' }, String(n)));
  const plat = h('div', { class: 'jog-plat' }, h('div', { class: 'jog-vinyl' }), label, h('i', { class: 'jog-mark' }));
  const progArc = svgEl('circle', { class: 'jog-prog-arc', cx: 50, cy: 50, r: PROG_R, transform: 'rotate(-90 50 50)', 'stroke-dasharray': `0 ${PROG_C}` });
  const progCue = svgEl('circle', { class: 'jog-prog-cue', cx: 50, cy: 50 - PROG_R, r: 1.6 });
  const prog = svgEl('svg', { class: 'jog-prog', viewBox: '0 0 100 100', 'aria-hidden': 'true' },
    svgEl('circle', { class: 'jog-prog-trk', cx: 50, cy: 50, r: PROG_R }), progArc, progCue);
  const jogLabel = h('span', { class: 'jog-modetag' });
  const jog = h('div', { class: 'jog', role: 'group', 'aria-label': `Deck ${n} jog wheel`, title: 'Jog: touch the record to scratch (vinyl mode), the outer ring to nudge. Scroll to nudge' },
    h('div', { class: 'jog-ring' }), prog, plat, h('div', { class: 'jog-sheen' }), h('div', { class: 'jog-hub' }), jogLabel);
  wireJog(jog, deck);

  const vinylBtn = tbtn('vinyl', 'Vinyl', 'Jog mode: vinyl (touching the platter scratches) or CDJ (nudge)', () => deck.setVinyl(!s.vinyl), 'outline');
  const slipBtn = tbtn('slip', 'Slip', 'Slip: the track keeps running underneath loops, scratches and reverse', () => deck.setSlip(!s.slip), 'outline');
  const quantBtn = tbtn('quantize', 'Quant', 'Quantize cues, loops and jumps to the beat', () => deck.setQuantize(!s.quantize), 'outline');
  const revBtn = button({ id: id('reverse'), html: iconLabel('reverse', 'Rev'), title: 'Direction: reverse playback', aria: 'Reverse', cls: 'outline ico-btn', onPress: () => deck.setReverse(!s.reverse) });
  revBtn.label = 'Reverse';
  const censorBtn = button({ id: id('censor'), label: 'Censor', mode: 'momentary', title: 'Hold: reverse, then carry on where the track would have been', onPress: () => deck.censor(true), onRelease: () => deck.censor(false) });
  const brakeBtn = tbtn('brake', 'Brake', 'Vinyl brake stop (Shift-click: spinback)', () => (shiftHeld ? deck.spinback() : deck.brake()));
  const jogModes = h('div', { class: 'grp g-jogmode' }, vinylBtn.el, slipBtn.el, quantBtn.el);
  const jogDir = h('div', { class: 'grp g-dir' }, revBtn.el, censorBtn.el, brakeBtn.el);
  const colC = h('div', { class: 'd-colC' },
    jogModes, h('div', { class: 'd-jog' }, jog), jogDir);

  // ---------------------------------------------------------------- tempo section (right)
  const rangeBtn = button({ id: id('temporange'), label: '±10', cls: 'd-range num', title: 'Tempo range: ±6 / ±10 / ±16 / wide', onPress: () => deck.setTempoRange(RANGES[(RANGES.indexOf(s.tempoRange) + 1) % RANGES.length]) });
  const lockBtn = button({ id: id('keylock'), html: iconLabel('lock', 'Key'), aria: 'Key lock', title: tip('Master tempo (key lock): keep the pitch when the tempo changes', 'K'), cls: 'outline ico-btn', onPress: () => deck.setKeylock(!s.keylock) });
  lockBtn.label = 'Key lock';
  const syncBtn = tbtn('sync', 'Sync', tip('Beat sync to the tempo master', 'G'), () => deck.setSync(!s.sync), 'outline d-sync');
  const masterBtn = tbtn('master', 'Master', 'Make this deck the tempo master', () => deck.setMaster(!s.master), 'outline');
  const keyDn = ibtn('keydown', 'minus', 'Key shift down a semitone', () => deck.setKeyShift(s.keyShift - 1), 'sq');
  const keyUp = ibtn('keyup', 'plus', 'Key shift up a semitone', () => deck.setKeyShift(s.keyShift + 1), 'sq');
  const keyMatch = tbtn('keymatch', 'Match', 'Key sync: shift to the master deck\'s key (Shift-click resets)', () => (shiftHeld ? deck.setKeyShift(0) : deck.matchKey()));
  const keyShiftVal = h('span', { class: 'd-keyshift num', title: 'Key shift in semitones' });
  const tempo = fader({ id: id('tempo'), label: `Deck ${n} tempo`, orient: 'v', min: -1, max: 1, value: 0, def: 0, invert: true, ticks: true, cls: 'd-tempo-fader',
    fmt: v => `${v * s.tempoRange >= 0 ? '+' : ''}${(v * s.tempoRange).toFixed(2)}%`, onChange: v => deck.setTempo(v * s.tempoRange) });
  const resetBtn = tbtn('temporeset', 'Reset', 'Tempo reset to 0%', () => deck.setTempo(0), 'd-treset');
  const bendDn = button({ id: id('benddown'), html: ICONS.minus, cls: 'sq ico-btn', mode: 'momentary', aria: 'Pitch bend down', title: 'Pitch bend: slow down while held', onPress: () => deck.pitchBend(-1), onRelease: () => deck.pitchBend(0) });
  const bendUp = button({ id: id('bendup'), html: ICONS.plus, cls: 'sq ico-btn', mode: 'momentary', aria: 'Pitch bend up', title: 'Pitch bend: speed up while held', onPress: () => deck.pitchBend(1), onRelease: () => deck.pitchBend(0) });
  const tempoPct = h('span', { class: 'd-tempo-pct num' });
  const gRange = h('div', { class: 'grp g-range' }, rangeBtn.el, lockBtn.el);
  const gSync = h('div', { class: 'grp g-sync' }, syncBtn.el, masterBtn.el);
  const gKey = h('div', { class: 'grp g-key' }, keyDn.el, keyShiftVal, keyUp.el, keyMatch.el);
  const gBend = h('div', { class: 'grp g-bend' }, bendDn.el, resetBtn.el, bendUp.el);
  const tempoBox = h('div', { class: 'd-tempo' }, tempoPct, tempo.el);
  const colR = h('div', { class: 'd-colR' }, h('div', { class: 'd-tbtns' }, gRange, gSync, gKey, gBend), tempoBox);

  // ---------------------------------------------------------------- pads (hot cue row)
  // Slicer (Best): the remix rack's slicer for this deck. engine.deckFx only exists once main.js has
  // created the rack, so every use is guarded.
  const slicerOf = () => engine.deckFx?.decks?.[i]?.slicer || null;
  let sliceBeats = 2;
  const sliceLen = segmented({ id: id('slicerbeats'), aria: `Deck ${n} slicer length (beats)`, cls: 'd-slicebeats', options: SLICER_BEATS, value: sliceBeats,
    onChange: v => { sliceBeats = v; if (padMode === 'slicer') slicerOf()?.arm(v); padsSig = ''; } });
  sliceLen.el.title = 'Slicer length: the beats cut into 8 slices';
  const setPadMode = v => {
    if (padMode === 'slicer' && v !== 'slicer') slicerOf()?.disarm();
    padMode = v; padsSig = '';
    if (v === 'slicer') { const sl = slicerOf(); if (sl) sl.arm(sliceBeats); else toast('Slicer: open Best mode (the remix rack) first.', 'warn'); }
    setClass(padsEl, 'is-slicer', v === 'slicer');
  };
  const mode = segmented({ id: id('padmode'), aria: `Deck ${n} pad mode`, cls: 'd-padmode', options: PAD_MODES, value: padMode, onChange: setPadMode });
  mode.el.querySelectorAll('button')[PAD_MODES.findIndex(m => m.value === 'slicer')].dataset.tier = 'best';
  const pads = Array.from({ length: 8 }, (_, k) => {
    const lab = h('span', { class: 'pad-lab' }), sub = h('span', { class: 'pad-sub num' });
    const b = button({ id: id(`pad${k + 1}`), cls: 'pad', mode: 'momentary', aria: `Deck ${n} pad ${k + 1}`, title: tip(`Pad ${k + 1}. Hot cues: right-click to colour or label, Shift-click deletes`, `${k + 1}`), onPress: () => padDown(k), onRelease: () => padUp(k) });
    b.label = `Pad ${k + 1}`;
    b.el.replaceChildren(h('span', { class: 'pad-num num' }, String.fromCharCode(65 + k)), lab, sub);
    b.el.addEventListener('contextmenu', e => { e.preventDefault(); if (padMode === 'hotcue' && s.loaded) cueMenu(k, e.clientX, e.clientY); });
    return { b, lab, sub };
  });
  const padGrid = h('div', { class: 'd-padgrid' }, pads.map(p => p.b.el));
  // Short decks hide the tabs; this one button cycles the same pad mode (tabs and MIDI stay in sync).
  const modeCycle = h('button', { type: 'button', class: 'd-modecycle', title: 'Pad mode: click for the next one',
    onclick: () => {
      const modes = PAD_MODES.filter(m => m.value !== 'slicer' || skillOf() === 'best');
      const k = modes.findIndex(m => m.value === padMode); mode.set(modes[(k + 1) % modes.length].value);
    } });
  const padsEl = h('div', { class: 'd-pads' }, h('div', { class: 'd-padtabs' }, mode.el, sliceLen.el), h('div', { class: 'd-padrow' }, modeCycle, padGrid));
  // Leaving Best while slicing: back to hot cues (the Slicer tab is hidden below Best).
  skillWatchers.add(() => { if (padMode === 'slicer' && skillOf() !== 'best') mode.set('hotcue'); });

  // ---------------------------------------------------------------- skill tiers
  // Every control carries the lowest tier that shows it (noob < starter < pro < best). Noob: platter,
  // CUE, PLAY, SYNC, title / BPM / time. Starter adds 4 hot cues, the 4/8-beat auto loop, the tempo
  // fader and key. Pro shows everything (the club layout); best adds the remix rack mounted by main.js.
  tier('starter', padsEl, ...pads.slice(0, 4).map(p => p.b), halve, autoBtn, dbl, tempoBox, tempo, keyEl, bpmSub);
  tier('best', sliceLen);
  tier('pro', mode.el, modeCycle, ...pads.slice(4).map(p => p.b), loopIn, loopOut, reloop, jBack, jSize, jFwd,
    callPrev, callNext, tPrev, sBack, sFwd, tNext, vinylBtn, slipBtn, quantBtn, revBtn, censorBtn, brakeBtn,
    rangeBtn, lockBtn, masterBtn, keyDn, keyUp, keyMatch, resetBtn, bendDn, bendUp, jogModes, jogDir, gRange, gKey, gBend,
    flagMaster, flagSync, elapsed);
  tier('noob', cueBtn, playBtn, syncBtn, title, artist, bpmVal, remain);

  function padDown(k) {
    switch (padMode) {
      case 'hotcue': if (shiftHeld) deck.deleteHotCue(k); else deck.hotCue(k); break;
      case 'loop': deck.beatLoop(PAD_LOOPS[k]); break;
      case 'jump': deck.beatJump(PAD_JUMPS[k]); break;
      case 'roll': deck.loopRoll(PAD_ROLLS[k], true); break;
      case 'sampler':
        if (!sampler) toast('The sampler is not available.', 'warn');
        else { engine.resume(); sampler.trigger(k); }
        break;
      case 'slicer': { const sl = slicerOf(); if (sl) { if (!sl.active) sl.arm(sliceBeats); sl.trigger(k, true); } break; }
    }
  }
  function padUp(k) {
    switch (padMode) {
      case 'hotcue': deck.hotCueUp(k); break;
      case 'roll': deck.loopRoll(PAD_ROLLS[k], false); break;
      case 'sampler': sampler?.release(k); break;
      case 'slicer': slicerOf()?.trigger(k, false); break;
    }
  }

  function cueMenu(k, x, y) {
    const cue = s.cues[k];
    if (!cue) { toast(`Hot cue ${String.fromCharCode(65 + k)} is empty: press the pad to set it.`); return; }
    const sw = h('div', { class: 'swatches' }, HOTCUE_COLORS.map(c => h('button', {
      type: 'button', class: `swatch${c === cue.color ? ' is-on' : ''}`, style: { background: c }, 'aria-label': `Colour ${c}`,
      onclick: () => { deck.setHotCueColor(k, c); menu.close(); },
    })));
    const inp = h('input', { class: 'inp', type: 'text', maxlength: 40, placeholder: `Name this cue (e.g. Drop)`, value: cue.label || '' });
    inp.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') { deck.setHotCueLabel(k, inp.value.trim()); menu.close(); } });
    inp.addEventListener('change', () => deck.setHotCueLabel(k, inp.value.trim()));
    const menu = openMenu(x, y, [
      { el: h('div', { class: 'menu-title' }, `Hot cue ${String.fromCharCode(65 + k)} · ${fmtTime(cue.time)}`) },
      { el: sw }, { el: inp }, { sep: true },
      { label: 'Delete hot cue', danger: true, onClick: () => deck.deleteHotCue(k) },
    ]);
    inp.focus();
  }

  // ---------------------------------------------------------------- empty / loading state
  const emptyMsg = h('div', { class: 'd-empty-msg' });
  const empty = h('div', { class: 'd-empty' }, emptyMsg);

  const body = h('div', { class: 'd-body' }, colL, colC, colR);
  root.append(head, ov, h('div', { class: 'd-main' }, padsEl, body, empty));
  watchSize(root, body);

  // ---------------------------------------------------------------- load events
  let artUrl = null;
  bus.on('deck:loading', e => { if (e.deck === i) loading = { title: e.title || 'track' }; });
  bus.on('deck:load-failed', e => { if (e.deck === i) loading = null; });
  bus.on('deck:loaded', e => {
    if (e.deck !== i) return;
    loading = null; analysis = e.analysis || null; track = e.track || null; ovDirty = true;
    setArt(track?.artworkUrl || null);
    root.classList.add('is-fresh'); setTimeout(() => root.classList.remove('is-fresh'), 600);
  });
  bus.on('deck:unloaded', e => { if (e.deck === i) { analysis = null; track = null; ovDirty = true; setArt(null); } });
  bus.on('library:changed', () => {
    if (!track || !library) return;
    const t = library.get(track.id);
    if (t && t !== track) { track = t; setArt(t.artworkUrl || null); }
  });
  function setArt(url) {
    if (url === artUrl) return;
    artUrl = url;
    art.replaceChildren(url ? h('img', { src: url, alt: '', draggable: 'false' }) : '');
    art.classList.toggle('has-art', !!url);
    label.replaceChildren(url ? h('img', { src: url, alt: '', draggable: 'false' }) : h('span', { class: 'jog-label-n num' }, String(n)));
    label.classList.toggle('has-art', !!url);
  }

  // ---------------------------------------------------------------- per frame
  const lit = (btn, on) => { if (btn._lit !== on) { btn._lit = on; btn.setOn(on); } };
  let padsSig = '', lastKeySig = '', lastRot = '', lastArc = '', lastCueA = '';
  onFrame(now => {
    if (!deckVisible(i)) return;
    const blink = (now % 1000) < 500;
    const pos = s.position;
    setClass(root, 'is-loaded', s.loaded);
    setClass(root, 'is-loading', !!loading);
    setClass(root, 'is-playing', s.playing);
    setClass(empty, 'is-on', !s.loaded || !!loading);
    if (loading) setText(emptyMsg, `Loading ${loading.title}…`);
    else if (!s.loaded) setText(emptyMsg, 'Empty deck. Drag a track here, or double-click one in the library.');

    // header
    setText(title, s.loaded ? s.title || 'Untitled' : loading ? 'Loading…' : 'No track');
    setText(artist, s.loaded ? s.artist || '' : '');
    setClass(flagMaster, 'is-on', s.loaded && s.master);
    setClass(flagSync, 'is-on', s.sync);
    const k = deckKey(s), mk = engineMasterKey(engine, deck);
    const keySig = `${k}|${mk}|${settings.get('keyNotation')}|${s.keyShift}`;
    if (keySig !== lastKeySig) {
      lastKeySig = keySig;
      keyEl.textContent = k ? keyLabel(k) + (s.keyShift ? ` ${s.keyShift > 0 ? '+' : ''}${s.keyShift}` : '') : '—';
      const rel = s.master ? null : keyRelation(k, mk);
      keyEl.dataset.rel = rel || '';
    }
    // Tempo % shown is the one the BPM readout implies (sync can move the rate without the
    // stored tempoPct catching up), so the two numbers always agree.
    const pct = effPct(s);
    setText(bpmVal, s.loaded && s.bpm ? s.bpm.toFixed(2) : '—');
    setText(bpmSub, `${pct >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(2)}%`);
    const left = Math.max(0, s.duration - pos);
    setText(remain, s.loaded ? '−' + fmtTime(left) : '−00:00.0');
    setText(elapsed, fmtTime(pos));
    setClass(root, 'is-ending', s.loaded && s.playing && left < 30 && blink);

    // transport lights (CDJ conventions)
    const atCue = Math.abs(pos - s.cuePoint) < 0.02;
    setClass(playBtn.el, 'lit', s.loaded && (s.playing ? true : blink));
    setClass(cueBtn.el, 'lit', s.loaded && (s.cueDown || s.playing || atCue || blink));
    setClass(cueBtn.el, 'is-steady', s.loaded && (s.cueDown || atCue || s.playing));

    // toggles
    lit(syncBtn, s.sync); lit(masterBtn, s.loaded && s.master); lit(lockBtn, s.keylock);
    lit(quantBtn, s.quantize); lit(slipBtn, s.slip); lit(vinylBtn, s.vinyl); lit(revBtn, s.reverse);
    setText(keyShiftVal, s.keyShift ? `${s.keyShift > 0 ? '+' : ''}${s.keyShift}` : '0');
    setText(jogLabel, s.vinyl ? 'Vinyl' : 'CDJ');
    setClass(slipBtn.el, 'is-slipping', s.slip && Math.abs(s.slipPosition - pos) > 0.05);

    // loop section
    const active = !!s.loop?.active;
    lit(autoBtn, active && s.loopBeats != null);
    setText(autoBtn.el, fmtBeats(active && s.loopBeats != null ? s.loopBeats : autoLoop));
    setText(reloop.el, active ? 'Exit' : 'Reloop');
    setClass(reloop.el, 'is-loopon', active);
    setClass(loopIn.el, 'is-loopon', active);
    setClass(loopOut.el, 'is-loopon', active);
    setText(jSize.el, fmtBeats(jump));

    // tempo
    setText(rangeBtn.el, `±${s.tempoRange}`);
    setText(tempoPct, `${pct >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(2)}%`);
    const t = s.tempoRange ? clamp((s.pitchBend ? s.tempoPct : pct) / s.tempoRange, -1, 1) : 0;
    if (Math.abs(t - tempo.get()) > 1e-4) tempo.set(t, true);

    // platter: rotation (written only when it moves), position ring, cue dot
    const rot = (((pos / SEC_PER_REV) % 1) * 360).toFixed(1);
    if (rot !== lastRot) { lastRot = rot; plat.style.transform = `rotate(${rot}deg)`; }
    const frac = s.loaded && s.duration > 0 ? clamp(pos / s.duration, 0, 1) : 0;
    const arc = (frac * PROG_C).toFixed(1);
    if (arc !== lastArc) { lastArc = arc; progArc.setAttribute('stroke-dasharray', `${arc} ${PROG_C}`); }
    const cueA = s.loaded && s.duration > 0 ? (s.cuePoint / s.duration * 360).toFixed(0) : 'x';
    if (cueA !== lastCueA) { lastCueA = cueA; progCue.setAttribute('transform', `rotate(${cueA === 'x' ? 0 : cueA} 50 50)`); setClass(progCue, 'is-on', cueA !== 'x'); }
    drawPads(active);
    drawOverview(pos);
  });

  function drawPads(active) {
    // Rebuild labels only when something they show changes; light state is cheap per frame.
    let sig = padMode;
    if (padMode === 'hotcue') for (let k = 0; k < 8; k++) { const c = s.cues[k]; sig += c ? `|${c.color}${c.label}` : '|'; }
    else if (padMode === 'sampler') sig += sampler ? `${sampler.bank}` + sampler.slots.map(x => x?.name || '').join('|') : '-';
    const slicer = padMode === 'slicer' ? slicerOf() : null;
    if (padMode === 'slicer') sig += slicer ? `${slicer.beats || sliceBeats}` : '-';
    if (sig !== padsSig) {
      padsSig = sig;
      modeCycle.textContent = (PAD_MODES.find(m => m.value === padMode) || PAD_MODES[0]).label;
      for (let k = 0; k < 8; k++) {
        const p = pads[k];
        let color = '', label = '', sub = '';
        if (padMode === 'hotcue') { const c = s.cues[k]; color = c ? c.color || HOTCUE_COLORS[k] : ''; label = c ? c.label || '' : ''; }
        else if (padMode === 'loop') { color = 'var(--green)'; label = fmtBeats(PAD_LOOPS[k]); sub = PAD_LOOPS[k] > 1 ? 'beats' : 'beat'; }
        else if (padMode === 'jump') { color = 'var(--blue)'; label = `${PAD_JUMPS[k] < 0 ? '◀' : '▶'} ${Math.abs(PAD_JUMPS[k])}`; sub = Math.abs(PAD_JUMPS[k]) > 1 ? 'beats' : 'beat'; }
        else if (padMode === 'roll') { color = '#29c5d6'; label = fmtBeats(PAD_ROLLS[k]); sub = 'roll'; }
        else if (padMode === 'sampler') { const sl = sampler?.slots[k]; color = sl?.loaded ? sl.color || 'var(--accent)' : ''; label = sl?.name || ''; }
        else if (padMode === 'slicer') { color = slicer ? SLICE_COLOR : ''; label = String(k + 1); sub = slicer ? `${fmtBeats((slicer.beats || sliceBeats) / 8)} beat` : 'Best only'; }
        p.b.el.style.setProperty('--pad', color || 'transparent');
        p.b.el.classList.toggle('is-set', !!color);
        p.lab.textContent = label; p.sub.textContent = sub;
      }
    }
    const held = slicer ? slicer.held : null;
    for (let k = 0; k < 8; k++) {
      let on = false;
      if (padMode === 'hotcue') on = !!s.cues[k];
      else if (padMode === 'loop') on = active && s.loopBeats === PAD_LOOPS[k];
      else if (padMode === 'roll') on = pads[k].b.el.classList.contains('is-down');
      else if (padMode === 'sampler') on = !!sampler?.slots[k]?.playing;
      else if (padMode === 'slicer') on = !!held && held.includes(k);
      setClass(pads[k].b.el, 'lit', on);
    }
  }

  function drawOverview(pos) {
    if (ovDirty) {
      ovDirty = false; ovSig = NaN;
      fitCanvas(ovCanvas);
      ovBase.width = ovCanvas.width; ovBase.height = ovCanvas.height;
      const g = ovBase.getContext('2d');
      g.clearRect(0, 0, ovBase.width, ovBase.height);
      if (s.loaded && analysis?.wave) drawWave(g, analysis.wave, 0, s.duration, ovBase.width, ovBase.height, settings.get('waveformStyle'), 0.92);
      else { g.fillStyle = '#2a2e36'; g.fillRect(0, (ovBase.height >> 1), ovBase.width, 1); }
    }
    const W = ovCanvas.width, H = ovCanvas.height, dur = s.duration || 1;
    const x = s.loaded ? Math.round(pos / dur * W) : 0;
    // Cheap change signature: playhead pixel + cue/loop state. Redraw only when it moves.
    let sig = x + s.cuePoint * 7.1 + (s.loop ? s.loop.in * 3.3 + s.loop.out * 5.7 + (s.loop.active ? 0.5 : 0) : 0);
    for (let k = 0; k < 8; k++) if (s.cues[k]) sig += (s.cues[k].time + 1) * (k + 11.3);
    if (sig === ovSig) return;
    ovSig = sig;
    const g = ovCanvas.getContext('2d');
    g.clearRect(0, 0, W, H);
    g.drawImage(ovBase, 0, 0);
    if (!s.loaded) return;
    g.fillStyle = 'rgba(7,8,10,0.62)';
    g.fillRect(0, 0, x, H);
    const X = t => Math.round(t / dur * W);
    const l = s.loop;
    if (l) {
      g.fillStyle = l.active ? 'rgba(61,220,132,0.28)' : 'rgba(126,132,145,0.22)';
      g.fillRect(X(l.in), 0, Math.max(2, X(l.out) - X(l.in)), H);
    }
    // memory cue: amber triangle on the bottom edge
    const cx = X(s.cuePoint);
    g.fillStyle = '#ff9f2e';
    g.beginPath(); g.moveTo(cx - 4, H); g.lineTo(cx + 4, H); g.lineTo(cx, H - 5); g.fill();
    for (let k = 0; k < 8; k++) {
      const c = s.cues[k];
      if (!c) continue;
      const hx = X(c.time);
      g.fillStyle = c.color || HOTCUE_COLORS[k];
      g.fillRect(hx, 0, 1, H);
      g.fillRect(hx, 0, 5, 5);
    }
    g.fillStyle = '#ffffff';
    g.fillRect(Math.min(W - 2, x), 0, 2, H);
  }

  return {
    setFocused(on) { root.classList.toggle('is-focused', !!on); },
    jumpSize: () => jump,
    loopSize: () => autoLoop,
    setSampler(x) { sampler = x; padsSig = ''; },
  };
}

/** Tempo % implied by the effective BPM (falls back to the stored tempo when there is no grid). */
function effPct(s) {
  if (!s.loaded || !(s.baseBpm > 0) || !(s.bpm > 0)) return s.tempoPct || 0;
  const p = (s.bpm / s.baseBpm - 1) * 100;
  return Math.abs(p - s.tempoPct) < 0.005 ? s.tempoPct : p;
}

/** Key of the tempo-master deck (with its key shift), for harmonic colouring. */
function engineMasterKey(engine, self) {
  const m = engine.masterTempo();
  if (!m || m.deck === self.index) return null;
  return deckKey(engine.decks[m.deck].state);
}

// ------------------------------------------------------------------ jog wheel

function wireJog(el, deck) {
  let last = 0, cx = 0, cy = 0, touching = false;
  const angle = e => Math.atan2(e.clientY - cy, e.clientX - cx);
  el.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !deck.state.loaded) return;
    e.preventDefault(); el.setPointerCapture(e.pointerId);
    const r = el.getBoundingClientRect();
    cx = r.left + r.width / 2; cy = r.top + r.height / 2;
    const dist = Math.hypot(e.clientX - cx, e.clientY - cy) / (r.width / 2);
    touching = dist < 0.8; // platter top vs outer ring
    if (touching) { deck.jogTouch(true); el.classList.add('is-touch'); }
    last = angle(e);
    el.onpointermove = ev => {
      const a = angle(ev);
      let d = a - last;
      if (d > Math.PI) d -= 2 * Math.PI; else if (d < -Math.PI) d += 2 * Math.PI;
      last = a;
      deck.jogMove(d / (2 * Math.PI));
    };
    el.onpointerup = el.onpointercancel = () => {
      el.onpointermove = null;
      if (touching) { deck.jogTouch(false); el.classList.remove('is-touch'); }
      touching = false;
    };
  });
  el.addEventListener('wheel', e => { if (!deck.state.loaded) return; e.preventDefault(); deck.jogMove(-e.deltaY / 2400); }, { passive: false });
}
