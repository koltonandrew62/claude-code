# Black Meridian — Studio Style Guide

The bar: this must look, read and sound like a shipped game from a professional studio,
not a tech demo or an AI-generated page. Every agent follows this guide.

## The "not AI" rules (apply to everything)
- No emoji, anywhere. No sparkles, no rocket icons, no "✓" bullets in UI.
- No purple/blue neon gradients, no glassmorphism cards, no rounded "SaaS" buttons,
  no glowing-everything. Restraint reads as expensive.
- No generic filler text ("Lorem", "Stub", "Welcome to the game!", "Let's go!").
- No perfectly regular repetition. Real places have variation: offset props, rotated
  crates, mixed wear, uneven spacing, broken things. Use the seeded RNG to jitter.
- Every surface has a reason: wear on edges, grime at the base of walls, rust under
  bolts, puddles where water collects, tire marks on roads, oil stains, decals.
- Light is motivated: every bright spot comes from something (lamp, floodlight,
  screen, fire, sun). No mystery ambient glow.

## Visual direction
- Grounded, cinematic military realism. Think dusty sodium-lit nights, hard desert
  sun, blue-grey alpine overcast, wet neon reflections in the city.
- Per-mission colour grade (environment + post): each mission has ONE dominant hue
  and one accent. Night harbor = deep teal + sodium orange. Desert = bleached ochre +
  hard blue sky. Mountain = cold slate + white. City = wet asphalt + red/cyan signage.
  Facility = dawn rose + concrete grey.
- Real-world scale: storey 3.2 m, door 2.1 x 0.9 m, container 6.06 x 2.44 x 2.59 m,
  crate 1.2 m, curb 0.15 m, jersey barrier 0.81 m tall. Player eye 1.65 m.
- Silhouettes first: big readable shapes (cranes, towers, water tanks, antennas) on the
  skyline so the player can navigate by landmark.
- Density: gameplay spaces need cover every 6-10 m and clutter between it.
- Avoid flat untextured boxes in final art. A box that stays a box gets trim, bevel,
  a texture with real UV scale (metres), and dirt.

## UI direction (menus, HUD, settings, captions)
- Typography: condensed sans for headings ("Barlow Condensed", fallback "Arial Narrow",
  sans-serif) with modest tracking; clean sans for body ("Barlow", "Inter", system-ui).
  Load from Google Fonts with fallbacks; it must still look right if fonts fail.
- Palette: off-white text #e8e2d0, dim text #8d8a80, background ink #0b0d10, one accent
  amber #d4a24c, danger #c8452f, friendly #7fb7d9. Sharp corners (0-2 px radius),
  1 px hairlines, generous spacing. Thin uppercase labels sparingly, never everywhere.
- Motion: short (120-220 ms) ease-out fades/slides. Hover = text brightens + small
  accent bar. Menu sounds on hover/confirm/back.
- The game world is the background of menus (live scene behind a dark gradient),
  not a flat colour.
- HUD is minimal and diegetic-feeling: bottom-right ammo, bottom-left health/grenades,
  top-left compass + objective, subtle hit markers, directional damage arcs.
- Front end flow: studio splash -> title (press any key) -> main menu (Campaign,
  Mission Select, Settings, Credits) -> briefing (map + intel + typed transmission)
  -> loading tip -> gameplay. Pause, KIA, debrief and credits are fully designed.
- Studio name for splash/credits: "Greywake Studios" (fictional; lives in
  src/story/meta.js as META.studio so it can be renamed).

## Writing direction (story, dialogue, captions, UI copy)
- Military radio: terse, procedural, human. Callsigns, brevity ("Copy", "Moving",
  "Contact front", "Set", "Say again"), clipped sentences, people interrupt each other.
- Characters sound different from each other. Okoro is calm and dry. Brennan is loud and
  funny. Nakamura is fast and technical. Kade is quiet and precise. Hale is smooth and
  paternal (and lying). Sault is cold, articulate, never shouts.
- Show, don't tell: no exposition dumps, no villain monologues explaining the plot.
  Let the twist land through details the player already saw.
- No clichés ("Let's do this", "We've got company!", "It's too quiet") unless a
  character is mocking the cliché. No em-dash spam. Vary sentence length.
- UI copy in sentence case, short and specific ("Hold F to plant the charge").

## Audio direction
- Gunshots are layered: transient crack + body + environment tail (outdoor slap,
  indoor reverb). Distant fire is filtered and delayed.
- Ambience beds per map (harbor water and rigging, desert wind, alpine wind, city rain
  and traffic). Music is sparse, low drones and percussion that swell in combat.
