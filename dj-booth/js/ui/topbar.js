// Top bar: wordmark, MIX/STUDIO/PADS switch, skill tier selector, AutoMix, master tempo, clock, mix recorder (with save),
// MIDI status + MIDI learn, 2/4 deck switch, settings and help.

import { bus, toast } from '../core/bus.js';
import { settings } from '../core/store.js';
import { button, segmented } from '../core/controls.js';
import { startMidi } from '../core/midi.js';
import { h, onFrame, setText, setClass, fmtTime } from '../core/util.js';
import { canSave, VERSION } from './overlays.js';
import { ICONS } from './icons.js';
import { tierSelector } from './tiers.js';

const VIEWS = ['mix', 'studio', 'pads'];
const viewOf = v => (VIEWS.includes(v) ? v : 'mix');

const pad2 = n => String(n).padStart(2, '0');

export function mountTopbar(root, engine, overlays, { midiLearn, keymap, automixButton }) {
  root.replaceChildren();
  const rec = engine.recorder;

  // ---------------------------------------------------------------- left: brand + view
  const brand = h('button', { type: 'button', class: 'tb-brand', title: `About Afterhours ${VERSION}`, onclick: () => overlays.openAbout?.() }, h('span', { class: 'wordmark' }, 'AFTERHOURS'));
  const view = segmented({
    id: 'app.view', aria: 'View', cls: 'tb-view',
    options: [{ value: 'mix', label: 'Mix', title: 'Mix: decks and mixer [M]' }, { value: 'studio', label: 'Studio', title: 'Studio: make beats and tracks' },
      { value: 'pads', label: 'Pads', title: 'EDM pad: trigger loops and one-shots' }],
    value: viewOf(settings.get('view')),
    onChange: v => bus.emit('view', { view: v }),
  });
  settings.on('view', v => view.set(viewOf(v), true));
  const skill = tierSelector();
  const skillBox = h('div', { class: 'tb-skillbox', title: 'Skill level: how many controls you see' }, h('span', { class: 'tb-cap' }, 'Level'), skill.el);

  // ---------------------------------------------------------------- centre: tempo + clock
  const bpmVal = h('span', { class: 'tb-bpm-val num' }, '---.--');
  const bpmDeck = h('span', { class: 'tb-bpm-deck' }, '');
  const masterBox = h('div', { class: 'tb-master', title: 'Tempo master: the deck others sync to' },
    h('span', { class: 'tb-cap' }, 'Master'), bpmVal, h('span', { class: 'tb-unit' }, 'BPM'), bpmDeck);
  const clock = h('span', { class: 'tb-clock num', title: 'Time' }, '--:--');

  // ---------------------------------------------------------------- recorder
  const recTime = h('span', { class: 'tb-rec-time num' }, '00:00');
  const recBtn = button({
    id: 'app.rec', cls: 'tb-rec', html: '<i class="rec-dot" aria-hidden="true"></i><span>Rec</span>', title: 'Record the mix to a file',
    aria: 'Record the mix', onPress: () => toggleRecord(),
  });
  recBtn.el.append(recTime);
  const takeBox = h('div', { class: 'tb-take', hidden: true });
  let take = null; // {blob, seconds, at}

  async function toggleRecord() {
    if (!rec.supported) { toast('Recording is not supported in this browser.', 'warn'); return; }
    if (rec.state === 'recording') {
      try {
        const blob = await rec.stop();
        if (!blob.size) { toast('The recording was empty.', 'warn'); return; }
        take = { blob, seconds: rec.elapsed, at: new Date() };
        showTake();
      } catch (e) { console.error('[rec] stop', e); toast(`Recording failed: ${e?.message || e}`, 'error'); }
      return;
    }
    try {
      await engine.resume();
      rec.start();
      take = null; takeBox.hidden = true;
    } catch (e) { console.error('[rec] start', e); toast(`Could not start recording: ${e?.message || e}`, 'error'); }
  }

  async function showTake() {
    const name = `afterhours-mix-${take.at.getFullYear()}${pad2(take.at.getMonth() + 1)}${pad2(take.at.getDate())}-${pad2(take.at.getHours())}${pad2(take.at.getMinutes())}.webm`;
    const mb = (take.blob.size / 1048576).toFixed(1);
    const save = h('button', { type: 'button', class: 'ctl-btn sm primary', onclick: async () => {
      save.disabled = true;
      const ok = await overlays.saveFile(name, take.blob);
      save.disabled = false;
      if (ok) { take = null; takeBox.hidden = true; }
    } }, 'Save');
    const discard = h('button', { type: 'button', class: 'ctl-btn sm', title: 'Discard the recording', onclick: () => { take = null; takeBox.hidden = true; } }, 'Discard');
    const savable = await canSave();
    takeBox.replaceChildren(
      h('span', { class: 'tb-take-info' }, h('b', null, 'Mix recorded'), h('span', { class: 'num' }, `${fmtTime(take.seconds, false)} · ${mb} MB`)),
      savable ? save : h('span', { class: 'tb-take-info' }, 'Saving is unavailable here'), discard);
    takeBox.hidden = false;
  }

  // ---------------------------------------------------------------- MIDI
  const midiDot = h('i', { class: 'midi-dot' });
  const midiLabel = h('span', { class: 'midi-label' }, 'MIDI');
  const midiBox = h('button', { type: 'button', class: 'tb-midi', title: 'MIDI', onclick: () => startMidi() }, midiDot, midiLabel);
  bus.on('midi:status', st => {
    const n = st.inputs?.length || 0;
    midiBox.classList.toggle('is-ok', st.available && n > 0);
    midiBox.classList.toggle('is-off', !st.available);
    midiLabel.textContent = !st.available ? 'No MIDI' : n ? (n === 1 ? st.inputs[0].name : `${n} devices`) : 'MIDI';
    midiBox.title = !st.available ? st.reason : n ? `Connected: ${st.inputs.map(i => i.name).join(', ')}` : 'MIDI ready: no device connected. Plug in a controller or keyboard.';
  });
  bus.on('midi:message', () => { midiDot.classList.remove('is-act'); void midiDot.offsetWidth; midiDot.classList.add('is-act'); });
  const learnBtn = button({ cls: 'tb-learn outline', label: 'Learn', title: 'MIDI learn: map controller knobs and pads to any control', mode: 'toggle',
    onToggle: on => midiLearn.set(on) });
  bus.on('midi:learn', ({ on }) => learnBtn.setOn(on));

  // ---------------------------------------------------------------- right: decks, settings, help
  const decks = segmented({
    id: 'app.decks', aria: 'Number of decks', cls: 'tb-decks',
    options: [{ value: 2, label: '2', title: '2 decks' }, { value: 4, label: '4', title: '4 decks' }],
    value: settings.get('deckCount') === 2 ? 2 : 4,
    onChange: v => settings.set('deckCount', v),
  });
  settings.on('deckCount', v => decks.set(v, true));
  decks.el.dataset.tier = 'pro';                 // Noob / Starter always use 2 decks
  learnBtn.el.dataset.tier = 'pro'; midiBox.dataset.tier = 'starter';
  const gear = h('button', { type: 'button', class: 'tb-icon', title: 'Settings [,]', 'aria-label': 'Settings', onclick: () => overlays.openSettings() });
  gear.innerHTML = ICONS.gear;
  const help = h('button', { type: 'button', class: 'tb-icon tb-help', title: 'Keyboard shortcuts [?]', 'aria-label': 'Keyboard shortcuts', onclick: () => overlays.openShortcuts(keymap) });
  help.innerHTML = ICONS.help;

  // Audio paused by the browser (tab in background, device change...): one click resumes.
  const audioBtn = h('button', { type: 'button', class: 'tb-audio', hidden: true, title: 'The browser paused audio. Click to resume',
    onclick: () => { engine.resume?.(); } }, h('i', { class: 'tb-audio-dot' }), h('span', null, 'Audio paused: click to resume'));
  bus.on('audio:state', e => { audioBtn.hidden = !e || e.state === 'running'; });

  root.append(
    h('div', { class: 'tb-left' }, brand, view.el, skillBox),
    h('div', { class: 'tb-mid' }, audioBtn, masterBox, h('span', { class: 'tb-sep' }), clock),
    h('div', { class: 'tb-right' }, automixButton?.el || '', takeBox, recBtn.el, h('span', { class: 'tb-sep' }), midiBox, learnBtn.el, h('span', { class: 'tb-sep' }),
      h('span', { class: 'tb-cap', dataset: { tier: 'pro' } }, 'Decks'), decks.el, gear, help),
  );

  // ---------------------------------------------------------------- per frame
  let lastClock = '';
  onFrame(now => {
    const m = engine.masterTempo();
    setText(bpmVal, m ? m.bpm.toFixed(2) : '---.--');
    setText(bpmDeck, m ? `Deck ${m.deck + 1}` : '');
    if (m) bpmDeck.style.color = `var(--deck-${m.deck + 1})`;
    setClass(masterBox, 'is-empty', !m);
    const recording = rec.state === 'recording';
    setClass(recBtn.el, 'is-rec', recording);
    setClass(recBtn.el, 'blink', recording && (now % 1000) < 500);
    setText(recTime, fmtTime(recording ? rec.elapsed : 0, false).padStart(5, '0'));
    const d = new Date(), c = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    if (c !== lastClock) { lastClock = c; clock.textContent = c; }
  });

  return { toggleRecord };
}
