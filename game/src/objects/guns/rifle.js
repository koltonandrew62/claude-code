// VK-12 Carbine — 14.5" gas carbine, monolithic flat-top upper, free-float octagonal
// M-LOK handguard, three-port brake, collapsible stock, curved polymer 30-rd magazine.
import { rrect } from './builder.js';
import { pistolGrip, triggerGroup, swivel, muzzleBrake, redDot, holo, riflescope, foldedIrons, raisedIrons } from './parts.js';

export const RIFLE_DEFAULT_OPTIC = 'reddot';

/** Free-float octagonal M-LOK handguard around the bore axis. */
export function octHandguard(b, z0, z1, B, half = 0.023, o = {}) {
  const side = half * 2 * Math.tan(Math.PI / 8), len = z1 - z0, zc = (z0 + z1) / 2, t = 0.0026;
  const slots = [];
  const n = Math.max(1, Math.floor((len - 0.03) / (o.pitch ?? 0.04)));
  for (let i = 0; i < n; i++) slots.push(rrect(z0 + 0.024 + i * (o.pitch ?? 0.04) + 0.016, 0, 0.032, 0.0074, 0.0036));
  for (const s of [-1, 1]) {
    b.profile('metal', rrect(zc, B, len, side + 0.0012, 0), t, { x: s * (half - t / 2), holes: slots.map((h) => h.map(([a, c, r]) => [a, c + B, r])), hr: 0.0036, bevel: 0.0006 });
  }
  b.extrude('metal', rrect(zc, 0, len, side + 0.0012, 0), t, { plane: 'zx', y: B - half + t / 2, holes: slots, hr: 0.0036, bevel: 0.0006 });
  b.extrude('metal', rrect(zc, 0, len, side + 0.0012, 0), t, { plane: 'zx', y: B + half - t / 2, bevel: 0.0006 });
  const rr = (half - t / 2) * Math.SQRT1_2;
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) b.box('metal', side + 0.0016, t, len, sx * rr, B + sy * rr, zc, { rz: -sx * sy * Math.PI / 4 });
  // front edge ring so the tube does not read as paper-thin
  if (b.hi) b.lathe('metal', [[half * 0.84, z0 - 0.003], [half * 1.06, z0 - 0.003], [half * 1.06, z0 + 0.004], [half * 0.84, z0 + 0.004]], { y: B, seg: 8, rz: Math.PI / 8 });
}

export function buildRifle(b, mag, bolt, opt) {
  const B = 0.056; // bore axis height above grip top
  const yRail = 0.0805, railTop = yRail + 0.0055;
  // ---- upper receiver: core + right wall with ejection port ----
  const upper = [[-0.128, 0.032, 0], [0.092, 0.032, 0], [0.092, 0.066, 0.004], [0.08, 0.0805, 0.003], [-0.128, 0.0805, 0]];
  b.profile('metal', upper, 0.024, { x: -0.004, bevel: 0.0014 });
  b.profile('metal', upper, 0.008, { x: 0.012, holes: [rrect(-0.032, 0.054, 0.056, 0.017, 0.002)], hr: 0.002, bevel: 0.0012 });
  b.profile('dark', rrect(-0.032, 0.054, 0.058, 0.019, 0), 0.002, { x: 0.0072, bevel: 0 });
  // brass deflector + dust cover rod
  b.profile('metal', [[0.002, 0.048, 0], [0.02, 0.048, 0.002], [0.02, 0.07, 0.004], [0.006, 0.07, 0]], 0.006, { x: 0.017, bevel: 0.0015 });
  b.cyl('steel', 0.0012, 0.064, 0.0165, 0.0435, -0.032, 'z', { seg: 6 });
  // charging handle (T)
  b.rbox('metal', 0.044, 0.007, 0.011, 0, 0.0735, 0.096, 0.002);
  b.rbox('metal', 0.008, 0.006, 0.02, -0.02, 0.073, 0.09, 0.0015);
  // ---- lower receiver ----
  const lower = [[-0.126, 0.032, 0], [0.088, 0.032, 0], [0.09, 0.012, 0.005], [0.07, 0.0, 0.006], [0.004, 0.0, 0], [-0.056, 0.0, 0], [-0.058, -0.03, 0.002], [-0.122, -0.03, 0.002], [-0.128, -0.006, 0.004]];
  b.profile('metal', lower, 0.03, { bevel: 0.0016 });
  b.profile('metal', [[-0.124, -0.024, 0.002], [-0.056, -0.024, 0.002], [-0.055, -0.034, 0.002], [-0.125, -0.034, 0.002]], 0.034, { bevel: 0.0018 }); // flared magwell
  b.profile('dark', rrect(-0.0895, -0.02, 0.06, 0.02, 0.002), 0.0236, { bevel: 0 }); // magwell mouth shadow
  // controls and pins
  for (const [z, y] of [[-0.119, 0.026], [0.08, 0.024], [-0.032, 0.012], [-0.012, 0.014]]) b.pin('steel', 0.0022, 0.03, y, z);
  b.profile('metal', [[0.004, 0.02, 0.002], [0.026, 0.018, 0.002], [0.026, 0.024, 0.002], [0.004, 0.024, 0.002]], 0.0025, { x: -0.0162 }); // safety lever
  b.cyl('metal', 0.0042, 0.003, -0.016, 0.022, 0.006, 'x', { seg: 12 });
  b.profile('metal', [[-0.06, 0.018, 0.002], [-0.036, 0.016, 0.002], [-0.036, 0.024, 0.002], [-0.058, 0.026, 0.002]], 0.0025, { x: -0.0162 }); // bolt catch
  b.cyl('steel', 0.0044, 0.004, 0.0158, 0.01, -0.052, 'x', { seg: 12 }); // mag release
  if (b.hi) { b.screw('steel', 0.0018, 0.0155, 0.07, 0.06, 1); b.screw('steel', 0.0018, -0.0165, 0.07, 0.06, -1); }
  triggerGroup(b, -0.056, 0.004, 0.0, { drop: 0.03 });
  const grip = pistolGrip(b, 0.004, 0.003);
  // ---- buffer tube + stock ----
  b.lathe('metal', [[0, 0.086], [0.0175, 0.086], [0.0175, 0.098], [0.0148, 0.1], [0.0148, 0.296], [0, 0.296]], { y: 0.051 });
  b.lathe('steel', [[0.0152, 0.094], [0.019, 0.094], [0.019, 0.1], [0.0152, 0.1]], { y: 0.051, seg: b.hi ? 12 : 6 }); // castle nut
  const stock = [[0.16, 0.036, 0.004], [0.17, 0.073, 0.006], [0.297, 0.08, 0.004], [0.297, -0.046, 0.004], [0.278, -0.044, 0.006], [0.215, 0.012, 0.01], [0.168, 0.028, 0.004]];
  b.profile('polymer', stock, 0.044, { bevel: 0.005, holes: [[[0.228, 0.03, 0.006], [0.272, 0.024, 0.006], [0.272, -0.018, 0.008]]], hr: 0.006 });
  b.profile('rubber', [[0.296, 0.082, 0.004], [0.312, 0.083, 0.004], [0.312, -0.05, 0.004], [0.296, -0.048, 0.004]], 0.046, { bevel: 0.004 });
  b.rbox('polymer', 0.012, 0.012, 0.03, 0, 0.026, 0.19, 0.003); // adjustment latch
  swivel(b, 0, -0.04, 0.27, { R: 0.008, ry: 0 });
  // ---- barrel, gas block, handguard, brake ----
  b.lathe('steel', [[0, -0.47], [0.0092, -0.47], [0.0092, -0.33], [0.0105, -0.325], [0.0105, -0.12], [0, -0.12]], { y: B });
  b.rbox('steel', 0.024, 0.026, 0.022, 0, B + 0.004, -0.33, 0.003); // gas block (seen through slots)
  b.cyl('steel', 0.0035, 0.2, 0, B + 0.013, -0.225, 'z', { seg: 6 }); // gas tube
  octHandguard(b, -0.4, -0.128, B, 0.023);
  b.lathe('metal', [[0, -0.132], [0.024, -0.132], [0.024, -0.12], [0, -0.12]], { y: B, seg: b.hi ? 24 : 8 }); // barrel nut collar
  b.rail('metal', -0.398, 0.086, yRail, 0.021);
  if (b.hi) {
    b.cyl('steel', 0.0048, 0.006, -0.0258, B - 0.008, -0.36, 'x', { seg: 12 }); // QD cup
    b.cyl('dark', 0.0025, 0.0062, -0.0262, B - 0.008, -0.36, 'x', { seg: 8 });
    b.box('metal', 0.018, 0.018, 0.012, 0, B - 0.031, -0.385, { rx: 0.5 }); // hand stop
  }
  swivel(b, -0.03, B - 0.008, -0.36, { R: 0.009, ry: 0, rx: Math.PI / 2 });
  const muzzleZ = muzzleBrake(b, -0.468, B, { len: 0.058 });
  // ---- bolt carrier (moving) seen through the port ----
  bolt.rbox('steel', 0.006, 0.0175, 0.09, 0.0082, 0.054, -0.026, 0.0012);
  bolt.box('steel', 0.0012, 0.0035, 0.012, 0.0112, 0.054, -0.052);
  if (bolt.hi) bolt.cyl('steel', 0.0045, 0.004, 0.0115, 0.054, -0.012, 'x', { seg: 10 });
  // ---- curved 30 round polymer magazine ----
  const magPts = [[-0.122, 0.03, 0.002], [-0.059, 0.03, 0.002], [-0.058, -0.03, 0.006], [-0.064, -0.09, 0.03], [-0.079, -0.146, 0.03], [-0.094, -0.178, 0.004],
    [-0.157, -0.166, 0.004], [-0.142, -0.13, 0.03], [-0.129, -0.07, 0.03], [-0.123, -0.02, 0.004]];
  mag.profile('polymer', magPts, 0.0232, { bevel: 0.0025 });
  mag.profile('polymer', [[-0.161, -0.162, 0.002], [-0.09, -0.175, 0.002], [-0.088, -0.188, 0.003], [-0.163, -0.175, 0.003]], 0.027, { bevel: 0.003 });
  if (mag.hi) {
    for (const s of [-1, 1]) {
      mag.profile('polymer', [[-0.137, -0.105, 0.004], [-0.077, -0.112, 0.004], [-0.088, -0.158, 0.004], [-0.146, -0.148, 0.004]], 0.0015, { x: s * 0.0119, bevel: 0.0006 });
      for (let i = 0; i < 5; i++) mag.box('polymer', 0.0014, 0.0016, 0.052, s * 0.0124, -0.11 - i * 0.009, -0.108 - i * 0.0016, { rx: 0.18 });
    }
    mag.box('brass', 0.0095, 0.0095, 0.05, 0, 0.033, -0.088); // top round
  }
  // ---- optic ----
  let sight;
  if (opt === 'holo') sight = holo(b, -0.012, railTop).eye;
  else if (opt === 'iron') sight = raisedIrons(b, 0.066, -0.385, railTop, railTop, railTop + 0.029).eye;
  else if (opt === 'scope8x' || opt === 'scope4x') sight = riflescope(b, -0.02, railTop, { mag: opt === 'scope8x' ? 8 : 4 }).eye;
  else sight = redDot(b, -0.026, railTop).eye;
  if (opt !== 'iron') foldedIrons(b, 0.07, -0.388, railTop);
  return {
    muzzle: [0, B, muzzleZ], sight: [sight.x, sight.y, sight.z], leftHand: [0, B - 0.032, -0.29], rightHand: [grip.x, grip.y, grip.z],
    eject: [0.02, 0.054, -0.03], magOrigin: [0, 0.03, -0.09], boltOrigin: [0.0082, 0.054, -0.026], boltTravel: 0.075, boltKind: 'carrier', length: 0.312 - muzzleZ,
  };
}
