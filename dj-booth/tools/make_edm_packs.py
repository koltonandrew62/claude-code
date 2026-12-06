#!/usr/bin/env python3
"""Afterhours EDM pad sample-pack generator.

Renders 3 original sample packs for the 8x6 EDM pad (Launchpad-style grid) into
audio/edm/<pack>/*.mp3 plus audio/edm/index.json (schema: see the round-2 build contract).
Python 3 + numpy only; ffmpeg/libmp3lame for encoding. DSP primitives (band-limited
oscillators, frequency-domain filters, drums, reverb IR, tempo delay, true-peak limiter)
are reused from tools/make_demo_tracks.py.

    python3 tools/make_edm_packs.py                 # all packs, 2 worker processes
    python3 tools/make_edm_packs.py --packs mainstage --jobs 1
    python3 tools/make_edm_packs.py --verify-only   # re-run checks on what is on disk

Loops: every loop is an exact whole number of bars at the pack tempo (sample-exact,
so 128 BPM packs only use even bar counts), starts on the downbeat and loops
seamlessly: each loop is rendered linear-time-invariant into a long buffer (events +
reverb/delay tails) which is then folded modulo the loop length, i.e. exactly the
steady-state signal of the loop repeating forever. Non-linear stages (sidechain gain,
saturation, limiter) run on the folded loop (memoryless or on a 3x tiled copy), so the
wrap point is as continuous as any other point. All tonal parts share one 4-bar chord
progression per pack (2-bar loops sit on tonic-safe notes) so any combination is in key.
Levels: each file is normalised to a loudness target (K-weighted, LUFS-like) with a
true-peak ceiling <= -1 dBTP measured on the decoded MP3; the index "gain" field is the
mix trim (dB) the pad applies so that combinations are balanced.
"""
import argparse
import json
import os
import subprocess
import sys
import time

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import make_demo_tracks as D  # noqa: E402

SR = D.SR
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.environ.get('EDM_OUT') or os.path.join(ROOT, 'audio', 'edm')
BITRATE = '128k'
TP_MAX = -1.0          # dBTP on the decoded MP3
CEIL = -1.6            # limiter ceiling before encoding
secs, hz, dbg = D.secs, D.hz, D.db

COLS = [
    ('Drums', '#ff4d4d'), ('Perc & Fills', '#ff9f1c'), ('Bass', '#ffd60a'), ('Chords', '#2ee66b'),
    ('Lead / Arp', '#18d4ff'), ('Vocal Chops', '#b86bff'), ('FX', '#3d7bff'), ('Drops', '#ff3fa4'),
]
# file loudness target (LUFS-ish) and mix trim (dB) per column
TARGET = [-12.0, -15.0, -13.0, -14.0, -14.0, -14.0, -14.0, -11.0]
# max limiter gain reduction (dB) per column: keeps drums punchy, the gain field makes up the rest
MAX_GR = [3.0, 4.0, 3.0, 3.0, 3.0, 3.0, 4.0, 4.5]
TRIM = [0.0, -5.0, -3.0, -5.0, -6.0, -6.0, -4.0, 0.0]

MINOR = [0, 2, 3, 5, 7, 8, 10]

PACKS = [
    dict(id='mainstage', name='Mainstage', genre='Big Room / Electro House', bpm=128, key='4A', tonic=41,  # F
         prog=[(41, 'm'), (37, 'M'), (44, 'M'), (39, 'M')],  # Fm Db Ab Eb
         style='bigroom', seed=11),
    dict(id='future-house', name='Future House', genre='Future House', bpm=126, key='8A', tonic=45,  # A
         prog=[(45, 'm'), (41, 'M'), (43, 'M'), (40, 'm')],  # Am F G Em
         style='future', seed=22),
    dict(id='melodic-bass', name='Melodic Bass', genre='Future Bass (half-time)', bpm=150, key='12A', tonic=37,  # C#
         prog=[(37, 'm'), (45, 'M'), (40, 'M'), (47, 'M')],  # C#m A E B
         style='melodic', seed=33),
]


# ----------------------------------------------------------------------------- helpers

def triad(root, q):
    return [root, root + (3 if q == 'm' else 4), root + 7]


def voicing(root, q, center=64, n=4):
    """Close voicing of the triad around `center`, plus root doubled an octave below the lowest note."""
    pcs = triad(root, q)
    notes = []
    for p in pcs:
        m = p + 12 * round((center - p) / 12)
        notes.append(m)
    notes = sorted(notes)
    if n >= 4:
        notes = notes + [notes[0] + 12]
    return notes


def scale_note(tonic, degree, octave=0):
    o, d = divmod(degree, 7)
    return tonic + MINOR[d] + 12 * (o + octave)


def cfilt(x, H):
    """Circular (periodic) zero-phase filter for loops."""
    n = x.shape[-1]
    X = np.fft.rfft(x, axis=-1)
    X *= H(np.fft.rfftfreq(n, 1.0 / SR))
    return np.fft.irfft(X, n, axis=-1)


def pan2(sig, pan=0.0):
    if sig.ndim == 2:
        return sig
    l, r = D.panlaw(pan)
    return np.stack([sig * l, sig * r])


def kweight(x):
    # ~BS.1770 K-weighting: RLB 2nd-order high-pass at 38 Hz + ~+4 dB high shelf
    return D.ffilt(x, lambda f: D.mag_hp(f, 38, 0.5, 1) * D.mag_shelf(f, 1600, 4.0, True))


def loudness(x, gated=False):
    y = kweight(x)
    if not gated:
        ms = (y ** 2).mean(axis=1).sum()
        return -0.691 + 10 * np.log10(ms + 1e-12)
    blk, hop = secs(0.4), secs(0.1)
    nb = max(1, (y.shape[1] - blk) // hop + 1)
    vals = np.array([(y[:, i * hop:i * hop + blk] ** 2).mean(axis=1).sum() for i in range(nb)])
    lk = -0.691 + 10 * np.log10(vals + 1e-12)
    m = lk > -70
    if not m.any():
        return -70.0
    rel = -0.691 + 10 * np.log10(vals[m].mean()) - 10
    m &= lk > rel
    return -0.691 + 10 * np.log10(vals[m].mean() + 1e-12)


# ----------------------------------------------------------------------------- loop canvas

class Canvas:
    """Unfolded render buffer for one cell. Events are placed on a strict tempo grid."""

    def __init__(self, pack, bars, tail=5.0):
        self.p = pack
        self.bpm = pack['bpm']
        self.bars = bars
        self.spb = 60.0 * SR / self.bpm
        Lf = bars * 4 * self.spb
        self.L = int(round(Lf))
        assert abs(Lf - self.L) < 1e-6, f'{bars} bars at {self.bpm} BPM is not sample-exact'
        self.N = self.L + secs(tail)
        self.dry = np.zeros((2, self.N))
        self.send_rev = np.zeros(self.N)
        self.send_dly = np.zeros(self.N)

    def pos(self, beat):
        return int(round(beat * self.spb))

    def add(self, sig, beat, gain=1.0, pan=0.0, rev=0.0, dly=0.0, at=None):
        s = pan2(np.asarray(sig, float), pan) * gain
        i = self.pos(beat) if at is None else at
        n = min(s.shape[1], self.N - i)
        if n <= 0:
            return
        self.dry[:, i:i + n] += s[:, :n]
        if rev:
            self.send_rev[i:i + n] += rev * s[:, :n].mean(axis=0)
        if dly:
            self.send_dly[i:i + n] += dly * s[:, :n].mean(axis=0)

    def render(self, rev_ir=None, dly_beats=0.75, dly_fb=0.4):
        out = self.dry.copy()
        if rev_ir is not None and np.any(self.send_rev):
            for c in range(2):
                out[c] += D.convolve_long(self.send_rev, rev_ir[c])
        if np.any(self.send_dly):
            out += D.tempo_delay(np.stack([self.send_dly, self.send_dly]), dly_beats * self.spb / SR, fb=dly_fb)
        return out

    def fold(self, x):
        L = self.L
        y = np.zeros((2, L))
        for k in range(0, x.shape[1], L):
            seg = x[:, k:k + L]
            y[:, :seg.shape[1]] += seg
        return y


def duck(L, hits, spb, depth=0.75, rel=0.22):
    """Periodic sidechain gain for a loop of L samples; hits are beat positions."""
    t = np.arange(L)
    g = np.ones(L)
    rel_s = rel * spb
    for h in hits:
        p = int(round(h * spb))
        d = (t - p) % L
        shape = depth * np.exp(-(d / rel_s) ** 2 * 2.2)
        # 3 ms fall before the hit for a click-free duck
        pre = (L - d) < secs(0.003)
        shape = np.where(pre, depth * (1 - (L - d) / secs(0.003)), shape)
        g = np.minimum(g, 1 - shape)
    return g


# ----------------------------------------------------------------------------- instruments

_cache = {}


def cached(key, fn):
    if key not in _cache:
        _cache[key] = fn()
    return _cache[key]


def supersaw(notes, dur, voices=7, detune=22, cut=7000, a=0.01, r=0.25, width=1.0, hp=180, seed=0):
    n = secs(dur + r)
    t = np.arange(n) / SR
    rng = np.random.default_rng(seed + int(sum(notes)) * 7)
    out = np.zeros((2, n))
    for m in notes:
        f = float(hz(m))
        for v in range(voices):
            off = detune * ((v / (voices - 1)) * 2 - 1) if voices > 1 else 0.0
            off += rng.normal(0, 1.5)
            s = D.saw(f * 2 ** (off / 1200), n, rng.random())
            if v == voices // 2:
                out += s * 0.7
            else:
                pan = ((v % 2) * 2 - 1) * width * (0.4 + 0.6 * abs(off) / detune)
                l, rr = D.panlaw(pan)
                out[0] += s * l * 0.5
                out[1] += s * rr * 0.5
    out /= (voices * len(notes)) ** 0.5
    out = D.ffilt(out, lambda fr: D.mag_lp(fr, cut, 0.7, 2) * D.mag_hp(fr, hp, 0.7))
    env = np.minimum(t / a, 1) * np.where(t < dur, 1.0, np.exp(-(t - dur) / (r / 5)))
    return D.fade_edges(out * env, 0.0005, 0.005)


def pluck(m, dur=0.35, decay=0.28, bright=1.0, harm=1.0, seed=0, stereo=0.6):
    """Additive pluck: harmonic k decays faster -> natural filter-envelope sound. Stereo detuned pair."""
    f = float(hz(m))
    n = secs(dur + decay * 3)
    t = np.arange(n) / SR
    K = int(min(48, 15000 / f))
    k = np.arange(1, K + 1)
    rng = np.random.default_rng(seed + m)
    amp = (1.0 / k ** (1.15 / harm)) * (bright ** 0.5)
    tau = decay / (1 + 0.18 * (k - 1) / bright)
    out = np.zeros((2, n))
    for c, dc in ((0, -7), (1, 7)):
        ph = rng.random(K) * 6.28
        fk = k * f * 2 ** (dc * stereo / 1200)
        out[c] = (amp[None, :] * np.exp(-t[:, None] / tau[None, :]) *
                  np.sin(2 * np.pi * t[:, None] * fk[None, :] + ph[None, :])).sum(axis=1)
    gate = np.where(t < dur, 1.0, np.exp(-(t - dur) / 0.04))
    out *= gate * np.minimum(t / 0.0015, 1)
    return out / (np.abs(out).max() + 1e-9)


def bell(m, dur=0.6, ratio=3.5, index=2.5, decay=0.8):
    f = float(hz(m))
    n = secs(dur + decay * 2)
    t = np.arange(n) / SR
    env = np.exp(-t / decay)
    mod = np.sin(2 * np.pi * f * ratio * t) * index * np.exp(-t / (decay * 0.4))
    y = np.sin(2 * np.pi * f * t + mod) * env
    y += 0.3 * np.sin(2 * np.pi * f * 2 * t + 0.5 * mod) * np.exp(-t / (decay * 0.5))
    y *= np.minimum(t / 0.001, 1)
    y = y / (np.abs(y).max() + 1e-9)
    return np.stack([y, np.roll(y, secs(0.0007))])


def sub(m, dur, r=0.03):
    f = float(hz(m))
    n = secs(dur + r)
    t = np.arange(n) / SR
    y = np.sin(2 * np.pi * f * t) + 0.08 * np.sin(4 * np.pi * f * t)
    env = np.minimum(t / 0.004, 1) * np.where(t < dur, 1.0, np.exp(-(t - dur) / (r / 5)))
    return y * env


def sawbass(m, dur, cut=900, env_amt=3.0, fdec=0.08, det=10, drive=1.8, sub_amt=0.7, reese=False, seed=0):
    """Saw bass. Filter envelope approximated with a static LP + a brighter decaying layer (vectorised)."""
    f = float(hz(m))
    n = secs(dur + 0.03)
    t = np.arange(n) / SR
    rng = np.random.default_rng(seed + m)
    osc = D.saw(f * 2 ** (-det / 1200), n, rng.random()) + D.saw(f * 2 ** (det / 1200), n, rng.random())
    if reese:
        osc += 0.7 * D.saw(f * 2 ** (det * 2.7 / 1200), n, rng.random())
    dark = D.ffilt(osc, lambda fr: D.mag_lp(fr, cut, 0.9, 2))
    brt = D.ffilt(osc, lambda fr: D.mag_lp(fr, cut * (1 + env_amt), 0.9, 2))
    y = dark + (brt - dark) * np.exp(-t / fdec)
    y = D.ffilt(y, lambda fr: D.mag_hp(fr, 70, 0.7))  # leave the low end to the sub
    y = np.tanh(drive * y) / np.tanh(drive)
    sb = np.zeros(n)
    s0 = sub(m, dur, 0.02)[:n]
    sb[:len(s0)] = s0
    y = y * 0.6 + sub_amt * sb
    env = np.minimum(t / 0.003, 1) * np.where(t < dur, 1.0, np.exp(-(t - dur) / 0.006))
    return y * env


FORM = {
    'a': ((800, 6, 1.0), (1150, 8, 0.55), (2900, 10, 0.3)),
    'o': ((450, 6, 1.0), (800, 8, 0.45), (2830, 12, 0.12)),
    'e': ((400, 6, 1.0), (2100, 10, 0.4), (2800, 12, 0.3)),
    'i': ((300, 6, 1.0), (2300, 10, 0.35), (3000, 12, 0.3)),
    'u': ((330, 6, 1.0), (700, 8, 0.3), (2500, 12, 0.08)),
}


def vox(m, dur, vowels=('a',), glide=0.0, vib=20, seed=0, breath=0.06, a=0.012, r=0.08):
    """Formant voice: glottal-ish saw/pulse source through vowel formants, vowel morph over time,
    optional pitch glide (semitones over the note). No real voices."""
    n = secs(dur + r)
    t = np.arange(n) / SR
    rng = np.random.default_rng(seed + m)
    f0 = float(hz(m)) * 2 ** (glide * np.minimum(t / max(dur, 1e-3), 1) / 12)
    v = 2 ** (vib / 1200 * np.sin(2 * np.pi * 5.5 * t) * np.minimum(t / 0.25, 1))
    src = D.saw(f0 * v, n, rng.random()) + 0.5 * D.pulse(f0 * v * 1.003, n, rng.random(), 0.15)
    src += breath * rng.standard_normal(n)
    outs = []
    for vw in vowels:
        fm = FORM[vw]
        outs.append(D.ffilt(src, lambda fr: sum(g * D.mag_bp(fr, fc, q) for fc, q, g in fm) * D.mag_hp(fr, 160)))
    if len(outs) == 1:
        y = outs[0]
    else:
        u = np.minimum(t / max(dur, 1e-3), 1) * (len(outs) - 1)
        y = np.zeros(n)
        for i, o in enumerate(outs):
            y += o * np.clip(1 - np.abs(u - i), 0, 1)
    env = np.minimum(t / a, 1) * np.where(t < dur, 1.0, np.exp(-(t - dur) / (r / 5)))
    y = y * env
    y /= np.abs(y).max() + 1e-9
    return np.stack([y, np.roll(y, secs(0.0004))])


def bigkick(style):
    if style == 'bigroom':
        k = D.kick(f_end=46, f_start=220, pdec=0.03, adec=0.28, hold=0.03, click=0.55, drive=3.2, length=0.5)
    elif style == 'future':
        k = D.kick(f_end=52, f_start=200, pdec=0.025, adec=0.2, hold=0.02, click=0.5, drive=2.2, length=0.4)
    else:
        k = D.kick(f_end=48, f_start=240, pdec=0.035, adec=0.35, hold=0.04, click=0.6, drive=2.6, length=0.6)
    return k


def snare_layer(style):
    c = D.clap(tone=1250 if style != 'future' else 1500, decay=0.18)
    s = D.snare(tone=200, decay=0.14, snap=0.9)
    n = max(len(c), len(s))
    y = np.zeros(n)
    y[:len(c)] += 0.8 * c
    y[:len(s)] += (0.55 if style == 'melodic' else 0.35) * s
    return y / np.abs(y).max()


# ----------------------------------------------------------------------------- parts (write into a Canvas)

def part_drums(cv, kind, g=1.0):
    p, st = cv.p, cv.p['style']
    K = cached(('kick', p['id']), lambda: bigkick(st))
    S = cached(('snr', p['id']), lambda: snare_layer(st))
    CH = cached(('ch', p['id']), lambda: D.hat(decay=0.03, tone=9000))
    OH = cached(('oh', p['id']), lambda: D.hat(decay=0.16, tone=7500, metal=0.55))
    RD = cached(('ride', p['id']), lambda: D.ride(0.7))
    beats = cv.bars * 4
    half = st == 'melodic'
    for b in range(beats):
        bar_beat = b % 4
        if kind in ('kick', 'kickclap', 'full', 'ride', 'groove', 'drop'):
            if half:
                if bar_beat == 0 or (kind in ('groove', 'full', 'drop') and bar_beat == 2 and b % 8 >= 4):
                    cv.add(K, b, 1.0 * g)
                if kind in ('groove',) and bar_beat == 1:
                    cv.add(K, b + 0.75, 0.7 * g)
                if kind in ('full', 'drop') and bar_beat == 3 and (b // 4) % 2 == 1:
                    cv.add(K, b + 0.5, 0.8 * g)
            else:
                cv.add(K, b, 1.0 * g)
                if kind == 'groove' and bar_beat == 3 and (b // 4) % 2 == 1:
                    cv.add(K, b + 0.75, 0.65 * g)
        if kind == 'roll':
            cv.add(K, b, 1.0 * g)
            cv.add(K, b + 0.5, 0.75 * g)
        if kind in ('kickclap', 'full', 'ride', 'groove', 'drop'):
            if (half and bar_beat == 2) or (not half and bar_beat in (1, 3)):
                cv.add(S, b, 0.95 * g, rev=0.25)
        if kind in ('full', 'groove', 'drop', 'ride'):
            # off-beat open hats (four-on-floor) / 8ths (half-time)
            if not half:
                cv.add(OH, b + 0.5, 0.55 * g, pan=0.1)
            for s in range(4):
                if half or s != 2:
                    vel = (0.36 if s % 2 else 0.22) * (1.25 if half and s % 2 == 0 else 1)
                    swing = 0.04 if (st == 'future' and s % 2) else 0.0
                    cv.add(CH, b + s / 4 + swing, vel * g, pan=-0.25 + 0.5 * (s % 2))
        if kind == 'ride':
            cv.add(RD, b, 0.35 * g, pan=0.3)
            cv.add(RD, b + 0.5, 0.25 * g, pan=0.3)
    if half and kind in ('full', 'drop', 'groove'):
        for b in range(0, beats, 8):
            cv.add(D.hat(decay=0.02, tone=9500), b + 7.25, 0.2 * g)
            cv.add(D.hat(decay=0.02, tone=9500), b + 7.375, 0.25 * g)


def part_perc(cv, kind, g=1.0):
    p = cv.p
    beats = cv.bars * 4
    if kind == 'top':
        SH = cached(('sh', p['id']), lambda: D.shaker())
        TB = cached(('tb', p['id']), lambda: D.tamb())
        CH = cached(('ch2', p['id']), lambda: D.hat(decay=0.025, tone=10000))
        for s in range(beats * 4):
            b = s / 4
            cv.add(SH, b, (0.5 if s % 2 else 0.3), pan=0.35)
            if s % 4 == 2:
                cv.add(TB, b, 0.5, pan=-0.3)
            if s % 8 in (3, 6):
                cv.add(CH, b, 0.4, pan=-0.5)
    elif kind == 'perc':
        R1 = cached(('rim', p['id']), lambda: D.rim())
        C1 = cached(('cg1', p['id']), lambda: D.conga(330))
        C2 = cached(('cg2', p['id']), lambda: D.conga(220))
        WB = cached(('wb', p['id']), lambda: D.woodblock(1300))
        pat = [(0.75, R1, 0.5, 0.4), (1.5, C1, 0.7, -0.4), (2.25, C2, 0.6, 0.3), (2.75, R1, 0.4, 0.4),
               (3.5, WB, 0.35, -0.2), (3.75, C1, 0.5, -0.4)]
        for bar in range(cv.bars):
            for off, s, v, pn in pat:
                cv.add(s, bar * 4 + off, v, pan=pn, rev=0.15)
    elif kind == 'claps':
        S = cached(('clp', p['id']), lambda: D.clap(tone=1600, decay=0.12, room=0.4))
        for bar in range(cv.bars):
            for off, v in ((1, 0.8), (3, 0.8), (3.75, 0.45)):
                cv.add(S, bar * 4 + off, v, rev=0.35)


def chord_at(cv, bar):
    return cv.p['prog'][bar % 4]


def part_bass(cv, kind, g=1.0, seed=0):
    p, st = cv.p, cv.p['style']
    spb_s = cv.spb / SR
    tonic = p['tonic'] - 12 if p['tonic'] - 12 >= 28 else p['tonic']  # bass octave
    for bar in range(cv.bars):
        root, q = chord_at(cv, bar) if cv.bars >= 4 else (p['tonic'], 'm')
        r = root - 12 if root - 12 >= 28 else root
        b0 = bar * 4
        if kind == 'sub':
            cv.add(sub(r, 4 * spb_s - 0.02), b0, 0.9 * g)
        elif kind == 'rolling':   # off-beat 8ths + 16th pickups (big room / house)
            nt = cached(('rb', r, p['id']), lambda: sawbass(r, spb_s * 0.42, cut=700, env_amt=4, seed=seed))
            for b in range(4):
                cv.add(nt, b0 + b + 0.5, 0.9 * g)
                cv.add(nt, b0 + b + 0.75, 0.55 * g)
        elif kind == 'reese':
            nt = cached(('rs', r, p['id']), lambda: sawbass(r, 4 * spb_s - 0.03, cut=420, env_amt=1.5, fdec=0.3,
                                                            det=14, drive=2.4, reese=True, seed=seed))
            cv.add(nt, b0, 0.85 * g)
        elif kind == 'octave':
            lo = cached(('ol', r, p['id']), lambda: sawbass(r, spb_s * 0.22, cut=1100, env_amt=3, seed=seed))
            hi = cached(('oh', r, p['id']), lambda: sawbass(r + 12, spb_s * 0.22, cut=1400, env_amt=3,
                                                            sub_amt=0.3, seed=seed))
            for s in range(16):
                if s % 4 == 0:
                    continue
                cv.add(hi if s % 2 else lo, b0 + s / 4, 0.8 * g)
        elif kind == 'wobble':
            nt = cached(('wb', r, p['id']), lambda: wobble(r, 4 * spb_s - 0.03, cv.spb, seed))
            cv.add(nt, b0, 0.85 * g)
        elif kind == 'stabs':
            nt = cached(('st', r, p['id']), lambda: sawbass(r, spb_s * 0.3, cut=1500, env_amt=5, fdec=0.05,
                                                            drive=3.0, seed=seed))
            for off in (0, 0.75, 1.5, 2.5, 3.0):
                cv.add(nt, b0 + off, 0.85 * g)
        elif kind == 'pedal':
            nt = cached(('pd', tonic, p['id']), lambda: sawbass(tonic, spb_s * 0.2, cut=800, env_amt=5, seed=seed))
            for s in range(16):
                if s % 4:
                    cv.add(nt, b0 + s / 4, (0.85 if s % 2 else 0.6) * g)


def wobble(m, dur, spb, seed):
    n = secs(dur + 0.03)
    x = sawbass(m, dur, cut=6000, env_amt=0, det=12, drive=2.5, sub_amt=0.0, reese=True, seed=seed)
    x = np.stack([x, x])
    beat_s = spb / SR
    D.tv_filter(x, 0, n, lambda u: 180 * 22 ** (0.5 + 0.5 * np.cos(2 * np.pi * u * (dur / (beat_s / 2)))),
                kind='lp', q=2.0, order=2)
    y = np.tanh(1.6 * x[0]) / np.tanh(1.6)
    sb = np.zeros(n)
    s0 = sub(m, dur, 0.02)[:n]
    sb[:len(s0)] = s0
    return y + 0.75 * sb


def part_chords(cv, kind, g=1.0, seed=0):
    p, st = cv.p, cv.p['style']
    spb_s = cv.spb / SR
    for bar in range(cv.bars):
        root, q = chord_at(cv, bar) if cv.bars >= 4 else (p['tonic'], 'm')
        notes = voicing(root + 24, q, center=64 if st != 'melodic' else 66)
        b0 = bar * 4
        if kind == 'supersaw':
            s = cached(('ss', tuple(notes), p['id']), lambda: supersaw(notes, 4 * spb_s - 0.05, cut=8000, r=0.3,
                                                                       seed=seed))
            cv.add(s, b0, 0.9 * g, rev=0.25)
        elif kind == 'stabs':
            s = cached(('cst', tuple(notes), p['id']), lambda: supersaw(notes, spb_s * 0.35, cut=5000, r=0.12,
                                                                        seed=seed))
            offs = (0.5, 1.5, 2.5, 3.5) if st != 'melodic' else (0, 0.75, 1.5, 2.5, 3.25)
            for off in offs:
                cv.add(s, b0 + off, 0.9 * g, rev=0.3, dly=0.2)
        elif kind == 'pad':
            s = cached(('pad', tuple(notes), p['id']), lambda: supersaw(notes, 4 * spb_s, voices=5, detune=12,
                                                                        cut=1800, a=0.35, r=0.6, seed=seed))
            cv.add(s, b0, 0.9 * g, rev=0.5)
        elif kind == 'piano':
            pn = cached(('pn', p['id']), lambda: D.Piano(decay=2.2))
            pv = [notes[0] - 12] + notes[:3]
            cv.add(pn.get(pv, 1.5 * spb_s, 0.8), b0, 0.9 * g, rev=0.3)
            cv.add(pn.get(notes[:3], 0.45 * spb_s, 0.6), b0 + 1.5, 0.6 * g, rev=0.3)
            cv.add(pn.get(notes[:3], 0.9 * spb_s, 0.65), b0 + 2.5, 0.7 * g, rev=0.3)
        elif kind == 'pluck':
            for off in (0, 0.75, 1.5, 2.25, 3.0, 3.5):
                for i, m in enumerate(notes[:3]):
                    s = cached(('pl', m, p['id']), lambda m=m: pluck(m, 0.2, 0.25, seed=seed))
                    cv.add(s, b0 + off, 0.5 * g, pan=(i - 1) * 0.4, rev=0.3, dly=0.25)
        elif kind == 'gated':   # future-bass style 16th chord gate
            s = cached(('gt', tuple(notes), p['id']), lambda: supersaw(notes, spb_s * 0.18, cut=6500, r=0.04,
                                                                       seed=seed))
            mask = [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 0]
            for s_i, on in enumerate(mask):
                if on:
                    cv.add(s, b0 + s_i / 4, 0.8 * g, rev=0.2)


def melody(p, kind):
    """Melody lines as (beat, scale degree, length beats) over a 4-bar phrase relative to the tonic."""
    if kind == 'hook':
        if p['style'] == 'bigroom':
            return [(0, 4, .5), (.75, 4, .5), (1.5, 3, .5), (2.25, 2, .5), (3, 0, .75),
                    (4, 5, .5), (4.75, 5, .5), (5.5, 4, .5), (6.25, 3, .5), (7, 2, .75),
                    (8, 2, .5), (8.75, 2, .5), (9.5, 3, .5), (10.25, 4, .5), (11, 7, .75),
                    (12, 6, .5), (12.75, 6, .5), (13.5, 4, .5), (14.25, 6, .5), (15, 4, .75)]
        if p['style'] == 'future':
            return [(0, 7, .25), (.5, 7, .25), (1, 9, .5), (1.75, 7, .25), (2.5, 6, .5), (3.25, 4, .5),
                    (4, 5, .25), (4.5, 5, .25), (5, 7, .5), (5.75, 5, .25), (6.5, 4, .5), (7.25, 2, .5),
                    (8, 6, .25), (8.5, 6, .25), (9, 7, .5), (9.75, 6, .25), (10.5, 4, .5), (11.25, 6, .5),
                    (12, 4, .25), (12.5, 4, .25), (13, 6, .5), (13.75, 4, .25), (14.5, 2, .5), (15.25, 4, .5)]
        return [(0, 7, 1.5), (1.5, 9, .5), (2, 7, 1), (3, 6, 1),
                (4, 5, 1.5), (5.5, 7, .5), (6, 5, 1), (7, 4, 1),
                (8, 4, 1.5), (9.5, 6, .5), (10, 4, 1), (11, 2, 1),
                (12, 6, 1.5), (13.5, 7, .5), (14, 8, 1), (15, 6, 1)]
    return []


def chord_tone_arp(cv, bar, octave=2, pattern=(0, 1, 2, 3, 2, 1, 0, 1)):
    root, q = chord_at(cv, bar) if cv.bars >= 4 else (cv.p['tonic'], 'm')
    tr = triad(root + 12 * octave, q)
    tones = tr + [tr[0] + 12, tr[1] + 12]
    return [tones[i] for i in pattern]


def part_lead(cv, kind, g=1.0, seed=0):
    p, st = cv.p, cv.p['style']
    spb_s = cv.spb / SR
    tonic = p['tonic']
    if kind == 'pluckarp':
        for bar in range(cv.bars):
            seq = chord_tone_arp(cv, bar, 2, (0, 2, 4, 3, 1, 2, 4, 2, 0, 2, 4, 3, 1, 2, 4, 3))
            for s, m in enumerate(seq):
                pl = cached(('pa', m, p['id']), lambda m=m: pluck(m, 0.12, 0.2, bright=1.3, seed=seed))
                cv.add(pl, bar * 4 + s / 4, (0.6 if s % 2 else 0.85) * g, pan=0.25 * np.sin(s), rev=0.2, dly=0.3)
    elif kind == 'hook':
        for beat, deg, ln in melody(p, 'hook'):
            m = scale_note(tonic, deg, 2)
            s = cached(('hk', m, ln, p['id']), lambda m=m, ln=ln: supersaw([m, m + 12] if st != 'melodic' else [m],
                                                                         ln * spb_s * 0.95, voices=5, detune=14,
                                                                         cut=9000, a=0.004, r=0.12, seed=seed))
            cv.add(s, beat, 0.8 * g, rev=0.3, dly=0.25)
    elif kind == 'bell':
        for beat, deg, ln in melody(p, 'hook')[::2] if st != 'melodic' else melody(p, 'hook'):
            m = scale_note(tonic, deg, 3)
            s = cached(('bl', m, p['id']), lambda m=m: bell(m, 0.4, decay=0.6))
            cv.add(s, beat, 0.7 * g, rev=0.35, dly=0.35)
    elif kind == 'arpup':
        for bar in range(cv.bars):
            seq = chord_tone_arp(cv, bar, 1, (0, 1, 2, 3, 4, 3, 2, 1))
            for s, m in enumerate(seq):
                nt = cached(('au', m, p['id']), lambda m=m: supersaw([m], spb_s * 0.4, voices=3, detune=8, cut=4500,
                                                                     a=0.002, r=0.06, seed=seed))
                cv.add(nt, bar * 4 + s / 2, 0.75 * g, pan=-0.3 + 0.6 * (s % 2), rev=0.25, dly=0.2)
    elif kind == 'riff':   # tonic-safe pluck riff (works over the whole progression)
        degs = [0, 0, 2, 0, 4, 0, 2, 7, 0, 0, 2, 0, 4, 2, 0, 9]
        for bar in range(cv.bars):
            for s, dg in enumerate(degs):
                if s in (1, 9):
                    continue
                m = tonic + 24 + {0: 0, 2: 3, 4: 7, 7: 12, 9: 15}[dg]
                pl = cached(('rf', m, p['id']), lambda m=m: pluck(m, 0.1, 0.16, bright=1.6, harm=1.3, seed=seed))
                cv.add(pl, bar * 4 + s / 4, 0.75 * g, rev=0.2, dly=0.3)
    elif kind == 'chip':
        for bar in range(cv.bars):
            for s in range(16):
                m = tonic + 36 + [0, 12, 3, 12, 7, 12, 3, 15][s % 8]
                nt = cached(('cp', m, p['id']), lambda m=m: chip(m, spb_s * 0.2))
                cv.add(nt, bar * 4 + s / 4, (0.5 if s % 2 else 0.7) * g, pan=0.3 * ((s % 4) - 1.5) / 1.5,
                       dly=0.25)


def chip(m, dur):
    n = secs(dur + 0.02)
    t = np.arange(n) / SR
    y = D.pulse(float(hz(m)), n, 0.0, 0.25)
    y = D.ffilt(y, lambda f: D.mag_lp(f, 6000, 0.7))
    return y * np.minimum(t / 0.002, 1) * np.where(t < dur, np.exp(-t / 0.15), 0.0)


def part_vocal(cv, kind, g=1.0, seed=0):
    p, st = cv.p, cv.p['style']
    spb_s = cv.spb / SR
    if kind in ('chopA', 'chopB', 'chopC'):
        vw = {'chopA': ('a', 'o', 'e', 'a'), 'chopB': ('o', 'u', 'a', 'e'), 'chopC': ('i', 'e', 'a', 'i')}[kind]
        rhythm = {'chopA': [(0, .5), (.75, .25), (1.5, .5), (2.5, .25), (3, .75)],
                  'chopB': [(0, .25), (.5, .25), (.75, .25), (1.5, .25), (2, .25), (2.75, .5), (3.5, .25)],
                  'chopC': [(0, 1.0), (1.5, .25), (2, .5), (2.75, .25), (3.25, .5)]}[kind]
        octv = {'chopA': 2, 'chopB': 2, 'chopC': 3}[kind]
        for bar in range(cv.bars):
            root, q = chord_at(cv, bar)
            tr = triad(root + 12 * octv, q)
            tones = [tr[2], tr[1], tr[0] + 12, tr[2], tr[1], tr[0]]
            for i, (off, ln) in enumerate(rhythm):
                m = tones[(i + bar) % len(tones)]
                while m > 81:
                    m -= 12
                v = vw[(i + bar) % len(vw)]
                s = cached(('vx', kind, m, v, ln, p['id']),
                           lambda m=m, v=v, ln=ln: vox(m, ln * spb_s * 0.9, (v,), vib=10, seed=seed, r=0.05))
                cv.add(s, bar * 4 + off, 0.75 * g, pan=0.2 * ((i % 3) - 1), rev=0.3, dly=0.3)
    elif kind == 'stutter':
        m = p['tonic'] + 24 + 7
        s = cached(('stt', m, p['id']), lambda: vox(m, spb_s * 0.2, ('a',), vib=0, seed=seed, r=0.02))
        s2 = cached(('stt2', m, p['id']), lambda: vox(m + 5, spb_s * 0.45, ('o', 'u'), vib=0, seed=seed, r=0.04))
        for bar in range(cv.bars):
            for st_i in (0, 0.25, 0.5, 0.75, 1.5, 2.0, 2.25):
                cv.add(s, bar * 4 + st_i, 0.7 * g, rev=0.2, dly=0.2)
            cv.add(s2, bar * 4 + 3, 0.7 * g, rev=0.3, dly=0.3)


# ----------------------------------------------------------------------------- one-shots

class OneShot:
    def __init__(self, pack, seconds):
        self.p = pack
        self.spb = 60.0 * SR / pack['bpm']
        self.N = secs(seconds)
        self.dry = np.zeros((2, self.N))
        self.send_rev = np.zeros(self.N)
        self.send_dly = np.zeros(self.N)
        self.bars = 0

    pos = Canvas.pos
    add = Canvas.add
    render = Canvas.render


def oneshot(pack, name, rev_ir):
    st = pack['style']
    spb = 60.0 / pack['bpm']
    bar = 4 * spb
    tonic = pack['tonic']
    if name == 'snareroll':
        o = OneShot(pack, 2 * bar + 1.5)
        S = snare_layer(st)
        hits = [i * 0.5 for i in range(4)] + [2 + i * 0.25 for i in range(8)] + [4 + i * 0.25 for i in range(8)] + \
               [6 + i * 0.125 for i in range(16)]
        for i, b in enumerate(hits):
            u = b / 8
            o.add(S, b, 0.25 + 0.7 * u ** 1.5, rev=0.2 + 0.3 * u)
        x = o.render(rev_ir)
        end = secs(2 * bar)
        D.tv_filter(x, 0, end, lambda u: 300 * 20 ** u, kind='hp', q=0.8)
        return x
    if name == 'tomfill':
        o = OneShot(pack, bar + 1.5)
        for i in range(16):
            f = 200 * 2 ** (-i / 12)
            o.add(D.tom(f, 0.25), i / 4, 0.6 + 0.3 * (i / 16), pan=0.6 - 1.2 * i / 15, rev=0.2)
        return o.render(rev_ir)
    if name == 'crash':
        o = OneShot(pack, 3.2)
        o.add(D.crash(1.3), 0, 0.9, rev=0.3)
        o.add(bigkick(st), 0, 0.8)
        return o.render(rev_ir)
    if name == 'riser':
        L = secs(4 * bar)
        x = np.zeros((2, L + secs(0.3)))
        x[:, :L] += 0.6 * D.riser(4 * bar, 400, 12000, 1.6)
        t = np.arange(L) / SR
        u = t / t[-1]
        rng = np.random.default_rng(5)
        for det in (-14, -5, 5, 14):
            f = float(hz(tonic + 12)) * 2 ** (24 * u ** 1.4 / 12) * 2 ** (det / 1200)
            s = D.saw(f, L, rng.random())
            pan = det / 20
            l, r = D.panlaw(pan)
            x[0, :L] += 0.18 * s * l * u ** 2
            x[1, :L] += 0.18 * s * r * u ** 2
        D.tv_filter(x, 0, L, lambda v: 200 * 60 ** v, kind='hp', q=0.9)
        x[:, L - secs(0.01):L] *= np.linspace(1, 0, secs(0.01))
        x[:, L:] = 0
        send = x.mean(axis=0) * 0.3
        for c in range(2):
            x[c] += D.convolve_long(send, rev_ir[c])
        x[:, L:] *= np.exp(-np.arange(x.shape[1] - L) / secs(0.05))
        return x
    if name == 'downlifter':
        L = secs(2 * bar)
        t = np.arange(L) / SR
        u = t / t[-1]
        x = np.zeros((2, L + secs(1.0)))
        nz = np.random.default_rng(7).standard_normal((2, L)) * 0.4 * (1 - u) ** 1.5
        D.tv_filter(nz, 0, L, lambda v: 9000 * (1 / 40) ** v, kind='lp', q=1.2)
        x[:, :L] += nz
        f = 900 * 2 ** (-36 * u ** 0.6 / 12)
        boom = np.sin(2 * np.pi * np.cumsum(f) / SR) * (1 - u) ** 2 * 0.7
        x[:, :L] += boom
        x[:, :secs(0.002)] *= np.linspace(0, 1, secs(0.002))
        send = x.mean(axis=0) * 0.4
        for c in range(2):
            x[c] += D.convolve_long(send, rev_ir[c])
        return x
    if name == 'impact':
        o = OneShot(pack, 4.0)
        o.add(D.impact(), 0, 1.0, rev=0.4)
        o.add(bigkick(st), 0, 0.9)
        o.add(D.crash(2.0), 0, 0.45, rev=0.3)
        return o.render(rev_ir)
    if name == 'sweep':
        L = secs(2 * bar)
        x = np.random.default_rng(9).standard_normal((2, L + secs(0.2))) * 0.4
        u = np.minimum(np.arange(x.shape[1]) / L, 1)
        x *= u ** 1.8
        D.tv_filter(x, 0, L, lambda v: 150 * 80 ** v, kind='bp', q=1.0)
        x[:, L:] *= np.exp(-np.arange(x.shape[1] - L) / secs(0.03))
        return x
    if name == 'revcrash':
        L = secs(bar)
        c = D.crash(1.6)[:, :L]
        c = c[:, ::-1]
        x = np.zeros((2, L))
        x[:, L - c.shape[1]:] = c
        x[:, -secs(0.004):] *= np.linspace(1, 0, secs(0.004))
        return x
    if name == 'zap':
        n = secs(1.6)
        t = np.arange(n) / SR
        f = 80 + 2400 * np.exp(-t / 0.08)
        y = np.sin(2 * np.pi * np.cumsum(f) / SR + 2 * np.sin(2 * np.pi * np.cumsum(f * 1.5) / SR))
        y *= np.exp(-t / 0.25) * np.minimum(t / 0.001, 1)
        o = OneShot(pack, 2.8)
        o.add(np.stack([y, np.roll(y, secs(0.003))]), 0, 0.8, dly=0.5, rev=0.2)
        return o.render(rev_ir, dly_beats=0.75, dly_fb=0.45)
    if name in ('hey', 'oh'):
        o = OneShot(pack, 2.5)
        m = tonic + 24 + (7 if name == 'hey' else 3)
        if name == 'hey':
            v = vox(m + 12, 0.28, ('e', 'i'), glide=-3, vib=0, breath=0.25, a=0.008, r=0.1, seed=3)
            nz = D.ffilt(np.random.default_rng(1).standard_normal(secs(0.05)), lambda f: D.mag_bp(f, 3000, 1.5))
            nz *= np.linspace(1, 0, len(nz)) * 0.25
            o.add(nz, 0, 0.6)
            o.add(v, 0.02 / spb, 0.9, rev=0.4, dly=0.3)
            o.add(vox(m, 0.28, ('e', 'i'), glide=-3, vib=0, breath=0.2, seed=4), 0.02 / spb, 0.5, rev=0.4)
        else:
            v = vox(m, 0.7, ('o', 'u'), glide=-2, vib=25, breath=0.08, a=0.03, r=0.2, seed=5)
            o.add(v, 0, 0.9, rev=0.5, dly=0.35)
            o.add(vox(m + 7, 0.7, ('o', 'u'), glide=-2, vib=25, breath=0.08, a=0.03, r=0.2, seed=6), 0, 0.45,
                  rev=0.5)
        return o.render(rev_ir)
    raise KeyError(name)


# ----------------------------------------------------------------------------- cell table

def cells_for(pack):
    st = pack['style']
    two = 2  # 1-bar cells at 128 BPM are not sample-exact: everything is >= 2 bars
    E = []

    def L(col, row, name, bars, fn, *a, **k):
        E.append(dict(col=col, row=row, name=name, type='loop', bars=bars, fn=fn, a=a, k=k))

    def O(col, row, name, osname):
        E.append(dict(col=col, row=row, name=name, type='oneshot', fn='oneshot', a=(osname,), k={}))

    one = 1 if pack['bpm'] != 128 else 2
    L(0, 0, 'Kick', one, 'drums', 'kick')
    L(0, 1, 'Kick + Clap', two, 'drums', 'kickclap')
    L(0, 2, 'Full Beat', two, 'drums', 'full')
    L(0, 3, 'Ride Beat', two, 'drums', 'ride')
    L(0, 4, 'Groove', two, 'drums', 'groove')
    L(0, 5, 'Kick Roll', one, 'drums', 'roll')
    L(1, 0, 'Top Loop', two, 'perc', 'top')
    L(1, 1, 'Perc Loop', two, 'perc', 'perc')
    L(1, 2, 'Clap Loop', one, 'perc', 'claps')
    O(1, 3, 'Snare Roll', 'snareroll')
    O(1, 4, 'Tom Fill', 'tomfill')
    O(1, 5, 'Crash', 'crash')
    if st == 'melodic':
        bass = [('Sub Bass', 4, 'sub'), ('Wobble', 4, 'wobble'), ('Reese', 4, 'reese'), ('Growl Stabs', 4, 'stabs'),
                ('Octave Bass', 4, 'octave'), ('Pedal Bass', 2, 'pedal')]
        chords = [('Supersaw Chords', 4, 'supersaw'), ('Gated Chords', 4, 'gated'), ('Pad', 4, 'pad'),
                  ('Piano', 4, 'piano'), ('Chord Stabs', 4, 'stabs'), ('Pluck Chords', 2, 'pluck')]
    elif st == 'future':
        bass = [('Future Bass Line', 4, 'octave'), ('Sub Bass', 4, 'sub'), ('Bass Stabs', 4, 'stabs'),
                ('Rolling Bass', 4, 'rolling'), ('Reese', 4, 'reese'), ('Pedal Bass', 2, 'pedal')]
        chords = [('Chord Stabs', 4, 'stabs'), ('Piano', 4, 'piano'), ('Pad', 4, 'pad'),
                  ('Supersaw Chords', 4, 'supersaw'), ('Pluck Chords', 2, 'pluck'), ('Gated Chords', 2, 'gated')]
    else:
        bass = [('Rolling Bass', 4, 'rolling'), ('Sub Bass', 4, 'sub'), ('Octave Bass', 4, 'octave'),
                ('Reese', 4, 'reese'), ('Bass Stabs', 2, 'stabs'), ('Pedal Bass', 2, 'pedal')]
        chords = [('Supersaw Chords', 4, 'supersaw'), ('Chord Stabs', 4, 'stabs'), ('Pad', 4, 'pad'),
                  ('Piano', 4, 'piano'), ('Pluck Chords', 2, 'pluck'), ('Gated Chords', 2, 'gated')]
    for r, (nm, b, k) in enumerate(bass):
        L(2, r, nm, b, 'bass', k)
    for r, (nm, b, k) in enumerate(chords):
        L(3, r, nm, b, 'chords', k)
    leads = [('Hook Lead', 4, 'hook'), ('Pluck Arp', 4, 'pluckarp'), ('Bell Melody', 4, 'bell'),
             ('Saw Arp', 4, 'arpup'), ('Pluck Riff', 2, 'riff'), ('Chip Arp', 2, 'chip')]
    for r, (nm, b, k) in enumerate(leads):
        L(4, r, nm, b, 'lead', k)
    L(5, 0, 'Vox Chop A', 4, 'vocal', 'chopA')
    L(5, 1, 'Vox Chop B', 4, 'vocal', 'chopB')
    L(5, 2, 'Vox Chop High', 4, 'vocal', 'chopC')
    L(5, 3, 'Vox Stutter', 2, 'vocal', 'stutter')
    O(5, 4, 'Hey!', 'hey')
    O(5, 5, 'Ohh', 'oh')
    O(6, 0, 'Riser (4 bars)', 'riser')
    O(6, 1, 'Downlifter', 'downlifter')
    O(6, 2, 'Impact', 'impact')
    O(6, 3, 'Sweep Up (2 bars)', 'sweep')
    O(6, 4, 'Reverse Cymbal', 'revcrash')
    O(6, 5, 'Laser Zap', 'zap')
    b1 = bass[0][2]
    drops = [('Drop: Main', 4, [('drums', 'drop'), ('bass', b1), ('chords', chords[0][2]), ('lead', 'hook')]),
             ('Drop: Groove', 4, [('drums', 'full'), ('bass', bass[2][2]), ('lead', 'pluckarp'), ('perc', 'top')]),
             ('Drop: Vox', 4, [('drums', 'drop'), ('bass', 'sub'), ('chords', 'stabs'), ('vocal', 'chopA')]),
             ('Hook (no drums)', 4, [('chords', 'pad'), ('lead', 'hook'), ('bass', 'sub')]),
             ('Drop: Stab', 2, [('drums', 'drop'), ('bass', 'pedal'), ('lead', 'riff')]),
             ('Drop: Rush', 2, [('drums', 'roll'), ('bass', 'pedal'), ('chords', 'gated'), ('perc', 'top')])]
    for r, (nm, b, layers) in enumerate(drops):
        L(7, r, nm, b, 'drop', layers)
    for e in E:
        slug = ''.join(ch if ch.isalnum() else '-' for ch in e['name'].lower()).strip('-')
        while '--' in slug:
            slug = slug.replace('--', '-')
        e['file'] = f"{pack['id']}/c{e['col'] + 1}r{e['row'] + 1}-{slug}.mp3"
    return E


PART = dict(drums=part_drums, perc=part_perc, bass=part_bass, chords=part_chords, lead=part_lead, vocal=part_vocal)
SIDECHAIN = dict(bass=0.85, chords=0.7, lead=0.45, vocal=0.4)
LAYER_GAIN = dict(drums=1.0, perc=0.4, bass=0.75, chords=0.55, lead=0.45, vocal=0.42)


def kick_hits(pack, bars):
    if pack['style'] == 'melodic':
        return [b * 4 + o for b in range(bars) for o in (0, 2)]
    return [float(b) for b in range(bars * 4)]


def render_loop(pack, e, rev_ir):
    """Returns the folded, periodic loop (2, L) before mastering."""
    if e['fn'] == 'drop':
        layers = e['a'][0]
    else:
        layers = [(e['fn'], e['a'][0])]
    total = None
    for li, (part, kind) in enumerate(layers):
        D.R = np.random.default_rng(pack['seed'] * 1000 + li)
        cv = Canvas(pack, e['bars'])
        PART[part](cv, kind)
        y = cv.fold(cv.render(rev_ir, dly_beats=0.75))
        if part in SIDECHAIN:
            depth = SIDECHAIN[part] if e['fn'] == 'drop' or part in ('bass', 'chords') else SIDECHAIN[part] * 0.6
            y *= duck(cv.L, kick_hits(pack, e['bars']), cv.spb, depth=depth, rel=0.28 if part != 'bass' else 0.22)[None]
        if part == 'bass':
            y = np.tanh(1.2 * y) / np.tanh(1.2)
        if e['fn'] == 'drop':
            y = y / (np.sqrt((y ** 2).mean()) + 1e-9) * dbg(-20) * LAYER_GAIN[part] / 0.3 * 0.3
        total = y if total is None else total + y
    return total


def master_loop(y, target, max_gr=3.0):
    y = cfilt(y, lambda f: D.mag_hp(f, 28, 0.7, 2) * D.mag_lp(f, 18000, 0.7, 2))
    L = y.shape[1]
    g = dbg(target - loudness(y))
    gmax = dbg(CEIL + max_gr) / (np.abs(y).max() + 1e-12)
    out = None
    for _ in range(4):
        g = min(g, gmax)
        t3 = np.concatenate([y, y, y], axis=1) * g
        t3 = D.softclip(t3 / dbg(CEIL + 0.5), 0.75) * dbg(CEIL + 0.5)
        out = D.limit(t3, CEIL, block=128, release=0.08)[:, L:2 * L]
        lo = loudness(out)
        if abs(lo - target) < 0.3:
            break
        g *= dbg(np.clip(target - lo, -6, 6))
    return out


def master_oneshot(x, target, max_gr=4.0):
    x = D.ffilt(x, lambda f: D.mag_hp(f, 28, 0.7, 2) * D.mag_lp(f, 18000, 0.7, 2))
    # trim the natural tail below -60 dB of peak, short fade
    env = np.abs(x).max(axis=0)
    pk = env.max() + 1e-12
    above = np.nonzero(env > pk * dbg(-50))[0]
    end = min(x.shape[1], above[-1] + secs(0.02)) if len(above) else x.shape[1]
    x = x[:, :end]
    fo = min(secs(0.05), end // 4)
    x[:, end - fo:] *= np.linspace(1, 0, fo) ** 2
    g = dbg(target - loudness(x, gated=True))
    gmax = dbg(CEIL + max_gr) / pk
    for _ in range(4):
        g = min(g, gmax)
        y = D.softclip(x * g / dbg(CEIL + 0.5), 0.75) * dbg(CEIL + 0.5)
        y = D.limit(y, CEIL, block=128, release=0.08)
        lo = loudness(y, gated=True)
        if abs(lo - target) < 0.3:
            break
        g *= dbg(np.clip(target - lo, -6, 6))
    y[:, :secs(0.0015)] *= np.linspace(0, 1, secs(0.0015))
    return y


def decode(path):
    return D.decode(path)


def encode(x, dst, title, pack):
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    cmd = ['ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', 'pipe:0',
           '-c:a', 'libmp3lame', '-b:a', BITRATE, '-ar', str(SR), '-ac', '2', '-id3v2_version', '3',
           '-metadata', f'title={title}', '-metadata', 'artist=Afterhours Pad Packs',
           '-metadata', f"album={pack['name']} Pack", '-metadata', f"TBPM={pack['bpm']}",
           '-metadata', f"TKEY={pack['key']}", '-metadata', 'comment=Original sample made for Afterhours.', dst]
    for _ in range(5):
        p = subprocess.run(cmd, input=np.ascontiguousarray(x.T.astype(np.float32)).tobytes(), capture_output=True)
        if p.returncode:
            raise RuntimeError(p.stderr.decode())
        d = decode(dst)
        tp = 20 * np.log10(D.true_peak(d).max() + 1e-12)
        if tp <= TP_MAX - 0.05:
            return d, tp
        x = x * dbg(TP_MAX - 0.25 - tp)
    return d, tp


_ir = {}


def job(args):
    pi, ci = args
    pack = PACKS[pi]
    e = cells_for(pack)[ci]
    D.R = np.random.default_rng(pack['seed'] * 100 + ci)
    t0 = time.time()
    if pi not in _ir:
        _ir[pi] = D.reverb_ir(rt60=2.4 if pack['style'] != 'future' else 1.8, predelay=0.025, damp=6000,
                              seed=pack['seed'])
    rev = _ir[pi]
    col = e['col']
    if e['type'] == 'loop':
        y = render_loop(pack, e, rev)
        out = master_loop(y, TARGET[col], MAX_GR[col])
    else:
        out = master_oneshot(oneshot(pack, e['a'][0], rev), TARGET[col], MAX_GR[col])
    dst = os.path.join(OUT, e['file'])
    d, tp = encode(out, dst, e['name'], pack)
    lo = loudness(d, gated=e['type'] == 'oneshot')
    gain = round(float(np.clip(TRIM[col] + TARGET[col] - lo, -12, 4)), 1)
    cell = dict(col=col, row=e['row'], file=e['file'], name=e['name'], type=e['type'])
    if e['type'] == 'loop':
        cell['bars'] = e['bars']
    cell['gain'] = gain
    info = dict(samples=d.shape[1], expected=out.shape[1] if e['type'] == 'loop' else None, tp=round(tp, 2),
                lufs=round(lo, 1), secs=round(time.time() - t0, 1))
    print(f"  {e['file']:44s} {info}", flush=True)
    return pi, cell, info


def write_index(results):
    packs = []
    for pi, pack in enumerate(PACKS):
        cells = sorted([c for (p, c, _) in results if p == pi], key=lambda c: (c['col'], c['row']))
        if not cells:
            continue
        packs.append(dict(id=pack['id'], name=pack['name'], genre=pack['genre'], bpm=pack['bpm'], key=pack['key'],
                          cols=[dict(name=n, color=c, choke=True) for n, c in COLS], cells=cells))
    path = os.path.join(OUT, 'index.json')
    old = []
    if os.path.exists(path):
        try:
            with open(path) as f:
                old = json.load(f).get('packs', [])
        except Exception:
            old = []
    done = {p['id'] for p in packs}
    merged = {p['id']: p for p in old if p['id'] not in done}
    merged.update({p['id']: p for p in packs})
    order = [p['id'] for p in PACKS]
    out = dict(version=1, packs=[merged[i] for i in order if i in merged])
    tmp = path + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(out, f, indent=1)
        f.write('\n')
    os.replace(tmp, path)
    return out


# ----------------------------------------------------------------------------- verification

def verify():
    with open(os.path.join(OUT, 'index.json')) as f:
        idx = json.load(f)
    worst_seam, problems, total = 0.0, [], 0
    lufs = []
    for pack in idx['packs']:
        spb = 60.0 * SR / pack['bpm']
        assert len(pack['cols']) == 8 and len(pack['cells']) == 48, pack['id']
        assert len({(c['col'], c['row']) for c in pack['cells']}) == 48
        for c in pack['cells']:
            path = os.path.join(OUT, c['file'])
            pr = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'stream=codec_name,sample_rate,channels',
                                 '-of', 'csv=p=0', path], capture_output=True, text=True).stdout.strip()
            if pr != 'mp3,44100,2':
                problems.append(f"{c['file']}: ffprobe {pr}")
            d = decode(path)
            total += os.path.getsize(path)
            tp = 20 * np.log10(D.true_peak(d).max() + 1e-12)
            if tp > TP_MAX + 1e-3:
                problems.append(f"{c['file']}: true peak {tp:.2f}")
            # effective level after the pad applies `gain`, relative to the column's intended mix level
            lufs.append(loudness(d, gated=c['type'] == 'oneshot') + c['gain'] - TRIM[c['col']] - TARGET[c['col']])
            if c['type'] == 'loop':
                exp = int(round(c['bars'] * 4 * spb))
                if d.shape[1] != exp:
                    problems.append(f"{c['file']}: {d.shape[1]} samples, expected {exp}")
                diff = np.abs(np.diff(d, axis=1)).max(axis=0)
                seam = np.abs(d[:, 0] - d[:, -1]).max()
                ref = np.percentile(diff, 99.9) + 1e-9
                worst_seam = max(worst_seam, seam / ref)
                if seam > ref * 1.5 and seam > 0.05:
                    problems.append(f"{c['file']}: seam jump {seam:.3f} vs p99.9 {ref:.3f}")
                # spectrum sanity: energy in the band the part should live in
                X = np.abs(np.fft.rfft(d.mean(axis=0))) ** 2
                f = np.fft.rfftfreq(d.shape[1], 1 / SR)
                if X[f > 19000].sum() / X.sum() > 0.01:
                    problems.append(f"{c['file']}: >1% energy above 19 kHz")
    lufs = np.array(lufs)
    return dict(packs=len(idx['packs']), cells=sum(len(p['cells']) for p in idx['packs']),
                bytes=total, worst_seam_ratio=round(float(worst_seam), 3),
                lufs_spread=round(float(lufs.max() - lufs.min()), 2), lufs_sd=round(float(lufs.std()), 2),
                problems=problems)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--packs', nargs='*', default=None, help='pack ids (default: all)')
    ap.add_argument('--cells', nargs='*', type=int, default=None, help='cell indices 0..47 (default: all)')
    ap.add_argument('--jobs', type=int, default=2)
    ap.add_argument('--verify-only', action='store_true')
    args = ap.parse_args()
    if not args.verify_only:
        sel = [i for i, p in enumerate(PACKS) if args.packs is None or p['id'] in args.packs]
        tasks = [(pi, ci) for pi in sel for ci in (args.cells if args.cells is not None else range(48))]
        t0 = time.time()
        if args.jobs > 1:
            from multiprocessing import Pool
            with Pool(min(args.jobs, 2)) as pool:
                results = pool.map(job, tasks, chunksize=1)
        else:
            results = [job(t) for t in tasks]
        if args.cells is not None:   # partial re-render: keep the other cells from the existing index
            old = {}
            if os.path.exists(os.path.join(OUT, 'index.json')):
                with open(os.path.join(OUT, 'index.json')) as f:
                    old = {p['id']: p for p in json.load(f)['packs']}
            keep = []
            for pi in sel:
                for c in old.get(PACKS[pi]['id'], {}).get('cells', []):
                    if not any(r[0] == pi and r[1]['col'] == c['col'] and r[1]['row'] == c['row'] for r in results):
                        keep.append((pi, c, None))
            results = list(results) + keep
        write_index(results)
        print(f'rendered {len(tasks)} cells in {time.time() - t0:.0f}s', flush=True)
    print(json.dumps(verify(), indent=1))


if __name__ == '__main__':
    sys.exit(main())
