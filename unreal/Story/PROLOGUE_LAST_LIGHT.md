# Prologue: "Last Light"

Interactive walk-and-talk that opens the story. It runs the evening before Mission 1 (Silent Tide).
It follows the "calm before the storm" pattern of modern military shooters: the squad is off duty,
the player moves freely, the banter sets up the characters, the world hints at the crisis, and then
the war switches on. Every character, line and location here is original to Black Meridian.

- **Where:** Pavel's, a 24-hour kiosk-grocery in the old town above Port Varna-Kel. Strip lights,
  fridges humming, a wall TV, a rain-wet street outside, the port and the bay lit below.
- **When:** Day 0, 23:40 local. The team boards the launch to the container ship at 01:30.
- **Player:** Sgt. Rook Adair (silent). Choices are actions, never spoken lines.
- **Length:** 6-9 minutes. No weapons drawn until the last beat.

## Beats

### 1. The door (free walk)
The bell over the door rings. Brennan is already inside with a basket. Kade is reading the
labels on sunflower seeds like they are a field manual.

- **BRENNAN:** There he is. Rook. You've got twenty minutes of being a civilian left. Spend them wisely.
- **BRENNAN:** Wisely means you're buying.
- **KADE:** Don't listen to him. He says that to every new guy.
- **BRENNAN:** And every new guy buys.

### 2. Errands (interact with the shelves; any order)
- **Batteries for Nakamura** (aisle 2).
  - **NAKAMURA** (on the radio): Rook, CR123s. Not the cheap ones. If the box has a cartoon on it, put it back.
  - On pickup: **NAKAMURA:** Good. You're my favourite. Don't tell Brennan.
- **Sunflower seeds for Kade** (counter rack).
  - **KADE:** Salted. Never the flavoured ones. Flavoured ones make you thirsty on a long watch.
  - **KADE:** Long watch tonight.
- **The dare** (fridge, a tin of smoked sprat paste with a cheerful fish on the label).
  - **BRENNAN:** Local delicacy. Tradition says the new guy eats one before his first op. On the spot.
  - **Choice: [Eat it] / [Put it back]**
    - Eat: **BRENNAN:** He did it. He actually did it. Kade, he did it.
      **KADE:** He'll regret it on the boat.
    - Put back: **BRENNAN:** Smart. Nobody's ever actually eaten one. We just like watching people think about it.

### 3. The counter
Pavel, an old man in a cardigan, watches the TV more than his customers.

- **NEWS:** ...the Dravic defence ministry again denies reports that a mobile launch vehicle left
  its garrison at Ostrava Ridge on Tuesday. Satellite images circulated online have not been verified...
- **PAVEL:** Again denies. Every night, again denies.
- **NAKAMURA** (on the radio): Two denials is a confirmation. Ask anyone in comms.
- **PAVEL:** You boys are from the ship? The big grey one that is not here?
- **BRENNAN:** We're tourists, Pavel. We love the fish.
- **Choice: [Pay for the squad] / [Pay for your own]**
  - Squad: **BRENNAN:** Look at that. Kade, write it down. First new guy in four years.
    **PAVEL:** You are a good boy. Take a tea. No, take it.
  - Own: **BRENNAN:** Tight. I respect it. I'll remember it, but I respect it.
- (Either way, the squad remembers. Brennan brings it up on the launch in Mission 1.)

### 4. The phone call (outside, under the awning)
Okoro is on the phone at the kerb, back to the shop. Rain. The port is lit below them.

- **OKORO:** ...no, sir, I understand the window. We'll be on the boat at half one.
- **HALE** (phone speaker): Good. And Captain, whatever's on that ship, we look, we photograph, we leave.
  Nobody gets clever tonight.
- **OKORO:** Nobody ever does, sir.
- **HALE:** That's what worries me. Lantern out.
- **OKORO:** Rook. You eat the fish?
  - If ate: **OKORO:** Brennan owes me ten. Thank you.
  - If not: **OKORO:** Good. Brennan owes me nothing, and you'll keep your dinner.

### 5. Last light (scripted, player keeps control)
The street lamps flicker. Then the harbour goes dark in sections, crane by crane, quay by quay,
until only the moored container ship's deck lights are left, and then those go too.

- **NAKAMURA** (on the radio, fast): Cell's gone. All of it. Radio net's still up. That's not a
  fault, that's someone flipping a switch.
- **KADE:** Ship's dark. Whole ship. That's our ship.
- **OKORO:** Kit. Now. We're not waiting for half one.
- **BRENNAN:** Pavel! Pavel, keep the tea warm.
- Cut to black. Title: **BLACK MERIDIAN**. Load Mission 1, which now starts early.

## Interaction list (for the Unreal build)
| id | kind | where | result |
|---|---|---|---|
| batteries | pickup | aisle 2 shelf | flag `bought_batteries`, Nakamura line |
| seeds | pickup | counter rack | flag `bought_seeds`, Kade line |
| sprat_tin | choice | fridge | flag `ate_sprats` (true/false) |
| till | choice | counter | flag `paid_for_squad` (true/false) |
| door | trigger | front door | starts beat 4 once beats 2-3 are done |
| street_end | trigger | kerb | starts beat 5 |

## Voice casting (ElevenLabs premade voices)
| character | voice |
|---|---|
| Okoro | Lily (British, velvety) |
| Brennan | Callum (husky) |
| Nakamura | Sarah (confident, young) |
| Kade | Brian (deep, calm) |
| Hale | George (warm British storyteller) |
| Pavel | Bill (old, wise) |
| News anchor | Alice (British, clear) |
