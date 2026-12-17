// K9 Stinger — compact 9 mm SMG: short-stroke upper with ejection port, polymer lower with
// flared magwell, short M-LOK handguard with angled foregrip, side-folding skeleton stock,
// 4-prong flash hider, slightly curved 32-rd stick magazine.
import { rrect } from './builder.js';
import { pistolGrip, triggerGroup, swivel, flashHider, redDot, holo, riflescope, foldedIrons, raisedIrons } from './parts.js';
import { octHandguard } from './rifle.js';

export function buildSmg(b, mag, bolt, opt) {
  const B = 0.05, yRail = 0.074, railTop = yRail + 0.0055;
  const upper = [[-0.165, 0.028, 0.002], [0.074, 0.028, 0], [0.078, 0.058, 0.01], [0.064, 0.074, 0.004], [-0.165, 0.074, 0.002]];
  b.profile('metal', upper, 0.022, { x: -0.004, bevel: 0.0014 });
  b.profile('metal', upper, 0.008, { x: 0.011, holes: [rrect(-0.05, 0.05, 0.046, 0.016, 0.002)], hr: 0.002, bevel: 0.0012 });
  b.profile('dark', rrect(-0.05, 0.05, 0.048, 0.018, 0), 0.002, { x: 0.0062, bevel: 0 });
  // non-reciprocating side charging handle (left) + rear T handle
  b.rbox('metal', 0.04, 0.007, 0.01, 0, 0.068, 0.08, 0.002);
  b.rbox('polymer', 0.012, 0.009, 0.02, -0.021, 0.05, -0.13, 0.002);
  // polymer lower: magwell ahead of the guard
  const lower = [[-0.112, 0.028, 0], [0.07, 0.028, 0], [0.072, 0.012, 0.006], [0.056, 0.0, 0.006], [-0.052, 0.0, 0], [-0.054, -0.04, 0.003], [-0.106, -0.04, 0.003], [-0.114, -0.01, 0.005]];
  b.profile('polymer', lower, 0.03, { bevel: 0.002 });
  b.profile('polymer', [[-0.11, -0.033, 0.002], [-0.05, -0.033, 0.002], [-0.049, -0.044, 0.002], [-0.111, -0.044, 0.002]], 0.035, { bevel: 0.002 });
  b.profile('dark', rrect(-0.08, -0.03, 0.05, 0.022, 0.002), 0.024, { bevel: 0 });
  for (const [z, y] of [[-0.104, 0.022], [0.062, 0.02], [-0.03, 0.012], [-0.012, 0.014]]) b.pin('steel', 0.002, 0.03, y, z);
  b.profile('metal', [[0.004, 0.02, 0.002], [0.024, 0.018, 0.002], [0.024, 0.024, 0.002], [0.004, 0.024, 0.002]], 0.0025, { x: -0.0162 });
  b.profile('metal', [[0.004, 0.02, 0.002], [0.02, 0.018, 0.002], [0.02, 0.024, 0.002], [0.004, 0.024, 0.002]], 0.0025, { x: 0.0162 }); // ambi safety
  b.cyl('metal', 0.0042, 0.034, 0, 0.022, 0.006, 'x', { seg: 12 });
  b.cyl('steel', 0.0042, 0.004, 0.017, 0.006, -0.048, 'x', { seg: 12 });
  triggerGroup(b, -0.052, 0.002, 0.0, { drop: 0.028, mat: 'polymer', width: 0.012 });
  const grip = pistolGrip(b, 0.004, 0.003, { len: 0.1 });
  // barrel, handguard, flash hider
  b.lathe('steel', [[0, -0.31], [0.0085, -0.31], [0.0085, -0.165], [0, -0.165]], { y: B });
  octHandguard(b, -0.292, -0.165, B, 0.021, { pitch: 0.036 });
  b.lathe('metal', [[0, -0.169], [0.022, -0.169], [0.022, -0.158], [0, -0.158]], { y: B, seg: b.hi ? 24 : 8 });
  b.rail('metal', -0.29, 0.066, yRail, 0.021);
  const muzzleZ = flashHider(b, -0.308, B, 0.0105, 0.048);
  // angled foregrip
  const fg = [[-0.27, B - 0.019, 0.002], [-0.2, B - 0.019, 0.002], [-0.205, B - 0.03, 0.01], [-0.255, B - 0.052, 0.008], [-0.276, B - 0.05, 0.006], [-0.278, B - 0.03, 0.006]];
  b.profile('polymer', fg, 0.03, { bevel: 0.006 });
  b.extrude('metal', rrect(-0.235, 0, 0.07, 0.014, 0.002), 0.004, { plane: 'zx', y: B - 0.0215 });
  swivel(b, 0.026, B - 0.005, -0.2, { R: 0.008, ry: 0, rx: Math.PI / 2 });
  // side-folding skeleton stock (extended)
  b.rbox('metal', 0.03, 0.05, 0.022, 0, 0.044, 0.088, 0.004); // hinge block
  b.cyl('steel', 0.004, 0.06, 0.0, 0.044, 0.088, 'y', { seg: 10 });
  for (const [y0, y1] of [[0.062, 0.064], [0.026, 0.0]]) {
    const len = 0.17, dy = y1 - y0;
    for (const s of [-1, 1]) b.cyl('metal', 0.0052, Math.hypot(len, dy), s * 0.011, (y0 + y1) / 2, 0.099 + len / 2, 'z', { seg: b.hi ? 10 : 5, rx: -Math.atan2(dy, len) });
  }
  b.profile('polymer', [[0.245, 0.082, 0.006], [0.27, 0.084, 0.004], [0.27, -0.034, 0.004], [0.25, -0.03, 0.006], [0.258, 0.0, 0.004], [0.258, 0.05, 0.004]], 0.04, { bevel: 0.004 });
  b.profile('rubber', [[0.268, 0.086, 0.004], [0.28, 0.087, 0.004], [0.28, -0.037, 0.004], [0.268, -0.036, 0.004]], 0.042, { bevel: 0.0035 });
  b.rbox('polymer', 0.026, 0.012, 0.07, 0, 0.072, 0.205, 0.004); // cheek strap
  swivel(b, 0, -0.03, 0.26, { R: 0.007, ry: 0 });
  // bolt (seen in port)
  bolt.rbox('steel', 0.0055, 0.016, 0.07, 0.0068, 0.05, -0.046, 0.0012);
  bolt.box('steel', 0.0012, 0.003, 0.01, 0.0098, 0.05, -0.07);
  // 32-rd 9 mm magazine, slight curve
  const magPts = [[-0.104, 0.026, 0.002], [-0.059, 0.026, 0.002], [-0.058, -0.06, 0.02], [-0.063, -0.14, 0.02], [-0.07, -0.185, 0.004], [-0.112, -0.18, 0.004], [-0.106, -0.12, 0.02], [-0.103, -0.04, 0.004]];
  mag.profile('metal', magPts, 0.022, { bevel: 0.0018 });
  mag.profile('metal', [[-0.115, -0.176, 0.002], [-0.066, -0.181, 0.002], [-0.065, -0.194, 0.003], [-0.117, -0.188, 0.003]], 0.026, { bevel: 0.0025 });
  if (mag.hi) {
    for (const s of [-1, 1]) for (let i = 0; i < 3; i++) mag.cyl('brass', 0.0018, 0.0012, s * 0.0109, -0.07 - i * 0.03, -0.068 - i * 0.002, 'x', { seg: 8 }); // witness holes
    mag.box('brass', 0.008, 0.008, 0.019, 0, 0.029, -0.088);
  }
  let sight;
  if (opt === 'reddot') sight = redDot(b, -0.03, railTop).eye;
  else if (opt === 'iron') sight = raisedIrons(b, 0.05, -0.28, railTop, railTop, railTop + 0.029).eye;
  else if (opt === 'scope4x' || opt === 'scope8x') sight = riflescope(b, -0.04, railTop, { mag: 4 }).eye;
  else sight = holo(b, -0.035, railTop).eye;
  if (opt !== 'iron') foldedIrons(b, 0.052, -0.282, railTop);
  return {
    muzzle: [0, B, muzzleZ], sight: [sight.x, sight.y, sight.z], leftHand: [0, B - 0.04, -0.245], rightHand: [grip.x, grip.y, grip.z],
    eject: [0.018, 0.05, -0.05], magOrigin: [0, 0.026, -0.082], boltOrigin: [0.0068, 0.05, -0.046], boltTravel: 0.05, boltKind: 'carrier', length: 0.28 - muzzleZ,
  };
}
