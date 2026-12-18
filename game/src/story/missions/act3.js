// Act III — Black Meridian. Owned by the Act 3 writer (ST3).
// Four MissionDefs (docs/CONTRACTS.md §Campaign). Pure data, importable in Node.
// WARDEN is disavowed for the whole act: briefings come from Okoro, Nakamura, Farouk and Weiss.
// Continuity: docs/STORY_BIBLE.md. The campaign epilogue (meta.js) carries the summit
// broadcast, Hale's arrest, the reinstatement and Adair's only line, so M12 ends at the LZ.

// ---------------------------------------------------------------------------
// Builders. Every call returns a fresh object so no two steps share state.
// ---------------------------------------------------------------------------
const say = (channel) => (...lines) => ({
  type: 'dialogue',
  channel,
  lines: lines.map(([speaker, text]) => ({ speaker, text })),
});
const radio = say('radio');
const local = say('local');

const wait = (seconds) => ({ type: 'wait', seconds });
const music = (mood) => ({ type: 'music', mood });
const checkpoint = () => ({ type: 'checkpoint' });
const caption = (text) => ({ type: 'caption', text });
const spawn = (group, count, opts = {}) => ({ type: 'spawn', group, count, ...opts });
const wave = (group, count, interval, enemyType) =>
  (enemyType ? { type: 'wave', group, count, interval, enemyType } : { type: 'wave', group, count, interval });
const alert = (group) => ({ type: 'alert', group });
const enable = (id, enabled = true) => ({ type: 'enableInteract', id, enabled });
const setFlag = (flag) => ({ type: 'setFlag', flag, value: true });
const explosion = (marker, radius) => ({ type: 'explosion', marker, radius });
const shake = (amount) => ({ type: 'shake', amount });
// Multi-shot cinematic (M3 format, same builders as act2.js). Top-level shot/marker/duration
// mirror the first shot and the total running time, so a single-shot player still gets a move.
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
const cine = (...lines) => ({ ...say('cinematic')(...lines), wait: false });

const reach = (marker, radius = 6) => ({ type: 'reachMarker', marker, radius });
const killAll = (group) => ({ type: 'killAll', group });
const interact = (id) => ({ type: 'interact', id });
const survive = (seconds) => ({ type: 'survive', seconds });
const flag = (name) => ({ type: 'flag', flag: name, value: true });
const all = (...of) => ({ type: 'all', of });
const any = (...of) => ({ type: 'any', of });
const timer = (seconds) => ({ type: 'timer', seconds });

// ---------------------------------------------------------------------------
// M09 — Neon Rain
// ---------------------------------------------------------------------------
const M09 = {
  id: 'm09_neon_rain',
  act: 3,
  title: 'Neon Rain',
  location: 'Kalina Avenue, Novagrad',
  dateline: 'Day 11 — 01:40 local',
  levelId: 'city',
  timeOfDay: 'night',
  weather: 'rain',
  briefing: {
    lines: [
      { speaker: 'farouk', text: 'Novagrad runs on cameras and favours. I still have a few of the second kind.' },
      { speaker: 'okoro', text: "Spend them. As of last night we're on every watch list in the country." },
      { speaker: 'nakamura', text: "The burn notice hit every police terminal at nineteen hundred. They used my photo from basic. I look about twelve." },
      { speaker: 'farouk', text: 'The plenary opens in twenty-nine hours. Thirty-one delegations in one hall, Dravia and everyone it ever fought.' },
      { speaker: 'okoro', text: 'And a Dravic launcher somewhere that can reach it.' },
      { speaker: 'farouk', text: 'Meridian holds the security contract for the embassies on Kalina Avenue. I know, because I wrote the tender.' },
      { speaker: 'nakamura', text: "Their site server phones home to Sault's network at oh-two-hundred. If I'm on it when it does, I see whatever he sees." },
      { speaker: 'okoro', text: 'And the ambassador?' },
      { speaker: 'farouk', text: "Clara Weiss. The only delegate who answered my letter. She's asleep upstairs, and Sault's men are guarding her door." },
      { speaker: 'okoro', text: 'Then we wake her before they do. Metro tunnel to the Kalina exit. Quiet for as long as quiet lasts.' },
      { speaker: 'nakamura', text: 'So, four minutes.' },
    ],
    intel: [
      'WARDEN is under a burn notice. No air, no support, no extraction. Farouk has a van on Lindgasse.',
      'Meridian Group holds the private security contract for embassy row. Every guard is hostile.',
      'The embassy site server syncs with Meridian command at 02:00. Pull the logs during the handshake.',
      "Ambassador Clara Weiss (PRINCIPAL) is in residence. She has agreed to see Farouk's evidence.",
      'Summit curfew: police hold the inner district. Stay underground as far as Kalina.',
    ],
    objectives: [
      'Exit the metro at Kalina Avenue',
      'Pull the embassy server logs',
      'Reach Ambassador Weiss',
      "Get her to Farouk's van",
    ],
  },
  loadout: { primary: 'smg', secondary: 'pistol', grenades: { frag: 2, flash: 3 } },
  playerStart: 'player_start',
  intro: [
    music('stealth'),
    enable('embassy_server', false),
    enable('ambassador', false),
    enable('garage_door', false),
    enable('lobby_override', false),
    scene(
      [shot('flyIn', 'metro_exit', 5), shot('track', 'sp_metro_2', 6), shot('closeup', 'sp_metro_1', 5, 40),
        shot('dolly', 'metro_exit', 5), shot('static', 'garage', 4)],
      [actor('okoro', 'player_start', 'talk'), actor('adair', 'metro_exit', 'idle'), actor('brennan', 'sp_metro_1', 'idle'),
        actor('nakamura', 'sp_metro_2', 'idle'), actor('farouk', 'garage', 'talk')],
    ),
    cine(
      ['okoro', 'WARDEN, comms check. Keep it short.'],
      ['brennan', 'Mule. Wet.'],
      ['nakamura', "Wire. Also wet. Something in this tunnel is bigger than me and it's following us."],
      ['brennan', "That's a rat, Wire."],
      ['nakamura', "That's what I said."],
      ['okoro', "Adair has point. Stay off the outside rail, it's still live."],
      ['farouk', "Tally. Van's on Lindgasse. If you're not out by four, I start driving and I don't stop."],
    ),
    wait(25),
  ],
  steps: [
    {
      id: 'tunnel',
      objective: 'Follow the tunnel to the Kalina exit',
      marker: 'metro_exit',
      onStart: [
        spawn('metro', 4, { alert: false }),
        wait(10),
        radio(
          ['nakamura', 'Station cameras are on a loop. Forty seconds of empty platform, over and over.'],
          ['brennan', "Someone's paid to watch that."],
          ['nakamura', "Someone's paid to watch the man who watches it. It's cameras all the way up, Mule."],
        ),
      ],
      complete: reach('metro_exit', 8),
    },
    {
      id: 'station',
      objective: 'Take out the patrol at the station exit',
      marker: 'metro_exit',
      onStart: [
        music('tension'),
        radio(
          ['okoro', 'Four. Grey jackets, no patches.'],
          ['farouk', 'Meridian. They dress like nobody so nobody looks twice.'],
          ['okoro', 'Adair, first shot is yours. We follow it.'],
        ),
      ],
      complete: killAll('metro'),
      onComplete: [
        checkpoint(),
        radio(
          ['meridian_radio', 'Kalina Six, Datum. Check in. Kalina Six.'],
          ['okoro', 'Let them wonder. Up the stairs.'],
        ),
      ],
    },
    {
      id: 'avenue',
      objective: 'Cross Kalina Avenue',
      marker: 'avenue',
      onStart: [
        caption('[Sirens, several blocks away]'),
        spawn('avenue', 4, { alert: false }),
        radio(
          ['nakamura', 'Summit curfew. No traffic, nobody on foot. Just us and the rain.'],
          ['okoro', 'Keep to the shopfronts.'],
        ),
      ],
      complete: reach('avenue', 10),
    },
    {
      id: 'avenue_patrol',
      optional: true,
      objective: 'Optional: drop the avenue patrol before they report in',
      marker: 'avenue',
      onStart: [
        radio(
          ['nakamura', 'Four on the avenue. They check in every three minutes. Miss one and the embassy goes to alert.'],
          ['okoro', 'Around them or through them, Adair. Your call.'],
        ),
      ],
      complete: killAll('avenue'),
      onComplete: [
        radio(['nakamura', "Patrol's down. Next check-in is two minutes forty. That's our window."]),
      ],
    },
    {
      id: 'gate',
      objective: 'Get through the embassy side gate',
      marker: 'embassy',
      onStart: [
        radio(
          ['farouk', "Stone building, copper roof. The side gate's on the courtyard wall. It sticks in the wet."],
        ),
      ],
      complete: reach('embassy', 8),
      onComplete: [
        caption('[Hinges tear]'),
        radio(
          ['brennan', "Doesn't stick anymore."],
          ['okoro', 'Inside. Stack on the service door.'],
        ),
      ],
    },
    {
      id: 'embassy',
      objective: 'Clear the embassy ground floor',
      marker: 'embassy',
      onStart: [
        spawn('embassy', 6, { alert: true }),
        music('combat'),
        radio(
          ['meridian_radio', 'Datum, east wall. Gate is open. Say again, gate is open.'],
          ['meridian_radio', "Azimuth, ground floor! Four armed. These aren't police!"],
          ['nakamura', "They're on an open channel. Bit sloppy."],
          ['farouk', 'Not sloppy. Viktor keeps them on open channels. He likes the other side to hear.'],
        ),
        wait(12),
        caption('[RPG launch, upper floor]'),
        explosion('avenue', 4),
        shake(0.5),
        radio(
          ['brennan', "RPG! Upstairs window, they're shooting at the street!"],
        ),
        wait(16),
        radio(
          ['okoro', 'Mule, left door.'],
          ['brennan', "Left door's a cupboard."],
          ['okoro', 'Then clear the cupboard.'],
        ),
      ],
      complete: killAll('embassy'),
      onComplete: [
        checkpoint(),
        music('tension'),
        radio(
          ['okoro', "Ground floor's ours. Wire, where's the server?"],
          ['nakamura', 'Basement. Follow the cable trays. They always lead home.'],
        ),
      ],
    },
    {
      id: 'server',
      objective: 'Pull the logs from the embassy server',
      marker: 'embassy',
      onStart: [
        enable('embassy_server', true),
        radio(
          ['nakamura', "That's it, the rack with the blue tag. Adair, uplink in the bottom port and don't touch anything else."],
          ['nakamura', "Handshake's in ninety seconds. Hold the cable, I'll do the rest."],
        ),
      ],
      complete: interact('embassy_server'),
      onComplete: [
        scene(
          [shot('dolly', 'embassy_server', 5), shot('closeup', 'embassy_server', 6, 34), shot('closeup', 'sp_embassy_5', 4, 38),
            shot('orbit', 'embassy_server', 7), shot('static', 'embassy_server', 6, 28)],
          [actor('nakamura', 'embassy_server', 'kneel'), actor('okoro', 'sp_embassy_5', 'talk'),
            actor('brennan', 'sp_embassy_6', 'aim')],
        ),
        radio(
          ['nakamura', "We're in. Sault's whole site network, mirrored. Give me a second."],
          ['nakamura', 'Guard rotations for the summit hall. Floor plans. Delegate seating, row by row.'],
          ['okoro', 'Security contractors keep floor plans, Wire.'],
          ['nakamura', 'Not with a grid reference and a burst height written in the margin.'],
          ['okoro', 'The summit.'],
          ['nakamura', "Seven hundred and twelve on the guest list. It was never going to a city. It's going to a room."],
          ['farouk', 'A Dravic missile on the Dravic peace talks. Nobody will need to ask who did it.'],
          ['nakamura', "Wait. New tasking, twenty minutes old. 'Courtyard. Principal. No noise.'"],
          ['okoro', 'Weiss.'],
          ['farouk', "They're her guards, Captain. They've known where she sleeps for a month."],
          ['okoro', 'Adair. Courtyard. Go.'],
        ),
      ],
    },
    {
      id: 'weiss',
      objective: 'Reach Ambassador Weiss before the kill team does',
      marker: 'courtyard',
      timeLimit: 150,
      failReason: 'Ambassador Weiss was killed in the courtyard.',
      onStart: [
        enable('ambassador', true),
        music('action'),
        spawn('courtyard', 6, { alert: false }),
        radio(
          ['okoro', "Service corridor runs straight to the cloister. Courtyard's on the far side."],
          ['meridian_radio', "Datum, Azimuth Two. Principal located, east cloister. She isn't running."],
          ['meridian_radio', 'Azimuth Two, walk her to the fountain. Quietly.'],
        ),
        wait(12),
        radio(['brennan', 'Eyes on. Grey coat by the fountain, two on her.']),
        local(['weiss', "If you're going to shoot me, gentlemen, you might let go of my coat first. It's cashmere."]),
        radio(['okoro', 'Adair, the two on her. Everyone else, make noise.']),
      ],
      complete: interact('ambassador'),
      onComplete: [
        local(
          ['weiss', "Before we go anywhere, Sergeant, I'd like to know whose side you're on. A nod will do."],
          ['weiss', 'Thank you. Now your names. All of them.'],
          ['okoro', 'Okoro. Brennan, Nakamura. The quiet one is Adair. Nadia Farouk sent us.'],
          ['weiss', 'Then she was right about the rest of it too. How inconvenient.'],
        ),
      ],
    },
    {
      id: 'hold',
      objective: 'Hold the courtyard until Farouk reaches the ramp',
      marker: 'courtyard',
      onStart: [
        checkpoint(),
        music('combat'),
        wave('courtyard', 12, 5),
        wave('embassy', 6, 10),
        wave('courtyard', 2, 25, 'heavy'),
        radio(
          ['okoro', 'Principal secure. Tally, we need the van.'],
          ['meridian_radio', 'All Azimuth, embassy courtyard. Kill team is not answering. Datum, who are these people?'],
          ['farouk', 'Every grey jacket in the district just turned toward you.'],
          ['okoro', 'How long to the garage ramp?'],
          ['farouk', 'Ninety seconds, if the lights are kind.'],
          ['brennan', "It's a curfew. Every light's green and nobody's driving."],
          ['farouk', 'Then eighty.'],
        ),
        local(
          ['okoro', 'Ambassador. Behind the fountain, head down.'],
          ['weiss', "I've been shot at by better-dressed men than these, Captain."],
        ),
        wait(20),
        radio(
          ['brennan', 'Heavy, north arch! Big lad, bigger gun.'],
          ['okoro', 'Frag him.'],
          ['brennan', 'Frag out.'],
        ),
      ],
      complete: survive(80),
      onComplete: [
        radio(
          ['farouk', "I'm on the ramp. Engine's running, and I would like to stop being here."],
          ['okoro', 'Moving.'],
        ),
      ],
    },
    {
      id: 'exfil',
      objective: "Get the ambassador to Farouk's van",
      marker: 'garage',
      onStart: [
        music('action'),
        spawn('garage', 4, { alert: true }),
        local(
          ['okoro', 'Adair leads. Ambassador behind me. Mule, rear.'],
          ['weiss', 'Captain, may I ask who you work for?'],
          ['okoro', 'As of yesterday, nobody.'],
          ['weiss', 'Good. Then nobody will object if I come with you.'],
        ),
        wait(8),
        radio(['brennan', 'Contact, ramp! Two, shutter side.']),
      ],
      complete: all(reach('garage', 8), killAll('garage')),
    },
    {
      id: 'van',
      objective: 'Get in the van',
      marker: 'garage',
      onStart: [
        music('somber'),
        local(
          ['farouk', "In. Down. Ambassador, there's a blanket. It's clean. Mostly."],
          ['weiss', 'Thank you, Nadia. You look older than your photographs.'],
          ['farouk', 'So do you.'],
          ['nakamura', 'Seven hundred and twelve people. Twenty-eight hours.'],
          ['okoro', "Then don't waste any of them. Drive."],
        ),
        setFlag('m09_clear'),
      ],
      // The flag is set after the closing lines. Those queue behind any radio traffic still
      // waiting for the voice channel, so cap the wait: a fast player must not stand at the van.
      complete: any(flag('m09_clear'), timer(40)),
    },
  ],
  outro: {
    lines: [
      { speaker: 'weiss', text: 'Seven hundred and twelve. That is the number on the guest list. I signed it.' },
      { speaker: 'okoro', text: "Who else knows the target, ma'am?" },
      { speaker: 'weiss', text: "Now? You, me, and the men who chose it. That isn't enough people to stop a war." },
      { speaker: 'nakamura', text: "The logs reference a meeting. Oh-six-fifteen, the Kronstein Tower. Meridian and 'the client'." },
      { speaker: 'farouk', text: 'Viktor never meets clients. He has people for that.' },
      { speaker: 'nakamura', text: "The client's flying in. Private flight plan, filed from a ministry account." },
      { speaker: 'okoro', text: 'Hale.' },
      { speaker: 'weiss', text: "Then I'd like to be there." },
      { speaker: 'okoro', text: "Ma'am, witnesses usually wait somewhere safe." },
      { speaker: 'weiss', text: "Nowhere is safe until he's in a room with no windows, Captain. I want to hear him say it." },
      { speaker: 'brennan', text: 'I like her.' },
    ],
  },
};

// ---------------------------------------------------------------------------
// M10 — Glass Tower
// ---------------------------------------------------------------------------
const M10 = {
  id: 'm10_glass_tower',
  act: 3,
  title: 'Glass Tower',
  location: 'Kronstein Tower, Novagrad',
  dateline: 'Day 11 — 05:50 local',
  levelId: 'city',
  timeOfDay: 'dawn',
  weather: 'rain',
  briefing: {
    lines: [
      { speaker: 'nakamura', text: 'Flight plan is real. Private helicopter, Kronstein Tower helipad, skids down at oh-six-fifteen. Filed at four this morning from a ministry account.' },
      { speaker: 'okoro', text: 'Whose ministry?' },
      { speaker: 'nakamura', text: 'Ours. Special Programs Directorate. Office of the Deputy Director.' },
      { speaker: 'farouk', text: 'Meridian leases the thirty-first floor through a furniture importer I set up. We never imported a chair.' },
      { speaker: 'okoro', text: "So Hale lands, Sault's people meet him upstairs, and they talk about the weather." },
      { speaker: 'nakamura', text: 'They talk on handsets. Every phone and radio in that tower routes through the lobby core. Put me on the override and I hear all of it.' },
      { speaker: 'weiss', text: "And I'm coming with you." },
      { speaker: 'okoro', text: "Ma'am, we talked about this." },
      { speaker: 'weiss', text: 'We did, Captain. You lost. Tomorrow I stand up in front of thirty-one delegations and accuse a deputy director of treason. I would like to have heard him commit it.' },
      { speaker: 'farouk', text: "She's the only one of us anyone will believe. The rest of us are criminals now." },
      { speaker: 'okoro', text: 'Fine. The ambassador walks behind Mule. Nobody walks in front of Adair.' },
    ],
    intel: [
      'Private helicopter due on the Kronstein Tower helipad at 06:15. Flight plan filed by the Office of the Deputy Director.',
      'Meridian leases floor 31 through a furniture-import shell. Expect the lobby to be held.',
      'Phones and radios in the tower route through the lobby core. The override gives Wire the building.',
      'Ambassador Weiss (PRINCIPAL) travels with the team. She is the case. Keep her alive.',
    ],
    objectives: [
      'Escort Ambassador Weiss to the Kronstein Tower',
      'Open the service garage',
      'Override the lobby core',
      'Record Hale',
    ],
  },
  loadout: { primary: 'rifle', secondary: 'shotgun', grenades: { frag: 2, flash: 2 } },
  playerStart: 'player_start',
  intro: [
    music('tension'),
    enable('embassy_server', false),
    enable('ambassador', false),
    enable('garage_door', false),
    enable('lobby_override', false),
    scene(
      [shot('flyIn', 'avenue', 6), shot('pan', 'tower_lobby', 6), shot('track', 'sp_metro_1', 6),
        shot('closeup', 'player_start', 6, 40)],
      [actor('okoro', 'metro_exit', 'talk'), actor('farouk', 'player_start', 'talk'), actor('brennan', 'sp_metro_1', 'idle'),
        actor('weiss', 'sp_metro_2', 'idle'), actor('nakamura', 'sp_metro_3', 'idle')],
    ),
    cine(
      ['okoro', "WARDEN moving. Rain's holding."],
      ['rhee', 'Gull. Farm strip, sixty out, tarp over the rotor. You call, I come.'],
      ['okoro', 'Summit air defence?'],
      ['rhee', 'Might shoot me. Call anyway.'],
      ['brennan', 'Morning, Gull. Missed you.'],
      ['rhee', 'Missed you less.'],
      ['farouk', 'The van stays here. If I drive past that tower twice, somebody writes down the plate.'],
    ),
    wait(24),
  ],
  steps: [
    {
      id: 'stairs',
      objective: 'Lead the ambassador up to the street',
      marker: 'metro_exit',
      onStart: [
        local(
          ['weiss', 'Staff Sergeant. Is it always this wet?'],
          ['brennan', "Everywhere we go, ma'am. We flooded a desert once. Long story. Mostly not our fault."],
          ['weiss', 'And Sergeant Adair. Does he talk?'],
          ['brennan', 'Not much. He listens. Strange at first. Then you catch yourself telling him things.'],
          ['okoro', 'Quiet on the stairs.'],
        ),
      ],
      complete: reach('metro_exit', 8),
    },
    {
      id: 'avenue',
      objective: 'Move up the avenue under the drone',
      marker: 'avenue',
      onStart: [
        music('stealth'),
        spawn('avenue', 6, { alert: false }),
        caption('[Drone rotors overhead]'),
        radio(
          ['nakamura', "Drone overhead. Police unit, but Meridian's tapped its feed."],
          ['meridian_radio', "Azimuth, Datum. Sweep the avenue, grid four-one. They didn't leave the district."],
          ['okoro', 'Under the awnings. Stay out of its eye.'],
        ),
      ],
      complete: reach('avenue', 10),
    },
    {
      id: 'avenue_fight',
      objective: 'Break the avenue sweep',
      marker: 'avenue',
      onStart: [
        alert('avenue'),
        music('combat'),
        radio(['meridian_radio', 'Datum, visual on the principal. Grey coat, avenue, northbound.']),
        local(['weiss', 'I did ask whether I should change.']),
        radio(['okoro', 'Ambassador, down behind the kiosk. Adair, Mule, push them.']),
      ],
      complete: killAll('avenue'),
      onComplete: [
        checkpoint(),
        radio(
          ['brennan', "Avenue's quiet."],
          ['okoro', "Then it won't be for long. Move."],
        ),
      ],
    },
    {
      id: 'spotters',
      optional: true,
      objective: 'Optional: silence the spotters in the embassy windows',
      marker: 'embassy',
      onStart: [
        spawn('embassy', 3, { enemyType: 'sniper', alert: false }),
        radio(
          ['nakamura', 'Thermals in the embassy. Third floor, three of them, long rifles. Plumb callsigns.'],
          ['okoro', "Spotters. They'll call our route all the way to the tower."],
          ['brennan', 'Unless somebody asks them to stop.'],
        ),
      ],
      complete: killAll('embassy'),
      onComplete: [
        radio(['okoro', 'Spotters down.']),
        local(
          ['weiss', 'That was my office. Third floor.'],
          ['brennan', "Sorry about the windows, ma'am."],
          ['weiss', 'I never liked the view.'],
        ),
      ],
    },
    {
      id: 'courtyard',
      objective: 'Pass through the embassy courtyard',
      marker: 'courtyard',
      onStart: [
        music('somber'),
        local(['weiss', "They've hosed it down. No glass, no casings. Nothing."]),
        radio(['farouk', "Meridian cleans up after itself. It's in the contract. My handwriting."]),
        local(['weiss', "Is there anything in this city you didn't sign, Nadia?"]),
        radio(['farouk', 'The peace accords. Nobody asked me.']),
      ],
      complete: reach('courtyard', 10),
    },
    {
      id: 'shutter',
      objective: 'Open the service garage shutter',
      marker: 'garage',
      onStart: [
        music('tension'),
        enable('garage_door', true),
        spawn('garage', 6, { alert: false }),
        radio(
          ['farouk', "Service ramp runs under the tower to the freight lifts. The shutter's on a local panel."],
          ['okoro', 'Adair, the panel. Mule, cover the ramp.'],
        ),
      ],
      complete: interact('garage_door'),
    },
    {
      id: 'garage',
      objective: 'Clear the garage',
      marker: 'garage',
      onStart: [
        alert('garage'),
        music('combat'),
        radio(
          ['meridian_radio', 'Datum, service level. Shutter alarm. Who opened the shutter?'],
          ['brennan', 'Us. We opened the shutter.'],
        ),
        wait(14),
        caption('[Car alarms]'),
        radio(['okoro', "They're using the cars. Watch under the pillars."]),
        wait(6),
        explosion('sp_garage_4', 4),
        shake(0.6),
        caption('[Fuel tank explodes]'),
        radio(['brennan', 'That one was alarmed and full of petrol.']),
      ],
      complete: killAll('garage'),
      onComplete: [
        checkpoint(),
        radio(
          ['okoro', 'Clear. Freight stairs to the lobby.'],
          ['nakamura', "Lobby's got eight. And a concierge who's doing a very good job of hiding."],
          ['okoro', 'Leave the concierge.'],
        ),
      ],
    },
    {
      id: 'lobby',
      objective: 'Take the lobby',
      marker: 'tower_lobby',
      onStart: [
        spawn('lobby', 8, { alert: true }),
        radio(
          ['meridian_radio', 'Azimuth, hold the lobby. Client is on approach. Nobody goes up.'],
          ['brennan', "'Client.' That's him."],
        ),
        wait(18),
        local(
          ['weiss', "Captain, there's a man behind the reception desk."],
          ['okoro', "That's the concierge, ma'am. He's the only sensible person in the building."],
        ),
      ],
      complete: killAll('lobby'),
      onComplete: [checkpoint()],
    },
    {
      id: 'override',
      objective: 'Override the lobby core before Hale lands',
      marker: 'tower_lobby',
      timeLimit: 100,
      failReason: 'Hale landed and made his call before Wire was on the line.',
      onStart: [
        enable('lobby_override', true),
        music('action'),
        caption('[Rotor noise overhead]'),
        radio(
          ['rhee', 'Gull. Helicopter on your roof approach. Twin engine, civilian paint, no lights.'],
          ['nakamura', "That's him. Adair, the core panel behind reception. I have to be inside before his skids touch."],
          ['okoro', 'Why before?'],
          ['nakamura', "Because he calls in the second he lands. He did it every op. 'Lantern on station.'"],
        ),
      ],
      complete: interact('lobby_override'),
      onComplete: [
        radio(['nakamura', "Core's mine. Every phone, every radio, every lift in the building."]),
      ],
    },
    {
      id: 'record',
      objective: 'Hold the lobby while Wire records',
      marker: 'tower_lobby',
      onStart: [
        music('combat'),
        wave('lobby', 14, 5),
        radio(['nakamura', "Skids down. He's dialling. Recording."]),
        radio(
          ['hale', "Viktor. I'm on the roof. It's raining. You'll tell me that's good luck."],
          ['sault', "I don't believe in luck, Marcus. I believe in weather."],
          ['hale', 'Is it still first light?'],
          ['sault', 'First light tomorrow. You will want to be somewhere with a view of the river.'],
          ['hale', "And the consultancy's fee?"],
          ['sault', 'Paid the hour the hall comes down. As agreed.'],
          ['hale', 'As agreed. Thank you, Viktor. I mean that.'],
          ['sault', 'Your WARDEN people are in your lobby.'],
          ['hale', 'I know where my people are.'],
        ),
        wait(4),
        radio(['meridian_radio', 'All Azimuth, the client is leaving. Hold the stairwells. Nobody goes up.']),
        wait(6),
        radio(
          ['nakamura', 'The consultancy on the ledger. His own voice, his own handset. Keep them off me a little longer.'],
          ['brennan', "Take your time, Wire. We're only being shot at."],
        ),
      ],
      complete: survive(80),
      onComplete: [
        radio(['okoro', 'Lobby holds. Roof. Now.']),
      ],
    },
    {
      id: 'roof',
      objective: 'Get to the roof',
      marker: 'extract',
      onStart: [
        checkpoint(),
        music('action'),
        caption('[Helicopter lifting off]'),
        radio(
          ['rhee', "Gull. Your bird's lifting off the pad."],
          ['brennan', "Boss, he's getting away!"],
          ['okoro', 'Keep climbing.'],
        ),
      ],
      complete: reach('extract', 10),
      onComplete: [
        scene(
          [shot('pan', 'extract', 6), shot('closeup', 'extract', 9, 36), shot('static', 'extract', 6, 28),
            shot('closeup', 'sp_lobby_1', 5, 38), shot('orbit', 'sp_lobby_3', 7)],
          [actor('adair', 'extract', 'idle'), actor('nakamura', 'sp_lobby_3', 'kneel'), actor('brennan', 'sp_lobby_1', 'talk'),
            actor('okoro', 'tower_lobby', 'idle')],
        ),
        music('tension'),
        radio(
          ['hale', "Sergeant Adair. I can see you at the window. I'm sorry it came to this. I truly am."],
          ['hale', "You never argued with me, Sergeant. I always appreciated that. There'll be an inquiry after this, and there's always a version of events."],
          ['hale', "History doesn't remember who pulled the trigger, Sergeant. Only who won."],
          ['brennan', "Is he recruiting you? Now? Adair, don't answer that."],
          ['nakamura', "He doesn't need an answer. That was an open line, Captain. I've got every word, timestamped, next to the call to Sault."],
        ),
        music('somber'),
        radio(
          ['rhee', "He's gone. North-east, low and fast. Past the river. I can't chase him in daylight."],
          ['okoro', 'Let him go.'],
          ['brennan', 'Let him go?'],
          ['okoro', "He's flying away from the only thing that matters. Wire, where's the launch?"],
          ['nakamura', 'Site Meridian. First light tomorrow. Sault said it himself, on the record.'],
        ),
        local(['weiss', "You can see the hall from up here. He'd have had a very good view."]),
      ],
    },
    {
      id: 'lift',
      objective: 'Wait for Gull on the roof',
      marker: 'extract',
      onStart: [
        radio(
          ['okoro', 'Gull, WARDEN. We need a ride off a roof in the middle of a summit.'],
          ['rhee', "Gull. Coming in. If they shoot me, it's been an honour."],
          ['brennan', "If they shoot you, it's been a short flight."],
        ),
        setFlag('m10_clear'),
      ],
      complete: flag('m10_clear'),
    },
  ],
  outro: {
    lines: [
      { speaker: 'weiss', text: "I've listened to it four times. He doesn't hesitate once." },
      { speaker: 'nakamura', text: "Voice print matches every briefing he ever gave us. Metadata goes straight to his handset. It's clean." },
      { speaker: 'okoro', text: "Clean doesn't stop a launcher." },
      { speaker: 'farouk', text: 'Site Meridian is four hundred kilometres north. An old missile base somebody sold as scrap. Viktor bought it through four companies. I signed for two.' },
      { speaker: 'brennan', text: 'Course you did.' },
      { speaker: 'farouk', text: 'The server core runs the defence network and the silo doors. Kill it and the whole site goes deaf and blind.' },
      { speaker: 'rhee', text: 'I can put you down in the valley fog before sunrise. Getting you out is a separate conversation.' },
      { speaker: 'okoro', text: "We'll have it later. Ma'am, you should be somewhere safe tomorrow morning." },
      { speaker: 'weiss', text: "I don't need you to protect me, Captain. I need you to get that recording to a microphone." },
      { speaker: 'weiss', text: 'The plenary opens at seven. I have the floor at ten. I will be in my seat for all of it.' },
      { speaker: 'okoro', text: 'Then the launch has to fail before seven-ten.' },
      { speaker: 'weiss', text: "I'll be in the room, Captain. That's rather the point." },
    ],
  },
};

// ---------------------------------------------------------------------------
// M11 — Dawn Fence
// ---------------------------------------------------------------------------
const M11 = {
  id: 'm11_dawn_fence',
  act: 3,
  title: 'Dawn Fence',
  location: 'Site Meridian, northern steppe',
  dateline: 'Day 12 — 05:05 local',
  levelId: 'facility',
  timeOfDay: 'dawn',
  weather: 'fog',
  briefing: {
    lines: [
      { speaker: 'farouk', text: 'Site Meridian. It was built to launch missiles. Then somebody sold it as surplus, and it turns out it still can.' },
      { speaker: 'farouk', text: 'Fence, motor pool, hangar. The server core is under the old command block. Cameras, turrets, the silo doors. All of it runs through there.' },
      { speaker: 'nakamura', text: 'Kill the core and the site goes blind and deaf. The silo doors fail open, which is a terrible design.' },
      { speaker: 'farouk', text: 'It was cheaper.' },
      { speaker: 'okoro', text: 'Launch window?' },
      { speaker: 'nakamura', text: 'Seven-ten. Sunrise plus forty. Ten minutes after the plenary opens. Under six minutes to the hall.' },
      { speaker: 'okoro', text: 'And the fog?' },
      { speaker: 'nakamura', text: "Off the valley by half six. Until then their cameras can't see past the wire." },
      { speaker: 'okoro', text: 'Then we use it while they wait for it to lift.' },
      { speaker: 'farouk', text: "Viktor will be there, and he'll be on the open channel. He likes to talk to people before he fights them." },
      { speaker: 'okoro', text: 'Then he can talk. Nobody answers him.' },
      { speaker: 'weiss', text: "I'm in the delegates' hotel. The recording hasn't left my hand. I'll be in my seat at seven, Captain. I'd like the seat to still be there at ten." },
    ],
    intel: [
      'Site Meridian: a former strategic missile base on the northern steppe, bought through four shell companies.',
      'The server core runs cameras, turrets and silo doors. If it dies, the silo doors fail open.',
      'Valley fog holds until about 06:30. Launch window opens at 07:10.',
      'Gull is holding at the river with fuel for one lift.',
      'Expect Viktor Sault on open channels. Do not respond.',
    ],
    objectives: [
      'Cut through the perimeter fence',
      'Cross the motor pool under the fog',
      'Override the server core',
      'Hold the core until the network dies',
    ],
  },
  loadout: { primary: 'rifle', secondary: 'pistol', grenades: { frag: 3, flash: 2 } },
  playerStart: 'player_start',
  intro: [
    music('stealth'),
    enable('core_override', false),
    enable('launch_abort', false),
    enable('silo_charge', false),
    scene(
      [shot('flyIn', 'perimeter', 6), shot('track', 'player_start', 6), shot('pan', 'motor_pool', 5),
        shot('closeup', 'perimeter_cut', 6, 40)],
      [actor('okoro', 'player_start', 'talk'), actor('brennan', 'perimeter', 'idle'), actor('nakamura', 'perimeter_cut', 'kneel')],
    ),
    cine(
      ['rhee', "Gull. You're down. Taking her back to the river and switching everything off."],
      ['brennan', "Gull, if we don't come back, the tarp's yours."],
      ['rhee', 'Always was.'],
      ['okoro', "WARDEN, fog's on the ground. Single file to the wire. Adair has point."],
      ['nakamura', 'Visibility thirty metres and falling. Their cameras are worse off than we are.'],
    ),
    wait(23),
  ],
  steps: [
    {
      id: 'approach',
      objective: 'Reach the perimeter fence',
      marker: 'perimeter',
      onStart: [
        spawn('perimeter', 3, { alert: false }),
        wait(8),
        radio(
          ['farouk', 'Sensor tower on your left. Nobody in it. They stopped manning towers when they bought cameras.'],
          ['nakamura', 'And in about ten minutes the cameras are mine.'],
        ),
      ],
      complete: reach('perimeter', 8),
    },
    {
      id: 'cut',
      objective: 'Cut the fence',
      marker: 'perimeter',
      onStart: [
        radio(
          ['okoro', "Adair, cut it. Low and wide, we're carrying a lot."],
          ['brennan', "Speak for yourself. I'm carrying everything."],
        ),
      ],
      complete: interact('perimeter_cut'),
      onComplete: [
        radio(['brennan', "We're through. Somebody's going to find that hole and feel very silly."]),
      ],
    },
    {
      id: 'fence_patrol',
      optional: true,
      objective: 'Optional: drop the fence patrol before they find the hole',
      marker: 'perimeter',
      onStart: [
        radio(
          ['nakamura', 'Patrol on the fence road. They walk it every six minutes, give or take a cigarette.'],
          ['okoro', 'Your call, Adair. Quietly, if you do it.'],
        ),
      ],
      complete: killAll('perimeter'),
      onComplete: [radio(['okoro', 'Clean. Keep moving.'])],
    },
    {
      id: 'fog',
      objective: 'Reach the hangar before the fog lifts',
      marker: 'hangar',
      timeLimit: 200,
      failReason: 'The fog lifted with WARDEN in the open.',
      onStart: [
        checkpoint(),
        music('tension'),
        spawn('motor', 6, { alert: false }),
        radio(
          ['rhee', "Gull. Wind's turning on the river. Fog's going early. Three minutes, maybe less."],
          ['okoro', "Motor pool, then the hangar. Don't stop to admire the trucks."],
          ['farouk', 'Fuel bowsers are parked nose-out. Viktor always wants to be able to leave in a hurry. He never does.'],
        ),
        wait(22),
        radio(
          ['sault', "Good morning, WARDEN. I'm told there's a hole in my fence."],
          ['sault', 'Fewer of you than at the pass, I see. I lost nine men on that mountain, Captain. You lost one. I find I have stopped counting that as a win.'],
          ['okoro', 'Nobody answers him.'],
          ['sault', "That's all right. I've always done most of the talking."],
        ),
      ],
      complete: reach('hangar', 10),
      onComplete: [
        checkpoint(),
        radio(['okoro', 'Inside. Breathe.']),
      ],
    },
    {
      id: 'hangar',
      objective: 'Clear the hangar',
      marker: 'hangar',
      onStart: [
        spawn('hangar', 6, { alert: true }),
        music('combat'),
        radio(
          ['meridian_radio', 'Datum, hangar. Movement at the side door. Lights. Lights!'],
          ['brennan', 'Oh good. Lights.'],
        ),
        wait(16),
        radio(
          ['sault', "There's nothing in the hangar worth the trouble, Captain. CASSIUS left it a week ago."],
          ['nakamura', "He's not lying. Tyre tracks run out the far doors toward the silo road."],
        ),
        wait(8),
        explosion('sp_hangar_5', 5),
        shake(0.8),
        caption('[Fuel bowser explodes]'),
        radio(
          ['brennan', "That one's on me."],
          ['okoro', "Everything's on you, Mule."],
        ),
      ],
      complete: killAll('hangar'),
      onComplete: [checkpoint(), music('tension')],
    },
    {
      id: 'core_block',
      objective: 'Get into the command block',
      marker: 'server_core',
      onStart: [
        spawn('core', 6, { alert: false }),
        radio(
          ['farouk', "Command block. The core is two floors down. You'll hear the cooling fans before you see it."],
          ['sault', 'Nadia. You always kept such good books. I should have kept you closer.'],
          ['farouk', 'You kept me close enough to see everything, Viktor.'],
          ['okoro', 'Tally.'],
          ['farouk', 'I know. Nobody answers him.'],
        ),
      ],
      complete: reach('server_core', 10),
    },
    {
      id: 'core_fight',
      objective: 'Clear the server core',
      marker: 'server_core',
      onStart: [
        alert('core'),
        music('combat'),
        radio(
          ['meridian_radio', "Datum, contact at the core! They're inside the wire. Who are these people?"],
          ['okoro', "Push the floor. Don't let them get between us and the cabinets."],
        ),
      ],
      complete: killAll('core'),
      onComplete: [
        checkpoint(),
        radio(['brennan', "Core's clear. It's freezing in here."]),
      ],
    },
    {
      id: 'override',
      objective: 'Override the server core',
      marker: 'server_core',
      onStart: [
        enable('core_override', true),
        radio(['nakamura', 'Black cabinets, cold air, one green light. Adair, uplink in the lowest bay. Not the red one. Never the red one.']),
      ],
      complete: interact('core_override'),
    },
    {
      id: 'hold_core',
      objective: 'Hold the core while the network dies',
      marker: 'server_core',
      onStart: [
        music('combat'),
        wave('core', 10, 6),
        wave('hangar', 6, 11),
        radio(
          ['nakamura', "Kill command's in. It shuts down one subsystem at a time. Ninety seconds, if nobody pulls my plug."],
          ['meridian_radio', 'All Azimuth, the core has lost the turret net. Everyone to the command block.'],
          ['sault', 'That was well done, Captain.'],
        ),
        wait(18),
        radio(
          ['nakamura', 'Cameras down. Turrets down.'],
          ['brennan', "And here's everyone who was watching them."],
        ),
        wait(18),
        radio(
          ['nakamura', 'Door controllers going. Silo doors failing open. Told you. Terrible design.'],
          ['farouk', 'Still cheaper.'],
        ),
        wait(12),
        radio(
          ['sault', 'Do you know what I miss about the army, Captain? Everyone knew the war would end. That was the point of fighting it.'],
          ['sault', 'Nobody in my business wants an ending anymore. Neither do the people who pay us.'],
          ['brennan', 'Is he... all right?'],
          ['farouk', 'No. Not for years.'],
        ),
      ],
      complete: survive(90),
      onComplete: [
        radio(['nakamura', "Core's dead. Site Meridian is blind, deaf and wide open."]),
      ],
    },
    {
      id: 'fallback',
      objective: "Fall back to the fence for Gull's supply drop",
      marker: 'perimeter',
      onStart: [
        checkpoint(),
        music('action'),
        spawn('motor', 4, { alert: true }),
        radio(
          ['okoro', "Gull, WARDEN. Core's down. We're nearly dry. Bring the big bag to the fence."],
          ['rhee', 'Gull. Engines on. Six minutes.'],
          ['brennan', "The big bag. Finally. I've missed the big bag."],
        ),
        wait(14),
        radio(
          ['meridian_radio', 'All Azimuth, fall back to the silo. Let them have the fence.'],
          ['okoro', "He's pulling his people in tight."],
          ['farouk', "He's not defending the site anymore. Only the launch."],
        ),
      ],
      complete: reach('perimeter', 10),
    },
    {
      id: 'first_light',
      objective: 'Rearm at the fence',
      marker: 'perimeter',
      onStart: [
        music('somber'),
        scene(
          [shot('dolly', 'player_start', 6), shot('pan', 'silo', 5), shot('closeup', 'launch_control', 7, 34),
            shot('closeup', 'perimeter', 3, 38)],
          [actor('rhee', 'player_start', 'idle'), actor('okoro', 'perimeter', 'talk'), actor('nakamura', 'perimeter_cut', 'kneel'),
            actor('brennan', 'sp_perimeter_2', 'aim'), actor('sault', 'launch_control', 'talk')],
        ),
        radio(
          ['rhee', "Gull. On the ground. Kit's on the skid. Take what you can carry and some you can't."],
          ['nakamura', "Fog's lifting. I can see the silo doors from here. They're open."],
          ['sault', "Captain. It's first light. Thank you for coming yourselves. I would have hated it to be strangers."],
          ['okoro', 'Load up. We go in ten.'],
        ),
        setFlag('m11_clear'),
      ],
      complete: flag('m11_clear'),
    },
  ],
  outro: {
    lines: [
      { speaker: 'okoro', text: 'Ten minutes. Eat something. Check every magazine twice.' },
      { speaker: 'brennan', text: "I've got the big bag, the big gun and a muesli bar older than Wire." },
      { speaker: 'nakamura', text: "Everything in this unit is older than me. I've made my peace with it." },
      { speaker: 'farouk', text: 'I used to bring Viktor his coffee in that launch bunker. Black, two sugars. He thanked me every time.' },
      { speaker: 'okoro', text: 'Does that change anything?' },
      { speaker: 'farouk', text: 'No. I just wanted somebody to know it.' },
      { speaker: 'rhee', text: "Fuel for one lift. I'll stay close." },
      { speaker: 'brennan', text: "Sparrow would've called the wind by now. Every time. Even when there wasn't any." },
      { speaker: 'okoro', text: 'He would.' },
      { speaker: 'okoro', text: 'Sergeant. Last one. Stay on my shoulder.' },
    ],
  },
};

// ---------------------------------------------------------------------------
// M12 — Black Meridian
// ---------------------------------------------------------------------------
const M12 = {
  id: 'm12_black_meridian',
  act: 3,
  title: 'Black Meridian',
  location: 'Site Meridian, silo road',
  dateline: 'Day 12 — 06:40 local',
  levelId: 'facility',
  timeOfDay: 'day',
  weather: 'clear',
  briefing: {
    lines: [
      { speaker: 'okoro', text: 'Last one. Listen.' },
      { speaker: 'nakamura', text: "Launch control is the bunker on the silo road. Countdown's local. Six-stage abort, and somebody's hands have to stay on that console for all six." },
      { speaker: 'okoro', text: "Adair's hands." },
      { speaker: 'nakamura', text: 'They will feel me the second I start. Everything they have left comes to that bunker.' },
      { speaker: 'farouk', text: "If the abort holds, Viktor goes down to the silo with his key and raises it by hand. I've watched him drill it a hundred times." },
      { speaker: 'okoro', text: 'Then Mule puts a charge on the erector. Nobody launches anything off a pile of scrap.' },
      { speaker: 'farouk', text: "He'll be on the silo floor. He won't run. He's never known how." },
      { speaker: 'weiss', text: "Captain. Thirty-one delegations are finding their seats. I have the floor at ten, and I would like there to be a floor." },
      { speaker: 'okoro', text: "There will be, ma'am." },
      { speaker: 'weiss', text: "I'm told one doesn't hold soldiers to promises." },
      { speaker: 'okoro', text: 'Hold me to this one.' },
    ],
    intel: [
      'Launch window opens at 07:10. CASSIUS is fuelled and on its erector in the covered silo.',
      'Launch control abort: six stages, continuous console access. Every Meridian contractor on site will come to you.',
      'Sault carries a manual launch key. Disable the erector on the silo floor.',
      'Site defences are down after the core override. The silo doors are open.',
      'The plenary opens at 07:00. Ambassador Weiss has the floor at 10:00.',
    ],
    objectives: [
      'Fight through to launch control',
      'Abort the launch',
      'Disable the erector',
      'Get out of the silo',
    ],
  },
  loadout: { primary: 'lmg', secondary: 'shotgun', grenades: { frag: 3, flash: 2 } },
  playerStart: 'player_start',
  intro: [
    music('action'),
    enable('perimeter_cut', false),
    enable('core_override', false),
    enable('launch_abort', false),
    enable('silo_charge', false),
    scene(
      [shot('flyIn', 'motor_pool', 6), shot('closeup', 'player_start', 4, 40), shot('dolly', 'perimeter', 4),
        shot('closeup', 'launch_control', 8, 34), shot('pan', 'silo', 3)],
      [actor('okoro', 'perimeter', 'talk'), actor('brennan', 'player_start', 'idle'), actor('nakamura', 'perimeter_cut', 'kneel'),
        actor('sault', 'launch_control', 'talk')],
    ),
    cine(
      ['rhee', "Gull. Lifting. I'll hold south of the fence. One lift, whenever you want it."],
      ['brennan', "Big bag. Big gun. Nobody talk to me, I'm happy."],
      ['okoro', "Fog's gone. They'll see us coming. Let them."],
      ['sault', "It's a beautiful morning for it, Captain. You can see the mountains from my window. I am sorry it has to be this one."],
      ['brennan', 'Stay by the window, then.'],
    ),
    wait(25),
    radio(
      ['okoro', 'Mule.'],
      ['brennan', 'Sorry, boss. It slipped out.'],
    ),
  ],
  steps: [
    {
      id: 'motor',
      objective: 'Fight through the motor pool',
      marker: 'motor_pool',
      onStart: [
        spawn('motor', 6, { alert: true }),
        radio(
          ['meridian_radio', 'Datum, motor pool! Contact front, four or five, coming through the wire!'],
          ['okoro', 'Use the trucks. Truck to truck.'],
        ),
      ],
      complete: killAll('motor'),
      onComplete: [radio(['okoro', "Motor pool's ours. Hangar."])],
    },
    {
      id: 'hangar',
      objective: 'Clear the hangar',
      marker: 'hangar',
      onStart: [
        spawn('hangar', 6, { alert: true }),
        radio(
          ['nakamura', "They've pulled a section back into the hangar. It's a choke. They want us slow."],
          ['okoro', "Then don't be slow."],
        ),
      ],
      complete: all(reach('hangar', 10), killAll('hangar')),
      onComplete: [
        checkpoint(),
        radio(
          ['brennan', 'Hangar clear. Still smells like the last time.'],
          ['okoro', 'The last time was an hour ago.'],
        ),
      ],
    },
    {
      id: 'uplink',
      optional: true,
      objective: "Optional: recover Wire's uplink from the server core",
      marker: 'server_core',
      onStart: [
        spawn('core', 3, { alert: false }),
        radio(
          ['nakamura', "Small favour. My uplink's still in the core. Six weeks of Meridian handshakes on it."],
          ['okoro', "That's not a small favour, Wire."],
          ['nakamura', "It's a small object."],
        ),
      ],
      complete: reach('server_core', 6),
      onComplete: [
        { type: 'giveAmmo' },
        radio(
          ['nakamura', "You got it. It's scratched. I don't care. Thank you."],
          ['brennan', "Ammo locker back there too. Help yourself, they're not using it."],
        ),
      ],
    },
    {
      id: 'launch',
      objective: 'Storm launch control',
      marker: 'launch_control',
      onStart: [
        music('combat'),
        spawn('launch', 6, { alert: true }),
        radio(
          ['meridian_radio', "All Azimuth, they're on the silo road. Every post to launch control."],
          ['sault', "Launch control first. Of course. You're careful, Captain. I've always liked that about you."],
          ['okoro', "Blast door's open. They haven't had time to shut it."],
        ),
      ],
      complete: all(reach('launch_control', 10), killAll('launch')),
      onComplete: [
        checkpoint(),
        radio(['okoro', "Bunker's clear. Wire, you're up."]),
      ],
    },
    {
      id: 'abort',
      objective: 'Abort the launch',
      marker: 'launch_control',
      timeLimit: 150,
      failReason: 'CASSIUS launched toward the summit hall.',
      onStart: [
        enable('launch_abort', true),
        music('action'),
        wave('launch', 12, 6),
        radio(
          ['nakamura', "Console's live. Adair, hands on the board and keep them there. I'll walk the stages."],
          ['meridian_radio', "Datum, launch control is breached. Sequence is protected. Silo, stand by for manual."],
          ['sault', "You're welcome to try, Sergeant. It's a good system. I paid a great deal for it."],
        ),
        wait(10),
        caption('[Reinforcements, hangar side]'),
        radio(
          ['brennan', "They're coming up through the hangar. Lots of them."],
          ['brennan', 'Not for long. I left them something on the bowsers.'],
        ),
        wait(2),
        explosion('hangar', 6),
        shake(0.7),
        caption('[Hangar fuel store detonates]'),
        wait(18),
        radio(['nakamura', "They're fighting me for it. Someone in the silo is re-entering codes by hand. Stay on the console, Adair."]),
      ],
      complete: interact('launch_abort'),
      onComplete: [
        music('tension'),
        scene(
          [shot('closeup', 'launch_abort', 4, 36), shot('orbit', 'launch_abort', 6), shot('pan', 'silo', 5)],
          [actor('adair', 'launch_abort', 'idle'), actor('nakamura', 'sp_launch_6', 'kneel'), actor('okoro', 'sp_launch_5', 'aim'),
            actor('brennan', 'sp_launch_4', 'aim')],
        ),
        radio(
          ['nakamura', "Abort's in. Countdown's frozen. It's frozen!"],
          ['nakamura', "No. No, no. Silo's gone to local. Manual key. They're raising the erector anyway."],
          ['farouk', 'I told you. By hand.'],
          ['okoro', 'Silo. Everyone. Now.'],
        ),
      ],
    },
    {
      id: 'silo',
      objective: 'Get down to the silo floor',
      marker: 'silo',
      onStart: [
        checkpoint(),
        music('combat'),
        spawn('silo', 8, { alert: true }),
        radio(['sault', 'You stopped the clock, Captain. Clocks are only a convenience.']),
        caption('[Hydraulics groaning below]'),
        radio(['okoro', 'Down the ramp. Fast.']),
      ],
      complete: reach('silo', 12),
    },
    {
      id: 'charge',
      objective: 'Plant the charge before the erector locks',
      marker: 'silo',
      timeLimit: 120,
      failReason: 'The erector locked vertical. Sault turned the key.',
      onStart: [
        enable('silo_charge', true),
        music('action'),
        radio(
          ['nakamura', "Erector's at forty degrees. When it locks vertical, his key works. Two minutes. Less if he's good at this."],
          ['okoro', "He's good at this."],
          ['brennan', 'Adair, my charge, your hands. Base plate, where the rams meet the frame. Four seconds of not getting shot.'],
        ),
        wait(40),
        radio(
          ['nakamura', 'Seventy degrees.'],
          ['okoro', 'Rook. Now.'],
        ),
      ],
      complete: interact('silo_charge'),
      onComplete: [
        radio(
          ['brennan', "Charge is on. It's sitting right on the ram valve."],
          ['nakamura', "Erector's stalled at eighty. He can't lock it with that in the way."],
          ['okoro', "Then he'll come and take it off. Hold the frame."],
          ['sault', 'Yes. I will.'],
        ),
      ],
    },
    {
      id: 'final',
      objective: 'Keep them off the erector',
      marker: 'silo',
      onStart: [
        checkpoint(),
        music('combat'),
        wave('final', 16, 4),
        wave('final', 2, 30, 'heavy'),
        radio(
          ['meridian_radio', 'All Meridian, silo floor. Clear the frame. Clear the frame!'],
          ['brennan', "That's everyone. That's absolutely everyone."],
        ),
        wait(18),
        radio(
          ['sault', 'They asked me to speak at one of these summits once, Captain. Private security in post-conflict environments.'],
          ['sault', 'I said no. I never liked rooms with only one way out.'],
        ),
        wait(16),
        radio(
          ['okoro', "Contact, gantry! That's him. That's Sault."],
          ['brennan', "He's coming down himself."],
        ),
        wait(14),
        caption('[Single shot, gantry]'),
        shake(0.3),
        radio(['okoro', 'Sault is down. Wounded. Keep them off the frame!']),
      ],
      complete: survive(75),
      onComplete: [
        music('somber'),
        radio(
          ['meridian_radio', 'Actual is down. Actual is down. Datum, anyone. Who are these people?'],
          ['nakamura', "That's the last of them. Nobody's moving up there."],
        ),
      ],
    },
    {
      id: 'sault',
      objective: 'Check on Sault',
      marker: 'silo',
      onStart: [
        scene(
          [shot('dolly', 'silo', 5), shot('closeup', 'silo', 10, 32), shot('static', 'silo', 3, 26)],
          [actor('sault', 'silo', 'kneel'), actor('okoro', 'sp_silo_2', 'kneel'), actor('brennan', 'sp_silo_8', 'idle'),
            actor('nakamura', 'sp_final_2', 'idle'), actor('adair', 'sp_final_8', 'idle')],
        ),
        local(
          ['sault', "Captain Okoro. Forgive me if I don't get up."],
          ['okoro', 'Stay still.'],
          ['sault', 'Did it go up?'],
          ['okoro', 'No.'],
          ['sault', 'Good.'],
          ['sault', 'You were on time. For once.'],
        ),
        wait(3),
        scene(
          [shot('closeup', 'silo', 4, 30), shot('orbit', 'silo', 6)],
          [actor('sault', 'silo', 'dead'), actor('okoro', 'sp_silo_2', 'kneel'), actor('brennan', 'sp_silo_8', 'idle'),
            actor('nakamura', 'sp_final_2', 'idle'), actor('adair', 'sp_final_8', 'idle')],
        ),
        local(['brennan', "He's gone."]),
        radio(
          ['farouk', 'Did he say anything?'],
          ['okoro', 'He asked if it went up.'],
          ['farouk', 'Of course he did.'],
        ),
        setFlag('sault_down'),
      ],
      complete: flag('sault_down'),
      onComplete: [checkpoint()],
    },
    {
      id: 'out',
      objective: 'Get out of the silo',
      marker: 'extract',
      onStart: [
        music('tension'),
        radio(
          ['okoro', "Up and out. Mule, when we're clear, you bring it down."],
          ['brennan', 'With pleasure. Real, actual pleasure.'],
        ),
      ],
      complete: reach('extract', 10),
      onComplete: [
        // One scene for the demolition and the last exchange: the `lz` lines queue straight
        // after this list's, so the final two shots play under them.
        scene(
          [shot('closeup', 'sp_final_9', 3.5, 40), shot('static', 'silo', 5.5), shot('closeup', 'sp_final_9', 5, 40),
            shot('orbit', 'extract', 13), shot('dolly', 'extract', 7, 50)],
          [actor('brennan', 'sp_final_9', 'idle'), actor('okoro', 'extract', 'talk'), actor('nakamura', 'sp_silo_5', 'kneel')],
        ),
        radio(['brennan', 'Everybody clear? Firing.']),
        wait(1),
        explosion('silo', 8),
        shake(1),
        caption('[The erector collapses into the silo]'),
        radio(
          ['nakamura', "Erector's gone. CASSIUS is in pieces at the bottom of a very deep hole."],
          ['brennan', "Best thing I've ever blown up. I'm putting it on my wall."],
        ),
      ],
    },
    {
      id: 'lz',
      objective: 'Hold at the LZ',
      marker: 'extract',
      onStart: [
        music('somber'),
        radio(
          ['okoro', "Gull, WARDEN. It's done. Hold at the river. We'll call you in."],
          ['rhee', 'Gull. Copy. No rush.'],
          ['brennan', 'No rush. Never heard him say that.'],
          ['okoro', "He's never had cause."],
          ['nakamura', "Seven-ten. The hall's still there. They're all still in their seats, and not one of them knows."],
        ),
        wait(2),
        setFlag('m12_done'),
        { type: 'complete' },
      ],
      complete: flag('m12_done'),
    },
  ],
  // Debrief at the LZ. The campaign epilogue (meta.js) picks up from the summit feed.
  outro: {
    lines: [
      { speaker: 'nakamura', text: "I've got the summit feed. Plenary's in session. Translators on channel two, room mic on one." },
      { speaker: 'brennan', text: 'Which one has the sound?' },
      { speaker: 'nakamura', text: 'Both, Mule. That is how channels work.' },
      { speaker: 'farouk', text: "Viktor's people are throwing their rifles in the river at the south gate. Forty at least. Nobody has told them where to go." },
      { speaker: 'okoro', text: 'Let them go.' },
      { speaker: 'brennan', text: 'Boss. Sault. Do we bring him up?' },
      { speaker: 'farouk', text: 'No. Leave him where he is. He picked the room.' },
      { speaker: 'rhee', text: 'Gull. Holding at the river. Call when you want me.' },
      { speaker: 'okoro', text: 'Not yet.' },
      { speaker: 'nakamura', text: "Ten o'clock. They're back from the recess. Weiss is at the podium." },
    ],
  },
};

export const ACT3 = [M09, M10, M11, M12];
