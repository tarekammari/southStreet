// KOVO end-to-end encryption (runs on the device; the same file is tested in Node).
//
// Each device owns two P-256 key pairs made on the device and never exported:
//   ECDH  – to receive: envelopes are sealed to this public key;
//   ECDSA – to sign: every envelope proves which device wrote it.
// Sealing one payload for one device:
//   ephemeral ECDH key  →  shared secret with the receiver's ECDH key
//   HKDF-SHA256(secret, salt = ephemeral public key, info = "KOVO-1|from|to")  →  AES-256-GCM key
//   payload compressed (deflate) when that makes it smaller, then encrypted; header used as AAD
//   ECDSA signature over header + ciphertext.
// Wire format (base64url):  ver(1) flags(1) ephPub(65) iv(12) | sig(64) | ciphertext+tag
// A fresh ephemeral key per envelope means a leaked envelope key opens that envelope only.

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder(), dec = new TextDecoder();
const VERSION = 1, F_DEFLATE = 1;
const HEAD = 1 + 1 + 65 + 12;

export const b64u = (buf) => {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export const unb64u = (s) => {
  const bin = atob(String(s).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

async function pipe(bytes, stream) {
  const s = new Blob([bytes]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(s).arrayBuffer());
}
export const deflate = (b) => pipe(b, new CompressionStream('deflate-raw'));
export const inflate = (b) => pipe(b, new DecompressionStream('deflate-raw'));

const ECDH = { name: 'ECDH', namedCurve: 'P-256' };
const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' };

export async function newDeviceKeys() {
  const ecdh = await subtle.generateKey(ECDH, false, ['deriveBits']);
  const sign = await subtle.generateKey(ECDSA, false, ['sign', 'verify']);
  return {
    ecdh, sign,
    ecdhPub: b64u(await subtle.exportKey('raw', ecdh.publicKey)),
    signPub: b64u(await subtle.exportKey('raw', sign.publicKey)),
  };
}

const keyCache = new Map();
async function importPub(raw, alg) {
  const k = alg.name + raw;
  let key = keyCache.get(k);
  if (!key) {
    key = await subtle.importKey('raw', unb64u(raw), alg, false, alg.name === 'ECDH' ? [] : ['verify']);
    if (keyCache.size > 500) keyCache.clear();
    keyCache.set(k, key);
  }
  return key;
}

async function aesKey(shared, salt, info) {
  const ikm = await subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode(info) }, ikm, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** Seal bytes (or an object, sent as JSON) for one receiving device. */
export async function seal(payload, { toEcdhPub, signKey, from, to }) {
  let plain = payload instanceof Uint8Array ? payload : enc.encode(JSON.stringify(payload));
  let flags = 0;
  if (plain.length > 120) {
    const z = await deflate(plain);
    if (z.length < plain.length) { plain = z; flags |= F_DEFLATE; }
  }
  const eph = await subtle.generateKey(ECDH, true, ['deriveBits']);
  const ephPub = new Uint8Array(await subtle.exportKey('raw', eph.publicKey));
  const shared = await subtle.deriveBits({ name: 'ECDH', public: await importPub(toEcdhPub, ECDH) }, eph.privateKey, 256);
  const key = await aesKey(shared, ephPub, `KOVO-1|${from}|${to}`);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const head = concat(Uint8Array.of(VERSION, flags), ephPub, iv);
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: head }, key, plain));
  const sig = new Uint8Array(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signKey, concat(head, ct)));
  return b64u(concat(head, sig, ct));
}

/** Open an envelope sealed for this device. Throws if it was altered or not signed by `fromSignPub`. */
export async function open(sealed, { ecdhKey, fromSignPub, from, to, json = true }) {
  const all = unb64u(sealed);
  if (all.length < HEAD + 64 + 16 || all[0] !== VERSION) throw new Error('bad_envelope');
  const head = all.subarray(0, HEAD), sig = all.subarray(HEAD, HEAD + 64), ct = all.subarray(HEAD + 64);
  const ok = await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, await importPub(fromSignPub, ECDSA), sig, concat(head, ct));
  if (!ok) throw new Error('bad_signature');
  const ephPub = head.subarray(2, 67), iv = head.subarray(67, HEAD);
  const shared = await subtle.deriveBits({ name: 'ECDH', public: await subtle.importKey('raw', ephPub, ECDH, false, []) }, ecdhKey, 256);
  const key = await aesKey(shared, ephPub, `KOVO-1|${from}|${to}`);
  let plain = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv, additionalData: head }, key, ct));
  if (head[1] & F_DEFLATE) plain = await inflate(plain);
  return json ? JSON.parse(dec.decode(plain)) : plain;
}

// ---- files (photos, voice notes): one random key per file, sent inside the sealed message ----

export async function encryptFile(bytes) {
  const raw = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const key = await subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
  return { data: concat(iv, ct), key: b64u(raw) };
}

export async function decryptFile(data, keyB64) {
  const key = await subtle.importKey('raw', unb64u(keyB64), 'AES-GCM', false, ['decrypt']);
  const b = new Uint8Array(data);
  return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12) }, key, b.subarray(12)));
}

// ---- safety code: both people compare it (in person or on a call) to rule out a man in the middle ----

export async function safetyCode(signPubsA, signPubsB) {
  const side = async (keys) => new Uint8Array(await subtle.digest('SHA-256', enc.encode([...keys].sort().join('.'))));
  const [a, b] = [await side(signPubsA), await side(signPubsB)];
  const [x, y] = b64u(a) < b64u(b) ? [a, b] : [b, a];
  const h = new Uint8Array(await subtle.digest('SHA-256', concat(x, y)));
  const groups = [];
  for (let i = 0; i < 12; i++) groups.push(String(((h[i * 2] << 8) | h[i * 2 + 1]) % 100000).padStart(5, '0'));
  return groups;
}
