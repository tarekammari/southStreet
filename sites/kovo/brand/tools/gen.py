import sys, json, re, os
g = json.load(open(sys.argv[1])); out = sys.argv[2]
RED, GREEN, INK = '#d70015', '#16a34a', '#4b5563'
HAND = ('M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20'
        'c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z')
W, H = g['w'], g['h']
word = f'<g fill="{RED}">' + ''.join(f'<path fill-rule="evenodd" d="{d}"/>' for d in g['letters']) + '</g>'
# the call mark: big handset inside a green ring, right of the word
CX, CY, R, SW = W + 70 + 150, H / 2, 139, 22
mark = (f'<circle cx="{CX}" cy="{CY:.1f}" r="{R}" fill="none" stroke="{GREEN}" stroke-width="{SW}"/>'
        f'<path fill="{GREEN}" transform="translate({CX - 12*9.4:.1f} {CY - 12*9.4:.1f}) scale(9.4)" d="{HAND}"/>')
CW = CX + 150 + 11            # composition width
top, bot = CY - 150 - 11, CY + 150 + 11
def svg(vb, body, label='KOVO'): return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vb}" role="img" aria-label="{label}">{body}</svg>\n'
comp = word + mark
open(f'{out}/logo.svg', 'w').write(svg(f'-4 {top:.0f} {CW+8:.0f} {bot-top:.0f}', comp))
# card
CWD, CHT = 1960, 720
ox, oy = (CWD - CW) / 2, (CHT - (bot - top)) / 2 - top
card = (f'<defs><filter id="s" x="-5%" y="-5%" width="110%" height="120%"><feDropShadow dx="0" dy="10" stdDeviation="16" flood-color="#0f172a" flood-opacity=".10"/></filter></defs>'
        f'<rect x="20" y="10" width="{CWD-40}" height="{CHT-40}" rx="110" fill="#fff" stroke="#e5e7eb" stroke-width="3" filter="url(#s)"/>'
        f'<g transform="translate({ox:.1f} {oy-5:.1f}) scale(1)">{comp}</g>')
open(f'{out}/kovo-logo.svg', 'w').write(svg(f'0 0 {CWD} {CHT}', card))
FONT = "Century Gothic, Futura, Avenir Next, Segoe UI, Arial, sans-serif"
BY, BH = CHT + 8, 270            # green name band under the card, same width as the card (outside it)
TUCK = 380                       # the band starts behind the card and comes out under it
bx0, bx1, by0, by1, br = 20, CWD - 20, BY - TUCK, BY + BH, 80     # square top corners, rounded bottom corners
full = (f'<path fill="{GREEN}" d="M{bx0} {by0}H{bx1}V{by1 - br}A{br} {br} 0 0 1 {bx1 - br} {by1}H{bx0 + br}A{br} {br} 0 0 1 {bx0} {by1 - br}Z"/>' + card +
        f'<text x="{CWD/2}" y="{BY + 124}" text-anchor="middle" font-family="{FONT}" font-weight="700" font-size="88" letter-spacing="15" fill="#fff">KHALED OKBAA VOICE OVER</text>'
        f'<text x="{CWD/2}" y="{BY + 220}" text-anchor="middle" font-family="{FONT}" font-weight="700" font-size="64" letter-spacing="24" fill="#fff">THE MOUNTAINS</text>')
open(f'{out}/kovo-logo-full.svg', 'w').write(svg(f'0 0 {CWD} {BY + BH + 4}', full))
# icon: red K on white, green call badge
kd = g['letters'][0]
nums = [float(v) for v in re.findall(r'-?\d+\.?\d*', kd)]; xs, ys = nums[0::2], nums[1::2]
kw, kh = max(xs) - min(xs), max(ys) - min(ys)
def icon(full_bleed, scale):
    s = 280 / kh * scale
    kx, ky = 246 - kw * s / 2, 256 - kh * s / 2
    bg = '<rect width="512" height="512" fill="#fff"/>' if full_bleed else '<rect x="1" y="1" width="510" height="510" rx="114" fill="#fff" stroke="#e5e7eb" stroke-width="2"/>'
    bx, by, br = 256 + 140*scale, 256 + 140*scale, 74*scale
    badge = (f'<circle cx="{bx:.1f}" cy="{by:.1f}" r="{br+12*scale:.1f}" fill="#fff"/><circle cx="{bx:.1f}" cy="{by:.1f}" r="{br:.1f}" fill="{GREEN}"/>'
             f'<path fill="#fff" transform="translate({bx - 12*4.6*scale:.1f} {by - 12*4.6*scale:.1f}) scale({4.6*scale:.2f})" d="{HAND}"/>')
    return svg('0 0 512 512', bg + f'<path fill="{RED}" fill-rule="evenodd" transform="translate({kx:.1f} {ky:.1f}) scale({s:.4f})" d="{kd}"/>' + badge)
open(f'{out}/icon.svg', 'w').write(icon(False, 1))
open(f'{out}/icon-maskable.svg', 'w').write(icon(True, 0.78))
print('ok', CW, bot - top)
