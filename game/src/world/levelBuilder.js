// Level builder (G5a). buildLevelColliders is PURE (tests/headless). createLevelViewSystem
// turns a LevelDef into few draw calls: blocks/decor merged per material with world-space
// UVs, instanced props, terrain with horizon berms, water, light fixtures and practical lights.
import { propColliders, DYNAMIC_PROP_KINDS } from '../objects/props.js';

/** Pure: all static colliders for a level (blocks + static props + extra colliders). */
export function buildLevelColliders(level) {
  const out = [];
  for (const b of level.blocks || []) {
    if (b.noCollide) continue;
    out.push({ min: { x: b.min[0], y: b.min[1], z: b.min[2] }, max: { x: b.max[0], y: b.max[1], z: b.max[2] }, surface: surfaceFor(b.mat) });
  }
  for (const p of level.props || []) {
    if ((DYNAMIC_PROP_KINDS || []).includes(p.kind)) continue;
    const pos = { x: p.pos.x, y: p.pos.y || 0, z: p.pos.z };
    out.push(...propColliders(p.kind, pos, p.yaw || 0, p.scale || 1));
  }
  for (const c of level.colliders || []) out.push({ ...c, surface: c.surface || 'concrete' });
  return mergeStacked(out);
}

/** Merge colliders that share an identical XZ footprint and touch vertically (wall piers between
 *  aligned windows, stacked containers without jitter): fewer AABBs for physics + raycasts. */
function mergeStacked(list) {
  const keep = [], groups = new Map();
  const r = (v) => Math.round(v * 1000);
  for (const c of list) {
    if (c.id || c.kind) { keep.push(c); continue; }
    const key = `${r(c.min.x)},${r(c.max.x)},${r(c.min.z)},${r(c.max.z)},${c.surface}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  for (const g of groups.values()) {
    g.sort((a, b) => a.min.y - b.min.y);
    let cur = { min: { ...g[0].min }, max: { ...g[0].max }, surface: g[0].surface };
    for (let i = 1; i < g.length; i++) {
      const c = g[i];
      if (c.min.y <= cur.max.y + 0.002) cur.max.y = Math.max(cur.max.y, c.max.y);
      else { keep.push(cur); cur = { min: { ...c.min }, max: { ...c.max }, surface: c.surface }; }
    }
    keep.push(cur);
  }
  return keep;
}

const SURFACE = { concrete_dark: 'concrete', brick: 'concrete', plaster: 'concrete', metal_painted: 'metal', rust: 'metal', corrugated: 'metal', container_red: 'metal', container_blue: 'metal', container_green: 'metal', container_yellow: 'metal', plywood: 'wood', sandbag: 'sand', marble: 'tile', carpet: 'wood', rock: 'concrete', fabric: 'wood', tarp: 'wood' };
const KNOWN = new Set(['concrete', 'metal', 'wood', 'sand', 'dirt', 'snow', 'grass', 'glass', 'water', 'asphalt', 'tile']);
function surfaceFor(mat = 'concrete') {
  if (KNOWN.has(mat)) return mat; if (SURFACE[mat]) return SURFACE[mat];
  if (mat.startsWith('_')) { if (/wood|goods|awning/.test(mat)) return 'wood'; if (/hull|crane|tank|razor|mesh/.test(mat)) return 'metal'; if (/glow|window/.test(mat)) return 'glass'; if (mat === '_road') return 'asphalt'; return 'concrete'; }
  return 'concrete';
}

// ---------------------------------------------------------------------------------------
// VIEW
const QUALITY_LIGHTS = { low: 4, medium: 7, high: 10, ultra: 11 };

export function createLevelViewSystem() {
  let group = null, lightGroup = null, owned = [], blinkers = [], built = null, loadToken = 0;

  function dispose(ctx) {
    if (!group) return;
    ctx.scene.remove(group);
    group.traverse((o) => { o.geometry?.dispose?.(); if (o.isInstancedMesh) o.dispose?.(); });
    for (const r of owned) r.dispose?.();
    owned = []; blinkers = []; group = null; lightGroup = null;
  }

  return {
    name: 'levelView',
    init(ctx) {
      ctx.events?.on?.('settings:changed', ({ key }) => {
        if ((key === 'quality' || key === 'shadows') && built) buildLights(ctx, built);
      });
    },
    async onMissionLoad(ctx, mission, level) {
      dispose(ctx);
      const token = ++loadToken;
      const THREE = ctx.THREE;
      let M = {}, BGU = null, Props = null, kit = null;
      try { M = await import('../render/materials.js'); } catch {}
      try { BGU = await import('three/addons/utils/BufferGeometryUtils.js'); } catch {}
      try { Props = await import('../objects/props.js'); } catch {}
      try { kit = await import('./kit.js'); } catch {}
      if (token !== loadToken) return; // another mission loaded meanwhile
      group = new THREE.Group(); group.name = 'level:' + level.id;
      const mats = makeMaterialResolver(THREE, ctx.materials, owned);
      const uvScale = (mat) => M.UV_SCALE?.[mat] ?? LOCAL_UV[mat] ?? 2;
      const buckets = new Map(); // key -> {mat, geos[], shadow}
      const put = (mat, geo, shadow = true) => { const key = mat + (shadow ? '' : '|ns'); if (!buckets.has(key)) buckets.set(key, { mat, geos: [], shadow }); buckets.get(key).geos.push(geo); };

      // ---- terrain + water
      buildTerrain(THREE, level, put, uvScale);
      for (const w of level.water || []) {
        const sx = w.max[0] - w.min[0], sz = w.max[1] - w.min[1];
        const g = new THREE.PlaneGeometry(sx, sz, 1, 1); g.rotateX(-Math.PI / 2); g.translate(w.min[0] + sx / 2, w.y ?? -1.2, w.min[1] + sz / 2);
        worldUV(g, uvScale('water')); put('water', g, false);
      }
      // ---- blocks
      for (const b of level.blocks || []) {
        const sx = b.max[0] - b.min[0], sy = b.max[1] - b.min[1], sz = b.max[2] - b.min[2];
        if (sx <= 0 || sy <= 0 || sz <= 0) continue;
        const mat = b.mat || 'concrete';
        put(mat, bevelBox(THREE, b.min, b.max, mat, b.bevel, b.uv || uvScale(mat), b.flush), !b.noShadow);
      }
      // ---- decor
      const grime = [];
      for (const d of level.decor || []) {
        const g = decorGeometry(THREE, d, uvScale);
        if (d.shape === 'grime') { grime.push(g); continue; }
        if (g) put(d.mat || 'concrete', g, !d.noShadow && d.shape !== 'plane');
      }
      if (grime.length) buckets.set('_grime|ns', { mat: '_grime', geos: grime, shadow: false });

      // ---- merge buckets
      for (const { mat, geos, shadow } of buckets.values()) {
        const list = geos.filter(Boolean).map(normalizeAttrs);
        if (!list.length) continue;
        let merged = null;
        if (BGU?.mergeGeometries) { try { merged = BGU.mergeGeometries(list, false); } catch { merged = null; } }
        const meshes = merged ? [merged] : list;
        if (merged) list.forEach((g) => g.dispose());
        for (const geo of meshes) {
          geo.computeBoundingSphere(); geo.computeBoundingBox();
          const mesh = new THREE.Mesh(geo, mats(mat));
          mesh.castShadow = shadow && !mat.startsWith('_glow') && mat !== 'water' && mat !== '_grime';
          mesh.receiveShadow = !mat.startsWith('_glow') && mat !== '_grime';
          mesh.name = 'lv:' + mat; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
          if (mat === '_grime' || mat.startsWith('_paint') || mat === '_road' || mat === '_oil') mesh.renderOrder = 1;
          group.add(mesh);
        }
      }

      // ---- props (instanced per kind/variant)
      buildProps(THREE, level, ctx, Props, group, owned);
      // ---- light fixtures (glows + pools), string lights
      buildGlows(THREE, level, group, owned, blinkers);
      // ---- practical lights
      lightGroup = new THREE.Group(); lightGroup.name = 'levelLights'; group.add(lightGroup);
      built = level; buildLights(ctx, level);
      // ---- custom art
      try { level.decorate?.(ctx, group, { ...(kit || {}), THREE, mat: mats, uvScale, worldUV: (g, s) => worldUV(g, s) }); } catch (e) { console.warn('[levelView] decorate failed', e); }
      ctx.scene.add(group);
    },
    frame(ctx) {
      if (!blinkers.length) return;
      const t = performance.now() / 1000;
      for (const b of blinkers) {
        const on = (t % b.period) < b.period * 0.35;
        b.mesh.material.color.setScalar(on ? 5 : 0.15);
      }
    },
  };

  function buildLights(ctx, level) {
    const THREE = ctx.THREE;
    if (!lightGroup) return;
    for (const l of [...lightGroup.children]) { lightGroup.remove(l); l.shadow?.map?.dispose?.(); l.dispose?.(); }
    const q = ctx.state?.settings?.quality || 'high';
    const shadowsOk = q === 'ultra' && ctx.state?.settings?.shadows !== 'off';
    const max = QUALITY_LIGHTS[q] ?? 8;
    let shadowCount = 0;
    const list = [...(level.lights || [])].sort((a, b) => (b.priority || 0) - (a.priority || 0)).slice(0, max);
    for (const L of list) {
      let light;
      if (L.type === 'spot') {
        light = new THREE.SpotLight(L.color ?? 0xffaa55, L.intensity ?? 60, L.distance ?? 40, L.angle ?? 0.7, L.penumbra ?? 0.5, L.decay ?? 1.6);
        const tg = L.target || { x: L.pos.x, y: 0, z: L.pos.z };
        light.target.position.set(tg.x, tg.y, tg.z); lightGroup.add(light.target);
      } else {
        light = new THREE.PointLight(L.color ?? 0xffaa55, L.intensity ?? 20, L.distance ?? 18, L.decay ?? 1.6);
      }
      light.position.set(L.pos.x, L.pos.y, L.pos.z);
      if (L.castShadow && shadowsOk && shadowCount < 2) {
        light.castShadow = true; shadowCount++;
        light.shadow.mapSize.set(L.type === 'spot' ? 1024 : 512, L.type === 'spot' ? 1024 : 512);
        light.shadow.bias = -0.0008; light.shadow.normalBias = 0.03;
        light.shadow.camera.near = 0.5; light.shadow.camera.far = L.distance ?? 40;
      }
      lightGroup.add(light);
    }
  }
}

// ---------------------------------------------------------------------------------------
// Geometry helpers
const TANGENTS = [[1, 2], [2, 0], [0, 1]]; // per face axis: tangent axes (u, v) with u x v = +axis
/** Edge radius for a box: 2-6 cm on walls, crates and containers, more on low concrete / sandbag
 *  barriers. 0 = leave it a plain box (tiny or thin pieces, bevel:false). bevel: false | metres. */
function bevelRadius(sx, sy, sz, mat, bevel) {
  const min = Math.min(sx, sy, sz);
  if (bevel === false || min < 0.07) return 0;
  if (typeof bevel === 'number') return Math.min(bevel, min * 0.45);
  let r = Math.min(0.06, 0.02 + min * 0.03);
  if (/^(concrete|rock|sandbag)/.test(mat) && sy <= 1.6 && min >= 0.35) r = Math.min(0.14, min * 0.22);
  return Math.min(r, min * 0.45);
}

/**
 * Box min..max ([x,y,z] arrays) with rounded edges: indexed, smooth normals, 96 vertices (216 for
 * the larger radii). UVs are projected per face from position (uvS metres per repeat, the same
 * mapping as worldUV), so textures keep their scale and run unbroken into the rounding.
 * flush: faces that butt against a neighbouring block ('x','y','z' = min side, 'X','Y','Z' = max
 * side). Those sides are pushed out by the radius so the rounding hides inside the neighbour and
 * the joint shows no groove. View only: colliders are built from min/max elsewhere.
 */
function bevelBox(THREE, min, max, mat, bevel, uvS = 2, flush = '') {
  const sx = max[0] - min[0], sy = max[1] - min[1], sz = max[2] - min[2];
  const r = bevelRadius(sx, sy, sz, mat, bevel);
  if (!r) { const g = new THREE.BoxGeometry(sx, sy, sz); g.translate(min[0] + sx / 2, min[1] + sy / 2, min[2] + sz / 2); return worldUV(g, uvS); }
  const lo = [min[0], min[1], min[2]], hi = [max[0], max[1], max[2]];
  if (flush) for (let a = 0; a < 3; a++) { if (flush.includes('xyz'[a])) lo[a] -= r; if (flush.includes('XYZ'[a])) hi[a] += r; }
  const s = r > 0.08 ? 2 : 1, n = 2 * s + 2; // arc steps per edge, vertices per face edge
  const c = [0, 0, 0], h = [0, 0, 0];
  for (let a = 0; a < 3; a++) { c[a] = (lo[a] + hi[a]) / 2; h[a] = (hi[a] - lo[a]) / 2 - r; }
  const pos = new Float32Array(6 * n * n * 3), nor = new Float32Array(6 * n * n * 3), uv = new Float32Array(6 * n * n * 2), idx = [];
  const d = [0, 0, 0], sg = [0, 0, 0], p = [0, 0, 0];
  let vi = 0;
  for (let a = 0; a < 3; a++) for (const side of [1, -1]) {
    const u = TANGENTS[a][side > 0 ? 0 : 1], v = TANGENTS[a][side > 0 ? 1 : 0], base = vi;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      d[a] = side * s; sg[a] = side;
      d[u] = i <= s ? i - s : i - s - 1; sg[u] = i <= s ? -1 : 1;
      d[v] = j <= s ? j - s : j - s - 1; sg[v] = j <= s ? -1 : 1;
      const L = Math.hypot(d[0], d[1], d[2]);
      for (let k = 0; k < 3; k++) { nor[vi * 3 + k] = d[k] / L; pos[vi * 3 + k] = p[k] = c[k] + sg[k] * h[k] + (d[k] / L) * r; }
      let tu, tv;
      if (a === 1) { tu = p[0]; tv = -p[2]; } else if (a === 0) { tu = side > 0 ? -p[2] : p[2]; tv = p[1]; } else { tu = side > 0 ? p[0] : -p[0]; tv = p[1]; }
      uv[vi * 2] = tu / uvS; uv[vi * 2 + 1] = tv / uvS; vi++;
    }
    for (let j = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) { const q = base + j * n + i; idx.push(q, q + 1, q + n + 1, q, q + n + 1, q + n); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

/** Upright cylinder / cone frustum on the ground plane at pos: at least 24 sides (12 for thin
 *  poles), and a small rounded rim top and bottom on drums, bollards, tanks and basins. */
function cylGeometry(THREE, d, uvS) {
  const r = d.r, rt = d.rTop ?? r, h = d.h, R = Math.max(r, rt), rmin = Math.min(r, rt);
  const seg = Math.min(64, Math.max(d.seg || 0, R >= 0.1 ? 24 : 12, Math.round(R * 28)));
  const circ = 2 * Math.PI * R;
  const b = d.bevel === false || rmin < 0.15 || h < 0.12 || Math.abs(r - rt) > h * 0.35 ? 0 : Math.min(typeof d.bevel === 'number' ? d.bevel : Math.min(0.06, 0.015 + R * 0.04), h * 0.3, rmin * 0.3);
  if (!b) {
    const g = new THREE.CylinderGeometry(rt, r, h, seg, 1, false);
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * circ / uvS, uv.getY(i) * h / uvS);
    g.translate(d.pos[0], d.pos[1] + h / 2, d.pos[2]); return g;
  }
  const sl = Math.hypot(h - 2 * b, r - rt), snr = (h - 2 * b) / sl, sny = (r - rt) / sl; // side normal
  const rings = [[r - b, 0, 0, -1, 0], [r, b, snr, sny, b * 1.3], [rt, h - b, snr, sny, b * 1.3 + sl], [rt - b, h, 0, 1, b * 2.6 + sl]]; // radius, y, nr, ny, v
  const pos = [], nor = [], uv = [], idx = [];
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * Math.PI * 2, sn = Math.sin(a), cs = Math.cos(a);
    for (const [rr, y, nr, ny, v] of rings) { pos.push(rr * sn, y, rr * cs); nor.push(nr * sn, ny, nr * cs); uv.push((i / seg) * circ / uvS, v / uvS); }
  }
  for (let i = 0; i < seg; i++) for (let j = 0; j < 3; j++) { const q = i * 4 + j; idx.push(q, q + 4, q + 1, q + 4, q + 5, q + 1); }
  for (const [rr, y, ny] of [[r - b, 0, -1], [rt - b, h, 1]]) {
    const c0 = pos.length / 3; pos.push(0, y, 0); nor.push(0, ny, 0); uv.push(0, 0);
    for (let i = 0; i <= seg; i++) { const a = (i / seg) * Math.PI * 2, x = rr * Math.sin(a), z = rr * Math.cos(a); pos.push(x, y, z); nor.push(0, ny, 0); uv.push(x / uvS, -z / uvS); }
    for (let i = 1; i <= seg; i++) ny > 0 ? idx.push(c0, c0 + i, c0 + i + 1) : idx.push(c0, c0 + i + 1, c0 + i);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.translate(d.pos[0], d.pos[1], d.pos[2]);
  return g;
}

function normalizeAttrs(g) {
  if (!g.index) { const n = g.attributes.position.count, idx = new Array(n); for (let i = 0; i < n; i++) idx[i] = i; g.setIndex(idx); }
  for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
  if (!g.attributes.uv) { const n = g.attributes.position.count; g.setAttribute('uv', new g.attributes.position.constructor(new Float32Array(n * 2), 2)); }
  g.morphAttributes = {}; g.clearGroups();
  return g;
}

/** Recompute UVs from world position by dominant normal axis (triplanar box projection). */
function worldUV(g, scale = 2) {
  const p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv;
  if (!n || !uv) return g;
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i)), az = Math.abs(n.getZ(i));
    let u, v;
    if (ay >= ax && ay >= az) { u = p.getX(i); v = -p.getZ(i); }
    else if (ax >= az) { u = n.getX(i) > 0 ? -p.getZ(i) : p.getZ(i); v = p.getY(i); }
    else { u = n.getZ(i) > 0 ? p.getX(i) : -p.getX(i); v = p.getY(i); }
    uv.setXY(i, u / scale, v / scale);
  }
  uv.needsUpdate = true; return g;
}

function decorGeometry(THREE, d, uvScale) {
  const s = uvScale(d.mat || 'concrete');
  switch (d.shape) {
    case 'box': {
      const sx = d.max[0] - d.min[0], sy = d.max[1] - d.min[1], sz = d.max[2] - d.min[2];
      if (sx <= 0 || sy <= 0 || sz <= 0) return null;
      return bevelBox(THREE, d.min, d.max, d.mat || 'concrete', d.bevel, d.uv || s, d.flush);
    }
    case 'cyl': return cylGeometry(THREE, d, s);
    case 'sphere': {
      const g = new THREE.SphereGeometry(d.r, 28, 18); if (d.squash) g.scale(1, d.squash, 1); g.translate(...d.pos); return g;
    }
    case 'beam': {
      const a = new THREE.Vector3(...d.a), b = new THREE.Vector3(...d.b);
      const len = a.distanceTo(b); if (len < 1e-3) return null;
      const w = d.w ?? 0.1, dd = d.d ?? w;
      const g = bevelBox(THREE, [-w / 2, -len / 2, -dd / 2], [w / 2, len / 2, dd / 2], d.mat || 'concrete', d.bevel, s); // UVs in beam-local space
      const dir = b.clone().sub(a).normalize();
      let side = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0));
      if (side.lengthSq() < 1e-6) side.set(1, 0, 0); side.normalize();
      const up2 = new THREE.Vector3().crossVectors(side, dir).normalize();
      const m = new THREE.Matrix4().makeBasis(side, dir, up2);
      m.setPosition(a.clone().add(b).multiplyScalar(0.5));
      g.applyMatrix4(m); return g;
    }
    case 'plane': {
      const sx = d.max[0] - d.min[0], sz = d.max[1] - d.min[1];
      const g = new THREE.PlaneGeometry(sx, sz); g.rotateX(-Math.PI / 2); g.translate(d.min[0] + sx / 2, d.y ?? 0.03, d.min[1] + sz / 2);
      return worldUV(g, d.uv || s);
    }
    case 'grime': {
      const [ax, az] = d.a, [bx, bz] = d.b, y = d.y || 0, h = d.h || 1.5, off = 0.012;
      const nx = d.n?.[0] || 0, nz = d.n?.[1] || 0;
      const pos = [ax + nx * off, y, az + nz * off, bx + nx * off, y, bz + nz * off, bx + nx * off, y + h, bz + nz * off, ax + nx * off, y + h, az + nz * off];
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute([nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz], 3));
      const len = Math.hypot(bx - ax, bz - az);
      g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, len / 3, 0, len / 3, 1, 0, 1], 2));
      g.setIndex([0, 1, 2, 0, 2, 3, 0, 2, 1, 0, 3, 2]);
      return g;
    }
    default: return null;
  }
}

/** Ground: flat play rects at y=0 (minus cuts) + an outer terrain mesh rising into berms/hills. */
function buildTerrain(THREE, level, put, uvScale) {
  const gd = level.ground || {};
  const mat = gd.material || 'asphalt', outer = gd.outer || mat;
  const b = level.bounds || { min: { x: -100, z: -100 }, max: { x: 100, z: 100 } };
  const pad = gd.pad ?? 25;
  const flat = gd.rect || [b.min.x - pad, b.min.z - pad, b.max.x + pad, b.max.z + pad];
  const cuts = gd.cuts || [];
  let rects = [flat];
  for (const c of cuts) rects = rects.flatMap((r) => subtractRect(r, [c.min[0], c.min[1], c.max[0], c.max[1]]));
  for (const r of rects) {
    const sx = r[2] - r[0], sz = r[3] - r[1]; if (sx <= 0 || sz <= 0) continue;
    const g = new THREE.PlaneGeometry(sx, sz, Math.max(1, Math.round(sx / 40)), Math.max(1, Math.round(sz / 40)));
    g.rotateX(-Math.PI / 2); g.translate(r[0] + sx / 2, 0, r[1] + sz / 2); worldUV(g, uvScale(mat)); put(mat, g, false);
  }
  // outer terrain
  const size = gd.size || 1600, segs = 120;
  const cx = (flat[0] + flat[2]) / 2, cz = (flat[1] + flat[3]) / 2;
  const g = new THREE.PlaneGeometry(size, size, segs, segs); g.rotateX(-Math.PI / 2); g.translate(cx, 0, cz);
  const p = g.attributes.position;
  const open = gd.openSide; // e.g. 'north' -> sea, terrain drops
  const seaZ = gd.seaLine ?? flat[1];
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i);
    const dx = Math.max(flat[0] - x, 0, x - flat[2]), dz = Math.max(flat[1] - z, 0, z - flat[3]);
    const d = Math.hypot(dx, dz);
    let y = -0.12;
    if (d > 0) {
      const n = vnoise(x * 0.012, z * 0.012) * 0.65 + vnoise(x * 0.04 + 9, z * 0.04 - 3) * 0.35;
      const ramp = Math.min(1, d / 60);
      y = -0.12 + ramp * ramp * (3 + n * (gd.hills ?? 26)) + Math.max(0, d - 150) * 0.05;
      if (d < 12) y = -0.12 + d * 0.06 * n;
    }
    for (const c of cuts) {
      const inX = x > c.min[0] - 2 && x < c.max[0] + 2, inZ = z > c.min[1] - 2 && z < c.max[1] + 2;
      if ((c.axis === 'x' && inZ) || (c.axis === 'z' && inX) || (inX && inZ)) y = Math.min(y, -(c.depth ?? 3));
    }
    if (open === 'north' && z < seaZ + 1) y = Math.min(y, -6 - (seaZ - z) * 0.02);
    p.setY(i, y);
  }
  g.computeVertexNormals(); worldUV(g, uvScale(outer) * 2); put(outer, g, false);
}

function subtractRect(r, c) {
  const [x0, z0, x1, z1] = r; const [cx0, cz0, cx1, cz1] = c;
  if (cx1 <= x0 || cx0 >= x1 || cz1 <= z0 || cz0 >= z1) return [r];
  const out = [];
  if (cz0 > z0) out.push([x0, z0, x1, cz0]);
  if (cz1 < z1) out.push([x0, cz1, x1, z1]);
  const mz0 = Math.max(z0, cz0), mz1 = Math.min(z1, cz1);
  if (cx0 > x0) out.push([x0, mz0, cx0, mz1]);
  if (cx1 < x1) out.push([cx1, mz0, x1, mz1]);
  return out;
}

function hash2(x, z) { const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453; return s - Math.floor(s); }
function vnoise(x, z) {
  const xi = Math.floor(x), zi = Math.floor(z), xf = x - xi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = zf * zf * (3 - 2 * zf);
  const a = hash2(xi, zi), b = hash2(xi + 1, zi), c = hash2(xi, zi + 1), d = hash2(xi + 1, zi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

// ---------------------------------------------------------------------------------------
// Props
function buildProps(THREE, level, ctx, Props, group, owned) {
  const create = Props?.createPropMesh; if (!create) return;
  const dyn = Props.DYNAMIC_PROP_KINDS || [];
  const VARIANTS = 3;
  const byKey = new Map();
  (level.props || []).forEach((p, i) => {
    if (dyn.includes(p.kind)) return; // owned by throwables (O4) at runtime
    const variant = p.variant ?? (i % VARIANTS);
    const key = p.kind + '#' + variant + (p.color ? '#' + p.color : '');
    if (!byKey.has(key)) byKey.set(key, { kind: p.kind, variant, color: p.color, list: [] });
    byKey.get(key).list.push(p);
  });
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), sc = new THREE.Vector3(), ps = new THREE.Vector3();
  for (const { kind, variant, color, list } of byKey.values()) {
    let tpl;
    try { tpl = create(THREE, kind, ctx.materials, { seed: 1 + variant * 7919, color }); } catch (err) { console.warn('[levelView] prop', kind, err); continue; }
    if (!tpl) continue;
    const placeMatrix = (p) => { e.set(0, p.yaw || 0, 0); q.setFromEuler(e); sc.setScalar(p.scale || 1); ps.set(p.pos.x, p.pos.y || 0, p.pos.z); return m4.compose(ps, q, sc); };
    const meshes = []; tpl.updateMatrixWorld(true);
    let instanceable = true;
    tpl.traverse((o) => { if (o.isMesh) { meshes.push(o); if (Array.isArray(o.material) || o.isSkinnedMesh || o.isInstancedMesh) instanceable = false; } else if (o.isLight || o.isSprite || o.isPoints || o.isLine) instanceable = false; });
    if (list.length < 3 || !instanceable || !meshes.length) {
      list.forEach((p, i) => {
        const obj = i === 0 ? tpl : tpl.clone(true);
        obj.position.set(p.pos.x, p.pos.y || 0, p.pos.z); obj.rotation.y = p.yaw || 0; if (p.scale) obj.scale.setScalar(p.scale);
        group.add(obj);
      });
      continue;
    }
    for (const mesh of meshes) {
      const im = new THREE.InstancedMesh(mesh.geometry, mesh.material, list.length);
      const local = mesh.matrixWorld.clone();
      list.forEach((p, i) => im.setMatrixAt(i, placeMatrix(p).clone().multiply(local)));
      im.instanceMatrix.needsUpdate = true;
      im.castShadow = mesh.castShadow !== false; im.receiveShadow = true; im.name = 'prop:' + kind;
      im.computeBoundingSphere?.();
      group.add(im);
    }
    owned.push({ dispose: () => tpl.traverse((o) => o.geometry?.dispose?.()) });
  }
}

// ---------------------------------------------------------------------------------------
// Light fixtures: emissive bulbs (instanced), ground light pools (additive), string lights.
function buildGlows(THREE, level, group, owned, blinkers) {
  const glows = [...(level.glows || [])];
  const wires = [];
  for (const s of level.strings || []) {
    const a = s.a, b = s.b, n = s.bulbs || Math.max(4, Math.round(Math.hypot(b[0] - a[0], b[2] - a[2]) / 0.9));
    let prev = a;
    for (let i = 1; i <= n; i++) {
      const t = i / (n + 1), sag = (s.sag ?? 0.6) * 4 * t * (1 - t);
      const pt = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - sag, a[2] + (b[2] - a[2]) * t];
      wires.push([prev, pt]); prev = pt;
      const cols = s.colors || [s.color ?? 0xffc070];
      glows.push({ pos: { x: pt[0], y: pt[1] - 0.08, z: pt[2] }, color: cols[i % cols.length], size: 0.07, pool: 0 });
    }
    wires.push([prev, b]);
  }
  if (wires.length) {
    const geos = wires.map(([p, q]) => {
      const A = new THREE.Vector3(...p), Bv = new THREE.Vector3(...q), len = A.distanceTo(Bv);
      const g = new THREE.CylinderGeometry(0.008, 0.008, len, 3, 1, true);
      const dir = Bv.clone().sub(A).normalize();
      g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir));
      g.translate((A.x + Bv.x) / 2, (A.y + Bv.y) / 2, (A.z + Bv.z) / 2); return normalizeAttrs(g);
    });
    import('three/addons/utils/BufferGeometryUtils.js').then((BGU) => {
      const m = new THREE.Mesh(BGU.mergeGeometries(geos), new THREE.MeshBasicMaterial({ color: 0x0a0a0a }));
      geos.forEach((g) => g.dispose()); owned.push(m.material); group?.add(m);
    }).catch(() => {});
  }
  if (!glows.length) return;
  // bulbs: split steady vs blinking
  const steady = glows.filter((g) => !g.blink), blink = glows.filter((g) => g.blink);
  const bulbGeo = new THREE.SphereGeometry(1, 8, 6); owned.push(bulbGeo);
  const makeBulbs = (list) => {
    if (!list.length) return null;
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: true }); mat.color.setScalar(4.5); owned.push(mat);
    const im = new THREE.InstancedMesh(bulbGeo, mat, list.length);
    const m = new THREE.Matrix4(), c = new THREE.Color();
    list.forEach((g, i) => { m.makeScale(g.size ?? 0.3, (g.size ?? 0.3) * 0.6, g.size ?? 0.3).setPosition(g.pos.x, g.pos.y, g.pos.z); im.setMatrixAt(i, m); im.setColorAt(i, c.set(g.color ?? 0xffb060)); });
    im.castShadow = false; im.receiveShadow = false; im.name = 'glows'; group.add(im); return im;
  };
  makeBulbs(steady);
  const bl = makeBulbs(blink); if (bl) blinkers.push({ mesh: bl, period: blink[0].blink || 1.2 });
  // ground pools (fake bounce light under every fixture; real lights are limited)
  const pools = glows.filter((g) => g.pool > 0);
  if (pools.length) {
    const tex = radialTexture(THREE); owned.push(tex);
    const pos = [], col = [], uv = [], idx = [];
    const c = new THREE.Color();
    pools.forEach((g, i) => {
      const r = g.pool, y = (g.groundY ?? 0) + 0.06; c.set(g.color ?? 0xffb060).multiplyScalar(g.poolStrength ?? 0.55);
      const x = g.pos.x, z = g.pos.z, base = i * 4;
      pos.push(x - r, y, z - r, x + r, y, z - r, x + r, y, z + r, x - r, y, z + r);
      for (let k = 0; k < 4; k++) col.push(c.r, c.g, c.b);
      uv.push(0, 0, 1, 0, 1, 1, 0, 1);
      idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
    const mat = new THREE.MeshBasicMaterial({ map: tex, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, fog: true });
    owned.push(mat, g);
    const mesh = new THREE.Mesh(g, mat); mesh.renderOrder = 2; mesh.name = 'lightPools'; group.add(mesh);
  }
}

function radialTexture(THREE, size = 64) {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dx = (x + 0.5) / size * 2 - 1, dy = (y + 0.5) / size * 2 - 1;
    const d = Math.min(1, Math.hypot(dx, dy)); const v = Math.pow(1 - d, 2.2);
    const i = (y * size + x) * 4; data[i] = data[i + 1] = data[i + 2] = Math.round(v * 255); data[i + 3] = 255;
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat); t.needsUpdate = true; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearFilter;
  return t;
}

// ---------------------------------------------------------------------------------------
/**
 * Lit-window glass: per-room brightness, colour temperature (tungsten vs fluorescent/TV),
 * dark rooms, half-drawn blinds and a ceiling-light gradient from a world-space cell hash,
 * so merged window strips stop reading as flat orange rectangles. No extra draw calls.
 */
function litWindow(THREE, color, emissive, intensity, darkShare) {
  const m = new THREE.MeshStandardMaterial({ color, emissive, emissiveIntensity: intensity, roughness: 0.12, metalness: 0.1 });
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBmWin;')
      .replace('#include <project_vertex>', '#include <project_vertex>\n\tvBmWin = ( vec4( mvPosition.xyz, 0.0 ) * viewMatrix ).xyz + cameraPosition;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBmWin;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        vec3 bmCell = floor( vBmWin * vec3( 0.42, 0.31, 0.42 ) + 0.5 );
        float bmR = fract( sin( dot( bmCell, vec3( 12.9898, 78.233, 37.719 ) ) ) * 43758.5453 );
        float bmR2 = fract( bmR * 17.31 + 0.13 );
        float bmOn = bmR < ${darkShare.toFixed(3)} ? 0.05 : ( 0.3 + 0.9 * bmR2 * bmR2 );
        vec3 bmTint = mix( vec3( 1.0, 0.86, 0.68 ), vec3( 0.72, 0.88, 1.12 ), step( 0.8, bmR2 ) );
        float bmBlind = mix( 1.0, 0.55 + 0.45 * step( 0.45, fract( vBmWin.y * 7.0 ) ), step( 0.6, fract( bmR * 7.7 ) ) );
        float bmGrad = 0.7 + 0.45 * fract( vBmWin.y * 0.31 + 0.5 );
        totalEmissiveRadiance *= bmTint * ( bmOn * bmBlind * bmGrad );`);
  };
  m.customProgramCacheKey = () => `bm-window-v1-${darkShare}`;
  return m;
}

// Materials: library materials + a few builder-owned ones (prefixed '_').
const LOCAL_UV = { _road: 4, _paint: 2, _mesh_fence: 0.6, _grime: 1 };
function makeMaterialResolver(THREE, lib, owned) {
  const cache = new Map();
  const libGet = (name) => { try { return lib?.get?.(name) || null; } catch { return null; } };
  // tinted library materials keep the full PBR set (ORM metal/rough/AO, wetness, world-space
  // variation) and follow the library's async full-resolution texture swaps
  const tinted = (base, color, extra = {}) => {
    if (lib?.variant) { try { return lib.variant(base, color, { metalness: 1, ...extra }); } catch (err) { console.warn('[levelView] variant', base, err); } }
    const b = libGet(base);
    const m = new THREE.MeshStandardMaterial({ color, roughness: b?.roughness ?? 0.8, metalness: b?.metalnessMap ? 1 : 0.05, metalnessMap: b?.metalnessMap || null, map: b?.map || null, normalMap: b?.normalMap || null, roughnessMap: b?.roughnessMap || null, ...extra });
    if (b?.normalScale) m.normalScale.copy(b.normalScale);
    return m;
  };
  const make = (name) => {
    switch (name) {
      case '_glow_window': return litWindow(THREE, 0x1a120a, 0xffa868, 1.25, 0.18);
      case '_glow_window_cool': return litWindow(THREE, 0x0b1216, 0xa8c8dc, 1.0, 0.1);
      case '_glow_sodium': return new THREE.MeshStandardMaterial({ color: 0x221408, emissive: 0xff9a3a, emissiveIntensity: 3, roughness: 0.4 });
      case '_glow_red': return new THREE.MeshStandardMaterial({ color: 0x200505, emissive: 0xff2a1a, emissiveIntensity: 2.5 });
      case '_glow_sign': return new THREE.MeshStandardMaterial({ color: 0x100806, emissive: 0xffc77a, emissiveIntensity: 1.8 });
      case '_glow_screen': return new THREE.MeshStandardMaterial({ color: 0x050a0c, emissive: 0x6fd0c8, emissiveIntensity: 1.6 });
      case '_dark': return new THREE.MeshStandardMaterial({ color: 0x0b0b0c, roughness: 1 });
      case '_road': { const m = tinted('asphalt', 0x9a9a9a, { polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }); return m; }
      // road paint: worn, textured and wetted like the surface it sits on
      case '_paint': return lib?.variant ? tinted('concrete', 0xc9c3b0, { roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }) : new THREE.MeshStandardMaterial({ color: 0xcfc8b0, roughness: 0.75, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
      case '_paint_yellow': return lib?.variant ? tinted('concrete', 0xc9952a, { roughness: 0.75, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }) : new THREE.MeshStandardMaterial({ color: 0xc89a2a, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
      case '_oil': return new THREE.MeshStandardMaterial({ color: 0x050505, roughness: 0.15, metalness: 0.2, transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
      case '_crane': return tinted('metal_painted', 0xc0902e, { roughness: 0.65, metalness: 0.35 });
      case '_crane_red': return tinted('metal_painted', 0x9a2f22, { roughness: 0.65, metalness: 0.35 });
      case '_tank_white': return tinted('metal_painted', 0xb9b6ad, { roughness: 0.6, metalness: 0.3 });
      case '_hull_navy': return tinted('metal_painted', 0x1d2a36, { roughness: 0.55 });
      case '_hull_red': return tinted('metal_painted', 0x6e2418, { roughness: 0.6 });
      case '_hull_white': return tinted('metal_painted', 0xc8c6bd, { roughness: 0.5 });
      case '_goods_a': return tinted('fabric', 0xa4502a);
      case '_goods_b': return tinted('fabric', 0xc99a3c);
      case '_goods_c': return tinted('fabric', 0x58683a);
      case '_awning_red': return tinted('fabric', 0x8e3a2c, { side: THREE.DoubleSide });
      case '_awning_blue': return tinted('fabric', 0x2f4a5e, { side: THREE.DoubleSide });
      case '_awning_sand': return tinted('fabric', 0xb59a6a, { side: THREE.DoubleSide });
      case '_mud': return tinted('plaster', 0xb88f62);
      case '_mud_light': return tinted('plaster', 0xd3b48a);
      case '_whitewash': return tinted('plaster', 0xd8d0bf);
      case '_razor': return new THREE.MeshStandardMaterial({ color: 0x55585a, roughness: 0.4, metalness: 0.8, transparent: true, opacity: 0.85 });
      case '_grime': {
        const size = 32, data = new Uint8Array(size * size * 4);
        for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { const i = (y * size + x) * 4; const v = Math.pow(1 - y / (size - 1), 1.8) * (0.75 + 0.25 * hash2(x * 3.1, y * 0.4)); data[i] = data[i + 1] = data[i + 2] = Math.round(v * 255); data[i + 3] = 255; }
        const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat); t.wrapS = THREE.RepeatWrapping; t.needsUpdate = true; owned.push(t);
        return new THREE.MeshBasicMaterial({ color: 0x0c0a08, alphaMap: t, transparent: true, opacity: 0.6, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
      }
      case '_mesh_fence': {
        const size = 16, data = new Uint8Array(size * size * 4);
        for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { const i = (y * size + x) * 4; const on = (x + y) % 8 === 0 || ((x - y + 64) % 8 === 0); data[i] = data[i + 1] = data[i + 2] = 150; data[i + 3] = on ? 255 : 0; }
        const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.needsUpdate = true; owned.push(t);
        return new THREE.MeshStandardMaterial({ color: 0x9a9c98, map: t, alphaTest: 0.35, side: THREE.DoubleSide, metalness: 0.6, roughness: 0.5 });
      }
      default: return null;
    }
  };
  return (name) => {
    if (cache.has(name)) return cache.get(name);
    let m = name.startsWith('_') ? make(name) : libGet(name);
    if (m && name.startsWith('_')) owned.push(m);
    if (!m) m = libGet('concrete') || new THREE.MeshStandardMaterial({ color: 0x888888 });
    cache.set(name, m); return m;
  };
}
