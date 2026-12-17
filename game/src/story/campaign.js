// Campaign assembly (owned by the integrator). Content lives in:
//   meta.js (Story lead)  characters.js (Story lead)  barks.js (Story lead)  codex.js (Story lead)
//   missions/act1.js, act2.js, act3.js (Act writers)
import { META } from './meta.js';
import { CHARACTERS } from './characters.js';
import { BARKS } from './barks.js';
import { CODEX } from './codex.js';
import { ACT1 } from './missions/act1.js';
import { ACT2 } from './missions/act2.js';
import { ACT3 } from './missions/act3.js';

export const CAMPAIGN = {
  ...META,
  characters: CHARACTERS,
  barks: BARKS,
  codex: CODEX,
  missions: [...ACT1, ...ACT2, ...ACT3],
};
