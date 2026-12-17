// Novagrad — the summit city at night in the rain (M09 Neon Rain, M10 Glass Tower).
// Route (south -> north, -Z): metro exit on Krasny Most square -> Prospekt Mira avenue
// (abandoned traffic, police roadblock) -> Aldermark embassy forecourt -> embassy
// courtyard garden -> multi-storey car park -> Kestrel Tower lobby -> extract on Ulitsa Lesnaya.
import { rng, mk, deg, yawTo, spawnGroup, box, wall, Batch, mat4, libMat, facadeTextures, signAtlas, makePit, glowMat, instanced, puddles } from './_c_helpers.js';

const R = rng(9091);
const j = (a) => (R() - 0.5) * 2 * a; // seeded jitter

// ------------------------------------------------------------------ markers
const markers = {
  player_start: mk(0, 4.6, 0),
  metro_exit: mk(0, 1.5, 0),
  avenue: mk(-2, -52, 0),
  embassy: mk(27, -90, yawTo(27, -90, 44, -82)),
  embassy_server: mk(75.4, -77.2, yawTo(75.4, -77.2, 78, -77.2)),
  courtyard: mk(56, -101.5, yawTo(56, -101.5, 76, -116)),
  ambassador: mk(76, -116, deg(90)),
  start_garage: mk(41, -125, 0), // alternate start for a second mission (M10): courtyard rear gate
  garage: mk(41, -140, 0),
  garage_door: mk(25.8, -163, yawTo(25.8, -163, 20, -163)),
  tower_lobby: mk(0, -199, 0),
  lobby_override: mk(0, -217.2, 0),
  extract: mk(-30, -186, deg(90)),
};
spawnGroup(markers, 'metro', [[-5.5, -20], [6, -20.6], [-2, -27], [10, -30]], [0, 2]);
spawnGroup(markers, 'avenue', [[-9, -66], [3, -72], [10, -80], [-4, -88], [7, -96], [-10.5, -107.5], [1, -112], [11, -118]], [0, -45]);
spawnGroup(markers, 'embassy', [[30, -72], [39, -70], [40, -92], [33, -97], [50, -76], [52, -92]], [22, -90]);
spawnGroup(markers, 'courtyard', [[30, -112], [40, -123], [50, -118], [67, -126], [71, -106.5], [80, -124]], [60, -99]);
spawnGroup(markers, 'garage', [[30, -150], [44, -160], [53, -146], [58, -167], [32, -164], [48, -170]], [41, -136]);
spawnGroup(markers, 'lobby', [[-10, -186], [12, -184], [-26, -184.5], [-10, -206], [10, -207], [-14, -215], [14, -215], [0, -211]], [0, -180]);

// ------------------------------------------------------------------ blocks
const blocks = [];
const B = (...a) => blocks.push(box(...a));
const W = (...a) => blocks.push(...wall(...a));

// sidewalks (0.15 m curbs) and the planted median with pedestrian crossings
B(-19, 0, -12, -178, 0, 0.15, 'concrete');
B(12, 0, 19, -178, 0, 0.15, 'concrete');
for (const [a, b] of [[-8, -58], [-66, -108], [-116, -170]]) B(-1.1, a, 1.1, b, 0, 0.18, 'concrete');
// Krasny Most square paving around the metro stairwell (hole x -2.3..2.3, z 6..14.3)
B(-30, 0, -2.3, 16, 0, 0.12, 'concrete');
B(2.3, 0, 30, 16, 0, 0.12, 'concrete');
B(-2.3, 0, 2.3, 6, 0, 0.12, 'concrete');
B(-2.3, 14.3, 2.3, 16, 0, 0.12, 'concrete');
// kiosk and bus shelter base on the square
B(14, 6, 18.5, 9.5, 0, 2.7, 'metal_painted');
B(-24, 3, -14, 3.4, 0, 2.5, 'glass');

// west street wall: shop podiums (upper floors are view-only masses) with dead-end alleys
B(-48, 16, -19, -30, 0, 5.2, 'plaster');
B(-48, -36, -19, -96, 0, 5.6, 'brick');
B(-48, -102, -19, -150, 0, 5.0, 'concrete');
B(-48, -150, -19, -176, 0, 5.4, 'plaster');
B(-48, -196, -18, -224, 0, 6.0, 'concrete');
B(-34, -30, -30, -36, 0, 3.2, 'brick'); // alley end walls
B(-34, -96, -30, -102, 0, 3.2, 'brick');
// east street wall south of the embassy (Hotel Severny podium)
B(19, 16, 50, -61.7, 0, 5.4, 'plaster');
// north blocks around the plaza
B(18, -194, 86, -224, 0, 6.0, 'concrete');
B(24, -172.25, 86, -194, 0, 6.0, 'concrete');
B(72.25, -134, 86, -172.25, 0, 6.0, 'brick');

// embassy compound walls (3.2 m) with the breached front gate and rear service gate
W('z', 22, -128, -62, 0.6, 3.2, 'plaster', [[-94, -86], [-134, -128]]);
W('x', -62, 22, 84, 0.6, 3.2, 'plaster');
W('z', 84, -128, -62, 0.6, 3.2, 'plaster');
W('x', -128, 22, 84, 0.6, 3.2, 'plaster', [[38, 44]]);
B(23, -95.5, 27, -99.5, 0, 2.9, 'concrete'); // gatehouse
B(21.4, -128, 22.6, -134, 0, 3.2, 'metal'); // locked lane gate onto the avenue
// embassy chancery (two storeys) with hall, server room and rear door
W('z', 44, -98, -66, 0.5, 7.6, 'plaster', [[-84, -80]]);
W('z', 78, -98, -66, 0.5, 7.6, 'plaster');
W('x', -66, 44, 78, 0.5, 7.6, 'plaster');
W('x', -98, 44, 78, 0.5, 7.6, 'plaster', [[58, 62]]);
W('x', -80, 64, 78, 0.3, 3.4, 'plaster', [[70, 72]]);
W('z', 64, -80, -66, 0.3, 3.4, 'plaster');
B(44, -66, 78, -98, 7.6, 8.1, 'concrete'); // roof
B(64, -66, 78, -80, 3.4, 3.7, 'concrete'); // server room ceiling
B(52, -77, 54.2, -87, 0, 1.1, 'wood'); // reception counter
B(66, -69.4, 76, -70.4, 0, 2.1, 'metal'); // server racks
B(66, -73.4, 76, -74.4, 0, 2.1, 'metal');
B(58, -70, 60, -72, 0, 0.8, 'wood'); // hall furniture used as cover
B(76.9, -76, 77.75, -78.4, 0, 0.78, 'metal'); // server terminal desk
B(48, -91, 50.5, -93, 0, 0.8, 'wood');
// forecourt: guard sangar walls and planters
B(36, -64.5, 42, -66, 0, 0.9, 'concrete');
B(29, -76, 31.5, -78, 0, 0.9, 'concrete');
// courtyard garden planters (hedges on top are decor) and fountain basin
for (const [x0, z0, x1, z1] of [[28, -102, 36, -104], [28, -120, 36, -122], [46, -104, 52, -106], [68, -102, 74, -104], [46, -124, 54, -126], [64, -122, 70, -124]]) B(x0, z0, x1, z1, 0, 0.75, 'concrete');
B(80.8, -109, 81.4, -123, 0, 2.6, 'wood'); // pergola back screen

// multi-storey car park (ground level playable; upper decks view-only)
W('z', 24, -172, -134, 0.5, 3.0, 'concrete', [[-166, -160]]);
W('x', -172, 24, 72, 0.5, 3.0, 'concrete');
W('z', 72, -172, -134, 0.5, 3.0, 'concrete');
W('x', -134, 24, 72, 0.4, 1.0, 'concrete', [[35, 47]]);
B(24, -134, 72, -172, 3.0, 3.35, 'concrete'); // first deck slab
for (const x of [32, 40, 48, 56]) for (const z of [-142, -150, -158, -166]) B(x - 0.3, z - 0.3, x + 0.3, z + 0.3, 0, 3.0, 'concrete');
B(61.8, -136, 62.2, -158, 0, 3.0, 'concrete'); // ramp side wall (ramp sealed by a barrier)

// Kestrel Tower lobby: stone side walls, glass south front (colliders), elevator wall
W('z', -18, -220, -194, 0.8, 7.0, 'marble');
W('z', 18, -220, -194, 0.8, 7.0, 'marble');
W('x', -220, -18, 18, 0.8, 7.0, 'marble');
B(-18, -194, 18, -220, 7.0, 7.6, 'concrete');
B(-4.2, -203, 4.2, -205, 0, 1.1, 'marble'); // reception desk
for (const x of [-10, 10]) for (const z of [-202, -213]) B(x - 0.6, z - 0.6, x + 0.6, z + 0.6, 0, 7, 'marble');
B(-9, -209.5, -2.2, -210.2, 0, 1.0, 'metal'); // security gates
B(2.2, -209.5, 9, -210.2, 0, 1.0, 'metal');
// plaza: concrete bollard planters (anti-ram) and a sculpture plinth
for (const [x, z] of [[-14, -180], [-6, -181], [6, -181], [14, -180], [-22, -183]]) B(x - 1.4, z - 0.7, x + 1.4, z + 0.7, 0, 0.8, 'concrete');
B(-26, -188, -22, -192, 0, 0.6, 'concrete');

// jersey barriers on the avenue (0.81 m)
for (const [x, z, w, d] of [[-6, -34, 3.6, 0.6], [4, -37, 3.6, 0.6], [-12.5 + 2, -58, 0.6, 3.6], [9.5, -138, 3.6, 0.6], [-5, -146, 3.6, 0.6]]) B(x - w / 2, z - d / 2, x + w / 2, z + d / 2, 0, 0.81, 'concrete');

// ------------------------------------------------------------------ props
const props = [];
const P = (kind, x, z, yaw = 0, y = 0) => props.push({ kind, pos: { x, y, z }, yaw });
// abandoned traffic, doors open, nose-to-tail where they were left
for (const [x, z, yaw] of [[-8, -16, 0.2], [5.5, -24, 3.0], [9, -42, 1.75], [-4, -47, 0.4], [-9, -74, 3.1], [6, -84, 2.7], [2.5, -95, 1.3], [-7.5, -118, 0.1], [8, -124, 3.3], [-3, -134, 2.1], [6, -158, 0.3], [-9, -166, 2.95], [-15.5, -20, 0.02], [15.6, -70, 3.12]]) P('car_wreck', x, z, yaw + j(0.06));
// police roadblock across the avenue at the embassy
for (const [x, z, yaw] of [[-10, -100, 0], [-3.5, -100.6, 0.08], [10.5, -99.5, -0.1], [21, -84, 1.57], [21, -96, 1.57]]) P('barrier', x, z, yaw);
P('generator', -14.2, -96, 0.1);
// streetlights alternate sides, set back on the kerb
for (let i = 0; i < 9; i++) { const z = 8 - i * 23; const west = i % 2 === 0; P('streetlight', west ? -13.2 : 13.2, z + j(1.5), west ? -Math.PI / 2 : Math.PI / 2); }
// shop deliveries, alley rubbish
P('pallet', -17.6, -41, 0.2); P('crate', -17.4, -41.2, 0.25, 0.15); P('crate', -16.6, -43, 0.9);
P('barrel', -31.5, -32.2, 0); P('barrel', -32.5, -33.4, 0.5); P('crate', -32, -99, 0.4);
// embassy guard positions and rescue route cover
P('sandbags', 30, -83.5, 0.05); P('sandbags', 31, -98, -0.2); P('sandbags', 45.5, -101, 0); P('generator', 80, -64.5, 0);
P('crate', 40, -112, 0.3); P('crate', 40.8, -113.2, 0.8);
// car park
for (const [x, z, yaw] of [[28, -168.5, 1.57], [36, -168.8, 1.6], [52, -168.4, 1.52], [60, -168.6, 1.58], [44, -138.5, 1.57], [52, -138.2, 1.6], [28, -139, 1.55]]) P('car_wreck', x, z, yaw);
P('barrier', 66.8, -160.6, 0); P('car_wreck', 66.5, -164, 1.57);
P('barrel_explosive', 49.2, -154.5, 0); P('barrel_explosive', 33.4, -161, 0); P('crate', 57.5, -150, 0.2); P('pallet', 43.6, -156, 0.4);
// plaza: site office container for the lobby glazing works
P('container', 12, -188, 0.03); P('pallet', 6, -189.5, 0.6); P('crate', 6.3, -190.3, 0.1);
P('barrier', -30, -180.5, 0); P('barrier', -30, -191.5, 0);
// metro square
P('barrier', -8, -3, 0.15); P('barrel_explosive', 18, -6, 0);

// ------------------------------------------------------------------ colliders (art built in decorate)
const BUSES = [{ x: -5.5, z: -62, yaw: 0.1, lit: true }, { x: 5, z: -108, yaw: 1.48, lit: false }];
const POLICE = [{ x: -6.5, z: -104.5, yaw: 1.25 }, { x: 8, z: -103, yaw: -1.4 }, { x: 10, z: -48, yaw: 2.6 }];
function obbColliders(cx, cz, yaw, len, wid, h, segs, surface) {
  const out = [], dx = -Math.sin(yaw), dz = -Math.cos(yaw);
  for (let i = 0; i < segs; i++) {
    const t = (i + 0.5) / segs - 0.5, px = cx + dx * t * len, pz = cz + dz * t * len;
    const sl = len / segs, ex = Math.abs(dx) * sl / 2 + Math.abs(dz) * wid / 2, ez = Math.abs(dz) * sl / 2 + Math.abs(dx) * wid / 2;
    out.push({ min: { x: px - ex, y: 0, z: pz - ez }, max: { x: px + ex, y: h, z: pz + ez }, surface });
  }
  return out;
}
const colliders = [
  { min: { x: -2.3, y: 0, z: 6 }, max: { x: 2.3, y: 1.1, z: 14.3 }, surface: 'metal' }, // stairwell rail
  ...BUSES.flatMap((b) => obbColliders(b.x, b.z, b.yaw, 12, 2.55, 3.2, 4, 'metal')),
  ...POLICE.flatMap((c) => obbColliders(c.x, c.z, c.yaw, 4.7, 1.9, 1.5, 2, 'metal')),
  // revolving doors and glazing of the Kestrel lobby
  ...[[-18, -6.6], [-3.4, -1.7], [1.7, 3.4], [6.6, 18]].map(([a, b]) => ({ min: { x: a, y: 0, z: -194.15 }, max: { x: b, y: 7, z: -193.85 }, surface: 'glass' })),
  { min: { x: -6.6, y: 0, z: -195.6 }, max: { x: -3.4, y: 2.6, z: -192.4 }, surface: 'glass' },
  { min: { x: 3.4, y: 0, z: -195.6 }, max: { x: 6.6, y: 2.6, z: -192.4 }, surface: 'glass' },
  { min: { x: 62.2, y: 0, z: -158 }, max: { x: 71.8, y: 3.0, z: -135 }, surface: 'concrete' }, // ramp mass
  { min: { x: 57.2, y: 0, z: -115.8 }, max: { x: 62.8, y: 0.72, z: -110.2 }, surface: 'concrete' }, // fountain basin
  ...[[40.8, -79.2], [40.8, -84.8], [42.9, -79.2], [42.9, -84.8]].map(([x, z]) => ({ min: { x: x - 0.35, y: 0, z: z - 0.35 }, max: { x: x + 0.35, y: 7.6, z: z + 0.35 }, surface: 'concrete' })), // portico
  { min: { x: 57.6, y: 0, z: -105 }, max: { x: 58.4, y: 4, z: -104.2 }, surface: 'wood' }, // courtyard trees
  ...[[34, -112], [44, -116], [72, -112], [30, -126], [78, -104]].map(([x, z]) => ({ min: { x: x - 0.3, y: 0, z: z - 0.3 }, max: { x: x + 0.3, y: 4, z: z + 0.3 }, surface: 'wood' })),
  ...[[16, -78], [16, -102], [33, -88]].map(([x, z]) => ({ min: { x: x - 0.15, y: 0, z: z - 0.15 }, max: { x: x + 0.15, y: 10, z: z + 0.15 }, surface: 'metal' })), // flagpoles
];
const TREES = [[34, -112], [44, -116], [72, -112], [30, -126], [78, -104], [58, -104.6]];

// ------------------------------------------------------------------ level def
export default {
  id: 'city',
  name: 'Novagrad',
  timeOfDay: 'night',
  bounds: { min: { x: -34, y: -6, z: -222 }, max: { x: 86, y: 60, z: 16 } },
  ground: { material: 'asphalt' },
  markers,
  blocks,
  props,
  colliders,
  interactables: [
    { id: 'embassy_server', marker: 'embassy_server', kind: 'hack', duration: 5, prompt: 'Pull the server logs' },
    { id: 'ambassador', marker: 'ambassador', kind: 'rescue', duration: 2, prompt: 'Get the ambassador' },
    { id: 'garage_door', marker: 'garage_door', kind: 'use', duration: 2, prompt: 'Open the shutter' },
    { id: 'lobby_override', marker: 'lobby_override', kind: 'hack', duration: 4, prompt: 'Override the elevators' },
  ],
  pickups: [
    { kind: 'ammo', marker: 'metro_exit', offset: { x: 3.5, y: 0, z: -1.5 } },
    { kind: 'health', marker: 'avenue', offset: { x: -13, y: 0.15, z: 4 } },
    { kind: 'armor', marker: 'embassy', offset: { x: 2, y: 0, z: 3 } },
    { kind: 'ammo', marker: 'embassy_server', offset: { x: -3, y: 0, z: 0.5 } },
    { kind: 'grenades', marker: 'courtyard', offset: { x: -4, y: 0, z: -8 } },
    { kind: 'health', marker: 'garage', offset: { x: 6, y: 0, z: -4 } },
    { kind: 'ammo', marker: 'garage', offset: { x: -5, y: 0, z: -20 } },
    { kind: 'health', marker: 'tower_lobby', offset: { x: -6, y: 0, z: -2 } },
    { kind: 'ammo', marker: 'tower_lobby', offset: { x: 6, y: 0, z: -2 } },
  ],
  lights: [
    { pos: { x: 0, y: 1.2, z: 9 }, color: 0xcfe6ff, intensity: 22, distance: 14 }, // metro stairwell tubes
    { pos: { x: -17, y: 4.6, z: -12 }, color: 0xff2a3c, intensity: 30, distance: 22 }, // neon, Kafe Zarya
    { pos: { x: -17, y: 4.6, z: -64 }, color: 0x2fd8ff, intensity: 30, distance: 22 }, // neon, Orbita
    { pos: { x: 17, y: 4.4, z: -30 }, color: 0xff3a2a, intensity: 26, distance: 20 }, // Hotel Severny sign
    { pos: { x: 13.2, y: 6.6, z: -15 }, color: 0xffa95a, intensity: 40, distance: 26, castShadow: true }, // sodium lamp
    { pos: { x: -2, y: 2.0, z: -103 }, color: 0xff2a2a, intensity: 18, distance: 16 }, // police light bars
    { pos: { x: 25, y: 5.5, z: -90 }, color: 0xe2ebff, intensity: 50, distance: 30, castShadow: true }, // embassy gate floodlight
    { pos: { x: 58, y: 5.8, z: -84 }, color: 0xffe1b8, intensity: 28, distance: 22 }, // embassy hall chandelier
    { pos: { x: 62, y: 3.6, z: -114 }, color: 0xffcf96, intensity: 26, distance: 22 }, // courtyard lanterns
    { pos: { x: 44, y: 2.7, z: -154 }, color: 0xdcf4e6, intensity: 30, distance: 24 }, // car park tubes
    { pos: { x: 0, y: 6.2, z: -205 }, color: 0xfff0dc, intensity: 45, distance: 26 }, // lobby light coffers
  ],
  decorate,
};

// ================================================================== VIEW ONLY
function decorate(ctx, group) {
  const THREE = ctx.THREE;
  if (!THREE) return;
  const r = rng(4242);
  const add = (m) => { if (m) group.add(m); return m; };
  const std = (o) => new THREE.MeshStandardMaterial(o);

  // ---------------- materials
  const office = facadeTextures(THREE, 11, { litRatio: 0.3, lit: ['#ffe6bf', '#fff6e4', '#d8ecff', '#bfe0ff'] });
  const resi = facadeTextures(THREE, 23, { litRatio: 0.22, spandrel: '#2c2622', glass: '#14110f', lit: ['#ffc98a', '#ffd9a6', '#ffb070'], blinds: 0.6 });
  const mOffice = office ? std({ map: office.map, emissiveMap: office.emissiveMap, emissive: 0xfff0dc, emissiveIntensity: 1.6, roughness: 0.16, metalness: 0.75, color: 0xb8c2cc }) : libMat(ctx, 'glass');
  const mResi = resi ? std({ map: resi.map, emissiveMap: resi.emissiveMap, emissive: 0xffd6a0, emissiveIntensity: 1.3, roughness: 0.7, metalness: 0.05 }) : libMat(ctx, 'concrete_dark');
  const mConcrete = libMat(ctx, 'concrete'), mDark = libMat(ctx, 'concrete_dark'), mMetal = libMat(ctx, 'metal'), mPainted = libMat(ctx, 'metal_painted');
  const mPlaster = libMat(ctx, 'plaster'), mTile = libMat(ctx, 'tile'), mMarble = libMat(ctx, 'marble'), mGrass = libMat(ctx, 'grass'), mWood = libMat(ctx, 'wood'), mFabric = libMat(ctx, 'fabric');
  const mPaint = std({ color: 0xc9c3b4, roughness: 0.55, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const mPuddle = std({ color: 0x050607, roughness: 0.03, metalness: 0.2, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  const mShop = std({ color: 0x0c0f12, emissive: 0x6b5033, emissiveIntensity: 0.9, roughness: 0.08, metalness: 0.6 });
  const mShopDark = std({ color: 0x090b0d, roughness: 0.1, metalness: 0.7 });
  const mGlass = std({ color: 0x9fb4c4, roughness: 0.05, metalness: 0.9, transparent: true, opacity: 0.28, depthWrite: false });
  const mHedge = std({ color: 0x1d2b18, roughness: 0.95 });
  const mRubber = std({ color: 0x111111, roughness: 0.9 });
  const mBus = std({ color: 0x7c2420, roughness: 0.45, metalness: 0.35 });
  const mBusGlass = std({ color: 0x0b0e10, roughness: 0.08, metalness: 0.6, emissive: 0xbfd8c8, emissiveIntensity: 0 });
  const mPolice = std({ color: 0xd9d9d4, roughness: 0.4, metalness: 0.4 });
  const mPoliceBlue = std({ color: 0x182a4a, roughness: 0.45, metalness: 0.4 });
  const mRed = glowMat(THREE, 0xff1a1a, 0), mBlue = glowMat(THREE, 0x2a5cff, 0);
  const mTube = glowMat(THREE, 0xe8fff4, 2.2), mWarm = glowMat(THREE, 0xffd29a, 2.4), mAvi = glowMat(THREE, 0xff2010, 3);
  const mScreen = glowMat(THREE, 0x6fd0ff, 1.4);

  // ---------------- skyline towers (landmarks, lit window grids)
  const office$ = new Batch(), resi$ = new Batch(), roof$ = new Batch(), avi$ = new Batch();
  const OF = { su: 1 / (32 * 3), sv: 1 / (32 * 3.8) }, RE = { su: 1 / (32 * 2.6), sv: 1 / (32 * 3.1) };
  const tower = (b, uv, x, z, w, d, y0, h, rot = 0) => {
    b.box(x, y0 + h / 2, z, w, h, d, { ...uv, rotY: rot, uo: r(), vo: r(), skipTop: true });
    roof$.box(x, y0 + h + 0.4, z, w + 0.6, 0.8, d + 0.6, { rotY: rot, su: 0.25, sv: 0.25 });
  };
  // Kestrel Tower above the lobby, with setbacks and a crown
  tower(office$, OF, 0, -207, 36, 26, 7.6, 58);
  tower(office$, OF, 0, -208, 30, 22, 66.4, 52);
  tower(office$, OF, 0, -209, 22, 16, 119.2, 38);
  roof$.box(0, 163, -209, 3, 10, 3); avi$.box(0, 168.4, -209, 0.6, 0.6, 0.6); avi$.box(10, 158.4, -201, 0.5, 0.5, 0.5); avi$.box(-10, 158.4, -217, 0.5, 0.5, 0.5);
  // distant skyline: offices cool, residential warm
  for (const [x, z, w, d, h, rot, kind] of [
    [-78, -150, 26, 30, 118, 0.1, 'o'], [-72, -40, 30, 24, 64, -0.05, 'r'], [-90, -100, 22, 22, 92, 0, 'o'], [-70, 30, 40, 22, 38, 0, 'r'],
    [118, -60, 30, 26, 82, 0.2, 'o'], [112, -140, 24, 34, 56, 0, 'r'], [104, -230, 28, 28, 146, 0, 'o'], [52, -262, 34, 30, 188, 0.05, 'o'],
    [-56, -262, 26, 26, 132, -0.15, 'o'], [-118, -210, 30, 40, 70, 0, 'r'], [40, 48, 50, 20, 30, 0, 'r'], [-24, 52, 30, 20, 44, 0, 'r'],
  ]) {
    tower(kind === 'o' ? office$ : resi$, kind === 'o' ? OF : RE, x, z, w, d, 0, h, rot);
    if (h > 80) avi$.box(x, h + 1.4, z, 0.6, 0.6, 0.6);
  }
  // upper floors over the street podiums (residential blocks, 4-9 storeys)
  for (const [x0, z0, x1, z1, y0, h] of [
    [-48, 16, -19.6, -30, 5.2, 18], [-48, -36, -19.6, -64, 5.6, 26], [-48, -64, -20.4, -96, 5.6, 14], [-48, -102, -19.6, -128, 5.0, 22],
    [-48, -128, -20.6, -150, 5.0, 30], [-48, -150, -19.6, -176, 5.4, 17], [-48, -196, -18.6, -224, 6, 20], [19.6, 16, 50, -24, 5.4, 24],
    [20.4, -24, 50, -61.7, 5.4, 12], [24, -174, 86, -194, 6, 16], [18.6, -194, 86, -224, 6, 28],
  ]) {
    const w = x1 - x0, d = z1 - z0;
    resi$.box(x0 + w / 2, y0 + h / 2, z0 + d / 2, Math.abs(w), h, Math.abs(d), { ...RE, uo: r(), vo: r(), skipTop: true });
    roof$.box(x0 + w / 2, y0 + h + 0.5, z0 + d / 2, Math.abs(w) + 0.4, 1.0, Math.abs(d) + 0.4, { su: 0.25, sv: 0.25 });
    // podium cornice between shops and flats
    roof$.box(x0 + w / 2, y0 + 0.15, z0 + d / 2, Math.abs(w) + 0.9, 0.3, Math.abs(d) + 0.9, { su: 0.5, sv: 0.5 });
  }
  add(office$.mesh(THREE, mOffice, { name: 'skyline_office' }));
  add(resi$.mesh(THREE, mResi, { name: 'skyline_resi' }));
  add(roof$.mesh(THREE, mDark, { name: 'roofs' }));
  const avi = add(avi$.mesh(THREE, mAvi, { cast: false, name: 'aviation_lights' }));
  if (avi) avi.onBeforeRender = () => { mAvi.emissiveIntensity = (performance.now() % 1600) < 260 ? 5 : 0.25; };

  // ---------------- shopfronts and neon (fictional brands, red / cyan)
  const signs = signAtlas(THREE, [
    { text: 'KAFE ZARYA', color: '#ff3346', glow: true, core: '#ffd0d4' },
    { text: 'ORBITA', color: '#36e2ff', glow: true, core: '#e0fbff' },
    { text: 'HOTEL SEVERNY', color: '#ff4030', glow: true, core: '#ffd8d0' },
    { text: 'APTEKA 24', color: '#3cffb0', glow: true, core: '#e0fff2' },
    { text: 'VOLNA BANK', color: '#e8e2d0', bg: '#15324a' },
    { text: 'PAVLIN BAR', color: '#ff3aa0', glow: true },
    { text: 'METRO  KRASNY MOST', color: '#f2efe6', bg: '#9b1c1c' },
    { text: 'KESTREL TOWER', color: '#d8d2c2', bg: '#14171b' },
    { text: 'EMBASSY OF THE COMMONWEALTH OF ALDERMARK', color: '#c9b68a', bg: '#1c1d1f', font: '600 44px "Barlow Condensed", "Arial Narrow", Arial, sans-serif' },
    { text: '14  VOKZAL', color: '#ffb02e', bg: '#0b0b0b' },
    { text: 'SOKOL MARKET', color: '#36e2ff', glow: true },
    { text: 'PARKING  P', color: '#f2efe6', bg: '#1d4f8a' },
  ]);
  const shop$ = new Batch(), shopDark$ = new Batch(), sign$ = new Batch(), frame$ = new Batch();
  const shopRow = (x, zFrom, zTo, face) => {
    // face: +1 => facade faces +X (west side of avenue), -1 => faces -X
    let z = zFrom;
    while (z - 7 > zTo) {
      const w = 6 + Math.floor(r() * 4), lit = r() > 0.35, cz = z - w / 2;
      (lit ? shop$ : shopDark$).box(x + face * 0.06, 1.85, cz, 0.1, 2.9, w - 1.2, { su: 0.5, sv: 0.5 });
      frame$.box(x + face * 0.12, 3.55, cz, 0.24, 0.5, w - 0.4, { su: 0.5, sv: 0.5 }); // fascia
      frame$.box(x + face * 0.1, 1.85, cz - w / 2 + 0.35, 0.2, 3.3, 0.5); // pier
      z -= w + (r() < 0.2 ? 2 : 0);
    }
  };
  shopRow(-19, 15, -29, 1); shopRow(-19, -37, -95, 1); shopRow(-19, -103, -149, 1); shopRow(-19, -151, -175, 1); shopRow(19, 15, -60, -1);
  add(shop$.mesh(THREE, mShop, { cast: false, name: 'shops_lit' }));
  add(shopDark$.mesh(THREE, mShopDark, { cast: false, name: 'shops_dark' }));
  add(frame$.mesh(THREE, mDark, { name: 'shop_fascia' }));
  if (signs) {
    const S = (i, x, y, z, w, h, yaw) => sign$.panel(x, y, z, w, h, yaw, signs.rect(i));
    const E = Math.PI / 2, Wd = -Math.PI / 2;
    S(0, -18.7, 4.3, -12, 7, 0.75, E); S(1, -18.7, 4.4, -64, 6, 0.9, E); S(3, -18.7, 4.2, -120, 5.5, 0.6, E); S(5, -18.7, 4.2, -160, 5, 0.6, E);
    S(10, -18.7, 4.3, -44, 6.5, 0.7, E); S(4, -18.7, 4.3, -86, 6.5, 0.7, E);
    S(2, 18.7, 4.5, -30, 9, 0.95, Wd); S(2, 19.2, 26, -4, 14, 1.4, Wd); // rooftop hotel sign, landmark from the metro
    // projecting blade signs (perpendicular to the facade) read down the avenue
    S(1, -17.2, 7.5, -68, 3.2, 0.7, 0); S(1, -17.2, 7.5, -68, 3.2, 0.7, Math.PI);
    S(0, -17.2, 7.2, -16, 3.2, 0.6, 0); S(0, -17.2, 7.2, -16, 3.2, 0.6, Math.PI);
    S(6, 0, 3.6, 5.85, 4.6, 0.42, Math.PI); S(6, 0, 3.6, 14.45, 4.6, 0.42, 0);
    S(7, 0, 8.4, -193.2, 12, 1.1, 0);
    S(8, 43.6, 6.2, -91, 10, 0.55, Wd);
    S(11, 23.6, 3.6, -150, 4, 0.55, Wd);
    for (const b of BUSES) {
      const dx = -Math.sin(b.yaw), dz = -Math.cos(b.yaw);
      S(9, b.x + dx * 6.03, 2.85, b.z + dz * 6.03, 1.8, 0.28, b.yaw + Math.PI);
    }
    const mSign = new THREE.MeshBasicMaterial({ map: signs.texture, transparent: true, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    mSign.color.setRGB(1.7, 1.7, 1.7);
    const sm = add(sign$.mesh(THREE, mSign, { cast: false, receive: false, name: 'signs' }));
    if (sm) sm.renderOrder = 2;
  }

  // ---------------- road markings, crossings, puddles
  const paint$ = new Batch();
  for (let z = 12; z > -176; z -= 9) { if (Math.abs(z + 60) < 4 || Math.abs(z + 112) < 4) continue; paint$.flat(-6, z, 0.15, 4.5); paint$.flat(6, z, 0.15, 4.5); }
  paint$.flat(-11.6, -82, 0.18, 188); paint$.flat(11.6, -82, 0.18, 188); paint$.flat(-1.4, -82, 0.12, 188); paint$.flat(1.4, -82, 0.12, 188);
  for (const zc of [-2, -62, -112, -175]) for (let x = -10.5; x <= 10.5; x += 1.5) if (Math.abs(x) > 1.2 || zc === -2 || zc === -175) paint$.flat(x, zc, 0.6, 4);
  for (const zc of [2, -58, -108]) { paint$.flat(-6, zc, 11, 0.35); paint$.flat(6, zc - 8, 11, 0.35); }
  // car park bays
  for (let x = 24.5; x < 66; x += 2.8) { paint$.flat(x, -168.5, 0.12, 5); paint$.flat(x, -138.5, 0.12, 5); }
  add(paint$.mesh(THREE, mPaint, { cast: false, name: 'road_paint' }));
  const pud = [];
  for (let i = 0; i < 46; i++) pud.push([j(11), 10 - r() * 186, 0.8 + r() * 2.2]);
  for (let i = 0; i < 10; i++) pud.push([-15.5 + j(3), -r() * 170, 0.5 + r() * 0.8]);
  for (let i = 0; i < 12; i++) pud.push([-26 + r() * 46, -180 - r() * 12, 0.6 + r() * 1.6]);
  for (let i = 0; i < 8; i++) pud.push([28 + r() * 40, -64 - r() * 30, 0.5 + r() * 1.2]);
  add(puddles(THREE, pud, 77).mesh(THREE, mPuddle, { cast: false, name: 'puddles' }));

  // ---------------- metro entrance: stairwell below grade, canopy, pylon
  const pit = makePit(ctx, group, { x: 0, z: 10.15, w: 4.6, d: 8.3, depth: 5.2, wallMat: mTile });
  const steps$ = new Batch();
  for (let i = 0; i < 22; i++) steps$.box(0, -0.2 - i * 0.2 + 0.1, 6.3 + i * 0.32 + 0.16, 4.5, 0.2, 0.32, { su: 0.5, sv: 0.5 });
  steps$.box(0, -4.65, 13.6, 4.5, 0.2, 1.4);
  const st = new THREE.Mesh(steps$.build(THREE), mConcrete); pit.addUnder(st);
  const tubes$ = new Batch();
  for (let i = 0; i < 3; i++) tubes$.box(-2.15, -1.0 - i * 1.4, 7.6 + i * 2.6, 0.08, 0.06, 1.4);
  tubes$.box(0, -2.4, 14.25, 3.6, 2.2, 0.05); // lit ticket hall beyond the gates
  const tubes = new THREE.Mesh(tubes$.build(THREE), mTube); pit.addUnder(tubes);
  const canopy$ = new Batch(), canopyGlass$ = new Batch();
  for (const x of [-2.25, 2.25]) for (const z of [6.2, 10.2, 14.2]) canopy$.box(x, 1.6, z, 0.12, 3.2, 0.12);
  for (const x of [-2.25, 2.25]) { canopy$.box(x, 1.05, 10.2, 0.08, 0.08, 8.1); canopy$.box(x, 3.2, 10.2, 0.16, 0.16, 8.2); }
  canopy$.box(0, 3.25, 6.2, 4.6, 0.16, 0.16); canopy$.box(0, 3.35, 14.2, 4.6, 0.16, 0.16);
  canopyGlass$.box(0, 3.33, 10.2, 4.7, 0.04, 8.4, { rotY: 0 });
  for (const x of [-2.25, 2.25]) canopyGlass$.box(x, 2.1, 10.2, 0.03, 2.1, 8.0);
  add(canopy$.mesh(THREE, mPainted, { name: 'metro_canopy' }));
  add(canopyGlass$.mesh(THREE, mGlass, { cast: false, name: 'metro_glass' }));
  const pylon$ = new Batch(); pylon$.box(-3.4, 2.2, 5.2, 0.25, 4.4, 0.25); add(pylon$.mesh(THREE, mPainted));
  const mM = glowMat(THREE, 0xff2626, 2.2); const mm = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.18, 24), mM); mm.rotation.x = Math.PI / 2; mm.position.set(-3.4, 4.6, 5.2); add(mm);

  // ---------------- buses and police cars
  const bus$ = new Batch(), busGlassLit$ = new Batch(), busGlass$ = new Batch(), wheels$ = new Batch();
  const pol$ = new Batch(), polBlue$ = new Batch(), red$ = new Batch(), blue$ = new Batch();
  const wheel = new THREE.CylinderGeometry(0.5, 0.5, 0.32, 14);
  const local = (x, z, yaw, lx, lz) => [x + lx * Math.cos(yaw) + lz * Math.sin(yaw), z - lx * Math.sin(yaw) + lz * Math.cos(yaw)];
  for (const b of BUSES) {
    bus$.box(b.x, 0.95, b.z, 2.55, 1.3, 12, { rotY: b.yaw });
    bus$.box(b.x, 3.0, b.z, 2.5, 0.35, 11.8, { rotY: b.yaw });
    (b.lit ? busGlassLit$ : busGlass$).box(b.x, 2.2, b.z, 2.58, 1.3, 11.9, { rotY: b.yaw });
    for (const [lx, lz] of [[-1.15, -4], [1.15, -4], [-1.15, 3.8], [1.15, 3.8]]) {
      const [wx, wz] = local(b.x, b.z, b.yaw, lx, lz);
      wheels$.geo(wheel, mat4(THREE, wx, 0.5, wz, 0, b.yaw, Math.PI / 2));
    }
  }
  for (const c of POLICE) {
    pol$.box(c.x, 0.72, c.z, 1.85, 0.7, 4.7, { rotY: c.yaw });
    polBlue$.box(c.x, 0.62, c.z, 1.87, 0.22, 4.72, { rotY: c.yaw });
    const [cx, cz] = local(c.x, c.z, c.yaw, 0, 0.3);
    pol$.box(cx, 1.36, cz, 1.6, 0.58, 2.4, { rotY: c.yaw });
    const [lx1, lz1] = local(c.x, c.z, c.yaw, -0.4, 0.1), [lx2, lz2] = local(c.x, c.z, c.yaw, 0.4, 0.1);
    red$.box(lx1, 1.72, lz1, 0.7, 0.12, 0.25, { rotY: c.yaw }); blue$.box(lx2, 1.72, lz2, 0.7, 0.12, 0.25, { rotY: c.yaw });
    for (const [lx, lz] of [[-0.85, -1.5], [0.85, -1.5], [-0.85, 1.5], [0.85, 1.5]]) {
      const [wx, wz] = local(c.x, c.z, c.yaw, lx, lz);
      wheels$.geo(new THREE.CylinderGeometry(0.33, 0.33, 0.24, 12), mat4(THREE, wx, 0.33, wz, 0, c.yaw, Math.PI / 2));
    }
  }
  add(bus$.mesh(THREE, mBus, { name: 'buses' }));
  const blit = add(busGlassLit$.mesh(THREE, mBusGlass.clone(), { name: 'bus_glass_lit' }));
  if (blit) { blit.material.emissiveIntensity = 0.5; blit.onBeforeRender = () => { const t = performance.now(); blit.material.emissiveIntensity = (Math.sin(t * 0.013) > 0.93 || (t % 5300) < 120) ? 0.05 : 0.5; }; }
  add(busGlass$.mesh(THREE, mBusGlass, { name: 'bus_glass' }));
  add(wheels$.mesh(THREE, mRubber, { name: 'wheels' }));
  add(pol$.mesh(THREE, mPolice, { name: 'police' })); add(polBlue$.mesh(THREE, mPoliceBlue));
  const lr = add(red$.mesh(THREE, mRed, { cast: false })); add(blue$.mesh(THREE, mBlue, { cast: false }));
  if (lr) lr.onBeforeRender = () => { const ph = Math.floor(performance.now() / 180) % 4; mRed.emissiveIntensity = ph === 0 || ph === 2 ? 4 : 0.1; mBlue.emissiveIntensity = ph === 1 ? 4 : 0.1; };

  // ---------------- embassy: wall copings, gate leaves, flags, portico, windows
  const trim$ = new Batch(), iron$ = new Batch(), win$ = new Batch(), flag$ = new Batch();
  for (const [x0, z0, x1, z1] of [[22, -62, 84, -62], [22, -128, 38, -128], [44, -128, 84, -128]]) trim$.box((x0 + x1) / 2, 3.28, z0, x1 - x0 + 0.2, 0.16, 0.8);
  for (const [z0, z1] of [[-62, -86], [-94, -128]]) trim$.box(22, 3.28, (z0 + z1) / 2, 0.8, 0.16, Math.abs(z1 - z0));
  trim$.box(84, 3.28, -95, 0.8, 0.16, 66);
  for (const z of [-85.6, -94.4]) trim$.box(22, 1.9, z, 1.2, 3.8, 1.2); // gate piers
  iron$.box(21.2, 1.25, -83.2, 0.08, 2.5, 3.9, { rotY: -0.95 }); // breached leaves, one hanging
  iron$.box(23.4, 0.95, -95.6, 0.08, 1.9, 3.9, { rotY: 1.3 });
  for (const x of [40.8, 42.9]) for (const z of [-79.2, -84.8]) trim$.box(x, 3.8, z, 0.7, 7.6, 0.7); // portico columns
  trim$.box(42.4, 7.8, -82, 4.2, 0.6, 7.4); trim$.box(44, 7.95, -82, 0.2, 0.3, 34); // pediment and cornice
  for (let z = -68; z > -97; z -= 3.6) { if (Math.abs(z + 82) < 3) continue; for (const y of [2.2, 5.6]) win$.box(43.7, y, z, 0.1, 1.7, 1.3); }
  for (let x = 47; x < 77; x += 3.6) for (const y of [2.2, 5.6]) { win$.box(x, y, -65.7, 1.3, 1.7, 0.1); if (Math.abs(x - 60) > 2.5) win$.box(x, y, -98.3, 1.3, 1.7, 0.1); }
  for (const [x, z] of [[16, -78], [16, -102], [33, -88]]) {
    trim$.geo(new THREE.CylinderGeometry(0.07, 0.11, 10, 8), mat4(THREE, x, 5, z));
    // flag hanging heavy in the rain: slightly folded quad pair
    flag$.box(x, 8.4, z - 0.95, 0.03, 1.5, 1.8, { rotY: 0.08 + j(0.1) });
  }
  add(trim$.mesh(THREE, mPlaster, { name: 'embassy_trim' }));
  add(iron$.mesh(THREE, mPainted, { name: 'gate' }));
  add(win$.mesh(THREE, mShop, { cast: false, name: 'embassy_windows' }));
  const mFlag = std({ color: 0x1f3d5c, roughness: 0.9, side: THREE.DoubleSide });
  add(flag$.mesh(THREE, mFlag, { name: 'flags' }));
  // chandelier + server LEDs
  const glow$ = new Batch(); glow$.box(58, 6.6, -84, 1.6, 0.5, 1.6);
  for (const z of [-69.38, -70.42, -73.38, -74.42]) for (let x = 66.4; x < 76; x += 0.6) glow$.box(x, 0.6 + r() * 1.3, z, 0.04, 0.04, 0.02);
  add(glow$.mesh(THREE, mWarm, { cast: false }));
  const scr$ = new Batch(); scr$.box(77.1, 1.15, -77.2, 0.05, 0.5, 0.85); scr$.box(53, 1.25, -82, 0.05, 0.4, 0.6);
  add(scr$.mesh(THREE, mScreen, { cast: false, name: 'screens' }));

  // ---------------- courtyard garden: hedges, fountain, trees, pergola, lanterns
  const hedge$ = new Batch(), stone$ = new Batch(), wood$ = new Batch(), lantern$ = new Batch();
  for (const [x0, z0, x1, z1] of [[28, -102, 36, -104], [28, -120, 36, -122], [46, -104, 52, -106], [68, -102, 74, -104], [46, -124, 54, -126], [64, -122, 70, -124]]) hedge$.box((x0 + x1) / 2, 1.05, (z0 + z1) / 2, x1 - x0 - 0.3, 0.6, Math.abs(z1 - z0) - 0.3, { su: 0.5, sv: 0.5 });
  stone$.geo(new THREE.CylinderGeometry(3.1, 3.2, 0.72, 32, 1, true), mat4(THREE, 60, 0.36, -113));
  stone$.geo(new THREE.CylinderGeometry(0.5, 0.7, 1.8, 12), mat4(THREE, 60, 0.9, -113));
  stone$.geo(new THREE.CylinderGeometry(1.2, 0.4, 0.3, 16), mat4(THREE, 60, 1.9, -113));
  add(stone$.mesh(THREE, mMarble, { name: 'fountain' }));
  const water = new THREE.Mesh(new THREE.CircleGeometry(3.0, 32), mPuddle); water.rotation.x = -Math.PI / 2; water.position.set(60, 0.55, -113); add(water);
  for (const z of [-109.5, -116, -122.5]) { wood$.box(74, 1.4, z, 0.2, 2.8, 0.2); wood$.box(80.6, 1.4, z, 0.2, 2.8, 0.2); }
  for (let z = -109; z > -123.5; z -= 0.8) wood$.box(77.3, 2.9, z, 7.2, 0.12, 0.12);
  for (const [x, z, rot] of [[38, -108, 0], [38, -118, 0], [54, -100.5, Math.PI / 2], [66, -126.5, Math.PI / 2]]) { wood$.box(x, 0.45, z, 0.5, 0.08, 1.8, { rotY: rot }); wood$.box(x + (rot ? 0 : 0.22), 0.75, z + (rot ? 0.22 : 0), 0.06, 0.5, 1.8, { rotY: rot }); }
  add(wood$.mesh(THREE, mWood, { name: 'pergola_benches' }));
  add(hedge$.mesh(THREE, mHedge, { name: 'hedges' }));
  const grass$ = new Batch(); grass$.flat(53, -114, 50, 22, 0, 0.012); add(grass$.mesh(THREE, mGrass, { cast: false }));
  for (const [x, z] of [[33, -106], [50, -110], [70, -118], [40, -124]]) { lantern$.box(x, 1.4, z, 0.12, 2.8, 0.12); lantern$.box(x, 2.95, z, 0.32, 0.4, 0.32); }
  add(lantern$.mesh(THREE, mPainted));
  const lamps$ = new Batch(); for (const [x, z] of [[33, -106], [50, -110], [70, -118], [40, -124]]) lamps$.box(x, 2.95, z, 0.26, 0.3, 0.26); add(lamps$.mesh(THREE, mWarm, { cast: false }));
  const trunk = new THREE.CylinderGeometry(0.16, 0.24, 3.2, 8); trunk.translate(0, 1.6, 0);
  const crown = new THREE.IcosahedronGeometry(1.9, 1); crown.translate(0, 4.4, 0);
  add(instanced(THREE, trunk, mWood, TREES.map(([x, z]) => ({ x, z, s: 0.9 + r() * 0.3 }))));
  add(instanced(THREE, crown, mHedge, TREES.map(([x, z]) => ({ x, z, ry: r() * 6, sx: 1 + r() * 0.3, sy: 0.85 + r() * 0.3, sz: 1 + r() * 0.3 }))));

  // ---------------- car park: upper decks, ramp, painted columns, tubes, shutter
  const deck$ = new Batch(), stripe$ = new Batch(), tube$ = new Batch();
  for (const y of [6.35, 9.7]) deck$.box(48, y, -153, 48, 0.35, 38, { skipBottom: false });
  for (const y of [3.85, 7.05]) { deck$.box(48, y, -134.2, 48, 1.0, 0.3); deck$.box(24.2, y, -153, 0.3, 1.0, 38); deck$.box(48, y, -171.8, 48, 1.0, 0.3); deck$.box(71.8, y, -153, 0.3, 1.0, 38); }
  for (const x of [24.3, 32, 40, 48, 56, 64, 71.7]) for (const z of [-134.3, -142, -150, -158, -166, -171.7]) deck$.box(x, 6.7, z, 0.6, 6.7, 0.6);
  // ramp to level 1 (view-only, sealed by the barrier and parked car)
  const ramp = new Batch(); ramp.box(0, 0, 0, 9, 0.3, 24.5); const rm = new THREE.Mesh(ramp.build(THREE), mConcrete);
  rm.position.set(66.9, 1.5, -146.5); rm.rotation.x = Math.atan2(3.0, 24); rm.castShadow = rm.receiveShadow = true; add(rm);
  for (const x of [32, 40, 48, 56]) for (const z of [-142, -150, -158, -166]) { stripe$.box(x, 0.45, z, 0.64, 0.3, 0.64); stripe$.box(x, 1.05, z, 0.64, 0.3, 0.64); }
  add(deck$.mesh(THREE, mConcrete, { name: 'car_park_decks' }));
  add(stripe$.mesh(THREE, std({ color: 0xc9a227, roughness: 0.6 }), { name: 'column_paint' }));
  for (let x = 28; x < 70; x += 8) for (const z of [-138, -146, -154, -162, -170]) if (r() > 0.18) tube$.box(x + j(0.5), 2.95, z, 1.4, 0.06, 0.12);
  const mTubeCP = mTube.clone();
  const tm = add(tube$.mesh(THREE, mTubeCP, { cast: false, name: 'car_park_tubes' }));
  if (tm) tm.onBeforeRender = () => { mTubeCP.emissiveIntensity = (performance.now() % 4100) < 90 ? 0.4 : 2.2; };
  // roller shutter on the west wall: rolls up once the garage_door interaction completes
  const shutter$ = new Batch();
  for (let y = 0.1; y < 3.0; y += 0.15) shutter$.box(0, y, 0, 0.06, 0.13, 6.0, { su: 0.5, sv: 0.5 });
  const shutter = new THREE.Mesh(shutter$.build(THREE), mPainted); shutter.castShadow = shutter.receiveShadow = true;
  shutter.position.set(24, 0, -163); add(shutter);
  const drum$ = new Batch(); drum$.box(24.3, 2.85, -163, 0.6, 0.5, 6.4); add(drum$.mesh(THREE, mMetal));
  shutter.onBeforeRender = () => {
    const open = (ctx.state?.interactables || []).some((i) => i.id === 'garage_door' && i.done);
    const target = open ? 2.6 : 0;
    shutter.position.y += (target - shutter.position.y) * 0.04;
    shutter.scale.y = 1 - shutter.position.y / 3.1;
    shutter.updateMatrix();
  };
  shutter.matrixAutoUpdate = true;

  // ---------------- Kestrel lobby: glazing, mullions, revolving doors, desk, elevators
  const glass$ = new Batch(), mull$ = new Batch(), lobby$ = new Batch(), panel$ = new Batch(), elev$ = new Batch();
  for (const [a, b] of [[-18, -6.6], [-3.4, -1.7], [1.7, 3.4], [6.6, 18]]) glass$.box((a + b) / 2, 3.5, -194, b - a, 7, 0.04);
  for (let x = -18; x <= 18.01; x += 2.4) if (Math.abs(x) > 1.6 || Math.abs(x) < 0.1) mull$.box(x, 3.5, -194, 0.12, 7, 0.2);
  mull$.box(0, 7.0, -194, 36, 0.3, 0.3); mull$.box(0, 2.7, -194, 36, 0.12, 0.16);
  for (const x of [-5, 5]) {
    mull$.geo(new THREE.CylinderGeometry(1.6, 1.6, 0.25, 24), mat4(THREE, x, 2.65, -194));
    glass$.geo(new THREE.CylinderGeometry(1.55, 1.55, 2.5, 24, 1, true), mat4(THREE, x, 1.25, -194));
    for (let k = 0; k < 4; k++) mull$.box(x, 1.25, -194, 0.05, 2.5, 3.0, { rotY: k * Math.PI / 4 + 0.3 });
  }
  // shattered centre doors: frames only, glass on the floor
  mull$.box(-1.6, 1.25, -194, 0.1, 2.5, 0.1); mull$.box(1.6, 1.25, -194, 0.1, 2.5, 0.1);
  add(glass$.mesh(THREE, mGlass, { cast: false, name: 'lobby_glass' }));
  add(mull$.mesh(THREE, mMetal, { name: 'lobby_mullions' }));
  lobby$.box(0, 1.15, -204, 8.6, 0.08, 2.2); // desk top
  lobby$.box(0, 3.4, -219.55, 10, 2.4, 0.08); // logo wall panel
  add(lobby$.mesh(THREE, mWood, { name: 'lobby_wood' }));
  for (let x = -14; x <= 14; x += 4) for (let z = -197; z > -219; z -= 4) panel$.box(x, 6.98, z, 2.6, 0.04, 0.5);
  add(panel$.mesh(THREE, mTube, { cast: false, name: 'lobby_ceiling_lights' }));
  for (const x of [-9, -5, 5, 9]) { elev$.box(x, 1.2, -219.55, 1.6, 2.4, 0.06); }
  add(elev$.mesh(THREE, std({ color: 0x8a8d90, roughness: 0.25, metalness: 0.9 }), { name: 'elevators' }));
  const kiosk$ = new Batch(); kiosk$.box(0, 1.6, -218.6, 0.7, 0.45, 0.06); kiosk$.box(-2.6, 1.3, -204, 0.5, 0.32, 0.04); kiosk$.box(2.6, 1.3, -204, 0.5, 0.32, 0.04);
  add(kiosk$.mesh(THREE, mScreen, { cast: false, name: 'lobby_screens' }));
  const shard$ = new Batch(); for (let i = 0; i < 40; i++) shard$.flat(j(2.2), -194 + j(2.5), 0.08 + r() * 0.25, 0.06 + r() * 0.2, r() * 6, 0.02);
  add(shard$.mesh(THREE, std({ color: 0xbfd6e0, roughness: 0.05, metalness: 0.9 }), { cast: false }));
  // plaza sculpture: a broken steel ring on its plinth (landmark from the avenue)
  const ring = new THREE.Mesh(new THREE.TorusGeometry(2.6, 0.28, 12, 40, Math.PI * 1.7), mMetal);
  ring.position.set(-24, 3.4, -190); ring.rotation.set(0, 0.6, 0.3); ring.castShadow = true; add(ring);

  // ---------------- street furniture: bollards, bins, kiosk awning, bus shelter roof
  const furn$ = new Batch();
  for (let z = 14; z > -176; z -= 6.5) { if (r() < 0.45) furn$.box(-12.6, 0.5, z + j(0.8), 0.22, 0.7, 0.22); if (r() < 0.45) furn$.box(12.6, 0.5, z + j(0.8), 0.22, 0.7, 0.22); }
  furn$.box(-19, 2.7, 3.2, 10.4, 0.1, 1.8); furn$.box(16.25, 2.75, 7.75, 5.4, 0.12, 4.6);
  furn$.box(-18.6, 0.6, -58, 0.6, 1.0, 0.6); furn$.box(18.6, 0.6, -40, 0.6, 1.0, 0.6);
  add(furn$.mesh(THREE, mPainted, { name: 'street_furniture' }));
  void mFabric;
}
