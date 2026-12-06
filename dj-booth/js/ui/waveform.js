// Stacked scrolling waveforms: one lane per visible deck with a centre playhead, beat grid
// (bar numbers on downbeats), memory/hot cue and loop overlays, slip ghost, and a phase
// meter against the tempo master. Drag a lane to scrub (paused) or nudge (playing);
// Ctrl/⌘ + wheel or the +/− buttons zoom.
//
// Performance: each lane's waveform is rendered once into 512 px tiles (ImageData, no
// per-column string allocation) and blitted every frame; only grid lines and markers are
// drawn live. Tiles are invalidated when zoom, lane height, style or analysis change.

import { bus } from '../core/bus.js';
import { settings } from '../core/store.js';
import { h, onFrame, clamp, HOTCUE_COLORS, DECK_COLORS } from '../core/util.js';
import { acceptDrops, deckVisible } from './deck.js';

const ZOOMS = [2, 4, 8, 16, 32];
const TILE = 512;            // tile width in device pixels
const MAX_TILES = 10;        // per lane; far tiles are evicted

// ------------------------------------------------------------------ waveform rendering

// Band colours per style: [r, g, b] for low, mid, high.
const STYLE = {
  '3band': { low: [38, 104, 255], mid: [255, 159, 46], high: [240, 242, 246] },
  blue: { body: [49, 126, 245], top: [176, 214, 255] },
};

/**
 * Draw the waveform for track time [t0, t1) into a 2D context of W×H device pixels,
 * mirrored around the centre. `wave` is analysis.wave. Uses ImageData (fast, no allocations
 * per column). `gain` scales the height (1 = full lane).
 */
export function drawWave(g, wave, t0, t1, W, H, style = 'rgb', gain = 0.94) {
  if (!wave || W < 1 || H < 2) return;
  const img = g.createImageData(W, H), px = img.data;
  const { rate, peak, low, mid, high } = wave;
  const nF = peak.length, mid0 = H / 2, half = (H / 2) * gain;
  const dt = (t1 - t0) / W;
  const span = (x, a, r, gg, b, alpha = 255) => {
    const hh = Math.max(0, Math.min(mid0, a * half));
    if (hh < 0.5) return;
    const y0 = Math.max(0, Math.floor(mid0 - hh)), y1 = Math.min(H, Math.ceil(mid0 + hh));
    // Glossy body: bright, slightly whitened core fading to a deeper edge, with a lit rim pixel.
    for (let y = y0; y < y1; y++) {
      const o = (y * W + x) * 4, d = Math.abs(y + 0.5 - mid0) / hh;
      const k = 1.18 - 0.5 * d, wsh = d < 0.35 ? (0.35 - d) * 0.5 : 0;
      const rim = (y === y0 || y === y1 - 1) ? 0.35 : 0;
      px[o] = Math.min(255, r * k + (255 - r) * (wsh + rim)); px[o + 1] = Math.min(255, gg * k + (255 - gg) * (wsh + rim));
      px[o + 2] = Math.min(255, b * k + (255 - b) * (wsh + rim)); px[o + 3] = alpha;
    }
  };
  for (let x = 0; x < W; x++) {
    const ta = t0 + x * dt;
    let f0 = Math.floor(ta * rate), f1 = Math.floor((ta + dt) * rate);
    if (f1 <= f0) f1 = f0 + 1;
    if (f1 <= 0 || f0 >= nF) continue;
    f0 = Math.max(0, f0); f1 = Math.min(nF, f1);
    let p = 0, lo = 0, mi = 0, hi = 0;
    for (let f = f0; f < f1; f++) {
      if (peak[f] > p) p = peak[f];
      if (low[f] > lo) lo = low[f];
      if (mid[f] > mi) mi = mid[f];
      if (high[f] > hi) hi = high[f];
    }
    p /= 255; lo /= 255; mi /= 255; hi /= 255;
    if (style === '3band') {
      const c = STYLE['3band'];
      span(x, lo, c.low[0], c.low[1], c.low[2]);
      span(x, mi * 0.78, c.mid[0], c.mid[1], c.mid[2]);
      span(x, hi * 0.55, c.high[0], c.high[1], c.high[2]);
    } else if (style === 'blue') {
      const c = STYLE.blue;
      span(x, p, c.body[0], c.body[1], c.body[2]);
      span(x, Math.min(p, hi) * 0.6, c.top[0], c.top[1], c.top[2]);
    } else {
      // RGB: lows red-orange, mids green, highs blue. Squared band levels sharpen the hue so
      // kicks read warm and hats read cool; the height is the peak.
      const wl = lo * lo, wm = mi * mi * 1.35, wh = hi * hi * 1.7, ws = wl + wm + wh + 1e-6;
      const r = (wl * 255 + wm * 120 + wh * 40) / ws, gg = (wl * 52 + wm * 235 + wh * 170) / ws, b = (wl * 36 + wm * 70 + wh * 255) / ws;
      span(x, p, r, gg, b);
    }
  }
  g.putImageData(img, 0, 0);
}

// ------------------------------------------------------------------ lanes

export function mountWaves(root, engine) {
  root.replaceChildren();
  const lanes = engine.decks.map((deck, i) => makeLane(deck, i));
  const zoomIn = h('button', { type: 'button', class: 'wv-zoom', title: 'Zoom in (Ctrl/⌘ + wheel)', 'aria-label': 'Zoom in', onclick: () => stepZoom(-1) }, '+');
  const zoomOut = h('button', { type: 'button', class: 'wv-zoom', title: 'Zoom out', 'aria-label': 'Zoom out', onclick: () => stepZoom(1) }, '−');
  const zoomVal = h('span', { class: 'wv-zoomval num' });
  root.append(h('div', { class: 'wv-lanes' }, lanes.map(l => l.el)), h('div', { class: 'wv-side' }, zoomIn, zoomVal, zoomOut));

  const showZoom = () => { zoomVal.textContent = String(settings.get('waveformZoom') * 2); };
  function stepZoom(d) {
    const z = settings.get('waveformZoom');
    let k = ZOOMS.indexOf(z);
    if (k < 0) k = ZOOMS.findIndex(x => x >= z);
    settings.set('waveformZoom', ZOOMS[clamp(k + d, 0, ZOOMS.length - 1)]);
  }
  settings.on('waveformZoom', () => { showZoom(); lanes.forEach(l => l.invalidate()); });
  settings.on('waveformStyle', () => lanes.forEach(l => l.invalidate()));
  showZoom();
  root.addEventListener('wheel', e => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    stepZoom(e.deltaY > 0 ? 1 : -1);
  }, { passive: false });

  bus.on('deck:loaded', e => lanes[e.deck]?.setAnalysis(e.analysis || null));
  bus.on('deck:unloaded', e => lanes[e.deck]?.setAnalysis(null));

  onFrame(() => { for (const l of lanes) l.draw(); });

  function makeLane(deck, i) {
    const s = deck.state;
    const cv = h('canvas', { class: 'wv-cv' });
    const el = h('div', { class: 'wave-lane', dataset: { deck: String(i) }, style: { cssText: `--dc: var(--deck-${i + 1})` }, 'aria-label': `Deck ${i + 1} waveform` }, cv);
    acceptDrops(el, i);
    const g = cv.getContext('2d');
    let analysis = null, W = 0, H = 0, dpr = 1, sized = false;
    let tiles = new Map(), tilePps = 0; // tile index -> canvas, for pixels-per-second tilePps
    const labels = [];                   // cached bar-number strings
    const label = b => labels[b] || (labels[b] = String(b));
    new ResizeObserver(() => { sized = false; }).observe(el);

    const invalidate = () => { tiles = new Map(); tilePps = 0; };
    const beatLen = () => (s.baseBpm > 0 ? 60 / s.baseBpm : 0.5);
    const pps = () => W / (2 * settings.get('waveformZoom') * beatLen()); // device px per track second

    function tile(k, p) {
      let t = tiles.get(k);
      if (t) return t;
      if (tiles.size >= MAX_TILES) {
        let far = null, fd = -1;
        for (const key of tiles.keys()) { const d = Math.abs(key - k); if (d > fd) { fd = d; far = key; } }
        tiles.delete(far);
      }
      t = document.createElement('canvas');
      t.width = TILE; t.height = H;
      drawWave(t.getContext('2d'), analysis.wave, k * TILE / p, (k + 1) * TILE / p, TILE, H, settings.get('waveformStyle'));
      tiles.set(k, t);
      return t;
    }

    // drag: scrub when paused, nudge when playing
    cv.addEventListener('pointerdown', e => {
      if (e.button !== 0 || !s.loaded) return;
      e.preventDefault(); cv.setPointerCapture(e.pointerId);
      let x0 = e.clientX;
      el.classList.add('is-drag');
      cv.onpointermove = ev => {
        const dx = (ev.clientX - x0) * dpr; x0 = ev.clientX;
        const sec = -dx / pps();
        if (s.playing) deck.nudge(sec); else deck.seekRel(sec);
      };
      cv.onpointerup = cv.onpointercancel = () => { cv.onpointermove = null; el.classList.remove('is-drag'); };
    });

    function draw() {
      if (!deckVisible(i)) return;
      if (!sized) {
        sized = true;
        dpr = window.devicePixelRatio || 1;
        const w = Math.max(1, Math.round(el.clientWidth * dpr)), hh = Math.max(1, Math.round(el.clientHeight * dpr));
        if (w !== cv.width || hh !== cv.height) { cv.width = w; cv.height = hh; invalidate(); }
        W = w; H = hh;
      }
      g.fillStyle = '#07080a';
      g.fillRect(0, 0, W, H);
      const cx = Math.round(W / 2);
      if (!s.loaded) {
        g.fillStyle = '#1c1f25'; g.fillRect(0, H >> 1, W, 1);
        g.fillStyle = DECK_COLORS[i]; g.fillRect(0, 0, 3 * dpr, H);
        drawPlayhead(cx);
        return;
      }
      const p = pps(), pos = s.position, X = t => cx + (t - pos) * p;
      const tL = pos - cx / p, tR = pos + (W - cx) / p;

      // waveform tiles
      if (analysis?.wave) {
        if (Math.abs(p - tilePps) > 1e-6) { invalidate(); tilePps = p; }
        const k0 = Math.floor(tL * p / TILE), k1 = Math.floor(tR * p / TILE);
        for (let k = Math.max(0, k0); k <= k1; k++) {
          if (k * TILE / p > s.duration) break;
          g.drawImage(tile(k, p), Math.round(X(k * TILE / p)), 0);
        }
      } else {
        g.fillStyle = '#2a2e36'; g.fillRect(0, H >> 1, W, 1);
      }

      // played part: slightly dimmed
      g.fillStyle = 'rgba(7,8,10,0.35)';
      g.fillRect(0, 0, cx, H);

      // loop region
      const l = s.loop;
      if (l && X(l.out) > 0 && X(l.in) < W) {
        const a = Math.max(0, X(l.in)), b = Math.min(W, X(l.out));
        g.fillStyle = l.active ? 'rgba(61,220,132,0.16)' : 'rgba(126,132,145,0.12)';
        g.fillRect(a, 0, b - a, H);
        g.fillStyle = l.active ? '#3ddc84' : '#7e8491';
        g.fillRect(Math.round(X(l.in)), 0, dpr, H);
        g.fillRect(Math.round(X(l.out)) - dpr, 0, dpr, H);
      }

      // beat grid
      if (s.baseBpm > 0) {
        const bl = 60 / s.baseBpm, off = s.beatOffset;
        const n0 = Math.ceil((tL - off) / bl), n1 = Math.floor((tR - off) / bl);
        const barPx = 4 * bl * p;
        const every = barPx > 34 * dpr ? 1 : barPx > 12 * dpr ? 4 : 8; // bar labels thinned when zoomed out
        g.font = `600 ${Math.round(9 * dpr)}px "JetBrains Mono", monospace`;
        g.textBaseline = 'top';
        for (let n = n0; n <= n1; n++) {
          const x = Math.round(X(off + n * bl));
          const down = ((n % 4) + 4) % 4 === 0;
          if (down) {
            g.fillStyle = 'rgba(238,240,244,0.42)';
            g.fillRect(x, 0, dpr, H);
            const bar = n / 4 + 1;
            if (bar >= 1 && (bar - 1) % every === 0) {
              g.fillStyle = 'rgba(238,240,244,0.55)';
              g.fillText(label(bar), x + 3 * dpr, 2 * dpr);
            }
          } else if (bl * p > 6 * dpr) {
            g.fillStyle = 'rgba(238,240,244,0.14)';
            g.fillRect(x, H - 6 * dpr, dpr, 6 * dpr);
            g.fillRect(x, 0, dpr, 4 * dpr);
          }
        }
      }

      // memory cue + hot cues
      const mx = Math.round(X(s.cuePoint));
      if (mx > -8 && mx < W + 8) {
        g.fillStyle = '#ff9f2e';
        g.fillRect(mx, 0, dpr, H);
        g.beginPath(); g.moveTo(mx - 5 * dpr, H); g.lineTo(mx + 5 * dpr, H); g.lineTo(mx, H - 6 * dpr); g.fill();
      }
      g.textBaseline = 'middle';
      g.font = `700 ${Math.round(9 * dpr)}px "JetBrains Mono", monospace`;
      for (let k = 0; k < 8; k++) {
        const c = s.cues[k];
        if (!c) continue;
        const x = Math.round(X(c.time));
        if (x < -20 || x > W + 4) continue;
        g.fillStyle = c.color || HOTCUE_COLORS[k];
        g.fillRect(x, 0, dpr, H);
        g.fillRect(x, H - 12 * dpr, 11 * dpr, 12 * dpr);
        g.fillStyle = '#0b0c0e';
        g.fillText(label(k + 1), x + 3 * dpr, H - 6 * dpr);
      }

      // slip ghost
      if (s.slip) {
        const gx = Math.round(X(s.slipPosition));
        if (Math.abs(gx - cx) > dpr && gx >= 0 && gx < W) { g.fillStyle = 'rgba(238,240,244,0.5)'; g.fillRect(gx, 0, dpr, H); }
      }

      drawPlayhead(cx);
      if (settings.get('showPhaseMeter')) drawPhase();
      g.fillStyle = DECK_COLORS[i]; g.fillRect(0, 0, 3 * dpr, H);
    }

    function drawPlayhead(cx) {
      g.fillStyle = '#ffffff';
      g.fillRect(cx - dpr, 0, 2 * dpr, H);
      g.beginPath(); g.moveTo(cx - 5 * dpr, 0); g.lineTo(cx + 5 * dpr, 0); g.lineTo(cx, 5 * dpr); g.fill();
    }

    // Phase meter (bottom-left): 4 beat cells, this deck's beat filled, the master's beat outlined,
    // and a centre-zero bar showing how far this deck's beats are ahead (right) or behind (left).
    function drawPhase() {
      const ph = deck.getPhase();
      if (ph == null) return;
      const m = engine.masterTempo();
      const md = m && m.deck !== i ? engine.decks[m.deck] : null;
      const mph = md ? md.getPhase() : null;
      const cw = 22 * dpr, ch = 4 * dpr, x0 = 8 * dpr, y0 = H - ch - 3 * dpr;
      g.fillStyle = 'rgba(7,8,10,0.75)';
      g.fillRect(x0 - 3 * dpr, y0 - 3 * dpr, cw * 4 + 6 * dpr + (mph != null ? 70 * dpr : 0), ch + 6 * dpr);
      const beat = Math.floor(ph * 4);
      for (let b = 0; b < 4; b++) {
        g.fillStyle = b === beat ? DECK_COLORS[i] : '#2a2e36';
        g.fillRect(x0 + b * cw, y0, cw - 2 * dpr, ch);
      }
      if (mph == null) return;
      const mb = Math.floor(mph * 4);
      g.fillStyle = '#eef0f4';
      g.fillRect(x0 + mb * cw, y0 + ch + dpr, cw - 2 * dpr, dpr);
      let d = (ph - mph) * 4; d -= Math.round(d); // beat offset in -0.5..0.5
      const bx = x0 + cw * 4 + 8 * dpr, bw = 60 * dpr, c = bx + bw / 2;
      g.fillStyle = '#2a2e36'; g.fillRect(bx, y0 + ch / 2 - dpr / 2, bw, dpr);
      g.fillStyle = Math.abs(d) < 0.02 ? '#3ddc84' : Math.abs(d) < 0.08 ? '#e8d33a' : '#ff4d4d';
      const len = clamp(d, -0.5, 0.5) * bw;
      g.fillRect(Math.min(c, c + len), y0, Math.max(dpr, Math.abs(len)), ch);
      g.fillStyle = '#eef0f4'; g.fillRect(c, y0 - dpr, dpr, ch + 2 * dpr);
    }

    return { el, draw, invalidate, setAnalysis(a) { analysis = a; invalidate(); } };
  }
}
