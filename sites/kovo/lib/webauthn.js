import crypto from 'node:crypto';
import { config } from './config.js';
import { fail, rid, now } from './util.js';

// Minimal WebAuthn (security keys, Windows Hello, phone passkeys) for the Super Admin, ES256 only.
// Registration uses the browser's getPublicKey()/getAuthenticatorData(), so no CBOR parsing is needed.

const challenges = new Map(); // key -> { c, exp, kind }
setInterval(() => { const t = now(); for (const [k, v] of challenges) if (v.exp < t) challenges.delete(k); }, 60_000).unref();

export function newChallenge(key, kind) {
  const c = rid(32);
  challenges.set(key, { c, exp: now() + 120_000, kind });
  return c;
}

const b64 = (s) => Buffer.from(String(s || ''), 'base64url');
const rpHash = () => crypto.createHash('sha256').update(config.rpId).digest();

function checkClientData(key, kind, clientDataJSON) {
  const ch = challenges.get(key);
  challenges.delete(key);
  if (!ch || ch.exp < now() || ch.kind !== kind) fail(400, 'challenge_expired');
  let cd;
  try { cd = JSON.parse(b64(clientDataJSON).toString('utf8')); } catch { fail(400, 'client_data'); }
  if (cd.type !== (kind === 'reg' ? 'webauthn.create' : 'webauthn.get')) fail(400, 'client_data_type');
  if (cd.challenge !== ch.c) fail(400, 'challenge_mismatch');
  if (cd.origin !== config.origin) fail(400, 'origin_mismatch');
}

function checkAuthData(ad) {
  if (ad.length < 37 || !ad.subarray(0, 32).equals(rpHash())) fail(400, 'rp_mismatch');
  if (!(ad[32] & 0x01)) fail(400, 'user_not_present');
  return ad.readUInt32BE(33);
}

export function verifyRegistration(key, b) {
  checkClientData(key, 'reg', b.clientDataJSON);
  if (Number(b.publicKeyAlgorithm) !== -7) fail(400, 'alg_es256_only');
  checkAuthData(b64(b.authenticatorData));
  let pk;
  try { pk = crypto.createPublicKey({ key: b64(b.publicKey), format: 'der', type: 'spki' }); } catch { fail(400, 'public_key'); }
  if (pk.asymmetricKeyType !== 'ec') fail(400, 'public_key');
  const id = String(b.id || '');
  if (!/^[A-Za-z0-9_-]{16,1400}$/.test(id)) fail(400, 'credential_id');
  return { id, publicKey: b64(b.publicKey).toString('base64url') };
}

export function verifyAssertion(key, b, stored) {
  checkClientData(key, 'auth', b.clientDataJSON);
  const ad = b64(b.authenticatorData);
  const count = checkAuthData(ad);
  const data = Buffer.concat([ad, crypto.createHash('sha256').update(b64(b.clientDataJSON)).digest()]);
  const pk = crypto.createPublicKey({ key: b64(stored.public_key), format: 'der', type: 'spki' });
  if (!crypto.verify('sha256', data, pk, b64(b.signature))) fail(401, 'bad_signature');
  if (count !== 0 && count <= stored.sign_count) fail(401, 'cloned_key');
  return count;
}
