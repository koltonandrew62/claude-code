// Industrial / military clutter props (O3). build(b, variant, T): add parts to PartBuilder b.
import { geo } from './kit.js';

const PI = Math.PI;

// ---------- shared sub-assemblies ----------
/** 55-gallon steel drum, lathe-turned with rolling hoops and chimes. Returns lathe geometry. */
function drumGeometry(T, g, r = 0.286, h = 0.88) {
  const p = [[0, 0.006], [r - 0.02, 0.006], [r - 0.004, 0.014], [r + 0.004, 0.03], [r, 0.045]];
  for (const y of [0.29, 0.58]) p.push([r, y - 0.018], [r + 0.011, y - 0.008], [r + 0.011, y + 0.008], [r, y + 0.018]);
  p.push([r, h - 0.045], [r + 0.004, h - 0.03], [r - 0.002, h - 0.004], [r - 0.014, h - 0.006], [r - 0.018, h - 0.022], [0, h - 0.022]);
  return g.lathe(p, 28);
}
function dent(T, geom, px, py, pz, rad, depth) {
  const p = geom.attributes.position; const v = new T.Vector3(); const c = new T.Vector3(px, py, pz);
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i); const d = v.distanceTo(c);
    if (d < rad) { const k = (1 - d / rad) ** 2 * depth; const nx = v.x, nz = v.z, l = Math.hypot(nx, nz) || 1; p.setXYZ(i, v.x - (nx / l) * k, v.y, v.z - (nz / l) * k); }
  }
  geom.computeVertexNormals();
  return geom;
}
function addDrum(b, g, T, mat, o = {}, tint = 1, opts = {}) {
  let d = drumGeometry(T, g);
  if (opts.dents) for (const [a, y, rad, dep] of opts.dents) dent(T, d, Math.cos(a) * 0.29, y, Math.sin(a) * 0.29, rad, dep);
  b.add(mat, d, { ...o, uv: 'scale', us: 1.8, vs: 0.9, c: tint });
  // bungs on the lid
  const lidY = (o.y || 0) + 0.858;
  if (!o.rx && !o.rz) {
    const cs = Math.cos(o.ry || 0), sn = Math.sin(o.ry || 0);
    for (const [bx, bz, r] of [[0.17, 0.05, 0.028], [-0.16, -0.04, 0.018]]) {
      b.add('steel_dark', g.cyl(r, r, 0.016, 10), { x: (o.x || 0) + bx * cs + bz * sn, y: lidY + 0.008, z: (o.z || 0) - bx * sn + bz * cs });
    }
  }
}
/** Tyre via lathe of a cross-section, axle along Y (rotate as needed). */
function tyreGeometry(g, ro = 0.33, ri = 0.2, w = 0.21) {
  const hw = w / 2, p = [[ri, -hw * 0.8], [ri + 0.03, -hw], [ro - 0.04, -hw], [ro - 0.008, -hw * 0.82], [ro, -hw * 0.5], [ro, hw * 0.5], [ro - 0.008, hw * 0.82], [ro - 0.04, hw], [ri + 0.03, hw], [ri, hw * 0.8]];
  return g.lathe(p, 26);
}
function addPlank(b, g, mat, w, h, d, o, tint) { b.add(mat, g.cbox(w, h, d, Math.min(0.006, h * 0.2, d * 0.2)), { ...o, c: tint }); }

// ---------- kinds ----------
export const INDUSTRIAL = {
  crate: {
    variants: 3, spin: 'quarter',
    build(b, v, T) {
      const g = geo(T);
      const tint = [0xffffff, 0xa4ad86, 0xc4beb2][v];
      const t = () => { const k = b.r(0.86, 1.05); const c = new T.Color(tint).multiplyScalar(k); return c.getHex(); };
      b.add('wood', g.box(1.1, 1.04, 1.1), { y: 0.64, c: 0.45 });
      // skids
      for (const z of [-0.42, 0.42]) addPlank(b, g, 'wood', 1.2, 0.1, 0.1, { y: 0.05, z }, t());
      for (const x of [-0.5, 0, 0.5]) addPlank(b, g, 'wood', 0.1, 0.03, 1.1, { x, y: 0.115 }, t());
      // side planks (4 courses per face)
      const ph = 1.04 / 4;
      for (let i = 0; i < 4; i++) {
        const y = 0.12 + ph * (i + 0.5);
        for (const s of [-1, 1]) {
          addPlank(b, g, 'wood', 1.1, ph - 0.008, 0.02, { y, z: s * 0.56, ry: b.r(-0.003, 0.003) }, t());
          addPlank(b, g, 'wood', 0.02, ph - 0.008, 1.1, { y, x: s * 0.56 }, t());
        }
      }
      for (let i = 0; i < 5; i++) addPlank(b, g, 'wood', 1.12, 0.022, 0.214, { y: 1.17, z: -0.448 + i * 0.224 }, t());
      // perimeter battens (frame) on every face
      for (const s of [-1, 1]) for (const y of [0.17, 1.12]) {
        addPlank(b, g, 'wood', 1.06, 0.08, 0.035, { y, z: s * 0.585 }, t());
        addPlank(b, g, 'wood', 0.035, 0.08, 1.06, { y, x: s * 0.585 }, t());
      }
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        addPlank(b, g, 'wood', 0.075, 1.06, 0.035, { x: sx * 0.525, y: 0.655, z: sz * 0.585 }, t());
        addPlank(b, g, 'wood', 0.035, 1.06, 0.075, { x: sx * 0.585, y: 0.655, z: sz * 0.525 }, t());
        b.add('steel_dark', g.cbox(0.1, 0.1, 0.1, 0.008), { x: sx * 0.56, y: 1.15, z: sz * 0.56 });
      }
      // lid battens + hasps + rope handles
      for (const x of [-0.38, 0.38]) addPlank(b, g, 'wood', 0.08, 0.02, 1.14, { x, y: 1.19 }, t());
      for (const x of [-0.3, 0.3]) b.add('steel_dark', g.cbox(0.06, 0.12, 0.012, 0.002), { x, y: 1.1, z: 0.606 });
      for (const s of [-1, 1]) {
        b.add('steel_dark', g.cbox(0.02, 0.06, 0.26, 0.004), { x: s * 0.61, y: 0.85 });
        b.add('steel', g.rod([s * 0.625, 0.86, -0.1], [s * 0.625, 0.86, 0.1], 0.01));
      }
      // stencil panel on +Z and -X faces
      const lines = [['CARTRIDGES 7.62MM', 'LOT 4417-B  1440 RDS'], ['DEMOLITION KIT', 'NSN 1375-01  HANDLE W/ CARE'], ['RATIONS  MRE', 'CASE 12  BATCH 0931']][v];
      for (const [x, z, ry] of [[0, 0.5765, 0], [-0.5765, 0, -PI / 2]]) {
        b.add('paint_tan', g.plane(0.82, 0.42), { x, y: 0.66, z, ry, c: 0.9, uv: 'keep' });
        b.add(`stencil:stencil_black:${11 + v}:${lines.join(';')}`, g.plane(0.78, 0.36), { x: x + (ry ? -0.001 : 0), y: 0.66, z: z + (ry ? 0 : 0.001), ry, uv: 'keep', noGrime: true });
      }
    },
  },

  barrel: {
    variants: 4, spin: 'free', grime: 0.55, grimeH: 0.35,
    build(b, v, T) {
      const g = geo(T);
      const mat = ['paint_blue', 'paint_olive', 'rust', 'paint_black'][v];
      addDrum(b, g, T, mat, {}, v === 2 ? 0.9 : 1, v === 2 || v === 3 ? { dents: [[1.1, 0.5, 0.14, 0.03]] } : {});
      if (v === 0 || v === 1) b.add('stencil:stencil_white:' + (21 + v) + ':' + (v ? 'DIESEL;F-54' : 'LUBE OIL;ISO 68'), new T.CylinderGeometry(0.2975, 0.2975, 0.16, 12, 1, true, -0.55, 1.1), { y: 0.44, uv: 'keep', noGrime: true });
      if (v === 3) b.add('rust', new T.CylinderGeometry(0.2965, 0.2965, 0.2, 10, 1, true, 2.2, 1.2), { y: 0.12, c: 0.8 });
    },
  },

  barrel_explosive: {
    variants: 2, spin: 'free', grime: 0.6, grimeH: 0.3,
    build(b, v, T) {
      const g = geo(T);
      addDrum(b, g, T, 'paint_red', {}, 1, { dents: v ? [[2.4, 0.42, 0.16, 0.04], [0.6, 0.75, 0.1, 0.02]] : [[0.9, 0.2, 0.12, 0.025]] });
      // curved hazard diamond decals (two sides) + yellow stripe band
      for (const a of [0, PI]) b.add('hazard_diamond', new T.CylinderGeometry(0.2975, 0.2975, 0.24, 10, 1, true, a - 0.42, 0.84), { y: 0.44, uv: 'keep', noGrime: true });
      b.add('hazard_stripes', new T.CylinderGeometry(0.2985, 0.2985, 0.07, 28, 1, true), { y: 0.75, uv: 'scale', us: 3.6, vs: 0.14, noGrime: true });
      b.add('stencil:stencil_white:31:FLAMMABLE', new T.CylinderGeometry(0.2975, 0.2975, 0.09, 10, 1, true, PI / 2 - 0.6, 1.2), { y: 0.2, uv: 'keep', noGrime: true });
    },
  },

  sandbags: {
    variants: 3, grime: 0.7, grimeH: 0.25,
    build(b, v, T) {
      const g = geo(T);
      const bags = [];
      for (let k = 0; k < 3; k++) {
        const bg = new T.BoxGeometry(1, 1, 1, 4, 2, 3); const p = bg.attributes.position;
        for (let i = 0; i < p.count; i++) {
          let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
          const ex = (2 * Math.abs(x)) ** 4, ez = (2 * Math.abs(z)) ** 4;
          y *= (1 - ex * 0.55) * (1 - ez * 0.45);
          x *= 1 - (2 * Math.abs(y)) ** 2 * 0.06; z *= 1 - (2 * Math.abs(y)) ** 2 * 0.12;
          p.setXYZ(i, x, y, z);
        }
        bg.scale(0.58, 0.16, 0.34); bags.push(g.lumpy(bg, 0.012, b.rng, 9));
      }
      const put = (x, y, z, ry) => b.add('sandbag', bags[Math.floor(b.r(0, 3))], { x: x + b.r(-0.02, 0.02), y: y + b.r(-0.006, 0.006), z: z + b.r(-0.015, 0.015), ry: ry + b.r(-0.07, 0.07), rz: b.r(-0.03, 0.03), c: b.r(0.82, 1.06) });
      const course = 0.138;
      for (let c = 0; c < 7; c++) {
        const y = 0.075 + c * course;
        const rows = c < 4 ? [-0.2, 0.2] : [0];
        for (const z of rows) {
          if (c % 2 === 0) for (const x of [-0.9, -0.3, 0.3, 0.9]) put(x, y, z, 0);
          else for (const x of [-0.6, 0, 0.6]) put(x, y, z, 0);
        }
        if (c % 2 === 1 && (c < 6 || v !== 1)) for (const s of [-1, 1]) put(s * 1.04, y, 0, PI / 2);
      }
      if (v === 2) put(0.4, 0.075 + 7 * course, 0, 0.3); // a loose bag on top
    },
  },

  barrier: {
    variants: 3, grime: 0.55, grimeH: 0.35,
    build(b, v, T) {
      const g = geo(T);
      const prof = [[-0.305, 0], [0.305, 0], [0.305, 0.075], [0.2, 0.33], [0.12, 0.81], [-0.12, 0.81], [-0.2, 0.33], [-0.305, 0.075]];
      const body = g.prism(prof, 3.0, 0.02);
      if (v === 2) g.lumpy(body, 0.008, b.rng, 6, false);
      b.add('concrete', body, { ry: PI / 2, c: v === 2 ? 0.82 : 1, uvs: 0.7 });
      for (const s of [-1, 1]) for (const x of [-0.85, 0.85]) b.add('concrete_dark', g.box(0.36, 0.07, 0.01), { x, y: 0.036, z: s * 0.306, c: 0.25 });
      // steel connector loops at the ends
      for (const s of [-1, 1]) for (const y of [0.25, 0.6]) b.add('rust', new T.TorusGeometry(0.05, 0.011, 5, 10, PI), { x: s * 1.5, y, rz: s * -PI / 2, ry: PI / 2 });
      if (v === 1) for (const s of [-1, 1]) b.add('hazard_stripes', g.box(0.5, 0.2, 0.27), { x: s * 1.18, y: 0.66, uv: 'box', uvs: 2.2, noGrime: true });
      if (v === 2) b.add('rust', g.rod([1.48, 0.7, 0.04], [1.6, 0.86, 0.06], 0.007));
    },
  },

  container: {
    variants: 4, grime: 0.72, grimeH: 0.6,
    build(b, v, T) {
      const g = geo(T);
      const mat = ['container_red', 'container_blue', 'container_green', 'container_yellow'][v];
      const L = 6.058, H = 2.591, W = 2.438;
      // corrugated side wall profile (x along length, z outward), extruded up
      const corr = (len, pitch, depth) => {
        const s = new T.Shape(); const n = Math.round(len / pitch); const pw = len / n;
        s.moveTo(-len / 2, -0.004);
        for (let i = 0; i < n; i++) {
          const x0 = -len / 2 + i * pw;
          s.lineTo(x0 + pw * 0.1, 0); s.lineTo(x0 + pw * 0.22, depth); s.lineTo(x0 + pw * 0.62, depth); s.lineTo(x0 + pw * 0.74, 0);
        }
        s.lineTo(len / 2, 0); s.lineTo(len / 2, -0.004); s.lineTo(-len / 2, -0.004);
        return s;
      };
      const wall = (len, ht, pitch, depth) => new T.ExtrudeGeometry(corr(len, pitch, depth), { depth: ht, bevelEnabled: false, curveSegments: 1 });
      const inL = L - 0.3, inH = H - 0.25;
      // side walls in 3 panels with paint variation
      for (const s of [-1, 1]) for (let k = 0; k < 3; k++) {
        const w = wall(inL / 3, inH, 0.278, 0.036);
        b.add(mat, w, { x: -inL / 3 + k * inL / 3, y: s > 0 ? 0.145 + inH : 0.145, z: s * (W / 2 - 0.04), rx: s * PI / 2, c: b.r(0.85, 1.0), uvs: 0.5 });
      }
      // roof (shallow corrugation) and floor
      b.add(mat, wall(inL, W - 0.2, 0.3, 0.02), { y: H - 0.045, z: -(W - 0.2) / 2, c: 0.92, uvs: 0.5 });
      b.add('steel_dark', g.box(L - 0.1, 0.06, W - 0.1), { y: 0.12 });
      // rear end wall (corrugated) at -X
      b.add(mat, wall(W - 0.3, inH, 0.25, 0.04), { x: -L / 2 + 0.06, y: 0.145, rx: -PI / 2, ry: PI / 2, order: 'YXZ', c: 0.9, uvs: 0.5 });
      // doors at +X: two leaves with vertical stiffened panels
      for (const s of [-1, 1]) {
        const dz = s * (W / 4 - 0.035);
        b.add(mat, g.cbox(0.04, inH, W / 2 - 0.09, 0.008), { x: L / 2 - 0.07, y: 0.145 + inH / 2, z: dz, c: 0.95 });
        for (const k of [-0.32, 0, 0.32]) b.add(mat, g.cbox(0.03, inH - 0.12, 0.14, 0.01), { x: L / 2 - 0.04, y: 0.145 + inH / 2, z: dz + k * (W / 2 - 0.2) / 0.64 * 0.64, c: 0.92 });
        // locking bars with cam keepers and handles
        for (const k of [-0.36, 0.2]) {
          const z = dz + k * (W / 2 - 0.1);
          b.add('galvanised', g.cyl(0.016, 0.016, H - 0.12, 8), { x: L / 2 + 0.0, y: H / 2, z });
          for (const y of [0.16, H - 0.16]) b.add('steel_dark', g.cbox(0.06, 0.08, 0.07, 0.008), { x: L / 2 - 0.005, y, z });
          b.add('galvanised', g.cbox(0.03, 0.04, 0.36, 0.006), { x: L / 2 + 0.03, y: 1.2, z: z + 0.16 * Math.sign(-k + 0.01) * s, ry: 0 });
          for (const y of [0.55, 1.8]) b.add('steel_dark', g.cbox(0.04, 0.05, 0.06, 0.006), { x: L / 2 - 0.005, y, z });
        }
      }
      // frame: corner posts, rails, castings
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        b.add(mat, g.cbox(0.16, H - 0.24, 0.16, 0.01), { x: sx * (L / 2 - 0.08), y: H / 2, z: sz * (W / 2 - 0.08), c: 0.8 });
        for (const y of [0.059, H - 0.059]) {
          b.add('steel_dark', g.cbox(0.178, 0.118, 0.162, 0.008), { x: sx * (L / 2 - 0.089), y, z: sz * (W / 2 - 0.081), c: 0.9 });
          b.add('paint_black', g.box(0.07, 0.05, 0.005), { x: sx * (L / 2 - 0.089), y, z: sz * (W / 2 + 0.0005), c: 0.2 });
        }
      }
      for (const sz of [-1, 1]) for (const y of [0.075, H - 0.07]) b.add(mat, g.cbox(L - 0.34, y < 1 ? 0.15 : 0.13, 0.1, 0.01), { y, z: sz * (W / 2 - 0.05), c: 0.78 });
      for (const sx of [-1, 1]) for (const y of [0.075, H - 0.07]) b.add(mat, g.cbox(0.12, y < 1 ? 0.15 : 0.13, W - 0.34, 0.01), { x: sx * (L / 2 - 0.06), y, c: 0.78 });
      // forklift pockets
      for (const sz of [-1, 1]) for (const x of [-1.0, 1.0]) b.add('paint_black', g.box(0.36, 0.1, 0.01), { x, y: 0.075, z: sz * (W / 2 + 0.001), c: 0.15 });
      // markings
      const code = ['BMRU 418829 2', 'KSLU 207364 5', 'TRKU 552190 8', 'CXDU 113407 1'][v];
      b.add(`stencil:stencil_white:${41 + v}:${code};22G1`, g.plane(0.95, 0.42), { x: L / 2 - 0.02, y: 2.1, z: -0.62, ry: PI / 2, uv: 'keep', noGrime: true });
      const brand = ['TRANSKAL', 'NORVA LINE', 'OSTRAMAR', 'KESTREL'][v];
      for (const s of [-1, 1]) b.add(`stencil:stencil_white:${51 + v}:${brand}`, g.plane(3.2, 0.9), { x: 0.2, y: 1.75, z: s * (W / 2 - 0.002), ry: s > 0 ? 0 : PI, uv: 'keep', noGrime: true });
    },
  },

  pallet: {
    variants: 3, spin: 'half', grime: 0.75, grimeH: 0.1,
    build(b, v, T) {
      const g = geo(T);
      const tint = () => b.r(0.75, 1.05) * (v === 2 ? 0.75 : 1);
      for (const z of [-0.45, 0, 0.45]) for (const x of [-0.55, 0, 0.55]) addPlank(b, g, 'wood', 0.12, 0.078, z ? 0.1 : 0.14, { x, y: 0.039 + 0.022, z }, tint());
      for (const z of [-0.45, 0, 0.45]) addPlank(b, g, 'wood', 1.2, 0.022, 0.1, { y: 0.011, z }, tint());
      for (const x of [-0.55, 0, 0.55]) addPlank(b, g, 'wood', 0.1, 0.022, 1.0, { x, y: 0.111 }, tint());
      const n = v === 1 ? 6 : 7;
      for (let i = 0; i < n; i++) {
        if (v === 1 && i === 3) continue; // missing board
        addPlank(b, g, 'wood', 1.2, 0.022, 0.1 + (i % 3 === 0 ? 0.03 : 0), { y: 0.133, z: -0.45 + i * (0.9 / (n - 1)), ry: b.r(-0.01, 0.01) }, tint());
      }
    },
  },

  generator: {
    variants: 2, grime: 0.6, grimeH: 0.4,
    build(b, v, T) {
      const g = geo(T);
      const paint = v ? 'paint_tan' : 'paint_olive';
      // skid base
      for (const z of [-0.42, 0.42]) b.add('steel_dark', g.cbox(2.2, 0.12, 0.1, 0.01), { y: 0.06, z });
      b.add('steel_dark', g.cbox(2.15, 0.06, 1.0, 0.01), { y: 0.15 });
      // canopy enclosure with louvres
      b.add(paint, g.cbox(2.0, 1.05, 0.98, 0.03), { y: 0.705 });
      b.add(paint, g.cbox(2.06, 0.06, 1.04, 0.02), { y: 1.26 });
      for (const s of [-1, 1]) {
        for (let i = 0; i < 7; i++) b.add(paint, g.cbox(0.012, 0.03, 0.4, 0.004), { x: -0.98 * s, y: 0.5 + i * 0.07, z: 0, rz: 0.5 * s, c: 0.7 });
        b.add('paint_black', g.box(0.01, 0.5, 0.42), { x: -0.996 * s, y: 0.71, c: 0.2 });
        for (const x of [-0.5, 0.45]) { // access doors
          b.add(paint, g.cbox(0.62, 0.8, 0.012, 0.004), { x, y: 0.72, z: s * 0.496, c: 0.95 });
          b.add('steel', g.cbox(0.03, 0.12, 0.03, 0.005), { x: x + 0.25, y: 0.75, z: s * 0.51 });
        }
      }
      // control panel with gauges
      b.add('paint_black', g.cbox(0.5, 0.34, 0.03, 0.006), { x: 0.65, y: 0.95, z: 0.505 });
      for (const [x, y] of [[0.5, 1.02], [0.64, 1.02], [0.78, 1.02]]) { b.add('steel', g.cyl(0.035, 0.035, 0.012, 14), { x, y, z: 0.522, rx: PI / 2 }); b.add('paper', g.cyl(0.028, 0.028, 0.004, 14), { x, y, z: 0.53, rx: PI / 2 }); }
      b.add('led_green', g.cbox(0.02, 0.02, 0.01, 0.003), { x: 0.5, y: 0.88, z: 0.522, noGrime: true });
      b.add('led_red', g.cbox(0.02, 0.02, 0.01, 0.003), { x: 0.56, y: 0.88, z: 0.522, noGrime: true });
      b.add('plastic_black', g.cbox(0.06, 0.04, 0.03, 0.005), { x: 0.75, y: 0.86, z: 0.522 });
      // exhaust stack, lifting eye, fuel cap, warning label
      b.add('rust', g.cyl(0.045, 0.05, 0.35, 10), { x: -0.7, y: 1.42, z: -0.2 });
      b.add('burnt', g.cyl(0.05, 0.05, 0.02, 10), { x: -0.7, y: 1.6, z: -0.2 });
      b.add('steel_dark', new T.TorusGeometry(0.06, 0.014, 6, 12), { y: 1.36 });
      b.add('paint_black', g.cyl(0.05, 0.05, 0.05, 10), { x: 0.85, y: 1.31, z: -0.3 });
      b.add('hazard_stripes', g.box(0.3, 0.1, 0.004), { x: -0.2, y: 1.12, z: 0.5, uvs: 3, noGrime: true });
      b.add(`stencil:stencil_black:${61 + v}:60 KW  400V;DANGER HIGH VOLTAGE`, g.plane(0.5, 0.16), { x: -0.25, y: 0.95, z: 0.4975, uv: 'keep', noGrime: true });
      // cable stubs
      b.add('rubber', g.rod([0.9, 0.3, 0.45], [1.15, 0.04, 0.7], 0.022));
    },
  },

  tires: {
    variants: 3, spin: 'free', grime: 0.7, grimeH: 0.3,
    build(b, v, T) {
      const g = geo(T);
      const t = tyreGeometry(g, 0.33, 0.2, 0.2);
      const n = [5, 4, 3][v];
      for (let i = 0; i < n; i++) b.add('rubber', t, { x: b.r(-0.03, 0.03), y: 0.1 + i * 0.2 + 0.001, z: b.r(-0.03, 0.03), rx: b.r(-0.03, 0.03), rz: b.r(-0.03, 0.03), c: b.r(0.8, 1.1), uvs: 3 });
      if (v === 2) b.add('rubber', t, { x: 0.12, y: 0.34, z: 0.42, rx: PI / 2 - 0.35, c: 0.9, uvs: 3 }); // leaning one
    },
  },

  oil_drum_stack: {
    variants: 3, spin: 'quarter', grime: 0.55, grimeH: 0.4,
    build(b, v, T) {
      const g = geo(T);
      // pallet underneath
      for (const z of [-0.5, 0, 0.5]) b.add('wood', g.cbox(1.22, 0.1, 0.12, 0.006), { y: 0.05, z, c: b.r(0.8, 1) });
      for (let i = 0; i < 7; i++) b.add('wood', g.cbox(1.22, 0.022, 0.12, 0.005), { y: 0.111, z: -0.54 + i * 0.18, c: b.r(0.75, 1) });
      const mats = [['paint_blue', 'paint_blue', 'paint_blue', 'rust'], ['paint_olive', 'paint_black', 'paint_olive', 'paint_olive'], ['rust', 'paint_red', 'paint_blue', 'rust']][v];
      let i = 0;
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) addDrum(b, g, T, mats[i++], { x: sx * 0.31, y: 0.122, z: sz * 0.31, ry: b.r(0, 6) }, b.r(0.85, 1.05));
      // banding strap
      b.add('steel', new T.TorusGeometry(0.62, 0.006, 4, 40), { y: 0.55, rx: PI / 2, sx: 1, sy: 1 });
    },
  },

  cable_reel: {
    variants: 2, grime: 0.65, grimeH: 0.3,
    build(b, v, T) {
      const g = geo(T);
      const R = 0.6, wz = 0.95;
      for (const s of [-1, 1]) {
        b.add('plywood', g.cyl(R, R, 0.05, 28), { y: R, z: s * (wz / 2 - 0.025), rx: PI / 2, c: b.r(0.8, 1), uv: 'box' });
        for (let k = 0; k < 4; k++) b.add('wood', g.cbox(1.1, 0.08, 0.04, 0.005), { y: R, z: s * (wz / 2 + 0.01), rz: k * PI / 4 + 0.3, c: 0.8 });
        b.add('steel_dark', g.cyl(0.09, 0.09, 0.03, 14), { y: R, z: s * (wz / 2 + 0.035), rx: PI / 2 });
      }
      // wound cable (rings) or bare drum
      const cr = v ? 0.33 : 0.5;
      b.add(v ? 'wood' : 'rubber', g.cyl(cr, cr, wz - 0.1, 28, false), { y: R, rx: PI / 2, c: v ? 0.75 : 0.9 });
      if (!v) for (let i = 0; i < 12; i++) b.add('rubber', new T.TorusGeometry(cr, 0.018, 5, 28), { y: R, z: -wz / 2 + 0.07 + i * 0.068, c: b.r(0.7, 1) });
      b.add('rubber', g.rod([0.3, R + 0.4, 0.3], [0.9, 0.03, 0.55], 0.024));
      b.add('steel', g.cyl(0.03, 0.03, wz + 0.12, 8), { y: R, rx: PI / 2 });
    },
  },

  tank_trap: {
    variants: 2, spin: 'free', grime: 0.7, grimeH: 0.3,
    build(b, v, T) {
      const g = geo(T);
      // Czech hedgehog: three angle-iron beams crossing at the centre
      const ang = (len) => { // L-section angle iron
        const s = new T.Shape(); const w = 0.12, t = 0.014;
        s.moveTo(0, 0); s.lineTo(w, 0); s.lineTo(w, t); s.lineTo(t, t); s.lineTo(t, w); s.lineTo(0, w); s.lineTo(0, 0);
        const e = new T.ExtrudeGeometry(s, { depth: len, bevelEnabled: false }); e.translate(-0.04, -0.04, -len / 2); return e;
      };
      const len = 1.75, c = 0.62;
      const dirs = [[1, 1, 0], [-1, 1, 0], [0, 1, 1]];
      const Q = new T.Quaternion(), E = new T.Euler();
      // orient each beam so the trap rests on three-plus feet
      const beams = [[0.62, 0, 0.0], [-0.62, 0, PI / 2], [0, 0.62, PI / 4 + 0.6]];
      for (const [i, [ax, az, spin]] of beams.entries()) {
        const dir = new T.Vector3(...dirs[i]).normalize();
        Q.setFromUnitVectors(new T.Vector3(0, 0, 1), dir); E.setFromQuaternion(Q);
        const geom = ang(len); geom.rotateZ(spin); geom.applyQuaternion(Q);
        b.add('rust', geom, { y: c, ry: i * 2.1 + 0.2, c: b.r(0.75, 1) });
      }
      b.add('steel_dark', g.cbox(0.2, 0.2, 0.2, 0.02), { y: c, c: 0.6 });
      for (let i = 0; i < 4; i++) b.add('rust', g.cbox(0.05, 0.05, 0.05, 0.01), { x: b.r(-0.1, 0.1), y: c + b.r(-0.1, 0.1), z: b.r(-0.1, 0.1) });
    },
  },

  concrete_block: {
    variants: 3, spin: 'half', grime: 0.6, grimeH: 0.3,
    build(b, v, T) {
      const g = geo(T);
      const body = g.cbox(1.6, 0.8, 0.8, 0.025);
      if (v === 2) g.lumpy(body, 0.006, b.rng, 7, false);
      b.add('concrete', body, { y: 0.4, c: [1, 0.9, 0.8][v], uvs: 0.7 });
      for (const x of [-0.4, 0.4]) b.add('concrete', g.cyl(0.13, 0.14, 0.05, 18), { x, y: 0.825, c: 0.92 });
      if (v === 1) b.add(`stencil:stencil_black:71:B-14`, g.plane(0.5, 0.25), { y: 0.45, z: 0.401, uv: 'keep', noGrime: true });
      b.add('rust', new T.TorusGeometry(0.06, 0.012, 5, 10, PI), { y: 0.8, rx: 0, ry: 0 });
    },
  },

  fence_panel: {
    variants: 2, grime: 0.8, grimeH: 0.3,
    build(b, v, T) {
      const g = geo(T);
      const W = 3.4, H = 1.95;
      // tube frame
      for (const s of [-1, 1]) b.add('galvanised', g.cyl(0.021, 0.021, H, 8), { x: s * W / 2, y: H / 2 + 0.05 });
      for (const y of [0.08, H + 0.03]) b.add('galvanised', g.rod([-W / 2, y, 0], [W / 2, y, 0], 0.021, 8));
      b.add('galvanised', g.rod([0, 0.08, 0], [0, H + 0.03, 0], 0.017, 6));
      // chain-link mesh (alpha-tested, double sided)
      b.add('chainlink', g.plane(W - 0.04, H - 0.06), { y: H / 2 + 0.055, uv: 'box', uvs: 1 / 0.12, noGrime: true });
      // rubber feet blocks + couplers
      for (const s of [-1, 1]) {
        b.add('concrete_dark', g.prism([[-0.3, 0], [0.3, 0], [0.24, 0.14], [-0.24, 0.14]], 0.2, 0.01), { x: s * W / 2, ry: PI / 2, c: 0.7 });
        b.add('steel_dark', g.cyl(0.03, 0.03, 0.08, 8), { x: s * W / 2, y: 1.2 });
      }
      if (v === 1) b.add('canvas', g.plane(W - 0.1, 0.9), { y: 1.2, z: -0.025, c: 0.8, uvs: 1 }); // privacy screen strip
    },
  },

  tarp_pile: {
    variants: 3, grime: 0.7, grimeH: 0.3,
    build(b, v, T) {
      const g = geo(T);
      // lumpy draped cover over a hidden stack
      const t = new T.BoxGeometry(2.2, 1.0, 1.55, 14, 6, 10); const p = t.attributes.position;
      for (let i = 0; i < p.count; i++) {
        let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        const top = (y + 0.5);
        const sh = 1 - 0.25 * top * top;
        x *= sh; z *= sh * (1 - 0.15 * top);
        if (y > 0.3 && x < -0.3) y -= (x + 0.3) * -0.3; // slumped corner
        p.setXYZ(i, x, y, z);
      }
      g.lumpy(t, 0.05, b.rng, 3.3, true);
      const mat = ['tarp', 'canvas', 'paint_blue'][v];
      b.add(v === 2 ? 'tarp' : mat, t, { y: 0.5, c: v === 2 ? 0x6688aa : 1, uvs: 0.8 });
      // tie-down ropes and edge pegs
      for (const x of [-0.6, 0.55]) b.add('fabric', g.rod([x, 1.0, 0], [x + 0.05, 0.02, 0.88], 0.008, 4), { c: 0.9 });
      for (const x of [-0.6, 0.55]) b.add('fabric', g.rod([x, 1.0, 0], [x - 0.05, 0.02, -0.88], 0.008, 4), { c: 0.9 });
      b.add('wood', g.cbox(0.6, 0.06, 0.12, 0.01), { x: 0.9, y: 0.03, z: 0.85, ry: 0.4, c: 0.8 });
    },
  },

  ammo_box: {
    variants: 3, spin: 'half',
    build(b, v, T) {
      const g = geo(T);
      // two olive wooden ammo crates + steel cans on top
      const crate = (x, z, y, ry, w = 0.75, h = 0.24, d = 0.42) => {
        b.add('wood', g.cbox(w, h, d, 0.012), { x, y: y + h / 2, z, ry, c: 0x8a9670 });
        for (const s of [-1, 1]) b.add('wood', g.cbox(0.05, h + 0.004, d + 0.01, 0.006), { x: x + s * (w / 2 - 0.08) * Math.cos(ry), y: y + h / 2, z: z - s * (w / 2 - 0.08) * Math.sin(ry), ry, c: 0x7a8660 });
        b.add('steel_dark', g.cbox(0.05, 0.03, 0.02, 0.004), { x: x + (d / 2 + 0.005) * Math.sin(ry), y: y + h - 0.03, z: z + (d / 2 + 0.005) * Math.cos(ry), ry });
        b.add(`stencil:stencil_yellow:${81 + v}:5.56 BALL;M855  840 RDS`, g.plane(0.42, 0.16), { x: x + (d / 2 + 0.002) * Math.sin(ry), y: y + h / 2, z: z + (d / 2 + 0.002) * Math.cos(ry), ry, uv: 'keep', noGrime: true });
      };
      crate(0, 0, 0, 0, 0.98, 0.26, 0.52);
      crate(b.r(-0.08, 0.08), b.r(-0.03, 0.03), 0.26, b.r(-0.08, 0.08), 0.9, 0.22, 0.48);
      if (v !== 2) for (const [x, ry] of [[-0.2, 0.1], [0.12, -0.05]]) {
        b.add('paint_olive', g.cbox(0.28, 0.14, 0.12, 0.01), { x, y: 0.55, z: 0.02, ry });
        b.add('steel_dark', g.cbox(0.12, 0.012, 0.03, 0.003), { x, y: 0.627, z: 0.02, ry });
      }
    },
  },

  pipe_stack: {
    variants: 2, grime: 0.6, grimeH: 0.3,
    build(b, v, T) {
      const g = geo(T);
      const R = v ? 0.25 : 0.27, len = 5.8;
      const ring = (r, t) => { const pts = [[r - t, -len / 2], [r, -len / 2], [r, len / 2], [r - t, len / 2], [r - t, -len / 2]]; return g.lathe(pts, 20); };
      const pipe = ring(R, 0.022);
      for (const x of [-2.2, 0, 2.2]) b.add('wood', g.cbox(0.15, 0.12, 1.7, 0.01), { x, y: 0.06, c: 0.75 });
      const rows = [[-2 * R - 0.01, 0, 2 * R + 0.01], [-R, R]];
      const ys = [0.12 + R, 0.12 + R + R * 1.73];
      rows.forEach((row, ri) => row.forEach((z) => b.add(v ? 'rust' : 'paint_grey', pipe, { x: b.r(-0.12, 0.12), y: ys[ri], z, rz: PI / 2, c: b.r(0.8, 1.05), uv: 'scale', us: len, vs: 1.6 })));
      for (const s of [-1, 1]) b.add('wood', g.cbox(0.1, 0.08, 0.1, 0.01), { x: 1.9, y: 0.16, z: s * (3 * R + 0.06), c: 0.7 });
    },
  },

  scaffold: {
    variants: 2, grime: 0.8, grimeH: 0.3,
    build(b, v, T) {
      const g = geo(T);
      const X = 1.25, Z = 0.6, H = 4.05;
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        b.add('galvanised', g.cyl(0.024, 0.024, H, 8), { x: sx * X, y: H / 2, z: sz * Z });
        b.add('steel_dark', g.cbox(0.15, 0.01, 0.15, 0.002), { x: sx * X, y: 0.005, z: sz * Z });
      }
      for (const y of [0.15, 1.05, 2.0, 3.0, 3.95]) {
        for (const sz of [-1, 1]) b.add('galvanised', g.rod([-X, y, sz * Z], [X, y, sz * Z], 0.024, 8));
        for (const sx of [-1, 1]) b.add('galvanised', g.rod([sx * X, y, -Z], [sx * X, y, Z], 0.024, 8));
      }
      // diagonal braces + clamps
      for (const sz of [-1, 1]) b.add('galvanised', g.rod([-X, 0.15, sz * Z], [X, 2.0, sz * Z], 0.02, 6));
      b.add('galvanised', g.rod([X, 2.0, -Z], [-X, 3.95, -Z], 0.02, 6));
      // plank decks at 2.0 (full) and base, with toe boards
      for (const y of [0.1, 1.96]) for (let i = 0; i < 5; i++) {
        if (v === 1 && y < 1 && i === 2) continue;
        b.add('wood', g.cbox(2.6, 0.04, 0.235, 0.006), { y: y + 0.02, z: -0.5 + i * 0.25, c: b.r(0.75, 1.05) });
      }
      for (const sz of [-1, 1]) b.add('wood', g.cbox(2.5, 0.15, 0.025, 0.004), { y: 2.08, z: sz * (Z + 0.04), c: 0.8 });
      if (v === 0) b.add('canvas', g.plane(2.4, 1.6), { y: 3.0, z: -Z - 0.05, c: 0x6b7a62 });
    },
  },
};
