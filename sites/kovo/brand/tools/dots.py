import sys, re, numpy as np
from PIL import Image
def dots(png, vb, pitch, r, out, extra='', bg=''):
    a = np.asarray(Image.open(png).convert('RGBA')).astype(np.float32)
    vx, vy, vw, vh = vb
    H, W = a.shape[:2]; sx, sy = vw / W, vh / H
    rows, cols = int(H // pitch), int(W // pitch)
    offx, offy = (W - cols*pitch)/2, (H - rows*pitch)/2
    cs = []
    for j in range(rows):
        for i in range(cols):
            x0, y0 = int(offx + i*pitch), int(offy + j*pitch)
            cell = a[y0:y0+int(pitch), x0:x0+int(pitch)]
            rgb = cell[..., :3]; al = cell[..., 3]/255
            red = ((rgb[..., 0] > 150) & (rgb[..., 1] < 90)) * al
            grn = ((rgb[..., 1] > 120) & (rgb[..., 0] < 90)) * al
            fr, fg = red.mean(), grn.mean()
            if max(fr, fg) < 0.34: continue
            cls = 'r' if fr >= fg else 'g'
            cx, cy = vx + (x0 + pitch/2)*sx, vy + (y0 + pitch/2)*sy
            cs.append(f'<circle class="{cls} d{i % 12}" cx="{cx:.1f}" cy="{cy:.1f}" r="{r}"/>')
    delays = ''.join(f'.d{k}{{animation-delay:{-1.6 + k*0.11:.2f}s}}' for k in range(12))
    style = ('<style>.r{fill:#d70015}.g{fill:#16a34a}circle{transform-box:fill-box;transform-origin:center;'
             'animation:p 1.6s ease-in-out infinite}@keyframes p{0%,100%{opacity:.25;transform:scale(.55)}50%{opacity:1;transform:scale(1)}}'
             '@media (prefers-reduced-motion:reduce){circle{animation:none;opacity:.8}}' + delays + extra + '</style>')
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vx} {vy} {vw} {vh}" role="img" aria-label="KOVO">{style}{bg}{"".join(cs)}</svg>\n'
    open(out, 'w').write(svg); print(out, len(cs), 'dots', len(svg), 'bytes')
v = sys.argv[1]
vb = [float(x) for x in re.search(r'viewBox="([^"]+)"', open(v + '/logo.svg').read()).group(1).split()]
dots(v + '/logo.png', vb, 21, 8, v + '/logo-dots.svg')
dots(v + '/icon-512.png', [0, 0, 512, 512], 40, 15.5, v + '/icon-dots.svg',
     bg='<rect x="1" y="1" width="510" height="510" rx="114" fill="#fff" stroke="#e5e7eb" stroke-width="2"/>')
