// M3 Breacher — 12 ga pump: milled receiver with ejection port and side-saddle, walnut
// pistol-grip stock and grooved pump forend, 7+1 tube, standoff breaching muzzle,
// ghost-ring rear and blade front sight with a tritium insert.
import { rrect } from './builder.js';
import { triggerGroup, swivel } from './parts.js';

export function buildShotgun(b, mag, bolt, opt) {
  const B = 0.056, rTop = 0.074;
  // receiver: core + right wall with the ejection port
  const rec = [[-0.205, 0.004, 0.003], [0.03, 0.004, 0], [0.034, 0.05, 0.006], [0.026, rTop, 0.006], [-0.17, rTop, 0.012], [-0.205, 0.066, 0.004]];
  b.profile('metal', rec, 0.026, { x: -0.003, bevel: 0.0018 });
  b.profile('metal', rec, 0.006, { x: 0.013, holes: [rrect(-0.075, 0.048, 0.075, 0.022, 0.003)], hr: 0.003, bevel: 0.0014 });
  b.profile('dark', rrect(-0.075, 0.048, 0.078, 0.024, 0), 0.002, { x: 0.0096, bevel: 0 });
  b.profile('dark', rrect(-0.11, 0.004, 0.12, 0.003, 0), 0.02, { bevel: 0 }); // loading port shadow
  // safety on the tang, slide release, pins
  b.rbox('steel', 0.01, 0.005, 0.012, 0, rTop + 0.002, 0.012, 0.002);
  b.rbox('steel', 0.004, 0.012, 0.006, -0.0165, 0.012, -0.03, 0.0015);
  for (const z of [-0.04, -0.005]) b.pin('steel', 0.0022, 0.032, 0.012, z);
  if (b.hi) for (const s of [-1, 1]) { b.screw('steel', 0.002, s * 0.016, 0.06, -0.19, s); b.screw('steel', 0.002, s * 0.016, 0.06, 0.012, s); }
  triggerGroup(b, -0.062, -0.004, 0.004, { drop: 0.03, width: 0.013 });
  // walnut stock with integral pistol grip
  const stock = [
    [0.028, rTop - 0.002, 0.004], [0.16, 0.062, 0.03], [0.325, 0.072, 0.006], [0.332, -0.07, 0.006], [0.29, -0.066, 0.02],
    [0.17, -0.03, 0.04], [0.1, -0.022, 0.012], [0.088, -0.094, 0.01], [0.074, -0.108, 0.006], [0.036, -0.108, 0.006],
    [0.03, -0.096, 0.004], [0.022, -0.06, 0.012], [0.026, -0.03, 0.012], [0.004, 0.004, 0.006], [0.028, 0.004, 0],
  ];
  b.profile('wood', stock, 0.04, { bevel: 0.009, curve: b.hi ? 5 : 2 });
  b.profile('rubber', [[0.326, 0.076, 0.004], [0.348, 0.078, 0.004], [0.354, -0.074, 0.004], [0.332, -0.075, 0.004]], 0.044, { bevel: 0.004 });
  b.extrude('metal', rrect(0.055, 0, 0.034, 0.03, 0.006), 0.004, { plane: 'zx', y: -0.108 }); // grip cap
  swivel(b, 0, -0.06, 0.29, { R: 0.008, ry: 0 });
  // barrel, magazine tube, standoff muzzle
  b.lathe('steel', [[0, -0.565], [0.0118, -0.565], [0.0118, -0.24], [0.0135, -0.23], [0.0135, -0.2], [0, -0.2]], { y: B });
  b.lathe('steel', [[0, -0.5], [0.0112, -0.5], [0.0112, -0.205], [0, -0.205]], { y: 0.024 });
  b.lathe('metal', [[0, -0.53], [0.0095, -0.53], [0.0118, -0.524], [0.0118, -0.5], [0.0112, -0.496], [0, -0.496]], { y: 0.024 }); // tube cap
  b.rbox('metal', 0.026, 0.05, 0.02, 0, 0.042, -0.49, 0.004); // barrel clamp
  b.cyl('steel', 0.005, 0.03, 0, 0.042, -0.49, 'x', { seg: 10 });
  // breaching standoff with teeth
  const zm = -0.565;
  b.lathe('metal', [[0, zm - 0.03], [0.0145, zm - 0.03], [0.0155, zm - 0.02], [0.0155, zm + 0.004], [0.0125, zm + 0.008], [0, zm + 0.008]], { y: B });
  for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2; b.box('metal', 0.008, 0.0045, 0.012, Math.cos(a) * 0.0128, B + Math.sin(a) * 0.0128, zm - 0.034, { rz: a + Math.PI / 2 }); }
  for (let i = 0; i < 6; i++) { const a = (i + 0.5) / 6 * Math.PI * 2; b.box('dark', 0.004, 0.0032, 0.014, Math.cos(a) * 0.0156, B + Math.sin(a) * 0.0156, zm - 0.012, { rz: a + Math.PI / 2 }); }
  b.cyl('dark', 0.0095, 0.002, 0, B, zm - 0.03, 'z', { seg: 16 });
  // sights: ghost ring (rear, on the receiver) + blade front with tritium
  const lineY = rTop + 0.022;
  b.profile('metal', [[-0.012, rTop - 0.002, 0.002], [0.02, rTop - 0.002, 0.002], [0.018, rTop + 0.006, 0.002], [-0.01, rTop + 0.006, 0.002]], 0.03, { bevel: 0.0015 });
  b.extrude('metal', [[-0.0125, rTop + 0.004, 0.002], [0.0125, rTop + 0.004, 0.002], [0.0125, lineY + 0.006, 0.004], [0.0058, lineY + 0.0075, 0.004], [-0.0058, lineY + 0.0075, 0.004], [-0.0125, lineY + 0.006, 0.004]], 0.006, { plane: 'xy', z: 0.008, holes: [[[-0.0034, lineY - 0.0034, 0.0033], [0.0034, lineY - 0.0034, 0.0033], [0.0034, lineY + 0.0034, 0.0033], [-0.0034, lineY + 0.0034, 0.0033]]], hr: 0, bevel: 0.001 });
  b.profile('metal', [[-0.556, B + 0.008, 0], [-0.524, B + 0.008, 0], [-0.53, lineY - 0.004, 0.003], [-0.548, lineY + 0.0005, 0.002], [-0.556, lineY + 0.0005, 0.001]], 0.0032, { bevel: 0.0006 });
  b.lathe('metal', [[0, -0.56], [0.0135, -0.56], [0.0135, -0.53], [0, -0.53]], { y: B, seg: b.hi ? 20 : 8 }); // sight band
  b.cyl('brass', 0.0013, 0.0012, 0, lineY - 0.0016, -0.5466, 'z', { seg: 8 }); // brass bead insert
  // side saddle with four shells (left)
  b.rbox('polymer', 0.006, 0.03, 0.1, -0.0175, 0.04, -0.1, 0.002);
  for (let i = 0; i < 4; i++) {
    const z = -0.135 + i * 0.024;
    b.cyl('hull', 0.0105, 0.05, -0.026, 0.035, z, 'y', { seg: b.hi ? 14 : 6 });
    b.cyl('brass', 0.0112, 0.012, -0.026, 0.066, z, 'y', { seg: b.hi ? 14 : 6 });
  }
  // pump forend (moving 'bolt'): grooved walnut around the tube + action bars
  const zf0 = -0.4, zf1 = -0.225, fy = 0.03;
  const prof = [[0, zf0], [0.017, zf0], [0.021, zf0 + 0.008]];
  const grooves = b.hi ? 7 : 0;
  for (let i = 0; i < grooves; i++) { const z = zf0 + 0.03 + i * 0.016; prof.push([0.0235, z], [0.0235, z + 0.01], [0.0215, z + 0.0115], [0.0215, z + 0.0145], [0.0235, z + 0.016]); }
  prof.push([0.0235, zf1 - 0.02], [0.021, zf1 - 0.006], [0.018, zf1], [0, zf1]);
  bolt.lathe('wood', prof, { y: fy, sy: 1.05, seg: b.hi ? 22 : 8 });
  for (const s of [-1, 1]) bolt.box('wood', 0.003, 0.006, 0.17, s * 0.0135, 0.034, zf1 + 0.075); // action bars (merged into the forend mesh)
  // single shell used by the reload animation (hidden until needed)
  mag.cyl('hull', 0.0105, 0.058, 0, 0, -0.03, 'z', { seg: b.hi ? 14 : 6 });
  mag.cyl('brass', 0.0112, 0.012, 0, 0, 0.004, 'z', { seg: b.hi ? 14 : 6 });
  void opt;
  return {
    muzzle: [0, B, zm - 0.034], sight: [0, lineY, 0.008 + 0.12], leftHand: [0, fy - 0.026, -0.31], rightHand: [0, -0.052, 0.05],
    eject: [0.02, 0.048, -0.075], magOrigin: [0, 0.02, -0.1], boltOrigin: [0, fy, -0.31], boltTravel: 0.085, boltKind: 'pump',
    onBolt: ['leftHand'], magHidden: true, magKind: 'shell', length: 0.354 - (zm - 0.034),
  };
}
