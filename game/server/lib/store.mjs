// JSON-file collection store: one file per collection, in-memory cache,
// debounced atomic writes (write temp file + rename), explicit flush on shutdown.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const NAME_RE = /^[a-z][a-z0-9_-]{0,63}$/;

export class JsonStore {
  /**
   * @param {string} dir data directory (created if missing)
   * @param {{debounceMs?: number, warn?: (msg: string) => void}} [opts]
   */
  constructor(dir, { debounceMs = 250, warn = (m) => console.warn(m) } = {}) {
    this.dir = path.resolve(dir);
    this.debounceMs = debounceMs;
    this.warn = warn;
    this.cache = new Map();   // name -> data object
    this.dirty = new Set();
    this.timer = null;
    this.writing = null;      // Promise of the in-flight flush
    this.closed = false;
    this.appending = Promise.resolve();
    fs.mkdirSync(this.dir, { recursive: true });
    for (const f of fs.readdirSync(this.dir)) {
      if (f.endsWith('.tmp')) fs.rmSync(path.join(this.dir, f), { force: true }); // crashed mid-write
    }
  }

  file(name) { return path.join(this.dir, `${name}.json`); }

  /** Returns the cached collection, loading it from disk (or `init()`) on first use. */
  collection(name, init = () => ({})) {
    if (!NAME_RE.test(name)) throw new Error(`bad collection name: ${name}`);
    let data = this.cache.get(name);
    if (data) return data;
    const file = this.file(name);
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!data || typeof data !== 'object') throw new Error('not an object');
    } catch (err) {
      if (err.code !== 'ENOENT') {
        const aside = `${file}.corrupt-${Date.now()}`;
        try { fs.renameSync(file, aside); } catch { /* ignore */ }
        this.warn(`[store] ${name}.json unreadable (${err.message}); moved to ${path.basename(aside)}`);
      }
      data = init();
    }
    this.cache.set(name, data);
    return data;
  }

  /** Marks a collection changed; it is written after `debounceMs` of quiet. */
  touch(name) {
    this.dirty.add(name);
    if (this.closed) return; // close() flushes whatever is dirty
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; this.flush().catch((e) => this.warn(`[store] flush failed: ${e.message}`)); }, this.debounceMs);
    this.timer.unref?.();
  }

  /** Writes every dirty collection now. Concurrent calls are serialised. */
  async flush() {
    clearTimeout(this.timer); this.timer = null;
    while (this.writing) await this.writing.catch(() => {});
    if (!this.dirty.size) return;
    const names = [...this.dirty];
    this.dirty.clear();
    this.writing = (async () => {
      for (const name of names) {
        try { await this.#writeAtomic(name); } catch (err) { this.dirty.add(name); throw err; }
      }
    })();
    try { await this.writing; } finally { this.writing = null; }
  }

  async #writeAtomic(name) {
    const file = this.file(name);
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    const json = JSON.stringify(this.cache.get(name));
    const fh = await fsp.open(tmp, 'w');
    try { await fh.writeFile(json, 'utf8'); await fh.sync(); } finally { await fh.close(); }
    try { await fsp.rename(tmp, file); } catch (err) { await fsp.rm(tmp, { force: true }); throw err; }
  }

  /** Appends text to a log file under the data dir (e.g. raw NDJSON telemetry). Serialised. */
  append(relPath, text) {
    const file = path.join(this.dir, relPath);
    const job = this.appending.then(async () => {
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.appendFile(file, text, 'utf8');
    });
    this.appending = job.catch((e) => this.warn(`[store] append ${relPath} failed: ${e.message}`));
    return this.appending; // never rejects
  }

  async close() {
    this.closed = true;
    await this.flush();
    await this.appending;
  }
}
