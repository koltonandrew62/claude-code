/* Warehouse — sequencing, transport clock, offline render and file export */
(function () {
  'use strict';
  const HS = window.HS;

  /* how many bars in a row (before `bar`) use the same pattern slot */
  function runIndex(arr, bar) {
    const s = arr[bar];
    let k = 0;
    for (let b = bar - 1; b >= 0 && arr[b] === s; b--) k++;
    return k;
  }

  /* everything that plays at global step g */
  HS.stepEvents = function (P, g, mode) {
    const ev = [], pos = {};
    for (const tr of HS.TRACKS) {
      let slot, ps;
      if (mode === 'song') {
        const bar = g >> 4, arr = P.arr.tracks[tr];
        slot = bar < arr.length ? arr[bar] : -1;
        if (slot == null || slot < 0) { pos[tr] = -1; continue; }
        const pat = HS.getPat(P, tr, slot), bars = Math.max(1, Math.ceil(pat.len / 16));
        ps = (runIndex(arr, bar) % bars) * 16 + (g & 15);
        if (ps >= pat.len) { pos[tr] = -1; continue; }
      } else {
        slot = P.sel.slot[tr];
        ps = g % HS.getPat(P, tr, slot).len;
      }
      pos[tr] = ps;
      const pat = HS.getPat(P, tr, slot);
      if (tr === 'drums') {
        for (const id of HS.DRUMS) {
          const L = pat.d[id], v = L.v[ps];
          if (v > 0) ev.push({ k: 'd', id, v, p: L.p[ps], r: L.r[ps] || 1, ps });
        }
      } else {
        for (const n of pat.n) if (n.s === ps) ev.push({ k: 'n', tr, n });
      }
    }
    return { ev, pos };
  };

  HS.autoValue = function (P, g) {
    const f = P.arr.filt, bar = g >> 4;
    const a = f[bar];
    if (a == null) return null;
    const b = f[bar + 1];
    return b == null ? a : a + (b - a) * ((g & 15) / 16);
  };

  HS.swingOffset = (P, g) => ((g & 1) ? (P.swing / 100 - 0.5) * 2 * (15 / P.bpm) : 0);

  /* FX lane: a run of 'R' bars makes one long riser that peaks into the bar after the run */
  HS.scheduleFx = function (E, P, bar, t0) {
    const fx = P.arr.fx, f = fx && fx[bar];
    if (!f || !E.fxHit) return;
    const barSec = 16 * (15 / P.bpm);
    if (f === 'R') {
      if (bar > 0 && fx[bar - 1] === 'R') return;
      let n = 1;
      while (bar + n < fx.length && fx[bar + n] === 'R') n++;
      E.fxHit('R', t0, n * barSec);
    } else E.fxHit(f, t0, barSec);
  };

  /* schedule step g at time t0 into engine E */
  HS.scheduleStep = function (E, P, g, t0, mode, opts) {
    const sd = 15 / P.bpm, t = t0 + HS.swingOffset(P, g);
    const { ev, pos } = HS.stepEvents(P, g, mode);
    const hit = {};
    for (const e of ev) {
      if (e.k === 'd') {
        if (e.p < 100 && Math.random() * 100 >= e.p) continue;
        hit.drums = true;
        for (let i = 0; i < e.r; i++) {
          const tt = t + (i * sd) / e.r;
          E.drum(e.id, tt, i ? e.v * 0.8 : e.v);
          if (e.id === 'kick' && P.sc.src === 'kick') E.duck(tt);
        }
      } else {
        const n = e.n;
        hit[e.tr] = true;
        const te = t0 + n.l * sd + HS.swingOffset(P, g + n.l) - 0.004;
        E.note(e.tr, n.p, t, te, n.v, n.sl);
      }
    }
    if (P.sc.src === 'quarter' && (g & 3) === 0) E.duck(t0);
    if (mode === 'song') {
      E.autoFilter(HS.autoValue(P, g), t0);
      if ((g & 15) === 0) HS.scheduleFx(E, P, g >> 4, t0);
    }
    if (opts && opts.metro && (g & 3) === 0) E.click(t0, (g & 15) === 0);
    pos.hit = hit;
    return pos;
  };

  /* ---------- realtime transport ---------- */
  function ticker(fn) {
    let w = null, iv = null;
    try {
      const src = 'let id=null;onmessage=e=>{clearInterval(id);if(e.data==="start")id=setInterval(()=>postMessage(0),20)}';
      w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      w.onmessage = fn;
    } catch (e) { w = null; }
    return {
      start() { if (w) w.postMessage('start'); else { clearInterval(iv); iv = setInterval(fn, 20); } },
      stop() { if (w) w.postMessage('stop'); clearInterval(iv); }
    };
  }

  class Transport {
    constructor(app) {
      this.app = app;
      this.playing = false;
      this.q = [];
      this.cur = null;
      this.g = 0;
      this.next = 0;
      this.clock = ticker(() => this.tick());
    }
    get P() { return this.app.proj; }
    get E() { return this.app.engine; }
    play(fromG) {
      const ctx = this.app.ctx, P = this.P;
      this.mode = P.mode;
      this.g = fromG != null ? fromG : this.mode === 'song' ? P.arr.start * 16 : 0;
      this.next = ctx.currentTime + 0.06;
      this.q = [];
      this.cur = null;
      this.playing = true;
      this.clock.start();
      this.tick();
    }
    stop() {
      this.playing = false;
      this.clock.stop();
      this.q = [];
      this.cur = null;
      if (this.E) this.E.stopAll();
    }
    tick() {
      if (!this.playing) return;
      const ctx = this.app.ctx, P = this.P;
      while (this.next < ctx.currentTime + 0.12) {
        const pos = HS.scheduleStep(this.E, P, this.g, this.next, this.mode, { metro: P.metro });
        this.q.push({ t: this.next, g: this.g, pos, sd: 15 / P.bpm, mode: this.mode });
        this.next += 15 / P.bpm;
        this.g++;
        if (this.mode === 'song') {
          const L = P.arr.loop;
          if (P.loopOn && L && this.g >= L[1] * 16) this.g = L[0] * 16;
          else if (this.g >= P.arr.len * 16) this.g = P.loopOn && L ? L[0] * 16 : 0;
        } else if (this.g >= 64 * 3) this.g -= 64 * 3;
      }
    }
    /* latest step that is audible now */
    current() {
      if (!this.playing) return null;
      const now = this.app.ctx.currentTime;
      while (this.q.length && this.q[0].t <= now) this.cur = this.q.shift();
      return this.cur;
    }
  }
  HS.Transport = Transport;

  /* ---------- offline render ---------- */
  HS.render = async function (P, opt, onProgress) {
    const sr = opt.sr || 44100, mode = opt.mode, sd = 15 / P.bpm;
    const fromBar = mode === 'song' ? opt.from || 0 : 0;
    const bars = opt.bars, steps = bars * 16, tail = opt.tail == null ? 3.5 : opt.tail;
    const dur = 0.05 + steps * sd + tail;
    const oc = new OfflineAudioContext(2, Math.ceil(dur * sr), sr);
    const E = new HS.Engine(oc, P, true);
    if (HS.voxBuffer) E.setVox(await HS.voxBuffer(P));
    let done = 0;
    const until = (tEnd) => {
      while (done < steps && 0.05 + done * sd < tEnd) {
        HS.scheduleStep(E, P, fromBar * 16 + done, 0.05 + done * sd, mode, null);
        done++;
      }
    };
    const chunk = 2;
    let chunked = typeof oc.suspend === 'function';
    until(chunk * 2);
    if (chunked) {
      try {
        for (let tt = chunk; tt < dur; tt += chunk) {
          const T = tt;
          oc.suspend(T).then(() => { until(T + chunk * 2); if (onProgress) onProgress(T / dur); oc.resume(); });
        }
      } catch (e) { chunked = false; }
    }
    if (!chunked) until(Infinity);
    const buf = await oc.startRendering();
    if (onProgress) onProgress(1);
    return buf;
  };

  /* ---------- encoders ---------- */
  HS.encodeWAV = function (buf, bits) {
    const nc = buf.numberOfChannels, sr = buf.sampleRate, n = buf.length, bps = bits / 8;
    const dataLen = n * nc * bps, ab = new ArrayBuffer(44 + dataLen), dv = new DataView(ab);
    const ws = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    ws(0, 'RIFF'); dv.setUint32(4, 36 + dataLen, true); ws(8, 'WAVE'); ws(12, 'fmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, nc, true); dv.setUint32(24, sr, true);
    dv.setUint32(28, sr * nc * bps, true); dv.setUint16(32, nc * bps, true); dv.setUint16(34, bits, true);
    ws(36, 'data'); dv.setUint32(40, dataLen, true);
    const ch = [];
    for (let c = 0; c < nc; c++) ch.push(buf.getChannelData(c));
    let o = 44;
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < nc; c++) {
        let s = ch[c][i];
        if (bits === 16) {
          s += (Math.random() - Math.random()) / 32768;
          s = s < -1 ? -1 : s > 1 ? 1 : s;
          dv.setInt16(o, s < 0 ? s * 32768 : s * 32767, true);
          o += 2;
        } else {
          s = s < -1 ? -1 : s > 1 ? 1 : s;
          const v = Math.round(s < 0 ? s * 8388608 : s * 8388607);
          dv.setUint8(o, v & 255); dv.setUint8(o + 1, (v >> 8) & 255); dv.setUint8(o + 2, (v >> 16) & 255);
          o += 3;
        }
      }
    }
    return new Blob([ab], { type: 'audio/wav' });
  };

  HS.analyze = function (buf) {
    let peak = 0, sum = 0;
    const n = buf.length;
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < n; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; sum += d[i] * d[i]; }
    }
    const rms = Math.sqrt(sum / (n * buf.numberOfChannels));
    return { peak: 20 * Math.log10(peak || 1e-9), rms: 20 * Math.log10(rms || 1e-9), secs: n / buf.sampleRate };
  };

  /* Standard MIDI file, one track per instrument, swing baked into timing */
  HS.encodeMIDI = function (P, mode, fromBar, bars) {
    const PPQ = 96, TPS = 24, GM = { kick: 36, clap: 39, snare: 38, chh: 42, ohh: 46, shk: 70, rim: 37, perc: 63, ride: 51, tom: 47 };
    const tracks = {};
    HS.TRACKS.forEach((t) => (tracks[t] = []));
    const swingT = (g) => ((g & 1) ? Math.round((P.swing / 100 - 0.5) * 2 * TPS) : 0);
    for (let i = 0; i < bars * 16; i++) {
      const g = fromBar * 16 + i, { ev } = HS.stepEvents(P, g, mode), t = i * TPS + swingT(g);
      for (const e of ev) {
        if (e.k === 'd') {
          for (let r = 0; r < e.r; r++) {
            const tt = t + Math.round((r * TPS) / e.r);
            tracks.drums.push([tt, 0x99, GM[e.id], Math.min(127, r ? Math.round(e.v * 0.8) : e.v)], [tt + Math.max(4, Math.round(TPS / e.r / 2)), 0x89, GM[e.id], 0]);
          }
        } else {
          const ci = HS.SYNTHS.indexOf(e.tr), te = (i + e.n.l) * TPS + swingT(g + e.n.l) - 1;
          tracks[e.tr].push([t, 0x90 | ci, e.n.p, Math.min(127, e.n.v)], [te, 0x80 | ci, e.n.p, 0]);
        }
      }
    }
    const vlq = (v) => { const b = [v & 127]; while ((v >>= 7)) b.unshift((v & 127) | 128); return b; };
    const str = (s) => Array.from(s).map((c) => c.charCodeAt(0) & 127);
    const trk = (name, evs) => {
      evs.sort((a, b) => a[0] - b[0] || (a[1] & 0xf0) - (b[1] & 0xf0));
      const out = [0, 0xff, 3, ...vlq(name.length), ...str(name)];
      let last = 0;
      for (const e of evs) { out.push(...vlq(Math.max(0, e[0] - last)), e[1], e[2], e[3]); last = Math.max(last, e[0]); }
      out.push(0, 0xff, 0x2f, 0);
      return out;
    };
    const tempo = Math.round(60000000 / P.bpm);
    const t0 = [0, 0xff, 0x51, 3, (tempo >> 16) & 255, (tempo >> 8) & 255, tempo & 255, 0, 0xff, 0x58, 4, 4, 2, 24, 8, 0, 0xff, 3, ...vlq(P.name.length), ...str(P.name), 0, 0xff, 0x2f, 0];
    const chunks = [t0].concat(HS.TRACKS.map((t) => trk(HS.TRACK_NAMES[t], tracks[t])));
    const bytes = [...str('MThd'), 0, 0, 0, 6, 0, 1, 0, chunks.length, (PPQ >> 8) & 255, PPQ & 255];
    for (const c of chunks) bytes.push(...str('MTrk'), (c.length >>> 24) & 255, (c.length >> 16) & 255, (c.length >> 8) & 255, c.length & 255, ...c);
    return new Blob([new Uint8Array(bytes)], { type: 'audio/midi' });
  };

  /* minimal stored (uncompressed) zip */
  const crcT = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = (u8) => { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = crcT[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  HS.zip = function (files) {
    const parts = [], central = [];
    let off = 0;
    for (const f of files) {
      const name = new TextEncoder().encode(f.name), d = f.data, crc = crc32(d);
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(8, 0, true);
      lh.setUint32(14, crc, true); lh.setUint32(18, d.length, true); lh.setUint32(22, d.length, true); lh.setUint16(26, name.length, true);
      parts.push(lh.buffer, name, d);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true);
      ch.setUint32(16, crc, true); ch.setUint32(20, d.length, true); ch.setUint32(24, d.length, true); ch.setUint16(28, name.length, true);
      ch.setUint32(42, off, true);
      central.push(ch.buffer, name);
      off += 30 + name.length + d.length;
    }
    const cs = central.reduce((a, b) => a + (b.byteLength || b.length), 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, cs, true); end.setUint32(16, off, true);
    return new Blob(parts.concat(central, [end.buffer]), { type: 'application/zip' });
  };

  /* save a file: platform downloads where offered (zipping types it cannot take), else a normal download */
  HS.dl = null;
  HS.inFrame = !!(window.claude && window.claude.use);
  if (HS.inFrame) {
    try { Promise.resolve(window.claude.use('downloads')).then((d) => (HS.dl = d)).catch(() => {}); } catch (e) { /* no capability */ }
  }
  const DIRECT = ['json', 'zip', 'txt', 'webm', 'mp3', 'csv', 'md'];
  HS.saveFile = async function (name, blob) {
    const ext = name.split('.').pop().toLowerCase();
    if (HS.dl) {
      let nm = name, data = blob;
      if (!DIRECT.includes(ext)) {
        data = HS.zip([{ name, data: new Uint8Array(await blob.arrayBuffer()) }]);
        nm = name.replace(/\.[^.]+$/, '') + '.zip';
      }
      try { await HS.dl.save({ filename: nm, data }); return nm; }
      catch (e) { if (e && e.code === 'declined') return null; throw e; }
    }
    if (HS.inFrame) throw new Error('Downloads are not available in this view.');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 5000);
    return name;
  };

  /* integrated loudness of a rendered buffer: K-weighting through an offline graph, 400 ms blocks with 75% overlap, -70 LUFS absolute and -10 LU relative gates */
  HS.loudness = async function (buf) {
    try {
      const sr = buf.sampleRate, ch = buf.numberOfChannels;
      const oc = new OfflineAudioContext(ch, buf.length, sr);
      const src = oc.createBufferSource(); src.buffer = buf;
      const sh = oc.createBiquadFilter(); sh.type = 'highshelf'; sh.frequency.value = 1681; sh.gain.value = 4;
      const hp = oc.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 38; hp.Q.value = 0.5;
      src.connect(sh); sh.connect(hp); hp.connect(oc.destination); src.start();
      const k = await oc.startRendering();
      const B = Math.round(sr * 0.4), H = Math.round(sr * 0.1), d = [];
      for (let c = 0; c < ch; c++) d.push(k.getChannelData(c));
      const blocks = [];
      for (let o = 0; o + B <= k.length; o += H) {
        let s = 0;
        for (const x of d) for (let i = o; i < o + B; i++) s += x[i] * x[i];
        blocks.push(s / B);
      }
      const L = (ms) => -0.691 + 10 * Math.log10(ms || 1e-12);
      const abs = blocks.filter((m) => L(m) > -70);
      if (!abs.length) return null;
      const rel = L(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
      const g = abs.filter((m) => L(m) > rel);
      let sMax = -Infinity;
      for (let i = 0; i + 30 <= blocks.length; i += 5) { let s = 0; for (let j = i; j < i + 30; j += 4) s += blocks[j]; sMax = Math.max(sMax, L(s / Math.ceil(30 / 4))); }
      return { i: L(g.reduce((a, b) => a + b, 0) / g.length), sMax: isFinite(sMax) ? sMax : L(abs.reduce((a, b) => a + b, 0) / abs.length) };
    } catch (e) { return null; }
  };
})();
