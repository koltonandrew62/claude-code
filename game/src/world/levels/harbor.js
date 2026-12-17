// STUB map — replaced by the level agent that owns this file. Markers/ids are contractual.
import { stubLevel } from '../stubLevel.js';
export default stubLevel({
  id: 'harbor', name: 'Port Varna-Kel', timeOfDay: 'night',
  zones: ['dock_gate','container_yard','warehouse','control_room','crane','fuel_depot','pier','extract'],
  spawns: { gate:['dock_gate',4], yard:['container_yard',6], warehouse:['warehouse',6], control:['control_room',4], crane:['crane',5], fuel:['fuel_depot',6], pier:['pier',8] },
  interactables: [['intel_laptop','control_room','hack',4,'Download the manifest'],['crane_charge','crane','plant',3,'Plant charge'],['fuel_charge','fuel_depot','plant',3,'Plant charge'],['boat_ignition','pier','use',2,'Start the boat']],
});
