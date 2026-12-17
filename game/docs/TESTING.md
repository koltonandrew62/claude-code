# Black Meridian — Testing loop

The simulation is a pure function of **(seed, state, input)** running at a fixed 60 Hz.
Everything below builds on that: headless tests step the sim directly, replays record
input and play it back, and the tracker/hash make any two runs comparable.

| Want to… | Run | Time |
|---|---|---|
| Check everything still works | `npm test` | seconds |
| Prove a run is deterministic | `node tools/replay.mjs record …` then `verify …` | ~1 s |
| Find soft-locks / stuck points | `node tools/bot-playtest.mjs --missions all` | minutes |
| Check the real browser build | `npm run test:e2e` | minutes |
| Look at a scene | `node tools/shot.mjs --mission … --marker …` | ~20 s |
| Inspect a live session | press **F3** in game | — |

## 1. `npm test` (headless unit + simulation)

`node --test tests/*.test.js`. No browser, no DOM, no three.js. Keep the whole run fast.

- `tests/core.test.js` — engine contracts: event bus (ring-buffer history, `since`, `once`,
  wildcard, isolated listener errors), rng (seed streams, `getState/setState`), state
  (`snapshot/restore/diffState/hashState`, `StateTracker`), input (per-tick edges for
  `setVirtual`/`tapVirtual`, physical keys through a fake DOM, `setBindings/keyFor`), loop
  (accumulator, alpha, `maxSubSteps`, dropped ticks, 0.25 s clamp).
- `tests/sim.test.js` — game API: all 12 missions load and run 5 s (state stays plain JSON,
  no listener throws), story markers/spawn groups/interactables exist, mode transitions,
  checkpoint save → mutate → `restartFromCheckpoint` restores the hash, state + rng fully
  determine the continuation, `pause()/resume()` and the pause action, death → `dead` →
  restart → `playing`, settings persist in state and across mission loads/restarts.
- `tests/replay.test.js` — recorder, replay playback equals the recording tick for tick,
  same replay → same hash, divergence pinpointing, different seed → different run.
- Owners' suites: `weapons`, `throwables`, `interactables`, `ai`, `player`, `physics`,
  `mission`, `settings`, `net`, `bot`, `server` (`tests/<name>.test.js`).

Run one file: `node --test tests/sim.test.js`; one test: `node --test --test-name-pattern "checkpoint" tests/`.

Result markers:
- `# SKIP game.js not importable (a module is mid-edit)` — during swarm work a file can be
  briefly missing. Set `BM_STRICT=1` to turn that into a failure (use it for release gates).
- `# SKIP no sim system consumes ctx.rng yet` — the seed test needs a sim module that uses rng.
- `# TODO INTEGRATION: …` — a known integrator-side gap; the test runs and reports but does
  not fail the suite. It turns into a normal pass once fixed.

### Writing a sim test
```js
import { createGame } from '../src/game.js';
const game = await createGame({ headless: true, seed: 7 });
game.loadMission('m01_silent_tide'); game.startMission();     // mode 'playing'
game.input.setVirtual('forward', true);                         // hold
game.input.tapVirtual('reload');                                // press+release next tick
game.input.injectLook(120, 0);                                  // mouse pixels
game.step(60);                                                  // 1 s, synchronous
game.hash();  game.snapshot();  game.tracker.export();  game.events.since(0, 'hit');
game.ctx.services.ai.spawnGroup('gate', { count: 2 });          // services per CONTRACTS
```
Assert against **contracts** (CONTRACTS.md fields, events, services), not stub numbers.
Input edges latch until the next `step()`: an action set between ticks is `pressed()` for
exactly one tick. Steps only advance `state.time.tick` in `playing`/`cutscene`.

### Determinism rules for sim code
- Randomness only from `ctx.rng`. No `Math.random()`, `Date.now()`, `performance.now()` in sim.
- All persistent sim data in `ctx.state` (plain JSON: no Maps/Sets/classes/functions/NaN).
  Caches are rebuilt in `onMissionLoad` / `onCheckpointRestore`; no module-level mutable state.
- Iterate arrays in a stable order; allocate ids with `allocId(state)`.
- Event payloads are plain JSON (the replay verifier digests every event).

## 2. Replays: record and verify

```bash
node tools/replay.mjs record --mission m01_silent_tide --ticks 1800 --out .shots/replay.json
     [--seed 1337] [--bot-seed 7] [--every 30]
node tools/replay.mjs verify .shots/replay.json [--ticks N] [--runs 2] [--strict] [--json]
node tools/replay.mjs info   .shots/replay.json
```
`record` plays with a scripted bot (walks toward the active objective, looks around,
strafes, sprints, crouches, jumps, fires bursts, reloads, swaps, restarts on death) and
saves every input op plus the recording run's hash every 30 ticks.
`verify` plays the replay in fresh headless games and compares, **every tick**, the
`hashState` and a digest of the event stream, plus a full-state hash every 30 ticks. On a
mismatch it re-runs two games in lockstep and prints the **first divergent tick** and the
`diffState` paths with both values:
```
FAIL first divergent tick 699 (state.time.tick 700) — full state differs (run A vs run B)
     diffState paths (1):
       enemies.3.alert: 0.41 vs 0.67
```
Exit codes: 0 deterministic, 1 divergence, 2 usage/error. A mismatch with the hashes stored
at record time is only a WARN (sim code changed since recording) unless `--strict`.
"note: no sim system consumed ctx.rng" means the seed could not have mattered.

Replay format (`src/core/replay.js`), plain JSON:
`{format:'black-meridian-replay', version:1, seed, missionId, settings, length,
ticks:[{t, ops:[…]}], checks?, meta}`. `t` = update ticks since recording began (the loop's
update count, which also runs while paused/dead). Ops: `['v',action,1|0]` setVirtual,
`['t',action]` tapVirtual, `['l',dx,dy]` injectLook, `['c']` clearVirtual,
`['s',key,value]` settings.set, `['g',name,…args]` game API (startMission, pause, resume,
saveCheckpoint, restartFromCheckpoint, completeMission, failMission, setMode).

API for tools and tests:
```js
import { createRecorder, runReplay, verifyReplay, startReplayGame } from '../src/core/replay.js';
const { game } = await startReplayGame(createGame, { seed: 1, missionId: 'm01_silent_tide' });
const rec = createRecorder(game.input, { game });   // forwards to input and logs per tick
rec.setVirtual('forward', true); rec.tap('reload'); rec.injectLook(40, 0); rec.command('pause');
game.step(1);
const replay = rec.export();
const run = await runReplay(createGame, replay);    // {hash, hashes[], timeline, finalState, eventHash, …}
const report = await verifyReplay(createGame, replay); // {ok, divergence:{tick, paths}, recording}
```

## 3. Bot playtest (`tools/bot-playtest.mjs`, B3)

```bash
node tools/bot-playtest.mjs --missions all [--god] [--seed 1] [--max-minutes 30] [--out .shots/playtest]
node tools/playtest-report.mjs            # renders .shots/playtest/index.html
```
Headless bot plays every mission through the virtual input layer, flags soft-locks (step
does not complete although its condition looks satisfied), stuck points and deaths, and
writes `report.json` + `summary.md` (step timeline and top-down map in the HTML report).

## 4. Browser end-to-end (`npm run test:e2e`, Q2)

```bash
npm run test:e2e                                   # all missions
node tools/e2e.mjs --missions m01_silent_tide --quick [--strict] [--no-frontend]
node tools/perf.mjs --missions m01_silent_tide --quality low,high --seconds 3
```
Boots the real game in Chromium (software GPU), walks title → briefing → deploy, drives
~10 s of input per mission and checks the sim advanced, state is finite and draw calls stay
in budget. Writes `.shots/e2e/<mission>.png`, `report.json` and a contact sheet. `perf.mjs`
samples frame/update/render times per quality preset. Both share the browser lock.

## 5. Screenshots (`tools/shot.mjs`)

```bash
node tools/shot.mjs --mission m01_silent_tide --marker dock_gate --yaw 30 --pitch -5 --out .shots/me-1.png
```
Options: `--menu`, `--ticks N`, `--wait ms`, `--pos x,y,z`, `--quality`, `--width/--height`,
`--eval "js with game in scope"` (e.g. `game.ctx.services.ai.spawnGroup('gate')`). One shared
browser lock for all agents: keep shots short and few, then open the PNG and look at it.

## 6. In-game debug overlay (F3, Q1)

F3 or backquote (the `debug` binding) toggles the inspector in every mode; tools can set
`game.state.debug.overlay = true`. Panels: performance (fps, update/render ms, draw calls),
state, trace (live `hashState`, tracker timeline and markers), events (filterable log),
cheats (`state.debug` god / infiniteAmmo / noclip, skip step, kill all, spawn, teleport),
snapshot save/restore/diff, time (slow-mo, single-step) and export (copy/download a trace).
Console: `window.__GAME__` (game) and `window.__BM_DEBUG__` (overlay API: `diff`, `trace`,
`saveSnapshot`, `restoreSnapshot`, `toggle`).

## When something breaks
1. `npm test` names the failing contract. 2. If it is nondeterminism, record a replay of the
mission and `verify` it: the first divergent tick and paths point at the system. 3. For
gameplay flow problems run the bot playtest; for visual/browser problems `test:e2e` or a shot.
4. In the browser, F3 → Export gives a trace (tracker timeline + events + snapshot) to attach.
