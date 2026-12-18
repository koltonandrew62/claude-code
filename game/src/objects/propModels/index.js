// Prop model registry + per-kind template cache (O3). THREE is passed in; never imported.
import { PartBuilder, resolveMaterial, stencilMaterial, mulberry32 } from './kit.js';
import { INDUSTRIAL } from './industrial.js';
import { VEHICLES } from './vehicles.js';
import { FURNITURE } from './furniture.js';
import { NATURE } from './nature.js';

/** kind -> { variants, build(b, g, variant, T), grime?, grimeH?, spin?: 'free'|'quarter'|null, noShadow? } */
const MODELS = { ...INDUSTRIAL, ...VEHICLES, ...FURNITURE, ...NATURE };

const templates = new Map(); // THREE -> Map(key -> template)

export function propVariantCount(kind) { return MODELS[kind]?.variants ?? 1; }

function template(T, kind, variant) {
  let byT = templates.get(T);
  if (!byT) { byT = new Map(); templates.set(T, byT); }
  const key = kind + ':' + variant;
  if (byT.has(key)) return byT.get(key);
  const model = MODELS[kind];
  const b = new PartBuilder(T, 1000 + variant * 7919 + kind.length * 31, { grime: model.grime, grimeH: model.grimeH });
  const extras = model.build(b, variant, T) || {};
  const tpl = { parts: b.build(), extras };
  byT.set(key, tpl);
  return tpl;
}

function materialFor(T, lib, name) {
  // decal text: 'stencil:<recipe>:<seed>:<LINE1;LINE2>'
  if (name.startsWith('stencil:')) {
    const [, recipe, seed, text] = name.split(':');
    return stencilMaterial(T, lib, recipe, text.split(';'), Number(seed));
  }
  return resolveMaterial(T, lib, name);
}

export function propTemplate(T, kind, lib, opts = {}) {
  const model = MODELS[kind] || MODELS.crate;
  const nv = model.variants || 1;
  const variant = Number.isInteger(opts.variant) ? ((opts.variant % nv) + nv) % nv : ((opts.seed ?? 1) >>> 0) % nv;
  const tpl = template(T, MODELS[kind] ? kind : 'crate', variant);
  return tpl.parts.map((p) => ({ geometry: p.geometry, material: materialFor(T, lib, p.mat), name: p.mat }));
}

export function buildPropMesh(T, kind, lib, opts = {}) {
  const model = MODELS[kind] || MODELS.crate;
  const seed = (opts.seed ?? 1) >>> 0;
  const nv = model.variants || 1;
  const variant = Number.isInteger(opts.variant) ? ((opts.variant % nv) + nv) % nv : seed % nv;
  const tpl = template(T, MODELS[kind] ? kind : 'crate', variant);
  const root = new T.Group();
  root.name = `prop_${kind}`;
  const inner = new T.Group();
  const rng = mulberry32(seed ^ 0x5f3759df);
  if (model.spin === 'free') inner.rotation.y = rng() * Math.PI * 2;
  else if (model.spin === 'quarter') inner.rotation.y = Math.floor(rng() * 4) * Math.PI / 2;
  else if (model.spin === 'half') inner.rotation.y = rng() < 0.5 ? 0 : Math.PI;
  if (model.jitterScale) inner.scale.setScalar(1 + (rng() - 0.5) * model.jitterScale);
  for (const p of tpl.parts) {
    const m = new T.Mesh(p.geometry, materialFor(T, lib, p.mat));
    const transparent = m.material.transparent;
    m.castShadow = !transparent && !model.noShadow && !p.mat.startsWith('stencil') && !p.mat.startsWith('hazard') && p.mat !== 'lamp_lens';
    m.receiveShadow = true;
    m.matrixAutoUpdate = false; m.updateMatrix();
    inner.add(m);
  }
  root.add(inner);
  root.userData.propKind = kind;
  root.userData.variant = variant;
  if (tpl.extras.light) root.userData.light = { ...tpl.extras.light, offset: { ...tpl.extras.light.offset } };
  return root;
}
