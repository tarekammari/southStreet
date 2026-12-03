// Minimal SMTP sender (no packages): TLS on 465, or STARTTLS on 587/25. Used only for sign-in links.
import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { config } from './config.js';

export const mailReady = () => !!(config.smtpHost && config.smtpUser && config.smtpPass && config.mailFrom);

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const hdr = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
const addr = (s) => String(s).replace(/[\r\n<>]/g, '').trim();

function session(socket) {
  let buf = '', waiters = [];
  const onData = (d) => {
    buf += d.toString('utf8');
    // a reply is complete when its last line is "NNN text" (not "NNN-text")
    let m;
    while ((m = buf.match(/^(?:\d{3}-[^\n]*\n)*(\d{3})(?: [^\n]*)?\r?\n/))) {
      const block = m[0]; buf = buf.slice(block.length);
      const w = waiters.shift(); if (w) w.resolve({ code: Number(m[1]), text: block });
    }
  };
  socket.on('data', onData);
  const fail = (e) => { for (const w of waiters.splice(0)) w.reject(e); };
  socket.on('error', fail);
  socket.on('close', () => fail(new Error('smtp closed')));
  const read = () => new Promise((resolve, reject) => waiters.push({ resolve, reject }));
  async function cmd(line, ok) {
    const p = read();
    if (line != null) socket.write(line + '\r\n');
    const r = await p;
    if (!ok.includes(Math.floor(r.code / 100) * 100) && !ok.includes(r.code)) throw new Error(`smtp ${r.code}: ${r.text.trim().slice(0, 200)}`);
    return r;
  }
  return { cmd, detach: () => socket.off('data', onData) };
}

function connect(host, port, secure) {
  return new Promise((resolve, reject) => {
    const s = secure ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
    s.setTimeout(20_000, () => s.destroy(new Error('smtp timeout')));
    s.once(secure ? 'secureConnect' : 'connect', () => resolve(s));
    s.once('error', reject);
  });
}

export async function sendMail({ to, subject, text, html }) {
  if (!mailReady()) throw new Error('mail not configured');
  const host = config.smtpHost, port = config.smtpPort, implicit = config.smtpTls;
  let sock = await connect(host, port, implicit);
  let s = session(sock);
  const me = new URL(config.publicUrl).hostname;
  try {
    await s.cmd(null, [200]);
    let ehlo = await s.cmd(`EHLO ${me}`, [200]);
    if (!implicit) {
      if (!/STARTTLS/i.test(ehlo.text)) throw new Error('smtp server offers no STARTTLS');
      await s.cmd('STARTTLS', [200]);
      s.detach();
      sock = tls.connect({ socket: sock, servername: host });
      await new Promise((res, rej) => { sock.once('secureConnect', res); sock.once('error', rej); });
      s = session(sock);
      ehlo = await s.cmd(`EHLO ${me}`, [200]);
    }
    await s.cmd(`AUTH PLAIN ${b64(`\0${config.smtpUser}\0${config.smtpPass}`)}`, [235]);
    const from = addr(config.mailFrom.match(/<([^>]+)>/)?.[1] || config.mailFrom);
    await s.cmd(`MAIL FROM:<${from}>`, [200]);
    await s.cmd(`RCPT TO:<${addr(to)}>`, [200]);
    await s.cmd('DATA', [300]);
    const boundary = 'kovo' + crypto.randomBytes(8).toString('hex');
    const fromName = config.mailFrom.includes('<') ? config.mailFrom : `${config.appName} <${from}>`;
    const [name, mail] = [fromName.replace(/<.*$/, '').trim(), fromName.match(/<([^>]+)>/)[1]];
    const body = [
      `From: ${hdr(name)} <${addr(mail)}>`, `To: <${addr(to)}>`, `Subject: ${hdr(subject)}`,
      `Date: ${new Date().toUTCString()}`, `Message-ID: <${crypto.randomUUID()}@${me}>`, 'MIME-Version: 1.0',
      `Content-Type: multipart/alternative; boundary="${boundary}"`, '',
      `--${boundary}`, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64(text).replace(/.{76}/g, '$&\r\n'),
      `--${boundary}`, 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64(html).replace(/.{76}/g, '$&\r\n'),
      `--${boundary}--`, '',
    ].join('\r\n');
    await s.cmd(body + '\r\n.', [200]);
    await s.cmd('QUIT', [200]).catch(() => {});
  } finally {
    sock.destroy();
  }
}

const COPY = {
  en: { subject: 'Your KOVO sign-in link', hi: 'Sign in to KOVO', btn: 'Sign in', note: 'This link works once, for 15 minutes. If you did not ask for it, ignore this e-mail.' },
  ar: { subject: 'رابط الدخول إلى KOVO', hi: 'الدخول إلى KOVO', btn: 'تسجيل الدخول', note: 'يعمل هذا الرابط مرة واحدة ولمدة 15 دقيقة. إذا لم تطلبه فتجاهل هذه الرسالة.' },
  fr: { subject: 'Votre lien de connexion KOVO', hi: 'Connexion à KOVO', btn: 'Se connecter', note: 'Ce lien fonctionne une seule fois, pendant 15 minutes. Si vous ne l’avez pas demandé, ignorez cet e-mail.' },
};

export function loginMail(link, lang) {
  const c = COPY[lang] || COPY.en, dir = lang === 'ar' ? 'rtl' : 'ltr';
  const text = `${c.hi}\n\n${link}\n\n${c.note}\n`;
  const html = `<!doctype html><html dir="${dir}"><body style="margin:0;background:#f6f7fb;font-family:Segoe UI,Arial,sans-serif;color:#12141a">
<div style="max-width:440px;margin:32px auto;background:#fff;border-radius:20px;padding:32px 28px;text-align:center">
<div style="font-size:30px;font-weight:800;letter-spacing:.12em;color:#d70015">KOVO</div>
<p style="font-size:17px;margin:18px 0 22px">${c.hi}</p>
<a href="${link}" style="display:inline-block;background:#d70015;color:#fff;text-decoration:none;font-weight:600;padding:14px 30px;border-radius:14px">${c.btn}</a>
<p style="font-size:13px;color:#6b7280;margin:22px 0 0">${c.note}</p></div></body></html>`;
  return { subject: c.subject, text, html };
}
