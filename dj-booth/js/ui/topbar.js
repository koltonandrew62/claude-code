// Top bar: wordmark, MIX/STUDIO switch, master tempo, clock, mix recorder (with save),
// MIDI status + MIDI learn, 2/4 deck switch, settings and help.

import { bus, toast } from '../core/bus.js';
import { settings } from '../core/store.js';
import { button, segmented } from '../core/controls.js';
import { startMidi } from '../core/midi.js';
import { h, onFrame, setText, setClass, fmtTime } from '../core/util.js';
import { canSave } from './overlays.js';

const pad2 = n => String(n).padStart(2, '0');

export function mountTopbar(root, engine, overlays, { midiLearn, keymap }) {
  root.replaceChildren();
  const rec = engine.recorder;

  // ---------------------------------------------------------------- left: brand + view
  const brand = h('div', { class: 'tb-brand', title: 'Afterhours' }, h('span', { class: 'wordmark' }, 'AFTERHOURS'));
  const view = segmented({
    id: 'app.view', aria: 'View', cls: 'tb-view',
    options: [{ value: 'mix', label: 'Mix' }, { value: 'studio', label: 'Studio' }],
    value: settings.get('view') === 'studio' ? 'studio' : 'mix',
    onChange: v => bus.emit('view', { view: v }),
  });
  settings.on('view', v => view.set(v, true));

  // ---------------------------------------------------------------- centre: tempo + clock
  const bpmVal = h('span', { class: 'tb-bpm-val num' }, '---.--');
  const bpmDeck = h('span', { class: 'tb-bpm-deck' }, '');
  const masterBox = h('div', { class: 'tb-master', title: 'Tempo master: the deck others sync to' },
    h('span', { class: 'tb-cap' }, 'Master'), bpmVal, h('span', { class: 'tb-unit' }, 'BPM'), bpmDeck);
  const clock = h('span', { class: 'tb-clock num', title: 'Time' }, '--:--');

  // ---------------------------------------------------------------- recorder
  const recTime = h('span', { class: 'tb-rec-time num' }, '00:00');
  const recBtn = button({
    id: 'app.rec', cls: 'tb-rec', html: '<i class="rec-dot" aria-hidden="true"></i><span>REC</span>', title: 'Record the mix (Ctrl/⌘ + R)',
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
    midiLabel.textContent = !st.available ? 'NO MIDI' : n ? (n === 1 ? st.inputs[0].name : `${n} devices`) : 'MIDI';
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
  const gear = h('button', { type: 'button', class: 'tb-icon', title: 'Settings (,)', 'aria-label': 'Settings', onclick: () => overlays.openSettings() });
  gear.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 6.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8Zm7.2 4.6-1.6-.4a5.8 5.8 0 0 1-.5 1.3l.9 1.4-1.6 1.6-1.4-.9c-.4.2-.8.4-1.3.5l-.4 1.6H8.7l-.4-1.6a5.8 5.8 0 0 1-1.3-.5l-1.4.9L4 13.5l.9-1.4c-.2-.4-.4-.8-.5-1.3l-1.6-.4V8.8l1.6-.4c.1-.5.3-.9.5-1.3L4 5.7 5.6 4.1l1.4.9c.4-.2.8-.4 1.3-.5l.4-1.6h2.6l.4 1.6c.5.1.9.3 1.3.5l1.4-.9 1.6 1.6-.9 1.4c.2.4.4.8.5 1.3l1.6.4v2.4Z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>';
  const help = h('button', { type: 'button', class: 'tb-icon tb-help', title: 'Keyboard shortcuts (?)', 'aria-label': 'Keyboard shortcuts', onclick: () => overlays.openShortcuts(keymap) }, '?');

  root.append(
    h('div', { class: 'tb-left' }, brand, view.el),
    h('div', { class: 'tb-mid' }, masterBox, h('span', { class: 'tb-sep' }), clock),
    h('div', { class: 'tb-right' }, takeBox, recBtn.el, h('span', { class: 'tb-sep' }), midiBox, learnBtn.el, h('span', { class: 'tb-sep' }),
      h('span', { class: 'tb-cap' }, 'Decks'), decks.el, gear, help),
  );

  // ---------------------------------------------------------------- per frame
  let lastClock = '';
  onFrame(now => {
    const m = engine.masterTempo();
    setText(bpmVal, m ? m.bpm.toFixed(2) : '---.--');
    setText(bpmDeck, m ? `DECK ${m.deck + 1}` : '');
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
