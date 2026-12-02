// NewsWire engine: runs inside the Chrome extension page. It checks every news source on
// its own schedule, removes duplicates, tags each story and hands new ones to the page.
(function () {
'use strict';
const { FEEDS, universeFeeds, watchlistFeeds } = NW.feeds;
const { parseFeed } = NW.rss;
const { enrich, buildKnownSet } = NW.classify;

const CONFIG = {
  maxAgeHours: 12,        // ignore stories older than this
  maxStories: 5000,
  concurrency: 6,         // requests at once, in total
  maxPerHost: 2,          // requests at once to any one site
  timeoutMs: 15000,
  snapshotSize: 600,
};

const stories = new Map();   // id -> story
const seen = new Map();      // dedupe key -> time
const sources = new Map();   // url -> source state
const listeners = { stories: [], status: [] };
let watchlist = [];
let known = buildKnownSet([]);
let totalIngested = 0;
let started = false;

function emit(event, data) { for (const fn of listeners[event]) { try { fn(data); } catch (e) { console.error(e); } } }

function addSource(feed, delayMs) {
  if (sources.has(feed.url)) return;
  sources.set(feed.url, {
    ...feed, every: (feed.every || 120) * 1000, kind: feed.kind || 'feed',
    nextAt: Date.now() + delayMs, inFlight: false, failures: 0,
    lastOk: 0, lastError: '', lastCount: 0, total: 0,
  });
}

function setWatchlist(list) {
  const clean = [...new Set(list.map((s) => String(s).trim().toUpperCase())
    .filter((s) => /^[A-Z][A-Z0-9.\-]{0,9}$/.test(s)))].slice(0, 60);
  for (const [url, s] of sources) if (s.kind === 'watch' && !clean.includes(s.ticker)) sources.delete(url);
  clean.forEach((t, i) => watchlistFeeds(t).forEach((f) => addSource(f, i * 300)));
  watchlist = clean;
  known = buildKnownSet(watchlist);
  if (started) schedule();
}

// ------------------------------------------------------------ fetching
const queue = [];
const perHost = new Map();
let active = 0;
const hostOf = (u) => { try { return new URL(u).host; } catch { return u; } };

function schedule() {
  const now = Date.now();
  for (const s of sources.values()) {
    if (!s.inFlight && s.nextAt <= now) { s.inFlight = true; queue.push(s); }
  }
  queue.sort((a, b) => (a.kind === 'watch' ? 0 : 1) - (b.kind === 'watch' ? 0 : 1) || a.nextAt - b.nextAt);
  for (let i = 0; i < queue.length && active < CONFIG.concurrency;) {
    if ((perHost.get(hostOf(queue[i].url)) || 0) >= CONFIG.maxPerHost) { i++; continue; }
    run(queue.splice(i, 1)[0]);
  }
}

async function run(src) {
  active++;
  const host = hostOf(src.url);
  perHost.set(host, (perHost.get(host) || 0) + 1);
  try {
    const res = await fetch(src.url, {
      credentials: 'omit',     // never send your cookies to news sites
      cache: 'no-store',
      signal: AbortSignal.timeout(CONFIG.timeoutMs),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const xml = await res.text();
    const items = parseFeed(xml);
    if (!items.length && !/<(rss|feed|rdf)/i.test(xml)) throw new Error('not a feed');
    if (sources.get(src.url) !== src) return;   // removed from watchlist meanwhile
    const added = ingest(items, src);
    src.failures = 0; src.lastOk = Date.now(); src.lastError = ''; src.lastCount = added; src.total += added;
    src.nextAt = Date.now() + src.every * (0.85 + Math.random() * 0.3);
  } catch (err) {
    src.failures++;
    src.lastError = err.name === 'TimeoutError' ? 'timeout' : err.name === 'TypeError' ? 'blocked or offline' : String(err.message || err).slice(0, 80);
    src.nextAt = Date.now() + Math.min(src.every * 2 ** src.failures, 20 * 60 * 1000);
  } finally {
    src.inFlight = false;
    active--;
    perHost.set(host, perHost.get(host) - 1);
    schedule();
  }
}

// ------------------------------------------------------------ ingest
const normTitle = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 90);

function hashId(str) {        // FNV-1a, two seeds -> 16 hex chars
  let h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x01000193 + 2) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

function ingest(items, src) {
  const now = Date.now();
  const minTime = now - CONFIG.maxAgeHours * 3600e3;
  const fresh = [];
  for (const it of items) {
    let title = it.title;
    let publisher = it.source;
    // Google News titles end with " - Publisher"
    if (publisher && title.endsWith(` - ${publisher}`)) title = title.slice(0, -(publisher.length + 3)).trim();
    else if (!publisher && /news\.google\.com/.test(src.url)) {
      const m = title.match(/^(.*) - ([^-]{2,60})$/);
      if (m) { title = m[1].trim(); publisher = m[2].trim(); }
    }
    if (!publisher) publisher = src.name.replace(/^★ \S+ · /, '').replace(/^GN: .*/, 'Google News');

    const key = normTitle(title);
    if (!key || seen.has(key) || (it.link && seen.has(it.link))) continue;
    seen.set(key, now);
    if (it.link) seen.set(it.link, now);

    let published = it.published || now;
    if (published > now + 5 * 60e3) published = now;
    if (published < minTime) continue;

    let summary = it.summary || '';
    if (normTitle(summary).startsWith(key.slice(0, 40))) summary = '';  // Google repeats the title
    if (summary.length > 320) summary = summary.slice(0, 317).replace(/\s+\S*$/, '') + '…';

    const tags = enrich({ title, summary }, src, known);
    const story = { id: hashId(key), title, link: it.link, summary, source: publisher, via: src.name, published, discovered: now, ...tags };
    stories.set(story.id, story);
    fresh.push(story);
  }
  if (fresh.length) {
    totalIngested += fresh.length;
    emit('stories', fresh);
    prune();
  }
  return fresh.length;
}

function prune() {
  const minTime = Date.now() - CONFIG.maxAgeHours * 3600e3;
  for (const [id, s] of stories) if (s.published < minTime) stories.delete(id);
  if (stories.size > CONFIG.maxStories) {
    const sorted = [...stories.values()].sort((a, b) => a.published - b.published);
    for (let i = 0; i < sorted.length - CONFIG.maxStories; i++) stories.delete(sorted[i].id);
  }
  if (seen.size > 60000) {
    const cutoff = Date.now() - 2 * CONFIG.maxAgeHours * 3600e3;
    for (const [k, t] of seen) if (t < cutoff) seen.delete(k);
  }
}

function status() {
  const list = [...sources.values()];
  return {
    stories: stories.size,
    ingested: totalIngested,
    sourcesTotal: list.length,
    sourcesOk: list.filter((s) => s.lastOk && !s.failures).length,
    sourcesFailing: list.filter((s) => s.failures).length,
    watchlist,
    sources: list.map((s) => ({
      name: s.name, kind: s.kind, ok: !!s.lastOk && !s.failures, error: s.lastError,
      lastOk: s.lastOk, lastCount: s.lastCount, total: s.total,
    })),
  };
}

function snapshot() {
  return [...stories.values()].sort((a, b) => b.published - a.published).slice(0, CONFIG.snapshotSize);
}

function start(initialWatchlist) {
  if (started) return;
  started = true;
  // Stagger start-up so no single site gets a burst (Google rate-limits bursts).
  let g = 0, o = 0;
  FEEDS.forEach((f) => addSource(f, /news\.google\.com/.test(f.url) ? 1200 * g++ : 200 * o++));
  universeFeeds().forEach((f, i) => addSource(f, 8000 + i * 3000));
  setWatchlist(initialWatchlist || []);
  setInterval(schedule, 1000);
  setInterval(() => emit('status', status()), 5000);
  schedule();
}

self.NewsEngine = {
  start, setWatchlist, snapshot, status,
  config: CONFIG,
  on(event, fn) { listeners[event].push(fn); },
};
})();
