/* Controller module test (CommonJS, Playwright).
 *   python3 -m http.server 8102 --bind 127.0.0.1 --directory dj-booth   (in the background)
 *   node test/controller/controller.cjs [port]
 * Phase 1 "isolated": every other module's script is answered with 404 and DJ.engine/DJ.library are stubbed,
 *   so the assertions are deterministic. Phase 2 "integrated": whatever modules exist load normally; checks the
 *   controller boots without errors next to them. Screenshots go to test/shots/. Exits 1 on any failure. */
const { chromium } = require('playwright');
const path = require('path');

const PORT = +(process.argv[2] || 8102);
const BASE = `http://127.0.0.1:${PORT}/index.html#booth`;
const SHOTS = path.join(__dirname, '..', 'shots');
const OTHER = ['deck-dsp', 'synth', 'analysis', 'engine', 'library', 'spotify', 'screen', 'beatlab', 'easy'];

let failures = 0, passes = 0;
const ok = (cond, msg, extra) => {
  if (cond) { passes++; console.log('  ok   ' + msg); }
  else { failures++; console.log('  FAIL ' + msg + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
};
const near = (a, b, eps) => Math.abs(a - b) <= eps;

const WIDGET_IDS = (() => {
  const ids = [];
  for (const S of ['L', 'R']) {
    for (let i = 1; i <= 3; i++) ids.push(S + '.fx_lvl' + i, S + '.fx_on' + i);
    ids.push(S + '.fx_beats', S + '.fx_tap');
    ids.push(...(S === 'L' ? ['L.deck1', 'L.deck3'] : ['R.deck2', 'R.deck4']));
    for (const s of ['vinyl', 'slip', 'censor', 'grid_adjust', 'grid_slide', 'keylock', 'tempo_range', 'needle', 'jog', 'tempo', 'sync',
      'loop_in', 'loop_out', 'reloop', 'autoloop', 'loop_halve', 'loop_double', 'pad_prev', 'pad_next', 'shift', 'cue', 'play']) ids.push(S + '.' + s);
    for (let i = 1; i <= 4; i++) ids.push(S + '.mode' + i);
    for (let i = 1; i <= 8; i++) ids.push(S + '.pad' + i);
  }
  ids.push('lib.browse', 'lib.press', 'lib.back', 'lib.prepare', 'd1.load', 'd2.load', 'd3.load', 'd4.load',
    'mix.sampler_vol', 'mix.sampler_cue', 'mix.osc_noise', 'mix.osc_siren', 'mix.osc_horn', 'mix.osc_laser', 'mix.osc_vol', 'mix.osc_param',
    'mix.mic_on', 'mix.mic_level', 'mix.mic_hi', 'mix.mic_low', 'mix.color_echo', 'mix.color_jet', 'mix.color_pitch', 'mix.color_filter',
    'mix.color_param', 'mix.master', 'mix.booth', 'mix.hp_mix', 'mix.hp_level', 'mix.master_cue', 'mix.split_cue', 'mix.xfader',
    'mix.xf_curve', 'mix.fader_curve', 'g.quantize', 'mix.rec', 'mix.limiter');
  for (let c = 1; c <= 4; c++) for (const s of ['input', 'trim', 'hi', 'mid', 'low', 'color', 'fx1', 'fx2', 'pfl', 'fader', 'xf_assign']) ids.push('ch' + c + '.' + s);
  return ids;
})();

function watchErrors(page, label) {
  const errs = [];
  page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const url = (m.location() && m.location().url) || '';
    // expected: other modules not written yet (404), web fonts (offline test box)
    if (/Failed to load resource/.test(m.text()) && (new RegExp('/src/(' + OTHER.join('|') + ')\\.(js|css)').test(url) || /fonts\.(googleapis|gstatic)/.test(url) || /\.css$/.test(url))) return;
    errs.push('console: ' + m.text() + ' @ ' + url);
  });
  return () => { ok(errs.length === 0, label + ': no console errors / page errors', errs); };
}

async function center(page, id) {
  const b = await page.evaluate((id) => { const r = DJ.ui.widgets.get(id).el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, l: r.left, t: r.top }; }, id);
  return b;
}
async function scrollTo(page, id) {
  await page.evaluate((id) => DJ.ui.widgets.get(id).el.scrollIntoView({ block: 'center', inline: 'nearest' }), id);
  await page.waitForTimeout(30);
}
const frame = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
const get = (page, k) => page.evaluate((k) => DJ.ctl.get(k), k);
const set = (page, k, v, src) => page.evaluate(([k, v, s]) => DJ.ctl.set(k, v, s), [k, v, src || 'test']);
const hasCls = (page, id, cls) => page.evaluate(([id, c]) => DJ.ui.widgets.get(id).el.classList.contains(c), [id, cls]);

async function isolatedPage(browser, vw, vh, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: vw, height: vh }, deviceScaleFactor: opts.dpr || 1, hasTouch: !!opts.touch });
  const page = await ctx.newPage();
  const done = watchErrors(page, opts.label || ('isolated ' + vw));
  await page.route(new RegExp('/src/(' + OTHER.join('|') + ')\\.(js|css)$'), (r) => r.fulfill({ status: 404, contentType: 'text/plain', body: '' }));
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  if (!opts.noStub) {
    await page.addInitScript({ path: path.join(__dirname, 'stub-engine.js') });
    // library stub: records loadToDeck / importFiles
    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        if (DJ.library) return;
        DJ.library = { calls: [], tracks: [], async init() {}, mount() {},
          async loadToDeck(id, n) { DJ.library.calls.push(['load', id, n]); },
          async importFiles(files) { DJ.library.calls.push(['import', files.map((f) => f.name)]); return files.map((f, i) => ({ id: 'imp' + i, hasAudio: true })); } };
      });
    });
  }
  await page.goto(BASE);
  await page.waitForFunction(() => window.DJ && DJ.ui && DJ.ui.ready, null, { timeout: 15000 });
  await frame(page);
  return { page, ctx, done };
}

(async () => {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });

  /* ================= Phase 1: isolated, desktop ================= */
  console.log('\n# isolated 1440×900');
  {
    const { page, ctx, done } = await isolatedPage(browser, 1440, 900);

    /* --- registry --- */
    const reg = await page.evaluate((ids) => {
      const missing = ids.filter((id) => !DJ.ui.widgets.has(id));
      const bad = [];
      for (const [id, w] of DJ.ui.widgets) {
        if (w.id !== id || w.el.getAttribute('data-widget') !== id || !w.el.getAttribute('aria-label') || !w.kind || !w.label) bad.push(id + ':attrs');
        for (const f of ['control', 'press', 'release', 'setNorm', 'nudge']) if (typeof w[f] !== 'function') bad.push(id + ':' + f);
        const k = w.control();
        if (!DJ.ctl.has(k)) bad.push(id + ':control=' + k);
        if (!w.help) bad.push(id + ':help');
      }
      const kinds = {};
      for (const w of DJ.ui.widgets.values()) kinds[w.kind] = (kinds[w.kind] || 0) + 1;
      return { missing, bad, count: DJ.ui.widgets.size, kinds, domCount: document.querySelectorAll('#controller [data-widget]').length };
    }, WIDGET_IDS);
    ok(reg.missing.length === 0, 'every widget id from the spec is registered (' + WIDGET_IDS.length + ' ids, ' + reg.count + ' widgets)', reg.missing);
    ok(reg.bad.length === 0, 'every widget has data-widget, aria-label, label, help, kind, API and a real control key', reg.bad.slice(0, 20));
    ok(reg.domCount === reg.count, 'one [data-widget] element per widget', reg);
    ok(['button', 'knob', 'fader', 'xfader', 'jog', 'pad', 'encoder', 'switch', 'strip'].every((k) => reg.kinds[k] > 0), 'all widget kinds are used', reg.kinds);
    const brand = await page.evaluate(() => /pioneer|ddj|serato|rekordbox/i.test(document.getElementById('controller').textContent + document.getElementById('controller').innerHTML));
    ok(!brand, 'no brand names printed in the controller');

    /* --- PLAY momentary → d1.play, then layer switch → d3.play --- */
    await page.evaluate(() => { window.__log = []; DJ.ctl.onAny((k, v, p, s) => window.__log.push([k, v, s])); });
    const logOf = (k) => page.evaluate((k) => window.__log.filter((e) => e[0] === k).map((e) => e[1]), k);
    await scrollTo(page, 'L.play');
    let c = await center(page, 'L.play');
    await page.mouse.move(c.x, c.y); await page.mouse.down();
    ok((await get(page, 'd1.play')) > 0, 'L.play pointerdown presses d1.play');
    ok(await hasCls(page, 'L.play', 'cx-down'), 'L.play shows depressed while held');
    await page.mouse.up();
    ok((await get(page, 'd1.play')) === 0, 'L.play pointerup releases d1.play');
    c = await center(page, 'L.deck3');
    await page.mouse.click(c.x, c.y);
    ok((await get(page, 'L.deck')) === 3, 'L.deck3 sets L.deck = 3');
    ok((await page.evaluate(() => DJ.ui.widgets.get('L.play').control())) === 'd3.play', 'L.play.control() follows the layer (d3.play)');
    ok((await page.evaluate(() => DJ.ui.widgets.get('L.pad5').control())) === 'd3.pad5', 'L.pad5.control() follows the layer (d3.pad5)');
    c = await center(page, 'L.play');
    await page.mouse.click(c.x, c.y);
    const p3 = await logOf('d3.play'), p1 = await logOf('d1.play');
    ok(p3.length === 2 && p3[0] > 0 && p3[1] === 0, 'after the layer switch L.play presses/releases d3.play', p3);
    ok(p1.length === 2, 'd1.play untouched after the layer switch', p1);
    /* LEDs re-bind immediately */
    await set(page, 'd1.play_led', 1); await set(page, 'd3.play_led', 0); await frame(page);
    ok(!(await hasCls(page, 'L.play', 'cx-on')), 'L.play LED shows deck 3 (off) while layer = 3');
    await set(page, 'd3.play_led', 2); await frame(page);
    ok(await hasCls(page, 'L.play', 'cx-bl'), 'play_led = 2 → L.play blinks (cx-bl)');
    ok(await hasCls(page, 'L.deck3', 'cx-on') && !(await hasCls(page, 'L.deck1', 'cx-on')), 'DECK 3 button lit, DECK 1 dark');
    const deckNum = await page.evaluate(() => document.querySelector('.cx-deck-L .cx-jd-deck b').textContent);
    ok(deckNum === '3', 'on-jog display shows deck 3', deckNum);
    await set(page, 'L.deck', 1, 'midi'); await frame(page);
    ok(await hasCls(page, 'L.play', 'cx-on') && !(await hasCls(page, 'L.play', 'cx-bl')), 'layer change from elsewhere (MIDI) re-binds: deck 1 play LED on');
    /* blink clock: blinking LEDs toggle together */
    await set(page, 'd1.cue_led', 2); await set(page, 'd1.play_led', 2);
    const blink = await page.evaluate(() => new Promise((res) => {
      const st = document.querySelector('.cx-stage'), seen = new Set(); const t0 = performance.now();
      (function f() { seen.add(st.classList.contains('cx-ph')); if (performance.now() - t0 < 700) requestAnimationFrame(f); else res([...seen]); })();
    }));
    ok(blink.length === 2, 'shared blink clock toggles the stage phase class', blink);
    await set(page, 'd1.cue_led', 1); await frame(page);
    ok(await hasCls(page, 'L.cue', 'cx-on'), 'cue_led = 1 → CUE ring lit');

    /* --- channel fader drag / click-to-jump / double-click reset; external moves --- */
    await scrollTo(page, 'ch1.fader');
    const f0 = await get(page, 'ch1.fader');
    const capBox = await page.evaluate(() => { const r = DJ.ui.widgets.get('ch1.fader').el.querySelector('.cx-fader-cap').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await page.mouse.move(capBox.x, capBox.y); await page.mouse.down();
    await page.mouse.move(capBox.x, capBox.y + 30, { steps: 5 }); await page.mouse.up();
    const f1 = await get(page, 'ch1.fader');
    ok(f1 < f0 - 0.1, 'dragging ch1.fader down lowers ch1.fader', { f0, f1 });
    c = await center(page, 'ch1.fader');
    await page.waitForTimeout(400);
    await page.mouse.click(c.x, c.t + 4);
    ok((await get(page, 'ch1.fader')) > 0.95, 'clicking the top of the track jumps the fader to the top', await get(page, 'ch1.fader'));
    await page.waitForTimeout(400);
    await page.mouse.dblclick(c.x, c.t + 4);
    ok(near(await get(page, 'ch1.fader'), 0.85, 0.001), 'double-click resets ch1.fader to its default', await get(page, 'ch1.fader'));
    await set(page, 'ch3.fader', 0.2, 'automix'); await frame(page);
    const tr = await page.evaluate(() => DJ.ui.widgets.get('ch3.fader').el.querySelector('.cx-fader-cap').style.transform);
    ok(/translateY\((\d+\.?\d*)px\)/.test(tr) && parseFloat(/translateY\(([\d.]+)/.exec(tr)[1]) > 100, 'automix move redraws the ch3 fader cap', tr);

    /* --- knob drag, fine mode, wheel, double-click, centre detent --- */
    await scrollTo(page, 'ch2.hi');
    c = await center(page, 'ch2.hi');
    await page.mouse.move(c.x, c.y); await page.mouse.down(); await page.mouse.move(c.x, c.y - 44, { steps: 4 }); await page.mouse.up();
    const hi = await get(page, 'ch2.hi');
    ok(hi > 0.65, 'dragging ch2.hi up raises it', hi);
    await page.keyboard.down('Shift');
    await page.mouse.move(c.x, c.y); await page.mouse.down(); await page.mouse.move(c.x, c.y - 44, { steps: 4 }); await page.mouse.up();
    await page.keyboard.up('Shift');
    const hi2 = await get(page, 'ch2.hi');
    ok(hi2 > hi && hi2 - hi < 0.05, 'SHIFT-drag is fine mode (small change)', { hi, hi2 });
    await page.waitForTimeout(400);
    await page.mouse.dblclick(c.x, c.y);
    ok((await get(page, 'ch2.hi')) === 0.5, 'double-click resets ch2.hi to 0.5');
    await page.mouse.move(c.x, c.y); await page.mouse.wheel(0, -100); await page.waitForTimeout(50);
    ok((await get(page, 'ch2.hi')) > 0.5, 'wheel up turns ch2.hi up', await get(page, 'ch2.hi'));
    await set(page, 'ch2.color', 0.49);
    c = await center(page, 'ch2.color');
    await page.mouse.move(c.x, c.y); await page.mouse.down(); await page.mouse.move(c.x, c.y - 1, { steps: 1 }); await page.mouse.up();
    ok((await get(page, 'ch2.color')) === 0.5, 'centre-detent knob snaps to centre', await get(page, 'ch2.color'));
    await page.evaluate(() => DJ.ui.widgets.get('ch2.trim').el.focus());
    await page.keyboard.press('ArrowUp');
    ok(near(await get(page, 'ch2.trim'), 0.52, 0.001), 'keyboard ArrowUp nudges a focused knob', await get(page, 'ch2.trim'));
    await page.evaluate(() => DJ.ui.widgets.get('ch2.trim').el.blur());
    await frame(page);
    const arc = await page.evaluate(() => DJ.ui.widgets.get('ch2.trim').el.querySelector('.cx-arc-val').style.strokeDasharray);
    ok(/^[\d.]+,? 400$/.test(arc) && near(parseFloat(arc), 5.4, 0.05), 'centre knob draws its arc from the centre (0.52 → 5.4°)', arc);

    /* --- tempo fader: top = minus, detent, centre LED, range cycle, keylock / SHIFT --- */
    await scrollTo(page, 'L.tempo');
    const tc = await page.evaluate(() => { const r = DJ.ui.widgets.get('L.tempo').el.querySelector('.cx-fader-cap').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await page.mouse.move(tc.x, tc.y); await page.mouse.down(); await page.mouse.move(tc.x, tc.y - 40, { steps: 4 }); await page.mouse.up();
    ok((await get(page, 'd1.tempo')) < -0.2, 'pushing the tempo fader up = minus (slower)', await get(page, 'd1.tempo'));
    await page.waitForTimeout(400);
    await page.mouse.dblclick(tc.x, tc.y - 40);
    ok((await get(page, 'd1.tempo')) === 0, 'double-click resets the tempo to 0%');
    await frame(page);
    ok(await page.evaluate(() => DJ.ui.widgets.get('L.tempo').el.querySelector('.cx-fader-led').classList.contains('cx-on')), 'tempo centre LED lit at 0%');
    const r0 = await get(page, 'd1.tempo_range');
    c = await center(page, 'L.tempo_range'); await page.mouse.click(c.x, c.y);
    ok((await get(page, 'd1.tempo_range')) === (r0 + 1) % 4, 'TEMPO RANGE cycles the range', await get(page, 'd1.tempo_range'));
    const kl = await get(page, 'd1.keylock');
    c = await center(page, 'L.keylock'); await page.mouse.click(c.x, c.y);
    ok((await get(page, 'd1.keylock')) === 1 - kl, 'KEY LOCK toggles key lock');
    await page.evaluate(() => DJ.ctl.press('L.shift'));
    const r1 = await get(page, 'd1.tempo_range');
    await page.mouse.click(c.x, c.y);
    ok((await get(page, 'd1.tempo_range')) === (r1 + 1) % 4 && (await get(page, 'd1.keylock')) === 1 - kl, 'SHIFT + KEY LOCK cycles the tempo range instead');
    await frame(page);
    ok(await page.evaluate(() => document.querySelector('.cx-deck-L').classList.contains('cx-shifted')), 'holding SHIFT lights the SHIFT-layer print');
    await page.evaluate(() => DJ.ctl.release('L.shift'));

    /* --- jog: side ring rotation (clockwise = +), top touch, wheel --- */
    await scrollTo(page, 'L.jog');
    const jb = await center(page, 'L.jog');
    const R = jb.w / 2;
    const arcDrag = async (rf, a0, a1, steps) => {
      const pt = (a) => [jb.x + Math.sin(a) * R * rf, jb.y - Math.cos(a) * R * rf];
      await page.mouse.move(...pt(a0)); await page.mouse.down();
      for (let i = 1; i <= steps; i++) await page.mouse.move(...pt(a0 + ((a1 - a0) * i) / steps));
    };
    await page.evaluate(() => { DJ.engine.calls.jog.length = 0; window.__log.length = 0; });
    await arcDrag(0.86, 0, Math.PI / 2, 12);           // quarter turn clockwise on the outer ring
    const touchDuringSide = await get(page, 'd1.jog_touch');
    await page.mouse.up();
    let js = await page.evaluate(() => DJ.engine.calls.jog.reduce((s, c) => [s[0] + c[1], c[0]], [0, 0]));
    ok(near(js[0], 0.25, 0.03) && js[1] === 1, 'outer-ring quarter turn clockwise → engine.jog(1, +≈0.25 rev)', js);
    ok(touchDuringSide === 0, 'outer ring does not touch the top (no jog_touch)');
    await page.evaluate(() => { DJ.engine.calls.jog.length = 0; });
    await arcDrag(0.45, Math.PI, Math.PI / 2, 10);     // quarter turn counter-clockwise on the platter top
    const touchDuringTop = await get(page, 'd1.jog_touch');
    await page.mouse.up();
    js = await page.evaluate(() => DJ.engine.calls.jog.reduce((s, c) => s + c[1], 0));
    ok(touchDuringTop > 0, 'top of the platter presses d1.jog_touch while held');
    ok((await get(page, 'd1.jog_touch')) === 0, 'jog_touch released on pointerup');
    ok(near(js, -0.25, 0.03), 'top counter-clockwise quarter turn → −≈0.25 rev', js);
    await page.evaluate(() => { DJ.engine.calls.jog.length = 0; });
    await page.mouse.move(jb.x, jb.y); await page.mouse.wheel(0, -100); await page.waitForTimeout(50);
    js = await page.evaluate(() => DJ.engine.calls.jog.slice());
    ok(js.length === 1 && js[0][0] === 1 && js[0][1] > 0 && js[0][1] < 0.1, 'wheel over the jog = small clockwise bend', js);
    await page.evaluate(() => { DJ.engine.calls.jog.length = 0; DJ.ui.widgets.get('R.jog').nudge(0.1); DJ.ui.widgets.get('R.jog').nudge(-64); });
    js = await page.evaluate(() => DJ.engine.calls.jog.slice());
    ok(js.length === 2 && js[0][0] === 2 && near(js[0][1], 0.1, 1e-9) && near(js[1][1], -0.5, 1e-9), 'R.jog.nudge(): revolutions, integers = MIDI ticks (1/128 rev)', js);
    /* platter follows playback position: 1.8 s per revolution */
    await page.evaluate(() => { DJ.ctl.set('d1.loaded', 1); DJ.engine.setDeck(1, { pos: 0.45, playing: false }); });
    await frame(page); await frame(page);
    const rot = await page.evaluate(() => document.querySelector('.cx-deck-L .cx-jog-rot').style.transform);
    ok(/rotate\(90(\.0+)?deg\)/.test(rot), 'platter marker at 0.45 s = 90°', rot);

    /* --- pads: velocity, LEDs from padState, deck:pads --- */
    await page.evaluate(() => { DJ.engine.setPad(1, 4, { color: '#3fd463', lit: true, blink: false }); DJ.engine.setPad(1, 6, { color: '#3a8bff', lit: false, blink: false }); DJ.engine.setPad(1, 7, { color: '#ff3b47', lit: true, blink: true }); });
    await frame(page); await frame(page);
    const pads = await page.evaluate(() => [4, 6, 7, 8].map((i) => { const e = DJ.ui.widgets.get('L.pad' + i).el; return [e.className, e.style.getPropertyValue('--pc')]; }));
    ok(/cx-pad-lit/.test(pads[0][0]) && pads[0][1] === '#3fd463', 'pad 4 lit in its colour', pads[0]);
    ok(/cx-pad-dim/.test(pads[1][0]), 'pad 6 dim (colour, not lit)', pads[1]);
    ok(/cx-pad-bl/.test(pads[2][0]), 'pad 7 blinking', pads[2]);
    ok(!/cx-pad-(lit|dim|bl)/.test(pads[3][0]), 'pad 8 dark (no colour)', pads[3]);
    const pc0 = await page.evaluate(() => DJ.engine.calls.padState);
    await page.waitForTimeout(1000);
    const pc1 = await page.evaluate(() => DJ.engine.calls.padState);
    ok(pc1 - pc0 >= 16 * 20 && pc1 - pc0 <= 16 * 40, 'pads polled at ~30 Hz (16 pads)', pc1 - pc0);
    /* synthetic pen with pressure → velocity, and two simultaneous pointers */
    const multi = await page.evaluate(() => {
      const fire = (id, type, pid, x) => { const el = DJ.ui.widgets.get(id).el; const r = el.getBoundingClientRect();
        el.dispatchEvent(new PointerEvent(type, { pointerId: pid, pointerType: x.pt || 'touch', pressure: x.p == null ? 0.5 : x.p, bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10, isPrimary: pid === 21 })); };
      const out = {};
      fire('L.pad1', 'pointerdown', 21, { pt: 'pen', p: 0.3 });
      fire('L.pad2', 'pointerdown', 22, {});
      out.both = [DJ.ctl.get('d1.pad1'), DJ.ctl.get('d1.pad2')];
      fire('L.pad1', 'pointerup', 21, { p: 0 });
      out.after1 = [DJ.ctl.get('d1.pad1'), DJ.ctl.get('d1.pad2')];
      fire('L.pad2', 'pointerup', 22, { p: 0 });
      out.after2 = [DJ.ctl.get('d1.pad1'), DJ.ctl.get('d1.pad2')];
      return out;
    });
    ok(multi.both[0] > 0.3 && multi.both[0] < 0.6 && multi.both[1] === 1, 'two pointers hold two pads; pen pressure 0.3 → velocity ≈0.44', multi);
    ok(multi.after1[0] === 0 && multi.after1[1] === 1 && multi.after2[1] === 0, 'each pointer releases only its own pad', multi);

    /* --- mode buttons + shift-layer colour --- */
    await set(page, 'd1.padmode', 1); await frame(page);
    ok(await hasCls(page, 'L.mode2', 'cx-on') && !(await hasCls(page, 'L.mode1', 'cx-on')), 'padmode 1 lights ROLL');
    await set(page, 'd1.padmode', 5); await frame(page);
    const m5 = await page.evaluate(() => [DJ.ui.widgets.get('L.mode2').el.classList.contains('cx-on'), DJ.ui.widgets.get('L.mode2').el.style.getPropertyValue('--led'), DJ.PAD_MODE_COLORS[5]]);
    ok(m5[0] && m5[1] === m5[2], 'padmode 5 (SAVED LOOP) lights the ROLL button in the shift-layer colour', m5);
    c = await center(page, 'L.mode3'); await page.mouse.click(c.x, c.y);
    const ml = await logOf('d1.mode3');
    ok(ml.length === 2 && ml[0] > 0 && ml[1] === 0, 'SLICER mode button presses/releases d1.mode3', ml);

    /* --- FX section --- */
    await scrollTo(page, 'L.fx_lvl1');
    const lcdText = await page.evaluate(() => document.querySelector('.cx-deck-L .cx-fxlcd').textContent);
    const names = await page.evaluate(() => [1, 2, 3].map((s) => DJ.FX_TYPES[DJ.ctl.get('fx1.type' + s)]));
    ok(names.every((n) => lcdText.includes(n)), 'FX1 readout shows the three effect names', { lcdText, names });
    await set(page, 'fx1.type2', 10); await set(page, 'fx1.beats', 2); await frame(page);
    const lcd2 = await page.evaluate(() => document.querySelector('.cx-deck-L .cx-fxlcd').textContent);
    ok(lcd2.includes('BITCRUSH') && lcd2.includes('1/2 BEAT'), 'FX readout follows type/beats changes', lcd2);
    c = await center(page, 'R.fx_on2'); await page.mouse.click(c.x, c.y);
    ok((await get(page, 'fx2.on2')) === 1, 'R.fx_on2 toggles fx2.on2 (right side = FX2)');
    c = await center(page, 'R.fx_lvl3');
    await page.mouse.move(c.x, c.y); await page.mouse.down(); await page.mouse.move(c.x + 30, c.y, { steps: 3 }); await page.mouse.up();
    ok((await get(page, 'fx2.lvl3')) > 0.6, 'horizontal drag on R.fx_lvl3 raises fx2.lvl3', await get(page, 'fx2.lvl3'));
    c = await center(page, 'L.fx_beats');
    await page.mouse.move(c.x, c.y); await page.mouse.wheel(0, -100); await page.waitForTimeout(50);
    ok((await get(page, 'fx1.beats')) === 3, 'wheel up on the BEATS encoder steps fx1.beats +1', await get(page, 'fx1.beats'));
    await page.mouse.down(); await page.mouse.move(c.x, c.y + 26, { steps: 4 }); await page.mouse.up();
    ok((await get(page, 'fx1.beats')) === 1, 'dragging the BEATS encoder down steps it down', await get(page, 'fx1.beats'));
    c = await center(page, 'L.fx_tap'); await page.mouse.click(c.x, c.y);
    const tl = await logOf('fx1.tap');
    ok(tl.length === 2 && tl[0] > 0 && tl[1] === 0, 'TAP presses/releases fx1.tap', tl);

    /* --- browse encoder: turn + push --- */
    await scrollTo(page, 'lib.browse');
    c = await center(page, 'lib.browse');
    await page.evaluate(() => { window.__log.length = 0; });
    await page.mouse.move(c.x, c.y); await page.mouse.down(); await page.mouse.move(c.x, c.y + 38, { steps: 6 }); await page.mouse.up();
    let bl = await logOf('lib.browse');
    ok(bl.length === 3 && bl.every((v) => v === 1), 'dragging BROWSE down sends three +1 impulses', bl);
    ok((await logOf('lib.press')).length === 0, 'turning does not push');
    await page.mouse.click(c.x, c.y);
    await page.waitForTimeout(200);
    const pl = await logOf('lib.press');
    ok(pl.length === 2 && pl[0] > 0 && pl[1] === 0, 'tapping BROWSE pushes lib.press', pl);
    await page.evaluate(() => { window.__log.length = 0; DJ.ui.widgets.get('lib.browse').nudge(-2); DJ.ui.widgets.get('lib.browse').setNorm(1 / 127); });
    bl = await logOf('lib.browse');
    ok(JSON.stringify(bl) === '[-1,-1,1]', 'lib.browse nudge(-2) / MIDI relative setNorm', bl);
    c = await center(page, 'd2.load'); await page.mouse.click(c.x, c.y);
    const ld = await logOf('d2.load');
    ok(ld.length === 2 && ld[0] > 0, 'LOAD 2 presses d2.load', ld);

    /* --- switches --- */
    c = await center(page, 'ch1.xf_assign');
    await page.mouse.click(c.l + 2, c.y);
    ok((await get(page, 'ch1.xf_assign')) === 0, 'clicking the left of the X-FADER ASSIGN switch → A');
    await page.mouse.click(c.l + c.w - 2, c.y);
    ok((await get(page, 'ch1.xf_assign')) === 2, 'clicking the right → B');
    await page.mouse.click(c.x, c.y);
    ok((await get(page, 'ch1.xf_assign')) === 1, 'clicking the middle → THRU');
    c = await center(page, 'ch4.input'); await page.mouse.click(c.x, c.y);
    ok((await get(page, 'ch4.input')) === 1, 'INPUT switch toggles to BEAT LAB');
    await page.evaluate(() => DJ.ui.widgets.get('ch4.input').setNorm(0));
    ok((await get(page, 'ch4.input')) === 0, 'switch setNorm(0) → DECK');

    /* --- toggles, momentary, LEDs from states --- */
    c = await center(page, 'ch3.pfl'); await page.mouse.click(c.x, c.y); await frame(page);
    ok((await get(page, 'ch3.pfl')) === 1 && (await hasCls(page, 'ch3.pfl', 'cx-on')), 'CUE (headphones) toggles and lights');
    ok((await page.evaluate(() => DJ.ui.widgets.get('ch3.pfl').el.getAttribute('aria-pressed'))) === 'true', 'toggle exposes aria-pressed');
    c = await center(page, 'mix.osc_horn');
    await page.mouse.move(c.x, c.y); await page.mouse.down();
    const hornDown = await get(page, 'mix.osc_horn'); await frame(page);
    const hornLit = await hasCls(page, 'mix.osc_horn', 'cx-on');
    await page.mouse.up();
    ok(hornDown > 0 && hornLit && (await get(page, 'mix.osc_horn')) === 0, 'HORN is held while pressed and lit');
    await set(page, 'mix.color_fx', 0); await frame(page);
    ok((await hasCls(page, 'mix.color_echo', 'cx-on')) && !(await hasCls(page, 'mix.color_filter', 'cx-on')), 'ECHO lit when mix.color_fx = ECHO');
    await set(page, 'mix.recording', 1); await frame(page);
    ok(await hasCls(page, 'mix.rec', 'cx-bl'), 'REC blinks while recording');
    await set(page, 'd1.sync_enabled', 1); await set(page, 'd1.loop_enabled', 1); await set(page, 'd1.loop_beats', 0.25); await frame(page);
    ok(await hasCls(page, 'L.sync', 'cx-on'), 'SYNC lit from d1.sync_enabled');
    ok(await hasCls(page, 'L.reloop', 'cx-on'), 'RELOOP lit while a loop is active');
    ok((await page.evaluate(() => document.querySelector('.cx-deck-L .cx-loop-num').textContent)) === '1/4', 'loop display shows 1/4');
    await set(page, 'd1.slip', 1); await set(page, 'd1.slip_active', 1); await frame(page);
    ok(await hasCls(page, 'L.slip', 'cx-bl'), 'SLIP blinks while slip holds a ghost position');

    /* --- needle strip --- */
    await scrollTo(page, 'L.needle');
    c = await center(page, 'L.needle');
    await page.mouse.move(c.l + c.w * 0.25, c.y); await page.mouse.down();
    const nd = await get(page, 'd1.needle');
    await page.mouse.move(c.l + c.w * 0.75, c.y, { steps: 3 });
    const nd2 = await get(page, 'd1.needle');
    await page.mouse.up();
    ok(near(nd, 0.25, 0.02) && near(nd2, 0.75, 0.02), 'needle strip sends the touched position', { nd, nd2 });
    ok((await get(page, 'd1.needle')) === -1, 'needle released → -1');

    /* --- on-jog display: BPM, remaining time, indicators --- */
    await page.evaluate(() => { DJ.ctl.set('d1.bpm', 126.5); DJ.ctl.set('d1.rate', 1.02); DJ.ctl.set('d1.vinyl', 1); DJ.engine.setDeck(1, { pos: 300, playing: true }); DJ.ctl.set('d1.playing', 1); });
    await page.waitForTimeout(700);
    const jd = await page.evaluate(() => { const r = document.querySelector('.cx-deck-L'); return { bpm: r.querySelector('.cx-jd-bpm').textContent, t: r.querySelector('.cx-jd-time').textContent, pct: r.querySelector('.cx-jd-pct').textContent, ring: r.querySelector('.cx-jog').getAttribute('data-ring'), warn: r.querySelector('.cx-jog').classList.contains('cx-endwarn'), ind: [...r.querySelectorAll('.cx-jd-ind span')].map((s) => s.className) }; });
    ok(jd.bpm === '126.5' && jd.pct === '+2.00%', 'on-jog display shows BPM and pitch %', jd);
    ok(/^-0:1\d\.\d$/.test(jd.t), 'on-jog display shows remaining time', jd.t);
    ok(jd.warn && (jd.ring === '2' || jd.ring === '3'), 'jog ring flashes in the last 30 s', jd);
    ok(jd.ind[0] === 'cx-on' && /cx-on/.test(jd.ind[2]), 'VINYL / SYNC indicators lit', jd.ind);
    await page.evaluate(() => { DJ.engine.setDeck(1, { pos: 74, playing: false }); DJ.ctl.set('d1.playing', 0); });

    /* --- meters --- */
    await page.evaluate(() => { DJ.engine.level = 0.95; });
    await page.waitForTimeout(150);
    const clip = await page.evaluate(() => [...document.querySelectorAll('.cx-mixer .cx-meter-on')].map((e) => e.style.clipPath));
    ok(clip.length === 6, 'six meters (4 channels + master L/R)', clip.length);
    ok(clip.slice(4).every((s) => /inset\(([\d.]+)%/.test(s) && parseFloat(/inset\(([\d.]+)/.exec(s)[1]) <= 27), 'master meter shows a hot level', clip);
    const mc0 = await page.evaluate(() => DJ.engine.calls.meters); await page.waitForTimeout(500);
    const mc1 = await page.evaluate(() => DJ.engine.calls.meters);
    ok(mc1 - mc0 >= 15 && mc1 - mc0 <= 40, 'meters() called once per frame', mc1 - mc0);

    /* --- widget API --- */
    const api = await page.evaluate(() => {
      const W = DJ.ui.widgets, o = {};
      W.get('ch2.trim').setNorm(0.2); o.trim = DJ.ctl.get('ch2.trim');
      W.get('ch2.trim').nudge(0.1); o.trim2 = DJ.ctl.get('ch2.trim');
      W.get('mix.xfader').setNorm(1); o.xf = DJ.ctl.get('mix.xfader');
      W.get('R.tempo').setNorm(0.25); o.tempo = DJ.ctl.get('d2.tempo');
      W.get('R.play').press(0.7); o.play = DJ.ctl.get('d2.play'); W.get('R.play').release(); o.play2 = DJ.ctl.get('d2.play');
      W.get('R.pad3').press(0.4); o.pad = DJ.ctl.get('d2.pad3'); W.get('R.pad3').release();
      const v0 = DJ.ctl.get('d2.vinyl'); W.get('R.vinyl').press(); W.get('R.vinyl').release(); o.vinyl = [v0, DJ.ctl.get('d2.vinyl')];
      W.get('R.deck4').press(); W.get('R.deck4').release(); o.rdeck = DJ.ctl.get('R.deck'); o.rplay = W.get('R.play').control();
      W.get('R.needle').setNorm(0.4); o.needle = DJ.ctl.get('d4.needle'); W.get('R.needle').release(); o.needle2 = DJ.ctl.get('d4.needle');
      W.get('R.jog').press(); o.jt = DJ.ctl.get('d4.jog_touch'); W.get('R.jog').release(); o.jt2 = DJ.ctl.get('d4.jog_touch');
      W.get('R.fx_beats').nudge(1); o.beats = DJ.ctl.get('fx2.beats');
      W.get('ch1.xf_assign').nudge(1); o.xa = DJ.ctl.get('ch1.xf_assign');
      W.get('R.deck2').press(); W.get('R.deck2').release();
      return o;
    });
    ok(near(api.trim, 0.2, 1e-9) && near(api.trim2, 0.3, 1e-9), 'knob setNorm / nudge', api);
    ok(api.xf === 1 && api.tempo === -0.5, 'fader setNorm (xfader, tempo -1..1)', api);
    ok(api.play === 0.7 && api.play2 === 0, 'button press(velocity) / release', api);
    ok(api.pad === 0.4, 'pad press with velocity', api);
    ok(api.vinyl[1] === 1 - api.vinyl[0], 'toggle button press toggles', api);
    ok(api.rdeck === 4 && api.rplay === 'd4.play', 'R.deck4 press switches the right layer', api);
    ok(near(api.needle, 0.4, 1e-9) && api.needle2 === -1, 'strip setNorm / release', api);
    ok(api.jt === 1 && api.jt2 === 0, 'jog press / release = top touch', api);
    ok(api.beats === 5 && api.xa === 2, 'encoder nudge / switch nudge', api);

    /* --- help mode blocks operation --- */
    await set(page, 'g.help', 1);
    await page.evaluate(() => { window.__log.length = 0; });
    c = await center(page, 'R.cue'); await page.mouse.click(c.x, c.y);
    ok((await logOf('d2.cue')).length === 0, 'help mode: tapping a control does not operate it');
    await set(page, 'g.help', 0);

    /* --- drops --- */
    const drop = await page.evaluate(async () => {
      let windowSaw = false;
      const wl = () => { windowSaw = true; };
      window.addEventListener('drop', wl);
      const el = DJ.ui.widgets.get('L.jog').el;
      const dt = new DataTransfer();
      dt.setData('text/x-dj-track', 'trk_42');
      for (const t of ['dragenter', 'dragover']) el.dispatchEvent(new DragEvent(t, { dataTransfer: dt, bubbles: true, cancelable: true }));
      const showing = document.querySelector('.cx-deck-L').classList.contains('cx-dropping');
      const label = document.querySelector('.cx-deck-L .cx-drop').textContent;
      el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      const dt2 = new DataTransfer();
      dt2.items.add(new File(['x'], 'song.mp3', { type: 'audio/mpeg' }));
      const r = document.querySelector('.cx-deck-R .cx-pad1') || DJ.ui.widgets.get('R.pad1').el;
      r.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt2, bubbles: true, cancelable: true }));
      r.dispatchEvent(new DragEvent('drop', { dataTransfer: dt2, bubbles: true, cancelable: true }));
      await new Promise((res) => setTimeout(res, 50));
      window.removeEventListener('drop', wl);
      return { calls: DJ.library.calls, windowSaw, showing, label, after: document.querySelector('.cx-deck-L').classList.contains('cx-dropping') };
    });
    ok(drop.showing && drop.label === 'Load to deck 1' && !drop.after, 'dragging over a deck half shows the drop target', drop);
    ok(JSON.stringify(drop.calls[0]) === '["load","trk_42",1]', 'dropping a library row on the left jog → loadToDeck(id, 1)', drop.calls);
    ok(JSON.stringify(drop.calls.slice(1)) === '[["import",["song.mp3"]],["load","imp0",2]]', 'dropping an audio file on the right deck imports then loads deck 2', drop.calls);
    ok(!drop.windowSaw, 'drop does not propagate to app.js\'s drop-anywhere handler');

    /* --- tour helpers --- */
    const hl = await page.evaluate(() => { DJ.ui.flash('L.sync'); DJ.ui.highlight('mix.xfader'); const r = document.querySelector('.cx-hl'); const o = { has: !!r, id: DJ.ui.highlighted, w: r && r.style.width }; DJ.ui.highlight(null); o.gone = !document.querySelector('.cx-hl'); DJ.ui.highlight('nope'); return o; });
    ok(hl.has && hl.id === 'mix.xfader' && hl.gone, 'highlight(id) draws a ring, highlight(null) removes it', hl);

    /* --- empty deck platter follows the hand --- */
    await page.evaluate(() => { DJ.ctl.set('L.deck', 3); DJ.ctl.set('d3.loaded', 0); });
    await frame(page);
    const a0 = await page.evaluate(() => document.querySelector('.cx-deck-L .cx-jog-rot').style.transform);
    await page.evaluate(() => DJ.ui.widgets.get('L.jog').nudge(0.125));
    await frame(page); await frame(page);
    const a1 = await page.evaluate(() => document.querySelector('.cx-deck-L .cx-jog-rot').style.transform);
    const deg = (t) => parseFloat(/rotate\(([-\d.]+)deg/.exec(t)[1]);
    ok(near(((deg(a1) - deg(a0)) + 360) % 360, 45, 0.1), 'empty deck: the platter turns with the hand (1/8 rev = 45°)', [a0, a1]);
    await set(page, 'L.deck', 1);

    /* --- layout / scaling --- */
    const lay = await page.evaluate(() => ({ s: DJ.ui.scale, sw: document.documentElement.scrollWidth, iw: innerWidth, bar: document.querySelector('.cx-focusbar').hidden, h: document.querySelector('.cx-viewport').style.height }));
    ok(lay.sw <= lay.iw && lay.bar && near(lay.s, (1440 - 20) / 1440, 0.01), 'desktop: scaled to width, no zoom bar, no sideways scroll', lay);

    await set(page, 'd1.play_led', 1); await set(page, 'd1.cue_led', 0); await set(page, 'd1.padmode', 0); await set(page, 'mix.recording', 0); await set(page, 'd1.slip_active', 0);
    await frame(page);
    await page.evaluate(() => document.getElementById('controller').scrollIntoView());
    await page.waitForTimeout(200);
    await (await page.$('#controller')).screenshot({ path: path.join(SHOTS, 'controller-1440.png') });
    done();
    await ctx.close();
  }

  /* ================= Phase 1b: tablet + phone (touch) ================= */
  for (const [vw, vh] of [[1024, 768], [390, 844], [360, 740]]) {
    console.log('\n# isolated ' + vw + '×' + vh + (vw < 900 ? ' (touch)' : ''));
    const { page, ctx, done } = await isolatedPage(browser, vw, vh, { touch: vw < 900, dpr: 2, label: 'isolated ' + vw });
    const lay = await page.evaluate(() => ({ s: DJ.ui.scale, sw: document.documentElement.scrollWidth, iw: innerWidth, bar: document.querySelector('.cx-focusbar').hidden, vh: document.querySelector('.cx-viewport').getBoundingClientRect().height }));
    ok(lay.sw <= lay.iw, 'no sideways page scroll at ' + vw + 'px', lay);
    ok(vw < 900 ? !lay.bar : lay.bar, (vw < 900 ? 'zoom bar shown' : 'zoom bar hidden') + ' at ' + vw + 'px', lay);
    ok(near(lay.vh, 760 * lay.s, 2), 'wrapper height follows the scale', lay);
    if (vw < 900) {
      await page.evaluate(() => document.getElementById('controller').scrollIntoView());
      await (await page.$('#controller')).screenshot({ path: path.join(SHOTS, 'controller-' + vw + '-full.png') });
      await page.click('.cx-focusbar button[data-focus=left]');
      await page.waitForTimeout(100);
      const l = await page.evaluate(() => ({ s: DJ.ui.scale, sw: document.documentElement.scrollWidth, focus: DJ.ui.focus }));
      ok(l.focus === 'left' && l.s > 0.65 && l.sw <= vw, 'deck focus zooms the left deck to the width', l);
      /* real multi-touch through CDP: two fingers on two pads */
      const cdp = await ctx.newCDPSession(page);
      await page.evaluate(() => DJ.ui.widgets.get('L.pad6').el.scrollIntoView({ block: 'center' }));
      await page.waitForTimeout(50);
      const p1 = await center(page, 'L.pad1'), p2 = await center(page, 'L.pad6');
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p1.x, y: p1.y, id: 1 }, { x: p2.x, y: p2.y, id: 2 }] });
      const held = [await get(page, 'd1.pad1'), await get(page, 'd1.pad6')];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForTimeout(30);
      const rel = [await get(page, 'd1.pad1'), await get(page, 'd1.pad6')];
      ok(held[0] > 0 && held[1] > 0 && rel[0] === 0 && rel[1] === 0, 'two-finger touch holds two pads at once', { held, rel });
      /* touch drag on a knob */
      await page.click('.cx-focusbar button[data-focus=mixer]');
      await page.waitForTimeout(100);
      await page.evaluate(() => DJ.ui.widgets.get('ch1.low').el.scrollIntoView({ block: 'center' }));
      await page.waitForTimeout(50);
      const k = await center(page, 'ch1.low');
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: k.x, y: k.y, id: 3 }] });
      for (let i = 1; i <= 5; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: k.x, y: k.y + i * 8, id: 3 }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      ok((await get(page, 'ch1.low')) < 0.4, 'touch-dragging ch1.low down cuts the bass', await get(page, 'ch1.low'));
      await page.evaluate(() => document.getElementById('controller').scrollIntoView());
      await (await page.$('#controller')).screenshot({ path: path.join(SHOTS, 'controller-' + vw + '-mixer.png') });
      /* highlight a widget outside the focused region switches the zoom to it */
      await page.evaluate(() => DJ.ui.highlight('R.play'));
      ok((await page.evaluate(() => DJ.ui.focus)) === 'right', 'highlight() zooms to the region of the widget');
      await page.evaluate(() => DJ.ui.highlight('R.cue'));
      const kept = await page.evaluate(() => DJ.ui.focus);
      await page.evaluate(() => DJ.ui.highlight(null));
      const back = await page.evaluate(() => ({ f: DJ.ui.focus, hl: DJ.ui.highlighted, ring: !!document.querySelector('.cx-hl') }));
      ok(kept === 'right' && back.f === 'mixer' && !back.hl && !back.ring, 'highlight(null) restores the zoom the user had picked', { kept, back });
      await page.evaluate(() => DJ.ui.setFocus('all'));
    } else {
      await page.evaluate(() => document.getElementById('controller').scrollIntoView());
      await (await page.$('#controller')).screenshot({ path: path.join(SHOTS, 'controller-' + vw + '.png') });
    }
    done();
    await ctx.close();
  }

  /* ================= Phase 1c: no engine, no library at all ================= */
  console.log('\n# no engine / no library');
  {
    const { page, ctx, done } = await isolatedPage(browser, 1280, 800, { noStub: true, label: 'no engine' });
    const r = await page.evaluate(async () => {
      const w = DJ.ui.widgets;
      w.get('L.jog').nudge(0.2); w.get('L.pad1').press(); w.get('L.pad1').release();
      const el = w.get('R.jog').el, dt = new DataTransfer(); dt.setData('text/x-dj-track', 'x');
      el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      await new Promise((res) => setTimeout(res, 300));
      return { n: w.size, engine: !!DJ.engine, toast: document.getElementById('toasts').textContent };
    });
    ok(r.n === 169 && !r.engine, 'controller builds and works without any engine', r);
    ok(/library is not available/.test(r.toast), 'dropping without a library explains it in a toast', r.toast);
    done();
    await ctx.close();
  }

  /* ================= Phase 2: integrated (whatever modules exist) ================= */
  console.log('\n# integrated (real modules where present)');
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const done = watchErrors(page, 'integrated');
    await page.goto(BASE);
    await page.waitForFunction(() => window.DJ && DJ.ui && DJ.ui.ready, null, { timeout: 20000 });
    await page.waitForTimeout(2500);
    const info = await page.evaluate(() => ({ engine: !!DJ.engine, library: !!DJ.library, easy: !!DJ.easy, n: DJ.ui.widgets.size }));
    console.log('  modules:', JSON.stringify(info));
    ok(info.n === 169, 'controller boots next to the other modules', info);
    const jogOk = await page.evaluate(() => {
      if (!DJ.engine || typeof DJ.engine.jog !== 'function') return 'skip';
      const calls = []; const orig = DJ.engine.jog;
      DJ.engine.jog = function (n, d) { calls.push([n, d]); return orig.call(this, n, d); };
      DJ.ui.widgets.get('L.jog').nudge(0.01);
      DJ.engine.jog = orig;
      return calls.length === 1 && calls[0][0] === DJ.ctl.get('L.deck') ? 'ok' : JSON.stringify(calls);
    });
    ok(jogOk === 'ok' || jogOk === 'skip', 'L.jog drives the real engine.jog (' + jogOk + ')');
    await page.evaluate(() => document.getElementById('controller').scrollIntoView());
    await page.waitForTimeout(300);
    await (await page.$('#controller')).screenshot({ path: path.join(SHOTS, 'controller-integrated.png') });
    done();
    await ctx.close();
  }

  await browser.close();
  console.log('\n' + passes + ' passed, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
