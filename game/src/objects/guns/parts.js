// Shared weapon parts (O2): optics, iron sights, muzzle devices, grips, triggers, swivels.
// Every function draws into a GunBuilder and returns useful positions.
import { rrect } from './builder.js';

const TAN18 = Math.tan(18 * Math.PI / 180);

/** Polymer AR-style pistol grip whose top front sits at (z0, yTop). Returns grip centre. */
export function pistolGrip(b, z0 = -0.004, yTop = 0.004, o = {}) {
  const len = o.len ?? 0.104, depth = o.depth ?? 0.034, ang = o.tan ?? TAN18, w = o.width ?? 0.03;
  const P = (u, v, r) => [z0 + u + ang * v, yTop - v, r];
  const pts = [
    P(-0.002, 0, 0.002), P(depth + 0.016, 0, 0.004), P(depth + 0.004, 0.018, 0.012), P(depth + 0.006, 0.06, 0.02),
    P(depth + 0.002, len - 0.006, 0.006), P(depth + 0.006, len, 0.004), P(-0.004, len + 0.002, 0.004), P(-0.002, len - 0.008, 0.008),
    P(-0.006, 0.075, 0.012), P(0.0, 0.062, 0.006), P(-0.006, 0.048, 0.012), P(0.0, 0.034, 0.006), P(-0.004, 0.02, 0.008),
  ];
  b.profile(o.mat || 'polymer', pts, w, { bevel: o.bevel ?? 0.0065, curve: b.hi ? 4 : 2 });
  if (b.hi && o.texture !== false) {
    // stippled panel suggestion: shallow raised pads on both sides
    for (const s of [-1, 1]) {
      const pad = [P(0.006, 0.03, 0.004), P(depth - 0.004, 0.03, 0.004), P(depth - 0.006, len - 0.016, 0.004), P(0.004, len - 0.016, 0.004)];
      b.profile(o.padMat || 'rubber', pad, 0.002, { bevel: 0.0007, x: s * (w / 2 - 0.0006) });
    }
  }
  const c = P(depth / 2, len * 0.5);
  return { x: 0, y: c[1], z: c[0] };
}

/** Trigger guard loop + curved trigger blade. Trigger pivot near (zT, yTop). */
export function triggerGroup(b, zFront, zBack, yTop, o = {}) {
  const drop = o.drop ?? 0.03, w = o.width ?? 0.011;
  const outer = [[zFront, yTop + 0.004, 0], [zFront - 0.002, yTop - drop + 0.006, 0.006], [zFront + 0.006, yTop - drop, 0.006], [zBack, yTop - drop + 0.002, 0.004], [zBack + 0.004, yTop + 0.004, 0]];
  const t = 0.0042;
  const inner = [[zFront + t, yTop - 0.0005, 0.002], [zFront + t - 0.001, yTop - drop + t + 0.006, 0.006], [zFront + t + 0.006, yTop - drop + t, 0.006], [zBack - t * 0.6, yTop - drop + t + 0.002, 0.004], [zBack - t * 0.4, yTop - 0.0005, 0.002]];
  b.profile(o.mat || 'metal', outer, w, { holes: [inner], hr: 0, bevel: 0.0012 });
  // trigger blade (crescent)
  const zt = zFront + (zBack - zFront) * 0.42, yt = yTop;
  const blade = [[zt - 0.002, yt + 0.002, 0], [zt + 0.003, yt + 0.002, 0], [zt + 0.002, yt - 0.01, 0.004], [zt + 0.006, yt - 0.02, 0.003], [zt + 0.002, yt - 0.021, 0.002], [zt - 0.002, yt - 0.012, 0.004]];
  b.profile('steel', blade, 0.0055, { bevel: 0.0009 });
  return { z: zt, y: yt - 0.012 };
}

/** Rear sling swivel loop. */
export function swivel(b, x, y, z, o = {}) {
  b.torus('steel', o.R ?? 0.009, o.r ?? 0.0016, x, y, z, { ry: o.ry ?? Math.PI / 2, rx: o.rx ?? 0 });
  if (b.hi) b.cyl('steel', 0.0035, 0.006, x, y + (o.R ?? 0.009) + 0.002, z, 'y', { seg: 8 });
}

/** Muzzle brake with through-ports. Returns muzzle z. zBack is where it threads on. */
export function muzzleBrake(b, zBack, y, o = {}) {
  const len = o.len ?? 0.06, h = o.h ?? 0.022, w = o.w ?? 0.022, z0 = zBack - len;
  const holes = [];
  const ports = o.ports ?? 3;
  for (let i = 0; i < ports; i++) {
    const zc = z0 + 0.012 + i * ((len - 0.028) / Math.max(1, ports - 1));
    holes.push(rrect(zc, y + 0.0005, 0.0065 - i * 0.0008, h * 0.62, 0.002));
  }
  b.profile(o.mat || 'steel', rrect((z0 + zBack) / 2, y, len, h, 0.004), w, { holes, hr: 0.0018, bevel: 0.0018 });
  b.cyl('dark', h * 0.28, 0.003, 0, y, z0 - 0.0002, 'z', { seg: 12 });
  b.lathe(o.mat || 'steel', [[0, zBack - 0.002], [h * 0.42, zBack - 0.002], [h * 0.42, zBack + 0.008], [0, zBack + 0.008]], { y, seg: b.hi ? 16 : 6 });
  if (b.hi) b.cyl('dark', h * 0.24, 0.004, 0, y + h * 0.42, z0 + len * 0.3, 'y', { seg: 8 }); // top compensator port
  return z0;
}

/** 4-prong flash hider. Returns muzzle z. */
export function flashHider(b, zBack, y, r = 0.0105, len = 0.05, mat = 'steel') {
  const z0 = zBack - len;
  b.lathe(mat, [[0, z0 + len * 0.45], [r * 0.62, z0 + len * 0.45], [r * 0.95, z0 + len * 0.5], [r, z0 + len * 0.62], [r, zBack - 0.006], [r * 1.1, zBack - 0.004], [r * 1.1, zBack], [0, zBack]], { y });
  const n = 4;
  for (let i = 0; i < n; i++) {
    const a = (i + 0.5) * Math.PI * 2 / n;
    b.box(mat, 0.0042, 0.0042, len * 0.55, Math.cos(a) * r * 0.82, y + Math.sin(a) * r * 0.82, z0 + len * 0.28, { rz: a });
  }
  b.cyl('dark', r * 0.55, 0.002, 0, y, z0 + len * 0.45 - 0.0008, 'z', { seg: 10 });
  return z0;
}

/** Compact tube red dot on a cantilever mount. Base sits on a rail top at yRail. Returns eye/axis info. */
export function redDot(b, z, yRail, o = {}) {
  const ax = yRail + (o.height ?? 0.044), r = 0.0165, len = 0.062, zf = z - len / 2, zr = z + len / 2;
  // mount
  b.profile('metal', [[zf + 0.008, yRail, 0], [zr - 0.004, yRail, 0], [zr - 0.004, yRail + 0.012, 0.002], [zr - 0.012, ax - r + 0.004, 0.004], [zf + 0.014, ax - r + 0.004, 0.004], [zf + 0.006, yRail + 0.012, 0.002]], 0.026, { bevel: 0.0015 });
  b.box('dark', 0.03, 0.006, 0.012, 0, yRail + 0.004, z, {});
  if (b.hi) { b.cyl('steel', 0.004, 0.005, 0.0155, yRail + 0.006, z, 'x', { seg: 10 }); b.cyl('steel', 0.0028, 0.004, -0.0145, yRail + 0.006, z, 'x', { seg: 8 }); }
  // body tube with hood
  b.lathe('metal', [[0, zf - 0.004], [r * 0.9, zf - 0.004], [r + 0.0012, zf - 0.002], [r + 0.0012, zf + 0.01], [r, zf + 0.013], [r, zr - 0.01], [r + 0.0008, zr - 0.008], [r + 0.0008, zr], [r * 0.92, zr + 0.002], [0, zr + 0.002]], { y: ax, seg: b.hi ? 28 : 10 });
  // turrets: top elevation, right windage, left battery
  b.lathe('metal', [[0, -0.007], [0.0075, -0.007], [0.0075, 0.007], [0, 0.007]], { y: ax + r + 0.002, z: z - 0.002, rx: -Math.PI / 2, seg: b.hi ? 16 : 6 });
  b.lathe('metal', [[0, -0.007], [0.0075, -0.007], [0.0075, 0.007], [0, 0.007]], { x: r + 0.002, y: ax, z: z - 0.002, ry: Math.PI / 2, seg: b.hi ? 16 : 6 });
  b.lathe('metal', [[0, -0.006], [0.0085, -0.006], [0.0085, 0.006], [0, 0.006]], { x: -(r + 0.002), y: ax, z: z + 0.004, ry: Math.PI / 2, seg: b.hi ? 16 : 6 });
  if (b.hi) {
    for (let i = 0; i < 10; i++) { const a = i / 10 * Math.PI * 2; b.box('metal', 0.0012, 0.0016, 0.014, Math.cos(a) * 0.0086 - (r + 0.002), ax + Math.sin(a) * 0.0086, z + 0.004, { rz: a }); }
    b.box('dark', 0.0008, 0.002, 0.009, 0, ax + r + 0.009, z - 0.002);
    b.box('dark', 0.0008, 0.009, 0.002, r + 0.009, ax, z - 0.002, { rz: Math.PI / 2 });
    // flip caps, hinged up/out of the sight picture
    b.cyl('rubber', r * 0.95, 0.004, 0, ax + r + 0.002, zf - 0.006, 'z', { seg: 14, rx: -1.25 });
  }
  b.cyl('lens', r * 0.86, 0.0015, 0, ax, zf + 0.004, 'z', { seg: b.hi ? 24 : 8 });
  b.cyl('lens', r * 0.86, 0.0015, 0, ax, zr - 0.004, 'z', { seg: b.hi ? 24 : 8 });
  b.cyl('glow', 0.00055, 0.0004, 0, ax, zf + 0.0056, 'z', { seg: 10 });
  return { axisY: ax, front: zf, rear: zr, eye: { x: 0, y: ax, z: zr + (o.eye ?? 0.11) } };
}

/** Holographic sight (EOTech-like boxy window) on rail at yRail. */
export function holo(b, z, yRail, o = {}) {
  const len = 0.098, zf = z - len / 2, zr = z + len / 2, w = 0.04;
  const winB = yRail + 0.03, winT = yRail + 0.062, ax = (winB + winT) / 2;
  // base housing (battery + electronics)
  b.profile('metal', [[zf, yRail, 0], [zr, yRail, 0], [zr, winB - 0.002, 0.003], [zf + 0.006, winB - 0.002, 0.004], [zf - 0.002, yRail + 0.014, 0.006]], w * 0.92, { bevel: 0.002 });
  // hood: side walls + top bridge around the window
  for (const s of [-1, 1]) b.profile('metal', [[zf + 0.01, winB - 0.003, 0.002], [zr - 0.004, winB - 0.003, 0.002], [zr - 0.004, winT + 0.004, 0.006], [zf + 0.012, winT + 0.004, 0.008]], 0.0045, { bevel: 0.0011, x: s * (w / 2 - 0.0022) });
  b.rbox('metal', w, 0.0045, len * 0.66, 0, winT + 0.002, z + 0.002, 0.0012);
  // windows
  b.box('lens', w - 0.008, winT - winB - 0.002, 0.0015, 0, ax, zf + 0.018);
  b.box('lens', w - 0.008, winT - winB - 0.002, 0.0015, 0, ax, zr - 0.006);
  // reticle: 65 MOA ring + dot projected on the front window
  b.torus('glow', 0.0044, 0.00022, 0, ax, zf + 0.0168, { seg: 24 });
  b.cyl('glow', 0.00045, 0.0004, 0, ax, zf + 0.0168, 'z', { seg: 8 });
  if (b.hi) {
    for (const [dx, dy] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) b.box('glow', dx ? 0.0012 : 0.0004, dy ? 0.0012 : 0.0004, 0.0003, dx * 0.0044, ax + dy * 0.0044, zf + 0.0168);
    // buttons on rear, QD lever on the right
    b.rbox('rubber', 0.006, 0.005, 0.003, -0.008, yRail + 0.016, zr + 0.001, 0.0008);
    b.rbox('rubber', 0.006, 0.005, 0.003, 0.008, yRail + 0.016, zr + 0.001, 0.0008);
    b.rbox('steel', 0.004, 0.01, 0.024, w / 2 + 0.002, yRail + 0.008, z, 0.0012);
    b.screw('steel', 0.0022, w / 2 * 0.92, yRail + 0.02, zf + 0.012, 1);
  }
  return { axisY: ax, front: zf, rear: zr, eye: { x: 0, y: ax, z: zr + (o.eye ?? 0.1) } };
}

/** Variable riflescope with rings. mag 8 => long tube with big objective. */
export function riflescope(b, z, yBase, o = {}) {
  const mag = o.mag ?? 8;
  const tubeR = 0.015, objR = mag >= 8 ? 0.026 : 0.019, ocR = 0.02;
  const ax = yBase + (o.height ?? objR + 0.012);
  const L = mag >= 8 ? 0.34 : 0.24;
  const zf = z - L / 2, zr = z + L / 2;
  const objLen = mag >= 8 ? 0.085 : 0.05;
  b.lathe('metal', [
    [0, zf], [objR - 0.003, zf], [objR, zf + 0.004], [objR, zf + objLen - 0.035], [objR - 0.002, zf + objLen - 0.03],
    [tubeR + 0.0005, zf + objLen], [tubeR, zf + objLen + 0.004], [tubeR, zr - 0.1], [tubeR + 0.002, zr - 0.094], [tubeR + 0.002, zr - 0.086],
    [tubeR + 0.0012, zr - 0.078], [ocR - 0.002, zr - 0.06], [ocR, zr - 0.05], [ocR, zr - 0.035], [ocR + 0.0006, zr - 0.032], [ocR + 0.0006, zr - 0.012],
    [ocR, zr - 0.009], [ocR, zr], [0, zr],
  ], { y: ax, seg: b.hi ? 32 : 10 });
  if (b.hi) {
    // magnification ring knurl + throw lever
    for (let i = 0; i < 18; i++) { const a = i / 18 * Math.PI * 2; b.box('rubber', 0.0024, 0.0018, 0.012, Math.cos(a) * (ocR + 0.0005), ax + Math.sin(a) * (ocR + 0.0005), zr - 0.022, { rz: a }); }
    b.rbox('metal', 0.004, 0.012, 0.008, ocR + 0.004, ax + 0.004, zr - 0.042, 0.0012);
    // eyepiece rubber
    b.lathe('rubber', [[ocR * 0.92, zr - 0.001], [ocR + 0.0012, zr - 0.001], [ocR + 0.0016, zr + 0.008], [ocR * 0.86, zr + 0.01]], { y: ax, seg: 24 });
    // sunshade lip
    b.lathe('rubber', [[objR - 0.002, zf - 0.012], [objR + 0.001, zf - 0.012], [objR + 0.001, zf + 0.002], [objR - 0.002, zf + 0.002]], { y: ax, seg: 28 });
  }
  // turret saddle
  const zt = z + (mag >= 8 ? 0.012 : 0.0);
  b.lathe('metal', [[0, zt - 0.022], [tubeR + 0.004, zt - 0.02], [tubeR + 0.004, zt + 0.02], [0, zt + 0.022]], { y: ax, seg: b.hi ? 24 : 8 });
  b.rbox('metal', 0.028, 0.03, 0.036, 0, ax, zt, 0.006);
  const turret = (axis, h, R) => {
    const up = axis === 'y';
    const x = up ? 0 : tubeR + 0.01, y = up ? ax + tubeR + 0.01 : ax;
    b.lathe('metal', [[0, -h / 2], [R, -h / 2], [R, h * 0.2], [R * 1.05, h * 0.25], [R * 1.05, h / 2], [0, h / 2]], { x, y, z: zt, rx: up ? -Math.PI / 2 : 0, ry: up ? 0 : Math.PI / 2, seg: b.hi ? 24 : 8 });
    if (b.hi) for (let i = 0; i < 24; i++) {
      const a = i / 24 * Math.PI * 2, rr = R * 1.06;
      if (up) b.box('metal', 0.0012, h * 0.4, 0.0012, Math.cos(a) * rr, y + h * 0.27, zt + Math.sin(a) * rr);
      else b.box('metal', h * 0.4, 0.0012, 0.0012, x + h * 0.27, y + Math.cos(a) * rr, zt + Math.sin(a) * rr);
    }
  };
  turret('y', 0.02, 0.0125);   // elevation (top)
  turret('x', 0.02, 0.0125);   // windage (right)
  if (b.hi) {
    b.lathe('metal', [[0, -0.006], [0.0095, -0.006], [0.0095, 0.006], [0, 0.006]], { x: -0.022, y: ax, z: zt, ry: Math.PI / 2, seg: 18 }); // parallax/illum (left)
    b.box('steel', 0.0006, 0.006, 0.001, 0, ax + tubeR + 0.012, zt + 0.0132); // zero index line
  }
  // rings + mount
  for (const zr2 of [z - 0.06, z + 0.07]) {
    b.lathe('metal', [[tubeR + 0.0002, zr2 - 0.009], [tubeR + 0.0042, zr2 - 0.009], [tubeR + 0.0042, zr2 + 0.009], [tubeR + 0.0002, zr2 + 0.009]], { y: ax, seg: b.hi ? 24 : 8 });
    b.profile('metal', [[zr2 - 0.009, yBase], [zr2 + 0.009, yBase], [zr2 + 0.009, ax - tubeR], [zr2 - 0.009, ax - tubeR]], 0.026, { bevel: 0.0015 });
    if (b.hi) for (const s of [-1, 1]) b.screw('steel', 0.002, s * (tubeR + 0.003), ax + 0.006, zr2, s);
  }
  // lenses: objective (coated, reflective) and ocular
  b.cyl('lens', objR - 0.0035, 0.002, 0, ax, zf + 0.004, 'z', { seg: b.hi ? 32 : 10 });
  b.cyl('lens', ocR - 0.003, 0.002, 0, ax, zr - 0.003, 'z', { seg: b.hi ? 32 : 10 });
  return { axisY: ax, front: zf, rear: zr, eye: { x: 0, y: ax, z: zr + (o.eye ?? 0.085) } };
}

/** Folded flip-up backup sights (rear and front) for optic-equipped long guns. */
export function foldedIrons(b, zRear, zFront, yRail) {
  if (!b.hi) return;
  b.rbox('metal', 0.02, 0.009, 0.03, 0, yRail + 0.0045, zRear, 0.0015);
  b.rbox('metal', 0.014, 0.004, 0.022, 0, yRail + 0.0105, zRear - 0.004, 0.0012);
  b.rbox('metal', 0.02, 0.009, 0.026, 0, yRail + 0.0045, zFront, 0.0015);
  b.rbox('metal', 0.012, 0.004, 0.024, 0, yRail + 0.0105, zFront + 0.004, 0.0012);
}

/** Raised flip-up irons: rear aperture + front post with protective ears. Returns sight line height. */
export function raisedIrons(b, zRear, zFront, yRearBase, yFrontBase, lineY) {
  // rear: base + aperture ring
  b.rbox('metal', 0.022, 0.009, 0.028, 0, yRearBase + 0.0045, zRear, 0.0015);
  const ring = [[-0.009, yRearBase + 0.008, 0.002], [0.009, yRearBase + 0.008, 0.002], [0.007, lineY + 0.007, 0.004], [-0.007, lineY + 0.007, 0.004]];
  b.extrude('metal', ring, 0.006, { plane: 'xy', z: zRear + 0.004, holes: [[[-0.0022, lineY - 0.0022, 0.0021], [0.0022, lineY - 0.0022, 0.0021], [0.0022, lineY + 0.0022, 0.0021], [-0.0022, lineY + 0.0022, 0.0021]]], hr: 0, bevel: 0.0009 });
  // front: base + ears + post
  b.rbox('metal', 0.02, 0.009, 0.024, 0, yFrontBase + 0.0045, zFront, 0.0015);
  const ears = [[-0.009, yFrontBase + 0.008, 0.001], [0.009, yFrontBase + 0.008, 0.001], [0.0085, lineY + 0.006, 0.003], [0.0045, lineY + 0.006, 0.0015], [0.0045, yFrontBase + 0.013, 0.002], [-0.0045, yFrontBase + 0.013, 0.002], [-0.0045, lineY + 0.006, 0.0015], [-0.0085, lineY + 0.006, 0.003]];
  b.extrude('metal', ears, 0.006, { plane: 'xy', z: zFront, bevel: 0.0008 });
  b.box('steel', 0.0018, lineY - yFrontBase - 0.012, 0.0022, 0, (lineY + yFrontBase + 0.012) / 2, zFront);
  return { eye: { x: 0, y: lineY, z: zRear + 0.12 } };
}

/** Folded bipod tucked along the underside (z0 hinge near the front). */
export function foldedBipod(b, zHinge, y, len = 0.24) {
  b.rbox('metal', 0.04, 0.014, 0.03, 0, y - 0.007, zHinge, 0.003);
  for (const s of [-1, 1]) {
    b.cyl('metal', 0.0062, len * 0.6, s * 0.012, y - 0.016, zHinge + len * 0.3, 'z', { seg: b.hi ? 10 : 5 });
    b.cyl('steel', 0.0045, len * 0.45, s * 0.012, y - 0.016, zHinge + len * 0.62, 'z', { seg: b.hi ? 10 : 5 });
    b.rbox('rubber', 0.012, 0.01, 0.016, s * 0.012, y - 0.016, zHinge + len * 0.86, 0.003);
    if (b.hi) b.rbox('steel', 0.004, 0.009, 0.006, s * 0.0185, y - 0.016, zHinge + len * 0.58, 0.001);
  }
}
