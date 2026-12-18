#!/usr/bin/env node
// BLACK MERIDIAN -> Unreal Engine 5 DataTable exporter (U1).
//
//   node unreal/Tools/export.mjs [--game <game dir>] [--out <data dir>] [--quiet]
//
// Imports the browser game's data modules straight from game/src (file URLs, no
// bundler, zero dependencies) and writes UE-import-ready DataTables to
// unreal/Content/Data/ as both DT_<Table>.json (array of objects keyed by "Name")
// and DT_<Table>.csv (RFC 4180, first column = RowName).
//
// The column list of every table below is the authoritative C++ USTRUCT layout and is
// mirrored in unreal/Content/Data/README.md — keep them in sync.
//
// Coordinate conversion (game three.js: Y-up, right-handed, metres, yaw radians with
// 0 looking down -Z and +yaw turning left) -> UE (Z-up, left-handed, cm, yaw degrees
// with 0 looking down +X and +yaw turning right):
//   UE.X = -z * 100     UE.Y = x * 100     UE.Z = y * 100     UE.Yaw = -(yaw * 180 / PI)
// Proof for yaw: game forward (-sin a, 0, -cos a) -> UE (cos a, -sin a, 0) == UE yaw -a.
//
// Generic by design: the source files are still growing, so unknown fields are kept in
// an ExtraJson column, maps-or-arrays are both accepted, and a source module that fails
// to import only skips the tables that depend on it (exit code 1, old files untouched).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// ---------------------------------------------------------------------------------
// CLI / paths
// ---------------------------------------------------------------------------------
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const argv = process.argv.slice(2);
const arg = (flag, def) => { const i = argv.indexOf(flag); return i >= 0 && argv[i + 1] ? argv[i + 1] : def; };
const GAME_DIR = path.resolve(arg('--game', path.join(ROOT, 'game')));
const SRC = path.join(GAME_DIR, 'src');
const OUT = path.resolve(arg('--out', path.join(ROOT, 'unreal', 'Content', 'Data')));
const QUIET = argv.includes('--quiet');

const warnings = [];
const warn = (msg) => warnings.push(msg);
const failures = [];

async function load(rel, exportName) {
  const file = path.join(SRC, rel);
  try {
    const mod = await import(pathToFileURL(file).href);
    if (exportName && !(exportName in mod)) throw new Error(`export '${exportName}' not found`);
    return exportName ? mod[exportName] : mod;
  } catch (err) {
    failures.push(`${rel}: ${err && err.message ? err.message.split('\n')[0] : err}`);
    return undefined;
  }
}

// ---------------------------------------------------------------------------------
// Value helpers
// ---------------------------------------------------------------------------------
const M2CM = 100;
const RAD2DEG = 180 / Math.PI;
const round = (v, d = 4) => { const p = 10 ** d; const r = Math.round(v * p) / p; return Object.is(r, -0) ? 0 : r; };
const num = (v, def = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v.trim() !== '' && Number.isFinite(+v) ? +v : def));
const str = (v) => (v === undefined || v === null ? '' : String(v));
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** Reads {x,y,z} or [x,y,z] (game metres, Y-up). */
function vec3(p, def = { x: 0, y: 0, z: 0 }) {
  if (Array.isArray(p)) return { x: num(p[0]), y: num(p[1]), z: num(p[2]) };
  if (isObj(p)) return { x: num(p.x), y: num(p.y), z: num(p.z) };
  return { ...def };
}
/** Game position (m, Y-up RH) -> UE location (cm, Z-up LH). */
const toUE = (p) => ({ X: round(-p.z * M2CM), Y: round(p.x * M2CM), Z: round(p.y * M2CM) });
/** Game half-size (m) -> UE box extent (cm). Axis-remapped, always positive. */
const extentUE = (h) => ({ X: round(Math.abs(h.z) * M2CM), Y: round(Math.abs(h.x) * M2CM), Z: round(Math.abs(h.y) * M2CM) });
/** Game yaw (rad, +left) -> UE yaw (deg, +right), normalised to (-180, 180]. */
function yawUE(rad) {
  let d = -num(rad) * RAD2DEG;
  d = ((d % 360) + 360) % 360; if (d > 180) d -= 360;
  return round(d);
}
const cm = (m) => round(num(m) * M2CM);

/** JSON with functions / undefined / non-finite numbers dropped (raw game units). */
function json(v) {
  return JSON.stringify(v === undefined ? null : v, (k, val) => {
    if (typeof val === 'function') return undefined;
    if (typeof val === 'number' && !Number.isFinite(val)) return null;
    return val;
  });
}
/** Every own key of obj not in `known`, as a JSON object string. */
function extra(obj, known, add = {}) {
  const out = {};
  if (isObj(obj)) for (const [k, v] of Object.entries(obj)) if (!known.includes(k) && typeof v !== 'function' && v !== undefined) out[k] = v;
  for (const [k, v] of Object.entries(add)) if (v !== undefined && !(isObj(v) && !Object.keys(v).length)) out[k] = v;
  return json(out);
}
const safeKey = (s) => str(s).replace(/[^A-Za-z0-9_]/g, '_') || '_';
const key = (...parts) => parts.map(safeKey).join('__');
const pad = (n, w) => String(n).padStart(w, '0');
/** Accepts {id: def} or [{id, ...}] -> [[id, def]]. */
function entries(coll, idField = 'id') {
  if (Array.isArray(coll)) return coll.filter(isObj).map((d, i) => [str(d[idField] ?? `item_${i}`), d]);
  if (isObj(coll)) return Object.entries(coll).filter(([, d]) => isObj(d)).map(([k, d]) => [str(d[idField] ?? k), d]);
  return [];
}
const defaultDuration = (text) => round(clamp(1.4 + 0.055 * str(text).length, 2, 9), 3);
const isActionList = (v) => Array.isArray(v) && v.length > 0 && v.every((a) => isObj(a) && typeof a.type === 'string');

// ---------------------------------------------------------------------------------
// Table model + writers
// ---------------------------------------------------------------------------------
// Column types: FString FName FText float int32 bool FVector TArray<FString>
class Table {
  constructor(name, struct, columns, source) {
    Object.assign(this, { name, struct, columns, source, rows: [], keys: new Set() });
  }
  add(rowName, values) {
    let rn = safeKey(rowName);
    if (this.keys.has(rn)) {
      let i = 2; while (this.keys.has(`${rn}_${i}`)) i++;
      warn(`${this.name}: duplicate row name '${rn}' renamed to '${rn}_${i}'`);
      rn = `${rn}_${i}`;
    }
    this.keys.add(rn);
    const row = { Name: rn };
    for (const [col, type] of this.columns) row[col] = coerce(values[col], type);
    for (const k of Object.keys(values)) if (!this.columns.some(([c]) => c === k)) throw new Error(`${this.name}: unknown column '${k}' (exporter bug)`);
    this.rows.push(row);
  }
}
function coerce(v, type) {
  switch (type) {
    case 'float': return round(num(v), 4);
    case 'int32': return Math.trunc(num(v));
    case 'bool': return !!v;
    case 'FVector': return isObj(v) && 'X' in v ? { X: round(num(v.X)), Y: round(num(v.Y)), Z: round(num(v.Z)) } : { X: 0, Y: 0, Z: 0 };
    case 'TArray<FString>': return (Array.isArray(v) ? v : v == null ? [] : [v]).map((s) => (isObj(s) ? json(s) : str(s)));
    default: return str(v); // FString / FName / FText
  }
}
function csvCell(v, type) {
  let s;
  if (type === 'bool') s = v ? 'True' : 'False';
  else if (type === 'FVector') s = `(X=${v.X},Y=${v.Y},Z=${v.Z})`;
  else if (type === 'TArray<FString>') s = `(${v.map((e) => `"${e.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n')}"`).join(',')})`;
  else s = String(v);
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function writeTable(t) {
  const header = ['Name', ...t.columns.map(([c]) => c)].map((h) => csvCell(h, 'FString')).join(',');
  const lines = t.rows.map((r) => [csvCell(r.Name, 'FName'), ...t.columns.map(([c, ty]) => csvCell(r[c], ty))].join(','));
  fs.writeFileSync(path.join(OUT, `${t.name}.csv`), '\uFEFF' + [header, ...lines].join('\r\n') + '\r\n', 'utf8');
  fs.writeFileSync(path.join(OUT, `${t.name}.json`), JSON.stringify(t.rows, null, 2) + '\n', 'utf8');
}

// ---------------------------------------------------------------------------------
// Schemas (authoritative — mirrored in Content/Data/README.md)
// ---------------------------------------------------------------------------------
const T = {
  missions: new Table('DT_Missions', 'FBMMissionRow', [
    ['Order', 'int32'], ['Act', 'int32'], ['ActTitle', 'FText'], ['Title', 'FText'], ['Location', 'FText'], ['Dateline', 'FText'],
    ['LevelId', 'FName'], ['TimeOfDay', 'FName'], ['Weather', 'FName'], ['PlayerStart', 'FName'],
    ['Primary', 'FName'], ['Secondary', 'FName'], ['Frags', 'int32'], ['Flashes', 'int32'],
    ['Intel', 'TArray<FString>'], ['BriefingObjectives', 'TArray<FString>'], ['StepCount', 'int32'], ['ExtraJson', 'FString'],
  ], 'campaign'),
  steps: new Table('DT_MissionSteps', 'FBMMissionStepRow', [
    ['Mission', 'FName'], ['Order', 'int32'], ['StepId', 'FName'], ['Objective', 'FText'], ['Marker', 'FName'],
    ['bOptional', 'bool'], ['TimeLimit', 'float'], ['FailReason', 'FText'], ['CompleteType', 'FName'],
    ['CompleteJson', 'FString'], ['FailIfJson', 'FString'], ['ExtraJson', 'FString'],
  ], 'campaign'),
  actions: new Table('DT_MissionActions', 'FBMMissionActionRow', [
    ['Mission', 'FName'], ['Step', 'FName'], ['StepOrder', 'int32'], ['Phase', 'FName'], ['Order', 'int32'],
    ['ActionType', 'FName'], ['ParamsJson', 'FString'],
  ], 'campaign'),
  dialogue: new Table('DT_Dialogue', 'FBMDialogueRow', [
    ['Mission', 'FName'], ['Step', 'FName'], ['Phase', 'FName'], ['Order', 'int32'], ['ActionRow', 'FName'],
    ['LineIndex', 'int32'], ['Speaker', 'FName'], ['Text', 'FText'], ['Duration', 'float'],
    ['bExplicitDuration', 'bool'], ['Channel', 'FName'], ['bWait', 'bool'],
  ], 'campaign'),
  characters: new Table('DT_Characters', 'FBMCharacterRow', [
    ['DisplayName', 'FText'], ['Callsign', 'FText'], ['Role', 'FText'], ['ColorHex', 'FString'],
    ['VoicePitch', 'float'], ['VoiceRate', 'float'], ['Bio', 'FText'], ['ExtraJson', 'FString'],
  ], 'campaign'),
  barks: new Table('DT_Barks', 'FBMBarkRow', [
    ['Category', 'FName'], ['Subcategory', 'FName'], ['Index', 'int32'], ['Line', 'FText'], ['Speaker', 'FName'],
  ], 'campaign'),
  codex: new Table('DT_Codex', 'FBMCodexRow', [
    ['Order', 'int32'], ['Title', 'FText'], ['Text', 'FText'], ['UnlockAfter', 'FName'], ['Category', 'FName'], ['ExtraJson', 'FString'],
  ], 'campaign'),
  weapons: new Table('DT_Weapons', 'FBMWeaponRow', [
    ['DisplayName', 'FText'], ['Slot', 'FName'], ['FireMode', 'FName'], ['Rpm', 'float'], ['Pellets', 'int32'],
    ['MagSize', 'int32'], ['ReserveMax', 'int32'], ['ReloadTime', 'float'], ['ReloadEmptyTime', 'float'],
    ['AdsTime', 'float'], ['AdsFov', 'float'], ['HipSpread', 'float'], ['AdsSpread', 'float'], ['Range', 'float'],
    ['EquipTime', 'float'], ['Scope', 'FName'], ['Sound', 'FName'], ['TracerEvery', 'int32'],
    ['DamageBase', 'float'], ['DamageHeadMult', 'float'], ['DamageMin', 'float'],
    ['DamageFalloffStart', 'float'], ['DamageFalloffEnd', 'float'],
    ['RecoilVertical', 'float'], ['RecoilHorizontal', 'float'], ['RecoilRecovery', 'float'], ['ExtraJson', 'FString'],
  ], 'weapons'),
  enemies: new Table('DT_EnemyTypes', 'FBMEnemyTypeRow', [
    ['DisplayName', 'FText'], ['Hp', 'float'], ['Armor', 'float'], ['Speed', 'float'], ['WeaponId', 'FName'],
    ['Accuracy', 'float'], ['Reaction', 'float'], ['ExtraJson', 'FString'],
  ], 'enemies'),
  levels: new Table('DT_Levels', 'FBMLevelRow', [
    ['DisplayName', 'FText'], ['TimeOfDay', 'FName'], ['BoundsMin', 'FVector'], ['BoundsMax', 'FVector'],
    ['GroundMaterial', 'FName'], ['ExtraJson', 'FString'],
  ], 'levels'),
  markers: new Table('DT_LevelMarkers', 'FBMLevelMarkerRow', [
    ['Level', 'FName'], ['MarkerName', 'FName'], ['X', 'float'], ['Y', 'float'], ['Z', 'float'], ['Yaw', 'float'],
    ['SpawnGroup', 'FName'], ['SpawnIndex', 'int32'],
  ], 'levels'),
  blocks: new Table('DT_LevelBlocks', 'FBMLevelBlockRow', [
    ['Level', 'FName'], ['Index', 'int32'], ['Center', 'FVector'], ['Extent', 'FVector'], ['Material', 'FName'],
    ['UvScale', 'float'], ['bNoCollide', 'bool'], ['bNoShadow', 'bool'], ['bCollisionOnly', 'bool'],
  ], 'levels'),
  props: new Table('DT_LevelProps', 'FBMLevelPropRow', [
    ['Level', 'FName'], ['Index', 'int32'], ['Kind', 'FName'], ['X', 'float'], ['Y', 'float'], ['Z', 'float'],
    ['Yaw', 'float'], ['Scale', 'float'], ['bDynamic', 'bool'], ['ExtraJson', 'FString'],
  ], 'levels'),
  interactables: new Table('DT_Interactables', 'FBMInteractableRow', [
    ['Level', 'FName'], ['InteractId', 'FName'], ['Kind', 'FName'], ['Marker', 'FName'], ['Duration', 'float'],
    ['Prompt', 'FText'], ['Radius', 'float'], ['X', 'float'], ['Y', 'float'], ['Z', 'float'], ['Yaw', 'float'], ['ExtraJson', 'FString'],
  ], 'levels'),
  pickups: new Table('DT_Pickups', 'FBMPickupRow', [
    ['Level', 'FName'], ['Index', 'int32'], ['Kind', 'FName'], ['Marker', 'FName'], ['WeaponId', 'FName'],
    ['Amount', 'float'], ['X', 'float'], ['Y', 'float'], ['Z', 'float'], ['ExtraJson', 'FString'],
  ], 'levels'),
  lights: new Table('DT_LevelLights', 'FBMLevelLightRow', [
    ['Level', 'FName'], ['Index', 'int32'], ['X', 'float'], ['Y', 'float'], ['Z', 'float'], ['ColorHex', 'FString'],
    ['Intensity', 'float'], ['Distance', 'float'], ['bCastShadow', 'bool'],
  ], 'levels'),
};

// ---------------------------------------------------------------------------------
// Load sources
// ---------------------------------------------------------------------------------
const CAMPAIGN = await load('story/campaign.js', 'CAMPAIGN');
const WEAPONS = await load('weapons/weaponDefs.js', 'WEAPONS');
const ENEMY_TYPES = await load('ai/enemyTypes.js', 'ENEMY_TYPES');
const LEVELS = await load('world/levels.js', 'LEVELS');
const propsMod = await (async () => { try { return await import(pathToFileURL(path.join(SRC, 'objects/props.js')).href); } catch { return {}; } })();
const DYNAMIC_PROP_KINDS = Array.isArray(propsMod.DYNAMIC_PROP_KINDS) ? propsMod.DYNAMIC_PROP_KINDS : ['barrel_explosive'];
const ok = { campaign: !!CAMPAIGN, weapons: !!WEAPONS, enemies: !!ENEMY_TYPES, levels: !!LEVELS };

// ---------------------------------------------------------------------------------
// Campaign: missions, steps, actions, dialogue
// ---------------------------------------------------------------------------------
const colorHex = (c) => {
  if (typeof c === 'number' && Number.isFinite(c)) return '#' + (c >>> 0 & 0xffffff).toString(16).padStart(6, '0');
  const s = str(c).trim();
  if (/^#?[0-9a-f]{3}$/i.test(s)) return '#' + s.replace('#', '').split('').map((ch) => ch + ch).join('').toLowerCase();
  if (/^#?[0-9a-f]{6}$/i.test(s)) return '#' + s.replace('#', '').toLowerCase();
  if (/^0x[0-9a-f]{6}$/i.test(s)) return '#' + s.slice(2).toLowerCase();
  return s;
};

function exportCampaign(C) {
  const acts = Array.isArray(C.acts) ? C.acts : [];
  const actTitle = (n) => str((acts.find((a) => num(a?.id, NaN) === num(n, NaN)) || {}).title);
  const dlgOrder = new Map(); // mission -> next dialogue order

  const addLine = (mission, step, phase, actionRow, lineIndex, line, channel, wait) => {
    const l = typeof line === 'string' ? { text: line } : isObj(line) ? line : { text: str(line) };
    const order = dlgOrder.get(mission) ?? 0; dlgOrder.set(mission, order + 1);
    const explicit = typeof l.duration === 'number' && Number.isFinite(l.duration);
    T.dialogue.add(key(mission, 'D' + pad(order, 4)), {
      Mission: mission, Step: step, Phase: phase, Order: order, ActionRow: actionRow, LineIndex: lineIndex,
      Speaker: l.speaker, Text: l.text ?? l.line, Duration: explicit ? l.duration : defaultDuration(l.text ?? l.line),
      bExplicitDuration: explicit, Channel: l.channel ?? channel, bWait: wait,
    });
  };
  const addActions = (mission, step, stepOrder, phase, list) => {
    (Array.isArray(list) ? list : []).forEach((a, i) => {
      if (!isObj(a)) return;
      const rowName = key(mission, step || '_mission', phase, pad(i, 3));
      const { type, ...params } = a;
      if (type === 'dialogue') {
        const lines = Array.isArray(a.lines) ? a.lines : [];
        delete params.lines; params.lineCount = lines.length;
        T.actions.add(rowName, { Mission: mission, Step: step, StepOrder: stepOrder, Phase: phase, Order: i, ActionType: type, ParamsJson: json(params) });
        lines.forEach((ln, li) => addLine(mission, step, phase, safeKey(rowName), li, ln, a.channel ?? 'radio', a.wait ?? true));
      } else {
        T.actions.add(rowName, { Mission: mission, Step: step, StepOrder: stepOrder, Phase: phase, Order: i, ActionType: type, ParamsJson: json(params) });
      }
    });
  };

  (Array.isArray(C.missions) ? C.missions : []).forEach((m, mi) => {
    if (!isObj(m)) return;
    const id = str(m.id || `mission_${mi}`);
    const b = isObj(m.briefing) ? m.briefing : {};
    const lo = isObj(m.loadout) ? m.loadout : {};
    const gr = isObj(lo.grenades) ? lo.grenades : {};
    const steps = Array.isArray(m.steps) ? m.steps : [];
    const known = ['id', 'act', 'title', 'location', 'dateline', 'levelId', 'timeOfDay', 'weather', 'briefing', 'loadout', 'playerStart', 'intro', 'steps', 'outro'];
    const listKeys = Object.keys(m).filter((k) => k !== 'steps' && (k === 'intro' || isActionList(m[k])));
    T.missions.add(id, {
      Order: mi, Act: m.act, ActTitle: actTitle(m.act), Title: m.title, Location: m.location, Dateline: m.dateline,
      LevelId: m.levelId, TimeOfDay: m.timeOfDay, Weather: m.weather, PlayerStart: m.playerStart || 'player_start',
      Primary: lo.primary, Secondary: lo.secondary, Frags: gr.frag, Flashes: gr.flash,
      Intel: b.intel, BriefingObjectives: b.objectives, StepCount: steps.length,
      ExtraJson: extra(m, [...known, ...listKeys], {
        briefing: JSON.parse(extra(b, ['lines', 'intel', 'objectives'])),
        loadout: JSON.parse(extra(lo, ['primary', 'secondary', 'grenades'])),
        outro: JSON.parse(extra(m.outro, ['lines'])),
      }),
    });

    (Array.isArray(b.lines) ? b.lines : []).forEach((ln, li) => addLine(id, '', 'briefing', '', li, ln, 'briefing', true));
    for (const k of listKeys) addActions(id, '', -1, k, m[k]);

    steps.forEach((s, si) => {
      if (!isObj(s)) return;
      const sid = str(s.id || `s${si}`);
      const stepLists = Object.keys(s).filter((k) => k === 'onStart' || k === 'onComplete' || isActionList(s[k]));
      T.steps.add(key(id, sid), {
        Mission: id, Order: si, StepId: sid, Objective: s.objective, Marker: s.marker ?? '',
        bOptional: s.optional, TimeLimit: s.timeLimit, FailReason: s.failReason,
        CompleteType: isObj(s.complete) ? s.complete.type : '', CompleteJson: s.complete === undefined ? '' : json(s.complete),
        FailIfJson: s.failIf === undefined || s.failIf === null ? '' : json(s.failIf),
        ExtraJson: extra(s, ['id', 'objective', 'marker', 'optional', 'timeLimit', 'failReason', 'complete', 'failIf', ...stepLists]),
      });
      // onStart first, onComplete last, any other lists (e.g. onFail) in between.
      const ordered = [...stepLists.filter((k) => k === 'onStart'), ...stepLists.filter((k) => k !== 'onStart' && k !== 'onComplete'), ...stepLists.filter((k) => k === 'onComplete')];
      for (const k of ordered) addActions(id, sid, si, k, s[k]);
    });

    (Array.isArray(m.outro?.lines) ? m.outro.lines : []).forEach((ln, li) => addLine(id, '', 'outro', '', li, ln, 'debrief', true));
  });

  for (const ph of ['prologue', 'epilogue']) {
    const lines = Array.isArray(C[ph]) ? C[ph] : Array.isArray(C[ph]?.lines) ? C[ph].lines : [];
    lines.forEach((ln, li) => addLine('_campaign', '', ph, '', li, ln, 'narration', true));
  }

  for (const [id, c] of entries(C.characters)) {
    const v = isObj(c.voice) ? c.voice : {};
    T.characters.add(id, {
      DisplayName: c.name, Callsign: c.callsign, Role: c.role, ColorHex: colorHex(c.color),
      VoicePitch: num(v.pitch, 1), VoiceRate: num(v.rate, 1), Bio: c.bio,
      ExtraJson: extra(c, ['id', 'name', 'callsign', 'role', 'color', 'voice', 'bio'], { voice: JSON.parse(extra(v, ['pitch', 'rate'])) }),
    });
  }

  const barkWalk = (node, cat, sub) => {
    if (Array.isArray(node)) {
      node.forEach((b, i) => {
        const line = typeof b === 'string' ? b : isObj(b) ? (b.text ?? b.line) : str(b);
        if (str(line) === '') return;
        T.barks.add(key(cat, sub || 'default', pad(i, 2)), { Category: cat, Subcategory: sub, Index: i, Line: line, Speaker: isObj(b) ? b.speaker : '' });
      });
    } else if (isObj(node)) {
      for (const [k, v] of Object.entries(node)) barkWalk(v, cat, sub ? `${sub}_${k}` : k);
    }
  };
  if (isObj(C.barks)) for (const [cat, node] of Object.entries(C.barks)) barkWalk(node, cat, '');

  entries(C.codex).forEach(([id, e], i) => {
    T.codex.add(id, {
      Order: i, Title: e.title, Text: Array.isArray(e.text) ? e.text.join('\n\n') : e.text, UnlockAfter: e.unlockAfter, Category: e.category,
      ExtraJson: extra(e, ['id', 'title', 'text', 'unlockAfter', 'category']),
    });
  });
}

// ---------------------------------------------------------------------------------
// Weapons / enemy types
// ---------------------------------------------------------------------------------
function exportWeapons(W) {
  for (const [id, w] of entries(W)) {
    const d = isObj(w.damage) ? w.damage : { base: w.damage };
    const r = isObj(w.recoil) ? w.recoil : {};
    T.weapons.add(id, {
      DisplayName: w.name, Slot: w.slot, FireMode: w.fireMode, Rpm: w.rpm, Pellets: num(w.pellets, 1),
      MagSize: w.magSize, ReserveMax: w.reserveMax, ReloadTime: w.reloadTime, ReloadEmptyTime: w.reloadEmptyTime ?? w.reloadTime,
      AdsTime: w.adsTime, AdsFov: w.adsFov, HipSpread: w.hipSpread, AdsSpread: w.adsSpread, Range: cm(w.range),
      EquipTime: w.equipTime, Scope: w.scope, Sound: w.sound ?? id, TracerEvery: w.tracerEvery,
      DamageBase: d.base, DamageHeadMult: num(d.headMult, 1), DamageMin: d.minDamage ?? d.min ?? d.base,
      DamageFalloffStart: cm(d.falloffStart), DamageFalloffEnd: cm(d.falloffEnd),
      RecoilVertical: r.vertical, RecoilHorizontal: r.horizontal, RecoilRecovery: r.recovery,
      ExtraJson: extra(w, ['id', 'name', 'slot', 'fireMode', 'rpm', 'pellets', 'magSize', 'reserveMax', 'reloadTime', 'reloadEmptyTime',
        'adsTime', 'adsFov', 'hipSpread', 'adsSpread', 'range', 'equipTime', 'scope', 'sound', 'tracerEvery', 'damage', 'recoil'], {
        damage: JSON.parse(extra(d, ['base', 'headMult', 'minDamage', 'min', 'falloffStart', 'falloffEnd'])),
        recoil: JSON.parse(extra(r, ['vertical', 'horizontal', 'recovery'])),
      }),
    });
  }
}
function exportEnemies(E) {
  for (const [id, e] of entries(E)) {
    T.enemies.add(id, {
      DisplayName: e.name, Hp: e.hp, Armor: e.armor, Speed: cm(e.speed), WeaponId: e.weaponId,
      Accuracy: e.accuracy, Reaction: e.reaction,
      ExtraJson: extra(e, ['id', 'name', 'hp', 'armor', 'speed', 'weaponId', 'accuracy', 'reaction']),
    });
  }
}

// ---------------------------------------------------------------------------------
// Levels
// ---------------------------------------------------------------------------------
function minMaxUE(minP, maxP) {
  const a = toUE(vec3(minP)), b = toUE(vec3(maxP));
  return { min: { X: Math.min(a.X, b.X), Y: Math.min(a.Y, b.Y), Z: Math.min(a.Z, b.Z) }, max: { X: Math.max(a.X, b.X), Y: Math.max(a.Y, b.Y), Z: Math.max(a.Z, b.Z) } };
}
function box(minP, maxP) {
  const a = vec3(minP), b = vec3(maxP);
  const c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 };
  const h = { x: (b.x - a.x) / 2, y: (b.y - a.y) / 2, z: (b.z - a.z) / 2 };
  return { Center: toUE(c), Extent: extentUE(h) };
}

function exportLevels(L) {
  for (const [lid, lv] of entries(L)) {
    const markers = isObj(lv.markers) ? lv.markers : {};
    const bounds = isObj(lv.bounds) ? minMaxUE(lv.bounds.min, lv.bounds.max) : { min: {}, max: {} };
    T.levels.add(lid, {
      DisplayName: lv.name, TimeOfDay: lv.timeOfDay, BoundsMin: bounds.min, BoundsMax: bounds.max,
      GroundMaterial: lv.ground?.material ?? lv.ground,
      ExtraJson: extra(lv, ['id', 'name', 'timeOfDay', 'bounds', 'ground', 'markers', 'blocks', 'props', 'colliders', 'interactables', 'pickups', 'lights', 'decorate'],
        { ground: isObj(lv.ground) ? JSON.parse(extra(lv.ground, ['material'])) : undefined }),
    });

    const markerUE = (name) => {
      const mk = markers[name];
      if (!isObj(mk)) return null;
      return { ...toUE(vec3(mk)), Yaw: yawUE(mk.yaw) };
    };
    for (const [name, mk] of Object.entries(markers)) {
      if (!isObj(mk)) continue;
      const p = toUE(vec3(mk));
      const sp = /^sp_(.+)_(\d+)$/.exec(name);
      T.markers.add(key(lid, name), {
        Level: lid, MarkerName: name, X: p.X, Y: p.Y, Z: p.Z, Yaw: yawUE(mk.yaw),
        SpawnGroup: sp ? sp[1] : '', SpawnIndex: sp ? +sp[2] : 0,
      });
    }

    let bi = 0;
    for (const b of Array.isArray(lv.blocks) ? lv.blocks : []) {
      if (!isObj(b)) continue;
      T.blocks.add(key(lid, 'B' + pad(bi, 4)), {
        Level: lid, Index: bi, ...box(b.min, b.max), Material: b.mat ?? b.material ?? b.surface,
        UvScale: b.uv ? cm(b.uv) : 0, bNoCollide: b.noCollide, bNoShadow: b.noShadow, bCollisionOnly: false,
      });
      bi++;
    }
    for (const c of Array.isArray(lv.colliders) ? lv.colliders : []) {
      if (!isObj(c)) continue;
      T.blocks.add(key(lid, 'B' + pad(bi, 4)), {
        Level: lid, Index: bi, ...box(c.min, c.max), Material: c.surface ?? c.mat, UvScale: 0,
        bNoCollide: false, bNoShadow: true, bCollisionOnly: true,
      });
      bi++;
    }

    (Array.isArray(lv.props) ? lv.props : []).forEach((p, i) => {
      if (!isObj(p)) return;
      const pos = toUE(vec3(p.pos ?? p.position ?? p));
      T.props.add(key(lid, 'P' + pad(i, 4)), {
        Level: lid, Index: i, Kind: p.kind, X: pos.X, Y: pos.Y, Z: pos.Z, Yaw: yawUE(p.yaw),
        Scale: typeof p.scale === 'number' ? p.scale : 1, bDynamic: p.dynamic ?? DYNAMIC_PROP_KINDS.includes(p.kind),
        ExtraJson: extra(p, ['kind', 'pos', 'position', 'x', 'y', 'z', 'yaw', 'dynamic', ...(typeof p.scale === 'number' || p.scale === undefined ? ['scale'] : [])]),
      });
    });

    (Array.isArray(lv.interactables) ? lv.interactables : []).forEach((it, i) => {
      if (!isObj(it)) return;
      let p = it.pos ? { ...toUE(vec3(it.pos)), Yaw: yawUE(it.yaw) } : markerUE(it.marker);
      if (!p) { warn(`level ${lid}: interactable '${it.id}' marker '${it.marker}' not found`); p = { X: 0, Y: 0, Z: 0, Yaw: 0 }; }
      T.interactables.add(key(lid, it.id ?? `I${i}`), {
        Level: lid, InteractId: it.id, Kind: it.kind, Marker: it.marker, Duration: it.duration, Prompt: it.prompt,
        Radius: it.radius ? cm(it.radius) : 0, X: p.X, Y: p.Y, Z: p.Z, Yaw: p.Yaw,
        ExtraJson: extra(it, ['id', 'kind', 'marker', 'duration', 'prompt', 'radius', 'pos', 'yaw']),
      });
    });

    (Array.isArray(lv.pickups) ? lv.pickups : []).forEach((pk, i) => {
      if (!isObj(pk)) return;
      let base = pk.pos ? vec3(pk.pos) : isObj(markers[pk.marker]) ? vec3(markers[pk.marker]) : null;
      if (!base) { warn(`level ${lid}: pickup #${i} marker '${pk.marker}' not found`); base = { x: 0, y: 0, z: 0 }; }
      const off = vec3(pk.offset);
      const p = toUE({ x: base.x + off.x, y: base.y + off.y, z: base.z + off.z });
      T.pickups.add(key(lid, 'K' + pad(i, 3)), {
        Level: lid, Index: i, Kind: pk.kind, Marker: pk.marker, WeaponId: pk.weaponId, Amount: pk.amount,
        X: p.X, Y: p.Y, Z: p.Z, ExtraJson: extra(pk, ['kind', 'marker', 'weaponId', 'amount', 'offset', 'pos']),
      });
    });

    (Array.isArray(lv.lights) ? lv.lights : []).forEach((li, i) => {
      if (!isObj(li)) return;
      const p = toUE(vec3(li.pos ?? li.position));
      T.lights.add(key(lid, 'L' + pad(i, 2)), {
        Level: lid, Index: i, X: p.X, Y: p.Y, Z: p.Z, ColorHex: colorHex(li.color ?? '#ffffff'),
        Intensity: num(li.intensity, 1), Distance: cm(li.distance), bCastShadow: li.castShadow,
      });
    });
  }
}

// ---------------------------------------------------------------------------------
// Cross-reference validation (warnings only)
// ---------------------------------------------------------------------------------
function validate() {
  const levelMarkers = new Map();
  for (const r of T.markers.rows) { if (!levelMarkers.has(r.Level)) levelMarkers.set(r.Level, new Set()); levelMarkers.get(r.Level).add(r.MarkerName); }
  const levelInteract = new Map();
  for (const r of T.interactables.rows) { if (!levelInteract.has(r.Level)) levelInteract.set(r.Level, new Set()); levelInteract.get(r.Level).add(r.InteractId); }
  const chars = new Set(T.characters.keys);
  const weapons = new Set(T.weapons.keys);
  const enemyTypes = new Set(T.enemies.keys);
  const missionLevel = new Map(T.missions.rows.map((m) => [m.Name, m.LevelId]));

  for (const m of T.missions.rows) {
    if (ok.levels && !levelMarkers.has(m.LevelId)) warn(`${m.Name}: unknown levelId '${m.LevelId}'`);
    if (ok.weapons) for (const w of [m.Primary, m.Secondary]) if (w && !weapons.has(w)) warn(`${m.Name}: loadout weapon '${w}' not in DT_Weapons`);
  }
  const checkMarker = (mission, where, mk) => {
    const lv = levelMarkers.get(missionLevel.get(mission));
    if (ok.levels && lv && mk && !lv.has(mk)) warn(`${mission} ${where}: marker '${mk}' not in level '${missionLevel.get(mission)}'`);
  };
  const walkCond = (mission, where, c) => {
    if (!isObj(c)) return;
    if (c.type === 'reachMarker') checkMarker(mission, where, c.marker);
    if (c.type === 'interact' && ok.levels) { const s = levelInteract.get(missionLevel.get(mission)); if (s && !s.has(c.id)) warn(`${mission} ${where}: interact id '${c.id}' not in level`); }
    for (const sub of Array.isArray(c.of) ? c.of : []) walkCond(mission, where, sub);
  };
  for (const s of T.steps.rows) {
    checkMarker(s.Mission, s.StepId, s.Marker);
    if (s.CompleteJson) walkCond(s.Mission, s.StepId, JSON.parse(s.CompleteJson)); else warn(`${s.Name}: step has no 'complete' condition`);
    if (s.FailIfJson) walkCond(s.Mission, s.StepId, JSON.parse(s.FailIfJson));
  }
  for (const a of T.actions.rows) {
    const p = JSON.parse(a.ParamsJson);
    const where = `${a.Step || a.Phase}#${a.Order}`;
    if (['cinematic', 'explosion'].includes(a.ActionType)) checkMarker(a.Mission, where, p.marker);
    if (['spawn', 'wave'].includes(a.ActionType)) {
      const lv = levelMarkers.get(missionLevel.get(a.Mission));
      if (ok.levels && lv && p.group && !lv.has(`sp_${p.group}_1`)) warn(`${a.Mission} ${where}: spawn group '${p.group}' has no sp_${p.group}_1 marker`);
      if (ok.enemies && p.enemyType && !enemyTypes.has(p.enemyType)) warn(`${a.Mission} ${where}: unknown enemyType '${p.enemyType}'`);
    }
    if (a.ActionType === 'giveWeapon' && ok.weapons && !weapons.has(p.weapon)) warn(`${a.Mission} ${where}: unknown weapon '${p.weapon}'`);
    if (a.ActionType === 'enableInteract' && ok.levels) { const s = levelInteract.get(missionLevel.get(a.Mission)); if (s && !s.has(p.id)) warn(`${a.Mission} ${where}: interact id '${p.id}' not in level`); }
  }
  const unknownSpeakers = new Set(T.dialogue.rows.filter((d) => d.Speaker && !chars.has(d.Speaker)).map((d) => d.Speaker));
  for (const s of unknownSpeakers) warn(`DT_Dialogue: speaker '${s}' not in DT_Characters`);
  if (ok.weapons) for (const e of T.enemies.rows) if (e.WeaponId && !weapons.has(e.WeaponId)) warn(`${e.Name}: weaponId '${e.WeaponId}' not in DT_Weapons`);
}

// ---------------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------------
const steps = [['campaign', CAMPAIGN, exportCampaign], ['weapons', WEAPONS, exportWeapons], ['enemies', ENEMY_TYPES, exportEnemies], ['levels', LEVELS, exportLevels]];
for (const [src, data, fn] of steps) {
  if (!data) continue;
  try { fn(data); } catch (err) { ok[src] = false; failures.push(`export ${src}: ${err.stack || err}`); }
}
if (ok.campaign) validate();

fs.mkdirSync(OUT, { recursive: true });
const summary = [];
for (const t of Object.values(T)) {
  if (!ok[t.source]) { summary.push({ table: t.name, struct: t.struct, rows: null }); continue; }
  writeTable(t);
  summary.push({ table: t.name, struct: t.struct, rows: t.rows.length });
}
fs.writeFileSync(path.join(OUT, 'export_manifest.json'), JSON.stringify({
  generator: 'unreal/Tools/export.mjs',
  units: 'cm, Z-up, left-handed; UE.X=-z*100, UE.Y=x*100, UE.Z=y*100, UE.Yaw=-(yaw rad -> deg)',
  tables: summary.filter((s) => s.rows !== null),
  skipped: summary.filter((s) => s.rows === null).map((s) => s.table),
  warnings,
}, null, 2) + '\n', 'utf8');

if (!QUIET) {
  console.log(`BLACK MERIDIAN -> Unreal DataTables  (${path.relative(process.cwd(), OUT) || OUT})`);
  for (const s of summary) console.log(`  ${s.table.padEnd(20)} ${s.struct.padEnd(22)} ${s.rows === null ? 'SKIPPED (source failed)' : String(s.rows).padStart(5) + ' rows'}`);
  if (warnings.length) { console.log(`\n${warnings.length} warning(s):`); for (const w of warnings.slice(0, 60)) console.log('  - ' + w); if (warnings.length > 60) console.log(`  ... ${warnings.length - 60} more in export_manifest.json`); }
}
if (failures.length) {
  console.error(`\n${failures.length} source failure(s) — dependent tables were NOT rewritten:`);
  for (const f of failures) console.error('  ! ' + f);
  process.exitCode = 1;
}
