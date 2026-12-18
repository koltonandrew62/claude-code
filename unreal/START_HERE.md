# BLACK MERIDIAN on Windows (Unreal Engine 5): start here

The game is moving out of the browser into Unreal Engine 5, as a Windows game with
photoreal graphics and real cinematics. The story is `Story/STORY_MODE.md`.

## Why this needs your PC

Unreal only runs on a machine with the engine and a GPU. The Claude session that wrote
this runs in the cloud and cannot open Unreal. Claude can build the game on your PC if
you run Claude Code there.

1. Clone this branch:
   ```bash
   git clone -b claude/pensive-johnson-14g2s2 https://github.com/koltonandrew62/claude-code.git
   ```
2. In the Claude desktop app, open **Code** and choose the `claude-code` folder you just
   cloned. Or open a terminal in that folder and run `claude remote-control`, and the
   session will show up in the Claude Code app.
3. Ask it to: "Follow unreal/START_HERE.md and build the vertical slice."

From there Claude can:

- run the editor's Python scripts
- compile the C++ module
- package `BlackMeridian.exe`

You still have to sign in to things yourself (Epic, Fab, MetaHuman).

## What gets the photoreal look

The look comes from four things together. The engine settings alone don't do it.

| Part | What gives it | Notes |
|---|---|---|
| **Lighting** | Lumen global illumination with hardware ray tracing, virtual shadow maps, volumetric fog and clouds | Already switched on in `Config/DefaultEngine.ini`. Needs an RTX 20-series / RX 6000 or newer. |
| **Surfaces** | Photo-scanned assets from Fab (Megascans): snow, ice, rock, concrete, mall interiors, vehicles, military props | Use Nanite meshes. Check which packs are free on your account. |
| **People** | MetaHuman Creator, one MetaHuman for every named character (casting list in `Story/STORY_MODE.md`) | Real gear on top: plate carriers, winter camo, helmets, from Fab. |
| **Camera** | TSR anti-aliasing, motion blur, real lens settings (35/50/85 mm, f/2.8), filmic grade per chapter | Per-chapter grades are in `docs/ART_DIRECTION.md`. |

## How the cinematics are made

- Every cutscene is a **Level Sequence** (Sequencer) with **Cine Camera Actors**.
- **Faces:** driven by the ElevenLabs voice lines through MetaHuman Animator's
  audio-to-face, so lip sync matches the dialogue with no face capture.
- **Bodies:** mocap from Fab and Mixamo packs. Custom moves can come from a phone capture
  app such as Move.ai or Rokoko Vision.
- **Big set pieces** (the nuke, the submarine breaking the ice, the icebreaker finale) are
  rendered at full quality with **Movie Render Queue** and played back as video. Everything
  else plays in real time in-engine, so the gear and damage you carry show up in cutscenes.

## First milestone: the vertical slice

This is about 30 minutes of game, polished to final quality before anything else:

1. **Cold open, "Flash":** crawling through falling ash, the mushroom cloud, the title card.
2. **M01 "Tomorrow Island":** sea ice at the Date Line at blue hour, a whiteout firefight,
   and the cracking-ice rescue.
3. **Breather, "Seventy-Two Hours":** the Anchorage mall and the ring, ending with the
   missile alert.

After that, the other chapters follow in story order.

## Requirements on your PC

- Windows 10/11 64-bit
- Unreal Engine 5.4 or newer, from the Epic Games Launcher
- Visual Studio 2022 with "Game development with C++"
- About 150 GB free on an SSD
- A ray-tracing GPU with 8 GB+ of VRAM

## What is already here

- `BlackMeridian.uproject` and `Config/`: renderer set for photoreal, plus the plugins
  for cinematics and editor scripting.
- `Source/BlackMeridian/`: C++ for missions, dialogue and subtitles, interactables and
  weapon stats. It has never been compiled, so expect a few fixes on the first build.
- `Scripts/`: editor Python for data import and blockout.
- `Story/`: the story and the voice samples.
- `README.md`: the long-form setup notes. Older parts of it refer to the earlier story.
