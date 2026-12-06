// Bulk import helpers: walk dropped folders (FileSystemEntry trees) or an <input webkitdirectory>
// FileList, sort what is found into audio / playlists / everything else, and fingerprint audio by
// content so the same song under another name (or in another folder) is caught as a duplicate.
//
// Content fingerprint: size + FNV-1a (two independent 32-bit lanes) over the first and last 64 KB.
// Reading 128 KB per file is cheap even for a few thousand files, and two files of identical size
// whose first and last 64 KB match are, for audio files, the same recording.

export const AUDIO_EXT = /\.(mp3|wav|wave|ogg|oga|opus|flac|m4a|mp4|aac|aiff?|aifc|webm|caf)$/i;
export const PLAYLIST_EXT = /\.(m3u8?|pls|xml)$/i;
const HASH_SPAN = 64 * 1024;
const MAX_DEPTH = 24;            // symlink loops in dropped folders can't recurse forever
const MAX_ENTRIES = 50000;       // stop walking absurdly large trees (reported as truncated)

/** Junk the OS leaves in music folders: never reported as "unsupported", just ignored. */
export const isSystemJunk = name => /^\._|^\.ds_store$|^thumbs\.db$|^desktop\.ini$|^\.(?!\.)|^~\$/i.test(name);

export function classify(name) {
  const n = String(name || '');
  if (isSystemJunk(n)) return 'junk';
  if (AUDIO_EXT.test(n)) return 'audio';
  if (PLAYLIST_EXT.test(n)) return 'playlist';
  return 'other';
}

/** FNV-1a over bytes with two seeds; returns 16 hex chars. */
function fnv2(bytes, h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x9e3779b9) {
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    h1 = Math.imul(h1 ^ b, 0x01000193);
    h2 = Math.imul(h2 ^ b, 0x01000193) + (h2 >>> 15) | 0;
  }
  return [h1, h2];
}

/** Content fingerprint of a Blob: "<size base36>-<16 hex>". */
export async function contentHash(blob) {
  const size = blob.size;
  const head = new Uint8Array(await blob.slice(0, Math.min(size, HASH_SPAN)).arrayBuffer());
  let [a, b] = fnv2(head);
  if (size > HASH_SPAN) {
    const tail = new Uint8Array(await blob.slice(Math.max(HASH_SPAN, size - HASH_SPAN), size).arrayBuffer());
    [a, b] = fnv2(tail, a, b);
  }
  const hex = x => (x >>> 0).toString(16).padStart(8, '0');
  return `${size.toString(36)}-${hex(a)}${hex(b)}`;
}

const entryFile = entry => new Promise((res, rej) => entry.file(res, rej));
function readBatch(reader) {
  return new Promise((res, rej) => reader.readEntries(res, rej));
}

/**
 * Walk FileSystemEntry roots (from DataTransferItem.webkitGetAsEntry()). Calls onItem({file, path})
 * for every file in a stable (sorted) order. Directory read errors are collected, not thrown.
 * Resolves {count, errors, truncated}.
 */
export async function walkEntries(roots, onItem, signal) {
  let count = 0, truncated = false;
  const errors = [];
  const visit = async (entry, depth) => {
    if (signal?.aborted || truncated) return;
    if (entry.isFile) {
      if (++count > MAX_ENTRIES) { truncated = true; return; }
      try { await onItem({ file: await entryFile(entry), path: entry.fullPath.replace(/^\//, '') }); }
      catch (e) { errors.push(`${entry.fullPath}: ${e?.message || 'could not be read'}`); }
      return;
    }
    if (!entry.isDirectory || depth > MAX_DEPTH) return;
    const reader = entry.createReader(), kids = [];
    try {
      // readEntries returns at most ~100 entries per call: keep reading until it returns none.
      for (;;) {
        const batch = await readBatch(reader);
        if (!batch.length) break;
        kids.push(...batch);
        if (kids.length > MAX_ENTRIES) break;
      }
    } catch (e) { errors.push(`${entry.fullPath}: ${e?.message || 'folder could not be read'}`); }
    kids.sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true }));
    for (const k of kids) {
      if (signal?.aborted || truncated) return;
      if (k.isDirectory && isSystemJunk(k.name)) continue;
      await visit(k, depth + 1);
    }
  };
  for (const r of roots) if (r) await visit(r, 0);
  return { count: Math.min(count, MAX_ENTRIES), errors, truncated };
}

/** Entries from a drop: null when the browser doesn't expose them (then use dataTransfer.files). */
export function entriesFromDataTransfer(dt) {
  const items = [...(dt?.items || [])].filter(it => it.kind === 'file');
  if (!items.length || typeof items[0].webkitGetAsEntry !== 'function') return null;
  const entries = items.map(it => { try { return it.webkitGetAsEntry(); } catch (e) { return null; } }).filter(Boolean);
  return entries.length ? entries : null;
}

/** {file, path} for a FileList / File[] (webkitRelativePath from <input webkitdirectory>, else the name). */
export function itemsFromFiles(list) {
  return Array.from(list || []).filter(f => f instanceof Blob)
    .map(f => ({ file: f, path: f.webkitRelativePath || f.name || '' }))
    .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
}

/** Last path segment of a local path, file:// URL or Windows path, decoded. */
export function baseName(p) {
  let s = String(p || '').trim();
  if (/^file:/i.test(s)) { try { s = decodeURI(new URL(s).pathname); } catch (e) { /* keep raw */ } }
  else if (/%[0-9a-f]{2}/i.test(s)) { try { s = decodeURIComponent(s); } catch (e) { /* keep raw */ } }
  const parts = s.split(/[\\/]/);
  return parts[parts.length - 1] || '';
}
