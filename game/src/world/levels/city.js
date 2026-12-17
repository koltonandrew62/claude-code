// STUB map — replaced by the level agent that owns this file. Markers/ids are contractual.
import { stubLevel } from '../stubLevel.js';
export default stubLevel({
  id: 'city', name: 'Novagrad', timeOfDay: 'night',
  zones: ['metro_exit','avenue','embassy','courtyard','garage','tower_lobby','extract'],
  spawns: { metro:['metro_exit',4], avenue:['avenue',8], embassy:['embassy',6], courtyard:['courtyard',6], garage:['garage',6], lobby:['tower_lobby',8] },
  interactables: [['embassy_server','embassy','hack',5,'Pull the server logs'],['ambassador','courtyard','rescue',2,'Get the ambassador'],['garage_door','garage','use',2,'Open the shutter'],['lobby_override','tower_lobby','hack',4,'Override the elevators']],
});
