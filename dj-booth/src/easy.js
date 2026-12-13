/* DJ Booth — easy.js
 * The "easy DJ" layer (SPEC §4.9 + §13):
 *   - top-bar tools (Easy mode, Automix, Rec with elapsed time, Settings, Help)
 *   - Easy mode: on every load key lock + auto gain, and when another deck plays: sync + cue to the first downbeat
 *   - Automix: phrase-aware start, five transition styles that move the real mixer controls (DJ.ctl, src 'automix')
 *     driven by the OUTGOING deck's beat position, queue / prepared deck / suggestions, MIX NOW, cancel on touch
 *   - help mode tooltips (#help-tip), the 5-step quick-start tour, the guide modal (how to DJ, shortcuts, Spotify)
 *   - keyboard shortcuts with the SHIFT layer, Web MIDI with MIDI learn, the settings modal, the recording save dialog
 * Classic script. Publishes DJ.easy. Nothing runs at load; everything starts in init().
 */
(function () {
  'use strict';
  const DJ = (window.DJ = window.DJ || {});
  const U = DJ.util;
  const ctl = DJ.ctl;
  const h = U.h;
  const $ = (id) => document.getElementById(id);
  const clamp = U.clamp;

  const SRC = 'automix';               // src tag of every control move automix makes
  const AIRED_SEC = 20;                // a load counts as "played" after this long as the playing master
  const COACH_MAX = 3;                 // coach tips shown this many times
  const STYLE_HELP = {
    'BLEND': 'Long crossfade; the bass lines swap halfway so they never clash.',
    'EQ SWAP': 'The new track\'s highs and mids fade in, the bass swaps on the middle bar, then the old track\'s EQs fade out.',
    'ECHO OUT': 'The new track\'s highs come in, the old track echoes out on the last bar and the new bass drops on the one.',
    'FILTER': 'A high-pass filter sweeps the old track away, the bass swaps halfway, then a clean cut.',
    'CUT': 'A hard cut to the new track on the next bar.',
  };

  /* ================================================================== *
   * Small helpers
   * ================================================================== */
  const has = (k) => !!(ctl && ctl.has(k));
  const get = (k) => (has(k) ? ctl.get(k) : 0);
  const setc = (k, v, src) => { if (has(k)) ctl.set(k, v, src); };
  const tapc = (k, src) => { if (!has(k)) return; ctl.press(k, 1, src); ctl.release(k, src); };
  const warned = new Set();
  function warnOnce(tag, e) { if (!warned.has(tag)) { warned.add(tag); console.warn('[easy] ' + tag, e); } }
  /** Call an optional engine method; never throws. */
  function eng(fn, ...args) {
    const E = DJ.engine;
    if (!E || typeof E[fn] !== 'function') return undefined;
    try { return E[fn](...args); } catch (e) { warnOnce('engine.' + fn + ' failed', e); return undefined; }
  }
  const lib = () => (DJ.library && typeof DJ.library === 'object' ? DJ.library : null);
  function libCall(fn, ...args) {
    const L = lib();
    if (!L || typeof L[fn] !== 'function') return undefined;
    try { return L[fn](...args); } catch (e) { warnOnce('library.' + fn + ' failed', e); return undefined; }
  }
  const libTracks = () => { const L = lib(); return L && Array.isArray(L.tracks) ? L.tracks : []; };
  const trackById = (id) => libTracks().find((t) => t && t.id === id) || null;
  const deckA = () => (get('L.deck') === 3 ? 3 : 1);
  const deckB = () => (get('R.deck') === 4 ? 4 : 2);
  const otherSide = (n) => (n % 2 ? deckB() : deckA());
  const shiftKeyOf = (n) => (n % 2 ? 'L.shift' : 'R.shift');
  /** piecewise-linear ramp of v0 → v1 while b goes b0 → b1 (held outside) */
  const lin = (b, b0, b1, v0, v1) => (b <= b0 ? v0 : b >= b1 ? v1 : v0 + ((v1 - v0) * (b - b0)) / (b1 - b0));
  const fmtClock = (sec) => {
    sec = Math.max(0, Math.floor(sec));
    const hh = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return (hh ? hh + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(s).padStart(2, '0');
  };
  const fmtSize = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
  const title = (t) => (t ? String(t.title || 'Untitled') : '');
  const typing = (t) => !!(t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)));
  const modalOpen = () => !!document.querySelector('.dj-modal-wrap');
  const reduced = () => !!(DJ.env && DJ.env.reducedMotion);
  function ctlLabel(key) {
    const m = ctl.meta(key);
    if (!m) return key;
    const c = /^ch(\d)\./.exec(key);
    if (c) return 'CH ' + c[1] + ' ' + String(m.label).replace(/^CH /, '');
    const d = /^d(\d)\./.exec(key);
    if (d) return 'DECK ' + d[1] + ' ' + m.label;
    return String(m.label);
  }
  const deckInfo = (n) => eng('deckInfo', n) || null;
  function deckTrack(n) { const i = deckInfo(n); return i && i.loaded ? i.track : null; }
  const widget = (id) => (DJ.ui && DJ.ui.widgets && typeof DJ.ui.widgets.get === 'function' ? DJ.ui.widgets.get(id) || null : null);
  const uiHighlight = (id) => { if (DJ.ui && typeof DJ.ui.highlight === 'function') { try { DJ.ui.highlight(id); } catch (e) { warnOnce('ui.highlight', e); } } };
  const uiFlash = (id) => { if (DJ.ui && typeof DJ.ui.flash === 'function') { try { DJ.ui.flash(id); } catch (e) { warnOnce('ui.flash', e); } } };
  const toast = (msg, kind, ms) => { if (DJ.toast) DJ.toast(msg, Object.assign({}, kind ? { kind } : {}, ms ? { ms } : {})); };
  function kbd(text) { return h('kbd', { class: 'dj-kbd', text }); }

  /** Seek a paused deck through its needle-search control (the engine seeks paused decks on needle touch). */
  function needleSeek(n, sec) {
    const i = deckInfo(n);
    const dur = i && i.duration;
    if (!(dur > 0)) return;
    setc('d' + n + '.needle', clamp(sec / dur, 0, 1), SRC);
    setc('d' + n + '.needle', -1, SRC);
  }
  /** Beat index (multiple of 4) of a deck's first downbeat at or after the track start. */
  function firstDownbeat(n) {
    const t0 = eng('timeOfBeat', n, 0), t1 = eng('timeOfBeat', n, 1);
    if (!isFinite(t0) || !isFinite(t1) || t1 <= t0) return 0;
    if (t0 >= -0.002) return 0;
    return Math.ceil(-t0 / (t1 - t0) / 4 - 1e-9) * 4;
  }
  /** Where to start a deck for a clean bar-aligned entry: the user's cue when it sits on a downbeat, else the
   *  first downbeat. Returns { beat, time }. */
  function entryPoint(n, allowUserCue) {
    const info = deckInfo(n);
    if (allowUserCue && info && info.track && info.track.cuePoint != null && isFinite(info.cuePoint)) {
      const b = eng('beatAt', n, info.cuePoint);
      const k = Math.round(b);
      if (isFinite(b) && Math.abs(b - k) < 0.03 && ((k % 4) + 4) % 4 === 0 && k >= 0) return { beat: k, time: info.cuePoint };
    }
    const k = firstDownbeat(n);
    const t = eng('timeOfBeat', n, k);
    return { beat: k, time: isFinite(t) ? Math.max(0, t) : 0 };
  }

  /* ================================================================== *
   * 1. Top bar
   * ================================================================== */
  const TB = {};
  let recT0 = 0;
  function initTopbar() {
    TB.easy = $('tb-easy'); TB.auto = $('tb-automix'); TB.rec = $('tb-rec'); TB.settings = $('tb-settings'); TB.help = $('tb-help');
    const helpAttr = (el, text, keys) => { if (!el) return; el.setAttribute('data-help', text); if (keys) el.setAttribute('data-shortcut', keys); };
    if (TB.easy) {
      TB.easy.addEventListener('click', () => ctl.toggle('g.easy', 'easy'));
      helpAttr(TB.easy, ctl.meta('g.easy').help + ' Loaded decks get key lock and auto gain, and sync themselves to the playing deck.');
      TB.easy.setAttribute('data-help-label', 'EASY MODE');
    }
    if (TB.auto) {
      TB.auto.addEventListener('click', () => ctl.toggle('auto.on', 'easy'));
      helpAttr(TB.auto, ctl.meta('auto.on').help + ' It picks the next track from the queue (or a suggestion), syncs it and mixes on the phrase.', 'M');
      TB.auto.setAttribute('data-help-label', 'AUTOMIX');
    }
    if (TB.rec) {
      TB.rec.textContent = '';
      TB.recLbl = h('span', { class: 'ez-rec-lbl', text: 'Rec' });
      TB.recTime = h('span', { class: 'ez-rec-time', hidden: true, text: '0:00' });
      TB.rec.append(h('span', { class: 'dot' }), TB.recLbl, TB.recTime);
      TB.rec.addEventListener('click', toggleRec);
      helpAttr(TB.rec, 'Record everything you play from the master output. Press again to stop; you can then save the mix as a file.');
      TB.rec.setAttribute('data-help-label', 'REC');
    }
    if (TB.settings) {
      TB.settings.addEventListener('click', () => openSettings());
      helpAttr(TB.settings, 'Audio outputs, headphones, latency, MIDI controllers and resets.');
      TB.settings.setAttribute('data-help-label', 'SETTINGS');
    }
    if (TB.help) {
      TB.help.addEventListener('click', () => ctl.toggle('g.help', 'easy'));
      TB.help.setAttribute('aria-keyshortcuts', 'H');
    }
    const sync = () => {
      if (TB.easy) TB.easy.setAttribute('aria-pressed', String(!!get('g.easy')));
      if (TB.auto) TB.auto.setAttribute('aria-pressed', String(!!get('auto.on')));
      if (TB.help) TB.help.setAttribute('aria-pressed', String(!!get('g.help')));
      if (TB.rec) {
        const on = !!get('mix.recording');
        TB.rec.setAttribute('aria-pressed', String(on));
        TB.rec.classList.toggle('ez-recording', on);
        TB.recTime.hidden = !on;
        TB.rec.title = on ? 'Stop recording' : 'Record your mix';
      }
    };
    for (const k of ['g.easy', 'auto.on', 'g.help', 'mix.recording']) ctl.on(k, sync);
    ctl.on('mix.recording', (v) => { recT0 = v ? performance.now() : 0; recTick(); });
    sync();
  }
  function toggleRec() {
    if (!DJ.engine || typeof DJ.engine.startRecording !== 'function') { toast('Recording needs the audio engine, which is not available.', 'warn'); return; }
    tapc('mix.rec', 'easy');
  }
  function recTick() {
    if (!TB.recTime || !recT0) return;
    const t = fmtClock((performance.now() - recT0) / 1000);
    if (TB.recTime.textContent !== t) TB.recTime.textContent = t;
  }

  /* ================================================================== *
   * 2. Easy mode: what happens on every load
   * ================================================================== */
  const loadSeq = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const aired = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const playedIds = new Set();            // tracks that were the playing master for a while this session
  const automixLoading = new Set();       // decks automix is loading right now (it handles sync + cue itself)

  function coach(msg) {
    if (U.store.get('easy.coachOff', false)) return;
    const n = U.store.get('easy.coach', 0) | 0;
    if (n >= COACH_MAX) return;
    U.store.set('easy.coach', n + 1);
    toast(msg, null, 5200);
  }
  function onDeckLoaded(e) {
    const n = e && e.deck;
    if (!(n >= 1 && n <= 4)) return;
    loadSeq[n]++;
    aired[n] = 0;
    barDirty = true;
    if (!get('g.easy')) return;
    if (!get('d' + n + '.keylock')) setc('d' + n + '.keylock', 1, 'easy');
    if (!get('g.autogain')) setc('g.autogain', 1, 'easy');
    if (automixLoading.has(n)) return;
    const other = DJ.DECKS.find((k) => k !== n && get('d' + k + '.playing'));
    if (!other) return;
    const t = (e && e.track) || deckTrack(n);
    if (!t || !(t.bpm > 0)) return;                  // nothing to sync to without a beat grid
    if (!get('d' + n + '.sync_enabled')) tapc('d' + n + '.sync', 'easy');
    cueToDownbeat(n);
    const m = eng('masterDeck') || other;
    coach('Synced to deck ' + m + ' — start deck ' + n + ' on the one and bring it in with the crossfader.');
  }
  /** Put a paused deck on its first downbeat and set the cue there (keeps a cue point the user saved). */
  function cueToDownbeat(n) {
    const info = deckInfo(n);
    if (!info || !info.loaded || info.playing || !info.trackBpm) return;
    if (info.track && info.track.cuePoint != null) return;   // the user's own cue wins
    const ep = entryPoint(n, false);
    if (Math.abs(info.position - ep.time) > 0.003) needleSeek(n, ep.time);
    // CUE on a paused deck away from its cue point stores the cue here (quantized onto this very beat)
    if (Math.abs((info.cuePoint || 0) - ep.time) > 0.008) tapc('d' + n + '.cue', 'easy');
  }

  /* ================================================================== *
   * 3. Automix
   *    Phases: idle → loading (next track onto the other side's deck) → waiting (for the outgoing deck's
   *    next phrase / bar) → mixing (controls follow the outgoing deck's beat position) → idle.
   * ================================================================== */
  const AM = {
    phase: 'idle', reason: '', token: 0,
    out: 0, in: 0, S: 0, N: 32, style: 'BLEND', prepBeat: 0, x0: 0.5,
    xf: true, xs: 0, xe: 1, inFader: 0.85, outFader: 0.85,
    k0: 0, f: 1, inStarted: false,
    keys: new Set(), start: {}, saved: {}, echo: null,
    handled: '', status: '', statusKind: '', statusUntil: 0, progress: 0,
  };
  const handledKey = (n) => n + ':' + loadSeq[n];
  const styleName = () => (DJ.AUTOMIX_STYLES || [])[get('auto.style') | 0] || 'EQ SWAP';
  const lengthBeats = () => (DJ.AUTOMIX_BEATS || [])[get('auto.beats') | 0] || 32;
  const deckBpm = (n) => get('d' + n + '.bpm') || 0;
  function beatNow(n) {
    const p = eng('getPosition', n);
    const b = isFinite(p) ? eng('beatAt', n, p) : NaN;
    return isFinite(b) ? b : 0;
  }
  function endBeat(n) {
    const i = deckInfo(n);
    const b = i ? eng('beatAt', n, i.duration) : NaN;
    return isFinite(b) ? b : Infinity;
  }
  function remainingWall(n) {
    const i = deckInfo(n);
    if (!i || !i.loaded) return Infinity;
    const r = Math.max(0.05, Math.abs(i.rate || get('d' + n + '.rate') || 1));
    return (i.duration - eng('getPosition', n)) / r;
  }
  function transSeconds(n) {
    const beats = styleName() === 'CUT' ? 4 : lengthBeats();
    return (beats * 60) / (deckBpm(n) || 120);
  }
  const playingDecks = () => DJ.DECKS.filter((n) => get('d' + n + '.playing'));
  function playingMaster() {
    const m = eng('masterDeck');
    if (m && get('d' + m + '.playing')) return m;
    for (const n of [deckA(), deckB(), 1, 2, 3, 4]) if (get('d' + n + '.playing')) return n;
    return 0;
  }
  function setPhase(p) {
    AM.phase = p;
    setc('auto.active', p === 'idle' ? 0 : 1, SRC);
    barDirty = true;
    kickRaf();
  }
  function status(msg, kind, holdMs) {
    AM.status = msg; AM.statusKind = kind || '';
    AM.statusUntil = holdMs ? performance.now() + holdMs : 0;
    if (AM.live && msg !== AM.liveMsg && (kind || holdMs)) { AM.liveMsg = msg; AM.live.textContent = msg; }
  }
  /** A deck is "prepared" when the user (or automix) loaded a track there that has not been aired yet. */
  function isPrepared(n, outTrackId) {
    if (!get('d' + n + '.loaded') || get('d' + n + '.playing')) return false;
    if (aired[n] >= AIRED_SEC) return false;
    const t = deckTrack(n);
    if (!t) return false;
    return t.id !== outTrackId || libTracks().filter((x) => x && x.hasAudio).length <= 1;
  }
  /** Up to `max` next-track candidates, in the order automix would use them. Does not consume the queue. */
  function upNext(max) {
    const out = playingMaster();
    const inDeck = out ? otherSide(out) : deckB();
    const outT = out ? deckTrack(out) : null;
    const outId = outT ? outT.id : null;
    const busy = new Set(playingDecks().map((n) => (deckTrack(n) || {}).id).filter(Boolean));
    const res = [], seen = new Set();
    const add = (t, src, deck) => {
      if (!t || seen.has(t.id) || res.length >= max) return;
      seen.add(t.id); res.push({ track: t, src, deck: deck || 0 });
    };
    if (out && isPrepared(inDeck, outId)) add(deckTrack(inDeck), 'deck', inDeck);
    else if (!out) for (const n of [deckA(), deckB()]) if (isPrepared(n, null)) add(deckTrack(n), 'deck', n);
    const L = lib();
    if (L && Array.isArray(L.queue)) for (const id of L.queue) { const t = trackById(id); if (t && t.hasAudio && !busy.has(t.id)) add(t, 'queue'); }
    const sug = libCall('suggest', 8);
    if (Array.isArray(sug)) for (const t of sug) if (t && t.hasAudio && t.id !== outId && !busy.has(t.id) && !playedIds.has(t.id)) add(t, 'suggest');
    if (res.length < max) {
      const rest = libTracks().filter((t) => t && t.hasAudio && t.id !== outId && !busy.has(t.id) && !seen.has(t.id));
      rest.sort((a, b) => (playedIds.has(a.id) ? 1 : 0) - (playedIds.has(b.id) ? 1 : 0) || (a.lastPlayed || 0) - (b.lastPlayed || 0) || (a.addedAt || 0) - (b.addedAt || 0));
      for (const t of rest) add(t, 'library');
    }
    if (!res.length && outT && outT.hasAudio !== false) add(outT, 'library');   // one-track library: mix it into itself
    return res;
  }
  /** Take the next track for deck `inDeck` (consumes the queue entry). */
  function takeNext(exclude) {
    const L = lib();
    if (L && typeof L.dequeue === 'function') {
      for (let i = 0; i < 50; i++) {
        let t = null;
        try { t = L.dequeue(); } catch (e) { warnOnce('library.dequeue', e); break; }
        if (!t) break;
        if (typeof t === 'string') t = trackById(t);
        if (t && t.hasAudio && !exclude.has(t.id)) return t;
        if (t && !t.hasAudio) toast('Skipped "' + title(t) + '" in the queue: it has no audio file yet.', 'warn');
      }
    }
    const c = upNext(6).find((x) => x.src !== 'deck' && x.src !== 'queue' && !exclude.has(x.track.id));
    return c ? c.track : null;
  }
  function waitLoaded(n, id, ms) {
    const ok = () => { const t = deckTrack(n); return !!(t && t.id === id && get('d' + n + '.loaded')); };
    if (ok()) return Promise.resolve(true);
    return new Promise((res) => {
      const off = DJ.bus.on('deck:loaded', (e) => { if (e && e.deck === n && ok()) { off(); clearTimeout(t); res(true); } });
      const t = setTimeout(() => { off(); res(ok()); }, ms);
    });
  }
  async function loadInto(n, track) {
    automixLoading.add(n);
    try {
      const L = lib();
      const p = L && typeof L.loadToDeck === 'function' ? L.loadToDeck(track.id, n)
        : DJ.engine && typeof DJ.engine.loadTrack === 'function' ? DJ.engine.loadTrack(n, track) : Promise.reject(new Error('no engine'));
      await Promise.resolve(p);
      return await waitLoaded(n, track.id, 15000);
    } catch (e) {
      return false;
    } finally { automixLoading.delete(n); }
  }

  /** MIX NOW / auto trigger. */
  async function trigger(reason) {
    if (AM.phase === 'waiting' && reason === 'now') { reschedule(); return; }
    if (AM.phase !== 'idle') { if (reason === 'now') toast('A transition is already running.'); return; }
    if (!DJ.engine) { toast('Automix needs the audio engine.', 'warn'); return; }
    const out = playingMaster();
    if (!out) { kickoff(reason); return; }
    const inDeck = otherSide(out);
    const token = ++AM.token;
    Object.assign(AM, { reason, out, in: inDeck, keys: new Set(), start: {}, saved: {}, echo: null, inStarted: false, blendOnly: false, progress: 0 });
    AM.handled = handledKey(out);
    const outT = deckTrack(out);
    if (get('d' + inDeck + '.playing')) {
      AM.inStarted = AM.blendOnly = true;           // both decks already playing: blend into the other one now
    } else if (!isPrepared(inDeck, outT ? outT.id : null)) {
      setPhase('loading');
      const exclude = new Set([outT && outT.id].filter(Boolean));
      let ok = false;
      for (let attempt = 0; attempt < 3 && !ok; attempt++) {
        const t = takeNext(exclude);
        if (!t) break;
        exclude.add(t.id);
        status('Loading "' + title(t) + '" on deck ' + inDeck + '…');
        ok = await loadInto(inDeck, t);
        if (token !== AM.token) return;
      }
      if (!ok && get('d' + inDeck + '.loaded') && deckTrack(inDeck)) ok = true;   // nothing new: replay what is there
      if (!ok) {
        setPhase('idle');
        status('Nothing to mix next. Queue tracks with LOAD PREPARE (or the Queue button in the library), or add music.', 'warn', 12000);
        return;
      }
    }
    if (token !== AM.token) return;
    if (!get('d' + out + '.playing')) {             // the outgoing deck stopped while we were loading
      prepare();
      startIncoming(0);
      finish();
      return;
    }
    prepare();
    schedule();
    setPhase('waiting');
    stepWaiting();
  }
  /** Turn automix on with silence: start a deck so there is something to mix from. */
  async function kickoff(reason) {
    if (AM.phase !== 'idle') return;
    const token = ++AM.token;
    let n = [deckA(), deckB()].find((d) => isPrepared(d, null)) || 0;
    if (!n) {
      n = deckA();
      const t = takeNext(new Set());
      if (!t && !get('d' + n + '.loaded')) {          // (with nothing new, play what is on deck A)
        status('Automix is waiting for music: add tracks to the library or queue some.', 'warn', 10000);
        if (reason === 'now') toast('Load a track first — there is nothing to mix yet.', 'warn');
        return;
      }
      if (t) {
        setPhase('loading');
        status('Loading "' + title(t) + '" on deck ' + n + '…');
        const ok = await loadInto(n, t);
        setPhase('idle');
        if (token !== AM.token) return;
        if (!ok) { status('Could not load "' + title(t) + '".', 'warn', 8000); return; }
      }
    }
    const a = get('ch' + n + '.xf_assign') | 0;
    if (a !== 1) setc('mix.xfader', a === 0 ? 0 : 1, SRC);
    if (get('ch' + n + '.fader') < 0.3) setc('ch' + n + '.fader', 0.85, SRC);
    if ((get('ch' + n + '.input') | 0) !== 0) setc('ch' + n + '.input', 0, SRC);
    cueToDownbeat(n);
    tapc('d' + n + '.play', SRC);
    status('Automix started deck ' + n + ': "' + title(deckTrack(n)) + '".', 'ok', 6000);
  }
  /** Capture start values, put the incoming deck in sync on its downbeat, decide the volume model. */
  function prepare() {
    const o = AM.out, i = AM.in, co = 'ch' + o + '.', ci = 'ch' + i + '.';
    AM.style = styleName();
    AM.N = AM.style === 'CUT' ? 1 : lengthBeats();
    if ((get(ci + 'input') | 0) !== 0) setc(ci + 'input', 0, SRC);          // the deck must feed its channel
    if (get('d' + i + '.bpm') > 0 && !get('d' + i + '.sync_enabled')) tapc('d' + i + '.sync', SRC);
    if (get('g.easy') && !get('d' + i + '.keylock')) setc('d' + i + '.keylock', 1, SRC);
    if (!AM.inStarted) {
      const ep = entryPoint(i, true);
      AM.k0 = ep.beat;
      const info = deckInfo(i);
      if (info && Math.abs(info.position - ep.time) > 0.002) needleSeek(i, ep.time);
    }
    const track = (k) => { AM.keys.add(k); if (!(k in AM.start)) AM.start[k] = get(k); };
    const save = (k, v) => { track(k); if (!(k in AM.saved)) AM.saved[k] = get(k); setc(k, v, SRC); };
    const ao = get(co + 'xf_assign') | 0, ai = get(ci + 'xf_assign') | 0;
    AM.xf = ao !== 1 && ai !== 1 && ao !== ai;
    if (AM.xf) {
      track('mix.xfader');
      AM.xs = ao === 0 ? 0 : 1; AM.xe = 1 - AM.xs;
      AM.x0 = get('mix.xfader');
      if (get(ci + 'fader') < 0.3) { track(ci + 'fader'); setc(ci + 'fader', Math.max(0.7, get(co + 'fader')), SRC); }
    } else {
      track(co + 'fader'); track(ci + 'fader');
      AM.outFader = get(co + 'fader') > 0.05 ? get(co + 'fader') : 0.85;
      AM.inFader = get(ci + 'fader') >= 0.3 ? get(ci + 'fader') : AM.outFader;
    }
    for (const k of ['low', 'mid', 'hi']) track(co + k);
    for (const k of ['low', 'mid', 'hi', 'color']) track(ci + k);
    if (AM.style === 'FILTER') {
      track(co + 'color');
      const fi = (DJ.COLOR_FX || []).indexOf('FILTER');
      if (fi >= 0 && (get('mix.color_fx') | 0) !== fi) save('mix.color_fx', fi);
    }
    if (AM.style === 'ECHO OUT') prepareEcho(save);
    if (!AM.inStarted) {                            // the incoming deck is silent: set its start values now
      const T = targets(0);
      for (const k in T) if (k.startsWith(ci)) setA(k, T[k]);
    }
  }
  /** Route the outgoing channel (only) through an FX unit with an ECHO slot. Everything changed is restored. */
  function prepareEcho(save) {
    const co = AM.out, ci = AM.in;
    const ECHO = Math.max(0, (DJ.FX_TYPES || []).indexOf('ECHO'));
    const ONE = Math.max(0, (DJ.FX_BEATS || []).indexOf(1));
    const u = [1, 2].find((x) => get('ch' + co + '.fx' + x) && !get('ch' + ci + '.fx' + x)) || (co % 2 ? 1 : 2);
    if (!get('ch' + co + '.fx' + u)) save('ch' + co + '.fx' + u, 1);
    if (get('ch' + ci + '.fx' + u)) save('ch' + ci + '.fx' + u, 0);
    const s = [1, 2, 3].find((x) => (get('fx' + u + '.type' + x) | 0) === ECHO) || 1;
    if ((get('fx' + u + '.type' + s) | 0) !== ECHO) save('fx' + u + '.type' + s, ECHO);
    save('fx' + u + '.on' + s, 0);
    save('fx' + u + '.lvl' + s, 0.35);
    save('fx' + u + '.beats', ONE);
    AM.echo = { u, s };
  }
  /** Pick the start beat S on the outgoing grid: the next 8-bar phrase that leaves room for the whole
   *  transition (automatic mixes), else the next bar; shorten the transition if the track ends sooner. */
  function schedule() {
    const o = AM.out;
    const bNow = beatNow(o), endB = endBeat(o);
    const lead = AM.reason === 'now' ? 0.75 : 1.5;
    const next = (m) => Math.ceil((bNow + lead) / m - 1e-9) * m;
    let N = AM.N, S;
    if (AM.inStarted) S = next(4);
    else if (AM.reason === 'auto') { S = next(32); if (S + N > endB) S = next(4); }
    else S = next(4);
    if (S + N > endB && isFinite(endB)) {
      if (S >= endB - 1) S = Math.max(Math.ceil(bNow + 0.5), Math.floor(endB - 1));
      const room = Math.floor(endB - S);
      if (AM.style !== 'CUT') N = room >= 8 ? Math.floor(room / 4) * 4 : Math.max(1, room);
    }
    AM.S = S; AM.N = Math.max(1, N); AM.prepBeat = bNow;
  }
  /** MIX NOW while waiting for a phrase: go on the next bar instead. */
  function reschedule() {
    const bNow = beatNow(AM.out);
    const S = Math.ceil((bNow + 0.75) / 4 - 1e-9) * 4;
    if (S < AM.S) { AM.S = S; AM.prepBeat = Math.min(AM.prepBeat, bNow); }
    status('Mixing on the next bar.', 'ok', 2500);
  }
  const setA = (k, v) => {
    if (!has(k) || !isFinite(v)) return;
    const m = ctl.meta(k);
    if (m.type === 'enum' || m.type === 'toggle') v = Math.round(v);
    if (Math.abs(get(k) - v) > 1e-4) ctl.set(k, v, SRC);
  };
  /** Control values of the running transition at outgoing-beat offset b (0 = incoming starts, N = done). */
  function targets(b) {
    const N = AM.N, st = AM.start, co = 'ch' + AM.out + '.', ci = 'ch' + AM.in + '.';
    const half = N >= 8 ? Math.max(4, Math.round(N / 8) * 4) : Math.max(1, N / 2);
    const sw = N >= 16 ? 1 : 0.5;                      // bass swap ramp length (beats), landing on the bar line
    const T = {};
    let x;
    // a deck that was already playing when the mix started keeps its own EQ as the starting point
    const i0 = (k, v) => (AM.blendOnly && st[ci + k] != null ? st[ci + k] : v);
    T[ci + 'hi'] = 0.5; T[ci + 'mid'] = 0.5; T[ci + 'low'] = 0.5; T[ci + 'color'] = lin(b, 0, Math.min(4, N), i0('color', 0.5), 0.5);
    const bassSwap = () => {
      T[ci + 'low'] = lin(b, half - sw, half, i0('low', 0), 0.5);
      T[co + 'low'] = lin(b, half - sw, half, st[co + 'low'], 0);
    };
    switch (AM.style) {
      case 'BLEND':
        x = lin(b, 0, N, 0, 1);
        bassSwap();
        break;
      case 'EQ SWAP': {
        const xin = Math.min(2, N / 4), xout = N >= 8 ? 4 : N / 2;
        x = b < N - xout ? lin(b, 0, xin, 0, 0.5) : lin(b, N - xout, N, 0.5, 1);
        T[ci + 'hi'] = lin(b, 0, half, i0('hi', 0), 0.5);
        T[ci + 'mid'] = lin(b, 0, half, i0('mid', 0), 0.5);
        bassSwap();
        T[co + 'mid'] = lin(b, half, N, st[co + 'mid'], 0.1);
        T[co + 'hi'] = lin(b, half, N, st[co + 'hi'], 0.1);
        break;
      }
      case 'ECHO OUT': {
        const e0 = Math.max(0, N - Math.min(4, N / 2));  // the echo takes the last bar
        x = b >= N ? 1 : lin(b, 0, Math.max(1, Math.min(8, e0)), 0, 0.5);
        T[ci + 'low'] = b >= N ? 0.5 : AM.blendOnly ? lin(b, 0, 1, i0('low', 0), 0) : 0;   // the new bass drops on the one
        T[co + 'low'] = lin(b, e0, e0 + 1, st[co + 'low'], 0.2);
        if (AM.echo) {
          const k = 'fx' + AM.echo.u + '.';
          T[k + 'on' + AM.echo.s] = b >= e0 && b < N ? 1 : 0;
          T[k + 'lvl' + AM.echo.s] = lin(b, e0, N, 0.35, 0.9);
        }
        break;
      }
      case 'FILTER': {
        x = b < N - 1 ? lin(b, 0, Math.min(4, N / 2), 0, 0.5) : lin(b, N - 1, N, 0.5, 1);
        const p = clamp(b / N, 0, 1), c0 = st[co + 'color'] != null ? st[co + 'color'] : 0.5;
        T[co + 'color'] = c0 + (0.94 - c0) * p * p;      // high-pass sweep, most of it in the second half
        bassSwap();
        break;
      }
      default: // CUT
        x = b >= 0 ? 1 : 0;
    }
    if (AM.xf) { const xa = AM.blendOnly ? AM.x0 : AM.xs; T['mix.xfader'] = xa + (AM.xe - xa) * x; }
    else {
      T[ci + 'fader'] = AM.inFader * Math.min(1, 2 * x);
      T[co + 'fader'] = AM.outFader * Math.min(1, 2 * (1 - x));
    }
    return T;
  }
  function apply(b) {
    const T = targets(b);
    for (const k in T) setA(k, T[k]);
  }
  /** Start the incoming deck; if we are late (hidden tab, slow frame) seek it so its downbeat still lands on S. */
  function startIncoming(lateBeats) {
    const i = AM.in;
    const bo = deckBpm(AM.out), bi = deckBpm(i);
    let f = 1;
    if (bo > 0 && bi > 0) { const r = bi / bo; f = r > 1.4 ? 2 : r < 0.71 ? 0.5 : 1; }
    AM.f = f;
    if (lateBeats > 0.04 && bi > 0) {
      const t = eng('timeOfBeat', i, AM.k0 + lateBeats * f);
      if (isFinite(t)) needleSeek(i, t);
    }
    if (!get('d' + i + '.playing')) tapc('d' + i + '.play', SRC);
    AM.inStarted = true;
    const t = deckTrack(i);
    if (t) playedIds.add(t.id);
  }
  function stepWaiting() {
    const o = AM.out;
    if (!get('d' + o + '.playing')) {               // outgoing stopped (ended / paused): bring the new one in now
      startIncoming(0); finish(); return;
    }
    const b = beatNow(o);
    if (AM.xf && !AM.inStarted) {                   // pre-roll: crossfader to the outgoing side before the start
      const span = Math.min(2, Math.max(0.25, AM.S - AM.prepBeat));
      setA('mix.xfader', lin(b, AM.prepBeat, AM.prepBeat + span, AM.x0, AM.xs));
    }
    if (b >= AM.S - 0.002) {
      if (!AM.inStarted) startIncoming(b - AM.S);
      setPhase('mixing');
      apply(b - AM.S);
      AM.progress = 0;
      return;
    }
    const left = AM.S - b, bars = Math.ceil(left / 4 - 1e-9);
    const what = (AM.S % 32 === 0 && AM.reason === 'auto') ? 'next phrase' : 'next bar';
    status('Deck ' + AM.in + ' comes in on the ' + what + ' · ' + (left > 4 ? bars + ' bars' : Math.ceil(left) + (Math.ceil(left) === 1 ? ' beat' : ' beats')) + ' · ' + AM.style);
  }
  function stepMixing() {
    const o = AM.out, i = AM.in;
    if (!get('d' + i + '.playing')) { cancel('deck ' + i + ' was stopped'); return; }
    if (!get('d' + o + '.playing')) { finish(); return; }
    const b = beatNow(o) - AM.S;
    if (b >= AM.N) { finish(); return; }
    apply(b);
    AM.progress = clamp(b / AM.N, 0, 1);
    status(AM.style + ' · deck ' + o + ' → deck ' + i + ' · beat ' + Math.max(1, Math.floor(b) + 1) + ' of ' + AM.N);
  }
  function amStep() {
    try {
      if (AM.phase === 'waiting') stepWaiting();
      else if (AM.phase === 'mixing') stepMixing();
    } catch (e) {
      console.error('[easy] automix step failed', e);
      cancel('an internal error');
    }
  }
  function restoreSaved(filter) {
    for (const k of Object.keys(AM.saved)) {
      if (filter && !filter(k)) continue;
      setc(k, AM.saved[k], SRC);
      delete AM.saved[k];
    }
  }
  function finish() {
    const o = AM.out, i = AM.in;
    apply(AM.N);                                    // land every control on its end value
    if (AM.echo) setc('fx' + AM.echo.u + '.on' + AM.echo.s, 0, SRC);  // echo tail rings out
    if (get('d' + o + '.playing')) tapc('d' + o + '.play', SRC);
    if (get('d' + i + '.playing') && !get('d' + i + '.master') && get('d' + i + '.bpm') > 0) {
      const sh = shiftKeyOf(i), held = get(sh) > 0;  // SHIFT + SYNC = make the new deck the tempo master
      if (!held) ctl.press(sh, 1, SRC);
      tapc('d' + i + '.sync', SRC);
      if (!held) ctl.release(sh, SRC);
    }
    for (const k of ['low', 'mid', 'hi', 'color']) setc('ch' + o + '.' + k, 0.5, SRC);
    if (!AM.xf) setc('ch' + o + '.fader', AM.outFader, SRC);
    restoreSaved();
    const t = deckTrack(i);
    if (t) playedIds.add(t.id);
    AM.keys = new Set(); AM.echo = null; AM.progress = 1;
    setPhase('idle');
    status('Mixed into deck ' + i + (t ? ': "' + title(t) + '"' : '') + '.', 'ok', 7000);
    DJ.bus.emit('automix:done', { from: o, to: i });
    if (get('auto.on')) setTimeout(preloadNext, 2500);
  }
  function cancel(why) {
    if (AM.phase === 'idle') return;
    AM.token++;
    if (AM.echo) setc('fx' + AM.echo.u + '.on' + AM.echo.s, 0, SRC);
    const colorsCentred = DJ.CHANNELS.every((c) => Math.abs(get('ch' + c + '.color') - 0.5) < 0.03);
    restoreSaved((k) => k !== 'mix.color_fx' || colorsCentred);
    AM.saved = {}; AM.keys = new Set(); AM.echo = null;
    setPhase('idle');
    status('Automix let go: ' + why + '. You are in control.', 'warn', 9000);
    DJ.bus.emit('automix:cancelled', { reason: why });
  }
  /** After a mix, load the next track on the free deck early so its waveform is ready. */
  async function preloadNext() {
    if (!get('auto.on') || AM.phase !== 'idle') return;
    const out = playingMaster();
    if (!out || playingDecks().length !== 1) return;
    const inDeck = otherSide(out);
    const outT = deckTrack(out);
    if (get('d' + inDeck + '.playing') || isPrepared(inDeck, outT ? outT.id : null)) return;
    const t = takeNext(new Set([outT && outT.id].filter(Boolean)));
    if (!t) return;
    const token = AM.token;
    const ok = await loadInto(inDeck, t);
    if (token !== AM.token || !ok) return;
    status('Next up on deck ' + inDeck + ': "' + title(t) + '".', 'ok', 6000);
  }
  /** Automatic trigger: the only playing deck is (transition + 8 s) from its end. */
  function autoCheck() {
    if (!get('auto.on') || AM.phase !== 'idle') return;
    const pl = playingDecks();
    if (pl.length !== 1) return;
    const o = pl[0];
    if (AM.handled === handledKey(o)) return;
    if (remainingWall(o) <= transSeconds(o) + 8) trigger('auto');
  }
  function onAnyCtl(key, v, prev, src) {
    if (src === SRC) return;
    if ((AM.phase === 'waiting' || AM.phase === 'mixing') && AM.keys.has(key)) cancel('you moved ' + ctlLabel(key));
  }

  /* ---------------- automix bar UI ---------------- */
  const BAR = {};
  let barDirty = true, lastNextSig = '';
  function buildBar() {
    const root = $('automix-bar');
    if (!root) return;
    root.textContent = '';
    root.classList.add('ez-am');
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', 'Automix');
    BAR.toggle = h('button', {
      type: 'button', class: 'ez-am-toggle', 'aria-pressed': 'false',
      'data-help': ctl.meta('auto.on').help, 'data-help-label': 'AUTOMIX', 'data-shortcut': 'M',
      onclick: () => ctl.toggle('auto.on', 'easy'),
    }, h('span', { class: 'ez-led' }), h('span', { text: 'AUTOMIX' }));
    BAR.status = h('div', { class: 'ez-am-status' });
    BAR.fill = h('i');
    BAR.prog = h('div', { class: 'ez-am-prog', role: 'progressbar', 'aria-label': 'Transition progress', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, BAR.fill);
    AM.live = h('div', { class: 'dj-sr', 'aria-live': 'polite' });
    const main = h('div', { class: 'ez-am-main' }, BAR.status, BAR.prog, AM.live);
    BAR.next = h('ol', { class: 'ez-am-list' });
    const nextBox = h('div', { class: 'ez-am-next', 'data-help': 'The next tracks automix will play: a track you loaded on the free deck first, then the queue (LOAD PREPARE), then suggestions that match the key and tempo.', 'data-help-label': 'UP NEXT' },
      h('span', { class: 'ez-am-cap', text: 'UP NEXT' }), BAR.next);
    const sel = (key, opts, cap, help) => {
      const s = h('select', { class: 'ez-am-select', 'aria-label': cap });
      opts.forEach((o, i) => s.append(h('option', { value: String(i), text: o })));
      s.value = String(get(key) | 0);
      s.addEventListener('change', () => ctl.set(key, +s.value, 'easy'));
      ctl.on(key, (v) => { s.value = String(v | 0); barDirty = true; });
      return { s, wrap: h('label', { class: 'ez-am-field', 'data-help': help, 'data-help-label': cap }, h('span', { class: 'ez-am-cap', text: cap }), s) };
    };
    BAR.style = sel('auto.style', DJ.AUTOMIX_STYLES || [], 'STYLE', 'How automix blends: BLEND, EQ SWAP, ECHO OUT, FILTER or CUT.');
    BAR.len = sel('auto.beats', (DJ.AUTOMIX_BEATS || []).map((b) => b + ' beats'), 'LENGTH', ctl.meta('auto.beats').help + ' 32 beats = 8 bars.');
    BAR.now = h('button', {
      type: 'button', class: 'dj-btn dj-btn-small ez-am-now', text: 'MIX NOW',
      'data-help': ctl.meta('auto.mixnow').help + ' It starts on the next bar, synced.', 'data-help-label': 'MIX NOW', 'data-shortcut': 'Space (with Automix on)',
      onclick: () => tapc('auto.mixnow', 'easy'),
    });
    root.append(BAR.toggle, main, nextBox, h('div', { class: 'ez-am-opts' }, BAR.style.wrap, BAR.len.wrap), BAR.now);
    ctl.on('auto.on', () => { barDirty = true; });
    renderBar(true);
  }
  function idleStatus() {
    if (!get('auto.on')) return { msg: 'Automix is off. MIX NOW does one synced transition; switch Automix on to let the booth play the queue.', kind: '' };
    const pl = playingDecks();
    if (!pl.length) return { msg: 'Automix is on and waiting for music — press PLAY or queue some tracks.', kind: '' };
    if (pl.length > 1) return { msg: 'Automix is on · you are mixing by hand (two decks playing).', kind: '' };
    const o = pl[0];
    if (AM.handled === handledKey(o)) return { msg: 'Automix is on · deck ' + o + ' playing; this track was already handled — press MIX NOW to go again.', kind: '' };
    const left = remainingWall(o) - transSeconds(o) - 8;
    const st = styleName();
    return { msg: 'Automix is on · deck ' + o + ' playing · next mix in ' + fmtClock(Math.max(0, left)) + ' (' + st + (st === 'CUT' ? '' : ', ' + lengthBeats() + ' beats') + ')', kind: '' };
  }
  function renderStatus() {
    if (!BAR.status) return;
    let msg = AM.status, kind = AM.statusKind;
    if (AM.phase === 'idle' && (!AM.statusUntil || performance.now() > AM.statusUntil)) { const s = idleStatus(); msg = s.msg; kind = s.kind; }
    if (BAR.status.textContent !== msg) BAR.status.textContent = msg;
    const cls = 'ez-am-status' + (kind ? ' ez-' + kind : '');
    if (BAR.status.className !== cls) BAR.status.className = cls;
    renderProgress();
  }
  function renderBar(force) {
    if (!BAR.status) return;
    const on = !!get('auto.on');
    BAR.toggle.setAttribute('aria-pressed', String(on));
    renderStatus();
    const root = $('automix-bar');
    if (root) { root.classList.toggle('ez-am-on', on); root.setAttribute('data-phase', AM.phase); }
    BAR.now.disabled = AM.phase === 'loading' || AM.phase === 'mixing';
    BAR.now.title = STYLE_HELP[styleName()] || '';
    BAR.style.wrap.title = STYLE_HELP[styleName()] || '';
    if (!force && !barDirty) return;
    barDirty = false;
    const list = upNext(3);
    const mt = deckTrack(playingMaster());
    const sig = list.map((c) => c.src + c.track.id).join('|') + (mt ? mt.id : '');
    if (sig === lastNextSig && !force) return;
    lastNextSig = sig;
    BAR.next.textContent = '';
    if (!list.length) BAR.next.append(h('li', { class: 'ez-am-empty', text: lib() ? 'Queue is empty — use LOAD PREPARE or the library\'s Queue button.' : 'Load tracks on the decks to mix them.' }));
    const SRC_LABEL = { deck: 'DECK', queue: 'QUEUE', suggest: 'MATCH', library: 'LIBRARY' };
    for (const c of list) {
      const t = c.track;
      const tag = c.src === 'deck' ? 'DECK ' + c.deck : SRC_LABEL[c.src];
      const meta = [];
      if (t.bpm) meta.push(U.fmtBpm(t.bpm));
      const keyEl = t.key ? h('span', { class: 'ez-am-key' + (mt && mt.key && U.keyCompat(mt.key, t.key) >= 2 ? ' ez-ok' : ''), text: t.key }) : null;
      BAR.next.append(h('li', null,
        h('span', { class: 'ez-am-src ez-src-' + c.src, text: tag }),
        h('span', { class: 'ez-am-title', text: title(t) + (t.artist ? ' — ' + t.artist : '') }),
        h('span', { class: 'ez-am-meta', text: meta.join(' ') }), keyEl));
    }
  }
  function renderProgress() {
    if (!BAR.fill) return;
    const p = AM.phase === 'mixing' ? AM.progress : AM.phase === 'idle' && AM.progress >= 1 && AM.statusUntil > performance.now() ? 1 : 0;
    const w = (p * 100).toFixed(1) + '%';
    if (BAR.fill.style.width !== w) { BAR.fill.style.width = w; BAR.prog.setAttribute('aria-valuenow', String(Math.round(p * 100))); }
    BAR.prog.classList.toggle('ez-wait', AM.phase === 'waiting' || AM.phase === 'loading');
  }

  /* ================================================================== *
   * 4. Help mode (#help-tip)
   * ================================================================== */
  const TIP = { el: null, target: null, pinned: false, showT: 0, hideT: 0 };
  const EXEMPT = '#tb-help, .ez-helpbar, #help-tip, .dj-modal-wrap, .ez-tour, .ez-offer, .ez-learnbar';
  function helpTargetOf(node) {
    if (!node || !node.closest) return null;
    if (node.closest(EXEMPT)) return null;
    return node.closest('[data-widget], [data-help]');
  }
  function tipInfo(el) {
    if (el.hasAttribute('data-widget')) {
      const id = el.getAttribute('data-widget');
      const w = widget(id);
      let key = '';
      try { key = w && typeof w.control === 'function' ? w.control() : ''; } catch (e) { key = ''; }
      const m = key && ctl.meta(key);
      return {
        label: (w && w.label) || (m && m.label) || el.getAttribute('aria-label') || id,
        help: (w && w.help) || (m && m.help) || el.getAttribute('data-help') || '',
        keys: shortcutFor(id),
        midi: midiDescribeFor(id),
      };
    }
    return {
      label: el.getAttribute('data-help-label') || el.getAttribute('aria-label') || (el.textContent || '').trim().slice(0, 40),
      help: el.getAttribute('data-help') || '',
      keys: el.getAttribute('data-shortcut') || '',
      midi: '',
    };
  }
  function showTip(el, pinned) {
    const tip = TIP.el;
    if (!tip || !el) return;
    clearTimeout(TIP.hideT);
    const info = tipInfo(el);
    TIP.target = el; TIP.pinned = !!pinned;
    tip.textContent = '';
    tip.append(h('b', { class: 'ez-tip-title', text: info.label }));
    if (info.help) tip.append(h('p', { class: 'ez-tip-help', text: info.help }));
    const foot = h('div', { class: 'ez-tip-foot' });
    if (info.keys) foot.append(h('span', { class: 'ez-tip-k' }, h('span', { text: 'Keyboard' }), kbd(info.keys)));
    if (info.midi) foot.append(h('span', { class: 'ez-tip-k' }, h('span', { text: 'MIDI' }), h('span', { class: 'dj-chip', text: info.midi })));
    if (foot.childNodes.length) tip.append(foot);
    tip.hidden = false;
    placeTip();
  }
  function placeTip() {
    const tip = TIP.el, el = TIP.target;
    if (!tip || !el || tip.hidden) return;
    const r = el.getBoundingClientRect();
    const vw = document.documentElement.clientWidth || innerWidth, vh = innerHeight;
    tip.style.left = '0px'; tip.style.top = '0px';
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    const below = r.bottom + 12 + th <= vh - 6 || r.top - 12 - th < 6;
    const top = below ? Math.min(vh - th - 6, r.bottom + 12) : r.top - 12 - th;
    const cx = r.left + r.width / 2;
    const left = clamp(cx - tw / 2, 8, Math.max(8, vw - tw - 8));
    tip.style.left = Math.round(left) + 'px';
    tip.style.top = Math.round(Math.max(6, top)) + 'px';
    tip.style.setProperty('--ax', Math.round(clamp(cx - left, 14, tw - 14)) + 'px');
    tip.classList.toggle('ez-tip-above', !below);
  }
  function hideTip(delay) {
    clearTimeout(TIP.hideT); clearTimeout(TIP.showT);
    const go = () => { if (TIP.el) TIP.el.hidden = true; TIP.target = null; TIP.pinned = false; };
    if (delay) TIP.hideT = setTimeout(go, delay); else go();
  }
  const helpOn = () => !!get('g.help');
  function initHelpMode() {
    TIP.el = $('help-tip');
    if (TIP.el) { TIP.el.hidden = true; TIP.el.classList.add('ez-tip'); }
    // block operating controls while help mode / MIDI learn is on (capture phase, before the controls see it)
    const block = (e) => {
      if (!helpOn() && !LEARN.active) return false;
      const t = helpTargetOf(e.target);
      if (!t) return false;
      if (LEARN.active && !t.hasAttribute('data-widget')) return false;
      e.preventDefault(); e.stopPropagation(); if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      return t;
    };
    window.addEventListener('pointerdown', (e) => {
      if (!helpOn() && !LEARN.active) return;
      const t = block(e);
      if (!t) { if (helpOn() && TIP.pinned && !(e.target.closest && e.target.closest('#help-tip'))) hideTip(); return; }
      if (LEARN.active) { learnSelect(t.getAttribute('data-widget')); return; }
      showTip(t, true);
    }, true);
    for (const type of ['click', 'dblclick', 'mousedown', 'contextmenu']) window.addEventListener(type, block, true);
    window.addEventListener('keydown', (e) => {       // keyboard users: Space/Enter on a focused control shows its tip
      if (!helpOn() || (e.key !== ' ' && e.key !== 'Enter')) return;
      const t = helpTargetOf(e.target);
      if (!t) return;
      e.preventDefault(); e.stopPropagation(); if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      showTip(t, true);
    }, true);
    document.addEventListener('pointerover', (e) => {
      if (!helpOn() || e.pointerType !== 'mouse') return;
      const t = helpTargetOf(e.target);
      if (!t) { if (!TIP.pinned && TIP.target) hideTip(160); return; }
      if (t === TIP.target) { clearTimeout(TIP.hideT); return; }
      clearTimeout(TIP.showT);
      TIP.showT = setTimeout(() => showTip(t, false), TIP.target ? 0 : 70);
    });
    document.addEventListener('pointerout', (e) => {
      if (!helpOn() || e.pointerType !== 'mouse' || TIP.pinned) return;
      const to = helpTargetOf(e.relatedTarget);
      if (!to) hideTip(180);
    });
    document.addEventListener('focusin', (e) => { if (helpOn()) { const t = helpTargetOf(e.target); if (t) showTip(t, false); } });
    window.addEventListener('scroll', () => { if (TIP.target) placeTip(); }, { passive: true, capture: true });
    window.addEventListener('resize', () => { if (TIP.target) placeTip(); placeHelpBar(); });
    ctl.on('g.help', (v) => {
      document.body.classList.toggle('ez-helpmode', !!v);
      if (v) showHelpBar(); else { hideHelpBar(); hideTip(); }
    });
    if (get('g.help')) { document.body.classList.add('ez-helpmode'); showHelpBar(); }
  }
  let helpBar = null;
  function showHelpBar() {
    if (helpBar) return;
    helpBar = h('div', { class: 'ez-helpbar', role: 'region', 'aria-label': 'Help mode' },
      h('span', { class: 'ez-helpbar-tag', text: 'HELP MODE' }),
      h('span', { class: 'ez-helpbar-text', text: 'Hover or tap any control to see what it does. Controls do not move while help is on.' }),
      h('span', { class: 'ez-helpbar-acts' },
        h('button', { type: 'button', class: 'dj-btn dj-btn-small', text: 'Guide & shortcuts', onclick: () => openHelp() }),
        h('button', { type: 'button', class: 'dj-btn dj-btn-small', text: 'Quick tour', onclick: () => { setc('g.help', 0, 'easy'); startTour(); } }),
        h('button', { type: 'button', class: 'dj-btn dj-btn-small dj-btn-primary', text: 'Exit help', 'aria-keyshortcuts': 'Escape', onclick: () => setc('g.help', 0, 'easy') })));
    document.body.append(helpBar);
    placeHelpBar();
  }
  /** The help / learn bars float at the bottom of the screen; a spacer at the end of the page lets the last
   *  controls scroll above them. */
  let barSpacer = null;
  function placeHelpBar() {
    const hgt = Math.max(helpBar ? helpBar.offsetHeight : 0, LEARN.bar ? LEARN.bar.offsetHeight : 0);
    if (!hgt) { if (barSpacer) { barSpacer.remove(); barSpacer = null; } return; }
    if (!barSpacer) { barSpacer = h('div', { class: 'ez-bar-spacer', 'aria-hidden': 'true' }); document.body.append(barSpacer); }
    barSpacer.style.height = hgt + 28 + 'px';
  }
  function hideHelpBar() { if (helpBar) { helpBar.remove(); helpBar = null; } placeHelpBar(); }

  /* ================================================================== *
   * 5. Keyboard shortcuts
   * ================================================================== */
  const DECK_KEYS = {
    A: { KeyQ: 'play', KeyW: 'cue', KeyE: 'sync', KeyR: 'autoloop', KeyA: 'bend_down', KeyS: 'bend_up' },
    B: { KeyP: 'play', KeyO: 'cue', KeyI: 'sync', KeyU: 'autoloop', KeyK: 'bend_down', KeyL: 'bend_up' },
  };
  const KEY_NAME = { play: ['Q', 'P'], cue: ['W', 'O'], sync: ['E', 'I'], autoloop: ['R', 'U'], bend_down: ['A', 'K'], bend_up: ['S', 'L'] };
  /** Shortcut text for a widget id (shown in help tips). */
  function shortcutFor(id) {
    let m = /^([LR])\.(play|cue|sync|autoloop)$/.exec(id);
    if (m) return KEY_NAME[m[2]][m[1] === 'L' ? 0 : 1] + '   (Shift = SHIFT function)';
    m = /^([LR])\.pad([1-8])$/.exec(id);
    if (m) return m[1] === 'L' ? m[2] : 'Shift + ' + m[2];
    m = /^([LR])\.jog$/.exec(id);
    if (m) return m[1] === 'L' ? 'A / S  (bend)' : 'K / L  (bend)';
    m = /^([LR])\.shift$/.exec(id);
    if (m) return 'Shift + a deck ' + (m[1] === 'L' ? 'A' : 'B') + ' key';
    if (id === 'mix.xfader') return 'Z / X';
    if (id === 'lib.browse') return '↑ / ↓';
    if (id === 'lib.press') return '→';
    if (id === 'lib.back') return '←';
    m = /^d([1-4])\.load$/.exec(id);
    if (m) { const n = +m[1]; return n === deckA() ? 'Enter' : n === deckB() ? 'Shift + Enter' : ''; }
    return '';
  }
  const KEY_TABLE = [
    ['Deck A — left side (deck 1 or 3)', [['Q', 'Play / pause'], ['W', 'Cue'], ['E', 'Sync'], ['R', 'Auto loop on / off'], ['A / S', 'Pitch bend − / + (hold)'], ['1 – 8', 'Performance pads']]],
    ['Deck B — right side (deck 2 or 4)', [['P', 'Play / pause'], ['O', 'Cue'], ['I', 'Sync'], ['U', 'Auto loop on / off'], ['K / L', 'Pitch bend − / + (hold)'], ['Shift + 1 – 8', 'Performance pads']]],
    ['SHIFT layer', [['Shift + deck key', 'The key\'s SHIFT function: Shift+Q / Shift+P stutter from the cue, Shift+W / Shift+O jump to the start, Shift+E / Shift+I make that deck the tempo master']]],
    ['Mixer & library', [['Z / X', 'Crossfader left / right (hold; with Shift: fine)'], ['↑ / ↓', 'Browse the library'], ['→ / ←', 'Open (BROWSE push) / back'], ['Enter', 'Load the selected track on deck A'], ['Shift + Enter', 'Load it on deck B']]],
    ['Automix & help', [['M', 'Automix on / off'], ['Space', 'MIX NOW (while Automix is on)'], ['H', 'Help mode on / off'], ['?', 'This guide'], ['Esc', 'Leave help mode, the tour or MIDI learn']]],
  ];
  const heldKeys = new Map();          // event.code → [control keys to release]
  function pressFor(code, keysToPress, vel) {
    for (const k of keysToPress) ctl.press(k, vel || 1, 'key');
    heldKeys.set(code, keysToPress);
  }
  function releaseCode(code) {
    const ks = heldKeys.get(code);
    if (!ks) return;
    heldKeys.delete(code);
    for (const k of ks.slice().reverse()) ctl.release(k, 'key');
  }
  function releaseAllKeys() { for (const c of [...heldKeys.keys()]) releaseCode(c); }
  function flashFor(side, suffix) { uiFlash(side + '.' + suffix); }
  function onKeyDown(e) {
    if (e.defaultPrevented && e.key !== 'Escape') return;
    if (e.key === 'Escape') {
      if (LEARN.active) { learnStop(); e.preventDefault(); return; }
      if (TOUR.open) { endTour(); e.preventDefault(); return; }
      if (helpOn()) { setc('g.help', 0, 'key'); e.preventDefault(); return; }
      if (OFFER.el) { closeOffer(); return; }
      return;
    }
    if (DJ.view === 'beat-lab' || typing(e.target) || modalOpen()) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '?') { e.preventDefault(); openHelp(); return; }
    // letters follow the printed letter (any keyboard layout); digits / arrows / space use the physical key
    const code = e.key && e.key.length === 1 && /[a-z]/i.test(e.key) ? 'Key' + e.key.toUpperCase() : e.code;
    const inBrowser = !!(e.target && e.target.closest && e.target.closest('#browser'));
    const onButton = !!(e.target && e.target.closest && e.target.closest('button, a, [role=button], [role=switch], summary'));
    // deck buttons (with the SHIFT layer: physical Shift = that side's SHIFT)
    for (const side of ['A', 'B']) {
      const suffix = DECK_KEYS[side][code];
      if (!suffix) continue;
      e.preventDefault();
      if (e.repeat || heldKeys.has(e.code)) return;
      const n = side === 'A' ? deckA() : deckB();
      const key = 'd' + n + '.' + suffix;
      const ks = [];
      if (e.shiftKey && !suffix.startsWith('bend')) ks.push(shiftKeyOf(n));
      ks.push(key);
      pressFor(e.code, ks);
      // SHIFT is only needed at the moment of the press; let go of it right away so it never sticks
      if (ks.length > 1) { ctl.release(ks[0], 'key'); heldKeys.set(e.code, [key]); }
      flashFor(side === 'A' ? 'L' : 'R', suffix);
      return;
    }
    const dm = /^(?:Digit|Numpad)([1-8])$/.exec(e.code);
    if (dm) {
      e.preventDefault();
      if (e.repeat || heldKeys.has(e.code)) return;
      const n = e.shiftKey ? deckB() : deckA();
      pressFor(e.code, ['d' + n + '.pad' + dm[1]]);
      return;
    }
    switch (code) {
      case 'KeyZ': case 'KeyX': {
        e.preventDefault();
        const step = (e.shiftKey ? 0.01 : 0.04) * (code === 'KeyZ' ? -1 : 1);
        setc('mix.xfader', clamp(get('mix.xfader') + step, 0, 1), 'key');
        return;
      }
      case 'ArrowUp': case 'ArrowDown':
        if (inBrowser) return;
        e.preventDefault();
        setc('lib.browse', code === 'ArrowUp' ? -1 : 1, 'key');
        return;
      case 'ArrowRight': case 'ArrowLeft':
        if (inBrowser) return;
        e.preventDefault();
        if (!e.repeat) tapc(code === 'ArrowRight' ? 'lib.press' : 'lib.back', 'key');
        return;
      case 'Enter': case 'NumpadEnter':
        if (inBrowser || onButton) return;
        e.preventDefault();
        if (!e.repeat) { const n = e.shiftKey ? deckB() : deckA(); tapc('d' + n + '.load', 'key'); uiFlash('d' + n + '.load'); }
        return;
      case 'Space':
        if (onButton) return;
        e.preventDefault();
        if (e.repeat) return;
        if (get('auto.on')) tapc('auto.mixnow', 'key');
        else coachSpace();
        return;
      case 'KeyM':
        e.preventDefault();
        if (!e.repeat) ctl.toggle('auto.on', 'key');
        return;
      case 'KeyH':
        e.preventDefault();
        if (!e.repeat) ctl.toggle('g.help', 'key');
        return;
      default:
    }
  }
  let spaceHinted = false;
  function coachSpace() {
    if (spaceHinted) return;
    spaceHinted = true;
    toast('Space is MIX NOW while Automix is on (M). Use the MIX NOW button for a one-off transition.');
  }
  function onKeyUp(e) { if (heldKeys.has(e.code)) releaseCode(e.code); }
  function initKeyboard() {
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releaseAllKeys);
    document.addEventListener('visibilitychange', () => { if (document.hidden) releaseAllKeys(); });
  }

  /* ================================================================== *
   * 6. Quick-start tour + first-visit offer
   * ================================================================== */
  const TOUR_STEPS = [
    {
      title: 'Load a track',
      widget: () => 'd' + deckA() + '.load',
      text: () => {
        const t = deckTrack(deckA());
        return 'Pick a song in the library and press LOAD ' + deckA() + ' — or drag the song straight onto a deck. ' +
          (t ? 'Deck ' + deckA() + ' already has "' + title(t) + '" loaded, so you can go on.' : 'Use "Add music" in the top bar to bring in your own files.');
      },
      keys: 'Enter loads the selected track on deck A',
    },
    {
      title: 'Press play',
      widget: () => 'L.play',
      text: () => 'PLAY/PAUSE starts the left deck; its green ring lights while it plays. Keep the crossfader on the A side so the crowd hears it.',
      keys: 'Q',
    },
    {
      title: 'Sync the second deck',
      widget: () => 'R.sync',
      text: () => 'Load a track on the right deck and press SYNC: its tempo and beats lock to the playing deck. Then press its PLAY on the first beat of a bar. With Easy mode on, the sync happens by itself.',
      keys: 'I to sync, P to play',
    },
    {
      title: 'Blend with the crossfader & EQ',
      widget: () => 'mix.xfader',
      flash: () => ['ch' + deckB() + '.low', 'ch' + deckA() + '.low'],
      text: () => 'Turn the new deck\'s LOW knob down, slide the crossfader to the middle, then swap the bass: LOW down on the old deck, LOW up on the new one. Finish the slide to B.',
      keys: 'Z / X move the crossfader',
    },
    {
      title: 'Pads & effects',
      widget: () => 'L.pad1',
      flash: () => ['L.mode2', 'L.fx_on1'],
      text: () => 'The 8 pads set and jump to hot cues; ROLL mode repeats beats for build-ups. The FX buttons at the top add echo, reverb and more. Want the booth to mix for you? Switch on Automix in the top bar.',
      keys: '1 – 8 for deck A pads',
    },
  ];
  const TOUR = { open: false, step: 0, el: null, flashT: 0, placeRaf: 0, placeUntil: 0, spacer: null };
  function startTour(step) {
    closeOffer();
    if (DJ.modal) DJ.modal.closeAll();
    if (get('g.help')) setc('g.help', 0, 'easy');
    if (LEARN.active) learnStop();
    if (DJ.view !== 'booth' && typeof DJ.setView === 'function') DJ.setView('booth');
    TOUR.open = true;
    if (!TOUR.el) {
      TOUR.el = h('div', { class: 'ez-tour', role: 'dialog', 'aria-modal': 'false', 'aria-label': 'Quick-start tour' });
      document.body.append(TOUR.el);
    }
    goStep(step || 0);
  }
  function goStep(i) {
    TOUR.step = clamp(i, 0, TOUR_STEPS.length - 1);
    const s = TOUR_STEPS[TOUR.step];
    const el = TOUR.el;
    el.textContent = '';
    const last = TOUR.step === TOUR_STEPS.length - 1;
    const dots = h('div', { class: 'ez-tour-dots', 'aria-hidden': 'true' }, ...TOUR_STEPS.map((_, k) => h('i', { class: k === TOUR.step ? 'on' : k < TOUR.step ? 'done' : '' })));
    el.append(
      h('div', { class: 'ez-tour-head' },
        h('span', { class: 'ez-tour-count', text: 'STEP ' + (TOUR.step + 1) + ' OF ' + TOUR_STEPS.length }), dots,
        h('button', { type: 'button', class: 'dj-icon-btn ez-tour-x', 'aria-label': 'Close the tour', text: '×', onclick: () => endTour(false) })),
      h('h3', { class: 'ez-tour-title', text: s.title }),
      h('p', { class: 'ez-tour-text', text: s.text() }),
      s.keys ? h('p', { class: 'ez-tour-keys' }, h('span', { text: 'Keyboard: ' }), h('span', { text: s.keys })) : null,
      h('div', { class: 'ez-tour-acts' },
        h('button', { type: 'button', class: 'dj-btn dj-btn-small', text: 'Back', disabled: TOUR.step === 0, onclick: () => goStep(TOUR.step - 1) }),
        h('button', { type: 'button', class: 'dj-btn dj-btn-small dj-btn-primary', text: last ? 'Done' : 'Next', onclick: () => (last ? endTour(true) : goStep(TOUR.step + 1)) })));
    const id = s.widget();
    uiHighlight(widget(id) ? id : null);
    clearInterval(TOUR.flashT);
    if (s.flash) {
      const fl = () => s.flash().forEach((w, k) => setTimeout(() => { if (TOUR.open) uiFlash(w); }, k * 260));
      setTimeout(fl, 500);
      TOUR.flashT = setInterval(fl, 2600);
    }
    // keep the card next to the ring while the controller scrolls / zooms to it
    TOUR.placeUntil = performance.now() + 350;
    placeTourLoop();
    const btn = el.querySelector('.dj-btn-primary');
    if (btn) setTimeout(() => { try { btn.focus({ preventScroll: true }); } catch (e) { btn.focus(); } }, 30);
  }
  /** Follow the ring while the controller zooms / scrolls to it; once the page has settled (no movement for ~6
   *  frames) run the final placement, which may scroll once more on phones; give up after 3 s. */
  function placeTourLoop() {
    cancelAnimationFrame(TOUR.placeRaf);
    let last = '', still = 0, fixes = 0;
    const cap = performance.now() + 3000;
    const go = () => {
      if (!TOUR.open) return;
      placeTour(false);
      const w = widget(TOUR_STEPS[TOUR.step].widget());
      const r = w && w.el.getBoundingClientRect();
      const sig = r ? Math.round(r.top) + ',' + Math.round(r.height) + ',' + Math.round(window.scrollY) : '-';
      still = sig === last ? still + 1 : 0;
      last = sig;
      const now = performance.now();
      if (now >= TOUR.placeUntil && still >= 6) {
        if (fixes < 2 && placeTour(true)) { fixes++; still = 0; } else return;
      }
      if (now < cap) TOUR.placeRaf = requestAnimationFrame(go);
      else placeTour(true);
    };
    TOUR.placeRaf = requestAnimationFrame(go);
  }
  /** final: the highlight has settled — on phones, scroll once so the ring is not under the docked card. */
  function placeTour(final) {
    const card = TOUR.el;
    if (!card || !TOUR.open) return;
    const w = widget(TOUR_STEPS[TOUR.step].widget());
    const vw = document.documentElement.clientWidth || innerWidth, vh = innerHeight;
    const dock = vw <= 640 || !w;
    card.classList.toggle('ez-tour-dock', dock);
    // docked card covers the bottom of the page: give the page room to scroll the last controls above it
    if (dock && !TOUR.spacer) { TOUR.spacer = h('div', { class: 'ez-tour-spacer', 'aria-hidden': 'true' }); document.body.append(TOUR.spacer); }
    if (TOUR.spacer) {
      const want = dock ? card.offsetHeight + 24 + 'px' : '0px';
      if (TOUR.spacer.style.height !== want) TOUR.spacer.style.height = want;
    }
    if (dock) {
      card.style.left = ''; card.style.top = '';
      if (w && final) {
        const r = w.el.getBoundingClientRect(), ch = card.offsetHeight;
        const topMin = (($('topbar') && $('topbar').getBoundingClientRect().bottom) || 0) + 10;
        const limit = vh - ch - 18;
        let dy = 0;
        if (r.bottom > limit + 1) dy = Math.min(r.bottom - limit, Math.max(0, r.top - topMin));
        else if (r.top < topMin - 1) dy = r.top - topMin;
        const maxY = document.documentElement.scrollHeight - vh;
        const to = clamp(window.scrollY + dy, 0, Math.max(0, maxY));
        if (Math.abs(to - window.scrollY) > 1) { window.scrollTo({ top: to, behavior: reduced() ? 'auto' : 'smooth' }); return true; }
      }
      return false;
    }
    const r = w.el.getBoundingClientRect();
    const cw = card.offsetWidth, ch = card.offsetHeight;
    const topMin = (($('topbar') && $('topbar').getBoundingClientRect().bottom) || 0) + 8;
    let top, left;
    if (r.top - ch - 22 >= topMin) top = r.top - ch - 22;                 // above the widget
    else if (r.bottom + 22 + ch <= vh - 8) top = r.bottom + 22;           // below
    else {                                                                 // beside
      top = clamp(r.top + r.height / 2 - ch / 2, topMin, vh - ch - 8);
      left = r.right + 22 + cw <= vw - 8 ? r.right + 22 : Math.max(8, r.left - 22 - cw);
    }
    if (left == null) left = clamp(r.left + r.width / 2 - cw / 2, 12, vw - cw - 12);
    card.style.left = Math.round(left) + 'px';
    card.style.top = Math.round(top) + 'px';
  }
  function endTour(done) {
    if (!TOUR.open) return;
    TOUR.open = false;
    clearInterval(TOUR.flashT);
    cancelAnimationFrame(TOUR.placeRaf);
    uiHighlight(null);
    if (TOUR.el) { TOUR.el.remove(); TOUR.el = null; }
    if (TOUR.spacer) { TOUR.spacer.remove(); TOUR.spacer = null; }
    U.store.set('easy.tourDone', true);
    if (done) toast('That is the booth! Open Help (H) any time for the guide and keyboard shortcuts.', 'ok');
  }
  const OFFER = { el: null, t: 0 };
  function offerTour() {
    if (OFFER.el || TOUR.open || U.store.get('easy.tourOffered', false) || U.store.get('easy.tourDone', false)) return;
    if (DJ.view !== 'booth') return;
    U.store.set('easy.tourOffered', true);
    OFFER.el = h('div', { class: 'ez-offer', role: 'region', 'aria-label': 'Quick-start tour' },
      h('div', { class: 'ez-offer-text' }, h('b', { text: 'New to the booth?' }), h('span', { text: 'Take the 1-minute tour: load, play, sync, blend, pads.' })),
      h('div', { class: 'ez-offer-acts' },
        h('button', { type: 'button', class: 'dj-btn dj-btn-small dj-btn-primary', text: 'Start the tour', onclick: () => startTour(0) }),
        h('button', { type: 'button', class: 'dj-btn dj-btn-small', text: 'No thanks', onclick: closeOffer })));
    document.body.append(OFFER.el);
    OFFER.t = setTimeout(closeOffer, 45000);
  }
  function closeOffer() { clearTimeout(OFFER.t); if (OFFER.el) { OFFER.el.remove(); OFFER.el = null; } }

  /* ================================================================== *
   * 7. Guide modal (how to DJ, shortcuts, Spotify)
   * ================================================================== */
  function openHelp() {
    if (DJ.modal) DJ.modal.closeAll();
    const steps = [
      ['Load two tracks.', 'Drag songs from the library onto deck 1 and deck 2, or select one and press LOAD. The demo tracks are already loaded.'],
      ['Start deck 1.', 'Press PLAY (Q). Keep the crossfader on the A side.'],
      ['Sync deck 2.', 'Press SYNC (I): its tempo and beats lock to deck 1. Easy mode does this for you on every load.'],
      ['Start on the one.', 'Press PLAY on deck 2 (P) on the first beat of a phrase — the counter under the waveforms shows the bars. Pre-listen with the headphone CUE button.'],
      ['Blend.', 'Turn deck 2\'s LOW down, slide the crossfader to the middle, swap the bass (deck 1 LOW down, deck 2 LOW up), then finish the slide to B.'],
      ['Play with it.', 'Hot cues, rolls and the slicer on the pads, FX and the COLOR filter — or switch on Automix and let the booth do the mixing.'],
    ];
    const body = h('div', { class: 'ez-guide' },
      h('section', { class: 'ez-sec' },
        h('h3', { text: 'How to DJ in 6 steps' }),
        h('ol', { class: 'ez-steps' }, ...steps.map(([b, t]) => h('li', null, h('b', { text: b + ' ' }), h('span', { text: t })))),
        h('div', { class: 'ez-btnrow' },
          h('button', { type: 'button', class: 'dj-btn dj-btn-primary', text: 'Start the quick tour', onclick: () => startTour(0) }),
          h('button', { type: 'button', class: 'dj-btn', text: 'Help mode: point at controls', onclick: () => { DJ.modal.closeAll(); setc('g.help', 1, 'easy'); } }))),
      h('section', { class: 'ez-sec' },
        h('h3', { text: 'Keyboard shortcuts' }),
        h('p', { class: 'dj-note', text: 'Deck A is the left side of the controller, deck B the right side (whichever deck layer is selected). Keys are ignored while you type in a box and in the Beat Lab, which has its own keys.' }),
        h('div', { class: 'ez-keys' }, ...KEY_TABLE.map(([g, rows]) => h('table', { class: 'ez-keytable' },
          h('caption', { text: g }),
          h('tbody', null, ...rows.map(([k, d]) => h('tr', null, h('th', { scope: 'row' }, kbd(k)), h('td', { text: d })))))))),
      h('section', { class: 'ez-sec' },
        h('h3', { text: 'Why can\'t I mix songs straight from Spotify?' }),
        h('p', { text: 'Spotify does not let any DJ app play or mix its songs: the audio is protected and its rules forbid it. That is why no web DJ booth can pull sound from Spotify.' }),
        h('p', { text: 'What you can do: bring your Spotify playlists in as track lists, then match them with music files you own.' }),
        h('ul', { class: 'ez-list' },
          h('li', { text: 'In the library open Spotify: search your playlists and liked songs, or connect your own Spotify app, and import a playlist as a crate.' }),
          h('li', { text: 'Or export a playlist as CSV (for example with Exportify) and drop the file on the page, or paste "Artist - Title" lines.' }),
          h('li', { text: 'Then drop your music files in: tracks that match are linked automatically. Missing ones get "Find audio" links to stores where you can buy them.' }))),
      h('section', { class: 'ez-sec' },
        h('h3', { text: 'MIDI controllers' }),
        h('p', { text: 'Plug in a MIDI DJ controller and open Settings → MIDI. Press Learn, click a control on the screen, then move the matching knob or button on your hardware. Mappings are saved in this browser.' })));
    DJ.modal.open({
      title: 'Guide', body, wide: true,
      actions: [
        { label: 'Settings', onClick: () => setTimeout(openSettings, 0) },
        { label: 'Close', primary: true },
      ],
    });
  }

  /* ================================================================== *
   * 8. MIDI (Web MIDI + MIDI learn)
   * ================================================================== */
  const MIDI = { access: null, state: 'off', error: '', map: [], index: new Map(), ui: new Set(), lastMsg: '' };
  const LEARN = { active: false, widget: null, bar: null, last: '' };
  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const midiSupported = () => typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function';
  function midiUnavailableText() {
    if (DJ.env && DJ.env.sandboxed) return 'MIDI controllers can\'t be used inside this embedded view. Open the local copy of the booth in Chrome or Edge on a computer to use one.';
    if (!window.isSecureContext) return 'MIDI needs a secure page (https or http://127.0.0.1).';
    return 'This browser has no Web MIDI. Use Chrome or Edge on a computer (Firefox needs its MIDI add-on; Safari and iPhone/iPad have no MIDI for web pages).';
  }
  function midiAddr(m) {
    const ch = (m.s & 15) + 1, t = m.s & 0xf0;
    if (t === 0x90) return 'Note ' + NOTE_NAMES[m.d % 12] + (Math.floor(m.d / 12) - 1) + ' · ch ' + ch;
    if (t === 0xb0) return 'CC ' + m.d + ' · ch ' + ch;
    if (t === 0xe0) return 'Pitch bend · ch ' + ch;
    return 'Status ' + m.s;
  }
  function midiDescribeFor(id) {
    const m = MIDI.map.filter((x) => x.w === id);
    return m.length ? m.map(midiAddr).join(', ') : '';
  }
  function loadMap() {
    const raw = U.store.get('midi.map', []);
    MIDI.map = Array.isArray(raw) ? raw.filter((m) => m && isFinite(m.s) && isFinite(m.d) && typeof m.w === 'string') : [];
    reindex();
  }
  function reindex() { MIDI.index = new Map(MIDI.map.map((m) => [m.s + ':' + m.d, m])); }
  function saveMap() { reindex(); U.store.set('midi.map', MIDI.map); midiUiRefresh(); }
  function midiUiRefresh() { for (const f of [...MIDI.ui]) { try { f(); } catch (e) { console.error(e); } } }
  async function midiConnect() {
    if (MIDI.access) return true;
    if (!midiSupported()) { MIDI.state = 'unavailable'; MIDI.error = midiUnavailableText(); midiUiRefresh(); return false; }
    MIDI.state = 'connecting'; MIDI.error = ''; midiUiRefresh();
    try {
      MIDI.access = await navigator.requestMIDIAccess({ sysex: false });
    } catch (e) {
      MIDI.state = 'denied';
      MIDI.error = e && (e.name === 'SecurityError' || e.name === 'NotAllowedError')
        ? (DJ.env && DJ.env.sandboxed ? midiUnavailableText() : 'MIDI access was refused. Allow MIDI devices for this site in the browser\'s site settings, then try again.')
        : 'MIDI could not start: ' + ((e && e.message) || 'unknown error') + '.';
      midiUiRefresh();
      return false;
    }
    MIDI.state = 'on';
    U.store.set('midi.enabled', true);
    MIDI.access.onstatechange = () => { bindInputs(); midiUiRefresh(); };
    bindInputs();
    midiUiRefresh();
    return true;
  }
  function bindInputs() {
    if (!MIDI.access) return;
    for (const inp of MIDI.access.inputs.values()) if (inp.onmidimessage !== onMidiEvent) inp.onmidimessage = onMidiEvent;
  }
  function midiInputs() {
    if (!MIDI.access) return [];
    return [...MIDI.access.inputs.values()].map((i) => ({ id: i.id, name: i.name || 'MIDI input', maker: i.manufacturer || '', state: i.state, conn: i.connection }));
  }
  function onMidiEvent(e) { handleMidi(e && e.data); }
  /** Parse one MIDI message ({data} / Uint8Array / number[]) and run it through learn or the mappings. */
  function handleMidi(msg) {
    const data = msg && msg.data ? msg.data : msg;
    if (!data || data.length < 2) return false;
    const st = data[0] | 0, d1 = data[1] | 0, d2 = data.length > 2 ? data[2] | 0 : 0;
    if (st >= 0xf0 || st < 0x80) return false;                    // clock, sysex, active sensing, running status
    const type = st & 0xf0, ch = st & 0x0f;
    let kind, on = false, val = d2, addr, d = d1;
    if (type === 0x90 || type === 0x80) { kind = 'note'; on = type === 0x90 && d2 > 0; addr = 0x90 | ch; }
    else if (type === 0xb0) { kind = 'cc'; addr = 0xb0 | ch; }
    else if (type === 0xe0) { kind = 'pb'; addr = 0xe0 | ch; d = 0; val = ((d2 << 7) | d1) / 16383; }
    else return false;
    if (LEARN.active) {
      if (!LEARN.widget) return false;
      if (kind === 'note' && !on) return false;                    // learn on the press, not the release
      learnMap(addr, d, kind);
      return true;
    }
    const m = MIDI.index.get(addr + ':' + d);
    if (!m) return false;
    applyMapping(m, kind, on, val);
    return true;
  }
  function relDelta(v) { return v === 64 || v === 0 ? 0 : v < 64 ? v : v - 128; }
  function applyMapping(m, kind, on, val) {
    const w = widget(m.w);
    try {
      if (m.m === 'btn') {
        const down = kind === 'note' ? on : val >= 64;
        if (w) { if (down) w.press(kind === 'note' ? Math.max(0.05, val / 127) : 1); else w.release(); }
        else if (m.c && has(m.c)) { if (down) ctl.press(m.c, 1, 'midi'); else ctl.release(m.c, 'midi'); }
      } else if (m.m === 'abs') {
        const v01 = kind === 'pb' ? val : val === 64 ? 0.5 : val / 127;
        if (w && typeof w.setNorm === 'function') w.setNorm(v01);
        else if (m.c && has(m.c)) ctl.setNorm(m.c, v01, 'midi');
      } else {                                                       // relative encoder
        const dlt = kind === 'pb' ? 0 : relDelta(val);
        if (!dlt) return;
        if (w && (w.kind === 'jog' || w.kind === 'encoder')) w.nudge(dlt);
        else if (w && typeof w.nudge === 'function') w.nudge(dlt / 128);
        else if (/^d([1-4])\.jog_touch$/.test(m.c || '')) eng('jog', +m.c[1], dlt / 128);
        else if (m.c === 'lib.browse') for (let k = Math.abs(dlt); k > 0; k--) ctl.set('lib.browse', Math.sign(dlt), 'midi');
        else if (m.c && has(m.c)) ctl.setNorm(m.c, clamp(ctl.norm(m.c) + dlt / 128, 0, 1), 'midi');
      }
    } catch (e) { warnOnce('midi mapping ' + m.w, e); }
  }
  function inferMode(w, kind) {
    if (kind === 'note') return 'btn';
    if (kind === 'pb') return 'abs';
    if (w && (w.kind === 'jog' || w.kind === 'encoder')) return 'rel';
    if (w && (w.kind === 'button' || w.kind === 'pad')) return 'btn';
    return 'abs';
  }
  async function learnStart() {
    if (DJ.modal) DJ.modal.closeAll();
    if (get('g.help')) setc('g.help', 0, 'easy');
    if (TOUR.open) endTour();
    if (!(await midiConnect())) { toast(MIDI.error || 'MIDI is not available.', 'warn', 7000); return; }
    if (DJ.view !== 'booth' && typeof DJ.setView === 'function') DJ.setView('booth');
    LEARN.active = true; LEARN.widget = null; LEARN.last = '';
    document.body.classList.add('ez-learning');
    if (!LEARN.bar) {
      LEARN.bar = h('div', { class: 'ez-learnbar', role: 'region', 'aria-label': 'MIDI learn' });
      document.body.append(LEARN.bar);
    }
    renderLearnBar();
  }
  function learnSelect(id) {
    if (!LEARN.active || !id) return;
    LEARN.widget = id;
    uiHighlight(id);
    renderLearnBar();
  }
  function learnMap(addr, d, kind) {
    const id = LEARN.widget, w = widget(id);
    let control = '';
    try { control = w && typeof w.control === 'function' ? w.control() : ''; } catch (e) { control = ''; }
    const m = { s: addr, d, w: id, c: control, m: inferMode(w, kind), l: (w && w.label) || id };
    MIDI.map = MIDI.map.filter((x) => !(x.s === addr && x.d === d));
    MIDI.map.push(m);
    saveMap();
    LEARN.last = midiAddr(m) + ' → ' + m.l;
    if (!LEARN.bar) toast('Mapped ' + LEARN.last, 'ok');   // while learning, the learn bar shows it (no toast pile-up)
    uiFlash(id);
    DJ.bus.emit('midi:learned', { widget: id, mapping: Object.assign({}, m) });
    LEARN.widget = null;
    uiHighlight(null);
    renderLearnBar();
  }
  function learnStop() {
    if (!LEARN.active) return;
    LEARN.active = false; LEARN.widget = null;
    document.body.classList.remove('ez-learning');
    uiHighlight(null);
    if (LEARN.bar) { LEARN.bar.remove(); LEARN.bar = null; }
    placeHelpBar();
    toast(MIDI.map.length ? MIDI.map.length + ' MIDI mapping' + (MIDI.map.length === 1 ? '' : 's') + ' saved.' : 'MIDI learn finished.');
  }
  function renderLearnBar() {
    const b = LEARN.bar;
    if (!b) return;
    b.textContent = '';
    const w = LEARN.widget && widget(LEARN.widget);
    const step = LEARN.widget
      ? h('span', { class: 'ez-learn-step' }, h('b', { text: '2' }), h('span', { text: 'Now move or press the control on your MIDI device for ' + ((w && w.label) || LEARN.widget) + '.' }))
      : h('span', { class: 'ez-learn-step' }, h('b', { text: '1' }), h('span', { text: 'Click the on-screen control you want to map.' }));
    b.append(h('span', { class: 'ez-helpbar-tag', text: 'MIDI LEARN' }), step);
    if (LEARN.last) b.append(h('span', { class: 'ez-learn-last', text: 'Last: ' + LEARN.last }));
    const acts = h('span', { class: 'ez-helpbar-acts' });
    if (LEARN.widget) acts.append(h('button', { type: 'button', class: 'dj-btn dj-btn-small', text: 'Pick another', onclick: () => { LEARN.widget = null; uiHighlight(null); renderLearnBar(); } }));
    acts.append(h('button', { type: 'button', class: 'dj-btn dj-btn-small dj-btn-primary', text: 'Done', onclick: learnStop }));
    b.append(acts);
    placeHelpBar();
  }
  async function initMidi() {
    loadMap();
    if (!midiSupported()) { MIDI.state = 'unavailable'; MIDI.error = midiUnavailableText(); return; }
    // reconnect silently only when the browser will not prompt (granted before) or the user enabled MIDI earlier
    let granted = false;
    try {
      if (navigator.permissions && navigator.permissions.query) granted = (await navigator.permissions.query({ name: 'midi' })).state === 'granted';
    } catch (e) { granted = false; }
    if (granted || (U.store.get('midi.enabled', false) && MIDI.map.length)) midiConnect().catch(() => { /* reported in settings */ });
  }

  /* ================================================================== *
   * 9. Settings modal
   * ================================================================== */
  function section(titleText, intro, ...kids) {
    return h('section', { class: 'ez-sec' }, h('h3', { text: titleText }), intro ? h('p', { class: 'dj-note', text: intro }) : null, ...kids);
  }
  function switchRow(key, label, desc, cleanups, after) {
    const btn = h('button', { type: 'button', class: 'ez-switch', role: 'switch', 'aria-label': label });
    const sync = () => btn.setAttribute('aria-checked', get(key) ? 'true' : 'false');
    btn.addEventListener('click', () => { ctl.toggle(key, 'settings'); if (after) after(get(key)); });
    sync();
    cleanups.push(ctl.on(key, sync));
    return h('div', { class: 'ez-row' }, h('div', { class: 'ez-row-text' }, h('b', { text: label }), desc ? h('span', { class: 'dj-note', text: desc }) : null), btn);
  }
  let lastRec = null;     // { blob, mime, seconds }
  function openSettings() {
    if (DJ.modal) DJ.modal.closeAll();
    const cleanups = [];
    const E = DJ.engine;

    /* audio outputs */
    const canSink = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
    const outNote = h('p', { class: 'dj-note ez-outnote' });
    const outGrid = h('div', { class: 'ez-outs' });
    const kinds = [['master', 'Master output', 'System default'], ['cue', 'Headphones (cue)', 'Off — use SPLIT CUE or the master'], ['booth', 'Booth monitor', 'Off']];
    const selects = {};
    for (const [kind, label, none] of kinds) {
      const s = h('select', { class: 'dj-select', 'aria-label': label, disabled: !E || !canSink || (DJ.env && DJ.env.sandboxed) });
      s.append(h('option', { value: '', text: none }));
      s.addEventListener('change', async () => {
        const prev = (E && E.outputs && E.outputs[kind]) || '';
        const okk = E ? await eng('setOutput', kind, s.value) : false;
        if (!okk) s.value = prev;
        else toast((kind === 'cue' ? 'Headphones' : label) + ': ' + (s.selectedOptions[0] ? s.selectedOptions[0].textContent : 'default'), 'ok');
      });
      selects[kind] = s;
      outGrid.append(h('label', { class: 'ez-field' }, h('span', { class: 'dj-label', text: label }), s));
    }
    const namesBtn = h('button', { type: 'button', class: 'dj-btn dj-btn-small', text: 'Show device names' });
    async function fillOutputs() {
      const list = (E && (await eng('listOutputs'))) || [];
      for (const [kind, , none] of kinds) {
        const s = selects[kind], cur = (E && E.outputs && E.outputs[kind]) || '';
        s.textContent = '';
        s.append(h('option', { value: '', text: none }));
        for (const o of list) if (o.deviceId && o.deviceId !== 'default' && o.deviceId !== 'communications') s.append(h('option', { value: o.deviceId, text: o.label }));
        s.value = [...s.options].some((o) => o.value === cur) ? cur : '';
      }
      const unnamed = list.some((o) => /^Audio output \d+$/.test(o.label));
      namesBtn.hidden = !unnamed || !canSink || !(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
      if (!E) outNote.textContent = 'The audio engine is not available.';
      else if (DJ.env && DJ.env.sandboxed) outNote.textContent = 'Choosing outputs is not available in this embedded view: everything plays on your system\'s default output. Use SPLIT CUE to pre-listen with one pair of headphones, or open the local copy in Chrome or Edge to pick sound cards.';
      else if (!canSink) outNote.textContent = 'This browser cannot send audio to a chosen device (Chrome and Edge can). Everything plays on the default output; SPLIT CUE gives you a headphone cue in one ear.';
      else if (list.length <= 1) outNote.textContent = 'Only one output was found. Connect a second sound card or USB DJ interface for separate headphones, or use SPLIT CUE.';
      else outNote.textContent = 'Pick a separate output for your headphones to pre-listen with CUE while the crowd hears the master. Booth sends the master to a monitor at BOOTH LEVEL.';
    }
    namesBtn.addEventListener('click', async () => {
      try {
        const st = await navigator.mediaDevices.getUserMedia({ audio: true });
        st.getTracks().forEach((t) => t.stop());
      } catch (e) { toast('The browser only shows device names after microphone access is allowed.', 'warn'); }
      fillOutputs();
    });
    fillOutputs();
    const secOut = section('Audio outputs', null, outNote, outGrid, h('div', { class: 'ez-btnrow' }, namesBtn));

    /* headphones */
    const secHp = section('Headphones', null,
      switchRow('mix.split_cue', 'Split cue', ctl.meta('mix.split_cue').help + ' Master plays mono in the left ear, your cue mono in the right ear — plug in a splitter cable.', cleanups));

    /* mixing helpers */
    const coachOn = !U.store.get('easy.coachOff', false);
    const coachBtn = h('button', { type: 'button', class: 'ez-switch', role: 'switch', 'aria-label': 'Coach tips', 'aria-checked': String(coachOn) });
    coachBtn.addEventListener('click', () => {
      const on = coachBtn.getAttribute('aria-checked') !== 'true';
      coachBtn.setAttribute('aria-checked', String(on));
      U.store.set('easy.coachOff', !on);
      if (on) U.store.set('easy.coach', 0);
    });
    const secMix = section('Mixing helpers', null,
      switchRow('g.easy', 'Easy mode', 'Every load turns on key lock and auto gain; while another deck plays, the new deck syncs and waits on its first downbeat. Also shows next-track suggestions.', cleanups),
      h('div', { class: 'ez-row' }, h('div', { class: 'ez-row-text' }, h('b', { text: 'Coach tips' }), h('span', { class: 'dj-note', text: 'Short hints after a sync, for your first few mixes.' })), coachBtn),
      switchRow('g.quantize', 'Quantize', ctl.meta('g.quantize').help, cleanups),
      switchRow('g.autogain', 'Auto gain', ctl.meta('g.autogain').help + ' Uses the loudness measured when the track was analysed.', cleanups),
      switchRow('g.view4', '4-deck screen', ctl.meta('g.view4').help + ' The controller switches layers with its DECK 1/3 and DECK 2/4 buttons.', cleanups));

    /* audio engine latency */
    const lat = h('div', { class: 'ez-lat' });
    const latTick = () => {
      lat.textContent = '';
      if (!E || !E.ctx) { lat.append(h('span', { class: 'dj-note', text: 'The audio engine has not started.' })); return; }
      const c = E.ctx;
      const total = eng('latency') || 0;
      lat.append(
        h('div', { class: 'ez-lat-big' }, h('b', { text: Math.round(total * 1000) + ' ms' }), h('span', { text: 'output latency' })),
        h('dl', { class: 'ez-dl' },
          h('dt', { text: 'Buffer (base)' }), h('dd', { text: Math.round((c.baseLatency || 0) * 1000) + ' ms' }),
          h('dt', { text: 'Device output' }), h('dd', { text: c.outputLatency != null ? Math.round(c.outputLatency * 1000) + ' ms' : 'not reported' }),
          h('dt', { text: 'Sample rate' }), h('dd', { text: (c.sampleRate / 1000).toFixed(1) + ' kHz' }),
          h('dt', { text: 'Deck engine' }), h('dd', { text: E.mode === 'script' ? 'ScriptProcessor (fallback)' : E.mode ? 'AudioWorklet' : 'starting…' }),
          h('dt', { text: 'State' }), h('dd', { text: c.state === 'running' ? 'running' : 'waiting for your first click' })));
    };
    latTick();
    const latT = setInterval(latTick, 1000);
    cleanups.push(() => clearInterval(latT));
    const secLat = section('Latency', 'How long sound takes from a button press to your speakers. Under 30 ms feels instant; Bluetooth speakers and headphones add 150 ms or more, so use wired ones for cueing.', lat);

    /* MIDI */
    const midiBox = h('div', { class: 'ez-midi' });
    const renderMidi = () => {
      midiBox.textContent = '';
      const st = MIDI.state;
      const line = h('p', { class: 'ez-midi-state' });
      if (st === 'on') {
        const ins = midiInputs();
        line.append(h('span', { class: 'ez-led ez-led-on' }), h('span', { text: ins.length ? ins.length + ' MIDI input' + (ins.length === 1 ? '' : 's') + ' connected' : 'MIDI is on — no device is plugged in.' }));
        midiBox.append(line);
        if (ins.length) midiBox.append(h('ul', { class: 'ez-devs' }, ...ins.map((d) => h('li', null, h('span', { class: 'ez-led' + (d.state === 'connected' ? ' ez-led-on' : '') }), h('b', { text: d.name }), d.maker ? h('span', { class: 'dj-note', text: d.maker }) : null))));
      } else if (st === 'connecting') {
        line.append(h('span', { text: 'Asking the browser for MIDI access…' }));
        midiBox.append(line);
      } else if (st === 'unavailable' || st === 'denied') {
        line.append(h('span', { class: 'ez-led ez-led-warn' }), h('span', { text: MIDI.error }));
        midiBox.append(line);
      } else {
        line.append(h('span', { text: 'Use a MIDI DJ controller or keyboard to play the booth. The browser will ask for permission.' }));
        midiBox.append(line);
      }
      const acts = h('div', { class: 'ez-btnrow' });
      if (st !== 'on' && st !== 'unavailable') acts.append(h('button', { type: 'button', class: 'dj-btn', text: st === 'denied' ? 'Try again' : 'Connect MIDI', onclick: () => midiConnect() }));
      if (st !== 'unavailable') acts.append(h('button', { type: 'button', class: 'dj-btn dj-btn-primary', text: 'Learn a control', onclick: () => learnStart() }));
      midiBox.append(acts);
      if (MIDI.map.length) {
        const rows = MIDI.map.map((m, i) => {
          const mode = h('select', { class: 'dj-select ez-mode', 'aria-label': 'How this control is read' },
            h('option', { value: 'btn', text: 'Button' }), h('option', { value: 'abs', text: 'Absolute' }), h('option', { value: 'rel', text: 'Relative' }));
          mode.value = m.m;
          mode.addEventListener('change', () => { MIDI.map[i].m = mode.value; saveMap(); });
          return h('tr', null,
            h('td', { text: midiAddr(m) }), h('td', { text: m.l || m.w }), h('td', null, mode),
            h('td', null, h('button', { type: 'button', class: 'dj-btn dj-btn-small', 'aria-label': 'Remove mapping ' + midiAddr(m), text: 'Remove', onclick: () => { MIDI.map.splice(i, 1); saveMap(); } })));
        });
        midiBox.append(h('div', { class: 'ez-tablewrap' }, h('table', { class: 'ez-maptable' },
          h('thead', null, h('tr', null, h('th', { text: 'Hardware' }), h('th', { text: 'Control' }), h('th', { text: 'Type' }), h('th', null))),
          h('tbody', null, ...rows))));
        midiBox.append(confirmButton('Clear all mappings', 'Remove all ' + MIDI.map.length + ' MIDI mappings?', 'Yes, clear them', () => { MIDI.map = []; saveMap(); toast('MIDI mappings cleared.'); }));
      } else midiBox.append(h('p', { class: 'dj-note', text: 'No mappings yet. Learn: press "Learn a control", click a knob or button on the screen, then move the matching control on your hardware. Jog wheels and the BROWSE knob are read as relative encoders.' }));
    };
    renderMidi();
    MIDI.ui.add(renderMidi);
    cleanups.push(() => MIDI.ui.delete(renderMidi));
    const secMidi = section('MIDI controller', null, midiBox);

    /* recording */
    const secRec = lastRec ? section('Recording', null, h('div', { class: 'ez-row' },
      h('div', { class: 'ez-row-text' }, h('b', { text: 'Last mix' }), h('span', { class: 'dj-note', text: fmtClock(lastRec.seconds) + ' · ' + fmtSize(lastRec.blob.size) })),
      h('button', { type: 'button', class: 'dj-btn', text: 'Save recording', onclick: () => saveRecording(lastRec) }))) : null;

    /* resets */
    const secReset = section('Reset', null,
      h('div', { class: 'ez-row' },
        h('div', { class: 'ez-row-text' }, h('b', { text: 'Reset controls' }), h('span', { class: 'dj-note', text: 'Every knob, fader and switch back to its default position (your library, cues and MIDI mappings stay).' })),
        h('button', { type: 'button', class: 'dj-btn', text: 'Reset controls', onclick: resetControls })),
      h('div', { class: 'ez-row' },
        h('div', { class: 'ez-row-text' }, h('b', { text: 'Clear library' }), h('span', { class: 'dj-note', text: 'Remove every track, crate and imported playlist from this browser. Your own files on disk are not touched.' })),
        confirmButton('Clear library', () => 'Delete all ' + libTracks().length + ' tracks from the library? This cannot be undone.', 'Yes, clear the library', clearLibrary, !lib())));

    const body = h('div', { class: 'ez-settings' }, secOut, secHp, secMix, secLat, secMidi, secRec, secReset);
    DJ.modal.open({ title: 'Settings', body, wide: true, onClose: () => cleanups.forEach((f) => { try { f(); } catch (e) { /* */ } }) });
  }
  /** A button that asks for confirmation in place (never window.confirm). */
  function confirmButton(label, question, yesLabel, onYes, disabled) {
    const wrap = h('div', { class: 'ez-confirm' });
    const show = () => {
      wrap.textContent = '';
      wrap.append(h('button', { type: 'button', class: 'dj-btn ez-danger', text: label, disabled: !!disabled, onclick: ask }));
    };
    const ask = () => {
      wrap.textContent = '';
      const yes = h('button', { type: 'button', class: 'dj-btn ez-danger-solid', text: yesLabel, onclick: async () => { yes.disabled = true; try { await onYes(); } finally { show(); } } });
      wrap.append(h('span', { class: 'ez-confirm-q', role: 'alert', text: typeof question === 'function' ? question() : question }), yes,
        h('button', { type: 'button', class: 'dj-btn', text: 'Cancel', onclick: show }));
      setTimeout(() => yes.focus(), 20);
    };
    show();
    return wrap;
  }
  function resetControls() {
    cancel('controls were reset');
    for (const k of ctl.keys()) { const m = ctl.meta(k); if (m && m.persist) ctl.reset(k, 'reset'); }
    U.store.set('controls', ctl.snapshot());
    toast('All controls are back to their default positions.', 'ok');
  }
  async function clearLibrary() {
    const L = lib();
    if (!L) { toast('The library is not available.', 'warn'); return; }
    setc('auto.on', 0, 'easy');
    cancel('the library was cleared');
    for (const n of DJ.DECKS) if (get('d' + n + '.loaded')) eng('unload', n);
    try {
      if (typeof L.clearAll === 'function') await L.clearAll();
      else if (typeof L.clear === 'function') await L.clear();
      else for (const t of [...libTracks()]) await Promise.resolve(L.remove(t.id));
      toast('The library is empty. Add music, or reload the page to get the demo tracks back.', 'ok', 6000);
    } catch (e) {
      toast('Could not clear the library: ' + ((e && e.message) || 'error'), 'error');
    }
    barDirty = true;
  }

  /* ================================================================== *
   * 10. Recording save dialog
   * ================================================================== */
  function recFileName(mime) {
    const d = new Date(), p = (x) => String(x).padStart(2, '0');
    const ext = /webm/.test(mime) ? 'webm' : /ogg/.test(mime) ? 'ogg' : /mp4|aac|m4a/.test(mime) ? 'm4a' : 'webm';
    return 'dj-mix-' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + '.' + ext;
  }
  async function saveRecording(r, close) {
    if (!r || !r.blob) return;
    const name = r.name || (r.name = recFileName(r.mime || r.blob.type || ''));
    const res = await DJ.saveFile(r.blob, name);
    if (res === 'rejected_extension') toast('This view cannot save .' + name.split('.').pop() + ' files. Open the local copy to save the recording.', 'warn', 7000);
    if ((res === 'saved' || res === 'downloaded') && close) close();
    return res;
  }
  function onRecDone(e) {
    if (!e || !e.blob) return;
    const r = (lastRec = { blob: e.blob, mime: e.mime || e.blob.type || '', seconds: e.seconds || 0 });
    r.name = recFileName(r.mime);
    if (!e.blob.size) { toast('The recording is empty — nothing reached the master output.', 'warn'); return; }
    let url = '';
    try { url = URL.createObjectURL(e.blob); } catch (err) { url = ''; }
    const fmt = /webm/.test(r.mime) ? 'WebM / Opus' : /ogg/.test(r.mime) ? 'Ogg / Opus' : /mp4/.test(r.mime) ? 'MP4 / AAC' : (r.mime || 'audio');
    const body = h('div', { class: 'ez-recdone' },
      h('div', { class: 'ez-rec-stats' },
        h('div', null, h('b', { text: fmtClock(r.seconds) }), h('span', { text: 'length' })),
        h('div', null, h('b', { text: fmtSize(e.blob.size) }), h('span', { text: 'size' })),
        h('div', null, h('b', { text: fmt }), h('span', { text: 'format' }))),
      url ? h('audio', { class: 'ez-rec-audio', controls: true, preload: 'metadata', src: url }) : null,
      h('p', { class: 'dj-note', text: 'File name: ' + r.name + '. The recording stays available in Settings until you record again or reload the page.' }));
    let modal = null;
    modal = DJ.modal.open({
      title: 'Your mix is recorded', body,
      onClose: () => { if (url) setTimeout(() => URL.revokeObjectURL(url), 1000); },
      actions: [
        { label: 'Not now' },
        { label: 'Save recording', primary: true, keepOpen: true, onClick: (close) => { saveRecording(r, close); } },
      ],
    });
    return modal;
  }

  /* ================================================================== *
   * 11. Loops: one rAF while a transition runs, plus a 250 ms housekeeping tick
   * ================================================================== */
  let rafId = 0, lastRaf = 0, lastSlow = 0;
  const needsRaf = () => AM.phase === 'waiting' || AM.phase === 'mixing';
  function frame() {
    rafId = 0;
    lastRaf = performance.now();
    amStep();
    renderStatus();
    if (needsRaf() && !document.hidden) rafId = requestAnimationFrame(frame);
  }
  function kickRaf() { if (!rafId && needsRaf() && !document.hidden) rafId = requestAnimationFrame(frame); }
  function slowTick() {
    const now = performance.now();
    const dt = lastSlow ? Math.min(2, (now - lastSlow) / 1000) : 0.25;
    lastSlow = now;
    for (const n of DJ.DECKS) {
      if (get('d' + n + '.playing') && (get('d' + n + '.master') || playingDecks().length === 1)) {
        aired[n] += dt;
        if (aired[n] >= AIRED_SEC) { const t = deckTrack(n); if (t && !playedIds.has(t.id)) { playedIds.add(t.id); barDirty = true; } }
      }
    }
    // hidden tab (no rAF) or a stalled frame loop: keep the transition moving from here
    if (needsRaf() && (document.hidden || now - lastRaf > 300)) amStep();
    kickRaf();
    autoCheck();
    renderBar(false);
    recTick();
  }

  /* ================================================================== *
   * 12. init + public API
   * ================================================================== */
  let inited = false;
  function init() {
    if (inited) return;
    inited = true;
    initTopbar();
    buildBar();
    initHelpMode();
    initKeyboard();
    ctl.onAny(onAnyCtl);
    ctl.on('auto.mixnow', (v) => { if (v > 0) trigger('now'); });
    ctl.on('auto.on', (v) => {
      barDirty = true;
      if (v) {
        AM.handled = '';
        if (!playingDecks().length) kickoff('auto');
        else { status('Automix is on.', 'ok', 1500); autoCheck(); }
        setTimeout(preloadNext, 400);
      } else if ((AM.phase === 'waiting' || AM.phase === 'loading') && AM.reason === 'auto') {
        cancel('Automix was switched off');
      } else if (AM.phase === 'mixing') status('Automix is off — finishing this transition.', '', 4000);
    });
    // deck played as master → it counts as aired; deck events refresh the bar
    for (const n of DJ.DECKS) ctl.on('d' + n + '.master', () => { barDirty = true; });
    DJ.bus.on('deck:loaded', onDeckLoaded);
    DJ.bus.on('deck:unloaded', (e) => { if (e && e.deck) { aired[e.deck] = 0; barDirty = true; } });
    DJ.bus.on('deck:ended', () => {
      barDirty = true;
      setTimeout(() => { if (get('auto.on') && AM.phase === 'idle' && !playingDecks().length) kickoff('auto'); }, 300);
    });
    for (const ev of ['library:queue', 'library:changed', 'library:selected']) DJ.bus.on(ev, () => { barDirty = true; });
    DJ.bus.on('rec:done', onRecDone);
    DJ.bus.on('view', (e) => { hideTip(); if (e && e.name !== 'booth') { if (TOUR.open) endTour(); closeOffer(); } });
    DJ.bus.on('app:demo-ready', () => setTimeout(offerTour, 1200));
    setTimeout(() => { if (!OFFER.el && !TOUR.open) offerTour(); }, 9000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) kickRaf(); });
    let tourRaf = 0;
    const onMove = () => { if (TOUR.open && !tourRaf) tourRaf = requestAnimationFrame(() => { tourRaf = 0; placeTour(false); }); };
    window.addEventListener('scroll', onMove, { passive: true });
    window.addEventListener('resize', () => { onMove(); if (TOUR.open) { TOUR.placeUntil = performance.now() + 400; placeTourLoop(); } });
    setInterval(slowTick, 250);
    initMidi();
  }

  DJ.easy = {
    init,
    openSettings: () => openSettings(),
    openHelp: () => openHelp(),
    startTour: (step) => startTour(step),
    endTour: () => endTour(),
    get tourStep() { return TOUR.open ? TOUR.step : -1; },
    mixNow: () => trigger('now'),
    shortcuts: KEY_TABLE,
    shortcutFor,
    /** Extra: automix introspection for the UI/tests. */
    automix: {
      state: () => ({ phase: AM.phase, reason: AM.reason, out: AM.out, in: AM.in, start: AM.S, beats: AM.N, style: AM.style, progress: AM.progress, crossfader: AM.xf, status: AM.status, inBeat: AM.k0, ratio: AM.f }),
      upNext: (n) => upNext(n || 3).map((c) => ({ id: c.track.id, title: title(c.track), src: c.src })),
      cancel: (why) => cancel(why || 'cancelled'),
    },
    /** Extra: MIDI (handle() takes a MIDIMessageEvent, {data}, Uint8Array or number[]). */
    midi: {
      connect: () => midiConnect(),
      handle: (msg) => handleMidi(msg),
      learn: (on) => (on === false ? learnStop() : learnStart()),
      select: (id) => learnSelect(id),
      get learning() { return LEARN.active; },
      get mappings() { return MIDI.map.map((m) => Object.assign({}, m)); },
      clear: () => { MIDI.map = []; saveMap(); },
      get state() { return MIDI.state; },
    },
    help: { show: (el) => showTip(el, true), hide: () => hideTip() },
  };
})();
