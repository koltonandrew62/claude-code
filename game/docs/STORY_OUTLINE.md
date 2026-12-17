# Black Meridian — Campaign Outline (canon for all story agents)

Premise: Task Force WARDEN, a four-person deniable unit, hunts CASSIUS — a stolen mobile
missile launcher (a truck-mounted TEL with one conventional-but-massive warhead) moved by
Meridian Group, a private military company run by ex-colonel Viktor Sault. Their handler,
Deputy Director Marcus Hale (callsign LANTERN), is secretly selling them every move: the
strike is meant to hit the Novagrad peace summit, be blamed on a neighbouring state, and
start a war that Hale's department profits from. The player is Sgt. Rook Adair (WARDEN-2),
who barely speaks until the final mission.

Squad: Capt. Ada Okoro (lead, calm, dry), SSgt. Tomas "Mule" Brennan (heavy/demo, loud,
funny, big heart), Cpl. Ivy "Wire" Nakamura (signals/cyber, fast talker, first to suspect
Hale), Sgt. Jonah "Sparrow" Kade (sniper, quiet, precise; dies in M06), WO Sam "Gull" Rhee
(pilot, laconic). Allies: Nadia Farouk (ex-Meridian logistics officer turned informant,
sharp and bitter), Ambassador Clara Weiss (summit delegate, unflappable).
Villains: Hale (smooth, paternal, never raises his voice), Sault (cold, articulate,
oddly respectful of WARDEN; speaks on open channels).

Twist seeding (plant early, pay off late): Hale insists on timelines that are always "just
late" (M01); the manifest was edited from a government network (M01, dismissed); the
LANTERN authentication code appears in Meridian logs (M03); Hale orders a pull-out right
before WARDEN reaches Sault's plans (M06); Hale's "fresh intel" is an ambush (M07); the
hotel ledger shows payments (M08); Hale disavows WARDEN (end M08); Hale is recorded
confirming the deal (M10).

Target play time: ~5 hours total (~25 min per mission at Regular). Each mission has 8-14
steps mixing traversal, stealth-ish approach, assaults, interactions under fire, timed
objectives, wave defences (`wave` + `survive`), and radio dialogue throughout. Optional
side objectives are welcome (step.optional = true, completed or skipped).

## Act I — The Manifest
- **M01 Silent Tide** (harbor, night, clear; Day 1, 02:10). Insert by boat into Port
  Varna-Kel. Route dock_gate -> container_yard -> warehouse -> control_room (download the
  manifest: intel_laptop) -> crane (plant crane_charge so nothing else loads) -> pier
  (boat_ignition) -> extract. Kade overwatches from a grain silo. The CASSIUS container
  is already empty: it shipped two hours early. Hale: "Unfortunate. You'll get the next one."
  Nakamura notices the manifest edit timestamp came from a government relay; Okoro shelves it.
- **M02 Ash Market** (town, dusk; Day 2). Manifest points to Qasr Ilan, Meridian's logistics
  hub. outskirts -> market (Meridian checkpoint, rooftop shooters: group roof) ->
  radio_tower (tower_jammer, blind their comms) -> safehouse (rescue Nadia Farouk: hostage)
  -> extract under pressure. Farouk: the launcher is heading to the Saba Fields refinery
  "and your people already know that." Hale: "She'll say anything to stay alive."
- **M03 Glass Desert** (refinery, day, sandstorm; Day 4). Sandstorm cover; Kade blind, no
  overwatch. checkpoint -> pipeline -> pump_station (pump_valve: cut the fuel feed) ->
  cracking_tower (tower_charge) -> control_bunker (bunker_door). Inside: logs show CASSIUS
  refuelled and left; Nakamura finds a LANTERN authentication code in Meridian's traffic.
- **M04 Sandglass** (refinery, dusk; same day). Hold the bunker while Nakamura pulls the data
  (survive waves), fight to helipad, pop the flare, defend the LZ until Gull arrives.
  Brennan takes a round, keeps joking. Sault speaks for the first time on an open channel:
  "You're late again, Captain Okoro." He knows their names. Data: CASSIUS is going north to
  Kharzan Pass, where an old radar station can give it a firing solution.

## Act II — The Pass
- **M05 White Static** (mountain, day, snow; Day 6). Long sight lines, Kade with the player.
  ridge -> radar_station (radar_override) -> comms_array (comms_upload: Wire's worm lets
  them listen to Meridian). Intercepts mention "the summit" and "a buyer at home".
- **M06 Iron Ladder** (mountain, night, snow). Breach bunker_entrance (bunker_charge), clear
  barracks, find Sault's route plans. Hale orders an immediate pull-out moments before
  they reach the plans; Okoro refuses. Exfil by cable car: Kade holds the platform so the
  others can go (cable_car_lever) and is killed. Quiet, earned, no speeches.
- **M07 Riptide** (harbor, night, storm; Day 8). Hale sends WARDEN back to Varna-Kel on
  "fresh intel". It's an ambush. warehouse -> fuel_depot (fuel_charge to open an escape) ->
  pier (boat_ignition) -> extract through the storm. Nakamura proves Hale's intel was the
  only source. Okoro: "Then we need proof, not feelings."
- **M08 Embers** (town, night). Qasr Ilan burns; Meridian torched it after WARDEN left.
  Farouk sets up a meet at the hotel between Hale's courier and Sault's lieutenant. hotel
  (hotel_intel: copy the ledger of payments) -> plaza fight -> bridge (bridge_charge) to
  stop the warhead convoy — they drop the bridge but the warhead got through hours ago.
  End: Hale declares WARDEN rogue and disavowed on every channel. Farouk: "Welcome to
  my world."

## Act III — Black Meridian
- **M09 Neon Rain** (city, night, rain; Day 11). Novagrad, the summit city. Disavowed and
  hunted. metro_exit -> avenue -> embassy (embassy_server: the strike target is the summit)
  -> courtyard (rescue Ambassador Weiss from a Meridian kill team: ambassador).
- **M10 Glass Tower** (city, dawn, rain). Escort Weiss toward the tower where Hale is
  meeting Meridian. garage (garage_door) -> tower_lobby (lobby_override). Hale escapes by
  helicopter, but Nakamura records him confirming the deal on an open line: "History
  doesn't remember who pulled the trigger, Sergeant. Only who won." Launch is at dawn
  tomorrow from Site Meridian.
- **M11 Dawn Fence** (facility, dawn, fog; Day 12). Gull drops them near Site Meridian.
  perimeter (perimeter_cut) -> motor_pool -> hangar -> server_core (core_override: kill
  the base defence network and open the silo for the assault). Sault on the radio,
  philosophical, almost sad.
- **M12 Black Meridian** (facility, day, clear). launch_control (launch_abort under a
  timeLimit while waves hit) -> silo (silo_charge, then the final fight: group final) ->
  extract. Sault dies on the silo floor. Weiss plays Hale's recording to the summit; Hale
  is arrested on live feed. Epilogue: WARDEN quietly reinstated. Adair finally speaks:
  a short line for Kade. Okoro: "Nobody will ever know what happened here." Brennan:
  "Good. I hate paperwork."
