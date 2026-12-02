# Makes the KOVO icons from brand/kovo-logo.png:  python brand/make-brand.py brand/kovo-logo.png <out dir>   (numpy, scipy, opencv-python, pillow)
import sys, numpy as np, cv2
from PIL import Image, ImageDraw, ImageFont, ImageFilter
from scipy import ndimage as nd
src, out = sys.argv[1], sys.argv[2]
o = np.asarray(Image.open(src).convert('RGB')).astype(np.float32)
H, W = o.shape[:2]
G = o[:, :, 1]
# --- rounded-rect outline of the original card (black outside) -------------
dark = o.max(2) < 18
row0 = np.where(~dark[0])[0]; R = int(row0.min()) if len(row0) else 190
print('corner radius ~', R)
def rrect(w, h, r, scale=4):
    m = Image.new('L', (w*scale, h*scale), 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, w*scale-1, h*scale-1], r*scale, fill=255)
    return np.asarray(m.resize((w, h), Image.LANCZOS)).astype(np.float32)/255
# --- letters and their shadows -> clean background --------------------------
white = G > 120
lab, n = nd.label(white)
sizes = nd.sum(white, lab, range(1, n+1))
big = [i+1 for i, s in enumerate(sizes) if s > 2000]
boxes = nd.find_objects(lab)
comps = sorted([(boxes[i-1][1].start, i) for i in big])
print('letters', [(boxes[i-1][1].start, boxes[i-1][1].stop, boxes[i-1][0].start, boxes[i-1][0].stop) for _, i in comps])
letters = np.isin(lab, big)
hole = nd.binary_dilation(letters, iterations=10)
shadow_zone = nd.binary_dilation(letters, structure=np.ones((3,3)), iterations=55)
band = nd.binary_fill_holes(nd.binary_dilation(letters, structure=np.ones((3,3)), iterations=85))
mask = band | nd.binary_dilation(dark, iterations=6)          # pixels to rebuild
known = ~mask
bg = o.copy()
for ch in range(3):
    c = np.where(known, o[:, :, ch], 0)
    acc = None
    for s in (160, 90, 50):
        num = nd.gaussian_filter(c, s); den = nd.gaussian_filter(known.astype(np.float32), s)
        est = num/np.maximum(den, 1e-6)
        acc = est if acc is None else np.where(den > 0.25, est, acc)
    bg[:, :, ch] = np.where(known, o[:, :, ch], acc)
Image.fromarray(bg.clip(0,255).astype(np.uint8)).save(out+'/bg_clean.png')
# --- decompose the K: alpha (white letter) + shadow multiplier --------------
kid = comps[0][1]; others = [i for _, i in comps[1:]]
dK = nd.distance_transform_edt(lab != kid); dO = nd.distance_transform_edt(~np.isin(lab, others))
nearK = dK < dO
alpha = np.clip((G - bg[:, :, 1]) / (245 - bg[:, :, 1]), 0, 1)
alpha = np.where(nearK, alpha, 0)
shade = np.clip(o[:, :, 0] / np.maximum(bg[:, :, 0], 1), 0, 1)
shade = np.where(nearK & (alpha < 0.05), shade, 1.0)
ys, xs = np.where(nearK & ((alpha > 0.02) | (shade < 0.97)) & shadow_zone)
y0, y1, x0, x1 = ys.min(), ys.max()+1, xs.min(), xs.max()+1
kb = boxes[kid-1]; ky0, ky1, kx0, kx1 = kb[0].start, kb[0].stop, kb[1].start, kb[1].stop
print('K glyph box', kx0, kx1, ky0, ky1, ' with shadow', x0, x1, y0, y1)
# letter colour (keeps the original's soft grey shading at the edges)
lc = np.where(alpha[..., None] > 0.02, (o - (1-alpha[..., None])*bg*shade[..., None]) / np.maximum(alpha[..., None], 0.02), 250).clip(0, 255)

def synth_bg(size):
    # same look as the original card: bright red top-left and bottom-right, deep red across the middle, two gloss sweeps
    y, x = np.mgrid[0:size, 0:size].astype(np.float32) / size
    t = np.abs((x + y) / 2 - 0.5) * 2
    bright = np.array([255, 18, 18], np.float32); darkc = np.array([118, 0, 2], np.float32)
    k = (t ** 1.25)[..., None]
    img = darkc*(1-k) + bright*k
    sm = lambda v, w: np.clip(v / w + 0.5, 0, 1)
    px = 1.5 / size
    d1 = np.hypot(x - 0.92, y - 0.98) - 1.03          # top-left sweep (outside the circle)
    g1 = sm(d1, px) * (x + y < 1) * np.clip(0.55 - (x + y)*0.35, 0, 1)
    img = img*(1-0.22*g1[..., None]) + 255*0.22*g1[..., None]
    d2 = np.hypot(x - 0.08, y - 0.02) - 1.03          # bottom-right sweep
    g2 = sm(d2, px) * (x + y > 1)
    img = img*(1-0.45*g2[..., None]) + np.array([255, 8, 8], np.float32)*0.45*g2[..., None]
    return img

def icon(size, full_bleed, k_height_frac):
    # background: whole clean card squeezed to a square (keeps the diagonal light and the gloss sweeps)
    b = synth_bg(size)
    sc = (size*k_height_frac) / (ky1-ky0)
    cx = (kx0+kx1)/2; cy = (ky0+ky1)/2
    # place the K (with its shadow) centred on the glyph itself
    M = np.float32([[sc, 0, size/2 - cx*sc], [0, sc, size/2 - cy*sc]])
    warp = lambda a, bv: cv2.warpAffine(a, M, (size, size), flags=cv2.INTER_LANCZOS4 if sc > 1 else cv2.INTER_AREA, borderMode=cv2.BORDER_CONSTANT, borderValue=bv)
    A = np.clip(warp(alpha.astype(np.float32), 0), 0, 1)[..., None]
    a2 = A[..., 0]
    blur = cv2.GaussianBlur(a2, (0, 0), size*0.022)
    blur = np.roll(blur, int(size*0.018), axis=0)          # soft drop shadow under the K, like the original
    Sh = (1 - 0.5*blur)[..., None]
    L = np.float32([247, 247, 248])
    img = b*Sh*(1-A) + L*A
    rgba = np.dstack([img.clip(0, 255), np.full((size, size), 255.0)])
    if not full_bleed: rgba[:, :, 3] = rrect(size, size, round(size*0.225))*255
    return Image.fromarray(rgba.astype(np.uint8), 'RGBA')

for size in (1024, 512, 192, 180, 48, 32):
    icon(size, False, 0.56).save(f'{out}/kovo-icon-{size}.png')
icon(512, True, 0.42).save(f'{out}/icon-maskable.png')
icon(1024, True, 0.42).save(f'{out}/kovo-icon-android-foreground-full.png')

# --- full logo: the original card + the name line under KOVO ---------------
yy, xx = np.mgrid[0:H, 0:W]
edge = (np.minimum(np.minimum(xx, W-1-xx), np.minimum(yy, H-1-yy)) < 14) | (rrect(W, H, 300) < 1)
a_card = np.where(edge, np.clip((o[:, :, 0]-25)/70, 0, 1), 1.0)
card = np.dstack([o, a_card*255]).astype(np.uint8)
card = Image.fromarray(card, 'RGBA')
gothic_b = 'C:/Windows/Fonts/GOTHICB.TTF'; gothic = 'C:/Windows/Fonts/GOTHIC.TTF'
words = ['Khaled', 'Okbaa', 'Voice', 'Over', 'the', 'Mountains']
size = 46
fb = ImageFont.truetype(gothic_b, size); fr = ImageFont.truetype(gothic, size)
track = 3
def wlen(text, f): return sum(f.getlength(ch) + track for ch in text) - track
parts = []
for w in words:
    if w[0] in 'KOV' and w != 'the': parts.append((w[0], fb)); parts.append((w[1:], fr))
    else: parts.append((w, fr))
    parts.append((' ', fr))
parts.pop()
total = sum(wlen(t, f) + track for t, f in parts) - track
wx0 = comps[0] and boxes[comps[0][1]-1][1].start; wx1 = max(boxes[i-1][1].stop for _, i in comps)
wy1 = max(boxes[i-1][0].stop for _, i in comps)
x = (wx0 + wx1)/2 - total/2; y = wy1 + 78
layer = Image.new('RGBA', card.size, (0, 0, 0, 0)); d = ImageDraw.Draw(layer)
shadow = Image.new('RGBA', card.size, (0, 0, 0, 0)); ds = ImageDraw.Draw(shadow)
for t, f in parts:
    for ch in t:
        col = (255, 255, 255, 255) if f is fb else (255, 255, 255, 225)
        d.text((x, y), ch, font=f, fill=col); ds.text((x, y+5), ch, font=f, fill=(60, 0, 0, 150))
        x += f.getlength(ch) + track
    x += track
# thin rule between the wordmark and the line
rw = 140; cxm = (wx0+wx1)/2; ry = wy1 + 50
d.rounded_rectangle([cxm-rw/2, ry, cxm+rw/2, ry+4], 2, fill=(255, 255, 255, 170))
shadow = shadow.filter(ImageFilter.GaussianBlur(6))
full = Image.alpha_composite(Image.alpha_composite(card, shadow), layer)
full.save(out+'/kovo-logo-full.png')
Image.alpha_composite(card, Image.new('RGBA', card.size, (0,0,0,0))).save(out+'/kovo-logo.png')
print('done')
