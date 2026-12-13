/* Quick visual check: node shots.cjs [port] — screenshots of the controller with a lively stub state. */
const { chromium } = require('playwright');
const path = require('path');
const PORT = process.argv[2] || 8102;
const SHOTS = path.join(__dirname, '..', 'shots');
(async () => {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  for (const [w, hgt, name] of [[1440, 900, 'cx-1440'], [1024, 768, 'cx-1024'], [390, 844, 'cx-390']]) {
    const page = await browser.newPage({ viewport: { width: w, height: hgt }, deviceScaleFactor: name === 'cx-390' ? 3 : 2 });
    page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) console.log('CONSOLE', m.text()); });
    await page.addInitScript({ path: path.join(__dirname, 'stub-engine.js') });
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    await page.goto(`http://127.0.0.1:${PORT}/index.html#booth`);
    await page.waitForFunction(() => window.DJ && DJ.ui && DJ.ui.ready);
    await page.evaluate(() => {
      const E = DJ.engine, c = DJ.ctl;
      if (E.__stub) {
        E.setDeck(1, { playing: true });
        c.set('d1.loaded', 1); c.set('d1.playing', 1); c.set('d1.play_led', 1); c.set('d1.cue_led', 0); c.set('d1.bpm', 124.0); c.set('d1.rate', 1.0);
        c.set('d1.sync_enabled', 1); c.set('d1.master', 1); c.set('d1.loop_beats', 4);
        c.set('d2.loaded', 1); c.set('d2.play_led', 2); c.set('d2.cue_led', 1); c.set('d2.bpm', 125.97); c.set('d2.rate', 0.9841); c.set('d2.tempo', -0.159);
        c.set('d2.padmode', 6); c.set('d2.slip', 1); c.set('d2.loop_enabled', 1); c.set('d2.loop_beats', 0.5);
        const cols = DJ.PAD_COLORS;
        [[1, 0], [2, 1], [3, 3], [5, 5], [6, 8]].forEach(([i, ci]) => E.setPad(1, i, { color: cols[ci], lit: true, blink: false }));
        for (let i = 1; i <= 8; i++) E.setPad(2, i, { color: DJ.PAD_MODE_COLORS[6], lit: i === 3, blink: false });
        c.set('fx1.on1', 1); c.set('fx1.lvl1', 0.72); c.set('fx2.on2', 1); c.set('ch2.pfl', 1); c.set('mix.color_fx', 3);
        c.set('ch1.color', 0.3); c.set('ch2.low', 0.12); c.set('ch1.fader', 1); c.set('ch2.fader', 0.62); c.set('mix.xfader', 0.38);
      }
    });
    await page.waitForTimeout(700);
    await page.evaluate(() => document.getElementById('controller').scrollIntoView());
    const el = await page.$('#controller');
    await page.screenshot({ path: path.join(SHOTS, name + '-page.png'), fullPage: false });
    await el.screenshot({ path: path.join(SHOTS, name + '.png') });
    if (name === 'cx-1440') {
      // close-ups (design px → client px via the stage scale)
      const crops = { 'cx-zoom-tempo': [400, 180, 200, 330], 'cx-zoom-jog': [120, 180, 340, 330], 'cx-zoom-mixtop': [508, 0, 424, 200], 'cx-zoom-pads': [0, 490, 508, 270], 'cx-zoom-master': [790, 190, 150, 560] };
      const box = await el.boundingBox();
      const sc = await page.evaluate(() => DJ.ui.scale);
      for (const [n, [x, y, w, hh]] of Object.entries(crops)) {
        await page.screenshot({ path: path.join(SHOTS, n + '.png'), clip: { x: box.x + x * sc, y: box.y + y * sc, width: w * sc, height: hh * sc } });
      }
    }
    if (name === 'cx-390') {
      await page.evaluate(() => DJ.ui.setFocus('left'));
      await page.waitForTimeout(200);
      await el.screenshot({ path: path.join(SHOTS, name + '-left.png') });
      await page.evaluate(() => DJ.ui.setFocus('mixer'));
      await page.waitForTimeout(200);
      await el.screenshot({ path: path.join(SHOTS, name + '-mixer.png') });
      await page.evaluate(() => DJ.ui.setFocus('all'));
    }
    await page.close();
  }
  await browser.close();
})();
