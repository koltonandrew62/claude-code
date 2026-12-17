// P17 Warden — 9 mm striker pistol: polymer frame with accessory rail, undercut square
// trigger guard and textured grip, steel slide (the 'bolt') with front/rear cocking
// serrations, top ejection port showing the barrel hood, three-dot tritium sights.
import { rrect } from './builder.js';

export function buildPistol(b, mag, bolt, opt) {
  const A = Math.tan(20 * Math.PI / 180);
  // frame: dust cover with rail + grip
  const frame = [[-0.128, 0.016, 0.004], [0.04, 0.016, 0.0], [0.05, 0.012, 0.006], [0.058, 0.0, 0.01],
    [0.05 + A * 0.02, -0.02, 0.01], [0.048 + A * 0.1, -0.1, 0.006], [0.05 + A * 0.112, -0.112, 0.003], [0.004 + A * 0.112, -0.112, 0.004], [0.0 + A * 0.1, -0.1, 0.006],
    [0.002 + A * 0.06, -0.06, 0.012], [-0.004 + A * 0.04, -0.04, 0.008], [0.0 + A * 0.02, -0.02, 0.012], [-0.004, 0.002, 0.004], [-0.062, 0.002, 0.004],
    [-0.068, -0.006, 0.004], [-0.128, -0.006, 0.004]];
  b.profile('polymer', frame, 0.028, { bevel: 0.0045 });
  // rail slots on the dust cover
  for (let i = 0; i < 3; i++) b.box('dark', 0.022, 0.0035, 0.0045, 0, -0.0055, -0.118 + i * 0.012);
  // trigger guard (square, undercut)
  b.profile('polymer', [[-0.07, 0.004, 0], [-0.07, -0.024, 0.004], [-0.06, -0.03, 0.002], [-0.006 + A * 0.03, -0.03, 0.006], [0.0, 0.0, 0], [-0.012, 0.0, 0], [-0.016, -0.024, 0.003], [-0.062, -0.024, 0.003], [-0.064, 0.0, 0]], 0.012, { bevel: 0.002 });
  b.box('polymer', 0.004, 0.006, 0.008, 0, -0.027, -0.071, { rx: 0.4 });
  // trigger with safety blade
  b.profile('polymer', [[-0.04, 0.002, 0], [-0.033, 0.002, 0], [-0.034, -0.008, 0.004], [-0.029, -0.02, 0.003], [-0.034, -0.021, 0.002], [-0.04, -0.01, 0.004]], 0.0065, { bevel: 0.001 });
  b.box('steel', 0.0018, 0.008, 0.0018, 0, -0.012, -0.034);
  // grip texture pads + front strap grooves + beavertail
  if (b.hi) for (const s of [-1, 1]) {
    b.profile('rubber', [[0.008 + A * 0.03, -0.03, 0.004], [0.044 + A * 0.03, -0.03, 0.004], [0.044 + A * 0.098, -0.098, 0.004], [0.008 + A * 0.098, -0.098, 0.004]], 0.0018, { x: s * 0.0136, bevel: 0.0006 });
  }
  // controls: slide stop, takedown, mag release (left side)
  b.rbox('steel', 0.003, 0.005, 0.03, -0.0148, 0.012, -0.022, 0.0012);
  b.rbox('steel', 0.003, 0.004, 0.008, -0.0146, 0.008, -0.058, 0.0012);
  b.rbox('polymer', 0.004, 0.009, 0.007, -0.0145, -0.008, 0.002, 0.0015);
  b.pin('steel', 0.0016, 0.028, 0.006, 0.012);
  // barrel crown + guide rod visible at the muzzle (static)
  b.lathe('steel', [[0.0048, -0.131], [0.0072, -0.131], [0.0074, -0.128], [0.0074, -0.06], [0.0048, -0.06]], { y: 0.034, seg: b.hi ? 18 : 6 });
  b.cyl('dark', 0.0046, 0.002, 0, 0.034, -0.1298, 'z', { seg: 12 });
  // slide (moving) — origin at the slide's rear face on the bore line
  const sTop = 0.047, sBot = 0.018, zf = -0.13, zr = 0.054;
  bolt.profile('metal', [[zf, sBot, 0.002], [zr, sBot, 0.002], [zr, sTop - 0.004, 0.003], [zr - 0.004, sTop, 0.002], [zf + 0.012, sTop, 0.004], [zf, sTop - 0.01, 0.006]], 0.0245, { bevel: 0.0022, holes: [] });
  // ejection port: dark cut + barrel hood (steel) filling it
  bolt.extrude('steel', rrect(-0.025, 0.0, 0.034, 0.012, 0.0015), 0.003, { plane: 'zx', y: sTop + 0.0003, x: 0.0035, bevel: 0.0006 });
  bolt.box('steel', 0.0018, 0.003, 0.012, 0.0122, sTop - 0.0045, -0.025); // extractor
  // serrations: raised ridges front and rear
  for (const s of [-1, 1]) {
    for (let i = 0; i < (bolt.hi ? 8 : 0); i++) bolt.box('metal', 0.0009, 0.018, 0.0016, s * 0.0124, 0.034, zr - 0.006 - i * 0.0035, { rx: 0 });
    for (let i = 0; i < (bolt.hi ? 5 : 0); i++) bolt.box('metal', 0.0009, 0.015, 0.0016, s * 0.0124, 0.035, zf + 0.018 + i * 0.0035);
  }
  // muzzle face
  bolt.cyl('metal', 0.0088, 0.002, 0, 0.034, zf - 0.0004, 'z', { seg: b.hi ? 18 : 6 });
  // sights: rear notch (two dots) + front post (one dot)
  const lineY = sTop + 0.0058;
  bolt.extrude('steel', [[-0.0085, sTop - 0.001, 0.001], [0.0085, sTop - 0.001, 0.001], [0.0085, lineY + 0.0016, 0.0015], [0.0018, lineY + 0.0016, 0], [0.0018, lineY - 0.0022, 0.0006], [-0.0018, lineY - 0.0022, 0.0006], [-0.0018, lineY + 0.0016, 0], [-0.0085, lineY + 0.0016, 0.0015]], 0.008, { plane: 'xy', z: zr - 0.008, bevel: 0.0008 });
  bolt.profile('steel', [[zf + 0.008, sTop - 0.001, 0.001], [zf + 0.016, sTop - 0.001, 0.001], [zf + 0.015, lineY + 0.0005, 0.001], [zf + 0.009, lineY + 0.0005, 0.001]], 0.0032, { bevel: 0.0005 });
  bolt.cyl('tritium', 0.0009, 0.0008, 0.0048, lineY - 0.0008, zr - 0.0118, 'z', { seg: 8 });
  bolt.cyl('tritium', 0.0009, 0.0008, -0.0048, lineY - 0.0008, zr - 0.0118, 'z', { seg: 8 });
  bolt.cyl('tritium', 0.0009, 0.0008, 0, lineY - 0.0012, zf + 0.0158, 'z', { seg: 8 });
  // magazine: steel body inside the grip + polymer base pad
  const M = (u, v, r) => [u + A * v, -v, r];
  mag.profile('metal', [M(0.006, -0.012, 0.002), M(0.036, -0.012, 0.002), M(0.038, 0.108, 0.002), M(0.006, 0.108, 0.002)], 0.0215, { bevel: 0.001 });
  mag.profile('polymer', [M(0.002, 0.108, 0.002), M(0.044, 0.108, 0.003), M(0.046, 0.122, 0.004), M(0.0, 0.12, 0.004)], 0.026, { bevel: 0.002 });
  if (mag.hi) mag.box('brass', 0.0085, 0.0085, 0.019, 0, 0.0145, 0.014 - A * 0.012);
  void opt;
  return {
    muzzle: [0, 0.034, zf - 0.002], sight: [0, lineY, zr + 0.22], leftHand: [-0.012, -0.06, 0.028], rightHand: [0, -0.055, 0.03 + A * 0.055],
    eject: [0.012, sTop, -0.025], magOrigin: [0, 0.0, 0.0], boltOrigin: [0, 0.034, zr], boltTravel: 0.03, boltKind: 'slide', length: zr - zf + 0.002,
  };
}
