/* Beat Lab end-to-end test.
 *   python3 -m http.server 8103 --bind 127.0.0.1 --directory dj-booth   (in the background)
 *   node test/beatlab/beatlab.cjs
 * Checks: preset data, every preset/variation renders (no NaN, not silent, peak ≤ 1), 64-bar arranged demo
 * renders (BPM/key, beat at 0, kick on every drop beat, render time), sequencer timing on the AudioContext,
 * swing, pads (pointer + keyboard + note repeat), REC, sync to a playing deck, send to deck, export, save/load,
 * step editing + undo, pad sample drop, output routing, and screenshots at 1440×900 and 390×844.
 * Missing modules (library) are stubbed from here, never in production code. */
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

const BASE = process.env.BASE || 'http://127.0.0.1:8103/';
const SHOTS = path.join(__dirname, '..', 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
const ok = (name, cond, info) => { results.push({ name, pass: !!cond, info }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (info !== undefined ? '  ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); };

/* a minimal library, only when library.js is absent */
function libraryStub() {
  document.addEventListener('DOMContentLoaded', () => {
    const DJ = window.DJ;
    if (!DJ || DJ.library) return;
    const bufs = new Map(), tracks = [];
    DJ.library = {
      __stub: true, tracks, crates: [], queue: [],
      init: async () => {},
      async addBuffer(buffer, meta) {
        const t = Object.assign({ id: 'trk' + (tracks.length + 1), hasAudio: true, duration: buffer.duration }, meta);
        bufs.set(t.id, buffer); tracks.push(t);
        DJ.bus.emit('library:changed');
        return t;
      },
      getAudioBuffer: async (id) => bufs.get(id),
      getWaveform: async () => null,
      loadToDeck: async (id, n) => DJ.engine.loadTrack(n, tracks.find((t) => t.id === id)),
      selected: () => null, select() {}, suggest: () => [], update: async (id, p) => Object.assign(tracks.find((t) => t.id === id) || {}, p),
    };
  }, { once: true });
}

(async () => {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  await ctx.addInitScript(libraryStub);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const url = (m.location() && m.location().url) || '';
    const txt = m.text();
    if (/Failed to load resource/.test(txt) && (/\/src\/[\w-]+\.(js|css)$/.test(url) || /fonts\.(googleapis|gstatic)/.test(url))) return;
    if (/fonts\.(googleapis|gstatic)/.test(txt)) return;
    errors.push('console: ' + txt + ' @ ' + url);
  });

  const tBoot = Date.now();
  await page.goto(BASE + 'index.html#beat-lab');
  await page.waitForFunction(() => window.DJ && DJ.ready);
  await page.evaluate(() => DJ.ready);
  const bootMs = Date.now() - tBoot;
  await page.waitForSelector('.bl-root .bl-pad');
  const env = await page.evaluate(() => ({ lib: !!DJ.library, stub: !!(DJ.library && DJ.library.__stub), engine: !!DJ.engine, ctx: !!(DJ.engine && DJ.engine.ctx), view: DJ.view, demo: DJ.library ? DJ.library.tracks.map((t) => ({ title: t.title, bpm: t.bpm, key: t.key, source: t.source, d: Math.round(t.duration * 10) / 10 })) : [] }));
  console.log('env', JSON.stringify(env), 'boot+demo ms', bootMs);

  /* ---------------- data ---------------- */
  const data = await page.evaluate(() => {
    const B = DJ.beatlab;
    return {
      dsl: B._debug.DSL_ERRORS.slice(),
      n: B.PRESETS.length,
      genres: B.PRESETS.map((p) => p.genre),
      vars: B.PRESETS.every((p) => ['A', 'B', 'C', 'D'].every((v) => p.vars[v] && B.TRACKS.every((T) => p.vars[v][T.id].length === 32))),
      kits: B.PRESETS.filter((p) => !(DJ.synth.KITS[p.kit])).map((p) => p.id),
      sounds: (() => { const bad = []; for (const p of B.PRESETS) for (const v of 'ABCD') for (const T of B.TRACKS) for (const st of p.vars[v][T.id]) if (st && st.s && !DJ.synth.SOUNDS[st.s]) bad.push(p.id + ':' + st.s); return bad; })(),
      brand: /pioneer|ddj|serato|rekordbox/i.test(document.body.innerText),
    };
  });
  ok('DSL parses cleanly', data.dsl.length === 0, data.dsl);
  ok('≥18 genre presets', data.n >= 18, data.n + ' ' + data.genres.join(', '));
  ok('every preset has A–D × 10 tracks × 32 steps', data.vars);
  ok('every preset kit exists', data.kits.length === 0, data.kits);
  ok('per-step sounds exist', data.sounds.length === 0, data.sounds);
  ok('no hardware brand names in UI', !data.brand);

  /* ---------------- renders ---------------- */
  const renders = await page.evaluate(async () => {
    const B = DJ.beatlab, out = [];
    const stats = (buf) => {
      let peak = 0, nan = 0, ss = 0;
      for (let c = 0; c < buf.numberOfChannels; c++) {
        const d = buf.getChannelData(c);
        for (let i = 0; i < d.length; i++) { const x = d[i]; if (x !== x) { nan++; continue; } const a = Math.abs(x); if (a > peak) peak = a; ss += x * x; }
      }
      return { peak, nan, rms: Math.sqrt(ss / (buf.length * buf.numberOfChannels)), dur: buf.duration, ch: buf.numberOfChannels };
    };
    for (const p of B.PRESETS) {
      const t0 = performance.now();
      const r = await B.renderPreset(p.id, { bars: 4 });
      const s = stats(r.buffer);
      const vs = {};
      for (const v of ['A', 'B', 'C']) { const rv = await B._debug.renderSong(B._debug.songFromPreset(p), { bars: 2, variation: v }); vs[v] = Math.round(stats(rv.buffer).rms * 1000) / 1000; }
      out.push({ id: p.id, bpm: r.bpm, key: r.key, ms: Math.round(performance.now() - t0), peak: +s.peak.toFixed(4), rms: +s.rms.toFixed(4), nan: s.nan, dur: +s.dur.toFixed(3), want: +(4 * 4 * 60 / p.bpm).toFixed(3), ch: s.ch, vs });
    }
    return out;
  });
  for (const r of renders) {
    ok('render ' + r.id + ' (4 bars)', r.nan === 0 && r.peak <= 1 && r.peak > 0.8 && r.rms > 0.05 && Math.abs(r.dur - r.want) < 0.002 && r.ch === 2 && Object.values(r.vs).every((x) => x > 0.01),
      { bpm: r.bpm, key: r.key, ms: r.ms, peak: r.peak, rms: r.rms, A_B_C_rms: r.vs });
  }

  const long = await page.evaluate(async () => {
    const B = DJ.beatlab, out = {};
    for (const id of ['house', 'bigroom']) {
      const t0 = performance.now();
      const r = await B.renderPreset(id, { bars: 64 });
      const ms = performance.now() - t0;
      const buf = r.buffer, sr = buf.sampleRate, L = buf.getChannelData(0), R = buf.getChannelData(1);
      // low band (two one-pole low-passes at 140 Hz) → kick detector
      const N = buf.length, lp = new Float32Array(N), a = 1 - Math.exp(-2 * Math.PI * 140 / sr);
      let s1 = 0, s2 = 0, peak = 0, nan = 0;
      for (let i = 0; i < N; i++) {
        const x = (L[i] + R[i]) / 2; if (x !== x) nan++;
        peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
        s1 += (x - s1) * a; s2 += (s1 - s2) * a; lp[i] = s2;
      }
      const rms = (t0s, t1s) => { const i0 = Math.max(0, Math.round(t0s * sr)), i1 = Math.min(N, Math.round(t1s * sr)); let s = 0; for (let i = i0; i < i1; i++) s += lp[i] * lp[i]; return Math.sqrt(s / Math.max(1, i1 - i0)); };
      const spb = 60 / r.bpm, sec = r.sections, dropBar = sec.intro + sec.groove + sec.build;
      const pk = (t0s, t1s) => { let m = 0, at = t0s; const i0 = Math.max(0, Math.round(t0s * sr)), i1 = Math.min(N, Math.round(t1s * sr)); for (let i = i0; i < i1; i++) { const v = Math.abs(lp[i]); if (v > m) { m = v; at = i / sr; } } return { m, at }; };
      const beats = [];
      for (let b = 0; b < sec.drop * 4; b++) {
        // kick: the low band jumps right after every beat (pre-beat window = bass tail / sub drone)
        const t = (dropBar * 4 + b) * spb;
        const A = pk(t + 0.001, t + 0.07), B = pk(t - 0.03, t - 0.002);
        beats.push({ ratio: A.m / Math.max(1e-6, B.m), on: A.m, onset: A.at - t });
      }
      const ons = beats.map((b) => b.onset);
      out[id] = {
        bpm: r.bpm, key: r.key, ms: Math.round(ms), dur: +buf.duration.toFixed(2), want: +(64 * 4 * spb + 2.2).toFixed(2), sections: sec, peak: +peak.toFixed(4), nan,
        minRatio: +Math.min(...beats.map((b) => b.ratio)).toFixed(2), medRatio: +beats.map((b) => b.ratio).sort((x, y) => x - y)[beats.length >> 1].toFixed(2),
        minOn: +Math.min(...beats.map((b) => b.on)).toFixed(4), onsetMin: +(Math.min(...ons) * 1000).toFixed(1), onsetMax: +(Math.max(...ons) * 1000).toFixed(1),
        beat0: +(rms(0, 0.07) / Math.max(1e-6, rms(0.2, 0.27))).toFixed(2), startEnergy: +rms(0, 0.07).toFixed(4),
        events: r.events, hits: r.hits,
      };
    }
    return out;
  });
  for (const [id, want] of [['house', { bpm: 124, key: '8A' }], ['bigroom', { bpm: 128, key: '9A' }]]) {
    const r = long[id];
    ok('64-bar ' + id + ': documented BPM/key, length, peak −1 dBFS', r.bpm === want.bpm && r.key === want.key && Math.abs(r.dur - r.want) < 0.01 && r.nan === 0 && r.peak <= 1 && Math.abs(r.peak - 0.891) < 0.01, { bpm: r.bpm, key: r.key, dur: r.dur, peak: r.peak, sections: r.sections });
    ok('64-bar ' + id + ': kick energy on every drop beat', r.minRatio > 1.2 && r.medRatio > 1.4 && r.minOn > 0.3, { minRatio: r.minRatio, median: r.medRatio, minKickPeak: r.minOn, lowPeakMs: [r.onsetMin, r.onsetMax] });
    ok('64-bar ' + id + ': beat 1 at t = 0', r.startEnergy > 0.05, { startEnergy: r.startEnergy });
    ok('64-bar ' + id + ': renders in a few seconds', r.ms < 6000, r.ms + ' ms, ' + r.events + ' events, ' + r.hits + ' unique hits');
  }

  /* ---------------- realtime sequencer ---------------- */
  const seq = await page.evaluate(async () => {
    const B = DJ.beatlab, S = DJ.synth, calls = [], orig = S.play;
    S.play = function (ctx, dest, voice, time, opts) { calls.push({ voice, time, now: ctx.currentTime }); return orig.apply(this, arguments); };
    B.loadPreset('house');
    B.setVariation('D');
    const actx = B._debug.AU.ctx || DJ.engine.ctx;
    B.play();
    const a = B._debug.AU;
    await new Promise((r) => setTimeout(r, 400));
    let peak = 0; const buf = new Float32Array(a.bus.analyser.fftSize);
    for (let k = 0; k < 20; k++) { a.bus.analyser.getFloatTimeDomainData(buf); for (const x of buf) peak = Math.max(peak, Math.abs(x)); await new Promise((r) => setTimeout(r, 50)); }
    await new Promise((r) => setTimeout(r, 1400));
    B.stop();
    S.play = orig;
    const ctxState = (a.ctx || {}).state;
    return { calls, bpm: B.bpm, swing: B.song.swing, peak, ctxState, own: a.own, toEngine: a.toEngine, sr: a.ctx.sampleRate };
  });
  {
    const spb = 60 / seq.bpm, sd = spb / 4;
    const kicks = seq.calls.filter((c) => c.voice === 'kick').map((c) => c.time);
    const diffs = kicks.slice(1).map((t, i) => t - kicks[i]);
    const maxErr = Math.max(...diffs.map((d) => Math.abs(d - spb)));
    const late = seq.calls.filter((c) => c.time < c.now - 1e-4).length;
    const ahead = Math.max(...seq.calls.map((c) => c.time - c.now));
    ok('sequencer runs on the engine context into the Beat Lab input', !seq.own && seq.toEngine && seq.ctxState === 'running', { own: seq.own, toEngine: seq.toEngine, state: seq.ctxState });
    ok('sequencer: kicks exactly one beat apart (sample-accurate)', kicks.length >= 6 && maxErr < 1e-6, { kicks: kicks.length, maxErrUs: +(maxErr * 1e6).toFixed(3) });
    ok('sequencer: never schedules in the past, lookahead ≤ 200 ms', late === 0 && ahead < 0.2, { late, aheadMs: +(ahead * 1000).toFixed(1) });
    // swing: closed hats on odd 16ths are late by (swing-50)/50 of a 16th
    const k0 = kicks[0];
    const offs = seq.calls.filter((c) => c.voice === 'chat').map((c) => { const x = (c.time - k0) / sd; const n = Math.round(x); return { n, frac: x - n }; });
    const want = (seq.swing - 50) / 50;
    const oddOK = offs.filter((o) => ((o.n % 2) + 2) % 2 === 1).every((o) => Math.abs(o.frac - want) < 1e-6 || Math.abs(o.frac) < 1e-6);
    const swungSeen = offs.some((o) => Math.abs(o.frac - want) < 1e-6 && want > 0);
    ok('sequencer: swing applied to off-16ths', swungSeen && oddOK, { swing: seq.swing, samples: offs.slice(0, 6) });
    ok('sequencer: audible output on the Beat Lab bus', seq.peak > 0.05, { peak: +seq.peak.toFixed(3) });
  }

  /* ---------------- pads ---------------- */
  const pads = await page.evaluate(async () => {
    const B = DJ.beatlab, S = DJ.synth, calls = [], orig = S.play;
    S.play = function (ctx, dest, voice, time, opts) { calls.push({ voice, time, vel: opts && opts.vel, note: opts && opts.note, notes: opts && opts.notes }); return orig.apply(this, arguments); };
    const a = B._debug.AU, buf = new Float32Array(a.bus.analyser.fftSize);
    const level = async (ms) => { let p = 0; const t0 = performance.now(); while (performance.now() - t0 < ms) { a.bus.analyser.getFloatTimeDomainData(buf); for (const x of buf) p = Math.max(p, Math.abs(x)); await new Promise((r) => setTimeout(r, 15)); } return p; };
    const out = {};
    // DRUMS bank via the API
    document.querySelector('.bl-bank:nth-child(1)').click();
    B.pad.down(12, 1); out.kickLevel = await level(250); B.pad.up(12);
    // pointer: click the CLAP pad
    const rect = document.querySelectorAll('.bl-pad')[13].getBoundingClientRect();
    out.clapRect = [rect.x + rect.width / 2, rect.y + rect.height / 2];
    out.calls1 = calls.map((c) => c.voice);
    S.play = orig;
    window.__padCalls = calls;
    window.__padOrig = orig;
    S.play = function (ctx, dest, voice, time, opts) { calls.push({ voice, time, vel: opts && opts.vel, note: opts && opts.note, notes: opts && opts.notes }); return orig.apply(this, arguments); };
    return out;
  });
  ok('pad: kick pad is audible', pads.kickLevel > 0.05 && pads.calls1[0] === 'kick', { level: +pads.kickLevel.toFixed(3), voice: pads.calls1[0] });
  // pointer on the clap pad, top of pad (harder)
  await page.mouse.move(pads.clapRect[0], pads.clapRect[1]);
  await page.mouse.down(); await page.waitForTimeout(60); await page.mouse.up();
  // keyboard: Z = kick (bottom-left), Q = tom low (row 2), held key with note repeat 1/16
  await page.keyboard.press('KeyZ');
  await page.keyboard.press('KeyQ');
  await page.evaluate(() => { document.querySelectorAll('.bl-padfoot .bl-seg')[2].click(); });
  await page.keyboard.down('KeyV');
  await page.waitForTimeout(650);
  await page.keyboard.up('KeyV');
  await page.evaluate(() => { document.querySelectorAll('.bl-padfoot .bl-seg')[0].click(); });
  // BASS + CHORDS banks
  await page.evaluate(() => { document.querySelectorAll('.bl-bank')[1].click(); });
  await page.keyboard.press('KeyZ');
  const bassLabel = await page.evaluate(() => document.querySelectorAll('.bl-pad')[12].querySelector('.bl-pad-l').textContent);
  await page.evaluate(() => { document.querySelectorAll('.bl-bank')[2].click(); });
  await page.keyboard.press('KeyZ');
  const chordLabel = await page.evaluate(() => document.querySelectorAll('.bl-pad')[12].querySelector('.bl-pad-l').textContent);
  await page.evaluate(() => { document.querySelectorAll('.bl-bank')[3].click(); });
  await page.keyboard.press('KeyC');
  await page.evaluate(() => { document.querySelectorAll('.bl-bank')[0].click(); });
  const padCalls = await page.evaluate(() => { DJ.synth.play = window.__padOrig; return window.__padCalls.map((c) => ({ v: c.voice, vel: c.vel, note: c.note, notes: c.notes, t: c.time })); });
  const after = padCalls.slice(1);
  const clap = after[0], kz = after[1], tq = after[2];
  const rep = after.filter((c, i) => i >= 3 && c.v === after[3].v && i < after.length - 3);
  const repDiffs = rep.slice(1).map((c, i) => c.t - rep[i].t);
  ok('pad: pointer press plays the clap with position velocity', clap && /clap/.test(clap.v) && clap.vel > 0.5, clap);
  ok('pad: keys Z / Q play kick / tom', kz && kz.v === 'kick' && tq && tq.v === 'tom', [kz && kz.v, tq && tq.v]);
  ok('pad: note repeat 1/16 while a key is held', rep.length >= 5 && repDiffs.every((d) => Math.abs(d - 60 / 124 / 4) < 1e-6), { hits: rep.length, voice: after[3] && after[3].v });
  const bassCall = after[after.length - 3], chordCall = after[after.length - 2], fxCall = after[after.length - 1];
  ok('pad: BASS bank plays scale notes, CHORDS plays chords, FX plays one-shots', bassCall && bassCall.note === 33 && chordCall && Array.isArray(chordCall.notes) && chordCall.notes.length >= 3 && fxCall && fxCall.v === 'impact',
    { bass: bassCall, bassLabel, chord: chordCall && chordCall.notes, chordLabel, fx: fxCall && fxCall.v });

  /* keyboard is left alone outside the Beat Lab view */
  const keyOutside = await page.evaluate(async () => {
    DJ.setView('booth');
    const calls = [], orig = DJ.synth.play;
    DJ.synth.play = function () { calls.push(arguments[2]); return orig.apply(this, arguments); };
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyZ', key: 'z', bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyZ', key: 'z', bubbles: true }));
    DJ.synth.play = orig;
    DJ.setView('beat-lab');
    return calls.length;
  });
  ok('pad keys are inactive in the booth view', keyOutside === 0, keyOutside);

  /* ---------------- REC ---------------- */
  const rec = await page.evaluate(async () => {
    const B = DJ.beatlab;
    B.loadPreset('techhouse');
    const before = B.song.vars[B.song.cur].perc.filter((s) => s && s.s === 'cowbell').length;
    document.querySelector('.bl-rec').click();   // REC starts playback
    await new Promise((r) => setTimeout(r, 500));
    B.pad.down(7, 0.9); B.pad.up(7);             // COWBELL pad (DRUMS bank)
    await new Promise((r) => setTimeout(r, 200));
    const st = B.song.vars[B.song.cur].perc;
    const after = st.filter((s) => s && s.s === 'cowbell').length;
    document.querySelector('.bl-rec').click();
    B.stop();
    return { before, after, playing: B.playing };
  });
  ok('REC writes pad hits into the pattern', rec.before === 0 && rec.after >= 1 && !rec.playing, rec);

  /* ---------------- sync to a playing deck ---------------- */
  const sync = await page.evaluate(async () => {
    const B = DJ.beatlab, E = DJ.engine;
    if (!E || !DJ.ctl.get('d1.loaded')) return { skipped: true, loaded: DJ.ctl.get('d1.loaded') };
    DJ.ctl.press('d1.play', 1, 'test'); DJ.ctl.release('d1.play', 'test');
    await new Promise((r) => setTimeout(r, 900));
    const deckBpm = E.masterBpm(), nb4 = E.nextBeatTime(4);
    B.loadPreset('techno');            // 132 BPM preset → follows the deck instead
    B.setSync(true);
    const calls = [], orig = DJ.synth.play;
    DJ.synth.play = function (ctx, dest, voice, time) { calls.push({ voice, time }); return orig.apply(this, arguments); };
    B.play();
    const start = B._debug.S.startAt;
    await new Promise((r) => setTimeout(r, 2500));
    // compare our kicks with the deck's beat grid right now
    const nb = E.nextBeatTime(1), spb = 60 / E.masterBpm();
    const kicks = calls.filter((c) => c.voice === 'kick').map((c) => c.time);
    const near = kicks.map((t) => { let d = (t - nb) / spb; d -= Math.round(d); return d * spb; });
    B.stop(); B.setSync(false);
    // already playing out of phase, then SYNC: snaps onto the deck's next bar
    B.bpm = 131.3;
    B.play();
    await new Promise((r) => setTimeout(r, 700));
    calls.length = 0;
    B.setSync(true);
    await new Promise((r) => setTimeout(r, 2500));
    const nb2 = E.nextBeatTime(1), spb2 = 60 / E.masterBpm();
    const k2 = calls.filter((c) => c.voice === 'kick').map((c) => c.time);
    const near2 = k2.slice(-4).map((t) => { let d = (t - nb2) / spb2; d -= Math.round(d); return d * spb2; });
    const bpm2 = B.bpm;
    B.stop(); B.setSync(false);
    DJ.synth.play = orig;
    DJ.ctl.press('d1.play', 1, 'test'); DJ.ctl.release('d1.play', 'test');
    return { deckBpm, bpm: B.bpm, startErrMs: (start - nb4) * 1000, maxPhaseMs: Math.max(...near.slice(-4).map((x) => Math.abs(x))) * 1000, kicks: kicks.length, playing: DJ.ctl.get('d1.playing'),
      realignBpm: bpm2, realignPhaseMs: Math.max(...near2.map((x) => Math.abs(x))) * 1000, realignKicks: k2.length };
  });
  if (sync.skipped) ok('sync to decks (skipped: no deck loaded)', false, sync);
  else {
    ok('sync: tempo follows the master deck', Math.abs(sync.bpm - sync.deckBpm) < 0.01, { deck: sync.deckBpm, beatlab: sync.bpm });
    ok('sync: starts on the deck\'s next bar and stays in phase', Math.abs(sync.startErrMs) < 1 && sync.maxPhaseMs < 4, { startErrMs: +sync.startErrMs.toFixed(3), phaseMs: +sync.maxPhaseMs.toFixed(3) });
    ok('sync: switched on while playing → tempo + phase lock', Math.abs(sync.realignBpm - sync.deckBpm) < 0.01 && sync.realignKicks >= 4 && sync.realignPhaseMs < 4, { bpm: sync.realignBpm, phaseMs: +sync.realignPhaseMs.toFixed(3) });
  }

  /* ---------------- UI: presets, steps, undo, variations, tools ---------------- */
  const ui = await page.evaluate(async () => {
    const B = DJ.beatlab, q = (s) => document.querySelector(s), qa = (s) => [...document.querySelectorAll(s)];
    const out = {};
    out.cards = qa('.bl-card').length;
    qa('.bl-card').find((c) => c.dataset.id === 'bigroom').click();
    out.lcdBpm = q('.bl-lcd-bpm').textContent;
    out.lcdKey = q('.bl-lcd-key, .bl-lcd-main .bl-lcd-cell:nth-child(2) .bl-lcd-v').textContent;
    // kick step 2: off → on → accent → off, then undo ×3 → back to off→on→accent order
    const cell = () => q('.bl-step[data-t="0"][data-s="1"]');
    const fire = (el, type, o) => el.dispatchEvent(new PointerEvent(type, Object.assign({ bubbles: true, pointerId: 1, isPrimary: true, button: 0, clientX: 0, clientY: 0 }, o)));
    const tap = (el) => { const r = el.getBoundingClientRect(); fire(el, 'pointerdown', { clientX: r.x + 3, clientY: r.y + 3 }); fire(el, 'pointerup', { clientX: r.x + 3, clientY: r.y + 3 }); };
    const st = [];
    for (let i = 0; i < 3; i++) { tap(cell()); st.push(cell().className.replace(/bl-step |bl-odd|bl-beat|\s+/g, ' ').trim()); }
    out.cycle = st;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true }));
    out.afterUndo = cell().classList.contains('bl-acc');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, shiftKey: true, bubbles: true }));
    out.afterRedo = !cell().classList.contains('bl-on');
    // variations
    q('.bl-var:nth-child(2)').click();
    out.var = B.variation + ' ' + q('.bl-lcd-main .bl-lcd-cell:nth-child(3) .bl-lcd-v').textContent;
    // copy B → C
    qa('.bl-seqbar .bl-btn').find((b) => b.textContent === 'COPY').click();
    q('.bl-var:nth-child(3)').click();
    out.copied = JSON.stringify(B.song.vars.B) === JSON.stringify(B.song.vars.C);
    // randomize + clear
    q('.bl-var:nth-child(4)').click();
    qa('.bl-seqbar .bl-btn').find((b) => b.textContent === 'RANDOM').click();
    out.randomKicks = B.song.vars.D.kick.filter(Boolean).length;
    out.randomNotes = B.song.vars.D.bass.filter(Boolean).length + B.song.vars.D.lead.filter(Boolean).length;
    qa('.bl-seqbar .bl-btn').find((b) => b.textContent === 'CLEAR').click();
    out.cleared = B.song.vars.D.kick.filter(Boolean).length;
    qa('.bl-seqbar .bl-btn').find((b) => b.textContent === 'UNDO').click();
    out.unclear = B.song.vars.D.kick.filter(Boolean).length;
    // 32 steps
    qa('.bl-routing .bl-seg').find((b) => b.textContent === '32').click();
    out.cols32 = qa('.bl-trow:nth-child(2) .bl-step').length;
    qa('.bl-routing .bl-seg').find((b) => b.textContent === '16').click();
    out.cols16 = qa('.bl-trow:nth-child(2) .bl-step').length;
    // melodic step: tap an empty bass step creates a note, right-click opens the note editor
    const bcell = qa('.bl-step[data-t="6"]').find((c) => !c.classList.contains('bl-on') && !c.classList.contains('bl-tie'));
    tap(bcell);
    const bsi = +bcell.dataset.s;
    out.bassNote = bcell.classList.contains('bl-on') ? bcell.textContent : null;
    out.n0 = B.song.vars[B.song.cur].bass[bsi].n;
    bcell.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    out.pop = !!q('.bl-pop') && qa('.bl-pop .bl-nbtn').length;
    const nb = qa('.bl-pop .bl-nbtn').find((b) => !b.classList.contains('bl-on'));
    nb.click();
    out.noteChanged = bcell.textContent;
    out.n1 = B.song.vars[B.song.cur].bass[bsi].n;
    q('.bl-pop .bl-primary').click();
    out.popClosed = !q('.bl-pop');
    // drum step editor: ratchet
    const hcell = q('.bl-step[data-t="3"][data-s="5"]');
    hcell.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    qa('.bl-pop .bl-btn').find((b) => b.textContent === '3×').click();
    out.ratchet = B.song.vars[B.song.cur].chat[5] && B.song.vars[B.song.cur].chat[5].r;
    q('.bl-pop .bl-primary').click();
    // mute / solo
    q('.bl-trow:nth-child(2) .bl-m').click();
    out.muted = B.song.tracks[0].mute && q('.bl-trow:nth-child(2)').classList.contains('bl-muted');
    q('.bl-trow:nth-child(2) .bl-m').click();
    // inspector follows the selected track
    q('.bl-trow:nth-child(9) .bl-tname').click();
    out.insp = q('.bl-insp-id b').textContent + ' / knobs ' + qa('.bl-insp .bl-knob').length;
    // progression edit
    const ps = q('.bl-progsel');
    ps.value = '3'; ps.dispatchEvent(new Event('change'));
    out.prog = B.song.prog.join(',');
    out.lcdProg = q('.bl-lcd-prog').textContent;
    // tempo nudge + tap
    const bpm0 = B.bpm;
    qa('.bl-tempo .bl-nudge')[1].click();
    out.nudge = +(B.bpm - bpm0).toFixed(2);
    // output routing
    out.hasInput = DJ.ctl.has('ch3.input');
    if (out.hasInput) {
      const sel = q('.bl-routing .bl-select');
      sel.value = 'ch3'; sel.dispatchEvent(new Event('change'));
      out.ch3 = DJ.ctl.get('ch3.input');
      sel.value = 'direct'; sel.dispatchEvent(new Event('change'));
      out.ch3after = DJ.ctl.get('ch3.input');
    }
    return out;
  });
  ok('UI: 18 preset cards, preset loads into LCD', ui.cards >= 18 && /128/.test(ui.lcdBpm) && /9A/.test(ui.lcdKey), { cards: ui.cards, bpm: ui.lcdBpm, key: ui.lcdKey });
  ok('UI: step tap cycles off → on → accent → off', /bl-on/.test(ui.cycle[0]) && !/bl-acc/.test(ui.cycle[0]) && /bl-acc/.test(ui.cycle[1]) && !/bl-on/.test(ui.cycle[2]), ui.cycle);
  ok('UI: Ctrl+Z / Ctrl+Shift+Z undo and redo', ui.afterUndo && ui.afterRedo);
  ok('UI: variation switch + copy B→C', /^B /.test(ui.var) && /GROOVE/.test(ui.var) && ui.copied, ui.var);
  ok('UI: randomize keeps a groove, clear + undo', ui.randomKicks >= 4 && ui.randomNotes > 0 && ui.cleared === 0 && ui.unclear === ui.randomKicks, { kicks: ui.randomKicks, notes: ui.randomNotes });
  ok('UI: 16/32 steps', ui.cols32 === 32 && ui.cols16 === 16);
  ok('UI: melodic notes from the scale, note editor', ui.bassNote && ui.pop > 10 && ui.noteChanged && ui.n1 !== ui.n0 && ui.popClosed, { first: ui.bassNote + ' (deg ' + ui.n0 + ')', changed: ui.noteChanged + ' (deg ' + ui.n1 + ')', choices: ui.pop });
  ok('UI: ratchet via step editor', ui.ratchet === 3);
  ok('UI: mute, inspector, progression, nudge', ui.muted && /CHORDS|Chords/.test(ui.insp) && ui.prog.startsWith('3') && ui.nudge === 1, { insp: ui.insp, prog: ui.prog, lcd: ui.lcdProg });
  if (ui.hasInput) ok('UI: output routes to mixer channel 3 and back', ui.ch3 === 1 && ui.ch3after === 0, ui);

  /* ---------------- save / load patterns ---------------- */
  await page.evaluate(() => [...document.querySelectorAll('.bl-presets .bl-btn')].find((b) => b.textContent === 'SAVE').click());
  await page.waitForSelector('.dj-modal input');
  await page.fill('.dj-modal input', 'Test <b>groove</b>');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(100);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('djb.beatlab.patterns') || '[]').map((p) => p.name));
  await page.evaluate(() => DJ.beatlab.loadPreset('dnb'));
  await page.evaluate(() => [...document.querySelectorAll('.bl-presets .bl-btn')].find((b) => b.textContent === 'MY PATTERNS').click());
  await page.waitForSelector('.bl-patrow');
  const rowHtml = await page.evaluate(() => document.querySelector('.bl-patrow b').innerHTML);
  await page.click('.bl-patrow .dj-btn-primary');
  const loaded = await page.evaluate(() => ({ name: DJ.beatlab.song.name, preset: DJ.beatlab.song.preset, lcd: document.querySelector('.bl-lcd-name').textContent }));
  ok('save / load user patterns (names escaped)', saved.includes('Test <b>groove</b>') && loaded.preset === 'bigroom' && loaded.name === 'Test <b>groove</b>' && rowHtml.includes('&lt;b&gt;'), { saved, loaded });

  /* ---------------- pad sample drop ---------------- */
  const drop = await page.evaluate(async () => {
    const sr = 44100, ac = new OfflineAudioContext(1, sr * 0.3, sr), b = ac.createBuffer(1, sr * 0.3, sr), d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.sin(i / sr * 2 * Math.PI * 220) * Math.exp(-i / sr * 12) * 0.8;
    const file = new File([DJ.util.encodeWav(b)], 'my snare.wav', { type: 'audio/wav' });
    const dt = new DataTransfer(); dt.items.add(file);
    const pad = document.querySelectorAll('.bl-pad')[14];   // SNARE pad
    let appDrop = false; const spy = () => { appDrop = true; }; window.addEventListener('drop', spy);
    pad.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    pad.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    window.removeEventListener('drop', spy);
    for (let i = 0; i < 40 && !pad.classList.contains('bl-user'); i++) await new Promise((r) => setTimeout(r, 50));
    const calls = [], orig = DJ.synth.play;
    DJ.synth.play = function (c, de, voice) { calls.push(voice); return orig.apply(this, arguments); };
    DJ.beatlab.pad.down(14, 1); DJ.beatlab.pad.up(14);
    DJ.synth.play = orig;
    return { user: pad.classList.contains('bl-user'), label: pad.querySelector('.bl-pad-l').textContent, sub: pad.querySelector('.bl-pad-s').textContent, snareSound: DJ.beatlab.song.tracks[2].sound, voice: calls[0], appDrop };
  });
  ok('drop an audio file on a pad replaces its sound', drop.user && drop.voice === 'sample' && /^user:/.test(drop.snareSound) && drop.sub === 'my snare' && !drop.appDrop, drop);
  const r8 = await page.evaluate(async () => { const b = await DJ.beatlab.renderPattern({ bars: 2 }); let p = 0, n = 0; for (const x of b.getChannelData(0)) { if (x !== x) n++; p = Math.max(p, Math.abs(x)); } return { p, n, d: b.duration }; });
  ok('render with a user sample', r8.n === 0 && r8.p > 0.5 && r8.p <= 1, r8);
  await page.evaluate(() => { const B = DJ.beatlab; B.loadPreset('house'); });

  /* ---------------- send to deck + export ---------------- */
  const sent = await page.evaluate(async () => {
    const L = DJ.library;
    if (!L) return { skipped: true };
    const log = [], add = L.addBuffer, load = L.loadToDeck;
    L.addBuffer = async (buf, meta) => { const t = await add.call(L, buf, meta); log.push({ meta, dur: +buf.duration.toFixed(3), ch: buf.numberOfChannels, id: t.id }); return t; };
    L.loadToDeck = async (id, n) => { log.push({ load: id, n }); return load.call(L, id, n); };
    const sel = document.querySelector('.bl-foot .bl-select'); sel.value = '8'; sel.dispatchEvent(new Event('change'));
    document.querySelectorAll('.bl-deckbtn')[1].click();
    for (let i = 0; i < 100 && log.length < 2; i++) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 300));
    L.addBuffer = add; L.loadToDeck = load;
    const info = DJ.engine && DJ.engine.deckInfo ? DJ.engine.deckInfo(2) : null;
    return { log, deck2: info ? { title: info.track && info.track.title, bpm: info.trackBpm, firstBeat: info.firstBeat } : null };
  });
  if (!sent.skipped) {
    const m = sent.log[0] && sent.log[0].meta;
    ok('send to deck: renders, adds to the library with Beat Lab meta, loads deck 2', m && m.artist === 'Beat Lab' && m.source === 'beatlab' && m.bpm === 124 && m.firstBeat === 0 && m.key === '8A' && Math.abs(sent.log[0].dur - 8 * 4 * 60 / 124) < 0.002 && sent.log[1] && sent.log[1].n === 2, sent);
  }
  // export → modal → Save WAV → browser download
  await page.evaluate(() => document.querySelector('.bl-export').click());
  await page.waitForSelector('.dj-modal .dj-btn-primary', { timeout: 15000 });
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.click('.dj-modal .dj-btn-primary')]);
  const dlPath = path.join(SHOTS, 'beatlab-export.wav');
  await dl.saveAs(dlPath);
  const head = fs.readFileSync(dlPath).subarray(0, 12).toString('latin1');
  ok('export saves a WAV file', /\.wav$/.test(dl.suggestedFilename()) && head.startsWith('RIFF') && head.endsWith('WAVE'), dl.suggestedFilename() + ' ' + fs.statSync(dlPath).size + ' bytes');
  await page.evaluate(() => DJ.modal.closeAll());
  // where WAV is refused (artifact viewer), the beat is recorded in real time to .webm, saved with a second click
  await page.evaluate(() => {
    window.__realSave = DJ.saveFile;
    DJ.saveFile = async (blob, name) => { if (/\.wav$/.test(name)) return 'rejected_extension'; window.__saved = { name, size: blob.size, type: blob.type }; return 'saved'; };
    const sel = document.querySelector('.bl-foot .bl-select'); sel.value = '4'; sel.dispatchEvent(new Event('change'));
    document.querySelector('.bl-export').click();
  });
  await page.waitForSelector('.dj-modal .dj-btn-primary', { timeout: 15000 });
  await page.click('.dj-modal .dj-btn-primary');
  await page.waitForSelector('.bl-export-webm .dj-btn-primary', { timeout: 20000 });
  const statusTxt = await page.textContent('.bl-export-status');
  await page.click('.bl-export-webm .dj-btn-primary');
  await page.waitForTimeout(200);
  const webm = await page.evaluate(() => { DJ.saveFile = window.__realSave; return { saved: window.__saved || null, modal: !!document.querySelector('.dj-modal') }; });
  ok('export falls back to a real-time .webm recording', webm.saved && /\.webm$/.test(webm.saved.name) && webm.saved.size > 20000 && /audio\/webm/.test(webm.saved.type) && !webm.modal, { status: statusTxt, saved: webm.saved });
  await page.evaluate(() => DJ.modal.closeAll());

  /* ---------------- screenshots ---------------- */
  await page.evaluate(() => { DJ.beatlab.loadPreset('bigroom'); window.scrollTo(0, 0); });
  const clearToasts = () => page.evaluate(() => { const t = document.getElementById('toasts'); if (t) t.textContent = ''; });
  await clearToasts();
  await page.evaluate(() => DJ.beatlab.play());
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(SHOTS, 'beatlab-1440.png') });
  await page.screenshot({ path: path.join(SHOTS, 'beatlab-1440-full.png'), fullPage: true });
  await page.evaluate(() => DJ.beatlab.stop());
  const wide = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth }));
  ok('1440: no page sideways scroll', wide.sw <= wide.iw, wide);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  await page.evaluate(() => DJ.beatlab.play());
  await page.waitForTimeout(500);
  await clearToasts();
  await page.screenshot({ path: path.join(SHOTS, 'beatlab-390.png') });
  await page.screenshot({ path: path.join(SHOTS, 'beatlab-390-full.png'), fullPage: true });
  await page.evaluate(() => document.querySelector('.bl-padsec').scrollIntoView());
  await page.screenshot({ path: path.join(SHOTS, 'beatlab-390-pads.png') });
  await page.evaluate(() => DJ.beatlab.stop());
  const narrow = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth, gridScrolls: (() => { const g = document.querySelector('.bl-gridwrap'); return g.scrollWidth > g.clientWidth; })(), padW: Math.round(document.querySelector('.bl-pad').getBoundingClientRect().width) }));
  ok('390: no page sideways scroll, grid scrolls in its own box, big pads', narrow.sw <= narrow.iw && narrow.gridScrolls && narrow.padW >= 70, narrow);
  await page.setViewportSize({ width: 360, height: 740 });
  await page.waitForTimeout(200);
  const n360 = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth }));
  ok('360: no page sideways scroll', n360.sw <= n360.iw, n360);

  /* ---------------- persistence: session + pad samples survive a reload ---------------- */
  await page.evaluate(() => { DJ.beatlab.loadPreset('trap'); DJ.beatlab.setVariation('B'); });
  await page.waitForTimeout(700);   // session autosave is debounced
  await page.reload();
  await page.waitForSelector('.bl-pad');
  await page.waitForFunction(() => !!document.querySelector('.bl-trow:nth-child(4) .bl-tsel option[value="user:DRUMS:14"]'), null, { timeout: 5000 }).catch(() => {});
  const persist = await page.evaluate(() => {
    const sel = document.querySelector('.bl-trow:nth-child(4) .bl-tsel'), opt = sel.querySelector('option[value="user:DRUMS:14"]');
    const out = { preset: DJ.beatlab.song.preset, variation: DJ.beatlab.variation, restored: opt ? opt.textContent : null };
    if (opt) { sel.value = opt.value; sel.dispatchEvent(new Event('change')); }
    const pad = document.querySelectorAll('.bl-pad')[14];
    out.pad = { user: pad.classList.contains('bl-user'), sub: pad.querySelector('.bl-pad-s').textContent };
    return out;
  });
  ok('session and dropped pad samples survive a reload', persist.preset === 'trap' && persist.variation === 'B' && persist.restored === 'my snare' && persist.pad.user && persist.pad.sub === 'my snare', persist);

  /* ---------------- phone with touch: tap toggles, swipe scrolls the grid ---------------- */
  const mob = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await mob.addInitScript(libraryStub);
  const mp = await mob.newPage();
  mp.on('pageerror', (e) => errors.push('mobile pageerror: ' + e.message));
  await mp.goto(BASE + 'index.html#beat-lab');
  await mp.waitForSelector('.bl-step');
  await mp.evaluate(() => DJ.beatlab.loadPreset('house'));
  const cellBox = async (t, st) => { await mp.evaluate(([a, b]) => document.querySelector('.bl-step[data-t="' + a + '"][data-s="' + b + '"]').scrollIntoView({ block: 'center', inline: 'nearest' }), [t, st]); return mp.evaluate(([a, b]) => { const r = document.querySelector('.bl-step[data-t="' + a + '"][data-s="' + b + '"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, [t, st]); };
  const on = (t, st) => mp.evaluate(([a, b]) => !!DJ.beatlab.song.vars[DJ.beatlab.song.cur][DJ.beatlab.TRACKS[a].id][b], [t, st]);
  const b1 = await cellBox(1, 1);
  const before1 = await on(1, 1);
  await mp.touchscreen.tap(b1.x, b1.y);
  await mp.waitForTimeout(80);
  const after1 = await on(1, 1);
  // swipe left across the clap row with CDP touch events: the grid scrolls, no step changes
  const b2 = await cellBox(1, 2);
  const before2 = await on(1, 2);
  const sx0 = await mp.evaluate(() => document.querySelector('.bl-gridwrap').scrollLeft);
  const cdp = await mob.newCDPSession(mp);
  const tp = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  await tp('touchStart', b2.x, b2.y);
  for (let i = 1; i <= 8; i++) { await tp('touchMove', b2.x - i * 20, b2.y); await mp.waitForTimeout(16); }
  await tp('touchEnd');
  await mp.waitForTimeout(400);
  const sx1 = await mp.evaluate(() => document.querySelector('.bl-gridwrap').scrollLeft);
  const after2 = await on(1, 2);
  // touch a pad
  const padHit = await mp.evaluate(async () => {
    document.querySelector('.bl-padsec').scrollIntoView();
    const calls = [], orig = DJ.synth.play;
    DJ.synth.play = function (c, d, voice) { calls.push(voice); return orig.apply(this, arguments); };
    window.__mcalls = calls; window.__morig = orig;
    const r = document.querySelectorAll('.bl-pad')[12].getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await mp.touchscreen.tap(padHit.x, padHit.y);
  const mcalls = await mp.evaluate(() => { DJ.synth.play = window.__morig; return window.__mcalls; });
  const mw = await mp.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth }));
  ok('touch: tap toggles a step, swipe scrolls the grid without editing, pads play', after1 !== before1 && after2 === before2 && sx1 > sx0 + 20 && mcalls[0] === 'kick' && mw.sw <= mw.iw, { tap: [before1, after1], swipe: { scrolled: sx1 - sx0, changed: after2 !== before2 }, pad: mcalls[0], page: mw });
  await mob.close();

  ok('no console errors / page errors', errors.length === 0, errors.slice(0, 8));
  await browser.close();
  const failed = results.filter((r) => !r.pass);
  console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed');
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
