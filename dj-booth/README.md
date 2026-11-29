# Afterhours DJ

A four-deck DJ application with a club-style mixer, beat FX, a sampler, a library with
tempo/key analysis, and a Studio for making beats with a MIDI keyboard. Plain HTML, CSS and
JavaScript modules: no build step and no dependencies.

## Run it on your own computer (needed for a MIDI keyboard or controller)

Browsers only let a page use MIDI when it is opened directly, so to play the Studio from a
keyboard, serve this folder locally and open it in Chrome or Edge:

```bash
cd dj-booth
python3 -m http.server 8000
```

Then open <http://localhost:8000> and plug in your keyboard. The MIDI status in the top bar
shows the device name once it is connected.

## What's where

| Folder | Contents |
|---|---|
| `js/engine/` | Deck playback (AudioWorklet with key lock, loops, slip, scratch), mixer, recorder |
| `js/fx/` | Sound colour FX, beat FX, sampler |
| `js/analysis/` | Library (IndexedDB), BPM/key/waveform analysis worker, tag reader |
| `js/studio/` | Beat maker, synth, sample instrument, play-along and fit-to-beat tools |
| `js/ui/` | Deck, mixer, FX, sampler, browser, top bar and dialog panels |
| `js/core/` | Shared helpers: event bus, settings, MIDI input, controls, safety/recovery |
| `audio/demo/` | Eight original demo tracks (made by `tools/make_demo_tracks.py`) |

Open the app with `#safe` at the end of the address to start without restoring the last
session or MIDI mappings.
