#!/usr/bin/env python3
"""Afterhours demo crate generator.

Renders eight original, DJ-friendly dance tracks with Python 3 + numpy only and
encodes them with ffmpeg/libmp3lame (stereo, 44.1 kHz) into audio/demo/, with ID3
tags (title, artist, album, genre, TBPM, TKEY, comment), an embedded 500x500 cover
generated here, and audio/demo/index.json for the app's library.

    python3 tools/make_demo_tracks.py              # all tracks, 2 worker processes
    python3 tools/make_demo_tracks.py 3 5          # only tracks 3 and 5 (1-based)
    python3 tools/make_demo_tracks.py --jobs 1

Everything is synthesised: drums from pitch/amp-enveloped oscillators and shaped
noise, tonal parts from band-limited (PolyBLEP) oscillators, FM and additive
models, through a time-varying state-variable filter. Static filtering, reverb
(stereo noise IR) and tempo-synced delay are done in the frequency domain so the
whole render stays vectorised. Arrangement: 32-bar drum intro, main section,
16-bar breakdown, drop, 32-bar drum-led outro, phrased in 8/16 bars on a strict
tempo grid (every event is placed at round(beat * samples_per_beat), so there is
no drift no matter how long the track is).
"""
import argparse
import json
import os
import struct
import subprocess
import sys
import tempfile
import time
import zlib

import numpy as np

SR = 44100
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, 'audio', 'demo')
BITRATE = '160k'
MAX_TRUE_PEAK = -0.6   # dBTP of the decoded MP3
ARTIST = 'Afterhours Sessions'
ALBUM = 'Afterhours Demo Crate'
COMMENT = 'Original demo track made for Afterhours. Free to use in your mixes.'

R = np.random.default_rng(0)   # re-seeded per track so every render is reproducible


# ----------------------------------------------------------------------------- basics

def hz(m):
    return 440.0 * 2.0 ** ((np.asarray(m, float) - 69.0) / 12.0)


def db(x):
    return 10.0 ** (x / 20.0)


def secs(t):
    return int(round(t * SR))


def good_size(n):
    """Smallest 2^a 3^b 5^c >= n (fast FFT length)."""
    best = 1 << (n - 1).bit_length()
    p5 = 1
    while p5 < best:
        p35 = p5
        while p35 < best:
            p = p35
            while p < n:
                p *= 2
            best = min(best, p)
            p35 *= 3
        p5 *= 5
    return best


def fgrid(n):
    return np.fft.rfftfreq(n, 1.0 / SR)


# ----------------------------------------------------------------------------- oscillators

def _blep(ph, dt):
    out = np.zeros_like(ph)
    m = ph < dt
    x = ph[m] / dt[m]
    out[m] = x + x - x * x - 1.0
    m = ph > 1.0 - dt
    x = (ph[m] - 1.0) / dt[m]
    out[m] = x * x + x + x + 1.0
    return out


def phasor(freq, n, phase=0.0):
    dt = np.empty(n)
    dt[:] = np.asarray(freq, float) / SR
    ph = np.cumsum(dt)
    ph += phase
    ph %= 1.0
    return ph, dt


def saw(freq, n, phase=0.0):
    ph, dt = phasor(freq, n, phase)
    return 2.0 * ph - 1.0 - _blep(ph, dt)


def pulse(freq, n, phase=0.0, width=0.5):
    ph, dt = phasor(freq, n, phase)
    ph2 = (ph + width) % 1.0
    return (2.0 * ph - _blep(ph, dt)) - (2.0 * ph2 - _blep(ph2, dt))


def sine(freq, n, phase=0.0):
    ph, _ = phasor(freq, n, phase)
    return np.sin(2.0 * np.pi * ph)


def noise(n, ch=None):
    return R.standard_normal(n if ch is None else (ch, n))


# ----------------------------------------------------------------------------- envelopes

def decay_env(n, attack, tau, hold=0.0):
    t = np.arange(n) / SR
    a = max(attack, 1e-4)
    return np.minimum(t / a, 1.0) * np.exp(-np.maximum(t - a - hold, 0.0) / tau)


def adsr(gate_n, a, d, s, r):
    A = max(1, secs(a))
    Rn = max(1, secs(r))
    t = np.arange(max(gate_n, 1), dtype=float)
    e = np.where(t < A, t / A, s + (1.0 - s) * np.exp(-(t - A) / max(1, secs(d))))
    tail = e[-1] * np.exp(-np.arange(Rn) / (Rn / 6.0))
    return np.concatenate([e, tail])


def fade_edges(x, fin=0.0005, fout=0.004):
    a, b = max(1, secs(fin)), max(1, secs(fout))
    x[..., :a] *= np.linspace(0, 1, a)
    x[..., -b:] *= np.linspace(1, 0, b)
    return x


# ----------------------------------------------------------------------------- filters

def mag_lp(f, fc, q=0.707, order=1):
    r = f / fc
    return (1.0 / np.sqrt((1.0 - r * r) ** 2 + (r / q) ** 2)) ** order


def mag_hp(f, fc, q=0.707, order=1):
    r = fc / np.maximum(f, 1e-3)
    return (1.0 / np.sqrt((1.0 - r * r) ** 2 + (r / q) ** 2)) ** order


def mag_bp(f, fc, q=1.0):
    r = np.maximum(f, 1e-3) / fc
    return 1.0 / np.sqrt(1.0 + q * q * (r - 1.0 / r) ** 2)


def mag_shelf(f, fc, gdb, high=False):
    r = (f / fc) ** 2
    w = r / (1.0 + r) if high else 1.0 / (1.0 + r)
    return 10.0 ** (gdb * w / 20.0)


def mag_peak(f, fc, gdb, bw=1.0):
    x = np.log2(np.maximum(f, 1.0) / fc) / bw
    return 10.0 ** (gdb * np.exp(-x * x) / 20.0)


def ffilt(x, H, pad=0):
    """Zero-phase static filter: multiply the spectrum by H(freqs). x: (..., n)."""
    n = x.shape[-1] + pad
    nf = good_size(n)
    X = np.fft.rfft(x, nf, axis=-1)
    X *= H(fgrid(nf))
    return np.fft.irfft(X, nf, axis=-1)[..., :n]


def svf(x, fc, q=0.707, mode='lp'):
    """Time-varying TPT state-variable filter (Simper). fc: scalar or per-sample array.
    Coefficients are computed vectorised; only the 2-state recursion runs per sample."""
    n = len(x)
    fcv = np.empty(n)
    fcv[:] = fc
    np.clip(fcv, 16.0, SR * 0.45, out=fcv)
    g = np.tan(np.pi * fcv / SR)
    k = 1.0 / q
    a1 = 1.0 / (1.0 + g * (g + k))
    a2 = g * a1
    a3 = g * a2
    out = [0.0] * n
    ic1 = ic2 = 0.0
    bp = mode == 'bp'
    for i, (x0, b1, b2, b3) in enumerate(zip(np.asarray(x, float).tolist(), a1.tolist(), a2.tolist(), a3.tolist())):
        v3 = x0 - ic2
        v1 = b1 * ic1 + b2 * v3
        v2 = ic2 + b2 * ic1 + b3 * v3
        ic1 = v1 + v1 - ic1
        ic2 = v2 + v2 - ic2
        out[i] = v1 if bp else v2
    y = np.array(out)
    return y * k if bp else y


def tv_filter(buf, b0, b1, fc_at, kind='lp', q=0.9, order=1, nfft=2048):
    """Sweep a filter across buf[:, b0:b1] in place (STFT block processing).
    fc_at(u) -> cutoff Hz for u in 0..1 across the region (vectorised)."""
    hop = nfft // 4
    b1 = min(b1, buf.shape[1])
    L = b1 - b0
    if L <= nfft:
        return
    seg = buf[:, b0:b1].astype(np.float64)
    padded = np.pad(seg, ((0, 0), (nfft, nfft + hop)))
    win = np.sqrt(np.hanning(nfft + 1)[:-1])
    nfr = (padded.shape[1] - nfft) // hop + 1
    out = np.zeros_like(padded)
    f = fgrid(nfft)[None, :]
    for c0 in range(0, nfr, 256):
        c1 = min(nfr, c0 + 256)
        starts = np.arange(c0, c1) * hop
        idx = starts[:, None] + np.arange(nfft)[None, :]
        X = np.fft.rfft(padded[:, idx] * win, axis=-1)
        u = np.clip((starts + nfft / 2 - nfft) / L, 0.0, 1.0)
        fc = np.asarray(fc_at(u), float)[:, None]
        if kind == 'lp':
            H = mag_lp(f, fc, q, order)
        elif kind == 'hp':
            H = mag_hp(f, fc, q, order)
        else:
            H = mag_bp(f, fc, q)
        X *= H[None]
        y = np.fft.irfft(X, nfft, axis=-1) * win
        for j, s0 in enumerate(starts):
            out[:, s0:s0 + nfft] += y[:, j]
    res = out[:, nfft:nfft + L] * 0.5
    ramp = np.ones(L)
    rl = 1024
    ramp[:rl] = np.linspace(0, 1, rl)
    ramp[-rl:] = np.linspace(1, 0, rl)
    buf[:, b0:b1] = (res * ramp + seg * (1.0 - ramp)).astype(buf.dtype)


def convolve_long(x, ir):
    """FFT convolution of a long mono signal with a mono IR, truncated to len(x)."""
    n = len(x)
    nf = good_size(n + len(ir))
    y = np.fft.irfft(np.fft.rfft(x, nf) * np.fft.rfft(ir, nf), nf)[:n]
    return y


def reverb_ir(rt60=2.2, predelay=0.02, damp=5500, seed=1):
    rng = np.random.default_rng(seed)
    n = secs(rt60 * 1.15)
    t = np.arange(n) / SR
    ir = rng.standard_normal((2, n))
    lo = ffilt(ir, lambda f: mag_lp(f, damp, 0.6))
    hi = ir - lo
    ir = lo * np.exp(-6.9 * t / rt60) + 0.5 * hi * np.exp(-6.9 * t / (rt60 * 0.4))
    ir *= np.minimum(1.0, t / 0.015)
    # a few early reflections give the tail a sense of space
    for d, g in ((0.011, 0.5), (0.019, 0.35), (0.027, 0.3), (0.041, 0.2)):
        i = secs(d)
        ir[0, i] += g
        ir[1, i + secs(0.0031)] += g
    ir = ffilt(ir, lambda f: mag_hp(f, 200, 0.7))
    ir = np.pad(ir, ((0, 0), (secs(predelay), 0)))
    ir /= np.sqrt(np.sum(ir ** 2, axis=1, keepdims=True))
    return ir


def tempo_delay(send, delay_s, fb=0.42, taps=9, damp=3200, pingpong=True):
    """Feedback delay as an exact sum of filtered taps, done with one FFT."""
    mono = send.mean(axis=0)
    n = len(mono)
    nf = good_size(n + 8)
    X = np.fft.rfft(mono, nf)
    f = fgrid(nf)
    Hf = mag_lp(f, damp, 0.6) * mag_hp(f, 300, 0.6)
    L = np.zeros_like(X)
    Rr = np.zeros_like(X)
    hk = np.ones_like(f)
    w = -2j * np.pi * f * delay_s
    for k in range(1, taps + 1):
        hk = hk * Hf
        tap = (fb ** (k - 1)) * hk * np.exp(w * k)
        if pingpong:
            (L if k % 2 else Rr).__iadd__(tap)
        else:
            L += tap
            Rr += tap
    out = np.empty((2, n), np.float32)
    out[0] = np.fft.irfft(X * L, nf)[:n]
    out[1] = np.fft.irfft(X * Rr, nf)[:n]
    return out


# ----------------------------------------------------------------------------- drums

def kick(f_end=50, f_start=180, pdec=0.035, adec=0.32, hold=0.02, click=0.4, drive=2.0, length=0.55, tail=0.0):
    n = secs(length)
    t = np.arange(n) / SR
    f = f_end + (f_start - f_end) * np.exp(-t / pdec) + 600 * np.exp(-t / 0.0025)
    body = np.sin(2 * np.pi * np.cumsum(f) / SR)
    env = np.exp(-np.maximum(t - hold, 0) / adec)
    if tail:
        env += tail * np.exp(-t / (adec * 2.5)) * (1 - np.exp(-t / 0.05))
    cl = ffilt(noise(n), lambda fr: mag_bp(fr, 3500, 0.7)) * np.exp(-t / 0.0035)
    cl += 0.6 * np.sin(2 * np.pi * 1800 * t) * np.exp(-t / 0.002)
    y = body * env + click * 0.6 * cl / (np.abs(cl).max() + 1e-9)
    y = np.tanh(drive * y) / np.tanh(drive)
    return fade_edges(y, 0.0002, 0.01)


def clap(tone=1300, q=1.1, decay=0.16, spread=0.009, bursts=4, room=0.25):
    n = secs(0.6)
    t = np.arange(n) / SR
    env = np.zeros(n)
    for i in range(bursts):
        t0 = i * spread * (1 + 0.15 * R.standard_normal())
        tt = np.maximum(t - t0, 0)
        e = (t >= t0) * np.exp(-tt / (0.0045 if i < bursts - 1 else decay))
        env = np.maximum(env, e * (0.8 + 0.2 * R.random()))
    y = ffilt(noise(n) * env, lambda f: mag_bp(f, tone, q) * mag_hp(f, 500, 0.7))
    if room:
        rt = np.arange(secs(0.12)) / SR
        rir = R.standard_normal(len(rt)) * np.exp(-rt / 0.03)
        y = y + room * ffilt(np.convolve(y, rir)[:n], lambda f: mag_lp(f, 6000)) * 0.08
    return fade_edges(y / np.abs(y).max())


def snare(tone=190, decay=0.16, snap=0.8, bright=5000):
    n = secs(0.45)
    t = np.arange(n) / SR
    body = (np.sin(2 * np.pi * tone * t * (1 + 0.3 * np.exp(-t / 0.01))) +
            0.5 * np.sin(2 * np.pi * tone * 1.7 * t)) * np.exp(-t / 0.05)
    nz = ffilt(noise(n), lambda f: mag_bp(f, bright, 0.5) + 0.4 * mag_bp(f, 1800, 0.8)) * decay_env(n, 0.0005, decay)
    y = 0.6 * body + snap * nz / np.abs(nz).max()
    return fade_edges(np.tanh(1.5 * y) / np.tanh(1.5))


def hat(decay=0.045, tone=8500, metal=0.45, length=None, scale=1.0):
    n = secs(length or max(0.1, decay * 6))
    t = np.arange(n) / SR
    m = np.zeros(n)
    for fr in (205.3, 304.4, 369.6, 522.7, 540.0, 800.0):
        m += pulse(fr * 1.7 * scale, n, R.random())
    src = metal * m / 6 + (1 - metal) * noise(n) * 0.6
    y = ffilt(src, lambda f: mag_hp(f, tone, 0.9, 2) * mag_lp(f, 16000))
    y *= decay_env(n, 0.0003, decay)
    return fade_edges(y / np.abs(y).max())


def shaker(decay=0.05, tone=6500):
    n = secs(0.18)
    y = ffilt(noise(n), lambda f: mag_bp(f, tone, 1.3))
    t = np.arange(n) / SR
    y *= np.minimum(t / 0.008, 1) ** 2 * np.exp(-np.maximum(t - 0.008, 0) / decay)
    return fade_edges(y / np.abs(y).max())


def tamb(decay=0.07):
    n = secs(0.25)
    t = np.arange(n) / SR
    env = np.zeros(n)
    for i in range(5):
        t0 = i * 0.004
        env += (t >= t0) * np.exp(-np.maximum(t - t0, 0) / decay) * (0.9 ** i)
    y = ffilt(noise(n) * env, lambda f: mag_bp(f, 7500, 1.5) + 0.5 * mag_bp(f, 11000, 2))
    return fade_edges(y / np.abs(y).max())


def ride(decay=0.9):
    n = secs(decay * 3)
    t = np.arange(n) / SR
    m = sum(pulse(fr, n, R.random()) for fr in (433, 587, 691, 817, 1013, 1291)) / 6
    y = ffilt(0.6 * m + 0.4 * noise(n) * 0.5, lambda f: mag_hp(f, 4500, 0.8) * mag_peak(f, 7000, 4))
    y *= decay_env(n, 0.0005, decay) * (0.7 + 0.3 * np.exp(-t / 0.02))
    return fade_edges(y / np.abs(y).max())


def crash(decay=1.6):
    n = secs(decay * 2.6)
    t = np.arange(n) / SR
    out = np.empty((2, n))
    for c in range(2):
        m = sum(pulse(fr * (1 + 0.01 * c), n, R.random()) for fr in (347, 529, 719, 911, 1307, 1663)) / 6
        y = ffilt(0.4 * m + 0.6 * noise(n), lambda f: mag_hp(f, 3000, 0.7) * mag_lp(f, 14000))
        out[c] = y * decay_env(n, 0.001, decay) * (0.6 + 0.4 * np.exp(-t / 0.05))
    return fade_edges(out / np.abs(out).max())


def conga(freq=220, decay=0.18, slap=0.3):
    n = secs(decay * 4)
    t = np.arange(n) / SR
    f = freq * (1 + 0.35 * np.exp(-t / 0.008))
    y = np.sin(2 * np.pi * np.cumsum(f) / SR) * decay_env(n, 0.0008, decay)
    y += 0.4 * np.sin(2 * np.pi * np.cumsum(f * 1.5) / SR) * decay_env(n, 0.0008, decay * 0.4)
    y += slap * ffilt(noise(n), lambda fr: mag_bp(fr, 2500, 1.2)) * decay_env(n, 0.0003, 0.006)
    return fade_edges(y / np.abs(y).max())


def tom(freq=110, decay=0.3):
    n = secs(decay * 4)
    t = np.arange(n) / SR
    f = freq * (1 + 0.6 * np.exp(-t / 0.03))
    y = np.sin(2 * np.pi * np.cumsum(f) / SR) * decay_env(n, 0.001, decay)
    y += 0.15 * ffilt(noise(n), lambda fr: mag_bp(fr, 1200, 0.8)) * decay_env(n, 0.0005, 0.02)
    return fade_edges(np.tanh(1.4 * y))


def rim(tone=1700):
    n = secs(0.08)
    t = np.arange(n) / SR
    y = np.sin(2 * np.pi * tone * t) * np.exp(-t / 0.006) + 0.6 * np.sin(2 * np.pi * 480 * t) * np.exp(-t / 0.01)
    y += 0.4 * ffilt(noise(n), lambda f: mag_bp(f, 3000, 1.5)) * np.exp(-t / 0.003)
    return fade_edges(y / np.abs(y).max())


def woodblock(tone=1100):
    n = secs(0.12)
    t = np.arange(n) / SR
    y = np.sin(2 * np.pi * tone * t) * np.exp(-t / 0.025) + 0.3 * np.sin(2 * np.pi * tone * 2.7 * t) * np.exp(-t / 0.008)
    return fade_edges(y / np.abs(y).max())


def riser(length, f0=300, f1=9000, q=1.4):
    """Noise sweep with rising band-pass and volume, stereo."""
    n = secs(length)
    x = np.zeros((2, n), np.float32)
    x[:] = noise(n, 2) * 0.3
    u = np.linspace(0, 1, n)
    tv_filter(x, 0, n, lambda v: f0 * (f1 / f0) ** (v ** 1.6), kind='bp', q=q)
    x *= (u ** 2.2)[None]
    return x / (np.abs(x).max() + 1e-9)


def impact():
    n = secs(2.4)
    t = np.arange(n) / SR
    f = 30 + 45 * np.exp(-t / 0.25)
    y = np.sin(2 * np.pi * np.cumsum(f) / SR) * decay_env(n, 0.002, 0.7)
    y += 0.35 * ffilt(noise(n), lambda fr: mag_lp(fr, 900)) * decay_env(n, 0.001, 0.18)
    return fade_edges(np.tanh(1.5 * y) / np.tanh(1.5), 0.001, 0.2)


# ----------------------------------------------------------------------------- tonal instruments

FORMANTS = {  # vowel -> (freq, bandwidth-ish q, gain)
    'a': ((800, 6, 1.0), (1150, 8, 0.5), (2900, 10, 0.25)),
    'o': ((450, 6, 1.0), (800, 8, 0.4), (2830, 12, 0.1)),
    'e': ((400, 6, 1.0), (2100, 10, 0.35), (2800, 12, 0.25)),
    'u': ((330, 6, 1.0), (700, 8, 0.25), (2500, 12, 0.06)),
}


class Inst:
    """Renders notes/chords on demand and caches them (a track reuses few distinct notes)."""

    def __init__(self, **p):
        self.p = p
        self.cache = {}

    def get(self, notes, dur, vel=1.0, bright=1.0):
        notes = tuple(notes) if isinstance(notes, (list, tuple)) else (notes,)
        key = (notes, round(dur, 3), round(vel, 2), round(bright, 2))
        if key not in self.cache:
            y = self.render(list(notes), dur, vel, bright).astype(np.float32)
            self.cache[key] = fade_edges(y, 0.0003, 0.003)
        return self.cache[key]


class Bass(Inst):
    """Mono bass: sine sub + optional (detuned) saw/pulse through an enveloped SVF lowpass."""

    def render(self, notes, dur, vel, bright):
        p = self.p
        f = float(hz(notes[0]))
        gate = secs(dur)
        env = adsr(gate, p.get('a', 0.003), p.get('d', 0.25), p.get('s', 0.7), p.get('r', 0.04))
        n = len(env)
        t = np.arange(n) / SR
        y = np.zeros(n)
        if p.get('sub', 1.0):
            y += p.get('sub', 1.0) * sine(f * (1 + p.get('drop', 0.0) * np.exp(-t / 0.02)), n)
        if p.get('saw', 0.0):
            osc = saw(f, n, R.random())
            if p.get('det'):
                osc = 0.5 * (osc + saw(f * 2 ** (p['det'] / 1200), n, R.random()))
            if p.get('sq'):
                osc = osc + p['sq'] * pulse(f * (2 if p.get('sq_oct') else 1), n, R.random(), p.get('pw', 0.5))
            cut = p.get('cut', 300) * bright * (1 + p.get('env', 4) * vel * np.exp(-t / p.get('fdec', 0.1)))
            y += p['saw'] * svf(osc, cut, p.get('res', 0.9))
        drv = p.get('drive', 1.0)
        if drv > 1.01:
            y = np.tanh(drv * y) / np.tanh(drv)
        return y * env * (0.55 + 0.45 * vel)


class Poly(Inst):
    """Subtractive poly synth: per-channel stacks of detuned saws/pulses, enveloped SVF, stereo."""

    def render(self, notes, dur, vel, bright):
        p = self.p
        gate = secs(dur)
        env = adsr(gate, p.get('a', 0.005), p.get('d', 0.3), p.get('s', 0.6), p.get('r', 0.3))
        n = len(env)
        t = np.arange(n) / SR
        V = p.get('voices', 3)
        det = p.get('detune', 10)
        vib = 1.0
        if p.get('vib'):
            rate, cents = p['vib']
            vib = 2 ** (cents / 1200 * np.sin(2 * np.pi * rate * t) * np.minimum(t / 0.4, 1))
        out = np.zeros((2, n))
        for c in range(2):
            acc = np.zeros(n)
            for m in notes:
                f = float(hz(m))
                for v in range(V):
                    off = det * ((v / (V - 1)) * 2 - 1 if V > 1 else 0) + R.normal(0, det * 0.12 + 0.5)
                    fv = f * 2 ** (off / 1200) * vib
                    if p.get('wave', 'saw') == 'saw':
                        acc += saw(fv, n, R.random())
                    else:
                        acc += pulse(fv, n, R.random(), p.get('pw', 0.5))
                if p.get('sub_oct'):
                    acc += p['sub_oct'] * sine(f / 2, n)
            acc /= (V * len(notes)) ** 0.5
            cut0 = p.get('cut', 1500) * bright
            if p.get('env', 0):
                cut = cut0 * (1 + p['env'] * vel * np.exp(-t / p.get('fdec', 0.2)))
                acc = svf(acc, cut, p.get('res', 0.8))
            else:
                acc = ffilt(acc, lambda fr: mag_lp(fr, cut0, p.get('res', 0.8), p.get('order', 1)))
            out[c] = acc
        w = p.get('width', 0.8)
        mid = 0.5 * (out[0] + out[1])
        side = 0.5 * (out[0] - out[1]) * w
        out = np.stack([mid + side, mid - side])
        if p.get('drive'):
            out = np.tanh(p['drive'] * out) / np.tanh(p['drive'])
        return out * env * (0.5 + 0.5 * vel)


class EP(Inst):
    """FM electric piano (tine + bar model) with stereo tremolo."""

    def render(self, notes, dur, vel, bright):
        p = self.p
        rel = p.get('r', 0.35)
        n = secs(dur + rel)
        t = np.arange(n) / SR
        gate = np.where(t < dur, 1.0, np.exp(-(t - dur) / (rel / 4)))
        mono = np.zeros(n)
        for m in notes:
            f = float(hz(m))
            idx = (0.6 + 2.2 * vel * bright) * np.exp(-t / 0.3) + 0.25
            mod = np.sin(2 * np.pi * f * t + R.random() * 6)
            car = np.sin(2 * np.pi * f * t + idx * mod)
            tine = np.sin(2 * np.pi * f * 7.0 * t) * np.exp(-t / 0.03) * 0.25 * vel
            amp = np.exp(-t / (p.get('decay', 1.8) * (1.4 - 0.4 * (m - 48) / 36)))
            mono += (car + tine) * amp
        mono *= gate / len(notes) ** 0.5
        trem = p.get('trem', 0.25)
        lfo = np.sin(2 * np.pi * p.get('rate', 4.5) * t)
        return np.stack([mono * (1 - trem * lfo), mono * (1 + trem * lfo)]) * (0.5 + 0.5 * vel)


class Piano(Inst):
    """Additive piano: inharmonic partials, unison string beating, two-stage decay, hammer noise."""

    def render(self, notes, dur, vel, bright):
        p = self.p
        n = secs(dur + 0.4)
        t = np.arange(n) / SR
        damp = np.where(t < dur, 1.0, np.exp(-(t - dur) / 0.08))
        out = np.zeros((2, n))
        for m in notes:
            f = float(hz(m))
            B = 0.00015 * 2 ** ((60 - m) / 24)
            tau = p.get('decay', 2.5) * 2 ** ((48 - m) / 30)
            kmax = int(min(28, 11000 / f))
            for k in range(1, kmax + 1):
                fk = k * f * np.sqrt(1 + B * k * k)
                a = (1.0 / k ** 1.1) * np.exp(-(k - 1) * (0.55 - 0.4 * vel * bright) * 0.6)
                tk = tau / (1 + 0.35 * (k - 1))
                env = 0.65 * np.exp(-t / (tk * 0.2)) + 0.35 * np.exp(-t / tk)
                for c, dc in ((0, -0.6), (1, 0.6)):
                    out[c] += a * env * np.sin(2 * np.pi * fk * 2 ** (dc / 1200) * t + R.random() * 6)
            ham = ffilt(noise(n), lambda fr: mag_bp(fr, min(4 * f, 3000), 0.8)) * np.exp(-t / 0.004) * 0.08 * vel
            out += ham
        out *= damp / len(notes) ** 0.5
        att = np.minimum(t / 0.002, 1)
        return out * att * (0.4 + 0.6 * vel)


class Mallet(Inst):
    """Kalimba / marimba: a few inharmonic modes with fast-decaying overtones."""

    def render(self, notes, dur, vel, bright):
        p = self.p
        n = secs(max(dur, 0.1) + p.get('ring', 0.8))
        t = np.arange(n) / SR
        y = np.zeros(n)
        for m in notes:
            f = float(hz(m))
            for ratio, amp, tau in p.get('modes', ((1, 1, 0.5), (5.4, 0.25, 0.08), (11.3, 0.1, 0.03))):
                if f * ratio < 16000:
                    y += amp * np.sin(2 * np.pi * f * ratio * t) * np.exp(-t / tau)
        y += 0.2 * ffilt(noise(n), lambda fr: mag_bp(fr, 3000, 1.0)) * np.exp(-t / 0.002)
        y *= np.minimum(t / 0.0007, 1)
        return y * (0.5 + 0.5 * vel)


class Voice(Inst):
    """Formant 'vocal' synth: glottal-ish pulse with vibrato through three vowel formants."""

    def render(self, notes, dur, vel, bright):
        p = self.p
        env = adsr(secs(dur), p.get('a', 0.02), p.get('d', 0.3), p.get('s', 0.8), p.get('r', 0.2))
        n = len(env)
        t = np.arange(n) / SR
        out = np.zeros((2, n))
        vib = 2 ** (p.get('vib', 18) / 1200 * np.sin(2 * np.pi * 5.2 * t) * np.minimum(t / 0.3, 1))
        for c in range(2):
            src = np.zeros(n)
            for m in notes:
                f = float(hz(m))
                for d in (-6, 6):
                    src += saw(f * 2 ** ((d + R.normal(0, 2)) / 1200) * vib, n, R.random())
                    src += 0.5 * pulse(f * 2 ** ((d + R.normal(0, 2)) / 1200) * vib, n, R.random(), 0.2)
            src += 0.05 * noise(n)
            form = FORMANTS[p.get('vowel', 'a')]
            out[c] = ffilt(src, lambda fr: sum(g * mag_bp(fr, fc, q) for fc, q, g in form) * mag_hp(fr, 150))
        out /= np.abs(out).max() + 1e-9
        return out * env * (0.5 + 0.5 * vel)


# ----------------------------------------------------------------------------- song / mixing

def panlaw(pan):
    th = (pan + 1.0) * np.pi / 4.0
    return np.cos(th) * np.sqrt(2.0), np.sin(th) * np.sqrt(2.0)


class Song:
    def __init__(self, bpm, bars, main_bars=16):
        self.bpm = bpm
        self.bars = bars
        self.spb = 60.0 * SR / bpm
        self.body = int(round(bars * 4 * self.spb))
        self.N = self.body + secs(1.0)
        self.buses = {}
        self.gain = {}      # per-bus balance gains (from the measuring pass), applied to bus + its sends
        self.kicks = []
        # sections (bar indices): intro 32 | main | breakdown 16 | drop 16 | outro 32
        self.M0 = 32
        self.B0 = self.M0 + main_bars
        self.D0 = self.B0 + 16
        self.O0 = self.D0 + 16
        self.END = bars
        assert self.O0 + 32 == bars

    def bus(self, name):
        if name not in self.buses:
            self.buses[name] = np.zeros((2, self.N), np.float32)
        return self.buses[name]

    def at(self, beat):
        return int(round(beat * self.spb))

    def add(self, name, sig, beat, gain=1.0, pan=0.0, rev=0.0, dly=0.0, shift=0):
        p = self.at(beat) + shift
        if p >= self.N or gain == 0:
            return
        n = sig.shape[-1]
        s0 = 0
        if p < 0:
            s0, p = -p, 0
        m = min(n - s0, self.N - p)
        if m <= 0:
            return
        gain *= self.gain.get(name, 1.0)
        gl, gr = panlaw(pan)
        part = sig[..., s0:s0 + m]
        for bname, g in ((name, gain), ('rev', gain * rev), ('dly', gain * dly)):
            if g == 0:
                continue
            B = self.bus(bname)
            if part.ndim == 1:
                B[0, p:p + m] += (g * gl) * part
                B[1, p:p + m] += (g * gr) * part
            else:
                B[0, p:p + m] += (g * gl) * part[0]
                B[1, p:p + m] += (g * gr) * part[1]

    def pat(self, name, smp, bars, p, gain=1.0, pan=0.0, swing=0.0, rev=0.0, dly=0.0, human=0.0,
            is_kick=False, vary=0.0, panvar=0.0):
        """Place a sample on a 16th grid. p: string of '.', 'x' (full) or '1'-'9' velocities;
        16 chars per bar (longer strings span several bars)."""
        p = p.replace(' ', '')
        span = max(1, len(p) // 16)
        for b in bars:
            seg = p[(b % span) * 16:(b % span) * 16 + 16]
            for i, ch in enumerate(seg):
                if ch == '.':
                    continue
                v = 1.0 if ch == 'x' else int(ch) / 9.0
                if vary:
                    v *= 1.0 - vary * R.random()
                beat = b * 4 + i / 4.0 + (swing * 0.25 if i % 2 else 0.0)
                sh = int(R.normal(0, human * SR)) if human else 0
                pn = pan + (R.uniform(-panvar, panvar) if panvar else 0.0)
                self.add(name, smp, beat, gain * v, pn, rev, dly, sh)
                if is_kick:
                    self.kicks.append(beat)

    def play(self, name, inst, notes, beat, dur_beats, vel=1.0, gain=1.0, pan=0.0, rev=0.0, dly=0.0,
             bright=1.0):
        sig = inst.get(notes, dur_beats * self.spb / SR, vel, bright)
        self.add(name, sig, beat, gain, pan, rev, dly)

    def seq(self, name, inst, bars, events, loop_bars=1, **kw):
        """events: (beat_in_loop, notes, dur_beats[, vel]) repeating every loop_bars."""
        for b in bars:
            if b % loop_bars:
                continue
            for ev in events:
                vel = ev[3] if len(ev) > 3 else 1.0
                self.play(name, inst, ev[1], b * 4 + ev[0], ev[2], vel, **kw)

    def duck_env(self, depth, release_beats=0.5, attack=0.003):
        env = np.ones(self.N, np.float32)
        rel = release_beats * self.spb
        L = int(rel) + secs(attack) + 1
        t = np.arange(L, dtype=float)
        a = secs(attack)
        shape = np.where(t < a, 1 - depth * t / max(a, 1),
                         1 - depth * (1 - np.clip((t - a) / rel, 0, 1)) ** 2).astype(np.float32)
        for kb in self.kicks:
            p = self.at(kb)
            m = min(L, self.N - p)
            if m > 0:
                np.minimum(env[p:p + m], shape[:m], out=env[p:p + m])
        return env

    def bar_span(self, b0, b1):
        return self.at(b0 * 4), self.at(b1 * 4)

    def sweep(self, name, b0, b1, f0, f1, kind='lp', q=0.9, curve=2.0):
        """Filter sweep on a bus over bars [b0, b1), log-interpolated from f0 to f1."""
        s0, s1 = self.bar_span(b0, b1)
        tv_filter(self.bus(name), s0, s1, lambda u: f0 * (f1 / f0) ** (u ** curve), kind=kind, q=q)

    def fx_transitions(self, gain=1.0, rev_crash=True, roll=None):
        """Shared DJ-friendly transitions: riser into the main section and the drop, impact +
        crash on the drop, a downlifter into the breakdown and a snare roll building the drop."""
        bar = 4 * self.spb / SR
        rz = riser(4 * bar, 400, 7000)
        self.add('fx', rz, (self.M0 - 4) * 4, 0.16 * gain, rev=0.25)
        rz8 = riser(8 * bar, 250, 11000)
        self.add('fx', rz8, (self.D0 - 8) * 4, 0.24 * gain, rev=0.3)
        imp = impact()
        self.add('fx', imp, self.D0 * 4, 0.55 * gain, rev=0.25)
        dl = riser(2 * bar, 300, 6000)[:, ::-1].copy()
        self.add('fx', dl, self.B0 * 4, 0.14 * gain, rev=0.4)
        cr = crash()
        for b in (self.M0, self.D0, self.O0):
            self.add('fx', cr, b * 4, 0.28 * gain, rev=0.2)
        if rev_crash:
            rc = crash(1.0)[:, ::-1].copy()
            for b in (self.M0, self.D0):
                self.add('fx', rc, b * 4 - rc.shape[1] / self.spb, 0.22 * gain)
        if roll is not None:
            # short fill at the end of every 8-bar phrase while the groove runs, so phrases are audible
            for b in list(range(15, self.B0, 8)) + list(range(self.D0 + 7, self.END - 8, 8)):
                for bt, g in ((3.5, 0.18), (3.75, 0.26)):
                    self.add('drums', roll, b * 4 + bt, g * gain, rev=0.15)
            b0 = self.D0 - 4
            for i in range(64):
                beat = b0 * 4 + i * 0.25
                q = i // 16
                step = (4, 2, 1, 1)[q]
                if i % step:
                    continue
                v = 0.25 + 0.75 * (i / 64.0) ** 1.5
                self.add('fx', roll, beat, 0.4 * v * gain, rev=0.2)

    def mix(self, duck_depth=0.7, duck_rel=0.55, rev_ir=None, rev_gain=0.35, dly_beats=0.75, dly_fb=0.4,
            music_hp=140, rumble=None):
        env = self.duck_env(duck_depth, duck_rel)
        soft = 1 - 0.45 * (1 - env)
        out = np.zeros((2, self.N), np.float32)
        for name, B in self.buses.items():
            if name in ('rev', 'dly', 'rumble'):
                continue
            if name == 'music' and music_hp:
                for c in range(2):
                    B[c] = ffilt(B[c], lambda f: mag_hp(f, music_hp, 0.7))
            if name in ('bass', 'music'):
                out += B * env
            elif name == 'lead':
                out += B * soft
            else:
                out += B
        if 'dly' in self.buses:
            d = tempo_delay(self.buses['dly'], dly_beats * self.spb / SR, dly_fb)
            out += d * soft
            self.bus('rev')[:] += 0.3 * d
        if 'rev' in self.buses:
            ir = rev_ir if rev_ir is not None else reverb_ir()
            snd = self.buses['rev']
            for c in range(2):
                out[c] += rev_gain * convolve_long(snd[c], ir[c]) * soft
        if rumble is not None and 'rumble' in self.buses:
            snd = self.buses['rumble']
            ir = reverb_ir(2.8, 0.03, 900, seed=7)
            for c in range(2):
                r = convolve_long(snd[c], ir[c])
                r = ffilt(r, lambda f: mag_lp(f, 160, 0.8, 2) * mag_hp(f, 35, 0.7))
                out[c] += rumble * r * self.duck_env(0.95, 0.75)
        # fade the very end (tail after the last bar) so the file ends cleanly
        fl = self.N - self.body
        out[:, self.body:] *= np.linspace(1, 0, fl)[None] ** 2
        return out


def gated_rms_db(x):
    blk = secs(0.4)
    nb = x.shape[1] // blk
    ms = (x[:, :nb * blk].astype(np.float64).reshape(2, nb, blk) ** 2).mean(axis=(0, 2))
    ms = ms[ms > db(-50) ** 2]
    ms = ms[ms > ms.mean() * 0.1]
    return 10 * np.log10(ms.mean())


def softclip(x, thr=0.6):
    a = np.abs(x)
    over = a > thr
    y = x.copy()
    y[over] = np.sign(x[over]) * (thr + (1 - thr) * np.tanh((a[over] - thr) / (1 - thr)))
    return y


def true_peak(x):
    """Per-sample peak envelope including inter-sample peaks (4x polyphase windowed-sinc estimate)."""
    pk = np.abs(x).max(axis=0)
    taps = np.arange(-8, 8)
    for frac in (0.25, 0.5, 0.75):
        h = np.sinc(taps + frac) * np.kaiser(16, 6.0)
        h /= h.sum()
        for c in range(x.shape[0]):
            y = np.convolve(x[c], h[::-1], 'same')
            np.maximum(pk, np.abs(y), out=pk)
    return pk


def limit(x, ceiling_db, block=256, release=0.15):
    """Look-ahead block limiter on the true-peak envelope: gain never exceeds what the loudest
    (oversampled) peak in the neighbouring blocks allows; exponential release between peaks."""
    c = db(ceiling_db)
    N = x.shape[1]
    nb = -(-N // block)
    pk = np.zeros(nb * block)
    pk[:N] = true_peak(x)
    need = np.minimum(1.0, c / np.maximum(pk.reshape(nb, block).max(1), 1e-9))
    need = np.minimum(need, np.minimum(np.r_[need[1:], 1.0], np.r_[1.0, need[:-1]]))
    rel = 1 - np.exp(-block / (release * SR))
    g = 1.0
    gs = []
    for v in need.tolist():
        g = g + (1.0 - g) * rel
        if v < g:
            g = v
        gs.append(g)
    centres = (np.arange(nb) + 0.5) * block
    gain = np.interp(np.arange(N), centres, np.array(gs))
    y = x * gain[None]
    np.clip(y, -c, c, out=y)
    return y


def master(mix, target=-10.0, ceiling=-1.3, low_db=0.8, air_db=1.0):
    """Bus EQ, soft clip into a true-peak look-ahead limiter, gain iterated to the loudness target
    (gated RMS in dBFS). The ceiling leaves headroom for MP3 encoding overshoot."""
    y = np.empty_like(mix, dtype=np.float64)
    for c in range(2):
        y[c] = ffilt(mix[c].astype(np.float64), lambda f: mag_hp(f, 26, 0.7, 2) * mag_shelf(f, 90, low_db) *
                     mag_peak(f, 330, -1.2, 1.3) * mag_shelf(f, 9500, air_db, True) * mag_lp(f, 17500, 0.7, 2))
    cl = db(ceiling) * 1.12
    g = db(target - gated_rms_db(y) + 2.0)
    for _ in range(5):
        out = limit(softclip(y * (g / cl), 0.7) * cl, ceiling)
        r = gated_rms_db(out)
        if abs(r - target) < 0.15:
            break
        g *= db(target - r)
    return out.astype(np.float32)


# ----------------------------------------------------------------------------- tracks
# Chord voicings are MIDI note lists; bars are 0-based.

def rng_bars(a, b):
    return range(a, b)


def t_deep(s):
    """Deep House, A minor (8A), 122."""
    M0, B0, D0, O0, E = s.M0, s.B0, s.D0, s.O0, s.END
    k = kick(55.0, 150, 0.045, 0.34, 0.02, 0.25, 1.4, 0.6)
    s.pat('kick', k, rng_bars(0, B0), 'x...x...x...x...', 0.95, is_kick=True)
    s.pat('kick', k, rng_bars(D0, E), 'x...x...x...x...', 0.95, is_kick=True)
    sh = shaker(0.045, 6000)
    s.pat('drums', sh, rng_bars(0, B0), '5374537453745375', 0.16, 0.25, swing=0.16, human=0.0008)
    s.pat('drums', sh, rng_bars(D0, E - 8), '5374537453745375', 0.16, 0.25, swing=0.16, human=0.0008)
    oh = hat(0.16, 7000, 0.35)
    s.pat('drums', oh, list(rng_bars(8, B0)) + list(rng_bars(D0, E - 4)), '..x...x...x...x.', 0.15, -0.15, rev=0.08)
    ch = hat(0.03, 9000, 0.5)
    s.pat('drums', ch, list(rng_bars(16, B0)) + list(rng_bars(D0, E - 16)), '3.5.3.6.3.5.3.62', 0.1, 0.3, swing=0.16,
          vary=0.25)
    cl = clap(1150, 1.0, 0.22)
    s.pat('drums', cl, list(rng_bars(16, B0)) + list(rng_bars(D0, E - 8)), '....x.......x...', 0.38, rev=0.22)
    rm = rim(1600)
    s.pat('drums', rm, list(rng_bars(24, B0)) + list(rng_bars(D0, E - 16)), '......4..4......4.....4....3.4..',
          0.18, -0.35, swing=0.16, rev=0.15, dly=0.1)
    cg = conga(220, 0.2)
    cg2 = conga(329.6, 0.15)
    s.pat('drums', cg, list(rng_bars(24, B0)) + list(rng_bars(D0, O0 + 16)), '...5.....6....4.', 0.2, 0.4, swing=0.16)
    s.pat('drums', cg2, list(rng_bars(24, B0)) + list(rng_bars(D0, O0 + 16)), '.......5.......6', 0.16, -0.45, swing=0.16)

    prog = [[57, 60, 64, 67, 71], [53, 57, 60, 64, 67], [50, 53, 57, 60, 64], [52, 55, 59, 62, 67]]
    roots = [33, 29, 38, 40]
    ep = EP(decay=2.0, trem=0.3, rate=4.0, r=0.4)
    pad = Poly(voices=5, detune=14, cut=1100, res=0.7, a=1.0, d=1.0, s=0.9, r=1.6, width=1.0)
    bass = Bass(sub=1.0, saw=0.35, cut=220, env=2.0, fdec=0.12, res=0.8, a=0.004, d=0.3, s=0.75, r=0.06, drive=1.3)
    for b in list(rng_bars(M0, B0)) + list(rng_bars(D0, O0 + 16)):
        c = b % 4
        for st, ln, v in ((0, 5, 0.75), (7, 3, 0.6), (10, 5, 0.7)):
            s.play('music', ep, prog[c], b * 4 + st / 4 + (0.04 if st % 2 else 0), ln / 4, v, 0.42, rev=0.3, dly=0.18)
        if b < O0 + 8:
            for st, ln, o in ((0, 3, 0), (6, 2, 0), (10, 2, 0), (14, 1.6, 12)):
                s.play('bass', bass, roots[c] + o, b * 4 + st / 4 + (0.04 if st % 2 else 0), ln / 4, 0.85, 0.62)
    for b in list(rng_bars(B0, D0)) + list(rng_bars(D0, O0)):
        c = b % 4
        s.play('music', pad, prog[c][:4], b * 4, 4, 0.7, 0.2 if b < D0 else 0.13, rev=0.3)
    for b in rng_bars(B0, D0):
        s.play('music', ep, prog[b % 4], b * 4, 3.5, 0.55, 0.38, rev=0.45, dly=0.2)
    vo = Voice(vowel='o', a=0.06, d=0.4, s=0.7, r=0.35, vib=20)
    motif = [(0, 76, 1.5), (1.5, 74, 0.5), (2, 72, 1.0), (3, 69, 1.0), (4, 67, 2.0), (6.5, 69, 1.5)]
    for b in list(rng_bars(B0 + 8, D0)) + list(rng_bars(D0, O0)):
        if b % 2 == 0:
            for bt, m, ln in motif:
                s.play('lead', vo, m, b * 4 + bt, ln * 0.95, 0.8, 0.16, 0.1, rev=0.45, dly=0.3)
    s.sweep('music', M0, M0 + 8, 350, 18000, curve=1.5)
    s.sweep('music', D0 - 8, D0, 600, 18000, curve=2.5)
    s.sweep('music', O0 + 4, O0 + 16, 18000, 300, curve=0.6)
    s.fx_transitions(0.9, roll=rim(1600))
    return dict(duck_depth=0.6, duck_rel=0.6, rev_ir=reverb_ir(3.0, 0.03, 4500), rev_gain=0.4, dly_beats=0.75,
                dly_fb=0.42)


def t_tech(s):
    """Tech House, E minor (9A), 126."""
    M0, B0, D0, O0, E = s.M0, s.B0, s.D0, s.O0, s.END
    k = kick(41.2, 200, 0.03, 0.27, 0.015, 0.5, 2.2, 0.5)
    s.pat('kick', k, rng_bars(0, B0), 'x...x...x...x...', 1.0, is_kick=True)
    s.pat('kick', k, rng_bars(D0, E), 'x...x...x...x...', 1.0, is_kick=True)
    s.pat('kick', k, [B0 + 12, B0 + 13, B0 + 14, B0 + 15], 'x...x...x...x...', 0.55, is_kick=True)
    ch = hat(0.028, 9000, 0.55)
    s.pat('drums', ch, list(rng_bars(0, B0)) + list(rng_bars(D0, E - 8)), '4.7.4.8.4.7.4.85', 0.13, 0.2, swing=0.1,
          vary=0.2, human=0.0006)
    oh = hat(0.11, 7500, 0.45)
    s.pat('drums', oh, list(rng_bars(8, B0)) + list(rng_bars(D0, E - 4)), '..x...x...x...x.', 0.17, -0.1)
    cl = clap(1450, 1.2, 0.15)
    sn = snare(200, 0.12, 0.7, 4500)
    s.pat('drums', cl, list(rng_bars(16, B0)) + list(rng_bars(D0, E - 8)), '....x.......x...', 0.42, rev=0.12)
    s.pat('drums', sn, list(rng_bars(16, B0)) + list(rng_bars(D0, E - 8)), '....x.......x...', 0.12)
    sh = shaker(0.04, 7000)
    s.pat('drums', sh, list(rng_bars(8, B0)) + list(rng_bars(D0, O0 + 24)), '3636363636363636', 0.12, 0.35, swing=0.1,
          vary=0.2)
    bg = conga(330, 0.12, 0.4)
    bg2 = conga(440, 0.09, 0.5)
    s.pat('drums', bg, list(rng_bars(24, B0)) + list(rng_bars(D0, O0 + 16)), '..6...5..6....5.', 0.17, 0.45, swing=0.1)
    s.pat('drums', bg2, list(rng_bars(24, B0)) + list(rng_bars(D0, O0 + 16)), '.....6.....5.6..', 0.14, -0.45, swing=0.1)
    rm = rim(1800)
    s.pat('drums', rm, list(rng_bars(20, B0)) + list(rng_bars(D0, O0 + 8)), '...5..5....5..5.' * 1, 0.13, -0.3,
          swing=0.1, dly=0.15)

    bass = Bass(sub=0.8, saw=0.7, det=8, cut=170, env=9, fdec=0.07, res=1.3, a=0.002, d=0.12, s=0.5, r=0.03, drive=1.8)
    pat1 = [(2, 40, 1), (3, 40, 1), (6, 40, 1.5), (7, 43, 1), (10, 40, 1), (11, 40, 1), (14, 38, 1.5)]
    pat2 = [(2, 40, 1), (3, 40, 1), (6, 52, 1), (7, 40, 1), (10, 43, 1), (11, 45, 1), (14, 47, 1.5)]
    for b in list(rng_bars(M0, B0)) + list(rng_bars(D0, O0 + 16)):
        for st, m, ln in (pat1 if b % 2 == 0 else pat2):
            s.play('bass', bass, m, b * 4 + st / 4 + (0.025 if st % 2 else 0), ln / 4 * 0.9,
                   0.8 + 0.2 * (st in (3, 11)), 0.6, bright=1.0 + 0.6 * ((b % 8) / 8))
    stab = Poly(voices=3, detune=7, cut=380, env=10, fdec=0.07, res=1.1, a=0.002, d=0.15, s=0.0, r=0.12, width=0.9)
    em9 = [52, 55, 59, 62, 64]
    cmaj = [48, 52, 55, 59, 64]
    for b in list(rng_bars(M0 + 8, B0)) + list(rng_bars(D0, O0)):
        if b % 2 == 1:
            s.play('music', stab, em9, b * 4 + 1.5, 0.35, 0.85, 0.3, 0.15, rev=0.2, dly=0.4)
    vo = Voice(vowel='a', a=0.008, d=0.12, s=0.4, r=0.1, vib=8)
    for b in list(rng_bars(M0, B0)) + list(rng_bars(D0, O0 + 8)):
        if b % 4 == 3:
            s.play('lead', vo, 64, b * 4 + 3.5, 0.3, 0.9, 0.15, -0.2, rev=0.25, dly=0.45)
    pad = Poly(voices=5, detune=16, cut=900, res=0.8, a=1.5, s=0.9, r=2.0, width=1.0)
    for b in rng_bars(B0, D0):
        if b % 2 == 0:
            s.play('music', pad, em9 if b % 4 == 0 else cmaj, b * 4, 8, 0.7, 0.22, rev=0.35)
        s.play('music', stab, em9 if b % 4 < 2 else cmaj, b * 4 + 1.5, 0.35, 0.8, 0.26, 0.15, rev=0.35, dly=0.5)
    s.sweep('music', B0, D0, 500, 9000, curve=1.2)
    s.sweep('bass', M0, M0 + 8, 250, 18000, curve=1.6)
    s.fx_transitions(1.0, roll=snare(210, 0.1, 0.9, 5000))
    return dict(duck_depth=0.55, duck_rel=0.45, rev_ir=reverb_ir(1.8, 0.015, 6000), rev_gain=0.3, dly_beats=0.75,
                dly_fb=0.38)


def t_piano(s):
    """Classic Piano House, E-flat major (5B), 124."""
    M0, B0, D0, O0, E = s.M0, s.B0, s.D0, s.O0, s.END
    k = kick(58.3, 175, 0.035, 0.3, 0.02, 0.35, 1.8, 0.55)
    s.pat('kick', k, rng_bars(0, B0), 'x...x...x...x...', 0.95, is_kick=True)
    s.pat('kick', k, rng_bars(D0, E), 'x...x...x...x...', 0.95, is_kick=True)
    oh = hat(0.2, 6500, 0.35)
    s.pat('drums', oh, list(rng_bars(8, B0)) + list(rng_bars(D0, E - 4)), '..x...x...x...x.', 0.2, 0.1, rev=0.06)
    ch = hat(0.025, 9500, 0.5)
    s.pat('drums', ch, list(rng_bars(0, B0)) + list(rng_bars(D0, E - 8)), '5.3.5.3.5.3.5.36', 0.08, -0.25, vary=0.2)
    cl = clap(1250, 1.0, 0.2, room=0.5)
    s.pat('drums', cl, list(rng_bars(16, B0)) + list(rng_bars(D0, E - 8)), '....x.......x...', 0.45, rev=0.3)
    tb = tamb(0.06)
    s.pat('drums', tb, list(rng_bars(24, B0)) + list(rng_bars(D0, O0 + 16)), '3363336333633363', 0.11, 0.4, swing=0.06,
          vary=0.15)
    sh = shaker(0.05, 5500)
    s.pat('drums', sh, list(rng_bars(16, B0)) + list(rng_bars(D0, O0 + 24)), '4646464646464646', 0.08, -0.4, swing=0.06)

    prog = [[63, 67, 70], [60, 63, 67], [60, 63, 68], [62, 65, 70]]
    lows = [51, 48, 44, 46]
    roots = [39, 36, 32, 34]
    pno = Piano(decay=2.2)
    bass = Bass(sub=0.9, saw=0.5, sq=0.5, cut=300, env=4, fdec=0.09, res=0.9, a=0.002, d=0.2, s=0.5, r=0.04, drive=1.4)
    for b in list(rng_bars(M0, B0)) + list(rng_bars(D0, O0 + 8)):
        c = b % 4
        for st in (0, 3, 6, 10, 13):
            ln = 2 if st != 6 else 3
            top = prog[c] + ([prog[c][0] + 12] if b >= D0 else [])
            s.play('music', pno, top + [lows[c]], b * 4 + st / 4, ln / 4, 0.85 if st in (0, 6) else 0.7, 0.5,
                   rev=0.2, dly=0.06)
        for st, o in ((2, 0), (6, 0), (10, 0), (14, 12)):
            s.play('bass', bass, roots[c] + o, b * 4 + st / 4, 0.4, 0.85, 0.62)
    strings = Poly(voices=4, detune=9, cut=3000, res=0.7, a=0.5, d=1.0, s=0.9, r=0.9, vib=(5.0, 10), width=1.0)
    for b in list(rng_bars(B0, D0)) + list(rng_bars(D0, O0)):
        c = b % 4
        s.play('music', strings, [x + 12 for x in prog[c]], b * 4, 4, 0.7, 0.13, rev=0.35)
    for b in rng_bars(B0, D0):
        c = b % 4
        s.play('music', pno, prog[c] + [lows[c], lows[c] - 12], b * 4, 3.0, 0.75, 0.5, rev=0.4)
        s.play('music', pno, [prog[c][-1] + 12], b * 4 + 2.5, 1.0, 0.6, 0.35, 0.2, rev=0.4, dly=0.2)
    melody = [(0, 82, 1), (1, 79, 0.5), (1.5, 82, 1), (2.5, 84, 1.5), (4, 79, 1), (5, 77, 0.5), (5.5, 75, 2.5)]
    for b in rng_bars(D0, O0):
        if b % 2 == 0:
            for bt, m, ln in melody:
                s.play('lead', pno, [m, m - 12], b * 4 + bt, ln * 0.9, 0.8, 0.3, 0.15, rev=0.25, dly=0.12)
    s.sweep('music', M0, M0 + 4, 400, 18000, curve=1.5)
    s.sweep('music', O0, O0 + 8, 18000, 700, curve=0.5)
    s.fx_transitions(0.9, roll=clap(1300, 1.0, 0.1, room=0))
    return dict(duck_depth=0.45, duck_rel=0.5, rev_ir=reverb_ir(2.2, 0.02, 6000), rev_gain=0.33, dly_beats=0.5,
                dly_fb=0.3)


def t_prog(s):
    """Progressive House, E-flat minor (2A), 128."""
    M0, B0, D0, O0, E = s.M0, s.B0, s.D0, s.O0, s.END
    k = kick(58.27, 190, 0.032, 0.3, 0.018, 0.4, 2.0, 0.55)
    s.pat('kick', k, rng_bars(0, B0), 'x...x...x...x...', 0.98, is_kick=True)
    s.pat('kick', k, rng_bars(D0, E), 'x...x...x...x...', 0.98, is_kick=True)
    ch = hat(0.03, 9000, 0.5)
    s.pat('drums', ch, list(rng_bars(8, B0)) + list(rng_bars(D0, E - 8)), '3.5.3.5.3.5.3.5.', 0.1, 0.25, vary=0.15)
    oh = hat(0.13, 7500, 0.4)
    s.pat('drums', oh, list(rng_bars(16, B0)) + list(rng_bars(D0, E - 4)), '..x...x...x...x.', 0.18, -0.15)
    cl = clap(1300, 1.1, 0.2)
    s.pat('drums', cl, list(rng_bars(16, B0)) + list(rng_bars(D0, E - 8)), '....x.......x...', 0.4, rev=0.25)
    rd = ride(0.8)
    s.pat('drums', rd, list(rng_bars(24, B0)) + list(rng_bars(D0, O0 + 16)), '..x...x...x...x.', 0.08, 0.3)
    sh = shaker(0.035, 7500)
    s.pat('drums', sh, list(rng_bars(0, B0)) + list(rng_bars(D0, E - 16)), '2525252525252525', 0.1, -0.3, vary=0.2)

    prog = [[58, 63, 66, 70], [59, 63, 66, 71], [56, 61, 65, 68], [58, 63, 66, 70]]
    roots = [39, 35, 37, 39]
    bass = Bass(sub=0.9, saw=0.6, det=6, cut=260, env=3, fdec=0.08, res=0.9, a=0.002, d=0.1, s=0.6, r=0.03, drive=1.5)
    for b in list(rng_bars(M0, B0)) + list(rng_bars(D0, O0 + 16)):
        c = (b // 2) % 4
        for beat in range(4):
            for st in (1, 2, 3):
                s.play('bass', bass, roots[c], b * 4 + beat + st / 4, 0.2, 0.75 + 0.25 * (st == 2), 0.55)
    pl = Poly(voices=2, detune=8, cut=700, env=10, fdec=0.11, res=1.0, a=0.001, d=0.2, s=0.0, r=0.15, width=0.7)
    arp_order = [0, 1, 2, 3, 2, 1, 3, 0, 1, 2, 3, 2, 1, 0, 2, 3]
    for b in list(rng_bars(M0, B0)) + list(rng_bars(D0, O0 + 8)):
        c = (b // 2) % 4
        for i, idx in enumerate(arp_order):
            m = prog[c][idx] + (12 if i % 8 == 6 else 0)
            s.play('music', pl, m, b * 4 + i / 4, 0.22, 0.7 + 0.3 * (i % 4 == 0), 0.2, 0.25 * (1 if i % 2 else -1),
                   rev=0.25, dly=0.35)
    pad = Poly(voices=7, detune=24, cut=2400, res=0.7, a=0.8, d=1.0, s=0.9, r=1.4, width=1.0)
    for b in list(rng_bars(B0, D0)) + list(rng_bars(D0, O0)):
        if b % 2 == 0:
            c = (b // 2) % 4
            s.play('music', pad, prog[c] + [roots[c] + 12], b * 4, 8, 0.8, 0.16, rev=0.35)
    lead = Poly(voices=7, detune=18, cut=2600, env=1.5, fdec=0.3, res=0.8, a=0.01, d=0.5, s=0.75, r=0.35, width=1.0)
    mel = [[(0, 70, 2), (2, 73, 1), (3, 75, 1), (4, 73, 2), (6, 70, 2)],
           [(0, 71, 2), (2, 70, 1), (3, 66, 1), (4, 68, 4)],
           [(0, 68, 2), (2, 73, 1), (3, 75, 1), (4, 77, 2), (6, 73, 2)],
           [(0, 75, 2), (2, 73, 1), (3, 70, 1), (4, 70, 4)]]
    for b in list(rng_bars(B0 + 8, D0)) + list(rng_bars(D0, O0)):
        if b % 2 == 0:
            for bt, m, ln in mel[(b // 2) % 4]:
                s.play('lead', lead, m, b * 4 + bt, ln * 0.95, 0.85, 0.15 if b < D0 else 0.19, rev=0.35, dly=0.22)
    s.sweep('music', M0, B0, 300, 16000, curve=1.4)
    s.sweep('music', O0, O0 + 8, 16000, 500, curve=0.6)
    s.fx_transitions(1.0, roll=snare(220, 0.1, 0.9, 5500))
    return dict(duck_depth=0.72, duck_rel=0.6, rev_ir=reverb_ir(3.2, 0.03, 5000), rev_gain=0.38, dly_beats=0.75,
                dly_fb=0.45)


def t_techno(s):
    """Techno, D minor (7A), 132."""
    M0, B0, D0, O0, E = s.M0, s.B0, s.D0, s.O0, s.END
    k = kick(43.65, 230, 0.028, 0.4, 0.02, 0.6, 3.2, 0.7)
    for rngs in (rng_bars(0, B0), rng_bars(D0, E)):
        s.pat('kick', k, rngs, 'x...x...x...x...', 1.0, is_kick=True)
        for b in rngs:
            if b >= 8:
                for beat in range(4):
                    s.add('rumble', k, b * 4 + beat, 0.6)
    ch = hat(0.022, 10000, 0.6)
    s.pat('drums', ch, list(rng_bars(0, B0)) + list(rng_bars(D0, E - 8)), '4769476947694769', 0.1, 0.2, vary=0.25,
          human=0.0004)
    oh = hat(0.09, 8000, 0.55)
    s.pat('drums', oh, list(rng_bars(8, B0)) + list(rng_bars(D0, E - 4)), '..x...x...x...x.', 0.2, -0.1)
    rd = ride(1.1)
    s.pat('drums', rd, list(rng_bars(M0, B0)) + list(rng_bars(D0, O0 + 16)), 'x.6.x.6.x.6.x.6.', 0.07, 0.35)
    cl = clap(1100, 0.9, 0.25, room=0.6)
    s.pat('drums', cl, list(rng_bars(16, B0)) + list(rng_bars(D0, E - 8)), '....x.......x...', 0.33, rev=0.4)
    rm = rim(2100)
    s.pat('drums', rm, list(rng_bars(24, B0)) + list(rng_bars(D0, O0 + 16)), '...6..5....6.5..', 0.12, -0.4, dly=0.3)
    tm = tom(110, 0.25)
    s.pat('drums', tm, list(rng_bars(24, B0)) + list(rng_bars(D0, O0 + 8)), '.......6.......' + '.' + '..........6..5..',
          0.2, 0.25, rev=0.2)

    seqb = Bass(sub=0.4, saw=0.9, sq=0.3, cut=260, env=7, fdec=0.06, res=3.0, a=0.001, d=0.08, s=0.3, r=0.02,
                drive=2.2)
    notes = [38, 38, 50, 38, 41, 38, 45, 38, 38, 48, 38, 41, 38, 45, 50, 38]
    acc = [1, 0.6, 0.8, 0.6, 0.9, 0.6, 0.8, 0.6, 1, 0.7, 0.6, 0.9, 0.6, 0.8, 0.9, 0.6]
    for b in list(rng_bars(M0, B0)) + list(rng_bars(D0, O0 + 16)):
        bright = 0.7 + 0.8 * (0.5 - 0.5 * np.cos(2 * np.pi * ((b - M0) % 16) / 16))
        for i in range(16):
            if i % 4 == 0:
                continue
            s.play('bass', seqb, notes[i], b * 4 + i / 4, 0.2, acc[i], 0.5, bright=round(bright * 4) / 4)
    stab = Poly(voices=3, detune=6, cut=650, env=5, fdec=0.05, res=1.0, a=0.001, d=0.12, s=0.0, r=0.1, width=0.6)
    dm7 = [50, 53, 57, 60]
    for b in list(rng_bars(M0 + 8, B0)) + list(rng_bars(B0, D0)) + list(rng_bars(D0, O0)):
        s.play('music', stab, dm7, b * 4 + 0.75, 0.3, 0.85, 0.3, 0.0, rev=0.3, dly=0.55)
        if b % 2:
            s.play('music', stab, dm7, b * 4 + 2.5, 0.3, 0.7, 0.22, 0.0, rev=0.3, dly=0.55)
    drone = Poly(voices=6, detune=20, cut=700, res=0.9, a=2.0, d=2.0, s=0.9, r=2.5, width=1.0, sub_oct=0.3)
    for b in rng_bars(B0, D0):
        if b % 4 == 0:
            s.play('music', drone, [38, 45, 50] if b % 8 == 0 else [41, 45, 48], b * 4, 16, 0.8, 0.2, rev=0.4)
    s.sweep('music', B0, D0, 400, 5000, curve=1.5)
    s.fx_transitions(0.9, roll=snare(180, 0.12, 1.0, 4000))
    return dict(duck_depth=0.6, duck_rel=0.45, rev_ir=reverb_ir(3.5, 0.03, 3500), rev_gain=0.32, dly_beats=0.75,
                dly_fb=0.55, rumble=0.5)


def t_disco(s):
    """Nu-Disco, D major (10B), 118."""
    M0, B0, D0, O0, E = s.M0, s.B0, s.D0, s.O0, s.END
    k = kick(55.0, 160, 0.04, 0.3, 0.02, 0.3, 1.5, 0.5)
    s.pat('kick', k, rng_bars(0, B0), 'x...x...x...x...', 0.95, is_kick=True)
    s.pat('kick', k, rng_bars(D0, E), 'x...x...x...x...', 0.95, is_kick=True)
    sn = snare(185, 0.17, 0.75, 4500)
    cl = clap(1500, 1.2, 0.12, room=0.3)
    s.pat('drums', sn, list(rng_bars(16, B0)) + list(rng_bars(D0, E - 8)), '....x.......x...', 0.4, rev=0.22)
    s.pat('drums', cl, list(rng_bars(24, B0)) + list(rng_bars(D0, E - 16)), '....x.......x...', 0.2, rev=0.2)
    ch = hat(0.03, 8500, 0.45)
    oh = hat(0.15, 7000, 0.4)
    s.pat('drums', ch, list(rng_bars(0, B0)) + list(rng_bars(D0, E - 8)), '6.5.6.5.6.5.6.58', 0.12, 0.25, swing=0.08,
          vary=0.2, human=0.0008)
    s.pat('drums', oh, list(rng_bars(8, B0)) + list(rng_bars(D0, E - 4)), '..x...x...x...x.', 0.2, -0.2)
    tb = tamb(0.07)
    s.pat('drums', tb, list(rng_bars(16, B0)) + list(rng_bars(D0, O0 + 24)), '4.6.4.6.4.6.4.66', 0.13, 0.45, swing=0.08)
    cg = conga(220, 0.18)
    cg2 = conga(293.7, 0.12)
    s.pat('drums', cg, list(rng_bars(24, B0)) + list(rng_bars(D0, O0 + 16)), '......6...5..6..', 0.18, -0.45, swing=0.08)
    s.pat('drums', cg2, list(rng_bars(24, B0)) + list(rng_bars(D0, O0 + 16)), '.6.......6......', 0.15, 0.45, swing=0.08)

    chords = [[62, 66, 69, 73], [62, 66, 69, 71], [62, 66, 67, 71], [61, 64, 67, 69]]
    roots = [38, 35, 31, 33]
    bass = Bass(sub=0.7, saw=0.8, sq=0.3, cut=450, env=4, fdec=0.11, res=1.0, a=0.002, d=0.15, s=0.45, r=0.04,
                drive=1.5)
    bline = [(0, 0, 1.6), (2, 12, 1), (4, 0, 1.6), (6, 12, 1), (7, 10, 1), (8, 0, 1.6), (10, 12, 1), (12, 0, 1),
             (13, 7, 1), (14, 12, 1.6)]
    gtr = Poly(voices=1, cut=1800, env=3, fdec=0.03, res=1.4, a=0.001, d=0.05, s=0.0, r=0.04, width=0.2, wave='pulse',
               pw=0.3)
    ep = EP(decay=1.6, trem=0.35, rate=5.0, r=0.3)
    for b in list(rng_bars(M0, B0)) + list(rng_bars(D0, O0 + 16)):
        c = b % 4
        for st, o, ln in bline:
            s.play('bass', bass, roots[c] + o, b * 4 + st / 4 + (0.02 if st % 2 else 0), ln / 4 * 0.85,
                   0.9 if o == 0 else 0.75, 0.55)
        if b < O0 + 8:
            for st in (2, 4, 7, 10, 12, 15):
                s.play('music', gtr, chords[c][1:], b * 4 + st / 4 + (0.02 if st % 2 else 0), 0.12,
                       0.9 if st in (4, 12) else 0.7, 0.2, 0.5, rev=0.1)
            for st in (2, 10):
                s.play('music', ep, chords[c], b * 4 + st / 4, 1.0, 0.7, 0.3, -0.4, rev=0.25, dly=0.1)
    strings = Poly(voices=5, detune=10, cut=3800, res=0.7, a=0.35, d=1.0, s=0.9, r=0.8, vib=(5.5, 12), width=1.0)
    for b in list(rng_bars(B0, D0)) + list(rng_bars(D0, O0)):
        c = b % 4
        s.play('music', strings, [x + 12 for x in chords[c][:3]], b * 4, 4, 0.75, 0.13, rev=0.3)
    for b in rng_bars(B0, D0):
        s.play('music', ep, chords[b % 4], b * 4, 3.5, 0.6, 0.38, rev=0.35, dly=0.15)
    lead = Poly(voices=2, detune=6, cut=2800, env=1.0, fdec=0.2, res=0.8, a=0.01, d=0.4, s=0.7, r=0.2, wave='pulse',
                pw=0.4, vib=(5.5, 14), width=0.5)
    mel = [(0, 78, 1), (1, 76, 0.5), (1.5, 74, 1.5), (3, 76, 1), (4, 74, 1.5), (5.5, 73, 0.5), (6, 71, 2),
           (8, 74, 1), (9, 76, 1), (10, 78, 1), (11, 79, 1), (12, 81, 2), (14, 79, 1), (15, 76, 1)]
    for b in list(rng_bars(B0 + 8, D0)) + list(rng_bars(D0, O0)):
        if b % 4 == 0:
            for bt, m, ln in mel:
                s.play('lead', lead, m, b * 4 + bt, ln * 0.9, 0.85, 0.15, 0.1, rev=0.3, dly=0.25)
    s.sweep('music', M0, B0, 500, 18000, curve=1.3)
    s.sweep('music', O0 + 4, O0 + 16, 18000, 600, curve=0.6)
    s.fx_transitions(0.85, roll=snare(190, 0.1, 0.8, 4500))
    return dict(duck_depth=0.4, duck_rel=0.45, rev_ir=reverb_ir(2.0, 0.02, 6500), rev_gain=0.3, dly_beats=0.75,
                dly_fb=0.35)


def t_afro(s):
    """Afro House, F minor (4A), 120."""
    M0, B0, D0, O0, E = s.M0, s.B0, s.D0, s.O0, s.END
    k = kick(43.65, 140, 0.05, 0.4, 0.02, 0.2, 1.6, 0.6)
    s.pat('kick', k, rng_bars(0, B0), 'x...x...x...x...', 0.95, is_kick=True)
    s.pat('kick', k, rng_bars(D0, E), 'x...x...x...x...', 0.95, is_kick=True)
    sh = shaker(0.05, 6000)
    s.pat('drums', sh, list(rng_bars(0, B0)) + list(rng_bars(D0, E - 4)), '6383638363836384', 0.17, 0.3, swing=0.2,
          vary=0.2, human=0.001)
    wb = woodblock(1250)
    s.pat('drums', wb, list(rng_bars(8, B0)) + list(rng_bars(D0, O0 + 24)), 'x..x..x...x.x...', 0.12, -0.35, swing=0.2,
          rev=0.15)
    lo = conga(174.6, 0.25, 0.25)
    mid = conga(261.6, 0.18, 0.35)
    hi = conga(349.2, 0.12, 0.45)
    perc_bars = list(rng_bars(16, B0)) + list(rng_bars(D0, O0 + 24))
    s.pat('drums', lo, perc_bars, '......6...6..5..' + '...5..6...6.....', 0.22, -0.4, swing=0.2, vary=0.15)
    s.pat('drums', mid, perc_bars, '..6.......5...6.' + '..6..5....5.....', 0.18, 0.35, swing=0.2, vary=0.15)
    s.pat('drums', hi, list(rng_bars(24, B0)) + list(rng_bars(D0, O0 + 16)), '.5...5.5.5...5..', 0.13, 0.55, swing=0.2,
          vary=0.2)
    tm = tom(87.3, 0.35)
    s.pat('drums', tm, list(rng_bars(24, B0)) + list(rng_bars(D0, O0 + 8)), '...........6..5.' + '........6.......',
          0.24, -0.15, swing=0.2, rev=0.2)
    oh = hat(0.12, 7500, 0.35)
    s.pat('drums', oh, list(rng_bars(16, B0)) + list(rng_bars(D0, E - 8)), '..x...x...x...x.', 0.13, 0.1)
    cl = clap(1200, 1.0, 0.2, room=0.4)
    s.pat('drums', cl, list(rng_bars(24, B0)) + list(rng_bars(D0, E - 16)), '....x.......x...', 0.3, rev=0.3)

    roots = [41, 37, 39, 41]
    bass = Bass(sub=1.0, saw=0.4, cut=200, env=2.5, fdec=0.15, res=0.8, a=0.004, d=0.35, s=0.7, r=0.08, drive=1.3)
    bl = [(0, 3), (6, 2), (10, 2), (13, 2)]
    for b in list(rng_bars(M0, B0)) + list(rng_bars(D0, O0 + 16)):
        c = b % 4
        for st, ln in bl:
            s.play('bass', bass, roots[c] - (12 if st == 0 else 0), b * 4 + st / 4 + (0.05 if st % 2 else 0), ln / 4,
                   0.85, 0.65)
    kal = Mallet(modes=((1, 1, 0.55), (5.4, 0.3, 0.07), (11.3, 0.12, 0.025)), ring=0.9)
    ost = [65, 68, 72, 68, 70, 72, 75, 72, 65, 68, 72, 77, 75, 72, 70, 68]
    for b in list(rng_bars(M0, B0)) + list(rng_bars(B0 + 8, D0)) + list(rng_bars(D0, O0 + 8)):
        for i in range(8):
            m = ost[(b % 2) * 8 + i]
            s.play('music', kal, m, b * 4 + i / 2 + (0.1 if i % 2 else 0), 0.3, 0.85 if i % 2 == 0 else 0.6, 0.3,
                   0.3 * np.sin(i), rev=0.3, dly=0.3)
    chant = Voice(vowel='o', a=0.4, d=0.8, s=0.8, r=0.8, vib=14)
    chords = [[53, 56, 60, 63], [49, 53, 56, 60], [51, 55, 58, 63], [53, 56, 60, 65]]
    for b in list(rng_bars(B0, D0)) + list(rng_bars(D0, O0)):
        s.play('music', chant, chords[b % 4], b * 4, 3.8, 0.7, 0.18, rev=0.5)
    lead = Voice(vowel='a', a=0.05, d=0.3, s=0.7, r=0.3, vib=25)
    call = [(0, 72, 1), (1.5, 75, 0.5), (2, 72, 1.5), (4, 68, 1), (5, 70, 1), (6, 65, 2)]
    for b in list(rng_bars(B0 + 8, D0)) + list(rng_bars(D0, O0)):
        if b % 4 == 0:
            for bt, m, ln in call:
                s.play('lead', lead, m, b * 4 + bt, ln * 0.9, 0.8, 0.11, -0.15, rev=0.5, dly=0.25)
    s.sweep('music', M0, M0 + 8, 500, 18000, curve=1.4)
    s.sweep('music', O0, O0 + 8, 18000, 600, curve=0.6)
    s.fx_transitions(0.8, roll=tom(130.8, 0.15))
    return dict(duck_depth=0.5, duck_rel=0.6, rev_ir=reverb_ir(2.8, 0.03, 5000), rev_gain=0.36, dly_beats=0.75,
                dly_fb=0.4)


def t_bass(s):
    """Bass House, F-sharp minor (11A), 127."""
    M0, B0, D0, O0, E = s.M0, s.B0, s.D0, s.O0, s.END
    k = kick(46.25, 210, 0.028, 0.25, 0.015, 0.55, 2.6, 0.5)
    s.pat('kick', k, rng_bars(0, B0), 'x...x...x...x...', 1.0, is_kick=True)
    s.pat('kick', k, rng_bars(D0, E), 'x...x...x...x...', 1.0, is_kick=True)
    ch = hat(0.025, 9500, 0.5)
    s.pat('drums', ch, list(rng_bars(0, B0)) + list(rng_bars(D0, E - 8)), '5.7.5.8.5.7.5.86', 0.12, 0.2, swing=0.22,
          vary=0.2, human=0.0005)
    oh = hat(0.1, 7500, 0.45)
    s.pat('drums', oh, list(rng_bars(8, B0)) + list(rng_bars(D0, E - 4)), '..x...x...x...x.', 0.18, -0.15)
    cl = clap(1500, 1.2, 0.14)
    sn = snare(220, 0.13, 0.9, 5000)
    s.pat('drums', cl, list(rng_bars(16, B0)) + list(rng_bars(D0, E - 8)), '....x.......x...', 0.4, rev=0.12)
    s.pat('drums', sn, list(rng_bars(16, B0)) + list(rng_bars(D0, E - 8)), '....x.......x...', 0.2)
    sh = shaker(0.035, 7500)
    s.pat('drums', sh, list(rng_bars(8, B0)) + list(rng_bars(D0, O0 + 24)), '3737373737373737', 0.11, -0.35, swing=0.22)
    rm = rim(1900)
    s.pat('drums', rm, list(rng_bars(24, B0)) + list(rng_bars(D0, O0 + 16)), '.......5.......' + '5', 0.13, 0.35,
          swing=0.22, dly=0.2)

    bass = Bass(sub=0.8, saw=1.0, det=14, sq=0.6, sq_oct=True, cut=230, env=11, fdec=0.12, res=2.4, a=0.002,
                d=0.18, s=0.55, r=0.04, drive=3.2)
    p1 = [(2, 1, 42), (3, 1, 42), (6, 2, 54), (9, 1, 42), (10, 2, 45), (13, 1, 42), (14, 2, 49)]
    p2 = [(2, 2, 42), (6, 1, 54), (7, 1, 52), (10, 2, 49), (14, 2, 45)]
    for b in list(rng_bars(M0, B0)) + list(rng_bars(D0, O0 + 16)):
        for st, ln, m in (p1 if b % 2 == 0 else p2):
            s.play('bass', bass, m, b * 4 + st / 4 + (0.03 if st % 2 else 0), ln / 4 * 0.9, 0.9 if ln > 1 else 0.75,
                   0.5, bright=1.0 if b < D0 else 1.25)
    vo = Voice(vowel='e', a=0.006, d=0.1, s=0.5, r=0.08, vib=6)
    vo2 = Voice(vowel='a', a=0.006, d=0.1, s=0.5, r=0.08, vib=6)
    for b in list(rng_bars(M0 + 8, B0)) + list(rng_bars(D0, O0)):
        if b % 2 == 1:
            s.play('lead', vo, 66, b * 4 + 1.5, 0.22, 0.9, 0.14, 0.2, rev=0.2, dly=0.3)
            s.play('lead', vo2, 69, b * 4 + 3.0, 0.4, 0.9, 0.14, -0.2, rev=0.2, dly=0.3)
    pad = Poly(voices=7, detune=22, cut=1800, res=0.8, a=0.6, d=1.0, s=0.9, r=1.2, width=1.0)
    prog = [[54, 57, 61, 64], [50, 54, 57, 62], [52, 56, 59, 64], [49, 52, 56, 61]]
    for b in rng_bars(B0, D0):
        s.play('music', pad, prog[b % 4], b * 4, 4, 0.75, 0.2, rev=0.4)
        s.play('lead', vo2, prog[b % 4][-1] + 12, b * 4 + 2.5, 0.4, 0.8, 0.1, 0.25, rev=0.5, dly=0.4)
    s.sweep('music', B0, D0, 400, 12000, curve=1.3)
    s.sweep('bass', M0, M0 + 4, 300, 18000, curve=1.5)
    s.fx_transitions(1.1, roll=snare(230, 0.09, 1.0, 5500))
    return dict(duck_depth=0.65, duck_rel=0.45, rev_ir=reverb_ir(1.8, 0.015, 6000), rev_gain=0.28, dly_beats=0.75,
                dly_fb=0.35)


TRACKS = [
    dict(file='01-low-tide-hours.mp3', title='Low Tide Hours', genre='Deep House', bpm=122, camelot='8A', key='Am',
         fn=t_deep, hue=(32, 120, 150)),
    dict(file='02-concrete-shuffle.mp3', title='Concrete Shuffle', genre='Tech House', bpm=126, camelot='9A',
         key='Em', fn=t_tech, hue=(200, 120, 60)),
    dict(file='03-saturday-light.mp3', title='Saturday Light', genre='Piano House', bpm=124, camelot='5B', key='Eb',
         fn=t_piano, hue=(230, 180, 70)),
    dict(file='04-northern-lines.mp3', title='Northern Lines', genre='Progressive House', bpm=128, camelot='2A',
         key='Ebm', fn=t_prog, hue=(90, 110, 220)),
    dict(file='05-iron-lattice.mp3', title='Iron Lattice', genre='Techno', bpm=132, camelot='7A', key='Dm',
         fn=t_techno, hue=(200, 200, 205)),
    dict(file='06-velvet-avenue.mp3', title='Velvet Avenue', genre='Nu-Disco', bpm=118, camelot='10B', key='D',
         fn=t_disco, hue=(220, 80, 140), main_bars=8),
    dict(file='07-red-earth-ritual.mp3', title='Red Earth Ritual', genre='Afro House', bpm=120, camelot='4A',
         key='Fm', fn=t_afro, hue=(205, 85, 45)),
    dict(file='08-wire-pressure.mp3', title='Wire Pressure', genre='Bass House', bpm=127, camelot='11A', key='F#m',
         fn=t_bass, hue=(120, 220, 90)),
]


# ----------------------------------------------------------------------------- cover art

def write_png(path, img):
    h, w, _ = img.shape
    raw = b''.join(b'\x00' + img[y].tobytes() for y in range(h))

    def chunk(tag, data):
        c = struct.pack('>I', len(data)) + tag + data
        return c + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)

    with open(path, 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n')
        f.write(chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)))
        f.write(chunk(b'IDAT', zlib.compress(raw, 9)))
        f.write(chunk(b'IEND', b''))


def cover(i, hue, path, size=500):
    """Geometric cover: dark ground, one accent colour, a different motif per track."""
    rng = np.random.default_rng(100 + i)
    y, x = np.mgrid[0:size, 0:size].astype(float) / size
    acc = np.array(hue, float) / 255
    bg = np.array([0.07, 0.07, 0.08]) + 0.05 * acc
    cx, cy = 0.5, 0.5
    r = np.hypot(x - cx, y - cy)
    ang = np.arctan2(y - cy, x - cx)
    aa = 1.5 / size

    def band(d, w):  # anti-aliased line of half-width w around distance-field zero
        return np.clip((w - np.abs(d)) / aa + 0.5, 0, 1)

    def fill(d):
        return np.clip(-d / aa + 0.5, 0, 1)

    m = i % 8
    if m == 0:    # concentric ripples, low tide
        a = band(np.sin(r * 2 * np.pi * 9) * 0.02, 0.006) * (r < 0.42)
    elif m == 1:  # shuffled grid of squares
        g = 8
        gx, gy = np.floor(x * g), np.floor(y * g)
        on = (rng.random((g, g)) > 0.55)[gy.astype(int), gx.astype(int)]
        fx, fy = x * g % 1, y * g % 1
        a = on * fill(np.maximum(np.abs(fx - 0.5), np.abs(fy - 0.5)) - 0.33)
    elif m == 2:  # sunrise: disc with horizontal cuts
        a = fill(r - 0.3) * (np.sin(y * 2 * np.pi * 14) > -0.2 + 1.2 * (y - 0.2))
    elif m == 3:  # northern lines: diagonal stripes
        a = band(np.sin((x + y) * 2 * np.pi * 7) * 0.03, 0.009) * fill(np.abs(x - 0.5) - 0.38) * fill(
            np.abs(y - 0.5) - 0.38)
    elif m == 4:  # lattice
        d = np.minimum(np.abs((x * 10) % 1 - 0.5), np.abs((y * 10) % 1 - 0.5)) / 10
        dd = np.minimum(np.abs(((x + y) * 7) % 1 - 0.5), np.abs(((x - y) * 7) % 1 - 0.5)) / 7
        a = np.maximum(band(d - 0.05, 0.002), 0.6 * band(dd - 0.07, 0.002)) * (r < 0.45)
    elif m == 5:  # disco: radial rays + ring
        a = np.maximum((np.sin(ang * 24) > 0.3) * (r > 0.18) * (r < 0.44), band(r - 0.12, 0.012))
    elif m == 6:  # earth: stacked arcs
        a = np.zeros_like(x)
        for k in range(6):
            a = np.maximum(a, band(np.hypot(x - 0.5, y - 1.05) - (0.25 + 0.09 * k), 0.018) * (y < 0.92))
    else:         # wire: sine waves
        a = np.zeros_like(x)
        for k in range(7):
            a = np.maximum(a, band(y - (0.2 + 0.1 * k) - 0.05 * np.sin(x * 2 * np.pi * (2 + k * 0.5) + k), 0.004))
    shade = 0.75 + 0.25 * (1 - y)
    img = bg[None, None, :] * (1 - a[..., None]) + (acc * shade[..., None]) * a[..., None]
    # thin frame and a soft vignette keep it from looking computer-flat (no grain: it bloats the PNG)
    frame = np.maximum(band(np.maximum(np.abs(x - 0.5), np.abs(y - 0.5)) - 0.47, 0.0015), 0)
    img = img * (1 - 0.6 * frame[..., None]) + 0.6 * frame[..., None] * np.array([0.85, 0.83, 0.8])
    img *= (1.0 - 0.35 * np.clip(r - 0.3, 0, 1) ** 1.5)[..., None]
    write_png(path, (np.clip(img, 0, 1) * 255 + 0.5).astype(np.uint8))


# ----------------------------------------------------------------------------- render / encode

# Target level of each dry bus relative to the kick (dB, active-section RMS). Tracks can offset them.
BALANCE = dict(kick=0.0, bass=-3.5, music=-7.0, lead=-9.5, drums=-8.5, fx=-13.0)


def decode(path):
    p = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-f', 'f32le', '-ac', '2', '-'], capture_output=True,
                       check=True)
    return np.frombuffer(p.stdout, np.float32).reshape(-1, 2).T.astype(np.float64)


def render(i):
    global R
    spec = TRACKS[i]
    R = np.random.default_rng(1000 + i)
    t0 = time.time()
    bpm = spec['bpm']
    main_bars = spec.get('main_bars', 16)
    bars = 32 + main_bars + 16 + 16 + 32
    # pass 1 measures each dry bus, pass 2 renders with balance gains (sends follow their bus)
    s = Song(bpm, bars, main_bars)
    mixargs = spec['fn'](s)
    level = {n: gated_rms_db(B) for n, B in s.buses.items() if n in BALANCE}
    del s
    bal = dict(BALANCE, **mixargs.pop('balance', {}))
    R = np.random.default_rng(1000 + i)
    s = Song(bpm, bars, main_bars)
    s.gain = {n: db(bal[n] + level['kick'] - lv) for n, lv in level.items() if n != 'kick'}
    spec['fn'](s)
    mix = s.mix(**mixargs)
    del s
    out = master(mix, ceiling=-1.6)
    dur = out.shape[1] / SR
    os.makedirs(OUT_DIR, exist_ok=True)
    dst = os.path.join(OUT_DIR, spec['file'])
    with tempfile.TemporaryDirectory() as td:
        cov = os.path.join(td, 'cover.png')
        cover(i, spec['hue'], cov)
        cmd = ['ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', 'pipe:0', '-i', cov,
               '-map', '0:a', '-map', '1:v', '-c:a', 'libmp3lame', '-b:a', BITRATE, '-c:v', 'png',
               '-id3v2_version', '3', '-write_id3v1', '1',
               '-metadata:s:v', 'title=Album cover', '-metadata:s:v', 'comment=Cover (front)',
               '-metadata', f"title={spec['title']}", '-metadata', f'artist={ARTIST}',
               '-metadata', f'album_artist={ARTIST}', '-metadata', f'album={ALBUM}',
               '-metadata', f"genre={spec['genre']}", '-metadata', f'TBPM={bpm}',
               '-metadata', f"TKEY={spec['key']}", '-metadata', f'comment={COMMENT}',
               '-metadata', 'date=2026', '-metadata', f'track={i + 1}/{len(TRACKS)}', dst]
        # MP3 quantisation overshoots on transients: decode, measure the true peak, trim and re-encode if needed
        for _ in range(4):
            p = subprocess.run(cmd, input=np.ascontiguousarray(out.T).tobytes(), capture_output=True)
            if p.returncode:
                raise RuntimeError(p.stderr.decode())
            tp = 20 * np.log10(true_peak(decode(dst)).max())
            if tp <= MAX_TRUE_PEAK:
                break
            out *= db(MAX_TRUE_PEAK - tp - 0.1)
    print(f"[{i + 1}] {spec['title']}: {dur:.1f}s rendered in {time.time() - t0:.1f}s", flush=True)
    return dict(file=spec['file'], title=spec['title'], artist=ARTIST, genre=spec['genre'], bpm=bpm,
                key=spec['camelot'], duration=round(dur, 2))


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('tracks', nargs='*', type=int, help='1-based track numbers (default: all)')
    ap.add_argument('--jobs', type=int, default=2)
    args = ap.parse_args()
    idx = [t - 1 for t in args.tracks] or list(range(len(TRACKS)))
    if args.jobs > 1 and len(idx) > 1:
        from multiprocessing import Pool
        with Pool(min(args.jobs, len(idx))) as pool:
            entries = pool.map(render, idx, chunksize=1)
    else:
        entries = [render(i) for i in idx]
    # keep entries of tracks not re-rendered this run, in track order
    path = os.path.join(OUT_DIR, 'index.json')
    old = {}
    if os.path.exists(path):
        with open(path) as f:
            old = {e['file']: e for e in json.load(f)}
    old.update({e['file']: e for e in entries})
    ordered = [old[t['file']] for t in TRACKS if t['file'] in old]
    with open(path, 'w') as f:
        json.dump(ordered, f, indent=2)
        f.write('\n')


if __name__ == '__main__':
    sys.exit(main())
