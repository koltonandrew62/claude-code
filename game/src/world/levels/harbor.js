// Port Varna-Kel — night container port (G5a). Route: dock_gate -> container_yard ->
// warehouse -> control_room -> crane -> fuel_depot -> pier -> extract.
// x = east, z = south (yaw 0 faces -Z / north, toward the sea).
import { createLevelKit, clearAround, CONTAINER } from '../kit.js';

const k = createLevelKit(1207);
const r = k.rng;
const SODIUM = 0xff9440, HALIDE = 0xcfe0d8;
const markers = {};
const M = (name, x, z, yaw = 0, y = 0) => { markers[name] = { x, y, z, yaw }; };
const face = (x, z, tx, tz) => Math.atan2(-(tx - x), -(tz - z));
const QUAY = -58;

// ---------------------------------------------------------------- perimeter + gate
k.road({ axis: 'x', a0: -130, a1: 130, c: 79, w: 9, sidewalk: 0, curb: false });
k.fence({ axis: 'x', a0: -110, a1: 110, c: 70, h: 2.6, gaps: [{ at: -70, w: 9 }] });
k.fence({ axis: 'z', a0: -40, a1: 70, c: -109, h: 2.6 });
k.fence({ axis: 'z', a0: 32, a1: 70, c: 109, h: 2.6 });
// guard booth with windows all round
k.building({ x0: -79, z0: 61, x1: -75.4, z1: 65.4, floors: 1, storey: 2.8, mat: 'concrete', t: 0.22, parapet: 0.25, doors: [{ side: 'e', at: 63.9, w: 0.9 }], windows: { spacing: 1.6, w: 1.1, h: 1.0, sill: 1.0, lit: 1, litMat: '_glow_window' }, seed: 2 });
k.box(-79.3, 2.95, 60.6, -75.1, 3.1, 65.8, 'metal', { noCollide: true });
// boom barrier: pivot post + red/white arm (view) and jersey chicane
k.box(-74.9, 0, 66.6, -74.3, 1.1, 67.2, 'metal_painted');
for (let i = 0; i < 8; i++) k.deco({ shape: 'beam', a: [-74.6 + i * 0.95, 1.0, 66.9], b: [-74.6 + (i + 1) * 0.95, 1.0, 66.9], w: 0.12, mat: i % 2 ? '_crane_red' : '_hull_white' });
k.prop('barrier', -66.5, 60, 0.1); k.prop('barrier', -73, 55, -0.05); k.prop('barrier', -64.8, 50.5, 0.2);
k.prop('sandbags', -80.5, 58, 0); k.prop('sandbags', -81.6, 59.6, Math.PI / 2);
k.lampPost({ x: -77, z: 67.6, h: 7, yaw: Math.PI, color: SODIUM, pool: 10 });
k.lampPost({ x: -40, z: 75, h: 8, yaw: 0, color: SODIUM, pool: 10 });
k.lampPost({ x: -100, z: 75, h: 8, yaw: 0, color: SODIUM, pool: 10 });
k.prop('car_wreck', -95, 84, 0.08);
// gate signage panel on the fence
k.box(-66, 2.6, 69.9, -63, 4.2, 70.1, 'metal_painted', { noCollide: true });
M('player_start', -101, 82, face(-101, 82, -72, 68));
M('dock_gate', -70, 64, 0);
[[-76, 57, Math.PI], [-63, 60, Math.PI], [-70, 51, Math.PI], [-84, 54, 2.6]].forEach(([x, z, y], i) => M(`sp_gate_${i + 1}`, x, z, y));

// container-chassis truck on the apron (cover)
const truck = (x, z) => {
  k.box(x - 6.4, 0.55, z - 1.1, x + 5.6, 1.25, z + 1.1, 'metal'); // chassis
  k.box(x + 5.6, 0, z - 1.2, x + 8.1, 3.1, z + 1.2, '_hull_white'); // cab
  k.box(x + 7.9, 1.7, z - 1.05, x + 8.15, 2.8, z + 1.05, 'glass', { noCollide: true });
  k.box(x - 6.1, 1.25, z - CONTAINER.W / 2, x - 0.04, 1.25 + CONTAINER.H, z + CONTAINER.W / 2, 'container_blue');
  for (const wx of [-5.2, -3.8, 6.8]) for (const s of [-1, 1]) k.deco({ shape: 'beam', a: [x + wx, 0.5, z + s * 0.9], b: [x + wx, 0.5, z + s * 1.25], w: 1.0, d: 1.0, mat: '_dark' });
};
truck(-52, 60);

// ---------------------------------------------------------------- container yard
const rowZ = [46, 36, 26, 16, 6];
const colX = [-101, -94.4, -87.8, -78, -71.4, -64.8, -55, -48.4, -41.8];
let stackSeed = 10;
for (const zc of rowZ) for (const xc of colX) for (const dz of [-1.24, 1.24]) {
  stackSeed++;
  if (r() < 0.12) continue;
  if (xc === -64.8 && zc === 26) continue; // pocket for the yard marker sightline
  const high = r() < 0.25 ? 1 : r() < 0.6 ? 2 : 3;
  k.containerStack({ x: xc, z: zc + dz, axis: 'x', high, seed: stackSeed });
}
// reefer stacks + gantry clutter in lanes (cover every 6-10 m)
const laneZ = [41, 31, 21, 11];
for (const lz of laneZ) {
  for (let x = -104; x < -38; x += r.range(7, 11)) {
    const t = r();
    const z = lz + r.range(-1.4, 1.4);
    if (Math.abs(x - -83) < 2.5 || Math.abs(x - -60) < 2.5) continue;
    if (t < 0.3) k.prop('crate', x, z, r.range(-0.4, 0.4));
    else if (t < 0.5) { k.prop('pallet', x, z, r.range(0, 3)); k.prop('crate', x + 0.1, z, r.range(0, 1), 0.15); }
    else if (t < 0.65) k.prop('barrel', x, z, r() * 6);
    else if (t < 0.75) k.prop('barrel_explosive', x, z, r() * 6);
    else if (t < 0.88) k.prop('generator', x, z, Math.PI / 2 * r.int(0, 1));
    else k.prop('barrier', x, z, r.range(-0.2, 0.2));
  }
}
k.lampPost({ x: -83, z: 31, h: 18, kind: 'sodium_mast', color: SODIUM, pool: 14 });
k.lampPost({ x: -60, z: 1, h: 18, kind: 'sodium_mast', color: SODIUM, pool: 14 });
// lamp standards at the lane ends (clear of the lanes and the cross aisles) so every lane has a lit mouth
for (const z of [41, 21]) k.lampPost({ x: -106.6, z, h: 8, yaw: -Math.PI / 2, color: SODIUM, pool: 10 });
for (const z of [31, 11]) k.lampPost({ x: -36.6, z, h: 8, yaw: Math.PI / 2, color: SODIUM, pool: 10 });
// oil stains / puddles on the yard asphalt
for (let i = 0; i < 18; i++) { const x = r.range(-104, -38), z = r.range(0, 55), s = r.range(0.6, 2.2); k.deco({ shape: 'plane', min: [x - s, z - s * 0.6], max: [x + s, z + s * 0.6], y: 0.035, mat: '_oil' }); }
M('container_yard', -60, 31, Math.PI);
[[-95, 41, Math.PI], [-72, 31, Math.PI], [-60, 21, Math.PI], [-83, 16, Math.PI], [-50, 21, 2.5], [-66, 11, Math.PI]].forEach(([x, z, y], i) => M(`sp_yard_${i + 1}`, x, z, y));

// ---------------------------------------------------------------- warehouse (open interior + catwalk)
const W = { x0: -28, x1: 22, z0: -12, z1: 28 };
k.building({ ...W, floors: 1, storey: 11, mat: 'corrugated', roofMat: 'corrugated', t: 0.35, parapet: 0, grime: true,
  doors: [{ side: 'w', at: 8, w: 6, h: 5 }, { side: 'w', at: 22, w: 1.0 }, { side: 'e', at: 8, w: 6, h: 5 }, { side: 'n', at: 0, w: 6, h: 5 }, { side: 's', at: -16, w: 1.0 }],
  windows: { spacing: 6, w: 3.2, h: 1.4, sill: 8, sides: 'nsew', glass: true }, seed: 4 });
// concrete plinth band outside + roller-door frames
k.box(W.x0 - 0.05, 0, W.z0 - 0.05, W.x1 + 0.05, 1.2, W.z0 + 0.1, 'concrete', { noCollide: true });
k.box(W.x0 - 0.05, 0, W.z1 - 0.1, W.x1 + 0.05, 1.2, W.z1 + 0.05, 'concrete', { noCollide: true });
// wall packs over every door, downpipes and a painted bay number: the long sheet walls are not blank at night
const wallPack = (x, z, h = 5.6, pool = 8) => k.lampPost({ x, z, h, kind: 'wall', color: HALIDE, pool });
wallPack(W.x0 - 0.13, 8); wallPack(W.x0 - 0.13, 22, 2.9, 5); wallPack(W.x1 + 0.13, 8); wallPack(0, W.z0 - 0.13); wallPack(-16, W.z1 + 0.13, 2.9, 5); wallPack(6, W.z1 + 0.13);
for (let x = W.x0 + 6; x < W.x1; x += 12.5) for (const z of [W.z0 - 0.12, W.z1 + 0.12]) k.deco({ shape: 'cyl', pos: [x, 0, z], r: 0.08, h: 11, mat: 'metal_painted' });
for (let z = W.z0 + 4; z < W.z1; z += 16) for (const x of [W.x0 - 0.12, W.x1 + 0.12]) k.deco({ shape: 'cyl', pos: [x, 0, z], r: 0.08, h: 11, mat: 'metal_painted' });
for (const [x, z0, z1] of [[W.x0 - 0.03, 13.2, 16.2], [W.x1 + 0.03, 13.2, 16.2]]) k.deco({ shape: 'box', min: [x - 0.02, 6.2, z0], max: [x + 0.02, 8.4, z1], mat: '_hull_white' });
// roof trusses (view)
for (let x = W.x0 + 5; x < W.x1; x += 5) { k.deco({ shape: 'beam', a: [x, 10.6, W.z0], b: [x, 10.6, W.z1], w: 0.25, d: 0.5, mat: 'metal_painted' }); k.deco({ shape: 'beam', a: [x, 8.2, W.z0], b: [x, 10.4, (W.z0 + W.z1) / 2], w: 0.12, mat: 'metal_painted' }); k.deco({ shape: 'beam', a: [x, 8.2, W.z1], b: [x, 10.4, (W.z0 + W.z1) / 2], w: 0.12, mat: 'metal_painted' }); }
// interior columns (cover)
for (const x of [-15, 0, 12]) for (const z of [2, 16]) k.box(x - 0.3, 0, z - 0.3, x + 0.3, 11, z + 0.3, 'metal_painted');
// pallet racking (collides as one volume, shelves + goods view-only)
const rack = (x0, x1, z) => {
  k.collider(x0, 0, z - 0.6, x1, 4.6, z + 0.6, 'metal');
  for (let x = x0; x <= x1 + 0.01; x += 2.7) for (const s of [-1, 1]) k.deco({ shape: 'beam', a: [x, 0, z + s * 0.55], b: [x, 4.6, z + s * 0.55], w: 0.09, mat: '_crane' });
  for (const y of [0.15, 1.6, 3.1, 4.5]) k.deco({ shape: 'box', min: [x0, y, z - 0.6], max: [x1, y + 0.08, z + 0.6], mat: '_crane_red' });
  for (const y of [0.23, 1.68, 3.18]) for (let x = x0 + 0.2; x < x1 - 1; x += r.range(1.3, 1.9)) { if (r() < 0.2) continue; const h = r.range(0.6, 1.3); k.deco({ shape: 'box', min: [x, y, z - 0.5], max: [x + r.range(0.9, 1.25), y + h, z + 0.5], mat: r.pick(['plywood', 'tarp', 'wood', 'plywood']) }); }
};
rack(-25, -12, 24); rack(-9, 4, 24); rack(7, 19, 24);
rack(-25, -16, -5); rack(-4, 8, -5);
// catwalk along the north wall + stair up from the west
k.catwalk({ axis: 'x', a0: -18.6, a1: 21.6, c: -10.9, y: 5.2, w: 1.4, rails: 'pos' });
k.stairs({ x: -26.4, z: -8.4, dir: 'e', h: 5.2, w: 1.2, mat: 'metal' });
k.box(-22.6, 5.08, -11.6, -18.6, 5.2, -7.8, 'metal');
// floor clutter: crates, pallets, forklift, a parked container, drums
k.containerStack({ x: 8, z: 4, axis: 'x', high: 1, seed: 77, colors: ['container_green'] });
k.box(-6.6, 0, 9.6, -4.4, 1.3, 11.2, 'metal_painted'); k.box(-6.6, 1.3, 9.6, -5.4, 2.3, 11.2, '_dark', { noCollide: true });
k.deco({ shape: 'beam', a: [-4.3, 0, 9.8], b: [-4.3, 3.2, 9.8], w: 0.12, mat: 'metal' }); k.deco({ shape: 'beam', a: [-4.3, 0, 11], b: [-4.3, 3.2, 11], w: 0.12, mat: 'metal' });
[[-20, 10, 0.2], [-18.6, 11.1, 0.5], [-19.4, 10.4, 0, 1.2], [14, 13, 0.1], [15.2, 13.4, 0.7], [-1, 1, 0.3], [3, 14, 1.1], [-12, 18, 0.2]].forEach(([x, z, yaw, y]) => k.prop('crate', x, z, yaw, y || 0));
[[-22, 3], [-21.2, 3.6], [17.5, -8], [18.2, -7.3], [-3, 17]].forEach(([x, z], i) => k.prop(i % 3 === 2 ? 'barrel_explosive' : 'barrel', x, z, i));
[[-15, 9], [10, 18], [-8, -2]].forEach(([x, z]) => k.prop('pallet', x, z, r.range(0, 1)));
k.prop('generator', 19, 18, Math.PI / 2);
// pendant lights (fixtures; two are real lights below)
for (const x of [-18, -10, -2, 6, 14]) for (const z of [2, 14]) { k.deco({ shape: 'beam', a: [x, 10.6, z], b: [x, 9.3, z], w: 0.03, mat: 'metal' }); k.deco({ shape: 'cyl', pos: [x, 9.0, z], r: 0.45, rTop: 0.12, h: 0.35, mat: 'metal_painted', seg: 10 }); k.glow(x, 8.98, z, HALIDE, 0.3, x === -10 || x === 6 ? 0 : 6); }
M('warehouse', -2, 8, -Math.PI / 2);
[[-12, 0, -Math.PI / 2], [6, -2, Math.PI / 2], [14, 20, Math.PI / 2], [-4, 20, Math.PI / 2], [5, -10.9, Math.PI, 5.2], [18, 6, Math.PI / 2]].forEach(([x, z, y, h], i) => M(`sp_warehouse_${i + 1}`, x, z, y, h || 0));

// ---------------------------------------------------------------- control room
const C = { x0: 34, x1: 50, z0: 13, z1: 28 };
k.building({ ...C, floors: 2, mat: 'concrete', roofMat: 'concrete_dark', parapet: 0.8, trim: 'metal_painted',
  doors: [{ side: 'w', at: 20, w: 1.0 }, { side: 'n', at: 46, w: 1.0 }, { side: 's', at: 38, w: 1.8, h: 2.4 }],
  windows: { spacing: 2.4, w: 1.6, h: 1.2, sill: 1.0, lit: 0.45, litMat: '_glow_window_cool' }, seed: 9 });
// interior: console desks with screens, a partition, lockers
k.box(41, 0, 16.4, 48.6, 0.8, 17.4, 'metal_painted');
k.box(41.2, 0.8, 16.5, 48.4, 1.45, 16.62, '_glow_screen', { noCollide: true });
k.box(37, 0, 23.5, 43, 0.75, 24.4, 'wood');
k.box(44.5, 0, 19.5, 44.7, 2.6, 27.7, 'plywood');
k.box(48.5, 0, 22, 49.6, 2.0, 27, 'metal_painted');
k.box(44.6, 0.8, 17.1, 45.2, 0.82, 17.5, '_dark', { noCollide: true }); // the laptop
k.box(44.6, 0.82, 17.45, 45.2, 1.15, 17.5, '_glow_screen', { noCollide: true });
// exterior: AC units, antenna mast, external stair to roof (enemies can be up there)
k.box(50, 2.2, 17, 51, 3.0, 19.2, 'metal');
k.deco({ shape: 'cyl', pos: [36, 7.2, 15], r: 0.05, h: 6, mat: 'metal', seg: 6 });
k.lampPost({ x: 34, z: 20, h: 3.1, kind: 'wall', color: SODIUM, pool: 6 });
k.lampPost({ x: 38, z: 28.2, h: 3.1, kind: 'wall', color: SODIUM, pool: 6 }); k.lampPost({ x: 46, z: 12.8, h: 2.9, kind: 'wall', color: SODIUM, pool: 5 });
// roof plant: condenser units and a vent stack break up the flat roof line
k.deco({ shape: 'box', min: [36, 6.65, 15], max: [38.4, 7.7, 16.8], mat: 'metal' }); k.deco({ shape: 'box', min: [39.2, 6.65, 15], max: [41.6, 7.7, 16.8], mat: 'metal' });
k.deco({ shape: 'cyl', pos: [46.5, 6.65, 24], r: 0.35, h: 1.6, mat: 'metal_painted' }); k.deco({ shape: 'cyl', pos: [46.5, 8.25, 24], r: 0.5, rTop: 0.5, h: 0.12, mat: 'metal' });
k.prop('sandbags', 30.5, 19.5, Math.PI / 2); k.prop('sandbags', 31.5, 26, 0.2);
k.prop('crate', 28, 12, 0.2); k.prop('barrel', 52.5, 11, 0); k.prop('barrel_explosive', 53.2, 11.6, 0);
M('control_room', 40, 20.5, -Math.PI / 2);
M('intel_laptop', 45, 18.6, 0);
[[47, 25, Math.PI / 2], [37, 33, 0.3], [55, 20, Math.PI / 2], [40, 9, 0]].forEach(([x, z, y], i) => M(`sp_control_${i + 1}`, x, z, y));

// ---------------------------------------------------------------- maintenance sheds between warehouse and depot
k.building({ x0: 28, z0: -22, x1: 48, z1: -8, floors: 1, storey: 6, mat: 'corrugated', roofMat: 'corrugated', parapet: 0, doors: [{ side: 'w', at: -15, w: 4, h: 4 }, { side: 'e', at: -15, w: 1 }], windows: { spacing: 4, w: 2, h: 0.9, sill: 4.2, sides: 'ns' }, seed: 12 });
k.containerStack({ x: 38, z: -28, axis: 'x', high: 2, seed: 41 });
k.containerStack({ x: 31, z: -2, axis: 'x', high: 1, seed: 42 });
k.prop('generator', 25, -18, 0); k.prop('pallet', 25.5, -14, 0.4); k.prop('crate', 26, -10, 0.3);
k.lampPost({ x: 27.8, z: -15, h: 4.8, kind: 'wall', color: SODIUM, pool: 8 }); k.lampPost({ x: 48.2, z: -15, h: 2.9, kind: 'wall', color: SODIUM, pool: 6 }); k.lampPost({ x: 38, z: -7.8, h: 4.8, kind: 'wall', color: SODIUM, pool: 8 });

// ---------------------------------------------------------------- quay, cranes
k.deco({ shape: 'plane', min: [-110, QUAY], max: [110, -30], y: 0.025, mat: 'concrete' });
k.box(-112, -2.2, QUAY - 0.6, 58, 0.18, QUAY, 'concrete', { noCollide: true });
k.box(72, -2.2, QUAY - 0.6, 112, 0.18, QUAY, 'concrete', { noCollide: true });
k.deco({ shape: 'plane', min: [-110, QUAY + 0.05], max: [58, QUAY + 0.35], y: 0.04, mat: '_paint_yellow' });
k.deco({ shape: 'plane', min: [72, QUAY + 0.05], max: [110, QUAY + 0.35], y: 0.04, mat: '_paint_yellow' });
k.collider(-112, 0, QUAY - 0.6, 58, 1.7, QUAY + 0.25);
k.collider(72, 0, QUAY - 0.6, 112, 1.7, QUAY + 0.25);
for (let x = -104; x < 108; x += 14) if (Math.abs(x - 65) > 9) { k.deco({ shape: 'cyl', pos: [x, 0, QUAY + 0.6], r: 0.3, rTop: 0.36, h: 0.65, mat: 'metal_painted', seg: 10 }); k.collider(x - 0.35, 0, QUAY + 0.25, x + 0.35, 0.7, QUAY + 0.95, 'metal'); }
// quay lighting between the cranes, tyre fenders on the quay face, mooring lines up to the ship
for (const x of [-96, -74, -30, 34.5]) k.lampPost({ x, z: -31.2, h: 8, yaw: 0, color: SODIUM, pool: 10 });
for (let x = -100; x < 56; x += 7) k.deco({ shape: 'cyl', pos: [x, -1.5, QUAY - 0.85], r: 0.42, h: 1.5, mat: '_dark' });
for (const x of [-90, -62, -34, -6, 22]) for (const dx of [-5, 4]) k.deco({ shape: 'beam', a: [x, 0.55, QUAY + 0.6], b: [x + dx, 8.7, -62], w: 0.06, mat: '_dark' });
// crane rails
for (const z of [-54, -38]) k.deco({ shape: 'box', min: [-110, 0, z - 0.12], max: [110, 0.09, z + 0.12], mat: 'metal' });
const crane = (cx, mat) => {
  const legs = [[cx - 8, -54], [cx + 8, -54], [cx - 8, -38], [cx + 8, -38]];
  for (const [x, z] of legs) {
    k.box(x - 0.8, 1.6, z - 0.8, x + 0.8, 30, z + 0.8, mat);
    k.box(x - 2.2, 0, z - 0.7, x + 2.2, 1.6, z + 0.7, 'metal_painted'); // bogie
    for (const wx of [-1.5, -0.5, 0.5, 1.5]) k.deco({ shape: 'beam', a: [x + wx, 0.42, z - 0.75], b: [x + wx, 0.42, z + 0.75], w: 0.8, d: 0.8, mat: '_dark' });
  }
  // portal beams + bracing
  for (const z of [-54, -38]) { k.box(cx - 8.8, 26, z - 0.9, cx + 8.8, 30, z + 0.9, mat, { noCollide: true }); k.deco({ shape: 'beam', a: [cx - 8, 2, z], b: [cx + 8, 26, z], w: 0.4, mat }); }
  for (const x of [cx - 8, cx + 8]) { k.box(x - 0.9, 12, -54, x + 0.9, 13.5, -38, mat, { noCollide: true }); k.deco({ shape: 'beam', a: [x, 13.5, -54], b: [x, 26, -38], w: 0.35, mat }); k.deco({ shape: 'beam', a: [x, 13.5, -38], b: [x, 26, -54], w: 0.35, mat }); }
  // boom girders from backreach to far over the water
  for (const s of [-4, 4]) k.box(cx + s - 0.8, 38, -120, cx + s + 0.8, 40.4, -22, mat, { noCollide: true });
  for (let z = -118; z < -24; z += 6) k.deco({ shape: 'beam', a: [cx - 4, 39, z], b: [cx + 4, 39, z + 6], w: 0.25, mat });
  // A-frame + forestays
  for (const s of [-1, 1]) { k.deco({ shape: 'beam', a: [cx + s * 8, 30, -54], b: [cx + s * 4, 56, -46], w: 1.0, mat }); k.deco({ shape: 'beam', a: [cx + s * 8, 30, -38], b: [cx + s * 4, 56, -46], w: 1.0, mat }); }
  k.box(cx - 4.5, 55, -47, cx + 4.5, 57, -45, mat, { noCollide: true });
  for (const s of [-4, 4]) for (const zt of [-118, -96, -76]) k.deco({ shape: 'beam', a: [cx + s, 56, -46], b: [cx + s, 40.4, zt], w: 0.12, mat: 'metal' });
  for (const s of [-4, 4]) k.deco({ shape: 'beam', a: [cx + s, 56, -46], b: [cx + s, 40.4, -24], w: 0.12, mat: 'metal' });
  // machinery house + operator cab + trolley with spreader hanging over the ship
  k.box(cx - 6, 40.4, -36, cx + 6, 45.5, -24, 'metal_painted', { noCollide: true });
  k.box(cx - 2, 33.5, -66, cx + 2, 37.8, -62, mat, { noCollide: true });
  k.box(cx - 1.9, 34.2, -66.05, cx + 1.9, 37.2, -65.9, '_glow_window', { noCollide: true });
  k.box(cx - 3, 36.6, -68, cx + 3, 38, -64, 'metal', { noCollide: true });
  for (const s of [-1.2, 1.2]) k.deco({ shape: 'beam', a: [cx + s, 36.6, -66.5], b: [cx + s, 21, -66.5], w: 0.05, mat: 'metal' });
  k.box(cx - 3.2, 20, -67.8, cx + 3.2, 21, -65.2, '_crane', { noCollide: true });
  k.glow(cx, 57.6, -46, 0xff2a1a, 0.5).blink = 1.4;
  k.glow(cx + 4, 41, -120, 0xff2a1a, 0.4).blink = 1.4;
  for (const z of [-60, -30]) k.glow(cx, 25.6, z + (z < -40 ? 5 : -5), SODIUM, 0.4, 13);
  // ladders up the legs (view)
  k.ladder({ x: cx + 8, z: -37.15, y0: 1.6, y1: 26, axis: 'x' });
};
crane(-50, '_crane');
crane(10, '_crane');
M('crane', 18, -34.8, 0);
M('crane_charge', 17.4, -36.9, 0);
[[2, -46, Math.PI], [10, -30, Math.PI], [26, -44, Math.PI / 2], [6, -52, Math.PI], [24, -28, 2.6]].forEach(([x, z, y], i) => M(`sp_crane_${i + 1}`, x, z, y));
// quay clutter: waiting container stacks, lashing cages, hatch covers
k.containerStack({ x: -20, z: -45, axis: 'x', high: 2, seed: 61 }); k.containerStack({ x: -20, z: -47.5, axis: 'x', high: 1, seed: 62 });
k.containerStack({ x: 38, z: -48, axis: 'x', high: 1, seed: 63 }); k.containerStack({ x: -80, z: -46, axis: 'x', high: 3, seed: 64 }); k.containerStack({ x: -86.2, z: -46, axis: 'x', high: 2, seed: 65 });
k.box(-34, 0, -50, -28, 0.9, -44, 'metal_painted'); // hatch cover
k.box(44, 0, -40, 50, 0.9, -35, 'metal_painted');
[[-6, -40, 0.2], [-4.6, -40.3, 0.6], [28, -36, 0], [-36, -36, 0.4], [-62, -40, 0.2]].forEach(([x, z, y]) => k.prop('crate', x, z, y));
[[0, -32], [30, -52], [-40, -52], [-70, -36]].forEach(([x, z], i) => k.prop(i % 2 ? 'barrier' : 'sandbags', x, z, r.range(-0.3, 0.3)));
k.prop('barrel_explosive', 4, -29, 0); k.prop('barrel', 4.7, -29.4, 0); k.prop('pallet', 31, -31, 0.2);

// ---------------------------------------------------------------- container ship alongside (skyline + crane purpose)
k.box(-96, -3, -88, 26, 9, -62, '_hull_navy', { noCollide: true });
k.box(-96.2, -3, -88.2, 26.2, 0.2, -61.8, '_hull_red', { noCollide: true });
k.box(-106, -3, -83, -96, 9, -67, '_hull_navy', { noCollide: true });
k.box(-112, -1, -79, -106, 9.5, -71, '_hull_navy', { noCollide: true });
k.box(8, 9, -86, 24, 27, -64, '_hull_white', { noCollide: true });
for (let y = 11; y < 26; y += 2.8) k.box(7.95, y, -84, 8.0, y + 1.0, -66, r() < 0.6 ? '_glow_window' : '_dark', { noCollide: true });
k.box(14, 27, -80, 20, 33, -74, '_hull_red', { noCollide: true });
let shipSeed = 300;
for (let x = -90; x < 4; x += 6.6) for (let z = -85; z < -64; z += 2.5) { if (r() < 0.15) continue; k.containerStack({ x, z: z + 1.2, axis: 'x', high: r.int(1, 4), seed: shipSeed++ }); }
// shift ship stacks up onto the deck (the stacks above were generated at y=0)
for (const b of k.acc.blocks) if (b.min[2] < -63 && b.min[2] > -88 && b.min[0] > -94 && b.max[0] < 8 && b.min[1] >= 0 && b.mat.startsWith('container')) { b.min[1] += 9; b.max[1] += 9; b.noCollide = true; }
for (const d of k.acc.decor) if (d.shape === 'box' && d.min[2] < -63 && d.min[2] > -88 && d.min[0] > -94 && d.max[0] < 8 && d.min[1] >= 0 && d.max[1] < 12) { d.min[1] += 9; d.max[1] += 9; d.bevel = false; } // far scenery: plain corner posts keep the triangle count down
// ship dressing: rounded bow, rub rail and deck rail, lit accommodation windows facing the quay, bridge
// wings, funnel band, mast, a lifeboat and a gangway so the hull is not one blank slab over the quay
for (const b of k.acc.blocks) if (b.mat === '_hull_navy' && b.max[0] <= -96) { b.bevel = b.max[0] < -100 ? 2.2 : 1.6; b.flush = 'X'; }
k.box(-96.1, 5.7, -61.92, 26.1, 5.95, -61.8, '_hull_white', { noCollide: true, noShadow: true });
for (const y of [9.55, 10.05]) k.deco({ shape: 'beam', a: [-96, y, -62.05], b: [8, y, -62.05], w: 0.05, mat: '_hull_white' });
for (let x = -96; x <= 8; x += 4) k.deco({ shape: 'beam', a: [x, 9, -62.05], b: [x, 10.05, -62.05], w: 0.05, mat: '_hull_white' });
for (let j = 0; j < 5; j++) for (let i = 0; i < 8; i++) k.box(9.6 + i * 1.6, 11.2 + j * 2.9, -64, 10.7 + i * 1.6, 12.2 + j * 2.9, -63.95, (i * 7 + j * 3) % 5 < 2 ? '_glow_window' : '_dark', { noCollide: true, noShadow: true });
k.box(7.4, 24.3, -88.6, 24.6, 24.7, -61.4, '_hull_white', { noCollide: true });
k.box(13.8, 31.6, -80.2, 20.2, 33.3, -73.8, '_dark', { noCollide: true });
k.deco({ shape: 'cyl', pos: [11, 27, -70], r: 0.16, h: 9, mat: '_hull_white' }); k.deco({ shape: 'beam', a: [9.4, 34.5, -70], b: [12.6, 34.5, -70], w: 0.14, d: 0.3, mat: '_hull_white' });
k.box(19.6, 12.6, -63.6, 23.8, 14.2, -62.2, '_crane_red', { noCollide: true, bevel: 0.6 });
for (const x of [20.2, 23.2]) k.deco({ shape: 'beam', a: [x, 14.2, -62.9], b: [x, 15.4, -64.1], w: 0.08, mat: '_hull_white' });
k.deco({ shape: 'beam', a: [-44, 0.3, -58.9], b: [-30, 9.1, -61.3], w: 1.0, d: 0.1, mat: 'metal' });
for (const o of [-0.5, 0.5]) k.deco({ shape: 'beam', a: [-44, 1.3, -58.9 + o], b: [-30, 10.1, -61.3 + o], w: 0.05, mat: '_hull_white' });
k.glow(-37, 6.4, -60.6, 0xfff2d8, 0.16); k.glow(11, 36.2, -70, 0xffffff, 0.3); k.glow(7.6, 25.2, -61.6, 0xff3020, 0.16);
k.glow(-100, 12, -75, 0xffffff, 0.3);
k.glow(22, 34, -77, 0xff2a1a, 0.35).blink = 2.1;

// ---------------------------------------------------------------- fuel tank farm
k.fence({ axis: 'z', a0: -40, a1: 30, c: 58, h: 2.4, gaps: [{ at: -6, w: 7 }] });
k.fence({ axis: 'x', a0: 58, a1: 109, c: -40, h: 2.4, gaps: [{ at: 82, w: 7 }] });
k.fence({ axis: 'x', a0: 58, a1: 109, c: 30, h: 2.4 });
for (const [x, z] of [[72, -25], [95, -25], [72, 14], [95, 14]]) {
  k.tank({ x, z, r: 7, h: 13, mat: '_tank_white' });
  // bund wall around each tank (waist-high cover)
  const b = 9.5;
  k.solidWall({ axis: 'x', a0: x - b, a1: x + b, c: z - b, h: 1.1, t: 0.35, mat: 'concrete', gaps: [{ at: x, w: 2 }] });
  k.solidWall({ axis: 'x', a0: x - b, a1: x + b, c: z + b, h: 1.1, t: 0.35, mat: 'concrete', gaps: [{ at: x, w: 2 }] });
  k.solidWall({ axis: 'z', a0: z - b, a1: z + b, c: x - b, h: 1.1, t: 0.35, mat: 'concrete' });
  k.solidWall({ axis: 'z', a0: z - b, a1: z + b, c: x + b, h: 1.1, t: 0.35, mat: 'concrete' });
}
// work lights on the tank shells facing the pipe alley, beacons on the tank roofs, lamps at both gates
for (const [x, z] of [[72, -25], [95, -25], [72, 14], [95, 14]]) {
  k.lampPost({ x, z: z < 0 ? z + 7.15 : z - 7.15, h: 4.4, kind: 'wall', color: SODIUM, pool: 8 });
  k.glow(x, 15.6, z, 0xff2a1a, 0.3).blink = 1.9;
  for (const a of [0.6, 2.2, 3.8, 5.4]) k.deco({ shape: 'beam', a: [x + Math.cos(a) * 7.12, 0.3, z + Math.sin(a) * 7.12], b: [x + Math.cos(a) * 7.12, 13, z + Math.sin(a) * 7.12], w: 0.09, mat: 'metal' });
}
k.lampPost({ x: 87.2, z: -38.6, h: 7, yaw: Math.PI, color: SODIUM, pool: 9 }); k.lampPost({ x: 59.3, z: -11.6, h: 7, yaw: -Math.PI / 2, color: SODIUM, pool: 9 }); k.lampPost({ x: 106.5, z: 2.5, h: 7, yaw: Math.PI / 2, color: SODIUM, pool: 9 });
// pipe rack running through the centre (pipes view-only, stanchions collide)
for (let x = 60; x < 108; x += 6) { k.box(x - 0.2, 0, -6.6, x + 0.2, 4.2, -6.2, 'metal_painted'); k.box(x - 0.2, 0, -1.8, x + 0.2, 4.2, -1.4, 'metal_painted'); k.deco({ shape: 'box', min: [x - 0.25, 4.2, -6.8], max: [x + 0.25, 4.5, -1.2], mat: 'metal_painted' }); }
for (const [z, y, w] of [[-6, 4.8, 0.5], [-5, 4.75, 0.4], [-3.6, 4.85, 0.6], [-2.4, 4.7, 0.35]]) k.deco({ shape: 'beam', a: [58, y, z], b: [108, y, z], w, mat: z === -3.6 ? 'rust' : 'metal' });
// manifold with valves where the charge goes
k.box(80, 0, -3.6, 84.5, 1.3, -2.4, 'metal_painted');
for (const x of [80.8, 82.2, 83.6]) { k.deco({ shape: 'cyl', pos: [x, 1.3, -3], r: 0.12, h: 0.5, mat: 'metal', seg: 8 }); k.deco({ shape: 'cyl', pos: [x, 1.8, -3], r: 0.32, h: 0.06, mat: '_crane_red', seg: 12 }); }
k.lampPost({ x: 82, z: -9.2, h: 14, kind: 'sodium_mast', color: SODIUM, pool: 12 });
k.prop('generator', 66, 2, 0); k.prop('barrel_explosive', 88, -9, 0); k.prop('barrel_explosive', 88.7, -9.5, 0); k.prop('barrel', 63, -12, 0);
k.prop('sandbags', 76, 0.5, 0); k.prop('sandbags', 90, -12.5, 0); k.prop('crate', 102, -6, 0.3); k.prop('barrier', 61, -16, Math.PI / 2);
M('fuel_depot', 78, -4.5, -Math.PI / 2);
M('fuel_charge', 82.2, -1.6, 0);
[[66, -9, Math.PI / 2], [84, 4, Math.PI / 2], [100, -4, Math.PI / 2], [79, -36, 0.2], [100, 23, Math.PI], [63, -30, Math.PI / 2]].forEach(([x, z, y], i) => M(`sp_fuel_${i + 1}`, x, z, y));

// ---------------------------------------------------------------- pier + boats
const P = { x0: 58, x1: 72, z0: -92, z1: QUAY };
k.box(P.x0, -0.45, P.z0, P.x1, 0, P.z1, 'wood', { noCollide: true });
for (let z = P.z0 + 1; z < P.z1; z += 4) for (const x of [P.x0 + 0.4, P.x0 + 7, P.x1 - 0.4]) k.deco({ shape: 'cyl', pos: [x, -5, z], r: 0.28, h: 4.6, mat: 'wood', seg: 8 });
k.box(P.x0 - 0.3, -0.5, P.z0, P.x0, 0.25, P.z1, 'wood', { noCollide: true });
k.box(P.x1, -0.5, P.z0, P.x1 + 0.3, 0.25, P.z1, 'wood', { noCollide: true });
k.collider(P.x0 - 0.5, 0, P.z0 - 1, P.x0, 1.7, P.z1);
k.collider(P.x1, 0, P.z0 - 1, P.x1 + 0.5, 1.7, P.z1);
for (let z = P.z0 + 2; z < P.z1; z += 7) for (const x of [P.x0 + 0.35, P.x1 - 0.35]) { k.deco({ shape: 'cyl', pos: [x, 0, z], r: 0.22, rTop: 0.27, h: 0.55, mat: 'metal_painted', seg: 10 }); }
// pier shed + cover
k.building({ x0: 59, z0: -78, x1: 63.5, z1: -73, floors: 1, storey: 2.7, mat: 'plywood', roofMat: 'corrugated', t: 0.15, parapet: 0, doors: [{ side: 'e', at: -75.5, w: 0.9 }], windows: { spacing: 2, w: 0.9, h: 0.7, sill: 1.2, sides: 'ns', lit: 1 }, seed: 31 });
[[66, -62, 0], [69, -70, 0.3], [61, -84, 0.1]].forEach(([x, z, y]) => k.prop('crate', x, z, y));
k.prop('sandbags', 65, -80, 0); k.prop('sandbags', 66.5, -66, 0.1); k.prop('barrel', 70.6, -64, 0); k.prop('barrel_explosive', 70.4, -75, 0); k.prop('pallet', 60.5, -66, 0.3);
k.deco({ shape: 'box', min: [59.2, 0, -90.5], max: [61, 0.6, -88.8], mat: 'tarp' }); // net pile
const boat = (x0, z0, len, beam, hull, cabin) => {
  const x1 = x0 + beam, z1 = z0 + len;
  k.box(x0, -1.3, z0 + 1.6, x1, 0.9, z1, hull, { noCollide: true });
  k.box(x0 + 0.4, -1.1, z0 + 0.5, x1 - 0.4, 0.9, z0 + 1.6, hull, { noCollide: true });
  k.box(x0 + 0.9, -0.8, z0, x1 - 0.9, 0.9, z0 + 0.5, hull, { noCollide: true });
  k.box(x0 + 0.05, 0.9, z0 + 0.2, x1 - 0.05, 1.05, z1 + 0.05, '_hull_white', { noCollide: true });
  k.box(x0 + 0.6, 1.05, z0 + len * 0.4, x1 - 0.6, 2.8, z0 + len * 0.7, cabin, { noCollide: true });
  k.box(x0 + 0.62, 1.9, z0 + len * 0.4 - 0.02, x1 - 0.62, 2.5, z0 + len * 0.4, 'glass', { noCollide: true });
  k.deco({ shape: 'cyl', pos: [(x0 + x1) / 2, 2.8, z0 + len * 0.55], r: 0.04, h: 2.2, mat: 'metal', seg: 5 });
  k.collider(x0, -1, z0, x1, 1.7, z1, 'metal');
};
boat(73.4, -89, 11, 3.6, '_hull_navy', '_hull_white'); // extract RHIB / patrol craft
boat(73.4, -74, 9, 3.2, '_hull_red', '_hull_white');
boat(52, -86, 10, 3.4, '_hull_white', '_hull_navy');
boat(52.4, -72, 8, 3.0, '_hull_navy', 'plywood');
k.glow(75.2, 2.95, -83, 0xfff2d8, 0.12); k.glow(75.2, 1.2, -88.8, 0x3cff7a, 0.1); k.glow(53.7, 1.2, -85.8, 0xff3020, 0.1);
k.lampPost({ x: 58.6, z: -66, h: 5, yaw: Math.PI / 2 * -1, color: SODIUM, pool: 8 });
k.lampPost({ x: 71.4, z: -82, h: 5, yaw: Math.PI / 2, color: SODIUM, pool: 8 });
M('pier', 65, -64, 0);
M('boat_ignition', 71.3, -84.5, -Math.PI / 2);
M('extract', 65, -88, 0);
[[62, -61, Math.PI], [68.5, -70, Math.PI], [60.5, -79, Math.PI], [70, -86, Math.PI], [52, -53, 2.6], [80, -53, -2.6], [64, -49, Math.PI], [92, -49, -2.4]].forEach(([x, z, y], i) => M(`sp_pier_${i + 1}`, x, z, y));

// ---------------------------------------------------------------- skyline beyond the fence: grain silos (Kade's overwatch), sheds, town
for (const [x, z] of [[132, 54], [142, 54], [152, 54], [137, 63], [147, 63]]) k.deco({ shape: 'cyl', pos: [x, 0, z], r: 4.6, h: 34, mat: 'concrete', seg: 20 });
k.box(127, 0, 46, 158, 40, 50, 'concrete', { noCollide: true });
k.box(138, 40, 46.5, 150, 44, 49.5, 'corrugated', { noCollide: true });
k.glow(144, 44.6, 48, 0xff2a1a, 0.4).blink = 1.7;
for (let i = 0; i < 26; i++) {
  const x = r.range(-160, 160), z = r.range(110, 220), w = r.range(8, 26), d = r.range(8, 20), h = r.range(5, 28);
  k.box(x, 0, z, x + w, h, z + d, r.pick(['concrete', 'plaster', 'brick', 'concrete_dark']), { noCollide: true, noShadow: true });
  for (let y = 2; y < h - 1; y += 3.2) if (r() < 0.35) k.box(x + r.range(1, w - 3), y, z - 0.02, x + r.range(1, w - 3) + 1.2, y + 1.1, z, '_glow_window', { noCollide: true, noShadow: true });
}
for (let i = 0; i < 10; i++) { const x = r.range(-150, 150), z = r.range(96, 104); k.lampPost({ x, z, h: 8, color: SODIUM, pool: 0 }); }

// ---------------------------------------------------------------- level def
clearAround(k, markers);
const out = k.out();
export default {
  id: 'harbor', name: 'Port Varna-Kel', timeOfDay: 'night',
  bounds: { min: { x: -110, y: -10, z: -92 }, max: { x: 110, y: 80, z: 88 } },
  ground: { material: 'asphalt', outer: 'dirt', openSide: 'north', seaLine: QUAY, rect: [-135, QUAY, 135, 110], hills: 22 },
  water: [{ min: [-900, -900], max: [900, QUAY], y: -1.3 }],
  markers,
  blocks: out.blocks,
  decor: out.decor,
  props: out.props,
  colliders: out.colliders,
  glows: out.glows,
  strings: [
    { a: [59, 2.7, -78], b: [58.6, 4.8, -66], sag: 0.4, color: 0xffd08a },
  ],
  interactables: [
    { id: 'intel_laptop', marker: 'intel_laptop', kind: 'hack', duration: 4, prompt: 'Hold F to download the manifest' },
    { id: 'crane_charge', marker: 'crane_charge', kind: 'plant', duration: 3, prompt: 'Hold F to plant the charge on the crane leg' },
    { id: 'fuel_charge', marker: 'fuel_charge', kind: 'plant', duration: 3, prompt: 'Hold F to plant the charge on the manifold' },
    { id: 'boat_ignition', marker: 'boat_ignition', kind: 'use', duration: 2, prompt: 'Hold F to start the boat' },
  ],
  pickups: [
    { kind: 'ammo', marker: 'dock_gate', offset: { x: -8.5, y: 0, z: -2 } },
    { kind: 'health', marker: 'container_yard', offset: { x: 3, y: 0, z: 1.5 } },
    { kind: 'ammo', marker: 'warehouse', offset: { x: -6, y: 0, z: 6 } },
    { kind: 'armor', marker: 'control_room', offset: { x: -1, y: 0, z: 3.5 } },
    { kind: 'grenades', marker: 'crane', offset: { x: -4, y: 0, z: 4 } },
    { kind: 'ammo', marker: 'fuel_depot', offset: { x: -4, y: 0, z: 4 } },
    { kind: 'health', marker: 'pier', offset: { x: -3, y: 0, z: 2 } },
  ],
  lights: [
    { type: 'spot', pos: { x: -83, y: 18.4, z: 31.4 }, target: { x: -80, y: 0, z: 28 }, color: SODIUM, intensity: 2600, distance: 70, angle: 1.0, penumbra: 0.6, decay: 2, castShadow: true, priority: 9 },
    { type: 'spot', pos: { x: -74, y: 6.6, z: 67 }, target: { x: -70, y: 0, z: 58 }, color: SODIUM, intensity: 500, distance: 30, angle: 0.95, penumbra: 0.7, decay: 2, castShadow: true, priority: 8 },
    { type: 'spot', pos: { x: 10, y: 25, z: -60 }, target: { x: 12, y: 0, z: -44 }, color: SODIUM, intensity: 2200, distance: 60, angle: 0.9, penumbra: 0.6, decay: 2, castShadow: true, priority: 8 },
    { pos: { x: -10, y: 8.7, z: 8 }, color: HALIDE, intensity: 220, distance: 28, decay: 2, priority: 7 },
    { type: 'spot', pos: { x: 82, y: 14.2, z: -9.0 }, target: { x: 82, y: 0, z: -4 }, color: SODIUM, intensity: 1600, distance: 50, angle: 1.1, penumbra: 0.6, decay: 2, priority: 7 },
    { pos: { x: 42, y: 2.8, z: 21 }, color: 0xb8d4e0, intensity: 30, distance: 14, decay: 2, priority: 6 },
    { type: 'spot', pos: { x: -60, y: 18.4, z: 1.4 }, target: { x: -58, y: 0, z: 10 }, color: SODIUM, intensity: 2200, distance: 60, angle: 1.0, penumbra: 0.6, decay: 2, priority: 5 },
    { pos: { x: 65, y: 4.6, z: -74 }, color: SODIUM, intensity: 90, distance: 20, decay: 2, priority: 5 },
    { pos: { x: 6, y: 8.7, z: 8 }, color: HALIDE, intensity: 200, distance: 26, decay: 2, priority: 4 },
    { type: 'spot', pos: { x: -50, y: 25, z: -60 }, target: { x: -50, y: 0, z: -46 }, color: SODIUM, intensity: 2000, distance: 55, angle: 0.9, penumbra: 0.6, decay: 2, priority: 3 },
    { pos: { x: 75.5, y: 3.2, z: -83 }, color: 0xfff0d8, intensity: 25, distance: 10, decay: 2, priority: 2 },
  ],
};
