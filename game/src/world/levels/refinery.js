// STUB map — replaced by the level agent that owns this file. Markers/ids are contractual.
import { stubLevel } from '../stubLevel.js';
export default stubLevel({
  id: 'refinery', name: 'Saba Fields Refinery', timeOfDay: 'day',
  zones: ['checkpoint','pipeline','cracking_tower','pump_station','control_bunker','helipad','extract'],
  spawns: { checkpoint:['checkpoint',5], pipeline:['pipeline',6], tower:['cracking_tower',6], pump:['pump_station',6], bunker:['control_bunker',6], helipad:['helipad',8] },
  interactables: [['pump_valve','pump_station','use',3,'Close the valve'],['bunker_door','control_bunker','hack',4,'Bypass the door'],['tower_charge','cracking_tower','plant',3,'Plant charge'],['flare','helipad','use',1,'Pop the flare']],
});
