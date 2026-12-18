// Colour grades: the default look of every mission until the environment (G2) calls
// gfx.setGrade(). Pure data + helpers (no three.js), owned by G1.
//
// Grade fields (all optional when passed to setGrade; missing fields fall back to the default
// grade of the current mission):
//   exposure        linear multiplier before the filmic curve (1 = neutral)
//   contrast        log-space contrast around 18% grey, before the filmic curve (1 = neutral)
//   saturation      luma-preserving saturation in linear light (1 = neutral)
//   lift [r,g,b]    display-space shadow offset (0 = neutral, ~0.02 is strong)
//   gamma [r,g,b]   display-space midtone power (1 = neutral, >1 brightens mids)
//   gain [r,g,b]    display-space highlight multiplier (1 = neutral)
//   shadowTint / highlightTint [r,g,b]
//                   split-toning offsets (0 = neutral, ~0.03 is strong). A plain colour such as
//                   [0.2, 0.45, 0.5] is also accepted: it is converted to a gentle hue offset.
//   vignette        0..1 artistic vignette strength (scaled by the player's vignette setting)
//   bloomStrength   multiplier on the bloom pass (1 = preset default)
//   bloomThreshold  post-exposure luminance where bloom starts (lights/muzzle/fire only)
//   bloomRadius     0..1
//
// Direction (STYLE_GUIDE): one dominant hue + one accent per mission. Night harbor = deep teal
// + sodium orange; desert = bleached ochre + hard blue sky; mountain = cold slate + white;
// city = wet asphalt + red/cyan signage; facility = dawn rose + concrete grey.

export const NEUTRAL_GRADE = Object.freeze({
  exposure: 1,
  contrast: 1,
  saturation: 1,
  lift: [0, 0, 0],
  gamma: [1, 1, 1],
  gain: [1, 1, 1],
  shadowTint: [0, 0, 0],
  highlightTint: [0, 0, 0],
  vignette: 0.3,
  bloomStrength: 1,
  bloomThreshold: 1.1,
  bloomRadius: 0.45,
});

// Base look per time of day: exposure, curve and how much the lights should glow.
const TIME_OF_DAY = {
  night: { exposure: 1.3, contrast: 1.05, saturation: 0.9, lift: [0.0, 0.004, 0.01], vignette: 0.36, bloomStrength: 1.1, bloomThreshold: 0.9, bloomRadius: 0.5 },
  dusk: { exposure: 1.05, contrast: 1.08, saturation: 0.97, lift: [0.004, 0.0, 0.008], gain: [1.03, 0.99, 0.94], vignette: 0.34, bloomStrength: 1.0, bloomThreshold: 1.0, bloomRadius: 0.5 },
  dawn: { exposure: 1.02, contrast: 1.03, saturation: 0.9, lift: [0.008, 0.006, 0.01], gain: [1.02, 0.99, 0.97], vignette: 0.3, bloomStrength: 0.9, bloomThreshold: 1.05, bloomRadius: 0.5 },
  day: { exposure: 0.95, contrast: 1.1, saturation: 0.96, gain: [1.01, 1.0, 0.98], vignette: 0.24, bloomStrength: 0.7, bloomThreshold: 1.35, bloomRadius: 0.4 },
};

// Master look per time of day. The renderer applies it on top of ANY grade (the default one or
// a mission grade passed to gfx.setGrade), so missions authored dark stay readable:
//   exposure  extra exposure multiplier
//   toe       filmic toe lift (0 = pure ACES toe; opens shadows, keeps the black point)
//   contrast  how much of the grade's contrast (distance from 1) is kept
const TIME_OF_DAY_LOOK = Object.freeze({
  night: Object.freeze({ exposure: 1.3, toe: 0.6, contrast: 0.5 }),
  dusk: Object.freeze({ exposure: 1.12, toe: 0.35, contrast: 0.7 }),
  dawn: Object.freeze({ exposure: 1.1, toe: 0.3, contrast: 0.7 }),
  day: Object.freeze({ exposure: 1, toe: 0.12, contrast: 0.85 }),
});

/** @param {string} timeOfDay 'night'|'dusk'|'dawn'|'day' (anything else = day) */
export function lookForTimeOfDay(timeOfDay) {
  return TIME_OF_DAY_LOOK[timeOfDay] || TIME_OF_DAY_LOOK.day;
}

// Location accent: the dominant hue (shadows) and the accent (highlights).
const LEVEL_ACCENT = {
  harbor: { shadowTint: [-0.016, 0.006, 0.018], highlightTint: [0.034, 0.012, -0.028], saturation: 0.97 },
  town: { shadowTint: [-0.006, -0.002, 0.012], highlightTint: [0.03, 0.014, -0.02], saturation: 0.95 },
  refinery: { shadowTint: [-0.004, 0.002, 0.014], highlightTint: [0.028, 0.014, -0.026], lift: [0.01, 0.006, 0.0], saturation: 0.96 },
  mountain: { shadowTint: [-0.01, 0.0, 0.016], highlightTint: [-0.004, 0.0, 0.008], saturation: 0.88 },
  city: { shadowTint: [-0.014, 0.004, 0.016], highlightTint: [0.02, -0.006, 0.0], saturation: 1.05, contrast: 1.05 },
  facility: { shadowTint: [-0.006, -0.002, 0.008], highlightTint: [0.026, 0.004, 0.006], saturation: 0.88 },
};

// Weather modifiers: contrast/saturation multiply, lift adds (haze lifts the blacks).
const WEATHER = {
  clear: {},
  rain: { contrast: 0.97, saturation: 0.92, lift: [0.0, 0.004, 0.008], vignette: 0.04 },
  storm: { contrast: 1.04, saturation: 0.85, exposure: 0.95, lift: [0.0, 0.002, 0.006], vignette: 0.06 },
  snow: { contrast: 0.97, saturation: 0.94, lift: [0.006, 0.008, 0.012] },
  sandstorm: { contrast: 0.92, saturation: 0.92, lift: [0.022, 0.015, 0.004], highlightTint: [0.01, 0.005, -0.01], bloomStrength: 1.15 },
  fog: { contrast: 0.9, saturation: 0.88, lift: [0.02, 0.02, 0.022] },
};

// Hand-tuned per-mission touches on top of the composed grade (story beats).
const MISSION_TWEAKS = {
  m01_silent_tide: { highlightTint: [0.006, 0.002, -0.004] },          // extra sodium on the docks
  m07_riptide: { saturation: 0.95, shadowTint: [-0.004, 0.0, 0.006] }, // storm-soaked, colder
  m08_embers: { highlightTint: [0.014, 0.002, -0.012], bloomStrength: 1.1 }, // the town is burning
  m09_neon_rain: { saturation: 1.06, contrast: 1.03 },
  m12_black_meridian: { contrast: 1.03, highlightTint: [0.004, 0.0, 0.0] },
};

const clone = (g) => ({
  ...g,
  lift: [...g.lift], gamma: [...g.gamma], gain: [...g.gain],
  shadowTint: [...g.shadowTint], highlightTint: [...g.highlightTint],
});

/**
 * The default grade for a mission context.
 * @param {{timeOfDay?:string, weather?:string, levelId?:string, missionId?:string}} c
 */
export function defaultGrade({ timeOfDay = 'day', weather = 'clear', levelId = '', missionId = '' } = {}) {
  const g = clone(NEUTRAL_GRADE);
  const tod = TIME_OF_DAY[timeOfDay] || TIME_OF_DAY.day;
  for (const k of Object.keys(tod)) {
    if (Array.isArray(tod[k])) g[k] = [...tod[k]];
    else g[k] = tod[k];
  }
  const acc = LEVEL_ACCENT[levelId];
  if (acc) {
    for (const k of Object.keys(acc)) {
      if (Array.isArray(acc[k])) for (let i = 0; i < 3; i++) g[k][i] += acc[k][i];
      else g[k] *= acc[k];
    }
  }
  const w = WEATHER[weather];
  if (w) {
    for (const k of Object.keys(w)) {
      if (Array.isArray(w[k])) for (let i = 0; i < 3; i++) g[k][i] += w[k][i];
      else if (k === 'vignette') g.vignette += w[k];
      else g[k] *= w[k];
    }
  }
  const t = MISSION_TWEAKS[missionId];
  if (t) {
    for (const k of Object.keys(t)) {
      if (Array.isArray(t[k])) for (let i = 0; i < 3; i++) g[k][i] += t[k][i];
      else g[k] *= t[k];
    }
  }
  return normalizeGrade(g);
}

const num = (v, lo, hi, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};

function vec3(v, d, lo, hi) {
  if (!Array.isArray(v) && !(v && typeof v === 'object' && 'r' in v)) return [...d];
  const a = Array.isArray(v) ? v : [v.r, v.g, v.b];
  return [0, 1, 2].map((i) => num(a[i], lo, hi, d[i]));
}

/** Accept either a hue offset (neutral 0) or a plain colour; return a bounded offset. */
function tint(v, d) {
  const t = vec3(v, d, -1, 2);
  const maxAbs = Math.max(Math.abs(t[0]), Math.abs(t[1]), Math.abs(t[2]));
  if (maxAbs > 0.25) {
    // Looks like a colour, not an offset: keep its hue, drop its brightness, scale gently.
    const l = t[0] * 0.2126 + t[1] * 0.7152 + t[2] * 0.0722;
    return t.map((c) => Math.max(-0.06, Math.min(0.06, (c - l) * 0.12)));
  }
  return t.map((c) => Math.max(-0.08, Math.min(0.08, c)));
}

/**
 * Merge a (partial) grade over a base grade and clamp everything to sane ranges.
 * @param {object} partial
 * @param {object} [base]
 */
export function normalizeGrade(partial = {}, base = NEUTRAL_GRADE) {
  const p = partial || {};
  return {
    exposure: num(p.exposure, 0.05, 8, base.exposure),
    contrast: num(p.contrast, 0.5, 1.6, base.contrast),
    saturation: num(p.saturation, 0, 2, base.saturation),
    lift: vec3(p.lift, base.lift, -0.2, 0.2),
    gamma: vec3(p.gamma, base.gamma, 0.4, 2.5),
    gain: vec3(p.gain, base.gain, 0.3, 2),
    shadowTint: p.shadowTint !== undefined ? tint(p.shadowTint, base.shadowTint) : [...base.shadowTint],
    highlightTint: p.highlightTint !== undefined ? tint(p.highlightTint, base.highlightTint) : [...base.highlightTint],
    vignette: num(p.vignette, 0, 1, base.vignette),
    bloomStrength: num(p.bloomStrength, 0, 4, base.bloomStrength),
    bloomThreshold: num(p.bloomThreshold, 0.05, 8, base.bloomThreshold),
    bloomRadius: num(p.bloomRadius, 0, 1, base.bloomRadius),
  };
}
