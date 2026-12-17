// Cast of BLACK MERIDIAN. Owned by the Story lead (ST0).
// IDs are contractual (docs/CONTRACTS.md, Characters). Shape:
//   { name, callsign, role, color, voice:{pitch, rate, gender, lang}, bio }
// `color` is tuned for subtitles on the #0b0d10 ink background; every colour is 6.5:1 or
// better against it and sits in its own hue band so speakers stay distinct.
// `voice.gender` / `voice.lang` are optional hints for speechSynthesis voice picking.
// `short` is the name captions should use when space is tight (optional field).

const c = (name, short, callsign, role, color, voice, bio) => ({ name, short, callsign, role, color, voice, bio });

export const CHARACTERS = {
  adair: c(
    'Sgt. Rook Adair', 'Adair', 'WARDEN-2', 'Point man',
    '#e8e2d0', { pitch: 0.92, rate: 1.0, gender: 'male', lang: 'en-US' },
    'Point man for Task Force WARDEN and the first one through every door. Adair came to the unit from a reconnaissance troop with a reputation for walking into rooms quietly and walking out of them quieter. He talks on the radio when there is something to report and not otherwise. Kade is the only one who ever got a full sentence out of him on a long drive, and Kade never said what it was.'
  ),
  okoro: c(
    'Capt. Ada Okoro', 'Okoro', 'WARDEN-1', 'Team leader',
    '#7fb7d9', { pitch: 1.02, rate: 0.98, gender: 'female', lang: 'en-GB' },
    'Commands WARDEN and has done for three years, which in deniable work is a long time. Okoro is calm on the radio in a way that makes other people calm, and dry enough that new team members take a month to notice she is joking. She trusts the chain of command because it is the only thing standing between her unit and being a gang with rifles. She keeps her doubts in a notebook and does not share the notebook.'
  ),
  brennan: c(
    'SSgt. Tomas Brennan', 'Brennan', 'MULE', 'Heavy weapons and demolitions',
    '#e39a57', { pitch: 0.74, rate: 1.06, gender: 'male', lang: 'en-IE' },
    'WARDEN-3, called Mule because he carries the machine gun, the charges and, on one occasion, Nakamura. Brennan is the loudest man in any room and the first to notice when someone in it has gone quiet. He builds a joke out of every bad situation because the alternative is building nothing. He has never once set a charge with a margin he would describe as comfortable.'
  ),
  nakamura: c(
    'Cpl. Ivy Nakamura', 'Nakamura', 'WIRE', 'Signals and cyber',
    '#b9a3e8', { pitch: 1.2, rate: 1.14, gender: 'female', lang: 'en-US' },
    'WARDEN-4, the youngest in the unit and the one who reads everything, including the parts nobody asked her to. Nakamura talks fast because she thinks faster and resents the gap. She can pull a network apart with a laptop, a cable and four minutes of cover fire. She is the first to say out loud that the problem might be at home, and she is not thanked for it.'
  ),
  kade: c(
    'Sgt. Jonah Kade', 'Kade', 'SPARROW', 'Sniper, overwatch',
    '#9cc98f', { pitch: 0.86, rate: 0.88, gender: 'male', lang: 'en-US' },
    'Overwatch for WARDEN, usually from somewhere high, cold and uncomfortable. Kade speaks in ranges, bearings and wind, and very little else on an open net. He is patient to a degree the others find unsettling and loyal to a degree they take for granted. He calls the wind before every shot, out of habit, even when nobody is listening.'
  ),
  rhee: c(
    'WO Sam Rhee', 'Rhee', 'GULL', 'Pilot',
    '#74c7bd', { pitch: 0.9, rate: 0.93, gender: 'male', lang: 'en-US' },
    'Rotary-wing pilot attached to WARDEN for insertion and extraction. Rhee has flown into worse weather than this and says so in as few words as possible. He does not ask what the team did on the ground and the team does not ask what he flew before them. If Gull says he will be there, he is there, usually on fumes.'
  ),
  hale: c(
    'Dep. Dir. Marcus Hale', 'Hale', 'LANTERN', 'Handler, Special Programs Directorate',
    '#e6cd8a', { pitch: 0.84, rate: 0.9, gender: 'male', lang: 'en-GB' },
    'Deputy Director of the Special Programs Directorate and WARDEN\'s only line home. Hale is warm, patient and unfailingly polite, the kind of senior official who remembers your mother\'s name. He has never raised his voice on a call. Every timeline he gives is reasonable, and every one of them turns out to be just a little late.'
  ),
  sault: c(
    'Viktor Sault', 'Sault', 'MERIDIAN ACTUAL', 'Commander, Meridian Group',
    '#e0796b', { pitch: 0.62, rate: 0.82, gender: 'male', lang: 'en-GB' },
    'Founder and commander of Meridian Group, a former army colonel who left uniform with his best soldiers and his best customers. Sault speaks quietly, in complete sentences, and on open channels because he does not think anyone can stop him. He studies his opponents the way other men study maps. He respects WARDEN, which makes him harder to fight, not easier.'
  ),
  farouk: c(
    'Nadia Farouk', 'Farouk', 'TALLY', 'Informant, ex-Meridian logistics',
    '#e3a3b4', { pitch: 1.1, rate: 1.02, gender: 'female', lang: 'en-GB' },
    'Spent four years moving Meridian\'s fuel, trucks and cash, and kept copies of everything. Farouk tried to sell what she knew to the right people and found out there were not any. She is sharp, tired and funny in a way that does not invite laughter. She owes WARDEN her life and makes a point of not saying so.'
  ),
  weiss: c(
    'Amb. Clara Weiss', 'Weiss', 'PRINCIPAL', 'Summit delegate',
    '#c9d5e8', { pitch: 1.04, rate: 0.92, gender: 'female', lang: 'en-GB' },
    'Senior delegate to the Novagrad summit and a career diplomat with thirty years of hostile rooms behind her. Weiss does not panic, does not hurry and does not accept a door being held for her by a man with a rifle unless he has introduced himself first. She believes that most wars start because someone was allowed to lie. She intends to stop this one by not allowing it.'
  ),
  meridian_radio: c(
    'Meridian net', 'Meridian', 'MERIDIAN', 'Enemy command channel',
    '#d98f7f', { pitch: 0.76, rate: 1.04, gender: 'male', lang: 'en-GB' },
    'Meridian Group\'s tactical command net, heard through WARDEN\'s intercepts and on captured handsets. Controllers are calm, multinational and procedural, with surveying callsigns: DATUM, AZIMUTH, PLUMB and TRAVERSE. They are the sound of a company that does this every week.'
  ),
  enemy: c(
    'Meridian contractor', 'Contractor', '', 'Hostile',
    '#d4846f', { pitch: 0.82, rate: 1.08, gender: 'male', lang: 'en-GB' },
    'Meridian contractors are former soldiers from a dozen armies, paid well and briefed badly. They fight like professionals, talk like professionals and, when the job stops making sense, get frightened like anybody else.'
  ),
  civilian: c(
    'Civilian', 'Civilian', '', 'Bystander',
    '#b8b2a4', { pitch: 1.0, rate: 1.0, lang: 'en-GB' },
    'People who live where the fighting happens and would rather it did not.'
  ),
  // Added (not contractual): broadcast voice used by the epilogue.
  news: c(
    'Broadcast', 'Broadcast', '', 'News anchor',
    '#a9bccb', { pitch: 1.05, rate: 1.0, gender: 'female', lang: 'en-GB' },
    'Live coverage from the Novagrad summit hall.'
  ),
};

export const CHARACTER_IDS = Object.keys(CHARACTERS);
