// Desktop app bridge: when Afterhours is installed as a desktop app from the Claude desktop app, the
// `desktop` capability gives the page a file-system API (with the person's "full-access" permission).
// We use it for one thing: "Watch my Music folder" — scan a folder recursively, import audio that isn't
// in the library yet, and rescan on every launch. Everywhere else (a browser, the artifact panel, the
// mobile apps) desktopFs() resolves null and the feature stays hidden.
//
// Needs, published by the lead:
//   declare_capabilities: capabilities: { desktop: {} }
//   in index.html: <script type="application/json" id="claude-artifacts-manifest">{"permissions": ["full-access"]}</script>
//
// Read-only: this module only calls fs.readdir / fs.stat / fs.readFile. It never writes, moves or deletes.

import { AUDIO_EXT, isSystemJunk } from '../analysis/importer.js';

const FOLDER_KEY = 'afterhours.desktop.musicFolder.v1';
const DEFAULT_FOLDER = '~/Music';
const MAX_DEPTH = 24, MAX_FILES = 50000, BATCH = 8;
const MIME = { mp3: 'audio/mpeg', wav: 'audio/wav', wave: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg',
  flac: 'audio/flac', m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', aif: 'audio/aiff', aiff: 'audio/aiff', aifc: 'audio/aiff', webm: 'audio/webm', caf: 'audio/x-caf' };

let desktopP = null;
/** The desktop namespace (or null). Never throws; gives up after 10 s like the platform does. */
export function desktopApi() {
  if (desktopP) return desktopP;
  desktopP = (async () => {
    try {
      const use = globalThis.claude?.use;
      if (typeof use !== 'function') return null;
      const timeout = new Promise(res => setTimeout(() => res(null), 10000));
      return (await Promise.race([use.call(globalThis.claude, 'desktop'), timeout])) || null;
    } catch (e) { return null; }
  })();
  return desktopP;
}

/** The desktop capability's fs API when running as the installed desktop app, else null. */
export async function desktopFs() {
  const d = await desktopApi();
  return d?.fs || null;
}

/** 'granted' | 'prompt' | 'denied' | 'unavailable' for the full-access permission (never asks). */
export async function fsPermission() {
  const d = await desktopApi();
  try { return d?.permissions ? await d.permissions.state('full-access') : 'unavailable'; } catch (e) { return 'unavailable'; }
}

const local = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } },
};
/** {path, enabled, lastScan} of the watched folder. */
export const watchedFolder = () => Object.assign({ path: DEFAULT_FOLDER, enabled: false, lastScan: 0 }, local.get(FOLDER_KEY, {}));
export function setWatchedFolder(patch) { const v = { ...watchedFolder(), ...patch }; v.path = String(v.path || DEFAULT_FOLDER).slice(0, 1024); local.set(FOLDER_KEY, v); return v; }

const join = (dir, name) => (dir.endsWith('/') || dir.endsWith('\\') ? dir + name : `${dir}/${name}`);
const ext = name => (/\.([a-z0-9]+)$/i.exec(name) || [])[1]?.toLowerCase() || '';

/**
 * Scan `folder` recursively and import new audio into the library (via library.addFolder, so content
 * duplicates are still caught). Files whose path and size match a library track are skipped without
 * being read. onProgress({scanned, found, known, imported, duplicates, unsupported, failed, current, done}).
 */
export async function scanMusicFolder(library, folder = watchedFolder().path, { onProgress = null, signal = null } = {}) {
  const fs = await desktopFs();
  if (!fs) throw new Error('The Music folder can only be watched in the installed desktop app.');
  const st = { scanned: 0, found: 0, known: 0, imported: 0, duplicates: 0, unsupported: 0, failed: [], current: '', done: false, cancelled: false, truncated: false };
  const report = () => { try { onProgress?.(st); } catch (e) { /* UI */ } };
  const known = new Map();
  for (const t of library.tracks()) if (t.path) known.set(t.path, t.fileSize);
  const todo = [];
  const walk = async (dir, depth) => {
    if (signal?.aborted || st.truncated || depth > MAX_DEPTH) return;
    let entries;
    try { entries = await fs.readdir(dir); }
    catch (e) { if (depth === 0) throw new Error(`Can't open ${dir}: ${e?.message || e}`); st.failed.push({ path: dir, reason: String(e?.message || e).slice(0, 160) }); return; }
    entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    for (const en of entries) {
      if (signal?.aborted) return;
      if (isSystemJunk(en.name) || en.isSymbolicLink) continue;
      const p = join(dir, en.name);
      if (en.isDirectory) { await walk(p, depth + 1); continue; }
      if (!en.isFile) continue;
      if (++st.scanned > MAX_FILES) { st.truncated = true; return; }
      if (!AUDIO_EXT.test(en.name)) continue;
      st.found++;
      todo.push(p);
      if (st.found % 100 === 0) { st.current = dir; report(); }
    }
  };
  st.current = folder; report();
  await walk(folder, 0);
  for (let i = 0; i < todo.length && !signal?.aborted; i += BATCH) {
    const items = [];
    for (const p of todo.slice(i, i + BATCH)) {
      try {
        const s = await fs.stat(p);
        if (known.has(p) && known.get(p) === s.size) { st.known++; continue; }
        const name = p.split(/[\\/]/).pop();
        const bytes = await fs.readFile(p);
        items.push({ file: new File([bytes], name, { type: MIME[ext(name)] || '', lastModified: s.mtimeMs || Date.now() }), path: p });
      } catch (e) { st.failed.push({ path: p, reason: String(e?.message || e).slice(0, 160) }); }
    }
    st.current = todo[Math.min(i + BATCH, todo.length) - 1] || ''; report();
    if (!items.length) continue;
    const r = await library.addFolder(items, { signal });
    st.imported += r.imported; st.duplicates += r.duplicates; st.unsupported += r.unsupported;
    for (const f of r.failed) if (st.failed.length < 500) st.failed.push(f);
  }
  st.cancelled = !!signal?.aborted;
  st.current = ''; st.done = true;
  if (!st.cancelled) setWatchedFolder({ path: folder, lastScan: Date.now() });
  report();
  return st;
}
