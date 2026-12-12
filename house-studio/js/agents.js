/* Warehouse — AI Crew: eight Claude Opus 5.5 agents that read the project and edit it through a small command language */
(function () {
  'use strict';
  const HS = window.HS, h = HS.h, $ = HS.$;
  const MODEL = 'claude-opus-5-5';
  const LS_KEY = 'warehouse.anthropicKey';
  const A = () => HS.app;

  /* ---------- the crew ---------- */
  const IC = {
    producer: '<svg viewBox="0 0 24 24"><path d="M4 18V9M9 18V5M14 18v-7M19 18V8"/></svg>',
    drums: '<svg viewBox="0 0 24 24"><ellipse cx="12" cy="9" rx="8" ry="3"/><path d="M4 9v6c0 1.7 3.6 3 8 3s8-1.3 8-3V9M7 3l3 5M17 3l-3 5"/></svg>',
    harmony: '<svg viewBox="0 0 24 24"><path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/></svg>',
    topline: '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0013 0M12 17.5V21"/></svg>',
    fx: '<svg viewBox="0 0 24 24"><path d="M3 19c6 0 9-14 18-14M14 19l3-3 3 3M17 16v5"/></svg>',
    board: '<svg viewBox="0 0 24 24"><path d="M6 3v18M12 3v18M18 3v18"/><rect x="4" y="13" width="4" height="3" rx="1"/><rect x="10" y="7" width="4" height="3" rx="1"/><rect x="16" y="11" width="4" height="3" rx="1"/></svg>',
    designer: '<svg viewBox="0 0 24 24"><path d="M2 12c2.5-6 4.5-6 7 0s4.5 6 7 0 4-4 6-2"/><circle cx="12" cy="12" r="1.2"/></svg>',
    master: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M12 12l4.5-4.5M7 16.5h10"/></svg>'
  };
  const CREW = [
    {
      id: 'producer', grp: 'studio', name: 'Producer', role: 'Arrangement, energy & vibe', color: '#ff5a36',
      desc: 'Owns the big picture: tempo, key, song length, which pattern plays in which bar, sections, builds and drops.',
      job: 'You are the executive producer. You shape the arrangement for the dance floor: 8/16-bar phrases, an intro DJs can mix, builds that tension up (filter, risers, drums dropping out), drops that land on bar 1 of a phrase, breakdowns that let the hook breathe, and an outro. You may also pick sounds, tempo and key to fit the requested style.',
      cmds: ['bpm', 'swing', 'key', 'length', 'clips', 'sections', 'section', 'fx', 'filter', 'preset', 'kit', 'groove', 'vox', 'mode', 'select'],
      chips: ['Arrange a full festival tech house track', 'Make the drop hit harder', 'Add a breakdown and a long build', 'Radio edit: tighten it to about 3 minutes']
    },
    {
      id: 'drums', grp: 'studio', name: 'Drum Programmer', role: 'Grooves, fills & percussion', color: '#ff6a4d',
      desc: 'Writes kick, clap, hats, ride, shakers, rims, congas and toms: grooves, ghost notes, chance, ratchets and fills.',
      job: 'You are a house drum programmer. Keep the four-on-the-floor kick solid unless asked; place claps/snares on 2 and 4, offbeat open hats, shuffling 16th closed hats and shakers with ghost velocities, syncopated rims and congas. Use chance (probability) and ratchets for movement, and write fills or snare rolls in spare slots (e.g. D–H) so the producer can place them before drops. A ride on the offbeats lifts a drop; toms and congas make fills. You may start a pattern from the beat library (groove command) and then reshape its rows so it fits the track.',
      cmds: ['groove', 'drums', 'chance', 'ratchet', 'kit', 'swing', 'set', 'clips', 'select'], sets: [/^kit\./],
      clipTracks: ['drums'],
      chips: ['Rolling tech house groove in pattern A', 'Snare roll build in pattern D', 'More swing and ghost hats', 'Big room kick and claps']
    },
    {
      id: 'harmony', grp: 'studio', name: 'Harmony & Bass', role: 'Chords, stabs & basslines', color: '#c6e85c',
      desc: 'Writes the chord progressions (keys, pads) and the basslines that lock with the kick.',
      job: 'You write harmony and bass for house music. Basslines avoid the kick on the downbeats (offbeat or rolling 16ths), sit in octave 1–2 and outline the chord roots; chords are voiced in octave 3–5 with smooth voice leading; stabs are short and syncopated; pads hold long notes. Stay in the project key and scale.',
      cmds: ['notes', 'preset', 'clips', 'select'], noteTracks: ['bass', 'keys', 'pad'], presetTracks: ['bass', 'keys', 'pad'], clipTracks: ['bass', 'keys', 'pad'],
      chips: ['Emotional minor progression in keys + pad', 'Rolling offbeat bassline', 'Piano house stabs', 'Uplifting chords for the drop']
    },
    {
      id: 'topline', grp: 'studio', name: 'Topline & Vocal', role: 'Hooks, leads & vocal chops', color: '#ffcf5c',
      desc: 'Writes lead melodies and vocal-chop hooks, and sets up the vocal sampler.',
      job: 'You write toplines: short, singable, repetitive hooks with call-and-response phrasing, rhythmic vocal chops that sit between the kick and clap, and festival leads for drops. On the Vocal track in pitch mode a note re-pitches the vocal sample (root note = original pitch); in slice mode notes pick slices chromatically up from the root; in cycle mode each note plays the next slice. Stay in key.',
      cmds: ['notes', 'preset', 'vox', 'set', 'clips', 'select'], noteTracks: ['lead', 'vox'], presetTracks: ['lead', 'vox'], clipTracks: ['lead', 'vox'], sets: [/^synths\.vox\.p\./],
      chips: ['Catchy vocal chop hook', 'Festival lead for the drop', 'Call-and-response between vox and lead', 'Pitched chop riff for the breakdown']
    },
    {
      id: 'fx', grp: 'studio', name: 'FX & Transitions', role: 'Risers, impacts & sweeps', color: '#62e6c4',
      desc: 'Places risers, impacts and downlifters, draws DJ-filter automation, and sets reverb and delay throws.',
      job: 'You handle transitions: risers (R) on the bar(s) right before a drop, impacts (I) on the drop downbeat, downlifters (D) going into breakdowns, low-pass filter sweeps opening across builds, high-pass dips before drops, and reverb/delay settings and sends for throws. Keep the drops clean (filter open = 0.5).',
      cmds: ['fx', 'filter', 'set'], sets: [/^fx\./, /^mixer\.[a-z]+\.(rev|del)$/],
      chips: ['Risers and impacts on every drop', 'Filter sweep into the breakdown', 'Vocal reverb and delay throws', 'Downlifter into the break']
    },
    {
      id: 'board', grp: 'tech', name: 'Sound Board Engineer', role: 'Mixing console', color: '#5ec8ff',
      desc: 'Runs the mixing desk: gain staging, EQ, panning, sends, sidechain pump, mute and solo, on every channel.',
      job: 'You are the mix engineer at the sound board. Balance levels so the kick and bass lead (kick usually loudest), carve EQ space (low cut on everything but kick and bass, cut mud around 200–400 Hz with the mid band), pan percussion for width while keeping kick, bass, clap and vocal centred, set reverb/delay sends, and set the sidechain pump per channel (bass, pads and chords pump most). Use the analysis numbers: aim for drop RMS around −9 to −11 dB with peaks under −0.3 dBFS before mastering, and fix any band that is out of balance.',
      cmds: ['set'], sets: [/^mixer\.(?!master\.)[a-z]+\.[a-z]+$/, /^fx\.(revRet|delRet)$/, /^sc\./], analysis: true,
      chips: ['Balance the whole mix', 'Make room for the vocal', 'Tighten the low end (kick vs bass)', 'Wider stereo image']
    },
    {
      id: 'designer', grp: 'tech', name: 'Sound Designer', role: 'Synth patches & drum voices', color: '#a68cff',
      desc: 'Tweaks oscillators, filters, envelopes, unison and FM on the synths, the vocal sampler, and every drum voice.',
      job: 'You are a synth and drum sound designer for club music. You know subtractive and FM synthesis: unison detune and width for supersaws, filter cutoff/resonance/envelope for plucks and acid, short amp envelopes for stabs, sub oscillators for bass weight, drive for grit; and drum voice tuning, decay, tone, snap and drive. Start from presets when they fit, then refine with set commands.',
      cmds: ['set', 'preset', 'kit', 'vox'], sets: [/^synths\.[a-z]+\.p\.[a-zA-Z0-9]+$/, /^kit\.[a-z]+\.[a-z]+$/],
      chips: ['Grittier, rolling bass', 'Brighter, wider festival lead', 'Punchier kick and snappier clap', 'Warmer, slower pad']
    },
    {
      id: 'master', grp: 'tech', name: 'Mastering Tech', role: 'Master bus & loudness', color: '#ff7ab8',
      desc: 'Sets the master chain (glue compressor, warmth, limiter ceiling, DJ filter), the pump, and the return FX.',
      job: 'You are the mastering engineer. Use the analysis: for club/festival masters aim for a drop RMS around −8 to −9 dB with the ceiling at −0.3 dB; for streaming, about −11 dB RMS with a −1.0 dB ceiling. Glue adds bus compression, warmth adds saturation before the limiter; too much of either flattens the transients. The DJ filter must stay open (0.5) unless asked. You may adjust the pump depth/release and the return FX levels.',
      cmds: ['set'], sets: [/^mixer\.master\.[a-z]+$/, /^sc\./, /^fx\./], analysis: true,
      chips: ['Club-ready loudness', 'Streaming-friendly master', 'More glue and warmth', 'Check for clipping and fix it']
    }
  ];

  /* ---------- parameter ranges for `set` ---------- */
  const R = (min, max, int) => ({ min, max, int });
  const MIX = { vol: R(-40, 6), pan: R(-1, 1), lc: R(20, 1000), lo: R(-12, 12), mid: R(-12, 12), hi: R(-12, 12), rev: R(0, 1), del: R(0, 1), sc: R(0, 1), mute: R(0, 1, 1), solo: R(0, 1, 1) };
  const MASTER = { vol: R(-24, 6), filter: R(0, 1), glue: R(0, 1), drive: R(0, 1), ceil: R(-3, 0) };
  const FXR = { revSize: R(0, 1), revDamp: R(0, 1), revPre: R(0, 0.2), revRet: R(-40, 6), delDiv: R(0, 5, 1), delFb: R(0, 0.9), delTone: R(0, 1), delRet: R(-40, 6) };
  const SCR = { depth: R(0, 1), rel: R(0.03, 0.6), src: ['kick', 'quarter'] };
  const WAVES = ['sawtooth', 'square', 'triangle', 'sine', 'pulse', 'organ', 'fm'];
  const SYN = {
    mono: R(0, 1, 1), glide: R(0.005, 0.5), w1: WAVES, o1: R(-3, 2, 1), uni: R(1, 7, 1), spread: R(0, 50), width: R(0, 1), w2: WAVES.slice(0, 6), semi: R(-24, 24, 1),
    fine: R(-50, 50), mix2: R(0, 1), sub: R(0, 1), fmr: R(0.5, 8), fmi: R(0, 8), fmd: R(0.02, 3), ftype: ['lowpass', 'bandpass', 'highpass'], slope: [12, 24],
    cut: R(30, 18000), res: R(0.1, 20), fenv: R(-4, 8), fa: R(0.001, 4), fd: R(0.01, 5), fs: R(0, 1), kt: R(0, 1), a: R(0.001, 5), d: R(0.01, 5), s: R(0, 1), r: R(0.01, 6),
    lfoW: ['sine', 'triangle', 'square', 'sawtooth'], lfoR: R(0, 6, 1), lfoD: R(0, 2400), vel: R(0, 1), chorus: R(0, 1), drive: R(0, 1), level: R(0, 1.2)
  };
  const VOX = {
    mode: ['pitch', 'slice', 'cycle'], slices: R(1, 16, 1), start: R(0, 0.98), len: R(0.02, 1), root: R(24, 96, 1), tune: R(-24, 24), a: R(0.001, 2), d: R(0.01, 4), s: R(0, 1), r: R(0.01, 4),
    cut: R(100, 18000), res: R(0.1, 20), hold: R(0, 1, 1), rev: R(0, 1, 1), mono: R(0, 1, 1), glide: R(0, 0.5), vel: R(0, 1), drive: R(0, 1), stretch: R(0, 1), level: R(0, 1.2)
  };
  const KITR = { tune: R(-12, 12), dec: R(0, 1), tone: R(0, 1), snap: R(0, 1), drive: R(0, 1) };

  /* ---------- project → compact text ---------- */
  const NN = (p) => HS.noteName(p);
  const VCH = (v) => (v <= 0 ? '.' : v < 50 ? 'g' : v < 85 ? 'o' : v < 115 ? 'x' : 'X');
  const SL = 'ABCDEFGH';
  const r2 = (v) => (typeof v === 'number' ? +v.toFixed(v !== 0 && Math.abs(v) < 0.1 ? 3 : 2) : v);
  function drumText(P, slot) {
    const pat = P.drums.pats[slot], L = pat.len, out = [];
    for (const id of HS.DRUMS) {
      const d = pat.d[id], v = d.v.slice(0, L);
      if (!v.some((x) => x > 0)) continue;
      let line = '  ' + id.padEnd(5) + ' ' + v.map(VCH).join('');
      const pr = d.p.slice(0, L);
      if (pr.some((p, i) => v[i] > 0 && p < 100)) line += '  chance ' + pr.map((p, i) => (v[i] > 0 && p < 100 ? Math.max(1, Math.round(p / 10)) % 10 : '.')).join('');
      const rt = (d.r || []).slice(0, L);
      if (rt.some((r) => r > 1)) line += '  ratchet ' + rt.map((r) => (r > 1 ? r : '.')).join('');
      out.push(line);
    }
    return out;
  }
  function notesText(pat) {
    return pat.n.slice().sort((a, b) => a.s - b.s || a.p - b.p).map((n) => n.s + ':' + n.l + ':' + NN(n.p) + (n.v !== 100 ? ':' + n.v : '') + (n.sl ? ':~' : '')).join(' ');
  }
  function laneText(arr) { return arr.map((s) => (s < 0 ? '-' : SL[s])).join(''); }
  function stateText(P, ag) {
    const L = [];
    L.push(`PROJECT "${P.name}" · the user's own song · ${P.bpm} BPM · key ${HS.NOTE_NAMES[P.key]} ${P.scale} · swing ${P.swing}% · playback mode ${P.mode}`);
    const notesFor = ag.id === 'harmony' || ag.id === 'topline' || ag.id === 'producer';
    const drumsFor = ag.id === 'drums' || ag.id === 'producer';
    const params = ag.id === 'designer';
    /* patterns */
    L.push('', 'PATTERNS (slots A–H; empty slots omitted; selected slot marked *):');
    L.push(`drums · kit ${P.kitName || 'custom'}`);
    for (let s = 0; s < 8; s++) {
      if (!HS.patHas(P, 'drums', s)) continue;
      const pat = P.drums.pats[s];
      L.push(` ${SL[s]}${P.sel.slot.drums === s ? '*' : ''} (${pat.len} steps)` + (drumsFor ? '' : ': ' + HS.DRUMS.filter((id) => pat.d[id].v.slice(0, pat.len).some((v) => v > 0)).join(' ')));
      if (drumsFor) L.push(...drumText(P, s));
    }
    if (params) for (const id of HS.DRUMS) L.push(`  kit.${id}: ` + Object.entries(P.kit[id]).map(([k, v]) => k + ' ' + r2(v)).join(', '));
    for (const tr of HS.SYNTHS) {
      const S = P.synths[tr];
      let head = `${tr} · preset "${S.preset}"`;
      if (tr === 'vox' && S.sample) head += ` · sample ${S.sample.src === 'gen' ? 'generated ' + S.sample.kind : S.sample.src + ' "' + S.sample.name + '"'} · mode ${S.p.mode} root ${NN(S.p.root)}`;
      L.push(head);
      if (params) L.push('  params: ' + Object.entries(S.p).map(([k, v]) => k + ' ' + r2(v)).join(', '));
      for (let s = 0; s < 8; s++) {
        const pat = S.pats[s];
        if (!pat.n.length) continue;
        const showN = notesFor || (ag.id === 'designer');
        L.push(` ${SL[s]}${P.sel.slot[tr] === s ? '*' : ''} (${pat.len} steps, ${pat.n.length} notes)` + (showN ? ': ' + notesText(pat) : ''));
      }
    }
    /* arrangement */
    const a = P.arr;
    L.push('', `ARRANGEMENT · ${a.len} bars (bar 1 = first char) · loop ${a.loop[0] + 1}–${a.loop[1]}${P.loopOn ? ' on' : ' off'}`);
    if (a.sections.length) L.push('sections: ' + a.sections.map((s) => `${s.name} ${s.start + 1}-${s.start + s.bars}`).join(', '));
    for (const tr of HS.TRACKS) L.push(tr.padEnd(6) + ' ' + laneText(a.tracks[tr]));
    if (a.fx) L.push('fx     ' + a.fx.map((c) => c || '.').join(''));
    const fl = a.filt.map((v, i) => (v == null ? null : i + 1 + ':' + r2(v))).filter(Boolean);
    L.push('filter ' + (fl.length ? fl.join(' ') : 'no automation'));
    /* mixer */
    if (ag.id === 'board' || ag.id === 'master' || ag.id === 'fx' || ag.id === 'producer') {
      L.push('', 'MIXER (vol dB, pan -1..1, lc Hz, lo/mid/hi dB, rev/del send 0..1, sc pump 0..1):');
      for (const id of HS.CHANNELS) {
        const m = P.mixer[id];
        if (!m) continue;
        L.push(`  ${id.padEnd(5)} vol ${r2(m.vol)} pan ${r2(m.pan)} lc ${Math.round(m.lc)} lo ${r2(m.lo)} mid ${r2(m.mid)} hi ${r2(m.hi)} rev ${r2(m.rev)} del ${r2(m.del)} sc ${r2(m.sc)}${m.mute ? ' MUTED' : ''}${m.solo ? ' SOLO' : ''}`);
      }
      const ms = P.mixer.master;
      L.push(`  master vol ${r2(ms.vol)} filter ${r2(ms.filter)} glue ${r2(ms.glue)} drive ${r2(ms.drive)} ceil ${r2(ms.ceil)}`);
      L.push('  returns fx: ' + Object.entries(P.fx).map(([k, v]) => k + ' ' + r2(v)).join(', ') + ` (delDiv index: ${HS.DELAY_DIVS.map((d, i) => i + '=' + (d.n || d[0] || d)).join(' ')})`);
      L.push(`  pump sc: depth ${r2(P.sc.depth)} rel ${r2(P.sc.rel)} src ${P.sc.src}`);
    }
    return L.join('\n');
  }

  /* ---------- listening: render a few bars and measure ---------- */
  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < len / 2; k++) {
          const ar = re[i + k], ai = im[i + k], br = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci, bi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
          re[i + k] = ar + br; im[i + k] = ai + bi; re[i + k + len / 2] = ar - br; im[i + k + len / 2] = ai - bi;
          const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
        }
      }
    }
  }
  async function listen(P, onMsg) {
    const a = P.arr;
    let from = 0, bars = 8, label;
    const drop = a.sections.find((s) => /drop|chorus|peak/i.test(s.name));
    if (P.mode === 'song' || drop) {
      if (drop) { from = drop.start; bars = Math.min(8, drop.bars); label = `${drop.name} (bars ${from + 1}–${from + bars})`; }
      else { from = a.loop[0]; bars = Math.min(8, a.loop[1] - a.loop[0]); label = `bars ${from + 1}–${from + bars}`; }
    }
    const mode = P.mode === 'song' || drop ? 'song' : 'pattern';
    if (mode === 'pattern') { bars = 4; label = 'the selected patterns (4 bars)'; }
    onMsg('Listening to ' + label + '…');
    const buf = await HS.render(P, { mode, from, bars, sr: 44100, tail: 0.2 });
    const st = HS.analyze(buf), sr = buf.sampleRate;
    const Ld = buf.getChannelData(0), Rd = buf.numberOfChannels > 1 ? buf.getChannelData(1) : Ld;
    let mm = 0, ss = 0, lr = 0, ll = 0, rr = 0;
    for (let i = 0; i < Ld.length; i += 4) { const m = (Ld[i] + Rd[i]) / 2, s = (Ld[i] - Rd[i]) / 2; mm += m * m; ss += s * s; lr += Ld[i] * Rd[i]; ll += Ld[i] * Ld[i]; rr += Rd[i] * Rd[i]; }
    const N = 4096, re = new Float64Array(N), im = new Float64Array(N), pw = new Float64Array(N / 2);
    let frames = 0;
    for (let o = Math.floor(sr * 0.05); o + N < Ld.length; o += N * 2) {
      for (let i = 0; i < N; i++) { const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)); re[i] = ((Ld[o + i] + Rd[o + i]) / 2) * w; im[i] = 0; }
      fft(re, im);
      for (let i = 0; i < N / 2; i++) pw[i] += re[i] * re[i] + im[i] * im[i];
      frames++;
    }
    const bands = [['sub 20–60 Hz', 20, 60], ['bass 60–250', 60, 250], ['low-mid 250–1k', 250, 1000], ['mid 1–4k', 1000, 4000], ['high 4–10k', 4000, 10000], ['air 10–20k', 10000, 20000]];
    const be = bands.map(([, f0, f1]) => { let s = 0; for (let i = Math.ceil((f0 / sr) * N); i < Math.min(N / 2, (f1 / sr) * N); i++) s += pw[i]; return s; });
    const tot = be.reduce((x, y) => x + y, 0) || 1;
    const corr = lr / Math.sqrt(ll * rr || 1);
    const lu = await HS.loudness(buf);
    const lines = [
      `ANALYSIS of ${label} after the master chain:`,
      `peak ${st.peak.toFixed(2)} dBFS · RMS ${st.rms.toFixed(1)} dB · crest ${(st.peak - st.rms).toFixed(1)} dB`,
      lu ? `loudness (BS.1770 K-weighted, gated): integrated ${lu.i.toFixed(1)} LUFS · max short-term ${lu.sMax.toFixed(1)} LUFS · PLR ${(st.peak - lu.i).toFixed(1)} dB (drops of modern club and festival masters typically measure −8 to −5 LUFS with PLR 6–9 dB; PLR under 6 means it is being over-limited)` : '',
      `stereo: side/mid energy ${(10 * Math.log10((ss || 1e-12) / (mm || 1e-12))).toFixed(1)} dB · L/R correlation ${corr.toFixed(2)}`,
      'spectral balance (share of energy): ' + bands.map(([n], i) => `${n} ${((be[i] / tot) * 100).toFixed(1)}%`).join(', '),
      'rough reference for a modern club master (energy share is dominated by the lows): sub+bass ≈ 75–90%, low-mid 5–12%, mid 2–6%, high 0.8–3%, air 0.1–1%; correlation 0.3–0.8 means a healthy stereo image, near 1.0 is almost mono.'
    ];
    return { text: lines.filter(Boolean).join('\n'), short: `peak ${st.peak.toFixed(1)} dBFS · ` + (lu ? `${lu.i.toFixed(1)} LUFS` : `RMS ${st.rms.toFixed(1)} dB`) };
  }

  /* ---------- command reference ---------- */
  const DOC = {
    bpm: 'bpm <60-200>',
    swing: 'swing <50-75>   (percent; 50 = straight)',
    key: 'key <C|C#|D|D#|E|F|F#|G|G#|A|A#|B> <scale>   (scales: ' + Object.keys(HS.SCALES).join(', ') + ')',
    length: 'length <bars 4-256>   (arrangement length)',
    clips: 'clips <track> <fromBar> <chars>   (one char per bar starting at fromBar, 1-based: A–H = that pattern slot, - = silent; tracks: ' + HS.TRACKS.join(' ') + ')',
    sections: 'sections clear   (remove all section markers)',
    section: 'section <fromBar> <bars> <Name>   (add a named section marker, e.g. section 17 16 Drop)',
    fx: 'fx <fromBar> <chars>   (one char per bar: R riser rising across that bar into the next downbeat, I impact on that bar\'s downbeat, D downlifter from that bar\'s downbeat, . none)',
    filter: 'filter <fromBar> <v,v,...>  or  filter clear   (DJ filter automation per bar, 0..1: 0.5 = open, 0 = fully low-passed, 1 = fully high-passed, - = no automation)',
    drums: 'drums <slot A-H> <voice> <steps>   (voices: ' + HS.DRUMS.join(' ') + '; one char per 16th step: . off, g ghost, o soft, x normal, X accent; 16, 32 or 64 chars; the longest line sets the pattern length)',
    groove: 'groove <slot A-H> <id>   (REPLACES the pattern with a starting beat from the library; edit it afterwards with drums/chance/ratchet. ids by style: ' + (HS.GROOVE_GROUPS || []).map((g) => g + ': ' + HS.GROOVES.filter((x) => x.grp === g).map((x) => x.id).join(' ')).join('; ') + ')',
    chance: 'chance <slot> <voice> <digits>   (per step: 1-9 = 10-90% probability, 0 or . = always)',
    ratchet: 'ratchet <slot> <voice> <digits>   (per step: 2-4 = repeat the hit within the step, . or 1 = single)',
    notes: 'notes <track> <slot A-H> <16|32|64> <s:l:Note[:vel][:~]> ...   (REPLACES the pattern; s = start step 0-based, l = length in steps, Note like F#2 or A4, vel 1-127 default 100, ~ = slide into the note; several notes may share a start step to form chords)',
    preset: 'preset <track> <Preset name>   (presets: ' + Object.keys(HS.PRESETS).map((c) => c + ': ' + Object.keys(HS.PRESETS[c]).join(' / ')).join('; ') + (HS.VOX_PRESETS ? '; vox: ' + Object.keys(HS.VOX_PRESETS).join(' / ') : '') + ')',
    kit: 'kit <' + Object.keys(HS.KITS).join('|') + '>   (drum kit)',
    vox: 'vox <' + (HS.VOX_KINDS ? HS.VOX_KINDS.map((k) => k.id).join('|') : 'ohyeah') + '>   (switch the Vocal track to a generated sung phrase)',
    mode: 'mode <pattern|song>',
    select: 'select <track> <slot A-H>   (which pattern loops in Pattern mode)',
    set: 'set <path> <value>   (paths below)'
  };
  function setDoc(ag) {
    const L = [];
    const ok = (p) => ag.sets.some((re) => re.test(p));
    if (ok('mixer.bass.vol')) L.push('mixer.<channel>.<vol -40..6 dB | pan -1..1 | lc 20..1000 Hz low cut | lo -12..12 dB @120Hz | mid -12..12 dB @1.4k | hi -12..12 dB @7.5k | rev 0..1 | del 0..1 | sc 0..1 pump | mute 0/1 | solo 0/1>  channels: ' + HS.CHANNELS.join(' '));
    else if (ok('mixer.bass.rev')) L.push('mixer.<channel>.rev 0..1, mixer.<channel>.del 0..1  channels: ' + HS.CHANNELS.join(' '));
    if (ok('mixer.master.vol')) L.push('mixer.master.<vol -24..6 dB | filter 0..1 (0.5 open) | glue 0..1 | drive 0..1 warmth | ceil -3..0 dB limiter ceiling>');
    if (ok('fx.revSize')) L.push('fx.<revSize 0..1 | revDamp 0..1 | revPre 0..0.2 s | revRet -40..6 dB | delDiv 0..5 | delFb 0..0.9 | delTone 0..1 | delRet -40..6 dB>');
    else if (ok('fx.revRet')) L.push('fx.revRet -40..6 dB, fx.delRet -40..6 dB (return levels)');
    if (ok('sc.depth')) L.push('sc.<depth 0..1 | rel 0.03..0.6 s | src kick|quarter>  (sidechain pump)');
    if (ok('synths.bass.p.cut')) L.push('synths.<bass|keys|pad|lead>.p.<' + Object.entries(SYN).map(([k, v]) => k + (Array.isArray(v) ? ' ' + v.join('|') : ' ' + v.min + '..' + v.max)).join(', ') + '>');
    if (ok('synths.vox.p.cut')) L.push('synths.vox.p.<' + Object.entries(VOX).map(([k, v]) => k + (Array.isArray(v) ? ' ' + v.join('|') : ' ' + v.min + '..' + v.max)).join(', ') + '>  (start/len are fractions of the sample; hold 1 = gated by note length, 0 = one-shot)');
    if (ok('kit.kick.tune')) L.push('kit.<voice>.<tune -12..12 st | dec 0..1 | tone 0..1 | snap 0..1 | drive 0..1>');
    return L.join('\n');
  }
  function prompt(ag, P, request, analysis) {
    const lim = [];
    if (ag.noteTracks) lim.push('notes: only tracks ' + ag.noteTracks.join(', '));
    if (ag.presetTracks) lim.push('preset: only tracks ' + ag.presetTracks.join(', '));
    if (ag.clipTracks) lim.push('clips: only tracks ' + ag.clipTracks.join(', '));
    return [
      `You are the ${ag.name} (${ag.role}) in the AI crew of Warehouse, a browser studio for house and electronic dance music (festival tech house, melodic vocal house, dance-pop house, big room, deep, tech, Chicago, acid, garage).`,
      ag.job,
      'Write original material in the requested genre style. Never copy existing songs, melodies or lyrics, and never imitate a named artist\'s signature parts; if asked to, write something original in the general genre style instead.',
      '',
      'You change the project ONLY with these commands, one command per string:',
      ag.cmds.map((c) => '  ' + DOC[c]).join('\n'),
      ag.sets ? 'set paths you may use:\n' + setDoc(ag) : '',
      lim.length ? 'Limits: ' + lim.join('; ') + '.' : '',
      '',
      'Reply with JSON only, no markdown fences: {"say": "...", "actions": ["...", "..."]}',
      '- say: 1–3 short plain sentences to the producer: what you changed and why (no markdown).',
      '- actions: the command strings, at most 80. Bars are 1-based. Make sure every note is in the project key unless asked otherwise. If nothing should change, return an empty list and explain.',
      '',
      stateText(P, ag),
      analysis ? '\n' + analysis : '',
      '',
      'REQUEST FROM THE PRODUCER: ' + request
    ].filter((x) => x !== '').join('\n');
  }

  /* ---------- applying commands ---------- */
  const slotOf = (s) => { const i = SL.indexOf(String(s || '').toUpperCase()); if (i < 0) throw new Error('slot must be A–H'); return i; };
  const barOf = (s, P) => { const b = parseInt(s, 10); if (!(b >= 1)) throw new Error('bad bar number'); return b - 1; };
  const parseNoteTok = (t) => {
    if (/^\d+$/.test(t)) return Math.max(0, Math.min(127, +t));
    const m = /^([A-Ga-g])([#b]?)(-?\d)$/.exec(t);
    if (!m) throw new Error('bad note ' + t);
    return HS.parseNote(m[1].toUpperCase() + m[2] + m[3]);
  };
  function ensureLen(P, n) {
    const a = P.arr;
    if (n <= a.len) return;
    n = Math.min(256, Math.ceil(n / 4) * 4);
    for (const t of HS.TRACKS) while (a.tracks[t].length < n) a.tracks[t].push(-1);
    while (a.filt.length < n) a.filt.push(null);
    if (a.fx) while (a.fx.length < n) a.fx.push('');
    a.len = n;
  }
  function setLen(P, n) {
    n = Math.max(4, Math.min(256, Math.round(n)));
    const a = P.arr;
    ensureLen(P, n);
    for (const t of HS.TRACKS) a.tracks[t].length = n;
    a.filt.length = n;
    if (a.fx) a.fx.length = n;
    a.len = n;
    a.loop = [Math.min(a.loop[0], n - 1), Math.min(a.loop[1], n)];
    if (a.start >= n) a.start = 0;
    a.sections = a.sections.filter((s) => s.start < n).map((s) => Object.assign(s, { bars: Math.min(s.bars, n - s.start) }));
  }
  function setPath(P, ag, path, raw) {
    if (!ag.sets || !ag.sets.some((re) => re.test(path))) throw new Error('not allowed for this agent: ' + path);
    const parts = path.split('.');
    let obj, key, spec;
    if (parts[0] === 'mixer') {
      obj = P.mixer[parts[1]]; key = parts[2];
      if (!obj) throw new Error('unknown channel ' + parts[1]);
      spec = parts[1] === 'master' ? MASTER[key] : MIX[key];
    } else if (parts[0] === 'fx') { obj = P.fx; key = parts[1]; spec = FXR[key]; }
    else if (parts[0] === 'sc') { obj = P.sc; key = parts[1]; spec = SCR[key]; }
    else if (parts[0] === 'synths') {
      const S = P.synths[parts[1]];
      if (!S || parts[2] !== 'p') throw new Error('unknown synth ' + parts[1]);
      obj = S.p; key = parts[3]; spec = (parts[1] === 'vox' ? VOX : SYN)[key];
      S.preset = S.preset.replace(/ \(edited\)$/, '') + ' (edited)';
    } else if (parts[0] === 'kit') {
      obj = P.kit[parts[1]]; key = parts[2]; spec = KITR[key];
      if (!obj) throw new Error('unknown drum voice ' + parts[1]);
      P.kitName = '';
    }
    if (!spec) throw new Error('unknown parameter ' + path);
    let v;
    if (Array.isArray(spec)) {
      v = spec.find((x) => String(x) === String(raw));
      if (v === undefined) throw new Error(path + ' must be one of ' + spec.join('|'));
    } else {
      v = raw === 'on' || raw === 'true' ? 1 : raw === 'off' || raw === 'false' ? 0 : parseFloat(raw);
      if (!isFinite(v)) throw new Error('bad number for ' + path);
      v = Math.min(spec.max, Math.max(spec.min, v));
      if (spec.int) v = Math.round(v);
      if (key === 'mute' || key === 'solo') v = !!v;
    }
    obj[key] = v;
    return path + ' = ' + (typeof v === 'number' ? r2(v) : v);
  }
  function runCmd(P, ag, line, ctx) {
    const tok = line.trim().split(/\s+/);
    const c = (tok[0] || '').toLowerCase();
    if (!c) return null;
    if (!ag.cmds.includes(c)) throw new Error('command not available to this agent: ' + c);
    const trOk = (tr, list) => { if (!HS.TRACKS.includes(tr)) throw new Error('unknown track ' + tr); if (list && !list.includes(tr)) throw new Error('track not allowed: ' + tr); };
    switch (c) {
      case 'bpm': P.bpm = Math.max(60, Math.min(200, Math.round(+tok[1]) || P.bpm)); return 'tempo ' + P.bpm;
      case 'swing': P.swing = Math.max(50, Math.min(75, Math.round(+tok[1]) || P.swing)); return 'swing ' + P.swing + '%';
      case 'key': {
        const k = HS.NOTE_NAMES.indexOf(tok[1]) >= 0 ? HS.NOTE_NAMES.indexOf(tok[1]) : ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'].indexOf(tok[1]);
        if (k < 0) throw new Error('bad key');
        P.key = k;
        const sc = tok.slice(2).join(' ').toLowerCase();
        if (sc && HS.SCALES[sc]) P.scale = sc;
        return 'key ' + HS.NOTE_NAMES[k] + ' ' + P.scale;
      }
      case 'length': setLen(P, +tok[1]); return 'arrangement ' + P.arr.len + ' bars';
      case 'mode': if (tok[1] !== 'pattern' && tok[1] !== 'song') throw new Error('mode pattern|song'); P.mode = tok[1]; return 'mode ' + P.mode;
      case 'select': { trOk(tok[1]); P.sel.slot[tok[1]] = slotOf(tok[2]); return tok[1] + ' plays pattern ' + tok[2].toUpperCase(); }
      case 'clips': {
        const tr = tok[1]; trOk(tr, ag.clipTracks);
        const b0 = barOf(tok[2], P), s = tok.slice(3).join('');
        if (!s) throw new Error('no bars given');
        ensureLen(P, b0 + s.length);
        for (let i = 0; i < s.length && b0 + i < P.arr.len; i++) { const ch = s[i].toUpperCase(); P.arr.tracks[tr][b0 + i] = ch === '-' || ch === '.' ? -1 : slotOf(ch); }
        return `${tr} clips bars ${b0 + 1}–${b0 + s.length}`;
      }
      case 'sections': P.arr.sections = []; return 'cleared sections';
      case 'section': {
        const b0 = barOf(tok[1], P), n = Math.max(1, parseInt(tok[2], 10) || 8), name = tok.slice(3).join(' ').slice(0, 24) || 'Section';
        ensureLen(P, b0 + n);
        P.arr.sections = P.arr.sections.filter((s) => s.start !== b0);
        P.arr.sections.push({ name, start: b0, bars: n });
        P.arr.sections.sort((x, y) => x.start - y.start);
        return `section ${name} ${b0 + 1}–${b0 + n}`;
      }
      case 'fx': {
        const b0 = barOf(tok[1], P), s = tok.slice(2).join('');
        ensureLen(P, b0 + s.length);
        if (!P.arr.fx) P.arr.fx = Array(P.arr.len).fill('');
        for (let i = 0; i < s.length && b0 + i < P.arr.len; i++) { const ch = s[i].toUpperCase(); P.arr.fx[b0 + i] = 'RID'.includes(ch) ? ch : ''; }
        return `fx marks bars ${b0 + 1}–${b0 + s.length}`;
      }
      case 'filter': {
        if (tok[1] === 'clear') { P.arr.filt.fill(null); return 'cleared filter automation'; }
        const b0 = barOf(tok[1], P), vals = tok.slice(2).join('').split(',').filter((x) => x !== '');
        ensureLen(P, b0 + vals.length);
        vals.forEach((v, i) => { if (b0 + i < P.arr.len) P.arr.filt[b0 + i] = v === '-' ? null : Math.max(0, Math.min(1, parseFloat(v))); });
        return `filter automation bars ${b0 + 1}–${b0 + vals.length}`;
      }
      case 'drums': {
        const s = slotOf(tok[1]), id = tok[2], steps = tok.slice(3).join('');
        if (!HS.DRUMS.includes(id)) throw new Error('unknown drum voice ' + id);
        if (!steps) throw new Error('no steps');
        const pat = P.drums.pats[s];
        if (!ctx.drumTouched[s]) { ctx.drumTouched[s] = true; pat.len = 16; }
        const n = Math.min(64, steps.length);
        const L = n > 32 ? 64 : n > 16 ? 32 : 16;
        if (L > pat.len) pat.len = L;
        const d = pat.d[id], MAP = { '.': 0, '-': 0, '0': 0, g: 38, o: 70, x: 100, X: 124 };
        for (let i = 0; i < 64; i++) { d.v[i] = i < n ? (MAP[steps[i]] != null ? MAP[steps[i]] : 100) : 0; d.p[i] = 100; d.r[i] = 1; }
        return `drums ${SL[s]} ${id}`;
      }
      case 'groove': {
        const s = slotOf(tok[1]), g = HS.findGroove && HS.findGroove(tok[2]);
        if (!g) throw new Error('unknown groove ' + (tok[2] || ''));
        P.drums.pats[s] = HS.grooveToPattern(g);
        ctx.drumTouched[s] = true;
        return `groove ${SL[s]} ${g.id}`;
      }
      case 'chance': case 'ratchet': {
        const s = slotOf(tok[1]), id = tok[2], dg = tok.slice(3).join('');
        if (!HS.DRUMS.includes(id)) throw new Error('unknown drum voice ' + id);
        const d = P.drums.pats[s].d[id];
        for (let i = 0; i < Math.min(64, dg.length); i++) {
          const ch = dg[i], n = /\d/.test(ch) ? +ch : 0;
          if (c === 'chance') d.p[i] = n === 0 ? 100 : n * 10;
          else d.r[i] = Math.max(1, Math.min(4, n || 1));
        }
        return `${c} ${SL[s]} ${id}`;
      }
      case 'notes': {
        const tr = tok[1];
        if (!HS.SYNTHS.includes(tr)) throw new Error('notes need a synth or vocal track');
        if (ag.noteTracks && !ag.noteTracks.includes(tr)) throw new Error('track not allowed: ' + tr);
        const s = slotOf(tok[2]);
        const L = [16, 32, 64].includes(+tok[3]) ? +tok[3] : 16;
        const out = [];
        for (const t of tok.slice(4)) {
          const f = t.split(':');
          if (f.length < 3) continue;
          const st = parseInt(f[0], 10), l = Math.max(1, parseInt(f[1], 10) || 1), p = parseNoteTok(f[2]);
          if (!(st >= 0) || st >= L) continue;
          const n = { s: st, l: Math.min(l, L - st), p: Math.max(24, Math.min(96, p)), v: 100 };
          for (const x of f.slice(3)) { if (x === '~') n.sl = true; else if (/^\d+$/.test(x)) n.v = Math.max(1, Math.min(127, +x)); }
          out.push(n);
        }
        const pat = P.synths[tr].pats[s];
        pat.len = L;
        pat.n = out;
        return `${tr} ${SL[s]}: ${out.length} notes`;
      }
      case 'preset': {
        const tr = tok[1], name = tok.slice(2).join(' ').replace(/^"|"$/g, '');
        if (!HS.SYNTHS.includes(tr)) throw new Error('unknown track ' + tr);
        if (ag.presetTracks && !ag.presetTracks.includes(tr)) throw new Error('track not allowed: ' + tr);
        const S = P.synths[tr];
        if (tr === 'vox') {
          if (!HS.VOX_PRESETS || !HS.VOX_PRESETS[name]) throw new Error('unknown vocal preset ' + name);
          S.preset = name; S.p = HS.voxPresetParams(name);
        } else {
          const cat = Object.keys(HS.PRESETS).find((k) => HS.PRESETS[k][name]);
          if (!cat) throw new Error('unknown preset ' + name);
          S.preset = name; S.p = HS.presetParams(name);
        }
        return `${tr} preset "${name}"`;
      }
      case 'kit': { if (!HS.KITS[tok[1]]) throw new Error('unknown kit'); P.kitName = tok[1]; P.kit = HS.clone(HS.KITS[tok[1]].v); return 'kit ' + HS.KITS[tok[1]].name; }
      case 'vox': {
        const k = tok[1];
        if (!HS.VOX_KINDS || !HS.VOX_KINDS.some((x) => x.id === k)) throw new Error('unknown vocal ' + k);
        P.synths.vox.sample = HS.genSample ? HS.genSample(k) : { src: 'gen', kind: k, name: k };
        return 'vocal sample ' + P.synths.vox.sample.name;
      }
      case 'set': return setPath(P, ag, tok[1] || '', tok.slice(2).join(' '));
    }
    throw new Error('unknown command ' + c);
  }
  function apply(ag, actions) {
    const app = A(), done = [], errs = [];
    const res = app.transact('AI · ' + ag.name, (P) => {
      const ctx = { drumTouched: {} };
      for (const line of actions.slice(0, 120)) {
        if (typeof line !== 'string') continue;
        try { const r = runCmd(P, ag, line, ctx); if (r) done.push(r); }
        catch (e) { errs.push(line.slice(0, 60) + ' → ' + e.message); }
      }
    });
    return { done, errs, changed: res.changed, after: JSON.stringify(app.proj) };
  }

  /* ---------- talking to Claude ---------- */
  const conn = { sample: null, state: 'checking', model: '' };
  const getKey = () => { try { return localStorage.getItem(LS_KEY) || ''; } catch (e) { return ''; } };
  function initConn() {
    const cl = window.claude;
    if (cl && typeof cl.use === 'function') {
      Promise.resolve(cl.use('sample')).then((s) => {
        conn.sample = s || null;
        conn.state = s ? 'claude' : getKey() ? 'key' : 'none';
        render();
      }).catch(() => { conn.state = getKey() ? 'key' : 'none'; render(); });
    } else conn.state = getKey() ? 'key' : 'none';
  }
  function parseReply(t) {
    t = String(t || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
    let v;
    try { v = JSON.parse(t); } catch (e) {
      const a = t.indexOf('{'), b = t.lastIndexOf('}');
      if (a < 0 || b <= a) throw new Error('The reply was not in the expected format.');
      v = JSON.parse(t.slice(a, b + 1));
    }
    if (!v || typeof v !== 'object') throw new Error('The reply was not in the expected format.');
    return { say: typeof v.say === 'string' ? v.say : '', actions: Array.isArray(v.actions) ? v.actions.filter((x) => typeof x === 'string') : [] };
  }
  const SCHEMA = { type: 'object', properties: { say: { type: 'string' }, actions: { type: 'array', items: { type: 'string' } } }, required: ['say', 'actions'], additionalProperties: false };
  function liveSay(t) { const m = /"say"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(t || ''); return m ? m[1].replace(/\\n/g, ' ').replace(/\\"/g, '"') : ''; }
  async function ask(text, signal, onText) {
    if (conn.state === 'claude' && conn.sample) {
      const r = await conn.sample([{ role: 'user', content: text }], {
        model: MODEL, modelTier: 'complex', effort: 'medium', cache: false, signal,
        onText: (u) => onText && onText(liveSay(u.text))
      });
      if (r.modelApplied) conn.model = r.modelApplied;
      if (r.truncated) throw new Error('The reply was cut off. Try a smaller request.');
      return parseReply(r.text);
    }
    const key = getKey();
    if (!key) throw Object.assign(new Error('Add your Anthropic API key to use the crew outside Claude.'), { code: 'nokey' });
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal,
      headers: {
        'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2026-10-21',
        'anthropic-beta': 'server-side-fallback-2026-07-01', 'anthropic-dangerous-direct-browser-access': 'true'
      },
      body: JSON.stringify({
        model: MODEL, max_tokens: 16000, fallbacks: 'default',
        output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
        messages: [{ role: 'user', content: text }]
      })
    });
    let msg = null;
    try { msg = await res.json(); } catch (e) { /* not JSON */ }
    if (!res.ok) throw new Error((msg && msg.error && msg.error.message) || 'Request failed (HTTP ' + res.status + ')');
    if (msg.stop_reason === 'refusal') throw new Error('Claude declined this request.');
    conn.model = msg.model || MODEL;
    const out = (msg.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    if (msg.stop_reason === 'max_tokens') throw new Error('The reply was cut off. Try a smaller request.');
    return parseReply(out);
  }

  /* ---------- running agents ---------- */
  const logs = {}, state = {};
  let busy = false, abortC = null;
  CREW.forEach((a) => { logs[a.id] = []; state[a.id] = 'idle'; });
  function errText(e) {
    if (!e) return 'Something went wrong.';
    if (e.name === 'AbortError' || e.code === 'aborted') return 'Stopped.';
    if (e.code === 'not_granted') { conn.state = getKey() ? 'key' : 'none'; return 'Claude access was not granted for this page.'; }
    if (e.code === 'rate_limited') return 'Claude is busy right now (rate limited). Try again in a minute.';
    return e.message || String(e);
  }
  async function runAgent(ag, request) {
    const app = A();
    request = String(request || '').trim();
    if (!request) return;
    if (busy) { HS.toast('The crew is already working'); return; }
    if (conn.state === 'none') { keyDialog(); return; }
    busy = true;
    abortC = new AbortController();
    const L = logs[ag.id];
    L.push({ who: 'user', text: request });
    const think = { who: 'think', text: 'Reading the project…' };
    L.push(think);
    state[ag.id] = 'busy';
    render();
    try {
      let analysis = '';
      if (ag.analysis) {
        const an = await listen(JSON.parse(JSON.stringify(app.proj)), (m) => { think.text = m; render(); });
        analysis = an.text;
        think.text = 'Heard it: ' + an.short + '. Thinking…';
      } else think.text = 'Thinking…';
      render();
      const reply = await ask(prompt(ag, app.proj, request, analysis), abortC.signal, (s) => { if (s) { think.text = s; updThink(ag.id, s); } });
      const r = apply(ag, reply.actions);
      L.splice(L.indexOf(think), 1);
      L.push({ who: 'ai', text: reply.say || (r.done.length ? 'Done.' : 'No changes.'), done: r.done, errs: r.errs, after: r.changed ? r.after : null });
      state[ag.id] = r.errs.length && !r.done.length ? 'err' : 'done';
      if (r.changed) HS.toast(ag.name + ': ' + r.done.length + ' change' + (r.done.length === 1 ? '' : 's') + ' applied', 'ok');
    } catch (e) {
      const i = L.indexOf(think);
      if (i >= 0) L.splice(i, 1);
      L.push({ who: 'err', text: errText(e) });
      state[ag.id] = 'err';
      if (e && e.code === 'nokey') keyDialog();
    }
    busy = false;
    abortC = null;
    render();
  }
  async function runCrew(ids, request) {
    request = String(request || '').trim();
    if (!request) return HS.toast('Tell the crew what you want first');
    const app = A();
    for (const id of ids) {
      if (!busy && abortC === null && crewStop) break;
      const ag = CREW.find((a) => a.id === id);
      app.st.crewOpen = id;
      await runAgent(ag, request + (ids.length > 1 ? ` (You are working as part of the crew: ${ids.map((x) => CREW.find((a) => a.id === x).name).join(', ')}. Do your part only.)` : ''));
      if (state[id] === 'err' && /not granted|API key|Stopped/.test((logs[id][logs[id].length - 1] || {}).text || '')) break;
    }
    crewStop = false;
  }
  let crewStop = false;
  function undoAgent(m) {
    const app = A();
    if (!m.after) return;
    if (JSON.stringify(app.proj) !== m.after) return HS.toast('Other edits happened after this. Use Undo in the top bar.');
    app.undo();
    m.after = null;
    m.undone = true;
    render();
  }

  /* ---------- UI ---------- */
  function updThink(id, s) {
    const el = document.querySelector('.agent[data-id="' + id + '"] .msg.think p');
    if (el) el.textContent = s;
  }
  function keyDialog() {
    const inp = h('input', { class: 'txt', type: 'password', placeholder: 'sk-ant-…', value: getKey(), autocomplete: 'off', spellcheck: 'false' });
    let close;
    const save = h('button', { class: 'primary', text: 'Save key', onclick: () => { try { localStorage.setItem(LS_KEY, inp.value.trim()); } catch (e) { /* storage off */ } conn.state = conn.sample ? 'claude' : inp.value.trim() ? 'key' : 'none'; close(); render(); } });
    const clr = h('button', { class: 'ghost', text: 'Remove key', onclick: () => { try { localStorage.removeItem(LS_KEY); } catch (e) { /* ok */ } conn.state = conn.sample ? 'claude' : 'none'; close(); render(); } });
    close = HS.dialog('Connect the AI crew', h('div', { class: 'form' },
      h('p', { class: 'note', text: 'Inside Claude the crew connects to Claude automatically. When you run Warehouse on its own, paste an Anthropic API key from the Claude Console (console.anthropic.com → API keys). The crew uses Claude Opus 5.5. The key is stored only in this browser and is sent only to api.anthropic.com.' }),
      h('label', {}, h('span', { text: 'Anthropic API key' }), inp), h('div', { class: 'row' }, save, clr)));
  }
  function connPill() {
    const s = conn.state;
    const pill = h('div', { class: 'crew-conn ' + (s === 'claude' ? 'ok' : s === 'key' ? 'ok' : s === 'checking' ? 'warn' : 'off') });
    pill.append(h('span', { text: s === 'claude' ? 'Connected to Claude · Opus 5.5' : s === 'key' ? 'API key · Opus 5.5' : s === 'checking' ? 'Connecting…' : 'Not connected' }));
    if (s !== 'claude') pill.append(h('button', { class: 'tb sm', text: s === 'key' ? 'Key…' : 'Add key', onclick: keyDialog }));
    return pill;
  }
  const picked = new Set(['producer', 'drums', 'harmony', 'topline', 'fx', 'board', 'master']);
  function render() {
    const root = $('#crew');
    if (!root || root.hidden) return;
    const app = A(), st = app.st;
    const keepIn = root.querySelector('.crew-in');
    const draft = keepIn ? keepIn.value : '';
    const drafts = {};
    root.querySelectorAll('.agent-in textarea').forEach((t) => (drafts[t.dataset.id] = t.value));
    const scroll = root.scrollTop;
    root.innerHTML = '';
    root.append(h('div', { class: 'crew-h' },
      h('h2', { text: 'AI Crew' }),
      h('p', { class: 'sub', text: '8 Claude Opus 5.5 agents. They hear and read your project and edit it directly. Every change is one Undo step.' }),
      connPill()));
    /* broadcast */
    const ta = h('textarea', { class: 'crew-in', rows: 3, placeholder: 'Ask the whole crew… e.g. “Turn this into a festival tech house banger with a vocal hook and a huge drop”' });
    ta.value = draft;
    const pick = h('div', { class: 'crew-pick' });
    CREW.forEach((a) => pick.append(h('button', {
      class: 'chip' + (picked.has(a.id) ? ' on' : ''), style: '--c:' + a.color, 'aria-pressed': picked.has(a.id) ? 'true' : 'false', text: a.name,
      onclick: () => { if (picked.has(a.id)) picked.delete(a.id); else picked.add(a.id); render(); }
    })));
    const order = CREW.map((a) => a.id).filter((id) => picked.has(id));
    root.append(h('div', { class: 'crew-all' }, ta, pick,
      h('div', { class: 'crew-row' },
        h('button', { class: 'tb pri', disabled: busy || !order.length, text: busy ? 'Working…' : 'Ask ' + order.length + ' agent' + (order.length === 1 ? '' : 's'), onclick: () => runCrew(order, ta.value) }),
        busy ? h('button', { class: 'tb', text: 'Stop', onclick: () => { crewStop = true; if (abortC) abortC.abort(); } }) : null,
        h('span', { class: 'tb-sp' }),
        h('span', { class: 'note', text: 'Runs in order; each agent sees the last one’s work.' }))));
    for (const [grp, title] of [['studio', 'Studio crew'], ['tech', 'Tech crew']]) {
      const g = h('div', { class: 'crew-grp' }, h('h3', { text: title }));
      CREW.filter((a) => a.grp === grp).forEach((a) => g.append(card(a, st.crewOpen === a.id, drafts[a.id])));
      root.append(g);
    }
    root.scrollTop = scroll;
  }
  function card(a, open, draft) {
    const app = A();
    const s = state[a.id];
    const el = h('div', { class: 'agent' + (open ? ' open' : ''), style: '--c:' + a.color, 'data-state': s, 'data-id': a.id });
    el.append(h('button', {
      class: 'agent-h', 'aria-expanded': open ? 'true' : 'false',
      onclick: () => { app.st.crewOpen = open ? '' : a.id; app.saveUi(); render(); }
    }, h('span', { class: 'agent-av', html: IC[a.id] }), h('span', { class: 'agent-t' }, h('b', { text: a.name }), h('span', { text: a.role })),
    h('span', { class: 'agent-st', text: s === 'busy' ? 'Working' : s === 'done' ? 'Done' : s === 'err' ? 'Issue' : 'Ready' })));
    if (!open) return el;
    const ta = h('textarea', { rows: 2, 'data-id': a.id, placeholder: 'Ask the ' + a.name + '…' });
    ta.value = draft || '';
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); runAgent(a, ta.value); } });
    const chips = h('div', { class: 'agent-chips' });
    a.chips.forEach((c) => chips.append(h('button', { class: 'chip', text: c, disabled: busy, onclick: () => runAgent(a, c) })));
    const log = h('div', { class: 'agent-log' });
    for (const m of logs[a.id]) {
      if (m.who === 'user') log.append(h('div', { class: 'msg user' }, h('p', { text: m.text })));
      else if (m.who === 'think') log.append(h('div', { class: 'msg think' }, h('p', { text: m.text }), h('i'), h('i'), h('i')));
      else if (m.who === 'err') log.append(h('div', { class: 'msg err' }, h('p', { text: m.text })));
      else {
        const box = h('div', { class: 'msg ai' }, h('p', { text: m.text }));
        if (m.done && m.done.length) {
          const ul = h('ul', { class: 'acts' });
          m.done.slice(0, 40).forEach((d) => ul.append(h('li', {}, h('code', { text: d }))));
          if (m.done.length > 40) ul.append(h('li', { text: '+ ' + (m.done.length - 40) + ' more' }));
          box.append(ul);
        }
        if (m.errs && m.errs.length) box.append(h('p', { class: 'note', text: m.errs.length + ' command' + (m.errs.length === 1 ? '' : 's') + ' skipped: ' + m.errs.slice(0, 3).join('; ') }));
        if (m.after) box.append(h('button', { class: 'tb sm', text: 'Undo this', onclick: () => undoAgent(m) }));
        else if (m.undone) box.append(h('p', { class: 'note', text: 'Undone.' }));
        log.append(box);
      }
    }
    el.append(h('div', { class: 'agent-body' },
      h('p', { class: 'agent-desc', text: a.desc }),
      chips,
      h('div', { class: 'agent-in' }, ta, h('button', { class: 'tb pri', disabled: busy, text: s === 'busy' ? '…' : 'Run', onclick: () => runAgent(a, ta.value) })),
      logs[a.id].length ? log : null));
    if (logs[a.id].length) requestAnimationFrame(() => (log.scrollTop = log.scrollHeight));
    return el;
  }

  HS.crew = {
    CREW,
    init: initConn,
    render,
    run: (id, text) => runAgent(CREW.find((a) => a.id === id), text),
    /* exposed for tests and power users */
    _prompt: (id, req) => prompt(CREW.find((a) => a.id === id), A().proj, req || '…', ''),
    _apply: (id, actions) => apply(CREW.find((a) => a.id === id), actions),
    _listen: () => listen(JSON.parse(JSON.stringify(A().proj)), () => {})
  };
})();
