/* EASY module test (SPEC §4.9 + §13) — CommonJS + Playwright, real engine / library / controller / screen / beat lab.
 *   node test/easy/easy.cjs            (serves dj-booth on 127.0.0.1:8106 itself and stops the server at the end)
 * Checks: top-bar tools, help mode (tip + blocking), keyboard shortcuts (incl. SHIFT layer, typing guard, Beat Lab
 * guard), automix MIX NOW (crossfader travels A→B, bar-aligned start, master swap, EQ reset), automatic phrase-aligned
 * trigger + cancel on a manual touch, MIDI learn with a fake MIDI access, settings modal, tour, recording dialog,
 * first-visit tour offer, phone layout. Screenshots → test/shots/easy-*.png. Exits 1 on any failure. */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');

const ROOT = path.resolve(__dirname, '../..');
const PORT = 8106;
const BASE = 'http://127.0.0.1:' + PORT + '/index.html#booth';
const SHOTS = path.join(ROOT, 'test', 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
let fails = 0, passes = 0;
const ok = (c, msg, extra) => {
  if (c) passes++; else fails++;
  console.log((c ? '  ok   ' : '  FAIL ') + msg + (!c && extra !== undefined ? '  → ' + JSON.stringify(extra) : ''));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function waitServer() {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tryIt = () => http.get('http://127.0.0.1:' + PORT + '/index.html', (r) => { r.resume(); resolve(); })
      .on('error', () => (Date.now() - t0 > 8000 ? reject(new Error('server did not start')) : setTimeout(tryIt, 150)));
    tryIt();
  });
}
function watchErrors(page, errs) {
  page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const url = (m.location() && m.location().url) || '';
    if (/Failed to load resource/.test(m.text()) && (/\/src\/[\w-]+\.(js|css)$/.test(url) && !fs.existsSync(path.join(ROOT, new URL(url).pathname)))) return; // not written yet
    if (/fonts\.(googleapis|gstatic)/.test(url) || /fonts\.(googleapis|gstatic)/.test(m.text())) return;                                 // offline box
    errs.push('console: ' + m.text() + ' @ ' + url);
  });
}
async function newPage(browser, vp, opts = {}) {
  const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: 1, hasTouch: !!opts.touch, isMobile: !!opts.touch });
  const page = await ctx.newPage();
  const errs = [];
  watchErrors(page, errs);
  if (!fs.existsSync(path.join(ROOT, 'src/library.js'))) await page.addInitScript({ path: path.join(__dirname, 'stub-library.js') });
  if (opts.noOffer) await page.addInitScript(() => { try { localStorage.setItem('djb.easy.tourOffered', 'true'); } catch (e) { /* */ } });
  await page.goto(BASE);
  await page.waitForFunction(() => window.DJ && DJ.easy && document.documentElement.classList.contains('dj-ready'), null, { timeout: 30000 });
  await page.waitForFunction(() => DJ.ctl.get('d1.loaded') && DJ.ctl.get('d2.loaded'), null, { timeout: 90000 });
  await page.mouse.click(5, 5);       // a user gesture: unlocks audio
  await page.waitForFunction(() => DJ.engine && DJ.engine.ctx && DJ.engine.ctx.state === 'running', null, { timeout: 10000 });
  return { page, ctx, errs };
}
const C = (page, k) => page.evaluate((k) => DJ.ctl.get(k), k);
async function widgetCenter(page, id) {
  await page.evaluate((id) => DJ.ui.widgets.get(id).el.scrollIntoView({ block: 'center' }), id);
  await sleep(120);
  return page.evaluate((id) => { const r = DJ.ui.widgets.get(id).el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, id);
}
async function stopAll(page) {
  await page.evaluate(() => {
    DJ.ctl.set('auto.on', 0, 'test');
    if (DJ.easy.automix.state().phase !== 'idle') DJ.easy.automix.cancel('test cleanup');
    for (const n of [1, 2, 3, 4]) if (DJ.ctl.get('d' + n + '.playing')) { DJ.ctl.press('d' + n + '.play', 1, 'test'); DJ.ctl.release('d' + n + '.play', 'test'); }
  });
  await sleep(150);
}

(async () => {
  const srv = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1', '--directory', ROOT], { stdio: 'ignore' });
  let browser;
  try {
    await waitServer();
    browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });

    /* ================================================================ desktop */
    const { page, ctx, errs } = await newPage(browser, { width: 1440, height: 900 }, { noOffer: true });
    console.log('Boot');
    ok(await page.evaluate(() => !!document.querySelector('#automix-bar .ez-am-toggle')), 'automix bar rendered');
    ok(await page.evaluate(() => document.getElementById('tb-easy').getAttribute('aria-pressed') === 'true'), 'Easy mode button reflects g.easy=1');

    console.log('Top bar');
    await page.click('#tb-easy');
    ok((await C(page, 'g.easy')) === 0 && (await page.getAttribute('#tb-easy', 'aria-pressed')) === 'false', '#tb-easy turns Easy mode off');
    await page.click('#tb-easy');
    ok((await C(page, 'g.easy')) === 1 && (await page.getAttribute('#tb-easy', 'aria-pressed')) === 'true', '#tb-easy turns Easy mode on');
    await page.click('#tb-help');
    ok((await C(page, 'g.help')) === 1 && (await page.getAttribute('#tb-help', 'aria-pressed')) === 'true', '#tb-help turns help mode on');
    ok(await page.isVisible('.ez-helpbar'), 'help bar shown');
    await page.click('#tb-help');
    ok((await C(page, 'g.help')) === 0 && !(await page.isVisible('.ez-helpbar')), '#tb-help turns help mode off');
    await page.click('#tb-automix');
    await page.waitForFunction(() => DJ.ctl.get('d1.playing') || DJ.ctl.get('d2.playing'), null, { timeout: 8000 }).catch(() => {});
    ok((await C(page, 'auto.on')) === 1 && (await page.getAttribute('#tb-automix', 'aria-pressed')) === 'true', '#tb-automix turns automix on');
    ok((await C(page, 'd1.playing')) === 1, 'automix with silence starts deck 1 (kickoff)');
    ok((await C(page, 'mix.xfader')) === 0, 'kickoff puts the crossfader on deck 1\'s side');
    await page.click('#tb-automix');
    ok((await C(page, 'auto.on')) === 0 && (await page.getAttribute('#tb-automix', 'aria-pressed')) === 'false', '#tb-automix turns automix off');
    await stopAll(page);
    await page.evaluate(() => DJ.ctl.set('mix.xfader', 0.5, 'test'));

    // recording: start, time label, stop → save dialog
    await page.click('#tb-rec');
    await page.waitForFunction(() => DJ.ctl.get('mix.recording') === 1, null, { timeout: 4000 }).catch(() => {});
    ok((await C(page, 'mix.recording')) === 1 && (await page.getAttribute('#tb-rec', 'aria-pressed')) === 'true', '#tb-rec presses mix.rec (recording on, button pressed)');
    await page.evaluate(() => { DJ.ctl.press('d1.play', 1, 'test'); DJ.ctl.release('d1.play', 'test'); });
    await sleep(1600);
    const recTxt = await page.textContent('#tb-rec .ez-rec-time');
    ok(/^0:0[1-3]$/.test(recTxt) && (await page.isVisible('#tb-rec .ez-rec-time')), 'Rec shows the elapsed time', recTxt);
    await page.click('#tb-rec');
    await page.waitForSelector('.dj-modal[aria-label="Your mix is recorded"]', { timeout: 6000 }).catch(() => {});
    const recModal = await page.evaluate(() => { const m = document.querySelector('.dj-modal[aria-label="Your mix is recorded"]'); return m ? { text: m.textContent, save: [...m.querySelectorAll('button')].some((b) => b.textContent === 'Save recording'), audio: !!m.querySelector('audio') } : null; });
    ok(!!recModal && recModal.save && /dj-mix-\d{4}-\d{2}-\d{2}-\d{4}\.webm/.test(recModal.text) && recModal.audio, 'rec:done opens the save dialog (duration, size, file name, Save recording, preview)', recModal && recModal.text.slice(0, 160));
    ok((await page.getAttribute('#tb-rec', 'aria-pressed')) === 'false', 'Rec button released after stop');
    // the save button calls DJ.saveFile with the blob from the click
    await page.evaluate(() => { window.__saved = null; DJ.__realSave = DJ.saveFile; DJ.saveFile = async (b, n) => { window.__saved = { size: b.size, n }; return 'downloaded'; }; });
    await page.click('.dj-modal[aria-label="Your mix is recorded"] .dj-btn-primary');
    await sleep(200);
    const saved = await page.evaluate(() => window.__saved);
    ok(saved && saved.size > 0 && /^dj-mix-\d{4}-\d{2}-\d{2}-\d{4}\.webm$/.test(saved.n), 'Save recording → DJ.saveFile(blob, dj-mix-YYYY-MM-DD-HHMM.webm)', saved);
    ok(!(await page.isVisible('.dj-modal[aria-label="Your mix is recorded"]')), 'dialog closes after saving');
    await page.evaluate(() => { DJ.saveFile = DJ.__realSave; });
    await stopAll(page);

    console.log('Help mode');
    await page.evaluate(() => DJ.ctl.set('g.help', 1, 'test'));
    let p = await widgetCenter(page, 'L.play');
    await page.mouse.move(p.x, p.y);
    await sleep(250);
    let tip = await page.evaluate(() => { const t = document.getElementById('help-tip'); return { hidden: t.hidden, text: t.textContent }; });
    ok(!tip.hidden && /PLAY\/PAUSE/.test(tip.text) && /Start or pause the track/.test(tip.text) && /Keyboard\s*Q/.test(tip.text), 'hovering L.play shows label, help text and shortcut Q', tip);
    const before = await C(page, 'd1.playing');
    await page.mouse.down(); await page.mouse.up();
    await sleep(200);
    ok((await C(page, 'd1.playing')) === before, 'clicking a control in help mode does not operate it');
    ok(!(await page.evaluate(() => document.getElementById('help-tip').hidden)), 'tip stays pinned after the tap');
    p = await widgetCenter(page, 'ch1.low');
    const low0 = await C(page, 'ch1.low');
    await page.mouse.move(p.x, p.y); await page.mouse.down();
    tip = await page.evaluate(() => document.getElementById('help-tip').textContent);
    ok(/CH 1 LOW/.test(tip) && /Low EQ/.test(tip), 'knob tip uses the control registry help', tip);
    await page.mouse.move(p.x, p.y - 60, { steps: 5 }); await page.mouse.up();
    ok((await C(page, 'ch1.low')) === low0, 'dragging a knob in help mode does not move it');
    // a data-help element (automix MIX NOW)
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.hover('.ez-am-now');
    await sleep(250);
    tip = await page.evaluate(() => document.getElementById('help-tip').textContent);
    ok(/MIX NOW/.test(tip) && /Space/.test(tip), 'data-help elements get tips too (MIX NOW + shortcut)', tip);
    p = await widgetCenter(page, 'mix.xfader');
    await page.mouse.move(p.x, p.y);
    await sleep(300);
    await page.screenshot({ path: path.join(SHOTS, 'easy-helptip-1440.png') });
    await page.keyboard.press('Escape');
    ok((await C(page, 'g.help')) === 0 && (await page.evaluate(() => document.getElementById('help-tip').hidden)), 'Esc leaves help mode and hides the tip');

    console.log('Keyboard');
    await page.evaluate(() => { document.activeElement && document.activeElement.blur && document.activeElement.blur(); window.scrollTo(0, 0); });
    await page.keyboard.press('q');
    await sleep(120);
    ok((await C(page, 'd1.playing')) === 1, 'Q starts deck 1');
    await page.keyboard.press('q');
    await sleep(120);
    ok((await C(page, 'd1.playing')) === 0, 'Q pauses deck 1');
    await page.keyboard.press('p'); await sleep(120);
    ok((await C(page, 'd2.playing')) === 1, 'P starts deck 2');
    await page.keyboard.press('p'); await sleep(120);
    const x0 = await C(page, 'mix.xfader');
    await page.keyboard.press('x'); await page.keyboard.press('x');
    ok(Math.abs((await C(page, 'mix.xfader')) - (x0 + 0.08)) < 1e-6, 'X nudges the crossfader right');
    await page.keyboard.press('z'); await page.keyboard.press('z');
    ok(Math.abs((await C(page, 'mix.xfader')) - x0) < 1e-6, 'Z nudges it back');
    // pads: 1 = deck A pad 1 (sets a hot cue), Shift+2 = deck B pad 2
    await page.evaluate(() => { for (const n of [1, 2]) DJ.ctl.set('d' + n + '.padmode', 0, 'test'); });
    await page.keyboard.press('1');
    await page.keyboard.press('Shift+2');
    await sleep(150);
    const cues = await page.evaluate(() => [DJ.engine.deckInfo(1).hotcues[0], DJ.engine.deckInfo(2).hotcues[1]]);
    ok(!!cues[0] && !!cues[1], 'digit keys hit deck A pads, Shift+digit deck B pads (hot cues set)', cues);
    // SHIFT layer: Shift+E on deck A = SHIFT+SYNC (make master)
    await page.evaluate(() => { if (DJ.ctl.get('d1.sync_enabled')) { DJ.ctl.press('d1.sync', 1, 't'); DJ.ctl.release('d1.sync', 't'); } });
    await page.keyboard.press('Shift+E');
    await sleep(120);
    ok((await C(page, 'd1.master')) === 1 && (await C(page, 'd1.sync_enabled')) === 1 && (await C(page, 'L.shift')) === 0, 'Shift+E = SHIFT+SYNC on deck A (master), SHIFT not left held');
    // typing guard + Beat Lab guard
    await page.evaluate(() => { const i = document.createElement('input'); i.id = 'tmp-input'; document.body.append(i); i.focus(); });
    await page.keyboard.press('q');
    ok((await C(page, 'd1.playing')) === 0 && (await page.inputValue('#tmp-input')) === 'q', 'keys typed into an input are ignored');
    await page.evaluate(() => { document.getElementById('tmp-input').remove(); DJ.setView('beat-lab'); });
    await sleep(200);
    await page.keyboard.press('KeyQ');
    ok((await C(page, 'd1.playing')) === 0, 'deck keys are ignored in the Beat Lab view');
    await page.evaluate(() => { if (DJ.beatlab && DJ.beatlab.playing) DJ.beatlab.stop(); DJ.setView('booth'); window.scrollTo(0, 0); });
    await sleep(300);
    // '?' opens the guide
    await page.keyboard.press('Shift+Slash');
    await page.waitForSelector('.dj-modal[aria-label="Guide"]', { timeout: 3000 }).catch(() => {});
    const guide = await page.evaluate(() => { const m = document.querySelector('.dj-modal[aria-label="Guide"]'); return m ? m.textContent : ''; });
    ok(/How to DJ in 6 steps/.test(guide) && /Keyboard shortcuts/.test(guide) && /Spotify/.test(guide) && /Start the quick tour/.test(guide) && (await page.$$('.ez-steps li')).length === 6, '? opens the guide: 6 steps, shortcut table, Spotify explainer, tour link');
    ok(!/Pioneer|DDJ|Serato|rekordbox/i.test(guide), 'no brand names in the guide');
    await page.screenshot({ path: path.join(SHOTS, 'easy-guide-1440.png') });
    await page.keyboard.press('Escape');

    console.log('Automix: MIX NOW (BLEND, 8 beats)');
    await stopAll(page);
    await page.evaluate(() => {
      DJ.ctl.set('auto.style', 0, 'test'); DJ.ctl.set('auto.beats', 0, 'test'); DJ.ctl.set('mix.xfader', 0.5, 'test');
      for (const c of [1, 2]) for (const k of ['low', 'mid', 'hi', 'color']) DJ.ctl.set('ch' + c + '.' + k, 0.5, 'test');
      DJ.ctl.press('d1.play', 1, 't'); DJ.ctl.release('d1.play', 't');
    });
    await sleep(1500);
    const pre = await page.evaluate(() => ({ m1: DJ.ctl.get('d1.master'), p2: DJ.ctl.get('d2.playing') }));
    ok(pre.m1 === 1 && pre.p2 === 0, 'deck 1 playing as master, deck 2 stopped');
    await page.click('.ez-am-now');
    const run = await page.evaluate(async () => {
      const samples = [], t0 = performance.now();
      let firstMix = null, sawWaiting = false, lowSwap = null;
      while (performance.now() - t0 < 20000) {
        const s = DJ.easy.automix.state();
        if (s.phase === 'waiting') sawWaiting = true;
        if (s.phase === 'mixing' && !firstMix) {
          await new Promise((r) => setTimeout(r, 400));        // let the start settle (engine phase snap)
          const b1 = DJ.engine.beatAt(1, DJ.engine.getPosition(1)), b2 = DJ.engine.beatAt(2, DJ.engine.getPosition(2));
          firstMix = { S: s.start, beats: s.beats, b1, b2, k0: s.inBeat, ratio: s.ratio, align: (b1 - s.start) * s.ratio - (b2 - s.inBeat) };
        }
        if (s.phase === 'mixing') { samples.push(DJ.ctl.get('mix.xfader')); if (lowSwap == null && DJ.ctl.get('ch2.low') > 0.45) lowSwap = DJ.ctl.get('ch1.low'); }
        if (s.phase === 'idle' && firstMix) break;
        await new Promise((r) => requestAnimationFrame(r));
      }
      return { samples, firstMix, sawWaiting, lowSwap, state: DJ.easy.automix.state(), xf: DJ.ctl.get('mix.xfader'),
        m1: DJ.ctl.get('d1.master'), m2: DJ.ctl.get('d2.master'), p1: DJ.ctl.get('d1.playing'), p2: DJ.ctl.get('d2.playing'),
        eq1: ['low', 'mid', 'hi', 'color'].map((k) => DJ.ctl.get('ch1.' + k)), low2: DJ.ctl.get('ch2.low'), active: DJ.ctl.get('auto.active') };
    });
    ok(run.sawWaiting && !!run.firstMix, 'MIX NOW: waiting → mixing → idle');
    ok(run.firstMix && run.firstMix.S % 4 === 0, 'incoming starts on a bar line of the outgoing deck', run.firstMix);
    ok(run.firstMix && Math.abs(run.firstMix.align) < 0.06, 'incoming deck\'s first downbeat lands on that bar (beat error < 0.06)', run.firstMix);
    const mono = run.samples.every((v, i) => i === 0 || v >= run.samples[i - 1] - 1e-6);
    ok(run.samples.length > 20 && run.samples[0] < 0.2 && mono && run.xf === 1, 'crossfader travels from A (0) to B (1) over the transition, monotonically', { n: run.samples.length, first: run.samples[0], last: run.xf });
    ok(run.samples.some((v) => v > 0.3 && v < 0.7), 'crossfader passes through the middle (not a jump)');
    ok(run.lowSwap != null && run.lowSwap < 0.1, 'bass swap: deck 1 LOW is down when deck 2 LOW comes up', run.lowSwap);
    ok(run.m2 === 1 && run.m1 === 0 && run.p2 === 1 && run.p1 === 0, 'deck 2 is master and playing, deck 1 stopped', run);
    ok(run.eq1.every((v) => v === 0.5) && run.low2 === 0.5, 'outgoing channel EQ/colour reset to centre, incoming LOW back to 0 dB', run.eq1);
    ok(run.active === 0 && /Mixed into deck 2/.test(await page.textContent('.ez-am-status')), 'status: "Mixed into deck 2"');

    console.log('Automix: automatic, phrase-aligned (EQ SWAP, 32 beats) + cancel on manual touch');
    await page.evaluate(() => { DJ.ctl.set('auto.style', 1, 'test'); DJ.ctl.set('auto.beats', 2, 'test'); DJ.ctl.set('auto.on', 1, 'test'); });
    await page.waitForFunction(() => DJ.ctl.get('d1.loaded') && !DJ.ctl.get('d1.playing'), null, { timeout: 8000 }).catch(() => {});
    await sleep(3200);  // preloadNext puts the next track on the free deck (2.5 s after a mix / 0.4 s after switching on)
    const nextUp = await page.evaluate(() => DJ.easy.automix.upNext(3));
    ok(nextUp.length >= 1 && nextUp[0].src === 'deck', 'after the mix the next track is prepared on the free deck', nextUp);
    // jump deck 2 to 28 s before its end (SHIFT + needle while playing)
    await page.evaluate(() => {
      const i = DJ.engine.deckInfo(2);
      DJ.ctl.press('R.shift', 1, 't'); DJ.ctl.set('d2.needle', (i.duration - 28 * i.rate) / i.duration, 't'); DJ.ctl.set('d2.needle', -1, 't'); DJ.ctl.release('R.shift', 't');
    });
    await page.waitForFunction(() => DJ.easy.automix.state().phase === 'waiting', null, { timeout: 12000 }).catch(() => {});
    const sched = await page.evaluate(() => DJ.easy.automix.state());
    ok(sched.phase === 'waiting' && sched.reason === 'auto' && sched.start % 32 === 0 && sched.beats === 32 && sched.out === 2 && sched.in === 1, 'auto-trigger at end − transition − 8 s; start on the next 8-bar phrase', sched);
    const statusWait = await page.textContent('.ez-am-status');
    ok(/comes in on the next phrase/.test(statusWait), 'status explains the wait', statusWait);
    await page.screenshot({ path: path.join(SHOTS, 'easy-automix-wait-1440.png'), clip: { x: 0, y: 0, width: 1440, height: 900 } });
    await page.waitForFunction(() => DJ.easy.automix.state().phase === 'mixing' && DJ.easy.automix.state().progress > 0.12, null, { timeout: 25000 }).catch(() => {});
    const mid = await page.evaluate(() => ({ s: DJ.easy.automix.state(), xf: DJ.ctl.get('mix.xfader'), hi1: DJ.ctl.get('ch1.hi'), p1: DJ.ctl.get('d1.playing') }));
    ok(mid.s.phase === 'mixing' && mid.p1 === 1 && mid.xf > 0.2 && mid.xf < 0.8 && mid.hi1 > 0.02 && mid.hi1 < 0.5, 'EQ SWAP running: crossfader near the middle, incoming highs fading in', mid);
    const barText = await page.textContent('.ez-am-status');
    await page.screenshot({ path: path.join(SHOTS, 'easy-automix-mixing-1440.png') });
    ok(/EQ SWAP · deck 2 → deck 1 · beat \d+ of 32/.test(barText), 'status shows style, direction and beat count', barText);
    await page.evaluate(() => DJ.ctl.set('ch1.hi', 0.8, 'ui'));    // the DJ grabs a knob
    await sleep(100);
    const after = await page.evaluate(() => ({ s: DJ.easy.automix.state(), hi1: DJ.ctl.get('ch1.hi'), active: DJ.ctl.get('auto.active') }));
    ok(after.s.phase === 'idle' && after.hi1 === 0.8 && after.active === 0, 'a manual touch on an automated control cancels the transition and keeps the user\'s value', after);
    ok(/let go: you moved CH 1 HI/.test(await page.textContent('.ez-am-status')), 'status says why automix let go');
    await stopAll(page);

    console.log('Automix: ECHO OUT routes an echo to the outgoing channel and restores the FX unit');
    await page.evaluate(() => {
      for (const c of [1, 2]) for (const k of ['low', 'mid', 'hi', 'color']) DJ.ctl.set('ch' + c + '.' + k, 0.5, 'test');
      DJ.ctl.set('auto.style', 2, 'test'); DJ.ctl.set('auto.beats', 0, 'test'); DJ.ctl.set('mix.xfader', 0, 'test');
      DJ.ctl.press('d1.play', 1, 't'); DJ.ctl.release('d1.play', 't');
    });
    await sleep(800);
    const fxBefore = await page.evaluate(() => DJ.ctl.keys('fx1.').concat(DJ.ctl.keys('fx2.')).filter((k) => !/tap|bpm/.test(k)).map((k) => [k, DJ.ctl.get(k)]).concat([1, 2].flatMap((c) => [1, 2].map((u) => ['ch' + c + '.fx' + u, DJ.ctl.get('ch' + c + '.fx' + u)]))));
    await page.evaluate(() => DJ.easy.mixNow());
    const echo = await page.evaluate(async () => {
      let sawOn = false, t0 = performance.now();
      while (performance.now() - t0 < 15000) {
        const s = DJ.easy.automix.state();
        for (const u of [1, 2]) for (const sl of [1, 2, 3]) if (DJ.ctl.get('fx' + u + '.on' + sl) && DJ.FX_TYPES[DJ.ctl.get('fx' + u + '.type' + sl)] === 'ECHO' && DJ.ctl.get('ch1.fx' + u) && !DJ.ctl.get('ch2.fx' + u)) sawOn = true;
        if (s.phase === 'idle' && performance.now() - t0 > 500) break;
        await new Promise((r) => setTimeout(r, 30));
      }
      return { sawOn, m2: DJ.ctl.get('d2.master'), xf: DJ.ctl.get('mix.xfader') };
    });
    const fxAfter = await page.evaluate((keys) => keys.map(([k]) => [k, DJ.ctl.get(k)]), fxBefore);
    ok(echo.sawOn, 'an ECHO slot was on for the outgoing channel only during the last bar');
    ok(echo.m2 === 1 && echo.xf === 1, 'ECHO OUT ends on deck 2, crossfader on B', echo);
    ok(JSON.stringify(fxAfter) === JSON.stringify(fxBefore), 'FX unit types, levels, timing and routing restored', fxAfter.filter((x, i) => x[1] !== fxBefore[i][1]));
    await stopAll(page);

    console.log('MIDI learn (fake MIDI access)');
    await page.evaluate(() => {
      const input = { id: 'in1', name: 'Test Controller', manufacturer: 'Test', state: 'connected', connection: 'open', onmidimessage: null };
      window.__midiIn = input;
      const access = { inputs: new Map([['in1', input]]), outputs: new Map(), onstatechange: null, sysexEnabled: false };
      navigator.requestMIDIAccess = async () => access;
      window.__send = (bytes) => input.onmidimessage && input.onmidimessage({ data: new Uint8Array(bytes) });
      window.__learned = [];
      DJ.bus.on('midi:learned', (e) => window.__learned.push(e.widget));
      DJ.easy.midi.clear();
    });
    await page.evaluate(() => DJ.easy.midi.learn(true));
    await page.waitForSelector('.ez-learnbar', { timeout: 3000 });
    ok(await page.evaluate(() => DJ.easy.midi.learning && DJ.easy.midi.state === 'on'), 'Learn connects MIDI and shows the learn bar');
    const lowBefore = await C(page, 'ch1.low');
    p = await widgetCenter(page, 'ch1.low');
    await page.mouse.click(p.x, p.y);
    ok((await C(page, 'ch1.low')) === lowBefore && (await page.evaluate(() => DJ.ui.highlighted)) === 'ch1.low', 'clicking a control while learning selects it (highlighted, not operated)');
    ok(/Now move or press the control on your MIDI device for CH 1 LOW/.test(await page.textContent('.ez-learnbar')), 'learn bar asks for the hardware control');
    await page.evaluate(() => window.__send([0xb0, 21, 90]));
    p = await widgetCenter(page, 'L.play');
    await page.mouse.click(p.x, p.y);
    await page.evaluate(() => { window.__send([0x90, 60, 100]); });
    p = await widgetCenter(page, 'L.jog');
    await page.mouse.click(p.x, p.y);
    await page.evaluate(() => { window.__send([0xb0, 22, 1]); });
    p = await widgetCenter(page, 'lib.browse');
    await page.mouse.click(p.x + 18, p.y + 18);
    await page.evaluate(() => { window.__send([0xb0, 23, 1]); });
    await page.screenshot({ path: path.join(SHOTS, 'easy-midilearn-1440.png') });
    await page.click('.ez-learnbar .dj-btn-primary');
    const maps = await page.evaluate(() => DJ.easy.midi.mappings);
    ok(maps.length === 4 && maps[0].w === 'ch1.low' && maps[0].m === 'abs' && maps[0].s === 0xb0 && maps[0].d === 21, 'CC 21 → CH 1 LOW (absolute)', maps[0]);
    ok(maps[1] && maps[1].w === 'L.play' && maps[1].m === 'btn' && maps[1].s === 0x90 && maps[1].d === 60, 'Note C4 → PLAY (button)', maps[1]);
    ok(maps[2] && maps[2].w === 'L.jog' && maps[2].m === 'rel', 'jog CC learned as a relative encoder', maps[2]);
    ok(maps[3] && maps[3].w === 'lib.browse' && maps[3].m === 'rel', 'BROWSE CC learned as a relative encoder', maps[3]);
    ok((await page.evaluate(() => window.__learned)).join() === 'ch1.low,L.play,L.jog,lib.browse', 'midi:learned emitted per mapping');
    ok(await page.evaluate(() => JSON.parse(localStorage.getItem('djb.midi.map')).length === 4), 'mappings saved in localStorage');
    ok(!(await page.evaluate(() => DJ.easy.midi.learning)) && !(await page.isVisible('.ez-learnbar')), 'Done leaves learn mode');
    await page.evaluate(() => window.__send([0xb0, 21, 0]));
    ok((await C(page, 'ch1.low')) === 0, 'CC value 0 → knob at minimum');
    await page.evaluate(() => window.__send([0xb0, 21, 64]));
    ok((await C(page, 'ch1.low')) === 0.5, 'CC value 64 → centre detent exactly');
    await page.evaluate(() => window.__send([0xb0, 21, 127]));
    ok((await C(page, 'ch1.low')) === 1, 'CC value 127 → maximum');
    await page.evaluate(() => { window.__send([0xb0, 21, 64]); window.__send([0x90, 60, 127]); });
    await sleep(60);
    ok((await C(page, 'd1.playing')) === 1, 'note on → PLAY pressed (deck 1 plays)');
    await page.evaluate(() => { window.__send([0x80, 60, 0]); window.__send([0x90, 60, 127]); window.__send([0x90, 60, 0]); });
    await sleep(60);
    ok((await C(page, 'd1.playing')) === 0, 'note off / note-on velocity 0 release; second press pauses');
    const pos0 = await page.evaluate(() => DJ.engine.getPosition(1));
    await page.evaluate(() => { for (let i = 0; i < 20; i++) window.__send([0xb0, 22, 5]); });
    await sleep(150);
    const pos1 = await page.evaluate(() => DJ.engine.getPosition(1));
    ok(pos1 > pos0 + 1, 'relative jog CC (1..63 = clockwise) searches the paused deck forward', { pos0, pos1 });
    await page.evaluate(() => { for (let i = 0; i < 20; i++) window.__send([0xb0, 22, 123]); });
    await sleep(150);
    const pos2 = await page.evaluate(() => DJ.engine.getPosition(1));
    ok(pos2 < pos1 - 1, 'relative jog CC (65..127 = counter-clockwise) searches back', { pos1, pos2 });
    const browsed = await page.evaluate(() => { const got = []; const off = DJ.ctl.on('lib.browse', (v) => got.push(v)); window.__send([0xb0, 23, 2]); window.__send([0xb0, 23, 127]); off(); return got; });
    ok(browsed.join() === '1,1,-1', 'relative BROWSE CC → lib.browse impulses (+2, −1)', browsed);
    ok(await page.evaluate(() => DJ.easy.midi.handle({ data: [0xf8] }) === false && DJ.easy.midi.handle([0xb0, 99, 3]) === false), 'clock / unmapped messages are ignored');

    console.log('Settings');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.click('#tb-settings');
    await page.waitForSelector('.dj-modal[aria-label="Settings"]');
    const heads = await page.$$eval('.ez-settings .ez-sec h3', (hs) => hs.map((x) => x.textContent));
    ok(['Audio outputs', 'Headphones', 'Mixing helpers', 'Latency', 'MIDI controller', 'Recording', 'Reset'].every((x) => heads.includes(x)), 'settings has outputs, headphones, helpers, latency, MIDI, recording, reset', heads);
    ok((await page.$$('.ez-outs select')).length === 3, 'master / headphones / booth output selects');
    ok(/\d+ ms/.test(await page.textContent('.ez-lat-big')), 'latency readout in ms', await page.textContent('.ez-lat-big'));
    ok((await page.$$('.ez-maptable tbody tr')).length === 4 && /Test Controller/.test(await page.textContent('.ez-midi')), 'MIDI devices and the 4 mappings are listed');
    const sw = await page.$$eval('.ez-switch', (b) => b.map((x) => x.getAttribute('aria-label') + '=' + x.getAttribute('aria-checked')));
    ok(sw.includes('Split cue=false') && sw.includes('Easy mode=true') && sw.includes('Quantize=true') && sw.includes('Auto gain=true') && sw.includes('4-deck screen=false'), 'switches mirror the controls', sw);
    await page.click('.ez-switch[aria-label="Quantize"]');
    ok((await C(page, 'g.quantize')) === 0 && (await page.getAttribute('.ez-switch[aria-label="Quantize"]', 'aria-checked')) === 'false', 'Quantize switch toggles g.quantize');
    await page.click('.ez-switch[aria-label="Quantize"]');
    await page.evaluate(() => DJ.ctl.set('ch3.hi', 0.1, 'test'));
    await page.click('.ez-settings button:text-is("Reset controls")');
    ok((await C(page, 'ch3.hi')) === 0.5, 'Reset controls returns knobs to their defaults');
    const nTracks = await page.evaluate(() => DJ.library.tracks.length);
    await page.click('.ez-settings button:text-is("Clear library")');
    const q = await page.textContent('.ez-confirm-q');
    ok(/Delete all \d+ tracks/.test(q), 'Clear library asks in the page first', q);
    await page.screenshot({ path: path.join(SHOTS, 'easy-settings-1440.png') });
    await page.click('.ez-confirm:has(.ez-confirm-q) button:text-is("Cancel")');
    ok((await page.evaluate(() => DJ.library.tracks.length)) === nTracks, 'Cancel keeps the library');
    await page.evaluate(() => document.querySelector('.dj-modal-body').scrollTo(0, 0));
    await page.screenshot({ path: path.join(SHOTS, 'easy-settings-top-1440.png') });
    await page.keyboard.press('Escape');

    console.log('Tour');
    await page.evaluate(() => DJ.easy.startTour(0));
    await sleep(400);
    const steps = [];
    for (let i = 0; i < 5; i++) {
      steps.push(await page.evaluate(() => ({ hl: DJ.ui.highlighted, title: document.querySelector('.ez-tour-title').textContent, ring: !!document.querySelector('.cx-hl') })));
      if (i === 3) await page.screenshot({ path: path.join(SHOTS, 'easy-tour-1440.png') });
      if (i < 4) { await page.click('.ez-tour .dj-btn-primary'); await sleep(250); }
    }
    ok(steps.map((s) => s.hl).join() === 'd1.load,L.play,R.sync,mix.xfader,L.pad1', 'tour highlights load → play → sync → crossfader → pads', steps.map((s) => s.hl));
    ok(steps.every((s) => s.ring), 'highlight ring drawn on every step');
    const box = await page.evaluate(() => { const c = document.querySelector('.ez-tour').getBoundingClientRect(); const w = DJ.ui.widgets.get('L.pad1').el.getBoundingClientRect(); return { overlap: !(c.right < w.left || c.left > w.right || c.bottom < w.top || c.top > w.bottom), inView: c.top >= 0 && c.bottom <= innerHeight }; });
    ok(!box.overlap && box.inView, 'step card sits next to the highlighted control, in view', box);
    await page.click('.ez-tour button:text-is("Back")');
    ok((await page.evaluate(() => DJ.ui.highlighted)) === 'mix.xfader', 'Back goes to the previous step');
    await page.click('.ez-tour .dj-btn-primary');
    await page.click('.ez-tour .dj-btn-primary');  // Done
    ok(!(await page.$('.ez-tour')) && (await page.evaluate(() => DJ.ui.highlighted)) == null, 'Done closes the tour and clears the highlight');

    ok(errs.length === 0, 'desktop: no console errors / page errors', errs);
    await ctx.close();

    /* ================================================================ phone */
    console.log('Phone 390×844');
    const ph = await newPage(browser, { width: 390, height: 844 }, { touch: true });
    const pp = ph.page;
    await pp.waitForSelector('.ez-offer', { timeout: 15000 }).catch(() => {});
    ok(await pp.isVisible('.ez-offer'), 'first visit: a small tour offer card appears');
    ok(await pp.evaluate(() => localStorage.getItem('djb.easy.tourOffered') === 'true'), 'offer remembered (shown once)');
    ok(await pp.evaluate(() => document.documentElement.scrollWidth <= 390), 'no sideways scroll at 390px');
    await pp.screenshot({ path: path.join(SHOTS, 'easy-offer-390.png') });
    await pp.click('.ez-offer .dj-btn-primary');
    await sleep(900);
    ok(await pp.evaluate(() => !!document.querySelector('.ez-tour.ez-tour-dock') && DJ.ui.highlighted === 'd1.load'), 'tour starts docked at the bottom on phones');
    await pp.click('.ez-tour .dj-btn-primary'); await sleep(1100);
    const vis = await pp.evaluate(() => { const c = document.querySelector('.ez-tour').getBoundingClientRect(); const w = DJ.ui.widgets.get('L.play').el.getBoundingClientRect(); return { wTop: w.top, wBottom: w.bottom, cTop: c.top }; });
    ok(vis.wBottom <= vis.cTop + 2 && vis.wTop >= 0, 'highlighted PLAY is visible above the docked card', vis);
    await pp.screenshot({ path: path.join(SHOTS, 'easy-tour-390.png') });
    await pp.click('.ez-tour-x');
    ok(!(await pp.$('.ez-tour-spacer')) && (await pp.$$('#toasts .dj-toast')).length === 0, 'closing the tour removes its spacer and shows no "done" toast');
    // help tip by tapping
    await pp.evaluate(() => { window.scrollTo(0, 0); DJ.ctl.set('g.help', 1, 'test'); });
    await sleep(200);
    p = await widgetCenter(pp, 'mix.xfader');
    await pp.touchscreen.tap(p.x, p.y);
    await sleep(250);
    const tip390 = await pp.evaluate(() => { const t = document.getElementById('help-tip'); const r = t.getBoundingClientRect(); return { hidden: t.hidden, text: t.textContent, left: r.left, right: r.right }; });
    ok(!tip390.hidden && /CROSSFADER/.test(tip390.text) && tip390.left >= 0 && tip390.right <= 390, 'tap shows the tip, kept inside the screen', tip390);
    ok((await C(pp, 'mix.xfader')) === 0.5, 'tap in help mode did not move the crossfader');
    await pp.screenshot({ path: path.join(SHOTS, 'easy-helptip-390.png') });
    await pp.evaluate(() => DJ.ctl.set('g.help', 0, 'test'));
    await pp.evaluate(() => window.scrollTo(0, 0));
    await pp.click('#tb-settings');
    await pp.waitForSelector('.dj-modal[aria-label="Settings"]');
    ok(await pp.evaluate(() => { const m = document.querySelector('.dj-modal').getBoundingClientRect(); return m.left >= 0 && m.right <= 390; }), 'settings fit the phone screen');
    await pp.screenshot({ path: path.join(SHOTS, 'easy-settings-390.png') });
    await pp.evaluate(() => document.querySelector('.dj-modal-body').scrollTo(0, 900));
    await pp.screenshot({ path: path.join(SHOTS, 'easy-settings-390-b.png') });
    await pp.keyboard.press('Escape');
    await pp.evaluate(() => { const b = document.getElementById('automix-bar'); b.scrollIntoView({ block: 'start' }); window.scrollBy(0, -60); });
    await pp.screenshot({ path: path.join(SHOTS, 'easy-automix-390.png') });
    ok(await pp.evaluate(() => document.documentElement.scrollWidth <= 390), 'still no sideways scroll');
    ok(ph.errs.length === 0, 'phone: no console errors / page errors', ph.errs);
    await ph.ctx.close();
  } catch (e) {
    fails++;
    console.error('  FAIL (exception)', e);
  } finally {
    if (browser) await browser.close();
    srv.kill();
  }
  console.log('\n' + passes + ' passed, ' + fails + ' failed');
  process.exit(fails ? 1 : 0);
})();
