# BLACK MERIDIAN: Story Bible

Owner: Story lead (ST0). Canon order: `STORY_OUTLINE.md` beats > this bible > everything else.
Data lives in `src/story/meta.js`, `characters.js`, `barks.js`, `codex.js`. Mission scripts
(`missions/act1-3.js`) should read this before writing a line.

---

## 1. The story in one breath

A deniable four-person team hunts a stolen missile launcher across a coast, a desert, a
mountain range and a city, and slowly works out that the man giving them their orders has
been selling every one of those orders to the people they are chasing. The launcher is
meant to hit a peace summit and start a war that his department will be paid to fight.

**Tagline:** The launcher is gone. Someone at home let it walk.

## 2. Themes

- **Loyalty versus obedience.** Okoro trusts the chain of command because without it her
  unit is a gang with rifles. The campaign makes her choose which one she actually serves.
  She refuses Hale's order at M06 not out of rebellion but out of duty to the job itself.
- **Being late.** Every Act I mission ends with WARDEN arriving just after the thing they
  came for. It feels like bad luck. It is a schedule. Hale's timelines are always
  reasonable and always fifteen minutes behind the truth.
- **Who gets remembered.** Hale's line, "History doesn't remember who pulled the trigger,
  only who won," is the villain's thesis. The ending answers it: nobody will ever know what
  WARDEN did, and they are fine with that. Kade will be remembered by four people. That is
  enough.
- **Paperwork.** Manifests, ledgers, duty rosters, burn notices. The war is being started
  with documents, and it is stopped with one recording. Keep physical paper in the world.
- **Professionals on both sides.** Meridian are not monsters. They are good soldiers with a
  bad employer. Sault respects WARDEN. That is what makes the fight cost something.

## 3. Tone

Grounded, procedural, tired, human. Humour comes from character under pressure, never from
the writer winking. Grief is quiet. Nobody explains the plot to anyone who already knows it.

Do:
- Let lines overlap and get cut off. Radio is busy.
- Let the player work things out one beat before a character says them.
- Use specific nouns: bay six, the grain silo, the east quay, thirty-one hits.
- Vary sentence length. Short under fire. Longer in the quiet.

Do not:
- Use "Let's do this", "We've got company", "It's too quiet", "Stay frosty", "Oorah",
  "Go go go" as a full line, or any line that could be a trailer voiceover.
- Have Hale or Sault explain the plan. Hale never confesses on purpose; the recording
  catches him being smug, not explaining.
- Use em-dashes as rhythm. A full stop is almost always better.
- Name the home country. "Home", "the Directorate", "our people" is enough.

## 4. Character voice guide

Colours, pitch and rate for each speaker live in `characters.js`. The rules below are for
writers.

### Sgt. Rook Adair (WARDEN-2), player
The player. Procedural only, one to four words, until the epilogue. No opinions, no jokes,
no reactions; other characters react for him and talk to him as if he answered. His first
real sentence in the game is for Kade.
- "Moving."
- "Set."
- "Down."
- Epilogue: "Wind's calm, Jonah. You can come down now."

### Capt. Ada Okoro (WARDEN-1)
Calm, dry, economical. Gives orders as statements. Jokes so flatly people miss them. Never
swears on the net. When she is angry her sentences get shorter, not louder. Calls the player
"Adair" on the net and "Rook" when it matters.
- "We're in a boat, sir. The hour is the least of it."
- "Then we need proof, not feelings."
- "Negative, Lantern. We are three minutes from the plans. Say again your reason."
- "Nobody will ever know what happened here."

### SSgt. Tomas "Mule" Brennan (WARDEN-3)
Loud, warm, funny, big-hearted. Talks most when things are worst. Goes quiet exactly once
(M06, after Kade) and the silence should be felt. Light Irish rhythm ("grand", "lovely",
"go on") without dialect spelling.
- "He doesn't want the truck, Rook. Dibs."
- "I'm fine. It went in one side and I'm pretty sure it came out the other. That's two holes. Brilliant."
- "Charges set. Margin's comfortable. That's a lie, run."
- "Good. I hate paperwork."

### Cpl. Ivy "Wire" Nakamura (WARDEN-4)
Fast, technical, precise, occasionally runs over other people's lines. Thinks out loud.
Gets more formal when frightened. The first to say "it's coming from home" and the last to
stop being angry about being ignored.
- "Four o'clock gives us an hour fifty. Less if the tide has opinions."
- "That timestamp didn't come from the port. It came off a government relay. Captain, that's ours."
- "Three points is a line."
- "Got him. Every word. On a line he thinks is clean."

### Sgt. Jonah "Sparrow" Kade
Quiet, precise, kind. Speaks in ranges, bearings and wind. Calls the wind before every
shot, even when no one asks. Never says goodbye. His death has no speech: the last thing we
hear from him is a wind call.
- "Sparrow's on the silo. Wind's off the water, four knots. I have the yard."
- "Two on the gantry. Wind left, two. Taking the far one."
- "Set."
- "Wind's steady. Go, Rook. I've got the platform."

### WO Sam "Gull" Rhee
Laconic to the edge of rude. Treats disasters as weather. One line where others use three.
- "Gull is five out. Pop smoke."
- "Bit of a crosswind."
- "I don't land in gunfire. I land near it."
- "Nobody's shooting at me. Feels strange."

### Dep. Dir. Marcus Hale (LANTERN)
Smooth, warm, paternal, patient. Never raises his voice, never swears, always sounds like
he is doing you a favour. He apologises constantly for things that are his fault. Every
timeline he gives is plausible and slightly late. He calls Okoro "Captain" and everyone else
by rank.
- "Unfortunate. You'll get the next one."
- "She'll say anything to stay alive, Captain. You know that."
- "I'm pulling you out. Now, please. I'll explain when you're safe."
- "History doesn't remember who pulled the trigger, Sergeant. Only who won."

### Viktor Sault (MERIDIAN ACTUAL)
Cold, articulate, unhurried, never shouts. Speaks on open channels by choice. Uses names.
Respects WARDEN and says so without warmth. Never explains his plan; talks about soldiers,
weather, history, cost. By M11 he sounds like a man who has stopped expecting to win
anything he wants.
- "You're late again, Captain Okoro."
- "Your sniper was very good. I would have hired him."
- "Every army I ever served had a man like your Lantern. The difference is I invoice mine."
- "It's a beautiful morning for it. I am sorry it has to be this one."

### Nadia Farouk (TALLY)
Sharp, bitter, quick, funny in a way that does not invite laughter. Former insider; speaks
logistics fluently. Refuses gratitude.
- "The launcher's going to Saba Fields. And your people already know that."
- "I moved their fuel for four years. I know which drivers sleep at the wheel."
- "Welcome to my world."
- "Don't. It doesn't suit either of us."

### Amb. Clara Weiss (PRINCIPAL)
Unflappable, courteous, dry, used to being the most senior person in the room. Asks
names. Will not run.
- "Before we go anywhere, Sergeant, I'd like to know whose side you're on. A nod will do."
- "I've been shot at by better-dressed men than these."
- "I don't need you to protect me. I need you to get that recording to a microphone."
- "Translators, channel two, please."

### Meridian net and contractors
Professional, multinational, radio-procedural. Surveying callsigns: DATUM (regional
command), AZIMUTH (assault sections), PLUMB (sniper and support), TRAVERSE (vehicles and
convoys). Sault is MERIDIAN ACTUAL. They get rattled as the campaign goes on: Act I is
bored and confident, Act II is angry, Act III is frightened and asking who these people are.
- "Datum, Yard Two. Gate secure. Out."
- "Azimuth, push the flank. Plumb, I want that roof."
- "That's not a patrol. That's a team."
- "We're losing people. Who are these guys?"

## 5. World

- **Home:** never named. The Special Programs Directorate (SPD) runs WARDEN. Hale is its
  Deputy Director and also controls its **contingency procurement fund**, which only pays
  out if there is a war.
- **Dravia / the Dravic Republic:** the neighbouring state. CASSIUS was taken from a Dravic
  reserve depot (Lezhno), so any strike will be blamed on Dravia.
- **Novagrad:** host city of the peace summit between Dravia and its neighbours.
- **Meridian Group:** PMC, about 1,100 contractors from fourteen armies. Runs security at
  Port Varna-Kel, its regional hub in Qasr Ilan, and holds Saba Fields, Kharzan Pass and
  Site Meridian.

Timeline (local days from M01):

| Day | Mission | Note |
|---|---|---|
| 1, 02:10 | M01 Silent Tide | CASSIUS left at about 02:00, two hours ahead of Hale's 04:00. |
| 2, dusk | M02 Ash Market | Farouk rescued. |
| 4, day | M03 Glass Desert | Sandstorm. LANTERN code found. |
| 4, dusk | M04 Sandglass | Sault's first transmission. Gull's thirty-one hits. |
| 6, day | M05 White Static | Intercepts: "the summit", "a buyer at home". |
| 6, night | M06 Iron Ladder | Pull-out order. Kade killed. |
| 8, night | M07 Riptide | The ambush. |
| 8-9, night | M08 Embers | Ledger. Bridge. Burn notice. |
| 11, before dawn | M09 Neon Rain | Novagrad. Weiss rescued. |
| 11, dawn | M10 Glass Tower | Hale recorded. Launch is "dawn tomorrow". |
| 12, dawn | M11 Dawn Fence | Site Meridian perimeter. |
| 12, day | M12 Black Meridian | Abort, silo, Sault. Summit plenary is in session. |

## 6. Beat sheet

Each mission: what happens, what the player should feel, the one line it is remembered for.

### Act I: The Manifest

**M01 Silent Tide** (Port Varna-Kel, night). Boat insert. Quiet, competent, routine:
this is the job when it goes well. Kade on the grain silo calls the yard. The team works
the gate, the yard, the warehouse and the control room, pulls the manifest, drops a charge
on the crane so nothing else loads, and takes a boat out. CASSIUS's container is empty. It
shipped about two hours early. Hale is gracious about it: "Unfortunate. You'll get the next
one." Nakamura notices the manifest edit came off a government relay. Okoro shelves it:
"Log it. Not now."
*Feel:* competence, then a small cold drop.

**M02 Ash Market** (Qasr Ilan, dusk). The manifest leads inland. Meridian checkpoint,
rooftop shooters over the square, the radio mast taken down so the town's sections go
deaf, and Farouk pulled out of a safehouse. Exfil under pressure through narrow streets.
Farouk tells them CASSIUS is going to Saba Fields "and your people already know that."
Hale: "She'll say anything to stay alive."
*Feel:* first heat. Someone is lying, and the obvious suspect is the prisoner.

**M03 Glass Desert** (Saba Fields, day, sandstorm). No air, no overwatch. Kade is blind
and says so once. Close fighting in brown-out conditions. Cut the fuel feed at the pump
station, drop the cracking tower charge, breach the control bunker. Inside: CASSIUS
refuelled at 03:40 and left at 04:15. Nakamura finds the LANTERN authentication code in
Meridian's traffic. Okoro refers it to Hale. Hale: "Almost certainly a spoof."
*Feel:* claustrophobia, and the first time the word LANTERN means something bad.

**M04 Sandglass** (Saba Fields, dusk). Hold the bunker while Nakamura drags the data
(waves). Fight to the helipad, pop the flare, hold the LZ until Gull comes in. Brennan
takes a round and keeps talking, which is how everyone knows he is scared. Sault, for the
first time, on an open channel: "You're late again, Captain Okoro." He knows their names.
Data says CASSIUS is heading north to Kharzan Pass for a radar firing solution.
*Feel:* siege, relief, then the chill of being known.

### Act II: The Pass

**M05 White Static** (Kharzan Pass, day, snow). Long sight lines. Kade and Adair move
together up the ridge; this is the most Kade we ever get, and it should be warm without
anyone saying anything warm. Override the radar, upload Wire's implant at the comms array.
WARDEN can now hear Meridian. Intercepts mention "the summit" and "a buyer at home".
*Feel:* scale and cold, and a friendship played in wind calls.

**M06 Iron Ladder** (Kharzan Pass, night, snow). Breach the bunker, clear the barracks,
push for Sault's route plans. Moments before they reach them, Hale orders an immediate
pull-out. Okoro refuses. They get the plans. Exfil by cable car; the platform is overrun.
Kade holds it so the others can leave, and is killed. No speech. His last transmission is a
wind call. Brennan goes silent for the rest of the mission.
*Feel:* loss. Quiet, earned. The player should want to go back for him and not be allowed.

**M07 Riptide** (Port Varna-Kel, night, storm). Hale sends them back to the harbour on
"fresh intel". It is an ambush, dug in before they were tasked. Fight out of the warehouse,
blow the fuel depot to open an escape, take a boat out through the storm. Nakamura proves
the intel had one source: LANTERN. Okoro: "Then we need proof, not feelings."
*Feel:* betrayal confirmed in the gut, not yet on paper. Returning to M01's map in a storm
should feel like the place has turned on them.

**M08 Embers** (Qasr Ilan, night). The town burns; Meridian torched it after WARDEN left.
Farouk sets up a meet at the hotel between Hale's courier and Sault's lieutenant. Copy the
ledger of payments, fight across the plaza, drop the bridge to stop the warhead convoy.
They drop it. The warhead went through hours ago. Then Hale, on every channel, declares
WARDEN rogue and disavowed. Farouk: "Welcome to my world."
*Feel:* guilt (the town), a hollow win (the bridge), then the floor going out.

### Act III: Black Meridian

**M09 Neon Rain** (Novagrad, night, rain). Disavowed and hunted in a city that wants them
arrested. Out of the metro, up the avenue, into the embassy server to learn the target is
the summit itself. In the courtyard, a Meridian kill team is about to take Ambassador Weiss.
WARDEN gets there first. Weiss asks their names before she asks anything else.
*Feel:* fugitives in a bright city, then an ally with real power.

**M10 Glass Tower** (Novagrad, dawn, rain). Escort Weiss toward the tower where Hale is
meeting Meridian. Garage, lobby override. Hale escapes by helicopter, but Nakamura records
him on an open line, talking to Adair because Adair is the one at the window: "History
doesn't remember who pulled the trigger, Sergeant. Only who won." Launch is at dawn
tomorrow from Site Meridian.
*Feel:* so close; then the weapon in hand is a recording, not a rifle.

**M11 Dawn Fence** (Site Meridian, dawn, fog). Gull drops them in the fog. Cut the
perimeter, cross the motor pool and hangar, override the server core to kill the defence
network and open the silo. Sault on the radio, philosophical, almost sad: soldiers, weather,
the men he has already lost. He does not threaten. He sounds like he is saying goodbye to
the trade.
*Feel:* the last approach. Fog and pink light; quiet before it isn't.

**M12 Black Meridian** (Site Meridian, day, clear). Abort the launch under a hard timer
while waves hit launch control. Into the silo: plant the charge, then the final fight.
Sault dies on the silo floor, still polite. Extract. Epilogue (in `meta.js`): Weiss plays
the recording to the summit; Hale is walked out on live feed, apologising about his coat.
WARDEN, reinstated by a phone call, waits for Gull. Adair finally speaks.
*Feel:* release, then quiet.

## 7. Twist breadcrumbs

Plant early, pay off late. The player should be able to look back and see all of it.

| # | Plant | Where | Who notices | Dismissed by | Pays off |
|---|---|---|---|---|---|
| 1 | Hale's timelines are always "just late" | Prologue (04:00, it left at 02:00), M01, M03 (left 04:15) | Nobody, yet | Hale: "Unfortunate." | M07 (ambush pre-positioned), codex `lantern_file` |
| 2 | Meridian yard: "Paperwork came through early. Not ours." | Prologue intercept | Player only | n/a | M05 intercept "Same as Varna-Kel", M10 |
| 3 | Manifest edited from a government relay | M01 | Nakamura | Okoro: "Log it. Not now." | M07 source analysis |
| 4 | No other office holds WARDEN's schedule | Codex `warden` (M01) | Player only | n/a | Only LANTERN can have leaked them |
| 5 | Hale runs the contingency procurement fund; "a war nobody has budgeted for" | Codex `hale` (M01) | Player only | n/a | M09 summit note, M10 ledger |
| 6 | Hale closed Farouk's approach; she was detained eleven days later | Codex `farouk` (M02), M02 dialogue | Farouk | Hale: "She'll say anything." | M08 |
| 7 | LANTERN code in Meridian traffic | M03 | Nakamura | Hale: "Almost certainly a spoof." | M07, M10 |
| 8 | Sault knows their names | M04 | Okoro | Nobody can dismiss it | Codex `sault`: "Ask how he knows the names." |
| 9 | "A buyer at home" | M05 intercepts | Nakamura | Okoro: "Could be anyone's home." | M10 |
| 10 | Pull-out ordered just before the plans | M06 | Okoro (refuses) | Hale: "I'll explain when you're safe." | M07 |
| 11 | Hale's "fresh intel" is an ambush | M07 | Nakamura proves single source | Okoro needs proof | M08 ledger |
| 12 | Hotel ledger: payments to a consultancy on Hale's fund | M08 | Farouk, Nakamura | n/a | M10, epilogue |
| 13 | Burn notice: "report to the Deputy Director's office only" | End M08 | Everyone | n/a | Confirms it |
| 14 | Recording on an open line | M10 | Nakamura | n/a | M12 epilogue, summit hall |

Rule: no character says "Hale is the traitor" out loud before M07, and nobody says it as a
reveal at all. By the time the word is used, the player is already there.

## 8. Callbacks and running threads

- **The wind.** Kade calls wind before every shot (prologue, M01, M05, M06). His last
  line is a wind call from the platform. Adair's only real line in the game: "Wind's calm,
  Jonah. You can come down now." Kade's remains were not recovered (codex), so "come down"
  is literal too. Writers: give Kade at least one wind call in each of M01, M02, M04, M05,
  M06.
- **"Late."** Hale: "You'll get the next one" (M01). Sault: "You're late again" (M04).
  M08: the warhead went through "hours ago". M12 is the first time WARDEN is on time.
- **Paperwork.** Prologue intercept, the manifest, the ledger, the burn notice. Brennan's
  last line: "Good. I hate paperwork."
- **Brennan's silence.** He jokes through everything, including his own wound in M04. He
  says nothing from Kade's death until M07's first firefight. The first joke back should be
  small and land softly.
- **Names.** Sault uses names to unsettle. Weiss asks names to establish trust. Hale uses
  ranks. Okoro calls the player "Rook" only when it matters.
- **Adair's silence.** He is addressed constantly and answers procedurally. Hale's
  recorded line is spoken *to him*. The epilogue line is the answer to everything.

## 9. Glossary: brevity, callsigns, terms

**WARDEN callsigns**
- WARDEN-1: Capt. Okoro (also "WARDEN Actual" when speaking for the team)
- WARDEN-2: Sgt. Adair, point
- WARDEN-3 / MULE: SSgt. Brennan
- WARDEN-4 / WIRE: Cpl. Nakamura
- SPARROW: Sgt. Kade, attached overwatch
- GULL: WO Rhee, aircraft
- LANTERN: Dep. Dir. Hale, handler channel
- TALLY: Nadia Farouk, source
- PRINCIPAL: Ambassador Weiss (protection codename)

**Meridian callsigns**
- MERIDIAN ACTUAL: Viktor Sault
- DATUM: regional command net (Datum Yard, Datum Market, etc. by site)
- AZIMUTH: assault sections
- PLUMB: snipers and support weapons
- TRAVERSE: vehicles and convoys

**Brevity and procedure** (use these; they are why it sounds real)
- *Copy / Copy that*: received and understood. Prefer "Copy" alone.
- *Wilco*: will comply. Okoro to Hale, until M06.
- *Say again*: repeat. Never "repeat" on the net.
- *Contact (direction)*: enemy seen or firing. "Contact front." "Contact left, the cranes."
- *Moving / Set*: moving to position / in position and ready.
- *Covering*: watching a sector so another can move.
- *Tango*: enemy. Use sparingly; WARDEN mostly says "one", "shooter" or the position.
- *Down*: target killed. *Wounded*: not dead.
- *Changing / Reloading*: weapon out of action briefly.
- *Frag out / Bang out (Flash out)*: grenade / stun grenade thrown.
- *Break contact*: disengage.
- *Exfil / Extract*: leaving. *LZ*: landing zone. *Pop smoke / flare*: mark the LZ.
- *Danger close*: friendly fire or explosion near friendlies.
- *Winchester*: out of ammunition (Brennan only).
- *Bingo*: aircraft at minimum fuel to get home (Gull).
- *Actual*: the commander personally, not their radio operator.
- *Out*: end of transmission, no reply expected. Never "over and out".
- *Wind left/right, (value)*: Kade's call before a shot, in clicks or knots.

**Terms**
- *SPD*: Special Programs Directorate.
- *CASSIUS*: SPD designation for the stolen Dravic TEL and its single conventional warhead.
- *TEL*: transporter-erector-launcher.
- *Firing solution*: survey and radar data that makes the missile accurate.
- *Burn notice*: formal disavowal.
- *Sterile*: equipment with no markings or serials.

## 10. Notes for act writers

- Speakers: use ids from `characters.js` only. A `news` voice also exists for broadcast lines.
- Squad barks have per-speaker sets and a per-mission roster in `barks.js`
  (`SQUAD_BARKS`, `SQUAD_ROSTER`, `pickSquadBark`). Kade is not on the roster from M07.
- Codex unlocks are listed per mission in `codex.js`. If a mission changes a fact a codex
  entry quotes (times, counts, the recording), tell the Story lead or match the codex.
- The prologue sets M01's clock: CASSIUS booked out at 04:00; WARDEN lands about 02:10;
  the container left around 02:00. Hale's "Unfortunate. You'll get the next one" belongs to
  M01's close.
- The epilogue in `meta.js` covers Weiss at the summit, Hale's arrest, reinstatement,
  Adair's line and Brennan's last word. M12's outro should end at extraction so the two do
  not repeat each other.
- Adair is silent apart from procedural words. Do not give him a line before the epilogue.
