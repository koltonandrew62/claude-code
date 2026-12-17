// Combat barks. Owned by the Story lead (ST0).
// Contract (docs/CONTRACTS.md, Barks): BARKS = { enemy:{...}, player:{...}, squad:{...} },
// each category an array of strings.
//
// Voice notes:
// - enemy: Meridian contractors. Ex-soldiers from a dozen armies, radio-procedural, calm
//   until they are not. Surveying callsigns on their net (DATUM, AZIMUTH, PLUMB, TRAVERSE).
//   Never cartoonish, never taunting for the sake of it.
// - player: Sgt. Rook Adair. Procedural only, one to four words. He does not volunteer
//   an opinion until the epilogue, so player barks never carry one.
// - squad: BARKS.squad is written for Capt. Okoro (default speaker 'okoro').
//   SQUAD_BARKS holds per-speaker sets for consumers that can pick the speaker.

export const BARKS = {
  enemy: {
    spotted: [
      'Contact, contact. One hostile, moving.',
      'Eyes on. He\'s in the open.',
      'There, by the wall. Engaging.',
      'Contact front. Not one of ours.',
      'Datum, contact. Movement in my sector.',
      'I see him. Low and left.',
      'Hostile, fifty metres, going to ground.',
      'That\'s not a patrol. That\'s a team.',
      'Got him. Light him up.',
      'One shooter, dark kit, no markings.',
      'He\'s here. On me, on me.',
      'Contact. Where\'s my support?',
      'Movement on the high ground. Shooter.',
    ],
    lost: [
      'Lost him. Anyone?',
      'No visual. Say his last position.',
      'He\'s gone to ground somewhere.',
      'I had him by the trucks. Now nothing.',
      'Where did he go? Talk to me.',
      'Lost contact. Hold your sectors.',
      'He\'s moving. I can\'t see where.',
      'Nothing on my side.',
      'Check left. He was left.',
      'Somebody tell me they\'ve still got him.',
      'Gone. Like he was never there.',
      'Stay sharp. He\'s still in here.',
    ],
    reloading: [
      'Changing mag.',
      'Reloading, cover me.',
      'Mag out. Give me five seconds.',
      'I\'m dry. Reloading.',
      'Cover. Changing.',
      'Loading. Watch my side.',
      'Out. Changing over.',
      'Need a second. Reloading.',
      'Stoppage. Clearing it.',
      'Reloading. Keep him busy.',
      'Last one in. Make it count.',
    ],
    grenade: [
      'Grenade. Move.',
      'Frag, get clear.',
      'Grenade, by your feet.',
      'Throwing. Heads down.',
      'Frag out, frag out.',
      'Grenade! Back, back.',
      'Bang out.',
      'Down! Grenade.',
      'He\'s throwing. Clear the room.',
      'Explosive, left side.',
      'Cooking one. Watch.',
      'Smoke him out. Frag.',
    ],
    hurt: [
      'I\'m hit.',
      'Hit. I\'m hit.',
      'Took one in the vest.',
      'Arm\'s bad. I can still shoot.',
      'Christ, that hurt.',
      'Hit. Still in it.',
      'I\'m bleeding here.',
      'Do we have a medic? Anyone?',
      'Leg. It\'s my leg.',
      'Hit, but I\'m fine. I\'m fine.',
      'Bastard got me.',
      'Plate stopped it. Mostly.',
    ],
    flank: [
      'Flank left. Go now.',
      'Take two and go right. I\'ll hold him.',
      'Moving around. Keep him looking at you.',
      'Flanking. Don\'t shoot me on the way.',
      'Get behind him.',
      'Right side, through the gap. Move.',
      'I\'m going wide. Watch for me.',
      'Pin him. I\'m swinging round.',
      'Azimuth, push the flank.',
      'Cut him off from the back.',
      'Two of you, left side. Quietly.',
      'He can\'t watch both sides. Split.',
    ],
    suppress: [
      'Suppressing.',
      'Keep his head down.',
      'Put rounds on that corner.',
      'Covering fire. Go.',
      'Pin him. Don\'t let him breathe.',
      'Firing. Move while I\'m firing.',
      'Keep it on him.',
      'Hose that position.',
      'Rate of fire. Rate of fire.',
      'Shoot the cover. He\'ll stay behind it.',
      'Suppressing, push up.',
      'Fix him there.',
    ],
    allyDown: [
      'Man down.',
      'We lost Petrov.',
      'Dimas is down. He\'s not moving.',
      'Datum, man down. Man down.',
      'They got Hendricks.',
      'He\'s gone. Leave him.',
      'One of ours is down. Watch that angle.',
      'Varga. Varga, talk to me.',
      'Head shot. Don\'t go out there.',
      'That\'s two. That\'s two of us.',
      'We\'re losing people. Who are these guys?',
      'Lost one. Mark the position.',
      'Mendes is down. Someone get his rifle.',
    ],
    idle: [
      'Four more days of this and I\'m buying a boat.',
      'You hear back about the bonus?',
      'Radio check. Nothing, as usual.',
      'My feet have not been dry since Tuesday.',
      'If command calls again, I\'m asleep.',
      'Anyone been told where we go after this?',
      'They pay us to stand here. Fine. I\'ll stand.',
      'Who\'s got a light?',
      'This is not what the recruiter said.',
      'Sector clear. Same as the last forty times.',
      'Stop humming.',
      'Somebody said the old man is on site. Look busy.',
      'Funny thing. Paperwork on this job is always clean.',
      'Datum, post four. All quiet. Out.',
    ],
    alerted: [
      'Something\'s off. Check it.',
      'Did you hear that?',
      'Hold up. Movement.',
      'Datum, something in my sector. Checking.',
      'That wasn\'t the wind.',
      'Weapons up. Someone\'s here.',
      'Somebody kill that light.',
      'Stay put. I\'m looking.',
      'Hey. Who\'s there?',
      'Wake up, everyone. We\'ve got something.',
      'Was that you? Answer me.',
      'Post three\'s gone quiet. Go and look.',
    ],
    search: [
      'Spread out. Check every corner.',
      'He\'s close. Slow down.',
      'Check under the trucks.',
      'Clear left. Moving.',
      'Nothing here. Next room.',
      'Pair up. Nobody goes alone.',
      'Look for boot prints.',
      'Torches on. Sweep it.',
      'He can\'t have gone far.',
      'Clear. Clear. Where are you?',
      'Check the roof line.',
      'Sweep it and call it in. Every room.',
    ],
    retreat: [
      'Falling back.',
      'Back to the second line. Go.',
      'Pull back, we\'re getting chewed up.',
      'Datum, we\'re withdrawing. Say alternate.',
      'Not paid enough for this. Moving back.',
      'Fall back to the vehicles.',
      'Break contact. Break contact.',
      'Back up. Regroup on me.',
      'I\'m moving. Cover me.',
      'Leave the kit. Just go.',
      'Collapse to the inner position.',
      'Pull out. They\'re too good.',
    ],
    // Not contractual; kept from the original stub for AI death vocalisations.
    death: [
      'No. No...',
      'Wait...',
      'Oh.',
      'Not here...',
      'Tell them...',
      'Hit... bad...',
      'Cold. It\'s cold.',
      'Mum...',
    ],
  },

  player: {
    reload: [
      'Reloading.',
      'Changing.',
      'Mag.',
      'Loading.',
      'Changing mags.',
      'Reloading. Cover.',
      'Dry.',
      'Out. Changing.',
      'Swapping.',
    ],
    frag: [
      'Frag out.',
      'Frag.',
      'Grenade out.',
      'Throwing.',
      'Frag out. Heads down.',
      'Fire in the hole.',
      'Grenade.',
      'Frag, going in.',
      'Frag. Down.',
    ],
    flash: [
      'Flash out.',
      'Bang out.',
      'Flash.',
      'Eyes.',
      'Bang, bang out.',
      'Flash, going in.',
      'Banger.',
      'Cover your eyes.',
      'Flash out. Moving.',
    ],
    kill: [
      'Down.',
      'Tango down.',
      'One down.',
      'Got him.',
      'He\'s down.',
      'Clear.',
      'Hostile down.',
      'Done.',
      'That\'s one.',
      'Down. Moving.',
    ],
    lowHealth: [
      'I\'m hit.',
      'Hit. Still up.',
      'Hurting.',
      'Need a second.',
      'Hit. Taking fire.',
      'Bleeding.',
      'Hit. I\'m hit.',
      'Fine. I\'m fine.',
      'Not good.',
    ],
  },

  // Default squad voice: Capt. Okoro.
  squad: {
    encourage: [
      'Keep moving, Adair.',
      'Good. Push up.',
      'Steady. Pick your shots.',
      'Next corner is yours. I\'m on you.',
      'Eyes forward, Rook.',
      'You\'re doing fine. Don\'t rush it.',
      'Move when I fire. Now.',
      'Stay on them. They\'re breaking.',
      'Watch your spacing. Go.',
    ],
    checkpoint: [
      'Good work. Catch your breath.',
      'Area secure. Reset.',
      'That\'s one done.',
      'Clean. Check your ammo.',
      'Hold here a second. Drink some water.',
      'Nicely done. Next phase.',
      'Sound off. Good. We move in one.',
      'Breathe. Then we go again.',
      'Take what you need from them and move.',
    ],
    lowHealth: [
      'Adair, get to cover.',
      'Rook, you\'re hit. Get behind something.',
      'Back off and patch up.',
      'Adair. Down. Now.',
      'You\'re no good to me dead, Sergeant. Cover.',
      'Rook, stop moving. You\'re bleeding.',
      'Get low. We\'ll cover you.',
      'Fall back to me, Adair.',
    ],
    kill: [
      'Good kill.',
      'Target down.',
      'Next.',
      'He\'s done. Move.',
      'Good shot.',
      'That\'s the shooter. Keep going.',
      'Down. Watch the others.',
      'Clean.',
    ],
  },
};

// Optional per-speaker squad barks. Same categories as BARKS.squad.
export const SQUAD_BARKS = {
  okoro: BARKS.squad,
  brennan: {
    encourage: [
      'Go on, Rook. I\'ll make it loud.',
      'Move. I\'ve got this side.',
      'You\'re doing grand. Keep going.',
      'Push. They\'re out of ideas.',
      'I\'ll draw them. You do the clever bit.',
    ],
    checkpoint: [
      'Still got all my fingers. I counted.',
      'Tea break? No? Fine.',
      'That went well. Don\'t tell anyone, they\'ll expect it.',
      'Right. Who wants to carry the heavy bag? Nobody. Brilliant.',
    ],
    lowHealth: [
      'Rook, you\'re leaking. Get down.',
      'Cover. Now. I\'m not carrying you, you\'re heavier than Wire.',
      'Oi. Behind something. Any something.',
    ],
    kill: [
      'Scratch one.',
      'He\'s having a lie down.',
      'That one\'s mine. I\'m writing it down.',
      'Lovely.',
    ],
  },
  nakamura: {
    encourage: [
      'Keep them off me. Ninety seconds.',
      'You\'re clear on my side. Go.',
      'Two more rooms, Rook. Fast.',
      'Their net\'s confused. Use it.',
    ],
    checkpoint: [
      'Okay. Okay. Breathing now.',
      'Logging it. We\'re good.',
      'That\'s their network down. They\'re deaf.',
    ],
    lowHealth: [
      'Rook, you\'re hurt. Down, get down.',
      'Adair, cover. Please.',
    ],
    kill: [
      'Got him. Did you see that? I got him.',
      'He\'s down.',
      'Nice. Ugly. Nice.',
    ],
  },
  kade: {
    encourage: [
      'I have you. Move.',
      'Clear to the next cover. Go.',
      'You\'re covered, Rook.',
    ],
    checkpoint: [
      'Quiet from up here.',
      'Nothing moving. Good.',
      'Wind\'s steady. I\'m staying put.',
    ],
    lowHealth: [
      'Rook, stay low. I\'ll take him.',
      'Down, Rook. I\'ve got the one on you.',
    ],
    kill: [
      'Sparrow. One down.',
      'Dropped him.',
      'Wind left, two. Target down.',
    ],
  },
};

// Who is in the field, and talking, on each mission (for squad bark speaker choice).
// Kade dies at the end of M06; Farouk is radio-only and does not bark.
export const SQUAD_ROSTER = {
  m01_silent_tide: ['okoro', 'brennan', 'nakamura', 'kade'],
  m02_ash_market: ['okoro', 'brennan', 'nakamura', 'kade'],
  m03_glass_desert: ['okoro', 'brennan', 'nakamura'], // sandstorm: Kade is blind and off the net
  m04_sandglass: ['okoro', 'brennan', 'nakamura', 'kade'],
  m05_white_static: ['okoro', 'brennan', 'nakamura', 'kade'],
  m06_iron_ladder: ['okoro', 'brennan', 'nakamura', 'kade'],
  m07_riptide: ['okoro', 'brennan', 'nakamura'],
  m08_embers: ['okoro', 'brennan', 'nakamura'],
  m09_neon_rain: ['okoro', 'brennan', 'nakamura'],
  m10_glass_tower: ['okoro', 'brennan', 'nakamura'],
  m11_dawn_fence: ['okoro', 'brennan', 'nakamura'],
  m12_black_meridian: ['okoro', 'brennan', 'nakamura'],
};

const roll = (rand) => (typeof rand === 'function' ? rand() : rand && typeof rand.next === 'function' ? rand.next() : 0);

// Pure helper. `rand` is a () => [0,1) function or an object with next() (ctx.rng).
// `avoid` is an optional line to skip so the same bark does not play twice running.
export function pickLine(lines, rand, avoid) {
  if (!Array.isArray(lines) || lines.length === 0) return null;
  let i = Math.floor(roll(rand) * lines.length) % lines.length;
  if (lines.length > 1 && lines[i] === avoid) i = (i + 1) % lines.length;
  return lines[i];
}

// Pick a squad bark with a speaker. Returns { speaker, line } or null.
export function pickSquadBark(category, rand, missionId) {
  const roster = (missionId && SQUAD_ROSTER[missionId]) || ['okoro'];
  const speaker = roster[Math.floor(roll(rand) * roster.length) % roster.length];
  const set = SQUAD_BARKS[speaker] && SQUAD_BARKS[speaker][category];
  const line = pickLine(set && set.length ? set : BARKS.squad[category], rand);
  return line ? { speaker: set && set.length ? speaker : 'okoro', line } : null;
}
