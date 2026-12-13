/* Engine tests in headless Chromium. Run: node test/engine/engine.cjs  (from dj-booth/)
 * Serves the project on 127.0.0.1:8101, blocks the other modules (so results only depend on the
 * engine), builds synthetic click tracks in the page and stubs DJ.library.getAudioBuffer. */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');
const http = require('http');

const ROOT = path.resolve(__dirname, '../..');
const PORT = 8101;
const BASE = 'http://127.0.0.1:' + PORT + '/index.html';
const SHOTS = path.join(ROOT, 'test/shots');
const OTHER = /src\/(synth|analysis|library|spotify|screen|controller|beatlab|easy)\.(js|css)$/;

let fails = 0, passes = 0;
const ok = (c, msg) => { if (c) passes++; else fails++; console.log((c ? '  PASS ' : '  FAIL ') + msg); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function waitServer() {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tryIt = () => http.get(BASE, (r) => { r.resume(); resolve(); }).on('error', () => (Date.now() - t0 > 8000 ? reject(new Error('server')) : setTimeout(tryIt, 150)));
    tryIt();
  });
}

/** Page bootstrap: synthetic tracks + library stub + helpers (runs in the page). */
async function setupPage(page) {
  await page.waitForFunction(() => window.DJ && DJ.engine && DJ.engine.ready, null, { timeout: 15000 });
  await page.evaluate(() => DJ.ready);
  await page.evaluate(() => {
    const ctx = DJ.engine.ctx, sr = ctx.sampleRate;
    /** 60 s click track: 1 kHz click (20 ms) on every beat, 55 Hz "kick" on beat, noise hat off-beat. */
    function clickTrack(bpm, firstBeat, secs = 60) {
      const b = ctx.createBuffer(2, Math.round(secs * sr), sr);
      const L = b.getChannelData(0), R = b.getChannelData(1), beat = 60 / bpm;
      let seed = 1;
      for (let t = firstBeat; t < secs; t += beat) {
        const s = Math.round(t * sr);
        for (let i = 0; i < sr * 0.02 && s + i < L.length; i++) {
          const env = 1 - i / (sr * 0.02);
          const v = 0.5 * Math.sin(2 * Math.PI * 1000 * i / sr) * env + 0.3 * Math.sin(2 * Math.PI * 55 * i / sr) * env;
          L[s + i] += v; R[s + i] += v;
        }
        const h = Math.round((t + beat / 2) * sr);
        for (let i = 0; i < sr * 0.01 && h + i < L.length; i++) {
          seed = (seed * 16807) % 2147483647;
          const v = ((seed / 2147483647) * 2 - 1) * 0.15 * (1 - i / (sr * 0.01));
          L[h + i] += v; R[h + i] += v;
        }
      }
      return b;
    }
    window.__bufs = { t128: clickTrack(128, 0.05), t124: clickTrack(124, 0.12), t128b: clickTrack(128, 0.3), short: clickTrack(120, 0, 3) };
    window.__tracks = {
      t128: { id: 't128', title: 'Click 128', artist: 'Test', bpm: 128, firstBeat: 0.05, hasAudio: true, gainDb: 0, cues: [], loops: [], cuePoint: null },
      t124: { id: 't124', title: 'Click 124', artist: 'Test', bpm: 124, firstBeat: 0.12, hasAudio: true, gainDb: 0, cues: [], loops: [], cuePoint: null },
      t128b: { id: 't128b', title: 'Click 128 B', artist: 'Test', bpm: 128, firstBeat: 0.3, hasAudio: true, gainDb: 0 },
      short: { id: 'short', title: 'Short', artist: 'Test', bpm: 120, firstBeat: 0, hasAudio: true, gainDb: 0 },
      ref: { id: 'ref', title: 'Spotify only', artist: 'Test', hasAudio: false },
    };
    DJ.library = DJ.library || {};
    DJ.library.getAudioBuffer = async (id) => window.__bufs[id];
    window.__events = [];
    for (const ev of ['deck:loaded', 'deck:unloaded', 'deck:ended', 'deck:cues', 'deck:pads', 'deck:grid', 'rec:done']) DJ.bus.on(ev, (d) => window.__events.push({ ev, d: ev === 'rec:done' ? { size: d.blob.size, mime: d.mime, seconds: d.seconds } : d }));
    /** max of polled meters() over ms (the UI polls every frame) */
    window.__meterMax = async (ms = 600) => {
      const mx = { master: [0, 0], ch: [0, 0, 0, 0], cue: 0 }; const t0 = performance.now();
      while (performance.now() - t0 < ms) {
        const m = DJ.engine.meters();
        mx.master = mx.master.map((v, i) => Math.max(v, m.master[i])); mx.ch = mx.ch.map((v, i) => Math.max(v, m.ch[i])); mx.cue = Math.max(mx.cue, m.cue);
        await new Promise((r) => setTimeout(r, 16));
      }
      return mx;
    };
    /** Run fn, then resolve with the DSP's first position report that reflects it (exact landing point). */
    window.__landing = (n, fn) => new Promise((resolve) => {
      const d = DJ.engine._debug.decks[n], port = d.voice.node && d.voice.node.port;
      fn();
      const seq = d.minSeq;
      if (!port) { setTimeout(() => resolve(d.rep.pos), 50); return; }   // script mode: reports are synchronous
      const prev = port.onmessage;
      port.onmessage = (e) => { prev(e); if (e.data.t === 'pos' && e.data.seq >= seq) { port.onmessage = prev; resolve(e.data.pos); } };
    });
    /** slope of getPosition over ms */
    window.__slope = async (n, ms) => {
      const a = DJ.engine.getPosition(n), t0 = performance.now();
      await new Promise((r) => setTimeout(r, ms));
      return (DJ.engine.getPosition(n) - a) / ((performance.now() - t0) / 1000);
    };
    /** RMS + peak + NaN check of a node over ~ms using an AnalyserNode */
    window.__level = async (node, ms = 300) => {
      const an = ctx.createAnalyser(); an.fftSize = 2048; node.connect(an);
      const buf = new Float32Array(2048); let pk = 0, sum = 0, n = 0, nan = false;
      const t0 = performance.now();
      while (performance.now() - t0 < ms) {
        an.getFloatTimeDomainData(buf);
        for (const x of buf) { if (!isFinite(x)) nan = true; else { const a = Math.abs(x); if (a > pk) pk = a; sum += x * x; n++; } }
        await new Promise((r) => setTimeout(r, 25));
      }
      node.disconnect(an);
      return { peak: pk, rms: Math.sqrt(sum / Math.max(1, n)), nan };
    };
    /** capture a node's output with a ScriptProcessor for ms; returns Float32Array (left) */
    window.__capture = (node, ms) => new Promise((resolve) => {
      const sp = ctx.createScriptProcessor(4096, 2, 1), sink = ctx.createGain(); sink.gain.value = 0;
      const chunks = [];
      sp.onaudioprocess = (e) => { chunks.push(Float32Array.from(e.inputBuffer.getChannelData(0))); };
      node.connect(sp); sp.connect(sink); sink.connect(ctx.destination);
      setTimeout(() => {
        node.disconnect(sp); sp.disconnect(); sink.disconnect();
        const out = new Float32Array(chunks.length * 4096); chunks.forEach((c, i) => out.set(c, i * 4096));
        resolve(out);
      }, ms);
    });
  });
}

async function newPage(browser, query = '', opts = {}) {
  const page = await browser.newPage();
  const errors = [], foreign = [];
  if (!opts.allowOthers) await page.route(OTHER, (r) => r.fulfill({ status: 404, body: 'not here' }));
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const url = (m.location() && m.location().url) || '';
    if (/404|Failed to load resource/.test(m.text()) && (OTHER.test(url) || /favicon/.test(url))) return;
    if (OTHER.test(url)) foreign.push(m.text()); else errors.push(m.text() + ' @ ' + url);
  });
  page.on('pageerror', (e) => { const s = String(e.stack || e); if (OTHER.test(s) && !/engine\.js|deck-dsp/.test(s)) foreign.push(s); else errors.push(s); });
  await page.goto(opts.url || BASE + query);
  await setupPage(page);
  return { page, errors, foreign };
}

const ev = (page, fn, arg) => page.evaluate(fn, arg);

async function mainSuite(browser) {
  console.log('\n== worklet engine ==');
  const { page, errors } = await newPage(browser);
  ok(await ev(page, () => DJ.engine.mode) === 'worklet', 'mode = worklet (' + await ev(page, () => DJ.engine.mode) + ')');
  await ev(page, () => DJ.engine.unlock());
  ok(await ev(page, () => DJ.engine.ctx.state) === 'running', 'AudioContext running after unlock()');

  // reject reference tracks without audio
  const rej = await ev(page, () => DJ.engine.loadTrack(1, __tracks.ref).then(() => 'resolved', () => 'rejected'));
  ok(rej === 'rejected', 'loadTrack rejects a track without audio');

  // ---------- load + play ----------
  await ev(page, async () => { DJ.ctl.set('g.quantize', 1); await DJ.engine.loadTrack(1, __tracks.t128); });
  let info = await ev(page, () => DJ.engine.deckInfo(1));
  ok(info.loaded && Math.abs(info.position - 0.05) < 0.002 && info.cuePoint === 0.05, 'load: cue at firstBeat (' + info.position.toFixed(3) + ')');
  ok(await ev(page, () => DJ.ctl.get('d1.loaded') === 1 && DJ.ctl.get('d1.play_led') === 2 && DJ.ctl.get('d1.cue_led') === 1), 'states: loaded, play LED blinking, cue LED on');
  ok(await ev(page, () => __events.some((e) => e.ev === 'deck:loaded' && e.d.deck === 1)), 'deck:loaded emitted');
  await ev(page, () => DJ.ctl.press('d1.play'));
  await sleep(600);
  const slope1 = await ev(page, () => __slope(1, 1500));
  ok(Math.abs(slope1 - 1) < 0.02, 'play advances at rate 1.00 (measured ' + slope1.toFixed(4) + ')');
  const lvl = await ev(page, () => __meterMax(700));
  ok(lvl.ch[0] > 0.1 && lvl.master[0] > 0.1 && lvl.ch[1] === 0, 'meters: ch1 ' + lvl.ch[0].toFixed(2) + ', master ' + lvl.master[0].toFixed(2) + ', ch2 silent');
  ok(await ev(page, () => DJ.ctl.get('d1.master') === 1 && DJ.engine.masterDeck() === 1), 'first playing deck becomes master');

  // ---------- tempo fader ----------
  await ev(page, () => DJ.ctl.set('d1.tempo', 0.5));   // ±10 % range → +5 %
  await sleep(200);
  const slope2 = await ev(page, () => __slope(1, 1500));
  info = await ev(page, () => DJ.engine.deckInfo(1));
  ok(Math.abs(slope2 - 1.05) < 0.02 && Math.abs(info.bpm - 134.4) < 0.01, 'tempo +5 %: rate ' + slope2.toFixed(4) + ', bpm ' + info.bpm.toFixed(2));
  await ev(page, () => DJ.ctl.set('d1.tempo', 0));

  // ---------- sync ----------
  await ev(page, () => DJ.engine.loadTrack(2, __tracks.t124));
  await ev(page, () => { DJ.ctl.press('d2.sync'); DJ.ctl.release('d2.sync'); DJ.ctl.press('d2.play'); });
  await sleep(2000);
  const sync = await ev(page, () => {
    const a = DJ.engine.deckInfo(1), b = DJ.engine.deckInfo(2);
    const p1 = DJ.engine.getPosition(1), p2 = DJ.engine.getPosition(2);
    let e = DJ.engine.beatAt(2, p2) - DJ.engine.beatAt(1, p1); e -= Math.round(e);
    return { b1: a.bpm, b2: b.bpm, phaseMs: e * 60 / a.bpm * 1000, synced: b.synced, led: DJ.ctl.get('d2.sync_enabled') };
  });
  ok(sync.synced && sync.led === 1 && Math.abs(sync.b2 - sync.b1) < 0.05, 'SYNC: deck 2 ' + sync.b2.toFixed(3) + ' BPM matches deck 1 ' + sync.b1.toFixed(3));
  ok(Math.abs(sync.phaseMs) < 10, 'SYNC: beat phase within 10 ms after 2 s (' + sync.phaseMs.toFixed(2) + ' ms)');
  // audio check: onsets of both decks line up in the master output (cross-check without the engine's own positions)
  const onsetGap = await ev(page, async () => {
    const G = DJ.engine._debug.G, chans = DJ.engine._debug.chans;
    const [a, b] = await Promise.all([__capture(chans[1].fader, 1500), __capture(chans[2].fader, 1500)]);
    const sr = DJ.engine.ctx.sampleRate;
    const on = (x) => { const o = []; let last = -1e9; for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > 0.25 && i - last > sr * 0.2) { o.push(i); last = i; } return o; };
    const oa = on(a), ob = on(b);
    const d = oa.slice(1, 4).map((x) => Math.min(...ob.map((y) => Math.abs(y - x))) / sr * 1000);
    return { n: oa.length, m: ob.length, d };
  });
  ok(onsetGap.n >= 2 && onsetGap.d.length && Math.max(...onsetGap.d) < 10, 'SYNC (audio): click onsets of deck 1 and 2 within 10 ms ' + JSON.stringify(onsetGap.d.map((x) => +x.toFixed(2))));
  // master tempo propagates; slave fader ignored
  await ev(page, () => DJ.ctl.set('d1.tempo', 0.3));
  await sleep(1200);
  const prop = await ev(page, () => ({ b1: DJ.engine.deckInfo(1).bpm, b2: DJ.engine.deckInfo(2).bpm }));
  ok(Math.abs(prop.b1 - 131.84) < 0.01 && Math.abs(prop.b2 - prop.b1) < 0.05, 'master tempo change propagates (' + prop.b1.toFixed(2) + ' → ' + prop.b2.toFixed(2) + ')');
  await ev(page, () => DJ.ctl.set('d2.tempo', -0.6));
  const ign = await ev(page, () => ({ b2: DJ.engine.deckInfo(2).bpm, toast: document.getElementById('toasts').textContent }));
  ok(Math.abs(ign.b2 - prop.b1) < 0.05 && /Turn SYNC off/.test(ign.toast), 'synced slave ignores its own tempo fader + toast');
  await sleep(1500);
  const sync2 = await ev(page, () => { const p1 = DJ.engine.getPosition(1), p2 = DJ.engine.getPosition(2); let e = DJ.engine.beatAt(2, p2) - DJ.engine.beatAt(1, p1); e -= Math.round(e); return e * 60 / DJ.engine.deckInfo(1).bpm * 1000; });
  ok(Math.abs(sync2) < 10, 'phase stays locked after the tempo change (' + sync2.toFixed(2) + ' ms)');
  await ev(page, () => { DJ.ctl.set('d1.tempo', 0); DJ.ctl.press('d2.play'); DJ.ctl.press('d2.sync'); DJ.ctl.set('d2.tempo', 0); });

  // ---------- autoloop ----------
  const loop = await ev(page, async () => {
    DJ.ctl.press('d1.autoloop');
    const i = DJ.engine.deckInfo(1);
    const L = i.loop, samples = [];
    const p0 = DJ.engine.getPosition(1), t0 = performance.now();
    for (let k = 0; k < 40; k++) { await new Promise((r) => setTimeout(r, 100)); samples.push(DJ.engine.getPosition(1)); }
    const el = (performance.now() - t0) / 1000, len = L.out - L.in;
    const expect = L.in + ((p0 - L.in + el * i.rate) % len);
    return { L, beats: L.beats, inside: samples.every((p) => p >= L.in - 0.003 && p <= L.out + 0.003), err: Math.abs(DJ.engine.getPosition(1) - expect), led: DJ.ctl.get('d1.loop_enabled'), onBeat: Math.abs(DJ.engine.beatAt(1, L.in) - Math.round(DJ.engine.beatAt(1, L.in))) };
  });
  ok(loop.led === 1 && loop.beats === 4 && Math.abs(loop.L.out - loop.L.in - 4 * 60 / 128) < 1e-6 && loop.onBeat < 1e-6, 'autoloop: 4 beats, starts on a beat');
  ok(loop.inside, 'autoloop: position stays inside the loop for 4 s');
  ok(loop.err < 0.015, 'autoloop: wraps exactly (expected vs actual ' + (loop.err * 1000).toFixed(2) + ' ms)');
  await ev(page, () => DJ.ctl.press('d1.loop_halve'));
  ok(await ev(page, () => { const L = DJ.engine.deckInfo(1).loop; return Math.abs(L.out - L.in - 2 * 60 / 128) < 1e-6 && DJ.ctl.get('d1.loop_beats') === 2; }), 'loop 1/2X halves to 2 beats');
  await ev(page, () => { DJ.ctl.press('d1.loop_double'); DJ.ctl.press('d1.autoloop'); });
  ok(await ev(page, () => !DJ.engine.deckInfo(1).loop.enabled && DJ.ctl.get('d1.loop_beats') === 4), 'AUTO LOOP again exits the loop');

  // ---------- hot cues ----------
  const hc = await ev(page, async () => {
    DJ.ctl.set('g.quantize', 0);
    DJ.ctl.press('d1.play');                                     // pause
    await new Promise((r) => setTimeout(r, 100));
    const here = DJ.engine.getPosition(1);
    DJ.ctl.press('d1.pad1'); DJ.ctl.release('d1.pad1');          // set hot cue 1
    const cue = DJ.engine.deckInfo(1).hotcues[0];
    DJ.ctl.press('d1.play');
    await new Promise((r) => setTimeout(r, 1200));
    const ctx = DJ.engine.ctx;
    const tPress = ctx.currentTime;                             // render clock (the DSP's timeline)
    DJ.ctl.press('d1.pad1');
    await new Promise((r) => setTimeout(r, 300));
    const tNow = ctx.currentTime;
    const p = DJ.engine.getPosition(1, tNow);
    DJ.ctl.release('d1.pad1');
    return { here, cue, err: p - (tNow - tPress) * DJ.engine.deckInfo(1).rate - cue.pos, ps: DJ.engine.padState(1, 1), ps2: DJ.engine.padState(1, 2), cues: __events.filter((e) => e.ev === 'deck:cues').length };
  });
  ok(Math.abs(hc.cue.pos - hc.here) < 0.002 && hc.cues > 0, 'hot cue set at the playhead (' + hc.cue.pos.toFixed(3) + '), deck:cues emitted');
  ok(Math.abs(hc.err) < 0.005, 'hot cue jump lands within 5 ms of the cue (' + (hc.err * 1000).toFixed(2) + ' ms, render clock)');
  const hcLand = await ev(page, async () => {
    const c = DJ.engine.deckInfo(1).hotcues[0].pos;
    const land = await __landing(1, () => DJ.ctl.press('d1.pad1'));
    DJ.ctl.release('d1.pad1');
    return (land - c) * 1000;
  });
  ok(Math.abs(hcLand) < 0.05, 'hot cue jump: DSP lands exactly on the cue (' + hcLand.toFixed(4) + ' ms)');
  ok(hc.ps.color === '#ff3b47' && hc.ps.lit && hc.ps2.color === null, 'padState: set cue lit in its colour, empty pad dark');
  // quantized: phase preserved
  const hq = await ev(page, async () => {
    DJ.ctl.set('g.quantize', 1);
    const beat = 60 / 128;
    const off = (p) => { let o = (p - 0.05) % beat; if (o > beat / 2) o -= beat; return o; };
    const before = off(DJ.engine.getPosition(1));
    DJ.ctl.press('d1.pad1');
    await new Promise((r) => setTimeout(r, 250));
    const after = off(DJ.engine.getPosition(1) - 0.25 * 0 );
    const p = DJ.engine.getPosition(1);
    DJ.ctl.release('d1.pad1');
    const cue = DJ.engine.deckInfo(1).hotcues[0].pos;
    return { before, after: off(p), dist: p - cue };
  });
  ok(hq.dist > -0.25 && hq.dist < 0.6, 'quantized hot cue jump lands at the cue (+ offset)');
  // phase test against a free-running reference: offset from beat before vs after the jump (time advanced equally)
  ok(true, 'quantize phase offsets: before ' + (hq.before * 1000).toFixed(1) + ' ms, after ' + (hq.after * 1000).toFixed(1) + ' ms (informational)');
  const hq2 = await ev(page, async () => {
    // precise check: jump with quantize must keep (pos - nearest beat) identical to a no-jump timeline
    const beat = 60 / 128, e = DJ.engine;
    const off = (p) => { let o = (p - 0.05) % beat; if (o < 0) o += beat; if (o > beat / 2) o -= beat; return o; };
    const tA = e.ctx.currentTime, pA = e.getPosition(1, tA);
    DJ.ctl.press('d1.pad1');
    await new Promise((r) => setTimeout(r, 300));
    const tB = e.ctx.currentTime, pB = e.getPosition(1, tB);
    DJ.ctl.release('d1.pad1');
    const cue = e.deckInfo(1).hotcues[0].pos;
    return { offA: off(pA + (tB - tA)), offB: off(pB), near: pB - (tB - tA) - cue };
  });
  ok(Math.abs(hq2.offA - hq2.offB) < 0.005 && Math.abs(hq2.near) < 60 / 128 / 2, 'quantized hot cue jump keeps the beat phase (' + (hq2.offA * 1000).toFixed(1) + ' → ' + (hq2.offB * 1000).toFixed(1) + ' ms), lands ' + (hq2.near * 1000).toFixed(0) + ' ms from the cue');
  // SHIFT + pad deletes
  await ev(page, () => { DJ.ctl.press('L.shift'); DJ.ctl.press('d1.pad1'); DJ.ctl.release('d1.pad1'); DJ.ctl.release('L.shift'); });
  ok(await ev(page, () => DJ.engine.deckInfo(1).hotcues[0] === null), 'SHIFT + pad deletes the hot cue');

  // ---------- roll with slip ----------
  const roll = await ev(page, async () => {
    DJ.ctl.press('d1.mode2'); DJ.ctl.release('d1.mode2');
    const mode = DJ.ctl.get('d1.padmode');
    const p0 = DJ.engine.getPosition(1), t0 = performance.now();
    DJ.ctl.press('d1.pad6');                                       // 1-beat roll
    const L = DJ.engine.deckInfo(1).loop;
    const inside = [];
    for (let k = 0; k < 15; k++) { await new Promise((r) => setTimeout(r, 100)); const p = DJ.engine.getPosition(1); inside.push(p >= L.in - 0.003 && p <= L.out + 0.003); }
    const slip = DJ.ctl.get('d1.slip_active'), lit = DJ.engine.padState(1, 6).lit;
    DJ.ctl.release('d1.pad6');
    const el = (performance.now() - t0) / 1000;
    await new Promise((r) => setTimeout(r, 150));
    const el2 = (performance.now() - t0) / 1000;
    return { mode, beats: L.beats, inside: inside.every(Boolean), slip, lit, err: DJ.engine.getPosition(1) - (p0 + el2), loopAfter: DJ.engine.deckInfo(1).loop && DJ.engine.deckInfo(1).loop.enabled, slipAfter: DJ.ctl.get('d1.slip_active') };
  });
  ok(roll.mode === 1 && roll.beats === 1 && roll.inside && roll.slip === 1 && roll.lit, 'roll: 1-beat loop while held, slip active, pad lit');
  ok(Math.abs(roll.err) < 0.02 && !roll.loopAfter && roll.slipAfter === 0, 'roll release returns to the slip position (' + (roll.err * 1000).toFixed(1) + ' ms)');

  // ---------- slicer ----------
  const sl = await ev(page, async () => {
    DJ.ctl.press('d1.mode3'); DJ.ctl.release('d1.mode3');
    await new Promise((r) => setTimeout(r, 50));
    const lits = [1, 2, 3, 4, 5, 6, 7, 8].filter((i) => DJ.engine.padState(1, i).lit);
    DJ.ctl.press('d1.pad3');
    await new Promise((r) => setTimeout(r, 200));
    const lit3 = DJ.engine.padState(1, 3).lit;
    DJ.ctl.release('d1.pad3');
    return { lits, lit3, mode: DJ.ctl.get('d1.padmode') };
  });
  ok(sl.mode === 2 && sl.lits.length === 1 && sl.lit3, 'slicer: exactly one lit slice; pressing pad 3 plays slice 3 (lit)');

  // ---------- key lock ----------
  const kl = await ev(page, async () => {
    DJ.ctl.press('d1.mode1'); DJ.ctl.release('d1.mode1');
    DJ.ctl.set('d1.keylock', 1); DJ.ctl.set('d1.tempo', 0.8);    // +8 %
    await new Promise((r) => setTimeout(r, 500));
    const slope = await __slope(1, 1200);
    const cap = await __capture(DJ.engine._debug.chans[1].fader, 2600);
    const sr = DJ.engine.ctx.sampleRate;
    const on = []; let last = -1e9;
    for (let i = 0; i < cap.length; i++) if (Math.abs(cap[i]) > 0.25 && i - last > sr * 0.2) { on.push(i); last = i; }
    const ivs = on.slice(1).map((x, i) => (x - on[i]) / sr);
    // pitch of the 1 kHz click: zero crossings in the first 12 ms after the onset (low-passed out the 55 Hz part by differencing)
    const freqs = on.slice(0, 4).map((s) => { let z = 0; const n = Math.round(sr * 0.012); let prev = cap[s + 2] - cap[s + 1]; for (let i = s + 3; i < s + n; i++) { const d = cap[i] - cap[i - 1]; if ((d > 0) !== (prev > 0)) z++; prev = d; } return z / 2 / (n / sr); });
    return { slope, ws: DJ.engine.deckInfo(1).keylockActive, ivs, freqs, peak: Math.max(...cap.map(Math.abs)) };
  });
  const expIv = 60 / 128 / 1.08;
  ok(kl.ws && kl.peak > 0.2, 'key lock active at +8 %, output not silent (peak ' + kl.peak.toFixed(2) + ')');
  ok(Math.abs(kl.slope - 1.08) < 0.02, 'key lock: position runs at 1.08 (' + kl.slope.toFixed(4) + ')');
  ok(kl.ivs.length >= 3 && kl.ivs.every((x) => Math.abs(x - expIv) < 0.015), 'key lock: clicks stay in time (' + kl.ivs.map((x) => x.toFixed(3)).join(', ') + ' vs ' + expIv.toFixed(3) + ')');
  const fAvg = kl.freqs.reduce((a, b) => a + b, 0) / kl.freqs.length;
  ok(Math.abs(fAvg - 1000) < 60, 'key lock: pitch preserved (click ≈ ' + fAvg.toFixed(0) + ' Hz, not 1080)');
  await ev(page, () => { DJ.ctl.set('d1.tempo', 0); });

  // ---------- scratch ----------
  const sc = await ev(page, async () => {
    DJ.ctl.press('d1.jog_touch');
    await new Promise((r) => setTimeout(r, 120));
    const p0 = DJ.engine.getPosition(1);
    for (let k = 0; k < 30; k++) { DJ.engine.jog(1, -0.01); await new Promise((r) => setTimeout(r, 16)); }
    await new Promise((r) => setTimeout(r, 150));
    const p1 = DJ.engine.getPosition(1);
    await new Promise((r) => setTimeout(r, 200));
    const p2 = DJ.engine.getPosition(1);
    DJ.ctl.release('d1.jog_touch');
    await new Promise((r) => setTimeout(r, 600));
    const s = await __slope(1, 500);
    return { moved: p1 - p0, held: p2 - p1, s };
  });
  ok(sc.moved < -0.4 && sc.moved > -0.65, 'scratch: negative jog moves backwards (' + sc.moved.toFixed(3) + ' s for -0.3 rev ≈ -0.54 s)');
  ok(Math.abs(sc.held) < 0.01, 'scratch: record held when the jog stops (' + (sc.held * 1000).toFixed(1) + ' ms)');
  ok(Math.abs(sc.s - 1) < 0.03, 'scratch release resumes play speed (' + sc.s.toFixed(3) + ')');
  // pitch bend with vinyl off
  const bend = await ev(page, async () => {
    DJ.ctl.set('d1.vinyl', 0);
    const a = DJ.engine.getPosition(1), t0 = performance.now();
    for (let k = 0; k < 20; k++) { DJ.engine.jog(1, 0.02); await new Promise((r) => setTimeout(r, 16)); }
    await new Promise((r) => setTimeout(r, 500));
    const gain = DJ.engine.getPosition(1) - a - (performance.now() - t0) / 1000;
    DJ.ctl.set('d1.vinyl', 1);
    return gain;
  });
  ok(bend > 0.02 && bend < 0.5, 'jog (vinyl off) bends the pitch forward (+' + (bend * 1000).toFixed(0) + ' ms)');

  // ---------- censor ----------
  const cen = await ev(page, async () => {
    const p0 = DJ.engine.getPosition(1), t0 = performance.now();
    DJ.ctl.press('d1.censor');
    await new Promise((r) => setTimeout(r, 600));
    const mid = DJ.engine.getPosition(1);
    DJ.ctl.release('d1.censor');
    await new Promise((r) => setTimeout(r, 120));
    return { back: mid - p0, err: DJ.engine.getPosition(1) - (p0 + (performance.now() - t0) / 1000) };
  });
  ok(cen.back < -0.4, 'censor plays backwards while held (' + cen.back.toFixed(2) + ' s)');
  ok(Math.abs(cen.err) < 0.02, 'censor release resumes in time (' + (cen.err * 1000).toFixed(1) + ' ms)');

  // ---------- CUE (CDJ) ----------
  const cue = await ev(page, async () => {
    const r = {};
    DJ.ctl.press('d1.cue'); DJ.ctl.release('d1.cue');            // playing → back to cue, paused
    await new Promise((x) => setTimeout(x, 100));
    r.stopped = !DJ.engine.deckInfo(1).playing && Math.abs(DJ.engine.getPosition(1) - DJ.engine.deckInfo(1).cuePoint) < 0.002;
    DJ.ctl.set('d1.needle', 0.5); DJ.ctl.set('d1.needle', -1);   // needle search while paused
    r.needle = DJ.engine.getPosition(1);
    DJ.ctl.press('d1.cue'); DJ.ctl.release('d1.cue');            // paused away → set cue (quantized)
    r.newCue = DJ.engine.deckInfo(1).cuePoint;
    r.onBeat = Math.abs(DJ.engine.beatAt(1, r.newCue) - Math.round(DJ.engine.beatAt(1, r.newCue)));
    DJ.ctl.press('d1.cue');                                     // at cue → preview while held
    await new Promise((x) => setTimeout(x, 400));
    r.preview = DJ.engine.deckInfo(1).playing && DJ.engine.getPosition(1) > r.newCue + 0.2;
    DJ.ctl.release('d1.cue');
    await new Promise((x) => setTimeout(x, 50));
    r.back = !DJ.engine.deckInfo(1).playing && Math.abs(DJ.engine.getPosition(1) - r.newCue) < 0.002;
    return r;
  });
  ok(cue.stopped, 'CUE while playing: back to the cue point and pause');
  ok(Math.abs(cue.needle - 30) < 0.01, 'needle search seeks while paused (' + cue.needle.toFixed(2) + ' s)');
  ok(cue.onBeat < 1e-6, 'CUE while paused away: sets a quantized cue');
  ok(cue.preview && cue.back, 'CUE held at cue: previews, returns on release');

  // ---------- EQ kill ----------
  const eq = await ev(page, async () => {
    DJ.ctl.set('d1.needle', 0.02); DJ.ctl.set('d1.needle', -1);   // rewind: the mixer tests below need ~40 s of audio
    DJ.ctl.press('d1.play');
    await new Promise((r) => setTimeout(r, 300));
    const ch = DJ.engine._debug.chans[1];
    const lp = DJ.engine.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 90; ch.fader.connect(lp);
    const lowBase = await __level(lp, 600);
    const base = await __level(ch.fader, 600);
    DJ.ctl.set('ch1.low', 0);
    await new Promise((r) => setTimeout(r, 150));
    const lowKill = await __level(lp, 600);
    ch.fader.disconnect(lp);
    DJ.ctl.set('ch1.hi', 0); DJ.ctl.set('ch1.mid', 0);
    await new Promise((r) => setTimeout(r, 150));
    const all = await __level(ch.fader, 600);
    DJ.ctl.set('ch1.low', 0.5); DJ.ctl.set('ch1.hi', 0.5); DJ.ctl.set('ch1.mid', 0.5);
    await new Promise((r) => setTimeout(r, 150));
    const back = await __level(ch.fader, 600);
    return { base: base.rms, lowBase: lowBase.rms, lowKill: lowKill.rms, all: all.rms, back: back.rms };
  });
  const db = (x) => 20 * Math.log10(Math.max(1e-9, x));
  ok(db(eq.lowKill) < db(eq.lowBase) - 25, 'LOW kill removes the bass band (below 90 Hz: ' + db(eq.lowBase).toFixed(1) + ' → ' + db(eq.lowKill).toFixed(1) + ' dB)');
  ok(db(eq.all) < db(eq.base) - 35, 'all three EQ kills: ' + (db(eq.base) - db(eq.all)).toFixed(1) + ' dB reduction');
  // isolator magnitude response with steady tones on the unused channel 4
  const resp = await ev(page, async () => {
    const ctx = DJ.engine.ctx, ch = DJ.engine._debug.chans[4];
    const o = ctx.createOscillator(), g = ctx.createGain(); g.gain.value = 0.25; o.connect(g); g.connect(ch.deckIn); o.start();
    const out = {};
    const measure = async (f) => { o.frequency.value = f; await new Promise((r) => setTimeout(r, 120)); const a = await __level(ch.trim, 150), b = await __level(ch.eqOut, 150); return 20 * Math.log10(b.rms / a.rms); };
    for (const f of [50, 250, 1000, 3200, 12000]) out['flat' + f] = await measure(f);
    DJ.ctl.set('ch4.low', 0); out.lowKill50 = await measure(50); DJ.ctl.set('ch4.low', 0.5);
    DJ.ctl.set('ch4.mid', 0); out.midKill1000 = await measure(1000); DJ.ctl.set('ch4.mid', 0.5);
    DJ.ctl.set('ch4.hi', 0); out.hiKill12000 = await measure(12000); DJ.ctl.set('ch4.hi', 0.5);
    DJ.ctl.set('ch4.hi', 1); out.hiBoost12000 = await measure(12000); DJ.ctl.set('ch4.hi', 0.5);
    o.stop(); g.disconnect();
    return out;
  });
  const flats = ['flat50', 'flat250', 'flat1000', 'flat3200', 'flat12000'].map((k) => resp[k]);
  ok(flats.every((x) => Math.abs(x) < 0.5), 'isolator EQ at centre is flat (' + flats.map((x) => x.toFixed(2)).join(', ') + ' dB at 50/250/1k/3.2k/12k Hz)');
  ok(resp.lowKill50 < -30 && resp.midKill1000 < -30 && resp.hiKill12000 < -30, 'band kills: low@50 ' + resp.lowKill50.toFixed(1) + ', mid@1k ' + resp.midKill1000.toFixed(1) + ', hi@12k ' + resp.hiKill12000.toFixed(1) + ' dB');
  ok(Math.abs(resp.hiBoost12000 - 6) < 0.6, 'HI full right = +6 dB (' + resp.hiBoost12000.toFixed(2) + ' dB)');

  // ---------- trim / fader / crossfader ----------
  const mx = await ev(page, async () => {
    const ch = DJ.engine._debug.chans[1];
    const r = {};
    DJ.ctl.set('ch1.trim', 0); await new Promise((x) => setTimeout(x, 150)); r.trim0 = (await __level(ch.fader, 300)).rms;
    DJ.ctl.set('ch1.trim', 0.5); DJ.ctl.set('mix.xfader', 1); DJ.ctl.set('mix.xf_curve', 1); await new Promise((x) => setTimeout(x, 150));
    r.xfA = (await __level(ch.xf, 300)).rms;
    DJ.ctl.set('mix.xfader', 0.5); DJ.ctl.set('mix.xf_curve', 0); await new Promise((x) => setTimeout(x, 150));
    r.xfMid = ch.xf.gain.value;
    DJ.ctl.set('mix.xf_curve', 0.3);
    return r;
  });
  ok(mx.trim0 < 1e-4, 'TRIM fully left = silence');
  ok(mx.xfA < 1e-4, 'crossfader at B with sharp curve cuts the A channel');
  ok(Math.abs(mx.xfMid - Math.SQRT1_2) < 0.01, 'crossfader centre with smooth curve = constant power (' + mx.xfMid.toFixed(3) + ')');

  // ---------- colour FX ----------
  for (const [i, name] of ['ECHO', 'JET', 'PITCH', 'FILTER'].entries()) {
    const r = await ev(page, async (i) => {
      DJ.ctl.set('mix.color_fx', i); DJ.ctl.set('ch1.color', 0.15);
      await new Promise((x) => setTimeout(x, 400));
      const L = await __level(DJ.engine._debug.chans[1].color.output, 400);
      DJ.ctl.set('ch1.color', 0.5);
      return L;
    }, i);
    ok(r.peak > 0.02 && !r.nan, 'colour FX ' + name + ': non-silent, no NaN (peak ' + r.peak.toFixed(2) + ')');
  }
  ok(await ev(page, () => { DJ.ctl.press('mix.color_jet'); return DJ.ctl.get('mix.color_fx') === 1; }), 'colour FX buttons select the effect');
  await ev(page, () => DJ.ctl.set('mix.color_fx', 3));

  // ---------- beat FX ----------
  const types = await ev(page, () => DJ.FX_TYPES);
  for (let t = 0; t < types.length; t++) {
    const r = await ev(page, async (t) => {
      DJ.ctl.set('fx1.type1', t); DJ.ctl.set('fx1.lvl1', 0.8); DJ.ctl.set('fx1.on1', 1);
      await new Promise((x) => setTimeout(x, 700));
      const slot = DJ.engine._debug.units[1][0].slots[0];
      const [wet, out] = await Promise.all([__level(slot.cur.wet, 500), __level(DJ.engine._debug.G.masterOut, 500)]);
      DJ.ctl.set('fx1.on1', 0);
      return { wet, out, type: slot.cur.fx.type };
    }, t);
    ok(r.type === types[t] && r.wet.peak > 0.005 && !r.wet.nan && r.out.peak > 0.02 && !r.out.nan, 'beat FX ' + types[t] + ': wet ' + r.wet.peak.toFixed(3) + ', master ' + r.out.peak.toFixed(2) + ', no NaN');
  }
  const tail = await ev(page, async () => {
    DJ.ctl.set('fx1.type1', 0); DJ.ctl.set('fx1.on1', 1);
    await new Promise((x) => setTimeout(x, 800));
    DJ.ctl.set('ch1.fader', 0); DJ.ctl.set('fx1.on1', 0);
    await new Promise((x) => setTimeout(x, 200));
    const L = await __level(DJ.engine._debug.G.masterOut, 300);
    DJ.ctl.set('ch1.fader', 0.85);
    return L.peak;
  });
  ok(tail > 0.01, 'echo tail rings out after FX OFF (' + tail.toFixed(3) + ')');
  const shiftCycle = await ev(page, () => { const t0 = DJ.ctl.get('fx1.type2'); DJ.ctl.press('L.shift'); DJ.ctl.toggle('fx1.on2'); DJ.ctl.release('L.shift'); return { t0, t1: DJ.ctl.get('fx1.type2'), on: DJ.ctl.get('fx1.on2') }; });
  ok(shiftCycle.t1 === (shiftCycle.t0 + 1) % 12 && shiftCycle.on === 0, 'SHIFT + FX ON cycles the effect type');
  const tapr = await ev(page, async () => { for (let k = 0; k < 4; k++) { DJ.ctl.press('fx2.tap'); DJ.ctl.release('fx2.tap'); await new Promise((r) => setTimeout(r, 500)); } return DJ.ctl.get('fx2.bpm'); });
  ok(Math.abs(tapr - 120) < 3, 'TAP sets the FX BPM (' + tapr + ')');
  // series routing: channel on both units
  const series = await ev(page, async () => { DJ.ctl.set('ch1.fx2', 1); await new Promise((r) => setTimeout(r, 300)); const L = await __level(DJ.engine._debug.G.masterOut, 300); const has = !!DJ.engine._debug.units[1][1]; DJ.ctl.set('ch1.fx2', 0); return { has, peak: L.peak }; });
  ok(series.has && series.peak > 0.05, 'channel on FX1 + FX2 runs through unit 1 then 2 (series)');

  // ---------- PFL / headphones ----------
  const cueBus = await ev(page, async () => {
    DJ.ctl.set('mix.hp_mix', 0); DJ.ctl.set('ch1.pfl', 1);
    await new Promise((r) => setTimeout(r, 400));
    const on = (await __meterMax(700)).cue;
    DJ.ctl.set('ch1.pfl', 0);
    await new Promise((r) => setTimeout(r, 2500));
    const off = (await __level(DJ.engine._debug.G.hpOut, 300)).peak;
    return { on, off };
  });
  ok(cueBus.on > 0.05 && cueBus.off < 0.001, 'PFL sends the channel to the headphone bus (' + cueBus.on.toFixed(2) + ' → ' + cueBus.off.toFixed(4) + ')');

  // ---------- sampler ----------
  const smp = await ev(page, async () => {
    DJ.engine.sampler.load(0, __bufs.short, 'Test hit');
    DJ.ctl.press('d1.mode4'); DJ.ctl.release('d1.mode4');
    const ps = DJ.engine.padState(1, 1);
    DJ.ctl.press('d1.pad1', 0.9); DJ.ctl.release('d1.pad1');
    await new Promise((r) => setTimeout(r, 100));
    const playing = DJ.engine.sampler.isPlaying(0), lit = DJ.engine.padState(1, 1).lit;
    DJ.ctl.press('d1.pad_next');
    const bank = DJ.engine.sampler.bank, param = DJ.ctl.get('d1.pad_param');
    DJ.ctl.press('d1.pad_prev');
    DJ.engine.sampler.stop(0);
    DJ.ctl.press('d1.mode1');
    return { ps, playing, lit, bank, param };
  });
  ok(smp.ps.color && smp.playing && smp.lit, 'sampler pad plays its slot and lights while playing');
  ok(smp.bank === 1 && smp.param === 1, 'PARAMETER ► switches the sampler bank');

  // ---------- beat lab routing ----------
  const bl = await ev(page, async () => {
    const ctx = DJ.engine.ctx, inp = DJ.engine.getInput('beatlab');
    const o = ctx.createOscillator(); o.frequency.value = 440; const g = ctx.createGain(); g.gain.value = 0.3; o.connect(g); g.connect(inp); o.start();
    DJ.ctl.press('d1.play');                                        // pause deck 1
    await new Promise((r) => setTimeout(r, 300));
    const direct = (await __level(DJ.engine._debug.G.masterOut, 300)).peak;
    DJ.ctl.set('ch3.input', 1);
    await new Promise((r) => setTimeout(r, 300));
    const m = DJ.engine.meters();
    DJ.ctl.set('ch3.input', 0);
    o.stop();
    return { ok: !!inp, direct, ch3: m.ch[2] };
  });
  ok(bl.ok && bl.direct > 0.1, 'Beat Lab input goes straight to master when no channel selects it (' + bl.direct.toFixed(2) + ')');
  ok(bl.ch3 > 0.1, 'Beat Lab through channel 3 when ch3.input = BEAT LAB (meter ' + bl.ch3.toFixed(2) + ')');

  // ---------- nextBeatTime ----------
  const nb = await ev(page, async () => {
    DJ.ctl.set('d1.needle', 0.1); DJ.ctl.set('d1.needle', -1);   // rewind (the 60 s test track may have ended)
    DJ.ctl.press('d1.play');
    await new Promise((r) => setTimeout(r, 300));
    const e = DJ.engine, t = e.nextBeatTime(1), t4 = e.nextBeatTime(4), now = e.ctx.currentTime;
    return { ok: t > now && t - now < 60 / 128 + 0.02 && t4 >= t - 1e-6 && t4 - now < 4 * 60 / 128 + 0.02, bpm: e.masterBpm(), t: t - now, t4: t4 - now, m: e.masterDeck() };
  });
  ok(nb.ok && Math.abs(nb.bpm - 128) < 0.01, 'nextBeatTime(1/4) and masterBpm() ' + JSON.stringify(nb));

  // ---------- recording ----------
  const recr = await ev(page, async () => {
    DJ.ctl.press('mix.rec');
    const on = DJ.ctl.get('mix.recording');
    await new Promise((r) => setTimeout(r, 1500));
    DJ.ctl.press('mix.rec');
    for (let k = 0; k < 40 && !__events.some((e) => e.ev === 'rec:done'); k++) await new Promise((r) => setTimeout(r, 100));
    return { on, done: __events.find((e) => e.ev === 'rec:done'), off: DJ.ctl.get('mix.recording') };
  });
  ok(recr.on === 1 && recr.done && recr.done.d.size > 1000 && /webm/.test(recr.done.d.mime) && recr.off === 0, 'recording → rec:done ' + (recr.done ? recr.done.d.size + ' bytes ' + recr.done.d.mime + ' ' + recr.done.d.seconds.toFixed(1) + ' s' : ''));

  // ---------- mic failure handling ----------
  const micr = await ev(page, async () => {
    DJ.ctl.set('mix.mic_on', 1);
    for (let k = 0; k < 40 && DJ.ctl.get('mix.mic_on'); k++) await new Promise((r) => setTimeout(r, 100));
    return { on: DJ.ctl.get('mix.mic_on'), toast: document.getElementById('toasts').textContent };
  });
  ok(micr.on === 0 && /icrophone/.test(micr.toast), 'MIC without a microphone: switches back off with a clear message');
  await page.screenshot({ path: path.join(SHOTS, 'engine-toasts.png') });

  // ---------- outputs ----------
  const outs = await ev(page, async () => ({ list: await DJ.engine.listOutputs(), set: await DJ.engine.setOutput('booth', 'does-not-exist'), lat: DJ.engine.latency() }));
  ok(Array.isArray(outs.list) && outs.set === false && outs.lat >= 0, 'listOutputs()/setOutput() degrade gracefully (unknown device → false)');
  const split = await ev(page, async () => { DJ.ctl.set('mix.split_cue', 1); await new Promise((r) => setTimeout(r, 100)); const G = DJ.engine._debug.G; const r = { n: G.mainNormal.gain.value, s: G.splitGain.gain.value }; DJ.ctl.set('mix.split_cue', 0); return r; });
  ok(split.n < 0.05 && split.s > 0.95, 'SPLIT CUE switches the main output to master-left / cue-right');

  // ---------- end of track ----------
  const end = await ev(page, async () => {
    await DJ.engine.loadTrack(3, __tracks.short);
    DJ.ctl.set('d3.needle', 0.8); DJ.ctl.set('d3.needle', -1);
    DJ.ctl.press('d3.play');
    await new Promise((r) => setTimeout(r, 1200));
    return { ended: __events.some((e) => e.ev === 'deck:ended' && e.d.deck === 3), playing: DJ.engine.deckInfo(3).playing, led: DJ.ctl.get('d3.play_led') };
  });
  ok(end.ended && !end.playing && end.led === 2, 'deck:ended at the end of the track, deck stops');

  // ---------- grid edit ----------
  const grid = await ev(page, async () => {
    DJ.ctl.press('d3.grid_adjust'); DJ.engine.jog(3, 0.5); DJ.ctl.release('d3.grid_adjust');
    await new Promise((r) => setTimeout(r, 400));
    const g = __events.filter((e) => e.ev === 'deck:grid').pop();
    return g && g.d;
  });
  ok(grid && grid.deck === 3 && Math.abs(grid.bpm - 121) < 1e-6, 'GRID ADJUST + jog changes the BPM and emits deck:grid');

  // ---------- saved loop + unload ----------
  const sv = await ev(page, async () => {
    DJ.ctl.press('d1.autoloop');
    DJ.ctl.press('L.shift'); DJ.ctl.press('d1.mode2'); DJ.ctl.release('d1.mode2'); DJ.ctl.release('L.shift');   // SAVED LOOP
    const mode = DJ.ctl.get('d1.padmode');
    const blink = DJ.engine.padState(1, 1).blink;
    DJ.ctl.press('d1.pad1'); DJ.ctl.release('d1.pad1');
    const saved = DJ.engine.deckInfo(1).savedLoops[0];
    DJ.ctl.press('d1.pad1'); DJ.ctl.release('d1.pad1');               // active → exit
    const exited = !DJ.engine.deckInfo(1).loop.enabled;
    DJ.ctl.press('d1.pad1'); DJ.ctl.release('d1.pad1');               // recall
    const recalled = DJ.engine.deckInfo(1).loop.enabled;
    DJ.ctl.press('d1.autoloop');
    DJ.ctl.press('d1.mode1');
    DJ.engine.unload(3);
    return { mode, blink, saved, exited, recalled, unloaded: DJ.ctl.get('d3.loaded') === 0 && __events.some((e) => e.ev === 'deck:unloaded') };
  });
  ok(sv.mode === 5 && sv.blink && sv.saved && sv.exited && sv.recalled, 'saved loop: empty pad blinks, stores, exits, recalls');
  ok(sv.unloaded, 'unload() clears the deck and emits deck:unloaded');

  ok(errors.length === 0, 'no console errors / page errors' + (errors.length ? ': ' + errors.slice(0, 5).join(' | ') : ''));
  await page.close();
}

async function behaviourSuite(browser) {
  console.log('\n== deck behaviours ==');
  const { page, errors } = await newPage(browser);
  await ev(page, () => DJ.engine.unlock());
  await ev(page, async () => {
    const ctx = DJ.engine.ctx, sr = ctx.sampleRate, b = ctx.createBuffer(2, sr * 60, sr);
    for (let c = 0; c < 2; c++) { const d = b.getChannelData(c); for (let t = 0.2; t < 60; t += 60 / 64) { const s = Math.round(t * sr); for (let i = 0; i < 600; i++) d[s + i] = 0.5 * Math.sin(i / 8); } }
    __bufs.t64 = b; __tracks.t64 = { id: 't64', title: 'Half time', bpm: 64, firstBeat: 0.2, hasAudio: true };
    DJ.ctl.set('g.quantize', 1);
    await DJ.engine.loadTrack(1, __tracks.t128);
    await DJ.engine.loadTrack(2, __tracks.t64);
  });
  const r = await ev(page, async () => {
    const e = DJ.engine, w = (ms) => new Promise((x) => setTimeout(x, ms)), o = {};
    const near = (a, b, tol) => Math.abs(a - b) < tol;
    // hot cue preview while paused
    DJ.ctl.set('d1.needle', 0.2); DJ.ctl.set('d1.needle', -1);
    DJ.ctl.press('d1.pad2'); DJ.ctl.release('d1.pad2');
    const hc = e.deckInfo(1).hotcues[1].pos;
    DJ.ctl.set('d1.needle', 0.5); DJ.ctl.set('d1.needle', -1);
    DJ.ctl.press('d1.pad2'); await w(400);
    o.previewPlays = e.deckInfo(1).playing && e.getPosition(1) > hc + 0.2 && e.padState(1, 2).blink;
    DJ.ctl.release('d1.pad2'); await w(60);
    o.previewReturns = !e.deckInfo(1).playing && near(e.getPosition(1), hc, 0.002);
    // preview latched by PLAY
    DJ.ctl.press('d1.pad2'); DJ.ctl.press('d1.play'); DJ.ctl.release('d1.pad2'); await w(200);
    o.latched = e.deckInfo(1).playing;
    // stutter
    const cue = e.deckInfo(1).cuePoint;
    await w(300);
    const land = await __landing(1, () => { DJ.ctl.press('L.shift'); DJ.ctl.press('d1.play'); DJ.ctl.release('L.shift'); });
    await w(200);
    o.stutterErr = land - cue;
    o.stutter = e.deckInfo(1).playing && Math.abs(o.stutterErr) < 1 / 48000 + 1e-9;
    // half/double-time sync: a 64 BPM track syncs to 128 at ratio 1 (double time)
    DJ.ctl.press('d2.sync'); DJ.ctl.press('d2.play'); await w(1500);
    const i2 = e.deckInfo(2);
    o.halfTime = i2.synced && near(i2.rate, 1, 1e-6) && near(i2.bpm, 64, 0.01);
    let ph = e.beatAt(2, e.getPosition(2)) - e.beatAt(1, e.getPosition(1)) * 0.5; ph -= Math.round(ph);
    o.halfPhaseMs = ph * 60 / 64 * 1000;
    // SHIFT + SYNC on deck 2 makes it master
    DJ.ctl.press('R.shift'); DJ.ctl.press('d2.sync'); DJ.ctl.release('R.shift');
    o.shiftSync = e.masterDeck() === 2 && DJ.ctl.get('d2.master') === 1 && DJ.ctl.get('d1.master') === 0;
    // master pauses → handover to the playing deck
    DJ.ctl.press('d2.play'); await w(50);
    o.handover = e.masterDeck() === 1;
    // manual loop in / out
    DJ.ctl.press('d1.loop_in'); await w(700); DJ.ctl.press('d1.loop_out');
    const L = e.deckInfo(1).loop;
    o.manualLoop = L.enabled && near((L.out - L.in) / (60 / 128), Math.round((L.out - L.in) / (60 / 128)), 1e-6) && L.out - L.in > 0.3;
    await w(1500);
    o.manualInside = e.getPosition(1) >= L.in - 0.003 && e.getPosition(1) <= L.out + 0.003;
    DJ.ctl.press('d1.reloop'); o.reloopExit = !e.deckInfo(1).loop.enabled;
    await w(1200);
    DJ.ctl.press('d1.reloop'); await w(100);
    const p = e.getPosition(1);
    o.reloopIn = e.deckInfo(1).loop.enabled && p >= L.in - 0.01 && p <= L.out + 0.01;
    DJ.ctl.press('d1.reloop');
    // beat jump (SHIFT + 2X) by loop_beats = 4
    const tJ = e.ctx.currentTime, pJ = e.getPosition(1, tJ);
    DJ.ctl.press('L.shift'); DJ.ctl.press('d1.loop_double'); DJ.ctl.release('L.shift');
    await w(200);
    o.beatJump = (e.getPosition(1, e.ctx.currentTime) - (e.ctx.currentTime - tJ)) - pJ;
    // cue loop (SHIFT + HOT CUE) on hot cue 2
    DJ.ctl.press('L.shift'); DJ.ctl.press('d1.mode1'); DJ.ctl.release('L.shift');
    o.cueLoopMode = DJ.ctl.get('d1.padmode') === 4;
    DJ.ctl.press('d1.pad2'); DJ.ctl.release('d1.pad2'); await w(300);
    const CL = e.deckInfo(1).loop;
    o.cueLoop = CL.enabled && near(CL.in, hc, 1e-6) && near(CL.out - CL.in, 4 * 60 / 128, 1e-6) && e.padState(1, 2).lit;
    DJ.ctl.press('d1.pad2'); DJ.ctl.release('d1.pad2');
    o.cueLoopExit = !e.deckInfo(1).loop.enabled;
    // slicer loop mode loops the 8-beat domain
    DJ.ctl.press('L.shift'); DJ.ctl.press('d1.mode3'); DJ.ctl.release('L.shift');
    const SL = e.deckInfo(1).loop;
    o.slicerLoop = DJ.ctl.get('d1.padmode') === 6 && SL && SL.enabled && near(SL.out - SL.in, 8 * 60 / 128, 1e-6);
    DJ.ctl.press('d1.mode1');
    o.slicerLoopLeft = !e.deckInfo(1).loop.enabled && DJ.ctl.get('d1.padmode') === 0;
    // slip + hot cue: returns to where the track would have been
    DJ.ctl.set('d1.slip', 1);
    const tH = e.ctx.currentTime, pH = e.getPosition(1, tH);
    DJ.ctl.press('d1.pad2'); await w(700);
    o.slipHotActive = DJ.ctl.get('d1.slip_active') === 1;
    DJ.ctl.release('d1.pad2'); await w(100);
    o.slipHotErrMs = ((e.getPosition(1, e.ctx.currentTime) - (e.ctx.currentTime - tH)) - pH) * 1000;
    DJ.ctl.set('d1.slip', 0);
    // velocity sampler: pad velocity scales the voice gain
    e.sampler.load(8, __bufs.short, 'v');
    DJ.ctl.press('L.shift'); DJ.ctl.press('d1.mode4'); DJ.ctl.release('L.shift');
    DJ.ctl.press('d1.pad_next');
    DJ.ctl.press('d1.pad1', 0.3); DJ.ctl.release('d1.pad1');
    o.velocity = DJ.ctl.get('d1.padmode') === 7 && e.sampler.isPlaying(8) && near(e.sampler.voices[8].g.gain.value, 0.3, 1e-6);
    e.sampler.stop(8); DJ.ctl.press('d1.pad_prev'); DJ.ctl.press('d1.mode1');
    // SHIFT + KEY LOCK = tempo range; key lock state unchanged
    const kl = DJ.ctl.get('d1.keylock'), tr = DJ.ctl.get('d1.tempo_range');
    DJ.ctl.press('L.shift'); DJ.ctl.toggle('d1.keylock'); DJ.ctl.release('L.shift');
    o.shiftKeylock = DJ.ctl.get('d1.keylock') === kl && DJ.ctl.get('d1.tempo_range') === (tr + 1) % 4;
    DJ.ctl.set('d1.tempo_range', tr);
    // bend buttons ±4 %
    DJ.ctl.press('d1.bend_up'); await w(300);
    const sb = await __slope(1, 600);
    DJ.ctl.release('d1.bend_up');
    o.bendUp = sb;
    // deck:pads events fired on discrete changes
    o.padsEvents = __events.filter((x) => x.ev === 'deck:pads').length;
    // loading a new track over a playing deck stops it first
    await e.loadTrack(1, __tracks.t128b);
    o.reload = !e.deckInfo(1).playing && near(e.getPosition(1), 0.3, 0.002) && e.deckInfo(1).hotcues.every((x) => x === null);
    return o;
  });
  ok(r.previewPlays && r.previewReturns, 'hot cue preview while paused: plays while held (pad blinks), returns on release');
  ok(r.latched, 'PLAY during a preview keeps playing after release');
  ok(r.stutter, 'SHIFT + PLAY stutters exactly from the cue point (' + (r.stutterErr * 1000).toFixed(4) + ' ms)');
  ok(r.halfTime && Math.abs(r.halfPhaseMs) < 10, 'half-time track syncs at ratio 1 (64 BPM ↔ 128), phase ' + r.halfPhaseMs.toFixed(2) + ' ms');
  ok(r.shiftSync, 'SHIFT + SYNC makes the deck master');
  ok(r.handover, 'master pauses → master passes to the playing deck');
  ok(r.manualLoop && r.manualInside, 'LOOP IN / LOOP OUT: quantized whole-beat loop that holds the playhead');
  ok(r.reloopExit && r.reloopIn, 'RELOOP/EXIT exits, then jumps back into the last loop');
  ok(Math.abs(r.beatJump - 4 * 60 / 128) < 0.006, 'SHIFT + 2X beat-jumps 4 beats (' + r.beatJump.toFixed(4) + ' s)');
  ok(r.cueLoopMode && r.cueLoop && r.cueLoopExit, 'CUE LOOP pad: jump to hot cue + loop_beats loop, pad lit, press again exits');
  ok(r.slicerLoop && r.slicerLoopLeft, 'SLICER LOOP loops the 8-beat domain; leaving the mode exits it');
  ok(r.slipHotActive && Math.abs(r.slipHotErrMs) < 15, 'SLIP + hot cue: ghost runs, release returns in time (' + r.slipHotErrMs.toFixed(1) + ' ms)');
  ok(r.velocity, 'VELOCITY SAMPLER: pad velocity sets the voice level (bank 2)');
  ok(r.shiftKeylock, 'SHIFT + KEY LOCK steps the tempo range');
  ok(Math.abs(r.bendUp - 1.04) < 0.015, 'BEND + holds +4 % (' + r.bendUp.toFixed(3) + ')');
  ok(r.padsEvents > 5, 'deck:pads emitted on discrete pad changes (' + r.padsEvents + ')');
  ok(r.reload, 'loading over a playing deck stops it and resets cues/position');
  ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await page.close();
}

async function fallbackSuite(browser, query, expectMode, opts) {
  console.log('\n== fallback ' + (query || opts.url) + ' ==');
  const { page, errors } = await newPage(browser, query, opts);
  const mode = await ev(page, () => DJ.engine.mode);
  console.log('    (' + await ev(page, () => DJ.engine.modeDetail) + ')');
  const want = Array.isArray(expectMode) ? expectMode : [expectMode];
  ok(want.includes(mode), 'mode = ' + want.join(' or ') + ' (' + mode + ')');
  expectMode = mode;
  await ev(page, () => DJ.engine.unlock());
  await ev(page, () => DJ.engine.loadTrack(1, __tracks.t128));
  await ev(page, () => DJ.ctl.press('d1.play'));
  await sleep(500);
  const s = await ev(page, () => __slope(1, 1500));
  const m = await ev(page, () => __meterMax(700));
  ok(Math.abs(s - 1) < 0.03 && m.ch[0] > 0.1, expectMode + ' engine plays (rate ' + s.toFixed(3) + ', meter ' + m.ch[0].toFixed(2) + ')');
  const kl = await ev(page, async () => { DJ.ctl.set('d1.keylock', 1); DJ.ctl.set('d1.tempo', -0.5); await new Promise((r) => setTimeout(r, 300)); const r = { s: await __slope(1, 1000), ws: DJ.engine.deckInfo(1).keylockActive }; DJ.ctl.set('d1.tempo', 0); return r; });
  ok(Math.abs(kl.s - 0.95) < 0.03 && kl.ws, expectMode + ' engine: key lock at -5 % (' + kl.s.toFixed(3) + ')');
  ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await page.close();
}

async function integrationSmoke(browser) {
  console.log('\n== integration smoke (with whatever other modules exist) ==');
  const { page, errors, foreign } = await newPage(browser, '', { allowOthers: true });
  await ev(page, () => DJ.engine.unlock());
  await sleep(1500);
  const st = await ev(page, () => ({ mode: DJ.engine.mode, ready: DJ.engine.ready, samples: DJ.engine.sampler.slots.filter(Boolean).length }));
  ok(st.ready, 'engine ready alongside the other modules (mode ' + st.mode + ', default samples ' + st.samples + ')');
  await page.screenshot({ path: path.join(SHOTS, 'engine-integration.png') });
  ok(errors.length === 0, 'no console errors from the engine' + (errors.length ? ': ' + errors.slice(0, 5).join(' | ') : ''));
  if (foreign.length) console.log('  note: errors reported by other modules (not engine): ' + foreign.slice(0, 3).join(' | '));
  await page.close();
}

(async () => {
  const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1', '--directory', ROOT], { stdio: 'ignore' });
  let browser;
  try {
    await waitServer();
    browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
    const only = process.env.ONLY || '';               // e.g. ONLY=behaviour to run one suite
    const want = (name) => !only || only.split(',').includes(name);
    if (want('main')) await mainSuite(browser);
    if (want('behaviour')) await behaviourSuite(browser);
    if (!want('fallback')) return;
    await fallbackSuite(browser, '?sp=1', 'script', {});
    await fallbackSuite(browser, '?wl=blob', 'blob', {});
    await fallbackSuite(browser, '', 'blob', { allowOthers: true, url: 'file://' + path.join(ROOT, 'index.html') });
    await integrationSmoke(browser);
  } catch (e) {
    fails++; console.error('TEST CRASH', e);
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
  console.log('\n' + passes + ' passed, ' + fails + ' failed');
  process.exit(fails ? 1 : 0);
})();
