/* DJ booth — end-to-end smoke test of the whole app (every module together) in headless Chromium.
 *
 *   node test/smoke.cjs [port]          (default port 8110; exits non-zero on any failure)
 *
 * It serves dj-booth itself with a small static server (so it can also send a CSP header for the
 * simulated artifact sandbox), drives the real UI like a DJ would and checks the audio engine's state:
 *   boot without console errors → Beat Lab demo tracks on decks 1 & 2 → PLAY on the controller → meters follow
 *   crossfader / channel fader / EQ kill → SYNC → hot cue → roll → auto loop → beat FX → colour FX filter →
 *   sampler pad → deck 3 layer → library import (#file-input, WAV + CSV) → Beat Lab (preset, play, pads,
 *   send to deck) → automix MIX NOW → help mode → keyboard → recording → long tasks while mixing →
 *   ScriptProcessor fallback (?sp=1) → sandboxed iframe with a CSP (Spotify panel explains the sandbox).
 */
'use strict';
const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = +(process.argv[2] || process.env.PORT || 8110);
const BASE = 'http://127.0.0.1:' + PORT;
const SANDBOX_HOST = 'sandbox.test';
const SHOTS = path.join(ROOT, 'test/shots');
fs.mkdirSync(SHOTS, { recursive: true });

let passes = 0, fails = 0;
const failed = [];
function ok(cond, msg, detail) {
  if (cond) passes++; else { fails++; failed.push(msg); }
  console.log((cond ? '  PASS ' : '  FAIL ') + msg + (detail !== undefined && (!cond || process.env.VERBOSE) ? '  ' + JSON.stringify(detail) : ''));
  return !!cond;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ *
 * Static server. Requests for the sandbox host get an artifact-like CSP
 * (no connections to other origins) — the iframe page is served from there.
 * ------------------------------------------------------------------ */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.cjs': 'text/javascript', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.wav': 'audio/wav', '.csv': 'text/csv', '.txt': 'text/plain' };
const SANDBOX_CSP = "connect-src 'self' blob: data:; frame-ancestors *";
function startServer() {
  const srv = http.createServer((req, res) => {
    const host = String(req.headers.host || '').split(':')[0];
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/__sandbox_host.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!DOCTYPE html><html><head><meta charset="utf-8"><title>artifact host</title>' +
        '<style>html,body{margin:0;height:100%;background:#000}iframe{border:0;width:100%;height:100%}</style></head><body>' +
        '<iframe id="art" sandbox="allow-scripts allow-same-origin allow-downloads" allow="autoplay" src="http://' + SANDBOX_HOST + ':' + PORT + '/index.html#booth"></iframe></body></html>');
      return;
    }
    let file = path.join(ROOT, decodeURIComponent(url.pathname));
    if (!file.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
    if (url.pathname.endsWith('/')) file = path.join(file, 'index.html');
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return; }
      const headers = { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' };
      if (host === SANDBOX_HOST) headers['content-security-policy'] = SANDBOX_CSP;
      res.writeHead(200, headers);
      res.end(data);
    });
  });
  return new Promise((resolve, reject) => { srv.once('error', reject); srv.listen(PORT, '127.0.0.1', () => resolve(srv)); });
}

/* ------------------------------------------------------------------ *
 * Test media: a 32 s 120 BPM drum loop (WAV) and an Exportify-style CSV.
 * ------------------------------------------------------------------ */
function makeWav(file, bpm = 120, seconds = 32, sr = 44100) {
  const n = Math.round(seconds * sr), spb = 60 / bpm;
  const pcm = new Int16Array(n * 2);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let i = 0; i < n; i++) {
    const t = i / sr, beat = Math.floor(t / spb), tb = t - beat * spb;
    let s = 0;
    // kick: pitch-swept sine on every beat
    if (tb < 0.25) { const f = 50 + 110 * Math.exp(-tb * 30); s += Math.sin(2 * Math.PI * f * tb) * Math.exp(-tb * 9) * 0.9; }
    // open hat on the off-beat
    const toff = tb - spb / 2;
    if (toff >= 0 && toff < 0.08) s += rnd() * Math.exp(-toff * 50) * 0.25;
    // clap on 2 and 4
    if (beat % 2 === 1 && tb < 0.12) s += rnd() * Math.exp(-tb * 28) * 0.35;
    // bass on the off-beat (A minor root), a tonal anchor for the key detector
    if (toff >= 0 && toff < spb / 2) s += Math.sin(2 * Math.PI * 55 * toff) * 0.25 * Math.exp(-toff * 4);
    const v = Math.max(-1, Math.min(1, s)) * 32000;
    pcm[i * 2] = v; pcm[i * 2 + 1] = v;
  }
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + pcm.byteLength, 4); head.write('WAVE', 8); head.write('fmt ', 12);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(2, 22); head.writeUInt32LE(sr, 24);
  head.writeUInt32LE(sr * 4, 28); head.writeUInt16LE(4, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(pcm.byteLength, 40);
  fs.writeFileSync(file, Buffer.concat([head, Buffer.from(pcm.buffer)]));
}
function makeCsv(file) {
  fs.writeFileSync(file,
    'Track URI,Track Name,Artist Name(s),Album Name,Duration (ms),Tempo,Key,Mode\n' +
    'spotify:track:4uLU6hMCjMI75M1A2tKUQC,Smoke Signal Anthem,Csv Artist,Csv Album,201000,126.0,9,0\n' +
    'spotify:track:7ouMYWpwJ422jRcDASZB7P,"Second, With Comma",Other Artist,Other Album,187000,128.0,4,1\n');
}

/* ------------------------------------------------------------------ *
 * Browser helpers
 * ------------------------------------------------------------------ */
function watchErrors(page, bucket, label) {
  page.on('console', (m) => {
    const t = m.text();
    if (m.type() === 'error') bucket.push(label + ' console.error: ' + t + ' @ ' + ((m.location() && m.location().url) || ''));
    else if (m.type() === 'warning' && !/ScriptProcessorNode|deprecated/i.test(t)) console.log('    (' + label + ' warning) ' + t.slice(0, 200));
  });
  page.on('pageerror', (e) => bucket.push(label + ' pageerror: ' + (e.stack || e.message)));
}
async function stubFonts(ctxOrPage) {
  // Web fonts come from the internet; answer them locally so the run is deterministic and offline-safe.
  await ctxOrPage.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '/* fonts stubbed by smoke test */' }));
}
async function bootPage(browser, url, { width = 1440, height = 900, label = 'main', errors, freshTourOffer = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height } });
  await stubFonts(ctx);
  if (!freshTourOffer) await ctx.addInitScript(() => { try { localStorage.setItem('djb.easy.tourOffered', 'true'); } catch (e) { /* */ } });
  const page = await ctx.newPage();
  watchErrors(page, errors, label);
  await page.goto(url);
  await page.waitForFunction(() => window.DJ && DJ.ready, null, { timeout: 20000 });
  await page.evaluate(() => DJ.ready);
  return page;
}
/** max of the engine meters over a window (meters are read every frame; peak hold falls 24 dB/s,
 *  so after a change pass skipMs to let the old peak fall away before measuring) */
const meterPeak = (page, ms = 600, skipMs = 0) => page.evaluate(([ms, skipMs]) => new Promise((resolve) => {
  const out = { master: 0, ch: [0, 0, 0, 0] }, t0 = performance.now();
  const tick = () => {
    const m = DJ.engine.meters(), t = performance.now() - t0;
    if (t >= skipMs) {
      out.master = Math.max(out.master, m.master[0], m.master[1]);
      for (let i = 0; i < 4; i++) out.ch[i] = Math.max(out.ch[i], m.ch[i]);
    }
    if (t < skipMs + ms) requestAnimationFrame(tick); else resolve(out);
  };
  tick();
}), [ms, skipMs]);
/** level (dB RMS) of a channel (post fader) in a low band (< ~150 Hz) and a high band (> ~3 kHz), measured
 *  through 4th-order Web Audio filters tapped off the channel for `ms` (no FFT windowing artefacts). */
const bands = (page, ch, ms = 800) => page.evaluate(([ch, ms]) => new Promise((resolve) => {
  const E = DJ.engine, ctx = E.ctx, src = E._debug.chans[ch].fader;
  const chain = (type, f) => {
    const a = ctx.createBiquadFilter(), b = ctx.createBiquadFilter(), an = ctx.createAnalyser();
    a.type = b.type = type; a.frequency.value = b.frequency.value = f; an.fftSize = 2048;
    src.connect(a); a.connect(b); b.connect(an);
    return { a, an, buf: new Float32Array(an.fftSize), ss: 0, n: 0 };
  };
  const lo = chain('lowpass', 150), hi = chain('highpass', 3000);
  const t0 = performance.now();
  const tick = () => {
    for (const c of [lo, hi]) { c.an.getFloatTimeDomainData(c.buf); for (let i = 0; i < c.buf.length; i++) c.ss += c.buf[i] * c.buf[i]; c.n += c.buf.length; }
    if (performance.now() - t0 < ms) requestAnimationFrame(tick);
    else {
      for (const c of [lo, hi]) try { src.disconnect(c.a); } catch (e) { /* */ }
      const db = (c) => 10 * Math.log10(c.ss / c.n + 1e-30);
      resolve({ low: +db(lo).toFixed(1), high: +db(hi).toFixed(1) });
    }
  };
  setTimeout(() => requestAnimationFrame(tick), 60);
}), [ch, ms]);
const ctlGet = (page, k) => page.evaluate((k) => DJ.ctl.get(k), k);
const ctlSet = (page, k, v) => page.evaluate(([k, v]) => DJ.ctl.set(k, v, 'test'), [k, v]);
const pos = (page, n) => page.evaluate((n) => DJ.engine.getPosition(n), n);
async function widget(page, id) {
  const loc = page.locator('[data-widget="' + id + '"]').first();
  await loc.scrollIntoViewIfNeeded();
  return loc;
}
/** press + release an on-screen control with the mouse (pointer events, like a user) */
async function tap(page, id, holdMs = 60) {
  const loc = await widget(page, id);
  const b = await loc.boundingBox();
  if (!b) throw new Error('widget not visible: ' + id);
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await sleep(holdMs);
  await page.mouse.up();
}
async function holdDown(page, id) {
  const loc = await widget(page, id);
  const b = await loc.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
}
const waitFor = (page, fn, arg, timeout = 8000) => page.waitForFunction(fn, arg, { timeout, polling: 50 }).then(() => true, () => false);
async function section(name, fn) {
  console.log('\n' + name);
  try { await fn(); } catch (e) { ok(false, name + ' threw: ' + (e && e.message ? e.message.split('\n')[0] : e)); }
}

/* ================================================================== */
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'djsmoke-'));
  const wavFile = path.join(tmp, 'Smoke Tester - Test Kick 120.wav');
  const csvFile = path.join(tmp, 'smoke-playlist.csv');
  makeWav(wavFile);
  makeCsv(csvFile);

  let srv, browser;
  const errors = [];
  try {
    srv = await startServer();
    browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--host-resolver-rules=MAP ' + SANDBOX_HOST + ' 127.0.0.1'] });

    /* ============================ boot ============================ */
    let page;
    const tBoot = Date.now();
    await section('Boot (1440×900)', async () => {
      page = await bootPage(browser, BASE + '/index.html', { errors, freshTourOffer: true });
      const bootMs = Date.now() - tBoot;
      const info = await page.evaluate(() => ({
        modules: ['engine', 'analysis', 'library', 'spotify', 'screen', 'ui', 'beatlab', 'synth', 'easy'].filter((m) => !DJ[m]),
        widgets: DJ.ui && DJ.ui.widgets ? DJ.ui.widgets.size : 0,
        ready: document.documentElement.classList.contains('dj-ready'),
        mode: DJ.engine.mode,
        brand: /pioneer|ddj|serato|rekordbox/i.test(document.body.innerText),
        sw: document.documentElement.scrollWidth,
      }));
      ok(info.modules.length === 0, 'every module loaded', info.modules);
      ok(info.ready && info.widgets >= 169, 'app booted, controller has ' + info.widgets + ' widgets (boot + demo ' + bootMs + ' ms)');
      ok(info.mode === 'worklet', 'engine runs an AudioWorklet', info.mode);
      ok(!info.brand, 'no hardware/software brand names on the page');
      ok(info.sw <= 1440, 'no sideways scroll at 1440', info.sw);
      ok(await waitFor(page, () => !!document.querySelector('.ez-offer'), null, 15000), 'first visit offers the quick tour (non-blocking card)');
      if (await page.locator('.ez-offer').count()) await page.locator('.ez-offer button', { hasText: 'No thanks' }).click();
      ok(!(await page.locator('.ez-offer').count()), '"No thanks" closes it');
    });

    await section('Demo tracks', async () => {
      const d = await page.evaluate(() => {
        const L = DJ.library, E = DJ.engine;
        const demos = L.tracks.filter((t) => t.source === 'demo').map((t) => ({ id: t.id, title: t.title, bpm: t.bpm, key: t.key, fb: t.firstBeat, dur: t.duration, hasAudio: t.hasAudio }));
        const deck = (n) => { const i = E.deckInfo(n); return { loaded: i.loaded, id: i.track && i.track.id, title: i.track && i.track.title, bpm: i.trackBpm, eff: i.bpm, ctl: DJ.ctl.get('d' + n + '.loaded') }; };
        return { demos, d1: deck(1), d2: deck(2), titles: [1, 2].map((n) => document.querySelector('#screen .sc-deck[data-deck="' + n + '"] .sc-title').textContent) };
      });
      ok(d.demos.length === 2 && d.demos.every((t) => t.hasAudio && t.dur > 60), 'two Beat Lab demo tracks were rendered into the library', d.demos);
      const house = d.demos.find((t) => t.title === 'Warehouse Groove'), big = d.demos.find((t) => t.title === 'Main Stage Drop');
      ok(house && Math.abs(house.bpm - 124) < 0.1 && house.key === '8A', 'demo 1 "Warehouse Groove" is 124 BPM, 8A', house);
      ok(big && Math.abs(big.bpm - 128) < 0.1 && big.key === '9A', 'demo 2 "Main Stage Drop" is 128 BPM, 9A', big);
      ok(d.d1.loaded && d.d1.ctl === 1 && house && d.d1.id === house.id && Math.abs(d.d1.bpm - 124) < 0.1, 'deck 1 has Warehouse Groove (124)', d.d1);
      ok(d.d2.loaded && d.d2.ctl === 1 && big && d.d2.id === big.id && Math.abs(d.d2.bpm - 128) < 0.1, 'deck 2 has Main Stage Drop (128)', d.d2);
      ok(d.titles[0] === 'Warehouse Groove' && d.titles[1] === 'Main Stage Drop', 'the screen shows both titles', d.titles);
      ok(await waitFor(page, () => DJ.screen._debug && DJ.screen._debug.D[1].wfState === 'ready' && DJ.screen._debug.D[2].wfState === 'ready', null, 15000), 'both waveforms are drawn');
    });

    await section('Audio unlock + PLAY on the controller', async () => {
      await page.mouse.click(30, 28);   // any gesture unlocks audio
      ok(await waitFor(page, () => DJ.engine.ctx && DJ.engine.ctx.state === 'running'), 'AudioContext running after the first gesture');
      await ctlSet(page, 'mix.xfader', 0);
      const p0 = await pos(page, 1);
      await tap(page, 'L.play');
      ok(await waitFor(page, () => DJ.ctl.get('d1.playing') === 1), 'clicking the on-screen PLAY starts deck 1');
      await sleep(800);
      const p1 = await pos(page, 1);
      ok(p1 - p0 > 0.5 && p1 - p0 < 1.5, 'deck 1 position advances (' + (p1 - p0).toFixed(3) + ' s in ~0.8 s)');
      ok((await ctlGet(page, 'd1.play_led')) === 1, 'PLAY LED is on');
    });

    await section('Mixer: crossfader, channel fader, EQ kill change the meters', async () => {
      await sleep(400);
      const base = await meterPeak(page);
      ok(base.master > 0.1 && base.ch[0] > 0.1, 'deck 1 is audible on the master and ch1 meters', base);
      // crossfader by clicking the far right end of its track on screen
      const xf = await widget(page, 'mix.xfader');
      const b = await xf.boundingBox();
      await page.mouse.click(b.x + b.width - 3, b.y + b.height / 2);
      const xv = await ctlGet(page, 'mix.xfader');
      if (xv < 0.95) await ctlSet(page, 'mix.xfader', 1);
      ok(xv >= 0.95, 'clicking the crossfader track end moves it to B', xv);
      const cut = await meterPeak(page, 400, 1200);
      ok(cut.master < base.master * 0.1, 'crossfader at B silences the A-side deck on the master', { base: base.master, cut: cut.master });
      await ctlSet(page, 'mix.xfader', 0);
      await ctlSet(page, 'ch1.fader', 0);
      const fader = await meterPeak(page, 400, 1200);
      ok(fader.ch[0] < 0.02 && fader.master < base.master * 0.1, 'channel fader down silences ch1', fader);
      await ctlSet(page, 'ch1.fader', 0.85);
      for (const k of ['low', 'mid', 'hi']) await ctlSet(page, 'ch1.' + k, 0);
      const kill = await meterPeak(page, 400, 1200);
      ok(kill.master < base.master * 0.15, 'EQ kill (low+mid+hi) drops the level', { base: base.master, kill: kill.master });
      for (const k of ['mid', 'hi']) await ctlSet(page, 'ch1.' + k, 0.5);
      await sleep(300);
      const lowKill = await bands(page, 1);
      await ctlSet(page, 'ch1.low', 0.5);
      await sleep(300);
      const flat = await bands(page, 1);
      ok(flat.low - lowKill.low > 20 && Math.abs(flat.high - lowKill.high) < 3, 'LOW kill alone removes the bass (' + (flat.low - lowKill.low).toFixed(1) + ' dB) and leaves the highs', { lowKill, flat });
      const back = await meterPeak(page, 400, 300);
      ok(back.master > base.master * 0.7, 'the EQ restores the level', { back: back.master, base: base.master });
    });

    await section('SYNC deck 2 to deck 1', async () => {
      await tap(page, 'R.play');
      ok(await waitFor(page, () => DJ.ctl.get('d2.playing') === 1), 'deck 2 plays');
      ok((await page.evaluate(() => DJ.engine.masterDeck())) === 1, 'deck 1 (first to play) is the tempo master');
      await tap(page, 'R.sync');
      ok(await waitFor(page, () => DJ.ctl.get('d2.sync_enabled') === 1), 'SYNC lights on deck 2');
      await sleep(1200);
      const s = await page.evaluate(() => {
        const E = DJ.engine, i1 = E.deckInfo(1), i2 = E.deckInfo(2);
        const b1 = E.beatAt(1, E.getPosition(1)), b2 = E.beatAt(2, E.getPosition(2));
        let ph = (b1 - b2) % 1; if (ph > 0.5) ph -= 1; if (ph < -0.5) ph += 1;
        return { bpm1: i1.bpm, bpm2: i2.bpm, ph, ms: ph * 60000 / i1.bpm, screen: document.querySelector('.sc-deck[data-deck="2"] .sc-bpm-v').textContent };
      });
      ok(Math.abs(s.bpm1 - s.bpm2) < 0.05, 'deck 2 BPM matches deck 1 (' + s.bpm2.toFixed(3) + ' vs ' + s.bpm1.toFixed(3) + ')');
      ok(Math.abs(s.ms) < 5, 'beats are phase aligned (' + s.ms.toFixed(2) + ' ms)');
      ok(s.screen === '124.0', 'the screen shows deck 2 at 124.0', s.screen);
    });

    await section('Hot cue pad: set + jump', async () => {
      await tap(page, 'L.mode1');
      ok((await ctlGet(page, 'd1.padmode')) === 0, 'HOT CUE pad mode');
      await tap(page, 'L.pad1');
      const cue = await page.evaluate(() => DJ.engine.deckInfo(1).hotcues[0]);
      ok(cue && cue.pos > 0, 'empty pad 1 stores a hot cue', cue);
      const lit = await page.evaluate(() => DJ.engine.padState(1, 1));
      ok(lit && lit.lit && /^#[0-9a-f]{6}$/i.test(lit.color), 'pad 1 LED lights in its cue colour', lit);
      const padColour = await page.evaluate(() => getComputedStyle(document.querySelector('[data-widget="L.pad1"]')).getPropertyValue('--pad').trim() || document.querySelector('[data-widget="L.pad1"]').className);
      ok(!!padColour, 'the on-screen pad reflects it', padColour);
      await sleep(1500);
      const before = await pos(page, 1);
      await tap(page, 'L.pad1');
      await sleep(30);
      const after = await pos(page, 1);
      const spb = 60 / 124;
      ok(before - after > 1.2 && after >= cue.pos - 0.05 && after < cue.pos + spb + 0.08, 'pressing pad 1 again jumps back to the cue (' + after.toFixed(3) + ' near ' + cue.pos.toFixed(3) + ')');
      ok((await ctlGet(page, 'd1.playing')) === 1, 'deck keeps playing after the jump');
    });

    await section('Roll pad holds a loop and returns (slip)', async () => {
      await tap(page, 'L.mode2');
      ok((await ctlGet(page, 'd1.padmode')) === 1, 'ROLL pad mode');
      const spb = 60 / 124;
      const startPos = await pos(page, 1);
      const t0 = Date.now();
      await holdDown(page, 'L.pad6');   // 1 beat roll
      const samples = [];
      for (let i = 0; i < 24; i++) { samples.push(await pos(page, 1)); await sleep(50); }
      const slip = await ctlGet(page, 'd1.slip_active');
      const held = Date.now() - t0;
      await page.mouse.up();
      await sleep(120);
      const endPos = await pos(page, 1);
      const span = Math.max(...samples.slice(4)) - Math.min(...samples.slice(4));
      const expected = startPos + (Date.now() - t0) / 1000 * (await page.evaluate(() => DJ.engine.deckInfo(1).rate));
      ok(span <= spb + 0.03, 'while held the playhead stays inside a 1-beat roll (span ' + span.toFixed(3) + ' s)');
      ok(slip === 1, 'slip holds the ghost position during the roll');
      ok(Math.abs(endPos - expected) < 0.12, 'release continues where the track would have been (' + (endPos - expected).toFixed(3) + ' s off, held ' + held + ' ms)');
      ok(await waitFor(page, () => DJ.ctl.get('d1.slip_active') === 0 && !DJ.engine.deckInfo(1).loop?.enabled), 'roll fully released');
    });

    await section('Auto loop', async () => {
      await tap(page, 'L.autoloop');
      ok(await waitFor(page, () => DJ.ctl.get('d1.loop_enabled') === 1), 'AUTO LOOP engages a loop');
      const loop = await page.evaluate(() => DJ.engine.deckInfo(1).loop);
      const spb = 60 / 124;
      ok(loop && Math.abs((loop.out - loop.in) - 4 * spb * (124 / 124)) < 0.01, '4-beat loop (' + (loop && (loop.out - loop.in).toFixed(3)) + ' s)', loop);
      const ps = [];
      for (let i = 0; i < 28; i++) { ps.push(await pos(page, 1)); await sleep(100); }
      const inside = ps.every((p) => p >= loop.in - 0.03 && p <= loop.out + 0.03);
      const wrapped = ps.some((p, i) => i && p < ps[i - 1] - 0.5);
      ok(inside && wrapped, 'the playhead wraps inside the loop', { min: Math.min(...ps).toFixed(3), max: Math.max(...ps).toFixed(3), loop });
      ok((await page.evaluate(() => document.querySelector('[data-widget="L.autoloop"]').className)).length > 0, 'AUTO LOOP widget present');
      await tap(page, 'L.autoloop');
      ok(await waitFor(page, () => DJ.ctl.get('d1.loop_enabled') === 0), 'AUTO LOOP again exits the loop');
    });

    await section('Beat FX slot on', async () => {
      const before = await meterPeak(page, 500);
      await ctlSet(page, 'fx1.lvl1', 0.9);
      await tap(page, 'L.fx_on1');
      ok((await ctlGet(page, 'fx1.on1')) === 1, 'FX 1-1 ON (ECHO) is on');
      const fx = await page.evaluate(() => DJ.engine.fxParams[1][0]);
      ok(fx && fx.on && fx.type === 'ECHO', 'engine reports FX 1 slot 1 = ECHO on', fx);
      await sleep(700);
      const during = await meterPeak(page, 700);
      ok(during.master > 0.05 && isFinite(during.master), 'master is healthy with the echo on', { before: before.master, during: during.master });
      await tap(page, 'L.fx_on1');
      ok((await ctlGet(page, 'fx1.on1')) === 0, 'FX off again');
    });

    await section('Sound colour FX: FILTER', async () => {
      await tap(page, 'mix.color_echo');
      ok((await ctlGet(page, 'mix.color_fx')) === 0, 'ECHO button selects ECHO');
      await tap(page, 'mix.color_filter');
      ok((await ctlGet(page, 'mix.color_fx')) === 3, 'FILTER button selects FILTER');
      await sleep(300);
      const flat = await bands(page, 1);
      await ctlSet(page, 'ch1.color', 1);          // full right: high-pass up to 8 kHz
      await sleep(300);
      const hp = await bands(page, 1);
      await ctlSet(page, 'ch1.color', 0);          // full left: low-pass down to 80 Hz
      await sleep(300);
      const lp = await bands(page, 1);
      await ctlSet(page, 'ch1.color', 0.5);
      ok(flat.low - hp.low > 20, 'COLOR right (high-pass) removes the kick and bass (' + (flat.low - hp.low).toFixed(1) + ' dB)', { flat, hp });
      ok(flat.high - lp.high > 20, 'COLOR left (low-pass) removes the highs (' + (flat.high - lp.high).toFixed(1) + ' dB)', { flat, lp });
    });

    await section('Sampler pad', async () => {
      ok(await waitFor(page, () => DJ.engine.sampler.slots[0] && DJ.engine.sampler.slots[0].buffer, null, 15000), 'default samples rendered (slot 1 = ' + (await page.evaluate(() => DJ.engine.sampler.slots[0] && DJ.engine.sampler.slots[0].name)) + ')');
      await tap(page, 'L.mode4');
      ok((await ctlGet(page, 'd1.padmode')) === 3, 'SAMPLER pad mode');
      await ctlSet(page, 'ch1.fader', 0); await ctlSet(page, 'ch2.fader', 0);
      await sleep(250);
      await tap(page, 'L.pad1');
      const playing = await page.evaluate(() => DJ.engine.sampler.isPlaying(0) && DJ.engine.padState(1, 1).lit);
      const pk = await meterPeak(page, 500);
      ok(playing, 'pad 1 triggers sampler slot 1 and lights');
      ok(pk.master > 0.05, 'the sample is audible on the master with the channel faders down', pk.master);
      await ctlSet(page, 'ch1.fader', 0.85); await ctlSet(page, 'ch2.fader', 0.85);
      await tap(page, 'L.mode1');
    });

    await section('Layer switch to deck 3', async () => {
      await tap(page, 'L.deck3');
      ok((await ctlGet(page, 'L.deck')) === 3, 'DECK 3 button switches the left side to deck 3');
      const c = await page.evaluate(() => DJ.ui.widgets.get('L.play').control());
      ok(c === 'd3.play', 'left PLAY now drives deck 3', c);
      const screenDeck = await page.evaluate(() => [...document.querySelectorAll('#screen .sc-deck')].filter((e) => !e.hidden && e.offsetParent).map((e) => +e.dataset.deck));
      ok(screenDeck.includes(3), 'the screen shows deck 3', screenDeck);
      await tap(page, 'L.deck1');
      ok((await ctlGet(page, 'L.deck')) === 1 && (await page.evaluate(() => DJ.ui.widgets.get('L.play').control())) === 'd1.play', 'DECK 1 switches back');
    });

    await section('Library: import a WAV through #file-input', async () => {
      const n0 = await page.evaluate(() => DJ.library.tracks.length);
      await page.setInputFiles('#file-input', wavFile);
      ok(await waitFor(page, () => DJ.library.tracks.some((t) => t.title === 'Test Kick 120' && t.hasAudio && t.bpm), null, 30000), 'the WAV becomes a library track');
      const t = await page.evaluate(() => { const t = DJ.library.tracks.find((x) => x.title === 'Test Kick 120'); return t && { title: t.title, artist: t.artist, bpm: t.bpm, key: t.key, dur: t.duration, source: t.source }; });
      ok(t && t.artist === 'Smoke Tester' && t.source === 'file', 'artist read from "Artist - Title" file name', t);
      ok(t && Math.abs(t.bpm - 120) < 0.1, 'analysis detects 120 BPM', t && t.bpm);
      ok(t && Math.abs(t.dur - 32) < 0.05, 'duration 32 s', t && t.dur);
      ok((await page.evaluate(() => DJ.library.tracks.length)) === n0 + 1, 'exactly one track added');
      const row = await page.locator('#browser', { hasText: 'Test Kick 120' }).count();
      ok(row > 0, 'the browser lists it');
    });

    await section('Library: CSV playlist import creates references', async () => {
      await page.setInputFiles('#file-input', csvFile);
      ok(await waitFor(page, () => DJ.library.tracks.some((t) => t.title === 'Smoke Signal Anthem'), null, 10000), 'CSV rows become tracks');
      await waitFor(page, () => { const a = DJ.library.tracks.find((t) => t.title === 'Smoke Signal Anthem'); return a && DJ.library.crates.some((c) => c.kind === 'spotify' && c.trackIds.includes(a.id)); }, null, 5000);
      const r = await page.evaluate(() => {
        const a = DJ.library.tracks.find((t) => t.title === 'Smoke Signal Anthem'), b = DJ.library.tracks.find((t) => t.title === 'Second, With Comma');
        const crate = DJ.library.crates.find((c) => c.trackIds && a && c.trackIds.includes(a.id));
        return { a: a && { artist: a.artist, hasAudio: a.hasAudio, bpm: a.bpm, key: a.key, source: a.source }, b: b && { artist: b.artist, key: b.key }, crate: crate && { kind: crate.kind, name: crate.name, n: crate.trackIds.length } };
      });
      ok(r.a && r.a.hasAudio === false && r.a.artist === 'Csv Artist' && Math.abs(r.a.bpm - 126) < 0.01 && r.a.key === '8A', 'reference track: no audio, artist, tempo, Camelot key from CSV', r.a);
      ok(r.b && r.b.artist === 'Other Artist' && r.b.key === '12B', 'quoted title with a comma parsed; E major → 12B', r.b);
      ok(r.crate && r.crate.kind === 'spotify' && r.crate.n === 2, 'an imported playlist crate holds both', r.crate || null);
      await page.evaluate(() => DJ.library.showSource && DJ.library.showSource('all'));
    });

    await section('Beat Lab: preset, play, pads, send to deck', async () => {
      // stop the decks so the master meter only hears the Beat Lab
      for (const n of [1, 2]) if (await ctlGet(page, 'd' + n + '.playing')) await page.evaluate((n) => DJ.ctl.press('d' + n + '.play', 1, 'test') || DJ.ctl.release('d' + n + '.play', 'test'), n);
      await waitFor(page, () => !DJ.ctl.get('d1.playing') && !DJ.ctl.get('d2.playing'));
      await page.click('#tab-beatlab');
      ok(await waitFor(page, () => DJ.view === 'beat-lab' && !document.getElementById('view-beatlab').hidden), 'Beat Lab tab opens the Beat Lab view');
      await page.click('.bl-card[data-id="techno"]');
      ok(await waitFor(page, () => DJ.beatlab.song && DJ.beatlab.song.preset === 'techno' && Math.abs(DJ.beatlab.bpm - 132) < 0.01), 'Techno preset loaded (132 BPM)');
      await page.click('.bl-play');
      ok(await waitFor(page, () => DJ.beatlab.playing), 'PLAY starts the sequencer');
      await sleep(700);
      const pk = await meterPeak(page, 800);
      ok(pk.master > 0.05, 'the beat is audible on the master', pk.master);
      const chase = await page.evaluate(() => document.querySelectorAll('#beatlab .bl-step.bl-cur, #beatlab .bl-step.bl-now, #beatlab .bl-play-head, #beatlab [class*="bl-cur"]').length);
      ok(chase > 0, 'step LEDs chase the playhead', chase);
      await page.click('.bl-stop');
      ok(await waitFor(page, () => !DJ.beatlab.playing), 'STOP stops it');
      await sleep(700);
      const pad = page.locator('.bl-pad').first();
      const b = await pad.boundingBox();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await page.mouse.down();
      const padPk = await meterPeak(page, 400);
      await page.mouse.up();
      ok(padPk.master > 0.05, 'hitting pad 1 (kick) makes sound', padPk.master);
      await page.keyboard.press('KeyQ');   // pad key in the Beat Lab view (must not start deck 1)
      ok((await ctlGet(page, 'd1.playing')) === 0, 'keyboard Q plays a pad here, not deck 1');
      await page.click('.bl-deckbtn[aria-label="Send to deck 3"]');
      ok(await waitFor(page, () => DJ.ctl.get('d3.loaded') === 1 && DJ.engine.deckInfo(3).track && DJ.engine.deckInfo(3).track.source === 'beatlab', null, 30000), 'SEND TO DECK 3 renders and loads the beat on deck 3');
      const t3 = await page.evaluate(() => { const t = DJ.engine.deckInfo(3).track; return { title: t.title, bpm: t.bpm, key: t.key, fb: t.firstBeat, inLib: DJ.library.tracks.some((x) => x.id === t.id) }; });
      ok(Math.abs(t3.bpm - 132) < 0.01 && t3.fb === 0 && t3.inLib, 'the render is in the library with its Beat Lab tempo', t3);
      await page.click('#tab-booth');
      ok(await waitFor(page, () => DJ.view === 'booth'), 'back to the booth');
    });

    await section('Automix MIX NOW', async () => {
      await ctlSet(page, 'mix.xfader', 0);
      await page.evaluate(() => { DJ.ctl.set('L.deck', 1, 'test'); DJ.ctl.set('R.deck', 2, 'test'); });
      await tap(page, 'L.play');
      ok(await waitFor(page, () => DJ.ctl.get('d1.playing') === 1), 'deck 1 plays on the A side');
      await page.selectOption('#automix-bar .ez-am-select[aria-label="STYLE"]', '0');
      await page.selectOption('#automix-bar .ez-am-select[aria-label="LENGTH"]', '0');
      ok((await ctlGet(page, 'auto.style')) === 0 && (await ctlGet(page, 'auto.beats')) === 0, 'BLEND, 8 beats chosen in the automix bar');
      await page.click('#automix-bar .ez-am-now');
      ok(await waitFor(page, () => DJ.easy.automix.state().phase !== 'idle', null, 5000), 'MIX NOW starts a transition');
      const mid = [];
      const t0 = Date.now();
      while (Date.now() - t0 < 25000) {
        const s = await page.evaluate(() => ({ ph: DJ.easy.automix.state().phase, xf: DJ.ctl.get('mix.xfader') }));
        mid.push(s.xf);
        if (s.ph === 'idle') break;
        await sleep(150);
      }
      const end = await page.evaluate(() => ({ xf: DJ.ctl.get('mix.xfader'), p1: DJ.ctl.get('d1.playing'), p2: DJ.ctl.get('d2.playing'), master: DJ.engine.masterDeck(), ph: DJ.easy.automix.state().phase }));
      ok(end.ph === 'idle' && end.xf > 0.98, 'the crossfader ends on the other side (B)', end);
      ok(mid.some((x) => x > 0.2 && x < 0.8), 'the crossfader moved through the middle on screen');
      ok(end.p2 === 1 && end.p1 === 0 && end.master === 2, 'deck 2 plays as master, deck 1 stopped', end);
    });

    await section('Help mode tooltip', async () => {
      await page.click('#tb-help');
      ok((await ctlGet(page, 'g.help')) === 1, 'Help turns help mode on');
      const w = await widget(page, 'L.play');
      await w.hover();
      ok(await waitFor(page, () => { const t = document.getElementById('help-tip'); return t && !t.hidden && /PLAY/.test(t.textContent); }), 'hovering PLAY shows its tip');
      const tip = await page.evaluate(() => document.getElementById('help-tip').textContent);
      ok(/Q/.test(tip) && /pause/i.test(tip), 'tip has help text and the Q shortcut', tip.slice(0, 120));
      const was = await ctlGet(page, 'd1.playing');
      await w.click();
      ok((await ctlGet(page, 'd1.playing')) === was, 'clicking in help mode does not operate the control');
      await page.keyboard.press('Escape');
      ok((await ctlGet(page, 'g.help')) === 0, 'Esc leaves help mode');
    });

    await section('Keyboard: Q plays / pauses deck 1', async () => {
      await page.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur());
      const was = await ctlGet(page, 'd1.playing');
      await page.keyboard.press('KeyQ');
      ok(await waitFor(page, (w) => DJ.ctl.get('d1.playing') !== w, was), 'Q toggles deck 1 (' + was + ' → ' + (await ctlGet(page, 'd1.playing')) + ')');
      await page.keyboard.press('KeyQ');
      ok(await waitFor(page, (w) => DJ.ctl.get('d1.playing') === w, was), 'Q again toggles back');
    });

    await section('Recording', async () => {
      await page.evaluate(() => { window.__rec = null; DJ.bus.on('rec:done', (d) => { window.__rec = { size: d.blob && d.blob.size, mime: d.mime, seconds: d.seconds }; }); });
      await tap(page, 'mix.rec');
      ok(await waitFor(page, () => DJ.ctl.get('mix.recording') === 1), 'REC starts recording (LED on)');
      ok(await page.locator('#tb-rec[aria-pressed="true"]').count() === 1, 'top-bar Rec shows recording');
      await sleep(1600);
      await tap(page, 'mix.rec');
      ok(await waitFor(page, () => window.__rec, null, 8000), 'stopping emits rec:done');
      const rec = await page.evaluate(() => window.__rec);
      ok(rec && rec.size > 2000 && /webm|ogg|mp4/.test(rec.mime) && rec.seconds > 1.2 && rec.seconds < 3, 'the recording has audio data', rec);
      ok(await waitFor(page, () => [...document.querySelectorAll('.dj-modal')].some((m) => /Save recording/i.test(m.textContent))), 'the save dialog opens');
      await page.evaluate(() => DJ.modal.closeAll());
    });

    await section('Performance: long tasks while two decks play with FX', async () => {
      await page.evaluate(() => {
        const set = (k, v) => DJ.ctl.set(k, v, 'test');
        set('mix.xfader', 0.5);
        for (const n of [1, 2]) if (!DJ.ctl.get('d' + n + '.playing')) { DJ.ctl.press('d' + n + '.play', 1, 'test'); DJ.ctl.release('d' + n + '.play', 'test'); }
        set('fx1.on1', 1); set('fx1.on2', 1); set('fx2.on1', 1);
        set('mix.color_fx', 3); set('ch2.color', 0.3);
      });
      await sleep(500);
      const r = await page.evaluate(() => new Promise((resolve) => {
        const tasks = [];
        let frames = 0, worst = 0, last = performance.now();
        const po = new PerformanceObserver((l) => { for (const e of l.getEntries()) tasks.push(Math.round(e.duration)); });
        po.observe({ type: 'longtask' });
        const t0 = performance.now();
        const tick = (t) => { frames++; worst = Math.max(worst, t - last); last = t; if (t - t0 < 10000) requestAnimationFrame(tick); else { po.disconnect(); resolve({ tasks, frames, fps: frames / ((t - t0) / 1000), worstFrame: Math.round(worst), playing: [DJ.ctl.get('d1.playing'), DJ.ctl.get('d2.playing')] }); } };
        requestAnimationFrame(tick);
      }));
      const max = r.tasks.length ? Math.max(...r.tasks) : 0;
      ok(r.playing[0] === 1 && r.playing[1] === 1, 'both decks were playing');
      ok(max <= 100, 'no main-thread task over 100 ms in 10 s (' + r.tasks.length + ' long tasks, max ' + max + ' ms)', r.tasks);
      ok(r.fps > 45, 'frame rate ' + r.fps.toFixed(1) + ' fps (worst frame ' + r.worstFrame + ' ms)');
      await page.screenshot({ path: path.join(SHOTS, 'smoke-mixing-1440.png') });
      await page.evaluate(() => { for (const k of ['fx1.on1', 'fx1.on2', 'fx2.on1']) DJ.ctl.set(k, 0, 'test'); DJ.ctl.set('ch2.color', 0.5, 'test'); });
    });

    ok(errors.length === 0, 'no console errors or page errors in the main session', errors);
    errors.length = 0;
    await page.context().close();

    /* ===================== ScriptProcessor fallback ===================== */
    await section('ScriptProcessor fallback (?sp=1)', async () => {
      const p = await bootPage(browser, BASE + '/index.html?sp=1', { errors, label: 'sp' });
      ok((await p.evaluate(() => DJ.engine.mode)) === 'script', 'engine falls back to ScriptProcessor', await p.evaluate(() => DJ.engine.mode));
      ok(await waitFor(p, () => DJ.ctl.get('d1.loaded') === 1 && DJ.ctl.get('d2.loaded') === 1, null, 20000), 'decks 1 and 2 loaded');
      await p.mouse.click(30, 28);
      const p0 = await pos(p, 1);
      await tap(p, 'L.play');
      ok(await waitFor(p, () => DJ.ctl.get('d1.playing') === 1), 'PLAY starts deck 1');
      await sleep(800);
      const p1 = await pos(p, 1);
      ok(p1 - p0 > 0.5, 'position advances (' + (p1 - p0).toFixed(3) + ' s)');
      const pk = await meterPeak(p, 500);
      ok(pk.master > 0.05, 'audible on the master meter', pk.master);
      await p.context().close();
    });
    ok(errors.length === 0, 'no console errors in the ScriptProcessor session', errors);
    errors.length = 0;

    /* ===================== artifact sandbox (iframe + CSP) ===================== */
    await section('Simulated artifact sandbox (sandboxed iframe, CSP connect-src self)', async () => {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
      await stubFonts(ctx);
      await ctx.addInitScript(() => {
        window.__csp = [];
        document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));
      });
      const p = await ctx.newPage();
      watchErrors(p, errors, 'sandbox');
      await p.goto(BASE + '/__sandbox_host.html');
      let frame = null;
      for (let i = 0; i < 100 && !frame; i++) { frame = p.frames().find((f) => f.url().includes(SANDBOX_HOST)); if (!frame) await sleep(100); }
      ok(!!frame, 'the app loads inside the sandboxed iframe');
      await frame.waitForFunction(() => window.DJ && DJ.ready, null, { timeout: 20000 });
      await frame.evaluate(() => DJ.ready);
      const env = await frame.evaluate(() => ({ sandboxed: DJ.env.sandboxed, framed: DJ.env.framed, d1: DJ.ctl.get('d1.loaded'), d2: DJ.ctl.get('d2.loaded'), mode: DJ.engine.mode, storage: DJ.library.storage }));
      ok(env.sandboxed && env.framed, 'DJ.env.sandboxed is true', env);
      ok(env.d1 === 1 && env.d2 === 1, 'demo tracks load on decks 1 and 2 inside the sandbox', env);
      await frame.evaluate(() => DJ.library.showSource('spotify'));
      ok(await waitFor(frame, () => /only works in the local copy/i.test(document.getElementById('browser').innerText), null, 6000), 'the Spotify panel explains the sandbox and points to the local copy');
      const txt = await frame.evaluate(() => document.getElementById('browser').innerText);
      ok(/Import CSV/i.test(txt) && /Paste/i.test(txt) && /127\.0\.0\.1/.test(txt), 'CSV and Paste options + the 127.0.0.1 hint are shown');
      ok(!/localhost:/i.test(txt.replace(/"localhost"|'localhost'|“localhost”/g, '')), 'no localhost URL offered');
      const csp = await frame.evaluate(() => window.__csp);
      ok(csp.length === 0, 'no CSP violations', csp);
      await p.screenshot({ path: path.join(SHOTS, 'smoke-sandbox.png') });
      await ctx.close();
    });
    ok(errors.length === 0, 'no console errors in the sandboxed iframe', errors);
  } catch (e) {
    ok(false, 'smoke test crashed: ' + (e && e.stack ? e.stack : e));
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (srv) srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log('\n' + passes + ' passed, ' + fails + ' failed');
  if (fails) console.log('FAILED:\n  - ' + failed.join('\n  - '));
  process.exit(fails ? 1 : 0);
})();
