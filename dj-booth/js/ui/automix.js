// AutoMix: an automatic DJ for decks 1 and 2.
// Picks the next track (history-aware; prefers a compatible key and a close BPM), loads it on the idle
// deck, syncs it, starts it on its first downbeat exactly when the playing track reaches its outro (the
// last settings.automixBars bars, snapped to the beat grid), then crossfades with a low cut on the
// incoming track and a bass swap half way. Repeats until stopped. Never loads onto a playing deck.
//
//   const am = createAutoMix({ engine, library, loadTrack, pool })
//   am.start() / am.stop() / am.toggle(); am.on; am.phase ('off'|'waiting'|'loading'|'blending')
//   bus: 'automix:state' {on, phase, out, in, next: {title}|null, transitions}
//   mountAutoMixButton(el, am, {big}) -> button element (registry id app.automix)

import { bus, toast } from '../core/bus.js';
import { settings } from '../core/store.js';
import { registry, button } from '../core/controls.js';
import { clamp, h } from '../core/util.js';

const TICK_MS = 50;

export function createAutoMix({ engine, library, loadTrack, pool }) {
  const decks = engine.decks, mixer = engine.mixer;
  let on = false, phase = 'off', timer = 0, outI = 0, plan = null, transitions = 0, busy = false;
  const used = new Set();     // tracks played during this AutoMix run

  const emit = () => bus.emit('automix:state', {
    on, phase, out: outI, in: 1 - outI, transitions,
    next: plan?.track ? { title: plan.track.title, artist: plan.track.artist } : null,
  });

  // Drive controls through the registry so the UI moves too; fall back to the engine.
  function setEqLow(ch, v) {
    const c = registry.get(`mixer.ch${ch + 1}.eq.low`);
    if (c?.set) c.set(v); else mixer.channels[ch]?.setEq('low', v);
  }
  function setXf(x) {
    const c = registry.get('mixer.xfader');
    if (c?.set) c.set(x); else mixer.setCrossfader(x);
  }
  function setFaderUp(ch) {
    const c = registry.get(`mixer.ch${ch + 1}.fader`) || registry.get(`mixer.ch${ch + 1}.vol`);
    const v = c?.get?.();
    if (c?.set && typeof v === 'number' && v < 0.75) c.set(0.85);
    else if (!c && mixer.channels[ch]?._fader < 0.75) mixer.channels[ch].setFader(0.85);
  }
  const sideX = i => (i === 0 ? 0 : 1); // deck 1 is on A (left), deck 2 on B (right)

  // ------------------------------------------------------------ track choice
  function candidates() {
    let list = [];
    try { list = (typeof pool === 'function' ? pool() : null) || library.tracks(); } catch (e) { list = library.tracks(); }
    if (!list?.length) list = library.tracks();
    return list.filter(t => t && t.id);
  }
  function pickNext(fromDeck) {
    const s = fromDeck.state;
    const onDecks = new Set(decks.map(d => d.state.trackId).filter(Boolean));
    const recent = new Set((library.history?.() || []).slice(-30).map(x => x.trackId));
    const all = candidates().filter(t => !onDecks.has(t.id));
    if (!all.length) return null;
    const bpm = s.baseBpm || s.bpm || 0;
    const camelot = s.key?.camelot;
    let compat = [];
    try { compat = camelot ? library.compatibleKeys(camelot) : []; } catch (e) { compat = []; }
    const score = t => {
      let sc = 0;
      if (used.has(t.id)) sc -= 100;
      else if (recent.has(t.id)) sc -= 30;
      if (t.key?.camelot && compat.includes(t.key.camelot)) sc += t.key.camelot === camelot ? 12 : 10;
      if (bpm && t.bpm) {
        const r = Math.min(...[t.bpm, t.bpm * 2, t.bpm / 2].map(b => Math.abs(b / bpm - 1)));
        sc += r < 0.02 ? 14 : r < 0.05 ? 9 : r < 0.08 ? 4 : r < 0.16 ? 0 : -10;
      }
      if (t.duration && t.duration < 45) sc -= 20;       // too short to mix into
      return sc + Math.random() * 3;
    };
    return all.map(t => [score(t), t]).sort((a, b) => b[0] - a[0])[0][1];
  }

  // ------------------------------------------------------------ timing on the outgoing track
  const barLen = d => (d.state.baseBpm > 0 ? 240 / d.state.baseBpm : 2);
  function blendWindow(d) {
    const s = d.state, bar = barLen(d), bars = settings.get('automixBars') || 16;
    let len = bars * bar;
    len = Math.min(len, Math.max(bar, s.duration * 0.4));     // short tracks: shorter blend
    let start = s.duration - len - bar * 0.25;                 // finish just before the end
    if (s.baseBpm > 0) start = s.beatOffset + Math.floor((start - s.beatOffset) / bar) * bar; // on a bar line
    return { start: Math.max(0, start), len };
  }

  // ------------------------------------------------------------ main loop
  async function prepareNext() {
    const out = decks[outI], inI = 1 - outI, inc = decks[inI];
    if (inc.state.playing) return false;                       // never load onto a playing deck
    const t = pickNext(out);
    if (!t) { toast('AutoMix: add more tracks to your library to keep the mix going.', 'warn'); return false; }
    phase = 'loading'; plan = { track: t, inI }; emit();
    busy = true;
    let ok = false;
    try { ok = await loadTrack(inI, t.id); } finally { busy = false; }
    if (!on) return false;
    if (!ok || inc.state.trackId !== t.id) { used.add(t.id); plan = null; phase = 'waiting'; emit(); return false; }
    used.add(t.id);
    // Cue it at its first downbeat, ready to go; low end cut until the bass swap.
    const first = inc.state.baseBpm > 0 ? Math.max(0, inc.state.beatOffset) : 0;
    inc.seek(first);
    setEqLow(inI, -1);
    plan = { track: t, inI, first, win: blendWindow(out) };
    phase = 'waiting'; emit();
    return true;
  }

  function startBlend() {
    const out = decks[outI], inc = decks[plan.inI];
    try { out.setMaster?.(true); } catch (e) { /* optional */ }
    inc.seek(plan.first);
    setFaderUp(plan.inI);
    try { inc.setSync(true); } catch (e) { /* no grid: just play */ }
    inc.play();
    plan.t0 = out.state.position;
    phase = 'blending'; emit();
  }

  function finishBlend() {
    const out = decks[outI], inI = plan.inI, inc = decks[inI];
    setXf(sideX(inI));
    setEqLow(inI, 0);
    out.pause();
    setEqLow(outI, 0);
    try { inc.setMaster?.(true); } catch (e) { /* optional */ }
    try { inc.setSync(false); } catch (e) { /* ignore */ }
    outI = inI; plan = null; transitions++;
    phase = 'waiting'; emit();
    bus.emit('automix:transition', { to: outI, transitions });
  }

  function tick() {
    if (!on || busy) return;
    const out = decks[outI], other = decks[1 - outI];
    if (phase !== 'blending') {
      // The user may have swapped what is playing.
      if (!out.state.playing && other.state.playing) { outI = 1 - outI; plan = null; setEqLow(outI, 0); emit(); return; }
      if (!out.state.playing) {
        if (!out.state.loaded) { stop('AutoMix stopped: nothing is playing.'); return; }
        return; // paused by the user: wait for them (or for Stop)
      }
      if (!plan) { prepareNext(); return; }
      if (decks[plan.inI].state.trackId !== plan.track.id) { plan = null; return; } // the user loaded something else
      plan.win = blendWindow(out);
      if (out.state.position >= plan.win.start) startBlend();
      return;
    }
    // Blending: progress in outgoing-track time.
    const p = clamp((out.state.position - plan.win.start) / plan.win.len, 0, 1);
    if (!decks[plan.inI].state.playing && p < 1) { decks[plan.inI].play(); }
    const a = sideX(outI), b = sideX(plan.inI);
    // Crossfader: equal-power-ish S-curve, centre by 40 %, fully over by 100 %.
    const x = p < 0.4 ? 0.5 * (p / 0.4) : 0.5 + 0.5 * clamp((p - 0.4) / 0.6, 0, 1);
    setXf(a + (b - a) * x);
    // Bass swap around the middle of the blend (over ~1/8 of it).
    const sw = clamp((p - 0.46) / 0.12, 0, 1);
    setEqLow(plan.inI, -1 + sw);
    setEqLow(outI, -sw);
    if (p >= 1 || !out.state.playing || out.state.position >= out.state.duration - 0.05) finishBlend();
  }

  function start() {
    if (on) return;
    if (!library) { toast('AutoMix needs the music library.', 'warn'); return; }
    const p0 = decks[0].state.playing, p1 = decks[1].state.playing;
    outI = p0 && p1 ? (mixer.crossfader > 0.5 ? 1 : 0) : p1 ? 1 : 0;
    on = true; phase = 'waiting'; plan = null; transitions = 0; used.clear();
    for (const d of [0, 1]) if (decks[d].state.trackId) used.add(decks[d].state.trackId);
    // Deck 1 on the A side, deck 2 on B, so the crossfader does the blend.
    ['A', 'B'].forEach((side, ch) => {
      const c = registry.get(`mixer.ch${ch + 1}.xf`);
      if (c?.set) c.set(side); else mixer.channels[ch]?.setXfAssign(side);
    });
    setXf(sideX(outI));
    setFaderUp(outI);
    const out = decks[outI];
    if (!out.state.playing) {
      if (out.state.loaded) { engine.resume?.(); out.play(); }
      else {
        // Nothing loaded: pick something to start with.
        const t = pickNext(out);
        if (!t) { on = false; phase = 'off'; toast('AutoMix: add some tracks to the library first.', 'warn'); emit(); return; }
        busy = true;
        loadTrack(outI, t.id).then(ok => { busy = false; if (on && ok) { used.add(t.id); engine.resume?.(); decks[outI].play(); } else if (on) stop('AutoMix could not load a track.'); });
      }
    }
    // A track nearly over leaves no time for a blend: it plays out and the next one starts with a short blend.
    timer = setInterval(tick, TICK_MS);
    toast(`AutoMix on: ${settings.get('automixBars') || 16}-bar blends.`, 'ok');
    emit();
  }

  function stop(msg) {
    if (!on) return;
    on = false; clearInterval(timer); timer = 0;
    if (phase === 'blending' && plan) {
      // Leave the louder half playing, the other stopped, both EQs flat.
      const p = Math.abs(mixer.crossfader - sideX(outI));
      const keep = p > 0.5 ? plan.inI : outI;
      decks[1 - keep].pause?.();
      setXf(sideX(keep));
      try { decks[plan.inI].setSync(false); } catch (e) { /* ignore */ }
    }
    setEqLow(0, 0); setEqLow(1, 0);
    phase = 'off'; plan = null;
    toast(msg || 'AutoMix off.', msg ? 'warn' : 'info');
    emit();
  }

  return {
    start, stop: () => stop(), toggle: () => (on ? stop() : start()),
    get on() { return on; }, get phase() { return phase; }, get transitions() { return transitions; },
    get next() { return plan?.track || null; },
    /** For tests: where the next blend starts on the playing deck (track seconds). */
    get window() { return plan?.win || blendWindow(decks[outI]); },
    get outDeck() { return outI; },
  };
}

/** AutoMix on/off button. big = the Noob version with a caption. */
export function mountAutoMixButton(am, { big = false, id = 'app.automix' } = {}) {
  const status = h('span', { class: 'am-status' }, big ? 'Let Afterhours mix for you' : '');
  const btn = button({
    id, cls: big ? 'am-btn am-big' : 'am-btn', mode: 'toggle', on: am.on,
    html: `<i class="am-ico" aria-hidden="true">∞</i><span class="am-label">AutoMix</span>`,
    title: 'AutoMix: picks the next track, syncs it and blends it in for you',
    aria: 'AutoMix', onToggle: v => { if (v !== am.on) am.toggle(); if (btn.isOn() !== am.on) btn.setOn(am.on); },
  });
  if (big) btn.el.append(status);
  let el = btn.el;
  if (!big) {
    // Blend length: click to cycle 4 / 8 / 16 / 32 bars (settings.automixBars).
    const BARS = [4, 8, 16, 32];
    const bars = button({ id: `${id}.bars`, cls: 'am-bars', title: 'AutoMix blend length in bars (click to change)', aria: 'AutoMix blend length',
      onPress: () => settings.set('automixBars', BARS[(BARS.indexOf(settings.get('automixBars')) + 1) % BARS.length]) });
    const show = v => { bars.el.textContent = `${v || 16} bars`; };
    show(settings.get('automixBars'));
    settings.on('automixBars', show);
    el = h('div', { class: 'am-wrap' }, btn.el, bars.el);
  }
  bus.on('automix:state', st => {
    btn.setOn(st.on);
    btn.el.classList.toggle('is-blending', st.phase === 'blending');
    if (big) status.textContent = !st.on ? 'Let Afterhours mix for you'
      : st.phase === 'blending' ? `Mixing in: ${st.next?.title || 'next track'}`
      : st.next ? `Up next: ${st.next.title}` : 'Choosing the next track…';
    btn.el.title = st.on ? (st.next ? `AutoMix on. Up next: ${st.next.title}` : 'AutoMix on') : 'AutoMix: picks the next track, syncs it and blends it in for you';
  });
  return { ...btn, el, button: btn.el };
}
