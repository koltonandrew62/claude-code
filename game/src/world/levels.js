// Level registry (owned by the integrator). Each map lives in ./levels/<id>.js
// and default-exports a LevelDef (see docs/CONTRACTS.md §Levels).
import harbor from './levels/harbor.js';
import town from './levels/town.js';
import refinery from './levels/refinery.js';
import mountain from './levels/mountain.js';
import city from './levels/city.js';
import facility from './levels/facility.js';

export const LEVELS = { harbor, town, refinery, mountain, city, facility };
