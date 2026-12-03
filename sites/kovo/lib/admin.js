import { config } from './config.js';
import { get, run, all, tx, audit } from './db.js';
import { countryOf, geoStatus } from './geo.js';
import { newChallenge, verifyRegistration, verifyAssertion } from './webauthn.js';
import { stats, kick } from './relay.js';
import { fail, now, rid, sha256, str, int, oneOf, rateLimit } from './util.js';

// Super Admin dashboard. Every request passes, in order:
//   1. a signed-in account whose Google e-mail is in SUPER_ADMIN_EMAILS (set on the server only);
//   2. the request comes from an allowed country (ADMIN_COUNTRIES), looked up from the IP;
//   3. the security key was used on this session within ADMIN_WINDOW.
// The first security key can only be added with a one-time link made on the server
// (`node scripts/admin-enroll.js`), so a stolen Google account alone can never open it.

const ADMIN_WINDOW = 30 * 60_000;

function gate(ctx, { needKey = true } = {}) {
  if (!ctx.user) fail(401, 'auth');
  const country = countryOf(ctx.ip);
  if (!ctx.user.is_super) { audit(ctx.user.id, 'admin_denied_role', '', ctx.ip, country); fail(404, 'not_found'); }
  if (!config.adminCountries.has(country)) {
    audit(ctx.user.id, 'admin_denied_country', country || 'unknown', ctx.ip, country);
    fail(403, 'country_not_allowed', country || 'unknown');
  }
  if (needKey && !(ctx.session.admin_until > now())) fail(401, 'key_required');
  if (needKey) run('UPDATE sessions SET admin_until = ? WHERE id_hash = ?', now() + ADMIN_WINDOW, ctx.session.id_hash);
  return country;
}

export function adminStatus(ctx) {
  const country = gate(ctx, { needKey: false });
  return {
    country,
    keys: get('SELECT COUNT(*) n FROM admin_keys WHERE user_id = ?', ctx.user.id).n,
    unlocked: ctx.session.admin_until > now(),
  };
}

// ---- security key: enrol (first one needs the server-made link) and unlock ----

export function keyOptions(ctx, b) {
  gate(ctx, { needKey: false });
  rateLimit('akey:' + ctx.user.id, 30, 600_000);
  const keys = all('SELECT id FROM admin_keys WHERE user_id = ?', ctx.user.id);
  if (b.mode === 'register') {
    if (keys.length) { if (!(ctx.session.admin_until > now())) fail(401, 'key_required'); }
    else {
      const tok = str(b.enroll, 60);
      const row = tok && get('SELECT * FROM login_links WHERE token_hash = ? AND email = ?', sha256(tok), 'enroll:' + ctx.user.email);
      if (!row || row.used_at || row.expires_at < now()) fail(403, 'enroll_link_required');
    }
    return {
      publicKey: {
        challenge: newChallenge(ctx.session.id_hash, 'reg'),
        rp: { id: config.rpId, name: config.appName + ' Admin' },
        user: { id: Buffer.from(ctx.user.id).toString('base64url'), name: ctx.user.email, displayName: ctx.user.name || ctx.user.email },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        authenticatorSelection: { userVerification: 'required', residentKey: 'discouraged' },
        excludeCredentials: keys.map((k) => ({ type: 'public-key', id: k.id })),
        attestation: 'none', timeout: 120_000,
      },
    };
  }
  if (!keys.length) fail(409, 'no_key_yet');
  return {
    publicKey: {
      challenge: newChallenge(ctx.session.id_hash, 'auth'), rpId: config.rpId, userVerification: 'required', timeout: 120_000,
      allowCredentials: keys.map((k) => ({ type: 'public-key', id: k.id })),
    },
  };
}

export function keyRegister(ctx, b) {
  const country = gate(ctx, { needKey: false });
  const hadKeys = get('SELECT COUNT(*) n FROM admin_keys WHERE user_id = ?', ctx.user.id).n > 0;
  if (hadKeys && !(ctx.session.admin_until > now())) fail(401, 'key_required');
  const cred = verifyRegistration(ctx.session.id_hash, b);
  tx(() => {
    if (!hadKeys) {
      const r = run('UPDATE login_links SET used_at = ? WHERE token_hash = ? AND email = ? AND used_at IS NULL AND expires_at > ?',
        now(), sha256(str(b.enroll, 60)), 'enroll:' + ctx.user.email, now());
      if (r.changes !== 1) fail(403, 'enroll_link_required');
    }
    run('INSERT INTO admin_keys (id, user_id, public_key, label, created_at, country) VALUES (?,?,?,?,?,?)',
      cred.id, ctx.user.id, cred.publicKey, str(b.label, 40) || 'Security key', now(), country);
  });
  run('UPDATE sessions SET admin_until = ? WHERE id_hash = ?', now() + ADMIN_WINDOW, ctx.session.id_hash);
  audit(ctx.user.id, 'admin_key_added', cred.id.slice(0, 16), ctx.ip, country);
  return { ok: true };
}

export function keyUnlock(ctx, b) {
  const country = gate(ctx, { needKey: false });
  const stored = get('SELECT * FROM admin_keys WHERE id = ? AND user_id = ?', str(b.id, 1400), ctx.user.id);
  if (!stored) { audit(ctx.user.id, 'admin_denied_key', 'unknown key', ctx.ip, country); fail(401, 'unknown_key'); }
  try {
    const count = verifyAssertion(ctx.session.id_hash, b, stored);
    run('UPDATE admin_keys SET sign_count = ? WHERE id = ?', count, stored.id);
  } catch (e) { audit(ctx.user.id, 'admin_denied_key', e.code || 'error', ctx.ip, country); throw e; }
  run('UPDATE sessions SET admin_until = ? WHERE id_hash = ?', now() + ADMIN_WINDOW, ctx.session.id_hash);
  audit(ctx.user.id, 'admin_unlocked', '', ctx.ip, country);
  return { ok: true };
}

export function lock(ctx) {
  if (ctx.session) run('UPDATE sessions SET admin_until = 0 WHERE id_hash = ?', ctx.session.id_hash);
  return { ok: true };
}

// ---- dashboard data ----

export function overview(ctx) {
  gate(ctx);
  const t = now();
  return {
    users: get('SELECT COUNT(*) n FROM users').n,
    active7: get('SELECT COUNT(*) n FROM users WHERE last_seen > ?', t - 7 * 864e5).n,
    new7: get('SELECT COUNT(*) n FROM users WHERE created_at > ?', t - 7 * 864e5).n,
    devices: get('SELECT COUNT(*) n FROM devices WHERE revoked = 0').n,
    reportsOpen: get("SELECT COUNT(*) n FROM reports WHERE status = 'open'").n,
    alerts24: get("SELECT COUNT(*) n FROM audit WHERE ts > ? AND (action LIKE 'admin_denied%' OR action = 'canary_hit')", t - 864e5).n,
    ...stats(),
    geo: geoStatus(),
    countries: [...config.adminCountries],
  };
}

export function users(ctx) {
  gate(ctx);
  const q = '%' + str(ctx.url.searchParams.get('q'), 80).toLowerCase() + '%';
  return {
    users: all(`SELECT u.id, u.email, u.name, u.created_at, u.last_seen, u.disabled, u.disabled_reason, u.terms_version,
      (SELECT COUNT(*) FROM devices d WHERE d.user_id = u.id AND d.revoked = 0) AS devices,
      (SELECT COUNT(*) FROM reports r WHERE r.reported_id = u.id) AS reports
      FROM users u WHERE lower(u.email) LIKE ? OR lower(u.name) LIKE ? OR u.id = ? ORDER BY u.created_at DESC LIMIT 200`, q, q, q.slice(1, -1)),
  };
}

export function setDisabled(ctx, b) {
  const country = gate(ctx);
  const u = get('SELECT * FROM users WHERE id = ?', str(b.id, 40));
  if (!u) fail(404, 'not_found');
  if (config.superAdmins.has(u.email)) fail(400, 'cannot_disable_super_admin');
  const off = b.disabled !== false;
  run('UPDATE users SET disabled = ?, disabled_reason = ? WHERE id = ?', off ? 1 : 0, off ? str(b.reason, 300) : '', u.id);
  if (off) { run('DELETE FROM sessions WHERE user_id = ?', u.id); kick(u.id); }
  audit(ctx.user.id, off ? 'user_disabled' : 'user_enabled', `${u.id} ${str(b.reason, 200)}`, ctx.ip, country);
  return { ok: true };
}

export function reports(ctx) {
  gate(ctx);
  return {
    reports: all(`SELECT r.*, a.email AS reporter_email, b.email AS reported_email FROM reports r
      LEFT JOIN users a ON a.id = r.reporter_id LEFT JOIN users b ON b.id = r.reported_id ORDER BY r.created_at DESC LIMIT 300`),
  };
}

export function setReport(ctx, b) {
  const country = gate(ctx);
  run('UPDATE reports SET status = ? WHERE id = ?', oneOf(b.status, ['open', 'reviewed', 'actioned', 'dismissed'], 'reviewed'), str(b.id, 30));
  audit(ctx.user.id, 'report_status', `${str(b.id, 30)} ${b.status}`, ctx.ip, country);
  return { ok: true };
}

export function auditLog(ctx) {
  gate(ctx);
  const before = int(ctx.url.searchParams.get('before'), 0, 9e15) || 9e15;
  return { audit: all('SELECT * FROM audit WHERE id < ? ORDER BY id DESC LIMIT 200', before) };
}

// ---- answering a legal order: everything the server holds about one account ----
// Message, photo, voice and call contents are end-to-end encrypted and are NOT on the server.

export function legalExport(ctx, b) {
  const country = gate(ctx);
  const authority = str(b.authority, 200), reference = str(b.reference, 200);
  if (authority.length < 3 || reference.length < 3) fail(400, 'authority_and_reference_required');
  const u = get('SELECT * FROM users WHERE id = ? OR email = ?', str(b.user, 120), str(b.user, 120).toLowerCase());
  if (!u) fail(404, 'not_found');
  const id = rid(10), t = now();
  run('INSERT INTO legal_requests (id, user_id, authority, reference, exported_by, created_at) VALUES (?,?,?,?,?,?)', id, u.id, authority, reference, ctx.user.id, t);
  audit(ctx.user.id, 'legal_export', `${u.id} · ${authority} · ${reference}`, ctx.ip, country);
  return {
    request: { id, authority, reference, exported_at: new Date(t).toISOString(), service: config.appName, server: config.publicUrl },
    notice: 'Message, photo, voice-note and call contents are end-to-end encrypted on the users\' devices; the service never holds keys able to decrypt them. This export contains all data the service holds for the account.',
    account: {
      id: u.id, email: u.email, name: u.name, about: u.about, created_at: iso(u.created_at), last_seen: iso(u.last_seen),
      disabled: !!u.disabled, disabled_reason: u.disabled_reason,
      terms: { version: u.terms_version, accepted_at: iso(u.terms_at), accepted_from_ip: u.terms_ip },
    },
    sessions: all('SELECT created_at, last_seen, ip, country, ua, via FROM sessions WHERE user_id = ?', u.id).map(isoRow),
    devices: all('SELECT id, label, created_at, last_seen, revoked FROM devices WHERE user_id = ?', u.id).map(isoRow),
    contacts: all('SELECT p.id, p.email, c.created_at, c.blocked FROM contacts c JOIN users p ON p.id = c.peer_id WHERE c.owner_id = ?', u.id).map(isoRow),
    added_by: all('SELECT p.id, p.email, c.created_at FROM contacts c JOIN users p ON p.id = c.owner_id WHERE c.peer_id = ?', u.id).map(isoRow),
    reports_about: all('SELECT id, reporter_id, reason, evidence, status, created_at FROM reports WHERE reported_id = ?', u.id).map(isoRow),
    reports_by: all('SELECT id, reported_id, reason, status, created_at FROM reports WHERE reporter_id = ?', u.id).map(isoRow),
    activity: all('SELECT ts, action, detail, ip, country FROM audit WHERE actor = ? ORDER BY ts DESC LIMIT 2000', u.id).map(isoRow),
    previous_requests: all('SELECT authority, reference, created_at FROM legal_requests WHERE user_id = ? AND id <> ?', u.id, id).map(isoRow),
  };
}
const iso = (t) => (t ? new Date(t).toISOString() : null);
const isoRow = (r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, /(_at|^ts|last_seen)$/.test(k) ? iso(v) : v]));

export const adminRoutes = {
  'GET status': adminStatus,
  'POST key/options': keyOptions,
  'POST key/register': keyRegister,
  'POST key/unlock': keyUnlock,
  'POST lock': lock,
  'GET overview': overview,
  'GET users': users,
  'POST users/disable': setDisabled,
  'GET reports': reports,
  'POST reports/status': setReport,
  'GET audit': auditLog,
  'POST legal/export': legalExport,
};
