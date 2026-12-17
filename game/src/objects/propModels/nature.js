// Vegetation and rocks (O3).
import { geo } from './kit.js';

const PI = Math.PI;

export const NATURE = {
  palm_tree: {
    variants: 3, spin: 'free', jitterScale: 0.16, grime: 0.9, grimeH: 0.4,
    build(b, v, T) {
      const g = geo(T);
      const H = [7.0, 7.6, 6.4][v];
      const lean = [0.12, -0.08, 0.2][v];
      // curved, ringed trunk built from stacked tapered segments
      const segs = 14; let px = 0, py = 0;
      for (let i = 0; i < segs; i++) {
        const t0 = i / segs, t1 = (i + 1) / segs;
        const x0 = Math.sin(t0 * 1.3) * lean * H * 0.4, x1 = Math.sin(t1 * 1.3) * lean * H * 0.4;
        const y0 = t0 * H, y1 = t1 * H;
        const r0 = 0.2 - t0 * 0.07, r1 = 0.2 - t1 * 0.07;
        const len = Math.hypot(x1 - x0, y1 - y0);
        const seg = new T.CylinderGeometry(r1, r0 + 0.01, len, 10, 2);
        // ring bulge at the bottom of each segment
        const p = seg.attributes.position;
        for (let k = 0; k < p.count; k++) if (p.getY(k) < -len / 2 + 0.01) { p.setX(k, p.getX(k) * 1.12); p.setZ(k, p.getZ(k) * 1.12); }
        seg.computeVertexNormals();
        b.add('bark_palm', seg, { x: (x0 + x1) / 2, y: (y0 + y1) / 2, rz: -Math.atan2(x1 - x0, y1 - y0), uv: 'scale', us: 0.8, vs: len * 2, c: b.r(0.85, 1.05) });
        px = x1; py = y1;
      }
      b.add('bark_palm', g.cyl(0.22, 0.32, 0.25, 10), { y: 0.12, c: 0.8 }); // root flare
      // crown: frond cards drooping outwards (alpha-tested leaf texture)
      const nF = 11;
      for (let i = 0; i < nF; i++) {
        const a = (i / nF) * PI * 2 + b.r(-0.2, 0.2);
        const len = b.r(2.4, 3.1), droop = b.r(0.35, 0.75);
        const fr = new T.PlaneGeometry(0.9, len, 1, 6);
        const p = fr.attributes.position;
        for (let k = 0; k < p.count; k++) {
          const yy = p.getY(k) + len / 2; const t = yy / len;
          p.setXYZ(k, p.getX(k) * (1 - 0.3 * t), yy * Math.cos(droop * t), -yy * Math.sin(droop * t * 1.6) * 0.9 + Math.abs(p.getX(k)) * 0.35);
        }
        fr.computeVertexNormals();
        fr.rotateX(-PI / 2 + 0.5); // splay outwards
        b.add('leaf_palm', fr, { x: px, y: py, ry: a, uv: 'keep', noGrime: true, c: b.r(0.8, 1.1) });
      }
      for (let i = 0; i < 5; i++) b.add('bark_palm', g.cbox(0.07, 0.7, 0.03, 0.01), { x: px + Math.cos(i) * 0.15, y: py - 0.45, z: Math.sin(i) * 0.15, rz: Math.cos(i * 2) * 0.5, rx: Math.sin(i * 2) * 0.5, c: 0.7 }); // dead frond stubs
      for (let i = 0; i < 6; i++) b.add('produce_orange', g.sphere(0.07, 8, 6), { x: px + Math.cos(i * 1.1) * 0.18, y: py - 0.15, z: Math.sin(i * 1.1) * 0.18, c: 0x8a6a3a, noGrime: true });
    },
  },

  pine_tree: {
    variants: 3, spin: 'free', jitterScale: 0.2, grime: 0.9, grimeH: 0.4,
    build(b, v, T) {
      const g = geo(T);
      const H = [9.0, 10.5, 7.5][v];
      b.add('bark', g.cyl(0.08, 0.24, H * 0.95, 9), { y: H * 0.475, uv: 'scale', us: 1, vs: H, c: b.r(0.8, 1) });
      // stacked whorls: each whorl = jagged cone shell + crossed alpha branch cards
      const whorls = 9;
      for (let i = 0; i < whorls; i++) {
        const t = i / (whorls - 1);
        const y = H * (0.22 + t * 0.72);
        const r = (1 - t) * (H * 0.22) + 0.35;
        const h = r * 1.1;
        const cone = new T.ConeGeometry(r, h, 11, 2, true);
        const p = cone.attributes.position;
        for (let k = 0; k < p.count; k++) { const yy = p.getY(k); if (yy < h / 2 - 0.01) { const j = 1 + Math.sin(k * 2.7 + i) * 0.12; p.setXYZ(k, p.getX(k) * j, yy - (Math.sin(k * 1.3) * 0.08 + 0.05) * r, p.getZ(k) * j); } }
        cone.computeVertexNormals();
        b.add('leaf_pine', cone, { y: y, ry: i * 0.9, uv: 'scale', us: r * 3, vs: 1, c: 0.55 + t * 0.4, noGrime: true });
        for (let k = 0; k < 3; k++) {
          const card = new T.PlaneGeometry(r * 2.1, h * 1.05);
          b.add('leaf_pine', card, { y: y - h * 0.05, ry: (k / 3) * PI + i, uv: 'keep', c: 0.6 + t * 0.4, noGrime: true });
        }
      }
      // dead lower branches
      for (let i = 0; i < 5; i++) { const a = i * 2.3; b.add('bark', g.rod([0, 1.4 + i * 0.3, 0], [Math.cos(a) * 0.8, 1.3 + i * 0.3, Math.sin(a) * 0.8], 0.02, 4), { c: 0.6 }); }
    },
  },

  rock: {
    variants: 4, spin: 'half', grime: 0.75, grimeH: 0.3,
    build(b, v, T) {
      const g = geo(T);
      const r = new T.IcosahedronGeometry(1, 3);
      g.lumpy(r, 0.22, b.rng, 1.6, false);
      g.lumpy(r, 0.05, b.rng, 5.5, false);
      // flatten base, squash into a boulder footprint
      const p = r.attributes.position;
      for (let i = 0; i < p.count; i++) { const y = p.getY(i); p.setY(i, y < -0.35 ? -0.35 + (y + 0.35) * 0.15 : y); }
      r.computeVertexNormals();
      const sx = [1.0, 0.9, 1.1, 0.8][v], sy = [0.75, 0.9, 0.6, 0.8][v], sz = [0.78, 0.75, 0.8, 0.85][v];
      b.add('rock', r, { y: 0.32 * sy * 1.2, sx: sx * 1.05, sy: sy * 0.95, sz: sz * 1.0, uvs: 0.6 });
      for (let i = 0; i < 4; i++) { const s = g.lumpy(new T.IcosahedronGeometry(b.r(0.12, 0.25), 1), 0.04, b.rng, 6, false); b.add('rock', s, { x: b.r(-1.1, 1.1), y: 0.05, z: (b.rng() < 0.5 ? -1 : 1) * b.r(0.75, 0.95), c: b.r(0.75, 1) }); }
    },
  },
};
