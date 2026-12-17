// STUB — owned by Settings agent S1. Settings schema + defaults. Keys listed in docs/CONTRACTS.md are fixed.
export const SETTINGS_SCHEMA = [
  { key: 'sensitivity', category: 'gameplay', label: 'Mouse sensitivity', type: 'range', min: 0.1, max: 3, step: 0.05, default: 1 },
  { key: 'fov', category: 'gameplay', label: 'Field of view', type: 'range', min: 60, max: 100, step: 1, default: 78 },
  { key: 'quality', category: 'graphics', label: 'Quality preset', type: 'select', options: ['low', 'medium', 'high', 'ultra'], default: 'high' },
  { key: 'masterVolume', category: 'audio', label: 'Master volume', type: 'range', min: 0, max: 1, step: 0.05, default: 0.8 },
  { key: 'subtitles', category: 'accessibility', label: 'Subtitles', type: 'toggle', default: true },
];
export function defaultSettings() {
  const out = {
    sensitivity: 1, adsSensitivity: 0.8, invertY: false, fov: 78, toggleAds: false, toggleCrouch: true, difficulty: 'regular',
    quality: 'high', renderScale: 1, shadows: 'high', antialias: 'smaa', bloom: true, filmGrain: true, vignette: true, brightness: 1, showFps: false,
    masterVolume: 0.8, musicVolume: 0.55, sfxVolume: 0.9, dialogueVolume: 1, voiceOver: true,
    subtitles: true, subtitleSize: 'medium', subtitleBackground: 0.6, speakerNames: true, speakerColors: true, soundCaptions: true,
    colorblind: 'off', reduceMotion: false, cameraShake: 1, headBob: 1, crosshair: 'cross', hudScale: 1,
    bindings: null,
  };
  for (const s of SETTINGS_SCHEMA) if (!(s.key in out)) out[s.key] = s.default;
  return out;
}
