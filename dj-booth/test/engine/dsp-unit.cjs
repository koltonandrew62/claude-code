/* Pure DSP unit tests for DeckDSP (runs in Node, no browser). node test/engine/dsp-unit.cjs */
const fs = require('fs'), path = require('path'), vm = require('vm');
const src = fs.readFileSync(path.join(__dirname, '../../src/deck-dsp.js'), 'utf8');
const sandbox = { globalThis: {} }; sandbox.globalThis = sandbox;
vm.runInNewContext(src, sandbox);
const DeckDSP = sandbox.DeckDSP;
let fails = 0;
const ok = (c, msg) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (!c) fails++; };

const SR = 48000;
/** click track: 1 kHz 8 ms bursts on every beat */
function clicks(bpm, secs, freq = 1000) {
  const n = SR * secs, L = new Float32Array(n), beat = 60 / bpm;
  for (let t = 0; t < secs; t += beat) { const s = Math.round(t * SR); for (let i = 0; i < SR * 0.008 && s + i < n; i++) L[s + i] = 0.8 * Math.sin(2 * Math.PI * freq * i / SR) * (1 - i / (SR * 0.008)); }
  return L;
}
function run(dsp, secs, onBlock) {
  const out = [], B = 128, nb = Math.round(secs * SR / B);
  const l = new Float32Array(B), r = new Float32Array(B);
  for (let b = 0; b < nb; b++) { if (onBlock) onBlock(b, dsp); dsp.process(l, r, b * B / SR); out.push(Float32Array.from(l)); }
  const all = new Float32Array(out.length * B); out.forEach((x, i) => all.set(x, i * B)); return all;
}
function onsets(sig, thr = 0.2) { const o = []; let last = -1e9; for (let i = 0; i < sig.length; i++) if (Math.abs(sig[i]) > thr && i - last > SR * 0.1) { o.push(i / SR); last = i; } return o; }
function zcFreq(sig, start, len) { let z = 0; for (let i = start + 1; i < start + len; i++) if ((sig[i - 1] <= 0) !== (sig[i] <= 0)) z++; return z / 2 / (len / SR); }

// 1. plain playback at rate 1, position advances exactly
{
  const d = new DeckDSP(SR); const L = clicks(120, 10);
  d.handle({ t: 'batch', seq: 1, cmds: [{ t: 'load', L, R: null, sr: SR, pos: 0 }, { t: 'play', on: true }] });
  const reps = []; d.report = (m) => reps.push(m);
  const out = run(d, 2);
  ok(Math.abs(d.pos / SR - 2) < 0.001, 'rate 1 advances 2 s in 2 s (' + (d.pos / SR).toFixed(4) + ')');
  const on = onsets(out); ok(on.length >= 3 && Math.abs(on[1] - 0.5) < 0.002, 'clicks at beat times ' + on.slice(0, 4).map((x) => x.toFixed(3)));
  ok(reps.length > 80 && reps.length < 120, 'position reports every ~20 ms (' + reps.length + ' in 2 s)');
}
// 2. key lock at 1.1: in time (onsets every 0.5/1.1 s) and pitch preserved (~1 kHz)
for (const rate of [1.1, 0.9]) {
  const d = new DeckDSP(SR); const L = clicks(120, 20);
  // long sine at 440 to measure pitch
  for (let i = SR * 12; i < SR * 14; i++) L[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / SR);
  d.handle({ t: 'batch', seq: 1, cmds: [{ t: 'load', L, R: null, sr: SR, pos: 0 }, { t: 'rate', v: rate }, { t: 'keylock', on: true }, { t: 'play', on: true }] });
  const out = run(d, 4);
  const on = onsets(out, 0.15);
  const ivs = on.slice(1).map((x, i) => x - on[i]);
  const exp = 0.5 / rate, maxErr = Math.max(...ivs.slice(0, 6).map((x) => Math.abs(x - exp)));
  ok(d.ws, 'WSOLA active at rate ' + rate);
  ok(maxErr < 0.012, 'keylock ' + rate + ': onsets keep tempo (interval ' + exp.toFixed(3) + ', max err ' + (maxErr * 1000).toFixed(1) + ' ms)');
  // pitch check on the sine: jump there
  d.handle({ t: 'seek', pos: 12.2 });
  const s2 = run(d, 1);
  const f = zcFreq(s2, SR * 0.2, SR * 0.5);
  ok(Math.abs(f - 440) < 8, 'keylock ' + rate + ': pitch preserved (' + f.toFixed(1) + ' Hz ≈ 440)');
  let nan = false; for (const x of s2) if (!isFinite(x)) nan = true; ok(!nan, 'no NaN');
  // without keylock pitch scales
  d.handle({ t: 'keylock', on: false }); d.handle({ t: 'seek', pos: 12.2 });
  const s3 = run(d, 1); const f3 = zcFreq(s3, SR * 0.2, SR * 0.5);
  ok(Math.abs(f3 - 440 * rate) < 8, 'no keylock: pitch follows rate (' + f3.toFixed(1) + ' Hz ≈ ' + (440 * rate).toFixed(0) + ')');
}
// 3. loop wrap sample accurate
{
  const d = new DeckDSP(SR); const L = clicks(120, 10);
  d.handle({ t: 'batch', seq: 1, cmds: [{ t: 'load', L, R: null, sr: SR, pos: 1.0 }, { t: 'loop', on: true, a: 1.0, b: 2.0 }, { t: 'play', on: true }] });
  const played = run(d, 3.3).length / SR, expP = 1 + ((played) % 1);
  ok(Math.abs(d.pos / SR - expP) < 0.0005, 'loop 1..2 s wraps: after 3.3 s at ' + (d.pos / SR).toFixed(4));
}
// 4. scratch backwards via jog
{
  const d = new DeckDSP(SR); const L = clicks(120, 10);
  d.handle({ t: 'batch', seq: 1, cmds: [{ t: 'load', L, R: null, sr: SR, pos: 5 }, { t: 'play', on: true }, { t: 'touch', on: true }] });
  run(d, 0.1, null);
  const p0 = d.pos / SR;
  run(d, 0.5, (b, x) => { if (b % 6 === 0) x.handle({ t: 'scratch', d: -0.01 }); });   // 16 ms events
  const moved = d.pos / SR - p0, expect = -0.01 * 1.8 * Math.ceil(0.5 * SR / 128 / 6);
  ok(moved < -0.1 && Math.abs(moved - expect) < 0.05, 'scratch backwards moved ' + moved.toFixed(3) + ' s (expected ≈ ' + expect.toFixed(3) + ')');
  run(d, 0.06); const pHeld = d.pos; run(d, 0.3); ok(Math.abs(d.pos - pHeld) / SR < 0.0005 && Math.abs(d.rate) < 0.001, 'record held when jog stops (moved ' + ((d.pos - pHeld) / SR * 1000).toFixed(2) + ' ms)');
  d.handle({ t: 'touch', on: false }); run(d, 1);
  ok(Math.abs(d.rate - 1) < 0.01, 'release ramps back to play speed (' + d.rate.toFixed(3) + ')');
}
// 5. slip: loop with ghost returns to ghost
{
  const d = new DeckDSP(SR); const L = clicks(120, 10);
  d.handle({ t: 'batch', seq: 1, cmds: [{ t: 'load', L, R: null, sr: SR, pos: 1 }, { t: 'play', on: true }, { t: 'slip', on: true }, { t: 'loop', on: true, a: 1, b: 1.25 }] });
  run(d, 2);
  d.handle({ t: 'batch', seq: 2, cmds: [{ t: 'loop', on: false }, { t: 'slip', on: false }] });
  ok(Math.abs(d.pos / SR - 3) < 0.003, 'slip returns to ghost at 3.0 s (' + (d.pos / SR).toFixed(4) + ')');
}
// 6. reverse
{
  const d = new DeckDSP(SR); const L = clicks(120, 10);
  d.handle({ t: 'batch', seq: 1, cmds: [{ t: 'load', L, R: null, sr: SR, pos: 5 }, { t: 'reverse', on: true }, { t: 'play', on: true }] });
  run(d, 1);
  ok(Math.abs(d.pos / SR - 4) < 0.01, 'reverse plays backwards (' + (d.pos / SR).toFixed(3) + ')');
}
// 7. seekPhase keeps beat offset
{
  const d = new DeckDSP(SR); const L = clicks(120, 10);
  d.handle({ t: 'batch', seq: 1, cmds: [{ t: 'load', L, R: null, sr: SR, pos: 3.1 }, { t: 'seekPhase', target: 6, grid: 0, beat: 0.5 }] });
  ok(Math.abs(d.pos / SR - 6.1) < 1e-6, 'seekPhase lands on cue + beat offset (6.1)');
  d.handle({ t: 'seekPhase', target: 8.2, grid: 0, beat: 0.5 });
  ok(Math.abs(d.pos / SR - 8.1) < 1e-6, 'seekPhase to an off-grid cue keeps the beat phase (8.1)');
}
// 8. end of track reports ended
{
  const d = new DeckDSP(SR); const L = clicks(120, 1); const msgs = []; d.report = (m) => msgs.push(m);
  d.handle({ t: 'batch', seq: 1, cmds: [{ t: 'load', L, R: null, sr: SR, pos: 0.9 }, { t: 'play', on: true }] });
  run(d, 0.3);
  ok(msgs.some((m) => m.t === 'ended') && !d.playing, 'ended reported at track end');
}
// 9. perf: keylock processing cost
{
  const d = new DeckDSP(SR); const L = clicks(128, 60); const R = clicks(128, 60);
  d.handle({ t: 'batch', seq: 1, cmds: [{ t: 'load', L, R, sr: SR, pos: 0 }, { t: 'rate', v: 1.06 }, { t: 'keylock', on: true }, { t: 'play', on: true }] });
  const t0 = process.hrtime.bigint(); run(d, 10); const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  ok(ms < 1500, 'keylock stereo: 10 s of audio in ' + ms.toFixed(0) + ' ms (' + (ms / 100).toFixed(1) + '% of one core)');
}
console.log(fails ? fails + ' FAILED' : 'ALL PASS');
process.exit(fails ? 1 : 0);
