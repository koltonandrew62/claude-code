// EDM pad audio engine: a bar/beat clock phase-locked to the DJ's tempo master, quantized
// loop/one-shot launching with per-column choke, tempo follow with pitch kept (loops are
// pre-stretched with js/studio/stretch.js in the background and played at their own speed
// until the stretch is ready), the pad bus FX (bipolar filter, reverb, Build, Drop) and an
// exact N-bar recorder that writes a WAV.
//
// Graph: source → cell gain → column gain → busIn → LP → HP → [dry + reverb send + echo send]
//        → drop gate → master → engine.inputs.pads ?? engine.inputs.sampler
//        build noise ───────────────────────────────────────────────┘

import { stretchLoopAsync } from '../studio/stretch.js';
import { COLS } from './packs.js';

const LOOK = 0.03;               // launch no sooner than this (s) after "now"
const RETEMPO_PCT = 0.15;        // tempo changes below this only nudge playbackRate
const STRETCH_MIN_PCT = 0.4;     // tempo differences below this play unstretched (inaudible pitch)
const mod = (a, n) => ((a % n) + n) % n;
const dbToGain = db => Math.pow(10, db / 20);

export function createPadEngine(engine) {
  const ctx = engine.ctx;
  const out = engine.inputs.pads ?? engine.inputs.sampler;

  // ---------------------------------------------------------------- graph
  const busIn = ctx.createGain();
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 20000; lp.Q.value = 0.9;
  const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 10; hp.Q.value = 0.9;
  const buildHp = ctx.createBiquadFilter(); buildHp.type = 'highpass'; buildHp.frequency.value = 10; buildHp.Q.value = 1.4;
  const dry = ctx.createGain();
  const revSend = ctx.createGain(); revSend.gain.value = 0;
  const conv = ctx.createConvolver(); conv.buffer = makeIR(ctx, 2.6);
  const revRet = ctx.createGain(); revRet.gain.value = 0.9;
  const echoSend = ctx.createGain(); echoSend.gain.value = 0;
  const delay = ctx.createDelay(2); const fb = ctx.createGain(); fb.gain.value = 0.45;
  const echoHp = ctx.createBiquadFilter(); echoHp.type = 'highpass'; echoHp.frequency.value = 400;
  const gate = ctx.createGain();
  const master = ctx.createGain(); master.gain.value = 0.8;
  const tap = ctx.createGain();      // recorder tap (post-master)
  busIn.connect(lp); lp.connect(hp); hp.connect(buildHp);
  buildHp.connect(dry); buildHp.connect(revSend); buildHp.connect(echoSend);
  revSend.connect(conv); conv.connect(revRet);
  echoSend.connect(delay); delay.connect(echoHp); echoHp.connect(fb); fb.connect(delay);
  dry.connect(gate); revRet.connect(gate); echoHp.connect(gate);
  const noiseGain = ctx.createGain(); noiseGain.gain.value = 0;
  const noiseBp = ctx.createBiquadFilter(); noiseBp.type = 'bandpass'; noiseBp.frequency.value = 800; noiseBp.Q.value = 0.8;
  noiseBp.connect(noiseGain); noiseGain.connect(gate);
  gate.connect(master); master.connect(out); master.connect(tap);

  const colGain = [], colVol = [], colMute = [];
  for (let c = 0; c < COLS; c++) { const g = ctx.createGain(); g.gain.value = 0.85; g.connect(busIn); colGain.push(g); colVol.push(0.85); colMute.push(false); }

  // ---------------------------------------------------------------- state
  let pack = null, buffers = new Map();       // cell index → AudioBuffer (as decoded)
  const stretched = new Map();                 // `${index}@${bpm}` → AudioBuffer (stretched, exact loop)
  const playing = new Map();                   // cell index → voice (loops)
  const shots = new Map();                     // cell index → voice (one-shots)
  const queued = new Map();                    // cell index → {at, stop:bool}
  let quantize = 'bar';                        // 'bar' | 'beat' | 'off'
  let follow = true, manualBpm = 128, bpm = 128;
  let anchor = null;                           // ctx time of a downbeat (bar 0)
  let lockedDeck = null, lastRetempo = 0;
  const listeners = new Set();
  const emit = () => listeners.forEach(fn => { try { fn(); } catch (e) { console.error(e); } });

  const beatDur = () => 60 / bpm, barDur = () => 240 / bpm;
  const ensureAnchor = () => { if (anchor === null) anchor = ctx.currentTime + LOOK + 0.02; return anchor; };
  /** Next grid time ≥ now+LOOK for unit 'bar'|'beat'|'off'. */
  function nextGrid(unit = quantize, from = ctx.currentTime + LOOK) {
    ensureAnchor();
    if (unit === 'off' || !anyRunning()) {
      if (!anyRunning() && !lockedDeck) { anchor = from; return from; }   // idle clock: start now, bar 1 here
      if (unit === 'off') return from;
    }
    const u = unit === 'beat' ? beatDur() : barDur();
    const k = Math.ceil((from - anchor) / u - 1e-6);
    return anchor + k * u;
  }
  const anyRunning = () => playing.size > 0 || [...queued.values()].some(q => !q.stop);

  // ---------------------------------------------------------------- loops
  const loopBars = cell => {
    if (cell.bars > 0) return cell.bars;
    const b = buffers.get(cell.index); if (!b) return 1;
    const raw = b.duration / (240 / pack.bpm);
    return [1, 2, 4, 8, 16].reduce((a, x) => (Math.abs(x - raw) < Math.abs(a - raw) ? x : a), 1);
  };
  let semis = 0;                               // key transpose −6..+6
  const pitch = () => Math.pow(2, semis / 12);
  const needsStretch = () => pack && (semis !== 0 || Math.abs(bpm / pack.bpm - 1) * 100 >= STRETCH_MIN_PCT);
  const tag = b => `${b.toFixed(2)}/${semis}`;
  const skey = idx => `${idx}@${tag(bpm)}`;

  /** Source settings for a loop at the current tempo: {buffer, rate, loopEnd}. */
  function loopSource(cell) {
    const orig = buffers.get(cell.index);
    const bars = loopBars(cell), packLen = bars * 240 / pack.bpm;
    if (needsStretch()) {
      const st = stretched.get(skey(cell.index));
      if (st) return { buffer: st, rate: pitch(), loopEnd: st.duration, stretched: true };
    }
    return { buffer: orig, rate: bpm / pack.bpm, loopEnd: Math.min(packLen, orig.duration), stretched: false };
  }

  function startLoop(cell, at) {
    const src = loopSource(cell); if (!src.buffer) return;
    const bars = loopBars(cell);
    const pos = mod((at - anchor) / barDur(), bars) / bars;          // phase inside the loop
    const n = ctx.createBufferSource();
    n.buffer = src.buffer; n.loop = true; n.loopStart = 0; n.loopEnd = src.loopEnd;
    n.playbackRate.value = src.rate;
    const g = ctx.createGain(); g.gain.value = dbToGain(cell.gainDb);
    n.connect(g); g.connect(colGain[cell.col]);
    n.start(at, pos * src.loopEnd);
    const v = { cell, node: n, gain: g, at, bars, stretched: src.stretched, key: src.stretched ? skey(cell.index) : null, bpm, anchor };
    n.onended = () => { try { g.disconnect(); } catch { /* gone */ } if (playing.get(cell.index) === v) { playing.delete(cell.index); emit(); } };
    return v;
  }
  function stopVoice(v, at) {
    if (!v) return;
    const t = Math.max(at, ctx.currentTime);
    try { v.gain.gain.setValueAtTime(v.gain.gain.value, t); v.gain.gain.linearRampToValueAtTime(0, t + 0.004); v.node.stop(t + 0.006); } catch { /* stopped */ }
  }

  // ---------------------------------------------------------------- launching
  const timers = new Set();
  const later = (at, fn) => { const id = setTimeout(() => { timers.delete(id); fn(); }, Math.max(0, (at - ctx.currentTime) * 1000)); timers.add(id); };

  /** Pad pressed. Returns the scheduled ctx time (for tests). */
  function trigger(index) {
    if (!pack) return null;
    const cell = pack.cells[index];
    if (!cell || !buffers.get(index)) return null;
    if (ctx.state !== 'running') ctx.resume?.();
    if (cell.type === 'oneshot') {
      const at = quantize === 'off' ? ctx.currentTime + 0.005 : nextGrid(quantize === 'bar' ? 'beat' : quantize);
      stopVoice(shots.get(index), at);
      const n = ctx.createBufferSource(); n.buffer = buffers.get(index); n.playbackRate.value = pitch();
      const g = ctx.createGain(); g.gain.value = dbToGain(cell.gainDb);
      n.connect(g); g.connect(colGain[cell.col]); n.start(at);
      const v = { cell, node: n, gain: g, at };
      shots.set(index, v); queued.set(index, { at, stop: false });
      n.onended = () => { try { g.disconnect(); } catch { /* gone */ } if (shots.get(index) === v) shots.delete(index); emit(); };
      later(at, () => { if (queued.get(index)?.at === at) queued.delete(index); emit(); });
      log({ t: 'shot', index, at });
      emit(); return at;
    }
    const at = nextGrid();
    const q = queued.get(index);
    if (playing.has(index) || (q && !q.stop)) {                      // second press: stop (quantized)
      if (q && !q.stop) { queued.delete(index); const v = playing.get(index); if (v && v.at > ctx.currentTime) { stopVoice(v, ctx.currentTime); playing.delete(index); } emit(); return null; }
      stopVoice(playing.get(index), at); queued.set(index, { at, stop: true });
      later(at, () => { if (queued.get(index)?.stop) queued.delete(index); emit(); });
      log({ t: 'stop', index, at }); emit(); return at;
    }
    if (pack.cols[cell.col].choke) {
      for (const [i, v] of playing) if (i !== index && v.cell.col === cell.col) { stopVoice(v, at); queued.set(i, { at, stop: true }); later(at, () => { if (queued.get(i)?.stop) queued.delete(i); emit(); }); }
      for (const [i, qq] of queued) if (i !== index && !qq.stop && pack.cells[i]?.col === cell.col && pack.cells[i].type === 'loop') { const v = playing.get(i); stopVoice(v, at); playing.delete(i); queued.delete(i); }
    }
    const v = startLoop(cell, at); if (!v) return null;
    playing.set(index, v); queued.set(index, { at, stop: false });
    later(at, () => { if (queued.get(index)?.at === at && !queued.get(index).stop) queued.delete(index); emit(); });
    log({ t: 'loop', index, at });
    emit(); queueStretch();
    return at;
  }

  function stopAll(now = false) {
    const at = now || quantize === 'off' || !playing.size ? ctx.currentTime : nextGrid('beat');
    for (const v of playing.values()) stopVoice(v, at);
    for (const v of shots.values()) stopVoice(v, at);
    playing.clear(); shots.clear(); queued.clear();
    log({ t: 'stopall', at }); emit();
  }

  /** Re-start every playing loop at `at` with the current tempo/anchor/buffers (seamless swap). */
  function resync(at) {
    for (const [i, v] of [...playing]) {
      if (v.at >= at) continue;
      const nv = startLoop(v.cell, at); if (!nv) continue;
      stopVoice(v, at); playing.set(i, nv);
    }
  }

  // ---------------------------------------------------------------- tempo + phase lock
  function targetTempo() {
    if (follow) {
      const m = engine.masterTempo?.();
      let d = m ? engine.decks?.[m.deck] : null;
      if (!(d && d.state.playing && d.hasGrid)) d = (engine.decks || []).find(x => x.state.loaded && x.state.playing && x.hasGrid) || null;
      if (d) return { bpm: d.state.bpm, deck: d };
    }
    return { bpm: manualBpm, deck: null };
  }
  /** Called every ~25 ms. Follows the master deck's tempo and downbeats. */
  function tick() {
    if (!pack) return;
    const now = ctx.currentTime;
    const t = targetTempo();
    lockedDeck = t.deck;
    const nb = Math.round(t.bpm * 100) / 100;
    let newAnchor = anchor;
    if (t.deck) {
      const ph = t.deck.getPhase();
      if (ph !== null) newAnchor = now - ph * 240 / t.deck.state.bpm;
    }
    const tempoChanged = Math.abs(nb / bpm - 1) * 100 > 0.005;
    let drift = 0;
    if (anchor !== null && newAnchor !== null && newAnchor !== anchor) {
      const bd = 240 / nb; drift = mod(newAnchor - anchor + bd / 2, bd) - bd / 2;
    }
    if (!tempoChanged && Math.abs(drift) < 0.004) return;     // within 4 ms: leave the clock alone
    const big = Math.abs(nb / bpm - 1) * 100 > RETEMPO_PCT || Math.abs(drift) > 0.012;
    if (!playing.size) { bpm = nb; if (newAnchor !== null) anchor = newAnchor; emit(); return; }
    if (!big) {                                                // small: nudge rates, keep the voices
      if (tempoChanged) {
        const r = nb / bpm; bpm = nb;
        for (const v of playing.values()) v.node.playbackRate.setTargetAtTime(v.node.playbackRate.value * r, now, 0.05);
        emit(); queueStretch();
      }
      if (Math.abs(drift) > 0.004 && now - lastRetempo > 2) { anchor = newAnchor; lastRetempo = now; resync(nextGrid('beat')); }
      return;
    }
    if (now - lastRetempo < 0.25) return;                     // a fader is moving: settle first
    lastRetempo = now; bpm = nb; if (newAnchor !== null) anchor = newAnchor;
    resync(nextGrid('beat'));
    emit(); queueStretch();
  }

  // ---------------------------------------------------------------- background stretch
  let stretching = false, stretchGen = 0;
  async function queueStretch() {
    if (stretching || !pack || !needsStretch()) return;
    stretching = true; const gen = ++stretchGen;
    try {
      for (;;) {
        if (!pack || !needsStretch() || gen !== stretchGen) break;
        const want = bpm;
        // playing loops first, then every other loop of the pack
        const cells = [...playing.values()].map(v => v.cell).concat(pack.cells.filter(c => c && c.type === 'loop'));
        const wt = tag(want);
        const cell = cells.find(c => buffers.get(c.index) && !stretched.has(`${c.index}@${wt}`));
        if (!cell) break;
        const buf = buffers.get(cell.index), bars = loopBars(cell), dur = Math.min(bars * 240 / pack.bpm, buf.duration);
        const r = await stretchLoopAsync(buf, 0, dur, want / pack.bpm / pitch(), ctx.sampleRate, 6);
        if (gen !== stretchGen) break;
        if (Math.abs(bpm - want) > 1e-6 || tag(want) !== wt) { stretched.clear(); continue; }     // tempo moved meanwhile
        const ab = ctx.createBuffer(2, r.length, ctx.sampleRate);
        ab.copyToChannel(r.channels[0].subarray(0, r.length), 0); ab.copyToChannel(r.channels[1].subarray(0, r.length), 1);
        for (const k of [...stretched.keys()]) if (!k.endsWith(`@${wt}`)) stretched.delete(k);
        stretched.set(`${cell.index}@${wt}`, ab);
        const v = playing.get(cell.index);
        if (v && v.key !== skey(cell.index)) { const at = nextGrid('beat'); const nv = startLoop(cell, at); if (nv) { stopVoice(v, at); playing.set(cell.index, nv); } }
        emit();
      }
    } catch (e) { console.warn('[edmpad] stretch failed', e); }
    if (gen === stretchGen) stretching = false;
  }

  // ---------------------------------------------------------------- FX
  let filterV = 0, reverbV = 0, buildOn = false;
  function setFilter(v) {
    filterV = Math.max(-1, Math.min(1, Number(v) || 0)); const t = ctx.currentTime;
    const a = Math.abs(filterV);
    lp.frequency.setTargetAtTime(filterV < 0 ? 20000 * Math.pow(150 / 20000, a) : 20000, t, 0.02);
    hp.frequency.setTargetAtTime(filterV > 0 ? 10 * Math.pow(6000 / 10, a) : 10, t, 0.02);
    const q = 0.9 + a * 4; lp.Q.setTargetAtTime(filterV < 0 ? q : 0.9, t, 0.02); hp.Q.setTargetAtTime(filterV > 0 ? q : 0.9, t, 0.02);
  }
  function setReverb(v) { reverbV = Math.max(0, Math.min(1, Number(v) || 0)); if (!buildOn) revSend.gain.setTargetAtTime(reverbV * 0.9, ctx.currentTime, 0.03); }
  let noise = null, buildBars = 4;
  function build(on) {
    const t = ctx.currentTime;
    if (on && !buildOn) {
      buildOn = true;
      const len = buildBars * barDur();
      noise = ctx.createBufferSource(); noise.buffer = noiseBuf(ctx); noise.loop = true; noise.connect(noiseBp); noise.start(t);
      for (const [p, from, to] of [[buildHp.frequency, 10, 1800], [noiseBp.frequency, 400, 9000], [noiseGain.gain, 0.0001, 0.22], [echoSend.gain, 0.0001, 0.5]]) {
        p.cancelScheduledValues(t); p.setValueAtTime(Math.max(from, 0.0001), t); p.exponentialRampToValueAtTime(to, t + len);
      }
      delay.delayTime.setValueAtTime(beatDur() / 2, t);
      revSend.gain.cancelScheduledValues(t); revSend.gain.setValueAtTime(revSend.gain.value, t); revSend.gain.linearRampToValueAtTime(Math.max(reverbV * 0.9, 0.6), t + len);
      log({ t: 'build', on: true, at: t });
    } else if (!on && buildOn) { endBuild(t, 0.15); log({ t: 'build', on: false, at: t }); }
    emit();
  }
  function endBuild(at, tc) {
    buildOn = false;
    for (const p of [buildHp.frequency, noiseBp.frequency, noiseGain.gain, echoSend.gain, revSend.gain]) { p.cancelScheduledValues(at); p.setValueAtTime(p.value, Math.max(ctx.currentTime, at - 0.001)); }
    if (tc === 0) { buildHp.frequency.setValueAtTime(10, at); noiseGain.gain.setValueAtTime(0, at); echoSend.gain.setValueAtTime(0, at); revSend.gain.setValueAtTime(reverbV * 0.9, at); }
    else { buildHp.frequency.setTargetAtTime(10, at, tc); noiseGain.gain.setTargetAtTime(0, at, tc / 2); echoSend.gain.setTargetAtTime(0, at, tc); revSend.gain.setTargetAtTime(reverbV * 0.9, at, tc); }
    const n = noise; noise = null; if (n) try { n.stop(at + (tc ? tc * 6 : 0.01)); } catch { /* */ }
  }
  /** Drop: silence for the last beat before the next downbeat, then everything slams back on it. */
  function drop() {
    let at = nextGrid('bar', ctx.currentTime + beatDur() + LOOK);
    const cut = at - beatDur();
    gate.gain.cancelScheduledValues(ctx.currentTime);
    gate.gain.setValueAtTime(1, cut); gate.gain.linearRampToValueAtTime(0, cut + 0.008);
    gate.gain.setValueAtTime(0, at - 0.002); gate.gain.linearRampToValueAtTime(1, at);
    if (buildOn) later(cut, () => endBuild(ctx.currentTime, 0));
    log({ t: 'drop', at }); emit();
    return at;
  }

  // ---------------------------------------------------------------- volumes
  const applyCol = c => colGain[c].gain.setTargetAtTime(colMute[c] ? 0 : colVol[c], ctx.currentTime, 0.015);

  // ---------------------------------------------------------------- recording (exact N bars, sample-counted)
  let rec = null;
  function record(bars, onDone) {
    if (rec) { rec.cancel(); return null; }
    const sp = ctx.createScriptProcessor(4096, 2, 2), mute = ctx.createGain(); mute.gain.value = 0;
    const start = nextGrid('bar', ctx.currentTime + 0.12);
    const n = Math.round(bars * barDur() * ctx.sampleRate), L = new Float32Array(n), R = new Float32Array(n);
    let pos = null; const recBpm = bpm;
    const done = () => { try { tap.disconnect(sp); sp.disconnect(); mute.disconnect(); } catch { /* */ } rec = null; emit(); };
    sp.onaudioprocess = e => {
      const t0 = e.playbackTime, a = e.inputBuffer.getChannelData(0), b = e.inputBuffer.getChannelData(1), len = a.length;
      if (pos === null) pos = Math.round((t0 - start) * ctx.sampleRate);   // index of a[0] in the take; then sample-counted
      const first = pos; pos += len;
      for (let i = 0; i < len; i++) { const k = first + i; if (k >= 0 && k < n) { L[k] = a[i]; R[k] = b[i]; } }
      if (first + len >= n) { done(); onDone?.({ L, R, sampleRate: ctx.sampleRate, bpm: recBpm, bars, length: n }); }
    };
    tap.connect(sp); sp.connect(mute); mute.connect(ctx.destination);
    rec = { start, end: start + n / ctx.sampleRate, bars, cancel: () => { done(); } };
    log({ t: 'rec', at: start, bars }); emit();
    return start;
  }

  // ---------------------------------------------------------------- event log (tests)
  const events = [];
  function log(e) { events.push(e); if (events.length > 200) events.shift(); }

  const iv = setInterval(() => { try { tick(); } catch (e) { console.error('[edmpad] tick', e); } }, 25);

  return {
    ctx, master, events,
    setPack(p, bufs) {
      stopAll(true); pack = p; buffers = bufs || new Map(); stretched.clear(); stretchGen++;
      manualBpm = p ? p.bpm : 128; if (!lockedDeck) bpm = manualBpm; anchor = null; emit();
    },
    cellLoaded() { queueStretch(); emit(); },
    trigger, stopAll,
    isPlaying: i => playing.has(i) && playing.get(i).at <= ctx.currentTime && !(queued.get(i)?.stop),
    isQueued: i => queued.has(i),
    isShot: i => shots.has(i),
    /** 0..1 progress through a playing loop. */
    progress(i) {
      const v = playing.get(i); if (!v || anchor === null) return 0;
      return mod((ctx.currentTime - anchor) / barDur(), v.bars) / v.bars;
    },
    /** 0..1 position in the 4-beat bar, and beat number, for the clock display. */
    beat() { if (anchor === null) return { bar: 0, beat: 0, phase: 0 }; const b = (ctx.currentTime - anchor) / beatDur(); return { bar: Math.floor(b / 4), beat: mod(Math.floor(b), 4), phase: mod(b, 1) }; },
    get bpm() { return bpm; },
    get anchor() { return anchor; },
    get locked() { return !!lockedDeck; },
    get lockedDeck() { return lockedDeck ? lockedDeck.index : null; },
    get stretchedCount() { return stretched.size; },
    get stretchActive() { return needsStretch(); },
    get quantize() { return quantize; }, set quantize(q) { quantize = ['bar', 'beat', 'off'].includes(q) ? q : 'bar'; emit(); },
    get follow() { return follow; }, set follow(b) { follow = !!b; emit(); },
    get manualBpm() { return manualBpm; },
    setManualBpm(x) { manualBpm = Math.min(200, Math.max(60, Math.round(Number(x) * 100) / 100 || manualBpm)); emit(); },
    setColVolume(c, v) { colVol[c] = Math.max(0, Math.min(1, v)); applyCol(c); },
    setColMute(c, m) { colMute[c] = !!m; applyCol(c); emit(); },
    colMuted: c => colMute[c],
    setMaster(v) { master.gain.setTargetAtTime(Math.max(0, Math.min(1, v)), ctx.currentTime, 0.015); },
    setFilter, setReverb, build, drop,
    get transpose() { return semis; },
    setTranspose(x) { const v = Math.max(-6, Math.min(6, Math.round(Number(x) || 0))); if (v === semis) return; semis = v; stretchGen++; stretching = false; if (playing.size) resync(nextGrid('beat')); queueStretch(); emit(); },
    get building() { return buildOn; },
    set buildBars(b) { buildBars = [4, 8].includes(b) ? b : 4; },
    record, get recording() { return rec; },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    /** Seconds of grid for tests. */
    nextGrid,
    destroy() {
      clearInterval(iv); timers.forEach(clearTimeout); stopAll(true); rec?.cancel();
      try { master.disconnect(); } catch { /* */ }
      listeners.clear();
    },
  };
}

// ---------------------------------------------------------------- helpers

function makeIR(ctx, sec) {
  const n = Math.round(sec * ctx.sampleRate), b = ctx.createBuffer(2, n, ctx.sampleRate);
  let seed = 12345; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296) * 2 - 1;
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c); let lpz = 0;
    for (let i = 0; i < n; i++) {
      const t = i / ctx.sampleRate, env = Math.pow(1 - i / n, 2.2) * Math.exp(-t * 2.2) * Math.min(1, t / 0.012);
      lpz += (rnd() - lpz) * (0.55 - 0.4 * (i / n));     // darker tail
      d[i] = lpz * env * 0.5;
    }
  }
  return b;
}
let _noise = null;
function noiseBuf(ctx) {
  if (_noise && _noise.sampleRate === ctx.sampleRate) return _noise;
  const n = ctx.sampleRate * 2; _noise = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = _noise.getChannelData(0); for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  return _noise;
}

/** 16-bit PCM WAV from {L, R, sampleRate, length}. */
export function encodeWav({ L, R, sampleRate, length }) {
  const n = length, buf = new ArrayBuffer(44 + n * 4), dv = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); dv.setUint32(4, 36 + n * 4, true); w(8, 'WAVE'); w(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 2, true);
  dv.setUint32(24, sampleRate, true); dv.setUint32(28, sampleRate * 4, true); dv.setUint16(32, 4, true); dv.setUint16(34, 16, true);
  w(36, 'data'); dv.setUint32(40, n * 4, true);
  let peak = 0; for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  const g = peak > 0.98 ? 0.98 / peak : 1;
  for (let i = 0, o = 44; i < n; i++, o += 4) {
    dv.setInt16(o, Math.max(-1, Math.min(1, L[i] * g)) * 32767, true);
    dv.setInt16(o + 2, Math.max(-1, Math.min(1, R[i] * g)) * 32767, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}
