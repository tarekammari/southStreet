"""KOVO "Sharpen video" neural model: a tiny 2x super-resolution network for call video.

    python -I sites/kovo/ml/train_sr.py <folder of training photos> [--iters 40000]

Writes sites/kovo/public/sr2x.json (about 2 000 weights), which public/sharpen.js runs on the
phone's graphics chip.

How it works
  - Brightness only (Y). Colour is enlarged smoothly, as before; the eye sees detail in brightness.
  - The network only learns what is MISSING after a smooth 2x enlargement (Catmull-Rom, the same
    filter the phone uses), so its output = enlargement + learned detail. At worst it adds nothing.
  - 3 small layers: 5x5 conv 1->16, 3x3 conv 16->8, 3x3 conv 8->4, then the 4 outputs become a 2x2
    block of detail (pixel shuffle). It works on the small picture, so it is cheap.
  - Training pictures are made to look like call video: photos shrunk to video size, slightly blurred
    like a phone camera, halved, and compressed (JPEG at random quality, like a video codec).
"""
import argparse
import io
import json
import math
import os
import random
import sys
import time

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from PIL import Image, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(os.path.dirname(HERE), 'public', 'sr2x.json')
HR = 64          # training patch (big picture); the small one is 32x32
torch.set_num_threads(max(1, os.cpu_count() or 1))


def y_of(img):  # PIL RGB -> float32 brightness in 0..1
    a = np.asarray(img, dtype=np.float32) / 255.0
    return a[..., 0] * 0.299 + a[..., 1] * 0.587 + a[..., 2] * 0.114


def degrade(hr):
    """A big patch -> the small picture a call would deliver."""
    if random.random() < 0.5:
        hr = hr.filter(ImageFilter.GaussianBlur(random.uniform(0.2, 0.8)))
    lr = hr.resize((hr.width // 2, hr.height // 2), Image.BICUBIC)
    if random.random() < 0.85:
        b = io.BytesIO()
        lr.save(b, 'JPEG', quality=random.randint(35, 90))
        lr = Image.open(io.BytesIO(b.getvalue())).convert('RGB')
    return lr


def build_set(folder, per_image, hold_out):
    files = sorted(f for f in os.listdir(folder) if f.lower().endswith(('.png', '.jpg', '.jpeg')))
    random.Random(1).shuffle(files)
    test_files, train_files = files[:hold_out], files[hold_out:]

    def patches(names, count):
        his, los = [], []
        for n, name in enumerate(names):
            img = Image.open(os.path.join(folder, name)).convert('RGB')
            # make it look like a phone video frame: ~1080p-sized detail
            s = random.uniform(0.3, 0.55)
            img = img.resize((max(HR, int(img.width * s)), max(HR, int(img.height * s))), Image.LANCZOS)
            for _ in range(count):
                x, y = random.randint(0, img.width - HR), random.randint(0, img.height - HR)
                hr = img.crop((x, y, x + HR, y + HR))
                his.append((y_of(hr) * 255).astype(np.uint8))
                los.append((y_of(degrade(hr)) * 255).astype(np.uint8))
            if n % 100 == 0:
                print(f'  {n}/{len(names)} photos', flush=True)
        return torch.from_numpy(np.stack(los)).unsqueeze(1), torch.from_numpy(np.stack(his)).unsqueeze(1)

    print(f'{len(train_files)} training photos, {len(test_files)} kept aside for testing', flush=True)
    return patches(train_files, per_image), patches(test_files, 8)


# ---- Catmull-Rom 2x, exactly like the phone's shader (pixel centres; replicate edges)
def cr_weights(f):
    return [f * (-0.5 + f * (1.0 - 0.5 * f)), 1.0 + f * f * (-2.5 + 1.5 * f), f * (0.5 + f * (2.0 - 1.5 * f)), f * f * (-0.5 + 0.5 * f)]


def catmull2x(x):
    # output j -> source coordinate j/2 - 0.25: even j use frac 0.75 from (j/2 - 1), odd j frac 0.25 from j/2
    we, wo = torch.tensor(cr_weights(0.75)), torch.tensor(cr_weights(0.25))

    def along(t, dim):
        n = t.shape[dim]
        pad = [0, 0, 0, 0]
        pad[(3 - dim) * 2] = 2
        pad[(3 - dim) * 2 + 1] = 2
        p = F.pad(t, pad, mode='replicate')
        sl = lambda k: p.narrow(dim, k, n)
        even = sum(we[i] * sl(i) for i in range(4))          # taps at j/2 - 2 .. j/2 + 1  (offset 0..3 in padded)
        odd = sum(wo[i] * sl(i + 1) for i in range(4))       # taps at j/2 - 1 .. j/2 + 2
        out = torch.stack([even, odd], dim=dim + 1)
        shape = list(t.shape)
        shape[dim] = n * 2
        return out.reshape(shape)

    return along(along(x, 3), 2)


class SR(nn.Module):
    def __init__(self):
        super().__init__()
        self.c1 = nn.Conv2d(1, 16, 5, padding=2, padding_mode='replicate')
        self.c2 = nn.Conv2d(16, 8, 3, padding=1, padding_mode='replicate')
        self.c3 = nn.Conv2d(8, 4, 3, padding=1, padding_mode='replicate')
        nn.init.zeros_(self.c3.weight)
        nn.init.zeros_(self.c3.bias)

    def forward(self, lr):
        r = self.c3(F.relu(self.c2(F.relu(self.c1(lr)))))
        return catmull2x(lr) + F.pixel_shuffle(r, 2)


def psnr(a, b):
    mse = F.mse_loss(a.clamp(0, 1), b).item()
    return 10 * math.log10(1 / max(mse, 1e-10))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('folder')
    ap.add_argument('--iters', type=int, default=40000)
    ap.add_argument('--per-image', type=int, default=48)
    ap.add_argument('--batch', type=int, default=64)
    a = ap.parse_args()
    random.seed(7)
    torch.manual_seed(7)

    (lr_all, hr_all), (lr_test, hr_test) = build_set(a.folder, a.per_image, hold_out=50)
    lr_test, hr_test = lr_test.float() / 255, hr_test.float() / 255
    print(f'{len(lr_all)} training patches', flush=True)

    model = SR()
    opt = torch.optim.Adam(model.parameters(), lr=2e-3)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=2e-3, total_steps=a.iters, pct_start=0.05)
    with torch.no_grad():
        base = psnr(catmull2x(lr_test), hr_test)
    print(f'smooth enlargement alone: {base:.2f} dB', flush=True)

    t0 = time.time()
    best = -1.0
    for it in range(1, a.iters + 1):
        idx = torch.randint(0, len(lr_all), (a.batch,))
        lr, hr = lr_all[idx].float() / 255, hr_all[idx].float() / 255
        if random.random() < 0.5:
            lr, hr = lr.flip(3), hr.flip(3)
        if random.random() < 0.5:
            lr, hr = lr.transpose(2, 3), hr.transpose(2, 3)
        loss = F.l1_loss(model(lr), hr)
        opt.zero_grad()
        loss.backward()
        opt.step()
        sched.step()
        if it % 1000 == 0 or it == a.iters:
            with torch.no_grad():
                p = psnr(model(lr_test), hr_test)
            el = time.time() - t0
            print(f'step {it}/{a.iters}  loss {loss.item():.4f}  test {p:.2f} dB (+{p - base:.2f})  {el / 60:.1f} min, ~{el / it * (a.iters - it) / 60:.0f} min left', flush=True)
            if p > best:
                best = p
                export(model, base, p)
    print(f'done: {base:.2f} dB -> {best:.2f} dB (+{best - base:.2f}); weights in {OUT}', flush=True)


def export(model, base, p):
    r = lambda t: [round(float(v), 6) for v in t.detach().flatten()]
    layers = [{'in': c.in_channels, 'out': c.out_channels, 'k': c.kernel_size[0], 'w': r(c.weight), 'b': r(c.bias)}
              for c in (model.c1, model.c2, model.c3)]
    with open(OUT, 'w') as f:
        json.dump({'name': 'kovo-sr2x', 'scale': 2, 'channel': 'Y', 'residual_over': 'catmull-rom',
                   'test_psnr': {'smooth': round(base, 2), 'model': round(p, 2)}, 'layers': layers}, f, separators=(',', ':'))


if __name__ == '__main__':
    sys.exit(main())
