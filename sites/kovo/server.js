import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { config } from './lib/config.js';
import { openDb, get, run, all, audit, backup } from './lib/db.js';
import { loadGeo, countryOf } from './lib/geo.js';
import { HttpError, parseCookies, readJson, esc, str, now, fail, rateLimit } from './lib/util.js';
import * as auth from './lib/auth.js';
import * as relay from './lib/relay.js';
import { adminRoutes } from './lib/admin.js';
import { mailReady, sendMail, loginMail } from './lib/mail.js';
import { backfillUsernames } from './lib/usernames.js';
import { backfillNumbers, assignNumber } from './lib/numbers.js';
import * as pushes from './lib/push.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
openDb(path.join(config.dataDir, 'kovo.db'));
backfillUsernames();
backfillNumbers();
const geoFile = config.geoFile || ['geo/country.csv.gz', 'geo/country.csv'].map((f) => path.join(config.dataDir, f)).find((f) => fs.existsSync(f));
console.log(loadGeo(geoFile) ? `geo: ${geoFile}` : 'geo: no IP→country file — the admin dashboard stays closed');

// ---------- static files: versioned URLs, compressed once in memory ----------
const TYPES = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.mp3': 'audio/mpeg', '.wav': 'audio/wav' };
const files = new Map();
function compress(raw, type) {
  const text = /text|svg|json|manifest/.test(type);
  return { br: text ? zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }) : null, gz: text ? zlib.gzipSync(raw, { level: 9 }) : null };
}
function loadFiles() {
  files.clear();
  const pub = path.join(ROOT, 'public');
  const versions = {};
  const names = fs.readdirSync(pub);
  const hashOf = (b) => crypto.createHash('sha256').update(b).digest('base64url').slice(0, 10);
  const first = Object.fromEntries(names.map((n) => [n, hashOf(fs.readFileSync(path.join(pub, n)))]));
  for (const name of names.filter((n) => !n.endsWith('.html'))) {
    let raw = fs.readFileSync(path.join(pub, name));
    const type = TYPES[path.extname(name)] || 'application/octet-stream';
    // Module imports ('./x.js') get the version too, so every file of a release is cached for good.
    // So do files a script fetches by its full name ('/static/sr2x.json').
    if (name.endsWith('.js') && name !== 'sw.js') {
      raw = Buffer.from(raw.toString()
        .replace(/(from\s+'\.\/)([\w.-]+\.js)'/g, (m, a, n) => (first[n] ? `${a}${n}?v=${first[n]}'` : m))
        .replace(/'\/static\/([\w.-]+\.(?:json|wav))'/g, (m, n) => (first[n] ? `'/static/${n}?v=${first[n]}'` : m)));
    }
    const hash = hashOf(raw);
    versions[name] = hash;
    files.set('/static/' + name, { raw, type, etag: `"${hash}"`, ...compress(raw, type) });
  }
  const build = currentBuild = crypto.createHash('sha256').update(JSON.stringify(versions)).digest('base64url').slice(0, 10);
  // HTML pages and the service worker get the versioned asset URLs written in.
  const withVersions = (s) => s.replace(/\/static\/([\w.-]+)(?=["'`])/g, (m, n) => (versions[n] ? `${m}?v=${versions[n]}` : m)).replaceAll('__BUILD__', build).replaceAll('__VERSION__', VERSION).replaceAll('__APP__', esc(config.appName));
  for (const name of names.filter((n) => n.endsWith('.html'))) {
    const raw = Buffer.from(withVersions(fs.readFileSync(path.join(pub, name), 'utf8')));
    files.set('/' + name.replace(/\.html$/, ''), { raw, type: TYPES['.html'], etag: `"${build}"`, html: true, ...compress(raw, TYPES['.html']) });
  }
  const sw = files.get('/static/sw.js');
  if (sw) { const raw = Buffer.from(withVersions(sw.raw.toString())); files.set('/sw.js', { ...sw, raw, ...compress(raw, sw.type), etag: `"${build}"` }); }
  const mf = files.get('/static/manifest.webmanifest');
  if (mf) files.set('/manifest.webmanifest', mf);
}
let currentBuild = '';
const APK = path.join(config.dataDir, 'downloads', 'KOVO.apk');
// KOVO's version (package.json) and the version of the Android app on offer (written next to it by build-release.sh).
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const apkVersion = () => { try { return fs.readFileSync(APK.replace(/\.apk$/, '.version'), 'utf8').trim().slice(0, 20); } catch { return ''; } };
loadFiles();
if (!config.production) {
  let t;
  fs.watch(path.join(ROOT, 'public'), () => { clearTimeout(t); t = setTimeout(loadFiles, 150); });
}

// ---------- security headers ----------
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.googleusercontent.com; " +
  "connect-src 'self'; media-src 'self' blob:; font-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' https://accounts.google.com";
const BASE_HEADERS = {
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin', 'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': 'camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=(), usb=()',
};
if (config.secure) BASE_HEADERS['strict-transport-security'] = 'max-age=63072000; includeSubDomains';

const SENT = Symbol('sent');
function makeCtx(req, res) {
  const url = new URL(req.url, 'http://x');
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
  const ip = String((local && req.headers['x-real-ip']) || req.socket.remoteAddress || '').slice(0, 64);
  const setCookies = [];
  const ctx = {
    req, res, url, ip, cookies: parseCookies(req.headers.cookie), SENT,
    setCookie: (c) => setCookies.push(c),
    send(status, body, headers = {}) {
      if (res.headersSent) return;
      const h = { ...BASE_HEADERS, ...headers };
      if (setCookies.length) h['set-cookie'] = setCookies;
      let buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
      const ae = String(req.headers['accept-encoding'] || '');
      if (buf.length > 1024 && /text|json/.test(h['content-type'] || '') && !h['content-encoding']) {
        h.vary = 'Accept-Encoding';
        if (ae.includes('br')) { h['content-encoding'] = 'br'; buf = zlib.brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } }); }
        else if (ae.includes('gzip')) { h['content-encoding'] = 'gzip'; buf = zlib.gzipSync(buf, { level: 6 }); }
      }
      h['content-length'] = buf.length;
      res.writeHead(status, h);
      res.end(req.method === 'HEAD' ? undefined : buf);
    },
    json(status, obj) { ctx.send(status, JSON.stringify(obj), { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); },
    redirect(to, code = 302) { ctx.send(code, '', { location: to, 'cache-control': 'no-store' }); },
  };
  return ctx;
}

function serveFile(ctx, key) {
  const f = files.get(key);
  if (!f) return false;
  const versioned = ctx.url.searchParams.has('v');
  const h = { 'content-type': f.type, etag: f.etag, vary: 'Accept-Encoding',
    'cache-control': f.html || key === '/sw.js' ? 'no-cache' : versioned ? 'public, max-age=31536000, immutable' : 'public, max-age=300' };
  if (f.html) h['content-security-policy'] = CSP;
  if (key === '/sw.js') h['service-worker-allowed'] = '/';
  if (ctx.req.headers['if-none-match'] === f.etag) { ctx.send(304, '', h); return true; }
  const ae = String(ctx.req.headers['accept-encoding'] || '');
  if (f.br && ae.includes('br')) ctx.send(200, f.br, { ...h, 'content-encoding': 'br' });
  else if (f.gz && ae.includes('gzip')) ctx.send(200, f.gz, { ...h, 'content-encoding': 'gzip' });
  else ctx.send(200, f.raw, h);
  return true;
}

// ---------- canaries: paths only a scanner or intruder would ask for ----------
// A hit is logged for the Super Admin and that IP is refused everywhere for 24 hours.
const CANARY = /^\/(?:\.env|\.git\/|wp-login\.php|wp-admin|phpmyadmin|admin\.php|xmlrpc\.php|server-status|api\/admin\/dump|api\/v1\/users\/export|backup\.(?:sql|zip|tar\.gz)|kovo\.db)/i;
const banned = new Map();
setInterval(() => { const t = now(); for (const [ip, until] of banned) if (until < t) banned.delete(ip); }, 600_000).unref();
function trap(ctx) {
  const country = countryOf(ctx.ip);
  if (!banned.has(ctx.ip)) audit(null, 'canary_hit', `${ctx.req.method} ${ctx.url.pathname}`.slice(0, 200), ctx.ip, country);
  banned.set(ctx.ip, now() + 864e5);
  ctx.send(404, 'Not found', { 'content-type': 'text/plain' });
}

// ---------- API ----------
const ROUTES = Object.entries(adminRoutes).map(([k, fn]) => { const [m, p] = k.split(' '); return { m, p, fn }; });

function checkCsrf(ctx) {
  if (ctx.req.method === 'GET' || ctx.req.method === 'HEAD') return;
  if (ctx.req.headers['x-kovo'] !== '1') throw new HttpError(403, 'csrf');
  const o = ctx.req.headers.origin;
  // (Local testing opens two people on localhost and 127.0.0.1, which are different origins.)
  if (o && o !== config.origin && (config.production || !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(o))) throw new HttpError(403, 'csrf_origin');
}

const meOut = (u) => u && ({ id: u.id, email: u.email, name: u.name, picture: u.picture, about: u.about, username: u.username || '', number: u.kovo_number || '', invite: relay.inviteKey(u.id), is_super: !!u.is_super, terms_version: u.terms_version });

async function api(ctx, p) {
  const m = ctx.req.method;
  checkCsrf(ctx);
  auth.loadSession(ctx);
  const body = () => (m === 'GET' || m === 'HEAD' ? {} : readJson(ctx.req));
  const signedIn = () => { if (!ctx.user) fail(401, 'auth'); };

  if (p === '/api/me' && m === 'GET') {
    if (ctx.user && !ctx.user.kovo_number) ctx.user.kovo_number = assignNumber(ctx.user, countryOf(ctx.ip));
    return { user: meOut(ctx.user), terms_version: config.termsVersion, app: config.appName, google: !!config.googleClientId, email_login: mailReady(), dev_login: config.devLogin, build: currentBuild, version: VERSION, android_apk: fs.existsSync(APK), android_version: apkVersion() };
  }
  // Sign in with e-mail: a one-time link (15 min) is sent to the address. Same answer whether or not an account exists.
  if (p === '/api/login/email' && m === 'POST') {
    if (!mailReady()) fail(503, 'email_off');
    const b = await body();
    const email = String(b.email || '').trim().toLowerCase().slice(0, 120);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)) fail(400, 'email');
    rateLimit('mail-ip:' + ctx.ip, 6, 15 * 60_000);
    rateLimit('mail-to:' + email, 3, 15 * 60_000);
    const mail = loginMail(auth.createLoginLink(email), ['en', 'ar', 'fr'].includes(b.lang) ? b.lang : 'en');
    try { await sendMail({ to: email, ...mail }); }
    catch (e) { console.error(new Date().toISOString(), 'mail', e.message); fail(502, 'mail_failed'); }
    audit(null, 'login_email_sent', email.replace(/^(.).*@/, '$1***@'), ctx.ip, countryOf(ctx.ip));
    return { ok: true };
  }
  if (p === '/api/logout' && m === 'POST') { auth.logout(ctx); return { ok: true }; }
  if (p.startsWith('/api/admin/')) {
    signedIn();
    const r = ROUTES.find((x) => x.m === m && x.p === p.slice(11));
    if (!r) fail(404, 'not_found');
    return r.fn(ctx, m === 'GET' ? {} : await body());
  }
  signedIn();
  if (p === '/api/terms' && m === 'POST') return auth.acceptTerms(ctx, (await body()).version);
  if (ctx.user.terms_version < config.termsVersion) fail(451, 'terms_required');

  if (p === '/api/me' && m === 'PATCH') {
    const b = await body();
    run('UPDATE users SET name = ?, about = ? WHERE id = ?', str(b.name, 60) || ctx.user.name, str(b.about, 140), ctx.user.id);
    return { user: meOut(get('SELECT * FROM users WHERE id = ?', ctx.user.id)) };
  }
  if (p === '/api/me' && m === 'DELETE') {
    if (ctx.user.is_super) fail(400, 'super_admin');
    audit(ctx.user.id, 'account_deleted', ctx.user.email, ctx.ip, countryOf(ctx.ip));
    relay.kick(ctx.user.id);
    run('DELETE FROM inbox WHERE to_user = ? OR from_user = ?', ctx.user.id, ctx.user.id);
    run('DELETE FROM users WHERE id = ?', ctx.user.id);
    auth.logout(ctx);
    return { ok: true };
  }
  if (p === '/api/me/sessions' && m === 'GET') return { sessions: auth.listSessions(ctx.user.id, ctx.session.id_hash) };
  if (p === '/api/me/sessions' && m === 'DELETE') return { ok: auth.revokeSession(ctx.user.id, str(ctx.url.searchParams.get('id'), 20)) };
  if (p === '/api/config' && m === 'GET') return { iceServers: relay.iceServers(ctx.user.id) };
  if (p === '/api/devices' && m === 'POST') return relay.registerDevice(ctx, await body());
  if (p === '/api/devices' && m === 'GET') return { devices: relay.myDevices(ctx) };
  if (p === '/api/contacts' && m === 'GET') return relay.listContacts(ctx);
  if (p === '/api/contacts' && m === 'POST') return relay.addContact(ctx, await body());
  if (p === '/api/contacts/block' && m === 'POST') return relay.blockContact(ctx, await body());
  if (p === '/api/contacts/decline' && m === 'POST') return relay.declineRequest(ctx, await body());
  if (p === '/api/users/search' && m === 'GET') return relay.searchUsers(ctx);
  if (p === '/api/me/username' && m === 'POST') return relay.setUsername(ctx, await body());
  if (p === '/api/push' && m === 'POST') return pushes.registerToken(ctx, await body());
  if (p === '/api/push' && m === 'DELETE') return pushes.forgetToken(ctx, await body());
  if (p === '/api/stream' && m === 'GET') return relay.openStream(ctx);
  if (p === '/api/send' && m === 'POST') return relay.send(ctx, await body());
  if (p === '/api/ack' && m === 'POST') return relay.ack(ctx, await body());
  if (p === '/api/blobs' && m === 'POST') return relay.putBlob(ctx);
  if (p === '/api/reports' && m === 'POST') return relay.report(ctx, await body());
  let mm;
  if ((mm = p.match(/^\/api\/devices\/([\w-]{1,40})$/)) && m === 'DELETE') return relay.revokeDevice(ctx, mm[1]);
  if ((mm = p.match(/^\/api\/keys\/([\w-]{1,40})$/)) && m === 'GET') return relay.keysOf(ctx, mm[1]);
  if ((mm = p.match(/^\/api\/contacts\/([\w-]{1,40})$/)) && m === 'DELETE') return relay.removeContact(ctx, mm[1]);
  if ((mm = p.match(/^\/api\/blobs\/([\w-]{1,40})$/)) && m === 'GET') return relay.getBlob(ctx, mm[1]);
  fail(404, 'not_found');
}

async function handle(req, res) {
  const ctx = makeCtx(req, res);
  const p = ctx.url.pathname;
  try {
    if (banned.has(ctx.ip)) return ctx.send(403, 'Forbidden', { 'content-type': 'text/plain' });
    if (CANARY.test(p)) return trap(ctx);
    if (p === '/healthz') return ctx.send(200, 'ok', { 'content-type': 'text/plain', 'cache-control': 'no-store' });
    if (config.production && String(req.headers.host || '').toLowerCase() !== config.baseHost) return ctx.send(421, 'Misdirected request', { 'content-type': 'text/plain' });
    if (p.startsWith('/static/') || p === '/sw.js' || p === '/manifest.webmanifest') {
      if (!serveFile(ctx, p)) ctx.send(404, 'Not found', { 'content-type': 'text/plain' });
      return;
    }
    if (p.startsWith('/api/')) {
      const out = await api(ctx, p);
      if (out !== SENT) ctx.json(200, out);
      return;
    }
    if (p === '/auth/google') return auth.googleStart(ctx);
    if (p === '/auth/google/callback') return await auth.googleCallback(ctx);
    if (p === '/auth/dev') return auth.devLogin(ctx);
    if (p === '/auth/link') return auth.linkLogin(ctx);
    // Android App Links: e-mail sign-in links open in the KOVO app when it is installed.
    if (p === '/.well-known/assetlinks.json') {
      return ctx.json(200, config.androidCertSha256.length ? [{ relation: ['delegate_permission/common.handle_all_urls'],
        target: { namespace: 'android_app', package_name: config.androidPackage, sha256_cert_fingerprints: config.androidCertSha256 } }] : []);
    }
    // The Android app (built on the server, see android/scripts/build-release.sh).
    if (p === '/download/kovo.apk') {
      if (!fs.existsSync(APK)) return ctx.send(404, 'Not found', { 'content-type': 'text/plain' });
      const st = fs.statSync(APK);
      ctx.res.writeHead(200, { ...BASE_HEADERS, 'content-type': 'application/vnd.android.package-archive', 'content-length': st.size,
        'content-disposition': 'attachment; filename="KOVO.apk"', 'cache-control': 'no-cache' });
      fs.createReadStream(APK).pipe(ctx.res);
      return;
    }
    if (p === '/' || p === '/index.html') return serveFile(ctx, '/index');
    if (p === '/privacy') return ctx.redirect('/terms', 301);   // the terms page holds the privacy policy
    if (p === '/admin' || p === '/terms') return serveFile(ctx, p) || ctx.send(404, 'Not found');
    ctx.send(404, 'Not found', { 'content-type': 'text/plain' });
  } catch (e) {
    if (e instanceof HttpError) {
      if (p.startsWith('/api/')) return ctx.json(e.status, { error: e.code, detail: e.message !== e.code ? e.message : undefined });
      return ctx.send(e.status, `<!doctype html><meta charset="utf-8"><title>${e.status}</title><p>${esc(e.code)}</p>`, { 'content-type': 'text/html; charset=utf-8' });
    }
    if (e?.code === 'ERR_SQLITE_ERROR' && /UNIQUE/.test(e.message)) return ctx.json(409, { error: 'duplicate' });
    console.error(new Date().toISOString(), req.method, p, e);
    if (!res.headersSent) ctx.json(500, { error: 'server_error' });
  }
}

const server = http.createServer((req, res) => { handle(req, res); });
server.headersTimeout = 15_000;
server.requestTimeout = 0;            // live streams stay open; nginx closes idle ones
server.keepAliveTimeout = 10_000;
server.listen(config.port, config.host, () => console.log(`${config.appName} on http://${config.host}:${config.port} → ${config.publicUrl}`));

// Daily database copy (14 kept). Only account data is in it: messages are not on the server.
function dailyBackup() {
  try {
    const dir = path.join(config.dataDir, 'backups');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `kovo-${new Date().toISOString().slice(0, 10)}.db`);
    if (!fs.existsSync(file + '.gz')) {
      backup(file);
      fs.writeFileSync(file + '.gz', zlib.gzipSync(fs.readFileSync(file)), { mode: 0o600 });
      fs.rmSync(file);
    }
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.db.gz')).sort().slice(0, -14)) fs.rmSync(path.join(dir, f));
  } catch (e) { console.error('backup failed', e); }
}
if (config.production) { setTimeout(dailyBackup, 60_000); setInterval(dailyBackup, 6 * 3600_000).unref(); }

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { server.closeAllConnections?.(); server.close(() => process.exit(0)); });
export { get, all };
