// Kharzan Pass — alpine outpost in snow, ~200 x 200 m playable. Owned by G5b.
// Route: player_start (south-west trailhead) -> ridge (path between rock walls and pines) ->
// radar_station (radome on a steel platform) -> bunker_entrance (portal cut into the rock
// massif) -> barracks (enterable huts) -> comms_array (masts and dishes) -> cable_car (station
// on the north-east cliff edge; the cabin hangs over the gorge) -> extract.
// The gorge is a terrain cut (ground.cuts); everything past the cliff is view-only backdrop.
import { rng, mk, face, spawnGroup, blk, col, colCyl, hutBlocks, createDecor, lattice } from './_b_helpers.js';

const markers = {
  player_start: mk(-80, 94, face(-80, 94, -68, 66)),
  ridge: mk(-68, 66, face(-68, 66, -48, 20)),
  radar_station: mk(-44, 28, 0),
  radar_override: mk(-36, 21.4, 0),
  bunker_entrance: mk(-7, -22, 0),
  bunker_charge: mk(-7, -30.6, 0),
  barracks: mk(30, -38, face(30, -38, 30, -55)),
  comms_array: mk(48, 2, face(48, 2, 62, -3)),
  comms_upload: mk(56.6, -3, face(56.6, -3, 62, -3)),
  cable_car: mk(80, -68, face(80, -68, 92, -88)),
  cable_car_lever: mk(85.4, -78.5, face(85.4, -78.5, 82, -78.5), 0.4),
  extract: mk(94, -88, face(94, -88, 120, -88), 0.4),
  // extras for mission writers
  sniper_perch: mk(-58, 40, face(-58, 40, -44, 12), 0),
  plans_room: mk(41, -63, 0),
  cabin: mk(94, -88, face(94, -88, 120, -88), 0.4),
  pk_ridge_ammo: mk(-72, 74), pk_radar_health: mk(-30.5, 22), pk_radar_ammo: mk(-53, 32.2), pk_bunker_ammo: mk(-17, -26),
  pk_barracks_health: mk(26, -50), pk_barracks_ammo: mk(42, -50), pk_comms_ammo: mk(56, 6), pk_comms_health: mk(68.5, -8),
  pk_cable_ammo: mk(79, -86, 0, 0.4), pk_cable_health: mk(97, -79, 0, 0.4),
};
spawnGroup(markers, 'ridge', [[-62, 50], [-76, 46], [-55, 40], [-84, 56], [-70, 38]], [-78, 90]);
spawnGroup(markers, 'radar', [[-56, 26], [-30, 30], [-62, 4], [-26, 8], [-50, -4], [-38, 40], [-20, 20]], [-65, 60]);
spawnGroup(markers, 'bunker', [[-18, -20], [4, -18], [-24, -10], [10, -8], [-8, -12], [14, -26], [-2, -4]], [-40, 20]);
spawnGroup(markers, 'barracks', [[23, -49], [39, -49], [23, -63], [32, -56], [52, -50], [14, -42], [48, -40], [53, -64], [30, -72]], [-5, -24]);
spawnGroup(markers, 'comms', [[54, 13], [72, -10], [64, 14], [80, -1], [47, -10], [90, -22], [62, 26]], [20, -10]);
spawnGroup(markers, 'cablecar', [[76, -64], [90, -66], [70, -80], [96, -72], [86, -93, 0.4], [72, -94], [62, -72]], [40, -50]);

// ---- features shared by colliders and decor ----
const RADAR = { x: -48, z: 12, deck: 9, half: 4.6, dome: 5.6 };
const MASTS = [{ x: 74, z: 12, h: 34, w: 1.1 }, { x: 84, z: -16, h: 28, w: 0.9 }, { x: 52, z: 20, h: 22, w: 0.8 }];
const DISHES = [{ x: 70, z: 24, r: 3.6, yaw: 2.3 }, { x: 88, z: 4, r: 3.0, yaw: 2.9 }];
const STATION = { x0: 78, x1: 99, z0: -98, z1: -76, y: 0.4 };
const WHEEL = { x: 97.5, y: 6.6, z: -87 };
const ROCKS = []; // {x,y,z,sx,sy,sz,ry,seed,solid}
const TRAIL = [[-80, 94], [-68, 66], [-50, 30], [-44, 22], [-10, -20], [28, -40], [60, -10], [56, -40], [82, -72]]; // trodden route
const PATHS = [[-80, 94], [-68, 66], [-50, 30], [-44, 18], [-10, -20], [28, -40], [60, -10], [82, -80], [-44, 18], [55, 0]];
const nearPath = (x, z, d) => { for (let i = 0; i + 1 < PATHS.length; i++) { const [ax, az] = PATHS[i], [bx, bz] = PATHS[i + 1]; const vx = bx - ax, vz = bz - az; const t = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / (vx * vx + vz * vz))); if (Math.hypot(ax + vx * t - x, az + vz * t - z) < d) return true; } return false; };
const KEEP = [[-48, 12, 14], [-36, 17, 8], [-7, -26, 14], [33, -57, 22], [70, 4, 24], [88, -86, 20], [-22, -55, 26]]; // built-up areas: x, z, radius
const PINES = [];
{
  const R = rng(9001);
  // west ridge wall and the eastern outcrops that pinch the ridge path
  for (let z = 104; z > -10; z -= 9 + R() * 5) ROCKS.push({ x: -97 + R() * 4, y: 0, z, sx: 6 + R() * 5, sy: 7 + R() * 9, sz: 6 + R() * 4, ry: R() * 3, seed: ROCKS.length + 1, solid: true });
  for (const [x, z, s] of [[-50, 86, 6], [-46, 72, 5], [-52, 58, 4.5], [-58, 48, 2.2], [-74, 82, 2.0], [-66, 98, 3.5], [-86, 30, 4], [-64, 20, 2.4], [-22, 36, 2.2], [-12, 10, 1.8], [6, 4, 2.6], [20, -20, 1.6], [58, -30, 2.4], [70, -50, 2.0], [28, -10, 3.2], [90, 40, 6], [60, 50, 5], [20, 60, 7], [-20, 70, 6], [96, 70, 8]]) {
    ROCKS.push({ x, y: 0, z, sx: s * (1 + R() * 0.5), sy: s * (0.7 + R() * 0.5), sz: s * (0.9 + R() * 0.4), ry: R() * 3, seed: ROCKS.length + 1, solid: true });
  }
  // the bunker massif (big overlapping boulders behind the portal)
  for (const [x, z, sx, sy, sz] of [[-22, -50, 20, 22, 16], [-4, -52, 14, 18, 18], [-38, -44, 12, 14, 14], [8, -44, 8, 10, 10], [-28, -66, 22, 28, 14], [-6, -70, 18, 24, 12], [-44, -60, 12, 18, 14], [-14, -40, 10, 12, 7]]) {
    ROCKS.push({ x, y: -2, z, sx, sy, sz, ry: R() * 3, seed: ROCKS.length + 11, solid: true });
  }
  // cliff lip along the gorge
  for (let z = -56; z > -104; z -= 6) ROCKS.push({ x: 103 + R() * 3, y: -3, z, sx: 4 + R() * 3, sy: 4 + R() * 2, sz: 4, ry: R() * 3, seed: ROCKS.length + 31, solid: false });
  // pines: clusters away from the paths and buildings
  const near = nearPath, keep = KEEP;
  let tries = 0;
  while (PINES.length < 120 && tries++ < 3000) {
    const x = -104 + R() * 206, z = -104 + R() * 214;
    if (near(x, z, 9)) continue;
    if (keep.some(([kx, kz, r]) => Math.hypot(x - kx, z - kz) < r)) continue;
    if (x > 96 && z < -50) continue;
    if (ROCKS.some((r) => Math.hypot(x - r.x, z - r.z) < Math.max(r.sx, r.sz) * 0.8)) continue;
    if (PINES.some((p) => Math.hypot(x - p.x, z - p.z) < 3.2)) continue;
    PINES.push({ x, z, h: 7 + R() * 9, r: 1.6 + R() * 1.2, ry: R() * 6, lean: (R() - 0.5) * 0.06 });
  }
  // a ring of forest outside the bounds for the skyline
  for (let i = 0; i < 90; i++) { const a = R() * Math.PI * 2, rr = 118 + R() * 40; const x = Math.cos(a) * rr, z = Math.sin(a) * rr; if (x > 100 && z < -40) continue; PINES.push({ x, z, h: 9 + R() * 10, r: 2 + R() * 1.4, ry: R() * 6, lean: 0, out: true }); }
}

const blocks = [
  // radar ops hut
  blk(-40, 0, 14, -32, 3.0, 20.4, 'concrete'),
  // bunker portal (facade, lintel, wing walls) — the massif behind is rock decor + colliders
  blk(-15, 0, -34, -9, 5.6, -32, 'concrete'), blk(-5, 0, -34, 1, 5.6, -32, 'concrete'), blk(-9, 3.8, -34, -5, 5.6, -32, 'concrete'),
  blk(-17, 0, -33, -15, 3.4, -27, 'concrete'), blk(1, 0, -33, 3, 3.4, -27, 'concrete'),
  // barracks: three enterable huts, mess hall (enterable from the east), fuel shed
  ...hutBlocks(18, -52, 28, -46, { doorSide: 's' }),
  ...hutBlocks(34, -52, 44, -46, { doorSide: 's', doorAt: 0.3 }),
  ...hutBlocks(18, -66, 28, -60, { doorSide: 'n', doorAt: 0.65 }),
  ...hutBlocks(34, -68, 48, -58, { doorSide: 'e', h: 3.2, wall: 'concrete', roof: 'concrete_dark' }),
  blk(52, 0, -76, 58, 2.6, -72, 'corrugated'),
  // comms equipment shelter
  blk(58, 0, -6, 66, 3.0, 0, 'metal_painted'),
  // cable car station platform, operator booth
  blk(STATION.x0, 0, STATION.z0, STATION.x1, STATION.y, STATION.z1, 'concrete'),
  blk(80, STATION.y, -80, 84.6, 3.0, -77, 'plywood'),
  // low snow-covered sandbag/stone walls for cover on the approach
  blk(-34, 0, 4, -27, 1.0, 4.8, 'sandbag'), blk(-60, 0, 30, -54, 1.0, 30.8, 'sandbag'), blk(10, 0, -36, 16, 1.0, -35.2, 'sandbag'),
  blk(60, 0, -66, 66, 1.0, -65.2, 'sandbag'), blk(70, 0, -58, 70.8, 1.0, -52, 'sandbag'),
];

const colliders = [];
for (const r of ROCKS) if (r.solid && r.x < 102) colliders.push(col(r.x - r.sx * 0.62, 0, r.z - r.sz * 0.62, r.x + r.sx * 0.62, Math.max(1, r.y + r.sy * 0.85), r.z + r.sz * 0.62, 'concrete'));
for (const p of PINES) if (!p.out) colliders.push(colCyl(p.x, p.z, 0.8, 0, p.h * 0.7, 'wood'));
for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) colliders.push(col(RADAR.x + dx * RADAR.half - 0.3, 0, RADAR.z + dz * RADAR.half - 0.3, RADAR.x + dx * RADAR.half + 0.3, RADAR.deck, RADAR.z + dz * RADAR.half + 0.3, 'metal'));
colliders.push(col(RADAR.x - RADAR.half - 0.5, RADAR.deck - 0.3, RADAR.z - RADAR.half - 0.5, RADAR.x + RADAR.half + 0.5, RADAR.deck + 7, RADAR.z + RADAR.half + 0.5, 'metal'));
colliders.push(col(-9, 0, -32.6, -5, 3.8, -32, 'metal')); // blast door
for (const m of MASTS) colliders.push(colCyl(m.x, m.z, m.w * 1.2, 0, m.h, 'metal'));
for (const d of DISHES) colliders.push(colCyl(d.x, d.z, 1.3, 0, 3.4, 'metal'));
for (const [x, z] of [[STATION.x0 + 0.5, STATION.z0 + 0.5], [STATION.x0 + 0.5, STATION.z1 - 0.5], [STATION.x1 - 0.5, STATION.z0 + 0.5], [STATION.x1 - 0.5, STATION.z1 - 0.5]]) colliders.push(col(x - 0.25, 0, z - 0.25, x + 0.25, 7, z + 0.25, 'metal'));
colliders.push(col(95.5, 0, -89.5, 99, 6, -84.5, 'metal')); // bullwheel housing
colliders.push(col(98.8, 0, -98, 99.2, 1.5, -60, 'metal')); // edge railing along the gorge
colliders.push(col(5.5, 0, -55.6, 11.5, 3.0, -51.4, 'metal')); // frozen truck

const props = [];
const P = (kind, x, z, yaw = 0, y = 0) => props.push({ kind, pos: { x, y, z }, yaw });
{
  // trailhead + ridge
  P('car_wreck', -88, 88, 0.4); P('crate', -74, 80, 0.3); P('barrel', -60, 64); P('barrel', -60.6, 64.6); P('sandbags', -68, 50, 0.1); P('crate', -80, 62, 0.8);
  P('pallet', -56, 72, 0.3); P('crate', -56.2, 72.1, 0.4, 0.15);
  // radar
  P('generator', -42, 6, 1.57); P('barrel_explosive', -56, 18); P('crate', -30, 12, 0.2); P('crate', -29.4, 13.2, 0.9); P('container', -66, 10, 1.3);
  P('streetlight', -34, 24); P('sandbags', -50, 36, 0.05); P('barrier', -24, 28, 0.6); P('car_wreck', -20, 4, 2.0);
  // between radar and bunker
  P('crate', -26, -6, 0.5); P('barrel', -16, 0); P('barrel', -15.4, 0.7); P('sandbags', -4, -2, 0.3);
  // bunker portal
  P('sandbags', -14, -24, 0); P('sandbags', 0, -24, 0); P('crate', -19, -29, 0.2); P('barrel_explosive', 4, -30); P('generator', 6, -26, 0.4); P('pallet', -18, -22, 0.1);
  // barracks
  P('crate', 20.4, -50.6, 0.1); P('crate', 26.5, -47.5, 0.4); P('crate', 36, -50.5, 0.3); P('barrel', 42.8, -47.4); P('crate', 20, -64.6, 0.1); P('crate', 45.8, -66.5, 0.2);
  P('car_wreck', 16, -58, 1.4); P('barrel_explosive', 50, -70); P('barrel', 51, -74); P('barrel', 51.6, -74.6); P('streetlight', 31, -44); P('streetlight', 50, -56);
  P('crate', 30, -44, 0.6); P('sandbags', 22, -40, 0.1); P('sandbags', 40, -42, -0.1); P('pallet', 46, -48, 0.3); P('container', 8, -66, 1.52);
  // to comms
  P('crate', 40, -22, 0.3); P('car_wreck', 46, -14, 0.9); P('barrier', 54, -20, 0.3);
  // comms
  P('generator', 60, 3, 0); P('crate', 67.5, 3, 0.2); P('barrel', 56, -8.5); P('barrel', 56.7, -8); P('sandbags', 74, -4, 1.4); P('crate', 78, 18, 0.7); P('container', 92, 18, 0.2);
  P('barrel_explosive', 86, -8); P('streetlight', 64, 8);
  // cable car
  P('crate', 81, -88, 0.2, STATION.y); P('crate', 81.6, -89.2, 0.7, STATION.y); P('barrel', 92, -96, 0, STATION.y); P('sandbags', 80, -73, 0); P('sandbags', 92, -73.5, 0.05);
  P('car_wreck', 66, -86, 2.6); P('container', 70, -96, 0.1); P('barrier', 74, -76, 1.3); P('streetlight', 77, -74);
}

const pickups = [
  { kind: 'ammo', marker: 'pk_ridge_ammo' }, { kind: 'health', marker: 'pk_radar_health' }, { kind: 'ammo', marker: 'pk_radar_ammo' },
  { kind: 'ammo', marker: 'pk_bunker_ammo' }, { kind: 'grenades', marker: 'pk_bunker_ammo', offset: { x: 1.4, y: 0, z: 0 } },
  { kind: 'health', marker: 'pk_barracks_health' }, { kind: 'ammo', marker: 'pk_barracks_ammo' }, { kind: 'armor', marker: 'plans_room' },
  { kind: 'ammo', marker: 'pk_comms_ammo' }, { kind: 'health', marker: 'pk_comms_health' },
  { kind: 'ammo', marker: 'pk_cable_ammo' }, { kind: 'health', marker: 'pk_cable_health' }, { kind: 'grenades', marker: 'pk_cable_ammo', offset: { x: 0, y: 0, z: 1.4 } },
];

const glows = [
  { pos: { x: -36, y: 2.7, z: 20.6 }, color: 0xffd9a0, size: 0.14, pool: 2.6 }, { pos: { x: -7, y: 4.4, z: -31.6 }, color: 0xffa040, size: 0.18, pool: 3.5 },
  { pos: { x: 23, y: 2.5, z: -45.7 }, color: 0xffcf90, size: 0.12, pool: 2.2 }, { pos: { x: 37, y: 2.5, z: -45.7 }, color: 0xffcf90, size: 0.12, pool: 2.2 },
  { pos: { x: 56.8, y: 2.6, z: -3 }, color: 0xdfeaff, size: 0.12, pool: 2.2 }, { pos: { x: 82, y: 2.8, z: -76.8 }, color: 0xffd9a0, size: 0.12, pool: 2.4, groundY: 0.4 },
  { pos: { x: RADAR.x, y: RADAR.deck + RADAR.dome * 2 + 0.6, z: RADAR.z }, color: 0xff2010, size: 0.28, pool: 0, blink: 1.5 },
  { pos: { x: MASTS[0].x, y: MASTS[0].h + 0.4, z: MASTS[0].z }, color: 0xff2010, size: 0.3, pool: 0, blink: 1.5 },
  { pos: { x: MASTS[1].x, y: MASTS[1].h + 0.4, z: MASTS[1].z }, color: 0xff2010, size: 0.3, pool: 0, blink: 1.5 },
  { pos: { x: MASTS[2].x, y: MASTS[2].h + 0.4, z: MASTS[2].z }, color: 0xff2010, size: 0.25, pool: 0, blink: 1.5 },
];
const FLOODS = [[-40, 4, -48, 16], [30, -40, 30, -56], [62, 10, 62, 0], [88, -74, 90, -88], [-62, 56, -68, 66]];
for (const [x, z, tx, tz] of FLOODS) glows.push({ pos: { x, y: 8.6, z }, color: 0xf2f6ff, size: 0.3, pool: 0 }, { pos: { x: tx, y: 0.3, z: tz }, color: 0xdfe8ff, size: 0.01, pool: 9 });
// storm lanterns on stakes beside the trail: cheap glows, so the night route reads at any quality setting
const LANTERNS = [];
{
  let side = 1;
  const blocked = (x, z) => colliders.some((c) => x > c.min.x - 0.7 && x < c.max.x + 0.7 && z > c.min.z - 0.7 && z < c.max.z + 0.7) || blocks.some((b) => x > b.min[0] - 0.7 && x < b.max[0] + 0.7 && z > b.min[2] - 0.7 && z < b.max[2] + 0.7);
  for (let i = 0; i + 1 < TRAIL.length; i++) {
    const [ax, az] = TRAIL[i], [bx, bz] = TRAIL[i + 1], L = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.round(L / 13));
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n, x = ax + (bx - ax) * t - ((bz - az) / L) * 2.7 * side, z = az + (bz - az) * t + ((bx - ax) / L) * 2.7 * side; side = -side;
      if (!blocked(x, z)) LANTERNS.push([Math.round(x * 10) / 10, Math.round(z * 10) / 10]);
    }
  }
}
for (const [x, z] of LANTERNS) glows.push({ pos: { x, y: 2.05, z }, color: 0xffc070, size: 0.11, pool: 3.2 });
const TRAILHEAD = { x: -76.5, z: 90 };
glows.push({ pos: { x: TRAILHEAD.x, y: 4.2, z: TRAILHEAD.z }, color: 0xffd9a0, size: 0.2, pool: 6 });

const lights = [
  ...FLOODS.map(([x, z, tx, tz], i) => ({ type: 'spot', pos: { x, y: 8.6, z }, target: { x: tx, y: 0, z: tz }, color: 0xe8f0ff, intensity: 260, distance: 46, angle: 0.8, penumbra: 0.6, castShadow: i < 2, priority: [6, 5, 4, 3.8, 3.5][i] })),
  { pos: { x: TRAILHEAD.x, y: 4.0, z: TRAILHEAD.z }, color: 0xffc98a, intensity: 55, distance: 24, priority: 5.5 },
  { pos: { x: -7, y: 4.4, z: -30.5 }, color: 0xffa040, intensity: 40, distance: 16, priority: 4.5 },
  { pos: { x: 41, y: 2.6, z: -63 }, color: 0xffb870, intensity: 20, distance: 10, priority: 3 },
  { pos: { x: 30, y: 2.2, z: -49 }, color: 0xffb870, intensity: 18, distance: 9, priority: 2.5 },
  { pos: { x: 83, y: 3.2, z: -82 }, color: 0xffd9a0, intensity: 22, distance: 12, priority: 2 },
  { pos: { x: -36, y: 2.9, z: 21.2 }, color: 0xffd9a0, intensity: 16, distance: 10, priority: 1 },
];

// ------------------------------------------------------------------------------------
function decorate(ctx, group, kit) {
  const d = createDecor(ctx, { kit });
  const R = rng(4242);
  const snow = d.m('snow'), snowShade = d.m('snow', 0xdfe6ee), rock = d.m('rock', 0x6d7176), rockDark = d.m('rock', 0x4e5257);
  const bark = d.m('wood', 0x4a3a2c), needleMats = [d.m('grass', 0x2b3d2e, { double: true }), d.m('grass', 0x22322a, { double: true })];
  const steel = d.m('metal_painted', 0x8c9196), steelDark = d.m('metal', 0x4c5055), white = d.m('metal_painted', 0xe8ebee), red = d.m('metal_painted', 0xa63a2a);
  const orange = d.m('metal_painted', 0xc8612a), olive = d.m('metal_painted', 0x5d6449), conc = d.m('concrete'), concD = d.m('concrete_dark');
  const wood = d.m('wood', 0x6a5440), corr = d.m('corrugated', 0x7d8186), glass = d.m('glass', 0x3c4a54), wire = d.m('metal', 0x2e3134);
  const win = kit?.mat ? d.m('_glow_window') : d.m('emissive_light', 0xffb060, { emissive: 1.2 }), lamp = kit?.mat ? d.m('_glow_sodium') : d.m('emissive_light', 0xfff0d0, { emissive: 3 });
  const dome = d.m('plaster', 0xeef0ee), paint = kit?.mat ? d.m('_paint_yellow') : d.m('metal_painted', 0xc89a2a);
  const peak = d.m('rock', 0x5b6068, { noShadow: true }), peakSnow = d.m('snow', 0xf1f4f7, { noShadow: true }), mist = d.m('snow', 0xdfe5ea, { opacity: 0.35, noShadow: true });

  // --- rocks: smooth boulders with snow lying on the upward faces and a drift round the foot ---
  for (const r of ROCKS) {
    const big = r.sy > 14;
    d.rock(big ? rockDark : rock, r.x, r.y + r.sy * 0.35, r.z, r.sx * 0.65, r.sy * 0.6, r.sz * 0.65, r.ry, r.seed, big ? 6 : r.sx > 4 ? 5 : 4, { cap: snow });
    if (r.solid && r.y === 0) d.mound(snowShade, r.x, 0, r.z, r.sx * 0.95, Math.min(1.5, r.sy * 0.14), r.sz * 0.95, { seed: r.seed, lump: 0.4, seg: 18 });
  }
  // --- conifers: drooping skirts, snow on every tier ---
  PINES.forEach((p, i) => d.conifer(bark, needleMats, snow, p.x, p.z, p.h, p.r, i + 1, { lean: p.lean, tiers: p.out ? 4 : 6, seg: p.out ? 8 : 12 }));
  // --- snow: banks along walls, wind drifts, long swells off the paths, plough ridges beside the trail ---
  let bseed = 1; const bank = (x, z, sx, sy, sz, ry = 0) => d.mound(snowShade, x, 0, z, sx * 1.25, sy * 1.3, sz * 1.25, { ry, seed: bseed++, lump: 0.4, skew: 0.25, seg: 16, rings: 5 });
  for (const [x, z, sx, sz, ry] of [[-36, 13.4, 4, 0.8, 0], [-36, 21, 3.5, 0.6, 0], [23, -52.6, 5, 0.8, 0], [39, -52.6, 5, 0.8, 0], [23, -59.4, 5, 0.8, 0], [41, -68.6, 7, 0.9, 0], [62, 0.6, 4, 0.7, 0], [62, -6.6, 4, 0.7, 0], [-21, -30, 3, 2, 0.4], [7, -30, 3, 2, -0.4]]) bank(x, z, sx, 0.7 + R() * 0.4, sz, ry);
  for (let i = 0; i < 60; i++) { const x = -100 + R() * 200, z = -100 + R() * 206; if (Math.abs(x - 85) < 18 && z < -60) continue; bank(x, z, 2 + R() * 5, 0.35 + R() * 0.6, 1.2 + R() * 2.5, R() * 3); }
  for (let i = 0; i < 46; i++) {
    const x = -98 + R() * 194, z = -96 + R() * 198, sx = 7 + R() * 9, sz = 5 + R() * 7, m = Math.max(sx, sz);
    if (nearPath(x, z, m + 2.5) || KEEP.some(([kx, kz, r]) => Math.hypot(x - kx, z - kz) < r + m) || (x > 86 && z < -44)) continue;
    d.mound(snow, x, 0, z, sx, 0.35 + R() * 0.4, sz, { ry: R() * 3, seed: 400 + i, lump: 0.5, seg: 22, rings: 7 });
  }
  for (let i = 0; i + 1 < TRAIL.length; i++) {
    const [ax, az] = TRAIL[i], [bx, bz] = TRAIL[i + 1], L = Math.hypot(bx - ax, bz - az), ux = (bx - ax) / L, uz = (bz - az) / L, ry = Math.atan2(-uz, ux);
    for (let t = 2; t < L - 1; t += 5.5) for (const k of [-1, 1]) { const o = 2.8 + R() * 0.5; d.mound(snowShade, ax + ux * t - uz * o * k, 0, az + uz * t + ux * o * k, 3.6 + R(), 0.4 + R() * 0.3, 1.0 + R() * 0.3, { ry, seed: (600 + i * 40 + t) | 0, lump: 0.35, seg: 14, rings: 4 }); }
  }
  for (const b of blocks) if (b.mat === 'sandbag') { const cx = (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2, lx = (b.max[0] - b.min[0]) / 2, lz = (b.max[2] - b.min[2]) / 2; d.mound(snow, cx, b.max[1] - 0.04, cz, lx + 0.25, 0.28, lz + 0.25, { seed: 7, lump: 0.3, seg: 14, rings: 4 }); bank(cx + (lz > lx ? 0.9 : 0), cz + (lz > lx ? 0 : 0.9), lx > lz ? lx : 1, 0.45, lz > lx ? lz : 1); }
  // storm lanterns on stakes, trailhead lamp and sign
  for (const [x, z] of LANTERNS) { d.cyl(bark, x, 0, z, 0.05, 2.2, { rt: 0.04, seg: 6 }); d.box(steelDark, x, 2.2, z, 0.2, 0.05, 0.2); d.box(lamp, x, 2.05, z, 0.13, 0.22, 0.13); d.box(orange, x, 1.45, z, 0.07, 0.3, 0.07); d.mound(snow, x, 0, z, 0.8, 0.3, 0.8, { seed: 9, seg: 10, rings: 3 }); }
  d.cyl(steel, TRAILHEAD.x, 0, TRAILHEAD.z, 0.08, 4.3, { rt: 0.06, seg: 8 }); d.box(steelDark, TRAILHEAD.x, 4.3, TRAILHEAD.z, 0.5, 0.12, 0.3); d.box(lamp, TRAILHEAD.x, 4.22, TRAILHEAD.z, 0.36, 0.05, 0.2);
  d.cyl(bark, -73.4, 0, 87.6, 0.07, 2.3, { seg: 6 }); d.box(wood, -73.4, 1.9, 87.6, 1.5, 0.5, 0.06, { ry: 0.5 }); d.box(d.m('metal_painted', 0xc8b04a), -73.4, 1.98, 87.6, 1.3, 0.12, 0.08, { ry: 0.5 }); d.mound(snow, -73.4, 2.13, 87.6, 0.8, 0.14, 0.12, { ry: 0.5, seg: 10, rings: 3 });
  // trodden path (darker, compacted snow) along the route
  const trail = TRAIL;
  const trailMat = kit?.mat ? d.m('_road') : d.m('snow', 0xc4ccd4);
  for (let i = 0; i + 1 < trail.length; i++) { const [ax, az] = trail[i], [bx, bz] = trail[i + 1]; const L = Math.hypot(bx - ax, bz - az); d.plate(d.m('snow', 0xc9d1d9), (ax + bx) / 2, 0.015, (az + bz) / 2, 3.2, L + 3, Math.atan2(bx - ax, bz - az)); }
  void trailMat;

  // --- radar station: steel platform, radome, stair, ops hut ---
  const { x: rx, z: rz, deck, half } = RADAR;
  for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { d.boxOn(steel, rx + dx * half, 0, rz + dz * half, 0.5, deck, 0.5); d.boxOn(conc, rx + dx * half, 0, rz + dz * half, 1.0, 0.4, 1.0); }
  for (const y of [3, 6]) for (const [ax, az, bx, bz] of [[-1, -1, 1, -1], [1, -1, 1, 1], [1, 1, -1, 1], [-1, 1, -1, -1]]) {
    d.beam(steelDark, rx + ax * half, y - 3, rz + az * half, rx + bx * half, y, rz + bz * half, 0.14); d.beam(steelDark, rx + bx * half, y - 3, rz + bz * half, rx + ax * half, y, rz + az * half, 0.14);
    d.beam(steel, rx + ax * half, y, rz + az * half, rx + bx * half, y, rz + bz * half, 0.2);
  }
  d.boxOn(steelDark, rx, deck - 0.3, rz, half * 2 + 1.2, 0.3, half * 2 + 1.2);
  for (const [ax, az, bx, bz] of [[-1, -1, 1, -1], [1, -1, 1, 1], [1, 1, -1, 1], [-1, 1, -1, -1]]) { const o = half + 0.55; d.pipe(paint, rx + ax * o, deck + 1.05, rz + az * o, rx + bx * o, deck + 1.05, rz + bz * o, 0.035, 5); for (let t = 0; t <= 1; t += 0.25) d.pipe(paint, rx + (ax + (bx - ax) * t) * o, deck, rz + (az + (bz - az) * t) * o, rx + (ax + (bx - ax) * t) * o, deck + 1.05, rz + (az + (bz - az) * t) * o, 0.03, 4); }
  d.cyl(concD, rx, deck, rz, 3.2, 1.6, { seg: 24 });
  d.sphere(dome, rx, deck + 1.6 + RADAR.dome * 0.55, rz, RADAR.dome, { seg: 32, rings: 18, thetaLength: Math.PI * 0.78 });
  for (let i = 0; i < 10; i++) { const a = (i / 10) * Math.PI * 2; d.pipe(d.m('plaster', 0xd4d8d6), rx + Math.cos(a) * 0.05, deck + 1.6 + RADAR.dome * 1.55, rz + Math.sin(a) * 0.05, rx + Math.cos(a) * RADAR.dome * 0.99, deck + 1.6 + RADAR.dome * 0.55, rz + Math.sin(a) * RADAR.dome * 0.99, 0.02, 3); }
  d.sphere(snow, rx, deck + 1.6 + RADAR.dome * 0.55 + 0.12, rz, RADAR.dome * 0.96, { seg: 24, rings: 6, thetaLength: Math.PI * 0.2 });
  // switchback stair up the south side (visual)
  for (let i = 0; i < 22; i++) { const t = i / 22, y = t * deck; const x = rx - half - 1.4 + (i < 11 ? t * 2 * (half * 2 + 2) : (1 - (t - 0.5) * 2) * (half * 2 + 2)); d.box(steelDark, x, y, rz + half + 1.4 + (i < 11 ? 0 : 1.1), 0.4, 0.06, 1.0); }
  d.beam(paint, rx - half - 1.4, 1, rz + half + 1.9, rx + half + 0.6, deck / 2 + 1, rz + half + 1.9, 0.06); d.beam(paint, rx + half + 0.6, deck / 2 + 1, rz + half + 3, rx - half - 1.4, deck + 1, rz + half + 3, 0.06);
  // ops hut dressing
  d.box(glass, -36, 1.8, 20.42, 2.4, 0.9, 0.04); d.box(steelDark, -38.5, 1.05, 20.43, 0.95, 2.1, 0.05); d.box(concD, -36, 3.08, 17.2, 8.4, 0.16, 6.8);
  d.boxOn(snow, -36, 3.16, 17.2, 8.2, 0.22, 6.6); d.boxOn(steelDark, -33.5, 3.2, 16, 1.4, 0.8, 1.0); d.cyl(steel, -39, 3.2, 15, 0.05, 4);
  d.box(d.m('emissive_screen', 0x6fd0c8, { emissive: 1.5 }), -34.4, 1.8, 20.43, 0.6, 0.4, 0.02);
  // cable trays from radar to hut
  d.beam(steelDark, rx + half, 2.6, rz + 2, -40, 2.6, 16, 0.3, 0.08);

  // --- bunker portal ---
  d.box(d.m('metal_painted', 0x5a5f52), -7, 1.9, -32.3, 3.9, 3.7, 0.3);
  for (let y = 0.4; y < 3.7; y += 0.6) d.box(steelDark, -7, y, -32.12, 3.8, 0.08, 0.06);
  d.box(paint, -9.15, 1.9, -31.98, 0.16, 3.8, 0.02); d.box(paint, -4.85, 1.9, -31.98, 0.16, 3.8, 0.02);
  d.cyl(steelDark, -5.8, 1.7, -32.1, 0.25, 0.14, { rx: Math.PI / 2, seg: 12 });
  d.box(concD, -7, 5.75, -32.6, 17, 0.3, 3); d.boxOn(snow, -7, 5.9, -32.8, 16.6, 0.35, 2.6);
  d.box(d.m('metal_painted', 0xc8b04a), -7, 4.6, -31.98, 2.6, 0.5, 0.03); d.box(steelDark, -7, 4.4, -31.6, 0.5, 0.14, 0.4);
  for (const x of [-16, 2]) d.boxOn(snow, x, 3.4, -30, 2.2, 0.3, 6.2);
  for (const [x, z] of [[-20, -44], [6, -42]]) { d.cyl(steel, x, 6, z, 0.3, 3, { seg: 10 }); d.cyl(steelDark, x, 9, z, 0.5, 0.4, { rt: 0.2, seg: 10 }); }

  // --- barracks dressing: pitched corrugated roofs with snow, windows, stovepipes ---
  const huts = [[18, -52, 28, -46, 2.98], [34, -52, 44, -46, 2.98], [18, -66, 28, -60, 2.98], [34, -68, 48, -58, 3.38]];
  for (const [x0, z0, x1, z1, y] of huts) {
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, w = x1 - x0, dpt = z1 - z0;
    for (const s of [-1, 1]) { d.box(corr, cx, y + 0.55, cz + s * dpt / 4, w + 0.6, 0.08, dpt / 2 + 0.5, { rx: s * 0.34 }); d.box(snow, cx, y + 0.7, cz + s * dpt / 4, w + 0.4, 0.22, dpt / 2 + 0.2, { rx: s * 0.34 }); }
    d.box(wood, cx, y + 0.5, z0 - 0.02, w, 1.0, 0.05); d.box(wood, cx, y + 0.5, z1 + 0.02, w, 1.0, 0.05);
    d.cyl(steelDark, x1 - 1.4, y, cz - 0.8, 0.12, 1.9, { seg: 8 }); d.cyl(steelDark, x1 - 1.4, y + 1.9, cz - 0.8, 0.2, 0.25, { seg: 8 });
    for (let x = x0 + 1.4; x < x1 - 1; x += 3.1) { d.box(win, x, 1.7, z0 - 0.03, 1.0, 0.7, 0.04); d.box(win, x + 0.6, 1.7, z1 + 0.03, 1.0, 0.7, 0.04); }
  }
  // bunks, tables and lockers inside (visual)
  for (const [x0, z0] of [[18, -52], [34, -52], [18, -66]]) {
    for (let i = 0; i < 3; i++) { const x = x0 + 1.2 + i * 2.3; d.boxOn(steelDark, x, 0, z0 + 1.2, 0.9, 0.06, 2.0); d.boxOn(olive, x, 0.45, z0 + 1.2, 0.88, 0.14, 1.9); d.boxOn(olive, x, 1.35, z0 + 1.2, 0.88, 0.14, 1.9); for (const [dx, dz] of [[-0.42, 0.2], [0.42, 0.2], [-0.42, 2.1], [0.42, 2.1]]) d.boxOn(steelDark, x + dx, 0, z0 + dz + 0.1, 0.05, 1.6, 0.05); }
    d.boxOn(wood, x0 + 7.8, 0.75, z0 + 4.2, 1.6, 0.06, 0.9); d.boxOn(olive, x0 + 9.4, 0, z0 + 1.4, 0.5, 1.9, 1.8);
  }
  // mess hall map table = the plans room
  d.boxOn(wood, 41, 0.8, -63, 2.4, 0.08, 1.4); d.box(d.m('plaster', 0xd9d0b4), 41, 0.86, -63, 1.9, 0.01, 1.1); d.boxOn(steelDark, 47.7, 1.0, -63, 0.06, 1.2, 2.4);
  d.box(win, 48.03, 1.7, -60, 0.04, 0.7, 1.2); d.box(win, 48.03, 1.7, -66, 0.04, 0.7, 1.2);
  // frozen truck + vehicle snow caps
  d.boxOn(olive, 8.5, 0.6, -53.5, 6, 1.0, 2.4); d.boxOn(olive, 10.4, 1.6, -53.5, 2.0, 1.4, 2.3); d.boxOn(glass, 11.42, 2.0, -53.5, 0.04, 0.7, 2.0);
  d.box(d.m('tarp', 0x5a5e48), 7.2, 2.4, -53.5, 3.8, 1.6, 2.5); d.boxOn(snow, 7.2, 3.2, -53.5, 3.7, 0.25, 2.4);
  for (const x of [6.4, 10.4]) for (const z of [-54.8, -52.2]) d.cyl(steelDark, x, 0.5, z, 0.5, 0.35, { rx: Math.PI / 2, seg: 12 });
  for (const p of props) if (p.kind === 'car_wreck' || p.kind === 'container') { const len = p.kind === 'car_wreck' ? 3.4 : 5.8, h = p.kind === 'car_wreck' ? 1.4 : 2.6; d.boxOn(snow, p.pos.x, p.pos.y + h, p.pos.z, len, 0.1, p.kind === 'car_wreck' ? 1.5 : 2.2, { ry: p.yaw }); d.mound(snow, p.pos.x, p.pos.y + h + 0.08, p.pos.z, len * 0.52, 0.3, p.kind === 'car_wreck' ? 0.8 : 1.15, { ry: p.yaw, seed: 3, lump: 0.3, seg: 14, rings: 4 }); }

  // --- comms array: lattice masts, guy wires, dishes, shelter ---
  for (const m of MASTS) {
    lattice(d, red, m.x, m.z, 0, m.h, m.w, m.w * 0.6, 3, 2.2, 0.06);
    for (let k = 0; k < 7; k++) if (k % 2) { const y0 = (k / 7) * m.h; d.cyl(white, m.x, y0, m.z, m.w * (1 - (k / 7) * 0.4) * 0.15, m.h / 7, { seg: 6 }); }
    d.boxOn(conc, m.x, 0, m.z, m.w * 2.6, 0.5, m.w * 2.6);
    for (let i = 0; i < 3; i++) { const a = (i / 3) * Math.PI * 2 + 0.5; for (const k of [0.5, 0.92]) d.pipe(wire, m.x, m.h * k, m.z, m.x + Math.cos(a) * m.h * 0.45, 0.4, m.z + Math.sin(a) * m.h * 0.45, 0.018, 3); d.boxOn(concD, m.x + Math.cos(a) * m.h * 0.45, 0, m.z + Math.sin(a) * m.h * 0.45, 1, 0.5, 1); }
    for (let i = 0; i < 3; i++) { const y = m.h * (0.6 + i * 0.12), a = i * 2.1; d.box(white, m.x + Math.cos(a) * 0.8, y, m.z + Math.sin(a) * 0.8, 0.5, 1.4, 0.18, { ry: -a }); }
  }
  for (const s of DISHES) {
    d.cyl(steel, s.x, 0, s.z, 0.5, 3.0, { seg: 12 }); d.boxOn(conc, s.x, 0, s.z, 2.6, 0.5, 2.6); d.boxOn(steelDark, s.x, 3.0, s.z, 1.2, 0.8, 1.2);
    const g = new d.THREE.SphereGeometry(s.r * 1.6, 28, 6, 0, Math.PI * 2, 0, 0.68); g.translate(0, -s.r * 1.6, 0); g.rotateX(Math.PI);
    d.geom(d.m('metal_painted', 0xe9ecec, { double: true }), g, s.x, 4.4 + s.r * 0.65, s.z, [-0.75, s.yaw, 0]);
    const fx = s.x + Math.sin(s.yaw) * -1.8, fz = s.z + Math.cos(s.yaw) * -1.8; d.sphere(steelDark, fx, 4.4 + s.r * 0.65 + 1.6, fz, 0.25, { seg: 8, rings: 6 });
    for (let i = 0; i < 4; i++) { const a = (i / 4) * Math.PI * 2; d.pipe(steelDark, s.x + Math.cos(a) * s.r * 0.6, 4.4 + s.r * 0.65 - 0.2, s.z + Math.sin(a) * s.r * 0.6, fx, 4.4 + s.r * 0.65 + 1.6, fz, 0.03, 4); }
    d.disc(snow, s.x, 4.4 + s.r * 0.35, s.z, s.r * 0.6, 16);
  }
  d.box(steelDark, 57.94, 1.05, -3, 0.05, 2.1, 0.95); d.boxOn(snow, 62, 3.0, -3, 7.8, 0.2, 5.8); d.boxOn(steelDark, 63, 3.2, -1.2, 1.6, 0.9, 1.2);
  d.box(d.m('metal_painted', 0xc8b04a), 57.95, 2.5, -1.4, 0.02, 0.4, 1.2);
  for (const m of MASTS) d.beam(steelDark, 66, 2.6, -3, m.x, 1.2, m.z, 0.06);

  // --- cable car station: frame, roof, bullwheel, cables, cabin over the gorge ---
  const { x0: sx0, x1: sx1, z0: sz0, z1: sz1, y: sy } = STATION;
  for (const [x, z] of [[sx0 + 0.5, sz0 + 0.5], [sx0 + 0.5, sz1 - 0.5], [sx1 - 0.5, sz0 + 0.5], [sx1 - 0.5, sz1 - 0.5], [(sx0 + sx1) / 2, sz0 + 0.5], [(sx0 + sx1) / 2, sz1 - 0.5]]) d.boxOn(orange, x, sy, z, 0.4, 6.6, 0.4);
  d.boxOn(corr, (sx0 + sx1) / 2, 7.0, (sz0 + sz1) / 2, sx1 - sx0 + 1.2, 0.15, sz1 - sz0 + 1.2); d.boxOn(snow, (sx0 + sx1) / 2, 7.15, (sz0 + sz1) / 2, sx1 - sx0 + 0.8, 0.35, sz1 - sz0 + 0.8);
  d.box(orange, (sx0 + sx1) / 2, 6.8, sz0 + 0.5, sx1 - sx0, 0.4, 0.3); d.box(orange, (sx0 + sx1) / 2, 6.8, sz1 - 0.5, sx1 - sx0, 0.4, 0.3);
  d.box(paint, (sx0 + sx1) / 2, sy + 0.005, sz1 - 0.5, sx1 - sx0, 0.01, 0.15);
  d.boxOn(steelDark, 97.2, 0, -87, 3.4, 5.5, 4.8); d.torus(steelDark, WHEEL.x, WHEEL.y, WHEEL.z, 2.4, 0.12, { rx: Math.PI / 2, rs: 28, ts: 6 });
  for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; d.pipe(steel, WHEEL.x, WHEEL.y, WHEEL.z, WHEEL.x + Math.cos(a) * 2.4, WHEEL.y, WHEEL.z + Math.sin(a) * 2.4, 0.04, 4); }
  // booth dressing + lever
  d.box(glass, 84.62, 1.9, -78.5, 0.04, 0.9, 1.8); d.box(steelDark, 82.3, 1.45, -76.98, 0.95, 2.1, 0.05); d.boxOn(snow, 82.3, 3.0, -78.5, 4.8, 0.2, 3.2);
  d.boxOn(steelDark, 84.9, sy, -78.5, 0.35, 1.0, 0.5); d.pipe(red, 84.9, sy + 1.0, -78.5, 85.2, sy + 1.6, -78.5, 0.03, 6); d.sphere(d.m('metal_painted', 0x1a1a1a), 85.2, sy + 1.62, -78.5, 0.06, { seg: 8, rings: 6 });
  // cables out over the gorge to a far pylon
  const far = { x: 420, y: 95, z: -190 };
  for (const dz of [-1.9, 1.9]) {
    const a = [WHEEL.x, WHEEL.y, WHEEL.z + dz]; let prev = a; const n = 24;
    for (let i = 1; i <= n; i++) { const t = i / n; const p = [a[0] + (far.x - a[0]) * t, a[1] + (far.y - a[1]) * t - 26 * 4 * t * (1 - t), a[2] + (far.z - a[2]) * t + dz]; d.pipe(wire, ...prev, ...p, 0.035, 4); prev = p; }
  }
  lattice(d, steelDark, far.x, far.z, 40, far.y - 40 + 2, 3, 1.4, 4, 6, 0.25);
  // the cabin, hanging past the cliff edge
  { const t = 0.06, cx = WHEEL.x + (far.x - WHEEL.x) * t, cy = WHEEL.y + (far.y - WHEEL.y) * t - 26 * 4 * t * (1 - t), cz = WHEEL.z + (far.z - WHEEL.z) * t + 1.9;
    d.pipe(steelDark, cx, cy, cz, cx, cy - 2.6, cz, 0.06, 6); d.box(steelDark, cx, cy + 0.1, cz, 1.2, 0.3, 0.4);
    d.boxOn(red, cx, cy - 5.2, cz, 2.6, 2.4, 2.0); d.box(glass, cx, cy - 3.8, cz + 1.01, 2.2, 0.9, 0.03); d.box(glass, cx, cy - 3.8, cz - 1.01, 2.2, 0.9, 0.03);
    d.box(glass, cx + 1.31, cy - 3.8, cz, 0.03, 0.9, 1.6); d.boxOn(snow, cx, cy - 2.8, cz, 2.5, 0.12, 1.9); d.box(white, cx, cy - 4.7, cz + 1.02, 2.6, 0.12, 0.02); }
  // edge railing + cliff faces dropping into the gorge
  for (let z = -98; z <= -60; z += 2) d.cyl(steelDark, 99, 0, z, 0.04, 1.1, { seg: 5 });
  d.pipe(paint, 99, 1.1, -98, 99, 1.1, -60, 0.035, 5); d.pipe(paint, 99, 0.6, -98, 99, 0.6, -60, 0.03, 5);
  for (const r of ROCKS) if (!r.solid) d.rock(rockDark, r.x + 2, -6, r.z, r.sx * 0.9, 14, r.sz * 0.9, r.ry, r.seed + 900, 5, { cap: snow });
  for (let z = -40; z > -190; z -= 12) d.rock(rockDark, 108 + R() * 6, -40, z, 8 + R() * 4, 38, 9, R() * 3, 2000 - z, 5, { cap: snow });
  for (let x = 104; x < 260; x += 14) d.rock(rockDark, x, -40, -60 + R() * 4, 9, 36, 7 + R() * 4, R() * 3, 3000 + x, 5, { cap: snow });
  d.plate(mist, 200, -22, -160, 360, 300);

  // --- floodlight poles ---
  for (const [x, z, tx, tz] of FLOODS) {
    d.cyl(steel, x, 0, z, 0.12, 8.6, { rt: 0.08, seg: 8 }); d.boxOn(concD, x, 0, z, 0.7, 0.4, 0.7);
    const a = Math.atan2(tx - x, tz - z); d.box(steelDark, x + Math.sin(a) * 0.2, 8.7, z + Math.cos(a) * 0.2, 0.6, 0.45, 0.35, { ry: a, rx: -0.6 });
    d.box(lamp, x + Math.sin(a) * 0.38, 8.6, z + Math.cos(a) * 0.38, 0.5, 0.35, 0.04, { ry: a, rx: -0.6 });
    d.boxOn(steelDark, x, 1.2, z + 0.15, 0.3, 0.4, 0.15);
  }
  // power lines between floodlights and huts (sagging)
  const posts = [[-40, 4], [-8, -14], [14, -36], [30, -40], [56, -24], [62, 10], [76, -60], [88, -74]];
  for (const [x, z] of posts.filter((_, i) => i % 2 === 1 || i === 2 || i === 6)) { d.cyl(bark, x + 1, 0, z + 1, 0.13, 8, { rt: 0.1, seg: 6 }); d.box(bark, x + 1, 7.6, z + 1, 1.6, 0.1, 0.1); }
  for (let i = 0; i + 1 < posts.length; i++) { const [ax, az] = posts[i], [bx, bz] = posts[i + 1]; const mx = (ax + bx) / 2, mz = (az + bz) / 2; d.pipe(wire, ax + 1, 7.7, az + 1, mx + 1, 6.6, mz + 1, 0.014, 3); d.pipe(wire, mx + 1, 6.6, mz + 1, bx + 1, 7.7, bz + 1, 0.014, 3); }

  // --- backdrop peaks ---
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * Math.PI * 2 + R() * 0.15; if (a > 5.2 && a < 6.0) continue; const rr = 260 + R() * 160; const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
    const h = 90 + R() * 120, w = 70 + R() * 60;
    d.rock(peak, x, h * 0.25, z, w, h, w * (0.7 + R() * 0.5), R() * 3, 100 + i, 5, { cap: peakSnow, capT: 3, capMin: 0.22 });
  }

  d.flush(group);
}

export default {
  id: 'mountain',
  name: 'Kharzan Pass',
  timeOfDay: 'day',
  bounds: { min: { x: -102, y: -10, z: -100 }, max: { x: 98.6, y: 80, z: 106 } },
  ground: { material: 'snow', outer: 'snow', hills: 48, pad: 20, cuts: [{ min: [101, -700], max: [900, -50], depth: 80 }] },
  markers,
  blocks,
  props,
  colliders,
  interactables: [
    { id: 'radar_override', marker: 'radar_override', kind: 'hack', duration: 4, prompt: 'Hold F to override the radar' },
    { id: 'comms_upload', marker: 'comms_upload', kind: 'hack', duration: 5, prompt: 'Hold F to upload the worm' },
    { id: 'cable_car_lever', marker: 'cable_car_lever', kind: 'use', duration: 2, prompt: 'Hold F to release the brake' },
    { id: 'bunker_charge', marker: 'bunker_charge', kind: 'plant', duration: 3, prompt: 'Hold F to plant the breaching charge' },
  ],
  pickups,
  glows,
  lights,
  decorate,
};
