"""Generate a playable-scale blockout map for one BLACK MERIDIAN level.

Run inside the Unreal Editor (Output Log, "Cmd" mode):

    py "<Project>/Scripts/build_blockout.py" harbor
    py "<Project>/Scripts/build_blockout.py" harbor --mission m07_riptide
    py "<Project>/Scripts/build_blockout.py" all

or from the "Python" console mode:

    import build_blockout
    build_blockout.build_level("harbor")
    build_blockout.apply_mission_lighting("m07_riptide")   # relight the open map

For a level id (harbor town refinery mountain city facility) it:
  * creates /Game/Maps/BM_<Level> (or opens it and removes only the actors this script
    generated before - anything you placed by hand is kept),
  * spawns a ground slab from DT_Levels bounds,
  * spawns one cube StaticMeshActor per DT_LevelBlocks row, scaled from Center/Extent
    (half-size, cm) and tagged "mat:<material>", with a flat-colour blockout material,
  * spawns props (DT_LevelProps) as sized placeholder boxes tagged "prop:<kind>",
  * spawns ABMMarker actors for DT_LevelMarkers (TargetPoints labelled MK_<name> if the
    BlackMeridian C++ module is not loaded) and a PlayerStart at player_start,
  * spawns ABMInteractable actors (or placeholder boxes) for DT_Interactables,
    placeholder boxes for DT_Pickups and point lights for DT_LevelLights,
  * adds Directional Light + Sky Atmosphere + Sky Light + Exponential Height Fog +
    unbound Post Process Volume (+ Volumetric Cloud for overcast missions) using the
    mission preset from bm_lighting.py, and a NavMeshBoundsVolume over the play area,
  * saves the map.

Data source: the exported DT_*.json/.csv files on disk (default <Project>/Content/Data),
falling back to the imported DataTable assets in /Game/Data. Coordinates are already in
Unreal space (cm, Z-up, UE yaw degrees) - see unreal/Content/Data/README.md.

Written without access to Unreal: see the VERSION NOTE comments for API names that differ
between engine versions.
"""

import os
import sys

try:
    _HERE = os.path.dirname(os.path.abspath(__file__))
except NameError:
    _HERE = None
if _HERE and _HERE not in sys.path:
    sys.path.insert(0, _HERE)

import bm_common as bm  # noqa: E402
import bm_lighting  # noqa: E402

try:
    import unreal  # noqa: E402
except ImportError:  # pragma: no cover
    unreal = None


GENERATED_TAG = "BMGenerated"
LIGHTING_TAG = "BMLighting"

CUBE_MESH = "/Engine/BasicShapes/Cube.Cube"                # 100 cm cube, pivot at centre
BLOCKOUT_PARENT_CANDIDATES = [
    "/Game/Blockout/M_Blockout",                            # your own grid material (optional; needs a "Color" vector param)
    "/Engine/BasicShapes/BasicShapeMaterial.BasicShapeMaterial",  # engine default, has a "Color" vector param
]

# Flat blockout colours (linear-ish sRGB 0..1) for the contractual material names
# (game/src/render/materials.js MATERIAL_NAMES). Unknown names get mid grey.
MATERIAL_COLORS = {
    "concrete": (0.54, 0.54, 0.52), "concrete_dark": (0.33, 0.33, 0.32), "brick": (0.55, 0.29, 0.23),
    "plaster": (0.78, 0.74, 0.66), "metal": (0.43, 0.45, 0.47), "metal_painted": (0.32, 0.40, 0.36),
    "rust": (0.45, 0.24, 0.13), "corrugated": (0.50, 0.52, 0.50), "asphalt": (0.17, 0.17, 0.18),
    "sand": (0.79, 0.68, 0.49), "dirt": (0.45, 0.36, 0.26), "snow": (0.91, 0.93, 0.95),
    "rock": (0.42, 0.40, 0.38), "grass": (0.30, 0.38, 0.20), "wood": (0.48, 0.35, 0.23),
    "plywood": (0.70, 0.58, 0.40), "glass": (0.53, 0.67, 0.80), "fabric": (0.40, 0.38, 0.33),
    "camo": (0.35, 0.36, 0.26), "sandbag": (0.66, 0.58, 0.42), "tarp": (0.25, 0.33, 0.30),
    "container_red": (0.55, 0.16, 0.12), "container_blue": (0.15, 0.27, 0.45),
    "container_green": (0.20, 0.38, 0.25), "container_yellow": (0.80, 0.60, 0.15),
    "tile": (0.70, 0.70, 0.68), "carpet": (0.35, 0.22, 0.20), "marble": (0.85, 0.84, 0.80),
    "water": (0.11, 0.23, 0.29), "emissive_warning": (0.83, 0.63, 0.30), "emissive_screen": (0.50, 0.72, 0.85),
    "emissive_light": (0.95, 0.90, 0.75), "collider": (0.85, 0.20, 0.85),
    "marker_interact": (0.83, 0.63, 0.30), "marker_pickup": (0.50, 0.72, 0.85),
}

# Prop placeholder sizes in metres, game axes [x width, y height, z depth]
# (from game/src/objects/props.js; style guide scale). Remapped to UE axes on spawn.
PROP_SIZES_M = {
    "crate": (1.2, 1.2, 1.2), "barrel": (0.6, 0.9, 0.6), "barrel_explosive": (0.6, 0.9, 0.6),
    "sandbags": (2.4, 1.0, 0.8), "barrier": (3.0, 1.1, 0.6), "container": (6.06, 2.59, 2.44),
    "car_wreck": (4.4, 1.4, 1.9), "pallet": (1.2, 0.15, 1.0), "streetlight": (0.3, 6.0, 0.3),
    "generator": (1.8, 1.2, 1.0),
}
PROP_MATERIAL = {
    "crate": "wood", "pallet": "plywood", "sandbags": "sandbag", "barrier": "concrete",
    "container": "container_blue", "barrel_explosive": "container_red", "streetlight": "metal",
}

# Interactable placeholder sizes in cm (UE X, Y, Z) per kind.
INTERACT_SIZES_CM = {"hack": (50, 70, 100), "plant": (40, 40, 40), "rescue": (50, 50, 180), "use": (60, 60, 110)}

PLAYERSTART_HALF_HEIGHT = 92.0  # default PlayerStart capsule half height (cm)


# --------------------------------------------------------------------------
# Data loading
# --------------------------------------------------------------------------

# Column lists for the DataTable fallback (unreal/Content/Data/README.md).
TABLE_COLUMNS = {
    "DT_Levels": ["DisplayName", "TimeOfDay", "BoundsMin", "BoundsMax", "GroundMaterial"],
    "DT_LevelBlocks": ["Level", "Index", "Center", "Extent", "Material", "UvScale", "bNoCollide", "bNoShadow", "bCollisionOnly"],
    "DT_LevelMarkers": ["Level", "MarkerName", "X", "Y", "Z", "Yaw", "SpawnGroup", "SpawnIndex"],
    "DT_LevelProps": ["Level", "Index", "Kind", "X", "Y", "Z", "Yaw", "Scale", "bDynamic"],
    "DT_Interactables": ["Level", "InteractId", "Kind", "Marker", "Duration", "Prompt", "Radius", "X", "Y", "Z", "Yaw"],
    "DT_Pickups": ["Level", "Index", "Kind", "Marker", "WeaponId", "Amount", "X", "Y", "Z"],
    "DT_LevelLights": ["Level", "Index", "X", "Y", "Z", "ColorHex", "Intensity", "Distance", "bCastShadow"],
}


def _rows_from_asset(table_name):
    """Read a DataTable asset into dicts of export strings (fallback path)."""
    path = "%s/%s" % (bm.DATA_ASSET_PATH, table_name)
    if not unreal.EditorAssetLibrary.does_asset_exist(path):
        return []
    dt = unreal.EditorAssetLibrary.load_asset(path)
    lib = unreal.DataTableFunctionLibrary
    names = [str(n) for n in lib.get_data_table_row_names(dt)]
    rows = [{"Name": n} for n in names]
    for col in TABLE_COLUMNS.get(table_name, []):
        try:
            # VERSION NOTE: returns the export-text of each cell, e.g. "(X=1.0,Y=2.0,Z=3.0)".
            values = lib.get_data_table_column_as_string(dt, col)
        except Exception:
            values = []
        if len(values) != len(rows):  # bool columns are sometimes exposed without the b prefix
            try:
                values = lib.get_data_table_column_as_string(dt, col[1:] if col.startswith("b") else col)
            except Exception:
                values = []
        for r, v in zip(rows, values):
            r[col] = v
    return rows


def load_table(table_name, data_dir, source):
    if source in ("auto", "files"):
        path, _ = bm.table_file(data_dir, table_name) if data_dir else (None, None)
        # Prefer JSON (exporter's preferred path), then CSV.
        if data_dir:
            j = os.path.join(data_dir, table_name + ".json")
            if os.path.isfile(j):
                path = j
        if path:
            return bm.read_rows(path)
        if source == "files":
            return []
    if unreal is not None:
        return _rows_from_asset(table_name)
    return []


class LevelData(object):
    def __init__(self, level_id, data_dir=None, source="auto"):
        self.level_id = level_id
        self.data_dir = bm.find_data_dir(data_dir)
        t = lambda name: load_table(name, self.data_dir, source)  # noqa: E731
        levels = t("DT_Levels")
        self.level_row = next((r for r in levels if str(bm.get(r, "Name", "---", "LevelId", default="")).lower() == level_id), None)
        self.blocks = bm.rows_for_level(t("DT_LevelBlocks"), level_id)
        self.markers = bm.rows_for_level(t("DT_LevelMarkers"), level_id)
        self.props = bm.rows_for_level(t("DT_LevelProps"), level_id)
        self.interactables = bm.rows_for_level(t("DT_Interactables"), level_id)
        self.pickups = bm.rows_for_level(t("DT_Pickups"), level_id)
        self.lights = bm.rows_for_level(t("DT_LevelLights"), level_id)
        self._marker_index = {}
        for r in self.markers:
            self._marker_index[self.marker_name(r)] = r

    def marker_name(self, row):
        name = bm.get(row, "MarkerName", "Marker")
        if name is None:  # no dedicated column: derive from the row key "<level>__<marker>"
            name = bm.strip_level_prefix(str(bm.get(row, "Name", "---", default="")), self.level_id)
        return str(name)

    def marker_pos(self, name):
        r = self._marker_index.get(name)
        if r is None:
            return None
        return (bm.to_float(bm.get(r, "X")), bm.to_float(bm.get(r, "Y")), bm.to_float(bm.get(r, "Z")), bm.to_float(bm.get(r, "Yaw")))

    def bounds(self):
        """(min, max) in cm from DT_Levels, else from block/marker extents."""
        if self.level_row is not None:
            mn = bm.parse_vector(bm.get(self.level_row, "BoundsMin"))
            mx = bm.parse_vector(bm.get(self.level_row, "BoundsMax"))
            if mn and mx:
                return mn, mx
        xs, ys, zs = [], [], []
        for r in self.blocks:
            c = bm.parse_vector(bm.get(r, "Center")) or (0, 0, 0)
            e = bm.parse_vector(bm.get(r, "Extent")) or (0, 0, 0)
            xs += [c[0] - e[0], c[0] + e[0]]
            ys += [c[1] - e[1], c[1] + e[1]]
            zs += [c[2] - e[2], c[2] + e[2]]
        for r in self.markers:
            xs.append(bm.to_float(bm.get(r, "X")))
            ys.append(bm.to_float(bm.get(r, "Y")))
            zs.append(bm.to_float(bm.get(r, "Z")))
        if not xs:
            return (-20000.0, -20000.0, -1000.0), (20000.0, 20000.0, 8000.0)
        return (min(xs), min(ys), min(zs + [0.0])), (max(xs), max(ys), max(zs + [3000.0]))

    def ground_material(self):
        if self.level_row is not None:
            g = bm.get(self.level_row, "GroundMaterial")
            if g and str(g).lower() not in ("none", ""):
                return str(g)
        return {"harbor": "asphalt", "town": "sand", "refinery": "sand", "mountain": "snow",
                "city": "asphalt", "facility": "concrete"}.get(self.level_id, "concrete")


# --------------------------------------------------------------------------
# Editor helpers
# --------------------------------------------------------------------------

_mi_cache = {}


def _blockout_material(mat_name):
    """MaterialInstanceConstant /Game/Blockout/Materials/MI_BO_<mat> with the flat colour."""
    mat_name = (mat_name or "concrete").lower()
    if mat_name in _mi_cache:
        return _mi_cache[mat_name]
    asset_name = "MI_BO_" + mat_name
    path = "%s/%s" % (bm.BLOCKOUT_MAT_PATH, asset_name)
    mi = None
    if unreal.EditorAssetLibrary.does_asset_exist(path):
        mi = unreal.EditorAssetLibrary.load_asset(path)
    else:
        parent = None
        for p in BLOCKOUT_PARENT_CANDIDATES:
            if unreal.EditorAssetLibrary.does_asset_exist(p.split(".")[0]):
                parent = unreal.EditorAssetLibrary.load_asset(p)
                if parent:
                    break
        if parent is None:
            _mi_cache[mat_name] = None
            return None
        bm.ensure_directory(bm.BLOCKOUT_MAT_PATH)
        try:
            tools = unreal.AssetToolsHelpers.get_asset_tools()
            mi = tools.create_asset(asset_name, bm.BLOCKOUT_MAT_PATH, unreal.MaterialInstanceConstant,
                                    unreal.MaterialInstanceConstantFactoryNew())
            mi.set_editor_property("parent", parent)
            col = MATERIAL_COLORS.get(mat_name, (0.5, 0.5, 0.5))
            # "Color" is the vector parameter of BasicShapeMaterial (and of M_Blockout if you make one).
            unreal.MaterialEditingLibrary.set_material_instance_vector_parameter_value(
                mi, "Color", unreal.LinearColor(col[0], col[1], col[2], 1.0))
            unreal.MaterialEditingLibrary.update_material_instance(mi)
            unreal.EditorAssetLibrary.save_loaded_asset(mi, only_if_is_dirty=False)
        except Exception as exc:
            bm.warn("Could not create blockout material %s (%s); using the mesh default." % (path, exc))
            mi = None
    _mi_cache[mat_name] = mi
    return mi


def _tag(actor, *tags):
    try:
        existing = list(actor.get_editor_property("tags") or [])
    except Exception:
        existing = []
    for t in (GENERATED_TAG,) + tags:
        n = unreal.Name(str(t))
        if n not in existing:
            existing.append(n)
    actor.set_editor_property("tags", existing)


def _place(actor, label, folder, *tags):
    actor.set_actor_label(label)
    try:
        actor.set_folder_path(unreal.Name(folder))  # VERSION NOTE: editor-only, takes a Name.
    except Exception:
        pass
    _tag(actor, *tags)
    return actor


def _vec(x, y, z):
    return unreal.Vector(float(x), float(y), float(z))


def _rot(yaw=0.0, pitch=0.0, roll=0.0):
    # Keywords on purpose: positional order of unreal.Rotator is (roll, pitch, yaw).
    return unreal.Rotator(roll=float(roll), pitch=float(pitch), yaw=float(yaw))


def _spawn_box(center, size_cm, yaw, mat_name, label, folder, tags, mesh):
    eas = bm.editor_actor_subsystem()
    actor = eas.spawn_actor_from_object(mesh, _vec(*center), _rot(yaw))
    if actor is None:
        return None
    actor.set_actor_scale3d(_vec(max(size_cm[0], 1.0) / 100.0, max(size_cm[1], 1.0) / 100.0, max(size_cm[2], 1.0) / 100.0))
    smc = actor.get_component_by_class(unreal.StaticMeshComponent)
    if smc is not None:
        mi = _blockout_material(mat_name)
        if mi is not None:
            smc.set_material(0, mi)
        try:
            smc.set_mobility(unreal.ComponentMobility.STATIC)
        except Exception:
            pass
    return _place(actor, label, folder, *tags)


def _find_class(name):
    """BlackMeridian C++ class by short name (BMMarker), or None if the module is not loaded."""
    cls = getattr(unreal, name, None)
    if cls is not None:
        return cls
    try:
        return unreal.load_class(None, "/Script/BlackMeridian.%s" % name)
    except Exception:
        return None


def _hex_to_color(hex_str):
    s = str(hex_str or "#ffffff").lstrip("#")
    if len(s) != 6:
        s = "ffffff"
    return unreal.Color(r=int(s[0:2], 16), g=int(s[2:4], 16), b=int(s[4:6], 16), a=255)


# --------------------------------------------------------------------------
# Level open / clean
# --------------------------------------------------------------------------

def _map_name(level_id):
    return "BM_" + level_id[:1].upper() + level_id[1:]


def _open_or_create_map(map_path, overwrite):
    les = bm.level_editor_subsystem()
    # Give the user a chance to save whatever is open (shows the normal save dialog).
    try:
        unreal.EditorLoadingAndSavingUtils.save_dirty_packages_with_dialog(True, True)
    except Exception:
        pass
    if unreal.EditorAssetLibrary.does_asset_exist(map_path):
        if not les.load_level(map_path):
            raise RuntimeError("Could not open %s" % map_path)
        if overwrite:
            eas = bm.editor_actor_subsystem()
            old = [a for a in eas.get_all_level_actors() if a.actor_has_tag(GENERATED_TAG)]
            if old:
                eas.destroy_actors(old)
                bm.log("Removed %d previously generated actors (hand-placed actors kept)." % len(old))
        return False
    bm.ensure_directory(map_path.rsplit("/", 1)[0])
    # VERSION NOTE: 5.0-5.4 LevelEditorSubsystem.new_level(asset_path) creates an empty,
    # non-World-Partition level. Use new_level_from_template(...) if you want a template.
    if not les.new_level(map_path):
        raise RuntimeError("Could not create %s" % map_path)
    return True


# --------------------------------------------------------------------------
# Spawners
# --------------------------------------------------------------------------

def _spawn_ground(data, mesh):
    mn, mx = data.bounds()
    margin = 10000.0  # 100 m beyond the playable area, so the horizon is not a cliff edge
    sx = max(mx[0] - mn[0] + 2 * margin, 40000.0)
    sy = max(mx[1] - mn[1] + 2 * margin, 40000.0)
    cx, cy = 0.5 * (mn[0] + mx[0]), 0.5 * (mn[1] + mx[1])
    thickness = 50.0
    mat = data.ground_material()
    return _spawn_box((cx, cy, -thickness / 2.0), (sx, sy, thickness), 0.0, mat,
                      "BLK_Ground_%s" % mat, "Blockout", ["BMBlock", "BMGround", "mat:" + mat], mesh)


def _spawn_blocks(data, mesh, task):
    n = 0
    for i, r in enumerate(data.blocks):
        if task and task.should_cancel():
            break
        if task:
            task.enter_progress_frame(1)
        c = bm.parse_vector(bm.get(r, "Center"))
        e = bm.parse_vector(bm.get(r, "Extent"))
        if c is None or e is None:
            bm.warn("Block row %s has no Center/Extent; skipped." % bm.get(r, "Name", "---"))
            continue
        mat = str(bm.get(r, "Material", "Mat", default="concrete"))
        if mat.lower() == "none":
            mat = "concrete"
        idx = int(bm.to_float(bm.get(r, "Index"), i))
        collision_only = bm.to_bool(bm.get(r, "bCollisionOnly", "CollisionOnly", default=False))
        folder = "Blockout/Colliders" if collision_only else "Blockout/Blocks/" + mat
        tags = ["BMBlock", "mat:" + mat]
        uv = bm.to_float(bm.get(r, "UvScale"), 0.0)
        if uv > 0:
            tags.append("uv:%g" % uv)
        actor = _spawn_box(c, (e[0] * 2, e[1] * 2, e[2] * 2), 0.0, "collider" if collision_only else mat,
                           "BLK_%04d_%s" % (idx, mat), folder, tags, mesh)
        if actor is None:
            continue
        smc = actor.get_component_by_class(unreal.StaticMeshComponent)
        if collision_only:
            _tag(actor, "BMCollisionOnly")
            actor.set_actor_hidden_in_game(True)
            if smc is not None:
                smc.set_cast_shadow(False)
        if bm.to_bool(bm.get(r, "bNoCollide", "NoCollide", default=False)) and smc is not None:
            smc.set_collision_profile_name("NoCollision")
            _tag(actor, "BMNoCollide")
        if bm.to_bool(bm.get(r, "bNoShadow", "NoShadow", default=False)) and smc is not None:
            smc.set_cast_shadow(False)
        n += 1
    return n


def _spawn_props(data, mesh):
    n = 0
    for i, r in enumerate(data.props):
        kind = str(bm.get(r, "Kind", default="crate"))
        sx, sy, sz = PROP_SIZES_M.get(kind, (1.0, 1.0, 1.0))
        scale = bm.to_float(bm.get(r, "Scale"), 1.0) or 1.0
        # game [x, y(height), z] metres -> UE [X = depth(z), Y = width(x), Z = height(y)] cm
        size = (sz * 100 * scale, sx * 100 * scale, sy * 100 * scale)
        x, y, z = bm.to_float(bm.get(r, "X")), bm.to_float(bm.get(r, "Y")), bm.to_float(bm.get(r, "Z"))
        yaw = bm.to_float(bm.get(r, "Yaw"))
        idx = int(bm.to_float(bm.get(r, "Index"), i))
        tags = ["BMProp", "prop:" + kind]
        if bm.to_bool(bm.get(r, "bDynamic", "Dynamic", default=False)):
            tags.append("BMDynamic")
        if _spawn_box((x, y, z + size[2] / 2.0), size, yaw, PROP_MATERIAL.get(kind, "metal"),
                      "PROP_%03d_%s" % (idx, kind), "Props/" + kind, tags, mesh):
            n += 1
    return n


def _spawn_markers(data):
    eas = bm.editor_actor_subsystem()
    marker_cls = _find_class("BMMarker")
    if marker_cls is None:
        bm.warn("ABMMarker not loaded (C++ module not compiled?) - using TargetPoints labelled MK_<name>.")
    n = 0
    for r in data.markers:
        name = data.marker_name(r)
        x, y, z = bm.to_float(bm.get(r, "X")), bm.to_float(bm.get(r, "Y")), bm.to_float(bm.get(r, "Z"))
        yaw = bm.to_float(bm.get(r, "Yaw"))
        group = bm.get(r, "SpawnGroup")
        group = None if group is None or str(group).lower() == "none" else str(group)
        folder = "Markers/Spawns/%s" % group if group else "Markers/Zones"
        actor = eas.spawn_actor_from_class(marker_cls or unreal.TargetPoint, _vec(x, y, z), _rot(yaw))
        if actor is None:
            continue
        if marker_cls is not None:
            bm.set_prop_smart(actor, "MarkerName", name)
        tags = ["BMMarker", "marker:" + name] + (["group:" + group] if group else [])
        _place(actor, "MK_" + name, folder, *tags)
        n += 1
        if name == "player_start":
            ps = eas.spawn_actor_from_class(unreal.PlayerStart, _vec(x, y, z + PLAYERSTART_HALF_HEIGHT + 2.0), _rot(yaw))
            if ps is not None:
                _place(ps, "PlayerStart_player_start", "Markers", "BMPlayerStart")
    return n


def _spawn_interactables(data, mesh):
    eas = bm.editor_actor_subsystem()
    cls = _find_class("BMInteractable")
    n = 0
    for r in data.interactables:
        iid = str(bm.get(r, "InteractId", "Id", default="interact"))
        kind = str(bm.get(r, "Kind", default="use"))
        if bm.has(r, "X"):
            x, y, z, yaw = (bm.to_float(bm.get(r, "X")), bm.to_float(bm.get(r, "Y")),
                            bm.to_float(bm.get(r, "Z")), bm.to_float(bm.get(r, "Yaw")))
        else:
            p = data.marker_pos(str(bm.get(r, "Marker", default="")))
            if p is None:
                bm.warn("Interactable %s has no position and marker %s is missing." % (iid, bm.get(r, "Marker")))
                continue
            x, y, z, yaw = p
        tags = ["BMInteractable", "interact:" + iid, "kind:" + kind]
        if cls is not None:
            actor = eas.spawn_actor_from_class(cls, _vec(x, y, z), _rot(yaw))
            if actor is None:
                continue
            # Property names per U2's ABMInteractable; set_prop_smart skips any that do not exist.
            for prop, val in (("InteractId", iid), ("Kind", kind), ("Marker", bm.get(r, "Marker")),
                              ("Duration", bm.get(r, "Duration")), ("Prompt", bm.get(r, "Prompt")),
                              ("Radius", bm.get(r, "Radius"))):
                if val is not None and not (prop == "Radius" and bm.to_float(val) <= 0):
                    bm.set_prop_smart(actor, prop, val)
            _place(actor, "INT_" + iid, "Interactables", *tags)
        else:
            size = INTERACT_SIZES_CM.get(kind, (60, 60, 100))
            actor = _spawn_box((x, y, z + size[2] / 2.0), size, yaw, "marker_interact",
                               "INT_" + iid, "Interactables", tags, mesh)
        if actor is not None:
            n += 1
    if cls is None and data.interactables:
        bm.warn("ABMInteractable not loaded - interactables are placeholder boxes tagged interact:<id>.")
    return n


def _spawn_pickups(data, mesh):
    n = 0
    for i, r in enumerate(data.pickups):
        kind = str(bm.get(r, "Kind", default="ammo"))
        x, y, z = bm.to_float(bm.get(r, "X")), bm.to_float(bm.get(r, "Y")), bm.to_float(bm.get(r, "Z"))
        tags = ["BMPickup", "pickup:" + kind]
        w = bm.get(r, "WeaponId")
        if w and str(w).lower() != "none":
            tags.append("weapon:" + str(w))
        if _spawn_box((x, y, z + 20.0), (40, 40, 40), 0.0, "marker_pickup",
                      "PICK_%03d_%s" % (int(bm.to_float(bm.get(r, "Index"), i)), kind), "Pickups", tags, mesh):
            n += 1
    return n


def _spawn_practical_lights(data, preset):
    eas = bm.editor_actor_subsystem()
    scale = preset.get("practical_scale", 1.0)
    n = 0
    for i, r in enumerate(data.lights):
        x, y, z = bm.to_float(bm.get(r, "X")), bm.to_float(bm.get(r, "Y")), bm.to_float(bm.get(r, "Z"))
        actor = eas.spawn_actor_from_class(unreal.PointLight, _vec(x, y, z), _rot())
        if actor is None:
            continue
        lc = actor.get_component_by_class(unreal.PointLightComponent)
        if lc is not None:
            lc.set_mobility(unreal.ComponentMobility.MOVABLE)
            try:
                lc.set_editor_property("intensity_units", unreal.LightUnits.CANDELAS)
            except Exception:
                pass
            # Game intensity is a web-renderer value; this mapping is a starting point only.
            cd = min(max(bm.to_float(bm.get(r, "Intensity"), 1.0) * scale, 5.0), 5000.0)
            lc.set_editor_property("intensity", cd)
            lc.set_editor_property("light_color", _hex_to_color(bm.get(r, "ColorHex")))
            dist = bm.to_float(bm.get(r, "Distance"), 0.0)
            lc.set_editor_property("attenuation_radius", dist if dist > 0 else 2500.0)
            lc.set_editor_property("cast_shadows", bm.to_bool(bm.get(r, "bCastShadow", "CastShadow", default=False)))
        _place(actor, "LGT_Practical_%02d" % int(bm.to_float(bm.get(r, "Index"), i)), "Lighting/Practicals",
               "BMPracticalLight")
        n += 1
    return n


def _spawn_nav_bounds(data):
    mn, mx = data.bounds()
    eas = bm.editor_actor_subsystem()
    center = _vec(0.5 * (mn[0] + mx[0]), 0.5 * (mn[1] + mx[1]), 0.5 * (mn[2] + mx[2]))
    try:
        vol = eas.spawn_actor_from_class(unreal.NavMeshBoundsVolume, center, _rot())
    except Exception:
        vol = None
    if vol is None:
        bm.warn("Could not spawn a NavMeshBoundsVolume; place one by hand over the play area.")
        return
    # The default brush is a 200 cm cube; scale it to the bounds (+5 m margin).
    vol.set_actor_scale3d(_vec((mx[0] - mn[0] + 1000) / 200.0, (mx[1] - mn[1] + 1000) / 200.0,
                               (mx[2] - mn[2] + 1000) / 200.0))
    _place(vol, "NavMeshBounds", "Navigation", "BMNav")
    try:
        _, extent = vol.get_actor_bounds(False)
        if extent.x < 1.0:
            bm.warn("NavMeshBoundsVolume spawned without a brush (known Python quirk on some versions). "
                    "Delete it and drag one in from Place Actors > Volumes, scaled over the play area.")
    except Exception:
        pass


# --------------------------------------------------------------------------
# Lighting
# --------------------------------------------------------------------------

def _get_or_spawn(cls, label, location=None):
    eas = bm.editor_actor_subsystem()
    for a in eas.get_all_level_actors():
        if a.actor_has_tag(LIGHTING_TAG) and isinstance(a, cls):
            return a
    a = eas.spawn_actor_from_class(cls, location or _vec(0, 0, 0), _rot())
    if a is not None:
        _place(a, label, "Lighting", LIGHTING_TAG)
    return a


def _set(obj, name, value, alt=None):
    """set_editor_property with an optional fallback name (renamed properties)."""
    for n in [name] + ([alt] if alt else []):
        try:
            obj.set_editor_property(n, value)
            return True
        except Exception:
            continue
    bm.warn("Property %s not found on %s (engine version difference?)" % (name, obj.get_class().get_name()))
    return False


def _lin(rgb, a=1.0):
    return unreal.LinearColor(float(rgb[0]), float(rgb[1]), float(rgb[2]), a)


def _col(rgb):
    return unreal.Color(r=int(max(0, min(1, rgb[0])) * 255), g=int(max(0, min(1, rgb[1])) * 255),
                        b=int(max(0, min(1, rgb[2])) * 255), a=255)


def _pp(settings, name, value):
    """Set a PostProcessSettings field and its override flag (bOverride_X -> override_x)."""
    try:
        settings.set_editor_property("override_" + name, True)
        settings.set_editor_property(name, value)
        return True
    except Exception as exc:
        bm.warn("Post-process setting %s not set (%s)" % (name, exc))
        return False


def apply_mission_lighting(mission_id=None, level_id=None):
    """Create/update the lighting rig of the open map for a mission preset."""
    mid, p = bm_lighting.preset_for(level_id, mission_id)
    ev = bm_lighting.mid_ev(p)
    sun, fog, exp, grade = p["sun"], p["fog"], p["exposure"], p["grade"]

    # Directional light (sun or moon). Points from the sky toward the scene.
    dl = _get_or_spawn(unreal.DirectionalLight, "LGT_Sun", _vec(0, 0, 1000))
    dl.set_actor_rotation(_rot(yaw=sun["azimuth"] + 180.0, pitch=-sun["elevation"]), False)
    lc = dl.get_component_by_class(unreal.DirectionalLightComponent)
    lc.set_mobility(unreal.ComponentMobility.MOVABLE)
    _set(lc, "intensity", float(sun["lux"]))
    _set(lc, "use_temperature", True)
    _set(lc, "temperature", float(sun["kelvin"]))
    _set(lc, "light_color", _col(sun.get("color", (1.0, 1.0, 1.0))))
    _set(lc, "atmosphere_sun_light", True)
    _set(lc, "atmosphere_sun_light_index", 0)
    _set(lc, "cast_shadows", True)
    _set(lc, "light_source_angle", 0.5357 if sun["lux"] > 10 else 0.3)
    dl.set_actor_label("LGT_%s" % ("Sun" if sun["lux"] > 10 else "Moon"))

    _get_or_spawn(unreal.SkyAtmosphere, "LGT_SkyAtmosphere")

    sl = _get_or_spawn(unreal.SkyLight, "LGT_SkyLight", _vec(0, 0, 500))
    slc = sl.get_component_by_class(unreal.SkyLightComponent)
    slc.set_mobility(unreal.ComponentMobility.MOVABLE)
    _set(slc, "real_time_capture", True)
    _set(slc, "source_type", unreal.SkyLightSourceType.SLS_CAPTURED_SCENE)
    _set(slc, "intensity", float(p["sky_light"]))

    hf = _get_or_spawn(unreal.ExponentialHeightFog, "LGT_HeightFog", _vec(0, 0, 0))
    fc = hf.get_component_by_class(unreal.ExponentialHeightFogComponent)
    _set(fc, "fog_density", float(fog["density"]))
    _set(fc, "fog_height_falloff", float(fog["falloff"]))
    _set(fc, "start_distance", float(fog["start"]))
    # VERSION NOTE: 5.1+ 'fog_inscattering_luminance'; 5.0 and earlier 'fog_inscattering_color'.
    _set(fc, "fog_inscattering_luminance", _lin(bm_lighting.fog_luminance(fog["color"], ev)), "fog_inscattering_color")
    _set(fc, "sky_atmosphere_ambient_contribution_color_scale", _lin(fog["sky_contrib"]))
    _set(fc, "volumetric_fog", bool(fog["volumetric"]), "enable_volumetric_fog")
    _set(fc, "volumetric_fog_extinction_scale", float(fog["extinction"]))
    _set(fc, "volumetric_fog_albedo", _col(fog["albedo"]))

    if p.get("clouds"):
        vc_cls = getattr(unreal, "VolumetricCloud", None)
        if vc_cls is not None:
            _get_or_spawn(vc_cls, "LGT_VolumetricCloud")
    else:
        eas = bm.editor_actor_subsystem()
        vc_cls = getattr(unreal, "VolumetricCloud", None)
        if vc_cls is not None:
            stale = [a for a in eas.get_all_level_actors() if a.actor_has_tag(LIGHTING_TAG) and isinstance(a, vc_cls)]
            if stale:
                eas.destroy_actors(stale)

    ppv = _get_or_spawn(unreal.PostProcessVolume, "PPV_Grade")
    _set(ppv, "unbound", True)
    _set(ppv, "priority", 0.0)
    s = ppv.get_editor_property("settings")
    _pp(s, "auto_exposure_method", unreal.AutoExposureMethod.AEM_HISTOGRAM)
    _pp(s, "auto_exposure_min_brightness", float(exp["ev_min"]))
    _pp(s, "auto_exposure_max_brightness", float(exp["ev_max"]))
    _pp(s, "auto_exposure_bias", float(exp["bias"]))
    _pp(s, "white_temp", float(grade["white_temp"]))
    _pp(s, "white_tint", float(grade["white_tint"]))
    _pp(s, "color_saturation", unreal.Vector4(grade["saturation"], grade["saturation"], grade["saturation"], 1.0))
    _pp(s, "color_contrast", unreal.Vector4(grade["contrast"], grade["contrast"], grade["contrast"], 1.0))
    _pp(s, "color_gamma", unreal.Vector4(grade["gamma"], grade["gamma"], grade["gamma"], 1.0))
    g = grade["gain"]
    _pp(s, "color_gain", unreal.Vector4(g[0], g[1], g[2], 1.0))
    st = grade["shadows_tint"]
    _pp(s, "color_offset_shadows", unreal.Vector4(st[0], st[1], st[2], 0.0))
    _pp(s, "bloom_intensity", float(grade["bloom"]))
    _pp(s, "vignette_intensity", float(grade["vignette"]))
    # VERSION NOTE: 5.1+ film grain is 'film_grain_intensity'; older builds used 'grain_intensity'.
    if not _pp(s, "film_grain_intensity", float(grade["grain"])):
        _pp(s, "grain_intensity", float(grade["grain"]))
    _pp(s, "scene_fringe_intensity", float(grade["fringe"]))
    _pp(s, "dynamic_global_illumination_method", unreal.DynamicGlobalIlluminationMethod.LUMEN)
    _pp(s, "reflection_method", unreal.ReflectionMethod.LUMEN)
    _pp(s, "lumen_scene_lighting_quality", 1.0)
    _pp(s, "lumen_final_gather_quality", 1.0)
    _pp(s, "lumen_scene_detail", 1.0)
    ppv.set_editor_property("settings", s)

    bm.log("Lighting preset %s applied (EV100 %.1f..%.1f)." % (mid, exp["ev_min"], exp["ev_max"]))
    return mid


# --------------------------------------------------------------------------
# Entry points
# --------------------------------------------------------------------------

def _register_map(level_id, map_path):
    obj_path = "%s.%s" % (map_path, map_path.rsplit("/", 1)[1])
    cls = getattr(unreal, "BMSettings", None)
    if cls is not None:
        try:
            cdo = unreal.get_default_object(cls)
            maps = dict(cdo.get_editor_property("level_maps") or {})
            maps[unreal.Name(level_id)] = unreal.load_asset(map_path)
            cdo.set_editor_property("level_maps", maps)
        except Exception as exc:
            bm.warn("Could not register %s in BMSettings.LevelMaps for this session (%s)." % (map_path, exc))
    bm.log("Project Settings > Game > Black Meridian > Level Maps: %s -> %s  "
           "(DefaultGame.ini: +LevelMaps=(%s, \"%s\"))" % (level_id, obj_path, level_id, obj_path))


def build_level(level_id, mission=None, data_dir=None, source="auto", overwrite=True, save=True,
                with_props=True, with_lighting=True, with_nav=True):
    """Build /Game/Maps/BM_<Level>. Returns a dict of counts."""
    if unreal is None:
        raise RuntimeError("Run this inside the Unreal Editor.")
    level_id = level_id.lower()
    if level_id not in bm.LEVEL_IDS:
        bm.warn("'%s' is not one of the contract level ids %s; continuing anyway." % (level_id, bm.LEVEL_IDS))
    data = LevelData(level_id, data_dir, source)
    if not data.blocks and not data.markers:
        bm.error("No rows for level '%s'. Export the data (node unreal/Tools/export.mjs) and/or run "
                 "import_datatables.py first. Data folder: %s" % (level_id, data.data_dir))
        return None

    map_path = "%s/%s" % (bm.MAPS_ASSET_PATH, _map_name(level_id))
    created = _open_or_create_map(map_path, overwrite)
    mesh = unreal.EditorAssetLibrary.load_asset(CUBE_MESH)
    counts = {}
    total = len(data.blocks) + 6
    with unreal.ScopedSlowTask(total, "Building blockout %s" % _map_name(level_id)) as task:
        task.make_dialog(True)
        task.enter_progress_frame(1, "Ground")
        _spawn_ground(data, mesh)
        counts["blocks"] = _spawn_blocks(data, mesh, task)
        task.enter_progress_frame(1, "Props")
        counts["props"] = _spawn_props(data, mesh) if with_props else 0
        task.enter_progress_frame(1, "Markers")
        counts["markers"] = _spawn_markers(data)
        task.enter_progress_frame(1, "Interactables and pickups")
        counts["interactables"] = _spawn_interactables(data, mesh)
        counts["pickups"] = _spawn_pickups(data, mesh)
        task.enter_progress_frame(1, "Lighting")
        if with_lighting:
            mid, preset = bm_lighting.preset_for(level_id, mission)
            apply_mission_lighting(mid, level_id)
            counts["practical_lights"] = _spawn_practical_lights(data, preset)
        task.enter_progress_frame(1, "Navigation")
        if with_nav:
            _spawn_nav_bounds(data)

    if save:
        bm.level_editor_subsystem().save_current_level()
        _register_map(level_id, map_path)
    bm.log("%s %s: %s" % ("Created" if created else "Rebuilt", map_path,
                          ", ".join("%s=%d" % kv for kv in sorted(counts.items()))))
    return counts


def select_tagged(tag):
    """Select every actor in the open map carrying `tag` (e.g. 'mat:container_red', 'prop:crate')."""
    eas = bm.editor_actor_subsystem()
    hits = [a for a in eas.get_all_level_actors() if a.actor_has_tag(tag)]
    eas.set_selected_level_actors(hits)
    bm.log("Selected %d actors tagged %s" % (len(hits), tag))
    return hits


def swap_placeholders(tag, mesh_path, pivot_at_base=True, keep_box_scale=False):
    """Replace the cube mesh on every actor tagged `tag` with a real static mesh.

    Example: swap_placeholders("prop:container", "/Game/Art/Props/SM_ShippingContainer_A")
    Placeholder boxes are centred on their footprint; most kit meshes have the pivot at the
    base, so by default the actor is moved down to the floor and its scale reset to 1.
    Use keep_box_scale=True for blocks you want to stretch (walls, floors).
    The tags stay, so the swap can be repeated with a different mesh.
    """
    mesh = unreal.EditorAssetLibrary.load_asset(mesh_path)
    if mesh is None:
        bm.error("Mesh %s not found" % mesh_path)
        return 0
    n = 0
    for a in select_tagged(tag):
        smc = a.get_component_by_class(unreal.StaticMeshComponent)
        if smc is None:
            continue
        scale = a.get_actor_scale3d()
        if pivot_at_base and not keep_box_scale:
            loc = a.get_actor_location()
            a.set_actor_location(_vec(loc.x, loc.y, loc.z - scale.z * 50.0), False, False)
        smc.set_static_mesh(mesh)
        smc.set_material(0, None)  # back to the mesh's own materials
        if not keep_box_scale:
            a.set_actor_scale3d(_vec(1, 1, 1))
        _tag(a, "BMSwapped")
        n += 1
    bm.log("Swapped %d actors tagged %s to %s" % (n, tag, mesh_path))
    return n


def build_all(**kwargs):
    out = {}
    for lv in bm.LEVEL_IDS:
        out[lv] = build_level(lv, **kwargs)
    return out


def _main(argv):
    import argparse
    p = argparse.ArgumentParser(prog="build_blockout.py")
    p.add_argument("level", help="harbor | town | refinery | mountain | city | facility | all")
    p.add_argument("--mission", help="lighting preset, e.g. m07_riptide (default: first mission on the level)")
    p.add_argument("--data", help="folder with DT_*.json/csv (default: <Project>/Content/Data)")
    p.add_argument("--source", choices=["auto", "files", "assets"], default="auto",
                   help="files = exported JSON/CSV, assets = /Game/Data DataTables, auto = files then assets")
    p.add_argument("--no-props", action="store_true")
    p.add_argument("--no-lighting", action="store_true")
    p.add_argument("--no-nav", action="store_true")
    p.add_argument("--keep", action="store_true", help="do not remove previously generated actors")
    p.add_argument("--no-save", action="store_true")
    a = p.parse_args(argv)
    kw = dict(mission=a.mission, data_dir=a.data, source=a.source, overwrite=not a.keep, save=not a.no_save,
              with_props=not a.no_props, with_lighting=not a.no_lighting, with_nav=not a.no_nav)
    if a.level.lower() == "all":
        kw.pop("mission")
        build_all(**kw)
    else:
        build_level(a.level, **kw)


if __name__ == "__main__":
    _main(sys.argv[1:])
