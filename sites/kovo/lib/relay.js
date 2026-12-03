import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import { get, run, all, tx, audit } from './db.js';
import { rid, now, fail, str, int, oneOf, rateLimit, readBody, deviceLabel } from './util.js';
import { normalize, problem, usernameFree } from './usernames.js';
import { parseNumber, userByNumber } from './numbers.js';
import { pushToUser, nameOf } from './push.js';

// The relay: device public keys, contacts, and sealed envelopes. The server routes envelopes by
// device id and never holds a key that opens them.

const MAX_DEVICES = 8;
const MAX_SEALED = 96 * 1024;          // one envelope (text, receipts, call set-up); files go through /api/blobs
const SIGNAL_TTL = 60_000;             // call set-up envelopes are useless after a minute

// ---------- live streams (Server-Sent Events, one per open device) ----------
const streams = new Map();             // deviceId -> Set<res>
const onlineUsers = new Map();         // userId -> count of open streams

export const isOnline = (userId) => (onlineUsers.get(userId) || 0) > 0;

function push(deviceId, event, data) {
  const set = streams.get(deviceId);
  if (!set) return false;
  const line = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of set) res.write(line);
  return set.size > 0;
}

export function openStream(ctx) {
  const dev = requireDevice(ctx);
  const { res, req } = ctx;
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store, no-transform',
    'x-accel-buffering': 'no', connection: 'keep-alive', 'x-content-type-options': 'nosniff',
  });
  res.write(`retry: 2000\n\n`);
  let set = streams.get(dev.id);
  if (!set) streams.set(dev.id, (set = new Set()));
  set.add(res);
  const uid = ctx.user.id;
  const was = isOnline(uid);
  onlineUsers.set(uid, (onlineUsers.get(uid) || 0) + 1);
  if (!was) presence(uid, true);
  run('UPDATE devices SET last_seen = ? WHERE id = ?', now(), dev.id);
  // Everything that waited while this device was away.
  pruneSignals();
  for (const e of all('SELECT id, from_user, from_device, kind, sealed, created_at FROM inbox WHERE to_device = ? ORDER BY created_at LIMIT 500', dev.id)) {
    res.write(`event: env\ndata: ${JSON.stringify(envOut(e))}\n\n`);
  }
  const ping = setInterval(() => res.write(`: ping\n\n`), 25_000);
  req.on('close', () => {
    clearInterval(ping);
    set.delete(res);
    if (!set.size) streams.delete(dev.id);
    const n = (onlineUsers.get(uid) || 1) - 1;
    if (n <= 0) { onlineUsers.delete(uid); presence(uid, false); } else onlineUsers.set(uid, n);
  });
  return ctx.SENT;
}

function presence(userId, online) {
  // Tell the open devices of people who have this user in their contacts.
  for (const c of all('SELECT owner_id FROM contacts WHERE peer_id = ? AND blocked = 0', userId)) {
    for (const d of all('SELECT id FROM devices WHERE user_id = ? AND revoked = 0', c.owner_id)) push(d.id, 'presence', { user: userId, online, ts: now() });
  }
}

const envOut = (e) => ({ id: e.id, from: e.from_user, fromDevice: e.from_device, kind: e.kind, sealed: e.sealed, ts: e.created_at });

function pruneSignals() {
  const t = now();
  run("DELETE FROM inbox WHERE kind = 'sig' AND created_at < ?", t - SIGNAL_TTL);
  run('DELETE FROM inbox WHERE created_at < ?', t - config.inboxDays * 864e5);
}
setInterval(pruneSignals, 60_000).unref();

// ---------- devices and their public keys ----------

const B64 = /^[A-Za-z0-9_-]+$/;
function rawP256(v) {
  v = String(v || '');
  if (!B64.test(v)) fail(400, 'bad_key');
  const b = Buffer.from(v, 'base64url');
  if (b.length !== 65 || b[0] !== 4) fail(400, 'bad_key');
  // Reject anything that is not a real point on P-256.
  try { crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b.subarray(1, 33).toString('base64url'), y: b.subarray(33).toString('base64url') }, format: 'jwk' }); }
  catch { fail(400, 'bad_key'); }
  return v;
}

export function requireDevice(ctx) {
  const id = str(ctx.req.headers['x-kovo-device'] || ctx.url.searchParams.get('device'), 40);
  const d = id && get('SELECT * FROM devices WHERE id = ? AND user_id = ? AND revoked = 0', id, ctx.user.id);
  if (!d) fail(409, 'device_unknown');
  return d;
}

export function registerDevice(ctx, b) {
  rateLimit('dev:' + ctx.user.id, 20, 3600_000);
  const ecdh = rawP256(b.ecdh_pub), sig = rawP256(b.sign_pub);
  const active = all('SELECT id FROM devices WHERE user_id = ? AND revoked = 0 ORDER BY last_seen', ctx.user.id);
  if (active.length >= MAX_DEVICES) run('UPDATE devices SET revoked = 1 WHERE id = ?', active[0].id);
  const id = 'd' + rid(9), t = now();
  run('INSERT INTO devices (id, user_id, label, ecdh_pub, sign_pub, created_at, last_seen) VALUES (?,?,?,?,?,?,?)',
    id, ctx.user.id, str(b.label, 60) || deviceLabel(ctx.req.headers['user-agent']), ecdh, sig, t, t);
  audit(ctx.user.id, 'device_added', id, ctx.ip);
  // My other devices and my contacts' devices learn the new key the next time they send.
  return { id };
}

export function myDevices(ctx) {
  return all('SELECT id, label, created_at, last_seen FROM devices WHERE user_id = ? AND revoked = 0 ORDER BY last_seen DESC', ctx.user.id);
}

export function revokeDevice(ctx, id) {
  const r = run('UPDATE devices SET revoked = 1 WHERE id = ? AND user_id = ?', str(id, 40), ctx.user.id);
  run('DELETE FROM inbox WHERE to_device = ?', str(id, 40));
  audit(ctx.user.id, 'device_removed', id, ctx.ip);
  return { ok: r.changes > 0 };
}

// Two people can write and call each other only once both have accepted: a request alone opens nothing.
function canReach(fromId, toId) {
  if (fromId === toId) return true;
  return !!get(`SELECT 1 FROM contacts a JOIN contacts b ON b.owner_id = a.peer_id AND b.peer_id = a.owner_id
    WHERE a.owner_id = ? AND a.peer_id = ? AND a.blocked = 0 AND b.blocked = 0`, fromId, toId);
}

export function keysOf(ctx, userId) {
  userId = str(userId, 40);
  if (!canReach(ctx.user.id, userId)) fail(404, 'not_found');
  return { user: userId, devices: all('SELECT id, ecdh_pub, sign_pub, created_at FROM devices WHERE user_id = ? AND revoked = 0', userId) };
}

// ---------- contacts: usernames, requests, acceptance ----------
// A contact row says "owner wants to talk to peer". One row is a request; rows both ways are a contact.
// E-mail addresses are only shown between people who accepted each other.

const pub = (u) => ({ id: u.id, name: u.name, picture: u.picture, about: u.about, username: u.username || '', online: isOnline(u.id) });
const numberOf = (u, mutual) => (mutual ? u.kovo_number || '' : '');

// Their open devices reload the contact list (a request arrived, or one was accepted).
function nudge(userId) {
  for (const d of all('SELECT id FROM devices WHERE user_id = ? AND revoked = 0', userId)) push(d.id, 'contacts', { ts: now() });
}

// The invite link carries this key: whoever opens it is added both ways, no request needed.
export const inviteKey = (userId) => crypto.createHmac('sha256', config.secret).update('invite:' + userId).digest('base64url').slice(0, 16);

export function listContacts(ctx) {
  const me = ctx.user.id;
  const mine = all(`SELECT u.*, c.blocked, c.created_at AS added, b.owner_id AS back, b.blocked AS back_blocked
    FROM contacts c JOIN users u ON u.id = c.peer_id LEFT JOIN contacts b ON b.owner_id = c.peer_id AND b.peer_id = c.owner_id
    WHERE c.owner_id = ? AND u.disabled = 0 ORDER BY u.name`, me).map((u) => {
    const mutual = !!u.back && !u.back_blocked;
    // "pending" also when they blocked me: the two are not told apart, on purpose.
    return { ...pub(u), online: mutual ? isOnline(u.id) : false, blocked: !!u.blocked, pending: !mutual, email: mutual ? u.email : '', number: numberOf(u, mutual) };
  });
  // People who asked to talk to me and whom I have neither accepted nor blocked.
  const requests = all(`SELECT u.*, c.created_at AS asked FROM contacts c JOIN users u ON u.id = c.owner_id
    WHERE c.peer_id = ? AND c.blocked = 0 AND u.disabled = 0
    AND NOT EXISTS (SELECT 1 FROM contacts x WHERE x.owner_id = ? AND x.peer_id = c.owner_id) ORDER BY c.created_at DESC`, me, me)
    .map((u) => ({ ...pub(u), online: false, asked: u.asked }));
  return { contacts: mine, requests };
}

function relation(me, id) {
  const out = get('SELECT blocked FROM contacts WHERE owner_id = ? AND peer_id = ?', me, id);
  const inn = get('SELECT blocked FROM contacts WHERE owner_id = ? AND peer_id = ?', id, me);
  if (out && inn && !inn.blocked) return 'contact';
  if (out) return 'sent';
  if (inn && !inn.blocked) return 'received';
  return '';
}

// A KOVO number finds exactly one person.
// Everyone on KOVO, 30 at a time, filtered by username or name (empty filter = everyone).
// Hidden: disabled accounts, accounts that have not finished signing up, and people who blocked me.
export function searchUsers(ctx) {
  rateLimit('search:' + ctx.user.id, 120, 60_000);
  const num = parseNumber(ctx.url.searchParams.get('q'));
  if (num) {
    let u = userByNumber(num);
    if (u && (u.terms_version <= 0 || u.id === ctx.user.id
      || get('SELECT 1 FROM contacts WHERE owner_id = ? AND peer_id = ? AND blocked = 1', u.id, ctx.user.id))) u = null;
    return { users: u ? [{ id: u.id, name: u.name, picture: u.picture, username: u.username, number: u.kovo_number, status: relation(ctx.user.id, u.id) }] : [], more: false };
  }
  const q = normalize(ctx.url.searchParams.get('q')).slice(0, 40);
  const offset = int(ctx.url.searchParams.get('offset'), 0, 100_000), PAGE = 30;
  const esc = (v) => v.replace(/[_%!]/g, (c) => '!' + c);
  const rows = all(`SELECT u.* FROM users u WHERE u.disabled = 0 AND u.terms_version > 0 AND u.id != ? AND u.username IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM contacts b WHERE b.owner_id = u.id AND b.peer_id = ? AND b.blocked = 1)
    AND (? = '' OR u.username LIKE ? ESCAPE '!' OR lower(u.name) LIKE ? ESCAPE '!')
    ORDER BY u.username = ? DESC, u.username LIKE ? ESCAPE '!' DESC, lower(u.name) LIKE ? ESCAPE '!' DESC, lower(u.name), u.username
    LIMIT ? OFFSET ?`,
  ctx.user.id, ctx.user.id, q, '%' + esc(q) + '%', '%' + esc(q) + '%', q, esc(q) + '%', esc(q) + '%', PAGE + 1, offset);
  return {
    users: rows.slice(0, PAGE).map((u) => ({ id: u.id, name: u.name, picture: u.picture, username: u.username, status: relation(ctx.user.id, u.id) })),
    more: rows.length > PAGE,
  };
}

export function addContact(ctx, b) {
  rateLimit('add:' + ctx.user.id, 40, 3600_000);
  let peer;
  const num = parseNumber(b.number || b.id);
  if (num) peer = userByNumber(num);
  else if (b.id) peer = get('SELECT * FROM users WHERE id = ? AND disabled = 0', str(b.id, 40));
  else if (b.username) peer = get('SELECT * FROM users WHERE username = ? AND disabled = 0', normalize(b.username).slice(0, 20));
  else peer = get('SELECT * FROM users WHERE email = ? AND disabled = 0', str(b.email, 120).toLowerCase());
  if (!peer || !peer.terms_version) fail(404, 'no_such_user');
  if (peer.id === ctx.user.id) fail(400, 'self');
  const t = now(), me = ctx.user.id;
  const theirs = get('SELECT blocked FROM contacts WHERE owner_id = ? AND peer_id = ?', peer.id, me);
  run('INSERT INTO contacts (owner_id, peer_id, created_at) VALUES (?,?,?) ON CONFLICT DO UPDATE SET blocked = 0', me, peer.id, t);
  // Their own invite link: they already said yes.
  const key = typeof b.invite === 'string' ? b.invite.slice(0, 16).padEnd(16, '.') : '';
  if (!theirs && key && crypto.timingSafeEqual(Buffer.from(inviteKey(peer.id)), Buffer.from(key))) {
    run('INSERT INTO contacts (owner_id, peer_id, created_at) VALUES (?,?,?) ON CONFLICT DO NOTHING', peer.id, me, t);
  }
  nudge(peer.id);
  return { contact: listContacts(ctx).contacts.find((x) => x.id === peer.id) };
}

// Say no to a request: it disappears; they are not told and may ask again later (blocking stops that).
export function declineRequest(ctx, b) {
  run('DELETE FROM contacts WHERE owner_id = ? AND peer_id = ?', str(b.id, 40), ctx.user.id);
  return { ok: true };
}

export function blockContact(ctx, b) {
  const id = str(b.id, 40);
  run('INSERT INTO contacts (owner_id, peer_id, created_at, blocked) VALUES (?,?,?,?) ON CONFLICT DO UPDATE SET blocked = excluded.blocked',
    ctx.user.id, id, now(), b.blocked === false ? 0 : 1);
  return { ok: true };
}

export function removeContact(ctx, id) {
  run('DELETE FROM contacts WHERE owner_id = ? AND peer_id = ?', ctx.user.id, str(id, 40));
  nudge(str(id, 40));
  return { ok: true };
}

export function setUsername(ctx, b) {
  rateLimit('uname:' + ctx.user.id, 10, 86400_000);
  const name = normalize(b.username);
  const why = problem(name, { privileged: !!ctx.user.is_super });
  if (why) fail(400, why);
  if (name === ctx.user.username) return { username: name };
  if (!usernameFree(name, ctx.user.id)) fail(409, 'username_taken');
  try { run('UPDATE users SET username = ? WHERE id = ?', name, ctx.user.id); } catch { fail(409, 'username_taken'); }
  audit(ctx.user.id, 'username', name, ctx.ip);
  return { username: name };
}

// ---------- sending sealed envelopes ----------

export function send(ctx, b) {
  const dev = requireDevice(ctx);
  rateLimit('send:' + ctx.user.id, 600, 60_000);
  const to = str(b.to, 40);
  const kind = oneOf(b.kind, ['msg', 'sig', 'rcpt', 'sync'], '');
  if (!kind) fail(400, 'kind');
  if (!canReach(ctx.user.id, to)) fail(403, 'not_allowed');
  if (!Array.isArray(b.envelopes) || !b.envelopes.length || b.envelopes.length > MAX_DEVICES * 2) fail(400, 'envelopes');
  const targets = new Map(all('SELECT id, user_id FROM devices WHERE user_id IN (?, ?) AND revoked = 0', to, ctx.user.id).map((d) => [d.id, d.user_id]));
  const t = now();
  const out = [];
  tx(() => {
    for (const e of b.envelopes) {
      const device = str(e.device, 40), sealed = String(e.sealed || '');
      if (!targets.has(device) || device === dev.id) continue;
      if (sealed.length > MAX_SEALED || !/^[A-Za-z0-9_\-.]+$/.test(sealed)) fail(400, 'sealed');
      const id = rid(12);
      run('INSERT INTO inbox (id, to_device, to_user, from_user, from_device, kind, sealed, created_at) VALUES (?,?,?,?,?,?,?,?)',
        id, device, targets.get(device), ctx.user.id, dev.id, kind, sealed, t);
      out.push({ id, device, row: { id, from_user: ctx.user.id, from_device: dev.id, kind, sealed, created_at: t } });
    }
  });
  let live = 0;
  const liveDevs = [];
  for (const o of out) if (push(o.device, 'env', envOut(o.row))) { live++; liveDevs.push(o.device); }
  // Wake the KOVO Android app: a call rings every phone of theirs (an open app shows its own screen
  // instead); a message alerts only phones that are not connected right now. No message text is sent.
  if (out.some((o) => targets.get(o.device) === to)) {
    // ('from' is a word Firebase keeps for itself: a message with it is refused, so the sender goes in 'peer'.)
    const who = nameOf(ctx.user.id), from = { peer: ctx.user.id, name: who.name || who.username };
    const ring = b.ring && typeof b.ring === 'object' ? b.ring : null;
    if (kind === 'sig' && ring?.t === 'call') pushToUser(to, { type: 'call', ...from, call: str(ring.id, 40), video: ring.video ? '1' : '0' }, { ttl: 45 });
    else if (kind === 'sig' && ring?.t === 'end') pushToUser(to, { type: 'call_end', ...from, call: str(ring.id, 40) }, { ttl: 60 });
    else if (kind === 'msg') pushToUser(to, { type: 'msg', ...from }, { ttl: 86400, skipDevices: liveDevs });
  }
  // The current device list comes back so the sender notices added or removed devices.
  return { ok: true, delivered: out.length, live, devices: [...targets].filter(([, u]) => u === to).map(([id]) => id) };
}

export function ack(ctx, b) {
  const dev = requireDevice(ctx);
  const ids = Array.isArray(b.ids) ? b.ids.slice(0, 500).map((x) => str(x, 30)) : [];
  tx(() => { for (const id of ids) run('DELETE FROM inbox WHERE id = ? AND to_device = ?', id, dev.id); });
  return { ok: true };
}

// ---------- encrypted files (photos, voice notes): the bytes arrive already encrypted ----------

const blobDir = () => path.join(config.dataDir, 'blobs');
export async function putBlob(ctx) {
  rateLimit('blob:' + ctx.user.id, 120, 3600_000);
  const buf = await readBody(ctx.req, config.maxBlobMb * 1024 * 1024);
  if (buf.length < 28) fail(400, 'empty');
  const id = rid(18), t = now();
  fs.mkdirSync(blobDir(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(blobDir(), id), buf, { mode: 0o600 });
  run('INSERT INTO blobs (id, owner_id, size, created_at, expires_at) VALUES (?,?,?,?,?)', id, ctx.user.id, buf.length, t, t + config.inboxDays * 864e5);
  return { id };
}

export function getBlob(ctx, id) {
  if (!/^[\w-]{24}$/.test(id) || !get('SELECT 1 FROM blobs WHERE id = ? AND expires_at > ?', id, now())) fail(404, 'not_found');
  ctx.send(200, fs.readFileSync(path.join(blobDir(), id)), { 'content-type': 'application/octet-stream', 'cache-control': 'private, max-age=31536000, immutable' });
  return ctx.SENT;
}

function pruneBlobs() {
  for (const b of all('SELECT id FROM blobs WHERE expires_at < ?', now())) {
    fs.rmSync(path.join(blobDir(), b.id), { force: true });
    run('DELETE FROM blobs WHERE id = ?', b.id);
  }
}
setInterval(pruneBlobs, 3600_000).unref();

// ---------- call relay (TURN) credentials: short-lived, signed with the coturn shared secret ----------

export function iceServers(userId) {
  const servers = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  if (config.turnUrls.length && config.turnSecret) {
    const username = `${Math.floor(now() / 1000) + 12 * 3600}:${userId}`;
    servers.push({ urls: config.turnUrls, username, credential: crypto.createHmac('sha1', config.turnSecret).update(username).digest('base64') });
  }
  return servers;
}

// ---------- reports: the reporter decides what to share (decrypted on their own device) ----------

export function report(ctx, b) {
  rateLimit('report:' + ctx.user.id, 20, 86400_000);
  const id = str(b.user, 40);
  if (!get('SELECT 1 FROM users WHERE id = ?', id)) fail(404, 'not_found');
  run('INSERT INTO reports (id, reporter_id, reported_id, reason, evidence, created_at) VALUES (?,?,?,?,?,?)',
    rid(10), ctx.user.id, id, oneOf(b.reason, ['spam', 'abuse', 'illegal', 'fraud', 'other'], 'other'), str(b.evidence, 8000), now());
  audit(ctx.user.id, 'report', id, ctx.ip);
  return { ok: true };
}

export function stats() {
  return {
    streams: [...streams.values()].reduce((n, s) => n + s.size, 0),
    onlineUsers: onlineUsers.size,
    waiting: get('SELECT COUNT(*) n FROM inbox').n,
    blobsMb: Math.round((get('SELECT COALESCE(SUM(size),0) s FROM blobs').s / 1048576) * 10) / 10,
  };
}

export function kick(userId) {
  for (const d of all('SELECT id FROM devices WHERE user_id = ?', userId)) {
    const set = streams.get(d.id);
    if (set) for (const res of set) res.end();
  }
}
export { int };
