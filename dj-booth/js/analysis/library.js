// The track collection: IndexedDB-backed (falls back to memory), stores the audio files themselves so the
// library survives reloads, runs analysis in the background, and keeps crates and play history.

import { bus, toast } from '../core/bus.js';
import { fileId } from '../core/util.js';
import { readTags, artworkUrl } from './metadata.js';
import { analyze } from './analyzer.js';
import { keyFromIndex } from './analysis-worker.js';

const DB_NAME = 'afterhours';
const DB_VERSION = 1;
const STORES = ['tracks', 'files', 'analysis', 'crates', 'meta'];
const ANALYSIS_VERSION = 1;
const BACKGROUND_JOBS = 2;
const ANALYSIS_CACHE = 24;      // decoded-analysis objects kept in memory (waveforms are ~180 KB per 5 min)
const HISTORY_MAX = 500;
const AUDIO_EXT = /\.(mp3|wav|wave|aif|aiff|flac|m4a|mp4|aac|ogg|oga|opus|webm|caf)$/i;

// ---------------------------------------------------------------- IndexedDB helpers

const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

function openDb() {
  return new Promise(resolve => {
    let settled = false;
    const finish = db => { if (!settled) { settled = true; resolve(db); } };
    setTimeout(() => finish(null), 4000); // some sandboxes leave open() pending forever
    try {
      const r = indexedDB.open(DB_NAME, DB_VERSION);
      r.onupgradeneeded = () => { for (const s of STORES) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s); };
      r.onsuccess = () => {
        if (settled) { r.result.close(); return; }
        if (STORES.some(s => !r.result.objectStoreNames.contains(s))) { r.result.close(); finish(null); return; }
        finish(r.result);
      };
      r.onerror = () => finish(null);
      r.onblocked = () => finish(null);
    } catch (e) { finish(null); }
  });
}

// ---------------------------------------------------------------- key helpers

const NOTE_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** Parse a key from a tag or index ("8A", "Am", "A minor", "F#", "Ebm", "C maj"). */
export function parseKey(s) {
  if (!s) return null;
  if (typeof s === 'object') return s.camelot ? s : null;
  const t = String(s).trim();
  let m = /^(1[0-2]|0?[1-9])\s*([ABab])$/.exec(t);
  if (m) {
    const num = +m[1], minor = m[2].toUpperCase() === 'A';
    const major = ((num - 8) * 7 % 12 + 12) % 12;          // inverse of the Camelot formula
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

// ---------------------------------------------------------------- library

const strHash = s => {
  let x = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 0x01000193) >>> 0; }
  return x.toString(36);
};

export async function openLibrary() {
  const db = typeof indexedDB !== 'undefined' ? await openDb() : null;
  let persistent = !!db;
  if (!persistent) toast('Library storage is unavailable: tracks will be kept for this session only.', 'warn');

  const tracks = new Map();        // id -> Track (live objects; the UI reads them directly)
  const artBlobs = new Map();      // id -> artwork Blob (persisted with the track record)
  const files = new Map();         // id -> Blob (in-memory cache of the audio file)
  const analysisCache = new Map(); // id -> Analysis, LRU
  let crates = [];
  let history = [];
  let demoSeen = [];

  // --- persistence (every write degrades to memory-only on failure, with one toast)
  let warned = false;
  const failed = e => {
    console.warn('[library] storage write failed', e);
    if (!warned) { warned = true; toast('Could not save to library storage (it may be full). Changes stay for this session.', 'warn'); }
  };
  const tx = (store, mode = 'readonly') => db.transaction(store, mode).objectStore(store);
  const put = async (store, key, value) => {
    if (!persistent) return;
    try { await req(tx(store, 'readwrite').put(value, key)); } catch (e) { failed(e); }
  };
  const del = async (store, key) => {
    if (!persistent) return;
    try { await req(tx(store, 'readwrite').delete(key)); } catch (e) { failed(e); }
  };
  const get = async (store, key) => {
    if (!persistent) return undefined;
    try { return await req(tx(store).get(key)); } catch (e) { console.warn('[library] read failed', e); return undefined; }
  };
  const getAll = async store => {
    try { return await req(tx(store).getAll()); } catch (e) { console.warn('[library] read failed', e); return []; }
  };

  const record = t => ({ ...t, artworkUrl: null, art: artBlobs.get(t.id) || null });
  const saveTrack = t => put('tracks', t.id, record(t));
  const saveCrates = () => put('crates', 'all', crates);
  const saveMeta = () => put('meta', 'state', { history: history.slice(-HISTORY_MAX), demoSeen });
  const changed = () => bus.emit('library:changed', {});

  // --- load persisted state
  if (persistent) {
    for (const rec of await getAll('tracks')) {
      const { art, ...t } = rec;
      if (art) artBlobs.set(t.id, art);
      t.artworkUrl = artworkUrl(art);
      tracks.set(t.id, t);
    }
    crates = (await get('crates', 'all')) || [];
    const meta = (await get('meta', 'state')) || {};
    history = Array.isArray(meta.history) ? meta.history : [];
    demoSeen = Array.isArray(meta.demoSeen) ? meta.demoSeen : [];
  }
  const sortedIds = () => [...tracks.values()].sort((a, b) => a.addedAt - b.addedAt).map(t => t.id);
  {
    const order = sortedIds(), copy = new Map(tracks);
    tracks.clear();
    for (const id of order) tracks.set(id, copy.get(id));
  }

  // --- files and analysis
  async function getFile(id) {
    let blob = files.get(id);
    if (!blob) { blob = await get('files', id); if (blob) files.set(id, blob); }
    if (!blob) throw new Error('The audio file for this track is no longer stored.');
    return blob;
  }
  async function getAnalysis(id) {
    let a = analysisCache.get(id);
    if (!a) {
      a = await get('analysis', id);
      if (!a || a.version !== ANALYSIS_VERSION) return null;
    }
    analysisCache.delete(id); analysisCache.set(id, a); // LRU touch
    while (analysisCache.size > ANALYSIS_CACHE) analysisCache.delete(analysisCache.keys().next().value);
    return a;
  }
  const decodeCtx = () => new OfflineAudioContext(1, 1, 44100);
  const decode = async (blob, ctx) => (ctx || decodeCtx()).decodeAudioData(await blob.arrayBuffer());

  const inflight = new Map(); // id -> Promise<Analysis|null>

  /** Analyse a decoded buffer and fold the results into the track. */
  async function analyzeBuffer(id, buffer, priority) {
    const t = tracks.get(id);
    const a = await analyze(buffer, { hintBpm: t && !t.analyzed ? t.bpm : 0, priority });
    if (!tracks.has(id)) return a; // removed meanwhile
    analysisCache.set(id, a);
    await put('analysis', id, a);
    Object.assign(t, { duration: a.duration, bpm: a.bpm || t.bpm, key: a.key || t.key, gainDb: a.gainDb, analyzed: true });
    await saveTrack(t);
    bus.emit('library:analyzed', { trackId: id });
    return a;
  }

  function runAnalysis(id, buffer, priority = !!buffer) {
    if (inflight.has(id)) return inflight.get(id);
    const p = (async () => {
      try {
        let buf = buffer;
        if (!buf) {
          try { buf = await decode(await getFile(id)); }
          catch (e) {
            const t = tracks.get(id);
            if (t && t.source === 'file') {
              toast(`Can't play "${t.fileName}": the format isn't supported by this browser.`, 'warn');
              await library.removeTrack(id);
            }
            return null;
          }
        }
        return await analyzeBuffer(id, buf, priority);
      } catch (e) {
        console.warn('[library] analysis failed', id, e);
        return null;
      } finally { inflight.delete(id); }
    })();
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
      const id = backlog.shift();
      if (!tracks.has(id) || tracks.get(id).analyzed) continue;
      bgRunning++;
      runAnalysis(id).finally(() => { bgRunning--; pumpBackground(); });
    }
  }

  // --- track creation
  function newTrack(id, f) {
    return {
      id, title: '', artist: '', album: '', genre: '', year: '', comment: '', label: '', rating: 0, color: null,
      artworkUrl: null, fileName: '', fileSize: 0, mime: '', addedAt: Date.now(), lastPlayed: null, playCount: 0,
      source: 'file', duration: 0, bpm: 0, key: null, gainDb: 0, analyzed: false, cuePoint: null,
      cues: Array(8).fill(null), loops: [], ...f,
    };
  }
  async function insert(id, blob, fields, tags) {
    if (tags.artwork) artBlobs.set(id, tags.artwork);
    const t = newTrack(id, {
      title: tags.title, artist: tags.artist, album: tags.album, genre: tags.genre, year: String(tags.year || ''),
      comment: tags.comment, label: tags.label, bpm: tags.bpm || 0, key: parseKey(tags.key),
      artworkUrl: artworkUrl(tags.artwork), fileSize: blob.size, mime: blob.type || '', ...fields,
    });
    tracks.set(id, t);
    files.set(id, blob);
    await put('files', id, blob);
    await saveTrack(t);
    return t;
  }

  // --- history / play counts (the library owns these; it listens for deck:played itself)
  bus.on('deck:played', ({ deck, trackId }) => {
    const t = tracks.get(trackId);
    if (!t) return;
    const at = Date.now();
    history.push({ trackId, deck, at });
    if (history.length > HISTORY_MAX) history.splice(0, history.length - HISTORY_MAX);
    t.lastPlayed = at; t.playCount = (t.playCount || 0) + 1;
    saveTrack(t); saveMeta(); changed();
  });

  const TEXT_FIELDS = ['title', 'artist', 'album', 'genre', 'comment', 'label', 'fileName', 'year'];
  const sortValue = (t, key) => {
    if (key === 'key') { const p = camelotParts(t.key?.camelot); return p ? p[0] * 2 + (p[1] === 'B' ? 1 : 0) : null; }
    const v = t[key];
    return v === '' || v === undefined ? null : v;
  };

  const library = {
    get persistent() { return persistent; },
    tracks: () => [...tracks.values()],
    get: id => tracks.get(id) || null,

    async addFiles(list) {
      const out = [], added = [];
      for (const f of Array.from(list || [])) {
        if (!(f instanceof Blob)) continue;
        if (!(f.type.startsWith('audio/') || AUDIO_EXT.test(f.name || ''))) continue;
        const id = fileId(f);
        if (tracks.has(id)) { out.push(tracks.get(id)); continue; }
        const tags = await readTags(f, f.name);
        const t = await insert(id, f, { fileName: f.name, source: 'file' }, tags);
        out.push(t); added.push(t);
      }
      if (added.length) { changed(); added.forEach(t => queueAnalysis(t.id)); }
      return out;
    },

    async addBlob(blob, info = {}) {
      const id = 's' + Date.now().toString(36) + strHash(String(Math.random()) + blob.size);
      const tags = { ...(await readTags(blob, info.title || 'Untitled')) };
      for (const k of ['title', 'artist', 'genre', 'comment']) if (info[k]) tags[k] = info[k];
      if (info.bpm) tags.bpm = info.bpm;
      const ext = (blob.type.split('/')[1] || 'wav').replace('x-', '').split(';')[0];
      const t = await insert(id, blob, { fileName: `${tags.title}.${ext}`, source: info.source || 'studio' }, tags);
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
      const entries = list.filter(e => e && typeof e.file === 'string' && !demoSeen.includes(e.file));
      const blobs = await Promise.all(entries.map(async e => {
        try {
          const r = await fetch(new URL(e.file, indexUrl));
          return r.ok ? await r.blob() : null;
        } catch (err) { return null; }
      }));
      const added = [];
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i], blob = blobs[i];
        if (!blob || !blob.size) continue;
        const id = 'demo-' + strHash(e.file);
        if (!tracks.has(id)) {
          const tags = await readTags(blob, e.file);
          for (const k of ['title', 'artist', 'genre']) if (e[k]) tags[k] = String(e[k]);
          if (e.bpm) tags.bpm = +e.bpm;
          if (e.key) tags.key = e.key;
          const t = await insert(id, blob, { fileName: e.file.split('/').pop(), source: 'demo', addedAt: base + list.indexOf(e),
            duration: +e.duration || 0 }, tags);
          added.push(t);
        }
        demoSeen.push(e.file);
      }
      if (entries.length) await saveMeta();
      if (added.length) { changed(); added.forEach(t => queueAnalysis(t.id)); }
      return added;
    },

    async updateTrack(id, patch) {
      const t = tracks.get(id);
      if (!t || !patch) return null;
      const { id: _ignored, ...rest } = patch;
      Object.assign(t, rest);
      await saveTrack(t);
      changed();
      return t;
    },

    async removeTrack(id) {
      const t = tracks.get(id);
      if (!t) return;
      tracks.delete(id); files.delete(id); analysisCache.delete(id); artBlobs.delete(id);
      const bi = backlog.indexOf(id);
      if (bi >= 0) backlog.splice(bi, 1);
      if (t.artworkUrl) URL.revokeObjectURL(t.artworkUrl);
      let crateChange = false;
      for (const c of crates) { const i = c.trackIds.indexOf(id); if (i >= 0) { c.trackIds.splice(i, 1); crateChange = true; } }
      await Promise.all([del('tracks', id), del('files', id), del('analysis', id), crateChange && saveCrates()]);
      changed();
    },

    /** Decode for playback on `ctx` and return the cached analysis (analysing now if needed). */
    async prepare(id, ctx) {
      const track = tracks.get(id);
      if (!track) throw new Error('Track not found in the library.');
      const blob = await getFile(id);
      let buffer;
      try { buffer = await decode(blob, ctx); }
      catch (e) { throw new Error(`Can't decode "${track.fileName || track.title}".`); }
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
      if (!tracks.has(id)) throw new Error('Track not found in the library.');
      if (inflight.has(id)) await inflight.get(id);
      analysisCache.delete(id);
      await del('analysis', id);
      const a = await runAnalysis(id, null, true);
      if (!a) throw new Error('the file could not be decoded');
      return a;
    },

    /** Cached analysis for a track, or null if it hasn't been analysed yet (does not trigger analysis). */
    analysis: id => getAnalysis(id),

    crates: () => crates,
    async createCrate(name) {
      const c = { id: 'c' + Date.now().toString(36) + strHash(String(Math.random())), name: String(name || 'New crate'), trackIds: [] };
      crates.push(c); await saveCrates(); changed();
      return c;
    },
    async renameCrate(id, name) {
      const c = crates.find(x => x.id === id);
      if (c) { c.name = String(name || c.name); await saveCrates(); changed(); }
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
        const order = c ? c.trackIds : [];
        list = order.map(id => tracks.get(id)).filter(Boolean);
      }
      const tokens = String(query).toLowerCase().split(/\s+/).filter(Boolean);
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
  };

  // Resume analysis of anything that was added but not finished last session.
  for (const t of tracks.values()) if (!t.analyzed) queueAnalysis(t.id);
  return library;
}
