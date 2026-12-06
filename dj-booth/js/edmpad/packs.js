// EDM pad packs: read audio/edm/index.json (schema in CONTRACT2.md), validate every value
// (it comes from a file: names are text, colours must be hex, paths must stay inside the pack
// folder) and decode a pack's samples into AudioBuffers a few at a time.

export const COLS = 8, ROWS = 6;
const FALLBACK_COLORS = ['#ff4d6d', '#ff9f2e', '#e8d33a', '#3ddc84', '#29c5d6', '#3b8cff', '#9b6bff', '#ff4fa3'];
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const CAMELOT = /^(1[0-2]|[1-9])([AB])$/;

const str = (v, max = 48) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : '');
const num = (v, lo, hi, d) => { const x = Number(v); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };
/** Relative file inside the pack folder only: no scheme, no absolute path, no "..". */
const safePath = p => (typeof p === 'string' && p.length < 200 && !/^[a-z][a-z0-9+.-]*:|^[/\\]|\.\.|[\u0000-\u001f]/i.test(p) ? p : null);

/** Validate one pack; returns null when unusable. */
export function validatePack(p, i) {
  if (!p || typeof p !== 'object') return null;
  const bpm = num(p.bpm, 60, 200, 0);
  if (!bpm) return null;
  const key = CAMELOT.test(String(p.key || '').toUpperCase()) ? String(p.key).toUpperCase() : '';
  const cols = [];
  for (let c = 0; c < COLS; c++) {
    const src = Array.isArray(p.cols) ? p.cols[c] : null;
    cols.push({
      name: str(src?.name, 16) || `Col ${c + 1}`,
      color: HEX.test(src?.color || '') ? src.color : FALLBACK_COLORS[c],
      choke: src?.choke !== false,
    });
  }
  const cells = new Array(COLS * ROWS).fill(null);
  for (const e of Array.isArray(p.cells) ? p.cells : []) {
    if (!e || typeof e !== 'object') continue;
    const col = Number(e.col), row = Number(e.row);
    if (!Number.isInteger(col) || !Number.isInteger(row) || col < 0 || col >= COLS || row < 0 || row >= ROWS) continue;
    const file = safePath(e.file);
    if (!file) continue;
    const type = e.type === 'oneshot' ? 'oneshot' : 'loop';
    cells[row * COLS + col] = {
      index: row * COLS + col, col, row, file, type,
      name: str(e.name, 24) || (type === 'loop' ? 'Loop' : 'Shot'),
      bars: type === 'loop' ? num(e.bars, 0, 64, 0) : 0,   // 0 = work it out from the length
      gainDb: num(e.gain, -24, 12, 0),
    };
  }
  if (!cells.some(Boolean)) return null;
  return {
    id: str(p.id, 40) || `pack${i + 1}`, name: str(p.name, 32) || `Pack ${i + 1}`, genre: str(p.genre, 24),
    bpm, key, cols, cells,
  };
}

/** Fetch and validate the pack list. Resolves to {packs, base} ([] when missing or broken). */
export async function loadIndex(indexUrl) {
  try {
    const r = await fetch(indexUrl);
    if (!r.ok) return { packs: [], base: indexUrl, error: `HTTP ${r.status}` };
    const j = await r.json();
    const packs = (Array.isArray(j?.packs) ? j.packs : []).slice(0, 32).map(validatePack).filter(Boolean);
    const seen = new Set();
    for (const p of packs) { while (seen.has(p.id)) p.id += '_'; seen.add(p.id); }
    return { packs, base: indexUrl };
  } catch (e) {
    return { packs: [], base: indexUrl, error: String(e?.message || e) };
  }
}

/**
 * Decode every cell of `pack` into `ctx` (4 at a time). onCell(cell, buffer|null) as each one lands.
 * `isCurrent()` lets a pack switch abandon the rest. Resolves to the number of cells that failed.
 */
export async function decodePack(pack, base, ctx, onCell, isCurrent = () => true) {
  const queue = pack.cells.filter(Boolean);
  let failed = 0;
  const worker = async () => {
    for (;;) {
      const cell = queue.shift();
      if (!cell || !isCurrent()) return;
      let buf = null;
      try {
        const r = await fetch(new URL(cell.file, base));
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const data = await r.arrayBuffer();
        if (!isCurrent()) return;
        buf = await ctx.decodeAudioData(data);
      } catch (e) {
        failed++;
        console.warn(`[edmpad] could not load ${cell.file}:`, e?.message || e);
      }
      if (isCurrent()) onCell(cell, buf);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return failed;
}

// ------------------------------------------------------------------ keys

const MINOR = ['Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'Db'];
const MAJOR = ['B', 'F#', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E'];

/** '8A' shifted by `semis` semitones (each semitone is 7 steps round the Camelot wheel). */
export function shiftCamelot(cam, semis) {
  const m = CAMELOT.exec(cam || '');
  if (!m) return '';
  const n = ((Number(m[1]) - 1 + 7 * semis) % 12 + 12) % 12 + 1;
  return `${n}${m[2]}`;
}
export function keyName(cam) {
  const m = CAMELOT.exec(cam || '');
  if (!m) return '';
  const i = Number(m[1]) - 1;
  return m[2] === 'A' ? `${MINOR[i]} min` : `${MAJOR[i]} maj`;
}
/** Semitones (-6..+5) that move pack key `from` onto the same Camelot number as `to` (compatible key). */
export function semisToMatch(from, to) {
  const a = CAMELOT.exec(from || ''), b = CAMELOT.exec(to || '');
  if (!a || !b) return null;
  let s = ((Number(b[1]) - Number(a[1])) * 7 % 12 + 12) % 12;   // 7 is its own inverse mod 12
  if (s > 6) s -= 12;
  if (s === 6) s = -6;
  return s;
}
