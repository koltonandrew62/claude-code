// FX sampler, mounted into #sampler: 8 pads per bank (A/B), per-pad name, play mode
// and volume, drag an audio file onto a pad to load it, master volume, stop all.
//
// Pads trigger on press and release on release (gate mode stops there; one-shot and
// loop ignore the release). The mode badge on each pad cycles oneshot → gate → loop.
// The last pad pressed is "selected": its volume is on the PAD knob (the mouse wheel
// over any pad changes that pad's volume too).

import { knob, button, segmented } from '../core/controls.js';
import { h, setText, setClass, onFrame, clamp } from '../core/util.js';
import { toast } from '../core/bus.js';

const MODE_LABEL = { oneshot: 'One', gate: 'Gate', loop: 'Loop' };
const MODE_TITLE = { oneshot: 'One-shot: plays to the end', gate: 'Gate: plays while held', loop: 'Loop: toggles a loop' };

export function mountSampler(root, sampler) {
  root.classList.add('smp');
  let selected = 0;

  const pads = [];
  const grid = h('div', { class: 'smp-pads' });
  for (let i = 0; i < 8; i++) {
    const btn = button({ id: `sampler.pad${i + 1}`, cls: 'smp-pad', aria: `Sampler pad ${i + 1}`, mode: 'momentary',
      html: '<span class="smp-n"></span><span class="smp-name"></span><i class="smp-vol"></i>',
      onPress: () => { select(i); if (sampler.slots[i]?.loaded) sampler.trigger(i); },
      onRelease: () => sampler.release(i) });
    const modeBtn = h('button', { type: 'button', class: 'smp-mode', title: 'Play mode (click to change)' });
    modeBtn.addEventListener('click', () => { sampler.cycleMode(i); renderSlot(i); });
    const wrap = h('div', { class: 'smp-padwrap' }, btn.el, modeBtn);
    // wheel = this pad's volume
    btn.el.addEventListener('wheel', e => {
      e.preventDefault();
      sampler.setSlotVolume(i, clamp((sampler.slots[i].volume ?? 1) - Math.sign(e.deltaY) * 0.05, 0, 1));
      select(i); renderSlot(i);
    }, { passive: false });
    // drop an audio file onto the pad to load it
    wrap.addEventListener('dragover', e => {
      if (![...e.dataTransfer.types].includes('Files')) return;
      e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy';
      wrap.classList.add('is-drop');
    });
    wrap.addEventListener('dragleave', () => wrap.classList.remove('is-drop'));
    wrap.addEventListener('drop', async e => {
      wrap.classList.remove('is-drop');
      const file = [...(e.dataTransfer.files || [])].find(f => f.type.startsWith('audio/') || /\.(mp3|wav|ogg|flac|m4a|aac|aiff?|webm|opus)$/i.test(f.name));
      if (!file) return;
      e.preventDefault(); e.stopPropagation();
      wrap.classList.add('is-loading');
      try { await sampler.loadFile(i, file); select(i); toast(`Loaded "${file.name}" on pad ${i + 1}`, 'ok'); }
      catch (err) { toast(`Could not load ${file.name} on pad ${i + 1}: ${err?.message || err}`, 'error'); }
      finally { wrap.classList.remove('is-loading'); renderAll(); }
    });
    grid.append(wrap);
    pads.push({ wrap, btn, modeBtn, n: btn.el.querySelector('.smp-n'), name: btn.el.querySelector('.smp-name'), vol: btn.el.querySelector('.smp-vol') });
  }

  const bank = segmented({ id: 'sampler.bank', aria: 'Sampler bank', cls: 'smp-bank', value: sampler.bank,
    options: [{ value: 0, label: 'A', title: 'Bank A' }, { value: 1, label: 'B', title: 'Bank B' }],
    onChange: v => { sampler.setBank(v); renderAll(); } });

  const padVol = knob({ id: 'sampler.padVolume', label: 'Pad', min: 0, max: 1, value: 1, def: 1, size: 'sm', aria: 'Selected pad volume',
    fmt: v => `${Math.round(v * 100)} %`, onChange: v => { sampler.setSlotVolume(selected, v); renderSlot(selected); } });
  const vol = knob({ id: 'sampler.volume', label: 'Vol', min: 0, max: 1, value: sampler.volume ?? 0.8, def: 0.8, size: 'sm', aria: 'Sampler volume',
    fmt: v => `${Math.round(v * 100)} %`, onChange: v => sampler.setVolume(v) });
  const sync = button({ id: 'sampler.sync', label: 'Sync', mode: 'toggle', on: !!sampler.syncToTempo, cls: 'smp-sync outline',
    title: 'Loops follow the master BPM', onToggle: on => { sampler.syncToTempo = on; } });
  const stop = button({ id: 'sampler.stop', label: 'Stop', cls: 'smp-stop', title: 'Stop all sampler pads', onPress: () => sampler.stopAll() });
  const selName = h('span', { class: 'smp-sel' });
  // Skill tiers (app.css hides tiers above #app[data-skill]): starter gets 4 pads, volume and stop.
  pads.forEach((p, k) => { p.wrap.dataset.tier = k < 4 ? 'starter' : 'pro'; });
  for (const c of [bank, padVol, sync]) c.el.dataset.tier = 'pro';
  for (const c of [vol, stop]) c.el.dataset.tier = 'starter';
  selName.dataset.tier = 'pro';

  root.replaceChildren(
    h('div', { class: 'smp-head' }, h('span', { class: 'smp-title' }, 'Sampler'), bank.el, selName,
      h('span', { class: 'smp-spacer' }), sync.el, stop.el),
    h('div', { class: 'smp-body' }, grid, h('div', { class: 'smp-knobs' }, padVol.el, vol.el)),
  );

  function select(i) {
    selected = i;
    pads.forEach((p, j) => setClass(p.wrap, 'is-sel', j === i));
    const s = sampler.slots[i];
    padVol.set(s?.volume ?? 1, true);
    setText(selName, s?.loaded ? `${sampler.bank ? 'B' : 'A'}${i + 1} · ${s.name}` : `${sampler.bank ? 'B' : 'A'}${i + 1} · empty`);
  }

  function renderSlot(i) {
    const s = sampler.slots[i], p = pads[i];
    setText(p.n, `${sampler.bank ? 'B' : 'A'}${i + 1}`);
    setText(p.name, s?.loaded ? s.name : 'Drop a sound');
    setClass(p.wrap, 'is-empty', !s?.loaded);
    p.wrap.style.setProperty('--pad', s?.color || 'var(--text-3)');
    p.vol.style.setProperty('--v', (s?.volume ?? 1).toFixed(2));
    p.modeBtn.textContent = MODE_LABEL[s?.mode] || 'One';
    p.modeBtn.title = MODE_TITLE[s?.mode] || MODE_TITLE.oneshot;
    p.modeBtn.disabled = !s?.loaded;
    if (i === selected) select(i);
  }
  function renderAll() { for (let i = 0; i < 8; i++) renderSlot(i); bank.set(sampler.bank, true); }
  renderAll();
  select(0);
  sampler.ready?.then(renderAll);   // built-in sounds are rendered asynchronously at startup

  // Light pads while they sound.
  const app = document.getElementById('app');
  onFrame(() => {
    if (app?.dataset.view === 'studio') return;   // from app state, not layout (no per-frame reflow)
    for (let i = 0; i < 8; i++) setClass(pads[i].wrap, 'is-playing', !!sampler.slots[i]?.playing);
  });

  return { renderAll };
}
