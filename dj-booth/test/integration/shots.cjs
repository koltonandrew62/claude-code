/* Integration screenshots of the whole app (booth + Beat Lab) at the sizes we design for.
 *   node test/integration/shots.cjs [port]   (expects dj-booth served on 127.0.0.1:<port>, default 8110)
 * Writes test/shots/int-*.png: the first screen (viewport) and the full page for each size, with both decks
 * playing so meters, jog rings and waveforms are live. Also prints layout facts (overflow, overlaps). */
'use strict';
const { chromium } = require('playwright');
const path = require('path');
const PORT = +(process.argv[2] || 8110);
const BASE = 'http://127.0.0.1:' + PORT + '/index.html';
const SHOTS = path.resolve(__dirname, '../shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const errors = [];
  const sizes = [[1440, 900], [1920, 1080], [1024, 768], [390, 844]];
  for (const [w, h] of sizes) {
    const touch = w < 600;
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: touch ? 2 : 1, hasTouch: touch, isMobile: touch });
    await ctx.addInitScript(() => { try { localStorage.setItem('djb.easy.tourOffered', 'true'); } catch (e) { /* */ } });
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error') errors.push(w + ': ' + m.text()); });
    page.on('pageerror', (e) => errors.push(w + ': ' + e.message));
    await page.goto(BASE + '#booth');
    await page.evaluate(() => DJ.ready);
    await page.evaluate(() => {
      DJ.unlockAudio();
      for (const n of [1, 2]) { DJ.ctl.press('d' + n + '.play', 1, 'shots'); DJ.ctl.release('d' + n + '.play', 'shots'); }
      DJ.ctl.press('d2.sync', 1, 'shots'); DJ.ctl.release('d2.sync', 'shots');
      DJ.ctl.set('mix.xfader', 0.5, 'shots');
    });
    await sleep(2500);
    const facts = await page.evaluate(() => {
      const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { top: Math.round(b.top + scrollY), h: Math.round(b.height), w: Math.round(b.width) }; };
      return { sw: document.documentElement.scrollWidth, iw: innerWidth, doc: document.documentElement.scrollHeight, topbar: r('#topbar'), screen: r('#screen'), browser: r('#browser'), automix: r('#automix-bar'), controller: r('#controller-wrap'), cx: r('#controller') };
    });
    console.log(w + 'x' + h, JSON.stringify(facts));
    await page.screenshot({ path: path.join(SHOTS, `int-booth-${w}.png`) });
    await page.screenshot({ path: path.join(SHOTS, `int-booth-${w}-full.png`), fullPage: true });
    if (w === 1440 || w === 390) {
      await page.evaluate(() => DJ.setView('beat-lab'));
      await page.evaluate(() => { if (!DJ.beatlab.playing) DJ.beatlab.play(); });
      await sleep(1500);
      const bl = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, doc: document.documentElement.scrollHeight }));
      console.log('  beat lab', JSON.stringify(bl));
      await page.screenshot({ path: path.join(SHOTS, `int-beatlab-${w}.png`) });
      await page.screenshot({ path: path.join(SHOTS, `int-beatlab-${w}-full.png`), fullPage: true });
      await page.evaluate(() => DJ.beatlab.stop());
    }
    await ctx.close();
  }
  await browser.close();
  console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'no console errors');
  process.exit(errors.length ? 1 : 0);
})();
