'use strict';
// NewsWire client: receives every story the server collects, then releases ONE story
// onto the screen every N seconds (default 3s) — newest/breaking first.

const CATS = [
  ['all', 'All news', '#94a3b8'], ['markets', 'Stocks & Markets', 'var(--markets)'], ['politics', 'Politics', 'var(--politics)'],
  ['economy', 'Economy & Fed', 'var(--economy)'], ['world', 'World', 'var(--world)'], ['tech', 'Tech', 'var(--tech)'],
  ['crypto', 'Crypto', 'var(--crypto)'], ['energy', 'Energy & Commodities', 'var(--energy)'],
];
const CAT_LABEL = { markets: 'Markets', politics: 'Politics', economy: 'Economy', world: 'World', tech: 'Tech', crypto: 'Crypto', energy: 'Energy' };
const CAT_ORDER = ['markets', 'economy', 'politics', 'crypto', 'energy', 'tech', 'world'];
const MAX_CARDS = 400;
const INITIAL_CARDS = 12;

const $ = (id) => document.getElementById(id);
const load = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

const S = {
  all: new Map(),          // id -> story (everything received)
  pending: new Set(),      // ids waiting to be released
  shown: [],               // released stories, newest release first
  cat: load('nw.cat', 'all'),
  q: '',
  watchOnly: load('nw.watchOnly', false),
  watch: load('nw.watchlist', ['QQQ', 'NVDA', 'AAPL', 'MSFT', 'AMZN', 'META', 'GOOGL']),
  interval: load('nw.interval', 3000),
  sound: load('nw.sound', false),
  notify: load('nw.notify', false),
  paused: false,
  nextAt: Date.now() + 1000,
  pausedLeft: 0,
  maxAgeMs: 12 * 3600e3,
  connected: false,
  gotSnapshot: false,
  status: null,
  arrivals: [],            // timestamps of new-story arrivals (rate stat)
};

// ------------------------------------------------------------------ filtering
function matches(s) {
  if (S.cat !== 'all' && !s.categories.includes(S.cat)) return false;
  if (S.watchOnly && !isWatch(s)) return false;
  if (S.q) {
    const q = S.q;
    const sym = q.replace(/^\$/, '').toUpperCase();
    if (/^\$?[A-Za-z][A-Za-z.\-]{0,6}$/.test(q) && s.tickers.includes(sym)) return true;
    if (q.startsWith('$')) return false;
    const hay = `${s.title} ${s.summary} ${s.source} ${s.tickers.join(' ')}`.toLowerCase();
    return q.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
  }
  return true;
}
const isWatch = (s) => s.tickers.some((t) => S.watch.includes(t));

// ------------------------------------------------------------------ release loop
function pickNext() {
  let best = null, bestScore = 0;
  const minTime = Date.now() - S.maxAgeMs;
  for (const id of S.pending) {
    const s = S.all.get(id);
    if (!s || s.published < minTime) { S.pending.delete(id); continue; }
    if (!matches(s)) continue;
    // newest first; watchlist stories get a 15-minute head start so they jump ahead of routine news
    const score = s.published + (isWatch(s) ? 15 * 60e3 : 0);
    if (!best || score > bestScore) { best = s; bestScore = score; }
  }
  return best;
}

function release() {
  const s = pickNext();
  if (!s) return false;
  S.pending.delete(s.id);
  S.shown.unshift(s);
  if (S.shown.length > MAX_CARDS * 3) S.shown.length = MAX_CARDS * 3;
  const feed = $('feed');
  feed.prepend(card(s, true));
  while (feed.children.length > MAX_CARDS) feed.lastChild.remove();
  $('empty').hidden = true;
  if (isWatch(s) && !document.hidden) alertWatch(s);
  updateCounts();
  return true;
}

function tick() {
  const now = Date.now();
  if (S.paused) {
    $('nextText').textContent = 'Paused. Press space or click Resume';
  } else {
    // One story per interval. If the queue is empty we keep checking, so the next
    // story that breaks appears immediately — then the interval starts again.
    if (now >= S.nextAt && release()) S.nextAt = now + S.interval;
    const left = Math.max(0, S.nextAt - now);
    const waiting = countPending() === 0;
    $('nextText').textContent = waiting ? 'All caught up. Waiting for the next story to break' : `Next story in ${(left / 1000).toFixed(1)} sec`;
  }
}

function countPending() {
  let n = 0;
  for (const id of S.pending) { const s = S.all.get(id); if (s && matches(s)) n++; }
  return n;
}

// ------------------------------------------------------------------ rendering
function ago(t) {
  const d = Math.max(0, (Date.now() - t) / 1000);
  if (d < 60) return 'just now';
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ${Math.floor((d % 3600) / 60)}m ago`;
  return `${Math.floor(d / 86400)}d ago`;
}
const clockFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function card(s, fresh) {
  const watch = isWatch(s);
  const c = el('div', `item${fresh ? ' fresh' : ''}${watch ? ' watch' : ''}`);
  c.dataset.id = s.id;
  c.append(el('div', 'when', clockFmt.format(s.published)));

  const body = el('div', 'body');
  if (watch) body.append(el('span', 'flag', 'WATCHLIST'));
  const a = el('a', 'hl', s.title);
  if (/^https?:\/\//i.test(s.link || '')) { a.href = s.link; a.target = '_blank'; a.rel = 'noopener noreferrer'; }
  body.append(a);
  if (s.summary) body.append(el('p', 'sum', s.summary));

  // byline: Source · CATEGORY, CATEGORY · ▲ bullish · $TICKERS · 5m ago
  const by = el('div', 'byline');
  const parts = [];
  parts.push(el('span', 'src', s.source));
  const cats = CAT_ORDER.filter((x) => s.categories.includes(x)).slice(0, 3).map((x) => CAT_LABEL[x]);
  if (cats.length) parts.push(el('span', 'cat', cats.join(', ')));
  if (s.tone > 0) parts.push(el('span', 'up', '▲ bullish'));
  if (s.tone < 0) parts.push(el('span', 'down', '▼ bearish'));
  if (s.tickers.length) {
    const tk = el('span', 'tks');
    s.tickers.forEach((t, i) => {
      if (i) tk.append(' ');
      const l = el('a', `tk${S.watch.includes(t) ? ' w' : ''}`, `$${t}`);
      l.title = `Show only ${t} news`;
      l.onclick = () => setQuery(`$${t}`);
      tk.append(l);
    });
    parts.push(tk);
  }
  const agoEl = el('span', 'ago', ago(s.published));
  agoEl.dataset.t = s.published;
  parts.push(agoEl);
  parts.forEach((part, i) => { if (i) by.append(' · '); by.append(part); });
  body.append(by);
  c.append(body);
  return c;
}

function rerender() {
  const feed = $('feed');
  feed.textContent = '';
  let list = S.shown.filter(matches).slice(0, MAX_CARDS);
  // Switching to a quiet filter? Fill the screen right away with its latest few stories.
  if (S.gotSnapshot && list.length < INITIAL_CARDS) {
    for (let i = list.length; i < INITIAL_CARDS; i++) {
      const s = pickNext();
      if (!s) break;
      S.pending.delete(s.id);
      S.shown.push(s);
    }
    S.shown.sort((a, b) => b.published - a.published);
    list = S.shown.filter(matches).slice(0, MAX_CARDS);
  }
  for (const s of list) feed.append(card(s, false));
  if (list.length) $('empty').hidden = true;
  else if (S.gotSnapshot) {
    $('empty').hidden = false;
    $('empty').textContent = countPending() ? 'Next matching story is on its way…' : 'No stories match this filter yet — new ones will appear here as they break.';
  }
  updateCounts();
}

function renderTabs() {
  const tabs = $('tabs');
  tabs.textContent = '';
  CATS.forEach(([key, label], i) => {
    if (i) tabs.append(el('span', 'sep', '|'));
    const a = el('a', S.cat === key ? 'active' : '', label);
    a.href = '#';
    a.dataset.cat = key;
    a.append(' ', el('span', 'n', ''));
    a.onclick = (e) => { e.preventDefault(); S.cat = key; save('nw.cat', key); renderTabs(); rerender(); S.nextAt = Math.min(S.nextAt, Date.now() + 400); };
    tabs.append(a);
  });
  updateCounts();
}

function updateCounts() {
  const counts = Object.fromEntries(CATS.map(([k]) => [k, 0]));
  const hour = Date.now() - 3600e3;
  for (const s of S.all.values()) {
    if (s.published < hour) continue;
    counts.all++;
    for (const c of s.categories) if (c in counts) counts[c]++;
  }
  for (const a of $('tabs').querySelectorAll('a')) {
    const n = counts[a.dataset.cat];
    a.querySelector('.n').textContent = n ? `(${n})` : '';
  }
  $('tabs').title = 'Numbers in brackets = stories from the last hour';
  $('queueText').textContent = `${countPending().toLocaleString()} waiting`;
  $('stReleased').textContent = S.shown.length.toLocaleString();
  $('stKnown').textContent = S.all.size.toLocaleString();
  const tenMin = Date.now() - 600e3;
  let recent = 0;
  for (const st of S.all.values()) if (st.published > tenMin) recent++;
  $('stRate').textContent = recent.toLocaleString();
}

function renderWatch() {
  const chips = $('chips');
  chips.textContent = '';
  const since = Date.now() - 3600e3 * 2;
  if (!S.watch.length) chips.append(el('i', '', 'Nothing yet. Add a ticker below.'));
  for (const t of S.watch) {
    let n = 0;
    for (const s of S.all.values()) if (s.published > since && s.tickers.includes(t)) n++;
    const chip = el('span', 'chip');
    const a = el('a', '', `$${t}`);
    a.title = `${n} stories in the last 2 hours. Click to see them.`;
    a.onclick = () => setQuery(`$${t}`);
    const x = el('a', 'x', '[x]');
    x.title = `Remove ${t}`;
    x.onclick = () => { S.watch = S.watch.filter((w) => w !== t); saveWatch(); };
    chip.append(a, el('span', 'c', ` (${n})`), x);
    chips.append(chip);
  }
}

function renderTrending() {
  const since = Date.now() - 2 * 3600e3;
  const counts = new Map();
  for (const s of S.all.values()) {
    if (s.published < since) continue;
    for (const t of s.tickers) counts.set(t, (counts.get(t) || 0) + 1);
  }
  const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 15);
  const box = $('trending');
  box.textContent = '';
  if (!top.length) { box.append(el('li', '', 'collecting…')); return; }
  for (const [t, n] of top) {
    const li = el('li');
    const a = el('a', '', `$${t}`);
    a.title = `Show only ${t} news`;
    a.onclick = () => setQuery(`$${t}`);
    li.append(a, el('span', 'cnt', ` ${n} ${n === 1 ? 'story' : 'stories'}`));
    box.append(li);
  }
}

function renderStatus() {
  const st = S.status;
  if (!st) return;
  $('stSources').textContent = `${st.sourcesOk}/${st.sourcesTotal}`;
  $('srcSummary').textContent = `(${st.sourcesOk} working, ${st.sourcesFailing} not)`;
  const box = $('sources');
  if (!box.closest('details').open) return;
  box.textContent = '';
  const list = [...st.sources].sort((a, b) => (b.ok - a.ok) || b.total - a.total);
  for (const s of list) {
    const row = el('div', `srow ${s.ok ? 'ok' : s.error ? 'err' : ''}`);
    row.title = s.error ? `Error: ${s.error}` : s.ok ? `Last checked ${ago(s.lastOk)}` : 'Not checked yet';
    const name = el('span');
    name.append(el('b', '', s.ok ? '✓ ' : s.error ? '✗ ' : '· '), s.name);
    row.append(name, el('em', '', s.error ? s.error : s.ok ? `${s.total}` : 'waiting'));
    box.append(row);
  }
}

// ------------------------------------------------------------------ alerts
let audioCtx;
function beep() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.frequency.value = 880; o.type = 'sine';
    g.gain.setValueAtTime(0.15, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.25);
    o.connect(g).connect(audioCtx.destination);
    o.start(); o.stop(audioCtx.currentTime + 0.25);
  } catch {}
}
function alertWatch(s) {
  if (S.sound) beep();
  if (S.notify && 'Notification' in window && Notification.permission === 'granted' && document.hidden) {
    const syms = s.tickers.filter((t) => S.watch.includes(t)).map((t) => `$${t}`).join(' ');
    const n = new Notification(`${syms} · ${s.source}`, { body: s.title, tag: s.id });
    n.onclick = () => { window.focus(); if (s.link) window.open(s.link, '_blank', 'noopener'); };
  }
}

// ------------------------------------------------------------------ data in
function addStories(list, initial) {
  let added = 0, alerted = 0;
  for (const s of list) {
    if (S.all.has(s.id)) continue;
    S.all.set(s.id, s);
    S.pending.add(s.id);
    if (!initial) {
      S.arrivals.push(Date.now());
      // Tab in the background: alert as soon as a watchlist story arrives (max 3 at once).
      if (document.hidden && isWatch(s) && performance.now() > 60e3 && s.published > Date.now() - 30 * 60e3 && alerted++ < 3) alertWatch(s);
    }
    added++;
  }
  if (S.pending.size > 4000) {
    const ids = [...S.pending].sort((a, b) => S.all.get(a).published - S.all.get(b).published);
    for (const id of ids.slice(0, S.pending.size - 4000)) S.pending.delete(id);
  }
  return added;
}

function connect() {
  const E = self.NewsEngine;
  S.maxAgeMs = E.config.maxAgeHours * 3600e3;
  E.on('stories', (list) => {
    addStories(list, !S.gotSnapshot);
    if (!S.gotSnapshot || !S.shown.length) {
      // First stories in: fill the screen right away, then start the 1-every-N-seconds release.
      S.gotSnapshot = true;
      rerender();
      S.nextAt = Date.now() + S.interval;
      renderWatch(); renderTrending();
    }
    updateCounts();
  });
  E.on('status', (st) => { S.status = st; renderStatus(); renderTrending(); renderWatch(); });
  E.start(S.watch);
  S.connected = navigator.onLine;
  addEventListener('online', () => { S.connected = true; setLive(); });
  addEventListener('offline', () => { S.connected = false; setLive(); });
  setLive();
}

function setLive() {
  const live = $('liveText');
  live.className = !S.connected ? 'off' : S.paused ? 'paused' : 'on';
  live.textContent = !S.connected ? 'offline, waiting for internet…' : S.paused ? 'paused' : 'on the air';
}

// ------------------------------------------------------------------ controls
function setQuery(q) { $('q').value = q; S.q = q.trim(); rerender(); S.nextAt = Math.min(S.nextAt, Date.now() + 400); window.scrollTo({ top: 0, behavior: 'smooth' }); }

function saveWatch() { save('nw.watchlist', S.watch); renderWatch(); rerender(); syncWatch(); }
function syncWatch() { self.NewsEngine.setWatchlist(S.watch); }

function togglePause() {
  S.paused = !S.paused;
  if (S.paused) S.pausedLeft = Math.max(0, S.nextAt - Date.now());
  else S.nextAt = Date.now() + S.pausedLeft;
  const b = $('pauseBtn');
  b.textContent = S.paused ? 'Resume' : 'Pause';
  b.classList.toggle('paused', S.paused);
  setLive();
}

function setToggle(id, on) { const b = $(id); b.classList.toggle('on', on); b.textContent = `${b.dataset.label}: ${on ? 'on' : 'off'}`; }

function marketClock() {
  const now = new Date();
  const et = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' }).formatToParts(now);
  const p = Object.fromEntries(et.map((x) => [x.type, x.value]));
  const h = Number(p.hour) % 24, m = Number(p.minute);
  $('clockEt').textContent = `${String(h).padStart(2, '0')}:${p.minute}:${p.second}`;
  const mins = h * 60 + m;
  const weekend = p.weekday === 'Sat' || p.weekday === 'Sun';
  let label = 'market closed', cls = '';
  if (!weekend) {
    if (mins >= 570 && mins < 960) { label = 'market open'; cls = 'open'; }
    else if (mins >= 240 && mins < 570) { label = 'pre-market'; cls = 'pre'; }
    else if (mins >= 960 && mins < 1200) { label = 'after hours'; cls = 'after'; }
  }
  const mk = $('mkt');
  mk.textContent = label; mk.className = cls;
  $('dateLine').textContent = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).format(now);
}

function init() {
  renderTabs();
  renderWatch();
  $('speedSel').value = String(S.interval);
  if (!$('speedSel').value) $('speedSel').value = '3000';
  $('speedSel').onchange = (e) => { S.interval = Number(e.target.value); save('nw.interval', S.interval); S.nextAt = Date.now() + S.interval; };
  $('pauseBtn').onclick = togglePause;
  setToggle('soundBtn', S.sound);
  setToggle('notifyBtn', S.notify);
  $('soundBtn').onclick = () => { S.sound = !S.sound; save('nw.sound', S.sound); setToggle('soundBtn', S.sound); if (S.sound) beep(); };
  $('notifyBtn').onclick = async () => {
    if (!S.notify && 'Notification' in window && Notification.permission !== 'granted') {
      const p = await Notification.requestPermission();
      if (p !== 'granted') return;
    }
    S.notify = !S.notify; save('nw.notify', S.notify); setToggle('notifyBtn', S.notify);
  };
  $('watchOnly').checked = S.watchOnly;
  $('watchOnly').onchange = (e) => { S.watchOnly = e.target.checked; save('nw.watchOnly', S.watchOnly); rerender(); };
  $('q').form.onsubmit = (e) => e.preventDefault();
  let qTimer;
  $('q').oninput = (e) => { clearTimeout(qTimer); qTimer = setTimeout(() => { S.q = e.target.value.trim(); rerender(); }, 150); };
  $('addForm').onsubmit = (e) => {
    e.preventDefault();
    const t = $('addInput').value.trim().toUpperCase().replace(/^\$/, '');
    if (/^[A-Z][A-Z0-9.\-]{0,9}$/.test(t) && !S.watch.includes(t)) { S.watch.push(t); saveWatch(); }
    $('addInput').value = '';
  };
  $('sources').closest('details').addEventListener('toggle', renderStatus);
  document.addEventListener('keydown', (e) => {
    if (e.target.matches('input, select, textarea')) { if (e.key === 'Escape') e.target.blur(); return; }
    if (e.code === 'Space') { e.preventDefault(); togglePause(); }
    if (e.key === '/') { e.preventDefault(); $('q').focus(); }
  });

  setInterval(tick, 100);
  setInterval(marketClock, 1000); marketClock();
  setInterval(() => {
    for (const t of document.querySelectorAll('.item .ago')) t.textContent = ago(Number(t.dataset.t));
    renderTrending(); renderWatch(); updateCounts();
  }, 30000);
  connect();
}

init();
