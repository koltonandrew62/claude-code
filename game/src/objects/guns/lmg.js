// H60 Anvil — 5.56 belt-fed LMG: riveted stamped receiver with hinged feed cover and rail,
// heavy barrel with folding carry handle and slotted heat shield, gas tube, folded bipod,
// 100-rd polymer box with the belt running up into the feed tray, fixed skeleton stock.
import { rrect } from './builder.js';
import { pistolGrip, triggerGroup, swivel, flashHider, foldedBipod, redDot, holo, riflescope, raisedIrons } from './parts.js';

export function buildLmg(b, mag, bolt, opt) {
  const B = 0.064, W = 0.05;
  // receiver box
  const rec = [[-0.2, 0.004, 0.004], [0.082, 0.004, 0.004], [0.09, 0.03, 0.008], [0.09, 0.09, 0.006], [-0.2, 0.09, 0.004]];
  b.profile('metal', rec, W, { bevel: 0.002 });
  // feed cover (raised, with rail) + hinge
  b.profile('metal', [[-0.19, 0.089, 0.004], [-0.005, 0.089, 0.004], [-0.008, 0.104, 0.006], [-0.18, 0.106, 0.008]], W - 0.004, { bevel: 0.003 });
  b.cyl('steel', 0.004, W + 0.004, 0, 0.096, -0.004, 'x', { seg: 10 });
  b.rail('metal', -0.175, -0.015, 0.1055, 0.021);
  b.rbox('steel', 0.012, 0.01, 0.018, -W / 2 + 0.002, 0.094, 0.004, 0.002); // cover latch
  // stamped panel detail: rivets + raised trunnion plate
  if (b.hi) for (const s of [-1, 1]) {
    b.profile('metal', rrect(-0.165, 0.05, 0.06, 0.07, 0.004), 0.002, { x: s * (W / 2 + 0.0006), bevel: 0.0006 });
    for (const [z, y] of [[-0.185, 0.02], [-0.185, 0.078], [-0.145, 0.02], [-0.145, 0.078], [0.03, 0.02], [0.06, 0.02], [0.03, 0.078], [0.06, 0.078], [-0.06, 0.012]]) {
      b.cyl('steel', 0.0022, 0.002, s * (W / 2 + 0.0008), y, z, 'x', { seg: 8 });
    }
  }
  // feed port on the left, ejection port on the right underside
  b.profile('dark', rrect(-0.095, 0.068, 0.05, 0.022, 0.002), 0.002, { x: -W / 2 - 0.0002, bevel: 0 });
  b.extrude('dark', rrect(-0.085, 0, 0.06, 0.02, 0.002), 0.002, { plane: 'zx', y: 0.0035 });
  // charging handle slot on the right
  b.profile('dark', rrect(-0.06, 0.06, 0.14, 0.009, 0.003), 0.002, { x: W / 2 + 0.0002, bevel: 0 });
  triggerGroup(b, -0.04, 0.018, 0.004, { drop: 0.032, width: 0.014 });
  const grip = pistolGrip(b, 0.026, 0.006, { width: 0.032 });
  // stock: fixed skeleton with shoulder strap and buffer
  b.lathe('metal', [[0, 0.088], [0.019, 0.088], [0.019, 0.12], [0, 0.12]], { y: 0.052 });
  const st = [[0.11, 0.084, 0.006], [0.35, 0.088, 0.006], [0.352, -0.052, 0.006], [0.31, -0.05, 0.01], [0.15, 0.012, 0.02], [0.11, 0.022, 0.006]];
  b.profile('polymer', st, 0.044, { bevel: 0.005, holes: [[[0.17, 0.064, 0.006], [0.31, 0.066, 0.008], [0.31, -0.024, 0.01], [0.2, 0.02, 0.012]]], hr: 0.008 });
  b.profile('rubber', [[0.348, 0.092, 0.004], [0.366, 0.093, 0.004], [0.366, -0.057, 0.004], [0.348, -0.055, 0.004]], 0.048, { bevel: 0.004 });
  b.rbox('polymer', 0.02, 0.02, 0.05, 0, -0.03, 0.3, 0.004); // rear monopod grip
  swivel(b, 0, -0.045, 0.33, { R: 0.008, ry: 0 });
  // barrel, trunnion, heat shield, gas tube, carry handle
  b.lathe('metal', [[0, -0.235], [0.024, -0.235], [0.024, -0.2], [0, -0.2]], { y: B, seg: b.hi ? 24 : 8 });
  b.lathe('steel', [[0, -0.62], [0.0105, -0.62], [0.0105, -0.48], [0.0128, -0.47], [0.0128, -0.235], [0, -0.235]], { y: B });
  if (b.hi) for (let i = 0; i < 8; i++) b.lathe('steel', [[0.0128, -0.45 + i * 0.022], [0.0148, -0.447 + i * 0.022], [0.0148, -0.437 + i * 0.022], [0.0128, -0.434 + i * 0.022]], { y: B, seg: 18 }); // cooling rings
  const shieldHoles = [];
  for (let i = 0; i < 4; i++) shieldHoles.push(rrect(-0.255 - i * 0.03, 0, 0.018, 0.012, 0.004));
  b.extrude('metal', rrect(-0.3, 0, 0.13, 0.03, 0.004), 0.0025, { plane: 'zx', y: B + 0.018, holes: shieldHoles, hr: 0.004 });
  for (const s of [-1, 1]) b.box('metal', 0.0025, 0.016, 0.13, s * 0.016, B + 0.01, -0.3);
  b.cyl('steel', 0.0075, 0.29, 0, B - 0.03, -0.38, 'z', { seg: b.hi ? 12 : 6 }); // gas tube
  b.rbox('metal', 0.026, 0.05, 0.03, 0, B - 0.017, -0.52, 0.004); // gas block / bipod mount
  b.profile('polymer', [[-0.34, B - 0.012, 0.004], [-0.235, B - 0.012, 0.004], [-0.235, B - 0.05, 0.008], [-0.34, B - 0.05, 0.008]], 0.05, { bevel: 0.006 }); // lower handguard
  // folding carry handle (stowed flat on the left)
  b.rbox('metal', 0.02, 0.026, 0.028, -0.004, B + 0.02, -0.39, 0.004);
  b.rbox('polymer', 0.014, 0.016, 0.12, -0.03, B + 0.006, -0.4, 0.005, { rz: 0.3 });
  b.cyl('steel', 0.004, 0.036, -0.016, B + 0.014, -0.39, 'x', { seg: 10, rz: 0.3 });
  foldedBipod(b, -0.52, B - 0.042, 0.24);
  const muzzleZ = flashHider(b, -0.616, B, 0.0118, 0.055);
  // charging handle (moving) on the right
  bolt.rbox('steel', 0.012, 0.008, 0.016, W / 2 + 0.006, 0.06, -0.02, 0.002);
  bolt.cyl('steel', 0.0055, 0.022, W / 2 + 0.016, 0.06, -0.02, 'x', { seg: 10 });
  // 100-rd box + belt (detachable group)
  const bx = -0.034, bw = 0.07;
  mag.profile('polymer', [[-0.165, 0.012, 0.004], [-0.04, 0.012, 0.004], [-0.04, -0.12, 0.012], [-0.06, -0.135, 0.008], [-0.16, -0.135, 0.008], [-0.168, -0.12, 0.012]], bw, { x: bx, bevel: 0.006 });
  mag.profile('polymer', [[-0.15, -0.135, 0.004], [-0.055, -0.135, 0.004], [-0.058, -0.142, 0.004], [-0.147, -0.142, 0.004]], bw - 0.02, { x: bx, bevel: 0.002 }); // base rib
  if (mag.hi) {
    mag.profile('polymer', rrect(-0.103, -0.06, 0.09, 0.1, 0.008), 0.002, { x: bx - bw / 2 - 0.0005, bevel: 0.0008 });
    mag.box('dark', 0.004, 0.06, 0.012, bx - bw / 2 - 0.0012, -0.06, -0.103); // round count window
  }
  // belt: rounds + links arcing from the box mouth into the feed port
  const n = mag.hi ? 7 : 3;
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1), y = 0.016 + t * 0.054, x = -W / 2 - 0.02 + t * 0.02 - Math.sin(t * Math.PI) * 0.012;
    for (const dz of mag.hi ? [-0.012, 0.0] : [-0.006]) {
      mag.cyl('brass', 0.0048, 0.044, x, y, -0.095 + dz, 'z', { seg: mag.hi ? 10 : 5 });
      if (mag.hi) mag.box('steel', 0.011, 0.012, 0.006, x, y, -0.095 + dz + 0.02);
    }
  }
  let sight;
  if (opt === 'reddot') sight = redDot(b, -0.09, 0.111).eye;
  else if (opt === 'holo') sight = holo(b, -0.095, 0.111).eye;
  else if (opt === 'scope4x' || opt === 'scope8x') sight = riflescope(b, -0.1, 0.111, { mag: 4 }).eye;
  else {
    // leaf rear on the cover + hooded front post on the gas block
    const lineY = 0.132;
    b.rbox('metal', 0.026, 0.008, 0.03, 0, 0.11, 0.0, 0.002);
    b.extrude('metal', [[-0.011, 0.112, 0.002], [0.011, 0.112, 0.002], [0.009, lineY + 0.007, 0.004], [-0.009, lineY + 0.007, 0.004]], 0.005, { plane: 'xy', z: 0.004, holes: [[[-0.0024, lineY - 0.0024, 0.0023], [0.0024, lineY - 0.0024, 0.0023], [0.0024, lineY + 0.0024, 0.0023], [-0.0024, lineY + 0.0024, 0.0023]]], hr: 0, bevel: 0.0008 });
    b.profile('metal', [[-0.545, B + 0.006, 0.002], [-0.505, B + 0.006, 0.002], [-0.512, lineY - 0.012, 0.006], [-0.54, lineY - 0.012, 0.006]], 0.024, { bevel: 0.002 });
    b.extrude('metal', [[-0.012, lineY - 0.014, 0.002], [0.012, lineY - 0.014, 0.002], [0.012, lineY + 0.006, 0.008], [-0.012, lineY + 0.006, 0.008]], 0.012, { plane: 'xy', z: -0.53, holes: [[[-0.0085, lineY - 0.011, 0.003], [0.0085, lineY - 0.011, 0.003], [0.0085, lineY + 0.004, 0.006], [-0.0085, lineY + 0.004, 0.006]]], hr: 0, bevel: 0.0012 });
    b.box('steel', 0.0022, 0.016, 0.003, 0, lineY - 0.008, -0.53);
    sight = { x: 0, y: lineY, z: 0.12 };
  }
  return {
    muzzle: [0, B, muzzleZ], sight: [sight.x, sight.y, sight.z], leftHand: [0, B - 0.058, -0.29], rightHand: [grip.x, grip.y, grip.z],
    eject: [0.01, 0.0, -0.085], magOrigin: [bx, 0.012, -0.1], boltOrigin: [W / 2 + 0.006, 0.06, -0.02], boltTravel: 0.11, boltKind: 'charging',
    length: 0.366 - muzzleZ,
  };
}
