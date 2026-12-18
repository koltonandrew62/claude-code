#!/usr/bin/env python3
"""Voice script JSON files (unreal/Story/script/*.json).

Engines:
  kokoro      (default) Free, open-source Kokoro-82M (Apache 2.0, commercial use allowed), runs on CPU.
              Model files (~350 MB) are downloaded once from GitHub into unreal/Tools/.kokoro/.
              Speaks English and Mandarin. Lines in Korean or Russian are skipped (kept from ElevenLabs).
  elevenlabs  Uses the environment's ElevenLabs key (added by the proxy). Only voices lines with no WAV yet.
  chatterbox  Free, open-source Chatterbox (MIT), the most expressive: acts lines out (shouts, breaks up).
              Clones each character's voice from a reference clip in unreal/Story/voice_refs/ (made by
              --build-refs with Kokoro, so every character keeps the voice they had). Speaks English plus
              Korean, Russian and Mandarin (multilingual model). Slow on CPU (~25 s per line), so raw renders
              are kept in git: unreal/Story/voice_raw_cbx/<line_id>.flac.
              Needs torch + chatterbox-tts (a separate venv), and HF_HUB_DISABLE_XET=1 on this network.

Each line is rendered raw, then mastered by master.py (room acoustics, delivery EQ, radio, level):
  raw Kokoro renders:      unreal/Tools/.cache/raw/<line_id>.wav   (not in git; re-rendered on demand, free)
  raw ElevenLabs renders:  unreal/Story/voice_raw/<line_id>.*     (in git; they cost credits)
Writes, per line:  unreal/Content/Audio/VO/<scene>/<line_id>.wav  (44.1 kHz mono 16-bit, Unreal-ready)
                   unreal/Content/Audio/VO/manifest.json  (engine, voice, render and master version per line)
Per script:        unreal/Content/Data/DT_Subtitles_<script>.csv  (Name,Scene,Speaker,SpeakerName,Text,Audio,Duration)
                   unreal/Content/Data/DT_DialogueAudio_<script>.csv  (rows for FBMDialogueAudioRow)
Per scene:         unreal/Story/voice_preview/<scene>.mp3  (all lines back to back, for listening)

Script line format: [id, speaker, spoken, fx?, subtitle?]; fx is '', 'radio', 'child' or 'child_radio'.
Voices per speaker are in unreal/Story/script/cast.json ('voices' for ElevenLabs, 'kokoro' for Kokoro).
Needs ffmpeg; Kokoro also needs:  pip install kokoro-onnx soundfile

Usage:  python3 unreal/Tools/voice.py [--engine kokoro|elevenlabs|chatterbox] [--remaster] [--only id,id] [script.json ...]
        (no scripts = all of opening, act1, act2, act3; --remaster re-runs mastering from the raw renders;
         --only renders just those line ids)
        python3 unreal/Tools/voice.py --build-refs    (Kokoro reference clips for Chatterbox)
"""
import argparse, csv, hashlib, json, math, os, re, shutil, subprocess, sys, tempfile

import master as M

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VO_ROOT = os.path.join(ROOT, 'Content', 'Audio', 'VO')
MANIFEST = os.path.join(VO_ROOT, 'manifest.json')
RAW_KOKORO = os.path.join(ROOT, 'Tools', '.cache', 'raw')
RAW_ELEVEN = os.path.join(ROOT, 'Story', 'voice_raw')
RAW_CBX = os.path.join(ROOT, 'Story', 'voice_raw_cbx')
REFS = os.path.join(ROOT, 'Story', 'voice_refs')
RENDER_VERSION = 2          # bump to re-render every Kokoro line
DELIVERY_SPEED = {'shout': 1.08, 'quiet': 0.92, 'normal': 1.0}
KOREAN_OR_RUSSIAN = re.compile('[\u0400-\u04ff\uac00-\ud7af\u1100-\u11ff]')
CJK = re.compile('[\u4e00-\u9fff]')
HANGUL = re.compile('[\uac00-\ud7af\u1100-\u11ff]')
CYRILLIC = re.compile('[\u0400-\u04ff]')

# --- ElevenLabs -------------------------------------------------------------------------------
EL_MODEL = 'eleven_multilingual_v2'
EL_SETTINGS = {'stability': 0.45, 'similarity_boost': 0.8, 'style': 0.35, 'use_speaker_boost': True}


class QuotaError(RuntimeError):
    pass


def elevenlabs(voice_id, text, out_path):
    body = json.dumps({'text': text, 'model_id': EL_MODEL, 'voice_settings': EL_SETTINGS})
    url = f'https://api.elevenlabs.io/v1/text-to-speech/{voice_id}?output_format=mp3_44100_128'
    for attempt in range(4):
        r = subprocess.run(['curl', '-sS', '-o', out_path, '-w', '%{http_code}', '-X', 'POST', url,
                            '-H', 'xi-api-key: proxy-injected', '-H', 'Content-Type: application/json',
                            '--data-binary', body], capture_output=True, text=True)
        if r.stdout.strip() == '200':
            return
        err = open(out_path, errors='replace').read(300) if os.path.exists(out_path) else r.stderr
        if 'quota' in err or 'credits' in err or r.stdout.strip() == '402':
            raise QuotaError(err)
        print(f'  retry {attempt + 1}: HTTP {r.stdout.strip()} {err}', file=sys.stderr)
    raise RuntimeError(f'TTS failed for: {text[:40]}')


# --- Kokoro -----------------------------------------------------------------------------------
KOKORO_DIR = os.environ.get('KOKORO_DIR', os.path.join(ROOT, 'Tools', '.kokoro'))
KOKORO_URL = 'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/'
_kokoro = None


def kokoro_model():
    global _kokoro
    if _kokoro is None:
        from kokoro_onnx import Kokoro
        os.makedirs(KOKORO_DIR, exist_ok=True)
        for f in ('kokoro-v1.0.onnx', 'voices-v1.0.bin'):
            p = os.path.join(KOKORO_DIR, f)
            if not os.path.exists(p):
                print('downloading', f)
                subprocess.run(['curl', '-sSL', '-o', p, KOKORO_URL + f], check=True)
        _kokoro = Kokoro(os.path.join(KOKORO_DIR, 'kokoro-v1.0.onnx'), os.path.join(KOKORO_DIR, 'voices-v1.0.bin'))
    return _kokoro


def kokoro_voice(spec):
    """spec: 'am_michael' or {'am_adam': 0.5, 'am_onyx': 0.5} (a blend of style vectors)."""
    if isinstance(spec, str):
        return spec
    k = kokoro_model()
    return sum(k.get_voice_style(name) * w for name, w in spec.items())


def kokoro(spec, text, out_path, lang, speed):
    import soundfile as sf
    samples, sr = kokoro_model().create(text, voice=kokoro_voice(spec), speed=speed, lang=lang)
    sf.write(out_path, samples, sr)


# --- Chatterbox -------------------------------------------------------------------------------
CBX_RENDER_VERSION = 1      # bump to re-render every Chatterbox line
CBX_PARAMS = {'shout': (0.85, 0.3), 'quiet': (0.4, 0.5), 'normal': (0.55, 0.45)}  # (exaggeration, cfg_weight)
CBX_RATE = {'en': 14, 'ko': 5, 'zh': 5, 'ru': 12}  # rough characters per second, for the length check
REF_TEXT = ("I've been out here a long time, and I've seen a lot of weather. Some days the ice holds, "
            "and some days it doesn't. You learn to listen to it, and you learn to wait. "
            "That's all any of us can really do.")
_cbx = {}


def cbx_lang(text):
    if HANGUL.search(text):
        return 'ko'
    if CYRILLIC.search(text):
        return 'ru'
    if CJK.search(text):
        return 'zh'
    return 'en'


def cbx_model(kind):
    if kind not in _cbx:
        import torch
        torch.set_num_threads(4)
        if kind == 'en':
            from chatterbox.tts import ChatterboxTTS
            _cbx[kind] = ChatterboxTTS.from_pretrained(device='cpu')
        else:
            from chatterbox.mtl_tts import ChatterboxMultilingualTTS
            _cbx[kind] = ChatterboxMultilingualTTS.from_pretrained(device='cpu')
    return _cbx[kind]


def chatterbox(ref, text, out_path, kind, lid):
    """Render one line; retry with a new seed when the length is far off. Returns seconds."""
    import torch, soundfile as sf
    lang = cbx_lang(text)
    ex, cfg = CBX_PARAMS[kind]
    m = cbx_model('en' if lang == 'en' else 'mtl')
    expected = max(0.8, len(text) / CBX_RATE[lang])
    best = None
    for attempt in range(3):
        torch.manual_seed(int(hashlib.sha1(f'{lid}|{attempt}'.encode()).hexdigest()[:8], 16))
        if lang == 'en':
            w = m.generate(text, audio_prompt_path=ref, exaggeration=ex, cfg_weight=cfg)
        else:
            w = m.generate(text, language_id=lang, audio_prompt_path=ref, exaggeration=ex, cfg_weight=cfg)
        x = w.squeeze().detach().cpu().numpy()
        secs = len(x) / m.sr
        score = abs(math.log(max(secs, 0.05) / expected))
        if best is None or score < best[0]:
            best = (score, x, secs)
        if expected * 0.35 <= secs <= expected * 3 + 1:
            break
        print(f'  retry {attempt + 1}: {secs:.1f} s, expected about {expected:.1f} s', flush=True)
    sf.write(out_path, best[1], m.sr, subtype='PCM_16')
    return best[2]


def file_digest(path):
    return hashlib.sha1(open(path, 'rb').read()).hexdigest()[:12]


def build_refs():
    """One ~10 s reference clip per speaker, read by Kokoro in that speaker's voice."""
    import soundfile as sf
    cast = json.load(open(os.path.join(ROOT, 'Story', 'script', 'cast.json'), encoding='utf-8'))
    os.makedirs(REFS, exist_ok=True)
    for speaker in cast['names']:
        k = cast.get('kokoro', {}).get(speaker)
        spec = k['voice'] if k else cast.get('ref_voice', {}).get(speaker)
        if spec is None:
            print('no reference voice for', speaker)
            continue
        if k:
            lang = k.get('lang', 'en-us')
        else:
            first = spec if isinstance(spec, str) else max(spec, key=spec.get)
            lang = 'en-gb' if first.startswith('b') else 'en-us'
        samples, sr = kokoro_model().create(REF_TEXT, voice=kokoro_voice(spec), speed=1.0, lang=lang)
        sf.write(os.path.join(REFS, speaker + '.flac'), samples, sr, subtype='PCM_16')
        print(f'{speaker}: {len(samples) / sr:.1f} s ({spec})')


# --- shared -----------------------------------------------------------------------------------
def save_manifest(manifest):
    os.makedirs(VO_ROOT, exist_ok=True)
    tmp = MANIFEST + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(manifest, f, indent=0, sort_keys=True)
    os.replace(tmp, MANIFEST)


def ffmpeg(*args):
    subprocess.run(['ffmpeg', '-v', 'error', '-y', *args], check=True)


def duration(path):
    r = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
                       capture_output=True, text=True)
    return round(float(r.stdout.strip() or 0), 2)


def load(script_path):
    data = json.load(open(script_path, encoding='utf-8'))
    cast = json.load(open(os.path.join(ROOT, 'Story', 'script', 'cast.json'), encoding='utf-8'))
    for key in ('voices', 'names', 'kokoro', 'ref_voice'):  # shared cast; a script's own entries win
        data[key] = {**cast.get(key, {}), **data.get(key, {})}
    return data


def voice_script(script_path, engine, manifest, remaster=False, only=None):
    data = load(script_path)
    name = os.path.splitext(os.path.basename(script_path))[0]
    rows, tmp, stopped = [], tempfile.mkdtemp(), None
    os.makedirs(os.path.join(ROOT, 'Story', 'voice_preview'), exist_ok=True)
    os.makedirs(RAW_KOKORO, exist_ok=True)
    os.makedirs(RAW_ELEVEN, exist_ok=True)
    os.makedirs(RAW_CBX, exist_ok=True)
    for scene in data['scenes']:
        vo_dir = os.path.join(VO_ROOT, scene['id'])
        os.makedirs(vo_dir, exist_ok=True)
        wavs = []
        for line in scene['lines']:
            lid, speaker, text = line[0], line[1], line[2]
            fx = line[3] if len(line) > 3 else ''
            subtitle = line[4] if len(line) > 4 else text
            wav = os.path.join(vo_dir, lid + '.wav')
            digest = hashlib.sha1(f'{text}|{fx}'.encode()).hexdigest()[:12]
            kind = M.delivery(lid, scene['id'], text)
            entry = manifest.get(lid, {})
            raw = os.path.join(ROOT, entry['raw']) if entry.get('raw') else None
            rendered = False
            if engine == 'chatterbox':
                ref = os.path.join(REFS, speaker + '.flac')
                refh = file_digest(ref) if os.path.exists(ref) else None
                todo = (refh is not None and
                        (entry.get('engine') != 'chatterbox' or entry.get('text') != digest or
                         entry.get('voice') != refh or entry.get('rv') != CBX_RENDER_VERSION or
                         not (raw and os.path.exists(raw))))
            elif engine == 'kokoro':
                k = data['kokoro'].get(speaker)
                todo = (k is not None and not KOREAN_OR_RUSSIAN.search(text) and
                        (entry.get('engine') != 'kokoro' or entry.get('text') != digest or
                         entry.get('voice') != k['voice'] or entry.get('rv') != RENDER_VERSION or
                         not (raw and os.path.exists(raw))))
            else:
                todo = not os.path.exists(wav) and not stopped
            if only is not None and lid not in only:
                todo = False
            if todo:
                print(f'{lid}  {speaker} [{kind}]: {text[:60]}', flush=True)
                try:
                    if engine == 'chatterbox':
                        raw = os.path.join(RAW_CBX, lid + '.flac')
                        secs = chatterbox(ref, text, raw, kind, lid)
                        entry = {'engine': 'chatterbox', 'voice': refh, 'text': digest, 'rv': CBX_RENDER_VERSION}
                        print(f'  {secs:.1f} s', flush=True)
                    elif engine == 'kokoro':
                        raw = os.path.join(RAW_KOKORO, lid + '.wav')
                        lang = 'cmn' if CJK.search(text) else k.get('lang', 'en-us')
                        kokoro(k['voice'], text, raw, lang, k.get('speed', 1.0) * DELIVERY_SPEED[kind])
                        entry = {'engine': 'kokoro', 'voice': k['voice'], 'text': digest, 'rv': RENDER_VERSION}
                    else:
                        raw = os.path.join(RAW_ELEVEN, lid + '.mp3')
                        elevenlabs(data['voices'][speaker], text, raw)
                        entry = {'engine': 'elevenlabs', 'voice': data['voices'][speaker], 'text': digest}
                    entry['raw'] = os.path.relpath(raw, ROOT)
                    manifest[lid] = entry
                    rendered = True
                except QuotaError as e:
                    stopped = str(e)[:200]
                    print('STOPPED, out of ElevenLabs credits:', stopped)
                    continue
                except Exception as e:
                    if engine != 'chatterbox':
                        raise
                    print(f'  FAILED {lid}: {e!r}', flush=True)  # leave the old take in place; a re-run retries
                    raw = os.path.join(ROOT, entry['raw']) if entry.get('raw') else None
            elif os.path.exists(wav) and not (raw and os.path.exists(raw)) and entry.get('mv') != M.MASTER_VERSION:
                # a take from before raw renders were kept (the early ElevenLabs lines): keep it as its own raw
                raw = os.path.join(RAW_ELEVEN, lid + '.wav')
                shutil.copyfile(wav, raw)
                entry = {**entry, 'engine': entry.get('engine', 'elevenlabs'), 'text': digest,
                         'raw': os.path.relpath(raw, ROOT)}
                manifest[lid] = entry
            if raw and os.path.exists(raw) and (rendered or remaster or entry.get('mv') != M.MASTER_VERSION
                                                or not os.path.exists(wav)):
                M.master(raw, wav, lid, scene['id'], text, fx)
                manifest[lid]['mv'] = M.MASTER_VERSION
                if rendered:
                    save_manifest(manifest)
            if not os.path.exists(wav):
                continue
            wavs.append(wav)
            rows.append({'Name': lid, 'Scene': scene['id'], 'Speaker': speaker,
                         'SpeakerName': data['names'].get(speaker, speaker), 'Text': subtitle,
                         'Audio': f'/Game/Audio/VO/{scene["id"]}/{lid}.{lid}', 'Duration': duration(wav)})
        if not wavs:
            continue
        # preview: lines back to back with a short gap
        gap = os.path.join(tmp, 'gap.wav')
        ffmpeg('-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', '0.45', '-c:a', 'pcm_s16le', gap)
        lst = os.path.join(tmp, scene['id'] + '.txt')
        with open(lst, 'w') as f:
            for w in wavs:
                f.write(f"file '{w}'\nfile '{gap}'\n")
        ffmpeg('-f', 'concat', '-safe', '0', '-i', lst, '-c:a', 'libmp3lame', '-b:a', '128k',
               os.path.join(ROOT, 'Story', 'voice_preview', scene['id'] + '.mp3'))
    total = sum(len(s['lines']) for s in data['scenes'])
    if not rows:
        print(f'{name}: nothing voiced yet.', stopped or '')
        return
    with open(os.path.join(ROOT, 'Content', 'Data', f'DT_Subtitles_{name}.csv'), 'w', newline='', encoding='utf-8') as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()), lineterminator='\n')
        w.writeheader()
        w.writerows(rows)
    # Same lines as rows for FBMDialogueAudioRow (BMTypes.h): row name -> imported SoundWave
    with open(os.path.join(ROOT, 'Content', 'Data', f'DT_DialogueAudio_{name}.csv'), 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f, lineterminator='\n')
        w.writerow(['Name', 'Sound', 'VolumeMultiplier', 'bDurationFromSound'])
        w.writerows([[r['Name'], r['Audio'], 1.0, True] for r in rows])
    missing = total - len(rows)
    note = f', {missing} still need a voice' if missing else ''
    print(f'{name}: {len(rows)} of {total} lines, {sum(r["Duration"] for r in rows):.0f} s of audio{note}', flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--engine', choices=['kokoro', 'elevenlabs', 'chatterbox'], default='kokoro')
    ap.add_argument('--build-refs', action='store_true', help='make the Chatterbox reference clips with Kokoro')
    ap.add_argument('--only', help='comma-separated line ids to render (others are left as they are)')
    ap.add_argument('--remaster', action='store_true', help='re-run mastering for every line from its raw render')
    ap.add_argument('scripts', nargs='*')
    a = ap.parse_args()
    if a.build_refs:
        build_refs()
        return
    only = set(a.only.split(',')) if a.only else None
    scripts = a.scripts or [os.path.join(ROOT, 'Story', 'script', f + '.json') for f in ('opening', 'act1', 'act2', 'act3')]
    manifest = json.load(open(MANIFEST)) if os.path.exists(MANIFEST) else {}
    try:
        for s in scripts:
            voice_script(s, a.engine, manifest, a.remaster, only)
    finally:
        save_manifest(manifest)


if __name__ == '__main__':
    main()
