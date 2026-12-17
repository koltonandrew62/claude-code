// STUB — owned by the Act 3 writer. Full mission scripts with dialogue replace this.
const stub = (id, title, levelId, timeOfDay, weather, path, loadout) => ({
  id, act: 3, title, location: levelId, dateline: 'Stub', levelId, timeOfDay, weather,
  briefing: { lines: [{ speaker: 'hale', text: 'Stub briefing for ' + title + '.' }], intel: ['Stub intel'] },
  loadout, playerStart: 'player_start',
  intro: [{ type: 'dialogue', lines: [{ speaker: 'okoro', text: 'Move out.' }] }],
  steps: path.map((marker, i) => ({
    id: 's' + i, objective: 'Reach ' + marker.replace(/_/g, ' '), marker,
    onStart: i === 0 ? [{ type: 'spawn', group: Object.keys({}).length ? '' : null }].filter((a) => a.group) : [],
    complete: { type: 'reachMarker', marker, radius: 5 },
  })),
  outro: { lines: [{ speaker: 'okoro', text: 'Stub outro.' }] },
});
export const ACT3 = [
  stub('m09_neon_rain', 'Neon Rain', 'city', 'night', 'rain', ['metro_exit', 'embassy', 'extract'], { primary: 'smg', secondary: 'pistol', grenades: { frag: 2, flash: 3 } }),
  stub('m10_glass_tower', 'Glass Tower', 'city', 'dawn', 'rain', ['courtyard', 'tower_lobby', 'extract'], { primary: 'rifle', secondary: 'shotgun', grenades: { frag: 2, flash: 2 } }),
  stub('m11_dawn_fence', 'Dawn Fence', 'facility', 'dawn', 'fog', ['perimeter', 'server_core', 'extract'], { primary: 'rifle', secondary: 'pistol', grenades: { frag: 3, flash: 2 } }),
  stub('m12_black_meridian', 'Black Meridian', 'facility', 'day', 'clear', ['launch_control', 'silo', 'extract'], { primary: 'lmg', secondary: 'shotgun', grenades: { frag: 3, flash: 2 } }),
];
