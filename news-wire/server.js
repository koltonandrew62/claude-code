#!/usr/bin/env node
'use strict';
// NewsWire — live market & political news aggregator. Zero dependencies, Node 18+.
// Run:  node server.js   then open http://localhost:3000

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { FEEDS, universeFeeds, watchlistFeeds } = require('./lib/feeds');
const { parseFeed } = require('./lib/rss');
const { enrich, buildKnownSet } = require('./lib/classify');

const CONFIG = {
  port: Number(process.env.PORT) || 3000,
  host: process.env.HOST || '127.0.0.1',
  maxAgeHours: Number(process.env.MAX_AGE_HOURS) || 12,   // ignore stories older than this
  maxStories: 5000,
  concurrency: Number(process.env.CONCURRENCY) || 6,
  timeoutMs: 15000,
  snapshotSize: 600,
};
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36 NewsWire/1.0';
const PUBLIC = path.join(__dirname, 'public');

// ---------------------------------------------------------------- state
const stories = new Map();      // id -> story
const seen = new Map();         // dedupe key -> timestamp
const sources = new Map();      // url -> source state
const clients = new Set();
let watchlist = (process.env.WATCHLIST || 'QQQ').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
let known = buildKnownSet(watchlist);
const startedAt = Date.now();
let totalIngested = 0;

function addSource(feed, delayMs) {
  if (sources.has(feed.url)) return;
  sources.set(feed.url, {
    ...feed, every: (feed.every || 120) * 1000, kind: feed.kind || 'feed',
    nextAt: Date.now() + delayMs, inFlight: false, failures: 0,
    lastOk: 0, lastError: '', lastCount: 0, total: 0,
  });
}

// Stagger start-up so no single site gets a burst of requests (Google rate-limits bursts).
let g = 0, o = 0;
FEEDS.forEach((f) => addSource(f, /news\.google\.com/.test(f.url) ? 1200 * g++ : 200 * o++));
universeFeeds().forEach((f, i) => addSource(f, 8000 + i * 3000));
watchlist.forEach((t, i) => watchlistFeeds(t).forEach((f) => addSource(f, 1000 + i * 400)));

function setWatchlist(list) {
  const clean = [...new Set(list.map((s) => String(s).trim().toUpperCase()).filter((s) => /^[A-Z][A-Z0-9.\-]{0,9}$/.test(s)))].slice(0, 60);
  for (const [url, s] of sources) if (s.kind === 'watch' && !clean.includes(s.ticker)) sources.delete(url);
  clean.forEach((t, i) => watchlistFeeds(t).forEach((f) => addSource(f, i * 300)));
  watchlist = clean;
  known = buildKnownSet(watchlist);
}

// ---------------------------------------------------------------- fetching
const queue = [];
let active = 0;

function schedule() {
  const now = Date.now();
  for (const s of sources.values()) {
    if (!s.inFlight && s.nextAt <= now) { s.inFlight = true; queue.push(s); }
  }
  // Watchlist feeds first, then whichever has waited longest.
  queue.sort((a, b) => (a.kind === 'watch' ? 0 : 1) - (b.kind === 'watch' ? 0 : 1) || a.nextAt - b.nextAt);
  for (let i = 0; i < queue.length && active < CONFIG.concurrency; ) {
    const host = hostOf(queue[i].url);
    if ((perHost.get(host) || 0) >= MAX_PER_HOST) { i++; continue; }   // be polite: max 2 at once per site
    run(queue.splice(i, 1)[0]);
  }
}

const perHost = new Map();
const MAX_PER_HOST = 2;
function hostOf(u) { try { return new URL(u).host; } catch { return u; } }

async function run(src) {
  active++;
  const host = hostOf(src.url);
  perHost.set(host, (perHost.get(host) || 0) + 1);
  try {
    const res = await fetch(src.url, {
      headers: { 'User-Agent': UA, Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*', ...(src.headers || {}) },
      redirect: 'follow',
      signal: AbortSignal.timeout(CONFIG.timeoutMs),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const xml = await res.text();
    const items = parseFeed(xml);
    if (!items.length && !/<(rss|feed|rdf)/i.test(xml)) throw new Error('not a feed');
    const added = ingest(items, src);
    src.failures = 0; src.lastOk = Date.now(); src.lastError = ''; src.lastCount = added; src.total += added;
    src.nextAt = Date.now() + src.every * (0.85 + Math.random() * 0.3);
  } catch (err) {
    src.failures++;
    src.lastError = err.name === 'TimeoutError' ? 'timeout' : String(err.message || err).slice(0, 80);
    const backoff = Math.min(src.every * 2 ** src.failures, 20 * 60 * 1000);
    src.nextAt = Date.now() + backoff;
  } finally {
    src.inFlight = false;
    active--;
    perHost.set(host, perHost.get(host) - 1);
    schedule();
  }
}

// ---------------------------------------------------------------- ingest
function normTitle(t) {
  return t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 90);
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
    const story = {
      id: crypto.createHash('sha1').update(key).digest('hex').slice(0, 12),
      title, link: it.link, summary, source: publisher, via: src.name,
      published, discovered: now, ...tags,
    };
    stories.set(story.id, story);
    fresh.push(story);
  }
  if (fresh.length) {
    totalIngested += fresh.length;
    broadcast('stories', fresh);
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

// ---------------------------------------------------------------- status & SSE
function status() {
  const list = [...sources.values()];
  return {
    uptime: Date.now() - startedAt,
    stories: stories.size,
    ingested: totalIngested,
    sourcesTotal: list.length,
    sourcesOk: list.filter((s) => s.lastOk && !s.failures).length,
    sourcesFailing: list.filter((s) => s.failures).length,
    watchlist,
    sources: list.map((s) => ({
      name: s.name, kind: s.kind, ok: !!s.lastOk && !s.failures, pending: !s.lastOk && !s.failures,
      error: s.lastError, lastOk: s.lastOk, lastCount: s.lastCount, total: s.total,
    })),
  };
}

function send(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function broadcast(event, data) {
  for (const res of clients) send(res, event, data);
}

function snapshot() {
  return [...stories.values()].sort((a, b) => b.published - a.published).slice(0, CONFIG.snapshotSize);
}

setInterval(schedule, 1000);
setInterval(() => broadcast('status', status()), 5000);
setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 20000);

// ---------------------------------------------------------------- HTTP
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };

function json(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 3000\n\n');
    send(res, 'snapshot', { config: { maxAgeHours: CONFIG.maxAgeHours }, stories: snapshot(), status: status() });
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  if (url.pathname === '/api/stories') return json(res, 200, snapshot());
  if (url.pathname === '/api/status') return json(res, 200, status());
  if (url.pathname === '/api/watchlist' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 10000) req.destroy(); });
    req.on('end', () => {
      try {
        const data = JSON.parse(body || '{}');
        if (!Array.isArray(data.tickers)) throw new Error('tickers must be an array');
        setWatchlist(data.tickers);
        schedule();
        json(res, 200, { watchlist });
      } catch (e) { json(res, 400, { error: e.message }); }
    });
    return;
  }

  // static files
  const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
});

server.listen(CONFIG.port, CONFIG.host, () => {
  const shown = CONFIG.host === '0.0.0.0' ? 'localhost' : CONFIG.host;
  console.log(`\n  NewsWire is live →  http://${shown}:${CONFIG.port}\n`);
  console.log(`  Polling ${sources.size} news sources (watchlist: ${watchlist.join(', ')}). Ctrl+C to stop.\n`);
  schedule();
});
