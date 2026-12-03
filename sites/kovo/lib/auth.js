import crypto from 'node:crypto';
import { config } from './config.js';
import { get, run, all, audit } from './db.js';
import { assignUsername } from './usernames.js';
import { countryOf } from './geo.js';
import { rid, sha256, now, cookie, fail, deviceLabel, rateLimit, str } from './util.js';

const SESSION_COOKIE = config.secure ? '__Host-kovo_sid' : 'kovo_sid';
const OAUTH_COOKIE = config.secure ? '__Host-kovo_oauth' : 'kovo_oauth';
const SESSION_DAYS = 60;

// ---------- sessions (the cookie holds a random token; the database only its hash) ----------

export function createSession(ctx, userId, via) {
  const token = rid(32), t = now(), country = countryOf(ctx.ip);
  run('INSERT INTO sessions (id_hash, user_id, created_at, expires_at, last_seen, ua, ip, country, via) VALUES (?,?,?,?,?,?,?,?,?)',
    sha256(token), userId, t, t + SESSION_DAYS * 864e5, t, str(ctx.req.headers['user-agent'], 300), ctx.ip, country, via);
  run('UPDATE users SET last_seen = ? WHERE id = ?', t, userId);
  ctx.setCookie(cookie(SESSION_COOKIE, token, { maxAge: SESSION_DAYS * 86400, secure: config.secure }));
  audit(userId, `login_${via}`, deviceLabel(ctx.req.headers['user-agent']), ctx.ip, country);
}

export function loadSession(ctx) {
  const token = ctx.cookies[SESSION_COOKIE];
  if (!token || token.length > 100) return;
  const h = sha256(token);
  const s = get('SELECT * FROM sessions WHERE id_hash = ?', h);
  if (!s) return;
  const t = now();
  if (s.expires_at < t) { run('DELETE FROM sessions WHERE id_hash = ?', h); return; }
  const user = get('SELECT * FROM users WHERE id = ?', s.user_id);
  if (!user || user.disabled) return;
  if (t - s.last_seen > 600_000) {
    run('UPDATE sessions SET last_seen = ?, expires_at = ?, ip = ? WHERE id_hash = ?', t, t + SESSION_DAYS * 864e5, ctx.ip, h);
    run('UPDATE users SET last_seen = ? WHERE id = ?', t, user.id);
  }
  // The Super Admin is whoever holds the configured e-mail — nobody can be promoted from inside the app.
  user.is_super = config.superAdmins.has(user.email) ? 1 : 0;
  ctx.user = user;
  ctx.session = s;
}

export function logout(ctx) {
  if (ctx.session) run('DELETE FROM sessions WHERE id_hash = ?', ctx.session.id_hash);
  ctx.setCookie(cookie(SESSION_COOKIE, '', { maxAge: 0, secure: config.secure }));
}

export function listSessions(userId, currentHash) {
  return all('SELECT id_hash, created_at, last_seen, ua, ip, country, via FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen DESC', userId, now())
    .map((s) => ({ id: s.id_hash.slice(0, 16), device: deviceLabel(s.ua), country: s.country, created_at: s.created_at, last_seen: s.last_seen, current: s.id_hash === currentHash }));
}

export function revokeSession(userId, idPrefix) {
  const hit = all('SELECT id_hash FROM sessions WHERE user_id = ?', userId).find((r) => r.id_hash.slice(0, 16) === idPrefix);
  if (hit) run('DELETE FROM sessions WHERE id_hash = ?', hit.id_hash);
  return !!hit;
}

// ---------- accounts ----------

export function upsertUser({ sub, email, name, picture }) {
  email = email.toLowerCase();
  const t = now();
  let user = (sub && get('SELECT * FROM users WHERE google_sub = ?', sub)) || get('SELECT * FROM users WHERE email = ?', email);
  if (!user) {
    const id = 'k' + rid(9);
    run('INSERT INTO users (id, google_sub, email, name, picture, created_at) VALUES (?,?,?,?,?,?)', id, sub || null, email, str(name, 60), str(picture, 400), t);
    audit(id, 'signup', email);
    assignUsername(get('SELECT * FROM users WHERE id = ?', id));
    return get('SELECT * FROM users WHERE id = ?', id);
  }
  run('UPDATE users SET google_sub = COALESCE(google_sub, ?), name = CASE WHEN name = \'\' THEN ? ELSE name END, picture = ? WHERE id = ?',
    sub || null, str(name, 60), str(picture, 400) || user.picture, user.id);
  return get('SELECT * FROM users WHERE id = ?', user.id);
}

export function acceptTerms(ctx, version) {
  if (Number(version) !== config.termsVersion) fail(400, 'terms_version');
  run('UPDATE users SET terms_version = ?, terms_at = ?, terms_ip = ? WHERE id = ?', config.termsVersion, now(), ctx.ip, ctx.user.id);
  audit(ctx.user.id, 'terms_accepted', `v${config.termsVersion}`, ctx.ip, countryOf(ctx.ip));
  return { ok: true };
}

// ---------- Google sign-in (authorization code + PKCE) ----------

const sign = (v) => crypto.createHmac('sha256', config.secret).update(v).digest('base64url');
const safeNext = (n) => (typeof n === 'string' && /^\/(?!\/)[\w\-./?=&#%]*$/.test(n) ? n : '/');
const redirectUri = () => `${config.publicUrl}/auth/google/callback`;

export function googleStart(ctx) {
  if (!config.googleClientId) fail(503, 'google_not_configured');
  rateLimit('oauth:' + ctx.ip, 30, 600_000);
  const state = rid(16), verifier = rid(32);
  const app = ctx.url.searchParams.get('app') === '1' ? 1 : 0;   // started from the KOVO Android app
  const payload = Buffer.from(JSON.stringify({ s: state, v: verifier, n: safeNext(ctx.url.searchParams.get('next')), t: now(), a: app })).toString('base64url');
  ctx.setCookie(cookie(OAUTH_COOKIE, `${payload}.${sign(payload)}`, { maxAge: 600, secure: config.secure }));
  const q = new URLSearchParams({
    client_id: config.googleClientId, redirect_uri: redirectUri(), response_type: 'code', scope: 'openid email profile',
    state, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', prompt: 'select_account',
  });
  ctx.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${q}`);
}

let jwks = { keys: [], fetched: 0 };
async function googleKey(kid) {
  if (!jwks.keys.find((k) => k.kid === kid) || now() - jwks.fetched > 6 * 3600_000) {
    const r = await fetch('https://www.googleapis.com/oauth2/v3/certs', { signal: AbortSignal.timeout(8000) });
    if (!r.ok) fail(502, 'google_keys');
    jwks = { keys: (await r.json()).keys || [], fetched: now() };
  }
  const k = jwks.keys.find((x) => x.kid === kid);
  if (!k) fail(401, 'google_bad_key');
  return crypto.createPublicKey({ key: k, format: 'jwk' });
}

async function verifyGoogleIdToken(idToken) {
  const [h, p, s] = String(idToken).split('.');
  if (!h || !p || !s) fail(401, 'bad_token');
  const header = JSON.parse(Buffer.from(h, 'base64url').toString());
  if (header.alg !== 'RS256') fail(401, 'bad_token');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), await googleKey(header.kid), Buffer.from(s, 'base64url'));
  if (!ok) fail(401, 'bad_signature');
  const c = JSON.parse(Buffer.from(p, 'base64url').toString());
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(c.iss)) fail(401, 'bad_issuer');
  if (c.aud !== config.googleClientId) fail(401, 'bad_audience');
  if (!c.exp || c.exp * 1000 < now() - 60_000) fail(401, 'expired');
  if (!c.email || c.email_verified !== true) fail(401, 'email_not_verified');
  return c;
}

export async function googleCallback(ctx) {
  const raw = ctx.cookies[OAUTH_COOKIE] || '';
  ctx.setCookie(cookie(OAUTH_COOKIE, '', { maxAge: 0, secure: config.secure }));
  const [payload, mac] = raw.split('.');
  const good = payload && mac && sign(payload).length === mac.length && crypto.timingSafeEqual(Buffer.from(sign(payload)), Buffer.from(mac));
  if (!good) return ctx.redirect('/?e=state');
  const st = JSON.parse(Buffer.from(payload, 'base64url').toString());
  const q = ctx.url.searchParams;
  if (q.get('error') || st.s !== q.get('state') || now() - st.t > 600_000) return ctx.redirect('/?e=cancelled');
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: config.googleClientId, client_secret: config.googleClientSecret, code: q.get('code') || '',
      code_verifier: st.v, grant_type: 'authorization_code', redirect_uri: redirectUri() }),
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) return ctx.redirect('/?e=google');
  const c = await verifyGoogleIdToken((await r.json()).id_token);
  const user = upsertUser({ sub: c.sub, email: c.email, name: c.name || c.email.split('@')[0], picture: c.picture || '' });
  if (user.disabled) return ctx.redirect('/?e=disabled');
  // Started in the Android app: Google's page ran in the phone's browser, so hand a one-time link
  // (15 min, single use) back to the app, addressed to its package so no other app can take it.
  if (st.a) {
    const t = new URL(createLoginLink(user.email)).searchParams.get('t');
    return ctx.redirect(`intent://auth?t=${t}#Intent;scheme=kovo;package=${config.androidPackage};end`);
  }
  createSession(ctx, user.id, 'google');
  ctx.redirect(st.n);
}

// One-time sign-in link made only on the server (`npm run login-link -- <email>`): 15 minutes, single use.
export function createLoginLink(email) {
  email = str(email, 120).toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('bad email');
  const token = rid(32), t = now();
  run('DELETE FROM login_links WHERE expires_at < ?', t - 864e5);
  run('INSERT INTO login_links (token_hash, email, created_at, expires_at) VALUES (?,?,?,?)', sha256(token), email, t, t + 15 * 60_000);
  return `${config.publicUrl}/auth/link?t=${token}`;
}

export function linkLogin(ctx) {
  rateLimit('link:' + ctx.ip, 10, 600_000);
  const token = str(ctx.url.searchParams.get('t'), 60);
  const row = token && get('SELECT * FROM login_links WHERE token_hash = ?', sha256(token));
  if (!row || row.used_at || row.expires_at < now()) return ctx.redirect('/?e=state');
  if (run('UPDATE login_links SET used_at = ? WHERE token_hash = ? AND used_at IS NULL', now(), row.token_hash).changes !== 1) return ctx.redirect('/?e=state');
  const user = upsertUser({ sub: null, email: row.email, name: row.email.split('@')[0], picture: '' });
  if (user.disabled) return ctx.redirect('/?e=disabled');
  createSession(ctx, user.id, 'link');
  ctx.redirect('/');
}

// Local testing only (DEV_LOGIN=1 and not production).
export function devLogin(ctx) {
  if (!config.devLogin) fail(404, 'not_found');
  const email = str(ctx.url.searchParams.get('email'), 120).toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) fail(400, 'email');
  const user = upsertUser({ sub: null, email, name: email.split('@')[0], picture: '' });
  createSession(ctx, user.id, 'dev');
  ctx.redirect(safeNext(ctx.url.searchParams.get('next')));
}
