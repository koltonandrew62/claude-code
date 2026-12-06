// Playlist file parsers: M3U / M3U8 (extended or plain), PLS and rekordbox collection XML.
// Everything here is untrusted text: values are length-capped strings and clamped numbers, never markup.
//
// parsePlaylistFile(file) -> {
//   format: 'm3u' | 'pls' | 'rekordbox',
//   playlists: [{ name, entries: [{ path, name /* file name */, size|null, title, artist, duration|null, ref }] }],
//   tracks: Map(ref -> { name, size, title, artist, album, genre, comment, bpm, key (string), rating 0..5, color, cues, memoryCue })
//                                                                       // rekordbox COLLECTION data, else empty
// }

import { baseName } from './importer.js';

const MAX_TEXT = 48 << 20;  // 48 MB of playlist text is far beyond any real collection export
const MAX_ENTRIES = 100000;
const s = (v, max = 512) => (v == null ? '' : String(v).slice(0, max).trim());
const n = (v, lo, hi) => { const x = parseFloat(v); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : null; };

/** Bytes -> text: UTF-8 (with or without BOM), falling back to Windows-1252 for old .m3u files. */
export function decodeText(buf) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (u8[0] === 0xff && u8[1] === 0xfe) return new TextDecoder('utf-16le').decode(u8);
  if (u8[0] === 0xfe && u8[1] === 0xff) return new TextDecoder('utf-16be').decode(u8);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(u8).replace(/^﻿/, ''); }
  catch (e) { return new TextDecoder('windows-1252').decode(u8); }
}

function entry(path, extra = {}) {
  const p = s(path, 2048);
  return { path: p, name: baseName(p), size: extra.size ?? null, title: s(extra.title), artist: s(extra.artist), duration: extra.duration ?? null, ref: extra.ref ?? null };
}

/** "Artist - Title" display text from #EXTINF / PLS TitleN. */
function splitDisplay(t) {
  const txt = s(t), i = txt.indexOf(' - ');
  return i > 0 ? { artist: txt.slice(0, i).trim(), title: txt.slice(i + 3).trim() } : { artist: '', title: txt };
}

export function parseM3U(text, name = 'Playlist') {
  const entries = [];
  let pending = null, listName = '';
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      const inf = /^#EXTINF:\s*(-?[\d.]+)\s*(?:[^,]*)?,(.*)$/i.exec(line);
      if (inf) pending = { duration: n(inf[1], 0, 86400) || null, ...splitDisplay(inf[2]) };
      const pl = /^#PLAYLIST:(.*)$/i.exec(line);
      if (pl) listName = s(pl[1], 128);
      continue;
    }
    const e = entry(line, pending || {});
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(line) && !/^file:/i.test(line)) e.url = true; // a stream URL: never fetched
    entries.push(e);
    pending = null;
    if (entries.length >= MAX_ENTRIES) break;
  }
  return { format: 'm3u', playlists: [{ name: listName || name, entries }], tracks: new Map() };
}

export function parsePLS(text, name = 'Playlist') {
  const files = new Map();
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const m = /^\s*(File|Title|Length)(\d+)\s*=\s*(.*)$/i.exec(raw);
    if (!m) continue;
    const i = +m[2];
    if (!(i >= 0 && i < MAX_ENTRIES)) continue;
    const e = files.get(i) || {};
    e[m[1].toLowerCase()] = m[3];
    files.set(i, e);
  }
  const entries = [...files.keys()].sort((a, b) => a - b).map(i => files.get(i)).filter(e => e.file)
    .map(e => {
      const d = splitDisplay(e.title || '');
      const out = entry(e.file, { ...d, duration: e.length != null && +e.length > 0 ? n(e.length, 0, 86400) : null });
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(e.file) && !/^file:/i.test(e.file)) out.url = true;
      return out;
    });
  return { format: 'pls', playlists: [{ name, entries }], tracks: new Map() };
}

/** rekordbox POSITION_MARK colours come as Red/Green/Blue attributes. */
const rgbHex = (r, g, b) => {
  const c = [r, g, b].map(v => n(v, 0, 255));
  return c.every(v => v != null) ? '#' + c.map(v => Math.round(v).toString(16).padStart(2, '0')).join('') : null;
};

/**
 * rekordbox "Export Collection in xml format". COLLECTION/TRACK carries file info, tempo, key, rating,
 * colour and POSITION_MARK cues (Num 0-7 hot cues A-H, Num -1 memory cues). PLAYLISTS/NODE Type="1"
 * are playlists whose TRACK Key is a TrackID (KeyType 0) or a Location (KeyType 1); folders nest.
 */
export function parseRekordbox(text) {
  if (typeof DOMParser === 'undefined') throw new Error('This browser cannot read XML files.');
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('The XML file is damaged or incomplete.');
  const root = doc.documentElement;
  if (!root || root.nodeName !== 'DJ_PLAYLISTS') throw new Error('This XML file is not a rekordbox collection export (no DJ_PLAYLISTS).');
  const tracks = new Map(), byLocation = new Map();
  let count = 0;
  for (const t of root.querySelectorAll(':scope > COLLECTION > TRACK')) {
    if (++count > MAX_ENTRIES) break;
    const id = s(t.getAttribute('TrackID'), 64), loc = s(t.getAttribute('Location'), 2048);
    const cues = Array(8).fill(null);
    let memoryCue = null;
    for (const m of t.querySelectorAll(':scope > POSITION_MARK')) {
      const start = n(m.getAttribute('Start'), 0, 86400), num = parseInt(m.getAttribute('Num'), 10);
      if (start == null) continue;
      if (num >= 0 && num < 8) {
        cues[num] = { time: start, color: rgbHex(m.getAttribute('Red'), m.getAttribute('Green'), m.getAttribute('Blue')), label: s(m.getAttribute('Name'), 64) };
      } else if (num === -1 && memoryCue == null) memoryCue = start;
    }
    const colour = /^0x([0-9a-f]{6})$/i.exec(t.getAttribute('Colour') || '');
    const rating = n(t.getAttribute('Rating'), 0, 255);
    const info = {
      ref: id || loc, location: loc, name: baseName(loc), size: n(t.getAttribute('Size'), 0, 1e12),
      title: s(t.getAttribute('Name')), artist: s(t.getAttribute('Artist')), album: s(t.getAttribute('Album')),
      genre: s(t.getAttribute('Genre')), comment: s(t.getAttribute('Comments'), 1024), label: s(t.getAttribute('Label')),
      year: s(t.getAttribute('Year'), 8), bpm: n(t.getAttribute('AverageBpm'), 0, 400) || null, key: s(t.getAttribute('Tonality'), 16),
      rating: rating == null ? null : Math.round(rating / 51), color: colour ? `#${colour[1].toLowerCase()}` : null,
      duration: n(t.getAttribute('TotalTime'), 0, 86400), cues, memoryCue,
    };
    if (id) tracks.set(id, info);
    if (loc) byLocation.set(loc, info);
  }
  const playlists = [];
  const walk = (node, prefix) => {
    for (const child of node.children) {
      if (child.nodeName !== 'NODE') continue;
      const name = s(child.getAttribute('Name'), 128) || 'Playlist';
      if (child.getAttribute('Type') === '0') { walk(child, prefix ? `${prefix} / ${name}` : name); continue; }
      const byLoc = child.getAttribute('KeyType') === '1';
      const entries = [];
      for (const t of child.children) {
        if (t.nodeName !== 'TRACK' || entries.length >= MAX_ENTRIES) continue;
        const key = s(t.getAttribute('Key'), 2048);
        const info = byLoc ? byLocation.get(key) : tracks.get(key);
        entries.push(info ? { ...entry(info.location, info), ref: info.ref } : entry(byLoc ? key : '', { title: byLoc ? '' : `rekordbox track ${key}` }));
      }
      playlists.push({ name: prefix ? `${prefix} / ${name}` : name, entries });
      if (playlists.length > 2000) return;
    }
  };
  const top = root.querySelector(':scope > PLAYLISTS > NODE');
  if (top) walk(top, '');
  // Collection entries keyed by ref (TrackID, or Location when there is no id).
  const all = new Map();
  for (const info of tracks.values()) all.set(info.ref, info);
  for (const info of byLocation.values()) if (!all.has(info.ref)) all.set(info.ref, info);
  return { format: 'rekordbox', playlists, tracks: all };
}

/** Read and parse a playlist File by extension (and content sniffing for .xml). */
export async function parsePlaylistFile(file) {
  if (!(file instanceof Blob)) throw new Error('No file.');
  if (file.size > MAX_TEXT) throw new Error('That playlist file is too large.');
  const text = decodeText(await file.arrayBuffer());
  const name = s(file.name || 'Playlist', 200).replace(/\.[a-z0-9]{1,5}$/i, '') || 'Playlist';
  const ext = (/\.([a-z0-9]+)$/i.exec(file.name || '') || [])[1]?.toLowerCase() || '';
  const head = text.slice(0, 2000);
  if (ext === 'xml' || /<DJ_PLAYLISTS/i.test(head)) return parseRekordbox(text);
  if (ext === 'pls' || /^\s*\[playlist\]/i.test(head)) return parsePLS(text, name);
  if (ext === 'm3u' || ext === 'm3u8' || /^#EXTM3U/.test(head.trimStart())) return parseM3U(text, name);
  throw new Error('Afterhours reads M3U, M3U8, PLS and rekordbox XML playlists.');
}
