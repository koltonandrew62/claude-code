// Saba Fields oil refinery — desert, ~230 x 200 m. Owned by G5b.
// Route (south -> north): player_start (desert road) -> checkpoint (gate in the perimeter
// wall) -> pipeline (main pipe rack + ground run with expansion loops) -> pump_station (west)
// / cracking_tower (centre) -> control_bunker (half-buried, north-east) -> helipad (north) ->
// extract. Gameplay geometry is plain data; all dressing is merged in decorate().
import { rng, mk, face, spawnGroup, blk, col, colCyl, moundCols, createDecor, lattice } from './_b_helpers.js';

const markers = {
  player_start: mk(10, 93, 0),
  checkpoint: mk(10, 69, 0),
  pipeline: mk(-14, 33, face(-14, 33, -40, 10)),
  pump_station: mk(-46, 3, face(-46, 3, -55, -8)),
  pump_valve: mk(-44.6, -6.2, face(-44.6, -6.2, -44.6, -9)),
  cracking_tower: mk(15, -4, 0),
  tower_charge: mk(15, -11.8, 0, 0.4),
  control_bunker: mk(50, -40, 0),
  bunker_door: mk(50, -47.6, 0),
  helipad: mk(-15, -60, 0),
  flare: mk(-6, -69, face(-6, -69, -15, -78), 0.3),
  extract: mk(-15, -78, 0, 0.3),
  // extras for mission writers (cinematics, overwatch, LZ)
  lz: mk(-15, -78, 0, 0.3),
  overlook: mk(-2, 60, face(-2, 60, 15, -15)),
  bunker_hold: mk(50, -44, Math.PI),
  tank_farm: mk(74, 8, face(74, 8, 15, -15)),
  // pickups
  pk_gate_ammo: mk(5, 52.8), pk_rack_health: mk(-26, 41.5), pk_pump_ammo: mk(-60, -1),
  pk_tower_health: mk(6, -6), pk_tower_ammo: mk(27, -2), pk_bunker_ammo: mk(41, -43),
  pk_bunker_health: mk(60, -42), pk_pad_ammo: mk(-28.5, -72), pk_pad_health: mk(-1.5, -86),
};

spawnGroup(markers, 'checkpoint', [[4, 56], [17, 54], [8, 49], [14, 46], [25, 56], [-4, 50]], [10, 80]);
spawnGroup(markers, 'pipeline', [[-30, 22], [-12, 20], [-22, 16], [-4, 24], [-46, 26], [-36, 14], [6, 18]], [8, 52]);
spawnGroup(markers, 'pump', [[-60, -18], [-50, -21], [-68, -2], [-38, -16], [-58, 8], [-72, -18]], [-38, 24]);
spawnGroup(markers, 'tower', [[4, -6], [27, -5], [9, -25], [28, -22], [-2, -24], [20, -29], [34, -12]], [15, 8]);
spawnGroup(markers, 'bunker', [[39, -45], [61, -45], [34, -36], [66, -34], [44, -32], [56, -30], [70, -46]], [20, -15]);
spawnGroup(markers, 'helipad', [[-36, -80], [-33, -92], [-20, -95], [-4, -94], [6, -84], [8, -70], [-38, -66], [2, -58], [-26, -58]], [-15, -78]);

// ---- static features (shared by colliders and decor) ----
const TANKS = [ // x, z, radius, height, tint
  { x: 62, z: 30, r: 12, h: 14, c: 0xd9d3c4 }, { x: 90, z: 34, r: 9.5, h: 12, c: 0xcfc8b6 },
  { x: 86, z: 56, r: 7.5, h: 10, c: 0xd6cfbd }, { x: -86, z: -46, r: 11, h: 13, c: 0xd4cdb9 },
  { x: -90, z: -78, r: 8.5, h: 11, c: 0xcbc3ae }, { x: -64, z: -76, r: 8, h: 10.5, c: 0xd9d3c4 },
];
const SPHERES = [{ x: 96, z: -6, r: 6 }, { x: 98, z: 12, r: 5 }];
const RACK_Z = 38; const RACK_X0 = -96, RACK_X1 = 40; // east-west main rack
const RACK2_X = -42; const RACK2_Z0 = 34, RACK2_Z1 = -2; // north-south branch to the pumps
const rackXs = []; for (let x = RACK_X0; x <= RACK_X1; x += 9) rackXs.push(x);
const rack2Zs = []; for (let z = RACK2_Z0 - 8; z >= RACK2_Z1; z -= 9) rack2Zs.push(z);
const GROUND_RUN = { z: 29, x0: -72, x1: 10, loops: [[-41, -34], [-9, -2]] };
const TOWER = { x: 15, z: -15, r: 2.6, h: 48 };
const TOWER2 = { x: 24, z: -13, r: 1.4, h: 34 };
const FLARES = [{ x: 82, z: -44, h: 56 }, { x: 100, z: -28, h: 44 }];
const BUNKER = { x: 50, z: -63 };
// approach outside the wall: roadside pipeline with a bridge over the road, day tanks, tanker wreck, dunes
const BRIDGE = { z: 80, xw: -0.6, xe: 20.6, y: 6.1, x0: -76, xn: 34 };
const DAY_TANKS = [{ x: -8, z: 70.5, r: 3.4, h: 7, c: 0xd6cfbd }, { x: -16.2, z: 71, r: 3.4, h: 6.2, c: 0xcbc3ae }];
const DUNES = [ // x, z, sx, sy, sz, skew: collidable soft dunes (axis-aligned)
  [-44, 73, 19, 4.6, 7.5, 0.5], [-80, 86, 20, 6.5, 9, -0.4], [-34, 91, 17, 4, 6.5, 0.3],
  [62, 73.5, 20, 5, 7.5, -0.5], [88, 88, 18, 6.5, 8.5, 0.4], [46, 91.5, 15, 3.6, 5.5, -0.3],
  [-34, -40, 9, 2.6, 6, 0.4],
];
const TANKER = { x: 18.4, z0: 69.8, z1: 77.4 };
const VESSELS = [ // horizontal drums on saddles: centre, length, radius, axis, centre height
  { x: -79, z: -12.3, len: 12, r: 1.55, ax: 'x', cy: 2.0 }, { x: -79, z: -4.3, len: 12, r: 1.55, ax: 'x', cy: 2.0 },
  { x: 24, z: 10, len: 8, r: 1.5, ax: 'z', cy: 2.5 }, { x: 18, z: -78, len: 9, r: 1.3, ax: 'x', cy: 2.1 },
];
const GATE_MASTS = [[-4.6, 66.4], [24.6, 66.4]];

const blocks = [
  // perimeter wall with the gate gap (x 0..20)
  blk(-112, 0, 64, 0, 3.2, 65, 'concrete'), blk(20, 0, 64, 112, 3.2, 65, 'concrete'),
  blk(-0.6, 0, 63.6, 0.6, 3.8, 65.4, 'concrete_dark'), blk(19.4, 0, 63.6, 20.6, 3.8, 65.4, 'concrete_dark'),
  // guard huts
  blk(1.2, 0, 57.5, 4.8, 2.7, 62, 'plaster'), blk(15.2, 0, 57.5, 18.8, 2.7, 62, 'plaster'),
  // admin block east of the gate (two storeys, closed)
  blk(30, 0, 44, 46, 6.6, 56, 'plaster'),
  // pump house: back wall, side walls, columns, roof
  blk(-65, 0, -15, -47, 4.8, -14.6, 'corrugated'), blk(-65, 0, -14.6, -64.6, 4.8, -8, 'corrugated'),
  blk(-47.4, 0, -14.6, -47, 4.8, -11, 'corrugated'),
  blk(-65, 0, -4.4, -64.6, 4.8, -4, 'metal_painted'), blk(-47.4, 0, -4.4, -47, 4.8, -4, 'metal_painted'),
  blk(-65.4, 4.8, -15.4, -46.6, 5.1, -3.6, 'corrugated'),
  // pump plinths
  blk(-62, 0, -12.5, -58, 0.3, -9.5, 'concrete'), blk(-57, 0, -12.5, -53, 0.3, -9.5, 'concrete'), blk(-52, 0, -12.5, -48, 0.3, -9.5, 'concrete'),
  // cracking tower plinth + furnace
  blk(9, 0, -21, 21, 0.4, -9, 'concrete'),
  blk(-1, 0, -21, 6, 7.5, -12, 'rust'), blk(-0.6, 7.5, -20.6, 5.6, 8, -12.4, 'metal'),
  // control bunker facade, wing walls, berm
  blk(43, 0, -52, 48.4, 4.6, -50, 'concrete'), blk(51.6, 0, -52, 57, 4.6, -50, 'concrete'), blk(48.4, 3.4, -52, 51.6, 4.6, -50, 'concrete'),
  blk(41, 0, -52, 43, 3.2, -45, 'concrete'), blk(57, 0, -52, 59, 3.2, -45, 'concrete'),
  // helipad
  blk(-27, 0, -90, -3, 0.3, -66, 'concrete'),
  // tank bund walls (cover, gaps for movement)
  blk(44, 0, 14, 72, 1.0, 14.6, 'concrete'), blk(80, 0, 14, 106, 1.0, 14.6, 'concrete'),
  blk(44, 0, 14.6, 44.6, 1.0, 36, 'concrete'), blk(44, 0, 44, 44.6, 1.0, 62, 'concrete'),
  blk(-104, 0, -32, -76, 1.0, -31.4, 'concrete'), blk(-70, 0, -32, -52, 1.0, -31.4, 'concrete'),
  blk(-52.6, 0, -31.4, -52, 1.0, -60, 'concrete'), blk(-52.6, 0, -66, -52, 1.0, -88, 'concrete'),
  // valve manifold plinth
  blk(-46, 0, -10.2, -43, 0.2, -7.8, 'concrete'),
  // ground pipe sleepers run (pipes are decor; sleepers + collider block movement)
];

const colliders = [];
// berm around the bunker (invisible; the smooth mound is decor)
colliders.push(col(39, 0, -76, 63, 2.2, -52, 'sand'), col(42, 2.2, -73, 60, 4.0, -54, 'sand'));
for (const t of TANKS) colliders.push(colCyl(t.x, t.z, t.r, 0, t.h));
for (const s of SPHERES) for (const [dx, dz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) colliders.push(col(s.x + dx * s.r * 0.6 - 0.2, 0, s.z + dz * s.r * 0.6 - 0.2, s.x + dx * s.r * 0.6 + 0.2, s.r * 1.4, s.z + dz * s.r * 0.6 + 0.2, 'metal'));
for (const x of rackXs) for (const dz of [-2, 2]) colliders.push(col(x - 0.2, 0, RACK_Z + dz - 0.2, x + 0.2, 6.4, RACK_Z + dz + 0.2, 'metal'));
for (const z of rack2Zs) for (const dx of [-1.6, 1.6]) colliders.push(col(RACK2_X + dx - 0.2, 0, z - 0.2, RACK2_X + dx + 0.2, 5.2, z + 0.2, 'metal'));
{ // ground pipe run, split at the expansion loops
  let x = GROUND_RUN.x0;
  for (const [a, b] of GROUND_RUN.loops) { colliders.push(col(x, 0, GROUND_RUN.z - 0.9, a, 1.15, GROUND_RUN.z + 0.9, 'metal')); colliders.push(col(a - 0.3, 0, GROUND_RUN.z - 0.9, a + 0.3, 5, GROUND_RUN.z + 0.9, 'metal'), col(b - 0.3, 0, GROUND_RUN.z - 0.9, b + 0.3, 5, GROUND_RUN.z + 0.9, 'metal')); x = b; }
  colliders.push(col(x, 0, GROUND_RUN.z - 0.9, GROUND_RUN.x1, 1.15, GROUND_RUN.z + 0.9, 'metal'));
}
colliders.push(colCyl(TOWER.x, TOWER.z, TOWER.r + 0.3, 0, TOWER.h), colCyl(TOWER2.x, TOWER2.z, TOWER2.r + 0.4, 0, TOWER2.h));
for (const [dx, dz] of [[-3, -3], [3, -3], [-3, 3], [3, 3]]) colliders.push(col(TOWER2.x + dx - 0.25, 0, TOWER2.z + dz - 0.25, TOWER2.x + dx + 0.25, 30, TOWER2.z + dz + 0.25, 'metal'));
for (const f of FLARES) colliders.push(col(f.x - 1.4, 0, f.z - 1.4, f.x + 1.4, f.h, f.z + 1.4, 'metal'));
colliders.push(col(1.5, 0, -24, 4.5, 28, -21, 'metal')); // furnace stack
// pumps on plinths, horizontal bullet tanks, manifold pipes
for (const px of [-60, -55, -50]) colliders.push(col(px - 1.6, 0.3, -12, px + 1.6, 1.6, -10, 'metal'));
colliders.push(col(-86, 0, -14, -72, 3.6, -10.6, 'metal'), col(-86, 0, -6, -72, 3.6, -2.6, 'metal'));
colliders.push(col(-46, 0, -10.2, -43, 2.2, -8.8, 'metal'));
colliders.push(col(-31, 0, -64, -29, 6, -62, 'metal')); // windsock mast base
colliders.push(col(48.4, 0, -51.4, 51.6, 3.4, -50.6, 'metal')); // blast door
// approach: bridge legs + risers, low roadside pipeline, tanker, day tanks, dunes, gate masts, drums, rack downcomers
colliders.push(col(BRIDGE.xw - 0.5, 0, BRIDGE.z - 0.9, BRIDGE.xw + 1.5, 6.8, BRIDGE.z + 0.9, 'metal'), col(BRIDGE.xe - 1.5, 0, BRIDGE.z - 0.9, BRIDGE.xe + 0.5, 6.8, BRIDGE.z + 0.9, 'metal'));
colliders.push(col(-70, 0, BRIDGE.z - 0.75, BRIDGE.xw - 0.5, 1.45, BRIDGE.z + 0.75, 'metal'), col(BRIDGE.xe + 0.5, 0, BRIDGE.z - 0.75, BRIDGE.xn + 0.75, 1.45, BRIDGE.z + 0.75, 'metal'), col(BRIDGE.xn - 0.75, 0, 65, BRIDGE.xn + 0.75, 1.45, BRIDGE.z - 0.75, 'metal'));
colliders.push(col(TANKER.x - 1.3, 0, TANKER.z0, TANKER.x + 1.3, 3.1, TANKER.z1, 'metal'));
for (const t of DAY_TANKS) colliders.push(colCyl(t.x, t.z, t.r, 0, t.h));
for (const [x, z, sx, sy, sz] of DUNES) colliders.push(...moundCols(x, z, sx, sy, sz));
for (const [x, z] of GATE_MASTS) colliders.push(col(x - 0.2, 0, z - 0.2, x + 0.2, 11, z + 0.2, 'metal'));
for (const v of VESSELS.slice(2)) colliders.push(v.ax === 'x' ? col(v.x - v.len / 2 - v.r * 0.5, 0, v.z - v.r, v.x + v.len / 2 + v.r * 0.5, v.cy + v.r, v.z + v.r, 'metal') : col(v.x - v.r, 0, v.z - v.len / 2 - v.r * 0.5, v.x + v.r, v.cy + v.r, v.z + v.len / 2 + v.r * 0.5, 'metal'));
colliders.push(col(42.3, 0, 36.4, 46.4, 4.5, 39.8, 'metal'), col(46.4, 0, 36.4, 52.6, 1.3, 37.2, 'metal'));

// ---- props ----
const props = [];
const P = (kind, x, z, yaw = 0, y = 0) => props.push({ kind, pos: { x, y, z }, yaw });
{
  const R = rng(4041);
  const j = (v, a) => v + (R() - 0.5) * a;
  // approach road chicane
  P('barrier', 6.5, 80, 0.05); P('barrier', 13.8, 76, -0.08); P('barrier', 6.2, 72.5, 0.12); P('barrier', 3, 84, 1.5); P('barrier', 17.5, 84, 1.62);
  P('car_wreck', -7.5, 88.5, 0.6); P('car_wreck', 27, 85.5, -1.1); P('crate', -3.2, 82.2, 0.4); P('pallet', 23, 82.6, 0.2); P('barrel', 15.9, 78.3); P('barrel', 16.5, 78.9, 0.4); P('sandbags', 1.5, 67, 0); P('sandbags', 18.5, 67, 0.05);
  P('barrel', -8.5, 75.5); P('barrel', -9.2, 76.4, 0.5); P('crate', 27, 76.5, 0.3);
  // inside the gate
  P('sandbags', 3.2, 54.5, 0.1); P('sandbags', 16.8, 53, -0.1); P('container', -8, 52, 0.32); P('container', 25, 50, 1.45);
  P('streetlight', -1.5, 60.5); P('streetlight', 21.5, 60.5); P('generator', 23.5, 59, 1.57); P('pallet', 5.5, 50.5, 0.2); P('crate', 5.4, 50.4, 0.25, 0.15);
  P('barrel_explosive', 26.5, 56.5); P('crate', 13.5, 43.5, 0.7); P('crate', 14.2, 44.6, 0.1); P('car_wreck', 33, 59.5, 0.08);
  // pipeline zone: cover every ~8 m between the gate and the rack
  P('crate', -2, 44, 0.4); P('crate', -2.6, 45.3, 1.1); P('pallet', -10, 46, 0.3); P('barrel', -16, 44.5); P('barrel', -16.6, 45.3); P('barrel', -15.6, 45.5);
  P('container', -30, 47, 0.03); P('sandbags', -20, 33.5, 0.2); P('crate', -32, 33, 0.9); P('generator', -6, 34, 0); P('barrel_explosive', -44, 33);
  P('crate', 5, 33.5, 0.2); P('pallet', -56, 34, 0.5); P('crate', -56.3, 34.1, 0.4, 0.15); P('container', -66, 44, 1.53);
  P('sandbags', -26, 22.5, -0.15); P('barrier', -12, 21, 0.3); P('crate', -36, 20.5, 0.6); P('barrel', 2, 22); P('barrel', 2.6, 21.3);
  P('car_wreck', 20, 24, 2.3); P('container', 28, 34, 0.2); P('container', 28.4, 34, 0.2, 2.6);
  // pump station
  P('crate', -66, 2, 0.2); P('crate', -67, 3.3, 0.8); P('barrel', -44, -2.2); P('barrel', -44.7, -1.6); P('barrel_explosive', -68, -18);
  P('sandbags', -54, 2.5, 0); P('pallet', -40, -12, 0.4); P('generator', -36, -6, 1.2); P('crate', -34.5, 4, 0.3); P('barrier', -60, 12, 1.4);
  // between pump and tower
  P('container', -20, -4, 1.57); P('crate', -12, 4, 0.3); P('crate', -11.4, 5.2, 0.9); P('sandbags', -4, -12, 1.5); P('barrel', -10, -18); P('barrel', -9.4, -18.7);
  // tower
  P('pallet', 26, 0, 0.2); P('crate', 26.2, 0.1, 0.35, 0.15); P('barrel_explosive', 23, -22); P('generator', 8, -25, 1.57); P('crate', 31, -16, 0.4);
  P('sandbags', 13, -30, 0.1); P('crate', 2, -9, 0.2);
  // tower -> bunker
  P('container', 34, -28, 0.75); P('crate', 38, -20, 0.2); P('barrel', 44, -24); P('barrel', 44.6, -24.7); P('barrel', 43.8, -25.2); P('car_wreck', 66, -26, 1.9);
  P('sandbags', 44, -38.5, 0.05); P('sandbags', 56, -38.5, -0.05); P('barrier', 50, -34, 0); P('crate', 62, -40.5, 0.5); P('barrel_explosive', 38, -40);
  // bunker -> helipad
  P('container', 22, -50, 0.5); P('crate', 12, -46, 0.2); P('crate', 12.7, -47.1, 0.7); P('barrier', 2, -55, 0.4); P('sandbags', -6, -48, 0.2);
  P('car_wreck', 30, -70, 0.3); P('crate', 24, -62, 1.2);
  // helipad edges
  P('sandbags', -30.5, -76, 1.57); P('sandbags', -30.5, -84, 1.57); P('sandbags', 0.5, -74, 1.57); P('sandbags', 0.5, -82, 1.57);
  P('container', -38, -86, 1.57); P('container', -38, -86, 1.57, 2.6); P('barrel', -33, -70); P('barrel', -33.6, -70.7); P('barrel_explosive', -34, -92);
  P('generator', 4, -90, 0.3); P('streetlight', -28, -64); P('streetlight', -2, -92); P('crate', -10, -93, 0.4); P('pallet', -22, -94, 0.1);
  // scatter: drums and crates along the rack and walls
  for (let i = 0; i < 9; i++) { const x = j(-90 + i * 12, 4); P(R() < 0.5 ? 'barrel' : 'crate', x, j(48, 3), R() * 3); }
}

const pickups = [
  { kind: 'ammo', marker: 'pk_gate_ammo' }, { kind: 'health', marker: 'pk_rack_health' }, { kind: 'ammo', marker: 'pk_pump_ammo' },
  { kind: 'grenades', marker: 'pk_pump_ammo', offset: { x: 1.2, y: 0, z: 0.6 } },
  { kind: 'health', marker: 'pk_tower_health' }, { kind: 'ammo', marker: 'pk_tower_ammo' }, { kind: 'ammo', marker: 'pk_bunker_ammo' },
  { kind: 'health', marker: 'pk_bunker_health' }, { kind: 'armor', marker: 'pk_bunker_ammo', offset: { x: 0, y: 0, z: 1.4 } },
  { kind: 'ammo', marker: 'pk_pad_ammo' }, { kind: 'health', marker: 'pk_pad_health' }, { kind: 'grenades', marker: 'pk_pad_ammo', offset: { x: 0, y: 0, z: -1.4 } },
];

const glows = [
  { pos: { x: 3, y: 3.0, z: 57.25 }, color: 0xffd9a0, size: 0.16, pool: 3 }, { pos: { x: 17, y: 3.0, z: 57.25 }, color: 0xffd9a0, size: 0.16, pool: 3 },
  { pos: { x: -56, y: 4.6, z: -9 }, color: 0xeef2ff, size: 0.25, pool: 5 }, { pos: { x: -51, y: 4.6, z: -9 }, color: 0xeef2ff, size: 0.25, pool: 5 },
  { pos: { x: 50, y: 4.0, z: -49.4 }, color: 0xff3018, size: 0.14, pool: 2.5, blink: 1.4 },
  { pos: { x: 15, y: 48.4 + 2.5, z: -15 }, color: 0xff2010, size: 0.35, pool: 0, blink: 1.6 }, { pos: { x: 58, y: 19.1, z: -68 }, color: 0xff2010, size: 0.25, pool: 0, blink: 1.6 },
  { pos: { x: 82, y: 28, z: -43.1 }, color: 0xff2010, size: 0.3, pool: 0, blink: 1.6 }, { pos: { x: 100, y: 22, z: -27.1 }, color: 0xff2010, size: 0.3, pool: 0, blink: 1.6 },
  { pos: { x: 15, y: 10.1, z: -11.4 }, color: 0xffc070, size: 0.2, pool: 0 }, { pos: { x: 38, y: 2.36, z: 56.4 }, color: 0xffd9a0, size: 0.15, pool: 2.5 },
];
for (let i = 0; i < 16; i++) { const t = (i / 16) * 4, side = Math.floor(t), f = t - side; const p = [[-27 + f * 24, -66], [-3, -66 - f * 24], [-3 - f * 24, -90], [-27, -90 + f * 24]][side]; glows.push({ pos: { x: p[0], y: 0.42, z: p[1] }, color: i % 4 === 0 ? 0xffd040 : 0x9fd8ff, size: 0.09, pool: 0.8, groundY: 0.3 }); }

for (const [x, z] of GATE_MASTS) glows.push({ pos: { x, y: 10.6, z: z + 0.62 }, color: 0xfff0d0, size: 0.3, pool: 7 });

const lights = [
  { pos: { x: FLARES[0].x, y: FLARES[0].h + 3, z: FLARES[0].z }, color: 0xff8a3a, intensity: 900, distance: 90 },
  { pos: { x: FLARES[1].x, y: FLARES[1].h + 2.5, z: FLARES[1].z }, color: 0xff7a2a, intensity: 600, distance: 70 },
  { pos: { x: 3, y: 3.2, z: 56.8 }, color: 0xffc98a, intensity: 30, distance: 14 },
  { pos: { x: 17, y: 3.2, z: 56.8 }, color: 0xffc98a, intensity: 30, distance: 14 },
  { pos: { x: -56, y: 4.4, z: -9 }, color: 0xe8f0ff, intensity: 60, distance: 20, castShadow: true },
  { pos: { x: 50, y: 4.2, z: -48.8 }, color: 0xff4026, intensity: 25, distance: 12 },
  { pos: { x: 15, y: 10.6, z: -11.6 }, color: 0xffb46a, intensity: 40, distance: 18 },
  { pos: { x: -15, y: 1.0, z: -78 }, color: 0xffe2b0, intensity: 20, distance: 16 },
  { pos: { x: 38, y: 3.4, z: 43.4 }, color: 0xffd9a0, intensity: 25, distance: 12 },
];

// ------------------------------------------------------------------------------------
// decorate: view-only dressing
// ------------------------------------------------------------------------------------
function decorate(ctx, group, kit) {
  const d = createDecor(ctx, { kit });
  const R = rng(777);
  const steel = d.m('metal_painted', 0x9a958a), steelDark = d.m('metal', 0x5d5a55), rust = d.m('rust'), rustLight = d.m('rust', 0xa0785a);
  const bleach = d.m('metal_painted', 0xd8d1bf), ochre = d.m('metal_painted', 0xb89a62), green = d.m('metal_painted', 0x6f7a5a);
  const red = d.m('metal_painted', 0xa8442e), white = d.m('metal_painted', 0xe4e0d4), yellow = d.m('metal_painted', 0xcfa53a);
  const conc = d.m('concrete'), concD = d.m('concrete_dark'), sand = d.m('sand'), sandDark = d.m('sand', 0xb39566), plaster = d.m('plaster', 0xd6c9ab);
  const hasKit = !!kit?.mat; const asphalt = hasKit ? d.m('_road') : d.m('asphalt', 0x3a3834), stain = hasKit ? d.m('_oil') : d.m('asphalt', 0x1c1a18, { opacity: 0.55 }), glass = d.m('glass', 0x55636a);
  const flame = d.m('emissive_light', 0xffa040, { emissive: 6 }), flameCore = d.m('emissive_light', 0xfff0b0, { emissive: 8 });
  const lampOn = d.m('emissive_light', 0xffe0a8, { emissive: 3 }), redLamp = d.m('emissive_warning', 0xff2a10, { emissive: 4 });
  const paintW = hasKit ? d.m('_paint') : d.m('plaster', 0xeeeae0), tarp = d.m('tarp', 0x8a7a55), fabric = d.m('fabric', 0xd86a2a, { double: true }), fabricW = d.m('fabric', 0xe8e2d4, { double: true });
  const stone = d.m('rock', 0xa98b66), tyre = d.m('asphalt', 0x161616);
  let dseed = 1; const drift = (x, z, sx, sy, sz, ry = 0) => d.mound(sand, x, 0, z, sx, sy, sz, { ry, seed: dseed++, skew: 0.35, lump: 0.35, seg: 14, rings: 5 });
  const wire = d.m('metal', 0x4a4845), rockBg = d.m('rock', 0xb08c62, { noShadow: true }), duneBg = d.m('sand', 0xd2b483, { noShadow: true });

  // --- ground dressing: road, stains, tracks ---
  d.plate(asphalt, 10, 0.02, 70, 9, 60); d.plate(asphalt, 10, 0.02, 20, 7, 40); d.plate(asphalt, 0, 0.021, -20, 7, 38, 0.32);
  d.plate(asphalt, 30, 0.02, -40, 6, 46, -0.9);
  for (let i = 0; i < 26; i++) { const x = (R() - 0.5) * 180, z = (R() - 0.5) * 160; d.disc(stain, x, 0.03 + i * 0.0005, z, 0.8 + R() * 2.4, 14); }
  for (const [x, z] of [[-56, -9], [15, -15], [8, 46], [50, -46], [-15, -78], [-80, -8]]) d.disc(stain, x + 2, 0.045, z + 3, 2.5 + R() * 2, 16);
  // road edge lines, faded
  for (let z = 44; z < 98; z += 6) { d.plate(paintW, 5.8, 0.03, z, 0.15, 3.4); d.plate(paintW, 14.2, 0.03, z + 1, 0.15, 3.4); }
  for (let z = 43; z < 98; z += 5) d.plate(paintW, 10, 0.031, z, 0.14, 2.2);
  // kerbs, reflector posts and sand tongues creeping over the approach road
  for (let i = 0; i < 20; i++) for (const x of [5.25, 14.75]) d.boxOn(i % 2 ? concD : conc, x, 0, 67.4 + i * 1.5, 0.3, 0.14, 1.46);
  for (let z = 68; z < 97; z += 6) for (const x of [4.6, 15.4]) { d.cyl(white, x, 0, z, 0.05, 0.9, { seg: 8 }); d.cyl(red, x, 0.7, z, 0.056, 0.14, { seg: 8 }); }
  for (let i = 0; i < 9; i++) drift(5 + R() * 10, 67 + i * 3.4 + R() * 2, 2.2 + R() * 2.5, 0.07 + R() * 0.05, 0.8 + R() * 1.2, R() * 0.6 - 0.3);

  // --- perimeter wall: coping, pilasters, razor wire near the gate, sand drifts ---
  for (let x = -112; x <= 112; x += 6) { if (x > -1 && x < 21) continue; d.boxOn(concD, x, 0, 64.5, 0.6, 3.4, 1.3); }
  d.box(concD, -56, 3.25, 64.5, 112, 0.12, 1.15); d.box(concD, 66, 3.25, 64.5, 92, 0.12, 1.15);
  for (let x = -40; x <= 60; x += 0.7) { if (x > -1 && x < 21) continue; d.torus(wire, x, 3.65, 64.5, 0.32, 0.012, { ry: Math.PI / 2, ts: 3, rs: 10 }); }
  for (let i = 0; i < 22; i++) {
    const x = -105 + i * 10 + R() * 4; if (x > -3 && x < 23) continue; const side = R() < 0.6 ? 1 : -1;
    drift(x, 64.5 + side * (1.6 + R()), 4.5 + R() * 6, 0.8 + R() * 1.1, 2.2 + R());
  }
  // stencilled wall bands
  for (const x of [-30, -60, 40, 70]) { d.box(red, x, 2.4, 63.98, 4, 0.5, 0.02); d.box(white, x, 1.9, 63.98, 4, 0.5, 0.02); }

  // --- guard huts: roofs, windows, doors, lamps, boom gate ---
  for (const hx of [3, 17]) {
    d.boxOn(conc, hx, 2.7, 59.75, 4.6, 0.22, 5.4); d.box(glass, hx, 1.7, 62.02, 2.4, 0.9, 0.04); d.box(steelDark, hx, 1.7, 62.06, 2.6, 0.08, 0.06);
    d.box(glass, hx + (hx < 10 ? 1.82 : -1.82), 1.7, 59.5, 0.04, 0.9, 2.2); d.box(steelDark, hx, 1.05, 57.46, 0.9, 2.1, 0.06);
    d.box(lampOn, hx, 3.0, 57.3, 0.3, 0.12, 0.2); drift(hx - 1.8, 62.4, 2.2, 0.5, 1.0);
    d.cyl(steel, hx + (hx < 10 ? 2.3 : -2.3), 2.7, 60.8, 0.04, 1.6);
  }
  d.cyl(yellow, 5.2, 0, 63, 0.18, 1.1); d.boxOn(steelDark, 5.2, 0.6, 63, 0.4, 0.5, 0.5);
  for (let i = 0; i < 8; i++) { const t = i / 8, a = 1.15; d.pipe(i % 2 ? white : red, 5.2 + Math.cos(a) * t * 7.5, 1.0 + Math.sin(a) * t * 7.5, 63, 5.2 + Math.cos(a) * (t + 1 / 8) * 7.5, 1.0 + Math.sin(a) * (t + 1 / 8) * 7.5, 63, 0.06, 8); }
  // checkpoint signboard
  d.cyl(steel, -3.2, 0, 68, 0.06, 2.6); d.cyl(steel, -0.8, 0, 68, 0.06, 2.6); d.box(white, -2, 2.2, 68, 2.8, 1.0, 0.05); d.box(red, -2, 2.55, 68.03, 2.8, 0.22, 0.02);

  // --- admin block ---
  for (let x = 31.5; x < 45; x += 2.2) for (const y of [1.6, 4.8]) { d.box(glass, x, y, 56.03, 1.3, 1.1, 0.05); d.box(steelDark, x, y - 0.62, 56.12, 1.5, 0.08, 0.22); }
  d.box(concD, 38, 6.7, 50, 16.4, 0.25, 12.4); d.boxOn(steelDark, 42, 6.8, 48, 3, 1.4, 2); d.boxOn(steelDark, 34, 6.8, 52, 1.6, 0.9, 1.2);
  d.box(steelDark, 38, 1.05, 56.08, 1.8, 2.1, 0.08); d.box(conc, 38, 2.5, 56.8, 3, 0.15, 1.6); d.box(lampOn, 38, 2.38, 56.4, 0.4, 0.06, 0.2);
  d.cyl(steel, 44, 6.8, 46, 0.05, 6); d.cyl(steel, 44.6, 6.8, 46, 0.03, 4.5);
  for (let i = 0; i < 3; i++) drift(31 + i * 6 + R() * 2, 43.2, 2.6 + R() * 1.6, 0.6, 1.2);

  // --- main pipe rack (east-west) ---
  const pipesA = [[-1.2, 4.05, 0.32, bleach], [-0.3, 4.1, 0.38, rustLight], [0.6, 4.0, 0.26, ochre], [1.35, 3.98, 0.24, green]];
  const pipesB = [[-1.0, 6.65, 0.22, steel], [0.2, 6.7, 0.3, bleach], [1.2, 6.6, 0.18, red]];
  for (const x of rackXs) {
    for (const dz of [-2, 2]) { d.boxOn(steel, x, 0, RACK_Z + dz, 0.36, 6.4, 0.36); d.boxOn(conc, x, 0, RACK_Z + dz, 0.7, 0.25, 0.7); }
    d.box(steel, x, 3.65, RACK_Z, 0.3, 0.3, 4.6); d.box(steel, x, 6.25, RACK_Z, 0.3, 0.3, 4.6);
    d.beam(steelDark, x, 0.6, RACK_Z - 2, x, 3.5, RACK_Z + 2, 0.12);
  }
  d.box(steel, (RACK_X0 + RACK_X1) / 2, 3.65, RACK_Z - 2.1, RACK_X1 - RACK_X0, 0.22, 0.14); d.box(steel, (RACK_X0 + RACK_X1) / 2, 3.65, RACK_Z + 2.1, RACK_X1 - RACK_X0, 0.22, 0.14);
  pipesA.forEach(([dz, y, r, mat], i) => { // each line drops off the east end through an elbow; the first feeds the big tank
    const xe = RACK_X1 + 6 - i * 1.1, yy = y + r - 0.2, z = RACK_Z + dz;
    d.run(mat, i ? [[RACK_X0 - 30, yy, z], [xe, yy, z], [xe, 0, z]] : [[RACK_X0 - 30, yy, z], [xe, yy, z], [xe, 0.9, z], [52.4, 0.9, z]], r, 16, r * 2.4);
  });
  for (const [dz, y, r, mat] of pipesB) { d.pipe(mat, RACK_X0 - 30, y + r - 0.2, RACK_Z + dz, RACK_X1 + 1.5, y + r - 0.2, RACK_Z + dz, r, 14); d.sphere(mat, RACK_X1 + 1.5, y + r - 0.2, RACK_Z + dz, r, { seg: 14, rings: 8, s: [0.6, 1, 1] }); }
  for (let x = RACK_X0; x < RACK_X1; x += 11 + R() * 6) for (const [dz, y, r] of pipesA) d.cyl(steelDark, x, y + r - 0.2, RACK_Z + dz, r * 1.18, 0.12, { rz: Math.PI / 2, seg: 14 });
  // north-south branch to the pump house
  for (const z of rack2Zs) { for (const dx of [-1.6, 1.6]) d.boxOn(steel, RACK2_X + dx, 0, z, 0.32, 5.2, 0.32); d.box(steel, RACK2_X, 4.4, z, 3.8, 0.28, 0.28); d.beam(steelDark, RACK2_X - 1.6, 0.6, z, RACK2_X + 1.6, 4.2, z, 0.1); }
  for (const [dx, r, mat] of [[-0.8, 0.3, bleach], [0.1, 0.24, ochre], [0.9, 0.2, rustLight]]) {
    d.run(mat, [[RACK2_X + dx, 3.9, RACK_Z + 0.3], [RACK2_X + dx, 4.55 + r, RACK_Z + 0.3], [RACK2_X + dx, 4.55 + r, RACK2_Z1 - 6], [-48 + dx, 5.4, -8 + dx]], r, 14, r * 2.2);
  }
  // ground run with expansion loops + sleepers
  const GZ = GROUND_RUN.z;
  for (const [dz, r, mat] of [[-0.45, 0.36, bleach], [0.45, 0.3, rustLight]]) {
    const y = 0.55 + r, z = GZ + dz, pts = [[GROUND_RUN.x0 - 40, y, z]];
    for (const [a, b] of GROUND_RUN.loops) pts.push([a, y, z], [a, 4.6, z], [b, 4.6, z], [b, y, z]);
    pts.push([GROUND_RUN.x1, y, z], [GROUND_RUN.x1 + 4, y, z - 6], [GROUND_RUN.x1 + 4, -0.3, z - 6]);
    d.run(mat, pts, r, 16, r * 2.4);
  }
  for (let x = GROUND_RUN.x0 - 38; x < GROUND_RUN.x1; x += 4) { if (GROUND_RUN.loops.some(([a, b]) => x > a - 1 && x < b + 1)) continue; d.boxOn(conc, x, 0, GZ, 0.5, 0.5, 2.2); }
  for (const [a, b] of GROUND_RUN.loops) for (const x of [a, b]) d.box(steelDark, x, 4.0, GZ, 0.2, 0.2, 2.2);

  // --- pump station ---
  for (const px of [-60, -55, -50]) {
    d.pipe(steel, px - 1.5, 0.95, -11, px + 0.4, 0.95, -11, 0.5, 16, { caps: true }); d.boxOn(green, px + 1.0, 0.3, -11, 1.1, 1.1, 1.0);
    d.cyl(steelDark, px + 1.0, 1.4, -11, 0.2, 0.2); d.pipe(bleach, px - 0.3, 1.4, -11, px - 0.3, 5.6, -11, 0.2, 10); d.pipe(rustLight, px - 1.5, 0.95, -11, px - 1.5, 0.95, -14.4, 0.24, 10);
  }
  for (const z of [-9.6, -8.4]) d.pipe(bleach, -46, 1.0, z, -40, 1.0, z, 0.22, 10);
  for (const [i, x] of [-45.6, -44.6, -43.6].entries()) {
    d.pipe(steel, x, 0.2, -9.5, x, 2.0, -9.5, 0.16, 10); d.cyl(steelDark, x, 1.1, -9.5, 0.24, 0.5, { seg: 10 });
    d.pipe(steelDark, x, 1.35, -9.5, x, 1.35, -8.85, 0.03, 6); d.torus(i === 1 ? red : yellow, x, 1.35, -8.8, 0.26, 0.03, { ts: 5, rs: 16 });
    d.box(steelDark, x, 1.35, -8.8, 0.5, 0.03, 0.03); d.box(steelDark, x, 1.35, -8.8, 0.03, 0.5, 0.03);
  }
  d.box(white, -44.6, 2.35, -8.95, 2.6, 0.45, 0.04); d.box(red, -44.6, 2.35, -8.92, 0.8, 0.3, 0.02);
  d.box(lampOn, -56, 4.65, -9, 0.6, 0.08, 0.3); d.box(lampOn, -51, 4.65, -9, 0.6, 0.08, 0.3);
  // bullet tanks on saddles
  for (const v of VESSELS) {
    const dx = v.ax === 'x' ? v.len / 2 : 0, dz = v.ax === 'x' ? 0 : v.len / 2;
    d.pipe(bleach, v.x - dx, v.cy, v.z - dz, v.x + dx, v.cy, v.z + dz, v.r, 28);
    for (const k of [-1, 1]) d.sphere(bleach, v.x + dx * k, v.cy, v.z + dz * k, v.r, { seg: 28, rings: 14, s: v.ax === 'x' ? [0.5, 1, 1] : [1, 1, 0.5] });
    for (const k of [-0.62, 0.62]) { d.boxOn(conc, v.x + dx * k, 0, v.z + dz * k, v.ax === 'x' ? 0.8 : v.r * 1.6, v.cy - v.r * 0.6, v.ax === 'x' ? v.r * 1.6 : 0.8); d.torus(steelDark, v.x + dx * k, v.cy, v.z + dz * k, v.r + 0.02, 0.04, { ry: v.ax === 'x' ? Math.PI / 2 : 0, rs: 28, ts: 5 }); }
    d.cyl(steelDark, v.x, v.cy + v.r - 0.06, v.z, 0.32, 0.45, { seg: 14 }); d.cyl(steelDark, v.x, v.cy + v.r + 0.39, v.z, 0.4, 0.06, { seg: 14 });
  }
  // knock-out drum by the tower road and the helipad fuel bullet: piping with elbows, ladders
  d.run(rustLight, [[24, 4.0, 12], [24, 5.2, 12], [18.5, 5.2, 12], [18.5, 5.2, -11]], 0.2, 12); d.run(ochre, [[24, 4.0, 8], [24, 4.8, 8], [27.4, 4.8, 8], [27.4, -0.2, 8]], 0.16, 12);
  d.run(ochre, [[18, 3.4, -78], [18, 4.0, -78], [18, 4.0, -74.6], [-2.2, 4.0, -74.6], [-2.2, 0.4, -74.6]], 0.11, 10); d.boxOn(red, 12.6, 0, -76.2, 0.7, 1.4, 0.5); d.box(white, 18, 2.1, -76.69, 3.4, 0.5, 0.02);
  for (const x of [8, 2.6]) d.cyl(steel, x, 0, -74.6, 0.06, 4.0, { seg: 8 });
  d.box(paintW, -79, 2.0, -2.72, 4, 0.5, 0.02);

  // --- cracking tower ---
  const T = TOWER;
  d.cyl(bleach, T.x, 0.4, T.z, T.r, T.h, { seg: 28 }); d.sphere(bleach, T.x, 0.4 + T.h, T.z, T.r, { thetaLength: Math.PI / 2, seg: 28 });
  d.cyl(concD, T.x, 0.4, T.z, T.r + 0.35, 4, { seg: 28 }); d.box(steelDark, T.x, 1.5, T.z + T.r + 0.36, 1.2, 2.0, 0.05);
  for (let y = 6; y < T.h; y += 5.5 + R() * 2) d.cyl(steelDark, T.x, y, T.z, T.r + 0.05, 0.18, { seg: 28 });
  for (let i = 0; i < 6; i++) { const a = R() * Math.PI * 2; d.box(rust, T.x + Math.cos(a) * (T.r + 0.01), 8 + R() * 30, T.z + Math.sin(a) * (T.r + 0.01), 0.05, 4 + R() * 8, 0.35, { ry: -a }); }
  for (const [k, y] of [10.4, 18.4, 26.4, 34.4, 42.4].entries()) {
    const ri = T.r + 0.05, ro = T.r + 1.6; d.geom(steelDark, new d.THREE.RingGeometry(ri, ro, 28).rotateX(-Math.PI / 2), T.x, y, T.z);
    d.geom(steelDark, new d.THREE.RingGeometry(ri, ro, 28).rotateX(Math.PI / 2), T.x, y - 0.06, T.z);
    d.torus(yellow, T.x, y + 1.05, T.z, ro - 0.05, 0.04, { rx: Math.PI / 2, rs: 40, ts: 5 }); d.torus(yellow, T.x, y + 0.55, T.z, ro - 0.05, 0.03, { rx: Math.PI / 2, rs: 40, ts: 5 });
    for (let i = 0; i < 14; i++) { const a = (i / 14) * Math.PI * 2; d.pipe(yellow, T.x + Math.cos(a) * (ro - 0.05), y, T.z + Math.sin(a) * (ro - 0.05), T.x + Math.cos(a) * (ro - 0.05), y + 1.05, T.z + Math.sin(a) * (ro - 0.05), 0.03, 5); }
    for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; d.beam(steel, T.x + Math.cos(a) * ri, y - 1.2, T.z + Math.sin(a) * ri, T.x + Math.cos(a) * (ro - 0.1), y - 0.05, T.z + Math.sin(a) * (ro - 0.1), 0.1); }
    // ladder from previous level, alternating sides
    const a = k % 2 ? 0.6 : 2.4; const lx = T.x + Math.cos(a) * (T.r + 0.45), lz = T.z + Math.sin(a) * (T.r + 0.45); const y0 = k === 0 ? 0.4 : y - 8;
    const tx = -Math.sin(a) * 0.25, tz = Math.cos(a) * 0.25;
    d.pipe(yellow, lx + tx, y0, lz + tz, lx + tx, y + 1.1, lz + tz, 0.03, 5); d.pipe(yellow, lx - tx, y0, lz - tz, lx - tx, y + 1.1, lz - tz, 0.03, 5);
    for (let yy = y0 + 0.3; yy < y; yy += 0.3) d.pipe(steel, lx + tx, yy, lz + tz, lx - tx, yy, lz - tz, 0.018, 4);
    for (let yy = y0 + 2.2; yy < y; yy += 0.9) d.torus(yellow, lx + Math.cos(a) * 0.35, yy, lz + Math.sin(a) * 0.35, 0.38, 0.02, { rx: Math.PI / 2, arc: Math.PI, ry: 0, rz: a + Math.PI / 2, rs: 8, ts: 3 });
  }
  d.cyl(redLamp, T.x, 0.4 + T.h + T.r - 0.1, T.z, 0.18, 0.3, { seg: 8 });
  // overhead lines from tower to the frame
  for (const y of [14, 22, 31]) d.pipe(bleach, T.x + T.r * 0.9, y, T.z + 0.4, TOWER2.x - TOWER2.r, y - 2, TOWER2.z + 0.4, 0.22, 10);
  d.pipe(rustLight, T.x, 2.0, T.z - T.r, T.x, 2.0, T.z - 10, 0.3, 12); d.pipe(rustLight, T.x, 2.0, T.z - 10, T.x - 14, 2.0, T.z - 10, 0.3, 12);
  // secondary column inside a braced steel frame
  d.cyl(bleach, TOWER2.x, 0.4, TOWER2.z, TOWER2.r, TOWER2.h, { seg: 20 }); d.sphere(bleach, TOWER2.x, 0.4 + TOWER2.h, TOWER2.z, TOWER2.r, { thetaLength: Math.PI / 2, seg: 20 });
  lattice(d, steel, TOWER2.x, TOWER2.z, 0.4, 30, 4.2, 4.2, 4, 5, 0.16);
  for (const y of [10, 20, 30]) d.box(steelDark, TOWER2.x, y, TOWER2.z, 6.2, 0.12, 6.2);
  // furnace stack + burner details
  d.cyl(rust, 3, 8, -22.5, 1.1, 20, { rt: 0.9, seg: 18 }); d.cyl(concD, 3, 0, -22.5, 1.5, 8, { seg: 18 }); for (const y of [12, 18, 24]) d.cyl(steelDark, 3, y, -22.5, 1.06, 0.2, { seg: 18 });
  for (let x = 0; x < 6; x += 1.2) d.box(steelDark, x - 0.4, 3.5, -11.97, 0.08, 7, 0.06);
  d.box(white, 2.5, 6.0, -11.95, 3.4, 0.6, 0.02);
  // plinth edge paint + base lamp
  d.box(yellow, 15, 0.41, -8.98, 12, 0.02, 0.06); d.box(lampOn, 15, 10.2, -11.4, 0.4, 0.1, 0.3);

  // --- storage tanks ---
  for (const t of [...TANKS, ...DAY_TANKS]) {
    const tm = d.m('metal_painted', t.c), sg = t.r > 6 ? 48 : 32;
    d.cyl(tm, t.x, 0, t.z, t.r, t.h, { seg: sg, open: true });
    d.sphere(t.r > 9 ? green : tm, t.x, t.h, t.z, t.r, { thetaLength: Math.PI / 2, seg: sg, rings: 8, s: [1, 0.14, 1] }); // shallow dome roof
    d.torus(steelDark, t.x, t.h, t.z, t.r + 0.02, 0.09, { rx: Math.PI / 2, rs: sg, ts: 6 }); d.cyl(steelDark, t.x, t.h + t.r * 0.14 - 0.06, t.z, 0.45, 0.5, { seg: 12 });
    d.cyl(concD, t.x, 0, t.z, t.r + 0.4, 0.35, { seg: 40 });
    for (let y = 2.2; y < t.h; y += 2.4) d.cyl(steelDark, t.x, y, t.z, t.r + 0.03, 0.08, { seg: 40 });
    for (let i = 0; i < 7; i++) { const a = R() * Math.PI * 2, len = 2 + R() * 6; d.box(rust, t.x + Math.cos(a) * (t.r + 0.04), t.h - len / 2 - R() * 2, t.z + Math.sin(a) * (t.r + 0.04), 0.04, len, 0.2 + R() * 0.5, { ry: -a }); }
    // wrapped stair
    const steps = 20; for (let i = 0; i < steps; i++) { const a = 0.4 + (i / steps) * 1.7, y = (i / steps) * t.h; const x = t.x + Math.cos(a) * (t.r + 0.5), z = t.z + Math.sin(a) * (t.r + 0.5); d.box(steelDark, x, y + 0.3, z, 0.9, 0.06, 0.4, { ry: -a }); d.pipe(yellow, x, y + 0.3, z, x + Math.cos(a) * 0.45, y + 1.3, z + Math.sin(a) * 0.45, 0.025, 4); }
    d.box(paintW, t.x + Math.cos(-2.2) * (t.r + 0.04), t.h * 0.55, t.z + Math.sin(-2.2) * (t.r + 0.04), 0.03, 1.6, t.r * 0.7, { ry: 2.2 });
  }
  // Horton spheres
  for (const s of SPHERES) {
    d.sphere(bleach, s.x, s.r * 1.4, s.z, s.r, { seg: 32, rings: 18 }); d.cyl(steelDark, s.x, s.r * 1.4 - 0.1, s.z, s.r + 0.03, 0.2, { seg: 32 });
    for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2, lx = s.x + Math.cos(a) * s.r * 0.86, lz = s.z + Math.sin(a) * s.r * 0.86; d.cyl(steel, lx, 0, lz, 0.22, s.r * 1.4, { seg: 8 }); }
    for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2, b = ((i + 1) / 8) * Math.PI * 2, rr = s.r * 0.86; d.pipe(steelDark, s.x + Math.cos(a) * rr, 0.6, s.z + Math.sin(a) * rr, s.x + Math.cos(b) * rr, s.r * 1.1, s.z + Math.sin(b) * rr, 0.05, 4); }
  }

  // --- flare stacks: red/white bands, guy wires, flame ---
  for (const f of FLARES) {
    const seg = 7; for (let i = 0; i < seg; i++) d.cyl(i % 2 ? white : red, f.x, (i / seg) * f.h, f.z, 0.85 - i * 0.03, f.h / seg, { rt: 0.85 - (i + 1) * 0.03, seg: 24 });
    d.boxOn(concD, f.x, 0, f.z, 3, 0.6, 3); d.cyl(steelDark, f.x, f.h - 0.4, f.z, 1.1, 0.9, { seg: 16 });
    for (let i = 0; i < 3; i++) { const a = (i / 3) * Math.PI * 2 + 0.3; for (const k of [0.45, 0.8]) d.pipe(wire, f.x, f.h * k, f.z, f.x + Math.cos(a) * f.h * 0.55, 0.3, f.z + Math.sin(a) * f.h * 0.55, 0.025, 4); d.boxOn(concD, f.x + Math.cos(a) * f.h * 0.55, 0, f.z + Math.sin(a) * f.h * 0.55, 1.2, 0.5, 1.2); }
    d.cyl(flame, f.x + 0.4, f.h + 0.5, f.z, 0.9, 5.5, { rt: 0.05, seg: 10, rz: -0.25 }); d.cyl(flameCore, f.x + 0.2, f.h + 0.4, f.z, 0.5, 3, { rt: 0.05, seg: 8, rz: -0.2 });
    d.cyl(redLamp, f.x, f.h * 0.5, f.z + 0.88, 0.12, 0.2, { seg: 6 });
  }

  // --- control bunker: smooth berm, facade trim, blast door, vents, mast ---
  d.sphere(sand, BUNKER.x, 0, BUNKER.z, 1, { thetaLength: Math.PI / 2, seg: 32, rings: 10, s: [15, 5.4, 12.2] });
  d.sphere(sandDark, BUNKER.x - 9, 0, BUNKER.z + 9.5, 1, { thetaLength: Math.PI / 2, s: [4, 1.6, 2.4] }); d.sphere(sandDark, BUNKER.x + 9, 0, BUNKER.z + 9.5, 1, { thetaLength: Math.PI / 2, s: [4, 1.5, 2.4] });
  d.box(concD, 50, 4.7, -51, 15, 0.25, 2.6); d.box(concD, 50, 3.5, -49.6, 4.2, 0.3, 0.8);
  d.box(d.m('metal_painted', 0x6a6a58), 50, 1.7, -50.62, 3.1, 3.3, 0.2);
  for (let y = 0.5; y < 3.3; y += 0.7) d.box(steelDark, 50, y, -50.5, 3.0, 0.08, 0.06);
  d.cyl(steelDark, 51.2, 1.6, -50.45, 0.22, 0.12, { rx: Math.PI / 2, seg: 12 }); d.box(yellow, 48.2, 1.7, -50.0, 0.12, 3.3, 0.02); d.box(yellow, 51.8, 1.7, -50.0, 0.12, 3.3, 0.02);
  d.box(d.m('emissive_screen', 0x40d070, { emissive: 2 }), 52.4, 1.4, -49.98, 0.22, 0.3, 0.03); d.boxOn(steelDark, 52.4, 1.1, -49.9, 0.36, 0.6, 0.12);
  d.cyl(redLamp, 50, 4.0, -49.5, 0.14, 0.24, { seg: 8 });
  for (const [x, z] of [[44, -62], [56, -64], [50, -70]]) { d.cyl(steel, x, 3.4, z, 0.35, 2.6, { seg: 12 }); d.cyl(steelDark, x, 6.0, z, 0.55, 0.4, { rt: 0.2, seg: 12 }); }
  lattice(d, steel, 58, -68, 3.0, 16, 0.5, 0.25, 3, 2, 0.05); d.cyl(redLamp, 58, 19.0, -68, 0.1, 0.18, { seg: 6 });
  for (const x of [43.5, 56.5]) d.box(white, x, 2.2, -49.98, 1.6, 0.35, 0.02);

  // --- helipad: H, ring, edge lights, windsock ---
  d.plate(paintW, -18.2, 0.31, -78, 1.1, 8); d.plate(paintW, -11.8, 0.31, -78, 1.1, 8); d.plate(paintW, -15, 0.31, -78, 5.4, 1.1);
  d.disc(hasKit ? d.m('_paint_yellow') : d.m('plaster', 0xd8b347), -15, 0.305, -78, 9.4, 48, 8.8);
  for (const gl of glows) if (gl.pos.y < 0.5) d.cyl(steelDark, gl.pos.x, 0.3, gl.pos.z, 0.12, 0.06, { seg: 8 });
  d.cyl(steel, -30, 0, -63, 0.07, 6); d.torus(steelDark, -29.5, 5.85, -63, 0.42, 0.03, { ry: Math.PI / 2, rs: 12 });
  for (let i = 0; i < 5; i++) d.cyl(i % 2 ? fabricW : fabric, -29.5 + i * 0.62 + 0.31, 5.85 - i * 0.12, -63, 0.4 - i * 0.04, 0.62, { rt: 0.4 - (i + 1) * 0.04, rz: Math.PI / 2 + 0.18, seg: 12, open: true });
  // fuel bladder
  d.sphere(tarp, -40, 0, -72, 1, { thetaLength: Math.PI / 2, s: [3.5, 0.9, 2.2] }); d.pipe(steelDark, -36.6, 0.2, -72, -27, 0.32, -73, 0.06, 6);
  for (let i = 0; i < 6; i++) drift(-27 + R() * 24, -91 - R() * 1.5, 2.5 + R() * 1.8, 0.45, 1.2);

  // --- lamp heads for streetlights + utility poles with drooping lines ---
  const poles = [-106, -56, -30, -2.6, 22.6, 48, 73, 98].map((x) => [x, 83.6 + R() * 1.2]);
  for (const [x, z] of poles) { d.cyl(d.m('wood', 0x6b5a46), x, 0, z, 0.13, 9, { rt: 0.1, seg: 8 }); d.box(d.m('wood', 0x6b5a46), x, 8.4, z, 0.12, 0.12, 2.2); }
  for (let i = 0; i < poles.length - 1; i++) for (const dz of [-0.9, 0.9]) { const [ax, az] = poles[i], [bx, bz] = poles[i + 1]; const mx = (ax + bx) / 2, mz = (az + bz) / 2 + dz; d.pipe(wire, ax, 8.5, az + dz, mx, 7.6, mz, 0.015, 3); d.pipe(wire, mx, 7.6, mz, bx, 8.5, bz + dz, 0.015, 3); }

  // --- clutter: tyres, debris, scattered sand drifts ---
  for (let i = 0; i < 40; i++) { const x = (R() - 0.5) * 200, z = (R() - 0.5) * 170; if (Math.abs(x - 10) < 6 && z > 40) continue; drift(x, z, 2.5 + R() * 5, 0.25 + R() * 0.4, 1.4 + R() * 2.4, R() * 3); }
  for (let i = 0; i < 14; i++) { const x = -60 + R() * 120, z = -80 + R() * 140; d.torus(d.m('asphalt', 0x161616), x, 0.12, z, 0.34, 0.12, { rx: Math.PI / 2, ts: 6, rs: 12 }); }

  // --- backdrop: distant dunes and mesas (no collision, outside bounds) ---
  for (let i = 0; i < 26; i++) { const a = (i / 26) * Math.PI * 2 + R() * 0.2, rr = 175 + R() * 60; d.mound(duneBg, Math.cos(a) * rr, -2, Math.sin(a) * rr, 36 + R() * 34, 7 + R() * 11, 22 + R() * 18, { ry: a, seed: 40 + i, skew: 0.6, lump: 0.3, seg: 28, rings: 9 }); }
  for (let i = 0; i < 16; i++) { const a = (i / 16) * Math.PI * 2 + R() * 0.25, rr = 142 + R() * 22; d.mound(sand, Math.cos(a) * rr, -0.4, Math.sin(a) * rr, 18 + R() * 12, 4 + R() * 6, 14 + R() * 10, { ry: R() * 3, seed: 120 + i, skew: 0.5, lump: 0.35, seg: 28, rings: 9 }); }
  for (let i = 0; i < 7; i++) { const a = -2.4 + i * 0.5 + R() * 0.2, rr = 300 + R() * 60; d.rock(rockBg, Math.cos(a) * rr, 8, Math.sin(a) * rr, 40 + R() * 40, 26 + R() * 20, 30 + R() * 20, R() * 3, 50 + i, 4); }

  // --- approach: roadside pipeline with a truss bridge over the road, tanker wreck, dunes, gate gantry ---
  const B = BRIDGE;
  for (const [dz, r, mat] of [[-0.4, 0.3, bleach], [0.42, 0.22, ochre]]) {
    const z = B.z + dz, y = 0.62 + r;
    d.run(mat, [[B.x0, y, z], [B.xw, y, z], [B.xw, B.y, z], [B.xe, B.y, z], [B.xe, y, z], [B.xn + dz, y, z], [B.xn + dz, y, 64.4]], r, 16, r * 2.6);
  }
  for (let x = -73; x < B.xw - 1.5; x += 4.5) d.boxOn(conc, x, 0, B.z, 0.45, 0.62, 1.8);
  for (let x = B.xe + 2.4; x < B.xn - 1.5; x += 4) d.boxOn(conc, x, 0, B.z, 0.45, 0.62, 1.8);
  for (let z = 67.5; z < B.z - 1.6; z += 4) d.boxOn(conc, B.xn, 0, z, 1.8, 0.62, 0.45);
  for (const [x, z, ry] of [[-30, B.z, 0], [-52, B.z, 0], [28, B.z, 0], [B.xn, 72, Math.PI / 2]]) for (const [dz, r] of [[-0.4, 0.3], [0.42, 0.22]]) d.cyl(steelDark, x + (ry ? dz : 0), 0.62 + r, z + (ry ? 0 : dz), r * 1.22, 0.14, ry ? { rx: Math.PI / 2, seg: 16 } : { rz: Math.PI / 2, seg: 16 });
  for (const px of [B.xw + 1, B.xe - 1]) {
    for (const dz of [-0.75, 0.75]) { d.boxOn(steel, px, 0, B.z + dz, 0.3, B.y + 0.7, 0.3); d.boxOn(conc, px, 0, B.z + dz, 0.62, 0.3, 0.62); }
    d.beam(steelDark, px, 0.5, B.z - 0.75, px, B.y - 0.7, B.z + 0.75, 0.1); d.beam(steelDark, px, 0.5, B.z + 0.75, px, B.y - 0.7, B.z - 0.75, 0.1);
  }
  for (const dz of [-0.75, 0.75]) {
    d.box(steel, (B.xw + B.xe) / 2, B.y - 0.45, B.z + dz, B.xe - B.xw - 2, 0.2, 0.14); d.box(steel, (B.xw + B.xe) / 2, B.y + 0.62, B.z + dz, B.xe - B.xw - 2, 0.16, 0.12);
    for (let i = 0; i < 8; i++) { const xa = B.xw + 1 + i * 2.4; d.beam(steelDark, xa, i % 2 ? B.y + 0.62 : B.y - 0.45, B.z + dz, xa + 2.4, i % 2 ? B.y - 0.45 : B.y + 0.62, B.z + dz, 0.08); }
  }
  for (let x = B.xw + 1; x <= B.xe - 0.9; x += 2.4) d.box(steel, x, B.y - 0.39, B.z, 0.14, 0.12, 1.6);
  d.box(yellow, 10, B.y - 0.8, B.z + 0.84, 7, 0.34, 0.04); for (let i = 0; i < 7; i++) d.box(steelDark, 7 + i, B.y - 0.8, B.z + 0.865, 0.34, 0.34, 0.02, { rz: 0.6 });
  { // jack-knifed fuel tanker on the east shoulder
    const tk = TANKER, x = tk.x, zc = (tk.z0 + tk.z1) / 2;
    d.pipe(bleach, x, 1.95, tk.z0 + 2.9, x, 1.95, tk.z1 - 0.5, 1.1, 28); for (const z of [tk.z0 + 2.9, tk.z1 - 0.5]) d.sphere(bleach, x, 1.95, z, 1.1, { seg: 28, rings: 14, s: [1, 1, 0.4] });
    for (const z of [tk.z0 + 3.7, zc + 1, tk.z1 - 1.3]) d.torus(steelDark, x, 1.95, z, 1.11, 0.035, { rs: 28, ts: 5 });
    d.boxOn(steelDark, x, 0.62, zc + 1.2, 1.9, 0.24, tk.z1 - tk.z0 - 3); d.cyl(steelDark, x, 3.0, zc + 1, 0.3, 0.14, { seg: 12 }); d.box(red, x - 1.105, 1.95, zc + 1, 0.02, 0.5, 2.6);
    d.boxOn(rustLight, x, 0.5, tk.z0 + 1.1, 2.3, 2.1, 2.0); d.box(glass, x, 2.0, tk.z0 + 0.08, 1.9, 0.7, 0.04); d.boxOn(steelDark, x, 0.4, tk.z0 + 0.08, 2.34, 0.36, 0.2);
    for (const z of [tk.z0 + 1.0, tk.z1 - 2.5, tk.z1 - 1.3]) for (const k of [-1, 1]) d.pipe(tyre, x + k * 0.82, 0.5, z, x + k * 1.2, 0.5, z, 0.5, 16, { caps: true });
    drift(x + 1.9, zc, 1.6, 0.8, 3.6); d.disc(stain, x - 1.6, 0.046, tk.z1 - 1, 2.4, 18);
  }
  // dunes hemming the approach in (and one drifted inside the compound)
  DUNES.forEach(([x, z, sx, sy, sz, skew], i) => { d.mound(sand, x, 0, z, sx, sy, sz, { seed: 70 + i, skew, lump: 0.3, seg: 40, rings: 12 }); d.mound(sand, x + sx * 0.55, 0, z + sz * 0.72, sx * 0.5, sy * 0.2, sz * 0.4, { seed: 90 + i, skew: 0.3, lump: 0.4, ry: 0.4 }); });
  for (let i = 0; i < 46; i++) { const x = (R() - 0.5) * 200, z = (R() - 0.5) * 180, k = 0.14 + R() * 0.3; if (Math.abs(x - 10) < 5 && z > 40) continue; d.rock(stone, x, k * 0.2, z, k, k * 0.6, k * 0.85, R() * 3, 300 + i, 2); }
  // gate gantry with the site sign, floodlight masts
  for (const gx of [0, 20]) d.boxOn(steel, gx, 3.8, 64.5, 0.3, 1.9, 0.3);
  d.box(steel, 10, 5.55, 64.5, 20.6, 0.3, 0.3); d.box(white, 10, 4.7, 64.72, 8.4, 1.1, 0.06); d.box(red, 10, 5.12, 64.76, 8.4, 0.2, 0.02);
  for (let i = 0; i < 6; i++) d.box(steelDark, 6.9 + i * 1.25, 4.6, 64.76, 0.9, 0.34, 0.02);
  for (const [x, z] of GATE_MASTS) {
    d.cyl(steel, x, 0, z, 0.16, 11, { rt: 0.09, seg: 12 }); d.boxOn(concD, x, 0, z, 0.8, 0.4, 0.8); d.box(steel, x, 10.9, z + 0.3, 1.7, 0.1, 0.1);
    for (const k of [-0.6, 0.6]) { d.box(steelDark, x + k, 10.75, z + 0.5, 0.5, 0.3, 0.4, { rx: 0.5 }); d.box(lampOn, x + k, 10.6, z + 0.62, 0.42, 0.04, 0.3, { rx: 0.5 }); }
  }

  d.flush(group);
}

export default {
  id: 'refinery',
  name: 'Saba Fields Refinery',
  timeOfDay: 'day',
  bounds: { min: { x: -110, y: -10, z: -97 }, max: { x: 108, y: 80, z: 97 } },
  ground: { material: 'sand', outer: 'sand', hills: 14, pad: 30 },
  glows,
  markers,
  blocks,
  props,
  colliders,
  interactables: [
    { id: 'pump_valve', marker: 'pump_valve', kind: 'use', duration: 3, prompt: 'Hold F to close the feed valve' },
    { id: 'bunker_door', marker: 'bunker_door', kind: 'hack', duration: 4, prompt: 'Hold F to bypass the blast door' },
    { id: 'tower_charge', marker: 'tower_charge', kind: 'plant', duration: 3, prompt: 'Hold F to plant the charge' },
    { id: 'flare', marker: 'flare', kind: 'use', duration: 1, prompt: 'Hold F to pop the flare' },
  ],
  pickups,
  lights,
  decorate,
};
