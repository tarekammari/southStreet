"""KOVO's ringtones, made from scratch (all three tunes are original).

    python scripts/make-ringtones.py

Writes public/ring-<id>.wav (played by the web app) and the same files to
android/app/src/main/res/raw/ring_<id>.wav (played by Android while KOVO is closed).
Each file is one ring; it repeats until the call is answered. Needs numpy.

  kovo   KOVO's own: a light snare roll, then a short phrase in D minor.
  zorna  In the style of the zorna of Souf (El Oued): a bright reed melody in the Hijaz mode
         with grace notes, over tbal and bendir.
  majd   Slow and wide: timpani, low strings and horns in D minor.
"""
import os
import wave

import numpy as np

SR = 22050
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
rng = np.random.default_rng(7)


def hz(semis, base=293.66):  # semitones above D4
    return base * 2 ** (semis / 12)


def adsr(n, a, d, s, r):
    t = np.arange(n) / SR
    dur = n / SR
    e = np.where(t < a, t / max(a, 1e-4), s + (1 - s) * np.exp(-(t - a) / max(d, 1e-4)))
    rel = np.clip((dur - t) / max(r, 1e-4), 0, 1)
    return e * rel


def additive(freq, dur, amps, vib=0.0, vib_rate=5.5, glide_from=None, glide_t=0.05):
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = np.full(n, freq, dtype=float)
    if glide_from is not None:  # grace note: slide in from another pitch
        k = np.clip(t / glide_t, 0, 1)
        f = glide_from + (freq - glide_from) * (1 - (1 - k) ** 2)
    if vib:
        f = f * 2 ** (vib * np.sin(2 * np.pi * vib_rate * t) * np.clip(t / 0.25, 0, 1) / 12)
    ph = 2 * np.pi * np.cumsum(f) / SR
    out = np.zeros(n)
    for i, a in enumerate(amps, 1):
        if freq * i < SR / 2.2:
            out += a * np.sin(i * ph + i * 0.7)
    return out


def noise_hit(dur, lo, hi, decay):
    n = int(dur * SR)
    x = rng.uniform(-1, 1, n)
    spec = np.fft.rfft(x)
    fr = np.fft.rfftfreq(n, 1 / SR)
    spec[(fr < lo) | (fr > hi)] = 0
    x = np.fft.irfft(spec, n)
    x /= np.abs(x).max() + 1e-9
    return x * np.exp(-np.arange(n) / SR / decay)


def drum(dur, f0, f1, decay, click=0.0):  # tuned membrane: pitch drops from f0 to f1
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = f1 + (f0 - f1) * np.exp(-t / 0.03)
    x = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / decay)
    if click:
        x += click * noise_hit(dur, 1500, 6000, 0.012)
    return x


def lowpass(x, cut):
    a = np.exp(-2 * np.pi * cut / SR)
    y = np.empty_like(x)
    acc = 0.0
    for i, v in enumerate(x):
        acc = (1 - a) * v + a * acc
        y[i] = acc
    return y


class Track:
    def __init__(self, seconds):
        self.buf = np.zeros(int(seconds * SR))

    def add(self, at, x, gain=1.0):
        i = int(at * SR)
        j = min(len(self.buf), i + len(x))
        self.buf[i:j] += gain * x[: j - i]


def master(x, drive=2.2):
    """Loud and clean: soft-limit, then peak at -0.5 dBFS."""
    x = x / (np.abs(x).max() + 1e-9)
    x = np.tanh(drive * x) / np.tanh(drive)
    fade = int(0.01 * SR)
    x[:fade] *= np.linspace(0, 1, fade)
    x[-fade:] *= np.linspace(1, 0, fade)
    return x * 10 ** (-0.5 / 20)


# ---------------------------------------------------------------- KOVO (the default, now at full volume)
def kovo():
    tr = Track(4.2)
    for at, g in [(0, 1), (0.12, 0.5), (0.24, 0.6), (0.36, 1), (0.6, 0.6), (0.72, 0.9)]:
        tr.add(at, noise_hit(0.14, 1200, 5000, 0.035), 0.55 * g)
    tri = [1, 0, 1 / 9, 0, 1 / 25, 0, 1 / 49]
    D4, E4, F4, G4, A4, C5 = (hz(s) for s in (0, 2, 3, 5, 7, 10))
    for f, at, d in [(D4, 0.95, 0.22), (F4, 1.18, 0.22), (A4, 1.41, 0.34), (C5, 1.78, 0.18),
                     (A4, 1.98, 0.2), (G4, 2.2, 0.22), (E4, 2.44, 0.22), (D4, 2.68, 0.75)]:
        d2 = d + 0.15
        n = int(d2 * SR)
        body = additive(f, d2, tri) + 0.35 * additive(f * 2, d2, [1]) + 0.25 * additive(f / 2, d2, [1])
        tr.add(at, body * adsr(n, 0.012, 0.35, 0.35, 0.08), 0.8)
    return master(tr.buf, 1.8)


# ---------------------------------------------------------------- Zorna (Souf style)
def zorna():
    beat = 0.25  # an eighth note at 120 bpm
    bars = 4
    tr = Track(bars * 4 * beat + 0.55)
    # Hijaz on D (semitones above D5): D Eb F# G A Bb C D
    D, Eb, Fs, G, A, Bb, C, D2 = 12, 13, 16, 17, 19, 20, 22, 24
    melody = [
        [(A, 1), (Bb, .5), (A, .5), (G, 1), (Fs, 1)],
        [(G, .5), (Fs, .5), (Eb, 1), (Fs, 2)],
        [(A, 1), (C, 1), (Bb, .5), (A, .5), (G, 1)],
        [(G, .5), (Fs, .5), (Eb, 1), (D, 2)],
    ]
    # zorna: a bright, nasal double reed: strong upper partials, quick vibrato
    reed = [1, .9, .85, .7, .75, .55, .5, .38, .32, .25, .2, .15, .11, .08]
    at = 0.0
    prev = None
    for bar in melody:
        for semis, eighths in bar:
            dur = eighths * beat
            f = hz(semis)
            grace = hz(semis + 2) if prev is None or prev != semis else None
            n = int((dur + 0.03) * SR)
            x = additive(f, dur + 0.03, reed, vib=0.18 if dur >= 0.5 else 0.08, vib_rate=6.2,
                         glide_from=grace, glide_t=0.045)
            breath = noise_hit(dur + 0.03, 1500, 4500, 10) * 0.04
            tr.add(at, (x + breath) * adsr(n, 0.015, 0.2, 0.85, 0.03), 0.42)
            prev = semis
            at += dur
    # tbal (deep drum) and bendir (frame drum), a lively 2/4
    s16 = beat / 2
    for b in range(bars):
        t0 = b * 4 * beat
        for k, kind in enumerate("D.tDt.t."):
            if kind == 'D':
                tr.add(t0 + k * s16, drum(0.35, 140, 62, 0.16, click=0.25), 0.75)
            elif kind == 't':
                tr.add(t0 + k * s16, noise_hit(0.09, 1800, 7000, 0.03) + 0.4 * drum(0.09, 420, 330, 0.03), 0.35)
    return master(tr.buf, 2.0)


# ---------------------------------------------------------------- Majd (slow, wide)
def majd():
    tr = Track(5.4)
    # timpani roll swelling into a hit
    for i in range(14):
        at = i * 0.055
        tr.add(at, drum(0.25, 110, 73, 0.18), 0.12 + 0.03 * i)
    tr.add(0.8, drum(1.4, 120, 73.4, 0.6, click=0.15), 1.0)
    # low strings: a held D minor chord (detuned saw-like voices, softened)
    saw = [1 / k for k in range(1, 16)]
    pad = np.zeros(int(4.4 * SR))
    for semis in (-12, -5, 0, 3):
        for det in (-0.08, 0.08):
            pad += additive(hz(semis + det), 4.4, saw)
    pad = lowpass(pad, 1400) * adsr(len(pad), 0.6, 2.0, 0.7, 0.9)
    tr.add(0.8, pad, 0.11)
    # horns: an original call in D minor
    horn = [1, .8, .55, .35, .22, .12, .07, .04]
    D, F, G, A, Bb, C = 0, 3, 5, 7, 8, 10
    phrase = [(D, 0.85, 0.32), (A, 1.17, 0.62), (G, 1.79, 0.2), (A, 1.99, 0.2), (Bb, 2.19, 0.5),
              (A, 2.69, 0.3), (F, 2.99, 0.3), (G, 3.29, 0.25), (D, 3.54, 1.1)]
    for semis, at, d in phrase:
        n = int((d + 0.1) * SR)
        x = additive(hz(semis), d + 0.1, horn, vib=0.07, vib_rate=5) + 0.5 * additive(hz(semis - 12), d + 0.1, horn)
        tr.add(at, lowpass(x, 2600) * adsr(n, 0.06, 0.6, 0.75, 0.1), 0.55)
    tr.add(3.54, drum(1.2, 110, 73.4, 0.5, click=0.1), 0.7)
    return master(tr.buf, 1.9)


def write(path, x):
    pcm = (np.clip(x, -1, 1) * 32767).astype('<i2')
    with wave.open(path, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())


if __name__ == '__main__':
    raw = os.path.join(ROOT, 'android', 'app', 'src', 'main', 'res', 'raw')
    os.makedirs(raw, exist_ok=True)
    for name, make in (('kovo', kovo), ('zorna', zorna), ('majd', majd)):
        x = make()
        rms = 20 * np.log10(np.sqrt(np.mean(x ** 2)) + 1e-9)
        write(os.path.join(ROOT, 'public', f'ring-{name}.wav'), x)
        write(os.path.join(raw, f'ring_{name}.wav'), x)
        print(f'{name}: {len(x) / SR:.1f}s, loudness {rms:.1f} dBFS RMS')
