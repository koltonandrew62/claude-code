// Library browser, mounted into #browser.
//
//   [ tree ] [ toolbar: view title · search · status · Add music ] [ info ]
//            [ sortable / resizable / virtualised track table      ]
//
// Tree: Collection, Demo Crate, Studio Beats, History, Prepare, then user crates
// (create / rename / delete through in-page dialogs; drop rows on a crate to add them).
// The table renders only the rows in view from a reused pool, so 5000+ tracks scroll
// at frame rate. Rows drag onto a deck (any element with data-deck) to load; OS files
// dropped anywhere on the browser are imported. Everything from files (tags, names)
// is written with textContent.

import { button } from '../core/controls.js';
import { h, setText, setClass, onFrame, fmtTime, clamp, debounce, HOTCUE_COLORS } from '../core/util.js';
import { bus, toast } from '../core/bus.js';
import { settings } from '../core/store.js';
import { parseKey } from '../analysis/library.js';
import { setLibrary } from './overlays.js';

export const TRACK_MIME = 'application/x-afterhours-track';
const ROW_H = 24, HEAD_H = 24, OVERSCAN = 4;
const AUDIO_RE = /\.(mp3|wav|ogg|oga|flac|m4a|mp4|aac|aiff?|webm|opus)$/i;

const COLS = [
  { key: 'idx', label: '#', w: 40, min: 28, cls: 'num r', title: 'Natural order' },
  { key: 'art', label: '', w: 28, min: 28, fixed: true },
  { key: 'title', label: 'Title', w: 250, min: 80 },
  { key: 'artist', label: 'Artist', w: 170, min: 60 },
  { key: 'bpm', label: 'BPM', w: 58, min: 44, cls: 'num r' },
  { key: 'key', label: 'Key', w: 54, min: 40, cls: 'num' },
  { key: 'duration', label: 'Time', w: 54, min: 44, cls: 'num r' },
  { key: 'genre', label: 'Genre', w: 110, min: 50 },
  { key: 'rating', label: 'Rating', w: 76, min: 70 },
  { key: 'playCount', label: 'Plays', w: 48, min: 40, cls: 'num r' },
  { key: 'addedAt', label: 'Added', w: 86, min: 60, cls: 'num' },
  { key: 'comment', label: 'Comment', w: 200, min: 60 },
];

const WIDTHS_KEY = 'afterhours.browser.cols.v1';
const SORT_KEY = 'afterhours.browser.sort.v1';
const PREP_KEY = 'afterhours.prepare.v1';
const local = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } },
};

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const camelotRank = k => { const m = /^(\d{1,2})([AB])$/i.exec(k?.camelot || ''); return m ? Number(m[1]) * 2 + (m[2].toUpperCase() === 'B' ? 1 : 0) : null; };
const SORT_VALUE = {
  title: t => t.title || t.fileName || '', artist: t => t.artist || '', genre: t => t.genre || '', comment: t => t.comment || '',
  bpm: t => t.bpm || null, key: t => camelotRank(t.key), duration: t => t.duration || null, rating: t => t.rating || 0,
  playCount: t => t.playCount || 0, addedAt: t => t.addedAt || 0,
};
const fmtDate = ms => { if (!ms) return ''; const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const fmtSize = b => (b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : b > 1e3 ? `${Math.round(b / 1e3)} KB` : b ? `${b} B` : '');
const keyLabel = k => (!k ? '' : settings.get('keyNotation') === 'musical' ? (k.name || k.camelot) : (k.camelot || k.name));
const isAudio = f => f.type.startsWith('audio/') || AUDIO_RE.test(f.name);

// ---------------------------------------------------------------- overlays: menu + dialog

const overlayRoot = () => document.getElementById('overlays') || document.body;
let openMenu = null;

function closeMenu() { if (openMenu) { openMenu.remove(); openMenu = null; } }

/**
 * Context menu at (x, y). items: [{label, action, disabled, danger, sub: items, swatches: [{color, action, title}]} | '-']
 */
function showMenu(items, x, y) {
  closeMenu();
  const build = list => {
    const m = h('div', { class: 'br-menu', role: 'menu' });
    for (const it of list) {
      if (it === '-') { m.append(h('div', { class: 'br-menu-sep' })); continue; }
      if (it.swatches) {
        m.append(h('div', { class: 'br-menu-swatches' }, it.swatches.map(s => h('button', {
          type: 'button', class: 'br-swatch' + (s.color ? '' : ' none'), title: s.title, style: { cssText: `--c: ${s.color || 'transparent'}` },
          onclick: () => { closeMenu(); s.action(); },
        }))));
        continue;
      }
      const item = h('button', { type: 'button', class: `br-menu-item${it.danger ? ' danger' : ''}${it.sub ? ' has-sub' : ''}`, role: 'menuitem', disabled: it.disabled },
        h('span', null, it.label), it.hint ? h('span', { class: 'br-menu-hint' }, it.hint) : null);
      if (it.sub) {
        const sub = build(it.sub);
        sub.classList.add('br-submenu');
        item.append(sub);
        item.addEventListener('click', e => { e.stopPropagation(); item.classList.toggle('is-open'); });
      } else {
        item.addEventListener('click', e => { e.stopPropagation(); closeMenu(); it.action?.(); });
      }
      m.append(item);
    }
    return m;
  };
  const m = openMenu = build(items);
  overlayRoot().append(m);
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
  m.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 4))}px`;
  // submenus open to the left near the right edge
  if (x + r.width * 2 > innerWidth) m.classList.add('subs-left');
  m.querySelector('.br-menu-item:not([disabled])')?.focus();
  m.addEventListener('keydown', e => {
    const all = [...m.querySelectorAll(':scope > .br-menu-item:not([disabled])')], i = all.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); closeMenu(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); all[(i + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus(); }
    e.stopPropagation();
  });
}
addEventListener('pointerdown', e => { if (openMenu && !openMenu.contains(e.target)) closeMenu(); }, true);
addEventListener('blur', closeMenu);
addEventListener('resize', closeMenu);

/** Modal dialog. onOk returns false (or a Promise of false) to keep it open. Resolves true if confirmed. */
function dialog({ title, body, okLabel = 'OK', danger = false, onOk }) {
  return new Promise(resolve => {
    const prevFocus = document.activeElement;
    const ok = h('button', { type: 'submit', class: `ctl-btn br-dlg-ok${danger ? ' danger' : ''}` }, okLabel);
    const cancel = h('button', { type: 'button', class: 'ctl-btn' }, 'Cancel');
    const form = h('form', { class: 'br-dlg', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'br-dlg-title' }, title), h('div', { class: 'br-dlg-body' }, body), h('div', { class: 'br-dlg-actions' }, cancel, ok));
    const back = h('div', { class: 'br-dlg-back' }, form);
    const done = v => { back.remove(); prevFocus?.focus?.(); resolve(v); };
    cancel.addEventListener('click', () => done(false));
    back.addEventListener('pointerdown', e => { if (e.target === back) done(false); });
    form.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); done(false); } e.stopPropagation(); });
    form.addEventListener('submit', async e => {
      e.preventDefault();
      ok.disabled = true;
      try { if ((await onOk?.()) === false) { ok.disabled = false; return; } }
      catch (err) { ok.disabled = false; toast(String(err?.message || err), 'error'); return; }
      done(true);
    });
    overlayRoot().append(back);
    (form.querySelector('input, textarea, select') || ok).focus();
    form.querySelector('input')?.select?.();
  });
}

function promptName(title, initial = '', okLabel = 'Save') {
  const input = h('input', { type: 'text', class: 'br-input', value: initial, maxlength: 60, 'aria-label': 'Name', spellcheck: 'false' });
  let value = null;
  return dialog({ title, okLabel, body: input, onOk: () => { value = input.value.trim(); if (!value) { input.focus(); return false; } } })
    .then(okd => (okd ? value : null));
}

const confirmBox = (title, text, okLabel) => dialog({ title, okLabel, danger: true, body: h('p', { class: 'br-dlg-text' }, text) });

// ---------------------------------------------------------------- the browser

export function mountBrowser(root, library, engine) {
  root.classList.add('br');
  setLibrary(library);   // settings → Library (backup / restore / storage)
  const widths = Object.assign(Object.fromEntries(COLS.map(c => [c.key, c.w])), local.get(WIDTHS_KEY, {}));
  let sort = local.get(SORT_KEY, null);                  // {key, dir: 1|-1} | null = natural order
  let prepare = local.get(PREP_KEY, []);
  let view = 'collection';
  let query = '';
  let rows = [];                                         // Track[] currently listed
  let selected = null;
  let importing = 0;
  let dataDirty = true, rowsDirty = true;
  let masterCam = null, compat = new Set();
  const onDeck = ['', '', '', ''];                       // trackId loaded per deck (for row markers)

  // ---------------- tree
  const tree = h('nav', { class: 'br-tree', 'aria-label': 'Library sections' });
  const VIEWS = [
    { id: 'collection', label: 'Collection' },
    { id: 'demo', label: 'Demo Crate' },
    { id: 'studio', label: 'Studio Beats' },
    { id: 'history', label: 'History' },
    { id: 'prepare', label: 'Prepare' },
  ];

  function viewTracks(v, q) {
    const crate = v.startsWith('crate:') ? v.slice(6) : null;
    const found = library.search(q, crate ? { crateId: crate } : {});
    if (v === 'collection' || crate) return found;
    if (v === 'demo') return found.filter(t => t.source === 'demo');
    if (v === 'studio') return found.filter(t => t.source === 'studio');
    const ids = new Set(found.map(t => t.id));
    const order = v === 'history'
      ? [...new Set(library.history().slice().sort((a, b) => b.at - a.at).map(e => e.trackId))]
      : prepare;
    return order.filter(id => ids.has(id)).map(id => library.get(id)).filter(Boolean);
  }

  function renderTree() {
    const item = (id, label, count, extra = {}) => {
      const el = h('div', { class: 'br-node', role: 'treeitem', tabIndex: 0, dataset: { view: id }, 'aria-selected': String(view === id), title: label, ...extra },
        h('span', { class: 'br-node-label' }, label), h('span', { class: 'br-node-count num' }, String(count)));
      setClass(el, 'is-on', view === id);
      return el;
    };
    const crates = library.crates();
    const addCrate = h('button', { type: 'button', class: 'br-tree-add', title: 'New crate', 'aria-label': 'New crate', onclick: newCrate }, '+');
    tree.replaceChildren(
      h('div', { class: 'br-tree-head' }, 'Library'),
      ...VIEWS.map(v => item(v.id, v.label, viewTracks(v.id, '').length)),
      h('div', { class: 'br-tree-head' }, h('span', null, 'Crates'), addCrate),
      ...crates.map(c => item(`crate:${c.id}`, c.name, c.trackIds.length, { dataset: { view: `crate:${c.id}`, crate: c.id } })),
      ...(crates.length ? [] : [h('div', { class: 'br-tree-empty' }, 'No crates yet. Press + to make one, then drag tracks onto it.')]),
    );
  }

  tree.addEventListener('click', e => { const n = e.target.closest('.br-node'); if (n) setView(n.dataset.view); });
  tree.addEventListener('keydown', e => {
    const n = e.target.closest('.br-node');
    if (!n) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setView(n.dataset.view); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); e.stopPropagation();
      const all = [...tree.querySelectorAll('.br-node')], i = all.indexOf(n);
      all[clamp(i + (e.key === 'ArrowDown' ? 1 : -1), 0, all.length - 1)].focus();
    } else if (e.key === 'F2' && n.dataset.crate) { e.preventDefault(); renameCrate(n.dataset.crate); }
  });
  tree.addEventListener('dblclick', e => { const n = e.target.closest('.br-node[data-crate]'); if (n) renameCrate(n.dataset.crate); });
  tree.addEventListener('contextmenu', e => {
    const n = e.target.closest('.br-node[data-crate]');
    if (!n) return;
    e.preventDefault();
    const id = n.dataset.crate;
    showMenu([{ label: 'Rename crate…', action: () => renameCrate(id) }, { label: 'Delete crate…', danger: true, action: () => deleteCrate(id) }], e.clientX, e.clientY);
  });
  // rows dropped on crates / prepare
  tree.addEventListener('dragover', e => {
    const n = e.target.closest('.br-node[data-crate], .br-node[data-view="prepare"]');
    if (!n || !e.dataTransfer.types.includes(TRACK_MIME)) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
    tree.querySelectorAll('.is-drop').forEach(x => x !== n && x.classList.remove('is-drop'));
    n.classList.add('is-drop');
  });
  tree.addEventListener('dragleave', e => e.target.closest?.('.br-node')?.classList.remove('is-drop'));
  tree.addEventListener('drop', async e => {
    const n = e.target.closest('.br-node[data-crate], .br-node[data-view="prepare"]');
    const id = e.dataTransfer.getData(TRACK_MIME);
    tree.querySelectorAll('.is-drop').forEach(x => x.classList.remove('is-drop'));
    if (!n || !id) return;
    e.preventDefault(); e.stopPropagation();
    if (n.dataset.crate) await addToCrate(n.dataset.crate, id);
    else addToPrepare(id);
  });

  async function newCrate(withTrack) {
    const name = await promptName('New crate', '', 'Create');
    if (!name) return;
    try {
      const c = await library.createCrate(name);
      if (withTrack && c?.id) await library.addToCrate(c.id, [withTrack]);
      toast(`Crate "${name}" created`, 'ok');
    } catch (err) { toast(`Could not create the crate: ${err?.message || err}`, 'error'); }
  }
  async function renameCrate(id) {
    const c = library.crates().find(x => x.id === id);
    if (!c) return;
    const name = await promptName('Rename crate', c.name);
    if (name && name !== c.name) await library.renameCrate(id, name);
  }
  async function deleteCrate(id) {
    const c = library.crates().find(x => x.id === id);
    if (!c) return;
    const n = c.trackIds.length;
    if (!await confirmBox('Delete crate', `Delete the crate "${c.name}"? ${n ? `Its ${n} track${n === 1 ? '' : 's'} stay in your collection.` : ''}`, 'Delete')) return;
    await library.deleteCrate(id);
    if (view === `crate:${id}`) setView('collection');
  }
  async function addToCrate(crateId, id) {
    const c = library.crates().find(x => x.id === crateId);
    if (!c) return;
    if (c.trackIds.includes(id)) { toast(`Already in "${c.name}"`); return; }
    await library.addToCrate(crateId, [id]);
    toast(`Added to "${c.name}"`, 'ok');
  }
  function addToPrepare(id) {
    if (prepare.includes(id)) return;
    prepare = prepare.concat(id); local.set(PREP_KEY, prepare); dataDirty = true; renderTree();
  }
  function removeFromPrepare(id) {
    prepare = prepare.filter(x => x !== id); local.set(PREP_KEY, prepare); dataDirty = true; renderTree();
  }

  // ---------------- toolbar
  const title = h('span', { class: 'br-viewtitle' });
  const search = h('input', { type: 'search', class: 'br-search', placeholder: 'Search title, artist, genre, BPM, key', 'aria-label': 'Search library', spellcheck: 'false', autocomplete: 'off' });
  const count = h('span', { class: 'br-count num' });
  const status = h('span', { class: 'br-status' });
  const fileInput = h('input', { type: 'file', accept: 'audio/*', multiple: true, hidden: true });
  const addBtn = button({ label: 'Add music', cls: 'br-add', title: 'Add audio files to your library', onPress: () => fileInput.click() });
  fileInput.addEventListener('change', () => { importFiles([...fileInput.files]); fileInput.value = ''; });
  const applySearch = debounce(() => { query = search.value.trim(); dataDirty = true; scroller.scrollTop = 0; }, 90);
  search.addEventListener('input', applySearch);
  search.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); moveSelection(e.key === 'ArrowDown' ? 1 : -1); }
    else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (selected) loadToFirstStopped(selected); }
    else if (e.key === 'Escape') { e.stopPropagation(); if (search.value) { search.value = ''; applySearch(); } else { search.blur(); scroller.focus(); } }
    else e.stopPropagation();   // typing in the search box must not trigger deck shortcuts
  });

  // ---------------- table
  const head = h('div', { class: 'br-head', role: 'row' });
  const body = h('div', { class: 'br-rows', role: 'rowgroup' });
  const empty = h('div', { class: 'br-empty', hidden: true });
  const scroller = h('div', { class: 'br-scroll', tabIndex: 0, role: 'grid', 'aria-label': 'Tracks', 'aria-rowcount': 0 }, head, body, empty);
  const colEls = COLS.map(c => {
    const label = h('span', { class: 'br-hlabel' }, c.label);
    const cell = h('div', { class: `br-hcell ${c.cls || ''}`, role: 'columnheader', dataset: { key: c.key }, title: c.title || (c.label ? `Sort by ${c.label}` : '') }, label);
    if (!c.fixed) {
      const grip = h('span', { class: 'br-grip', 'aria-hidden': 'true' });
      grip.addEventListener('pointerdown', e => startResize(e, c));
      grip.addEventListener('click', e => e.stopPropagation());
      cell.append(grip);
    }
    if (c.key !== 'art') cell.addEventListener('click', () => toggleSort(c.key));
    head.append(cell);
    return cell;
  });

  function applyCols() {
    const tpl = COLS.map((c, i) => (i === COLS.length - 1 ? `minmax(${widths[c.key]}px, 1fr)` : `${widths[c.key]}px`)).join(' ');
    scroller.style.setProperty('--cols', tpl);
    scroller.style.setProperty('--tablew', `${COLS.reduce((a, c) => a + widths[c.key], 0)}px`);
  }
  function startResize(e, c) {
    e.preventDefault(); e.stopPropagation();
    const grip = e.currentTarget, x0 = e.clientX, w0 = widths[c.key];
    grip.setPointerCapture(e.pointerId);
    grip.onpointermove = ev => { widths[c.key] = Math.max(c.min, Math.round(w0 + ev.clientX - x0)); applyCols(); };
    grip.onpointerup = grip.onpointercancel = () => { grip.onpointermove = null; local.set(WIDTHS_KEY, widths); };
  }
  function toggleSort(key) {
    if (key === 'idx') sort = null;
    else if (sort?.key === key) sort = { key, dir: -sort.dir };
    else sort = { key, dir: ['rating', 'playCount', 'addedAt'].includes(key) ? -1 : 1 };
    local.set(SORT_KEY, sort);
    dataDirty = true;
  }
  function renderHead() {
    colEls.forEach((el, i) => {
      const k = COLS[i].key, on = sort ? sort.key === k : k === 'idx';
      setClass(el, 'is-sorted', on);
      setClass(el, 'is-desc', on && sort?.dir === -1);
      el.setAttribute('aria-sort', on ? (sort?.dir === -1 ? 'descending' : 'ascending') : 'none');
    });
  }

  // row pool
  const pool = [];
  function makeRow() {
    const cells = COLS.map(c => h('div', { class: `br-cell c-${c.key} ${c.cls || ''}`, role: 'gridcell' }));
    const img = h('img', { alt: '', draggable: 'false', loading: 'lazy' });
    cells[1].append(img);
    cells[8].className += ' br-stars';
    cells[8].append(...[1, 2, 3, 4, 5].map(n => h('i', { dataset: { star: n } }, '★')));
    const warn = h('span', { class: 'br-warn', 'aria-hidden': 'true' }, '!');
    const ttl = h('span', { class: 'br-ttl' });
    cells[2].append(warn, ttl);
    const el = h('div', { class: 'br-row', role: 'row', draggable: 'true' }, cells);
    const r = { el, cells, img, warn, ttl, id: null, idx: -1, art: null };
    body.append(el);
    pool.push(r);
    return r;
  }

  function fillRow(r, t, idx) {
    const c = r.cells;
    r.id = t.id; r.idx = idx;
    r.el.dataset.id = t.id;
    r.el.style.transform = `translateY(${idx * ROW_H}px)`;
    r.el.setAttribute('aria-rowindex', idx + 1);
    setText(c[0], String(idx + 1));
    const art = t.artworkUrl || null;
    if (r.art !== art) { r.art = art; if (art) r.img.src = art; else r.img.removeAttribute('src'); setClass(c[1], 'has-art', !!art); }
    setText(r.ttl, t.title || t.fileName || 'Untitled');
    const problem = t.fileMissing ? 'The audio file is no longer stored. Add the file again to play it.'
      : t.unplayable ? 'This file could not be decoded, so it cannot be played.'
        : t.analysisError ? `Analysis failed (${t.analysisError}). It still plays; right-click → Re-analyse to try again.` : '';
    setClass(r.el, 'has-problem', !!problem);
    setClass(r.el, 'is-dead', !!(t.fileMissing || t.unplayable));
    if (r.warn.title !== problem) { r.warn.title = problem; c[2].title = problem; }
    setText(c[3], t.artist || '');
    setText(c[4], t.bpm ? t.bpm.toFixed(1) : t.analyzed ? '—' : '');
    const kc = t.key?.camelot;
    setText(c[5], keyLabel(t.key));
    setClass(c[5], 'key-same', !!kc && kc === masterCam);
    setClass(c[5], 'key-match', !!kc && kc !== masterCam && compat.has(kc));
    setText(c[6], t.duration ? fmtTime(t.duration, false) : '');
    setText(c[7], t.genre || '');
    const rating = String(t.rating || 0);
    if (c[8].dataset.r !== rating) c[8].dataset.r = rating;
    setText(c[9], t.playCount ? String(t.playCount) : '');
    setText(c[10], fmtDate(t.addedAt));
    setText(c[11], t.comment || '');
    setClass(r.el, 'is-odd', idx & 1);   // stripe by list index, not pool slot, so stripes scroll with rows
    setClass(r.el, 'is-sel', t.id === selected);
    setClass(r.el, 'is-analyzing', !t.analyzed && !t.analysisError && !t.unplayable && !t.fileMissing);
    setClass(r.el, 'is-played', t.playCount > 0);
    const deck = onDeck.indexOf(t.id);
    setClass(r.el, 'on-deck', deck >= 0);
    if (deck >= 0) r.el.style.setProperty('--deck', `var(--deck-${deck + 1})`);
    r.el.style.setProperty('--tc', t.color || 'transparent');
    if (r.el.hidden) r.el.hidden = false;
  }

  function renderRows() {
    rowsDirty = false;
    const vh = scroller.clientHeight;
    const need = Math.ceil(vh / ROW_H) + OVERSCAN * 2;
    while (pool.length < need) makeRow();
    const first = Math.max(0, Math.floor(scroller.scrollTop / ROW_H) - OVERSCAN);
    for (let j = 0; j < pool.length; j++) {
      const idx = first + j, r = pool[j];
      if (j < need && idx < rows.length) fillRow(r, rows[idx], idx);
      else if (!r.el.hidden) { r.el.hidden = true; r.id = null; }
    }
  }

  function computeRows() {
    dataDirty = false;
    let list = viewTracks(view, query);
    if (sort && SORT_VALUE[sort.key]) {
      const f = SORT_VALUE[sort.key], d = sort.dir;
      const keyed = list.map(t => [f(t), t]);
      keyed.sort((a, b) => {
        const x = a[0], y = b[0];
        if (x == null || x === '') return y == null || y === '' ? 0 : 1;   // blanks last either way
        if (y == null || y === '') return -1;
        return (typeof x === 'string' ? collator.compare(x, y) : x - y) * d;
      });
      list = keyed.map(k => k[1]);
    }
    rows = list;
    body.style.height = `${rows.length * ROW_H}px`;
    scroller.setAttribute('aria-rowcount', rows.length);
    renderHead();
    const n = rows.length;
    setText(count, `${n} track${n === 1 ? '' : 's'}`);
    setText(title, viewTitle());
    renderEmpty();
    rowsDirty = true;
    if (selected && !library.get(selected)) select(null);
  }

  function viewTitle() {
    if (view.startsWith('crate:')) return library.crates().find(c => c.id === view.slice(6))?.name || 'Crate';
    return VIEWS.find(v => v.id === view)?.label || '';
  }

  function renderEmpty() {
    const total = library.tracks().length;
    let msg = null;
    if (rows.length) msg = null;
    else if (query) msg = [`Nothing matches "${query}".`, 'Search looks at title, artist, album, genre, comment, BPM ("128") and key ("8A").'];
    else if (!total) msg = ['Your library is empty.', 'Drop audio files anywhere on this panel, or press Add music. Tracks are analysed for BPM and key in the background.'];
    else if (view === 'demo') msg = ['The demo crate is empty.', 'The bundled demo tracks could not be loaded.'];
    else if (view === 'studio') msg = ['No studio beats yet.', 'Make a beat in the STUDIO view and use Send to DJ: it lands here.'];
    else if (view === 'history') msg = ['Nothing played yet.', 'Tracks you play on any deck show up here, newest first.'];
    else if (view === 'prepare') msg = ['The prepare list is empty.', 'Drag tracks onto Prepare in the sidebar (or right-click → Add to Prepare) to line up your next picks.'];
    else msg = ['This crate is empty.', 'Drag tracks onto the crate in the sidebar, or right-click a track → Add to crate.'];
    empty.hidden = !msg;
    if (msg) empty.replaceChildren(h('strong', null, msg[0]), h('span', null, msg[1]));
  }

  // ---------------- selection, loading
  function select(id, { scroll = false } = {}) {
    if (selected === id) return;
    selected = id;
    rowsDirty = true;
    renderInfo();
    bus.emit('library:select', { trackId: id });
    if (scroll && id) ensureVisible(rows.findIndex(t => t.id === id));
  }
  function ensureVisible(i) {
    if (i < 0) return;
    const top = i * ROW_H, visH = scroller.clientHeight - HEAD_H;
    if (top < scroller.scrollTop) scroller.scrollTop = top;
    else if (top + ROW_H > scroller.scrollTop + visH) scroller.scrollTop = top + ROW_H - visH;
  }
  function moveSelection(delta) {
    if (dataDirty) computeRows();
    if (!rows.length) return;
    const i = rows.findIndex(t => t.id === selected);
    const j = i < 0 ? (delta > 0 ? 0 : rows.length - 1) : clamp(i + delta, 0, rows.length - 1);
    select(rows[j].id, { scroll: true });
    ensureVisible(j);
  }
  const deckCount = () => (settings.get('deckCount') === 2 ? 2 : 4);
  const loadTo = (deck, trackId) => bus.emit('deck:load-request', { deck, trackId });
  function loadToFirstStopped(trackId) {
    const n = deckCount();
    for (let i = 0; i < n; i++) if (!engine.decks[i].state.playing) { loadTo(i, trackId); return; }
    toast('Every deck is playing. Pause one first, or right-click the track and pick a deck.', 'warn');
  }

  // ---------------- row interaction
  const rowFromEvent = e => { const el = e.target.closest('.br-row'); return el ? pool.find(r => r.el === el) : null; };
  body.addEventListener('pointerdown', e => {
    const r = rowFromEvent(e);
    if (!r || e.button > 2) return;
    const star = e.target.closest('[data-star]');
    if (star && e.button === 0) {
      const t = library.get(r.id), n = Number(star.dataset.star);
      library.updateTrack(r.id, { rating: t?.rating === n ? 0 : n });
    }
    select(r.id);
  });
  body.addEventListener('dblclick', e => { const r = rowFromEvent(e); if (r && !e.target.closest('[data-star]')) loadToFirstStopped(r.id); });
  body.addEventListener('contextmenu', e => {
    const r = rowFromEvent(e);
    if (!r) return;
    e.preventDefault();
    select(r.id);
    showMenu(rowMenu(r.id), e.clientX, e.clientY);
  });
  body.addEventListener('dragstart', e => {
    const r = rowFromEvent(e);
    if (!r) return;
    const t = library.get(r.id);
    e.dataTransfer.setData(TRACK_MIME, r.id);
    e.dataTransfer.setData('text/plain', [t?.artist, t?.title].filter(Boolean).join(' - '));
    e.dataTransfer.effectAllowed = 'copy';
    select(r.id);
    document.body.classList.add('br-dragging');
  });
  body.addEventListener('dragend', () => { document.body.classList.remove('br-dragging'); clearDeckDrop(); });

  scroller.addEventListener('scroll', () => { rowsDirty = true; closeMenu(); }, { passive: true });
  scroller.addEventListener('keydown', e => {
    const page = Math.max(1, Math.floor((scroller.clientHeight - HEAD_H) / ROW_H) - 1);
    const d = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page, Home: -1e9, End: 1e9 }[e.key];
    if (d) { e.preventDefault(); e.stopPropagation(); moveSelection(d); return; }
    if (e.key === 'Enter' && selected) { e.preventDefault(); e.stopPropagation(); loadToFirstStopped(selected); }
    else if ((e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) && selected) {
      e.preventDefault(); e.stopPropagation();
      const i = rows.findIndex(t => t.id === selected), rr = scroller.getBoundingClientRect();
      showMenu(rowMenu(selected), rr.left + 80, rr.top + HEAD_H + (i * ROW_H - scroller.scrollTop) + ROW_H);
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && selected) { e.preventDefault(); e.stopPropagation(); removeTrack(selected); }
  });

  function rowMenu(id) {
    const t = library.get(id);
    const n = deckCount();
    const crates = library.crates();
    const inCrate = view.startsWith('crate:') ? view.slice(6) : null;
    return [
      ...[0, 1, 2, 3].slice(0, n).map(d => ({ label: `Load to Deck ${d + 1}`, hint: engine.decks[d].state.playing ? 'playing' : '', action: () => loadTo(d, id) })),
      '-',
      { label: 'Add to crate', sub: [...crates.map(c => ({ label: c.name, disabled: c.trackIds.includes(id), action: () => addToCrate(c.id, id) })),
        ...(crates.length ? ['-'] : []), { label: 'New crate…', action: () => newCrate(id) }] },
      inCrate ? { label: 'Remove from this crate', action: () => library.removeFromCrate(inCrate, [id]) } : null,
      prepare.includes(id) ? { label: 'Remove from Prepare', action: () => removeFromPrepare(id) } : { label: 'Add to Prepare', action: () => addToPrepare(id) },
      '-',
      { label: 'Edit tags…', action: () => editTags(id) },
      { swatches: [{ color: null, title: 'No colour', action: () => library.updateTrack(id, { color: null }) },
        ...HOTCUE_COLORS.map(c => ({ color: c, title: `Colour ${c}`, action: () => library.updateTrack(id, { color: c }) }))] },
      typeof library.reanalyze === 'function' ? { label: 'Re-analyse', disabled: !t || t.fileMissing, action: () => reanalyse(id) } : null,
      '-',
      { label: 'Remove from library…', danger: true, action: () => removeTrack(id) },
    ].filter(Boolean);
  }

  async function removeTrack(id) {
    const t = library.get(id);
    if (!t) return;
    const deck = onDeck.indexOf(id);
    const extra = deck >= 0 ? ` It stays loaded on deck ${deck + 1} until you load something else.` : '';
    if (!await confirmBox('Remove track', `Remove "${t.title || t.fileName}" from your library? Cues and analysis for it are deleted too.${extra}`, 'Remove')) return;
    await library.removeTrack(id);
    if (prepare.includes(id)) removeFromPrepare(id);
  }

  async function reanalyse(id) {
    try { await library.reanalyze(id); } catch (err) { toast(`Analysis failed: ${err?.message || err}`, 'error'); }
  }

  function editTags(id) {
    const t = library.get(id);
    if (!t) return;
    const field = (label, name, value, attrs = {}) => {
      const input = attrs.multiline
        ? h('textarea', { class: 'br-input', name, rows: 3, maxlength: 500 }, value ?? '')
        : h('input', { class: 'br-input', name, type: attrs.type || 'text', value: value ?? '', maxlength: 200, spellcheck: 'false', ...attrs.extra });
      return h('label', { class: `br-field${attrs.wide ? ' wide' : ''}` }, h('span', null, label), input);
    };
    const form = h('div', { class: 'br-tagform' },
      field('Title', 'title', t.title, { wide: true }),
      field('Artist', 'artist', t.artist, { wide: true }),
      field('Album', 'album', t.album),
      field('Label', 'label', t.label),
      field('Genre', 'genre', t.genre),
      field('Year', 'year', t.year, { extra: { inputmode: 'numeric', pattern: '\\d{0,4}', title: 'Four-digit year' } }),
      field('BPM', 'bpm', t.bpm ? t.bpm.toFixed(2).replace(/\.?0+$/, '') : '', { extra: { inputmode: 'decimal', title: '40 to 250' } }),
      field('Key', 'key', t.key?.camelot || '', { extra: { placeholder: '8A or Am', title: 'Camelot (8A) or musical (Am, F# maj) key' } }),
      field('Comment', 'comment', t.comment, { wide: true, multiline: true }),
    );
    const val = n => form.querySelector(`[name="${n}"]`).value.trim();
    return dialog({ title: 'Edit tags', okLabel: 'Save', body: form, onOk: async () => {
      const bpm = val('bpm') ? Number(val('bpm').replace(',', '.')) : null;
      if (bpm != null && !(bpm >= 40 && bpm <= 250)) { toast('BPM must be between 40 and 250.', 'warn'); return false; }
      const key = val('key') ? parseKey(val('key')) : null;
      if (val('key') && !key) { toast('Key must look like 8A, 11B, Am or F# maj.', 'warn'); return false; }
      const patch = { title: val('title'), artist: val('artist'), album: val('album'), label: val('label'), genre: val('genre'),
        year: val('year'), comment: val('comment') };
      if (bpm != null && Math.abs(bpm - (t.bpm || 0)) > 0.005) patch.bpm = bpm;
      if ((key?.camelot || '') !== (t.key?.camelot || '')) patch.key = key;
      await library.updateTrack(id, patch);
    } });
  }

  // ---------------- info pane
  const info = h('aside', { class: 'br-info', 'aria-label': 'Track info' });
  function renderInfo() {
    const t = selected && library.get(selected);
    if (!t) {
      info.replaceChildren(h('div', { class: 'br-info-empty' }, 'Pick a track to see its details here. Double-click it, or press Enter, to load it onto the first stopped deck.'));
      return;
    }
    const art = t.artworkUrl ? h('img', { class: 'br-info-art', src: t.artworkUrl, alt: '' })
      : h('div', { class: 'br-info-art none', style: { cssText: `--tc: ${t.color || 'var(--bg-3)'}` } }, (t.title || t.fileName || '?').trim().charAt(0).toUpperCase());
    const row = (k, v) => (v ? [h('dt', null, k), h('dd', null, v)] : null);
    const n = deckCount();
    info.replaceChildren(
      art,
      h('div', { class: 'br-info-title', title: t.title || t.fileName || '' }, t.title || t.fileName || 'Untitled'),
      h('div', { class: 'br-info-artist' }, t.artist || 'Unknown artist'),
      h('div', { class: 'br-info-big num' },
        h('span', null, h('small', null, 'BPM'), t.bpm ? t.bpm.toFixed(1) : '—'),
        h('span', { class: compat.has(t.key?.camelot) ? 'key-match' : '' }, h('small', null, 'Key'), keyLabel(t.key) || '—'),
        h('span', null, h('small', null, 'Time'), t.duration ? fmtTime(t.duration, false) : '—')),
      h('dl', { class: 'br-info-tags' },
        row('Album', t.album), row('Genre', t.genre), row('Year', t.year ? String(t.year) : ''), row('Label', t.label),
        row('Rating', t.rating ? '★'.repeat(t.rating) : ''), row('Plays', String(t.playCount || 0)),
        row('Last played', t.lastPlayed ? `${fmtDate(t.lastPlayed)} ${new Date(t.lastPlayed).toTimeString().slice(0, 5)}` : ''),
        row('Added', fmtDate(t.addedAt)), row('Gain', t.gainDb != null ? `${t.gainDb > 0 ? '+' : ''}${Number(t.gainDb).toFixed(1)} dB` : ''),
        row('File', [t.fileName, fmtSize(t.fileSize)].filter(Boolean).join(' · ')), row('Comment', t.comment)),
      h('div', { class: 'br-info-actions' },
        ...[0, 1, 2, 3].slice(0, n).map(d => h('button', { type: 'button', class: 'ctl-btn br-load', style: { cssText: `--lit: var(--deck-${d + 1})` },
          title: `Load to deck ${d + 1}`, onclick: () => loadTo(d, t.id) }, `Deck ${d + 1}`)),
        h('button', { type: 'button', class: 'ctl-btn', onclick: () => editTags(t.id) }, 'Edit')),
    );
  }

  // ---------------- file import (button + drop anywhere on the browser)
  async function importFiles(files) {
    const audio = files.filter(isAudio);
    if (!audio.length) { if (files.length) toast('Those files are not audio. Afterhours reads MP3, WAV, FLAC, OGG, M4A and AIFF.', 'warn'); return; }
    importing += audio.length;
    renderStatus();
    try {
      const added = await library.addFiles(audio);
      const n = added?.length ?? 0, skipped = audio.length - n;
      toast(n ? `Added ${n} track${n === 1 ? '' : 's'}${skipped ? ` (${skipped} already in the library)` : ''}` : 'Those tracks are already in your library', n ? 'ok' : 'info');
      if (added?.[0]) { if (view !== 'collection' && !view.startsWith('crate:')) setView('collection'); select(added[0].id, { scroll: true }); }
    } catch (err) {
      toast(`Import failed: ${err?.message || err}`, 'error');
    } finally {
      importing -= audio.length;
      renderStatus();
    }
  }
  const dropHint = h('div', { class: 'br-dropzone', hidden: true }, h('span', null, 'Drop to add to your library'));
  let dragDepth = 0;
  const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
  root.addEventListener('dragenter', e => { if (hasFiles(e)) { dragDepth++; dropHint.hidden = false; } });
  root.addEventListener('dragleave', e => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; dropHint.hidden = true; } });
  root.addEventListener('dragover', e => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  root.addEventListener('drop', e => {
    dragDepth = 0; dropHint.hidden = true;
    if (!hasFiles(e)) return;
    e.preventDefault(); e.stopPropagation();
    importFiles([...e.dataTransfer.files]);
  });

  function renderStatus() {
    const pending = library.tracks().reduce((n, t) => n + (t.analyzed ? 0 : 1), 0);
    const parts = [];
    if (importing) parts.push(`Importing ${importing} file${importing === 1 ? '' : 's'}`);
    if (pending) parts.push(`Analysing ${pending}`);
    setText(status, parts.join(' · '));
    setClass(status, 'is-busy', parts.length > 0);
  }

  // ---------------- row drag onto decks / waveform lanes (any element with data-deck)
  let deckDrop = null;
  function clearDeckDrop() { deckDrop?.classList.remove('br-droptarget'); deckDrop = null; }
  const onDocDragOver = e => {
    if (!e.dataTransfer?.types.includes(TRACK_MIME)) return;
    // a deck panel that accepts drops itself (and highlights) has already called preventDefault
    const el = e.defaultPrevented ? null : e.target.closest?.('[data-deck]');
    if (el !== deckDrop) { clearDeckDrop(); if (el) { deckDrop = el; el.classList.add('br-droptarget'); } }
    if (el) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }
  };
  const onDocDrop = e => {
    if (!e.dataTransfer?.types.includes(TRACK_MIME)) return;
    const el = e.target.closest?.('[data-deck]');
    clearDeckDrop();
    if (!el || e.defaultPrevented) return;    // a deck panel that handles the drop itself wins
    e.preventDefault();
    loadTo(Number(el.dataset.deck), e.dataTransfer.getData(TRACK_MIME));
  };
  document.addEventListener('dragover', onDocDragOver);
  document.addEventListener('drop', onDocDrop);

  // Ctrl/Cmd+F focuses search unless the app's keyboard map already handled it.
  const onKey = e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && !e.defaultPrevented && root.offsetParent !== null) {
      e.preventDefault(); focusSearch();
    }
  };
  document.addEventListener('keydown', onKey);

  function focusSearch() { search.focus(); search.select(); }

  function setView(v) {
    if (v === view) return;
    view = v;
    renderTree();
    dataDirty = true;
    scroller.scrollTop = 0;
  }

  // ---------------- assemble
  root.replaceChildren(
    tree,
    h('div', { class: 'br-main' },
      h('div', { class: 'br-toolbar' }, title, h('div', { class: 'br-searchwrap' }, search), count, status, h('span', { class: 'br-spacer' }), addBtn.el, fileInput),
      scroller),
    info,
    dropHint,
  );
  applyCols();
  renderTree();
  renderInfo();
  renderStatus();

  const refreshTree = debounce(renderTree, 120);
  const offs = [
    bus.on('library:changed', () => { dataDirty = true; refreshTree(); renderStatus(); if (selected) renderInfo(); }),
    bus.on('library:analyzed', ({ trackId } = {}) => { dataDirty = true; renderStatus(); if (trackId === selected) renderInfo(); }),
    bus.on('deck:played', () => { if (view === 'history') dataDirty = true; refreshTree(); }),
    settings.on('keyNotation', () => { rowsDirty = true; renderInfo(); }),
    settings.on('deckCount', () => renderInfo()),
  ];
  new ResizeObserver(() => { rowsDirty = true; }).observe(scroller);

  // Per frame: watch the master key and which tracks sit on decks (both change row
  // styling), then redraw only what is dirty.
  const offFrame = onFrame(() => {
    if (root.offsetParent === null) return;
    const mt = engine.masterTempo();
    const cam = mt ? engine.decks[mt.deck].state.key?.camelot || null : null;
    if (cam !== masterCam) {
      masterCam = cam;
      compat = new Set(cam && typeof library.compatibleKeys === 'function' ? library.compatibleKeys(cam) : []);
      rowsDirty = true;
    }
    for (let d = 0; d < 4; d++) {
      const s = engine.decks[d].state, id = s.loaded ? s.trackId || '' : '';
      if (onDeck[d] !== id) { onDeck[d] = id; rowsDirty = true; }
    }
    if (dataDirty) computeRows();
    if (rowsDirty) renderRows();
  });

  return {
    focusSearch,
    moveSelection,
    selectedId: () => selected,
    destroy() {
      offFrame(); offs.forEach(f => f());
      document.removeEventListener('dragover', onDocDragOver);
      document.removeEventListener('drop', onDocDrop);
      document.removeEventListener('keydown', onKey);
      root.replaceChildren();
    },
  };
}
