// R-90 Longbow — .338 bolt-action: round action on a 20 MOA rail, fluted heavy barrel with a
// large brake, FDE composite stock with near-vertical grip and adjustable cheek riser,
// 5-rd detachable box magazine, 8x riflescope with exposed turrets.
import { rrect } from './builder.js';
import { pistolGrip, triggerGroup, swivel, muzzleBrake, riflescope, redDot, holo, raisedIrons } from './parts.js';

export function buildSniper(b, mag, bolt, opt) {
  const B = 0.05, aR = 0.0175;
  // action (round receiver) + recoil lug + bottom metal
  const act = [[-0.14, B - aR, 0.004], [0.068, B - aR, 0.006], [0.07, B + aR, 0.012], [-0.14, B + aR, 0.006]];
  b.profile('metal', act, 0.027, { x: -0.0045, bevel: 0.006 });
  b.profile('metal', act, 0.008, { x: 0.0135, holes: [rrect(-0.045, B + 0.003, 0.075, 0.017, 0.003)], hr: 0.003, bevel: 0.002 });
  b.rail('metal', -0.15, 0.06, B + aR - 0.002, 0.021);
  const yRail = B + aR - 0.002 + 0.0055;
  b.profile('metal', [[-0.09, 0.002, 0.002], [0.012, 0.002, 0.002], [0.014, 0.022, 0], [-0.094, 0.022, 0]], 0.03, { bevel: 0.0015 }); // bottom metal
  b.rbox('steel', 0.008, 0.004, 0.02, 0.0, B + aR + 0.0005, 0.07, 0.0015); // safety
  // barrel: heavy fluted profile + brake
  const zb = -0.68;
  b.lathe('steel', [[0, zb], [0.0098, zb], [0.0098, -0.44], [0.0122, -0.36], [0.0132, -0.2], [0.0132, -0.14], [0, -0.14]], { y: B, seg: b.hi ? 24 : 8 });
  if (b.hi) for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2; b.box('dark', 0.0035, 0.0012, 0.2, Math.cos(a) * 0.0122, B + Math.sin(a) * 0.0122, -0.52, { rz: a + Math.PI / 2 }); }
  const muzzleZ = muzzleBrake(b, zb + 0.004, B, { len: 0.075, h: 0.028, w: 0.03, ports: 3 });
  // FDE stock: forend (free-float channel), action area, grip, butt
  const fy0 = B - 0.04;
  b.profile('tan', [[-0.43, B - 0.004, 0.006], [-0.13, B - 0.004, 0], [-0.1, B - 0.006, 0], [0.012, B - 0.006, 0], [0.012, 0.004, 0], [-0.1, 0.0, 0.01], [-0.2, fy0, 0.012], [-0.43, fy0 + 0.004, 0.012]], 0.052, { bevel: 0.009 });
  const stock = [
    [0.012, B - 0.006, 0], [0.06, B - 0.006, 0.01], [0.1, 0.034, 0.02], [0.305, 0.036, 0.01], [0.31, -0.088, 0.008], [0.268, -0.088, 0.01], [0.26, -0.048, 0.012],
    [0.18, -0.03, 0.02], [0.1, -0.012, 0.02], [0.075, 0.004, 0.006], [0.012, 0.004, 0],
  ];
  b.profile('tan', stock, 0.042, { bevel: 0.007, holes: [[[0.13, 0.016, 0.008], [0.24, 0.018, 0.008], [0.238, -0.03, 0.01], [0.15, -0.016, 0.01]]], hr: 0.008 });
  // adjustable cheek riser on two posts
  b.profile('tan', [[0.11, 0.06, 0.008], [0.27, 0.062, 0.008], [0.275, 0.078, 0.006], [0.125, 0.082, 0.012]], 0.036, { bevel: 0.006 });
  for (const z of [0.15, 0.24]) b.cyl('steel', 0.003, 0.03, 0, 0.048, z, 'y', { seg: 8 });
  b.profile('rubber', [[0.305, 0.04, 0.004], [0.33, 0.042, 0.004], [0.33, -0.092, 0.004], [0.305, -0.09, 0.004]], 0.046, { bevel: 0.004 });
  b.profile('polymer', [[0.296, 0.039, 0.002], [0.305, 0.04, 0.002], [0.305, -0.09, 0.002], [0.296, -0.088, 0.002]], 0.043, { bevel: 0.0015 }); // spacer
  const grip = pistolGrip(b, 0.026, 0.006, { mat: 'tan', tan: 0.12, len: 0.098, depth: 0.036, texture: false });
  triggerGroup(b, -0.034, 0.02, 0.004, { drop: 0.032, width: 0.012 });
  swivel(b, 0, fy0 - 0.004, -0.38, { R: 0.008, ry: 0 });
  swivel(b, 0, -0.07, 0.27, { R: 0.008, ry: 0 });
  if (b.hi) for (const z of [-0.12, -0.02]) b.cyl('steel', 0.004, 0.054, 0, 0.012, z, 'x', { seg: 10 }); // action screws
  // 5-rd detachable box magazine
  mag.profile('metal', [[-0.086, 0.016, 0.002], [-0.03, 0.016, 0.002], [-0.03, -0.03, 0.003], [-0.088, -0.03, 0.003]], 0.03, { bevel: 0.0018 });
  mag.profile('metal', [[-0.092, -0.026, 0.003], [-0.026, -0.026, 0.003], [-0.026, -0.038, 0.004], [-0.092, -0.038, 0.004]], 0.034, { bevel: 0.002 });
  if (mag.hi) mag.box('brass', 0.011, 0.011, 0.05, 0, 0.022, -0.058);
  // bolt: body in the port, shroud, handle with tactical knob (bolt group origin on the bore at the rear)
  bolt.lathe('steel', [[0, -0.1], [0.0102, -0.1], [0.0102, 0.06], [0, 0.06]], { y: B, seg: b.hi ? 16 : 6 });
  bolt.lathe('steel', [[0, 0.06], [0.0145, 0.062], [0.0155, 0.07], [0.012, 0.09], [0, 0.092]], { y: B, seg: b.hi ? 18 : 6 }); // shroud
  bolt.cyl('steel', 0.0042, 0.05, 0.03, B - 0.008, 0.058, 'x', { seg: 10, rz: -0.55 });
  bolt.lathe('steel', [[0, -0.012], [0.009, -0.01], [0.0105, 0.0], [0.009, 0.012], [0, 0.014]], { x: 0.054, y: B - 0.023, z: 0.06, rz: 0, seg: b.hi ? 16 : 6 }); // knob
  if (b.hi) for (let i = 0; i < 4; i++) bolt.box('steel', 0.0012, 0.0035, 0.008, 0.0102, B + 0.003, -0.075 + i * 0.016, {});
  // optic
  let sight;
  if (opt === 'reddot') sight = redDot(b, -0.03, yRail).eye;
  else if (opt === 'holo') sight = holo(b, -0.03, yRail).eye;
  else if (opt === 'iron') sight = raisedIrons(b, 0.04, -0.13, yRail, yRail, yRail + 0.03).eye;
  else sight = riflescope(b, -0.045, yRail, { mag: opt === 'scope4x' ? 4 : 8 }).eye;
  return {
    muzzle: [0, B, muzzleZ], sight: [sight.x, sight.y, sight.z], leftHand: [0, fy0 - 0.008, -0.33], rightHand: [grip.x, grip.y, grip.z],
    eject: [0.022, B + 0.004, -0.05], magOrigin: [0, 0.016, -0.058], boltOrigin: [0, B, 0.06], boltTravel: 0.1, boltKind: 'boltAction', boltLift: 1.05,
    length: 0.33 - muzzleZ, eyeRelief: 0.085,
  };
}
