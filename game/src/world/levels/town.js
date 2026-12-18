// Qasr Ilan — dusk market town on a river (G5a). Route: outskirts -> market -> radio_tower ->
// safehouse -> hotel -> plaza -> bridge -> extract. x = east, z = south (yaw 0 faces north).
import { createLevelKit, clearAround, STOREY } from '../kit.js';

const k = createLevelKit(4411);
const r = k.rng;
const WARM = 0xffb469, LANTERN = 0xff9a48;
const markers = {};
const M = (name, x, z, yaw = 0, y = 0) => { markers[name] = { x, y, z, yaw }; };
const RIVER = { z0: -84, z1: -72 };
const WALLS = ['_mud', '_mud_light', '_whitewash', 'plaster', '_mud'];

/** Flat-roof house: plaster shell, street door, small shuttered windows, roof clutter. */
function house(x0, z0, x1, z1, floors = 1, door = 's', o = {}) {
  const mat = o.mat || r.pick(WALLS);
  const dAt = door === 'n' || door === 's' ? (x0 + x1) / 2 + r.range(-1.5, 1.5) : (z0 + z1) / 2 + r.range(-1.5, 1.5);
  const doors = [{ side: door, at: dAt, w: 1.0, h: 2.1 }, ...(o.doors || [])];
  const pp = r.pick([0.5, 0.9, 1.1]); // drawn even when overridden so the layout seed stays stable
  k.building({ x0, z0, x1, z1, floors, mat, roofMat: 'concrete', parapet: o.parapet ?? pp, parapetMat: mat, doors, t: 0.35,
    solidWindows: true, windows: { spacing: r.range(2.6, 3.6), w: 0.8, h: 1.0, sill: 1.3, lit: o.lit ?? 0.3, litMat: '_glow_window', glass: false }, seed: Math.round(x0 * 3 + z1), trim: floors > 1 && r() < 0.5 ? '_mud_light' : null });
  const H = floors * STOREY + 0.25;
  // doorway frame and step; a lamp over some doors
  const dx = door === 'e' ? x1 : door === 'w' ? x0 : dAt, dz = door === 's' ? z1 : door === 'n' ? z0 : dAt;
  const out = door === 's' ? [0, 1] : door === 'n' ? [0, -1] : door === 'e' ? [1, 0] : [-1, 0];
  if (r() < 0.45) k.lampPost({ x: dx + out[0] * 0.25, z: dz + out[1] * 0.25, h: 2.6, kind: 'wall', color: LANTERN, pool: 4 });
  // vigas: timber roof beams poking through the wall under the roof line on the street side
  for (let a = (door === 'n' || door === 's' ? x0 : z0) + 0.9; a < (door === 'n' || door === 's' ? x1 : z1) - 0.6; a += 1.3) {
    const y = H - 0.62;
    k.deco({ shape: 'beam', a: door === 'n' || door === 's' ? [a, y, dz - out[1] * 0.1] : [dx - out[0] * 0.1, y, a], b: door === 'n' || door === 's' ? [a, y, dz + out[1] * 0.38] : [dx + out[0] * 0.38, y, a], w: 0.13, mat: 'wood' });
  }
  // roof clutter: water tank, dish, AC box
  if (r() < 0.7) { const tx = r.range(x0 + 1.2, x1 - 1.2), tz = r.range(z0 + 1.2, z1 - 1.2); k.deco({ shape: 'cyl', pos: [tx, H, tz], r: 0.55, h: 1.1, mat: r.pick(['metal_painted', 'plaster', 'rust']), seg: 12 }); }
  if (r() < 0.4) { const tx = r.range(x0 + 1, x1 - 1), tz = r.range(z0 + 1, z1 - 1); k.deco({ shape: 'cyl', pos: [tx, H + 0.9, tz], r: 0.45, rTop: 0.5, h: 0.08, mat: 'metal', seg: 12 }); k.deco({ shape: 'beam', a: [tx, H, tz], b: [tx, H + 0.9, tz], w: 0.05, mat: 'metal' }); }
  if (r() < 0.5) { const ax = x1 + 0.02; const az = r.range(z0 + 1, z1 - 1); k.deco({ shape: 'box', min: [ax, 2.2, az - 0.4], max: [ax + 0.45, 2.75, az + 0.4], mat: 'metal' }); }
  return H;
}

// ---------------------------------------------------------------- outskirts (south)
k.road({ axis: 'z', a0: 22, a1: 100, c: 0, w: 7, curb: false, sidewalk: 0, markings: false, mat: '_road' });
k.solidWall({ axis: 'x', a0: -110, a1: 110, c: 80, h: 2.8, t: 0.5, mat: '_mud', gaps: [{ at: 0, w: 9 }, { at: -46, w: 3 }, { at: 52, w: 5 }], broken: 0.45, seed: 8 });
k.box(-6.5, 0, 79, -4.5, 4.2, 81, '_mud_light'); k.box(4.5, 0, 79, 6.5, 4.2, 81, '_mud_light'); // gate pillars
k.box(-6.5, 4.2, 79.2, 6.5, 4.8, 80.8, '_mud_light', { noCollide: true });
k.prop('car_wreck', -7, 88, 0.4); k.prop('car_wreck', 9, 70, -0.3); k.prop('car_wreck', -14, 64, 1.4); k.prop('car_wreck', 22, 84, 0.1);
k.prop('barrier', 2, 72, 0.15); k.prop('sandbags', -3, 66, 0); k.prop('sandbags', -1, 66.2, 0.05); k.prop('barrier', -9, 72, -0.1);
k.prop('barrel', 7, 76, 0); k.prop('barrel_explosive', 8, 76.6, 0); k.prop('crate', -12, 70, 0.4); k.prop('pallet', 15, 74, 0.2);
house(-30, 50, -18, 60, 1, 'e'); house(-46, 58, -34, 68, 1, 's'); house(14, 52, 26, 62, 1, 'w'); house(30, 60, 42, 70, 2, 'n'); house(-15, 43, -7, 52, 1, 'e'); house(8, 42, 16, 50, 2, 'w');
house(46, 46, 58, 56, 1, 'w'); house(-62, 42, -50, 54, 1, 'e');
k.glow(-14, 1.0, 64, 0xff6a20, 0.6, 7); // burning wreck
for (const [x, z] of [[-5.5, 81.13], [5.5, 81.13], [13.87, 57], [-17.87, 55], [-6.87, 47.5], [7.87, 46]]) k.lampPost({ x, z, h: 2.7, kind: 'wall', color: LANTERN, pool: 6 }); // gate + lane into town
M('player_start', 0, 93, 0);
M('outskirts', 0, 72, 0);
[[-10, 60, Math.PI], [9, 58, Math.PI], [3, 50, Math.PI], [-20, 46, 2.8]].forEach(([x, z, y], i) => M(`sp_outskirts_${i + 1}`, x, z, y));

// ---------------------------------------------------------------- market (stalls, awnings, checkpoint, rooftop shooters)
k.deco({ shape: 'plane', min: [-22, 3], max: [22, 41], y: 0.02, mat: 'tile' });
// Rooftop marksmen stand at the market-facing roof edge behind a knee-high kerb (LOW = 0.4 m, a
// walkable step), so they can be seen and shot from the street, and every sniper roof has real
// access: a stairway fills the alley beside it (run 0.55 m so pathfinding can follow it).
const roofs = [], LOW = { parapet: 0.4 }, E = Math.PI / 2;
roofs.push([-25.6, house(-34, 8, -24, 18, 2, 'e', LOW), 13, -E]); house(-34, 20, -24, 30, 2, 'e', LOW); roofs.push([-25.6, house(-34, 32, -24, 42, 2, 'e', LOW), 37, -E]);
roofs.push([25.6, house(24, 8, 34, 18, 2, 'w', LOW), 13, E]); roofs.push([25.6, house(24, 20, 34, 28, 1, 'w', LOW), 24, E]); house(24, 30, 36, 42, 2, 'w');
house(8, -6, 22, 2, 2, 's'); house(-22, -6, -8, 2, 2, 's');
const ROOF_H = 2 * STOREY + 0.25;
for (const sx of [-1, 1]) {
  // alley stair z 18..20 from the market up to the roofs either side; back wall closes the far end
  k.stairs({ x: sx * 24.2, z: 19, dir: sx < 0 ? 'w' : 'e', h: ROOF_H, w: 2, run: 0.55, mat: '_mud_light' });
  k.box(sx * 33.55, 0, 18, sx * 34, ROOF_H, 20, '_mud_light');
  k.box(sx * 34, 0, 17.9, sx * 34.3, ROOF_H + 1.1, 20.1, '_mud');
  k.box(sx * 34.34, ROOF_H + 1.1, 17.86, sx * 33.96, ROOF_H + 1.18, 20.14, 'concrete', { noCollide: true });
  // lantern over the alley mouth, a second half way up, and a timber rail on the open side
  k.lampPost({ x: sx * 24.3, z: 19, h: 4.4, kind: 'wall', color: LANTERN, pool: 5 });
  k.deco({ shape: 'beam', a: [sx * 24.3, 4.4, 18], b: [sx * 24.3, 4.4, 20], w: 0.1, mat: 'wood' });
  k.glow(sx * 30, 6.2, 18.12, LANTERN, 0.22, 0);
}
// plank bridge across the south alley links the middle roof to the southern sniper roof
k.box(-30.3, ROOF_H + 0.3, 29.7, -28.9, ROOF_H + 0.4, 32.3, 'wood');
k.box(-27.6, ROOF_H + 0.3, 29.7, -26.8, ROOF_H + 0.4, 32.3, 'plywood');
const stallMats = ['_awning_red', '_awning_blue', '_awning_sand', '_awning_red', 'tarp'];
let sSeed = 1;
for (const [x, z, yaw] of [[-14, 12, 0], [-14, 19, 0], [-14, 27, 0], [-14, 34, 0], [14, 12, 0], [14, 19, 0], [14, 27, 0], [14, 34, 0], [-5, 38, Math.PI / 2], [6, 37.5, Math.PI / 2]]) k.stall({ x: x + r.range(-0.6, 0.6), z: z + r.range(-0.4, 0.4), yaw, w: r.range(2.6, 3.4), d: 1.6, mat: r.pick(stallMats), seed: sSeed++ });
// checkpoint at the market mouth
k.prop('sandbags', -3.5, 44, 0); k.prop('sandbags', 3.5, 44, 0); k.prop('sandbags', -5.6, 43, Math.PI / 2); k.prop('barrier', 0, 47, 0);
k.box(-1.5, 0, 42, 1.5, 0.1, 43, 'metal_painted', { noCollide: true });
[[-8, 24, 0.1], [-7.2, 24.4, 0.8], [8, 16, 0.3], [9.4, 30, 0.2], [-20, 6, 0.4]].forEach(([x, z, y]) => k.prop('crate', x, z, y));
[[-9, 8], [10, 22], [-18, 40], [19, 4]].forEach(([x, z], i) => k.prop(['barrel', 'pallet', 'barrel_explosive', 'barrel'][i], x, z, i));
k.prop('generator', 19, 40, Math.PI / 2);
// cart and string lights over the market
k.box(2, 0.45, 20, 4.4, 1.1, 21.4, 'wood'); k.deco({ shape: 'cyl', pos: [2.6, 0, 19.9], r: 0.45, h: 0.06, mat: 'wood' });
const posts = [[-21, 6], [21, 6], [-21, 22], [21, 22], [-21, 38], [21, 38]];
for (const [x, z] of posts) { k.deco({ shape: 'beam', a: [x, 0, z], b: [x, 5, z], w: 0.12, mat: 'wood' }); k.collider(x - 0.1, 0, z - 0.1, x + 0.1, 5, z + 0.1, 'wood'); }
const strings = [];
for (let i = 0; i < posts.length; i += 2) strings.push({ a: [posts[i][0], 4.9, posts[i][1]], b: [posts[i + 1][0], 4.9, posts[i + 1][1]], sag: 0.9, colors: [0xffc27a, 0xffa04a, 0xffd9a0] });
strings.push({ a: [-21, 4.9, 6], b: [21, 4.9, 38], sag: 1.4, colors: [0xffc27a, 0xff8a3a] });
strings.push({ a: [21, 4.9, 6], b: [-21, 4.9, 38], sag: 1.4, colors: [0xffc27a, 0xffd9a0] });
M('market', 0, 25, 0);
[[-10, 15, Math.PI], [10, 9, Math.PI], [-6, 31, Math.PI], [7, 32, Math.PI], [-17, 5, 2.6], [17, 24, -2.6]].forEach(([x, z, y], i) => M(`sp_market_${i + 1}`, x, z, y));
roofs.forEach(([x, h, z, yaw], i) => M(`sp_roof_${i + 1}`, x, z, yaw, h));

// ---------------------------------------------------------------- west street to the radio tower
k.road({ axis: 'x', a0: -100, a1: -22, c: 5, w: 6, curb: false, sidewalk: 0, markings: false });
house(-50, 9, -40, 18, 1, 'n'); house(-50, 20, -38, 30, 2, 'w'); house(-38, -12, -28, -2, 1, 'n'); house(-20, -18, -8, -9, 1, 'e');
k.prop('car_wreck', -40, 4.5, Math.PI / 2 + 0.1); k.prop('barrier', -30, 1, 0.1);
for (const [x, z] of [[-45, 8.87], [-33, -1.87], [-37.87, 25], [-15, 2.13], [15, 2.13], [-7.87, -2], [7.87, -2]]) k.lampPost({ x, z, h: 2.7, kind: 'wall', color: LANTERN, pool: 6 }); // west street + market's north end
// tower compound
k.solidWall({ axis: 'x', a0: -88, a1: -56, c: -14, h: 2.4, mat: 'concrete', seed: 3 });
k.solidWall({ axis: 'x', a0: -88, a1: -56, c: 16, h: 2.4, mat: 'concrete', seed: 4, gaps: [{ at: -64, w: 4 }] });
k.solidWall({ axis: 'z', a0: -14, a1: 16, c: -88, h: 2.4, mat: 'concrete', seed: 5 });
k.solidWall({ axis: 'z', a0: -14, a1: 16, c: -56, h: 2.4, mat: 'concrete', seed: 6, gaps: [{ at: 5, w: 6 }, { at: -9, w: 2 }] });
k.latticeTower({ x: -73, z: 0, h: 46, base: 6 });
k.building({ x0: -68, z0: 6, x1: -61, z1: 12, floors: 1, storey: 2.8, mat: 'concrete', roofMat: 'corrugated', parapet: 0.2, doors: [{ side: 'w', at: 9, w: 0.9 }], windows: { spacing: 2, w: 0.7, h: 0.6, sill: 1.5, sides: 'ns', lit: 1, litMat: '_glow_window_cool' } });
k.box(-71.6, 0, 0.9, -70.4, 1.8, 1.5, 'metal_painted'); // equipment cabinet at the base
k.prop('generator', -80, 8, 0); k.prop('sandbags', -60, 2, Math.PI / 2); k.prop('sandbags', -60, 8.5, Math.PI / 2); k.prop('crate', -82, -8, 0.3); k.prop('barrel', -84, 10, 0);
k.lampPost({ x: -62, z: -6, h: 7, kind: 'street', yaw: Math.PI / 2, color: 0xffe2b0, pool: 9 });
M('radio_tower', -63, 0, Math.PI / 2);
M('tower_jammer', -70.6, 2.2, Math.PI);
[[-76, 6, -Math.PI / 2], [-80, -6, -Math.PI / 2], [-66, -10, -Math.PI / 2], [-84, 12, -1.2], [-70, 13, -Math.PI / 2]].forEach(([x, z, y], i) => M(`sp_tower_${i + 1}`, x, z, y));

// ---------------------------------------------------------------- safehouse (walled courtyard, hostage inside)
k.solidWall({ axis: 'x', a0: -72, a1: -46, c: -24, h: 2.6, mat: '_mud', seed: 11, gaps: [{ at: -50, w: 2.6 }] });
k.solidWall({ axis: 'x', a0: -72, a1: -46, c: -50, h: 2.6, mat: '_mud', seed: 12 });
k.solidWall({ axis: 'z', a0: -50, a1: -24, c: -72, h: 2.6, mat: '_mud', seed: 13 });
k.solidWall({ axis: 'z', a0: -50, a1: -24, c: -46, h: 2.6, mat: '_mud', seed: 14, gaps: [{ at: -33, w: 2.4 }] });
k.building({ x0: -68, z0: -47, x1: -56, z1: -37, floors: 2, mat: '_mud_light', roofMat: 'concrete', parapet: 0.9, doors: [{ side: 's', at: -62, w: 1.0 }, { side: 'e', at: -42, w: 1.0 }], windows: { spacing: 2.8, w: 0.8, h: 1.0, sill: 1.3, lit: 0.5, glass: false } });
k.box(-67.6, 0, -41, -62.6, 2.6, -40.8, 'plaster'); // interior partition: hostage room
k.box(-66.5, 0, -46.5, -64, 0.5, -45, 'wood'); // cot
k.prop('crate', -52, -30, 0.2); k.prop('pallet', -54, -44, 0.6); k.prop('barrel', -49, -48, 0);
k.awning({ x0: -66, z0: -37, x1: -58, z1: -34.5, y: 2.4, mat: '_awning_sand' });
k.lampPost({ x: -62, z: -36.8, h: 2.6, kind: 'wall', color: LANTERN, pool: 5 });
M('safehouse', -55, -33, Math.PI / 2);
M('hostage', -61, -43.5, Math.PI);
[[-60, -30, -Math.PI / 2], [-66, -28, -Math.PI / 2], [-59, -44, 0], [-52, -46, Math.PI / 2]].forEach(([x, z, y], i) => M(`sp_safehouse_${i + 1}`, x, z, y));
// houses between safehouse and hotel
house(-40, -36, -28, -26, 2, 'e'); house(-40, -50, -30, -40, 1, 'e'); house(-22, -40, -10, -30, 1, 'n'); house(-90, -46, -78, -30, 1, 'e');

// ---------------------------------------------------------------- hotel (3 storeys, lobby with the ledger)
const HT = { x0: 4, x1: 34, z0: -42, z1: -22 };
k.building({ ...HT, floors: 3, mat: '_whitewash', roofMat: 'concrete', parapet: 1.0, trim: '_mud_light',
  doors: [{ side: 'w', at: -31, w: 2.2, h: 2.6 }, { side: 'n', at: 20, w: 2.2, h: 2.6 }, { side: 's', at: 28, w: 1.0 }],
  windows: { spacing: 3.0, w: 1.3, h: 1.6, sill: 0.9, lit: 0.55, litMat: '_glow_window' }, seed: 21 });
k.box(12, 0, -38, 18, 1.1, -36.8, 'wood'); // reception desk
k.box(16.2, 1.1, -37.9, 16.8, 1.45, -37.3, '_glow_screen', { noCollide: true });
k.box(22, 0, -27, 28, 0.45, -24, 'fabric'); k.box(8, 0, -27, 11, 0.5, -24, 'fabric'); // lobby seating
k.box(28, 0, -41.7, 33.7, 2.4, -36, 'plywood'); // back office wall
for (const x of [10, 20, 30]) k.box(x - 0.25, 0, -32.25, x + 0.25, STOREY - 0.2, -31.75, 'marble');
k.deco({ shape: 'plane', min: [4.4, -41.6], max: [33.6, -22.4], y: 0.03, mat: 'marble' });
// canopy over the west entrance + rooftop sign letters "HOTEL"
k.box(1.6, 2.9, -33.8, 4, 3.1, -28.2, 'metal_painted', { noCollide: true });
const letters = { H: [[0, 0, 0, 1], [1, 0, 1, 1], [0, 0.5, 1, 0.5]], O: [[0, 0, 0, 1], [1, 0, 1, 1], [0, 0, 1, 0], [0, 1, 1, 1]], T: [[0.5, 0, 0.5, 1], [0, 1, 1, 1]], E: [[0, 0, 0, 1], [0, 0, 1, 0], [0, 0.5, 0.8, 0.5], [0, 1, 1, 1]], L: [[0, 0, 0, 1], [0, 0, 1, 0]] };
[...'HOTEL'].forEach((ch, i) => {
  const ox = 11 + i * 2.1, oy = 9.85 + 1.4, oz = -22.2, s = 1.5;
  for (const [ax, ay, bx, by] of letters[ch]) k.deco({ shape: 'beam', a: [ox + ax * s * 0.75, oy + ay * s, oz], b: [ox + bx * s * 0.75 + (ay === by ? 0.001 : 0), oy + by * s + (ax === bx ? 0 : 0.001), oz], w: 0.16, d: 0.16, mat: '_glow_sign' });
});
k.deco({ shape: 'box', min: [10.5, 10.6, -22.5], max: [21.5, 10.75, -22.3], mat: 'metal' });
for (const x of [11, 21]) k.deco({ shape: 'beam', a: [x, 9.85, -22.4], b: [x, 11.3, -22.4], w: 0.06, mat: 'metal' });
k.prop('car_wreck', -1, -36, Math.PI / 2 + 0.05); k.prop('barrier', 0, -26, Math.PI / 2); k.prop('sandbags', 1.2, -30.5, Math.PI / 2);
for (const [x, z, h] of [[3.87, -31, 3.4], [20, -42.13, 3.4], [28, -21.87, 2.8], [-9.87, -35, 2.7], [-27.87, -31, 2.7], [-29.87, -45, 2.7]]) k.lampPost({ x, z, h, kind: 'wall', color: LANTERN, pool: 6 }); // hotel doors + the lane from the safehouse
M('hotel', 9, -31, -Math.PI / 2);
M('hotel_intel', 15, -36.2, 0);
[[14, -27, Math.PI / 2], [24, -34, Math.PI / 2], [30, -28, Math.PI / 2], [20, -39, Math.PI], [6, -20, 2.6], [36, -30, Math.PI / 2]].forEach(([x, z, y], i) => M(`sp_hotel_${i + 1}`, x, z, y));

// ---------------------------------------------------------------- plaza with fountain, palms
k.deco({ shape: 'plane', min: [-6, -68], max: [50, -44], y: 0.025, mat: 'tile' });
const F = [20, -56];
k.deco({ shape: 'cyl', pos: [F[0], 0, F[1]], r: 4, h: 0.65, mat: 'marble', seg: 24 });
k.deco({ shape: 'cyl', pos: [F[0], 0.4, F[1]], r: 3.6, h: 0.2, mat: 'water', seg: 24 });
k.deco({ shape: 'cyl', pos: [F[0], 0, F[1]], r: 0.5, rTop: 0.35, h: 2.2, mat: 'marble', seg: 12 });
k.deco({ shape: 'cyl', pos: [F[0], 2.2, F[1]], r: 0.4, rTop: 1.4, h: 0.4, mat: 'marble', seg: 16 });
k.collider(F[0] - 3.4, 0, F[1] - 3.4, F[0] + 3.4, 0.65, F[1] + 3.4, 'tile');
k.collider(F[0] - 0.5, 0, F[1] - 0.5, F[0] + 0.5, 2.6, F[1] + 0.5, 'tile');
const palm = (x, z, h) => {
  k.deco({ shape: 'beam', a: [x, 0, z], b: [x + r.range(-0.6, 0.6), h, z + r.range(-0.6, 0.6)], w: 0.32, mat: 'wood' });
  for (let i = 0; i < 9; i++) { const a = i / 9 * Math.PI * 2 + r() * 0.3, L = r.range(2.2, 3.2); k.deco({ shape: 'beam', a: [x, h, z], b: [x + Math.cos(a) * L, h - r.range(0.6, 1.4), z + Math.sin(a) * L], w: 0.5, d: 0.04, mat: '_goods_c' }); }
  k.collider(x - 0.2, 0, z - 0.2, x + 0.2, h, z + 0.2, 'wood');
};
palm(2, -62, 7.5); palm(38, -62, 8.2); palm(2, -48, 7); palm(44, -49, 6.8); palm(-40, -66, 9);
for (const [x, z, yaw] of [[12, -50, 0], [28, -50, 0], [12, -62, 0], [28, -62, 0]]) { k.box(x - 1, 0, z - 0.25, x + 1, 0.45, z + 0.25, 'wood'); void yaw; }
house(-30, -70, -10, -54, 2, 'e', { lit: 0.5 }); house(52, -68, 70, -48, 2, 'w', { lit: 0.5 }); house(40, -40, 52, -26, 1, 'w');
k.prop('car_wreck', 8, -66, 0.2); k.prop('barrier', 30, -66, 0); k.prop('sandbags', 22, -46.5, 0); k.prop('crate', -2, -55, 0.3); k.prop('barrel_explosive', 46, -58, 0); k.prop('barrel', 46.7, -58.5, 0);
k.lampPost({ x: 6, z: -55, h: 5, yaw: -Math.PI / 2, color: 0xffd090, pool: 8 }); k.lampPost({ x: 34, z: -55, h: 5, yaw: Math.PI / 2, color: 0xffd090, pool: 8 });
strings.push({ a: [2, 6.5, -48], b: [38, 7, -62], sag: 1.6, colors: [0xffc27a, 0xffe0b0] });
strings.push({ a: [2, 6.5, -62], b: [44, 6, -49], sag: 1.6, colors: [0xffc27a, 0xff9a48] });
M('plaza', 20, -49, 0);
[[12, -60, Math.PI], [28, -60, Math.PI], [4, -66, Math.PI], [36, -66, Math.PI], [20, -66, Math.PI], [46, -54, 2.4], [-4, -60, -2.4], [24, -63, Math.PI]].forEach(([x, z, y], i) => M(`sp_plaza_${i + 1}`, x, z, y));

// ---------------------------------------------------------------- river, embankments, bridge
for (const [z, sgn] of [[RIVER.z1, 1], [RIVER.z0, -1]]) {
  k.box(-130, -3.2, z - (sgn > 0 ? 0 : 0.6), 130, 0, z + (sgn > 0 ? 0.6 : 0), 'rock', { noCollide: true });
  // parapet along the bank, open at the bridge
  k.solidWall({ axis: 'x', a0: -112, a1: 27.6, c: z + sgn * 0.3, h: 1.0, t: 0.45, mat: 'concrete', seed: 40 + sgn });
  k.solidWall({ axis: 'x', a0: 38.4, a1: 112, c: z + sgn * 0.3, h: 1.0, t: 0.45, mat: 'concrete', seed: 50 + sgn });
}
k.collider(-112, 0, RIVER.z0 + 0.5, 27.6, 2, RIVER.z1 - 0.5); k.collider(38.4, 0, RIVER.z0 + 0.5, 112, 2, RIVER.z1 - 0.5);
// bridge deck (one 0.3 m step up), parapets, steel truss sides, piers
k.box(28, -1.2, -88, 38, 0.3, -68, 'asphalt');
k.box(27.4, 0.3, -88, 28, 1.3, -68, 'concrete'); k.box(38, 0.3, -88, 38.6, 1.3, -68, 'concrete');
for (const x of [27.7, 38.3]) {
  k.deco({ shape: 'beam', a: [x, 1.3, -88], b: [x, 1.3, -68], w: 0.3, mat: 'rust' });
  k.deco({ shape: 'beam', a: [x, 6.5, -85], b: [x, 6.5, -71], w: 0.35, mat: 'rust' });
  k.deco({ shape: 'beam', a: [x, 1.3, -88], b: [x, 6.5, -85], w: 0.3, mat: 'rust' }); k.deco({ shape: 'beam', a: [x, 1.3, -68], b: [x, 6.5, -71], w: 0.3, mat: 'rust' });
  for (let z = -85; z < -71; z += 3.5) { k.deco({ shape: 'beam', a: [x, 1.3, z], b: [x, 6.5, z], w: 0.18, mat: 'rust' }); k.deco({ shape: 'beam', a: [x, 1.3, z], b: [x, 6.5, Math.min(-71, z + 3.5)], w: 0.14, mat: 'rust' }); }
}
for (let z = -85; z <= -71; z += 3.5) k.deco({ shape: 'beam', a: [27.7, 6.5, z], b: [38.3, 6.5, z], w: 0.2, mat: 'rust' });
k.deco({ shape: 'box', min: [31.5, -4, -79.5], max: [34.5, -1.2, -76.5], mat: 'concrete' });
k.prop('car_wreck', 35.5, -80, Math.PI / 2 + 0.15, 0.3); k.prop('barrier', 30.5, -86, 0.05, 0.3);
k.road({ axis: 'z', a0: -100, a1: -88, c: 33, w: 8, sidewalk: 0, curb: false, markings: true });
k.lampPost({ x: 26.8, z: -70, h: 6, yaw: -Math.PI / 2, color: 0xffb060, pool: 7 });
k.lampPost({ x: 39.2, z: -86, h: 6, yaw: Math.PI / 2, color: 0xffb060, pool: 7 });
// north bank: a few sheds and a truck for cover
house(-6, -98, 14, -90, 1, 's'); house(48, -99, 62, -90, 1, 's');
k.prop('car_wreck', 22, -93, 0.3); k.prop('sandbags', 40, -91, 0); k.prop('sandbags', 26, -90.5, 0.1); k.prop('crate', 44, -95, 0.4);
k.lampPost({ x: 14.13, z: -94, h: 2.7, kind: 'wall', color: LANTERN, pool: 6 }); k.lampPost({ x: 47.87, z: -94, h: 2.7, kind: 'wall', color: LANTERN, pool: 6 }); k.lampPost({ x: 38.6, z: -97, h: 6, yaw: Math.PI / 2, color: 0xffb060, pool: 8 }); // extraction side
M('bridge', 33, -75, 0, 0.3);
M('bridge_charge', 29, -78, Math.PI / 2, 0.3);
M('extract', 33, -96, 0);
[[30, -90, Math.PI], [36, -92, Math.PI], [24, -88, Math.PI], [43, -89, Math.PI], [33, -83, Math.PI, 0.3], [47, -95, 2.6]].forEach(([x, z, y, h], i) => M(`sp_bridge_${i + 1}`, x, z, y, h || 0));

// ---------------------------------------------------------------- filler blocks around the playable core + skyline (minaret, dome, water tower)
house(-100, 20, -88, 34, 1, 'e'); house(-104, -20, -92, -6, 2, 'e'); house(70, 0, 84, 14, 2, 'w'); house(72, 22, 86, 36, 1, 'w'); house(66, -24, 80, -10, 2, 'w'); house(88, -40, 100, -26, 1, 'w'); house(40, 8, 52, 20, 1, 'w'); house(40, -10, 54, 2, 2, 'w');
k.deco({ shape: 'cyl', pos: [-130, 0, -40], r: 2.2, rTop: 1.8, h: 32, mat: '_whitewash', seg: 12 });
k.deco({ shape: 'cyl', pos: [-130, 32, -40], r: 2.6, h: 1.2, mat: '_mud_light', seg: 12 });
k.deco({ shape: 'cyl', pos: [-130, 33.2, -40], r: 1.7, rTop: 0.1, h: 4, mat: 'metal_painted', seg: 12 });
k.deco({ shape: 'sphere', pos: [-145, 10, -34], r: 9, mat: '_whitewash' }); k.box(-155, 0, -44, -135, 10, -24, '_mud_light', { noCollide: true, noShadow: true });
k.deco({ shape: 'cyl', pos: [128, 0, 40], r: 0.5, h: 20, mat: 'metal', seg: 6 }); k.deco({ shape: 'cyl', pos: [128, 20, 40], r: 5, h: 5, mat: 'metal_painted', seg: 18 });
for (let i = 0; i < 30; i++) {
  const ang = r() * Math.PI * 2, d = r.range(135, 200), x = Math.cos(ang) * d, z = Math.sin(ang) * d * 0.9;
  if (z < -70 && z > -88) continue;
  const w = r.range(8, 16), dd = r.range(8, 14), h = STOREY * r.int(1, 3);
  k.box(x, 0, z, x + w, h, z + dd, r.pick(WALLS), { noCollide: true, noShadow: true });
  if (r() < 0.5) k.box(x + 2, h * 0.5, z + dd + 0.01, x + 3, h * 0.5 + 1, z + dd + 0.05, '_glow_window', { noCollide: true, noShadow: true });
}

// ---------------------------------------------------------------- level def
clearAround(k, markers);
const out = k.out();
// roof clutter (tanks, dishes) must not sit on a sniper's spot
out.decor = out.decor.filter((d) => !(d.shape === 'cyl' || d.shape === 'beam') || !roofs.some(([x, h, z]) => { const p = d.pos || d.a; return p[1] >= h - 0.1 && p[1] < h + 1.5 && Math.abs(p[0] - x) < 1.6 && Math.abs(p[2] - z) < 1.6; }));
export default {
  id: 'town', name: 'Qasr Ilan', timeOfDay: 'dusk',
  bounds: { min: { x: -110, y: -10, z: -100 }, max: { x: 110, y: 80, z: 100 } },
  ground: { material: 'dirt', outer: 'sand', cuts: [{ min: [-2000, RIVER.z0], max: [2000, RIVER.z1], depth: 3.4, axis: 'x' }], hills: 30 },
  water: [{ min: [-900, RIVER.z0], max: [900, RIVER.z1], y: -1.7 }],
  markers,
  blocks: out.blocks,
  decor: out.decor,
  props: out.props,
  colliders: out.colliders,
  glows: out.glows,
  strings,
  interactables: [
    { id: 'tower_jammer', marker: 'tower_jammer', kind: 'plant', duration: 3, prompt: 'Hold F to plant the jammer' },
    { id: 'hostage', marker: 'hostage', kind: 'rescue', duration: 2, prompt: 'Hold F to cut her loose' },
    { id: 'hotel_intel', marker: 'hotel_intel', kind: 'hack', duration: 4, prompt: 'Hold F to copy the ledger' },
    { id: 'bridge_charge', marker: 'bridge_charge', kind: 'plant', duration: 4, prompt: 'Hold F to wire the bridge' },
  ],
  pickups: [
    { kind: 'ammo', marker: 'outskirts', offset: { x: -4, y: 0, z: -4 } },
    { kind: 'health', marker: 'market', offset: { x: -6, y: 0, z: 8 } },
    { kind: 'grenades', marker: 'radio_tower', offset: { x: 2, y: 0, z: 6 } },
    { kind: 'health', marker: 'safehouse', offset: { x: -3, y: 0, z: 3 } },
    { kind: 'armor', marker: 'hotel', offset: { x: 4, y: 0, z: 6 } },
    { kind: 'ammo', marker: 'plaza', offset: { x: -6, y: 0, z: -4 } },
    { kind: 'ammo', marker: 'bridge', offset: { x: 8, y: -0.3, z: 6 } },
  ],
  lights: [
    { pos: { x: 0, y: 4.2, z: 14 }, color: WARM, intensity: 60, distance: 22, decay: 2, castShadow: true, priority: 9 },
    { pos: { x: 0, y: 4.2, z: 32 }, color: WARM, intensity: 55, distance: 22, decay: 2, priority: 8 },
    { pos: { x: -14, y: 1.0, z: 64.5 }, color: 0xff6a20, intensity: 40, distance: 14, decay: 2, priority: 8 },
    { pos: { x: 18, y: 2.6, z: -32 }, color: WARM, intensity: 50, distance: 20, decay: 2, priority: 7 },
    { pos: { x: 20, y: 5.5, z: -56 }, color: 0xffc27a, intensity: 60, distance: 24, decay: 2, castShadow: true, priority: 7 },
    { pos: { x: -61, y: 2.6, z: -42 }, color: LANTERN, intensity: 18, distance: 10, decay: 2, priority: 6 },
    { type: 'spot', pos: { x: -62, y: 7.2, z: -6 }, target: { x: -72, y: 0, z: 2 }, color: 0xffe2b0, intensity: 400, distance: 30, angle: 0.8, penumbra: 0.6, decay: 2, priority: 6 },
    { pos: { x: 16, y: 11.6, z: -21.6 }, color: 0xffc77a, intensity: 30, distance: 12, decay: 2, priority: 4 },
    { pos: { x: 33, y: 5.8, z: -78 }, color: 0xffb060, intensity: 60, distance: 20, decay: 2, priority: 5 },
    { pos: { x: -29, y: 2.6, z: 25 }, color: LANTERN, intensity: 18, distance: 10, decay: 2, priority: 3 },
  ],
};
