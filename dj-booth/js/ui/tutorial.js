// Interactive coach-mark tours, one per deck tier plus the EDM pad and the Studio.
//
//   startTutorial(name 'noob'|'starter'|'pro'|'best'|'edmpad'|'studio', {engine, library}) -> {close()} | null
//   listTutorials() -> [{name, title, blurb, steps, done}]
//   maybeStartTutorial(name, ctx)   starts it only if it was never finished or skipped
//   isTutorialOpen()
//
// Each step spotlights a target found by its control-registry id (data-ctl, stable across restyles) or a CSS
// selector, explains it in plain words, and where it can, waits for the user to really do it (engine state or a
// click on the target), then moves on by itself. Steps whose target is not visible in the current tier/layout are
// skipped. Completion (finished or skipped) is stored in settings.tutorialsDone.

import { settings } from '../core/store.js';
import { bus } from '../core/bus.js';
import { h } from '../core/util.js';

const D = (ctx, i) => ctx.engine?.decks?.[i]?.state || {};
const ctlVal = id => { const el = document.querySelector(`[data-ctl="${id}"]`); return el ? Number(el.getAttribute('aria-valuenow') ?? (el.classList.contains('is-on') ? 1 : 0)) : NaN; };
/** Waits until a control's value moves away from where it was when the step started. */
const moved = (id, by = 0.04) => ({ init: () => ctlVal(id), test: (ctx, v0) => Math.abs(ctlVal(id) - v0) > by });
const isOn = id => document.querySelector(`[data-ctl="${id}"]`)?.classList.contains('is-on');

// target: a registry id, or 'css:<selector>' (a list = first visible wins). wait: {init?, test(ctx, init)} or 'click'.
const TOURS = {
  noob: { title: 'Noob: your first mix', blurb: 'Play a song, change the volume, and blend into a second song.', steps: [
    { title: 'Welcome to the booth', text: 'Two turntables (decks) play songs. The mixer in the middle blends them together. Let’s do your first mix. It takes about a minute.' },
    { target: 'deck1.play', title: 'Press PLAY on deck 1', text: 'This starts the song on the left deck. Go on, press it.', wait: { test: ctx => D(ctx, 0).playing } },
    { target: 'mixer.ch1.fader', title: 'This is the volume', text: 'Each deck has its own volume slider. Drag deck 1’s slider down a bit, then back up.', wait: moved('mixer.ch1.fader') },
    { target: 'deck2.sync', title: 'Press SYNC on deck 2', text: 'SYNC makes deck 2 match deck 1’s speed, so the beats line up by themselves.', wait: { test: ctx => D(ctx, 1).sync } },
    { target: 'deck2.play', title: 'Start deck 2', text: 'Press PLAY on deck 2. You won’t hear much yet, because the crossfader is still on deck 1’s side.', wait: { test: ctx => D(ctx, 1).playing } },
    { target: 'mixer.xfader', title: 'Slide across to deck 2', text: 'The crossfader blends from one deck to the other. Slide it slowly all the way to the right. That’s a mix!', wait: { test: ctx => (ctx.engine?.mixer?.crossfader ?? 0) > 0.8 } },
    { target: 'mixer.ch1.color', title: 'The filter knob', text: 'Turn it left for a muffled sound, right for a thin one. Back to the middle is normal.', wait: moved('mixer.ch1.color', 0.15) },
    { target: ['app.automix', 'css:.automix-btn', 'css:[data-automix]'], title: 'AutoMix', text: 'Short on time? AutoMix picks a song that fits and blends it in for you.' },
    { target: ['css:#browser .br-main', 'css:#browser'], title: 'Your music', text: 'All your songs live here. Drag one onto a deck, or use the Play on deck buttons. You’re ready to DJ!' },
  ] },
  starter: { title: 'Starter: cues, loops and EQ', blurb: 'Hot cues, loops, tempo, EQ, a simple effect and sampler pads.', steps: [
    { title: 'Starter tools', text: 'Same booth, a few more tools. We’ll set a hot cue, make a loop, shape the sound and fire a sample.' },
    { target: 'deck1.play', title: 'Get deck 1 playing', text: 'Press PLAY on deck 1 if it isn’t playing already.', wait: { test: ctx => D(ctx, 0).playing } },
    { target: 'deck1.pad1', title: 'Set a hot cue', text: 'Press pad 1 to save this spot in the song. Press it again later to jump straight back.', wait: { test: ctx => !!D(ctx, 0).cues?.[0] } },
    { target: 'deck1.autoloop', title: 'Make a loop', text: 'This repeats the last few beats forever. Press it to loop, press again to let go.', wait: { test: ctx => !!D(ctx, 0).loop?.active } },
    { target: 'deck1.tempo', title: 'Tempo', text: 'This slider speeds the song up or slows it down. Nudge it a little.', wait: { test: (ctx, t0) => Math.abs((D(ctx, 0).tempoPct || 0) - t0) > 0.2, init: ctx => D(ctx, 0).tempoPct || 0 } },
    { target: 'mixer.ch1.eq.low', title: 'Bass (EQ)', text: 'These three knobs are treble, mids and bass. Turn the bass down to make room when two songs play together.', wait: moved('mixer.ch1.eq.low', 0.1) },
    { target: ['fx.on', 'fx.level', 'css:#beatfx'], title: 'Add an effect', text: 'Echo and reverb make things spacey. Turn it on and set how much you want.', wait: 'click' },
    { target: ['sampler.pad1', 'css:#sampler'], title: 'Sampler pads', text: 'Each pad plays a sound: horns, sirens, drops. Tap one!', wait: 'click' },
    { target: 'deck2.sync', title: 'Don’t forget SYNC', text: 'Before you blend in deck 2, press SYNC so both songs run at the same speed. Have fun!' },
  ] },
  pro: { title: 'Pro: the full club layout', blurb: 'Pads, beat jump, key lock, trim, colour FX, beat FX, headphones and recording.', steps: [
    { title: 'The club layout', text: 'Everything is here, in the same order as club gear. This tour points out the pro tools quickly.' },
    { target: 'deck1.padmode', title: 'Pad modes', text: 'The 8 pads do different jobs: hot cues, loops, rolls, slicer and more. Pick a mode here.', wait: 'click' },
    { target: 'deck1.jumpfwd', title: 'Beat jump', text: 'Jumps forward or back by whole beats, keeping the mix in time. Try it.', wait: 'click' },
    { target: 'deck1.keylock', title: 'Key lock', text: 'Keeps the musical key the same when you change tempo. No chipmunk voices.' },
    { target: 'deck1.slip', title: 'Slip', text: 'With slip on, loops, scratches and reverse snap back to where the song would have been.' },
    { target: 'mixer.ch1.trim', title: 'Trim (gain)', text: 'Sets the channel’s level before the EQ. Aim for the meter to peak just below the top.', wait: moved('mixer.ch1.trim', 0.2) },
    { target: ['mixer.colorfx.filter', 'mixer.ch1.color'], title: 'Sound colour FX', text: 'Choose what the Color knob does on every channel: filter, dub echo, space, noise, crush or pitch.' },
    { target: ['fx.level', 'css:#beatfx'], title: 'Beat FX', text: 'Tempo-synced effects. Pick the channel, the beat length and the level, then hit ON.' },
    { target: ['mixer.ch1.cue', 'mixer.cueMix'], title: 'Headphones', text: 'CUE sends a channel to your headphones so you can line up the next song before the crowd hears it.' },
    { target: ['app.rec', 'css:.tb-rec'], title: 'Record your set', text: 'Press REC to record the master output to a file.' },
    { target: ['css:.tb-learn'], title: 'MIDI and keyboard', text: 'Learn maps your controller. In Settings you can also make your own keyboard shortcuts.' },
  ] },
  best: { title: 'Best: remix tools', blurb: 'Per-deck remix FX, quick stems, tape stop, 4 decks and the EDM pad.', steps: [
    { title: 'Remix mode', text: 'Best has a remix rack on every deck: eight effects, quick stems and a tape stop. Let’s try them.' },
    { target: 'deck1.play', title: 'Get deck 1 playing', text: 'Effects are easier to hear on a playing song.', wait: { test: ctx => D(ctx, 0).playing } },
    { target: 'deck1.remix', title: 'Open the remix rack', text: 'Press REMIX on deck 1 to open its effects rack.', wait: { test: () => isOn('deck1.remix') }, skip: () => isOn('deck1.remix') },
    { target: 'deck1.fx.reverb', title: 'Reverb', text: 'Turn up the reverb knob. It sounds like the song moved into a huge hall.', wait: moved('deck1.fx.reverb', 0.1) },
    { target: 'deck1.fx.echo', title: 'Echo', text: 'An echo that follows the beat. Great at the end of a phrase.', wait: moved('deck1.fx.echo', 0.1) },
    { target: 'deck1.fx.filter', title: 'Filter', text: 'Left removes the highs, right removes the bass. Middle is off.' },
    { target: ['deck1.stem.vocal', 'deck1.stem.mode'], title: 'Quick stems', text: 'Turn parts of the song up or down: vocals, melody, bass, drums. (Quick stems use filters, so it’s a rough split.)' },
    { target: 'deck1.stem.mode', title: 'Acapella / Instrumental', text: 'One click for just the vocal, or everything but the vocal.' },
    { target: 'deck1.tapestop', title: 'Tape stop', text: 'Slows the deck to a halt like a turntable losing power. A classic drop trick.' },
    { target: ['app.decks', 'css:.tb-decks'], title: 'Four decks', text: 'Run up to four decks at once for mash-ups.' },
    { target: ['app.view', 'css:.tb-view'], title: 'The EDM pad', text: 'Switch to PADS to play loops and one-shots in time with your mix. It has its own tutorial.' },
  ] },
  edmpad: { title: 'EDM pad', blurb: 'Launch loops and one-shots in time, with a filter and reverb.', view: 'pads', steps: [
    { title: 'The EDM pad', text: 'A grid of loops and hits, all in the same key and tempo. Everything you press starts on the beat.' },
    { target: 'pads.r1c1', title: 'Start a loop', text: 'Tap this pad. It starts on the next beat and keeps looping.', wait: 'click' },
    { target: 'pads.r1c2', title: 'Stack another', text: 'Each column is one kind of sound. Add a second one.', wait: 'click' },
    { target: 'pads.col1.vol', title: 'Column volume', text: 'Each column has its own volume.' },
    { target: 'pads.fx.filter', title: 'Filter', text: 'Sweep the filter for a build-up.', wait: moved('pads.fx.filter', 0.1) },
    { target: 'pads.fx.reverb', title: 'Reverb', text: 'Add space to the whole pad.' },
    { target: 'pads.stopall', title: 'Stop all', text: 'Stops every pad at once. Then build it up again!' },
  ] },
  studio: { title: 'Studio', blurb: 'Make a beat, play the synth and send it to your DJ library.', view: 'studio', steps: [
    { title: 'The Studio', text: 'Make your own beats here, then play them on the decks.' },
    { target: 'studio.random', title: 'Start with a random beat', text: 'Press Random for a ready-made drum pattern.', wait: 'click' },
    { target: 'studio.play', title: 'Play it', text: 'Press Play to hear your beat.', wait: 'click' },
    { target: ['css:#studio .st-grid', 'css:#studio .st-steps', 'studio.kit'], title: 'Edit the steps', text: 'Each square is a sixteenth note. Click squares to add or remove hits.' },
    { target: 'studio.kit', title: 'Drum kits', text: 'Swap the whole kit with one click.' },
    { target: ['studio.synth.cutoff', 'studio.inst'], title: 'The keys', text: 'Play the synth with your computer keyboard or the on-screen keys.' },
    { target: 'studio.send', title: 'Send to DJ', text: 'Renders your beat and puts it in the library so you can mix it.' },
  ] },
};

const NAMES = Object.keys(TOURS);
const EXTRA_KEY = 'afterhours.tutorials.extra.v1'; // edmpad/studio: settings.tutorialsDone only accepts the 4 tiers

function doneMap() {
  const m = { ...(settings.get('tutorialsDone') || {}) };
  try { Object.assign(m, JSON.parse(localStorage.getItem(EXTRA_KEY) || '{}')); } catch (e) { /* storage blocked */ }
  return m;
}
function markDone(name) {
  settings.set('tutorialsDone', { ...(settings.get('tutorialsDone') || {}), [name]: true });
  if (!(settings.get('tutorialsDone') || {})[name]) {
    try { localStorage.setItem(EXTRA_KEY, JSON.stringify({ ...JSON.parse(localStorage.getItem(EXTRA_KEY) || '{}'), [name]: true })); } catch (e) { /* ignore */ }
  }
  bus.emit('tutorial:done', { name });
}

export function listTutorials() {
  const d = doneMap();
  return NAMES.map(name => ({ name, title: TOURS[name].title, blurb: TOURS[name].blurb, steps: TOURS[name].steps.length, done: !!d[name] }));
}

let current = null;
let lastCtx = {};
export const isTutorialOpen = () => !!current;

export function maybeStartTutorial(name, ctx) {
  if (doneMap()[name]) return null;
  return startTutorial(name, ctx);
}

function visible(el) {
  if (!el?.isConnected) return false;
  if (el.closest('[hidden]')) return false;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  const cs = getComputedStyle(el);
  return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05;
}
function findTarget(t) {
  if (!t) return null;
  for (const one of [].concat(t)) {
    const el = one.startsWith('css:') ? document.querySelector(one.slice(4)) : document.querySelector(`[data-ctl="${CSS.escape(one)}"]`);
    if (visible(el)) return el;
  }
  return undefined; // a target that isn't on screen: skip the step
}

export function startTutorial(name, ctx = {}) {
  const tour = TOURS[name];
  if (!tour) { console.warn('[tutorial] unknown tutorial', name); return null; }
  current?.close(false);
  lastCtx = { ...lastCtx, ...ctx };
  const c = { engine: ctx.engine || lastCtx.engine || window.__afterhours?.engine, library: ctx.library || lastCtx.library || window.__afterhours?.library };
  if (tour.view && document.getElementById('app')?.dataset.view !== tour.view) bus.emit('view', { view: tour.view });

  const steps = tour.steps;
  const spot = h('div', { class: 'tut-spot', 'aria-hidden': 'true' });
  const dots = h('div', { class: 'tut-dots', 'aria-hidden': 'true' }, steps.map(() => h('i')));
  const titleEl = h('h3', { class: 'tut-title', id: 'tut-title' });
  const textEl = h('p', { class: 'tut-text' });
  const status = h('p', { class: 'tut-status', 'aria-live': 'polite' });
  const backBtn = h('button', { type: 'button', class: 'ctl-btn sm tut-back' }, 'Back');
  const nextBtn = h('button', { type: 'button', class: 'ctl-btn sm primary tut-next' }, 'Next');
  const skipBtn = h('button', { type: 'button', class: 'tut-skip' }, 'Skip tour');
  const count = h('span', { class: 'tut-count num' });
  const card = h('div', { class: 'tut-card', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'tut-title', 'data-tour': name },
    h('div', { class: 'tut-head' }, h('span', { class: 'tut-badge' }, tour.title.split(':')[0]), count, skipBtn),
    titleEl, textEl, status,
    h('div', { class: 'tut-foot' }, dots, h('span', { class: 'tut-btns' }, backBtn, nextBtn)));
  const layer = h('div', { class: 'tut-layer' }, spot, card);
  (document.getElementById('overlays') || document.body).append(layer);

  let idx = -1, target = null, waitInit, timer = 0, raf = 0, advancing = 0, dir = 1, lastRect = '';
  const history = [];

  const place = () => {
    raf = requestAnimationFrame(place);
    const vw = innerWidth, vh = innerHeight, phone = vw < 640;
    let r = target && target.isConnected ? target.getBoundingClientRect() : null;
    const key = r ? `${r.left|0},${r.top|0},${r.width|0},${r.height|0},${vw},${vh}` : `none,${vw},${vh}`;
    if (key === lastRect) return;
    lastRect = key;
    layer.classList.toggle('is-phone', phone);
    if (!r) { spot.hidden = true; card.classList.add('is-center'); card.style.left = card.style.top = ''; return; }
    card.classList.remove('is-center');
    const pad = 6;
    spot.hidden = false;
    Object.assign(spot.style, { left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.width + pad * 2}px`, height: `${r.height + pad * 2}px` });
    const cw = card.offsetWidth, ch = card.offsetHeight;
    let x, y;
    if (phone) { x = 8; y = r.top + r.height / 2 > vh / 2 ? 8 : vh - ch - 8; }
    else {
      const below = r.bottom + pad + 12, above = r.top - pad - 12 - ch;
      if (below + ch < vh - 8) { y = below; x = r.left + r.width / 2 - cw / 2; }
      else if (above > 8) { y = above; x = r.left + r.width / 2 - cw / 2; }
      else { y = r.top + r.height / 2 - ch / 2; x = r.right + pad + 12 + cw < vw - 8 ? r.right + pad + 12 : r.left - pad - 12 - cw; }
    }
    card.style.left = `${Math.round(Math.max(8, Math.min(x, vw - cw - 8)))}px`;
    card.style.top = `${Math.round(Math.max(8, Math.min(y, vh - ch - 8)))}px`;
  };

  const onTargetClick = e => { if (target && target.contains(e.target) && steps[idx]?.wait === 'click') success(); };
  window.addEventListener('pointerdown', onTargetClick, true);

  const success = () => {
    if (advancing) return;
    card.classList.add('is-done');
    status.textContent = 'Nice!';
    advancing = setTimeout(() => { advancing = 0; go(idx + 1, 1); }, 700);
  };

  function show(i) {
    const s = steps[i];
    idx = i; target = findTarget(s.target) || null; lastRect = '';
    clearInterval(timer); clearTimeout(advancing); advancing = 0;
    card.classList.remove('is-done');
    titleEl.textContent = s.title; textEl.textContent = s.text;
    const waits = !!s.wait;
    status.textContent = waits ? 'Your turn. Do it, or press Next.' : '';
    card.classList.toggle('is-waiting', waits);
    count.textContent = `${i + 1} / ${steps.length}`;
    [...dots.children].forEach((d, k) => { d.classList.toggle('is-on', k === i); d.classList.toggle('is-past', k < i); });
    backBtn.disabled = !history.length;
    const last = steps.slice(i + 1).every(x => x.target && findTarget(x.target) === undefined);
    nextBtn.textContent = last ? 'Finish' : 'Next';
    target?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    if (s.wait && s.wait !== 'click') {
      try { waitInit = s.wait.init ? s.wait.init(c) : undefined; } catch (e) { waitInit = undefined; }
      timer = setInterval(() => { try { if (s.wait.test(c, waitInit)) { clearInterval(timer); success(); } } catch (e) { /* keep waiting */ } }, 150);
    }
    (s.wait ? nextBtn : nextBtn).focus({ preventScroll: true });
  }

  function go(i, d) {
    dir = d;
    const skip = st => (st.target && findTarget(st.target) === undefined) || (d > 0 && st.skip?.());
    while (i >= 0 && i < steps.length && skip(steps[i])) i += d;
    if (i >= steps.length) { finish(true); return; }
    if (i < 0) return;
    if (d > 0 && idx >= 0) history.push(idx);
    show(i);
  }

  const onKey = e => {
    if (e.key === 'Escape' && !document.querySelector('.dlg-back')) { e.preventDefault(); e.stopImmediatePropagation(); finish(false); }
  };
  window.addEventListener('keydown', onKey, true);

  function finish(completed) {
    if (!layer.isConnected) return;
    cleanup();
    markDone(name);
    if (completed) bus.emit('toast', { msg: `Tutorial finished: ${tour.title}. Replay it any time from Help (?) → Tutorials.`, kind: 'ok' });
  }
  function cleanup() {
    clearInterval(timer); clearTimeout(advancing); cancelAnimationFrame(raf);
    window.removeEventListener('pointerdown', onTargetClick, true);
    window.removeEventListener('keydown', onKey, true);
    layer.remove();
    if (current === api) current = null;
  }

  backBtn.onclick = () => { const p = history.pop(); if (p != null) show(p); backBtn.disabled = !history.length; };
  nextBtn.onclick = () => go(idx + 1, 1);
  skipBtn.onclick = () => finish(false);

  const api = { name, close: (mark = false) => (mark ? finish(false) : cleanup()), get step() { return idx; }, get steps() { return steps.length; } };
  current = api;
  bus.emit('tutorial:started', { name });
  go(0, 1);
  raf = requestAnimationFrame(place);
  return api;
}

/** Help / Settings list of tutorials with replay buttons. onStart is called before a tour starts (to close a dialog). */
export function tutorialList(onStart) {
  return h('ul', { class: 'tut-list' }, listTutorials().map(t => h('li', { class: 'tut-li' },
    h('span', { class: 'tut-li-txt' }, h('b', null, t.title), h('small', null, t.blurb)),
    h('span', { class: `tut-li-state${t.done ? ' is-done' : ''}` }, t.done ? 'Done' : `${t.steps} steps`),
    h('button', { type: 'button', class: 'ctl-btn sm', 'data-tut': t.name, onclick: () => { onStart?.(); setTimeout(() => startTutorial(t.name, lastCtx), 0); } }, t.done ? 'Replay' : 'Start'))));
}
