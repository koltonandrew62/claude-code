// STUB — owned by the Act 2 writer. Full mission scripts with dialogue replace this.
const stub = (id, title, levelId, timeOfDay, weather, path, loadout) => ({
  id, act: 2, title, location: levelId, dateline: 'Stub', levelId, timeOfDay, weather,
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
export const ACT2 = [
  stub('m05_white_static', 'White Static', 'mountain', 'day', 'snow', ['ridge', 'radar_station', 'extract'], { primary: 'sniper', secondary: 'smg', grenades: { frag: 2, flash: 2 } }),
  stub('m06_iron_ladder', 'Iron Ladder', 'mountain', 'night', 'snow', ['bunker_entrance', 'cable_car', 'extract'], { primary: 'rifle', secondary: 'shotgun', grenades: { frag: 2, flash: 2 } }),
  stub('m07_riptide', 'Riptide', 'harbor', 'night', 'storm', ['warehouse', 'pier', 'extract'], { primary: 'smg', secondary: 'pistol', grenades: { frag: 2, flash: 2 } }),
  stub('m08_embers', 'Embers', 'town', 'night', 'clear', ['hotel', 'bridge', 'extract'], { primary: 'rifle', secondary: 'pistol', grenades: { frag: 2, flash: 2 } }),
];
