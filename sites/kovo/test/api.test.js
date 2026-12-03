import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newDeviceKeys, seal, open } from '../public/kcrypto.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3400 + Math.floor(Math.random() * 500) + 100;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'kovo-test-'));
let srv;

before(async () => {
  // Tiny IP→country file: 127.0.0.0/8 is "DZ" so the admin gate can be tested.
  fs.mkdirSync(path.join(DATA, 'geo'));
  fs.writeFileSync(path.join(DATA, 'geo', 'country.csv'), '127.0.0.0,127.255.255.255,DZ\n::1,::1,FR\n');
  srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PORT: String(PORT), PUBLIC_URL: BASE, DATA_DIR: DATA, DEV_LOGIN: '1', NODE_ENV: 'test', SUPER_ADMIN_EMAILS: 'boss@kovo.test', ADMIN_COUNTRIES: 'DZ', TURN_URLS: 'turn:relay.example:3478', TURN_SECRET: 'x' },
  });
  await new Promise((res) => srv.stdout.on('data', (d) => { if (String(d).includes('KOVO on')) res(); }));
});
after(async () => { srv.kill(); await new Promise((r) => srv.once('exit', r)); try { fs.rmSync(DATA, { recursive: true, force: true }); } catch { /* Windows may still hold the file */ } });

async function signIn(email) {
  const r = await fetch(`${BASE}/auth/dev?email=${encodeURIComponent(email)}`, { redirect: 'manual' });
  const cookie = r.headers.get('set-cookie').split(';')[0];
  const call = async (p, { method = 'GET', body, device, raw } = {}) => {
    const headers = { cookie, 'x-kovo': '1' };
    if (device) headers['x-kovo-device'] = device;
    if (body !== undefined && !raw) headers['content-type'] = 'application/json';
    const res = await fetch(BASE + p, { method, headers, body: raw ? body : body !== undefined ? JSON.stringify(body) : undefined });
    return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? await res.json() : await res.arrayBuffer() };
  };
  return { cookie, call };
}

async function readEvents(cookie, device, want, ms = 3000) {
  const ctl = new AbortController();
  const res = await fetch(`${BASE}/api/stream?device=${device}`, { headers: { cookie }, signal: ctl.signal });
  const out = [];
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const stop = setTimeout(() => ctl.abort(), ms);
  try {
    while (out.length < want) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value);
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = block.match(/^event: (.+)$/m)?.[1], data = block.match(/^data: (.+)$/m)?.[1];
        if (ev === 'env') out.push(JSON.parse(data));
      }
    }
  } catch { /* aborted */ }
  clearTimeout(stop); ctl.abort();
  return out;
}

test('two people exchange a sealed message; the server never sees the text', async () => {
  const a = await signIn('amina@kovo.test'), b = await signIn('bilal@kovo.test');
  assert.equal((await a.call('/api/contacts')).status, 451, 'terms must be accepted first');
  for (const u of [a, b]) assert.equal((await u.call('/api/terms', { method: 'POST', body: { version: 1 } })).status, 200);

  const ka = await newDeviceKeys(), kb = await newDeviceKeys();
  const da = (await a.call('/api/devices', { method: 'POST', body: { ecdh_pub: ka.ecdhPub, sign_pub: ka.signPub } })).body.id;
  const db = (await b.call('/api/devices', { method: 'POST', body: { ecdh_pub: kb.ecdhPub, sign_pub: kb.signPub } })).body.id;
  assert.equal((await a.call('/api/devices', { method: 'POST', body: { ecdh_pub: 'AAAA', sign_pub: ka.signPub } })).status, 400);

  // Not contacts yet: no keys, no sending.
  const bId = (await b.call('/api/me')).body.user.id;
  assert.equal((await a.call('/api/keys/' + bId)).status, 404);
  const added = await a.call('/api/contacts', { method: 'POST', body: { email: 'bilal@kovo.test' } });
  assert.equal(added.body.contact.id, bId);
  assert.equal((await b.call('/api/contacts')).body.requests.length, 1);
  assert.equal((await a.call('/api/keys/' + bId)).status, 404, 'a request alone opens nothing');
  const aId0 = (await a.call('/api/me')).body.user.id;
  await b.call('/api/contacts', { method: 'POST', body: { id: aId0 } });   // b accepts

  const keys = (await a.call('/api/keys/' + bId)).body.devices;
  assert.equal(keys[0].id, db);
  const secret = 'meet at 9 — سرّي';
  const sealed = await seal({ t: 'text', text: secret, id: 'x1' }, { toEcdhPub: keys[0].ecdh_pub, signKey: ka.sign.privateKey, from: da, to: db });
  const sent = await a.call('/api/send', { method: 'POST', device: da, body: { to: bId, kind: 'msg', envelopes: [{ device: db, sealed }] } });
  assert.equal(sent.body.delivered, 1);

  // What the server stored is not readable.
  const dbFile = fs.readFileSync(path.join(DATA, 'kovo.db'));
  const wal = fs.existsSync(path.join(DATA, 'kovo.db-wal')) ? fs.readFileSync(path.join(DATA, 'kovo.db-wal')) : Buffer.alloc(0);
  assert.ok(!Buffer.concat([dbFile, wal]).includes(Buffer.from('meet at 9')));

  const [env] = await readEvents(b.cookie, db, 1);
  assert.equal(env.fromDevice, da);
  const msg = await open(env.sealed, { ecdhKey: kb.ecdh.privateKey, fromSignPub: ka.signPub, from: da, to: db });
  assert.equal(msg.text, secret);
  await b.call('/api/ack', { method: 'POST', device: db, body: { ids: [env.id] } });
  assert.equal((await readEvents(b.cookie, db, 1, 600)).length, 0, 'acknowledged envelopes are deleted');

  // Encrypted file upload / download.
  const blob = new Uint8Array(100).fill(7);
  const up = await a.call('/api/blobs', { method: 'POST', body: blob, raw: true });
  const down = await b.call('/api/blobs/' + up.body.id);
  assert.deepEqual(new Uint8Array(down.body), blob);

  // Blocking stops delivery.
  const aId = (await a.call('/api/me')).body.user.id;
  await b.call('/api/contacts/block', { method: 'POST', body: { id: aId } });
  assert.equal((await a.call('/api/send', { method: 'POST', device: da, body: { to: bId, kind: 'msg', envelopes: [{ device: db, sealed }] } })).status, 403);

  const cfg = await a.call('/api/config');
  assert.equal(cfg.body.iceServers[1].urls[0], 'turn:relay.example:3478');
});

test('admin dashboard: role, country and security key are all required', async () => {
  const u = await signIn('someone@kovo.test');
  assert.equal((await u.call('/api/admin/status')).status, 404);
  const boss = await signIn('boss@kovo.test');
  const st = await boss.call('/api/admin/status');
  assert.equal(st.status, 200);
  assert.equal(st.body.country, 'DZ');
  assert.equal(st.body.unlocked, false);
  assert.equal((await boss.call('/api/admin/overview')).status, 401);
  // First key without the server-made enrolment link is refused.
  assert.equal((await boss.call('/api/admin/key/options', { method: 'POST', body: { mode: 'register' } })).status, 403);
  // From a country that is not allowed (::1 is "FR" in the test file).
  const r = await fetch(`http://[::1]:${PORT}/api/admin/status`, { headers: { cookie: boss.cookie } }).catch(() => null);
  if (r) assert.equal(r.status, 403);
});

test('usernames: search, request, accept, decline, invite link', async () => {
  const c = await signIn('chafia.b@kovo.test'), d = await signIn('dris@kovo.test'), e = await signIn('elyes@kovo.test');
  for (const u of [c, d, e]) await u.call('/api/terms', { method: 'POST', body: { version: 1 } });
  const me = async (u) => (await u.call('/api/me')).body.user;
  const [mc, md, me_] = [await me(c), await me(d), await me(e)];
  assert.match(mc.username, /^[a-z][a-z0-9._]{2,19}$/, 'every account gets a username');
  assert.match(mc.number, /^KOVO-\d{1,4}-[A-HJ-NP-Z]{3}\d{3}$/, 'every account gets a short KOVO number');
  assert.notEqual(mc.number, md.number);
  // A KOVO number (any spacing) finds exactly that person.
  const byNum = (await e.call('/api/users/search?q=' + encodeURIComponent(md.number.toLowerCase().replace(/-/g, ' ')))).body.users;
  assert.equal(byNum.length, 1); assert.equal(byNum[0].id, md.id);
  assert.equal((await e.call('/api/users/search?q=KOVO-999-AAA000')).body.users.length, 0);
  const noPrefix = (await e.call('/api/users/search?q=' + encodeURIComponent(md.number.slice(5)))).body.users;
  assert.equal(noPrefix[0]?.id, md.id, 'the KOVO- in front can be left out');
  // The QR/invite link carries the number; with the right key it adds both ways.
  const viaNumber = await e.call('/api/contacts', { method: 'POST', body: { id: md.number, invite: md.invite } });
  assert.equal(viaNumber.body.contact.pending, false);
  assert.equal(viaNumber.body.contact.number, md.number);
  await e.call('/api/contacts/' + md.id, { method: 'DELETE' }); await d.call('/api/contacts/' + me_.id, { method: 'DELETE' });

  // Choosing a username.
  assert.equal((await c.call('/api/me/username', { method: 'POST', body: { username: '1bad' } })).body.error, 'username_bad');
  assert.equal((await c.call('/api/me/username', { method: 'POST', body: { username: 'kovo_help' } })).body.error, 'username_taken');
  assert.equal((await c.call('/api/me/username', { method: 'POST', body: { username: '@Chafia.B' } })).body.username, 'chafia.b');
  assert.equal((await d.call('/api/me/username', { method: 'POST', body: { username: 'chafia.b' } })).status, 409);

  // Search finds her by the start of the username, without her e-mail.
  const found = (await d.call('/api/users/search?q=@chaf')).body.users;
  assert.equal(found[0].id, mc.id);
  assert.equal(found[0].email, undefined);
  assert.equal(found[0].status, '');
  // The directory: everyone (except me) with an empty filter; a filter also matches display names.
  const everyone = (await d.call('/api/users/search?q=')).body;
  assert.ok(everyone.users.length >= 2 && everyone.users.every((u) => u.id !== md.id && u.email === undefined));
  assert.ok((await d.call('/api/users/search?q=elye')).body.users.some((u) => u.id === me_.id));
  assert.equal((await d.call('/api/users/search?q=zzzz-nobody')).body.users.length, 0);

  // d sends a request: c sees it, nobody can write yet.
  const sent = await d.call('/api/contacts', { method: 'POST', body: { username: 'chafia.b' } });
  assert.equal(sent.body.contact.pending, true);
  assert.equal(sent.body.contact.email, '');
  assert.equal((await d.call('/api/users/search?q=chafia.b')).body.users[0].status, 'sent');
  const reqs = (await c.call('/api/contacts')).body.requests;
  assert.equal(reqs[0].id, md.id);
  assert.equal(reqs[0].email, undefined);
  assert.equal((await d.call('/api/keys/' + mc.id)).status, 404);

  // c declines: the request is gone. d asks again, c accepts: they are contacts both ways.
  await c.call('/api/contacts/decline', { method: 'POST', body: { id: md.id } });
  assert.equal((await c.call('/api/contacts')).body.requests.length, 0);
  await d.call('/api/contacts', { method: 'POST', body: { id: mc.id } });
  await c.call('/api/contacts', { method: 'POST', body: { id: md.id } });
  const dc = (await d.call('/api/contacts')).body.contacts.find((x) => x.id === mc.id);
  assert.equal(dc.pending, false);
  assert.equal(dc.email, 'chafia.b@kovo.test');
  assert.equal((await d.call('/api/keys/' + mc.id)).status, 200);

  // Invite link: the right key adds both ways at once; a made-up key is only a request.
  const forged = await e.call('/api/contacts', { method: 'POST', body: { id: mc.id, invite: 'AAAAAAAAAAAAAAAA' } });
  assert.equal(forged.body.contact.pending, true);
  await e.call('/api/contacts/' + mc.id, { method: 'DELETE' });
  const viaLink = await e.call('/api/contacts', { method: 'POST', body: { id: mc.id, invite: mc.invite } });
  assert.equal(viaLink.body.contact.pending, false);
  assert.equal((await e.call('/api/keys/' + mc.id)).status, 200);
  void me_;
});


test('canary paths ban the caller', async () => {
  const r1 = await fetch(`${BASE}/.env`);
  assert.equal(r1.status, 404);
  const r2 = await fetch(`${BASE}/healthz`);
  assert.equal(r2.status, 403);
});
