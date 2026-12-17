# Black Meridian

An original first-person military shooter campaign that runs in the browser
(three.js, plain ES modules, no build step). Twelve story missions across six maps,
fully voiced-by-synthesis radio dialogue with subtitles, procedural graphics and audio.

## Play

```bash
cd game
npm install
npm run dev
```

Open http://127.0.0.1:5173/ and click to capture the mouse.

| Action | Keys |
|---|---|
| Move / sprint / crouch / jump | WASD, Shift, C or Ctrl, Space |
| Fire / aim | Left / right mouse |
| Reload / interact | R / hold F |
| Switch weapon | 1, 2, mouse wheel, X |
| Frag / flashbang / melee | G / Q / V |
| Objectives / pause / debug overlay | Tab / Esc / F3 |

## Project layout

```
src/core      loop, state store + tracker, events, input, rng, persistence   (engine)
src/game.js   system assembly, mission loading, checkpoints, debug API
src/player    movement and health           src/physics  collision world
src/weapons   guns, grenades, explosives    src/ai       enemy perception, nav, tactics
src/mission   mission director (actions/conditions) driving src/story
src/story     campaign, characters, dialogue, barks, codex
src/world     level builder + six maps      src/objects  gun models, props, pickups
src/render    renderer/post, environment, materials, VFX
src/motion    first-person animation, soldier rigs, camera + cinematics
src/audio     procedural sound + voice      src/ui       HUD, menus, settings, captions
src/settings  settings schema/service       src/net      backend client, achievements, telemetry
src/debug     F3 state inspector            server/      optional backend (saves, leaderboards)
```

Design docs: `docs/CONTRACTS.md` (interfaces), `docs/STYLE_GUIDE.md` (quality bar),
`docs/STORY_OUTLINE.md` and `docs/STORY_BIBLE.md` (story), `docs/TESTING.md` (test loop).

## Testing loop

- `npm test`: fast headless unit and simulation tests (every mission loads and runs,
  story markers exist, determinism hash checks).
- `node tools/bot-playtest.mjs --missions all`: a bot plays each mission headless and
  reports soft-locks, stuck points and step timings.
- `npm run test:e2e`: drives the real game in Chromium and writes a contact sheet.
- `node tools/shot.mjs --mission m01_silent_tide --marker dock_gate`: a screenshot.
- In game, F3 opens the state inspector (hash, event log, tracker timeline, cheats).

## Backend (optional)

`node server/index.mjs --port 8787`, then open the game with `?backend=http://127.0.0.1:8787`
for cloud saves and leaderboards. Without it everything works offline.

## Unreal Engine path

`../unreal/` holds a port kit: the campaign exported as Unreal DataTables, a C++ mission
and dialogue module, blockout scripts, and a setup guide built around Epic's Lyra sample.
