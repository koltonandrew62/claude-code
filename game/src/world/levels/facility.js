// Site Meridian — Meridian Group's launch facility at dawn (M11 Dawn Fence, M12 Black Meridian).
// Route (south -> north, -Z): treeline -> double perimeter fence (cut) -> motor pool ->
// hangar 2 -> server core -> launch control bunker -> silo LC-1 -> helipad extract.
import { rng, mk, deg, yawTo, spawnGroup, box, wall, Batch, mat4, libMat, signAtlas, makePit, glowMat, instanced, roundColliders, carColliders, addCar, puddles } from './_c_helpers.js';

const R = rng(5150);
const j = (a) => (R() - 0.5) * 2 * a;
const SILO = { x: 0, z: -186, r: 7.2 };
const CUT = [-12, -9]; // fence section cut by perimeter_cut (x range, both fences)
// compound furniture (colliders here, art in decorate)
const HUTS = [{ x: 48, z: -40, len: 28, r: 5 }, { x: 48, z: -58, len: 28, r: 5 }]; // Quonset barracks, axis along X
const IGLOOS = [{ x: -84, z: -34, len: 14, r: 4.2 }, { x: -84, z: -52, len: 14, r: 4.2 }]; // earth-covered magazines
const TANKS = [[80, -42, 4.6, 9], [80, -56, 4.6, 9], [91, -49, 3.6, 11]]; // fuel farm: x, z, radius, height
const SPHERES = [[42, -186, 3.4], [42, -198, 3.4]]; // LOX spheres on legs
const JEEPS = [{ x: 38, z: -78, yaw: 0 }, { x: 42.5, z: -78, yaw: 0.03 }, { x: 47, z: -78.3, yaw: -0.04 }, { x: 56, z: -88, yaw: 1.6 }, { x: -4, z: -30, yaw: 0.4 }, { x: 8, z: -64.5, yaw: 1.2 }].map((c) => ({ ...c, kind: 'jeep' }));
const BOULDERS = [[-17, 5, 1.3], [-5, 7.2, 1.0], [-29, 1, 1.6], [2, 1.5, 1.2], [-16.5, -1.5, 0.9], [10, 6, 1.4], [-44, 4, 1.5], [36, 3, 1.3]];
const TRESTLES = [-66, -78, -90, -102, -114, -126]; // pipe rack posts along x = 28.5
const PAD_MASTS = [[-29, -167], [29, -167], [29, -211], [-29, -211]];

// ------------------------------------------------------------------ markers
const markers = {
  player_start: mk(-10.5, 9, 0),
  perimeter: mk(-10.5, -2.5, 0),
  perimeter_cut: mk(-10.5, -4.7, 0),
  motor_pool: mk(-20, -30, yawTo(-20, -30, -40, -50)),
  hangar: mk(-64, -78, 0),
  server_core: mk(-30.5, -110, yawTo(-30.5, -110, -20, -110)),
  core_override: mk(-4.6, -111, yawTo(-4.6, -111, 0, -111)),
  start_launch: mk(19, -126, 0), // alternate start for a second mission (M12): main road by the bunker
  launch_control: mk(29.5, -147, yawTo(29.5, -147, 40, -147)),
  launch_abort: mk(63.6, -152, yawTo(63.6, -152, 70, -152)),
  silo: mk(18, -174, yawTo(18, -174, 0, -186)),
  silo_charge: mk(0, -187.4, 0),
  extract: mk(-60, -196, deg(90)),
};
spawnGroup(markers, 'perimeter', [[-26, -20], [-4, -22], [10, -19], [-42, -24], [28, -23]], [-10.5, -6]);
spawnGroup(markers, 'motor', [[-46, -42], [-30, -44], [-38, -58], [-20, -56], [-8, -40], [-54, -30]], [-10, -16]);
spawnGroup(markers, 'hangar', [[-80, -90], [-52, -92], [-58, -108], [-76, -116], [-53, -117], [-84, -104]], [-64, -76]);
spawnGroup(markers, 'core', [[-34, -100], [-36, -122], [-20, -110], [-15, -104.5], [-6, -117.5], [4, -104]], [-40, -112]);
spawnGroup(markers, 'launch', [[32, -136], [31, -158], [40, -145], [50, -146.6], [58, -138], [69, -157]], [29, -147]);
spawnGroup(markers, 'silo', [[-14, -170], [12, -176], [-24, -182], [24, -192], [-23, -203], [16, -206], [-6, -208], [26, -178]], [20, -160]);
spawnGroup(markers, 'final', [[-12, -178], [12, -180], [-15, -190], [14, -194], [-10, -200], [10, -202], [-24, -172], [24, -172], [-26, -204], [26, -208]], [SILO.x, SILO.z]);

// ------------------------------------------------------------------ blocks
const blocks = [];
const B = (...a) => blocks.push(box(...a));
const W = (...a) => blocks.push(...wall(...a));

// gatehouse by the closed main gate
B(26, -15.5, 30.5, -20, 0, 2.9, 'concrete');
// motor pool maintenance shed (back wall, workbenches) and fuel point bund
B(-60, -66, -42, -66.6, 0, 5.2, 'corrugated');
B(-58, -64.6, -54, -65.6, 0, 0.95, 'wood'); B(-50, -64.6, -46, -65.6, 0, 0.95, 'metal');
B(-16, -58, -8, -58.6, 0, 0.6, 'concrete');
// hangar 2: corrugated shell, side door east, open south doors
W('z', -90, -126, -76, 0.6, 13, 'corrugated');
W('z', -40, -126, -76, 0.6, 13, 'corrugated', [[-114, -110]]);
W('x', -126, -90, -40, 0.6, 13, 'corrugated');
W('x', -76, -90, -40, 0.6, 13, 'corrugated', [[-83, -47]]);
B(-89.6, -86, -88.4, -100, 0, 0.95, 'wood'); // workbenches along the west wall
B(-89.6, -104, -88.4, -114, 0, 0.95, 'metal');
B(-50, -120, -44, -124, 0, 2.2, 'metal'); // engine test stand
// server core: windowless block, rack rows, core console
W('z', -26, -124, -98, 0.6, 5, 'concrete_dark', [[-112, -108]]);
W('z', 8, -124, -98, 0.6, 5, 'concrete_dark');
W('x', -98, -26, 8, 0.6, 5, 'concrete_dark');
W('x', -124, -26, 8, 0.6, 5, 'concrete_dark');
B(-26, -98, 8, -124, 5, 5.6, 'concrete');
for (const z of [-102.5, -106.5, -115.5, -119.5]) { B(-22, z - 0.45, -12, z + 0.45, 0, 2.2, 'metal'); B(-9, z - 0.45, 2, z + 0.45, 0, 2.2, 'metal'); }
B(-3, -110, -1.2, -112, 0, 1.0, 'metal');
// launch control bunker: thick walls, roof, console rows, commander's desk
W('z', 34, -162, -132, 1.0, 4, 'concrete', [[-149, -145]]);
W('z', 74, -162, -132, 1.0, 4, 'concrete');
W('x', -132, 34, 74, 1.0, 4, 'concrete');
W('x', -162, 34, 74, 1.0, 4, 'concrete');
B(33.5, -131.5, 74.5, -162.5, 4, 4.9, 'concrete');
B(43, -140.6, 51.5, -141.8, 0, 0.95, 'metal'); B(54.5, -140.6, 63, -141.8, 0, 0.95, 'metal');
B(43, -152.2, 51.5, -153.4, 0, 0.95, 'metal'); B(54.5, -152.2, 63, -153.4, 0, 0.95, 'metal');
B(65.2, -149.5, 66.8, -154.5, 0, 1.0, 'metal');
B(30, -142, 33.5, -143.2, 0, 1.1, 'concrete'); B(30, -150.8, 33.5, -152, 0, 1.1, 'concrete'); // portal wing walls
// silo pad revetments and cover
for (const [x0, z0, x1, z1] of [[-22, -168, -16, -169.2], [10, -168.5, 18, -169.7], [-28, -184, -26.8, -192], [26.8, -196, 28, -202], [-16, -210, -8, -211.2], [6, -209, 14, -210.2], [-20, -196, -18.8, -201]]) B(x0, z0, x1, z1, 0, 1.15, 'concrete');
// helipad: low pad slab
B(-70, -186, -50, -206, 0, 0.2, 'concrete');
// east compound: security control block, fuel farm bund; west: magazine headwalls
B(36, -98, 58, -112, 0, 5, 'concrete');
B(35.4, -97.4, 58.6, -112.6, 5, 5.5, 'concrete_dark');
W('z', 72, -64, -34, 0.4, 0.9, 'concrete', [[-51, -47]]); W('z', 97.6, -64, -34, 0.4, 0.9, 'concrete');
W('x', -34, 72, 97.6, 0.4, 0.9, 'concrete'); W('x', -64, 72, 97.6, 0.4, 0.9, 'concrete');
for (const g of IGLOOS) B(g.x + g.len / 2, g.z - g.r - 0.6, g.x + g.len / 2 + 0.7, g.z + g.r + 0.6, 0, g.r + 0.5, 'concrete');

// ------------------------------------------------------------------ colliders for decorate-built art
const C = (x0, z0, x1, z1, h, surface = 'metal', y0 = 0) => ({ min: { x: Math.min(x0, x1), y: y0, z: Math.min(z0, z1) }, max: { x: Math.max(x0, x1), y: h, z: Math.max(z0, z1) }, surface });
const TRUCKS = [{ x: 62, z: -80, yaw: 0.02 }, { x: -50, z: -36, yaw: 0.04 }, { x: -42, z: -37, yaw: -0.03 }, { x: -34, z: -36.5, yaw: 0.02 }, { x: -26, z: -35.5, yaw: 0.06 }, { x: -50, z: -52, yaw: Math.PI + 0.03 }, { x: -30, z: -51, yaw: Math.PI - 0.05 }];
const BOWSER = { x: -12, z: -49, yaw: 1.5 };
function obb(cx, cz, yaw, len, wid, h, segs, surface) {
  const out = [], dx = -Math.sin(yaw), dz = -Math.cos(yaw);
  for (let i = 0; i < segs; i++) {
    const t = (i + 0.5) / segs - 0.5, px = cx + dx * t * len, pz = cz + dz * t * len, sl = len / segs;
    const ex = Math.abs(dx) * sl / 2 + Math.abs(dz) * wid / 2, ez = Math.abs(dz) * sl / 2 + Math.abs(dx) * wid / 2;
    out.push(C(px - ex, pz - ez, px + ex, pz + ez, h, surface));
  }
  return out;
}
const TOWERS = [[-48, -18.5], [34, -18.5], [86, -18.5], [-92, -18.5]];
// half-cylinder shells (huts, igloos) as three stacked tiers; spheres as three nested boxes
const arch = (h, surface) => [[1, 0, 0.5], [0.87, 0.5, 0.8], [0.6, 0.8, 1]].map(([w, a, b]) => C(h.x - h.len / 2, h.z - h.r * w, h.x + h.len / 2, h.z + h.r * w, h.r * b, surface, h.r * a));
const ball = (x, z, r, cy) => [[0.35, 1], [0.66, 0.75], [0.92, 0.4]].map(([w, k]) => C(x - r * w, z - r * w, x + r * w, z + r * w, cy + r * k, 'metal', cy - r * k));
const post = (x, z, h, t = 0.16) => C(x - t, z - t, x + t, z + t, h);
const MASTS = [[-96, -44, 34], [94, -108, 42]];
const colliders = [
  // double fence (3 m) with the cut section left open in collision (panels drop when cut)
  C(-104, -6.08, CUT[0], -5.92, 3.2), C(CUT[1], -6.08, 100, -5.92, 3.2),
  C(-104, -14.08, CUT[0], -13.92, 3.2), C(CUT[1], -14.08, 100, -13.92, 3.2),
  ...TOWERS.map(([x, z]) => C(x - 1.6, z - 1.6, x + 1.6, z + 1.6, 7.5)),
  ...MASTS.map(([x, z]) => C(x - 1.8, z - 1.8, x + 1.8, z + 1.8, 12)),
  ...TRUCKS.flatMap((t) => obb(t.x, t.z, t.yaw, 8, 2.5, 3.2, 3, 'metal')),
  ...obb(BOWSER.x, BOWSER.z, BOWSER.yaw, 9, 2.5, 3.0, 3, 'metal'),
  C(-60, -58, -59.6, -66, 5.2), C(-42.4, -58, -42, -66, 5.2), // shed end posts
  C(-67.4, -82, -62.6, -118, 6, 'metal'), // aircraft fuselage
  ...[[-73, -98], [-57, -98]].map(([x, z]) => C(x - 0.6, z - 0.6, x + 0.6, z + 0.6, 4)), // main gear legs
  C(1.2, -109, 4.8, -113, 5, 'glass'), // core cylinder enclosure
  // silo blast doors standing open, rim railings, catwalk railings, gantry legs
  C(7.3, -193.6, 9.4, -178.4, 7.4, 'metal'), C(-9.4, -193.6, -7.3, -178.4, 7.4, 'metal'),
  ...Array.from({ length: 36 }, (_, i) => {
    const a = (i / 36) * Math.PI * 2, x = SILO.x + Math.sin(a) * 7.7, z = SILO.z + Math.cos(a) * 7.7;
    return (z < SILO.z - 6 && Math.abs(x) < 1.4) ? null : C(x - 0.45, z - 0.45, x + 0.45, z + 0.45, 1.1);
  }).filter(Boolean),
  C(-1.05, -193.8, -0.85, -186.3, 1.1), C(0.85, -193.8, 1.05, -186.3, 1.1), C(-1.05, -186.5, 1.05, -186.3, 1.1),
  ...[[-2.6, -195.6], [2.6, -195.6], [-2.6, -200.6], [2.6, -200.6]].map(([x, z]) => C(x - 0.3, z - 0.3, x + 0.3, z + 0.3, 18)),
  // barracks, magazines, fuel farm, LOX spheres, light vehicles, boulders, pipe rack, masts
  ...HUTS.flatMap((h) => arch(h, 'metal')), ...IGLOOS.flatMap((h) => arch(h, 'grass')),
  ...TANKS.flatMap(([x, z, r, h]) => roundColliders(x, z, r, h + 0.6, 'metal')),
  ...SPHERES.flatMap(([x, z, r]) => [...ball(x, z, r, 2.2 + r), ...[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([a, b]) => post(x + a * 1.7, z + b * 1.7, 3.4))]),
  ...JEEPS.flatMap(carColliders),
  ...BOULDERS.map(([x, z, r]) => C(x - r * 0.72, z - r * 0.66, x + r * 0.72, z + r * 0.66, r * 0.95, 'concrete')),
  ...TRESTLES.map((z) => post(28.5, z, 3.6)), C(27.9, -65.2, 29.1, -64.8, 3.8), C(27.9, -127.2, 29.1, -126.8, 3.8),
  ...PAD_MASTS.map(([x, z]) => post(x, z, 10, 0.2)), post(-16, -207.6, 11, 0.2), post(-36, -46, 8, 0.18),
  ...[[-2.5, -2.5], [2.5, -2.5], [2.5, 2.5], [-2.5, 2.5]].map(([a, b]) => post(78 + a, -210 + b, 18, 0.25)), // water tower legs
  C(33.5, -131.5, 74.5, -129.3, 3.8, 'grass'), C(33.5, -164.7, 74.5, -162.5, 3.8, 'grass'), C(74.5, -163.5, 76.7, -130.5, 3.8, 'grass'), // bunker berm
];

// ------------------------------------------------------------------ props
const props = [];
const P = (kind, x, z, yaw = 0) => props.push({ kind, pos: { x, y: 0, z }, yaw });
// outside the wire: the approach
P('car_wreck', -24, 10, 1.2);
// inside the fence line
P('sandbags', -30, -22, 0.1); P('sandbags', 20, -22.5, -0.05); P('barrier', 12.5, -20, 1.57); P('barrier', 25.5, -24, 1.57);
P('streetlight', 12.5, -30, Math.PI / 2); P('streetlight', 25.5, -62, -Math.PI / 2); P('streetlight', 12.5, -96, Math.PI / 2); P('streetlight', 25.5, -128, -Math.PI / 2);
// motor pool
P('barrel', -14.5, -57, 0); P('barrel', -13.6, -57.2, 0.4); P('barrel_explosive', -11.8, -56.8, 0); P('barrel_explosive', -10.9, -57.3, 0);
P('generator', -44, -60, 0.1); P('crate', -58, -61, 0.2); P('crate', -57.6, -62.3, 0.5); P('pallet', -52.5, -61.5, 0.1); P('crate', -36, -44, 0.35);
P('crate', -18, -42, 0.15); P('pallet', -18.2, -43.8, 0.05);
// hangar interior and apron
P('container', -86, -84, 1.57); P('crate', -80, -96, 0.2); P('crate', -80.4, -97.3, 0.7); P('pallet', -79, -99, 0.1);
P('crate', -50, -94, 0.3); P('barrel', -46, -104, 0); P('barrel', -46.6, -105, 0.3); P('generator', -54, -112, 1.57);
P('crate', -72, -120, 0.1); P('crate', -70.8, -120.4, 0.4); P('barrel_explosive', -84, -112, 0);
P('container', -70, -66, 0.04); P('crate', -55, -70, 0.2);
// server core approach
P('sandbags', -32.5, -104, 1.57); P('sandbags', -33, -117, 1.57); P('generator', -34, -126, 0); P('crate', -16, -95, 0.2);
// launch control forecourt
P('sandbags', 27, -139, 0.2); P('sandbags', 27, -155, -0.2); P('barrier', 22.5, -147, 1.57); P('generator', 38, -128, 0);
// silo pad
P('container', -18, -207, 0.05); P('container', 22, -186, 1.57); P('crate', -26, -176, 0.3); P('crate', 25, -170, 0.1);
P('sandbags', -10, -176, 0); P('sandbags', 10, -199, 0); P('generator', 18, -212, 0); P('barrel_explosive', -22, -186, 0); P('barrel', 20, -208, 0);
P('pallet', -24, -196, 0.3); P('crate', -24.2, -196.2, 0.2);
// helipad edge
P('barrier', -48, -192, 1.57); P('crate', -48, -202, 0.4);
// main road chicanes, east yard (containers, stores), magazines, security block
P('barrier', 16.6, -50, 0); P('barrier', 21.4, -56, 0); P('barrier', 16.6, -102, 0); P('barrier', 21.4, -108, 0);
P('container', 80, -76, 0); P('container', 80, -80.6, 0.03); P('container', 92, -84, 1.57); P('container', 84, -92, 0.1);
P('crate', 66, -70, 0.3); P('crate', 66.9, -71.2, 0.8); P('pallet', 70, -88, 0.2); P('barrel', 62, -94, 0); P('barrel', 62.8, -94.6, 0.5);
P('sandbags', 30.5, -70, 1.57); P('sandbags', 31, -94, 1.57); P('crate', 34, -120, 0.2); P('generator', 60, -118, 0);
P('crate', -74, -30, 0.2); P('crate', -74, -48, 0.5); P('pallet', -73, -56, 0.1); P('barrel_explosive', -74.5, -39.5, 0); P('sandbags', -70, -43, 1.57);

// ------------------------------------------------------------------ light fixtures: fake ground pools under every lamp
const pool = (x, z, color, r, k = 0.35, y = 6) => ({ pos: { x, y, z }, color, size: 0.02, pool: r, poolStrength: k });
const glows = [
  ...[[14.5, -30], [23.5, -62], [14.5, -96], [23.5, -128]].map(([x, z]) => pool(x, z, 0xffa95a, 9)),
  ...TOWERS.map(([x, z]) => pool(x, z - 5, 0xe6eeff, 10, 0.28)), pool(-36, -46, 0xffb066, 12, 0.38),
  ...[-82, -73.5, -65, -56.5, -48].flatMap((x) => [-88, -101, -114].map((z) => pool(x, z, 0xfff1de, 6.5, 0.26))), // hangar high bays
  ...[-104.5, -111, -117.5].flatMap((z) => [-20, -8, 3].map((x) => pool(x, z, 0xbfe0ff, 5, 0.3))), // server core
  ...[-138, -147, -156].flatMap((z) => [41, 52, 63].map((x) => pool(x, z, 0xffe9cf, 6, 0.28))), // launch control
  ...PAD_MASTS.map(([x, z]) => pool(x * 0.86, z + (z > -189 ? -3 : 3), 0xe8efff, 12, 0.3)),
  ...HUTS.flatMap((h) => [pool(h.x - h.len / 2 - 2, h.z, 0xffd9a8, 3.5, 0.45), pool(h.x + h.len / 2 + 2, h.z, 0xffd9a8, 3.5, 0.45)]),
  pool(47, -95.5, 0xffd9a8, 4.5, 0.45), ...IGLOOS.map((g) => pool(g.x + g.len / 2 + 3, g.z, 0xffb066, 4, 0.4)), pool(50, -82, 0xffa95a, 11, 0.3),
];

// ------------------------------------------------------------------ level def
export default {
  id: 'facility',
  name: 'Site Meridian',
  timeOfDay: 'dawn',
  bounds: { min: { x: -104, y: -6, z: -222 }, max: { x: 100, y: 60, z: 14 } },
  ground: { material: 'grass', outer: 'grass' },
  glows,
  markers,
  blocks,
  props,
  colliders,
  interactables: [
    { id: 'perimeter_cut', marker: 'perimeter_cut', kind: 'plant', duration: 2, prompt: 'Cut the fence' },
    { id: 'core_override', marker: 'core_override', kind: 'hack', duration: 5, prompt: 'Override the core' },
    { id: 'launch_abort', marker: 'launch_abort', kind: 'hack', duration: 6, prompt: 'Abort the launch' },
    { id: 'silo_charge', marker: 'silo_charge', kind: 'plant', duration: 4, prompt: 'Plant the charge' },
  ],
  pickups: [
    { kind: 'ammo', marker: 'motor_pool', offset: { x: 4, y: 0, z: -8 } },
    { kind: 'health', marker: 'motor_pool', offset: { x: -26, y: 0, z: -30 } },
    { kind: 'grenades', marker: 'hangar', offset: { x: 12, y: 0, z: -18 } },
    { kind: 'armor', marker: 'hangar', offset: { x: -18, y: 0, z: -30 } },
    { kind: 'ammo', marker: 'server_core', offset: { x: 14, y: 0, z: 6 } },
    { kind: 'health', marker: 'launch_control', offset: { x: 6, y: 0, z: 10 } },
    { kind: 'ammo', marker: 'launch_abort', offset: { x: -10, y: 0, z: 6 } },
    { kind: 'grenades', marker: 'silo', offset: { x: 8, y: 0, z: -4 } },
    { kind: 'health', marker: 'silo', offset: { x: -38, y: 0, z: -20 } },
    { kind: 'ammo', marker: 'silo', offset: { x: -2, y: 0, z: -38 } },
  ],
  lights: [
    { pos: { x: -65, y: 11, z: -100 }, color: 0xfff1de, intensity: 90, distance: 46, castShadow: true, priority: 9 }, // hangar high bays
    { pos: { x: -10, y: 4.2, z: -111 }, color: 0xbfe0ff, intensity: 55, distance: 30, priority: 9 }, // server core
    { pos: { x: 50, y: 3.4, z: -147 }, color: 0xffe9cf, intensity: 50, distance: 32, priority: 9 }, // launch control ceiling
    { pos: { x: 0, y: 1.2, z: -186 }, color: 0xff7a2a, intensity: 40, distance: 18, priority: 8 }, // silo warning beacons
    { pos: { x: -16, y: 11, z: -206 }, color: 0xe8efff, intensity: 70, distance: 40, castShadow: true, priority: 7 }, // silo pad floodlight
    { pos: { x: -36, y: 7.5, z: -46 }, color: 0xffb066, intensity: 50, distance: 32, priority: 7 }, // motor pool sodium
    { pos: { x: 66, y: 3.2, z: -150 }, color: 0xff3a2e, intensity: 26, distance: 20, priority: 6 }, // launch alarm by the abort console
    { pos: { x: -48, y: 8.4, z: -17 }, color: 0xe6eeff, intensity: 70, distance: 34, castShadow: true, priority: 5 }, // tower floodlight
    { pos: { x: 48, y: 6, z: -49 }, color: 0xffd9a8, intensity: 40, distance: 28, priority: 5 }, // barracks yard
    { pos: { x: 34, y: 8.4, z: -17 }, color: 0xe6eeff, intensity: 60, distance: 32, priority: 4 },
    { pos: { x: 26, y: 3.2, z: -14.5 }, color: 0xffd9a8, intensity: 14, distance: 12, priority: 2 }, // gatehouse
    { pos: { x: 70, y: 2.6, z: -152 }, color: 0x86d4ff, intensity: 10, distance: 10, priority: 1 }, // screen wall spill
  ],
  decorate,
};

// ================================================================== VIEW ONLY
function decorate(ctx, group) {
  const THREE = ctx.THREE;
  if (!THREE) return;
  const r = rng(808);
  const add = (m) => { if (m) group.add(m); return m; };
  const std = (o) => new THREE.MeshStandardMaterial(o);
  const offset = (m, f = -1) => { const c = m.clone(); c.polygonOffset = true; c.polygonOffsetFactor = f; c.polygonOffsetUnits = f; return c; };

  const mConcrete = libMat(ctx, 'concrete'), mDark = libMat(ctx, 'concrete_dark'), mMetal = libMat(ctx, 'metal'), mPainted = libMat(ctx, 'metal_painted');
  const mCorr = libMat(ctx, 'corrugated'), mRust = libMat(ctx, 'rust'), mCamo = libMat(ctx, 'camo'), mTarp = libMat(ctx, 'tarp');
  const mAsphalt = offset(libMat(ctx, 'asphalt'), -2), mApron = offset(libMat(ctx, 'concrete'), -1), mGravel = offset(libMat(ctx, 'sand'), -1);
  const mYellow = std({ color: 0xc9a12a, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  const mWhite = std({ color: 0xd8d4c8, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  const mOlive = std({ color: 0x4a4f36, roughness: 0.7, metalness: 0.25 });
  const mRubber = std({ color: 0x141414, roughness: 0.9 });
  const mRed = std({ color: 0x8e2a1f, roughness: 0.55, metalness: 0.4 });
  const mMissile = std({ color: 0xd9d6cc, roughness: 0.45, metalness: 0.3 });
  const mBlack = std({ color: 0x1a1a1a, roughness: 0.6 });
  const mLamp = glowMat(THREE, 0xf2f6ff, 3), mAmber = glowMat(THREE, 0xff8a2a, 0), mRedGlow = glowMat(THREE, 0xff2a1a, 2.4);
  const mScreen = glowMat(THREE, 0x58c8ff, 1.3), mScreenRed = glowMat(THREE, 0xff4a3a, 1.6), mGreen = glowMat(THREE, 0x6dff9a, 2);
  const mWindow = std({ color: 0x0e1114, emissive: 0xffd9a8, emissiveIntensity: 0.8, roughness: 0.1, metalness: 0.5 });

  // ---------------- ground: roads, aprons, sterile strip, markings
  const asph$ = new Batch(), apron$ = new Batch(), grav$ = new Batch(), yel$ = new Batch(), wht$ = new Batch();
  const U = (sx, sz) => [0, 0, sx / 4, sz / 4];
  asph$.flat(19, -86, 10, 172, 0, 0.03, U(10, 172)); // main road, gate to silo
  asph$.flat(-35, -74, 108, 8, 0, 0.03, U(108, 8)); // cross road to the hangar apron
  asph$.flat(46, -21, 108, 7, 0, 0.03, U(108, 7)); asph$.flat(-50, -21, 92, 7, 0, 0.03, U(92, 7)); // perimeter patrol road
  asph$.flat(19, 8, 10, 14, 0, 0.03, U(10, 14)); // approach road outside the gate
  apron$.flat(-30, -47, 64, 42, 0, 0.02, U(64, 42)); // motor pool
  apron$.flat(-65, -101, 50, 50, 0, 0.02, U(50, 50)); apron$.flat(-65, -68, 44, 12, 0, 0.02, U(44, 12)); // hangar floor + apron
  apron$.flat(0, -189, 62, 48, 0, 0.02, U(62, 48)); // silo pad
  apron$.flat(54, -147, 44, 34, 0, 0.02, U(44, 34)); apron$.flat(-9, -111, 36, 28, 0, 0.02, U(36, 28));
  grav$.flat(-2, -10, 204, 8, 0, 0.015, U(204, 8)); // sterile zone gravel between fences
  for (let z = -10; z > -170; z -= 8) yel$.flat(19, z, 0.18, 4); // centre line dashes
  wht$.flat(14.3, -86, 0.15, 172); wht$.flat(23.7, -86, 0.15, 172);
  for (let x = -86; x < 16; x += 8) yel$.flat(x, -74, 4, 0.18);
  for (let x = -60; x <= 0; x += 8.5) wht$.flat(x, -44, 0.15, 14); // parking bays
  // silo pad hazard ring and helipad H
  const ring = new THREE.RingGeometry(SILO.r + 0.1, SILO.r + 1.2, 48, 1);
  for (let i = 0; i < 24; i++) { const g = new THREE.RingGeometry(SILO.r + 0.1, SILO.r + 1.2, 2, 1, (i / 24) * Math.PI * 2, Math.PI / 24); (i % 2 ? yel$ : apron$).geo(g, mat4(THREE, SILO.x, 0.045, SILO.z, -Math.PI / 2, 0, 0)); }
  ring.dispose();
  wht$.flat(-60, -196, 15, 0.4, 0, 0.22); wht$.flat(-60, -196, 0.4, 15, 0, 0.22);
  wht$.flat(-63.5, -196, 1.0, 7, 0, 0.225); wht$.flat(-56.5, -196, 1.0, 7, 0, 0.225); wht$.flat(-60, -196, 7, 1.0, 0, 0.225);
  add(asph$.mesh(THREE, mAsphalt, { cast: false, name: 'roads' }));
  add(apron$.mesh(THREE, mApron, { cast: false, name: 'aprons' }));
  add(grav$.mesh(THREE, mGravel, { cast: false, name: 'sterile_zone' }));
  add(yel$.mesh(THREE, mYellow, { cast: false })); add(wht$.mesh(THREE, mWhite, { cast: false }));

  // ---------------- double fence: posts, chain-link, outriggers, cut panels
  let linkTex = null;
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
    g.strokeStyle = '#c8ccd0'; g.lineWidth = 3;
    g.beginPath(); g.moveTo(0, 32); g.lineTo(32, 0); g.lineTo(64, 32); g.lineTo(32, 64); g.closePath(); g.stroke();
    linkTex = new THREE.CanvasTexture(c); linkTex.wrapS = linkTex.wrapT = THREE.RepeatWrapping; linkTex.colorSpace = THREE.SRGBColorSpace;
  }
  const mLink = std({ color: 0x9aa0a6, map: linkTex, alphaTest: 0.35, transparent: false, side: THREE.DoubleSide, metalness: 0.6, roughness: 0.5 });
  const link$ = new Batch(), post$ = new Batch(), cut$ = [new Batch(), new Batch()];
  for (const fz of [-6, -14]) {
    for (const [a, b] of [[-104, CUT[0]], [CUT[1], 14], [24, 100]]) link$.panel((a + b) / 2, 1.55, fz, b - a, 2.9, 0, [0, 0, (b - a) / 0.45, 2.9 / 0.45]);
    for (let x = -104; x <= 100; x += 3) { post$.box(x, 1.65, fz, 0.08, 3.3, 0.08); post$.box(x, 3.4, fz + (fz === -6 ? 0.25 : -0.25), 0.05, 0.6, 0.05, { rotY: 0 }); }
    for (const dy of [3.3, 3.5, 3.7]) post$.box(-2, dy, fz + (fz === -6 ? 0.3 : -0.3) * (dy - 3.1) / 0.6, 204, 0.025, 0.025);
    post$.box(-2, 3.0, fz, 204, 0.06, 0.06);
  }
  // main gate (closed sliding panels) and gatehouse details
  for (const fz of [-6, -14]) { link$.panel(19, 1.55, fz, 10, 2.9, 0, [0, 0, 10 / 0.45, 2.9 / 0.45]); post$.box(19, 0.15, fz, 10, 0.12, 0.12); post$.box(19, 2.95, fz, 10, 0.12, 0.12); post$.box(14, 1.6, fz, 0.25, 3.2, 0.25); post$.box(24, 1.6, fz, 0.25, 3.2, 0.25); }
  add(link$.mesh(THREE, mLink, { cast: true, name: 'fence_link' }));
  add(post$.mesh(THREE, mMetal, { name: 'fence_posts' }));
  const cutPanels = [];
  [-6, -14].forEach((fz, k) => {
    const pb = new Batch();
    pb.panel(0, 1.45, 0, CUT[1] - CUT[0], 2.9, 0, [0, 0, 3 / 0.45, 2.9 / 0.45]);
    const pm = new THREE.Mesh(pb.build(THREE), mLink); pm.castShadow = true;
    pm.position.set((CUT[0] + CUT[1]) / 2, 0.1, fz); add(pm); cutPanels.push(pm); void cut$[k];
  });
  cutPanels[0].onBeforeRender = () => {
    const done = (ctx.state?.interactables || []).some((i) => i.id === 'perimeter_cut' && i.done);
    for (const [i, pm] of cutPanels.entries()) {
      const target = done ? (i === 0 ? 1.45 : -1.45) : 0; // peeled back and pinned open
      pm.rotation.x += (target - pm.rotation.x) * 0.06;
      pm.rotation.y = done ? 0.18 : 0;
    }
  };
  const gh$ = new Batch(); gh$.box(25.95, 1.6, -17.75, 0.06, 1.0, 2.6); gh$.box(28.2, 1.6, -15.45, 2.8, 1.0, 0.06); add(gh$.mesh(THREE, mWindow, { cast: false }));
  const ghRoof = new Batch(); ghRoof.box(28.25, 3.05, -17.75, 5.2, 0.3, 5.2); add(ghRoof.mesh(THREE, mPainted));
  // boom barrier arm across the road, painted red and white
  const boom$ = new Batch(); for (let i = 0; i < 9; i++) boom$.box(15 + i * 0.95, 1.05, -16, 0.95, 0.12, 0.12); const boomW = new Batch(); for (let i = 0; i < 9; i += 2) boomW.box(15 + i * 0.95, 1.05, -16.0, 0.96, 0.13, 0.13);
  add(boom$.mesh(THREE, mRed)); add(boomW.mesh(THREE, mWhite));

  // ---------------- watchtowers with floodlights
  const tw$ = new Batch(), twCab$ = new Batch(), flood$ = new Batch();
  for (const [x, z] of TOWERS) {
    for (const [dx, dz] of [[-1.4, -1.4], [1.4, -1.4], [-1.4, 1.4], [1.4, 1.4]]) tw$.box(x + dx, 3.4, z + dz, 0.22, 6.8, 0.22);
    for (const h of [1.6, 3.8]) { tw$.box(x, h, z - 1.4, 2.8, 0.08, 0.08); tw$.box(x, h, z + 1.4, 2.8, 0.08, 0.08); tw$.box(x - 1.4, h, z, 0.08, 0.08, 2.8); tw$.box(x + 1.4, h, z, 0.08, 0.08, 2.8); }
    twCab$.box(x, 6.9, z, 3.6, 0.2, 3.6); twCab$.box(x, 7.6, z - 1.75, 3.6, 1.2, 0.1); twCab$.box(x - 1.75, 7.6, z, 0.1, 1.2, 3.6); twCab$.box(x + 1.75, 7.6, z, 0.1, 1.2, 3.6);
    twCab$.box(x, 9.25, z, 4.2, 0.2, 4.2);
    for (const k of [-0.7, 0.7]) flood$.box(x + k, 9.0, z + 1.85, 0.5, 0.4, 0.12);
  }
  add(tw$.mesh(THREE, mMetal, { name: 'watchtowers' })); add(twCab$.mesh(THREE, mPainted)); add(flood$.mesh(THREE, mLamp, { cast: false }));

  // ---------------- radar masts (lattice) with rotating dishes
  const mast$ = new Batch();
  for (const [x, z, h] of MASTS) {
    const legs = [[-1.5, -1.5], [1.5, -1.5], [1.5, 1.5], [-1.5, 1.5]];
    for (const [dx, dz] of legs) mast$.geo(new THREE.CylinderGeometry(0.08, 0.14, h, 6), mat4(THREE, x + dx * 0.55, h / 2, z + dz * 0.55, 0, 0, 0, 1, 1, 1));
    for (let y = 2; y < h; y += 3) for (let k = 0; k < 4; k++) mast$.box(x, y, z, 0.05, 0.05, 2.0, { rotY: k * Math.PI / 2 + Math.PI / 4 });
    mast$.box(x, h, z, 3, 0.25, 3);
  }
  add(mast$.mesh(THREE, mPainted, { name: 'radar_masts' }));
  const mDish = mMetal.clone(); mDish.side = THREE.DoubleSide;
  const dishGeo = new THREE.SphereGeometry(3.2, 28, 10, 0, Math.PI * 2, 0, Math.PI * 0.28); dishGeo.rotateX(Math.PI / 2); dishGeo.translate(0, 0, 2.6);
  const dishes = MASTS.map(([x, z, h], i) => { const d = new THREE.Group(); const m = new THREE.Mesh(dishGeo, mDish); m.castShadow = true; d.add(m); const arm = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 2.6), mPainted); arm.position.z = 1.2; d.add(arm); d.position.set(x, h + 1.2, z); d.rotation.y = i * 2; add(d); return d; });
  const beacon$ = new Batch(); for (const [x, z, h] of MASTS) beacon$.box(x, h + 0.5, z, 0.4, 0.4, 0.4);
  const bc = add(beacon$.mesh(THREE, mRedGlow, { cast: false }));
  if (bc) bc.onBeforeRender = () => { const t = performance.now() / 1000; dishes.forEach((d, i) => { d.rotation.y = t * (0.6 + i * 0.15) + i * 2; }); mRedGlow.emissiveIntensity = (t % 1.4) < 0.2 ? 4 : 0.4; };

  // ---------------- motor pool: trucks, fuel bowser, shed
  const body$ = new Batch(), tarp$ = new Batch(), wheel$ = new Batch(), glass$ = new Batch(), tank$ = new Batch();
  const wheel = new THREE.CylinderGeometry(0.55, 0.55, 0.4, 22);
  const L = (t, lx, lz) => [t.x + lx * Math.cos(t.yaw) + lz * Math.sin(t.yaw), t.z - lx * Math.sin(t.yaw) + lz * Math.cos(t.yaw)];
  const truck = (t, bowser) => {
    const [cx, cz] = L(t, 0, -2.9); // cab at the front (-Z local)
    body$.rbox(THREE, cx, 1.75, cz, 2.45, 1.7, 2.2, { r: 0.32, rotY: t.yaw });
    glass$.box(...(() => { const [gx, gz] = L(t, 0, -4.0); return [gx, 2.05, gz]; })(), 2.2, 0.7, 0.06, { rotY: t.yaw });
    const [bx, bz] = L(t, 0, -4.15); body$.rbox(THREE, bx, 1.0, bz, 2.4, 0.5, 0.3, { r: 0.12, rotY: t.yaw }); // bumper and grille
    for (const lx of [-0.85, 0.85]) { const [hx, hz] = L(t, lx, -4.02); glass$.geo(new THREE.SphereGeometry(0.16, 12, 8), mat4(THREE, hx, 1.45, hz)); } // round headlamps
    const [fx, fz] = L(t, 0, 0.9); body$.box(fx, 1.05, fz, 2.45, 0.3, 5.9, { rotY: t.yaw }); // chassis bed
    if (bowser) {
      const [tx, tz] = L(t, 0, 1.0);
      tank$.geo(new THREE.CylinderGeometry(1.15, 1.15, 5.6, 20), mat4(THREE, tx, 2.35, tz, Math.PI / 2, t.yaw, 0));
    } else {
      const [px, pz] = L(t, 0, 1.0);
      body$.box(px, 1.6, pz, 2.45, 0.8, 5.6, { rotY: t.yaw });
      tarp$.box(px, 2.55, pz, 2.5, 1.1, 5.6, { rotY: t.yaw });
      tarp$.geo(new THREE.CylinderGeometry(1.25, 1.25, 5.6, 12, 1, false, -Math.PI / 2, Math.PI), mat4(THREE, px, 3.1, pz, Math.PI / 2, t.yaw, 0, 1, 1, 0.35));
    }
    for (const lz of [-2.9, 1.0, 2.6]) for (const lx of [-1.15, 1.15]) { const [wx, wz] = L(t, lx, lz); wheel$.geo(wheel, mat4(THREE, wx, 0.55, wz, 0, t.yaw, Math.PI / 2)); }
  };
  TRUCKS.forEach((t) => truck(t, false)); truck(BOWSER, true);
  add(body$.mesh(THREE, mOlive, { name: 'trucks' })); add(tarp$.mesh(THREE, mTarp, { name: 'truck_tarps' }));
  add(wheel$.mesh(THREE, mRubber)); add(glass$.mesh(THREE, std({ color: 0x1a2228, roughness: 0.1, metalness: 0.8 }), { cast: false }));
  add(tank$.mesh(THREE, std({ color: 0x5d6247, roughness: 0.5, metalness: 0.4 }), { name: 'fuel_bowser' }));
  const shed$ = new Batch();
  for (const x of [-59.8, -51, -42.2]) shed$.box(x, 2.6, -58.2, 0.3, 5.2, 0.3);
  shed$.box(-51, 5.35, -62.2, 18.6, 0.3, 9.2);
  for (const x of [-60.2, -41.8]) shed$.box(x, 2.6, -62.2, 0.2, 5.2, 8.0);
  add(shed$.mesh(THREE, mCorr, { name: 'shed' }));
  const sodium$ = new Batch(); sodium$.box(-36, 4, -46, 0.25, 8, 0.25); add(sodium$.mesh(THREE, mPainted));
  const sl$ = new Batch(); sl$.box(-36, 8.0, -46, 0.9, 0.25, 0.5); add(sl$.mesh(THREE, glowMat(THREE, 0xffb066, 3), { cast: false }));

  // ---------------- hangar 2: barrel roof, gable ends, doors, aircraft
  const RAD = 48.1, CY = 13 + 7 - RAD, HALF = Math.asin(25 / RAD);
  const roofGeo = new THREE.CylinderGeometry(RAD, RAD, 50, 32, 1, true, Math.PI - HALF, HALF * 2);
  const roof = new THREE.Mesh(roofGeo, mCorr.clone()); roof.material.side = THREE.DoubleSide;
  roof.rotation.x = Math.PI / 2; roof.position.set(-65, CY, -101); roof.castShadow = roof.receiveShadow = true; add(roof);
  const gable = new THREE.Shape(); gable.moveTo(-25, 0);
  for (let i = 0; i <= 24; i++) { const x = -25 + (50 * i) / 24; gable.lineTo(x, CY + Math.sqrt(RAD * RAD - x * x) - 13); }
  gable.lineTo(25, 0); gable.lineTo(-25, 0);
  const gGeo = new THREE.ShapeGeometry(gable);
  for (const z of [-76, -126]) { const g = new THREE.Mesh(gGeo, roof.material); g.position.set(-65, 13, z); g.castShadow = true; add(g); }
  const hang$ = new Batch();
  hang$.box(-65, 12, -76, 36, 2.0, 0.8); // door header beam
  for (const [x, z] of [[-86.5, -75.2], [-86.5, -74.2], [-43.5, -75.2], [-43.5, -74.2]]) hang$.box(x, 6, z, 7.2, 12, 0.25); // slid-open door leaves
  for (let x = -88; x <= -42; x += 6) hang$.box(x, 13.2, -101, 0.3, 0.4, 50); // roof purlins seen from inside
  add(hang$.mesh(THREE, mCorr, { name: 'hangar_doors' }));
  const hl$ = new Batch(); for (let x = -82; x <= -48; x += 8.5) for (const z of [-88, -101, -114]) hl$.box(x, 12.6, z, 1.2, 0.2, 1.2, { skipBottom: false }); add(hl$.mesh(THREE, mLamp, { cast: false, name: 'high_bays' }));
  // transport aircraft (high wing, T-tail), nose toward the doors
  const ac$ = new Batch(), acDark$ = new Batch();
  ac$.geo(new THREE.CylinderGeometry(2.4, 2.4, 24, 24), mat4(THREE, -65, 3.4, -100, Math.PI / 2, 0, 0));
  ac$.geo(new THREE.SphereGeometry(2.4, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), mat4(THREE, -65, 3.4, -88, -Math.PI / 2, 0, 0, 1, 1.6, 1));
  ac$.geo(new THREE.CylinderGeometry(2.4, 0.7, 9, 24), mat4(THREE, -65, 4.4, -116.4, Math.PI / 2 + 0.12, 0, 0));
  ac$.box(-65, 5.95, -99, 38, 0.35, 5.2); // wing
  ac$.box(-65, 9.0, -119.5, 0.35, 7, 4.2, { rotY: 0 }); // fin
  ac$.box(-65, 12.4, -120.4, 12, 0.3, 3.0); // tailplane
  for (const x of [-79, -72, -58, -51]) acDark$.geo(new THREE.CylinderGeometry(0.75, 0.85, 3.6, 20), mat4(THREE, x, 5.1, -97.6, Math.PI / 2, 0, 0));
  for (const [x, z] of [[-73, -98], [-57, -98], [-65, -86.5]]) { acDark$.box(x, 1.3, z, 0.3, 2.6, 0.3); acDark$.geo(new THREE.CylinderGeometry(0.6, 0.6, 0.5, 14), mat4(THREE, x, 0.6, z, 0, 0, Math.PI / 2)); }
  add(ac$.mesh(THREE, std({ color: 0x5c6152, roughness: 0.6, metalness: 0.35 }), { name: 'aircraft' }));
  add(acDark$.mesh(THREE, mBlack, { name: 'aircraft_engines' }));

  // ---------------- server core: rack LEDs, core cylinder, ceiling trays
  const led$ = new Batch(), ledG$ = new Batch(), tray$ = new Batch();
  for (const z of [-102.5, -106.5, -115.5, -119.5]) for (const [x0, x1] of [[-22, -12], [-9, 2]]) for (const side of [-0.47, 0.47]) for (let x = x0 + 0.3; x < x1; x += 0.5) for (let y = 0.4; y < 2.1; y += 0.35) {
    const v = r(); if (v < 0.25) (v < 0.04 ? led$ : ledG$).box(x, y, z + side, 0.05, 0.03, 0.01);
  }
  for (const z of [-102.5, -106.5, -115.5, -119.5]) tray$.box(-10, 3.2, z, 34, 0.1, 0.5);
  add(led$.mesh(THREE, mScreenRed, { cast: false })); add(ledG$.mesh(THREE, mGreen, { cast: false })); add(tray$.mesh(THREE, mMetal, { name: 'cable_trays' }));
  const core = new THREE.Mesh(new THREE.CylinderGeometry(1.7, 1.7, 4.8, 24, 1, true), std({ color: 0x9cc8e8, roughness: 0.05, metalness: 0.9, transparent: true, opacity: 0.3, depthWrite: false }));
  core.position.set(3, 2.4, -111); add(core);
  const coreIn = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 0.9, 4.6, 12), glowMat(THREE, 0x4aa8ff, 1.6)); coreIn.position.set(3, 2.3, -111); add(coreIn);
  const cs$ = new Batch(); cs$.box(-2.1, 1.3, -111, 0.05, 0.5, 1.4); cs$.box(-2.1, 1.3, -109.6, 0.05, 0.4, 0.8, { rotY: 0.4 }); add(cs$.mesh(THREE, mScreen, { cast: false }));

  // ---------------- launch control: blast door, berm, consoles, screen wall
  const signs = signAtlas(THREE, [
    { text: 'LC-1', color: '#e8e2d0', bg: '#2a2c2e' },
    { text: 'HANGAR 2', color: '#1b1b1b', bg: '#c9a12a' },
    { text: 'RESTRICTED AREA  -  USE OF DEADLY FORCE AUTHORISED', color: '#e8e2d0', bg: '#8e2a1f', font: '700 46px "Barlow Condensed", "Arial Narrow", Arial, sans-serif' },
    { text: 'SITE MERIDIAN', color: '#e8e2d0', bg: '#1d2024' },
    { text: 'CORE 01', color: '#e8e2d0', bg: '#2a2c2e' },
    { text: 'T-MINUS  HOLD', color: '#ff5a46', bg: '#080808' },
    { text: 'BARRACKS', color: '#e8e2d0', bg: '#2a2c2e' },
    { text: 'SECURITY CONTROL', color: '#e8e2d0', bg: '#1d2024' },
    { text: 'FUEL  -  NO NAKED LIGHTS', color: '#1b1b1b', bg: '#c9a12a' },
    { text: 'MAGAZINE', color: '#e8e2d0', bg: '#8e2a1f' },
  ]);
  if (signs) {
    const s$ = new Batch();
    s$.panel(54, 3.3, -131.4, 6, 0.9, Math.PI, signs.rect(0)); s$.panel(31.2, 3.4, -147, 4, 0.6, -Math.PI / 2, signs.rect(0));
    s$.panel(-65, 14.5, -75.5, 10, 1.8, 0, signs.rect(1));
    s$.panel(-26, 2.6, -6.2, 7, 0.55, 0, signs.rect(2)); s$.panel(52, 2.6, -6.2, 7, 0.55, 0, signs.rect(2));
    s$.panel(19, 4.3, -5.8, 8, 0.8, 0, signs.rect(3));
    s$.panel(-26.4, 3.4, -106, 2.8, 0.5, -Math.PI / 2, signs.rect(4));
    s$.panel(73.4, 3.0, -147, 5, 0.5, -Math.PI / 2, signs.rect(5));
    for (const h of HUTS) s$.panel(h.x - h.len / 2 - 0.1, 3.6, h.z, 3.4, 0.5, -Math.PI / 2, signs.rect(6));
    s$.panel(47, 4.3, -97.92, 7, 0.6, 0, signs.rect(7));
    s$.panel(71.74, 0.5, -41, 5.2, 0.5, -Math.PI / 2, signs.rect(8)); s$.panel(71.74, 0.5, -57, 5.2, 0.5, -Math.PI / 2, signs.rect(8));
    for (const g of IGLOOS) s$.panel(g.x + g.len / 2 + 0.76, g.r - 0.1, g.z, 3.2, 0.5, Math.PI / 2, signs.rect(9));
    const sm = new THREE.MeshStandardMaterial({ map: signs.texture, transparent: true, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    add(s$.mesh(THREE, sm, { cast: false, name: 'stencils' }));
  }
  const bd = new Batch(); bd.box(0, 0, 0, 0.6, 3.6, 4.2); const bdm = new THREE.Mesh(bd.build(THREE), mDark);
  bdm.position.set(31.6, 1.8, -142.6); bdm.rotation.y = 1.2; bdm.castShadow = true; add(bdm); // blast door swung open
  // earth berm around the bunker (view-only skirt)
  const berm = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 4, 1, true), libMat(ctx, 'grass'));
  berm.geometry = new THREE.BoxGeometry(1, 1, 1);
  const bermB = new Batch();
  for (const [cx, cz, sx, sz] of [[54, -130.4, 41, 2.2], [54, -163.6, 41, 2.2], [75.6, -147, 2.2, 33]]) bermB.rbox(THREE, cx, 1.4, cz, sx, 4.8, sz, { r: 1.0, seg: 3 });
  bermB.box(54, 5.2, -147, 41.5, 0.6, 32); // turf roof
  add(bermB.mesh(THREE, libMat(ctx, 'grass'), { name: 'berm' }));
  const scr$ = new Batch(), scrR$ = new Batch();
  for (let z = -136; z > -159; z -= 3.6) scr$.box(73.3, 2.0, z, 0.06, 1.6, 3.2);
  for (const z of [-141.2, -152.8]) for (let x = 44; x < 63; x += 1.5) if (Math.abs(x - 53) > 1.4) (r() < 0.2 ? scrR$ : scr$).box(x, 1.25, z + (z > -147 ? -0.3 : 0.3), 0.6, 0.38, 0.04, { rotY: 0 });
  scrR$.box(66, 1.35, -152, 0.04, 0.5, 1.8);
  add(scr$.mesh(THREE, mScreen, { cast: false, name: 'screen_wall' }));
  const sr = add(scrR$.mesh(THREE, mScreenRed, { cast: false }));
  if (sr) sr.onBeforeRender = () => { mScreenRed.emissiveIntensity = (performance.now() % 1000) < 500 ? 2.2 : 0.6; };
  const beacon = new Batch(); for (const [x, z] of [[34.8, -143], [34.8, -151]]) beacon.box(x, 3.3, z, 0.3, 0.3, 0.3); add(beacon.mesh(THREE, mAmber, { cast: false }));

  // ---------------- silo LC-1: shaft below grade, missile, doors, gantry, catwalk
  const pit = makePit(ctx, group, { shape: 'circle', x: SILO.x, z: SILO.z, radius: SILO.r, depth: 36, wallMat: mDark, floorMat: mBlack });
  const under$ = new Batch(), underRed$ = new Batch(), missile$ = new Batch(), stripe$ = new Batch();
  for (let y = -3; y > -34; y -= 4) under$.geo(new THREE.TorusGeometry(SILO.r - 0.15, 0.12, 6, 48), mat4(THREE, SILO.x, y, SILO.z, Math.PI / 2, 0, 0));
  for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2 + Math.PI / 4; under$.box(SILO.x + Math.sin(a) * 4.6, -9, SILO.z + Math.cos(a) * 4.6, 4.2, 0.3, 0.9, { rotY: a + Math.PI / 2 }); }
  for (let y = -2; y > -34; y -= 6) for (let k = 0; k < 6; k++) { const a = k * Math.PI / 3; underRed$.box(SILO.x + Math.sin(a) * 7.0, y, SILO.z + Math.cos(a) * 7.0, 0.3, 0.12, 0.3); }
  missile$.geo(new THREE.CylinderGeometry(1.35, 1.35, 24, 24), mat4(THREE, SILO.x, -18.5, SILO.z));
  missile$.geo(new THREE.ConeGeometry(1.35, 5.2, 24), mat4(THREE, SILO.x, -3.9, SILO.z));
  for (const y of [-8, -26]) stripe$.geo(new THREE.CylinderGeometry(1.37, 1.37, 1.6, 24), mat4(THREE, SILO.x, y, SILO.z));
  for (const k of [0, 1, 2, 3]) stripe$.box(SILO.x + Math.sin(k * Math.PI / 2) * 1.6, -29, SILO.z + Math.cos(k * Math.PI / 2) * 1.6, 0.12, 3, 1.4, { rotY: k * Math.PI / 2 + Math.PI / 2 });
  pit.addUnder(under$.mesh(THREE, mMetal, { cast: false })); pit.addUnder(underRed$.mesh(THREE, glowMat(THREE, 0xff3a1a, 3), { cast: false }));
  pit.addUnder(missile$.mesh(THREE, mMissile, { cast: false })); pit.addUnder(stripe$.mesh(THREE, mBlack, { cast: false }));
  // door coaming and open blast doors (hinged at x = +-7.5, leaning out)
  const door$ = new Batch(), rail$ = new Batch(), gan$ = new Batch(), deck$ = new Batch();
  door$.box(SILO.x, 0.25, SILO.z - 8.1, 17, 0.5, 1.0); door$.box(SILO.x, 0.25, SILO.z + 8.1, 17, 0.5, 1.0);
  for (const s of [1, -1]) door$.geo(new THREE.BoxGeometry(7.5, 1.0, 15.2), mat4(THREE, SILO.x + s * (7.5 + 0.65) + s * 0.5, 3.69, SILO.z, 0, 0, s > 0 ? deg(80) : deg(100)));
  add(door$.mesh(THREE, mConcrete, { name: 'blast_doors' }));
  // rim railing and catwalk railing
  for (let i = 0; i < 48; i++) { const a = (i / 48) * Math.PI * 2, x = SILO.x + Math.sin(a) * 7.7, z = SILO.z + Math.cos(a) * 7.7; if (z < SILO.z - 6 && Math.abs(x) < 1.4) continue; if (Math.abs(x) > 7.1) continue; rail$.box(x, 0.55, z, 0.06, 1.1, 0.06); rail$.box(x, 1.08, z, 1.05, 0.05, 0.05, { rotY: a + Math.PI / 2 }); }
  for (const x of [-0.95, 0.95]) { rail$.box(x, 1.08, SILO.z - 3.95, 0.05, 0.05, 7.5); rail$.box(x, 0.55, SILO.z - 3.95, 0.05, 0.05, 7.5); for (let z = SILO.z - 7.7; z <= SILO.z - 0.4; z += 1.5) rail$.box(x, 0.55, z, 0.05, 1.1, 0.05); }
  rail$.box(0, 1.08, SILO.z - 0.4, 1.95, 0.05, 0.05);
  deck$.box(0, -0.06, SILO.z - 4.0, 1.9, 0.12, 7.6); deck$.box(0, -0.5, SILO.z - 4.0, 0.3, 0.6, 7.6);
  add(rail$.mesh(THREE, std({ color: 0xc9a12a, roughness: 0.55, metalness: 0.3 }), { name: 'silo_railings' }));
  add(deck$.mesh(THREE, mMetal, { name: 'catwalk' }));
  // service gantry tower north of the shaft
  for (const [x, z] of [[-2.6, -195.6], [2.6, -195.6], [-2.6, -200.6], [2.6, -200.6]]) gan$.box(x, 9, z, 0.35, 18, 0.35);
  for (let y = 1.5; y < 18; y += 3) { gan$.box(0, y, -195.6, 5.2, 0.12, 0.12); gan$.box(0, y, -200.6, 5.2, 0.12, 0.12); gan$.box(-2.6, y, -198.1, 0.12, 0.12, 5.0); gan$.box(2.6, y, -198.1, 0.12, 0.12, 5.0);
    gan$.box(0, y + 1.5, -195.6, 5.8, 0.08, 0.08, { rotY: 0 }); }
  for (const y of [6, 12, 18]) gan$.box(0, y, -198.1, 5.6, 0.2, 5.4);
  gan$.box(0, 12, -193.6, 1.4, 0.4, 5.6); // umbilical arm over the shaft
  gan$.box(0, 19.6, -198.1, 0.3, 3.2, 0.3); gan$.box(2.2, 21.1, -198.1, 6.0, 0.3, 0.3);
  add(gan$.mesh(THREE, mRed, { name: 'gantry' }));
  const warn$ = new Batch(); for (const [x, z] of [[-8.4, -178], [8.4, -194], [-3, -194.3], [3, -194.3]]) { warn$.box(x, 1.0, z, 0.35, 0.35, 0.35); }
  const wm = add(warn$.mesh(THREE, mAmber, { cast: false }));
  if (wm) wm.onBeforeRender = () => { mAmber.emissiveIntensity = Math.max(0, Math.sin(performance.now() * 0.009)) * 4; };
  // pad floodlight mast and helipad edge lights
  const mastL = new Batch(); mastL.box(-16, 5.5, -207.6, 0.3, 11, 0.3); mastL.box(-16, 11, -207.2, 2.2, 0.3, 0.6); add(mastL.mesh(THREE, mPainted));
  const padL = new Batch(); padL.box(-16, 10.8, -206.9, 1.9, 0.35, 0.12);
  for (let i = 0; i < 12; i++) { const a = (i / 12) * Math.PI * 2; padL.box(-60 + Math.sin(a) * 9.4, 0.3, -196 + Math.cos(a) * 9.4, 0.2, 0.15, 0.2); }
  add(padL.mesh(THREE, mLamp, { cast: false }));


  // ---------------- lived-in compound: worn ground, kerbs, yards, barracks, magazines, fuel farm, LOX, pipe rack
  const mGrass = libMat(ctx, 'grass'), mRock = libMat(ctx, 'rock');
  const mTankW = std({ color: 0xbab7ad, roughness: 0.5, metalness: 0.35 });
  const wUV = (g, k = 0.35) => { const p = g.attributes.position, uv = g.attributes.uv; for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) * k, p.getZ(i) * k); return g; };
  // worn dirt in organic blobs: the approach track, patrol verge, pad edges, scuffed ground outside the wire
  const worn = [];
  for (let z = 13.5; z > -5; z -= 1.5) worn.push([-10.5 + Math.sin(z * 0.5) * 0.8, z, 1.5 + r() * 0.9]);
  for (let x = -100; x < 96; x += 5 + r() * 4) if (x < 12 || x > 26) worn.push([x, -26.5 + r() * 2, 1.6 + r() * 1.6]);
  for (let i = 0; i < 26; i++) worn.push([-62 + r() * 64, r() < 0.5 ? -25.5 : -68.5, 1.5 + r() * 2.2]);
  for (const g of IGLOOS) for (let i = 0; i < 5; i++) worn.push([g.x + g.len / 2 + 2 + r() * 8, g.z - 3 + r() * 6, 1.5 + r() * 1.5]);
  for (let i = 0; i < 20; i++) worn.push([-31 + r() * 62, r() < 0.5 ? -164.5 : -213.5, 1.5 + r() * 2]);
  for (let i = 0; i < 34; i++) worn.push([-100 + r() * 196, r() * 13, 0.8 + r() * 1.8]);
  const wornMesh = puddles(THREE, worn, 99).mesh(THREE, offset(libMat(ctx, 'dirt'), -0.5), { cast: false, name: 'worn_ground' });
  if (wornMesh) { wUV(wornMesh.geometry); add(wornMesh); }
  // extra hardstanding: vehicle park, service road to the helipad, barracks path, yards
  const asph2$ = new Batch(), apron2$ = new Batch(), grav2$ = new Batch(), wht2$ = new Batch(), yel2$ = new Batch(), kerb$ = new Batch();
  asph2$.flat(50, -82, 34, 24, 0, 0.03, U(34, 24)); asph2$.flat(28.5, -82, 9, 7, 0, 0.03, U(9, 7));
  asph2$.flat(-36, -132, 6, 108, 0, 0.03, U(6, 108)); asph2$.flat(-42.5, -189, 15, 6, 0, 0.03, U(15, 6)); asph2$.flat(-32, -176, 4, 8, 0, 0.03, U(4, 8));
  apron2$.flat(48, -49, 30, 8, 0, 0.02, U(30, 8)); apron2$.flat(29, -49, 10, 3, 0, 0.02, U(10, 3)); apron2$.flat(84.8, -49, 25.6, 30, 0, 0.02, U(25.6, 30));
  apron2$.flat(47, -96, 22, 4, 0, 0.02, U(22, 4)); apron2$.flat(28, -147, 8, 6, 0, 0.02, U(8, 6));
  for (const g of IGLOOS) apron2$.flat(g.x + g.len / 2 + 4, g.z, 7, 6, 0, 0.02, U(7, 6));
  grav2$.flat(84, -84, 28, 26, 0, 0.015, U(28, 26)); grav2$.flat(-72, -44, 10, 44, 0, 0.015, U(10, 44));
  for (let x = 35.75; x < 56; x += 4.5) wht2$.flat(x, -78, 0.14, 6);
  wht2$.flat(19, -26, 9, 0.4); wht2$.flat(16.6, -69.2, 4.6, 0.4); wht2$.flat(21.4, -78.8, 4.6, 0.4);
  for (let x = 14.6; x < 24; x += 1.2) wht2$.flat(x, -130.5, 0.6, 3); // crossing to the bunker
  for (const [cx, cz, sx, sz] of [[0, -165.3, 62, 0.3], [0, -212.7, 62, 0.3], [-30.7, -189, 0.3, 48], [30.7, -189, 0.3, 48]]) yel2$.flat(cx, cz, sx, sz);
  for (let z = -80; z > -184; z -= 8) yel2$.flat(-36, z, 0.16, 4);
  for (const [a, b] of [[-25, -47], [-51, -69.5], [-86, -127], [-134, -143.5], [-150.5, -171]]) kerb$.rbox(THREE, 24.2, 0.05, (a + b) / 2, 0.32, 0.16, Math.abs(b - a), { r: 0.07 });
  for (const [a, b] of [[-25, -69.5], [-78.5, -171]]) kerb$.rbox(THREE, 13.8, 0.05, (a + b) / 2, 0.32, 0.16, Math.abs(b - a), { r: 0.07 });
  add(asph2$.mesh(THREE, mAsphalt, { cast: false, name: 'roads_2' })); add(apron2$.mesh(THREE, mApron, { cast: false, name: 'aprons_2' }));
  add(grav2$.mesh(THREE, mGravel, { cast: false, name: 'gravel_yards' })); add(wht2$.mesh(THREE, mWhite, { cast: false })); add(yel2$.mesh(THREE, mYellow, { cast: false }));
  add(kerb$.mesh(THREE, mConcrete, { cast: false, name: 'kerbs' }));

  // Quonset barracks (corrugated half-cylinders, ribs, dormer windows) and earth-covered magazines
  const hut$ = new Batch(), turf$ = new Batch(), rib$ = new Batch(), lit$ = new Batch(), doorS$ = new Batch(), tankW$ = new Batch(), pipe$ = new Batch();
  const half = (b, h) => b.geo(new THREE.CylinderGeometry(h.r, h.r, h.len, 32, 1, false, 0, Math.PI), mat4(THREE, h.x, 0, h.z, 0, 0, Math.PI / 2));
  const hoop = (x, z, rad, tube = 0.07) => rib$.geo(new THREE.TorusGeometry(rad, tube, 6, 28, Math.PI), mat4(THREE, x, 0, z, 0, Math.PI / 2, 0));
  for (const h of HUTS) {
    half(hut$, h);
    for (let x = h.x - h.len / 2; x <= h.x + h.len / 2 + 0.01; x += 4) hoop(x, h.z, h.r + 0.02);
    for (let x = h.x - h.len / 2 + 4; x < h.x + h.len / 2 - 2; x += 5) for (const k of [-1, 1]) { hut$.rbox(THREE, x, 1.75, h.z + k * 4.35, 1.6, 1.3, 1.1, { r: 0.12 }); lit$.box(x, 1.8, h.z + k * 4.92, 1.1, 0.7, 0.04); }
    for (const k of [-1, 1]) {
      const ex = h.x + k * (h.len / 2 + 0.04);
      doorS$.box(ex, 1.05, h.z, 0.08, 2.1, 1.1); lit$.box(ex, 1.9, h.z - 2.4, 0.06, 0.8, 1.1); lit$.box(ex, 1.9, h.z + 2.4, 0.06, 0.8, 1.1);
      lit$.geo(new THREE.SphereGeometry(0.16, 12, 8), mat4(THREE, ex + k * 0.12, 2.6, h.z)); // bulkhead lamp over the door
    }
  }
  for (const g of IGLOOS) {
    half(turf$, g);
    const ex = g.x + g.len / 2 + 0.72;
    doorS$.box(ex, 1.5, g.z, 0.1, 3.0, 3.2); rib$.box(ex + 0.04, 1.5, g.z, 0.06, 3.0, 0.1);
    lit$.geo(new THREE.SphereGeometry(0.16, 12, 8), mat4(THREE, ex + 0.1, 3.5, g.z));
    rib$.geo(new THREE.CylinderGeometry(0.2, 0.2, 1.2, 14), mat4(THREE, g.x, g.r + 0.4, g.z)); rib$.geo(new THREE.SphereGeometry(0.34, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), mat4(THREE, g.x, g.r + 1.0, g.z));
  }
  // security control block: lit window bands, door, roof plant, dish and whips
  for (let z = -100.2; z > -111; z -= 2.4) lit$.box(35.96, 2.7, z, 0.05, 1.1, 1.7);
  for (let x = 38.5; x < 57; x += 3.1) if (Math.abs(x - 47) > 1.4) lit$.box(x, 2.7, -97.96, 2.0, 1.1, 0.05);
  doorS$.box(47, 1.1, -97.95, 1.3, 2.2, 0.08);
  hut$.rbox(THREE, 41, 6.0, -108, 2.2, 1.0, 1.6, { r: 0.15 }); hut$.rbox(THREE, 44.5, 6.0, -108, 2.2, 1.0, 1.6, { r: 0.15 });
  rib$.geo(new THREE.CylinderGeometry(0.12, 0.16, 1.6, 10), mat4(THREE, 53, 6.3, -105));
  const dish2 = new THREE.Mesh(new THREE.SphereGeometry(2.0, 28, 10, 0, Math.PI * 2, 0, Math.PI * 0.3), mDish); dish2.position.set(53, 8.9, -105.6); dish2.rotation.set(Math.PI - 0.75, 0, 0); dish2.castShadow = true; add(dish2);
  for (const [x, z, hh] of [[56.5, -110.5, 6], [57, -99.5, 4.5], [37.5, -110.8, 5]]) rib$.geo(new THREE.CylinderGeometry(0.02, 0.04, hh, 6), mat4(THREE, x, 5.5 + hh / 2, z));
  // fuel farm: white tanks with domed roofs, hoops and risers; LOX spheres on legs
  for (const [x, z, rad, h] of TANKS) {
    tankW$.geo(new THREE.CylinderGeometry(rad, rad, h, 40), mat4(THREE, x, h / 2, z));
    tankW$.geo(new THREE.SphereGeometry(rad, 40, 10, 0, Math.PI * 2, 0, Math.PI / 2), mat4(THREE, x, h, z, 0, 0, 0, 1, 0.14, 1));
    for (const y of [h * 0.33, h * 0.66, h - 0.05]) rib$.geo(new THREE.TorusGeometry(rad + 0.02, 0.06, 6, 40), mat4(THREE, x, y, z, Math.PI / 2, 0, 0));
    rib$.geo(new THREE.CylinderGeometry(0.12, 0.12, h, 10), mat4(THREE, x - rad - 0.14, h / 2, z));
  }
  for (const [x, z, rad] of SPHERES) {
    const cy = 2.2 + rad;
    tankW$.geo(new THREE.SphereGeometry(rad, 32, 20), mat4(THREE, x, cy, z));
    rib$.geo(new THREE.TorusGeometry(rad + 0.03, 0.07, 6, 36), mat4(THREE, x, cy, z, Math.PI / 2, 0, 0));
    for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) rib$.geo(new THREE.CylinderGeometry(0.13, 0.13, 3.4, 10), mat4(THREE, x + a * 1.7, 1.7, z + b * 1.7));
    rib$.geo(new THREE.CylinderGeometry(0.16, 0.16, 1.4, 12), mat4(THREE, x, cy + rad + 0.5, z));
  }
  // overhead pipe rack along the main road with drops at both ends
  for (const z of TRESTLES) { rib$.box(28.5, 1.7, z, 0.22, 3.4, 0.22); rib$.box(28.5, 3.42, z, 1.5, 0.14, 0.2); }
  for (const dx of [-0.4, 0.4]) {
    pipe$.geo(new THREE.CylinderGeometry(0.17, 0.17, 62, 14), mat4(THREE, 28.5 + dx, 3.66, -96, Math.PI / 2, 0, 0));
    for (const z of [-65, -127]) { pipe$.geo(new THREE.SphereGeometry(0.2, 14, 10), mat4(THREE, 28.5 + dx, 3.66, z)); pipe$.geo(new THREE.CylinderGeometry(0.17, 0.17, 3.66, 14), mat4(THREE, 28.5 + dx, 1.83, z)); }
  }
  // silo pad light masts (round poles, globe heads) and ceiling light strips in the core and the bunker
  for (const [x, z] of PAD_MASTS) { rib$.geo(new THREE.CylinderGeometry(0.1, 0.17, 10, 12), mat4(THREE, x, 5, z)); lit$.geo(new THREE.SphereGeometry(0.34, 16, 10), mat4(THREE, x, 10.15, z)); }
  for (const z of [-104.5, -111, -117.5]) for (let x = -22; x <= 4; x += 6.5) lit$.box(x, 4.96, z, 2.4, 0.06, 0.3, { skipBottom: false });
  for (const z of [-138, -147, -156]) for (let x = 40; x <= 70; x += 7.5) lit$.box(x, 3.96, z, 2.6, 0.06, 0.35, { skipBottom: false });
  add(hut$.mesh(THREE, mCorr, { name: 'barracks' })); add(turf$.mesh(THREE, mGrass, { name: 'magazines' }));
  add(rib$.mesh(THREE, mPainted, { name: 'steelwork' })); add(doorS$.mesh(THREE, mDark, { name: 'doors' }));
  add(lit$.mesh(THREE, glowMat(THREE, 0xffe6c0, 2.2), { cast: false, name: 'lit_windows' }));
  add(tankW$.mesh(THREE, mTankW, { name: 'tanks' })); add(pipe$.mesh(THREE, mPainted, { name: 'pipe_rack' }));
  // light vehicles, boulders, scrub
  const jb = { body: new Batch(), glass: new Batch(), wheel: new Batch(), trim: new Batch() };
  for (const c of JEEPS) addCar(THREE, jb, c);
  add(jb.body.mesh(THREE, mOlive, { name: 'jeeps' })); add(jb.glass.mesh(THREE, std({ color: 0x1a2228, roughness: 0.1, metalness: 0.8 }), { cast: false }));
  add(jb.wheel.mesh(THREE, mRubber)); add(jb.trim.mesh(THREE, mMetal));
  const rock$ = new Batch();
  for (const [x, z, rad] of BOULDERS) rock$.geo(new THREE.IcosahedronGeometry(rad, 2), mat4(THREE, x, rad * 0.33, z, 0, r() * 6, 0, 1, 0.7, 0.92));
  add(rock$.mesh(THREE, mRock, { name: 'boulders' }));
  const bush = new THREE.IcosahedronGeometry(1, 1); bush.translate(0, 0.45, 0);
  const bushes = [], clear = (x, z) => Math.abs(x + 10.5) > 2.6 && !(x > 12 && x < 26) && BOULDERS.every(([bx, bz, br]) => Math.hypot(x - bx, z - bz) > br + 0.8) && Math.hypot(x + 24, z - 10) > 3.6;
  for (let i = 0; i < 90; i++) { const x = -100 + r() * 198, z = 0.5 + r() * 13; if (clear(x, z)) bushes.push({ x, z, ry: r() * 6, s: 0.35 + r() * 0.45, sy: 0.25 + r() * 0.3 }); }
  for (let i = 0; i < 46; i++) { const x = -100 + r() * 62, z = -130 - r() * 52; if (x < -40 && Math.hypot(x + 60, z + 196) > 14) bushes.push({ x, z, ry: r() * 6, s: 0.4 + r() * 0.5, sy: 0.3 + r() * 0.3 }); }
  for (let i = 0; i < 30; i++) { const x = -99 + r() * 30, z = -26 - r() * 40; if (IGLOOS.every((g) => Math.abs(z - g.z) > g.r + 1.2 || x > g.x + g.len / 2 + 1) && Math.hypot(x + 96, z + 44) > 3) bushes.push({ x, z, ry: r() * 6, s: 0.35 + r() * 0.4, sy: 0.25 + r() * 0.3 }); }
  add(instanced(THREE, bush, std({ color: 0x2f3d24, roughness: 0.95 }), bushes, { cast: false }));

  // ---------------- landmarks beyond the wire: water tower, treeline
  const wt$ = new Batch();
  for (const [dx, dz] of [[-2.5, -2.5], [2.5, -2.5], [2.5, 2.5], [-2.5, 2.5]]) wt$.box(78 + dx, 9, -210 + dz, 0.4, 18, 0.4);
  wt$.geo(new THREE.CylinderGeometry(4.2, 4.2, 6, 32), mat4(THREE, 78, 21, -210)); wt$.geo(new THREE.ConeGeometry(4.4, 1.6, 32), mat4(THREE, 78, 24.8, -210)); wt$.geo(new THREE.SphereGeometry(4.2, 32, 8, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), mat4(THREE, 78, 18, -210, 0, 0, 0, 1, 0.45, 1));
  add(wt$.mesh(THREE, mRust, { name: 'water_tower' }));
  const trunk = new THREE.CylinderGeometry(0.18, 0.3, 6, 6); trunk.translate(0, 3, 0);
  const crown = new THREE.ConeGeometry(2.4, 9, 8); crown.translate(0, 8.5, 0);
  const trees = [];
  for (let x = -140; x < 140; x += 3 + r() * 4) { trees.push({ x: x + r() * 2, z: 18 + r() * 22, ry: r() * 6, s: 0.8 + r() * 0.6 }); if (r() < 0.6) trees.push({ x, z: 30 + r() * 30, ry: r() * 6, s: 0.9 + r() * 0.7 }); }
  for (let z = -10; z > -240; z -= 4 + r() * 4) { trees.push({ x: -112 - r() * 20, z, ry: r() * 6, s: 0.9 + r() * 0.6 }); trees.push({ x: 108 + r() * 20, z, ry: r() * 6, s: 0.9 + r() * 0.6 }); }
  for (let x = -110; x < 110; x += 5 + r() * 5) trees.push({ x, z: -232 - r() * 20, ry: r() * 6, s: 0.9 + r() * 0.7 });
  add(instanced(THREE, trunk, libMat(ctx, 'wood'), trees));
  add(instanced(THREE, crown, std({ color: 0x1f2a1d, roughness: 0.95 }), trees.map((t) => ({ ...t, sy: t.s * (0.85 + r() * 0.3) }))));
  void mCamo; void berm; void mGrass;
}
