// Real-browser end-to-end suite: boots the actual game in Chromium (software GPU),
// walks the front-end flow (title -> mission select -> briefing -> deploy) through the
// DOM with game-API fallbacks, then per mission loads + starts it, drives ~10 s of
// virtual input (move, strafe, look, fire, ADS, reload, frag) in god mode and asserts
// the sim advanced, state stayed finite, objectives exist and draw calls stay in budget.
//
//   npm run test:e2e                                  # all missions
//   node tools/e2e.mjs --missions m01_silent_tide,m02_ash_market --quick
//
// Flags: --missions <ids|prefixes|all> (default all)  --quick (4 s of input)
//   --batch N (missions per browser session, default 3; the shared browser lock is
//   released between sessions)  --no-frontend  --strict (gameplay observations such as
//   "no shots fired" fail instead of warn)  --max-calls 1500  --width 640 --height 360
//   --out .shots/e2e  --session-timeout 150 (seconds)
// Output: .shots/e2e/<mission>.png, report.json, index.html (contact sheet). Exit 1 on failure.
import fs from 'node:fs';
import path from 'node:path';
import { withBrowser } from './shot.mjs';
import * as L from '../tests/e2e/lib.mjs';
import { installProbe, scanUi, driveMission } from '../tests/e2e/probe.mjs';

const args = L.parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
  process.exit(0);
}
const allIds = await L.campaignMissionIds();
const missions = L.resolveMissions(args.missions || 'all', allIds);
const quick = !!args.quick;
const strict = !!args.strict;
const maxCalls = Number(args['max-calls'] || 1500);
const width = Number(args.width || 640), height = Number(args.height || 360);
const batchSize = Number(args.batch || 3);
const sessionTimeoutMs = Number(args['session-timeout'] || 150) * 1000;
const outDir = path.resolve(L.GAME_ROOT, args.out || '.shots/e2e');
const script = L.inputScript(quick ? 0.4 : 1);
const nonFiniteSrc = L.findNonFinite.toString();

fs.mkdirSync(outDir, { recursive: true });
for (const f of fs.readdirSync(outDir)) if (f.endsWith('.png')) fs.rmSync(path.join(outDir, f), { force: true });

const started = Date.now();
const report = {
  startedAt: new Date(started).toISOString(),
  command: `node tools/e2e.mjs ${process.argv.slice(2).join(' ')}`.trim(),
  options: { missions, quick, strict, maxCalls, width, height, batchSize, simSeconds: script.seconds },
  env: {},
  boot: { ms: null, errors: [], warnings: [], ignored: 0 },
  frontend: null,
  missions: [],
  failures: [],
};
const log = (...a) => console.log('[e2e]', ...a);

/** Splits a captured console log into errors / warnings for one phase. */
function partition(entries) {
  const out = { errors: [], warnings: [], ignored: 0 };
  for (const e of entries) {
    const c = L.classifyConsole(e);
    if (c === 'ignored') out.ignored++;
    else (c === 'error' ? out.errors : out.warnings).push(`[${e.type}] ${e.text}`.slice(0, 400));
  }
  return out;
}

// ---------------------------------------------------------------- front-end flow
const NAV_ACTIONS = ['campaign', 'missions', 'mission-select', 'select-mission', 'new-game', 'new-campaign', 'play', 'start', 'press-start', 'enter', 'continue', 'skip'];
const NAV_TEXT = /^(campaign|missions?|mission select|play|start|new (game|campaign)|press (any key|start|enter)|continue|skip)\b/i;
const CONFIRM_ACTIONS = ['briefing', 'brief', 'start-mission', 'launch', 'confirm', 'select', 'play', 'start', 'deploy'];
const BRIEFING_NEXT = ['next', 'continue', 'skip'];

async function frontendFlow(page, target) {
  const steps = [], shots = [], warnings = [];
  const state = () => page.evaluate(() => ({
    mode: window.__GAME__?.state.mode ?? null, missionId: window.__GAME__?.state.missionId ?? null,
    screens: [...document.querySelectorAll('[data-screen]')].map((e) => e.getAttribute('data-screen')).join(','),
  }));
  const waitChange = async (before, ms) => {
    const end = Date.now() + ms;
    let s = await state();
    while (Date.now() < end && s.mode === before.mode && s.missionId === before.missionId && s.screens === before.screens) { await page.waitForTimeout(120); s = await state(); }
    return s;
  };
  const shot = async (scan) => {
    const key = (scan.screens && scan.screens.length ? scan.screens.join('+') : scan.mode) || 'unknown';
    if (shots.length >= 6 || shots.some((s) => s.label === key)) return;
    const file = `_${shots.length + 1}-${key.replace(/[^a-z0-9+_-]/gi, '_')}.png`;
    try { await page.screenshot({ path: path.join(outDir, file) }); shots.push({ label: key, file }); } catch {}
  };
  const describe = (it) => (it.action ? `[data-action="${it.action}"]` : it.id ? `#${it.id}` : `"${it.text}"`) + (it.mission ? ` (${it.mission})` : '');
  const clicked = new Map();
  const times = (it) => clicked.get(describe(it)) || 0;
  async function click(it, phase) {
    const before = await state();
    clicked.set(describe(it), times(it) + 1);
    try {
      await page.click(`[data-e2e-idx="${it.idx}"]`, { timeout: 2500 });
    } catch (err) {
      steps.push({ phase, via: 'dom-error', detail: `${describe(it)}: ${String(err.message).split('\n')[0]}`, modeBefore: before.mode, modeAfter: before.mode });
      return;
    }
    const after = await waitChange(before, 1500);
    await page.waitForTimeout(200); // let the next screen render (menus re-render on frame())
    steps.push({ phase, via: 'dom', detail: describe(it), modeBefore: before.mode, modeAfter: after.mode });
  }
  async function api(phase, detail, fn) {
    const before = await state();
    const err = await page.evaluate(fn).catch((e) => String(e.message));
    const after = await state();
    steps.push({ phase, via: 'api', detail: err ? `${detail} -> ${err}` : detail, modeBefore: before.mode, modeAfter: after.mode });
    warnings.push(`DOM path unavailable for "${phase}"; used ${detail}`);
  }
  const pick = (items, preds) => { for (const p of preds) { const hit = items.find((i) => !i.disabled && p(i)); if (hit) return hit; } return null; };

  // Make the target selectable even if the campaign is fresh (menus rendered later read this).
  await page.evaluate((n) => { const g = window.__GAME__; g.state.debug.unlockAll = true; g.state.progress.unlocked = Math.max(g.state.progress.unlocked, n); }, allIds.length);

  // Splash / title: give the first screen a moment to appear.
  const t0 = Date.now();
  let scan = await page.evaluate(scanUi);
  while (!scan.items.length && !scan.screens.length && Date.now() - t0 < 3000) { await page.waitForTimeout(250); scan = await page.evaluate(scanUi); }
  steps.push({ phase: 'title', via: 'scan', detail: `screen [${scan.screens.join(', ') || '-'}], ${scan.items.length} controls after ${Date.now() - t0} ms`, modeBefore: scan.mode, modeAfter: scan.mode });

  let keyPresses = 0, done = false;
  for (let iter = 0; iter < 18 && !done; iter++) {
    scan = await page.evaluate(scanUi);
    const { mode, missionId, items } = scan;
    await shot(scan);
    if ((mode === 'playing' || mode === 'cutscene') && missionId === target) { done = true; break; }
    if (mode === 'briefing') {
      if (missionId !== target) { await api('mission-select', `game.loadMission('${target}')`, `(() => { window.__GAME__.loadMission('${target}'); })()`); continue; }
      const deploy = pick(items, [(i) => i.action === 'deploy', (i) => i.id === 'deploy', (i) => /^(deploy|start mission|begin)/i.test(i.text)]);
      if (deploy && times(deploy) < 2) { await click(deploy, 'deploy'); continue; }
      const next = pick(items, [(i) => BRIEFING_NEXT.includes(i.action) && times(i) < 4]);
      if (next) { await click(next, 'briefing'); continue; }
      await api('deploy', 'game.startMission()', '(() => { window.__GAME__.startMission(); })()');
      continue;
    }
    if (mode === 'menu') {
      const missionBtn = pick(items, [(i) => i.mission === target && i.action && /mission|select|play|start|brief|deploy/.test(i.action), (i) => i.mission === target]);
      if (missionBtn) {
        if (times(missionBtn) < 2) { await click(missionBtn, 'mission-select'); continue; }
        const confirm = pick(items, [(i) => CONFIRM_ACTIONS.includes(i.action) && times(i) < 2]);
        if (confirm) { await click(confirm, 'mission-confirm'); continue; }
        break;
      }
      const nav = pick(items, [
        ...NAV_ACTIONS.map((a) => (i) => i.action === a && times(i) < 2),
        (i) => !i.mission && NAV_TEXT.test(i.text) && times(i) < 2,
      ]);
      if (nav) { await click(nav, 'menu-nav'); continue; }
      if (keyPresses < 5) {
        // splash / "press any key" title: no controls, advance with a key (or a click)
        const before = await state();
        const how = keyPresses === 3 ? 'click centre' : 'Enter';
        keyPresses++;
        if (how === 'Enter') await page.keyboard.press('Enter'); else await page.mouse.click(width / 2, height / 2);
        await page.waitForTimeout(600);
        const after = await page.evaluate(scanUi);
        steps.push({ phase: 'title', via: 'key', detail: `${how} on [${scan.screens.join(', ') || 'no screen'}] -> [${after.screens.join(', ') || '-'}]`, modeBefore: before.mode, modeAfter: after.mode });
        continue;
      }
      break;
    }
    break; // unexpected mode: fall back below
  }
  let final = await state();
  if (!((final.mode === 'playing' || final.mode === 'cutscene') && final.missionId === target)) {
    if (final.missionId !== target || final.mode !== 'briefing') await api('mission-select', `game.loadMission('${target}')`, `(() => { window.__GAME__.loadMission('${target}'); })()`);
    await api('deploy', 'game.startMission()', '(() => { window.__GAME__.startMission(); })()');
    final = await state();
  }
  const count = (via) => steps.filter((s) => s.via === via).length;
  return {
    target, steps, shots, warnings,
    path: count('api') === 0 ? 'dom' : count('dom') > 0 ? 'mixed' : 'api',
    finalMode: final.mode, finalMission: final.missionId,
    reachedPlaying: (final.mode === 'playing' || final.mode === 'cutscene') && final.missionId === target,
  };
}

// ---------------------------------------------------------------- per mission
async function testMission(page, id) {
  const result = { id, title: null, ok: false, failures: [], warnings: [], errors: [], screenshot: null, timings: {} };
  const t0 = Date.now();
  const load = await page.evaluate(async (missionId) => {
    const game = window.__GAME__, E = window.__E2E__;
    const out = {};
    try {
      game.state.debug.god = true;
      E.reset();
      const t = performance.now();
      game.loadMission(missionId);
      out.modeAfterLoad = game.state.mode;
      game.startMission();
      out.loadMs = Math.round(performance.now() - t);
      out.modeAfterStart = game.state.mode;
      game.state.debug.god = true;
      const f = await E.frames(1, 20000); // first frame includes level build + shader compiles
      out.firstFrameMs = Math.round(f.ms);
      out.firstFrameOk = f.ok;
      if (game.state.mode === 'cutscene') out.cutscene = await E.leaveCutscene(20000);
      out.title = game.ctx.mission?.title ?? null;
      out.missionId = game.state.missionId;
      out.objectivesAtStart = (game.state.objectives || []).length;
    } catch (e) { out.error = String((e && e.stack) || e).split('\n').slice(0, 4).join(' | '); }
    return out;
  }, id);
  result.title = load.title;
  result.timings.loadMs = load.loadMs ?? null;
  result.timings.firstFrameMs = load.firstFrameMs ?? null;
  if (load.error) result.failures.push(`load/start threw: ${load.error}`);
  if (load.missionId && load.missionId !== id) result.failures.push(`state.missionId is ${load.missionId}, expected ${id}`);
  if (load.firstFrameOk === false) result.failures.push(`no frame rendered within ${load.firstFrameMs} ms after start`);
  if (load.modeAfterStart && !['playing', 'cutscene'].includes(load.modeAfterStart)) result.failures.push(`mode after startMission() is "${load.modeAfterStart}"`);
  if (load.cutscene) {
    result.timings.cutsceneMs = load.cutscene.ms;
    if (load.cutscene.mode === 'cutscene') result.failures.push(`still in cutscene after ${load.cutscene.ms} ms (${load.cutscene.skips} skip attempts)`);
    else if (load.cutscene.skips) result.warnings.push(`intro cinematic skipped via cameraFx.skipCinematic() after ${load.cutscene.ms} ms`);
  }

  let drive = null;
  if (!load.error) {
    try {
      drive = await page.evaluate(driveMission, { script, chunkTicks: quick ? 20 : 15, frameTimeoutMs: 8000, nonFiniteSrc });
    } catch (e) {
      result.failures.push(`drive threw: ${String(e.message).split('\n')[0]}`);
    }
  }
  if (drive) {
    result.timings.driveMs = drive.driveMs;
    result.tick = drive.tick;
    result.pos = drive.pos;
    result.mode = drive.mode;
    result.objectives = drive.objectives;
    result.observations = drive.observations;
    result.events = drive.events;
    result.render = { callsMax: drive.callsMax, lastFrame: drive.lastFrame, fps: drive.fps, framesRendered: drive.framesRendered, frameStalls: drive.frameStalls };
    const F = result.failures, W = strict ? result.failures : result.warnings;
    if (!(drive.tick.after > drive.tick.before)) F.push(`sim tick did not advance (${drive.tick.before} -> ${drive.tick.after})`);
    if (!drive.posFinite) F.push(`player position not finite: ${JSON.stringify(drive.pos)}`);
    if (drive.nonFinite.length) F.push(`non-finite numbers in state: ${drive.nonFinite.slice(0, 6).join(', ')}`);
    if (!drive.objectives.length) F.push('state.objectives is empty');
    if (drive.callsMax == null) result.warnings.push('draw calls not measurable (ctx.gfx.render/renderer.info missing)');
    else if (drive.callsMax >= maxCalls) F.push(`draw calls ${drive.callsMax} >= budget ${maxCalls}`);
    if (drive.framesRendered === 0) F.push('no frames rendered while driving');
    else if (drive.frameStalls) result.warnings.push(`${drive.frameStalls} frame wait(s) timed out`);
    const o = drive.observations;
    if (drive.endedEarly) W.push(`mission left play at ${drive.endedEarly.atSec}s: mode ${drive.endedEarly.mode}${drive.endedEarly.reason ? ` (${drive.endedEarly.reason})` : ''}`);
    if (drive.resumed) result.warnings.push(`game paused itself ${drive.resumed}x during input (pointer lock?) — resumed`);
    if (o.moved < 0.5) W.push(`player barely moved (${o.moved} m) with forward/strafe held`);
    if (!o.playerShots) W.push('no player shots fired (fire held + tapped)');
    if (!o.reloads) W.push('no reload started (reload tapped twice)');
    if (!o.grenades) W.push('no frag thrown (frag held 0.25 s)');
    if (o.maxAds < 0.5) W.push(`ADS never reached 0.5 (max ${o.maxAds})`);
    if (!o.yawDelta) W.push('injected look did not change yaw');
  }
  try {
    const file = `${id}.png`;
    await page.screenshot({ path: path.join(outDir, file) });
    result.screenshot = file;
  } catch (e) { result.failures.push(`screenshot failed: ${e.message}`); }
  result.rendererInfo = await page.evaluate(() => window.__E2E__.rendererInfo()).catch(() => null);
  result.timings.totalMs = Date.now() - t0;
  return result;
}

// ---------------------------------------------------------------- sessions
async function runSession(batch, withFrontend) {
  const sessionStart = Date.now();
  await withBrowser(async (page, shotErrors) => {
    const entries = shotErrors.slice().map((s) => ({ ...L.parseShotEntry(s), phase: 'boot' }));
    let phase = 'boot';
    page.on('console', (m) => {
      const type = m.type();
      if (type !== 'error' && type !== 'warning') return;
      const url = m.location()?.url || '';
      let text = m.text();
      if (/Failed to load resource/.test(text) && url) text += ` (${url})`;
      entries.push({ phase, type, text, url });
    });
    page.on('pageerror', (e) => entries.push({ phase, type: 'pageerror', text: String(e?.stack || e?.message || e).split('\n').slice(0, 3).join(' | ') }));
    page.on('requestfailed', (rq) => entries.push({ phase, type: 'requestfailed', text: `${rq.url()} ${rq.failure()?.errorText || ''}`, url: rq.url() }));

    const bootMs = await page.evaluate(() => Math.round(performance.now()));
    const probe = await page.evaluate(installProbe);
    const bootPart = partition(entries.filter((e) => e.phase === 'boot'));
    if (report.boot.ms == null) report.boot.ms = bootMs;
    report.boot.errors.push(...bootPart.errors);
    report.boot.warnings.push(...bootPart.warnings);
    report.boot.ignored += bootPart.ignored;
    if (!probe.ok) {
      report.failures.push(`boot failed: ${probe.reason}`);
      for (const id of batch) report.missions.push({ id, ok: false, failures: [`boot failed: ${probe.reason}`], warnings: [], errors: bootPart.errors });
      return;
    }
    report.env.gl = probe.gl;
    report.env.userAgent = await page.evaluate(() => navigator.userAgent);
    if (!probe.hooked) report.failures.push('could not hook ctx.gfx.render for draw-call measurement');
    log(`session: ${batch.join(', ')} (boot ${bootMs} ms, ${probe.gl})`);

    if (withFrontend) {
      phase = 'frontend';
      let fe;
      try { fe = await L.withTimeout(frontendFlow(page, batch[0]), 45000, 'front-end flow'); } catch (e) { fe = { target: batch[0], steps: [], shots: [], warnings: [], error: String(e.message) }; }
      const part = partition(entries.filter((e) => e.phase === 'frontend'));
      fe.errors = [...(fe.error ? [fe.error] : []), ...part.errors];
      fe.warnings = [...fe.warnings, ...part.warnings];
      fe.ok = !!fe.reachedPlaying && fe.errors.length === 0;
      report.frontend = fe;
      log(`front-end flow: ${fe.ok ? 'ok' : 'FAILED'} via ${fe.path} -> ${fe.finalMode}/${fe.finalMission}`);
      for (const s of fe.steps) log(`   ${s.phase.padEnd(16)} ${s.via.padEnd(9)} ${s.detail}  [${s.modeBefore} -> ${s.modeAfter}]`);
    }

    for (const id of batch) {
      if (Date.now() - sessionStart > sessionTimeoutMs) {
        report.missions.push({ id, ok: false, failures: ['not run: browser session time budget exhausted (raise --session-timeout or lower --batch)'], warnings: [], errors: [] });
        continue;
      }
      phase = id;
      let res;
      try { res = await L.withTimeout(testMission(page, id), 90000, `mission ${id}`); } catch (e) {
        res = { id, ok: false, failures: [String(e.message)], warnings: [], errors: [] };
      }
      const part = partition(entries.filter((e) => e.phase === id));
      res.errors = part.errors;
      res.warnings.push(...part.warnings.map((w) => `console ${w}`));
      if (part.errors.length) res.failures.push(`${part.errors.length} console/page error(s)`);
      res.ok = res.failures.length === 0;
      report.missions.push(res);
      log(`${res.ok ? 'PASS' : 'FAIL'} ${id}${res.failures.length ? ' — ' + res.failures.join('; ') : ''}`);
    }
  }, { width, height });
}

const batches = L.chunk(missions, batchSize);
let bootBroken = null;
for (let i = 0; i < batches.length; i++) {
  const recorded = report.missions.length;
  if (bootBroken) {
    for (const id of batches[i]) report.missions.push({ id, ok: false, failures: [`not run: ${bootBroken}`], warnings: [], errors: [] });
    continue;
  }
  try {
    await runSession(batches[i], i === 0 && !args['no-frontend']);
  } catch (e) {
    // withBrowser throws before our callback when the page never boots (module graph broken).
    const msg = String(e.message || e).split('\n')[0];
    const diagnosis = await L.diagnoseBoot();
    bootBroken = /waitForFunction|__GAME__/.test(msg) ? 'game never booted (window.__GAME__ missing)' : `browser session crashed: ${msg}`;
    report.failures.push(bootBroken, ...diagnosis.map((d) => `boot diagnosis: ${d}`));
    report.boot.errors.push(...diagnosis);
    const seen = new Set(report.missions.slice(recorded).map((m) => m.id));
    for (const id of batches[i]) if (!seen.has(id)) report.missions.push({ id, ok: false, failures: [bootBroken], warnings: [], errors: [] });
    log(`${bootBroken}${diagnosis.length ? '\n  ' + diagnosis.join('\n  ') : ''}`);
  }
}

// ---------------------------------------------------------------- report
if (report.boot.errors.length) report.failures.push(`${report.boot.errors.length} console/page error(s) during boot`);
if (report.frontend && !report.frontend.ok) report.failures.push(`front-end flow failed (${report.frontend.finalMode}/${report.frontend.finalMission}${report.frontend.errors?.length ? `, ${report.frontend.errors.length} error(s)` : ''})`);
const passed = report.missions.filter((m) => m.ok).length;
report.durationMs = Date.now() - started;
report.summary = { total: missions.length, passed, failed: missions.length - passed, ok: passed === missions.length && report.failures.length === 0 };
L.writeJson(path.join(outDir, 'report.json'), report);
fs.writeFileSync(path.join(outDir, 'index.html'), L.renderContactSheet(report));

console.log('\n' + L.formatTable(report.missions.map((m) => ({
  mission: m.id, result: m.ok ? 'PASS' : 'FAIL',
  ticks: m.tick ? m.tick.after - m.tick.before : null,
  calls: m.render?.callsMax, fps: m.render?.fps, load: m.timings?.loadMs, first: m.timings?.firstFrameMs,
  moved: m.observations?.moved, shots: m.observations?.playerShots, errors: (m.errors || []).length, warns: (m.warnings || []).length,
})), [
  { key: 'mission', label: 'mission', align: 'left' }, { key: 'result', label: 'result', align: 'left' }, { key: 'ticks', label: 'ticks' },
  { key: 'calls', label: 'calls' }, { key: 'fps', label: 'fps' }, { key: 'load', label: 'load ms' }, { key: 'first', label: '1st frame ms' },
  { key: 'moved', label: 'moved m' }, { key: 'shots', label: 'shots' }, { key: 'errors', label: 'errors' }, { key: 'warns', label: 'warns' },
]));
for (const m of report.missions) for (const w of m.warnings || []) console.log(`  warn ${m.id}: ${w}`);
for (const m of report.missions) for (const e of m.errors || []) console.log(`  ERROR ${m.id}: ${e}`);
for (const f of report.failures) console.log(`  FAIL: ${f}`);
console.log(`\n${report.summary.ok ? 'E2E PASS' : 'E2E FAIL'}: ${passed}/${missions.length} missions in ${(report.durationMs / 1000).toFixed(1)} s — ${path.relative(process.cwd(), path.join(outDir, 'index.html'))}`);
process.exit(report.summary.ok ? 0 : 1);
