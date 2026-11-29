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
//
// Hardened parser: each input keeps its own running-status / partial-message state, so a
// device that splits messages across events, uses running status, or is unplugged in the
// middle of a message cannot confuse another device or the next message. SysEx is skipped
// (including when it spans events), realtime bytes (clock etc.) are dropped even inside other
// messages, and stray data bytes / truncated messages are ignored. A handler that throws on
// 'midi:message' cannot stop MIDI (the bus isolates handlers).

import { bus } from './bus.js';

export const midi = { available: false, inputs: [], reason: 'Not started' };

function status() {
  bus.emit('midi:status', { available: midi.available, reason: midi.reason, inputs: midi.inputs.map(i => ({ id: i.id, name: i.name })) });
}

/** Data bytes needed after a channel status byte. */
const dataLen = st => (st === 0xc0 || st === 0xd0 ? 1 : 2);

/** Per-input parser state. */
function makeParser(name) {
  return { name, running: 0, buf: [], sysex: false };
}

function emitMsg(p, statusByte, d1, d2) {
  const st = statusByte & 0xf0, channel = statusByte & 0x0f;
  let type = 'other', number = d1 ?? 0, value = d2 ?? 0;
  if (st === 0x90 && value > 0) type = 'noteon';
  else if (st === 0x80 || (st === 0x90 && value === 0)) type = 'noteoff';
  else if (st === 0xb0) type = 'cc';
  else if (st === 0xe0) { type = 'pitchbend'; value = (((d2 << 7) | d1) - 8192) / 8192; number = 0; }
  else if (st === 0xc0 || st === 0xd0) value = 0;
  const raw = Uint8Array.from(dataLen(st) === 1 ? [statusByte, d1] : [statusByte, d1, d2]);
  bus.emit('midi:message', { input: p.name, type, channel, number, value, raw });
}

/** Feed raw bytes for one input. Exported for tests (feed(parser, bytes)). */
export function feed(p, data) {
  if (!data || typeof data.length !== 'number') return;
  for (let i = 0; i < data.length; i++) {
    const b = data[i];
    if (typeof b !== 'number' || !Number.isInteger(b) || b < 0 || b > 255) { p.buf = []; continue; } // garbage
    if (b >= 0xf8) continue;                         // realtime: may appear anywhere, ignored
    if (b === 0xf0) { p.sysex = true; p.buf = []; p.running = 0; continue; }
    if (b === 0xf7) { p.sysex = false; continue; }
    if (b >= 0x80) {                                  // a status byte ends any sysex / partial message
      p.sysex = false; p.buf = [];
      if (b >= 0xf0) { p.running = 0; continue; }     // system common (MTC, song position...): ignored, cancels running status
      p.running = b;
      continue;
    }
    if (p.sysex || !p.running) continue;             // sysex payload or stray data byte
    p.buf.push(b);
    if (p.buf.length === dataLen(p.running & 0xf0)) {
      const [d1, d2] = p.buf; p.buf = [];
      emitMsg(p, p.running, d1, d2);                  // running status: keep p.running for the next data bytes
    }
  }
}

export const createParser = makeParser;

const parsers = new WeakMap();
function parserFor(input) {
  let p = parsers.get(input);
  if (!p) { p = makeParser(String(input?.name || '')); parsers.set(input, p); }
  return p;
}

function onMessage(e) {
  try {
    const input = e.currentTarget || e.target;
    feed(parserFor(input || {}), e.data);
  } catch (err) { console.warn('[midi] ignored a malformed message', err); }
}

let access = null;
let attached = new Set();
function refresh() {
  let inputs = [];
  try { inputs = access ? [...access.inputs.values()] : []; } catch (e) { inputs = []; }
  // Detach from inputs that went away (their partial messages are dropped with them).
  for (const i of attached) if (!inputs.includes(i) || i.state === 'disconnected') { try { i.onmidimessage = null; } catch (e) { /* gone */ } attached.delete(i); parsers.delete(i); }
  midi.inputs = inputs.filter(i => i.state !== 'disconnected');
  midi.inputs.forEach(i => { if (!attached.has(i)) { i.onmidimessage = onMessage; attached.add(i); } });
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
    access.onstatechange = () => { try { refresh(); } catch (e) { console.warn('[midi] statechange', e); } };
    refresh();
  } catch (e) {
    midi.available = false;
    midi.reason = 'MIDI is blocked in this view. Open the app directly in Chrome or Edge to use a keyboard or controller.';
    status();
  }
  return midi;
}

/** Test hook: feed bytes as if they came from an input named `name`. */
export function _inject(name, bytes) { feed(parserFor(_fake(name)), bytes); }
const fakes = new Map();
const _fake = name => { if (!fakes.has(name)) fakes.set(name, { name }); return fakes.get(name); };
/** Test hook: simulate an input disconnecting (drops its parser state). */
export function _disconnect(name) { parsers.delete(_fake(name)); }

/** Note number -> name, e.g. 60 -> "C4". */
export const noteName = n => ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][n % 12] + (Math.floor(n / 12) - 1);
export const noteFreq = n => 440 * Math.pow(2, (n - 69) / 12);
