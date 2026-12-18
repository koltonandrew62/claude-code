#!/usr/bin/env python3
"""Voice a script JSON (unreal/Story/script/*.json) with ElevenLabs.

Writes, per line:  unreal/Content/Audio/VO/<scene>/<line_id>.wav  (44.1 kHz mono 16-bit, Unreal-ready)
Per script:        unreal/Content/Data/DT_Subtitles_<script>.csv  (Name,Scene,Speaker,SpeakerName,Text,Audio,Duration)
                   unreal/Content/Data/DT_DialogueAudio_<script>.csv  (rows for FBMDialogueAudioRow)
Per scene:         unreal/Story/voice_preview/<scene>.mp3  (all lines back to back, for listening)

Existing WAVs are skipped, so re-running only voices new or deleted lines.
The API key is never read here: the environment's proxy adds it (header xi-api-key).
Needs curl and ffmpeg.  Usage:  python3 unreal/Tools/voice.py unreal/Story/script/opening.json
"""
import csv, json, os, subprocess, sys, tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODEL = 'eleven_multilingual_v2'
SETTINGS = {'stability': 0.45, 'similarity_boost': 0.8, 'style': 0.35, 'use_speaker_boost': True}
RADIO = 'highpass=f=320,lowpass=f=3300,acompressor=threshold=0.1:ratio=4,volume=1.5'


def tts(voice_id, text, out_mp3):
    body = json.dumps({'text': text, 'model_id': MODEL, 'voice_settings': SETTINGS})
    url = f'https://api.elevenlabs.io/v1/text-to-speech/{voice_id}?output_format=mp3_44100_128'
    for attempt in range(4):
        r = subprocess.run(['curl', '-sS', '-o', out_mp3, '-w', '%{http_code}', '-X', 'POST', url,
                            '-H', 'xi-api-key: proxy-injected', '-H', 'Content-Type: application/json',
                            '--data-binary', body], capture_output=True, text=True)
        if r.stdout.strip() == '200':
            return
        err = open(out_mp3, errors='replace').read(300) if os.path.exists(out_mp3) else r.stderr
        print(f'  retry {attempt + 1}: HTTP {r.stdout.strip()} {err}', file=sys.stderr)
    raise RuntimeError(f'TTS failed for: {text[:40]}')


def ffmpeg(*args):
    subprocess.run(['ffmpeg', '-v', 'error', '-y', *args], check=True)


def duration(path):
    r = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
                       capture_output=True, text=True)
    return round(float(r.stdout.strip() or 0), 2)


def main(script_path):
    data = json.load(open(script_path, encoding='utf-8'))
    name = os.path.splitext(os.path.basename(script_path))[0]
    rows, tmp = [], tempfile.mkdtemp()
    os.makedirs(os.path.join(ROOT, 'Story', 'voice_preview'), exist_ok=True)
    for scene in data['scenes']:
        vo_dir = os.path.join(ROOT, 'Content', 'Audio', 'VO', scene['id'])
        os.makedirs(vo_dir, exist_ok=True)
        wavs = []
        for line in scene['lines']:
            lid, speaker, text = line[0], line[1], line[2]
            fx = line[3] if len(line) > 3 else ''
            wav = os.path.join(vo_dir, lid + '.wav')
            if not os.path.exists(wav):
                print(f'{lid}  {speaker}: {text[:60]}')
                mp3 = os.path.join(tmp, lid + '.mp3')
                tts(data['voices'][speaker], text, mp3)
                af = ['-af', RADIO] if fx == 'radio' else []
                ffmpeg('-i', mp3, *af, '-ar', '44100', '-ac', '1', '-c:a', 'pcm_s16le', wav)
            wavs.append(wav)
            rows.append({'Name': lid, 'Scene': scene['id'], 'Speaker': speaker,
                         'SpeakerName': data.get('names', {}).get(speaker, speaker), 'Text': text,
                         'Audio': f'/Game/Audio/VO/{scene["id"]}/{lid}.{lid}', 'Duration': duration(wav)})
        # preview: lines back to back with a short gap
        gap = os.path.join(tmp, 'gap.wav')
        ffmpeg('-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', '0.45', '-c:a', 'pcm_s16le', gap)
        lst = os.path.join(tmp, scene['id'] + '.txt')
        with open(lst, 'w') as f:
            for w in wavs:
                f.write(f"file '{w}'\nfile '{gap}'\n")
        ffmpeg('-f', 'concat', '-safe', '0', '-i', lst, '-c:a', 'libmp3lame', '-b:a', '128k',
               os.path.join(ROOT, 'Story', 'voice_preview', scene['id'] + '.mp3'))
    out_csv = os.path.join(ROOT, 'Content', 'Data', f'DT_Subtitles_{name}.csv')
    with open(out_csv, 'w', newline='', encoding='utf-8') as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)
    # Same lines as rows for FBMDialogueAudioRow (BMTypes.h): row name -> imported SoundWave
    with open(os.path.join(ROOT, 'Content', 'Data', f'DT_DialogueAudio_{name}.csv'), 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['Name', 'Sound', 'VolumeMultiplier', 'bDurationFromSound'])
        w.writerows([[r['Name'], r['Audio'], 1.0, True] for r in rows])
    print(f'{len(rows)} lines, {sum(r["Duration"] for r in rows):.0f} s of audio -> {out_csv}')


if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'Story', 'script', 'opening.json'))
