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

test('canary paths ban the caller', async () => {
  const r1 = await fetch(`${BASE}/.env`);
  assert.equal(r1.status, 404);
  const r2 = await fetch(`${BASE}/healthz`);
  assert.equal(r2.status, 403);
});
