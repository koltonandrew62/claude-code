(function () {
'use strict';
// Minimal, dependency-free RSS 2.0 / Atom parser. Good enough for news feeds.

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…', bull: '•', middot: '·', eacute: 'é',
  copy: '©', reg: '®', trade: '™', euro: '€', pound: '£', yen: '¥', cent: '¢' };

function decodeEntities(s) {
  if (!s) return '';
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(code); } catch { return m; }
    }
    const v = NAMED[e.toLowerCase()];
    return v === undefined ? m : v;
  });
}

function unCdata(s) {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
}

function clean(s) {
  if (!s) return '';
  let t = unCdata(s);
  t = decodeEntities(t);            // entities may encode HTML (e.g. &lt;p&gt;)
  t = t.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ');
  t = t.replace(/<[^>]*>/g, ' ');
  t = decodeEntities(t);            // second pass for double-encoded text
  return t.replace(/\s+/g, ' ').trim();
}

function tag(block, names) {
  for (const name of names) {
    const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i');
    const m = block.match(re);
    if (m && m[1].trim()) return m[1];
  }
  return '';
}

function atomLink(block) {
  const links = block.match(/<link\b[^>]*\/?>/gi) || [];
  let fallback = '';
  for (const l of links) {
    const href = (l.match(/href\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (!href) continue;
    const rel = (l.match(/rel\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (!rel || rel === 'alternate') return decodeEntities(href);
    if (!fallback) fallback = decodeEntities(href);
  }
  return fallback;
}

function parseDate(s) {
  if (!s) return 0;
  const t = Date.parse(clean(s));
  return Number.isFinite(t) ? t : 0;
}

function parseFeed(xml) {
  const out = [];
  const re = /<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = re.exec(xml))) {
    const b = m[2];
    const title = clean(tag(b, ['title']));
    if (!title) continue;
    let link = clean(tag(b, ['link']));
    if (!/^https?:\/\//i.test(link)) link = atomLink(b);
    if (!/^https?:\/\//i.test(link)) {
      const guid = clean(tag(b, ['guid', 'id']));
      if (/^https?:\/\//i.test(guid)) link = guid;
    }
    const summary = clean(tag(b, ['description', 'summary', 'content:encoded', 'content']));
    const source = clean(tag(b, ['source']));
    const published = parseDate(tag(b, ['pubDate', 'published', 'dc:date', 'updated', 'a10:updated']));
    out.push({ title, link, summary, source, published });
  }
  return out;
}

const api = { parseFeed, clean, decodeEntities };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else (self.NW = self.NW || {}).rss = api;
})();
