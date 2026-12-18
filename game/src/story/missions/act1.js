// Act I — The Manifest. Mission scripts for m01-m04 (owned by ST1).
// Pure data: no imports, no side effects. Helpers below only build plain objects.
// Continuity follows docs/STORY_BIBLE.md (M01 clock: booked 04:00, left ~02:00,
// WARDEN feet dry 02:11; M03 fuel log 03:40 / 04:15; Hale's "Unfortunate" closes M01).

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------
const l = (speaker) => (text) => ({ speaker, text });
const O = l('okoro');
const B = l('brennan');
const N = l('nakamura');
const K = l('kade');
const R = l('rhee');
const H = l('hale');
const S = l('sault');
const F = l('farouk');
const M = l('meridian_radio');

const radio = (...lines) => ({ type: 'dialogue', channel: 'radio', lines });
const local = (...lines) => ({ type: 'dialogue', channel: 'local', lines });
const wait = (seconds) => ({ type: 'wait', seconds });
const music = (mood) => ({ type: 'music', mood });
const caption = (text) => ({ type: 'caption', text });
const shake = (amount) => ({ type: 'shake', amount });
const explosion = (marker, radius) => ({ type: 'explosion', marker, radius });
const checkpoint = () => ({ type: 'checkpoint' });
const giveAmmo = () => ({ type: 'giveAmmo' });
const alert = (group) => (group ? { type: 'alert', group } : { type: 'alert' });
const spawn = (group, count, alerted = false) => ({ type: 'spawn', group, count, alert: alerted });
const wave = (group, count, interval) => ({ type: 'wave', group, count, interval });
// Multi-shot cinematic (M3 format) + the cinematic-channel lines that play over it.
const shot = (type, marker, duration, fov) => (fov ? { shot: type, marker, duration, fov } : { shot: type, marker, duration });
const actor = (character, marker, pose = 'idle') => ({ character, marker, pose });
const scene = (shots, actors = []) => ({ type: 'cinematic', shots, actors });
const cine = (...lines) => ({ type: 'dialogue', channel: 'cinematic', wait: false, lines });
const enable = (id) => ({ type: 'enableInteract', id, enabled: true });
const lock = (...ids) => ids.map((id) => ({ type: 'enableInteract', id, enabled: false }));

const reach = (marker, radius = 8) => ({ type: 'reachMarker', marker, radius });
const killAll = (group) => ({ type: 'killAll', group });
const interact = (id) => ({ type: 'interact', id });
const survive = (seconds) => ({ type: 'survive', seconds });
const all = (...of) => ({ type: 'all', of });
const any = (...of) => ({ type: 'any', of });

// ---------------------------------------------------------------------------
// M01 — Silent Tide
// ---------------------------------------------------------------------------
const M01 = {
  id: 'm01_silent_tide',
  act: 1,
  title: 'Silent Tide',
  location: 'Port Varna-Kel',
  dateline: 'Day 1 — 02:10 local',
  summary: 'Port Varna-Kel, after midnight. Find the box before it ships.',
  levelId: 'harbor',
  timeOfDay: 'night',
  weather: 'clear',
  briefing: {
    lines: [
      H("Port Varna-Kel. Four hundred thousand boxes a year, and after dark Meridian decides which of them leave."),
      H("CASSIUS is in one of those boxes, booked out at four. I want to know which hull it's going on and where it goes after that."),
      O("The manifest."),
      H("The manifest. It lives on the supervisor's terminal in the control room. Corporal Nakamura will know what to do with it."),
      O("And the box itself?"),
      H("If it's still on the dock, it stays there. The gantry on berth four is the only crane rated for the weight. Sergeant Brennan will think of something."),
      O("He'll enjoy that."),
      O("Opposition?"),
      H("Harbor police are paid, asleep, or both. Inside the fence it's Meridian contractors. Professionals, Captain. They'll shoot back properly."),
      H("Your window opens at two-ten, when the patrol launch goes in to refuel. Not before. I need you to hold for it."),
      O("That leaves us under two hours."),
      H("It's the window we have. I'm sorry it isn't wider."),
    ],
    intel: [
      'CASSIUS: Dravic-built wheeled launcher, single conventional warhead, taken from the Lezhno reserve depot six days ago. Travels crated as one 40 ft container.',
      'Meridian slot: berth four, loading booked for 04:00. Meridian contractors hold the gate, yard and control room.',
      'Harbor patrol launch refuels 01:55 to 02:25. Insertion window opens 02:10.',
      'SPARROW overwatches from the grain silo. Gate, yard and crane are in his arcs; the warehouse interior is not.',
    ],
    objectives: [
      'Infiltrate the south terminal',
      'Locate the CASSIUS container',
      'Download the yard manifest',
      'Disable the berth four crane',
      'Take a boat and extract',
    ],
  },
  loadout: { primary: 'rifle', secondary: 'pistol', grenades: { frag: 1, flash: 2 } },
  playerStart: 'player_start',
  intro: [
    ...lock('intel_laptop', 'crane_charge', 'fuel_charge', 'boat_ignition'),
    music('stealth'),
    caption('[Water slapping at the pilings]'),
    cine(
      K("Gate's quiet. Wind's still off the water, four knots."),
      O("Lantern, WARDEN. Feet dry, two-eleven."),
      H("Right on the window. Take your time in there, Captain. Nothing in that yard is worth hurrying for."),
    ),
    scene([
      shot('flyIn', 'crane', 5),
      shot('track', 'player_start', 5),
      shot('static', 'dock_gate', 4),
      shot('closeup', 'player_start', 4, 35),
    ], [
      actor('okoro', 'player_start', 'kneel'),
      actor('enemy', 'sp_gate_1', 'idle'),
      actor('enemy', 'sp_gate_2', 'talk'),
    ]),
    radio(
      B("There's a fish in my boot."),
      O("Is it armed?"),
      B("It's furious. Lovely evening otherwise."),
      O("Then it's one of us. Adair, take point. Gate first."),
    ),
  ],
  steps: [
    {
      id: 'approach',
      objective: 'Reach the south terminal gate',
      marker: 'dock_gate',
      onStart: [
        wait(4),
        radio(
          N("Gate cameras are looping footage I recorded at one-thirty. For the next eleven minutes you're an empty road."),
          B("Why eleven?"),
          N("Because the road was empty for eleven minutes. I'm good, Mule. I'm not a magician."),
        ),
      ],
      complete: reach('dock_gate', 10),
      onComplete: [],
    },
    {
      id: 'gate',
      objective: 'Take the gate guards quietly',
      marker: 'dock_gate',
      onStart: [
        spawn('gate', 4),
        radio(
          K("Four at the gate. Two in the hut, one on the barrier, one walking the fence north."),
          O("Quiet as you can, Adair. Sparrow, you have the walker."),
          K("Wind left, one. On your shot."),
        ),
      ],
      complete: killAll('gate'),
      onComplete: [
        radio(
          K("Walker's down. Gate's clear. Nobody touched a radio."),
          O("Under the barrier. Into the rows."),
        ),
        checkpoint(),
      ],
    },
    {
      id: 'yard',
      objective: 'Cross the container yard',
      marker: 'container_yard',
      onStart: [
        spawn('yard', 6),
        radio(
          K("Yard's floodlit end to end. The shadows run east-west between the stacks. Stay in them."),
          B("Ten thousand boxes and one of them's ours."),
          N("Statistically, the rest are frozen chicken and flat-pack wardrobes."),
          B("Don't say statistically at me in a dark place, Wire."),
        ),
        wait(8),
        radio(
          M("Gate, Yard Two. Radio check."),
          M("Gate, Yard Two. Radio check, over."),
          N("They want the gate. Answering for them."),
        ),
        caption('[Two clicks of a transmit key]'),
        radio(
          M("Lazy. Yard Two out."),
          B("Wire, I'd marry you."),
          N("You'd have to ask the fish."),
        ),
        wait(6),
        radio(K("Patrol pair, row nine, walking toward you. Let them pass or put them down, Rook. Don't let them finish their conversation.")),
      ],
      complete: reach('container_yard', 10),
      onComplete: [],
    },
    {
      id: 'yard_patrols',
      objective: 'Optional: Thin out the yard patrols',
      marker: 'container_yard',
      optional: true,
      onStart: [
        radio(O("Your call, Adair. Fewer of them walking around means fewer of them finding the gate.")),
      ],
      complete: any(killAll('yard'), reach('warehouse', 12)),
      onComplete: [],
    },
    {
      id: 'warehouse',
      objective: 'Search the bonded warehouse',
      marker: 'warehouse',
      onStart: [
        spawn('warehouse', 6),
        music('tension'),
        radio(
          O("Bonded warehouse. Customs seals on the doors. If they're keeping it anywhere, it's in there."),
          B("Could be six of them in there. Could be one really big one."),
        ),
      ],
      complete: all(reach('warehouse', 8), killAll('warehouse')),
      onComplete: [
        music('somber'),
        cine(
          B("Captain. Bay six. Forty-footer, Meridian seal, doors open."),
          O("And?"),
          B("And nothing. Cradle bolts sheared off. Chains on the floor. Hydraulic fluid still dripping into the tray."),
          O("How long?"),
          B("Minutes. Not hours."),
        ),
        scene([
          shot('dolly', 'warehouse', 6),
          shot('closeup', 'warehouse', 5, 30),
          shot('static', 'sp_warehouse_2', 4),
          shot('closeup', 'sp_warehouse_1', 4, 35),
        ], [
          actor('brennan', 'warehouse', 'kneel'),
          actor('okoro', 'sp_warehouse_1', 'idle'),
          actor('enemy', 'sp_warehouse_3', 'dead'),
        ]),
        radio(
          O("Lantern, WARDEN. The box is here. CASSIUS isn't."),
          H("Understood. Get me the manifest, Captain. Before anyone draws conclusions."),
        ),
        checkpoint(),
      ],
    },
    {
      id: 'control',
      objective: 'Clear the control room',
      marker: 'control_room',
      onStart: [
        spawn('control', 4),
        music('tension'),
        wait(20),
        radio(
          N("Control room's the glass box on stilts. Supervisor's terminal, corner desk. Get me in there."),
          K("Relocating to the silo's east window. Twenty seconds. Don't do anything interesting without me."),
        ),
        wait(20),
        radio(K("Set. Four in the box. One on the stairs, smoking a cigarette he isn't allowed. Wind's dropped. Half a click.")),
      ],
      complete: all(reach('control_room', 8), killAll('control')),
      onComplete: [
        radio(O("Room's ours. Adair, the terminal. Plug Wire in.")),
        enable('intel_laptop'),
      ],
    },
    {
      id: 'manifest',
      objective: 'Download the yard manifest',
      marker: 'control_room',
      onStart: [
        enable('intel_laptop'),
        radio(N("White port, not the blue one. The blue one charges a phone. Then hands off, I'll drive.")),
      ],
      complete: interact('intel_laptop'),
      onComplete: [
        radio(
          N("Pulling the yard database. And done. Copying—"),
          N("Hang on. Somebody else is in this terminal. Live remote session. They just watched me take it."),
          O("Then we're done being quiet."),
        ),
        alert(),
        music('combat'),
        checkpoint(),
      ],
    },
    {
      id: 'crane',
      objective: 'Plant a charge on the berth four crane',
      marker: 'crane',
      timeLimit: 150,
      failReason: 'The crane driver reached the cab. The second Meridian container was lifted aboard before the charge was set.',
      onStart: [
        enable('crane_charge'),
        spawn('crane', 5, true),
        music('action'),
        radio(
          N("Read-out while you shoot. Container KVLU 551920. Loaded onto the Orsolya Bay at zero-one-forty. She sailed at zero-two-hundred."),
          B("Zero-two-hundred. That's the freighter we let past at the mole. We sat in her wake, Captain."),
          N("Holding for the window."),
          O("Where's it going?"),
          N("Onward by road from the far side. Consignee is Meridian's freight office in Qasr Ilan."),
          O("Lantern, WARDEN. CASSIUS sailed at zero-two-hundred. Manifest points inland. Qasr Ilan."),
          H("Understood, Captain. There's a second Meridian box still booked into the four o'clock slot. Make sure it stays on the dock."),
          N("And harbor control just called the crane driver in early. He's walking out of the canteen now. Two minutes, give or take."),
          B("Rook, you're closest. Charge on the landside leg, under the red junction box. Hold it until it chirps."),
          K("Five on the gantry and the rail. Wind left, two. I'll take the high ones."),
        ),
      ],
      complete: interact('crane_charge'),
      onComplete: [
        radio(B("That's a chirp. Margin's comfortable. That's a lie, run.")),
        wait(6),
        explosion('crane', 8),
        shake(0.8),
        caption('[Steel shrieking as the gantry folds]'),
        radio(
          B("She's going. She's going over. Oh, look at that. Somebody write that down."),
          O("Nobody is writing that down."),
        ),
        checkpoint(),
      ],
    },
    {
      id: 'run',
      objective: 'Fight through to the pier',
      marker: 'pier',
      onStart: [
        spawn('fuel', 6, true),
        radio(
          O("Whole harbor's awake. The pier's our way out. Move."),
          K("Shooters between the fuel tanks. Wind's gusting off the quay. Do not miss into those tanks, Rook."),
        ),
        wait(25),
        radio(
          N("Captain. Loading was booked for zero-four-hundred. Somebody brought it forward to half one."),
          O("Meridian got nervous."),
          N("Maybe. The amendment's stamped twenty-three fifty-two. That timestamp didn't come from the port. It came off a government relay."),
          N("Captain, that's ours."),
          O("Log it. Not now."),
          N("Logged."),
        ),
      ],
      complete: reach('pier', 10),
      onComplete: [],
    },
    {
      id: 'boat',
      objective: 'Start the pilot launch',
      marker: 'pier',
      onStart: [
        enable('boat_ignition'),
        spawn('pier', 6, true),
        radio(
          O("Pilot launch, end of the pier. Orange hull. That's our ride home."),
          B("I've always wanted a boat."),
          O("You're not keeping it."),
        ),
      ],
      complete: interact('boat_ignition'),
      onComplete: [
        caption('[Starter motor grinding, then dying]'),
        local(
          B("Flooded. And somebody took the kill cord home with them. Give me a minute to bridge it."),
          O("You have a minute. Adair, on me. Nobody touches this boat."),
        ),
        checkpoint(),
      ],
    },
    {
      id: 'hold_pier',
      objective: 'Hold the pier while Mule bridges the ignition',
      marker: 'pier',
      onStart: [
        wave('fuel', 10, 5),
        music('combat'),
        radio(K("Two trucks at the land end. Ten, twelve. They're coming down the pier in a line, which is kind of them.")),
        wait(22),
        local(B("Red to red. Black to... no. Black to the other thing.")),
        wait(12),
        radio(K("Sparrow's compromised. Leaving the silo. Meet you at the water.")),
      ],
      complete: survive(60),
      onComplete: [
        caption('[Outboard engine catching]'),
        local(
          B("Engine! That is an engine! Who's the best? Go on, say it."),
          O("Take her round to the outer jetty, Mule. Adair, go."),
        ),
        giveAmmo(),
        checkpoint(),
      ],
    },
    {
      id: 'extract',
      objective: 'Reach the outer jetty',
      marker: 'extract',
      onStart: [
        music('action'),
        radio(
          R("Gull. Two miles out, low, lights off."),
          O("Copy, Gull. Wet pickup in five."),
          R("Bring the boat. Leave the harbor."),
        ),
        wait(12),
        radio(K("On the jetty. I see your launch. Mule, that isn't how you dock.")),
      ],
      complete: reach('extract', 6),
      onComplete: [
        radio(O("Everyone in. Go, Mule.")),
      ],
    },
  ],
  outro: {
    lines: [
      O("Lantern, WARDEN. All callsigns aboard. One crane down. CASSIUS sailed at zero-two-hundred."),
      H("Unfortunate. You'll get the next one."),
      H("I'm sorry, Captain. The schedule was good when I gave it to you."),
      B("Ten minutes. We sat in her wake for ten minutes."),
      O("Mule."),
      B("Sorry, Captain. I'm cold. There's a fish."),
      N("The Orsolya's transponder went dark at zero-two-forty. Twenty miles out. They're not even pretending."),
      K("Good work on the crane, Rook."),
      O("Sleep. All of you. That's an order I'll actually enforce."),
    ],
  },
};

// ---------------------------------------------------------------------------
// M02 — Ash Market
// ---------------------------------------------------------------------------
const M02 = {
  id: 'm02_ash_market',
  act: 1,
  title: 'Ash Market',
  location: 'Qasr Ilan',
  dateline: 'Day 2 — 19:02 local',
  summary: "Qasr Ilan, last light. Meridian's forwarding depot, and the name on the manifest.",
  levelId: 'town',
  timeOfDay: 'dusk',
  weather: 'clear',
  briefing: {
    lines: [
      H("Qasr Ilan. Market town on the old caravan road. For the last two years, Meridian's forwarding depot for the region."),
      H("Anything of theirs that comes off a ship passes through that square on its way to wherever it's needed."),
      O("Including CASSIUS."),
      H("Including CASSIUS. The manifest was countersigned at their freight office. A logistics officer. N. Farouk."),
      O("Do we know who that is?"),
      H("Someone who used to work for Sault. Our information is she was transferred out a week ago. I wouldn't spend time looking for her."),
      H("Meridian holds the market with a vehicle checkpoint and marksmen on the rooftops. A radio mast on the hill ties it all together."),
      O("Take the mast and they're deaf."),
      H("Deaf and frightened. Frightened men make mistakes. Find me where that launcher went."),
      O("Civilians?"),
      H("The market closes at dusk. Anyone still out at that hour knows what town they live in."),
      O("That isn't an answer, sir."),
      H("It's the one I have. I'm sorry. Go in at seven, after their patrol change. Not a minute before."),
    ],
    intel: [
      'Qasr Ilan: market town, pop. ~9,000. Meridian operates a freight office and a vehicle checkpoint at the souk fountain.',
      'Rooftop marksmen observed over the market square, est. four.',
      'Radio mast on the hill relays all Meridian traffic in the valley. A jammer at its base deafens the garrison.',
      "Manifest countersignature: 'N. Farouk', Meridian logistics. Reported transferred. Unconfirmed.",
      'SPARROW overwatches from the cinema roof south of the square.',
    ],
    objectives: [
      'Enter Qasr Ilan through the outskirts',
      'Break the Meridian checkpoint in the market',
      'Jam the radio mast',
      'Find out where CASSIUS went',
    ],
  },
  loadout: { primary: 'smg', secondary: 'pistol', grenades: { frag: 2, flash: 2 } },
  playerStart: 'player_start',
  intro: [
    ...lock('tower_jammer', 'hostage', 'hotel_intel', 'bridge_charge'),
    music('stealth'),
    caption('[Evening call to prayer, far off]'),
    cine(
      K("Sparrow, set on the cinema roof. Wind's dead calm. I have the road in, the market, and a goat."),
      B("Is the goat a threat?"),
      K("He's watching me."),
    ),
    scene([
      shot('flyIn', 'market', 5),
      shot('pan', 'sp_roof_1', 4),
      shot('static', 'outskirts', 4),
      shot('closeup', 'player_start', 3, 35),
    ], [
      actor('enemy', 'sp_roof_1', 'aim'),
      actor('enemy', 'sp_market_1', 'talk'),
      actor('enemy', 'sp_market_2', 'idle'),
      actor('okoro', 'player_start', 'kneel'),
    ]),
    radio(
      O("Lantern, WARDEN. Edge of town. Nineteen-oh-two."),
      H("Good. Their patrol change should be behind you. Gently, Captain."),
      N("Lot of chatter on the mast already. Somebody down there is nervous about something."),
      O("Adair, take us in."),
    ),
  ],
  steps: [
    {
      id: 'outskirts',
      objective: 'Move through the outskirts',
      marker: 'outskirts',
      onStart: [
        wait(4),
        radio(
          B("Smell that? Bread. Somebody in this town is baking bread while we do this."),
          N("Generators on the west side. Two of them. Meridian runs its own power off the grid."),
          O("Of course it does."),
        ),
      ],
      complete: reach('outskirts', 10),
      onComplete: [],
    },
    {
      id: 'picket',
      objective: 'Clear the Meridian picket at the well',
      marker: 'outskirts',
      onStart: [
        spawn('outskirts', 4),
        radio(
          K("Picket at the well. Four. Backs to the road, which is a choice."),
          O("Take them before their next radio check."),
          K("Wind's nil. On your shot, Rook."),
        ),
      ],
      complete: killAll('outskirts'),
      onComplete: [
        radio(
          K("Picket's down. Nobody keyed a mic."),
          O("Into the market."),
        ),
        checkpoint(),
      ],
    },
    {
      id: 'checkpoint',
      objective: 'Break the Meridian checkpoint in the market',
      marker: 'market',
      onStart: [
        spawn('market', 6),
        spawn('roof', 4),
        music('tension'),
        radio(
          K("Checkpoint at the fountain. Two trucks, six men, a great many sandbags."),
          K("And four on the rooftops. North side and east. Marksmen."),
          O("Ground first, Adair. Sparrow, the roofs are yours when you have them."),
          K("Working."),
        ),
        wait(10),
        radio(
          M("Plumb, Datum Market. Something glinting on the cinema roof."),
          M("Plumb copies. Probably a dish."),
          M("Then shoot the dish."),
          K("That's me. Wind's still nil. Going loud."),
        ),
        alert('market'),
        music('combat'),
      ],
      complete: killAll('market'),
      onComplete: [
        radio(
          B("Checkpoint's ours. Anyone want a truck? I want a truck."),
          O("Roofs first, Mule. Then you can have a truck."),
        ),
      ],
    },
    {
      id: 'rooftops',
      objective: 'Silence the rooftop marksmen',
      marker: 'market',
      onStart: [
        alert('roof'),
        radio(
          M("Azimuth, push the flank. Plumb, I want that roof."),
          K("I have angles on two. Wind right, one, off the minaret. The other two are behind the water tanks. Push them out for me, Rook."),
        ),
      ],
      complete: killAll('roof'),
      onComplete: [
        radio(
          K("Roofs are clear."),
          B("Lovely shooting, Sparrow."),
          K("Rook did the hard part."),
        ),
        checkpoint(),
      ],
    },
    {
      id: 'runners',
      objective: 'Optional: Stop the runners before they reach the mast',
      marker: 'radio_tower',
      optional: true,
      onStart: [
        spawn('tower', 2),
        radio(
          K("Two of them breaking north. Up the hill toward the mast."),
          N("If they get on a handset before my jammer's up, I'm jamming a tower that's already said everything."),
        ),
      ],
      complete: any(killAll('tower'), reach('radio_tower', 12)),
      onComplete: [],
    },
    {
      id: 'tower',
      objective: 'Plant the jammer on the radio mast',
      marker: 'radio_tower',
      onStart: [
        enable('tower_jammer'),
        spawn('tower', 5, true),
        radio(
          N("Jammer goes on the junction box at the base of the mast, the side facing town. Once it's on, they're shouting across rooftops and I'm sitting on their net."),
          B("Can you make them all listen to opera?"),
          N("I can make them all listen to you, Mule. That's worse."),
        ),
      ],
      complete: interact('tower_jammer'),
      onComplete: [
        caption('[Radio static swelling, then silence]'),
        radio(
          N("Jammer's up. Their net's mine. Listening."),
          M("Datum, Safehouse. Request Traverse for the package. Datum? Datum, say again."),
          N("Captain. A safehouse one street east of the market. He's asking for transport for a prisoner. Logistics officer. Farouk."),
          B("Transferred out, was it."),
          H("Captain. She isn't your objective."),
          O("She countersigned the manifest, sir. She's the closest thing to an objective in this town."),
          N("He can't raise anyone. No transport. They've decided to do it in the house."),
          O("Adair. Safehouse. Run."),
        ),
        checkpoint(),
      ],
    },
    {
      id: 'safehouse',
      objective: 'Reach the safehouse before they kill the prisoner',
      marker: 'safehouse',
      timeLimit: 150,
      failReason: 'WARDEN was too slow. The guards executed Nadia Farouk, and what she knew died with her.',
      onStart: [
        spawn('safehouse', 4),
        music('action'),
        radio(
          K("Two storeys, blue door, bars on the ground floor. Shadows moving in the upstairs window."),
          N("They're arguing. One of them wants to wait for orders."),
          B("Wait, lads. Wait. Put the kettle on and have a think about it."),
        ),
        wait(30),
        radio(N("He's lost the argument. Faster, Adair.")),
      ],
      complete: all(reach('safehouse', 8), killAll('safehouse')),
      onComplete: [
        radio(O("Rooms are clear. She's in the back. Cut her loose.")),
      ],
    },
    {
      id: 'rescue',
      objective: 'Free the prisoner',
      marker: 'safehouse',
      onStart: [enable('hostage')],
      complete: interact('hostage'),
      onComplete: [
        cine(
          F("You're late. They were meant to drive me to the river at seven. Your jamming saved them the petrol."),
          O("Nadia Farouk."),
          F("For the moment. Who sent you?"),
          O("People who'd like to know where CASSIUS went."),
          F("Your people. I wrote to your people eight months ago. They filed me under unreliable."),
        ),
        scene([
          shot('closeup', 'safehouse', 6, 32),
          shot('static', 'sp_safehouse_1', 5),
          shot('closeup', 'sp_safehouse_2', 4, 35),
          shot('dolly', 'safehouse', 7),
        ], [
          actor('farouk', 'safehouse', 'kneel'),
          actor('okoro', 'sp_safehouse_2', 'talk'),
          actor('enemy', 'sp_safehouse_3', 'dead'),
        ]),
        local(
          F("Eleven days later, I was in that room."),
          O("Where did it go?"),
          F("Saba Fields. The refinery. It needs fuel before the long road."),
          F("And your people already know that."),
          O("What does that mean?"),
          F("It means I'm not saying another word in this street."),
        ),
        radio(
          H("She'll say anything to stay alive, Captain. You know that."),
          O("So would I, sir. Doesn't make it wrong."),
        ),
        giveAmmo(),
        checkpoint(),
      ],
    },
    {
      id: 'hold_safehouse',
      objective: 'Hold the safehouse until Mule brings the truck',
      marker: 'safehouse',
      onStart: [
        wait(20),
        wave('tower', 10, 5),
        music('combat'),
        radio(
          B("Got a truck. Lovely truck. Meridian's. Coming the long way round, the short way's full of people shooting."),
          K("Movement on the hill. They're coming down from the mast. Ten, maybe more."),
        ),
        wait(12),
        explosion('radio_tower', 6),
        shake(0.5),
        radio(
          N("They just put a rocket into their own mast to kill my jammer."),
          N("Honestly? Flattering."),
        ),
        wait(16),
        local(
          F("Give me a weapon."),
          O("Can you use one?"),
          F("I did the paperwork on eleven thousand of them. Some of it rubbed off."),
          O("Stay below the window."),
        ),
      ],
      complete: survive(95),
      onComplete: [
        radio(
          B("I'm outside. Well. Near outside. Plaza's blocked, I'm down by the bridge."),
          O("Bridge it is. Adair, take her arm."),
        ),
        checkpoint(),
      ],
    },
    {
      id: 'extract',
      objective: 'Get Farouk to the truck',
      marker: 'extract',
      onStart: [
        spawn('plaza', 6, true),
        music('action'),
        radio(K("Plaza's crawling. Six at least. Wind's picking up from the river. I'll take what I can, then I'm coming down.")),
        local(F("Left at the bakery. The alley comes out above the bridge.")),
        wait(20),
        radio(
          B("Engine's running, doors are open. Grand. There's also a goat in the back. Not my goat."),
          K("That's a different goat."),
        ),
      ],
      complete: reach('extract', 8),
      onComplete: [
        radio(O("Everyone's in. Drive, Mule.")),
      ],
    },
  ],
  outro: {
    lines: [
      O("Lantern, WARDEN. Clear of Qasr Ilan. One passenger."),
      H("I'd rather you hadn't, Captain. But I understand."),
      F("Your boss sounds like every boss I ever had."),
      B("Handsome and wise?"),
      F("Expensive."),
      N("Saba Fields is two hundred kilometres east. If it's refuelling, it's there a day. Maybe less."),
      O("Then we go before it's less."),
      K("Storm's forecast in the east. Two days out."),
      O("Wonderful."),
    ],
  },
};

// ---------------------------------------------------------------------------
// M03 — Glass Desert
// ---------------------------------------------------------------------------
const M03 = {
  id: 'm03_glass_desert',
  act: 1,
  title: 'Glass Desert',
  location: 'Saba Fields',
  dateline: 'Day 4 — 11:25 local',
  summary: 'Saba Fields, inside a sandstorm. No overwatch, no air. Get into the bunker.',
  levelId: 'refinery',
  timeOfDay: 'day',
  weather: 'sandstorm',
  briefing: {
    lines: [
      H("Saba Fields. A state refinery that hasn't refined anything since Meridian took it over, except for whoever pays the night shift."),
      H("Satellite caught a heavy vehicle on the access road before the cloud came in. So your source's claim isn't nothing."),
      O("Generous of you, sir."),
      H("I'm a generous man. The storm front reaches the site at eleven. Visibility under fifty metres."),
      O("Sparrow will be blind."),
      H("So will they. Go in with the storm, not ahead of it."),
      H("Meridian runs the site from a control bunker on the north side. Fuel records, vehicle movements, all of it. Get inside."),
      O("Refinery bunkers sit on an emergency shutdown system. Anything goes wrong, the blast doors seal."),
      H("Then don't give it a reason to."),
      O("And the thermal mast on the cracking tower? Dust won't stop that."),
      H("No. Sergeant Brennan will think of something."),
      O("He always does. It's usually loud."),
    ],
    intel: [
      'Saba Fields: state refinery held by Meridian "for security reasons" for eighteen months. Operating as their fuel and maintenance stop.',
      'Sandstorm front arrives approx. 11:00. Visibility under 50 m. No overwatch, no air support.',
      'A thermal observation mast on the cracking tower sees through dust. The tower is fed by a live fuel line from the pump station.',
      'Control bunker (north side) holds logs and vehicle records. Emergency shutdown will seal its blast doors.',
      'Source TALLY (Farouk) states CASSIUS stopped here to refuel. Uncorroborated.',
    ],
    objectives: [
      'Take the refinery checkpoint',
      'Plant a charge on the cracking tower',
      'Cut the fuel feed at the pump station',
      'Breach the control bunker',
    ],
  },
  loadout: { primary: 'rifle', secondary: 'pistol', grenades: { frag: 2, flash: 2 } },
  playerStart: 'player_start',
  intro: [
    ...lock('tower_charge', 'pump_valve', 'bunker_door', 'flare'),
    music('tension'),
    caption('[Wind howling, sand hissing on sheet metal]'),
    cine(
      K("Sparrow. I can't see the end of my own rifle. I'm no use to you up here."),
      O("Copy. Stay put. Come down when it lifts."),
      K("Don't do anything interesting without me."),
      B("Can't promise. I'm very interesting."),
    ),
    scene([
      shot('flyIn', 'cracking_tower', 5),
      shot('track', 'pipeline', 4),
      shot('static', 'checkpoint', 4),
      shot('closeup', 'player_start', 3, 35),
    ], [
      actor('enemy', 'sp_checkpoint_1', 'idle'),
      actor('enemy', 'sp_checkpoint_2', 'talk'),
      actor('okoro', 'player_start', 'kneel'),
    ]),
    radio(
      N("Comms are going to be rough in this, it's static off the sand. If I sound like a kettle, I'm still talking."),
      O("Lantern, WARDEN. In the storm. Moving."),
      H("Good luck, Captain."),
    ),
  ],
  steps: [
    {
      id: 'approach',
      objective: 'Reach the refinery checkpoint',
      marker: 'checkpoint',
      onStart: [
        wait(4),
        radio(
          B("Sand in my teeth. Sand in my ears. Sand in places sand has no business."),
          O("Stay on Adair's back, Mule. You lose sight of him, you stop."),
          N("GPS is drifting. Fifteen metres and climbing. Walk the fence, not the map."),
        ),
      ],
      complete: reach('checkpoint', 10),
      onComplete: [],
    },
    {
      id: 'checkpoint',
      objective: 'Take the checkpoint',
      marker: 'checkpoint',
      onStart: [
        spawn('checkpoint', 5),
        radio(
          O("Gatehouse. Five, maybe more, all huddled out of the wind."),
          B("Can't blame them."),
          O("You can shoot them, though."),
        ),
      ],
      complete: killAll('checkpoint'),
      onComplete: [
        radio(O("Checkpoint's clear. Pipe rack runs north. Follow it.")),
        checkpoint(),
      ],
    },
    {
      id: 'pipeline',
      objective: 'Follow the pipeline north',
      marker: 'pipeline',
      onStart: [
        spawn('pipeline', 6),
        radio(
          N("Those pipes are live. Feed line from the pump station to the tower. I can feel it humming through my boots."),
          B("Nobody shoot the pipes. I'm saying it now so nobody can say I didn't."),
        ),
        wait(15),
        radio(
          N("Their traffic's heavier than a fuel stop needs. Somebody keeps asking for 'the guest's' departure time."),
          O("Who's answering?"),
          N("Nobody. Whoever the guest is, they've already gone."),
        ),
      ],
      complete: reach('pipeline', 10),
      onComplete: [],
    },
    {
      id: 'pipe_patrol',
      objective: 'Optional: Clear the pipe rack patrol',
      marker: 'pipeline',
      optional: true,
      onStart: [
        radio(O("Patrol working the rack. Clear them or slip past. Your call, Adair.")),
      ],
      complete: any(killAll('pipeline'), reach('cracking_tower', 12)),
      onComplete: [],
    },
    {
      id: 'tower',
      objective: 'Plant a charge on the cracking tower',
      marker: 'cracking_tower',
      onStart: [
        enable('tower_charge'),
        spawn('tower', 6, true),
        music('combat'),
        radio(
          M("Datum Saba, Plumb. Mast shows warm bodies at the foot of the tower."),
          M("Dogs. The wild ones come in with the storm."),
          M("Dogs don't walk in a line."),
          N("Thermal mast just slewed. It's tracking. It's tracking you, Adair."),
          O("That's our cue. Mule, the tower."),
          B("Charge goes on the skirt flange at the base of the column. Rook, you're closer. Set it and walk away."),
          B("And I mean set it. Do not light it. That feed line's full. We blow it now, the whole field goes up and takes us with it."),
        ),
      ],
      complete: interact('tower_charge'),
      onComplete: [
        radio(
          B("Charge is set. Safe. Mostly safe."),
          O("Pump station. Cut the feed."),
        ),
        checkpoint(),
      ],
    },
    {
      id: 'pump',
      objective: 'Cut the fuel feed at the pump station',
      marker: 'pump_station',
      onStart: [
        enable('pump_valve'),
        spawn('pump', 6, true),
        radio(
          N("Pump house is past the tower. Big red wheel on the main manifold. Clockwise to close. You'd be amazed how many people get that wrong."),
          B("Righty tighty."),
          N("Thank you, Mule."),
        ),
      ],
      complete: interact('pump_valve'),
      onComplete: [
        caption('[Pipes groaning as the pressure falls]'),
        radio(
          N("Feed's closed. Pressure's dropping. Slowly. It's a lot of pipe."),
          B("How slowly?"),
          N("Sixty seconds before I'd let you light anything."),
        ),
      ],
    },
    {
      id: 'bleed',
      objective: 'Hold the pump station while the line bleeds down',
      marker: 'pump_station',
      onStart: [
        wave('pipeline', 10, 5),
        music('combat'),
        radio(O("They're coming back down the rack. We hold here.")),
        wait(20),
        radio(
          N("Forty percent. Thirty-eight."),
          B("Is that good?"),
          N("It's numbers going the right way, Mule."),
        ),
        wait(20),
        radio(N("Fifteen. Twelve. Close enough.")),
      ],
      complete: survive(60),
      onComplete: [
        radio(B("Fire in the hole. And I do mean a big hole.")),
        wait(2),
        explosion('cracking_tower', 12),
        shake(1),
        caption('[The tower groaning, then falling]'),
        wait(3),
        explosion('pipeline', 6),
        shake(0.4),
        radio(
          B("Ha! Did you see that? Course you didn't, nobody can see a thing. It was magnificent."),
          N("Thermal mast is gone. They're as blind as we are."),
        ),
        checkpoint(),
      ],
    },
    {
      id: 'bunker',
      objective: 'Breach the control bunker before it seals',
      marker: 'control_bunker',
      timeLimit: 180,
      failReason: 'The emergency shutdown sealed the control bunker. The logs were lost behind a metre of steel.',
      onStart: [
        enable('bunker_door'),
        spawn('bunker', 3, true),
        music('action'),
        radio(
          N("Oh, that's bad. The tower coming down tripped the emergency shutdown. The bunker goes to lockdown in three minutes."),
          O("Can you stop it?"),
          N("From out here? No. From the door panel, I can hold it open. Get me to the door panel."),
          O("Adair. Door. Now."),
        ),
        wait(40),
        radio(N("Shutdown's at stage two. The doors are pressurising. I can hear them from here.")),
      ],
      complete: interact('bunker_door'),
      onComplete: [
        caption('[Blast door seals hissing, then stopping]'),
        radio(N("Held it. Door's ours. And they know we're coming in.")),
      ],
    },
    {
      id: 'bunker_clear',
      objective: 'Clear the control bunker',
      marker: 'control_bunker',
      onStart: [
        spawn('bunker', 6, true),
        radio(O("Flash first. Then us.")),
      ],
      complete: killAll('bunker'),
      onComplete: [
        radio(O("Clear. Wire, you're up.")),
        checkpoint(),
      ],
    },
    {
      id: 'logs',
      objective: 'Cover Wire while she reads the logs',
      marker: 'control_bunker',
      onStart: [
        music('somber'),
        radio(
          N("Fuel log. One heavy vehicle, eleven hundred litres of diesel. Refuelled at zero-three-forty. Departed north at zero-four-fifteen."),
          B("Zero-four-fifteen."),
          N("Seven hours before we walked in. We were sitting in the truck, waiting for the storm."),
          O("North to where?"),
          N("The route file's on an encrypted partition. On this hardware, hours. Dusk, maybe."),
          O("Then we're here until dusk."),
        ),
        cine(
          N("Captain. One more thing. Their uplink authenticates with a sixteen-character string. Same format as our handler channel."),
          N("It isn't an old one. It's the current LANTERN code."),
          B("Could be stolen. They steal everything else."),
          N("Could be. It's just not the kind of thing you can steal from more than one place."),
        ),
        scene([
          shot('closeup', 'control_bunker', 6, 30),
          shot('static', 'sp_bunker_1', 5),
          shot('closeup', 'sp_bunker_2', 4, 35),
          shot('dolly', 'control_bunker', 7),
        ], [
          actor('nakamura', 'control_bunker', 'idle'),
          actor('okoro', 'sp_bunker_1', 'idle'),
          actor('brennan', 'sp_bunker_2', 'idle'),
          actor('enemy', 'sp_bunker_3', 'dead'),
        ]),
        radio(
          O("Lantern, WARDEN. Bunker's ours. CASSIUS refuelled and left north at zero-four-fifteen."),
          O("Separately. Wire has your current authentication string in Meridian traffic."),
          H("Noted. Almost certainly a spoof. Stay on the launcher."),
          H("Zero-four-fifteen. We keep just missing it, don't we. I'm sorry, Captain."),
          O("Wilco."),
          N("Almost certainly."),
          O("Wire."),
          K("Wind's dropping. Sparrow's coming down to you."),
        ),
      ],
      complete: all({ type: 'timer', seconds: 60 }, { type: 'dialogueDone' }),
      onComplete: [],
    },
  ],
  outro: {
    lines: [
      H("Good work in difficult conditions."),
      O("We got a fuel log, sir. Not a launcher."),
      H("The log is how we get the launcher. Patience, Captain."),
      B("Patience. He keeps saying patience. We've had a great deal of patience. I'd like a launcher."),
      N("Partition's at nine percent."),
      K("Storm's gone east. I have the south road again."),
      O("Rest in shifts. Mule and Wire in the bunker. Adair and I take the gate."),
    ],
  },
};

// ---------------------------------------------------------------------------
// M04 — Sandglass
// ---------------------------------------------------------------------------
const M04 = {
  id: 'm04_sandglass',
  act: 1,
  title: 'Sandglass',
  location: 'Saba Fields',
  dateline: 'Day 4 — 18:05 local',
  summary: 'Saba Fields, dusk. Hold the bunker until the data is yours, then get to Gull.',
  levelId: 'refinery',
  timeOfDay: 'dusk',
  weather: 'clear',
  briefing: {
    lines: [
      H("Status, Captain."),
      O("Wire says forty minutes on the partition. Sparrow's up the flare stack. Brennan is asleep on a crate of grenades."),
      H("Then I have news you won't like. Meridian has a relief column on the south road. Three vehicles, possibly four."),
      O("When?"),
      H("The satellite pass was an hour ago. I've only just been handed it."),
      O("An hour."),
      H("Bureaucracy, Captain. I'm sorry. Hold the bunker until you have the data."),
      O("And then?"),
      H("Gull is your ride. Helipad on the north side. I'll have him on station when you're ready."),
      O("We'll want him early, sir."),
      H("He'll be there when you need him."),
    ],
    intel: [
      'Meridian relief column (TRAVERSE) on the south road: 3-4 vehicles, est. 20+ contractors, mortar possible.',
      'Storm has cleared. SPARROW back on overwatch from the flare stack.',
      'Data pull: approx. 40 minutes remaining on the CASSIUS route partition.',
      'Exfil: GULL to the north helipad. Mark the LZ with a flare. Gull will not land on an unmarked pad.',
    ],
    objectives: [
      'Fall back to the control bunker',
      'Hold the bunker until Wire has the data',
      'Fight through to the helipad',
      'Mark the LZ and hold for Gull',
    ],
  },
  loadout: { primary: 'lmg', secondary: 'pistol', grenades: { frag: 3, flash: 1 } },
  playerStart: 'player_start',
  intro: [
    ...lock('tower_charge', 'pump_valve', 'bunker_door', 'flare'),
    music('tension'),
    caption('[Wind settling. Metal ticking as it cools]'),
    cine(
      K("Sparrow, set on the flare stack. Wind's westerly, six knots, dropping with the sun. You can see the whole field from up here."),
      B("I'm awake. I was resting my eyes on a crate of grenades. It's a soldier's privilege."),
      N("Thirty-eight minutes. Please don't touch anything, Mule."),
    ),
    scene([
      shot('flyIn', 'cracking_tower', 5),
      shot('static', 'control_bunker', 5),
      shot('track', 'checkpoint', 4),
      shot('closeup', 'player_start', 3, 35),
    ], [
      actor('brennan', 'control_bunker', 'kneel'),
      actor('nakamura', 'sp_bunker_1', 'idle'),
      actor('okoro', 'checkpoint', 'idle'),
    ]),
    radio(O("Adair, walk the gate with me. Eyes south.")),
  ],
  steps: [
    {
      id: 'picket',
      objective: 'Walk the picket at the south gate',
      marker: 'checkpoint',
      onStart: [
        wait(5),
        radio(O("Funny thing about deserts. Same view all day and you still miss what's on it.")),
        wait(5),
        radio(
          M("Datum Saba, Traverse. Ten minutes. Confirm the gate is yours."),
          M("Datum Saba, Traverse. Say again."),
          N("They're calling the bunker. The bunker isn't answering. I unplugged it."),
          K("Dust on the south road. Three vehicles. Running without lights."),
          O("That's the column."),
          K("Lead truck has a gun on the back. They're spreading out short of the gate. They know someone's here."),
        ),
      ],
      complete: reach('checkpoint', 10),
      onComplete: [],
    },
    {
      id: 'convoy',
      objective: 'Break the lead element',
      marker: 'checkpoint',
      onStart: [
        spawn('checkpoint', 5, true),
        music('combat'),
        radio(
          O("Contact south. Mule, wake up properly."),
          B("I'm up! I'm up. What did I miss?"),
          K("Wind left, three. Gunner's mine."),
        ),
      ],
      complete: killAll('checkpoint'),
      onComplete: [
        radio(
          K("Lead truck's dead. The other two stopped at the bend. They're dismounting. A lot of them."),
          O("We're not holding a gate with two rifles. Back to the bunker."),
        ),
        checkpoint(),
      ],
    },
    {
      id: 'fallback',
      objective: 'Fall back through the tower wreck',
      marker: 'cracking_tower',
      onStart: [
        spawn('pipeline', 6, true),
        music('action'),
        radio(
          K("Flankers on the pipe rack. They're trying to beat you to the bunker."),
          O("Adair, lead us back through the tower wreck. Mule, the door."),
          B("Door's open. Bring friends. Or don't. Bring yourselves."),
        ),
        wait(15),
        explosion('checkpoint', 6),
        shake(0.5),
        radio(K("Mortar. They've got a tube on the road. They're walking it in behind you. Keep moving.")),
      ],
      complete: reach('cracking_tower', 12),
      onComplete: [],
    },
    {
      id: 'flank',
      objective: 'Optional: Hit the gun team at the pump house',
      marker: 'pump_station',
      optional: true,
      onStart: [
        spawn('pump', 4, true),
        explosion('pipeline', 5),
        shake(0.4),
        radio(
          K("Four setting up a gun at the pump house. They'll have the bunker door in their arc."),
          O("Clear them if you can, Adair. Mule will thank you."),
          B("I'll thank you very loudly."),
        ),
      ],
      complete: any(killAll('pump'), reach('control_bunker', 8)),
      onComplete: [],
    },
    {
      id: 'bunker',
      objective: 'Get inside the control bunker',
      marker: 'control_bunker',
      onStart: [
        radio(B("I see you. I see you. Come on, Rook, come on.")),
      ],
      complete: reach('control_bunker', 6),
      onComplete: [
        local(
          B("In! Everyone's in. Shut the... no, leave it. I like to see them coming."),
          B("Ammo crate by the door. Help yourselves. It was my pillow."),
        ),
        giveAmmo(),
        checkpoint(),
      ],
    },
    {
      id: 'hold',
      objective: 'Hold the bunker until Wire has the data',
      marker: 'control_bunker',
      onStart: [
        wave('pump', 10, 7),
        wave('tower', 8, 9),
        music('combat'),
        radio(
          N("Twenty-two minutes. Sorry. Twenty-one."),
          O("Make it faster."),
          N("Faster isn't a setting!"),
        ),
        wait(10),
        radio(M("Azimuth, Datum Saba. Bunker door is open. Push it.")),
        wait(10),
        local(
          B("Ow. Ow. That's... I'm hit."),
          O("Where?"),
          B("Shoulder. I'm fine. It went in one side and I'm pretty sure it came out the other. That's two holes. Brilliant."),
          O("Pressure on it. Keep shooting."),
          B("I can do one of those."),
        ),
        wait(12),
        explosion('pump_station', 6),
        shake(0.6),
        radio(K("RPG team on the pump house roof. Wind left, two. One down. The other's moving.")),
        wait(12),
        cine(
          S("Captain Okoro. This is an open channel. Forgive the intrusion."),
          S("You're late again, Captain Okoro."),
          B("Who the hell is that?"),
          S("Viktor Sault. Sergeant Brennan, keep the pressure on that shoulder. The left one, I believe."),
          O("All WARDEN callsigns, stay off this channel."),
          S("You'll find nothing in those files that helps you. But by all means. Finish reading."),
        ),
        scene([
          shot('closeup', 'control_bunker', 5, 32),
          shot('static', 'sp_pump_1', 5),
          shot('closeup', 'sp_bunker_1', 5, 35),
          shot('dolly', 'control_bunker', 6),
          shot('closeup', 'control_bunker', 4, 30),
        ], [
          actor('okoro', 'control_bunker', 'talk'),
          actor('brennan', 'sp_bunker_1', 'kneel'),
          actor('nakamura', 'sp_bunker_2', 'kneel'),
          actor('enemy', 'sp_pump_1', 'aim'),
          actor('enemy', 'sp_pump_2', 'aim'),
        ]),
        wait(6),
        radio(
          N("He knows our names. How does he know our names?"),
          O("Later, Wire. Read faster."),
        ),
      ],
      complete: survive(120),
      onComplete: [
        radio(
          N("Got it. Got it! Route file. CASSIUS went north. Kharzan Pass."),
          N("There's an old radar station at the top of the pass. They want it for a firing solution."),
          O("Lantern, WARDEN. Data's ours. Kharzan Pass. We're leaving."),
          H("Well done, Captain. Gull is three minutes out."),
        ),
        checkpoint(),
      ],
    },
    {
      id: 'helipad',
      objective: 'Fight through to the helipad',
      marker: 'helipad',
      timeLimit: 180,
      failReason: "Gull couldn't hold over a hot LZ. WARDEN was left on the ground.",
      onStart: [
        spawn('helipad', 6, true),
        music('action'),
        radio(
          R("Gull is three out. I won't loiter."),
          B("I can walk. I can walk. Somebody take the grenades, I can't throw left-handed."),
          K("Six on the pad. Wind's calm. Sparrow's working."),
        ),
      ],
      complete: reach('helipad', 10),
      onComplete: [],
    },
    {
      id: 'flare',
      objective: 'Pop the flare to mark the LZ',
      marker: 'helipad',
      onStart: [
        enable('flare'),
        radio(R("Mark the pad. I don't land on a guess.")),
      ],
      complete: interact('flare'),
      onComplete: [
        caption('[Flare hissing]'),
        radio(
          R("Red flare. Seen."),
          R("Hot pad. I need it cleaner than that."),
        ),
      ],
    },
    {
      id: 'lz',
      objective: 'Defend the LZ until Gull arrives',
      marker: 'helipad',
      onStart: [
        wave('helipad', 14, 5),
        music('combat'),
        radio(O("Ring around the pad. Nobody gets close enough to touch him.")),
        wait(24),
        radio(
          R("Sixty seconds."),
          B("He says that like it's a short amount of time."),
        ),
        wait(18),
        radio(
          K("Sparrow's coming down off the stack. Don't leave without me."),
          O("Never have."),
        ),
        wait(14),
        radio(R("Thirty. Setting down on the road north of the pad. I don't land in gunfire. I land near it.")),
      ],
      complete: survive(90),
      onComplete: [
        caption('[Rotor wash, close]'),
        radio(R("Wheels down. Get in.")),
        checkpoint(),
      ],
    },
    {
      id: 'extract',
      objective: "Board Gull's helicopter",
      marker: 'extract',
      onStart: [
        music('action'),
        local(
          O("Go, go. Mule first."),
          B("Women and the wounded. That's me. I'm the wounded."),
        ),
      ],
      complete: reach('extract', 8),
      onComplete: [
        radio(R("All aboard. Lifting.")),
        music('somber'),
      ],
    },
  ],
  outro: {
    lines: [
      R("Clear of the field. Nobody following."),
      H("Kharzan Pass. Good, Captain. Very good. We'll be ahead of it this time."),
      O("Sir. Sault was on our channel. He used our names."),
      H("Meridian has bought a great many things over the years. Our personnel files may be among them. I'll look into it. I'm sorry."),
      B("He knew which shoulder."),
      N("He knew we'd be late."),
      O("Wire."),
      N("Squad net. I know."),
      B("Gull, you all right up there? That pad was on fire."),
      R("Bit of a crosswind."),
      K("Get some sleep, Mule. You're bleeding on my rifle."),
    ],
  },
};

export const ACT1 = [M01, M02, M03, M04];
