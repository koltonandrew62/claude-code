# Black Meridian — Engineering Contracts

Source of truth for every swarm agent. If you own a module, keep its exported
signatures exactly as written here (you may ADD exports). Never edit files you do
not own; if you need something from another module, code defensively against the
contract (optional chaining on services) and list the request under
"INTEGRATION NOTES" in your final report.

Read also: docs/STYLE_GUIDE.md (quality bar — mandatory).

## Runtime overview
- Plain ES modules, no bundler. `three@0.187.0` via import map (`three`, `three/addons/`).
  Node resolves the same specifiers from node_modules, so pure modules are testable.
- `src/game.js` (integrator-owned) builds a shared `ctx`, registers systems, runs a
  fixed 60 Hz simulation (`update`) and per-frame rendering (`frame`).
- Headless mode (`createGame({headless:true})`) runs ONLY sim systems: no DOM, no
  three.js scene, no audio. **Sim modules must never touch `document`/`window`
  and must not import view modules.** Nothing may touch DOM at module top level.
- Sim code uses `ctx.rng` (seeded) — never `Math.random()`. Views may use Math.random.
- All persistent sim data lives in `ctx.state` (plain JSON). Systems may cache derived
  data but must rebuild it in `onMissionLoad` / `onCheckpointRestore`.
- three.js 0.187 notes: `PCFSoftShadowMap` is removed (use `PCFShadowMap` or VSM);
  post-processing from `three/addons/postprocessing/*.js` (EffectComposer, RenderPass,
  UnrealBloomPass, OutputPass, ShaderPass, SMAAPass, GTAOPass ...).

## Commands
- `npm test` — node --test over tests/*.test.js (fast, headless). Must stay green.
- `node --test tests/<file>.test.js` — run just your tests.
- `node tools/shot.mjs --mission m01_silent_tide --marker dock_gate --yaw 30 --pitch -5 --out .shots/<you>-1.png`
  — real WebGL screenshot (software GPU; ~20 fps). Shares one browser lock across all
  agents: keep each call short, take at most ~6 shots total, then LOOK at the PNG with
  the Read tool. Options: --menu, --ticks N, --wait ms, --pos x,y,z, --quality,
  --eval "js with `game` in scope" (e.g. `game.ctx.services.ai.spawnGroup('gate')`).
- Dev server for humans: `node tools/serve.mjs` -> http://127.0.0.1:5173/

## System interface
```js
// factory: export function create<Name>System() { return system }
system = {
  name: 'player',
  init(ctx) {},                         // once; register ctx.services.<x> here
  onMissionLoad(ctx, mission, level) {},// after state reset + colliders + player spawn
  onCheckpointRestore(ctx) {},          // state was replaced by a snapshot
  update(ctx, dt) {},                   // SIM only; fixed dt=1/60; only while mode==='playing'
  frame(ctx, frameDt, alpha) {},        // VIEW only; every animation frame (all modes)
  runsInCutscene: false,                // sim systems that also tick during 'cutscene'
}
```
Sim order: player, weapons, throwables, interaction, ai, mission, net, telemetry.
View order: environment, levelView, enemyView, throwablesView, pickupView, cameraFx,
viewmodel, vfx, audio, hud, captions, menus, debug; then `ctx.gfx.render(...)`.

## ctx
```js
ctx = {
  headless, state, events, rng, input, world, tracker, loop, game,
  campaign,            // CAMPAIGN (src/story/campaign.js)
  levels,              // LEVELS by id
  mission, level,      // current MissionDef / LevelDef
  services: {},        // see below
  // view only:
  THREE, canvas, uiRoot,           // uiRoot = <div id="ui"> overlay (pointer-events per child)
  gfx,                             // renderer object (G1)
  scene, camera,                   // main scene; camera rotation.order 'YXZ'
  vm: { scene, camera },           // first-person viewmodel scene/camera (fov 54), drawn after a depth clear
  materials,                       // material library (G3)
}
```

## Services (ctx.services.*) — owner in brackets
- `game` [integrator]: setMode(mode), loadMission(id), startMission(), saveCheckpoint(id),
  restartFromCheckpoint(), completeMission(), failMission(reason), pause(), resume()
- `level` [integrator]: marker(name) -> {x,y,z,yaw}|null, markersWithPrefix(prefix) -> [{name,x,y,z,yaw}]
- `settings` [S1]: get(key), set(key, value), reset(category?), schema
- `weapons` [O1]: setLoadout({primary, secondary, grenades}), giveWeapon(id), refillAmmo(), currentDef()
- `throwables` [O4]: throw(type, origin, dir, ownerId), spawnExplosion(pos, {radius, damage, source})
- `interact` [O5]: setEnabled(id, bool); `pickups` [O5]: spawn(kind, pos, opts)
- `ai` [A1]: spawnEnemy(type, pos, yaw, group) -> id, spawnGroup(group, {count, enemyType, alert}) -> ids,
  aliveCount(group?), alertAll(group?), killAll(group?)
- `mission` [A5]: currentStep(), skipStep() (debug), runActions(list)
- `audio` [A2] (view): unlock(), play(name, {position, volume}), setMood(mood), speak(speakerId, text)
- `vfx` [G4] (view): impact(point, normal, surface), explosion(pos, radius), tracer(from, to), muzzleFlash(...)
- `cameraFx` [M3] (view): addTrauma(0..1), kickFov(deg, seconds), playCinematic({shot, marker, duration}, onDone)
- `ui` [A3] (view): toast(text), showScreen(name, data)
- `backend` [B2]: online, submitRun(run), getLeaderboard(missionId, difficulty?), saveCloud(data), loadCloud()
  — HTTP client for server/ (B1) with localStorage/offline fallback; never throws.
- `achievements` [B2]: list() -> [{id, title, description, unlocked, progress?}], unlocked()
- `telemetry` [B3]: track(type, data), flush(), exportTrace()

## Backend (server/ — B1)
Zero-dependency Node server (`node server/index.mjs`, default port 8787, JSON-file storage
in server/data/). REST under /api: GET /health; POST /profile {deviceId, callsign} ->
{profileId, token}; GET/PUT /save (Bearer token) campaign progress + settings;
POST /runs {missionId, difficulty, time, kills, headshots, accuracy, deaths, hash} ->
{rank}; GET /leaderboards/:missionId?difficulty=; POST /telemetry {events:[...]} (batched);
GET /stats/:missionId (aggregates: completion rate, median time, death positions).
Client discovers the server via `?backend=http://host:port` query or
`localStorage['bm:backend']`; with none it works fully offline.
Events added: `achievement:unlocked {id, title}`, `backend:status {online}`.

## Events (ctx.events.emit(type, payload))
| type | payload | emitted by |
|---|---|---|
| mode:changed | {from, to} | game |
| mission:loaded / mission:start | {missionId} | game |
| mission:complete | {missionId, stats} | game |
| mission:failed | {missionId, reason} | game |
| checkpoint:saved / checkpoint:restored | {id} | game |
| settings:changed | {key, value} | settings |
| player:damaged | {amount, hp, fromDir:{x,y,z}|null, source} | player (A4) |
| player:died | {} | player (A4) |
| player:footstep | {surface, sprinting, crouched} | player (A4) |
| player:jump / player:land | {} / {fallSpeed} | player (A4) |
| player:stance | {stance} | player (A4) |
| weapon:fired | {weaponId, shooter:'player'|enemyId, origin, dir, hitPoint|null, ads, suppressed} | weapons (O1) / ai (A1) |
| weapon:reload:start / weapon:reload:end | {weaponId, empty} | weapons (O1) |
| weapon:switched | {weaponId} | weapons (O1) |
| weapon:empty | {weaponId} | weapons (O1) |
| weapon:melee | {hit:boolean} | weapons (O1) |
| hit | {attackerId, targetType:'world'|'enemy'|'player'|'prop', targetId, point, normal, surface, damage, headshot, weaponId} | weapons / ai / throwables |
| enemy:spawned | {id, type, group} | ai |
| enemy:damaged | {id, damage, headshot, hp} | ai |
| enemy:killed | {id, type, group, headshot, by, position, weaponId} | ai |
| enemy:alerted | {id, group} | ai |
| bark | {speaker:'enemy'|'player'|<characterId>, line, position} | ai / weapons / mission |
| grenade:thrown | {type, owner} | throwables |
| grenade:bounce | {position} | throwables |
| explosion | {position, radius, damage, source} | throwables |
| flashbang | {position, intensity (for player 0..1)} | throwables |
| interact:start / interact:cancel / interact:complete | {id, kind} | interaction (O5) |
| pickup | {kind, amount, weaponId?} | interaction (O5) |
| objective:added / objective:updated / objective:completed / objective:failed | {id, text} | mission (A5) |
| dialogue | {speaker, text, duration, channel:'radio'|'local'|'cinematic'} | mission (A5) |
| caption | {text, kind:'sfx'|'music', direction:'left'|'right'|'front'|'behind'|null} | audio / mission |
| music | {mood} | mission |
| cinematic:start / cinematic:end | {shot} | cameraFx / mission |

## State (src/core/state.js — integrator-owned; fields below are contractual)
- `state.mode`: 'menu'|'briefing'|'playing'|'paused'|'cutscene'|'dead'|'debrief'|'credits'
- `state.player`: see createPlayerState(). Feet position `pos`, `prevPos` for interpolation,
  `yaw/pitch` (yaw 0 looks -Z, +yaw turns left, +pitch looks up), `eyeHeight`, `stance`,
  `sprinting`, `sliding`, `grounded`, `moveSpeed`, `ads` (0..1), `hp/maxHp`, `alive`,
  `slots[{defId, ammo, reserve}]`, `currentSlot`, `weaponState{phase,timer,phaseDuration,
  cooldown,bloom,recoil{pitch,yaw},shotIndex,lastShotTick}`, `grenades{frag,flash}`,
  `interacting{id,progress}|null`, `nearbyInteractable`.
- `state.enemies[]`: `{id, type, group, pos, prevPos, vel, yaw, aimPitch, hp, maxHp, armor,
  alive, state:'idle'|'patrol'|'alert'|'combat'|'cover'|'flank'|'search'|'dead', stance,
  weaponId, alert 0..1, anim:{move 0..1, aiming, firing, reloading, hitTick, hitDir,
  deathTick, deathKind}}` — owned by AI (A1); read by rigs, HUD, audio.
- `state.projectiles[]`, `state.props[]` (dynamic props e.g. explosive barrels) — O4.
- `state.pickups[]`, `state.interactables[]` — O5. Interactable: `{id, kind, pos, radius,
  duration, prompt, progress, done, enabled}`.
- `state.objectives[]` `{id, text, status, marker:{x,y,z}|null, timeLeft?}`, `state.mission`
  `{stepIndex, stepTime, flags, ...}` — A5.
- `state.settings` — S1 (keys below). `state.stats`, `state.progress`, `state.debug{god,
  infiniteAmmo, noclip, overlay, unlockAll}`.

## Settings keys (state.settings) — S1 owns schema; others READ these keys
gameplay: sensitivity, adsSensitivity, invertY, fov, toggleAds, toggleCrouch,
difficulty('recruit'|'regular'|'hardened'|'veteran')
graphics: quality('low'|'medium'|'high'|'ultra'), renderScale(0.5-1), shadows('off'|'low'|'high'),
antialias('off'|'fxaa'|'smaa'), bloom, filmGrain, vignette, brightness(0.7-1.4), showFps
audio: masterVolume, musicVolume, sfxVolume, dialogueVolume, voiceOver
accessibility: subtitles, subtitleSize('small'|'medium'|'large'|'xl'), subtitleBackground(0-1),
speakerNames, speakerColors, soundCaptions, colorblind('off'|'protanopia'|'deuteranopia'|'tritanopia'),
reduceMotion, cameraShake(0-1), headBob(0-1), crosshair('cross'|'dot'|'off'), hudScale(0.75-1.25)
controls: bindings (null = defaults, else {action: [codes]}) -> input.setBindings
Systems react to `settings:changed` (and read state.settings at init).

## Input (src/core/input.js — integrator-owned)
`input.isDown(a)`, `input.pressed(a)`, `input.released(a)` (per sim tick), `input.consumeLook()`
(pixels), `input.keyFor(a)` (code string for prompts, e.g. 'KeyF'), virtual layer for tests:
`setVirtual(a, down)`, `tapVirtual(a)`, `injectLook(dx, dy)`.
Actions: forward back left right jump crouch sprint fire ads reload interact weapon1 weapon2
swap frag tactical melee pause objectives debug.

## Physics / world (src/physics/world.js — A4)
`world.raycast(origin, dir, maxDist, {enemies=true, player=false, ignoreEnemyId})` ->
`{hit, distance, point, normal, type:'world'|'enemy'|'player', id, surface, headshot}`;
`world.lineOfSight(a, b)`; `world.moveCapsule(pos, radius, height, delta)` ->
`{pos, grounded, hitCeiling, hitWall}`; `world.groundHeight(x, z, fromY)`; colliders are AABBs
`{min, max, surface, id?, kind?}`; ground plane y=0 is always walkable.
Surfaces: concrete metal wood sand dirt snow grass glass water flesh asphalt tile.

## Levels (src/world/levels/<id>.js — G5a/G5b/G5c)
Default export `LevelDef`:
```js
{
  id, name, timeOfDay, // default; missions override
  bounds: {min:{x,y,z}, max:{x,y,z}},          // playable area (player is clamped)
  ground: { material: 'asphalt' },               // levelBuilder draws ground
  markers: { name: {x, y, z, yaw} },             // REQUIRED names below
  blocks: [{ min:[x,y,z], max:[x,y,z], mat:'concrete', uv?:metres, noCollide?:bool, noShadow?:bool }],
  props: [{ kind, pos:{x,y,z}, yaw, scale? }],   // kinds from src/objects/props.js
  colliders: [ {min,max,surface} ],              // optional extra invisible colliders
  interactables: [{ id, marker, kind:'hack'|'plant'|'rescue'|'use', duration, prompt }],
  pickups: [{ kind:'ammo'|'health'|'armor'|'grenades'|'weapon', marker, offset?, weaponId? }],
  lights: [{ pos:{x,y,z}, color, intensity, distance, castShadow? }], // practical lights (keep < 12)
  decorate(ctx, group, kit) {},                  // optional VIEW-ONLY custom art (no collisions)
}
```
`buildLevelColliders(level)` (pure, in levelBuilder.js) = blocks (unless noCollide) + static props
+ colliders. Walkable surfaces are tops of blocks; stairs = stacked blocks with rise <= 0.45 m.
Keep missions' critical path on/near ground level. Dynamic props (kind 'barrel_explosive')
are spawned by O4 from `level.props`.

### Required markers, spawn groups and interactables per map
Spawn group `g` = markers `sp_g_1..N` (N = count below, at least). Every map also has
`player_start` and `extract`. Markers sit at ground level unless noted; spawn markers face
the area they defend (yaw).
- **harbor** (Port Varna-Kel): zones dock_gate, container_yard, warehouse, control_room,
  crane, fuel_depot, pier; groups gate 4, yard 6, warehouse 6, control 4, crane 5, fuel 6,
  pier 8; interactables intel_laptop(control_room, hack 4), crane_charge(crane, plant 3),
  fuel_charge(fuel_depot, plant 3), boat_ignition(pier, use 2).
- **town** (Qasr Ilan): outskirts, market, radio_tower, safehouse, hotel, plaza, bridge; groups
  outskirts 4, market 6, roof 4 (elevated rooftop snipers, y > 0 on solid blocks), tower 5,
  safehouse 4, hotel 6, plaza 8, bridge 6; interactables tower_jammer(radio_tower, plant 3),
  hostage(safehouse, rescue 2), hotel_intel(hotel, hack 4), bridge_charge(bridge, plant 4).
- **refinery** (Saba Fields): checkpoint, pipeline, cracking_tower, pump_station,
  control_bunker, helipad; groups checkpoint 5, pipeline 6, tower 6, pump 6, bunker 6,
  helipad 8; interactables pump_valve(pump_station, use 3), bunker_door(control_bunker, hack 4),
  tower_charge(cracking_tower, plant 3), flare(helipad, use 1).
- **mountain** (Kharzan Pass): ridge, radar_station, bunker_entrance, barracks, comms_array,
  cable_car; groups ridge 4, radar 6, bunker 6, barracks 8, comms 6, cablecar 6;
  interactables radar_override(radar_station, hack 4), comms_upload(comms_array, hack 5),
  cable_car_lever(cable_car, use 2), bunker_charge(bunker_entrance, plant 3).
- **city** (Novagrad): metro_exit, avenue, embassy, courtyard, garage, tower_lobby; groups
  metro 4, avenue 8, embassy 6, courtyard 6, garage 6, lobby 8; interactables
  embassy_server(embassy, hack 5), ambassador(courtyard, rescue 2), garage_door(garage, use 2),
  lobby_override(tower_lobby, hack 4).
- **facility** (Site Meridian): perimeter, motor_pool, hangar, server_core, launch_control,
  silo; groups perimeter 5, motor 6, hangar 6, core 6, launch 6, silo 8, final 10;
  interactables perimeter_cut(perimeter, plant 2), core_override(server_core, hack 5),
  launch_abort(launch_control, hack 6), silo_charge(silo, plant 4).
Zone order above is the intended route from player_start to extract; each map must
support traversal both forwards and in a second mission's partial route.

## Campaign (src/story/*) — Story team
`CAMPAIGN = { title, tagline, studio, acts, prologue, epilogue, credits, characters, barks,
codex, missions }` assembled by src/story/campaign.js (integrator) from meta.js,
characters.js, barks.js, codex.js (Story lead) and missions/act1.js|act2.js|act3.js
(act writers, each exporting an array ACT1/ACT2/ACT3).

### Characters (ids are contractual)
adair (player, Sgt. Rook Adair, WARDEN-2), okoro (Capt. Ada Okoro, WARDEN-1, team lead),
brennan (SSgt. Tomas "Mule" Brennan, heavy/demo), nakamura (Cpl. Ivy "Wire" Nakamura,
signals/cyber), kade (Sgt. Jonah "Sparrow" Kade, sniper overwatch), rhee (WO Sam "Gull" Rhee,
pilot), hale (Deputy Director Marcus Hale, callsign LANTERN — the handler, secretly the
traitor), sault (Viktor Sault, MERIDIAN ACTUAL, PMC commander), farouk (Nadia Farouk,
informant, ex-Meridian logistics), weiss (Ambassador Clara Weiss), meridian_radio, enemy,
civilian. Character: `{name, callsign, role, color, voice:{pitch, rate}, bio}`.

### Missions (ids/levels fixed)
| id | title | level | timeOfDay | weather |
|---|---|---|---|---|
| m01_silent_tide | Silent Tide | harbor | night | clear |
| m02_ash_market | Ash Market | town | dusk | clear |
| m03_glass_desert | Glass Desert | refinery | day | sandstorm |
| m04_sandglass | Sandglass | refinery | dusk | clear |
| m05_white_static | White Static | mountain | day | snow |
| m06_iron_ladder | Iron Ladder | mountain | night | snow |
| m07_riptide | Riptide | harbor | night | storm |
| m08_embers | Embers | town | night | clear |
| m09_neon_rain | Neon Rain | city | night | rain |
| m10_glass_tower | Glass Tower | city | dawn | rain |
| m11_dawn_fence | Dawn Fence | facility | dawn | fog |
| m12_black_meridian | Black Meridian | facility | day | clear |
timeOfDay: 'dawn'|'day'|'dusk'|'night'. weather: 'clear'|'rain'|'storm'|'snow'|'sandstorm'|'fog'.

### MissionDef
```js
{
  id, act, title, location, dateline,           // dateline e.g. 'Day 3 — 02:14 local'
  levelId, timeOfDay, weather,
  briefing: { lines:[{speaker, text}], intel:[string], objectives:[string] },
  loadout: { primary, secondary, grenades:{frag, flash} },   // weapon ids below
  playerStart: 'player_start',
  intro: [Action],                                 // runs when the mission starts
  steps: [{
    id, objective, marker|null, optional?:false,
    timeLimit?: seconds,                           // HUD countdown; fail when it expires
    failReason?: string,
    onStart: [Action], complete: Condition, onComplete: [Action],
    failIf?: Condition,
  }],
  outro: { lines:[{speaker, text}] },              // shown/played on debrief
}
```
**Actions** (run sequentially within a list; `dialogue` and `wait` block that list
until done; lists from different steps run concurrently):
`{type:'dialogue', lines:[{speaker, text, duration?}], channel?:'radio'|'local'|'cinematic', wait?:true}`,
`{type:'wait', seconds}`, `{type:'spawn', group, count?, enemyType?, alert?}`,
`{type:'wave', group, count, interval, enemyType?}`, `{type:'objective', text}` (rewrite current),
`{type:'setFlag', flag, value}`, `{type:'checkpoint'}`, `{type:'music', mood:'stealth'|'tension'|'combat'|'action'|'somber'|'victory'|'none'}`,
`{type:'cinematic', shot:'flyIn'|'orbit'|'pan', marker, duration}`, `{type:'explosion', marker, radius?}`,
`{type:'alert', group?}`, `{type:'enableInteract', id, enabled}`, `{type:'giveAmmo'}`,
`{type:'giveWeapon', weapon}`, `{type:'caption', text}`, `{type:'shake', amount}`,
`{type:'complete'}`, `{type:'fail', reason}`.
**Conditions**: `{type:'reachMarker', marker, radius=4}`, `{type:'killAll', group?}`,
`{type:'killCount', count, group?}`, `{type:'interact', id}`, `{type:'flag', flag, value=true}`,
`{type:'timer', seconds}`, `{type:'survive', seconds}`, `{type:'dialogueDone'}`,
`{type:'all', of:[...]}`, `{type:'any', of:[...]}`.
Default dialogue duration = clamp(1.4 + 0.055 * chars, 2, 9) seconds.

### Barks (barks.js)
`BARKS = { enemy:{spotted, lost, reloading, grenade, hurt, flank, suppress, allyDown, idle, alerted, search, retreat}, player:{reload, frag, flash, kill, lowHealth}, squad:{encourage, checkpoint, lowHealth, kill} }`,
each an array of strings (8+ variants each for enemy categories).

## Weapons (O1) — ids contractual
Weapon ids: `rifle smg shotgun sniper lmg pistol`. Throwables: `frag flash`.
WeaponDef fields read by others: `id, name, slot, fireMode('auto'|'semi'|'burst'|'bolt'|'pump'),
rpm, magSize, reloadTime, reloadEmptyTime, adsTime, adsFov, scope('iron'|'reddot'|'holo'|'scope4x'|'scope8x'),
sound, recoil{vertical, horizontal, recovery}, equipTime, pellets`.
Gun models (O2): `createGunModel(defId, materials, THREE?) -> THREE.Group`, +Z = toward the
shooter, muzzle toward -Z, origin at the grip. Named child anchors: `muzzle, sight (eye
point when aiming), magazine (the detachable mag mesh/group), leftHand, rightHand, eject,
bolt (moving part, optional)`. Scale in metres.

## Enemy types (A1) — ids contractual
`rifleman smg shotgunner heavy sniper officer`; each `{hp, armor, speed, weaponId, accuracy,
reaction, ...}`. Rigs (M2) vary appearance by type (heavy = bulky + helmet visor, sniper =
ghillie hood, officer = beret/cap, smg = light kit).

## File ownership (do not edit outside your list)
| agent | files |
|---|---|
| G1 renderer/post | src/render/renderer.js, src/render/postfx*.js, src/render/quality.js |
| G2 environment | src/render/environment.js, src/render/sky.js, src/render/weather.js |
| G3 materials | src/render/materials.js, src/render/textures.js |
| G4 vfx | src/render/vfx.js, src/render/vfx/* |
| G5a levels A | src/world/levelBuilder.js, src/world/kit.js, src/world/levels/harbor.js, src/world/levels/town.js |
| G5b levels B | src/world/levels/refinery.js, src/world/levels/mountain.js |
| G5c levels C | src/world/levels/city.js, src/world/levels/facility.js |
| ST0 story lead | src/story/meta.js, characters.js, barks.js, codex.js, docs/STORY_BIBLE.md |
| ST1/ST2/ST3 | src/story/missions/act1.js / act2.js / act3.js |
| O1 weapons | src/weapons/weaponDefs.js, weaponLogic.js, weaponSystem.js, tests/weapons.test.js |
| O2 gun models | src/objects/gunModels.js, src/objects/guns/* |
| O3 props | src/objects/props.js, src/objects/propModels/* |
| O4 throwables | src/weapons/throwables.js, src/weapons/explosives.js, tests/throwables.test.js |
| O5 interactables | src/objects/interactables.js, src/objects/pickups.js, tests/interactables.test.js |
| M1 viewmodel | src/motion/viewmodel.js, src/motion/arms.js |
| M2 soldiers | src/motion/soldierRig.js, src/motion/rigAnim.js |
| M3 camera | src/motion/cameraFx.js, src/motion/cinematics.js |
| A1 AI | src/ai/*, tests/ai.test.js |
| A2 audio | src/audio/* |
| A3 UI | src/ui/hud.js, src/ui/menus.js, src/ui/ui.css, src/ui/screens/* |
| A4 player/physics | src/player/*, src/physics/*, tests/player.test.js, tests/physics.test.js |
| A5 mission | src/mission/*, tests/mission.test.js |
| Q1 debug overlay | src/debug/* |
| Q2 e2e + perf | tools/e2e.mjs, tools/perf.mjs, tests/e2e/* |
| Q3 determinism/replay | tools/replay.mjs, src/core/replay.js (new), tests/core.test.js, tests/sim.test.js, tests/replay.test.js, docs/TESTING.md |
| S1 settings model | src/settings/schema.js, src/settings/settings.js, tests/settings.test.js |
| S2 settings UI | src/ui/settingsMenu.js, src/ui/settings.css |
| S3 captions/a11y | src/ui/captions.js, src/ui/captions.css, src/settings/accessibility.js |
| U1 unreal data | unreal/Tools/**, unreal/Content/Data/** |
| U2 unreal C++ | unreal/Source/**, unreal/Config/**, unreal/BlackMeridian.uproject |
| U3 unreal guide | unreal/Scripts/**, unreal/README.md, unreal/docs/** |
| B1 backend server | server/**, tests/server.test.js |
| B2 backend client | src/net/netSystem.js, src/net/backend.js, src/net/achievements.js, src/ui/netScreens.js, src/ui/net.css, tests/net.test.js |
| B3 telemetry/bot QA | src/net/telemetry.js, tools/bot-playtest.mjs, tools/playtest-report.mjs, tests/bot.test.js |
Integrator-only: index.html, src/main.js, src/game.js, src/core/*, src/story/campaign.js,
src/world/levels.js, src/world/stubLevel.js, package.json, docs/CONTRACTS.md.
