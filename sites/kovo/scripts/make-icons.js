// Draws the KOVO app icons as PNG (no image libraries):  node scripts/make-icons.js
// Same picture as public/icon.svg: gradient tile with two interlocking rings.
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const STOPS = [[0, [0x5b, 0x4b, 0xff]], [0.45, [0x7b, 0x5c, 0xff]], [1, [0x12, 0xc2, 0xa6]]];
const grad = (t) => {
  for (let i = 1; i < STOPS.length; i++) if (t <= STOPS[i][0]) {
    const [a, ca] = STOPS[i - 1], [b, cb] = STOPS[i], k = (t - a) / (b - a);
    return ca.map((v, j) => v + (cb[j] - v) * k);
  }
  return STOPS.at(-1)[1];
};

function render(size, { radius = 120, pad = 0, full = false }) {
  const S = 4, px = Buffer.alloc(size * size * 4);
  const scale = 512 / size;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
      const X = (x + (sx + 0.5) / S) * scale, Y = (y + (sy + 0.5) / S) * scale;
      // tile
      let inTile = true;
      if (!full) {
        const cx = Math.min(Math.max(X, radius), 512 - radius), cy = Math.min(Math.max(Y, radius), 512 - radius);
        inTile = (X - cx) ** 2 + (Y - cy) ** 2 <= radius * radius;
      }
      if (!inTile) continue;
      let c = grad((X + Y) / 1024);
      // rings (scaled towards the centre for the maskable safe zone)
      const k = 1 - pad, u = 256 + (X - 256) / k, v = 256 + (Y - 256) / k;
      const d1 = Math.hypot(u - 200, v - 256), d2 = Math.hypot(u - 312, v - 256);
      if (Math.abs(d1 - 88) <= 18) c = [255, 255, 255];
      else if (Math.abs(d2 - 88) <= 18) c = c.map((ch) => ch + (255 - ch) * 0.75);
      r += c[0]; g += c[1]; b += c[2]; a += 255;
    }
    const n = S * S, i = (y * size + x) * 4, al = a / n;
    if (al) { px[i] = r / (a / 255); px[i + 1] = g / (a / 255); px[i + 2] = b / (a / 255); }
    px[i + 3] = al;
  }
  return png(size, px);
}

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (const byte of buf) { c = (crc ^ byte) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, px) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

fs.writeFileSync(path.join(OUT, 'icon-192.png'), render(192, {}));
fs.writeFileSync(path.join(OUT, 'icon-512.png'), render(512, {}));
fs.writeFileSync(path.join(OUT, 'icon-maskable.png'), render(512, { full: true, pad: 0.22 }));
console.log('icons written to', OUT);
