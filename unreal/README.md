# BLACK MERIDIAN: Unreal Engine 5 port kit

This folder is a starting kit for rebuilding BLACK MERIDIAN in Unreal Engine 5 on your own
PC. The browser game in `../game` stays the design reference: its levels, missions,
dialogue, weapons and enemy tuning are exported here as DataTables, and the scripts in
`Scripts/` turn that data into blockout maps you can walk around in.

## Read this first

- **Nothing in this folder has been compiled or run inside Unreal.** It was written on a
  machine without the engine. The C++ module (`Source/`), the editor scripts (`Scripts/`)
  and the settings in this guide follow the UE 5.4 documentation, but you should expect to
  fix a few compile errors or renamed Python properties on first use. The scripts log a
  warning and keep going when a property name differs, and the places most likely to differ
  are commented `VERSION NOTE`.
- **Unreal will not make the game look AAA by itself.** It gives you a renderer that can
  (Lumen global illumination, Nanite geometry, virtual shadow maps, volumetric fog,
  MetaHumans). The look comes from three things you add by hand: photoreal assets,
  lighting/grading per mission, and animation. This guide covers where each comes from and
  roughly how long it takes.
- The web build is the faster place to iterate on design. Change missions and maps there,
  re-run the exporter, re-import.

## What is in this folder

| path | what | owner |
|---|---|---|
| `BlackMeridian.uproject`, `Config/`, `Source/BlackMeridian/` | C++ game module: `ABMMarker`, `ABMInteractable`, `UBMMissionDirectorSubsystem`, `UBMDialogueSubsystem`, DataTable row structs, Project Settings page (Game > Black Meridian) | U2 |
| `Tools/export.mjs` | Node script that converts the web game's data to DataTables | U1 |
| `Content/Data/` | Exported `DT_*.json` / `DT_*.csv` + `README.md` with the exact column schema and coordinate rules | U1 |
| `Scripts/` | Unreal Editor Python: `import_datatables.py`, `build_blockout.py`, lighting presets | U3 |
| `docs/ART_DIRECTION.md` | Per-mission lighting, fog, grade and weather | U3 |
| `docs/ASSET_PLAN.md` | Asset categories per map and where to source them | U3 |
| `docs/ANIMATION_PLAN.md` | Lyra animation set, motion matching, mocap sources | U3 |

## Requirements

| | minimum that is pleasant to work with |
|---|---|
| OS | Windows 10 or 11, 64-bit |
| GPU | RTX 2070-class (8 GB VRAM) or better. Lumen and Nanite run on less, but the editor with photoreal assets wants 8 GB+. RTX 3070 / 4070 or better is comfortable. |
| RAM | 32 GB (16 GB works for blockout, not for Megascans-heavy maps or shader compiles) |
| Disk | ~150 GB free on an SSD: engine ~60 GB, Lyra ~15 GB, Derived Data Cache 20-40 GB, assets the rest |
| Engine | Unreal Engine 5.4 or newer, installed from the Epic Games Launcher. Tick "Editor symbols for debugging" only if you plan to debug engine code (adds ~60 GB). |
| IDE | Visual Studio 2022 with the **Game development with C++** workload. In its optional components also tick the latest Windows 10/11 SDK, MSVC v143 build tools and the Unreal Engine installer/integration. (Rider for Unreal is a good alternative.) |
| Other | Node.js 22 (to run the exporter), Git LFS if you version the Unreal project |

## What the web build already gives you, and what is manual

| area | already provided | you do by hand |
|---|---|---|
| Level layout | Every block, prop, marker, spawn point, interactable, pickup and practical light, converted to UE space (cm, Z-up) by the exporter; `build_blockout.py` generates the maps | Art pass: replace boxes with modular kits and Megascans, add the skyline landmarks, dressing, decals |
| Missions | Steps, conditions, actions, objectives, timers, waves (DT_Missions / DT_MissionSteps / DT_MissionActions) and a C++ mission director that interprets them | A `UBMMissionHooks` Blueprint that does the engine-specific parts: spawning enemy pawns, music, camera shakes, cinematics |
| Dialogue | Every line with speaker, channel, timing (DT_Dialogue, DT_Characters) and `UBMDialogueSubsystem` that plays them in order | A subtitles widget (below), optional voice recording |
| Weapons / enemies | Stats in DT_Weapons / DT_EnemyTypes (damage, rpm, recoil, ranges in cm) | Meshes, animations, sounds, VFX; mapping stats onto Lyra's weapon instances |
| Look | Per-mission lighting presets (`Scripts/bm_lighting.py`, `docs/ART_DIRECTION.md`) applied automatically to each blockout | Tuning by eye, weather VFX, hero lighting moments |
| Characters | Names, roles, subtitle colours, bios | MetaHumans or purchased soldier models, retargeting |
| Audio | Nothing reusable (web audio is procedural) | MetaSounds weapons, ambience beds, music |

## Path A (recommended): Lyra Starter Game + this module

Lyra is Epic's free, production-grade shooter sample. It already has a networked
first-person-capable character, weapons with recoil and spread, hit reactions, bots, a
front end, settings screens and a full animation set. Building on it skips months of
plumbing.

### A1. Install

1. Install the Epic Games Launcher, then **Unreal Engine 5.4** (or newer) from the
   Library tab.
2. Install Visual Studio 2022 with the workload listed above.
3. In the launcher, find **Lyra Starter Game** (free, by Epic) in Fab / the Unreal
   samples, click *Create Project*, choose your engine version, and create it somewhere
   with a short path (for example `D:\BM\BlackMeridianLyra`). Long paths break builds.
4. Open the project once so shaders compile (this takes 20-60 minutes the first time).
   Close the editor.

### A2. Export the game data

From the repository root:

```
node unreal/Tools/export.mjs
```

This refreshes `unreal/Content/Data/DT_*.json|csv`. Re-run it whenever the web game's
levels or missions change.

### A3. Add the BlackMeridian C++ module to Lyra

1. Copy `unreal/Source/BlackMeridian/` to `<Lyra>/Source/BlackMeridian/`.
2. In `<Lyra>/LyraStarterGame.uproject`, add to the `"Modules"` array:
   ```json
   { "Name": "BlackMeridian", "Type": "Runtime", "LoadingPhase": "Default" }
   ```
3. In `<Lyra>/Source/LyraGame.Target.cs` **and** `<Lyra>/Source/LyraEditor.Target.cs`, add
   `"BlackMeridian"` to `ExtraModuleNames` (next to `"LyraGame"`). Do the same in
   `LyraServer.Target.cs` / `LyraClient.Target.cs` if you build those.
4. Lyra's own module (`LyraGame`) is the project's primary game module. If
   `Source/BlackMeridian/Private/BlackMeridian.cpp` uses `IMPLEMENT_PRIMARY_GAME_MODULE`,
   change it to `IMPLEMENT_MODULE(FDefaultGameModuleImpl, BlackMeridian)`, otherwise
   packaged (monolithic) builds fail with duplicate symbols.
5. If `BlackMeridian.Build.cs` lists modules Lyra does not enable, enable the matching
   plugin (Edit > Plugins) or remove the dependency.
6. Copy `unreal/Content/Data/` to `<Lyra>/Content/Data/` and `unreal/Scripts/` to
   `<Lyra>/Scripts/`. (If the editor later pops an "import CSV/JSON" dialog for files in
   `Content/Data`, cancel it: the import script handles them.)
7. Right-click `LyraStarterGame.uproject` > *Generate Visual Studio project files*. Open
   the `.sln`, choose **Development Editor / Win64**, build (Ctrl+Shift+B), then run (F5)
   or double-click the `.uproject`.
8. Check Edit > Project Settings > Game > **Black Meridian** exists. If it does, the module
   loaded.

### A4. Enable editor Python

Edit > Plugins: enable **Python Editor Script Plugin** and **Editor Scripting Utilities**,
restart. Then Window > Output Log; the input box at the bottom has a dropdown: **Cmd**
runs `py "<file>" args`, **Python** runs Python statements. Details: `Scripts/README.md`.

### A5. Import the DataTables

Output Log, Cmd mode:

```
py "D:/BM/BlackMeridianLyra/Scripts/import_datatables.py"
```

This creates `/Game/Data/DT_*` with the right row structs, saves them, and prints a
`[/Script/BlackMeridian.BMSettings]` block. Paste that block into
`<Lyra>/Config/DefaultGame.ini` (or set the same tables in Project Settings > Game >
Black Meridian) so the mission director and dialogue subsystem find them after a restart.

### A6. Generate the blockout maps

```
py "D:/BM/BlackMeridianLyra/Scripts/build_blockout.py" all
```

or one level with a specific mission's lighting:

```
py "D:/BM/BlackMeridianLyra/Scripts/build_blockout.py" harbor --mission m07_riptide
```

You get `/Game/Maps/BM_Harbor`, `BM_Town`, `BM_Refinery`, `BM_Mountain`, `BM_City`,
`BM_Facility`: ground slab, one cube per level block (tagged `mat:<material>`), sized prop
placeholders, `ABMMarker` actors for every marker, `ABMInteractable` actors, pickups,
practical lights, sun/moon + sky + fog + post-process from the mission preset, a
NavMeshBoundsVolume and a PlayerStart. Re-running it only replaces what it generated, so
your hand-placed art survives. Register each map in Project Settings > Game > Black
Meridian > Level Maps (the script prints the line).

### A7. Make it playable in Lyra

1. Open a `BM_` map. In World Settings, set **Default Gameplay Experience**. Start by
   duplicating one of Lyra's shooter experiences (the one the sample's elimination map
   uses, in the ShooterCore plugin) into `B_BM_Campaign`, then remove team scoring and
   respawn-timer components you do not want for a story campaign.
2. Lyra spawns players at `LyraPlayerStart` / `PlayerStart` actors; the script placed one at
   `player_start`.
3. Create a Blueprint subclass of `UBMMissionHooks`, set it in Project Settings > Black
   Meridian > Mission Hooks Class, and implement spawning with Lyra's bot pawn and AI
   controller (see the ShooterCore bot spawner for how Lyra does it). Map DT_EnemyTypes to
   pawn classes in Enemy Pawn Classes.
4. Press Play. Walk the route; the objective markers come from the same marker names as
   the web build, so mission steps resolve without edits.

### A8. Replace the blockout with real art

Follow `docs/ASSET_PLAN.md`. The short version:

- **Environment:** Fab (which now hosts the Quixel Megascans library) for photoscanned
  surfaces, rocks, debris, decals and foliage; modular military/industrial kits from Fab for
  containers, warehouses, refinery pipework, Middle-Eastern town buildings, city blocks,
  bunkers. Prefer Nanite-enabled meshes.
- **Workflow:** every placeholder carries tags. In the Python console,
  `import build_blockout as b; b.select_tagged("prop:container")` selects all container
  boxes; `b.swap_placeholders("prop:container", "/Game/Art/SM_Container_A")` swaps them for
  a real mesh in place. Blocks tagged `mat:brick`, `mat:corrugated` and so on tell you what
  each wall was meant to be.
- **Characters:** MetaHumans for WARDEN, Hale, Sault, Farouk and Weiss (cinematic close-ups
  and briefings); purchased or Fab military soldier packs for enemies and gameplay
  bodies. Retarget everything to Lyra's skeleton (see `docs/ANIMATION_PLAN.md`).
- **Weapons:** military weapon packs from Fab with separate magazine/bolt meshes so the
  reload animations read; match the six ids in DT_Weapons (rifle, smg, shotgun, sniper,
  lmg, pistol).
- **Keep the scale rules** from the style guide: 3.2 m storeys, 2.1 x 0.9 m doors,
  6.06 x 2.44 x 2.59 m containers. The exported blockout is already at that scale.

### A9. Subtitles from UBMDialogueSubsystem

1. Create a Widget Blueprint `WBP_Subtitles` with a speaker `TextBlock`, a line
   `TextBlock` and a background `Border` (sharp corners, 60-70 % black, per the style
   guide).
2. On Construct: *Get Game Instance Subsystem (BMDialogueSubsystem)* > bind
   **OnLineStarted** (Speaker, Text, Duration, Channel) and **OnLineEnded** /
   **OnDialogueIdle**.
3. In OnLineStarted: speaker text = `GetSpeakerDisplayName(Speaker)`, colour =
   `GetSpeakerColor(Speaker)`, line text = Text, show. Prefix radio lines with the
   callsign (`bPreferCallsign`) if you like the web build's look. Hide on OnLineEnded and
   OnDialogueIdle.
4. Add the widget through Lyra's HUD (an "Add Widgets" action in your experience, or the
   UI extension point the Lyra HUD layout exposes), so it survives HUD changes.
5. Wire the accessibility settings: subtitle size, background opacity, speaker names and
   colours (the web build's `accessibility.*` keys) into Lyra's settings screens.

### A10. Lighting per mission

`build_blockout.py` already applies the preset for the level's first mission. To preview
another mission on the same map: `import build_blockout as b;
b.apply_mission_lighting("m07_riptide")`. For shipping, keep one geometry map per level and
put each mission's lighting actors (tag `BMLighting`) in a streaming sublevel such as
`BM_Harbor_Light_M07`, loaded by the mission (or use World Partition data layers). All
values, palettes and weather notes are in `docs/ART_DIRECTION.md`.

### A11. Audio, cinematics, front end

- MetaSounds for layered gunshots (crack + body + environment tail) and ambience beds per
  map, following the style guide's audio direction.
- Sequencer for the cinematic beats (Kade on the cable car platform, Hale's helicopter,
  Sault on the silo floor). Briefings can stay 2D: map, intel and typed transmission.
- Lyra's front end can be reskinned to the style guide palette rather than rebuilt.

## Path B: First Person template (simpler, more to build)

Pick this if Lyra feels too large to learn. You get a clean, small project and write more
yourself.

1. Right-click `unreal/BlackMeridian.uproject` > *Generate Visual Studio project files*,
   build **Development Editor / Win64**, open the project. (Or create a new C++ project from
   Games > **First Person** and copy `Source/BlackMeridian` in as in A3.)
2. Content Drawer > *Add* > *Add Feature or Content Pack* > **First Person**. This adds the
   arms, a rifle, input mappings and `BP_FirstPersonCharacter`.
3. Enable Python (A4), import the DataTables (A5), build the blockouts (A6).
4. Set the GameMode's Default Pawn to the first-person character, open a `BM_` map, play.
5. You now write what Lyra would have given you: weapon fire modes and recoil from
   DT_Weapons, enemy AI (Behaviour Tree or State Tree + EQS for cover), health/damage,
   HUD, menus, settings. Budget several extra weeks for that.

## Estimated effort

Honest ranges for one experienced person working full time with marketplace assets.
Double them if you are learning Unreal as you go.

| task | effort |
|---|---|
| Install, Lyra project, module compiling, DataTables, blockouts running | 2-4 days |
| Mission director hooks, enemy spawning with Lyra bots, interactables, subtitles | 2-4 weeks |
| Art pass for one map to screenshot quality (kits + Megascans + lighting) | 3-6 weeks per map |
| Six maps | 4-8 months |
| Characters: MetaHuman squad and villains, enemy soldier variants, retargeting | 3-6 weeks |
| Weapons: six guns with first-person animations, sounds, VFX | 3-6 weeks |
| Audio pass, music, VO if recorded | 1-2 months |
| Cinematics and briefings | 1-2 months |
| Optimisation, bugs, packaging | ongoing, plan 15-20 % of the schedule |

A one-mission vertical slice (M01 Silent Tide, harbor at night) that looks and plays like a
shipped game is a realistic first goal: roughly 2-3 months solo. The full twelve-mission
campaign at that bar is a 12-24 person-month project. Studios that ship AAA shooters use
hundreds of people; marketplace assets let a small team reach screenshots of that quality,
not that volume of bespoke content.

## Coordinates and units (quick reference)

The exporter converts everything: UE `X = -z*100`, `Y = x*100`, `Z = y*100`, `Yaw =
-yaw_degrees`; box extents are half-sizes in cm. Full rules in `Content/Data/README.md`.

## Troubleshooting

| symptom | fix |
|---|---|
| `No row struct for DT_...` | The C++ module is not built or not loaded. Build Development Editor in Visual Studio, check Project Settings > Game > Black Meridian exists. |
| `py` command not recognised | Python Editor Script Plugin not enabled, or the Output Log input is in a mode other than Cmd. |
| Property-not-found warnings from the scripts | Engine version renamed it. The script continues; set that property by hand or fix the name next to the `VERSION NOTE`. |
| Blockout is pitch black or blown out | Check Project Settings > Rendering > "Extend default luminance range in Auto Exposure settings" is on; the presets use EV100. |
| NavMeshBoundsVolume warning | Delete it and drag a new one from Place Actors > Volumes over the play area, then press P to view the nav mesh. |
| Interactables are plain boxes | `ABMInteractable` was not loaded when the script ran. Rebuild the module and re-run `build_blockout.py`. |
