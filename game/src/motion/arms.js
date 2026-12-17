// First-person arms (M1). Procedural tactical gloves + combat-shirt sleeves, built from
// lathes, rounded boxes and capsules with generated fabric textures (no DOM, no image
// files). Hands are authored in a canonical "power grip" frame and closed around a
// cylinder of any radius; forearms/upper arms are solved with a two-bone IK each frame.
//
// Canonical hand frame (right hand; the left hand is the same geometry mirrored in X):
//   the gripped cylinder runs along +Y through the origin (index finger at +Y),
//   the palm sits on the +X side facing -X, fingers wrap +X -> -Z (front) -> -X,
//   the thumb starts behind the cylinder (+Z) and wraps the -X side, the wrist is at +Z.
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const ARM = { upper: 0.29, fore: 0.265 };

// ---------------------------------------------------------------- textures (no DOM)
function hash(x, y, seed) {
  let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function valueNoise(x, y, period, seed) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const w = (i) => ((i % period) + period) % period;
  const s = (t) => t * t * (3 - 2 * t);
  const a = hash(w(xi), w(yi), seed), b = hash(w(xi + 1), w(yi), seed);
  const c = hash(w(xi), w(yi + 1), seed), d = hash(w(xi + 1), w(yi + 1), seed);
  const u = s(xf), v = s(yf);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x, y, period, seed, oct = 4) {
  let sum = 0, amp = 0.5, f = 1, norm = 0;
  for (let o = 0; o < oct; o++) { sum += valueNoise(x * f, y * f, period * f, seed + o * 17) * amp; norm += amp; amp *= 0.5; f *= 2; }
  return sum / norm;
}
function dataTex(THREE, data, size, srgb, repeat = 1) {
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = 4;
  t.repeat.set(repeat, repeat);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}
/** Plain-weave fabric normal map with slub noise. */
function weaveNormal(THREE, size = 128, threads = 32, strength = 2.2, seed = 3) {
  const h = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = (x / size) * threads, v = (y / size) * threads;
    const over = (Math.floor(u) + Math.floor(v)) % 2 === 0;
    const warp = Math.sin(Math.PI * (u % 1)), weft = Math.sin(Math.PI * (v % 1));
    const slub = fbm(x / size * 8, y / size * 8, 8, seed, 3);
    h[y * size + x] = (over ? warp * 0.8 + weft * 0.2 : weft * 0.8 + warp * 0.2) * 0.7 + slub * 0.6;
  }
  const d = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const H = (i, j) => h[((j + size) % size) * size + ((i + size) % size)];
    let nx = (H(x - 1, y) - H(x + 1, y)) * strength, ny = (H(x, y - 1) - H(x, y + 1)) * strength, nz = 1;
    const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
    const k = (y * size + x) * 4;
    d[k] = (nx * 0.5 + 0.5) * 255; d[k + 1] = (ny * 0.5 + 0.5) * 255; d[k + 2] = (nz * 0.5 + 0.5) * 255; d[k + 3] = 255;
  }
  return dataTex(THREE, d, size, false);
}
/** Subdued woodland/ranger-green camouflage for the combat shirt, with wear. */
function camoMap(THREE, size = 256) {
  const pal = [[0x4b, 0x50, 0x3c], [0x5f, 0x5b, 0x44], [0x38, 0x3d, 0x2f], [0x72, 0x6c, 0x55], [0x2c, 0x2f, 0x26]];
  const d = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size;
    const a = fbm(u * 4, v * 4, 4, 11), b = fbm(u * 6 + 3, v * 6, 6, 23), c = fbm(u * 10, v * 10 + 5, 10, 41, 3);
    let col = pal[0];
    if (a > 0.56) col = pal[1];
    if (b > 0.6) col = pal[2];
    if (c > 0.66) col = pal[3];
    if (a < 0.36 && b > 0.5) col = pal[4];
    const grime = 0.86 + fbm(u * 24, v * 24, 24, 7, 2) * 0.22;
    const k = (y * size + x) * 4;
    d[k] = Math.min(255, col[0] * grime); d[k + 1] = Math.min(255, col[1] * grime); d[k + 2] = Math.min(255, col[2] * grime); d[k + 3] = 255;
  }
  return dataTex(THREE, d, size, true);
}

function makeMaterials(THREE) {
  const weave = weaveNormal(THREE, 128, 40, 2.4, 3);
  const weaveFine = weaveNormal(THREE, 128, 64, 1.6, 9);
  const camo = camoMap(THREE);
  const sleeve = new THREE.MeshPhysicalMaterial({ color: 0xffffff, map: camo, normalMap: weave, normalScale: new THREE.Vector2(0.55, 0.55), roughness: 0.93, metalness: 0, sheen: 0.45, sheenRoughness: 0.75, sheenColor: new THREE.Color(0x8b8a72) });
  sleeve.map.repeat.set(1.5, 1.5); weave.repeat.set(5, 5);
  const glove = new THREE.MeshPhysicalMaterial({ color: 0x34342e, normalMap: weaveFine, normalScale: new THREE.Vector2(0.45, 0.45), roughness: 0.82, metalness: 0, sheen: 0.35, sheenRoughness: 0.6, sheenColor: new THREE.Color(0x6e6a5c) });
  weaveFine.repeat.set(3, 3);
  const leather = new THREE.MeshStandardMaterial({ color: 0x23221e, roughness: 0.58, metalness: 0 });
  const pad = new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.48, metalness: 0 });
  const strap = new THREE.MeshStandardMaterial({ color: 0x6b5d44, normalMap: weave, normalScale: new THREE.Vector2(0.9, 0.9), roughness: 0.96, metalness: 0 });
  const velcro = new THREE.MeshStandardMaterial({ color: 0x41443a, normalMap: weaveFine, normalScale: new THREE.Vector2(1.4, 1.4), roughness: 1, metalness: 0 });
  const watchCase = new THREE.MeshStandardMaterial({ color: 0x1c1c1b, roughness: 0.38, metalness: 0.3 });
  const watchFace = new THREE.MeshStandardMaterial({ color: 0x0b0d0c, roughness: 0.15, metalness: 0, emissive: 0x2f6e4a, emissiveIntensity: 0.35 });
  const shellHull = new THREE.MeshStandardMaterial({ color: 0x6a1d16, roughness: 0.55, metalness: 0 });
  const brass = new THREE.MeshStandardMaterial({ color: 0xb08a48, roughness: 0.32, metalness: 1 });
  return { sleeve, glove, leather, pad, strap, velcro, watchCase, watchFace, shellHull, brass, textures: [weave, weaveFine, camo] };
}

// ---------------------------------------------------------------- geometry helpers
/** Lathe along +Y with cloth folds; normals fixed across the seam. */
function sleeveGeometry(THREE, profile, { ellipse = 0.86, folds = 1, seed = 1, cuffFrom = 0.7 } = {}) {
  const seg = 28;
  const pts = profile.map(([r, y]) => new THREE.Vector2(r, y));
  const g = new THREE.LatheGeometry(pts, seg);
  const pos = g.attributes.position;
  const yMax = profile[profile.length - 1][1];
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const ang = Math.atan2(z, x), t = y / yMax;
    const bunch = Math.max(0, (t - cuffFrom) / (1 - cuffFrom));
    let k = 1 + folds * (0.035 * Math.sin(3 * ang + t * 9 + seed) + 0.02 * Math.sin(5 * ang - t * 14 + seed * 2)
      + 0.05 * bunch * Math.sin(t * 70 + Math.sin(ang * 2 + seed) * 2.2) * (0.6 + 0.4 * Math.sin(ang * 3)));
    pos.setXYZ(i, x * k, y, z * k * ellipse);
  }
  g.computeVertexNormals();
  const n = g.attributes.normal, rows = profile.length;
  for (let j = 0; j < rows; j++) {
    const a = j, b = seg * rows + j;
    const nx = n.getX(a) + n.getX(b), ny = n.getY(a) + n.getY(b), nz = n.getZ(a) + n.getZ(b), l = Math.hypot(nx, ny, nz) || 1;
    n.setXYZ(a, nx / l, ny / l, nz / l); n.setXYZ(b, nx / l, ny / l, nz / l);
  }
  return g;
}
function capsuleZ(THREE, r, len) {
  const g = new THREE.CapsuleGeometry(r, Math.max(0.001, len - r * 0.9), 6, 12);
  g.rotateX(-Math.PI / 2);          // +Y -> -Z
  g.translate(0, 0, -len / 2);
  return g;
}
function rbox(THREE, w, h, d, r, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const g = new RoundedBoxGeometry(w, h, d, 3, Math.min(r, Math.min(w, h, d) * 0.49));
  if (rx || ry || rz) g.rotateX(rx).rotateY(ry).rotateZ(rz);
  g.translate(x, y, z);
  return g;
}
const strip = (g) => { for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k); return g.index ? g.toNonIndexed() : g; };
const merge = (list) => mergeGeometries(list.map(strip), false);

// ---------------------------------------------------------------- hand
// Finger table: y offset along the grip, segment lengths, radius, base curl scale.
const FINGERS = [
  { name: 'index', y: 0.029, len: [0.043, 0.026, 0.021], r: 0.0094 },
  { name: 'middle', y: 0.0095, len: [0.047, 0.029, 0.022], r: 0.0097 },
  { name: 'ring', y: -0.0105, len: [0.044, 0.027, 0.021], r: 0.0092 },
  { name: 'pinky', y: -0.0295, len: [0.035, 0.021, 0.018], r: 0.0082 },
];
const THUMB = { len: [0.042, 0.033, 0.027], r: [0.0122, 0.0108, 0.0099] };

function buildHand(THREE, mats, mirror) {
  const root = new THREE.Group();
  root.name = mirror ? 'leftHand' : 'rightHand';
  root.matrixAutoUpdate = false;
  const body = new THREE.Group();        // palm block etc., slides with grip radius
  root.add(body);
  if (mirror) root.userData.mirror = true;

  // palm: thickness along X, width along Y, length along Z (knuckles at z=0, heel at +z)
  const palmGeo = merge([
    rbox(THREE, 0.03, 0.086, 0.088, 0.012, 0.016, 0, 0.042),
    rbox(THREE, 0.026, 0.05, 0.03, 0.012, 0.012, 0.02, 0.07, 0, 0.3, 0), // thenar bulge (thumb side)
  ]);
  const palm = new THREE.Mesh(palmGeo, mats.glove);
  body.add(palm);
  // palm leather reinforcement (inner face) + back-of-hand molded panel
  body.add(new THREE.Mesh(rbox(THREE, 0.004, 0.08, 0.07, 0.002, 0.0015, -0.002, 0.045), mats.leather));
  const backPanel = new THREE.Mesh(merge([
    rbox(THREE, 0.006, 0.066, 0.05, 0.003, 0.0315, 0, 0.05),
    rbox(THREE, 0.004, 0.06, 0.006, 0.002, 0.0335, 0, 0.072),
  ]), mats.velcro);
  body.add(backPanel);
  // knuckle guard: plate + four segmented bumps (molded rubber)
  const kn = [rbox(THREE, 0.007, 0.088, 0.026, 0.0035, 0.031, 0, 0.004)];
  for (const f of FINGERS) kn.push(rbox(THREE, 0.011, f.r * 2.05, 0.019, 0.0045, 0.0345, f.y, 0.004));
  body.add(new THREE.Mesh(merge(kn), mats.pad));
  // wrist strap closure on the back of the hand
  body.add(new THREE.Mesh(rbox(THREE, 0.008, 0.07, 0.024, 0.004, 0.028, 0, 0.094), mats.strap));
  body.add(new THREE.Mesh(rbox(THREE, 0.026, 0.08, 0.04, 0.012, 0.016, 0, 0.1), mats.glove));

  const segMats = [mats.glove, mats.glove, mats.leather];
  const fingers = FINGERS.map((f) => {
    const joints = [];
    let parent = body;
    f.len.forEach((L, i) => {
      const j = new THREE.Group();
      if (i === 0) j.position.set(0, f.y, 0); else j.position.set(0, 0, -f.len[i - 1]);
      parent.add(j);
      const m = new THREE.Mesh(capsuleZ(THREE, f.r * (1 - i * 0.06), L), segMats[i]);
      j.add(m);
      if (i === 0) {   // knuckle seam pad on proximal segment
        const p = new THREE.Mesh(rbox(THREE, 0.004, f.r * 1.5, L * 0.5, 0.002, f.r * 0.95, 0, -L * 0.45), mats.pad);
        j.add(p);
      }
      joints.push(j);
      parent = j;
    });
    return { def: f, joints };
  });

  const thumbJoints = [];
  {
    let parent = body;
    THUMB.len.forEach((L, i) => {
      const j = new THREE.Group();
      if (i > 0) j.position.set(0, 0, -THUMB.len[i - 1]);
      parent.add(j);
      j.add(new THREE.Mesh(capsuleZ(THREE, THUMB.r[i], L), i === 2 ? mats.leather : mats.glove));
      thumbJoints.push(j);
      parent = j;
    });
  }

  const hand = { root, body, fingers, thumbJoints, mirror: !!mirror, radius: 0.018, wristLocal: new THREE.Vector3() };
  hand.setGrip = (radius = 0.018, opts = {}) => poseHand(hand, radius, opts);
  hand.setGrip(0.018);
  return hand;
}

/**
 * Close the hand around a cylinder of `radius` (metres) on the grip axis.
 * opts: open 0..1 (relaxes all curls), trigger 0..1 (index finger lifted to a trigger),
 *       thumb 'wrap' | 'along' | 'up' (pistol grip / handguard / pinching), spread.
 */
function poseHand(hand, radius, { open = 0, trigger = 0, thumb = 'wrap', curl = 1 } = {}) {
  hand.radius = radius;
  const R = radius;
  hand.body.position.set(R - 0.002, 0, 0);
  hand.wristLocal.set(R + 0.014, 0, 0.11);
  const closed = 1 - open;
  for (const f of hand.fingers) {
    const Rc = R + f.def.r;
    const a = f.def.len.map((L) => 2 * Math.asin(Math.min(0.999, L / (2 * Rc))));
    let k = closed * curl;
    let base = 0;
    if (f.def.name === 'index' && trigger > 0) { k *= 1 - 0.45 * trigger; base = -0.08 * trigger; }
    const bends = [a[0] / 2 + base, (a[0] + a[1]) / 2, (a[1] + a[2]) / 2];
    // fingers hug the cylinder: MCP sits on its surface
    f.joints[0].position.set(f.def.r + 0.0015 - 0.0015 * open, f.def.y, -0.002);
    f.joints[0].rotation.set(0, bends[0] * k + 0.05 * open, 0);
    f.joints[1].rotation.set(0, Math.min(1.75, bends[1]) * k, 0);
    f.joints[2].rotation.set(0, Math.min(1.3, bends[2]) * k * 0.9, 0);
  }
  // thumb: metacarpal from the thenar pad behind the cylinder
  const tj = hand.thumbJoints;
  tj[0].position.set(0.012, 0.03, 0.062);
  if (thumb === 'along') {        // laid forward along the axis (handguard support)
    tj[0].rotation.set(0.55, 0.95, 0);
    tj[1].rotation.set(0.25, 0.35 * closed, 0);
    tj[2].rotation.set(0.1, 0.25 * closed, 0);
  } else if (thumb === 'up') {    // pinch (charging handle, shells)
    tj[0].rotation.set(0.3, 1.05, 0);
    tj[1].rotation.set(0, -0.2, 0);
    tj[2].rotation.set(0, -0.35, 0);
  } else {                        // wrapped around a pistol grip, tip forward on the far side
    tj[0].rotation.set(0.18, 1.2 - 0.3 * open, 0);
    tj[1].rotation.set(0, -0.55 * closed, 0);
    tj[2].rotation.set(0, -0.4 * closed, 0);
  }
}

// ---------------------------------------------------------------- forearm / upper arm
function buildArm(THREE, mats, left, seed) {
  const fore = new THREE.Group(); fore.matrixAutoUpdate = false;
  const upper = new THREE.Group(); upper.matrixAutoUpdate = false;
  const L1 = ARM.upper, L2 = ARM.fore;
  // forearm sleeve: elbow (y=0) -> cuff (y=L2)
  const foreProfile = [[0.001, -0.02], [0.046, -0.012], [0.052, 0.02], [0.054, 0.07], [0.05, 0.13], [0.045, 0.18], [0.042, 0.215], [0.041, 0.235], [0.043, L2 - 0.022], [0.044, L2 - 0.006], [0.04, L2], [0.036, L2 + 0.002], [0.001, L2 + 0.002]];
  fore.add(new THREE.Mesh(sleeveGeometry(THREE, foreProfile, { seed, cuffFrom: 0.55 }), mats.sleeve));
  // cuff hem band + velcro adjustment tab on the outside of the wrist
  const hem = new THREE.TorusGeometry(0.0415, 0.0045, 8, 28); hem.rotateX(Math.PI / 2); hem.scale(1, 1, 0.88); hem.translate(0, L2 - 0.006, 0);
  fore.add(new THREE.Mesh(hem, mats.sleeve));
  fore.add(new THREE.Mesh(rbox(THREE, 0.006, 0.034, 0.024, 0.003, 0.043, L2 - 0.02, 0, 0, 0, 0.0), mats.velcro));
  // glove gauntlet inside the cuff (wrist), with strap
  const gaunt = new THREE.CylinderGeometry(0.031, 0.035, 0.06, 20, 1, true); gaunt.scale(1, 1, 0.86); gaunt.translate(0, L2 + 0.012, 0);
  fore.add(new THREE.Mesh(gaunt, mats.glove));
  const strapG = new THREE.CylinderGeometry(0.0335, 0.0335, 0.016, 20, 1, true); strapG.scale(1, 1, 0.86); strapG.translate(0, L2 + 0.02, 0);
  fore.add(new THREE.Mesh(strapG, mats.strap));
  if (left) {  // dive watch worn over the sleeve, near the cuff
    const w = new THREE.Group();
    const caseG = new THREE.CylinderGeometry(0.019, 0.02, 0.011, 24); caseG.rotateZ(Math.PI / 2);
    w.add(new THREE.Mesh(caseG, mats.watchCase));
    const faceG = new THREE.CircleGeometry(0.0155, 24); faceG.rotateY(Math.PI / 2); faceG.translate(0.0057, 0, 0);
    w.add(new THREE.Mesh(faceG, mats.watchFace));
    const band = new THREE.TorusGeometry(0.046, 0.0045, 6, 28); band.rotateX(Math.PI / 2); band.scale(1, 1, 0.9);
    const bandM = new THREE.Mesh(band, mats.pad); bandM.scale.set(1, 2.2, 1); bandM.position.set(-0.044, 0, 0);
    w.add(bandM);
    w.position.set(0.044, L2 - 0.055, 0);
    fore.add(w);
  }
  // upper arm: shoulder (y=0) -> elbow (y=L1), plus elbow fill
  const upProfile = [[0.001, -0.02], [0.056, -0.01], [0.062, 0.05], [0.06, 0.15], [0.055, 0.24], [0.052, L1], [0.05, L1 + 0.02], [0.001, L1 + 0.04]];
  upper.add(new THREE.Mesh(sleeveGeometry(THREE, upProfile, { seed: seed + 5, cuffFrom: 0.8, folds: 1.3 }), mats.sleeve));
  const elbow = new THREE.SphereGeometry(0.05, 16, 12); elbow.scale(1, 1, 0.9); elbow.translate(0, L1, 0);
  upper.add(new THREE.Mesh(elbow, mats.sleeve));
  return { fore, upper };
}

// ---------------------------------------------------------------- assembly + IK
/**
 * createArms(THREE) -> {
 *   group,                 // add under the viewmodel rig (camera space)
 *   right, left,           // hands: { root, setGrip(radius, opts), wristLocal }
 *   shell,                 // shotgun shell mesh (child of the left hand)
 *   solve(shoulderR, poleR, shoulderL, poleL)  // after setting right.root.matrix / left.root.matrix
 *   setShadows(bool), dispose()
 * }
 */
export function createArms(THREE) {
  const mats = makeMaterials(THREE);
  const group = new THREE.Group();
  group.name = 'fpArms';
  const right = buildHand(THREE, mats, false);
  const left = buildHand(THREE, mats, true);
  group.add(right.root, left.root);
  const armR = buildArm(THREE, mats, false, 1.3);
  const armL = buildArm(THREE, mats, true, 4.1);
  group.add(armR.fore, armR.upper, armL.fore, armL.upper);

  // shotgun shell held between thumb and index (left hand)
  const shell = new THREE.Group();
  const hull = new THREE.CylinderGeometry(0.0093, 0.0093, 0.052, 14); hull.translate(0, 0.026, 0);
  const base = new THREE.CylinderGeometry(0.0102, 0.0102, 0.016, 14); base.translate(0, 0.004, 0);
  shell.add(new THREE.Mesh(hull, mats.shellHull), new THREE.Mesh(base, mats.brass));
  shell.position.set(-0.012, 0.045, -0.02); shell.rotation.set(0.2, 0, Math.PI / 2 * 0.15);
  shell.visible = false;
  left.body.add(shell);

  const _S = new THREE.Vector3(), _W = new THREE.Vector3(), _E = new THREE.Vector3(), _d = new THREE.Vector3();
  const _p = new THREE.Vector3(), _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3();
  const _x2 = new THREE.Vector3(), _m = new THREE.Matrix4(), _mirror = new THREE.Matrix4().makeScale(-1, 1, 1), _hx = new THREE.Vector3();

  /** Orient `obj` so local +Y runs from a to b; local +X faces `side` (twist). */
  function placeBone(obj, a, b, side) {
    _y.subVectors(b, a).normalize();
    _x.copy(side).addScaledVector(_y, -side.dot(_y));
    if (_x.lengthSq() < 1e-6) _x.set(1, 0, 0).addScaledVector(_y, -_y.x);
    _x.normalize();
    _z.crossVectors(_x, _y);
    _m.makeBasis(_x, _y, _z).setPosition(a);
    obj.matrix.copy(_m);
    obj.matrixWorldNeedsUpdate = true;
  }

  function solveOne(hand, arm, shoulder, pole, mirror) {
    _W.copy(hand.wristLocal).applyMatrix4(hand.root.matrix);
    _S.copy(shoulder);
    const L1 = ARM.upper, L2 = ARM.fore;
    _d.subVectors(_W, _S);
    let dist = _d.length();
    const maxR = (L1 + L2) * 0.985;
    if (dist > maxR) { _S.addScaledVector(_d, (dist - maxR) / dist); dist = maxR; }   // shoulder protracts
    dist = Math.max(dist, Math.abs(L1 - L2) + 0.02);
    _d.subVectors(_W, _S).normalize();
    const a = (L1 * L1 - L2 * L2 + dist * dist) / (2 * dist);
    const h = Math.sqrt(Math.max(0, L1 * L1 - a * a));
    _p.copy(pole).addScaledVector(_d, -pole.dot(_d));
    if (_p.lengthSq() < 1e-8) _p.set(mirror ? -1 : 1, -1, 0).addScaledVector(_d, -_d.y);
    _p.normalize();
    _E.copy(_S).addScaledVector(_d, a).addScaledVector(_p, h);
    // twist: velcro tab / watch face toward the back of the hand
    // column 0 of the (possibly mirrored) hand matrix is the back-of-hand direction
    _hx.setFromMatrixColumn(hand.root.matrix, 0).normalize();
    _x2.copy(_p).negate().lerp(_hx, 0.5);
    placeBone(arm.upper, _S, _E, _x2);
    placeBone(arm.fore, _E, _W, _hx);
  }

  const api = {
    group, right, left, shell, materials: mats,
    /** The left hand root matrix must already include the mirror; use setHandMatrix. */
    setHandMatrix(hand, m) {
      hand.root.matrix.copy(m);
      if (hand.mirror) hand.root.matrix.multiply(_mirror);
      hand.root.matrixWorldNeedsUpdate = true;
    },
    solve(shoulderR, poleR, shoulderL, poleL) {
      solveOne(right, armR, shoulderR, poleR, false);
      solveOne(left, armL, shoulderL, poleL, true);
    },
    setShadows(on) {
      group.traverse((o) => { if (o.isMesh) { o.castShadow = on; o.receiveShadow = on; } });
    },
    dispose() {
      group.traverse((o) => { if (o.isMesh) o.geometry.dispose(); });
      for (const k of Object.keys(mats)) if (mats[k]?.dispose) mats[k].dispose();
      for (const t of mats.textures) t.dispose();
    },
  };
  return api;
}
