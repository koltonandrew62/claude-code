// Tag readers: ID3v2.2/2.3/2.4 (+ ID3v1 fallback), MP4/M4A ilst, FLAC Vorbis comments + PICTURE,
// WAV LIST/INFO (and embedded "id3 " chunks). Only the bytes needed are sliced from the Blob.
//
// readTags(blob, fileName) -> {title, artist, album, genre, year, comment, label, bpm, key, artwork: Blob|null}
// Every field may be '' / 0 / null. Values are plain strings: callers must render them as text, never markup.
//
// Files are untrusted: every size field is bounds-checked against what is actually there, allocations are
// capped (MAX_TAG / MAX_PICTURE), strings are truncated, and any parser error just yields fewer tags.

const MAX_TAG = 16 << 20;      // largest tag block we will read into memory
const MAX_PICTURE = 8 << 20;   // largest embedded artwork we keep
const MAX_TEXT = 1024;         // characters kept per text field

const latin1 = new TextDecoder('latin1');
const utf8 = new TextDecoder('utf-8');
const utf16le = new TextDecoder('utf-16le');
const utf16be = new TextDecoder('utf-16be');

async function bytes(blob, off, len) {
  if (off >= blob.size || len <= 0) return new Uint8Array(0);
  return new Uint8Array(await blob.slice(off, Math.min(blob.size, off + len)).arrayBuffer());
}
const ascii = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n));
const be32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const le32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const syncsafe = (b, o) => (b[o] << 21) | (b[o + 1] << 14) | (b[o + 2] << 7) | b[o + 3];
const clean = s => (s || '').replace(/\0+$/g, '').replace(/\0/g, ' / ').replace(/[\u0001-\u001f\u007f]/g, ' ').trim().slice(0, MAX_TEXT);
const picture = (data, type) => (data.length && data.length <= MAX_PICTURE && /^image\/[a-z0-9.+-]+$/i.test(type) ? new Blob([data.slice()], { type }) : null);

// ID3v1 genre list (the commonly used first 126 entries + the dance-music ones that matter here).
const GENRES = ('Blues,Classic Rock,Country,Dance,Disco,Funk,Grunge,Hip-Hop,Jazz,Metal,New Age,Oldies,Other,Pop,R&B,Rap,' +
  'Reggae,Rock,Techno,Industrial,Alternative,Ska,Death Metal,Pranks,Soundtrack,Euro-Techno,Ambient,Trip-Hop,Vocal,' +
  'Jazz+Funk,Fusion,Trance,Classical,Instrumental,Acid,House,Game,Sound Clip,Gospel,Noise,AlternRock,Bass,Soul,Punk,' +
  'Space,Meditative,Instrumental Pop,Instrumental Rock,Ethnic,Gothic,Darkwave,Techno-Industrial,Electronic,Pop-Folk,' +
  'Eurodance,Dream,Southern Rock,Comedy,Cult,Gangsta,Top 40,Christian Rap,Pop/Funk,Jungle,Native American,Cabaret,' +
  'New Wave,Psychedelic,Rave,Showtunes,Trailer,Lo-Fi,Tribal,Acid Punk,Acid Jazz,Polka,Retro,Musical,Rock & Roll,Hard Rock,' +
  'Folk,Folk-Rock,National Folk,Swing,Fast Fusion,Bebob,Latin,Revival,Celtic,Bluegrass,Avantgarde,Gothic Rock,' +
  'Progressive Rock,Psychedelic Rock,Symphonic Rock,Slow Rock,Big Band,Chorus,Easy Listening,Acoustic,Humour,Speech,' +
  'Chanson,Opera,Chamber Music,Sonata,Symphony,Booty Bass,Primus,Porn Groove,Satire,Slow Jam,Club,Tango,Samba,Folklore,' +
  'Ballad,Power Ballad,Rhythmic Soul,Freestyle,Duet,Punk Rock,Drum Solo,A capella,Euro-House,Dance Hall').split(',');
const genreName = g => {
  const m = /^\((\d+)\)(.*)$/.exec(g) || /^(\d+)$/.exec(g);
  if (!m) return g;
  return (m[2] && m[2].trim()) || GENRES[+m[1]] || g;
};

const empty = () => ({ title: '', artist: '', album: '', genre: '', year: '', comment: '', label: '', bpm: 0, key: '', artwork: null });

// ---------------------------------------------------------------- ID3v2

function id3Text(b, enc) {
  if (!b.length) return '';
  if (enc === 0) return latin1.decode(b);
  if (enc === 3) return utf8.decode(b);
  if (enc === 2) return utf16be.decode(b);
  // enc 1: UTF-16 with BOM (each string may carry its own)
  if (b[0] === 0xfe && b[1] === 0xff) return utf16be.decode(b.subarray(2));
  if (b[0] === 0xff && b[1] === 0xfe) return utf16le.decode(b.subarray(2));
  return utf16le.decode(b);
}
/** Index just past the terminator of a string starting at o, for the given text encoding. */
function termEnd(b, o, enc) {
  if (enc === 1 || enc === 2) {
    for (let i = o; i + 1 < b.length; i += 2) if (b[i] === 0 && b[i + 1] === 0) return [i, i + 2];
  } else {
    for (let i = o; i < b.length; i++) if (b[i] === 0) return [i, i + 1];
  }
  return [b.length, b.length];
}
const unsync = b => {
  const out = new Uint8Array(b.length);
  let j = 0;
  for (let i = 0; i < b.length; i++) { out[j++] = b[i]; if (b[i] === 0xff && b[i + 1] === 0) i++; }
  return out.subarray(0, j);
};

const ID3_MAP = {
  TIT2: 'title', TT2: 'title', TPE1: 'artist', TP1: 'artist', TALB: 'album', TAL: 'album', TCON: 'genre', TCO: 'genre',
  TYER: 'year', TYE: 'year', TDRC: 'year', TBPM: 'bpm', TBP: 'bpm', TKEY: 'key', TKE: 'key', TPUB: 'label', TPB: 'label',
};

const TXXX_MAP = { comment: 'comment', description: 'comment', bpm: 'bpm', initialkey: 'key', key: 'key', label: 'label', publisher: 'label' };

function parseId3v2(tag, out) {
  const ver = tag[3], flags = tag[5];
  if (ver < 2 || ver > 4 || tag.length < 10) return;
  let b = tag.subarray(10);
  if (ver < 4 && flags & 0x80) b = unsync(b); // whole-tag unsynchronisation (v2.2/2.3)
  let o = 0;
  if (ver >= 3 && flags & 0x40) o = ver === 4 ? syncsafe(b, 0) : be32(b, 0) + 4; // extended header
  const idLen = ver === 2 ? 3 : 4, hdr = ver === 2 ? 6 : 10;
  while (o + hdr <= b.length) {
    const id = ascii(b, o, idLen);
    if (!/^[A-Z0-9]+$/.test(id)) break; // padding
    const size = ver === 2 ? (b[o + 3] << 16) | (b[o + 4] << 8) | b[o + 5] : ver === 4 ? syncsafe(b, o + 4) : be32(b, o + 4);
    const fflags = ver === 2 ? 0 : (b[o + 8] << 8) | b[o + 9];
    if (size > b.length - o - hdr) break; // truncated or lying frame header
    let d = b.subarray(o + hdr, o + hdr + size);
    o += hdr + size;
    if (!size) continue;
    if (ver === 4) {
      if (fflags & 0x0001) d = d.subarray(4);           // data length indicator
      if (fflags & 0x0002) d = unsync(d);                // per-frame unsynchronisation
      if (fflags & 0x000c) continue;                     // compressed / encrypted: skip
    } else if (ver === 3 && fflags & 0x00c0) continue;
    const field = ID3_MAP[id];
    if (field) {
      const v = clean(id3Text(d.subarray(1), d[0]));
      if (v && !out[field]) out[field] = field === 'genre' ? genreName(v) : v;
    } else if (id === 'TXXX' || id === 'TXX') {
      // user-defined text: some taggers (and ffmpeg) store comment / key / label here
      const enc = d[0], [e, s] = termEnd(d, 1, enc);
      const f = TXXX_MAP[clean(id3Text(d.subarray(1, e), enc)).toLowerCase()];
      const v = clean(id3Text(d.subarray(s), enc));
      if (f && v && !out[f]) out[f] = v;
    } else if ((id === 'COMM' || id === 'COM') && !out.comment) {
      const enc = d[0], [, s] = termEnd(d, 4, enc);
      const v = clean(id3Text(d.subarray(s), enc));
      if (v) out.comment = v;
    } else if ((id === 'APIC' || id === 'PIC') && !out.artwork) {
      const enc = d[0];
      let mime, p;
      if (id === 'PIC') { const fmt = ascii(d, 1, 3).toLowerCase(); mime = fmt === 'png' ? 'image/png' : 'image/jpeg'; p = 4; }
      else { const [e, s] = termEnd(d, 1, 0); mime = latin1.decode(d.subarray(1, e)) || 'image/jpeg'; p = s; }
      const [, s] = termEnd(d, p + 1, enc); // skip picture type + description
      if (!mime.includes('/')) mime = 'image/' + mime.toLowerCase();
      if (s < d.length) out.artwork = picture(d.subarray(s), mime.toLowerCase());
    }
  }
}

function parseId3v1(b, out) {
  const s = (o, n) => clean(latin1.decode(b.subarray(o, o + n)).replace(/\0.*$/s, ''));
  out.title ||= s(3, 30); out.artist ||= s(33, 30); out.album ||= s(63, 30); out.year ||= s(93, 4);
  out.comment ||= s(97, b[125] === 0 && b[126] ? 28 : 30);
  if (!out.genre && b[127] < GENRES.length) out.genre = GENRES[b[127]];
}

// ---------------------------------------------------------------- MP4 / M4A

async function parseMp4(blob, out) {
  // Find moov among the top-level boxes (it can sit after mdat), then walk moov/udta/meta/ilst.
  let off = 0, moov = null;
  while (off + 8 <= blob.size) {
    const h = await bytes(blob, off, 16);
    let size = be32(h, 0);
    const type = ascii(h, 4, 4);
    if (size === 1) size = be32(h, 8) * 4294967296 + be32(h, 12);
    else if (size === 0) size = blob.size - off;
    if (size < 8) return;
    if (type === 'moov') { if (size > MAX_TAG * 4) return; moov = await bytes(blob, off, size); break; }
    off += size;
  }
  if (!moov) return;
  const find = (b, start, end, path) => {
    let o = start;
    while (o + 8 <= end) {
      const size = be32(b, o), type = ascii(b, o + 4, 4);
      if (size < 8 || o + size > end) return null;
      if (type === path[0]) {
        const inner = o + 8 + (type === 'meta' ? 4 : 0);
        return path.length === 1 ? [inner, o + size] : find(b, inner, o + size, path.slice(1));
      }
      o += size;
    }
    return null;
  };
  const ilst = find(moov, 8, moov.length, ['udta', 'meta', 'ilst']) || find(moov, 8, moov.length, ['meta', 'ilst']);
  if (!ilst) return;
  const MAP = { '\xa9nam': 'title', '\xa9ART': 'artist', '\xa9alb': 'album', '\xa9gen': 'genre', '\xa9day': 'year', '\xa9cmt': 'comment' };
  for (let o = ilst[0]; o + 8 <= ilst[1];) {
    const size = be32(moov, o), type = latin1.decode(moov.subarray(o + 4, o + 8));
    if (size < 8 || o + size > ilst[1]) break;
    // first 'data' child: [size][data][type 4][locale 4][payload]
    const d = o + 8;
    if (d + 16 <= o + size && ascii(moov, d + 4, 4) === 'data') {
      const dt = be32(moov, d + 8) & 0xffffff, payload = moov.subarray(d + 16, Math.min(o + size, d + be32(moov, d)));
      if (MAP[type]) out[MAP[type]] ||= clean(utf8.decode(payload));
      else if (type === 'tmpo' && payload.length >= 2) out.bpm ||= (payload[0] << 8) | payload[1];
      else if (type === 'gnre' && payload.length >= 2) out.genre ||= GENRES[((payload[0] << 8) | payload[1]) - 1] || '';
      else if (type === 'covr' && !out.artwork) out.artwork = picture(payload, dt === 14 ? 'image/png' : 'image/jpeg');
    }
    o += size;
  }
}

// ---------------------------------------------------------------- FLAC

function vorbisComments(b, out) {
  let o = 4 + le32(b, 0);
  if (o + 4 > b.length) return;
  const count = Math.min(le32(b, o), 4096); o += 4;
  const MAP = { TITLE: 'title', ARTIST: 'artist', ALBUM: 'album', GENRE: 'genre', DATE: 'year', YEAR: 'year', COMMENT: 'comment',
    DESCRIPTION: 'comment', BPM: 'bpm', TEMPO: 'bpm', INITIALKEY: 'key', KEY: 'key', LABEL: 'label', ORGANIZATION: 'label', PUBLISHER: 'label' };
  for (let i = 0; i < count && o + 4 <= b.length; i++) {
    const len = le32(b, o);
    if (len > b.length - o - 4) break;
    const s = utf8.decode(b.subarray(o + 4, o + 4 + len)); o += 4 + len;
    const eq = s.indexOf('=');
    const field = MAP[s.slice(0, eq).toUpperCase()];
    if (field && !out[field]) out[field] = clean(s.slice(eq + 1));
  }
}
function flacPicture(b, out) {
  let o = 4;
  const ml = Math.min(be32(b, o), 256), mime = latin1.decode(b.subarray(o + 4, o + 4 + ml)); o += 4 + ml;
  if (o + 4 > b.length) return;
  o += 4 + be32(b, o) + 16; // description + width/height/depth/colours
  if (o + 4 > b.length) return;
  const len = be32(b, o);
  if (len <= b.length - o - 4) out.artwork = picture(b.subarray(o + 4, o + 4 + len), (mime || 'image/jpeg').toLowerCase());
}
async function parseFlac(blob, out, start) {
  let off = start + 4;
  for (let guard = 0; guard < 64 && off + 4 <= blob.size; guard++) {
    const h = await bytes(blob, off, 4);
    if (h.length < 4) break;
    const last = h[0] & 0x80, type = h[0] & 0x7f, len = (h[1] << 16) | (h[2] << 8) | h[3];
    if (type === 127 || off + 4 + len > blob.size) break; // invalid block type / truncated file
    if (type === 4) vorbisComments(await bytes(blob, off + 4, len), out);
    else if (type === 6 && !out.artwork && len <= MAX_PICTURE + 4096) flacPicture(await bytes(blob, off + 4, len), out);
    off += 4 + len;
    if (last) break;
  }
}

// ---------------------------------------------------------------- WAV

async function parseWav(blob, out) {
  const MAP = { INAM: 'title', IART: 'artist', IPRD: 'album', IGNR: 'genre', ICRD: 'year', ICMT: 'comment', IPUB: 'label' };
  let off = 12;
  for (let guard = 0; guard < 256 && off + 8 <= blob.size; guard++) {
    const h = await bytes(blob, off, 12);
    if (h.length < 8) break;
    const id = ascii(h, 0, 4), size = le32(h, 4);
    if (id === 'LIST' && ascii(h, 8, 4) === 'INFO' && size < 1 << 20) {
      const b = await bytes(blob, off + 12, size - 4);
      for (let o = 0; o + 8 <= b.length;) {
        const sid = ascii(b, o, 4), sl = le32(b, o + 4);
        if (sl > b.length - o - 8) break;
        if (MAP[sid]) out[MAP[sid]] ||= clean(latin1.decode(b.subarray(o + 8, o + 8 + sl)));
        o += 8 + sl + (sl & 1);
      }
    } else if ((id === 'id3 ' || id === 'ID3 ') && size < MAX_TAG) {
      const b = await bytes(blob, off + 8, size);
      if (ascii(b, 0, 3) === 'ID3') parseId3v2(b, out);
    }
    off += 8 + size + (size & 1);
  }
}

// ---------------------------------------------------------------- entry

/**
 * Identify an audio container from its first bytes (never trust the extension or MIME type).
 * Returns 'mp3' | 'aac' | 'flac' | 'wav' | 'aiff' | 'mp4' | 'ogg' | 'webm' | 'caf' | null.
 */
export async function sniffAudio(blob) {
  const b = await bytes(blob, 0, 12);
  if (b.length < 4) return null;
  const a4 = ascii(b, 0, 4);
  if (ascii(b, 0, 3) === 'ID3') return 'mp3';           // (ID3 can also front AAC/FLAC; the decoder copes)
  if (a4 === 'fLaC') return 'flac';
  if (a4 === 'RIFF' && ascii(b, 8, 4) === 'WAVE') return 'wav';
  if (a4 === 'FORM' && /^AIF[FC]$/.test(ascii(b, 8, 4))) return 'aiff';
  if (ascii(b, 4, 4) === 'ftyp') return 'mp4';
  if (a4 === 'OggS') return 'ogg';
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'webm';
  if (a4 === 'caff') return 'caf';
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return 'aac';  // ADTS
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) !== 0 && (b[2] & 0xf0) !== 0xf0) return 'mp3'; // MPEG audio frame
  return null;
}

/** "Artist - Title.mp3" -> {artist, title}; otherwise the name without extension becomes the title. */
export function tagsFromFileName(name) {
  const base = String(name || '').replace(/\.[a-z0-9]{1,5}$/i, '').replace(/_/g, ' ').trim();
  const i = base.indexOf(' - ');
  return i > 0 ? { artist: base.slice(0, i).trim(), title: base.slice(i + 3).trim() } : { artist: '', title: base };
}

export async function readTags(blob, fileName = blob.name) {
  const out = empty();
  try {
    const head = await bytes(blob, 0, 12);
    const magic = ascii(head, 0, 4);
    if (ascii(head, 0, 3) === 'ID3') {
      const size = syncsafe(head, 6) + 10 + (head[5] & 0x10 ? 10 : 0);
      if (size <= MAX_TAG) parseId3v2(await bytes(blob, 0, size), out);
      // FLAC files occasionally carry a leading ID3 tag
      const after = await bytes(blob, size, 4);
      if (ascii(after, 0, 4) === 'fLaC') await parseFlac(blob, out, size);
    } else if (magic === 'fLaC') await parseFlac(blob, out, 0);
    else if (magic === 'RIFF' && ascii(head, 8, 4) === 'WAVE') await parseWav(blob, out);
    else if (ascii(head, 4, 4) === 'ftyp') await parseMp4(blob, out);
    if ((!out.title || !out.artist) && blob.size > 128) {
      const tail = await bytes(blob, blob.size - 128, 128);
      if (ascii(tail, 0, 3) === 'TAG') parseId3v1(tail, out);
    }
  } catch (e) {
    console.warn('[metadata] could not read tags of', fileName, e);
  }
  if (!out.title) {
    const f = tagsFromFileName(fileName);
    out.title = f.title || 'Untitled';
    out.artist ||= f.artist;
  }
  const bpm = parseFloat(out.bpm);
  out.bpm = bpm > 0 && bpm < 400 ? Math.round(bpm * 100) / 100 : 0;
  return out;
}

/** Object URL for tag artwork, or null. The caller owns (and should revoke) the URL. */
export const artworkUrl = art => (art && art.size ? URL.createObjectURL(art) : null);
