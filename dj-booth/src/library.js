/* DJ Booth — library.js (LIBRARY module; SPEC §4.3, §6, §11)
 *
 * The music library:
 *   · storage: IndexedDB 'djbooth' (stores tracks, audio, waveforms, crates; versioned schema) with an
 *     in-memory fallback when IndexedDB is missing or throws (private windows, sandboxed iframes);
 *   · import: audio files → tags (ID3v2/ID3v1, FLAC/Vorbis, RIFF INFO, MP4 atoms) or "Artist - Title" file
 *     names → decode → DJ.analysis → store; .csv/.txt track lists go to DJ.spotify.importText;
 *   · reference tracks (Spotify / CSV entries without audio) and matching them with files you own;
 *   · crates, History, the automix queue, next-track suggestions, and loadToDeck() — the one way to load;
 *   · the browser UI in #browser and the controller's BROWSE / BACK / LOAD PREPARE / LOAD buttons.
 * The Spotify panel itself is drawn by spotify.js (DJ.spotify.mountPanel) inside the "Spotify" source.
 * Classic script, publishes DJ.library only. Every cross-module call is guarded.
 */
(function () {
  'use strict';
  const DJ = (window.DJ = window.DJ || {});
  const U = DJ.util;
  const h = U.h;
  const esc = U.esc;

  /* ====================================================================== *
   * Small helpers
   * ====================================================================== */
  const toast = (msg, kind, ms) => { try { DJ.toast(msg, { kind: kind || 'info', ms }); } catch (e) { console.log('[library]', msg); } };
  const ctlHas = (k) => { try { return !!(DJ.ctl && DJ.ctl.has(k)); } catch (e) { return false; } };
  const ctlGet = (k) => { try { return ctlHas(k) ? DJ.ctl.get(k) : 0; } catch (e) { return 0; } };
  const httpsOnly = (u) => (typeof u === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(u) ? u : null);
  const round2 = (v) => Math.round(v * 100) / 100;
  const isNum = (v) => typeof v === 'number' && isFinite(v);
  const clean = (s) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
  const plural = (n, w, ws) => n + ' ' + (n === 1 ? w : ws || w + 's');
  const withTimeout = (p, ms, msg) => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(msg || 'timed out')), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
  const AUDIO_EXT = /\.(mp3|wav|wave|m4a|mp4|aac|flac|ogg|oga|opus|aiff?|aifc|webm|weba|caf)$/i;
  const TEXT_EXT = /\.(csv|txt|tsv)$/i;
  const isTextFile = (f) => !!f && (TEXT_EXT.test(f.name || '') || /^text\/(csv|plain|tab-separated-values)/.test(f.type || ''));
  const isAudioFile = (f) => !!f && !isTextFile(f) && (/^audio\//.test(f.type || '') || AUDIO_EXT.test(f.name || ''));
  const extOf = (name) => { const m = /\.([a-z0-9]{1,5})$/i.exec(name || ''); return m ? m[1].toLowerCase() : ''; };
  const MIME = { mp3: 'audio/mpeg', wav: 'audio/wav', wave: 'audio/wav', m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', aif: 'audio/aiff', aiff: 'audio/aiff', aifc: 'audio/aiff', webm: 'audio/webm', weba: 'audio/webm', caf: 'audio/x-caf' };

  /* ====================================================================== *
   * Storage — IndexedDB with an in-memory fallback. Every call is wrapped; a failed write keeps the
   * record in memory for this session (and says so once).
   * ====================================================================== */
  const DB_NAME = 'djbooth';
  const DB_VERSION = 1;
  const STORES = ['tracks', 'audio', 'waveforms', 'crates'];

  /** Schema migrations, one step per version. */
  function upgrade(db, oldVersion) {
    if (oldVersion < 1) {
      for (const s of STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' });
    }
    // if (oldVersion < 2) { … future migrations … }
  }

  const reqP = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error || new Error('request failed')); });
  const txP = (tx) => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error || new Error('transaction failed')); tx.onabort = () => rej(tx.error || new Error('transaction aborted')); });

  const Store = {
    mode: 'none',              // 'idb' | 'memory'
    idb: null,
    mem: {},                   // store → Map(id → record) — the whole DB in memory mode, failed writes in idb mode
    reason: '',
    warned: false,
    async open() {
      for (const s of STORES) this.mem[s] = new Map();
      try {
        if (typeof indexedDB === 'undefined' || !indexedDB || typeof indexedDB.open !== 'function') throw new Error('IndexedDB is not available');
        let late = false;
        const p = new Promise((resolve, reject) => {
          let req;
          try { req = indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { reject(e); return; }
          req.onupgradeneeded = (e) => { try { upgrade(req.result, e.oldVersion || 0); } catch (err) { reject(err); } };
          req.onsuccess = () => { if (late) { try { req.result.close(); } catch (e) { /* ignore */ } } else resolve(req.result); };
          req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
          req.onblocked = () => console.warn('[library] database upgrade is waiting for another tab to close');
        });
        const idb = await withTimeout(p, 6000, 'IndexedDB did not open').catch((e) => { late = true; throw e; });
        idb.onversionchange = () => {
          try { idb.close(); } catch (e) { /* ignore */ }
          this.idb = null; this.mode = 'memory'; this.reason = 'upgraded in another tab';
          toast('The library was updated in another tab. Reload this page to keep saving.', 'warn', 8000);
        };
        for (const s of STORES) if (!idb.objectStoreNames.contains(s)) throw new Error('database schema incomplete');
        this.idb = idb; this.mode = 'idb';
      } catch (e) {
        console.warn('[library] IndexedDB unavailable — keeping the library in memory for this session.', e && e.message);
        this.idb = null; this.mode = 'memory'; this.reason = (e && e.message) || 'unavailable';
      }
      return this.mode;
    },
    async get(store, id) {
      const m = this.mem[store]; if (m && m.has(id)) return m.get(id);
      if (!this.idb) return null;
      try { const tx = this.idb.transaction(store, 'readonly'); return (await reqP(tx.objectStore(store).get(id))) || null; } catch (e) { console.warn('[library] read failed', store, e); return null; }
    },
    async all(store) {
      const out = new Map();
      if (this.idb) {
        try { const tx = this.idb.transaction(store, 'readonly'); for (const r of (await reqP(tx.objectStore(store).getAll())) || []) if (r && r.id != null) out.set(r.id, r); } catch (e) { console.warn('[library] read failed', store, e); }
      }
      for (const [k, v] of this.mem[store] || []) out.set(k, v);
      return [...out.values()];
    },
    async put(store, rec) {
      if (!rec || rec.id == null) return false;
      if (this.idb) {
        try {
          const tx = this.idb.transaction(store, 'readwrite');
          tx.objectStore(store).put(rec);
          await txP(tx);
          this.mem[store].delete(rec.id);
          return true;
        } catch (e) {
          if (store === 'audio' && rec.blob && e && e.name === 'DataCloneError') {
            // some browsers cannot store Blobs: keep the bytes instead
            try { return await this.put(store, { id: rec.id, mime: rec.mime, buf: await rec.blob.arrayBuffer() }); } catch (e2) { /* fall through */ }
          }
          console.warn('[library] write failed', store, e);
          if (!this.warned) {
            this.warned = true;
            const full = e && /quota/i.test((e.name || '') + (e.message || ''));
            toast(full ? 'Browser storage is full: new tracks play this session but are not saved. Remove some tracks to free space.'
              : 'Could not save to browser storage: new changes last until you close this page.', 'warn', 8000);
          }
        }
      }
      this.mem[store].set(rec.id, rec);
      return this.mode === 'memory';
    },
    async del(store, id) {
      this.mem[store] && this.mem[store].delete(id);
      if (!this.idb) return;
      try { const tx = this.idb.transaction(store, 'readwrite'); tx.objectStore(store).delete(id); await txP(tx); } catch (e) { console.warn('[library] delete failed', store, e); }
    },
    async clear() {
      for (const s of STORES) this.mem[s] && this.mem[s].clear();
      if (!this.idb) return;
      try { const tx = this.idb.transaction(STORES, 'readwrite'); for (const s of STORES) tx.objectStore(s).clear(); await txP(tx); } catch (e) { console.warn('[library] clear failed', e); }
    },
  };

  /* ====================================================================== *
   * Keys, BPM, file-name and tag parsing
   * ====================================================================== */
  const NOTE_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  /** Any key notation → {key:'8A', keyName:'Am'} or null.
   *  Camelot (8A, 08A), Open Key (1m / 1d), musical (Am, A minor, F#, Gb maj, Ebm, "C#m"), lowercase minor. */
  function parseKey(s) {
    s = String(s == null ? '' : s).trim().replace(/♯/g, '#').replace(/♭/g, 'b').replace(/\s+/g, ' ');
    if (!s || s.length > 12) return null;
    let m = /^0?(\d{1,2}) ?([AB])$/i.exec(s);
    if (m) {
      const c = U.parseCamelot(+m[1] + m[2].toUpperCase());
      return c && c.pc >= 0 ? { key: c.num + c.letter, keyName: c.name } : null;
    }
    m = /^(\d{1,2}) ?([md])$/.exec(s);                    // Open Key notation
    if (m && +m[1] >= 1 && +m[1] <= 12) {
      const c = U.parseCamelot((((+m[1] + 6) % 12) + 1) + (m[2] === 'm' ? 'A' : 'B'));
      return c ? { key: c.num + c.letter, keyName: c.name } : null;
    }
    m = /^([A-Ga-g])(#|b)? ?(.*)$/.exec(s);
    if (!m) return null;
    let pc = NOTE_PC[m[1].toUpperCase()];
    if (m[2] === '#') pc += 1; else if (m[2] === 'b') pc -= 1;
    const rest = m[3].trim();
    let minor;
    if (rest === '' || rest === 'M' || /^(maj|major|dur)$/i.test(rest)) minor = false;
    else if (rest === 'm' || /^(min|minor|moll)$/i.test(rest)) minor = true;
    else return null;
    if (rest === '' && m[1] === m[1].toLowerCase() && m[1] !== 'b') minor = true; // "am" style lowercase = minor
    pc = ((pc % 12) + 12) % 12;
    return { key: U.camelot(pc, minor), keyName: U.pitchName(pc, minor) };
  }
  function parseBpm(v) {
    if (v == null || v === '') return null;
    const b = parseFloat(String(v).replace(',', '.'));
    return isFinite(b) && b >= 40 && b <= 300 ? round2(b) : null;
  }

  /** "08A - 124 - Artist - Title (Extended Mix).mp3" → {artist, title, key, bpm} */
  function parseFileName(name) {
    let s = String(name || '').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
    const out = { title: '', artist: '', key: null, bpm: null };
    let m = /^0?(\d{1,2}[AB])\s*[-–—]\s*(?:(\d{2,3}(?:\.\d+)?)\s*(?:bpm)?\s*[-–—]\s*)?/i.exec(s);  // key-tagged file names
    if (m && U.parseCamelot(m[1].replace(/^0/, ''))) { out.key = m[1].replace(/^0/, '').toUpperCase(); out.bpm = parseBpm(m[2]); s = s.slice(m[0].length); }
    else if ((m = /^(\d{2,3}(?:\.\d+)?)\s*bpm\s*[-–—]?\s*/i.exec(s))) { out.bpm = parseBpm(m[1]); s = s.slice(m[0].length); }
    s = s.replace(/^(?:\d{1,3}|[A-D]\d{1,2})\s*(?:[-–—.)]\s*|\.\s+)(?=\S)/, '');  // "01 - ", "07. ", "A1) "
    const sep = /\s+[-–—]\s+/.exec(s);
    if (sep) { out.artist = s.slice(0, sep.index).trim(); out.title = s.slice(sep.index + sep[0].length).trim(); }
    else out.title = s;
    if (!out.title) { out.title = out.artist; out.artist = ''; }
    return out;
  }

  const GENRES = ('Blues|Classic Rock|Country|Dance|Disco|Funk|Grunge|Hip-Hop|Jazz|Metal|New Age|Oldies|Other|Pop|R&B|Rap|Reggae|Rock|Techno|' +
    'Industrial|Alternative|Ska|Death Metal|Pranks|Soundtrack|Euro-Techno|Ambient|Trip-Hop|Vocal|Jazz+Funk|Fusion|Trance|Classical|Instrumental|' +
    'Acid|House|Game|Sound Clip|Gospel|Noise|Alternative Rock|Bass|Soul|Punk|Space|Meditative|Instrumental Pop|Instrumental Rock|Ethnic|Gothic|' +
    'Darkwave|Techno-Industrial|Electronic|Pop-Folk|Eurodance|Dream|Southern Rock|Comedy|Cult|Gangsta|Top 40|Christian Rap|Pop/Funk|Jungle|' +
    'Native American|Cabaret|New Wave|Psychedelic|Rave|Showtunes|Trailer|Lo-Fi|Tribal|Acid Punk|Acid Jazz|Polka|Retro|Musical|Rock & Roll|Hard Rock|' +
    'Folk|Folk-Rock|National Folk|Swing|Fast Fusion|Bebop|Latin|Revival|Celtic|Bluegrass|Avantgarde|Gothic Rock|Progressive Rock|Psychedelic Rock|' +
    'Symphonic Rock|Slow Rock|Big Band|Chorus|Easy Listening|Acoustic|Humour|Speech|Chanson|Opera|Chamber Music|Sonata|Symphony|Booty Bass|Primus|' +
    'Groove|Satire|Slow Jam|Club|Tango|Samba|Folklore|Ballad|Power Ballad|Rhythmic Soul|Freestyle|Duet|Punk Rock|Drum Solo|A Cappella|Euro-House|' +
    'Dance Hall|Goa|Drum & Bass|Club-House|Hardcore|Terror|Indie|Britpop|Afro-Punk|Polsk Punk|Beat|Christian Gangsta Rap|Heavy Metal|Black Metal|' +
    'Crossover|Contemporary Christian|Christian Rock|Merengue|Salsa|Thrash Metal|Anime|J-Pop|Synthpop').split('|');
  function id3Genre(g) {
    g = String(g || '').trim();
    let m = /^\((\d{1,3})\)\s*(.*)$/.exec(g);
    if (m) return m[2] ? m[2].trim() : GENRES[+m[1]] || '';
    if ((m = /^(\d{1,3})$/.exec(g))) return GENRES[+m[1]] || '';
    if (g === 'RX') return 'Remix';
    if (g === 'CR') return 'Cover';
    return g;
  }

  const decoders = {};
  function textDecoder(label) {
    if (!decoders[label]) { try { decoders[label] = new TextDecoder(label); } catch (e) { decoders[label] = new TextDecoder('utf-8'); } }
    return decoders[label];
  }
  const syncsafe = (b, o) => ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);
  const be32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
  const le32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  const ascii = (b, o, n) => { let s = ''; for (let i = 0; i < n && o + i < b.length; i++) s += String.fromCharCode(b[o + i]); return s; };
  /** Undo ID3 unsynchronisation (0xFF 0x00 → 0xFF). */
  function unsync(b) {
    const out = new Uint8Array(b.length);
    let n = 0;
    for (let i = 0; i < b.length; i++) { out[n++] = b[i]; if (b[i] === 0xff && b[i + 1] === 0x00) i++; }
    return out.subarray(0, n);
  }
  /** ID3 text frame body → array of strings (v2.4 allows several, separated by NUL). */
  function id3Strings(b) {
    if (!b || !b.length) return [];
    const enc = b[0], d = b.subarray(1);
    const parts = [];
    if (enc === 1 || enc === 2) {
      let label = enc === 2 ? 'utf-16be' : 'utf-16le';
      let i = 0;
      while (i + 1 < d.length) {
        if (d[i] === 0xff && d[i + 1] === 0xfe) { label = 'utf-16le'; i += 2; } else if (d[i] === 0xfe && d[i + 1] === 0xff) { label = 'utf-16be'; i += 2; }
        let j = i;
        while (j + 1 < d.length && !(d[j] === 0 && d[j + 1] === 0)) j += 2;
        parts.push(textDecoder(label).decode(d.subarray(i, Math.min(j, d.length))));
        i = j + 2;
      }
    } else {
      parts.push(...textDecoder(enc === 3 ? 'utf-8' : 'windows-1252').decode(d).split('\u0000'));
    }
    return parts.map(clean).filter(Boolean);
  }
  const ID3_FRAMES = { TIT2: 'title', TT2: 'title', TPE1: 'artist', TP1: 'artist', TALB: 'album', TAL: 'album', TCON: 'genre', TCO: 'genre', TBPM: 'bpm', TBP: 'bpm', TKEY: 'key', TKE: 'key' };
  const validFrameAt = (t, p) => p === t.length || p >= t.length - 1 || t[p] === 0 || (p + 4 <= t.length && /^[A-Z0-9]{4}$/.test(ascii(t, p, 4)));

  /** ID3v2.2 / 2.3 / 2.4 at offset 0 of `u8`. Handles syncsafe sizes, (frame) unsynchronisation, extended headers,
   *  grouping / data-length flags, UTF-16 with BOM, UTF-16BE, UTF-8 and Latin-1 text. */
  function parseId3v2(u8) {
    if (u8.length < 10 || ascii(u8, 0, 3) !== 'ID3') return null;
    const ver = u8[3];
    if (ver < 2 || ver > 4) return null;
    const flags = u8[5];
    const size = syncsafe(u8, 6);
    let tag = u8.subarray(10, Math.min(u8.length, 10 + size));
    if ((flags & 0x80) && ver < 4) tag = unsync(tag);
    let pos = 0;
    if ((flags & 0x40) && ver >= 3) pos = ver === 4 ? syncsafe(tag, 0) : be32(tag, 0) + 4;
    const idLen = ver === 2 ? 3 : 4, hdr = ver === 2 ? 6 : 10;
    const out = {};
    while (pos + hdr <= tag.length) {
      const id = ascii(tag, pos, idLen);
      if (!/^[A-Z0-9]{3,4}$/.test(id)) break;                         // padding reached
      let fsize;
      if (ver === 2) fsize = (tag[pos + 3] << 16) | (tag[pos + 4] << 8) | tag[pos + 5];
      else if (ver === 3) fsize = be32(tag, pos + 4);
      else {
        fsize = syncsafe(tag, pos + 4);
        const plain = be32(tag, pos + 4);                              // some writers stored plain sizes in v2.4
        if (plain !== fsize && !validFrameAt(tag, pos + hdr + fsize) && validFrameAt(tag, pos + hdr + plain)) fsize = plain;
      }
      const fflags = ver === 2 ? 0 : tag[pos + 9];
      let body = tag.subarray(pos + hdr, Math.min(tag.length, pos + hdr + fsize));
      pos += hdr + fsize;
      if (!fsize) continue;
      if (ver === 3) {
        if (fflags & 0xc0) continue;                                   // compressed / encrypted
        if (fflags & 0x20) body = body.subarray(1);                    // grouping id
      } else if (ver === 4) {
        if (fflags & 0x0c) continue;                                   // compressed / encrypted
        if (fflags & 0x40) body = body.subarray(1);
        if (fflags & 0x01) body = body.subarray(4);                    // data length indicator
        if (fflags & 0x02) body = unsync(body);
      }
      const field = ID3_FRAMES[id];
      if (!field || out[field]) continue;
      const vals = id3Strings(body);
      if (!vals.length) continue;
      out[field] = field === 'artist' ? vals.join(', ') : field === 'genre' ? vals.map(id3Genre).filter(Boolean).join(', ') : vals[0];
    }
    if (out.genre) out.genre = id3Genre(out.genre);
    return out;
  }
  function parseId3v1(u8) {
    if (u8.length < 128) return null;
    const o = u8.length - 128;
    if (ascii(u8, o, 3) !== 'TAG') return null;
    const s = (a, n) => clean(textDecoder('windows-1252').decode(u8.subarray(o + a, o + a + n)).replace(/\u0000.*$/, ''));
    const r = { title: s(3, 30), artist: s(33, 30), album: s(63, 30), genre: GENRES[u8[o + 127]] || '' };
    return r.title || r.artist ? r : null;
  }
  /** FLAC metadata: VORBIS_COMMENT block. */
  function parseFlac(u8) {
    let p = 4;
    const out = {};
    for (let guard = 0; p + 4 <= u8.length && guard < 64; guard++) {
      const last = u8[p] & 0x80, type = u8[p] & 0x7f, len = (u8[p + 1] << 16) | (u8[p + 2] << 8) | u8[p + 3];
      p += 4;
      if (type === 4) Object.assign(out, vorbisComments(u8.subarray(p, p + len)));
      p += len;
      if (last) break;
    }
    return out;
  }
  function vorbisComments(b) {
    const out = {};
    let p = 0;
    const vlen = le32(b, p); p += 4 + vlen;
    const n = le32(b, p); p += 4;
    const artists = [];
    for (let i = 0; i < n && p + 4 <= b.length && i < 500; i++) {
      const len = le32(b, p); p += 4;
      const kv = textDecoder('utf-8').decode(b.subarray(p, p + len)); p += len;
      const eq = kv.indexOf('=');
      if (eq < 1) continue;
      const k = kv.slice(0, eq).toUpperCase(), v = clean(kv.slice(eq + 1));
      if (!v) continue;
      if (k === 'TITLE' && !out.title) out.title = v;
      else if (k === 'ARTIST') artists.push(v);
      else if (k === 'ALBUM' && !out.album) out.album = v;
      else if (k === 'GENRE' && !out.genre) out.genre = v;
      else if ((k === 'BPM' || k === 'TEMPO' || k === 'TBPM') && !out.bpm) out.bpm = v;
      else if ((k === 'INITIALKEY' || k === 'KEY' || k === 'TKEY') && !out.key) out.key = v;
    }
    if (artists.length) out.artist = artists.join(', ');
    return out;
  }
  /** RIFF/WAVE (little-endian) or FORM/AIFF (big-endian): LIST/INFO, NAME/AUTH and embedded 'id3 ' chunks. */
  function parseIff(u8, big) {
    const out = {};
    const rd = big ? be32 : le32;
    let p = 12;
    for (let guard = 0; p + 8 <= u8.length && guard < 256; guard++) {
      const id = ascii(u8, p, 4), len = rd(u8, p + 4), body = u8.subarray(p + 8, Math.min(u8.length, p + 8 + len));
      if (id === 'LIST' && ascii(body, 0, 4) === 'INFO') {
        let q = 4;
        while (q + 8 <= body.length) {
          const sid = ascii(body, q, 4), slen = le32(body, q + 4);
          const v = clean(textDecoder('utf-8').decode(body.subarray(q + 8, q + 8 + slen)).replace(/\u0000.*$/, ''));
          const f = { INAM: 'title', IART: 'artist', IPRD: 'album', IGNR: 'genre' }[sid];
          if (f && v && !out[f]) out[f] = v;
          q += 8 + slen + (slen & 1);
        }
      } else if (id === 'id3 ' || id === 'ID3 ') {
        const t = parseId3v2(body); if (t) for (const k in t) if (t[k] && !out[k]) out[k] = t[k];
      } else if (big && (id === 'NAME' || id === 'AUTH')) {
        const v = clean(textDecoder('windows-1252').decode(body));
        if (v) out[id === 'NAME' ? 'title' : 'artist'] = out[id === 'NAME' ? 'title' : 'artist'] || v;
      }
      if (id === 'data' || id === 'SSND') { if (p + 8 + len >= u8.length) break; }
      p += 8 + len + (len & 1);
    }
    return out;
  }
  /** MP4 / M4A: moov.udta.meta.ilst (©nam ©ART ©alb ©gen gnre tmpo). */
  function parseMp4(u8) {
    const out = {};
    const C = String.fromCharCode(0xa9);
    const map = { [C + 'nam']: 'title', [C + 'ART']: 'artist', aART: 'albumArtist', [C + 'alb']: 'album', [C + 'gen']: 'genre' };
    const walk = (s, e, depth) => {
      let p = s;
      while (p + 8 <= e && depth < 8) {
        let size = be32(u8, p);
        const type = ascii(u8, p + 4, 4);
        let hdr = 8;
        if (size === 1) { size = be32(u8, p + 8) * 4294967296 + be32(u8, p + 12); hdr = 16; } else if (size === 0) size = e - p;
        if (size < hdr || p + size > e) break;
        if (type === 'moov' || type === 'udta' || type === 'ilst') walk(p + hdr, p + size, depth + 1);
        else if (type === 'meta') walk(p + hdr + 4, p + size, depth + 1);
        else if (map[type] || type === 'tmpo' || type === 'gnre') {
          const d = p + hdr;                                           // child 'data' atom
          if (ascii(u8, d + 4, 4) === 'data') {
            const dsize = be32(u8, d), kind = be32(u8, d + 8) & 0xffffff, v0 = d + 16, v1 = Math.min(d + dsize, p + size);
            if (type === 'tmpo') { const b = (u8[v0] << 8) | u8[v0 + 1]; if (b) out.bpm = String(b); }
            else if (type === 'gnre') { const g = (u8[v0] << 8) | u8[v0 + 1]; if (g && !out.genre) out.genre = GENRES[g - 1] || ''; }
            else if (kind === 1 || kind === 0) { const v = clean(textDecoder('utf-8').decode(u8.subarray(v0, v1))); if (v && !out[map[type]]) out[map[type]] = v; }
          }
        }
        p += size;
      }
    };
    walk(0, u8.length, 0);
    if (!out.artist && out.albumArtist) out.artist = out.albumArtist;
    delete out.albumArtist;
    return out;
  }
  /** Read whatever tags the file has. Never throws. */
  function readTags(ab) {
    const u8 = new Uint8Array(ab);
    let t = null;
    try {
      const head = ascii(u8, 0, 12);
      if (head.startsWith('ID3')) t = parseId3v2(u8);
      else if (head.startsWith('fLaC')) t = parseFlac(u8);
      else if (head.startsWith('RIFF') && head.slice(8) === 'WAVE') t = parseIff(u8, false);
      else if (head.startsWith('FORM') && /^AIF[FC]$/.test(head.slice(8))) t = parseIff(u8, true);
      else if (head.slice(4, 8) === 'ftyp') t = parseMp4(u8);
    } catch (e) { console.warn('[library] tag read failed', e); t = null; }
    if (!t || (!t.title && !t.artist)) {
      let v1 = null;
      try { v1 = parseId3v1(u8); } catch (e) { v1 = null; }
      if (v1) { t = t || {}; for (const k in v1) if (v1[k] && !t[k]) t[k] = v1[k]; }
    }
    return t || {};
  }

  /* ====================================================================== *
   * Matching references (Spotify / CSV) with audio files
   * ====================================================================== */
  const VERSION_NOISE = /\b(?:original|extended|radio|club|album|single|clean|explicit|dirty|main)\s+(?:mix|edit|version)\b|\b(?:(?:19|20)\d\d\s+)?remaster(?:ed)?(?:\s+(?:19|20)\d\d)?(?:\s+version)?\b/g;
  function titleKey(title) {
    const n = U.normText(title);
    const k = n.replace(VERSION_NOISE, ' ').replace(/\s+/g, ' ').trim();
    return k || n;
  }
  const ARTIST_SPLIT = /\s*(?:,|;|\/|&|\+|\bx\b|\band\b|\bvs\.?|\bfeat\.?|\bft\.?|\bfeaturing\b|\bwith\b)\s*/i;
  function artistSet(a) { return new Set(String(a || '').split(ARTIST_SPLIT).map((x) => U.normText(x)).filter(Boolean)); }
  /** 0 = different songs, 1 = same title (an artist is unknown), 2 = same title and a shared artist. */
  function matchScore(a, b) {
    const ta = titleKey(a.title), tb = titleKey(b.title);
    if (!ta || ta !== tb) return 0;
    const A = artistSet(a.artist), B = artistSet(b.artist);
    if (!A.size || !B.size) return 1;
    for (const x of A) if (B.has(x)) return 2;
    return 0;
  }

  /* ====================================================================== *
   * State
   * ====================================================================== */
  const tracks = [];                                     // DJ.library.tracks (live array)
  const byId = new Map();
  const history = { id: 'history', kind: 'history', name: 'History', trackIds: [] };
  const queueCrate = { id: 'queue', kind: 'queue', name: 'Automix queue', trackIds: [] };
  const queue = queueCrate.trackIds;                     // DJ.library.queue (live array)
  const crates = [history, queueCrate];                  // DJ.library.crates (live array)
  const loadedOn = new Map();                            // trackId → Set(deck)
  const deckTrack = {};                                  // deck → trackId
  const sessionPlayed = new Set();                       // played (deck started) this session
  const pendingAnalysis = new Map();                     // trackId → Promise
  let selectedId = null;
  let lastLoadedDeck = 0;
  let bootDone = false;                                  // app:demo-ready seen (the boot auto-load is not "played")
  let initP = null;
  let inited = false;

  const SOURCES = ['file', 'demo', 'beatlab', 'spotify'];
  function newTrack(o) {
    const t = {
      id: U.uid('t'), title: '', artist: '', album: '', genre: '', duration: 0, bpm: null, firstBeat: 0, key: null, keyName: null,
      gainDb: 0, color: null, rating: 0, plays: 0, lastPlayed: 0, addedAt: Date.now(), hasAudio: false, source: 'file',
      fileName: '', size: 0, mime: '', spotify: null, cues: new Array(8).fill(null), loops: new Array(8).fill(null), cuePoint: null,
      analyzed: false,
    };
    return normTrack(Object.assign(t, o || {}));
  }
  function normTrack(t) {
    t.title = clean(t.title) || 'Untitled';
    t.artist = clean(t.artist); t.album = clean(t.album); t.genre = clean(t.genre);
    if (!SOURCES.includes(t.source)) t.source = 'file';
    t.bpm = isNum(t.bpm) && t.bpm > 20 ? t.bpm : null;
    t.firstBeat = isNum(t.firstBeat) ? t.firstBeat : 0;
    t.duration = isNum(t.duration) && t.duration > 0 ? t.duration : 0;
    const k = t.key ? parseKey(t.key) : null;
    t.key = k ? k.key : null; t.keyName = k ? k.keyName : null;
    t.gainDb = isNum(t.gainDb) ? t.gainDb : 0;
    t.rating = isNum(t.rating) ? U.clamp(Math.round(t.rating), 0, 5) : 0;
    t.plays = isNum(t.plays) ? t.plays : 0;
    t.lastPlayed = isNum(t.lastPlayed) ? t.lastPlayed : 0;
    t.addedAt = isNum(t.addedAt) ? t.addedAt : Date.now();
    t.hasAudio = !!t.hasAudio;
    for (const f of ['cues', 'loops']) { const a = Array.isArray(t[f]) ? t[f].slice(0, 8) : []; while (a.length < 8) a.push(null); t[f] = a.map((x) => (x && typeof x === 'object' ? x : null)); }
    t.cuePoint = isNum(t.cuePoint) ? t.cuePoint : null;
    t.spotify = sanitizeSpotify(t.spotify);
    return t;
  }
  function sanitizeSpotify(s) {
    if (!s || typeof s !== 'object') return null;
    const id = typeof s.id === 'string' && /^[A-Za-z0-9]{8,40}$/.test(s.id) ? s.id : null;
    const uri = typeof s.uri === 'string' && /^spotify:track:[A-Za-z0-9]{8,40}$/.test(s.uri) ? s.uri : (id ? 'spotify:track:' + id : null);
    const url = httpsOnly(s.url) || (id ? 'https://open.spotify.com/track/' + id : null);
    const isrc = typeof s.isrc === 'string' && /^[A-Za-z0-9]{12}$/.test(s.isrc) ? s.isrc.toUpperCase() : null;
    const image = httpsOnly(s.image);
    return id || uri || url || isrc ? { id, uri, url, isrc, image } : null;
  }
  /** Copy of a track for storage (no transient fields). */
  function plainTrack(t) { const o = Object.assign({}, t); delete o.analyzing; return o; }
  function addTrack(t) { if (byId.has(t.id)) return; tracks.push(t); byId.set(t.id, t); }
  const crateById = (id) => crates.find((c) => c.id === id) || null;

  /* ---------- change notification + debounced persistence ---------- */
  let chQueued = false, chTimer = 0, chLast = 0;
  function changed() {
    if (chQueued) return;
    chQueued = true;
    queueMicrotask(() => { chQueued = false; chLast = performance.now(); DJ.bus.emit('library:changed'); });
  }
  /** For high-rate sources (grid edits with the jog): at most ~8 notifications per second. */
  function changedSoon() {
    if (chTimer) return;
    const wait = Math.max(0, 120 - (performance.now() - chLast));
    chTimer = setTimeout(() => { chTimer = 0; changed(); }, wait);
  }
  const dirtyTracks = new Set(), dirtyCrates = new Set();
  let flushTimer = 0;
  function scheduleFlush() { clearTimeout(flushTimer); flushTimer = setTimeout(flushNow, 350); }
  async function flushNow() {
    clearTimeout(flushTimer);
    const ts = [...dirtyTracks]; dirtyTracks.clear();
    const cs = [...dirtyCrates]; dirtyCrates.clear();
    for (const id of ts) { const t = byId.get(id); if (t) await Store.put('tracks', plainTrack(t)); }
    for (const id of cs) { const c = crateById(id); if (c) await Store.put('crates', { id: c.id, kind: c.kind, name: c.name, trackIds: c.trackIds.slice(), createdAt: c.createdAt || 0 }); else await Store.del('crates', id); }
  }
  const markTrack = (t) => { if (t) { dirtyTracks.add(t.id); scheduleFlush(); } };
  const markCrate = (c) => { dirtyCrates.add(typeof c === 'string' ? c : c.id); scheduleFlush(); };
  const emitQueue = () => { markCrate(queueCrate); DJ.bus.emit('library:queue', { queue: queue.slice() }); changed(); };

  /* ====================================================================== *
   * Decoding + caches
   * ====================================================================== */
  let tmpCtx = null;
  function decodeCtx() {
    const e = DJ.engine;
    if (e && e.ctx && typeof e.ctx.decodeAudioData === 'function') return e.ctx;
    if (!tmpCtx) {
      const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      const AC = window.AudioContext || window.webkitAudioContext;
      if (OAC) tmpCtx = new OAC(2, 1, 44100); else if (AC) tmpCtx = new AC(); else throw new Error('This browser cannot decode audio');
    }
    return tmpCtx;
  }
  function decode(ab) {
    return new Promise((resolve, reject) => {
      try {
        const ctx = decodeCtx();
        let done = false;
        const ok = (b) => { if (!done) { done = true; resolve(b); } };
        const bad = (e) => { if (!done) { done = true; reject(e || new Error('decode failed')); } };
        const p = ctx.decodeAudioData(ab, ok, bad);
        if (p && typeof p.then === 'function') p.then(ok, bad);
      } catch (e) { reject(e); }
    });
  }
  /* decoded AudioBuffers, LRU (≤ 6) */
  const BUF_MAX = 6;
  const bufCache = new Map(), bufPending = new Map();
  function cacheBuf(id, buf) {
    bufCache.delete(id); bufCache.set(id, buf);
    while (bufCache.size > BUF_MAX) bufCache.delete(bufCache.keys().next().value);
  }
  /* waveforms, LRU (≤ 16) */
  const wfCache = new Map(), wfPending = new Map();
  function cacheWf(id, wf) {
    wfCache.delete(id); wfCache.set(id, wf);
    while (wfCache.size > 16) wfCache.delete(wfCache.keys().next().value);
  }
  const validWf = (w) => !!(w && w.length > 0 && w.peak && w.low && w.mid && w.high && w.peak.length >= w.length);
  const wfOf = (r) => ({ rate: r.rate || 150, length: r.length, peak: r.peak, low: r.low, mid: r.mid, high: r.high });
  async function storeWaveform(id, wf) {
    if (!validWf(wf)) return;
    cacheWf(id, wfOf(wf));
    await Store.put('waveforms', Object.assign({ id }, wfOf(wf)));
  }

  async function getAudioBuffer(id) {
    if (bufCache.has(id)) { const b = bufCache.get(id); cacheBuf(id, b); return b; }
    if (bufPending.has(id)) return bufPending.get(id);
    const t = byId.get(id);
    if (!t) throw new Error('That track is no longer in the library');
    if (!t.hasAudio) throw new Error('This track has no audio file yet');
    const p = (async () => {
      const rec = await Store.get('audio', id);
      if (!rec || !(rec.blob || rec.buf)) {
        t.hasAudio = false; markTrack(t); changed();
        throw new Error('The audio for “' + t.title + '” is no longer stored. Link the file again.');
      }
      const ab = rec.blob ? await rec.blob.arrayBuffer() : rec.buf.slice(0);
      const buf = await decode(ab);
      cacheBuf(id, buf);
      return buf;
    })();
    bufPending.set(id, p);
    try { return await p; } finally { bufPending.delete(id); }
  }

  async function getWaveform(id) {
    const t = byId.get(id);
    if (!t || !t.hasAudio) return null;
    if (wfCache.has(id)) { const w = wfCache.get(id); cacheWf(id, w); return w; }
    if (pendingAnalysis.has(id)) {
      try { await pendingAnalysis.get(id); } catch (e) { /* analysis failed — compute below */ }
      if (wfCache.has(id)) return wfCache.get(id);
    }
    try { const rec = await Store.get('waveforms', id); if (validWf(rec)) { const w = wfOf(rec); cacheWf(id, w); return w; } } catch (e) { /* compute */ }
    const A = DJ.analysis;
    if (!A || (typeof A.waveformAsync !== 'function' && typeof A.waveformOf !== 'function')) return null;
    if (wfPending.has(id)) return wfPending.get(id);
    const p = (async () => {
      try {
        const buf = await getAudioBuffer(id);
        const wf = typeof A.waveformAsync === 'function' ? await A.waveformAsync(buf) : A.waveformOf(buf);
        if (!validWf(wf)) return null;
        await storeWaveform(id, wf);
        return wfCache.get(id) || null;
      } catch (e) { console.warn('[library] waveform failed', e); return null; }
    })();
    wfPending.set(id, p);
    try { return await p; } finally { wfPending.delete(id); }
  }

  /* ====================================================================== *
   * Analysis (BPM / grid / key / loudness / waveform)
   * ====================================================================== */
  /** o: {tags, hint (from the file name), keep:{bpm, firstBeat, key, keyName} (exact values from the Beat Lab), onProgress} */
  function startAnalysis(t, buf, o) {
    const p = analyzeTrack(t, buf, o || {}).finally(() => { if (pendingAnalysis.get(t.id) === p) pendingAnalysis.delete(t.id); });
    pendingAnalysis.set(t.id, p);
    return p;
  }
  async function analyzeTrack(t, buf, o) {
    t.analyzing = true; changed();
    let res = null;
    const A = DJ.analysis;
    if (A && typeof A.analyze === 'function') {
      try { res = await A.analyze(buf, { id: t.id, onProgress: o.onProgress }); } catch (e) { console.warn('[library] analysis failed for', t.title, e); res = null; }
    }
    if (!byId.has(t.id)) return t;                     // removed meanwhile
    const keep = o.keep || {};
    const tagBpm = parseBpm(o.tags && o.tags.bpm) || (o.hint && o.hint.bpm) || null;
    const tagKey = parseKey(o.tags && o.tags.key) || parseKey(o.hint && o.hint.key);
    const resFirst = res && isNum(res.firstBeat) ? res.firstBeat : 0;
    if (keep.bpm) { t.bpm = keep.bpm; t.firstBeat = isNum(keep.firstBeat) ? keep.firstBeat : resFirst; }
    else if (res && res.bpm) { t.bpm = Math.round(res.bpm * 1000) / 1000; t.firstBeat = resFirst; }
    else if (tagBpm) { t.bpm = tagBpm; t.firstBeat = resFirst; }    // embedded TBPM only when analysis has none
    else { t.firstBeat = resFirst; }                                  // keep a reference's Spotify tempo, if any
    if (keep.key) { t.key = keep.key; t.keyName = keep.keyName || (parseKey(keep.key) || {}).keyName || null; }
    else if (res && res.key) { t.key = res.key; t.keyName = res.keyName || (parseKey(res.key) || {}).keyName || null; }
    else if (tagKey) { t.key = tagKey.key; t.keyName = tagKey.keyName; }
    if (res) { t.gainDb = isNum(res.gainDb) ? round2(res.gainDb) : 0; t.analyzed = true; }
    if (res && validWf(res.waveform)) await storeWaveform(t.id, res.waveform);
    delete t.analyzing;
    markTrack(t); changed();
    return t;
  }

  /* ====================================================================== *
   * Import (audio files, track lists) with a non-blocking progress panel
   * ====================================================================== */
  const Imp = {
    el: null, list: null, title: null, rows: [], hideT: 0,
    ensure() {
      if (this.el && this.el.isConnected) return;
      this.title = h('div', { class: 'lb-imp-title', text: 'Importing' });
      this.list = h('div', { class: 'lb-imp-list' });
      this.el = h('section', { class: 'lb-imp', 'aria-label': 'Import progress', 'aria-live': 'polite' },
        h('div', { class: 'lb-imp-head' }, this.title,
          h('button', { class: 'dj-icon-btn lb-imp-x', type: 'button', 'aria-label': 'Close the import list', text: '×', onclick: () => this.close() })),
        this.list);
      document.body.append(this.el);
    },
    close() { clearTimeout(this.hideT); if (this.el) this.el.remove(); this.el = null; this.rows = []; },
    row(name) {
      this.ensure();
      clearTimeout(this.hideT);
      const stage = h('span', { class: 'lb-imp-stage', text: 'Waiting' });
      const bar = h('i');
      const el = h('div', { class: 'lb-imp-row' }, h('div', { class: 'lb-imp-name', text: name }), stage, h('div', { class: 'lb-imp-bar' }, bar));
      this.list.append(el);
      const r = {
        el, state: 'wait',
        stage(txt, p) { stage.textContent = txt; if (p != null) bar.style.width = Math.round(U.clamp(p, 0, 1) * 100) + '%'; },
        progress(p) { bar.style.width = Math.round(U.clamp(p, 0, 1) * 100) + '%'; stage.textContent = 'Analysing beat grid, key and loudness · ' + Math.round(p * 100) + '%'; },
        done(txt, kind) { r.state = kind || 'ok'; el.classList.add(kind || 'ok'); stage.textContent = txt; bar.style.width = '100%'; Imp.update(); },
      };
      this.rows.push(r);
      this.update();
      el.scrollIntoView && el.scrollIntoView({ block: 'nearest' });
      return r;
    },
    update() {
      if (!this.el) return;
      const n = this.rows.length, done = this.rows.filter((r) => r.state !== 'wait').length;
      const errs = this.rows.filter((r) => r.state === 'err').length;
      this.title.textContent = done < n ? 'Importing ' + (done + 1) + ' of ' + n : (errs ? 'Imported ' + (n - errs) + ' of ' + n + ' · ' + plural(errs, 'problem') : 'Import finished · ' + plural(n, 'file'));
      clearTimeout(this.hideT);
      if (done === n && !errs) this.hideT = setTimeout(() => this.close(), 4500);
    },
  };

  const jobs = [];
  let pumping = false;
  /** Import File objects. Audio → library tracks; .csv/.txt → DJ.spotify.importText (imported playlist crate).
   *  opts.attachTo = track id (give that reference its audio). Resolves the resulting tracks. */
  async function importFiles(files, opts) {
    await ready();
    opts = opts || {};
    files = [...(files || [])].filter(Boolean);
    const texts = files.filter(isTextFile), audios = files.filter(isAudioFile);
    const skipped = files.length - texts.length - audios.length;
    if (skipped) toast('Skipped ' + plural(skipped, 'file') + ' that ' + (skipped === 1 ? 'is' : 'are') + ' not music or a track list.', 'warn');
    const out = [];
    for (const f of texts) {
      if (!DJ.spotify || typeof DJ.spotify.importText !== 'function') { toast('Track list import is not available right now.', 'warn'); break; }
      try {
        const refs = await DJ.spotify.importText(f);
        for (const r of refs || []) { const t = r && r.trackId && byId.get(r.trackId); if (t && !out.includes(t)) out.push(t); }
      } catch (e) { toast('Could not import ' + f.name + ': ' + ((e && e.message) || 'unknown error'), 'error'); }
    }
    if (audios.length) {
      const results = await Promise.all(audios.map((file) => new Promise((resolve) => {
        jobs.push({ file, opts, resolve, row: Imp.row(file.name) });
        pump();
      })));
      for (const t of results) if (t && !out.includes(t)) out.push(t);
      if (audios.length && Store.mode === 'idb' && navigator.storage && navigator.storage.persist) {
        try { navigator.storage.persist().catch(() => {}); } catch (e) { /* not supported */ }
      }
    }
    return out;
  }
  async function pump() {
    if (pumping) return;
    pumping = true;
    while (jobs.length) {
      const j = jobs.shift();
      let t = null;
      try { t = await importOne(j.file, j.row, j.opts); } catch (e) {
        console.warn('[library] import failed', j.file && j.file.name, e);
        j.row.done((e && e.message) || 'Could not import this file', 'err');
      }
      j.resolve(t);
    }
    pumping = false;
  }

  /** Find the reference track (no audio) an imported file belongs to. */
  function findReferenceFor(meta) {
    let best = null, bestScore = 0, weak = [];
    for (const t of tracks) {
      if (t.hasAudio) continue;
      const s = matchScore(meta, t);
      if (s === 2 && bestScore < 2) { best = t; bestScore = 2; }
      else if (s === 1) weak.push(t);
    }
    if (best) return best;
    return weak.length === 1 && titleKey(meta.title).length >= 4 ? weak[0] : null;
  }

  async function importOne(file, row, opts) {
    const target0 = opts.attachTo ? byId.get(opts.attachTo) : null;
    if (opts.attachTo && !target0) throw new Error('That track is no longer in the library');
    if (!target0) {
      const dup = tracks.find((t) => t.hasAudio && t.fileName === file.name && t.size === file.size && t.source === 'file');
      if (dup) { row.done('Already in your library', 'skip'); return dup; }
    }
    row.stage('Reading file', 0.03);
    const ab = await file.arrayBuffer();
    const tags = readTags(ab);
    const fromName = parseFileName(file.name);
    const meta = {
      title: clean(tags.title) || fromName.title || file.name,
      artist: clean(tags.artist) || (clean(tags.title) ? '' : fromName.artist) || '',
      album: clean(tags.album), genre: clean(tags.genre),
    };
    if (!meta.artist && tags.title && fromName.artist && matchScore({ title: tags.title }, { title: fromName.title }) >= 1) meta.artist = fromName.artist;
    const target = target0 || findReferenceFor(meta);
    row.stage('Decoding audio', 0.08);
    let buf;
    try { buf = await decode(ab); } catch (e) {
      throw new Error("Your browser can't decode this file" + (extOf(file.name) ? ' (.' + extOf(file.name) + ')' : '') + '. Try MP3, WAV, AAC/M4A, FLAC or OGG.');
    }
    if (!buf || !buf.length) throw new Error('This file has no audio.');
    let t;
    if (target) {
      t = target;
      t.hasAudio = true; t.fileName = file.name; t.size = file.size; t.mime = file.type || MIME[extOf(file.name)] || '';
      t.duration = buf.duration;
      if (!t.title || t.title === 'Untitled') t.title = meta.title;
      if (!t.artist) t.artist = meta.artist;
      if (!t.album) t.album = meta.album;
      if (!t.genre) t.genre = meta.genre;
      t.analyzed = false;
      bufCache.delete(t.id); wfCache.delete(t.id); Store.del('waveforms', t.id);
    } else {
      t = newTrack(Object.assign(meta, { source: 'file', hasAudio: true, fileName: file.name, size: file.size, mime: file.type || MIME[extOf(file.name)] || '', duration: buf.duration }));
    }
    cacheBuf(t.id, buf);
    // keep the original file bytes (not a re-encode) so nothing is lost
    await Store.put('audio', { id: t.id, mime: t.mime, blob: file.slice(0, file.size, t.mime || file.type) });
    if (!target) addTrack(t);
    await Store.put('tracks', plainTrack(t));
    changed();
    row.stage('Analysing beat grid, key and loudness', 0.12);
    await startAnalysis(t, buf, { tags, hint: fromName, onProgress: (p) => row.progress(p) });
    const facts = [t.bpm ? U.fmtBpm(t.bpm) + ' BPM' : 'no steady beat', t.key || null].filter(Boolean).join(' · ');
    row.done(target ? 'Linked to “' + t.title + '” · ' + facts : facts, 'ok');
    return t;
  }

  /** Background analysis for tracks stored before their analysis finished (or before DJ.analysis existed). */
  let backlogRunning = false;
  async function analyzeBacklog() {
    if (backlogRunning || !DJ.analysis) return;
    backlogRunning = true;
    try {
      for (const t of tracks.slice()) {
        if (!byId.has(t.id) || !t.hasAudio || t.analyzed || pendingAnalysis.has(t.id)) continue;
        let buf;
        try { buf = await getAudioBuffer(t.id); } catch (e) { continue; }
        const keep = t.source === 'demo' || t.source === 'beatlab' ? { bpm: t.bpm, firstBeat: t.firstBeat, key: t.key, keyName: t.keyName } : null;
        await startAnalysis(t, buf, { keep: keep || {} }).catch(() => {});
        await U.sleep(50);
      }
    } finally { backlogRunning = false; }
  }

  /** Demo tracks and Beat Lab renders (stored as WAV). meta: {title, artist, genre, source, bpm, firstBeat, key}. */
  async function addBuffer(buf, meta) {
    await ready();
    meta = meta || {};
    if (!buf || !buf.length) throw new Error('Empty audio');
    const src = SOURCES.includes(meta.source) ? meta.source : 'beatlab';
    const blob = U.encodeWav(buf);
    const title = clean(meta.title) || (src === 'demo' ? 'Demo beat' : 'Beat Lab beat');
    const t = newTrack({
      title, artist: clean(meta.artist) || (src === 'demo' ? 'Beat Lab demo' : 'Beat Lab'), album: clean(meta.album), genre: clean(meta.genre),
      source: src, hasAudio: true, fileName: title.replace(/[\\/:*?"<>|]+/g, ' ').trim() + '.wav', size: blob.size, mime: 'audio/wav',
      duration: buf.duration, bpm: parseBpm(meta.bpm), firstBeat: isNum(meta.firstBeat) ? meta.firstBeat : 0, key: meta.key || null,
    });
    cacheBuf(t.id, buf);
    await Store.put('audio', { id: t.id, mime: 'audio/wav', blob });
    addTrack(t);
    await Store.put('tracks', plainTrack(t));
    changed();
    // waveform + loudness (and grid/key when not given) in the background; getWaveform() waits for it
    startAnalysis(t, buf, { keep: { bpm: t.bpm, firstBeat: t.bpm ? t.firstBeat : undefined, key: t.key, keyName: t.keyName } }).catch((e) => console.warn('[library] analysis', e));
    return t;
  }

  /** Spotify / CSV entries without audio. Existing tracks (same Spotify id, or same title + artist) are reused, so
   *  a reference that matches a file you already imported points straight at it. Resolves Track[] aligned with refs.
   *  crateName → imported playlist crate (replaced on re-import; opts.append adds instead). */
  async function addReferences(refs, crateName, opts) {
    await ready();
    opts = opts || {};
    const out = [];
    let created = 0;
    const dirty = new Set();
    for (const r of refs || []) {
      if (!r || typeof r !== 'object' || !(clean(r.title) || (r.spotify && r.spotify.id))) { out.push(null); continue; }
      const sp = sanitizeSpotify(r.spotify);
      const probe = { title: clean(r.title), artist: clean(r.artist) };
      let t = (sp && sp.id && tracks.find((x) => x.spotify && x.spotify.id === sp.id)) || null;
      if (!t && probe.title) {
        let best = null;
        for (const x of tracks) { if (matchScore(probe, x) === 2 && (!best || (x.hasAudio && !best.hasAudio))) best = x; }
        t = best;
      }
      const k = parseKey(r.key);
      if (t) {
        if (!t.spotify && sp) { t.spotify = sp; dirty.add(t); }
        if (!t.bpm && parseBpm(r.bpm)) { t.bpm = parseBpm(r.bpm); dirty.add(t); }
        if (!t.key && k) { t.key = k.key; t.keyName = k.keyName; dirty.add(t); }
        if (!t.album && r.album) { t.album = clean(r.album); dirty.add(t); }
        if (!t.duration && isNum(+r.duration) && +r.duration > 0) { t.duration = +r.duration; dirty.add(t); }
      } else {
        t = newTrack({
          title: probe.title || 'Unknown title', artist: probe.artist, album: clean(r.album), genre: clean(r.genre),
          duration: isNum(+r.duration) ? +r.duration : 0, bpm: parseBpm(r.bpm), key: k ? k.key : null,
          hasAudio: false, source: 'spotify', spotify: sp,
        });
        addTrack(t); dirty.add(t); created++;
      }
      out.push(t);
    }
    for (const t of dirty) await Store.put('tracks', plainTrack(t));
    if (crateName) {
      const name = clean(crateName).slice(0, 80) || 'Imported playlist';
      let c = crates.find((x) => x.kind === 'spotify' && x.name.toLowerCase() === name.toLowerCase());
      if (!c) { c = { id: U.uid('c'), kind: 'spotify', name, trackIds: [], createdAt: Date.now() }; crates.push(c); }
      const ids = [];
      for (const t of out) if (t && !ids.includes(t.id)) ids.push(t.id);
      if (opts.append) { for (const id of ids) if (!c.trackIds.includes(id)) c.trackIds.push(id); }
      else c.trackIds.splice(0, c.trackIds.length, ...ids);
      markCrate(c);
      lastImportedCrate = c.id;
    }
    changed();
    out.created = created;
    return out;
  }
  let lastImportedCrate = null;

  /** Give a reference track its audio file. */
  async function attachAudio(trackId, file) {
    if (!byId.has(trackId)) throw new Error('That track is no longer in the library');
    if (!isAudioFile(file)) throw new Error('Choose an audio file (MP3, WAV, AAC/M4A, FLAC, OGG…).');
    const res = await importFiles([file], { attachTo: trackId });
    const t = res && res[0];
    if (!t || !t.hasAudio) throw new Error('Could not use that file');
    return t;
  }
  /** Possible audio files in the library for a reference track (best first). */
  function findAudioMatches(ref) {
    const out = [];
    for (const t of tracks) {
      if (!t.hasAudio || t.id === ref.id) continue;
      const s = matchScore(ref, t);
      if (s) out.push({ t, s });
      else {
        const a = titleKey(ref.title), b = titleKey(t.title);
        if (a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a))) out.push({ t, s: 0.5 });
      }
    }
    return out.sort((x, y) => y.s - x.s).slice(0, 8).map((x) => x.t);
  }
  /** Use an existing audio track for a reference: crates point at the audio track, which inherits the Spotify info. */
  async function linkToExisting(refId, audioId) {
    const ref = byId.get(refId), a = byId.get(audioId);
    if (!ref || !a || !a.hasAudio) throw new Error('Track not found');
    if (!a.spotify && ref.spotify) a.spotify = ref.spotify;
    if (!a.bpm && ref.bpm) a.bpm = ref.bpm;
    for (const c of crates) {
      let hit = false;
      for (let i = c.trackIds.length - 1; i >= 0; i--) {
        if (c.trackIds[i] !== refId) continue;
        hit = true;
        if (c.trackIds.includes(audioId)) c.trackIds.splice(i, 1); else c.trackIds[i] = audioId;
      }
      if (hit) markCrate(c);
    }
    markTrack(a);
    await remove(refId, { keepInCrates: true });
    if (selectedId == null || selectedId === refId) selectedId = audioId;
    changed();
    return a;
  }
  /** Link every reference in a crate whose title + artist match a file in the library. Resolves the count. */
  async function autoMatchCrate(crateId) {
    const c = crateById(crateId);
    if (!c) return 0;
    let n = 0;
    for (const id of c.trackIds.slice()) {
      const t = byId.get(id);
      if (!t || t.hasAudio) continue;
      const best = tracks.find((x) => x.hasAudio && x.id !== id && matchScore(t, x) === 2);
      if (best) { await linkToExisting(id, best.id); n++; }
    }
    return n;
  }

  async function update(id, patch) {
    const t = byId.get(id);
    if (!t) throw new Error('That track is no longer in the library');
    patch = patch || {};
    for (const k of Object.keys(patch)) if (k !== 'id') t[k] = patch[k];
    if ('key' in patch && !('keyName' in patch)) { const p = parseKey(t.key); t.key = p ? p.key : null; t.keyName = p ? p.keyName : null; }
    if ('title' in patch) t.title = clean(t.title) || 'Untitled';
    if ('artist' in patch) t.artist = clean(t.artist);
    markTrack(t); changed();
    return t;
  }

  async function remove(id, o) {
    const t = byId.get(id);
    if (!t) return false;
    byId.delete(id);
    const i = tracks.indexOf(t); if (i >= 0) tracks.splice(i, 1);
    let q = false;
    if (!(o && o.keepInCrates)) {
      for (const c of crates) {
        const before = c.trackIds.length;
        for (let k = c.trackIds.length - 1; k >= 0; k--) if (c.trackIds[k] === id) c.trackIds.splice(k, 1);
        if (c.trackIds.length !== before) { markCrate(c); if (c === queueCrate) q = true; }
      }
    }
    bufCache.delete(id); wfCache.delete(id); dirtyTracks.delete(id);
    if (selectedId === id) selectedId = null;
    await Store.del('tracks', id); await Store.del('audio', id); await Store.del('waveforms', id);
    if (q) emitQueue();
    changed();
    return true;
  }

  async function clearAll() {
    await ready();
    tracks.splice(0); byId.clear();
    history.trackIds.splice(0); queue.splice(0);
    crates.splice(2);
    bufCache.clear(); wfCache.clear(); dirtyTracks.clear(); dirtyCrates.clear();
    selectedId = null;
    await Store.clear();
    emitQueue(); changed();
  }

  /* ---------- selection ---------- */
  function select(id, o) {
    if (id != null && !byId.has(id)) return;
    if (selectedId === id) { if (o && o.reveal) UI.reveal(id); return; }
    selectedId = id == null ? null : id;
    UI.selectionChanged(o);
    DJ.bus.emit('library:selected', { track: selectedId ? byId.get(selectedId) : null });
  }
  const selected = () => (selectedId && byId.get(selectedId)) || null;

  /* ---------- crates ---------- */
  function createCrate(name, trackIds) {
    const n = clean(name).slice(0, 80) || 'New crate';
    const c = { id: U.uid('c'), kind: 'crate', name: n, trackIds: [], createdAt: Date.now() };
    for (const id of trackIds || []) if (byId.has(id) && !c.trackIds.includes(id)) c.trackIds.push(id);
    crates.push(c); markCrate(c); changed();
    return c;
  }
  function renameCrate(id, name) {
    const c = crateById(id);
    if (!c || (c.kind !== 'crate' && c.kind !== 'spotify')) return false;
    const n = clean(name).slice(0, 80);
    if (!n) return false;
    c.name = n; markCrate(c); changed();
    return true;
  }
  function deleteCrate(id) {
    const i = crates.findIndex((c) => c.id === id && (c.kind === 'crate' || c.kind === 'spotify'));
    if (i < 0) return false;
    crates.splice(i, 1); markCrate(id); changed();
    return true;
  }
  function addToCrate(crateId, ids) {
    const c = crateById(crateId);
    if (!c) return 0;
    if (c === queueCrate) { let n = 0; for (const id of [].concat(ids)) if (enqueue(id, { quiet: true })) n++; return n; }
    let n = 0;
    for (const id of [].concat(ids)) if (byId.has(id) && !c.trackIds.includes(id)) { c.trackIds.push(id); n++; }
    if (n) { markCrate(c); changed(); }
    return n;
  }
  function removeFromCrate(crateId, id) {
    const c = crateById(crateId);
    if (!c) return false;
    const i = c.trackIds.indexOf(id);
    if (i < 0) return false;
    c.trackIds.splice(i, 1);
    if (c === queueCrate) emitQueue(); else { markCrate(c); changed(); }
    return true;
  }

  /* ---------- automix queue ---------- */
  function enqueue(id, o) {
    const t = byId.get(id);
    if (!t) return false;
    if (!t.hasAudio) { if (!(o && o.quiet)) toast('“' + t.title + '” has no audio yet. Link a file to it before queueing it.', 'warn'); return false; }
    if (queue.includes(id)) { if (!(o && o.quiet)) toast('“' + t.title + '” is already in the automix queue.'); return false; }
    queue.push(id);
    emitQueue();
    if (!(o && o.quiet)) toast('Queued “' + t.title + '” · position ' + queue.length, 'ok');
    return true;
  }
  function dequeue() {
    while (queue.length) {
      const t = byId.get(queue.shift());
      if (t && t.hasAudio) { emitQueue(); return t; }
    }
    emitQueue();
    return null;
  }
  function peekQueue() { for (const id of queue) { const t = byId.get(id); if (t && t.hasAudio) return t; } return null; }
  function queueMove(id, to) {
    const i = queue.indexOf(id);
    if (i < 0) return false;
    to = U.clamp(Math.round(to), 0, queue.length - 1);
    if (to === i) return false;
    queue.splice(i, 1); queue.splice(to, 0, id);
    emitQueue();
    return true;
  }
  const queueRemove = (id) => removeFromCrate('queue', id);
  function queueClear() { queue.splice(0); emitQueue(); }

  /* ---------- history ---------- */
  function addHistory(id) {
    const i = history.trackIds.indexOf(id);
    if (i >= 0) history.trackIds.splice(i, 1);
    history.trackIds.unshift(id);
    if (history.trackIds.length > 500) history.trackIds.length = 500;
    markCrate(history);
  }
  function clearHistory() { history.trackIds.splice(0); markCrate(history); changed(); }

  /* ====================================================================== *
   * Suggestions
   * ====================================================================== */
  /** The deck to match against: the tempo master, else a playing deck, else the last loaded deck. */
  function masterContext() {
    const E = DJ.engine;
    if (!E || typeof E.deckInfo !== 'function') return null;
    const info = (n) => { try { return E.deckInfo(n); } catch (e) { return null; } };
    let m = 0;
    try { m = typeof E.masterDeck === 'function' ? E.masterDeck() || 0 : 0; } catch (e) { m = 0; }
    let I = m ? info(m) : null;
    if (!I || !I.track) {
      m = 0; I = null;
      for (const n of DJ.DECKS) { const x = info(n); if (x && x.track && x.playing) { m = n; I = x; break; } }
      if (!I && lastLoadedDeck) { const x = info(lastLoadedDeck); if (x && x.track) { m = lastLoadedDeck; I = x; } }
      if (!I) for (const n of DJ.DECKS) { const x = info(n); if (x && x.track) { m = n; I = x; break; } }
    }
    if (!I || !I.track) return null;
    const t = byId.get(I.track.id) || I.track;
    const bpm = isNum(I.bpm) && I.bpm > 0 ? I.bpm : t.bpm || null;
    return { deck: m, track: t, bpm, key: t.key || null };
  }
  /** Signed % tempo difference of `b` relative to `a`, choosing half/double time like U.bpmDiff. */
  function bpmDelta(a, b) {
    if (!a || !b) return null;
    let best = null;
    for (const f of [0.5, 1, 2]) { const d = ((b * f) / a - 1) * 100; if (best == null || Math.abs(d) < Math.abs(best)) best = d; }
    return best;
  }
  function scoreTrack(t, ctx, now) {
    let s = 0;
    const k = ctx && ctx.key && t.key ? U.keyCompat(ctx.key, t.key) : -1;
    s += k === 3 ? 3 : k === 2 ? 2.4 : k === 1 ? 1.2 : k === 0 ? 0 : 0.6;
    const d = ctx && ctx.bpm && t.bpm ? U.bpmDiff(ctx.bpm, t.bpm) : null;
    if (d == null) s += 0.5;
    else if (d <= 6) s += 3 - d * 0.25;                  // ≤ 6 % is mixable: 3 … 1.5
    else if (d <= 12) s += 1.5 * (12 - d) / 6 * 0.5;     // stretchy
    if (sessionPlayed.has(t.id)) s -= 4;
    else if (t.lastPlayed && now - t.lastPlayed < 6 * 3600e3) s -= 2.5;
    else if (t.lastPlayed && now - t.lastPlayed < 3 * 86400e3) s -= 0.6;
    else if (!t.plays) s += 0.4;
    if (t.hasAudio) s += 4;
    return s;
  }
  /** Best next tracks for the master deck: key compatibility + BPM closeness + not recently played + has audio. */
  function suggest(n) {
    n = n == null ? 8 : n;
    const ctx = masterContext();
    const now = Date.now();
    const scored = [];
    for (const t of tracks) {
      if (loadedOn.has(t.id) && loadedOn.get(t.id).size) continue;
      scored.push({ t, s: scoreTrack(t, ctx, now) });
    }
    // tracks that can play always rank ahead of references (automix loads suggest()[0])
    scored.sort((a, b) => (b.t.hasAudio ? 1 : 0) - (a.t.hasAudio ? 1 : 0) || b.s - a.s || b.t.addedAt - a.t.addedAt);
    return scored.slice(0, n).map((x) => x.t);
  }

  /* ====================================================================== *
   * Loading onto decks
   * ====================================================================== */
  const isPlaying = (n) => ctlGet('d' + n + '.playing') > 0;
  /** The first stopped deck: empty visible decks first, then any stopped deck (left layer, right layer, others). */
  function firstStoppedDeck() {
    const L = ctlGet('L.deck') || 1, R = ctlGet('R.deck') || 2;
    const order = [L, R];
    for (const n of DJ.DECKS) if (!order.includes(n)) order.push(n);
    for (const n of [L, R]) if (!ctlGet('d' + n + '.loaded')) return n;
    for (const n of order) if (!isPlaying(n)) return n;
    return 0;
  }
  /** The idle side for suggestions: the active deck opposite the master, if it is stopped. */
  function idleDeck() {
    const ctx = masterContext();
    const L = ctlGet('L.deck') || 1, R = ctlGet('R.deck') || 2;
    if (ctx) { const other = ctx.deck % 2 === 1 ? R : L; if (!isPlaying(other)) return other; }
    return firstStoppedDeck();
  }
  let loadConfirm = null;
  /** The one entry point for loading by id. opts.guard: ask for a second press before replacing a playing deck.
   *  Resolves the track, or null when it was not loaded (a message was shown). */
  async function loadToDeck(id, n, opts) {
    n = +n;
    if (!DJ.DECKS.includes(n)) throw new Error('No deck ' + n);
    const t = byId.get(id);
    if (!t) { toast('That track is no longer in the library.', 'warn'); return null; }
    if (!t.hasAudio) { offerLink(t, n); return null; }
    const E = DJ.engine;
    if (!E || typeof E.loadTrack !== 'function') { toast('The audio engine is not available, so tracks cannot be loaded.', 'error'); return null; }
    if (opts && opts.guard && isPlaying(n)) {
      const now = performance.now();
      if (!loadConfirm || loadConfirm.deck !== n || loadConfirm.id !== id || now - loadConfirm.at > 3000) {
        loadConfirm = { deck: n, id, at: now };
        toast('Deck ' + n + ' is playing. Press LOAD ' + n + ' again to replace it.', 'warn');
        return null;
      }
    }
    loadConfirm = null;
    try { await E.loadTrack(n, t); } catch (e) {
      console.warn('[library] load failed', e);   // the engine shows its own message
      return null;
    }
    bumpPlay(t, n);
    return t;
  }
  const bumpGuard = new Map();
  function bumpPlay(t, n) {
    const k = t.id + '@' + n, now = performance.now();
    if (bumpGuard.has(k) && now - bumpGuard.get(k) < 1500) return;
    bumpGuard.set(k, now);
    t.plays = (t.plays || 0) + 1;
    t.lastPlayed = Date.now();
    addHistory(t.id);
    markTrack(t); changed();
  }
  /** Reference track loaded: say why, and offer to link a file (then load it there). */
  function offerLink(t, n) {
    const root = document.getElementById('toasts');
    const msg = '“' + t.title + '” has no audio yet. Spotify songs can\'t be played in a DJ app — link a file you own.';
    if (!root) { toast(msg, 'warn'); return; }
    const el = h('div', { class: 'dj-toast dj-toast-warn lb-toast', role: 'status' });
    const close = () => { el.classList.remove('in'); setTimeout(() => el.remove(), 250); };
    el.append(h('span', { class: 'lb-toast-msg', text: msg }), h('span', { class: 'lb-toast-acts' },
      h('button', { class: 'dj-btn dj-btn-small', type: 'button', text: 'Link file…', onclick: () => { close(); pickLinkFile(t.id, n); } }),
      h('button', { class: 'dj-btn dj-btn-small', type: 'button', text: 'Find audio', onclick: () => { close(); openFindAudio(t, n); } }),
      h('button', { class: 'dj-icon-btn', type: 'button', 'aria-label': 'Dismiss', text: '×', onclick: close })));
    root.append(el);
    requestAnimationFrame(() => el.classList.add('in'));
    let timer = setTimeout(close, 9000);
    el.addEventListener('pointerenter', () => clearTimeout(timer));
    el.addEventListener('pointerleave', () => { clearTimeout(timer); timer = setTimeout(close, 4000); });
  }
  let linkInput = null;
  /** File picker that links the chosen file to a track (and loads it on deck n when given). */
  function pickLinkFile(trackId, n) {
    if (!linkInput) {
      linkInput = h('input', { type: 'file', accept: 'audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg,.opus,.aiff,.aif', hidden: true, 'aria-hidden': 'true' });
      document.body.append(linkInput);
    }
    linkInput.value = '';
    linkInput.onchange = async () => {
      const f = linkInput.files && linkInput.files[0];
      if (!f) return;
      try {
        const t = await attachAudio(trackId, f);
        toast('Linked “' + f.name + '” to “' + t.title + '”.', 'ok');
        if (n) await loadToDeck(t.id, n);
      } catch (e) { toast((e && e.message) || 'Could not link that file.', 'error'); }
    };
    linkInput.click();
  }

  /* ====================================================================== *
   * Browser UI (#browser)
   * ====================================================================== */
  const ICON = {
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
    all: '<path d="M4 6h16M4 12h16M4 18h11"/>',
    demo: '<path d="M3 12h3l2.2-6 3.6 12 3-9 1.8 5 1.4-2H21"/>',
    history: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    queue: '<path d="M4 6h11M4 11h11M4 16h6"/><path d="M15 14.5v6l5-3z" fill="currentColor" stroke="none"/>',
    crate: '<path d="M4.5 9h15v10h-15z"/><path d="M3 5.5h18V9H3zM10 12.5h4"/>',
    spotify: '<path d="M4 6h10M4 10.5h10M4 15h6"/><circle cx="16.5" cy="17.5" r="2.5"/><path d="M19 17.5V6.5l2.5-1"/>',
    list: '<path d="M8 6h12M8 12h12M8 18h12"/><circle cx="4.5" cy="6" r="1" fill="currentColor"/><circle cx="4.5" cy="12" r="1" fill="currentColor"/><circle cx="4.5" cy="18" r="1" fill="currentColor"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    more: '<circle cx="5.5" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.6" fill="currentColor" stroke="none"/>',
    up: '<path d="M6 14l6-6 6 6"/>',
    down: '<path d="M6 10l6 6 6-6"/>',
    x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
    link: '<path d="M10 14a4.5 4.5 0 0 0 6.4 0l2.6-2.6a4.5 4.5 0 0 0-6.4-6.4L11.4 6.2"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0L5 12.6A4.5 4.5 0 0 0 11.4 19l1.2-1.2"/>',
    find: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="M15 15l5 5M8 10.5h5M10.5 8v5"/>',
    note: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
    expand: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
    collapse: '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>',
    beat: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
    file: '<path d="M14 3H6v18h12V7z"/><path d="M14 3v4h4"/>',
  };
  const svgHtml = (name) => '<svg class="lb-ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + (ICON[name] || '') + '</svg>';
  const svg = (name) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', 'lb-ic'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false'); s.innerHTML = ICON[name] || ''; return s; };
  const btn = (label, onclick, cls, extra) => h('button', Object.assign({ class: 'dj-btn ' + (cls || ''), type: 'button', onclick }, extra || {}), label);

  const SRC_FIXED = {
    all: { name: 'All tracks', icon: 'all' },
    demo: { name: 'Demo & Beat Lab', icon: 'demo' },
    history: { name: 'History', icon: 'history' },
    queue: { name: 'Automix queue', icon: 'queue' },
    spotify: { name: 'Spotify', icon: 'spotify' },
  };
  const coll = (() => { try { return new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }); } catch (e) { return { compare: (a, b) => (a < b ? -1 : a > b ? 1 : 0) }; } })();

  const UI = {
    mounted: false, R: {},
    source: U.store.get('lib.source', 'all'),
    search: '', tokens: [],
    sort: Object.assign({ col: 'n', dir: 1 }, U.store.get('lib.sort', null) || {}),
    focus: 'list',
    view: [],
    height: U.clamp(+U.store.get('lib.height', 340) || 340, 160, 1600),
    collapsed: !!U.store.get('lib.collapsed', false),
    expanded: false,
    editing: null,                 // 'new' (crate name input in the sidebar) | crate id (rename in the header)
    rowH: 40, range: [-1, -1],
    dragId: null,
    need: {}, raf: 0,
    invalidate(parts) {
      for (const p of String(parts).split(' ')) this.need[p] = true;
      if (!this.mounted || this.raf) return;
      this.raf = requestAnimationFrame(() => { this.raf = 0; this.flush(); });
    },
    flush() {
      const n = this.need; this.need = {};
      if (!this.mounted) return;
      if (n.view) computeView();
      // never rebuild an inline name field while someone is typing in it
      const R = this.R;
      if (n.side) { if (this.editing === 'new' && R.side.querySelector('.lb-src-input')) this.need.side = true; else renderSide(); }
      if (n.head || n.view) { if (this.editing && this.editing !== 'new' && R.srcTitle.querySelector('input')) this.need.head = true; else renderHead(); }
      if (n.view || n.main) renderMain();
      if (n.view || n.rows || n.main) renderRows(true);
      if (n.sugg || n.view || n.main) renderSugg();
    },
    selectionChanged(o) {
      if (!this.mounted) { if (o && o.reveal) computeView(); return; }
      const R = this.R;
      for (const el of R.rows.querySelectorAll('.lb-row.sel')) { el.classList.remove('sel'); el.setAttribute('aria-selected', 'false'); }
      const i = this.view.findIndex((t) => t.id === selectedId);
      if (i >= 0) {
        const el = R.rows.querySelector('[data-i="' + i + '"]');
        if (el) { el.classList.add('sel'); el.setAttribute('aria-selected', 'true'); }
        if (o && o.reveal) scrollToIndex(i);
      }
      updateActiveDescendant();
    },
    reveal(id) { const i = this.view.findIndex((t) => t.id === id); if (i >= 0) scrollToIndex(i); },
  };

  /* ---------- view: source → search → sort ---------- */
  const ids2tracks = (ids) => { const out = []; for (const id of ids) { const t = byId.get(id); if (t) out.push(t); } return out; };
  function validSource(s) { return !!(SRC_FIXED[s] || crateById(s)); }
  function sourceList(src) {
    switch (src) {
      case 'all': return tracks.slice().sort((a, b) => b.addedAt - a.addedAt);
      case 'demo': return tracks.filter((t) => t.source === 'demo' || t.source === 'beatlab').sort((a, b) => b.addedAt - a.addedAt);
      case 'history': return ids2tracks(history.trackIds);
      case 'queue': return ids2tracks(queue);
      case 'spotify': return [];
      default: { const c = crateById(src); return c ? ids2tracks(c.trackIds) : []; }
    }
  }
  const hayCache = new WeakMap();
  function hay(t) {
    const k = t.title + '\u0001' + t.artist + '\u0001' + t.album + '\u0001' + t.genre;
    let c = hayCache.get(t);
    if (!c || c.k !== k) { c = { k, s: ' ' + U.normText(t.title + ' ' + t.artist + ' ' + t.album + ' ' + t.genre) + ' ' }; hayCache.set(t, c); }
    return c.s;
  }
  function parseSearch(q) {
    const out = [];
    for (const raw of String(q || '').trim().split(/\s+/)) {
      if (!raw) continue;
      if (/^0?\d{1,2}[ab]$/i.test(raw) && U.parseCamelot(raw.replace(/^0/, ''))) out.push({ type: 'key', v: raw.replace(/^0/, '').toUpperCase(), n: U.normText(raw) });
      else if (/^\d{2,3}(?:[.,]\d+)?$/.test(raw) && parseBpm(raw)) out.push({ type: 'bpm', v: parseBpm(raw), n: U.normText(raw) });
      else { const n = U.normText(raw); if (n) out.push({ type: 'text', n }); }
    }
    return out;
  }
  function matchesTokens(t, toks) {
    const s = hay(t);
    for (const k of toks) {
      if (k.type === 'key') { if (t.key !== k.v && !s.includes(' ' + k.n + ' ')) return false; }
      else if (k.type === 'bpm') { if (!(t.bpm && (Math.abs(t.bpm - k.v) < 0.5 || Math.floor(t.bpm) === Math.floor(k.v))) && !s.includes(k.n)) return false; }
      else if (!s.includes(k.n)) return false;
    }
    return true;
  }
  const keyOrder = (k) => { const c = U.parseCamelot(k); return c ? c.num * 2 + (c.letter === 'B' ? 1 : 0) : 999; };
  function computeView() {
    if (!validSource(UI.source)) UI.source = 'all';
    let list = sourceList(UI.source);
    if (UI.tokens.length) list = list.filter((t) => matchesTokens(t, UI.tokens));
    const { col, dir } = UI.sort;
    if (col && col !== 'n') {
      const nulls = (a, b, va, vb) => (va == null && vb == null ? 0 : va == null ? 1 : vb == null ? -1 : null);
      let cmp;
      if (col === 'title') cmp = (a, b) => coll.compare(a.title, b.title) * dir;
      else if (col === 'artist') cmp = (a, b) => coll.compare(a.artist || '￿', b.artist || '￿') * dir;
      else if (col === 'bpm') cmp = (a, b) => { const z = nulls(a, b, a.bpm, b.bpm); return z != null ? z : (a.bpm - b.bpm) * dir; };
      else if (col === 'key') cmp = (a, b) => (keyOrder(a.key) - keyOrder(b.key)) * (a.key && b.key ? dir : 1);
      else if (col === 'time') cmp = (a, b) => ((a.duration || 0) - (b.duration || 0)) * dir;
      else if (col === 'match') {
        const ctx = masterContext(), now = Date.now(), sc = new Map();
        for (const t of list) sc.set(t, scoreTrack(t, ctx, now));
        cmp = (a, b) => (sc.get(b) - sc.get(a)) * dir;
      }
      if (cmp) list = list.map((t, i) => ({ t, i })).sort((x, y) => cmp(x.t, y.t) || x.i - y.i).map((x) => x.t);
    } else if (col === 'n' && dir < 0) list.reverse();
    UI.view = list;
  }
  function sourceName(src) {
    if (SRC_FIXED[src]) return SRC_FIXED[src].name;
    const c = crateById(src); return c ? c.name : 'All tracks';
  }

  /* ---------- mount ---------- */
  function mount(el) {
    if (!el) return;
    if (!initP) init();
    const R = UI.R;
    el.textContent = '';
    el.classList.add('lb-host');
    R.collapseBtn = h('button', { class: 'lb-title', type: 'button', 'aria-expanded': 'true', 'aria-controls': 'lb-body', 'aria-label': 'Library', title: 'Show or hide the library' },
      h('span', { class: 'lb-caret', 'aria-hidden': 'true' }), h('span', { class: 'lb-title-txt', text: 'Library' }));
    R.srcTitle = h('h2', { class: 'lb-src-title' });
    R.srcCount = h('span', { class: 'lb-src-count' });
    R.srcActs = h('div', { class: 'lb-src-acts' });
    R.srcBox = h('div', { class: 'lb-srcbox' }, R.srcTitle, R.srcCount, R.srcActs);
    R.search = h('input', { class: 'lb-search-in', type: 'search', placeholder: 'Search title, artist, BPM, key', 'aria-label': 'Search the library', autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'search' });
    R.memChip = h('button', { class: 'lb-memchip', type: 'button', hidden: true, text: 'Not saved', title: 'Why the library is not saved', onclick: explainMemory });
    R.addBtn = btn('Add music', pickAudio, 'dj-btn-small lb-tb-btn');
    R.listBtn = btn('Import list', pickList, 'dj-btn-small lb-tb-btn', { title: 'Import a CSV or text track list (for example a Spotify playlist exported with Exportify)' });
    R.expandBtn = h('button', { class: 'dj-btn dj-btn-small lb-tb-btn lb-expand-btn', type: 'button', 'aria-pressed': 'false', title: 'Bigger library view (SHIFT + BACK)', 'aria-label': 'Bigger library view' }, svg('expand'));
    R.bar = h('div', { class: 'lb-bar' }, R.collapseBtn, R.srcBox,
      h('label', { class: 'lb-search' }, svg('search'), R.search),
      h('div', { class: 'lb-tb-acts' }, R.memChip, R.addBtn, R.listBtn, R.expandBtn));

    R.side = h('nav', { class: 'lb-side', 'aria-label': 'Library sources' });
    R.thead = h('div', { class: 'lb-thead', role: 'row' });
    const cols = [['n', '#'], ['title', 'Title'], ['artist', 'Artist'], ['bpm', 'BPM'], ['key', 'Key'], ['time', 'Time'], ['match', 'Match']];
    for (const [c, label] of cols) R.thead.append(h('button', { class: 'lb-th lb-c-' + c, type: 'button', role: 'columnheader', 'data-sort': c, text: label, title: 'Sort by ' + label.replace('#', 'order') }));
    R.thead.append(h('div', { class: 'lb-th lb-c-acts', role: 'columnheader' }, h('span', { class: 'dj-sr', text: 'Actions' })));
    R.rows = h('div', { class: 'lb-rows', role: 'rowgroup' });
    R.spacer = h('div', { class: 'lb-spacer' }, R.rows);
    R.scroll = h('div', { class: 'lb-scroll' }, R.spacer);
    R.table = h('div', { class: 'lb-table', role: 'grid', tabindex: '0', 'aria-label': 'Tracks', 'aria-colcount': '8' }, R.thead, R.scroll);
    R.sugg = h('div', { class: 'lb-sugg', hidden: true, role: 'region', 'aria-label': 'Next-track suggestions' });
    R.empty = h('div', { class: 'lb-empty', hidden: true });
    R.spot = h('div', { class: 'lb-spot', hidden: true });
    R.main = h('section', { class: 'lb-main', 'aria-label': 'Tracks' }, R.sugg, R.table, R.empty, R.spot);
    R.body = h('div', { class: 'lb-body', id: 'lb-body' }, R.side, R.main);
    R.handle = h('div', { class: 'lb-resize', role: 'separator', 'aria-orientation': 'horizontal', 'aria-label': 'Resize the library (drag, or use the arrow keys)', tabindex: '0', 'aria-valuemin': '160', 'aria-valuemax': '1600' }, h('span'));
    R.wrap = h('div', { class: 'lb', 'data-focus': UI.focus }, R.bar, R.body, R.handle);
    el.append(R.wrap);
    UI.root = el;
    UI.mounted = true;
    applyLayout();
    wireUI();
    measureRow();
    UI.invalidate('view side head main sugg');
    UI.flush();
    // returning from the Spotify sign-in page: show the Spotify source
    if (DJ.spotify && DJ.spotify.returnedFromAuth) { showSource('spotify'); setTimeout(() => R.wrap.scrollIntoView({ block: 'start', behavior: 'smooth' }), 300); }
  }

  function applyLayout() {
    const R = UI.R;
    R.wrap.style.setProperty('--lb-h', UI.height + 'px');
    R.wrap.classList.toggle('lb-collapsed', UI.collapsed);
    R.wrap.classList.toggle('lb-expanded', UI.expanded && !UI.collapsed);
    R.collapseBtn.setAttribute('aria-expanded', String(!UI.collapsed));
    R.expandBtn.setAttribute('aria-pressed', String(UI.expanded));
    R.expandBtn.replaceChildren(svg(UI.expanded ? 'collapse' : 'expand'));
    R.handle.setAttribute('aria-valuenow', String(UI.height));
    R.memChip.hidden = Store.mode !== 'memory';
  }
  function setCollapsed(v) {
    UI.collapsed = !!v; if (UI.collapsed) UI.expanded = false;
    U.store.set('lib.collapsed', UI.collapsed);
    if (!UI.mounted) return;
    applyLayout(); UI.range = [-1, -1]; UI.invalidate('rows');
    window.dispatchEvent(new Event('resize'));
  }
  function setExpanded(v) {
    UI.expanded = !!v;
    if (UI.expanded) { UI.collapsed = false; U.store.set('lib.collapsed', false); }
    if (!UI.mounted) return;
    applyLayout(); UI.range = [-1, -1]; UI.invalidate('rows');
    window.dispatchEvent(new Event('resize'));
    if (UI.expanded) requestAnimationFrame(() => UI.R.wrap.scrollIntoView({ block: 'start', behavior: DJ.env && DJ.env.reducedMotion ? 'auto' : 'smooth' }));
  }
  const saveHeight = U.debounce(() => U.store.set('lib.height', UI.height), 300);
  function setHeight(px) {
    UI.height = Math.round(U.clamp(px, 160, Math.max(220, window.innerHeight - 90)));
    UI.R.wrap.style.setProperty('--lb-h', UI.height + 'px');
    UI.R.handle.setAttribute('aria-valuenow', String(UI.height));
    saveHeight();
    UI.invalidate('rows');
  }
  function measureRow() {
    const v = parseFloat(getComputedStyle(UI.R.wrap).getPropertyValue('--lb-row'));
    const rh = isFinite(v) && v > 20 ? v : 40;
    if (rh !== UI.rowH) { UI.rowH = rh; UI.range = [-1, -1]; }
  }
  function setFocus(f) {
    UI.focus = f === 'sidebar' ? 'sidebar' : 'list';
    if (UI.mounted) UI.R.wrap.dataset.focus = UI.focus;
  }
  function showSource(src, o) {
    if (!validSource(src)) return false;
    if (UI.source !== src) {
      UI.source = src;
      U.store.set('lib.source', src);
      UI.range = [-1, -1];
      if (UI.mounted) UI.R.scroll.scrollTop = 0;
      if (UI.editing && UI.editing !== 'new') UI.editing = null;
    }
    if (UI.collapsed && !(o && o.keepCollapsed)) setCollapsed(false);
    UI.invalidate('view side head main sugg');
    return true;
  }

  /* ---------- sidebar ---------- */
  function srcButton(id, name, icon, count, extra) {
    const cur = UI.source === id;
    const b = h('button', Object.assign({ class: 'lb-src' + (extra && extra.cls ? ' ' + extra.cls : ''), type: 'button', 'data-src': id, 'aria-current': cur ? 'true' : 'false' }, extra && extra.attrs),
      svg(icon), h('span', { class: 'lb-src-name', text: name }), count != null ? h('span', { class: 'lb-cnt', text: String(count) }) : null);
    return b;
  }
  function renderSide() {
    const R = UI.R;
    const keepFocus = document.activeElement && R.side.contains(document.activeElement) ? document.activeElement.getAttribute('data-src') : null;
    const frag = document.createDocumentFragment();
    const order = [];
    const sec = (label, extra) => h('div', { class: 'lb-sec' }, h('span', { text: label }), extra || null);
    const demoN = tracks.filter((t) => t.source === 'demo' || t.source === 'beatlab').length;
    frag.append(sec('Library'));
    for (const [id, cnt] of [['all', tracks.length], ['demo', demoN], ['history', history.trackIds.length], ['queue', queue.length]]) {
      frag.append(srcButton(id, SRC_FIXED[id].name, SRC_FIXED[id].icon, cnt, id === 'queue' ? { attrs: { 'data-drop': 'queue' } } : null));
      order.push(id);
    }
    frag.append(sec('Crates', h('button', { class: 'lb-sec-add', type: 'button', 'aria-label': 'New crate', title: 'New crate', onclick: () => { UI.editing = 'new'; UI.invalidate('side'); } }, svg('plus'))));
    const user = crates.filter((c) => c.kind === 'crate');
    for (const c of user) { frag.append(srcButton(c.id, c.name, 'crate', c.trackIds.length, { attrs: { 'data-drop': c.id } })); order.push(c.id); }
    if (UI.editing === 'new') {
      const inp = h('input', { class: 'lb-src-input dj-input', type: 'text', placeholder: 'Crate name', 'aria-label': 'New crate name', maxlength: '80' });
      let done = false;
      const commit = (save) => {
        if (done) return; done = true;
        const v = inp.value.trim();
        UI.editing = null;
        if (save && v) { const c = createCrate(v); showSource(c.id); toast('Crate “' + c.name + '” created. Drag tracks onto it, or use a track\'s menu.', 'ok'); }
        UI.invalidate('side');
      };
      inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') commit(true); else if (e.key === 'Escape') commit(false); });
      inp.addEventListener('blur', () => commit(true));
      frag.append(h('div', { class: 'lb-src-new' }, inp));
      requestAnimationFrame(() => inp.focus());
    } else if (!user.length) {
      frag.append(h('button', { class: 'lb-src lb-src-ghost', type: 'button', onclick: () => { UI.editing = 'new'; UI.invalidate('side'); } }, svg('plus'), h('span', { class: 'lb-src-name', text: 'New crate' })));
    }
    frag.append(sec('Spotify'));
    const sp = DJ.spotify;
    const spConnected = !!(sp && typeof sp.connected === 'function' && sp.connected());
    frag.append(srcButton('spotify', 'Spotify playlists', 'spotify', null, { cls: spConnected ? 'lb-src-live' : '' }));
    order.push('spotify');
    for (const c of crates.filter((x) => x.kind === 'spotify')) {
      const missing = c.trackIds.reduce((n, id) => n + (byId.get(id) && !byId.get(id).hasAudio ? 1 : 0), 0);
      frag.append(srcButton(c.id, c.name, 'list', c.trackIds.length, { attrs: { 'data-drop': c.id, title: c.name + ' · ' + plural(c.trackIds.length, 'track') + (missing ? ' · ' + missing + ' without audio' : '') } }));
      order.push(c.id);
    }
    UI.sourceOrder = order;
    R.side.replaceChildren(frag);
    if (keepFocus) { const b = R.side.querySelector('[data-src="' + CSS.escape(keepFocus) + '"]'); if (b) b.focus(); }
    const cur = R.side.querySelector('.lb-src[aria-current="true"]');
    if (cur && UI.focus === 'sidebar') cur.scrollIntoView({ block: 'nearest' });
  }

  /* ---------- header: source title, count, actions ---------- */
  function renderHead() {
    const R = UI.R;
    const src = UI.source, c = crateById(src);
    const editable = c && (c.kind === 'crate' || c.kind === 'spotify');
    R.srcActs.textContent = '';
    if (UI.editing && UI.editing === src && editable) {
      const inp = h('input', { class: 'dj-input lb-rename', type: 'text', value: c.name, 'aria-label': 'Crate name', maxlength: '80' });
      let done = false;
      const commit = (save) => { if (done) return; done = true; UI.editing = null; if (save) renameCrate(c.id, inp.value); UI.invalidate('head side'); };
      inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') commit(true); else if (e.key === 'Escape') commit(false); });
      inp.addEventListener('blur', () => commit(true));
      R.srcTitle.replaceChildren(inp);
      requestAnimationFrame(() => { inp.focus(); inp.select(); });
    } else R.srcTitle.textContent = src === 'spotify' ? 'Spotify playlists' : sourceName(src);
    if (src === 'spotify') { R.srcCount.textContent = ''; }
    else {
      const total = sourceList(src).length, shown = UI.view.length;
      let txt = UI.tokens.length ? shown + ' of ' + plural(total, 'track') : plural(total, 'track');
      if (c && c.kind === 'spotify') { const miss = sourceList(src).filter((t) => !t.hasAudio).length; if (miss) txt += ' · ' + miss + ' need audio'; }
      R.srcCount.textContent = txt;
    }
    const act = (label, fn, title) => R.srcActs.append(h('button', { class: 'dj-btn dj-btn-small lb-src-act', type: 'button', text: label, title: title || label, onclick: fn }));
    if (editable && UI.editing !== src) {
      if (c.kind === 'spotify' && sourceList(src).some((t) => !t.hasAudio)) act('Match files', async () => {
        const n = await autoMatchCrate(c.id);
        toast(n ? 'Linked ' + plural(n, 'track') + ' to files in your library.' : 'No files in your library match the tracks without audio yet. Add music, then try again.', n ? 'ok' : 'info');
      }, 'Link tracks without audio to music files already in your library');
      act('Rename', () => { UI.editing = c.id; UI.invalidate('head'); });
      act('Delete', () => confirmDeleteCrate(c));
    } else if (src === 'history' && history.trackIds.length) act('Clear', () => { clearHistory(); toast('History cleared.'); }, 'Clear the history');
    else if (src === 'queue' && queue.length) act('Clear', () => { queueClear(); toast('Automix queue cleared.'); }, 'Clear the automix queue');
    else if (src === 'demo') act('Open Beat Lab', () => { if (DJ.setView) DJ.setView('beat-lab'); else location.hash = '#beat-lab'; }, 'Make a beat with presets and send it to a deck');
    for (const b of R.thead.querySelectorAll('.lb-th[data-sort]')) {
      const on = UI.sort.col === b.dataset.sort;
      b.setAttribute('aria-sort', on ? (UI.sort.dir > 0 ? 'ascending' : 'descending') : 'none');
    }
    R.thead.querySelector('.lb-c-n').textContent = src === 'queue' ? 'Pos' : '#';
  }
  function confirmDeleteCrate(c) {
    DJ.modal.open({
      title: 'Delete “' + c.name + '”?',
      body: c.kind === 'spotify' ? 'The playlist is removed from your library sidebar. Tracks you linked to files stay in All tracks; tracks without audio stay too, so you can still find them.' : 'The crate is deleted. Its tracks stay in your library.',
      actions: [{ label: 'Cancel' }, { label: 'Delete', primary: true, onClick: () => { deleteCrate(c.id); showSource('all'); toast('Deleted “' + c.name + '”.'); } }],
    });
  }
  function explainMemory() {
    DJ.modal.open({
      title: 'Your library is not being saved',
      body: 'This browser view does not allow the page to store data (for example a private window or an embedded preview), so imported music stays until you close the page. Your files never leave your computer. Open the DJ booth in a normal browser tab to keep your library between visits.',
    });
  }

  /* ---------- main area: table, empty state or the Spotify panel ---------- */
  function renderMain() {
    const R = UI.R;
    const isSp = UI.source === 'spotify';
    R.spot.hidden = !isSp;
    if (isSp) {
      R.table.hidden = true; R.empty.hidden = true;
      if (DJ.spotify && typeof DJ.spotify.mountPanel === 'function') {
        try { DJ.spotify.mountPanel(R.spot); } catch (e) { console.error('[library] spotify panel', e); }
      } else if (!R.spot.firstChild) {
        R.spot.append(emptyBlock('spotify', 'Spotify import is not available', 'The Spotify part of the DJ booth did not load. Reload the page to try again.', []));
      }
      return;
    }
    const empty = !UI.view.length;
    R.table.hidden = empty;
    R.empty.hidden = !empty;
    if (empty) R.empty.replaceChildren(emptyState());
  }
  function emptyBlock(icon, title, text, actions) {
    return h('div', { class: 'lb-empty-in' }, h('div', { class: 'lb-empty-ic' }, svg(icon)), h('h3', { text: title }), h('p', { text }),
      actions && actions.length ? h('div', { class: 'lb-empty-acts' }, ...actions) : null);
  }
  function emptyState() {
    const src = UI.source;
    if (UI.tokens.length) {
      return emptyBlock('search', 'Nothing matches “' + UI.search.trim() + '”',
        'Search looks in titles, artists, albums and genres. Type a tempo like 124 or a key like 8A to filter by them.',
        [btn('Clear search', clearSearch, 'dj-btn-primary'), src !== 'all' ? btn('Search all tracks', () => showSource('all')) : null].filter(Boolean));
    }
    const goSpotify = () => showSource('spotify');
    const goLab = () => { if (DJ.setView) DJ.setView('beat-lab'); else location.hash = '#beat-lab'; };
    switch (src) {
      case 'all': return emptyBlock('note', 'Your library is empty',
        'Add MP3, WAV, AAC, FLAC or OGG files you own — or drag them anywhere on this page. Each one is analysed for tempo, beat grid, key and loudness, and stays in this browser.',
        [btn('Add music', pickAudio, 'dj-btn-primary'), btn('Bring in a Spotify playlist', goSpotify), btn('Make a beat', goLab)]);
      case 'demo': return emptyBlock('beat', 'No Beat Lab tracks yet',
        'Make a beat in the Beat Lab with one of the genre presets, then press "Send to deck": it lands here and on the deck you choose.',
        [btn('Open Beat Lab', goLab, 'dj-btn-primary')]);
      case 'history': return emptyBlock('history', 'Nothing played yet',
        'Every track you load onto a deck is listed here, newest first, so you can find what you just played.', []);
      case 'queue': return emptyBlock('queue', 'The automix queue is empty',
        'Line up tracks with a row\'s Queue button, its menu, or LOAD PREPARE on the controller. Automix plays them in this order and does the transitions; drag rows to reorder.',
        [btn('Show all tracks', () => showSource('all'))]);
      default: {
        const c = crateById(src);
        if (c && c.kind === 'spotify') return emptyBlock('list', 'This playlist is empty', 'Import it again from the Spotify panel, or drag tracks here.', [btn('Open Spotify panel', goSpotify)]);
        return emptyBlock('crate', 'This crate is empty',
          'Drag tracks from the list onto this crate in the sidebar, or use a track\'s menu (the ⋯ button) → Add to crate.', [btn('Show all tracks', () => showSource('all'))]);
      }
    }
  }

  /* ---------- rows (virtualised) ---------- */
  function rowHtml(t, i, ctx) {
    const sel = t.id === selectedId;
    const decks = loadedOn.get(t.id);
    let cls = 'lb-row' + (i % 2 ? ' odd' : '') + (sel ? ' sel' : '') + (t.hasAudio ? '' : ' ref') + (sessionPlayed.has(t.id) ? ' played' : '');
    let dk = '';
    if (decks && decks.size) {
      const arr = [...decks].sort();
      cls += ' on on' + arr[0];
      dk = arr.map((n) => '<span class="lb-dk lb-dk' + n + '" title="On deck ' + n + '">' + n + '</span>').join('');
    }
    const kc = ctx && ctx.key && t.key ? U.keyCompat(ctx.key, t.key) : -1;
    const keyCell = t.key ? '<span class="lb-key k' + kc + '"' + (t.keyName ? ' title="' + esc(t.keyName) + '"' : '') + '>' + esc(t.key) + '</span>' : '<span class="lb-na">—</span>';
    const bpmCell = t.bpm ? esc(U.fmtBpm(t.bpm)) : t.analyzing ? '<span class="lb-anl" title="Analysing">···</span>' : '<span class="lb-na">—</span>';
    const time = t.duration ? esc(U.fmtTime(t.duration, false)) : '<span class="lb-na">—</span>';
    let match = '';
    if (ctx && ctx.track && ctx.track.id !== t.id) {
      const who = 'deck ' + ctx.deck;
      if (kc >= 0) {
        const [kcls, ktip] = kc === 3 ? ['good', 'Same key as ' + who] : kc === 2 ? ['good', 'Harmonic neighbour of ' + who] : kc === 1 ? ['ok', 'Energy change from ' + who] : ['bad', 'Key clash with ' + who];
        match += '<span class="lb-chip ' + kcls + '" title="' + esc(ktip + ' (' + ctx.key + ')') + '">KEY</span>';
      }
      const d = bpmDelta(ctx.bpm, t.bpm);
      if (d != null) {
        const a = Math.abs(d);
        match += '<span class="lb-chip ' + (a <= 3 ? 'good' : a <= 6 ? 'ok' : 'bad') + '" title="' + esc('Tempo vs ' + who + ' (' + U.fmtBpm(ctx.bpm) + ' BPM)') + '">' + (d >= 0 ? '+' : '−') + a.toFixed(a < 10 ? 1 : 0) + '%</span>';
      }
    }
    const ab = (act, label, inner, extra) => '<button type="button" class="lb-ab ' + (extra || '') + '" data-act="' + act + '" aria-label="' + esc(label) + '" title="' + esc(label) + '">' + inner + '</button>';
    let acts = '';
    if (UI.source === 'queue') {
      acts = ab('qup', 'Move up', svgHtml('up'), 'wide') + ab('qdown', 'Move down', svgHtml('down'), 'wide') + ab('qremove', 'Remove from the queue', svgHtml('x'), 'wide');
    } else if (t.hasAudio) {
      for (const n of DJ.DECKS) acts += ab('load', 'Load to deck ' + n, String(n), 'lb-ld d' + n + ' wide" data-deck="' + n);
      acts += ab('queue', queue.includes(t.id) ? 'In the automix queue' : 'Add to the automix queue', svgHtml('queue'), 'wide' + (queue.includes(t.id) ? ' on' : ''));
    } else {
      acts += ab('find', 'Find audio for this track', '<span>Find</span><span class="lb-ab-x">&nbsp;audio</span>', 'lb-ab-txt wide');
      acts += ab('link', 'Link a file you own', svgHtml('link'), 'wide');
    }
    acts += ab('menu', 'More actions', svgHtml('more'), 'lb-ab-more');
    return '<div class="' + cls + '" role="row" id="lb-r' + i + '" data-i="' + i + '" data-id="' + esc(t.id) + '" draggable="true" aria-rowindex="' + (i + 2) + '" aria-selected="' + sel + '">' +
      '<div class="lb-c lb-c-n" role="gridcell">' + (i + 1) + '</div>' +
      '<div class="lb-c lb-c-title" role="gridcell"><span class="lb-tl">' + dk + '<span class="lb-t">' + esc(t.title) + '</span>' + (t.hasAudio ? '' : '<span class="lb-noaud">no audio</span>') + '</span><span class="lb-sub">' + esc(t.artist || '—') + '</span></div>' +
      '<div class="lb-c lb-c-artist" role="gridcell">' + (t.artist ? esc(t.artist) : '<span class="lb-na">—</span>') + '</div>' +
      '<div class="lb-c lb-c-bpm" role="gridcell">' + bpmCell + '</div>' +
      '<div class="lb-c lb-c-key" role="gridcell">' + keyCell + '</div>' +
      '<div class="lb-c lb-c-time" role="gridcell">' + time + '</div>' +
      '<div class="lb-c lb-c-match" role="gridcell">' + match + '</div>' +
      '<div class="lb-c lb-c-acts" role="gridcell"><div class="lb-acts">' + acts + '</div></div></div>';
  }
  const rowTpl = document.createElement('template');
  function renderRows(force) {
    const R = UI.R;
    if (!UI.mounted || R.table.hidden || UI.collapsed) return;
    const n = UI.view.length, rh = UI.rowH;
    R.spacer.style.height = n * rh + 'px';
    const st = R.scroll.scrollTop, vh = R.scroll.clientHeight || 400;
    const start = Math.max(0, Math.floor(st / rh) - 6), end = Math.min(n, Math.ceil((st + vh) / rh) + 6);
    if (!force && start === UI.range[0] && end === UI.range[1]) return;
    UI.range = [start, end];
    const ctx = masterContext();
    // keyed patch: a row whose markup did not change keeps its DOM node (hover state, a running drag and
    // pointer presses survive scrolling and library updates); only new/changed rows are parsed
    const prev = new Map();
    for (const el of R.rows.children) if (el._lbk) prev.set(el._lbk, el);
    const want = [];
    for (let i = start; i < end; i++) {
      const s = rowHtml(UI.view[i], i, ctx);
      let el = prev.get(s);
      if (el) prev.delete(s);
      else { rowTpl.innerHTML = s; el = rowTpl.content.firstElementChild; el._lbk = s; }
      want.push(el);
    }
    let cur = R.rows.firstElementChild;
    for (const el of want) {
      if (el === cur) cur = cur.nextElementSibling;
      else R.rows.insertBefore(el, cur);
    }
    for (const el of prev.values()) {
      // the row being dragged must stay in the document until the drag ends, or the browser cancels it
      if (UI.dragId && el.dataset.id === UI.dragId) { el.classList.add('lb-drag-keep'); el.removeAttribute('id'); el.removeAttribute('data-i'); el._lbk = null; }
      else el.remove();
    }
    R.rows.style.transform = 'translateY(' + start * rh + 'px)';
    R.table.setAttribute('aria-rowcount', String(n + 1));
    updateActiveDescendant();
  }
  function updateActiveDescendant() {
    const R = UI.R;
    if (!UI.mounted) return;
    const i = UI.view.findIndex((t) => t.id === selectedId);
    if (i >= 0 && R.rows.querySelector('#lb-r' + i)) R.table.setAttribute('aria-activedescendant', 'lb-r' + i);
    else R.table.removeAttribute('aria-activedescendant');
  }
  function scrollToIndex(i) {
    const R = UI.R;
    if (!UI.mounted || R.table.hidden) return;
    const rh = UI.rowH, top = i * rh, st = R.scroll.scrollTop, vh = R.scroll.clientHeight;
    if (top < st) R.scroll.scrollTop = top;
    else if (top + rh > st + vh) R.scroll.scrollTop = top + rh - vh;
    renderRows(false);
    UI.selectionChanged();
  }
  function moveSelection(steps) {
    if (!UI.mounted) computeView();
    const v = UI.view;
    if (!v.length) return;
    let i = v.findIndex((t) => t.id === selectedId);
    i = i < 0 ? (steps > 0 ? 0 : v.length - 1) : U.clamp(i + steps, 0, v.length - 1);
    select(v[i].id, { reveal: true });
  }

  /* ---------- suggestions strip (Easy mode) ---------- */
  function renderSugg() {
    const R = UI.R;
    const on = ctlGet('g.easy') > 0 && UI.source !== 'spotify' && tracks.some((t) => t.hasAudio) && !UI.collapsed;
    R.sugg.hidden = !on;
    if (!on) return;
    const ctx = masterContext();
    const list = suggest(5);
    const lbl = h('div', { class: 'lb-sugg-lbl' }, h('b', { text: 'Next up' }),
      h('span', { text: ctx ? 'matches deck ' + ctx.deck + (ctx.bpm ? ' · ' + U.fmtBpm(ctx.bpm) : '') + (ctx.key ? ' · ' + ctx.key : '') : 'load a track to match' }));
    const cards = list.map((t) => {
      const kc = ctx && ctx.key && t.key ? U.keyCompat(ctx.key, t.key) : -1;
      const d = ctx ? bpmDelta(ctx.bpm, t.bpm) : null;
      const chips = h('span', { class: 'lb-sg-chips' });
      if (t.key) chips.append(h('span', { class: 'lb-chip ' + (kc >= 2 ? 'good' : kc === 1 ? 'ok' : kc === 0 ? 'bad' : ''), text: t.key }));
      if (t.bpm) chips.append(h('span', { class: 'lb-chip ' + (d == null ? '' : Math.abs(d) <= 3 ? 'good' : Math.abs(d) <= 6 ? 'ok' : 'bad'), text: d == null ? U.fmtBpm(t.bpm) : U.fmtBpm(t.bpm) + ' · ' + (d >= 0 ? '+' : '−') + Math.abs(d).toFixed(1) + '%' }));
      if (!t.hasAudio) chips.append(h('span', { class: 'lb-chip', text: 'no audio' }));
      const b = h('button', { class: 'lb-sg' + (t.hasAudio ? '' : ' ref'), type: 'button', draggable: 'true', 'data-id': t.id, title: 'Load “' + t.title + '” on the free deck' },
        h('span', { class: 'lb-sg-t', text: t.title }), h('span', { class: 'lb-sg-a', text: t.artist || ' ' }), chips);
      b.addEventListener('click', () => {
        const n = idleDeck();
        if (!n) { toast('Every deck is playing. Stop one, or use Load 1–4 on a row.', 'warn'); return; }
        select(t.id, { reveal: true });
        loadToDeck(t.id, n, { guard: true });
      });
      b.addEventListener('dragstart', (e) => dragStart(e, t));
      return b;
    });
    R.sugg.replaceChildren(lbl, ...(cards.length ? cards : [h('span', { class: 'lb-sugg-none', text: 'Add more music to get suggestions.' })]));
  }

  /* ---------- drag & drop ---------- */
  function dragStart(e, t) {
    try {
      e.dataTransfer.setData('text/x-dj-track', t.id);
      e.dataTransfer.setData('text/plain', (t.artist ? t.artist + ' - ' : '') + t.title);
      e.dataTransfer.effectAllowed = 'copyMove';
    } catch (err) { /* ignore */ }
    UI.dragId = t.id;
    document.body.classList.add('lb-dragging-track');
  }
  function dragEnd() {
    UI.dragId = null;
    document.body.classList.remove('lb-dragging-track');
    if (UI.mounted) for (const el of UI.R.rows.querySelectorAll('.lb-drag-keep')) el.remove();
    if (UI.mounted) for (const el of UI.R.wrap.querySelectorAll('.drop, .drop-before, .drop-after')) el.classList.remove('drop', 'drop-before', 'drop-after');
  }
  const isTrackDrag = (e) => { const ts = e.dataTransfer && e.dataTransfer.types; return !!ts && [...ts].includes('text/x-dj-track'); };

  /* ---------- row actions + menu ---------- */
  function doAct(act, t, el, deck) {
    switch (act) {
      case 'load': loadToDeck(t.id, deck, { guard: true }); break;
      case 'queue': if (queue.includes(t.id)) { queueRemove(t.id); toast('Removed “' + t.title + '” from the automix queue.'); } else enqueue(t.id); break;
      case 'find': openFindAudio(t); break;
      case 'link': pickLinkFile(t.id); break;
      case 'menu': openMenu(t, el); break;
      case 'qup': queueMove(t.id, queue.indexOf(t.id) - 1); select(t.id, { reveal: true }); break;
      case 'qdown': queueMove(t.id, queue.indexOf(t.id) + 1); select(t.id, { reveal: true }); break;
      case 'qremove': queueRemove(t.id); break;
      default: break;
    }
  }
  let menuEl = null, menuCleanup = null;
  function closeMenu() { if (menuCleanup) menuCleanup(); menuCleanup = null; if (menuEl) menuEl.remove(); menuEl = null; }
  function findLinks(t) {
    const q = encodeURIComponent(((t.artist ? t.artist.split(/\s*,\s*/)[0] + ' ' : '') + t.title).trim());
    const out = [
      ['Beatport', 'https://www.beatport.com/search?q=' + q],
      ['Bandcamp', 'https://bandcamp.com/search?q=' + q],
      ['Apple Music', 'https://music.apple.com/us/search?term=' + q],
      ['YouTube Music', 'https://music.youtube.com/search?q=' + q],
    ];
    const sp = t.spotify && httpsOnly(t.spotify.url);
    if (sp) out.push(['Open in Spotify', sp]);
    return out.filter((x) => httpsOnly(x[1]));
  }
  function openMenu(t, at) {
    closeMenu();
    const items = [];
    const mi = (label, fn, cls) => { const b = h('button', { class: 'lb-mi' + (cls ? ' ' + cls : ''), type: 'button', role: 'menuitem', text: label, onclick: () => { closeMenu(); fn(); } }); items.push(b); return b; };
    const ml = (label, url) => { const a = h('a', { class: 'lb-mi', role: 'menuitem', href: url, target: '_blank', rel: 'noopener noreferrer', text: label, onclick: () => setTimeout(closeMenu, 0) }); items.push(a); return a; };
    const m = h('div', { class: 'lb-menu', role: 'menu', 'aria-label': 'Actions for ' + t.title });
    m.append(h('div', { class: 'lb-menu-head' }, h('b', { text: t.title }), h('span', { text: [t.artist, t.bpm ? U.fmtBpm(t.bpm) + ' BPM' : '', t.key || ''].filter(Boolean).join(' · ') })));
    if (t.hasAudio) {
      const row = h('div', { class: 'lb-menu-decks', role: 'group', 'aria-label': 'Load to deck' });
      for (const n of DJ.DECKS) { const b = mi('Load ' + n, () => loadToDeck(t.id, n, { guard: true }), 'lb-ld d' + n); b.setAttribute('aria-label', 'Load to deck ' + n); row.append(b); }
      m.append(row);
      m.append(queue.includes(t.id) ? mi('Remove from automix queue', () => queueRemove(t.id)) : mi('Add to automix queue', () => enqueue(t.id)));
    } else {
      m.append(mi('Find audio…', () => openFindAudio(t), 'strong'), mi('Link a file you own…', () => pickLinkFile(t.id)));
    }
    const userCrates = crates.filter((c) => c.kind === 'crate');
    m.append(h('div', { class: 'lb-menu-sec', text: 'Add to crate' }));
    for (const c of userCrates.slice(0, 10)) {
      const inIt = c.trackIds.includes(t.id);
      const b = mi((inIt ? 'In ' : 'Add to ') + c.name, () => { if (!inIt) { addToCrate(c.id, [t.id]); toast('Added to “' + c.name + '”.', 'ok'); } });
      if (inIt) b.setAttribute('aria-disabled', 'true');
      m.append(b);
    }
    m.append(mi('New crate with this track…', () => newCrateDialog([t.id])));
    const c = crateById(UI.source);
    const tail = [];
    if (c && (c.kind === 'crate' || c.kind === 'spotify')) tail.push(mi('Remove from “' + c.name + '”', () => removeFromCrate(c.id, t.id)));
    if (UI.source === 'history') tail.push(mi('Remove from history', () => removeFromCrate('history', t.id)));
    if (t.hasAudio) tail.push(mi('Replace audio file…', () => pickLinkFile(t.id)));
    if (!t.hasAudio) {
      const links = findLinks(t);
      if (links.length) { tail.push(h('div', { class: 'lb-menu-sec', text: 'Find it' })); for (const [label, url] of links) tail.push(ml(label === 'Open in Spotify' ? label : 'Search ' + label, url)); }
    } else if (t.spotify && httpsOnly(t.spotify.url)) tail.push(ml('Open in Spotify', t.spotify.url));
    tail.push(mi('Remove from library…', () => confirmRemove(t), 'danger'));
    if (tail.length) m.append(h('div', { class: 'lb-menu-sep' }), ...tail);
    document.body.append(m);
    menuEl = m;
    // position near the anchor (or pointer), inside the viewport
    const vw = window.innerWidth, vh = window.innerHeight, r = m.getBoundingClientRect();
    let x, y;
    if (at && at.getBoundingClientRect) { const a = at.getBoundingClientRect(); x = a.right - r.width; y = a.bottom + 4; if (y + r.height > vh - 8) y = a.top - r.height - 4; }
    else { x = (at && at.x) || vw / 2; y = (at && at.y) || vh / 2; if (y + r.height > vh - 8) y = y - r.height; }
    m.style.left = Math.round(U.clamp(x, 8, Math.max(8, vw - r.width - 8))) + 'px';
    m.style.top = Math.round(U.clamp(y, 8, Math.max(8, vh - r.height - 8))) + 'px';
    const focusables = () => items.filter((x) => x.isConnected);
    const onDown = (e) => { if (!m.contains(e.target)) closeMenu(); };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); if (at && at.focus) at.focus(); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); e.stopPropagation();
        const f = focusables(), i = f.indexOf(document.activeElement);
        const j = e.key === 'ArrowDown' ? (i + 1) % f.length : (i - 1 + f.length) % f.length;
        if (f[j]) f[j].focus();
      }
    };
    const onScroll = (e) => { if (!m.contains(e.target)) closeMenu(); };
    setTimeout(() => { document.addEventListener('pointerdown', onDown, true); }, 0);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', closeMenu);
    document.addEventListener('scroll', onScroll, true);
    menuCleanup = () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', closeMenu);
      document.removeEventListener('scroll', onScroll, true);
    };
    const first = items[0]; if (first) first.focus({ preventScroll: true });
  }
  function confirmRemove(t) {
    DJ.modal.open({
      title: 'Remove from library?',
      body: '“' + t.title + '”' + (t.artist ? ' by ' + t.artist : '') + ' is removed from the library, its crates and the queue' + (t.hasAudio ? ', and its stored audio is deleted from this browser (your original file is not touched).' : '.'),
      actions: [{ label: 'Cancel' }, { label: 'Remove', primary: true, onClick: () => { remove(t.id); toast('Removed “' + t.title + '”.'); } }],
    });
  }
  function newCrateDialog(trackIds) {
    const inp = h('input', { class: 'dj-input', type: 'text', placeholder: 'For example: Warm-up, Peak time, Saturday set', maxlength: '80', 'aria-label': 'Crate name' });
    const make = () => {
      const v = inp.value.trim();
      if (!v) { inp.focus(); return false; }
      const c = createCrate(v, trackIds);
      toast('Crate “' + c.name + '” created.', 'ok');
      return true;
    };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (make()) DJ.modal.closeAll(); } });
    DJ.modal.open({
      title: 'New crate',
      body: h('div', null, h('label', { class: 'dj-label', text: 'Name' }), inp),
      actions: [{ label: 'Cancel' }, { label: 'Create crate', primary: true, onClick: () => make() }],
    });
    setTimeout(() => inp.focus(), 40);
  }

  /** "Find audio" for a reference track: link a file, use a match from the library, or search stores. */
  function openFindAudio(t, deck) {
    if (!t) return;
    let modal = null;
    const close = () => modal && modal.close();
    const matches = findAudioMatches(t);
    const body = h('div', { class: 'lb-find' },
      h('p', { text: 'Spotify does not allow DJ apps to play its songs, so the DJ booth needs a copy you own. Link an audio file to “' + t.title + '”' + (t.artist ? ' by ' + t.artist : '') + ', or find one to buy or download:' }),
      h('div', { class: 'lb-find-main' }, btn('Link a file you own…', () => { close(); pickLinkFile(t.id, deck); }, 'dj-btn-primary')));
    if (matches.length) {
      const list = h('div', { class: 'lb-find-list' });
      for (const m of matches) {
        list.append(h('div', { class: 'lb-find-row' },
          h('div', { class: 'lb-find-meta' }, h('b', { text: m.title }), h('span', { text: [m.artist, m.bpm ? U.fmtBpm(m.bpm) + ' BPM' : '', m.key, m.duration ? U.fmtTime(m.duration, false) : ''].filter(Boolean).join(' · ') })),
          btn('Use this file', async () => {
            close();
            try { const a = await linkToExisting(t.id, m.id); toast('“' + t.title + '” now plays “' + a.title + '”.', 'ok'); if (deck) loadToDeck(a.id, deck); }
            catch (e) { toast((e && e.message) || 'Could not link it.', 'error'); }
          }, 'dj-btn-small')));
      }
      body.append(h('h4', { text: 'Possible matches in your library' }), list);
    }
    const links = findLinks(t);
    body.append(h('h4', { text: 'Search for it' }),
      h('div', { class: 'lb-find-links' }, ...links.map(([label, url]) => h('a', { class: 'dj-btn dj-btn-small', href: url, target: '_blank', rel: 'noopener noreferrer', text: label }))),
      h('p', { class: 'dj-note', text: 'Tip: after downloading, drop the file anywhere on this page. A file whose title and artist match this track is linked to it automatically.' }));
    modal = DJ.modal.open({ title: 'Find audio', body, wide: false });
  }

  /* ---------- file pickers ---------- */
  function pickAudio() {
    if (typeof DJ.pickFiles === 'function') { DJ.pickFiles(); return; }
    const inp = document.getElementById('file-input');
    if (inp) { inp.value = ''; inp.click(); return; }
    filePicker('audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg,.opus,.aiff,.aif', true, (files) => importFiles(files));
  }
  function pickList() { filePicker('.csv,.txt,.tsv,text/csv,text/plain', false, (files) => importFiles(files)); }
  let pickers = {};
  function filePicker(accept, multiple, fn) {
    let inp = pickers[accept];
    if (!inp) { inp = pickers[accept] = h('input', { type: 'file', accept, multiple: multiple || null, hidden: true, 'aria-hidden': 'true' }); document.body.append(inp); }
    inp.value = '';
    inp.onchange = () => { const f = [...(inp.files || [])]; if (f.length) Promise.resolve(fn(f)).catch((e) => toast('Import failed: ' + ((e && e.message) || e), 'error')); };
    inp.click();
  }

  function clearSearch() { UI.R.search.value = ''; UI.search = ''; UI.tokens = []; UI.range = [-1, -1]; UI.invalidate('view'); }

  /* ---------- event wiring ---------- */
  function wireUI() {
    const R = UI.R;
    R.collapseBtn.addEventListener('click', () => setCollapsed(!UI.collapsed));
    R.expandBtn.addEventListener('click', () => setExpanded(!UI.expanded));
    // search
    const runSearch = U.debounce(() => { UI.search = R.search.value; UI.tokens = parseSearch(UI.search); UI.range = [-1, -1]; R.scroll.scrollTop = 0; UI.invalidate('view'); }, 90);
    R.search.addEventListener('input', runSearch);
    R.search.addEventListener('keydown', (e) => {
      e.stopPropagation();                               // typing never reaches the keyboard shortcuts
      if (e.key === 'Escape') { if (R.search.value) { e.preventDefault(); clearSearch(); } else R.search.blur(); }
      else if (e.key === 'ArrowDown' || e.key === 'Enter') {
        e.preventDefault();
        if (UI.source === 'spotify') showSource('all');
        UI.flush();
        if (UI.view.length) { if (!UI.view.some((t) => t.id === selectedId)) select(UI.view[0].id, { reveal: true }); R.table.focus(); setFocus('list'); }
      }
    });
    R.search.addEventListener('focus', () => { if (UI.collapsed) setCollapsed(false); });
    // sidebar
    R.side.addEventListener('click', (e) => {
      const b = e.target.closest('.lb-src[data-src]');
      if (!b) return;
      setFocus('sidebar');
      showSource(b.dataset.src);
    });
    R.side.addEventListener('dblclick', (e) => {
      const b = e.target.closest('.lb-src[data-src]');
      const c = b && crateById(b.dataset.src);
      if (c && (c.kind === 'crate' || c.kind === 'spotify')) { UI.editing = c.id; UI.invalidate('head'); }
    });
    R.side.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT') return;
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault(); e.stopPropagation();
      moveSource(e.key === 'ArrowDown' ? 1 : -1, true);
    });
    R.side.addEventListener('dragover', (e) => {
      const b = e.target.closest('[data-drop]');
      if (!b || !isTrackDrag(e)) return;
      e.preventDefault();
      try { e.dataTransfer.dropEffect = 'copy'; } catch (err) { /* ignore */ }
      for (const x of R.side.querySelectorAll('.drop')) if (x !== b) x.classList.remove('drop');
      b.classList.add('drop');
    });
    R.side.addEventListener('dragleave', (e) => { const b = e.target.closest('[data-drop]'); if (b && !b.contains(e.relatedTarget)) b.classList.remove('drop'); });
    R.side.addEventListener('drop', (e) => {
      const b = e.target.closest('[data-drop]');
      if (!b || !isTrackDrag(e)) return;
      e.preventDefault(); e.stopPropagation();
      b.classList.remove('drop');
      const id = e.dataTransfer.getData('text/x-dj-track');
      const target = b.dataset.drop;
      if (target === 'queue') enqueue(id);
      else if (addToCrate(target, [id])) toast('Added to “' + sourceName(target) + '”.', 'ok');
      else toast('Already in “' + sourceName(target) + '”.');
    });
    // table header sorting
    R.thead.addEventListener('click', (e) => {
      const b = e.target.closest('[data-sort]');
      if (!b) return;
      const col = b.dataset.sort;
      if (UI.sort.col === col) UI.sort.dir = -UI.sort.dir;
      else UI.sort = { col, dir: col === 'match' ? 1 : 1 };
      U.store.set('lib.sort', UI.sort);
      UI.range = [-1, -1];
      UI.invalidate('view');
    });
    // rows
    R.rows.addEventListener('click', (e) => {
      const row = e.target.closest('.lb-row');
      if (!row) return;
      const t = byId.get(row.dataset.id);
      if (!t) return;
      setFocus('list');
      select(t.id);
      const a = e.target.closest('[data-act]');
      if (a) doAct(a.dataset.act, t, a, +a.dataset.deck || 0);
    });
    R.rows.addEventListener('dblclick', (e) => {
      if (e.target.closest('[data-act]')) return;
      const row = e.target.closest('.lb-row');
      const t = row && byId.get(row.dataset.id);
      if (!t) return;
      if (!t.hasAudio) { openFindAudio(t); return; }
      const n = firstStoppedDeck();
      if (!n) { toast('Every deck is playing. Use Load 1–4 to replace one.', 'warn'); return; }
      loadToDeck(t.id, n);
    });
    R.rows.addEventListener('contextmenu', (e) => {
      const row = e.target.closest('.lb-row');
      const t = row && byId.get(row.dataset.id);
      if (!t) return;
      e.preventDefault();
      select(t.id);
      openMenu(t, { x: e.clientX, y: e.clientY });
    });
    R.rows.addEventListener('dragstart', (e) => {
      const row = e.target.closest('.lb-row');
      const t = row && byId.get(row.dataset.id);
      if (!t) return;
      select(t.id);
      dragStart(e, t);
    });
    document.addEventListener('dragend', dragEnd, true);
    // queue reordering by dragging rows
    R.rows.addEventListener('dragover', (e) => {
      if (UI.source !== 'queue' || !UI.dragId || !isTrackDrag(e)) return;
      const row = e.target.closest('.lb-row');
      if (!row) return;
      e.preventDefault();
      try { e.dataTransfer.dropEffect = 'move'; } catch (err) { /* ignore */ }
      const r = row.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2;
      for (const x of R.rows.querySelectorAll('.drop-before, .drop-after')) x.classList.remove('drop-before', 'drop-after');
      row.classList.add(after ? 'drop-after' : 'drop-before');
    });
    R.rows.addEventListener('drop', (e) => {
      if (UI.source !== 'queue' || !isTrackDrag(e)) return;
      const row = e.target.closest('.lb-row');
      if (!row) return;
      e.preventDefault(); e.stopPropagation();
      const id = e.dataTransfer.getData('text/x-dj-track');
      const r = row.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2;
      let to = +row.dataset.i + (after ? 1 : 0);
      const from = queue.indexOf(id);
      if (from < 0) { if (enqueue(id, { quiet: true })) queueMove(id, to); }
      else { if (from < to) to--; queueMove(id, to); }
      dragEnd();
    });
    // keyboard on the table
    R.table.addEventListener('keydown', (e) => {
      if (e.target !== R.table) return;
      const k = e.key;
      const page = Math.max(1, Math.floor((R.scroll.clientHeight || 200) / UI.rowH) - 1);
      let done = true;
      if (k === 'ArrowDown') moveSelection(1);
      else if (k === 'ArrowUp') moveSelection(-1);
      else if (k === 'PageDown') moveSelection(page);
      else if (k === 'PageUp') moveSelection(-page);
      else if (k === 'Home') { if (UI.view.length) select(UI.view[0].id, { reveal: true }); }
      else if (k === 'End') { if (UI.view.length) select(UI.view[UI.view.length - 1].id, { reveal: true }); }
      else if (k === 'Enter') {
        const t = selected();
        if (t) {
          if (!t.hasAudio) openFindAudio(t);
          else { const n = e.shiftKey ? ctlGet('R.deck') || 2 : firstStoppedDeck(); if (n) loadToDeck(t.id, n, { guard: true }); else toast('Every deck is playing. Use Load 1–4 to replace one.', 'warn'); }
        }
      } else if ((k === 'Delete' || k === 'Backspace') && selected()) {
        const t = selected(), c = crateById(UI.source);
        if (c && c.kind !== 'history') removeFromCrate(c.id, t.id); else if (UI.source === 'history') removeFromCrate('history', t.id); else done = false;
      } else if (k === 'ContextMenu' || (k === 'F10' && e.shiftKey)) {
        const t = selected();
        if (t) { const i = UI.view.indexOf(t); const el = R.rows.querySelector('[data-i="' + i + '"] .lb-ab-more'); openMenu(t, el || null); }
      } else done = false;
      if (done) { e.preventDefault(); e.stopPropagation(); }
    });
    R.table.addEventListener('focus', () => setFocus('list'));
    R.scroll.addEventListener('scroll', () => { closeMenu(); renderRows(false); }, { passive: true });
    // resize handle
    let drag = null;
    R.handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      drag = { y: e.clientY, h: UI.expanded ? UI.R.body.getBoundingClientRect().height : UI.height };
      if (UI.expanded) { UI.expanded = false; applyLayout(); }
      R.handle.setPointerCapture(e.pointerId);
      R.handle.classList.add('active');
    });
    R.handle.addEventListener('pointermove', (e) => { if (drag) setHeight(drag.h + (e.clientY - drag.y)); });
    const endDrag = () => { if (!drag) return; drag = null; R.handle.classList.remove('active'); window.dispatchEvent(new Event('resize')); };
    R.handle.addEventListener('pointerup', endDrag);
    R.handle.addEventListener('pointercancel', endDrag);
    R.handle.addEventListener('dblclick', () => setHeight(340));
    R.handle.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); setHeight(UI.height + (e.key === 'ArrowDown' ? 24 : -24)); }
    });
    // size changes → re-virtualise
    if (window.ResizeObserver) new ResizeObserver(() => { renderRows(false); }).observe(R.scroll);
    window.addEventListener('resize', U.throttle(() => { if (!UI.mounted) return; const before = UI.rowH; measureRow(); if (before !== UI.rowH) UI.invalidate('rows'); else renderRows(false); }, 120));
  }

  /* ====================================================================== *
   * Controller: BROWSE / PUSH / BACK / LOAD PREPARE / LOAD 1–4
   * ====================================================================== */
  function moveSource(steps, focusIt) {
    if (!UI.sourceOrder) { if (UI.mounted) renderSide(); else return; }
    const order = UI.sourceOrder || ['all'];
    let i = order.indexOf(UI.source);
    i = U.clamp((i < 0 ? 0 : i) + steps, 0, order.length - 1);
    showSource(order[i]);
    if (focusIt && UI.mounted) { UI.flush(); const b = UI.R.side.querySelector('.lb-src[aria-current="true"]'); if (b) b.focus(); }
  }
  function browse(v) {
    const steps = Math.round(v) || Math.sign(v);
    if (!steps) return;
    if (UI.mounted && UI.collapsed) setCollapsed(false);
    if (UI.focus === 'sidebar') { moveSource(steps); return; }
    if (UI.source === 'spotify') { setFocus('sidebar'); moveSource(steps); return; }
    if (UI.mounted && UI.need.view) UI.flush();
    moveSelection(steps);
  }
  function press() {
    if (UI.mounted && UI.collapsed) setCollapsed(false);
    if (UI.focus === 'sidebar') {
      setFocus('list');
      if (UI.mounted && UI.need.view) UI.flush();
      if (!UI.view.some((t) => t.id === selectedId) && UI.view.length) select(UI.view[0].id, { reveal: true });
    } else setFocus('sidebar');
    if (UI.mounted) UI.invalidate('side');
  }
  function back() {
    if (ctlGet('L.shift') > 0 || ctlGet('R.shift') > 0) { setExpanded(!UI.expanded); return; }
    setFocus('sidebar');
    if (UI.mounted) UI.invalidate('side');
  }
  function prepare() {
    const t = selected();
    if (!t) { toast('Select a track first (turn BROWSE), then press LOAD PREPARE to queue it.'); return; }
    enqueue(t.id);
  }
  function loadSelected(n) {
    const t = selected();
    if (!t) { toast('Select a track in the library first (turn BROWSE), then press LOAD ' + n + '.'); return; }
    loadToDeck(t.id, n, { guard: true });
  }

  /* ====================================================================== *
   * Init + wiring to the rest of the booth
   * ====================================================================== */
  const normSlots = (arr, posKey) => {
    const o = new Array(8).fill(null);
    if (Array.isArray(arr)) for (let i = 0; i < 8; i++) { const x = arr[i]; if (x && typeof x === 'object' && isNum(x[posKey])) o[i] = JSON.parse(JSON.stringify(x)); }
    return o;
  };
  let wired = false;
  function wireOnce() {
    if (wired) return;
    wired = true;
    const C = DJ.ctl;
    if (C) {
      for (const n of DJ.DECKS) {
        if (ctlHas('d' + n + '.load')) C.on('d' + n + '.load', (v) => { if (v > 0) loadSelected(n); });
        if (ctlHas('d' + n + '.master')) C.on('d' + n + '.master', () => UI.invalidate('rows sugg'));
        if (ctlHas('d' + n + '.playing')) C.on('d' + n + '.playing', (v) => {
          if (v > 0 && deckTrack[n] && !sessionPlayed.has(deckTrack[n])) { sessionPlayed.add(deckTrack[n]); UI.invalidate('rows'); }
          UI.invalidate('sugg');
        });
      }
      if (ctlHas('lib.browse')) C.on('lib.browse', (v) => { if (v) browse(v); });
      if (ctlHas('lib.press')) C.on('lib.press', (v) => { if (v > 0) press(); });
      if (ctlHas('lib.back')) C.on('lib.back', (v) => { if (v > 0) back(); });
      if (ctlHas('lib.prepare')) C.on('lib.prepare', (v) => { if (v > 0) prepare(); });
      for (const k of ['g.easy', 'L.deck', 'R.deck']) if (ctlHas(k)) C.on(k, () => UI.invalidate('sugg rows'));
    }
    const B = DJ.bus;
    B.on('deck:loaded', (e) => {
      if (!e || !e.track) return;
      const n = e.deck, old = deckTrack[n];
      if (old && loadedOn.has(old)) { loadedOn.get(old).delete(n); if (!loadedOn.get(old).size) loadedOn.delete(old); }
      deckTrack[n] = e.track.id;
      if (!loadedOn.has(e.track.id)) loadedOn.set(e.track.id, new Set());
      loadedOn.get(e.track.id).add(n);
      lastLoadedDeck = n;
      const t = byId.get(e.track.id);
      if (t && bootDone) bumpPlay(t, n);
      UI.invalidate('rows sugg');
    });
    B.on('deck:unloaded', (e) => {
      if (!e) return;
      const old = deckTrack[e.deck];
      if (old && loadedOn.has(old)) { loadedOn.get(old).delete(e.deck); if (!loadedOn.get(old).size) loadedOn.delete(old); }
      delete deckTrack[e.deck];
      UI.invalidate('rows sugg');
    });
    B.on('deck:cues', (e) => {
      const t = e && byId.get(e.trackId);
      if (!t) return;
      if (Array.isArray(e.cues)) t.cues = normSlots(e.cues, 'pos');
      if (Array.isArray(e.loops)) t.loops = normSlots(e.loops, 'in');
      if (isNum(e.cuePoint)) t.cuePoint = e.cuePoint;
      markTrack(t); changedSoon();
    });
    B.on('deck:grid', (e) => {
      const t = e && byId.get(e.trackId);
      if (!t) return;
      if (isNum(e.bpm) && e.bpm > 20 && e.bpm < 400) t.bpm = Math.round(e.bpm * 1000) / 1000;
      if (isNum(e.firstBeat)) t.firstBeat = e.firstBeat;
      markTrack(t); changedSoon();
    });
    B.on('app:demo-ready', () => { bootDone = true; setTimeout(analyzeBacklog, 2000); });
    B.on('library:changed', () => UI.invalidate('view side head sugg'));
    B.on('spotify:changed', () => UI.invalidate('side head'));
    B.on('view', (e) => { if (e && e.name !== 'booth') closeMenu(); });
    window.addEventListener('pagehide', () => { flushNow(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) flushNow(); });
  }

  function init() {
    if (initP) return initP;
    initP = (async () => {
      await Store.open();
      for (const r of await Store.all('tracks')) {
        try { if (r && r.id) addTrack(normTrack(Object.assign({}, r))); } catch (e) { console.warn('[library] bad track record', e); }
      }
      const saved = (await Store.all('crates')).filter((c) => c && Array.isArray(c.trackIds)).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      for (const c of saved) {
        const ids = c.trackIds.filter((id, i, a) => byId.has(id) && a.indexOf(id) === i);
        if (c.id === 'history') history.trackIds.splice(0, history.trackIds.length, ...ids);
        else if (c.id === 'queue') queue.splice(0, queue.length, ...ids);
        else if (c.kind === 'crate' || c.kind === 'spotify') crates.push({ id: String(c.id), kind: c.kind, name: clean(c.name) || 'Crate', trackIds: ids, createdAt: c.createdAt || 0 });
      }
      inited = true;
      wireOnce();
      if (UI.mounted) applyLayout();
      changed();
      if (queue.length) DJ.bus.emit('library:queue', { queue: queue.slice() });
    })().catch((e) => {
      console.error('[library] init failed', e);
      if (Store.mode === 'none') Store.mode = 'memory';
      inited = true;
      wireOnce();
    });
    return initP;
  }
  const ready = () => init();

  /* ====================================================================== *
   * Public API
   * ====================================================================== */
  DJ.library = {
    init, mount,
    tracks, crates, queue,
    importFiles, addBuffer, addReferences, attachAudio,
    getAudioBuffer, getWaveform,
    update, remove,
    selected, select,
    enqueue, dequeue, peekQueue,
    suggest, loadToDeck,
    // extras (see the module report)
    get isReady() { return inited; },
    whenReady: ready,
    get storage() { return Store.mode; },
    queueMove, queueRemove, queueClear,
    createCrate, renameCrate, deleteCrate, addToCrate, removeFromCrate, clearHistory, clearAll,
    findAudioMatches, linkToExisting, autoMatchCrate,
    firstStoppedDeck, idleDeck, masterContext,
    showSource, get source() { return UI.source; }, get focus() { return UI.focus; },
    get expanded() { return UI.expanded; }, setExpanded, setCollapsed,
    get view() { return UI.view; },
    openFindAudio, pickLinkFile, findLinks, flush: flushNow,
    get lastImportedCrate() { return lastImportedCrate; },
    util: { parseKey, parseBpm, parseFileName, readTags, parseId3v2, titleKey, matchScore, artistSet },
  };
})();
