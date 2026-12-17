// STUB — owned by the Act 1 writer. Full mission scripts with dialogue replace this.
const stub = (id, title, levelId, timeOfDay, weather, path, loadout) => ({
  id, act: 1, title, location: levelId, dateline: 'Stub', levelId, timeOfDay, weather,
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
export const ACT1 = [
  stub('m01_silent_tide', 'Silent Tide', 'harbor', 'night', 'clear', ['dock_gate', 'control_room', 'extract'], { primary: 'rifle', secondary: 'pistol', grenades: { frag: 2, flash: 2 } }),
  stub('m02_ash_market', 'Ash Market', 'town', 'dusk', 'clear', ['market', 'safehouse', 'extract'], { primary: 'smg', secondary: 'pistol', grenades: { frag: 2, flash: 2 } }),
  stub('m03_glass_desert', 'Glass Desert', 'refinery', 'day', 'sandstorm', ['checkpoint', 'pump_station', 'extract'], { primary: 'rifle', secondary: 'pistol', grenades: { frag: 2, flash: 1 } }),
  stub('m04_sandglass', 'Sandglass', 'refinery', 'dusk', 'clear', ['control_bunker', 'helipad', 'extract'], { primary: 'lmg', secondary: 'pistol', grenades: { frag: 3, flash: 1 } }),
];
