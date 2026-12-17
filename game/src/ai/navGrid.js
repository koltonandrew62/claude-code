// Navigation grid for enemy AI (owned by A1). A 2.5D height field rasterised from the
// static AABB colliders: every cell has a floor height (ground or the top of a block stack
// that grows from the ground in steps), a blocked flag (an obstacle inflated by the agent
// radius intrudes into the body volume above that floor) and the obstruction height (used to
// find cover). A* with a node cap, string-pulling smoothing and connected components.
// Pure logic: no three.js, no DOM. Rebuilt on mission load / checkpoint restore.

const SQRT2 = Math.SQRT2;
const NB = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, SQRT2], [1, -1, SQRT2], [-1, 1, SQRT2], [-1, -1, SQRT2]];

export class NavGrid {
  /**
   * @param {Array<{min,max}>} colliders static AABBs
   * @param {{min:{x,z}, max:{x,z}}} bounds playable bounds
   * @param {object} [opts] cellSize (0.8), radius (0.4), height (1.7), step (0.5), maxDrop (1.3), maxCells
   */
  constructor(colliders, bounds, opts = {}) {
    this.radius = opts.radius ?? 0.4;
    this.height = opts.height ?? 1.7;
    this.step = opts.step ?? 0.5;
    this.maxDrop = opts.maxDrop ?? 1.3;
    let cs = opts.cellSize ?? 0.8;
    const bx = Math.max(1, bounds.max.x - bounds.min.x), bz = Math.max(1, bounds.max.z - bounds.min.z);
    const maxCells = opts.maxCells ?? 450000;
    while ((bx / cs) * (bz / cs) > maxCells) cs *= 1.12;
    this.cs = cs;
    this.ox = bounds.min.x; this.oz = bounds.min.z;
    this.w = Math.max(1, Math.ceil(bx / cs)); this.h = Math.max(1, Math.ceil(bz / cs));
    const n = this.w * this.h;
    this.n = n;
    this.floor = new Float32Array(n);
    this.blocked = new Uint8Array(n);
    this.obsH = new Float32Array(n);
    this.comp = new Int32Array(n);
    this.cover = new Uint8Array(n);
    // A* scratch
    this.g = new Float32Array(n);
    this.parent = new Int32Array(n);
    this.stamp = new Uint32Array(n);
    this.closed = new Uint32Array(n);
    this.search = 0;
    this.heapIdx = new Int32Array(Math.min(n, 65536));
    this.heapF = new Float32Array(this.heapIdx.length);
    this.build(colliders || []);
  }

  // ---- cell helpers ----
  ix(x) { return Math.floor((x - this.ox) / this.cs); }
  iz(z) { return Math.floor((z - this.oz) / this.cs); }
  inside(ix, iz) { return ix >= 0 && iz >= 0 && ix < this.w && iz < this.h; }
  cellAt(x, z) { const ix = this.ix(x), iz = this.iz(z); return this.inside(ix, iz) ? iz * this.w + ix : -1; }
  cx(i) { return this.ox + ((i % this.w) + 0.5) * this.cs; }
  cz(i) { return this.oz + (Math.floor(i / this.w) + 0.5) * this.cs; }
  cellPos(i) { return { x: this.cx(i), y: this.floor[i], z: this.cz(i) }; }
  walkable(i) { return i >= 0 && i < this.n && !this.blocked[i]; }
  /** Directed edge test a -> b (neighbouring cells). */
  canStep(a, b) {
    if (!this.walkable(b) || !this.walkable(a)) return false;
    const d = this.floor[b] - this.floor[a];
    return d <= this.step && -d <= this.maxDrop;
  }

  _range(minX, maxX, minZ, maxZ) {
    const cs = this.cs;
    return {
      x0: Math.max(0, Math.ceil((minX - this.ox) / cs - 0.5)), x1: Math.min(this.w - 1, Math.floor((maxX - this.ox) / cs - 0.5)),
      z0: Math.max(0, Math.ceil((minZ - this.oz) / cs - 0.5)), z1: Math.min(this.h - 1, Math.floor((maxZ - this.oz) / cs - 0.5)),
    };
  }

  build(colliders) {
    const { w, floor, blocked, obsH } = this;
    const list = colliders.filter((c) => c && c.min && c.max && c.max.y > 0.02).slice().sort((a, b) => a.min.y - b.min.y || a.max.y - b.max.y);
    // 1. floors: a block raises the floor only if it rests on (or steps up from) the current floor
    for (const c of list) {
      const r = this._range(c.min.x, c.max.x, c.min.z, c.max.z);
      for (let z = r.z0; z <= r.z1; z++) for (let x = r.x0; x <= r.x1; x++) {
        const i = z * w + x;
        if (c.min.y <= floor[i] + this.step && c.max.y > floor[i]) floor[i] = c.max.y;
      }
    }
    // 2. obstruction: inflated boxes intruding into [floor+step, floor+height]
    const R = this.radius;
    for (const c of list) {
      const r = this._range(c.min.x - R, c.max.x + R, c.min.z - R, c.max.z + R);
      for (let z = r.z0; z <= r.z1; z++) for (let x = r.x0; x <= r.x1; x++) {
        const i = z * w + x, f = floor[i];
        if (c.min.y < f + this.height && c.max.y > f + this.step) {
          blocked[i] = 1;
          const oh = c.max.y - f;
          if (oh > obsH[i]) obsH[i] = oh;
        }
      }
    }
    // 3. connected components (two-way edges only) and cover flags
    this.comp.fill(-1);
    let cid = 0;
    const queue = new Int32Array(this.n);
    for (let s = 0; s < this.n; s++) {
      if (blocked[s] || this.comp[s] >= 0) continue;
      let head = 0, tail = 0; queue[tail++] = s; this.comp[s] = cid;
      while (head < tail) {
        const i = queue[head++]; const x = i % w, z = (i - x) / w;
        for (let k = 0; k < 4; k++) {
          const nx = x + NB[k][0], nz = z + NB[k][1];
          if (!this.inside(nx, nz)) continue;
          const j = nz * w + nx;
          if (this.comp[j] >= 0 || blocked[j]) continue;
          if (Math.abs(floor[j] - floor[i]) > this.step) continue;
          this.comp[j] = cid; queue[tail++] = j;
        }
      }
      cid++;
    }
    this.components = cid;
    for (let i = 0; i < this.n; i++) {
      if (blocked[i]) continue;
      const x = i % w, z = (i - x) / w;
      let best = 0;
      for (let k = 0; k < 8; k++) {
        const nx = x + NB[k][0], nz = z + NB[k][1];
        if (!this.inside(nx, nz)) continue;
        const j = nz * w + nx;
        const rel = blocked[j] ? obsH[j] + floor[j] - floor[i] : floor[j] - floor[i];
        if (rel >= 1.55) best = 2; else if (rel >= 0.9 && best < 1) best = 1;
      }
      this.cover[i] = best;
    }
  }

  /** Height (m) by which cell j rises above / obstructs an agent standing in cell i (0 = open). */
  obstruction(i, j) {
    if (j < 0 || i < 0) return 0;
    const rel = this.blocked[j] ? this.obsH[j] + this.floor[j] - this.floor[i] : this.floor[j] - this.floor[i];
    return rel > this.step ? rel : 0;
  }

  /** Nearest walkable cell to (x,z) within maxR metres (optionally in component comp). */
  nearestWalkable(x, z, maxR = 4, comp = -1, y = null) {
    const ix = this.ix(x), iz = this.iz(z);
    const ok = (i) => this.walkable(i) && (comp < 0 || this.comp[i] === comp) && (y === null || Math.abs(this.floor[i] - y) < 1.6);
    if (this.inside(ix, iz) && ok(iz * this.w + ix)) return iz * this.w + ix;
    const maxRing = Math.ceil(maxR / this.cs);
    for (let r = 1; r <= maxRing; r++) {
      let best = -1, bestD = Infinity;
      for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
        const nx = ix + dx, nz = iz + dz;
        if (!this.inside(nx, nz)) continue;
        const i = nz * this.w + nx;
        if (!ok(i)) continue;
        const d = dx * dx + dz * dz;
        if (d < bestD) { bestD = d; best = i; }
      }
      if (best >= 0) return best;
    }
    return -1;
  }

  /** Can an agent walk the straight segment a->b (grid-exact, no corner cutting)? */
  walkLine(ax, az, bx, bz) {
    let prev = this.cellAt(ax, az);
    if (!this.walkable(prev)) return false;
    const dx = bx - ax, dz = bz - az;
    const L = Math.hypot(dx, dz);
    const steps = Math.max(1, Math.ceil(L / (this.cs * 0.4)));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const c = this.cellAt(ax + dx * t, az + dz * t);
      if (c === prev) continue;
      if (c < 0 || !this.canStep(prev, c)) return false;
      const px = prev % this.w, pz = (prev - px) / this.w, cx = c % this.w, cz = (c - cx) / this.w;
      if (px !== cx && pz !== cz) {
        if (!this.canStep(prev, pz * this.w + cx) || !this.canStep(prev, cz * this.w + px)) return false;
      }
      prev = c;
    }
    return true;
  }

  // ---- binary heap (min f) ----
  _push(size, i, f) {
    let k = size;
    while (k > 0) { const p = (k - 1) >> 1; if (this.heapF[p] <= f) break; this.heapIdx[k] = this.heapIdx[p]; this.heapF[k] = this.heapF[p]; k = p; }
    this.heapIdx[k] = i; this.heapF[k] = f;
    return size + 1;
  }
  _pop(size) {
    const top = this.heapIdx[0];
    const last = size - 1; const li = this.heapIdx[last], lf = this.heapF[last];
    let k = 0;
    for (;;) {
      let c = 2 * k + 1; if (c >= last) break;
      if (c + 1 < last && this.heapF[c + 1] < this.heapF[c]) c++;
      if (this.heapF[c] >= lf) break;
      this.heapIdx[k] = this.heapIdx[c]; this.heapF[k] = this.heapF[c]; k = c;
    }
    this.heapIdx[k] = li; this.heapF[k] = lf;
    return top;
  }

  /**
   * A* from world point a to b. Returns { points:[{x,y,z}], partial, expanded } or null.
   * opts.maxNodes caps expansions (a partial path to the closest node is returned).
   * opts.avoid: optional {x,z,r,cost} disc that is expensive to cross (flanking routes).
   */
  findPath(a, b, opts = {}) {
    const maxNodes = opts.maxNodes ?? 6000;
    let s = this.nearestWalkable(a.x, a.z, 2.5, -1, a.y ?? null);
    if (s < 0) s = this.nearestWalkable(a.x, a.z, 2.5);
    if (s < 0) return null;
    let gIdx = this.nearestWalkable(b.x, b.z, 3, this.comp[s]);
    if (gIdx < 0) gIdx = this.nearestWalkable(b.x, b.z, 10, this.comp[s]);
    if (gIdx < 0) return null;
    const w = this.w, cs = this.cs;
    const gx = gIdx % w, gz = (gIdx - gx) / w;
    const hfun = (i) => { const x = i % w, z = (i - x) / w; const dx = Math.abs(x - gx), dz = Math.abs(z - gz); return (Math.max(dx, dz) + (SQRT2 - 1) * Math.min(dx, dz)) * cs; };
    const sid = ++this.search;
    this.g[s] = 0; this.stamp[s] = sid; this.parent[s] = -1;
    let size = this._push(0, s, hfun(s));
    let best = s, bestH = hfun(s), expanded = 0, found = false;
    const avoid = opts.avoid;
    const cap = this.heapIdx.length - 8;
    while (size > 0) {
      const i = this._pop(size); size--;
      if (this.closed[i] === sid) continue;
      this.closed[i] = sid;
      if (i === gIdx) { found = true; best = i; break; }
      const hi = hfun(i); if (hi < bestH) { bestH = hi; best = i; }
      if (++expanded > maxNodes) break;
      const x = i % w, z = (i - x) / w;
      for (let k = 0; k < 8; k++) {
        const nx = x + NB[k][0], nz = z + NB[k][1];
        if (!this.inside(nx, nz)) continue;
        const j = nz * w + nx;
        if (this.closed[j] === sid || !this.canStep(i, j)) continue;
        if (k >= 4 && (!this.canStep(i, z * w + nx) || !this.canStep(i, nz * w + x))) continue; // no corner cutting
        let cost = NB[k][2] * cs + Math.max(0, this.floor[j] - this.floor[i]) * 0.5;
        if (avoid) { const ddx = this.cx(j) - avoid.x, ddz = this.cz(j) - avoid.z; if (ddx * ddx + ddz * ddz < avoid.r * avoid.r) cost += avoid.cost * cs; }
        const ng = this.g[i] + cost;
        if (this.stamp[j] === sid && ng >= this.g[j]) continue;
        this.stamp[j] = sid; this.g[j] = ng; this.parent[j] = i;
        if (size < cap) size = this._push(size, j, ng + hfun(j) * 1.05);
      }
    }
    const cells = [];
    for (let c = best; c >= 0; c = this.parent[c]) { cells.push(c); if (c === s) break; }
    cells.reverse();
    const pts = cells.map((c) => this.cellPos(c));
    if (found && cells.length) { pts[pts.length - 1] = { x: b.x, y: this.floor[gIdx], z: b.z }; if (!this.walkLine(this.cx(gIdx), this.cz(gIdx), b.x, b.z)) pts[pts.length - 1] = this.cellPos(gIdx); }
    return { points: this.smooth(pts), partial: !found, expanded };
  }

  /** String pulling: drop waypoints that can be skipped with a straight walkable segment. */
  smooth(pts) {
    if (pts.length <= 2) return pts.slice(1).length ? pts.slice(1) : pts.slice();
    const out = [];
    let i = 0;
    while (i < pts.length - 1) {
      let j = Math.min(pts.length - 1, i + 24);
      while (j > i + 1 && !this.walkLine(pts[i].x, pts[i].z, pts[j].x, pts[j].z)) j--;
      out.push(pts[j]);
      i = j;
    }
    return out;
  }

  /** Cover-capable walkable cells within radius r of (x,z) in component comp. */
  coverCells(x, z, r, comp = -1) {
    const out = [];
    const x0 = Math.max(0, this.ix(x - r)), x1 = Math.min(this.w - 1, this.ix(x + r));
    const z0 = Math.max(0, this.iz(z - r)), z1 = Math.min(this.h - 1, this.iz(z + r));
    const r2 = r * r;
    for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) {
      const i = iz * this.w + ix;
      if (!this.cover[i] || this.blocked[i]) continue;
      if (comp >= 0 && this.comp[i] !== comp) continue;
      const dx = this.cx(i) - x, dz = this.cz(i) - z;
      if (dx * dx + dz * dz <= r2) out.push(i);
    }
    return out;
  }
}
