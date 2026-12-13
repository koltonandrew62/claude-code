/* Visual integration check: engine + whatever UI modules exist. Loads two click tracks, sets hot cues,
 * a loop and sync, then screenshots the booth. node test/engine/visual.cjs */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');
const ROOT = path.resolve(__dirname, '../..');
(async () => {
  const server = spawn('python3', ['-m', 'http.server', '8101', '--bind', '127.0.0.1', '--directory', ROOT], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 800));
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push(m.text()); });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  await page.goto('http://127.0.0.1:8101/index.html');
  await page.waitForFunction(() => window.DJ && DJ.engine && DJ.engine.ready);
  await page.evaluate(() => DJ.ready);
  await page.evaluate(async () => {
    await DJ.engine.unlock();
    const ctx = DJ.engine.ctx, sr = ctx.sampleRate;
    const mk = (bpm, fb) => { const b = ctx.createBuffer(2, sr * 90, sr); for (let c = 0; c < 2; c++) { const d = b.getChannelData(c); for (let t = fb; t < 90; t += 60 / bpm) { const s = Math.round(t * sr); for (let i = 0; i < sr * 0.03; i++) d[s + i] = 0.6 * Math.sin(2 * Math.PI * 60 * i / sr) * (1 - i / (sr * 0.03)); } } return b; };
    const bufs = { a: mk(126, 0.1), b: mk(122, 0.2) };
    DJ.library = Object.assign(DJ.library || {}, { getAudioBuffer: async (id) => bufs[id] || (DJ.library._orig && DJ.library._orig(id)) });
    await DJ.engine.loadTrack(1, { id: 'a', title: 'Visual A', artist: 'Test', bpm: 126, firstBeat: 0.1, hasAudio: true });
    await DJ.engine.loadTrack(2, { id: 'b', title: 'Visual B', artist: 'Test', bpm: 122, firstBeat: 0.2, hasAudio: true });
    DJ.ctl.press('d1.play');
    await new Promise((r) => setTimeout(r, 800));
    for (const p of [1, 2, 3]) { DJ.ctl.press('d1.pad' + p); DJ.ctl.release('d1.pad' + p); await new Promise((r) => setTimeout(r, 600)); }
    DJ.ctl.press('d2.sync'); DJ.ctl.press('d2.play');
    DJ.ctl.press('d2.mode3'); DJ.ctl.release('d2.mode3');
    DJ.ctl.press('d1.autoloop');
    DJ.ctl.set('fx1.on1', 1);
    await new Promise((r) => setTimeout(r, 1500));
  });
  await page.screenshot({ path: path.join(ROOT, 'test/shots/engine-visual.png') });
  const info = await page.evaluate(() => ({ d1: DJ.engine.deckInfo(1).bpm, d2: DJ.engine.deckInfo(2).bpm, pads1: [1, 2, 3, 4].map((i) => DJ.engine.padState(1, i)), pads2: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => DJ.engine.padState(2, i).lit) }));
  console.log(JSON.stringify(info));
  console.log(errs.length ? 'ERRORS: ' + errs.join(' | ') : 'no page errors');
  await browser.close(); server.kill();
})();
