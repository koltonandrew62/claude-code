// Performance sampler: per mission x quality preset, measures frame time from
// game.loop.stats (average / p50 / p95 / max), CPU update/render time and draw calls.
// Runs in Chromium on a SOFTWARE GPU (SwiftShader) shared with other processes:
// compare numbers relative to each other (preset vs preset, run vs run), not to
// real hardware.
//
//   node tools/perf.mjs                                   # m01, all four presets
//   node tools/perf.mjs --missions m01_silent_tide,m09_neon_rain --quality low,high --seconds 3
//
// Flags: --missions <ids|prefixes|all> (default m01_silent_tide)  --quality list
//   (default low,medium,high,ultra)  --seconds 3 (sample window)  --warmup 1 (seconds
//   after each preset switch)  --marker <name> (stand at a level marker)  --batch 2
//   (missions per browser session)  --width 960 --height 540  --out .shots/perf
// Output: table on stdout, .shots/perf/report.json (with delta vs the previous report).
import fs from 'node:fs';
import path from 'node:path';
import { withBrowser } from './shot.mjs';
import * as L from '../tests/e2e/lib.mjs';
import { installProbe } from '../tests/e2e/probe.mjs';

const args = L.parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
  process.exit(0);
}
const allIds = await L.campaignMissionIds();
const missions = L.resolveMissions(args.missions || 'm01_silent_tide', allIds);
const qualities = String(args.quality || 'low,medium,high,ultra').split(',').map((s) => s.trim()).filter(Boolean);
const seconds = Number(args.seconds || 3);
const warmup = Number(args.warmup ?? 1);
const width = Number(args.width || 960), height = Number(args.height || 540);
const batchSize = Number(args.batch || 2);
const outDir = path.resolve(L.GAME_ROOT, args.out || '.shots/perf');
const reportFile = path.join(outDir, 'report.json');
let previous = null;
try { previous = JSON.parse(fs.readFileSync(reportFile, 'utf8')); } catch {}

const started = Date.now();
const report = {
  startedAt: new Date(started).toISOString(),
  note: 'Software GPU (SwiftShader) on a shared machine: numbers are only meaningful relative to each other.',
  options: { missions, qualities, seconds, warmup, width, height, marker: args.marker || null },
  env: {},
  rows: [],
  errors: [],
};
const log = (...a) => console.log('[perf]', ...a);

async function measureMission(page, id) {
  const setup = await page.evaluate(async ({ id, marker }) => {
    const game = window.__GAME__, E = window.__E2E__;
    try {
      game.state.debug.god = true;
      game.loadMission(id);
      game.startMission();
      game.state.debug.god = true;
      let n = 0;
      while (game.state.mode === 'cutscene' && n < 1200) { game.step(30); n += 30; }
      if (marker) {
        const m = game.ctx.services.level.marker(marker);
        if (m) { const p = game.state.player; p.pos = { x: m.x, y: m.y || 0, z: m.z }; p.prevPos = { ...p.pos }; p.yaw = m.yaw || 0; }
      }
      game.input.clearVirtual();
      await E.frames(2, 20000);
      return { ok: true, mode: game.state.mode, original: game.ctx.services.settings?.get?.('quality') ?? game.state.settings.quality };
    } catch (e) { return { ok: false, error: String((e && e.stack) || e).split('\n').slice(0, 3).join(' | ') }; }
  }, { id, marker: args.marker || null });
  if (!setup.ok) { report.errors.push(`${id}: setup failed: ${setup.error}`); return; }

  for (const q of qualities) {
    const res = await page.evaluate(async ({ q, warmupMs, sampleMs }) => {
      const game = window.__GAME__, E = window.__E2E__;
      try {
        const svc = game.ctx.services.settings;
        if (svc?.set) svc.set('quality', q); else game.state.settings.quality = q;
        if (game.state.mode === 'paused') game.resume();
        await E.frames(3, 20000);             // preset switch may rebuild targets/shaders
        await new Promise((r) => setTimeout(r, warmupMs));
        const s = await E.sample(sampleMs);
        return { ok: true, ...s, applied: svc?.get?.('quality') ?? game.state.settings.quality, info: E.rendererInfo(), mode: game.state.mode };
      } catch (e) { return { ok: false, error: String((e && e.stack) || e).split('\n').slice(0, 3).join(' | ') }; }
    }, { q, warmupMs: warmup * 1000, sampleMs: seconds * 1000 });
    if (!res.ok) { report.errors.push(`${id}/${q}: ${res.error}`); continue; }
    const sum = L.summarizeFrames(res.rows);
    const row = { mission: id, quality: q, applied: res.applied, ...sum, droppedTicks: res.droppedTicks, mode: res.mode, ...res.info };
    if (res.applied !== q) report.errors.push(`${id}/${q}: settings reported quality "${res.applied}" after set`);
    const prev = previous?.rows?.find((r) => r.mission === id && r.quality === q);
    if (prev && prev.avgMs && sum.avgMs) row.deltaAvgPct = Math.round(((sum.avgMs - prev.avgMs) / prev.avgMs) * 1000) / 10;
    report.rows.push(row);
    log(`${id} ${q.padEnd(6)} ${sum.frames} frames  avg ${sum.avgMs} ms  p95 ${sum.p95Ms} ms  calls ${sum.callsAvg}`);
  }
  await page.evaluate((q) => { const svc = window.__GAME__.ctx.services.settings; if (q && svc?.set) svc.set('quality', q); }, setup.original).catch(() => {});
}

try {
  for (const batch of L.chunk(missions, batchSize)) {
    await withBrowser(async (page, shotErrors) => {
      const errs = [];
      page.on('console', (m) => { if (m.type() === 'error') errs.push({ type: 'error', text: m.text(), url: m.location()?.url }); });
      page.on('pageerror', (e) => errs.push({ type: 'pageerror', text: String(e?.message || e) }));
      const probe = await page.evaluate(installProbe);
      if (!probe.ok) { report.errors.push(`boot failed: ${probe.reason}`); return; }
      report.env.gl = probe.gl;
      for (const id of batch) {
        try { await L.withTimeout(measureMission(page, id), 30000 + qualities.length * (seconds + warmup + 15) * 1000, `perf ${id}`); } catch (e) { report.errors.push(`${id}: ${e.message}`); }
      }
      const all = [...shotErrors.map(L.parseShotEntry), ...errs];
      for (const e of all) if (L.classifyConsole(e) === 'error') report.errors.push(`[${e.type}] ${String(e.text).slice(0, 300)}`);
    }, { width, height });
  }
} catch (e) {
  report.errors.push(`runner crashed: ${e.stack || e.message}`);
}

report.durationMs = Date.now() - started;
L.writeJson(reportFile, report);
console.log(`\n${report.note}\nGPU: ${report.env.gl || 'unknown'} — ${width}x${height}, ${seconds}s per preset\n`);
console.log(L.formatTable(report.rows, [
  { key: 'mission', label: 'mission', align: 'left' }, { key: 'quality', label: 'quality', align: 'left' },
  { key: 'frames', label: 'frames' }, { key: 'avgMs', label: 'avg ms' }, { key: 'p50Ms', label: 'p50 ms' }, { key: 'p95Ms', label: 'p95 ms' },
  { key: 'maxMs', label: 'max ms' }, { key: 'fps', label: 'fps' }, { key: 'updateMs', label: 'update ms' }, { key: 'renderMs', label: 'render ms' },
  { key: 'callsAvg', label: 'calls' }, { key: 'trianglesAvg', label: 'tris' }, { key: 'drawingBuffer', label: 'buffer' },
  { key: 'deltaAvgPct', label: 'Δavg %' },
]));
for (const e of report.errors) console.log(`  ERROR: ${e}`);
console.log(`\nwrote ${path.relative(process.cwd(), reportFile)} in ${(report.durationMs / 1000).toFixed(1)} s`);
process.exit(report.errors.length ? 1 : 0);
