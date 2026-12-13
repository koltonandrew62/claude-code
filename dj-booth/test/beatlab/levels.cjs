/* Dev helper: render every DJ.synth sound and print peak / RMS / NaN, plus batch render timing. */
const { chromium } = require('playwright');
const PORT = +(process.argv[2] || 8103);
(async () => {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errs.push(m.text()); });
  await page.goto(`http://127.0.0.1:${PORT}/test/beatlab/blank.html`);
  const res = await page.evaluate(async () => {
    const out = [];
    for (const [id, s] of Object.entries(DJ.synth.SOUNDS)) {
      const o = Object.assign({ vel: 1, bpm: 128 }, s.params);
      if (s.cat === 'bass') { o.note = 33; o.dur = 0.4; }
      if (s.cat === 'chord') { o.notes = [57, 60, 64, 67]; o.dur = 0.5; }
      if (s.cat === 'lead') { o.note = 69; o.dur = 0.3; }
      if (s.voice === 'riser' || s.voice === 'downlifter' || s.voice === 'sweep') o.dur = 2;
      const t0 = performance.now();
      const b = await DJ.synth.renderOneShot(id, o);
      const ms = performance.now() - t0;
      let pk = 0, ss = 0, nan = 0;
      for (let c = 0; c < 2; c++) { const d = b.getChannelData(c); for (let i = 0; i < d.length; i++) { const x = d[i]; if (x !== x) nan++; const a = Math.abs(x); if (a > pk) pk = a; ss += x * x; } }
      out.push([id, s.voice, pk.toFixed(3), (Math.sqrt(ss / (b.length * 2))).toFixed(3), b.duration.toFixed(2), nan, ms.toFixed(0)]);
    }
    return out;
  });
  for (const r of res) console.log(r.join('\t'));
  console.log('errors:', errs);
  await browser.close();
})();
