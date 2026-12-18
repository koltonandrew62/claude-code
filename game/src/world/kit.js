// Level kit (G5a). PURE data helpers that level files call at module load to build
// architecture: each helper returns { blocks, decor, props, colliders, glows } fragments
// that a LevelKit accumulator merges into a LevelDef. No three.js, no DOM.
//
// Extra LevelDef fields understood by levelBuilder (all optional, view-only):
//   decor:  [{shape:'box', min, max, mat} | {shape:'cyl', pos:[x,y,z], r, rTop?, h, mat, seg?}
//            | {shape:'beam', a:[x,y,z], b:[x,y,z], w, d?, mat} | {shape:'plane', min:[x,z], max:[x,z], y, mat, uv?}
//            | {shape:'sphere', pos, r, mat} | {shape:'grime', a:[x,z], b:[x,z], y, h, n:[nx,nz]}]
//   glows:  [{pos:{x,y,z}, color, size, pool?}]  emissive fixtures without a real light
//   strings:[{a:[x,y,z], b:[x,y,z], sag, color, bulbs}] festoon / string lights
//   water:  [{min:[x,z], max:[x,z], y}]
//   ground: {material, outer?, cuts?:[{min:[x,z], max:[x,z], depth}], openSide?:'north'|...}

export const STOREY = 3.2;
export const RISE = 0.4; // stair rise (< 0.45 step height)

/** Deterministic PRNG (mulberry32) for level authoring; never Math.random. */
export function prng(seed = 1) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.range = (lo, hi) => lo + (hi - lo) * next();
  next.int = (lo, hi) => Math.floor(lo + (hi - lo + 1) * next());
  next.pick = (arr) => arr[Math.floor(next() * arr.length)];
  next.chance = (p) => next() < p;
  return next;
}

const empty = () => ({ blocks: [], decor: [], props: [], colliders: [], glows: [], strings: [] });
const B = (x0, y0, z0, x1, y1, z1, mat, extra) => ({ min: [Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1)], max: [Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1)], mat, ...extra });

/** Accumulator: k.add(fragment) merges; k.block/prop/... shortcuts; k.out() -> fields. */
export function createLevelKit(seed = 7) {
  const acc = empty();
  const k = {
    rng: prng(seed),
    acc,
    add(frag) { for (const key of Object.keys(acc)) if (frag?.[key]) acc[key].push(...frag[key]); return frag; },
    block(min, max, mat = 'concrete', extra) { const b = { min, max, mat, ...extra }; acc.blocks.push(b); return b; },
    box(x0, y0, z0, x1, y1, z1, mat, extra) { const b = B(x0, y0, z0, x1, y1, z1, mat, extra); acc.blocks.push(b); return b; },
    deco(d) { acc.decor.push(d); return d; },
    prop(kind, x, z, yaw = 0, y = 0, extra) { const p = { kind, pos: { x, y, z }, yaw, ...extra }; acc.props.push(p); return p; },
    collider(x0, y0, z0, x1, y1, z1, surface = 'concrete') { const c = { min: { x: Math.min(x0, x1), y: Math.min(y0, y1), z: Math.min(z0, z1) }, max: { x: Math.max(x0, x1), y: Math.max(y0, y1), z: Math.max(z0, z1) }, surface }; acc.colliders.push(c); return c; },
    glow(x, y, z, color = 0xffb060, size = 0.35, pool = 0) { const g = { pos: { x, y, z }, color, size, pool }; acc.glows.push(g); return g; },
    out() { return acc; },
  };
  for (const [name, fn] of Object.entries(HELPERS)) k[name] = (...args) => k.add(fn(...args));
  return k;
}

// ---------------------------------------------------------------------------------------
// Walls with openings
/**
 * Wall along X (axis 'x') or Z (axis 'z') from a0..a1, at fixed c (other axis) with thickness t.
 * openings: [{at (centre along axis), w, bottom, top}] heights relative to y0.
 */
export function wall({ axis = 'x', a0, a1, c, t = 0.3, y0 = 0, h = STOREY, mat = 'plaster', openings = [], extra, seamless = false, ends = '' }) {
  const out = empty();
  // seamless: tag each piece with the faces that butt against a neighbour (the next piece along the
  // wall, the storey below/above, and with ends 'a'/'b' the walls it runs into) so the builder's
  // rounded edges only show on real corners, sills and reveals instead of cutting grooves.
  const lo = axis === 'x' ? 'x' : 'z', hi = lo.toUpperCase();
  const flushOf = (s, e, ys, ye) => (s > a0 + 1e-6 || ends.includes('a') ? lo : '') + (e < a1 - 1e-6 || ends.includes('b') ? hi : '') + (ys <= y0 + 1e-6 ? 'y' : '') + (ye >= y0 + h - 1e-6 ? 'Y' : '');
  const ops = openings.map((o) => ({ s: o.at - o.w / 2, e: o.at + o.w / 2, bottom: o.bottom ?? 0, top: o.top ?? 2.1, glass: o.glass, lit: o.lit }))
    .filter((o) => o.e > a0 && o.s < a1).sort((p, q) => p.s - q.s);
  const push = (s, e, ys, ye) => {
    if (e - s < 0.01 || ye - ys < 0.01) return;
    const ex = seamless ? { ...extra, flush: flushOf(s, e, ys, ye) } : extra;
    out.blocks.push(axis === 'x' ? B(s, ys, c - t / 2, e, ye, c + t / 2, mat, ex) : B(c - t / 2, ys, s, c + t / 2, ye, e, mat, ex));
  };
  let cur = a0;
  for (const o of ops) {
    push(cur, o.s, y0, y0 + h);
    push(o.s, o.e, y0, y0 + o.bottom);
    push(o.s, o.e, y0 + o.top, y0 + h);
    if (o.glass || o.lit) {
      const gm = o.lit ? o.lit : 'glass';
      const g = axis === 'x' ? B(o.s, y0 + o.bottom, c - 0.03, o.e, y0 + o.top, c + 0.03, gm, { noCollide: true, noShadow: true })
        : B(c - 0.03, y0 + o.bottom, o.s, c + 0.03, y0 + o.top, o.e, gm, { noCollide: true, noShadow: true });
      out.blocks.push(g);
    }
    cur = o.e;
  }
  push(cur, a1, y0, y0 + h);
  return out;
}

/**
 * Building shell: rectangle x0..x1, z0..z1, floors storeys, walls with door/window cutouts
 * (separate wall blocks), floor slabs, roof slab, parapet, grime bands, optional trim band.
 * doors: [{side:'n'|'s'|'e'|'w', at, w=1, h=2.1, floor=0}] (at = world coordinate along wall)
 * windows: {spacing=3.2, w=1.1, h=1.3, sill=1.0, sides='nsew', skipGround=false, lit:[0..1 prob], litMat}
 * Facade dressing (view-only decor, detail=false turns it off): projecting sills and heads, recessed
 * window frames with glazing bars, shutters on solidWindows houses, door surrounds and thresholds,
 * roller-door housings, a base course (plinth metres, plinthMat), a cornice or roof overhang, and
 * coping on all four parapets. frameMat / sillMat override the trim materials.
 */
export function building(o) {
  const { x0, z0, x1, z1, floors = 1, storey = STOREY, t = 0.3, mat = 'plaster', roofMat = 'concrete_dark', doors = [], windows = null,
    parapet = 0.9, parapetMat = null, slabs = true, roof = true, seed = 3, trim = null, grime = true, interiorMat = null,
    detail = true, frameMat = null, sillMat = 'concrete', plinth = 0.45, plinthMat = null } = o;
  const rng = prng(seed + Math.round(x0 * 7 + z0 * 13));
  const drng = prng(seed * 31 + Math.round(x0 * 5 + z1 * 3) + 11); // dressing only: never shifts the lit-window pattern
  const out = empty();
  const H = floors * storey;
  const fm = frameMat || (/corrugated|concrete|metal|brick/.test(mat) ? 'metal_painted' : 'wood');
  const pm0 = plinthMat || (mat.startsWith('_') || mat === 'plaster' ? mat : 'concrete');
  const sides = { n: { axis: 'x', a0: x0, a1: x1, c: z0 + t / 2 }, s: { axis: 'x', a0: x0, a1: x1, c: z1 - t / 2 }, w: { axis: 'z', a0: z0 + t, a1: z1 - t, c: x0 + t / 2 }, e: { axis: 'z', a0: z0 + t, a1: z1 - t, c: x1 - t / 2 } };
  for (const [sk, sd] of Object.entries(sides)) {
    const face = sk === 'n' ? z0 : sk === 's' ? z1 : sk === 'w' ? x0 : x1, sgn = sk === 'n' || sk === 'w' ? -1 : 1;
    // view-only box on this facade: a..b along the wall, ya..yb, depth da..db measured outward from the wall face
    const F = (a, b, ya, yb, da, db, m) => { const p = face + sgn * da, q = face + sgn * db; out.decor.push(sd.axis === 'x' ? { shape: 'box', min: [a, ya, Math.min(p, q)], max: [b, yb, Math.max(p, q)], mat: m } : { shape: 'box', min: [Math.min(p, q), ya, a], max: [Math.max(p, q), yb, b], mat: m }); };
    const seam = { seamless: true, ends: sd.axis === 'z' ? 'ab' : '' };
    for (let f = 0; f < floors; f++) {
      const openings = [];
      for (const d of doors) if (d.side === sk && (d.floor || 0) === f) openings.push({ at: d.at, w: d.w || 1.0, bottom: 0, top: d.h || 2.1 });
      if (windows && (windows.sides || 'nsew').includes(sk) && !(f === 0 && windows.skipGround)) {
        const sp = windows.spacing || 3.2, w = windows.w || 1.1;
        const len = sd.a1 - sd.a0, n = Math.max(0, Math.floor((len - 1.2) / sp));
        const start = sd.a0 + (len - (n - 1) * sp) / 2;
        for (let i = 0; i < n; i++) {
          const at = start + i * sp;
          if (openings.some((q) => Math.abs(q.at - at) < (q.w + w) / 2 + 0.3)) continue;
          const lit = windows.lit && rng() < windows.lit ? (windows.litMat || '_glow_window') : null;
          const shutter = !lit && windows.glass === false ? null : undefined;
          openings.push({ at, w, bottom: windows.sill ?? 1.0, top: (windows.sill ?? 1.0) + (windows.h || 1.3), glass: windows.glass !== false && !lit, lit, shutter });
        }
      }
      if (o.solidWindows) {
        // visuals keep the window cutouts; one collider per wall run (doors only) keeps physics cheap
        const frag = wall({ ...sd, ...seam, t, y0: f * storey, h: storey, mat, openings, extra: { noCollide: true } });
        out.blocks.push(...frag.blocks);
        const solid = wall({ ...sd, t, y0: f * storey, h: storey, mat, openings: openings.filter((q) => q.bottom === 0) });
        for (const b of solid.blocks) out.colliders.push(cl(b.min[0], b.min[1], b.min[2], b.max[0], b.max[1], b.max[2], 'concrete'));
      } else {
        const frag = wall({ ...sd, ...seam, t, y0: f * storey, h: storey, mat, openings });
        out.blocks.push(...frag.blocks);
      }
      if (detail) for (const q of openings) {
        const y0 = f * storey, yb = y0 + q.bottom, yt = y0 + q.top, s = q.at - q.w / 2, e = q.at + q.w / 2;
        if (q.bottom > 0) {
          // window: projecting sill, head band, then a frame with glazing bars set back in the reveal
          F(s - 0.1, e + 0.1, yb - 0.08, yb, -0.06, 0.1, sillMat);
          F(s - 0.06, e + 0.06, yt, yt + 0.12, 0, 0.035, trim || pm0);
          const g0 = -t / 2 - 0.045, g1 = -t / 2 + 0.045;
          if (q.glass || q.lit) {
            F(s, s + 0.05, yb, yt, g0, g1, fm); F(e - 0.05, e, yb, yt, g0, g1, fm); F(s, e, yb, yb + 0.05, g0, g1, fm); F(s, e, yt - 0.05, yt, g0, g1, fm);
            if (q.w >= 1.0) F(q.at - 0.02, q.at + 0.02, yb, yt, g0, g1, fm);
            if (q.top - q.bottom >= 1.25) { const ym = yb + (yt - yb) * 0.62; F(s, e, ym - 0.02, ym + 0.02, g0, g1, fm); }
          } else if (o.solidWindows && drng() < 0.7) {
            F(s, q.at - 0.012, yb, yt, -0.09, -0.05, 'wood'); F(q.at + 0.012, e, yb, yt, -0.09, -0.05, 'wood'); // closed shutters
          }
        } else {
          // door: surround; roller doors get a housing above, ordinary doors a threshold slab
          const big = q.w >= 3, jw = big ? 0.14 : 0.09, dm = big ? 'metal' : fm;
          F(s - jw, s, y0, yt + jw, 0, 0.04, dm); F(e, e + jw, y0, yt + jw, 0, 0.04, dm); F(s, e, yt, yt + jw, 0, 0.04, dm);
          if (big) F(s - 0.2, e + 0.2, yt + jw, yt + jw + 0.35, 0, 0.18, 'metal_painted');
          else if (f === 0) F(s - 0.05, e + 0.05, 0, 0.03, -t, 0.22, 'concrete');
        }
      }
    }
    if (detail && plinth > 0) {
      // base course, broken at ground-floor doors
      const cuts = doors.filter((d) => d.side === sk && !d.floor).map((d) => [d.at - (d.w || 1) / 2 - 0.16, d.at + (d.w || 1) / 2 + 0.16]).sort((p, q) => p[0] - q[0]);
      const end = (sd.axis === 'x' ? x1 : z1) + 0.04; let cur = (sd.axis === 'x' ? x0 : z0) - 0.04;
      for (const [cs, ce] of [...cuts, [end, end]]) { if (Math.min(cs, end) - cur > 0.05) F(cur, Math.min(cs, end), 0, plinth, 0, 0.04, pm0); cur = Math.max(cur, ce); }
    }
    if (grime) {
      const outward = { n: [0, -1], s: [0, 1], w: [-1, 0], e: [1, 0] }[sk];
      const cc = sk === 'n' ? z0 : sk === 's' ? z1 : sk === 'w' ? x0 : x1;
      const a = sd.axis === 'x' ? [x0, cc] : [cc, z0], b = sd.axis === 'x' ? [x1, cc] : [cc, z1];
      out.decor.push({ shape: 'grime', a, b, y: 0, h: 1.4 + rng() * 0.8, n: outward });
    }
  }
  if (slabs) for (let f = 1; f < floors; f++) out.blocks.push(B(x0 + t, f * storey - 0.2, z0 + t, x1 - t, f * storey, z1 - t, interiorMat || 'concrete'));
  if (roof) out.blocks.push(B(x0, H, z0, x1, H + 0.25, z1, roofMat));
  if (roof && parapet > 0) {
    const pm = parapetMat || mat, ph = H + 0.25 + parapet, pt = 0.25;
    out.blocks.push(B(x0, H + 0.25, z0, x1, ph, z0 + pt, pm), B(x0, H + 0.25, z1 - pt, x1, ph, z1, pm), B(x0, H + 0.25, z0 + pt, x0 + pt, ph, z1 - pt, pm), B(x1 - pt, H + 0.25, z0 + pt, x1, ph, z1 - pt, pm));
    // coping stones
    out.blocks.push(...[B(x0 - 0.05, ph, z0 - 0.05, x1 + 0.05, ph + 0.08, z0 + pt + 0.05, 'concrete', { noCollide: true }), B(x0 - 0.05, ph, z1 - pt - 0.05, x1 + 0.05, ph + 0.08, z1 + 0.05, 'concrete', { noCollide: true })]);
    if (detail) out.blocks.push(B(x0 - 0.05, ph, z0 + pt + 0.05, x0 + pt + 0.05, ph + 0.08, z1 - pt - 0.05, 'concrete', { noCollide: true }), B(x1 - pt - 0.05, ph, z0 + pt + 0.05, x1 + 0.05, ph + 0.08, z1 - pt - 0.05, 'concrete', { noCollide: true }));
  }
  // roof edge: a cornice band under a parapet, or the roof sheet oversailing the walls on a shed
  if (roof && detail) out.decor.push(parapet > 0 ? { shape: 'box', min: [x0 - 0.09, H + 0.05, z0 - 0.09], max: [x1 + 0.09, H + 0.21, z1 + 0.09], mat: 'concrete' }
    : { shape: 'box', min: [x0 - 0.28, H + 0.17, z0 - 0.28], max: [x1 + 0.28, H + 0.28, z1 + 0.28], mat: roofMat });
  if (trim) for (let f = 1; f <= floors; f++) {
    const y = f * storey - 0.15;
    out.blocks.push(B(x0 - 0.06, y, z0 - 0.06, x1 + 0.06, y + 0.18, z1 + 0.06, trim, { noCollide: true }));
  }
  return out;
}

/** Straight stair run: from (x,z) going in dir ('n','s','e','w') up to height h, width w. */
export function stairs({ x, z, dir = 'n', h, w = 1.2, y0 = 0, rise = RISE, run = 0.3, mat = 'concrete' }) {
  const out = empty();
  const n = Math.ceil((h - y0) / rise), r = (h - y0) / n;
  const dx = dir === 'e' ? 1 : dir === 'w' ? -1 : 0, dz = dir === 's' ? 1 : dir === 'n' ? -1 : 0;
  for (let i = 0; i < n; i++) {
    const a = i * run, b = (i + 1) * run, top = y0 + (i + 1) * r;
    if (dx) out.blocks.push(B(x + dx * a, y0, z - w / 2, x + dx * b, top, z + w / 2, mat));
    else out.blocks.push(B(x - w / 2, y0, z + dz * a, x + w / 2, top, z + dz * b, mat));
  }
  return out;
}

/** Catwalk along axis with grated deck, posts and handrails (rails are view-only + a waist collider). */
export function catwalk({ axis = 'x', a0, a1, c, y, w = 1.2, mat = 'metal', rails = 'both' }) {
  const out = empty();
  const deck = axis === 'x' ? B(a0, y - 0.12, c - w / 2, a1, y, c + w / 2, mat) : B(c - w / 2, y - 0.12, a0, c + w / 2, y, a1, mat);
  out.blocks.push(deck);
  const sides = rails === 'both' ? [-1, 1] : rails === 'neg' ? [-1] : rails === 'pos' ? [1] : [];
  for (const s of sides) {
    const cc = c + s * (w / 2 - 0.03);
    for (const hy of [0.5, 1.05]) {
      out.decor.push(axis === 'x' ? { shape: 'beam', a: [a0, y + hy, cc], b: [a1, y + hy, cc], w: 0.05, mat: 'metal_painted' } : { shape: 'beam', a: [cc, y + hy, a0], b: [cc, y + hy, a1], w: 0.05, mat: 'metal_painted' });
    }
    for (let a = a0; a <= a1 + 0.01; a += 1.5) {
      const p = axis === 'x' ? [a, y, cc] : [cc, y, a];
      out.decor.push({ shape: 'beam', a: p, b: [p[0], p[1] + 1.1, p[2]], w: 0.05, mat: 'metal_painted' });
    }
    out.colliders.push(axis === 'x' ? cl(a0, y, cc - 0.04, a1, y + 1.1, cc + 0.04, 'metal') : cl(cc - 0.04, y, a0, cc + 0.04, y + 1.1, a1, 'metal'));
  }
  // support hangers / posts down to the floor
  for (let a = a0 + 1; a < a1; a += 5) {
    const p = axis === 'x' ? [a, 0, c] : [c, 0, a];
    out.decor.push({ shape: 'beam', a: [p[0], 0, p[2]], b: [p[0], y - 0.12, p[2]], w: 0.14, mat: 'metal_painted' });
  }
  return out;
}
const cl = (x0, y0, z0, x1, y1, z1, surface) => ({ min: { x: x0, y: y0, z: z0 }, max: { x: x1, y: y1, z: z1 }, surface });

/** Container stack: count high at (x,z), long axis 'x' or 'z'. Colour per box from palette. */
export const CONTAINER = { L: 6.06, W: 2.44, H: 2.59 };
export function containerStack({ x, z, axis = 'x', high = 1, colors, seed = 1, open = false }) {
  const out = empty();
  const rng = prng(seed);
  const pal = colors || ['container_red', 'container_blue', 'container_green', 'container_yellow', 'rust'];
  const hx = (axis === 'x' ? CONTAINER.L : CONTAINER.W) / 2, hz = (axis === 'x' ? CONTAINER.W : CONTAINER.L) / 2;
  for (let i = 0; i < high; i++) {
    const jx = i ? rng.range(-0.12, 0.12) : 0, jz = i ? rng.range(-0.08, 0.08) : 0;
    const y0 = i * CONTAINER.H, y1 = y0 + CONTAINER.H;
    const mat = rng.pick(pal);
    out.blocks.push(B(x - hx + jx, y0, z - hz + jz, x + hx + jx, y1 - 0.01, z + hz + jz, mat));
    // corner castings + door bars on the ends (view-only detail)
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const cx = x + jx + sx * (hx - 0.09), cz = z + jz + sz * (hz - 0.09);
      out.decor.push({ shape: 'box', min: [cx - 0.1, y0, cz - 0.1], max: [cx + 0.1, y1, cz + 0.1], mat: 'metal' });
    }
    const endA = axis === 'x' ? [x + jx + hx + 0.02, z + jz] : [x + jx, z + jz + hz + 0.02];
    for (const off of [-0.75, -0.3, 0.3, 0.75]) {
      if (axis === 'x') out.decor.push({ shape: 'box', min: [endA[0] - 0.02, y0 + 0.15, endA[1] + off - 0.03], max: [endA[0] + 0.03, y1 - 0.15, endA[1] + off + 0.03], mat: 'metal' });
      else out.decor.push({ shape: 'box', min: [endA[0] + off - 0.03, y0 + 0.15, endA[1] - 0.02], max: [endA[0] + off + 0.03, y1 - 0.15, endA[1] + 0.03], mat: 'metal' });
    }
  }
  return out;
}

/** Chain-link / panel fence: posts + mesh panel (view) + collider. gaps: [{at, w}] along axis. */
export function fence({ axis = 'x', a0, a1, c, h = 2.4, mat = 'metal', gaps = [], razor = true }) {
  const out = empty();
  const segs = []; let cur = a0;
  for (const g of [...gaps].sort((p, q) => p.at - q.at)) { segs.push([cur, g.at - g.w / 2]); cur = g.at + g.w / 2; }
  segs.push([cur, a1]);
  for (const [s, e] of segs) {
    if (e - s < 0.1) continue;
    const P = (a, y) => (axis === 'x' ? [a, y, c] : [c, y, a]);
    for (let a = s; a <= e + 0.01; a += Math.min(3, (e - s))) out.decor.push({ shape: 'beam', a: P(a, 0), b: P(a, h + (razor ? 0.35 : 0)), w: 0.07, mat });
    out.decor.push({ shape: 'beam', a: P(s, h - 0.05), b: P(e, h - 0.05), w: 0.05, mat });
    out.decor.push({ shape: 'beam', a: P(s, 0.1), b: P(e, 0.1), w: 0.04, mat });
    out.decor.push(axis === 'x' ? { shape: 'box', min: [s, 0.05, c - 0.01], max: [e, h, c + 0.01], mat: '_mesh_fence' } : { shape: 'box', min: [c - 0.01, 0.05, s], max: [c + 0.01, h, e], mat: '_mesh_fence' });
    if (razor) for (const dy of [h + 0.2]) out.decor.push({ shape: 'beam', a: P(s, dy), b: P(e, dy), w: 0.16, mat: '_razor' });
    out.colliders.push(axis === 'x' ? cl(s, 0, c - 0.06, e, h, c + 0.06, 'metal') : cl(c - 0.06, 0, s, c + 0.06, h, e, 'metal'));
  }
  return out;
}

/** Solid boundary/compound wall with optional gaps, cap and broken top. */
export function solidWall({ axis = 'x', a0, a1, c, h = 2.6, t = 0.4, mat = 'plaster', gaps = [], broken = 0, seed = 5, cap = 'concrete' }) {
  const out = empty(); const rng = prng(seed);
  const segs = []; let cur = a0;
  for (const g of [...gaps].sort((p, q) => p.at - q.at)) { segs.push([cur, g.at - g.w / 2]); cur = g.at + g.w / 2; }
  segs.push([cur, a1]);
  for (const [s, e] of segs) {
    if (e - s < 0.2) continue;
    // split into panels of 2-5 m with varying top height when broken
    let a = s;
    while (a < e - 0.01) {
      const len = Math.min(e - a, broken ? rng.range(1.5, 4.5) : e - a);
      const hh = broken && rng() < broken ? h * rng.range(0.35, 0.8) : h;
      out.blocks.push(axis === 'x' ? B(a, 0, c - t / 2, a + len, hh, c + t / 2, mat) : B(c - t / 2, 0, a, c + t / 2, hh, a + len));
      out.blocks[out.blocks.length - 1].mat = mat;
      if (cap && hh === h) out.blocks.push(axis === 'x' ? B(a - 0.03, hh, c - t / 2 - 0.04, a + len + 0.03, hh + 0.08, c + t / 2 + 0.04, cap, { noCollide: true }) : B(c - t / 2 - 0.04, hh, a - 0.03, c + t / 2 + 0.04, hh + 0.08, a + len + 0.03, cap, { noCollide: true }));
      a += len;
    }
    const n = axis === 'x' ? [0, 1] : [1, 0];
    for (const sgn of [-1, 1]) {
      const off = sgn * (t / 2 + 0.01);
      out.decor.push(axis === 'x' ? { shape: 'grime', a: [s, c + off], b: [e, c + off], y: 0, h: 1.0, n: [0, sgn] } : { shape: 'grime', a: [c + off, s], b: [c + off, e], y: 0, h: 1.0, n: [sgn, 0] });
    }
    void n;
  }
  return out;
}

/** Road strip with curbs (0.15 m, colliding as step), sidewalk optional, centre dashes and edge lines. */
export function road({ axis = 'z', a0, a1, c, w = 8, curb = true, sidewalk = 2.2, markings = true, mat = '_road', lineMat = '_paint', dashed = true }) {
  const out = empty();
  const P = (s, e, cc0, cc1, y, m, uv) => (axis === 'x' ? { shape: 'plane', min: [s, cc0], max: [e, cc1], y, mat: m, uv } : { shape: 'plane', min: [cc0, s], max: [cc1, e], y, mat: m, uv });
  out.decor.push(P(a0, a1, c - w / 2, c + w / 2, 0.012, mat));
  if (markings) {
    if (dashed) for (let a = a0 + 1; a < a1 - 3; a += 6) out.decor.push(P(a, a + 3, c - 0.07, c + 0.07, 0.02, lineMat));
    out.decor.push(P(a0, a1, c - w / 2 + 0.3, c - w / 2 + 0.42, 0.02, lineMat), P(a0, a1, c + w / 2 - 0.42, c + w / 2 - 0.3, 0.02, lineMat));
  }
  if (curb) for (const sgn of [-1, 1]) {
    const e0 = c + sgn * w / 2, e1 = e0 + sgn * 0.25;
    out.blocks.push(axis === 'x' ? B(a0, 0, Math.min(e0, e1), a1, 0.15, Math.max(e0, e1), 'concrete', { noShadow: true }) : B(Math.min(e0, e1), 0, a0, Math.max(e0, e1), 0.15, a1, 'concrete', { noShadow: true }));
    if (sidewalk > 0) {
      const s0 = e1, s1 = e1 + sgn * sidewalk;
      out.blocks.push(axis === 'x' ? B(a0, 0, Math.min(s0, s1), a1, 0.13, Math.max(s0, s1), 'tile', { noShadow: true }) : B(Math.min(s0, s1), 0, a0, Math.max(s0, s1), 0.13, a1, 'tile', { noShadow: true }));
    }
  }
  return out;
}

/** Lamp post (view) + glow + thin collider. kind 'street' | 'sodium_mast' | 'wall'. */
export function lampPost({ x, z, yaw = 0, h = 7, kind = 'street', color = 0xffa040, pool = 9 }) {
  const out = empty();
  const dx = Math.sin(yaw) * -1, dz = Math.cos(yaw) * -1; // arm points toward yaw facing (-Z at yaw 0)
  if (kind === 'wall') {
    out.decor.push({ shape: 'box', min: [x - 0.12, h - 0.1, z - 0.12], max: [x + 0.12, h + 0.12, z + 0.12], mat: 'metal_painted' });
    out.glows.push({ pos: { x, y: h - 0.14, z }, color, size: 0.28, pool });
    return out;
  }
  out.decor.push({ shape: 'cyl', pos: [x, 0, z], r: kind === 'sodium_mast' ? 0.28 : 0.1, rTop: kind === 'sodium_mast' ? 0.16 : 0.07, h, mat: 'metal_painted', seg: 8 });
  out.decor.push({ shape: 'cyl', pos: [x, 0, z], r: kind === 'sodium_mast' ? 0.45 : 0.2, h: 0.45, mat: 'concrete', seg: 8 });
  if (kind === 'sodium_mast') {
    out.decor.push({ shape: 'box', min: [x - 1.6, h, z - 0.25], max: [x + 1.6, h + 0.2, z + 0.25], mat: 'metal' });
    for (const ox of [-1.2, -0.4, 0.4, 1.2]) {
      out.decor.push({ shape: 'box', min: [x + ox - 0.3, h + 0.2, z - 0.35], max: [x + ox + 0.3, h + 0.75, z + 0.1], mat: 'metal_painted' });
      out.glows.push({ pos: { x: x + ox, y: h + 0.45, z: z + 0.14 }, color, size: 0.45, pool: ox === -0.4 ? pool * 1.8 : 0 });
    }
  } else {
    const ax = x + dx * 1.6, az = z + dz * 1.6;
    out.decor.push({ shape: 'beam', a: [x, h - 0.1, z], b: [ax, h + 0.15, az], w: 0.08, mat: 'metal_painted' });
    out.decor.push({ shape: 'box', min: [ax - 0.3, h + 0.02, az - 0.18], max: [ax + 0.3, h + 0.2, az + 0.18], mat: 'metal_painted' });
    out.glows.push({ pos: { x: ax, y: h - 0.02, z: az }, color, size: 0.32, pool });
  }
  out.colliders.push(cl(x - 0.15, 0, z - 0.15, x + 0.15, h, z + 0.15, 'metal'));
  return out;
}

/** Rooftop parapet ring on an existing roof at height y. */
export function parapet({ x0, z0, x1, z1, y, h = 0.9, t = 0.25, mat = 'plaster' }) {
  const out = empty();
  out.blocks.push(B(x0, y, z0, x1, y + h, z0 + t, mat), B(x0, y, z1 - t, x1, y + h, z1, mat), B(x0, y, z0 + t, x0 + t, y + h, z1 - t, mat), B(x1 - t, y, z0 + t, x1, y + h, z1 - t, mat));
  return out;
}

/** Ladder (view-only) on a wall face: rails + rungs from y0 to y1. */
export function ladder({ x, z, y0 = 0, y1, axis = 'x', mat = 'metal_painted' }) {
  const out = empty();
  for (const s of [-0.22, 0.22]) {
    const p = axis === 'x' ? [x + s, 0, z] : [x, 0, z + s];
    out.decor.push({ shape: 'beam', a: [p[0], y0, p[2]], b: [p[0], y1 + 1, p[2]], w: 0.05, mat });
  }
  for (let y = y0 + 0.3; y < y1; y += 0.3) out.decor.push(axis === 'x' ? { shape: 'beam', a: [x - 0.22, y, z], b: [x + 0.22, y, z], w: 0.03, mat } : { shape: 'beam', a: [x, y, z - 0.22], b: [x, y, z + 0.22], w: 0.03, mat });
  return out;
}

/** Awning (fabric slab) supported by two poles; view-only. */
export function awning({ x0, z0, x1, z1, y = 2.5, drop = 0.3, mat = 'fabric', poles = true }) {
  const out = empty();
  out.decor.push({ shape: 'beam', a: [(x0 + x1) / 2, y + drop, z0], b: [(x0 + x1) / 2, y, z1], w: x1 - x0, d: 0.04, mat });
  if (poles) for (const px of [x0 + 0.1, x1 - 0.1]) out.decor.push({ shape: 'beam', a: [px, 0, z1 - 0.1], b: [px, y, z1 - 0.1], w: 0.06, mat: 'wood' });
  return out;
}

/** Market stall: counter (cover, collides), awning, goods on top (view). */
export function stall({ x, z, yaw = 0, w = 3, d = 1.6, mat = 'fabric', seed = 1 }) {
  const out = empty(); const rng = prng(seed);
  const along = Math.abs(Math.sin(yaw)) > 0.7 ? 'z' : 'x';
  const hw = w / 2, hd = d / 2;
  const [x0, x1, z0, z1] = along === 'x' ? [x - hw, x + hw, z - hd, z + hd] : [x - hd, x + hd, z - hw, z + hw];
  out.blocks.push(B(x0, 0, z0, x1, 0.95, z1, 'wood'));
  out.blocks.push(B(x0 - 0.05, 0.95, z0 - 0.05, x1 + 0.05, 1.0, z1 + 0.05, 'plywood', { noCollide: true }));
  // goods: small crates / sacks on the counter
  const n = rng.int(3, 6);
  for (let i = 0; i < n; i++) {
    const gx = rng.range(x0 + 0.3, x1 - 0.3), gz = rng.range(z0 + 0.25, z1 - 0.25), s = rng.range(0.25, 0.45);
    const m = rng.pick(['_goods_a', '_goods_b', '_goods_c', 'wood', 'tarp']);
    if (rng() < 0.5) out.decor.push({ shape: 'box', min: [gx - s / 2, 1.0, gz - s / 2], max: [gx + s / 2, 1.0 + s * 0.7, gz + s / 2], mat: m });
    else out.decor.push({ shape: 'sphere', pos: [gx, 1.0 + s * 0.35, gz], r: s * 0.5, mat: m, squash: 0.7 });
  }
  // posts and sloped canvas roof
  const top = 2.6;
  for (const [px, pz] of [[x0, z0], [x1, z0], [x0, z1], [x1, z1]]) out.decor.push({ shape: 'beam', a: [px, 0, pz], b: [px, top - 0.1, pz], w: 0.07, mat: 'wood' });
  if (along === 'x') out.decor.push({ shape: 'beam', a: [x, top, z0 - 0.3], b: [x, top - 0.45, z1 + 0.4], w: w + 0.3, d: 0.03, mat });
  else out.decor.push({ shape: 'beam', a: [x0 - 0.3, top, z], b: [x1 + 0.4, top - 0.45, z], w: w + 0.3, d: 0.03, mat, flat: true });
  return out;
}

/** Lattice radio tower centred at (x,z): tapering legs + bracing (view) + base collider. */
export function latticeTower({ x, z, h = 42, base = 5, top = 1.2, mat = 'metal_painted', light = true }) {
  const out = empty();
  const leg = (sx, sz, y) => { const k = y / h, s = base / 2 + (top / 2 - base / 2) * k; return [x + sx * s, y, z + sz * s]; };
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (const [sx, sz] of corners) out.decor.push({ shape: 'beam', a: leg(sx, sz, 0), b: leg(sx, sz, h), w: 0.18, mat });
  const step = 3;
  for (let y = 0; y < h - 0.1; y += step) {
    const y2 = Math.min(h, y + step);
    for (let i = 0; i < 4; i++) {
      const [ax, az] = corners[i], [bx, bz] = corners[(i + 1) % 4];
      out.decor.push({ shape: 'beam', a: leg(ax, az, y2), b: leg(bx, bz, y2), w: 0.08, mat });
      out.decor.push({ shape: 'beam', a: leg(ax, az, y), b: leg(bx, bz, y2), w: 0.06, mat });
      out.decor.push({ shape: 'beam', a: leg(bx, bz, y), b: leg(ax, az, y2), w: 0.06, mat });
    }
  }
  // antennas and dishes
  out.decor.push({ shape: 'cyl', pos: [x, h, z], r: 0.06, h: 7, mat: 'metal', seg: 6 });
  out.decor.push({ shape: 'cyl', pos: [x + 0.7, h - 6, z], r: 0.9, rTop: 0.9, h: 0.25, mat: 'metal_painted', seg: 14 });
  out.decor.push({ shape: 'box', min: [x - 0.5, h * 0.55, z - 0.9], max: [x + 0.5, h * 0.55 + 2.2, z - 0.7], mat: 'metal' });
  for (const [sx, sz] of corners) out.blocks.push(B(leg(sx, sz, 0)[0] - 0.45, 0, leg(sx, sz, 0)[2] - 0.45, leg(sx, sz, 0)[0] + 0.45, 0.6, leg(sx, sz, 0)[2] + 0.45, 'concrete'));
  if (light) { out.glows.push({ pos: { x, y: h + 7, z }, color: 0xff2a1a, size: 0.5, pool: 0, blink: 1.2 }); out.glows.push({ pos: { x, y: h * 0.55 + 0.2, z: z - 1 }, color: 0xff2a1a, size: 0.35, pool: 0, blink: 1.2 }); }
  return out;
}

/** Vertical cylindrical tank with collider, roof cone, ladder ring and bund-ready footprint. */
export function tank({ x, z, r = 7, h = 12, mat = 'metal_painted' }) {
  const out = empty();
  out.decor.push({ shape: 'cyl', pos: [x, 0, z], r, h, mat, seg: 28 });
  out.decor.push({ shape: 'cyl', pos: [x, h, z], r: r + 0.05, rTop: r * 0.15, h: r * 0.18, mat: 'metal', seg: 28 });
  out.decor.push({ shape: 'cyl', pos: [x, 0, z], r: r + 0.25, h: 0.35, mat: 'concrete', seg: 28 });
  for (let i = 1; i < 4; i++) out.decor.push({ shape: 'cyl', pos: [x, h * i / 4, z], r: r + 0.04, h: 0.12, mat: 'rust', seg: 28 });
  out.decor.push({ shape: 'beam', a: [x + r + 0.3, 0, z], b: [x + r * 0.35, h + 0.2, z], w: 0.35, mat: 'metal' });
  // collider: inscribed + cross boxes approximating the cylinder
  const a = r * 0.92, b = r * 0.55;
  out.colliders.push(cl(x - a, 0, z - b, x + a, h, z + b, 'metal'), cl(x - b, 0, z - a, x + b, h, z + a, 'metal'));
  return out;
}

/** Remove clutter props that would sit on top of markers (spawns must stand on open ground). */
export function clearAround(kit, markers, radius = 1.3) {
  const pts = Object.values(markers);
  kit.acc.props = kit.acc.props.filter((p) => !pts.some((m) => Math.abs(m.x - p.pos.x) < radius + 0.8 && Math.abs(m.z - p.pos.z) < radius + 0.8 && Math.abs((m.y || 0) - (p.pos.y || 0)) < 1.5));
}

const HELPERS = { wall, building, stairs, catwalk, containerStack, fence, solidWall, road, lampPost, parapet, ladder, awning, stall, latticeTower, tank };
