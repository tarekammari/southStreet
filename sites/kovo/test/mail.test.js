// E-mail sign-in, end to end against a fake SMTP server (TLS on a random port, self-signed certificate).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3400 + Math.floor(Math.random() * 500) + 600;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'kovo-mail-'));
let srv, smtp, smtpPort, haveOpenssl = true;
const inbox = [];

function fakeSmtp(key, cert) {
  return tls.createServer({ key, cert }, (s) => {
    let buf = '', data = false, msg = '', auth = '';
    s.write('220 fake ESMTP\r\n');
    s.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (data) {
          if (line === '.') { data = false; inbox.push({ msg, auth }); s.write('250 queued\r\n'); } else msg += line + '\n';
          continue;
        }
        if (/^EHLO/.test(line)) s.write('250-fake\r\n250 AUTH PLAIN\r\n');
        else if (/^AUTH PLAIN /.test(line)) { auth = Buffer.from(line.slice(11), 'base64').toString(); s.write('235 ok\r\n'); }
        else if (/^(MAIL|RCPT)/.test(line)) s.write('250 ok\r\n');
        else if (line === 'DATA') { data = true; s.write('354 go\r\n'); }
        else if (line === 'QUIT') { s.write('221 bye\r\n'); s.end(); }
        else s.write('500 ?\r\n');
      }
    });
  });
}

before(async () => {
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
      '-keyout', path.join(DATA, 'k.pem'), '-out', path.join(DATA, 'c.pem')], { stdio: 'ignore' });
  } catch { haveOpenssl = false; return; }
  smtp = fakeSmtp(fs.readFileSync(path.join(DATA, 'k.pem')), fs.readFileSync(path.join(DATA, 'c.pem')));
  await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
  smtpPort = smtp.address().port;
  srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PORT: String(PORT), PUBLIC_URL: BASE, DATA_DIR: DATA, NODE_ENV: 'test', NODE_TLS_REJECT_UNAUTHORIZED: '0',
      SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtpPort), SMTP_USER: 'robot@kovo.test', SMTP_PASS: 'pw', SMTP_TLS: '1', MAIL_FROM: 'KOVO <robot@kovo.test>' },
  });
  await new Promise((res) => srv.stdout.on('data', (d) => { if (String(d).includes('KOVO on')) res(); }));
});
after(async () => {
  if (srv) { srv.kill(); await new Promise((r) => srv.once('exit', r)); }
  smtp?.close();
  try { fs.rmSync(DATA, { recursive: true, force: true }); } catch { /* Windows */ }
});

const post = (p, body) => fetch(BASE + p, { method: 'POST', headers: { 'x-kovo': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('e-mail sign-in: link is mailed, opens a session once', async (t) => {
  if (!haveOpenssl) return t.skip('openssl not available');
  const me0 = await (await fetch(BASE + '/api/me')).json();
  assert.equal(me0.email_login, true);
  assert.equal((await post('/api/login/email', { email: 'not-an-email' })).status, 400);
  const r = await post('/api/login/email', { email: 'Amina@Example.com', lang: 'ar' });
  assert.equal(r.status, 200, await r.text());
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].auth, '\0robot@kovo.test\0pw');
  const b64 = inbox[0].msg.match(/text\/plain[^\n]*\nContent-Transfer-Encoding: base64\n\n([A-Za-z0-9+/=\n]+)/)?.[1] || '';
  const text = Buffer.from(b64.replace(/\n/g, ''), 'base64').toString();
  const link = text.match(/https?:\/\/\S+\/auth\/link\?t=[\w-]+/)?.[0];
  assert.ok(link, 'link in e-mail: ' + text);
  const open = await fetch(link, { redirect: 'manual' });
  assert.equal(open.status, 302);
  const cookie = open.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie);
  const me = await (await fetch(BASE + '/api/me', { headers: { cookie } })).json();
  assert.equal(me.user.email, 'amina@example.com');
  const again = await fetch(link, { redirect: 'manual' });
  assert.match(again.headers.get('location'), /e=state/);    // single use
});
