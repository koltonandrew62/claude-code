// Everything that floats above the app: toasts, the settings dialog, the shortcuts overlay,
// context menus, the first-run hint, fatal errors, and the one place files get saved
// (the `downloads` capability, or an object-URL link on a plain web server).

import { bus, toast } from '../core/bus.js';
import { settings, DEFAULTS } from '../core/store.js';
import { registry } from '../core/controls.js';
import { h } from '../core/util.js';
import { ICONS } from './icons.js';
import { keybindEditor, customBindRows } from './keybinds.js';
import { tutorialList } from './tutorial.js';

export const VERSION = '1.0';
export const BUILD = '2026.11.29';

let root = null;
let library = null;      // set by the browser panel once the library is open

/** Give the settings dialog the library (backup, restore, storage line). */
export function setLibrary(lib) { library = lib || null; }
let openDialog = null;   // {el, close}
let openMenuEl = null;

// ------------------------------------------------------------------ saving files

// claude.use() can resolve long after startup (or to null); never block on it. Asked lazily, once,
// on the first save so a late-injected window.claude is still found.
let downloads; // undefined = plain web server (link fallback), null = unavailable, object = capability
let downloadsAsk = null;
const downloadsReady = () => downloadsAsk || (downloadsAsk = (window.claude?.use
  ? Promise.resolve().then(() => window.claude.use('downloads')).catch(() => null).then(d => { downloads = d || null; })
  : Promise.resolve()));

/** True when a file can be saved in this environment (false inside a viewer that refused downloads). */
export async function canSave() {
  await downloadsReady();
  return downloads !== null;
}

/** Save a Blob as a file. Resolves true when saved, false when declined / impossible (with a toast). */
export async function saveFile(filename, blob) {
  await downloadsReady();
  if (downloads) {
    try {
      await downloads.save({ filename, data: blob });
      toast(`Saved ${filename}`, 'ok');
      return true;
    } catch (e) {
      const code = e?.code || '';
      if (code !== 'declined') toast(code === 'rate_limited' ? 'Too many saves at once. Try again in a moment.' : `Could not save ${filename}${code ? ` (${code})` : ''}.`, 'error');
      return false;
    }
  }
  if (downloads === null) { toast('Saving files is not available in this view.', 'warn'); return false; }
  // Plain web server: a temporary object-URL link.
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename, hidden: true });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return true;
}

// ------------------------------------------------------------------ toasts

function mountToasts() {
  const box = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
  root.append(box);
  bus.on('toast', ({ msg, kind = 'info' }) => {
    const last = box.lastElementChild;
    if (last && last._msg === msg) { last.classList.remove('is-pulse'); void last.offsetWidth; last.classList.add('is-pulse'); clearTimeout(last._t); last._t = setTimeout(() => dismiss(last), last._ms); return; }
    const el = h('div', { class: `toast kind-${kind}` }, h('i', { class: 'toast-dot' }), h('span', null, String(msg)));
    el._msg = msg;
    el._ms = kind === 'error' ? 7000 : kind === 'warn' ? 5000 : 3200;
    el.addEventListener('click', () => dismiss(el));
    box.append(el);
    while (box.children.length > 4) box.firstElementChild.remove();
    el._t = setTimeout(() => dismiss(el), el._ms);
  });
  const dismiss = el => { el.classList.add('is-out'); setTimeout(() => el.remove(), 180); };
}

// ------------------------------------------------------------------ dialogs

/** Open a modal dialog. Returns {el, close}. Only one at a time. */
export function dialog({ title, cls = '', body, footer, onClose }) {
  closeDialog();
  const closeBtn = h('button', { class: 'dlg-x', type: 'button', 'aria-label': 'Close', onclick: () => close() }, '×');
  const panel = h('div', { class: `dlg ${cls}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('header', { class: 'dlg-head' }, h('h2', null, title), closeBtn),
    h('div', { class: 'dlg-body' }, body),
    footer ? h('footer', { class: 'dlg-foot' }, footer) : null);
  const back = h('div', { class: 'dlg-back' }, panel);
  back.addEventListener('pointerdown', e => { if (e.target === back) close(); });
  const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  window.addEventListener('keydown', onKey, true);
  root.append(back);
  const prevFocus = document.activeElement;
  requestAnimationFrame(() => (panel.querySelector('[autofocus]') || closeBtn).focus());
  const close = () => {
    if (!back.isConnected) return;
    window.removeEventListener('keydown', onKey, true);
    back.remove();
    openDialog = null;
    onClose?.();
    prevFocus?.focus?.();
  };
  openDialog = { el: panel, close };
  return openDialog;
}

function closeDialog() { openDialog?.close(); }

// ------------------------------------------------------------------ context menus

/**
 * openMenu(x, y, items) — items: [{label, onClick, danger, disabled} | {sep:true} | {el: Node}]
 * Closes on outside click, Escape, or after an item is chosen.
 */
export function openMenu(x, y, items) {
  closeMenu();
  const menu = h('div', { class: 'menu', role: 'menu' });
  for (const it of items) {
    if (it.sep) menu.append(h('div', { class: 'menu-sep' }));
    else if (it.el) menu.append(h('div', { class: 'menu-custom' }, it.el));
    else menu.append(h('button', {
      type: 'button', role: 'menuitem', class: `menu-item${it.danger ? ' is-danger' : ''}`, disabled: it.disabled,
      onclick: () => { closeMenu(); it.onClick?.(); },
    }, it.label));
  }
  root.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.max(4, Math.min(x, innerWidth - r.width - 4)) + 'px';
  menu.style.top = Math.max(4, Math.min(y, innerHeight - r.height - 4)) + 'px';
  const away = e => { if (!menu.contains(e.target)) closeMenu(); };
  const key = e => { if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); } };
  setTimeout(() => { window.addEventListener('pointerdown', away, true); window.addEventListener('keydown', key, true); });
  menu._off = () => { window.removeEventListener('pointerdown', away, true); window.removeEventListener('keydown', key, true); };
  openMenuEl = menu;
  menu.querySelector('button, input')?.focus();
  return { el: menu, close: closeMenu };
}

export function closeMenu() {
  if (!openMenuEl) return;
  openMenuEl._off?.();
  openMenuEl.remove();
  openMenuEl = null;
}

// ------------------------------------------------------------------ settings

const opt = (value, label) => ({ value, label });
const fmtBeats = b => (b < 1 ? `1/${Math.round(1 / b)}` : String(b));

// Every key in DEFAULTS appears exactly once here (checked at mount).
const SETTINGS_GROUPS = [
  { title: 'Layout', rows: [
    { key: 'deckCount', label: 'Decks', type: 'seg', options: [opt(2, '2 decks'), opt(4, '4 decks')] },
    { key: 'view', label: 'View', type: 'seg', options: [opt('mix', 'Mix'), opt('studio', 'Studio')] },
    { key: 'showTips', label: 'Show tips', type: 'toggle', hint: 'The hint bar about adding your own music.' },
  ] },
  { title: 'Waveforms', rows: [
    { key: 'waveformStyle', label: 'Colour style', type: 'seg', options: [opt('rgb', 'RGB'), opt('3band', '3-band'), opt('blue', 'Mono')] },
    { key: 'waveformZoom', label: 'Zoom', type: 'select', options: [2, 4, 8, 16, 32].map(z => opt(z, `${z * 2} beats`)), hint: 'Beats visible across a lane.' },
    { key: 'showPhaseMeter', label: 'Phase meter', type: 'toggle' },
    { key: 'keyNotation', label: 'Key notation', type: 'seg', options: [opt('camelot', 'Camelot 8A'), opt('musical', 'Musical Am')] },
  ] },
  { title: 'Playback', rows: [
    { key: 'keylockDefault', label: 'Key lock', type: 'toggle', hint: 'Tempo changes keep the original pitch.' },
    { key: 'quantize', label: 'Quantize', type: 'toggle', hint: 'Cues, loops and jumps snap to the beat grid.' },
    { key: 'quantizeBeats', label: 'Quantize grid', type: 'select', options: [0.125, 0.25, 0.5, 1, 2, 4].map(b => opt(b, `${fmtBeats(b)} beat${b > 1 ? 's' : ''}`)) },
    { key: 'syncMode', label: 'Sync', type: 'seg', options: [opt('beat', 'Beat (tempo + phase)'), opt('tempo', 'Tempo only')] },
    { key: 'tempoRange', label: 'Tempo range', type: 'seg', options: [6, 10, 16, 50].map(r => opt(r, `±${r}%`)) },
    { key: 'jogMode', label: 'Jog wheel', type: 'seg', options: [opt('vinyl', 'Vinyl (scratch)'), opt('cdj', 'CDJ (nudge)')] },
    { key: 'loadLock', label: 'Load lock', type: 'toggle', hint: 'Refuse to load onto a deck that is playing.' },
    { key: 'beatJumpSize', label: 'Beat jump', type: 'select', options: [1, 2, 4, 8, 16, 32].map(b => opt(b, `${b} beat${b > 1 ? 's' : ''}`)) },
    { key: 'autoCue', label: 'Auto cue', type: 'toggle', hint: 'New tracks are cued to the first beat.' },
  ] },
  { title: 'Mixer', rows: [
    { key: 'eqMode', label: 'EQ', type: 'seg', options: [opt('eq', 'EQ −26/+6 dB'), opt('isolator', 'Isolator (full kill)')] },
    { key: 'xfCurve', label: 'Crossfader curve', type: 'seg', options: [opt('smooth', 'Smooth'), opt('linear', 'Linear'), opt('sharp', 'Sharp'), opt('cut', 'Cut')] },
    { key: 'chFaderCurve', label: 'Channel faders', type: 'seg', options: [opt('log', 'Log'), opt('linear', 'Linear')] },
    { key: 'autoGain', label: 'Auto gain', type: 'toggle', hint: 'Level-match tracks from their analysed loudness.' },
    { key: 'masterLimiter', label: 'Master limiter', type: 'toggle' },
    { key: 'cueMix', label: 'Headphone mix', type: 'range', min: 0, max: 1, step: 0.01, fmt: v => (v < 0.02 ? 'Cue' : v > 0.98 ? 'Master' : `${Math.round((1 - v) * 100)} / ${Math.round(v * 100)}`) },
    { key: 'splitCue', label: 'Split cue', type: 'toggle', hint: 'Cue in the left ear, master in the right.' },
  ] },
  { title: 'Studio', rows: [
    { key: 'studioBpm', label: 'Studio tempo', type: 'number', min: 60, max: 200, step: 1, unit: 'BPM' },
    { key: 'synthPreset', label: 'Synth preset', type: 'preset', hint: 'The sound new Studio projects start with.' },
  ] },
  { title: 'Keyboard', rows: [
    { key: '_keybinds', label: 'Custom shortcuts', type: 'keybinds', hint: 'Make your own keys for any knob, fader or button: reverb up, channel volume down, colour left… Hold a key to keep turning.' },
  ] },
  { title: 'Tutorials', rows: [
    { key: '_tutorials', label: 'Guided tours', type: 'tutorials', hint: 'Short hands-on tours. Replay any of them.' },
  ] },
  { title: 'MIDI', rows: [
    { key: 'midiMappings', label: 'Mappings', type: 'midi' },
  ] },
  { title: 'Library', rows: [
    { key: '_libBackup', label: 'Backup', type: 'libbackup', hint: 'Tags, cues, loops, crates and history. The audio files themselves are not included.' },
    { key: '_libRestore', label: 'Restore', type: 'librestore', hint: 'Merge a backup into this library. Tracks are matched by file.' },
    { key: '_libStorage', label: 'Storage', type: 'libstorage' },
  ] },
  { title: 'About', rows: [
    { key: '_diag', label: 'Diagnostics', type: 'diag', hint: 'Copies a short technical report to the clipboard, handy for bug reports.' },
    { key: '_about', label: 'Version', type: 'about' },
  ] },
];

const pad2 = n => String(n).padStart(2, '0');
const fmtBytes = b => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : `${Math.max(0, Math.round((b || 0) / 1e3))} KB`);

async function backupLibrary(btn) {
  if (!library?.exportBackup) { toast('The library is not available, so there is nothing to back up.', 'warn'); return; }
  btn.disabled = true;
  try {
    const json = await library.exportBackup();
    const d = new Date();
    const name = `afterhours-backup-${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}.json`;
    await saveFile(name, new Blob([json], { type: 'application/json' }));
  } catch (e) { console.error('[backup]', e); toast(`Backup failed: ${e?.message || e}`, 'error'); }
  btn.disabled = false;
}

async function restoreLibrary(file) {
  if (!file) return;
  if (!library?.importBackup) { toast('The library is not available right now.', 'warn'); return; }
  try {
    const r = await library.importBackup(await file.text());
    const parts = [`${r?.updated ?? 0} tracks updated`];
    if (r?.cratesAdded) parts.push(`${r.cratesAdded} crate${r.cratesAdded > 1 ? 's' : ''} added`);
    if (r?.history) parts.push(`${r.history} history entries`);
    if (r?.unmatched) parts.push(`${r.unmatched} not in this library (add those files, then restore again)`);
    toast(`Backup restored: ${parts.join(', ')}.`, 'ok');
  } catch (e) { console.error('[restore]', e); toast(`Could not restore that backup: ${e?.message || e}`, 'error'); }
}

function settingRow(r, updaters) {
  const id = `set-${r.key}`;
  let ctl;
  const set = v => settings.set(r.key, v);
  switch (r.type) {
    case 'toggle': {
      const b = h('button', { type: 'button', id, class: 'sw', role: 'switch', onclick: () => set(!settings.get(r.key)) }, h('i'));
      updaters.push(() => { const on = !!settings.get(r.key); b.classList.toggle('is-on', on); b.setAttribute('aria-checked', String(on)); });
      ctl = b; break;
    }
    case 'seg': {
      const seg = h('div', { class: 'ctl-seg', role: 'radiogroup', id });
      const btns = r.options.map(o => {
        const b = h('button', { type: 'button', role: 'radio', onclick: () => set(o.value) }, o.label);
        seg.append(b); return [o.value, b];
      });
      updaters.push(() => btns.forEach(([v, b]) => { const on = settings.get(r.key) === v; b.classList.toggle('is-on', on); b.setAttribute('aria-checked', String(on)); }));
      ctl = seg; break;
    }
    case 'select': {
      const sel = h('select', { id, class: 'inp', onchange: () => set(r.options[sel.selectedIndex].value) }, r.options.map(o => h('option', null, o.label)));
      updaters.push(() => { const i = r.options.findIndex(o => o.value === settings.get(r.key)); if (i >= 0) sel.selectedIndex = i; });
      ctl = sel; break;
    }
    case 'range': {
      const out = h('output', { class: 'num set-out' });
      const inp = h('input', { id, type: 'range', min: r.min, max: r.max, step: r.step, oninput: () => set(Number(inp.value)) });
      updaters.push(() => { inp.value = settings.get(r.key); out.textContent = r.fmt(settings.get(r.key)); });
      ctl = h('div', { class: 'set-range' }, inp, out); break;
    }
    case 'number': {
      const inp = h('input', { id, class: 'inp num', type: 'number', min: r.min, max: r.max, step: r.step,
        onchange: () => { const v = Math.round(Number(inp.value)); if (Number.isFinite(v)) set(Math.min(r.max, Math.max(r.min, v))); updaters.forEach(u => u()); } });
      updaters.push(() => { if (document.activeElement !== inp) inp.value = settings.get(r.key); });
      ctl = h('div', { class: 'set-num' }, inp, r.unit ? h('span', { class: 'set-unit' }, r.unit) : null); break;
    }
    case 'preset': {
      // The preset names come from the Studio's synth; a plain text field if it cannot be loaded.
      if (presetNames) return settingRow({ ...r, type: 'select', options: presetNames.map(n => opt(n, n)) }, updaters);
      return settingRow({ ...r, type: 'text' }, updaters);
    }
    case 'text': {
      const inp = h('input', { id, class: 'inp', type: 'text', maxlength: 40, onchange: () => set(inp.value.trim() || DEFAULTS[r.key]) });
      updaters.push(() => { if (document.activeElement !== inp) inp.value = settings.get(r.key); });
      ctl = inp; break;
    }
    case 'libbackup': {
      const b = h('button', { type: 'button', id, class: 'ctl-btn', onclick: () => backupLibrary(b) }, 'Back up library');
      ctl = b; break;
    }
    case 'librestore': {
      const inp = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: () => { restoreLibrary(inp.files?.[0]); inp.value = ''; } });
      ctl = h('div', null, h('button', { type: 'button', id, class: 'ctl-btn', onclick: () => inp.click() }, 'Restore from backup…'), inp); break;
    }
    case 'libstorage': {
      const out = h('span', { id, class: 'set-out' }, library?.storageInfo ? 'Checking…' : 'Not available');
      if (library?.storageInfo) {
        Promise.resolve().then(() => library.storageInfo()).then(i => {
          if (!i) { out.textContent = 'Not available in this browser'; return; }
          const used = i.usage != null ? fmtBytes(i.usage) : '?';
          out.textContent = `${used}${i.quota ? ` of ${fmtBytes(i.quota)}` : ''} used · ${i.persisted ? 'persistent' : 'may be cleared by the browser'}`;
        }).catch(() => { out.textContent = 'Not available in this browser'; });
      }
      ctl = out; break;
    }
    case 'diag': {
      ctl = h('button', { type: 'button', id, class: 'ctl-btn', onclick: () => { bus.emit('diagnostics:copy'); toast('Diagnostics copied. Paste them into your bug report.', 'ok'); } }, 'Copy diagnostics');
      break;
    }
    case 'about': {
      ctl = h('div', { class: 'set-about' }, h('span', { id, class: 'set-out num' }, `Afterhours ${VERSION} · build ${BUILD}`),
        h('button', { type: 'button', class: 'ctl-btn sm', onclick: () => openAbout() }, 'About'));
      break;
    }
    case 'keybinds': {
      ctl = keybindEditor({ saveFile, close: () => closeDialog(), reopen: () => openSettings('Keyboard') });
      break;
    }
    case 'tutorials': {
      ctl = tutorialList(() => closeDialog());
      break;
    }
    case 'midi': {
      const list = h('div', { class: 'midi-maps' });
      updaters.push(() => {
        const maps = settings.get('midiMappings') || {};
        const ids = Object.keys(maps).sort();
        list.replaceChildren(
          ids.length ? h('ul', { class: 'midi-list' }, ids.map(cid => {
            const m = maps[cid], c = registry.get(cid);
            return h('li', null,
              h('span', { class: 'midi-ctl' }, c?.label ? `${c.label}` : cid, h('small', null, cid)),
              h('span', { class: 'num midi-msg' }, `${m.type === 'cc' ? 'CC' : 'NOTE'} ${m.number} · CH ${m.channel + 1}`),
              h('button', { type: 'button', class: 'ctl-btn sm', title: 'Remove mapping', onclick: () => { const n = { ...maps }; delete n[cid]; settings.set('midiMappings', n); } }, 'Remove'));
          })) : h('p', { class: 'set-hint' }, 'No mappings yet. Press Learn in the top bar, click any control, then move a knob or press a pad on your controller. That is all it takes.'),
          ...(ids.length ? [h('button', { type: 'button', class: 'ctl-btn sm', onclick: () => settings.set('midiMappings', {}) }, 'Clear all mappings')] : []));
      });
      ctl = list; break;
    }
  }
  return h('div', { class: `set-row type-${r.type}` },
    h('label', { class: 'set-label', for: id }, r.label, r.hint ? h('small', null, r.hint) : null),
    h('div', { class: 'set-ctl' }, ctl));
}

let presetNames = null;

async function openSettings(section) {
  if (!presetNames) presetNames = await import('../studio/synth.js').then(m => m.PRESETS.map(p => p.name)).catch(e => { console.error('[settings] synth presets', e); return null; });
  const updaters = [];
  const nav = h('nav', { class: 'set-nav' });
  const groups = SETTINGS_GROUPS.map((g, i) => {
    const sec = h('section', { class: 'set-group', id: `set-g${i}` }, h('h3', null, g.title), g.rows.map(r => settingRow(r, updaters)));
    nav.append(h('button', { type: 'button', onclick: () => sec.scrollIntoView({ block: 'start', behavior: 'smooth' }) }, g.title));
    return sec;
  });
  const scroller = h('div', { class: 'set-scroll' }, groups);
  let confirmReset = false;
  const reset = h('button', { type: 'button', class: 'ctl-btn', onclick: () => {
    if (!confirmReset) { confirmReset = true; reset.textContent = 'Click again to reset everything'; reset.classList.add('is-danger'); setTimeout(() => { confirmReset = false; reset.textContent = 'Reset to defaults'; reset.classList.remove('is-danger'); }, 3000); return; }
    const maps = settings.get('midiMappings');
    settings.reset();
    settings.set('midiMappings', maps); // mappings are kept: they are cleared separately
    toast('Settings reset to defaults.', 'ok');
  } }, 'Reset to defaults');
  const refresh = () => updaters.forEach(u => u());
  const off = settings.on('*', refresh);
  refresh();
  if (typeof section === 'string') {
    const i = SETTINGS_GROUPS.findIndex(g => g.title === section);
    if (i >= 0) requestAnimationFrame(() => groups[i].scrollIntoView({ block: 'start' }));
  }
  dialog({ title: 'Settings', cls: 'dlg-settings', body: h('div', { class: 'set-wrap' }, nav, scroller),
    footer: [reset, h('span', { class: 'set-saved' }, h('span', { class: 'set-ver num' }, `v${VERSION} · ${BUILD}`), 'Changes apply right away and are saved on this device.'),
      h('button', { type: 'button', class: 'ctl-btn primary', autofocus: true, onclick: () => closeDialog() }, 'Done')],
    onClose: off });
}

function openShortcuts(keymap) {
  const rows = keymap.filter(k => k.help);
  const half = Math.ceil(rows.length / 2);
  const col = list => h('dl', { class: 'keys' }, list.map(k => [h('dt', null, k.keys.split(' ').filter(Boolean).map(p => (/^[+–]$/.test(p) ? h('span', { class: 'kj' }, p) : h('kbd', null, p)))), h('dd', null, k.help)]));
  const custom = customBindRows();
  dialog({ title: 'Keyboard shortcuts', cls: 'dlg-keys',
    body: [h('div', { class: 'keys-cols' }, col(rows.slice(0, half)), col(rows.slice(half))),
      h('p', { class: 'set-hint' }, 'Shortcuts work in the MIX view. Click a deck to focus it; the focused deck has an outline in its colour. In the Studio, the computer keyboard plays the synth.'),
      h('section', { class: 'keys-custom' },
        h('h3', null, 'Your shortcuts', h('button', { type: 'button', class: 'ctl-btn sm keys-edit', onclick: () => openSettings('Keyboard') }, custom.length ? 'Edit' : 'Make your own')),
        custom.length ? h('dl', { class: 'keys' }, custom.map(k => [h('dt', null, k.keys.map(p => h('kbd', null, p))), h('dd', null, k.label)]))
          : h('p', { class: 'set-hint' }, 'None yet. Bind any key to any control, e.g. [ and ] for reverb down / up. They replace the built-in keys above.')),
      h('section', { class: 'keys-tuts' }, h('h3', null, 'Tutorials'), tutorialList(() => closeDialog()))] });
}

// ------------------------------------------------------------------ first-run hint, fatal

function firstRunHint() {
  if (!settings.get('showTips') || document.querySelector('.hint')) return;
  // An in-flow strip at the top of the library list: it pushes the rows down a little instead of covering
  // the info pane, the decks (phones) or the studio keys. Falls back to the floating card without a library.
  const host = document.querySelector('#browser .br-main');
  const bar = h('div', { class: host ? 'hint hint-strip' : 'hint', role: 'note' },
    h('span', { class: 'hint-ico' }, h('i')),
    h('span', { class: 'hint-txt' }, h('b', null, 'Two demo tracks are on decks 1 and 2. Press play and have a go.'), ' ',
      'Drop your own music here, or use ', h('b', null, 'Add music'), '. ', h('kbd', null, '?'), ' lists shortcuts.'),
    h('button', { type: 'button', class: 'ctl-btn sm', onclick: () => { settings.set('showTips', false); bar.remove(); } }, 'Got it'));
  bar.querySelector('.hint-ico').innerHTML = ICONS.info;
  if (host) host.insertBefore(bar, host.children[1] || null); else root.append(bar);
  settings.on('showTips', v => { if (!v) bar.remove(); });
}

function openAbout() {
  dialog({ title: 'About', cls: 'dlg-about', body: h('div', { class: 'about' },
    h('div', { class: 'about-mark' }, h('span', { class: 'wordmark' }, 'AFTERHOURS')),
    h('p', { class: 'about-ver num' }, `Afterhours ${VERSION}`, h('span', null, ` · build ${BUILD}`)),
    h('p', { class: 'about-lede' }, 'A four-deck DJ booth and a little studio for making the tracks you play, right in the browser.'),
    h('p', { class: 'about-credits' }, 'Made with care by the Afterhours crew: engine, effects, library, studio and interface. Demo music is original and bundled with the app. Type set in Inter and JetBrains Mono.'),
    h('p', { class: 'about-small' }, 'No accounts, no tracking. Your music stays on this device.')) });
}

// ------------------------------------------------------------------ tooltips
// One styled tooltip for every [title] in the app. A trailing "[keys]" in a title is shown as key caps,
// so buttons can say what they do and how to do it from the keyboard.
function mountTooltips() {
  const tipEl = h('div', { class: 'tip', role: 'tooltip', hidden: true });
  root.append(tipEl);
  let target = null, timer = 0;
  const hide = () => {
    clearTimeout(timer); timer = 0;
    if (target) { if (!target.getAttribute('title') && target._tip) target.setAttribute('title', target._tip); target = null; }
    tipEl.hidden = true;
  };
  const show = () => {
    if (!target?.isConnected) return;
    const text = target._tip || '';
    const m = /^(.*?)\s*\[([^\]]+)\]$/.exec(text);
    tipEl.replaceChildren(h('span', null, m ? m[1] : text), ...(m ? [h('span', { class: 'tip-keys' }, m[2].split(/\s+or\s+/).map((k, i) => [i ? h('span', { class: 'tip-or' }, 'or') : null, h('kbd', null, k)]))] : []));
    tipEl.hidden = false;
    const r = target.getBoundingClientRect(), t = tipEl.getBoundingClientRect();
    let x = r.left + r.width / 2 - t.width / 2, y = r.top - t.height - 6;
    if (y < 4) y = r.bottom + 6;
    tipEl.style.left = Math.round(Math.max(4, Math.min(x, innerWidth - t.width - 4))) + 'px';
    tipEl.style.top = Math.round(y) + 'px';
  };
  document.addEventListener('pointerover', e => {
    if (e.pointerType === 'touch') return;
    const el = e.target.closest?.('[title]');
    if (!el || el === target) return;
    hide();
    const text = el.getAttribute('title');
    if (!text) return;
    target = el; el._tip = text; el.setAttribute('title', '');
    timer = setTimeout(show, 450);
  });
  document.addEventListener('pointerout', e => { if (target && !target.contains(e.relatedTarget)) hide(); });
  document.addEventListener('pointerdown', hide, true);
  window.addEventListener('blur', hide);
}

function fatal(title, msg) {
  root.append(h('div', { class: 'fatal' }, h('div', { class: 'fatal-box' }, h('div', { class: 'wordmark' }, 'AFTERHOURS'), h('h2', null, title), h('p', null, msg))));
}

export function mountOverlays(el) {
  root = el;
  mountToasts();
  mountTooltips();
  const keys = new Set(SETTINGS_GROUPS.flatMap(g => g.rows.map(r => r.key)));
  // Keys with their own editors outside this dialog (tier picker, tutorials, AutoMix, EDM pad, keybinds).
  const elsewhere = new Set(['skill', 'tutorialsDone', 'automixBars', 'edmPack', 'keyMappings']);
  const missing = Object.keys(DEFAULTS).filter(k => !keys.has(k) && !elsewhere.has(k));
  if (missing.length) console.error('[settings] keys without a control:', missing);
  return {
    openSettings, openShortcuts, openAbout, firstRunHint, fatal, dialog, openMenu, closeMenu, saveFile, canSave,
    isOpen: () => !!openDialog,
  };
}
