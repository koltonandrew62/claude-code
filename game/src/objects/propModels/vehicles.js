// Vehicles (O3): burnt sedan wreck, military cargo truck, forklift, rigid inflatable boat.
import { geo } from './kit.js';

const PI = Math.PI;

function wheel(b, g, T, x, y, z, side, o = {}) {
  const ro = o.ro ?? 0.33, ri = o.ri ?? 0.2, w = o.w ?? 0.2;
  const hw = w / 2;
  if (!o.noTyre) {
    const p = [[ri, -hw * 0.8], [ri + 0.03, -hw], [ro - 0.05, -hw], [ro - 0.01, -hw * 0.8], [ro, -hw * 0.45], [ro, hw * 0.45], [ro - 0.01, hw * 0.8], [ro - 0.05, hw], [ri + 0.03, hw], [ri, hw * 0.8]];
    b.add('rubber', g.lathe(p, 24), { x, y, z, rx: PI / 2, sy: o.flat ? 1 : 1, c: o.tyreTint ?? 1, uvs: 3 });
    if (o.lugs) for (let i = 0; i < 18; i++) {
      const a = (i / 18) * PI * 2;
      b.add('rubber', g.box(0.05, 0.03, w * 0.9), { x: x + Math.cos(a) * (ro + 0.005), y: y + Math.sin(a) * (ro + 0.005), z, rz: a, c: 0.85 });
    }
  }
  const rimMat = o.rimMat || 'steel_dark';
  b.add(rimMat, g.cyl(ri, ri, w * 0.8, 18), { x, y, z: z + side * 0.005, rx: PI / 2 });
  b.add(rimMat, g.cyl(ri * 0.45, ri * 0.55, 0.05, 10), { x, y, z: z + side * (w * 0.4 + 0.02), rx: PI / 2, c: 0.8 });
  for (let i = 0; i < (o.nuts ?? 5); i++) {
    const a = (i / (o.nuts ?? 5)) * PI * 2;
    b.add('steel', g.cyl(0.012, 0.012, 0.03, 6), { x: x + Math.cos(a) * ri * 0.33, y: y + Math.sin(a) * ri * 0.33, z: z + side * (w * 0.4 + 0.05), rx: PI / 2 });
  }
}

export const VEHICLES = {
  car_wreck: {
    variants: 3, grime: 0.5, grimeH: 0.5,
    build(b, v, T) {
      const g = geo(T);
      const shell = v === 2 ? 'paint_sedan_a' : 'burnt';
      const sag = v === 0 ? 0.05 : 0;
      // lower body side profile (x forward = +X), arches cut into the outline, extruded across width
      const arch = (cx, pts, r = 0.4, y0 = 0.24) => { for (let i = 0; i <= 8; i++) { const a = PI - (i / 8) * PI; pts.push([cx + Math.cos(a) * r, y0 + Math.sin(a) * r * 0.95]); } };
      const prof = [[2.18, 0.28 - sag], [2.26, 0.5], [2.22, 0.7], [2.05, 0.8], [0.95, 0.93], [-1.55, 0.96], [-2.12, 0.92], [-2.26, 0.74], [-2.24, 0.34], [-2.1, 0.25 - sag]];
      arch(-1.35, prof, 0.4, 0.25 - sag);
      prof.push([-0.92, 0.22 - sag], [0.92, 0.22 - sag]);
      arch(1.35, prof, 0.4, 0.25 - sag);
      prof.push([1.78, 0.25 - sag]);
      const pts = prof.map(([x, y]) => [x, y]);
      // ExtrudeGeometry wants CCW outline; ours runs CW over the top, so reverse
      pts.reverse();
      b.add(shell, g.prism(pts, 1.78, 0.05), { c: v === 1 ? 0.8 : 1 });
      // scorched panels / remaining paint patches on the doors
      if (v !== 0) for (const s of [-1, 1]) b.add(v === 2 ? 'scorched' : 'paint_sedan_a', g.cbox(1.7, 0.42, 0.01, 0.003), { x: -0.25, y: 0.62, z: s * 0.892, c: v === 2 ? 0.9 : 0.55 });
      // door seams, handles, sills
      for (const s of [-1, 1]) {
        for (const x of [0.75, -0.3, -1.2]) b.add('paint_black', g.box(0.012, 0.5, 0.004), { x, y: 0.64, z: s * 0.893, c: 0.2 });
        for (const x of [0.2, -0.8]) b.add('steel_dark', g.cbox(0.14, 0.03, 0.02, 0.005), { x, y: 0.78, z: s * 0.895 });
        b.add('steel_dark', g.cbox(1.75, 0.06, 0.04, 0.01), { x: -0.2, y: 0.25 - sag, z: s * 0.87, c: 0.6 });
      }
      // greenhouse: pillars, roof, (broken) glass
      const roofY = 1.4 - (v === 0 ? 0.06 : 0);
      const zP = 0.72;
      for (const s of [-1, 1]) {
        b.add(shell, g.bar([0.95, 0.94, s * zP], [0.28, roofY, s * (zP - 0.06)], 0.07, 0.06));
        b.add(shell, g.bar([-0.32, 0.95, s * zP], [-0.3, roofY, s * (zP - 0.06)], 0.08, 0.06));
        b.add(shell, g.bar([-1.55, 0.96, s * zP], [-0.85, roofY, s * (zP - 0.06)], 0.1, 0.06));
        b.add(shell, g.bar([0.95, 0.94, s * zP], [-1.55, 0.96, s * zP], 0.05, 0.06));
        if (v === 1) b.add('glass_broken', g.plane(0.6, 0.38), { x: -0.62, y: 1.16, z: s * (zP - 0.03), ry: s > 0 ? 0 : PI, uv: 'keep', noGrime: true });
      }
      const roof = g.cbox(1.2, 0.05, 1.42, 0.02);
      b.add(shell, roof, { x: -0.28, y: roofY, rz: v === 0 ? 0.03 : 0 });
      b.add(shell, g.bar([0.95, 0.94, -zP], [0.95, 0.94, zP], 0.05, 0.05));
      b.add(shell, g.bar([0.28, roofY, -zP + 0.06], [0.28, roofY, zP - 0.06], 0.05, 0.05));
      if (v !== 0) b.add('glass_broken', g.plane(1.4, 0.8), { x: 0.62, y: 1.17, rz: 0, ry: PI / 2, rx: 0, order: 'YXZ', ...{ rx: -0.95 }, uv: 'keep', noGrime: true });
      // interior: burnt seat frames, dash, steering wheel
      for (const x of [0.05, -1.0]) {
        b.add('burnt', g.cbox(0.5, 0.12, 1.4, 0.03), { x, y: 0.55, c: 0.7 });
        b.add('burnt', g.cbox(0.1, 0.55, 1.4, 0.03), { x: x - 0.25, y: 0.85, rz: 0.2, c: 0.6 });
      }
      b.add('burnt', g.cbox(0.4, 0.2, 1.5, 0.03), { x: 0.78, y: 0.85, c: 0.6 });
      b.add('steel_dark', new T.TorusGeometry(0.18, 0.015, 6, 16), { x: 0.5, y: 0.98, z: 0.38, ry: PI / 2, rx: 0, rz: 0.4, order: 'YZX' });
      // bumpers, lights, grille, exhaust
      b.add(v === 2 ? 'chrome' : 'steel_dark', g.cbox(0.12, 0.16, 1.72, 0.03), { x: 2.25, y: 0.38 - sag, c: v === 2 ? 0.6 : 0.5 });
      b.add(v === 2 ? 'chrome' : 'steel_dark', g.cbox(0.12, 0.16, 1.72, 0.03), { x: -2.27, y: 0.4 - sag, c: 0.5 });
      b.add('paint_black', g.box(0.02, 0.12, 0.7), { x: 2.235, y: 0.6, c: 0.3 });
      for (const s of [-1, 1]) {
        b.add(v === 2 ? 'glass' : 'paint_black', g.cbox(0.03, 0.1, 0.26, 0.01), { x: 2.215, y: 0.64, z: s * 0.62, c: 0.4 });
        b.add(v === 2 ? 'led_red' : 'paint_black', g.cbox(0.03, 0.1, 0.3, 0.01), { x: -2.255, y: 0.78, z: s * 0.6, c: 0.5 });
      }
      b.add('rust', g.cyl(0.03, 0.03, 0.3, 8), { x: -2.3, y: 0.24, z: 0.5, rz: PI / 2 });
      // wheels: burnt-off tyres on v0 (rims sit low), flat on v1, intact on v2
      for (const x of [-1.35, 1.35]) for (const s of [-1, 1]) {
        if (v === 1 && x > 0 && s > 0) continue; // missing front-right wheel
        const ry = v === 0 ? 0.2 : 0.3;
        wheel(b, g, T, x, ry, s * 0.77, s, { ro: v === 0 ? 0.23 : 0.31, ri: 0.19, w: 0.19, noTyre: v === 0, rimMat: v === 0 ? 'rust' : 'steel_dark', tyreTint: v === 1 ? 0.7 : 1 });
      }
      if (v === 1) b.add('burnt', g.cbox(0.4, 0.2, 0.3, 0.02), { x: 1.35, y: 0.1, z: 0.72, c: 0.5 }); // hub on blocks
      // ash / debris under the car
      if (v === 0) b.add('burnt', g.lumpy(new T.CylinderGeometry(1.15, 1.25, 0.03, 12, 1), 0.06, b.rng, 3), { y: 0.012, sx: 1.75, sz: 0.8, c: 0.3 });
    },
  },

  truck: {
    variants: 2, grime: 0.5, grimeH: 0.9,
    build(b, v, T) {
      const g = geo(T);
      const paint = v ? 'paint_tan' : 'paint_olive';
      const cv = v ? 'canvas_cream' : 'canvas';
      // chassis rails + axles
      for (const s of [-1, 1]) b.add('steel_dark', g.cbox(6.8, 0.22, 0.1, 0.01), { x: -0.1, y: 0.82, z: s * 0.45 });
      for (const x of [2.45, -1.0, -2.45]) b.add('steel_dark', g.cyl(0.08, 0.08, 1.9, 10), { x, y: 0.55, rx: PI / 2 });
      for (const x of [2.45, -1.0, -2.45]) for (const s of [-1, 1]) wheel(b, g, T, x, 0.55, s * 1.02, s, { ro: 0.55, ri: 0.32, w: 0.36, lugs: true, nuts: 8, rimMat: paint });
      // cab: hood, cab box, roof, windows, grille
      b.add(paint, g.cbox(1.2, 0.85, 2.0, 0.05), { x: 2.95, y: 1.35 });
      b.add(paint, g.cbox(1.15, 0.06, 1.7, 0.02), { x: 2.95, y: 1.8, rz: -0.06 });
      b.add(paint, g.cbox(1.4, 1.35, 2.3, 0.05), { x: 1.7, y: 1.85 });
      b.add(paint, g.cbox(1.45, 0.06, 2.36, 0.025), { x: 1.7, y: 2.55 });
      b.add('glass_dark', g.cbox(0.03, 0.55, 1.95, 0.01), { x: 2.41, y: 2.15, rz: 0.08, noGrime: true });
      for (const s of [-1, 1]) {
        b.add('glass_dark', g.box(0.7, 0.5, 0.02), { x: 1.75, y: 2.15, z: s * 1.155, noGrime: true });
        b.add('steel_dark', g.cbox(0.05, 0.25, 0.15, 0.01), { x: 2.45, y: 2.2, z: s * 1.28 }); // mirrors
        b.add('steel_dark', g.rod([2.4, 2.1, s * 1.15], [2.45, 2.2, s * 1.25], 0.012));
        // fenders
        b.add(paint, g.cbox(1.1, 0.05, 0.55, 0.02), { x: 2.45, y: 1.15, z: s * 1.0 });
        b.add(paint, g.cbox(0.05, 0.4, 0.55, 0.02), { x: 2.98, y: 0.95, z: s * 1.0 });
        // steps + fuel tank + door handle
        b.add('steel_dark', g.cbox(0.45, 0.04, 0.25, 0.01), { x: 1.75, y: 0.75, z: s * 1.18 });
        b.add('paint_black', g.box(0.012, 1.1, 0.012), { x: 1.15, y: 1.75, z: s * 1.152, c: 0.3 });
        b.add('steel_dark', g.cbox(0.15, 0.03, 0.03, 0.005), { x: 1.3, y: 1.9, z: s * 1.165 });
        // headlights + blackout lights
        b.add('steel_dark', g.cyl(0.11, 0.11, 0.08, 14), { x: 3.56, y: 1.35, z: s * 0.72, rz: PI / 2 });
        b.add('glass', g.cyl(0.09, 0.09, 0.02, 14), { x: 3.6, y: 1.35, z: s * 0.72, rz: PI / 2, noGrime: true });
      }
      // grille, bumper, tow hooks, winch
      b.add('paint_black', g.box(0.03, 0.6, 1.1), { x: 3.56, y: 1.3, c: 0.4 });
      for (let i = 0; i < 7; i++) b.add(paint, g.box(0.04, 0.6, 0.03), { x: 3.575, y: 1.3, z: -0.45 + i * 0.15 });
      b.add('steel_dark', g.cbox(0.2, 0.22, 2.3, 0.02), { x: 3.62, y: 0.88 });
      for (const s of [-1, 1]) b.add(paint, new T.TorusGeometry(0.06, 0.018, 6, 10), { x: 3.74, y: 0.88, z: s * 0.7, ry: PI / 2 });
      b.add('steel_dark', g.cyl(0.12, 0.12, 0.6, 12), { x: 3.62, y: 1.07, rx: PI / 2 });
      // fuel tank, battery box, spare tyre behind cab
      b.add('steel_dark', g.cyl(0.24, 0.24, 1.0, 14), { x: 0.7, y: 0.9, z: 1.05, rz: PI / 2 });
      b.add(paint, g.cbox(0.6, 0.4, 0.35, 0.02), { x: 0.7, y: 0.9, z: -1.05 });
      wheel(b, g, T, 0.85, 1.95, 0, 1, { ro: 0.55, ri: 0.32, w: 0.36, rimMat: paint, nuts: 8 });
      // cargo bed with drop sides
      b.add('wood', g.cbox(4.6, 0.1, 2.4, 0.01), { x: -1.3, y: 1.2, c: 0.6 });
      for (const s of [-1, 1]) {
        b.add(paint, g.cbox(4.6, 0.5, 0.06, 0.015), { x: -1.3, y: 1.5, z: s * 1.2 });
        for (let i = 0; i < 6; i++) b.add(paint, g.cbox(0.06, 0.52, 0.08, 0.01), { x: -3.4 + i * 0.84, y: 1.5, z: s * 1.215, c: 0.85 });
        b.add('steel_dark', g.cbox(1.2, 0.04, 0.5, 0.01), { x: -2.45, y: 1.12, z: s * 1.0 }); // rear mudguards
      }
      b.add(paint, g.cbox(0.06, 0.5, 2.4, 0.015), { x: -3.58, y: 1.5 });
      b.add(paint, g.cbox(0.06, 0.9, 2.4, 0.015), { x: 0.97, y: 1.7 });
      // canvas cover over bows: barrel-vault top + sides, roll-up rear flap
      const vault = new T.CylinderGeometry(1.24, 1.24, 4.55, 18, 4, true, -PI / 2, PI);
      g.lumpy(vault, 0.02, b.rng, 3, false);
      b.add(cv, vault, { x: -1.3, y: 2.55, rz: PI / 2, sx: 0.45, c: 0.95, uvs: 0.8 });
      for (const s of [-1, 1]) b.add(cv, g.lumpy(new T.BoxGeometry(4.55, 0.8, 0.03, 12, 3, 1), 0.012, b.rng, 4, false), { x: -1.3, y: 2.15, z: s * 1.225, c: 0.92, uvs: 0.8 });
      b.add(cv, g.box(0.03, 0.8, 2.45), { x: 0.94, y: 2.15, c: 0.85 });
      b.add(cv, g.lumpy(new T.CylinderGeometry(0.12, 0.12, 2.3, 10, 4), 0.01, b.rng, 5), { x: -3.6, y: 2.75, rx: PI / 2, c: 0.85 });
      for (let i = 0; i < 4; i++) b.add('steel_dark', g.rod([-3.4 + i * 1.4, 1.75, 1.22], [-3.4 + i * 1.4, 2.55, 1.24], 0.012), {});
      // rear lights + tailgate chains + number plate
      for (const s of [-1, 1]) { b.add('led_red', g.cbox(0.04, 0.1, 0.15, 0.01), { x: -3.62, y: 1.05, z: s * 0.95, noGrime: true }); b.add('steel_dark', g.rod([-3.6, 1.7, s * 1.1], [-3.62, 1.3, s * 1.15], 0.008)); }
      b.add(`stencil:stencil_white:${91 + v}:4TH LOG BN;B-27 HQ`, g.plane(1.2, 0.35), { x: 2.0, y: 1.6, z: 1.154, uv: 'keep', noGrime: true });
      b.add(`stencil:stencil_white:${93 + v}:41-7729`, g.plane(0.6, 0.18), { x: 3.73, y: 0.88, ry: PI / 2, uv: 'keep', noGrime: true });
    },
  },

  forklift: {
    variants: 2, grime: 0.55, grimeH: 0.5,
    build(b, v, T) {
      const g = geo(T);
      const paint = v ? 'paint_red' : 'paint_yellow';
      // body + counterweight (rounded rear)
      b.add(paint, g.cbox(1.5, 0.75, 1.1, 0.06), { x: -0.25, y: 0.62 });
      b.add(paint, g.prism([[-0.5, 0], [0.2, 0], [0.2, 0.9], [-0.35, 0.9], [-0.55, 0.6]], 1.12, 0.06), { x: -0.85, y: 0.3 });
      b.add('paint_black', g.cbox(0.9, 0.06, 1.0, 0.02), { x: -0.15, y: 1.02 });
      // seat, steering column + wheel, levers
      b.add('plastic_black', g.cbox(0.45, 0.12, 0.45, 0.04), { x: -0.45, y: 1.1 });
      b.add('plastic_black', g.cbox(0.1, 0.45, 0.45, 0.04), { x: -0.7, y: 1.35, rz: 0.15 });
      b.add('steel_dark', g.rod([0.15, 1.0, 0], [0.05, 1.45, 0], 0.03));
      b.add('plastic_black', new T.TorusGeometry(0.16, 0.018, 6, 16), { x: 0.03, y: 1.48, rz: PI / 2 - 0.45, ry: 0, order: 'XYZ', ...{ rx: 0 }, sx: 1 });
      for (let i = 0; i < 3; i++) b.add('plastic_black', g.rod([0.3, 1.05, -0.2 + i * 0.08], [0.25, 1.3, -0.2 + i * 0.08], 0.008));
      // overhead guard
      for (const [x, z] of [[0.25, -0.5], [0.25, 0.5], [-0.75, -0.5], [-0.75, 0.5]]) b.add('paint_black', g.cbox(0.06, 1.2, 0.06, 0.01), { x, y: 1.6, z, rz: x > 0 ? 0.08 : 0 });
      b.add('paint_black', g.cbox(1.1, 0.05, 1.08, 0.01), { x: -0.25, y: 2.2 });
      for (let i = 0; i < 6; i++) b.add('paint_black', g.box(1.0, 0.04, 0.03), { x: -0.25, y: 2.23, z: -0.42 + i * 0.17 });
      // mast channels + carriage + forks
      for (const s of [-1, 1]) {
        b.add('steel_dark', g.cbox(0.1, 2.15, 0.09, 0.01), { x: 0.68, y: 1.12, z: s * 0.36 });
        b.add('steel_dark', g.cbox(0.08, 1.9, 0.07, 0.01), { x: 0.75, y: 1.0, z: s * 0.28 });
        b.add('steel', g.cbox(0.06, 1.7, 0.06, 0.005), { x: 0.6, y: 0.95, z: s * 0.16 }); // lift cylinder
        b.add('steel_dark', g.cbox(0.05, 0.45, 0.12, 0.008), { x: 0.82, y: 0.3, z: s * 0.3 });
        b.add('steel_dark', g.cbox(1.05, 0.045, 0.12, 0.008), { x: 1.33, y: 0.1, z: s * 0.3, rz: -0.01 });
      }
      b.add('steel_dark', g.cbox(0.06, 0.4, 0.95, 0.01), { x: 0.8, y: 0.38 });
      for (let i = 0; i < 3; i++) b.add('steel_dark', g.box(0.03, 0.4, 0.02), { x: 0.82, y: 0.6, z: -0.3 + i * 0.3 });
      // wheels (solid tyres)
      for (const [x, ro] of [[0.4, 0.33], [-0.95, 0.27]]) for (const s of [-1, 1]) wheel(b, g, T, x, ro, s * 0.5, s, { ro, ri: ro * 0.6, w: 0.22, rimMat: paint, nuts: 6 });
      // warning beacon, hazard tape on counterweight
      b.add('led_red', g.cyl(0.05, 0.06, 0.1, 10), { x: -0.7, y: 2.28, z: 0.4, noGrime: true });
      b.add('hazard_stripes', g.box(0.02, 0.15, 0.9), { x: -1.37, y: 0.55, uvs: 4, noGrime: true });
    },
  },

  boat: {
    variants: 2, grime: 0.8, grimeH: 0.3,
    build(b, v, T) {
      const g = geo(T);
      // hard hull: deck outline (pointed bow at +X) extruded down, with a V keel
      const half = [[-3.2, 1.05], [1.6, 1.05], [2.7, 0.7], [3.35, 0.0]];
      const outline = [...half, ...half.slice(0, 3).reverse().map(([x, z]) => [x, -z])];
      const hull = g.prism(outline, 0.55, 0.06); // extruded along Z -> rotate so it becomes vertical
      b.add(v ? 'paint_grey' : 'paint_black', hull, { y: 0.45, rx: PI / 2, c: 0.9 });
      b.add(v ? 'paint_grey' : 'paint_black', g.prism([[-3.2, 0.0], [3.0, 0.0], [2.2, 0.3], [-3.2, 0.3]], 0.9, 0.03), { y: 0.0, z: 0, c: 0.7 }); // keel skeg
      // deck (non-slip)
      b.add('rubber', g.prism(outline.map(([x, z]) => [x * 0.95, z * 0.88]), 0.03), { y: 0.73, rx: PI / 2, c: 1.4 });
      // inflatable collar: tube around the gunwale
      const pts = [new T.Vector3(-3.35, 0, 1.12), new T.Vector3(0, 0, 1.15), new T.Vector3(2.0, 0, 1.02), new T.Vector3(3.05, 0, 0.55), new T.Vector3(3.45, 0, 0), new T.Vector3(3.05, 0, -0.55), new T.Vector3(2.0, 0, -1.02), new T.Vector3(0, 0, -1.15), new T.Vector3(-3.35, 0, -1.12)];
      const curve = new T.CatmullRomCurve3(pts);
      b.add('hull_grey', new T.TubeGeometry(curve, 64, 0.26, 14, false), { y: 0.82, c: v ? 0x8a7a5a : 1, uvs: 1.5 });
      for (const s of [-1, 1]) b.add('hull_grey', g.sphere(0.26, 12, 8), { x: -3.35, y: 0.82, z: s * 1.12, c: v ? 0x8a7a5a : 1 });
      // rub strake + grab lines
      b.add('rubber', new T.TubeGeometry(curve, 64, 0.04, 6, false), { y: 0.66, c: 0.9 });
      for (let i = 0; i < 8; i++) { const t0 = 0.08 + i * 0.11; const p = curve.getPoint(t0); b.add('fabric', g.box(0.25, 0.02, 0.03), { x: p.x, y: 1.06, z: p.z * 1.02, ry: Math.atan2(-curve.getTangent(t0).z, curve.getTangent(t0).x), c: 0.5 }); }
      // console with windscreen, seat, radar/A-frame
      b.add('paint_grey', g.cbox(0.8, 0.75, 0.75, 0.04), { x: 0.6, y: 1.1 });
      b.add('glass_dark', g.box(0.02, 0.35, 0.72), { x: 1.02, y: 1.6, rz: 0.3, noGrime: true });
      b.add('plastic_black', new T.TorusGeometry(0.13, 0.015, 6, 14), { x: 0.95, y: 1.38, ry: PI / 2, rz: 0.5, order: 'YZX' });
      b.add('plastic_black', g.cbox(0.7, 0.55, 0.6, 0.08), { x: -0.4, y: 1.03 });
      for (const s of [-1, 1]) b.add('steel', g.rod([-2.6, 0.95, s * 0.8], [-2.3, 2.2, s * 0.5], 0.03));
      b.add('steel', g.rod([-2.3, 2.2, -0.5], [-2.3, 2.2, 0.5], 0.03));
      b.add('plastic_grey', g.cyl(0.25, 0.25, 0.15, 16), { x: -2.3, y: 2.32 });
      // outboard engines
      for (const s of v ? [0] : [-0.45, 0.45]) {
        b.add('paint_black', g.cbox(0.5, 0.55, 0.4, 0.08), { x: -3.5, y: 1.1, z: s });
        b.add('paint_black', g.cbox(0.2, 0.8, 0.14, 0.03), { x: -3.55, y: 0.5, z: s });
        b.add('steel_dark', g.cyl(0.03, 0.03, 0.2, 8), { x: -3.55, y: 0.1, z: s, rz: PI / 2 });
      }
      b.add(`stencil:stencil_white:${95 + v}:RHIB 07`, g.plane(0.8, 0.2), { x: 1.3, y: 0.9, z: 1.42, ry: 0.15, uv: 'keep', noGrime: true });
    },
  },
};
