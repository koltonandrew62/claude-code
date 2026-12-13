# DJ Booth — build spec (the contract every module follows)

A browser DJ booth whose controller is laid out and behaves like a professional **four-channel performance DJ controller** (big jog wheels with on-jog displays, 4-channel mixer, 8 RGB performance pads per deck, two 3-slot beat-FX units, sound colour FX, oscillator sampler, needle search, slip/censor/vinyl, 4-deck layering). The user asked for "a DJ booth that looks like a Pioneer DDJ-SZ, with the same buttons and functions", "a system so it's easy to DJ", "get my music to mix from Spotify", and "an EDM pad where I can make beats with presets".

**Never print** "Pioneer", "DDJ", "DDJ-SZ", "Serato", "rekordbox" or any brand/logo in the UI. Match the layout and functions, not the branding. The product name on screen is **DJ booth**.

## 1. Hard rules (all modules)

* Plain JavaScript **classic scripts** (no ES modules, no bundler, no npm, no CDN libraries). Every file is an IIFE: `(function(){ 'use strict'; ... })();` and publishes onto `window.DJ` only. Must run from `file://`, from `http://127.0.0.1:<port>/`, and inside a sandboxed claude.ai artifact iframe.
* Inside the artifact iframe: `fetch` to other hosts is blocked by CSP, `alert/confirm/prompt` are ignored, `window.open` fails, `<a download>` is refused (use `DJ.saveFile`, which knows; the artifact accepts `.webm .mp3 .json .csv .txt`, **not `.wav`**), microphone/MIDI may be refused, blob: workers work. `DJ.env.sandboxed` is true there. Degrade gracefully with a clear message; never throw at load.
* Never use `alert/confirm/prompt`. Use `DJ.modal.open`, `DJ.toast`.
* Anything that came from a file, ID3 tag, Spotify, CSV or the user is **text, never markup**: use `textContent` or `DJ.util.esc()` before joining HTML strings. Only link to URLs that start with `https://`.
* CSS: each module has its own stylesheet and prefixes every class: controller `cx-`, screen `sc-`, library/spotify `lb-`, beat lab `bl-`, easy `ez-`. Shared components in `base.css` are `.dj-*` (buttons `.dj-btn`, `.dj-btn-primary`, `.dj-btn-small`, inputs `.dj-input/.dj-select/.dj-textarea`, `.dj-label`, `.dj-note`, `.dj-kbd`, `.dj-chip`). Use the CSS variables in `base.css` (`--accent`, `--deck1..4`, `--wf-low/mid/high`, `--silk`, `--metal*`, `--led-*`, fonts `--font`, `--font-cond`).
* Pointer Events for all interaction (mouse + multi-touch + pen). `touch-action: none` on draggable controls. 44px minimum hit area on the page UI (hardware controls may be smaller visually but keep hit areas generous).
* No sideways page scroll at 360px+. One-screen elements scale to fit.
* No console errors at load or during normal use. Guard optional modules: `if (DJ.engine) …`.
* Performance: one `requestAnimationFrame` loop per module max; avoid layout thrash; canvases sized by devicePixelRatio (cap at 2).
* `prefers-reduced-motion`: no decorative animation (functional meters/waveforms still move).

## 2. Files and owners

| File | Owner | Purpose |
|---|---|---|
| `index.html` | core (fixed) | page shell, containers, script order |
| `src/core.js` | core (fixed) | `DJ.bus`, `DJ.ctl` (all controls), constants, `DJ.util`, `DJ.toast`, `DJ.modal`, `DJ.saveFile`, `DJ.env`, `DJ.cap`, audio unlock |
| `src/base.css` | core (fixed) | tokens + shared components |
| `src/app.js` | core (fixed) | boot order, hash views, control persistence, file picker + drop-anywhere, demo tracks |
| `src/deck-dsp.js` | ENGINE | deck DSP class + AudioWorklet processor registration |
| `src/engine.js` | ENGINE | audio graph, decks, mixer, FX, sampler, oscillator, mic, recording, outputs |
| `src/analysis.js` | SCREEN | BPM/beat-grid, key, waveform, loudness (worker) |
| `src/screen.js`, `src/screen.css` | SCREEN | deck displays + waveforms |
| `src/library.js`, `src/library.css` | LIBRARY | storage, import, browser UI, crates, queue, suggestions, Spotify panel UI |
| `src/spotify.js` | LIBRARY | PKCE auth, playlists, search, CSV/paste import, matching |
| `src/spotify-connector.js` | core (fixed) | `DJ.spotifyConnector`: Spotify via the viewer's claude.ai Spotify connector (inside the published page) |
| `src/controller.js`, `src/controller.css` | CONTROLLER | the hardware controller, widgets registry |
| `src/synth.js` | BEATLAB | synthesized drum/bass/FX voices + one-shot renderer |
| `src/beatlab.js`, `src/beatlab.css` | BEATLAB | EDM pad + step sequencer + presets |
| `src/easy.js`, `src/easy.css` | EASY | top-bar tools, automix, help mode, quick tour, keyboard, MIDI learn, settings |

Script order (index.html): core, deck-dsp, synth, analysis, engine, library, spotify-connector, spotify, screen, controller, beatlab, easy, app. **Only define things at load; do work in `init()`** (app.js calls inits in this order: `engine.init()`, `library.init()`, `spotify.init()`, `screen.init(#screen)`, `library.mount(#browser)`, `ui.init(#controller)`, `beatlab.init(#beatlab)`, `easy.init()`; then emits `app:ready`, then creates/loads demo tracks via `DJ.beatlab.renderPreset` + `DJ.library.addBuffer` + `DJ.engine.loadTrack`, then emits `app:demo-ready`). Each init may be async. A module must tolerate others being absent.

Audio unlock: core calls `DJ.engine.unlock()` on the first pointerdown/keydown anywhere and then emits `audio:unlocked`. Do not show a blocking "click to start" overlay.

## 3. Control registry (`DJ.ctl`) — read `src/core.js`

All physical controls and LED/display states are named controls defined in `core.js` with `label` and `help` text. API: `get, set(key,v,src), toggle, press(key, velocity=1), release, reset, norm, setNorm, on(key, fn(v,prev,src)) → off, onAny(fn(key,v,prev,src)), meta(key), keys(prefix)`.
Types: `button` (momentary, value = velocity; release = 0; every set notifies), `impulse` (relative step, every set notifies), `toggle` (0/1), `knob` (min..max), `enum` (index into `meta.options`), `value`, `state` (written by engine/modules; UI reads for LEDs).

**Who implements what**
* ENGINE listens to all `dN.*` inputs (except `dN.load`), `chN.*`, `mix.*`, `fx1.* fx2.*`, `L.shift R.shift`, `g.quantize`, `g.autogain` and writes every `state` control (`dN.playing, play_led, cue_led, sync_enabled, master, rate, bpm, loop_enabled, loop_beats, slip_active, pad_param, loaded`, `mix.recording`, `fxN.bpm`). It also implements the `mix.color_echo/jet/pitch/filter` buttons (set `mix.color_fx`) and `fxN.onS` + SHIFT = cycle `fxN.typeS`.
* LIBRARY implements `dN.load`, `lib.browse`, `lib.press`, `lib.back`, `lib.prepare`.
* EASY implements `auto.*` and `g.help`, `g.easy` behaviour (`g.easy` ON: every load auto-enables sync if another deck is playing, keylock on, autogain on), `g.view4` is used by SCREEN.
* CONTROLLER only *writes inputs* and *reads states*; it never implements behaviour.

SHIFT: `L.shift` belongs to decks 1 and 3, `R.shift` to decks 2 and 4 (`DJ.engine.shiftFor(n)`). Side layers: `L.deck` ∈ {1,3}, `R.deck` ∈ {2,4}; the controller's left side drives deck `ctl.get('L.deck')`.

## 4. Module APIs

### 4.1 `DJ.engine` (engine.js)
```
init(): Promise                    // AudioContext({latencyHint:'interactive'}), load worklet, build graph, subscribe to controls
unlock(): Promise                  // ctx.resume()
ctx: AudioContext
ready: boolean
loadTrack(n, track): Promise       // track = library Track (see §6). Gets audio via DJ.library.getAudioBuffer(track.id).
                                   // Stops deck, sets cue to track.cues? or firstBeat, restores track.cues/loops, sets dN.loaded=1,
                                   // emits 'deck:loaded' {deck:n, track}. Rejects (and toasts) if !track.hasAudio.
unload(n)
deckInfo(n): { track|null, loaded, duration, playing, position, rate, bpm (effective), trackBpm, firstBeat, keylock,
               loop:{in,out,enabled,beats}|null, cuePoint, hotcues:[8 × {pos,color,label}|null],
               savedLoops:[8 × {in,out,color}|null], slip:{active, position}, reverse, synced, master, padmode, padParam }
getPosition(n): number             // seconds, interpolated to "now" (call every frame)
beatAt(n, timeSec): number         // fractional beat index (0 at firstBeat)
timeOfBeat(n, beatIndex): number
masterDeck(): number               // 0 if none
masterBpm(): number                // effective BPM of master deck, else last known, else 128
nextBeatTime(division=1): number   // AudioContext time of the next master-deck beat (or bar if division=4); null if nothing playing
padState(n, i): { color:'#rrggbb'|null, lit:boolean, blink:boolean }   // i = 1..8, for pad LEDs in the current mode
meters(): { master:[l,r], ch:[c1,c2,c3,c4], cue:number }               // peak 0..1 (post-fader for ch), call per frame
jog(n, deltaRevolutions)           // jog wheel motion (+ = clockwise). Meaning depends on dN.jog_touch, vinyl, shift, grid buttons.
shiftFor(n): boolean
getInput(name): AudioNode          // 'beatlab' → the Beat Lab output connects here
sampler: { bank, slots: [32 × {name, buffer}|null], load(slot0to31, audioBuffer, name), play(slot, velocity=1), stop(slot), isPlaying(slot) }
startRecording(): void; stopRecording(): Promise<Blob>   // MediaRecorder on master (webm/opus)
listOutputs(): Promise<[{deviceId,label}]>; setOutput(kind:'master'|'cue'|'booth', deviceId|''): Promise<boolean>
outputs: { master:'', cue:'', booth:'' }
latency(): number                  // seconds (baseLatency + outputLatency)
fxParams: per unit/slot readout for the controller display (optional)
```
Recording: `mix.rec` press toggles; on stop emit `'rec:done' {blob, mime, seconds}` (EASY offers the save dialog with `DJ.saveFile`).

### 4.2 `DJ.analysis` (analysis.js)
```
analyze(audioBuffer, {onProgress(p0to1)}): Promise<{ bpm, firstBeat, key, keyName, gainDb, waveform }>
waveformOf(audioBuffer): Waveform  // synchronous-ish helper used for re-renders
```
Runs heavy work in a blob Worker (fallback: main thread in chunks with `await` yields). Must finish a 6-minute track in a few seconds.

### 4.3 `DJ.library` (library.js)
```
init(): Promise   // open IndexedDB 'djbooth' (stores: tracks, audio(blobs), waveforms); load tracks; works with no IndexedDB (memory only)
mount(el)         // render the browser into #browser
tracks: Track[]   // all tracks (live array)
crates: [{id, name, kind:'crate'|'spotify'|'history'|'queue', trackIds:[]}]
importFiles(File[]): Promise<Track[]>      // audio files (decode → DJ.analysis.analyze → store); also accepts .csv/.txt (forwarded to DJ.spotify.importText)
addBuffer(audioBuffer, meta): Promise<Track>  // demo / Beat Lab renders (stored as WAV blob)
addReferences(refs[], crateName): Promise<Track[]> // Spotify/CSV entries without audio (hasAudio:false)
attachAudio(trackId, File): Promise<Track> // give a reference track its audio file
getAudioBuffer(id): Promise<AudioBuffer>   // decoded, LRU-cached (keep ≤6)
getWaveform(id): Promise<Waveform|null>
update(id, patch): Promise<Track>          // persists; emits 'library:changed'
remove(id)
selected(): Track|null ; select(id)
queue: string[] (track ids) ; enqueue(id) ; dequeue(): Track|null ; peekQueue(): Track|null
suggest(n=8): Track[]                      // best next tracks for the master deck (key + BPM + not played)
loadToDeck(id, n): Promise                 // the one entry point for loading by id (toasts for reference tracks without audio)
```
Drag & drop between modules: library rows use HTML5 DnD with `dataTransfer.setData('text/x-dj-track', id)`. SCREEN deck rows and CONTROLLER jog wheels/decks accept that type and call `DJ.library.loadToDeck(id, n)`; they also accept dropped audio *files* (`DJ.library.importFiles([file])` then `loadToDeck`). Call `e.stopPropagation()` in those drop handlers so app.js's drop-anywhere import does not also run.

### 4.4 `DJ.spotify` (spotify.js)
```
init(): Promise                 // handles the OAuth redirect (?code=&state=) if present, restores tokens
connected(): boolean ; clientId (get/set, stored) ; redirectUri() (location.origin + location.pathname)
connect(): Promise              // PKCE authorize redirect (top-level only)
disconnect()
playlists(): Promise<[{id,name,image,count,owner}]>
playlistTracks(id): Promise<Ref[]> ; likedTracks(): Promise<Ref[]> ; search(q): Promise<Ref[]>
importText(fileOrString, name?): Promise<Ref[]>   // Exportify CSV or "Artist - Title" lines
Ref = { title, artist, album, duration, spotify:{id, uri, url, isrc, image}, bpm?, key? }
```

### 4.4b `DJ.spotifyConnector` (spotify-connector.js — already written, read it)
Inside claude.ai the page can use the viewer's **Spotify connector** (no developer app, no login flow). Read-only.
```
available(): Promise<boolean>      // true inside claude.ai with the mcp capability (even before the viewer has allowed Spotify — the first call asks)
state                              // 'unknown'|'available'|'unavailable'|'needs_reauth'|'not_connected'|'not_allowed'
search(prompt, {limit≤20}): Promise<{tracks: Ref[], collections:[{kind:'playlist'|'album', uri, id, name, owner, url}], notes: string[]}>
                                   // natural language: "128 bpm big room", "my liked songs", "my playlists", "tracks like Animals by Martin Garrix"
collectionTracks(collection): Promise<Ref[]>   // tracks of a playlist/album from search results (may be partial — say so)
nowPlaying(): Promise<Ref|null>    // what the viewer is playing on Spotify now; call only from a click
errorMessage(err): string          // user-facing copy per McpError code (show it in the panel; rejections carry .code)
```
Refs from the connector usually include `bpm` (Spotify's tempo) — show it and use it as the reference track's BPM. Event: `spotify:connector {state, error}`.

### 4.5 `DJ.synth` (synth.js) — works on ANY BaseAudioContext (realtime or Offline)
```
VOICES: { kick, snare, clap, chat (closed hat), ohat, ride, crash, tom, rim, perc, shaker, cowbell, bass808, reese, sub, stab, pluck, chord, lead, vox, riser, downlifter, impact, sweep, horn, siren, laser, snareroll, ... }
KITS: { [id]: { name, voices: { trackName: { voice, params } } } }
play(ctx, dest, voice, time, opts={note(midi), vel 0..1, dur (s), kit params...}): void   // schedule one hit
renderOneShot(voice, opts): Promise<AudioBuffer>     // OfflineAudioContext at DJ.engine.ctx.sampleRate (or 48000)
osc(ctx, dest, type:'noise'|'siren'|'horn'|'laser', param0to1): { stop(time?) }   // sustained oscillator (controller OSC section)
```

### 4.6 `DJ.beatlab` (beatlab.js)
```
init(el) ; PRESETS: [{id, name, genre, bpm, key, kit, tracks...}]
play() ; stop() ; playing ; bpm
renderPreset(presetId, {bars}): Promise<{buffer, bpm, key}>   // used by app.js for demo tracks: 'house' (124 BPM, 8A) and 'bigroom' (128 BPM, 9A) MUST exist
renderPattern({bars}): Promise<AudioBuffer>                    // current pattern
output: GainNode → connected to DJ.engine.getInput('beatlab')
```

### 4.7 `DJ.screen` (screen.js)
`init(el)`. Optional `setZoom(seconds)`.

### 4.8 `DJ.ui` (controller.js)
```
init(el)
widgets: Map<id, Widget>   // every on-screen hardware control
Widget = { id, el, kind:'button'|'knob'|'fader'|'xfader'|'jog'|'pad'|'encoder'|'switch'|'strip', label, help,
           control(): string (current control key, resolves deck layers), press(vel), release(), setNorm(v01), nudge(delta) }
flash(id) ; highlight(id|null)   // used by the tour (draw a ring around a widget)
```
Widget ids are stable strings: `L.play`, `L.cue`, `L.sync`, `L.shift`, `L.pad1..8`, `L.mode1..4`, `L.jog`, `L.tempo`, `L.loop_in`, … for the right side `R.*`; mixer `ch1.hi`, `ch1.fader`, `mix.xfader`, `mix.master`, `fx1.lvl1`, `lib.browse`, `d1.load` (the four LOAD buttons), etc.: generally `<side or prefix>.<control suffix>`.

### 4.9 `DJ.easy` (easy.js)
`init()`. Owns the top-bar buttons (`#tb-easy #tb-automix #tb-rec #tb-settings #tb-help`; `#tb-import` is wired by app.js), `#automix-bar`, `#help-tip`, help mode, quick-start tour, keyboard shortcuts, MIDI learn, settings modal, the recording save dialog.

## 5. Events (`DJ.bus`)
`audio:unlocked` · `app:ready` · `app:demo-ready` · `view {name}` · `deck:loaded {deck, track}` · `deck:unloaded {deck}` · `deck:ended {deck}` · `deck:cues {deck, trackId, cues, loops, cuePoint}` (library persists) · `deck:pads {deck}` (pad LEDs changed) · `deck:grid {deck, trackId, bpm, firstBeat}` (grid edited; library persists) · `library:changed` · `library:selected {track}` · `library:queue` · `analysis:progress {id, p}` · `rec:done {blob, mime, seconds}` · `beatlab:state` · `midi:learned {widget}`.

## 6. Data formats
```
Track = { id, title, artist, album, genre, duration, bpm|null, firstBeat (s), key ('8A')|null, keyName ('Am')|null,
          gainDb (dB to add to reach the reference loudness), color (0..15)|null, rating 0..5, plays, lastPlayed, addedAt,
          hasAudio, source:'file'|'demo'|'beatlab'|'spotify', fileName, size, mime,
          spotify: {id, uri, url, isrc, image}|null,
          cues: [8 × {pos, color, label}|null], loops: [8 × {in, out, color}|null], cuePoint (s)|null }
Waveform = { rate: 150 /*points per second*/, length, peak: Uint8Array, low: Uint8Array, mid: Uint8Array, high: Uint8Array }
```
Beat grid is constant: beat k is at `firstBeat + k * 60 / bpm` (k may be negative).

## 7. Deck behaviour (ENGINE)
* DSP: `src/deck-dsp.js` defines `class DeckDSP` (pure JS, no DOM) and, when `registerProcessor` exists, registers `'deck-proc'` (AudioWorkletProcessor wrapping DeckDSP; params via `port.postMessage`, position reports ~every 20 ms with the context time they refer to). Engine loads it with `audioWorklet.addModule('src/deck-dsp.js')`; if that fails (file://) build a Blob from `DeckDSP.toString()` + the processor wrapper; if that fails, fall back to `ScriptProcessorNode` driving the same `DeckDSP` (loaded as a normal script, `window.DeckDSP`).
* Playback with arbitrary signed rate and cubic/Hermite interpolation (scratching backwards works). Tempo rate = `1 + tempo * range%`. Smooth rate changes (no zipper). 
* **Key lock**: WSOLA/OLA time-stretch in the DSP when `keylock` and |rate−1| > 0.001 and not scratching.
* **Play/Pause**: CDJ style. **CUE**: paused & away from cue → set cue (quantized if `g.quantize`); paused at cue → preview while held, return on release; playing → return to cue & pause. SHIFT+CUE → start of track. SHIFT+PLAY → stutter (jump to cue, keep playing). `play_led` blinks when paused with a track loaded; `cue_led` blinks when paused away from cue.
* **Hot cues** (pad mode 0): empty pad → set cue (quantized, default colour `DJ.HOTCUE_DEFAULT_COLORS`), set pad → jump (phase-preserving when quantize: keep the offset from the beat), paused → preview while held. SHIFT+pad → delete. Persist via `deck:cues`.
* **Roll** (1): while held, loop of `DJ.ROLL_SIZES[pad-1]` beats (×2^pad_param) starting at the quantized position, slip underneath, release → continue where the track would be.
* **Slicer** (2): current 8-beat domain (×2^pad_param bars) divided into 8 slices; pad k plays slice k while held (slip underneath); the pad of the currently playing slice is lit. **Slicer loop** (6): the domain loops.
* **Sampler** (3) / **Velocity sampler** (7): pads trigger sampler slots `bank*8 + pad-1` (`pad_prev/pad_next` switch bank 0..3); velocity scales volume in mode 7. Default slots are filled with `DJ.synth.renderOneShot` FX (horn, siren, riser, impact, laser, vox, snareroll, sweep… bank 0) and drums (bank 1).
* **Cue loop** (4): pad k jumps to hot cue k and starts a `loop_beats` loop there. **Saved loop** (5): pad k stores the active loop (if slot empty) or recalls it (jump + loop on); SHIFT+pad deletes.
* **Loops**: LOOP IN / LOOP OUT manual; AUTO LOOP toggles a `loop_beats` loop (quantized); 1/2X, 2X resize (1/32..64); RELOOP/EXIT. SHIFT+1/2X / 2X = beat jump by `loop_beats`. Seamless sample-accurate wrap.
* **Sync**: SYNC on → tempo follows master BPM (choose half/double so ratio ∈ [0.67,1.5]) and beat phase snaps to master. The first deck to play with sync becomes master; SHIFT+SYNC makes a deck master. A synced non-master deck ignores its own tempo fader (toast once: "Turn SYNC off to change this deck's tempo"). Master tempo changes propagate. Keep synced decks phase locked (small corrections).
* **Slip**: ghost playhead continues at normal rate while scratching/looping/rolling/censoring/hot-cue jumping; on release jump to ghost. `slip_active` state while holding a ghost.
* **Censor**: reverse while held with slip; SHIFT+censor toggles `reverse`.
* **Jog**: vinyl on + touch top → scratch (1 revolution = 1.8 s of audio, smoothed velocity, release resumes at play rate with a short ramp); side/vinyl off → pitch bend (rate offset ∝ rotation speed, decays); paused + not touched → fine search; SHIFT + jog → fast search (×20); `grid_slide` held + jog → move firstBeat; `grid_adjust` held + jog → change BPM (emit `deck:grid`). `bend_up/down` buttons → ±4% while held.
* **Needle** (`dN.needle` 0..1, −1 released): seek when paused, or with SHIFT while playing.
* `deck:ended` when playback reaches the end (deck stops).
* Auto gain: pre-trim gain = `track.gainDb` when `g.autogain`.

## 8. Mixer & FX (ENGINE)
* Channel: input select (`chN.input`: DECK or BEAT LAB. If any channel selects BEAT LAB, Beat Lab feeds that channel; otherwise Beat Lab goes straight to master) → autogain → TRIM (−∞…0 dB at centre…+9 dB) → 3-band isolator EQ (crossovers ≈ 250 Hz / 3.2 kHz, LR4; knob 0 = kill, 0.5 = 0 dB, 1 = +6 dB) → COLOR FX → PFL tap (pre-fader) → channel fader (curve `mix.fader_curve`) → crossfader assign gain (curve `mix.xf_curve`, constant-power at low settings, sharp cut at high) → FX unit routing → master bus.
* COLOR FX (`mix.color_fx`, per-channel `chN.color`, centre ±0.02 = bypass, `mix.color_param`): FILTER (left LPF sweep 20 kHz→80 Hz, right HPF 20 Hz→8 kHz, resonance from param), ECHO (beat-synced echo with LPF on left / HPF on right, amount = feedback+wet), JET (flanger, left/right = different sweep), PITCH (pitch shift down/up up to ±12 st, delay-line or worklet shifter).
* Beat FX units 1 & 2: three slots each (`fxU.onS`, `fxU.lvlS`, `fxU.typeS` from `DJ.FX_TYPES`), timing `DJ.FX_BEATS[fxU.beats]` beats at `fxU.bpm` (TAP) or master BPM. Channels assigned with `chN.fx1/fx2` pass through the unit (post-fader insert; a channel on both goes through 1 then 2). Dry/wet per slot = level; types: ECHO, PING PONG, REVERB (generated impulse), DELAY, FLANGER, PHASER, FILTER LFO, HPF, LPF, TRANS (beat gate), BITCRUSH, SPIRAL (pitch-rising echo). Effect tails ring out after OFF.
* Master: sum + sampler bus (`mix.sampler_vol`) + oscillator bus (`mix.osc_vol`) + mic (`mix.mic_on/level/hi/low`) → limiter (`mix.limiter`) → `mix.master` → output. Booth output and headphone (cue) output optionally go to other devices with `HTMLMediaElement.setSinkId` (MediaStreamDestination → <audio>); cue mix = PFL'd channels (+ sampler if `mix.sampler_cue`) blended with master by `mix.hp_mix`, level `mix.hp_level`. `mix.split_cue` on and no cue device → output master mono left + cue mono right on the main output.
* OSC buttons (hold): `DJ.synth.osc(ctx, oscBus, type, mix.osc_param)`.
* Meters: peak with fall-off.

## 9. Controller layout (CONTROLLER) — a faithful four-channel performance controller
Matte black chassis with subtle top plate texture, rounded corners, white silkscreen labels in condensed caps, SHIFT functions printed small in blue under buttons, two large brushed-metal jog wheels with an illuminated ring and a centre on-jog display. Proportions ≈ 1440 × 760 design pixels, scaled to fit the container width (keep aspect; on phones it is small but complete; allow a "deck focus" zoom toggle is optional).

Left → right: **Deck section (left, decks 1/3)** · **Mixer (4 channels)** · **Deck section (right, decks 2/4)**.

Each deck section:
* Top row: FX unit (FX1 on the left deck, FX2 on the right): 3 level knobs with ON buttons under them, BEATS knob (encoder that steps `fxU.beats`), TAP button, small LCD-style readout of the three effect names + beats.
* Under it: DECK 1 / DECK 3 buttons (layer), VINYL, SLIP, CENSOR (shift: REVERSE), GRID ADJUST, GRID SLIDE, KEY LOCK (shift: TEMPO RANGE) — also a separate TEMPO RANGE button.
* NEEDLE SEARCH touch strip (horizontal) above the jog.
* Jog wheel (≈ 300px): brushed metal platter with a position marker rotating with playback; inner on-jog display (circular) showing: playhead position ring (elapsed), current BPM, time remaining, deck number, VINYL / SLIP / SYNC indicators; outer LED ring lit in deck colour, flashes on beats near the end of the track.
* Tempo fader (long, vertical, centre detent with LED at 0%), SYNC (shift: MASTER) near it, BEND −/+ not required on hardware.
* Loop section: LOOP IN (shift 4-beat), LOOP OUT, RELOOP/EXIT, AUTO LOOP, 1/2X (shift JUMP ◄), 2X (shift JUMP ►), with a small display of loop beats.
* Performance pads: mode buttons HOT CUE / ROLL / SLICER / SAMPLER (shift: CUE LOOP / SAVED LOOP / SLICER LOOP / VELOCITY SAMPLER printed in blue), PARAMETER ◄ ►, then 8 rubber RGB pads (2 rows × 4) lit with `engine.padState`.
* Bottom: SHIFT, CUE (orange LED ring), PLAY/PAUSE (green LED ring) — big round buttons.

Mixer (centre):
* Top: BROWSE rotary encoder (turn = `lib.browse` ±1 per detent; push = `lib.press`), BACK, LOAD PREPARE, four LOAD buttons (1, 2, 3, 4 — `d1.load…d4.load`), SAMPLER VOLUME knob, OSC section: NOISE / SIREN / HORN / LASER buttons + OSC VOLUME + OSC PARAMETER, MIC: MIC ON + LEVEL (+ HI/LOW small).
* Sound colour FX row: ECHO / JET / PITCH / FILTER buttons (lit = selected) + COLOR PARAMETER knob.
* Four channel strips: INPUT switch (DECK / BEAT LAB), TRIM, HI, MID, LOW, COLOR knobs (white indicator line, centre-detent knobs show the arc from centre), FX1 / FX2 assign buttons, channel level meter (15 LEDs: green/orange/red), CUE (headphone) button, long channel fader.
* Right of the strips: MASTER LEVEL, BOOTH LEVEL, master stereo meter, HEADPHONES MIX + LEVEL, MASTER CUE, SPLIT CUE.
* Front edge: crossfader (wide, centre), X-FADER ASSIGN switches per channel (A/THRU/B), X-FADER CURVE and CH FADER CURVE knobs, QUANTIZE and REC buttons with LEDs.

Interaction: knobs drag vertically (and horizontally) with fine mode when SHIFT key held; wheel scroll adjusts; double-click/double-tap resets to default; encoders send impulses. Faders drag along their axis; clicking the track jumps; double-click resets. Buttons: pointerdown = press, pointerup/cancel = release (momentary); toggles toggle on press. Jog: pointer within the inner 72% radius = top touch (`dN.jog_touch` press), outer ring = side; rotation computed from angle delta around the centre → `engine.jog(n, deltaRevs)`; mouse wheel over a jog = pitch bend. Pads: pointer pressure → velocity when available. All controls reflect state changes made elsewhere (keyboard, MIDI, automix moves faders on screen). Every widget gets `title`-less accessible name (`aria-label` = label) and `data-widget` = id. Help mode (`g.help`): EASY shows tooltips; CONTROLLER only exposes `DJ.ui.widgets`.

## 10. Screen (SCREEN)
Top "laptop screen" area: for the two active layer decks (or all four when `g.view4`) a row each containing: deck badge in deck colour, title/artist, key (Camelot, coloured when harmonically compatible with the other deck), BPM (effective, with ±% pitch), elapsed/remaining time, SYNC/MASTER/KEYLOCK/SLIP/QUANTIZE badges, a full-track overview (click/drag to seek, played part dimmed, hot cue markers, loop region), and a large scrolling waveform (centre playhead, 3-band colour from Waveform low/mid/high, beat grid lines with bar numbers every 4 beats, hot cue flags with numbers, loop region shading, slip ghost marker). Below the two scrolling waveforms a **beat-match meter** (phase offset bars between the two active decks) and a phrase counter ("bar 33 · 16 bars to the break" style: show bar.beat and 8-bar phrase position). Zoom buttons +/−. Empty deck: designed empty state "Drop a song here or press LOAD". Dropping an audio file onto a deck row → import + load on that deck. Smooth 60 fps.

## 11. Library & Spotify (LIBRARY)
Left sidebar: Library (all), Crates (user-made; create/rename/delete), Demo & Beat Lab renders, History, Automix queue, **Spotify** (connect panel or playlists list), Imported playlists (from Spotify/CSV). Main: search box, track table (columns: #, title, artist, BPM, key, time, match indicator; sortable; keyboard navigable; virtualized if > 300 rows), row colours for played/loaded, drag a row onto a deck (screen deck row or controller jog) to load, double-click → load to the first stopped deck, context buttons: Load 1/2/3/4, Queue, Remove, Link audio file (for references). Reference tracks (no audio) are dimmed with "Find audio" actions: auto-match by normalized title+artist against local files; "Link file…" picker; outbound search links (https only) to Beatport, Bandcamp, Apple Music and YouTube Music search pages, plus "Open in Spotify". Importing audio files whose title/artist match an existing reference attaches the audio to that reference instead of duplicating.
**Next-track suggestions** strip (when g.easy): top 5 from `suggest()` with key/BPM match chips.
**Spotify panel — connector first**: on mount call `DJ.spotifyConnector.available()`. When true (inside claude.ai), the panel's primary UI is **Search Spotify**: a search box with example chips ("my liked songs", "my playlists", "128 bpm big room", "tracks like …"), results as a track list (title, artist, BPM from Spotify, time, Open in Spotify link) with "Add" per row and "Add all to crate…" (→ `DJ.library.addReferences(refs, crateName)`), collection results (playlists/albums) with "Show tracks" (→ `collectionTracks`, note that the list can be partial) and "Import as crate", a "Now playing on Spotify → add" button, explanation notes from the connector shown small, and per-error messages from `errorMessage(err)` (with a retry button for approval_required / server_unavailable). The PKCE login (below) stays available as "Connect with your own Spotify app" for the local copy (when available() is false it is the primary option, as described below).
**Spotify panel copy**: explains in one or two plain sentences that Spotify does not allow any DJ app to play or mix its songs, so this imports your playlists as track lists to match with files you own. Then:
1. "Connect Spotify" (PKCE, scopes `playlist-read-private playlist-read-collaborative user-library-read`): needs a Client ID from the user's own Spotify developer app (step-by-step instructions inline: create app at developer.spotify.com/dashboard, add the shown Redirect URI exactly (`http://127.0.0.1:<port>/…` works for local use; `localhost` is not allowed by Spotify), paste Client ID). In `DJ.env.sandboxed` explain this only works in the local copy and show option 2/3 prominently.
2. "Import CSV" (Exportify-style CSV: headers like `Track URI, Track Name, Artist Name(s), Album Name, Duration (ms), Tempo, Key, Mode`).
3. "Paste a track list" (`Artist - Title` per line).
API notes (Feb 2026 Spotify changes): list playlists `GET https://api.spotify.com/v1/me/playlists?limit=50` (paginate `next`); playlist contents `GET /v1/playlists/{id}/items?limit=50` (fallback `/tracks`), each entry's track is `entry.item || entry.track` (skip `null`/non-track/local), only playlists the user owns or collaborates on return items (show a friendly message on 403); liked songs `GET /v1/me/tracks?limit=50`; search `GET /v1/search?type=track&q=…&limit=10`. Token endpoint `https://accounts.spotify.com/api/token` (PKCE, refresh_token). Store tokens in localStorage. Redirect back: strip `?code&state` with `history.replaceState`. Handle 401 (refresh), 429 (Retry-After), network/CSP errors (message: "Spotify can't be reached from this view").

## 12. Beat Lab (BEATLAB) — "EDM pad"
Full view (`#beat-lab`). Top: transport (PLAY/STOP, BPM with tap + nudge, SYNC TO DECKS toggle (tempo = `engine.masterBpm()`, starts on the master deck's next bar via `engine.nextBeatTime(4)`), swing, master volume, pattern length 16/32, output selector "Direct to master" / "Mixer channel 3" / "Mixer channel 4" (sets `chN.input` = BEAT LAB), REC (record pads into the pattern), "Send to deck" (render N bars → `DJ.library.addBuffer(…, {source:'beatlab'})` → load on the chosen deck), "Export" (local: WAV via `DJ.saveFile`; if it returns `'rejected_extension'`, record the pattern in real time to `.webm` with MediaRecorder and save that).
**Presets** (ready to play, one click): at least 14 genre presets with kits, drums, bassline and chord/stab parts: House (124, 8A), Deep House, Tech House, Big Room (128, 9A), Progressive, Future House, Techno, Trance (138), Dubstep (140 half-time), Trap (140), Future Bass (150), Drum & Bass (174), Hardstyle (150), Moombahton (108), UK Garage (2-step), Jersey Club, Melbourne Bounce, Afro House. Each has 2–4 pattern variations (A/B/C/D: intro, groove, build, drop) the user can switch live.
**Sequencer**: tracks (Kick, Clap, Snare, Closed hat, Open hat, Perc, Bass, Chords/Stab, Lead, FX) with step grid (16/32), per-step velocity (tap cycles off → on → accent), per-track sound select from the kit, volume, mute, solo, pitch; melodic tracks pick notes from the preset key/scale (per-step note editing via a small piano/scale picker). Clear, randomize (genre-aware), copy A→B, undo/redo, save user patterns (localStorage).
**Pad grid**: 4×4 big velocity pads (like a drum machine) for live finger drumming; banks: DRUMS, BASS (scale notes), CHORDS, FX (riser, impact, horn, siren, laser, vox, sweep, downlifter); keyboard keys 1-4 / Q-R / A-F / Z-V; pads light with the playing step; "note repeat" (1/8, 1/16 while held). Custom samples: drop a file on a pad to replace its sound.
Uses a lookahead scheduler (25 ms timer, 120 ms ahead) on `DJ.engine.ctx`; plays through `DJ.beatlab.output → DJ.engine.getInput('beatlab')`. Visual: hardware-style groovebox in the same black chassis language as the controller, RGB pads, step LEDs chasing.

## 13. Easy-DJ system (EASY)
* Top bar: Easy mode toggle (`g.easy`), Automix toggle, Rec (`mix.rec`, LED from `mix.recording`), Settings, Help (`g.help`).
* **Automix bar** (`#automix-bar`, slim row above the controller): queue preview (next 3), MIX NOW, style (`auto.style`), length (`auto.beats`), progress of the running transition. Automix: when the playing master deck is `auto.beats` beats + 8 s from its end (or MIX NOW), take the next queued (or `library.suggest()[0]`) track, load it on the other side's deck, sync, cue to its first beat aligned to the next bar (phrase-aligned when possible), start it, and animate controls over `auto.beats` beats: BLEND (crossfader + low-EQ swap halfway), EQ SWAP (bass swap at the middle bar, highs/mids blend), ECHO OUT (FX echo on the outgoing channel then cut), FILTER (HPF sweep out via COLOR filter, then cut), CUT (on the next bar). Moves real controls with `DJ.ctl.set` so knobs move on screen. Any manual touch of those controls cancels the automation (src !== 'automix').
* **Help mode**: hovering / tapping a `[data-widget]` shows `#help-tip` with label, help text (from the widget or `DJ.ctl.meta(control).help`) and its keyboard shortcut; tapping in help mode does not operate the control.
* **Quick-start tour** (5 steps with `DJ.ui.highlight`): load a track, play, sync, blend with the crossfader & EQ, try pads/FX. Offered once on first visit (non-blocking card), re-openable from Help.
* **Keyboard shortcuts** (shown in Help): deck A: `Q` play, `W` cue, `E` sync, `1-8` pads… deck B: `P` play, `O` cue, `I` sync, `Shift+1-8` pads…; arrows browse; `Enter` load to deck A / `Shift+Enter` deck B; `Z/X` nudge crossfader; `Space` mix now in automix. Ignore keys while typing in inputs.
* **MIDI** (Web MIDI if allowed): device list; MIDI LEARN: click "Learn", touch an on-screen control, move a hardware control → mapping {status, data1} → widget id (buttons: note on/off → press/release; CC: 0..127 → setNorm; relative encoders for jog/browse (values 1..63 = +, 65..127 = −)). Mappings saved in localStorage. Explain gracefully when MIDI is unavailable (e.g. in the embedded view).
* **Settings modal**: audio outputs (master, headphones/cue, booth via `engine.setOutput`), split cue, latency readout, easy-mode options, quantize, auto gain, MIDI section, "Reset controls", "Clear library".
* **Recording save**: on `rec:done` open a modal with duration and "Save recording" (`DJ.saveFile(blob, 'dj-mix-<date>.webm')`).

## 14. Visual design
Night-club hardware look: room `--bg` #0b0c0e, chassis #1a1b1e with a faint top-plate gradient and inner bevels, white condensed-caps silkscreen (`--font-cond`), blue SHIFT-layer print, brushed-metal jogs (conic-gradient), rubber pads that glow with their RGB colour, LED rings. Screen area is a dark display (#070809) with crisp waveforms in `--wf-low/mid/high`. Deck colours `--deck1..4`. Sharp accent `--accent` red. Page UI (library, modals, Beat Lab chrome) uses the same dark palette with Barlow. Avoid gimmicks: no gradients across the page, no emoji icons, no neon glow on text.

## 15. Testing
Use Playwright (`require('playwright')`, `chromium.launch({args:['--autoplay-policy=no-user-gesture-required']})`) against `python3 -m http.server` from `dj-booth/`. Put tests under `dj-booth/test/` as CommonJS (`smoke.cjs` etc. — ESM `import` cannot resolve the globally installed playwright, `require` can). Fail on any console error/pageerror. Verify with real assertions (engine position advances, sync matches BPM within 0.05, hot cue jump lands on the cue, pads light, Beat Lab plays & renders). Screenshots go to `dj-booth/test/shots/` (git-ignored).
