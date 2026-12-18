"""Create / refresh the BLACK MERIDIAN DataTable assets from the exported CSV/JSON files.

Run inside the Unreal Editor (Output Log, "Cmd" mode):

    py "<Project>/Scripts/import_datatables.py"
    py "<Project>/Scripts/import_datatables.py" --data "D:/BlackMeridian/unreal/Content/Data" --only DT_LevelBlocks,DT_LevelMarkers

or from the "Python" console mode:

    import import_datatables; import_datatables.run()

What it does, per DT_<Table>.json|csv found in the data folder:
  1. Resolves the row struct /Script/BlackMeridian.BM<Something>Row (C++ module must be
     compiled and loaded - see unreal/README.md).
  2. Creates /Game/Data/DT_<Table> (or reuses it if it already has the same row struct)
     and fills it from the file. JSON is preferred (it is the exporter's preferred import
     path), CSV is the fallback.
  3. Saves the asset and, at the end, prints a [/Script/BlackMeridian.BMSettings] block
     for Config/DefaultGame.ini and fills the in-memory Project Settings for this session.

Written without access to Unreal (see unreal/README.md). Every engine call that changed
names across 5.x versions is wrapped in a fallback and marked "VERSION NOTE".
"""

import os
import sys

try:
    _HERE = os.path.dirname(os.path.abspath(__file__))
except NameError:  # pasted into the console
    _HERE = None
if _HERE and _HERE not in sys.path:
    sys.path.insert(0, _HERE)

import bm_common as bm  # noqa: E402

try:
    import unreal  # noqa: E402
except ImportError:  # pragma: no cover
    unreal = None


# Table file stem -> (row struct name without the F prefix, BMSettings property or None).
# Source of truth: unreal/Content/Data/README.md (U1) and Source/BlackMeridian (U2).
TABLES = {
    "DT_Missions":        ("BMMissionRow",        "MissionsTable"),
    "DT_MissionSteps":    ("BMMissionStepRow",    "MissionStepsTable"),
    "DT_MissionActions":  ("BMMissionActionRow",  "MissionActionsTable"),
    "DT_Dialogue":        ("BMDialogueRow",       "DialogueTable"),
    "DT_Characters":      ("BMCharacterRow",      "CharactersTable"),
    "DT_Barks":           ("BMBarkRow",           "BarksTable"),
    "DT_Codex":           ("BMCodexRow",          "CodexTable"),
    "DT_Weapons":         ("BMWeaponRow",         "WeaponsTable"),
    "DT_EnemyTypes":      ("BMEnemyTypeRow",      "EnemyTypesTable"),
    "DT_Levels":          ("BMLevelRow",          None),
    "DT_LevelMarkers":    ("BMLevelMarkerRow",    "LevelMarkersTable"),
    "DT_LevelBlocks":     ("BMLevelBlockRow",     "LevelBlocksTable"),
    "DT_LevelProps":      ("BMLevelPropRow",      "LevelPropsTable"),
    "DT_Interactables":   ("BMInteractableRow",   "InteractablesTable"),
    "DT_Pickups":         ("BMPickupRow",         "PickupsTable"),
    "DT_LevelLights":     ("BMLevelLightRow",     None),
}

MODULE_SCRIPT_PATH = "/Script/BlackMeridian"


# --------------------------------------------------------------------------
# Row struct lookup
# --------------------------------------------------------------------------

def _guess_struct_names(table_name):
    """DT_LevelBlocks -> [BMLevelBlocksRow, BMLevelBlockRow]; used for tables not in TABLES."""
    stem = table_name[3:] if table_name.upper().startswith("DT_") else table_name
    names = ["BM%sRow" % stem]
    if stem.endswith("ies"):
        names.append("BM%syRow" % stem[:-3])
    elif stem.endswith("s"):
        names.append("BM%sRow" % stem[:-1])
    return names


def find_row_struct(struct_name):
    """Return the UScriptStruct for e.g. 'BMLevelBlockRow', or None."""
    # 1) Python-exposed type (USTRUCT(BlueprintType) structs appear as unreal.BMLevelBlockRow).
    py_type = getattr(unreal, struct_name, None)
    if py_type is not None:
        try:
            return py_type.static_struct()
        except Exception:
            pass
    # 2) Load by object path. VERSION NOTE: unreal.load_object(None, path) works on 5.x;
    #    on some builds find_object is needed for native script structs.
    path = "%s.%s" % (MODULE_SCRIPT_PATH, struct_name)
    for loader in (unreal.load_object, unreal.find_object):
        try:
            s = loader(None, path)
            if s is not None:
                return s
        except Exception:
            pass
    return None


def _available_bm_structs():
    return sorted(n for n in dir(unreal) if n.startswith("BM") and n.endswith("Row"))


# --------------------------------------------------------------------------
# Import
# --------------------------------------------------------------------------

def _import_with_task(file_path, table_name, row_struct):
    """Preferred: AssetImportTask + CSVImportFactory/ReimportDataTableFactory.

    Keeps the source file path on the asset, so 'Reimport' in the Content Browser works later.
    Only used for CSV: JSON goes through DataTableFactory + fill_data_table_from_json_file,
    because the automated import path for .json DataTables differs between 5.x versions.
    """
    task = unreal.AssetImportTask()
    task.set_editor_property("filename", file_path)
    task.set_editor_property("destination_path", bm.DATA_ASSET_PATH)
    task.set_editor_property("destination_name", table_name)
    task.set_editor_property("replace_existing", True)
    task.set_editor_property("automated", True)
    task.set_editor_property("save", True)

    factory = unreal.CSVImportFactory()
    settings = unreal.CSVImportSettings()
    settings.set_editor_property("import_row_struct", row_struct)
    # VERSION NOTE: enum is unreal.CSVImportType.ECSV_DATA_TABLE in 5.0-5.4.
    settings.set_editor_property("import_type", unreal.CSVImportType.ECSV_DATA_TABLE)
    factory.set_editor_property("automated_import_settings", settings)
    task.set_editor_property("factory", factory)

    unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])
    asset_path = "%s/%s" % (bm.DATA_ASSET_PATH, table_name)
    return unreal.EditorAssetLibrary.load_asset(asset_path)


def _create_or_get_table(table_name, row_struct):
    """DataTableFactory path: create the asset (or reuse one with the same struct)."""
    asset_path = "%s/%s" % (bm.DATA_ASSET_PATH, table_name)
    if unreal.EditorAssetLibrary.does_asset_exist(asset_path):
        dt = unreal.EditorAssetLibrary.load_asset(asset_path)
        current = None
        try:
            current = dt.get_editor_property("row_struct")
        except Exception:
            pass
        if isinstance(dt, unreal.DataTable) and (current is None or current == row_struct):
            return dt
        bm.warn("%s exists with a different row struct (%s); recreating it." % (asset_path, current))
        unreal.EditorAssetLibrary.delete_asset(asset_path)

    factory = unreal.DataTableFactory()
    # VERSION NOTE: the factory property is 'struct' (UDataTableFactory::Struct) in 5.x.
    factory.set_editor_property("struct", row_struct)
    tools = unreal.AssetToolsHelpers.get_asset_tools()
    return tools.create_asset(table_name, bm.DATA_ASSET_PATH, unreal.DataTable, factory)


def import_table(data_dir, table_name, struct_name=None, prefer="json"):
    """Import one table. Returns the DataTable asset or None."""
    candidates = [struct_name] if struct_name else []
    if table_name in TABLES:
        candidates.append(TABLES[table_name][0])
    candidates += _guess_struct_names(table_name)

    row_struct = None
    for name in candidates:
        if name:
            row_struct = find_row_struct(name)
            if row_struct is not None:
                break
    if row_struct is None:
        bm.error("No row struct for %s (tried %s). Is the BlackMeridian C++ module compiled and "
                 "loaded? Python-visible BM*Row types: %s"
                 % (table_name, ", ".join(c for c in candidates if c), _available_bm_structs() or "none"))
        return None

    json_path = os.path.join(data_dir, table_name + ".json")
    csv_path = os.path.join(data_dir, table_name + ".csv")
    order = [json_path, csv_path] if prefer == "json" else [csv_path, json_path]
    order = [p for p in order if os.path.isfile(p)]
    if not order:
        bm.warn("No %s.json/.csv in %s - skipped." % (table_name, data_dir))
        return None

    for path in order:
        dt = None
        ok = False
        try:
            if path.endswith(".csv"):
                try:
                    dt = _import_with_task(path, table_name, row_struct)
                    ok = isinstance(dt, unreal.DataTable) and len(
                        unreal.DataTableFunctionLibrary.get_data_table_row_names(dt)) > 0
                except Exception as exc:
                    bm.warn("Automated CSV import failed for %s (%s); falling back to fill_from_csv." % (table_name, exc))
                if not ok:
                    dt = _create_or_get_table(table_name, row_struct)
                    # VERSION NOTE: editor-only BlueprintCallable, 4.22+ / 5.x.
                    ok = unreal.DataTableFunctionLibrary.fill_data_table_from_csv_file(dt, path)
            else:
                dt = _create_or_get_table(table_name, row_struct)
                ok = unreal.DataTableFunctionLibrary.fill_data_table_from_json_file(dt, path)
        except Exception as exc:
            bm.warn("Import of %s failed: %s" % (path, exc))
            ok = False
        if ok and dt is not None:
            rows = unreal.DataTableFunctionLibrary.get_data_table_row_names(dt)
            unreal.EditorAssetLibrary.save_loaded_asset(dt, only_if_is_dirty=False)
            bm.log("%-20s <- %s  (%d rows, struct %s)" % (table_name, os.path.basename(path), len(rows), row_struct.get_name()))
            return dt
        bm.warn("Could not fill %s from %s; check the Output Log for per-column import warnings." % (table_name, path))
    return None


def _apply_settings(imported):
    """Point Project Settings > Game > Black Meridian at the new tables (this session) and print
    the ini lines that make it permanent."""
    lines = ["[/Script/BlackMeridian.BMSettings]"]
    settings_cls = getattr(unreal, "BMSettings", None)
    cdo = None
    if settings_cls is not None:
        try:
            cdo = unreal.get_default_object(settings_cls)
        except Exception:
            cdo = None
    for table_name, dt in imported.items():
        prop = TABLES.get(table_name, (None, None))[1]
        if not prop or dt is None:
            continue
        path = dt.get_path_name()  # /Game/Data/DT_Missions.DT_Missions
        lines.append("%s=%s" % (prop, path))
        if cdo is not None:
            bm.set_prop_smart(cdo, prop, dt)  # soft pointer accepts the loaded object
    bm.log("Add (or check) these lines in Config/DefaultGame.ini so the tables survive an editor "
           "restart, or set them in Project Settings > Game > Black Meridian:\n" + "\n".join(lines))


def run(data_dir=None, only=None, prefer="json"):
    """Import every DT_* file found (or just the names in `only`)."""
    if unreal is None:
        raise RuntimeError("Run this inside the Unreal Editor (Output Log > Cmd: py \"...import_datatables.py\").")
    data_dir = bm.find_data_dir(data_dir)
    if not data_dir:
        bm.error("No exported data found. Run `node unreal/Tools/export.mjs` in the repo, then copy "
                 "unreal/Content/Data into <Project>/Content/Data or pass --data <folder>.")
        return {}
    bm.ensure_directory(bm.DATA_ASSET_PATH)

    names = set()
    for f in os.listdir(data_dir):
        stem, ext = os.path.splitext(f)
        if ext.lower() in (".csv", ".json") and stem.upper().startswith("DT_"):
            names.add(stem)
    if only:
        wanted = {n.strip() for n in (only.split(",") if isinstance(only, str) else only)}
        names = {n for n in names if n in wanted}
    # Known tables first, in a stable order, then anything new the exporter added.
    ordered = [n for n in TABLES if n in names] + sorted(n for n in names if n not in TABLES)

    bm.log("Importing %d tables from %s" % (len(ordered), data_dir))
    imported = {}
    with unreal.ScopedSlowTask(len(ordered), "Importing BLACK MERIDIAN DataTables") as task:
        task.make_dialog(True)
        for name in ordered:
            if task.should_cancel():
                bm.warn("Cancelled.")
                break
            task.enter_progress_frame(1, name)
            imported[name] = import_table(data_dir, name, prefer=prefer)
    failed = [n for n, dt in imported.items() if dt is None]
    _apply_settings(imported)
    if failed:
        bm.error("Failed: %s" % ", ".join(failed))
    else:
        bm.log("All %d tables imported into %s." % (len(imported), bm.DATA_ASSET_PATH))
    return imported


def _main(argv):
    import argparse
    p = argparse.ArgumentParser(prog="import_datatables.py")
    p.add_argument("--data", help="folder with DT_*.json/csv (default: <Project>/Content/Data)")
    p.add_argument("--only", help="comma-separated table names, e.g. DT_LevelBlocks,DT_LevelMarkers")
    p.add_argument("--prefer", choices=["json", "csv"], default="json")
    args = p.parse_args(argv)
    run(args.data, args.only, args.prefer)


if __name__ == "__main__":
    _main(sys.argv[1:])
