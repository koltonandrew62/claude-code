// STUB — owned by the Story lead. IDs are contractual (docs/CONTRACTS.md §Characters).
const c = (name, callsign, role, color, voice) => ({ name, callsign, role, color, voice });
export const CHARACTERS = {
  adair: c('Sgt. Rook Adair', 'WARDEN-2', 'Point man (player)', '#e8e2d0', { pitch: 0.9, rate: 1.0 }),
  okoro: c('Capt. Ada Okoro', 'WARDEN-1', 'Team leader', '#7fd1ff', { pitch: 1.05, rate: 1.0 }),
  brennan: c('SSgt. Tomas Brennan', 'MULE', 'Heavy weapons / demolitions', '#ffb36b', { pitch: 0.7, rate: 0.95 }),
  nakamura: c('Cpl. Ivy Nakamura', 'WIRE', 'Signals / cyber', '#b99bff', { pitch: 1.25, rate: 1.1 }),
  kade: c('Sgt. Jonah Kade', 'SPARROW', 'Sniper / overwatch', '#9be29b', { pitch: 0.95, rate: 0.9 }),
  rhee: c('WO Sam Rhee', 'GULL', 'Pilot', '#8fe3d6', { pitch: 1.0, rate: 1.05 }),
  hale: c('Dep. Dir. Marcus Hale', 'LANTERN', 'Handler, Command', '#f2d16b', { pitch: 0.8, rate: 0.92 }),
  sault: c('Viktor Sault', 'MERIDIAN ACTUAL', 'Commander, Meridian Group', '#ff6b6b', { pitch: 0.6, rate: 0.85 }),
  farouk: c('Nadia Farouk', 'INFORMANT', 'Ex-Meridian logistics officer', '#ffd0e0', { pitch: 1.15, rate: 1.0 }),
  weiss: c('Amb. Clara Weiss', '', 'Ambassador', '#d9e6ff', { pitch: 1.1, rate: 0.95 }),
  meridian_radio: c('Meridian radio', '', 'Enemy comms', '#ff8a7a', { pitch: 0.75, rate: 1.05 }),
  enemy: c('Meridian soldier', '', 'Enemy', '#ff8a7a', { pitch: 0.8, rate: 1.1 }),
  civilian: c('Civilian', '', 'Civilian', '#cccccc', { pitch: 1.0, rate: 1.0 }),
};
