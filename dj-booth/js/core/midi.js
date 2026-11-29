// Web MIDI input. Works where the browser and the page's frame allow it
// (desktop Chrome/Edge/Opera; Firefox asks; Safari has none). Everything else
// in the app must work without it.
//
// Events on the bus:
//   'midi:status'  {available: bool, reason?: string, inputs: [{id, name}]}
//   'midi:message' {input: name, type: 'noteon'|'noteoff'|'cc'|'pitchbend'|'other',
//                   channel: 0-15, number: 0-127, value: 0-127 (pitchbend: -1..1), raw: Uint8Array}
//
// Note-on with velocity 0 is reported as 'noteoff'.

import { bus } from './bus.js';

export const midi = { available: false, inputs: [], reason: 'Not started' };

function status() {
  bus.emit('midi:status', { available: midi.available, reason: midi.reason, inputs: midi.inputs.map(i => ({ id: i.id, name: i.name })) });
}

function onMessage(e) {
  const d = e.data, st = d[0] & 0xf0, channel = d[0] & 0x0f;
  let type = 'other', number = d[1] ?? 0, value = d[2] ?? 0;
  if (st === 0x90 && value > 0) type = 'noteon';
  else if (st === 0x80 || (st === 0x90 && value === 0)) type = 'noteoff';
  else if (st === 0xb0) type = 'cc';
  else if (st === 0xe0) { type = 'pitchbend'; value = (((d[2] << 7) | d[1]) - 8192) / 8192; number = 0; }
  else if (d[0] >= 0xf8) return; // clock / active sensing: ignore
  bus.emit('midi:message', { input: e.target?.name || '', type, channel, number, value, raw: d });
}

let access = null;
function refresh() {
  midi.inputs = access ? [...access.inputs.values()] : [];
  midi.inputs.forEach(i => { i.onmidimessage = onMessage; });
  status();
}

/** Ask for MIDI access. Safe to call more than once. Resolves to midi. */
export async function startMidi() {
  if (access) { refresh(); return midi; }
  if (!navigator.requestMIDIAccess) {
    midi.available = false; midi.reason = 'This browser has no Web MIDI (use Chrome or Edge on a computer).';
    status(); return midi;
  }
  try {
    access = await navigator.requestMIDIAccess({ sysex: false });
    midi.available = true; midi.reason = '';
    access.onstatechange = refresh;
    refresh();
  } catch (e) {
    midi.available = false;
    midi.reason = 'MIDI is blocked in this view. Open the app directly in Chrome or Edge to use a keyboard or controller.';
    status();
  }
  return midi;
}

/** Note number -> name, e.g. 60 -> "C4". */
export const noteName = n => ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][n % 12] + (Math.floor(n / 12) - 1);
export const noteFreq = n => 440 * Math.pow(2, (n - 69) / 12);
