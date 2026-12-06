// "Import Spotify playlist": reads a playlist's track LIST (no audio: Spotify audio only plays inside
// apps Spotify licenses, and this page cannot reach Spotify's servers). Accepts
//   - a CSV exported by free tools such as Exportify (column names/order tolerated:
//     "Track Name", "Artist Name(s)", "Album Name", "Duration (ms)", "Tempo", "Key", "Mode", ...),
//   - pasted text, one "Artist - Title" per line.
// Entries are fuzzy-matched against the library (case, accents, feat., "(Original Mix)", "- Remastered",
// punctuation; title + artist, duration as tie-break), the matches go into a crate named after the
// playlist, and the rest come back as a "Missing" list with search links to legal stores.

const MAX_ROWS = 5000;
const clean = (v, max = 300) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

// ---------------------------------------------------------------- parsing

/** RFC 4180-ish CSV (quotes, doubled quotes, newlines in quotes). Delimiter auto-detected (, ; tab). */
export function parseCsv(text) {
  const first = text.slice(0, text.indexOf('\n') >>> 0 || 2000);
  const delim = [',', ';', '\t'].map(d => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c;
    } else if (c === '"' && f === '') q = true;
    else if (c === delim) { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(f); f = ''; if (row.some(x => x.trim())) rows.push(row); row = [];
      if (rows.length > MAX_ROWS) break;
    } else f += c;
  }
  row.push(f); if (row.some(x => x.trim())) rows.push(row);
  return rows;
}

const hkey = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '');
const COLS = {
  title: ['trackname', 'name', 'title', 'track', 'song', 'songname', 'tracktitle'],
  artist: ['artistnames', 'artistname', 'artists', 'artist', 'artistsnames', 'performer'],
  album: ['albumname', 'album'],
  durationMs: ['durationms', 'duration', 'length', 'tracklength', 'time'],
  bpm: ['tempo', 'bpm'],
  key: ['key'],
  mode: ['mode'],
};
const isSpotifyLink = s => /open\.spotify\.com|spotify:(track|playlist|album):|spotify\.link\//i.test(s);
const CAMELOT_MAJ = ['8B', '3B', '10B', '5B', '12B', '7B', '2B', '9B', '4B', '11B', '6B', '1B'];   // pitch class C..B
const CAMELOT_MIN = ['5A', '12A', '7A', '2A', '9A', '4A', '11A', '6A', '1A', '8A', '3A', '10A'];

function parseDuration(v, header) {
  const s = clean(v, 20);
  if (!s) return 0;
  if (/^\d+:\d{1,2}(:\d{1,2})?$/.test(s)) return s.split(':').reduce((a, x) => a * 60 + Number(x), 0) * 1000;
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return header === 'durationms' || n > 10000 ? n : n * 1000;     // ms column, or seconds
}

/** Split an artist field ("A, B", "A;B", "A & B", "A feat. B") into names. */
export function splitArtists(s) {
  return clean(s).split(/\s*(?:,|;|\/|&|\bx\b|\band\b|\bfeat\.?|\bft\.?|\bfeaturing|\bwith\b|\bvs\.?)\s*/i).map(x => x.trim()).filter(Boolean);
}

/**
 * Parse an upload or pasted text. Returns {entries: [{title, artist, album, durationMs, bpm, key}],
 * format: 'csv'|'text', links: number of Spotify links that were pasted (cannot be read), skipped}.
 */
export function parsePlaylistInput(text) {
  text = String(text ?? '').replace(/^﻿/, '').slice(0, 4e6);
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const links = lines.filter(isSpotifyLink).length;
  const rows = parseCsv(text);
  const head = rows[0]?.map(hkey) || [];
  const find = names => { for (const n of names) { const i = head.indexOf(n); if (i >= 0) return i; } return -1; };
  const ci = Object.fromEntries(Object.entries(COLS).map(([k, v]) => [k, find(v)]));
  if (rows.length && head.length > 1 && ci.title >= 0) {
    const entries = []; let skipped = 0;
    for (const r of rows.slice(1)) {
      const title = clean(r[ci.title]);
      if (!title) { skipped++; continue; }
      const pc = ci.key >= 0 ? Number(r[ci.key]) : NaN, mode = ci.mode >= 0 ? Number(r[ci.mode]) : NaN;
      entries.push({
        title, artist: ci.artist >= 0 ? clean(r[ci.artist]) : '',
        album: ci.album >= 0 ? clean(r[ci.album]) : '',
        durationMs: ci.durationMs >= 0 ? parseDuration(r[ci.durationMs], head[ci.durationMs]) : 0,
        bpm: ci.bpm >= 0 && Number(r[ci.bpm]) > 0 ? Math.round(Number(r[ci.bpm]) * 10) / 10 : 0,
        key: Number.isInteger(pc) && pc >= 0 && pc < 12 && (mode === 0 || mode === 1) ? (mode ? CAMELOT_MAJ : CAMELOT_MIN)[pc] : '',
      });
    }
    return { entries, format: 'csv', links: 0, skipped };
  }
  // Pasted text: "Artist - Title" (or en/em dash). A line without a separator is a bare title.
  const entries = []; let skipped = 0;
  for (const l of lines) {
    if (isSpotifyLink(l) || /^https?:\/\//i.test(l)) { skipped++; continue; }
    const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(l.replace(/^\d+[.)]\s+/, ''));
    if (m) entries.push({ artist: clean(m[1]), title: clean(m[2]), album: '', durationMs: 0, bpm: 0, key: '' });
    else entries.push({ artist: '', title: clean(l), album: '', durationMs: 0, bpm: 0, key: '' });
    if (entries.length >= MAX_ROWS) break;
  }
  return { entries, format: 'text', links, skipped };
}

// ---------------------------------------------------------------- matching

/** Normalise a title or artist for comparison. */
export function norm(s) {
  return clean(s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[([](?:feat|ft|featuring|with)\.?\s[^)\]]*[)\]]/g, ' ')          // (feat. X)
    .replace(/\s(?:feat|ft|featuring)\.?\s.*$/g, ' ')                         // feat. X ...
    .replace(/[([]\s*original(?: mix| version)?\s*[)\]]/g, ' ')                // (Original Mix)
    .replace(/[([][^)\]]*remaster[^)\]]*[)\]]/g, ' ')                          // (Remastered 2011)
    .replace(/\s[-–—]\s[^-–—]*remaster.*$/g, ' ')                              // - Remastered 2009 / - 2011 Remaster
    .replace(/\s[-–—]\s*original(?: mix| version)?\s*$/g, ' ')                 // - Original Mix
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

const bigrams = s => { const b = new Map(); const t = ` ${s} `; for (let i = 0; i < t.length - 1; i++) { const g = t.slice(i, i + 2); b.set(g, (b.get(g) || 0) + 1); } return b; };
/** Dice coefficient on character bigrams (0..1). */
function dice(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const A = bigrams(a), B = bigrams(b); let inter = 0, na = 0, nb = 0;
  for (const v of A.values()) na += v;
  for (const [g, v] of B) { nb += v; inter += Math.min(v, A.get(g) || 0); }
  return (2 * inter) / (na + nb);
}
function artistScore(a, b) {
  const A = splitArtists(a).map(norm).filter(Boolean), B = splitArtists(b).map(norm).filter(Boolean);
  if (!A.length || !B.length) return null;                 // unknown: neutral
  let best = 0;
  for (const x of A) for (const y of B) best = Math.max(best, dice(x, y));
  return best;
}

/**
 * Match entries against library tracks ({id, title, artist, duration (s)}).
 * Returns {matched: [{entry, track, score}], missing: [entry]}. A track is used once.
 */
export function matchEntries(entries, tracks) {
  const lib = tracks.map(t => ({ t, title: norm(t.title), artist: t.artist || '' }));
  const used = new Set(), matched = [], missing = [];
  for (const e of entries) {
    const et = norm(e.title);
    let best = null;
    for (const c of lib) {
      if (used.has(c.t.id)) continue;
      const ts = dice(et, c.title);
      if (ts < 0.72) continue;
      const as = artistScore(e.artist, c.artist);
      const score = as === null ? ts * 0.92 : ts * 0.65 + as * 0.35;
      const dd = e.durationMs && c.t.duration ? Math.abs(e.durationMs / 1000 - c.t.duration) : null;
      const cand = { c, score: score + (dd !== null && dd < 4 ? 0.02 : 0), ts, as, dd };
      if (!best || cand.score > best.score + 0.01 ||
          (Math.abs(cand.score - best.score) <= 0.01 && cand.dd !== null && (best.dd === null || cand.dd < best.dd))) best = cand;
    }
    const ok = best && best.ts >= 0.8 && best.score >= 0.74 && (best.as === null || best.as >= 0.5);
    if (ok) { used.add(best.c.t.id); matched.push({ entry: e, track: best.c.t, score: Math.round(best.score * 100) / 100 }); }
    else missing.push(e);
  }
  return { matched, missing };
}

// ---------------------------------------------------------------- stores + import

const enc = encodeURIComponent;
/** One-click search links at legal stores for an entry. */
export function storeLinks(e) {
  const q = [splitArtists(e.artist)[0] || '', e.title].filter(Boolean).join(' ').trim();
  return [
    { name: 'Beatport', url: `https://www.beatport.com/search?q=${enc(q)}` },
    { name: 'Bandcamp', url: `https://bandcamp.com/search?q=${enc(q)}` },
    { name: 'Traxsource', url: `https://www.traxsource.com/search?term=${enc(q)}` },
    { name: 'Juno', url: `https://www.junodownload.com/search/?q%5Ball%5D%5B%5D=${enc(q)}` },
    { name: 'Amazon', url: `https://www.amazon.com/s?k=${enc(q)}&i=digital-music` },
    { name: 'iTunes', url: `https://music.apple.com/us/search?term=${enc(q)}` },
  ];
}
export const entryLabel = e => (e.artist ? `${e.artist} - ${e.title}` : e.title);

/** Playlist name from a file name ("My Mix.csv" -> "My Mix"). */
export const nameFromFile = n => clean(String(n || '').replace(/\.(csv|txt|tsv)$/i, '').replace(/[_]+/g, ' '), 60);

/**
 * Parse, match and create the crate. Returns {name, format, total, links, skipped, matched, missing, crateId}.
 * library: {search(''), createCrate(name), addToCrate(id, ids)}.
 */
export async function importSpotifyPlaylist(library, text, { name = '' } = {}) {
  const parsed = parsePlaylistInput(text);
  const tracks = library.search('') || [];
  const { matched, missing } = matchEntries(parsed.entries, tracks);
  const crateName = clean(name, 60) || 'Spotify playlist';
  let crateId = null;
  if (matched.length) {
    const crate = await library.createCrate(crateName);
    crateId = crate?.id ?? null;
    if (crateId) await library.addToCrate(crateId, matched.map(m => m.track.id));
  }
  return { name: crateName, format: parsed.format, total: parsed.entries.length, links: parsed.links, skipped: parsed.skipped, matched, missing, crateId };
}
