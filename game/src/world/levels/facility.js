// STUB map — replaced by the level agent that owns this file. Markers/ids are contractual.
import { stubLevel } from '../stubLevel.js';
export default stubLevel({
  id: 'facility', name: 'Site Meridian', timeOfDay: 'dawn',
  zones: ['perimeter','motor_pool','hangar','server_core','launch_control','silo','extract'],
  spawns: { perimeter:['perimeter',5], motor:['motor_pool',6], hangar:['hangar',6], core:['server_core',6], launch:['launch_control',6], silo:['silo',8], final:['silo',10] },
  interactables: [['perimeter_cut','perimeter','plant',2,'Cut the fence'],['core_override','server_core','hack',5,'Override the core'],['launch_abort','launch_control','hack',6,'Abort the launch'],['silo_charge','silo','plant',4,'Plant the charge']],
});
