// Accessibility presentation layer (S3). Turns state.settings into CSS custom
// properties on <html> so every UI stylesheet (HUD, menus, captions) can read
// them, and provides small helpers other systems use to respect motion settings.
//
// Pure helpers (computeAccessibilityVars, paletteFor, reduceMotionScale,
// motionScale, subtitleLineChars) are safe in Node. applyAccessibilityCSS is a
// no-op outside the browser. Nothing touches the DOM at module top level.
//
// CSS variables written to document.documentElement:
//   --hud-scale            0.75..1.25 (settings.hudScale)
//   --sub-size             subtitle font size (settings.subtitleSize)
//   --sub-bg               subtitle box opacity 0..1 (settings.subtitleBackground)
//   --sub-shadow           text-shadow that keeps captions legible on a thin/no box
//   --motion-scale         1, or 0 with reduceMotion (scale slides / non-essential movement)
//   --pal-friendly / --pal-enemy / --pal-objective / --pal-danger / --pal-accent / --pal-neutral
//   --pal-*-rgb            the same colours as "r, g, b" for rgba(var(--pal-enemy-rgb), .5)
// Attributes: html[data-colorblind="off|protanopia|deuteranopia|tritanopia"],
//             html[data-reduce-motion="true|false"].

/** Subtitle font sizes. vh-relative with a px floor so they stay readable on small windows. */
export const SUBTITLE_SIZES = {
  small: 'max(15px, 2.3vh)',
  medium: 'max(17px, 2.8vh)',
  large: 'max(20px, 3.4vh)',
  xl: 'max(24px, 4.2vh)',
};

/** Target characters per subtitle line (broadcast guidance: ~37-42 at normal size). */
export const SUBTITLE_LINE_CHARS = { small: 46, medium: 42, large: 38, xl: 34 };

/**
 * Gameplay colour palettes. 'off' is the studio palette (STYLE_GUIDE.md). The others keep
 * friendly / enemy / objective separable for each colour-vision deficiency, built from the
 * Okabe-Ito set and checked for lightness separation, not hue alone:
 *  - protanopia / deuteranopia (red-green): friendly = blue, enemy = orange, objective = pale.
 *  - tritanopia (blue-yellow): friendly = cyan, enemy = red-pink, objective = pale.
 */
export const COLORBLIND_PALETTES = {
  off: {
    friendly: '#7fb7d9', enemy: '#c8452f', objective: '#d4a24c',
    danger: '#c8452f', accent: '#d4a24c', neutral: '#e8e2d0',
  },
  protanopia: {
    friendly: '#56b4e9', enemy: '#e69f00', objective: '#f4f1e4',
    danger: '#f0b429', accent: '#e8c35a', neutral: '#e8e2d0',
  },
  deuteranopia: {
    friendly: '#3d9be0', enemy: '#e8790e', objective: '#f2ecd0',
    danger: '#f08a24', accent: '#e8c35a', neutral: '#e8e2d0',
  },
  tritanopia: {
    friendly: '#38c6cf', enemy: '#f0506e', objective: '#f6f3ee',
    danger: '#ff5a5f', accent: '#ef8f7a', neutral: '#e8e2d0',
  },
};

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const num = (v, d) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : d);

export function paletteFor(mode) {
  return COLORBLIND_PALETTES[mode] || COLORBLIND_PALETTES.off;
}

export function subtitleLineChars(settings) {
  return SUBTITLE_LINE_CHARS[settings?.subtitleSize] || SUBTITLE_LINE_CHARS.medium;
}

/**
 * Scale for NON-ESSENTIAL motion (UI slides, menu parallax, idle sway, screen-space wobble).
 * 1 normally, 0 when settings.reduceMotion is on. Fades are fine to keep at any setting.
 */
export function reduceMotionScale(settings) {
  return settings?.reduceMotion ? 0 : 1;
}

/**
 * Scale for gameplay camera motion that carries information (shake, head bob, recoil kick).
 * Combines the per-effect slider (cameraShake / headBob, 0..1) with reduceMotion, which keeps
 * a small amount so hits and explosions still register.
 * @param {object} settings
 * @param {'cameraShake'|'headBob'|string} [key]
 */
export function motionScale(settings, key = 'cameraShake') {
  const base = clamp(num(settings?.[key], 1), 0, 1);
  return settings?.reduceMotion ? base * 0.3 : base;
}

function hexToRgb(hex) {
  const h = String(hex).replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(full, 16);
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
}

/** Pure: settings -> { '--css-var': 'value' }. */
export function computeAccessibilityVars(settings = {}) {
  const bg = clamp(num(settings.subtitleBackground, 0.6), 0, 1);
  const vars = {
    '--hud-scale': String(clamp(num(settings.hudScale, 1), 0.75, 1.25)),
    '--sub-size': SUBTITLE_SIZES[settings.subtitleSize] || SUBTITLE_SIZES.medium,
    '--sub-bg': String(Math.round(bg * 100) / 100),
    // with little or no box, a firm outline keeps white text readable over snow and sky
    '--sub-shadow': bg < 0.35
      ? '0 0 2px rgba(0,0,0,.95), 0 1px 3px rgba(0,0,0,.95), 0 0 10px rgba(0,0,0,.6)'
      : '0 1px 2px rgba(0,0,0,.75)',
    '--motion-scale': String(reduceMotionScale(settings)),
  };
  const pal = paletteFor(settings.colorblind);
  for (const [k, v] of Object.entries(pal)) {
    vars[`--pal-${k}`] = v;
    vars[`--pal-${k}-rgb`] = hexToRgb(v);
  }
  return vars;
}

const bound = new WeakSet();

/**
 * Apply accessibility CSS variables to <html> and keep them in sync with
 * 'settings:changed'. Safe to call more than once (subscribes once per event bus).
 * @returns {object} the variables that were applied
 */
export function applyAccessibilityCSS(ctx) {
  const settings = ctx?.state?.settings || {};
  const vars = computeAccessibilityVars(settings);
  if (typeof document !== 'undefined' && document.documentElement) {
    const root = document.documentElement;
    for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
    root.dataset.colorblind = COLORBLIND_PALETTES[settings.colorblind] ? settings.colorblind : 'off';
    root.dataset.reduceMotion = settings.reduceMotion ? 'true' : 'false';
  }
  const events = ctx?.events;
  if (events && !bound.has(events)) {
    bound.add(events);
    events.on('settings:changed', () => applyAccessibilityCSS(ctx));
  }
  return vars;
}
