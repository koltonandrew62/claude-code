// STUB map — replaced by the level agent that owns this file. Markers/ids are contractual.
import { stubLevel } from '../stubLevel.js';
export default stubLevel({
  id: 'town', name: 'Qasr Ilan', timeOfDay: 'dusk',
  zones: ['outskirts','market','radio_tower','safehouse','hotel','plaza','bridge','extract'],
  spawns: { outskirts:['outskirts',4], market:['market',6], roof:['market',4], tower:['radio_tower',5], safehouse:['safehouse',4], hotel:['hotel',6], plaza:['plaza',8], bridge:['bridge',6] },
  interactables: [['tower_jammer','radio_tower','plant',3,'Plant the jammer'],['hostage','safehouse','rescue',2,'Free the informant'],['hotel_intel','hotel','hack',4,'Copy the ledger'],['bridge_charge','bridge','plant',4,'Wire the bridge']],
});
