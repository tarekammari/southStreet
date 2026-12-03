import fs from 'node:fs';
import zlib from 'node:zlib';
import net from 'node:net';

// IP → country, from the free "IP to Country Lite" CSV by DB-IP (https://db-ip.com, CC BY 4.0),
// downloaded by deploy/install.sh into DATA_DIR/geo/ and refreshed monthly.
// Only used to decide where the Super Admin dashboard may be opened from. If the file is
// missing the country is unknown and the dashboard stays closed (fail closed).

let v4s = new Uint32Array(0), v4e = new Uint32Array(0), v4c = [];
let v6s = [], v6e = [], v6c = [];
let loadedFrom = '';

const v4num = (ip) => ip.split('.').reduce((n, p) => n * 256 + Number(p), 0) >>> 0;
function v6num(ip) {
  const [head, tail = ''] = ip.split('::');
  const h = head ? head.split(':') : [], t = ip.includes('::') ? (tail ? tail.split(':') : []) : [];
  if (h.length && h[h.length - 1].includes('.')) return null;
  const parts = [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
  return parts.reduce((n, p) => (n << 16n) + BigInt(parseInt(p || '0', 16)), 0n);
}

export function loadGeo(file) {
  if (!file || !fs.existsSync(file)) return false;
  let text = fs.readFileSync(file);
  if (file.endsWith('.gz')) text = zlib.gunzipSync(text);
  const a4 = [], a6 = [];
  for (const line of text.toString('utf8').split('\n')) {
    const [s, e, c] = line.trim().split(',');
    if (!c) continue;
    if (s.includes(':')) { const x = v6num(s), y = v6num(e); if (x !== null && y !== null) a6.push([x, y, c]); }
    else a4.push([v4num(s), v4num(e), c]);
  }
  a4.sort((x, y) => x[0] - y[0]);
  a6.sort((x, y) => (x[0] < y[0] ? -1 : 1));
  v4s = Uint32Array.from(a4, (r) => r[0]); v4e = Uint32Array.from(a4, (r) => r[1]); v4c = a4.map((r) => r[2]);
  v6s = a6.map((r) => r[0]); v6e = a6.map((r) => r[1]); v6c = a6.map((r) => r[2]);
  loadedFrom = file;
  return true;
}

function search(starts, ends, codes, n) {
  let lo = 0, hi = starts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] > n) hi = mid - 1;
    else if (ends[mid] < n) lo = mid + 1;
    else return codes[mid];
  }
  return '';
}

export function countryOf(ip) {
  ip = String(ip || '').replace(/^::ffff:/, '');
  if (net.isIPv4(ip)) return search(v4s, v4e, v4c, v4num(ip));
  if (net.isIPv6(ip)) { const n = v6num(ip); return n === null ? '' : search(v6s, v6e, v6c, n); }
  return '';
}

export const geoStatus = () => ({ loaded: !!loadedFrom, ranges: v4s.length + v6s.length });
