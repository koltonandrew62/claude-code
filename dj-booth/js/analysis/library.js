// The track collection: IndexedDB-backed (falls back to memory), stores the audio files themselves so the
// library survives reloads, runs analysis in the background, and keeps crates and play history.
//
// Data safety:
// - Versioned schema with ordered migrations; open is retried; a newer tab upgrading the schema closes
//   this connection cleanly and the session carries on in memory.
// - Every write is one transaction with complete/error/abort handling. A full disk (QuotaExceededError)
//   keeps the track's metadata and analysis and flags the audio as not stored (fileMissing).
// - Track edits are batched and flushed on a short timer and on pagehide / visibilitychange.
// - Every record read back (or imported) is normalised; corrupt records are dropped, not fatal.
// - exportBackup()/importBackup() round-trip everything except the audio itself.

import { bus, toast } from '../core/bus.js';
import { fileId } from '../core/util.js';
import { readTags, artworkUrl, sniffAudio } from './metadata.js';
import { analyze } from './analyzer.js';
import { keyFromIndex } from './analysis-worker.js';
import { contentHash, classify, walkEntries, itemsFromFiles, baseName } from './importer.js';
import { parsePlaylistFile } from './playlists.js';
import { matchEntries } from './spotify.js';

const DB_NAME = 'afterhours';
const STORES = ['tracks', 'files', 'analysis', 'crates', 'meta'];
// MIGRATIONS[v] upgrades a database at version v to v + 1. Append only; never edit a shipped step.
const MIGRATIONS = [
  (db) => { for (const s of STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s); },
];
const DB_VERSION = MIGRATIONS.length;
const ANALYSIS_VERSION = 1;
const BACKGROUND_JOBS = 2;
const ANALYSIS_CACHE = 24;      // analysis objects kept in memory (waveforms are ~180 KB per 5 min)
const HISTORY_MAX = 500;
const FLUSH_MS = 250;
const MIN_FILE = 1024, MAX_FILE = 1536 << 20; // 1 KB .. 1.5 GB
const MAX_BACKUP = 32 << 20;
const BACKUP_KIND = 'afterhours-library-backup';

// ---------------------------------------------------------------- IndexedDB

const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

function openOnce() {
  return new Promise(resolve => {
    let settled = false;
    const finish = db => { if (!settled) { settled = true; resolve(db); } else if (db) db.close(); };
    const timer = setTimeout(() => finish(null), 4000); // some sandboxes leave open() pending forever
    try {
      const r = indexedDB.open(DB_NAME, DB_VERSION);
      r.onupgradeneeded = e => {
        try { for (let v = e.oldVersion; v < DB_VERSION; v++) MIGRATIONS[v](r.result, r.transaction); }
        catch (err) { console.warn('[library] migration failed', err); r.transaction.abort(); }
      };
      r.onsuccess = () => {
        clearTimeout(timer);
        const db = r.result;
        if (STORES.some(s => !db.objectStoreNames.contains(s))) { db.close(); finish(null); return; }
        finish(db);
      };
      r.onerror = e => { e.preventDefault?.(); clearTimeout(timer); finish(null); };
      r.onblocked = () => { /* an older tab holds the db open: wait for it (or the timeout) */ };
    } catch (e) { clearTimeout(timer); finish(null); }
  });
}
async function openDb() {
  if (typeof indexedDB === 'undefined' || !indexedDB) return null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const db = await openOnce();
    if (db) return db;
    await new Promise(r => setTimeout(r, 300));
  }
  return null;
}
const isQuota = e => !!e && (e.name === 'QuotaExceededError' || e.code === 22 || /quota/i.test(e.message || ''));

// ---------------------------------------------------------------- keys

const NOTE_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** Parse a key from a tag or index ("8A", "Am", "A minor", "F#", "Ebm", "C maj", or a key object). */
export function parseKey(s) {
  if (!s) return null;
  if (typeof s === 'object') return Number.isInteger(s.index) && s.index >= 0 && s.index < 24 ? keyFromIndex(s.index) : parseKey(s.camelot);
  const t = String(s).trim().slice(0, 16);
  let m = /^(1[0-2]|0?[1-9])\s*([ABab])$/.exec(t);
  if (m) {
    const num = +m[1], minor = m[2].toUpperCase() === 'A';
    const major = ((num - 8) * 7 % 12 + 12) % 12; // inverse of the Camelot formula
    return keyFromIndex(minor ? (major + 9) % 12 + 12 : major);
  }
  m = /^([A-Ga-g])\s*([#b♯♭]?)\s*(m(?:in(?:or)?)?|maj(?:or)?|major|minor)?$/i.exec(t.replace(/\s+/g, ' '));
  if (!m) return null;
  let pc = NOTE_PC[m[1].toUpperCase()];
  if (m[2] === '#' || m[2] === '♯') pc++;
  else if (m[2] === 'b' || m[2] === '♭') pc--;
  const q = (m[3] || '').toLowerCase();
  const minor = q.startsWith('m') && !q.startsWith('maj');
  return keyFromIndex(((pc % 12) + 12) % 12 + (minor ? 12 : 0));
}

const camelotParts = c => { const m = /^(\d{1,2})([AB])$/i.exec(c || ''); return m ? [+m[1], m[2].toUpperCase()] : null; };

// ---------------------------------------------------------------- record normalisation (untrusted input)

const str = (v, max = 1024) => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, max) : '');
const num = (v, lo, hi, dflt = 0) => { const x = +v; return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : dflt; };
const optNum = (v, lo, hi) => (v == null || !Number.isFinite(+v) ? null : num(v, lo, hi));
const color = v => (typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v) ? v : null);
const SOURCES = ['file', 'demo', 'studio', 'generated'];

function normCues(v) {
  const out = Array(8).fill(null);
  if (!Array.isArray(v)) return out;
  for (let i = 0; i < 8; i++) {
    const c = v[i];
    if (c && typeof c === 'object' && Number.isFinite(+c.time) && +c.time >= 0) {
      out[i] = { time: num(c.time, 0, 86400), color: color(c.color), label: str(c.label, 64) };
    }
  }
  return out;
}
function normLoops(v) {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 64).filter(l => l && Number.isFinite(+l.in) && Number.isFinite(+l.out) && +l.out > +l.in && +l.in >= 0)
    .map(l => ({ in: num(l.in, 0, 86400), out: num(l.out, 0, 86400), label: str(l.label, 64) }));
}

/** A clean Track from anything (stored record, backup entry). Returns null when it can't be a track. */
function normalizeTrack(r) {
  if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !r.id || r.id.length > 128) return null;
  return {
    id: r.id, title: str(r.title) || 'Untitled', artist: str(r.artist), album: str(r.album), genre: str(r.genre),
    year: str(r.year, 16), comment: str(r.comment, 4096), label: str(r.label), rating: Math.round(num(r.rating, 0, 5)),
    color: color(r.color), artworkUrl: null, fileName: str(r.fileName, 512), fileSize: num(r.fileSize, 0, 1e12),
    mime: str(r.mime, 128), addedAt: num(r.addedAt, 0, 1e15, Date.now()), lastPlayed: optNum(r.lastPlayed, 0, 1e15),
    playCount: Math.round(num(r.playCount, 0, 1e9)), source: SOURCES.includes(r.source) ? r.source : 'file',
    duration: num(r.duration, 0, 86400), bpm: num(r.bpm, 0, 400), key: parseKey(r.key), gainDb: num(r.gainDb, -24, 24),
    analyzed: !!r.analyzed, cuePoint: optNum(r.cuePoint, 0, 86400), cues: normCues(r.cues), loops: normLoops(r.loops),
    unplayable: !!r.unplayable, fileMissing: !!r.fileMissing, analysisError: r.analysisError ? str(r.analysisError, 200) : null,
    contentHash: /^[0-9a-z]{1,12}-[0-9a-f]{16}$/.test(r.contentHash || '') ? r.contentHash : null,  // see importer.js
    path: str(r.path, 2048),          // where the file came from (folder-relative, or absolute for a watched folder)
  };
}
const USER_FIELDS = ['title', 'artist', 'album', 'genre', 'year', 'comment', 'label', 'rating', 'color', 'cuePoint', 'cues', 'loops'];

function normCrates(v) {
  if (!Array.isArray(v)) return [];
  return v.filter(c => c && typeof c.id === 'string' && c.id.length <= 128).slice(0, 1000).map(c => ({
    id: c.id, name: str(c.name, 128) || 'Crate',
    trackIds: [...new Set(Array.isArray(c.trackIds) ? c.trackIds.filter(x => typeof x === 'string') : [])],
  }));
}
function normHistory(v) {
  if (!Array.isArray(v)) return [];
  return v.filter(h => h && typeof h.trackId === 'string' && Number.isFinite(+h.at))
    .map(h => ({ trackId: h.trackId, deck: Math.round(num(h.deck, 0, 3)), at: +h.at })).slice(-HISTORY_MAX);
}
const isAnalysis = a => a && a.version === ANALYSIS_VERSION && a.wave && a.wave.peak instanceof Uint8Array &&
  a.wave.low instanceof Uint8Array && a.wave.mid instanceof Uint8Array && a.wave.high instanceof Uint8Array &&
  Number.isFinite(a.bpm) && Number.isFinite(a.beatOffset) && Number.isFinite(a.duration);

const strHash = s => {
  let x = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 0x01000193) >>> 0; }
  return x.toString(36);
};
const uid = p => p + Date.now().toString(36) + strHash(String(Math.random()));
const mb = n => `${Math.round(n / (1 << 20))} MB`;

// ---------------------------------------------------------------- library

export async function openLibrary() {
  let db = await openDb();
  if (!db) toast('Library storage is unavailable: tracks will be kept for this session only.', 'warn');
  try { navigator.storage?.persist?.().catch(() => {}); } catch (e) { /* not supported */ }

  const tracks = new Map();        // id -> Track (live objects; the UI reads them directly)
  const artBlobs = new Map();      // id -> artwork Blob (persisted with the track record)
  const files = new Map();         // id -> Blob (in-memory cache of the audio file)
  const analysisCache = new Map(); // id -> Analysis, LRU
  let crates = [];
  let history = [];
  let demoSeen = [];

  const lostStorage = why => {
    if (!db) return;
    try { db.close(); } catch (e) { /* already closed */ }
    db = null;
    toast(why, 'warn');
  };
  if (db) {
    db.onversionchange = () => lostStorage('Afterhours was updated in another tab. Reload this tab to keep saving your library.');
    db.onclose = () => lostStorage('Library storage was closed by the browser. Changes stay for this session.');
  }

  // --- writes: one transaction per call, resolved only when it has committed
  let warned = false;
  const writeFailed = e => {
    console.warn('[library] storage write failed', e);
    if (!warned) { warned = true; toast('Could not save to library storage. Changes stay for this session.', 'warn'); }
  };
  /** ops: [[store, key, value | undefined (= delete)]]. Rejects with the transaction's error. */
  function write(ops) {
    if (!db) return Promise.resolve(false);
    return new Promise((resolve, reject) => {
      let tx;
      try {
        tx = db.transaction([...new Set(ops.map(o => o[0]))], 'readwrite');
        tx.oncomplete = () => resolve(true);
        tx.onerror = e => { e.preventDefault?.(); };   // reported once via onabort
        tx.onabort = () => reject(tx.error || new Error('transaction aborted'));
        for (const [store, key, value] of ops) {
          const os = tx.objectStore(store);
          if (value === undefined) os.delete(key); else os.put(value, key);
        }
        tx.commit?.(); // commit now rather than at the next task: matters for writes made during pagehide
      } catch (e) {
        try { tx?.abort(); } catch (e2) { /* already finished */ }
        reject(e);
      }
    });
  }
  const safeWrite = ops => write(ops).catch(e => { writeFailed(e); return false; });
  async function read(store, key) {
    if (!db) return undefined;
    try { return await req(db.transaction(store).objectStore(store).get(key)); }
    catch (e) { console.warn('[library] read failed', e); return undefined; }
  }

  const record = t => ({ ...t, artworkUrl: null, art: artBlobs.get(t.id) || null });
  const metaRecord = () => ({ history: history.slice(-HISTORY_MAX), demoSeen });
  const changed = () => bus.emit('library:changed', {});

  // --- batched track writes (flushed on a timer and when the page is hidden or unloaded)
  const dirty = new Set();
  let flushTimer = 0, flushWaiters = [];
  function flush() {
    clearTimeout(flushTimer); flushTimer = 0;
    const waiters = flushWaiters; flushWaiters = [];
    const ids = [...dirty]; dirty.clear();
    const ops = ids.filter(id => tracks.has(id)).map(id => ['tracks', id, record(tracks.get(id))]);
    const p = ops.length ? safeWrite(ops) : Promise.resolve(true);
    p.then(ok => waiters.forEach(w => w(ok)));
    return p;
  }
  function markDirty(id) {
    dirty.add(id);
    if (!flushTimer) flushTimer = setTimeout(flush, FLUSH_MS);
    return new Promise(res => flushWaiters.push(res));
  }
  const onHide = () => { if (dirty.size) flush(); };
  addEventListener('pagehide', onHide);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') onHide(); });

  // --- load persisted state; corrupt records are dropped one by one
  if (db) {
    try {
      const bad = [];
      await new Promise((resolve, reject) => {
        const r = db.transaction('tracks').objectStore('tracks').openCursor();
        r.onerror = () => reject(r.error);
        r.onsuccess = () => {
          const c = r.result;
          if (!c) { resolve(); return; }
          const t = normalizeTrack(c.value);
          if (!t || t.id !== c.key) bad.push(c.key);
          else {
            const art = c.value.art instanceof Blob && c.value.art.size <= 8 << 20 ? c.value.art : null;
            if (art) { artBlobs.set(t.id, art); t.artworkUrl = artworkUrl(art); }
            tracks.set(t.id, t);
          }
          c.continue();
        };
      });
      if (bad.length) {
        console.warn('[library] dropping corrupt track records', bad);
        safeWrite(bad.flatMap(k => [['tracks', k, undefined], ['analysis', k, undefined], ['files', k, undefined]]));
      }
      crates = normCrates(await read('crates', 'all'));
      const meta = (await read('meta', 'state')) || {};
      history = normHistory(meta.history);
      demoSeen = Array.isArray(meta.demoSeen) ? meta.demoSeen.filter(x => typeof x === 'string') : [];
    } catch (e) {
      console.warn('[library] could not read the stored library', e);
      lostStorage('The stored library could not be read. Starting with an empty library for this session.');
    }
  }
  {
    const sorted = [...tracks.values()].sort((a, b) => a.addedAt - b.addedAt);
    tracks.clear();
    for (const t of sorted) tracks.set(t.id, t);
  }

  // Content fingerprint -> track id, for duplicate detection across names and folders.
  const byHash = new Map();
  for (const t of tracks.values()) if (t.contentHash && !byHash.has(t.contentHash)) byHash.set(t.contentHash, t.id);

  const saveCrates = () => safeWrite([['crates', 'all', crates]]);
  const saveMeta = () => safeWrite([['meta', 'state', metaRecord()]]);

  // --- files and analysis
  async function getFile(id) {
    let blob = files.get(id);
    if (!blob) {
      blob = await read('files', id);
      if (blob instanceof Blob) files.set(id, blob); else blob = null;
    }
    return blob;
  }
  async function getAnalysis(id) {
    let a = analysisCache.get(id);
    if (!a) {
      a = await read('analysis', id);
      if (!isAnalysis(a)) return null;
    }
    analysisCache.delete(id); analysisCache.set(id, a); // LRU touch
    while (analysisCache.size > ANALYSIS_CACHE) analysisCache.delete(analysisCache.keys().next().value);
    return a;
  }
  const decode = async (blob, ctx) => (ctx || new OfflineAudioContext(1, 1, 44100)).decodeAudioData(await blob.arrayBuffer());

  function markUnplayable(t) {
    if (t.unplayable) return;
    t.unplayable = true;
    markDirty(t.id);
    toast(`"${t.title}" can't be played: this browser can't decode ${t.fileName || 'the file'}.`, 'error');
    changed();
  }

  async function analyzeBuffer(id, buffer, priority) {
    const t = tracks.get(id);
    const a = await analyze(buffer, { hintBpm: t && !t.analyzed ? t.bpm : 0, priority });
    if (!tracks.has(id)) return a; // removed meanwhile
    analysisCache.set(id, a);
    // A generated track's key is known exactly (the generator wrote it); detection can land a fifth away.
    const keep = t.source === 'generated' && t.key;
    Object.assign(t, { duration: a.duration, bpm: a.bpm || t.bpm, key: keep ? t.key : a.key || t.key, gainDb: a.gainDb, analyzed: true,
      analysisError: null, unplayable: false });
    await safeWrite([['analysis', id, a], ['tracks', id, record(t)]]);
    bus.emit('library:analyzed', { trackId: id });
    return a;
  }

  const inflight = new Map(); // id -> Promise<Analysis|null>
  /** Decode (unless given a buffer) and analyse. Never throws: failures are recorded on the track. */
  function runAnalysis(id, buffer, priority = !!buffer) {
    if (inflight.has(id)) return inflight.get(id);
    const p = (async () => {
      const t = tracks.get(id);
      if (!t) return null;
      let buf = buffer;
      if (!buf) {
        const blob = await getFile(id);
        if (!blob) return null;
        try { buf = await decode(blob); } catch (e) { markUnplayable(t); return null; }
      }
      try {
        return await analyzeBuffer(id, buf, priority);
      } catch (e) {
        console.warn('[library] analysis failed', id, e);
        t.analysisError = str(e && e.message || e, 200) || 'analysis failed';
        markDirty(id);
        toast(`Couldn't analyse "${t.title}" (${t.analysisError}). It still plays; BPM and key are unknown.`, 'warn');
        changed();
        return null;
      }
    })().finally(() => inflight.delete(id));
    inflight.set(id, p);
    return p;
  }

  // Background queue: decode + analyse, two at a time, oldest first.
  const backlog = [];
  let bgRunning = 0;
  function queueAnalysis(id) {
    if (!backlog.includes(id) && !inflight.has(id)) backlog.push(id);
    pumpBackground();
  }
  function pumpBackground() {
    while (bgRunning < BACKGROUND_JOBS && backlog.length) {
      const id = backlog.shift(), t = tracks.get(id);
      if (!t || t.analyzed || t.unplayable || t.analysisError) continue;
      bgRunning++;
      runAnalysis(id).finally(() => { bgRunning--; pumpBackground(); });
    }
  }

  // --- track creation
  const newTrack = (id, f) => normalizeTrack({ id, addedAt: Date.now(), ...f });
  /** Store the audio blob; on a full disk keep the track (metadata + analysis) and flag the audio. */
  async function storeFile(t, blob) {
    files.set(t.id, blob);
    if (!db) return;
    try {
      await write([['files', t.id, blob]]);
      if (t.fileMissing) { t.fileMissing = false; markDirty(t.id); }
    } catch (e) {
      if (isQuota(e)) {
        t.fileMissing = true;
        toast(`Storage is full: "${t.title}" (${mb(blob.size)}) plays this session, but its audio won't be kept after a reload. ` +
          'Remove some tracks or free disk space, then add it again.', 'warn');
      } else writeFailed(e);
    }
  }
  async function insert(id, blob, fields, tags) {
    if (tags.artwork) artBlobs.set(id, tags.artwork);
    const t = newTrack(id, {
      title: tags.title, artist: tags.artist, album: tags.album, genre: tags.genre, year: tags.year, comment: tags.comment,
      label: tags.label, bpm: tags.bpm || 0, key: parseKey(tags.key), fileSize: blob.size, mime: blob.type || '', ...fields,
    });
    t.artworkUrl = artworkUrl(tags.artwork);
    tracks.set(id, t);
    if (t.contentHash && !byHash.has(t.contentHash)) byHash.set(t.contentHash, id);
    await storeFile(t, blob);
    await safeWrite([['tracks', id, record(t)]]);
    return t;
  }
  /** Size and magic-byte checks. Returns a reason string when the file is refused. */
  async function refuse(blob) {
    if (blob.size < MIN_FILE) return 'too small to be audio';
    if (blob.size > MAX_FILE) return `too large (${mb(blob.size)}; the limit is ${mb(MAX_FILE)})`;
    if (!(await sniffAudio(blob))) return 'not a supported audio format';
    return null;
  }

  /** Fill in missing content fingerprints from the stored audio (tracks added before 1.1, demo tracks). */
  let hashing = null;
  function ensureHashes() {
    if (hashing) return hashing;
    hashing = (async () => {
      for (const t of [...tracks.values()]) {
        if (t.contentHash || !tracks.has(t.id)) continue;
        const blob = files.get(t.id) || (await read('files', t.id));
        if (!(blob instanceof Blob)) continue;
        try { t.contentHash = await contentHash(blob); } catch (e) { continue; }
        if (!byHash.has(t.contentHash)) byHash.set(t.contentHash, t.id);
        markDirty(t.id);
      }
    })().finally(() => { hashing = null; });
    return hashing;
  }

  /**
   * Import one audio file. Duplicates are found by content (size + first and last 64 KB, so a renamed or
   * moved copy is caught) and by the older name+size+date id. Never throws.
   * Resolves {status: 'added' | 'duplicate' | 'refused', track?, reason?}.
   */
  async function importOne(f, path = '') {
    try {
      const why = await refuse(f);
      if (why) return { status: 'refused', reason: why };
      const hash = await contentHash(f);
      const id = fileId(f);
      const existing = tracks.get(id) || tracks.get(byHash.get(hash));
      if (existing) {
        if (existing.fileMissing || !(await getFile(existing.id))) await storeFile(existing, f); // re-attach the audio
        if (!existing.contentHash) { existing.contentHash = hash; byHash.set(hash, existing.id); markDirty(existing.id); }
        if (path && !existing.path) { existing.path = str(path, 2048); markDirty(existing.id); }
        return { status: 'duplicate', track: existing };
      }
      const tags = await readTags(f, f.name);
      const t = await insert(id, f, { fileName: str(f.name, 512), source: 'file', contentHash: hash, path: str(path, 2048) }, tags);
      return { status: 'added', track: t };
    } catch (e) {
      console.warn('[library] import failed', f?.name, e);
      return { status: 'refused', reason: str(e?.message || 'could not be read', 120) };
    }
  }

  // --- crates made by the importers ("Generated", playlist crates)
  async function ensureCrate(name, id = null) {
    let c = id ? crates.find(x => x.id === id) : crates.find(x => x.name.toLowerCase() === name.toLowerCase());
    if (!c) { c = { id: id || uid('c'), name: str(name, 128) || 'Crate', trackIds: [] }; crates.push(c); }
    return c;
  }

  const rekordboxApplied = { count: 0 };
  /** Merge rekordbox collection data into a track without overwriting what the user already has. */
  function applyRekordbox(t, info) {
    let n = 0;
    const set = (k, v) => { if (v != null && v !== '' && (t[k] == null || t[k] === '' || t[k] === 0)) { t[k] = v; n++; } };
    for (const k of ['title', 'artist', 'album', 'genre', 'comment', 'label', 'year', 'color']) set(k, info[k]);
    if (info.rating && !t.rating) { t.rating = Math.round(num(info.rating, 0, 5)); n++; }
    if (info.bpm && !t.analyzed && !t.bpm) { t.bpm = num(info.bpm, 0, 400); n++; }
    const k = parseKey(info.key);
    if (k && !t.key) { t.key = k; n++; }
    let cues = 0;
    if (Array.isArray(info.cues)) {
      const next = t.cues.slice();
      info.cues.forEach((c, i) => {
        if (c && !next[i] && (!t.duration || c.time < t.duration)) { next[i] = { time: c.time, color: color(c.color), label: str(c.label, 64) }; cues++; }
      });
      if (cues) { t.cues = next; n++; }
    }
    if (info.memoryCue != null && t.cuePoint == null) { t.cuePoint = num(info.memoryCue, 0, 86400); n++; }
    if (n) markDirty(t.id);
    rekordboxApplied.count += cues;
    return n > 0;
  }

  const normName = x => String(x || '').normalize('NFC').toLowerCase().trim();
  const normText = x => normName(x).replace(/\(.*?\)|\[.*?\]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  /**
   * Find the library track for a playlist entry: by file name (and size when the playlist knows it;
   * ties broken by the longest matching folder path), then by "artist - title".
   */
  function matcher() {
    const byName = new Map(), byTitle = new Map();
    for (const t of tracks.values()) {
      const nm = normName(t.fileName);
      if (nm) { if (!byName.has(nm)) byName.set(nm, []); byName.get(nm).push(t); }
      const tt = normText(`${t.artist} ${t.title}`);
      if (tt && !byTitle.has(tt)) byTitle.set(tt, t);
      const ti = normText(t.title);
      if (ti && !byTitle.has('#' + ti)) byTitle.set('#' + ti, t); else if (ti) byTitle.set('#' + ti, null); // ambiguous
    }
    const pathScore = (t, p) => {
      const a = normName(t.path).replace(/\\/g, '/').split('/').reverse(), b = normName(p).replace(/\\/g, '/').split('/').reverse();
      let k = 0;
      while (k < a.length && k < b.length && a[k] === b[k]) k++;
      return k;
    };
    return e => {
      if (e.url) return { track: null, reason: 'a stream or web link, not a file' };
      const cands = byName.get(normName(e.name)) || [];
      let pool = cands;
      if (e.size) { const sized = cands.filter(t => t.fileSize === e.size); if (sized.length) pool = sized; else if (cands.length) return { track: null, reason: 'a file with that name is in the library, but its size differs' }; }
      if (pool.length) {
        let best = pool[0], bs = -1;
        for (const t of pool) { const sc = pathScore(t, e.path); if (sc > bs) { bs = sc; best = t; } }
        return { track: best, by: 'file' };
      }
      const tt = (e.artist || e.title) && byTitle.get(normText(`${e.artist} ${e.title}`));
      if (tt) return { track: tt, by: 'title' };
      if (!e.artist && e.title) { const ti = byTitle.get('#' + normText(e.title)); if (ti) return { track: ti, by: 'title' }; }
      return { track: null, reason: e.name ? 'not in your library yet' : 'no file name in the playlist entry' };
    };
  }

  // --- history / play counts (the library owns these; it listens for deck:played itself)
  bus.on('deck:played', ({ deck, trackId } = {}) => {
    const t = tracks.get(trackId);
    if (!t) return;
    const at = Date.now();
    history.push({ trackId, deck: Math.round(num(deck, 0, 3)), at });
    if (history.length > HISTORY_MAX) history.splice(0, history.length - HISTORY_MAX);
    t.lastPlayed = at; t.playCount = (t.playCount || 0) + 1;
    markDirty(t.id); saveMeta(); changed();
  });

  const TEXT_FIELDS = ['title', 'artist', 'album', 'genre', 'comment', 'label', 'fileName', 'year'];
  const sortValue = (t, key) => {
    if (key === 'key') { const p = camelotParts(t.key?.camelot); return p ? p[0] * 2 + (p[1] === 'B' ? 1 : 0) : null; }
    const v = t[key];
    return v === '' || v === undefined ? null : v;
  };

  const library = {
    get persistent() { return !!db; },
    tracks: () => [...tracks.values()],
    get: id => tracks.get(id) || null,

    /** Add audio files (File objects). Returns the tracks for them, including ones already in the library. */
    async addFiles(list) {
      const out = [], added = [], refused = [];
      await ensureHashes();
      for (const f of Array.from(list || [])) {
        if (!(f instanceof Blob)) continue;
        const r = await importOne(f, f.webkitRelativePath || '');
        if (r.status === 'refused') { refused.push(`${str(f.name, 80) || 'file'}: ${r.reason}`); continue; }
        out.push(r.track);
        if (r.status === 'added') added.push(r.track);
      }
      if (refused.length) {
        toast(refused.length === 1 ? `Skipped ${refused[0]}.` : `Skipped ${refused.length} files (${refused.slice(0, 2).join('; ')}${refused.length > 2 ? '; ...' : ''}).`, 'warn');
      }
      if (added.length) { changed(); added.forEach(t => queueAnalysis(t.id)); }
      return out;
    },

    /**
     * Bulk import a folder tree. `src` is FileSystemEntry roots (a drop), a FileList / File[] (an
     * <input webkitdirectory>), or [{file, path}] items (the desktop folder watcher). Audio files are
     * imported with content-based duplicate detection; playlists found in the tree are imported after
     * the audio; OS junk is ignored. onProgress(state) is called as it goes; signal cancels between files.
     * Resolves the final state: {found, audio, imported, duplicates, unsupported, failed: [{path, reason}],
     * playlists, ignored, truncated, cancelled, done, current, added: Track[], playlistReports}.
     */
    async addFolder(src, { onProgress = null, signal = null } = {}) {
      const st = { found: 0, audio: 0, processed: 0, imported: 0, duplicates: 0, unsupported: 0, failed: [], playlists: 0, ignored: 0,
        truncated: false, cancelled: false, done: false, current: '', added: [], playlistReports: [] };
      const report = () => { try { onProgress?.(st); } catch (e) { /* the UI's problem */ } };
      const audioItems = [], playlistItems = [];
      const take = ({ file, path }) => {
        st.found++;
        const kind = classify(file?.name || baseName(path));
        if (kind === 'audio') { audioItems.push({ file, path }); st.audio++; }
        else if (kind === 'playlist') { playlistItems.push({ file, path }); st.playlists++; }
        else if (kind === 'junk') st.ignored++;
        else { st.unsupported++; if (st.failed.length < 500) st.failed.push({ path: str(path, 300), reason: 'not an audio file' }); }
        if (st.found % 50 === 0) report();
      };
      const list = Array.from(src || []);
      const isEntry = x => x && !(x instanceof Blob) && typeof x.fullPath === 'string' && typeof x.isFile === 'boolean';
      st.current = 'Looking through the folder…'; report();
      if (list.some(isEntry)) {
        const r = await walkEntries(list.filter(isEntry), async it => take(it), signal);
        st.truncated = r.truncated;
        for (const e of r.errors.slice(0, 50)) st.failed.push({ path: str(e, 300), reason: 'could not be read' });
      } else {
        const items = list.map(x => (x instanceof Blob ? { file: x, path: x.webkitRelativePath || x.name || '' } : x))
          .filter(x => x && x.file instanceof Blob)
          .sort((a, b) => String(a.path).localeCompare(String(b.path), undefined, { numeric: true }));
        for (const it of items) take(it);
      }
      report();
      await ensureHashes();
      let sinceRefresh = 0;
      for (const { file, path } of audioItems) {
        if (signal?.aborted) { st.cancelled = true; break; }
        st.current = str(path || file.name, 300); report();
        const r = await importOne(file, path);
        st.processed++;
        if (r.status === 'added') { st.imported++; st.added.push(r.track); queueAnalysis(r.track.id); if (++sinceRefresh >= 20) { sinceRefresh = 0; changed(); } }
        else if (r.status === 'duplicate') st.duplicates++;
        else { st.unsupported++; if (st.failed.length < 500) st.failed.push({ path: str(path || file.name, 300), reason: r.reason }); }
      }
      if (st.added.length) changed();
      if (!st.cancelled) {
        for (const { file, path } of playlistItems) {
          if (signal?.aborted) { st.cancelled = true; break; }
          st.current = str(path, 300); report();
          try { st.playlistReports.push(await library.importPlaylist(file, { quiet: true })); }
          catch (e) { if (!/\.xml$/i.test(path)) st.failed.push({ path: str(path, 300), reason: str(e?.message || 'playlist could not be read', 160) }); }
        }
      }
      st.current = ''; st.done = true; report();
      return st;
    },

    /**
     * Import an M3U / M3U8 / PLS playlist or a rekordbox collection XML. Entries are matched to tracks
     * already in the library (file name + size, folder path as a tie-break, then artist/title). Each
     * playlist becomes a crate (merged into an existing crate of the same name). rekordbox collection data
     * (BPM, key, rating, colour, hot cues A-H, memory cue) fills in fields the track doesn't have yet.
     * Resolves {format, playlists: [{name, crateId, total, matched, unmatched: [{name, title, reason}]}],
     *           tracksUpdated, cuesImported, collectionSize, collectionMatched}.
     */
    async importPlaylist(file, { quiet = false } = {}) {
      const parsed = await parsePlaylistFile(file);
      const match = matcher();
      const out = { format: parsed.format, playlists: [], tracksUpdated: 0, cuesImported: 0, collectionSize: parsed.tracks.size, collectionMatched: 0 };
      rekordboxApplied.count = 0;
      for (const info of parsed.tracks.values()) {
        const m = match({ name: info.name, size: info.size, path: info.location, title: info.title, artist: info.artist });
        if (!m.track) continue;
        out.collectionMatched++;
        if (applyRekordbox(m.track, info)) out.tracksUpdated++;
      }
      out.cuesImported = rekordboxApplied.count;
      for (const pl of parsed.playlists) {
        const rep = { name: pl.name, crateId: null, total: pl.entries.length, matched: 0, unmatched: [] };
        const ids = [];
        for (const e of pl.entries) {
          const m = match(e);
          if (m.track) { if (!ids.includes(m.track.id)) ids.push(m.track.id); rep.matched++; }
          else if (rep.unmatched.length < 1000) rep.unmatched.push({ name: str(e.name || e.path, 300), title: str([e.artist, e.title].filter(Boolean).join(' - '), 300), reason: m.reason });
        }
        if (ids.length) {
          const c = await ensureCrate(pl.name);
          for (const id of ids) if (!c.trackIds.includes(id)) c.trackIds.push(id);
          rep.crateId = c.id;
        }
        out.playlists.push(rep);
      }
      await saveCrates();
      if (out.tracksUpdated) flush();
      changed();
      if (!quiet) {
        const m = out.playlists.reduce((a, p) => a + p.matched, 0), tot = out.playlists.reduce((a, p) => a + p.total, 0);
        toast(`Playlist import: ${m} of ${tot} entries found in your library${out.cuesImported ? `, ${out.cuesImported} hot cues imported` : ''}.`, m ? 'ok' : 'warn');
      }
      return out;
    },

    /**
     * Import a track LIST (e.g. a Spotify playlist export: no audio). entries: [{title, artist, artists, album,
     * duration}]. Fuzzy-matches them against the library and puts the matches in a crate named after the
     * playlist. Resolves {name, crateId, total, matched: [{entry, track, score}], missing: [entry]}.
     */
    async importTrackList({ name = 'Spotify playlist', entries = [] } = {}) {
      const list = Array.from(entries).slice(0, 10000);
      const res = matchEntries(list, [...tracks.values()]);
      const matched = res.filter(r => r.track), missing = res.filter(r => !r.track).map(r => r.entry);
      let crateId = null;
      if (matched.length) {
        const c = await ensureCrate(str(name, 128) || 'Spotify playlist');
        for (const r of matched) if (!c.trackIds.includes(r.track.id)) c.trackIds.push(r.track.id);
        crateId = c.id;
        await saveCrates(); changed();
      }
      return { name: str(name, 128), crateId, total: list.length, matched, missing };
    },

    /** Groups of tracks with identical audio content (same size and first/last 64 KB). [[Track, Track, ...], ...] */
    async findDuplicates() {
      await ensureHashes();
      const groups = new Map();
      for (const t of tracks.values()) {
        if (!t.contentHash) continue;
        if (!groups.has(t.contentHash)) groups.set(t.contentHash, []);
        groups.get(t.contentHash).push(t);
      }
      return [...groups.values()].filter(g => g.length > 1).map(g => g.sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0)));
    },

    /**
     * Smart crates, computed live: [{id, name, group, trackIds}]. Groups: 'auto' (Recently added,
     * Unplayed, Generated, Missing files), 'bpm', 'key', 'genre'. Empty crates are left out (except the auto ones).
     */
    smartCrates() {
      const all = [...tracks.values()];
      const out = [];
      const add = (id, name, group, list) => out.push({ id, name, group, trackIds: list.map(t => t.id) });
      const week = Date.now() - 7 * 86400e3;
      add('recent', 'Recently added', 'auto', all.filter(t => (t.addedAt || 0) >= week).sort((a, b) => b.addedAt - a.addedAt));
      add('unplayed', 'Unplayed', 'auto', all.filter(t => !t.playCount));
      add('generated', 'Generated', 'auto', all.filter(t => t.source === 'generated'));
      add('missing', 'Missing files', 'auto', all.filter(t => t.fileMissing || t.unplayable));
      const RANGES = [[0, 100, 'Under 100 BPM'], [100, 113, '100–112 BPM'], [113, 118, '113–117 BPM'], [118, 123, '118–122 BPM'],
        [123, 128, '123–127 BPM'], [128, 133, '128–132 BPM'], [133, 141, '133–140 BPM'], [141, 161, '141–160 BPM'], [161, 999, 'Over 160 BPM']];
      for (const [lo, hi, name] of RANGES) {
        const l = all.filter(t => t.bpm > 0 && Math.round(t.bpm) >= lo && Math.round(t.bpm) < hi);
        if (l.length) add(`bpm${lo}`, name, 'bpm', l);
      }
      for (let n = 1; n <= 12; n++) {
        const l = all.filter(t => camelotParts(t.key?.camelot)?.[0] === n);
        if (l.length) add(`key${n}`, `Key ${n}A / ${n}B`, 'key', l);
      }
      const genres = new Map();
      for (const t of all) {
        const g = String(t.genre || '').trim();
        if (!g) continue;
        const k = g.toLowerCase();
        if (!genres.has(k)) genres.set(k, { name: g, list: [] });
        genres.get(k).list.push(t);
      }
      [...genres.entries()].sort((a, b) => b[1].list.length - a[1].list.length).slice(0, 24)
        .sort((a, b) => a[1].name.localeCompare(b[1].name))
        .forEach(([k, v]) => add(`genre:${k.slice(0, 60)}`, v.name.slice(0, 60), 'genre', v.list));
      return out;
    },

    /** Add rendered audio (e.g. a Studio bounce). */
    async addBlob(blob, info = {}) {
      if (!(blob instanceof Blob)) throw new Error('addBlob needs a Blob');
      const why = await refuse(blob);
      if (why) throw new Error(`The audio is ${why}.`);
      const id = uid('s');
      const tags = await readTags(blob, info.title || 'Untitled');
      for (const k of ['title', 'artist', 'genre', 'comment']) if (info[k]) tags[k] = str(info[k]);
      if (info.bpm) tags.bpm = num(info.bpm, 0, 400);
      if (info.key) tags.key = info.key;
      const ext = (blob.type.split('/')[1] || 'wav').replace('x-', '').split(';')[0].slice(0, 8);
      let hash = null;
      try { hash = await contentHash(blob); } catch (e) { /* fingerprint is optional */ }
      const t = await insert(id, blob, { fileName: `${tags.title}.${ext}`, source: SOURCES.includes(info.source) ? info.source : 'studio',
        contentHash: hash, duration: num(info.duration, 0, 86400) }, tags);
      changed();
      queueAnalysis(id);
      return t;
    },

    /** Bundled demo tracks; each file is added once (a removed demo stays removed). Missing files are fine. */
    async addDemoTracks(indexUrl = new URL('../../audio/demo/index.json', import.meta.url)) {
      let list;
      try {
        const r = await fetch(indexUrl);
        if (!r.ok) return [];
        list = await r.json();
      } catch (e) { return []; }
      if (!Array.isArray(list)) return [];
      const base = Date.now();
      // Own files only: relative names, no schemes, no climbing out of the demo folder.
      const entries = list.slice(0, 200).filter(e => e && typeof e.file === 'string' && !/^[a-z]+:|^\/|\.\./i.test(e.file) && !demoSeen.includes(e.file));
      const blobs = await Promise.all(entries.map(async e => {
        try {
          const r = await fetch(new URL(e.file, indexUrl));
          return r.ok ? await r.blob() : null;
        } catch (err) { return null; }
      }));
      const added = [];
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i], blob = blobs[i];
        if (!blob || await refuse(blob)) continue;
        const id = 'demo-' + strHash(e.file);
        if (!tracks.has(id)) {
          const tags = await readTags(blob, e.file);
          for (const k of ['title', 'artist', 'genre']) if (e[k]) tags[k] = str(e[k]);
          if (e.bpm) tags.bpm = num(e.bpm, 0, 400);
          if (e.key) tags.key = e.key;
          const t = await insert(id, blob, { fileName: e.file.split('/').pop(), source: 'demo', addedAt: base + list.indexOf(e),
            duration: num(e.duration, 0, 86400) }, tags);
          added.push(t);
        }
        demoSeen.push(e.file);
      }
      if (entries.length) await saveMeta();
      if (added.length) { changed(); added.forEach(t => queueAnalysis(t.id)); }
      return added;
    },

    /** Merge user edits into a track. Values are validated; the write is batched. */
    async updateTrack(id, patch) {
      const t = tracks.get(id);
      if (!t || !patch || typeof patch !== 'object') return null;
      const merged = normalizeTrack({ ...t, ...patch, id });
      for (const k of Object.keys(patch)) if (k in merged && k !== 'id' && k !== 'artworkUrl') t[k] = merged[k];
      const saved = markDirty(id);
      changed();
      await saved;
      return t;
    },

    async removeTrack(id) {
      const t = tracks.get(id);
      if (!t) return;
      tracks.delete(id); files.delete(id); analysisCache.delete(id); artBlobs.delete(id); dirty.delete(id);
      if (t.contentHash && byHash.get(t.contentHash) === id) {
        byHash.delete(t.contentHash);
        for (const o of tracks.values()) if (o.contentHash === t.contentHash) { byHash.set(o.contentHash, o.id); break; }
      }
      const bi = backlog.indexOf(id);
      if (bi >= 0) backlog.splice(bi, 1);
      if (t.artworkUrl) URL.revokeObjectURL(t.artworkUrl);
      const ops = [['tracks', id, undefined], ['files', id, undefined], ['analysis', id, undefined]];
      if (crates.some(c => c.trackIds.includes(id))) {
        for (const c of crates) c.trackIds = c.trackIds.filter(x => x !== id);
        ops.push(['crates', 'all', crates]);
      }
      await safeWrite(ops);
      changed();
    },

    /** Decode for playback on `ctx` and return the cached analysis (analysing now if needed). */
    async prepare(id, ctx) {
      const track = tracks.get(id);
      if (!track) throw new Error('Track not found in the library.');
      const blob = await getFile(id);
      if (!blob) throw new Error('its audio is no longer stored; add the file again');
      let buffer;
      try { buffer = await decode(blob, ctx); }
      catch (e) { markUnplayable(track); throw new Error(`this browser can't decode ${track.fileName || 'the file'}`); }
      if (track.unplayable) { track.unplayable = false; markDirty(id); }
      let analysis = await getAnalysis(id);
      if (!analysis) {
        const bi = backlog.indexOf(id);
        if (bi >= 0) backlog.splice(bi, 1);
        analysis = await runAnalysis(id, buffer); // joins a running background job if there is one
      }
      if (!track.duration) track.duration = buffer.duration;
      return { track, buffer, analysis };
    },

    /** Throw away the stored analysis and analyse again now. Resolves with the new Analysis. */
    async reanalyze(id) {
      const t = tracks.get(id);
      if (!t) throw new Error('Track not found in the library.');
      if (inflight.has(id)) await inflight.get(id);
      analysisCache.delete(id);
      t.analysisError = null;
      const a = await runAnalysis(id, null, true);
      if (!a) throw new Error(t.analysisError || (t.unplayable ? 'the file could not be decoded' : 'its audio is no longer stored'));
      return a;
    },

    /** Cached analysis for a track, or null if it hasn't been analysed yet (does not trigger analysis). */
    analysis: id => getAnalysis(id),

    crates: () => crates,
    async createCrate(name) {
      const c = { id: uid('c'), name: str(name, 128) || 'New crate', trackIds: [] };
      crates.push(c); await saveCrates(); changed();
      return c;
    },
    async renameCrate(id, name) {
      const c = crates.find(x => x.id === id);
      if (c) { c.name = str(name, 128) || c.name; await saveCrates(); changed(); }
    },
    async deleteCrate(id) {
      crates = crates.filter(x => x.id !== id); await saveCrates(); changed();
    },
    async addToCrate(crateId, ids) {
      const c = crates.find(x => x.id === crateId);
      if (!c) return;
      for (const id of [].concat(ids)) if (tracks.has(id) && !c.trackIds.includes(id)) c.trackIds.push(id);
      await saveCrates(); changed();
    },
    async removeFromCrate(crateId, ids) {
      const c = crates.find(x => x.id === crateId);
      if (!c) return;
      const drop = new Set([].concat(ids));
      c.trackIds = c.trackIds.filter(id => !drop.has(id));
      await saveCrates(); changed();
    },

    history: () => history.slice(),

    /**
     * Tokens are ANDed. A token matches text fields (substring, case-insensitive), a Camelot key ("8A"),
     * or a BPM ("128" = 128.00-128.99, "124.5" = exact to 0.05).
     */
    search(query = '', { crateId = null, sort = null } = {}) {
      let list = [...tracks.values()];
      if (crateId) {
        const c = crates.find(x => x.id === crateId);
        list = (c ? c.trackIds : []).map(id => tracks.get(id)).filter(Boolean);
      }
      const tokens = String(query).toLowerCase().slice(0, 200).split(/\s+/).filter(Boolean);
      if (tokens.length) {
        list = list.filter(t => tokens.every(tok => {
          if (/^(1[0-2]|0?[1-9])[ab]$/.test(tok) && t.key && t.key.camelot.toLowerCase() === tok.replace(/^0/, '')) return true;
          if (/^\d{2,3}(\.\d+)?$/.test(tok) && t.bpm) {
            const v = +tok;
            if (tok.includes('.') ? Math.abs(t.bpm - v) < 0.05 : Math.floor(t.bpm + 1e-6) === v) return true;
          }
          if (t.key && t.key.name.toLowerCase().replace(' ', '') === tok) return true;
          return TEXT_FIELDS.some(f => t[f] && String(t[f]).toLowerCase().includes(tok));
        }));
      }
      if (sort && sort.key) {
        const dir = sort.dir === 'desc' ? -1 : 1, k = sort.key;
        list.sort((a, b) => {
          const va = sortValue(a, k), vb = sortValue(b, k);
          if (va == null && vb == null) return 0;
          if (va == null) return 1;   // empty values last in both directions
          if (vb == null) return -1;
          const c = typeof va === 'string' || typeof vb === 'string'
            ? String(va).localeCompare(String(vb), undefined, { numeric: true, sensitivity: 'base' }) : va - vb;
          return c * dir;
        });
      }
      return list;
    },

    /** Harmonic-mixing neighbours: same key, one step either way on the wheel, and the relative key. */
    compatibleKeys(camelot) {
      const p = camelotParts(typeof camelot === 'object' && camelot ? camelot.camelot : camelot);
      if (!p) return [];
      const [n, l] = p, wrap = x => ((x - 1 + 12) % 12) + 1;
      return [`${n}${l}`, `${wrap(n - 1)}${l}`, `${wrap(n + 1)}${l}`, `${n}${l === 'A' ? 'B' : 'A'}`];
    },

    /** Everything but the audio, as a JSON string: track metadata, cues, loops, crates, history. */
    exportBackup() {
      const strip = ({ artworkUrl: _a, unplayable: _u, fileMissing: _f, analysisError: _e, ...t }) => t;
      return JSON.stringify({ kind: BACKUP_KIND, version: 1, exportedAt: new Date().toISOString(),
        tracks: [...tracks.values()].map(strip), crates, history });
    },

    /**
     * Merge a backup made by exportBackup (string or parsed object). Tracks are matched by id, then by file
     * name + size; values are validated and clamped, unknown fields ignored. Audio isn't in a backup, so
     * tracks not in this library are reported as unmatched. Returns counts.
     */
    async importBackup(json) {
      let data = json;
      if (typeof json === 'string') {
        if (json.length > MAX_BACKUP) throw new Error('That backup file is too large.');
        try { data = JSON.parse(json); } catch (e) { throw new Error('That file is not a valid Afterhours backup (not JSON).'); }
      }
      if (!data || data.kind !== BACKUP_KIND || !Array.isArray(data.tracks)) throw new Error('That file is not an Afterhours library backup.');
      if (data.version !== 1) throw new Error(`Backup version ${str(data.version, 8)} is not supported by this version of Afterhours.`);
      const fileKey = t => (t.fileName && t.fileSize ? `${t.fileName}|${t.fileSize}` : null);
      const byFile = new Map([...tracks.values()].filter(fileKey).map(t => [fileKey(t), t]));
      const idMap = new Map();
      let updated = 0, unmatched = 0;
      for (const raw of data.tracks.slice(0, 100000)) {
        const b = normalizeTrack(raw);
        if (!b) { unmatched++; continue; }
        const t = tracks.get(b.id) || byFile.get(fileKey(b));
        if (!t) { unmatched++; continue; }
        idMap.set(b.id, t.id);
        for (const k of USER_FIELDS) if (raw[k] !== undefined) t[k] = b[k];
        t.playCount = Math.max(t.playCount, b.playCount);
        if (b.lastPlayed && (!t.lastPlayed || b.lastPlayed > t.lastPlayed)) t.lastPlayed = b.lastPlayed;
        dirty.add(t.id);
        updated++;
      }
      let cratesAdded = 0;
      for (const c of normCrates(data.crates)) {
        const ids = c.trackIds.map(id => idMap.get(id) || id).filter(id => tracks.has(id));
        const mine = crates.find(x => x.id === c.id);
        if (mine) mine.trackIds = [...new Set([...mine.trackIds, ...ids])];
        else { crates.push({ id: c.id, name: c.name, trackIds: ids }); cratesAdded++; }
      }
      const seen = new Set(history.map(h => `${h.trackId}|${h.at}`));
      for (const h of normHistory(data.history)) {
        const trackId = idMap.get(h.trackId) || h.trackId;
        if (!seen.has(`${trackId}|${h.at}`)) { history.push({ ...h, trackId }); seen.add(`${trackId}|${h.at}`); }
      }
      history.sort((a, b) => a.at - b.at);
      if (history.length > HISTORY_MAX) history.splice(0, history.length - HISTORY_MAX);
      await Promise.all([flush(), saveCrates(), saveMeta()]);
      changed();
      return { updated, unmatched, cratesAdded, history: history.length };
    },

    /** Storage use for a settings panel: {usage, quota, persisted} in bytes (nulls when unknown). */
    async storageInfo() {
      try {
        const [est, persisted] = await Promise.all([navigator.storage?.estimate?.(), navigator.storage?.persisted?.()]);
        return { usage: est?.usage ?? null, quota: est?.quota ?? null, persisted: !!persisted };
      } catch (e) { return { usage: null, quota: null, persisted: false }; }
    },

    /** Write pending edits now (also happens automatically on pagehide / visibilitychange). */
    flush,
  };

  // Resume analysis of anything that was added but not finished last session.
  for (const t of tracks.values()) if (!t.analyzed) queueAnalysis(t.id);
  // The engine listens for this so a rebuilt deck can re-decode its track (no second PCM copy per deck).
  bus.emit('library:ready', { library });
  return library;
}
