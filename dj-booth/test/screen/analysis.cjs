/* Analysis tests (SPEC §4.2) in headless Chromium. Run from anywhere: node test/screen/analysis.cjs
 * Serves dj-booth on 127.0.0.1:8104, synthesises drum patterns and chord progressions in the page and checks
 * tempo (±0.05 BPM), first beat (±15 ms modulo the beat), Camelot key, waveform length, loudness and speed. */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');
const http = require('http');

const ROOT = path.resolve(__dirname, '../..');
const PORT = 8104;
const BASE = 'http://127.0.0.1:' + PORT;
let fails = 0, passes = 0;
const ok = (c, msg) => { if (c) passes++; else fails++; console.log((c ? '  PASS ' : '  FAIL ') + msg); };

function waitServer() {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tryIt = () => http.get(BASE + '/index.html', (r) => { r.resume(); resolve(); }).on('error', () => (Date.now() - t0 > 8000 ? reject(new Error('server')) : setTimeout(tryIt, 150)));
    tryIt();
  });
}

(async () => {
  const srv = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1', '--directory', ROOT], { stdio: 'ignore' });
  const errors = [];
  let browser;
  try {
    await waitServer();
    browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
    const page = await browser.newPage();
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(BASE + '/test/screen/analysis.html');
    await page.waitForFunction(() => window.DJ && DJ.analysis && window.SIG);

    console.log('Tempo + first beat');
    const cases = [
      { bpm: 120, first: 0.0, style: 'house' },
      { bpm: 124, first: 0.37, style: 'house' },
      { bpm: 126, first: 0.21, style: 'house' },
      { bpm: 128, first: 0.05, style: 'house' },
      { bpm: 122.5, first: 0.44, style: 'house' },
      { bpm: 140, first: 0.37, style: 'halftime' },
      { bpm: 150, first: 0.11, style: 'hard' },
      { bpm: 174, first: 0.29, style: 'dnb' },
      { bpm: 172, first: 0.15, style: 'dnb2', note: 'two-step: kick 1+3, snare 2+4' },
      { bpm: 87, first: 0.6, style: 'house', note: 'snare on the beat: stays 87' },
    ];
    for (const c of cases) {
      const r = await page.evaluate(async (c) => {
        const buf = SIG.drums(c.bpm, c.first, 75, c.style);
        const t0 = performance.now();
        const res = await DJ.analysis.analyze(buf);
        return { bpm: res.bpm, firstBeat: res.firstBeat, conf: res.bpmConfidence, ms: performance.now() - t0, wfLen: res.waveform.length, dur: buf.duration, cue: res.cueHint };
      }, c);
      const want = c.expect || c.bpm, beat = 60 / want;
      let d = ((r.firstBeat - c.first) % beat + beat) % beat; if (d > beat / 2) d -= beat;
      ok(r.bpm != null && Math.abs(r.bpm - want) <= 0.05, `${c.style} ${c.bpm} BPM${c.note ? ' (' + c.note + ', want ' + want + ')' : ''} → ${r.bpm} (conf ${r.conf}, ${Math.round(r.ms)} ms)`);
      ok(Math.abs(d) <= 0.015, `  first beat ${c.first}s → ${r.firstBeat}s (off ${(d * 1000).toFixed(1)} ms mod beat, cue hint ${r.cue})`);
      ok(Math.abs(r.wfLen - r.dur * 150) <= 1, `  waveform length ${r.wfLen} = duration×150 (${(r.dur * 150).toFixed(1)})`);
    }

    console.log('Key');
    const keys = [
      { name: 'A minor', want: '8A', prog: [['A', 'min'], ['D', 'min'], ['E', 'min'], ['A', 'min']] },
      { name: 'C major', want: '8B', prog: [['C', 'maj'], ['F', 'maj'], ['G', 'maj'], ['C', 'maj']] },
      { name: 'F# minor', want: '11A', prog: [['F#', 'min'], ['B', 'min'], ['C#', 'min'], ['F#', 'min']] },
      { name: 'E major', want: '12B', prog: [['E', 'maj'], ['A', 'maj'], ['B', 'maj'], ['E', 'maj']] },
      { name: 'A minor drone', want: '8A', prog: [['A', 'min']] },
    ];
    for (const k of keys) {
      const r = await page.evaluate(async (k) => {
        const res = await DJ.analysis.analyze(SIG.chords(k.prog, 32));
        return { key: res.key, name: res.keyName, conf: res.keyConfidence };
      }, k);
      ok(r.key === k.want, `${k.name} → ${r.key} (${r.name}, margin ${r.conf}) want ${k.want}`);
    }

    console.log('Realistic mixes');
    const mixd = await page.evaluate(async () => {
      const a = await DJ.analysis.analyze(SIG.mix(SIG.drums(124, 0.37, 64, 'house'), SIG.chords([['A', 'min'], ['F', 'maj'], ['C', 'maj'], ['G', 'maj'], ['A', 'min'], ['D', 'min'], ['E', 'min'], ['A', 'min']], 64), 0.8, 1.2));
      // 128 BPM: 8 bars of off-beat hats only, kicks + bass enter on bar 9 (t = 0.9 + 32 beats), breakdown bars 25-32
      const beat = 60 / 128, t0 = 0.9;
      const b = SIG.custom(96, (x) => {
        for (let k = 0; t0 + k * beat < 96; k++) {
          const t = t0 + k * beat, bar = Math.floor(k / 4);
          x.hat(t + beat / 2, 0.2);
          if (bar >= 8 && !(bar >= 24 && bar < 32)) { x.kick(t, 0.9); x.tone(t + beat / 2, beat * 0.4, 49, 0.25, 3); }
          if (bar >= 8 && k % 4 === 0 && bar % 8 === 0) x.tone(t, beat * 4, 220, 0.08, 6);   // crash-ish pad hit on phrase starts
        }
      });
      const s = await DJ.analysis.analyze(b);
      return { bpm: a.bpm, fb: a.firstBeat, key: a.key, sbpm: s.bpm, sfb: s.firstBeat, scue: s.cueHint };
    });
    ok(Math.abs(mixd.bpm - 124) <= 0.05 && mixd.key === '8A', `drums + Am progression → ${mixd.bpm} BPM, key ${mixd.key}`);
    {
      const bar = 4 * 60 / 128, want = (0.9 + 32 * 60 / 128) % bar;
      let d = ((mixd.sfb - want) % bar + bar) % bar; if (d > bar / 2) d -= bar;
      ok(Math.abs(mixd.sbpm - 128) <= 0.05 && Math.abs(d) < 0.015, `hats intro + kick entry → ${mixd.sbpm} BPM, first downbeat ${mixd.sfb}s (bar-aligned to ${want.toFixed(4)}, off ${(d * 1000).toFixed(1)} ms; cue hint ${mixd.scue})`);
    }

    console.log('Loudness');
    const lg = await page.evaluate(async () => {
      const b = SIG.drums(128, 0, 40, 'house');
      const a = await DJ.analysis.analyze(b), q = await DJ.analysis.analyze(SIG.scale(b, 0.5));
      const sine = SIG.custom(20, (x) => { for (let i = 0; i < x.L.length; i++) x.L[i] = x.R[i] = Math.sin(2 * Math.PI * 997 * i / SIG.SR); });
      const s = await DJ.analysis.analyze(sine);
      const hot = await DJ.analysis.analyze(SIG.scale(b, 16)), soft = await DJ.analysis.analyze(SIG.scale(b, 0.02));
      return { loud: a.gainDb, quiet: q.gainDb, la: a.loudness, lq: q.loudness, sine: s.loudness, sineGain: s.gainDb, hot: hot.gainDb, soft: soft.gainDb };
    });
    ok(Math.abs(lg.quiet - lg.loud - 6.02) < 0.3, `−6 dB copy gets ${(lg.quiet - lg.loud).toFixed(2)} dB more gain (${lg.loud} vs ${lg.quiet}; ${lg.la} / ${lg.lq} LUFS-ish)`);
    ok(Math.abs(lg.sine) < 0.6 && Math.abs(lg.sineGain - (-9 - lg.sine)) < 0.11, `full-scale 997 Hz stereo sine ≈ 0 LUFS (${lg.sine}), gain ${lg.sineGain} dB`);
    ok(lg.hot === -12 && lg.soft === 12, `gain clamped to ±12 dB (${lg.hot}, ${lg.soft})`);

    console.log('Silence / short / mono');
    const edge = await page.evaluate(async () => {
      const s = await DJ.analysis.analyze(SIG.buffer(20));
      const short = await DJ.analysis.analyze(SIG.buffer(0.5));
      const mono = new AudioBuffer({ length: 48000 * 30, sampleRate: 48000, numberOfChannels: 1 });
      const src = SIG.drums(128, 0.2, 30, 'house').getChannelData(0);
      // resample 44.1k → 48k (linear) into the mono buffer
      const d = mono.getChannelData(0);
      for (let i = 0; i < d.length; i++) { const x = i * 44100 / 48000, j = Math.floor(x), f = x - j; d[i] = (src[j] || 0) * (1 - f) + (src[j + 1] || 0) * f; }
      const m = await DJ.analysis.analyze(mono);
      return { sb: s.bpm, sg: s.gainDb, sk: s.key, sl: short.waveform.length, mb: m.bpm, mf: m.firstBeat, mw: m.waveform.length };
    });
    ok(edge.sb === null && edge.sg === 0, `silence → bpm ${edge.sb}, gain ${edge.sg}, key ${edge.sk}`);
    ok(edge.sl === 75, `0.5 s buffer → ${edge.sl} waveform points`);
    ok(Math.abs(edge.mb - 128) <= 0.05 && Math.abs(edge.mf - 0.2) < 0.015 && edge.mw === 4500, `48 kHz mono 128 → ${edge.mb} first ${edge.mf}, ${edge.mw} pts`);

    console.log('Waveform');
    const wf = await page.evaluate(async () => {
      const b = SIG.custom(20, (x) => { x.kick(1.0); x.hat(2.0); x.tone(3, 1, 1000, 0.5); });
      const w = DJ.analysis.waveformOf(b), wa = await DJ.analysis.waveformAsync(b);
      let same = w.length === wa.length;
      for (let i = 0; i < w.length; i++) if (w.peak[i] !== wa.peak[i] || w.low[i] !== wa.low[i] || w.mid[i] !== wa.mid[i] || w.high[i] !== wa.high[i]) { same = false; break; }
      // a kick point must be low-heavy, a hat point high-heavy, a 1 kHz tone mid-heavy
      const at = (t) => Math.round(t * 150);
      const k = at(1.02), h = at(2.003), m = at(3.5);
      window.__mid = { mLow: w.low[m], mMid: w.mid[m], mHigh: w.high[m], mPeak: w.peak[m] };
      return Object.assign({ len: w.length, same, rate: w.rate, kLow: w.low[k], kHigh: w.high[k], hLow: w.low[h], hHigh: w.high[h], peakMax: Math.max(...w.peak), types: [w.peak, w.low, w.mid, w.high].every((a) => a instanceof Uint8Array) }, window.__mid);
    });
    ok(wf.mMid > 4 * wf.mLow && wf.mMid > 4 * wf.mHigh && Math.abs(wf.mPeak - 128) < 3, `1 kHz tone (amp 0.5): mid ${wf.mMid}, low ${wf.mLow}, high ${wf.mHigh}, peak ${wf.mPeak}`);
    ok(wf.len === 3000 && wf.rate === 150 && wf.types, `20 s → ${wf.len} points at ${wf.rate}/s, Uint8Array bands`);
    ok(wf.same, 'waveformOf (main thread) equals waveformAsync (worker)');
    ok(wf.kLow > 3 * wf.kHigh && wf.hHigh > wf.hLow, `bands: kick low ${wf.kLow} > high ${wf.kHigh}; hat high ${wf.hHigh} > low ${wf.hLow}; peak max ${wf.peakMax}`);

    console.log('Main-thread fallback');
    const mt = await page.evaluate(async () => {
      DJ.analysis.forceMainThread = true;
      const b = SIG.drums(126, 0.21, 60, 'house');
      let maxGap = 0, last = performance.now(), run = true;
      const tick = () => { const n = performance.now(); maxGap = Math.max(maxGap, n - last); last = n; if (run) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
      const t0 = performance.now();
      const ps = [];
      const r = await DJ.analysis.analyze(b, { onProgress: (p) => ps.push(p) });
      run = false;
      DJ.analysis.forceMainThread = false;
      return { bpm: r.bpm, first: r.firstBeat, ms: performance.now() - t0, maxGap, nP: ps.length, mono: ps.every((p, i) => !i || p >= ps[i - 1]), last: ps[ps.length - 1] };
    });
    ok(Math.abs(mt.bpm - 126) <= 0.05 && Math.abs(mt.first - 0.21) < 0.015, `main thread: ${mt.bpm} BPM first ${mt.first} in ${Math.round(mt.ms)} ms`);
    ok(mt.maxGap < 120, `main thread stays responsive (longest frame gap ${Math.round(mt.maxGap)} ms)`);
    ok(mt.nP > 10 && mt.mono && mt.last === 1, `progress reported ${mt.nP}× monotonic, ends at ${mt.last}`);

    console.log('6-minute track');
    const big = await page.evaluate(async () => {
      const b = SIG.drums(126, 0.37, 360, 'house');
      let maxGap = 0, last = performance.now(), run = true;
      const tick = () => { const n = performance.now(); maxGap = Math.max(maxGap, n - last); last = n; if (run) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
      const t0 = performance.now();
      const r = await DJ.analysis.analyze(b, { id: 'big' });
      run = false;
      return { bpm: r.bpm, first: r.firstBeat, ms: performance.now() - t0, len: r.waveform.length, maxGap, worker: DJ.analysis.usesWorker };
    });
    ok(big.worker, 'analysis runs in a Worker');
    ok(big.ms < 5000, `6 min analysed in ${Math.round(big.ms)} ms`);
    ok(Math.abs(big.bpm - 126) <= 0.05 && Math.abs(big.first - 0.37) < 0.015, `6 min: ${big.bpm} BPM, first ${big.first}`);
    ok(big.len === 54000, `6 min waveform ${big.len} points`);
    ok(big.maxGap < 150, `UI responsive during worker analysis (longest frame gap ${Math.round(big.maxGap)} ms)`);
  } catch (e) {
    fails++;
    console.error(e);
  } finally {
    ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
    if (browser) await browser.close();
    srv.kill();
    console.log(`\n${passes} passed, ${fails} failed`);
    process.exit(fails ? 1 : 0);
  }
})();
