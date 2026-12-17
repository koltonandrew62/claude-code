// Gun geometry builder (O2). Collects primitive parts per material slot, then merges
// them into one mesh per slot so a whole weapon costs a handful of draw calls.
// Gun space: metres, muzzle toward -Z, +Z toward the shooter, +Y up, origin at the
// top of the pistol grip. Side profiles are authored as [z, y] point lists.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const M_ZY = new THREE.Matrix4().set(0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1); // shape(z,y) extruded along x
const M_ZX = new THREE.Matrix4().set(0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 1); // shape(z,x) extruded along y
const M_XY = new THREE.Matrix4(); // shape(x,y) extruded along z
const PLANES = { zy: M_ZY, zx: M_ZX, xy: M_XY };

/** Build a THREE.Shape (or Path) from [a, b, radius?] points, filleting corners. */
export function shapeFrom(pts, r = 0, PathClass = THREE.Shape) {
  const s = new PathClass();
  const n = pts.length;
  const P = (i) => pts[(i + n) % n];
  const rad = (i) => (P(i)[2] ?? r);
  const corner = (i) => {
    const p = P(i), a = P(i - 1), b = P(i + 1), ri = rad(i);
    if (!ri) return { in: [p[0], p[1]], out: [p[0], p[1]], c: null };
    const la = Math.hypot(a[0] - p[0], a[1] - p[1]) || 1, lb = Math.hypot(b[0] - p[0], b[1] - p[1]) || 1;
    const ka = Math.min(ri, la * 0.49) / la, kb = Math.min(ri, lb * 0.49) / lb;
    return { in: [p[0] + (a[0] - p[0]) * ka, p[1] + (a[1] - p[1]) * ka], out: [p[0] + (b[0] - p[0]) * kb, p[1] + (b[1] - p[1]) * kb], c: p };
  };
  const c0 = corner(0);
  s.moveTo(c0.out[0], c0.out[1]);
  for (let i = 1; i <= n; i++) {
    const c = corner(i);
    s.lineTo(c.in[0], c.in[1]);
    if (c.c) s.quadraticCurveTo(c.c[0], c.c[1], c.out[0], c.out[1]);
  }
  return s;
}

/** Rounded rectangle point list centred at (a, b). */
export function rrect(a, b, w, h, r = 0) {
  return [[a - w / 2, b - h / 2, r], [a + w / 2, b - h / 2, r], [a + w / 2, b + h / 2, r], [a - w / 2, b + h / 2, r]];
}

function normalize(g) {
  let out = g.index ? g.toNonIndexed() : g;
  if (out !== g) g.dispose();
  for (const k of Object.keys(out.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') out.deleteAttribute(k);
  if (!out.attributes.uv) out.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(out.attributes.position.count * 2), 2));
  if (!out.attributes.normal) out.computeVertexNormals();
  out.clearGroups();
  return out;
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _v = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1);
function place(g, o = {}) {
  _e.set(o.rx || 0, o.ry || 0, o.rz || 0, 'XYZ');
  _q.setFromEuler(_e);
  _v.set(o.x || 0, o.y || 0, o.z || 0);
  _s.set(o.sx ?? 1, o.sy ?? 1, o.sz ?? 1);
  _m.compose(_v, _q, _s);
  g.applyMatrix4(_m);
  return g;
}

/**
 * Part collector. `hi` = first-person detail level, false = world LOD.
 * Every primitive takes a material slot key first: metal, steel, polymer, wood,
 * rubber, dark, lens, glow, brass (resolved to real materials in gunModels.js).
 */
export class GunBuilder {
  constructor(hi = true, alias = { rubber: 'polymer' }) {
    this.hi = hi;
    this.alias = alias; // slot folding keeps each weapon under ~9 draw calls
    this.slots = new Map();
    this.seg = hi ? 20 : 8;        // radial segments
    this.curve = hi ? 5 : 2;       // shape curve segments
    this.bevelSeg = hi ? 2 : 1;
  }
  add(mat, g) {
    mat = this.alias[mat] || mat;
    if (!this.slots.has(mat)) this.slots.set(mat, []);
    this.slots.get(mat).push(normalize(g));
    return g;
  }
  /** Extrude a 2D outline. plane 'zy' (side profile, width along x), 'zx' (top plan, thickness along y), 'xy' (front, depth along z). */
  extrude(mat, pts, depth, o = {}) {
    const shape = shapeFrom(pts, o.r || 0);
    for (const h of o.holes || []) shape.holes.push(shapeFrom(h, o.hr ?? 0.0008, THREE.Path));
    const bev = Math.min(o.bevel ?? 0.0008, depth * 0.45);
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: Math.max(1e-4, depth - bev * 2), bevelEnabled: bev > 0, bevelThickness: bev, bevelSize: bev,
      bevelOffset: -bev, bevelSegments: bev > 0 ? (o.bevelSeg ?? this.bevelSeg) : 0, curveSegments: o.curve ?? this.curve,
    });
    geo.translate(0, 0, -(depth - bev * 2) / 2);
    geo.applyMatrix4(PLANES[o.plane || 'zy']);
    place(geo, o);
    return this.add(mat, geo);
  }
  /** Side-profile extrusion centred on x (default 0). */
  profile(mat, pts, width, o = {}) { return this.extrude(mat, pts, width, { ...o, plane: 'zy' }); }
  /** Rounded box (bevelled) centred at x,y,z. */
  rbox(mat, w, h, d, x, y, z, bevel = 0.001, o = {}) {
    return this.extrude(mat, rrect(0, 0, d, h, o.r ?? 0), w, { bevel, ...o, x, y, z, plane: 'zy' });
  }
  box(mat, w, h, d, x, y, z, o = {}) { return this.add(mat, place(new THREE.BoxGeometry(w, h, d), { ...o, x, y, z })); }
  /** Lathe along Z. prof = [[radius, z], ...] in increasing z. */
  lathe(mat, prof, o = {}) {
    const pts = prof.map(([r, z]) => new THREE.Vector2(Math.max(r, 0), z));
    const geo = new THREE.LatheGeometry(pts, o.seg ?? this.seg);
    geo.rotateX(Math.PI / 2);
    place(geo, o);
    return this.add(mat, geo);
  }
  /** Cylinder along an axis ('x' | 'y' | 'z'). */
  cyl(mat, r, len, x, y, z, axis = 'z', o = {}) {
    const geo = new THREE.CylinderGeometry(o.r2 ?? r, r, len, o.seg ?? (this.hi ? 14 : 6), 1, false);
    if (axis === 'z') geo.rotateX(Math.PI / 2);
    else if (axis === 'x') geo.rotateZ(Math.PI / 2);
    return this.add(mat, place(geo, { ...o, x, y, z }));
  }
  torus(mat, R, r, x, y, z, o = {}) {
    const geo = new THREE.TorusGeometry(R, r, this.hi ? 6 : 3, this.hi ? 14 : 6, o.arc ?? Math.PI * 2);
    return this.add(mat, place(geo, { ...o, x, y, z }));
  }
  /** Small screw / pin head on a side face (+x or -x). */
  screw(mat, r, x, y, z, side = 1) {
    if (!this.hi) return;
    this.cyl(mat, r, 0.0016, x + side * 0.0006, y, z, 'x', { seg: 10 });
    this.box('dark', 0.0008, r * 0.35, r * 1.6, x + side * 0.0014, y, z, { rx: 0.6 });
  }
  /** Through-pin visible on both sides of a part of width w. */
  pin(mat, r, w, y, z) { this.cyl(mat, r, w + 0.0012, 0, y, z, 'x', { seg: this.hi ? 10 : 5 }); }

  /** Picatinny rail on top: z0 < z1, base at y, width w. Teeth are notches in the side profile. */
  rail(mat, z0, z1, y, w = 0.021, o = {}) {
    const h = 0.0055, tooth = 0.0048, pitch = 0.01;
    const pts = [[z0, y], [z1, y]];
    const top = y + h;
    const n = Math.floor((z1 - z0 - 0.004) / pitch);
    const start = z0 + ((z1 - z0) - n * pitch) / 2;
    const up = [[z1, top]];
    for (let i = n - 1; i >= 0; i--) {
      const a = start + i * pitch + (pitch - tooth) / 2;
      up.push([a + tooth, top], [a + tooth, top - 0.0028], [a, top - 0.0028], [a, top]);
    }
    up.push([z0, top]);
    this.profile(mat, pts.concat(up), w, { bevel: 0.0005, curve: 1, x: o.x || 0 });
    // dovetail undercut (narrower neck)
    if (this.hi) this.box('dark', w + 0.0004, 0.0012, z1 - z0 - 0.002, o.x || 0, y + 0.0012, (z0 + z1) / 2);
  }
  /** Mesh groups by slot: [{mat, geometry}] */
  build() {
    const out = [];
    for (const [mat, list] of this.slots) out.push({ mat, geometry: list.length === 1 ? list[0] : mergeGeometries(list, false) });
    return out;
  }
}
