// STUB map — replaced by the level agent that owns this file. Markers/ids are contractual.
import { stubLevel } from '../stubLevel.js';
export default stubLevel({
  id: 'mountain', name: 'Kharzan Pass', timeOfDay: 'day',
  zones: ['ridge','radar_station','bunker_entrance','barracks','comms_array','cable_car','extract'],
  spawns: { ridge:['ridge',4], radar:['radar_station',6], bunker:['bunker_entrance',6], barracks:['barracks',8], comms:['comms_array',6], cablecar:['cable_car',6] },
  interactables: [['radar_override','radar_station','hack',4,'Override the radar'],['comms_upload','comms_array','hack',5,'Upload the worm'],['cable_car_lever','cable_car','use',2,'Pull the lever'],['bunker_charge','bunker_entrance','plant',3,'Breach the door']],
});
