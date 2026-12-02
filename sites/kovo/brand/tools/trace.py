import sys, json, numpy as np, cv2
from PIL import Image
o = np.asarray(Image.open(sys.argv[1]).convert('RGB')).astype(np.float32)
G = o[:, :, 1]
m = np.clip((G - 40) / (220 - 40), 0, 1)                     # letter coverage (white over red)
from scipy import ndimage as nd
lab, n = nd.label(m > 0.5); sizes = nd.sum(m > 0.5, lab, range(1, n+1))
keep = np.isin(lab, [i+1 for i, s in enumerate(sizes) if s > 2000])
keep = nd.binary_dilation(keep, iterations=3)
m = m * keep
up = cv2.resize(m, None, fx=4, fy=4, interpolation=cv2.INTER_CUBIC)
up = cv2.GaussianBlur(up, (0, 0), 2)
b = (up > 0.5).astype(np.uint8)
cs, hier = cv2.findContours(b, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
ys, xs = np.where(b); x0, y0 = xs.min()/4, ys.min()/4; x1, y1 = (xs.max()+1)/4, (ys.max()+1)/4
def path(c):
    c = cv2.approxPolyDP(c, 1.6, True)[:, 0, :] / 4.0
    return 'M' + ' '.join(f'{x - x0:.1f} {y - y0:.1f}' for x, y in c) + 'Z'
# split per letter by x (K first)
letters = []
for i, c in enumerate(cs):
    if hier[0][i][3] != -1: continue
    d = path(c); ch = hier[0][i][2]
    while ch != -1: d += path(cs[ch]); ch = hier[0][ch][0]
    letters.append((cv2.boundingRect(c)[0], d))
letters.sort()
json.dump({'w': round(x1-x0, 1), 'h': round(y1-y0, 1), 'letters': [d for _, d in letters],
           'kw': round(cv2.boundingRect(cs[[i for i in range(len(cs)) if hier[0][i][3] == -1][0]])[2]/4, 1)}, open(sys.argv[2], 'w'))
print('size', x1-x0, y1-y0, 'letters', len(letters), 'chars', sum(len(d) for _, d in letters))
