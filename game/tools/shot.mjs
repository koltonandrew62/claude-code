// Screenshot tool for visual work. Only one browser runs at a time (file lock),
// because many agents share a 4-core machine.
//
// node tools/shot.mjs [--mission m01_silent_tide] [--marker dock_gate | --pos x,y,z]
//   [--yaw deg] [--pitch deg] [--ticks 30] [--wait 1500] [--quality high]
//   [--width 1280] [--height 720] [--out .shots/shot.png] [--menu] [--keep-intro] [--eval "js using game"]
// The mission intro cinematic is skipped automatically unless --keep-intro is given.
// Prints console errors and a JSON summary of the game state.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { startServer } from './serve.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, arr) => {
  if (a.startsWith('--')) acc.push([a.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true]);
  return acc;
}, []));

const lockDir = path.join(root, '.locks', 'browser');
async function lock() {
  fs.mkdirSync(path.dirname(lockDir), { recursive: true });
  for (let i = 0; ; i++) {
    try { fs.mkdirSync(lockDir); return; } catch {
      try { if (Date.now() - fs.statSync(lockDir).mtimeMs > 90000) fs.rmSync(lockDir, { recursive: true, force: true }); } catch {}
      if (i % 20 === 0) console.error('[shot] waiting for browser lock…');
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}
const unlock = () => { try { fs.rmSync(lockDir, { recursive: true, force: true }); } catch {} };

export async function withBrowser(fn, { width = 1280, height = 720 } = {}) {
  await lock();
  process.on('exit', unlock);
  // heartbeat: a long run keeps its lock; only a crashed run's lock goes stale
  const beat = setInterval(() => { try { const t = new Date(); fs.utimesSync(lockDir, t, t); } catch {} }, 15000);
  beat.unref?.();
  const server = await startServer(0);
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
  try {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    const errors = [];
    page.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !m.text().includes('GL Driver Message')) errors.push(`[${m.type()}] ${m.text()}`); });
    page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(() => window.__GAME__ || document.getElementById('boot-status')?.textContent.startsWith('Failed'), null, { timeout: 60000 });
    return await fn(page, errors);
  } finally {
    clearInterval(beat);
    await browser.close();
    server.close();
    unlock();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const width = Number(args.width || 1280), height = Number(args.height || 720);
  const out = path.resolve(root, args.out || '.shots/shot.png');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const result = await withBrowser(async (page, errors) => {
    await page.evaluate((a) => {
      const game = window.__GAME__;
      if (!game) return;
      if (a.quality) game.ctx.services.settings.set('quality', a.quality);
      if (!a.menu) {
        game.loadMission(a.mission || game.campaign.missions[0].id);
        game.startMission();
        game.state.debug.god = true;
      }
    }, args);
    // the mission intro cinematic plays in real time; skip it unless --keep-intro
    if (!args.menu && !args['keep-intro']) {
      // software GL runs at a few fps, so keep asking until the game is back in 'playing'
      for (let i = 0; i < 40; i++) {
        await page.waitForTimeout(500);
        const mode = await page.evaluate(() => {
          const g = window.__GAME__;
          if (g?.state.mode !== 'playing') g?.ctx.services.cameraFx?.skipCinematic?.();
          return g?.state.mode;
        });
        if (mode === 'playing' && i >= 2) break;
      }
      await page.waitForTimeout(400);
    }
    const summary = await page.evaluate(async (a) => {
      const game = window.__GAME__;
      if (!game) return { error: document.getElementById('boot-status')?.textContent };
      if (!a.menu) {
        const p = game.state.player;
        if (a.marker) { const m = game.ctx.services.level.marker(a.marker); if (m) { p.pos = { x: m.x, y: m.y || 0, z: m.z }; p.yaw = m.yaw || 0; } }
        if (a.pos) { const [x, y, z] = String(a.pos).split(',').map(Number); p.pos = { x, y, z }; }
        p.prevPos = { ...p.pos };
        if (a.yaw !== undefined) p.yaw = Number(a.yaw) * Math.PI / 180;
        if (a.pitch !== undefined) p.pitch = Number(a.pitch) * Math.PI / 180;
        game.step(Number(a.ticks || 30));
      }
      if (a.eval) await (new Function('game', `return (async () => { ${a.eval} })()`))(game);
      return { mode: game.state.mode, mission: game.state.missionId, pos: game.state.player.pos, enemies: game.state.enemies.length, objectives: game.state.objectives.map((o) => o.text), fps: game.loop.stats.fps };
    }, args);
    await page.waitForTimeout(Number(args.wait || 1500));
    summary.fps = await page.evaluate(() => window.__GAME__?.loop.stats.fps);
    await page.screenshot({ path: out });
    return { summary, errors: errors.slice(0, 30) };
  }, { width, height });
  console.log(JSON.stringify({ out, ...result }, null, 2));
}
