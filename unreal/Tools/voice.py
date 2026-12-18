#!/usr/bin/env python3
"""Voice script JSON files (unreal/Story/script/*.json).

Engines:
  kokoro      (default) Free, open-source Kokoro-82M (Apache 2.0, commercial use allowed), runs on CPU.
              Model files (~350 MB) are downloaded once from GitHub into unreal/Tools/.kokoro/.
              Speaks English and Mandarin. Lines in Korean or Russian are skipped (kept from ElevenLabs).
  elevenlabs  Uses the environment's ElevenLabs key (added by the proxy). Only voices lines with no WAV yet.

Writes, per line:  unreal/Content/Audio/VO/<scene>/<line_id>.wav  (44.1 kHz mono 16-bit, Unreal-ready)
                   unreal/Content/Audio/VO/manifest.json  (which engine and voice made each line)
Per script:        unreal/Content/Data/DT_Subtitles_<script>.csv  (Name,Scene,Speaker,SpeakerName,Text,Audio,Duration)
                   unreal/Content/Data/DT_DialogueAudio_<script>.csv  (rows for FBMDialogueAudioRow)
Per scene:         unreal/Story/voice_preview/<scene>.mp3  (all lines back to back, for listening)

Script line format: [id, speaker, spoken, fx?, subtitle?]; fx is '', 'radio', 'child' or 'child_radio'.
Voices per speaker are in unreal/Story/script/cast.json ('voices' for ElevenLabs, 'kokoro' for Kokoro).
Needs ffmpeg; Kokoro also needs:  pip install kokoro-onnx soundfile

Usage:  python3 unreal/Tools/voice.py [--engine kokoro|elevenlabs] unreal/Story/script/opening.json [...]
"""
import argparse, csv, hashlib, json, os, re, subprocess, sys, tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VO_ROOT = os.path.join(ROOT, 'Content', 'Audio', 'VO')
MANIFEST = os.path.join(VO_ROOT, 'manifest.json')
RADIO = 'highpass=f=320,lowpass=f=3300,acompressor=threshold=0.1:ratio=4,volume=1.5'
CHILD = 'asetrate=44100*1.22,aresample=44100,atempo=0.82'
FX = {'radio': RADIO, 'child': CHILD, 'child_radio': CHILD + ',' + RADIO}
KOREAN_OR_RUSSIAN = re.compile('[\u0400-\u04ff\uac00-\ud7af\u1100-\u11ff]')
CJK = re.compile('[\u4e00-\u9fff]')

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


# --- shared -----------------------------------------------------------------------------------
def ffmpeg(*args):
    subprocess.run(['ffmpeg', '-v', 'error', '-y', *args], check=True)


def duration(path):
    r = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
                       capture_output=True, text=True)
    return round(float(r.stdout.strip() or 0), 2)


def load(script_path):
    data = json.load(open(script_path, encoding='utf-8'))
    cast = json.load(open(os.path.join(ROOT, 'Story', 'script', 'cast.json'), encoding='utf-8'))
    for key in ('voices', 'names', 'kokoro'):  # shared cast; a script's own entries win
        data[key] = {**cast.get(key, {}), **data.get(key, {})}
    return data


def voice_script(script_path, engine, manifest):
    data = load(script_path)
    name = os.path.splitext(os.path.basename(script_path))[0]
    rows, tmp, stopped = [], tempfile.mkdtemp(), None
    os.makedirs(os.path.join(ROOT, 'Story', 'voice_preview'), exist_ok=True)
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
            if engine == 'kokoro':
                k = data['kokoro'].get(speaker)
                todo = (k is not None and not KOREAN_OR_RUSSIAN.search(text) and
                        (manifest.get(lid, {}).get('engine') != 'kokoro' or
                         manifest[lid].get('text') != digest or manifest[lid].get('voice') != k['voice']))
            else:
                todo = not os.path.exists(wav) and not stopped
            if todo:
                print(f'{lid}  {speaker}: {text[:60]}')
                raw = os.path.join(tmp, lid + ('.mp3' if engine == 'elevenlabs' else '.wav'))
                try:
                    if engine == 'kokoro':
                        lang = 'cmn' if CJK.search(text) else k.get('lang', 'en-us')
                        kokoro(k['voice'], text, raw, lang, k.get('speed', 1.0))
                        manifest[lid] = {'engine': 'kokoro', 'voice': k['voice'], 'text': digest}
                    else:
                        elevenlabs(data['voices'][speaker], text, raw)
                        manifest[lid] = {'engine': 'elevenlabs', 'voice': data['voices'][speaker], 'text': digest}
                except QuotaError as e:
                    stopped = str(e)[:200]
                    print('STOPPED, out of ElevenLabs credits:', stopped)
                    continue
                af = ['-af', FX[fx]] if fx else []
                ffmpeg('-i', raw, *af, '-ar', '44100', '-ac', '1', '-c:a', 'pcm_s16le', wav)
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
    note = f', {missing} still need a voice (Korean/Russian lines: run --engine elevenlabs)' if missing else ''
    print(f'{name}: {len(rows)} of {total} lines, {sum(r["Duration"] for r in rows):.0f} s of audio{note}')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--engine', choices=['kokoro', 'elevenlabs'], default='kokoro')
    ap.add_argument('scripts', nargs='*')
    a = ap.parse_args()
    scripts = a.scripts or [os.path.join(ROOT, 'Story', 'script', f + '.json') for f in ('opening', 'act1', 'act2', 'act3')]
    manifest = json.load(open(MANIFEST)) if os.path.exists(MANIFEST) else {}
    try:
        for s in scripts:
            voice_script(s, a.engine, manifest)
    finally:
        os.makedirs(VO_ROOT, exist_ok=True)
        with open(MANIFEST, 'w') as f:
            json.dump(manifest, f, indent=0, sort_keys=True)


if __name__ == '__main__':
    main()
