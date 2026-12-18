"""Shared helpers for the BLACK MERIDIAN Unreal Editor scripts.

Runs inside the Unreal Editor's embedded Python (UE 5.4 ships Python 3.11).
Everything that does not need the editor (file discovery, CSV/JSON parsing,
column matching) avoids touching the `unreal` module at import time, so those
parts can also be exercised with plain CPython outside the engine.

None of this has been executed inside Unreal by the people who wrote it: the
kit was produced on a machine without the engine. API names follow the UE 5.4
Python reference; places where names changed between engine versions are
marked "VERSION NOTE" and wrapped in fallbacks.
"""

import csv
import json
import os
import re

try:  # Inside the editor.
    import unreal  # noqa: F401
    IN_EDITOR = True
except ImportError:  # Plain Python (tests, linting).
    unreal = None
    IN_EDITOR = False


# --------------------------------------------------------------------------
# Logging
# --------------------------------------------------------------------------

def log(msg):
    if IN_EDITOR:
        unreal.log("[BlackMeridian] " + str(msg))
    else:
        print("[BlackMeridian] " + str(msg))


def warn(msg):
    if IN_EDITOR:
        unreal.log_warning("[BlackMeridian] " + str(msg))
    else:
        print("[BlackMeridian][warning] " + str(msg))


def error(msg):
    if IN_EDITOR:
        unreal.log_error("[BlackMeridian] " + str(msg))
    else:
        print("[BlackMeridian][error] " + str(msg))


# --------------------------------------------------------------------------
# Paths
# --------------------------------------------------------------------------

DATA_ASSET_PATH = "/Game/Data"          # where DataTable assets are created
MAPS_ASSET_PATH = "/Game/Maps"          # where blockout maps are saved
BLOCKOUT_MAT_PATH = "/Game/Blockout/Materials"

# Contractual level ids of the web build (docs/CONTRACTS.md).
LEVEL_IDS = ["harbor", "town", "refinery", "mountain", "city", "facility"]


def project_dir():
    if IN_EDITOR:
        return os.path.abspath(unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_dir()))
    return os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


def script_dir():
    try:
        return os.path.dirname(os.path.abspath(__file__))
    except NameError:  # `__file__` is not always defined when pasted into the console.
        return os.path.join(project_dir(), "Scripts")


def find_data_dir(explicit=None):
    """Folder holding the exported DT_*.csv / DT_*.json files.

    Search order: explicit argument, BM_DATA_DIR environment variable,
    <Project>/Content/Data, <Project>/Data, <Scripts>/../Content/Data.
    """
    candidates = []
    if explicit:
        candidates.append(explicit)
    if os.environ.get("BM_DATA_DIR"):
        candidates.append(os.environ["BM_DATA_DIR"])
    pd = project_dir()
    candidates += [
        os.path.join(pd, "Content", "Data"),
        os.path.join(pd, "Data"),
        os.path.join(script_dir(), "..", "Content", "Data"),
    ]
    for c in candidates:
        c = os.path.abspath(c)
        if os.path.isdir(c) and any(f.lower().endswith((".csv", ".json")) for f in os.listdir(c)):
            return c
    return None


def table_file(data_dir, table_name):
    """Return (path, 'csv'|'json') for a table, preferring CSV, else (None, None)."""
    if not data_dir:
        return None, None
    for ext in ("csv", "json"):
        p = os.path.join(data_dir, table_name + "." + ext)
        if os.path.isfile(p):
            return p, ext
    # Case-insensitive match (Windows users sometimes rename files).
    lower = {f.lower(): f for f in os.listdir(data_dir)}
    for ext in ("csv", "json"):
        f = lower.get((table_name + "." + ext).lower())
        if f:
            return os.path.join(data_dir, f), ext
    return None, None


# --------------------------------------------------------------------------
# Reading rows
# --------------------------------------------------------------------------

ROW_NAME_HEADERS = ("---", "", "name", "rowname", "row_name")


def read_rows(path):
    """Read a CSV or JSON table into a list of dicts (keys as written in the file).

    CSV: UE DataTable format (first column = row name, header '---' or 'Name').
    JSON: UE DataTable JSON export ([{"Name": ..., ...}]), {"rows": [...]},
    or {"RowName": {...}}.
    """
    if path.lower().endswith(".csv"):
        with open(path, "r", encoding="utf-8-sig", newline="") as fh:
            reader = csv.reader(fh)
            rows = list(reader)
        if not rows:
            return []
        header = [h.strip() for h in rows[0]]
        out = []
        for r in rows[1:]:
            if not r or all(not c.strip() for c in r):
                continue
            d = {}
            for i, h in enumerate(header):
                key = h if h else "---"
                d[key] = r[i] if i < len(r) else ""
            out.append(d)
        return out
    with open(path, "r", encoding="utf-8-sig") as fh:
        data = json.load(fh)
    if isinstance(data, list):
        return [dict(r) for r in data if isinstance(r, dict)]
    if isinstance(data, dict):
        if isinstance(data.get("rows"), list):
            return [dict(r) for r in data["rows"]]
        out = []
        for k, v in data.items():
            if isinstance(v, dict):
                r = dict(v)
                r.setdefault("Name", k)
                out.append(r)
        return out
    return []


def _norm(key):
    return re.sub(r"[^a-z0-9]", "", str(key).lower())


def get(row, *aliases, default=None):
    """Case/underscore-insensitive column lookup. First alias that exists wins."""
    normed = {_norm(k): k for k in row.keys()}
    for a in aliases:
        k = normed.get(_norm(a))
        if k is not None:
            v = row[k]
            if v is None or (isinstance(v, str) and v.strip() == ""):
                continue
            return v
    return default


def has(row, *aliases):
    normed = {_norm(k) for k in row.keys()}
    return any(_norm(a) in normed for a in aliases)


def to_float(v, default=0.0):
    if v is None:
        return default
    if isinstance(v, (int, float)):
        return float(v)
    try:
        return float(str(v).strip())
    except ValueError:
        return default


def to_bool(v):
    if isinstance(v, bool):
        return v
    return str(v).strip().lower() in ("1", "true", "yes", "y")


_VEC_RE = re.compile(r"([XYZ])\s*=\s*(-?[0-9.eE+-]+)")


def parse_vector(v):
    """Parse '(X=1,Y=2,Z=3)', '1,2,3', '[1,2,3]', a dict or list into (x, y, z)."""
    if v is None:
        return None
    if isinstance(v, dict):
        return (to_float(get(v, "X")), to_float(get(v, "Y")), to_float(get(v, "Z")))
    if isinstance(v, (list, tuple)) and len(v) >= 3:
        return (to_float(v[0]), to_float(v[1]), to_float(v[2]))
    s = str(v)
    m = dict(_VEC_RE.findall(s))
    if m:
        return (to_float(m.get("X")), to_float(m.get("Y")), to_float(m.get("Z")))
    parts = [p for p in re.split(r"[,\s;\[\]()]+", s) if p]
    if len(parts) >= 3:
        return (to_float(parts[0]), to_float(parts[1]), to_float(parts[2]))
    return None


def get_vector(row, struct_aliases, x_aliases, y_aliases, z_aliases):
    """Vector from either a struct column ('Center') or three scalar columns."""
    v = parse_vector(get(row, *struct_aliases)) if struct_aliases else None
    if v is not None:
        return v
    if has(row, *x_aliases) or has(row, *y_aliases) or has(row, *z_aliases):
        return (to_float(get(row, *x_aliases)), to_float(get(row, *y_aliases)), to_float(get(row, *z_aliases)))
    return None


def row_level(row):
    v = get(row, "Level", "LevelId", "LevelID", "Map", "MapId")
    return str(v).strip().lower() if v is not None else None


def rows_for_level(rows, level_id):
    """Rows tagged with this level. If a table has no level column, use the row-name prefix."""
    level_id = level_id.lower()
    out = []
    for r in rows:
        lv = row_level(r)
        if lv is None:
            rn = str(get(r, "---", "Name", "RowName", default="")).lower()
            lv = re.split(r"[._]|__", rn)[0] if rn else None
        if lv == level_id:
            out.append(r)
    return out


def strip_level_prefix(name, level_id):
    for sep in ("__", ".", ":", "_"):
        p = level_id + sep
        if name.lower().startswith(p):
            return name[len(p):]
    return name


# --------------------------------------------------------------------------
# Editor helpers (only valid inside the editor)
# --------------------------------------------------------------------------

def set_prop_smart(obj, name, value):
    """Set an editor property, converting str values to the property's real type.

    Handles bool/int/float/Name/Text/str/enum. Returns True on success.
    Silently tries snake_case and the raw name.
    """
    if not IN_EDITOR or obj is None:
        return False
    names = [name]
    snake = re.sub(r"(?<!^)(?=[A-Z])", "_", name).lower()
    if snake not in names:
        names.append(snake)
    for n in names:
        try:
            current = obj.get_editor_property(n)
        except Exception:
            continue
        try:
            v = value
            if isinstance(current, bool):
                v = to_bool(value)
            elif isinstance(current, unreal.EnumBase):
                enum_cls = type(current)
                key = re.sub(r"[^A-Za-z0-9]", "_", str(value)).upper()
                v = getattr(enum_cls, key, None)
                if v is None:  # try a suffix match, e.g. 'hack' -> BMIK_HACK / HACK
                    for attr in dir(enum_cls):
                        if attr.upper().endswith(key):
                            v = getattr(enum_cls, attr)
                            break
                if v is None:
                    warn("Enum %s has no value matching '%s'" % (enum_cls.__name__, value))
                    return False
            elif isinstance(current, int):
                v = int(to_float(value))
            elif isinstance(current, float):
                v = to_float(value)
            elif isinstance(current, unreal.Name):
                v = unreal.Name(str(value))
            elif isinstance(current, unreal.Text):
                v = unreal.Text(str(value))
            obj.set_editor_property(n, v)
            return True
        except Exception as exc:  # pragma: no cover - editor only
            warn("Could not set %s.%s = %r (%s)" % (obj.get_name(), n, value, exc))
            return False
    return False


def ensure_directory(asset_dir):
    if IN_EDITOR and not unreal.EditorAssetLibrary.does_directory_exist(asset_dir):
        unreal.EditorAssetLibrary.make_directory(asset_dir)


def editor_actor_subsystem():
    # VERSION NOTE: EditorActorSubsystem exists from UE 5.0. On 4.27 use
    # unreal.EditorLevelLibrary.spawn_actor_from_class(...) instead.
    return unreal.get_editor_subsystem(unreal.EditorActorSubsystem)


def level_editor_subsystem():
    # VERSION NOTE: LevelEditorSubsystem exists from UE 5.0 (new_level, load_level,
    # save_current_level). EditorLevelLibrary has deprecated equivalents.
    return unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)


def editor_world():
    try:
        return unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world()
    except Exception:
        return unreal.EditorLevelLibrary.get_editor_world()
