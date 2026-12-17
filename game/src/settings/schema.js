// Settings schema (owned by S1). Every key listed under "Settings keys" in
// docs/CONTRACTS.md has a row here, plus one 'keybind' row per input action
// ('bind:<action>', stored in settings.bindings). The settings UI (S2) renders
// purely from these rows, so labels and descriptions are final player-facing copy.
//
// Row shape:
//   { key, category, group, label, description, type, default,
//     min, max, step, format,          // type 'range'
//     options: [{ value, label, description? }],   // type 'select'
//     action, slots,                   // type 'keybind'
//     dependsOn?, hidden?, requiresRestart? }
//
// Pure module: no DOM, safe to import headless.
import { DEFAULT_BINDINGS, ACTIONS } from '../core/input.js';

export const SETTINGS_VERSION = 1;

export const SETTINGS_CATEGORIES = [
  { id: 'gameplay', label: 'Gameplay' },
  { id: 'controls', label: 'Controls' },
  { id: 'graphics', label: 'Graphics' },
  { id: 'audio', label: 'Audio' },
  { id: 'accessibility', label: 'Accessibility' },
];

/** Number of binding slots per action shown by the UI (primary, secondary, tertiary). */
export const BINDING_SLOTS = 3;

/** Keys inside state.settings that are not rendered as rows of their own. */
export const META_KEYS = ['bindings', 'customized'];

/** Graphics keys driven by the quality preset. */
export const PRESET_KEYS = ['shadows', 'antialias', 'renderScale', 'bloom', 'filmGrain'];

/**
 * Quality presets. 'high' matches the shipped defaults. 'ultra' shares the
 * player-visible values with 'high'; the renderer uses the quality tier itself
 * for internal detail (shadow-map size, effect resolution, draw distance).
 */
export const QUALITY_PRESETS = Object.freeze({
  low: Object.freeze({ shadows: 'off', antialias: 'off', renderScale: 0.7, bloom: false, filmGrain: false }),
  medium: Object.freeze({ shadows: 'low', antialias: 'fxaa', renderScale: 0.85, bloom: true, filmGrain: false }),
  high: Object.freeze({ shadows: 'high', antialias: 'smaa', renderScale: 1, bloom: true, filmGrain: true }),
  ultra: Object.freeze({ shadows: 'high', antialias: 'smaa', renderScale: 1, bloom: true, filmGrain: true }),
});

const pct = { format: 'percent' };
const opt = (value, label, description) => (description ? { value, label, description } : { value, label });

const GENERAL_ROWS = [
  // ---------------------------------------------------------------- gameplay
  {
    key: 'difficulty', category: 'gameplay', group: 'Challenge', label: 'Difficulty', type: 'select', default: 'regular',
    description: 'Sets enemy accuracy, reaction time and how much punishment you can absorb.',
    options: [
      opt('recruit', 'Recruit', 'Forgiving enemies and more room for mistakes. A good way to learn the campaign.'),
      opt('regular', 'Regular', 'The intended balance for most players.'),
      opt('hardened', 'Hardened', 'Enemies react faster and hit harder. Cover and grenades matter.'),
      opt('veteran', 'Veteran', 'Every firefight can kill you. For players who know the campaign.'),
    ],
  },
  {
    key: 'fov', category: 'gameplay', group: 'Camera', label: 'Field of view', type: 'range',
    min: 55, max: 90, step: 1, default: 70, format: 'degrees',
    description: 'Vertical viewing angle; 70° is roughly 102° horizontal on a 16:9 screen.',
  },
  {
    key: 'sensitivity', category: 'gameplay', group: 'Mouse', label: 'Mouse sensitivity', type: 'range',
    min: 0.1, max: 3, step: 0.05, default: 1, format: 'decimal',
    description: 'How far the camera turns for a given mouse movement.',
  },
  {
    key: 'adsSensitivity', category: 'gameplay', group: 'Mouse', label: 'Aiming sensitivity', type: 'range',
    min: 0.2, max: 1.5, step: 0.05, default: 0.8, format: 'multiplier',
    description: 'Multiplies mouse sensitivity while aiming down sights, for finer adjustments at range.',
  },
  {
    key: 'invertY', category: 'gameplay', group: 'Mouse', label: 'Invert vertical look', type: 'toggle', default: false,
    description: 'Pushing the mouse forward looks down instead of up.',
  },
  {
    key: 'toggleAds', category: 'gameplay', group: 'Input behaviour', label: 'Toggle aim', type: 'toggle', default: false,
    description: 'Press once to aim down sights and again to lower the weapon, instead of holding the button.',
  },
  {
    key: 'toggleCrouch', category: 'gameplay', group: 'Input behaviour', label: 'Toggle crouch', type: 'toggle', default: true,
    description: 'Press once to crouch and again to stand, instead of holding the key.',
  },

  // ---------------------------------------------------------------- graphics
  {
    key: 'quality', category: 'graphics', group: 'Preset', label: 'Quality preset', type: 'select', default: 'high',
    description: 'Sets shadows, anti-aliasing, render resolution and post effects in one step; changing any of them marks the preset as custom.',
    options: [
      opt('low', 'Low', 'For integrated graphics and older laptops.'),
      opt('medium', 'Medium', 'Balanced for mid-range hardware.'),
      opt('high', 'High', 'Full shadows and effects at native resolution.'),
      opt('ultra', 'Ultra', 'High plus extra shadow and effect detail for powerful GPUs.'),
    ],
    presetKeys: PRESET_KEYS,
  },
  {
    key: 'renderScale', category: 'graphics', group: 'Display', label: 'Render resolution', type: 'range',
    min: 0.5, max: 1, step: 0.05, default: 1, ...pct,
    description: 'Draws the 3D scene below native resolution and upscales it; lower values raise the frame rate.',
  },
  {
    key: 'brightness', category: 'graphics', group: 'Display', label: 'Brightness', type: 'range',
    min: 0.7, max: 1.4, step: 0.05, default: 1, ...pct,
    description: 'Adjusts overall exposure; set it so the darkest shadows are only just visible.',
  },
  {
    key: 'showFps', category: 'graphics', group: 'Display', label: 'Show frame rate', type: 'toggle', default: false,
    description: 'Displays the current frame rate in the corner of the screen.',
  },
  {
    key: 'shadows', category: 'graphics', group: 'Lighting', label: 'Shadow quality', type: 'select', default: 'high',
    description: 'Whether the sun and practical lights cast shadows, and how sharp they are.',
    options: [opt('off', 'Off'), opt('low', 'Low'), opt('high', 'High')],
  },
  {
    key: 'antialias', category: 'graphics', group: 'Lighting', label: 'Anti-aliasing', type: 'select', default: 'smaa',
    description: 'Smooths jagged edges; SMAA is sharper, FXAA is cheaper.',
    options: [opt('off', 'Off'), opt('fxaa', 'FXAA'), opt('smaa', 'SMAA')],
  },
  {
    key: 'bloom', category: 'graphics', group: 'Post-processing', label: 'Bloom', type: 'toggle', default: true,
    description: 'Adds a soft glow around bright sources such as floodlights, muzzle flashes and fire.',
  },
  {
    key: 'filmGrain', category: 'graphics', group: 'Post-processing', label: 'Film grain', type: 'toggle', default: true,
    description: 'Adds fine animated grain for a filmic image.',
  },
  {
    key: 'vignette', category: 'graphics', group: 'Post-processing', label: 'Vignette', type: 'toggle', default: true,
    description: 'Darkens the edges of the screen to draw the eye to the centre.',
  },

  // ---------------------------------------------------------------- audio
  {
    key: 'masterVolume', category: 'audio', group: 'Volume', label: 'Master volume', type: 'range',
    min: 0, max: 1, step: 0.05, default: 0.8, ...pct,
    description: 'Scales every sound in the game.',
  },
  {
    key: 'musicVolume', category: 'audio', group: 'Volume', label: 'Music', type: 'range',
    min: 0, max: 1, step: 0.05, default: 0.55, ...pct,
    description: 'Volume of the score and menu music.',
  },
  {
    key: 'sfxVolume', category: 'audio', group: 'Volume', label: 'Effects', type: 'range',
    min: 0, max: 1, step: 0.05, default: 0.9, ...pct,
    description: 'Volume of weapons, explosions, footsteps and ambience.',
  },
  {
    key: 'dialogueVolume', category: 'audio', group: 'Volume', label: 'Dialogue', type: 'range',
    min: 0, max: 1, step: 0.05, default: 1, ...pct,
    description: 'Volume of radio traffic, squad voices and enemy callouts.',
  },
  {
    key: 'voiceOver', category: 'audio', group: 'Voice', label: 'Spoken dialogue', type: 'toggle', default: true,
    description: 'Reads dialogue aloud; turn it off to follow the story through subtitles alone.',
  },

  // ---------------------------------------------------------------- accessibility
  {
    key: 'subtitles', category: 'accessibility', group: 'Subtitles', label: 'Subtitles', type: 'toggle', default: true,
    description: 'Shows on-screen text for all spoken dialogue.',
  },
  {
    key: 'subtitleSize', category: 'accessibility', group: 'Subtitles', label: 'Text size', type: 'select', default: 'medium',
    description: 'Size of subtitle and caption text.',
    options: [opt('small', 'Small'), opt('medium', 'Medium'), opt('large', 'Large'), opt('xl', 'Extra large')],
  },
  {
    key: 'subtitleBackground', category: 'accessibility', group: 'Subtitles', label: 'Background opacity', type: 'range',
    min: 0, max: 1, step: 0.05, default: 0.6, ...pct,
    description: 'Opacity of the dark panel behind subtitles; raise it if text is hard to read over bright scenes.',
  },
  {
    key: 'speakerNames', category: 'accessibility', group: 'Subtitles', label: 'Speaker names', type: 'toggle', default: true,
    dependsOn: 'subtitles',
    description: 'Starts each subtitle line with the name of whoever is speaking.',
  },
  {
    key: 'speakerColors', category: 'accessibility', group: 'Subtitles', label: 'Speaker colours', type: 'toggle', default: true,
    dependsOn: 'subtitles',
    description: "Gives each character's name its own colour so voices are easy to tell apart.",
  },
  {
    key: 'soundCaptions', category: 'accessibility', group: 'Subtitles', label: 'Sound captions', type: 'toggle', default: true,
    description: 'Describes important sounds, such as gunfire and explosions, and where they come from.',
  },
  {
    key: 'colorblind', category: 'accessibility', group: 'Visual', label: 'Colour-blind mode', type: 'select', default: 'off',
    description: 'Shifts interface, marker and objective colours so they stay distinct with colour vision deficiency.',
    options: [
      opt('off', 'Off'),
      opt('protanopia', 'Protanopia', 'Reduced sensitivity to red.'),
      opt('deuteranopia', 'Deuteranopia', 'Reduced sensitivity to green.'),
      opt('tritanopia', 'Tritanopia', 'Reduced sensitivity to blue.'),
    ],
  },
  {
    key: 'reduceMotion', category: 'accessibility', group: 'Visual', label: 'Reduce motion', type: 'toggle', default: false,
    description: 'Tones down camera sway, cinematic camera moves and interface animation for motion-sensitive players.',
  },
  {
    key: 'cameraShake', category: 'accessibility', group: 'Visual', label: 'Camera shake', type: 'range',
    min: 0, max: 1, step: 0.05, default: 1, ...pct,
    description: 'Strength of the camera shake from explosions, impacts and heavy weapons.',
  },
  {
    key: 'headBob', category: 'accessibility', group: 'Visual', label: 'Head bob', type: 'range',
    min: 0, max: 1, step: 0.05, default: 1, ...pct,
    description: 'Strength of the camera sway while walking and sprinting.',
  },
  {
    key: 'crosshair', category: 'accessibility', group: 'HUD', label: 'Crosshair', type: 'select', default: 'cross',
    description: 'Style of the hip-fire reticle in the centre of the screen.',
    options: [opt('cross', 'Cross'), opt('dot', 'Dot'), opt('off', 'Off')],
  },
  {
    key: 'hudScale', category: 'accessibility', group: 'HUD', label: 'HUD scale', type: 'range',
    min: 0.75, max: 1.25, step: 0.05, default: 1, ...pct,
    description: 'Size of the heads-up display.',
  },
];

// One row per input action, in the order players expect to scan them.
const ACTION_META = {
  forward: ['Movement', 'Move forward', 'Walk or run forward.'],
  back: ['Movement', 'Move backward', 'Back away without turning.'],
  left: ['Movement', 'Strafe left', 'Sidestep left while keeping your aim.'],
  right: ['Movement', 'Strafe right', 'Sidestep right while keeping your aim.'],
  sprint: ['Movement', 'Sprint', 'Run faster; you cannot fire while sprinting.'],
  jump: ['Movement', 'Jump', 'Jump over low obstacles and gaps.'],
  crouch: ['Movement', 'Crouch', 'Lower your profile behind cover; press while sprinting to slide.'],
  fire: ['Combat', 'Fire', 'Fire the equipped weapon.'],
  ads: ['Combat', 'Aim down sights', 'Raise the weapon to aim through its sights.'],
  reload: ['Combat', 'Reload', 'Reload the equipped weapon.'],
  melee: ['Combat', 'Melee', 'Strike at close range without firing.'],
  frag: ['Combat', 'Frag grenade', 'Throw a fragmentation grenade.'],
  tactical: ['Combat', 'Flashbang', 'Throw a flashbang to blind and stun enemies.'],
  weapon1: ['Weapons', 'Primary weapon', 'Switch to your primary weapon.'],
  weapon2: ['Weapons', 'Sidearm', 'Switch to your secondary weapon.'],
  swap: ['Weapons', 'Cycle weapons', 'Switch between your primary and secondary weapons.'],
  interact: ['General', 'Interact', 'Use doors, devices, pickups and objectives; some actions must be held.'],
  objectives: ['General', 'Show objectives', 'Show the current objectives.'],
  pause: ['General', 'Pause', 'Open the pause menu; Esc also pauses the game.'],
  debug: ['General', 'Developer overlay', 'Toggle the developer performance overlay.'],
};
const HIDDEN_ACTIONS = new Set(['debug']);

const orderedActions = [
  ...Object.keys(ACTION_META).filter((a) => ACTIONS.includes(a)),
  ...ACTIONS.filter((a) => !(a in ACTION_META)),
];

const KEYBIND_ROWS = orderedActions.map((action) => {
  const [group, label, description] = ACTION_META[action] || ['General', humanize(action), `Bound to the ${humanize(action).toLowerCase()} action.`];
  const row = {
    key: `bind:${action}`, category: 'controls', group, label, description, type: 'keybind',
    action, slots: BINDING_SLOTS, default: [...(DEFAULT_BINDINGS[action] || [])],
  };
  if (HIDDEN_ACTIONS.has(action)) row.hidden = true;
  return row;
});

function humanize(id) {
  const s = String(id).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export const SETTINGS_SCHEMA = Object.freeze([...GENERAL_ROWS, ...KEYBIND_ROWS].map((r) => Object.freeze(r)));

const BY_KEY = new Map(SETTINGS_SCHEMA.map((r) => [r.key, r]));

/** Schema row for a key ('fov', 'bind:fire'), or null. */
export function schemaEntry(key) {
  return BY_KEY.get(key) || null;
}

/** Rows of a category in display order (hidden rows excluded unless asked). */
export function schemaFor(category, { includeHidden = false } = {}) {
  return SETTINGS_SCHEMA.filter((r) => r.category === category && (includeHidden || !r.hidden));
}

/** Full default settings object: every contract key, plus bindings (null = defaults) and customized ([]). */
export function defaultSettings() {
  const out = {};
  for (const r of SETTINGS_SCHEMA) if (r.type !== 'keybind') out[r.key] = r.default;
  out.bindings = null;
  out.customized = [];
  return out;
}

/**
 * Validate/coerce a value for a non-keybind row.
 * Returns { ok: true, value } or { ok: false, reason }.
 * Ranges are clamped to [min, max] and snapped to step; toggles accept booleans,
 * 0/1 and 'true'/'false'/'on'/'off'; selects accept a value or a label (any case).
 */
export function coerceValue(entry, value) {
  if (!entry) return { ok: false, reason: 'unknown key' };
  switch (entry.type) {
    case 'range': {
      const n = typeof value === 'number' ? value : (typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN);
      if (!Number.isFinite(n)) return { ok: false, reason: `expected a number for ${entry.key}` };
      return { ok: true, value: snapToStep(entry, n) };
    }
    case 'toggle': {
      if (typeof value === 'boolean') return { ok: true, value };
      if (value === 1 || value === 0) return { ok: true, value: value === 1 };
      if (typeof value === 'string') {
        const s = value.trim().toLowerCase();
        if (s === 'true' || s === 'on' || s === '1' || s === 'yes') return { ok: true, value: true };
        if (s === 'false' || s === 'off' || s === '0' || s === 'no') return { ok: true, value: false };
      }
      return { ok: false, reason: `expected true/false for ${entry.key}` };
    }
    case 'select': {
      const hit = entry.options.find((o) => o.value === value)
        || (typeof value === 'string' && entry.options.find((o) => o.value.toLowerCase() === value.trim().toLowerCase() || o.label.toLowerCase() === value.trim().toLowerCase()));
      if (!hit) return { ok: false, reason: `"${value}" is not an option for ${entry.key}` };
      return { ok: true, value: hit.value };
    }
    default:
      return { ok: false, reason: `${entry.key} is not a plain value` };
  }
}

function stepDecimals(step) {
  const s = String(step);
  const i = s.indexOf('.');
  return i < 0 ? 0 : s.length - i - 1;
}

/** Clamp to [min, max] and snap to the row's step (float-safe). */
export function snapToStep(entry, n) {
  const { min = -Infinity, max = Infinity, step } = entry;
  let v = Math.min(max, Math.max(min, n));
  if (step > 0 && Number.isFinite(min)) {
    v = min + Math.round((v - min) / step) * step;
    v = Math.min(max, Math.max(min, v));
    v = Number(v.toFixed(stepDecimals(step)));
  }
  return v;
}

/** Display string for a value, following the row's type/format ('80%', '70°', '0.80×', 'On', 'High'). */
export function formatValue(entry, value) {
  if (!entry) return String(value ?? '');
  switch (entry.type) {
    case 'toggle': return value ? 'On' : 'Off';
    case 'select': return entry.options.find((o) => o.value === value)?.label ?? String(value ?? '');
    case 'keybind': return (Array.isArray(value) ? value.filter(Boolean) : []).join(' / ');
    case 'range': {
      const n = Number(value);
      if (!Number.isFinite(n)) return '';
      switch (entry.format) {
        case 'percent': return `${Math.round(n * 100)}%`;
        case 'degrees': return `${Math.round(n)}°`;
        case 'multiplier': return `${n.toFixed(2)}×`;
        case 'decimal': return n.toFixed(2);
        default: return String(Number(n.toFixed(stepDecimals(entry.step || 1))));
      }
    }
    default: return String(value ?? '');
  }
}
