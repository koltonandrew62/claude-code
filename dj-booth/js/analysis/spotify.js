// "Import Spotify playlist": reads a playlist's track LIST (never audio) and matches it against the
// library. Spotify audio can't be played outside apps Spotify licenses, and this page can't reach
// Spotify's servers, so the input is an export: a CSV from a free tool such as Exportify (columns like
// "Track Name", "Artist Name(s)", "Album Name", "Duration (ms)", in any order), or pasted text with one
// "Artist - Title" per line. Everything here is untrusted text: capped strings, never markup.

const MAX_ROWS = 10000;
const s = (v, max = 300) => (v == null ? '' : String(v).slice(0, max).trim());

/** RFC 4180-ish CSV (quoted fields, "" escapes, CRLF/LF, comma or semicolon or tab). */
export function parseCsv(text) {
  const t = String(text || '').replace(/^﻿/, '');
  const firstLine = t.slice(0, t.indexOf('\n') >>> 0);
  const count = ch => (firstLine.match(new RegExp(ch === '\t' ? '\\t' : `\\${ch}`, 'g')) || []).length;
  const sep = [',', ';', '\t'].sort((a, b) => count(b) - count(a))[0];
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) {
      if (c === '"') { if (t[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"' && field === '') q = true;
    else if (c === sep) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(x => x !== '')) rows.push(row);
      row = [];
      if (rows.length > MAX_ROWS) break;
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); if (row.some(x => x !== '')) rows.push(row); }
  return rows;
}

const HEAD = {
  title: /^(track ?name|title|song|track|name|song ?name)$/i,
  artist: /^(artist ?name\(?s?\)?|artists?|artist ?names?|performer)$/i,
  album: /^(album ?name|album)$/i,
  duration: /^(duration|duration ?\(ms\)|length|time|duration_ms)$/i,
  playlist: /^(playlist ?name|playlist)$/i,
};
const findCol = (head, re) => head.findIndex(h => re.test(h.replace(/[_\s]+/g, ' ').trim()));

/** Duration cell -> seconds: "215000" (ms), "3:35", "215" (s). */
function seconds(v, isMs) {
  const x = s(v, 20);
  if (!x) return null;
  const m = /^(\d+):(\d{1,2})(?::(\d{1,2}))?$/.exec(x);
  if (m) return m[3] ? +m[1] * 3600 + +m[2] * 60 + +m[3] : +m[1] * 60 + +m[2];
  const n = parseFloat(x);
  if (!Number.isFinite(n) || n <= 0) return null;
  return isMs || n > 3600 ? n / 1000 : n;
}

/** Split "A, B & C" / "A;B" into artists (Exportify joins several artists with commas). */
const splitArtists = a => s(a, 600).split(/\s*[,;/&]\s*|\s+(?:x|and|feat\.?|ft\.?|featuring)\s+/i).map(x => x.trim()).filter(Boolean);

/**
 * CSV text -> {name, entries:[{title, artist, artists[], album, duration|null}]}. Throws a friendly
 * Error when no title column can be found.
 */
export function parseSpotifyCsv(text, fallbackName = 'Spotify playlist') {
  const rows = parseCsv(text);
  if (!rows.length) throw new Error('That file is empty.');
  const head = rows[0].map(h => s(h, 80));
  const ti = findCol(head, HEAD.title), ar = findCol(head, HEAD.artist), al = findCol(head, HEAD.album);
  const du = findCol(head, HEAD.duration), pl = findCol(head, HEAD.playlist);
  if (ti < 0) throw new Error('This CSV has no "Track Name" (or "Title") column. Export the playlist with a tool such as Exportify and try again.');
  const isMs = du >= 0 && /ms/i.test(head[du]);
  const entries = [];
  let name = '';
  for (const r of rows.slice(1, MAX_ROWS + 1)) {
    const title = s(r[ti]);
    if (!title) continue;
    const artist = ar >= 0 ? s(r[ar], 600) : '';
    if (!name && pl >= 0) name = s(r[pl], 120);
    entries.push({ title, artist: splitArtists(artist).join(', '), artists: splitArtists(artist), album: al >= 0 ? s(r[al]) : '', duration: du >= 0 ? seconds(r[du], isMs) : null });
  }
  return { name: name || fallbackName, entries };
}

/** Pasted text, one "Artist - Title" per line (also "Title by Artist", or a bare title). */
export function parsePastedList(text) {
  const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(0, MAX_ROWS);
  const links = lines.filter(l => /(^|\/\/)(open|play)\.spotify\.com\/|^spotify:/i.test(l));
  const entries = [];
  for (const l of lines) {
    if (links.includes(l) || /^https?:\/\//i.test(l)) continue;
    const line = l.replace(/^\d+[.)]\s+/, '').replace(/\s+\(?\d{1,2}:\d{2}\)?$/, '');
    let artist = '', title = line;
    const dash = line.match(/^(.+?)\s+[-–—]\s+(.+)$/);
    const by = line.match(/^(.+?)\s+by\s+(.+)$/i);
    if (dash) { artist = dash[1]; title = dash[2]; } else if (by) { title = by[1]; artist = by[2]; }
    entries.push({ title: s(title), artist: s(artist, 600), artists: splitArtists(artist), album: '', duration: null });
  }
  return { entries, links: links.length };
}

// ---------------------------------------------------------------- fuzzy matching

const VERSION_WORDS = /\b(original|extended|radio|club|album|single|edit|mix|version|remaster(?:ed)?|\d{4}|explicit|clean|mono|stereo|live)\b/;
/** Lower case, no accents, no "feat." credits, no "(Original Mix)" / "- Remastered 2011", punctuation as spaces. */
export function normTitle(x) {
  let t = String(x || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
  t = t.replace(/[([]\s*(feat\.?|ft\.?|featuring|with)\s[^)\]]*[)\]]/g, ' ')
    .replace(/\s(feat\.?|ft\.?|featuring)\s.*$/, ' ');
  // trailing "(Original Mix)", "[Radio Edit]", "- Remastered 2011", "- Single Version"; keep real remix names
  t = t.replace(/[([]([^)\]]*)[)\]]/g, (m, inner) => (VERSION_WORDS.test(inner) && !/\bremix\b|\bdub\b|\brework\b|\bvip\b/.test(inner) ? ' ' : ` ${inner} `));
  t = t.replace(/\s[-–—]\s(.*)$/, (m, tail) => (VERSION_WORDS.test(tail) && !/\bremix\b/.test(tail) ? ' ' : ` ${tail}`));
  return t.replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}
export const normArtist = x => String(x || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/^the /, '').trim();

const tokens = x => new Set(x.split(' ').filter(w => w.length > 1 || /\d/.test(w)));
function sim(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const A = tokens(a), B = tokens(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  const dice = 2 * inter / (A.size + B.size);
  const contain = (a.includes(b) || b.includes(a)) ? Math.min(a.length, b.length) / Math.max(a.length, b.length) : 0;
  return Math.max(dice, contain * 0.95);
}

/**
 * Match entries against library tracks. Returns [{entry, track|null, score}]. Title counts most;
 * artist confirms (any credited artist); duration (±4 s) breaks ties. Each library track is used once
 * per playlist only if it's the best for that entry (duplicates in a playlist map to the same track).
 */
export function matchEntries(entries, libraryTracks) {
  const lib = libraryTracks.map(t => {
    const fromFile = String(t.fileName || '').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/^\d+[\s._-]+/, '').replace(/[_]+/g, ' ');
    return { t, title: normTitle(t.title || fromFile), file: normTitle(fromFile), artist: normArtist(t.artist), artists: String(t.artist || '').split(/\s*[,;/&]\s*|\s+(?:x|and|feat\.?|ft\.?)\s+/i).map(normArtist).filter(Boolean) };
  });
  const byWord = new Map();
  lib.forEach((L, i) => { for (const w of tokens(`${L.title} ${L.file}`)) { if (!byWord.has(w)) byWord.set(w, []); byWord.get(w).push(i); } });
  return entries.map(e => {
    const et = normTitle(e.title), ea = (e.artists?.length ? e.artists : [e.artist]).map(normArtist).filter(Boolean);
    const cand = new Set();
    for (const w of tokens(et)) for (const i of byWord.get(w) || []) cand.add(i);
    let best = null, bestScore = 0, bestDur = Infinity;
    for (const i of cand) {
      const L = lib[i];
      const ts = Math.max(sim(et, L.title), sim(et, L.file) * 0.95);
      if (ts < 0.6) continue;
      let as = 0.5;  // unknown artist on either side: neutral
      if (ea.length && (L.artists.length || L.artist)) {
        as = 0;
        for (const a of ea) {
          as = Math.max(as, sim(a, L.artist), ...L.artists.map(b => sim(a, b)));
          if (L.file && L.file.includes(a)) as = Math.max(as, 0.9);
        }
      }
      const score = ts * 0.7 + as * 0.3;
      const dur = e.duration && L.t.duration ? Math.abs(e.duration - L.t.duration) : 30;
      if (score > bestScore + 0.02 || (Math.abs(score - bestScore) <= 0.02 && dur < bestDur)) { best = L.t; bestScore = Math.max(score, bestScore); bestDur = dur; }
    }
    // need a solid title match, plus the artist unless it's unknown
    const ok = best && bestScore >= 0.78;
    return { entry: e, track: ok ? best : null, score: Math.round(bestScore * 100) / 100 };
  });
}

/** Search links to legal stores for a missing track. */
export function storeLinks(e) {
  const q = encodeURIComponent([e.artists?.[0] || e.artist, e.title].filter(Boolean).join(' ').slice(0, 200));
  return [
    ['Beatport', `https://www.beatport.com/search?q=${q}`],
    ['Bandcamp', `https://bandcamp.com/search?q=${q}`],
    ['Traxsource', `https://www.traxsource.com/search?term=${q}`],
    ['Juno', `https://www.junodownload.com/search/?q%5Ball%5D%5B%5D=${q}`],
    ['Amazon', `https://www.amazon.com/s?k=${q}&i=digital-music`],
    ['iTunes', `https://music.apple.com/search?term=${q}`],
  ];
}
