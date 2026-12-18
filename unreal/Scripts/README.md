# Editor scripts

Unreal Editor Python for the BLACK MERIDIAN port. Written for UE 5.4 (embedded Python
3.11) and **not yet run inside the engine**; see the `VERSION NOTE` comments where API
names differ between versions.

| file | purpose |
|---|---|
| `import_datatables.py` | Creates `/Game/Data/DT_*` DataTables from `Content/Data/DT_*.json` (or `.csv`) with the `/Script/BlackMeridian.BM*Row` structs |
| `build_blockout.py` | Builds `/Game/Maps/BM_<Level>` from the level tables; also `apply_mission_lighting`, `select_tagged`, `swap_placeholders` |
| `bm_lighting.py` | Per-mission sun, fog, exposure and grade presets (mirrors `docs/ART_DIRECTION.md`) |
| `bm_common.py` | Shared helpers: data discovery, CSV/JSON parsing, property setting |

## One-time setup

1. Edit > Plugins: enable **Python Editor Script Plugin** and **Editor Scripting
   Utilities**. Restart.
2. Build and load the BlackMeridian C++ module (see `../README.md`, step A3). Without it,
   `import_datatables.py` cannot find the row structs, and `build_blockout.py` falls back to
   TargetPoints and placeholder boxes.
3. Put this folder at `<Project>/Scripts/` and the exported data at
   `<Project>/Content/Data/`. Elsewhere works too: pass `--data <folder>` or set the
   `BM_DATA_DIR` environment variable.
4. Optional: Project Settings > Plugins > Python > **Additional Paths**: add
   `<Project>/Scripts` so `import build_blockout` works in the Python console without the
   full path.

## Running

Window > Output Log. The dropdown left of the input box switches between **Cmd** and
**Python**.

Cmd mode (runs a file with arguments; use forward slashes and quotes):

```
py "D:/BM/MyProject/Scripts/import_datatables.py"
py "D:/BM/MyProject/Scripts/import_datatables.py" --only DT_LevelBlocks,DT_LevelMarkers
py "D:/BM/MyProject/Scripts/build_blockout.py" harbor
py "D:/BM/MyProject/Scripts/build_blockout.py" harbor --mission m07_riptide
py "D:/BM/MyProject/Scripts/build_blockout.py" all
```

Python mode (after adding the folder to Additional Paths):

```python
import import_datatables; import_datatables.run()
import build_blockout as b
b.build_level("refinery", mission="m04_sandglass")
b.apply_mission_lighting("m03_glass_desert")      # relight the open map
b.select_tagged("mat:container_red")
b.swap_placeholders("prop:crate", "/Game/Art/Props/SM_Crate_A")
```

After editing a script, reload it in Python mode with
`import importlib, build_blockout; importlib.reload(build_blockout)`.

## build_blockout.py options

| option | effect |
|---|---|
| `<level>` | `harbor town refinery mountain city facility`, or `all` |
| `--mission <id>` | lighting preset (default: the first mission set on that level) |
| `--data <folder>` | where the `DT_*` files are |
| `--source auto/files/assets` | read the exported files, the `/Game/Data` DataTables, or files then assets (default) |
| `--keep` | do not delete previously generated actors before rebuilding |
| `--no-props`, `--no-lighting`, `--no-nav`, `--no-save` | skip those parts |

## What gets generated

Every generated actor has the tag `BMGenerated`; a rebuild deletes only those, so art you
place by hand stays. Other tags and Outliner folders:

| actors | folder | tags |
|---|---|---|
| Ground slab (material from DT_Levels) | `Blockout` | `BMBlock`, `BMGround`, `mat:<m>` |
| One cube per DT_LevelBlocks row (Center/Extent, half-size cm) | `Blockout/Blocks/<mat>` | `BMBlock`, `mat:<m>`, `uv:<cm>` if set, `BMNoCollide` |
| Invisible collision rows (`bCollisionOnly`) | `Blockout/Colliders` | `BMCollisionOnly` (hidden in game) |
| Prop placeholders sized per kind | `Props/<kind>` | `BMProp`, `prop:<kind>`, `BMDynamic` |
| `ABMMarker` (or TargetPoint `MK_<name>`) | `Markers/Zones`, `Markers/Spawns/<group>` | `BMMarker`, `marker:<name>`, `group:<g>` |
| PlayerStart at `player_start` | `Markers` | `BMPlayerStart` |
| `ABMInteractable` (or a box) | `Interactables` | `BMInteractable`, `interact:<id>`, `kind:<k>` |
| Pickup boxes | `Pickups` | `BMPickup`, `pickup:<kind>`, `weapon:<id>` |
| Point lights from DT_LevelLights | `Lighting/Practicals` | `BMPracticalLight` |
| Sun/moon, SkyAtmosphere, SkyLight, HeightFog, PostProcessVolume, VolumetricCloud | `Lighting` | `BMLighting` |
| NavMeshBoundsVolume | `Navigation` | `BMNav` |

Blockout materials are `MaterialInstanceConstant`s in `/Game/Blockout/Materials`
(`MI_BO_<material>`), parented to `/Game/Blockout/M_Blockout` if you create one (it needs a
`Color` vector parameter; a world-aligned grid is ideal) or to the engine's
`BasicShapeMaterial`.

## Troubleshooting

- **"No row struct for DT_..."**: the module is not compiled/loaded. The message lists the
  `BM*Row` types Python can see.
- **An import dialog appears for CSV/JSON files in Content/Data**: the editor's auto-import
  noticed them. Cancel it; the script does the import with the right struct.
- **"Property X not found" warnings**: an engine-version rename. Everything else still runs.
- **The map already exists and is open with unsaved changes**: the script shows the normal
  save dialog before switching maps.
- **Practical lights too bright/dark**: the web build's light intensity is not a physical
  unit. Change `practical_scale` for the mission in `bm_lighting.py` or retune by hand.
