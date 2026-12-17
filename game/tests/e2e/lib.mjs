// Shared helpers for the real-browser suites (tools/e2e.mjs, tools/perf.mjs).
// Node-only and browser-free: argument parsing, console classification, state
// walking, frame statistics and the HTML contact sheet. Unit-tested by
// tests/e2e/lib.test.js (run: node --test tests/e2e/*.test.js).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const GAME_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Mission ids fixed by docs/CONTRACTS.md (fallback when the campaign cannot be imported). */
export const CONTRACT_MISSIONS = [
  'm01_silent_tide', 'm02_ash_market', 'm03_glass_desert', 'm04_sandglass', 'm05_white_static', 'm06_iron_ladder',
  'm07_riptide', 'm08_embers', 'm09_neon_rain', 'm10_glass_tower', 'm11_dawn_fence', 'm12_black_meridian',
];

/** `--a b --flag --c=d` -> { a: 'b', flag: true, c: 'd' } */
export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq > 0) { out[a.slice(2, eq)] = a.slice(eq + 1); continue; }
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) { out[a.slice(2)] = next; i++; } else out[a.slice(2)] = true;
  }
  return out;
}

/** Campaign mission ids from the real campaign module, else the contract list. */
export async function campaignMissionIds() {
  try {
    const { CAMPAIGN } = await import('../../src/story/campaign.js');
    const ids = CAMPAIGN.missions.map((m) => m.id).filter(Boolean);
    if (ids.length) return ids;
  } catch { /* story files mid-edit: fall back */ }
  return CONTRACT_MISSIONS.slice();
}

/** 'all' | 'm01_silent_tide,m02' (prefixes like m02 allowed) -> ordered unique ids; throws on unknown. */
export function resolveMissions(spec, allIds, fallback = allIds.slice(0, 2)) {
  if (!spec || spec === true) return fallback.slice();
  if (spec === 'all') return allIds.slice();
  const out = [];
  for (const raw of String(spec).split(',').map((s) => s.trim()).filter(Boolean)) {
    const hit = allIds.find((id) => id === raw) || allIds.find((id) => id.startsWith(raw + '_') || id.startsWith(raw));
    if (!hit) throw new Error(`Unknown mission "${raw}". Known: ${allIds.join(', ')}`);
    if (!out.includes(hit)) out.push(hit);
  }
  return out;
}

/**
 * When the page never exposes window.__GAME__ (e.g. a module 404 or syntax error kills
 * the import graph before main.js runs), import game.js and the view modules it loads
 * lazily in Node to name the broken file. Modules must not touch the DOM at top level
 * (contract), so this is safe. Returns ['src/x.js: message', ...] (deduped).
 */
export async function diagnoseBoot(root = GAME_ROOT) {
  const out = new Set();
  let rels = ['./game.js'];
  try {
    const src = fs.readFileSync(path.join(root, 'src', 'game.js'), 'utf8');
    rels = rels.concat([...src.matchAll(/import\(\s*['"](\.\/[^'"]+)['"]\s*\)/g)].map((m) => m[1]));
  } catch (e) { out.add(`src/game.js: ${e.message}`); }
  const byMsg = new Map();
  for (const rel of rels) {
    try { await import(pathToFileURL(path.join(root, 'src', rel)).href); } catch (e) {
      const msg = String(e.message).split('\n')[0].replaceAll(root + path.sep, '');
      if (!byMsg.has(msg)) byMsg.set(msg, []);
      byMsg.get(msg).push(`src/${rel.slice(2)}`);
    }
  }
  for (const [msg, via] of byMsg) out.add(`${msg} (via ${via.join(', ')})`);
  return [...out];
}

export function chunk(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += Math.max(1, n)) out.push(arr.slice(i, i + Math.max(1, n)));
  return out;
}

// ---- console classification ----
const GPU_PATTERNS = [
  /GL Driver Message/i,
  /GPU stall due to ReadPixels/i,
  /swiftshader/i,
  /Automatic fallback to software WebGL/i,
  /\[\.WebGL-0x[0-9a-f]+\][^\n]*(Performance|Driver)/i,
  /GroupMarkerNotSet/i,
  /angle_platform|ANGLE (Google|SwiftShader)/i,
];
export const isGpuDriverMessage = (text) => GPU_PATTERNS.some((re) => re.test(String(text || '')));

/**
 * entry {type:'error'|'warning'|'pageerror'|'requestfailed'|'http', text, url?}
 * -> 'error' (fails the run) | 'warning' (reported) | 'ignored' (GPU driver noise, favicon)
 */
export function classifyConsole(entry) {
  const text = String(entry.text || '');
  const url = String(entry.url || '');
  if (/favicon\.ico/.test(url) || /favicon\.ico/.test(text)) return 'ignored';
  if (/CONTEXT_LOST|context lost/i.test(text)) return 'error';
  if (isGpuDriverMessage(text)) return 'ignored';
  if (entry.type === 'warning') return 'warning';
  return 'error';
}

/** withBrowser() stores strings like "[error] text" / "[pageerror] msg"; parse back to entries. */
export function parseShotEntry(s) {
  const m = /^\[(\w+)\]\s?([\s\S]*)$/.exec(String(s));
  return m ? { type: m[1], text: m[2] } : { type: 'error', text: String(s) };
}

// ---- state walking (self-contained: its source is also evaluated inside the page) ----
/** Paths of numbers in a JSON-like tree that are NaN/±Infinity (state must be plain JSON). */
export function findNonFinite(root, limit = 20) {
  const out = [];
  const seen = new Set();
  const walk = (v, p, depth) => {
    if (out.length >= limit) return;
    if (typeof v === 'number') { if (!Number.isFinite(v)) out.push(`${p || '<root>'}=${String(v)}`); return; }
    if (!v || typeof v !== 'object' || depth > 48 || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) walk(v[i], `${p}[${i}]`, depth + 1); return; }
    for (const k of Object.keys(v)) walk(v[k], p ? `${p}.${k}` : k, depth + 1);
  };
  walk(root, '', 0);
  return out;
}

// ---- statistics ----
export function percentile(values, p) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return NaN;
  const idx = Math.min(v.length - 1, Math.max(0, Math.ceil((p / 100) * v.length) - 1));
  return v[idx];
}
export function mean(values) {
  const v = values.filter((x) => Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
}
const r2 = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : null);

/** samples: [[frameMs, updateMs, renderMs, calls, triangles], ...] (raw rows from the page probe) */
export function summarizeFrames(samples) {
  const col = (i) => samples.map((s) => s[i]);
  const frame = col(0).filter((x) => x > 0);
  const avg = mean(frame);
  return {
    frames: samples.length,
    avgMs: r2(avg), p50Ms: r2(percentile(frame, 50)), p95Ms: r2(percentile(frame, 95)), maxMs: r2(frame.length ? Math.max(...frame) : NaN),
    fps: r2(avg > 0 ? 1000 / avg : NaN),
    updateMs: r2(mean(col(1))), renderMs: r2(mean(col(2))),
    callsAvg: r2(mean(col(3))), callsMax: samples.length ? Math.max(...col(3).map((x) => x || 0)) : null,
    trianglesAvg: Math.round(mean(col(4))) || 0,
  };
}

/** Fixed-width text table. cols: [{key, label, align?:'left'|'right'}] */
export function formatTable(rows, cols) {
  const cell = (v) => (v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v)) ? '-' : String(v));
  const widths = cols.map((c) => Math.max(c.label.length, ...rows.map((r) => cell(r[c.key]).length)));
  const line = (vals) => vals.map((v, i) => (cols[i].align === 'left' ? v.padEnd(widths[i]) : v.padStart(widths[i]))).join('  ');
  return [line(cols.map((c) => c.label)), widths.map((w) => '-'.repeat(w)).join('  '), ...rows.map((r) => line(cols.map((c) => cell(r[c.key]))))].join('\n');
}

export function withTimeout(promise, ms, label) {
  let t;
  const timer = new Promise((_, reject) => { t = setTimeout(() => reject(new Error(`timeout after ${ms} ms: ${label}`)), ms); });
  return Promise.race([promise, timer]).finally(() => clearTimeout(t));
}

export function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

// ---- input script ----
/**
 * ~10 s of virtual input (sim seconds). `scale` compresses it (--quick).
 * holds: action held in [from, to); taps: one-tick press; look: px per tick in [from, to).
 */
export function inputScript(scale = 1) {
  const s = (x) => x * scale;
  return {
    seconds: s(10),
    holds: [
      { a: 'forward', from: s(0), to: s(2.5) },
      { a: 'left', from: s(2.5), to: s(3.5) },
      { a: 'ads', from: s(3.0), to: s(5.0) },
      { a: 'fire', from: s(3.2), to: s(4.6) },
      { a: 'forward', from: s(5.5), to: s(6.5) },
      { a: 'right', from: s(5.5), to: s(6.5) },
      { a: 'sprint', from: s(5.5), to: s(6.5) },
      { a: 'frag', from: s(7.0), to: s(7.25) },
      { a: 'ads', from: s(7.6), to: s(9.2) },
      { a: 'back', from: s(9.0), to: s(10) },
    ],
    taps: [
      { a: 'reload', at: s(4.8) },
      { a: 'fire', at: s(7.8) }, { a: 'fire', at: s(8.1) }, { a: 'fire', at: s(8.4) }, { a: 'fire', at: s(8.7) },
      { a: 'reload', at: s(9.3) },
    ],
    look: [
      { from: s(0), to: s(2.5), dx: 2, dy: 0 },
      { from: s(2.5), to: s(3.0), dx: 0, dy: -1 },
      { from: s(9.0), to: s(10), dx: -3, dy: 0.5 },
    ],
  };
}

// ---- HTML contact sheet ----
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function renderContactSheet(report) {
  const badge = (ok) => `<span class="b ${ok ? 'ok' : 'bad'}">${ok ? 'PASS' : 'FAIL'}</span>`;
  const list = (items, cls) => (items && items.length ? `<ul class="${cls}">${items.slice(0, 12).map((x) => `<li>${esc(x)}</li>`).join('')}${items.length > 12 ? `<li>… ${items.length - 12} more</li>` : ''}</ul>` : '');
  const fe = report.frontend || {};
  const feShots = (fe.shots || []).map((s) => `<figure><img src="${esc(s.file)}" alt="${esc(s.label)}"><figcaption>${esc(s.label)}</figcaption></figure>`).join('');
  const feSteps = (fe.steps || []).map((s) => `<tr><td>${esc(s.phase)}</td><td class="${s.via === 'api' ? 'warn' : ''}">${esc(s.via)}</td><td><code>${esc(s.detail)}</code></td><td>${esc(s.modeBefore)} → ${esc(s.modeAfter)}</td></tr>`).join('');
  const cards = (report.missions || []).map((m) => {
    const metrics = [
      ['tick', `${m.tick?.before ?? '-'} → ${m.tick?.after ?? '-'}`],
      ['draw calls (max)', m.render?.callsMax ?? '-'],
      ['fps', m.render?.fps ?? '-'],
      ['load', m.timings?.loadMs != null ? `${m.timings.loadMs} ms` : '-'],
      ['moved', m.observations?.moved != null ? `${m.observations.moved} m` : '-'],
      ['shots', m.observations?.playerShots ?? '-'],
      ['objectives', (m.objectives || []).length],
      ['mode', m.mode ?? '-'],
    ].map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
    return `<article class="${m.ok ? '' : 'failed'}">
  ${m.screenshot ? `<a href="${esc(m.screenshot)}"><img src="${esc(m.screenshot)}" alt="${esc(m.id)}"></a>` : '<div class="noimg">no screenshot</div>'}
  <h3>${badge(m.ok)} ${esc(m.id)} <small>${esc(m.title || '')}</small></h3>
  <dl>${metrics}</dl>
  ${list(m.failures, 'fail')}${list(m.errors, 'err')}${list(m.warnings, 'warn')}
</article>`;
  }).join('\n');
  const s = report.summary || {};
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Black Meridian e2e — ${s.ok ? 'PASS' : 'FAIL'}</title>
<style>
body{margin:0;padding:24px;background:#0b0d10;color:#e8e2d0;font:14px/1.45 system-ui,sans-serif}
h1{margin:0 0 4px;letter-spacing:.2em;font-size:20px;color:#c9b27a}h2{font-size:15px;letter-spacing:.12em;color:#c9b27a;margin:28px 0 10px}
.meta{color:#8a8a85}.b{display:inline-block;padding:1px 7px;border-radius:3px;font-size:11px;font-weight:700;letter-spacing:.08em}
.ok{background:#1f4d2b;color:#9fe0ae}.bad{background:#5a1b1b;color:#ffb3a8}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:16px}
article{background:#14181d;border:1px solid #252b33;border-radius:6px;padding:10px}article.failed{border-color:#7a2a24}
article img,figure img{width:100%;aspect-ratio:16/9;object-fit:cover;display:block;border-radius:3px;background:#000}
.noimg{aspect-ratio:16/9;display:grid;place-items:center;background:#000;color:#666}
h3{font-size:14px;margin:8px 0}h3 small{color:#8a8a85;font-weight:400}
dl{display:grid;grid-template-columns:repeat(4,1fr);gap:4px 8px;margin:0 0 6px}dt{font-size:10px;color:#8a8a85;text-transform:uppercase}dd{margin:0}
ul{margin:4px 0;padding-left:18px;font-size:12px;word-break:break-word}ul.fail{color:#ff9a8a}ul.err{color:#ffb38a}ul.warn{color:#c9b27a}
table{border-collapse:collapse;font-size:13px}td,th{border-bottom:1px solid #252b33;padding:4px 10px;text-align:left}td.warn{color:#c9b27a}
.shots{display:flex;gap:12px;flex-wrap:wrap}figure{margin:0;width:320px}figcaption{color:#8a8a85;font-size:12px}
code{color:#b8c4d0}
</style></head><body>
<h1>BLACK MERIDIAN — E2E ${badge(s.ok)}</h1>
<div class="meta">${esc(report.startedAt)} · ${esc(s.passed)}/${esc(s.total)} missions passed · ${esc(report.durationMs)} ms · ${esc(report.env?.gl || '')}</div>
${list(report.failures, 'fail')}
<h2>FRONT-END FLOW ${fe.ok === undefined ? '' : badge(fe.ok)} <small class="meta">path: ${esc(fe.path || 'n/a')}</small></h2>
<div class="shots">${feShots}</div>
${feSteps ? `<table><tr><th>phase</th><th>via</th><th>detail</th><th>mode</th></tr>${feSteps}</table>` : ''}
${list(fe.errors, 'err')}${list(fe.warnings, 'warn')}
<h2>MISSIONS</h2>
<div class="grid">
${cards}
</div>
<h2>BOOT</h2>
<div class="meta">boot ${esc(report.boot?.ms ?? '-')} ms</div>
${list(report.boot?.errors, 'err')}${list(report.boot?.warnings, 'warn')}
<p class="meta">Re-run: <code>${esc(report.command || 'npm run test:e2e')}</code> · raw data: <a href="report.json">report.json</a></p>
</body></html>
`;
}
