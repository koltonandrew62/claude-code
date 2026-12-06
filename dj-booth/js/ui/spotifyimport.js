// "Import Spotify playlist" dialog (track LIST only; see js/analysis/spotify.js).
// openSpotifyImport(library) -> Promise (resolves when closed). Uses the browser's dialog classes
// (.br-dlg / .cl-dlg) plus .sp-* rules in css/collect.css.

import { h } from '../core/util.js';
import { toast } from '../core/bus.js';
import { importSpotifyPlaylist, storeLinks, entryLabel, nameFromFile } from '../analysis/spotify.js';

const overlayRoot = () => document.getElementById('overlays') || document.body;

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* blocked in some frames */ }
  try {
    const ta = h('textarea', { class: 'sp-copybuf', readonly: true }); ta.value = text; document.body.append(ta);
    ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok;
  } catch { return false; }
}

export function openSpotifyImport(library) {
  return new Promise(resolve => {
    const prevFocus = document.activeElement;
    const fileInput = h('input', { type: 'file', accept: '.csv,.txt,.tsv,text/csv,text/plain', hidden: true });
    const nameIn = h('input', { type: 'text', class: 'sp-name', placeholder: 'Playlist name (becomes the crate name)', maxlength: '60', 'aria-label': 'Playlist name' });
    const paste = h('textarea', { class: 'sp-paste', rows: '7', spellcheck: 'false', 'aria-label': 'Paste tracks',
      placeholder: 'Paste one track per line, like:\nFisher - Losing It\nDaft Punk - One More Time' });
    const pick = h('button', { type: 'button', class: 'ctl-btn sp-pick' }, 'Choose CSV file…');
    const fileName = h('span', { class: 'sp-file' });
    const go = h('button', { type: 'button', class: 'ctl-btn sp-go' }, 'Find in my library');
    const out = h('div', { class: 'sp-out', 'aria-live': 'polite' });
    let fileText = '';
    pick.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const f = fileInput.files[0]; fileInput.value = '';
      if (!f) return;
      if (f.size > 8e6) { out.replaceChildren(h('p', { class: 'sp-warn' }, 'That file is too big for a playlist export.')); return; }
      fileText = await f.text(); fileName.textContent = f.name;
      if (!nameIn.value.trim()) nameIn.value = nameFromFile(f.name);
    });
    paste.addEventListener('input', () => { if (paste.value.trim()) { fileText = ''; fileName.textContent = ''; } });

    go.addEventListener('click', async () => {
      const text = fileText || paste.value;
      if (!text.trim()) { out.replaceChildren(h('p', { class: 'sp-warn' }, 'Choose an exported CSV file or paste a list of tracks first.')); return; }
      go.disabled = true;
      try {
        const r = await importSpotifyPlaylist(library, text, { name: nameIn.value.trim() || 'Spotify playlist' });
        render(r);
      } catch (e) {
        out.replaceChildren(h('p', { class: 'sp-warn' }, `Could not read that list: ${e?.message || e}`));
      }
      go.disabled = false;
    });

    function render(r) {
      const nodes = [];
      if (r.links && !r.total) {
        nodes.push(h('p', { class: 'sp-warn' }, 'Those are Spotify links. A link only points at Spotify, so the page can\'t read the songs from it. ' +
          'Export the playlist as a CSV instead (free tools such as Exportify do it in one click), then choose that file here.'));
        out.replaceChildren(...nodes); return;
      }
      if (r.links) nodes.push(h('p', { class: 'sp-warn' }, `${r.links} Spotify link${r.links > 1 ? 's were' : ' was'} skipped: links can't be read, use a CSV export for those.`));
      if (!r.total) { nodes.push(h('p', { class: 'sp-warn' }, 'No tracks found in that list.')); out.replaceChildren(...nodes); return; }
      nodes.push(h('p', { class: 'sp-sum' }, h('strong', null, `${r.matched.length} of ${r.total}`), ' tracks are in your library',
        r.crateId ? ` and are now in the crate "${r.name}".` : '.'));
      if (r.matched.length) {
        nodes.push(h('details', { class: 'sp-found' }, h('summary', null, `Found (${r.matched.length})`),
          h('ul', null, r.matched.slice(0, 500).map(m => h('li', null, entryLabel(m.entry), h('span', { class: 'sp-arrow' }, ' → '), `${m.track.artist ? m.track.artist + ' - ' : ''}${m.track.title}`)))));
      }
      if (r.missing.length) {
        const list = r.missing.map(entryLabel).join('\n');
        const copy = h('button', { type: 'button', class: 'ctl-btn sp-copy' }, 'Copy list');
        copy.addEventListener('click', async () => { toast(await copyText(list) ? 'Missing tracks copied' : 'Copy is blocked here: select the list and copy it by hand', 'info'); });
        nodes.push(h('div', { class: 'sp-misshead' }, h('h4', null, `Missing (${r.missing.length})`), copy),
          h('p', { class: 'sp-note' }, 'Buy or download these as files, add them with Add music / Add folder, then import the list again.'),
          h('ul', { class: 'sp-missing' }, r.missing.slice(0, 500).map(e => h('li', null,
            h('span', { class: 'sp-track' }, entryLabel(e)),
            h('span', { class: 'sp-links' }, storeLinks(e).map(l => h('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer' }, l.name)))))));
      }
      out.replaceChildren(...nodes);
    }

    const close = h('button', { type: 'button', class: 'ctl-btn br-dlg-ok' }, 'Close');
    const body = h('div', { class: 'sp-body' },
      h('p', { class: 'sp-intro' }, 'Spotify songs can\'t be loaded into a DJ app: they only play inside apps Spotify licenses, and this page can\'t reach Spotify. ' +
        'What you can bring is the track list: export your playlist as a CSV (for example with the free Exportify site), or paste "Artist - Title" lines. ' +
        'Afterhours finds the songs you already own, puts them in a crate, and lists the rest with links to legal stores.'),
      h('div', { class: 'sp-row' }, pick, fileName, fileInput), paste, h('div', { class: 'sp-row' }, nameIn, go), out);
    const box = h('div', { class: 'br-dlg cl-dlg sp-dlg', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Import Spotify playlist' },
      h('div', { class: 'br-dlg-title' }, 'Import Spotify playlist'), h('div', { class: 'br-dlg-body' }, body), h('div', { class: 'br-dlg-actions' }, close));
    const back = h('div', { class: 'br-dlg-back' }, box);
    const done = () => { back.remove(); prevFocus?.focus?.(); resolve(); };
    close.addEventListener('click', done);
    back.addEventListener('pointerdown', e => { if (e.target === back) done(); });
    box.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); done(); } e.stopPropagation(); });
    overlayRoot().append(back);
    paste.focus();
  });
}
