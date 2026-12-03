import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import { get, run, all } from './db.js';
import { now, str } from './util.js';

// Push to the KOVO Android app through Firebase Cloud Messaging (FCM HTTP v1), so a phone rings and
// shows message alerts even when KOVO is closed and the screen is off.
// What a push carries: who is calling or writing (their KOVO name) and an id. Never the message text:
// that stays end-to-end encrypted; the app opens KOVO, which fetches and decrypts it.
//
// Turned on by FIREBASE_SERVICE_ACCOUNT=/var/lib/kovo/secrets/firebase-service-account.json
// (Firebase console › Project settings › Service accounts › Generate new private key).

let account = null, token = null, tokenExp = 0, warned = false;

let lastLook = 0;
function loadAccount() {
  if (account) return account;
  const file = config.firebaseServiceAccount || path.join(config.dataDir, 'secrets', 'firebase-service-account.json');
  if (Date.now() - lastLook < 60_000) return null;          // look for the file at most once a minute
  lastLook = Date.now();
  if (!fs.existsSync(file)) return null;
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (j.client_email && j.private_key && j.project_id) account = j;
  } catch (e) { if (!warned) { warned = true; console.error(new Date().toISOString(), 'push: cannot read service account:', e.message); } }
  return account;
}
export const pushReady = () => !!loadAccount();

const b64u = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

async function accessToken() {
  if (token && Date.now() < tokenExp - 60_000) return token;
  const a = loadAccount(), iat = Math.floor(Date.now() / 1000);
  const head = b64u({ alg: 'RS256', typ: 'JWT' });
  const body = b64u({ iss: a.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat, exp: iat + 3600 });
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), a.private_key).toString('base64url');
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${body}.${sig}` }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error('token: ' + (j.error_description || j.error || r.status));
  token = j.access_token; tokenExp = Date.now() + (j.expires_in || 3600) * 1000;
  return token;
}

async function sendOne(tok, data, ttlSec) {
  const a = loadAccount();
  const r = await fetch(`https://fcm.googleapis.com/v1/projects/${a.project_id}/messages:send`, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + await accessToken(), 'content-type': 'application/json' },
    body: JSON.stringify({ message: { token: tok, data, android: { priority: 'HIGH', ttl: ttlSec + 's' } } }),
  });
  if (r.ok) return true;
  const j = await r.json().catch(() => ({}));
  const code = j.error?.details?.find?.((d) => d.errorCode)?.errorCode || j.error?.status;
  // Forget a phone only when Firebase says the app is gone from it (not for a refused message).
  if (r.status === 404 || code === 'UNREGISTERED') run('DELETE FROM push_tokens WHERE token = ?', tok);
  else console.error(new Date().toISOString(), 'push', r.status, code || '', (j.error?.message || '').slice(0, 120));
  return false;
}

// data values must be strings. skipDevices: devices that already got it over their open connection.
export function pushToUser(userId, data, { ttl = 3600, skipDevices = [] } = {}) {
  if (!pushReady()) return;
  // Firebase refuses the whole message if a key is one of its own words (from, message_type, google.*, gcm.*).
  const reserved = (k) => k === 'from' || k === 'message_type' || /^(google|gcm)/i.test(k);
  const d = Object.fromEntries(Object.entries({ ...data, ts: String(now()) }).filter(([k]) => !reserved(k)).map(([k, v]) => [k, String(v ?? '')]));
  const rows = all('SELECT token, device_id FROM push_tokens WHERE user_id = ?', userId).filter((r) => !skipDevices.includes(r.device_id));
  for (const r of rows) sendOne(r.token, d, ttl).catch((e) => console.error(new Date().toISOString(), 'push', e.message));
}

export function registerToken(ctx, b) {
  const tok = str(b.token, 400);
  if (!/^[\w:\-.]{20,400}$/.test(tok)) return { ok: false };
  const device = str(b.device, 40);
  run(`INSERT INTO push_tokens (token, user_id, device_id, platform, created_at, last_seen) VALUES (?,?,?,?,?,?)
    ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id, device_id = excluded.device_id, last_seen = excluded.last_seen`,
  tok, ctx.user.id, device, 'android', now(), now());
  return { ok: true, push: pushReady() };
}

export function forgetToken(ctx, b) {
  run('DELETE FROM push_tokens WHERE token = ? AND user_id = ?', str(b.token, 400), ctx.user.id);
  return { ok: true };
}

export const nameOf = (userId) => get('SELECT name, username FROM users WHERE id = ?', userId) || { name: '', username: '' };
