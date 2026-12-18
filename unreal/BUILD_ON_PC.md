# Instructions for the Claude session on your PC: build BLACK MERIDIAN in Unreal

Build the BLACK MERIDIAN Unreal project on this Windows PC. Do as much as you can with commands and Unreal's editor Python. Stop only for things the user has to do: close the editor, install large software, or sign in to Epic/Fab.

## Context
- The work is on branch `claude/pensive-johnson-14g2s2`, in `unreal/`. Read these first:
  - `unreal/START_HERE.md`
  - `unreal/Scripts/README.md`
  - `unreal/README.md` (older parts describe an earlier story; the current one is `unreal/Story/STORY_MODE.md`)
- `unreal/BlackMeridian.uproject` is a C++ project (UE 5.4+). `unreal/Source/BlackMeridian/` has never been compiled, so expect errors to fix.
- Voice lines are WAVs in `unreal/Content/Audio/VO/<scene>/<line_id>.wav`. The tables `unreal/Content/Data/DT_Subtitles_*.csv` and `DT_DialogueAudio_*.csv` point at `/Game/Audio/VO/<scene>/<line_id>.<line_id>`.
- A cloud session is still re-voicing every line. It pushes new audio to `claude/pensive-johnson-14g2s2` about every 20 minutes. **Don't push to that branch.**
  - Pull it whenever you want the newest voices.
  - Commit your own fixes on a local branch `unreal-build`, and push that branch.

## Steps
1. Check out `claude/pensive-johnson-14g2s2` in this clone, then create `unreal-build` from it.
2. Find the installed Unreal Engine (usually `C:\Program Files\Epic Games\UE_5.x`). Confirm Visual Studio 2022 has the "Game development with C++" workload and a Windows SDK. If something is missing, tell the user exactly what to install and wait.
3. If Unreal Editor has this project open, ask the user to save and close it. The build can't replace a loaded module.
4. Build:
   ```
   "<UE>\Engine\Build\BatchFiles\Build.bat" BlackMeridianEditor Win64 Development -Project="<full path>\unreal\BlackMeridian.uproject" -WaitMutex
   ```
   Fix compile errors until it builds cleanly. Keep the fixes small and faithful to the code's intent.
5. Import the voice WAVs as SoundWaves at `/Game/Audio/VO/<scene>/<line_id>`.
   - Use editor Python with `unreal.AssetImportTask`, set to automated, replace existing, and save.
   - Run it headless: `UnrealEditor-Cmd.exe <uproject> -run=pythonscript -script="<file>"`.
   - Save the script as `unreal/Scripts/import_voice.py`.
6. Run `unreal/Scripts/import_datatables.py` the same way. Check that every `DT_DialogueAudio` row resolves to an imported sound, and list any that don't.
7. Open the editor and confirm the project loads without errors.
   - If this session has computer-use tools, you may check the editor visually.
   - Otherwise read `unreal/Saved/Logs`.
8. Commit on `unreal-build` and push that branch.
9. Report in plain language:
   - what works now
   - what you fixed
   - what still needs the user (Fab/Megascans or MetaHuman downloads need their Epic login)
   - the next step toward the vertical slice: cold open, mission 1 and the mall scene

Don't delete anything outside this repo. Ask before installing anything large.
