/* Screen tests (SPEC §10) in headless Chromium. Run: node test/screen/screen.cjs
 * Phase A: real screen + analysis, test-only stub engine/library (engine.js and controller blocked) — layout,
 *          text, badges, key colouring, phase meter, phrase counter, overview seek, zoom, drops, empty states,
 *          frame cost, screenshots at 1440×900 and 390×844 (+ 4-deck view).
 * Phase B: the real engine (+ controller) with a stub library — load, play, scroll, needle seek while playing,
 *          waveform fallback through DJ.analysis, drag-to-move while paused. */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');
const http = require('http');

const ROOT = path.resolve(__dirname, '../..');
const PORT = 8104;
const BASE = 'http://127.0.0.1:' + PORT;
const SHOTS = path.join(ROOT, 'test/shots');
let fails = 0, passes = 0;
const ok = (c, msg) => { if (c) passes++; else fails++; console.log((c ? '  PASS ' : '  FAIL ') + msg); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOT_YET = /src\/(library|spotify|beatlab|easy)\.(js|css)$/;

function waitServer() {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tryIt = () => http.get(BASE + '/index.html', (r) => { r.resume(); resolve(); }).on('error', () => (Date.now() - t0 > 8000 ? reject(new Error('server')) : setTimeout(tryIt, 150)));
    tryIt();
  });
}

async function openPage(browser, { width, height, block, errors, scale = 1 }) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text(), url = (m.location() && m.location().url) || '';
    if (/Failed to load resource/.test(t) && (NOT_YET.test(url) || (block && block.test(url)) || /fonts\.(googleapis|gstatic)\.com/.test(url))) return;   // modules not written yet / blocked by the test
    errors.push(t + (url ? ' @ ' + url : ''));
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  // The screen is tested against its stub library, so the real library/spotify (and the Beat Lab and Easy
  // modules, which would render demo tracks into it) are always answered with 404.
  await page.route(NOT_YET, (r) => r.fulfill({ status: 404, contentType: 'text/plain', body: '' }));
  if (block) await page.route(block, (r) => r.fulfill({ status: 404, contentType: 'text/plain', body: '' }));
  await page.addInitScript({ path: path.join(__dirname, 'signals.js') });
  await page.addInitScript({ path: path.join(__dirname, 'stub.js') });
  await page.addInitScript(() => { try { localStorage.clear(); } catch (e) { /* */ } });
  await page.goto(BASE + '/index.html#booth');
  await page.waitForFunction(() => window.DJ && DJ.screen && document.querySelector('.sc-root'), null, { timeout: 15000 });
  await page.evaluate(() => DJ.ready);
  return page;
}

/** Phase A setup: two songs on decks 1 and 2 of the stub engine, both playing in sync. */
async function setupStub(page) {
  await page.evaluate(async () => {
    const T = window.__T;
    const mk = (id, bpm, first, bars, prog, meta) => {
      T.bufs[id] = SIG.song(bpm, first, bars, prog);
      T.tracks[id] = Object.assign({ id, bpm, firstBeat: first, hasAudio: true, cues: new Array(8).fill(null) }, meta);
      DJ.library.tracks.push(T.tracks[id]);
    };
    mk('a', 126, 0.21, 64, [['A', 'min'], ['F', 'maj'], ['C', 'maj'], ['G', 'maj']], { title: 'Midnight Warehouse <img src=x onerror="window.__xss=1">', artist: 'Kolt & The Low End', key: '8A', keyName: 'Am' });
    mk('b', 128, 0.05, 64, [['E', 'min'], ['C', 'maj'], ['G', 'maj'], ['D', 'maj']], { title: 'Main Stage Drop', artist: 'Beat Lab demo', key: '9A', keyName: 'Em' });
    await DJ.engine.loadTrack(1, T.tracks.a);
    await DJ.engine.loadTrack(2, T.tracks.b);
    const E = DJ.engine, bA = 60 / 126, bB = 60 / 128;
    // deck 1: master at 126, hot cues, a loop set (not active); deck 2 synced to 126 (rate 126/128), same phase
    const cues = [0.21 + 16 * bA, 0.21 + 32 * bA, null, 0.21 + 64 * bA, null, null, 0.21 + 96 * bA, null].map((p, i) => (p == null ? null : { pos: p, color: [0, 1, 3, 5, 7, 8, 10, 12][i], label: '' }));
    E._decks[1].hotcues = cues;
    E._decks[1].cuePoint = 0.21;
    const posA = 0.21 + 98.5 * bA;                       // bar 25 beat 3.5 (just before phrase 4)
    const posB = 0.05 + (98.5 + 64) * bB;
    E._set(1, { pos: posA, playing: true, master: true, keylock: true, loop: { in: 0.21 + 112 * bA, out: 0.21 + 116 * bA, enabled: false, beats: 4 } });
    E._set(2, { pos: posB, playing: true, synced: true, rate: 126 / 128, keylock: true });
    E._decks[2].hotcues = [{ pos: 0.05 + 32 * bB, color: 0, label: '' }, null, { pos: 0.05 + 160 * bB, color: 3, label: '' }, null, null, null, null, null];
    DJ.bus.emit('deck:cues', { deck: 1 });
  });
  await page.waitForFunction(() => DJ.screen._debug.D[1].wfState === 'ready' && DJ.screen._debug.D[2].wfState === 'ready', null, { timeout: 15000 });
  await sleep(300);
}

/** Non-transparent pixel share in a horizontal band of a canvas (around the vertical centre). */
const canvasInk = (page, sel) => page.evaluate((sel) => {
  const c = document.querySelector(sel);
  const ctx = c.getContext('2d');
  const d = ctx.getImageData(0, Math.floor(c.height / 2) - 2, c.width, 4).data;
  let lit = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] > 40) lit++;
  return lit / (d.length / 4);
}, sel);
const canvasHash = (page, sel) => page.evaluate((sel) => {
  const c = document.querySelector(sel), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let h = 0;
  for (let i = 0; i < d.length; i += 97) h = (h * 31 + d[i]) | 0;
  return h;
}, sel);

(async () => {
  const srv = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1', '--directory', ROOT], { stdio: 'ignore' });
  let browser;
  const errors = [];
  try {
    await waitServer();
    browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });

    /* ================= Phase A: stub engine ================= */
    console.log('Phase A — screen with a stub engine (1440×900)');
    const BLOCK_A = /src\/(engine|controller)\.(js|css)$/;
    let page = await openPage(browser, { width: 1440, height: 900, block: BLOCK_A, errors });
    await setupStub(page);

    const layout = await page.evaluate(() => {
      const vis = (sel) => [...document.querySelectorAll(sel)].filter((e) => !e.hidden && e.offsetParent !== null).map((e) => +e.dataset.deck);
      const p1 = document.querySelector('.sc-deck[data-deck="1"]');
      return {
        rows: vis('.sc-wrow'), panels: vis('.sc-deck'),
        title: p1.querySelector('.sc-title').textContent, imgs: document.querySelectorAll('#screen img').length, xss: !!window.__xss,
        artist: p1.querySelector('.sc-artist').textContent,
        key1: p1.querySelector('.sc-key-v').textContent, compat1: p1.querySelector('.sc-key').classList.contains('sc-compat'),
        bpm1: p1.querySelector('.sc-bpm-v').textContent, pitch2: document.querySelector('.sc-deck[data-deck="2"] .sc-pitch').textContent,
        bpm2: document.querySelector('.sc-deck[data-deck="2"] .sc-bpm-v').textContent,
        leds1: [...p1.querySelectorAll('.sc-led.on')].map((e) => e.textContent),
        leds2: [...document.querySelectorAll('.sc-deck[data-deck="2"] .sc-led.on')].map((e) => e.textContent),
        screenH: document.getElementById('screen').getBoundingClientRect().height,
      };
    });
    ok(JSON.stringify(layout.rows) === '[1,2]' && JSON.stringify(layout.panels) === '[1,2]', `2-deck view shows rows ${layout.rows} and panels ${layout.panels}`);
    ok(layout.title.includes('<img') && layout.imgs === 0 && !layout.xss, 'track title is shown as text, never markup');
    ok(layout.artist === 'Kolt & The Low End', 'artist shown: ' + layout.artist);
    ok(layout.key1 === '8A' && layout.compat1, `key 8A shown green next to 9A (compat): ${layout.key1} ${layout.compat1}`);
    ok(layout.bpm1 === '126.0' && layout.bpm2 === '126.0' && /^−1\.56%/.test(layout.pitch2), `BPM ${layout.bpm1} / ${layout.bpm2}, deck 2 pitch "${layout.pitch2}"`);
    ok(layout.leds1.includes('MASTER') && layout.leds1.includes('KEY LOCK') && layout.leds1.includes('Q') && !layout.leds1.includes('SYNC'), 'deck 1 badges: ' + layout.leds1.join(' '));
    ok(layout.leds2.includes('SYNC') && !layout.leds2.includes('MASTER'), 'deck 2 badges: ' + layout.leds2.join(' '));
    ok(layout.screenH < 420, `screen height ${Math.round(layout.screenH)} px at 1440×900`);

    // waveforms drawn + scrolling
    const ink1 = await canvasInk(page, '.sc-wrow[data-deck="1"] canvas');
    const h1 = await canvasHash(page, '.sc-wrow[data-deck="1"] canvas');
    await sleep(250);
    const h2 = await canvasHash(page, '.sc-wrow[data-deck="1"] canvas');
    ok(ink1 > 0.5, `big waveform drawn (${(ink1 * 100).toFixed(0)}% of the centre line lit)`);
    ok(h1 !== h2, 'big waveform scrolls while playing');
    const ovInk = await page.evaluate(() => { const c = document.querySelector('.sc-deck[data-deck="1"] .sc-ovc'); const d = c.getContext('2d').getImageData(0, c.height - 8, c.width, 2).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 40) n++; return n / (d.length / 4); });
    ok(ovInk > 0.6, `overview drawn (${(ovInk * 100).toFixed(0)}% of the bottom row)`);

    // phase meter: in phase
    const m1 = await page.evaluate(() => ({ off: document.querySelector('.sc-moff').textContent, st: document.querySelector('.sc-mstate').textContent, db: document.querySelector('.sc-mdbpm').textContent }));
    ok(/^[+−]0\.0[01]$/.test(m1.off) && m1.st === 'IN SYNC' && /0\.00$/.test(m1.db), `phase meter aligned: ${m1.off} ${m1.st} ${m1.db}`);
    // phrase counter
    const ph = await page.evaluate(() => {
      const p = document.querySelector('.sc-deck[data-deck="1"]');
      const pos = DJ.engine.getPosition(1), beat = (pos - 0.21) * 126 / 60, k = Math.floor(beat), bar = Math.floor(k / 4);
      return { bar: p.querySelector('.sc-bar').textContent, to: p.querySelector('.sc-tophrase').textContent, want: (bar + 1) + '.' + (k - bar * 4 + 1), wantLeft: 8 - (bar % 8), cur: [...p.querySelectorAll('.sc-seg')].findIndex((s) => s.classList.contains('cur')), lamp: [...p.querySelectorAll('.sc-lamp')].findIndex((s) => s.classList.contains('on')) };
    });
    ok(ph.bar === ph.want && ph.to === ph.wantLeft + (ph.wantLeft === 1 ? ' bar' : ' bars') + ' to phrase', `phrase counter ${ph.bar} · "${ph.to}" (want ${ph.want}, ${ph.wantLeft} left; segment ${ph.cur}, lamp ${ph.lamp})`);
    await page.screenshot({ path: path.join(SHOTS, 'screen-1440.png'), clip: { x: 0, y: 0, width: 1440, height: 480 } });

    // phase meter: shift deck 2 by a quarter beat → red-ish, sign
    await page.evaluate(() => { const E = DJ.engine; E._set(2, { pos: E.getPosition(2) + 0.25 * 60 / 128 }); });
    await sleep(120);
    const m2 = await page.evaluate(() => ({ off: document.querySelector('.sc-moff').textContent, color: document.querySelector('.sc-moff').style.color, st: document.querySelector('.sc-mstate').textContent }));
    ok(/^−0\.2[45]$/.test(m2.off) && /rgb\(2[0-9]{2}, [0-9]{1,2}, /.test(m2.color) && /2 ahead/.test(m2.st), `quarter beat apart: ${m2.off} (${m2.color}) ${m2.st}`);
    await page.screenshot({ path: path.join(SHOTS, 'screen-1440-offbeat.png'), clip: { x: 0, y: 0, width: 1440, height: 480 } });
    await page.evaluate(() => { const E = DJ.engine; E._set(2, { pos: E.getPosition(2) - 0.25 * 60 / 128 }); });

    // key compatibility off when the other key clashes
    await page.evaluate(() => { DJ.engine._decks[2].track.key = '3B'; });
    await sleep(80);
    ok(await page.evaluate(() => !document.querySelector('.sc-deck[data-deck="1"] .sc-key').classList.contains('sc-compat')), 'key not green against a clashing key (3B)');
    await page.evaluate(() => { DJ.engine._decks[2].track.key = '9A'; });
    // key shift without key lock: +6.3% ≈ +1 semitone → 8A becomes 3A
    await page.evaluate(() => DJ.engine._set(1, { keylock: false, rate: 1.063 }));
    await sleep(80);
    const ks = await page.evaluate(() => [document.querySelector('.sc-deck[data-deck="1"] .sc-key-v').textContent, document.querySelector('.sc-deck[data-deck="1"] .sc-key-n').textContent]);
    ok(ks[0] === '3A' && /\+1/.test(ks[1]), `key without key lock follows the pitch: ${ks.join(' ')}`);
    await page.evaluate(() => DJ.engine._set(1, { keylock: true, rate: 1 }));

    // loop + slip shown
    await page.evaluate(() => { const E = DJ.engine, p = E.getPosition(1); E._set(1, { loop: { in: p - 0.5, out: p + 1.4, enabled: true, beats: 4 }, slip: { pos: p + 0.6, at: performance.now() / 1000 } }); });
    await sleep(120);
    const ls = await page.evaluate(() => [...document.querySelectorAll('.sc-deck[data-deck="1"] .sc-led.on')].map((e) => e.textContent));
    ok(ls.includes('LOOP 4'), 'loop badge shows the loop length: ' + ls.join(' '));
    await page.screenshot({ path: path.join(SHOTS, 'screen-1440-loop-slip.png'), clip: { x: 0, y: 0, width: 1440, height: 260 } });
    await page.evaluate(() => DJ.engine._set(1, { loop: null, slip: null }));

    // overview seek: paused deck → needle seek
    await page.evaluate(() => DJ.engine._set(2, { playing: false }));
    const ovBox = await page.locator('.sc-deck[data-deck="2"] .sc-ovc').boundingBox();
    await page.mouse.click(ovBox.x + ovBox.width * 0.25, ovBox.y + ovBox.height / 2);
    await sleep(60);
    const sk = await page.evaluate(() => ({ pos: DJ.engine.getPosition(2), dur: DJ.engine.deckInfo(2).duration, needle: DJ.ctl.get('d2.needle') }));
    ok(Math.abs(sk.pos - sk.dur * 0.25) < sk.dur * 0.01 && sk.needle === -1, `overview click seeks the paused deck to 25% (${sk.pos.toFixed(2)} / ${sk.dur.toFixed(1)}), needle released`);
    // playing deck → seek still works (SHIFT held for that instant)
    await page.mouse.click(ovBox.x + ovBox.width * 0.5, ovBox.y + 10);
    await page.evaluate(() => DJ.engine._set(2, { playing: true }));
    const ovBox1 = await page.locator('.sc-deck[data-deck="1"] .sc-ovc').boundingBox();
    await page.mouse.click(ovBox1.x + ovBox1.width * 0.75, ovBox1.y + ovBox1.height / 2);
    await sleep(60);
    const sk1 = await page.evaluate(() => ({ pos: DJ.engine.getPosition(1), dur: DJ.engine.deckInfo(1).duration, shift: DJ.ctl.get('L.shift') }));
    ok(Math.abs(sk1.pos - sk1.dur * 0.75) < sk1.dur * 0.01 && sk1.shift === 0, `overview click seeks the playing deck to 75% (${sk1.pos.toFixed(2)}), SHIFT released`);
    // keyboard on the overview
    await page.focus('.sc-deck[data-deck="1"] .sc-ovc');
    const before = await page.evaluate(() => DJ.engine.getPosition(1));
    await page.keyboard.press('ArrowLeft');
    const after = await page.evaluate(() => DJ.engine.getPosition(1));
    ok(Math.abs(before - 5 - after) < 0.2, `ArrowLeft on the overview jumps back 5 s (${before.toFixed(2)} → ${after.toFixed(2)})`);

    // drag the big waveform while paused → engine.jog (fine search)
    await page.evaluate(() => DJ.engine._set(1, { playing: false }));
    const wv = await page.locator('.sc-wrow[data-deck="1"] canvas').boundingBox();
    const p0 = await page.evaluate(() => DJ.engine.getPosition(1));
    await page.mouse.move(wv.x + wv.width / 2, wv.y + wv.height / 2);
    await page.mouse.down();
    await page.mouse.move(wv.x + wv.width / 2 - 90, wv.y + wv.height / 2, { steps: 6 });
    await page.mouse.up();
    const p1 = await page.evaluate(() => DJ.engine.getPosition(1));
    const zoomNow = await page.evaluate(() => DJ.screen.zoom);
    const expect = 90 * zoomNow / wv.width;
    ok(Math.abs(p1 - p0 - expect) < 0.05, `dragging the waveform 90 px left moves ${(p1 - p0).toFixed(3)} s (expect ${expect.toFixed(3)})`);
    await page.evaluate(() => DJ.engine._set(1, { playing: true }));

    // zoom
    const z0 = await page.evaluate(() => DJ.screen.zoom);
    await page.click('.sc-tool[aria-label="Zoom in"]');
    const z1 = await page.evaluate(() => DJ.screen.zoom);
    await page.click('.sc-tool[aria-label="Zoom out"]');
    await page.click('.sc-tool[aria-label="Zoom out"]');
    const z2 = await page.evaluate(() => DJ.screen.zoom);
    await page.mouse.move(wv.x + 200, wv.y + 20);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -300);
    await page.keyboard.up('Control');
    await sleep(50);
    const z3 = await page.evaluate(() => DJ.screen.zoom);
    ok(z0 === 8 && z1 === 6 && z2 === 12 && z3 < z2, `zoom 8 → in 6 → out ×2 12 → ctrl+wheel ${z3.toFixed(2)}`);
    await page.evaluate(() => DJ.screen.setZoom(8));

    // drops: library row id and audio file; app.js must not also import
    const drop = await page.evaluate(async () => {
      let windowDrops = 0;
      window.addEventListener('drop', (e) => { if (e.dataTransfer) windowDrops++; });
      const T = window.__T;
      const target = document.querySelector('.sc-wrow[data-deck="2"]');
      const dt = new DataTransfer();
      dt.setData('text/x-dj-track', 'a');
      target.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
      const hl = target.classList.contains('sc-drop');
      target.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 100));
      // audio file onto deck 1's panel
      const wav = DJ.util.encodeWav(SIG.drums(124, 0.1, 6, 'house'));
      const f = new File([wav], 'Dropped Groove.wav', { type: 'audio/wav' });
      const dt2 = new DataTransfer();
      dt2.items.add(f);
      document.querySelector('.sc-deck[data-deck="1"]').dispatchEvent(new DragEvent('drop', { dataTransfer: dt2, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 600));
      return { hl, load: T.calls.loadToDeck.slice(), imp: T.calls.importFiles.slice(), windowDrops, title1: document.querySelector('.sc-deck[data-deck="1"] .sc-title').textContent, cleared: !target.classList.contains('sc-drop') };
    });
    ok(drop.hl && drop.cleared, 'drop target highlights while dragging and clears after the drop');
    ok(JSON.stringify(drop.load[0]) === '["a",2]', 'dropping a library row calls loadToDeck("a", 2)');
    ok(drop.imp.length === 1 && drop.imp[0][0] === 'Dropped Groove.wav' && JSON.stringify(drop.load[1]) === '["imp1",1]' && drop.title1 === 'Dropped Groove', `dropping an audio file imports it and loads it on deck 1 (${drop.title1})`);
    ok(drop.windowDrops === 0, 'drop does not reach app.js (stopPropagation)');
    // the imported track has no BPM: grid-less state, waveform via library
    await page.waitForFunction(() => DJ.screen._debug.D[1].wfState === 'ready');
    const nogrid = await page.evaluate(() => [document.querySelector('.sc-deck[data-deck="1"] .sc-bpm-v').textContent, document.querySelector('.sc-deck[data-deck="1"] .sc-tophrase').textContent, document.querySelector('.sc-moff').textContent]);
    ok(nogrid[0] === '---.-' && nogrid[1] === 'no beat grid' && nogrid[2] === '—', 'track without BPM: ' + nogrid.join(' | '));
    // back to the song
    await page.evaluate(async () => { await DJ.engine.loadTrack(1, window.__T.tracks.a); DJ.engine._set(1, { pos: 60, playing: true, master: true }); });

    // 4-deck view: deck 3 empty, deck 4 with a track whose waveform must be computed by the fallback (no library waveform)
    await page.evaluate(async () => {
      const T = window.__T;
      T.bufs.c = SIG.song(140, 0.4, 24, [['F#', 'min'], ['D', 'maj']]);
      T.tracks.c = { id: 'c', title: 'Halftime Pressure', artist: 'Test Signals', bpm: 140, firstBeat: 0.4, key: '11A', keyName: 'F#m', hasAudio: true };
      T.noWaveform.c = true;
      await DJ.engine.loadTrack(4, T.tracks.c);
      DJ.engine._set(4, { pos: 30 });
      DJ.ctl.set('g.view4', 1);
    });
    await page.waitForFunction(() => DJ.screen._debug.D[4].wfState === 'ready', null, { timeout: 15000 });
    await sleep(200);
    const v4 = await page.evaluate(() => {
      const vis = (sel) => [...document.querySelectorAll(sel)].filter((e) => !e.hidden && e.offsetParent !== null).map((e) => +e.dataset.deck);
      const p3 = document.querySelector('.sc-deck[data-deck="3"]');
      return { rows: vis('.sc-wrow'), panels: vis('.sc-deck'), empty3: getComputedStyle(p3.querySelector('.sc-pempty')).display, emptyText: p3.querySelector('.sc-pempty').textContent, pressed: document.querySelector('.sc-v4btn').getAttribute('aria-pressed') };
    });
    ok(JSON.stringify(v4.rows) === '[3,1,2,4]' && v4.panels.length === 4, `4-deck view rows ${v4.rows}`);
    ok(v4.empty3 === 'flex' && /Drop a song here/.test(v4.emptyText), 'empty deck 3 invites a drop: ' + v4.emptyText);
    ok(v4.pressed === 'true', '4 DECKS button pressed');
    ok((await canvasInk(page, '.sc-wrow[data-deck="4"] canvas')) > 0.3, 'deck 4 waveform computed through DJ.analysis (library had none)');
    await page.screenshot({ path: path.join(SHOTS, 'screen-1440-4deck.png'), clip: { x: 0, y: 0, width: 1440, height: 560 } });
    // layer select via badge
    await page.click('.sc-deck[data-deck="3"] .sc-badge', { force: true }).catch(() => {});
    await page.evaluate(() => DJ.ctl.set('L.deck', 3));
    await sleep(60);
    const layer = await page.evaluate(() => ({ chip: document.querySelector('.sc-mlabel .sc-mchip').textContent, active: document.querySelector('.sc-deck[data-deck="3"]').classList.contains('sc-active') }));
    ok(layer.chip === '3' && layer.active, 'switching the left layer to deck 3 moves the phase meter + highlight');
    await page.evaluate(() => { DJ.ctl.set('L.deck', 1); DJ.ctl.set('g.view4', 0); });

    // frame cost while two decks play
    const perf = await page.evaluate(async () => {
      const gaps = [];
      let last = performance.now();
      await new Promise((res) => { let n = 0; const f = (t) => { gaps.push(t - last); last = t; if (++n < 120) requestAnimationFrame(f); else res(); }; requestAnimationFrame(f); });
      gaps.sort((a, b) => a - b);
      return { median: gaps[Math.floor(gaps.length / 2)], p95: gaps[Math.floor(gaps.length * 0.95)] };
    });
    ok(perf.median < 20 && perf.p95 < 40, `smooth animation: median frame ${perf.median.toFixed(1)} ms, p95 ${perf.p95.toFixed(1)} ms`);
    const cost = await page.evaluate(async () => {
      // time spent drawing one deck's big waveform (forced redraw) at 2× density
      const D = DJ.screen._debug.D[1];
      const t0 = performance.now();
      for (let i = 0; i < 20; i++) { D.sig.wave = ''; D.sig.ov = ''; await new Promise((r) => requestAnimationFrame(r)); }
      return (performance.now() - t0) / 20;
    });
    ok(cost < 25, `forced full redraw frames average ${cost.toFixed(1)} ms`);
    await page.context().close();

    /* ---------- hi-dpi + phone ---------- */
    console.log('Phase A — 390×844 phone (DPR 3 → capped at 2)');
    page = await openPage(browser, { width: 390, height: 844, block: BLOCK_A, errors, scale: 3 });
    await setupStub(page);
    const phone = await page.evaluate(() => ({
      sw: document.documentElement.scrollWidth, dpr: DJ.screen._debug.dpr,
      cw: document.querySelector('.sc-wrow[data-deck="1"] canvas').width, ww: document.querySelector('.sc-wrow[data-deck="1"]').clientWidth,
      order: [...document.querySelectorAll('.sc-deck:not([hidden]), .sc-waves')].map((e) => [e.className.split(' ')[0] + (e.dataset.deck || ''), Math.round(e.getBoundingClientRect().top)]).sort((a, b) => a[1] - b[1]).map((x) => x[0]),
      h: document.getElementById('screen').getBoundingClientRect().height,
    }));
    ok(phone.sw <= 390, `no sideways scroll at 390 px (scrollWidth ${phone.sw})`);
    ok(phone.dpr === 2 && phone.cw === phone.ww * 2, `canvas backing store capped at DPR 2 (${phone.cw} for ${phone.ww} css px)`);
    ok(phone.order.join(',') === 'sc-deck1,sc-waves,sc-deck2', 'phone order: deck 1 info, waveforms, deck 2 info (' + phone.order.join(',') + ')');
    await page.screenshot({ path: path.join(SHOTS, 'screen-390.png'), clip: { x: 0, y: 0, width: 390, height: Math.min(844, Math.ceil(phone.h) + 60) } });
    await page.evaluate(() => DJ.ctl.set('g.view4', 1));
    await sleep(250);
    await page.screenshot({ path: path.join(SHOTS, 'screen-390-4deck.png'), fullPage: false });
    await page.setViewportSize({ width: 360, height: 740 });
    await page.evaluate(() => DJ.ctl.set('g.view4', 0));
    await sleep(250);
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= 360), 'no sideways scroll at 360 px');
    await page.screenshot({ path: path.join(SHOTS, 'screen-360.png') });
    await page.context().close();

    /* ================= Phase B: real engine ================= */
    console.log('Phase B — real engine + controller, stub library');
    page = await openPage(browser, { width: 1440, height: 900, block: null, errors });
    await page.waitForFunction(() => DJ.engine && DJ.engine.ready && !DJ.engine.__stub, null, { timeout: 15000 });
    await page.evaluate(async () => {
      const T = window.__T;
      T.bufs.r1 = SIG.song(124, 0.37, 48, [['A', 'min'], ['F', 'maj'], ['C', 'maj'], ['G', 'maj']]);
      T.bufs.r2 = SIG.song(128, 0.1, 48, [['C', 'maj'], ['G', 'maj']]);
      T.tracks.r1 = { id: 'r1', title: 'Engine Test One', artist: 'Signals', bpm: 124, firstBeat: 0.37, key: '8A', keyName: 'Am', hasAudio: true, gainDb: 0, cues: [], loops: [], cuePoint: null };
      T.tracks.r2 = { id: 'r2', title: 'Engine Test Two', artist: 'Signals', bpm: 128, firstBeat: 0.1, key: '8B', keyName: 'C', hasAudio: true, gainDb: 0, cues: [], loops: [], cuePoint: null };
      T.noWaveform.r2 = true;                                // forces getAudioBuffer + DJ.analysis fallback
      DJ.library.tracks.push(T.tracks.r1, T.tracks.r2);
      await DJ.engine.unlock();
      await DJ.engine.loadTrack(1, T.tracks.r1);
      await DJ.engine.loadTrack(2, T.tracks.r2);
    });
    await page.waitForFunction(() => DJ.screen._debug.D[1].wfState === 'ready' && DJ.screen._debug.D[2].wfState === 'ready', null, { timeout: 15000 });
    const rb = await page.evaluate(() => ({ t1: document.querySelector('.sc-deck[data-deck="1"] .sc-title').textContent, k2: document.querySelector('.sc-deck[data-deck="2"] .sc-key').classList.contains('sc-compat'), bpm: document.querySelector('.sc-deck[data-deck="1"] .sc-bpm-v').textContent }));
    ok(rb.t1 === 'Engine Test One' && rb.bpm === '124.0', `real engine deck 1: ${rb.t1} ${rb.bpm}`);
    ok(rb.k2, 'relative keys (8A / 8B) shown as compatible');
    await page.evaluate(() => DJ.ctl.press('d1.play', 1, 'test'));
    await page.evaluate(() => DJ.ctl.release('d1.play', 'test'));
    await sleep(700);
    const el1 = await page.evaluate(() => [DJ.engine.getPosition(1), document.querySelector('.sc-deck[data-deck="1"] .sc-elapsed').textContent, DJ.ctl.get('d1.playing')]);
    ok(el1[2] === 1 && el1[0] > 0.6, `deck 1 plays (pos ${el1[0].toFixed(2)}, "${el1[1]}")`);
    const hb1 = await canvasHash(page, '.sc-wrow[data-deck="1"] canvas');
    await sleep(200);
    ok(hb1 !== (await canvasHash(page, '.sc-wrow[data-deck="1"] canvas')), 'real engine: waveform scrolls');
    // overview click while playing → engine needle (with SHIFT held for the instant)
    const ob = await page.locator('.sc-deck[data-deck="1"] .sc-ovc').boundingBox();
    await page.mouse.click(ob.x + ob.width * 0.6, ob.y + ob.height / 2);
    await sleep(150);
    const rs = await page.evaluate(() => ({ pos: DJ.engine.getPosition(1), dur: DJ.engine.deckInfo(1).duration, playing: DJ.ctl.get('d1.playing'), shift: DJ.ctl.get('L.shift'), needle: DJ.ctl.get('d1.needle') }));
    ok(Math.abs(rs.pos - rs.dur * 0.6) < 1 && rs.playing === 1 && rs.shift === 0 && rs.needle === -1, `real engine: overview click jumps while playing (${rs.pos.toFixed(2)} of ${rs.dur.toFixed(1)})`);
    // drag deck 2 (paused) big waveform → jog fine search
    const w2 = await page.locator('.sc-wrow[data-deck="2"] canvas').boundingBox();
    const q0 = await page.evaluate(() => DJ.engine.getPosition(2));
    await page.mouse.move(w2.x + w2.width / 2, w2.y + 30);
    await page.mouse.down();
    await page.mouse.move(w2.x + w2.width / 2 - 180, w2.y + 30, { steps: 8 });
    await page.mouse.up();
    await sleep(120);
    const q1 = await page.evaluate(() => DJ.engine.getPosition(2));
    const qe = 180 * 8 / w2.width;
    ok(Math.abs(q1 - q0 - qe) < 0.08, `real engine: dragging paused deck 2 moves ${(q1 - q0).toFixed(3)} s (expect ${qe.toFixed(3)})`);
    // sync + play deck 2 → phase meter converges
    await page.evaluate(() => { DJ.ctl.press('d2.sync', 1, 'test'); DJ.ctl.release('d2.sync', 'test'); DJ.ctl.press('d2.play', 1, 'test'); DJ.ctl.release('d2.play', 'test'); });
    await sleep(1500);
    const rm = await page.evaluate(() => ({ off: document.querySelector('.sc-moff').textContent, st: document.querySelector('.sc-mstate').textContent, bpm2: document.querySelector('.sc-deck[data-deck="2"] .sc-bpm-v').textContent, leds: [...document.querySelectorAll('.sc-deck[data-deck="2"] .sc-led.on')].map((e) => e.textContent) }));
    ok(/^[+−]0\.0[0-3]$/.test(rm.off) && rm.bpm2 === '124.0' && rm.leds.includes('SYNC'), `real engine: synced deck 2 → ${rm.bpm2} BPM, phase ${rm.off} ${rm.st}, badges ${rm.leds.join(' ')}`);
    // hot cue set from the engine appears as a flag
    await page.evaluate(() => { DJ.ctl.set('d1.padmode', 0, 'test'); DJ.ctl.press('d1.pad1', 1, 'test'); DJ.ctl.release('d1.pad1', 'test'); });
    await sleep(150);
    ok(await page.evaluate(() => !!DJ.engine.deckInfo(1).hotcues[0]), 'hot cue 1 set through the engine (drawn as a flag)');
    await page.screenshot({ path: path.join(SHOTS, 'screen-engine-page.png'), fullPage: false });
    await page.context().close();
  } catch (e) {
    fails++;
    console.error(e);
  } finally {
    ok(errors.length === 0, 'no console errors / page errors' + (errors.length ? ':\n    ' + errors.join('\n    ') : ''));
    if (browser) await browser.close();
    srv.kill();
    console.log(`\n${passes} passed, ${fails} failed`);
    process.exit(fails ? 1 : 0);
  }
})();
