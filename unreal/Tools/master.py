#!/usr/bin/env python3
"""Mastering stage for voice lines: raw engine render -> final Unreal WAV (44.1 kHz mono 16-bit).

The goal is lines that sound recorded in a place by a person, not generated:
  1. fx 'child' pitch-up (before anything else)
  2. trim silence (keep 60 ms pre-roll, 120 ms post-roll)
  3. delivery chain by line type:
       shout  ('!' in the text)          presence +4 dB near 2.7 kHz, -3 dB at 250 Hz, hard compression, tanh soft clip
       quiet  (starts '...', Palmer, Toledo, a few named lines)   warmth near 160 Hz, softer 4 kHz, light compression
       normal                            gentle warmth, gentle compression
  4. fx 'radio': band-pass + compression + light saturation, low hiss, squelch clicks at both ends (no room)
     otherwise: the scene's acoustic space (convolution with a synthetic impulse response) + a quiet noise floor
     (wind outside, room tone inside, engine rumble in vehicles, hull hum in the submarine)
  5. level: speech RMS to -21 dBFS (shout -17, quiet -24, radio -20), soft limit peaks at -1 dBFS, edge fades

Everything is deterministic: noise is seeded from the line id and the space name.
Impulse responses are cached in unreal/Tools/.cache/ir/.
"""
import hashlib, os, re, subprocess, tempfile
import numpy as np
import soundfile as sf

SR = 44100
TOOLS = os.path.dirname(os.path.abspath(__file__))
IR_DIR = os.path.join(TOOLS, '.cache', 'ir')
MASTER_VERSION = 1

# --- where each line is spoken -------------------------------------------------------------------
SPACES = {
    # rt: decay time (s) to -60 dB; wet: reverb level vs dry; er: early reflections (delay s, gain);
    # lp: darkening of the tail (Hz); floor: noise floor RMS (dBFS) and kind
    'ice':         dict(rt=0.20, wet=0.05, er=[(0.018, 0.25)], lp=5500, floor=-64, kind='wind'),
    'open':        dict(rt=0.35, wet=0.08, er=[(0.025, 0.20), (0.061, 0.12)], lp=5000, floor=-62, kind='wind'),
    'hall':        dict(rt=1.40, wet=0.20, er=[(0.011, 0.35), (0.023, 0.30), (0.037, 0.22)], lp=6500, floor=-64, kind='room'),
    'tunnel':      dict(rt=1.90, wet=0.34, er=[(0.006, 0.50), (0.012, 0.45), (0.019, 0.35), (0.027, 0.30)], lp=4500, floor=-62, kind='room'),
    'metal_small': dict(rt=0.55, wet=0.22, er=[(0.003, 0.55), (0.007, 0.50), (0.011, 0.40)], lp=8000, floor=-60, kind='hum'),
    'vehicle':     dict(rt=0.15, wet=0.10, er=[(0.002, 0.50), (0.004, 0.30)], lp=5000, floor=-52, kind='engine'),
    'room':        dict(rt=0.40, wet=0.10, er=[(0.004, 0.35), (0.009, 0.30)], lp=7000, floor=-66, kind='room'),
}
SCENE_SPACE = {
    'c00_flash': 'open', 'm01_tomorrow_island': 'ice', 'b01_seventy_two_hours': 'hall',
    'm02_iron_rain': 'open', 'm03_tunnel_five': 'tunnel', 'm04_overwatch': 'room',
    'm05_tumen_bridge': 'open', 'b02_silent_night': 'hall', 'm06_glenn_highway': 'vehicle',
    'm07_ash': 'open', 'b03_palmer': 'hall', 'm08_dead_reckoning': 'metal_small',
    'm09_silent_service': 'metal_small', 'm10_kangs_road': 'ice', 'b04_nome': 'hall',
    'm11_last_relay': 'open', 'm12_black_meridian': 'open', 'e01_toledo': 'room',
}
# (scene, first line number, last line number, space): moments that happen somewhere else in the scene
OVERRIDES = [
    ('m03_tunnel_five', 270, 300, 'open'),        # out of the tunnel, meeting Okoro
    ('m05_tumen_bridge', 300, 370, 'room'),       # the debrief
    ('m06_glenn_highway', 170, 230, 'open'),      # pulled over, out of the trucks
    ('m07_ash', 400, 599, 'hall'),                # inside the ruined mall
    ('m08_dead_reckoning', 0, 99, 'open'),        # the boat approach and the deck in the storm
    ('m10_kangs_road', 160, 210, 'room'),         # Yun's bunker
    ('m11_last_relay', 0, 30, 'room'),            # inside the station
    ('m11_last_relay', 140, 310, 'room'),
    ('m12_black_meridian', 200, 330, 'room'),     # the icebreaker's bridge
]
QUIET_SCENES = {'b03_palmer', 'e01_toledo'}
QUIET_LINES = {'m12_140', 'm07_060'}

DELIVERY_EQ = {
    'shout': 'highpass=f=90,equalizer=f=250:t=q:w=1.0:g=-3,equalizer=f=2700:t=q:w=1.2:g=4,'
             'acompressor=threshold=0.08:ratio=6:attack=3:release=60:makeup=2,asoftclip=type=tanh',
    'quiet': 'highpass=f=70,equalizer=f=160:t=q:w=1.0:g=3,equalizer=f=4000:t=q:w=1.5:g=-3,'
             'acompressor=threshold=0.15:ratio=2:attack=15:release=150',
    'normal': 'highpass=f=80,equalizer=f=200:t=q:w=1.0:g=1.5,'
              'acompressor=threshold=0.18:ratio=2.5:attack=8:release=120',
}
RADIO_EQ = ('highpass=f=320,lowpass=f=3300,acompressor=threshold=0.1:ratio=4:attack=2:release=50,'
            'volume=2.2,asoftclip=type=atan,lowpass=f=3400')
CHILD = 'aresample=44100,asetrate=44100*1.22,aresample=44100,atempo=0.82'
TARGET_RMS = {'shout': -17.0, 'normal': -21.0, 'quiet': -24.0, 'radio': -20.0}


def line_number(lid):
    m = re.match(r'[a-z]\d+_(\d+)', lid)
    return int(m.group(1)) if m else 0


def delivery(lid, scene, text):
    base = re.sub(r'_[a-z]+$', '', lid)
    if '!' in text:
        return 'shout'
    if text.lstrip().startswith('...') or scene in QUIET_SCENES or base in QUIET_LINES:
        return 'quiet'
    return 'normal'


def space_for(lid, scene):
    n = line_number(lid)
    for sc, lo, hi, sp in OVERRIDES:
        if sc == scene and lo <= n <= hi:
            return sp
    return SCENE_SPACE.get(scene, 'room')


def _seed(*parts):
    return int(hashlib.sha1('|'.join(parts).encode()).hexdigest()[:8], 16)


def _fft_lp(x, hz, order=2):
    """Smooth low-pass via FFT (fast for long signals)."""
    n = len(x)
    f = np.fft.rfftfreq(n, 1 / SR)
    h = 1 / np.sqrt(1 + (f / hz) ** (2 * order))
    return np.fft.irfft(np.fft.rfft(x) * h, n)


def _fft_hp(x, hz, order=2):
    n = len(x)
    f = np.fft.rfftfreq(n, 1 / SR)
    h = 1 / np.sqrt(1 + (hz / np.maximum(f, 1e-6)) ** (2 * order))
    return np.fft.irfft(np.fft.rfft(x) * h, n)


def impulse_response(space):
    os.makedirs(IR_DIR, exist_ok=True)
    path = os.path.join(IR_DIR, f'{space}_v{MASTER_VERSION}.wav')
    if os.path.exists(path):
        return sf.read(path, dtype='float64')[0]
    p = SPACES[space]
    rng = np.random.default_rng(_seed('ir', space))
    n = int(SR * p['rt'] * 1.3)
    t = np.arange(n) / SR
    pre = p['er'][0][0] if p['er'] else 0.005
    tail = rng.standard_normal(n) * np.exp(-6.9 * t / p['rt'])
    tail[: int(pre * SR)] = 0
    # air absorption: the tail gets darker as it decays
    dark = _fft_lp(tail, p['lp'] * 0.45)
    bright = _fft_lp(tail, p['lp'])
    w = np.clip(t / max(p['rt'], 1e-3), 0, 1)
    ir = bright * (1 - w) + dark * w
    ir /= np.sqrt(np.sum(ir ** 2)) + 1e-12
    ir *= 0.6
    for d, g in p['er']:
        i = int(d * SR)
        if i < n:
            ir[i] += g * (1 if rng.random() > 0.5 else -1)
    ir /= np.sqrt(np.sum(ir ** 2)) + 1e-12
    sf.write(path, ir, SR, subtype='FLOAT')
    return ir


def _convolve(x, h):
    n = len(x) + len(h) - 1
    nfft = 1 << (n - 1).bit_length()
    return np.fft.irfft(np.fft.rfft(x, nfft) * np.fft.rfft(h, nfft), nfft)[:n]


def noise_floor(kind, n, seed):
    rng = np.random.default_rng(seed)
    t = np.arange(n) / SR
    white = rng.standard_normal(n)
    if kind == 'wind':
        x = _fft_lp(_fft_hp(np.cumsum(white) * 0.02, 25), 450)
        gust = 0.6 + 0.4 * np.sin(2 * np.pi * 0.23 * t + rng.random() * 6) * np.sin(2 * np.pi * 0.07 * t + 1.3)
        x *= gust
    elif kind == 'engine':
        x = _fft_lp(white, 160) + 0.6 * np.sin(2 * np.pi * 43 * t) + 0.3 * np.sin(2 * np.pi * 86 * t + 0.4)
        x *= 1 + 0.08 * np.sin(2 * np.pi * 1.7 * t)
    elif kind == 'hum':
        x = 0.5 * np.sin(2 * np.pi * 60 * t) + 0.25 * np.sin(2 * np.pi * 120 * t + 0.7) + 0.7 * _fft_lp(white, 900)
    else:  # room tone
        x = _fft_lp(_fft_hp(white, 60), 2500)
    x -= x.mean()
    return x / (np.sqrt(np.mean(x ** 2)) + 1e-12)


def _speech_rms_db(x):
    frame = int(0.02 * SR)
    if len(x) < frame:
        return 20 * np.log10(np.sqrt(np.mean(x ** 2)) + 1e-12)
    f = x[: len(x) // frame * frame].reshape(-1, frame)
    e = np.sqrt(np.mean(f ** 2, axis=1))
    active = e[e > np.max(e) * 10 ** (-30 / 20)]
    return 20 * np.log10(np.sqrt(np.mean(active ** 2)) + 1e-12)


def _trim(x, pre=0.06, post=0.12, thresh_db=-45):
    frame = int(0.01 * SR)
    if len(x) < frame * 3:
        return x
    f = x[: len(x) // frame * frame].reshape(-1, frame)
    e = 20 * np.log10(np.sqrt(np.mean(f ** 2, axis=1)) + 1e-12)
    loud = np.where(e > max(thresh_db, e.max() - 50))[0]
    if not len(loud):
        return x
    a = max(0, loud[0] * frame - int(pre * SR))
    b = min(len(x), (loud[-1] + 1) * frame + int(post * SR))
    return x[a:b]


def _soft_limit(x, ceiling_db=-1.0):
    c = 10 ** (ceiling_db / 20)
    k = 0.6 * c
    y = x.copy()
    over = np.abs(y) > k
    y[over] = np.sign(y[over]) * (k + (c - k) * np.tanh((np.abs(y[over]) - k) / (c - k)))
    return y


def _fade(x, fin=0.015, fout=0.06):
    a, b = int(fin * SR), int(fout * SR)
    if len(x) > a + b:
        x[:a] *= np.linspace(0, 1, a)
        x[-b:] *= np.linspace(1, 0, b)
    return x


def _squelch(seed, length=0.05, level_db=-24):
    rng = np.random.default_rng(seed)
    n = int(length * SR)
    burst = _fft_lp(_fft_hp(rng.standard_normal(n), 700), 3000)
    burst *= np.exp(-np.arange(n) / (n / 4))
    burst[0:3] += 0.8  # key click
    return burst / (np.max(np.abs(burst)) + 1e-12) * 10 ** (level_db / 20)


def master(raw_path, out_path, lid, scene, text, fx=''):
    """Render raw_path (any format ffmpeg reads) into the final WAV at out_path."""
    kind = delivery(lid, scene, text)
    chain = []
    if fx in ('child', 'child_radio'):
        chain.append(CHILD)
    radio = fx in ('radio', 'child_radio')
    chain.append(RADIO_EQ if radio else DELIVERY_EQ[kind])
    tmp = tempfile.NamedTemporaryFile(suffix='.wav', delete=False).name
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', raw_path, '-af', ','.join(chain),
                    '-ar', str(SR), '-ac', '1', '-c:a', 'pcm_f32le', tmp], check=True)
    x = sf.read(tmp, dtype='float64')[0]
    os.unlink(tmp)
    if x.ndim > 1:
        x = x.mean(axis=1)
    x = _trim(x)
    target = TARGET_RMS['radio' if radio else kind]
    x *= 10 ** ((target - _speech_rms_db(x)) / 20)
    if radio:
        s = _seed(lid, 'radio')
        click_in, click_out = _squelch(s, 0.045), _squelch(s + 1, 0.07, -27)
        y = np.concatenate([click_in, np.zeros(int(0.03 * SR)), x, np.zeros(int(0.02 * SR)), click_out])
        hiss = _fft_lp(_fft_hp(np.random.default_rng(s + 2).standard_normal(len(y)), 400), 3200)
        hiss /= np.sqrt(np.mean(hiss ** 2)) + 1e-12
        y += hiss * 10 ** (-46 / 20)
    else:
        sp = SPACES[space_for(lid, scene)]
        ir = impulse_response(space_for(lid, scene))
        y = np.concatenate([x, np.zeros(len(ir) - 1)])
        y += _convolve(x, ir) * sp['wet']
        # keep a short natural release; long tails would stretch the dialogue timing in-game
        y = y[: len(x) + int(min(len(ir) - 1, 0.4 * SR))]
        y += noise_floor(sp['kind'], len(y), _seed(lid, 'floor')) * 10 ** (sp['floor'] / 20)
    y = _fade(_soft_limit(y), fout=0.01 if radio else 0.25)
    sf.write(out_path, y, SR, subtype='PCM_16')
    return kind
