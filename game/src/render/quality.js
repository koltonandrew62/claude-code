// Render quality presets and the pure resolver that turns player settings into a concrete
// render configuration. Owned by G1 (renderer + post). No three.js / DOM imports: this file is
// safe to import from Node tests and from tools.

/**
 * Per-preset budgets. `pixelRatioCap` caps devicePixelRatio before settings.renderScale is
 * applied, so a 4K laptop on 'high' does not render 8 megapixels of HDR.
 */
export const QUALITY_PRESETS = Object.freeze({
  low: Object.freeze({
    pixelRatioCap: 1,
    shadowMapSize: 1024,      // directional (sun / moon)
    localShadowSize: 256,     // spot lights
    pointShadows: false,      // cube shadow maps cost 6 scene renders each
    bloom: false,
    bloomScale: 0.5,          // bloom mip chain resolution relative to the frame
    gtao: false,
    gtaoSamples: 0,
    gtaoScale: 0.5,           // AO buffer resolution relative to the frame
    gtaoIntensity: 0,
    aa: 'fxaa',               // post AA used when settings.antialias is not an explicit choice
    msaa: 0,                  // multisample count of the HDR scene target (0 = post AA only)
    shadowRadius: 1.25,       // PCF Vogel-disk filter radius in shadow texels
    dofTaps: 16,              // cutscene depth of field: gather taps (half resolution)
    aberration: 0,            // always-on lens fringing (damage CA is separate)
    maxAnisotropy: 2,
  }),
  medium: Object.freeze({
    pixelRatioCap: 1,
    shadowMapSize: 2048,
    localShadowSize: 512,
    pointShadows: false,
    bloom: true,
    bloomScale: 0.5,
    gtao: false,
    gtaoSamples: 0,
    gtaoScale: 0.5,
    gtaoIntensity: 0,
    aa: 'fxaa',
    msaa: 2,
    shadowRadius: 1.75,
    dofTaps: 24,
    aberration: 0,
    maxAnisotropy: 4,
  }),
  high: Object.freeze({
    pixelRatioCap: 1.25,
    shadowMapSize: 2048,
    localShadowSize: 512,
    pointShadows: true,
    bloom: true,
    bloomScale: 1,
    gtao: true,
    gtaoSamples: 8,
    gtaoScale: 0.5,           // half resolution: the denoise + bilinear upsample hide it
    gtaoIntensity: 0.7,
    aa: 'smaa',
    msaa: 4,
    shadowRadius: 2,
    dofTaps: 32,
    aberration: 0.0002,
    maxAnisotropy: 8,
  }),
  ultra: Object.freeze({
    pixelRatioCap: 2,
    shadowMapSize: 4096,
    localShadowSize: 1024,
    pointShadows: true,
    bloom: true,
    bloomScale: 1,
    gtao: true,
    gtaoSamples: 16,
    gtaoScale: 1,
    gtaoIntensity: 0.8,
    aa: 'smaa',
    msaa: 4,
    shadowRadius: 3,          // 4096 map: texels are half the size, so this is as soft as 'high'
    dofTaps: 48,
    aberration: 0.00025,
    maxAnisotropy: 16,
  }),
});

export const QUALITY_LEVELS = Object.freeze(['low', 'medium', 'high', 'ultra']);

/** Settings values may be booleans (toggles) or 0..1 numbers (sliders); normalise to 0..1. */
export function amount(v, fallback = 0) {
  if (v === true) return 1;
  if (v === false || v === null || v === undefined) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * Resolve the effective render configuration.
 * @param {object} settings   state.settings (graphics + accessibility keys)
 * @param {string} [quality]  override preset (gfx.setQuality); defaults to settings.quality
 * @param {number} [dpr]      device pixel ratio
 */
export function resolveRenderConfig(settings = {}, quality, dpr = 1) {
  const q = QUALITY_LEVELS.includes(quality) ? quality : (QUALITY_LEVELS.includes(settings.quality) ? settings.quality : 'high');
  const p = QUALITY_PRESETS[q];
  const renderScale = clamp(Number(settings.renderScale) || 1, 0.5, 1);
  const shadowsSetting = settings.shadows === 'off' || settings.shadows === false ? 'off'
    : settings.shadows === 'low' ? 'low' : 'high';
  // Anti-aliasing is on unless the player explicitly turns it off; without an explicit choice
  // each preset picks its own (FXAA on low/medium, SMAA on high/ultra).
  const aa = ['off', 'fxaa', 'smaa'].includes(settings.antialias) ? settings.antialias
    : settings.antialias === false ? 'off' : p.aa;
  const pixelRatio = Math.max(0.35, Math.min(Number(dpr) || 1, p.pixelRatioCap) * renderScale);
  // 4x MSAA on a supersampled HDR target is mostly wasted memory: the extra pixels already do the work.
  const msaa = aa === 'off' ? 0 : (pixelRatio >= 1.75 ? Math.min(2, p.msaa) : p.msaa);
  const shadowsEnabled = shadowsSetting !== 'off';
  const shadowDiv = shadowsSetting === 'low' ? 2 : 1;
  return {
    quality: q,
    preset: p,
    pixelRatio,
    renderScale,
    shadowsEnabled,
    shadowMapSize: Math.max(512, p.shadowMapSize / shadowDiv),
    localShadowSize: Math.max(256, p.localShadowSize / shadowDiv),
    pointShadows: shadowsEnabled && p.pointShadows && shadowsSetting === 'high',
    bloom: p.bloom && amount(settings.bloom, 1) > 0,
    bloomAmount: amount(settings.bloom, 1),
    bloomScale: p.bloomScale,
    gtao: p.gtao,
    gtaoSamples: p.gtaoSamples,
    gtaoScale: p.gtaoScale,
    gtaoIntensity: p.gtaoIntensity,
    dofTaps: p.dofTaps,
    msaa,
    shadowRadius: shadowsSetting === 'low' ? Math.max(1, p.shadowRadius * 0.6) : p.shadowRadius,
    antialias: aa,
    aberration: p.aberration,
    grain: amount(settings.filmGrain, 1),
    vignette: amount(settings.vignette, 1),
    brightness: clamp(Number(settings.brightness) || 1, 0.7, 1.4),
    colorblind: ['protanopia', 'deuteranopia', 'tritanopia'].includes(settings.colorblind) ? settings.colorblind : 'off',
    reduceMotion: !!settings.reduceMotion,
    maxAnisotropy: p.maxAnisotropy,
  };
}

// ---------------------------------------------------------------------------------------------
// Colour-vision deficiency support. Machado, Oliveira & Fernandes (2009) full-severity
// simulation matrices (linear RGB, row-major), plus daltonisation: the colour error a viewer
// would lose is redistributed into channels they can still distinguish. The renderer applies the
// combined 3x3 matrix in linear light at the very end of the grade.

export const CVD_SIMULATION = Object.freeze({
  protanopia: [0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998],
  deuteranopia: [0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.011820, 0.042940, 0.968881],
  tritanopia: [1.255528, -0.076749, -0.178779, -0.078411, 0.930809, 0.147602, 0.004733, 0.691367, 0.303900],
});

// Error redistribution: red/green loss is pushed into green+blue; blue/yellow loss into red+green.
const CVD_SHIFT = Object.freeze({
  protanopia: [0, 0, 0, 0.7, 1, 0, 0.7, 0, 1],
  deuteranopia: [0, 0, 0, 0.7, 1, 0, 0.7, 0, 1],
  tritanopia: [1, 0, 0.7, 0, 1, 0.7, 0, 0, 0],
});

const IDENTITY3 = Object.freeze([1, 0, 0, 0, 1, 0, 0, 0, 1]);

function mul3(a, b) {
  const o = new Array(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  }
  return o;
}

/**
 * Row-major 3x3 colour matrix for a colour-vision mode.
 * mode 'correct' (default) = daltonise for that deficiency; 'simulate' = preview what a viewer
 * with that deficiency sees (QA / art review).
 */
export function colorblindMatrix(type, mode = 'correct') {
  const sim = CVD_SIMULATION[type];
  if (!sim) return [...IDENTITY3];
  if (mode === 'simulate') return [...sim];
  // M = I + S * (I - Sim)
  const iMinusSim = IDENTITY3.map((v, i) => v - sim[i]);
  const s = mul3(CVD_SHIFT[type], iMinusSim);
  return IDENTITY3.map((v, i) => v + s[i]);
}
