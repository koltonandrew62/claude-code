# Warehouse — house music studio in the browser

Warehouse is a pattern-and-song DAW for house and club music that runs in one web page with no install and no build step. Every project starts empty: blank patterns, an empty arrangement, plain Init sounds and no vocal, so the song is yours from the first kick. An optional **AI Crew** of eight Claude Opus 5.5 agents can help write, arrange, design and mix when you ask.

Open `index.html` in Chrome, Edge, Firefox or Safari and click anywhere to start the audio.

## What's inside

| Area | What you get |
| --- | --- |
| **Drum machine** | 10 synthesized voices (kick, clap, snare, closed/open hat with choke, ride, shaker, rim, conga, tom) and 10 kits, from deep and garage to festival and minimal. Per-step velocity, probability and ratchets. 16/32/64-step patterns, swing, humanize. |
| **Beat library** | 69 house drum beats and fills to start from, in 13 styles: classic & Chicago, deep, tech, garage & shuffle, afro & tribal, progressive & festival, bass house, disco & filter, minimal, melodic & organic, breaks, breakdowns, and fills & builds (snare and clap risers, drop gaps, tom and conga fills, turnarounds). They are generic genre patterns, never copies of songs. A beat loads into an empty drum pattern and plays, so it never overwrites your work (Undo covers the rare case when all eight patterns are full), and it stays fully editable. |
| **Synths** | Bass, keys, pad and lead. Each has 2 oscillators with unison/detune/width, a sub, FM, a 12/24 dB multimode filter with its own envelope, an amp ADSR, an LFO, mono/legato glide, chorus and drive. Includes 25+ presets (rolling subs, reese, acid, organ and piano stabs, supersaws, plucks). |
| **Vocal sampler** | Starts empty. A free voice library of 53 trimmed club vocal clips in six voices (phrases like "oh yeah", "let's go", "turn it up", shouts, vowels and a count-in), generated with the open Kokoro-82M speech model (Apache-2.0), plus formant-synthesized phrases. Or use your own audio: load a file, or record from the microphone in a normal browser tab. Pitch, Slice and Cycle chop modes, gate or one-shot, reverse, filter and envelope. |
| **Piano roll** | Scale lock, chord tool, ghost notes, velocity lane, slides, marquee select, transpose, legato. |
| **Song arranger** | 8 patterns per track painted into bars as clips with live miniatures of their notes and hits, sections you add, rename and delete, a loop range, an FX lane (risers, impacts, downlifters) and DJ-filter automation. |
| **Mixer** | Each channel strip has low cut, 3-band EQ, pan, reverb and delay sends, a sidechain pump amount, mute and solo, and meters. The device panel shows the channel EQ as a real filter-response curve you can drag. The returns are a generated-IR reverb and a ping-pong delay. The master has a DJ filter, glue compressor, tape warmth and limiter ceiling, with a gain-reduction readout. |
| **Analyzer** | Goniometer, tilted master spectrum and phase correlation, plus BS.1770-style K-weighted loudness: momentary, short-term and gated integrated LUFS, loudness range, peak and PLR. The top bar shows short-term LUFS and a CPU/DSP load meter. |
| **Browser** | One searchable list of beats, drum kits, synth sounds, the free vocal library and sampler playback modes. Nothing loads until you pick it; click or press Enter to load onto the right track with a preview. The drum editor's **Beats** button opens it on the beat library. |
| **Export** | Full song, loop range or pattern loop as 24/16-bit WAV (dithered), stems (zip) and MIDI. |
| **Play live** | Tap tempo, bar/beat and time clock. QWERTY keyboard (`A`–`K` row plus `W E T Y U O P`; drums on `A S D F G H J K L ;`), MIDI controllers and step recording. Undo/redo throughout. Autosaves in the browser, and projects save and open as `.warehouse.json` files. |

## AI Crew

| Studio crew | Job |
| --- | --- |
| Producer | Tempo, key, structure, which pattern plays where, builds and drops |
| Drum Programmer | Grooves, ghost notes, chance, ratchets, fills; can start from the beat library |
| Harmony & Bass | Chord progressions, stabs, pads, basslines |
| Topline & Vocal | Lead hooks, vocal chops, vocal sampler setup |
| FX & Transitions | Risers, impacts, downlifters, filter sweeps, reverb/delay throws |

| Tech crew | Job |
| --- | --- |
| Sound Board Engineer | The mixing console: levels, EQ, pan, sends, pump, mute/solo |
| Sound Designer | Synth patches, the vocal sampler, and drum voice tuning, decay, tone and drive |
| Mastering Tech | The master bus: glue, warmth, ceiling, loudness, plus the pump and return FX |

Each agent reads a compact text snapshot of the project. The two engineers also **listen** first: Warehouse renders the drop offline and measures peak, RMS, integrated and short-term LUFS, PLR, crest factor, stereo correlation and spectral balance.

The agent replies with JSON: `{"say": "...", "actions": [...]}`. Each action is a line in a small command language, for example:

- `groove A rolling-tech` (start pattern A from a library beat)
- `drums D snare ....x...x...x.x.xxxxXXXX`
- `notes bass A 16 2:2:F1 6:2:F1`
- `set mixer.bass.vol -11`
- `fx 15 .RI.`

Warehouse checks each command against that agent's permissions and the parameter ranges, then applies them all as **one Undo step**. You can ask one agent, or ask several in a row; each one sees the previous agent's work.

### Connecting

- **Inside Claude** (as an artifact), the crew uses Claude through the page's built-in `sample` capability. No key is needed.
- **Standalone**, open *AI Crew → Add key* and paste an Anthropic API key. The page then calls the Messages API directly with model `claude-opus-5-5`, structured JSON output and server-side refusal fallbacks. The key stays in your browser's localStorage and is sent only to `api.anthropic.com`.

## Files

```
index.html          page skeleton
css/studio.css      studio theme
js/presets.js       theory helpers, sound presets, kits, blank project model
js/voices.js        free vocal sample library
js/grooves.js       beat library: house drum grooves and fills
js/engine.js        Web Audio engine: drums, synths, vocal sampler, FX, mixer, master
js/transport.js     lookahead scheduler, offline render, WAV/MIDI/zip encoders
js/widgets.js       knobs, faders, selects, dialogs, toasts
js/browser.js       browser (beats, kits, synth sounds, vocal library)
js/ui-pattern.js    track rack, drum grid, piano roll
js/ui-panels.js     instrument devices and mixing console
js/ui-song.js       arranger
js/agents.js        AI Crew
js/app.js           app shell: state, undo, transport bar, keyboard/MIDI, meters, export
```

