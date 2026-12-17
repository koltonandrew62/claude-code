// Determinism replay tool (headless, no browser).
//
//   node tools/replay.mjs record --mission m01_silent_tide --ticks 1800 --out .shots/replay.json
//        [--seed 1337] [--bot-seed 7] [--every 30]
//     Plays the mission with a scripted bot (walk toward objectives, look around, strafe,
//     jump, fire bursts, reload, restart on death) and saves every input op per tick plus
//     the recording run's state hashes (checks) to a JSON replay.
//
//   node tools/replay.mjs verify .shots/replay.json [--ticks N] [--runs 2] [--strict] [--json]
//     Plays the replay `runs` times in fresh headless games and compares the state hash
//     and event stream every tick (plus a full-state hash every 30 ticks). On divergence
//     prints the first divergent tick and the diffState paths. Exit 1 on divergence.
//     A mismatch against the hashes stored at record time is a warning (the sim may have
//     changed since recording); --strict makes it an error too.
//
//   node tools/replay.mjs info .shots/replay.json
//
// Exit codes: 0 ok, 1 nondeterminism (or recording mismatch with --strict), 2 usage/error.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashState } from '../src/core/state.js';
import { createRecorder, createScriptedDriver, startReplayGame, verifyReplay, validateReplay, deepHash } from '../src/core/replay.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// imported lazily so usage errors and a mid-edit module tree exit with code 2, not a crash
const loadCreateGame = async () => (await import('../src/game.js')).createGame;

function parseArgs(argv) {
  const pos = [], flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { flags[a.slice(2)] = next; i++; } else flags[a.slice(2)] = true;
    } else pos.push(a);
  }
  return { pos, flags };
}

const USAGE = `usage:
  node tools/replay.mjs record --mission <id> [--ticks 1800] [--out .shots/replay.json] [--seed 1337] [--bot-seed 7] [--every 30]
  node tools/replay.mjs verify <replay.json> [--ticks N] [--runs 2] [--strict] [--json]
  node tools/replay.mjs info <replay.json>`;

/** Record a scripted-bot run. Returns the replay object (also used by tests). */
export async function recordScripted({ missionId, ticks = 1800, seed = 1337, botSeed = 7, every = 30 } = {}) {
  const createGame = await loadCreateGame();
  const { game, digest } = await startReplayGame(createGame, { seed, missionId });
  const rec = createRecorder(game.input, { game, meta: { tool: 'tools/replay.mjs record', driver: 'scripted', botSeed } });
  const drive = createScriptedDriver({ seed: botSeed });
  const hashes = [];
  const modes = {};
  for (let f = 0; f < ticks; f++) {
    drive(game, rec, f);
    game.step(1);
    if ((f + 1) % every === 0 || f === ticks - 1) hashes.push([f, hashState(game.state)]);
    modes[game.state.mode] = (modes[game.state.mode] || 0) + 1;
  }
  const s = game.state;
  const replay = rec.export({
    checks: { every, length: ticks, hashes, final: hashState(s), deep: deepHash(s), events: digest.hash },
    meta: {
      summary: {
        simTick: s.time.tick, mode: s.mode, step: s.mission.stepIndex, hp: Math.round(s.player.hp),
        pos: [s.player.pos.x, s.player.pos.y, s.player.pos.z].map((v) => +v.toFixed(2)),
        kills: s.stats.kills, shotsFired: s.stats.shotsFired, deaths: s.stats.deaths, events: digest.count, modes,
      },
    },
  });
  return replay;
}

function fmtDivergence(d) {
  const lines = [`FAIL first divergent tick ${d.tick}${d.simTick != null ? ` (state.time.tick ${d.simTick})` : ""} — ${d.kind} differs (run A vs run ${String.fromCharCode(65 + d.run)})`,
    `     hash A ${d.hashA}  hash B ${d.hashB}`];
  if (d.pathCount) {
    lines.push(`     diffState paths (${d.pathCount}${d.pathCount > d.paths.length ? `, first ${d.paths.length}` : ''}):`);
    for (const p of d.paths) lines.push(`       ${p}`);
    for (const s of d.sample) lines.push(`       ${s.path}: ${JSON.stringify(s.a)} vs ${JSON.stringify(s.b)}`);
  } else if (!d.reproduced) {
    lines.push('     re-running to that tick did NOT diverge: nondeterminism is intermittent (Math.random? wall clock? module-level state?)');
  } else {
    lines.push('     states are equal at that tick; only the event stream differs (check event payloads)');
  }
  return lines.join('\n');
}

async function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  const cmd = pos[0];
  if (cmd === 'record') {
    const missionId = flags.mission || 'm01_silent_tide';
    const ticks = Number(flags.ticks || 1800);
    const out = path.resolve(root, flags.out || '.shots/replay.json');
    const t0 = performance.now();
    const replay = await recordScripted({ missionId, ticks, seed: Number(flags.seed ?? 1337), botSeed: Number(flags['bot-seed'] ?? 7), every: Number(flags.every || 30) });
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(replay));
    const ops = replay.ticks.reduce((n, e) => n + e.ops.length, 0);
    console.log(`recorded ${missionId} seed ${replay.seed}: ${ticks} ticks, ${ops} input ops in ${replay.ticks.length} ticks, ` +
      `final hash ${replay.checks.final} (${Math.round(performance.now() - t0)} ms)`);
    console.log(`summary ${JSON.stringify(replay.meta.summary)}`);
    console.log(`wrote ${path.relative(process.cwd(), out)} (${(fs.statSync(out).size / 1024).toFixed(1)} KB)`);
    return 0;
  }
  if (cmd === 'verify' || cmd === 'info') {
    const file = pos[1];
    if (!file) { console.error(USAGE); return 2; }
    const replay = validateReplay(JSON.parse(fs.readFileSync(path.resolve(process.cwd(), file), 'utf8')));
    const ops = replay.ticks.reduce((n, e) => n + e.ops.length, 0);
    const head = `replay ${file}: mission ${replay.missionId} seed ${replay.seed}, ${replay.length} ticks, ${ops} ops`;
    if (cmd === 'info') {
      console.log(head);
      console.log(JSON.stringify({ meta: replay.meta, checks: replay.checks ? { every: replay.checks.every, final: replay.checks.final, samples: replay.checks.hashes.length } : null }, null, 2));
      return 0;
    }
    const report = await verifyReplay(await loadCreateGame(), replay, { ticks: flags.ticks ? Number(flags.ticks) : undefined, runs: Number(flags.runs || 2) });
    const strict = !!flags.strict;
    const recFail = report.recording && !report.recording.ok;
    const exit = !report.ok || (strict && recFail) ? 1 : 0;
    if (flags.json) { console.log(JSON.stringify({ ...report, exit }, null, 2)); return exit; }
    console.log(head);
    report.runs.forEach((r, i) => console.log(`  run ${String.fromCharCode(65 + i)}: hash ${r.hash}  state ${r.deepHash}  events ${r.eventHash}  (${r.ms} ms)`));
    if (report.ok) console.log(`OK  ${report.ticks} ticks (sim tick ${report.simTick}) identical across ${report.runs.length} runs: per-tick hash, event stream (${report.eventCount} events), full state`);
    else console.log(fmtDivergence(report.divergence));
    if (!report.rngConsumed) console.log('note: no sim system consumed ctx.rng in this run — the seed cannot have influenced it');
    if (report.recording) {
      if (report.recording.ok) console.log(`recording: matches the ${report.recording.compared} hashes stored at record time`);
      else console.log(`${strict ? 'FAIL' : 'WARN'} recording: differs from record-time hash at tick ${report.recording.tick} ` +
        `(expected ${report.recording.expected}, got ${report.recording.actual}) — sim code changed since recording, or cross-process nondeterminism`);
    }
    return exit;
  }
  console.error(USAGE);
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().then((code) => process.exit(code), (err) => { console.error(err?.stack || String(err)); process.exit(2); });
}
