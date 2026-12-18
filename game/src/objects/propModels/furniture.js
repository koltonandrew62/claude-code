// Furniture, electronics and street fixtures (O3).
import { geo } from './kit.js';

const PI = Math.PI;

function foldingTable(b, g, w, d, h, top = 'plastic_grey') {
  b.add(top, g.cbox(w, 0.035, d, 0.012), { y: h - 0.018 });
  b.add('steel_dark', g.cbox(w - 0.06, 0.05, d - 0.06, 0.005), { y: h - 0.06, c: 0.7 });
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) b.add('steel', g.cyl(0.014, 0.014, h - 0.04, 8), { x: sx * (w / 2 - 0.08), y: (h - 0.04) / 2, z: sz * (d / 2 - 0.06) });
    b.add('steel', g.rod([sx * (w / 2 - 0.08), 0.12, -(d / 2 - 0.06)], [sx * (w / 2 - 0.08), 0.12, d / 2 - 0.06], 0.009));
  }
}
function papers(b, g, x, y, z, n = 3) {
  for (let i = 0; i < n; i++) b.add('paper', g.box(0.21, 0.002, 0.297), { x: x + b.r(-0.04, 0.04), y: y + i * 0.002, z: z + b.r(-0.04, 0.04), ry: b.r(-0.4, 0.4), noGrime: true, c: b.r(0.85, 1) });
}

export const FURNITURE = {
  radio_set: {
    variants: 2, grime: 0.85,
    build(b, v, T) {
      const g = geo(T);
      foldingTable(b, g, 1.2, 0.6, 0.74);
      // two field radios stacked on a mount + amplifier, handset, whip antenna
      b.add('paint_olive', g.cbox(0.42, 0.12, 0.32, 0.01), { x: -0.2, y: 0.8 });
      b.add('paint_olive', g.cbox(0.38, 0.1, 0.3, 0.01), { x: -0.2, y: 0.91 });
      for (const y of [0.8, 0.91]) {
        b.add('paint_black', g.box(0.3, 0.06, 0.005), { x: -0.2, y, z: 0.162, c: 0.4 });
        for (let i = 0; i < 3; i++) b.add('plastic_black', g.cyl(0.015, 0.015, 0.02, 10), { x: -0.33 + i * 0.07, y, z: 0.17, rx: PI / 2 });
        b.add('screen', g.plane(0.08, 0.035), { x: -0.08, y, z: 0.166, uv: 'keep', noGrime: true });
      }
      b.add('led_green', g.box(0.01, 0.01, 0.005), { x: 0.0, y: 0.83, z: 0.165, noGrime: true });
      b.add('plastic_black', g.cbox(0.06, 0.2, 0.05, 0.015), { x: 0.2, y: 0.77, z: 0.1, rz: PI / 2 - 0.2 });
      b.add('plastic_black', g.rod([0.12, 0.76, 0.05], [-0.05, 0.76, 0.0], 0.006));
      b.add('steel_dark', g.cyl(0.012, 0.012, 0.1, 8), { x: -0.36, y: 1.0, z: -0.1 });
      b.add('plastic_black', g.cyl(0.004, 0.006, 1.6, 5), { x: -0.36, y: 1.85, z: -0.1, rz: v ? 0.08 : -0.03 });
      // laptop-sized notebook, mug, battery box under the table
      papers(b, g, 0.35, 0.76, -0.05, 2);
      b.add('paint_white', g.cyl(0.04, 0.035, 0.1, 12), { x: 0.45, y: 0.79, z: 0.15 });
      b.add('paint_olive', g.cbox(0.45, 0.28, 0.3, 0.02), { x: 0.2, y: 0.14 });
      b.add('rubber', g.rod([0.2, 0.28, 0], [-0.2, 0.78, -0.12], 0.008));
    },
  },

  laptop_table: {
    variants: 2, grime: 0.85,
    build(b, v, T) {
      const g = geo(T);
      foldingTable(b, g, 1.5, 0.7, 0.74, v ? 'plywood' : 'plastic_grey');
      // rugged laptop, open
      b.add('plastic_grey', g.cbox(0.38, 0.03, 0.27, 0.008), { x: -0.1, y: 0.755 });
      b.add('plastic_black', g.box(0.3, 0.002, 0.11), { x: -0.1, y: 0.771, z: 0.02 });
      b.add('plastic_grey', g.cbox(0.38, 0.27, 0.02, 0.008), { x: -0.1, y: 0.89, z: -0.15, rx: -0.2 });
      b.add('screen', g.plane(0.33, 0.21), { x: -0.1, y: 0.89, z: -0.137, rx: -0.2, uv: 'keep', noGrime: true });
      // second device, cables, papers, mug, map case
      b.add('plastic_black', g.cbox(0.22, 0.05, 0.16, 0.01), { x: 0.35, y: 0.765, z: -0.1 });
      b.add('led_green', g.box(0.008, 0.008, 0.004), { x: 0.3, y: 0.775, z: -0.018, noGrime: true });
      b.add('plastic_black', g.rod([0.25, 0.76, -0.1], [0.1, 0.76, -0.12], 0.005));
      b.add('plastic_black', g.rod([0.4, 0.76, -0.18], [0.6, 0.0, -0.34], 0.006));
      papers(b, g, 0.45, 0.76, 0.15, 4);
      b.add('paint_black', g.cyl(0.04, 0.035, 0.1, 12), { x: -0.5, y: 0.79, z: 0.12 });
      b.add('plastic_black', g.cbox(0.5, 0.08, 0.35, 0.02), { x: -0.45, y: 0.04, z: -0.1, ry: 0.3 });
    },
  },

  desk: {
    variants: 2, grime: 0.85,
    build(b, v, T) {
      const g = geo(T);
      const top = v ? 'wood' : 'plastic_grey', body = v ? 'wood' : 'paint_grey';
      b.add(top, g.cbox(1.4, 0.03, 0.75, 0.008), { y: 0.745, c: v ? 0.8 : 1 });
      b.add(body, g.cbox(0.42, 0.72, 0.7, 0.01), { x: 0.47, y: 0.37, c: 0.9 });
      for (let i = 0; i < 3; i++) { b.add(body, g.cbox(0.4, 0.21, 0.015, 0.004), { x: 0.47, y: 0.13 + i * 0.235, z: 0.355 }); b.add('steel', g.cbox(0.12, 0.015, 0.02, 0.003), { x: 0.47, y: 0.19 + i * 0.235, z: 0.37 }); }
      b.add(body, g.cbox(0.03, 0.72, 0.7, 0.005), { x: -0.68, y: 0.37, c: 0.9 });
      b.add(body, g.cbox(0.9, 0.4, 0.015, 0.004), { x: -0.2, y: 0.5, z: -0.33, c: 0.8 });
      // monitor, keyboard, phone, papers, lamp
      b.add('plastic_black', g.cbox(0.2, 0.015, 0.15, 0.005), { x: -0.2, y: 0.768, z: -0.2 });
      b.add('plastic_black', g.cbox(0.04, 0.2, 0.03, 0.005), { x: -0.2, y: 0.86, z: -0.22 });
      b.add('plastic_black', g.cbox(0.55, 0.33, 0.04, 0.01), { x: -0.2, y: 1.05, z: -0.2 });
      b.add(v ? 'plastic_black' : 'screen', g.plane(0.51, 0.29), { x: -0.2, y: 1.05, z: -0.178, uv: 'keep', noGrime: true });
      b.add('plastic_grey', g.cbox(0.44, 0.02, 0.14, 0.005), { x: -0.2, y: 0.77, z: 0.12 });
      b.add('plastic_black', g.cbox(0.2, 0.06, 0.18, 0.02), { x: 0.45, y: 0.79, z: -0.15 });
      papers(b, g, 0.3, 0.762, 0.12, 5);
    },
  },

  chair: {
    variants: 2, grime: 0.9, spin: null,
    build(b, v, T) {
      const g = geo(T);
      if (v === 0) { // steel folding chair
        b.add('paint_grey', g.cbox(0.44, 0.03, 0.42, 0.01), { y: 0.46 });
        b.add('paint_grey', g.cbox(0.42, 0.22, 0.02, 0.008), { y: 0.78, z: -0.22, rx: -0.1 });
        for (const s of [-1, 1]) {
          b.add('steel', g.rod([s * 0.2, 0, 0.22], [s * 0.2, 0.9, -0.24], 0.011));
          b.add('steel', g.rod([s * 0.2, 0, -0.22], [s * 0.2, 0.46, 0.12], 0.011));
        }
        b.add('steel', g.rod([-0.2, 0.05, 0.2], [0.2, 0.05, 0.2], 0.01));
      } else { // office chair
        b.add('fabric', g.cbox(0.48, 0.08, 0.46, 0.03), { y: 0.48, c: 0.5 });
        b.add('fabric', g.cbox(0.44, 0.45, 0.06, 0.03), { y: 0.8, z: -0.24, rx: -0.12, c: 0.5 });
        b.add('steel_dark', g.cyl(0.025, 0.025, 0.35, 8), { y: 0.27 });
        for (let i = 0; i < 5; i++) { const a = (i / 5) * PI * 2; b.add('plastic_black', g.cbox(0.28, 0.03, 0.04, 0.008), { x: Math.cos(a) * 0.14, y: 0.08, z: Math.sin(a) * 0.14, ry: -a }); b.add('plastic_black', g.sphere(0.025, 8, 6), { x: Math.cos(a) * 0.27, y: 0.025, z: Math.sin(a) * 0.27 }); }
        for (const s of [-1, 1]) b.add('plastic_black', g.cbox(0.04, 0.03, 0.26, 0.01), { x: s * 0.24, y: 0.66, z: -0.02 });
      }
    },
  },

  shelf: {
    variants: 3, grime: 0.8,
    build(b, v, T) {
      const g = geo(T);
      const W = 2.0, D = 0.6, H = 2.0;
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        const a = new T.Shape(); a.moveTo(0, 0); a.lineTo(0.05, 0); a.lineTo(0.05, 0.004); a.lineTo(0.004, 0.004); a.lineTo(0.004, 0.05); a.lineTo(0, 0.05);
        const post = new T.ExtrudeGeometry(a, { depth: H, bevelEnabled: false });
        b.add('paint_blue', post, { x: sx * (W / 2), y: 0, z: sz * (D / 2), rx: -PI / 2, rz: sx > 0 ? (sz > 0 ? PI : PI / 2) : (sz > 0 ? -PI / 2 : 0), order: 'XYZ', c: 0.85 });
      }
      const levels = [0.12, 0.75, 1.38, 1.95];
      for (const y of levels) {
        b.add('galvanised', g.cbox(W, 0.02, D, 0.004), { y });
        for (const sz of [-1, 1]) b.add('paint_yellow', g.cbox(W, 0.06, 0.04, 0.005), { y: y - 0.02, z: sz * (D / 2 - 0.02), c: 0.9 });
      }
      // stock: cardboard boxes, ammo cans, sacks
      for (const [li, y] of levels.slice(0, 3).entries()) {
        let x = -W / 2 + 0.08;
        while (x < W / 2 - 0.3) {
          const w = b.r(0.3, 0.5), h = b.r(0.2, 0.42), d = b.r(0.35, 0.52);
          if (b.rng() < 0.18 + v * 0.1) { x += w; continue; }
          const kind = b.rng();
          if (kind < 0.6) b.add('cardboard', g.cbox(w, h, d, 0.006), { x: x + w / 2, y: y + 0.01 + h / 2, z: b.r(-0.05, 0.05), ry: b.r(-0.08, 0.08), c: b.r(0.75, 1.05) });
          else if (kind < 0.85) { for (let k = 0; k < 2; k++) b.add('paint_olive', g.cbox(0.28, 0.18, 0.13, 0.01), { x: x + 0.15, y: y + 0.1 + k * 0.181, z: 0.05 * (k ? -1 : 1), c: b.r(0.8, 1) }); }
          else b.add('sandbag', g.lumpy(new T.BoxGeometry(w, h * 0.7, d, 3, 2, 3), 0.02, b.rng, 6), { x: x + w / 2, y: y + 0.01 + h * 0.35, c: 0xb0a080 });
          x += w + b.r(0.02, 0.08);
        }
        void li;
      }
    },
  },

  locker: {
    variants: 2, grime: 0.8,
    build(b, v, T) {
      const g = geo(T);
      const paint = v ? 'paint_olive' : 'paint_grey';
      b.add(paint, g.cbox(0.9, 1.8, 0.48, 0.008), { y: 0.95 });
      b.add('paint_black', g.box(0.88, 0.1, 0.46), { y: 0.05, c: 0.3 });
      for (let i = 0; i < 3; i++) {
        const x = -0.3 + i * 0.3, open = v === 1 && i === 2;
        const door = g.cbox(0.285, 1.7, 0.018, 0.004);
        if (open) b.add(paint, door, { x: x + 0.14 + 0.14 * Math.cos(1.2), y: 0.97, z: 0.25 + 0.14 * Math.sin(1.2), ry: -1.2 });
        else b.add(paint, door, { x, y: 0.97, z: 0.245, c: b.r(0.85, 1) });
        if (!open) {
          for (let k = 0; k < 5; k++) b.add('paint_black', g.box(0.16, 0.012, 0.004), { x, y: 1.6 + k * 0.035, z: 0.255, c: 0.3 });
          b.add('steel', g.cbox(0.025, 0.1, 0.03, 0.004), { x: x + 0.1, y: 1.0, z: 0.26 });
          b.add('paper', g.box(0.08, 0.03, 0.002), { x, y: 1.5, z: 0.256, noGrime: true });
        } else {
          b.add('paint_black', g.box(0.27, 1.65, 0.01), { x, y: 0.97, z: -0.22, c: 0.4 });
          b.add('uniform_player', g.lumpy(new T.BoxGeometry(0.2, 0.7, 0.12, 2, 4, 2), 0.02, b.rng, 7), { x, y: 1.3, z: 0.05 });
        }
      }
    },
  },

  market_stall: {
    variants: 3, grime: 0.75, grimeH: 0.4,
    build(b, v, T) {
      const g = geo(T);
      const awning = ['canvas_stripe', 'canvas_cream', 'tarp'][v];
      // posts and frame
      for (const [x, z, h] of [[-1.2, 0.85, 2.2], [1.2, 0.85, 2.2], [-1.2, -0.75, 2.45], [1.2, -0.75, 2.45]]) b.add('wood', g.cbox(0.08, h, 0.08, 0.01), { x, y: h / 2, z, c: b.r(0.7, 0.95) });
      // counter with planks + crates of produce
      b.add('wood', g.cbox(2.4, 0.06, 0.75, 0.01), { y: 0.88, z: 0.45, c: 0.85 });
      for (let i = 0; i < 6; i++) b.add('plywood', g.cbox(0.4, 0.82, 0.02, 0.004), { x: -1.0 + i * 0.4, y: 0.43, z: 0.83, c: b.r(0.7, 1) });
      b.add('wood', g.cbox(2.4, 0.04, 0.6, 0.01), { y: 0.3, z: 0.45, c: 0.7 });
      const goods = ['produce_orange', 'produce_green', 'produce_red'];
      for (let i = 0; i < 4; i++) {
        const x = -0.9 + i * 0.6;
        b.add('wood', g.cbox(0.5, 0.14, 0.38, 0.008), { x, y: 0.98, z: 0.45, ry: b.r(-0.08, 0.08), c: 0.8 });
        const mat = goods[(i + v) % 3];
        for (let k = 0; k < 14; k++) b.add(mat, g.sphere(b.r(0.035, 0.05), 6, 4), { x: x + b.r(-0.2, 0.2), y: 1.06 + b.r(0, 0.05), z: 0.45 + b.r(-0.14, 0.14), c: b.r(0.8, 1.1) });
      }
      // back wall: tarp sheet + shelf with sacks
      b.add(awning, g.lumpy(new T.PlaneGeometry(2.4, 2.2, 8, 8), 0.02, b.rng, 3, false), { y: 1.15, z: -0.78, c: 0.75, uvs: 0.7 });
      for (let i = 0; i < 3; i++) b.add('sandbag', g.lumpy(new T.CylinderGeometry(0.2, 0.22, 0.5, 10, 2), 0.03, b.rng, 5), { x: -0.8 + i * 0.5, y: 0.25, z: -0.45, c: 0xc8b890 });
      // sloped awning, draped with scalloped valance
      const aw = g.lumpy(new T.PlaneGeometry(2.7, 2.1, 10, 6), 0.025, b.rng, 2.5, false);
      b.add(awning, aw, { y: 2.35, z: 0.1, rx: -PI / 2 + 0.12, uvs: 0.7 });
      b.add(awning, g.lumpy(new T.PlaneGeometry(2.7, 0.25, 12, 1), 0.015, b.rng, 6, false), { y: 2.1, z: 1.15, rx: 0.05, c: 0.9 });
      // hanging bulb (unlit), crate stack beside
      b.add('steel_dark', g.rod([0, 2.3, 0.3], [0, 2.0, 0.3], 0.004));
      b.add('glass', g.sphere(0.04, 8, 6), { y: 1.97, z: 0.3, noGrime: true });
      b.add('plywood', g.cbox(0.45, 0.3, 0.35, 0.01), { x: 1.05, y: 0.15, z: -0.3, ry: 0.2, c: 0.85 });
    },
  },

  streetlight: {
    variants: 2, grime: 0.7, grimeH: 0.6,
    build(b, v, T) {
      const g = geo(T);
      const H = 7.2, arm = 1.5;
      b.add('concrete', g.cyl(0.24, 0.28, 0.35, 12), { y: 0.175, c: 0.8 });
      b.add('galvanised', g.cyl(0.11, 0.12, 0.3, 10), { y: 0.48 });
      b.add(v ? 'paint_grey' : 'galvanised', g.cyl(0.065, 0.1, H, 12), { y: H / 2 + 0.3, uv: 'scale', us: 0.6, vs: H });
      b.add('paint_grey', g.cbox(0.12, 0.3, 0.06, 0.01), { y: 1.2, z: 0.1 }); // access hatch
      // curved arm + luminaire
      const curve = new T.QuadraticBezierCurve3(new T.Vector3(0, H, 0), new T.Vector3(0.05, H + 0.6, 0), new T.Vector3(arm, H + 0.45, 0));
      b.add(v ? 'paint_grey' : 'galvanised', new T.TubeGeometry(curve, 10, 0.045, 8, false));
      b.add('paint_grey', g.cbox(0.7, 0.12, 0.32, 0.04), { x: arm + 0.2, y: H + 0.42, rz: -0.05 });
      b.add('lamp_lens', g.cbox(0.55, 0.03, 0.24, 0.01), { x: arm + 0.22, y: H + 0.355, rz: -0.05, noGrime: true });
      // utility box + cable
      b.add('paint_grey', g.cbox(0.25, 0.4, 0.15, 0.01), { y: 2.6, z: -0.14, c: 0.85 });
      return { light: { offset: { x: arm + 0.22, y: H + 0.25, z: 0 }, color: v ? 0xffc9a0 : 0xffa64d, intensity: 38, distance: 22 } };
    },
  },

  satellite_dish: {
    variants: 2, grime: 0.8,
    build(b, v, T) {
      const g = geo(T);
      // ballast base frame with concrete blocks
      for (const s of [-1, 1]) b.add('steel_dark', g.cbox(0.9, 0.06, 0.08, 0.005), { y: 0.03, z: s * 0.4 });
      for (const s of [-1, 1]) b.add('steel_dark', g.cbox(0.08, 0.06, 0.9, 0.005), { x: s * 0.4, y: 0.03 });
      for (const [x, z] of [[-0.3, -0.3], [0.3, 0.3], [-0.3, 0.3], [0.3, -0.3]]) b.add('concrete', g.cbox(0.3, 0.15, 0.3, 0.01), { x, y: 0.135, z, c: 0.85 });
      b.add('galvanised', g.cyl(0.07, 0.08, 1.5, 12), { y: 1.0 });
      // dish (parabolic lathe) tilted to the sky
      const prof = []; const R = 1.1;
      for (let i = 0; i <= 10; i++) { const r = (i / 10) * R; prof.push([r, (r * r) / (4 * 0.75)]); }
      const back = prof.slice().reverse().map(([r, y]) => [r, y - 0.015]);
      const dish = g.lathe([...prof, ...back], 32);
      const tilt = v ? 0.75 : 0.55;
      b.add(v ? 'paint_white' : 'galvanised', dish, { x: -0.15, y: 1.75, rz: tilt, c: 0.95 });
      b.add('steel_dark', g.cbox(0.3, 0.3, 0.3, 0.02), { x: -0.05, y: 1.65, rz: tilt });
      // feed arm + LNB
      const fx = -0.15 + Math.sin(tilt) * -0.75, fy = 1.75 + Math.cos(tilt) * 0.75;
      for (const s of [-1, 1]) b.add('steel', g.rod([-0.15 - Math.cos(tilt) * 0.7, 1.75 - Math.sin(tilt) * -0.7, s * 0.6], [fx, fy, 0], 0.012));
      b.add('steel', g.rod([-0.15 + Math.cos(tilt) * 0.95, 1.75 + Math.sin(tilt) * -0.95, 0], [fx, fy, 0], 0.012));
      b.add('plastic_grey', g.cbox(0.1, 0.18, 0.1, 0.02), { x: fx, y: fy, rz: tilt });
      b.add('rubber', g.rod([0, 1.3, 0.07], [0.3, 0.0, 0.5], 0.01));
    },
  },
};
