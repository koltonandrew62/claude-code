// BLACK MERIDIAN — Act II: The Pass (M05-M08).
// Owned by the Act II writer (ST2). Canon: docs/STORY_OUTLINE.md, docs/STORY_BIBLE.md.
// Voice: docs/STYLE_GUIDE.md. Schema: docs/CONTRACTS.md §Campaign.
//
// Act II arc: WARDEN climbs into the Kharzan Pass, loses Kade on the cable car, walks into
// Hale's ambush at Varna-Kel, and ends the act disavowed in a burning Qasr Ilan.
// Hale's tells, in order: wants the raw take and the beacons on (M05); wants the exact breach
// minute, which turns up pencilled on Sault's board (M06); single-source "fresh intel" with a
// blank Annex B, ambush tasked before WARDEN was briefed (M07); the ledger on his own fund and
// a burn notice routed to his office only (M08).
// Kade calls the wind before every shot. His last transmission (M06) is a wind call.
// Brennan says nothing from Kade's death until the first firefight of M07.

// ---------------------------------------------------------------------------------------------
// Authoring helpers. Pure data builders; every call returns a fresh object.
const lines = (...pairs) => pairs.map(([speaker, text]) => ({ speaker, text }));
const radio = (...pairs) => ({ type: 'dialogue', channel: 'radio', lines: lines(...pairs) });
const local = (...pairs) => ({ type: 'dialogue', channel: 'local', lines: lines(...pairs) });
const wait = (seconds) => ({ type: 'wait', seconds });
const music = (mood) => ({ type: 'music', mood });
const caption = (text) => ({ type: 'caption', text });
const checkpoint = () => ({ type: 'checkpoint' });
const giveAmmo = () => ({ type: 'giveAmmo' });
const shake = (amount) => ({ type: 'shake', amount });
const explosion = (marker, radius) => ({ type: 'explosion', marker, radius });
// Multi-shot cinematic (M3 format). Top-level shot/marker/duration mirror the first shot and
// the total running time, so a single-shot player still gets a sensible camera move.
const shot = (type, marker, duration, fov) =>
  (fov ? { shot: type, marker, duration, fov } : { shot: type, marker, duration });
const actor = (character, marker, pose = 'idle') => ({ character, marker, pose });
const scene = (shots, actors = []) => ({
  type: 'cinematic',
  shot: shots[0].shot,
  marker: shots[0].marker,
  duration: shots.reduce((t, s) => t + s.duration, 0),
  shots,
  actors,
});
// Lines that play over a scene without blocking it.
const cine = (...pairs) => ({ type: 'dialogue', channel: 'cinematic', wait: false, lines: lines(...pairs) });
const enable = (id, enabled = true) => ({ type: 'enableInteract', id, enabled });
const alert = (group) => ({ type: 'alert', group });
const spawn = (group, count, opts = {}) => ({ type: 'spawn', group, count, alert: false, ...opts });
const wave = (group, count, interval) => ({ type: 'wave', group, count, interval });

const reach = (marker, radius = 4) => ({ type: 'reachMarker', marker, radius });
const interact = (id) => ({ type: 'interact', id });
const killAll = (group) => ({ type: 'killAll', group });
const killCount = (count, group) => ({ type: 'killCount', count, group });
const timer = (seconds) => ({ type: 'timer', seconds });
const survive = (seconds) => ({ type: 'survive', seconds });
const all = (...of) => ({ type: 'all', of });
const any = (...of) => ({ type: 'any', of });
const dialogueDone = () => ({ type: 'dialogueDone' });
// A scripted beat with no player agency: ends once its dialogue has played (never before
// `min` seconds), or after `max` seconds if dialogue completion cannot be reported.
const beatDone = (min, max) => any(all(dialogueDone(), timer(min)), timer(max));

// =============================================================================================
// M05 — WHITE STATIC
// =============================================================================================
const M05 = {
  id: 'm05_white_static',
  act: 2,
  title: 'White Static',
  location: 'Kharzan Pass, eastern ridge',
  dateline: 'Day 6 — 09:40 local',
  levelId: 'mountain',
  timeOfDay: 'day',
  weather: 'snow',
  briefing: {
    lines: lines(
      ['hale', "Captain. Your take from Saba Fields holds up. CASSIUS went north, into the Kharzan Pass."],
      ['okoro', "How far behind are we?"],
      ['hale', "A day and a half. Close. Closer than you've been."],
      ['hale', "There's an old early-warning radar on the eastern ridge. Meridian has it running again. With its tracking data, a launcher crew can hit something it will never see."],
      ['okoro', "So we switch it off."],
      ['hale', "You make it lie. A dead radar gets noticed. A confused one gets blamed on the weather."],
      ['okoro', "Then the comms array above it. Nakamura has something for their relay."],
      ['hale', "I've read the corporal's proposal. Route everything it hears straight to Lantern. Raw. Unfiltered."],
      ['okoro', "She'll want to read it first."],
      ['hale', "She can read it after me. I'm sorry, that isn't a comment on the corporal. It's chain of custody."],
      ['hale', "And keep your beacons on up there. I like to see you on the board."],
      ['okoro', "Copy. Kade and Adair take the ridge. The rest of us come up the service road."],
      ['hale', "The weather closes the pass by mid-afternoon. Don't be on it when it does. Lantern out."],
    ),
    intel: [
      'Kharzan radar: Cold War early-warning site on the eastern ridge, brought back online by Meridian within the last ten days.',
      'A radar track gives CASSIUS a firing solution far past line of sight. Spoof it. A destroyed radar tells them we were here.',
      "Comms array sits above the station. Wire's worm needs a clean upload and two minutes on the relay before it can survive a reset.",
      'Ridge pickets work in pairs. Expect at least one marksman on the station.',
      'Heavy snow from early afternoon. Once cloud sits on the saddle, Gull cannot lift you out.',
    ],
    objectives: [
      'Clear the ridge pickets with Sparrow',
      'Spoof the radar before its next sweep',
      "Upload Wire's worm at the comms array",
      'Hold the array while the worm takes',
      'Reach the extraction point before the weather closes',
    ],
  },
  loadout: { primary: 'sniper', secondary: 'smg', grenades: { frag: 2, flash: 1 } },
  playerStart: 'player_start',
  intro: [
    enable('bunker_charge', false),
    enable('cable_car_lever', false),
    music('stealth'),
    scene(
      [shot('flyIn', 'ridge', 6), shot('track', 'radar_station', 5), shot('closeup', 'ridge', 6, 38)],
      [actor('kade', 'ridge', 'kneel'), actor('adair', 'sp_ridge_1', 'kneel'), actor('okoro', 'player_start', 'idle')],
    ),
    cine(
      ['rhee', "Warden, Gull. You're off. I'll hold south of the saddle until the cloud comes down. Then I'm gone."],
      ['okoro', "Copy, Gull."],
      ['okoro', "Warden-1 to all. Beacons on, radios low. Sparrow, Adair, take the high line."],
      ['kade', "Moving."],
    ),
    wait(17),
    radio(
      ['brennan', "Snow's over the top of my boots. Lovely. New record, eleven seconds."],
      ['nakamura', "You wore desert boots up a mountain, Mule."],
      ['brennan', "They're lucky boots."],
      ['nakamura', "Lucky for who?"],
      ['okoro', "Radios low means you as well."],
    ),
  ],
  steps: [
    {
      id: 'm05_ridge_climb',
      objective: 'Climb to the ridge with Sparrow',
      marker: 'ridge',
      onStart: [
        spawn('ridge', 4),
        local(['kade', "Stay under the crest, Rook. Anything on the skyline is a target. And slow down. Fresh snow squeaks."]),
      ],
      complete: reach('ridge', 10),
      onComplete: [
        local(['kade', "Here. Get down next to me."]),
        caption('[Kade presses a hand warmer into your glove]'),
        local(['kade', "Trigger hand. Keep it in there till you need it."]),
      ],
    },
    {
      id: 'm05_ridge_pickets',
      objective: 'Clear the ridge pickets',
      marker: 'ridge',
      onStart: [
        local(
          ['kade', "Four. Two pairs. Left pair by the cairn, right pair on the fuel drums."],
          ['kade', "Tall one on the right has the radio. He goes first, or they all know about us."],
          ['kade', "Wind's left to right, one. Hold a touch into it."],
          ['kade', "Your shot. I'll follow you."],
        ),
      ],
      complete: killAll('ridge'),
      onComplete: [
        local(
          ['kade', "Clean."],
          ['kade', "You breathe out before you fire. Most people forget."],
        ),
        radio(
          ['okoro', "Sparrow, Warden-1. Ridge?"],
          ['kade', "Ridge is ours. Station's in view."],
        ),
        checkpoint(),
      ],
    },
    {
      id: 'm05_overwatch',
      objective: "Cover Okoro's team into the radar station",
      marker: 'radar_station',
      onStart: [
        spawn('radar', 6),
        music('tension'),
        radio(
          ['okoro', "Warden-1 at the fence line. Sparrow, what have we got?"],
          ['kade', "Six. Two on the dish platform. Three in the yard. One in the hut with the heater on."],
          ['okoro', "Can you thin the yard?"],
          ['kade', "Adair has the yard. I'll take the platform."],
          ['okoro', "Your first shot opens it. We move on it."],
        ),
        local(['kade', "Yard's yours. Far left first. He keeps looking up here."]),
        wait(5),
        radio(['kade', "Wind left, one. Taking the platform."]),
        caption('[A suppressed shot cracks off the ridge]'),
        alert('radar'),
      ],
      complete: killCount(3, 'radar'),
      onComplete: [
        radio(
          ['okoro', "Mule, Wire. Through the fence."],
          ['brennan', "Through the fence. Grand. I love a fence."],
        ),
      ],
    },
    {
      id: 'm05_radar_station',
      objective: 'Clear the radar station',
      marker: 'radar_station',
      onStart: [
        local(['kade', "Go on down. I'll walk you in from here. Stay off the open ground by the dish."]),
      ],
      complete: all(killAll('radar'), reach('radar_station', 10)),
      onComplete: [
        radio(['kade', "Station's clear. Rook's at the ops hut."]),
        checkpoint(),
        giveAmmo(),
      ],
    },
    {
      id: 'm05_radar_spoof',
      objective: 'Spoof the radar before its next sweep',
      marker: 'radar_station',
      timeLimit: 90,
      failReason: 'The radar finished its sweep. Meridian has a clean track of the pass.',
      onStart: [
        radio(
          ['nakamura', "Adair, ops hut, the console with the round screen. It's spinning up for a sweep. Ninety seconds, about."],
          ['nakamura', "Plug in and I'll do the rest. Don't press anything red. I don't care how red it is."],
        ),
      ],
      complete: interact('radar_override'),
      onComplete: [
        radio(
          ['nakamura', "In. I'm feeding it weather. As far as it knows, the whole pass is one long snow squall."],
          ['nakamura', "It'll keep sweeping and keep seeing nothing, and they'll blame the antenna."],
          ['okoro', "Don't get smug."],
          ['nakamura', "Bit late for that."],
        ),
        checkpoint(),
      ],
    },
    {
      id: 'm05_bunker_scout',
      objective: 'Optional: get eyes on the bunker door',
      marker: 'bunker_entrance',
      optional: true,
      onStart: [
        radio(['kade', "Rook, Sparrow. Blast door cut into the north face, past the station. If you go by it, have a look."]),
      ],
      complete: any(reach('bunker_entrance', 10), reach('barracks', 14)),
      onComplete: [
        radio(
          ['kade', "I've got it in the scope now. Lit keypad. Two cameras. Fresh tyre ruts going in."],
          ['kade', "Something heavy lives in there."],
          ['okoro', "Noted. Not today."],
        ),
      ],
    },
    {
      id: 'm05_array_climb',
      objective: 'Climb to the comms array',
      marker: 'comms_array',
      onStart: [
        spawn('barracks', 4),
        radio(
          ['okoro', "Barracks between us and the array. Day shift, mostly asleep. Let them sleep."],
          ['brennan', "Every fibre of me wants to wake them up."],
          ['okoro', "Every fibre of you wants breakfast."],
        ),
        wait(22),
        radio(
          ['kade', "Snow eats sound. Up here you can hear a man breathing at three hundred metres."],
          ['brennan', "Sparrow, are you being poetic on the net?"],
          ['kade', "It's a closed net."],
          ['brennan', "Still."],
        ),
      ],
      complete: reach('comms_array', 16),
      onComplete: [checkpoint()],
    },
    {
      id: 'm05_array_clear',
      objective: 'Clear the comms array',
      marker: 'comms_array',
      onStart: [
        music('combat'),
        spawn('comms', 6, { alert: true }),
        radio(
          ['kade', "Six at the array, and they're awake. Somebody in the barracks rolled over."],
          ['okoro', "Mule, Wire, left side. Adair, right, with Sparrow."],
        ),
      ],
      complete: killAll('comms'),
      onComplete: [
        radio(['okoro', "Array's clear. Wire, you're up."]),
        checkpoint(),
      ],
    },
    {
      id: 'm05_worm_upload',
      objective: "Upload Wire's worm to the relay",
      marker: 'comms_array',
      onStart: [
        radio(
          ['nakamura', "Relay cabinet's at the foot of the main mast. I need it open and a minute of nobody shooting at it."],
          ['nakamura', "The cabinet, Adair. Not the mast. The mast is just a mast."],
        ),
      ],
      complete: interact('comms_upload'),
      onComplete: [
        radio(
          ['nakamura', "It's in. It's learning their handshake. Two minutes and it can stand on its own."],
          ['nakamura', "If they pull the power before then, it dies, and I write it again in a hotel room."],
        ),
      ],
    },
    {
      id: 'm05_array_hold',
      objective: 'Hold the array while the worm takes',
      marker: 'comms_array',
      onStart: [
        music('action'),
        wave('barracks', 6, 8),
        wave('comms', 6, 10),
        radio(['kade', "Barracks are up. Eight, ten, coming up the switchback."]),
        wait(14),
        radio(
          ['brennan', "I've got the switchback rigged. Say the word."],
          ['okoro', "Word."],
        ),
        explosion('barracks', 8),
        shake(0.5),
        caption('[Explosion on the switchback. Rock and snow come down with it.]'),
        wait(8),
        radio(
          ['nakamura', "First traffic. Putting it on your net."],
          ['meridian_radio', "Datum to all Plumb posts. The package stays under cover until the summit window. Nobody moves it early."],
          ['meridian_radio', "Plumb Three, Datum. Paperwork for the pass came through early again. Same as Varna-Kel."],
        ),
        wait(12),
        radio(
          ['meridian_radio', "Datum, the buyer at home wants confirmation before he releases the last payment."],
          ['meridian_radio', "Then tell him the pass is clean. Tell him Warden is still a day behind."],
          ['nakamura', "'A buyer at home.' Ma'am. Whose home?"],
          ['okoro', "Could be anyone's home."],
          ['nakamura', "And how do they know we're a day behind? We only found that out this morning."],
          ['okoro', "Later, Wire."],
        ),
        wait(8),
        local(['kade', "Rook. You're firing on the in-breath. Breathe out, then shoot. Wind's dropped. Hold dead on."]),
        wait(10),
        radio(
          ['sault', "All Meridian stations. Change to the second book. Warden is on this net."],
          ['sault', "Good morning, Corporal Nakamura. That's a clever piece of work. Please don't take this personally."],
          ['nakamura', "He knows my name. Why does he know my name?"],
          ['brennan', "Everybody knows your name, Wire. You never stop saying things."],
        ),
      ],
      complete: survive(110),
      onComplete: [
        scene(
          [shot('dolly', 'comms_array', 5), shot('closeup', 'comms_array', 5, 35), shot('orbit', 'comms_array', 5)],
          [actor('nakamura', 'comms_array', 'kneel'), actor('okoro', 'sp_comms_1', 'idle'),
            actor('brennan', 'sp_comms_2', 'aim'), actor('kade', 'sp_comms_3', 'aim')],
        ),
        cine(
          ['nakamura', "Worm's standing. They changed books, but it lives in the relay now."],
          ['meridian_radio', "Datum, all Plumb posts. Second book. Second book."],
          ['nakamura', "Change all the books you like. I'm in the building."],
          ['okoro', "Pack it up. We're leaving."],
        ),
        wait(15),
        checkpoint(),
        giveAmmo(),
      ],
    },
    {
      id: 'm05_extract',
      objective: 'Reach the extraction point before the cloud closes',
      marker: 'extract',
      timeLimit: 180,
      failReason: "The cloud came down on the saddle. Gull couldn't reach you.",
      onStart: [
        spawn('cablecar', 4, { alert: true }),
        radio(['rhee', "Warden, Gull. Cloud's on the saddle in three minutes. After that I can't see the mountain."]),
        wait(5),
        radio(
          ['hale', "Warden-1, Lantern. The take is coming through. Nicely done up there."],
          ['nakamura', "Sir, the 'buyer at home' traffic. I'd like to pull that thread myself."],
          ['hale', "Meridian men call a lot of places home, Corporal. A bar. A girlfriend. A bank somewhere warm."],
          ['hale', "My analysts have it. Get off the mountain."],
        ),
        wait(4),
        radio(['kade', "Cable car station below us. Four dug in by the wheelhouse, between us and Gull. Wind's gusting off the saddle, left, three. Roof man's mine."]),
      ],
      complete: reach('extract', 8),
      onComplete: [radio(['rhee', "Got you. Skids are on the snow."])],
    },
  ],
  outro: {
    lines: lines(
      ['okoro', "Wire. You're still reading the take."],
      ['nakamura', "He said raw. He didn't say I couldn't keep a copy."],
      ['okoro', "He'll say it next time."],
      ['nakamura', "Then I'd better read fast."],
      ['brennan', "My boots have frozen to my feet. Is that a medical thing or a me thing?"],
      ['kade', "Both."],
      ['kade', "Snow stops around midnight. Wind drops after."],
      ['okoro', "Eat. Sleep if you can. We're going back for that door tonight."],
      ['brennan', "I knew it. I knew it the second he said 'blast door'."],
    ),
  },
};

// =============================================================================================
// M06 — IRON LADDER
// =============================================================================================
const M06 = {
  id: 'm06_iron_ladder',
  act: 2,
  title: 'Iron Ladder',
  location: 'Kharzan Pass, north face',
  dateline: 'Day 6 — 23:05 local',
  levelId: 'mountain',
  timeOfDay: 'night',
  weather: 'snow',
  briefing: {
    lines: lines(
      ['okoro', "Nakamura's intercepts put Sault's planning cell inside the mountain, under the array. Route plans, convoy timings. On paper. They don't trust their own network."],
      ['hale', "Sensible of them."],
      ['hale', "I've read the take, Captain. 'The summit' could be a mountain. 'A buyer at home' could be a man in Sault's own company."],
      ['okoro', "Could be."],
      ['hale', "My analysts will chase it. Your job is the launcher."],
      ['okoro', "The route plans are the launcher. They tell us where it's going."],
      ['hale', "Fine. You have one window tonight. What time do you breach?"],
      ['okoro', "Twenty-three forty."],
      ['hale', "Make it twenty-three thirty, would you? And give me a mark when you go. I want to follow you in."],
      ['okoro', "Copy. Twenty-three thirty."],
      ['hale', "One more thing. If I tell you to come out, you come out. I'm sorry to have to say it."],
      ['okoro', "Then why say it?"],
      ['hale', "Because I'd like you all home, Captain. Lantern out."],
    ),
    intel: [
      "Bunker entrance: one blast door on the north face. Mule's charge goes on the hinges, not the lock.",
      'The barracks sit over the tunnel. Expect them dressed and armed within a minute of the breach.',
      'Planning room: the blockhouse under the comms array, up an iron ladder from the tunnel.',
      'Ceiling is too low for Gull. Exfil is the old cable car down to the lower station.',
      "Meridian changed codebooks after this morning. Wire's worm is still listening, slowly.",
    ],
    objectives: [
      'Breach the bunker door',
      'Clear the barracks',
      "Recover Sault's route plans",
      'Call the cable car and hold the platform',
      'Ride the car to the lower station',
    ],
  },
  loadout: { primary: 'rifle', secondary: 'shotgun', grenades: { frag: 3, flash: 2 } },
  playerStart: 'player_start',
  intro: [
    enable('radar_override', false),
    enable('comms_upload', false),
    enable('cable_car_lever', false),
    music('stealth'),
    scene(
      [shot('flyIn', 'radar_station', 6), shot('track', 'player_start', 5), shot('dolly', 'ridge', 5),
        shot('closeup', 'sniper_perch', 6, 38)],
      [actor('okoro', 'player_start', 'talk'), actor('brennan', 'ridge', 'idle'), actor('nakamura', 'sp_ridge_4', 'kneel'),
        actor('adair', 'sp_ridge_2', 'idle'), actor('kade', 'sniper_perch', 'kneel')],
    ),
    cine(
      ['rhee', "Warden, Gull. This is as close as I go. Ceiling's four hundred metres and falling."],
      ['okoro', "Copy, Gull. Thanks for the ride."],
      ['okoro', "Warden, check in."],
      ['brennan', "Mule. Cold."],
      ['nakamura', "Wire. Colder."],
      ['kade', "Sparrow. Set."],
      ['okoro', "Adair's with me. Sparrow, take the radar roof and walk us in."],
    ),
    wait(22),
  ],
  steps: [
    {
      id: 'm06_ridge_patrol',
      objective: 'Slip past the ridge patrol',
      marker: 'ridge',
      onStart: [
        spawn('ridge', 3),
        radio(['kade', "Three on the ridge, with torches. Same loop every four minutes. Wait for the torches to turn, then go."]),
      ],
      complete: any(killAll('ridge'), reach('radar_station', 12)),
      onComplete: [radio(['kade', "You're through. Station roof's mine."])],
    },
    {
      id: 'm06_to_bunker',
      objective: 'Get to the bunker on the north face',
      marker: 'bunker_entrance',
      onStart: [
        spawn('radar', 3),
        radio(
          ['nakamura', "Our weather's still on their screens. They've sent a crew up to kick the antenna."],
          ['brennan', "Somebody's having a very bad performance review."],
        ),
      ],
      complete: reach('bunker_entrance', 24),
    },
    {
      id: 'm06_door_guards',
      objective: 'Take the door guards quietly',
      marker: 'bunker_entrance',
      onStart: [
        spawn('bunker', 4),
        radio(['kade', "Four on the door. Two smoking under the lamp, two in the guard hut. Hut first. The smokers won't hear it over the generator."]),
      ],
      complete: killAll('bunker'),
      onComplete: [radio(['kade', "Door's clear."]), checkpoint()],
    },
    {
      id: 'm06_breach',
      objective: 'Plant the breaching charge before the patrol comes back',
      marker: 'bunker_entrance',
      timeLimit: 75,
      failReason: 'The ridge patrol found the bodies. The breach was blown before it started.',
      onStart: [
        radio(
          ['brennan', "Blast door. Pre-war steel, three hinges, very rude."],
          ['brennan', "Rook, middle hinge. Pack it tight. I want it to go in, not up."],
          ['kade', "Patrol's turning back. You've got a minute. Bit more."],
          ['okoro', "Lantern, Warden-1. Breaching now."],
          ['hale', "Copy, Warden. Twenty-three thirty-one. Thank you, Captain."],
        ),
      ],
      complete: interact('bunker_charge'),
      onComplete: [
        radio(['brennan', "Charge is live. Step away from the door, Rook. Further. Go on, further than that."]),
        wait(5),
        explosion('bunker_entrance', 4),
        shake(0.8),
        caption('[The blast door folds inward]'),
        music('combat'),
        radio(
          ['brennan', "That's a door now. Before, it was a wall."],
          ['okoro', "In. Go."],
        ),
        checkpoint(),
      ],
    },
    {
      id: 'm06_barracks',
      objective: 'Clear the barracks',
      marker: 'barracks',
      onStart: [
        spawn('barracks', 8, { alert: true }),
        radio(
          ['kade', "Barracks lights just came on. All of them at once."],
          ['nakamura', "Ma'am, they're dressed. They were dressed and waiting."],
          ['okoro', "Then they've had a long night. Flash the bunk room and go."],
        ),
      ],
      complete: killAll('barracks'),
      onComplete: [
        radio(
          ['okoro', "Barracks clear. Count off."],
          ['brennan', "Mule."],
          ['nakamura', "Wire."],
          ['kade', "Sparrow."],
          ['adair', "Two."],
          ['okoro', "Good."],
        ),
        checkpoint(),
        giveAmmo(),
      ],
    },
    {
      id: 'm06_pull_out',
      objective: 'Push through to the planning room',
      marker: 'comms_array',
      onStart: [
        spawn('comms', 5, { alert: true }),
        radio(['nakamura', "Planning room's in the blockhouse under the array. Iron ladder from the tunnel. Three minutes."]),
        wait(4),
        radio(
          ['hale', "Warden-1, Lantern. I'm pulling you out. Now, please."],
          ['okoro', "Lantern, say again."],
          ['hale', "Meridian reaction force on the north road, twelve minutes. Get your people off that mountain. I'll explain when you're safe."],
          ['nakamura', "Ma'am, I have the north road on thermal. There's nothing on it. Not a truck. Not a goat."],
          ['hale', "My picture is better than yours, Corporal."],
          ['okoro', "Negative, Lantern. We are three minutes from the plans. Say again your reason."],
          ['hale', "Captain. I've given you my reason."],
          ['okoro', "Then I'll call you when we're safe. Warden-1 out."],
        ),
        wait(2),
        radio(
          ['brennan', "Did you just hang up on the Deputy Director?"],
          ['okoro', "Ladder, Mule."],
        ),
      ],
      complete: all(reach('comms_array', 10), killAll('comms')),
      onComplete: [checkpoint()],
    },
    {
      id: 'm06_plans',
      objective: 'Strip the planning terminal',
      marker: 'comms_array',
      onStart: [
        enable('comms_upload', true),
        radio(
          ['nakamura', "Terminal on the map table. Same worm, different door. Plug it in and it strips the drives."],
          ['okoro', "Paper as well. Everything on that table goes in a bag."],
        ),
      ],
      complete: interact('comms_upload'),
      onComplete: [
        radio(
          ['nakamura', "Pulling. Route plans, fuel stops, convoy timings."],
          ['nakamura', "Out of the pass, south through Qasr Ilan, over the Ilan bridge. Two nights from now, twenty-three forty."],
          ['nakamura', "After the bridge it just stops. Somebody kept the last page somewhere else."],
          ['brennan', "There's a crate of paint stencils in the corner. Dravic army numbers. Why would you want those?"],
          ['nakamura', "Wait. There's a sheet pinned on the board. Two columns of times."],
          ['nakamura', "One's theirs. The other one's ours. This morning's drop. Tonight's breach. Twenty-three thirty-one."],
          ['nakamura', "It's in pencil. The pencil's still on the table."],
          ['okoro', "Copy all of it, Wire. Twice."],
        ),
        checkpoint(),
      ],
    },
    {
      id: 'm06_cable_run',
      objective: 'Reach the cable car before they cut you off',
      marker: 'cable_car',
      timeLimit: 120,
      failReason: "Meridian's reaction force cut you off from the cable car.",
      onStart: [
        music('action'),
        spawn('bunker', 4, { alert: true }),
        radio(
          ['kade', "Headlights on the north road. Four trucks."],
          ['nakamura', "Twelve minutes. He said twelve minutes, and there was nothing on that road when he said it."],
          ['okoro', "Later, Wire. Cable car. Move."],
          ['kade', "Coming off the roof. I'll meet you at the wheelhouse."],
        ),
      ],
      complete: reach('cable_car', 10),
      onComplete: [checkpoint()],
    },
    {
      id: 'm06_call_car',
      objective: 'Pull the lever to call the car up',
      marker: 'cable_car',
      onStart: [
        enable('cable_car_lever', true),
        radio(['brennan', "Car's at the bottom station. Lever in the wheelhouse brings it up. Pull it hard, Rook, it's older than me."]),
      ],
      complete: interact('cable_car_lever'),
      onComplete: [
        caption('[Machinery groans. The cable starts to move.]'),
        radio(['kade', "Car's climbing. Two minutes, maybe less."]),
      ],
    },
    {
      id: 'm06_platform_hold',
      objective: 'Hold the platform until the car arrives',
      marker: 'cable_car',
      onStart: [
        music('combat'),
        wave('cablecar', 10, 7),
        radio(
          ['okoro', "Wheelhouse stairs are the only way up. Hold the stairs."],
          ['kade', "Set. I have the road."],
        ),
        wait(18),
        radio(['kade', "Two trucks unloading. Wind right, two. Taking the driver."]),
        caption('[A rifle shot, close by]'),
        wait(14),
        radio(['brennan', "I left something on the map table. Wire, cover your ears."]),
        explosion('comms_array', 10),
        shake(0.5),
        caption('[The planning blockhouse goes up behind you]'),
        spawn('barracks', 3, { alert: true, enemyType: 'heavy' }),
        wait(16),
        radio(
          ['brennan', "How long, Sparrow?"],
          ['kade', "Car's past the tower. Keep your head down, Mule. It's the biggest thing on this mountain."],
          ['brennan', "It's a beautiful head."],
        ),
        wait(18),
        radio(['nakamura', "Car's at the top in thirty seconds."]),
      ],
      complete: survive(100),
      onComplete: [checkpoint()],
    },
    {
      id: 'm06_board',
      objective: 'Get in the car',
      marker: 'extract',
      onStart: [
        radio(
          ['kade', "Car's in. Go."],
          ['okoro', "Sparrow, with us."],
          ['kade', "Somebody has to ride the brake. Nobody on it, the car free-runs into the bottom station."],
          ['brennan', "I'll do it."],
          ['kade', "You don't fit in the hut, Mule. Get in the car."],
          ['okoro', "Jonah."],
          ['kade', "Wind's steady. Go, Rook. I've got the platform."],
        ),
      ],
      complete: reach('extract', 5),
    },
    {
      id: 'm06_descent',
      objective: 'Ride the car down',
      marker: null,
      onStart: [
        music('somber'),
        // The car leaves and Kade stays on the brake. Shots are cut to the lines that follow;
        // the second scene queues behind this one, so there is no cut back to the player.
        scene(
          [shot('closeup', 'cable_car_lever', 4, 36), shot('pan', 'cable_car', 4), shot('track', 'cabin', 6),
            shot('closeup', 'cable_car_lever', 3, 30)],
          [actor('kade', 'cable_car_lever', 'aim'), actor('okoro', 'cabin', 'idle'),
            actor('brennan', 'sp_cablecar_5', 'idle'), actor('nakamura', 'sp_cablecar_4', 'kneel')],
        ),
        radio(
          ['kade', "Brake's holding. You're clear of the wheelhouse."],
          ['kade', "Three on the stairs. Wind left, one."],
        ),
        caption('[Rifle fire above, thinning with distance]'),
        radio(
          ['kade', "Car's past the midpoint. Don't let Mule rock it."],
          ['brennan', "I'm not rocking it."],
          ['kade', "Wind's easing. Left, half."],
        ),
        caption('[A long burst of automatic fire. Then only the wind.]'),
        scene(
          [shot('static', 'cable_car', 5), shot('closeup', 'cable_car_lever', 6, 32), shot('dolly', 'cabin', 7)],
          [actor('kade', 'cable_car_lever', 'dead'), actor('okoro', 'cabin', 'talk'),
            actor('brennan', 'sp_cablecar_5', 'idle'), actor('nakamura', 'sp_cablecar_4', 'kneel')],
        ),
        wait(4),
        radio(['okoro', "Sparrow, Warden-1. Radio check."]),
        wait(5),
        radio(
          ['okoro', "Sparrow."],
          ['nakamura', "His beacon's up. It isn't moving."],
        ),
        wait(6),
        radio(
          ['okoro', "Gull, Warden-1. Lower station in three minutes. Four to lift."],
          ['rhee', "Copy."],
          ['rhee', "Four."],
        ),
      ],
      complete: beatDone(30, 95),
    },
  ],
  outro: {
    lines: lines(
      ['hale', "Captain. I've heard about Sergeant Kade. I'm so sorry. He was a fine soldier."],
      ['hale', "Do you have the plans?"],
      ['okoro', "We have them."],
      ['hale', "Send them up tonight, would you? All of it. Originals included."],
      ['okoro', "Nakamura's packaging them now."],
      ['nakamura', "I'm keeping a copy."],
      ['okoro', "Keep two."],
      ['nakamura', "His flask's still in the truck. Mule won't touch it."],
      ['okoro', "Leave it where it is."],
      ['rhee', "Gull. Wheels up in ten."],
    ),
  },
};

// =============================================================================================
// M07 — RIPTIDE
// =============================================================================================
const M07 = {
  id: 'm07_riptide',
  act: 2,
  title: 'Riptide',
  location: 'Port Varna-Kel, north quay',
  dateline: 'Day 8 — 01:20 local',
  levelId: 'harbor',
  timeOfDay: 'night',
  weather: 'storm',
  briefing: {
    lines: lines(
      ['hale', "Captain. I'll keep this short, because the window is."],
      ['hale', "Meridian is moving the warhead's arming unit out by sea. Tonight. Varna-Kel, Warehouse Four. The ship sails at oh-two-forty."],
      ['okoro', "The Kharzan plans put the convoy south, over the Ilan bridge."],
      ['hale', "The plans were left for you to find. Sault wants you watching a bridge while the part that matters leaves by water."],
      ['okoro', "Kade died for those plans."],
      ['hale', "I know. I'm sorry. That's exactly why I won't let you spend him on a decoy."],
      ['okoro', "Source?"],
      ['hale', "Someone I trust. It's corroborated."],
      ['okoro', "Corroborated by who?"],
      ['hale', "Above your clearance, I'm afraid. Your team only, Captain. No harbour police, no Navy. The port leaks."],
      ['hale', "And keep your beacons on. I want to watch this one."],
      ['okoro', "Copy, Lantern."],
    ),
    intel: [
      'Target: Warehouse Four, north quay. Meridian logistics team, six to eight, with the arming unit in a grey transit case.',
      'Storm over the harbour all night. Wind forty knots, gusting. No air support.',
      'The fuel depot on the east quay sits between the warehouses and the south pier.',
      'Extraction by boat from the south pier. Gull will meet you offshore if the weather lifts.',
      'Source: LANTERN. Corroboration: see Annex B.',
    ],
    objectives: [
      'Reach Warehouse Four',
      'Recover the arming unit',
      'Get to the south pier',
      'Extract through the storm',
    ],
  },
  loadout: { primary: 'smg', secondary: 'pistol', grenades: { frag: 2, flash: 3 } },
  playerStart: 'player_start',
  intro: [
    enable('crane_charge', false),
    enable('intel_laptop', false),
    enable('fuel_charge', false),
    enable('boat_ignition', false),
    music('tension'),
    caption('[Rain hammering on steel. Rigging slapping in the wind.]'),
    scene(
      [shot('flyIn', 'dock_gate', 6), shot('track', 'player_start', 5), shot('closeup', 'sp_gate_4', 5, 36),
        shot('dolly', 'dock_gate', 9)],
      [actor('okoro', 'player_start', 'talk'), actor('brennan', 'sp_gate_4', 'idle'), actor('nakamura', 'sp_gate_1', 'kneel'),
        actor('adair', 'dock_gate', 'idle')],
    ),
    cine(
      ['okoro', "Lantern, Warden-1. Feet dry, Varna-Kel."],
      ['hale', "I have you, Captain. Warehouse Four. Nice and quiet."],
      ['okoro', "Warden, check in."],
      ['nakamura', "Wire."],
    ),
    wait(12),
    caption('[Two clicks on the net]'),
    cine(
      ['okoro', "Copy, Mule."],
      ['okoro', "Adair, you're on point. Nobody's up high tonight, so you look up for all of us."],
      ['nakamura', "Feels wrong. Nobody on the roof."],
      ['okoro', "It is wrong. Move."],
    ),
    wait(13),
  ],
  steps: [
    {
      id: 'm07_dock_gate',
      objective: 'Get through the dock gate',
      marker: 'dock_gate',
      onStart: [
        spawn('gate', 3),
        radio(
          ['nakamura', "Three at the gate. All in the booth. Nobody wants to stand out in this."],
          ['okoro', "Then don't make them."],
        ),
      ],
      complete: any(killAll('gate'), reach('container_yard', 12)),
      onComplete: [checkpoint()],
    },
    {
      id: 'm07_yard',
      objective: 'Cross the container yard to Warehouse Four',
      marker: 'warehouse',
      onStart: [
        spawn('yard', 3),
        radio(
          ['nakamura', "Lighter than Silent Tide. Half the patrols. No dogs."],
          ['okoro', "Storm."],
          ['nakamura', "Meridian doesn't stop for weather, ma'am. Meridian does patrols."],
          ['okoro', "Noted. Keep moving."],
        ),
        wait(18),
        radio(
          ['hale', "Warden-1, Lantern. Status?"],
          ['okoro', "Approaching Four."],
          ['hale', "Good. Right on time, for once."],
        ),
      ],
      complete: reach('warehouse', 12),
    },
    {
      id: 'm07_warehouse',
      objective: 'Search Warehouse Four',
      marker: 'warehouse',
      onStart: [radio(['okoro', "Mule, Wire, hold the doors. Adair, inside with me."])],
      complete: reach('warehouse', 4),
      onComplete: [
        caption('[A phone is ringing somewhere in the dark]'),
        radio(
          ['okoro', "Empty. Nothing in here but a chair. And the phone. Nobody touch it."],
          ['nakamura', "Their net just went live. All of it, all at once."],
          ['meridian_radio', "Azimuth, Datum. Warden is inside Four. Close the doors."],
        ),
        music('combat'),
        explosion('container_yard', 6),
        shake(0.7),
        caption('[Explosion in the yard behind you]'),
        spawn('warehouse', 6, { alert: true }),
      ],
    },
    {
      id: 'm07_ambush',
      objective: 'Survive the ambush',
      marker: 'warehouse',
      onStart: [
        wave('yard', 8, 6),
        radio(
          ['okoro', "Contact, both doors. Get on the crates."],
          ['brennan', "North door. I have it."],
        ),
        wait(20),
        radio(
          ['nakamura', "They were on frequency before we landed. They had the boat on radar the whole way in."],
          ['okoro', "Later."],
          ['nakamura', "Captain, there will not be a later if we don't..."],
          ['okoro', "Wire. Shoot."],
        ),
        wait(22),
        radio(['okoro', "Adair, they're stacking on the north door. Frag it."]),
      ],
      complete: survive(80),
      onComplete: [
        radio(['okoro', "Out the back, through the control building. Go."]),
        checkpoint(),
      ],
    },
    {
      id: 'm07_control_room',
      objective: 'Break out through the control building',
      marker: 'control_room',
      onStart: [spawn('control', 4, { alert: true })],
      complete: all(reach('control_room', 8), killAll('control')),
      onComplete: [radio(['nakamura', "That laptop's their command post. Give me four seconds on it."])],
    },
    {
      id: 'm07_ambush_orders',
      objective: 'Pull the ambush orders from the laptop',
      marker: 'control_room',
      onStart: [enable('intel_laptop', true)],
      complete: interact('intel_laptop'),
      onComplete: [
        scene(
          [shot('dolly', 'control_room', 6), shot('closeup', 'intel_laptop', 7, 34), shot('orbit', 'control_room', 9),
            shot('closeup', 'intel_laptop', 9, 30), shot('closeup', 'sp_control_1', 4, 38)],
          [actor('nakamura', 'intel_laptop', 'kneel'), actor('okoro', 'control_room', 'talk'),
            actor('brennan', 'sp_control_1', 'aim'), actor('adair', 'sp_control_4', 'idle')],
        ),
        radio(
          ['nakamura', "Tasking order. 'Hold Warehouse Four for a team of four, arriving by water, oh-one-forty.'"],
          ['nakamura', "Issued twenty-two forty."],
          ['okoro', "We were briefed at twenty-three fifteen."],
          ['nakamura', "I know when we were briefed."],
          ['nakamura', "I took our packet apart on the boat. One source tag. Lantern. No intercepts, no imagery, no second human."],
          ['nakamura', "Annex B is blank. It was always blank. And the Silent Tide manifest edit came off a government relay. It's coming from home, Captain."],
          ['brennan', "So it's him. He sold us."],
          ['okoro', "Then we need proof, not feelings."],
          ['nakamura', "That is proof."],
          ['okoro', "That's a timestamp and an empty page. Get me his money or his voice."],
        ),
        radio(
          ['okoro', "Beacons off. All of them. Now."],
          ['brennan', "Mine's been in the sea since the gate. I was going to mention it."],
        ),
        wait(4),
        radio(['hale', "Warden-1, Lantern. I've lost your beacons. Report."]),
        wait(6),
        radio(
          ['hale', "Captain Okoro, report your status, please."],
          ['nakamura', "He wants to know where we are."],
          ['okoro', "Let him wonder."],
        ),
        checkpoint(),
      ],
    },
    {
      id: 'm07_crane_yard',
      objective: 'Move through the crane yard',
      marker: 'crane',
      onStart: [
        spawn('crane', 5, { alert: true }),
        radio(
          ['okoro', "The pier's the only way off. The fuel depot's between us and it."],
          ['brennan', "Depot fence is three metres of razor wire. Which I can fix. Loudly."],
        ),
      ],
      complete: any(killAll('crane'), reach('fuel_depot', 14)),
      onComplete: [checkpoint()],
    },
    {
      id: 'm07_fuel_depot',
      objective: 'Plant a charge on the fuel tanks',
      marker: 'fuel_depot',
      timeLimit: 90,
      failReason: 'Meridian sealed the depot. There was no way left to the pier.',
      onStart: [
        enable('fuel_charge', true),
        spawn('fuel', 6, { alert: true }),
        radio(
          ['brennan', "Tank three. Half full, which is the good kind of full. The fumes do the work."],
          ['nakamura', "Traverse truck coming to block the depot road. Ninety seconds, maybe less."],
          ['okoro', "Adair, plant it. We'll keep their heads down."],
        ),
      ],
      complete: interact('fuel_charge'),
      onComplete: [radio(['brennan', "Set. Margin's comfortable. That's a lie, run. Back to the cranes, Rook."])],
    },
    {
      id: 'm07_fuel_clear',
      objective: 'Get clear of the depot',
      marker: 'crane',
      complete: any(reach('crane', 14), timer(12)),
      onComplete: [
        explosion('fuel_depot', 12),
        shake(1),
        caption('[The fuel tanks rupture in a rolling fireball]'),
        radio(['brennan', "And the fence is gone. And a lot of other things. Sorry, Varna-Kel."]),
        checkpoint(),
        giveAmmo(),
      ],
    },
    {
      id: 'm07_to_pier',
      objective: 'Go through the gap to the pier',
      marker: 'pier',
      onStart: [
        music('action'),
        spawn('pier', 6, { alert: true }),
        radio(['okoro', "Through the gap while it's burning. Pier. Go."]),
      ],
      complete: reach('pier', 10),
    },
    {
      id: 'm07_boat',
      objective: 'Start the boat',
      marker: 'pier',
      onStart: [
        enable('boat_ignition', true),
        radio(['brennan', "Boat's where I left it. Mostly."]),
      ],
      complete: interact('boat_ignition'),
      onComplete: [
        caption('[The engine coughs and dies]'),
        radio(
          ['brennan', "Flooded. Course it's flooded. Give me a minute with it."],
          ['okoro', "You have a minute. Adair, on me. Hold the pier."],
        ),
      ],
    },
    {
      id: 'm07_pier_hold',
      objective: 'Hold the pier while Mule clears the engine',
      marker: 'pier',
      onStart: [
        music('combat'),
        wave('pier', 8, 6),
        wait(15),
        spawn('crane', 2, { alert: true, enemyType: 'heavy' }),
        radio(['nakamura', "Two heavies coming down the quay. Big ones."]),
        wait(8),
        radio(
          ['sault', "Captain Okoro. Your sniper was very good. I would have hired him."],
          ['sault', "I'm told you were expected tonight. I'd like you to know it wasn't my idea."],
          ['sault', "I don't enjoy being handed people."],
          ['okoro', "Then stop taking deliveries."],
          ['nakamura', "Open channel. He wanted us to hear that."],
        ),
        wait(18),
        radio(['brennan', "Nearly! Nearly there! Keep them off me!"]),
      ],
      complete: survive(75),
      onComplete: [
        caption('[The engine catches and roars]'),
        radio(['brennan', "She's alive! In, in, in!"]),
      ],
    },
    {
      id: 'm07_extract',
      objective: 'Get aboard and run for open water',
      marker: 'extract',
      onStart: [
        music('action'),
        radio(['rhee', "Warden, Gull. Weather's lifting off the coast. Twelve miles out. Don't sink before then."]),
      ],
      complete: reach('extract', 6),
    },
  ],
  outro: {
    lines: lines(
      ['nakamura', "Lantern's called eleven times since the quay."],
      ['okoro', "Let it ring."],
      ['brennan', "So what are we now? Officially."],
      ['okoro', "Officially, a team that lost its beacons in a storm."],
      ['nakamura', "And unofficially?"],
      ['okoro', "Unofficially, Wire, you're going to find out where his money comes from."],
      ['nakamura', "What money?"],
      ['okoro', "There's always money."],
      ['farouk', "Captain. Farouk. You should come and see what they've done to my town."],
      ['farouk', "And I have something you'll want. Two people who shouldn't be in the same room."],
    ),
  },
};

// =============================================================================================
// M08 — EMBERS
// =============================================================================================
const M08 = {
  id: 'm08_embers',
  act: 2,
  title: 'Embers',
  location: 'Qasr Ilan, old town',
  dateline: 'Day 8 — 22:35 local',
  levelId: 'town',
  timeOfDay: 'night',
  weather: 'clear',
  briefing: {
    lines: lines(
      ['hale', "Captain Okoro. You switched off your beacons at Varna-Kel and you haven't answered in nineteen hours."],
      ['hale', "I've had to tell some people you're dead. I'm sorry. I'd rather not have to tell them anything worse."],
      ['hale', "Whatever Corporal Nakamura thinks she found, bring it in. We'll go through it together. You have my word."],
      ['hale', "Where are you, Captain?"],
      ['okoro', "That came in an hour ago. He's called four times since. Nobody answers him."],
      ['okoro', "Farouk says Meridian came back to Qasr Ilan at dusk. They're burning what's left. Cleaning house."],
      ['okoro', "She's also set up a meeting. Tonight, the Grand Ilan hotel. One of Sault's lieutenants and a courier who flew in from home."],
      ['okoro', "We watch. We let the courier walk. Then we take whatever the lieutenant is holding."],
      ['okoro', "After that, the bridge. The Kharzan plans put the convoy over the Ilan bridge tonight at twenty-three forty."],
      ['okoro', "If Lantern lied about Varna-Kel, he lied about the bridge. Mule drops it. Nothing crosses."],
      ['okoro', "No beacons, no check-ins. If you get hit, you call me. You don't call home."],
    ),
    intel: [
      'Qasr Ilan: Meridian torch teams returned at dusk. Fires across the market and the old town.',
      'Grand Ilan hotel: the meet is on the third floor. The courier travels on a diplomatic passport.',
      'Ilan bridge: steel truss over the river. The only heavy crossing for eighty kilometres.',
      'Farouk is on the radio. She is not under our command and does not pretend to be.',
      "Gull has been grounded by Lantern's office. Gull has scheduled an unplanned maintenance flight along the river.",
    ],
    objectives: [
      'Move through Qasr Ilan to the hotel',
      'Watch the meet and let the courier leave',
      "Copy the lieutenant's ledger",
      'Hold the plaza for the demolition kit',
      'Drop the Ilan bridge before the convoy crosses',
    ],
  },
  loadout: { primary: 'rifle', secondary: 'pistol', grenades: { frag: 3, flash: 2 } },
  playerStart: 'player_start',
  intro: [
    enable('tower_jammer', false),
    enable('hostage', false),
    enable('hotel_intel', false),
    enable('bridge_charge', false),
    music('somber'),
    caption('[Fires crackling. A dog barking somewhere. No traffic.]'),
    scene(
      [shot('flyIn', 'outskirts', 6), shot('pan', 'market', 7), shot('closeup', 'outskirts', 6, 38),
        shot('orbit', 'outskirts', 5)],
      [actor('farouk', 'outskirts', 'talk'), actor('okoro', 'sp_outskirts_2', 'idle'), actor('brennan', 'sp_outskirts_1', 'idle'),
        actor('nakamura', 'sp_outskirts_3', 'kneel'), actor('adair', 'player_start', 'idle')],
    ),
    cine(
      ['farouk', "You see it now? This is what they do when they leave somewhere."],
      ['okoro', "When did it start?"],
      ['farouk', "The old town went the night you took me out. They went door to door asking who spoke to you. Tonight they came back for the rest."],
      ['brennan', "Nadia. I'm sorry."],
      ['farouk', "Don't be sorry, Sergeant. Be quick. The courier lands at eleven."],
    ),
    wait(24),
    radio(
      ['okoro', "Warden, new sets only. Nothing on the old frequencies. Nothing that goes home."],
      ['nakamura', "Lantern's still calling on the old set. Every twenty minutes, on the minute."],
      ['okoro', "Then he's very punctual. Leave it off."],
    ),
  ],
  steps: [
    {
      id: 'm08_outskirts',
      objective: 'Move into Qasr Ilan',
      marker: 'outskirts',
      onStart: [
        spawn('outskirts', 4),
        radio(
          ['farouk', "Torch team on the outskirts. Four men, one truck, a lot of petrol."],
          ['okoro', "Adair, take them. Quietly, if you can."],
        ),
      ],
      complete: any(killAll('outskirts'), reach('market', 14)),
      onComplete: [checkpoint()],
    },
    {
      id: 'm08_market',
      objective: 'Cross the burning market',
      marker: 'market',
      onStart: [
        music('combat'),
        spawn('market', 6),
        spawn('roof', 4, { alert: true, enemyType: 'sniper' }),
        radio(
          ['civilian', "Not through the arches! They're on the roofs!"],
          ['brennan', "Thank you! Get inside, go on. Inside!"],
          ['meridian_radio', "Plumb, Azimuth. Shooters in the market. Who are these people?"],
          ['okoro', "Rooftops. Adair, find them before they find Mule."],
          ['brennan', "Why is it always before they find Mule?"],
        ),
      ],
      complete: all(killAll('market'), killAll('roof')),
      onComplete: [
        radio(
          ['okoro', "Market's clear."],
          ['farouk', "That was the spice market. My mother bought saffron there. Keep going."],
        ),
        checkpoint(),
      ],
    },
    {
      id: 'm08_safehouse',
      objective: "Optional: look in on Farouk's old safehouse",
      marker: 'safehouse',
      optional: true,
      onStart: [
        radio(
          ['farouk', "If you pass Tannery Lane, look at the safehouse for me. The blue door."],
          ['farouk', "I want to know if anyone was still in it."],
        ),
      ],
      complete: any(reach('safehouse', 8), reach('hotel', 18)),
      onComplete: [radio(['farouk', "Tell me later. Or don't."])],
    },
    {
      id: 'm08_hotel_watch',
      objective: 'Get eyes on the Grand Ilan hotel',
      marker: 'hotel',
      onStart: [
        music('tension'),
        radio(
          ['okoro', "Observation post across from the hotel. Wire, glass mic on the third-floor window."],
          ['nakamura', "Mic's on. Rain gutter and a radiator so far."],
        ),
        wait(12),
        explosion('radio_tower', 8),
        shake(0.4),
        caption('[A burning building collapses behind the market]'),
        radio(['brennan', "That wasn't us. For the record."]),
      ],
      complete: reach('hotel', 20),
      onComplete: [checkpoint()],
    },
    {
      id: 'm08_the_meet',
      objective: 'Watch the meet. Let the courier leave.',
      marker: 'hotel',
      onStart: [
        radio(
          ['farouk', "Car pulling up. Black saloon."],
          ['nakamura', "Diplomatic plates. Ours. That's a Directorate car."],
          ['farouk', "Grey coat getting out. That's your courier. He hates it here. Look at his shoes."],
          ['okoro', "Nobody moves."],
        ),
        wait(6),
        radio(
          ['nakamura', "He's in the room. Sault's man is with him. They're not saying much."],
          ['nakamura', "Envelope one way, a drive the other. Handshake. He's leaving."],
          ['brennan', "Every bone in my body says follow that car."],
          ['okoro', "Your bones can file a complaint."],
          ['farouk', "Courier's in the car. Car's moving. Gone."],
          ['okoro', "The lieutenant has the rest of it. Take the hotel."],
        ),
      ],
      complete: beatDone(20, 75),
    },
    {
      id: 'm08_hotel_assault',
      objective: 'Take the hotel',
      marker: 'hotel',
      onStart: [
        music('combat'),
        spawn('hotel', 6, { alert: true }),
        radio(
          ['okoro', "Flash the lobby, then up the stairs."],
          ['farouk', "The lieutenant is Sault's quartermaster. Short, bearded, sleeps with his laptop."],
        ),
      ],
      complete: killAll('hotel'),
      onComplete: [checkpoint()],
    },
    {
      id: 'm08_ledger',
      objective: "Copy the lieutenant's ledger",
      marker: 'hotel',
      onStart: [
        enable('hotel_intel', true),
        radio(['nakamura', "Laptop on the desk. Don't close the lid, it locks itself. Four seconds."]),
      ],
      complete: interact('hotel_intel'),
      onComplete: [
        radio(
          ['nakamura', "It's a ledger. Payments. Eleven of them, all to one consultancy that doesn't exist."],
          ['nakamura', "First one's dated four days before Silent Tide. The last one cleared at noon today. Ten hours after Varna-Kel."],
          ['nakamura', "Source account is a contingency procurement fund. Ours. Directorate money."],
          ['farouk', "I know that fund. It only pays out when there's a war."],
          ['farouk', "I brought your people books like these once. Your Lantern sent me away. Eleven days later, Sault had me in a cellar."],
          ['brennan', "Somebody say it, then."],
          ['okoro', "Nobody says anything until it's in front of someone who can act on it. Copy it twice. One on Wire, one on Mule."],
          ['brennan', "Why me?"],
          ['okoro', "Nobody ever searches you, Mule. They're frightened of what they'll find."],
        ),
        checkpoint(),
      ],
    },
    {
      id: 'm08_plaza',
      objective: 'Fight through to the plaza',
      marker: 'plaza',
      onStart: [
        spawn('plaza', 4, { alert: true }),
        radio(
          ['farouk', "They know. Every Meridian radio in town just woke up."],
          ['brennan', "My charges are in Nadia's truck. No truck, no bridge."],
          ['okoro', "Plaza, then. Don't stop."],
        ),
      ],
      complete: reach('plaza', 10),
    },
    {
      id: 'm08_plaza_hold',
      objective: "Hold the plaza until Farouk's truck gets through",
      marker: 'plaza',
      onStart: [
        music('action'),
        wave('plaza', 10, 6),
        radio(['farouk', "Two streets away. It's a slow truck. Hold the fountain."]),
        wait(25),
        radio(
          ['farouk', "One street. There's a burning bus in the road. I'm going around it."],
          ['brennan', "Go through it!"],
          ['farouk', "It's my truck, Sergeant."],
        ),
        wait(22),
        spawn('hotel', 3, { alert: true, enemyType: 'heavy' }),
        radio(['nakamura', "Heavies, from the hotel side."]),
        wait(15),
        radio(['farouk', "I can see the fountain. Don't shoot the truck."]),
      ],
      complete: survive(80),
      onComplete: [
        radio(
          ['brennan', "Charges, detonators, cord. Nadia, you're a lovely woman."],
          ['farouk', "I know. Run."],
        ),
        checkpoint(),
        giveAmmo(),
      ],
    },
    {
      id: 'm08_bridge',
      objective: 'Wire the Ilan bridge before the convoy reaches it',
      marker: 'bridge',
      timeLimit: 150,
      failReason: 'The convoy crossed the Ilan bridge.',
      onStart: [
        enable('bridge_charge', true),
        spawn('bridge', 6, { alert: true }),
        radio(
          ['farouk', "The truck won't get past the barricades. You go on foot from here."],
          ['nakamura', "Headlights on the far road. Five vehicles, long gaps. Two and a half minutes."],
          ['brennan', "Cutting charges on the chords are mine. The main charge on the centre pier is yours, Rook."],
        ),
      ],
      complete: interact('bridge_charge'),
      onComplete: [radio(['brennan', "Set! Off the steel! Everybody off the steel, back toward the plaza!"])],
    },
    {
      id: 'm08_get_clear',
      objective: 'Get off the bridge',
      marker: 'plaza',
      complete: any(reach('plaza', 22), timer(12)),
      onComplete: [
        radio(['brennan', "Firing."]),
        explosion('bridge', 14),
        shake(1),
        caption('[The charges fire in sequence. The centre span drops into the river.]'),
        music('tension'),
        radio(['brennan', "That was the Ilan bridge."]),
        checkpoint(),
      ],
    },
    {
      id: 'm08_decoys',
      objective: 'Watch the convoy',
      marker: 'bridge',
      onStart: [
        radio(
          ['nakamura', "Convoy's stopping on the far bank. They're not even trying."],
          ['nakamura', "Ma'am, those trucks are cold. Engines warm, cargo beds cold. They're empty."],
          ['farouk', "I've just had it from the toll keeper at Dabra. Long trailer, six escorts, no lights. It crossed at eighteen-ten."],
          ['okoro', "Eighteen-ten."],
          ['nakamura', "Five and a half hours ago. We were drying out in Nadia's back room."],
          ['brennan', "So we dropped a bridge on nothing."],
          ['okoro', "We dropped a bridge. Nothing else crosses it. That isn't nothing."],
        ),
        wait(3),
        radio(
          ['sault', "Sergeant Brennan. That was tidy work."],
          ['sault', "It was a good bridge. Nothing important was on it."],
          ['sault', "Go home, Captain. While you still have one."],
        ),
      ],
      complete: beatDone(15, 75),
    },
    {
      id: 'm08_extract',
      objective: 'Reach the extraction point',
      marker: 'extract',
      onStart: [
        music('somber'),
        radio(['rhee', "Warden, Gull. Riverbank, east of what used to be the bridge. Two minutes."]),
        wait(6),
        scene(
          [shot('static', 'plaza', 6), shot('pan', 'market', 6), shot('track', 'bridge', 6), shot('orbit', 'sp_bridge_5', 7),
            shot('closeup', 'sp_bridge_5', 6, 34)],
          [actor('okoro', 'sp_bridge_5', 'idle'), actor('brennan', 'sp_bridge_1', 'idle'), actor('nakamura', 'sp_bridge_2', 'kneel'),
            actor('farouk', 'sp_bridge_3', 'idle'), actor('adair', 'bridge', 'idle')],
        ),
        radio(
          ['hale', "All stations, all stations. This is Lantern. Priority traffic."],
          ['hale', "As of twenty-three fifty local, Task Force Warden is no longer under the direction of this office."],
          ['hale', "Warden is declared rogue and disavowed."],
          ['hale', "Any unit encountering Captain Ada Okoro, Staff Sergeant Tomas Brennan, Corporal Ivy Nakamura or Sergeant Rook Adair will detain them."],
          ['hale', "Lethal force is authorised. Report all contact to the Deputy Director's office only. Lantern out."],
        ),
      ],
      complete: all(reach('extract', 8), any(dialogueDone(), timer(40))),
    },
    {
      id: 'm08_disavowed',
      objective: 'Get aboard',
      marker: 'extract',
      onStart: [
        radio(
          ['nakamura', "He put it on every net. Ours, the Navy's, border police. The civil air band."],
          ['brennan', "He used my whole name. Nobody uses my whole name."],
          ['rhee', "Gull. I heard it. Still coming."],
          ['okoro', "Copy, Gull."],
          ['farouk', "So. No flag. Nobody coming for you. Nobody to call."],
          ['farouk', "Welcome to my world."],
        ),
      ],
      complete: beatDone(18, 60),
    },
  ],
  outro: {
    lines: lines(
      ['okoro', "Count off."],
      ['brennan', "Mule. Most of me."],
      ['nakamura', "Wire. Two copies of a ledger. No country."],
      ['rhee', "Gull. Ninety minutes of fuel and an opinion about it."],
      ['adair', "Two."],
      ['farouk', "The road past Dabra goes one place worth a warhead. Novagrad."],
      ['nakamura', "'The summit window.' Kharzan, day six. The peace summit opens in Novagrad in four days."],
      ['okoro', "Then that's where we're going."],
      ['farouk', "Nobody will let you in."],
      ['okoro', "Nobody let us in here either."],
      ['brennan', "For the record, I wanted to follow the car."],
    ),
  },
};

export const ACT2 = [M05, M06, M07, M08];
