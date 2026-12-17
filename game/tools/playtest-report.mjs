#!/usr/bin/env node
// Renders .shots/playtest/report.json (from tools/bot-playtest.mjs) into a static, dependency-free
// .shots/playtest/index.html: per mission a step timeline (bar segments per step, coloured by
// outcome, labelled) and a top-down SVG map of the level (colliders, bot path, stuck / death /
// soft-lock points, objective markers). Native SVG <title> tooltips; data tables for every chart.
//   node tools/playtest-report.mjs [--in .shots/playtest/report.json] [--out .shots/playtest/index.html]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

// Dark surface + status palette (fixed roles, always paired with a text label / distinct shape).
const C = {
  page: '#0b0b0b', surface: '#191919', ink: '#efefef', ink2: '#9c9c9c', grid: '#383838',
  complete: '#0aac23', skipped: '#fbb315', forced: '#f18a59', softlock: '#dc3c3d', incomplete: '#5a5a5a', active: '#338ced', rewound: '#5a5a5a', unreached: '#2a2a2a',
  path: '#338ced', stuck: '#f18a59', death: '#dc3c3d', lock: '#9887ef', marker: '#efefef', interact: '#00a888',
};
const OUTCOME_LABEL = { complete: 'completed', skipped: 'skipped (soft-lock)', forced: 'forced (soft-lock)', incomplete: 'not completed', active: 'active', rewound: 'rewound', unreached: 'not reached' };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n1 = (v) => (Number.isFinite(+v) ? (+v).toFixed(1) : '0');

function timeline(m) {
  const steps = m.steps || [];
  const total = Math.max(1, ...steps.flatMap((s) => (s.segments || []).map((g) => g[1] || 0)), (m.simMinutes || 0) * 60);
  const W = 900, rowH = 18, gap = 4, labelW = 190, H = steps.length * (rowH + gap) + 26;
  const x = (t) => labelW + (t / total) * (W - labelW - 10);
  const rows = steps.map((s, i) => {
    const y = i * (rowH + gap);
    const col = s.softLock && s.outcome !== 'complete' ? (C[s.outcome] || C.softlock) : (C[s.outcome] || C.incomplete);
    const segs = (s.segments || []).map(([a, b]) => {
      const w = Math.max(3, x(b) - x(a));
      const tip = `${s.id}: ${n1(a)}s → ${n1(b)}s (${n1(b - a)}s) · ${OUTCOME_LABEL[s.outcome] || s.outcome}${s.softLock ? ' · soft-lock: ' + s.softLock : ''}${s.deaths ? ` · ${s.deaths} death(s)` : ''}`;
      return `<rect x="${x(a).toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="${rowH}" rx="4" fill="${col}"><title>${esc(tip)}</title></rect>`;
    }).join('');
    const lock = s.softLock ? `<text x="${W - 4}" y="${y + 13}" text-anchor="end" fill="${C.ink}" font-size="11">⚠ ${esc(s.softLock)}</text>` : '';
    return `<text x="0" y="${y + 13}" fill="${C.ink2}" font-size="11">${esc(`${s.index}. ${s.id}`).slice(0, 34)}</text>
      <line x1="${labelW}" x2="${W - 10}" y1="${y + rowH / 2}" y2="${y + rowH / 2}" stroke="${C.grid}" stroke-width="1"/>${segs}${lock}`;
  }).join('');
  const ticks = [];
  const stepT = total > 1200 ? 300 : total > 300 ? 60 : total > 60 ? 15 : 5;
  for (let t = 0; t <= total; t += stepT) ticks.push(`<text x="${x(t).toFixed(1)}" y="${H - 6}" fill="${C.ink2}" font-size="10" text-anchor="middle">${t >= 60 ? (t / 60).toFixed(t % 60 ? 1 : 0) + 'm' : t + 's'}</text>`);
  return `<svg class="tl" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Step timeline for ${esc(m.missionId)}">${rows}${ticks.join('')}</svg>`;
}

function mapSvg(m, level) {
  if (!level) return '<p class="muted">No level map recorded.</p>';
  const pts = [...(m.path || []).map(([x, z]) => ({ x, z })), ...(m.stuckPoints || []), ...(m.deaths || []), ...(m.softLocks || [])];
  let minX, minZ, maxX, maxZ;
  if (level.bounds) { minX = level.bounds.min.x; minZ = level.bounds.min.z; maxX = level.bounds.max.x; maxZ = level.bounds.max.z; }
  else {
    const xs = [...(level.colliders || []).flatMap((c) => [c[0], c[2]]), ...pts.map((p) => p.x)];
    const zs = [...(level.colliders || []).flatMap((c) => [c[1], c[3]]), ...pts.map((p) => p.z)];
    minX = Math.min(...xs, -10); maxX = Math.max(...xs, 10); minZ = Math.min(...zs, -10); maxZ = Math.max(...zs, 10);
  }
  // crop very large bounds to the explored area (+ margin) so the map stays readable
  const used = [...pts, ...Object.values(level.markers || {}).map(([x, , z]) => ({ x, z }))];
  if (used.length) {
    const ux = used.map((p) => p.x), uz = used.map((p) => p.z);
    const pad = 25;
    minX = Math.max(minX, Math.min(...ux) - pad); maxX = Math.min(maxX, Math.max(...ux) + pad);
    minZ = Math.max(minZ, Math.min(...uz) - pad); maxZ = Math.min(maxZ, Math.max(...uz) + pad);
  }
  const w = Math.max(10, maxX - minX), h = Math.max(10, maxZ - minZ);
  const s = Math.max(w, h) / 600; // marker size unit in world metres
  const maxY = Math.max(1, ...(level.colliders || []).map((c) => c[4]));
  const blocks = (level.colliders || []).filter((c) => c[2] > minX && c[0] < maxX && c[3] > minZ && c[1] < maxZ).map((c) => {
    const shade = Math.round(52 + 120 * Math.min(1, c[4] / maxY));
    return `<rect x="${c[0]}" y="${c[1]}" width="${Math.max(0.1, c[2] - c[0]).toFixed(1)}" height="${Math.max(0.1, c[3] - c[1]).toFixed(1)}" fill="rgb(${shade},${shade},${shade + 6})"><title>block top ${c[4]} m</title></rect>`;
  }).join('');
  const path = (m.path || []).length > 1 ? `<polyline points="${m.path.map(([x, z]) => `${x},${z}`).join(' ')}" fill="none" stroke="${C.path}" stroke-width="${(2 * s).toFixed(2)}" stroke-linejoin="round" opacity="0.9"/>` : '';
  const zoneNames = Object.entries(level.markers || {}).filter(([k]) => !k.startsWith('sp_'));
  const markers = zoneNames.map(([k, [x, , z]]) => `<g><circle cx="${x}" cy="${z}" r="${(3 * s).toFixed(2)}" fill="none" stroke="${C.marker}" stroke-width="${s.toFixed(2)}"/><text x="${x + 5 * s}" y="${z - 4 * s}" fill="${C.ink2}" font-size="${(11 * s).toFixed(2)}">${esc(k)}</text><title>${esc(k)} (${x}, ${z})</title></g>`).join('');
  const spawns = Object.entries(level.markers || {}).filter(([k]) => k.startsWith('sp_')).map(([k, [x, , z]]) => `<rect x="${x - 1.2 * s}" y="${z - 1.2 * s}" width="${2.4 * s}" height="${2.4 * s}" fill="${C.ink2}" opacity="0.6"><title>${esc(k)}</title></rect>`).join('');
  const inter = (level.interactables || []).map((i) => `<rect x="${i.x - 3 * s}" y="${i.z - 3 * s}" width="${6 * s}" height="${6 * s}" fill="${C.interact}" transform="rotate(45 ${i.x} ${i.z})"><title>interactable ${esc(i.id)} (${esc(i.kind)})</title></rect>`).join('');
  const r = 6 * s;
  const stuck = (m.stuckPoints || []).map((p) => `<g stroke="${C.stuck}" stroke-width="${(2.2 * s).toFixed(2)}"><line x1="${p.x - r}" y1="${p.z - r}" x2="${p.x + r}" y2="${p.z + r}"/><line x1="${p.x - r}" y1="${p.z + r}" x2="${p.x + r}" y2="${p.z - r}"/><title>${esc(`${p.kind} ×${p.count} · step ${p.step} · t ${p.t}s · goal ${p.goal ?? '-'} · (${p.x}, ${p.z})`)}</title></g>`).join('');
  const deaths = (m.deaths || []).map((p) => `<circle cx="${p.x}" cy="${p.z}" r="${r}" fill="${C.death}" stroke="${C.surface}" stroke-width="${(2 * s).toFixed(2)}"><title>${esc(`death · step ${p.step} · t ${p.t}s · cause ${p.cause}`)}</title></circle>`).join('');
  const locks = (m.softLocks || []).map((p) => `<rect x="${p.x - r * 1.2}" y="${p.z - r * 1.2}" width="${r * 2.4}" height="${r * 2.4}" fill="${C.lock}" stroke="${C.surface}" stroke-width="${(2 * s).toFixed(2)}" transform="rotate(45 ${p.x} ${p.z})"><title>${esc(`SOFT-LOCK step ${p.step} ${p.id} · ${p.reason} · ${p.condition}`)}</title></rect>`).join('');
  const start = m.startPos ? `<circle cx="${m.startPos.x}" cy="${m.startPos.z}" r="${r}" fill="none" stroke="${C.complete}" stroke-width="${(2 * s).toFixed(2)}"><title>player start</title></circle>` : '';
  return `<svg class="map" viewBox="${minX} ${minZ} ${w} ${h}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Top-down map of ${esc(level.id)} with bot path">
    <rect x="${minX}" y="${minZ}" width="${w}" height="${h}" fill="${C.surface}"/>${blocks}${spawns}${markers}${inter}${path}${start}${stuck}${deaths}${locks}</svg>`;
}

function table(rows, cols) {
  if (!rows.length) return '';
  return `<table><thead><tr>${cols.map(([h]) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${cols.map(([, f]) => `<td>${esc(f(r))}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

export function renderReportHtml(report) {
  const ms = report.missions || [];
  const t = report.totals || {};
  const badge = (m) => m.completed ? `<span class="b ok">✓ completed</span>` : `<span class="b bad">✕ ${esc(m.outcome)}</span>`;
  const legend = `<div class="legend">
    ${['complete', 'skipped', 'forced', 'incomplete'].map((k) => `<span><i style="background:${C[k]}"></i>${OUTCOME_LABEL[k]}</span>`).join('')}
    <span><svg width="12" height="12"><path d="M2 2L10 10M2 10L10 2" stroke="${C.stuck}" stroke-width="2"/></svg>stuck / teleport</span>
    <span><svg width="12" height="12"><circle cx="6" cy="6" r="5" fill="${C.death}"/></svg>death</span>
    <span><svg width="12" height="12"><rect x="2" y="2" width="8" height="8" fill="${C.lock}" transform="rotate(45 6 6)"/></svg>soft-lock</span>
    <span><svg width="12" height="12"><rect x="3" y="3" width="6" height="6" fill="${C.interact}" transform="rotate(45 6 6)"/></svg>interactable</span>
    <span><i style="background:${C.path};height:3px"></i>bot path</span></div>`;
  const overview = table(ms, [
    ['mission', (m) => m.missionId], ['result', (m) => (m.completed ? 'completed' : m.outcome)], ['sim min', (m) => m.simMinutes ?? 0],
    ['steps', (m) => `${m.stepsReached ?? 0}/${m.stepsTotal ?? 0}`], ['deaths', (m) => m.deaths?.length ?? 0], ['stuck', (m) => m.stats?.stuckEpisodes ?? 0],
    ['teleports', (m) => m.stats?.teleports ?? 0], ['soft-locks', (m) => m.softLocks?.length ?? 0], ['errors', (m) => m.errors?.length ?? 0],
    ['kills', (m) => m.stats?.kills ?? 0], ['accuracy', (m) => `${Math.round((m.stats?.accuracy || 0) * 100)}%`],
  ]);
  const sections = ms.map((m) => {
    const level = report.levels?.[m.level] || (typeof m.level === 'object' ? m.level : null);
    const issues = [
      ...(m.softLocks || []).map((s) => `<li class="lock"><b>Soft-lock</b> step ${s.step} <code>${esc(s.id)}</code> — ${esc(s.reason)} after ${s.stepSeconds}s · condition <code>${esc(s.condition)}</code> · goal ${esc(s.goal)} (${s.distToGoal ?? '-'} m) · enemies alive ${s.enemiesAlive} · resolution ${esc(s.resolution ?? '-')}</li>`),
      ...(m.navTimeouts || []).map((n) => `<li><b>Nav timeout</b> step ${n.step} goal ${esc(n.goal)} — ${n.distToGoal} m away at (${n.x}, ${n.z})</li>`),
      ...(m.errors || []).map((e) => `<li class="err"><b>Error</b> [${esc(e.kind)}] ×${e.count}: ${esc(e.message)}<br><small>${esc(e.stack || '')}</small></li>`),
      ...(m.warnings || []).slice(0, 6).map((w) => `<li class="muted">warning ×${w.count}: ${esc(w.message)}</li>`),
    ];
    const steps = table(m.steps || [], [['#', (s) => s.index], ['step', (s) => s.id], ['objective', (s) => s.objective || ''], ['condition', (s) => s.condition || ''], ['time s', (s) => s.time], ['outcome', (s) => OUTCOME_LABEL[s.outcome] || s.outcome], ['deaths', (s) => s.deaths]]);
    return `<section id="${esc(m.missionId)}">
      <h2>${esc(m.missionId)} ${m.title ? `<span class="muted">— ${esc(m.title)}</span>` : ''} ${badge(m)}</h2>
      <p class="muted">${esc(m.abortReason || '')} · ${m.simMinutes ?? 0} sim min · steps ${m.stepsReached ?? 0}/${m.stepsTotal ?? 0} · ${m.distanceTravelled ?? 0} m travelled · ${m.ticksPerSecond ?? '-'} ticks/s${m.autoGod ? ` · auto-god from step ${m.autoGod.step}` : ''}${m.lookFallback ? ' · <b>look-input fallback used</b>' : ''}</p>
      <div class="grid"><div><h3>Step timeline (sim time)</h3>${timeline(m)}<details><summary>Step table</summary>${steps}</details>
      ${issues.length ? `<h3>Issues</h3><ul>${issues.join('')}</ul>` : '<p class="ok">No soft-locks, nav timeouts or errors.</p>'}</div>
      <div><h3>Map — ${esc(level?.name || level?.id || m.level || '')}</h3>${mapSvg(m, level)}</div></div>
    </section>`;
  }).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Black Meridian — bot playtest</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
body{margin:0;background:${C.page};color:${C.ink};font:13px/1.45 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:1500px;margin:0 auto;padding:20px}
h1{font-size:20px;margin:0 0 4px}h2{font-size:16px;margin:0 0 4px}h3{font-size:12px;color:${C.ink2};text-transform:uppercase;letter-spacing:.06em;margin:14px 0 6px}
section{background:${C.surface};border-radius:8px;padding:16px;margin:16px 0}
.grid{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,1fr);gap:20px}
@media(max-width:1000px){.grid{grid-template-columns:1fr}}
.muted{color:${C.ink2}}.ok{color:${C.complete}}
.b{font-size:11px;padding:2px 8px;border-radius:10px;margin-left:8px;vertical-align:2px}.b.ok{background:#0aac2333;color:#7ee08d}.b.bad{background:#dc3c3d33;color:#ff9b9b}
.map{width:100%;max-height:640px;border-radius:6px}
table{border-collapse:collapse;width:100%;margin:6px 0}th,td{text-align:left;padding:3px 8px;border-bottom:1px solid ${C.grid}}th{color:${C.ink2};font-weight:500}
ul{padding-left:18px}li{margin:3px 0}li.lock b{color:#c5b9ff}li.err b{color:#ff9b9b}code{color:${C.ink};background:#262626;padding:0 4px;border-radius:3px}
.legend{display:flex;flex-wrap:wrap;gap:14px;color:${C.ink2};font-size:12px;margin:8px 0}.legend i{display:inline-block;width:14px;height:10px;border-radius:2px;margin-right:5px;vertical-align:middle}.legend svg{margin-right:5px;vertical-align:middle}
summary{cursor:pointer;color:${C.ink2};margin-top:6px}
</style></head><body><main>
<h1>BLACK MERIDIAN — bot playtest</h1>
<p class="muted">${esc(report.generatedAt)} · seed ${esc(report.options?.seed)} · god ${report.options?.god ? 'on' : 'off'} · step budget ${esc(report.options?.stepBudget)} s · max ${esc(report.options?.maxMinutes)} sim min/mission</p>
<p><b>${t.completed ?? 0}/${t.missions ?? ms.length} missions completed</b> · ${t.softLocks ?? 0} soft-locks · ${t.stuck ?? 0} stuck episodes · ${t.deaths ?? 0} deaths · ${t.errors ?? 0} distinct errors · ${t.simMinutes ?? 0} sim min in ${((t.wallMs || 0) / 1000).toFixed(1)} s</p>
${legend}
<section><h3>Overview</h3>${overview}</section>
${sections}
</main></body></html>`;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const argv = process.argv.slice(2);
  const get = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? path.resolve(argv[i + 1]) : d; };
  const inFile = get('--in', path.join(ROOT, '.shots', 'playtest', 'report.json'));
  const outFile = get('--out', path.join(path.dirname(inFile), 'index.html'));
  const report = JSON.parse(fs.readFileSync(inFile, 'utf8'));
  fs.writeFileSync(outFile, renderReportHtml(report));
  console.log(`[report] wrote ${path.relative(process.cwd(), outFile)}`);
}
